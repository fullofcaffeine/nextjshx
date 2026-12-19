// Tests for retry.sh, which CI puts in front of `lix download` and the Haxe
// formatter install.
//
// Each test runs the real script against a fake download command that fails a
// set number of times. A fake `sleep` first on PATH records each wait and
// returns at once, so the tests check the real 10 s and 30 s policy without
// waiting for it. A fake `timeout` does the same for the limit of one attempt,
// so the tests also run on a system without `timeout`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const RETRY = path.join(ROOT, "scripts/ci/retry.sh");

const temporaryRoots = [];
after(() => {
  for (const directory of temporaryRoots) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function writeExecutable(file, source) {
  writeFileSync(file, source);
  chmodSync(file, 0o755);
}

/** The absolute path of a program, or null when it is not on PATH. */
function findProgram(name) {
  const found = spawnSync("bash", ["-c", 'command -v "$1"', "bash", name], { encoding: "utf8" });
  return found.status === 0 ? found.stdout.trim() : null;
}

// Runs retry.sh around a fake download that fails `failures` times with exit
// status `status`, then succeeds. The fake `timeout` stops the first `hangs`
// attempts as the real one does, without the wait: it exits with 124. With
// `hasTimeout: false` there is no `timeout` on PATH. Returns the result, the
// number of attempts that ran, the waits that the fake `sleep` saw, and the
// arguments of each `timeout` call.
function runRetry({ failures, hangs = 0, hasTimeout = true, status = 244, githubActions = "", args = [] }) {
  const root = mkdtempSync(path.join(tmpdir(), "nextjshx-retry-"));
  temporaryRoots.push(root);
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  const sleeps = path.join(root, "sleeps");
  const attempts = path.join(root, "attempts");
  writeExecutable(path.join(bin, "sleep"), `#!/usr/bin/env bash\necho "$1" >> "${sleeps}"\n`);
  const limits = path.join(root, "limits");
  if (hasTimeout) {
    writeExecutable(
      path.join(bin, "timeout"),
      [
        "#!/usr/bin/env bash",
        `echo "$1 $2 $3" >> "${limits}"`,
        `if (( $(wc -l < "${limits}") <= ${hangs} )); then exit 124; fi`,
        'exec "${@:4}"',
        "",
      ].join("\n"),
    );
  } else {
    for (const program of ["bash", "wc", "tr"]) {
      symlinkSync(findProgram(program), path.join(bin, program));
    }
  }
  const download = path.join(root, "fake-download");
  writeExecutable(
    download,
    [
      "#!/usr/bin/env bash",
      `echo attempt >> "${attempts}"`,
      `count="$(wc -l < "${attempts}" | tr -d ' ')"`,
      `if (( count <= ${failures} )); then`,
      '  echo "fake download error on attempt $count: socket hang up" >&2',
      `  exit ${status}`,
      "fi",
      'printf "downloaded with arguments:"',
      'printf " [%s]" "$@"',
      'printf "\\n"',
      "",
    ].join("\n"),
  );
  const result = spawnSync("bash", [RETRY, download, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: hasTimeout ? `${bin}${path.delimiter}${process.env.PATH}` : bin,
      GITHUB_ACTIONS: githubActions,
    },
    timeout: 30_000,
  });
  const lines = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);
  return { result, attempts: lines(attempts).length, waits: lines(sleeps), limits: lines(limits) };
}

