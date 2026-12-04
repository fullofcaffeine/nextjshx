import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import {
  startManagedProcess,
  type DevOutputEvent,
} from "../src/index.js";

async function eventually(
  condition: () => boolean | Promise<boolean>,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() >= deadline) {
      assert.fail("process condition did not become true before the test deadline");
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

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

test(
  "managed cleanup ends the child and its descendants without touching an unrelated process",
  { skip: process.platform === "win32" },
  async () => {
    const events: DevOutputEvent[] = [];
    const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      detached: true,
      stdio: "ignore",
    });
    const unrelatedPid = unrelated.pid;
    if (unrelatedPid === undefined) {
      assert.fail("unrelated fixture process did not receive a pid");
    }
    const managed = startManagedProcess(
      {
        command: process.execPath,
        args: [
          "-e",
          [
            "const { spawn } = require('node:child_process');",
            "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
            "process.stdout.write(String(child.pid) + '\\n');",
            "setInterval(() => {}, 1000);",
          ].join(" "),
        ],
        cwd: process.cwd(),
        source: "next",
        cleanupMs: 500,
      },
      (event) => events.push(event),
    );
    try {
      await eventually(() => events.some((event) => /^\d+$/.test(event.line)));
      const pidLine = events.find((event) => /^\d+$/.test(event.line));
      assert.notEqual(pidLine, undefined);
      const descendantPid = Number(pidLine?.line);
      assert(Number.isInteger(descendantPid));
      assert.equal(isAlive(descendantPid), true);
      assert.equal(isAlive(unrelatedPid), true);

      await managed.stop();
      await eventually(() => !isAlive(managed.pid) && !isAlive(descendantPid));
      assert.equal(isAlive(unrelatedPid), true, "cleanup is scoped to the owned process tree");
      const result = await managed.exit;
      assert.equal(result.signal, "SIGTERM");
      assert.equal(result.code, 143);
    } finally {
      if (isAlive(unrelatedPid)) {
        process.kill(-unrelatedPid, "SIGKILL");
      }
      await new Promise<void>((resolve) => unrelated.once("exit", () => resolve()));
    }
  },
);

test("managed output preserves source and channel while joining partial lines", async () => {
  const events: DevOutputEvent[] = [];
  const managed = startManagedProcess(
    {
      command: process.execPath,
      args: [
        "-e",
        "process.stdout.write('ready'); process.stdout.write(' now\\n'); process.stderr.write('typed error');",
      ],
      cwd: process.cwd(),
      source: "haxe",
    },
    (event) => events.push(event),
  );
  const result = await managed.exit;
  assert.equal(result.code, 0);
  assert.deepEqual(events, [
    { source: "haxe", channel: "stdout", line: "ready now" },
    { source: "haxe", channel: "stderr", line: "typed error" },
  ]);
});

