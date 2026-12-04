// Offline tests for the lockfile audit. They prove the checks that keep an
// audit from passing while it checks less than it should. The decision on an
// npm audit run is tested on real runs recorded in
// fixtures/npm-audit-runs.json. The live npm audit and the archive download
// need the network; security:audit runs them.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  POLICIES,
  archiveDigestProblems,
  auditProblems,
  auditsAnyPackage,
  lockProblems,
  npmAuditArgs,
  npmEnvironment,
  reviewedArchiveProblems,
  selectLockfiles,
  unauditedPackages,
  withOneRetry,
} from "./audit-lockfiles.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const readJson = (relative) => JSON.parse(fs.readFileSync(path.join(ROOT, relative), "utf8"));
const RECORD = readJson("support_matrix.json").toolchain.genesTooling;
const RUNS = readJson("scripts/security/fixtures/npm-audit-runs.json").runs;

/** A recorded run as spawnSync returned it, and the policy it ran with. */
function recorded(name) {
  const { policy, status, stdout, stderr } = RUNS[name];
  return { run: { status, stdout: JSON.stringify(stdout, null, 2), stderr }, policy: POLICIES[policy] };
}

test("npm audit always runs online against the pinned registry, with its request log on", () => {
  for (const policy of Object.values(POLICIES)) {
    const args = npmAuditArgs("/repo/app", policy);
    assert.deepEqual(args.slice(0, 2), ["audit", "--package-lock-only"]);
    for (const flag of ["--no-offline", "--registry=https://registry.npmjs.org/", "--loglevel=http", "--json"]) {
      assert.ok(args.includes(flag), `${policy.scope}: ${flag}`);
    }
    assert.deepEqual(args.slice(-2), ["--prefix", "/repo/app"]);
    assert.ok(!args.some((arg) => arg.startsWith("--offline") || arg.startsWith("--prefer-offline")));
  }
});

test("--full includes every dependency type, and the CI policy still omits development dependencies", () => {
  const full = npmAuditArgs("app", POLICIES.full);
  for (const flag of ["--include=dev", "--include=optional", "--include=peer", "--audit-level=moderate"]) {
    assert.ok(full.includes(flag), flag);
  }
  assert.ok(!full.some((arg) => arg.startsWith("--omit")));
  const ci = npmAuditArgs("app", POLICIES.ci);
  for (const flag of ["--omit=dev", "--include=optional", "--include=peer", "--audit-level=high"]) {
    assert.ok(ci.includes(flag), flag);
  }
  assert.ok(!ci.includes("--include=dev"));
});

test("npm_config_ variables in the environment do not reach npm", () => {
  const env = npmEnvironment({
    PATH: "/usr/bin",
    HTTPS_PROXY: "http://proxy.example:8080",
    NODE_ENV: "production",
    npm_config_offline: "true",
    NPM_CONFIG_REGISTRY: "https://mirror.example/",
    npm_config_workspace: "tools/cli",
    npm_config_optional: "false",
    npm_lifecycle_event: "security:audit",
  });
  assert.deepEqual(env, {
    PATH: "/usr/bin",
    HTTPS_PROXY: "http://proxy.example:8080",
    NODE_ENV: "production",
    npm_lifecycle_event: "security:audit",
  });
});

