import { spawn, spawnSync, type ChildProcess } from "node:child_process";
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

/** One row of the process table. */
export interface ProcessEntry {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
}

/**
 * The process table, or null where `ps` cannot run. macOS and Linux `ps`
 * accept the same arguments.
 */
export function readProcessTable(): ReadonlyMap<number, ProcessEntry> | null {
  if (process.platform === "win32") {
    return null;
  }
  const result = spawnSync(
    "ps",
    ["-A", "-o", "pid=", "-o", "ppid=", "-o", "pgid="],
    {
      encoding: "utf8",
      env: { PATH: "/bin:/usr/bin" },
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
    },
  );
  if (result.status !== 0 || typeof result.stdout !== "string") {
    return null;
  }
  const table = new Map<number, ProcessEntry>();
  for (const line of result.stdout.split("\n")) {
    const [, pid, ppid, pgid] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line) ?? [];
    if (pid !== undefined && ppid !== undefined && pgid !== undefined) {
      table.set(
        Number(pid),
        Object.freeze({
          pid: Number(pid),
          ppid: Number(ppid),
          pgid: Number(pgid),
        }),
      );
    }
  }
  return table;
}

/** Every process below `root` in `table`. */
export function processDescendants(
  root: number,
  table: ReadonlyMap<number, ProcessEntry>,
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
 * The entries of an earlier snapshot that still run. A process whose parent
 * exited keeps its process group, and a new process that reuses a pid
 * almost never has the same one.
 */
export function stillRunning(
  entries: readonly ProcessEntry[],
  table: ReadonlyMap<number, ProcessEntry>,
): ProcessEntry[] {
  return entries.filter((entry) => table.get(entry.pid)?.pgid === entry.pgid);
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
 * Start a child process that this process owns.
 *
 * The child stays in this process's process group, so a signal to the whole
 * group, such as Ctrl-C in a terminal or a SIGKILL from a job runner, also
 * reaches it and its descendants. `stop` and `forceStop` signal the child and
 * each of its descendants, because a group signal would also hit this
 * process and its parents. A watchdog ends the child's tree when this process
 * ends without cleanup.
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
  child.stdout?.on("data", (chunk: Buffer) => stdout.write(chunk));
  child.stderr?.on("data", (chunk: Buffer) => stderr.write(chunk));
  const watchdog = startWatchdog(pid, request.source, emit);
  let settled = false;
  const exit = new Promise<DevProcessExit>((resolve) => {
    const settle = (result: DevProcessExit): void => {
      if (settled) {
        return;
      }
      settled = true;
      // The child has exited, so its pid can be reused: the watchdog must
      // not signal it any more.
      watchdog?.kill("SIGKILL");
      stdout.end();
      stderr.end();
      resolve(Object.freeze(result));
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
  const running = (): boolean =>
    !settled && child.exitCode === null && child.signalCode === null;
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
  const cleanupMs = request.cleanupMs ?? 3_000;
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
        exit.then(() => true),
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
        await exit;
      }
    },
    forceStop(): void {
      signalTree("SIGKILL", descendants([]));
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
