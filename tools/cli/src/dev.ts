import path from "node:path";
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
  skippedEmptyHaxeSource,
} from "./commands.js";
import {
  type CompilerWatchdog,
  watchSessionCompiler,
} from "./dev-compiler-watchdog.js";
import {
  type DevOutputEmitter,
  type ManagedDevProcess,
  type ManagedProcessRequest,
  startManagedProcess,
  watchProcessTree,
} from "./dev-process.js";
import type { DevelopmentSessionLease } from "./dev-session-lease.js";
import { createNextJsHxDevelopmentSession } from "./development-session.js";
import type { PublicationResult, RecoveryResult } from "./publisher.js";
import { NEXT_VERSION } from "./toolchain-identities.js";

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
  /**
   * Print every Genes session event with its time, for example each input
   * change that the watcher saw and each build start. The CLI sets this when
   * NEXTJSHX_DEV_DEBUG=1. It changes no behavior.
   */
  readonly debugEvents?: boolean;
}

/** The environment variable that turns on `debugEvents` for `nextjshx dev`. */
export const DEV_DEBUG_ENVIRONMENT_VARIABLE = "NEXTJSHX_DEV_DEBUG";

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
   * example after `nextjshx clean`, or the Genes output folder was missing
   * or empty. `recovery` says whether dev first rolled
   * back or finished an interrupted publication. `handedOverExactTree` is
   * true when the ownership manifest recorded every live generated file, so
   * dev gave Genes an exact record of the tree.
   */
  createSession(options: DevCommandOptions): Promise<{
    readonly project: DevelopmentProject;
    readonly session: DevelopmentSession<DevelopmentAdmissionDiagnostic>;
    readonly lease: DevelopmentSessionLease;
    readonly startingPublication?: PublicationResult | null;
    readonly recovery?: RecoveryResult;
    readonly handedOverExactTree?: boolean;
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
 * The `next dev` process for validated Next arguments. NextJsHx adds no
 * bundler flag, on any platform, so Next's own default (Turbopack) applies, as
 * it does for `nextjshx build`. Pass `-- --webpack` to choose webpack.
 */
export function nextDevProcessRequest(
  project: Pick<DevelopmentProject, "nextCommand" | "projectRoot">,
  args: readonly string[],
): ManagedProcessRequest {
  return Object.freeze({
    command: project.nextCommand.command,
    args: Object.freeze([
      ...project.nextCommand.argsPrefix,
      "dev",
      ".",
      ...args,
    ]),
    cwd: project.projectRoot,
    source: "next",
  });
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

/**
 * How long dev keeps its signal handlers after the first stop signal. A
 * signal to the process group of `npm run dev`, or of the helper that runs
 * the styled examples, reaches dev, and npm or the helper then passes one
 * more copy on to dev, within milliseconds. Without a handler, that copy
 * would end dev at once, before its cleanup releases the project lease.
 * A signal after this time ends dev at once, with the default action, so a
 * second Ctrl-C still stops a cleanup that hangs.
 */
const FORWARDED_SIGNAL_MS = 2_000;

/** The process's stop signals; see FORWARDED_SIGNAL_MS. */
export function processSignalSource(): DevSignalSource {
  return Object.freeze({
    subscribe(handler: (signal: DevShutdownSignal) => void): () => void {
      const signals: readonly DevShutdownSignal[] = [
        "SIGINT",
        "SIGTERM",
        "SIGHUP",
      ];
      let expiry: NodeJS.Timeout | undefined;
      const listeners = signals.map(
        (signal) =>
          [
            signal,
            (): void => {
              if (expiry === undefined) {
                expiry = setTimeout(unsubscribe, FORWARDED_SIGNAL_MS);
                // The timer does not keep dev running.
                expiry.unref();
              }
              handler(signal);
            },
          ] as const,
      );
      function unsubscribe(): void {
        clearTimeout(expiry);
        for (const [signal, listener] of listeners) {
          process.off(signal, listener);
        }
      }
      for (const [signal, listener] of listeners) {
        process.on(signal, listener);
      }
      return unsubscribe;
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
      return startManagedProcess(nextDevProcessRequest(project, args), emit);
    },
    signals: processSignalSource(),
  });
}

/** The NextJsHx diagnostic of a candidate that the dev validator refused. */
function rejectedCandidate(
  failure: SessionFailure<DevelopmentAdmissionDiagnostic>,
): Readonly<{
  code: string;
  message: string;
  context: readonly string[];
}> | null {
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
      return Object.freeze({
        code: details.code,
        message: details.message,
        context: Object.freeze(context),
      });
    }
  }
  return null;
}

