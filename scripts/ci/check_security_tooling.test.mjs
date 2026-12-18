import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOW = fs.readFileSync(path.resolve(HERE, "../../.github/workflows/governance.yml"), "utf8");

// Runs one checker function with `content` in place of one repository file
// (governance.yml by default) and returns the checker's failure message, or
// "OK". A last argument "untracked" also leaves that file out of the tracked
// paths. The content goes to Python in a temporary file, not on stdin: on
// macOS, about one run in ten, the Python child never saw the end of the input
// that spawnSync wrote to its stdin and waited forever (nxhx-s8y.1.126).
const CHECK_FILE = `
import pathlib
import sys
sys.path.insert(0, sys.argv[1])
import check_security_tooling as checker
content = pathlib.Path(sys.argv[3]).read_text(encoding="utf-8")
target = checker.ROOT / sys.argv[4] if len(sys.argv) > 4 else checker.WORKFLOW
read_text = checker.read_text
checker.read_text = lambda path: content if path == target else read_text(path)
if sys.argv[5:] == ["untracked"]:
    tracked_paths = checker.tracked_paths()
    checker.tracked_paths = lambda: [p for p in tracked_paths if checker.ROOT / p != target]
try:
    getattr(checker, sys.argv[2])()
except checker.SecurityToolingFailure as error:
    print(error)
else:
    print("OK")
`;

const CONTENT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-security-tooling-test-"));
after(() => fs.rmSync(CONTENT_DIR, { recursive: true, force: true }));
let contentFiles = 0;

function checkFile(content, check, ...target) {
  const contentFile = path.join(CONTENT_DIR, `content-${contentFiles++}`);
  fs.writeFileSync(contentFile, content);
  // A check takes well under a second; the timeout turns any future hang into
  // a failure that names the cause instead of a silent lane timeout.
  const result = spawnSync("python3", ["-I", "-B", "-c", CHECK_FILE, HERE, check, contentFile, ...target], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
    killSignal: "SIGKILL",
  });
  assert.equal(result.status, 0, `python3 did not run the checker: ${result.error?.message ?? result.stderr}`);
  return result.stdout.trim();
}

function checkWorkflow(workflow, check = "validate_workflows") {
  return checkFile(workflow, check);
}

function replaceOnce(source, from, to) {
  assert.equal(source.split(from).length, 2, `the file must hold ${JSON.stringify(from)} once`);
  return source.replace(from, to);
}

// Replaces the first `from` inside the job `job` of the real workflow.
function inJob(job, from, to) {
  const start = WORKFLOW.indexOf(`\n  ${job}:\n`);
  assert.notEqual(start, -1, `governance.yml has no job ${job}`);
  const at = WORKFLOW.indexOf(from, start);
  const next = WORKFLOW.slice(start + 1).search(/\n {2}[A-Za-z0-9_-]+:\n/);
  assert(at !== -1 && (next === -1 || at < start + 1 + next), `job ${job} has no ${JSON.stringify(from)}`);
  return WORKFLOW.slice(0, at) + to + WORKFLOW.slice(at + from.length);
}

test("the real governance workflow passes the workflow policy", () => {
  assert.equal(checkWorkflow(WORKFLOW), "OK");
});

// nxhx-s8y.1.18: these rules were substring matches, so a commented-out line
// still passed. Each required line must now be a whole line at its YAML
// indentation, like the hook command rule.
test("a commented-out, extended, or moved required job line fails", () => {
  const cases = [
    [
      inJob("baseline-test-harness", "          fetch-depth: 0\n", "          # fetch-depth: 0\n"),
      "governance job baseline-test-harness lost required line: fetch-depth: 0",
    ],
    [
      inJob("secret-scan", "          fetch-depth: 0\n", "          #fetch-depth: 0\n"),
      "governance job secret-scan lost required line: fetch-depth: 0",
    ],
    [
      inJob("baseline-test-harness", "        run: npm run test:harness\n", "        run: npm run test:harness || true\n"),
      "governance job baseline-test-harness lost required line: run: npm run test:harness",
    ],
    [
      inJob(
        "secret-scan",
        "        run: bash scripts/security/run-gitleaks.sh\n",
        "        # run: bash scripts/security/run-gitleaks.sh\n        run: true\n",
      ),
      "governance job secret-scan lost required line: run: bash scripts/security/run-gitleaks.sh",
    ],
    [
      inJob("baseline-test-harness", "          fetch-depth: 0\n", "        fetch-depth: 0\n"),
      "governance job baseline-test-harness lost required line: fetch-depth: 0",
    ],
  ];
  for (const [workflow, message] of cases) {
    assert.equal(checkWorkflow(workflow), message);
  }
});

