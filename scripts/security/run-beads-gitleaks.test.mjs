// Tests for run-beads-gitleaks.sh: what it reads (records, memories, the
// config table, histories, and audit events, all read-only, on main only),
// the recorded clean state, --full, and the distinct-line scan. The last
// tests cover scripts/beads/push-safe.sh, which pushes only the Dolt commit
// that the scan checked.
//
// Each test copies the real scanner and Gitleaks config into a temporary Git
// repository, puts a fake `bd` at the pinned path, and serves made-up Beads
// records from a temporary directory. The real Gitleaks binary does the
// scanning; a thin wrapper in front of it only counts its stdin runs.
// Nothing here reads the repository's own Beads data.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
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
const PUSH_SAFE = path.join(ROOT, "scripts/beads/push-safe.sh");
const scannerSource = readFileSync(SCANNER, "utf8");
const pinned = (name) => {
  const match = scannerSource.match(new RegExp(`readonly ${name}="([^"]+)"`));
  assert.ok(match, `scanner pins ${name}`);
  return match[1];
};
const BD_VERSION_LINE =
  `bd version ${pinned("BEADS_VERSION")} (${pinned("BEADS_BUILD_LABEL")}: main@${pinned("BEADS_COMMIT").slice(0, 12)})`;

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
  // The fake bd reports these as export owner filters.
  delete env.BD_EXPORT_EXCLUDE_OWNERS;
  delete env.BD_EXPORT_EXCLUDE_OWNER;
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

// Serves the fixture, as another agent's Beads writes would land mid-scan:
//   - "$data/pending/" (from commitPending) replaces the served state at the
//     first history call;
//   - "$data/move-head-on-history" moves HEAD at the first history call;
//   - "$data/move-head-on-every-history" moves HEAD at every history call;
//   - "$data/export-once.jsonl" is served by the next export only, as an
//     export that a Beads write tore in two would be.
// `config get <key>` reports the value of BD_<KEY> from the environment, as
// real bd does for keys that live in config files or the environment, or
// prints "$data/config-get.json" when it exists.
// `-C <repo> dolt push` records the branch and HEAD that it publishes, after
// it applies "$data/during-push/": a write that lands as the push starts.
// It logs every call and refuses any other database command without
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
case "$1" in
  context) echo "fake context" ;;
  export)
    if [[ -e "$data/export-once.jsonl" ]]; then
      cat "$data/export-once.jsonl"
      rm "$data/export-once.jsonl"
      exit 0
    fi
    cat "$data/export.jsonl"
    ;;
  config)
    if [[ "$2 \${4:-}" == "get --json" ]]; then
      if [[ -e "$data/config-get.json" ]]; then
        cat "$data/config-get.json"
        exit 0
      fi
      variable="BD_$(printf '%s' "$3" | tr 'a-z.' 'A-Z_')"
      printf '{"key":"%s","value":"%s","location":"config.yaml"}\\n' "$3" "\${!variable:-}"
      exit 0
    fi
    [[ "$2 \${3:-}" == "list --json" ]] || exit 64
    cat "$data/config.json"
    ;;
  vc) printf '{"branch":"%s","commit":"%s","schema_version":1}\\n' "$(cat "$data/branch")" "$(cat "$data/head")" ;;
  history)
    if [[ "\${3:-}" == "--events" ]]; then
      echo "$2" >>"$data/events-calls.log"
      if [[ -e "$data/fail-events-$2" ]]; then
        echo "fake events failure" >&2
        exit 1
      fi
      cat "$data/events/$2.json"
      exit 0
    fi
    echo "$2" >>"$data/history-calls.log"
    if [[ -d "$data/pending" ]]; then
      cp -R "$data/pending/." "$data/"
      rm -rf "$data/pending"
    fi
    if [[ -e "$data/move-head-on-history" ]]; then
      rm "$data/move-head-on-history"
      head="$(cat "$data/head")"
      printf 'bbbb%s' "\${head:4}" >"$data/head"
    fi
    if [[ -e "$data/move-head-on-every-history" ]]; then
      head="$(cat "$data/head")"
      printf '%04d%s' "$(($(wc -l <"$data/history-calls.log")))" "\${head:4}" >"$data/head"
    fi
    if [[ -e "$data/fail-$2" ]]; then
      echo "fake decode failure" >&2
      exit 1
    fi
    cat "$data/history/$2.json"
    ;;
  *) exit 64 ;;
