#!/usr/bin/env node

import { realpathSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { cliFailure } from "./cli-diagnostic.js";
import {
  DEV_DEBUG_ENVIRONMENT_VARIABLE,
  type DevCommandOptions,
  type DevCommandResult,
  runDevCommand,
} from "./dev.js";
import {
  type BoundariesCommandResult,
  type BuildCommandResult,
  type CleanCommandResult,
  type CommandRuntime,
  type DoctorCommandResult,
  type GenerateCommandResult,
  type OwnershipTransferCommandResult,
  NEXTJSHX_VERSION,
  type RoutesCommandResult,
  type TypecheckCommandResult,
  commandErrorJson,
  runBuildCommand,
  runCleanCommand,
  runBoundariesCommand,
  runDoctorCommand,
  runGenerateCommand,
  runOwnershipTransferCommand,
  runRoutesCommand,
  runTypecheckCommand,
} from "./commands.js";
import {
  type InitCommandResult,
  runInitCommand,
} from "./init.js";
import {
  OwnershipDiagnosticError,
  type OwnershipMismatch,
} from "./ownership-diagnostic.js";
import {
  type ProfileCommandOperation,
  type ProfileCommandResult,
  type ProfileSelection,
  parseProfileSelection,
  runProfileCommand,
} from "./profile.js";

const USAGE = `NextJsHx ${NEXTJSHX_VERSION}

Usage:
  nextjshx setup [--json] [--typed-routes]
  nextjshx init [--json] [--typed-routes] # deprecated alias
  nextjshx generate [--json] [--no-check] [--config <path>]
  nextjshx clean [--json] [--config <path>]
  nextjshx adopt <path> [--json] [--config <path>]
  nextjshx adopt --all [--json] [--config <path>]
  nextjshx release <path> [--json] [--config <path>]
  nextjshx repair <path> [--json] [--config <path>]
  nextjshx typecheck [--json] [--config <path>]
  nextjshx routes [--json] [--check] [--config <path>]
  nextjshx boundaries [--json] [--config <path>]
  nextjshx profile <show|list|validate> [--json] [--config <path>]
  nextjshx profile diff --to <language/intent> [--json] [--config <path>]
  nextjshx doctor [--json] [--config <path>]
  nextjshx build [--json] [--config <path>] [-- <Next build flags>]
  nextjshx dev [--config <path>] [-- <Next dev flags>]
  nextjshx --help
  nextjshx --version

Commands:
  setup      Configure application intent and synthesize the owned Haxe toolchain.
  init       Deprecated alias for setup.
  generate   Compile Haxe and transactionally publish owned adapters.
  clean      Transactionally remove only the complete verified ownership set.
  adopt      Claim one byte-identical native adapter requested by the Haxe plan;
             --all claims every one, e.g. committed adapters in a fresh clone,
             and accepts pulled adapter changes that equal the Haxe plan.
  release    Leave one verified adapter in place while dropping its ownership.
  repair     Restore one missing or modified owned adapter from the Haxe plan.
  typecheck  Compile Haxe, publish the current adapters as generate --no-check
             does, then run Next route typegen, strict TypeScript,
             and the React Hooks lint.
  routes     Report Haxe/native routes, ownership, parameters, and optional parity.
  boundaries Explain Haxe-known boundaries and available Next client artifacts.
  profile    Report configured output policy, maturity, and capability gaps.
  doctor     Inspect the pinned toolchain and fail-closed project state.
  build      Run the complete production build and verify fresh owned output.
  dev        Watch Haxe and run one Next development server with native Fast Refresh.
`;

type CommandName =
  | "setup"
  | "init"
  | "generate"
  | "clean"
  | "adopt"
  | "release"
  | "repair"
  | "typecheck"
  | "routes"
  | "boundaries"
  | "profile"
  | "doctor"
  | "build"
  | "dev";

export type DevCommandRunner = (
  options: DevCommandOptions,
) => Promise<DevCommandResult>;

export interface CliIo {
  readonly cwd?: string;
  readonly stdout?: (value: string) => void;
  readonly stderr?: (value: string) => void;
}

interface ParsedArguments {
  readonly command: CommandName;
  readonly json: boolean;
  readonly configPath?: string;
  readonly noCheck: boolean;
  readonly check: boolean;
  readonly typedRoutes: boolean;
  readonly profileOperation?: ProfileCommandOperation;
  readonly profileTarget?: ProfileSelection;
  readonly nextArgs: readonly string[];
  readonly path?: string;
  readonly all: boolean;
}

function usageFailure(message: string, actual: string): never {
  cliFailure(
    "NXHX-CLI-USAGE-0001",
    message,
    "command line",
    "one documented command and only its documented flags",
    actual,
    "Run nextjshx --help and correct the invocation.",
  );
}

function requiredTransferPath(
  value: string | undefined,
  all: boolean,
): string | null {
  if (all) {
    return null;
  }
  if (value === undefined) {
    usageFailure("An ownership-transfer path is required.", "missing");
  }
  return value;
}

function requiredProfileOperation(
  value: ProfileCommandOperation | undefined,
): ProfileCommandOperation {
  if (value === undefined) {
    usageFailure("A profile operation is required.", "missing");
  }
  return value;
}

function parseArguments(
  args: readonly string[],
): ParsedArguments | "help" | "version" {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    return "help";
  }
  if (args.length === 1 && (args[0] === "--version" || args[0] === "-v")) {
    return "version";
  }
  const command = args[0];
  if (
    command !== "setup" &&
    command !== "init" &&
    command !== "generate" &&
    command !== "clean" &&
    command !== "adopt" &&
    command !== "release" &&
    command !== "repair" &&
    command !== "typecheck" &&
    command !== "routes" &&
    command !== "boundaries" &&
    command !== "profile" &&
    command !== "doctor" &&
    command !== "build" &&
    command !== "dev"
  ) {
    usageFailure(
      "A supported NextJsHx command is required.",
      command ?? "missing",
    );
  }

  let json = false;
  let noCheck = false;
  let check = false;
  let typedRoutes = false;
  let all = false;
  let configPath: string | undefined;
  const nextArgs: string[] = [];
  let transferPath: string | undefined;
  let profileOperation: ProfileCommandOperation | undefined;
  let profileTarget: ProfileSelection | undefined;
  for (let index = 1; index < args.length; index += 1) {
    const argument = args[index] as string;
    if (argument === "--") {
      if (command !== "build" && command !== "dev") {
        usageFailure(
          "Only build and dev accept a Next.js argument separator.",
          argument,
        );
      }
      nextArgs.push(...args.slice(index + 1));
      break;
    }
    switch (argument) {
      case "--json":
        if (json || command === "dev") {
          usageFailure(
            command === "dev"
              ? "The long-running dev stream does not support --json."
              : "--json was provided more than once.",
            argument,
          );
        }
        json = true;
        break;
      case "--no-check":
        if (command !== "generate" || noCheck) {
          usageFailure(
            "--no-check is accepted once and only by generate.",
            argument,
          );
        }
        noCheck = true;
        break;
      case "--check":
        if (command !== "routes" || check) {
          usageFailure(
            "--check is accepted once and only by routes.",
            argument,
          );
        }
        check = true;
        break;
      case "--typed-routes":
        if ((command !== "setup" && command !== "init") || typedRoutes) {
          usageFailure(
            "--typed-routes is accepted once and only by setup.",
            argument,
          );
        }
        typedRoutes = true;
        break;
      case "--all":
        if (command !== "adopt" || all || transferPath !== undefined) {
          usageFailure(
            "--all is accepted once, only by adopt, and never with a path.",
            argument,
          );
        }
        all = true;
        break;
      case "--config": {
        if (command === "setup" || command === "init") {
          usageFailure(
            "setup discovers the target package and does not accept --config.",
            argument,
          );
        }
        const value = args[index + 1];
        if (
          configPath !== undefined ||
          value === undefined ||
          value.length === 0 ||
          value.startsWith("-")
        ) {
          usageFailure(
            "--config requires one path value and may appear once.",
            value ?? "missing",
          );
        }
        configPath = value;
        index += 1;
        break;
      }
      case "--to": {
        const value = args[index + 1];
        if (
          command !== "profile" ||
          profileTarget !== undefined ||
          value === undefined ||
          value.length === 0 ||
          value.startsWith("-")
        ) {
          usageFailure(
            "--to requires one language/intent value and may appear once only on profile diff.",
            value ?? "missing",
          );
        }
        profileTarget = parseProfileSelection(value);
        index += 1;
        break;
      }
      case "--help":
      case "-h":
        usageFailure(
          "Command help is available through nextjshx --help.",
          argument,
        );
      default:
        if (command === "build") {
          nextArgs.push(argument);
        } else if (
          (command === "adopt" ||
            command === "release" ||
            command === "repair") &&
          transferPath === undefined &&
          !all &&
          !argument.startsWith("-")
        ) {
          transferPath = argument;
        } else if (
          command === "profile" &&
          profileOperation === undefined &&
          (argument === "show" ||
            argument === "list" ||
            argument === "validate" ||
            argument === "diff")
        ) {
          profileOperation = argument;
        } else {
          usageFailure("The command contains an unknown argument.", argument);
        }
    }
  }
  if (
    (command === "adopt" ||
      command === "release" ||
      command === "repair") &&
    transferPath === undefined &&
    !all
  ) {
    usageFailure(
      command === "adopt"
        ? "adopt requires one generated adapter path or --all."
        : `${command} requires one generated adapter path.`,
      "missing",
    );
  }
  if (command === "profile" && profileOperation === undefined) {
    usageFailure(
      "profile requires one operation: show, list, validate, or diff.",
      "missing",
    );
  }
  if (
    command === "profile" &&
    ((profileOperation === "diff" && profileTarget === undefined) ||
      (profileOperation !== "diff" && profileTarget !== undefined))
  ) {
    usageFailure(
      "--to is required exactly once by profile diff and rejected by other profile operations.",
      profileOperation ?? "missing",
    );
  }
  return Object.freeze({
    command,
    json,
    ...(configPath === undefined ? {} : { configPath }),
    noCheck,
    check,
    typedRoutes,
    ...(profileOperation === undefined ? {} : { profileOperation }),
    ...(profileTarget === undefined ? {} : { profileTarget }),
    nextArgs: Object.freeze(nextArgs),
    ...(transferPath === undefined ? {} : { path: transferPath }),
    all,
  });
}