// nxhx-s8y.1.106: an npm ci failure in the nightly release watch turned the
// run red. The job continues on error as a whole; its step-level
// continue-on-error does not cover the install step.
test("the nightly release watch must continue on error as a whole job", () => {
  const stepOnly = inJob("stable-release-watch", "    continue-on-error: true\n", "");
  assert.match(stepOnly, /\n {8}continue-on-error: true\n {8}run: npm run drift:releases\n/);
  assert.equal(
    checkWorkflow(stepOnly),
    "governance job stable-release-watch lost required line: continue-on-error: true",
  );
});

// nxhx-s8y.1.143: a moderate advisory blocks a release, but CI audits only
// production dependencies at high severity. The nightly run makes the release
// audit too, so such an advisory shows within a day.
test("the nightly full audit keeps its condition and its command", () => {
  const command = "        run: npm run security:audit:full\n";
  const cases = [
    [
      inJob("full-dependency-audit", command, "        run: npm run security:audit\n"),
      "governance job full-dependency-audit lost required line: run: npm run security:audit:full",
    ],
    [
      inJob("full-dependency-audit", command, "        run: npm run security:audit:full || true\n"),
      "governance job full-dependency-audit lost required line: run: npm run security:audit:full",
    ],
    [
      inJob(
        "full-dependency-audit",
        "    if: github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'\n",
        "    if: github.event_name == 'workflow_dispatch'\n",
      ),
      "governance job full-dependency-audit lost required line: " +
        "if: github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'",
    ],
    // The release watch beside it continues on error. The same line here
    // would hide every finding.
    [
      inJob("full-dependency-audit", "    runs-on: ubuntu-latest\n", "    runs-on: ubuntu-latest\n    continue-on-error: true\n"),
      "governance job full-dependency-audit must fail on a finding; remove: continue-on-error: true",
    ],
    [
      inJob("full-dependency-audit", command, `        continue-on-error: true\n${command}`),
      "governance job full-dependency-audit must fail on a finding; remove: continue-on-error: true",
    ],
    [
      inJob("full-dependency-audit", command, `        if: false\n${command}`),
      "governance job full-dependency-audit must fail on a finding; remove: if: false",
    ],
  ];
  for (const [workflow, message] of cases) {
    assert.equal(checkWorkflow(workflow), message);
  }
});

test("the workflow keeps its nightly schedule, which starts every nightly job", () => {
  const schedule = '  schedule:\n    - cron: "23 4 * * *"\n';
  const message =
    "governance workflow lost its nightly schedule: write it as `schedule:` " +
    'and then `- cron: "..."`, in double quotes and with no comment';
  assert.equal(checkWorkflow(replaceOnce(WORKFLOW, schedule, "")), message);
  assert.equal(
    checkWorkflow(replaceOnce(WORKFLOW, schedule, '  # schedule:\n  #  - cron: "23 4 * * *"\n')),
    message,
  );
  assert.equal(checkWorkflow(replaceOnce(WORKFLOW, schedule, "  schedule:\n    - cron: '23 4 * * *'\n")), message);
  assert.equal(checkWorkflow(replaceOnce(WORKFLOW, schedule, '  schedule:\n    - cron: "5 3 * * *"\n')), "OK");
});

