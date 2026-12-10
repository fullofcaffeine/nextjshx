import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOW = fs.readFileSync(path.resolve(HERE, "../../.github/workflows/governance.yml"), "utf8");

// Runs one checker function (validate_workflows by default) with `workflow`
// in place of governance.yml and returns the checker's failure message, or
// "OK".
const CHECK_WORKFLOW = `
import sys
sys.path.insert(0, sys.argv[1])
import check_security_tooling as checker
workflow = sys.stdin.read()
read_text = checker.read_text
checker.read_text = lambda path: workflow if path == checker.WORKFLOW else read_text(path)
try:
    getattr(checker, sys.argv[2])()
except checker.SecurityToolingFailure as error:
    print(error)
else:
    print("OK")
`;

function checkWorkflow(workflow, check = "validate_workflows") {
  const result = spawnSync("python3", ["-I", "-B", "-c", CHECK_WORKFLOW, HERE, check], {
    encoding: "utf8",
    input: workflow,
  });
  assert.equal(result.status, 0, `python3 did not run the checker: ${result.error?.message ?? result.stderr}`);
  return result.stdout.trim();
}

function replaceOnce(source, from, to) {
  assert.equal(source.split(from).length, 2, `governance.yml must hold ${JSON.stringify(from)} once`);
  return source.replace(from, to);
}

// Replaces the first `from` inside the job `job` of the real workflow.
function inJob(job, from, to) {
  const start = WORKFLOW.indexOf(`\n  ${job}:\n`);
  assert.notEqual(start, -1, `governance.yml has no job ${job}`);
  const at = WORKFLOW.indexOf(from, start);
  const next = WORKFLOW.slice(start + 1).search(/\n {2}[A-Za-z0-9_-]+:\n/);
  assert(at !== -1 && (next === -1 || at < start + 1 + next), `job ${job} has no ${JSON.stringify(from)}`);
  return WORKFLOW.slice(0, at) + to + WORKFLOW.slice(at + from.length);
}

test("the real governance workflow passes the workflow policy", () => {
  assert.equal(checkWorkflow(WORKFLOW), "OK");
});

// nxhx-s8y.1.18: these rules were substring matches, so a commented-out line
// still passed. Each required line must now be a whole line at its YAML
// indentation, like the hook command rule.
test("a commented-out, extended, or moved required job line fails", () => {
  const cases = [
    [
      inJob("baseline-test-harness", "          fetch-depth: 0\n", "          # fetch-depth: 0\n"),
      "governance job baseline-test-harness lost required line: fetch-depth: 0",
    ],
    [
      inJob("secret-scan", "          fetch-depth: 0\n", "          #fetch-depth: 0\n"),
      "governance job secret-scan lost required line: fetch-depth: 0",
    ],
    [
      inJob("baseline-test-harness", "        run: npm run test:harness\n", "        run: npm run test:harness || true\n"),
      "governance job baseline-test-harness lost required line: run: npm run test:harness",
    ],
    [
      inJob(
        "secret-scan",
        "        run: bash scripts/security/run-gitleaks.sh\n",
        "        # run: bash scripts/security/run-gitleaks.sh\n        run: true\n",
      ),
      "governance job secret-scan lost required line: run: bash scripts/security/run-gitleaks.sh",
    ],
    [
      inJob("baseline-test-harness", "          fetch-depth: 0\n", "        fetch-depth: 0\n"),
      "governance job baseline-test-harness lost required line: fetch-depth: 0",
    ],
  ];
  for (const [workflow, message] of cases) {
    assert.equal(checkWorkflow(workflow), message);
  }
});

// nxhx-s8y.1.106: an npm ci failure in the nightly release watch turned the
// run red. The job continues on error as a whole; its step-level
// continue-on-error does not cover the install step.
test("the nightly release watch must continue on error as a whole job", () => {
  const stepOnly = inJob("stable-release-watch", "    continue-on-error: true\n", "");
  assert.match(stepOnly, /\n {8}continue-on-error: true\n {8}run: npm run drift:releases\n/);
  assert.equal(
    checkWorkflow(stepOnly),
    "governance job stable-release-watch lost required line: continue-on-error: true",
  );
});