/**
 * The command that `runCli` runs for `args`, found by the argument parser of
 * the CLI, or undefined when the CLI prints its help or version or rejects
 * the arguments. Only the first argument names the command, so a flag
 * before it, as in `nextjshx --verbose dev`, is a usage error.
 */
export function cliCommand(
  args: readonly string[],
): CommandName | undefined {
  try {
    const parsed = parseArguments(args);
    return parsed === "help" || parsed === "version"
      ? undefined
      : parsed.command;
  } catch {
    // runCli reports the same failure; it runs no command.
    return undefined;
  }
}

function linesForChanges(
  changes: Readonly<
    Record<"create" | "update" | "unchanged" | "remove", readonly string[]>
  >,
): readonly string[] {
  const lines: string[] = [];
  for (const disposition of [
    "create",
    "update",
    "unchanged",
    "remove",
  ] as const) {
    lines.push(`${disposition} (${changes[disposition].length})`);
    lines.push(...changes[disposition].map((file) => `  ${file}`));
  }
  return lines;
}

function humanGenerate(result: GenerateCommandResult): string {
  return [
    `generate: ${result.publication.action}`,
    `project: ${result.projectRoot}`,
    `recovery: ${result.recovery.action}`,
    ...linesForChanges({
      create: result.publication.created,
      update: result.publication.updated,
      unchanged: result.publication.unchanged,
      remove: result.publication.removed,
    }),
    `blocked (${result.blocked.length})`,
    ...result.blocked.map((file) => `  ${file}`),
    `validation: ${result.validation}`,
  ].join("\n");
}

