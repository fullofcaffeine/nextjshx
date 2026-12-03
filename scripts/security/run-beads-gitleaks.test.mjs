// Tests for run-beads-gitleaks.sh: the recorded clean state, --full, and the
// distinct-line scan.
//
// Each test copies the real scanner and Gitleaks config into a temporary Git
// repository, puts a fake `bd` at the pinned path, and serves made-up Beads
// records from a temporary directory. The real Gitleaks binary does the
// scanning; a thin wrapper in front of it only counts its stdin runs.
// Nothing here reads the repository's own Beads data.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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

const realGitleaks = spawnSync("bash", ["-c", "command -v gitleaks"], { encoding: "utf8" }).stdout.trim();
assert.ok(realGitleaks, "Gitleaks must be installed to run these tests (CI installs the pinned release)");

const scratch = mkdtempSync(path.join(tmpdir(), "nextjshx-beads-scan-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

// Serves the fixture. When "$data/move-head-on-history" exists, the first
// history call moves HEAD, as another agent's Beads write would mid-scan.
const FAKE_BD = `#!/usr/bin/env bash
set -euo pipefail
data="\${FAKE_BEADS_DATA:?}"
if [[ "$1" == "version" ]]; then
  echo "${BD_VERSION_LINE}"
  exit 0
fi
if [[ "$1" == "-C" ]]; then
  shift 2
fi
case "$1" in
  context) echo "fake context" ;;
  export) cat "$data/export.jsonl" ;;
  vc) printf '{"branch":"main","commit":"%s","schema_version":1}\\n' "$(cat "$data/head")" ;;
  history)
    echo "$2" >>"$data/history-calls.log"
    if [[ -e "$data/move-head-on-history" ]]; then
      rm "$data/move-head-on-history"
      head="$(cat "$data/head")"
      printf 'bbbb%s' "\${head:4}" >"$data/head"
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

const GITLEAKS_WRAPPER = `#!/usr/bin/env bash
if [[ "\${1:-}" == "stdin" ]]; then
  echo run >>"$FAKE_BEADS_DATA/gitleaks-stdin.log"
fi
exec "$REAL_GITLEAKS" "$@"
`;

let fixtureCount = 0;

function issue(id, description) {
  return { _type: "issue", id, title: `Fake test issue ${id}`, description };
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
  for (const dir of [path.join(repo, "scripts/security"), path.join(repo, ".cache/beads-bin"), path.join(data, "history"), bin]) {
    mkdirSync(dir, { recursive: true });
  }
  const git = spawnSync("git", ["init", "-q"], { cwd: repo, encoding: "utf8" });
  assert.equal(git.status, 0, git.stderr);
  copyFileSync(SCANNER, path.join(repo, "scripts/security/run-beads-gitleaks.sh"));
  copyFileSync(path.join(ROOT, ".gitleaks.toml"), path.join(repo, ".gitleaks.toml"));
  writeFileSync(path.join(repo, ".cache/beads-bin/bd"), FAKE_BD);
  chmodSync(path.join(repo, ".cache/beads-bin/bd"), 0o755);
  writeFileSync(path.join(bin, "gitleaks"), GITLEAKS_WRAPPER);
  chmodSync(path.join(bin, "gitleaks"), 0o755);

  const count = (name) => {
    const log = path.join(data, name);
    return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0;
  };
  const fixture = {
    repo,
    data,
    cacheFile: path.join(repo, ".cache/beads-gitleaks/clean-state-v1"),
    issues: new Map(),
    head: 0,
    // Stages a record with optional older history entries.
    setIssue(id, description, olderDescriptions = []) {
      this.issues.set(id, { entry: issue(id, description), olderDescriptions });
    },
    // Moves Dolt HEAD. Like real bd, every issue's history then lists the new
    // commit, with many identical lines across entries.
    commit() {
      this.head += 1;
      const lines = [...this.issues.values()].map(({ entry }) => JSON.stringify(entry));
      writeFileSync(path.join(data, "export.jsonl"), `${lines.join("\n")}\n`);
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
        this.writeHistory(id, entries);
      }
      writeFileSync(path.join(data, "head"), headOf(this.head));
    },
    writeHistory(id, entries) {
      writeFileSync(path.join(data, "history", `${id}.json`), `${JSON.stringify(entries, null, 2)}\n`);
    },
    run(...args) {
      const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_BEADS_DATA: data, REAL_GITLEAKS: realGitleaks };
      delete env.NEXTJSHX_BD_BIN;
      const result = spawnSync("bash", ["scripts/security/run-beads-gitleaks.sh", ...args], {
        cwd: repo,
        env,
        encoding: "utf8",
        timeout: 60_000,
      });
      return { status: result.status, output: `${result.stdout}${result.stderr}` };
    },
    historyCalls: () => count("history-calls.log"),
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

// A full scan decodes every history (two issues) and runs Gitleaks once.
function assertFullScan(fixture, result, before) {
  assertClean(result);
  assert.equal(fixture.historyCalls(), before.historyCalls + 2, result.output);
  assert.equal(fixture.gitleaksRuns(), before.gitleaksRuns + 1, result.output);
}

function counters(fixture) {
  return { historyCalls: fixture.historyCalls(), gitleaksRuns: fixture.gitleaksRuns() };
}

test("the first run scans everything and records one hash, never content", () => {
  const fixture = createFixture();
  const result = fixture.run();
  assertFullScan(fixture, result, { historyCalls: 0, gitleaksRuns: 0 });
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
  before = counters(fixture);
  result = fixture.run();
  assertClean(result);
  assert.equal(fixture.historyCalls(), before.historyCalls + 3);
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

test("Beads changing during the scan records nothing", () => {
  const fixture = createFixture();
  writeFileSync(path.join(fixture.data, "move-head-on-history"), "");
  const result = fixture.run();
  assertClean(result);
  assert.match(result.output, /Beads changed during the scan/);
  assert.ok(!existsSync(fixture.cacheFile));
  const before = counters(fixture);
  assertFullScan(fixture, fixture.run(), before);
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
