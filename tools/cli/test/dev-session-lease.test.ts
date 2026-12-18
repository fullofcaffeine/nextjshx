import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  CliDiagnosticError,
  acquireDevelopmentSessionLease,
} from "../src/index.js";
import {
  linuxRecordedStartTime,
  processStartTime,
} from "../src/process-identity.js";

const LEASE = ".nextjshx/dev-session.json";
const PUBLISH_LOCK = ".nextjshx/publish.lock";
const LEASE_MODULE = new URL("../src/dev-session-lease.js", import.meta.url)
  .href;
const STALE_NONCE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function projectRoot(): string {
  return mkdtempSync(path.join(os.tmpdir(), "nextjshx-lease-"));
}

function leaseFile(root: string): string {
  return path.join(root, ...LEASE.split("/"));
}

interface LeaseFields {
  readonly pid: number;
  readonly hostname?: string;
  readonly nonce?: string;
  /** null: the platform reported no start time. */
  readonly startTime: string | null;
}

function leaseBytes(fields: LeaseFields): string {
  return `${JSON.stringify(
    {
      protocol: "nextjshx.dev-session-lease",
      version: 2,
      nonce: fields.nonce ?? STALE_NONCE,
      pid: fields.pid,
      hostname: fields.hostname ?? os.hostname(),
      startTime: fields.startTime,
    },
    null,
    2,
  )}\n`;
}

/**
 * Write a lease file; `ageMs` moves its modification time into the past, or
 * into the future when it is negative.
 */
function writeLease(root: string, bytes: string, ageMs = 0): void {
  mkdirSync(path.join(root, ".nextjshx"), { recursive: true, mode: 0o700 });
  writeFileSync(leaseFile(root), bytes, { mode: 0o600 });
  if (ageMs !== 0) {
    const then = new Date(Date.now() - ageMs);
    utimesSync(leaseFile(root), then, then);
  }
}

function leaseRecord(root: string): Record<string, unknown> {
  return JSON.parse(readFileSync(leaseFile(root), "utf8")) as Record<
    string,
    unknown
  >;
}

function exitedPid(): number {
  const exited = spawnSync(process.execPath, ["-e", ""]);
  assert.equal(exited.status, 0);
  assert(exited.pid !== undefined);
  return exited.pid;
}

/** A DEV-0010 refusal whose message or found state matches `pattern`. */
function refusal(pattern: RegExp): (error: unknown) => boolean {
  return (error) => {
    assert(error instanceof CliDiagnosticError, String(error));
    assert.equal(error.diagnostic.code, "NXHX-CLI-DEV-0010");
    assert.match(
      `${error.diagnostic.message} (${error.diagnostic.actual})`,
      pattern,
    );
    return true;
  };
}

function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

/** Block this process, as a synchronous claim does, until a file exists. */
function waitForFileSync(file: string, timeoutMs: number): string {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(file)) {
    assert(Date.now() < deadline, `timed out waiting for ${file}`);
    sleepSync(10);
  }
  return readFileSync(file, "utf8");
}

