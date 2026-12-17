import { spawn, type ChildProcess } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { ToolCommand } from "./commands.js";
import {
  type ProcessEntry,
  type ProcessTable,
  processDescendants,
  processIsRunning,
  readProcessTable,
  readProcessTableAsync,
  sameProcess,
  stillRunning,
} from "./process-identity.js";

export type DevOutputSource = "haxe" | "nextjshx" | "next" | "tsc";
export type DevOutputChannel = "stdout" | "stderr";

export interface DevOutputEvent {
  readonly source: DevOutputSource;
  readonly channel: DevOutputChannel;
  readonly line: string;
}

export type DevOutputEmitter = (event: DevOutputEvent) => void;

export interface DevProcessExit {
  readonly code: number;
  readonly signal: NodeJS.Signals | null;
}

export interface ManagedDevProcess {
  readonly pid: number;
  readonly exit: Promise<DevProcessExit>;
  stop(): Promise<void>;
  forceStop(): void;
}

export interface ManagedProcessRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly source: "haxe" | "next";
  readonly cleanupMs?: number;
}

class LineEmitter {
  readonly #source: "haxe" | "next";
  readonly #channel: DevOutputChannel;
  readonly #emit: DevOutputEmitter;
  #pending = "";

  constructor(
    source: "haxe" | "next",
    channel: DevOutputChannel,
    emit: DevOutputEmitter,
  ) {
    this.#source = source;
    this.#channel = channel;
    this.#emit = emit;
  }

  write(chunk: Buffer): void {
    const normalized = `${this.#pending}${chunk.toString("utf8")}`.replaceAll(
      "\r\n",
      "\n",
    );
    const lines = normalized.split(/[\n\r]/);
    this.#pending = lines.pop() ?? "";
    for (const line of lines) {
      this.#emit(
        Object.freeze({ source: this.#source, channel: this.#channel, line }),
      );
    }
  }

  end(): void {
    if (this.#pending.length > 0) {
      this.#emit(
        Object.freeze({
          source: this.#source,
          channel: this.#channel,
          line: this.#pending,
        }),
      );
      this.#pending = "";
    }
  }
}

function exitCode(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) {
    return code;
  }
  return signal === "SIGINT"
    ? 130
    : signal === "SIGHUP"
      ? 129
      : signal === "SIGTERM"
        ? 143
        : 1;
}

/** Signal a process that may have exited or may not be ours to signal. */
export function signalQuietly(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (
      typeof error !== "object" ||
      error === null ||
      !("code" in error) ||
      (error.code !== "ESRCH" && error.code !== "EPERM")
    ) {
      throw error;
    }
  }
}

/**
 * Ends processes from a process table: SIGTERM to each, up to `graceMs` for
 * them to exit, then SIGKILL to each that still runs as the same process.
 * Without a process table at the end, it sends no SIGKILL.
 */
