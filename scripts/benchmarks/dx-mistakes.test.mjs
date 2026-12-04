import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  APP_DIRS,
  applyPatch,
  attemptKind,
  bandOf,
  BUILD_PATTERNS,
  baselineProblems,
  browserLine,
  buildDiagnostic,
  cellNotes,
  cleanEnv,
  compareRow,
  d4Verdict,
  DxMistakesFailure,
  exitCode,
  firstLine,
  formatReport,
  HAXE_LINTED_MODULES,
  installedPlaywright,
  loadMistakes,
  parseArgs,
  parseBrowserVersion,
  patchProblems,
  pinDifferences,
  PINNED_BROWSER,
  runStages,
  SIDES,
  SPEC_RETRIES,
  specOutcome,
  witnessDecision,
} from "./dx-mistakes.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "dx-mistakes-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function write(directory, file, text) {
  fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
  fs.writeFileSync(path.join(directory, file), text);
}

const stage = (number, outcome, calls) => ({
  stage: number,
  step: `step ${number}`,
  run: async () => {
    calls?.push(number);
    return outcome;
  },
});

// ------------------------------------------------------------ bands

test("stages 1 to 3 are the compile band, 4 runtime, 5 never, 0 unrepresentable", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(bandOf), ["unrepresentable", "compile", "compile", "compile", "runtime", "never"]);
  assert.throws(() => bandOf(6), DxMistakesFailure);
  assert.throws(() => bandOf(undefined), DxMistakesFailure);
});

test("strictly earlier is decided by band, not by fine stage", () => {
  const at = (stageNumber) => ({ stage: stageNumber, band: bandOf(stageNumber) });
  assert.equal(compareRow({ haxe: at(1), ts: at(3) }), "tie", "tsc against next build is the same band");
  assert.equal(compareRow({ haxe: at(3), ts: at(4) }), "earlier");
  assert.equal(compareRow({ haxe: at(4), ts: at(2) }), "later");
  assert.equal(compareRow({ haxe: at(5), ts: at(5) }), "tie");
  assert.equal(compareRow({ haxe: { invalid: "x" }, ts: at(1) }), "invalid");
});

// ------------------------------------------------------------ stage-stop logic

test("the first rejecting stage stops the run and later stages never start", async () => {
  const calls = [];
  const result = await runStages(
    [stage(1, { ok: true }, calls), stage(2, { ok: false, diagnostic: "lint says no" }, calls), stage(3, { ok: false }, calls)],
    {},
  );
  assert.deepEqual(calls, [1, 2]);
  assert.deepEqual(result, { stage: 2, band: "compile", step: "step 2", diagnostic: "lint says no", defect: null });
});

test("a runtime rejection keeps the witness defect check in the record", async () => {
  const result = await runStages([stage(1, { ok: true }), stage(4, { ok: false, diagnostic: "spec failed", defect: true })], {});
  assert.equal(result.stage, 4);
  assert.equal(result.band, "runtime");
  assert.equal(result.defect, true);
});

test("nothing rejects and the defect check is true: stage 5, never", async () => {
  const result = await runStages([stage(1, { ok: true }), stage(4, { ok: true, defect: true })], {});
  assert.deepEqual(result, { stage: 5, band: "never", step: "none", diagnostic: "", defect: true });
});

test("nothing rejects and the defect check is false: the row is invalid, not never", async () => {
  for (const defect of [false, null]) {
    const result = await runStages([stage(1, { ok: true }), stage(4, { ok: true, defect })], {});
    assert.equal(result.stage, undefined);
    assert.match(result.invalid, /defect check/);
  }
});

test("a harness fault is thrown, never recorded as a rejection", async () => {
  const fault = { stage: 3, step: "build", run: async () => Promise.reject(new DxMistakesFailure("timed out")) };
  await assert.rejects(runStages([stage(1, { ok: true }), fault], {}), /timed out/);
});

