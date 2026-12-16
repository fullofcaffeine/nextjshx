// Tests for run-beads-gitleaks.sh: what it asks bd (read-only, main only),
// how it runs the Beads reader, the recorded clean state, --full, and the
// distinct-line scan. The last tests cover scripts/beads/push-safe.sh, which
// pushes only the Dolt commit that the scan checked.
//
// Each test copies the real scanner, the reader source, and the Gitleaks
// config into a temporary Git repository, puts a fake `bd` and a fake reader
// at the pinned paths, and serves made-up published lines from a temporary
// directory. The real Gitleaks binary does the scanning; a thin wrapper in
// front of it only counts its stdin runs. Nothing here reads the
// repository's own Beads data. scripts/security/beads-reader.test.mjs runs
// the real reader against a scratch Dolt database.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCANNER = path.join(ROOT, "scripts/security/run-beads-gitleaks.sh");
const READER_SOURCE = path.join(ROOT, "scripts/beads/reader/main.go");
const PUSH_SAFE = path.join(ROOT, "scripts/beads/push-safe.sh");
const scannerSource = readFileSync(SCANNER, "utf8");
const pinned = (name) => {
  const match = scannerSource.match(new RegExp(`readonly ${name}="([^"]+)"`));
  assert.ok(match, `scanner pins ${name}`);
  return match[1];
};
const BD_VERSION_LINE =
  `bd version ${pinned("BEADS_VERSION")} (${pinned("BEADS_BUILD_LABEL")}: main@${pinned("BEADS_COMMIT").slice(0, 12)})`;
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const READER_VERSION_LINE = `nextjshx-beads-reader source-sha256 ${sha256(readFileSync(READER_SOURCE))}`;

// A made-up GitHub token shape that Gitleaks reports. It is assembled at run
// time so this file itself never contains a token-shaped string.
const FAKE_TOKEN = ["ghp", "FakeTestOnly0NotAReal0Token0Abc12345"].join("_");

// A made-up PEM-shaped key: random base64 between BEGIN and END lines. The
// marker words are split so this file never contains a key header.
const KEY_BEGIN = "-----BEGIN RSA " + "PRIVATE KEY-----";
const KEY_END = "-----END RSA " + "PRIVATE KEY-----";
function fakeKeyBlock(bytes = 1200) {
  const body = randomBytes(bytes).toString("base64");
  const lines = body.match(/.{1,64}/g);
  return [KEY_BEGIN, ...lines, KEY_END].join("\n");
}

// Every child process gets the environment without GIT_* variables. A Git hook
// sets GIT_DIR, GIT_INDEX_FILE, and others for the repository being committed;
// inherited, they would make `git init` in a temporary directory re-initialize
// that repository instead.
function childEnv(extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  delete env.NEXTJSHX_BD_BIN;
  delete env.NEXTJSHX_BEADS_READER_BIN;
  delete env.DOLT_METRICS_DISABLED;
  return { ...env, ...extra };
}