function humanInit(result: InitCommandResult): string {
  const lines = [
    `${result.command}: ${result.action}`,
    `project: ${result.projectRoot}`,
    `package manager: ${result.packageManager}`,
    `app root: ${result.appRoot}`,
    `typed routes: ${result.typedRoutes}`,
    "files:",
    ...result.files.map(
      (file) => `  ${file.action} ${file.path} — ${file.reason}`,
    ),
    "package scripts:",
  ];
  for (const script of result.scripts) {
    lines.push(
      `  ${script.action} ${script.name}: ${script.previous === null ? "(absent)" : script.previous} -> ${script.proposed}`,
    );
  }
  lines.push("next:");
  lines.push(...result.followUp.map((command) => `  ${command}`));
  return lines.join("\n");
}

function humanClean(result: CleanCommandResult): string {
  return [
    `clean: ${result.action}`,
    `project: ${result.projectRoot}`,
    `recovery: ${result.recovery.action}`,
    `removed (${result.removed.length})`,
    ...result.removed.map((file) => `  ${file}`),
    `ownership manifest: ${result.retainedManifest ? "retained empty" : "absent"}`,
  ].join("\n");
}

function humanOwnershipTransfer(result: OwnershipTransferCommandResult): string {
  if (result.path === null) {
    return [
      `${result.command} --all: ${result.publication.action}`,
      `project: ${result.projectRoot}`,
      `recovery: ${result.recovery.action}`,
      `adopted (${result.publication.adopted.length})`,
      ...result.publication.adopted.map((file) => `  ${file}`),
      ...linesForChanges({
        create: result.publication.created,
        update: result.publication.updated,
        unchanged: result.publication.unchanged,
        remove: result.publication.removed,
      }),
      `validation: ${result.validation}`,
    ].join("\n");
  }
  return [
    `${result.command}: ${result.publication.action}`,
    `project: ${result.projectRoot}`,
    `path: ${result.path}`,
    `recovery: ${result.recovery.action}`,
    `validation: ${result.validation}`,
  ].join("\n");
}

