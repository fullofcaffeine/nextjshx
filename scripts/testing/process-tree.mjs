// Stops a server that a test script started, together with every process
// that the server started (nxhx-s8y.1.130).
//
// Why this exists: `nextjshx dev` starts the shared Haxe compiler
// (`haxe --server-listen`) as its own child. Dev stops the compiler when it
// stops in order, but on a loaded host that took 9 to 13 seconds, and the
// example scripts sent SIGKILL after 5 seconds. A SIGKILL ends dev before it
// stops the compiler, so the compiler ran on for hours, with init as its
// parent and an example folder as its working folder. It leaked after passing
// runs too.
//
// How it works: `stopProcessTree` sends SIGTERM to the server alone, as a
// person or a process manager does, and gives it `graceMs` to stop in order.
// Then it sends SIGKILL to the server and to every process that it started:
// the server's descendants just before that SIGKILL, and those from just
// before the SIGTERM that still run as the same process. So a process that
// the server leaves behind is stopped too, also after an orderly stop.
//
// A signal to the script alone ends it at once, without its `finally`
// blocks. `stopTreeOnExit` makes SIGINT, SIGTERM, and SIGHUP end the script
// through `process.exit` while a registered server runs, and the `exit`
// handler then sends SIGKILL to each such server and its descendants.
// `startServer` starts a server and registers it in one step, so a signal
// stops the server from its start (nxhx-s8y.1.134).
//
// The lane runner (scripts/testing/test-lanes.mjs) stops a lane at its
// timeout with `stopProcessTree` and `group`: the SIGTERM and the SIGKILL go
// to the lane's whole process group, and the SIGKILL also reaches each
// process that the lane started in a group of its own, such as
// `nextjshx dev` in cli.dev (nxhx-s8y.1.134).
//
// What it does not do: it finds descendants through their parent, so it
// cannot find a process whose parent exited before the first look. The lane
// runner kills the process group of each lane when the lane ends, and fails
// the lane when a process of the group still runs (scripts/testing/test-lanes.mjs).

import { spawn, spawnSync } from "node:child_process";
import os from "node:os";
import process from "node:process";

import { listProcesses, parseProcessTable } from "./bounded-browser.mjs";

/**
 * How long a server gets to stop in order before SIGKILL. A loaded host
 * needed 9 to 13 seconds for `nextjshx dev`; its own cleanup is bounded.
 */
export const STOP_GRACE_MS = 30_000;

const PS_ARGS = ["-ww", "-A", "-o", "pid=,ppid=,pgid=,args="];
const PS_TIMEOUT_MS = 10_000;

/** Every descendant of `pid` in a process table from parseProcessTable. */
export function processDescendants(pid, table) {
  const children = new Map();
  for (const entry of table) {
    children.set(entry.ppid, [...(children.get(entry.ppid) ?? []), entry]);
  }
  const found = [];
  const queue = [pid];
  while (queue.length > 0) {
    for (const child of children.get(queue.shift()) ?? []) {
      found.push(child);
      queue.push(child.pid);
    }
  }
  return found;
}

function running(child) {
  return child.exitCode === null && child.signalCode === null;
}

/** Signal a process that may have exited, or whose pid may now be another user's. */
function signalQuietly(pid, signal) {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH" && error.code !== "EPERM") {
      throw error;
    }
  }
}

/** The processes of `earlier` that `table` still lists as the same process. */
function stillRunning(earlier, table) {
  const now = new Map(table.map((entry) => [entry.pid, entry]));
  return earlier.filter((entry) => {
    const current = now.get(entry.pid);
    return current !== undefined && current.pgid === entry.pgid && current.args === entry.args;
  });
}

/** A process table, or an empty one when `ps` fails: the stop still goes on. */
async function readTable(processList) {
  try {
    return await processList();
  } catch {
    return [];
  }
}

/**
 * The command of a process for a log line: the base name of the program and
 * its arguments, with the repository folder and the home folder left out, so
 * that the line holds no machine path.
 */
export function describeCommand(args, root = process.cwd(), home = os.homedir()) {
  const [program = "", ...rest] = args.split(" ");
  const shown = [program.split("/").at(-1), ...rest].join(" ");
  return shown.split(`${root}/`).join("").split(root).join(".").split(home).join("~");
}

/**
 * Stop `child`: SIGTERM, up to `graceMs` for its exit, then SIGKILL to it and
 * to every process that it started (see the top of this file). Resolves when
 * `child` has exited. Returns whether it exited within the grace time, and
 * the commands of the processes that it started and that still ran after it
 * exited; they got SIGKILL then. With `group`, `child` leads its own process
 * group, and the SIGTERM and the SIGKILL to `child` go to that whole group.
 */
