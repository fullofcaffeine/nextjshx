import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { compilePattern } from "../testing/test-lanes.mjs";
import { findFreezeProblems, FreezeFailure, MANIFEST, RECORD, updateManifest } from "./freeze.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const STAMP = { date: "2026-01-01", madeFrom: "0".repeat(40) };

function write(root, files) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}

// A Git repository with a frozen folder, a frozen file, an ignored file in the
// frozen folder, and a free file. The record holds the manifest's SHA-256.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "nextjshx-freeze-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: root, env }).status, 0);
  write(root, {
    ".gitignore": "build/\n",
    "twin/app.ts": "export const a = 1;\n",
    "twin/build/out.js": "generated\n",
    "spec.mjs": "test\n",
    "free.md": "free\n",
    [MANIFEST]: `${JSON.stringify({ frozen: { D1: ["twin/"], D4: ["twin/", "spec.mjs"] }, files: [] })}\n`,
    [RECORD]: "",
  });
  const written = updateManifest(root, STAMP);
  assert.equal(written.files, 2);
  write(root, { [RECORD]: `| ${written.digest} |\n` });
  return root;
}

test("a recorded manifest passes; ignored and unfrozen files do not matter", (t) => {
  const root = fixture(t);
  assert.deepEqual(findFreezeProblems(root), []);
  write(root, { "free.md": "changed\n", "twin/build/out.js": "rebuilt\n", "twin/build/new.js": "new\n" });
  assert.deepEqual(findFreezeProblems(root), []);
});

test("a changed, missing, or new frozen file fails and is named", (t) => {
  const root = fixture(t);
  write(root, { "twin/app.ts": "export const a = 2;\n", "twin/extra.ts": "export {};\n" });
  fs.rmSync(path.join(root, "spec.mjs"));
  assert.deepEqual(findFreezeProblems(root), ["missing: spec.mjs", "changed: twin/app.ts", "not listed: twin/extra.ts"]);
});

test("an updated manifest fails until the record holds its new SHA-256", (t) => {
  const root = fixture(t);
  write(root, { "twin/app.ts": "export const a = 2;\n" });
  const written = updateManifest(root, STAMP);
  assert.deepEqual(findFreezeProblems(root), [
    `not recorded: ${RECORD} does not record the SHA-256 of ${MANIFEST} (${written.digest})`,
  ]);
  write(root, { [RECORD]: `| old | ${written.digest} |\n` });
  assert.deepEqual(findFreezeProblems(root), []);
});

test("update writes nothing when no frozen file changed, and refuses an empty frozen path", (t) => {
  const root = fixture(t);
  const before = fs.readFileSync(path.join(root, MANIFEST), "utf8");
  assert.equal(updateManifest(root, { date: "2030-01-01", madeFrom: "1".repeat(40) }), null);
  assert.equal(fs.readFileSync(path.join(root, MANIFEST), "utf8"), before);
  const manifest = JSON.parse(before);
  manifest.frozen.D4.push("gone/");
  write(root, { [MANIFEST]: JSON.stringify(manifest) });
  assert.throws(() => updateManifest(root, STAMP), (error) => error instanceof FreezeFailure && /gone\//.test(error.message));
});

test("the manifest lists files as sorted { path, sha256 } entries and rejects a repeated or malformed entry", (t) => {
  const root = fixture(t);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, MANIFEST), "utf8"));
  assert.deepEqual(manifest.files.map((item) => Object.keys(item)), [["path", "sha256"], ["path", "sha256"]]);
  assert.deepEqual(manifest.files.map((item) => item.path), ["spec.mjs", "twin/app.ts"]);
  for (const files of [[...manifest.files, manifest.files[0]], [{ path: "spec.mjs", sha256: "abc" }], { "spec.mjs": "0".repeat(64) }]) {
    write(root, { [MANIFEST]: JSON.stringify({ ...manifest, files }) });
    assert.throws(() => findFreezeProblems(root), (error) => error instanceof FreezeFailure && /"files"/.test(error.message));
  }
});

test("the freeze lane runs when any frozen path changes", () => {
  const { frozen } = JSON.parse(fs.readFileSync(path.join(ROOT, MANIFEST), "utf8"));
  const lanes = JSON.parse(fs.readFileSync(path.join(ROOT, "config/test-lanes.json"), "utf8")).lanes;
  const lane = lanes.find(({ id }) => id === "benchmark.freeze");
  assert(lane !== undefined, "config/test-lanes.json has no benchmark.freeze lane");
  const uncovered = [...new Set(Object.values(frozen).flat()), MANIFEST, RECORD]
    .map((frozenPath) => (frozenPath.endsWith("/") ? `${frozenPath}new-file` : frozenPath))
    .filter((sample) => !lane.paths.some((pattern) => compilePattern(pattern).test(sample)));
  assert.deepEqual(uncovered, []);
});
