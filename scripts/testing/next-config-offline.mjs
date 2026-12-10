#!/usr/bin/env node

// Every app that a lane builds must give the same result offline, for a
// person, an agent, and CI. The pinned Next turns on
// `experimental.agentUpgrade: "security"` by default. Then `next dev` asks the
// npm registry about Next advisories each time it starts outside CI, and
// `next build` asks when an AI agent, or a person at an interactive terminal,
// runs it. For an agent, an affected release stops the command with an upgrade
// notice (see docs/testing.md). `npm run security:audit` owns the advisory
// signal. The examples also run `next dev`, which writes agent rules into
// AGENTS.md unless `agentRules` is false.
//
// This check loads each tracked next.config with Node and requires those
// settings. It is a cheap lane of its own, so the pre-commit hook runs it when
// a config changes, without a Next build. The frozen benchmark twins are
// TypeScript configs that Node cannot import, and `npm run test:d8-fixtures`
// checks their lines.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// The next-config.offline lane in config/test-lanes.json owns this same
// pattern, so a change to any config that this check loads selects the lane.
const NEXT_CONFIGS = "**/next.config.*";
const UNCHECKED_PREFIX = "benchmarks/";
const STABLE_FIXTURE_CONFIG = "tests/fixtures/next-stable/next.config.mjs";

/** The settings that the evaluated Next `config` of the tracked `file` lacks. */
function offlineNextConfigProblems(file, config) {
  const problems = [];
  if (config?.experimental?.agentUpgrade !== false) {
    problems.push(`${file} must set experimental.agentUpgrade to false`);
  }
  if (file.startsWith("examples/") && config?.agentRules !== false) {
    problems.push(`${file} must set agentRules to false`);
  }
  return problems;
}

function trackedNextConfigs() {
  const result = spawnSync("git", ["ls-files", "-z", "--", `:(glob)${NEXT_CONFIGS}`], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `git ls-files failed: ${result.error?.message ?? result.stderr}`);
  return result.stdout
    .split("\0")
    .filter((file) => file !== "" && !file.startsWith(UNCHECKED_PREFIX))
    .sort();
}

async function main() {
  assert.deepEqual(
    offlineNextConfigProblems("examples/control/next.config.mjs", { typedRoutes: true }),
    [
      "examples/control/next.config.mjs must set experimental.agentUpgrade to false",
      "examples/control/next.config.mjs must set agentRules to false",
    ],
    "the offline check must report a config that leaves out both settings",
  );
  const files = trackedNextConfigs();
  assert(
    files.includes(STABLE_FIXTURE_CONFIG),
    `git ls-files did not list ${STABLE_FIXTURE_CONFIG}: ${files.join(", ")}`,
  );
  const problems = [];
  for (const file of files) {
    try {
      const { default: config } = await import(pathToFileURL(path.join(ROOT, file)).href);
      problems.push(...offlineNextConfigProblems(file, config));
    } catch (error) {
      problems.push(`${file} cannot be loaded by Node: ${error.message}`);
    }
  }
  if (problems.length > 0) {
    console.error(`[next-config-offline] ERROR: every lane-built Next config must stay offline:\n  ${problems.join("\n  ")}`);
    process.exitCode = 1;
    return;
  }
  console.log(`[next-config-offline] OK: ${files.length} tracked configs outside ${UNCHECKED_PREFIX}`);
}

await main();
