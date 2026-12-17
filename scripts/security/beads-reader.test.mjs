// Tests for the pinned Beads reader (scripts/beads/reader/main.go) and the
// Beads scan that runs it, against a scratch Dolt database that the pinned bd
// builds in a temporary folder. Nothing here reads the repository's own
// Beads data.
//
// They need the pinned toolchain that `npm run beads:install-pinned` builds:
// .cache/beads-bin/bd and .cache/beads-bin/beads-reader (or the paths in
// NEXTJSHX_BD_BIN and NEXTJSHX_BEADS_READER_BIN). They fail, and do not skip,
// when it is missing. `npm run test:beads-reader` runs this file, and
// public:preflight runs it at release. The security.beads-reader lane
// (`npm run test:beads-reader:fresh-build`) runs it against a fresh build in a
// temporary folder: pre-commit runs that lane when the reader, this file, or
// the installer change, pre-push when the pushed commits change them, and CI
// runs it in the nightly run only. The CI jobs of
// a push have no Go build of Beads, so they run only
// scripts/security/run-beads-gitleaks.test.mjs, with a fake bd and reader.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCANNER = path.join(ROOT, "scripts/security/run-beads-gitleaks.sh");
const READER_SOURCE = path.join(ROOT, "scripts/beads/reader/main.go");
const BD = process.env.NEXTJSHX_BD_BIN || path.join(ROOT, ".cache/beads-bin/bd");
const READER = process.env.NEXTJSHX_BEADS_READER_BIN || path.join(ROOT, ".cache/beads-bin/beads-reader");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// A made-up GitHub token shape that Gitleaks reports, assembled at run time so
// this file never contains a token-shaped string.
const FAKE_TOKEN = ["ghp", "FakeTestOnly0NotAReal0Token0Abc12345"].join("_");