function humanTypecheck(result: TypecheckCommandResult): string {
  return [
    "typecheck: passed",
    `project: ${result.projectRoot}`,
    `recovery: ${result.recovery.action}`,
    `publication: ${
      result.publication.action === "published"
        ? "published (as generate --no-check), then checked"
        : "unchanged"
    }`,
    ...linesForChanges({
      create: result.publication.created,
      update: result.publication.updated,
      unchanged: result.publication.unchanged,
      remove: result.publication.removed,
    }),
    `next typegen: ${result.nextTypegen}`,
    `strict TypeScript: ${result.typescript}`,
    `React Hooks lint: ${result.reactLint}`,
  ].join("\n");
}

function humanRoutes(result: RoutesCommandResult): string {
  const lines = [
    `routes: ${result.routes.length}`,
    `project: ${result.projectRoot}`,
    `recovery: ${result.recovery.action}`,
  ];
  for (const route of result.routes) {
    const parameters =
      route.parameters.length === 0
        ? "none"
        : route.parameters
            .map((parameter) => `${parameter.name}:${parameter.kind}`)
            .join(",");
    const slots =
      route.parallelSlots.length === 0 ? "none" : route.parallelSlots.join(",");
    const interception =
      route.interception === null
        ? "none"
        : `${route.interception.marker}:${route.interception.interceptingPath}->${route.interception.interceptedPath}`;
    lines.push(
      `${route.publicPattern} | ${route.origin} | ${route.kind} | ${route.filesystemPath} | ` +
        `topology=${route.topology} | slots=${slots} | interception=${interception} | ` +
        `params=${parameters} | ownership=${route.ownership} | parity=${route.parity}`,
    );
  }
  return lines.join("\n");
}

