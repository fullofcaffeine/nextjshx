import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import type {
  AcceptedGeneration,
  DevelopmentEvent,
  DevelopmentSession,
  DevelopmentState,
  ExternalChange,
} from "@genes-ts/tooling/session";

import {
  CliDiagnosticError,
  acquireDevelopmentSessionLease,
  nextDevProcessRequest,
  runCli,
  runDevCommand,
  validatedNextDevArguments,
  type DevOutputEvent,
  type DevRuntime,
  type DevShutdownSignal,
  type DevelopmentAdmissionDiagnostic,
  type DevelopmentProject,
  type ManagedDevProcess,
  type NextJsHxConfig,
  type NextProjectDiscovery,
  type PublicationResult,
} from "../src/index.js";
import { GENES_RECOVERY_MESSAGES } from "../src/dev.js";
import type { RecoveryResult } from "../src/publisher.js";
import {
  developmentAllowedRoots,
  developmentExistingGenerationPolicy,
  developmentExtraInputKind,
  requireStableDevelopmentExtraInputKind,
} from "../src/development-session.js";
import {
  DEV_DEBUG_ENVIRONMENT_VARIABLE,
  debugEventLine,
} from "../src/dev.js";
import { NEXT_VERSION } from "../src/toolchain-identities.js";

test("development input kind keeps missing paths watchable", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "nextjshx-dev-input-"));
  try {
    const missing = path.join(root, "schema", "domain.json");
    assert.equal(developmentExtraInputKind(missing), "exact");

    const directory = path.join(root, "schema");
    mkdirSync(directory);
    assert.equal(developmentExtraInputKind(directory), "tree");

    const file = path.join(directory, "domain.json");
    writeFileSync(file, "{}\n", "utf8");
    assert.equal(developmentExtraInputKind(file), "exact");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("one dev session owns a project, and its lease ends with it", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "nextjshx-dev-lease-"));
  try {
    const file = path.join(root, ".nextjshx", "dev-session.json");
    const lease = acquireDevelopmentSessionLease(root);
    const record = JSON.parse(readFileSync(file, "utf8")) as Record<
      string,
      unknown
    >;
    assert.equal(record.pid, process.pid);
    assert.equal(record.hostname, os.hostname());
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.throws(
      () => acquireDevelopmentSessionLease(root),
      (error: unknown) =>
        error instanceof CliDiagnosticError &&
        error.diagnostic.code === "NXHX-CLI-DEV-0010" &&
        /another nextjshx dev/.test(error.diagnostic.message),
    );
    lease.release();
    assert.equal(existsSync(file), false);
    lease.release();

    // A lease left by a dev process that no longer runs is replaced.
    const exited = spawnSync(process.execPath, ["-e", ""]);
    assert.equal(exited.status, 0);
    writeFileSync(file, `${JSON.stringify({ ...record, pid: exited.pid })}\n`);
    const next = acquireDevelopmentSessionLease(root);
    assert.equal(
      (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>).pid,
      process.pid,
    );
    // Release never removes a lease that another process wrote since.
    writeFileSync(file, "replaced\n");
    next.release();
    assert.equal(readFileSync(file, "utf8"), "replaced\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("development keeps interrupted Genes publication recovery enabled", () => {
  const policy = developmentExistingGenerationPolicy(undefined);

  assert.deepEqual(policy, {});
  assert.equal(Object.isFrozen(policy), true);
});

test("development allows the directory that owns an ancestor haxerc", () => {
  const scope = path.join(os.tmpdir(), "nextjshx-haxe-scope");
  const workspace = path.join(scope, "workspace");
  const project = path.join(workspace, "app");

  assert.deepEqual(
    developmentAllowedRoots(
      project,
      workspace,
      project,
      path.join(scope, ".haxerc"),
    ),
    [project, scope, workspace].sort((left, right) =>
      Buffer.from(left).compare(Buffer.from(right)),
    ),
  );
});

