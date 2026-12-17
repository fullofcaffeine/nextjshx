import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { resolveLixLibraryGroup } from "@genes-ts/tooling/lix";
import {
  createGenesDevelopmentSession,
  type DevelopmentSession,
  type ExistingGenerationFile,
  type ExistingGenerationPolicy,
  type ObservedExtraInput,
} from "@genes-ts/tooling/session";

import { cliFailure } from "./cli-diagnostic.js";
import {
  admitDevelopmentCandidate,
  type CommandBaseOptions,
  type DevelopmentAdmissionDiagnostic,
  type DevelopmentProject,
  publishDevelopmentStartingTree,
  resolveDevelopmentProject,
  verifyLastGoodGeneratedTree,
} from "./commands.js";
import { effectiveOutputProfile, outputProfileFingerprint } from "./config.js";
import {
  ADAPTER_PLAN_COMPILER_DATA_ID,
  BOUNDARY_PLAN_COMPILER_DATA_ID,
} from "./compiler-data-plans.js";
import { snapshotGeneratedTree } from "./dev-generated-tree.js";
import {
  acquireDevelopmentSessionLease,
  type DevelopmentSessionLease,
} from "./dev-session-lease.js";
import { resolveNativeHaxeCommand } from "./dev-process.js";
import {
  type GeneratedCompilerOutputRecord,
  parseGeneratedOutputManifest,
  OUTPUT_MANIFEST_PROTOCOL,
  OUTPUT_MANIFEST_VERSION,
} from "./manifest.js";
import {
  type PublicationResult,
  type RecoveryResult,
  recoverGeneratedOutputPublication,
} from "./publisher.js";
import {
  GENES_TS_IDENTITY,
  HAXE_VERSION,
  NEXTJSHX_VERSION,
  TYPESCRIPT_VERSION,
} from "./toolchain-identities.js";

/** The project-relative state directory of the Genes development session. */
export const SESSION_STATE_DIRECTORY = ".nextjshx/development-session";
const COMPILER_DATA_LIMIT = 8 * 1024 * 1024;

/** Decide whether an extra input currently names one path or a full tree. */
export function developmentExtraInputKind(
  absolutePath: string,
): "exact" | "tree" {
  return existsSync(absolutePath) && lstatSync(absolutePath).isDirectory()
    ? "tree"
    : "exact";
}

/** Fail closed when one configured input changes between file and tree form. */
export function requireStableDevelopmentExtraInputKind(
  absolutePath: string,
  expected: "exact" | "tree",
): void {
  const actual = developmentExtraInputKind(absolutePath);
  if (actual !== expected) {
    // The Genes session reports only the message of this error, so the
    // message carries the fix too.
    cliFailure(
      "NXHX-CLI-DEV-0010",
      "A configured Haxe extra input changed between a file and a directory. Restart nextjshx dev so Genes can register the complete input tree.",
      absolutePath,
      expected === "tree" ? "a directory" : "a file or a missing path",
      actual === "tree" ? "a directory" : "a file or a missing path",
      "Stop nextjshx dev and start it again, so that Genes watches the input in its new form.",
    );
  }
}

/** Build the smallest directory-root set that owns every development input. */
export function developmentAllowedRoots(
  projectRoot: string,
  workspaceRoot: string,
  lixProjectRoot: string,
  haxerc: string | null,
): readonly string[] {
  return Object.freeze(
    [...new Set([
      path.resolve(projectRoot),
      path.resolve(workspaceRoot),
      path.resolve(lixProjectRoot),
      ...(haxerc === null ? [] : [path.dirname(path.resolve(haxerc))]),
    ])].sort((left, right) => Buffer.from(left).compare(Buffer.from(right))),
  );
}

