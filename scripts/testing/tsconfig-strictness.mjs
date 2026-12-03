#!/usr/bin/env node

// Every tracked TypeScript project in this repository is strict. This check
// resolves `extends` with the TypeScript compiler itself, so a child project
// cannot weaken an option that its parent sets.

import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import ts from "typescript";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// The only allowed difference: the TypeScript benchmark twins follow the
// create-next-app defaults, which skip library checks.
const SKIP_LIB_CHECK_ALLOWED = new Set([
  "benchmarks/field-ledger-ts/tsconfig.json",
  "benchmarks/commerce-ts/tsconfig.json",
]);

// Options that these projects set today and must keep. A project that drops
// `extends` must still declare them itself.
const CLI_OPTIONS = ["noEmitOnError", "exactOptionalPropertyTypes", "noUncheckedIndexedAccess"];
const REQUIRED_TRUE = new Map([
  ["tools/cli/tsconfig.json", CLI_OPTIONS],
  ["tools/cli/tsconfig.runtime.json", CLI_OPTIONS],
  ["examples/showcase-ui/tsconfig.json", ["noEmitOnError"]],
  ["tests/showcase-ui/tsconfig.json", ["noEmitOnError"]],
  ["tests/package-shape/consumer/tsconfig.json", ["noEmitOnError"]],
]);

// The runtime CLI build inherits the strict project and leaves out the tests.
const CLI_RUNTIME = "tools/cli/tsconfig.runtime.json";

class StrictnessFailure extends Error {}

function trackedTsconfigs() {
  const result = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" });
  if (result.status !== 0) {
    throw new StrictnessFailure(`git ls-files failed: ${result.stderr}`);
  }
  return result.stdout
    .split("\0")
    .filter((file) => /^tsconfig[^/]*\.json$/.test(path.posix.basename(file)))
    .sort();
}

function resolvedOptions(relative) {
  const file = path.join(ROOT, relative);
  const read = ts.readConfigFile(file, ts.sys.readFile);
  if (read.error !== undefined) {
    throw new StrictnessFailure(`${relative}: ${ts.flattenDiagnosticMessageText(read.error.messageText, "\n")}`);
  }
  // Only the resolved options matter here. TypeScript reports TS18003 when an
  // include pattern names generated files that do not exist yet.
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(file), undefined, file);
  const errors = parsed.errors.filter((error) => error.code !== 18003);
  if (errors.length > 0) {
    throw new StrictnessFailure(
      `${relative}: ${errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, "\n")).join("; ")}`,
    );
  }
  return { raw: read.config, options: parsed.options };
}

// The flags that `strict: true` turns on (TypeScript 5.x and 6.x).
const STRICT_FAMILY = [
  "alwaysStrict",
  "noImplicitAny",
  "noImplicitThis",
  "strictBindCallApply",
  "strictBuiltinIteratorReturn",
  "strictFunctionTypes",
  "strictNullChecks",
  "strictPropertyInitialization",
  "useUnknownInCatchVariables",
];

function strictnessProblems(relative, raw, options) {
  const problems = [];
  if (options.strict !== true) {
    problems.push("strict must be true");
  }
  // strict: true can be weakened by switching one of its member flags off.
  for (const option of STRICT_FAMILY) {
    if (options[option] === false) {
      problems.push(`${option} must not be false under strict`);
    }
  }
  if (options.skipLibCheck === true && !SKIP_LIB_CHECK_ALLOWED.has(relative)) {
    problems.push("skipLibCheck must not be true");
  }
  for (const option of REQUIRED_TRUE.get(relative) ?? []) {
    if (options[option] !== true) {
      problems.push(`${option} must be true`);
    }
  }
  if (relative === CLI_RUNTIME) {
    if (
      raw.extends !== "./tsconfig.json" ||
      JSON.stringify(raw.include) !== JSON.stringify(["src/**/*.ts"]) ||
      JSON.stringify(raw.exclude) !== JSON.stringify(["test/**/*.ts"])
    ) {
      problems.push("must extend ./tsconfig.json, include src/**/*.ts, and exclude test/**/*.ts");
    }
  }
  return problems;
}

function main() {
  const files = trackedTsconfigs();
  if (files.length === 0) {
    throw new StrictnessFailure("found no tracked tsconfig*.json files");
  }
  const seen = new Set(files);
  for (const required of [...REQUIRED_TRUE.keys(), ...SKIP_LIB_CHECK_ALLOWED]) {
    if (!seen.has(required)) {
      throw new StrictnessFailure(`${required} is named by this check but is not tracked`);
    }
  }
  const failures = [];
  for (const relative of files) {
    const { raw, options } = resolvedOptions(relative);
    for (const problem of strictnessProblems(relative, raw, options)) {
      failures.push(`${relative}: ${problem}`);
    }
  }
  if (failures.length > 0) {
    throw new StrictnessFailure(failures.join("\n"));
  }
  console.log(`[tsconfig-strictness] OK: ${files.length} tracked TypeScript projects are strict`);
}

try {
  main();
} catch (error) {
  if (error instanceof StrictnessFailure) {
    console.error(`[tsconfig-strictness] ERROR: ${error.message}`);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
