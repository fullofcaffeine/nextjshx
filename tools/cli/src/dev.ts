import process from "node:process";

import type {
  DevelopmentEvent,
  DevelopmentSession,
  SessionFailure,
} from "@genes-ts/tooling/session";

import { cliFailure } from "./cli-diagnostic.js";
import {
  type CommandRuntime,
  type DevelopmentAdmissionDiagnostic,
  type DevelopmentProject,
} from "./commands.js";
import {
  type DevOutputEmitter,
  type ManagedDevProcess,
  startManagedProcess,
} from "./dev-process.js";
import type { DevelopmentSessionLease } from "./dev-session-lease.js";
import { createNextJsHxDevelopmentSession } from "./development-session.js";
import type { PublicationResult } from "./publisher.js";
import {
  NEXT_VERSION,
  REVIEWED_NEXT_CAPABILITIES,
  reviewedNextSupports,
} from "./toolchain-identities.js";

const NEXT_DEV_BOOLEAN_FLAGS = new Map<string, string>([
  ["--disable-source-maps", "disable-source-maps"],
  ["--experimental-cpu-prof", "experimental-cpu-prof"],
  ["--experimental-https", "experimental-https"],
  [
    "--experimental-next-config-strip-types",
    "experimental-next-config-strip-types",
  ],
  ["--no-server-fast-refresh", "no-server-fast-refresh"],
  ["--turbo", "bundler"],
  ["--turbopack", "bundler"],
  ["--webpack", "bundler"],
]);
const NEXT_DEV_VALUE_FLAGS = new Map<string, string>([
  ["-H", "hostname"],
  ["--hostname", "hostname"],
  ["--experimental-https-ca", "experimental-https-ca"],
  ["--experimental-https-cert", "experimental-https-cert"],
  ["--experimental-https-key", "experimental-https-key"],
  ["-p", "port"],
  ["--port", "port"],
]);

export interface DevCommandOptions {
  readonly start: string;
  readonly configPath?: string;
  readonly nextArgs?: readonly string[];
  readonly commandRuntime?: CommandRuntime;
  readonly emit: DevOutputEmitter;
  readonly runtime?: DevRuntime;
}

export interface DevCommandResult {
  readonly command: "dev";
  readonly projectRoot: string;
  readonly nextArguments: readonly string[];
  readonly exitCode: number;
}

export type DevShutdownSignal = "SIGINT" | "SIGTERM" | "SIGHUP";

export interface DevSignalSource {
  subscribe(handler: (signal: DevShutdownSignal) => void): () => void;
}

export interface DevRuntime {
  /**
   * Claim the project and create its Genes session. The lease tells commands
   * that write generated files that dev owns them; dev releases it after the
   * session closes. `startingPublication` is the plan that dev published
   * first because the ownership manifest recorded no Genes output, for
   * example after `nextjshx clean`.
   */
  createSession(options: DevCommandOptions): Promise<{
    readonly project: DevelopmentProject;
    readonly session: DevelopmentSession<DevelopmentAdmissionDiagnostic>;
    readonly lease: DevelopmentSessionLease;
    readonly startingPublication?: PublicationResult | null;
  }>;
  startNext(
    project: DevelopmentProject,
    args: readonly string[],
    emit: DevOutputEmitter,
  ): ManagedDevProcess;
  readonly signals: DevSignalSource;
}

function usageFailure(message: string, actual: string): never {
  cliFailure(
    "NXHX-CLI-USAGE-0001",
    message,
    "next dev arguments",
    `reviewed Next ${NEXT_VERSION} dev flags after one -- separator`,
    actual,
    "Run nextjshx --help, remove ambiguous input, and retry.",
  );
}

