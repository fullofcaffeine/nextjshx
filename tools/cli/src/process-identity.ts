import { execFile, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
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

let bootIdentity: string | null | undefined;
let ownStartTime: string | null | undefined;

/** The ID of the present boot of this Linux host, or null when unreadable. */
function linuxBootIdentity(): string | null {
  if (bootIdentity === undefined) {
    try {
      bootIdentity = readFileSync(
        "/proc/sys/kernel/random/boot_id",
        "utf8",
      ).trim();
    } catch {
      bootIdentity = null;
    }
  }
  return bootIdentity;
}

/**
 * A start time for a lock record, from the clock ticks since boot. Another
 * process compares it later, so it needs the boot ID. Without one the answer
 * is null: one process may read the boot ID where another may not, and any
 * stand-in text would make the record of a live process look stale.
 */
export function linuxRecordedStartTime(
  bootId: string | null,
  ticks: string,
): string | null {
  return bootId === null || bootId === "" ? null : `linux:${bootId}:${ticks}`;
}

/** What `/proc/<pid>/stat` tells about a Linux process. */
interface LinuxProcessStat {
  readonly ppid: number;
  readonly pgid: number;
  /** When the process started, in clock ticks since boot. */
  readonly startTicks: string;
}

function linuxProcessStat(pid: number): LinuxProcessStat | null {
  let stat: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch {
    return null;
  }
  // The command name in field 2 may contain spaces and parentheses, so count
  // the fields after its closing parenthesis. Field 4 is the parent, field 5
  // the process group, and field 22 the start time in clock ticks since boot.
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const [ppid, pgid, ticks] = [fields[1], fields[2], fields[19]];
  return ppid !== undefined &&
    pgid !== undefined &&
    ticks !== undefined &&
    /^[0-9]+$/.test(ppid) &&
    /^[0-9]+$/.test(pgid) &&
    /^[0-9]+$/.test(ticks)
    ? Object.freeze({
        ppid: Number(ppid),
        pgid: Number(pgid),
        startTicks: ticks,
      })
    : null;
}

// `ps` and `pgrep` come from these folders, never from PATH: a project's
// PATH can hold another program with the same name, and another output
// format would make a live process read as gone. The C locale and UTC make
// `ps` print a start time as the same text in every process that asks.
const SYSTEM_TOOL_FOLDERS = ["/bin", "/usr/bin"] as const;
const SYSTEM_TOOL_ENV = Object.freeze({
  PATH: SYSTEM_TOOL_FOLDERS.join(":"),
  LC_ALL: "C",
  TZ: "UTC0",
});
// Room for the process table of a large host.
const SYSTEM_TOOL_OUTPUT_BYTES = 16 * 1024 * 1024;

function systemTool(name: "ps" | "pgrep"): string | null {
  for (const folder of SYSTEM_TOOL_FOLDERS) {
    const file = `${folder}/${name}`;
    try {
      if (statSync(file).isFile()) {
        return file;
      }
    } catch {
      // Try the next folder.
    }
  }
  return null;
}

/**
 * The standard output of a system tool, or null when the tool is missing,
 * cannot start, or ends with a status outside `statuses`. `pgrep` ends with
 * 1 when no process matches.
 */
function runSystemTool(
  name: "ps" | "pgrep",
  args: readonly string[],
  statuses: readonly number[] = [0],
): string | null {
  const file = systemTool(name);
  if (file === null) {
    return null;
  }
  const result = spawnSync(file, [...args], {
    encoding: "utf8",
    env: SYSTEM_TOOL_ENV,
    maxBuffer: SYSTEM_TOOL_OUTPUT_BYTES,
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 5_000,
  });
  return result.error === undefined &&
    result.status !== null &&
    statuses.includes(result.status)
    ? result.stdout
    : null;
}

/** runSystemTool without blocking this process. */
function runSystemToolAsync(
  name: "ps",
  args: readonly string[],
): Promise<string | null> {
  const file = systemTool(name);
  if (file === null) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    execFile(
      file,
      [...args],
      {
        encoding: "utf8",
        env: SYSTEM_TOOL_ENV,
        maxBuffer: SYSTEM_TOOL_OUTPUT_BYTES,
        timeout: 5_000,
      },
      (error, stdout) => resolve(error === null ? stdout : null),
    );
  });
}

