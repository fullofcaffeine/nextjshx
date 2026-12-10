// Offline tests for the lockfile audit. They prove the checks that keep an
// audit from passing while it checks less than it should. The decision on an
// npm audit run is tested on real runs recorded in
// fixtures/npm-audit-runs.json, among them runs on scratch workspace roots
// with a folder .npmrc. The live npm audit and the archive download need the
// network; security:audit runs them.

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
  auditSummary,
  fileLinkedDependencies,
  lockProblems,
  npmAuditArgs,
  npmEnvironment,
  packagesInScope,
  requestProblems,
  requestedPackages,
  reviewedArchiveProblems,
  selectLockfiles,
  unauditedPackages,
  withOneRetry,
  workspaceNames,
} from "./audit-lockfiles.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const readJson = (relative) => JSON.parse(fs.readFileSync(path.join(ROOT, relative), "utf8"));
const RECORD = readJson("support_matrix.json").toolchain.genesTooling;
const FIXTURE = readJson("scripts/security/fixtures/npm-audit-runs.json");
const RUNS = FIXTURE.runs;
const LOCKFILES = FIXTURE.lockfiles;

/** A recorded run as spawnSync returned it, and the policy it ran with. */
function recorded(name) {
  const { policy, status, stdout, stderr } = RUNS[name];
  return { run: { status, stdout: JSON.stringify(stdout, null, 2), stderr }, policy: POLICIES[policy] };
}