// nxhx-s8y.1.128: the nightly beads-reader job builds Beads with the exact Go
// of the pinned go.mod, refuses another Go, and caches no Go output.
test("the nightly Beads reader job keeps its exact Go, no Go cache, and its command", () => {
  const cases = [
    [
      inJob("beads-reader", '          go-version: "1.26.5"\n', '          go-version: "1.26"\n'),
      'governance job beads-reader lost required line: go-version: "1.26.5"',
    ],
    [
      inJob("beads-reader", "          cache: false\n", ""),
      "governance job beads-reader lost required line: cache: false",
    ],
    [
      inJob("beads-reader", "      GOTOOLCHAIN: local\n", "      GOTOOLCHAIN: auto\n"),
      "governance job beads-reader lost required line: GOTOOLCHAIN: local",
    ],
    [
      inJob(
        "beads-reader",
        "        run: npm run test:beads-reader:fresh-build\n",
        "        run: npm run test:beads-reader:fresh-build || true\n",
      ),
      "governance job beads-reader lost required line: run: npm run test:beads-reader:fresh-build",
    ],
  ];
  for (const [workflow, message] of cases) {
    assert.equal(checkWorkflow(workflow), message);
  }
  const drifted = inJob(
    "beads-reader",
    "actions/setup-go@d8cbb8045d7f43706b9177cceb36c1f91a6644d5",
    `actions/setup-go@${"0".repeat(40)}`,
  );
  assert.match(checkWorkflow(drifted), /^governance\.yml:\d+ actions\/setup-go drifted from its reviewed commit$/);
});

// Review of 594a614 (nxhx-s8y.1.58, nxhx-s8y.1.59): only the top-level
// concurrency block may exist. A job's own block with cancel-in-progress: true
// could cancel a started run of main.
test("a job-level concurrency block fails", () => {
  const block = "    concurrency:\n      group: harness-${{ github.ref }}\n      cancel-in-progress: true\n";
  const withJobBlock = inJob("baseline-test-harness", "    runs-on: ubuntu-latest\n", `    runs-on: ubuntu-latest\n${block}`);
  assert.match(checkWorkflow(withJobBlock), /^governance\.yml:\d+ sets a job-level concurrency block/);
  const flow = inJob("baseline-test-harness", "    runs-on: ubuntu-latest\n", "    runs-on: ubuntu-latest\n    concurrency: { group: x, cancel-in-progress: true }\n");
  assert.match(checkWorkflow(flow), /^governance\.yml:\d+ sets a job-level concurrency block/);
});

// Review of 792514c (nxhx-s8y.1.59): the rule passed each of these lines,
// because it looked for "lix download" or "haxelib install" with one space
// and only checked how the line started. Now a workflow line that names lix
// or haxelib must be exactly one of the retried commands, on its own line.
const LIX_LINE = "          bash scripts/ci/retry.sh npx --no-install lix download\n";
const FORMATTER_LINE = "        run: bash scripts/ci/retry.sh npx --no-install haxelib install formatter 1.18.0 --quiet\n";

test("the real governance workflow runs every Haxe download through the retry script", () => {
  assert.equal(checkWorkflow(WORKFLOW, "validate_download_retries"), "OK");
});

test("a download line with options, quotes, a continuation, or a second command fails", () => {
  const lixFirst = (to) => inJob("haxe-format", LIX_LINE, to);
  const cases = {
    "lix --silent download": lixFirst("          bash scripts/ci/retry.sh npx --no-install lix --silent download\n"),
    "haxelib --quiet install": replaceOnce(
      WORKFLOW,
      FORMATTER_LINE,
      "        run: bash scripts/ci/retry.sh npx --no-install haxelib --quiet install formatter 1.18.0\n",
    ),
    "backslash continuation": lixFirst("          bash scripts/ci/retry.sh npx --no-install lix \\\n          download\n"),
    "quoted lix": lixFirst('          bash scripts/ci/retry.sh npx --no-install "lix" download\n'),
    "|| true": lixFirst("          bash scripts/ci/retry.sh npx --no-install lix download || true\n"),
    "; npx lix download": lixFirst("          bash scripts/ci/retry.sh npx --no-install lix download; npx lix download\n"),
    "no retry": lixFirst("          npx --no-install lix download\n"),
  };
  for (const [label, workflow] of Object.entries(cases)) {
    assert.match(
      checkWorkflow(workflow, "validate_download_retries"),
      /^governance\.yml:\d+ names lix or haxelib but is not exactly a retried download command: /,
      label,
    );
  }
});

