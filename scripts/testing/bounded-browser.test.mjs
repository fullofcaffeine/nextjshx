// Unit tests for scripts/testing/bounded-browser.mjs. A fake browser stands in
// for Playwright so a stuck step can be simulated without Chrome. Each test
// has its own timeout, so a regression fails here instead of hanging.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import process from "node:process";
import test from "node:test";

import {
  BrowserStepTimeout,
  findOwnedBrowserProcesses,
  launchBoundedBrowser,
  terminateOwnedBrowserProcesses,
} from "./bounded-browser.mjs";

const CHROME = "/opt/browsers/Google Chrome";
const SELF = 4_000;
const never = () => new Promise(() => {});

// A process table with one owned Chrome and several look-alikes that must
// never be signalled.
const PROCESS_TABLE = [
  { pid: 4_100, ppid: SELF, pgid: 4_100, args: `${CHROME} --headless --remote-debugging-pipe` },
  { pid: 4_200, ppid: 1, pgid: 4_200, args: `${CHROME} --profile-directory=Default` },
  { pid: 4_300, ppid: SELF, pgid: 4_300, args: "/usr/bin/node next start --port 3000" },
  { pid: 4_400, ppid: SELF, pgid: 4_400, args: `/bin/sh -c "${CHROME}" --version` },
  { pid: 4_500, ppid: 4_100, pgid: 4_100, args: `${CHROME} --type=gpu-process` },
];

function fakeProcessControl(table = PROCESS_TABLE) {
  const signals = [];
  return {
    signals,
    processControl: {
      parentPid: SELF,
      processList: async () => table,
      realpath: async (value) => value,
      kill: (pid, signal) => signals.push([pid, signal]),
    },
  };
}

function fakeBrowser({ newPage = async () => ({}), close = async () => {} } = {}) {
  return { newPage, close, newContext: async () => ({}) };
}

// The pattern each harness uses: on failure, close with the failure as cause
// and rethrow; on success, close normally.
async function runProof(browser, body) {
  try {
    await body(browser);
  } catch (error) {
    await browser.close({ cause: error });
    throw error;
  }
  await browser.close();
}

function launchFake(browser, { timeouts = {}, processControl, leftoverCheckMs, logs = [] }) {
  return launchBoundedBrowser({
    leftoverCheckMs,
    label: "fake-harness",
    executablePath: CHROME,
    launch: async () => browser,
    timeouts,
    processControl,
    log: (message) => logs.push(message),
  });
}

test("a stuck newPage fails fast with the named step", { timeout: 5_000 }, async () => {
  const { signals, processControl } = fakeProcessControl();
  const logs = [];
  let closeCalls = 0;
  const started = Date.now();
  const browser = await launchFake(
    fakeBrowser({
      newPage: never,
      close: async () => {
        closeCalls += 1;
      },
    }),
    { timeouts: { newPage: 50 }, processControl, logs },
  );
  const failure = await runProof(browser, async () => {
    await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    assert.fail("newPage should not resolve");
  }).catch((error) => error);

  assert(failure instanceof BrowserStepTimeout, String(failure));
  assert.equal(failure.step, "browser.newPage");
  assert.equal(failure.label, "fake-harness");
  assert.match(failure.message, /^fake-harness: browser\.newPage did not finish within 50 ms/);
  assert(Date.now() - started < 2_000, "the stuck step was not bounded");
  assert.deepEqual(signals, [[-4_100, "SIGKILL"]], "only the owned browser group is terminated");
  assert.equal(closeCalls, 0, "a stuck browser is terminated instead of waiting on close");
  assert.match(logs.join("\n"), /browser\.newPage timed out; terminated owned browser process 4100/);
});

