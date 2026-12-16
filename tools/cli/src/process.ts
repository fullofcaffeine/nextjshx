import { spawnSync } from "node:child_process";
import {
  closeSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { cliFailure } from "./cli-diagnostic.js";

export interface ProcessRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * Text that the process reads from its standard input.
   *
   * runProcess writes this text to a temporary file and gives the process
   * that file as its standard input, never a pipe. On macOS a process
   * sometimes never saw the end of text that spawnSync wrote to a pipe, and
   * waited forever (nxhx-s8y.1.127). A file always ends.
   *
   * The process can exit before it reads all of this text, as git does
   * outside a repository. Its exit status and output are then still the
   * result. This is also true for an exit status of 0, so the result does
   * not prove that the process read all of the input. A caller that sends
   * input must check that the output answers all of it. Setup does this: it
   * accepts the output of git check-ignore only when it has one record for
   * each probe.
   */
  readonly input?: string;
  readonly source: "git" | "haxe" | "next" | "next-build" | "tsc";
}

export interface ProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type ProcessRunner = (request: ProcessRequest) => ProcessResult;

export const runProcess: ProcessRunner = (request) => {
  if (request.input === undefined) {
    // Without input, the process reads the empty null device.
    return spawnProcess(request, "ignore");
  }
  // The folder is new and private to this user, and runProcess removes it
  // after the process exits.
  const folder = mkdtempSync(path.join(os.tmpdir(), "nextjshx-process-input-"));
  try {
    const file = path.join(folder, "input");
    writeFileSync(file, request.input, "utf8");
    const stdin = openSync(file, "r");
    try {
      return spawnProcess(request, stdin);
    } finally {
      closeSync(stdin);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

// `stdin` is "ignore" or the descriptor of an open regular file.
function spawnProcess(
  request: ProcessRequest,
  stdin: "ignore" | number,
): ProcessResult {
  const result = spawnSync(request.command, [...request.args], {
    cwd: request.cwd,
    encoding: "utf8",
    env: { ...process.env, ...request.env, NO_COLOR: "1" },
    maxBuffer: 16 * 1024 * 1024,
    shell: false,
    stdio: [stdin, "pipe", "pipe"],
  });
  if (result.error !== undefined) {
    cliFailure(
      "NXHX-CLI-PROCESS-0002",
      `Cannot start the ${request.source} process.`,
      request.source,
      "an installed executable launched without a shell",
      `${(result.error as NodeJS.ErrnoException).code ?? "process error"}: ` +
        `${request.source} executable unavailable`,
      `Install the configured ${request.source} toolchain and retry from the application package.`,
    );
  }
  return Object.freeze({
    exitCode: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  });
}

export function processOutput(result: ProcessResult): string {
  return `${result.stdout}${result.stderr}`.trim();
}