function linuxStartTime(pid: number): string | null {
  const stat = linuxProcessStat(pid);
  return stat === null
    ? null
    : linuxRecordedStartTime(linuxBootIdentity(), stat.startTicks);
}

function psStartTime(pid: number): string | null {
  const output = runSystemTool("ps", ["-o", "lstart=", "-p", String(pid)]);
  const started = output?.trim().replace(/\s+/g, " ") ?? "";
  return started === "" ? null : `ps:${started}`;
}

/**
 * When the process started, as text that only the same process gives, or
 * null when this host does not report it. A PID can name a later process
 * after the first one exits; in a container, PIDs start again after each
 * restart. Linux reads the boot ID and the start time in clock ticks from
 * `/proc`. macOS and other Unix systems ask the system `ps` for the start
 * time to the second. A macOS sandbox that refuses `ps` gives null, and so
 * does a Linux host that hides its boot ID.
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

/** Whether a process with this PID exists. */
export function processIsRunning(pid: number): boolean {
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
 *
 * The rule for this process's own PID assumes that one PID holds one copy
 * of the CLI modules: worker threads share their process's PID, so two of
 * them would read each other's live records as stale. The CLI starts no
 * worker thread; keep it so, or give records a per-thread identity first.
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

/** One row of the process table. */
export interface ProcessEntry {
  readonly pid: number;
  readonly ppid: number;
  /**
   * The process group. In a table from `pgrep`, 0: the group of the process
   * that read the table, as in `pgrep -g 0`.
   */
  readonly pgid: number;
  /**
   * As processStartTime gives it, or null in a table from `pgrep`. A Linux
   * host that hides its boot ID still gives a text here, because this process
   * compares it only with other tables that it read itself.
   */
  readonly started: string | null;
  /**
   * Whether the process was in the process group of the process that read
   * the table. Every entry of a table from `pgrep` is.
   */
  readonly inOwnGroup: boolean;
}

export type ProcessTable = ReadonlyMap<number, ProcessEntry>;

/**
 * Whether two entries, from two tables that this process read, are the same
 * process. Entries from `ps` or `/proc` must have the same group and start
 * time. A table from `pgrep` has neither, and it can follow a table from
 * `ps`, for example when `ps` takes longer than its 5 seconds on a busy
 * computer. With such an entry on one side, the pid and this process's
 * group decide: both entries must be in it. A later process with the same
 * pid in this group is a process that a member of the group started.
 */
export function sameProcess(left: ProcessEntry, right: ProcessEntry): boolean {
  if (left.pid !== right.pid) {
    return false;
  }
  return left.started !== null && right.started !== null
    ? left.pgid === right.pgid && left.started === right.started
    : left.inOwnGroup && right.inOwnGroup;
}

// The arguments are the same for macOS and Linux `ps`. `lstart` is last
// because its text has spaces.
const PS_TABLE_ARGS = Object.freeze([
  "-A",
  "-o",
  "pid=",
  "-o",
  "ppid=",
  "-o",
  "pgid=",
  "-o",
  "lstart=",
]);

function linuxProcessTable(): ProcessTable | null {
  let names: string[];
  try {
    names = readdirSync("/proc");
  } catch {
    return null;
  }
  const stats = new Map<number, LinuxProcessStat>();
  for (const name of names.filter((entry) => /^[0-9]+$/.test(entry))) {
    const pid = Number(name);
    const stat = linuxProcessStat(pid);
    if (stat !== null) {
      stats.set(pid, stat);
    }
  }
  const ownGroup = stats.get(process.pid)?.pgid;
  const bootId = linuxBootIdentity();
  const table = new Map<number, ProcessEntry>();
  for (const [pid, { ppid, pgid, startTicks }] of stats) {
    table.set(
      pid,
      Object.freeze({
        pid,
        ppid,
        pgid,
        started:
          linuxRecordedStartTime(bootId, startTicks) ?? `linux:${startTicks}`,
        inOwnGroup: pgid === ownGroup,
      }),
    );
  }
  return table.size > 0 ? table : null;
}

function psProcessTable(output: string | null): ProcessTable | null {
  if (output === null) {
    return null;
  }
  const rows: Omit<ProcessEntry, "inOwnGroup">[] = [];
  for (const line of output.split("\n")) {
    const [, pid, ppid, pgid, started] =
      /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*?)\s*$/.exec(line) ?? [];
    if (
      pid !== undefined &&
      ppid !== undefined &&
      pgid !== undefined &&
      started !== undefined
    ) {
      rows.push({
        pid: Number(pid),
        ppid: Number(ppid),
        pgid: Number(pgid),
        started: `ps:${started.replace(/\s+/g, " ")}`,
      });
    }
  }
  const ownGroup = rows.find((row) => row.pid === process.pid)?.pgid;
  const table = new Map<number, ProcessEntry>(
    rows.map((row) => [
      row.pid,
      Object.freeze({ ...row, inOwnGroup: row.pgid === ownGroup }),
    ]),
  );
  return table.size > 0 ? table : null;
}