test("npm audit always runs online against the pinned registry, with its request log on", () => {
  for (const policy of Object.values(POLICIES)) {
    const args = npmAuditArgs("/repo/app", policy);
    assert.deepEqual(args.slice(0, 2), ["audit", "--package-lock-only"]);
    const flags = [
      "--no-offline",
      "--registry=https://registry.npmjs.org/",
      "--no-legacy-peer-deps",
      "--loglevel=silly",
      "--color=false",
      "--json",
    ];
    for (const flag of flags) {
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
  assert.equal(packagesInScope(devOnly, POLICIES.ci).size, 0);
  assert.equal(packagesInScope(devOnly, POLICIES.full).size, 1);
  assert.equal(packagesInScope(lock({}), POLICIES.full).size, 0);
  assert.equal(packagesInScope(lock({ "node_modules/next": { version: "1.0.0" } }), POLICIES.ci).size, 1);
  assert.equal(packagesInScope(lock({ "tools/cli": { name: "cli", version: "0.0.0" } }), POLICIES.ci).size, 1);
  const { run, policy } = recorded("offline");
  assert.deepEqual(auditProblems(run, policy, false), []);
});

test("the registry answer must be a whole line of npm's request log", () => {
  const { run, policy } = recorded("clean");
  const bulk = "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk";
  const quick = "https://registry.npmjs.org/-/npm/v1/security/audits/quick";
  for (const stderr of [
    run.stderr,
    `npm http fetch GET 200 https://registry.npmjs.org/next 5ms (cache hit)\nnpm http fetch POST 200 ${bulk} 7ms\n`,
    `npm http fetch POST 200 ${quick} 31ms\n`,
  ]) {
    assert.deepEqual(auditProblems({ ...run, stderr }, policy, true), [], stderr);
  }
  for (const stderr of [
    // Another endpoint whose URL starts with the bulk URL.
    `npm http fetch POST 200 ${bulk}-mirror 12ms\n`,
    // The expected text inside the URL of another request.
    `npm http fetch GET 404 https://mirror.example/POST 200 ${bulk} 12ms\n`,
    // A warning, not a request log line.
    `npm warn audit POST 200 ${bulk} 12ms\n`,
    // Text after the time.
    `npm http fetch POST 200 ${bulk} 12ms from a proxy\n`,
    // A colored line. The script passes --color=false, so npm prints none.
    `\u001b[1mnpm\u001b[22m \u001b[32mhttp\u001b[39m \u001b[94mfetch\u001b[39m POST 200 ${bulk} 12ms\n`,
  ]) {
    const problems = auditProblems({ ...run, stderr }, policy, true);
    assert.equal(problems.length, 1, stderr);
    assert.match(problems[0], /does not show https:\/\/registry\.npmjs\.org\/ answering the advisory request/);
  }
});

test("the packages in scope are the name@version pairs that npm must ask about", () => {
  const lock = {
    lockfileVersion: 3,
    packages: {
      "": { name: "root", version: "1.0.0" },
      "node_modules/next": { version: "1.0.0" },
      "node_modules/typescript": { version: "5.0.0", dev: true },
      "node_modules/fsevents": { version: "2.0.0", optional: true },
      // npm omits a dev-or-optional package only when it omits both types.
      "node_modules/chokidar": { version: "3.0.0", devOptional: true },
      // An alias records the package's own name, which npm sends.
      "node_modules/ts": { name: "@typescript/typescript6", version: "6.0.2" },
      // The same version in two folders is one request entry.
      "node_modules/a/node_modules/next": { version: "1.0.0" },
      "node_modules/cli": { resolved: "tools/cli", link: true },
      "tools/cli": { name: "cli", version: "0.0.0" },
    },
  };
  assert.deepEqual(
    [...packagesInScope(lock, POLICIES.ci)].sort(),
    ["@typescript/typescript6@6.0.2", "chokidar@3.0.0", "cli@0.0.0", "fsevents@2.0.0", "next@1.0.0"],
  );
  assert.equal(packagesInScope(lock, POLICIES.full).size, 6);
  // npm's report counts every locked package, whatever the policy: 516 here.
  const report = JSON.parse(recorded("clean").run.stdout);
  assert.equal(report.metadata.dependencies.total, 516);
  assert.equal(
    auditSummary(report, POLICIES.ci, 142, []),
    "npm audit asked about all 142 locked package versions in production dependencies, " +
      "and found 0 critical, 0 high, 0 moderate, 0 low",
  );
  assert.equal(
    auditSummary(report, POLICIES.full, 504, ["a", "b"]),
    "npm audit asked about all 504 locked package versions in all dependencies of the root and its 2 workspaces, " +
      "and found 0 critical, 0 high, 0 moderate, 0 low",
  );
});

test("npm's request body is read from its silly log, short or long", () => {
  const noise = "npm verbose cwd /srv/ci/app\nnpm http fetch POST 200 https://registry.npmjs.org/x 3ms\n";
  const short = `${noise}npm silly audit bulk request { cookie: [ '0.7.2' ], 'ws-plain': [ '0.0.0' ] }\n`;
  assert.deepEqual([...requestedPackages(short)].sort(), ["cookie@0.7.2", "ws-plain@0.0.0"]);
  const long = [
    "npm silly audit bulk request {",
    "npm silly audit   '@babel/core': [ '7.24.0' ],",
    "npm silly audit   semver: [",
    "npm silly audit     '5.7.2',",
    "npm silly audit     '6.3.1',",
    "npm silly audit     '7.6.0-rc.1'",
    "npm silly audit   ],",
    "npm silly audit   $odd_name: [ '1.0.0' ]",
    "npm silly audit }",
    "npm silly audit   later: [ '9.9.9' ]",
  ].join("\n");
  assert.deepEqual(
    [...requestedPackages(`${noise}${long}\n`)].sort(),
    ["$odd_name@1.0.0", "@babel/core@7.24.0", "semver@5.7.2", "semver@6.3.1", "semver@7.6.0-rc.1"],
  );
  assert.deepEqual([...requestedPackages("npm silly audit bulk request {}\n")], []);
  assert.equal(requestedPackages(noise), null);
  // A body that never ends is no evidence.
  assert.equal(requestedPackages("npm silly audit bulk request {\nnpm silly audit   a: [ '1.0.0' ],\n"), null);
});

test("a package left out of npm's request fails the audit, whatever the reason", () => {
  const expected = new Set(["cookie@0.7.2", "json5@2.2.1", "ws-plain@0.0.0"]);
  const log = "npm silly audit bulk request { cookie: [ '0.7.2' ], 'ws-plain': [ '0.0.0' ], extra: [ '1.0.0' ] }\n";
  const [problem, ...rest] = requestProblems(log, expected);
  assert.deepEqual(rest, []);
  assert.match(problem, /^npm audit left 1 locked package\(s\) in the policy's scope out of its advisory request: json5@2\.2\.1; /);
  // A package that npm asks about beyond the lockfile's scope narrows nothing.
  assert.deepEqual(requestProblems(log, new Set(["cookie@0.7.2"])), []);
  // No body: right only when there is nothing to ask about.
  assert.deepEqual(requestProblems("", new Set()), []);
  assert.match(requestProblems("", expected)[0], /does not show the body of its advisory request/);
  const many = new Set(Array.from({ length: 12 }, (_, index) => `p${String(index).padStart(2, "0")}@1.0.0`));
  const [listed] = requestProblems("npm silly audit bulk request {}\n", many);
  assert.match(listed, /left 12 locked .*: p00@1\.0\.0, .*, p09@1\.0\.0, \.\.\.; /);
});

test("a workspace root names the root and every workspace on the command line", () => {
  const args = npmAuditArgs("/repo", POLICIES.ci, ["@scope/a", "b"]);
  assert.deepEqual(args.slice(args.indexOf("--json") + 1), [
    "--workspaces",
    "--workspace=@scope/a",
    "--workspace=b",
    "--include-workspace-root",
    "--prefix",
    "/repo",
  ]);
  const plain = npmAuditArgs("/repo", POLICIES.ci);
  assert.ok(!plain.some((arg) => arg.startsWith("--workspace") || arg === "--include-workspace-root"));
  assert.deepEqual(npmAuditArgs("/repo", POLICIES.ci, []), plain);
});

test("a workspace root's workspaces are the links into the root in its lockfile", () => {
  const lock = {
    lockfileVersion: 3,
    packages: {
      "": { name: "root", workspaces: ["packages/*", "tools/cli"] },
      "node_modules/@scope/a": { resolved: "packages/a", link: true },
      "node_modules/b": { resolved: "packages/b", link: true },
      "node_modules/cli": { resolved: "tools/cli", link: true },
      // A link out of the root, a nested link, and a registry package are no workspaces.
      "node_modules/outside": { resolved: "../shared", link: true },
      "node_modules/b/node_modules/inner": { resolved: "packages/inner", link: true },
      "node_modules/next": { version: "1.0.0", resolved: "https://registry.npmjs.org/next/-/next-1.0.0.tgz" },
      "packages/a": { name: "@scope/a", version: "1.0.0" },
      "packages/b": { name: "b", version: "1.0.0" },
      "tools/cli": { name: "cli", version: "1.0.0" },
    },
  };
  assert.deepEqual(workspaceNames(lock, { workspaces: ["packages/*", "tools/cli"] }), {
    names: ["@scope/a", "b", "cli"],
    problems: [],
  });
  // In this repository, the root's eight workspaces.
  assert.equal(workspaceNames(readJson("package-lock.json"), readJson("package.json")).names.length, 8);
  // A folder without workspaces names none.
  const flat = { lockfileVersion: 3, packages: { "": { name: "app" }, "node_modules/local": { resolved: "local", link: true } } };
  assert.deepEqual(workspaceNames(flat, {}), { names: [], problems: [] });
});

test("a lockfile whose workspaces differ from package.json is refused", () => {
  const lock = { lockfileVersion: 3, packages: { "": { workspaces: ["packages/*"] } } };
  for (const manifest of [{ workspaces: ["packages/*", "tools/*"] }, {}, { workspaces: { packages: ["packages/*"] } }]) {
    const { names, problems } = workspaceNames(lock, manifest);
    assert.deepEqual(names, [], JSON.stringify(manifest));
    assert.equal(problems.length, 1, JSON.stringify(manifest));
    assert.match(problems[0], /^package\.json declares the workspaces .*, but the lockfile lists \["packages\/\*"\]; run npm install/);
  }
  assert.match(workspaceNames({ packages: { "": {} } }, { workspaces: ["a"] }).problems[0], /but the lockfile lists none/);
});

/** Findings of a recorded run as "severity: package". */
function findings(name) {
  const { run, policy } = recorded(name);
  return auditProblems(run, policy, true).map((problem) => problem.split(" ").slice(0, 2).join(" "));
}

/** The script's arguments for a recorded scratch root, and the packages that npm must ask about there. */
function scratchRoot(lockfile, placeholder) {
  const lock = LOCKFILES[lockfile];
  const { names, problems } = workspaceNames(lock, { workspaces: lock.packages[""].workspaces });
  assert.deepEqual(problems, []);
  return { args: npmAuditArgs(placeholder, POLICIES.ci, names), expected: packagesInScope(lock, POLICIES.ci) };
}

test("a workspace setting in an .npmrc cannot narrow the audit of a workspace root", () => {
  // npm's report gives the same package total, 9, narrowed or not.
  for (const name of Object.keys(RUNS).filter((run) => run.startsWith("workspace-root"))) {
    assert.equal(JSON.parse(recorded(name).run.stdout).metadata.dependencies.total, 9, name);
  }
  // npm's own audit, with no .npmrc and no workspace flags, is the oracle.
  const full = ["critical: minimist", "high: semver"];
  assert.deepEqual(findings("workspace-root"), full);
  // Without the workspace flags, each setting narrows the audit, and one run passes.
  assert.deepEqual(findings("workspace-root-workspace-old"), []);
  assert.deepEqual(findings("workspace-root-workspaces-true-old"), ["high: semver"]);
  assert.deepEqual(findings("workspace-root-workspaces-false-old"), ["critical: minimist"]);
  // With the script's arguments, every setting gives the full result, and
  // npm's request holds every locked package of the policy's scope.
  const { args, expected } = scratchRoot("workspace-root", "<scratch workspace root>");
  assert.ok(args.includes("--workspace=ws-clean") && args.includes("--workspace=ws-vulnerable"));
  const settings = {
    "workspace-root-workspace": "workspace=packages/clean",
    "workspace-root-workspaces-true": "workspaces=true",
    "workspace-root-workspaces-false": "workspaces=false",
    "workspace-root-color": "color=always",
  };
  for (const [name, npmrc] of Object.entries(settings)) {
    assert.equal(RUNS[name].npmrc, npmrc, name);
    assert.deepEqual(RUNS[name].args, args, name);
    assert.deepEqual(findings(name), full, name);
    assert.deepEqual(requestProblems(RUNS[name].stderr, expected), [], name);
  }
});

test("legacy-peer-deps in an .npmrc cannot drop a peer dependency from the audit", () => {
  const peer = ["high: json5"];
  assert.deepEqual(findings("peer-root"), peer);
  for (const name of ["peer-root-legacy-peer-deps-old", "peer-root-legacy-peer-deps-without-flag", "peer-root-legacy-peer-deps"]) {
    assert.equal(RUNS[name].npmrc, "legacy-peer-deps=true", name);
  }
  // Without --no-legacy-peer-deps, npm leaves json5 out, and the report is clean.
  assert.deepEqual(findings("peer-root-legacy-peer-deps-old"), []);
  const { args, expected } = scratchRoot("peer-root", "<scratch peer root>");
  const without = RUNS["peer-root-legacy-peer-deps-without-flag"];
  assert.deepEqual(without.args, args.filter((arg) => arg !== "--no-legacy-peer-deps"));
  assert.deepEqual(findings("peer-root-legacy-peer-deps-without-flag"), []);
  // The request check catches it even so.
  const [problem, ...rest] = requestProblems(without.stderr, expected);
  assert.deepEqual(rest, []);
  assert.match(problem, /left 1 locked package\(s\) in the policy's scope out of its advisory request: json5@2\.2\.1; /);
  // With the flag, npm audits json5 and finds its advisory.
  assert.deepEqual(RUNS["peer-root-legacy-peer-deps"].args, args);
  assert.deepEqual(findings("peer-root-legacy-peer-deps"), peer);
  assert.deepEqual(requestProblems(RUNS["peer-root-legacy-peer-deps"].stderr, expected), []);
});

test("a file: dependency in a workspace root fails the request check, and the message names it as the probable cause", () => {
  // npm's own audit, without workspace flags, is the oracle: it asks about
  // json5, the dependency of the file: package local, and finds its advisory.
  const { args, expected } = scratchRoot("file-root", "<scratch file root>");
  assert.deepEqual(RUNS["file-root"].args, npmAuditArgs("<scratch file root>", POLICIES.ci));
  assert.deepEqual(findings("file-root"), ["high: json5"]);
  assert.deepEqual(requestProblems(RUNS["file-root"].stderr, expected), []);
  // With the script's arguments, the workspace flags make npm leave json5
  // out of its request, and npm prints a clean report.
  const linked = RUNS["file-root-file-link"];
  assert.deepEqual(linked.args, args);
  assert.ok(args.includes("--workspace=local"));
  assert.deepEqual(findings("file-root-file-link"), []);
  // The request check fails, and names the file: dependency as the probable
  // cause. The check does not prove that the missing packages are its
  // dependencies, so the message does not claim it (nxhx-s8y.1.112).
  assert.deepEqual(fileLinkedDependencies(LOCKFILES["file-root"]), ["local"]);
  const [problem, ...rest] = requestProblems(linked.stderr, expected, fileLinkedDependencies(LOCKFILES["file-root"]));
  assert.deepEqual(rest, []);
  assert.match(
    problem,
    /^npm audit left 1 locked package\(s\) in the policy's scope out of its advisory request: json5@2\.2\.1; the probable cause is the file: dependency local of this workspace root: with the workspace flags of this audit, npm leaves out the dependencies of a file: package\. If so, list the folder of local under workspaces in package\.json, or install the package from the npm registry$/,
  );
  assert.match(
    requestProblems(linked.stderr, expected, ["a", "b"])[0],
    /; the probable cause is the file: dependencies a, b of this workspace root: .* If so, list their folders under workspaces in package\.json, or install the packages from the npm registry$/,
  );
  // Without a file: dependency, the message names npm settings, as before.
  assert.match(requestProblems(linked.stderr, expected)[0], /; an npm setting may narrow the audit$/);
  // The advice works: when vendor/local is a workspace, npm asks about json5
  // and finds its advisory with the script's arguments.
  const workspace = scratchRoot("file-workspace-root", "<scratch file workspace root>");
  assert.deepEqual(RUNS["file-workspace-root"].args, workspace.args);
  assert.deepEqual(fileLinkedDependencies(LOCKFILES["file-workspace-root"]), []);
  assert.deepEqual(findings("file-workspace-root"), ["high: json5"]);
  assert.deepEqual(requestProblems(RUNS["file-workspace-root"].stderr, workspace.expected), []);
  // Only a root dependency with a file: spec that npm links counts.
  const lock = {
    packages: {
      "": {
        dependencies: { local: "file:./vendor/local", registry: "1.0.0", tarball: "file:./vendor/tarball.tgz" },
        devDependencies: { tools: "file:tools" },
      },
      "node_modules/local": { link: true, resolved: "vendor/local" },
      "node_modules/registry": { version: "1.0.0" },
      "node_modules/tarball": { version: "1.0.0", resolved: "file:vendor/tarball.tgz" },
      "node_modules/tools": { link: true, resolved: "tools" },
    },
  };
  assert.deepEqual(fileLinkedDependencies(lock), ["local", "tools"]);
  assert.deepEqual(fileLinkedDependencies({ packages: {} }), []);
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
  // At --loglevel=silly, the other lines of npm's log name local paths; the
  // messages keep only npm's warnings and errors.
  const noisy = "npm verbose cwd /srv/ci/app\nnpm error code E500\nnpm error A complete log of this run can be found in: /x\n";
  const failures = [
    [{ status: 1, stdout: "", stderr: "npm error code E500\n" }, /^npm audit exited 1 without a JSON report: npm error code E500$/],
    [{ status: 1, stdout: "", stderr: noisy }, /^npm audit exited 1 without a JSON report: npm error code E500$/],
    [{ status: 0, stdout: '{"auditReportVersion": 2, "vulnerabilities": {', stderr: "" }, /^npm audit exited 0 without a JSON report$/],
    [{ status: 0, stdout: "null", stderr: "" }, /not a version 2 audit report/],
    [{ status: 0, stdout: '{"auditReportVersion": 3, "vulnerabilities": {}}', stderr: "" }, /not a version 2 audit report/],
    [{ ...clean.run, status: 1 }, /^npm audit exited 1$/],
    [
      { ...clean.run, status: 1, stderr: `${clean.run.stderr}npm warn config something odd\n` },
      /^npm audit exited 1: npm warn config something odd$/,
    ],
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