test("a stuck launch fails with the named step", { timeout: 5_000 }, async () => {
  const { signals, processControl } = fakeProcessControl();
  const failure = await launchBoundedBrowser({
    label: "fake-harness",
    executablePath: CHROME,
    launch: never,
    timeouts: { launch: 50 },
    processControl,
    log: () => {},
  }).catch((error) => error);
  assert(failure instanceof BrowserStepTimeout, String(failure));
  assert.equal(failure.step, "chromium.launch");
  assert.deepEqual(signals, [[-4_100, "SIGKILL"]]);
});

test("a stuck close after a failure still surfaces the original error", { timeout: 5_000 }, async () => {
  const { signals, processControl } = fakeProcessControl();
  const original = new Error("expected heading was not visible");
  const browser = await launchFake(fakeBrowser({ close: never }), {
    timeouts: { close: 50 },
    processControl,
  });
  const failure = await runProof(browser, async () => {
    await browser.newPage();
    throw original;
  }).catch((error) => error);

  assert.equal(failure.cause, original, "the original failure must stay as cause");
  assert.match(failure.message, /fake-harness: browser\.close did not finish within 50 ms/);
  assert.match(failure.message, /earlier failure: expected heading was not visible/);
  assert.deepEqual(signals, [[-4_100, "SIGKILL"]]);
});

test("a stuck context close after a failure keeps the original error", { timeout: 5_000 }, async () => {
  const { signals, processControl } = fakeProcessControl();
  let browserCloseCalls = 0;
  const browser = await launchFake(
    fakeBrowser({
      close: async () => {
        browserCloseCalls += 1;
      },
    }),
    { timeouts: { close: 50 }, processControl },
  );
  const original = new Error("mobile layout overflowed");
  const failure = await browser
    .closeContext({ close: never }, { cause: original })
    .catch((error) => error);
  assert.equal(failure.cause, original);
  assert.match(failure.message, /fake-harness: context\.close did not finish within 50 ms/);
  assert.deepEqual(signals, [[-4_100, "SIGKILL"]]);
  await browser.close();
  assert.equal(browserCloseCalls, 0, "a terminated browser is not closed again");
});

test("a stuck close without an earlier failure is a named timeout", { timeout: 5_000 }, async () => {
  const { signals, processControl } = fakeProcessControl();
  const browser = await launchFake(fakeBrowser({ close: never }), {
    timeouts: { close: 50 },
    processControl,
  });
  const failure = await runProof(browser, async () => {}).catch((error) => error);
  assert(failure instanceof BrowserStepTimeout, String(failure));
  assert.equal(failure.step, "browser.close");
  assert.deepEqual(signals, [[-4_100, "SIGKILL"]]);
});

test("a healthy browser closes once and terminates nothing", { timeout: 5_000 }, async () => {
  const { signals, processControl } = fakeProcessControl();
  let closeCalls = 0;
  const browser = await launchFake(
    fakeBrowser({
      close: async () => {
        closeCalls += 1;
      },
    }),
    { processControl },
  );
  await runProof(browser, async () => {
    await browser.newPage();
  });
  await browser.close();
  assert.equal(closeCalls, 1);
  assert.deepEqual(signals, []);
});

// A close that ends only when `kill` signals the group, as Playwright's close
// does while a helper holds the pipes. `tables` are the process tables of the
// calls; the last one repeats.
function heldClose(tables) {
  const control = fakeProcessControl();
  let calls = 0;
  let release;
  const closing = new Promise((resolve) => {
    release = resolve;
  });
  control.processControl.processList = async () => tables[Math.min(calls++, tables.length - 1)];
  control.processControl.kill = (pid, signal) => {
    control.signals.push([pid, signal]);
    release();
  };
  return { ...control, close: () => closing };
}

test("a close stops the helpers that outlive their Chrome", { timeout: 5_000 }, async () => {
  const logs = [];
  const leftover = PROCESS_TABLE.filter(({ pid }) => pid !== 4_100);
  const { signals, processControl, close } = heldClose([PROCESS_TABLE, leftover]);
  const browser = await launchFake(fakeBrowser({ close }), {
    leftoverCheckMs: 5,
    timeouts: { close: 2_000 },
    processControl,
    logs,
  });
  await browser.close();
  assert.deepEqual(signals, [[-4_100, "SIGKILL"]]);
  assert.match(logs.join("\n"), /Chrome 4100 exited and left 1 helper/);
});

