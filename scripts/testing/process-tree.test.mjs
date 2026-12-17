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

import { describeCommand, processDescendants, startServer, stopProcessTree } from "./process-tree.mjs";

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

/** Waits for `pidFile` and reads the pids that it holds as JSON. */
async function readPids(pidFile) {
  const deadline = Date.now() + 30_000;
  while (!fs.existsSync(pidFile) || fs.readFileSync(pidFile, "utf8") === "") {
    assert(Date.now() < deadline, "the processes did not start");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return JSON.parse(fs.readFileSync(pidFile, "utf8"));
}

/** Starts a server from `serverSource` and waits until its child runs. */
async function startDemoServer(folder, tag, onTerm) {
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
    const { server, exited, childPid } = await startDemoServer(folder, "demo-slow-stop", IGNORE);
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
    const { server, exited, childPid } = await startDemoServer(folder, "demo-left-child", EXIT_ALONE);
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
    const { server, exited, childPid } = await startDemoServer(folder, "demo-orderly", STOP_CHILD);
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

// nxhx-s8y.1.134: a lane of the test runner leads its own process group, and
// cli.dev starts `nextjshx dev` in a group of its own. When the lane timed
// out, the runner signalled only the lane's group, so dev and its Haxe
// compiler ran on. With `group`, the SIGTERM goes to the whole group, and the
// SIGKILL also reaches each process that the leader started in another group.
test("with group, the SIGTERM goes to the whole group, and a process in a group of its own is stopped too", posixOnly, async () => {
  await withFolder(async (folder) => {
    const termFile = path.join(folder, "member-got-sigterm");
    const readyFile = path.join(folder, "member-ready");
    const ownPidFile = path.join(folder, "own.pid");
    const pidFile = path.join(folder, "pids");
    // The leader ignores SIGTERM and does not pass it on. Its child in the
    // same group records the SIGTERM. Its child in a group of its own, a
    // stand-in for `nextjshx dev`, ignores SIGTERM and has a child of its own.
    // The leader writes the pids when both children are ready.
    const memberSource =
      `const fs = require("node:fs"); process.on("SIGTERM", () => { fs.writeFileSync(${JSON.stringify(termFile)}, ""); process.exit(0); }); ` +
      `fs.writeFileSync(${JSON.stringify(readyFile)}, ""); setInterval(() => {}, 1000);`;
    const leader = spawn(
      process.execPath,
      [
        "-e",
        `const { spawn } = require("node:child_process");
         const fs = require("node:fs");
         const member = spawn(process.execPath, ["-e", ${JSON.stringify(memberSource)}, "demo-group-member"], { stdio: "ignore" });
         const own = spawn(process.execPath, ["-e", ${JSON.stringify(serverSource(ownPidFile, "demo-own-group-haxe", IGNORE))}, "demo-own-group-dev"], { stdio: "ignore", detached: true });
         process.on("SIGTERM", () => {});
         setInterval(() => {}, 1000);
         const wait = setInterval(() => {
           if (fs.existsSync(${JSON.stringify(ownPidFile)}) && fs.existsSync(${JSON.stringify(readyFile)})) {
             clearInterval(wait);
             fs.writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ member: member.pid, own: own.pid }));
           }
         }, 20);`,
      ],
      { stdio: "ignore", detached: true },
    );
    const exited = new Promise((resolve) => leader.once("exit", resolve));
    const { member, own } = await readPids(pidFile);
    const ownChild = await readPid(ownPidFile);
    try {
      const lines = [];
      const result = await stopProcessTree(leader, exited, { graceMs: 300, group: true, label: "demo", log: (line) => lines.push(line) });
      assert.equal(result.graceful, false);
      assert.equal(leader.signalCode, "SIGKILL");
      assert(fs.existsSync(termFile), "the member of the leader's group got no SIGTERM");
      await assertGone(member, "the member of the leader's group");
      await assertGone(own, "the process in a group of its own");
      await assertGone(ownChild, "the child of the process in a group of its own");
      assert.deepEqual(lines, ["demo did not stop within 0.3 s; sent SIGKILL to it and the processes that it started"]);
    } finally {
      // A failed check must not leave the stand-ins running.
      for (const pid of [leader.pid, member, own, ownChild]) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    }
  });
});

// nxhx-s8y.1.134: a script registers each server when it starts it, so that a
// signal to the script stops the server from its first moment, before any
// other step of the script runs.
test("a server that startServer started is registered at once: a signal to the script stops it and its child", posixOnly, async () => {
  await withFolder(async (folder) => {
    const pidFile = path.join(folder, "demo-started-server.pid");
    const script = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { startServer } from ${JSON.stringify(PROCESS_TREE_URL)};
         const { child } = startServer(process.execPath, ["-e", ${JSON.stringify(serverSource(pidFile, "demo-started-server", IGNORE))}], { stdio: "ignore" });
         console.log(JSON.stringify({ server: child.pid, handlers: process.listenerCount("SIGTERM") }));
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
    try {
      assert.equal(handlers, 1, "startServer did not register the server");
      script.kill("SIGTERM");
      assert.deepEqual(await exited, { code: 143, signal: null });
      await assertGone(serverPid, "the server that startServer started");
      await assertGone(childPid, "the child of that server");
    } finally {
      // A failed check must not leave the stand-ins running.
      for (const pid of [script.pid, serverPid, childPid]) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    }
  });
});

test("startServer gives the exit of the server", posixOnly, async () => {
  const { child, exited } = startServer(process.execPath, ["-e", "process.exit(3)"], { stdio: "ignore" });
  assert.equal(await exited, 3);
  assert.equal(child.exitCode, 3);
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
