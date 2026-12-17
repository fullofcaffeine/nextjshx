#!/usr/bin/env node
/**
 * Stops the compiler-server lane early and requires that it leaves no
 * fixture file and no Haxe process behind.
 *
 * Why: the lane writes fixture files beside real fixtures, for example
 * tests/page-layouts/next-app/app/negative/css-missing/missing.css for the
 * MissingCss control. A lane runner stops a lane at its time limit with
 * SIGTERM, and a person stops it with Ctrl-C (SIGINT). Once, a SIGTERM during
 * the MissingCss control ended the script before its `finally` blocks ran,
 * and missing.css stayed. That file broke page.layouts and the next run of
 * the lane.
 * What:
 * - The test starts the lane, waits until missing.css exists (the control has
 *   written it and builds with it), and sends SIGTERM. The other groups of
 *   sequences of the lane run at that time too. The lane must exit, no file in
 *   the fixture folders that the lane writes to may differ from before, and no
 *   process may still use the port of any Haxe server that the lane started.
 * - With a missing.css that has the lane's content, as a run stopped by
 *   SIGKILL leaves it, the lane must remove the file before its first build.
 * - With a missing.css that has other content, the lane must stop with a
 *   message that names the file, and leave the file as it is.
 * - Another program can listen on the free port of a server before the
 *   server does (nxhx-s8y.1.139). With a program on the port that answers
 *   the identity check with the id of another server, a sequence must fail
 *   with a message that names the port before its first request, and when
 *   such a program takes the port after the last request, after that one.
 *   These use the real Haxe server through `withServer`.
 * - The lane runs its sequences only when its file is the script, because
 *   this test imports `withServer`. When that guard is false, for example
 *   under a wrapper, the script only loads (nxhx-s8y.1.140). The test runs
 *   the step of the lane's npm script that starts the lane with the guard
 *   false. It must fail with a message that names the guard, and start no
 *   server. Without `--lane`, the same run must pass, as this import does.
 * How: `npm run test:compiler-server` runs this after the lane.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { withServer } from "./compiler-server.mjs";
import { SERVER_ID_VARIABLE } from "./haxe-server-identity.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const LANE = path.join(ROOT, "scripts/testing/compiler-server.mjs");
const PAGE_LAYOUTS_APP = path.join(ROOT, "tests/page-layouts/next-app/app");
const MISSING_CSS = path.join(PAGE_LAYOUTS_APP, "negative/css-missing/missing.css");
/** The content that the lane writes into missing.css; keep it equal to the MissingCss control in compiler-server.mjs. */
const MISSING_CSS_CONTENT = "section {\n  display: block;\n}\n";
/** The folders in which the lane writes fixture files. */
const WATCHED = [
  PAGE_LAYOUTS_APP,
  path.join(ROOT, "tests/cache-boundaries/next-app/app"),
  path.join(ROOT, "tests/environment-boundaries/.tmp/kept-source"),
  path.join(ROOT, "tests/route-hrefs/.tmp/literal-check"),
];
/**
 * The MissingCss control comes first in its group, so the lane reaches it after one build without a server:
 * 2 to 6 s on a loaded 12-core laptop. This leaves room for a much slower machine.
 */
const REACH_TIMEOUT_MS = 300_000;
const EXIT_TIMEOUT_MS = 15_000;

/** Each file under the watched folders with its SHA-256. */
function snapshot() {
  const entries = [];
  const walk = (directory) => {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const child = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        entries.push(`${path.relative(ROOT, child)}/`);
        walk(child);
      } else {
        entries.push(`${path.relative(ROOT, child)} ${crypto.createHash("sha256").update(fs.readFileSync(child)).digest("hex")}`);
      }
    }
  };
  for (const folder of WATCHED) walk(folder);
  return entries.sort();
}

function removeMissingCss() {
  fs.rmSync(MISSING_CSS, { force: true });
  for (const directory of [path.dirname(MISSING_CSS), path.dirname(path.dirname(MISSING_CSS))]) {
    if (fs.existsSync(directory) && fs.readdirSync(directory).length === 0) fs.rmdirSync(directory);
  }
}

function writeMissingCss(content) {
  fs.mkdirSync(path.dirname(MISSING_CSS), { recursive: true });
  fs.writeFileSync(MISSING_CSS, content, "utf8");
}

/** Starts the lane and collects its output; `exited` resolves with its exit code and signal. */
function startLane() {
  const child = spawn(process.execPath, [LANE], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
  const lane = { child, output: "" };
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (chunk) => (lane.output += chunk));
  lane.exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  return lane;
}

