import { spawnSync } from "node:child_process";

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
  const result = spawnSync(request.command, [...request.args], {
    cwd: request.cwd,
    encoding: "utf8",
    env: { ...process.env, ...request.env, NO_COLOR: "1" },
    ...(request.input === undefined ? {} : { input: request.input }),
    maxBuffer: 16 * 1024 * 1024,
    shell: false,
  });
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

export function processOutput(result: ProcessResult): string {
  return `${result.stdout}${result.stderr}`.trim();
}