const scratch = mkdtempSync(path.join(tmpdir(), "nextjshx-beads-reader-test-"));
// bd can still be finishing a background write when the tests end.
after(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

// No Beads, Dolt, or Git setting of the caller reaches the scratch repository.
function childEnv(extra = {}) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(GIT_|BEADS_|BD_|DOLT_)/.test(name) && !name.startsWith("NEXTJSHX_")),
  );
  // BD_DISABLE_METRICS: bd records no usage events, so no background flush
  // writes into the scratch home after a test.
  return { ...env, HOME: path.join(scratch, "home"), BD_NON_INTERACTIVE: "1", BD_DISABLE_METRICS: "1", ...extra };
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 120_000, ...options, env: childEnv(options.env) });
  return { status: result.status, stdout: result.stdout ?? "", output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function ok(result) {
  assert.equal(result.status, 0, result.output);
  return result.stdout;
}

let repo;
let dataDir;
let bd;
// The commit that the first scan passed, before any secret was written.
let cleanHead;

// The scratch repository: two issues; then the second gets a fake secret in
// a comment and is deleted, a memory with a marker is forgotten, an external
// reference with a marker is replaced, and a commit message holds a marker.
// Only the Dolt history keeps those values.
before(() => {
  mkdirSync(path.join(scratch, "home"));
  assert.equal(
    run(READER, ["version"]).stdout.trim(),
    `nextjshx-beads-reader source-sha256 ${sha256(readFileSync(READER_SOURCE))}`,
    `the reader at ${READER} must be built from this checkout: run npm run beads:install-pinned`,
  );
  repo = path.join(scratch, "repo");
  mkdirSync(repo);
  bd = (...args) => ok(run(BD, args, { cwd: repo }));
  ok(run("git", ["init", "-q"], { cwd: repo }));
  ok(run("git", ["config", "user.email", "test@example.invalid"], { cwd: repo }));
  ok(run("git", ["config", "user.name", "test"], { cwd: repo }));
  bd("init", "--prefix", "fake", "--non-interactive", "--skip-hooks", "--skip-agents", "-q");
  dataDir = path.join(repo, ".beads/embeddeddolt");
});

const head = () => JSON.parse(bd("--readonly", "vc", "status", "--json")).commit;
const createIssue = (title, description) => JSON.parse(bd("create", title, "-d", description, "--json")).id;

function readAll(commit, env = { DOLT_METRICS_DISABLED: "1" }) {
  return run(READER, ["scan", "--data-dir", dataDir, "--database", "fake", "--commit", commit], { env });
}

// Path and SHA-256 of every file under .beads.
function snapshot(directory = path.join(repo, ".beads")) {
  const files = {};
  for (const entry of readdirSync(directory, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) {
      const file = path.join(entry.parentPath ?? entry.path, entry.name);
      files[path.relative(directory, file)] = sha256(readFileSync(file));
    }
  }
  return files;
}

function runScanner(...args) {
  for (const [from, to] of [
    [SCANNER, "scripts/security/run-beads-gitleaks.sh"],
    [READER_SOURCE, "scripts/beads/reader/main.go"],
    [path.join(ROOT, ".gitleaks.toml"), ".gitleaks.toml"],
  ]) {
    mkdirSync(path.dirname(path.join(repo, to)), { recursive: true });
    copyFileSync(from, path.join(repo, to));
  }
  return run("bash", ["scripts/security/run-beads-gitleaks.sh", ...args], {
    cwd: repo,
    env: { NEXTJSHX_BD_BIN: BD, NEXTJSHX_BEADS_READER_BIN: READER },
  });
}

test("the reader reads values that only the Dolt history keeps, and the scan finds a secret there", () => {
  const kept = createIssue("Fake issue one", "A clean description.");
  const doomed = createIssue("Fake issue two", "A clean description of an issue that is deleted.");
  const clean = runScanner("--full");
  assert.equal(clean.status, 0, clean.output);
  cleanHead = head();
  assert.match(clean.output, new RegExp(`\\[beads-gitleaks\\] OK: scanned Dolt branch main at commit ${cleanHead}\\n`));

  // The comments of a deleted issue: bd export shows none of them, and the
  // export path could not tell a failed comment read from no comments.
  bd("comments", "add", doomed, `FAKE TEST SECRET in a comment: ${FAKE_TOKEN}`);
  bd("remember", "MARKER-FORGOTTEN-MEMORY", "--key", "fake-note");
  bd("forget", "fake-note");
  bd("update", kept, "--external-ref", "MARKER-OLD-EXTERNAL-REF");
  bd("update", kept, "--external-ref", "clean-ref");
  bd("delete", doomed, "--force");
  bd("--dolt-auto-commit", "batch", "create", "Fake issue three", "-d", "Clean.");
  bd("dolt", "commit", "-m", "MARKER-COMMIT-MESSAGE");

  const before = snapshot();
  const result = readAll(head());
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /\[beads-reader\] read \d+ commits and \d+ table changes/);
  for (const marker of [FAKE_TOKEN, "MARKER-FORGOTTEN-MEMORY", "MARKER-OLD-EXTERNAL-REF", "MARKER-COMMIT-MESSAGE"]) {
    assert.ok(result.stdout.includes(marker), `the reader prints ${marker.startsWith("ghp") ? "the fake token" : marker}`);
  }
  assert.ok(result.stdout.includes(`"dolt_log.message": "MARKER-COMMIT-MESSAGE"`));
  assert.match(result.stdout, /^"comments\.text": "FAKE TEST SECRET in a comment: /m);
  // Each line is printed once.
  const lines = result.stdout.split("\n").filter(Boolean);
  assert.equal(new Set(lines).size, lines.length);
  assert.deepEqual(snapshot(), before, "the reader wrote nothing under .beads");

  const leak = runScanner("--full");
  assert.equal(leak.status, 1, leak.output);
  assert.match(leak.output, /leaks found: [1-9]/);
  assert.ok(!leak.output.includes(FAKE_TOKEN), "Gitleaks output must stay redacted");
  assert.doesNotMatch(leak.output, /\[beads-gitleaks\] OK/);
});

test("the reader reads an older commit as it was", () => {
  const result = readAll(cleanHead);
  assert.equal(result.status, 0, result.output);
  assert.ok(result.stdout.includes(`"dolt_log.commit_hash": "${cleanHead}"`));
  assert.ok(!result.stdout.includes(FAKE_TOKEN), "a commit before the secret does not show it");
  assert.ok(!result.stdout.includes("MARKER-COMMIT-MESSAGE"), "nor a later commit message");
});

test("the reader fails, and prints no pass, on a commit, folder, or database that it cannot read", () => {
  const missing = readAll("0".repeat(32));
  assert.equal(missing.status, 1, missing.output);
  assert.match(missing.output, /\[beads-reader\] ERROR: /);
  const noDatabase = run(READER, ["scan", "--data-dir", path.join(scratch, "home"), "--database", "fake", "--commit", head()], {
    env: { DOLT_METRICS_DISABLED: "1" },
  });
  assert.equal(noDatabase.status, 1, noDatabase.output);
  assert.match(noDatabase.output, /no Dolt database fake in /);
  for (const bad of [["--commit", "HEAD"], ["--database", "fake; drop"]]) {
    const args = ["scan", "--data-dir", dataDir, "--database", "fake", "--commit", head()];
    args[args.indexOf(bad[0]) + 1] = bad[1];
    const result = run(READER, args, { env: { DOLT_METRICS_DISABLED: "1" } });
    assert.equal(result.status, 1, result.output);
  }
  // Unreadable table data is a failure, never a table without rows.
  const noms = path.join(dataDir, "fake/.dolt/noms");
  const files = readdirSync(noms).filter((name) => statSync(path.join(noms, name)).isFile());
  const commit = head();
  try {
    for (const name of files) {
      chmodSync(path.join(noms, name), 0o000);
    }
    const unreadable = readAll(commit);
    assert.equal(unreadable.status, 1, unreadable.output);
    assert.match(unreadable.output, /\[beads-reader\] ERROR: /);
  } finally {
    for (const name of files) {
      chmodSync(path.join(noms, name), 0o600);
    }
  }
  assert.equal(readAll(commit).status, 0);
});

test("the reader refuses to run without DOLT_METRICS_DISABLED", () => {
  const before = snapshot();
  const result = readAll(head(), {});
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /DOLT_METRICS_DISABLED is not set/);
  assert.deepEqual(snapshot(), before);
});
