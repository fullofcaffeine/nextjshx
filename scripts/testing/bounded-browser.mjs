// Bounded browser steps for the repository's Playwright proof harnesses.
//
// Why this exists: on a heavily loaded host, Chrome can stop answering after
// it starts. `browser.newPage()` has no timeout of its own, so a harness could
// then wait forever at 0% CPU, and a hook or CI job would block until its
// outer limit. This module gives each browser
// lifecycle step its own deadline and a clear error that names the step.
//
// What it does not do: it does not retry, and it does not change navigation or
// assertion timeouts. Those stay in each harness.
//
// How cleanup works: when a step times out, or when close itself times out,
// the module terminates only the Chrome process that this Node process
// launched. It finds that process in the process table: its parent must be
// this Node process and its command must start with the configured
// executable. Playwright starts Chrome as the leader of a new process group,
// so one group signal also stops Chrome's helper processes. A desktop Chrome
// is never a child of this process, so it is never a match.
//
// Chrome can also exit and leave a helper behind. On a loaded host, Chrome's
// own teardown watchdog ends the main process after 10 s, and a busy network
// helper can live on. The helper holds the output pipes, so Playwright's close
// waits for it. During a close, the module therefore stops the rest of a group
// whose Chrome process is gone (nxhx-30u). Chrome's crash reporter holds a pipe
// too. It is outside the group, and it exits by itself after the last helper.

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import process from "node:process";

/** Default deadlines in milliseconds. They tolerate a loaded host but always end. */
export const BROWSER_STEP_TIMEOUTS = Object.freeze({
  launch: 120_000,
  newContext: 60_000,
  newPage: 60_000,
  close: 30_000,
});

/** How often a close looks for helpers that outlived their Chrome process. */
const LEFTOVER_CHECK_MS = 2_000;

const PROCESS_TABLE_TIMEOUT_MS = 10_000;

/** A browser lifecycle step did not finish before its deadline. */
export class BrowserStepTimeout extends Error {
  constructor(label, step, timeoutMs) {
    super(
      `${label}: ${step} did not finish within ${formatSeconds(timeoutMs)}; ` +
        "the browser stopped responding (no retry)",
    );
    this.name = "BrowserStepTimeout";
    this.label = label;
    this.step = step;
    this.timeoutMs = timeoutMs;
  }
}

function formatSeconds(milliseconds) {
  return milliseconds >= 1_000 ? `${milliseconds / 1_000} s` : `${milliseconds} ms`;
}

/**
 * Resolve or reject with `promise`, or reject with a BrowserStepTimeout after
 * `timeoutMs`. A late rejection of `promise` stays handled because
 * Promise.race subscribes to it.
 */
export async function withStepDeadline(promise, { label, step, timeoutMs }) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new BrowserStepTimeout(label, step, timeoutMs)), timeoutMs);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Parse `ps -A -o pid=,ppid=,pgid=,args=` output. The same columns exist in
 * macOS ps and Linux procps ps.
 */
export function parseProcessTable(text) {
  const processes = [];
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (match !== null) {
      processes.push({
        pid: Number(match[1]),
        ppid: Number(match[2]),
        pgid: Number(match[3]),
        args: match[4],
      });
    }
  }
  return processes;
}

/** Read the process table with a bounded `ps` call. */
export function listProcesses() {
  return new Promise((resolve, reject) => {
    execFile(
      "ps",
      ["-ww", "-A", "-o", "pid=,ppid=,pgid=,args="],
      {
        encoding: "utf8",
        timeout: PROCESS_TABLE_TIMEOUT_MS,
        killSignal: "SIGKILL",
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(parseProcessTable(stdout));
      },
    );
  });
}

function startsWithExecutable(args, executable) {
  return args === executable || args.startsWith(`${executable} `);
}

// Playwright always starts Chromium with this flag and talks to it over the
// pipe. It identifies the browser even when a wrapper script (such as Linux
// /usr/bin/google-chrome, which no longer execs with `-a "$0"`) replaces the
// command name with the real binary's path.
const PLAYWRIGHT_PIPE_FLAG = "--remote-debugging-pipe";

