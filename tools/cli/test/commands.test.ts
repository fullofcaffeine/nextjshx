import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { CandidateFile, ValidationTree } from "@genes-ts/tooling/session";

import {
  CliDiagnosticError,
  acquireDevelopmentSessionLease,
  type AdapterIntent,
  type AdapterPlan,
  type BoundaryPlan,
  type CommandRuntime,
  type DevelopmentSessionLease,
  type ProcessRequest,
  type ProcessResult,
  OwnershipDiagnosticError,
  PublicationCrashSimulationError,
  PublicationDiagnosticError,
  parseAdapterPlan,
  parseBoundaryPlan,
  parseGeneratedOutputManifest,
  resolveDevelopmentProject,
  runCli,
  runBoundariesCommand,
  runBuildCommand,
  runCleanCommand,
  runDoctorCommand,
  runGenerateCommand,
  runOwnershipTransferCommand,
  runRoutesCommand,
  runTypecheckCommand,
  verifyLastGoodGeneratedTree,
} from "../src/index.js";
import {
  admitDevelopmentCandidate,
  compilerOutputRecords,
  skippedEmptyHaxeSource,
} from "../src/commands.js";
import {
  createNextJsHxDevelopmentSession,
  developmentStartingGeneration,
} from "../src/development-session.js";
import { runProcess } from "../src/process.js";
import type {
  ReactLintReport,
  ReactLintRequest,
} from "../src/react-lint-report.js";
import {
  GENES_TS_IDENTITY,
  NEXT_UPSTREAM_COMMIT,
  NEXT_UPSTREAM_VERSION,
  NEXT_VERSION,
  REACT_VERSION,
} from "../src/toolchain-identities.js";
import { versionTwoManifest } from "./support/legacy-manifest.js";
import { installFakeReactLint } from "./support/react-lint-packages.js";

const PLAN_DEFINE = "nextjshx.adapter-plan-output=";
const BOUNDARY_PLAN_DEFINE = "nextjshx.boundary-plan-output=";
const APP_ROOT_DEFINE = "nextjshx.app-root=src/app";
const GENERATED_ROOT_DEFINE = "nextjshx.generated-root=src-gen";
const FIXED_UUID = "11111111-1111-4111-8111-111111111111";

interface FakeToolchain {
  plan: AdapterPlan;
  boundaryPlan: BoundaryPlan;
  afterBuildPlan?: AdapterPlan;
  routeParityFiles?: readonly string[];
  routeParitySource?: string;
  /** The files of the last strict TypeScript check. */
  typecheckFiles?: readonly string[];
  gitCommit: string;
  emitGeneratedRoot: boolean;
  haxeExit: number;
  /** What a successful compile prints; `noOutput` is true with --no-output. */
  haxeOutput: (noOutput: boolean) => { readonly stdout: string; readonly stderr: string };
  nextExit: number;
  nextBuildExit: number;
  nextBuildOutput: string;
  routeParityExit: number;
  typescriptExit: number;
  /** The files of the last React lint request. */
  lintedFiles?: readonly string[];
  /** Replaces a part of the clean report of the fake lint process. */
  lintReport?: Partial<ReactLintReport>;
  lintOutput?: string;
  lintExit?: number;
  /** Runs once, inside the next project-wide `tsc` run, like a terminal. */
  duringTypescript?: () => void;
  /** Runs once, inside `next build`, like a second terminal. */
  duringNextBuild?: () => void;
  /** Runs once, inside the next Haxe build, like a second terminal. */
  duringHaxe?: () => void;
  readonly genesFiles: Set<string>;
  readonly requests: ProcessRequest[];
}

function emptyBoundaryPlan(): BoundaryPlan {
  return parseBoundaryPlan({
    $schema: "https://nextjshx.dev/schemas/boundary-plan-v1.json",
    schemaVersion: 1,
    boundaries: [],
  });
}

function clientBoundaryPlan(owner: string, targetPath: string): BoundaryPlan {
  const shortName = owner.split(".").at(-1) as string;
  return parseBoundaryPlan({
    $schema: "https://nextjshx.dev/schemas/boundary-plan-v1.json",
    schemaVersion: 1,
    boundaries: [
      {
        kind: "client",
        moduleName: owner,
        ownerName: owner,
        signal: ":next.clientComponent",
        position: sourcePosition(shortName),
        references: [
          {
            kind: "server-function",
            targetOwner: "fixture.Actions",
            targetField: "save",
            targetPath: "_nextjshx/action/save.ts",
            position: sourcePosition(shortName),
          },
        ],
        dependencies: [
          {
            moduleName: "fixture.Shared",
            classification: "shared-pure",
            position: sourcePosition(shortName),
          },
        ],
      },
    ],
  });
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function sourcePosition(typeName: string): Record<string, unknown> {
  return {
    file: `src/routes/${typeName}.hx`,
    startLine: 1,
    startCharacter: 1,
    endLine: 2,
    endCharacter: 1,
  };
}

interface IntentOptions {
  readonly targetPath: string;
  readonly segmentPath: string;
  readonly typeName: string;
  readonly kind?: AdapterIntent["kind"];
  readonly sourceField?: string;
}

function intentValue(options: IntentOptions): Record<string, unknown> {
  const sourceField = options.sourceField ?? "render";
  const shortName = options.typeName.split(".").at(-1) as string;
  const position = sourcePosition(shortName);
  const clientComponent = options.kind === "client-component";
  const page = options.kind === undefined || options.kind === "page";
  const publicRoute =
    options.segmentPath === "" ? "/" : `/${options.segmentPath}`;
  const adapterPath = path.posix.join("src/app", options.targetPath);
  const modulePath = path.posix.relative(
    path.posix.dirname(adapterPath),
    `src-gen/${shortName}`,
  );
  return {
    kind: options.kind ?? "page",
    source: {
      typeName: options.typeName,
      fieldName: sourceField,
      typePosition: position,
      fieldPosition: position,
      metadataPosition: position,
    },
    segmentPath: options.segmentPath,
    targetPath: options.targetPath,
    implementation: {
      modulePath,
      symbol: shortName,
    },
    sideEffectImports: [],
    imports: [
      {
        modulePath,
        symbol: shortName,
        alias: null,
        typeOnly: false,
      },
      ...(clientComponent
        ? [
            {
              modulePath: "react",
              symbol: "ComponentType",
              alias: null,
              typeOnly: true,
            },
          ]
        : page
          ? [
              {
                modulePath: "react",
                symbol: "JSX",
                alias: null,
                typeOnly: true,
              },
            ]
          : []),
    ],
    directives: clientComponent ? ["use client"] : [],
    exports: [
      {
        kind: "default",
        name: "default",
        sourceField,
        signature: clientComponent
          ? `ComponentType<Parameters<typeof ${shortName}.render>[0]>`
          : page
            ? `(props: PageProps<${JSON.stringify(publicRoute)}>) => JSX.Element`
            : "() => null",
      },
    ],
    config: [],
  };
}

function plan(...intents: readonly Record<string, unknown>[]): AdapterPlan {
  const sorted = [...intents].sort((left, right) =>
    Buffer.from(left.targetPath as string).compare(
      Buffer.from(right.targetPath as string),
    ),
  );
  return parseAdapterPlan({
    $schema: "https://nextjshx.dev/schemas/adapter-plan.schema.json",
    schemaVersion: 2,
    toolchain: {
      nextjshx: "0.0.0-development",
      haxe: "4.3.7",
      genesTs: GENES_TS_IDENTITY,
      next: NEXT_VERSION,
    },
    intents: sorted,
  });
}

function simplePlan(name = "Page", variant = "base"): AdapterPlan {
  const intent = intentValue({
    targetPath: `${name.toLowerCase()}/page.tsx`,
    segmentPath: name.toLowerCase(),
    typeName: `fixture.${name}`,
  });
  if (variant !== "base" && variant !== "render") {
    intent.config = [
      { name: "runtime", value: { kind: "string", value: "edge" } },
    ];
  }
  return plan(intent);
}

function proxyIntentValue(): Record<string, unknown> {
  const position = sourcePosition("RequestProxy");
  return {
    kind: "proxy",
    source: {
      typeName: "fixture.RequestProxy",
      fieldName: "proxy",
      typePosition: position,
      fieldPosition: position,
      metadataPosition: position,
    },
    segmentPath: "",
    targetPath: "proxy.ts",
    implementation: {
      modulePath: "../src-gen/RequestProxy",
      symbol: "RequestProxy",
    },
    sideEffectImports: [],
    imports: [
      {
        modulePath: "../src-gen/RequestProxy",
        symbol: "RequestProxy",
        alias: null,
        typeOnly: false,
      },
      {
        modulePath: "next/server",
        symbol: "NextProxy",
        alias: "NextJsHxProxy",
        typeOnly: true,
      },
      {
        modulePath: "next/server",
        symbol: "ProxyConfig",
        alias: "NextJsHxProxyConfig",
        typeOnly: true,
      },
    ],
    directives: [],
    exports: [
      {
        kind: "named",
        name: "proxy",
        sourceField: "proxy",
        signature: "NextJsHxProxy",
      },
    ],
    config: [
      {
        name: "matcher",
        value: {
          kind: "string-array",
          value: ["/haxe", "/products/:path*"],
        },
      },
    ],
  };
}

/** What the lint process prints for the request that `args` names. */
function fakeLintReport(
  request: ProcessRequest,
  report: Partial<ReactLintReport>,
): string {
  const { files } = lintRequest(request);
  return JSON.stringify({ files, findings: [], unchecked: [], ...report });
}

function lintRequest(request: ProcessRequest): ReactLintRequest {
  return JSON.parse(
    readFileSync(path.join(request.cwd, request.args[1] as string), "utf8"),
  ) as ReactLintRequest;
}

function fixtureRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nextjshx-commands-"));
  mkdirSync(path.join(root, "src/app"), { recursive: true });
  writeJson(path.join(root, "package.json"), {
    name: "nextjshx-command-fixture",
    private: true,
    packageManager: "npm@10.8.2",
    scripts: {
      generate: "nextjshx generate",
      typecheck: "nextjshx typecheck",
    },
    dependencies: {
      next: NEXT_VERSION,
      react: REACT_VERSION,
      "react-dom": REACT_VERSION,
    },
    devDependencies: {
      typescript: "6.0.2",
    },
  });
  writeJson(path.join(root, "package-lock.json"), {
    name: "nextjshx-command-fixture",
    lockfileVersion: 3,
  });
  writeJson(path.join(root, "nextjshx.config.json"), {
    $schema: "https://nextjshx.dev/schemas/config-v1.json",
    schemaVersion: 1,
    appRoot: "src/app",
    haxe: {
      hxml: "build.hxml",
      generatedRoot: "src-gen",
      defines: ["genes.ts", "genes.ts.no_extension"],
    },
    next: {
      package: "next",
      typedRoutes: true,
    },
    output: {
      manifest: ".nextjshx/manifest.json",
      format: "project",
    },
  });
  writeFileSync(
    path.join(root, "build.hxml"),
    "-cp src\n-main fixture.Main\n-js src-gen/main.js\n",
    "utf8",
  );
  writeFileSync(
    path.join(root, "src/index.ts"),
    "export const fixture = true;\n",
    "utf8",
  );
  writeJson(path.join(root, "tsconfig.json"), {
    compilerOptions: {
      strict: true,
      noEmit: true,
    },
    // Next 16 adds both route-type folders to `include`.
    include: [
      ".next/types/**/*.ts",
      ".next/dev/types/**/*.ts",
      "src/**/*.ts",
      "src/**/*.tsx",
    ],
  });
  for (const [name, version] of [
    ["next", NEXT_VERSION],
    ["react", REACT_VERSION],
    ["react-dom", REACT_VERSION],
    ["typescript", "6.0.2"],
  ] as const) {
    writeJson(path.join(root, "node_modules", name, "package.json"), {
      name,
      version,
    });
  }
  installFakeReactLint(root);
  return root;
}

function success(): ProcessResult {
  return Object.freeze({ exitCode: 0, stdout: "", stderr: "" });
}

function writeGeneratedImplementations(
  root: string,
  value: AdapterPlan,
): readonly string[] {
  const generatedRoot = path.resolve(root, "src-gen");
  const files: string[] = [];
  for (const intent of value.intents) {
    const outputPath =
      intent.kind === "proxy"
        ? "src/proxy.ts"
        : path.posix.join("src/app", intent.targetPath);
    const implementation = path.resolve(
      root,
      path.dirname(outputPath.split("/").join(path.sep)),
      intent.implementation.modulePath,
    );
    assert(
      implementation.startsWith(`${generatedRoot}${path.sep}`),
      `fake implementation remains under src-gen: ${implementation}`,
    );
    const file = `${implementation}.ts`;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      `export class ${intent.implementation.symbol} { static ${intent.source.fieldName} = () => null; }\n`,
      "utf8",
    );
    files.push(path.relative(generatedRoot, file).split(path.sep).join("/"));
  }
  return Object.freeze(files);
}

function writeGenesOutputManifest(
  root: string,
  ownerIdentity: string,
  files: readonly string[],
  folder = path.join(root, "src-gen"),
): void {
  const readable = ownerIdentity.slice(0, 48);
  const digest = createHash("sha256").update(ownerIdentity).digest("hex");
  const manifestName = `.genes-output-${readable}-${digest}.manifest`;
  const entries = [...new Set(files)].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  writeFileSync(
    path.join(folder, manifestName),
    [
      "genes-output-manifest-v2",
      `owner-base64:${Buffer.from(ownerIdentity).toString("base64")}`,
      ...entries,
      "",
    ].join("\n"),
    "utf8",
  );
}

function runtimeFor(state: FakeToolchain): CommandRuntime {
  return {
    haxeCommand: { command: "fake-haxe", argsPrefix: [] },
    nextCommand: { command: "fake-next", argsPrefix: [] },
    typescriptCommand: { command: "fake-tsc", argsPrefix: [] },
    uuid: () => FIXED_UUID,
    processRunner: (request): ProcessResult => {
      state.requests.push(request);
      if (request.source === "git") {
        return Object.freeze({
          exitCode: 0,
          stdout: `${state.gitCommit}\n`,
          stderr: "",
        });
      }
      if (request.source === "haxe") {
        if (request.args.includes("--version")) {
          return Object.freeze({ exitCode: 0, stdout: "4.3.7\n", stderr: "" });
        }
        if (state.haxeExit !== 0) {
          return Object.freeze({
            exitCode: state.haxeExit,
            stdout: "",
            stderr: "fixture Haxe failure",
          });
        }
        const define = request.args.find((argument) =>
          argument.startsWith(PLAN_DEFINE),
        );
        assert(
          define !== undefined,
          "Haxe invocation carries the unique plan define",
        );
        const relative = define.slice(PLAN_DEFINE.length);
        writeJson(path.join(request.cwd, ...relative.split("/")), state.plan);
        const duringHaxe = state.duringHaxe;
        delete state.duringHaxe;
        duringHaxe?.();
        const boundaryDefine = request.args.find((argument) =>
          argument.startsWith(BOUNDARY_PLAN_DEFINE),
        );
        assert(
          boundaryDefine !== undefined,
          "Haxe invocation carries the boundary-plan define",
        );
        const boundaryRelative = boundaryDefine.slice(
          BOUNDARY_PLAN_DEFINE.length,
        );
        writeJson(
          path.join(request.cwd, ...boundaryRelative.split("/")),
          state.boundaryPlan,
        );
        if (!request.args.includes("--no-output") && state.emitGeneratedRoot) {
          const generatedRoot = path.join(request.cwd, "src-gen");
          mkdirSync(generatedRoot, { recursive: true });
          for (const previous of state.genesFiles) {
            rmSync(path.join(generatedRoot, ...previous.split("/")), {
              force: true,
            });
          }
          writeFileSync(
            path.join(generatedRoot, "index.tsx"),
            "export const generatedByHaxe = true;\n",
            "utf8",
          );
          const implementations = writeGeneratedImplementations(
            request.cwd,
            state.plan,
          );
          writeGenesOutputManifest(request.cwd, "index.tsx", [
            "index.tsx",
            ...implementations,
          ]);
          state.genesFiles.clear();
          for (const file of ["index.tsx", ...implementations]) {
            state.genesFiles.add(file);
          }
        }
        return Object.freeze({
          exitCode: 0,
          ...state.haxeOutput(request.args.includes("--no-output")),
        });
      }
      if (request.source === "next" && state.nextExit !== 0) {
        return Object.freeze({
          exitCode: state.nextExit,
          stdout: "",
          stderr: "fixture Next typegen failure",
        });
      }
      if (request.source === "next-build") {
        if (state.nextBuildExit !== 0) {
          return Object.freeze({
            exitCode: state.nextBuildExit,
            stdout: state.nextBuildOutput,
            stderr: "fixture Next production-build failure",
          });
        }
        if (state.afterBuildPlan !== undefined) {
          state.plan = state.afterBuildPlan;
        }
        const during = state.duringNextBuild;
        delete state.duringNextBuild;
        during?.();
        return Object.freeze({
          exitCode: 0,
          stdout: state.nextBuildOutput,
          stderr: "",
        });
      }
      if (request.source === "react-lint") {
        state.lintedFiles = lintRequest(request).files;
        return Object.freeze({
          exitCode: state.lintExit ?? 0,
          stdout:
            state.lintOutput ?? fakeLintReport(request, state.lintReport ?? {}),
          stderr: "",
        });
      }
      if (request.source === "tsc") {
        const projectIndex = request.args.indexOf("--project");
        const project = request.args[projectIndex + 1];
        assert(
          projectIndex !== -1 && project !== undefined,
          "tsc checks a project",
        );
        const config = JSON.parse(
          readFileSync(path.join(request.cwd, project), "utf8"),
        ) as {
          readonly extends?: unknown;
          readonly exclude?: unknown;
          readonly files: readonly string[];
          readonly include?: unknown;
        };
        // Each check reads a private project that extends tsconfig.json and
        // lists its files; the inherited `include` would add Next's
        // development route types.
        assert.equal(config.extends, "../../tsconfig.json");
        assert.deepEqual(config.include, []);
        assert.equal(config.exclude, undefined);
        assert.deepEqual(
          config.files.filter((file) => file.startsWith("../../.next/dev/")),
          [],
          "a production check never reads Next's development route types",
        );
        const routeParity = project.endsWith(".routes.json");
        if (!routeParity) {
          assert.equal(
            project,
            `.nextjshx/plans/${FIXED_UUID}.typecheck.json`,
          );
          state.typecheckFiles = config.files;
        }
        if (routeParity) {
          assert.deepEqual(config.files, [
            `${FIXED_UUID}.routes.ts`,
            "../../next-env.d.ts",
            ...(state.typecheckFiles ?? []).filter(
              (file) => file !== "../../next-env.d.ts",
            ),
          ]);
          state.routeParityFiles = config.files;
          state.routeParitySource = readFileSync(
            path.join(
              request.cwd,
              path.dirname(project),
              config.files[0] as string,
            ),
            "utf8",
          );
        }
        if (!routeParity) {
          const during = state.duringTypescript;
          delete state.duringTypescript;
          during?.();
        }
        const exitCode = routeParity
          ? state.routeParityExit
          : state.typescriptExit;
        if (exitCode !== 0) {
          return Object.freeze({
            exitCode,
            stdout: "",
            stderr: routeParity
              ? "fixture route parity failure"
              : "fixture TypeScript failure",
          });
        }
      }
      return success();
    },
  };
}

function stateFor(value: AdapterPlan): FakeToolchain {
  return {
    plan: value,
    boundaryPlan: emptyBoundaryPlan(),
    gitCommit: NEXT_UPSTREAM_COMMIT,
    emitGeneratedRoot: true,
    haxeExit: 0,
    haxeOutput: () => ({ stdout: "", stderr: "" }),
    nextExit: 0,
    nextBuildExit: 0,
    nextBuildOutput: `▲ Next.js ${NEXT_VERSION}\n  Running TypeScript ...\n`,
    routeParityExit: 0,
    typescriptExit: 0,
    genesFiles: new Set<string>(),
    requests: [],
  };
}

function read(root: string, relative: string): string {
  return readFileSync(path.join(root, ...relative.split("/")), "utf8");
}

function candidateFile(root: string, relative: string): CandidateFile {
  const physicalPath = path.join(root, ...relative.split("/"));
  return Object.freeze({
    logicalPath: relative,
    physicalPath,
    digest: createHash("sha256")
      .update(readFileSync(physicalPath))
      .digest("hex"),
  });
}

function recoveredTree(
  root: string,
  extraPaths: readonly string[],
): ValidationTree {
  return Object.freeze({
    kind: "recovered-live",
    revision: null,
    logicalOutputRoot: "src-gen",
    physicalRoot: path.join(root, "src-gen"),
    entryLogicalPath: "src-gen/index.tsx",
    manifestDigest: "0".repeat(64),
    files: Object.freeze([]),
    extraFiles: Object.freeze(
      extraPaths.map((relative) => candidateFile(root, relative)),
    ),
    compilerData: Object.freeze([]),
  });
}