function slashPath(root: string, absolute: string): string {
  return path.relative(root, absolute).split(path.sep).join("/");
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function exactExistingFile(
  projectRoot: string,
  relativePath: string,
  expected?: Readonly<{
    sha256: string;
    sizeBytes?: number;
    mode?: number;
  }>,
): ExistingGenerationFile {
  const absolute = path.join(projectRoot, ...relativePath.split("/"));
  const stats = lstatSync(absolute);
  if (stats.isSymbolicLink() || !stats.isFile()) {
    cliFailure(
      "NXHX-CLI-DEV-0010",
      "Development cannot hand over a verified generated file that is no longer a real file.",
      relativePath,
      "a real file with the bytes that the ownership manifest records",
      stats.isSymbolicLink() ? "a symbolic link" : "not a regular file",
      "Something replaced the file while dev started. Remove the replacement, run nextjshx generate, then run nextjshx dev again.",
    );
  }
  const bytes = readFileSync(absolute);
  const result = Object.freeze({
    path: relativePath,
    sha256: sha256(bytes),
    sizeBytes: bytes.byteLength,
    mode: stats.mode & 0o777,
  });
  if (
    expected !== undefined &&
    (result.sha256 !== expected.sha256 ||
      (expected.sizeBytes !== undefined &&
        result.sizeBytes !== expected.sizeBytes) ||
      (expected.mode !== undefined && result.mode !== expected.mode))
  ) {
    cliFailure(
      "NXHX-CLI-DEV-0010",
      "A verified generated file changed while dev started.",
      relativePath,
      "the exact bytes and mode that the ownership manifest records",
      "different bytes or mode",
      "Another process changed generated files while dev started. Stop it, run nextjshx generate, then run nextjshx dev again.",
    );
  }
  return result;
}

function existingGeneration(
  options: CommandBaseOptions,
  project: DevelopmentProject,
): ExistingGenerationPolicy | undefined {
  const verified = verifyLastGoodGeneratedTree(options);
  if (!verified.ok) return undefined;

  const manifestBytes = readFileSync(project.manifestPath);
  const manifest = parseGeneratedOutputManifest(
    JSON.parse(manifestBytes.toString("utf8")),
  );
  const manifestPath = slashPath(project.projectRoot, project.manifestPath);
  const generatedRoot = project.discovery.configuredPaths?.generatedRoot;
  if (generatedRoot === undefined) {
    throw new Error("verified generation has no resolved Genes output root");
  }
  if (manifest.compilerOutputs.length === 0) {
    // developmentStartingGeneration has published a manifest that records
    // the Genes output before this runs.
    cliFailure(
      "NXHX-CLI-DEV-0010",
      "The ownership manifest records no Genes output, so dev cannot hand the generated tree to the development session.",
      manifestPath,
      "a version 3 manifest that lists every Genes output file",
      "no Genes output file",
      "Run nextjshx generate, then run nextjshx dev again.",
    );
  }
  const generated = snapshotGeneratedTree(generatedRoot);
  const generatedPaths = [...generated.files.keys()]
    .map((relativePath) =>
      slashPath(project.projectRoot, path.join(generatedRoot, relativePath)),
    )
    .sort((left, right) => Buffer.from(left).compare(Buffer.from(right)));
  const recordedPaths = manifest.compilerOutputs.map((output) => output.path);
  if (
    generatedPaths.length !== recordedPaths.length ||
    generatedPaths.some((value, index) => value !== recordedPaths[index])
  ) {
    const extra = generatedPaths.filter(
      (value) => !recordedPaths.includes(value),
    );
    const missing = recordedPaths.filter(
      (value) => !generatedPaths.includes(value),
    );
    cliFailure(
      "NXHX-CLI-DEV-0010",
      "The generated Genes tree no longer matches its exact ownership record.",
      slashPath(project.projectRoot, generatedRoot),
      "exactly the Genes files that the ownership manifest lists",
      [
        ...extra.slice(0, 5).map((value) => `unexpected ${value}`),
        ...missing.slice(0, 5).map((value) => `missing ${value}`),
      ].join(", ") || "a different file set",
      "Move any file that you wrote out of the Genes output folder, run nextjshx generate, then run nextjshx dev again.",
    );
  }
  const genesFiles = manifest.compilerOutputs.map((output) =>
    exactExistingFile(project.projectRoot, output.path, output),
  );
  const supplementalFiles = [
    ...manifest.outputs.map((output) =>
      exactExistingFile(project.projectRoot, output.path, {
        sha256: output.sha256,
      }),
    ),
    exactExistingFile(project.projectRoot, manifestPath, {
      sha256: sha256(manifestBytes),
    }),
  ].sort((left, right) =>
    Buffer.from(left.path).compare(Buffer.from(right.path)),
  );
  return Object.freeze({
    import: Object.freeze({
      genesFiles: Object.freeze(genesFiles),
      supplementalFiles: Object.freeze(supplementalFiles),
    }),
  });
}

/**
 * Prepare the tree that a new dev session starts from. dev runs this after it
 * claims the project and before its Genes session starts.
 *
 * First it rolls back or finishes a NextJsHx publication that a stopped
 * command left unfinished. `recovery` reports what it did, so dev can say so.
 *
 * Genes takes over an existing tree only from an exact record of every file.
 * When the ownership manifest records no Genes output, for example after
 * `nextjshx clean`, or the Genes output folder is gone, dev then publishes
 * the current plan as `generate --no-check` does. Then the manifest records
 * every Genes file and adapter, and dev hands that tree to Genes like any
 * earlier generation. `publication` is that publication, or null when dev
 * published nothing.
 */
export async function developmentStartingGeneration(
  options: CommandBaseOptions,
  project: DevelopmentProject,
  lease: DevelopmentSessionLease,
): Promise<{
  readonly recovery: RecoveryResult;
  readonly publication: PublicationResult | null;
  readonly imported: ExistingGenerationPolicy | undefined;
}> {
  const recovered = await recoverGeneratedOutputPublication({
    projectRoot: project.projectRoot,
  });
  const published = await publishDevelopmentStartingTree(options, lease);
  return Object.freeze({
    // The publication recovers again under its lock. It finds something only
    // if a command was interrupted between the two steps.
    recovery:
      recovered.action === "none" && published !== null
        ? published.recovery
        : recovered,
    publication: published?.publication ?? null,
    imported: existingGeneration(options, project),
  });
}

/**
 * Keep Genes recovery enabled even when no older host generation can import.
 *
 * An empty policy lets DevelopmentSession revalidate its own accepted marker
 * after it finishes an interrupted publication. The import claim is needed
 * only for the first handoff from the earlier NextJsHx publisher.
 */
export function developmentExistingGenerationPolicy(
  imported: ExistingGenerationPolicy | undefined,
): ExistingGenerationPolicy {
  return imported ?? Object.freeze({});
}

function nearestHaxerc(start: string): string | null {
  let current = path.resolve(start);
  while (true) {
    const candidate = path.join(current, ".haxerc");
    try {
      if (lstatSync(candidate).isFile()) return candidate;
    } catch {
      // Continue toward the filesystem root.
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function nearestLixProjectRoot(start: string): string {
  let current = path.resolve(start);
  while (true) {
    const scopes = path.join(current, "haxe_libraries");
    try {
      const stats = lstatSync(scopes);
      if (stats.isDirectory() && !stats.isSymbolicLink()) return current;
    } catch {
      // Continue toward the filesystem root.
    }
    const parent = path.dirname(current);
    if (parent === current) {
      cliFailure(
        "NXHX-CLI-DEV-0010",
        "NextJsHx dev could not find a real haxe_libraries directory for the project.",
        path.resolve(start),
        "a haxe_libraries directory, not a link, in the project folder or a parent folder",
        "no such directory",
        "nextjshx dev resolves Haxe libraries with lix, which keeps one .hxml file for each library in haxe_libraries. Install the Haxe libraries of the project with lix, or replace a linked haxe_libraries with a real directory, then run nextjshx dev again.",
      );
    }
    current = parent;
  }
}

/**
 * Require the native Haxe compiler itself: the Genes session starts its own
 * Haxe compiler server, so it cannot run Haxe through a wrapper command.
 */
function requireDirectNativeHaxe(
  native: Readonly<{ command: string; argsPrefix: readonly string[] }>,
): void {
  if (native.argsPrefix.length > 0) {
    // The Genes session can report only the message, so it names the fix.
    cliFailure(
      "NXHX-CLI-DEV-0010",
      "Genes DevelopmentSession requires a direct native Haxe command without wrapper arguments. Configure the Haxe command as the Haxe executable itself.",
      native.command,
      "a native Haxe executable without prefix arguments",
      `${native.argsPrefix.length} prefix ${native.argsPrefix.length === 1 ? "argument" : "arguments"}`,
      "Configure the Haxe command as the native Haxe executable, or as a lix Haxe shim without prefix arguments, then run nextjshx dev again.",
    );
  }
}

function identityInputs(
  project: DevelopmentProject,
  haxerc: string | null,
): readonly ObservedExtraInput[] {
  const discovery = project.discovery;
  const config = discovery.config;
  if (config === null || discovery.configPath === null) {
    throw new Error(
      "development session requires a configured NextJsHx project",
    );
  }
  const exact = new Set<string>([
    slashPath(project.projectRoot, discovery.configPath),
    slashPath(project.projectRoot, discovery.packageJsonPath),
  ]);
  if (discovery.packageManager.lockfile !== undefined) {
    exact.add(
      slashPath(project.projectRoot, discovery.packageManager.lockfile),
    );
  }
  if (haxerc !== null) {
    exact.add(slashPath(project.projectRoot, haxerc));
  }
  const inputs: ObservedExtraInput[] = [...exact]
    .sort((left, right) => Buffer.from(left).compare(Buffer.from(right)))
    .map((input) =>
      Object.freeze({
        kind: "exact" as const,
        path: input,
        impact: Object.freeze({
          rebuild: true,
          reinventory: true,
          restartCompiler: true,
        }),
      }),
    );
  for (const relativePath of config.haxe.extraInputs) {
    const absolute = path.join(project.projectRoot, ...relativePath.split("/"));
    const kind = developmentExtraInputKind(absolute);
    inputs.push(
      Object.freeze({
        kind,
        path: relativePath,
        impact: Object.freeze({ rebuild: true, restartCompiler: true }),
      }),
    );
  }
  return Object.freeze(inputs);
}

function publicOutputFile(project: DevelopmentProject): string {
  const config = project.discovery.config;
  if (config === null) {
    throw new Error("development session requires NextJsHx configuration");
  }
  const profile = effectiveOutputProfile(config);
  const extension = profile.language === "typescript" ? "tsx" : "jsx";
  return path.posix.join(config.haxe.generatedRoot, `index.${extension}`);
}

/**
 * Create the framework-neutral Genes loop with NextJsHx admission policy.
 *
 * Genes owns HXML inventory, watching, the Haxe server, serialized builds, and
 * recoverable publication. NextJsHx supplies its compiler plans, adapter
 * checks, ownership manifest, and later starts the ordinary Next dev process.
 */
export async function createNextJsHxDevelopmentSession(
  options: CommandBaseOptions,
): Promise<{
  readonly project: DevelopmentProject;
  readonly session: DevelopmentSession<DevelopmentAdmissionDiagnostic>;
  readonly lease: DevelopmentSessionLease;
  readonly startingPublication: PublicationResult | null;
  readonly recovery: RecoveryResult;
  readonly handedOverExactTree: boolean;
}> {
  const project = resolveDevelopmentProject(options);
  // Claim the project before recovery or the session can write generated
  // files. Commands that write the same files refuse while the lease exists.
  const lease = acquireDevelopmentSessionLease(project.projectRoot);
  try {
    return Object.freeze({
      ...(await createLeasedDevelopmentSession(options, project, lease)),
      lease,
    });
  } catch (error) {
    lease.release();
    throw error;
  }
}

async function createLeasedDevelopmentSession(
  options: CommandBaseOptions,
  initialProject: DevelopmentProject,
  lease: DevelopmentSessionLease,
): Promise<{
  readonly project: DevelopmentProject;
  readonly session: DevelopmentSession<DevelopmentAdmissionDiagnostic>;
  readonly startingPublication: PublicationResult | null;
  readonly recovery: RecoveryResult;
  readonly handedOverExactTree: boolean;
}> {
  const project = initialProject;
  if (project.sessionHxmlPath === null) {
    cliFailure(
      "NXHX-CLI-DEV-0010",
      "NextJsHx dev requires the compiler-owned schema-v2 HXML.",
      project.discovery.configPath === null
        ? project.projectRoot
        : slashPath(project.projectRoot, project.discovery.configPath),
      "a schema-v2 nextjshx.config.json, whose session HXML NextJsHx owns",
      "an older project configuration without a session HXML",
      "Run nextjshx setup, which migrates a conventional schema-v1 configuration or names what blocks the migration, then run nextjshx dev again.",
    );
  }
  const initialConfig = project.discovery.config;
  const initialConfigPath = project.discovery.configPath;
  if (initialConfig === null || initialConfigPath === null) {
    cliFailure(
      "NXHX-CLI-DEV-0010",
      "NextJsHx dev requires a configured project.",
      project.projectRoot,
      "a nextjshx.config.json in the project",
      "no NextJsHx configuration",
      "Run nextjshx setup in the project folder, then run nextjshx dev again.",
    );
  }
  const initialOutput = publicOutputFile(project);
  const initialProfile = effectiveOutputProfile(initialConfig);
  const initialConfigBytes = readFileSync(initialConfigPath);
  const lixProjectRoot = nearestLixProjectRoot(project.projectRoot);
  const initialHaxerc = nearestHaxerc(project.projectRoot);
  const initialExtraInputKinds = new Map(
    initialConfig.haxe.extraInputs.map((relativePath) => [
      relativePath,
      developmentExtraInputKind(
        path.join(project.projectRoot, ...relativePath.split("/")),
      ),
    ] as const),
  );
  const requireFromProject = createRequire(project.discovery.packageJsonPath);
  const lixHaxelib = requireFromProject.resolve("lix/bin/haxelibshim.js");
  requireDirectNativeHaxe(
    resolveNativeHaxeCommand(project.haxeCommand, project.projectRoot),
  );
  const starting = await developmentStartingGeneration(options, project, lease);
  const projectIdentity = `nextjshx:${
    path.relative(project.discovery.workspaceRoot, project.projectRoot) || "."
  }`;
  const session = createGenesDevelopmentSession<DevelopmentAdmissionDiagnostic>(
    {
      projectRoot: project.projectRoot,
      projectIdentity,
      hxml: {
        allowedRoots: developmentAllowedRoots(
          project.projectRoot,
          project.discovery.workspaceRoot,
          lixProjectRoot,
          initialHaxerc,
        ),
        resolveLibraries: (requests, { signal }) =>
          resolveLixLibraryGroup({
            projectRoot: lixProjectRoot,
            requests,
            command: Object.freeze({
              executable: process.execPath,
              argsPrefix: Object.freeze([lixHaxelib]),
            }),
            signal,
          }),
      },
      publicOutputFile: initialOutput,
      stateDirectory: SESSION_STATE_DIRECTORY,
      extraInputs: identityInputs(project, initialHaxerc),
      compilerData: Object.freeze([
        Object.freeze({
          id: ADAPTER_PLAN_COMPILER_DATA_ID,
          maxBytes: COMPILER_DATA_LIMIT,
        }),
        Object.freeze({
          id: BOUNDARY_PLAN_COMPILER_DATA_ID,
          maxBytes: COMPILER_DATA_LIMIT,
        }),
      ]),
      existingGeneration: developmentExistingGenerationPolicy(
        starting.imported,
      ),
      resolveInvocation: () => {
        const current = resolveDevelopmentProject(options);
        const currentConfigPath = current.discovery.configPath;
        const currentHaxerc = nearestHaxerc(current.projectRoot);
        if (
          current.sessionHxmlPath === null ||
          currentConfigPath === null ||
          publicOutputFile(current) !== initialOutput ||
          !readFileSync(currentConfigPath).equals(initialConfigBytes) ||
          currentHaxerc !== initialHaxerc
        ) {
          // The Genes session reports only the message, so it names the fix.
          cliFailure(
            "NXHX-CLI-DEV-0010",
            "NextJsHx configuration changed during dev. Restart nextjshx dev so it can establish the new output and input ownership.",
            currentConfigPath ?? current.projectRoot,
            "the configuration, output file, and .haxerc that dev started with",
            "a changed configuration, output file, or .haxerc",
            "Stop nextjshx dev and start it again, so that it reads the new configuration.",
          );
        }
        for (const [relativePath, kind] of initialExtraInputKinds) {
          requireStableDevelopmentExtraInputKind(
            path.join(current.projectRoot, ...relativePath.split("/")),
            kind,
          );
        }
        const nativeHaxe = resolveNativeHaxeCommand(
          current.haxeCommand,
          current.projectRoot,
        );
        requireDirectNativeHaxe(nativeHaxe);
        return Object.freeze({
          executable: nativeHaxe.command,
          cwd: current.projectRoot,
          args: Object.freeze([
            slashPath(current.projectRoot, current.sessionHxmlPath),
          ]),
          ioPolicy: "haxe-4.3.7-development-js-v1" as const,
          compatibilityFacts: Object.freeze({
            haxe: HAXE_VERSION,
            genes: GENES_TS_IDENTITY,
            nextjshx: NEXTJSHX_VERSION,
            outputProfile: outputProfileFingerprint(initialProfile),
          }),
        });
      },
      validate: (tree) => admitDevelopmentCandidate(options, tree),
      validatorPolicyFacts: Object.freeze({
        nextjshx: NEXTJSHX_VERSION,
        genes: GENES_TS_IDENTITY,
        typescript: TYPESCRIPT_VERSION,
        outputManifestProtocol: OUTPUT_MANIFEST_PROTOCOL,
        outputManifestVersion: OUTPUT_MANIFEST_VERSION,
        outputProfile: outputProfileFingerprint(initialProfile),
        appRoot: project.discovery.appRootRelative,
      }),
      debounceMs: 75,
    },
  );
  return Object.freeze({
    project,
    session,
    startingPublication: starting.publication,
    recovery: starting.recovery,
    handedOverExactTree: starting.imported !== undefined,
  });
}