function hasPlaywrightPipeFlag(args) {
  return args.split(/\s+/).includes(PLAYWRIGHT_PIPE_FLAG);
}

/**
 * Return the browser processes that this Node process owns: direct children of
 * `parentPid` whose command starts with the configured executable (or its
 * resolved real path) or carries Playwright's `--remote-debugging-pipe` flag.
 * Ownership always requires the parent match, so any other process, including
 * a desktop Chrome or another harness's browser, is never returned.
 */
export async function findOwnedBrowserProcesses({
  executablePath,
  parentPid = process.pid,
  processList = listProcesses,
  realpath = fs.realpath,
}) {
  const executables = new Set([executablePath]);
  try {
    executables.add(await realpath(executablePath));
  } catch {
    // The configured path is enough when the real path cannot be resolved.
  }
  const processes = await processList();
  return processes.filter(
    (candidate) =>
      candidate.ppid === parentPid &&
      candidate.pid !== parentPid &&
      (hasPlaywrightPipeFlag(candidate.args) ||
        [...executables].some((executable) => startsWithExecutable(candidate.args, executable))),
  );
}

/**
 * Send SIGKILL to every owned browser process. A process that leads its own
 * group (as Playwright arranges) receives a group signal, which also stops
 * its helper processes. Returns the terminated process ids.
 */
export async function terminateOwnedBrowserProcesses({
  executablePath,
  parentPid = process.pid,
  processList = listProcesses,
  realpath = fs.realpath,
  kill = (pid, signal) => process.kill(pid, signal),
}) {
  const owned = await findOwnedBrowserProcesses({
    executablePath,
    parentPid,
    processList,
    realpath,
  });
  const terminated = [];
  for (const candidate of owned) {
    try {
      kill(candidate.pgid === candidate.pid ? -candidate.pid : candidate.pid, "SIGKILL");
      terminated.push(candidate.pid);
    } catch (error) {
      if (error.code !== "ESRCH") {
        throw error;
      }
    }
  }
  return terminated;
}

/**
 * Close a browser, and stop the helpers that outlive its main process. A group
 * is stopped only when its leader was an owned browser process when the close
 * began, and two checks in a row then find members but no leader. While a
 * member lives, the system does not give the group's id to another process, so
 * a check that finds no member drops the group. `signal` ends the checks.
 */
async function closeWithoutLeftovers(
  close,
  {
    executablePath,
    parentPid = process.pid,
    processList = listProcesses,
    realpath = fs.realpath,
    kill = (pid, signalName) => process.kill(pid, signalName),
  },
  { checkMs, signal, report },
) {
  // Without a process table, the close still runs, with only its deadline.
  const owned = await findOwnedBrowserProcesses({
    executablePath,
    parentPid,
    processList,
    realpath,
  }).catch(() => []);
  // Each owned group, and how many checks have found it without its leader.
  const groups = new Map(owned.filter(({ pid, pgid }) => pid === pgid).map(({ pid }) => [pid, 0]));
  let checking = false;
  const timer = setInterval(async () => {
    if (checking) {
      return;
    }
    checking = true;
    try {
      const processes = groups.size === 0 ? [] : await processList();
      for (const [group, sightings] of groups) {
        const members = processes.filter(({ pgid }) => pgid === group);
        if (signal.aborted || members.some(({ pid }) => pid === group)) {
          continue;
        }
        if (members.length === 0) {
          groups.delete(group);
        } else if (sightings === 0) {
          groups.set(group, 1);
        } else {
          groups.delete(group);
          kill(-group, "SIGKILL");
          report(group, members.length);
        }
      }
    } catch {
      // A failed check is not a failed close: the close keeps its deadline.
    } finally {
      checking = false;
      if (groups.size === 0) {
        clearInterval(timer);
      }
    }
  }, checkMs);
  timer.unref();
  signal.addEventListener("abort", () => clearInterval(timer), { once: true });
  await close();
}