/** Validate without rewriting: the returned argument bytes preserve user order. */
export function validatedNextDevArguments(
  args: readonly string[],
): readonly string[] {
  const seen = new Set<string>();
  let bundler: string | null = null;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] as string;
    if (
      argument === "--experimental-upload-trace" ||
      argument.startsWith("--experimental-upload-trace=")
    ) {
      usageFailure(
        "Development trace upload is disabled because Next reports that it includes sensitive data.",
        argument,
      );
    }
    const equals = argument.indexOf("=");
    const flag = equals === -1 ? argument : argument.slice(0, equals);
    const inlineValue = equals === -1 ? null : argument.slice(equals + 1);
    const booleanKey = NEXT_DEV_BOOLEAN_FLAGS.get(flag);
    if (booleanKey !== undefined) {
      if (inlineValue !== null) {
        usageFailure(
          "A boolean Next dev flag received an unexpected value.",
          argument,
        );
      }
      if (seen.has(flag)) {
        usageFailure("A Next dev flag was provided more than once.", argument);
      }
      if (booleanKey === "bundler") {
        if (bundler !== null) {
          usageFailure(
            "Conflicting Next dev bundlers were requested.",
            `${bundler}, ${argument}`,
          );
        }
        bundler = argument;
      }
      seen.add(flag);
      continue;
    }
    if (flag === "--inspect") {
      if (seen.has("inspect")) {
        usageFailure("--inspect was provided more than once.", argument);
      }
      if (inlineValue !== null && inlineValue.length === 0) {
        usageFailure(
          "--inspect= requires a non-empty host/port value.",
          argument,
        );
      }
      seen.add("inspect");
      if (
        inlineValue === null &&
        args[index + 1] !== undefined &&
        !(args[index + 1] as string).startsWith("-")
      ) {
        index += 1;
      }
      continue;
    }
    const valueKey = NEXT_DEV_VALUE_FLAGS.get(flag);
    if (valueKey !== undefined) {
      const value = inlineValue ?? args[index + 1];
      if (
        value === undefined ||
        value.length === 0 ||
        (inlineValue === null && value.startsWith("-"))
      ) {
        usageFailure(
          `${flag} requires one non-empty value.`,
          value ?? "missing",
        );
      }
      if (seen.has(valueKey)) {
        usageFailure(
          `The ${valueKey} Next dev option was provided more than once.`,
          argument,
        );
      }
      if (valueKey === "port") {
        const port = Number(value);
        if (!Number.isInteger(port) || port < 1 || port > 65_535) {
          usageFailure(
            "Next dev port must be an integer from 1 through 65535.",
            value,
          );
        }
      }
      seen.add(valueKey);
      if (inlineValue === null) {
        index += 1;
      }
      continue;
    }
    usageFailure(
      "Development received an unsupported or positional Next.js argument.",
      argument,
    );
  }
  return Object.freeze([...args]);
}

/**
 * Use webpack for the affected macOS/Next version unless the user explicitly
 * selects a bundler. This keeps Fast Refresh reliable while preserving every
 * explicit Next.js choice.
 */
export function nextDevProcessArguments(
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  nextVersion: string = REVIEWED_NEXT_CAPABILITIES.macosWebpackDevDefault,
): readonly string[] {
  const explicitBundler = args.some(
    (argument) =>
      argument === "--turbo" ||
      argument === "--turbopack" ||
      argument === "--webpack",
  );
  if (
    platform === "darwin" &&
    reviewedNextSupports("macosWebpackDevDefault", nextVersion) &&
    !explicitBundler
  ) {
    return Object.freeze(["--webpack", ...args]);
  }
  return Object.freeze([...args]);
}

function outputLines(
  value: string,
  channel: "stdout" | "stderr",
  emit: DevOutputEmitter,
): void {
  const normalized = value.replaceAll("\r\n", "\n");
  const lines = normalized.split(/[\n\r]/);
  if (lines.at(-1) === "") {
    lines.pop();
  }
  for (const line of lines) {
    emit(Object.freeze({ source: "haxe", channel, line }));
  }
}