test("development requires restart when a missing extra input becomes a tree", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "nextjshx-dev-input-"));
  try {
    const input = path.join(root, "schema");
    const initial = developmentExtraInputKind(input);
    assert.equal(initial, "exact");
    mkdirSync(input);

    assert.throws(
      () => requireStableDevelopmentExtraInputKind(input, initial),
      (error: unknown) => {
        // nxhx-s8y.1.67: a coded diagnostic, not a plain Error. The Genes
        // session shows only the message, so it names the fix too.
        assert(error instanceof CliDiagnosticError, String(error));
        assert.equal(error.diagnostic.code, "NXHX-CLI-DEV-0010");
        assert.match(error.message, /Restart nextjshx dev/);
        assert.equal(error.diagnostic.subject, input);
        assert.equal(error.diagnostic.actual, "a directory");
        assert.match(error.diagnostic.resolution, /start it again/);
        return true;
      },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

interface ControlledProcess {
  readonly handle: ManagedDevProcess;
  readonly stopCount: () => number;
  readonly forceCount: () => number;
  finish(code: number, signal?: NodeJS.Signals | null): void;
}

function controlledProcess(pid: number): ControlledProcess {
  let settle:
    | ((value: {
        readonly code: number;
        readonly signal: NodeJS.Signals | null;
      }) => void)
    | null = null;
  let complete = false;
  let stops = 0;
  let forces = 0;
  const exit = new Promise<{
    readonly code: number;
    readonly signal: NodeJS.Signals | null;
  }>((resolve) => {
    settle = resolve;
  });
  const finish = (code: number, signal: NodeJS.Signals | null = null): void => {
    if (!complete) {
      complete = true;
      settle?.(Object.freeze({ code, signal }));
    }
  };
  return Object.freeze({
    handle: Object.freeze({
      pid,
      exit,
      async stop(): Promise<void> {
        stops += 1;
        finish(143, "SIGTERM");
        await exit;
      },
      forceStop(): void {
        forces += 1;
        finish(1, "SIGKILL");
      },
    }),
    finish,
    stopCount: () => stops,
    forceCount: () => forces,
  });
}

function projectFixture(root = "/fixture/app"): DevelopmentProject {
  const config: NextJsHxConfig = Object.freeze({
    schemaVersion: 1,
    appRoot: "app",
    boundaries: Object.freeze({}),
    haxe: Object.freeze({
      sourceRoots: Object.freeze(["haxe"]),
      generatedRoot: "src-gen",
      extraInputs: Object.freeze([]),
      legacyHxml: "build.hxml",
    }),
    next: Object.freeze({
      package: "next",
      typedRoutes: true,
      cacheComponents: false,
      experimentalCacheDirectives: Object.freeze([]),
    }),
    output: Object.freeze({
      manifest: ".nextjshx/manifest.json",
      format: "project",
    }),
  });
  const discovery: NextProjectDiscovery = Object.freeze({
    packageRoot: root,
    workspaceRoot: root,
    packageJsonPath: `${root}/package.json`,
    configPath: `${root}/nextjshx.config.json`,
    config,
    appRoot: `${root}/app`,
    appRootRelative: "app",
    packageManager: Object.freeze({
      name: "npm",
      version: "10.8.2",
      source: "packageManager",
    }),
    nextPackage: Object.freeze({
      name: "next",
      requestedVersion: NEXT_VERSION,
      installedVersion: NEXT_VERSION,
      packageJsonPath: `${root}/node_modules/next/package.json`,
    }),
    configuredPaths: Object.freeze({
      hxml: `${root}/build.hxml`,
      generatedRoot: `${root}/src-gen`,
      manifest: `${root}/.nextjshx/manifest.json`,
    }),
  });
  return Object.freeze({
    discovery,
    projectRoot: root,
    hxmlPath: `${root}/build.hxml`,
    sessionHxmlPath: `${root}/session.hxml`,
    manifestPath: `${root}/.nextjshx/manifest.json`,
    haxeCommand: Object.freeze({
      command: "haxe",
      argsPrefix: Object.freeze([]),
    }),
    nextCommand: Object.freeze({
      command: process.execPath,
      argsPrefix: Object.freeze(["next-bin.js"]),
    }),
  });
}

class ControlledSession implements DevelopmentSession<DevelopmentAdmissionDiagnostic> {
  readonly #listeners = new Set<
    (event: DevelopmentEvent<DevelopmentAdmissionDiagnostic>) => void
  >();
  readonly #onStart: (session: ControlledSession) => Promise<void>;
  readonly #firstAccepted: Promise<AcceptedGeneration>;
  #resolveFirst: ((accepted: AcceptedGeneration) => void) | null = null;
  #rejectFirst: ((error: Error) => void) | null = null;
  #firstSettled = false;
  #state: DevelopmentState<DevelopmentAdmissionDiagnostic> = Object.freeze({
    kind: "opening",
  });
  #accepted: AcceptedGeneration | null = null;
  #sequence = 0;
  #revision = 0;
  #closes = 0;

  constructor(
    onStart: (session: ControlledSession) => Promise<void> = async () =>
      undefined,
  ) {
    this.#onStart = onStart;
    this.#firstAccepted = new Promise<AcceptedGeneration>((resolve, reject) => {
      this.#resolveFirst = resolve;
      this.#rejectFirst = reject;
    });
    void this.#firstAccepted.catch(() => undefined);
  }

  get state(): DevelopmentState<DevelopmentAdmissionDiagnostic> {
    return this.#state;
  }

  get firstAccepted(): Promise<AcceptedGeneration> {
    return this.#firstAccepted;
  }

  get closeCount(): number {
    return this.#closes;
  }

  inspect() {
    return Object.freeze({
      state: this.#state,
      lastSequence: this.#sequence,
      newestRevision: this.#revision,
      accepted: this.#accepted,
      lastCompilerEvent: null,
    });
  }

  async start(): Promise<void> {
    this.#revision = 1;
    await this.#onStart(this);
  }

  invalidate(_change: ExternalChange): void {
    this.#revision += 1;
  }

  reconcile() {
    return Object.freeze({ ok: true as const, changed: false });
  }

  async waitForIdle(): Promise<void> {}

  async acquirePublishedRead() {
    if (this.#accepted === null) {
      throw new Error("fixture has no accepted generation");
    }
    return Object.freeze({
      generation: this.#accepted.generation,
      release(): void {},
    });
  }

  subscribe(
    listener: (event: DevelopmentEvent<DevelopmentAdmissionDiagnostic>) => void,
  ): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async close(): Promise<void> {
    this.#closes += 1;
    this.#state = Object.freeze({ kind: "closed", retained: this.#accepted });
    if (!this.#firstSettled) {
      this.#firstSettled = true;
      this.#rejectFirst?.(
        new Error("fixture session closed before its first generation"),
      );
    }
    this.#emit(Object.freeze({ kind: "closed" }));
  }

  accept(
    compilerMode: AcceptedGeneration["compilerMode"] = "connected",
  ): AcceptedGeneration {
    const accepted: AcceptedGeneration = Object.freeze({
      generation: (this.#accepted?.generation ?? 0) + 1,
      revision: Math.max(this.#revision, 1),
      acceptedAt: Date.now(),
      manifestDigest: `fixture-${this.#sequence + 1}`,
      compilerMode,
      files: Object.freeze({
        created: Object.freeze(["app/page.tsx"]),
        updated: Object.freeze([]),
        deleted: Object.freeze([]),
      }),
      entryChanged: true,
    });
    this.#accepted = accepted;
    this.#state = Object.freeze({ kind: "ready", accepted });
    if (!this.#firstSettled) {
      this.#firstSettled = true;
      this.#resolveFirst?.(accepted);
    }
    this.#emit(Object.freeze({ kind: "generation-accepted", accepted }));
    return accepted;
  }

  /**
   * A failed revision. `rejected` makes it a candidate that the host
   * validator refused, with that diagnostic, as Genes reports it.
   */
  fail(options: {
    readonly recoverable: boolean;
    readonly message: string;
    readonly rejected?: DevelopmentAdmissionDiagnostic;
  }): void {
    const failure = Object.freeze({
      phase: options.rejected === undefined ? "compile" : "validate",
      revision: Math.max(this.#revision, 1),
      recoverable: options.recoverable,
      diagnostic:
        options.rejected === undefined
          ? Object.freeze({
              code: "GENES-SESSION-COMPILE-001",
              message: options.message,
            })
          : Object.freeze({
              code: "VALIDATION_REJECTED",
              message: options.message,
              details: options.rejected,
            }),
      retained: this.#accepted,
    });
    this.#state =
      this.#accepted === null
        ? Object.freeze({ kind: "blocked", failure })
        : Object.freeze({
            kind: "degraded",
            accepted: this.#accepted,
            failure,
          });
    if (!options.recoverable && !this.#firstSettled) {
      this.#firstSettled = true;
      this.#rejectFirst?.(new Error(options.message));
    }
    this.#emit(Object.freeze({ kind: "failed", failure }));
  }

  /** A failure before the session accepted anything, as Genes reports it. */
  failStartup(
    phase: "recovery" | "inventory",
    code: string,
    message: string,
  ): void {
    const failure = Object.freeze({
      phase,
      revision: null,
      recoverable: false,
      diagnostic: Object.freeze({ code, message }),
      retained: null,
    });
    this.#state = Object.freeze({ kind: "blocked", failure });
    if (!this.#firstSettled) {
      this.#firstSettled = true;
      this.#rejectFirst?.(new Error(message));
    }
    this.#emit(Object.freeze({ kind: "failed", failure }));
  }

  #emit(
    event: DevelopmentEvent<DevelopmentAdmissionDiagnostic>["event"],
  ): void {
    this.#sequence += 1;
    const record: DevelopmentEvent<DevelopmentAdmissionDiagnostic> =
      Object.freeze({
        protocol: "genes.tooling.development-session-event",
        version: 1,
        sequence: this.#sequence,
        at: Date.now(),
        event,
      });
    for (const listener of this.#listeners) {
      listener(record);
    }
  }
}

interface FakeDevState {
  readonly runtime: DevRuntime;
  readonly session: ControlledSession;
  readonly events: DevOutputEvent[];
  readonly nextProcesses: ControlledProcess[];
  /** Session close counts seen at each release of the project lease. */
  readonly leaseReleases: number[];
  emitSignal(signal: DevShutdownSignal): void;
}

function fakeRuntime(
  session: ControlledSession = new ControlledSession(),
  startingPublication: PublicationResult | null = null,
  start: Readonly<{
    recovery?: RecoveryResult;
    handedOverExactTree?: boolean;
  }> = {},
): FakeDevState {
  const project = projectFixture();
  const events: DevOutputEvent[] = [];
  const nextProcesses: ControlledProcess[] = [];
  const leaseReleases: number[] = [];
  let signalHandler: ((signal: DevShutdownSignal) => void) | null = null;
  const runtime: DevRuntime = Object.freeze({
    async createSession() {
      return Object.freeze({
        project,
        session,
        lease: Object.freeze({
          release(): void {
            leaseReleases.push(session.closeCount);
          },
        }),
        startingPublication,
        ...start,
      });
    },
    startNext(): ManagedDevProcess {
      const child = controlledProcess(3_000 + nextProcesses.length);
      nextProcesses.push(child);
      return child.handle;
    },
    signals: Object.freeze({
      subscribe(handler: (signal: DevShutdownSignal) => void): () => void {
        signalHandler = handler;
        return () => {
          signalHandler = null;
        };
      },
    }),
  });
  return Object.freeze({
    runtime,
    session,
    events,
    nextProcesses,
    leaseReleases,
    emitSignal(signal: DevShutdownSignal): void {
      assert.notEqual(signalHandler, null, "signal subscription is installed");
      signalHandler?.(signal);
    },
  });
}

async function eventually(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!condition()) {
    if (Date.now() >= deadline) {
      assert.fail("condition did not become true before the dev test deadline");
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}

function usageDiagnostic(invocation: readonly string[]): boolean {
  assert.throws(
    () => validatedNextDevArguments(invocation),
    (error: unknown) =>
      error instanceof CliDiagnosticError &&
      error.diagnostic.code === "NXHX-CLI-USAGE-0001",
  );
  return true;
}

test("Next dev flags are allowlisted and preserved byte-for-byte", () => {
  const flags = [
    "--turbopack",
    "-p",
    "3100",
    "-H",
    "127.0.0.1",
    "--inspect=127.0.0.1:9230",
  ];
  assert.deepEqual(validatedNextDevArguments(flags), flags);
  assert(usageDiagnostic(["-p", "3000", "--port=3001"]));
  assert(usageDiagnostic(["--turbopack", "--webpack"]));
  assert(usageDiagnostic(["--port", "70000"]));
  assert(
    usageDiagnostic(["--experimental-upload-trace=https://example.invalid"]),
  );
  assert(usageDiagnostic(["project-directory"]));
  assert(usageDiagnostic(["--future-next-flag"]));
});

test("a bare dev adds no bundler flag, so Next's Turbopack default applies on every platform", () => {
  const nextCommand = Object.freeze({
    command: "/fixture/node",
    argsPrefix: Object.freeze(["/fixture/next/dist/bin/next"]),
  });
  const project = Object.freeze({ nextCommand, projectRoot: "/fixture/app" });
  // The request has no platform input: dev and build both leave the bundler to
  // Next unless the user passes one.
  assert.deepEqual(nextDevProcessRequest(project, []), {
    command: "/fixture/node",
    args: ["/fixture/next/dist/bin/next", "dev", "."],
    cwd: "/fixture/app",
    source: "next",
  });
  assert.deepEqual(nextDevProcessRequest(project, ["-p", "3100"]).args, [
    "/fixture/next/dist/bin/next",
    "dev",
    ".",
    "-p",
    "3100",
  ]);
  // An explicit bundler, including webpack, reaches Next unchanged.
  for (const bundler of ["--turbo", "--turbopack", "--webpack"]) {
    assert.deepEqual(
      nextDevProcessRequest(project, [bundler, "-p", "3100"]).args.slice(1),
      ["dev", ".", bundler, "-p", "3100"],
    );
  }
});

test("the CLI requires the separator and prefixes output by its source", async () => {
  let stdout = "";
  let stderr = "";
  const exit = await runCli(
    ["dev", "--", "--turbopack", "-p", "3100"],
    {
      cwd: "/fixture/app",
      stdout: (value) => {
        stdout += value;
      },
      stderr: (value) => {
        stderr += value;
      },
    },
    undefined,
    async (options) => {
      assert.deepEqual(options.nextArgs, ["--turbopack", "-p", "3100"]);
      options.emit({ source: "nextjshx", channel: "stdout", line: "ready" });
      options.emit({
        source: "haxe",
        channel: "stderr",
        line: "typed failure",
      });
      return Object.freeze({
        command: "dev",
        projectRoot: options.start,
        nextArguments: options.nextArgs ?? Object.freeze([]),
        exitCode: 17,
      });
    },
  );
  assert.equal(exit, 17);
  assert.equal(stdout, "[nextjshx] ready\n");
  assert.equal(stderr, "[haxe] typed failure\n");

  stdout = "";
  stderr = "";
  const rejected = await runCli(["dev", "--turbopack"], {
    cwd: "/fixture/app",
    stdout: (value) => {
      stdout += value;
    },
    stderr: (value) => {
      stderr += value;
    },
  });
  assert.equal(rejected, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /NXHX-CLI-USAGE-0001/);
});

test("NEXTJSHX_DEV_DEBUG=1 prints each Genes event with its time, and dev prints none without it", async () => {
  const seen: Array<boolean | undefined> = [];
  const previous = process.env[DEV_DEBUG_ENVIRONMENT_VARIABLE];
  try {
    for (const value of ["1", undefined]) {
      if (value === undefined) {
        delete process.env[DEV_DEBUG_ENVIRONMENT_VARIABLE];
      } else {
        process.env[DEV_DEBUG_ENVIRONMENT_VARIABLE] = value;
      }
      await runCli(
        ["dev", "--"],
        { cwd: "/fixture/app" },
        undefined,
        async (options) => {
          seen.push(options.debugEvents);
          return Object.freeze({
            command: "dev",
            projectRoot: options.start,
            nextArguments: Object.freeze([]),
            exitCode: 0,
          });
        },
      );
    }
  } finally {
    if (previous === undefined) {
      delete process.env[DEV_DEBUG_ENVIRONMENT_VARIABLE];
    } else {
      process.env[DEV_DEBUG_ENVIRONMENT_VARIABLE] = previous;
    }
  }
  assert.deepEqual(seen, [true, false]);

  for (const debugEvents of [true, false]) {
    const session = new ControlledSession(async (active) => {
      active.accept();
    });
    const state = fakeRuntime(session);
    const running = runDevCommand({
      start: "/fixture/app",
      emit: (event) => state.events.push(event),
      runtime: state.runtime,
      debugEvents,
    });
    await eventually(() => state.nextProcesses.length === 1);
    session.fail({ recoverable: true, message: "fixture Haxe type error" });
    state.nextProcesses[0]?.finish(0);
    await running;
    const debugLines = state.events
      .filter((event) => event.line.startsWith("debug "))
      .map((event) => {
        assert.equal(event.source, "nextjshx");
        return event.line;
      });
    if (!debugEvents) {
      assert.deepEqual(debugLines, []);
      continue;
    }
    // The time is when Genes recorded the event, so a reader can measure
    // each step, for example from an input change to its build.
    assert.match(
      debugLines[0] ?? "",
      /^debug \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z #1 generation-accepted generation=1 revision=1$/,
    );
    assert.match(
      debugLines[1] ?? "",
      / #2 failed phase=compile revision=1 code=GENES-SESSION-COMPILE-001$/,
    );
    // The usual line still follows each event.
    assert(
      state.events.some(
        (event) => event.line === "generation 1 ready (1 changed file)",
      ),
    );
  }
});

test("a debug line names the facts of each Genes event kind", () => {
  const record = (
    sequence: number,
    event: DevelopmentEvent<DevelopmentAdmissionDiagnostic>["event"],
  ): DevelopmentEvent<DevelopmentAdmissionDiagnostic> =>
    Object.freeze({
      protocol: "genes.tooling.development-session-event",
      version: 1,
      sequence,
      at: Date.UTC(2026, 11, 9, 8, 40, 36, 701),
      event,
    });
  const time = "2026-12-09T08:40:36.701Z";
  assert.equal(
    debugEventLine(
      record(7, {
        kind: "inputs-changed",
        revision: 2,
        paths: ["haxe/app/HaxePage.hx"],
      }),
    ),
    `debug ${time} #7 inputs-changed revision=2 paths=haxe/app/HaxePage.hx`,
  );
  assert.equal(
    debugEventLine(record(8, { kind: "build-started", revision: 2 })),
    `debug ${time} #8 build-started revision=2`,
  );
  assert.equal(
    debugEventLine(
      record(9, {
        kind: "state",
        state: { kind: "building", revision: 2, retained: null },
      }),
    ),
    `debug ${time} #9 state state=building revision=2`,
  );
  assert.equal(
    debugEventLine(
      record(10, {
        kind: "candidate-generated",
        revision: 2,
        manifestDigest: "digest",
      }),
    ),
    `debug ${time} #10 candidate-generated revision=2`,
  );
  assert.equal(
    debugEventLine(
      record(11, {
        kind: "candidate-superseded",
        revision: 2,
        newestRevision: 3,
      }),
    ),
    `debug ${time} #11 candidate-superseded revision=2 newest=3`,
  );
  assert.equal(
    debugEventLine(
      record(12, {
        kind: "compiler-lifecycle",
        event: { kind: "unexpected-exit", pid: 42 },
      }),
    ),
    `debug ${time} #12 compiler-lifecycle compiler=unexpected-exit`,
  );
  assert.equal(
    debugEventLine(record(13, { kind: "closed" })),
    `debug ${time} #13 closed`,
  );
});

test("a failed edit keeps one Next process alive and a later edit recovers", async () => {
  const session = new ControlledSession(async (active) => {
    active.accept();
  });
  const state = fakeRuntime(session);
  const running = runDevCommand({
    start: "/fixture/app",
    emit: (event) => state.events.push(event),
    runtime: state.runtime,
  });
  await eventually(() => state.nextProcesses.length === 1);
  session.fail({ recoverable: true, message: "fixture Haxe type error" });
  assert.equal(state.nextProcesses[0]?.stopCount(), 0);
  assert(
    state.events.some((event) =>
      event.line.includes("last working generation"),
    ),
  );

  session.accept();
  assert.equal(state.nextProcesses.length, 1, "Haxe edits do not restart Next");
  state.nextProcesses[0]?.finish(0);
  const result = await running;
  assert.equal(result.exitCode, 0);
  assert.equal(session.closeCount, 1);
  // The project lease ends only after the Genes session stops publishing.
  assert.deepEqual(state.leaseReleases, [1]);
});

test("a build that finds a Haxe file empty during a save prints a short note, and the next build is accepted", async () => {
  // nxhx-s8y.1.73: many editors, and fs.writeFile, empty a file before they
  // write its new bytes. dev's check at the start of a build, and its check
  // of a candidate, then stop with this note (the commands test that writes
  // an empty file checks that). Genes reports the first by the message of
  // the error and the second as a refused candidate.
  const note =
    "A Haxe source file is empty, for example while an editor saves it: haxe/app/Page.hx";
  const skipped = (whenNextRuns: boolean): string =>
    "nextjshx stdout haxe/app/Page.hx is empty, for example while an editor " +
    "saves it, so dev skipped this build. dev builds again when the file " +
    (whenNextRuns
      ? "changes; Next keeps using the last working generation."
      : "changes, then starts Next.") +
    // For a file that stays empty, for example a new empty file.
    " If the file stays empty, write its module or delete the file.";
  const lines = (events: readonly DevOutputEvent[]): readonly string[] =>
    events.map((event) => `${event.source} ${event.channel} ${event.line}`);

  const session = new ControlledSession(async (active) => {
    active.accept();
  });
  const state = fakeRuntime(session);
  const running = runDevCommand({
    start: "/fixture/app",
    emit: (event) => state.events.push(event),
    runtime: state.runtime,
  });
  await eventually(() => state.nextProcesses.length === 1);
  const before = state.events.length;
  session.fail({ recoverable: true, message: `NXHX-CLI-DEV-0010: ${note}` });
  session.fail({
    recoverable: true,
    message: "The host validator rejected the private candidate",
    rejected: Object.freeze({
      code: "NXHX-CLI-DEV-0010",
      message: note,
      details: Object.freeze(["Subject: haxe/app/Page.hx"]),
    }),
  });
  // The write that finishes the save.
  session.accept();
  assert.deepEqual(lines(state.events.slice(before)), [
    skipped(true),
    skipped(true),
    "nextjshx stdout generation 2 ready (1 changed file)",
  ]);
  assert.equal(state.nextProcesses.length, 1, "a skipped build keeps Next");
  state.nextProcesses[0]?.finish(0);
  assert.equal((await running).exitCode, 0);

  // Before the first generation, Next starts after the save.
  const first = new ControlledSession(async (active) => {
    active.fail({ recoverable: true, message: `NXHX-CLI-DEV-0010: ${note}` });
  });
  const startup = fakeRuntime(first);
  const starting = runDevCommand({
    start: "/fixture/app",
    emit: (event) => startup.events.push(event),
    runtime: startup.runtime,
  });
  await eventually(() => lines(startup.events).includes(skipped(false)));
  assert.equal(startup.nextProcesses.length, 0);
  first.accept();
  await eventually(() => startup.nextProcesses.length === 1);
  startup.nextProcesses[0]?.finish(0);
  assert.equal((await starting).exitCode, 0);
  for (const line of [...lines(state.events), ...lines(startup.events)]) {
    assert.equal(line.includes("NXHX-CLI-SETUP-0016"), false, line);
    assert.equal(line.includes("Haxe build failed"), false, line);
  }
});

test("a recoverable first failure waits for a source fix before starting Next", async () => {
  const session = new ControlledSession(async (active) => {
    active.fail({ recoverable: true, message: "fixture first Haxe error" });
  });
  const state = fakeRuntime(session);
  const running = runDevCommand({
    start: "/fixture/app",
    emit: (event) => state.events.push(event),
    runtime: state.runtime,
  });
  await eventually(() =>
    state.events.some((event) => event.line.includes("before it starts Next")),
  );
  assert.equal(state.nextProcesses.length, 0);

  session.accept();
  await eventually(() => state.nextProcesses.length === 1);
  state.nextProcesses[0]?.finish(0);
  assert.equal((await running).exitCode, 0);
});

test("a verified earlier generation lets Next start before the first new build succeeds", async () => {
  const session = new ControlledSession(async (active) => {
    active.accept("external");
    active.fail({ recoverable: true, message: "fixture new Haxe error" });
  });
  const state = fakeRuntime(session);
  const running = runDevCommand({
    start: "/fixture/app",
    emit: (event) => state.events.push(event),
    runtime: state.runtime,
  });
  await eventually(() => state.nextProcesses.length === 1);
  assert(
    state.events.some((event) =>
      event.line.includes("verified existing generation"),
    ),
  );
  state.nextProcesses[0]?.finish(0);
  assert.equal((await running).exitCode, 0);
});

test("dev says that it published the plan first when the manifest recorded no Haxe output", async () => {
  const session = new ControlledSession(async (active) => {
    active.accept("external");
  });
  const state = fakeRuntime(
    session,
    Object.freeze({
      transactionId: "11111111-1111-4111-8111-111111111111",
      action: "published",
      created: Object.freeze(["app/page.tsx", "app/todos/page.tsx"]),
      updated: Object.freeze([]),
      unchanged: Object.freeze([]),
      removed: Object.freeze([]),
      adopted: Object.freeze([]),
    }),
  );
  const running = runDevCommand({
    start: "/fixture/app",
    emit: (event) => state.events.push(event),
    runtime: state.runtime,
  });
  await eventually(() => state.nextProcesses.length === 1);
  const lines = state.events.map((event) => event.line);
  const published = lines.findIndex((line) =>
    line.startsWith("published the current plan first"),
  );
  assert.notEqual(published, -1, lines.join("\n"));
  assert.match(
    lines[published] ?? "",
    /after nextjshx clean\): 2 created, 0 updated, 0 removed$/,
  );
  // dev says so before Genes reports the tree that it took over.
  assert(
    published <
      lines.findIndex((line) => line.includes("verified existing generation")),
  );
  state.nextProcesses[0]?.finish(0);
  assert.equal((await running).exitCode, 0);

  // A start that published nothing says nothing about it.
  const quiet = fakeRuntime(
    new ControlledSession(async (active) => {
      active.accept("external");
    }),
  );
  const quietRun = runDevCommand({
    start: "/fixture/app",
    emit: (event) => quiet.events.push(event),
    runtime: quiet.runtime,
  });
  await eventually(() => quiet.nextProcesses.length === 1);
  assert.equal(
    quiet.events.some((event) => event.line.startsWith("published")),
    false,
  );
  quiet.nextProcesses[0]?.finish(0);
  assert.equal((await quietRun).exitCode, 0);
});

test("a fatal first failure stops safely with a clear CLI diagnostic", async () => {
  const session = new ControlledSession(async (active) => {
    active.fail({
      recoverable: false,
      message: "fixture unsafe ownership state",
    });
  });
  const state = fakeRuntime(session);
  await assert.rejects(
    runDevCommand({
      start: "/fixture/app",
      emit: (event) => state.events.push(event),
      runtime: state.runtime,
    }),
    (error: unknown) =>
      error instanceof CliDiagnosticError &&
      error.diagnostic.code === "NXHX-CLI-DEV-0010" &&
      error.diagnostic.resolution ===
        "Fix the reported source or setup error, then run dev again.",
  );
  assert.equal(state.nextProcesses.length, 0);
  assert.equal(session.closeCount, 1);
  // The project lease ends only after the Genes session stops publishing.
  assert.deepEqual(state.leaseReleases, [1]);
});

/** Run dev against a Genes session that fails in its startup recovery. */
async function genesRecoveryDiagnostic(
  message: string,
  handedOverExactTree: boolean,
): Promise<CliDiagnosticError> {
  const session = new ControlledSession(async (active) => {
    active.failStartup("recovery", "SESSION_RECOVERY_FAILED", message);
  });
  const state = fakeRuntime(session, null, { handedOverExactTree });
  const error = await runDevCommand({
    start: "/fixture/app",
    emit: (event) => state.events.push(event),
    runtime: state.runtime,
  }).then(
    () => assert.fail("dev started after a Genes recovery failure"),
    (rejection: unknown) => rejection,
  );
  assert(error instanceof CliDiagnosticError, String(error));
  assert.equal(error.diagnostic.code, "NXHX-CLI-DEV-0010");
  assert.equal(error.diagnostic.actual, `SESSION_RECOVERY_FAILED: ${message}`);
  assert.equal(state.nextProcesses.length, 0);
  assert.deepEqual(state.leaseReleases, [1]);
  return error;
}

test("Genes records that do not fit the tree name the command that lets dev start", async () => {
  // Genes reports these when another command published the tree after the
  // last dev session (nxhx-s8y.1.64), with this exact phase and code. The
  // messages are those of the pinned genes-ts tooling.
  const staleRecordMessages = [
    "the accepted existing Genes output changed",
    "existing generation import differs at src/app/page.tsx",
    "existing generation import names a different supplemental file set",
    "accepted supplemental file changed: src/app/page.tsx",
  ];
  for (const message of staleRecordMessages) {
    for (const handedOverExactTree of [true, false]) {
      const { diagnostic } = await genesRecoveryDiagnostic(
        message,
        handedOverExactTree,
      );
      assert.equal(
        diagnostic.message,
        "Development cannot start because the Genes session records do not match the generated tree.",
      );
      // nxhx-s8y.1.67: the subject names the folder of this project, not a
      // path relative to an unknown folder.
      assert.equal(diagnostic.subject, "/fixture/app/.genes");
      assert.match(
        diagnostic.resolution,
        handedOverExactTree
          ? /^A command other than dev, .* probably published this tree/
          : /^The generated files changed after the last dev session, and the ownership manifest does not list them exactly either/,
      );
      assert.match(
        diagnostic.resolution,
        /Stop every nextjshx dev for this project, delete the \.genes folder/,
      );
      // Without an exact record of the tree, generate must write one
      // first, or Genes finds a tree that nothing records.
      assert.equal(
        diagnostic.resolution.endsWith(
          handedOverExactTree
            ? "records of the dev session), then run nextjshx dev again."
            : "records of the dev session), run nextjshx generate, then run nextjshx dev again.",
        ),
        true,
        diagnostic.resolution,
      );
    }
  }
});

test("a tree without a Genes record or an exact manifest names generate, not .genes", async () => {
  // nxhx-s8y.1.67: for example generate, a hand edit in src-gen, then dev.
  // Before, dev blamed Genes records that did not exist.
  const { diagnostic } = await genesRecoveryDiagnostic(
    "existing Genes output has no session marker; provide an exact import claim",
    false,
  );
  assert.equal(
    diagnostic.message,
    "Development cannot start because no record lists the generated tree exactly.",
  );
  assert.equal(diagnostic.subject, "/fixture/app/.nextjshx/manifest.json");
  assert.match(
    diagnostic.resolution,
    /^The generated files differ from the list in the ownership manifest, .* Run nextjshx generate, .* then run nextjshx dev again\. If generate stops, follow its resolution first\.$/,
  );
  assert.equal(diagnostic.resolution.includes(".genes"), false);
});

test("generated files that changed while dev started name that change, not .genes", async () => {
  // nxhx-s8y.1.69: no Genes record exists, so dev handed Genes its exact
  // record of the tree, and the tree changed before Genes compared the two.
  // Only that order of events gives these messages, which is why the review
  // called them races. Before, they fell to the "other" cause, whose
  // resolution blames the Genes records in .genes. The dist test below
  // checks these messages against the pinned genes-ts tooling.
  const changedMessages = [
    "existing generation import has no live Genes output",
    "existing generation import names a different Genes file set",
    "existing Genes output changed: src-gen/index.tsx",
    "existing generation file changed: src/app/page.tsx",
  ];
  for (const message of changedMessages) {
    const { diagnostic } = await genesRecoveryDiagnostic(message, true);
    assert.equal(
      diagnostic.message,
      "Development cannot start because the generated files changed while it started.",
    );
    assert.equal(diagnostic.subject, "/fixture/app");
    assert.match(
      diagnostic.resolution,
      /^Another process changed the generated files after dev checked them and before the Genes session took them over, .* Stop it, run nextjshx generate, then run nextjshx dev again\.$/,
    );
    assert.equal(diagnostic.resolution.includes(".genes"), false);
  }
});

/**
 * The message of each `new Error(...)` in the installed genes-ts tooling,
 * which package-lock.json pins. A template message gets a sample path in
 * place of each value.
 */
function pinnedGenesErrorMessages(): readonly string[] {
  const sessionEntry = fileURLToPath(
    import.meta.resolve("@genes-ts/tooling/session"),
  );
  const dist = path.dirname(path.dirname(sessionEntry));
  const files = readdirSync(dist, { encoding: "utf8", recursive: true })
    .filter((relative) => relative.endsWith(".js"))
    .map((relative) => path.join(dist, relative));
  const messages: string[] = [];
  for (const file of files) {
    const visit = (node: ts.Node): void => {
      const argument = ts.isNewExpression(node)
        ? node.arguments?.[0]
        : undefined;
      if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "Error" &&
        argument !== undefined
      ) {
        if (
          ts.isStringLiteral(argument) ||
          ts.isNoSubstitutionTemplateLiteral(argument)
        ) {
          messages.push(argument.text);
        } else if (ts.isTemplateExpression(argument)) {
          messages.push(
            argument.head.text +
              argument.templateSpans
                .map((span) => `src/app/page.tsx${span.literal.text}`)
                .join(""),
          );
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(
      ts.createSourceFile(
        file,
        readFileSync(file, "utf8"),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.JS,
      ),
    );
  }
  return messages;
}

test("each Genes message that dev tells recovery causes apart by is one that the pinned genes-ts tooling raises", () => {
  // nxhx-s8y.1.69: Genes reports every recovery cause with the same phase
  // and code, so dev reads its message. The tests above copy those messages,
  // so a genes-ts pin that rewords one would still pass them, while dev
  // would show the wrong cause. This test reads the messages from the
  // pinned tooling itself.
  const messages = pinnedGenesErrorMessages();
  // A floor that proves that the scan read the tooling.
  assert(messages.length > 100, `only ${messages.length} Genes messages found`);
  for (const [cause, patterns] of Object.entries(GENES_RECOVERY_MESSAGES)) {
    for (const pattern of patterns) {
      assert(
        messages.some((message) => pattern.test(message)),
        `dev reads ${String(pattern)} as the ${cause} cause, but the pinned genes-ts tooling raises no such message`,
      );
    }
  }
  // Each Genes message gives at most one cause.
  for (const message of messages) {
    const causes = Object.entries(GENES_RECOVERY_MESSAGES)
      .filter(([, patterns]) =>
        patterns.some((pattern) => pattern.test(message)),
      )
      .map(([cause]) => cause);
    assert(causes.length <= 1, `${message}: ${causes.join(", ")}`);
  }
});

test("another Genes recovery failure says that Genes could not recover", async () => {
  for (const handedOverExactTree of [true, false]) {
    const { diagnostic } = await genesRecoveryDiagnostic(
      "accepted-generation marker is not valid JSON",
      handedOverExactTree,
    );
    assert.equal(
      diagnostic.message,
      "Development cannot start because the Genes session could not recover its own state.",
    );
    assert.equal(diagnostic.subject, "/fixture/app/.genes");
    assert.match(
      diagnostic.resolution,
      /^Fix the problem that the Genes failure names, .* stop every nextjshx dev for this project, delete the \.genes folder/,
    );
    assert.equal(
      diagnostic.resolution.includes("run nextjshx generate"),
      !handedOverExactTree,
    );
  }
});

test("a startup failure outside Genes recovery keeps the general resolution", async () => {
  const inventory = new ControlledSession(async (active) => {
    active.failStartup("inventory", "HXML_INVENTORY_FAILED", "bad HXML");
  });
  const state = fakeRuntime(inventory, null, { handedOverExactTree: true });
  await assert.rejects(
    runDevCommand({
      start: "/fixture/app",
      emit: (event) => state.events.push(event),
      runtime: state.runtime,
    }),
    (error: unknown) =>
      error instanceof CliDiagnosticError &&
      error.diagnostic.subject === "/fixture/app" &&
      !error.diagnostic.resolution.includes(".genes"),
  );
});

test("dev says that it rolled back or finished an interrupted publication", async () => {
  const transactionId = "22222222-2222-4222-8222-222222222222";
  for (const [action, expected] of [
    [
      "rolled-back",
      `rolled back the interrupted publication ${transactionId} before it started: the generated files are again the ones from before it`,
    ],
    [
      "committed",
      `finished the interrupted publication ${transactionId} before it started: every file of it was already written`,
    ],
    ["none", null],
  ] as const) {
    const state = fakeRuntime(
      new ControlledSession(async (active) => {
        active.accept("external");
      }),
      null,
      {
        recovery: Object.freeze({
          transactionId: action === "none" ? null : transactionId,
          action,
        }),
      },
    );
    const running = runDevCommand({
      start: "/fixture/app",
      emit: (event) => state.events.push(event),
      runtime: state.runtime,
    });
    await eventually(() => state.nextProcesses.length === 1);
    const lines = state.events.map((event) => event.line);
    if (expected === null) {
      assert.equal(
        lines.some((line) => line.includes("interrupted publication")),
        false,
      );
    } else {
      // dev says so before Genes reports the tree that it took over.
      const reported = lines.indexOf(expected);
      assert.notEqual(reported, -1, lines.join("\n"));
      assert(
        reported <
          lines.findIndex((line) =>
            line.includes("verified existing generation"),
          ),
      );
    }
    state.nextProcesses[0]?.finish(0);
    assert.equal((await running).exitCode, 0);
  }
});

test("Ctrl-C during the synchronous first publication exits 130, not with the Haxe failure", async () => {
  // dev's first publication runs Haxe synchronously (nxhx-s8y.1.65). Ctrl-C
  // reaches Haxe and dev at once: Haxe fails with Sys.Break, and Node runs the
  // signal handler of dev only after the build returns.
  const events: DevOutputEvent[] = [];
  let handler: ((signal: DevShutdownSignal) => void) | null = null;
  let handled = 0;
  const onSignal = (): void => {
    handled += 1;
    handler?.("SIGINT");
  };
  // Keep the test process alive however dev treats the signal.
  const keepAlive = (): void => undefined;
  process.on("SIGINT", keepAlive);
  let started = false;
  try {
    const runtime: DevRuntime = Object.freeze({
      async createSession(): Promise<never> {
        const build = spawnSync(process.execPath, [
          "-e",
          "process.kill(process.ppid, 'SIGINT'); process.exit(2)",
        ]);
        assert.equal(build.status, 2);
        assert.equal(handled, 0, "the signal handler ran during the build");
        throw new CliDiagnosticError({
          code: "NXHX-CLI-HAXE-0003",
          message: "Haxe failed.",
          subject: "Haxe",
          expected: "exit 0",
          actual: "Uncaught exception - Stdlib.Sys.Break",
          resolution: "Fix the Haxe error.",
        });
      },
      startNext(): ManagedDevProcess {
        started = true;
        return controlledProcess(3_000).handle;
      },
      signals: Object.freeze({
        subscribe(next: (signal: DevShutdownSignal) => void): () => void {
          handler = next;
          process.on("SIGINT", onSignal);
          return () => {
            handler = null;
            process.off("SIGINT", onSignal);
          };
        },
      }),
    });
    const result = await runDevCommand({
      start: "/fixture/app",
      emit: (event) => events.push(event),
      runtime,
    });
    assert.equal(result.exitCode, 130);
    assert.equal(handled, 1);
    assert.equal(started, false);
    assert.deepEqual(
      events.map((event) => event.line),
      [
        "received SIGINT; stopping development processes",
        "development processes stopped",
      ],
    );
  } finally {
    process.off("SIGINT", keepAlive);
  }
});

test("a signal while dev creates its session stops before Genes starts", async () => {
  let startEntered = false;
  const session = new ControlledSession(async () => {
    startEntered = true;
  });
  const state = fakeRuntime(session);
  const runtime: DevRuntime = Object.freeze({
    ...state.runtime,
    async createSession(options: Parameters<DevRuntime["createSession"]>[0]) {
      const created = await state.runtime.createSession(options);
      // The first publication succeeded, but Ctrl-C came during it.
      state.emitSignal("SIGINT");
      return created;
    },
  });
  const result = await runDevCommand({
    start: "/fixture/app",
    emit: (event) => state.events.push(event),
    runtime,
  });
  assert.equal(result.exitCode, 130);
  assert.equal(startEntered, false);
  assert.equal(state.nextProcesses.length, 0);
  assert.equal(session.closeCount, 1);
  assert.deepEqual(state.leaseReleases, [1]);
});

test("a signal while waiting for the first generation closes only owned work", async () => {
  const state = fakeRuntime();
  const running = runDevCommand({
    start: "/fixture/app",
    emit: (event) => state.events.push(event),
    runtime: state.runtime,
  });
  await eventually(() => state.session.state.kind === "opening");
  state.emitSignal("SIGTERM");
  const result = await running;
  assert.equal(result.exitCode, 143);
  assert.equal(state.nextProcesses.length, 0);
  assert.equal(state.session.closeCount, 1);
  // The project lease ends only after the Genes session stops publishing.
  assert.deepEqual(state.leaseReleases, [1]);
});

test("a signal cancels session startup before the first generation wait", async () => {
  let startEntered = false;
  const session = new ControlledSession(async () => {
    startEntered = true;
    await new Promise<void>(() => undefined);
  });
  const state = fakeRuntime(session);
  const running = runDevCommand({
    start: "/fixture/app",
    emit: (event) => state.events.push(event),
    runtime: state.runtime,
  });
  await eventually(() => startEntered);
  state.emitSignal("SIGTERM");

  const result = await running;
  assert.equal(result.exitCode, 143);
  assert.equal(state.nextProcesses.length, 0);
  assert.equal(session.closeCount, 1);
  // The project lease ends only after the Genes session stops publishing.
  assert.deepEqual(state.leaseReleases, [1]);
});

test("a signal after startup stops Next and the Genes session once", async () => {
  const session = new ControlledSession(async (active) => {
    active.accept();
  });
  const state = fakeRuntime(session);
  const running = runDevCommand({
    start: "/fixture/app",
    emit: (event) => state.events.push(event),
    runtime: state.runtime,
  });
  await eventually(() => state.nextProcesses.length === 1);
  state.emitSignal("SIGINT");
  const result = await running;
  assert.equal(result.exitCode, 130);
  assert.equal(state.nextProcesses[0]?.stopCount(), 1);
  assert.equal(session.closeCount, 1);
  // The project lease ends only after the Genes session stops publishing.
  assert.deepEqual(state.leaseReleases, [1]);
});

test("Ctrl-C that Node reports after Next's exit still exits 130", async () => {
  // nxhx-s8y.1.136: Ctrl-C reaches Next and dev at once, and Next exits 0.
  // When both wait while dev is busy, Node on macOS reports Next's exit first
  // and runs dev's signal handler in a later poll phase.
  const session = new ControlledSession(async (active) => {
    active.accept();
  });
  const state = fakeRuntime(session);
  const running = runDevCommand({
    start: "/fixture/app",
    emit: (event) => state.events.push(event),
    runtime: state.runtime,
  });
  await eventually(() => state.nextProcesses.length === 1);
  state.nextProcesses[0]?.finish(0);
  setImmediate(() => state.emitSignal("SIGINT"));
  const result = await running;
  assert.equal(result.exitCode, 130);
  const lines = state.events.map((event) => event.line);
  assert(
    lines.includes("received SIGINT; stopping development processes"),
    lines.join("\n"),
  );
  assert.equal(
    lines.some((line) => line.startsWith("Next dev exited")),
    false,
  );
  assert.equal(session.closeCount, 1);
  assert.deepEqual(state.leaseReleases, [1]);
});

/**
 * A stand-in for `nextjshx dev` in its own process: runDevCommand with the
 * process's real signal handlers, a real project lease in `root`, a fake
 * Next, and a fake Genes session whose close takes `closeMs`, as a session
 * that finishes its build before it stops. It prints dev's lines.
 */
function startSignalledDev(root: string, closeMs: number): ChildProcess {
  const source = `
    const [devUrl, leaseUrl, root, closeMs] = process.argv.slice(1);
    const { processSignalSource, runDevCommand } = await import(devUrl);
    const { acquireDevelopmentSessionLease } = await import(leaseUrl);
    let accept;
    const firstAccepted = new Promise((resolve) => { accept = resolve; });
    const session = {
      subscribe: () => () => undefined,
      start: async () => accept({}),
      firstAccepted,
      close: () => new Promise((resolve) => setTimeout(resolve, Number(closeMs))),
    };
    let finish;
    const exit = new Promise((resolve) => { finish = resolve; });
    // A real Next process keeps dev's event loop alive.
    const alive = setInterval(() => undefined, 1_000);
    const result = await runDevCommand({
      start: root,
      emit: (event) => process.stdout.write(event.line + "\\n"),
      runtime: {
        createSession: async () => ({
          project: { projectRoot: root },
          session,
          lease: acquireDevelopmentSessionLease(root),
        }),
        startNext: () => ({
          pid: process.pid,
          exit,
          stop: async () => finish({ code: 143, signal: "SIGTERM" }),
          forceStop: () => undefined,
        }),
        signals: processSignalSource(),
      },
    });
    clearInterval(alive);
    process.exitCode = result.exitCode;
  `;
  return spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      source,
      new URL("../src/dev.js", import.meta.url).href,
      new URL("../src/dev-session-lease.js", import.meta.url).href,
      root,
      String(closeMs),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
}

/** Resolves when `child` has printed a line that contains `text`. */
function printed(child: ChildProcess, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(
      () => reject(new Error(`dev did not print "${text}": ${output}`)),
      10_000,
    );
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      output += chunk;
      if (output.includes(text)) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

test(
  "a copy of the stop signal that npm or a helper passes on does not end dev before it releases its lease",
  { skip: process.platform === "win32", timeout: 60_000 },
  async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "nextjshx-dev-signal-"));
    const lease = path.join(root, ".nextjshx", "dev-session.json");
    const children: ChildProcess[] = [];
    try {
      // A SIGTERM to the process group of `npm run dev`, or of the styled
      // examples' helper, reaches dev, and the helper then passes one more
      // SIGTERM on to dev. Before, the second one ended dev at once: its
      // handler had run once, so the lease stayed behind.
      const dev = startSignalledDev(root, 500);
      children.push(dev);
      await printed(dev, "Next dev started");
      assert(existsSync(lease));
      const stopping = printed(dev, "received SIGTERM");
      dev.kill("SIGTERM");
      await stopping;
      const exit = once(dev, "exit");
      dev.kill("SIGTERM");
      const [code, signal] = await exit;
      assert.equal(signal, null, "the second SIGTERM ended dev");
      assert.equal(code, 143);
      assert.equal(existsSync(lease), false, "dev left its project lease");

      // A signal well after the first one still ends a cleanup that hangs,
      // as a second Ctrl-C does. The lease then stays, and it names a
      // process that no longer runs, so the next command treats it as stale.
      const hung = startSignalledDev(root, 60_000);
      children.push(hung);
      await printed(hung, "Next dev started");
      const hanging = printed(hung, "received SIGTERM");
      hung.kill("SIGTERM");
      await hanging;
      await new Promise((resolve) => setTimeout(resolve, 3_500));
      const ended = once(hung, "exit");
      hung.kill("SIGTERM");
      const [, endedBy] = await ended;
      assert.equal(endedBy, "SIGTERM");
      assert(existsSync(lease));
    } finally {
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      }
      rmSync(root, { recursive: true, force: true });
    }
  },
);
