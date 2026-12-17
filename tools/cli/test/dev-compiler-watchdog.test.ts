import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { HaxeWaitServerEvent } from "@genes-ts/tooling/haxe-server";

import {
  COMPILER_LEASE_PATH,
  leasedCompiler,
  watchSessionCompiler,
} from "../src/dev-compiler-watchdog.js";
import { SESSION_STATE_DIRECTORY } from "../src/development-session.js";
import type { ProcessEntry, ProcessTable } from "../src/process-identity.js";

// nxhx-s8y.1.133: a SIGKILL to `nextjshx dev` alone left the shared Haxe
// compiler of its Genes session running, with init as its parent.

const ENDPOINT = Object.freeze({
  host: "127.0.0.1" as const,
  port: 41_234,
  argument: "127.0.0.1:41234",
});
const SERVER = 4_321;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ESRCH"
    );
  }
}

async function eventually(
  condition: () => boolean,
  timeoutMs: number,
  message: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) {
      assert.fail(message);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
}

/** A lease as the pinned genes-ts tooling writes it, with `changes`. */
function leaseRecord(changes: Readonly<Record<string, unknown>> = {}): string {
  return `${JSON.stringify({
    compatibilityDigest: "digest",
    host: "127.0.0.1",
    ownerPid: process.pid,
    port: ENDPOINT.port,
    projectIdentity: "nextjshx:.",
    schema: "genes.tooling.haxe-wait-server-lease.v1",
    serverPid: SERVER,
    ...changes,
  })}\n`;
}

/** A project folder with `lease` as the compiler lease, or without one. */
function projectWithLease(lease: string | null): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nextjshx-compiler-lease-"));
  const file = path.join(root, ...COMPILER_LEASE_PATH.split("/"));
  mkdirSync(path.dirname(file), { recursive: true });
  if (lease !== null) {
    writeFileSync(file, lease);
  }
  return root;
}

/** A process table in which `pid` has the parent `ppid`. */
function tableWith(pid: number, ppid: number): ProcessTable {
  const entry: ProcessEntry = Object.freeze({
    pid,
    ppid,
    pgid: 1,
    started: "ps:Thu Dec 17 10:00:00 2026",
    inOwnGroup: true,
  });
  return new Map([[pid, entry]]);
}

// macOS refuses to start the setuid /bin/ps in any sandbox-exec profile, as
// in the sandbox of a coding agent (dev-process.test.ts).
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const MACOS_SANDBOX = process.platform === "darwin" && existsSync(SANDBOX_EXEC);
const PERMISSIVE_SANDBOX = "(version 1)(allow default)";

const STARTED: HaxeWaitServerEvent = Object.freeze({
  kind: "started",
  endpoint: ENDPOINT,
});

test("the compiler lease path is the one that the pinned genes-ts session writes", () => {
  assert.equal(COMPILER_LEASE_PATH, `${SESSION_STATE_DIRECTORY}/haxe-server.json`);
  // The session derives the lease path from the host's state directory;
  // the layout is internal to genes-ts, so its source is the oracle.
  const sessionEntry = fileURLToPath(
    import.meta.resolve("@genes-ts/tooling/session"),
  );
  const layout = readFileSync(
    path.join(path.dirname(sessionEntry), "layout.js"),
    "utf8",
  );
  assert.match(layout, /serverLeaseRelative: `\$\{stateRelative\}\/haxe-server\.json`/);
});