function humanBoundaries(result: BoundariesCommandResult): string {
  const lines = [
    `boundaries: ${result.boundaries.length}`,
    `project: ${result.projectRoot}`,
    `evidence: Haxe ${result.evidence.haxe}; Next ${result.evidence.next}`,
  ];
  for (const boundary of result.boundaries) {
    lines.push(
      `${boundary.owner} | ${boundary.classification} | ` +
        `${boundary.generatedTarget ?? "no generated adapter"} | ` +
        `${boundary.source.file}:${boundary.source.startLine}:${boundary.source.startCharacter}`,
    );
    lines.push(
      `  props: ${boundary.propsContract ?? "not a component boundary"}`,
    );
    lines.push(`  dependencies (${boundary.dependencies.length})`);
    for (const dependency of boundary.dependencies) {
      lines.push(
        `    ${dependency.moduleName} | ${dependency.classification} | ` +
          `${dependency.position.file}:${dependency.position.startLine}:${dependency.position.startCharacter}`,
      );
    }
    lines.push(`  refs (${boundary.references.length})`);
    for (const reference of boundary.references) {
      lines.push(
        `    ${reference.kind} ${reference.targetOwner}.${reference.targetField} -> ` +
          `${reference.targetPath} | ` +
          `${reference.position.file}:${reference.position.startLine}:${reference.position.startCharacter}`,
      );
    }
    lines.push(
      `  Next artifacts: ${boundary.nextArtifacts.evidence}` +
        (boundary.nextArtifacts.bytes === null
          ? ""
          : ` | ${boundary.nextArtifacts.bytes} bytes | ${boundary.nextArtifacts.chunks.length} chunks`),
    );
    lines.push(`    ${boundary.nextArtifacts.reason}`);
    for (const chunk of boundary.nextArtifacts.chunks) {
      lines.push(`    ${chunk}`);
    }
    for (const warning of boundary.warnings) {
      lines.push(
        `  [WARN] ${warning.code}: ${warning.actual} ${warning.unit} exceeds ` +
          `${warning.budget}; ${warning.remediation}`,
      );
    }
  }
  return lines.join("\n");
}

function humanDoctor(result: DoctorCommandResult): string {
  const lines = [
    `doctor: ${result.ok ? "healthy" : "failed"}`,
    `project: ${result.projectRoot}`,
  ];
  for (const check of result.checks) {
    lines.push(
      `[${check.status.toUpperCase()}] ${check.code} ${check.subject}: ${check.actual}`,
    );
    if (check.status !== "pass" && check.status !== "info") {
      lines.push(`  resolution: ${check.resolution}`);
    }
  }
  return lines.join("\n");
}

function humanProfile(result: ProfileCommandResult): string {
  const lines = [
    `profile ${result.operation}: ${result.qualified ? "qualified" : "not qualified"}`,
    `project: ${result.projectRoot}`,
    `selected: ${result.profile.language}/${result.profile.intent}`,
    `profile version: ${result.profile.profileVersion}`,
    `maturity: ${result.maturity}`,
    `fingerprint: ${result.fingerprint}`,
    `unsupported capabilities (${result.unsupportedCapabilities.length})`,
    ...result.unsupportedCapabilities.map((capability) => `  ${capability}`),
    `migration: ${result.migration === null ? "none" : `schema ${result.migration.fromSchemaVersion}->${result.migration.toSchemaVersion}`}`,
  ];
  if (result.operation === "list") {
    lines.push(`cells (${result.cells.length})`);
    for (const cell of result.cells) {
      lines.push(
        `  ${cell.language}/${cell.intent} | ${cell.maturity} | ` +
          `${cell.unsupportedCapabilities.length} unsupported`,
      );
    }
  }
  if (result.comparison !== null) {
    lines.push(
      `target: ${result.comparison.profile.language}/${result.comparison.profile.intent}`,
      `target profile version: ${result.comparison.profile.profileVersion}`,
      `target maturity: ${result.comparison.maturity}`,
      `target qualified: ${result.comparison.qualified ? "yes" : "no"}`,
      `target fingerprint: ${result.comparison.fingerprint}`,
      `policy changes (${result.comparison.changes.length})`,
      ...result.comparison.changes.map(
        (change) => `  ${change.field}: ${change.from} -> ${change.to}`,
      ),
      `compiler defines added (${result.comparison.compilerDefinesAdded.length})`,
      ...result.comparison.compilerDefinesAdded.map((define) => `  ${define}`),
      `compiler defines removed (${result.comparison.compilerDefinesRemoved.length})`,
      ...result.comparison.compilerDefinesRemoved.map(
        (define) => `  ${define}`,
      ),
      `target unsupported capabilities (${result.comparison.unsupportedCapabilities.length})`,
      ...result.comparison.unsupportedCapabilities.map(
        (capability) => `  ${capability}`,
      ),
    );
  }
  return lines.join("\n");
}