test("a recorded vulnerable lockfile fails at the policy threshold", () => {
  const vulnerable = recorded("vulnerable");
  const problems = auditProblems(vulnerable.run, vulnerable.policy, true);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^high: lodash <=4\.17\.23: Command Injection in lodash \(https:\/\/github\.com\/advisories\//);
  assert.match(problems[1], /^critical: minimist 1\.0\.0 - 1\.2\.5: Prototype Pollution in minimist /);
  const full = recorded("low-and-moderate-full");
  const [moderate, ...rest] = auditProblems(full.run, full.policy, true);
  assert.deepEqual(rest, []);
  assert.match(moderate, /^moderate: micromatch <4\.0\.8: Regular Expression Denial of Service/);
});

test("a recorded advisory below the policy threshold passes", () => {
  // The CI policy blocks high and above: a low and a moderate advisory pass.
  const { run, policy } = recorded("low-and-moderate-ci");
  assert.equal(run.status, 0);
  assert.deepEqual(auditProblems(run, policy, true), []);
});

test("a recorded clean run passes because its log shows the registry answered", () => {
  const { run, policy } = recorded("clean");
  assert.deepEqual(auditProblems(run, policy, true), []);
});

test("an empty report from an offline run cannot pass", () => {
  // An offline run prints the same report as the clean run, and exits 0.
  const offline = recorded("offline");
  assert.deepEqual(JSON.parse(offline.run.stdout).vulnerabilities, JSON.parse(recorded("clean").run.stdout).vulnerabilities);
  assert.equal(offline.run.status, 0);
  const [problem, ...rest] = auditProblems(offline.run, offline.policy, true);
  assert.deepEqual(rest, []);
  assert.match(problem, /does not show https:\/\/registry\.npmjs\.org\/ answering the advisory request/);
  // A request to another registry is no evidence either.
  const elsewhere = { ...offline.run, stderr: "npm http fetch POST 200 https://mirror.example/-/npm/v1/security/advisories/bulk 9ms\n" };
  assert.equal(auditProblems(elsewhere, offline.policy, true).length, 1);
});

test("an empty report passes without a request only when the lockfile has nothing to audit", () => {
  const lock = (packages) => ({ lockfileVersion: 3, packages: { "": { name: "app" }, ...packages } });
  const devOnly = lock({ "node_modules/typescript": { version: "5.0.0", dev: true } });
  assert.equal(auditsAnyPackage(devOnly, POLICIES.ci), false);
  assert.equal(auditsAnyPackage(devOnly, POLICIES.full), true);
  assert.equal(auditsAnyPackage(lock({}), POLICIES.full), false);
  assert.equal(auditsAnyPackage(lock({ "node_modules/next": { version: "1.0.0" } }), POLICIES.ci), true);
  assert.equal(auditsAnyPackage(lock({ "tools/cli": { version: "0.0.0" } }), POLICIES.ci), true);
  const { run, policy } = recorded("offline");
  assert.deepEqual(auditProblems(run, policy, false), []);
});

test("an npm error or unparsable output fails, with npm's message", () => {
  const dead = recorded("dead-registry");
  assert.deepEqual(auditProblems(dead.run, dead.policy, true), [
    "npm audit failed: request to https://registry.npmjs.org/-/npm/v1/security/audits/quick failed, " +
      "reason: connect ECONNREFUSED 127.0.0.1:9",
  ]);
  const noLock = recorded("no-lockfile");
  assert.deepEqual(auditProblems(noLock.run, noLock.policy, true), ["npm audit failed: This command requires an existing lockfile."]);
  const clean = recorded("clean");
  const failures = [
    [{ status: 1, stdout: "", stderr: "npm error code E500\n" }, /^npm audit exited 1 without a JSON report: npm error code E500$/],
    [{ status: 0, stdout: '{"auditReportVersion": 2, "vulnerabilities": {', stderr: "" }, /^npm audit exited 0 without a JSON report/],
    [{ status: 0, stdout: "null", stderr: "" }, /not a version 2 audit report/],
    [{ status: 0, stdout: '{"auditReportVersion": 3, "vulnerabilities": {}}', stderr: "" }, /not a version 2 audit report/],
    [{ ...clean.run, status: 1 }, /^npm audit exited 1: npm http fetch POST 200 /],
    [{ status: null, stdout: "", stderr: "", error: new Error("spawnSync npm ENOENT") }, /^npm audit did not start: spawnSync npm ENOENT$/],
  ];
  for (const [run, expected] of failures) {
    const problems = auditProblems(run, clean.policy, true);
    assert.equal(problems.length, 1, JSON.stringify(run));
    assert.match(problems[0], expected);
  }
});

test("the archive download retries once after a pause, then gives up", async () => {
  let calls = 0;
  const flaky = async () => {
    calls += 1;
    if (calls === 1) {
      throw new Error("socket hang up");
    }
    return "bytes";
  };
  assert.equal(await withOneRetry(flaky, 0), "bytes");
  assert.equal(calls, 2);
  calls = 0;
  const down = async () => {
    calls += 1;
    throw new Error(`HTTP 503 on try ${calls}`);
  };
  await assert.rejects(withOneRetry(down, 0), /HTTP 503 on try 2/);
  assert.equal(calls, 2);
});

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