test("dev reads the compiler only from a genes-ts lease of this process for the started endpoint", () => {
  const cases: readonly (readonly [string, string | null, number | null])[] = [
    ["the lease of this dev", leaseRecord(), SERVER],
    ["the lease of another owner", leaseRecord({ ownerPid: process.pid + 1 }), null],
    ["the lease of another port", leaseRecord({ port: ENDPOINT.port + 1 }), null],
    ["the lease of another host", leaseRecord({ host: "0.0.0.0" }), null],
    ["another schema", leaseRecord({ schema: "genes.tooling.haxe-wait-server-lease.v2" }), null],
    ["a fractional server pid", leaseRecord({ serverPid: 4.5 }), null],
    ["a server pid as text", leaseRecord({ serverPid: "4321" }), null],
    ["init as the server", leaseRecord({ serverPid: 1 }), null],
    ["an array", "[]\n", null],
    ["no JSON", "haxe\n", null],
    ["an empty file", "", null],
    ["no lease", null, null],
  ];
  for (const [label, lease, expected] of cases) {
    const root = projectWithLease(lease);
    try {
      assert.equal(
        leasedCompiler(path.join(root, COMPILER_LEASE_PATH), ENDPOINT),
        expected,
        label,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("dev watches a leased compiler only while it is a child of dev, and ends the watch with it", async () => {
  const root = projectWithLease(leaseRecord());
  try {
    const watched: number[] = [];
    let ended = 0;
    const start = (pid: number): (() => void) => {
      watched.push(pid);
      return () => {
        ended += 1;
      };
    };

    // The compiler is a child of dev: it is watched until it exits.
    const child = watchSessionCompiler(root, start, async () =>
      tableWith(SERVER, process.pid),
    );
    await child.observe(STARTED);
    assert.deepEqual(watched, [SERVER]);
    await child.observe({ kind: "unexpected-exit", pid: SERVER });
    assert.equal(ended, 1);

    // A restart replaces the watch, and the end of the session ends it.
    await child.observe(STARTED);
    await child.observe(STARTED);
    assert.deepEqual(watched, [SERVER, SERVER, SERVER]);
    assert.equal(ended, 2);
    child.stop();
    assert.equal(ended, 3);
    await child.observe(STARTED);
    assert.equal(watched.length, 3, "a stopped watch started another watchdog");

    // Negative controls: the pid is not a child of dev, for example a later
    // process that reused it, or the process table cannot be read.
    for (const table of [
      async () => tableWith(SERVER, process.pid + 1),
      async () => new Map() as ProcessTable,
      async () => null,
      async () => {
        throw new Error("ps failed");
      },
    ]) {
      const other = watchSessionCompiler(root, start, table);
      await other.observe(STARTED);
      other.stop();
    }
    assert.equal(watched.length, 3, "dev watched a process that is not its child");

    // An event that comes during the look at the process table wins.
    let release = (): void => undefined;
    const slow = watchSessionCompiler(
      root,
      start,
      () =>
        new Promise<ProcessTable>((resolve) => {
          release = () => resolve(tableWith(SERVER, process.pid));
        }),
    );
    const looking = slow.observe(STARTED);
    await slow.observe({ kind: "fallback", reason: "server-unresponsive" });
    release();
    await looking;
    slow.stop();
    assert.equal(watched.length, 3, "dev watched a compiler after its end");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * A stand-in for `nextjshx dev`: the pinned genes-ts OwnedHaxeWaitServer,
 * which the Genes session uses, starts a stand-in Haxe server, and dev's
 * compiler watchdog follows its events. It prints the server's pid when the
 * watchdog runs. Without `watch`, it starts no watchdog: the control.
 */
function startDevStandIn(
  root: string,
  watch: boolean,
  sandbox: boolean,
): ChildProcess {
  const fakeHaxe = [
    "const [host, port] = process.argv[1].split(':');",
    "require('node:net').createServer().listen(Number(port), host);",
  ].join(" ");
  const source = `
    const [watchUrl, processUrl, root, fakeHaxe, mode] = process.argv.slice(1);
    const { spawn } = await import("node:child_process");
    const { readFileSync } = await import("node:fs");
    const { createConnection } = await import("node:net");
    const { OwnedHaxeWaitServer } = await import("@genes-ts/tooling/haxe-server");
    const { watchSessionCompiler, COMPILER_LEASE_PATH } = await import(watchUrl);
    const { watchProcessTree } = await import(processUrl);
    const watch = watchSessionCompiler(root, (pid) =>
      mode === "watch"
        ? watchProcessTree(pid, "haxe", (event) => process.stderr.write(event.line + "\\n"))
        : () => undefined,
    );
    let observed = Promise.resolve();
    const server = new OwnedHaxeWaitServer({
      projectRoot: root,
      leasePath: COMPILER_LEASE_PATH,
      projectIdentity: "nextjshx:.",
      ownerPid: process.pid,
      isProcessAlive: () => false,
      start: (endpoint) => {
        const child = spawn(process.execPath, ["-e", fakeHaxe, endpoint.argument], { stdio: "ignore" });
        return new Promise((resolve, reject) => {
          child.once("error", reject);
          child.once("spawn", () => resolve({
            pid: child.pid,
            exit: new Promise((done) => child.once("exit", (code, signal) => done({ code, signal }))),
            signal: (name) => child.kill(name),
          }));
        });
      },
      probe: (endpoint) => new Promise((resolve) => {
        const connection = createConnection(endpoint.port, endpoint.host);
        connection.once("connect", () => { connection.destroy(); resolve(true); });
        connection.once("error", () => resolve(false));
      }),
      compileConnected: async () => undefined,
      compileDirect: async () => undefined,
      onEvent: (event) => { observed = watch.observe(event); },
    });
    const ensured = await server.ensure("digest");
    if (ensured.mode !== "connected") throw new Error("the stand-in server did not start");
    await observed;
    const lease = JSON.parse(readFileSync(root + "/" + COMPILER_LEASE_PATH, "utf8"));
    process.stdout.write("server=" + lease.serverPid + "\\n");
    setInterval(() => undefined, 1_000);
  `;
  const args = [
    "--input-type=module",
    "-e",
    source,
    new URL("../src/dev-compiler-watchdog.js", import.meta.url).href,
    new URL("../src/dev-process.js", import.meta.url).href,
    root,
    fakeHaxe,
    watch ? "watch" : "control",
  ];
  return spawn(
    sandbox ? SANDBOX_EXEC : process.execPath,
    sandbox ? ["-p", PERMISSIVE_SANDBOX, process.execPath, ...args] : args,
    {
      // The CLI package resolves @genes-ts/tooling from the repository.
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
}

/** The stand-in's line `name=<number>`, or its exit before that line. */
function reported(child: ChildProcess, name: string): Promise<number> {
  return new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(
      () => reject(new Error(`dev stand-in did not report ${name}: ${output}`)),
      20_000,
    );
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      output += chunk;
      const match = new RegExp(`^${name}=(\\d+)$`, "m").exec(output);
      if (match?.[1] !== undefined) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.once("exit", () => {
      clearTimeout(timer);
      reject(new Error(`dev stand-in exited before it reported ${name}: ${output}`));
    });
  });
}

test(
  "a Haxe compiler that dev's Genes session started stops soon after dev alone is killed with SIGKILL",
  { skip: process.platform === "win32", timeout: 60_000 },
  async () => {
    // The control first: without the watchdog, the stand-in server keeps
    // running after dev dies, as the Haxe compiler did, so the check below
    // can fail. Then the watchdog, and on macOS also in a sandbox that
    // refuses ps, where dev reads its process group with pgrep.
    const runs = [
      { watch: false, sandbox: false },
      { watch: true, sandbox: false },
      ...(MACOS_SANDBOX ? [{ watch: true, sandbox: true }] : []),
    ];
    for (const { watch, sandbox } of runs) {
      const root = mkdtempSync(path.join(os.tmpdir(), "nextjshx-compiler-kill-"));
      mkdirSync(path.join(root, SESSION_STATE_DIRECTORY), { recursive: true });
      const dev = startDevStandIn(root, watch, sandbox);
      let server: number | undefined;
      try {
        server = await reported(dev, "server");
        assert.equal(isAlive(server), true);
        const exited = new Promise<void>((resolve) => dev.once("exit", () => resolve()));
        // A test harness, an out-of-memory kill, or `kill -9`: no handler runs.
        dev.kill("SIGKILL");
        await exited;
        const orphan = server;
        if (watch) {
          await eventually(
            () => !isAlive(orphan),
            8_000,
            `the Haxe compiler still ran after dev was killed with SIGKILL${sandbox ? " in a sandbox" : ""}`,
          );
        } else {
          await new Promise<void>((resolve) => setTimeout(resolve, 1_500));
          assert.equal(isAlive(orphan), true, "the control server ended without a watchdog");
        }
      } finally {
        if (dev.exitCode === null && dev.signalCode === null) {
          dev.kill("SIGKILL");
        }
        if (server !== undefined && isAlive(server)) {
          process.kill(server, "SIGKILL");
        }
        rmSync(root, { recursive: true, force: true });
      }
    }
  },
);