function humanBuild(result: BuildCommandResult): string {
  const summary = [
    "build: passed",
    `project: ${result.projectRoot}`,
    `doctor: ${result.doctor}`,
    `cleaned generated entries: ${result.cleanedGeneratedEntries}`,
    `fresh generated entries: ${result.generatedEntries}`,
    `generation: ${result.generation.publication.action}`,
    `next build: ${result.nextBuild}`,
    `verified outputs: ${result.verifiedOutputs}`,
    `manifest generation: ${result.manifestGeneration}`,
    `next arguments: ${result.nextArguments.length === 0 ? "none" : result.nextArguments.join(" ")}`,
  ].join("\n");
  return result.nextOutput.length === 0
    ? summary
    : `${result.nextOutput}\n\n${summary}`;
}

function machineResult(
  result:
    | InitCommandResult
    | BuildCommandResult
    | CleanCommandResult
    | OwnershipTransferCommandResult
    | GenerateCommandResult
    | TypecheckCommandResult
    | RoutesCommandResult
    | BoundariesCommandResult
    | ProfileCommandResult
    | DoctorCommandResult,
): unknown {
  if (result.command !== "build") {
    return result;
  }
  const { nextOutput: _nextOutput, ...bounded } = result;
  return bounded;
}

function humanError(error: unknown): string {
  const decoded = commandErrorJson(error);
  if (
    typeof decoded !== "object" ||
    decoded === null ||
    Array.isArray(decoded)
  ) {
    return "NXHX-CLI-PROCESS-0002: unknown command failure";
  }
  const diagnostic = decoded as Record<string, unknown>;
  const lines = [`${String(diagnostic.code)}: ${String(diagnostic.message)}`];
  for (const key of [
    "target",
    "subject",
    "source",
    "expected",
    "actual",
    "resolution",
  ] as const) {
    if (typeof diagnostic[key] === "string") {
      lines.push(`${key}: ${diagnostic[key]}`);
    }
  }
  const mismatches = ownershipMismatches(error);
  if (mismatches.length > 1) {
    lines.push(
      `mismatches (${mismatches.length})`,
      ...mismatches.flatMap((mismatch) => [
        `  ${mismatch.target} (${mismatch.code})`,
        `    expected: ${mismatch.expected}`,
        `    actual: ${mismatch.actual}`,
      ]),
    );
  }
  if (typeof diagnostic.docs === "string") {
    lines.push(`docs: ${diagnostic.docs}`);
  }
  return lines.join("\n");
}

/** The files that `adopt --all` could not accept, or none. */
function ownershipMismatches(error: unknown): readonly OwnershipMismatch[] {
  return error instanceof OwnershipDiagnosticError
    ? (error.diagnostic.mismatches ?? [])
    : [];
}

function blockedOutputs(
  error: unknown,
  decoded: unknown,
  command: string | undefined,
): readonly string[] {
  if (
    (command !== "generate" &&
      command !== "clean" &&
      command !== "adopt" &&
      command !== "release" &&
      command !== "repair" &&
      command !== "build") ||
    typeof decoded !== "object" ||
    decoded === null ||
    Array.isArray(decoded)
  ) {
    return Object.freeze([]);
  }
  const mismatches = ownershipMismatches(error);
  if (mismatches.length > 0) {
    return Object.freeze(mismatches.map((mismatch) => mismatch.target));
  }
  const diagnostic = decoded as Record<string, unknown>;
  return typeof diagnostic.code === "string" &&
    diagnostic.code.startsWith("NXHX-OWNERSHIP-") &&
    typeof diagnostic.target === "string"
    ? Object.freeze([diagnostic.target])
    : Object.freeze([]);
}