function pidList(output: string | null): readonly number[] | null {
  return output === null
    ? null
    : output
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => /^[0-9]+$/.test(line))
        .map(Number);
}

/**
 * The processes in the process group of this process, from `pgrep`, for
 * where `ps` cannot run. A macOS sandbox, such as any `sandbox-exec`
 * profile, refuses to start the setuid `/bin/ps`; `pgrep` has no setuid bit
 * and runs there. `pgrep` prints neither the group nor the
 * start time, so each entry has the group 0 and no start time. A process
 * that left the group, for example with `setsid`, is not in the table. The
 * table needs one `pgrep` run for each process of the group.
 */
function ownGroupProcessTable(): ProcessTable | null {
  const members = pidList(runSystemTool("pgrep", ["-g", "0"], [0, 1]));
  if (members === null) {
    return null;
  }
  const group = [...new Set([process.pid, ...members])];
  const parents = new Map<number, number>([[process.pid, process.ppid]]);
  for (const parent of group) {
    for (const child of pidList(
      runSystemTool("pgrep", ["-P", String(parent)], [0, 1]),
    ) ?? []) {
      parents.set(child, parent);
    }
  }
  return new Map(
    group.map((pid) => [
      pid,
      // A member whose parent is outside the group gets the parent 0.
      Object.freeze({
        pid,
        ppid: parents.get(pid) ?? 0,
        pgid: 0,
        started: null,
        inOwnGroup: true,
      }),
    ]),
  );
}

/**
 * The process table, or null where no process lister can run. Linux reads
 * `/proc`, so it needs no `ps`, as in a slim container. Other Unix systems
 * ask `ps`, and where `ps` cannot run, `pgrep` for the own process group
 * (ownGroupProcessTable).
 */
export function readProcessTable(): ProcessTable | null {
  if (process.platform === "win32") {
    return null;
  }
  return (
    (process.platform === "linux" ? linuxProcessTable() : null) ??
    psProcessTable(runSystemTool("ps", PS_TABLE_ARGS)) ??
    ownGroupProcessTable()
  );
}

/**
 * readProcessTable for a look that must not block this process. It does not
 * ask `pgrep`, which needs one run for each process of the group.
 */
export async function readProcessTableAsync(): Promise<ProcessTable | null> {
  if (process.platform === "win32") {
    return null;
  }
  return (
    (process.platform === "linux" ? linuxProcessTable() : null) ??
    psProcessTable(await runSystemToolAsync("ps", PS_TABLE_ARGS))
  );
}

/** Every process below `root` in `table`. */
export function processDescendants(
  root: number,
  table: ProcessTable,
): ProcessEntry[] {
  const children = new Map<number, ProcessEntry[]>();
  for (const entry of table.values()) {
    const siblings = children.get(entry.ppid);
    if (siblings === undefined) {
      children.set(entry.ppid, [entry]);
    } else {
      siblings.push(entry);
    }
  }
  const found: ProcessEntry[] = [];
  const seen = new Set([root]);
  const pending = [root];
  for (let pid = pending.pop(); pid !== undefined; pid = pending.pop()) {
    for (const child of children.get(pid) ?? []) {
      if (!seen.has(child.pid)) {
        seen.add(child.pid);
        found.push(child);
        pending.push(child.pid);
      }
    }
  }
  return found;
}

/**
 * The entries of an earlier snapshot that still run as the same processes.
 * A process whose parent exited keeps its group and its start time, and a
 * later process that reuses a PID has another start time. A table from
 * `pgrep` has no start times, so there the group alone decides; see
 * sameProcess.
 */
export function stillRunning(
  entries: readonly ProcessEntry[],
  table: ProcessTable,
): ProcessEntry[] {
  return entries.filter((entry) => {
    const now = table.get(entry.pid);
    return now !== undefined && sameProcess(now, entry);
  });
}