function failureText(
  failure: SessionFailure<DevelopmentAdmissionDiagnostic>,
): string {
  const rejected = rejectedCandidate(failure);
  if (rejected !== null) {
    return [`${rejected.code}: ${rejected.message}`, ...rejected.context].join(
      "\n",
    );
  }
  return `${failure.diagnostic.code}: ${failure.diagnostic.message}`;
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
    // A save can leave a Haxe file empty for a moment. That build is skipped,
    // not failed, and the write that follows starts the next one. The note
    // goes to stdout because usually nothing is wrong; it also says what to
    // do when the file stays empty, for example a new empty file.
    const emptySource = event.failure.recoverable
      ? skippedEmptyHaxeSource(
          rejectedCandidate(event.failure)?.message ??
            event.failure.diagnostic.message,
        )
      : null;
    if (emptySource !== null) {
      friendly(
        emit,
        `${emptySource} is empty, for example while an editor saves it, so ` +
          "dev skipped this build. dev builds again when the file changes" +
          (event.failure.retained === null
            ? ", then starts Next."
            : "; Next keeps using the last working generation.") +
          " If the file stays empty, write its module or delete the file.",
      );
      return;
    }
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

/**
 * One line for one Genes session event, for NEXTJSHX_DEV_DEBUG=1. It starts
 * with the time at which Genes recorded the event, so a reader can measure
 * how long each step took, for example from an input change to its build.
 */
export function debugEventLine(
  record: DevelopmentEvent<DevelopmentAdmissionDiagnostic>,
): string {
  const event = record.event;
  const facts: string[] = [];
  switch (event.kind) {
    case "state":
      facts.push(`state=${event.state.kind}`);
      if (event.state.kind === "building") {
        facts.push(`revision=${event.state.revision}`);
      }
      break;
    case "inputs-changed":
      facts.push(`revision=${event.revision}`, `paths=${event.paths.join(",")}`);
      break;
    case "build-started":
      facts.push(`revision=${event.revision}`);
      break;
    case "candidate-generated":
      facts.push(`revision=${event.revision}`);
      break;
    case "candidate-superseded":
      facts.push(
        `revision=${event.revision}`,
        `newest=${event.newestRevision}`,
      );
      break;
    case "generation-accepted":
      facts.push(
        `generation=${event.accepted.generation}`,
        `revision=${event.accepted.revision}`,
      );
      break;
    case "failed":
      facts.push(
        `phase=${event.failure.phase}`,
        `revision=${event.failure.revision ?? "none"}`,
        `code=${event.failure.diagnostic.code}`,
      );
      break;
    case "compiler-lifecycle":
      facts.push(`compiler=${event.event.kind}`);
      break;
    case "closed":
      break;
  }
  return [
    "debug",
    new Date(record.at).toISOString(),
    `#${record.sequence}`,
    event.kind,
    ...facts,
  ].join(" ");
}

function reportStartingPublication(
  publication: PublicationResult,
  emit: DevOutputEmitter,
): void {
  friendly(
    emit,
    "published the current plan first, as nextjshx generate does, because " +
      "the ownership manifest recorded no generated Haxe output, or that " +
      "output was missing (for example after nextjshx clean): " +
      `${publication.created.length} created, ` +
      `${publication.updated.length} updated, ` +
      `${publication.removed.length} removed`,
  );
}

function reportRecovery(
  recovery: RecoveryResult,
  emit: DevOutputEmitter,
): void {
  if (recovery.action === "none") {
    return;
  }
  const transaction =
    recovery.transactionId === null ? "" : ` ${recovery.transactionId}`;
  friendly(
    emit,
    recovery.action === "rolled-back"
      ? `rolled back the interrupted publication${transaction} before it ` +
          "started: the generated files are again the ones from before it"
      : `finished the interrupted publication${transaction} before it ` +
          "started: every file of it was already written",
  );
}

/**
 * Why the Genes session refused the existing tree when it started. Genes
 * reports each cause as SESSION_RECOVERY_FAILED in its startup recovery
 * phase, so only its message tells them apart:
 *
 * - `stale-record`: the record of the last dev session in `.genes` does not
 *   fit the live generated files.
 * - `no-record`: no dev session record exists, and dev could not give Genes
 *   an exact record either, because the ownership manifest does not list the
 *   live tree exactly.
 * - `changed-while-starting`: no dev session record exists, so dev gave
 *   Genes an exact record of the tree, and the tree changed after dev
 *   checked it and before Genes compared the two. Only that order of events
 *   gives these messages: dev builds its record from the live files.
 * - `other`: any other recovery failure, for example a damaged record, a
 *   lock, or a file that Genes cannot read.
 */
type GenesRecoveryCause =
  | "stale-record"
  | "no-record"
  | "changed-while-starting"
  | "other";

/**
 * The messages of the pinned genes-ts tooling (dist/session: runtime.js,
 * existing-generation.js, and prepared-files.js) that tell the causes apart.
 * The CLI tests check each pattern against the Error messages in that dist,
 * so a new pin that rewords one of them fails there.
 */
export const GENES_RECOVERY_MESSAGES = Object.freeze({
  "stale-record": Object.freeze([
    /^the accepted existing Genes output changed$/,
    /^existing generation import differs at /,
    /^existing generation import names a different supplemental file set$/,
    /^accepted supplemental file changed: /,
  ]),
  "no-record": Object.freeze([
    /^existing Genes output has no session marker\b/,
  ]),
  "changed-while-starting": Object.freeze([
    /^existing generation import has no live Genes output$/,
    /^existing generation import names a different Genes file set$/,
    /^existing Genes output changed: /,
    /^existing generation file changed: /,
  ]),
}) satisfies Readonly<
  Record<Exclude<GenesRecoveryCause, "other">, readonly RegExp[]>
>;

function genesRecoveryCause(
  failure: SessionFailure<DevelopmentAdmissionDiagnostic>,
): GenesRecoveryCause | null {
  if (
    failure.phase !== "recovery" ||
    failure.revision !== null ||
    failure.diagnostic.code !== "SESSION_RECOVERY_FAILED"
  ) {
    return null;
  }
  const message = failure.diagnostic.message;
  for (const cause of [
    "no-record",
    "stale-record",
    "changed-while-starting",
  ] as const) {
    const patterns: readonly RegExp[] = GENES_RECOVERY_MESSAGES[cause];
    if (patterns.some((pattern) => pattern.test(message))) {
      return cause;
    }
  }
  return "other";
}

/**
 * Stop with the cause and the fix of a Genes recovery failure. The pinned
 * Genes tooling has no way yet for a host to hand over a tree that another
 * publisher wrote after its last record. Deleting its records is safe here:
 * no dev runs, and the ownership manifest records the live tree exactly (or
 * generate makes it do so), so Genes takes the tree over from that exact
 * record, as after a first generate.
 */
function genesRecoveryFailure(
  cause: GenesRecoveryCause,
  project: DevelopmentProject,
  actual: string,
  handedOverExactTree: boolean,
): never {
  const genesFolder = path.join(project.projectRoot, ".genes");
  const restart =
    "every nextjshx dev for this project, delete the .genes folder " +
    "(it holds only the locks and records of the dev session), " +
    (handedOverExactTree ? "" : "run nextjshx generate, ") +
    "then run nextjshx dev again.";
  if (cause === "stale-record") {
    cliFailure(
      "NXHX-CLI-DEV-0010",
      "Development cannot start because the Genes session records do not match the generated tree.",
      genesFolder,
      "Genes session records that describe the live generated tree",
      actual,
      (handedOverExactTree
        ? "A command other than dev, such as generate, typecheck, build, or " +
          "clean, probably published this tree after the last dev session, " +
          "and the pinned genes-ts tooling cannot take over a tree that " +
          "another command published. "
        : "The generated files changed after the last dev session, and the " +
          "ownership manifest does not list them exactly either, for " +
          "example after a hand edit or an interrupted Haxe build. ") +
        `Stop ${restart}`,
    );
  }
  if (cause === "no-record") {
    cliFailure(
      "NXHX-CLI-DEV-0010",
      "Development cannot start because no record lists the generated tree exactly.",
      project.manifestPath,
      "an ownership manifest that lists every live generated file",
      actual,
      "The generated files differ from the list in the ownership manifest, " +
        "for example after a hand edit or an interrupted Haxe build, and no " +
        "dev session has recorded them. Run nextjshx generate, which " +
        "rebuilds the generated files and records each of them, then run " +
        "nextjshx dev again. If generate stops, follow its resolution first.",
    );
  }
  if (cause === "changed-while-starting") {
    // dev's own check finds the same change when it comes before that
    // check ("A verified generated file changed while dev started").
    cliFailure(
      "NXHX-CLI-DEV-0010",
      "Development cannot start because the generated files changed while it started.",
      project.projectRoot,
      "the generated files that dev checked, unchanged until the Genes session takes them over",
      actual,
      "Another process changed the generated files after dev checked them " +
        "and before the Genes session took them over, for example a " +
        "command in another terminal, an editor, or a file sync tool. Stop " +
        "it, run nextjshx generate, then run nextjshx dev again.",
    );
  }
  cliFailure(
    "NXHX-CLI-DEV-0010",
    "Development cannot start because the Genes session could not recover its own state.",
    genesFolder,
    "readable Genes session records and locks",
    actual,
    "Fix the problem that the Genes failure names, for example a file " +
      "permission, then run nextjshx dev again. If it names a record or a " +
      "lock of the dev session, for example a damaged accepted-generation " +
      `marker, stop ${restart}`,
  );
}

/**
 * Let Node run the handlers of signals that arrived while this process was
 * blocked. dev's first publication runs a synchronous Haxe build, and
 * Ctrl-C during it reaches Haxe and dev at once: Haxe fails, but Node reads
 * the signal of dev only in the poll phase of a later event-loop turn. Two
 * check-phase turns always contain one poll phase that starts after now.
 */
async function deliverPendingSignals(): Promise<void> {
  for (let turn = 0; turn < 2; turn += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function signalExitCode(signal: DevShutdownSignal): number {
  return signal === "SIGINT" ? 130 : signal === "SIGHUP" ? 129 : 143;
}

interface FatalStop {
  readonly message: string;
  readonly failure: SessionFailure<DevelopmentAdmissionDiagnostic> | null;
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
  let compilerWatchdog: CompilerWatchdog | null = null;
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

  // A closure sets the signal, so read it through a function: the compiler
  // would otherwise keep the value that it saw before an await.
  const pendingSignal = (): DevShutdownSignal | null => receivedSignal;

  let resolveFatal: ((fatal: FatalStop) => void) | null = null;
  const fatalPromise = new Promise<FatalStop>((resolve) => {
    resolveFatal = resolve;
  });
  let handedOverExactTree = false;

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
      // The closed session has stopped its Haxe compiler.
      compilerWatchdog?.stop();
      // Only now has the session stopped writing generated files.
      lease?.release();
    }
    friendly(options.emit, "development processes stopped");
  };

  const stopForSignal = async (
    signal: DevShutdownSignal,
    stopNext: boolean,
  ): Promise<DevCommandResult> => {
    friendly(
      options.emit,
      `received ${signal}; stopping development processes`,
    );
    await cleanup(stopNext);
    return resultForSignal(signal);
  };

  const startupFailure = async (fatal: FatalStop): Promise<never> => {
    await cleanup(false);
    const cause =
      fatal.failure === null ? null : genesRecoveryCause(fatal.failure);
    if (cause !== null && project !== null) {
      genesRecoveryFailure(cause, project, fatal.message, handedOverExactTree);
    }
    cliFailure(
      "NXHX-CLI-DEV-0010",
      "Development cannot start because no working generated application is available.",
      projectRoot(),
      "a successful Haxe generation or an exact verified earlier generation",
      fatal.message,
      "Fix the reported source or setup error, then run dev again.",
    );
  };

  const forceExit = (): void => {
    next?.forceStop();
  };
  process.once("exit", forceExit);

  try {
    let created: Awaited<ReturnType<DevRuntime["createSession"]>>;
    try {
      created = await runtime.createSession(options);
    } catch (error) {
      // A signal during session creation wins over the failure that it
      // caused: Ctrl-C reaches the Haxe build of dev's first publication
      // too, and that build then fails before the publisher writes
      // anything. createSession has already released the project lease.
      await deliverPendingSignals();
      const signal = pendingSignal();
      if (signal !== null) {
        return await stopForSignal(signal, false);
      }
      throw error;
    }
    project = created.project;
    session = created.session;
    lease = created.lease;
    handedOverExactTree = created.handedOverExactTree ?? false;
    if (created.recovery !== undefined) {
      reportRecovery(created.recovery, options.emit);
    }
    const startingPublication = created.startingPublication ?? null;
    if (startingPublication !== null) {
      reportStartingPublication(startingPublication, options.emit);
    }
    await deliverPendingSignals();
    const signalDuringCreation = pendingSignal();
    if (signalDuringCreation !== null) {
      return await stopForSignal(signalDuringCreation, false);
    }
    // A watchdog ends the session's Haxe compiler if dev ends without
    // cleanup, for example by a SIGKILL to dev alone (nxhx-s8y.1.133).
    const watchdog = watchSessionCompiler(created.project.projectRoot, (pid) =>
      watchProcessTree(pid, "haxe", options.emit),
    );
    compilerWatchdog = watchdog;
    unsubscribeSession = session.subscribe((record) => {
      if (options.debugEvents === true) {
        friendly(options.emit, debugEventLine(record));
      }
      if (record.event.kind === "compiler-lifecycle") {
        void watchdog.observe(record.event.event);
      }
      reportSessionEvent(record, options.emit);
      if (record.event.kind === "failed" && !record.event.failure.recoverable) {
        resolveFatal?.(
          Object.freeze({
            message: failureText(record.event.failure),
            failure: record.event.failure,
          }),
        );
      } else if (record.event.kind === "closed" && !shuttingDown) {
        resolveFatal?.(
          Object.freeze({
            message: "the Genes development session stopped unexpectedly",
            failure: null,
          }),
        );
      }
    });

    const started = await Promise.race([
      session.start().then(
        () => ({ kind: "started" as const }),
        (error: unknown) => ({
          kind: "fatal" as const,
          fatal: Object.freeze({
            message:
              error instanceof Error
                ? error.message
                : "the development session could not start",
            failure: null,
          }),
        }),
      ),
      signalPromise.then((signal) => ({ kind: "signal" as const, signal })),
      fatalPromise.then((fatal) => ({ kind: "fatal" as const, fatal })),
    ]);
    if (started.kind === "signal") {
      return await stopForSignal(started.signal, false);
    }
    if (started.kind === "fatal") {
      return await startupFailure(started.fatal);
    }

    const startup = await Promise.race([
      session.firstAccepted.then(
        () => ({ kind: "accepted" as const }),
        (error: unknown) => ({
          kind: "fatal" as const,
          fatal: Object.freeze({
            message:
              error instanceof Error
                ? error.message
                : "the first generation failed",
            failure: null,
          }),
        }),
      ),
      signalPromise.then((signal) => ({ kind: "signal" as const, signal })),
      fatalPromise.then((fatal) => ({ kind: "fatal" as const, fatal })),
    ]);

    if (startup.kind === "signal") {
      return await stopForSignal(startup.signal, false);
    }
    if (startup.kind === "fatal") {
      return await startupFailure(startup.fatal);
    }

    next = runtime.startNext(project, nextArguments, options.emit);
    friendly(
      options.emit,
      `Next dev started with pid ${next.pid}. Next owns live page updates.`,
    );

    const terminal = await Promise.race([
      next.exit.then((result) => ({ kind: "next" as const, result })),
      signalPromise.then((signal) => ({ kind: "signal" as const, signal })),
      fatalPromise.then((fatal) => ({ kind: "fatal" as const, fatal })),
    ]);
    if (terminal.kind === "signal") {
      return await stopForSignal(terminal.signal, true);
    }
    if (terminal.kind === "fatal") {
      await cleanup(true);
      cliFailure(
        "NXHX-CLI-DEV-0010",
        "Development stopped because the generated application can no longer be updated safely.",
        projectRoot(),
        "a recoverable source error or a safe accepted generation",
        terminal.fatal.message,
        "Fix the reported setup or filesystem problem, then run dev again.",
      );
    }
    // Ctrl-C reaches Next and dev at once, and Next then exits 0. When the
    // signal and the exit of Next both wait while dev is busy, for example
    // while it accepts a generation, Node on macOS reports the exit first and
    // runs the signal handler of dev in a later poll phase. Then dev exited 0
    // instead of 130 (nxhx-s8y.1.136).
    await deliverPendingSignals();
    const signalWithNextExit = pendingSignal();
    if (signalWithNextExit !== null) {
      return await stopForSignal(signalWithNextExit, false);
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