/** Resolves when `condition` holds; fails when the lane exits first or the time runs out. */
async function until(lane, condition, what, timeout) {
  let exited = null;
  lane.exited.then((result) => (exited = result));
  const deadline = Date.now() + timeout;
  while (!condition()) {
    if (exited !== null) assert.fail(`the lane exited (${JSON.stringify(exited)}) before ${what}:\n${lane.output}`);
    if (Date.now() > deadline) assert.fail(`the lane did not reach ${what} within ${timeout} ms:\n${lane.output}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function exitOf(lane) {
  let timer;
  const result = await Promise.race([
    lane.exited,
    new Promise((resolve) => (timer = setTimeout(() => resolve(null), EXIT_TIMEOUT_MS))),
  ]);
  clearTimeout(timer);
  if (result === null) {
    lane.child.kill("SIGKILL");
    assert.fail(`the lane did not exit within ${EXIT_TIMEOUT_MS} ms:\n${lane.output}`);
  }
  return result;
}

function canConnect(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.end();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/** Commands of the processes that still name the port, as a Haxe server (`--wait`) or a build through it (`--connect`). */
function processesOfPort(port) {
  const listing = spawnSync("ps", ["-A", "-o", "command="], { encoding: "utf8" });
  assert.equal(listing.status, 0, `ps failed: ${listing.stderr}`);
  return listing.stdout.split("\n").filter((line) => line.includes(`--wait ${port}`) || line.includes(`--connect ${port}`));
}

test("SIGTERM during the MissingCss control leaves no fixture file and no Haxe process", async () => {
  assert.equal(fs.existsSync(MISSING_CSS), false, `${path.relative(ROOT, MISSING_CSS)} must not exist before the test`);
  const before = snapshot();
  const lane = startLane();
  try {
    await until(lane, () => fs.existsSync(MISSING_CSS), "the MissingCss control", REACH_TIMEOUT_MS);
    lane.child.kill("SIGTERM");
    const result = await exitOf(lane);
    assert.equal(result.code, 1, `the lane must exit with status 1 after SIGTERM:\n${lane.output}`);
  } finally {
    if (lane.child.exitCode === null && lane.child.signalCode === null) lane.child.kill("SIGKILL");
  }
  assert.deepEqual(snapshot(), before, "the lane left a fixture file changed");
  // The lane prints each port before the server starts, so this also covers a server that the stop interrupted.
  const ports = [...new Set([...lane.output.matchAll(/haxe --wait (\d+) /g)].map((match) => Number(match[1])))];
  assert(ports.length > 0, `the lane printed no server port:\n${lane.output}`);
  for (const port of ports) {
    assert.equal(await canConnect(port), false, `the Haxe server on port ${port} still accepts connections`);
    assert.deepEqual(processesOfPort(port), [], `processes of port ${port} are still running`);
  }
});

test("a missing.css that a run stopped by SIGKILL left is removed before the first build", async () => {
  writeMissingCss(MISSING_CSS_CONTENT);
  const lane = startLane();
  try {
    await until(lane, () => lane.output.includes("which an earlier run that was stopped left behind"), "the removal", REACH_TIMEOUT_MS);
    assert.equal(fs.existsSync(MISSING_CSS), false, "the lane reported the removal but missing.css still exists");
    lane.child.kill("SIGTERM");
    await exitOf(lane);
  } finally {
    if (lane.child.exitCode === null && lane.child.signalCode === null) lane.child.kill("SIGKILL");
    removeMissingCss();
  }
});

/**
 * Another program on the host that listens on `port` (by default a free one)
 * and answers each Haxe client call with `reply`, after the whole call (the
 * client ends it with a zero byte). `received` holds each call.
 */
async function otherProgram(reply, port = 0) {
  const received = [];
  const program = net.createServer((socket) => {
    socket.on("error", () => {});
    let call = "";
    socket.setEncoding("utf8").on("data", (chunk) => {
      call += chunk;
      if (!call.includes("\0")) return;
      received.push(call);
      socket.end(reply);
    });
  });
  await new Promise((resolve, reject) => {
    program.once("error", reject);
    program.listen(port, "127.0.0.1", resolve);
  });
  return { port: program.address().port, received, close: () => new Promise((resolve) => program.close(resolve)) };
}

const PURPOSE = "the identity test";
const identityFailure = (port, answer) =>
  `The server for ${PURPOSE}: the program that answers on port ${port} is not the haxe --wait ${port} that this script ` +
  `started, so the script uses none of its answers; it answered the identity check with: ${answer}`;

test("a server whose port another program answers with another id fails before the first request", async () => {
  const otherId = `${SERVER_ID_VARIABLE}=${crypto.randomUUID()}`;
  const other = await otherProgram(`${otherId}\n`);
  let requests = 0;
  try {
    const sequence = withServer(ROOT, PURPOSE, async () => (requests += 1), { port: other.port });
    await assert.rejects(sequence, (error) => {
      assert.equal(error.message, identityFailure(other.port, otherId));
      return true;
    });
  } finally {
    await other.close();
  }
  assert.equal(requests, 0, "the sequence sent no request");
  // The other program got only the identity check.
  assert.equal(other.received.length, 1, other.received.join("\n---\n"));
  assert.match(other.received[0], /\n--macro\nHaxeServerId\.print\(\)\n/);
  assert.deepEqual(processesOfPort(other.port), [], `processes of port ${other.port} are still running`);
});

test("a server whose port another program answers after the last request fails after it", async () => {
  const otherId = `${SERVER_ID_VARIABLE}=${crypto.randomUUID()}`;
  let other = null;
  try {
    // The server passes the first check. Then it stops, and another program starts to listen on its port.
    const sequence = withServer(ROOT, PURPOSE, async (server) => {
      await server.stop();
      other = await otherProgram(`${otherId}\n`, server.port);
    });
    await assert.rejects(sequence, (error) => {
      assert.ok(other !== null, error.message);
      assert.equal(error.message, identityFailure(other.port, otherId));
      return true;
    });
  } finally {
    await other?.close();
  }
  assert.equal(other.received.length, 1, other.received.join("\n---\n"));
  assert.deepEqual(processesOfPort(other.port), [], `processes of port ${other.port} are still running`);
});

test("a missing.css with other content stops the lane, which names the file and keeps it", async () => {
  const foreign = "/* not written by the lane */\n";
  writeMissingCss(foreign);
  try {
    const lane = startLane();
    const result = await exitOf(lane);
    assert.equal(result.code, 1, `the lane must stop:\n${lane.output}`);
    assert.match(lane.output, /tests\/page-layouts\/next-app\/app\/negative\/css-missing\/missing\.css must not exist/);
    assert.equal(fs.readFileSync(MISSING_CSS, "utf8"), foreign, "the lane changed a file that it did not write");
  } finally {
    removeMissingCss();
  }
});

/**
 * Runs `command` through a shell, as npm does, with a preload that makes
 * `process.argv[1]` name the preload, as a wrapper script does. So the
 * direct-run guard of the lane is false.
 */
function runWithGuardFalse(command) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-compiler-server-guard-"));
  try {
    const wrapper = path.join(folder, "wrapper.mjs");
    fs.writeFileSync(wrapper, 'import { fileURLToPath } from "node:url";\nprocess.argv[1] = fileURLToPath(import.meta.url);\n');
    const env = {
      ...process.env,
      PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}`,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(wrapper).href}`].filter(Boolean).join(" "),
    };
    const run = spawnSync(command, { cwd: ROOT, env, shell: true, encoding: "utf8", timeout: EXIT_TIMEOUT_MS });
    assert.equal(run.error, undefined, `${command} did not run: ${run.error?.message}`);
    return run;
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

test("under the lane's command, a run whose direct-run guard is false fails and starts no server", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "config/test-lanes.json"), "utf8"));
  const { npmScript } = manifest.lanes.find((lane) => lane.id === "compiler.server");
  const script = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).scripts[npmScript];
  // The step of the npm script that starts the lane, not the one that starts this test.
  const step = script
    .split("&&")
    .map((part) => part.trim())
    .find((part) => /^node scripts\/testing\/compiler-server\.mjs(\s|$)/.test(part));
  assert.ok(step !== undefined, `the npm script ${npmScript} does not start the lane: ${script}`);

  const run = runWithGuardFalse(step);
  const output = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 1, `${step} must fail when its direct-run guard is false:\n${output}`);
  assert.match(run.stderr, /\[compiler-server\] ERROR: 0 of \d+ sequences passed, and no failure was reported\./);
  assert.match(run.stderr, /When none ran, the direct-run guard at the end of the script was false: process\.argv\[1\] is .*wrapper\.mjs\./);
  // No step or server started: each prints a line on stdout.
  assert.equal(run.stdout, "", `the lane started a step or a server:\n${output}`);

  // Control: the same run without --lane only loads the script, as the import of this test does, and passes.
  const control = runWithGuardFalse(`node ${path.relative(ROOT, LANE)}`);
  assert.equal(control.status, 0, `the run without --lane must pass:\n${control.stdout}${control.stderr}`);
  assert.equal(`${control.stdout}${control.stderr}`, "");
});