test("a retried download that YAML joins with the next line fails", () => {
  const cases = {
    // A folded block joins its lines with spaces, so the next line extends the command.
    "folded block": inJob(
      "haxe-format",
      "        run: |\n          npm ci --ignore-scripts\n" + LIX_LINE,
      "        run: >\n          npm ci --ignore-scripts\n" + LIX_LINE,
    ),
    // So does a deeper line under a one-line run.
    "plain continuation": replaceOnce(WORKFLOW, FORMATTER_LINE, `${FORMATTER_LINE}          || true\n`),
  };
  for (const [label, workflow] of Object.entries(cases)) {
    assert.match(
      checkWorkflow(workflow, "validate_download_retries"),
      /^governance\.yml:\d+ must keep the retried download on its own line, in a one-line run: or a run: \| block/,
      label,
    );
  }
});

// Review of e57b1f7 (nxhx-s8y.1.24): the rule that refuses a bd call outside
// bd_read in the Beads scan looked for bd after a short list of separators and
// keywords, and it skipped every line that started with echo. So each of these
// lines passed. The rule is a lint: the tests' failing bd on PATH and the fixed
// set of lines that may name the bd binary remain the real guard.
const BEADS_SCAN_PATH = "scripts/security/run-beads-gitleaks.sh";
const BEADS_SCAN = fs.readFileSync(path.resolve(HERE, "../..", BEADS_SCAN_PATH), "utf8");
const ANCHOR = 'bd_hash="$(sha256_of "$BD_BIN")"\n';
const INSERTED_LINE = BEADS_SCAN.slice(0, BEADS_SCAN.indexOf(ANCHOR)).split("\n").length + 1;

function checkBeadsScanWith(line) {
  return checkFile(replaceOnce(BEADS_SCAN, ANCHOR, `${ANCHOR}${line}\n`), "validate_secret_scan_wiring", BEADS_SCAN_PATH);
}

test("the real Beads scan passes the bd call rule", () => {
  assert.equal(checkFile(BEADS_SCAN, "validate_secret_scan_wiring", BEADS_SCAN_PATH), "OK");
});

test("a bd call after if, while, an assignment, a wrapper, or echo fails", () => {
  for (const line of [
    "if bd list; then :; fi",
    "if false; then :; elif bd list; then :; fi",
    "while bd list; do :; done",
    "until bd list; do :; done",
    "X=1 bd list",
    "timeout 5 bd list",
    "nice -n 5 bd list",
    '"$(command -v bd)" list',
    "echo start; bd list",
    "echo start && bd list",
    'echo "$(timeout 5 bd list)"',
    '"bd" list',
    "'bd' list",
    "/usr/local/bin/bd list",
    'x="$(bd list | jq \'(.a)\')"',
    "diff <(bd list) /dev/null",
  ]) {
    assert.equal(
      checkBeadsScanWith(line),
      `decoded Beads history scan calls bd outside bd_read on line ${INSERTED_LINE}; use bd_read`,
      line,
    );
  }
});

test("bd in quoted prose or a comment is not a call", () => {
  for (const line of [
    'echo "[beads-gitleaks] note: if bd export fails; bd stops"',
    "printf '%s\\n' 'run bd list; then bd show'",
    "# bd list",
    ": # bd list",
    'echo "see cmd/bd/export.go and $(printf \'%s\' "bd_read")"',
  ]) {
    assert.equal(checkBeadsScanWith(line), "OK", line);
  }
});

