// Tests for process-tree.mjs (nxhx-s8y.1.130). A small Node "server" stands
// in for `nextjshx dev`, and its child stands in for the Haxe compiler server
// that dev starts. Each test checks the process table afterwards, so a test
// that passes left no process running.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { describeCommand, processDescendants, stopProcessTree } from "./process-tree.mjs";

const PROCESS_TREE_URL = new URL("./process-tree.mjs", import.meta.url).href;
const posixOnly = { skip: process.platform === "win32", timeout: 60_000 };

/**
 * The source of a server that starts one child, `node -e <idle> <tag>`, and
 * writes the child's pid to `pidFile`. `onTerm` is what it does on SIGTERM.
 */
function serverSource(pidFile, tag, onTerm) {
  return `const { spawn } = require("node:child_process");
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", ${JSON.stringify(tag)}], { stdio: "ignore" });
    process.on("SIGTERM", () => { ${onTerm} });
    setInterval(() => {}, 1000);
    require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`;
}

const IGNORE = "";
const EXIT_ALONE = "process.exit(0);";
const STOP_CHILD = "child.kill('SIGTERM'); child.once('exit', () => process.exit(0));";

function runs(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

/** Waits until no process has `pid`: a killed process is gone once init has reaped it. */
async function assertGone(pid, label) {
  const deadline = Date.now() + 5_000;
  while (runs(pid)) {
    if (Date.now() > deadline) {
      process.kill(pid, "SIGKILL");
      assert.fail(`${label} still runs`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function readPid(pidFile) {
  const deadline = Date.now() + 30_000;
  while (!fs.existsSync(pidFile) || fs.readFileSync(pidFile, "utf8") === "") {
    assert(Date.now() < deadline, "the server did not start its child");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return Number(fs.readFileSync(pidFile, "utf8"));
}

/** Starts a server from `serverSource` and waits until its child runs. */
async function startServer(folder, tag, onTerm) {
  const pidFile = path.join(folder, `${tag}.pid`);
  const server = spawn(process.execPath, ["-e", serverSource(pidFile, tag, onTerm)], { stdio: "ignore" });
  const exited = new Promise((resolve) => server.once("exit", resolve));
  return { server, exited, childPid: await readPid(pidFile) };
}

async function withFolder(body) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-process-tree-"));
  try {
    return await body(folder);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

test("a server that does not stop within the grace time gets SIGKILL, and so does each process that it started", posixOnly, async () => {
  await withFolder(async (folder) => {
    const { server, exited, childPid } = await startServer(folder, "demo-slow-stop", IGNORE);
    const lines = [];
    const result = await stopProcessTree(server, exited, { graceMs: 300, label: "demo", log: (line) => lines.push(line) });
    assert.equal(result.graceful, false);
    assert.equal(server.signalCode, "SIGKILL");
    await assertGone(childPid, "the child of a server that got SIGKILL");
    assert.deepEqual(lines, ["demo did not stop within 0.3 s; sent SIGKILL to it and the processes that it started"]);
  });
});

test("a server that exits but leaves its child behind has the child stopped and named", posixOnly, async () => {
  await withFolder(async (folder) => {
    const { server, exited, childPid } = await startServer(folder, "demo-left-child", EXIT_ALONE);
    const lines = [];
    const result = await stopProcessTree(server, exited, { graceMs: 10_000, label: "demo", log: (line) => lines.push(line) });
    assert.deepEqual(result, { graceful: true, leftovers: ["node -e setInterval(() => {}, 1000) demo-left-child"] });
    await assertGone(childPid, "the child that the server left");
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^demo exited but left 1 process\(es\); sent SIGKILL: node -e /);
  });
});

test("a server that stops its own child in order leaves nothing to stop", posixOnly, async () => {
  await withFolder(async (folder) => {
    const { server, exited, childPid } = await startServer(folder, "demo-orderly", STOP_CHILD);
    const lines = [];
    const result = await stopProcessTree(server, exited, { graceMs: 10_000, log: (line) => lines.push(line) });
    assert.deepEqual(result, { graceful: true, leftovers: [] });
    assert.equal(server.exitCode, 0);
    await assertGone(childPid, "the child that the server stopped");
    assert.deepEqual(lines, []);
  });
});

test("a signal to the script alone stops its registered server and the server's child, and the handlers go with the server", posixOnly, async () => {
  await withFolder(async (folder) => {
    const pidFile = path.join(folder, "demo-script-server.pid");
    // The script registers a server that ignores SIGTERM and prints the pids.
    // Then a second server that exits at once shows that the handlers stay
    // while a registered server runs.
    const script = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { spawn } from "node:child_process";
         import { stopTreeOnExit } from ${JSON.stringify(PROCESS_TREE_URL)};
         const server = spawn(process.execPath, ["-e", ${JSON.stringify(serverSource(pidFile, "demo-script-server", IGNORE))}], { stdio: "ignore" });
         stopTreeOnExit(server);
         const brief = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
         stopTreeOnExit(brief);
         await new Promise((resolve) => brief.once("exit", resolve));
         console.log(JSON.stringify({ server: server.pid, handlers: process.listenerCount("SIGTERM") }));
         setInterval(() => {}, 1000);`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const exited = new Promise((resolve) => script.once("exit", (code, signal) => resolve({ code, signal })));
    let output = "";
    script.stdout.on("data", (chunk) => (output += chunk));
    const childPid = await readPid(pidFile);
    while (!output.includes("\n")) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const { server: serverPid, handlers } = JSON.parse(output);
    assert.equal(handlers, 1, "the handlers went away while a registered server still ran");
    script.kill("SIGTERM");
    assert.deepEqual(await exited, { code: 143, signal: null });
    await assertGone(serverPid, "the registered server");
    await assertGone(childPid, "the child of the registered server");
  });
});

test("the handlers are removed when the last registered server exits, so a signal ends the script as before", posixOnly, async () => {
  const script = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { spawn } from "node:child_process";
       import { stopTreeOnExit } from ${JSON.stringify(PROCESS_TREE_URL)};
       const count = () => ["SIGINT", "SIGTERM", "SIGHUP", "exit"].map((name) => process.listenerCount(name));
       const before = count();
       const server = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
       stopTreeOnExit(server);
       const during = count();
       await new Promise((resolve) => server.once("exit", resolve));
       console.log(JSON.stringify({ before, during, after: count() }));`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  let output = "";
  script.stdout.on("data", (chunk) => (output += chunk));
  const code = await new Promise((resolve) => script.once("exit", resolve));
  assert.equal(code, 0);
  const { before, during, after } = JSON.parse(output);
  assert.deepEqual(during, before.map((value) => value + 1));
  assert.deepEqual(after, before);
});

test("descendants are found through each parent", () => {
  const table = [
    { pid: 10, ppid: 1, pgid: 10, args: "node cli.js dev" },
    { pid: 11, ppid: 10, pgid: 10, args: "haxe --server-listen 127.0.0.1:1" },
    { pid: 12, ppid: 10, pgid: 10, args: "node next dev" },
    { pid: 13, ppid: 12, pgid: 10, args: "next-server" },
    { pid: 20, ppid: 1, pgid: 20, args: "other" },
  ];
  assert.deepEqual(
    processDescendants(10, table).map((entry) => entry.pid),
    [11, 12, 13],
  );
  assert.deepEqual(processDescendants(20, table), []);
});

test("a command is shown without the repository folder, the home folder, or the program's folder", () => {
  // Made-up folders: the tracked-file guard rejects a real home folder shape.
  const root = "/work/repo";
  const home = "/people/someone";
  assert.equal(
    describeCommand("/people/someone/haxe/versions/4.3.7/haxe --server-listen 127.0.0.1:5000", root, home),
    "haxe --server-listen 127.0.0.1:5000",
  );
  assert.equal(
    describeCommand("/opt/node/bin/node /work/repo/tools/cli/.tmp/src/cli.js dev --cwd /work/repo", root, home),
    "node tools/cli/.tmp/src/cli.js dev --cwd .",
  );
  assert.equal(describeCommand("node /people/someone/elsewhere/x.js", root, home), "node ~/elsewhere/x.js");
  // The real folders of this checkout and this user are left out too.
  const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const shown = describeCommand(`${process.execPath} ${here}/scripts/x.mjs ${os.homedir()}/y`, here);
  assert.equal(shown, "node scripts/x.mjs ~/y");
});
