import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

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