test("a failed spawn is rejected without leaking an uncaught child error", async () => {
  const missing = path.join(process.cwd(), `.nextjshx-missing-command-${process.pid}`);
  assert.throws(
    () => startManagedProcess(
      {
        command: missing,
        args: [],
        cwd: process.cwd(),
        source: "next",
      },
      () => undefined,
    ),
    /child process has no pid/,
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
});

// A stand-in for `next dev`. Like Next, it forks a server child, and that
// child holds the listening port.
const FAKE_SERVER = [
  "require('node:net').createServer().listen(0, '127.0.0.1', function () {",
  "process.stdout.write('port=' + this.address().port + '\\n');",
  "});",
].join(" ");
const FAKE_NEXT = [
  "const { spawn } = require('node:child_process');",
  `const server = spawn(process.execPath, ['-e', ${JSON.stringify(FAKE_SERVER)}], { stdio: ['ignore', 'inherit', 'inherit'] });`,
  "process.stdout.write('next=' + process.pid + '\\nserver=' + server.pid + '\\n');",
  "setInterval(() => {}, 1000);",
].join(" ");

/** A stand-in for `nextjshx dev`: it starts the fake Next as dev starts Next. */
function hostScript(): string {
  const index = new URL("../src/index.js", import.meta.url).href;
  return [
    `import { startManagedProcess } from ${JSON.stringify(index)};`,
    "const managed = startManagedProcess(",
    `  { command: process.execPath, args: ["-e", ${JSON.stringify(FAKE_NEXT)}], cwd: process.cwd(), source: "next" },`,
    "  (event) => process.stdout.write(event.line + '\\n'),",
    ");",
    "await managed.exit;",
  ].join("\n");
}

interface HostedNext {
  readonly hostPid: number;
  readonly hostExit: Promise<void>;
  readonly next: number;
  readonly server: number;
  readonly port: number;
}

function killQuietly(pid: number | undefined): void {
  if (pid === undefined) {
    return;
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // The process has already exited.
  }
}

/** Leave no process behind, also when an assertion failed. */
function stopHostedNext(
  hostPid: number,
  facts: ReadonlyMap<string, number>,
): void {
  killQuietly(-hostPid);
  killQuietly(facts.get("next"));
  killQuietly(facts.get("server"));
}

async function startHostedNext(): Promise<HostedNext> {
  // The host leads its own process group, as a shell job or a D8 runner
  // command does.
  const host = spawn(
    process.execPath,
    ["--input-type=module", "-e", hostScript()],
    { detached: true, stdio: ["ignore", "pipe", "inherit"] },
  );
  const hostPid = host.pid;
  if (hostPid === undefined) {
    assert.fail("the dev stand-in did not receive a pid");
  }
  let exited = false;
  const hostExit = new Promise<void>((resolve) =>
    host.once("exit", () => {
      exited = true;
      resolve();
    }),
  );
  const facts = new Map<string, number>();
  let pending = "";
  host.stdout?.setEncoding("utf8");
  host.stdout?.on("data", (chunk: string) => {
    pending += chunk;
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const [, name, value] = /^(next|server|port)=(\d+)$/.exec(line) ?? [];
      if (name !== undefined && value !== undefined) {
        facts.set(name, Number(value));
      }
    }
  });
  const fact = (name: string): number => {
    const value = facts.get(name);
    if (value === undefined) {
      assert.fail(`the fake Next did not report its ${name}`);
    }
    return value;
  };
  try {
    await eventually(() => {
      assert.equal(exited, false, "the dev stand-in exited before Next was ready");
      return facts.size === 3;
    }, 10_000);
    return Object.freeze({
      hostPid,
      hostExit,
      next: fact("next"),
      server: fact("server"),
      port: fact("port"),
    });
  } catch (error) {
    stopHostedNext(hostPid, facts);
    throw error;
  }
}

async function portIsFree(port: number): Promise<boolean> {
  const server = net.createServer();
  return await new Promise<boolean>((resolve) => {
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

async function assertNextIsGone(
  hosted: HostedNext,
  timeoutMs: number,
): Promise<void> {
  await eventually(
    () => !isAlive(hosted.next) && !isAlive(hosted.server),
    timeoutMs,
  );
  assert.equal(await portIsFree(hosted.port), true, "Next's port is still taken");
}

function hostedFacts(hosted: HostedNext): ReadonlyMap<string, number> {
  return new Map([
    ["next", hosted.next],
    ["server", hosted.server],
  ]);
}

test(
  "a process-group kill of the dev session also ends Next and its server",
  { skip: process.platform === "win32" },
  async () => {
    const hosted = await startHostedNext();
    try {
      assert.equal(await portIsFree(hosted.port), false, "the fake Next server is not listening");
      // The D8 runner ends a session like this, so no handler can run.
      process.kill(-hosted.hostPid, "SIGKILL");
      await hosted.hostExit;
      await assertNextIsGone(hosted, 3_000);
    } finally {
      stopHostedNext(hosted.hostPid, hostedFacts(hosted));
    }
  },
);

test(
  "Next and its server stop soon after the dev session alone is killed with SIGKILL",
  { skip: process.platform === "win32" },
  async () => {
    const hosted = await startHostedNext();
    try {
      process.kill(hosted.hostPid, "SIGKILL");
      await hosted.hostExit;
      await assertNextIsGone(hosted, 8_000);
    } finally {
      stopHostedNext(hosted.hostPid, hostedFacts(hosted));
    }
  },
);