test("an invalid stage outcome stops the row as invalid, and per-cell records reach the result", async () => {
  const record = { witnessRuns: 2 };
  const invalid = await runStages([stage(1, { ok: true }), stage(4, { invalid: "the witness step failed twice: x", record })], {});
  assert.deepEqual(invalid, { invalid: "the witness step failed twice: x", defect: null, witnessRuns: 2 });
  const retriedTests = { passedOnRetry: ["tests/e2e/a.spec.mjs:1:1 › a"], failedAllAttempts: [], startFaults: [] };
  const never = await runStages([stage(4, { ok: true, defect: true, record: { witnessRuns: 1, retriedTests } })], {});
  assert.deepEqual(never.retriedTests, retriedTests);
  assert.equal(never.stage, 5);
});

// ------------------------------------------------------------ the witness rule

const run = (problems, defect, stepFailed = null) => ({ problems, defect, detail: "", stepFailed });

test("a clean witness run decides at once and rejects nothing", () => {
  assert.deepEqual(witnessDecision([run([], true)]), { rejected: false, defect: true, problems: [], detail: "" });
  assert.equal(witnessDecision([run(["browser error: x"], true)]), null, "one run with a problem needs a second run");
});

test("a witness rejection needs a problem and the mistake's defect on both runs", () => {
  const both = witnessDecision([run(["unexpected HTTP 404 /style.css"], true), run(["unexpected HTTP 404 /style.css"], true)]);
  assert.equal(both.rejected, true);
  assert.deepEqual(both.problems, ["unexpected HTTP 404 /style.css"]);
  const noDefect = witnessDecision([run(["browser error: load"], false), run(["browser error: load"], false)]);
  assert.equal(noDefect.rejected, false, "problems without the defect reject nothing");
  assert.equal(noDefect.defect, false);
  assert.deepEqual(noDefect.problems, ["browser error: load"]);
  for (const order of [[true, false], [false, true]]) {
    const split = witnessDecision(order.map((defect) => run(["browser error: load"], defect)));
    assert.match(split.invalid, /disagree on the defect check/, `runs that disagree (${order}) make the row invalid, in either order`);
  }
  const cleared = witnessDecision([run(["browser error: load"], true), run([], true)]);
  assert.deepEqual(cleared, { rejected: false, defect: true, problems: [], detail: "" });
});

test("a failed witness step is never a rejection: twice makes the witness invalid", () => {
  assert.equal(witnessDecision([run([], null, "timeout")]), null, "one failed step asks for another run");
  assert.match(witnessDecision([run([], null, "timeout"), run([], null, "timeout 2")]).invalid, /failed twice: timeout 2/);
  assert.equal(witnessDecision([run([], null, "timeout"), run(["x"], true)]), null, "a failed step does not count as a confirming run");
  assert.equal(witnessDecision([run([], null, "timeout"), run(["x"], true), run(["x"], true)]).rejected, true);
  assert.equal(witnessDecision([run(["x"], true), run([], null, "timeout")]), null);
  assert.match(witnessDecision([run(["x"], true), run([], null, "a"), run([], null, "b")]).invalid, /failed twice/);
});

// ------------------------------------------------------------ the exit code

test("the run exits non-zero when the run or any row is invalid", () => {
  const at = (stageNumber) => ({ stage: stageNumber, band: bandOf(stageNumber) });
  assert.equal(exitCode({ valid: false, rows: [] }), 1);
  assert.equal(exitCode({ valid: true, rows: [{ haxe: at(1), ts: at(4) }] }), 0);
  assert.equal(exitCode({ valid: true, rows: [{ haxe: at(1), ts: at(4) }, { haxe: { invalid: "x" }, ts: at(1) }] }), 1);
  assert.equal(exitCode({ valid: true, rows: [{ haxe: at(1), ts: { invalid: "harness fault: y" } }] }), 1);
});

// ------------------------------------------------------------ spec retries

