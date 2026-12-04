// Offline tests for the lockfile audit. They prove the checks that keep an
// audit from passing while it checks less than it should. The npm audit run
// and the archive download need the network; security:audit runs them.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  archiveDigestProblems,
  lockProblems,
  reviewedArchiveProblems,
  selectLockfiles,
  unauditedPackages,
} from "./audit-lockfiles.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const readJson = (relative) => JSON.parse(fs.readFileSync(path.join(ROOT, relative), "utf8"));
const RECORD = readJson("support_matrix.json").toolchain.genesTooling;

test("every tracked package-lock.json is selected, and another lockfile is refused", () => {
  const { lockfiles, problems } = selectLockfiles([
    "package.json",
    "package-lock.json",
    "benchmarks/twin/package-lock.json",
    "apps/web/yarn.lock",
    "apps/api/pnpm-lock.yaml",
    "apps/cli/npm-shrinkwrap.json",
  ]);
  assert.deepEqual(lockfiles, ["benchmarks/twin/package-lock.json", "package-lock.json"]);
  assert.equal(problems.length, 3);
  for (const file of ["apps/web/yarn.lock", "apps/api/pnpm-lock.yaml", "apps/cli/npm-shrinkwrap.json"]) {
    assert.ok(problems.some((problem) => problem.startsWith(`${file}: `)), file);
  }
});

test("no tracked lockfile is a failure, not an empty pass", () => {
  assert.deepEqual(selectLockfiles(["package.json"]).problems, ["Git tracks no package-lock.json, so there is nothing to audit"]);
});

test("an empty lockfile that locks none of the declared dependencies is refused", () => {
  // The shape of the removed tests/clientification-boundaries/next-app lockfile.
  const lock = { name: "fixture", version: "0.0.0", lockfileVersion: 3, requires: true, packages: {} };
  const manifest = { dependencies: { next: "1.0.0", react: "2.0.0" }, devDependencies: { typescript: "3.0.0" } };
  const [problem, ...rest] = lockProblems("app/package-lock.json", lock, manifest);
  assert.deepEqual(rest, []);
  assert.match(problem, /^app\/package-lock\.json: does not lock next, react, typescript, /);
});

test("a lockfile without a packages map is refused, and a complete one passes", () => {
  const manifest = { dependencies: { next: "1.0.0" } };
  assert.equal(lockProblems("a/package-lock.json", { lockfileVersion: 1, dependencies: {} }, manifest).length, 1);
  assert.equal(lockProblems("a/package-lock.json", { lockfileVersion: 3 }, manifest).length, 1);
  const complete = { lockfileVersion: 3, packages: { "": {}, "node_modules/next": { version: "1.0.0" } } };
  assert.deepEqual(lockProblems("a/package-lock.json", complete, manifest), []);
});

test("a package from outside the registry is unaudited, but links and workspace folders are not", () => {
  const lock = {
    packages: {
      "": { name: "root" },
      "tools/cli": { name: "cli" },
      "node_modules/cli": { resolved: "tools/cli", link: true },
      "node_modules/next": { version: "1.0.0", resolved: "https://registry.npmjs.org/next/-/next-1.0.0.tgz" },
      "node_modules/from-git": { version: "1.0.0", resolved: "git+ssh://git@example.com/a/b.git#0123456" },
      "tools/cli/node_modules/no-source": { version: "2.0.0" },
    },
  };
  assert.deepEqual(
    unauditedPackages(lock).map((entry) => [entry.key, entry.name]),
    [
      ["node_modules/from-git", "from-git"],
      ["tools/cli/node_modules/no-source", "no-source"],
    ],
  );
});

test("only the exact reviewed archive may skip npm audit", () => {
  const exact = {
    key: `node_modules/${RECORD.name}`,
    name: RECORD.name,
    version: RECORD.version,
    resolved: RECORD.archiveUrl,
    integrity: RECORD.npmIntegrity,
  };
  assert.deepEqual(reviewedArchiveProblems("package-lock.json", [exact], RECORD), []);
  const moved = { ...exact, resolved: RECORD.archiveUrl.replace(RECORD.version, "9.9.9") };
  const other = { ...exact, integrity: "sha512-AAAA" };
  const stranger = { key: "node_modules/other", name: "other", version: "1.0.0", resolved: "https://example.com/other.tgz" };
  assert.equal(reviewedArchiveProblems("package-lock.json", [moved, other, stranger], RECORD).length, 3);
});

test("archive bytes must match both the recorded SHA-256 and the npm integrity", () => {
  const bytes = Buffer.from("reviewed archive bytes");
  const record = {
    archiveUrl: "https://example.com/tooling.tgz",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    npmIntegrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
  };
  assert.deepEqual(archiveDigestProblems(bytes, record), []);
  const changed = Buffer.from("reviewed archive bytez");
  const problems = archiveDigestProblems(changed, record);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /has SHA-256 [0-9a-f]{64}, but support_matrix\.json records/);
  assert.match(problems[1], /has npm integrity sha512-/);
});

test("in this repository, every tracked lockfile is complete and only the reviewed archive skips npm audit", () => {
  const listed = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(listed.status, 0, listed.stderr);
  const { lockfiles, problems } = selectLockfiles(listed.stdout.split("\0").filter(Boolean));
  assert.deepEqual(problems, []);
  assert.ok(lockfiles.includes("package-lock.json"));
  const unaudited = [];
  for (const file of lockfiles) {
    const lock = readJson(file);
    assert.deepEqual(lockProblems(file, lock, readJson(path.posix.join(path.posix.dirname(file), "package.json"))), []);
    const entries = unauditedPackages(lock);
    assert.deepEqual(reviewedArchiveProblems(file, entries, RECORD), []);
    unaudited.push(...entries.map((entry) => `${file}#${entry.key}`));
  }
  assert.deepEqual(unaudited, [`package-lock.json#node_modules/${RECORD.name}`]);
});
