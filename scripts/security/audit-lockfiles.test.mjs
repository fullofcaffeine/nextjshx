// Offline tests for the lockfile audit. They prove the checks that keep an
// audit from passing while it checks less than it should. The decision on an
// npm audit run is tested on real runs recorded in
// fixtures/npm-audit-runs.json, among them runs on a scratch workspace root
// with a folder .npmrc. The live npm audit and the archive download need the
// network; security:audit runs them.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  POLICIES,
  archiveDigestProblems,
  auditProblems,
  auditSummary,
  lockProblems,
  npmAuditArgs,
  npmEnvironment,
  packagesInScope,
  reviewedArchiveProblems,
  selectLockfiles,
  unauditedPackages,
  withOneRetry,
  workspaceNames,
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
    const flags = ["--no-offline", "--registry=https://registry.npmjs.org/", "--loglevel=http", "--color=false", "--json"];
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
  assert.equal(packagesInScope(devOnly, POLICIES.ci), 0);
  assert.equal(packagesInScope(devOnly, POLICIES.full), 1);
  assert.equal(packagesInScope(lock({}), POLICIES.full), 0);
  assert.equal(packagesInScope(lock({ "node_modules/next": { version: "1.0.0" } }), POLICIES.ci), 1);
  assert.equal(packagesInScope(lock({ "tools/cli": { version: "0.0.0" } }), POLICIES.ci), 1);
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

test("the OK line counts the locked packages in the audited scope, not npm's total", () => {
  const lock = {
    lockfileVersion: 3,
    packages: {
      "": { name: "root", version: "1.0.0" },
      "node_modules/next": { version: "1.0.0" },
      "node_modules/typescript": { version: "5.0.0", dev: true },
      "node_modules/fsevents": { version: "2.0.0", optional: true },
      // npm omits a dev-or-optional package only when it omits both types.
      "node_modules/chokidar": { version: "3.0.0", devOptional: true },
      "node_modules/cli": { resolved: "tools/cli", link: true },
      "tools/cli": { name: "cli", version: "0.0.0" },
    },
  };
  assert.equal(packagesInScope(lock, POLICIES.ci), 4);
  assert.equal(packagesInScope(lock, POLICIES.full), 5);
  // npm's report counts every locked package, whatever the policy: 516 here.
  const report = JSON.parse(recorded("clean").run.stdout);
  assert.equal(report.metadata.dependencies.total, 516);
  assert.equal(
    auditSummary(report, POLICIES.ci, 143, []),
    "143 locked packages in production dependencies; npm audit found 0 critical, 0 high, 0 moderate, 0 low",
  );
  assert.equal(
    auditSummary(report, POLICIES.full, 506, ["a", "b"]),
    "506 locked packages in all dependencies of the root and its 2 workspaces; " +
      "npm audit found 0 critical, 0 high, 0 moderate, 0 low",
  );
});

/** Makes a folder tree in a new temporary folder. `folders` maps each folder to its package.json, or to null for none. */
function temporaryTree(t, folders) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "audit-workspaces-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [folder, manifest] of Object.entries(folders)) {
    fs.mkdirSync(path.join(root, folder), { recursive: true });
    if (manifest !== null) {
      fs.writeFileSync(path.join(root, folder, "package.json"), JSON.stringify(manifest));
    }
  }
  return root;
}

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