// Error messages as Playwright's JSON reporter writes them, copied from the measured run's logs.
const START_FAULT = [
  '\x1b[31mTest timeout of 90000ms exceeded while setting up "context".\x1b[39m',
  "Error: browser.newContext: Test ended.\nBrowser logs:\n\n<launching> /usr/bin/chromium --headless\n<launched> pid=28075",
];
const LAUNCH_FAULT = ["TimeoutError: browserType.launch: Timeout 180000ms exceeded."];
const NOT_FOUND = [
  "Error: \x1b[2mexpect(\x1b[22m\x1b[31mlocator\x1b[39m\x1b[2m).\x1b[22mtoBeVisible\x1b[2m(\x1b[22m\x1b[2m)\x1b[22m failed\n\nLocator: locator('#todo-not-found')\nExpected: visible\nTimeout: 10000ms\nError: element(s) not found",
];
const STRICT = [
  "Error: expect(locator).toBeVisible() failed\n\nLocator: locator('#todo-list-page:visible .todo-row').filter({ hasText: 'Recover one ambiguous field note' })\nExpected: visible\nError: strict mode violation: locator('#todo-list-page:visible .todo-row') resolved to 2 elements:",
];
const attempt = (status, messages = []) => ({ status, errors: messages.map((message) => ({ message })) });
const passed = attempt("passed");
const fault = attempt("timedOut", START_FAULT);
const failure = attempt("failed", NOT_FOUND);
const NOT_FOUND_TEST = "tests/e2e/todoapp-next.spec.mjs:343:1 › streams loading UI, navigates typed links, and renders the Haxe not-found view";

/** A Playwright JSON report of the shared spec. Each test is `[line, title, attempts]`. */
function specReport(tests, errors = []) {
  const specs = tests.map(([line, title, attempts]) => ({
    title,
    file: "todoapp-next.spec.mjs",
    line,
    column: 1,
    tests: [{ results: attempts.map((result, retry) => ({ ...result, retry })) }],
  }));
  return { config: { rootDir: path.join(ROOT, "tests/e2e") }, suites: [{ title: "todoapp-next.spec.mjs", file: "todoapp-next.spec.mjs", line: 0, column: 0, specs }], errors };
}
const notFoundRun = (attempts, status) => specOutcome(specReport([[343, NOT_FOUND_TEST.split(" › ")[1], attempts]]), status);

test("a spec attempt that fails only because the browser did not start is a start fault, not a failure", () => {
  assert.equal(attemptKind(fault), "fault", "timeout while Playwright sets up the context, then browser.newContext");
  assert.equal(attemptKind(attempt("failed", LAUNCH_FAULT)), "fault", "the browser launch timed out");
  assert.equal(attemptKind(attempt("timedOut", ['Test timeout of 90000ms exceeded while setting up "page".'])), "fault", "Playwright's page fixture timed out");
  assert.equal(attemptKind(attempt("timedOut", ['Test timeout of 90000ms exceeded while setting up "todoApp".'])), "failure", "an app-server fixture timeout can come from the mistake, so it counts");
  assert.equal(attemptKind(failure), "failure", "an assertion failure counts");
  assert.equal(attemptKind(attempt("failed", STRICT)), "failure", "a locator failure counts");
  assert.equal(attemptKind(attempt("timedOut", ["Test timeout of 90000ms exceeded.", "Error: locator.click: Test timeout of 90000ms exceeded."])), "failure", "a timeout inside the test body counts");
  assert.equal(attemptKind(attempt("timedOut", [START_FAULT[0], NOT_FOUND[0]])), "failure", "a start fault together with an assertion failure counts");
  assert.equal(attemptKind(attempt("failed")), "failure", "a failure without an error message counts");
  assert.equal(attemptKind(passed), "passed");
  assert.equal(attemptKind(attempt("interrupted")), "stopped");
});

test("start faults alone never reject: a test that runs out of attempts on them makes the row invalid", () => {
  for (const attempts of [[fault, fault, fault], Array(SPEC_RETRIES + 1).fill(fault), [failure, fault, fault, fault, fault, failure]]) {
    const outcome = notFoundRun(attempts, 1);
    assert.equal(outcome.ok, false);
    assert.equal(outcome.diagnostic, undefined, "no rejection diagnostic");
    assert.match(outcome.invalid, /todoapp-next\.spec\.mjs:343:1 .* no decision after \d attempts/);
    assert.deepEqual(outcome.retriedTests.failedAllAttempts, []);
  }
});