esac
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
// applies "$data/after-scan/", a Beads write that lands after the scan's last
// read and before the push.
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

function issue(id, description) {
  return { _type: "issue", id, title: `Fake test issue ${id}`, description };
}

// One audit event in the shape `bd history <id> --events --json` prints.
function event(issueId, eventType, extra = {}) {
  return { id: `${issueId}-${eventType}`, issue_id: issueId, event_type: eventType, actor: "test", ...extra, created_at: "2026-01-01T00:00:00Z" };
}

function headOf(n) {
  return `${String(n).padStart(4, "0")}${"a".repeat(28)}`;
}

function createFixture() {
  fixtureCount += 1;
  const base = path.join(scratch, `case-${fixtureCount}`);
  const repo = path.join(base, "repo");
  const data = path.join(base, "data");
  const bin = path.join(base, "bin");
  for (const dir of [
    path.join(repo, "scripts/security"),
    path.join(repo, "scripts/beads"),
    path.join(repo, ".cache/beads-bin"),
    path.join(data, "history"),
    path.join(data, "events"),
    bin,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(path.join(data, "branch"), "main");
  gitInit(repo);
  copyFileSync(SCANNER, path.join(repo, "scripts/security/run-beads-gitleaks.sh"));
  copyFileSync(path.join(ROOT, ".gitleaks.toml"), path.join(repo, ".gitleaks.toml"));
  writeFileSync(path.join(repo, ".cache/beads-bin/bd"), FAKE_BD);
  chmodSync(path.join(repo, ".cache/beads-bin/bd"), 0o755);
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
    issues: new Map(),
    // `bd remember` records: bd export --all and bd config list both carry them.
    memories: new Map([["fake-note", "A clean memory."]]),
    // Other config table rows (bd settings and `bd kv` values): only
    // bd config list carries them.
    config: new Map([["issue_prefix", "fake"]]),
    // Audit events beyond the "created" event that every issue has.
    events: new Map(),
    head: 0,
    // Stages a record with optional older history entries.
    setIssue(id, description, olderDescriptions = []) {
      this.issues.set(id, { entry: issue(id, description), olderDescriptions });
    },
    // Extra environment for the scanner run.
    env: {},
    // Moves Dolt HEAD. Like real bd, every issue's history then lists the new
    // commit, with many identical lines across entries.
    commit(target = data) {
      this.head += 1;
      for (const dir of ["history", "events"]) {
        mkdirSync(path.join(target, dir), { recursive: true });
      }
      const lines = [
        ...[...this.issues.values()].map(({ entry }) => JSON.stringify(entry)),
        ...[...this.memories].map(([key, value]) => JSON.stringify({ _type: "memory", key, value })),
      ];
      writeFileSync(path.join(target, "export.jsonl"), `${lines.join("\n")}\n`);
      const configTable = Object.fromEntries([
        ...this.config,
        ...[...this.memories].map(([key, value]) => [`kv.memory.${key}`, value]),
      ]);
      writeFileSync(path.join(target, "config.json"), `${JSON.stringify(configTable, null, 2)}\n`);
      for (const id of this.issues.keys()) {
        const events = [event(id, "created"), ...(this.events.get(id) ?? [])];
        writeFileSync(path.join(target, "events", `${id}.json`), `${JSON.stringify(events, null, 2)}\n`);
      }
      for (const [id, { entry, olderDescriptions }] of this.issues) {
        const entries = [
          ...Array.from({ length: this.head }, (_, n) => ({
            CommitHash: headOf(this.head - n),
            Committer: "test",
            Issue: entry,
          })),
          ...olderDescriptions.map((description) => ({
            CommitHash: headOf(0),
            Committer: "test",
            Issue: { ...entry, description },
          })),
        ];
        this.writeHistory(id, entries, target);
      }
      writeFileSync(path.join(target, "head"), headOf(this.head));
    },
    // Stages the next commit, which the fake bd serves from the first history
    // call of the next scan on: a Beads write that lands mid-scan.
    commitPending() {
      this.commit(path.join(data, "pending"));
    },
    // Stages the next commit in "after-scan" or "during-push" for a
    // push-safe.sh run (see SCAN_THEN_WRITE and FAKE_BD).
    commitAt(moment) {
      this.commit(path.join(data, moment));
    },
    writeHistory(id, entries, target = data) {
      this.writeRawHistory(id, `${JSON.stringify(entries, null, 2)}\n`, target);
    },
    // The scanner treats history output as text, so a test can lay out exact bytes.
    writeRawHistory(id, text, target = data) {
      writeFileSync(path.join(target, "history", `${id}.json`), text);
    },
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
        copyFileSync(PUSH_SAFE, path.join(repo, "scripts/beads/push-safe.sh"));
      }
      return this.runScript("scripts/beads/push-safe.sh", ...args);
    },
    // "<branch> <commit>" for each bd dolt push.
    pushes: () => {
      const log = path.join(data, "pushes.log");
      return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
    },
    historyCalls: () => count("history-calls.log"),
    eventsCalls: () => count("events-calls.log"),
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

// A full scan decodes every history and reads every issue's events (two
// issues) and runs Gitleaks once.
function assertFullScan(fixture, result, before) {
  assertClean(result);
  assert.equal(fixture.historyCalls(), before.historyCalls + 2, result.output);
  assert.equal(fixture.eventsCalls(), before.eventsCalls + 2, result.output);
  assert.equal(fixture.gitleaksRuns(), before.gitleaksRuns + 1, result.output);
}

function counters(fixture) {
  return { historyCalls: fixture.historyCalls(), eventsCalls: fixture.eventsCalls(), gitleaksRuns: fixture.gitleaksRuns() };
}

test("the first run scans everything and records one hash, never content", () => {
  const fixture = createFixture();
  const result = fixture.run();
  assertFullScan(fixture, result, { historyCalls: 0, eventsCalls: 0, gitleaksRuns: 0 });
  assert.match(result.output, /No recorded clean state: scanning everything/);
  const cache = readFileSync(fixture.cacheFile, "utf8");
  assert.match(cache, /^[0-9a-f]{64}\n$/);
});

test("an unchanged clean set skips decoding and Gitleaks", () => {
  const fixture = createFixture();
  assertClean(fixture.run());
  const before = counters(fixture);
  const cacheBefore = readFileSync(fixture.cacheFile, "utf8");
  const result = fixture.run();
  assertClean(result);
  assert.match(result.output, /unchanged since the last clean scan/);
  assert.deepEqual(counters(fixture), before, "no history was decoded and Gitleaks did not run");
  assert.equal(readFileSync(fixture.cacheFile, "utf8"), cacheBefore);
});

test("a new Beads commit or an uncommitted change scans everything again", () => {
  const fixture = createFixture();
  assertClean(fixture.run());
  fixture.setIssue("fake-2", "Another clean description, edited.");
  fixture.commit();
  let before = counters(fixture);
  let result = fixture.run();
  assertFullScan(fixture, result, before);
  assert.match(result.output, /changed since the last clean scan: scanning everything/);
  // Same HEAD, different export: an uncommitted Beads write.
  appendFileSync(path.join(fixture.data, "export.jsonl"), `${JSON.stringify(issue("fake-9", "Uncommitted."))}\n`);
  writeFileSync(path.join(fixture.data, "history", "fake-9.json"), "[]\n");
  writeFileSync(path.join(fixture.data, "events", "fake-9.json"), "[]\n");
  before = counters(fixture);
  result = fixture.run();
  assertClean(result);
  assert.equal(fixture.historyCalls(), before.historyCalls + 3);
  assert.equal(fixture.eventsCalls(), before.eventsCalls + 3);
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
  // The current record is clean; one older history entry still holds the token.
  fixture.setIssue("fake-1", "A clean description, secret removed.", [`FAKE TEST SECRET: ${FAKE_TOKEN}`]);
  fixture.commit();
  assertLeak(fixture.run());
});

test("only repeated identical lines are dropped: a line that differs is still scanned", () => {
  const fixture = createFixture();
  // Many entries share every line except one, which holds the token.
  fixture.setIssue("fake-1", "Same text.", ["Same text.", "Same text.", `Same text. ${FAKE_TOKEN}`, "Same text."]);
  fixture.commit();
  fixture.commit();
  fixture.commit();
  const result = fixture.run();
  assertLeak(result);
  assert.match(result.output, /distinct lines to scan/);
});

// bd export --all carried memories before the config table was scanned, so
// this case guards existing coverage; the kv case below is new coverage.
test("a fake secret in a memory record is found", () => {
  const fixture = createFixture();
  fixture.memories.set("fake-note", `FAKE TEST SECRET: ${FAKE_TOKEN}`);
  fixture.commit();
  assertLeak(fixture.run());
});

test("a fake secret in a bd kv value, which the export leaves out, is found", () => {
  const fixture = createFixture();
  fixture.config.set("kv.fake-flag", `FAKE TEST SECRET: ${FAKE_TOKEN}`);
  fixture.commit();
  assert.ok(!readFileSync(path.join(fixture.data, "export.jsonl"), "utf8").includes(FAKE_TOKEN));
  assertLeak(fixture.run());
});

test("a fake secret in an audit event is found", () => {
  const fixture = createFixture();
  fixture.events.set("fake-2", [event("fake-2", "commented", { comment: `FAKE TEST SECRET: ${FAKE_TOKEN}` })]);
  fixture.commit();
  assertLeak(fixture.run());
});

test("an uncommitted config change with the same Dolt commit and export is scanned", () => {
  const fixture = createFixture();
  assertClean(fixture.run());
  // Only bd config list changes, as an uncommitted `bd kv set` would do.
  const configFile = path.join(fixture.data, "config.json");
  const configTable = JSON.parse(readFileSync(configFile, "utf8"));
  configTable["kv.fake-flag"] = `FAKE TEST SECRET: ${FAKE_TOKEN}`;
  writeFileSync(configFile, `${JSON.stringify(configTable, null, 2)}\n`);
  const result = fixture.run();
  assertLeak(result);
  assert.match(result.output, /changed since the last clean scan: scanning everything/);
});

test("an audit-event read failure refuses a partial scan and records nothing", () => {
  const fixture = createFixture();
  writeFileSync(path.join(fixture.data, "fail-events-fake-2"), "");
  const result = fixture.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /audit events of fake-2; refusing a partial security scan/);
  assert.ok(!existsSync(fixture.cacheFile));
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
  assert.equal(fixture.historyCalls(), 0);
  assert.ok(!existsSync(fixture.cacheFile));
});

