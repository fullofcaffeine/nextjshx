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

const record = (digest, signOff) =>
  `# Benchmark\n\nprose ${digest}\n\n## Freeze\n\n| Date | Manifest SHA-256 | Made from | Change | Sign-off |\n| --- | --- | --- | --- | --- |\n| 2026-01-01 | \`${digest}\` | \`0000000\` | Test. | ${signOff} |\n\n## Later\n`;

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
  // pending switch; only the pre-commit hook sets it.
  assert(lane.groups.includes("smoke") && lane.groups.includes("harness") && lane.hook);
  const hooks = (name) => fs.readFileSync(path.join(ROOT, "scripts/hooks", name), "utf8");
  assert.match(hooks("pre-commit"), /^export NEXTJSHX_FREEZE_ALLOW_PENDING=1$/m);
  assert.doesNotMatch(hooks("pre-push"), /NEXTJSHX_FREEZE_ALLOW_PENDING/);
});