/** Whether every line of `part` is also a line of `whole`. */
function holdsLinesOf(whole: string, part: string): boolean {
  const lines = new Set(whole.split("\n"));
  return part.split("\n").every((line) => lines.has(line));
}

export async function runCli(
  args: readonly string[],
  io: CliIo = {},
  runtime?: CommandRuntime,
  devRunner: DevCommandRunner = runDevCommand,
): Promise<number> {
  const stdout = io.stdout ?? ((value: string) => process.stdout.write(value));
  const stderr = io.stderr ?? ((value: string) => process.stderr.write(value));
  const separator = args.indexOf("--");
  const cliArguments = separator === -1 ? args : args.slice(0, separator);
  // `dev` is always a human-readable live stream. A token after the separator
  // belongs to Next, and must never silently switch CLI diagnostic encoding.
  let jsonRequested = args[0] !== "dev" && cliArguments.includes("--json");
  let selectedCommand: string | undefined = args[0];
  // `build` compiles more than once, and genes-ts prints some warnings only
  // when it writes the output. So keep an output only while no other one holds
  // all of its lines, and show the rest at the end of the command.
  let haxeOutput: readonly string[] = [];
  const commandRuntime: CommandRuntime = {
    ...runtime,
    onHaxeOutput: (output) => {
      if (!haxeOutput.some((other) => holdsLinesOf(other, output))) {
        haxeOutput = [
          ...haxeOutput.filter((other) => !holdsLinesOf(output, other)),
          output,
        ];
      }
    },
  };
  // With --json the text goes into the envelope, because each stream holds one
  // document.
  const haxeOutputField = (): { readonly haxeOutput?: readonly string[] } =>
    haxeOutput.length === 0 ? {} : { haxeOutput };
  const showHaxeOutput = (): void => {
    if (!jsonRequested) {
      for (const output of haxeOutput) {
        stderr(`${output}\n`);
      }
    }
  };
  try {
    const parsed = parseArguments(args);
    if (parsed === "help") {
      stdout(USAGE);
      return 0;
    }
    if (parsed === "version") {
      stdout(`${NEXTJSHX_VERSION}\n`);
      return 0;
    }
    jsonRequested = parsed.json;
    selectedCommand = parsed.command;
    const base = {
      start: path.resolve(io.cwd ?? process.cwd()),
      ...(parsed.configPath === undefined
        ? {}
        : { configPath: parsed.configPath }),
      runtime: commandRuntime,
    };
    let result:
      | BuildCommandResult
      | InitCommandResult
      | CleanCommandResult
      | OwnershipTransferCommandResult
      | GenerateCommandResult
      | TypecheckCommandResult
      | RoutesCommandResult
      | BoundariesCommandResult
      | ProfileCommandResult
      | DoctorCommandResult
      | DevCommandResult;
    switch (parsed.command) {
      case "setup":
      case "init":
        result = runInitCommand({
          start: base.start,
          command: parsed.command,
          typedRoutes: parsed.typedRoutes,
          ...(runtime === undefined ? {} : { runtime }),
        });
        break;
      case "generate":
        result = await runGenerateCommand({
          ...base,
          validate: !parsed.noCheck,
        });
        break;
      case "clean":
        result = await runCleanCommand(base);
        break;
      case "adopt":
      case "release":
      case "repair":
        result = await runOwnershipTransferCommand({
          ...base,
          operation: parsed.command,
          path: requiredTransferPath(parsed.path, parsed.all),
        });
        break;
      case "typecheck":
        result = await runTypecheckCommand(base);
        break;
      case "routes":
        result = await runRoutesCommand({ ...base, check: parsed.check });
        break;
      case "boundaries":
        result = await runBoundariesCommand(base);
        break;
      case "profile":
        result = runProfileCommand({
          ...base,
          operation: requiredProfileOperation(parsed.profileOperation),
          ...(parsed.profileTarget === undefined
            ? {}
            : { target: parsed.profileTarget }),
        });
        break;
      case "doctor":
        result = await runDoctorCommand(base);
        break;
      case "build":
        result = await runBuildCommand({ ...base, nextArgs: parsed.nextArgs });
        break;
      case "dev":
        result = await devRunner({
          start: base.start,
          ...(parsed.configPath === undefined
            ? {}
            : { configPath: parsed.configPath }),
          nextArgs: parsed.nextArgs,
          ...(runtime === undefined ? {} : { commandRuntime: runtime }),
          debugEvents: process.env[DEV_DEBUG_ENVIRONMENT_VARIABLE] === "1",
          emit: (event) => {
            const write = event.channel === "stdout" ? stdout : stderr;
            write(`[${event.source}] ${event.line}\n`);
          },
        });
        return result.exitCode;
    }
    showHaxeOutput();
    stdout(
      parsed.json
        ? `${JSON.stringify(
            { ok: true, result: machineResult(result), ...haxeOutputField() },
            null,
            2,
          )}\n`
        : `${
            result.command === "setup" || result.command === "init"
              ? humanInit(result)
              : result.command === "generate"
                ? humanGenerate(result)
                : result.command === "clean"
                  ? humanClean(result)
                  : result.command === "adopt" ||
                      result.command === "release" ||
                      result.command === "repair"
                    ? humanOwnershipTransfer(result)
                    : result.command === "typecheck"
                      ? humanTypecheck(result)
                      : result.command === "routes"
                        ? humanRoutes(result)
                        : result.command === "boundaries"
                          ? humanBoundaries(result)
                          : result.command === "profile"
                            ? humanProfile(result)
                            : result.command === "doctor"
                              ? humanDoctor(result)
                              : result.command === "build"
                                ? humanBuild(result)
                                : ""
          }\n`,
    );
    return (
      (result.command === "doctor" && !result.ok) ||
      (result.command === "profile" &&
        result.operation === "validate" &&
        !result.qualified)
    )
      ? 1
      : 0;
  } catch (error) {
    showHaxeOutput();
    const diagnostic = commandErrorJson(error);
    const blocked = blockedOutputs(error, diagnostic, selectedCommand);
    const rendered = jsonRequested
      ? JSON.stringify(
          {
            ok: false,
            error: diagnostic,
            ...(blocked.length === 0 ? {} : { blocked }),
            ...haxeOutputField(),
          },
          null,
          2,
        )
      : `${
          blocked.length === 0
            ? ""
            : `blocked (${blocked.length})\n${blocked.map((file) => `  ${file}`).join("\n")}\n`
        }` + humanError(error);
    stderr(`${rendered}\n`);
    return 1;
  }
}