// nxhx-s8y.1.125: the pushed Dolt history keeps a published value, so the
// message after a post-push finding and SECURITY.md name rotation as the
// remedy. The old message told the user to remove the secret from Beads.
const PUSH_SAFE_PATH = "scripts/beads/push-safe.sh";
const PUSH_SAFE = fs.readFileSync(path.resolve(HERE, "../..", PUSH_SAFE_PATH), "utf8");
const SECURITY_PATH = "SECURITY.md";
const SECURITY = fs.readFileSync(path.resolve(HERE, "../..", SECURITY_PATH), "utf8");
const REMEDY =
  "Rotation is the remedy: removing a secret from Beads does not unpublish it, because the published Dolt history keeps it.";
// SECURITY.md wraps the sentence across lines.
const WRAPPED_REMEDY = new RegExp(REMEDY.replace(/[.]/g, "\\.").replace(/ /g, "\\s+"));

test("the Beads push message and SECURITY.md name rotation as the remedy for a published secret", () => {
  assert.equal(checkFile(PUSH_SAFE, "validate_secret_scan_wiring", PUSH_SAFE_PATH), "OK");
  assert.equal(checkFile(SECURITY, "validate_secret_scan_wiring", SECURITY_PATH), "OK");
  const oldMessage = replaceOnce(
    PUSH_SAFE,
    `Rotate any secret that the scan found. ${REMEDY} See \\"What the Beads scan covers\\" in SECURITY.md.`,
    "Rotate any secret that the scan found, then remove it from Beads.",
  );
  assert.equal(
    checkFile(oldMessage, "validate_secret_scan_wiring", PUSH_SAFE_PATH),
    `Beads publication lost required preflight: ${REMEDY}`,
  );
  assert.equal(SECURITY.split(WRAPPED_REMEDY).length, 3, "SECURITY.md says the remedy twice");
  const oneRemedy = SECURITY.replace(WRAPPED_REMEDY, "");
  assert.equal(
    checkFile(oneRemedy, "validate_secret_scan_wiring", SECURITY_PATH),
    "SECURITY.md must name rotation as the remedy for a published Beads secret after the post-push scan and after the limits of the scan",
  );
});

// The committed Caf files must parse, and .claude/CLAUDE.md must stay tracked
// and hand-written, so that Caf never writes generated guidance that
// contradicts AGENTS.md (nxhx-kvg, nxhx-bk4).
test("the Caf workspace files parse and the Claude Code guidance stays tracked and hand-written", () => {
  const check = "validate_caf_workspace_files";
  assert.equal(checkFile("{}", check, "caf/workspace.cml.json"), "OK");
  for (const file of ["caf/workspace.cml.json", "caf/template-base.json"]) {
    const name = path.basename(file);
    assert.match(checkFile("{", check, file), new RegExp(`^invalid JSON in ${name.replace(/[.]/g, "\\.")}: `));
    assert.equal(checkFile("[]", check, file), `${name} must contain a JSON object`);
  }

  const guidance = ".claude/CLAUDE.md";
  const header = "<!-- GENERATED Claude Code project guidance for workspace caf:workspace:nextjshx:root. -->";
  const handWritten = "# Claude Code guidance for NextJsHx\n";
  assert.equal(checkFile(handWritten, check, guidance), "OK");
  assert.equal(
    checkFile(handWritten, check, guidance, "untracked"),
    `${guidance} must be tracked, so that Caf does not generate guidance that contradicts AGENTS.md`,
  );
  for (const generated of [`${header}\n`, `\n  ${header}\n`]) {
    assert.equal(
      checkFile(generated, check, guidance),
      `${guidance} must be hand-written: it starts with the header of Caf-generated guidance`,
    );
  }
  // Only the start of the file counts, as in Caf's own check.
  assert.equal(checkFile(`${handWritten}\n${header}\n`, check, guidance), "OK");
});