test("development recovery accepts only the exact last-good NextJsHx files", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan("Recovery"));
    await runGenerateCommand({
      start: root,
      runtime: runtimeFor(state),
      validate: false,
    });
    const manifestPath = ".nextjshx/manifest.json";
    const manifest = parseGeneratedOutputManifest(
      JSON.parse(read(root, manifestPath)),
    );
    assert(manifest.compilerOutputs.length > 0);
    assert.equal(verifyLastGoodGeneratedTree({ start: root }).ok, true);
    const unexpectedCompilerOutput = path.join(root, "src-gen/unexpected.ts");
    writeFileSync(
      unexpectedCompilerOutput,
      "export const stale = true;\n",
      "utf8",
    );
    const changedCompilerTree = verifyLastGoodGeneratedTree({ start: root });
    assert.equal(changedCompilerTree.ok, false);
    assert.match(
      changedCompilerTree.reason,
      /unowned file: unexpected\.ts/,
    );
    rmSync(unexpectedCompilerOutput, { force: true });

    const exactPaths = Object.freeze([
      ...manifest.outputs.map((output) => output.path),
      manifestPath,
    ]);

    const accepted = await admitDevelopmentCandidate(
      { start: root, runtime: runtimeFor(state) },
      recoveredTree(root, exactPaths),
    );
    assert.equal(accepted.ok, true);
    if (accepted.ok) {
      assert.deepEqual(
        accepted.artifacts?.map((artifact) => artifact.path).sort(),
        [...exactPaths].sort(),
      );
    }

    const missing = await admitDevelopmentCandidate(
      { start: root, runtime: runtimeFor(state) },
      recoveredTree(root, [manifestPath]),
    );
    assert.equal(missing.ok, false);
    if (!missing.ok) {
      assert.equal(missing.diagnostic.code, "NXHX-CLI-DEV-0010");
      assert.match(missing.diagnostic.message, /different NextJsHx file set/);
    }

    const ownedOutput = manifest.outputs[0];
    assert(ownedOutput !== undefined);
    writeFileSync(
      path.join(root, ...ownedOutput.path.split("/")),
      "// edited after the last successful generation\n",
      "utf8",
    );
    const edited = await admitDevelopmentCandidate(
      { start: root, runtime: runtimeFor(state) },
      recoveredTree(root, exactPaths),
    );
    assert.equal(edited.ok, false);
    if (!edited.ok) {
      assert.equal(edited.diagnostic.code, "NXHX-CLI-DEV-0010");
      assert.match(edited.diagnostic.message, /file changed/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("generation rejects an unowned neighbor in the Genes output tree", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan("Owned"));
    const runtime = runtimeFor(state);
    await runGenerateCommand({ start: root, runtime, validate: false });
    const manifestPath = path.join(root, ".nextjshx/manifest.json");
    const manifestBefore = readFileSync(manifestPath);
    const neighbor = path.join(root, "src-gen/native-neighbor.ts");
    writeFileSync(neighbor, "export const native = true;\n", "utf8");

    await assert.rejects(
      runGenerateCommand({ start: root, runtime, validate: false }),
      (error) => {
        assert(error instanceof OwnershipDiagnosticError, String(error));
        assert.equal(error.diagnostic.code, "NXHX-OWNERSHIP-UNOWNED-0008");
        assert.match(error.message, /unowned file: native-neighbor\.ts/);
        assert.match(error.diagnostic.resolution, /Move the named file/);
        return true;
      },
    );
    assert.equal(
      readFileSync(neighbor, "utf8"),
      "export const native = true;\n",
    );
    assert.deepEqual(readFileSync(manifestPath), manifestBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("generate reports create/update/unchanged/remove after full validation", async () => {
  const root = fixtureRoot();
  try {
    const previous = plan(
      intentValue({
        targetPath: "a/page.tsx",
        segmentPath: "a",
        typeName: "fixture.A",
      }),
      intentValue({
        targetPath: "b/page.tsx",
        segmentPath: "b",
        typeName: "fixture.B",
      }),
      intentValue({
        targetPath: "d/page.tsx",
        segmentPath: "d",
        typeName: "fixture.D",
      }),
    );
    const state = stateFor(previous);
    const runtime = runtimeFor(state);
    await runGenerateCommand({ start: root, runtime, validate: false });

    state.plan = plan(
      intentValue({
        targetPath: "a/page.tsx",
        segmentPath: "a",
        typeName: "fixture.A",
      }),
      Object.assign(
        intentValue({
          targetPath: "b/page.tsx",
          segmentPath: "b",
          typeName: "fixture.B",
        }),
        {
          config: [
            { name: "runtime", value: { kind: "string", value: "edge" } },
          ],
        },
      ),
      intentValue({
        targetPath: "c/page.tsx",
        segmentPath: "c",
        typeName: "fixture.C",
      }),
    );
    state.requests.length = 0;
    const result = await runGenerateCommand({ start: root, runtime });
    assert.equal(result.publication.action, "published");
    assert.deepEqual(result.publication.created, ["src/app/c/page.tsx"]);
    assert.deepEqual(result.publication.updated, ["src/app/b/page.tsx"]);
    assert.deepEqual(result.publication.unchanged, ["src/app/a/page.tsx"]);
    assert.deepEqual(result.publication.removed, ["src/app/d/page.tsx"]);
    assert.equal(result.validation, "passed");
    assert.deepEqual(
      state.requests.map((request) => request.source),
      ["haxe", "next", "tsc", "react-lint"],
    );
    assert.equal(existsSync(path.join(root, "src/app/d/page.tsx")), false);
    assert.equal(
      existsSync(path.join(root, ".nextjshx/transaction.json")),
      false,
    );
    assert.equal(existsSync(path.join(root, ".nextjshx/publish.lock")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("generate owns only src/proxy.ts and refuses an existing native proxy", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(plan(proxyIntentValue()));
    const result = await runGenerateCommand({
      start: root,
      runtime: runtimeFor(state),
      validate: false,
    });
    assert.deepEqual(result.publication.created, ["src/proxy.ts"]);
    assert.match(
      read(root, "src/proxy.ts"),
      /export const proxy: NextJsHxProxy/,
    );
    assert.match(
      read(root, "src/proxy.ts"),
      /export const config: NextJsHxProxyConfig/,
    );
    assert.equal(existsSync(path.join(root, "src/unrelated.ts")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  const collisionRoot = fixtureRoot();
  try {
    const native = "// native proxy must remain untouched\n";
    writeFileSync(path.join(collisionRoot, "src/proxy.ts"), native, "utf8");
    const state = stateFor(plan(proxyIntentValue()));
    await assert.rejects(
      runGenerateCommand({
        start: collisionRoot,
        runtime: runtimeFor(state),
        validate: false,
      }),
      (error) => {
        assert(error instanceof OwnershipDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-OWNERSHIP-UNOWNED-0008");
        assert.equal(error.diagnostic.target, "src/proxy.ts");
        return true;
      },
    );
    assert.equal(read(collisionRoot, "src/proxy.ts"), native);
    assert.equal(
      existsSync(path.join(collisionRoot, ".nextjshx/manifest.json")),
      false,
    );
  } finally {
    rmSync(collisionRoot, { recursive: true, force: true });
  }
});

test("generate leaves live adapters and manifest untouched when Haxe fails", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan("Before"));
    const runtime = runtimeFor(state);
    await runGenerateCommand({ start: root, runtime, validate: false });
    const beforeAdapter = read(root, "src/app/before/page.tsx");
    const beforeManifest = read(root, ".nextjshx/manifest.json");
    state.plan = simplePlan("After");
    state.haxeExit = 2;
    await assert.rejects(
      runGenerateCommand({ start: root, runtime, validate: false }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-HAXE-0003");
        return true;
      },
    );
    assert.equal(read(root, "src/app/before/page.tsx"), beforeAdapter);
    assert.equal(read(root, ".nextjshx/manifest.json"), beforeManifest);
    assert.equal(existsSync(path.join(root, "src/app/after/page.tsx")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("generate restores exact previous bytes when post-publication validation fails", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan("Page", "render"));
    const runtime = runtimeFor(state);
    await runGenerateCommand({ start: root, runtime, validate: false });
    const beforeAdapter = read(root, "src/app/page/page.tsx");
    const beforeManifest = read(root, ".nextjshx/manifest.json");
    state.plan = simplePlan("Page", "renderV2");
    state.nextExit = 1;
    await assert.rejects(
      runGenerateCommand({ start: root, runtime }),
      (error) => {
        assert(error instanceof PublicationDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-TRANSACTION-VALIDATION-0008");
        return true;
      },
    );
    assert.equal(read(root, "src/app/page/page.tsx"), beforeAdapter);
    assert.equal(read(root, ".nextjshx/manifest.json"), beforeManifest);
    assert.equal(
      existsSync(path.join(root, ".nextjshx/transaction.json")),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a tree published with --no-check is checked, not reported as passed, when nothing changed", async (t) => {
  await t.test("generate", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Unchecked"));
      const runtime = runtimeFor(state);
      const unchecked = await runGenerateCommand({
        start: root,
        runtime,
        validate: false,
      });
      assert.equal(unchecked.validation, "skipped");
      const beforeAdapter = read(root, "src/app/unchecked/page.tsx");
      const beforeManifest = read(root, ".nextjshx/manifest.json");

      // Strict TypeScript rejects the tree that --no-check published.
      state.typescriptExit = 1;
      state.requests.length = 0;
      await assert.rejects(
        runGenerateCommand({ start: root, runtime }),
        (error) => {
          assert(error instanceof PublicationDiagnosticError);
          assert.equal(
            error.diagnostic.code,
            "NXHX-TRANSACTION-VALIDATION-0008",
          );
          // What the compiler printed, not only that it failed.
          assert.match(error.diagnostic.actual, /fixture TypeScript failure/);
          assert.match(
            error.diagnostic.message,
            /Nothing was published or restored/,
          );
          // A native TypeScript, tsconfig, or dependency change can fail
          // the check too, so the adapters are not blamed alone.
          assert.doesNotMatch(error.diagnostic.message, /failing adapters/);
          assert.match(
            error.diagnostic.message,
            /a generated adapter, or from an input that NextJsHx does not track: native TypeScript files, tsconfig\.json, or installed dependencies/,
          );
          assert.match(
            error.diagnostic.resolution,
            /^Read the error in the actual field\. Fix what it names: for a generated adapter, change its Haxe source; otherwise fix the native TypeScript file, tsconfig\.json, or the installed dependencies\. Then run the command again\.$/,
          );
          return true;
        },
      );
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe", "next", "tsc"],
      );
      assert.equal(read(root, "src/app/unchecked/page.tsx"), beforeAdapter);
      assert.equal(read(root, ".nextjshx/manifest.json"), beforeManifest);
      assert.equal(
        existsSync(path.join(root, ".nextjshx/transaction.json")),
        false,
      );
      assert.equal(
        existsSync(path.join(root, ".nextjshx/publish.lock")),
        false,
      );

      state.typescriptExit = 0;
      state.requests.length = 0;
      const checked = await runGenerateCommand({ start: root, runtime });
      assert.equal(checked.publication.action, "unchanged");
      assert.equal(checked.validation, "passed");
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe", "next", "tsc", "react-lint"],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("build", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Unchecked"));
      const runtime = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime, validate: false });
      state.requests.length = 0;
      const result = await runBuildCommand({ start: root, runtime });
      assert.equal(result.generation.publication.action, "unchanged");
      assert.equal(result.generation.validation, "passed");
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe", "haxe", "haxe", "next", "tsc", "react-lint", "next-build", "haxe"],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("an adapter edited during the check", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Unchecked"));
      const base = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime: base, validate: false });
      const adapter = path.join(root, "src/app/unchecked/page.tsx");
      const edited = `${read(root, "src/app/unchecked/page.tsx")}// edit\n`;
      // An editor saves the adapter while strict TypeScript runs.
      const delegate = base.processRunner;
      assert(delegate !== undefined);
      const runtime: CommandRuntime = {
        ...base,
        processRunner: (request) => {
          if (request.source === "tsc") {
            writeFileSync(adapter, edited, "utf8");
          }
          return delegate(request);
        },
      };
      const blocked = await cliRun(root, ["generate"], runtime);
      assert.equal(blocked.exit, 1);
      assert.match(
        blocked.stderr,
        /^NXHX-TRANSACTION-STATE-0003: A generated adapter or the ownership manifest changed while the check ran\.$/m,
      );
      assert.match(blocked.stderr, /^target: src\/app\/unchecked\/page\.tsx$/m);
      // This path writes no journal, so the resolution names none to keep.
      assert.match(
        blocked.stderr,
        /^resolution: This run wrote nothing and kept no journal, so the file stays as it is now\. Run the command again when nothing else edits generated files: it checks the file again and says what to do if it still differs\.$/m,
      );
      assert.equal(read(root, "src/app/unchecked/page.tsx"), edited);
      assert.equal(
        existsSync(path.join(root, ".nextjshx/transaction.json")),
        false,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("repair of an intact adapter", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Unchecked"));
      const runtime = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime, validate: false });
      state.requests.length = 0;
      const repaired = await runOwnershipTransferCommand({
        start: root,
        runtime,
        operation: "repair",
        path: "src/app/unchecked/page.tsx",
      });
      assert.equal(repaired.publication.action, "unchanged");
      assert.equal(repaired.validation, "passed");
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe", "next", "tsc", "react-lint"],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test("clean treats a missing manifest as owning nothing", async () => {
  const root = fixtureRoot();
  try {
    const native = path.join(root, "src/app/native/page.tsx");
    mkdirSync(path.dirname(native), { recursive: true });
    writeFileSync(
      native,
      "export default function Native() { return null; }\n",
      "utf8",
    );

    const result = await runCleanCommand({
      start: root,
      runtime: runtimeFor(stateFor(simplePlan("Ignored"))),
    });

    assert.equal(result.action, "no-manifest");
    assert.deepEqual(result.removed, []);
    assert.equal(result.retainedManifest, false);
    assert.equal(existsSync(native), true);
    assert.equal(existsSync(path.join(root, ".nextjshx/manifest.json")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("release, adopt, and repair transfer exactly one planned adapter", async () => {
  const root = fixtureRoot();
  try {
    const ownedPlan = simplePlan("Transfer");
    const state = stateFor(ownedPlan);
    const runtime = runtimeFor(state);
    await runGenerateCommand({ start: root, runtime, validate: false });
    const targetPath = "src/app/transfer/page.tsx";
    const target = path.join(root, targetPath);
    const generated = read(root, targetPath);
    const inode = statSync(target).ino;

    state.plan = plan();
    state.requests.length = 0;
    const released = await runOwnershipTransferCommand({
      start: root,
      runtime,
      operation: "release",
      path: targetPath,
    });
    assert.equal(released.validation, "passed");
    assert.equal(read(root, targetPath), generated);
    assert.equal(statSync(target).ino, inode);
    assert.deepEqual(
      state.requests.map((request) => request.source),
      ["haxe", "next", "tsc", "react-lint"],
    );

    state.plan = ownedPlan;
    state.requests.length = 0;
    const adopted = await runOwnershipTransferCommand({
      start: root,
      runtime,
      operation: "adopt",
      path: targetPath,
    });
    assert.equal(adopted.validation, "passed");
    assert.equal(read(root, targetPath), generated);
    assert.equal(statSync(target).ino, inode);

    writeFileSync(
      target,
      "export default function ReviewedEdit() { return null; }\n",
      "utf8",
    );
    const repaired = await runOwnershipTransferCommand({
      start: root,
      runtime,
      operation: "repair",
      path: targetPath,
    });
    assert.equal(repaired.validation, "passed");
    assert.equal(read(root, targetPath), generated);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

async function cliRun(
  root: string,
  args: readonly string[],
  runtime: CommandRuntime,
): Promise<{
  readonly exit: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  let stdout = "";
  let stderr = "";
  const exit = await runCli(
    args,
    {
      cwd: root,
      stdout: (value) => {
        stdout += value;
      },
      stderr: (value) => {
        stderr += value;
      },
    },
    runtime,
  );
  return { exit, stdout, stderr };
}

// A team that commits its adapters, cloned fresh: Git ignores `.nextjshx/`
// and `src-gen/`, so the clone has the adapters but no ownership manifest.
function pageIntent(name: string): Record<string, unknown> {
  return intentValue({
    targetPath: `${name.toLowerCase()}/page.tsx`,
    segmentPath: name.toLowerCase(),
    typeName: `fixture.${name}`,
  });
}

function simulateFreshClone(root: string): void {
  rmSync(path.join(root, ".nextjshx"), { recursive: true, force: true });
  rmSync(path.join(root, "src-gen"), { recursive: true, force: true });
}

test("adopt --all lets a fresh clone own its committed adapters", async (t) => {
  await t.test("adopts matching adapters in place and creates missing ones", async () => {
    const root = fixtureRoot();
    const state = stateFor(plan(pageIntent("Alpha"), pageIntent("Beta")));
    const runtime = runtimeFor(state);
    try {
      await runGenerateCommand({ start: root, runtime, validate: false });
      const committed = ["src/app/alpha/page.tsx", "src/app/beta/page.tsx"];
      const bytes = new Map(committed.map((file) => [file, read(root, file)]));
      const inodes = new Map(
        committed.map((file) => [file, statSync(path.join(root, file)).ino]),
      );
      simulateFreshClone(root);
      // A teammate later adds a Haxe page whose adapter was never committed.
      state.plan = plan(
        pageIntent("Alpha"),
        pageIntent("Beta"),
        pageIntent("Gamma"),
      );

      // The reported failure: every command refuses the committed adapters.
      for (const command of [
        () => runTypecheckCommand({ start: root, runtime }),
        () => runBuildCommand({ start: root, runtime }),
      ]) {
        await assert.rejects(command(), (error) => {
          assert(error instanceof OwnershipDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-OWNERSHIP-UNOWNED-0008");
          assert.equal(error.diagnostic.target, "src/app/alpha/page.tsx");
          assert.match(error.diagnostic.resolution, /nextjshx adopt --all/);
          // git clean comes last, after its dry run, because it also deletes
          // ignored files that nobody can make again, such as .env.local.
          assert.match(
            error.diagnostic.resolution,
            /adopt --all[^]*by name[^]*git clean -ndX[^]*git clean -fdX[^]*\.env\.local/,
          );
          return true;
        });
      }
      assert.equal(
        existsSync(path.join(root, ".nextjshx/manifest.json")),
        false,
      );

      state.requests.length = 0;
      const adopted = await cliRun(root, ["adopt", "--all", "--json"], runtime);
      assert.equal(adopted.stderr, "");
      assert.equal(adopted.exit, 0);
      const result = (
        JSON.parse(adopted.stdout) as {
          readonly result: {
            readonly command: string;
            readonly path: string | null;
            readonly validation: string;
            readonly publication: {
              readonly adopted: readonly string[];
              readonly created: readonly string[];
              readonly unchanged: readonly string[];
            };
          };
        }
      ).result;
      assert.equal(result.command, "adopt");
      assert.equal(result.path, null);
      assert.equal(result.validation, "passed");
      assert.deepEqual(result.publication.adopted, committed);
      assert.deepEqual(result.publication.unchanged, committed);
      assert.deepEqual(result.publication.created, ["src/app/gamma/page.tsx"]);
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe", "next", "tsc", "react-lint"],
      );
      for (const file of committed) {
        assert.equal(read(root, file), bytes.get(file));
        assert.equal(statSync(path.join(root, file)).ino, inodes.get(file));
      }

      // Oracle: the ordinary commands now see one current, owned tree.
      const typecheck = await runTypecheckCommand({ start: root, runtime });
      assert.equal(typecheck.publication.action, "unchanged");
      assert.deepEqual(typecheck.publication.unchanged, [
        ...committed,
        "src/app/gamma/page.tsx",
      ]);
      const generated = await runGenerateCommand({
        start: root,
        runtime,
        validate: false,
      });
      assert.equal(generated.publication.action, "unchanged");
      const built = await runBuildCommand({ start: root, runtime });
      assert.equal(built.nextBuild, "passed");
      assert.equal(built.generation.publication.action, "unchanged");

      // Running it again adopts nothing and checks the same tree.
      const again = await cliRun(root, ["adopt", "--all"], runtime);
      assert.equal(again.exit, 0);
      assert.match(again.stdout, /^adopt --all: unchanged$/m);
      assert.match(again.stdout, /^adopted \(0\)$/m);
      assert.match(again.stdout, /^validation: passed$/m);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a failed check restores every file of the clone", async () => {
    const root = fixtureRoot();
    const state = stateFor(plan(pageIntent("Alpha"), pageIntent("Beta")));
    const runtime = runtimeFor(state);
    try {
      await runGenerateCommand({ start: root, runtime, validate: false });
      simulateFreshClone(root);
      rmSync(path.join(root, "src/app/beta"), { recursive: true });
      const alpha = read(root, "src/app/alpha/page.tsx");
      // A mode that the publisher never writes, so a rewrite would show.
      const alphaPath = path.join(root, "src/app/alpha/page.tsx");
      chmodSync(alphaPath, 0o640);
      const alphaBefore = statSync(alphaPath);
      state.typescriptExit = 1;
      await assert.rejects(
        runOwnershipTransferCommand({
          start: root,
          runtime,
          operation: "adopt",
          path: null,
        }),
        (error) => {
          assert(error instanceof PublicationDiagnosticError);
          assert.equal(
            error.diagnostic.code,
            "NXHX-TRANSACTION-VALIDATION-0008",
          );
          return true;
        },
      );
      // Every file is restored: the adopted adapter keeps its bytes, inode,
      // and mode, the created adapter is gone, and no manifest exists.
      assert.equal(read(root, "src/app/alpha/page.tsx"), alpha);
      const alphaAfter = statSync(alphaPath);
      assert.equal(alphaAfter.ino, alphaBefore.ino);
      assert.equal(alphaAfter.mode & 0o777, 0o640);
      assert.equal(existsSync(path.join(root, "src/app/beta/page.tsx")), false);
      assert.equal(
        existsSync(path.join(root, ".nextjshx/manifest.json")),
        false,
      );
      assert.equal(
        existsSync(path.join(root, ".nextjshx/transaction.json")),
        false,
      );
      // Folders stay, as after a failed generate: the empty folder of the
      // created adapter, the control folders, and the genes-ts output.
      assert.deepEqual(readdirSync(path.join(root, "src/app/beta")), []);
      assert.deepEqual(readdirSync(path.join(root, ".nextjshx")).sort(), [
        "plans",
        "transactions",
      ]);
      assert.deepEqual(readdirSync(path.join(root, ".nextjshx/plans")), []);
      assert.deepEqual(
        readdirSync(path.join(root, ".nextjshx/transactions")),
        [],
      );
      assert.equal(statSync(path.join(root, "src-gen")).isDirectory(), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a committed adapter that differs by one byte blocks every write", async () => {
    const root = fixtureRoot();
    const state = stateFor(plan(pageIntent("Alpha"), pageIntent("Beta")));
    const runtime = runtimeFor(state);
    try {
      await runGenerateCommand({ start: root, runtime, validate: false });
      simulateFreshClone(root);
      const alpha = read(root, "src/app/alpha/page.tsx");
      const stale = read(root, "src/app/beta/page.tsx").replace(
        "export default",
        "export  default",
      );
      writeFileSync(path.join(root, "src/app/beta/page.tsx"), stale, "utf8");

      state.requests.length = 0;
      const blocked = await cliRun(root, ["adopt", "--all", "--json"], runtime);
      assert.equal(blocked.exit, 1);
      assert.equal(blocked.stdout, "");
      const failure = JSON.parse(blocked.stderr) as {
        readonly error: {
          readonly code: string;
          readonly expected: string;
          readonly actual: string;
        };
        readonly blocked: readonly string[];
      };
      assert.equal(failure.error.code, "NXHX-OWNERSHIP-UNOWNED-0008");
      assert.deepEqual(failure.blocked, ["src/app/beta/page.tsx"]);
      assert.equal(
        failure.error.actual,
        createHash("sha256").update(stale).digest("hex"),
      );
      assert.match(failure.error.expected, /^[0-9a-f]{64}$/);
      assert.notEqual(failure.error.expected, failure.error.actual);
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe"],
      );
      assert.equal(read(root, "src/app/alpha/page.tsx"), alpha);
      assert.equal(read(root, "src/app/beta/page.tsx"), stale);
      assert.equal(
        existsSync(path.join(root, ".nextjshx/manifest.json")),
        false,
      );
      assert.equal(
        existsSync(path.join(root, ".nextjshx/transaction.json")),
        false,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("--all is accepted only by adopt and never with a path", async () => {
    const root = fixtureRoot();
    const runtime = runtimeFor(stateFor(plan(pageIntent("Alpha"))));
    try {
      await assert.rejects(
        runOwnershipTransferCommand({
          start: root,
          runtime,
          operation: "release",
          path: null,
        }),
        (error) => {
          assert(error instanceof CliDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-CLI-USAGE-0001");
          return true;
        },
      );
      for (const args of [
        ["adopt", "--json"],
        ["adopt", "--all", "src/app/alpha/page.tsx", "--json"],
        ["adopt", "src/app/alpha/page.tsx", "--all", "--json"],
        ["adopt", "--all", "--all", "--json"],
        ["release", "--all", "--json"],
        ["generate", "--all", "--json"],
      ]) {
        const usage = await cliRun(root, args, runtime);
        assert.equal(usage.exit, 1, args.join(" "));
        const failure = JSON.parse(usage.stderr) as {
          readonly error: { readonly code: string };
        };
        assert.equal(failure.error.code, "NXHX-CLI-USAGE-0001");
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// A later `git pull` in a repository that commits its adapters. The local
// manifest still records the adapters that this checkout published.
const ALPHA = "src/app/alpha/page.tsx";
const BETA = "src/app/beta/page.tsx";
const MANIFEST = ".nextjshx/manifest.json";

function edgePageIntent(name: string): Record<string, unknown> {
  const intent = pageIntent(name);
  intent.config = [
    { name: "runtime", value: { kind: "string", value: "edge" } },
  ];
  return intent;
}

// The independent oracle: the adapters that a teammate's own checkout
// generates, and commits, for the same Haxe plan.
async function teammateAdapters(
  value: AdapterPlan,
): Promise<ReadonlyMap<string, string>> {
  const teammate = fixtureRoot();
  try {
    await runGenerateCommand({
      start: teammate,
      runtime: runtimeFor(stateFor(value)),
      validate: false,
    });
    const manifest = parseGeneratedOutputManifest(
      JSON.parse(read(teammate, MANIFEST)),
    );
    return new Map(
      manifest.outputs.map((output) => [
        output.path,
        read(teammate, output.path),
      ]),
    );
  } finally {
    rmSync(teammate, { recursive: true, force: true });
  }
}

async function pulledAdapter(
  value: AdapterPlan,
  file: string,
): Promise<string> {
  const bytes = (await teammateAdapters(value)).get(file);
  assert(bytes !== undefined, `the teammate generates ${file}`);
  return bytes;
}

function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

interface AdoptAllJson {
  readonly result: {
    readonly path: string | null;
    readonly recovery: { readonly action: string };
    readonly validation: string;
    readonly publication: {
      readonly action: string;
      readonly adopted: readonly string[];
      readonly created: readonly string[];
      readonly updated: readonly string[];
      readonly unchanged: readonly string[];
      readonly removed: readonly string[];
    };
  };
}

interface FailureJson {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly target: string;
    readonly expected: string;
    readonly actual: string;
    readonly resolution: string;
    readonly mismatches?: ReadonlyArray<{
      readonly code: string;
      readonly target: string;
      readonly expected: string;
      readonly actual: string;
    }>;
  };
  readonly blocked: readonly string[];
}

async function adoptAll(
  root: string,
  runtime: CommandRuntime,
): Promise<AdoptAllJson["result"]> {
  const run = await cliRun(root, ["adopt", "--all", "--json"], runtime);
  assert.equal(run.stderr, "");
  assert.equal(run.exit, 0);
  return (JSON.parse(run.stdout) as AdoptAllJson).result;
}

async function adoptAllFailure(
  root: string,
  runtime: CommandRuntime,
): Promise<FailureJson> {
  const run = await cliRun(root, ["adopt", "--all", "--json"], runtime);
  assert.equal(run.exit, 1);
  assert.equal(run.stdout, "");
  return JSON.parse(run.stderr) as FailureJson;
}

function ownedDigests(root: string): ReadonlyMap<string, string> {
  const manifest = parseGeneratedOutputManifest(
    JSON.parse(read(root, MANIFEST)),
  );
  return new Map(
    manifest.outputs.map((output) => [output.path, output.sha256]),
  );
}

async function assertOrdinaryCommandsRefuse(
  root: string,
  runtime: CommandRuntime,
  code: string,
  target: string,
): Promise<void> {
  for (const command of [
    () => runGenerateCommand({ start: root, runtime, validate: false }),
    () => runTypecheckCommand({ start: root, runtime }),
  ]) {
    await assert.rejects(command(), (error) => {
      assert(error instanceof OwnershipDiagnosticError);
      assert.equal(error.diagnostic.code, code);
      assert.equal(error.diagnostic.target, target);
      assert.match(error.diagnostic.resolution, /nextjshx adopt --all/);
      return true;
    });
  }
}

async function assertCurrentTree(
  root: string,
  runtime: CommandRuntime,
  files: readonly string[],
): Promise<void> {
  const typecheck = await runTypecheckCommand({ start: root, runtime });
  assert.equal(typecheck.publication.action, "unchanged");
  assert.deepEqual(typecheck.publication.unchanged, files);
  const generated = await runGenerateCommand({
    start: root,
    runtime,
    validate: false,
  });
  assert.equal(generated.publication.action, "unchanged");
}

test("adopt --all accepts a pull that changed or deleted committed adapters", async (t) => {
  await t.test("a pulled change equal to the plan becomes owned in place", async () => {
    const root = fixtureRoot();
    const state = stateFor(plan(pageIntent("Alpha"), pageIntent("Beta")));
    const runtime = runtimeFor(state);
    try {
      await runGenerateCommand({ start: root, runtime, validate: false });
      // A teammate changes the Alpha page and commits the Haxe source and
      // its regenerated adapter together. The pull brings both.
      const pulledPlan = plan(edgePageIntent("Alpha"), pageIntent("Beta"));
      const pulled = await pulledAdapter(pulledPlan, ALPHA);
      assert.notEqual(pulled, read(root, ALPHA));
      writeFileSync(path.join(root, ALPHA), pulled, "utf8");
      state.plan = pulledPlan;
      const manifest = read(root, MANIFEST);

      // The reported failure, now with a hint to the supported recovery.
      await assertOrdinaryCommandsRefuse(
        root,
        runtime,
        "NXHX-OWNERSHIP-MODIFIED-0009",
        ALPHA,
      );
      assert.equal(read(root, ALPHA), pulled);
      assert.equal(read(root, MANIFEST), manifest);

      const inode = statSync(path.join(root, ALPHA)).ino;
      state.requests.length = 0;
      const result = await adoptAll(root, runtime);
      assert.equal(result.path, null);
      assert.equal(result.validation, "passed");
      assert.equal(result.publication.action, "published");
      assert.deepEqual(result.publication.adopted, [ALPHA]);
      assert.deepEqual(result.publication.unchanged, [ALPHA, BETA]);
      assert.deepEqual(result.publication.created, []);
      assert.deepEqual(result.publication.updated, []);
      assert.deepEqual(result.publication.removed, []);
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe", "next", "tsc", "react-lint"],
      );
      assert.equal(read(root, ALPHA), pulled);
      assert.equal(statSync(path.join(root, ALPHA)).ino, inode);
      assert.equal(ownedDigests(root).get(ALPHA), sha256Text(pulled));
      await assertCurrentTree(root, runtime, [ALPHA, BETA]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a pulled deletion that the plan also drops leaves the manifest", async () => {
    const root = fixtureRoot();
    const state = stateFor(plan(pageIntent("Alpha"), pageIntent("Beta")));
    const runtime = runtimeFor(state);
    try {
      await runGenerateCommand({ start: root, runtime, validate: false });
      const alpha = read(root, ALPHA);
      // A teammate removes the Beta page from Haxe; their generate deletes
      // its adapter, and the pull deletes it here.
      state.plan = plan(pageIntent("Alpha"));
      rmSync(path.join(root, "src/app/beta"), { recursive: true });

      await assertOrdinaryCommandsRefuse(
        root,
        runtime,
        "NXHX-OWNERSHIP-MISSING-0010",
        BETA,
      );
      assert.deepEqual([...ownedDigests(root).keys()], [ALPHA, BETA]);

      state.requests.length = 0;
      const result = await adoptAll(root, runtime);
      assert.equal(result.publication.action, "published");
      assert.deepEqual(result.publication.removed, [BETA]);
      assert.deepEqual(result.publication.unchanged, [ALPHA]);
      assert.deepEqual(result.publication.adopted, []);
      assert.deepEqual(result.publication.created, []);
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe", "next", "tsc", "react-lint"],
      );
      assert.equal(read(root, ALPHA), alpha);
      assert.equal(existsSync(path.join(root, BETA)), false);
      assert.deepEqual([...ownedDigests(root).keys()], [ALPHA]);
      await assertCurrentTree(root, runtime, [ALPHA]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a pulled change that matches neither stops until the user decides", async () => {
    const root = fixtureRoot();
    const state = stateFor(plan(pageIntent("Alpha"), pageIntent("Beta")));
    const runtime = runtimeFor(state);
    try {
      await runGenerateCommand({ start: root, runtime, validate: false });
      const recorded = ownedDigests(root).get(ALPHA);
      // The pull brings Alpha bytes that neither the manifest records nor
      // the local Haxe plans, for example a hand edit to the adapter.
      const pulledPlan = plan(edgePageIntent("Alpha"), pageIntent("Beta"));
      const planned = await pulledAdapter(pulledPlan, ALPHA);
      const conflicting = planned.replace("export default", "export  default");
      assert.notEqual(conflicting, planned);
      writeFileSync(path.join(root, ALPHA), conflicting, "utf8");
      state.plan = pulledPlan;
      const manifest = read(root, MANIFEST);

      state.requests.length = 0;
      const failure = await adoptAllFailure(root, runtime);
      assert.equal(failure.error.code, "NXHX-OWNERSHIP-MODIFIED-0009");
      assert.deepEqual(failure.blocked, [ALPHA]);
      assert.equal(failure.error.actual, sha256Text(conflicting));
      assert(recorded !== undefined);
      assert.match(failure.error.expected, new RegExp(recorded));
      assert.match(failure.error.expected, new RegExp(sha256Text(planned)));
      assert.match(failure.error.resolution, /delete the file/);
      assert.match(failure.error.resolution, /nextjshx adopt --all/);
      assert.match(
        failure.error.resolution,
        /this loses any change that Git has not committed/,
      );
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe"],
      );
      assert.equal(read(root, ALPHA), conflicting);
      assert.equal(read(root, MANIFEST), manifest);
      assert.equal(
        existsSync(path.join(root, ".nextjshx/transaction.json")),
        false,
      );

      // The user's explicit decision: drop the pulled bytes. Then the same
      // command writes the planned adapter.
      rmSync(path.join(root, ALPHA));
      const result = await adoptAll(root, runtime);
      assert.deepEqual(result.publication.created, [ALPHA]);
      assert.deepEqual(result.publication.unchanged, [BETA]);
      assert.deepEqual(result.publication.adopted, []);
      assert.equal(read(root, ALPHA), planned);
      await assertCurrentTree(root, runtime, [ALPHA, BETA]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a changed adapter that the plan drops is a conflict too", async () => {
    const root = fixtureRoot();
    const state = stateFor(plan(pageIntent("Alpha"), pageIntent("Beta")));
    const runtime = runtimeFor(state);
    try {
      await runGenerateCommand({ start: root, runtime, validate: false });
      const edited = read(root, BETA).replace(
        "export default",
        "export  default",
      );
      writeFileSync(path.join(root, BETA), edited, "utf8");
      state.plan = plan(pageIntent("Alpha"));

      const failure = await adoptAllFailure(root, runtime);
      assert.equal(failure.error.code, "NXHX-OWNERSHIP-MODIFIED-0009");
      assert.deepEqual(failure.blocked, [BETA]);
      assert.match(failure.error.expected, /missing/);
      // The plan drops the path, so the bytes cannot stay owned. The
      // resolution says how to keep them as a handwritten file, and that a
      // deletion loses an uncommitted edit.
      assert.match(
        failure.error.resolution,
        /The Haxe plan no longer has this path, so NextJsHx cannot keep owning these bytes\. To drop them, delete the file and run nextjshx adopt --all again; this loses any change that Git has not committed\. To keep them as a handwritten file, move the file out of the project, run nextjshx adopt --all, then move the file back\./,
      );
      assert.equal(read(root, BETA), edited);

      rmSync(path.join(root, BETA));
      const result = await adoptAll(root, runtime);
      assert.deepEqual(result.publication.removed, [BETA]);
      assert.deepEqual([...ownedDigests(root).keys()], [ALPHA]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("every file that adopt --all cannot accept is reported in one run", async () => {
    const root = fixtureRoot();
    const state = stateFor(plan(pageIntent("Alpha"), pageIntent("Beta")));
    const runtime = runtimeFor(state);
    const gammaPath = "src/app/gamma/page.tsx";
    try {
      await runGenerateCommand({ start: root, runtime, validate: false });
      const recorded = ownedDigests(root);
      // The pull brings hand edits to two owned adapters and a stale copy
      // of a new adapter that this checkout does not own.
      const extraSpace = (value: string): string =>
        value.replace("export default", "export  default");
      const alpha = extraSpace(read(root, ALPHA));
      const beta = extraSpace(read(root, BETA));
      writeFileSync(path.join(root, ALPHA), alpha, "utf8");
      writeFileSync(path.join(root, BETA), beta, "utf8");
      state.plan = plan(
        pageIntent("Alpha"),
        pageIntent("Beta"),
        pageIntent("Gamma"),
      );
      const plannedGamma = await pulledAdapter(state.plan, gammaPath);
      const gamma = extraSpace(plannedGamma);
      mkdirSync(path.join(root, "src/app/gamma"));
      writeFileSync(path.join(root, gammaPath), gamma, "utf8");
      const manifest = read(root, MANIFEST);

      state.requests.length = 0;
      const failure = await adoptAllFailure(root, runtime);
      assert.deepEqual(failure.blocked, [ALPHA, BETA, gammaPath]);
      // The first file in path order gives the code and the other fields.
      assert.equal(failure.error.code, "NXHX-OWNERSHIP-MODIFIED-0009");
      assert.equal(failure.error.target, ALPHA);
      assert.match(
        failure.error.message,
        / adopt --all found 3 files that it cannot accept, and wrote nothing\. mismatches lists each one\.$/,
      );
      assert.deepEqual(
        failure.error.mismatches?.map((mismatch) => [
          mismatch.code,
          mismatch.target,
          mismatch.expected,
          mismatch.actual,
        ]),
        [
          [
            "NXHX-OWNERSHIP-MODIFIED-0009",
            ALPHA,
            `recorded ${recorded.get(ALPHA)} or planned ${recorded.get(ALPHA)}`,
            sha256Text(alpha),
          ],
          [
            "NXHX-OWNERSHIP-MODIFIED-0009",
            BETA,
            `recorded ${recorded.get(BETA)} or planned ${recorded.get(BETA)}`,
            sha256Text(beta),
          ],
          [
            "NXHX-OWNERSHIP-UNOWNED-0008",
            gammaPath,
            sha256Text(plannedGamma),
            sha256Text(gamma),
          ],
        ],
      );
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe"],
      );

      // The human output lists each file with its digests too.
      const human = await cliRun(root, ["adopt", "--all"], runtime);
      assert.equal(human.exit, 1);
      assert.match(
        human.stderr,
        /^blocked \(3\)\n {2}src\/app\/alpha\/page\.tsx\n {2}src\/app\/beta\/page\.tsx\n {2}src\/app\/gamma\/page\.tsx\n/,
      );
      assert.match(
        human.stderr,
        new RegExp(
          "^mismatches \\(3\\)\\n" +
            "  src/app/alpha/page\\.tsx \\(NXHX-OWNERSHIP-MODIFIED-0009\\)\\n" +
            `    expected: recorded ${recorded.get(ALPHA)} or planned ${recorded.get(ALPHA)}\\n` +
            `    actual: ${sha256Text(alpha)}\\n` +
            "  src/app/beta/page\\.tsx \\(NXHX-OWNERSHIP-MODIFIED-0009\\)\\n" +
            `    expected: recorded ${recorded.get(BETA)} or planned ${recorded.get(BETA)}\\n` +
            `    actual: ${sha256Text(beta)}\\n` +
            "  src/app/gamma/page\\.tsx \\(NXHX-OWNERSHIP-UNOWNED-0008\\)\\n" +
            `    expected: ${sha256Text(plannedGamma)}\\n` +
            `    actual: ${sha256Text(gamma)}\\n` +
            "docs: docs/generated-output-ownership\\.md$",
          "m",
        ),
      );
      // Nothing was written.
      assert.equal(read(root, ALPHA), alpha);
      assert.equal(read(root, BETA), beta);
      assert.equal(read(root, gammaPath), gamma);
      assert.equal(read(root, MANIFEST), manifest);

      // After the user deletes all three, one run creates them from the plan.
      for (const file of [ALPHA, BETA, gammaPath]) {
        rmSync(path.join(root, file));
      }
      const result = await adoptAll(root, runtime);
      assert.deepEqual(result.publication.created, [ALPHA, BETA, gammaPath]);
      assert.equal(read(root, gammaPath), plannedGamma);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a failed check or a crash restores the pulled tree exactly", async () => {
    const root = fixtureRoot();
    const state = stateFor(plan(pageIntent("Alpha"), pageIntent("Beta")));
    const runtime = runtimeFor(state);
    try {
      await runGenerateCommand({ start: root, runtime, validate: false });
      // One pull changes Alpha and deletes Beta.
      const pulledPlan = plan(edgePageIntent("Alpha"));
      const pulled = await pulledAdapter(pulledPlan, ALPHA);
      writeFileSync(path.join(root, ALPHA), pulled, "utf8");
      rmSync(path.join(root, "src/app/beta"), { recursive: true });
      state.plan = pulledPlan;
      const manifest = read(root, MANIFEST);
      const assertPulledTree = (): void => {
        assert.equal(read(root, ALPHA), pulled);
        assert.equal(existsSync(path.join(root, BETA)), false);
        assert.equal(read(root, MANIFEST), manifest);
      };

      state.typescriptExit = 1;
      await assert.rejects(
        runOwnershipTransferCommand({
          start: root,
          runtime,
          operation: "adopt",
          path: null,
        }),
        (error) => {
          assert(error instanceof PublicationDiagnosticError);
          assert.equal(
            error.diagnostic.code,
            "NXHX-TRANSACTION-VALIDATION-0008",
          );
          return true;
        },
      );
      assertPulledTree();
      assert.equal(
        existsSync(path.join(root, ".nextjshx/transaction.json")),
        false,
      );

      state.typescriptExit = 0;
      await assert.rejects(
        runOwnershipTransferCommand({
          start: root,
          runtime,
          operation: "adopt",
          path: null,
          faultInjector(point): void {
            if (point.kind === "manifest-published") {
              throw new PublicationCrashSimulationError(point);
            }
          },
        }),
        PublicationCrashSimulationError,
      );
      assert.equal(
        existsSync(path.join(root, ".nextjshx/transaction.json")),
        true,
      );

      const result = await adoptAll(root, runtime);
      assert.equal(result.recovery.action, "rolled-back");
      assert.deepEqual(result.publication.adopted, [ALPHA]);
      assert.deepEqual(result.publication.removed, [BETA]);
      assert.equal(read(root, ALPHA), pulled);
      assert.deepEqual([...ownedDigests(root).keys()], [ALPHA]);
      await assertCurrentTree(root, runtime, [ALPHA]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a file that comes back during an interrupted run can be moved away", async () => {
    const root = fixtureRoot();
    const outside = mkdtempSync(path.join(os.tmpdir(), "nextjshx-outside-"));
    const state = stateFor(plan(pageIntent("Alpha"), pageIntent("Beta")));
    const runtime = runtimeFor(state);
    try {
      await runGenerateCommand({ start: root, runtime, validate: false });
      // A pull deletes Beta and its Haxe page; adopt --all is interrupted
      // after it replaced the manifest.
      const beta = read(root, BETA);
      rmSync(path.join(root, BETA));
      state.plan = plan(pageIntent("Alpha"));
      await assert.rejects(
        runOwnershipTransferCommand({
          start: root,
          runtime,
          operation: "adopt",
          path: null,
          faultInjector(point): void {
            if (point.kind === "manifest-published") {
              throw new PublicationCrashSimulationError(point);
            }
          },
        }),
        PublicationCrashSimulationError,
      );
      // The file comes back before the recovery, for example from Git.
      writeFileSync(path.join(root, BETA), beta, "utf8");

      const failure = await adoptAllFailure(root, runtime);
      assert.equal(failure.error.code, "NXHX-TRANSACTION-STATE-0003");
      assert.equal(failure.error.target, BETA);
      // Both journaled states are "missing", so the state is named once.
      assert.equal(failure.error.expected, "missing");
      assert.equal(
        failure.error.resolution,
        "Recovery can go on when this file is missing. Move the file out of the project and run the command again, so that recovery can finish. Then move the file back if you want to keep it, and follow the next diagnostic if one names it.",
      );
      assert.equal(read(root, BETA), beta);

      // Following the resolution finishes the recovery and the command.
      renameSync(path.join(root, BETA), path.join(outside, "page.tsx"));
      const result = await adoptAll(root, runtime);
      assert.equal(result.recovery.action, "rolled-back");
      assert.deepEqual(result.publication.removed, [BETA]);
      assert.deepEqual([...ownedDigests(root).keys()], [ALPHA]);
      // Moved back, the file is a handwritten file that nothing owns.
      renameSync(path.join(outside, "page.tsx"), path.join(root, BETA));
      const generated = await runGenerateCommand({
        start: root,
        runtime,
        validate: false,
      });
      assert.equal(generated.publication.action, "unchanged");
      assert.equal(read(root, BETA), beta);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

test("clean transactionally removes verified outputs and retains native siblings", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan("Owned"));
    const runtime = runtimeFor(state);
    await runGenerateCommand({ start: root, runtime, validate: false });
    const native = path.join(root, "src/app/owned/native.ts");
    writeFileSync(native, "export const native = true;\n", "utf8");

    const result = await runCleanCommand({ start: root, runtime });

    assert.equal(result.action, "cleaned");
    assert.deepEqual(result.removed, ["src/app/owned/page.tsx"]);
    assert.equal(result.retainedManifest, true);
    assert.equal(existsSync(path.join(root, "src/app/owned/page.tsx")), false);
    assert.equal(readFileSync(native, "utf8"), "export const native = true;\n");
    const manifest = JSON.parse(
      readFileSync(path.join(root, ".nextjshx/manifest.json"), "utf8"),
    ) as {
      readonly compilerOutputs: readonly unknown[];
      readonly outputs: readonly unknown[];
    };
    assert.deepEqual(manifest.compilerOutputs, []);
    assert.deepEqual(manifest.outputs, []);

    const repeated = await runCleanCommand({ start: root, runtime });
    assert.equal(repeated.action, "already-empty");
    assert.deepEqual(repeated.removed, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("clean preflights the complete ownership set before deleting any output", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(
      plan(
        intentValue({
          targetPath: "first/page.tsx",
          segmentPath: "first",
          typeName: "fixture.First",
        }),
        intentValue({
          targetPath: "second/page.tsx",
          segmentPath: "second",
          typeName: "fixture.Second",
        }),
      ),
    );
    const runtime = runtimeFor(state);
    await runGenerateCommand({ start: root, runtime, validate: false });
    const first = read(root, "src/app/first/page.tsx");
    const manifest = read(root, ".nextjshx/manifest.json");
    writeFileSync(
      path.join(root, "src/app/second/page.tsx"),
      "export default function ReviewedEdit() { return null; }\n",
      "utf8",
    );

    await assert.rejects(runCleanCommand({ start: root, runtime }), (error) => {
      assert(error instanceof OwnershipDiagnosticError);
      assert.equal(error.diagnostic.code, "NXHX-OWNERSHIP-MODIFIED-0009");
      assert.equal(error.diagnostic.target, "src/app/second/page.tsx");
      return true;
    });

    assert.equal(read(root, "src/app/first/page.tsx"), first);
    assert.match(read(root, "src/app/second/page.tsx"), /ReviewedEdit/);
    assert.equal(read(root, ".nextjshx/manifest.json"), manifest);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test(
  "clean rejects a symlinked owned target without deleting another verified output",
  { skip: process.platform === "win32" },
  async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(
        plan(
          intentValue({
            targetPath: "first/page.tsx",
            segmentPath: "first",
            typeName: "fixture.First",
          }),
          intentValue({
            targetPath: "second/page.tsx",
            segmentPath: "second",
            typeName: "fixture.Second",
          }),
        ),
      );
      const runtime = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime, validate: false });
      const first = read(root, "src/app/first/page.tsx");
      const second = path.join(root, "src/app/second/page.tsx");
      const outside = path.join(root, "outside.tsx");
      writeFileSync(outside, "export const outside = true;\n", "utf8");
      rmSync(second, { force: true });
      symlinkSync(outside, second);

      await assert.rejects(
        runCleanCommand({ start: root, runtime }),
        (error) => {
          assert(error instanceof OwnershipDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-OWNERSHIP-SYMLINK-0006");
          return true;
        },
      );

      assert.equal(read(root, "src/app/first/page.tsx"), first);
      assert.equal(
        readFileSync(outside, "utf8"),
        "export const outside = true;\n",
      );
      assert.equal(lstatSync(second).isSymbolicLink(), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

for (const cleanCrash of ["output", "manifest"] as const) {
  test(`clean recovers a simulated crash after ${cleanCrash} publication`, async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("CrashClean"));
      const runtime = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime, validate: false });
      const adapter = read(root, "src/app/crashclean/page.tsx");
      const manifest = read(root, ".nextjshx/manifest.json");

      await assert.rejects(
        runCleanCommand({
          start: root,
          runtime,
          faultInjector(point): void {
            if (
              (cleanCrash === "output" && point.kind === "output-published") ||
              (cleanCrash === "manifest" && point.kind === "manifest-published")
            ) {
              throw new PublicationCrashSimulationError(point);
            }
          },
        }),
        PublicationCrashSimulationError,
      );
      assert.equal(
        existsSync(path.join(root, ".nextjshx/transaction.json")),
        true,
      );

      const completed = await runCleanCommand({ start: root, runtime });
      assert.equal(completed.recovery.action, "rolled-back");
      assert.equal(completed.action, "cleaned");
      assert.equal(
        existsSync(path.join(root, "src/app/crashclean/page.tsx")),
        false,
      );
      assert.equal(
        existsSync(path.join(root, ".nextjshx/transaction.json")),
        false,
      );
      assert.notEqual(adapter.length, 0);
      assert.notEqual(manifest.length, 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("typecheck compiles Haxe, verifies current adapters, then runs Next and tsc without publication", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan("Fresh"));
    const runtime = runtimeFor(state);
    await runGenerateCommand({ start: root, runtime, validate: false });
    const beforeAdapter = read(root, "src/app/fresh/page.tsx");
    const beforeManifest = read(root, ".nextjshx/manifest.json");
    state.requests.length = 0;
    const result = await runTypecheckCommand({ start: root, runtime });
    assert.deepEqual(result.publication.unchanged, ["src/app/fresh/page.tsx"]);
    assert.deepEqual(
      state.requests.map((request) => request.source),
      ["haxe", "next", "tsc", "react-lint"],
    );
    const haxeRequest = state.requests[0];
    assert(haxeRequest !== undefined);
    assert.equal(haxeRequest.args.includes("--no-output"), false);
    assert(
      haxeRequest.args.includes(APP_ROOT_DEFINE),
      "Haxe receives the discovered App Router root",
    );
    assert(
      haxeRequest.args.includes(GENERATED_ROOT_DEFINE),
      "Haxe receives the configured generated root",
    );
    assert.equal(read(root, "src/app/fresh/page.tsx"), beforeAdapter);
    assert.equal(read(root, ".nextjshx/manifest.json"), beforeManifest);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** The real TypeScript compiler of the CLI's tests: an oracle for tsc. */
const REAL_TSC = path.join(
  path.dirname(createRequire(import.meta.url).resolve("typescript")),
  "../bin/tsc6",
);

/**
 * What the installed `next typegen` writes for an app whose next.config sets
 * `distDir: "build"`: the first line of `build/types/routes.d.ts` and the
 * `include` of tsconfig.json. The typecheck finds a custom `distDir` by both
 * (nextTypeDistDirs and nextWroteRouteTypes in commands.ts), so a Next
 * release that changes either one fails these tests, not the typecheck of a
 * user's app (nxhx-s8y.1.118).
 */
function installedNextTypegen(): {
  readonly header: string;
  readonly include: readonly unknown[];
} {
  const resolve = createRequire(import.meta.url).resolve;
  const root = mkdtempSync(path.join(os.tmpdir(), "nextjshx-typegen-"));
  try {
    mkdirSync(path.join(root, "app"));
    writeFileSync(
      path.join(root, "app/page.tsx"),
      "export default function Page() {\n  return null;\n}\n",
    );
    writeFileSync(
      path.join(root, "next.config.mjs"),
      'export default { distDir: "build" };\n',
    );
    writeJson(path.join(root, "package.json"), {
      name: "nextjshx-typegen-oracle",
      private: true,
    });
    // Next installs TypeScript and the React packages when it cannot find
    // them in the app, so the app links the installed ones.
    for (const name of [
      "react",
      "react-dom",
      "typescript",
      "@types/node",
      "@types/react",
    ]) {
      const link = path.join(root, "node_modules", ...name.split("/"));
      mkdirSync(path.dirname(link), { recursive: true });
      symlinkSync(path.dirname(resolve(`${name}/package.json`)), link, "dir");
    }
    const next = path.join(
      path.dirname(resolve("next/package.json")),
      "dist/bin/next",
    );
    // If a link above is missing, Next runs its package manager to install
    // the package. npm, offline and with an empty cache, then fails at once
    // instead of fetching the package from the network (nxhx-s8y.1.121).
    const result = spawnSync(process.execPath, [next, "typegen", "."], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        NEXT_TELEMETRY_DISABLED: "1",
        npm_config_user_agent: "npm",
        npm_config_offline: "true",
        npm_config_cache: path.join(root, ".npm-cache"),
      },
    });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    const header = readFileSync(
      path.join(root, "build/types/routes.d.ts"),
      "utf8",
    ).split("\n")[0];
    const tsconfig: unknown = JSON.parse(
      readFileSync(path.join(root, "tsconfig.json"), "utf8"),
    );
    assert(
      typeof tsconfig === "object" &&
        tsconfig !== null &&
        "include" in tsconfig &&
        Array.isArray(tsconfig.include),
      "next typegen wrote no include list",
    );
    assert(header !== undefined);
    return { header, include: tsconfig.include };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** A fake toolchain whose TypeScript checks run the real compiler. */
function realTypescript(state: FakeToolchain): CommandRuntime {
  const fake = runtimeFor(state);
  const fakeRunner = fake.processRunner;
  assert(fakeRunner !== undefined);
  return {
    ...fake,
    typescriptCommand: { command: process.execPath, argsPrefix: [REAL_TSC] },
    processRunner: (request) =>
      request.source === "tsc" ? runProcess(request) : fakeRunner(request),
  };
}

/** Plain `tsc --project tsconfig.json --noEmit`, the result to match. */
function plainTsc(root: string): ProcessResult {
  return runProcess({
    command: process.execPath,
    args: [
      REAL_TSC,
      "--project",
      "tsconfig.json",
      "--noEmit",
      "--incremental",
      "false",
    ],
    cwd: root,
    source: "tsc",
  });
}

test("typecheck and build check Next's production route types after next dev", async (t) => {
  // The real TypeScript compiler is the oracle here: after `next dev`, both
  // `.next/types` and `.next/dev/types` hold Next's global route types, and
  // tsconfig.json includes both folders.
  // The installed `next typegen` is the oracle for what NextJsHx reads to
  // confirm a `distDir`: the include pair, and the first line of the
  // routes.d.ts that it writes to `<distDir>/types` before each check.
  const typegen = installedNextTypegen();
  for (const entry of ["build/types/**/*.ts", "build/dev/types/**/*.ts"]) {
    assert(
      typegen.include.includes(entry),
      `next typegen no longer adds ${entry}: ${JSON.stringify(typegen.include)}`,
    );
  }
  // Shaped like the routes.d.ts that Next writes to both folders, with the
  // first line of the real one. Its other lines need React's types, which
  // these fixtures do not install.
  const routeTypes = [
    typegen.header,
    "// Do not edit this file manually",
    'type LayoutRoutes = "/";',
    "declare global {",
    "  type LayoutProps<LayoutRoute extends LayoutRoutes> = { route: LayoutRoute };",
    "}",
    "export {};",
    "",
  ].join("\n");
  // Next writes its route types to `<distDir>/types` and
  // `<distDir>/dev/types`, and adds both folders to `include`.
  const project = (
    distDir = ".next",
  ): { root: string; state: FakeToolchain } => {
    const root = fixtureRoot();
    writeJson(path.join(root, "tsconfig.json"), {
      compilerOptions: {
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        incremental: true,
      },
      include: [
        "src/index.ts",
        `${distDir}/types/**/*.ts`,
        `${distDir}/dev/types/**/*.ts`,
      ],
    });
    for (const folder of [`${distDir}/types`, `${distDir}/dev/types`]) {
      mkdirSync(path.join(root, folder), { recursive: true });
      writeFileSync(
        path.join(root, folder, "routes.d.ts"),
        routeTypes,
        "utf8",
      );
    }
    return { root, state: stateFor(simplePlan("Fresh")) };
  };
  await t.test("plain tsc reports the duplicate declarations", () => {
    const { root } = project();
    try {
      const result = plainTsc(root);
      assert.notEqual(result.exitCode, 0);
      assert.match(
        result.stdout,
        /\.next\/dev\/types\/routes\.d\.ts\(\d+,\d+\): error TS2300: Duplicate identifier 'LayoutProps'/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("typecheck and build skip only the development route types", async () => {
    const { root, state } = project();
    try {
      const tsconfig = read(root, "tsconfig.json");
      const runtime = realTypescript(state);
      const typecheck = await runTypecheckCommand({ start: root, runtime });
      assert.equal(typecheck.typescript, "passed");
      const build = await runBuildCommand({ start: root, runtime });
      assert.equal(build.nextBuild, "passed");
      // tsconfig.json stays as Next wrote it, the development types stay for
      // the editor, the incremental cache stays where tsc keeps it, and no
      // private project stays behind.
      assert.equal(read(root, "tsconfig.json"), tsconfig);
      assert.equal(read(root, ".next/dev/types/routes.d.ts"), routeTypes);
      assert(existsSync(path.join(root, "tsconfig.tsbuildinfo")));
      assert.deepEqual(readdirSync(path.join(root, ".nextjshx/plans")), []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a duplicate in the production route types still fails", async () => {
    const { root, state } = project();
    try {
      // skipLibCheck stays false for every production declaration file.
      writeFileSync(
        path.join(root, ".next/types/copy.d.ts"),
        routeTypes,
        "utf8",
      );
      await assert.rejects(
        runTypecheckCommand({ start: root, runtime: realTypescript(state) }),
        (error) => {
          assert(error instanceof CliDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-CLI-TYPECHECK-0006");
          assert.match(
            error.diagnostic.actual,
            /\.next\/types\/copy\.d\.ts\(\d+,\d+\): error TS2300: Duplicate identifier 'LayoutProps'/,
          );
          assert.doesNotMatch(error.diagnostic.actual, /\.next\/dev\//);
          return true;
        },
      );
      assert.deepEqual(readdirSync(path.join(root, ".nextjshx/plans")), []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // A custom `distDir` in next.config moves both folders. `out/dev` ends in
  // `/dev`, so its production types are in `out/dev/types` and its
  // development types in `out/dev/dev/types`.
  for (const distDir of ["build", "out/dev"]) {
    const escaped = distDir.replaceAll("/", "\\/");
    await t.test(`distDir ${distDir}: plain tsc reports the duplicate declarations`, () => {
      const { root } = project(distDir);
      try {
        const result = plainTsc(root);
        assert.notEqual(result.exitCode, 0);
        assert.match(
          result.stdout,
          new RegExp(`${escaped}\\/dev\\/types\\/routes\\.d\\.ts\\(\\d+,\\d+\\): error TS2300`),
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    await t.test(`distDir ${distDir}: typecheck and build skip only its development route types`, async () => {
      const { root, state } = project(distDir);
      try {
        const runtime = realTypescript(state);
        const typecheck = await runTypecheckCommand({ start: root, runtime });
        assert.equal(typecheck.typescript, "passed");
        const build = await runBuildCommand({ start: root, runtime });
        assert.equal(build.nextBuild, "passed");
        assert.deepEqual(readdirSync(path.join(root, ".nextjshx/plans")), []);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    await t.test(`distDir ${distDir}: a duplicate in its production route types still fails`, async () => {
      const { root, state } = project(distDir);
      try {
        writeFileSync(
          path.join(root, distDir, "types/copy.d.ts"),
          routeTypes,
          "utf8",
        );
        await assert.rejects(
          runTypecheckCommand({ start: root, runtime: realTypescript(state) }),
          (error) => {
            assert(error instanceof CliDiagnosticError);
            assert.equal(error.diagnostic.code, "NXHX-CLI-TYPECHECK-0006");
            assert.match(
              error.diagnostic.actual,
              new RegExp(`${escaped}\\/types\\/copy\\.d\\.ts\\(\\d+,\\d+\\): error TS2300`),
            );
            assert.doesNotMatch(
              error.diagnostic.actual,
              new RegExp(`${escaped}\\/dev\\/types\\/`),
            );
            return true;
          },
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }

  // An include pair of the application's own folders has the shape of a
  // `distDir`, but no `next typegen` wrote route types into `lib/types`.
  // So `lib/dev/types` is the application's code, and tsc checks it.
  await t.test("an application's own X/types and X/dev/types folders are checked", async () => {
    const { root, state } = project();
    try {
      writeJson(path.join(root, "tsconfig.json"), {
        compilerOptions: {
          strict: true,
          noEmit: true,
          skipLibCheck: false,
          incremental: true,
        },
        include: [
          "src/index.ts",
          ".next/types/**/*.ts",
          ".next/dev/types/**/*.ts",
          "lib/types/**/*.ts",
          "lib/dev/types/**/*.ts",
        ],
      });
      for (const folder of ["lib/types", "lib/dev/types"]) {
        mkdirSync(path.join(root, folder), { recursive: true });
      }
      writeFileSync(
        path.join(root, "lib/types/routes.d.ts"),
        "export type Route = string;\n",
        "utf8",
      );
      writeFileSync(
        path.join(root, "lib/dev/types/broken.ts"),
        'export const port: number = "3000";\n',
        "utf8",
      );
      const oracle = plainTsc(root);
      assert.match(
        oracle.stdout,
        /lib\/dev\/types\/broken\.ts\(1,14\): error TS2322/,
      );
      await assert.rejects(
        runTypecheckCommand({ start: root, runtime: realTypescript(state) }),
        (error) => {
          assert(error instanceof CliDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-CLI-TYPECHECK-0006");
          assert.match(
            error.diagnostic.actual,
            /lib\/dev\/types\/broken\.ts\(1,14\): error TS2322/,
          );
          // Next's development route types are still left out.
          assert.doesNotMatch(error.diagnostic.actual, /\.next\/dev\//);
          return true;
        },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test("typecheck checks a project with references as plain tsc does", async (t) => {
  // A referenced project keeps its own compiler options: tsc reads its
  // declaration output, not its source. This library is not strict.
  const project = (built: boolean): { root: string; state: FakeToolchain } => {
    const root = fixtureRoot();
    writeJson(path.join(root, "lib/tsconfig.json"), {
      compilerOptions: {
        composite: true,
        strict: false,
        declaration: true,
        outDir: "dist",
        rootDir: ".",
      },
      include: ["index.ts"],
    });
    writeFileSync(
      path.join(root, "lib/index.ts"),
      "export function twice(value) {\n  return value + value;\n}\n",
      "utf8",
    );
    writeFileSync(
      path.join(root, "src/index.ts"),
      'import { twice } from "../lib/index.js";\n\nexport const four: number = twice(2);\n',
      "utf8",
    );
    writeJson(path.join(root, "tsconfig.json"), {
      compilerOptions: { strict: true, noEmit: true },
      include: [".next/types/**/*.ts", ".next/dev/types/**/*.ts", "src/**/*.ts"],
      references: [{ path: "./lib" }],
    });
    if (built) {
      const build = runProcess({
        command: process.execPath,
        args: [REAL_TSC, "--build", "lib"],
        cwd: root,
        source: "tsc",
      });
      assert.equal(build.exitCode, 0, build.stdout);
    }
    return { root, state: stateFor(simplePlan("Fresh")) };
  };

  await t.test("a built reference passes, as it does for plain tsc", async () => {
    const { root, state } = project(true);
    try {
      assert.equal(plainTsc(root).exitCode, 0, "the oracle passes");
      const result = await runTypecheckCommand({
        start: root,
        runtime: realTypescript(state),
      });
      assert.equal(result.typescript, "passed");
      assert.deepEqual(readdirSync(path.join(root, ".nextjshx/plans")), []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a reference that is not built fails, as it does for plain tsc", async () => {
    const { root, state } = project(false);
    try {
      const oracle = plainTsc(root);
      assert.notEqual(oracle.exitCode, 0);
      assert.match(oracle.stdout, /error TS6305/);
      await assert.rejects(
        runTypecheckCommand({ start: root, runtime: realTypescript(state) }),
        (error) => {
          assert(error instanceof CliDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-CLI-TYPECHECK-0006");
          assert.match(error.diagnostic.actual, /error TS6305/);
          return true;
        },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test("typecheck resolves ${configDir} in an inherited option to the folder of tsconfig.json", async (t) => {
  // TypeScript replaces `${configDir}` with the folder of the project that tsc
  // reads, also in an option that the project inherits.
  const project = (
    paths: readonly string[],
  ): { root: string; state: FakeToolchain } => {
    const root = fixtureRoot();
    writeJson(path.join(root, "config/base.json"), {
      compilerOptions: {
        strict: true,
        noEmit: true,
        typeRoots: ["${configDir}/types"],
        types: ["globals"],
        paths: { "@/*": paths },
      },
    });
    mkdirSync(path.join(root, "types/globals"), { recursive: true });
    writeFileSync(
      path.join(root, "types/globals/index.d.ts"),
      "declare const APP_NAME: string;\n",
      "utf8",
    );
    writeFileSync(
      path.join(root, "src/name.ts"),
      "export const name: string = APP_NAME;\n",
      "utf8",
    );
    writeFileSync(
      path.join(root, "src/index.ts"),
      'import { name } from "@/name";\n\nexport const greeting: string = `Hello, ${name}`;\n',
      "utf8",
    );
    writeJson(path.join(root, "tsconfig.json"), {
      extends: "./config/base.json",
      include: [".next/types/**/*.ts", ".next/dev/types/**/*.ts", "src/**/*.ts"],
    });
    return { root, state: stateFor(simplePlan("Fresh")) };
  };

  await t.test("typeRoots and paths that start with ${configDir} work", async () => {
    const { root, state } = project(["${configDir}/src/*"]);
    try {
      assert.equal(plainTsc(root).exitCode, 0, "the oracle passes");
      const result = await runTypecheckCommand({
        start: root,
        runtime: realTypescript(state),
      });
      assert.equal(result.typescript, "passed");
      assert.deepEqual(readdirSync(path.join(root, ".nextjshx/plans")), []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("paths that mix ${configDir} with a relative path stop with a clear message", async () => {
    const { root, state } = project(["${configDir}/src/*", "../src/*"]);
    try {
      assert.equal(plainTsc(root).exitCode, 0, "plain tsc accepts the mix");
      await assert.rejects(
        runTypecheckCommand({ start: root, runtime: realTypescript(state) }),
        (error) => {
          assert(error instanceof CliDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-CLI-TYPECHECK-0006");
          assert.match(error.diagnostic.message, /\$\{configDir\}/);
          assert.match(error.diagnostic.actual, /compilerOptions\.paths/);
          return true;
        },
      );
      assert.deepEqual(readdirSync(path.join(root, ".nextjshx/plans")), []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test("typecheck on a fresh checkout publishes the first generation, then checks it", async (t) => {
  await t.test("success creates exactly what generate would publish", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Fresh"));
      const runtime = runtimeFor(state);
      assert.equal(
        existsSync(path.join(root, ".nextjshx/manifest.json")),
        false,
      );

      const result = await runTypecheckCommand({ start: root, runtime });
      assert.equal(result.publication.action, "published");
      assert.deepEqual(result.publication.created, ["src/app/fresh/page.tsx"]);
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe", "next", "tsc", "react-lint"],
      );
      assert.equal(
        existsSync(path.join(root, ".nextjshx/transaction.json")),
        false,
      );
      assert.equal(
        existsSync(path.join(root, ".nextjshx/publish.lock")),
        false,
      );

      // Oracle: generate sees the tree that typecheck checked as current.
      const adapter = read(root, "src/app/fresh/page.tsx");
      const manifest = read(root, ".nextjshx/manifest.json");
      const generated = await runGenerateCommand({
        start: root,
        runtime,
        validate: false,
      });
      assert.equal(generated.publication.action, "unchanged");
      assert.equal(read(root, "src/app/fresh/page.tsx"), adapter);
      assert.equal(read(root, ".nextjshx/manifest.json"), manifest);
      // typecheck reports the same publication object as generate.
      assert.deepEqual(
        Object.keys(result.publication).sort(),
        Object.keys(generated.publication).sort(),
      );
      assert.equal(typeof result.publication.transactionId, "string");
      assert.deepEqual(result.publication.adopted, []);
      assert.equal("planned" in result, false);

      // Once the manifest exists, typecheck is the ordinary current-tree check.
      state.requests.length = 0;
      const again = await runTypecheckCommand({ start: root, runtime });
      assert.deepEqual(again.publication, generated.publication);
      assert.deepEqual(again.publication.created, []);
      assert.deepEqual(again.publication.unchanged, [
        "src/app/fresh/page.tsx",
      ]);
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe", "next", "tsc", "react-lint"],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a type error keeps the complete tree and is reported as a typecheck failure", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Broken"));
      const runtime = runtimeFor(state);
      state.typescriptExit = 1;
      await assert.rejects(
        runTypecheckCommand({ start: root, runtime }),
        (error) => {
          assert(error instanceof CliDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-CLI-TYPECHECK-0006");
          assert.match(error.diagnostic.message, /strict TypeScript/);
          assert.match(error.diagnostic.actual, /fixture TypeScript failure/);
          return true;
        },
      );
      // The compiler error names adapter lines, so the adapters stay to read.
      assert(existsSync(path.join(root, "src/app/broken/page.tsx")));
      assert(existsSync(path.join(root, ".nextjshx/manifest.json")));
      assert.equal(
        existsSync(path.join(root, ".nextjshx/transaction.json")),
        false,
      );

      state.typescriptExit = 0;
      state.requests.length = 0;
      const fixed = await runTypecheckCommand({ start: root, runtime });
      assert.equal(fixed.publication.action, "unchanged");
      assert.deepEqual(fixed.publication.unchanged, [
        "src/app/broken/page.tsx",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("an existing native file at a planned path blocks before any write", async () => {
    const root = fixtureRoot();
    try {
      const native = "export default function Native() { return null; }\n";
      const target = path.join(root, "src/app/taken/page.tsx");
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, native, "utf8");
      const state = stateFor(simplePlan("Taken"));
      await assert.rejects(
        runTypecheckCommand({ start: root, runtime: runtimeFor(state) }),
        (error) => {
          assert(error instanceof OwnershipDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-OWNERSHIP-UNOWNED-0008");
          return true;
        },
      );
      assert.equal(readFileSync(target, "utf8"), native);
      assert.equal(
        existsSync(path.join(root, ".nextjshx/manifest.json")),
        false,
      );
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe"],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test("typecheck publishes a Haxe edit to an already generated project, then checks it", async (t) => {
  const ALPHA_PAGE = "src/app/alpha/page.tsx";
  const BETA_PAGE = "src/app/beta/page.tsx";
  const MANIFEST_PATH = ".nextjshx/manifest.json";
  // A project that `generate` published before: it has an ownership manifest.
  const generated = async (
    root: string,
  ): Promise<{ state: FakeToolchain; runtime: CommandRuntime }> => {
    const state = stateFor(plan(pageIntent("Alpha")));
    const runtime = runtimeFor(state);
    await runGenerateCommand({ start: root, runtime, validate: false });
    state.requests.length = 0;
    return { state, runtime };
  };

  await t.test("a new Haxe route is published as generate would, then checked", async () => {
    const root = fixtureRoot();
    try {
      const { state, runtime } = await generated(root);
      const alphaBytes = read(root, ALPHA_PAGE);
      const alphaInode = statSync(path.join(root, ALPHA_PAGE)).ino;
      state.plan = plan(pageIntent("Alpha"), pageIntent("Beta"));

      const result = await runTypecheckCommand({ start: root, runtime });
      assert.equal(result.publication.action, "published");
      assert.deepEqual(result.publication.created, [BETA_PAGE]);
      assert.deepEqual(result.publication.unchanged, [ALPHA_PAGE]);
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe", "next", "tsc", "react-lint"],
      );
      assert.equal(read(root, ALPHA_PAGE), alphaBytes);
      assert.equal(statSync(path.join(root, ALPHA_PAGE)).ino, alphaInode);
      assert.equal(
        existsSync(path.join(root, ".nextjshx/transaction.json")),
        false,
      );
      assert.equal(
        existsSync(path.join(root, ".nextjshx/publish.lock")),
        false,
      );

      // Oracle: generate sees the tree that typecheck checked as current.
      const betaBytes = read(root, BETA_PAGE);
      const manifest = read(root, MANIFEST_PATH);
      const again = await runGenerateCommand({
        start: root,
        runtime,
        validate: false,
      });
      assert.equal(again.publication.action, "unchanged");
      assert.equal(read(root, BETA_PAGE), betaBytes);
      assert.equal(read(root, MANIFEST_PATH), manifest);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a type error keeps the published tree and is reported as a typecheck failure", async () => {
    const root = fixtureRoot();
    try {
      const { state, runtime } = await generated(root);
      state.plan = plan(pageIntent("Alpha"), pageIntent("Beta"));
      state.typescriptExit = 1;
      await assert.rejects(
        runTypecheckCommand({ start: root, runtime }),
        (error) => {
          assert(error instanceof CliDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-CLI-TYPECHECK-0006");
          assert.match(error.diagnostic.message, /strict TypeScript/);
          return true;
        },
      );
      // The compiler error names adapter lines, so the adapters stay to read.
      assert(existsSync(path.join(root, BETA_PAGE)));
      state.typescriptExit = 0;
      const fixed = await runTypecheckCommand({ start: root, runtime });
      assert.equal(fixed.publication.action, "unchanged");
      assert.deepEqual(fixed.publication.unchanged, [ALPHA_PAGE, BETA_PAGE]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a native file at the new route's path still blocks with NXHX-OWNERSHIP-UNOWNED-0008", async () => {
    const root = fixtureRoot();
    try {
      const { state, runtime } = await generated(root);
      const manifest = read(root, MANIFEST_PATH);
      const native = "export default function Native() { return null; }\n";
      mkdirSync(path.join(root, "src/app/beta"), { recursive: true });
      writeFileSync(path.join(root, BETA_PAGE), native, "utf8");
      state.plan = plan(pageIntent("Alpha"), pageIntent("Beta"));
      await assert.rejects(
        runTypecheckCommand({ start: root, runtime }),
        (error) => {
          assert(error instanceof OwnershipDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-OWNERSHIP-UNOWNED-0008");
          assert.equal(error.diagnostic.target, BETA_PAGE);
          return true;
        },
      );
      assert.equal(read(root, BETA_PAGE), native);
      assert.equal(read(root, MANIFEST_PATH), manifest);
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe"],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a hand-edited owned adapter still blocks with NXHX-OWNERSHIP-MODIFIED-0009", async () => {
    const root = fixtureRoot();
    try {
      const { state, runtime } = await generated(root);
      const manifest = read(root, MANIFEST_PATH);
      const edited = `${read(root, ALPHA_PAGE)}// a hand edit\n`;
      writeFileSync(path.join(root, ALPHA_PAGE), edited, "utf8");
      state.plan = plan(pageIntent("Alpha"), pageIntent("Beta"));
      await assert.rejects(
        runTypecheckCommand({ start: root, runtime }),
        (error) => {
          assert(error instanceof OwnershipDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-OWNERSHIP-MODIFIED-0009");
          assert.equal(error.diagnostic.target, ALPHA_PAGE);
          return true;
        },
      );
      assert.equal(read(root, ALPHA_PAGE), edited);
      assert.equal(existsSync(path.join(root, BETA_PAGE)), false);
      assert.equal(read(root, MANIFEST_PATH), manifest);
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe"],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test("build runs doctor, clean generation, publication, framework validation, Next build, and stale verification in order", async () => {
  const root = fixtureRoot();
  try {
    mkdirSync(path.join(root, "src-gen/nested"), { recursive: true });
    writeFileSync(path.join(root, "src-gen/stale.ts"), "export {};\n", "utf8");
    writeFileSync(
      path.join(root, "src-gen/nested/stale.tsx"),
      "export {};\n",
      "utf8",
    );
    const state = stateFor(simplePlan("Production"));
    const runtime = runtimeFor(state);
    const result = await runBuildCommand({
      start: root,
      runtime,
      nextArgs: ["--profile"],
    });

    assert.equal(result.doctor, "passed");
    assert.equal(result.cleanedGeneratedEntries, 3);
    assert.equal(result.generatedEntries, 3);
    assert.equal(result.generation.publication.action, "published");
    assert.equal(result.nextBuild, "passed");
    assert.equal(result.verifiedOutputs, 1);
    assert.match(result.manifestGeneration, /^[0-9a-f]{64}$/);
    assert.deepEqual(result.nextArguments, ["--profile"]);
    assert.equal(
      read(root, "src-gen/index.tsx"),
      "export const generatedByHaxe = true;\n",
    );
    assert.deepEqual(
      state.requests.map((request) => request.source),
      ["haxe", "haxe", "haxe", "next", "tsc", "react-lint", "next-build", "haxe"],
    );
    const nextBuild = state.requests.find(
      (request) => request.source === "next-build",
    );
    assert.deepEqual(nextBuild?.args, ["build", ".", "--profile"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("build fails closed across Haxe, ownership, strict TypeScript, and Next production errors", async (t) => {
  await t.test("Haxe doctor failure", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("HaxeFailure"));
      state.haxeExit = 2;
      await assert.rejects(
        runBuildCommand({ start: root, runtime: runtimeFor(state) }),
        (error) => {
          assert(error instanceof CliDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-CLI-BUILD-0009");
          assert.match(error.diagnostic.actual, /NXHX-DOCTOR-PLAN-0010/);
          assert.match(error.diagnostic.actual, /fixture Haxe failure/);
          return true;
        },
      );
      const doctor = await runDoctorCommand({ start: root, runtime: runtimeFor(state) });
      const plan = doctor.checks.find((check) => check.code === "NXHX-DOCTOR-PLAN-0010");
      assert.equal(plan?.status, "fail");
      assert.match(plan?.actual ?? "", /NXHX-CLI-HAXE-0003.*\nexit 2: fixture Haxe failure/);
      assert.equal(
        state.requests.some((request) => request.source === "next-build"),
        false,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("native ownership collision", async () => {
    const root = fixtureRoot();
    try {
      mkdirSync(path.join(root, "src/app/owned"), { recursive: true });
      writeFileSync(
        path.join(root, "src/app/owned/page.tsx"),
        "export default function Native() { return null; }\n",
        "utf8",
      );
      const state = stateFor(simplePlan("Owned"));
      await assert.rejects(
        runBuildCommand({ start: root, runtime: runtimeFor(state) }),
        (error) => {
          assert(error instanceof OwnershipDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-OWNERSHIP-UNOWNED-0008");
          return true;
        },
      );
      assert.equal(
        state.requests.some((request) => request.source === "next-build"),
        false,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("strict TypeScript failure", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("TypeFailure"));
      state.typescriptExit = 2;
      await assert.rejects(
        runBuildCommand({ start: root, runtime: runtimeFor(state) }),
        (error) => {
          assert(error instanceof PublicationDiagnosticError);
          assert.equal(
            error.diagnostic.code,
            "NXHX-TRANSACTION-VALIDATION-0008",
          );
          return true;
        },
      );
      assert.equal(
        state.requests.some((request) => request.source === "next-build"),
        false,
      );
      assert.equal(
        existsSync(path.join(root, "src/app/typefailure/page.tsx")),
        false,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("Next production failure", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("NextFailure"));
      state.nextBuildExit = 1;
      await assert.rejects(
        runBuildCommand({ start: root, runtime: runtimeFor(state) }),
        (error) => {
          assert(error instanceof CliDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-CLI-BUILD-0009");
          assert.match(
            error.diagnostic.actual,
            /fixture Next production-build failure/,
          );
          return true;
        },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("missing configured Haxe output", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("MissingOutput"));
      state.emitGeneratedRoot = false;
      await assert.rejects(
        runBuildCommand({ start: root, runtime: runtimeFor(state) }),
        (error) => {
          assert(error instanceof CliDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-CLI-PLAN-0004");
          assert.match(
            error.diagnostic.actual,
            /adapter implementation module is absent/,
          );
          return true;
        },
      );
      assert.equal(
        state.requests.some((request) => request.source === "next-build"),
        false,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test("build requires Next's own TypeScript phase and a fresh post-build adapter tree", async (t) => {
  await t.test("type checking cannot be skipped", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("SkippedTypes"));
      state.nextBuildOutput = "Skipping validation of types\n";
      await assert.rejects(
        runBuildCommand({ start: root, runtime: runtimeFor(state) }),
        (error) => {
          assert(error instanceof CliDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-CLI-BUILD-0009");
          assert.match(error.diagnostic.message, /skipped/);
          return true;
        },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("plan drift after Next build is rejected", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("BeforeBuild"));
      state.afterBuildPlan = simplePlan("BeforeBuild", "renderV2");
      await assert.rejects(
        runBuildCommand({ start: root, runtime: runtimeFor(state) }),
        (error) => {
          assert(error instanceof CliDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-CLI-BUILD-0009");
          assert.match(
            error.diagnostic.actual,
            /update:src\/app\/beforebuild\/page\.tsx/,
          );
          return true;
        },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test("build cleanup rejects a generated tree containing a symlink without deleting sibling bytes", async () => {
  const root = fixtureRoot();
  try {
    mkdirSync(path.join(root, "src-gen"), { recursive: true });
    writeFileSync(path.join(root, "outside.txt"), "preserve me\n", "utf8");
    writeFileSync(
      path.join(root, "src-gen/preserve.ts"),
      "export {};\n",
      "utf8",
    );
    symlinkSync(
      path.join(root, "outside.txt"),
      path.join(root, "src-gen/escape.ts"),
    );
    const state = stateFor(simplePlan("UnsafeClean"));
    await assert.rejects(
      runBuildCommand({ start: root, runtime: runtimeFor(state) }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-BUILD-0009");
        assert.match(error.diagnostic.actual, /NXHX-DOCTOR-APP-ROOT-0005/);
        return true;
      },
    );
    assert.equal(read(root, "outside.txt"), "preserve me\n");
    assert.equal(read(root, "src-gen/preserve.ts"), "export {};\n");
    assert.equal(existsSync(path.join(root, "src-gen/escape.ts")), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("build refuses a generated root that overlaps authored application source", async () => {
  const root = fixtureRoot();
  try {
    const configPath = path.join(root, "nextjshx.config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8")) as {
      haxe: { generatedRoot: string };
    };
    config.haxe.generatedRoot = "src";
    writeJson(configPath, config);
    const sourceBefore = read(root, "src/index.ts");
    const state = stateFor(simplePlan("Overlap"));
    await assert.rejects(
      runBuildCommand({ start: root, runtime: runtimeFor(state) }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-BUILD-0009");
        assert.match(error.diagnostic.actual, /NXHX-DOCTOR-APP-ROOT-0005/);
        return true;
      },
    );
    assert.equal(read(root, "src/index.ts"), sourceBefore);
    assert.equal(
      state.requests.some((request) => request.source === "next-build"),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("checked routes refuse an unpublished adapter tree, and typecheck publishes it as generate would", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan("Stale"));
    const runtime = runtimeFor(state);
    await runGenerateCommand({ start: root, runtime, validate: false });
    const beforeManifest = read(root, ".nextjshx/manifest.json");
    state.plan = simplePlan("Newer");
    // A checked generate that fails restores the published adapters, but the
    // Haxe output that they import is already the new one.
    state.nextExit = 1;
    await assert.rejects(
      runGenerateCommand({ start: root, runtime }),
      (error) => {
        assert(error instanceof PublicationDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-TRANSACTION-VALIDATION-0008");
        return true;
      },
    );
    state.nextExit = 0;
    state.requests.length = 0;
    // `routes --check` compiles with --no-output and never publishes, so it
    // refuses the unpublished Haxe change and leaves the tree as it was.
    await assert.rejects(
      runRoutesCommand({ start: root, runtime, check: true }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-ROUTE-0007");
        return true;
      },
    );
    assert.deepEqual(
      state.requests.map((request) => request.source),
      ["haxe"],
    );
    assert.equal(read(root, ".nextjshx/manifest.json"), beforeManifest);
    assert.equal(existsSync(path.join(root, "src/app/newer/page.tsx")), false);

    // typecheck publishes the same change, then checks the published tree.
    state.requests.length = 0;
    const result = await runTypecheckCommand({ start: root, runtime });
    assert.equal(result.publication.action, "published");
    assert.deepEqual(result.publication.created, ["src/app/newer/page.tsx"]);
    assert.deepEqual(result.publication.removed, ["src/app/stale/page.tsx"]);
    assert.deepEqual(
      state.requests.map((request) => request.source),
      ["haxe", "next", "tsc", "react-lint"],
    );
    assert(existsSync(path.join(root, "src/app/newer/page.tsx")));
    assert.equal(existsSync(path.join(root, "src/app/stale/page.tsx")), false);
    await runRoutesCommand({ start: root, runtime, check: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Change the configured output profile, which changes the manifest identity.
function switchToOptimizedProfile(root: string): void {
  const configPath = path.join(root, "nextjshx.config.json");
  const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<
    string,
    unknown
  >;
  config.$schema = "https://nextjshx.dev/schemas/config-v2.json";
  config.schemaVersion = 2;
  config.haxe = {
    sourceRoots: ["haxe"],
    generatedRoot: "src-gen",
  };
  config.output = {
    ...(config.output as Record<string, unknown>),
    language: "typescript",
    intent: "optimized",
    profileVersion: 1,
    sourceMaps: "external",
    sourcesContent: true,
    declarations: "public",
    jsxRuntime: "automatic",
  };
  writeJson(configPath, config);
  mkdirSync(path.join(root, "haxe"));
}

test("typecheck publishes a profile change, then checks it", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan("Profiled"));
    const runtime = runtimeFor(state);
    await runGenerateCommand({
      start: root,
      runtime,
      validate: false,
    });
    switchToOptimizedProfile(root);
    const profileFingerprint = (): string =>
      parseGeneratedOutputManifest(
        JSON.parse(read(root, ".nextjshx/manifest.json")),
      ).outputProfileFingerprint;
    const before = profileFingerprint();
    state.requests.length = 0;

    const result = await runTypecheckCommand({ start: root, runtime });
    assert.equal(result.publication.action, "published");
    assert.deepEqual(result.publication.unchanged, [
      "src/app/profiled/page.tsx",
    ]);
    assert.deepEqual(
      state.requests.map((request) => request.source),
      ["haxe", "next", "tsc", "react-lint"],
    );
    assert.notEqual(profileFingerprint(), before);
    // Oracle: generate sees the manifest that typecheck published as current.
    const generated = await runGenerateCommand({
      start: root,
      runtime,
      validate: false,
    });
    assert.equal(generated.publication.action, "unchanged");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Another terminal published a different complete tree: it replaced the owned
// adapters, the Genes output, and the ownership manifest of `root` with those
// of `source`, as its own publisher would have.
function publishFromAnotherTerminal(source: string, root: string): void {
  const manifestPath = ".nextjshx/manifest.json";
  const owned = (project: string): readonly string[] =>
    existsSync(path.join(project, manifestPath))
      ? parseGeneratedOutputManifest(
          JSON.parse(read(project, manifestPath)),
        ).outputs.map((output) => output.path)
      : [];
  for (const output of owned(root)) {
    rmSync(path.join(root, ...output.split("/")), { force: true });
  }
  rmSync(path.join(root, "src-gen"), { recursive: true, force: true });
  cpSync(path.join(source, "src-gen"), path.join(root, "src-gen"), {
    recursive: true,
  });
  for (const output of owned(source)) {
    const target = path.join(root, ...output.split("/"));
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(source, ...output.split("/")), target);
  }
  copyFileSync(path.join(source, manifestPath), path.join(root, manifestPath));
}

test("typecheck, checked routes, and build fail when another publisher changes the tree during their checks", async (t) => {
  const ALPHA_PAGE = "src/app/alpha/page.tsx";
  const BETA_PAGE = "src/app/beta/page.tsx";
  const MANIFEST_PATH = ".nextjshx/manifest.json";
  // A second terminal publishes from a newer Haxe source with one more page.
  const newerTree = async (): Promise<string> => {
    const other = fixtureRoot();
    await runGenerateCommand({
      start: other,
      runtime: runtimeFor(
        stateFor(plan(pageIntent("Alpha"), pageIntent("Beta"))),
      ),
      validate: false,
    });
    return other;
  };

  await t.test("typecheck does not report a check of bytes that are no longer live", async () => {
    const root = fixtureRoot();
    const other = await newerTree();
    try {
      const state = stateFor(plan(pageIntent("Alpha")));
      state.duringTypescript = () => publishFromAnotherTerminal(other, root);
      await assert.rejects(
        runTypecheckCommand({ start: root, runtime: runtimeFor(state) }),
        (error) => {
          assert(error instanceof CliDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-CLI-TYPECHECK-0006");
          assert.match(
            error.diagnostic.message,
            /changed while typecheck checked it/,
          );
          assert.match(error.diagnostic.actual, /src\/app\/beta\/page\.tsx/);
          assert.match(error.diagnostic.resolution, /run typecheck again/);
          return true;
        },
      );
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe", "next", "tsc", "react-lint"],
      );
      // The verification only reads: the other publisher's tree stays.
      assert.equal(read(root, MANIFEST_PATH), read(other, MANIFEST_PATH));
      assert.equal(read(root, BETA_PAGE), read(other, BETA_PAGE));
      assert.equal(read(root, ALPHA_PAGE), read(other, ALPHA_PAGE));
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
    }
  });

  await t.test("routes --check does not report parity for bytes that are no longer live", async () => {
    const root = fixtureRoot();
    const other = await newerTree();
    try {
      const state = stateFor(plan(pageIntent("Alpha")));
      const runtime = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime, validate: false });
      state.requests.length = 0;
      state.duringTypescript = () => publishFromAnotherTerminal(other, root);
      await assert.rejects(
        runRoutesCommand({ start: root, runtime, check: true }),
        (error) => {
          assert(error instanceof CliDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-CLI-ROUTE-0007");
          assert.match(
            error.diagnostic.message,
            /changed while routes --check checked it/,
          );
          assert.match(error.diagnostic.actual, /src\/app\/beta\/page\.tsx/);
          return true;
        },
      );
      assert.equal(read(root, MANIFEST_PATH), read(other, MANIFEST_PATH));
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
    }
  });

  await t.test("build does not accept a tree that another publisher replaced during next build", async () => {
    const root = fixtureRoot();
    const other = await newerTree();
    try {
      const state = stateFor(plan(pageIntent("Alpha")));
      // The Haxe source changed too, so the final fresh plan matches the
      // other publisher's tree; only the published generation tells them apart.
      state.duringNextBuild = () => {
        publishFromAnotherTerminal(other, root);
        state.plan = plan(pageIntent("Alpha"), pageIntent("Beta"));
      };
      await assert.rejects(
        runBuildCommand({ start: root, runtime: runtimeFor(state) }),
        (error) => {
          assert(error instanceof CliDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-CLI-BUILD-0009");
          assert.match(error.diagnostic.message, /changed during the build/);
          return true;
        },
      );
      assert.equal(read(root, MANIFEST_PATH), read(other, MANIFEST_PATH));
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
    }
  });
});

test("checked routes on a fresh checkout name the command that publishes the tree", async (t) => {
  const assertNamesGenerate = (error: unknown): boolean => {
    assert(error instanceof CliDiagnosticError);
    assert.equal(error.diagnostic.code, "NXHX-CLI-ROUTE-0007");
    assert.match(error.diagnostic.actual, /manifest:missing/);
    assert.match(error.diagnostic.resolution, /nextjshx generate/);
    assert.match(error.diagnostic.resolution, /adopt --all/);
    return true;
  };

  await t.test("no Genes output and no ownership manifest", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Fresh"));
      await assert.rejects(
        runRoutesCommand({
          start: root,
          runtime: runtimeFor(state),
          check: true,
        }),
        assertNamesGenerate,
      );
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe"],
      );
      assert.equal(existsSync(path.join(root, "src-gen")), false);
      assert.equal(
        existsSync(path.join(root, ".nextjshx/manifest.json")),
        false,
      );
      assert.equal(
        existsSync(path.join(root, "src/app/fresh/page.tsx")),
        false,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("Genes output left by a checked generate that failed on a fresh checkout", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Fresh"));
      const runtime = runtimeFor(state);
      state.typescriptExit = 1;
      await assert.rejects(
        runGenerateCommand({ start: root, runtime }),
        (error) => {
          assert(error instanceof PublicationDiagnosticError);
          assert.equal(
            error.diagnostic.code,
            "NXHX-TRANSACTION-VALIDATION-0008",
          );
          return true;
        },
      );
      state.typescriptExit = 0;
      assert(existsSync(path.join(root, "src-gen")));
      state.requests.length = 0;
      await assert.rejects(
        runRoutesCommand({ start: root, runtime, check: true }),
        assertNamesGenerate,
      );
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe"],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a published tree whose Genes output lost its inventory", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Published"));
      const runtime = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime, validate: false });
      const inventory = readdirSync(path.join(root, "src-gen")).find((entry) =>
        entry.startsWith(".genes-output-"),
      );
      assert(inventory !== undefined);
      rmSync(path.join(root, "src-gen", inventory));
      state.requests.length = 0;
      await assert.rejects(
        runRoutesCommand({ start: root, runtime, check: true }),
        (error) => {
          assert(error instanceof CliDiagnosticError, String(error));
          assert.equal(error.diagnostic.code, "NXHX-CLI-ROUTE-0007");
          assert.match(error.diagnostic.actual, /^compiler-output:/);
          assert.match(error.diagnostic.resolution, /nextjshx generate/);
          return true;
        },
      );
      assert.deepEqual(
        state.requests.map((request) => request.source),
        ["haxe"],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test("typecheck after clean creates the tree again, as on a fresh checkout", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan("Cleaned"));
    const runtime = runtimeFor(state);
    await runGenerateCommand({ start: root, runtime, validate: false });
    const cleaned = await runCleanCommand({ start: root, runtime });
    assert.deepEqual(cleaned.removed, ["src/app/cleaned/page.tsx"]);
    const empty = parseGeneratedOutputManifest(
      JSON.parse(read(root, ".nextjshx/manifest.json")),
    );
    assert.deepEqual(empty.outputs, []);
    state.requests.length = 0;

    const result = await runTypecheckCommand({ start: root, runtime });
    assert.equal(result.publication.action, "published");
    assert.deepEqual(result.publication.created, ["src/app/cleaned/page.tsx"]);
    assert.deepEqual(
      state.requests.map((request) => request.source),
      ["haxe", "next", "tsc", "react-lint"],
    );
    assert.deepEqual(
      parseGeneratedOutputManifest(
        JSON.parse(read(root, ".nextjshx/manifest.json")),
      ).outputs.map((output) => output.path),
      ["src/app/cleaned/page.tsx"],
    );
    // Oracle: generate sees the tree that typecheck checked as current.
    const generated = await runGenerateCommand({
      start: root,
      runtime,
      validate: false,
    });
    assert.equal(generated.publication.action, "unchanged");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Every byte that a running `nextjshx dev` session serves: the Genes output,
// the App Router tree with its adapters, and the ownership manifest.
function generatedTreeSnapshot(root: string): ReadonlyMap<string, string> {
  const files = new Map<string, string>();
  const visit = (relative: string): void => {
    const absolute = path.join(root, ...relative.split("/"));
    if (!existsSync(absolute)) {
      return;
    }
    if (lstatSync(absolute).isDirectory()) {
      for (const entry of readdirSync(absolute).sort()) {
        visit(`${relative}/${entry}`);
      }
      return;
    }
    files.set(
      relative,
      createHash("sha256").update(readFileSync(absolute)).digest("hex"),
    );
  };
  for (const relative of ["src-gen", "src/app", ".nextjshx/manifest.json"]) {
    visit(relative);
  }
  return files;
}

const DEV_SESSION_LEASE = ".nextjshx/dev-session.json";

function writeDevSessionLease(root: string, bytes: string): void {
  mkdirSync(path.join(root, ".nextjshx"), { recursive: true, mode: 0o700 });
  writeFileSync(path.join(root, ...DEV_SESSION_LEASE.split("/")), bytes, {
    mode: 0o600,
  });
}

function devSessionLeaseBytes(pid: number, hostname: string): string {
  return `${JSON.stringify(
    {
      protocol: "nextjshx.dev-session-lease",
      version: 2,
      nonce: FIXED_UUID,
      pid,
      hostname,
      startTime: null,
    },
    null,
    2,
  )}\n`;
}

function assertDevOwnsProject(
  command: string,
): (error: unknown) => boolean {
  return (error) => {
    assert(error instanceof CliDiagnosticError, String(error));
    assert.equal(error.diagnostic.code, "NXHX-CLI-DEV-0010");
    assert.match(
      error.diagnostic.message,
      new RegExp(`^${command} cannot write generated files while nextjshx dev`),
    );
    assert.equal(error.diagnostic.subject, DEV_SESSION_LEASE);
    assert.match(error.diagnostic.resolution, /Stop nextjshx dev/);
    assert.match(
      error.diagnostic.resolution,
      /delete \.nextjshx\/dev-session\.json/,
    );
    return true;
  };
}

test("commands that write generated files refuse while nextjshx dev owns the project", async (t) => {
  await t.test("typecheck does not publish a change that dev rejected over dev's last accepted tree", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Accepted"));
      const runtime = runtimeFor(state);
      // The last generation that the running dev session accepted.
      await runGenerateCommand({ start: root, runtime, validate: false });
      const lease = acquireDevelopmentSessionLease(root);
      try {
        // dev rejects every candidate after a change to nextjshx.config.json
        // until it restarts, and keeps serving its accepted tree. Without the
        // guard, typecheck published the new profile over that tree.
        switchToOptimizedProfile(root);
        const accepted = generatedTreeSnapshot(root);
        state.requests.length = 0;
        await assert.rejects(
          runTypecheckCommand({ start: root, runtime }),
          (error) => {
            assert(assertDevOwnsProject("typecheck")(error));
            assert(error instanceof CliDiagnosticError);
            assert.match(
              error.diagnostic.actual,
              new RegExp(`pid ${process.pid} `),
            );
            return true;
          },
        );
        // Not even Haxe ran: its one-shot build rewrites src-gen in place.
        assert.deepEqual(state.requests, []);
        assert.deepEqual(generatedTreeSnapshot(root), accepted);
      } finally {
        lease.release();
      }
      assert.equal(existsSync(path.join(root, DEV_SESSION_LEASE)), false);

      // After dev stops, typecheck publishes the change as usual.
      const result = await runTypecheckCommand({ start: root, runtime });
      assert.equal(result.publication.action, "published");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("generate, clean, adopt --all, repair, and build refuse too", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Owned"));
      const runtime = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime, validate: false });
      const lease = acquireDevelopmentSessionLease(root);
      try {
        const accepted = generatedTreeSnapshot(root);
        const attempts: readonly (readonly [string, () => Promise<unknown>])[] =
          [
            ["generate", () => runGenerateCommand({ start: root, runtime })],
            ["clean", () => runCleanCommand({ start: root, runtime })],
            [
              "adopt --all",
              () =>
                runOwnershipTransferCommand({
                  start: root,
                  runtime,
                  operation: "adopt",
                  path: null,
                }),
            ],
            [
              "repair",
              () =>
                runOwnershipTransferCommand({
                  start: root,
                  runtime,
                  operation: "repair",
                  path: "src/app/owned/page.tsx",
                }),
            ],
            ["build", () => runBuildCommand({ start: root, runtime })],
          ];
        for (const [command, attempt] of attempts) {
          state.requests.length = 0;
          await assert.rejects(attempt(), assertDevOwnsProject(command));
          assert.deepEqual(state.requests, [], command);
          assert.deepEqual(generatedTreeSnapshot(root), accepted, command);
        }
      } finally {
        lease.release();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a dev cannot start while a writer's Haxe build runs, so the build cannot rewrite files that dev serves", async () => {
    // The writer holds the publication lock from its recovery through its
    // Haxe build to its publication. Before, the lock was free during the
    // build: a dev started then, and the build rewrote the genes-ts files
    // that dev served. A dev that starts then would also have taken the
    // Genes staging folder of the build for an empty src-gen and deleted it.
    for (const command of ["generate", "typecheck", "adopt --all"] as const) {
      const root = fixtureRoot();
      try {
        const state = stateFor(simplePlan("Accepted"));
        const runtime = runtimeFor(state);
        await runGenerateCommand({ start: root, runtime, validate: false });
        if (command !== "adopt --all") {
          state.plan = simplePlan("Changed");
        }
        state.requests.length = 0;
        // The writer passed its first check. Then dev starts in another
        // terminal while the writer's Haxe build runs.
        let refusal: unknown = null;
        state.duringHaxe = () => {
          try {
            acquireDevelopmentSessionLease(root).release();
          } catch (error) {
            refusal = error;
          }
        };
        const result =
          command === "generate"
            ? await runGenerateCommand({ start: root, runtime })
            : command === "typecheck"
              ? await runTypecheckCommand({ start: root, runtime })
              : await runOwnershipTransferCommand({
                  start: root,
                  runtime,
                  operation: "adopt",
                  path: null,
                });
        assert(refusal instanceof CliDiagnosticError, `${command}: dev started`);
        assert.equal(refusal.diagnostic.code, "NXHX-CLI-DEV-0010", command);
        assert.match(
          refusal.diagnostic.message,
          /cannot start while another nextjshx command publishes/,
          command,
        );
        assert.equal(existsSync(path.join(root, DEV_SESSION_LEASE)), false);
        // The writer finished as if no dev had tried to start.
        if (command === "adopt --all") {
          assert.equal(result.publication.action, "unchanged", command);
        } else {
          assert.equal(result.publication.action, "published", command);
          assert(
            existsSync(path.join(root, "src/app/changed/page.tsx")),
            command,
          );
        }
        assert.equal(
          existsSync(path.join(root, ".nextjshx/publish.lock")),
          false,
          command,
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  await t.test("a lease that names this process's PID, from an earlier process, does not block typecheck", async () => {
    const root = fixtureRoot();
    try {
      writeDevSessionLease(
        root,
        devSessionLeaseBytes(process.pid, os.hostname()),
      );
      const result = await runTypecheckCommand({
        start: root,
        runtime: runtimeFor(stateFor(simplePlan("Restarted"))),
      });
      assert.equal(result.publication.action, "published");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a lease left by a dev process that no longer runs does not block typecheck", async () => {
    const root = fixtureRoot();
    try {
      const exited = spawnSync(process.execPath, ["-e", ""]);
      assert.equal(exited.status, 0);
      writeDevSessionLease(
        root,
        devSessionLeaseBytes(exited.pid, os.hostname()),
      );
      const result = await runTypecheckCommand({
        start: root,
        runtime: runtimeFor(stateFor(simplePlan("Stale"))),
      });
      assert.equal(result.publication.action, "published");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a lease from another host or a damaged lease blocks, because nothing proves that dev stopped", async () => {
    for (const bytes of [
      devSessionLeaseBytes(process.pid, "another-host.invalid"),
      // Complete JSON in a shape that this version cannot read.
      '{ "protocol": "nextjshx.dev-session-lease", "version": 99 }\n',
      // A record that is not complete: a live dev's damaged lease.
      "{\n",
    ]) {
      const root = fixtureRoot();
      try {
        writeDevSessionLease(root, bytes);
        const state = stateFor(simplePlan("Unproven"));
        await assert.rejects(
          runTypecheckCommand({ start: root, runtime: runtimeFor(state) }),
          assertDevOwnsProject("typecheck"),
        );
        assert.deepEqual(state.requests, []);
        assert.equal(read(root, DEV_SESSION_LEASE), bytes);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
});

test("dev after clean publishes the plan first, as typecheck does, then hands that tree to Genes", async (t) => {
  // What dev does after it claims the project and before its Genes session
  // starts. Genes takes over an existing tree only from an exact record of
  // every file, and clean keeps src-gen but records none of it.
  const startingGeneration = async (
    root: string,
    runtime: CommandRuntime,
    lease: DevelopmentSessionLease,
  ) => {
    const options = { start: root, runtime };
    return developmentStartingGeneration(
      options,
      resolveDevelopmentProject(options),
      lease,
    );
  };

  await t.test("clean, then dev", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Cleaned"));
      const runtime = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime, validate: false });
      await runCleanCommand({ start: root, runtime });
      assert.deepEqual(
        parseGeneratedOutputManifest(JSON.parse(read(root, MANIFEST)))
          .compilerOutputs,
        [],
      );
      assert(existsSync(path.join(root, "src-gen/index.tsx")));
      state.requests.length = 0;

      const lease = acquireDevelopmentSessionLease(root);
      try {
        const starting = await startingGeneration(root, runtime, lease);
        assert.equal(starting.publication?.action, "published");
        assert.deepEqual(starting.publication.created, [
          "src/app/cleaned/page.tsx",
        ]);
        // One Haxe build, as `generate --no-check`: dev's session checks
        // each later candidate itself.
        assert.deepEqual(
          state.requests.map((request) => request.source),
          ["haxe"],
        );
        const manifest = parseGeneratedOutputManifest(
          JSON.parse(read(root, MANIFEST)),
        );
        assert.deepEqual(
          manifest.outputs.map((output) => output.path),
          ["src/app/cleaned/page.tsx"],
        );
        // The claim names exactly the files that the manifest records.
        const claim = starting.imported?.import;
        assert(claim !== undefined, "dev hands no exact tree to Genes");
        assert.deepEqual(
          claim.genesFiles.map((file) => file.path),
          manifest.compilerOutputs.map((output) => output.path),
        );
        assert.deepEqual(
          claim.supplementalFiles.map((file) => file.path),
          [MANIFEST, "src/app/cleaned/page.tsx"],
        );

        // The next start finds that record and runs no Haxe build.
        state.requests.length = 0;
        const again = await startingGeneration(root, runtime, lease);
        assert.equal(again.publication, null);
        assert.deepEqual(again.imported, starting.imported);
        assert.deepEqual(state.requests, []);
      } finally {
        lease.release();
      }
      // Oracle: generate finds the tree that dev published current.
      const generated = await runGenerateCommand({
        start: root,
        runtime,
        validate: false,
      });
      assert.equal(generated.publication.action, "unchanged");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a fresh checkout leaves the first build to Genes", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Fresh"));
      const runtime = runtimeFor(state);
      const lease = acquireDevelopmentSessionLease(root);
      try {
        const starting = await startingGeneration(root, runtime, lease);
        assert.equal(starting.publication, null);
        assert.equal(starting.imported, undefined);
        assert.deepEqual(state.requests, []);
        assert.equal(existsSync(path.join(root, MANIFEST)), false);
      } finally {
        lease.release();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("the first publication keeps every ownership guard", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Guarded"));
      const runtime = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime, validate: false });
      await runCleanCommand({ start: root, runtime });
      const emptyManifest = read(root, MANIFEST);
      // A handwritten file now sits where the plan puts its adapter.
      const native = path.join(root, "src/app/guarded/page.tsx");
      mkdirSync(path.dirname(native), { recursive: true });
      writeFileSync(native, "export default function Page() {}\n", "utf8");

      const lease = acquireDevelopmentSessionLease(root);
      try {
        await assert.rejects(
          startingGeneration(root, runtime, lease),
          (error) => {
            assert(error instanceof OwnershipDiagnosticError, String(error));
            assert.equal(
              error.diagnostic.code,
              "NXHX-OWNERSHIP-UNOWNED-0008",
            );
            return true;
          },
        );
        assert.equal(
          readFileSync(native, "utf8"),
          "export default function Page() {}\n",
        );
        assert.equal(read(root, MANIFEST), emptyManifest);
        rmSync(native);

        // Only the exact lease that dev holds lets it write. A record that
        // replaced it stops the publication before Haxe runs.
        const replaced = devSessionLeaseBytes(
          process.pid,
          "another-host.invalid",
        );
        writeDevSessionLease(root, replaced);
        state.requests.length = 0;
        await assert.rejects(
          startingGeneration(root, runtime, lease),
          assertDevOwnsProject("dev"),
        );
        assert.deepEqual(state.requests, []);
        assert.equal(read(root, MANIFEST), emptyManifest);
        assert.equal(read(root, DEV_SESSION_LEASE), replaced);
      } finally {
        lease.release();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a deleted Genes output folder is published again first", async () => {
    // The manifest still lists every Genes file, but the folder is gone.
    // Before nxhx-s8y.1.64, Genes then refused to start.
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Deleted"));
      const runtime = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime, validate: false });
      const recorded = read(root, MANIFEST);
      rmSync(path.join(root, "src-gen"), { recursive: true });
      state.requests.length = 0;
      const lease = acquireDevelopmentSessionLease(root);
      try {
        const starting = await startingGeneration(root, runtime, lease);
        assert.deepEqual(
          state.requests.map((request) => request.source),
          ["haxe"],
        );
        // The same plan makes the same bytes: nothing else changed.
        assert.equal(starting.publication?.action, "unchanged");
        assert.equal(read(root, MANIFEST), recorded);
        assert(existsSync(path.join(root, "src-gen/index.tsx")));
        assert.notEqual(starting.imported?.import, undefined);
        // An empty folder is the same case.
        for (const entry of readdirSync(path.join(root, "src-gen"))) {
          rmSync(path.join(root, "src-gen", entry), { recursive: true });
        }
        state.requests.length = 0;
        const again = await startingGeneration(root, runtime, lease);
        assert.equal(again.publication?.action, "unchanged");
        assert.deepEqual(
          state.requests.map((request) => request.source),
          ["haxe"],
        );

        // nxhx-s8y.1.67: Ctrl-C during that Haxe build can leave only the
        // staging folder of the Genes compiler, which writes every file
        // there before it moves the finished set into place. The next start
        // publishes the plan first again.
        rmSync(path.join(root, "src-gen"), { recursive: true });
        const stage = path.join(
          root,
          "src-gen",
          `.genes-output-index.tsx-${createHash("sha256")
            .update("index.tsx")
            .digest("hex")}.stage`,
        );
        mkdirSync(path.join(stage, "app"), { recursive: true });
        writeFileSync(path.join(stage, "app/Partial.ts"), "export {};\n");
        // The Genes compiler deletes its staging folder when it stages again.
        state.duringHaxe = () => rmSync(stage, { recursive: true });
        state.requests.length = 0;
        const afterInterrupt = await startingGeneration(root, runtime, lease);
        assert.equal(afterInterrupt.publication?.action, "unchanged");
        assert.deepEqual(
          state.requests.map((request) => request.source),
          ["haxe"],
        );
        assert.notEqual(afterInterrupt.imported?.import, undefined);
        assert.equal(read(root, MANIFEST), recorded);

        // Negative control: Ctrl-C while the compiler moves its files into
        // place can leave some of them without its manifest. dev publishes
        // nothing first and hands Genes no exact record, so Genes refuses
        // the tree and dev names generate (see docs/cli.md).
        rmSync(path.join(root, "src-gen"), { recursive: true });
        mkdirSync(path.join(root, "src-gen"));
        writeFileSync(
          path.join(root, "src-gen/index.tsx"),
          "export const generatedByHaxe = true;\n",
        );
        state.requests.length = 0;
        const partial = await startingGeneration(root, runtime, lease);
        assert.equal(partial.publication, null);
        assert.equal(partial.imported, undefined);
        assert.deepEqual(state.requests, []);
      } finally {
        lease.release();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a version 2 manifest is published as version 3 first", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Older"));
      const runtime = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime, validate: false });
      const current = parseGeneratedOutputManifest(
        JSON.parse(read(root, MANIFEST)),
      );
      // A version 2 manifest lists the adapters but no Genes file.
      writeFileSync(
        path.join(root, MANIFEST),
        versionTwoManifest(current),
        "utf8",
      );
      assert.deepEqual(
        parseGeneratedOutputManifest(JSON.parse(read(root, MANIFEST)))
          .compilerOutputs,
        [],
      );
      state.requests.length = 0;
      const lease = acquireDevelopmentSessionLease(root);
      try {
        const starting = await startingGeneration(root, runtime, lease);
        assert.equal(starting.publication?.action, "published");
        assert.deepEqual(starting.publication.unchanged, [
          "src/app/older/page.tsx",
        ]);
        assert.deepEqual(
          state.requests.map((request) => request.source),
          ["haxe"],
        );
        const upgraded = JSON.parse(read(root, MANIFEST)) as {
          readonly version: unknown;
        };
        assert.equal(upgraded.version, 3);
        assert.deepEqual(
          starting.imported?.import?.genesFiles.map((file) => file.path),
          current.compilerOutputs.map((output) => output.path),
        );
      } finally {
        lease.release();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a Haxe failure in the first publication writes nothing", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Broken"));
      const runtime = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime, validate: false });
      await runCleanCommand({ start: root, runtime });
      const emptyManifest = read(root, MANIFEST);
      state.haxeExit = 1;
      const lease = acquireDevelopmentSessionLease(root);
      try {
        await assert.rejects(
          startingGeneration(root, runtime, lease),
          (error) => {
            assert(error instanceof CliDiagnosticError, String(error));
            assert.equal(error.diagnostic.code, "NXHX-CLI-HAXE-0003");
            return true;
          },
        );
        assert.equal(read(root, MANIFEST), emptyManifest);
        assert.equal(
          existsSync(path.join(root, "src/app/broken/page.tsx")),
          false,
        );
        assert.equal(
          existsSync(path.join(root, ".nextjshx/transaction.json")),
          false,
        );
      } finally {
        lease.release();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a manifest of the wrong shape stops dev before Haxe runs", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Shape"));
      const runtime = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime, validate: false });
      // Valid JSON, but not a manifest: it has no protocol or outputs.
      const wrong = `${JSON.stringify({ version: 3, outputs: {} })}\n`;
      writeFileSync(path.join(root, MANIFEST), wrong, "utf8");
      state.requests.length = 0;
      const lease = acquireDevelopmentSessionLease(root);
      try {
        await assert.rejects(
          startingGeneration(root, runtime, lease),
          (error) => {
            assert(error instanceof OwnershipDiagnosticError, String(error));
            assert.equal(
              error.diagnostic.code,
              "NXHX-OWNERSHIP-MANIFEST-0001",
            );
            assert.notEqual(error.diagnostic.resolution, "");
            return true;
          },
        );
        assert.deepEqual(state.requests, []);
        assert.equal(read(root, MANIFEST), wrong);
      } finally {
        lease.release();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a stray file in src-gen stops the first publication with a fix", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Stray"));
      const runtime = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime, validate: false });
      await runCleanCommand({ start: root, runtime });
      const emptyManifest = read(root, MANIFEST);
      const stray = path.join(root, "src-gen/notes.ts");
      writeFileSync(stray, "export const notes = true;\n", "utf8");
      const lease = acquireDevelopmentSessionLease(root);
      try {
        await assert.rejects(
          startingGeneration(root, runtime, lease),
          (error) => {
            // Before nxhx-s8y.1.65 this was NXHX-CLI-PROCESS-0002 with no
            // resolution.
            assert(error instanceof OwnershipDiagnosticError, String(error));
            assert.equal(
              error.diagnostic.code,
              "NXHX-OWNERSHIP-UNOWNED-0008",
            );
            assert.equal(error.diagnostic.target, "src-gen");
            assert.match(error.diagnostic.actual, /unowned file: notes\.ts$/);
            assert.match(
              error.diagnostic.resolution,
              /^src-gen holds only Genes output\. Move the named file out of src-gen/,
            );
            return true;
          },
        );
        assert.equal(
          readFileSync(stray, "utf8"),
          "export const notes = true;\n",
        );
        assert.equal(read(root, MANIFEST), emptyManifest);
      } finally {
        lease.release();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("dev reports a publication that it rolled back first", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Rollback"));
      const runtime = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime, validate: false });
      // clean stops after it wrote its empty manifest, as after a crash.
      await assert.rejects(
        runCleanCommand({
          start: root,
          runtime,
          faultInjector(point): void {
            if (point.kind === "manifest-published") {
              throw new PublicationCrashSimulationError(point);
            }
          },
        }),
        PublicationCrashSimulationError,
      );
      const lease = acquireDevelopmentSessionLease(root);
      try {
        const starting = await startingGeneration(root, runtime, lease);
        assert.equal(starting.recovery.action, "rolled-back");
        assert.notEqual(starting.recovery.transactionId, null);
        assert.equal(
          existsSync(path.join(root, ".nextjshx/transaction.json")),
          false,
        );
        // The rollback restored the manifest that records the Genes output.
        assert.equal(starting.publication, null);
        assert.notEqual(starting.imported?.import, undefined);
        const quiet = await startingGeneration(root, runtime, lease);
        assert.equal(quiet.recovery.action, "none");
      } finally {
        lease.release();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a damaged manifest stops dev before Haxe runs", async () => {
    const root = fixtureRoot();
    try {
      const state = stateFor(simplePlan("Damaged"));
      const runtime = runtimeFor(state);
      await runGenerateCommand({ start: root, runtime, validate: false });
      await runCleanCommand({ start: root, runtime });
      writeFileSync(path.join(root, MANIFEST), "{\n", "utf8");
      state.requests.length = 0;
      const lease = acquireDevelopmentSessionLease(root);
      try {
        await assert.rejects(
          startingGeneration(root, runtime, lease),
          (error) => {
            assert(error instanceof CliDiagnosticError, String(error));
            assert.equal(error.diagnostic.code, "NXHX-CLI-DEV-0010");
            assert.equal(error.diagnostic.subject, MANIFEST);
            assert.match(error.diagnostic.resolution, /repair the ownership/);
            return true;
          },
        );
        assert.deepEqual(state.requests, []);
        assert.equal(read(root, MANIFEST), "{\n");
      } finally {
        lease.release();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test("the Genes output guard gives each refused entry its own ownership code", async (t) => {
  // nxhx-s8y.1.67: before, every refusal of the Genes guard was
  // NXHX-OWNERSHIP-UNOWNED-0008, even for a link or an unreadable folder.
  // The guard reads a private candidate folder, as in dev; the diagnostic
  // names the path that the entry has in the project. `prepare` adds the
  // entry and may return a function that undoes what would block the
  // removal of the fixture.
  const refusal = async (
    prepare: (candidate: string) => (() => void) | void,
  ): Promise<OwnershipDiagnosticError> => {
    const root = mkdtempSync(path.join(os.tmpdir(), "nextjshx-guard-"));
    try {
      const candidate = path.join(root, ".nextjshx/candidate");
      mkdirSync(candidate, { recursive: true });
      writeFileSync(path.join(candidate, "index.tsx"), "export {};\n", "utf8");
      writeGenesOutputManifest(root, "index.tsx", ["index.tsx"], candidate);
      // Oracle: the same folder without the entry passes the guard.
      assert.deepEqual(
        compilerOutputRecords(root, candidate, "src-gen", "index.tsx").map(
          (record) => record.path,
        ),
        [
          "src-gen/.genes-output-index.tsx-" +
            `${createHash("sha256").update("index.tsx").digest("hex")}.manifest`,
          "src-gen/index.tsx",
        ].sort(),
      );
      const restore = prepare(candidate);
      try {
        let refused: unknown = null;
        try {
          compilerOutputRecords(root, candidate, "src-gen", "index.tsx");
        } catch (error) {
          refused = error;
        }
        assert(refused instanceof OwnershipDiagnosticError, String(refused));
        assert.notEqual(refused.diagnostic.resolution, "");
        return refused;
      } finally {
        restore?.();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  await t.test("a symbolic link", async () => {
    const error = await refusal((candidate) => {
      symlinkSync("index.tsx", path.join(candidate, "link.ts"));
    });
    assert.equal(error.diagnostic.code, "NXHX-OWNERSHIP-SYMLINK-0006");
    assert.equal(error.diagnostic.target, "src-gen/link.ts");
    assert.equal(error.diagnostic.actual, "symbolic link");
    assert.match(
      error.diagnostic.resolution,
      /^src-gen holds only Genes output\. Remove the link/,
    );
  });

  await t.test("a special file", async () => {
    const error = await refusal((candidate) => {
      const fifo = spawnSync("mkfifo", [path.join(candidate, "pipe")]);
      assert.equal(fifo.status, 0, "mkfifo could not create a named pipe");
    });
    assert.equal(error.diagnostic.code, "NXHX-OWNERSHIP-TARGET-0013");
    assert.equal(error.diagnostic.target, "src-gen/pipe");
    assert.equal(error.diagnostic.actual, "special filesystem entry");
    assert.match(
      error.diagnostic.resolution,
      /^src-gen holds only Genes output\. Move the entry out of src-gen/,
    );
  });

  await t.test("a file that the Genes manifest does not list", async () => {
    const error = await refusal((candidate) => {
      writeFileSync(path.join(candidate, "notes.ts"), "export {};\n", "utf8");
    });
    assert.equal(error.diagnostic.code, "NXHX-OWNERSHIP-UNOWNED-0008");
    assert.equal(error.diagnostic.target, "src-gen");
    assert.match(error.diagnostic.actual, /unowned file: notes\.ts$/);
  });

  await t.test(
    "a folder that cannot be read",
    { skip: process.getuid?.() === 0 ? "root reads any folder" : false },
    async () => {
      const error = await refusal((candidate) => {
        const locked = path.join(candidate, "locked");
        mkdirSync(locked);
        chmodSync(locked, 0o000);
        return () => chmodSync(locked, 0o700);
      });
      assert.equal(error.diagnostic.code, "NXHX-OWNERSHIP-TARGET-0013");
      assert.equal(error.diagnostic.target, "src-gen/locked");
      assert.equal(error.diagnostic.actual, "EACCES");
      assert.match(error.diagnostic.resolution, /^Fix the permissions/);
    },
  );
});

test("a Haxe file that a save leaves empty for a moment is a short dev note, not a setup error", async () => {
  // nxhx-s8y.1.73: many editors, and fs.writeFile, empty a file before they
  // write its new bytes. Under load, a dev build can start in between. dev
  // checks the project setup again for each build and for each candidate,
  // and that check reads the package line of every Haxe file. Before, it
  // took the empty file for a module without a package and stopped the
  // build with NXHX-CLI-SETUP-0016.
  const root = fixtureRoot();
  try {
    switchToOptimizedProfile(root);
    const relative = "haxe/app/Page.hx";
    const source = path.join(root, ...relative.split("/"));
    const content = "package app;\n\nclass Page {}\n";
    mkdirSync(path.dirname(source), { recursive: true });
    writeFileSync(source, content, "utf8");
    const runtime = runtimeFor(stateFor(simplePlan("Saved")));
    const options = { start: root, runtime };
    const sessionHxml = readFileSync(
      resolveDevelopmentProject(options).sessionHxmlPath as string,
    );
    const isEmptySourceNote = (
      diagnostic: Readonly<{ code: string; message: string }>,
    ): void => {
      assert.notEqual(diagnostic.code, "NXHX-CLI-SETUP-0016");
      assert.equal(diagnostic.code, "NXHX-CLI-DEV-0010");
      assert.equal(
        skippedEmptyHaxeSource(diagnostic.message),
        relative,
        diagnostic.message,
      );
    };

    // The first half of the save.
    writeFileSync(source, "");
    // The check at the start of a build, which Genes reports by message.
    assert.throws(
      () => resolveDevelopmentProject(options),
      (error: unknown) => {
        assert(error instanceof CliDiagnosticError, String(error));
        isEmptySourceNote(error.diagnostic);
        assert.equal(skippedEmptyHaxeSource(error.message), relative);
        assert.equal(error.diagnostic.subject, relative);
        assert.equal(error.diagnostic.actual, "an empty file");
        // Shown only when dev starts with the file empty. During dev, the
        // terminal shows a one-line note instead (see dev.test.ts).
        assert.match(
          error.diagnostic.resolution,
          /^If an editor was saving the file, run nextjshx dev again\. Otherwise write the module in the file, or delete the file/,
        );
        return true;
      },
    );
    // The check of a candidate that Haxe built before the save started.
    const admission = await admitDevelopmentCandidate(
      options,
      recoveredTree(root, []),
    );
    assert.equal(admission.ok, false);
    if (!admission.ok) {
      isEmptySourceNote(admission.diagnostic);
    }
    // A command that does not watch the files still refuses the empty file,
    // with a setup error that now says that the file is empty.
    await assert.rejects(
      runGenerateCommand({ start: root, runtime, validate: false }),
      (error: unknown) => {
        assert(error instanceof CliDiagnosticError, String(error));
        assert.equal(error.diagnostic.code, "NXHX-CLI-SETUP-0016");
        assert.equal(error.diagnostic.subject, relative);
        assert.equal(error.diagnostic.actual, "an empty file");
        assert.match(error.diagnostic.message, /is empty/);
        return true;
      },
    );

    // Only zero bytes is empty. A file with only whitespace, a byte order
    // mark, or comments is the state of no save, and dev refuses it as
    // before, as a module with no package declaration.
    for (const bytes of [" \n", "﻿", "// Page comes later.\n"]) {
      writeFileSync(source, bytes, "utf8");
      assert.throws(
        () => resolveDevelopmentProject(options),
        (error: unknown) => {
          assert(error instanceof CliDiagnosticError, String(error));
          assert.equal(error.diagnostic.code, "NXHX-CLI-SETUP-0016");
          assert.equal(error.diagnostic.actual, "no package declaration");
          return true;
        },
        JSON.stringify(bytes),
      );
    }

    // The second half of the save: the next build resolves the project, and
    // the empty moment left the compiler-owned session HXML as it was.
    writeFileSync(source, content, "utf8");
    const saved = resolveDevelopmentProject(options);
    assert.deepEqual(
      readFileSync(saved.sessionHxmlPath as string),
      sessionHxml,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("dev on a schema-v1 project names the command that migrates it", async () => {
  // fixtureRoot writes a schema-v1 config, which has no session HXML.
  const root = fixtureRoot();
  try {
    const runtime = runtimeFor(stateFor(simplePlan("Legacy")));
    await assert.rejects(
      createNextJsHxDevelopmentSession({ start: root, runtime }),
      (error) => {
        // Before nxhx-s8y.1.65 this was a plain Error, so the CLI showed
        // NXHX-CLI-PROCESS-0002 without a resolution.
        assert(error instanceof CliDiagnosticError, String(error));
        assert.equal(error.diagnostic.code, "NXHX-CLI-DEV-0010");
        assert.equal(error.diagnostic.subject, "nextjshx.config.json");
        assert.match(error.diagnostic.resolution, /^Run nextjshx setup/);
        return true;
      },
    );
    // dev gave the project back.
    assert.equal(existsSync(path.join(root, DEV_SESSION_LEASE)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("dev names the fix when its Genes session cannot run Haxe", async (t) => {
  // nxhx-s8y.1.67: before, each of these was a plain Error, so the CLI
  // showed NXHX-CLI-PROCESS-0002 without a resolution.
  const refusal = async (
    root: string,
    runtime: CommandRuntime,
  ): Promise<CliDiagnosticError> => {
    const error = await createNextJsHxDevelopmentSession({
      start: root,
      runtime,
    }).then(
      () => assert.fail("dev created its Genes session"),
      (rejection: unknown) => rejection,
    );
    assert(error instanceof CliDiagnosticError, String(error));
    assert.equal(error.diagnostic.code, "NXHX-CLI-DEV-0010");
    // dev gave the project back.
    assert.equal(existsSync(path.join(root, DEV_SESSION_LEASE)), false);
    return error;
  };

  await t.test("no haxe_libraries directory", async () => {
    const root = fixtureRoot();
    try {
      switchToOptimizedProfile(root);
      const runtime = runtimeFor(stateFor(simplePlan("Libraries")));
      const error = await refusal(root, runtime);
      assert.match(error.diagnostic.message, /haxe_libraries/);
      assert.equal(
        error.diagnostic.subject,
        resolveDevelopmentProject({ start: root, runtime }).projectRoot,
      );
      assert.match(error.diagnostic.resolution, /with lix/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  await t.test("a Haxe command with wrapper arguments", async () => {
    const root = fixtureRoot();
    try {
      switchToOptimizedProfile(root);
      mkdirSync(path.join(root, "haxe_libraries"));
      writeJson(path.join(root, "node_modules/lix/package.json"), {
        name: "lix",
        version: "0.0.0",
      });
      mkdirSync(path.join(root, "node_modules/lix/bin"));
      writeFileSync(
        path.join(root, "node_modules/lix/bin/haxelibshim.js"),
        "",
        "utf8",
      );
      // A real executable that is not a Haxe shim, with a prefix argument.
      const runtime: CommandRuntime = {
        ...runtimeFor(stateFor(simplePlan("Wrapped"))),
        haxeCommand: { command: process.execPath, argsPrefix: ["haxe.js"] },
      };
      const error = await refusal(root, runtime);
      // The Genes session shows only the message, so it names the fix too.
      assert.match(
        error.message,
        /Configure the Haxe command as the Haxe executable itself/,
      );
      assert.equal(error.diagnostic.subject, process.execPath);
      assert.equal(error.diagnostic.actual, "1 prefix argument");
      assert.match(error.diagnostic.resolution, /^Configure the Haxe command/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test("plan collection rejects locally writable control directories", async () => {
  const root = fixtureRoot();
  try {
    const control = path.join(root, ".nextjshx");
    mkdirSync(control, { mode: 0o700 });
    chmodSync(control, 0o777);
    const state = stateFor(simplePlan("UnsafeControl"));
    await assert.rejects(
      runRoutesCommand({ start: root, runtime: runtimeFor(state) }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-PLAN-0004");
        assert.equal(error.diagnostic.actual, "mode 777");
        return true;
      },
    );
    assert.equal(state.requests.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("routes reports public patterns, parameter cardinality, ownership, and parity", async () => {
  const root = fixtureRoot();
  try {
    mkdirSync(path.join(root, "src/app/(native)/catalog/[sku]"), {
      recursive: true,
    });
    writeFileSync(
      path.join(root, "src/app/(native)/catalog/[sku]/page.tsx"),
      "export default function NativeCatalogPage() { return null; }\n",
      "utf8",
    );
    mkdirSync(path.join(root, "src/app/api/health"), { recursive: true });
    writeFileSync(
      path.join(root, "src/app/api/health/route.ts"),
      "export function GET() { return new Response('ok'); }\n",
      "utf8",
    );
    mkdirSync(path.join(root, "src/app/_private"), { recursive: true });
    writeFileSync(
      path.join(root, "src/app/_private/page.tsx"),
      "export default function PrivateHelper() { return null; }\n",
      "utf8",
    );
    mkdirSync(path.join(root, "src/app/components"), { recursive: true });
    writeFileSync(
      path.join(root, "src/app/components/page.test.tsx"),
      "export const fixture = 'not a route';\n",
      "utf8",
    );
    const state = stateFor(
      plan(
        intentValue({
          targetPath: "archive/[[...slug]]/page.tsx",
          segmentPath: "archive/[[...slug]]",
          typeName: "fixture.Archive",
        }),
        intentValue({
          targetPath: "docs/[...parts]/page.tsx",
          segmentPath: "docs/[...parts]",
          typeName: "fixture.Docs",
        }),
        intentValue({
          targetPath: "page.tsx",
          segmentPath: "",
          typeName: "fixture.Home",
        }),
        intentValue({
          targetPath: "teams/[teamId]/page.tsx",
          segmentPath: "teams/[teamId]",
          typeName: "fixture.Team",
        }),
        intentValue({
          targetPath: "teams/TeamButton.tsx",
          segmentPath: "teams",
          typeName: "fixture.TeamButton",
          kind: "client-component",
        }),
      ),
    );
    const runtime = runtimeFor(state);
    await runGenerateCommand({ start: root, runtime, validate: false });
    // Route types from `next typegen` and from an earlier `next dev`.
    for (const folder of [".next/types", ".next/dev/types"]) {
      mkdirSync(path.join(root, folder), { recursive: true });
      writeFileSync(
        path.join(root, folder, "routes.d.ts"),
        "export {};\n",
        "utf8",
      );
    }
    state.requests.length = 0;
    const result = await runRoutesCommand({
      start: root,
      runtime,
      check: true,
    });
    const haxeRoutes = result.routes.filter((route) => route.origin === "haxe");
    const nativeRoutes = result.routes.filter(
      (route) => route.origin === "native",
    );
    assert.deepEqual(
      haxeRoutes.map((route) => route.publicPattern),
      ["/archive/[[...slug]]", "/docs/[...parts]", "/", "/teams/[teamId]"],
    );
    assert.deepEqual(
      haxeRoutes.map((route) => route.parameters),
      [
        [{ name: "slug", kind: "optional-catch-all", segmentIndex: 2 }],
        [{ name: "parts", kind: "catch-all", segmentIndex: 2 }],
        [],
        [{ name: "teamId", kind: "single", segmentIndex: 2 }],
      ],
    );
    assert(haxeRoutes.every((route) => route.ownership === "owned-current"));
    assert.deepEqual(
      nativeRoutes.map((route) => ({
        source: route.source,
        kind: route.kind,
        publicPattern: route.publicPattern,
        parameters: route.parameters,
        ownership: route.ownership,
      })),
      [
        {
          source: "src/app/(native)/catalog/[sku]/page.tsx",
          kind: "page",
          publicPattern: "/catalog/[sku]",
          parameters: [{ name: "sku", kind: "single", segmentIndex: 2 }],
          ownership: "native",
        },
        {
          source: "src/app/api/health/route.ts",
          kind: "route-handler",
          publicPattern: "/api/health",
          parameters: [],
          ownership: "native",
        },
      ],
    );
    assert(result.routes.every((route) => route.parity === "accepted"));
    assert.match(
      state.routeParitySource ?? "",
      /Route<"\/catalog\/nextjshx-probe"> = "\/catalog\/nextjshx-probe"/,
    );
    assert.match(
      state.routeParitySource ?? "",
      /Route<"\/api\/health"> = "\/api\/health"/,
    );
    assert.equal(state.routeParitySource?.includes("[sku]"), false);
    // The probe reads the production files of tsconfig.json, which the fake
    // tsc compares with the strict check; development route types stay out.
    assert.deepEqual(state.routeParityFiles?.slice(0, 2), [
      `${FIXED_UUID}.routes.ts`,
      "../../next-env.d.ts",
    ]);
    for (const file of [
      "../../.next/types/routes.d.ts",
      "../../src/app/api/health/route.ts",
    ]) {
      assert(state.routeParityFiles?.includes(file), `the probe reads ${file}`);
    }
    assert.equal(
      state.routeParityFiles?.includes("../../.next/dev/types/routes.d.ts"),
      false,
    );
    assert.deepEqual(
      state.requests.map((request) => request.source),
      ["haxe", "next", "tsc", "tsc", "react-lint"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("boundaries joins sanitized Haxe evidence to compatible final Next chunks", async () => {
  const root = fixtureRoot();
  try {
    const targetPath = "_nextjshx/client/abc/Leaf.tsx";
    const owner = "fixture.Leaf";
    const state = stateFor(
      plan(
        intentValue({
          targetPath,
          segmentPath: "",
          typeName: owner,
          kind: "client-component",
        }),
      ),
    );
    state.boundaryPlan = clientBoundaryPlan(owner, targetPath);
    const configPath = path.join(root, "nextjshx.config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<
      string,
      unknown
    >;
    config.boundaries = {
      maxDirectDependencies: 0,
      maxObservedClientBytes: 0,
    };
    writeJson(configPath, config);

    mkdirSync(path.join(root, ".next"), { recursive: true });
    writeFileSync(path.join(root, ".next/BUILD_ID"), "fixture-build\n", "utf8");
    writeJson(path.join(root, ".next/diagnostics/framework.json"), {
      name: "Next.js",
      version: NEXT_VERSION,
    });
    const chunk = ".next/static/chunks/leaf.js";
    mkdirSync(path.dirname(path.join(root, chunk)), { recursive: true });
    writeFileSync(path.join(root, chunk), "leaf-client", "utf8");
    const moduleKey = `[project]/tmp/${path.basename(root)}/src/app/${targetPath}`;
    const manifestPath = path.join(
      root,
      ".next/server/app/page_client-reference-manifest.js",
    );
    mkdirSync(path.dirname(manifestPath), { recursive: true });
    // The compact client-reference manifest that Turbopack writes with the
    // pinned Next release (see next-client-artifacts.test.ts).
    writeFileSync(
      manifestPath,
      [
        "(() => {",
        'const s = ["/_next/static/chunks/leaf.js"];',
        'const e = (id, chunks, async = false) => ({ id, name: "*", chunks, async }), n = (id, chunks, async) => ({ "*": e(id, chunks, async) });',
        `const m = {"moduleLoading":{"prefix":""},"clientModules":{${JSON.stringify(moduleKey)}:e(1,[s[0]])}};`,
        '(globalThis.__RSC_MANIFEST ??= {})["/page"] = m;',
        "})();",
        "",
      ].join("\n"),
      "utf8",
    );

    const result = await runBoundariesCommand({
      start: root,
      runtime: runtimeFor(state),
    });
    assert.equal(result.projectRoot, ".");
    assert.deepEqual(result.evidence, {
      haxe: "complete",
      next: "all-client-adapters-observed",
    });
    assert.equal(result.boundaries.length, 1);
    const boundary = result.boundaries[0];
    assert(boundary !== undefined);
    assert.equal(boundary.owner, owner);
    assert.equal(boundary.evidence, "haxe-known");
    assert.equal(boundary.generatedTarget, `src/app/${targetPath}`);
    assert.equal(
      boundary.propsContract,
      "ComponentType<Parameters<typeof Leaf.render>[0]>",
    );
    assert.deepEqual(boundary.nextArtifacts.chunks, [chunk]);
    assert.equal(
      boundary.nextArtifacts.bytes,
      Buffer.byteLength("leaf-client"),
    );
    assert.deepEqual(
      boundary.warnings.map((warning) => [warning.evidence, warning.unit]),
      [
        ["haxe-known", "direct-dependencies"],
        ["next-observed", "bytes"],
      ],
    );
    assert.equal(JSON.stringify(result).includes(root), false);

    let stdout = "";
    const exit = await runCli(
      ["boundaries"],
      {
        cwd: root,
        stdout: (value) => {
          stdout += value;
        },
      },
      runtimeFor(state),
    );
    assert.equal(exit, 0);
    assert.match(
      stdout,
      /Next artifacts: next-observed \| 11 bytes \| 1 chunks/,
    );
    assert.match(
      stdout,
      /Move the client boundary to the smallest interactive leaf/,
    );
    assert.equal(stdout.includes(root), false);

    // The build is newer than every input, but a link can point at a file
    // that changed. The report names the link, because a new build would not
    // help.
    const link = path.join(root, "haxe_libraries/sample.hxml");
    mkdirSync(path.dirname(link));
    symlinkSync("../build.hxml", link);
    const afterInputs = new Date(Date.now() + 5_000);
    utimesSync(path.join(root, ".next/BUILD_ID"), afterInputs, afterInputs);
    const linked = await runBoundariesCommand({
      start: root,
      runtime: runtimeFor(state),
    });
    assert.deepEqual(linked.evidence, { haxe: "complete", next: "unavailable" });
    assert.equal(linked.boundaries[0]?.nextArtifacts.bytes, null);
    assert.match(
      linked.boundaries[0]?.nextArtifacts.reason ?? "",
      /haxe_libraries\/sample\.hxml is a symbolic link/,
    );
    assert.equal(JSON.stringify(linked).includes(root), false);
    rmSync(path.dirname(link), { recursive: true });
    const now = new Date();
    utimesSync(path.join(root, ".next/BUILD_ID"), now, now);

    // A chunk entry that the reader does not know leaves the adapter without
    // bytes, and the report says why with a code instead of "did not expose".
    writeFileSync(
      manifestPath,
      readFileSync(manifestPath, "utf8").replace("e(1,[s[0]])", "e(1,[s[0],[s[0]]])"),
      "utf8",
    );
    const unmeasured = await runBoundariesCommand({
      start: root,
      runtime: runtimeFor(state),
    });
    assert.deepEqual(unmeasured.evidence, { haxe: "complete", next: "unavailable" });
    const unmeasuredBoundary = unmeasured.boundaries[0];
    assert(unmeasuredBoundary !== undefined);
    assert.equal(unmeasuredBoundary.nextArtifacts.evidence, "unavailable");
    assert.equal(unmeasuredBoundary.nextArtifacts.bytes, null);
    assert.match(
      unmeasuredBoundary.nextArtifacts.reason,
      /^NXHX-BOUNDARY-CHUNKS-0007: the compatible build lists this generated adapter as a client reference, but its chunks cannot be measured: \.next\/server\/app\/page_client-reference-manifest\.js lists it, but chunk 2 is neither/,
    );
    assert.deepEqual(
      unmeasuredBoundary.warnings.map((warning) => warning.evidence),
      ["haxe-known"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("checked routes rejects a per-pattern Next parity failure and removes probes", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan("Parity"));
    const runtime = runtimeFor(state);
    await runGenerateCommand({ start: root, runtime, validate: false });
    state.requests.length = 0;
    state.routeParityExit = 2;
    await assert.rejects(
      runRoutesCommand({ start: root, runtime, check: true }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-TYPECHECK-0006");
        assert.match(error.diagnostic.message, /typed route parity probe/);
        assert.match(error.diagnostic.actual, /fixture route parity failure/);
        return true;
      },
    );
    assert.deepEqual(
      state.requests.map((request) => request.source),
      ["haxe", "next", "tsc", "tsc"],
    );
    assert.deepEqual(
      readdirSync(path.join(root, ".nextjshx/plans")),
      [],
      "failed parity validation left private probe artifacts behind",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("routes models native parallel and intercepted views without stealing canonical ownership", async () => {
  const root = fixtureRoot();
  try {
    mkdirSync(path.join(root, "src/app/@modal/(.)photo/[id]"), {
      recursive: true,
    });
    writeFileSync(
      path.join(root, "src/app/@modal/(.)photo/[id]/page.tsx"),
      "export default function InterceptedPhoto() { return null; }\n",
      "utf8",
    );
    writeFileSync(
      path.join(root, "src/app/@modal/default.tsx"),
      "export default function ModalDefault() { return null; }\n",
      "utf8",
    );
    mkdirSync(path.join(root, "src/app/photo/[id]"), { recursive: true });
    writeFileSync(
      path.join(root, "src/app/photo/[id]/page.tsx"),
      "export default function CanonicalPhoto() { return null; }\n",
      "utf8",
    );
    mkdirSync(path.join(root, "src/app/@analytics"), { recursive: true });
    writeFileSync(
      path.join(root, "src/app/@analytics/page.tsx"),
      "export default function AnalyticsSlot() { return null; }\n",
      "utf8",
    );
    writeFileSync(
      path.join(root, "src/app/@analytics/default.tsx"),
      "export default function AnalyticsDefault() { return null; }\n",
      "utf8",
    );
    const state = stateFor(simplePlan("Safe"));
    const runtime = runtimeFor(state);
    await runGenerateCommand({ start: root, runtime, validate: false });
    state.requests.length = 0;
    const result = await runRoutesCommand({
      start: root,
      runtime,
      check: true,
    });
    const intercepted = result.routes.find(
      (route) =>
        route.filesystemPath === "src/app/@modal/(.)photo/[id]/page.tsx",
    );
    assert.deepEqual(intercepted, {
      origin: "native",
      source: "src/app/@modal/(.)photo/[id]/page.tsx",
      kind: "page",
      segmentPath: "@modal/(.)photo/[id]",
      targetPath: "@modal/(.)photo/[id]/page.tsx",
      filesystemPath: "src/app/@modal/(.)photo/[id]/page.tsx",
      publicPattern: "/photo/[id]",
      topology: "intercepted-view",
      parallelSlots: ["modal"],
      interception: {
        marker: "(.)",
        segmentIndex: 2,
        interceptingPath: "/",
        interceptedPath: "/photo/[id]",
      },
      parameters: [{ name: "id", kind: "single", segmentIndex: 2 }],
      ownership: "native",
      parity: "accepted",
    });
    const parallel = result.routes.find(
      (route) => route.filesystemPath === "src/app/@analytics/page.tsx",
    );
    assert.equal(parallel?.publicPattern, "/");
    assert.equal(parallel?.topology, "parallel-view");
    assert.deepEqual(parallel?.parallelSlots, ["analytics"]);
    assert.deepEqual(
      state.requests.map((request) => request.source),
      ["haxe", "next", "tsc", "tsc", "react-lint"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("routes rejects an intercepted view without its canonical hard-navigation page", async () => {
  const root = fixtureRoot();
  try {
    mkdirSync(path.join(root, "src/app/@modal/(.)photo"), { recursive: true });
    writeFileSync(
      path.join(root, "src/app/@modal/(.)photo/page.tsx"),
      "export default function InterceptedPhoto() { return null; }\n",
      "utf8",
    );
    writeFileSync(
      path.join(root, "src/app/@modal/default.tsx"),
      "export default function ModalDefault() { return null; }\n",
      "utf8",
    );
    const state = stateFor(simplePlan("Safe"));
    await assert.rejects(
      runRoutesCommand({
        start: root,
        runtime: runtimeFor(state),
        check: true,
      }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-ROUTE-0007");
        assert.equal(
          error.diagnostic.subject,
          "src/app/@modal/(.)photo/page.tsx",
        );
        assert.equal(error.diagnostic.expected, "a canonical page for /photo");
        assert.equal(error.diagnostic.actual, "missing");
        assert.match(error.diagnostic.resolution, /hard-navigation route/);
        return true;
      },
    );
    assert.deepEqual(
      state.requests.map((request) => request.source),
      ["haxe"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("generation rejects a Next 16 parallel slot without an explicit default", async () => {
  const root = fixtureRoot();
  try {
    mkdirSync(path.join(root, "src/app/@reports"), { recursive: true });
    writeFileSync(
      path.join(root, "src/app/@reports/page.tsx"),
      "export default function Reports() { return null; }\n",
      "utf8",
    );
    const state = stateFor(simplePlan("Safe"));
    await assert.rejects(
      runGenerateCommand({
        start: root,
        runtime: runtimeFor(state),
        validate: false,
      }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-ROUTE-0007");
        assert.equal(error.diagnostic.subject, "src/app/@reports");
        assert.match(error.diagnostic.message, /required by Next 16/);
        assert.match(
          error.diagnostic.resolution,
          /@:next\.default\("@reports"\)/,
        );
        return true;
      },
    );
    assert.deepEqual(
      state.requests.map((request) => request.source),
      ["haxe"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("routes rejects route-group aliases that claim one canonical public URL", async () => {
  const root = fixtureRoot();
  try {
    for (const group of ["(first)", "(second)"]) {
      mkdirSync(path.join(root, "src/app", group, "same"), { recursive: true });
      writeFileSync(
        path.join(root, "src/app", group, "same/page.tsx"),
        "export default function SamePage() { return null; }\n",
        "utf8",
      );
    }
    const state = stateFor(simplePlan("Safe"));
    await assert.rejects(
      runRoutesCommand({ start: root, runtime: runtimeFor(state) }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-ROUTE-0007");
        assert.equal(error.diagnostic.subject, "/same");
        assert.match(error.diagnostic.message, /same canonical public route/);
        return true;
      },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("doctor checks the pinned environment and reports interrupted transaction state", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan());
    const runtime = runtimeFor(state);
    await runGenerateCommand({ start: root, runtime, validate: false });
    const ownedAdapterPath = path.join(root, "src/app/page/page.tsx");
    const ownedAdapter = readFileSync(ownedAdapterPath, "utf8");
    state.requests.length = 0;
    const healthy = await runDoctorCommand({ start: root, runtime });
    assert.equal(healthy.ok, true);
    assert(
      healthy.checks.some(
        (check) =>
          check.code === "NXHX-DOCTOR-PLAN-0010" && check.status === "pass",
      ),
    );
    assert(
      healthy.checks.some(
        (check) =>
          check.code === "NXHX-DOCTOR-UPSTREAM-0011" && check.status === "info",
      ),
    );

    writeFileSync(ownedAdapterPath, `${ownedAdapter}// local drift\n`, "utf8");
    const drifted = await runDoctorCommand({ start: root, runtime });
    assert.equal(drifted.ok, false);
    assert(
      drifted.checks.some(
        (check) =>
          check.code === "NXHX-DOCTOR-MANIFEST-0006" && check.status === "fail",
      ),
    );
    writeFileSync(ownedAdapterPath, ownedAdapter, "utf8");

    writeFileSync(
      path.join(root, ".nextjshx/transaction.json"),
      "interrupted\n",
      "utf8",
    );
    const interrupted = await runDoctorCommand({ start: root, runtime });
    assert.equal(interrupted.ok, false);
    assert(
      interrupted.checks.some(
        (check) =>
          check.code === "NXHX-DOCTOR-TRANSACTION-0007" &&
          check.status === "fail",
      ),
    );

    rmSync(path.join(root, ".nextjshx/transaction.json"), { force: true });
    const configPath = path.join(root, "nextjshx.config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8")) as {
      haxe: { defines: string[] };
    };
    config.haxe.defines = ["genes.ts"];
    writeJson(configPath, config);
    const migratedDefines = await runDoctorCommand({ start: root, runtime });
    assert.equal(migratedDefines.ok, true);
    assert(
      migratedDefines.checks.some(
        (check) =>
          check.code === "NXHX-DOCTOR-PLAN-0010" &&
          check.status === "pass" &&
          check.actual.includes("define(s) derived"),
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("doctor verifies an explicitly configured Next source oracle by version and commit", async () => {
  const root = fixtureRoot();
  try {
    const configPath = path.join(root, "nextjshx.config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8")) as {
      next: Record<string, unknown>;
    };
    config.next.upstreamDir = "upstream-next";
    writeJson(configPath, config);
    writeJson(path.join(root, "upstream-next/packages/next/package.json"), {
      name: "next",
      version: NEXT_UPSTREAM_VERSION,
    });
    const state = stateFor(simplePlan());
    const runtime = runtimeFor(state);
    const accepted = await runDoctorCommand({ start: root, runtime });
    assert.equal(accepted.ok, true);
    assert(
      accepted.checks.some(
        (check) =>
          check.code === "NXHX-DOCTOR-UPSTREAM-0011" && check.status === "pass",
      ),
    );
    assert(state.requests.some((request) => request.source === "git"));

    state.gitCommit = "0000000000000000000000000000000000000000";
    const rejected = await runDoctorCommand({ start: root, runtime });
    assert.equal(rejected.ok, false);
    assert(
      rejected.checks.some(
        (check) =>
          check.code === "NXHX-DOCTOR-UPSTREAM-0011" && check.status === "fail",
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("build CLI passes reviewed Next flags, bounds JSON output, and rejects unsafe or conflicting flags", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan("CliBuild"));
    const runtime = runtimeFor(state);
    let stdout = "";
    let stderr = "";
    const exit = await runCli(
      ["build", "--json", "--", "--profile", "--webpack"],
      {
        cwd: root,
        stdout: (value) => {
          stdout += value;
        },
        stderr: (value) => {
          stderr += value;
        },
      },
      runtime,
    );
    assert.equal(exit, 0);
    assert.equal(stderr, "");
    const decoded = JSON.parse(stdout) as {
      readonly result: {
        readonly command: string;
        readonly nextArguments: readonly string[];
        readonly nextOutput?: string;
      };
    };
    assert.equal(decoded.result.command, "build");
    assert.deepEqual(decoded.result.nextArguments, ["--profile", "--webpack"]);
    assert.equal(Object.hasOwn(decoded.result, "nextOutput"), false);
    const buildRequest = state.requests.find(
      (request) => request.source === "next-build",
    );
    assert.deepEqual(buildRequest?.args, [
      "build",
      ".",
      "--profile",
      "--webpack",
    ]);

    for (const invocation of [
      [
        "build",
        "--json",
        "--experimental-upload-trace",
        "https://example.invalid/trace",
      ],
      ["build", "--json", "--experimental-build-mode", "compile"],
      ["build", "--json", "--debug-build-paths", "app/**"],
      ["build", "--json", "--debug-prerender"],
      ["build", "--json", "--experimental-app-only"],
      ["build", "--json", "--turbo", "--webpack"],
      ["build", "--json", "--future-unknown-flag"],
    ]) {
      stdout = "";
      stderr = "";
      state.requests.length = 0;
      const failureExit = await runCli(
        invocation,
        {
          cwd: root,
          stdout: (value) => {
            stdout += value;
          },
          stderr: (value) => {
            stderr += value;
          },
        },
        runtime,
      );
      assert.equal(failureExit, 1);
      assert.equal(stdout, "");
      const failure = JSON.parse(stderr) as {
        readonly error: { readonly code: string };
      };
      assert.equal(failure.error.code, "NXHX-CLI-USAGE-0001");
      assert.equal(state.requests.length, 0);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI shows the warnings of a successful Haxe build once", async () => {
  const macroTrace = "haxe/AppMacro.hx:3: checked";
  const warning = "haxe/App.hx:5: characters 10-22 : Warning : (WDeprecated) use render";
  // genes-ts prints some warnings only while it writes the output.
  const generatorWarning = "haxe/App.hx:9: characters 1-4 : Warning : from the generator";
  const typed = `${macroTrace}\n${warning}`;
  const written = `${typed}\n${generatorWarning}`;
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan("Warnings"));
    state.haxeOutput = (noOutput) => ({
      stdout: `${macroTrace}\n`,
      stderr: `${warning}\n${noOutput ? "" : `${generatorWarning}\n`}`,
    });
    const runtime = runtimeFor(state);
    for (const [command, expected] of [
      ["generate", written],
      ["typecheck", written],
      ["routes", typed],
      ["boundaries", typed],
      ["doctor", typed],
      ["build", written],
    ] as const) {
      state.requests.length = 0;
      const human = await cliRun(root, [command], runtime);
      assert.equal(human.exit, 0, `${command}: ${human.stdout}${human.stderr}`);
      assert.equal(human.stderr, `${expected}\n`, command);
    }
    // The last command, build, compiled more than once and still printed each line once.
    const compiles = state.requests.filter(
      (request) => request.source === "haxe" && !request.args.includes("--version"),
    );
    assert(compiles.length > 1, `build compiled ${compiles.length} time(s)`);

    // With --json, each stream holds one JSON document and nothing else.
    const passed = await cliRun(root, ["typecheck", "--json"], runtime);
    assert.equal(passed.exit, 0, passed.stderr);
    assert.equal(passed.stderr, "");
    assert.deepEqual(
      (JSON.parse(passed.stdout) as { readonly haxeOutput?: unknown }).haxeOutput,
      [written],
    );
    state.nextExit = 1;
    const failed = await cliRun(root, ["typecheck", "--json"], runtime);
    assert.equal(failed.exit, 1);
    assert.equal(failed.stdout, "");
    const failure = JSON.parse(failed.stderr) as {
      readonly error: { readonly code: string };
      readonly haxeOutput?: unknown;
    };
    assert.equal(failure.error.code, "NXHX-CLI-TYPECHECK-0006");
    assert.deepEqual(failure.haxeOutput, [written]);

    // A silent build adds nothing.
    state.nextExit = 0;
    state.haxeOutput = () => ({ stdout: "", stderr: "" });
    const silent = await cliRun(root, ["typecheck"], runtime);
    assert.equal(silent.stderr, "");
    const silentJson = await cliRun(root, ["typecheck", "--json"], runtime);
    assert.equal(
      Object.hasOwn(JSON.parse(silentJson.stdout) as object, "haxeOutput"),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI emits stable machine JSON for both success and usage failure", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan("Json"));
    const runtime = runtimeFor(state);
    let stdout = "";
    let stderr = "";
    const successExit = await runCli(
      ["routes", "--json"],
      {
        cwd: root,
        stdout: (value) => {
          stdout += value;
        },
        stderr: (value) => {
          stderr += value;
        },
      },
      runtime,
    );
    assert.equal(successExit, 0);
    assert.equal(stderr, "");
    const decoded = JSON.parse(stdout) as {
      readonly ok: boolean;
      readonly result: { readonly command: string };
    };
    assert.equal(decoded.ok, true);
    assert.equal(decoded.result.command, "routes");

    stdout = "";
    stderr = "";
    const failureExit = await runCli(
      ["generate", "--check", "--json"],
      {
        cwd: root,
        stdout: (value) => {
          stdout += value;
        },
        stderr: (value) => {
          stderr += value;
        },
      },
      runtime,
    );
    assert.equal(failureExit, 1);
    assert.equal(stdout, "");
    const failure = JSON.parse(stderr) as {
      readonly ok: boolean;
      readonly error: { readonly code: string };
    };
    assert.equal(failure.ok, false);
    assert.equal(failure.error.code, "NXHX-CLI-USAGE-0001");

    stdout = "";
    stderr = "";
    const missingPathExit = await runCli(
      ["repair", "--json"],
      {
        cwd: root,
        stdout: (value) => {
          stdout += value;
        },
        stderr: (value) => {
          stderr += value;
        },
      },
      runtime,
    );
    assert.equal(missingPathExit, 1);
    assert.equal(stdout, "");
    const missingPath = JSON.parse(stderr) as {
      readonly error: { readonly code: string };
    };
    assert.equal(missingPath.error.code, "NXHX-CLI-USAGE-0001");
    assert.equal(state.requests.length, 1);

    mkdirSync(path.join(root, "src/app/json"), { recursive: true });
    writeFileSync(
      path.join(root, "src/app/json/page.tsx"),
      "export default function NativePage() { return null; }\n",
      "utf8",
    );
    stderr = "";
    const blockedExit = await runCli(
      ["generate", "--no-check", "--json"],
      {
        cwd: root,
        stdout: (value) => {
          stdout += value;
        },
        stderr: (value) => {
          stderr += value;
        },
      },
      runtime,
    );
    assert.equal(blockedExit, 1);
    const blocked = JSON.parse(stderr) as {
      readonly error: { readonly code: string; readonly source: string };
      readonly blocked: readonly string[];
    };
    assert.equal(blocked.error.code, "NXHX-OWNERSHIP-UNOWNED-0008");
    assert.equal(blocked.error.source, "fixture.Json.render");
    assert.deepEqual(blocked.blocked, ["src/app/json/page.tsx"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI typecheck reports its publication in the same JSON shape as generate", async () => {
  const root = fixtureRoot();
  try {
    const runtime = runtimeFor(stateFor(simplePlan("Shape")));
    const checked = await cliRun(root, ["typecheck", "--json"], runtime);
    assert.equal(checked.exit, 0, checked.stderr);
    const typecheck = JSON.parse(checked.stdout) as {
      readonly result: Readonly<Record<string, unknown>> & {
        readonly publication: Readonly<Record<string, unknown>>;
      };
    };
    assert.equal(typecheck.result.publication.action, "published");
    assert.deepEqual(typecheck.result.publication.created, [
      "src/app/shape/page.tsx",
    ]);
    assert.equal("planned" in typecheck.result, false);

    const generatedRun = await cliRun(
      root,
      ["generate", "--no-check", "--json"],
      runtime,
    );
    assert.equal(generatedRun.exit, 0, generatedRun.stderr);
    const generate = JSON.parse(generatedRun.stdout) as {
      readonly result: {
        readonly publication: Readonly<Record<string, unknown>>;
      };
    };
    assert.deepEqual(
      Object.keys(typecheck.result.publication).sort(),
      Object.keys(generate.result.publication).sort(),
    );

    const human = await cliRun(root, ["typecheck"], runtime);
    assert.equal(human.exit, 0, human.stderr);
    assert.match(human.stdout, /^publication: unchanged$/m);
    assert.match(human.stdout, /^unchanged \(1\)$/m);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI human route output makes filesystem topology explicit", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan("Human"));
    let stdout = "";
    let stderr = "";
    const exitCode = await runCli(
      ["routes"],
      {
        cwd: root,
        stdout: (value) => {
          stdout += value;
        },
        stderr: (value) => {
          stderr += value;
        },
      },
      runtimeFor(state),
    );
    assert.equal(exitCode, 0);
    assert.equal(stderr, "");
    assert.match(
      stdout,
      /\/human \| haxe \| page \| src\/app\/human\/page\.tsx \| topology=canonical \| slots=none \| interception=none \| params=none \| ownership=planned \| parity=not-checked/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const HOOK_FINDING = Object.freeze({
  file: "src-gen/index.tsx",
  line: 4,
  column: 7,
  rule: "react-hooks/rules-of-hooks" as const,
  message: 'React Hook "useState" is called conditionally.',
});

test("typecheck lints every owned module and names the Haxe source of a finding", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan("Linted"));
    const runtime = runtimeFor(state);
    const passed = await runTypecheckCommand({ start: root, runtime });
    assert.equal(passed.reactLint, "passed");
    const manifest = parseGeneratedOutputManifest(
      JSON.parse(read(root, ".nextjshx/manifest.json")),
    );
    assert.deepEqual(
      [...(state.lintedFiles ?? [])].sort(),
      [...manifest.compilerOutputs, ...manifest.outputs]
        .map((output) => output.path)
        .filter((file) => !file.endsWith(".manifest"))
        .sort(),
    );
    assert(state.lintedFiles?.includes("src/app/linted/page.tsx"));

    const adapter = manifest.outputs[0];
    assert(adapter !== undefined);
    mkdirSync(path.join(root, "haxe"));
    writeFileSync(path.join(root, "haxe/index.hx"), "// authored\n", "utf8");
    state.lintReport = {
      findings: [HOOK_FINDING, { ...HOOK_FINDING, file: adapter.path }],
    };
    await assert.rejects(
      runTypecheckCommand({ start: root, runtime }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-REACT-0017");
        const [module, page] = error.diagnostic.actual.split("\n");
        assert.equal(
          module,
          'src-gen/index.tsx:4:7 react-hooks/rules-of-hooks: React Hook "useState" is called conditionally. (from haxe/index.hx)',
        );
        assert(page?.endsWith(`(from ${adapter.source})`), page);
        return true;
      },
    );
    assert.deepEqual(readdirSync(path.join(root, ".nextjshx/plans")), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a React lint finding stops build before next build, also when nothing changed", async () => {
  const root = fixtureRoot();
  try {
    const state = stateFor(simplePlan("Linted"));
    const runtime = runtimeFor(state);
    await runGenerateCommand({ start: root, runtime, validate: false });
    assert.deepEqual(
      state.requests.map((request) => request.source),
      ["haxe"],
      "generate --no-check does not lint",
    );
    state.lintReport = { findings: [HOOK_FINDING] };
    await assert.rejects(runBuildCommand({ start: root, runtime }), (error) => {
      assert(error instanceof PublicationDiagnosticError);
      assert.equal(error.diagnostic.code, "NXHX-TRANSACTION-VALIDATION-0008");
      assert.match(error.diagnostic.actual, /^NXHX-CLI-REACT-0017: /);
      assert.match(error.diagnostic.actual, /react-hooks\/rules-of-hooks/);
      return true;
    });
    assert.equal(
      state.requests.some((request) => request.source === "next-build"),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a React lint that did not check every module never passes", async (t) => {
  const cases: readonly (readonly [string, Partial<FakeToolchain>, RegExp])[] =
    [
      ["the process fails", { lintExit: 1 }, /^exit 1/],
      ["the output is not JSON", { lintOutput: "warning" }, /^exit 0: warning/],
      ["a file has no result", { lintReport: { files: [] } }, /^exit 0/],
      [
        "a finding has an unknown rule",
        {
          lintReport: {
            findings: [
              { ...HOOK_FINDING, rule: "other" as "react-hooks/purity" },
            ],
          },
        },
        /^exit 0/,
      ],
      [
        "a file does not parse",
        {
          lintReport: {
            unchecked: [
              { file: "src-gen/index.tsx", message: "1:1 Parsing error" },
            ],
          },
        },
        /^src-gen\/index\.tsx:1:1 Parsing error$/,
      ],
    ];
  for (const [name, change, actual] of cases) {
    await t.test(name, async () => {
      const root = fixtureRoot();
      try {
        const state = stateFor(simplePlan("Linted"));
        Object.assign(state, change);
        await assert.rejects(
          runTypecheckCommand({ start: root, runtime: runtimeFor(state) }),
          (error) => {
            assert(error instanceof CliDiagnosticError);
            assert.equal(error.diagnostic.code, "NXHX-CLI-REACT-0017");
            assert.match(error.diagnostic.actual, actual);
            return true;
          },
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

test("a missing or unsupported lint package fails the checks and doctor", async (t) => {
  const cases = [
    [
      "missing",
      (root: string) =>
        rmSync(path.join(root, "node_modules/eslint"), { recursive: true }),
      /^eslint missing; /,
    ],
    [
      "too old",
      (root: string) => installFakeReactLint(root, "8.57.1"),
      /^eslint 8\.57\.1; /,
    ],
  ] as const;
  for (const [name, change, found] of cases) {
    await t.test(name, async () => {
      const root = fixtureRoot();
      try {
        change(root);
        const state = stateFor(simplePlan("Linted"));
        const runtime = runtimeFor(state);
        await assert.rejects(
          runTypecheckCommand({ start: root, runtime }),
          (error) => {
            assert(error instanceof CliDiagnosticError);
            assert.equal(error.diagnostic.code, "NXHX-CLI-REACT-0017");
            assert.match(error.diagnostic.actual, found);
            assert.match(error.diagnostic.resolution, /npm install --save-dev/);
            return true;
          },
        );
        const doctor = await runDoctorCommand({ start: root, runtime });
        const check = doctor.checks.find(
          (item) => item.code === "NXHX-DOCTOR-REACT-LINT-0013",
        );
        assert.equal(check?.status, "fail");
        assert.match(check?.actual ?? "", found);
        assert.equal(doctor.ok, false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

test("the real lint process rejects a conditional Hook in an owned module", async () => {
  const root = fixtureRoot();
  try {
    // The installed packages instead of the fake ones.
    const resolve = createRequire(import.meta.url).resolve;
    for (const name of [
      "eslint",
      "@typescript-eslint/parser",
      "eslint-plugin-react-hooks",
    ]) {
      const link = path.join(root, "node_modules", name);
      rmSync(link, { recursive: true });
      symlinkSync(path.dirname(resolve(`${name}/package.json`)), link, "dir");
    }
    const state = stateFor(simplePlan("Linted"));
    const fake = runtimeFor(state);
    const runtime: CommandRuntime = {
      ...fake,
      processRunner: (request) =>
        request.source === "react-lint"
          ? runProcess(request)
          : (fake.processRunner as typeof runProcess)(request),
    };
    const passed = await runTypecheckCommand({ start: root, runtime });
    assert.equal(passed.reactLint, "passed");

    state.duringTypescript = () =>
      writeFileSync(
        path.join(root, "src-gen/index.tsx"),
        'import { useState } from "react";\nexport function Page(props: { on: boolean }) {\n  if (props.on) useState(0);\n}\n',
        "utf8",
      );
    await assert.rejects(
      runTypecheckCommand({ start: root, runtime }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-REACT-0017");
        assert.match(
          error.diagnostic.actual,
          /^src-gen\/index\.tsx:3:17 react-hooks\/rules-of-hooks: React Hook "useState" is called conditionally/,
        );
        return true;
      },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
