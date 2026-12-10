import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { addedCodes, baselineHistory } from "./diagnostic-inventory.mjs";

// The inventory reads its own file, at this path, in each earlier commit.
const SELF = "scripts/testing/diagnostic-inventory.mjs";
// Made-up codes. No source raises them, so the inventory ignores this file's
// copies of them when it scans the lanes' test files.
const KEPT = "NXHX-DEMO-KEPT-0001";
const ADDED = "NXHX-DEMO-ADDED-0002";
const REMOVED = "NXHX-DEMO-REMOVED-0003";

// The child Git processes must use the temporary repository, not the one
// that a Git hook names in GIT_DIR or GIT_INDEX_FILE.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));

function git(root, args) {
  const config = [
    "-c", "user.name=inventory-test",
    "-c", "user.email=inventory-test@example.invalid",
    "-c", "commit.gpgsign=false",
    "-c", "core.hooksPath=/dev/null",
  ];
  const result = spawnSync("git", [...config, ...args], { cwd: root, env: ENV, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

// The list in the layout that the inventory reads, with lines around it so
// that Git still sees a renamed file as the same file.
function inventory(...codes) {
  const filler = Array.from({ length: 12 }, (_, index) => `// unchanged line ${index}\n`).join("");
  return `${filler}const UNASSERTED_BASELINE = [\n${codes.map((code) => `  "${code}",\n`).join("")}];\n${filler}`;
}

function commit(root, files, message) {
  for (const [relative, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), text);
  }
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", message]);
  return git(root, ["rev-parse", "HEAD"]);
}

function repository(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "nextjshx-inventory-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, ["init", "-q", "-b", "main"]);
  return root;
}

const added = (current, root, inActions = false) => addedCodes(current, baselineHistory(root, inActions).versions);

// nxhx-s8y.1.18: the governance concurrency group lets a newer push replace a
// pending run. When push A adds a code to the list and its run is replaced,
// push B used to compare only with A, so the code passed. Every earlier
// version on the first-parent history of HEAD now counts.
test("a code added by a push whose CI run was replaced still fails the next push", (t) => {
  const root = repository(t);
  const before = commit(root, { [SELF]: inventory(KEPT) }, "main before push A");
  commit(root, { [SELF]: inventory(KEPT, ADDED) }, "push A: a newer push replaced its pending run");
  commit(root, { "notes.md": "unrelated\n" }, "push B");
  assert.deepEqual(added([KEPT, ADDED], root), [{ code: ADDED, revision: before }]);
  // The same holds after a red run, and for a list that only shrinks the
  // check passes.
  assert.deepEqual(added([KEPT], root), []);
});

test("a code that came back after an earlier commit removed it fails too", (t) => {
  const root = repository(t);
  commit(root, { [SELF]: inventory(KEPT, REMOVED) }, "start");
  const removed = commit(root, { [SELF]: inventory(KEPT) }, "a lane asserts REMOVED");
  commit(root, { [SELF]: inventory(KEPT, REMOVED) }, "the lane stops asserting it");
  assert.deepEqual(added([KEPT, REMOVED], root), [{ code: REMOVED, revision: removed }]);
});

test("the commits of a merged branch do not count, only the first-parent history", (t) => {
  const root = repository(t);
  commit(root, { [SELF]: inventory(KEPT, REMOVED) }, "main");
  git(root, ["switch", "-q", "-c", "topic"]);
  commit(root, { [SELF]: inventory(KEPT) }, "topic removes REMOVED for a while");
  commit(root, { [SELF]: inventory(KEPT, REMOVED) }, "topic puts it back");
  git(root, ["switch", "-q", "main"]);
  commit(root, { "notes.md": "main moves on\n" }, "main moves on");
  git(root, ["merge", "-q", "--no-ff", "topic", "-m", "merge topic"]);
  assert.deepEqual(added([KEPT, REMOVED], root), []);
});

test("a renamed inventory keeps its history, and a deleted one does not hide it", (t) => {
  const root = repository(t);
  commit(root, { [SELF]: inventory(KEPT) }, "start");
  fs.mkdirSync(path.join(root, "scripts/checks"), { recursive: true });
  git(root, ["mv", SELF, "scripts/checks/old-inventory.mjs"]);
  git(root, ["commit", "-q", "-m", "move it away"]);
  const moved = git(root, ["rev-parse", "HEAD"]);
  git(root, ["mv", "scripts/checks/old-inventory.mjs", SELF]);
  fs.writeFileSync(path.join(root, SELF), inventory(KEPT, ADDED));
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "move it back and add a code"]);
  assert.deepEqual(added([KEPT, ADDED], root), [{ code: ADDED, revision: moved }]);

  const deleted = repository(t);
  const first = commit(deleted, { [SELF]: inventory(KEPT) }, "start");
  git(deleted, ["rm", "-q", SELF]);
  git(deleted, ["commit", "-q", "-m", "delete it"]);
  commit(deleted, { [SELF]: inventory(KEPT, ADDED) }, "create it again with a new code");
  assert.deepEqual(added([KEPT, ADDED], deleted), [{ code: ADDED, revision: first }]);
});

test("CI needs the full history: a shallow clone fails in GitHub Actions and is reported elsewhere", (t) => {
  const root = repository(t);
  commit(root, { [SELF]: inventory(KEPT) }, "start");
  commit(root, { [SELF]: inventory(KEPT, ADDED) }, "add a code");
  const shallow = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "nextjshx-inventory-shallow-"));
  t.after(() => fs.rmSync(shallow, { recursive: true, force: true }));
  git(shallow, ["clone", "-q", "--depth", "1", `file://${root}`, "."]);
  assert.throws(
    () => baselineHistory(shallow, true),
    /^Error: this clone is shallow, so it lacks earlier versions of UNASSERTED_BASELINE \(CI needs fetch-depth: 0\)$/,
  );
  const history = baselineHistory(shallow, false);
  assert.equal(history.shallow, true);
  assert.deepEqual(addedCodes([KEPT, ADDED], history.versions), []);
});