export async function endProcesses(
  entries: readonly ProcessEntry[],
  graceMs: number,
): Promise<void> {
  for (const entry of entries) {
    signalQuietly(entry.pid, "SIGTERM");
  }
  const deadline = Date.now() + graceMs;
  while (
    Date.now() < deadline &&
    entries.some((entry) => processIsRunning(entry.pid))
  ) {
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  const after = readProcessTable();
  for (const entry of after === null ? [] : stillRunning(entries, after)) {
    signalQuietly(entry.pid, "SIGKILL");
  }
}

/**
 * The process tree of the watchdog's child that the watchdog may end, from
 * the table `table` that it reads after dev ended, or null when `target` is
 * no longer that child. `started` is the table from when the watchdog
 * started, right after the child.
 *
 * The child joined dev's process group, as the watchdog did, and keeps the
 * start time that it had in `started`. A process that reused the pid after
 * the child exited has another group or start time; see sameProcess for a
 * table from `pgrep`.
 */
export function abandonedTree(
  target: number,
  started: ProcessTable | null,
  table: ProcessTable,
  self: number = process.pid,
): ProcessEntry[] | null {
  const own = table.get(self);
  const root = table.get(target);
  const first = started?.get(target);
  if (
    own === undefined ||
    root === undefined ||
    root.pgid !== own.pgid ||
    (first !== undefined && !sameProcess(root, first))
  ) {
    return null;
  }
  return [root, ...processDescendants(target, table)];
}

// How long after the child's output this process looks at the child's
// descendants; a burst of output gives one look.
const LOOK_DELAY_MS = 500;

const WATCHDOG_ENTRY = fileURLToPath(
  new URL("./dev-process-watchdog.js", import.meta.url),
);

/**
 * Start the watchdog that ends the child's process tree if this process ends
 * without cleanup, for example by SIGKILL. The caller kills it after the
 * child exits. It is not started on Windows.
 */
function startWatchdog(
  pid: number,
  source: string,
  emit: DevOutputEmitter,
): ChildProcess | null {
  if (process.platform === "win32") {
    return null;
  }
  // The root folder: the watchdog holds no project folder open.
  const watchdog = spawn(process.execPath, [WATCHDOG_ENTRY, String(pid)], {
    cwd: "/",
    shell: false,
    stdio: ["pipe", "ignore", "ignore"],
  });
  watchdog.once("error", (error) => {
    emit(
      Object.freeze({
        source: "nextjshx",
        channel: "stderr",
        line: `cannot watch ${source} for an abrupt end of nextjshx: ${error.message}`,
      }),
    );
  });
  // Neither the watchdog nor its pipe keeps this process running.
  watchdog.unref();
  if (watchdog.stdin instanceof net.Socket) {
    watchdog.stdin.unref();
  }
  return watchdog;
}

/**
 * Start a watchdog that ends the process tree of `pid`, a child of this
 * process that another module started, if this process ends without
 * cleanup. Call the returned function as soon as that child has exited, so
 * that the watchdog never outlives it for long; the watchdog also checks
 * that the pid still names the same process before it signals it. Nothing
 * is started on Windows.
 */
export function watchProcessTree(
  pid: number,
  source: string,
  emit: DevOutputEmitter,
): () => void {
  const watchdog = startWatchdog(pid, source, emit);
  return () => {
    watchdog?.kill("SIGKILL");
  };
}

/**
 * Start a child process that this process owns.
 *
 * The child stays in this process's process group, so a signal to the whole
 * group, such as Ctrl-C in a terminal or a SIGKILL from a job runner, also
 * reaches it and its descendants. `stop` and `forceStop` signal the child and
 * each of its descendants, because a group signal would also hit this
 * process and its parents. A watchdog ends the child's tree when this process
 * ends without cleanup.
 *
 * When the child dies alone, for example by a SIGKILL to `next dev` only,
 * its descendants, such as Next's server, lose their parent, and a look at
 * the process table then cannot find them. So this process looks at the
 * child's descendants after each burst of the child's output, such as the
 * line that Next's server prints when it is ready. When the child exits, the
 * processes of the last look that still run as the same processes are ended
 * before `exit` settles.
 */
export function startManagedProcess(
  request: ManagedProcessRequest,
  emit: DevOutputEmitter,
): ManagedDevProcess {
  const child = spawn(request.command, [...request.args], {
    cwd: request.cwd,
    env: {
      ...process.env,
      ...request.env,
      NEXT_TELEMETRY_DISABLED: "1",
      NO_COLOR: "1",
    },
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (child.pid === undefined) {
    // A failed spawn reports its error asynchronously even though the missing
    // pid is observable synchronously. Consume that event before rejecting the
    // start so it cannot become an uncaught process-level error.
    child.once("error", () => undefined);
    throw new Error(`cannot start ${request.source}: child process has no pid`);
  }
  const pid = child.pid;
  const stdout = new LineEmitter(request.source, "stdout", emit);
  const stderr = new LineEmitter(request.source, "stderr", emit);
  const watchdog = startWatchdog(pid, request.source, emit);
  const cleanupMs = request.cleanupMs ?? 3_000;
  let settled = false;
  const running = (): boolean =>
    !settled && child.exitCode === null && child.signalCode === null;
  // The child's descendants at the last look, which follows the child's
  // output. One look runs at a time, and output during a look asks for one
  // more.
  let seen: readonly ProcessEntry[] = [];
  let looking = false;
  let lookAgain = false;
  const look = (): void => {
    if (!running()) {
      return;
    }
    if (looking) {
      lookAgain = true;
      return;
    }
    looking = true;
    const timer = setTimeout(() => {
      void readProcessTableAsync()
        .then((table) => {
          if (table !== null && table.has(pid) && running()) {
            seen = processDescendants(pid, table);
          }
        })
        .catch(() => undefined)
        .finally(() => {
          looking = false;
          if (lookAgain) {
            lookAgain = false;
            look();
          }
        });
    }, LOOK_DELAY_MS);
    // A pending look does not keep this process running.
    timer.unref();
  };
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout.write(chunk);
    look();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr.write(chunk);
    look();
  });
  // The processes of the last look that the child left behind.
  const endLeftovers = async (): Promise<void> => {
    const table = seen.length === 0 ? null : readProcessTable();
    const left = table === null ? [] : stillRunning(seen, table);
    if (left.length > 0) {
      await endProcesses(left, cleanupMs);
    }
  };
  // The child has exited; `exit` settles later, after endLeftovers.
  let markExited = (): void => undefined;
  const exited = new Promise<void>((resolve) => {
    markExited = resolve;
  });
  const exit = new Promise<DevProcessExit>((resolve) => {
    const settle = (result: DevProcessExit): void => {
      if (settled) {
        return;
      }
      settled = true;
      markExited();
      // The child has exited, so its pid can be reused: the watchdog must
      // not signal it any more.
      watchdog?.kill("SIGKILL");
      stdout.end();
      stderr.end();
      const done = (): void => resolve(Object.freeze(result));
      void endLeftovers().then(done, done);
    };
    child.once("error", (error) => {
      emit(
        Object.freeze({
          source: request.source,
          channel: "stderr",
          line: `cannot start process: ${error.message}`,
        }),
      );
      settle({ code: 1, signal: null });
    });
    child.once("exit", (code, signal) => {
      settle({ code: exitCode(code, signal), signal });
    });
  });
  // The child's descendants now, and those of an earlier snapshot that still
  // run after the child has exited and left them to init.
  const descendants = (earlier: readonly ProcessEntry[]): ProcessEntry[] => {
    const table = readProcessTable();
    if (table === null) {
      return [];
    }
    const current = running() ? processDescendants(pid, table) : [];
    const known = new Set(current.map((entry) => entry.pid));
    return [
      ...current,
      ...stillRunning(earlier, table).filter((entry) => !known.has(entry.pid)),
    ];
  };
  const signalTree = (
    signal: NodeJS.Signals,
    tree: readonly ProcessEntry[],
  ): void => {
    if (running()) {
      if (process.platform === "win32") {
        child.kill(signal);
      } else {
        signalQuietly(pid, signal);
      }
    }
    for (const entry of tree) {
      signalQuietly(entry.pid, signal);
    }
  };
  return Object.freeze({
    pid,
    exit,
    async stop(): Promise<void> {
      if (!running()) {
        await exit;
        return;
      }
      const tree = descendants([]);
      signalTree("SIGTERM", tree);
      let cleanupTimer: NodeJS.Timeout | null = null;
      const completed = await Promise.race([
        exited.then(() => true),
        new Promise<false>((resolve) => {
          cleanupTimer = setTimeout(() => resolve(false), cleanupMs);
        }),
      ]);
      if (cleanupTimer !== null) {
        clearTimeout(cleanupTimer);
      }
      const left = descendants(tree);
      if (!completed || left.length > 0) {
        signalTree("SIGKILL", left);
      }
      await exit;
    },
    forceStop(): void {
      signalTree("SIGKILL", descendants(seen));
    },
  });
}

function executableOnPath(command: string, cwd: string): string | null {
  const candidates: string[] = [];
  if (path.isAbsolute(command)) {
    candidates.push(command);
  } else if (
    command.includes(path.sep) ||
    (path.sep === "\\" && command.includes("/"))
  ) {
    candidates.push(path.resolve(cwd, command));
  } else {
    const extensions =
      process.platform === "win32"
        ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")
        : [""];
    for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
      if (directory.length === 0) {
        continue;
      }
      for (const extension of extensions) {
        candidates.push(path.join(directory, `${command}${extension}`));
      }
    }
  }
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      const resolved = realpathSync.native(candidate);
      if (lstatSync(resolved).isFile()) {
        return resolved;
      }
    } catch {
      // Continue through the caller's trusted PATH in order.
    }
  }
  return null;
}