function defaultSignalSource(): DevSignalSource {
  return Object.freeze({
    subscribe(handler: (signal: DevShutdownSignal) => void): () => void {
      const interrupt = (): void => handler("SIGINT");
      const terminate = (): void => handler("SIGTERM");
      const hangup = (): void => handler("SIGHUP");
      process.once("SIGINT", interrupt);
      process.once("SIGTERM", terminate);
      process.once("SIGHUP", hangup);
      return () => {
        process.off("SIGINT", interrupt);
        process.off("SIGTERM", terminate);
        process.off("SIGHUP", hangup);
      };
    },
  });
}

function friendly(
  emit: DevOutputEmitter,
  line: string,
  channel: "stdout" | "stderr" = "stdout",
): void {
  emit(Object.freeze({ source: "nextjshx", channel, line }));
}

function defaultRuntime(
  commandRuntime: CommandRuntime | undefined,
): DevRuntime {
  return Object.freeze({
    createSession(options: DevCommandOptions) {
      return createNextJsHxDevelopmentSession({
        start: options.start,
        ...(options.configPath === undefined
          ? {}
          : { configPath: options.configPath }),
        ...(commandRuntime === undefined ? {} : { runtime: commandRuntime }),
      });
    },
    startNext(
      project: DevelopmentProject,
      args: readonly string[],
      emit: DevOutputEmitter,
    ): ManagedDevProcess {
      const processArguments = nextDevProcessArguments(
        args,
        process.platform,
        project.discovery.nextPackage.installedVersion,
      );
      if (processArguments[0] === "--webpack" && args[0] !== "--webpack") {
        friendly(
          emit,
          `Next ${REVIEWED_NEXT_CAPABILITIES.macosWebpackDevDefault} on macOS uses webpack by default here because its file updates are reliable. Pass --turbopack to choose Turbopack.`,
        );
      }
      return startManagedProcess(
        {
          command: project.nextCommand.command,
          args: [
            ...project.nextCommand.argsPrefix,
            "dev",
            ".",
            ...processArguments,
          ],
          cwd: project.projectRoot,
          source: "next",
        },
        emit,
      );
    },
    signals: defaultSignalSource(),
  });
}

function failureText(
  failure: SessionFailure<DevelopmentAdmissionDiagnostic>,
): string {
  const diagnostic = failure.diagnostic;
  if (
    diagnostic.code === "VALIDATION_REJECTED" &&
    "details" in diagnostic &&
    typeof diagnostic.details === "object" &&
    diagnostic.details !== null &&
    !Array.isArray(diagnostic.details)
  ) {
    const details = diagnostic.details as Record<string, unknown>;
    if (
      typeof details.code === "string" &&
      typeof details.message === "string"
    ) {
      const context = Array.isArray(details.details)
        ? details.details.filter(
            (line): line is string => typeof line === "string",
          )
        : [];
      return [`${details.code}: ${details.message}`, ...context].join("\n");
    }
  }
  return `${diagnostic.code}: ${diagnostic.message}`;
}

function reportSessionEvent(
  record: DevelopmentEvent<DevelopmentAdmissionDiagnostic>,
  emit: DevOutputEmitter,
): void {
  const event = record.event;
  if (event.kind === "generation-accepted") {
    const changed =
      event.accepted.files.created.length +
      event.accepted.files.updated.length +
      event.accepted.files.deleted.length;
    friendly(
      emit,
      event.accepted.compilerMode === "external"
        ? `verified existing generation ${event.accepted.generation}; a Haxe error will not remove it`
        : `generation ${event.accepted.generation} ready (${changed} changed ${changed === 1 ? "file" : "files"})`,
    );
    return;
  }
  if (event.kind === "failed") {
    if (event.failure.phase === "compile") {
      outputLines(event.failure.diagnostic.message, "stderr", emit);
      friendly(
        emit,
        event.failure.retained === null
          ? `${event.failure.diagnostic.code}: Haxe build failed. Fix the source and NextJsHx will try again before it starts Next.`
          : `${event.failure.diagnostic.code}: Haxe build failed. Next keeps using the last working generation.`,
        "stderr",
      );
    } else {
      friendly(
        emit,
        `${failureText(event.failure)}. ${
          event.failure.retained === null
            ? "No generated output was published."
            : "Next keeps using the last working generation."
        }`,
        "stderr",
      );
    }
    return;
  }
  if (event.kind === "compiler-lifecycle") {
    if (event.event.kind === "started") {
      friendly(emit, "shared Haxe compiler is ready");
    } else if (event.event.kind === "fallback") {
      friendly(
        emit,
        `The shared Haxe compiler is unavailable (${event.event.reason}). This build will run Haxe directly.`,
        "stderr",
      );
    } else if (event.event.kind === "unexpected-exit") {
      friendly(
        emit,
        "The shared Haxe compiler stopped. The next build will restart it or run Haxe directly.",
        "stderr",
      );
    }
  }
}