export async function stopProcessTree(
  child,
  exited,
  { graceMs = STOP_GRACE_MS, group = false, label = "server", log = console.error, processList = listProcesses } = {},
) {
  if (!running(child)) {
    await exited;
    return { graceful: true, leftovers: [] };
  }
  if (process.platform === "win32") {
    child.kill("SIGTERM");
    const graceful = await Promise.race([exited.then(() => true), delay(graceMs, false)]);
    if (!graceful && running(child)) {
      child.kill("SIGKILL");
    }
    await exited;
    return { graceful, leftovers: [] };
  }
  // A negative pid signals the process group that `child` leads.
  const target = group ? -child.pid : child.pid;
  const before = processDescendants(child.pid, await readTable(processList));
  signalQuietly(target, "SIGTERM");
  const graceful = await Promise.race([exited.then(() => true), delay(graceMs, false)]);
  let tree = before;
  if (!graceful && running(child)) {
    // The child still runs, so each of its descendants still has it as an ancestor.
    const now = processDescendants(child.pid, await readTable(processList));
    const known = new Set(now.map((entry) => entry.pid));
    tree = [...now, ...before.filter((entry) => !known.has(entry.pid))];
    signalQuietly(target, "SIGKILL");
    for (const entry of now) {
      signalQuietly(entry.pid, "SIGKILL");
    }
  }
  await exited;
  const left = tree.length === 0 ? [] : stillRunning(tree, await readTable(processList));
  for (const entry of left) {
    signalQuietly(entry.pid, "SIGKILL");
  }
  const leftovers = left.map((entry) => describeCommand(entry.args));
  if (!graceful) {
    log(`${label} did not stop within ${graceMs / 1000} s; sent SIGKILL to it and the processes that it started`);
  } else if (leftovers.length > 0) {
    log(`${label} exited but left ${leftovers.length} process(es); sent SIGKILL: ${leftovers.join("; ")}`);
  }
  return { graceful, leftovers };
}

function delay(milliseconds, value) {
  return new Promise((resolve) => {
    setTimeout(() => resolve(value), milliseconds).unref();
  });
}

// The servers that `stopTreeOnExit` registered and that still run.
const owned = new Set();
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
const signalHandlers = new Map(
  SIGNALS.map((signal) => [signal, () => process.exit(128 + os.constants.signals[signal])]),
);

/** SIGKILL to each registered server and its descendants. It is synchronous, so it runs on `exit`. */
function killOwnedSync() {
  if (owned.size === 0) {
    return;
  }
  const listed = spawnSync("ps", PS_ARGS, {
    encoding: "utf8",
    timeout: PS_TIMEOUT_MS,
    killSignal: "SIGKILL",
    maxBuffer: 16 * 1024 * 1024,
  });
  const table = listed.status === 0 ? parseProcessTable(listed.stdout) : [];
  for (const child of owned) {
    for (const entry of processDescendants(child.pid, table)) {
      signalQuietly(entry.pid, "SIGKILL");
    }
    if (running(child)) {
      signalQuietly(child.pid, "SIGKILL");
    }
  }
}

function setHandlers(on) {
  if (on) {
    process.on("exit", killOwnedSync);
  } else {
    process.off("exit", killOwnedSync);
  }
  for (const [signal, handler] of signalHandlers) {
    if (on) {
      process.on(signal, handler);
    } else {
      process.off(signal, handler);
    }
  }
}

/**
 * Kill `child` and its descendants if this script ends while `child` runs:
 * on `exit`, and on SIGINT, SIGTERM, or SIGHUP, which then end the script
 * through `process.exit`. The handlers are installed only while a registered
 * server runs. Call `stopProcessTree` for the orderly stop.
 */
export function stopTreeOnExit(child) {
  if (process.platform === "win32" || child.pid === undefined || !running(child)) {
    return;
  }
  if (owned.size === 0) {
    setHandlers(true);
  }
  owned.add(child);
  child.once("exit", () => {
    owned.delete(child);
    if (owned.size === 0) {
      setHandlers(false);
    }
  });
}

/**
 * Start a server with `spawn` and register it with `stopTreeOnExit` at once,
 * so that a signal to this script stops it and its descendants from its
 * start (nxhx-s8y.1.134). Returns the child and a promise of its exit code.
 * Call `stopProcessTree` for the orderly stop.
 */
export function startServer(command, args, options) {
  const child = spawn(command, args, options);
  stopTreeOnExit(child);
  return { child, exited: new Promise((resolve) => child.once("exit", resolve)) };
}