async function waitForFile(file: string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(file)) {
    assert(Date.now() < deadline, `timed out waiting for ${file}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return readFileSync(file, "utf8");
}

/**
 * What a child dev does once it has verified a stale lease and is about to
 * replace it: "crash" ends it with SIGKILL, and "hold" reports in
 * `<result>.holding` and then waits until it is killed.
 */
type TakeoverAct = "crash" | "hold";

/**
 * A second `nextjshx dev` in its own process. It waits for `go` when given,
 * claims the lease, reports "acquired" or "refused <code>" in `result`, and
 * holds an acquired lease until its standard input closes.
 */
function startLeaseChild(
  root: string,
  result: string,
  go: string | null = null,
  takeover: TakeoverAct | null = null,
): ChildProcess {
  const source = `
    import { existsSync, renameSync, writeFileSync } from "node:fs";
    const [moduleUrl, root, result, go, takeover] = process.argv.slice(1);
    const { acquireDevelopmentSessionLease } = await import(moduleUrl);
    const pause = new Int32Array(new SharedArrayBuffer(4));
    while (go !== "" && !existsSync(go)) Atomics.wait(pause, 0, 0, 1);
    const report = (text) => {
      writeFileSync(result + ".tmp", text);
      renameSync(result + ".tmp", result);
    };
    const hooks =
      takeover === "crash"
        ? { beforeTakeover: () => process.kill(process.pid, "SIGKILL") }
        : takeover === "hold"
          ? {
              beforeTakeover: () => {
                writeFileSync(result + ".holding", "");
                Atomics.wait(pause, 0, 0);
              },
            }
          : {};
    let lease;
    try {
      lease = acquireDevelopmentSessionLease(root, hooks);
    } catch (error) {
      report("refused " + (error?.diagnostic?.code ?? String(error)));
      process.exit(0);
    }
    report("acquired");
    process.stdin.resume();
    process.stdin.on("end", () => {
      lease.release();
      process.exit(0);
    });
  `;
  return spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      source,
      LEASE_MODULE,
      root,
      result,
      go ?? "",
      takeover ?? "",
    ],
    { stdio: ["pipe", "ignore", "inherit"] },
  );
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  const exited = once(child, "exit");
  child.stdin?.end();
  const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
  await exited;
  clearTimeout(timer);
}

/** A running process that is not a dev session. */
function runningProcess(): ChildProcess & { readonly pid: number } {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  assert(child.pid !== undefined);
  return child as ChildProcess & { readonly pid: number };
}

async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}

test("dev records its process start time, so a reused PID cannot keep its lease alive", () => {
  const root = projectRoot();
  try {
    const lease = acquireDevelopmentSessionLease(root);
    const record = leaseRecord(root);
    assert.equal(record.version, 2);
    assert.equal(record.pid, process.pid);
    assert.equal(record.startTime, processStartTime(process.pid));
    if (process.platform === "darwin" || process.platform === "linux") {
      assert.equal(typeof record.startTime, "string");
    }
    lease.release();
    assert.equal(existsSync(leaseFile(root)), false);
    // The claim leaves no private file behind in the control directory.
    assert.deepEqual(readdirSync(path.join(root, ".nextjshx")), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a lease that names this process's own PID, written by an earlier process, is stale", () => {
  const root = projectRoot();
  try {
    // In a container, PIDs start again after a restart, so the killed dev
    // and the new one can have the same PID.
    for (const bytes of [
      leaseBytes({ pid: process.pid, startTime: null }),
      leaseBytes({
        pid: process.pid,
        startTime: processStartTime(process.pid),
      }),
    ]) {
      writeLease(root, bytes);
      const lease = acquireDevelopmentSessionLease(root);
      assert.notEqual(leaseRecord(root).nonce, STALE_NONCE);
      lease.release();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a lease whose PID now belongs to a later process is stale, and the dev's own process still holds it", async () => {
  const root = projectRoot();
  const other = runningProcess();
  try {
    const startTime = processStartTime(other.pid);
    if (process.platform === "darwin" || process.platform === "linux") {
      assert.equal(typeof startTime, "string");
    }
    if (startTime !== null) {
      // The PID runs, but it started at another time than the dev that
      // wrote the lease: the PID was reused.
      writeLease(
        root,
        leaseBytes({ pid: other.pid, startTime: `${startTime} earlier` }),
      );
      const lease = acquireDevelopmentSessionLease(root);
      assert.equal(leaseRecord(root).pid, process.pid);
      lease.release();
    }

    // The same PID and start time: the dev may still run, so it blocks.
    writeLease(root, leaseBytes({ pid: other.pid, startTime }));
    assert.throws(
      () => acquireDevelopmentSessionLease(root),
      refusal(/another nextjshx dev session/),
    );
    // Without a start time, for example from a macOS sandbox that refuses
    // ps, a running PID blocks too.
    writeLease(root, leaseBytes({ pid: other.pid, startTime: null }));
    assert.throws(
      () => acquireDevelopmentSessionLease(root),
      refusal(/another nextjshx dev session/),
    );
    // Such a record of an exited process is stale.
    writeLease(root, leaseBytes({ pid: exitedPid(), startTime: null }));
    acquireDevelopmentSessionLease(root).release();
  } finally {
    await stopProcess(other);
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Linux host that hides its boot ID records no start time", () => {
  // Another process can read the boot ID where this one cannot. A stand-in
  // text would differ from the real ID, and a live lock would look stale.
  for (const hidden of [null, ""]) {
    assert.equal(linuxRecordedStartTime(hidden, "27174739"), null);
  }
  assert.equal(
    linuxRecordedStartTime("2c1f0a52", "27174739"),
    "linux:2c1f0a52:27174739",
  );
});

test("a lease that is not a complete record blocks, however old it is", () => {
  const root = projectRoot();
  try {
    const exited = exitedPid();
    for (const bytes of [
      // A live dev's lease that something damaged.
      '{\n  "protocol": "nextjshx.dev-se',
      // A version 1 record. No release wrote one, so no dev can still hold
      // it, but nothing proves that.
      `${JSON.stringify({
        protocol: "nextjshx.dev-session-lease",
        version: 1,
        nonce: STALE_NONCE,
        pid: exited,
        hostname: os.hostname(),
      })}\n`,
      // A complete record that this version cannot read is not guessed at.
      `${JSON.stringify({
        protocol: "nextjshx.dev-session-lease",
        version: 99,
      })}\n`,
    ]) {
      writeLease(root, bytes, 60_000);
      assert.throws(
        () => acquireDevelopmentSessionLease(root),
        refusal(/damaged dev session lease/),
      );
      assert.equal(readFileSync(leaseFile(root), "utf8"), bytes);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an empty lease is stale once it stays empty while dev watches it, whatever its file time says", () => {
  const root = projectRoot();
  try {
    // A dev on a filesystem without hard links creates the lease and then
    // writes it, so a crash between the two leaves it empty. The time of a
    // file on a network share comes from the server's clock: here it is a
    // minute ahead, and then a minute behind.
    for (const ageMs of [-60_000, 60_000]) {
      writeLease(root, "", ageMs);
      const started = performance.now();
      const lease = acquireDevelopmentSessionLease(root);
      assert(
        performance.now() - started >= 1_900,
        "dev watched the empty lease before it replaced it",
      );
      assert.equal(leaseRecord(root).pid, process.pid);
      lease.release();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an empty lease that a starting dev writes while dev watches it blocks", async () => {
  const root = projectRoot();
  writeLease(root, "", 60_000);
  // A dev on a filesystem without hard links, between its create and its
  // write: it writes its record a moment later and keeps running.
  const record = leaseBytes({ pid: 1, startTime: null }).replace(
    '"pid": 1,',
    '"pid": PID,',
  );
  const starting = spawn(
    process.execPath,
    [
      "-e",
      [
        "const [file, record] = process.argv.slice(1);",
        "setTimeout(() => require('node:fs').writeFileSync(file, record.replace('PID', String(process.pid))), 300);",
        "setInterval(() => {}, 1000);",
      ].join(" "),
      leaseFile(root),
      record,
    ],
    { stdio: "ignore" },
  );
  try {
    assert.throws(
      () => acquireDevelopmentSessionLease(root),
      refusal(
        new RegExp(`another nextjshx dev session\\. \\(pid ${starting.pid} `),
      ),
    );
  } finally {
    await stopProcess(starting);
    rmSync(root, { recursive: true, force: true });
  }
});

test("where the filesystem has no hard links, dev creates the lease exclusively", () => {
  // exFAT and some shared folders refuse a hard link: macOS says ENOTSUP,
  // Linux says EPERM.
  for (const code of ["ENOTSUP", "EPERM"]) {
    const root = projectRoot();
    const noHardLinks = {
      link(): void {
        throw Object.assign(
          new Error(`${code}: operation not supported, link`),
          { code },
        );
      },
    };
    try {
      const lease = acquireDevelopmentSessionLease(root, noHardLinks);
      assert.equal(leaseRecord(root).pid, process.pid);
      // The lease is held: a second claim refuses.
      assert.throws(
        () => acquireDevelopmentSessionLease(root, noHardLinks),
        refusal(/another nextjshx dev session/),
      );
      lease.release();
      assert.deepEqual(readdirSync(path.join(root, ".nextjshx")), []);

      // A stale lease is replaced by a rename, which needs no hard link.
      writeLease(root, leaseBytes({ pid: exitedPid(), startTime: null }));
      const replaced = acquireDevelopmentSessionLease(root, noHardLinks);
      assert.equal(leaseRecord(root).pid, process.pid);
      replaced.release();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("a takeover marker that a crashed dev left is recovered, and a live dev's marker still blocks", async () => {
  const root = projectRoot();
  const markers = (): string[] =>
    readdirSync(path.join(root, ".nextjshx")).filter((name) =>
      name.endsWith(".takeover"),
    );
  let holder: ChildProcess | null = null;
  try {
    // A dev verified the stale lease, created the marker, and crashed
    // before it replaced the lease.
    writeLease(root, leaseBytes({ pid: exitedPid(), startTime: null }));
    const crashed = startLeaseChild(
      root,
      path.join(root, "crashed-result"),
      null,
      "crash",
    );
    const exit = once(crashed, "exit");
    crashed.stdin?.end();
    const [, signal] = await exit;
    assert.equal(signal, "SIGKILL");
    assert.equal(markers().length, 1);
    const lease = acquireDevelopmentSessionLease(root);
    assert.equal(leaseRecord(root).pid, process.pid);
    assert.deepEqual(markers(), []);
    lease.release();

    // A dev that is replacing the stale lease now holds the marker.
    writeLease(root, leaseBytes({ pid: exitedPid(), startTime: null }));
    const result = path.join(root, "holder-result");
    holder = startLeaseChild(root, result, null, "hold");
    await waitForFile(`${result}.holding`, 10_000);
    assert.throws(
      () => acquireDevelopmentSessionLease(root),
      refusal(/Another nextjshx dev is claiming this project/),
    );
    // Once that dev has died, its marker no longer blocks.
    await stopProcess(holder);
    const after = acquireDevelopmentSessionLease(root);
    assert.equal(leaseRecord(root).pid, process.pid);
    assert.deepEqual(markers(), []);
    after.release();
  } finally {
    if (holder !== null) {
      await stopProcess(holder);
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test("an empty takeover marker, which a crash between its create and its write leaves, is named with its fix", () => {
  // The marker names no process, so nothing proves that its dev stopped,
  // and only deleting it clears it (nxhx-s8y.1.118).
  const root = projectRoot();
  const control = path.join(root, ".nextjshx");
  try {
    writeLease(root, leaseBytes({ pid: exitedPid(), startTime: null }));
    // The stale lease stays unchanged, so its marker keeps its name.
    let marker = "";
    assert.throws(
      () =>
        acquireDevelopmentSessionLease(root, {
          beforeTakeover() {
            const names = readdirSync(control).filter((name) =>
              name.endsWith(".takeover"),
            );
            assert.equal(names.length, 1);
            marker = names[0] ?? "";
            throw new Error("stop before the rename");
          },
        }),
      /stop before the rename/,
    );
    writeFileSync(path.join(control, marker), "", { mode: 0o600 });
    assert.throws(
      () => acquireDevelopmentSessionLease(root),
      (error) => {
        assert(error instanceof CliDiagnosticError, String(error));
        assert.equal(error.diagnostic.code, "NXHX-CLI-DEV-0010");
        assert.equal(
          error.diagnostic.message,
          "An interrupted claim left an empty takeover marker, which blocks every dev.",
        );
        assert.equal(error.diagnostic.subject, `.nextjshx/${marker}`);
        assert.match(error.diagnostic.actual, /^an empty takeover marker/);
        assert.equal(
          error.diagnostic.resolution,
          `If no other nextjshx dev runs, delete .nextjshx/${marker}, then start dev again.`,
        );
        return true;
      },
    );
    // Once it is deleted, the next dev replaces the stale lease.
    rmSync(path.join(control, marker));
    const lease = acquireDevelopmentSessionLease(root);
    assert.equal(leaseRecord(root).pid, process.pid);
    lease.release();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("only one of two devs that find the same stale lease claims the project", async () => {
  const root = projectRoot();
  const result = path.join(root, "second-dev-result");
  let second: ChildProcess | null = null;
  try {
    writeLease(root, leaseBytes({ pid: exitedPid(), startTime: null }));
    let first: unknown;
    try {
      first = acquireDevelopmentSessionLease(root, {
        beforeTakeover() {
          // This dev has checked that the record is stale and is about to
          // replace it. A second dev runs its whole claim now.
          second = startLeaseChild(root, result);
          waitForFileSync(result, 10_000);
        },
      });
    } catch (error) {
      first = error;
    }
    const secondResult = readFileSync(result, "utf8");
    assert(!(first instanceof Error), `first dev failed: ${String(first)}`);
    assert.equal(secondResult, "refused NXHX-CLI-DEV-0010");
    assert.equal(leaseRecord(root).pid, process.pid);
    (first as { release(): void }).release();
  } finally {
    if (second !== null) {
      await stopChild(second);
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test("devs that start together against a stale lease claim it exactly once", async () => {
  const root = projectRoot();
  const go = path.join(root, "go");
  const children: ChildProcess[] = [];
  try {
    writeLease(root, leaseBytes({ pid: exitedPid(), startTime: null }));
    const results = [0, 1, 2, 3].map((index) =>
      path.join(root, `result-${index}`),
    );
    for (const result of results) {
      children.push(startLeaseChild(root, result, go));
    }
    // Let every child load the module before they start at once.
    await new Promise((resolve) => setTimeout(resolve, 300));
    writeFileSync(go, "");
    const outcomes = await Promise.all(
      results.map((result) => waitForFile(result, 10_000)),
    );
    const winners = outcomes.flatMap((outcome, index) =>
      outcome === "acquired" ? [index] : [],
    );
    assert.equal(winners.length, 1, outcomes.join(", "));
    for (const outcome of outcomes) {
      assert.match(outcome, /^(acquired|refused NXHX-CLI-DEV-0010)$/);
    }
    assert.equal(leaseRecord(root).pid, children[winners[0] as number]?.pid);
  } finally {
    await Promise.all(children.map(stopChild));
    rmSync(root, { recursive: true, force: true });
  }
});

test("dev does not take the lease while another command publishes generated files", async () => {
  const root = projectRoot();
  const writer = runningProcess();
  try {
    mkdirSync(path.join(root, ".nextjshx"), { recursive: true, mode: 0o700 });
    const lock = (pid: number): string =>
      `${JSON.stringify(
        {
          protocol: "nextjshx.generated-output-lock",
          version: 1,
          nonce: STALE_NONCE,
          transactionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          pid,
          hostname: os.hostname(),
        },
        null,
        2,
      )}\n`;
    // A generate or typecheck in another terminal holds the lock.
    writeFileSync(path.join(root, PUBLISH_LOCK), lock(writer.pid), {
      mode: 0o600,
    });
    assert.throws(
      () => acquireDevelopmentSessionLease(root),
      refusal(/another nextjshx command publishes/),
    );
    assert.equal(existsSync(leaseFile(root)), false);

    // The lock of a command that no longer runs does not stop dev; dev's
    // recovery clears it later.
    writeFileSync(path.join(root, PUBLISH_LOCK), lock(exitedPid()), {
      mode: 0o600,
    });
    const lease = acquireDevelopmentSessionLease(root);
    assert.equal(leaseRecord(root).pid, process.pid);
    lease.release();
  } finally {
    await stopProcess(writer);
    rmSync(root, { recursive: true, force: true });
  }
});