test("a start fault does not use up an attempt: the test fails on its third failure that is not a start fault", () => {
  // The measured M03 Field Ledger cell: an assertion failure, a start fault, and an assertion failure.
  const failed = notFoundRun([failure, fault, failure, failure], 1);
  assert.equal(failed.ok, false);
  assert.equal(failed.invalid, undefined);
  assert.equal(failed.diagnostic, `shared spec: ${NOT_FOUND_TEST}: Error: expect(locator).toBeVisible() failed (Locator: locator('#todo-not-found'))`);
  assert.deepEqual(failed.retriedTests, { passedOnRetry: [], failedAllAttempts: [NOT_FOUND_TEST], startFaults: [`${NOT_FOUND_TEST} (attempt 2)`] });
  const recovered = notFoundRun([failure, fault, failure, passed], 0);
  assert.equal(recovered.ok, true);
  assert.deepEqual(recovered.retriedTests.passedOnRetry, [NOT_FOUND_TEST]);
});

test("start faults followed by a pass: the test passed on a retry, and the faults are recorded", () => {
  // The twin baseline of the re-run: two start faults, then a pass.
  const outcome = notFoundRun([fault, attempt("failed", LAUNCH_FAULT), passed], 0);
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.retriedTests, {
    passedOnRetry: [NOT_FOUND_TEST],
    failedAllAttempts: [],
    startFaults: [`${NOT_FOUND_TEST} (attempt 1)`, `${NOT_FOUND_TEST} (attempt 2)`],
  });
});

test("three failures decide, even when Playwright's later extra attempts pass", () => {
  const outcome = notFoundRun([failure, attempt("failed", STRICT), failure, passed], 0);
  assert.equal(outcome.ok, false);
  assert.deepEqual(outcome.retriedTests.failedAllAttempts, [NOT_FOUND_TEST]);
  assert.deepEqual(outcome.retriedTests.passedOnRetry, []);
  assert.equal(notFoundRun([failure, failure, passed], 0).ok, true, "a pass before the third failure is a pass");
});

test("the retry budget always decides a test that has at most three start faults", () => {
  const kinds = [passed, fault, failure];
  const sequences = (length) => (length === 0 ? [[]] : sequences(length - 1).flatMap((rest) => kinds.map((kind) => [kind, ...rest])));
  for (const sequence of sequences(SPEC_RETRIES + 1)) {
    // Playwright stops retrying a test at its first pass.
    const end = sequence.indexOf(passed);
    const attempts = end === -1 ? sequence : sequence.slice(0, end + 1);
    const faults = attempts.filter((item) => item === fault).length;
    const outcome = notFoundRun(attempts, end === -1 ? 1 : 0);
    if (outcome.invalid !== undefined) assert.ok(faults > 3, `undecided only after more than three start faults: ${outcome.invalid}`);
  }
});

test("the spec outcome ignores tests that did not run, and a failing exit without a failed test is invalid", () => {
  const stopped = specOutcome(specReport([[343, "a", [failure, failure, failure]], [380, "b", []]]), 1);
  assert.equal(stopped.ok, false, "the test that ran decides; the test after --max-failures did not run");
  assert.equal(stopped.invalid, undefined);
  assert.equal(specOutcome(specReport([[343, "a", [passed]], [380, "b", [passed]]]), 0).ok, true);
  const exited = specOutcome(specReport([[343, "a", [passed]]], [{ message: "\x1b[31mError: No tests found\x1b[39m" }]), 1);
  assert.equal(exited.ok, false);
  assert.match(exited.invalid, /exited with 1, but no test failed: Error: No tests found/);
  assert.match(notFoundRun([failure, attempt("interrupted")], 1).invalid, /no decision after 2 attempts/);
});

test("the report names each cell's retried tests, start faults, and repeated witness runs", () => {
  const notes = cellNotes({
    witnessRuns: 2,
    retriedTests: { passedOnRetry: ["t:914 › drag"], failedAllAttempts: ["t:343 › not found"], startFaults: ["t:343 › not found (attempt 2)"] },
  });
  assert.deepEqual(notes, [
    "decided after 2 witness runs",
    "passed only on a retry: t:914 › drag",
    "failed three counted attempts: t:343 › not found",
    "browser start faults, not counted as attempts: t:343 › not found (attempt 2)",
  ]);
  assert.deepEqual(cellNotes({ stage: 1 }), []);
});