function gitInit(directory) {
  const result = spawnSync("git", ["init", "-q"], { cwd: directory, env: childEnv(), encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

const realGitleaks = spawnSync("bash", ["-c", "command -v gitleaks"], { env: childEnv(), encoding: "utf8" }).stdout.trim();
assert.ok(realGitleaks, "Gitleaks must be installed to run these tests (CI installs the pinned release)");

const scratch = mkdtempSync(path.join(tmpdir(), "nextjshx-beads-scan-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

// Serves the fixture. `context --json` prints "$data/context.json" when it
// exists. `-C <repo> dolt push` records the branch and HEAD that it publishes,
// after it applies "$data/during-push/": a write that lands as the push
// starts. It logs every call and refuses any other database command without
// --readonly, so every test also proves that the scanner never opens Beads
// for writing.
const FAKE_BD = `#!/usr/bin/env bash
set -euo pipefail
data="\${FAKE_BEADS_DATA:?}"
if [[ "$1" == "version" ]]; then
  echo "${BD_VERSION_LINE}"
  exit 0
fi
echo "$*" >>"$data/bd-calls.log"
if [[ "$1 \${3:-} \${4:-}" == "-C dolt push" ]]; then
  if [[ -d "$data/during-push" ]]; then
    cp -R "$data/during-push/." "$data/"
    rm -rf "$data/during-push"
  fi
  echo "$(cat "$data/branch") $(cat "$data/head")" >>"$data/pushes.log"
  echo "Push complete."
  exit 0
fi
if [[ "$1" != "--readonly" ]]; then
  echo "fake bd: a database command without --readonly: $*" >&2
  exit 65
fi
shift
if [[ "$1" == "-C" ]]; then
  shift 2
fi
case "$1 \${2:-}" in
  "context --json")
    if [[ -e "$data/context.json" ]]; then
      cat "$data/context.json"
    else
      printf '{"backend":"dolt","dolt_mode":"embedded","beads_dir":"%s","database":"fake_db"}\\n' "$data/beads"
    fi
    ;;
  "vc status") printf '{"branch":"%s","commit":"%s","schema_version":1}\\n' "$(cat "$data/branch")" "$(cat "$data/head")" ;;
  *) exit 64 ;;
esac
`;

// Stands in for the pinned reader: prints "$data/published-<commit>.txt", the
// lines that the real reader would print for that commit. It logs each scan
// with the value of DOLT_METRICS_DISABLED, fails like the real reader when
// that variable is unset, and fails when "$data/reader-fail" exists, as the
// real reader does on a table that it cannot read.
const FAKE_READER = `#!/usr/bin/env bash
set -euo pipefail
data="\${FAKE_BEADS_DATA:?}"
if [[ "$*" == "version" ]]; then
  cat "$data/reader-version"
  exit 0
fi
echo "\${DOLT_METRICS_DISABLED-unset} $*" >>"$data/reader-calls.log"
if [[ -z "\${DOLT_METRICS_DISABLED+set}" ]]; then
  echo "fake reader: DOLT_METRICS_DISABLED is not set" >&2
  exit 1
fi
[[ "$# $1 $2 $4 $6" == "7 scan --data-dir --database --commit" ]] || exit 64
if [[ -e "$data/reader-fail" ]]; then
  echo "[beads-reader] ERROR: fake read failure of table comments" >&2
  exit 1
fi
cat "$data/published-$7.txt"
`;

// First on PATH, so a bd call that names no path fails every test instead of
// reaching whatever bd the machine has.
const PATH_BD = `#!/usr/bin/env bash
echo "fake bd: bd was called from PATH, not through bd_read: $*" >&2
exit 66
`;

const GITLEAKS_WRAPPER = `#!/usr/bin/env bash
if [[ "\${1:-}" == "stdin" ]]; then
  echo run >>"$FAKE_BEADS_DATA/gitleaks-stdin.log"
fi
exec "$REAL_GITLEAKS" "$@"
`;

// push-safe.sh runs the Git history scan first; its own tests are elsewhere.
const GIT_SCAN_STUB = `#!/usr/bin/env bash
echo "[gitleaks] stub: the Git history scan is not under test here"
`;

// Sits where push-safe.sh runs the Beads scan: runs the real scanner, then
// applies "$data/after-scan/", a Beads write that lands after the scan and
// before the push.
const SCAN_THEN_WRITE = `#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "$0")/run-beads-gitleaks.real.sh" "$@"
data="\${FAKE_BEADS_DATA:?}"
if [[ -d "$data/after-scan" ]]; then
  cp -R "$data/after-scan/." "$data/"
  rm -rf "$data/after-scan"
fi
`;

let fixtureCount = 0;

function headOf(n) {
  return `${String(n).padStart(4, "0")}${"a".repeat(28)}`;
}

// One line as the real reader prints it.
const valueLine = (key, value) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`;

function createFixture() {
  fixtureCount += 1;
  const base = path.join(scratch, `case-${fixtureCount}`);
  const repo = path.join(base, "repo");
  const data = path.join(base, "data");
  const bin = path.join(base, "bin");
  for (const dir of [
    path.join(repo, "scripts/security"),
    path.join(repo, "scripts/beads/reader"),
    path.join(repo, ".cache/beads-bin"),
    path.join(data, "beads/embeddeddolt"),
    bin,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(path.join(data, "branch"), "main");
  writeFileSync(path.join(data, "reader-version"), `${READER_VERSION_LINE}\n`);
  gitInit(repo);
  copyFileSync(SCANNER, path.join(repo, "scripts/security/run-beads-gitleaks.sh"));
  copyFileSync(READER_SOURCE, path.join(repo, "scripts/beads/reader/main.go"));
  copyFileSync(path.join(ROOT, ".gitleaks.toml"), path.join(repo, ".gitleaks.toml"));
  writeFileSync(path.join(repo, ".cache/beads-bin/bd"), FAKE_BD);
  chmodSync(path.join(repo, ".cache/beads-bin/bd"), 0o755);
  writeFileSync(path.join(repo, ".cache/beads-bin/beads-reader"), FAKE_READER);
  chmodSync(path.join(repo, ".cache/beads-bin/beads-reader"), 0o755);
  writeFileSync(path.join(bin, "gitleaks"), GITLEAKS_WRAPPER);
  chmodSync(path.join(bin, "gitleaks"), 0o755);
  writeFileSync(path.join(bin, "bd"), PATH_BD);
  chmodSync(path.join(bin, "bd"), 0o755);

  const count = (name) => {
    const log = path.join(data, name);
    return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0;
  };
  const fixture = {
    repo,
    data,
    cacheFile: path.join(repo, ".cache/beads-gitleaks/clean-state-v1"),
    // issue ID -> every description it had, the current one first.
    issues: new Map(),
    // Other published lines, such as commit messages or older memories.
    extra: [],
    head: 0,
    setIssue(id, description, olderDescriptions = []) {
      this.issues.set(id, [description, ...olderDescriptions]);
    },
    // Moves Dolt HEAD and writes the lines that the reader prints for the new
    // commit, in `target` (the data directory, or a staged write).
    commit(target = data) {
      this.head += 1;
      const lines = [valueLine("dolt_log.message", `fake commit ${this.head}`)];
      for (const [id, descriptions] of this.issues) {
        lines.push(valueLine("issues.id", id));
        for (const description of descriptions) {
          lines.push(valueLine("issues.description", description));
        }
      }
      lines.push(...this.extra);
      mkdirSync(target, { recursive: true });
      this.writePublished(`${lines.join("\n")}\n`, target);
      writeFileSync(path.join(target, "head"), headOf(this.head));
    },
    // Stages the next commit in "after-scan" or "during-push" for a
    // push-safe.sh run (see SCAN_THEN_WRITE and FAKE_BD).
    commitAt(moment) {
      this.commit(path.join(data, moment));
    },
    // The scanner treats the reader's output as text, so a test can lay out
    // exact bytes.
    writePublished(text, target = data) {
      writeFileSync(path.join(target, `published-${headOf(this.head)}.txt`), text);
    },
    published() {
      return readFileSync(path.join(data, `published-${headOf(this.head)}.txt`), "utf8");
    },
    // Extra environment for the scanner run.
    env: {},
    runScript(script, ...args) {
      const env = childEnv({
        ...this.env,
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_BEADS_DATA: data,
        REAL_GITLEAKS: realGitleaks,
      });
      const result = spawnSync("bash", [script, ...args], {
        cwd: repo,
        env,
        encoding: "utf8",
        timeout: 60_000,
      });
      return { status: result.status, output: `${result.stdout}${result.stderr}` };
    },
    run(...args) {
      return this.runScript("scripts/security/run-beads-gitleaks.sh", ...args);
    },
    // Runs scripts/beads/push-safe.sh (npm run beads:push) with the real
    // scanner behind SCAN_THEN_WRITE and a stub Git history scan.
    runPush(...args) {
      const security = path.join(repo, "scripts/security");
      if (!existsSync(path.join(security, "run-beads-gitleaks.real.sh"))) {
        copyFileSync(SCANNER, path.join(security, "run-beads-gitleaks.real.sh"));
        writeFileSync(path.join(security, "run-beads-gitleaks.sh"), SCAN_THEN_WRITE);
        writeFileSync(path.join(security, "run-gitleaks.sh"), GIT_SCAN_STUB);
        mkdirSync(path.join(repo, "scripts/beads"), { recursive: true });
        copyFileSync(PUSH_SAFE, path.join(repo, "scripts/beads/push-safe.sh"));
      }
      return this.runScript("scripts/beads/push-safe.sh", ...args);
    },
    // "<branch> <commit>" for each bd dolt push.
    pushes: () => {
      const log = path.join(data, "pushes.log");
      return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
    },
    readerCalls: () => count("reader-calls.log"),
    gitleaksRuns: () => count("gitleaks-stdin.log"),
  };
  fixture.setIssue("fake-1", "A clean description.");
  fixture.setIssue("fake-2", "Another clean description.");
  fixture.commit();
  return fixture;
}

function assertClean(result) {
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /\[beads-gitleaks\] OK/);
}

function assertLeak(result) {
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /leaks found: [1-9]/);
  assert.doesNotMatch(result.output, /\[beads-gitleaks\] OK/);
  assert.ok(!result.output.includes(FAKE_TOKEN), "Gitleaks output must stay redacted");
}

// A full scan runs the reader once and Gitleaks once.
function assertFullScan(fixture, result, before) {
  assertClean(result);
  assert.equal(fixture.readerCalls(), before.readerCalls + 1, result.output);
  assert.equal(fixture.gitleaksRuns(), before.gitleaksRuns + 1, result.output);
}

function counters(fixture) {
  return { readerCalls: fixture.readerCalls(), gitleaksRuns: fixture.gitleaksRuns() };
}

function scannedLine(head) {
  return new RegExp(`\\[beads-gitleaks\\] OK: scanned Dolt branch main at commit ${head}\\n`);
}

test("the first run scans everything and records one hash, never content", () => {
  const fixture = createFixture();
  const result = fixture.run();
  assertFullScan(fixture, result, { readerCalls: 0, gitleaksRuns: 0 });
  assert.match(result.output, /No recorded clean state: scanning everything/);
  assert.match(result.output, scannedLine(headOf(1)));
  const cache = readFileSync(fixture.cacheFile, "utf8");
  assert.match(cache, /^[0-9a-f]{64}\n$/);
});

// The reader reads the commit that bd reports for main, in the embedded
// database that bd reports, with the metrics file and usage event turned off.
test("the scan runs the reader once on the commit and database that bd reports", () => {
  const fixture = createFixture();
  assertClean(fixture.run());
  const calls = readFileSync(path.join(fixture.data, "reader-calls.log"), "utf8").split("\n").filter(Boolean);
  assert.deepEqual(calls, [
    `1 scan --data-dir ${path.join(fixture.data, "beads/embeddeddolt")} --database fake_db --commit ${headOf(1)}`,
  ]);
});

test("an unchanged clean commit skips the reader and Gitleaks", () => {
  const fixture = createFixture();
  assertClean(fixture.run());
  const before = counters(fixture);
  const cacheBefore = readFileSync(fixture.cacheFile, "utf8");
  const result = fixture.run();
  assertClean(result);
  assert.match(result.output, /unchanged since the last clean scan/);
  assert.match(result.output, scannedLine(headOf(1)));
  assert.deepEqual(counters(fixture), before, "the reader and Gitleaks did not run");
  assert.equal(readFileSync(fixture.cacheFile, "utf8"), cacheBefore);
});

test("a new Beads commit scans everything again", () => {
  const fixture = createFixture();
  assertClean(fixture.run());
  fixture.setIssue("fake-2", "Another clean description, edited.");
  fixture.commit();
  const before = counters(fixture);
  const result = fixture.run();
  assertFullScan(fixture, result, before);
  assert.match(result.output, /changed since the last clean scan: scanning everything/);
  assert.match(result.output, scannedLine(headOf(2)));
});

test("a fake secret in a new record is found on the incremental path and never recorded", () => {
  const fixture = createFixture();
  assertClean(fixture.run());
  const cacheBefore = readFileSync(fixture.cacheFile, "utf8");
  fixture.setIssue("fake-3", `FAKE TEST SECRET for the scanner test: ${FAKE_TOKEN}`);
  fixture.commit();
  const result = fixture.run();
  assertLeak(result);
  assert.match(result.output, /changed since the last clean scan/);
  assert.equal(readFileSync(fixture.cacheFile, "utf8"), cacheBefore, "a finding changes nothing in the record");
  assertLeak(fixture.run());
});

test("a fake secret only in the history of a changed record is found", () => {
  const fixture = createFixture();
  assertClean(fixture.run());
  // The current record is clean; one older value still holds the token.
  fixture.setIssue("fake-1", "A clean description, secret removed.", [`FAKE TEST SECRET: ${FAKE_TOKEN}`]);
  fixture.commit();
  assertLeak(fixture.run());
});

test("a fake secret in a Dolt commit message is found", () => {
  const fixture = createFixture();
  fixture.extra.push(valueLine("dolt_log.message", `FAKE TEST SECRET: ${FAKE_TOKEN}`));
  fixture.commit();
  assertLeak(fixture.run());
});

test("only repeated identical lines are dropped: a line that differs is still scanned", () => {
  const fixture = createFixture();
  // Many values share every line except one, which holds the token.
  fixture.extra.push(
    ...["Same text.", "Same text.", `Same text. ${FAKE_TOKEN}`, "Same text."].map((text) => valueLine("issues.notes", text)),
  );
  fixture.commit();
  const result = fixture.run();
  assertLeak(result);
  assert.match(result.output, /distinct lines to scan/);
});

// The real reader exits 1 on any table it cannot read; the scan must not pass
// what it printed before the failure.
test("a reader failure refuses a partial scan and records nothing", () => {
  const fixture = createFixture();
  writeFileSync(path.join(fixture.data, "reader-fail"), "");
  const result = fixture.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /fake read failure of table comments/);
  assert.match(result.output, /the Beads reader could not read all published data; refusing a partial security scan/);
  assert.doesNotMatch(result.output, /\[beads-gitleaks\] OK/);
  assert.equal(fixture.gitleaksRuns(), 0);
  assert.ok(!existsSync(fixture.cacheFile));
});

test("a missing reader, or one built from other source, is refused", () => {
  const fixture = createFixture();
  writeFileSync(path.join(fixture.data, "reader-version"), `nextjshx-beads-reader source-sha256 ${"0".repeat(64)}\n`);
  let result = fixture.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /expected nextjshx-beads-reader source-sha256 [0-9a-f]{64}, found nextjshx-beads-reader source-sha256 0{64}/);
  assert.match(result.output, /Run npm run beads:install-pinned to build the reader from this checkout/);
  // A changed reader source in the checkout makes the installed reader stale.
  writeFileSync(path.join(fixture.data, "reader-version"), `${READER_VERSION_LINE}\n`);
  assertClean(fixture.run());
  appendFileSync(path.join(fixture.repo, "scripts/beads/reader/main.go"), "\n// changed by the scanner test\n");
  result = fixture.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /Run npm run beads:install-pinned to build the reader from this checkout/);
  rmSync(path.join(fixture.repo, ".cache/beads-bin/beads-reader"));
  result = fixture.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /the Beads reader is missing/);
});

test("a Beads database that is not embedded Dolt is refused", () => {
  for (const context of [
    { backend: "dolt", dolt_mode: "server", beads_dir: "/x", database: "fake_db" },
    { backend: "dolt", dolt_mode: "embedded", beads_dir: "/x", database: "fake-db; drop" },
    { backend: "dolt", dolt_mode: "embedded", database: "fake_db" },
  ]) {
    const fixture = createFixture();
    writeFileSync(path.join(fixture.data, "context.json"), `${JSON.stringify(context)}\n`);
    const result = fixture.run();
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /the repository Beads database is unavailable, or it is not an embedded Dolt database/);
    assert.equal(fixture.readerCalls(), 0);
  }
});

// bd dolt push publishes only main, so a record on another branch never
// leaves the machine. If bd ever read another branch, the scan would check
// data other than what the push publishes.
test("a scan that would read a branch other than main is refused", () => {
  const fixture = createFixture();
  writeFileSync(path.join(fixture.data, "branch"), "feature");
  const result = fixture.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /bd reads Dolt branch feature, but bd dolt push publishes main/);
  assert.equal(fixture.readerCalls(), 0);
  assert.ok(!existsSync(fixture.cacheFile));
});

test("every bd database call is read-only", () => {
  const fixture = createFixture();
  assertClean(fixture.run());
  const calls = readFileSync(path.join(fixture.data, "bd-calls.log"), "utf8").split("\n").filter(Boolean);
  for (const kind of ["context --json", "vc status --json"]) {
    assert.ok(calls.some((call) => call.endsWith(` ${kind}`)), `the scanner calls bd ${kind}`);
  }
  for (const call of calls) {
    assert.match(call, /^--readonly -C /);
  }
});

test("a changed Gitleaks config forces a full rescan", () => {
  const fixture = createFixture();
  assertClean(fixture.run());
  appendFileSync(path.join(fixture.repo, ".gitleaks.toml"), "\n# changed by the scanner test\n");
  const before = counters(fixture);
  const result = fixture.run();
  assertFullScan(fixture, result, before);
  assert.match(result.output, /changed since the last clean scan: scanning everything/);
});

test("a changed scanner script or reader binary forces a full rescan", () => {
  const fixture = createFixture();
  assertClean(fixture.run());
  appendFileSync(path.join(fixture.repo, "scripts/security/run-beads-gitleaks.sh"), "\n# changed by the scanner test\n");
  let before = counters(fixture);
  assertFullScan(fixture, fixture.run(), before);
  appendFileSync(path.join(fixture.repo, ".cache/beads-bin/beads-reader"), "\n# changed by the scanner test\n");
  before = counters(fixture);
  assertFullScan(fixture, fixture.run(), before);
});

for (const [label, corrupt] of [
  ["an appended line", (file) => appendFileSync(file, `${"0".repeat(64)}\n`)],
  ["an empty file", (file) => writeFileSync(file, "")],
  ["a truncated line", (file) => writeFileSync(file, readFileSync(file, "utf8").slice(0, -10))],
  ["a line that is not a hash", (file) => writeFileSync(file, `${"z".repeat(64)}\n`)],
  ["an unreadable file", (file) => chmodSync(file, 0o000)],
]) {
  test(`a corrupt record (${label}) forces a full rescan`, () => {
    const fixture = createFixture();
    assertClean(fixture.run());
    corrupt(fixture.cacheFile);
    const before = counters(fixture);
    const result = fixture.run();
    assertFullScan(fixture, result, before);
    assert.match(result.output, /unreadable or malformed: scanning everything/);
    assert.match(readFileSync(fixture.cacheFile, "utf8"), /^[0-9a-f]{64}\n$/, "a clean scan writes a fresh record");
  });
}

test("--full ignores the recorded state, even a stale one", () => {
  const fixture = createFixture();
  assertClean(fixture.run());
  // Change the published lines without moving Dolt HEAD. Real Dolt cannot do
  // this; the test does it so only --full can see the token.
  fixture.writePublished(`${fixture.published()}${valueLine("issues.description", `FAKE TEST SECRET: ${FAKE_TOKEN}`)}\n`);
  const cacheBefore = readFileSync(fixture.cacheFile, "utf8");
  assertClean(fixture.run());
  const result = fixture.run("--full");
  assertLeak(result);
  assert.match(result.output, /--full: ignoring the recorded clean state/);
  assert.equal(readFileSync(fixture.cacheFile, "utf8"), cacheBefore);
});

test("--full on clean data scans everything", () => {
  const fixture = createFixture();
  assertClean(fixture.run());
  const before = counters(fixture);
  assertFullScan(fixture, fixture.run("--full"), before);
});

test("an unknown argument is rejected", () => {
  const fixture = createFixture();
  const result = fixture.run("--fast");
  assert.equal(result.status, 2, result.output);
  assert.match(result.output, /usage: run-beads-gitleaks.sh \[--full\]/);
});

// Gitleaks 8.30 scans stdin in 100,000-byte chunks and looks up to 25,000
// bytes further for a blank line. A stream of distinct lines with no blank
// lines (the 3e672ce scanner) was therefore cut at byte 125,000, and a secret
// across the cut was missed. Each case puts one secret across that cut in the
// plain distinct-line layout, so it also crosses a window seam or a long line.
const OLD_CUT = 125_000;
const tokenLine = `"issues.d": "${FAKE_TOKEN}"`;
const keyLine = () => valueLine("issues.description", `FAKE TEST KEY:\n${fakeKeyBlock()}`);
const longLine = (before, secret, after) => `"issues.description": "${"y".repeat(before)} ${secret} ${"y".repeat(after)}"`;
const BOUNDARY_CASES = [
  ...[39, 30, 20, 10, 1].map((back) => [`token starting ${back} bytes before the cut`, () => tokenLine, FAKE_TOKEN, OLD_CUT - back]),
  ["fake key block across the cut", keyLine, KEY_BEGIN, OLD_CUT - 800],
  ["token in a 65 KB line", () => longLine(24_980, FAKE_TOKEN, 40_000), FAKE_TOKEN, OLD_CUT - 20],
  // The token spans bytes 19,978-20,017 of the line: across the end of the
  // first 20,000-byte window, whole in the second.
  ["token across a window seam of a 65 KB line", () => longLine(19_954, FAKE_TOKEN, 45_000), FAKE_TOKEN, OLD_CUT - 15],
  [
    "fake key block in a 65 KB line",
    () => longLine(30_000, JSON.stringify(fakeKeyBlock()).slice(1, -1), 33_000),
    KEY_BEGIN,
    OLD_CUT - 500,
  ],
];

// Writes the published lines so that `marker` starts at byte `target` of the
// plain distinct-line stream (the reader's lines, "\n" after each).
function layOutAcrossCut(fixture, secretLine, marker, target) {
  const lineStart = target - secretLine.indexOf(marker);
  const filler = (n) => `"issues.note": "filler ${String(n).padStart(7, "0")} ${"x".repeat(40)}"`;
  const lines = [];
  let offset = 0;
  let n = 0;
  while (offset + filler(n).length + 1 + 40 <= lineStart) {
    lines.push(filler(n));
    offset += filler(n).length + 1;
    n += 1;
  }
  const padPrefix = `"issues.pad": "`;
  lines.push(`${padPrefix}${"z".repeat(lineStart - offset - 1 - padPrefix.length - 1)}"`);
  lines.push(secretLine);
  for (let end = n + 400; n < end; n += 1) {
    lines.push(filler(n));
  }
  const text = `${lines.join("\n")}\n`;
  assert.equal(text.indexOf(marker), target, "the layout puts the secret across the cut");
  fixture.writePublished(text);
}

for (const [label, makeLine, marker, target] of BOUNDARY_CASES) {
  test(`a secret at a Gitleaks chunk boundary is found (${label})`, () => {
    const fixture = createFixture();
    layOutAcrossCut(fixture, makeLine(), marker, target);
    assertLeak(fixture.run());
  });
}

// A line longer than a whole chunk cannot end at a blank line, so Gitleaks
// must cut it; only the windows keep the token whole. The line comes first,
// so the cut lands 125,000 bytes into the stream.
test("a secret in a line longer than one Gitleaks chunk is found", () => {
  const fixture = createFixture();
  const line = longLine(OLD_CUT - 20 - `"issues.description": " `.length, FAKE_TOKEN, 20_000);
  assert.ok(line.length > 130_000);
  assert.equal(line.indexOf(FAKE_TOKEN), OLD_CUT - 20);
  fixture.writePublished(`${line}\n`);
  assertLeak(fixture.run());
});

// The BEGIN mention sits in one older value only, so the stream holds a
// single copy of that line. (Two copies of a BEGIN line already match the
// private-key rule together, which would hide whether the key is found.)
function keyFixture(currentKey, historyKey) {
  const fixture = createFixture();
  fixture.setIssue("fake-1", "Clean now.", [`Docs: the scanner looks for\n${KEY_BEGIN}\nblocks.`]);
  fixture.setIssue(
    "fake-2",
    currentKey ? `FAKE TEST KEY:\n${fakeKeyBlock()}` : "Clean now.",
    historyKey ? [`old:\n${fakeKeyBlock()}`] : [],
  );
  fixture.commit();
  return fixture;
}

test("a JSON-escaped fake key block is found after an earlier BEGIN mention, current or history-only", () => {
  assertClean(keyFixture(false, false).run());
  assertLeak(keyFixture(true, false).run());
  assertLeak(keyFixture(false, true).run());
});

test("the test's git setup and scanner runs ignore an inherited GIT_DIR", () => {
  const sentinel = path.join(scratch, "sentinel");
  mkdirSync(sentinel);
  gitInit(sentinel);
  const snapshot = () => ["config", "HEAD"].map((name) => readFileSync(path.join(sentinel, ".git", name), "utf8"));
  const before = snapshot();
  const names = ["GIT_DIR", "GIT_INDEX_FILE"];
  const saved = names.map((name) => process.env[name]);
  // What a pre-commit hook exports for the repository being committed.
  process.env.GIT_DIR = path.join(sentinel, ".git");
  process.env.GIT_INDEX_FILE = path.join(sentinel, ".git", "index");
  let fixture;
  try {
    fixture = createFixture();
    assertClean(fixture.run());
  } finally {
    names.forEach((name, n) => {
      if (saved[n] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = saved[n];
      }
    });
  }
  assert.deepEqual(snapshot(), before, "the sentinel repository's config and HEAD are unchanged");
  assert.ok(existsSync(path.join(fixture.repo, ".git", "HEAD")), "the fixture got its own repository");
});

// push-safe.sh (npm run beads:push), nxhx-s8y.1.23. bd dolt push publishes
// whatever commit main has when it runs, so the push must refuse a commit
// that the scan did not check. The fake bd records each push; nothing is
// pushed anywhere.
test("beads:push pushes the commit that the scan checked, on a full scan and on a recorded clean state", () => {
  const fixture = createFixture();
  let result = fixture.runPush();
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, scannedLine(headOf(1)));
  assert.match(result.output, /No recorded clean state: scanning everything/);
  assert.deepEqual(fixture.pushes(), [`main ${headOf(1)}`]);
  result = fixture.runPush();
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /unchanged since the last clean scan/);
  assert.match(result.output, scannedLine(headOf(1)));
  assert.deepEqual(fixture.pushes(), [`main ${headOf(1)}`, `main ${headOf(1)}`]);
});

test("a Beads write between the scan and the push makes beads:push refuse", () => {
  for (const recorded of [false, true]) {
    const fixture = createFixture();
    if (recorded) {
      assertClean(fixture.run());
    }
    // A fake secret in a write that lands after the scan.
    fixture.setIssue("fake-3", `FAKE TEST SECRET for the push test: ${FAKE_TOKEN}`);
    fixture.commitAt("after-scan");
    const result = fixture.runPush();
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, scannedLine(headOf(1)));
    assert.match(
      result.output,
      new RegExp(`Beads moved from main ${headOf(1)} to main ${headOf(2)} after the scan, so the push would publish data that no scan checked\\. Refusing`),
    );
    assert.deepEqual(fixture.pushes(), [], "nothing was pushed");
    // The next run scans the write, finds the fake secret, and pushes nothing.
    assertLeak(fixture.runPush());
    assert.deepEqual(fixture.pushes(), []);
  }
});

// bd reads HEAD again inside bd dolt push, a moment after push-safe.sh checked
// it, and bd 1.1.0 cannot push a named commit. A write in that moment is
// found by the HEAD check after the push and scanned at once.
test("a Beads write as the push starts is scanned right after the push", () => {
  for (const description of ["A clean late write.", `FAKE TEST SECRET: ${FAKE_TOKEN}`]) {
    const fixture = createFixture();
    fixture.setIssue("fake-3", description);
    fixture.commitAt("during-push");
    const result = fixture.runPush();
    assert.deepEqual(fixture.pushes(), [`main ${headOf(2)}`]);
    assert.match(
      result.output,
      new RegExp(`Beads moved from main ${headOf(1)} to main ${headOf(2)} while bd dolt push ran, so the push may have published a commit that no scan checked\\. Scanning it now`),
    );
    assert.equal(fixture.gitleaksRuns(), 2, "the new state was scanned after the push");
    if (description.includes(FAKE_TOKEN)) {
      // The scan before the push passed, so only the scan after it finds the secret.
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /leaks found: [1-9]/);
      assert.ok(!result.output.includes(FAKE_TOKEN), "Gitleaks output must stay redacted");
      assert.match(result.output, /the push may already have published it/);
      // nxhx-s8y.1.125: the pushed Dolt history keeps the value, so the
      // message names rotation as the remedy, not removal from Beads.
      assert.match(
        result.output,
        /Rotate any secret that the scan found\. Rotation is the remedy: removing a secret from Beads does not unpublish it, because the published Dolt history keeps it\. See "What the Beads scan covers" in SECURITY\.md\./,
      );
      assert.doesNotMatch(result.output, /then remove it from Beads/);
    } else {
      assert.equal(result.status, 0, result.output);
      assert.match(result.output, scannedLine(headOf(2)));
    }
  }
});

test("beads:push pushes nothing when the Beads scan finds a fake secret", () => {
  const fixture = createFixture();
  fixture.setIssue("fake-3", `FAKE TEST SECRET for the push test: ${FAKE_TOKEN}`);
  fixture.commit();
  assertLeak(fixture.runPush());
  assert.deepEqual(fixture.pushes(), []);
});