test("a close leaves a running Chrome, an empty group, and one single sighting alone", { timeout: 5_000 }, async () => {
  const leftover = PROCESS_TABLE.filter(({ pid }) => pid !== 4_100);
  const empty = leftover.filter(({ pgid }) => pgid !== 4_100);
  for (const tables of [
    [PROCESS_TABLE],
    [PROCESS_TABLE, empty],
    [PROCESS_TABLE, leftover, empty],
    // The group ended, so a later group with its id belongs to someone else.
    [PROCESS_TABLE, empty, leftover],
    // A group that already had no leader when the close began is not owned.
    [leftover],
  ]) {
    const { signals, processControl } = heldClose(tables);
    const browser = await launchFake(
      fakeBrowser({ close: () => new Promise((resolve) => setTimeout(resolve, 60)) }),
      { leftoverCheckMs: 5, processControl },
    );
    await browser.close();
    assert.deepEqual(signals, []);
  }
});

test("the checks for helpers end at the deadline of the close", { timeout: 5_000 }, async () => {
  const { signals, processControl } = fakeProcessControl();
  let lists = 0;
  processControl.processList = async () => {
    lists += 1;
    return PROCESS_TABLE;
  };
  const browser = await launchFake(fakeBrowser({ close: never }), {
    leftoverCheckMs: 5,
    timeouts: { close: 60 },
    processControl,
  });
  await assert.rejects(browser.close(), BrowserStepTimeout);
  const atDeadline = lists;
  assert(atDeadline > 2, "the checks must run before the deadline");
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(lists, atDeadline);
  assert.deepEqual(signals, [[-4_100, "SIGKILL"]]);
});

test("a close still runs when the process table cannot be read", { timeout: 5_000 }, async () => {
  let closed = false;
  const { processControl } = fakeProcessControl();
  processControl.processList = async () => {
    throw new Error("ps failed");
  };
  const browser = await launchFake(
    fakeBrowser({
      close: async () => {
        closed = true;
      },
    }),
    { processControl },
  );
  await browser.close();
  assert(closed);
});

test("a close ends when a real helper outlives its real leader", { timeout: 30_000 }, async () => {
  // Node plays Chrome: a detached leader starts a helper that inherits its
  // output pipe, and then the leader exits. Node sends "close" for the leader
  // only when the helper is gone, as for Playwright's Chrome.
  const helper = "setInterval(() => {}, 1000)";
  const leader = spawn(
    process.execPath,
    [
      "-e",
      `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(helper)}], { stdio: "inherit" });
       console.log("ready"); process.stdin.once("data", () => process.exit(0));`,
    ],
    { detached: true, stdio: ["pipe", "pipe", "inherit"] },
  );
  const ended = new Promise((resolve) => leader.once("close", resolve));
  const logs = [];
  try {
    await new Promise((resolve) => leader.stdout.once("data", resolve));
    const browser = await launchBoundedBrowser({
      label: "real-helper",
      executablePath: process.execPath,
      launch: async () => ({
        close: () => {
          leader.stdin.write("exit");
          return ended;
        },
      }),
      leftoverCheckMs: 100,
      timeouts: { close: 15_000 },
      log: (message) => logs.push(message),
    });
    await browser.close();
    assert.match(logs.join("\n"), new RegExp(`Chrome ${leader.pid} exited and left 1 helper`));
  } finally {
    // A failure must not leave the helper behind: it would keep this test alive.
    try {
      process.kill(-leader.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") {
        throw error;
      }
    }
  }
});