// ------------------------------------------------------------ the invalid-baseline rule

test("a clean baseline passes every stage and every witness sees nothing", () => {
  const witnesses = [{ id: "M01", problems: [], defect: false }];
  assert.deepEqual(baselineProblems({ stage: 5, witnesses }), []);
});

test("an unpatched side that any stage rejects makes the run invalid", () => {
  const problems = baselineProblems({ stage: 3, step: "next build", diagnostic: "Type error" });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /stage 3 \(next build\) rejected the unpatched app: Type error/);
  assert.match(baselineProblems({ error: "next start did not answer in time" })[0], /did not answer/);
});

test("a witness that sees a problem or a defect on the unpatched app makes the run invalid", () => {
  const problems = baselineProblems({
    stage: 5,
    witnesses: [
      { id: "M03", problems: ["unexpected HTTP 500 /"], defect: false },
      { id: "M04", problems: [], defect: true },
      { id: "M05", problems: [], defect: null },
      { id: "M06", invalid: "the witness step failed twice: timeout" },
    ],
  });
  assert.deepEqual(problems, [
    "M03 witness: unexpected HTTP 500 /",
    "M04 witness: the defect check is true on the unpatched app",
    "M05 witness: the defect check is null on the unpatched app",
    "M06 witness: the witness step failed twice: timeout",
  ]);
});

const BROWSER = { name: "Google Chrome for Testing", version: "151.0.7922.34", playwright: "1.62.1", revision: "1234" };

test("an invalid baseline report measures no mistake and says why", () => {
  const report = { browser: BROWSER, baseline: { haxe: { problems: [] }, ts: { problems: ["stage 2 rejected"] } }, valid: false, rows: [], d4: null };
  const text = formatReport(report);
  assert.match(text, /^- Browser: Google Chrome for Testing 151\.0\.7922\.34 \(Playwright 1\.62\.1, Chromium revision 1234\)$/m);
  assert.match(text, /TypeScript twin: INVALID: stage 2 rejected/);
  assert.match(text, /The run is invalid/);
  assert.doesNotMatch(text, /\| Id \|/);
});

// ------------------------------------------------------------ the D4 rule

function row(id, haxeStage, tsStage, counted = true) {
  const at = (stageNumber) => (stageNumber === null ? { invalid: "x" } : { stage: stageNumber, band: bandOf(stageNumber), step: "s", diagnostic: "d" });
  return { id, title: id, counted, haxe: at(haxeStage), ts: at(tsStage) };
}

test("the D4 rule needs no later row and at least five strictly earlier rows", () => {
  const five = ["M01", "M02", "M03", "M04", "M05"].map((id) => row(id, 1, 4));
  assert.equal(d4Verdict([...five, row("M06", 2, 1)]).met, true);
  assert.equal(d4Verdict(five.slice(0, 4)).met, false, "four earlier rows are not enough");
  const later = d4Verdict([...five, row("M06", 4, 1)]);
  assert.equal(later.met, false);
  assert.deepEqual(later.later, ["M06"]);
});

test("an invalid row leaves the D4 rule incomplete, and an uncounted row does not vote", () => {
  const five = ["M01", "M02", "M03", "M04", "M05"].map((id) => row(id, 1, 4));
  const incomplete = d4Verdict([...five, row("M06", null, 1)]);
  assert.equal(incomplete.complete, false);
  assert.equal(incomplete.met, false);
  const uncounted = d4Verdict([...five, row("M12c", 4, 1, false)]);
  assert.equal(uncounted.met, true);
  assert.equal(uncounted.counted, 5);
});

