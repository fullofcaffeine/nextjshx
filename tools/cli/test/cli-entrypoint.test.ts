import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { cliCommand, runCli } from "../src/cli.js";

const TEST_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const TRACKED_LAUNCHER = path.resolve(TEST_DIRECTORY, "../../bin/nextjshx.js");

test(
  "the tracked npm bin remains executable after a TypeScript rebuild",
  { skip: process.platform === "win32" },
  () => {
    assert.notEqual(fs.statSync(TRACKED_LAUNCHER).mode & 0o111, 0);
  },
);

test("the CLI runs when Node receives an npm-style bin symlink", () => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-bin-"));
  const binPath = path.join(temporaryDirectory, "nextjshx");
  try {
    fs.symlinkSync(TRACKED_LAUNCHER, binPath);
    const result = spawnSync(process.execPath, [binPath, "--help"], {
      encoding: "utf8",
    });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^NextJsHx 0\.0\.0-development$/m);
    assert.match(result.stdout, /^Usage:$/m);
    assert.match(result.stdout, /^  nextjshx build/m);
  } finally {
    fs.rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

// nxhx-s8y.1.134: when the CLI runs as a program, it exits as soon as its
// output is written after dev, so a timer of the pinned genes-ts tooling
// cannot keep it running for 2 more seconds (nxhx-s8y.1.133). It chose dev
// by `args[0] === "dev"`. It now asks the argument parser, so it chooses dev
// exactly when the CLI runs dev. Only the first argument names the command:
// with a flag before dev, the CLI fails with a usage error and starts no
// dev, so no session is left to stop.
test("the entrypoint chooses dev exactly when the CLI runs dev, also with a flag before or after dev", async () => {
  const cases: readonly (readonly string[])[] = [
    ["dev"],
    ["dev", "--config", "nextjshx.config.json"],
    ["dev", "--", "-p", "3000"],
    ["--verbose", "dev"],
    ["--json", "dev"],
    ["--config", "nextjshx.config.json", "dev"],
    ["dev", "--json"],
    ["dev", "--verbose"],
    ["--help"],
    ["--version"],
    [],
  ];
  for (const args of cases) {
    let ranDev = false;
    let stderr = "";
    const exit = await runCli(
      args,
      {
        cwd: "/fixture/app",
        stdout: () => undefined,
        stderr: (value) => {
          stderr += value;
        },
      },
      undefined,
      async (options) => {
        ranDev = true;
        return Object.freeze({
          command: "dev",
          projectRoot: options.start,
          nextArguments: Object.freeze([]),
          exitCode: 0,
        });
      },
    );
    const label = JSON.stringify(args);
    assert.equal(cliCommand(args) === "dev", ranDev, label);
    if (args[0] !== "dev" && args.includes("dev")) {
      assert.equal(ranDev, false, label);
      assert.equal(exit, 1, label);
      assert.match(stderr, /NXHX-CLI-USAGE-0001/, label);
    }
  }
  assert.equal(cliCommand(["dev", "--", "-p", "3000"]), "dev");
  assert.equal(cliCommand(["--verbose", "dev"]), undefined);
  assert.equal(cliCommand(["build", "--", "dev"]), "build");
});

interface BinRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly elapsedMs: number;
}

/** Runs `bin` as npm runs a package bin: the file itself, through its shebang. */
function runBin(
  bin: string,
  args: readonly string[],
  cwd: string,
  nodeOptions: string,
): Promise<BinRun> {
  const started = Date.now();
  const child = spawn(bin, [...args], {
    cwd,
    env: {
      ...process.env,
      // The shebang finds this Node first.
      PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}`,
      NODE_OPTIONS: nodeOptions,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (status) =>
      resolve({ status, stdout, stderr, elapsedMs: Date.now() - started }),
    );
  });
}

// The shipped bin is what `nextjshx dev` runs after an npm install. It
// called runCli itself, so it missed the exit after dev that 9a301f2 gave
// .tmp/src/cli.js, and a timer of the pinned genes-ts tooling still kept dev
// running for 2 s after its cleanup (nxhx-s8y.1.134). A preloaded timer
// stands in for that timer here: after dev, the bin must exit without
// waiting for it; after any other command, the bin waits for it as before.
// dev runs in an empty folder, so it fails at once with a diagnostic.
const PENDING_TIMER_MS = 6_000;

test(
  "the npm bin exits as soon as dev ends, and waits as before after other commands",
  { skip: process.platform === "win32", timeout: 60_000 },
  async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-bin-exit-"));
    try {
      const bin = path.join(folder, "nextjshx");
      fs.symlinkSync(TRACKED_LAUNCHER, bin);
      const pending = path.join(folder, "pending-timer.mjs");
      fs.writeFileSync(pending, `setTimeout(() => {}, ${PENDING_TIMER_MS});\n`);
      const project = path.join(folder, "empty");
      fs.mkdirSync(project);
      const nodeOptions = `--import=${pathToFileURL(pending).href}`;
      const [dev, version, flagFirst] = await Promise.all([
        runBin(bin, ["dev"], project, nodeOptions),
        runBin(bin, ["--version"], project, nodeOptions),
        runBin(bin, ["--verbose", "dev"], project, nodeOptions),
      ]);

      assert.equal(dev.status, 1, dev.stderr);
      assert.match(dev.stderr, /NXHX-[A-Z]+-[A-Z0-9-]+/);
      assert(
        dev.elapsedMs < PENDING_TIMER_MS,
        `the bin waited ${dev.elapsedMs} ms after dev, for the pending timer`,
      );

      assert.equal(version.status, 0, version.stderr);
      assert.equal(version.stdout, "0.0.0-development\n");
      assert(
        version.elapsedMs >= PENDING_TIMER_MS,
        `the bin exited after ${version.elapsedMs} ms, before the pending timer of --version`,
      );

      assert.equal(flagFirst.status, 1);
      assert.match(flagFirst.stderr, /NXHX-CLI-USAGE-0001/);
      assert(
        flagFirst.elapsedMs >= PENDING_TIMER_MS,
        `the bin exited after ${flagFirst.elapsedMs} ms, before the pending timer of a usage error`,
      );
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  },
);