test("a command that succeeds at once runs once and never waits", () => {
  const { result, attempts, waits } = runRetry({ failures: 0 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(attempts, 1);
  assert.deepEqual(waits, []);
  assert.equal(result.stderr, "");
});

test("a command that fails twice and then succeeds passes after the 10 s and 30 s waits", () => {
  const { result, attempts, waits, limits } = runRetry({ failures: 2, args: ["two words", "--quiet"] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(attempts, 3);
  assert.deepEqual(waits, ["10", "30"]);
  assert.deepEqual(limits, ["-k 10 150", "-k 10 150", "-k 10 150"]);
  // The arguments reach the command unchanged, also one with a space.
  assert.match(result.stdout, /downloaded with arguments: \[two words\] \[--quiet\]/);
  assert.match(result.stderr, /fake download error on attempt 1: socket hang up/);
  assert.match(result.stderr, /\[retry\] attempt 1 of 3 failed with exit status 244; trying again in 10s/);
  assert.match(result.stderr, /\[retry\] attempt 2 of 3 failed with exit status 244; trying again in 30s/);
});

test("a command that always fails exits with its own status after three attempts and keeps its error in the log", () => {
  const { result, attempts, waits } = runRetry({ failures: 99, status: 244 });
  assert.equal(result.status, 244);
  assert.equal(attempts, 3);
  assert.deepEqual(waits, ["10", "30"]);
  assert.match(result.stderr, /fake download error on attempt 3: socket hang up/);
  assert.match(result.stderr, /\[retry\] ERROR: attempt 3 of 3 failed with exit status 244; giving up/);
  assert.equal(result.stdout, "");
});

test("an attempt that hangs is stopped, and the next attempt follows", () => {
  const { result, attempts, waits } = runRetry({ failures: 0, hangs: 1, githubActions: "true" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(attempts, 1);
  assert.deepEqual(waits, ["10"]);
  assert.match(result.stderr, /\[retry\] attempt 1 of 3 was stopped after 150s; trying again in 10s/);
  assert.match(result.stdout, /^::warning title=Download retried::attempt 1 of 3 was stopped after 150s/m);
});

test("a command that always hangs fails after three attempts", () => {
  const { result, waits, limits } = runRetry({ failures: 0, hangs: 99 });
  assert.equal(result.status, 124);
  assert.equal(limits.length, 3);
  assert.deepEqual(waits, ["10", "30"]);
  assert.match(result.stderr, /\[retry\] ERROR: attempt 3 of 3 was stopped after 150s; giving up/);
});

test("without `timeout` on PATH the command still runs and is tried again", () => {
  const { result, attempts, waits } = runRetry({ failures: 1, hasTimeout: false });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(attempts, 2);
  assert.deepEqual(waits, ["10"]);
});

const realTimeout = findProgram("timeout");
test(
  "the real `timeout` also stops the processes that a hung download started",
  { skip: realTimeout === null && "no `timeout` on this system; CI runs this test on Linux" },
  () => {
    const root = mkdtempSync(path.join(tmpdir(), "nextjshx-retry-"));
    temporaryRoots.push(root);
    const bin = path.join(root, "bin");
    mkdirSync(bin);
    writeExecutable(path.join(bin, "sleep"), "#!/usr/bin/env bash\n");
    // The same program and options, but a limit of 1 second.
    writeExecutable(path.join(bin, "timeout"), `#!/usr/bin/env bash\nexec "${realTimeout}" "$1" "$2" 1 "\${@:4}"\n`);
    const child = path.join(root, "child");
    const download = path.join(root, "fake-download");
    writeExecutable(
      download,
      [
        "#!/usr/bin/env bash",
        `if [[ -f "${child}" ]]; then echo "second attempt"; exit 0; fi`,
        `"${findProgram("sleep")}" 60 &`,
        `echo $! > "${child}"`,
        "wait",
        "",
      ].join("\n"),
    );
    const result = spawnSync("bash", [RETRY, download], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, GITHUB_ACTIONS: "" },
      timeout: 30_000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /second attempt/);
    const pid = Number(readFileSync(child, "utf8"));
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, `process ${pid} still runs`);
  },
);

test("on GitHub Actions each retry writes a warning for the run summary", () => {
  const { result } = runRetry({ failures: 2, githubActions: "true" });
  assert.equal(result.status, 0, result.stderr);
  const warnings = result.stdout.split("\n").filter((line) => line.startsWith("::warning title=Download retried::"));
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /attempt 1 of 3 failed with exit status 244; trying again in 10s/);
});

// The messages show the command's arguments. GitHub reads each output line
// that starts with "::" as a workflow command, so an argument with a newline
// could add one (nxhx-s8y.1.59). The script escapes %, CR, and LF as GitHub's
// workflow-command rules say, in the warning and in its own log lines.
test("an argument with a newline cannot start a workflow command", () => {
  const injected = "x\n::error title=Injected::from an argument\r\n::add-mask::secret";
  const { result } = runRetry({ failures: 99, githubActions: "true", args: [injected, "100%"] });
  assert.equal(result.status, 244);
  const lines = `${result.stdout}${result.stderr}`.split("\n");
  const commands = lines.filter((line) => line.startsWith("::"));
  assert.equal(commands.length, 2, commands.join("\n"));
  for (const warning of commands) {
    assert.match(warning, /^::warning title=Download retried::attempt [12] of 3 failed/);
    assert(
      warning.endsWith(" x%0A::error title=Injected::from an argument%0D%0A::add-mask::secret 100%25"),
      warning,
    );
  }
  const giveUp = lines.find((line) => line.startsWith("[retry] ERROR:"));
  assert(giveUp.endsWith("%0A::add-mask::secret 100%25"), giveUp);
});

test("no command is a usage error, not a pass", () => {
  const result = spawnSync("bash", [RETRY], { encoding: "utf8", timeout: 30_000 });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage: scripts\/ci\/retry\.sh COMMAND/);
});