test("the report is the same for the same results", () => {
  const rows = [row("M01", 1, 1), row("M02", 4, 5)].map((item) => ({ ...item, comparison: compareRow(item) }));
  const report = { browser: BROWSER, baseline: { haxe: { problems: [] }, ts: { problems: [] } }, valid: true, rows, d4: { ...d4Verdict(rows), allMistakes: false } };
  assert.equal(formatReport(report), formatReport(structuredClone(report)));
  assert.match(formatReport(report), /\| M02 \| M02 \| 4 runtime \| 5 never \| earlier \|/);
  assert.match(formatReport(report), /^- Browser: Google Chrome for Testing 151\.0\.7922\.34 /m);
});

// ------------------------------------------------------------ the browser

test("the browser's name and version come from its --version line", () => {
  assert.deepEqual(parseBrowserVersion("Google Chrome for Testing 151.0.7922.34 \n"), { name: "Google Chrome for Testing", version: "151.0.7922.34" });
  assert.deepEqual(parseBrowserVersion("Chromium 151.0.7922.34"), { name: "Chromium", version: "151.0.7922.34" });
  assert.equal(parseBrowserVersion("151.0.7922.34"), null, "a version needs a name");
  assert.equal(parseBrowserVersion("Google Chrome for Testing"), null, "a name needs a version");
  assert.equal(parseBrowserVersion(""), null);
  assert.equal(browserLine(BROWSER), "Google Chrome for Testing 151.0.7922.34 (Playwright 1.62.1, Chromium revision 1234)");
});

test("stage 4 never takes its browser from the host", () => {
  // The witnesses and the shared spec use pinnedBrowser(); the host paths and
  // NEXTJSHX_CHROME of the other harnesses must not come back.
  const source = fs.readFileSync(path.join(ROOT, "scripts/benchmarks/dx-mistakes.mjs"), "utf8");
  assert.doesNotMatch(source, /Google Chrome\.app|\/usr\/bin\/(?:google-chrome|chromium)|process\.env\.NEXTJSHX_CHROME/);
  assert.match(source, /NEXTJSHX_CHROME: executablePath/, "the shared spec gets the pinned Chromium");
});

test("the runner pins the D4 browser, and a Playwright bump does not match the pin", () => {
  const chromium = (browserVersion, revision) => ({ name: "chromium", revision, browserVersion });
  const installed = { playwright: "1.62.1", browsers: [chromium("151.0.7922.34", "1234"), { name: "firefox", revision: "1538" }] };
  assert.deepEqual(PINNED_BROWSER, { playwright: "1.62.1", version: "151.0.7922.34", revision: "1234" });
  assert.deepEqual(pinDifferences(installed), []);
  assert.deepEqual(pinDifferences({ playwright: "1.63.0", browsers: [chromium("152.0.7990.12", "1240")] }), [
    "Playwright 1.63.0, not 1.62.1",
    "Chromium 152.0.7990.12, not 151.0.7922.34",
    "Chromium revision 1240, not 1234",
  ]);
  assert.deepEqual(pinDifferences({ playwright: "1.62.1", browsers: [chromium("151.0.7922.34", "1235")] }), ["Chromium revision 1235, not 1234"]);
  assert.deepEqual(pinDifferences({ playwright: "1.62.1", browsers: [] }), [
    "Chromium undefined, not 151.0.7922.34",
    "Chromium revision undefined, not 1234",
  ]);
  // The root lockfile is not frozen; this fails first when a bump changes the installed browser.
  assert.deepEqual(pinDifferences(installedPlaywright()), [], "the installed playwright-core matches the D4 pin");
});

// ------------------------------------------------------------ patches

test("a patch applies to plain files in a temporary copy, renames included", (t) => {
  const directory = temporary(t);
  write(directory, "app/a.txt", "one\ntwo\n");
  write(directory, "app/old/page.tsx", "page\n");
  const patch = path.join(directory, "mistake.patch");
  write(
    directory,
    "mistake.patch",
    [
      "diff --git a/app/a.txt b/app/a.txt",
      "--- a/app/a.txt",
      "+++ b/app/a.txt",
      "@@ -1,2 +1,2 @@",
      " one",
      "-two",
      "+three",
      "diff --git a/app/old/page.tsx b/app/new/page.tsx",
      "similarity index 100%",
      "rename from app/old/page.tsx",
      "rename to app/new/page.tsx",
      "",
    ].join("\n"),
  );
  applyPatch(patch, directory);
  assert.equal(fs.readFileSync(path.join(directory, "app/a.txt"), "utf8"), "one\nthree\n");
  assert.equal(fs.existsSync(path.join(directory, "app/old/page.tsx")), false);
  assert.equal(fs.readFileSync(path.join(directory, "app/new/page.tsx"), "utf8"), "page\n");
});

