import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { compilePattern } from "../testing/test-lanes.mjs";
import { findFreezeProblems, FreezeFailure, MANIFEST, PENDING, RECORD, signOffCell, updateManifest } from "./freeze.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const STAMP = { date: "2026-01-01", madeFrom: "0".repeat(40) };
const HOOK = { allowPending: true };

function write(root, files) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}

function git(root, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const config = ["-c", "user.name=freeze-test", "-c", "user.email=freeze-test@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];
  const result = spawnSync("git", [...config, ...args], { cwd: root, env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

const row = (digest, signOff) => `| 2026-01-01 | \`${digest}\` | \`0000000\` | Test. | ${signOff} |\n`;
// A record whose Freeze table has the row for `digest`, then the `later` rows.
const record = (digest, signOff, later = "") =>
  `# Benchmark\n\nprose ${digest}\n\n## Freeze\n\n| Date | Manifest SHA-256 | Made from | Change | Sign-off |\n| --- | --- | --- | --- | --- |\n${row(digest, signOff)}${later}\n## Later\n`;

// A Git repository with a frozen folder (with its own frozen .gitignore), a
// frozen file, a free file, and a Freeze table whose row says `pending review`.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "nextjshx-freeze-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, ["init", "-q"]);
  write(root, {
    ".gitignore": "*.log\n",
    "twin/.gitignore": "build/\n",
    "twin/app.ts": "export const a = 1;\n",
    "twin/build/out.js": "generated\n",
    "spec.mjs": "test\n",
    "free.md": "free\n",
    [MANIFEST]: `${JSON.stringify({ frozen: { D1: ["twin/"], D4: ["twin/", "spec.mjs"] }, files: [] })}\n`,
    [RECORD]: "",
  });
  const written = updateManifest(root, STAMP);
  assert.equal(written.files, 3);
  write(root, { [RECORD]: record(written.digest, PENDING) });
  return { root, digest: written.digest };
}

test("a pending row passes in hook mode only; ignored output and unfrozen files do not matter", (t) => {
  const { root, digest } = fixture(t);
  assert.deepEqual(findFreezeProblems(root, HOOK), []);
  assert.deepEqual(findFreezeProblems(root), [
    `pending review: the row for ${digest} in ${RECORD} has no verdict yet; CI and pre-push need "Verdict: approved <commit> by <reviewer>"`,
  ]);
  write(root, { "free.md": "changed\n", "free.log": "log\n", "twin/build/out.js": "rebuilt\n", "twin/build/new.js": "new\n" });
  assert.deepEqual(findFreezeProblems(root, HOOK), []);
});

test("a changed, missing, or new frozen file fails and is named", (t) => {
  const { root } = fixture(t);
  write(root, { "twin/app.ts": "export const a = 2;\n", "twin/extra.ts": "export {};\n" });
  fs.rmSync(path.join(root, "spec.mjs"));
  assert.deepEqual(findFreezeProblems(root, HOOK), ["missing: spec.mjs", "changed: twin/app.ts", "not listed: twin/extra.ts"]);
});

test("a file in a frozen folder that a rule outside the frozen files ignores fails and is named", (t) => {
  const { root } = fixture(t);
  write(root, { "twin/M21/meta.json": "{}\n", "twin/debug.log": "log\n", ".git/info/exclude": "M21/\n" });
  const problems = findFreezeProblems(root, HOOK);
  assert.equal(problems.length, 2, JSON.stringify(problems));
  assert.match(problems[0], /^hidden: twin\/M21\/ \(ignored by .*info\/exclude:1, outside the frozen files\)$/);
  assert.equal(problems[1], "hidden: twin/debug.log (ignored by .gitignore:1, outside the frozen files)");
});

test("an OS metadata file in a frozen folder passes, but a folder with its name does not", (t) => {
  const { root } = fixture(t);
  // Finder and Windows Explorer write these files; the root .gitignore hides
  // them, and neither the D4 runner nor the D1 counter reads them.
  write(root, {
    ".gitignore": "*.log\n.DS_Store\nThumbs.db\n",
    "twin/.DS_Store": "finder\n",
    "twin/build/.DS_Store": "finder\n",
    "twin/finder-only/.DS_Store": "finder\n",
    "twin/finder-only/Thumbs.db": "explorer\n",
  });
  assert.deepEqual(findFreezeProblems(root, HOOK), []);
  write(root, { "twin/M30/.DS_Store/meta.json": "{}\n", "twin/M31/Thumbs.db/meta.json": "{}\n" });
  assert.deepEqual(findFreezeProblems(root, HOOK), [
    "hidden: twin/M30/.DS_Store/ (ignored by .gitignore:2, outside the frozen files)",
    "hidden: twin/M31/Thumbs.db/ (ignored by .gitignore:3, outside the frozen files)",
  ]);
});

test("the row must name the manifest SHA-256 in the Freeze table and carry a sign-off", (t) => {
  const { root, digest } = fixture(t);
  write(root, { [RECORD]: record("f".repeat(64), PENDING) });
  assert.deepEqual(findFreezeProblems(root, HOOK), [
    `not recorded: the Freeze table in ${RECORD} has no row for the SHA-256 of ${MANIFEST} (${digest})`,
  ]);
  write(root, { [RECORD]: record(digest, "") });
  assert.deepEqual(findFreezeProblems(root, HOOK), [
    `not signed off: the row for ${digest} in ${RECORD} must say "${PENDING}" or "Verdict: approved <commit> by <reviewer>", not ""`,
  ]);
  assert.equal(signOffCell(record(digest, "ok").replace("## Freeze", "## Other"), digest), null);
});

test("a verdict passes in strict mode only when its commit holds this exact manifest", (t) => {
  const { root, digest } = fixture(t);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "freeze"]);
  const approved = git(root, ["rev-parse", "--short", "HEAD"]);
  write(root, { [RECORD]: record(digest, `Verdict: approved ${approved} by claude-fable-5-2`) });
  assert.deepEqual(findFreezeProblems(root), []);
  // A later manifest cannot borrow the verdict of an earlier commit.
  write(root, { "twin/app.ts": "export const a = 2;\n" });
  const next = updateManifest(root, STAMP);
  write(root, { [RECORD]: record(next.digest, `Verdict: approved ${approved} by claude-fable-5-2`) });
  assert.deepEqual(findFreezeProblems(root, HOOK), [
    `not approved: the verdict names ${approved}, but ${MANIFEST} at that commit is not this manifest (${next.digest})`,
  ]);
});

test("a verdict that names a commit this clone does not have says so", (t) => {
  const { root, digest } = fixture(t);
  // A squash or a rebase gives the approved commit a new hash, and a shallow
  // clone lacks it; the verdict then names a commit that Git cannot find.
  const missing = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
  write(root, { [RECORD]: record(digest, `Verdict: approved ${missing} by claude-fable-5-2`) });
  assert.deepEqual(findFreezeProblems(root), [
    `not approved: the verdict names ${missing}: commit not found (merge freeze branches with --no-ff, and use a full clone)`,
  ]);
});

test("only the last row of the Freeze table can sign off, so a rollback to an earlier row fails", (t) => {
  const { root, digest } = fixture(t);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "freeze"]);
  const verdict = `Verdict: approved ${git(root, ["rev-parse", "--short", "HEAD"])} by claude-fable-5-2`;
  write(root, { "twin/app.ts": "export const a = 2;\n" });
  const next = updateManifest(root, STAMP);
  write(root, { [RECORD]: record(digest, verdict, row(next.digest, PENDING)) });
  assert.deepEqual(findFreezeProblems(root, HOOK), []);
  // Restore the files and the manifest of the approved first row.
  git(root, ["checkout", "HEAD", "--", "twin/app.ts", MANIFEST]);
  const rolledBack = `not current: the row for ${digest} is not the last row of the Freeze table in ${RECORD}; the last row is for ${next.digest}`;
  assert.deepEqual(findFreezeProblems(root), [rolledBack]);
  assert.deepEqual(findFreezeProblems(root, HOOK), [rolledBack]);
  // A manifest may come back in a new last row, for example after a rejection.
  write(root, { [RECORD]: record(digest, "Changes requested 0000000 by claude-fable-5-2.", row(next.digest, PENDING) + row(digest, verdict)) });
  assert.deepEqual(findFreezeProblems(root), []);
});