test("workspace patterns expand to the workspaces that npm finds", (t) => {
  const root = temporaryTree(t, {
    "": { name: "root", workspaces: [] },
    "packages/a": { name: "pkg-a" },
    // Without a name, npm names a workspace after its folder.
    "packages/b": {},
    // Without a package.json, a folder is not a workspace.
    "packages/no-manifest": null,
    // A wildcard does not match a leading dot, and npm ignores node_modules.
    "packages/.hidden": { name: "hidden" },
    "packages/a/node_modules/dep": { name: "dep" },
    // A scope folder becomes part of the name.
    "scoped/@team/c": {},
    "tools/deep/cli": { name: "deep-cli" },
    "apps/web": { name: "web" },
    "apps/w1": { name: "w1" },
    "apps/w22": { name: "w22" },
  });
  const expand = (workspaces) => workspaceNames(root, { workspaces });
  assert.deepEqual(expand(["packages/*"]), { names: ["b", "pkg-a"], problems: [] });
  assert.deepEqual(expand(["packages/**"]), { names: ["b", "pkg-a"], problems: [] });
  // npm strips a leading ./ or /, and a trailing / changes nothing.
  assert.deepEqual(expand(["./apps/web/", "/tools/**"]), { names: ["deep-cli", "web"], problems: [] });
  // The object form that npm also reads, a scope folder, and ? for one character.
  assert.deepEqual(expand({ packages: ["scoped/*/*", "apps/w?"] }), { names: ["@team/c", "w1"], problems: [] });
  assert.deepEqual(expand(["missing/*", "apps/web", "apps/*"]), { names: ["w1", "w22", "web"], problems: [] });
  // ** at the top reaches every folder, but the root is not its own workspace.
  assert.deepEqual(expand(["**"]), { names: ["@team/c", "b", "deep-cli", "pkg-a", "w1", "w22", "web"], problems: [] });
  assert.deepEqual(workspaceNames(root, {}), { names: [], problems: [] });
});

test("a workspace pattern that this script cannot expand fails closed", (t) => {
  const root = temporaryTree(t, { "packages/a": { name: "a" }, "target/b": { name: "b" } });
  const refused = ["!packages/a", "packages/{a,b}", "packages/[ab]", "packages/@(a|b)", "packages\\a"];
  // npm's glob does not resolve . or .. as a path does.
  refused.push(".", "packages/../target/b", "./packages/./a");
  for (const pattern of refused) {
    const { names, problems } = workspaceNames(root, { workspaces: ["packages/a", pattern] });
    assert.deepEqual(names, [], pattern);
    assert.equal(problems.length, 1, pattern);
    assert.match(problems[0], /uses glob syntax that this script does not expand/, pattern);
  }
  assert.match(workspaceNames(root, { workspaces: "packages/*" }).problems[0], /must be an array/);
  // npm's ** can follow a symbolic link. The script does not guess where it leads.
  fs.symlinkSync(path.join(root, "target"), path.join(root, "packages/link"));
  const linked = workspaceNames(root, { workspaces: ["packages/**"] });
  assert.deepEqual(linked.names, []);
  assert.match(linked.problems[0], /packages\/link is a symbolic link/);
});

test("a workspace setting in an .npmrc cannot narrow the audit of a workspace root", (t) => {
  // Findings as "severity: package". The package total in npm's report is 9
  // in every run, narrowed or not, so it cannot show what npm audited.
  const findings = (name) => {
    const { run, policy } = recorded(name);
    assert.equal(JSON.parse(run.stdout).metadata.dependencies.total, 9, name);
    return auditProblems(run, policy, true).map((problem) => problem.split(" ").slice(0, 2).join(" "));
  };
  // npm's own audit, with no .npmrc and no workspace flags, is the oracle.
  const full = ["critical: minimist", "high: semver"];
  assert.deepEqual(findings("workspace-root"), full);
  // Without the workspace flags, each setting narrows the audit, and one run passes.
  assert.deepEqual(findings("workspace-root-workspace-old"), []);
  assert.deepEqual(findings("workspace-root-workspaces-true-old"), ["high: semver"]);
  assert.deepEqual(findings("workspace-root-workspaces-false-old"), ["critical: minimist"]);
  // The scratch root's workspace folders, expanded as the script expands them.
  const root = temporaryTree(t, {
    "packages/clean": { name: "ws-clean", version: "0.0.0" },
    "packages/vulnerable": { name: "ws-vulnerable", version: "0.0.0" },
  });
  const { names, problems } = workspaceNames(root, { workspaces: ["packages/*"] });
  assert.deepEqual(problems, []);
  const args = npmAuditArgs("<scratch workspace root>", POLICIES.ci, names);
  // With the flags, every setting gives the full result.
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
  }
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