test("a patch that does not apply fails as a whole and leaves the copy unchanged", (t) => {
  const directory = temporary(t);
  write(directory, "a.txt", "one\n");
  write(directory, "b.txt", "two\n");
  write(
    directory,
    "bad.patch",
    "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+uno\ndiff --git a/b.txt b/b.txt\n--- a/b.txt\n+++ b/b.txt\n@@ -1 +1 @@\n-zwei\n+dos\n",
  );
  assert.throws(() => applyPatch(path.join(directory, "bad.patch"), directory), /does not apply/);
  assert.equal(fs.readFileSync(path.join(directory, "a.txt"), "utf8"), "one\n");
});

test("child processes never inherit Git variables", () => {
  const env = cleanEnv({ PATH: "/bin", GIT_DIR: "/somewhere/.git", GIT_INDEX_FILE: "x", GITHUB_ACTIONS: "true" });
  assert.equal(env.GIT_DIR, undefined);
  assert.equal(env.GIT_INDEX_FILE, undefined);
  assert.equal(env.GITHUB_ACTIONS, "true", "only GIT_ variables are removed");
  assert.equal(env.PATH, "/bin");
});

test("patch rules: own app only, no test or lint config, no suppression, a cast only where it is the mistake", () => {
  const header = (file) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-x\n`;
  const ts = `${APP_DIRS.ts}/lib/a.ts`;
  assert.deepEqual(patchProblems(`${header(ts)}+const a = 1;\n`, "ts"), []);
  assert.match(patchProblems(`${header(ts)}+const a = 1;\n`, "haxe").join(), /outside examples\/todoapp-next/);
  assert.match(patchProblems(`${header(`${APP_DIRS.ts}/eslint.config.mjs`)}+x\n`, "ts").join(), /lint, or TypeScript config/);
  assert.match(patchProblems(`${header(ts)}+// eslint-disable-next-line\n`, "ts").join(), /suppression/);
  assert.match(patchProblems(`${header(ts)}+// @ts-expect-error\n`, "ts").join(), /suppression/);
  assert.match(patchProblems(`${header(ts)}+const p = raw as Priority;\n`, "ts").join(), /cast/);
  assert.deepEqual(patchProblems(`${header(ts)}+const p = raw as Priority;\n`, "ts", { allowCast: true }), []);
  assert.deepEqual(patchProblems(`${header(ts)}+const list = ["a"] as const;\n`, "ts"), []);
  const hx = `${APP_DIRS.haxe}/haxe/todoapp/A.hx`;
  assert.match(patchProblems(`${header(hx)}+final p:P = cast raw;\n`, "haxe").join(), /cast/);
  assert.match(patchProblems("no header\n", "ts").join(), /no `diff --git` header/);
});

test("the first build diagnostic names the error, not the experiment list or the summary line", () => {
  const nextBuild = [
    "▲ Next.js (Turbopack)",
    "- Experiments (use with caution):",
    "  ⨯ agentUpgrade",
    "\x1b[31mError: Turbopack build failed with 1 error:\x1b[39m",
    "./app/layout.tsx:5:1",
    "Error: Module not found: Can't resolve './leger.css'",
  ].join("\n");
  assert.equal(firstLine(nextBuild, BUILD_PATTERNS), "Error: Module not found: Can't resolve './leger.css'");
  const turbopack = "  ⨯ agentUpgrade\nError: Turbopack build failed with 7 errors:\nError: It is not allowed to define inline \"use cache\" functions";
  assert.equal(firstLine(turbopack, BUILD_PATTERNS), 'Error: It is not allowed to define inline "use cache" functions');
  const haxe = "exit 1: haxe/todoapp/app/TodoDetailPage.hx:56: lines 56-65 : [NXHX-ROUTE-PARAM-MISSING-0001] Params are missing\nBuild failure";
  assert.match(firstLine(haxe, BUILD_PATTERNS), /TodoDetailPage\.hx:56/);
  assert.equal(firstLine("plain failure\nsecond", BUILD_PATTERNS), "plain failure", "with no match, the first line");
});

