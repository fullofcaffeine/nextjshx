import { spawnSync } from "node:child_process";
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
   * The process can exit before it reads all of this text, as git does
   * outside a repository. runProcess then still returns the exit status and
   * the output as the result, because they are complete. This is also true
   * for an exit status of 0, so the result does not prove that the process
   * read all of the input. A caller that sends input must check that the
   * output answers all of it. Setup does this: it accepts the output of git
   * check-ignore only when it has one record for each probe.
   *
   * A request with input has a time limit of INPUT_TIME_LIMIT_MS unless it
   * sets timeoutMs.
   */
  readonly input?: string;
  /**
   * How long the process may run. runProcess then stops it with SIGKILL and
   * fails with NXHX-CLI-PROCESS-0002. Without input and without this
   * setting, the process has no time limit.
   */
  readonly timeoutMs?: number;
  readonly source: "git" | "haxe" | "next" | "next-build" | "react-lint" | "tsc";
}

/**
 * The default time limit for a process that reads input. On macOS a
 * process sometimes never saw the end of input that spawnSync wrote to its
 * pipe, and waited forever (nxhx-s8y.1.127). The git probe of setup takes
 * milliseconds, so one minute is a generous limit.
 */
const INPUT_TIME_LIMIT_MS = 60_000;

export interface ProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type ProcessRunner = (request: ProcessRequest) => ProcessResult;

export const runProcess: ProcessRunner = (request) => {
  const timeoutMs =
    request.timeoutMs ??
    (request.input === undefined ? undefined : INPUT_TIME_LIMIT_MS);
  const result = spawnSync(request.command, [...request.args], {
    cwd: request.cwd,
    encoding: "utf8",
    env: { ...process.env, ...request.env, NO_COLOR: "1" },
    ...(request.input === undefined ? {} : { input: request.input }),
    // spawnSync enforces the limit itself, also while it blocks Node.
    ...(timeoutMs === undefined
      ? {}
      : { timeout: timeoutMs, killSignal: "SIGKILL" as const }),
    maxBuffer: 16 * 1024 * 1024,
    shell: false,
  });
  if (
    timeoutMs !== undefined &&
    result.error !== undefined &&
    "code" in result.error &&
    result.error.code === "ETIMEDOUT"
  ) {
    // Only the base name of the command: its folder is a machine path.
    const limit = formatLimit(timeoutMs);
    cliFailure(
      "NXHX-CLI-PROCESS-0002",
      `The ${request.source} process did not finish within ${limit}.`,
      request.source,
      `a ${request.source} process that finishes within ${limit}`,
      `ETIMEDOUT: ${path.basename(request.command)} was stopped after waiting ${limit}`,
      `Check that ${request.source} runs on its own from the application package, then retry.`,
    );
  }
  // EPIPE: the process started and exited before it read all of its input,
  // as git does outside a repository. Its exit status and output are
  // complete, so they are the result. On a busy Linux machine this happens
  // even with a short input.
  const exitedBeforeReading =
    result.error !== undefined &&
    "code" in result.error &&
    result.error.code === "EPIPE" &&
    result.status !== null;
  if (result.error !== undefined && !exitedBeforeReading) {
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
};

// 60000 becomes "60 s", and 500 becomes "500 ms".
function formatLimit(milliseconds: number): string {
  return milliseconds % 1000 === 0
    ? `${milliseconds / 1000} s`
    : `${milliseconds} ms`;
}

export function processOutput(result: ProcessResult): string {
  return `${result.stdout}${result.stderr}`.trim();
}