/**
 * Launch a browser with bounded lifecycle steps.
 *
 * `launch` is a function that starts the browser, for example
 * `() => chromium.launch({ executablePath, headless: true })`. The returned
 * session keeps the raw Playwright `browser` and adds bounded `newPage`,
 * `newContext`, `newContextPage(context)`, `closeContext(context, { cause })`,
 * and `close({ cause })`. Pass `cause` from a failure path so a cleanup
 * failure keeps the original error. After any step times out, the browser is
 * terminated and later close calls return at once. `close` runs only once.
 *
 * Harness pattern:
 *
 *   const browser = await launchBoundedBrowser({ label, executablePath, launch });
 *   try {
 *     const page = await browser.newPage();
 *     // ...assertions...
 *   } catch (error) {
 *     await browser.close({ cause: error });
 *     throw error;
 *   }
 *   await browser.close();
 */
export async function launchBoundedBrowser({
  label,
  executablePath,
  launch,
  timeouts = {},
  leftoverCheckMs = LEFTOVER_CHECK_MS,
  processControl = {},
  log = (message) => console.error(message),
}) {
  const limits = { ...BROWSER_STEP_TIMEOUTS, ...timeouts };
  // The first step that timed out. After it, the browser is terminated.
  let stuckStep = null;
  let closed = false;

  async function terminate(reason) {
    let terminated;
    try {
      terminated = await terminateOwnedBrowserProcesses({ executablePath, ...processControl });
    } catch (error) {
      log(`${label}: could not terminate the owned browser after ${reason}: ${error.message}`);
      return;
    }
    log(
      terminated.length === 0
        ? `${label}: ${reason}; found no owned browser process to stop (it already exited, or it was not recognized and may keep this process alive)`
        : `${label}: ${reason}; terminated owned browser process ${terminated.join(", ")}`,
    );
  }

  async function bounded(step, timeoutMs, start) {
    try {
      return await withStepDeadline(start(), { label, step, timeoutMs });
    } catch (error) {
      if (error instanceof BrowserStepTimeout && stuckStep === null) {
        stuckStep = step;
        await terminate(`${step} timed out`);
      }
      throw error;
    }
  }

  const browser = await bounded("chromium.launch", limits.launch, launch);

  // A cleanup step. `cause` is the failure that led to cleanup, if any; when
  // cleanup also fails, the thrown error names the cleanup step and keeps
  // `cause`, so the original failure is never lost.
  async function cleanup(step, start, cause) {
    if (stuckStep !== null) {
      // The browser already stopped responding and was terminated; a graceful
      // close would only wait on the same dead connection again.
      return;
    }
    try {
      await withStepDeadline(start(), { label, step, timeoutMs: limits.close });
    } catch (error) {
      if (error instanceof BrowserStepTimeout) {
        stuckStep = step;
        await terminate(`${step} timed out`);
      }
      if (cause === undefined) {
        throw error;
      }
      throw new Error(
        `${error.message}\n${label}: earlier failure: ${cause?.message ?? String(cause)}`,
        { cause },
      );
    }
  }

  return {
    browser,
    newPage: (options) =>
      bounded("browser.newPage", limits.newPage, () => browser.newPage(options)),
    newContext: (options) =>
      bounded("browser.newContext", limits.newContext, () => browser.newContext(options)),
    newContextPage: (context) =>
      bounded("context.newPage", limits.newPage, () => context.newPage()),
    closeContext: (context, { cause } = {}) =>
      cleanup("context.close", () => context.close(), cause),
    close: async ({ cause } = {}) => {
      if (closed) {
        return;
      }
      closed = true;
      const checks = new AbortController();
      const closing = cleanup(
        "browser.close",
        () =>
          closeWithoutLeftovers(
            () => browser.close(),
            { executablePath, ...processControl },
            {
              checkMs: leftoverCheckMs,
              signal: checks.signal,
              report: (group, count) =>
                log(`${label}: Chrome ${group} exited and left ${count} helper process(es); stopped them so that browser.close can end`),
            },
          ),
        cause,
      );
      // After the close, or after its deadline, no check may signal anything.
      await closing.finally(() => checks.abort());
    },
  };
}
