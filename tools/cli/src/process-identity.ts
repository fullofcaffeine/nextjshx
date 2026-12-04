import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { hostname } from "node:os";

/**
 * The process that wrote a project lock record, such as the dev-session
 * lease or the publication lock.
 *
 * Only a record from this host can be checked, and only by PID. The hostname
 * stands for the host, so the checks assume that one hostname means one PID
 * namespace. Two containers or machines with the same hostname that share
 * the project folder break that: each one reads the other's live record as
 * stale. docs/cli.md and docs/generated-output-publication.md describe this
 * limit.
 */
export interface RecordedProcess {
  readonly pid: number;
  readonly hostname: string;
  /**
   * `processStartTime(pid)` when the record was written: null when the
   * platform reported none, undefined in a record from before start times.
   */
  readonly startTime?: string | null;
}

let bootIdentity: string | undefined;
let ownStartTime: string | null | undefined;

function linuxBootIdentity(): string {
  if (bootIdentity === undefined) {
    try {
      bootIdentity = readFileSync(
        "/proc/sys/kernel/random/boot_id",
        "utf8",
      ).trim();
    } catch {
      bootIdentity = "unknown-boot";
    }
  }
  return bootIdentity;
}

function linuxStartTime(pid: number): string | null {
  let stat: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch {
    return null;
  }
  // The command name in field 2 may contain spaces and parentheses, so count
  // the fields after its closing parenthesis. Field 22 is the start time in
  // clock ticks since boot.
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const ticks = fields[19];
  return ticks !== undefined && /^[0-9]+$/.test(ticks)
    ? `linux:${linuxBootIdentity()}:${ticks}`
    : null;
}

function psStartTime(pid: number): string | null {
  // The C locale and UTC make the text the same in every process that asks.
  const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", TZ: "UTC0" },
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 5_000,
  });
  if (result.error !== undefined || result.status !== 0) {
    return null;
  }
  const started = result.stdout.trim().replace(/\s+/g, " ");
  return started === "" ? null : `ps:${started}`;
}

/**
 * When the process started, as text that only the same process gives, or
 * null when this platform does not report it. A PID can name a later process
 * after the first one exits; in a container, PIDs start again after each
 * restart. Linux reads the boot ID and the start time in clock ticks from
 * `/proc`. macOS and other Unix systems ask `ps` for the start time to the
 * second.
 */
export function processStartTime(pid: number): string | null {
  if (pid === process.pid && ownStartTime !== undefined) {
    return ownStartTime;
  }
  const started =
    process.platform === "linux"
      ? linuxStartTime(pid)
      : process.platform === "win32"
        ? null
        : psStartTime(pid);
  if (pid === process.pid) {
    ownStartTime = started;
  }
  return started;
}

/** The identity that this process writes into a lock record. */
export function currentProcess(): Required<RecordedProcess> {
  return Object.freeze({
    pid: process.pid,
    hostname: hostname(),
    startTime: processStartTime(process.pid),
  });
}

function processIsRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return (
      typeof error !== "object" ||
      error === null ||
      (error as { readonly code?: unknown }).code !== "ESRCH"
    );
  }
}

/**
 * True only when the process that wrote a record provably no longer runs.
 * The caller first rules out that this process holds the record itself.
 *
 * A record from another host proves nothing. On this host, the record is
 * stale when its PID is this process (an earlier process had the same PID),
 * when no process has its PID, or when the process with its PID started at
 * another time. A running PID without a recorded start time still counts as
 * live.
 */
export function recordedProcessHasExited(record: RecordedProcess): boolean {
  if (record.hostname !== hostname()) {
    return false;
  }
  if (record.pid === process.pid) {
    return true;
  }
  if (!processIsRunning(record.pid)) {
    return true;
  }
  if (record.startTime === undefined || record.startTime === null) {
    return false;
  }
  const started = processStartTime(record.pid);
  if (started === null) {
    // The process may have exited since the first check.
    return !processIsRunning(record.pid);
  }
  return started !== record.startTime;
}