test("a bundler crash shows its error line and its first cause", () => {
  const crash = [
    "exit 1: ▲ Next.js (Turbopack)",
    "  ⨯ agentUpgrade",
    "FATAL: An unexpected Turbopack error occurred:",
    "Failed to write app endpoint /page",
    "> Build error occurred",
    "Error [TurbopackInternalError]: Failed to write app endpoint /page",
    "",
    "Caused by:",
    "- the chunking context (unknown) does not support external modules (request: node:fs)",
    "",
    "Debug info:",
  ].join("\n");
  assert.equal(
    buildDiagnostic(crash),
    "Error [TurbopackInternalError]: Failed to write app endpoint /page (caused by: the chunking context (unknown) does not support external modules (request: node:fs))",
  );
  assert.equal(buildDiagnostic("Type error: Type 'string' is not assignable\n  197 | code"), "Type error: Type 'string' is not assignable");
});

test("the generated-Hooks lint list is the one that the example build lints", () => {
  const source = fs.readFileSync(path.join(ROOT, "scripts/examples/todoapp-next.mjs"), "utf8");
  const block = /async function verifyReactLint\(\) \{\s*const files = \[([^\]]*)\];/.exec(source);
  assert.ok(block, "scripts/examples/todoapp-next.mjs still declares verifyReactLint's file list");
  const files = [...block[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(HAXE_LINTED_MODULES, files);
});

test("options: --only, --json, and --logs", () => {
  assert.deepEqual(parseArgs([]), { only: null, json: false, logs: null });
  assert.deepEqual(parseArgs(["--only", "M01,M12c", "--json"]).only, ["M01", "M12c"]);
  assert.equal(parseArgs(["--logs", "logs"]).logs, path.resolve("logs"));
  assert.throws(() => parseArgs(["--only"]), /needs a value/);
  assert.throws(() => parseArgs(["--only", "1,2"]), /ids such as M01/);
  assert.throws(() => parseArgs(["--fast"]), /unknown option/);
});

// ------------------------------------------------------------ the mistake folders

const CATALOGUE = fs.readFileSync(path.join(ROOT, "docs/dx-mistake-catalogue.md"), "utf8");
const mistakes = loadMistakes(ROOT);

test("the catalogue's 20 rows each have a counted mistake folder with the row copied unchanged", () => {
  const ids = [...CATALOGUE.matchAll(/^\| (M\d{2}) \| ([^|]+) \|/gm)].map((match) => [match[1], match[2].trim()]);
  assert.equal(ids.length, 20);
  for (const [id, sentence] of ids) {
    const mistake = mistakes.find((item) => item.id === id);
    assert.ok(mistake, `${id} has a folder`);
    assert.equal(mistake.counted, true, `${id} counts in the D4 rule`);
    assert.equal(mistake.catalogue.mistake, sentence, `${id} keeps the catalogue's mistake sentence`);
  }
  for (const mistake of mistakes.filter((item) => item.counted === false)) {
    assert.ok(ids.some(([id]) => id === mistake.catalogue.id), `${mistake.id} is a variant of a catalogue row`);
  }
});

test("every mistake patch applies to the current app files on both sides", (t) => {
  for (const mistake of mistakes) {
    for (const side of SIDES) {
      const text = fs.readFileSync(mistake.patches[side], "utf8");
      const sources = [...text.matchAll(/^diff --git a\/(\S+) b\/\S+$/gm)].map((match) => match[1]);
      const directory = temporary(t);
      for (const file of sources) {
        fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
        fs.copyFileSync(path.join(ROOT, file), path.join(directory, file));
      }
      assert.doesNotThrow(() => applyPatch(mistake.patches[side], directory), `${mistake.id}/${side}.patch applies`);
    }
  }
});