test("a Freeze table line that does not parse fails, so a broken later row cannot make a rollback current", (t) => {
  const { root, digest } = fixture(t);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "freeze"]);
  const verdict = `Verdict: approved ${git(root, ["rev-parse", "--short", "HEAD"])} by claude-fable-5-2`;
  write(root, { "twin/app.ts": "export const a = 2;\n" });
  const next = updateManifest(root, STAMP);
  // Roll back to the approved first row, and break the later row in ways that
  // the old parser skipped. Lines 7 and 8 are the header and the delimiter.
  git(root, ["checkout", "HEAD", "--", "twin/app.ts", MANIFEST]);
  const later = row(next.digest, PENDING);
  const notRow = (line) => `unparsable: line ${line} of ${RECORD} is not a row of the Freeze table: five cells, with the manifest SHA-256 in backticks`;
  for (const broken of [
    later.replace(/`/g, ""),
    later.replace(/^\| /, ""),
    later.replace("| Test. |", "| Test. | extra |"),
    later.replace("Test.", "Test | more"),
  ]) {
    write(root, { [RECORD]: record(digest, verdict, broken) });
    assert.deepEqual(findFreezeProblems(root), [notRow(10)], JSON.stringify(broken));
    assert.equal(signOffCell(record(digest, verdict, broken), digest), null);
  }
  // An escaped pipe is text inside a cell, as in Markdown.
  write(root, { [RECORD]: record(digest, "Changes requested 0000000 by claude-fable-5-2.", later + row(digest, verdict).replace("Test.", "Test \\| more")) });
  assert.deepEqual(findFreezeProblems(root), []);
  // A row after a blank line is outside the table, and so is a second table.
  write(root, { [RECORD]: record(digest, verdict, `\n${later}`) });
  assert.deepEqual(findFreezeProblems(root), [
    `unparsable: line 11 of ${RECORD} holds a "|" outside the Freeze table, which is one block of lines with no blank line in it`,
  ]);
  const header = "| Date | Manifest SHA-256 | Made from | Change | Sign-off |\n";
  write(root, { [RECORD]: record(digest, verdict).replace(header, header.replace("Sign-off", "Approval")) });
  assert.deepEqual(findFreezeProblems(root), [
    `unparsable: line 7 of ${RECORD} is not the header row of the Freeze table: | Date | Manifest SHA-256 | Made from | Change | Sign-off |`,
  ]);
  write(root, { [RECORD]: record(digest, verdict).replace("| --- | --- | --- | --- | --- |", "| --- | --- |") });
  assert.deepEqual(findFreezeProblems(root), [`unparsable: line 8 of ${RECORD} is not the delimiter row of the Freeze table: | --- | --- | --- | --- | --- |`]);
});

test("a folder in benchmarks/dx-mistakes/ with no file but OS metadata files fails and is named", (t) => {
  const { root } = fixture(t);
  // The D4 runner reads every folder there as a mistake, from disk; Git does
  // not see a folder that holds nothing, or only ignored OS metadata files.
  const manifest = JSON.parse(fs.readFileSync(path.join(root, MANIFEST), "utf8"));
  manifest.frozen.D4.push("benchmarks/dx-mistakes/");
  write(root, {
    ".gitignore": "*.log\n.DS_Store\nThumbs.db\n",
    "benchmarks/dx-mistakes/M01/meta.json": "{}\n",
    "benchmarks/dx-mistakes/M01/.DS_Store": "finder\n",
    "benchmarks/dx-mistakes/.DS_Store": "finder\n",
    [MANIFEST]: JSON.stringify(manifest),
  });
  const written = updateManifest(root, STAMP);
  write(root, { [RECORD]: record(written.digest, PENDING) });
  assert.deepEqual(findFreezeProblems(root, HOOK), []);
  write(root, {
    "benchmarks/dx-mistakes/M21/.DS_Store": "finder\n",
    "benchmarks/dx-mistakes/M22/notes/Thumbs.db": "explorer\n",
  });
  fs.mkdirSync(path.join(root, "benchmarks/dx-mistakes/M23"));
  const empty = (folder) => `empty: benchmarks/dx-mistakes/${folder}/ holds no file but OS metadata files, and the D4 runner reads every folder there as a mistake`;
  assert.deepEqual(findFreezeProblems(root, HOOK), [empty("M21"), empty("M22"), empty("M23")]);
  // Elsewhere, such a folder is harmless and passes (see the OS metadata test).
});

test("update writes nothing when no frozen file changed, and refuses an empty frozen path", (t) => {
  const { root } = fixture(t);
  const before = fs.readFileSync(path.join(root, MANIFEST), "utf8");
  assert.equal(updateManifest(root, { date: "2030-01-01", madeFrom: "1".repeat(40) }), null);
  assert.equal(fs.readFileSync(path.join(root, MANIFEST), "utf8"), before);
  const manifest = JSON.parse(before);
  manifest.frozen.D4.push("gone/");
  write(root, { [MANIFEST]: JSON.stringify(manifest) });
  assert.throws(() => updateManifest(root, STAMP), (error) => error instanceof FreezeFailure && /gone\//.test(error.message));
});

test("the manifest lists files as sorted { path, sha256 } entries and rejects a repeated or malformed entry", (t) => {
  const { root } = fixture(t);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, MANIFEST), "utf8"));
  assert.deepEqual(manifest.files.map((item) => Object.keys(item)), [["path", "sha256"], ["path", "sha256"], ["path", "sha256"]]);
  assert.deepEqual(manifest.files.map((item) => item.path), ["spec.mjs", "twin/.gitignore", "twin/app.ts"]);
  for (const files of [[...manifest.files, manifest.files[0]], [{ path: "spec.mjs", sha256: "abc" }], { "spec.mjs": "0".repeat(64) }]) {
    write(root, { [MANIFEST]: JSON.stringify({ ...manifest, files }) });
    assert.throws(() => findFreezeProblems(root), (error) => error instanceof FreezeFailure && /"files"/.test(error.message));
  }
});

test("the freeze lane runs when any frozen path changes, and pre-push runs it in strict mode", () => {
  const { frozen } = JSON.parse(fs.readFileSync(path.join(ROOT, MANIFEST), "utf8"));
  const lanes = JSON.parse(fs.readFileSync(path.join(ROOT, "config/test-lanes.json"), "utf8")).lanes;
  const lane = lanes.find(({ id }) => id === "benchmark.freeze");
  assert(lane !== undefined, "config/test-lanes.json has no benchmark.freeze lane");
  const uncovered = [...new Set(Object.values(frozen).flat()), MANIFEST, RECORD]
    .map((frozenPath) => (frozenPath.endsWith("/") ? `${frozenPath}new-file` : frozenPath))
    .filter((sample) => !lane.paths.some((pattern) => compilePattern(pattern).test(sample)));
  assert.deepEqual(uncovered, []);
  // Pre-push runs the smoke lanes and CI the harness lanes, both without the
  // pending switch; only the pre-commit hook sets it. Pre-push unsets it
  // before the smoke lanes, in case the shell that pushes exported it.
  assert(lane.groups.includes("smoke") && lane.groups.includes("harness") && lane.hook);
  const hooks = (name) => fs.readFileSync(path.join(ROOT, "scripts/hooks", name), "utf8");
  assert.match(hooks("pre-commit"), /^export NEXTJSHX_FREEZE_ALLOW_PENDING=1$/m);
  const prePush = hooks("pre-push");
  const unset = prePush.search(/^unset NEXTJSHX_FREEZE_ALLOW_PENDING$/m);
  assert(unset !== -1, "pre-push must unset NEXTJSHX_FREEZE_ALLOW_PENDING");
  assert(unset < prePush.indexOf("run test:smoke"), "pre-push must unset NEXTJSHX_FREEZE_ALLOW_PENDING before the smoke lanes");
  assert.doesNotMatch(prePush, /NEXTJSHX_FREEZE_ALLOW_PENDING=/);
});