function nodeHaxeShim(file: string): boolean {
  try {
    const prefix = readFileSync(file).subarray(0, 8_192).toString("utf8");
    const segments = file.split(path.sep);
    const nodeBin = segments.some(
      (segment, index) =>
        segment === "node_modules" && segments[index + 1] === ".bin",
    );
    return (
      nodeBin ||
      prefix.startsWith("#!/usr/bin/env node") ||
      prefix.includes("haxeshim")
    );
  } catch {
    return false;
  }
}

function nearestHaxerc(cwd: string): string | null {
  let current = path.resolve(cwd);
  while (true) {
    const candidate = path.join(current, ".haxerc");
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function nativeHaxeFromProject(cwd: string): string | null {
  const haxerc = nearestHaxerc(cwd);
  if (haxerc === null) {
    return null;
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(readFileSync(haxerc, "utf8"));
  } catch {
    return null;
  }
  if (
    typeof decoded !== "object" ||
    decoded === null ||
    Array.isArray(decoded)
  ) {
    return null;
  }
  const record = decoded as Record<string, unknown>;
  if (
    typeof record.version !== "string" ||
    !/^[A-Za-z0-9._+-]+$/.test(record.version)
  ) {
    return null;
  }
  const home = os.homedir();
  for (const base of [path.join(home, "haxe"), path.join(home, ".haxe")]) {
    for (const name of process.platform === "win32"
      ? ["haxe.exe", "haxe"]
      : ["haxe"]) {
      const candidate = path.join(base, "versions", record.version, name);
      try {
        const stats = lstatSync(candidate);
        if (stats.isSymbolicLink() || !stats.isFile()) {
          continue;
        }
        accessSync(candidate, constants.X_OK);
        const resolved = realpathSync.native(candidate);
        if (!nodeHaxeShim(resolved)) {
          return resolved;
        }
      } catch {
        // Try the next reviewed Lix/Haxe installation convention.
      }
    }
  }
  return null;
}

/**
 * Resolve the real Haxe compiler behind a project command or Lix Node shim.
 *
 * Genes DevelopmentSession needs the native executable so it can own one
 * private `--wait` server. Returning an absolute path also prevents a later
 * PATH change from silently selecting a different compiler.
 */
export function resolveNativeHaxeCommand(
  command: ToolCommand,
  cwd: string,
): ToolCommand {
  const executable = executableOnPath(command.command, cwd);
  if (executable === null) {
    throw new Error(
      `cannot resolve the Haxe command on PATH: ${command.command}`,
    );
  }
  if (!nodeHaxeShim(executable)) {
    return Object.freeze({
      command: executable,
      argsPrefix: Object.freeze([...command.argsPrefix]),
    });
  }
  if (command.argsPrefix.length > 0) {
    throw new Error(
      "cannot safely translate a Haxe Node shim with custom prefix arguments to server mode",
    );
  }
  const native = nativeHaxeFromProject(cwd);
  if (native === null) {
    throw new Error(
      "the Haxe command is a Node shim and no real compiler binary matches the nearest .haxerc",
    );
  }
  return Object.freeze({ command: native, argsPrefix: Object.freeze([]) });
}