function reportStartingPublication(
  publication: PublicationResult,
  emit: DevOutputEmitter,
): void {
  friendly(
    emit,
    "published the current plan first, as nextjshx generate does, because " +
      "the ownership manifest recorded no generated Haxe output (for " +
      `example after nextjshx clean): ${publication.created.length} created, ` +
      `${publication.updated.length} updated, ` +
      `${publication.removed.length} removed`,
  );
}

function signalExitCode(signal: DevShutdownSignal): number {
  return signal === "SIGINT" ? 130 : signal === "SIGHUP" ? 129 : 143;
}

/**
 * Run one Genes development session and one Next development process.
 *
 * Genes owns Haxe watching, rebuild ordering, the shared compiler process, and
 * safe generated-file updates. NextJsHx checks each candidate as a real Next
 * application before it lets Next use those files.
 */
export async function runDevCommand(
  options: DevCommandOptions,
): Promise<DevCommandResult> {
  const nextArguments = validatedNextDevArguments(options.nextArgs ?? []);
  const runtime = options.runtime ?? defaultRuntime(options.commandRuntime);
  let project: DevelopmentProject | null = null;
  let session: DevelopmentSession<DevelopmentAdmissionDiagnostic> | null = null;
  let lease: DevelopmentSessionLease | null = null;
  let next: ManagedDevProcess | null = null;
  let receivedSignal: DevShutdownSignal | null = null;
  let shuttingDown = false;
  let unsubscribeSession = (): void => undefined;

  let resolveSignal: ((signal: DevShutdownSignal) => void) | null = null;
  const signalPromise = new Promise<DevShutdownSignal>((resolve) => {
    resolveSignal = resolve;
  });
  const unsubscribeSignal = runtime.signals.subscribe((signal) => {
    if (receivedSignal === null) {
      receivedSignal = signal;
      resolveSignal?.(signal);
    }
  });

  let resolveFatal: ((error: Error) => void) | null = null;
  const fatalPromise = new Promise<Error>((resolve) => {
    resolveFatal = resolve;
  });

  const projectRoot = (): string => project?.projectRoot ?? options.start;
  const resultForSignal = (signal: DevShutdownSignal): DevCommandResult =>
    Object.freeze({
      command: "dev",
      projectRoot: projectRoot(),
      nextArguments,
      exitCode: signalExitCode(signal),
    });

  const cleanup = async (stopNext: boolean): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    try {
      await Promise.all([
        stopNext ? (next?.stop() ?? Promise.resolve()) : Promise.resolve(),
        session?.close() ?? Promise.resolve(),
      ]);
    } finally {
      // Only now has the session stopped writing generated files.
      lease?.release();
    }
    friendly(options.emit, "development processes stopped");
  };

  const forceExit = (): void => {
    next?.forceStop();
  };
  process.once("exit", forceExit);

  try {
    const created = await runtime.createSession(options);
    project = created.project;
    session = created.session;
    lease = created.lease;
    const startingPublication = created.startingPublication ?? null;
    if (startingPublication !== null) {
      reportStartingPublication(startingPublication, options.emit);
    }
    unsubscribeSession = session.subscribe((record) => {
      reportSessionEvent(record, options.emit);
      if (record.event.kind === "failed" && !record.event.failure.recoverable) {
        resolveFatal?.(new Error(failureText(record.event.failure)));
      } else if (record.event.kind === "closed" && !shuttingDown) {
        resolveFatal?.(
          new Error("the Genes development session stopped unexpectedly"),
        );
      }
    });

    const started = await Promise.race([
      session.start().then(
        () => ({ kind: "started" as const }),
        (error: unknown) => ({
          kind: "fatal" as const,
          error:
            error instanceof Error
              ? error
              : new Error("the development session could not start"),
        }),
      ),
      signalPromise.then((signal) => ({ kind: "signal" as const, signal })),
      fatalPromise.then((error) => ({ kind: "fatal" as const, error })),
    ]);
    if (started.kind === "signal") {
      friendly(
        options.emit,
        `received ${started.signal}; stopping development processes`,
      );
      await cleanup(false);
      return resultForSignal(started.signal);
    }
    if (started.kind === "fatal") {
      await cleanup(false);
      cliFailure(
        "NXHX-CLI-DEV-0010",
        "Development cannot start because no working generated application is available.",
        projectRoot(),
        "a successful Haxe generation or an exact verified earlier generation",
        started.error.message,
        "Fix the reported source or setup error, then run dev again.",
      );
    }

    const startup = await Promise.race([
      session.firstAccepted.then(
        () => ({ kind: "accepted" as const }),
        (error: unknown) => ({
          kind: "fatal" as const,
          error:
            error instanceof Error
              ? error
              : new Error("the first generation failed"),
        }),
      ),
      signalPromise.then((signal) => ({ kind: "signal" as const, signal })),
      fatalPromise.then((error) => ({ kind: "fatal" as const, error })),
    ]);

    if (startup.kind === "signal") {
      friendly(
        options.emit,
        `received ${startup.signal}; stopping development processes`,
      );
      await cleanup(false);
      return resultForSignal(startup.signal);
    }
    if (startup.kind === "fatal") {
      await cleanup(false);
      cliFailure(
        "NXHX-CLI-DEV-0010",
        "Development cannot start because no working generated application is available.",
        projectRoot(),
        "a successful Haxe generation or an exact verified earlier generation",
        startup.error.message,
        "Fix the reported source or setup error, then run dev again.",
      );
    }

    next = runtime.startNext(project, nextArguments, options.emit);
    friendly(
      options.emit,
      `Next dev started with pid ${next.pid}. Next owns live page updates.`,
    );

    const terminal = await Promise.race([
      next.exit.then((result) => ({ kind: "next" as const, result })),
      signalPromise.then((signal) => ({ kind: "signal" as const, signal })),
      fatalPromise.then((error) => ({ kind: "fatal" as const, error })),
    ]);
    if (terminal.kind === "signal") {
      friendly(
        options.emit,
        `received ${terminal.signal}; stopping development processes`,
      );
      await cleanup(true);
      return resultForSignal(terminal.signal);
    }
    if (terminal.kind === "fatal") {
      await cleanup(true);
      cliFailure(
        "NXHX-CLI-DEV-0010",
        "Development stopped because the generated application can no longer be updated safely.",
        projectRoot(),
        "a recoverable source error or a safe accepted generation",
        terminal.error.message,
        "Fix the reported setup or filesystem problem, then run dev again.",
      );
    }

    await cleanup(false);
    friendly(
      options.emit,
      `Next dev exited ${terminal.result.code}`,
      terminal.result.code === 0 ? "stdout" : "stderr",
    );
    return Object.freeze({
      command: "dev",
      projectRoot: projectRoot(),
      nextArguments,
      exitCode: terminal.result.code,
    });
  } finally {
    unsubscribeSession();
    unsubscribeSignal();
    process.off("exit", forceExit);
    if (!shuttingDown) {
      await cleanup(true);
    }
  }
}
