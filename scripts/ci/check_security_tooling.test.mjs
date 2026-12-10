import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOW = fs.readFileSync(path.resolve(HERE, "../../.github/workflows/governance.yml"), "utf8");

// Runs validate_workflows() with `workflow` in place of governance.yml and
// returns the checker's failure message, or "OK".
const CHECK_WORKFLOW = `
import sys
sys.path.insert(0, sys.argv[1])
import check_security_tooling as checker
workflow = sys.stdin.read()
read_text = checker.read_text
checker.read_text = lambda path: workflow if path == checker.WORKFLOW else read_text(path)
try:
    checker.validate_workflows()
except checker.SecurityToolingFailure as error:
    print(error)
else:
    print("OK")
`;

function checkWorkflow(workflow) {
  const result = spawnSync("python3", ["-I", "-B", "-c", CHECK_WORKFLOW, HERE], {
    encoding: "utf8",
    input: workflow,
  });
  assert.equal(result.status, 0, `python3 did not run the checker: ${result.error?.message ?? result.stderr}`);
  return result.stdout.trim();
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