function executableIdentity(value: string): string {
  try {
    return realpathSync(value);
  } catch {
    return path.resolve(value);
  }
}

/** Resolves when the operating system has every byte written to `stream`. */
function written(stream: NodeJS.WriteStream): Promise<void> {
  // A write callback runs after the writes before it; on macOS, a write to
  // a pipe is asynchronous.
  return new Promise((resolve) => {
    stream.write("", () => resolve());
  });
}

/**
 * Runs the CLI as the `nextjshx` program with `args`, and sets the exit code
 * of this process. The npm bin (bin/nextjshx.js) and this module, when Node
 * runs it, both come here, so both exit at once after dev (nxhx-s8y.1.134).
 */
export async function runCliProcess(args: readonly string[]): Promise<void> {
  process.exitCode = await runCli(args);
  // The parser decides whether runCli ran dev; a test of `args[0]` can
  // differ from it (nxhx-s8y.1.134).
  if (cliCommand(args) === "dev") {
    // dev has stopped Next and closed its Genes session, and that session
    // has stopped its Haxe compiler. The pinned genes-ts tooling still keeps
    // a timer of its shutdown bound (2 s) after the compiler has exited,
    // which kept dev running that long (nxhx-s8y.1.133). Exit when the
    // output is written.
    await Promise.all([written(process.stdout), written(process.stderr)]);
    process.exit();
  }
}

const invokedPath = process.argv[1];
if (
  invokedPath !== undefined &&
  executableIdentity(invokedPath) ===
    executableIdentity(fileURLToPath(import.meta.url))
) {
  await runCliProcess(process.argv.slice(2));
}