test("the process-kill path only targets owned children", { timeout: 5_000 }, async () => {
  const { processControl } = fakeProcessControl();
  const owned = await findOwnedBrowserProcesses({ executablePath: CHROME, ...processControl });
  assert.deepEqual(
    owned.map(({ pid }) => pid),
    [4_100],
    "a desktop Chrome, a non-browser child, a shell naming Chrome, and a grandchild are not owned",
  );

  // A child that does not lead its own process group gets a process signal,
  // never a group signal that could reach a group it does not own.
  const ungrouped = fakeProcessControl([{ pid: 4_600, ppid: SELF, pgid: 3_999, args: CHROME }]);
  await terminateOwnedBrowserProcesses({ executablePath: CHROME, ...ungrouped.processControl });
  assert.deepEqual(ungrouped.signals, [[4_600, "SIGKILL"]]);

  // The resolved real path also identifies the configured executable.
  const viaLink = fakeProcessControl();
  viaLink.processControl.realpath = async () => CHROME;
  const linked = await findOwnedBrowserProcesses({
    executablePath: "/usr/bin/google-chrome",
    ...viaLink.processControl,
  });
  assert.deepEqual(
    linked.map(({ pid }) => pid),
    [4_100],
  );
});

test("a wrapper that execs the real binary is still recognized by Playwright's pipe flag", { timeout: 5_000 }, async () => {
  // Newer Linux wrappers exec /opt/google/chrome/chrome without keeping the
  // configured name, so neither the configured path nor its real path appears.
  const wrapped = fakeProcessControl([
    { pid: 4_700, ppid: SELF, pgid: 4_700, args: "/opt/google/chrome/chrome --remote-debugging-pipe --headless" },
    { pid: 4_710, ppid: 1, pgid: 4_710, args: "/opt/google/chrome/chrome --remote-debugging-pipe" },
    { pid: 4_720, ppid: 4_700, pgid: 4_700, args: "/opt/google/chrome/chrome --type=renderer --remote-debugging-pipe" },
    { pid: 4_730, ppid: SELF, pgid: 4_730, args: "/usr/bin/env node --remote-debugging-pipe-like" },
  ]);
  wrapped.processControl.realpath = async () => "/opt/google/chrome/google-chrome";
  const owned = await findOwnedBrowserProcesses({
    executablePath: "/usr/bin/google-chrome",
    ...wrapped.processControl,
  });
  assert.deepEqual(
    owned.map(({ pid }) => pid),
    [4_700],
    "only the direct child with the exact flag is owned; another parent, a grandchild, and a look-alike flag are not",
  );
});

test("the real process table finds a child by its pipe flag when the path differs", { timeout: 15_000 }, async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "--", "--remote-debugging-pipe"], {
    detached: true,
    stdio: "ignore",
  });
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve(signal)));
  try {
    const owned = await findOwnedBrowserProcesses({ executablePath: "/nonexistent/google-chrome" });
    assert.deepEqual(owned.map(({ pid }) => pid), [child.pid]);
    const terminated = await terminateOwnedBrowserProcesses({ executablePath: "/nonexistent/google-chrome" });
    assert.deepEqual(terminated, [child.pid]);
    assert.equal(await exited, "SIGKILL");
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }
});

test("the real process table identifies and stops an owned child group", { timeout: 15_000 }, async () => {
  // Node itself plays the browser so the real `ps` columns are exercised on
  // macOS and Linux. The child is detached, like Playwright's Chrome.
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    detached: true,
    stdio: "ignore",
  });
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve(signal)));
  try {
    const owned = await findOwnedBrowserProcesses({ executablePath: process.execPath });
    assert.deepEqual(
      owned.map(({ pid, pgid }) => [pid, pgid]),
      [[child.pid, child.pid]],
    );
    const terminated = await terminateOwnedBrowserProcesses({ executablePath: process.execPath });
    assert.deepEqual(terminated, [child.pid]);
    assert.equal(await exited, "SIGKILL");
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }
});