// Review of 594a614 (nxhx-s8y.1.58, nxhx-s8y.1.59): only the top-level
// concurrency block may exist. A job's own block with cancel-in-progress: true
// could cancel a started run of main.
test("a job-level concurrency block fails", () => {
  const block = "    concurrency:\n      group: harness-${{ github.ref }}\n      cancel-in-progress: true\n";
  const withJobBlock = inJob("baseline-test-harness", "    runs-on: ubuntu-latest\n", `    runs-on: ubuntu-latest\n${block}`);
  assert.match(checkWorkflow(withJobBlock), /^governance\.yml:\d+ sets a job-level concurrency block/);
  const flow = inJob("baseline-test-harness", "    runs-on: ubuntu-latest\n", "    runs-on: ubuntu-latest\n    concurrency: { group: x, cancel-in-progress: true }\n");
  assert.match(checkWorkflow(flow), /^governance\.yml:\d+ sets a job-level concurrency block/);
});

// Review of 792514c (nxhx-s8y.1.59): the rule passed each of these lines,
// because it looked for "lix download" or "haxelib install" with one space
// and only checked how the line started. Now a workflow line that names lix
// or haxelib must be exactly one of the retried commands, on its own line.
const LIX_LINE = "          bash scripts/ci/retry.sh npx --no-install lix download\n";
const FORMATTER_LINE = "        run: bash scripts/ci/retry.sh npx --no-install haxelib install formatter 1.18.0 --quiet\n";

test("the real governance workflow runs every Haxe download through the retry script", () => {
  assert.equal(checkWorkflow(WORKFLOW, "validate_download_retries"), "OK");
});

test("a download line with options, quotes, a continuation, or a second command fails", () => {
  const lixFirst = (to) => inJob("haxe-format", LIX_LINE, to);
  const cases = {
    "lix --silent download": lixFirst("          bash scripts/ci/retry.sh npx --no-install lix --silent download\n"),
    "haxelib --quiet install": replaceOnce(
      WORKFLOW,
      FORMATTER_LINE,
      "        run: bash scripts/ci/retry.sh npx --no-install haxelib --quiet install formatter 1.18.0\n",
    ),
    "backslash continuation": lixFirst("          bash scripts/ci/retry.sh npx --no-install lix \\\n          download\n"),
    "quoted lix": lixFirst('          bash scripts/ci/retry.sh npx --no-install "lix" download\n'),
    "|| true": lixFirst("          bash scripts/ci/retry.sh npx --no-install lix download || true\n"),
    "; npx lix download": lixFirst("          bash scripts/ci/retry.sh npx --no-install lix download; npx lix download\n"),
    "no retry": lixFirst("          npx --no-install lix download\n"),
  };
  for (const [label, workflow] of Object.entries(cases)) {
    assert.match(
      checkWorkflow(workflow, "validate_download_retries"),
      /^governance\.yml:\d+ names lix or haxelib but is not exactly a retried download command: /,
      label,
    );
  }
});

test("a retried download that YAML joins with the next line fails", () => {
  const cases = {
    // A folded block joins its lines with spaces, so the next line extends the command.
    "folded block": inJob(
      "haxe-format",
      "        run: |\n          npm ci --ignore-scripts\n" + LIX_LINE,
      "        run: >\n          npm ci --ignore-scripts\n" + LIX_LINE,
    ),
    // So does a deeper line under a one-line run.
    "plain continuation": replaceOnce(WORKFLOW, FORMATTER_LINE, `${FORMATTER_LINE}          || true\n`),
  };
  for (const [label, workflow] of Object.entries(cases)) {
    assert.match(
      checkWorkflow(workflow, "validate_download_retries"),
      /^governance\.yml:\d+ must keep the retried download on its own line, in a one-line run: or a run: \| block/,
      label,
    );
  }
});