test("every bd database call is read-only", () => {
  const fixture = createFixture();
  assertClean(fixture.run());
  const calls = readFileSync(path.join(fixture.data, "bd-calls.log"), "utf8").split("\n").filter(Boolean);
  for (const kind of [
    "context",
    "config get export.exclude_owners --json",
    "config get export.exclude_owner --json",
    "vc status --json",
    "export --all",
    "config list --json",
    "history fake-1 --json",
    "history fake-1 --events --json",
  ]) {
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

test("a changed scanner script forces a full rescan", () => {
  const fixture = createFixture();
  assertClean(fixture.run());
  appendFileSync(path.join(fixture.repo, "scripts/security/run-beads-gitleaks.sh"), "\n# changed by the scanner test\n");
  const before = counters(fixture);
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
  // Change a decoded history without moving Dolt HEAD or the export. Real Dolt
  // cannot do this; the test does it so only --full can see the token.
  fixture.writeHistory("fake-1", [
    { CommitHash: headOf(fixture.head), Committer: "test", Issue: issue("fake-1", `FAKE TEST SECRET: ${FAKE_TOKEN}`) },
  ]);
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

// A scan passes only for a state that stayed the same for the whole scan, so
// the state it passes is the state that a push would publish.
test("Beads changing during the scan scans the new state and records only that stable state", () => {
  const fixture = createFixture();
  writeFileSync(path.join(fixture.data, "move-head-on-history"), "");
  const result = fixture.run();
  assertClean(result);
  assert.match(result.output, /Beads changed during the scan \(Dolt HEAD\): scanning the new state \(attempt 2 of 3\)/);
  assert.equal(fixture.historyCalls(), 4, "both issues were decoded twice");
  assert.equal(fixture.gitleaksRuns(), 2);
  assert.match(readFileSync(fixture.cacheFile, "utf8"), /^[0-9a-f]{64}\n$/);
  // The recorded state is the new one, so the next run skips.
  const before = counters(fixture);
  const again = fixture.run();
  assertClean(again);
  assert.match(again.output, /unchanged since the last clean scan/);
  assert.deepEqual(counters(fixture), before);
});

test("a fake secret that a Beads write adds during the scan is found, never passed", () => {
  const fixture = createFixture();
  // The scan starts on clean data; the write lands at its first history call.
  fixture.setIssue("fake-3", `FAKE TEST SECRET for the scanner test: ${FAKE_TOKEN}`);
  fixture.commitPending();
  const result = fixture.run();
  assertLeak(result);
  assert.match(result.output, /Beads changed during the scan \(Dolt HEAD, export\)/);
  assert.equal(fixture.gitleaksRuns(), 2, "the first, clean scan did not pass the changed data");
  assert.ok(!existsSync(fixture.cacheFile));
});

test("Beads changing during every scan is refused after three attempts", () => {
  const fixture = createFixture();
  writeFileSync(path.join(fixture.data, "move-head-on-every-history"), "");
  const result = fixture.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /Beads changed during each of 3 scans \(last change: Dolt HEAD\)/);
  assert.doesNotMatch(result.output, /\[beads-gitleaks\] OK/);
  assert.equal(fixture.gitleaksRuns(), 3);
  assert.ok(!existsSync(fixture.cacheFile));
});

// bd export --all leaves out the issues of filtered owners, and the scanner
// takes issue IDs from the export, so a filter would hide those issues.
test("an export owner filter from a config file or the environment is refused", () => {
  const fixture = createFixture();
  assertClean(fixture.run());
  for (const variable of ["BD_EXPORT_EXCLUDE_OWNERS", "BD_EXPORT_EXCLUDE_OWNER"]) {
    fixture.env = { [variable]: "fake-owner" };
    const before = counters(fixture);
    const result = fixture.run();
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /is set \(or unreadable\) in a Beads config file or the environment/);
    assert.doesNotMatch(result.output, /\[beads-gitleaks\] OK/);
    assert.deepEqual(counters(fixture), before, "the recorded clean state does not skip the check");
  }
});

test("an export owner filter in the config table is refused", () => {
  for (const key of ["export.exclude_owners", "export.exclude_owner"]) {
    const fixture = createFixture();
    fixture.config.set(key, "fake-owner");
    fixture.commit();
    const result = fixture.run();
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /the Beads config table sets export.exclude_owners or export.exclude_owner/);
    assert.equal(fixture.historyCalls(), 0);
    assert.ok(!existsSync(fixture.cacheFile));
  }
});

// bd export drops comment read errors, so the export's comment_count is the
// only sign that comments are missing from what the scan reads.
test("an export with fewer comments than its comment count refuses a partial scan", () => {
  const fixture = createFixture();
  const { entry } = fixture.issues.get("fake-2");
  entry.comment_count = 2;
  entry.comments = [{ id: 1, issue_id: "fake-2", author: "test", text: "A clean comment." }];
  fixture.commit();
  const result = fixture.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /comment count that differs from the exported comments for 1 issues \(first: fake-2\)/);
  assert.equal(fixture.historyCalls(), 0);
  assert.ok(!existsSync(fixture.cacheFile));
  // Matching counts pass.
  entry.comments.push({ id: 2, issue_id: "fake-2", author: "test", text: "Another clean comment." });
  fixture.commit();
  assertClean(fixture.run());
});

// Review of e57b1f7 (nxhx-s8y.1.24): bd export reads the comments and then the
// comment counts in two queries, so a comment written between them gives one
// export a count above its comments. That is a Beads write, not a read error,
// so the scan reads Beads again and scans the new state instead of refusing.
test("a comment written during bd export makes the scan read Beads again, not refuse", () => {
  for (const lastComment of ["Another clean comment.", `FAKE TEST SECRET: ${FAKE_TOKEN}`]) {
    const fixture = createFixture();
    const { entry } = fixture.issues.get("fake-2");
    entry.comment_count = 2;
    entry.comments = [
      { id: 1, issue_id: "fake-2", author: "test", text: "A clean comment." },
      { id: 2, issue_id: "fake-2", author: "test", text: lastComment },
    ];
    fixture.commit();
    // The first export read the comments before the second one and the count after it.
    const torn = readFileSync(path.join(fixture.data, "export.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .map((record) => (record.id === "fake-2" ? { ...record, comments: record.comments.slice(0, 1) } : record));
    writeFileSync(path.join(fixture.data, "export-once.jsonl"), `${torn.map((record) => JSON.stringify(record)).join("\n")}\n`);
    const result = fixture.run();
    assert.match(result.output, /comment count that differs from the exported comments for 1 issues \(first: fake-2\): reading Beads again/);
    assert.match(result.output, /Beads changed during the scan \(export\): scanning the new state \(attempt 2 of 3\)/);
    assert.equal(fixture.historyCalls(), 2, "only the whole export was decoded");
    assert.equal(fixture.gitleaksRuns(), 1);
    if (lastComment.includes(FAKE_TOKEN)) {
      assertLeak(result);
    } else {
      assertClean(result);
    }
  }
});

// Review of e57b1f7 (nxhx-s8y.1.24): the owner filter check read .value with a
// default of "", so an answer without a top-level value passed. With
// BD_JSON_ENVELOPE=1, bd 1.1.0 nests the answer under data, as in the first case.
test("an owner filter answer that is not one object with the key and an empty string value is refused", () => {
  const fixture = createFixture();
  for (const answer of [
    JSON.stringify({ data: { key: "export.exclude_owners", location: "config.yaml", value: "fake-owner" }, schema_version: 1 }),
    JSON.stringify({ key: "export.exclude_owners", location: "config.yaml" }),
    JSON.stringify({ key: "export.exclude_owners", value: null }),
    JSON.stringify({ key: "export.other", value: "" }),
    `${JSON.stringify({ key: "export.exclude_owners", value: "fake-owner" })}\n${JSON.stringify({ key: "export.exclude_owners", value: "" })}`,
  ]) {
    writeFileSync(path.join(fixture.data, "config-get.json"), `${answer}\n`);
    const result = fixture.run();
    assert.equal(result.status, 1, `${answer}\n${result.output}`);
    assert.match(result.output, /export\.exclude_owners is set \(or unreadable\) in a Beads config file or the environment/);
    assert.equal(fixture.historyCalls(), 0);
    assert.ok(!existsSync(fixture.cacheFile));
  }
});

// Review of e57b1f7 (nxhx-s8y.1.24): a scan whose state went stale ran to its
// end, up to 13 minutes on the real data, before the new state was scanned.
// It now reads Dolt HEAD after every 50 issues and stops early when it moved.
test("a Dolt HEAD move during a long scan stops that scan early", () => {
  const fixture = createFixture();
  for (let n = 3; n <= 60; n += 1) {
    fixture.setIssue(`fake-${n}`, "A clean description.");
  }
  fixture.commit();
  writeFileSync(path.join(fixture.data, "move-head-on-history"), "");
  const result = fixture.run();
  assertClean(result);
  assert.match(result.output, /Dolt HEAD moved after 50 of 60 issues: stopping this scan early/);
  assert.match(result.output, /Beads changed during the scan \(Dolt HEAD\): scanning the new state \(attempt 2 of 3\)/);
  assert.equal(fixture.historyCalls(), 50 + 60);
  assert.equal(fixture.gitleaksRuns(), 1, "the stale scan did not run Gitleaks");
});

test("a history decode failure refuses a partial scan and records nothing", () => {
  const fixture = createFixture();
  writeFileSync(path.join(fixture.data, "fail-fake-2"), "");
  const result = fixture.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /refusing a partial security scan/);
  assert.ok(!existsSync(fixture.cacheFile));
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
const tokenLine = `      "d": "${FAKE_TOKEN}",`;
const keyLine = () => `      "description": ${JSON.stringify(`FAKE TEST KEY:\n${fakeKeyBlock()}`)},`;
const longLine = (before, secret, after) => `      "description": "${"y".repeat(before)} ${secret} ${"y".repeat(after)}",`;
const BOUNDARY_CASES = [
  ...[39, 30, 20, 10, 1].map((back) => [`token starting ${back} bytes before the cut`, () => tokenLine, FAKE_TOKEN, OLD_CUT - back]),
  ["fake key block across the cut", keyLine, KEY_BEGIN, OLD_CUT - 800],
  ["token in a 65 KB line", () => longLine(24_980, FAKE_TOKEN, 40_000), FAKE_TOKEN, OLD_CUT - 20],
  // The token spans bytes 19,978-20,017 of the line: across the end of the
  // first 20,000-byte window, whole in the second.
  ["token across a window seam of a 65 KB line", () => longLine(19_955, FAKE_TOKEN, 45_000), FAKE_TOKEN, OLD_CUT - 15],
  [
    "fake key block in a 65 KB line",
    () => longLine(30_000, JSON.stringify(fakeKeyBlock()).slice(1, -1), 33_000),
    KEY_BEGIN,
    OLD_CUT - 500,
  ],
];

// Writes fake-1's history so that `marker` starts at byte `target` of the
// plain distinct-line stream (export lines, then history lines, "\n" after each).
function layOutAcrossCut(fixture, secretLine, marker, target) {
  const exportText = readFileSync(path.join(fixture.data, "export.jsonl"), "utf8");
  const lineStart = target - secretLine.indexOf(marker);
  const filler = (n) => `      "note": "filler ${String(n).padStart(7, "0")} ${"x".repeat(40)}",`;
  const lines = [];
  let offset = exportText.length;
  let n = 0;
  while (offset + filler(n).length + 1 + 40 <= lineStart) {
    lines.push(filler(n));
    offset += filler(n).length + 1;
    n += 1;
  }
  const padPrefix = `      "pad": "`;
  lines.push(`${padPrefix}${"z".repeat(lineStart - offset - 1 - padPrefix.length - 2)}",`);
  lines.push(secretLine);
  for (let end = n + 400; n < end; n += 1) {
    lines.push(filler(n));
  }
  const historyText = `${lines.join("\n")}\n`;
  assert.equal(`${exportText}${historyText}`.indexOf(marker), target, "the layout puts the secret across the cut");
  fixture.writeRawHistory("fake-1", historyText);
}

for (const [label, makeLine, marker, target] of BOUNDARY_CASES) {
  test(`a secret at a Gitleaks chunk boundary is found (${label})`, () => {
    const fixture = createFixture();
    fixture.issues.clear();
    fixture.setIssue("fake-1", "Clean now.");
    fixture.commit();
    layOutAcrossCut(fixture, makeLine(), marker, target);
    assertLeak(fixture.run());
  });
}

// A line longer than a whole chunk cannot end at a blank line, so Gitleaks
// must cut it; only the windows keep the token whole. The line comes first in
// the history, so the cut lands 125,000 bytes into the stream.
test("a secret in a line longer than one Gitleaks chunk is found", () => {
  const fixture = createFixture();
  fixture.issues.clear();
  fixture.setIssue("fake-1", "Clean now.");
  fixture.commit();
  const exportText = readFileSync(path.join(fixture.data, "export.jsonl"), "utf8");
  const line = longLine(OLD_CUT - 20 - exportText.length - `      "description": " `.length, FAKE_TOKEN, 20_000);
  assert.ok(line.length > 130_000);
  assert.equal(`${exportText}${line}\n`.indexOf(FAKE_TOKEN), OLD_CUT - 20);
  fixture.writeRawHistory("fake-1", `${line}\n`);
  assertLeak(fixture.run());
});

// The BEGIN mention sits in one older snapshot only, so the stream holds a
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
function scannedLine(head) {
  return new RegExp(`\\[beads-gitleaks\\] OK: scanned Dolt branch main at commit ${head}\\n`);
}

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
    // A fake secret in a write that lands after the scan's last read.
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
