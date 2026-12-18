#!/usr/bin/env node

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { describeCommand, stopProcessTree } from "./process-tree.mjs";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MANIFEST_PATH = path.join(ROOT, "config/test-lanes.json");
const SCHEMA_PATH = path.join(ROOT, "schemas/test-lanes.schema.json");
const RESULTS_ROOT = path.join(ROOT, ".nextjshx/testing");
// The folder of the runner's result records, as a mutatingRoots pattern.
const RUNNER_RECORDS = ".nextjshx/testing/results";
const PACKAGE_PATH = path.join(ROOT, "package.json");
const SUPPORT_PATH = path.join(ROOT, "support_matrix.json");
const WORKFLOW_PATH = path.join(ROOT, ".github/workflows/governance.yml");
// The npm script that runs every lane in the `harness` group. Its exact body
// is pinned by scripts/ci/check_security_tooling.py.
const HARNESS_SCRIPT = "test:harness";
const SELF = fileURLToPath(import.meta.url);

class TestLaneFailure extends Error {}

function portable(value) {
  return value.split(path.sep).join("/");
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    throw new TestLaneFailure(`cannot read ${portable(path.relative(ROOT, file))}: ${error.message}`);
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new TestLaneFailure(`cannot read ${portable(path.relative(ROOT, file))}: ${error.message}`);
  }
}

// ajv is the only npm package that the runner needs. It loads when the
// runner first validates a manifest, not at import, so the runner starts even
// without node_modules (nxhx-s8y.1.107). When ajv cannot load, the install
// check runs and names the fix: run npm ci.
let Ajv2020;
function loadAjv2020() {
  if (Ajv2020 === undefined) {
    try {
      Ajv2020 = require("ajv/dist/2020.js");
    } catch (error) {
      if (error.code === "MODULE_NOT_FOUND") {
        checkLockedInstall();
      }
      throw error;
    }
  }
  return Ajv2020;
}

function formatAjvErrors(errors) {
  return (errors ?? [])
    .map((error) => `${error.instancePath || "/"} ${error.message}`)
    .join("; ");
}

export function validateManifestValue(
  manifest,
  packageValue = readJson(PACKAGE_PATH),
  workflowSource = readText(WORKFLOW_PATH),
) {
  const schema = readJson(SCHEMA_PATH);
  const Ajv = loadAjv2020();
  const validate = new Ajv({ allErrors: true, strict: true }).compile(schema);
  if (!validate(manifest)) {
    throw new TestLaneFailure(`test-lane manifest violates its schema: ${formatAjvErrors(validate.errors)}`);
  }
  const support = readJson(SUPPORT_PATH);
  const stable = support.lanes.find((lane) => lane.id === "stable-package");
  if (stable === undefined) {
    throw new TestLaneFailure("support matrix has no stable-package lane");
  }

  const ids = manifest.lanes.map((lane) => lane.id);
  if (new Set(ids).size !== ids.length) {
    throw new TestLaneFailure("test-lane IDs must be unique");
  }
  const idSet = new Set(ids);
  const ownPathsOnly = new Set(manifest.lanes.filter((lane) => lane.ownPathsOnly).map((lane) => lane.id));
  const scripts = packageValue.scripts ?? {};
  for (const lane of manifest.lanes) {
    if (lane.ownPathsOnly && lane.alwaysRun) {
      throw new TestLaneFailure(`${lane.id} sets both ownPathsOnly and alwaysRun`);
    }
    if (!(lane.npmScript in scripts)) {
      throw new TestLaneFailure(`${lane.id} references missing npm script ${lane.npmScript}`);
    }
    if (!lane.reproduction.startsWith(`npm run ${lane.npmScript}`)) {
      throw new TestLaneFailure(`${lane.id} reproduction must invoke npm run ${lane.npmScript}`);
    }
    const pathEntries = lane.pathReverseDependencies ?? [];
    for (const dependent of [...lane.reverseDependencies, ...pathEntries.flatMap((entry) => entry.reverseDependencies)]) {
      if (!idSet.has(dependent)) {
        throw new TestLaneFailure(`${lane.id} references unknown reverse dependency ${dependent}`);
      }
      // A reverse dependency would select the lane for another lane's
      // paths, and through that lane for every full expansion.
      if (ownPathsOnly.has(dependent)) {
        throw new TestLaneFailure(
          `${lane.id} names ${dependent} as a reverse dependency, but only its own paths may select ${dependent} (ownPathsOnly)`,
        );
      }
    }
    for (const pattern of [...lane.paths, ...pathEntries.flatMap((entry) => entry.paths), ...lane.mutatingRoots]) {
      compilePattern(pattern);
    }
  }

  const requiredGroups = ["main", "nightly", "release"];
  for (const group of requiredGroups) {
    if (!manifest.lanes.some((lane) => lane.groups.includes(group))) {
      throw new TestLaneFailure(`test-lane manifest has no ${group} backstop`);
    }
  }

  const matrixLane = manifest.lanes.find((lane) => lane.id === "fixture.stable.matrix");
  if (stable === undefined || matrixLane === undefined) {
    throw new TestLaneFailure("stable support claim requires fixture.stable.matrix");
  }
  const stableEnvironment = matrixLane.environments[0];
  if (
    JSON.stringify([...stable.versions.node].sort()) !==
      JSON.stringify([...stableEnvironment.node].sort()) ||
    JSON.stringify([...stable.versions.bundlers].sort()) !==
      JSON.stringify([...stableEnvironment.bundler].sort())
  ) {
    throw new TestLaneFailure("fixture.stable.matrix must match support_matrix.json Node and bundler cells");
  }
  if (!matrixLane.groups.includes("release")) {
    throw new TestLaneFailure("fixture.stable.matrix must remain release evidence");
  }

  for (const workspace of packageValue.workspaces ?? []) {
    if (!workspace.startsWith("examples/")) {
      continue;
    }
    if (!manifest.lanes.some((lane) => lane.paths.some((pattern) => pattern.startsWith(`${workspace}/`)))) {
      throw new TestLaneFailure(`maintained workspace ${workspace} has no test-lane owner`);
    }
  }
  validateCiCoverage(manifest, scripts, workflowSource);
  return manifest;
}

function indentOf(line) {
  return line.length - line.trimStart().length;
}

function isContent(line) {
  const trimmed = line.trim();
  return trimmed !== "" && !trimmed.startsWith("#");
}

// Removes YAML quotes without decoding escapes. A value that holds an escape
// keeps its `\` or `''`, so it never matches a whole-line command or a job id.
function unquote(value) {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

// Returns the index after the last line of the block that starts at `start`:
// the block ends at the next content line indented at or left of `indent`.
function blockEnd(lines, start, indent, limit = lines.length) {
  let index = start + 1;
  while (index < limit && !(isContent(lines[index]) && indentOf(lines[index]) <= indent)) {
    index += 1;
  }
  return index;
}

// Reads `key: value` pairs written at exactly `indent`, including the first
// key of a list item ("- key: value"). Block scalars (| and >) keep their
// following lines; a folded (`>`) scalar has no value, because the reader
// does not apply YAML's folding rules. `raw` is the value without its comment
// and before quotes are removed. A plain value followed by deeper lines (a
// multi-line plain scalar) is marked `continued`, because its full text is
// not `value`. A line at `indent` that is not a simple `key:` (an alias
// merge, a flow mapping, a quoted key) marks the whole mapping `unreadable`.
function keysAt(lines, start, end, indent) {
  const keys = new Map();
  let unreadable = false;
  for (let index = start; index < end; index += 1) {
    const line = lines[index];
    if (!isContent(line)) {
      continue;
    }
    let text = line;
    if (indentOf(line) === indent - 2 && line.trimStart().startsWith("- ")) {
      text = `${" ".repeat(indent)}${line.trimStart().slice(2)}`;
    }
    if (indentOf(text) !== indent) {
      continue;
    }
    const match = /^\s*([A-Za-z0-9_-]+):(?:\s+(.*))?$/.exec(text);
    if (match === null) {
      unreadable = true;
      continue;
    }
    const raw = (match[2] ?? "").replace(/\s+#.*$/, "").trim();
    const style = /^([|>])[-+]?$/.exec(raw);
    if (style === null) {
      const continued = raw !== "" && lines.slice(index + 1, blockEnd(lines, index, indent, end)).some(isContent);
      keys.set(match[1], { value: unquote(raw), raw, line: index, continued });
      continue;
    }
    const bodyEnd = blockEnd(lines, index, indent, end);
    const body = lines.slice(index + 1, bodyEnd);
    const bodyIndent = Math.min(...body.filter((bodyLine) => bodyLine.trim() !== "").map(indentOf));
    const dedented = body.map((bodyLine) => bodyLine.slice(bodyIndent)).join("\n").trimEnd();
    keys.set(match[1], {
      value: style[1] === ">" ? undefined : dedented,
      raw,
      line: index,
      continued: false,
    });
  }
  return { keys, unreadable };
}

// Returns the list items of the block under `key` (each item's first line
// index), or null when the block holds anything other than `- ` items.
function listItems(lines, key, end, keyIndent) {
  const itemsEnd = blockEnd(lines, key.line, keyIndent, end);
  const items = [];
  let itemIndent;
  for (let index = key.line + 1; index < itemsEnd; index += 1) {
    const line = lines[index];
    if (!isContent(line)) {
      continue;
    }
    itemIndent ??= indentOf(line);
    if (indentOf(line) === itemIndent) {
      if (!line.trimStart().startsWith("- ")) {
        return null;
      }
      items.push(index);
    } else if (indentOf(line) < itemIndent) {
      return null;
    }
  }
  return { items, itemIndent, itemsEnd };
}

// Reads the values a job's `strategy.matrix` gives each `matrix.<key>` and
// `matrix.<key>.<field>` path. Only literal block lists are read: an `include`
// list, a flow list, or a computed matrix contributes no values, and an
// `exclude` list makes the whole matrix unresolved, because the reader does
// not work out which combinations remain.
function matrixValues(lines, strategy, end, strategyIndent) {
  const values = new Map();
  const strategyEnd = blockEnd(lines, strategy.line, strategyIndent, end);
  const matrix = keysAt(lines, strategy.line + 1, strategyEnd, strategyIndent + 2).keys.get("matrix");
  if (matrix === undefined || matrix.raw !== "") {
    return values;
  }
  const matrixEnd = blockEnd(lines, matrix.line, strategyIndent + 2, strategyEnd);
  const dimensions = keysAt(lines, matrix.line + 1, matrixEnd, strategyIndent + 4);
  if (dimensions.unreadable || dimensions.keys.has("exclude")) {
    return new Map();
  }
  const add = (name, value) => values.set(name, [...(values.get(name) ?? []), value]);
  for (const [name, dimension] of dimensions.keys) {
    if (name === "include" || dimension.raw !== "") {
      continue;
    }
    const list = listItems(lines, dimension, matrixEnd, strategyIndent + 4);
    if (list === null) {
      continue;
    }
    for (const item of list.items) {
      const itemEnd = blockEnd(lines, item, list.itemIndent, list.itemsEnd);
      const scalar = lines[item].trimStart().slice(2).replace(/\s+#.*$/, "").trim();
      if (!/^[A-Za-z0-9_-]+:(?:\s|$)/.test(scalar)) {
        add(name, unquote(scalar));
        continue;
      }
      for (const [field, entry] of keysAt(lines, item, itemEnd, list.itemIndent + 2).keys) {
        if (entry.value !== undefined) {
          add(`${name}.${field}`, entry.value);
        }
      }
    }
  }
  return values;
}

// The job condition of the jobs that run only in the daily scheduled run and
// in manual runs, such as the D8 fixture proof. Only this exact text counts.
export const NIGHTLY_JOB_CONDITION =
  "github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'";

// GitHub Actions treats `if: always()` like no condition for this purpose:
// the job or step runs whenever its job runs. With `nightly`, a job with
// NIGHTLY_JOB_CONDITION runs too, as it does in the nightly run.
function runsUnconditionally(keys, nightly = false) {
  const condition = keys.get("if");
  if (
    condition !== undefined &&
    !/^(?:always\(\)|\$\{\{\s*always\(\)\s*\}\})$/.test(condition.raw) &&
    !(nightly && condition.raw === NIGHTLY_JOB_CONDITION)
  ) {
    return false;
  }
  // A failure counts only when continue-on-error is absent or a literal false.
  const continueOnError = keys.get("continue-on-error");
  return continueOnError === undefined || continueOnError.raw === "false";
}

// Lists the `run:` values of the steps that a GitHub Actions workflow runs
// unconditionally and whose failure fails the job. This is a deliberately
// small reader for the subset of YAML the governance workflow uses (block
// mappings, step lists, plain or `|` scalars), so the repository needs no YAML
// dependency. When in doubt it leaves a step out, which can only make a lane
// look uncovered. A job or step is left out when it has an `if:` other than
// `always()`, a `continue-on-error` other than a literal `false`, a
// `working-directory`, `shell`, or `defaults`, a line the reader cannot parse,
// or a folded scalar. A job is also left out
// when its `runs-on` is not a literal ubuntu runner (other runners may use
// another shell) or when it needs a job that is left out.
// `${{ matrix.<key>.<field> }}` expands to every value that the job's literal
// matrix lists. With `nightly: true` it lists the commands of the nightly
// run: a job whose `if:` is exactly NIGHTLY_JOB_CONDITION counts too. Limits:
// the reader does not model what earlier steps change (files or PATH), npm
// configuration such as `npm_config_*` in `env:`, or trigger filters under
// `on:`; reviewers own those.
export function workflowRunCommands(source, { nightly = false } = {}) {
  const lines = source.split(/\r?\n/);
  const jobsLine = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (jobsLine < 0) {
    throw new TestLaneFailure("governance workflow has no top-level jobs mapping");
  }
  if (lines.some((line) => /^defaults:/.test(line))) {
    return [];
  }
  const jobsEnd = blockEnd(lines, jobsLine, 0);
  const firstJob = lines.slice(jobsLine + 1, jobsEnd).find(isContent);
  if (firstJob === undefined) {
    throw new TestLaneFailure("governance workflow declares no jobs");
  }
  const jobIndent = indentOf(firstJob);
  const jobs = new Map();
  for (let jobStart = jobsLine + 1; jobStart < jobsEnd; jobStart += 1) {
    if (!isContent(lines[jobStart]) || indentOf(lines[jobStart]) !== jobIndent) {
      continue;
    }
    const jobId = /^\s*([A-Za-z0-9_-]+):\s*$/.exec(lines[jobStart])?.[1];
    const jobEnd = blockEnd(lines, jobStart, jobIndent, jobsEnd);
    const { keys: jobKeys, unreadable } = keysAt(lines, jobStart + 1, jobEnd, jobIndent + 2);
    const job = { counts: false, needs: [], commands: [] };
    jobs.set(jobId ?? `unreadable job at line ${jobStart + 1}`, job);
    if (
      jobId === undefined ||
      unreadable ||
      !runsUnconditionally(jobKeys, nightly) ||
      jobKeys.has("defaults") ||
      !/^ubuntu-[A-Za-z0-9.-]+$/.test(jobKeys.get("runs-on")?.raw ?? "")
    ) {
      continue;
    }
    const needs = jobKeys.get("needs");
    if (needs !== undefined) {
      const flow = /^\[(.*)\]$/.exec(needs.raw);
      if (flow !== null) {
        job.needs = flow[1].split(",").map(unquote).filter(Boolean);
      } else if (needs.raw !== "") {
        job.needs = [needs.value];
      } else {
        const list = listItems(lines, needs, jobEnd, jobIndent + 2);
        if (list === null) {
          continue;
        }
        job.needs = list.items.map((item) => unquote(lines[item].trimStart().slice(2).replace(/\s+#.*$/, "")));
      }
    }
    job.counts = true;
    const strategy = jobKeys.get("strategy");
    const matrix = strategy === undefined ? new Map() : matrixValues(lines, strategy, jobEnd, jobIndent + 2);
    const steps = jobKeys.get("steps");
    if (steps === undefined) {
      continue;
    }
    const stepsEnd = blockEnd(lines, steps.line, jobIndent + 2, jobEnd);
    const firstItem = lines
      .slice(steps.line + 1, stepsEnd)
      .find((line) => isContent(line) && line.trimStart().startsWith("- "));
    if (firstItem === undefined) {
      continue;
    }
    const itemIndent = indentOf(firstItem);
    for (let itemStart = steps.line + 1; itemStart < stepsEnd; itemStart += 1) {
      const line = lines[itemStart];
      if (!isContent(line) || indentOf(line) !== itemIndent || !line.trimStart().startsWith("- ")) {
        continue;
      }
      const itemEnd = blockEnd(lines, itemStart, itemIndent, stepsEnd);
      const step = keysAt(lines, itemStart, itemEnd, itemIndent + 2);
      const run = step.keys.get("run");
      if (
        run?.value === undefined ||
        run.continued ||
        step.unreadable ||
        !runsUnconditionally(step.keys) ||
        step.keys.has("working-directory") ||
        step.keys.has("shell")
      ) {
        continue;
      }
      let variants = [run.value];
      for (const expression of new Set(run.value.match(/\$\{\{\s*matrix\.[A-Za-z0-9_.-]+\s*\}\}/g) ?? [])) {
        const values = matrix.get(expression.replace(/^\$\{\{\s*matrix\.|\s*\}\}$/g, ""));
        if (values !== undefined) {
          variants = variants.flatMap((variant) => values.map((value) => variant.split(expression).join(value)));
        }
      }
      job.commands.push(...variants);
    }
  }
  const counted = (jobId, visiting = new Set()) => {
    const job = jobs.get(jobId);
    if (job === undefined || !job.counts || visiting.has(jobId)) {
      return false;
    }
    visiting.add(jobId);
    return job.needs.every((needed) => counted(needed, visiting));
  };
  return [...jobs.keys()].filter((jobId) => counted(jobId)).flatMap((jobId) => jobs.get(jobId).commands);
}

const WHOLE_NPM_RUN = /^npm run ([A-Za-z0-9:_.-]+)$/;

// Returns the npm script names that `command` runs when every part of it,
// split at `separator` and with spaces and tabs trimmed, is exactly
// `npm run <name>`; otherwise returns nothing. Only spaces and tabs are
// trimmed because they are bash's blanks; other whitespace, such as a
// no-break space or a form feed, stays and fails the match. Workflow `run:`
// values are split into lines (empty lines are skipped) and package script
// bodies at `&&`. The reader counts only these exact whole-line commands:
// anything else, such as `cd`, `||`, a comment, an option, or extra
// arguments, makes the whole command count for nothing. With bash -e
// (GitHub's default on ubuntu) or an `&&` chain, every such command blocks
// when it fails.
export function npmScriptReferences(command, separator = "\n") {
  const parts = command.split(separator).map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ""));
  const names = parts
    .filter((part) => separator !== "\n" || part !== "")
    .map((part) => WHOLE_NPM_RUN.exec(part)?.[1]);
  return names.length > 0 && names.every((name) => name !== undefined) ? names : [];
}

// Returns every root npm script that CI runs. A script is reached when the
// workflow runs it, when a reached script's whole body is
// `npm run a && npm run b ...` and names it, or when such a body names only
// reached scripts (CI then runs everything that script would run, for example
// in separate jobs). `options` goes to workflowRunCommands: with
// `nightly: true` the result is what the nightly run reaches.
export function ciReachedScripts(scripts, workflowSource, options = {}) {
  const reached = new Set();
  const pending = workflowRunCommands(workflowSource, options).flatMap((command) => npmScriptReferences(command));
  while (pending.length > 0) {
    const name = pending.pop();
    if (reached.has(name) || !Object.hasOwn(scripts, name)) {
      continue;
    }
    reached.add(name);
    pending.push(...npmScriptReferences(scripts[name], "&&"));
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, body] of Object.entries(scripts)) {
      const parts = npmScriptReferences(body, "&&");
      if (!reached.has(name) && parts.length > 0 && parts.every((part) => reached.has(part))) {
        reached.add(name);
        changed = true;
      }
    }
  }
  return reached;
}

// Every lane must run somewhere in CI. A lane is covered directly when it is
// in the `harness` group (and CI runs the harness script) or when CI reaches
// its npm script on each push. A lane in the `nightly` group but not in
// `main` is covered directly also when the nightly run reaches its npm
// script, such as security.beads-reader, whose Go build takes minutes. A
// subset lane that CI does not run directly may name, with `coveredBy`, an
// aggregate lane that CI runs directly on each push and that executes the
// same checks; reviewers keep that second claim true.
export function validateCiCoverage(manifest, scripts, workflowSource) {
  const reached = ciReachedScripts(scripts, workflowSource);
  const nightlyReached = ciReachedScripts(scripts, workflowSource, { nightly: true });
  const harnessRuns = reached.has(HARNESS_SCRIPT);
  const lanesById = new Map(manifest.lanes.map((lane) => [lane.id, lane]));
  const onPush = (lane) =>
    (harnessRuns && lane.groups.includes("harness")) || reached.has(lane.npmScript);
  const direct = (lane) =>
    onPush(lane) ||
    (lane.groups.includes("nightly") && !lane.groups.includes("main") && nightlyReached.has(lane.npmScript));
  const uncovered = [];
  const problems = [];
  for (const lane of manifest.lanes) {
    if (lane.coveredBy === undefined) {
      if (!direct(lane)) {
        uncovered.push(lane.id);
      }
      continue;
    }
    const target = lanesById.get(lane.coveredBy);
    if (target === undefined) {
      problems.push(`${lane.id} is coveredBy unknown lane ${lane.coveredBy}`);
    } else if (direct(lane)) {
      problems.push(
        `${lane.id} declares coveredBy ${lane.coveredBy}, but CI already runs it directly; remove coveredBy`,
      );
    } else if (target.coveredBy !== undefined || !onPush(target)) {
      problems.push(`${lane.id} is coveredBy ${target.id}, but CI does not run ${target.id} directly`);
    }
  }
  if (uncovered.length > 0) {
    problems.unshift(
      `test lanes run nowhere in CI: ${uncovered.join(", ")}. Put each lane in the harness group, ` +
        "run its npm script from .github/workflows/governance.yml, or set coveredBy to an aggregate lane that CI runs. " +
        "A lane in the nightly group but not in main may instead run its npm script from a job whose if: is exactly " +
        NIGHTLY_JOB_CONDITION,
    );
  }
  if (problems.length > 0) {
    throw new TestLaneFailure(problems.join("; "));
  }
}

export function loadManifest() {
  return validateManifestValue(readJson(MANIFEST_PATH));
}

function escapeRegex(character) {
  return /[\\^$.*+?()[\]{}|]/.test(character) ? `\\${character}` : character;
}

// Selection matches every lane pattern against every changed path, so each
// pattern is compiled once. The expressions have no flags and keep no state.
const compiledPatterns = new Map();

export function compilePattern(pattern) {
  const compiled = compiledPatterns.get(pattern);
  if (compiled !== undefined) {
    return compiled;
  }
  if (
    pattern.startsWith("/") ||
    pattern.includes("\\") ||
    pattern.split("/").includes("..") ||
    pattern.length === 0
  ) {
    throw new TestLaneFailure(`unsafe test-lane path pattern ${JSON.stringify(pattern)}`);
  }
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "*" && pattern[index + 1] === "*") {
      if (pattern[index + 2] === "/") {
        source += "(?:.*/)?";
        index += 2;
      } else {
        source += ".*";
        index += 1;
      }
    } else if (character === "*") {
      source += "[^/]*";
    } else if (character === "?") {
      source += "[^/]";
    } else {
      source += escapeRegex(character);
    }
  }
  const expression = new RegExp(`${source}$`);
  compiledPatterns.set(pattern, expression);
  return expression;
}

function laneMatchesPath(lane, changedPath) {
  return lane.paths.some((pattern) => compilePattern(pattern).test(changedPath));
}

// Selection has four steps:
// 1. Each lane that owns a changed path is selected. So is each lane in a
//    `pathReverseDependencies` entry of that lane whose paths match the
//    changed path: an entry narrows a reverse dependency to the files that
//    need it, for example the library files that the apps use.
// 2. An unowned path, or a path of an `expansion: "full"` lane, selects every
//    lane, apart from the `ownPathsOnly` lanes: only their own paths select
//    them, so a full expansion never needs their tools or time.
// 3. The `reverseDependencies` of each selected lane are selected, repeatedly.
// 4. A lane is left out when its `coveredBy` lane is also selected, because
//    the manifest says that the covering lane runs every check of the covered
//    lane. A hook lane stays when its covering lane is not a hook lane:
//    pre-commit runs only hook lanes, so it would otherwise lose the check.
export function selectLanes(manifest, changedPaths) {
  const normalizedPaths = [...new Set(changedPaths.map(portable).filter(Boolean))].sort();
  const selected = new Map();
  const pathDependents = [];
  const unmatched = [];
  let fullExpansion = false;

  for (const lane of manifest.lanes) {
    if (lane.alwaysRun) {
      selected.set(lane.id, [`always-run sentinel for ${lane.owners.join(", ")}`]);
    }
  }

  for (const changedPath of normalizedPaths) {
    const matches = manifest.lanes.filter((lane) => laneMatchesPath(lane, changedPath));
    if (matches.length === 0) {
      unmatched.push(changedPath);
      fullExpansion = true;
      continue;
    }
    for (const lane of matches) {
      const reasons = selected.get(lane.id) ?? [];
      reasons.push(`${changedPath} matches ${lane.paths.find((pattern) => compilePattern(pattern).test(changedPath))}`);
      selected.set(lane.id, reasons);
      fullExpansion ||= lane.expansion === "full";
      for (const entry of lane.pathReverseDependencies ?? []) {
        if (entry.paths.some((pattern) => compilePattern(pattern).test(changedPath))) {
          for (const dependent of entry.reverseDependencies) {
            pathDependents.push([dependent, `reverse dependency of ${lane.id} for ${changedPath}`]);
          }
        }
      }
    }
  }
  for (const [dependent, reason] of pathDependents) {
    selected.set(dependent, [...(selected.get(dependent) ?? []), reason]);
  }

  if (fullExpansion) {
    const reason =
      unmatched.length > 0
        ? `fail-safe full expansion for unowned path(s): ${unmatched.join(", ")}`
        : "fail-safe full expansion requested by a cross-cutting owner";
    for (const lane of manifest.lanes.filter((candidate) => !candidate.ownPathsOnly)) {
      const reasons = selected.get(lane.id) ?? [];
      reasons.push(reason);
      selected.set(lane.id, reasons);
    }
  }

  const lanesById = new Map(manifest.lanes.map((lane) => [lane.id, lane]));
  const pending = [...selected.keys()];
  while (pending.length > 0) {
    const id = pending.shift();
    const lane = lanesById.get(id);
    for (const dependent of lane.reverseDependencies) {
      if (!selected.has(dependent)) {
        selected.set(dependent, [`reverse dependency of ${id}`]);
        pending.push(dependent);
      } else {
        selected.get(dependent).push(`reverse dependency of ${id}`);
      }
    }
  }

  const coveredBy = new Map();
  for (const lane of manifest.lanes) {
    const target = lanesById.get(lane.coveredBy);
    if (
      selected.has(lane.id) &&
      target !== undefined &&
      target.coveredBy === undefined &&
      selected.has(target.id) &&
      (target.hook || !lane.hook)
    ) {
      coveredBy.set(lane.id, target.id);
    }
  }

  const selectedLanes = manifest.lanes
    .filter((lane) => selected.has(lane.id) && !coveredBy.has(lane.id))
    .map((lane) => ({ lane, reasons: [...new Set(selected.get(lane.id))] }));
  const omittedLanes = manifest.lanes
    .filter((lane) => !selected.has(lane.id) || coveredBy.has(lane.id))
    .map((lane) => ({
      lane,
      reason: coveredBy.has(lane.id)
        ? `covered: ${coveredBy.get(lane.id)} is selected and runs every check of this lane (coveredBy)`
        : lane.ownPathsOnly
          ? "only a change to one of its own paths selects this lane (ownPathsOnly), and none changed"
          : "no changed path, always-run rule, full expansion, or reverse dependency selected this owner",
    }));
  return { changedPaths: normalizedPaths, selectedLanes, omittedLanes, unmatched, fullExpansion };
}

function git(args, { cwd = ROOT, env = process.env } = {}) {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  if (result.error !== undefined) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new TestLaneFailure(`git ${args.join(" ")} failed:\n${result.stderr ?? result.stdout}`);
  }
  return result.stdout.trim();
}

function hasUnstagedChanges(repositoryPath) {
  const result = spawnSync("git", ["diff", "--quiet", "--", repositoryPath], {
    cwd: ROOT,
    encoding: "utf8",
  });
  if (result.error !== undefined) {
    throw result.error;
  }
  if (result.status === 0) {
    return false;
  }
  if (result.status === 1) {
    return true;
  }
  throw new TestLaneFailure(
    `git diff --quiet -- ${repositoryPath} failed:\n${result.stderr ?? result.stdout}`,
  );
}

function changedPathsFromArguments(args) {
  const explicit = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--path") {
      if (args[index + 1] === undefined) {
        throw new TestLaneFailure("--path requires a repository-relative path");
      }
      explicit.push(args[index + 1]);
      index += 1;
    }
  }
  if (explicit.length > 0) {
    return explicit;
  }
  if (args.includes("--staged")) {
    return git(["diff", "--cached", "--name-only", "--diff-filter=ACMRD"])
      .split(/\r?\n/)
      .filter(Boolean);
  }
  const baseIndex = args.indexOf("--base");
  const headIndex = args.indexOf("--head");
  if (baseIndex >= 0 || headIndex >= 0) {
    const base = baseIndex >= 0 ? args[baseIndex + 1] : undefined;
    const head = headIndex >= 0 ? args[headIndex + 1] : "HEAD";
    if (!base) {
      throw new TestLaneFailure("--base requires a Git revision");
    }
    return git(["diff", "--name-only", "--diff-filter=ACMRD", `${base}...${head}`])
      .split(/\r?\n/)
      .filter(Boolean);
  }
  throw new TestLaneFailure("select changed paths with --staged, --base REV [--head REV], or --path FILE");
}

// A pushed object of only zeros means that the ref is new (remote side) or
// deleted (local side).
const NO_OBJECT = /^0+$/;

// Returns the sorted paths that the pushed commits change. `refs` is what Git
// gives a pre-push hook on stdin: one line per ref, `<local ref> <local
// object> <remote ref> <remote object>`. A deleted ref changes nothing. A
// pushed ref is compared with its remote object; a new branch, or a remote
// object that this checkout does not have, is compared with origin/main.
// Like --base, the diff starts at the merge base, so a merge commit counts
// with every change that it brings in. Without any base, every file of the
// pushed commit counts. Renames count as the old and the new path.
export function pushedPaths(refs, { cwd = ROOT, env = process.env } = {}) {
  const isCommit = (object) =>
    spawnSync("git", ["rev-parse", "--verify", "--quiet", `${object}^{commit}`], { cwd, env, encoding: "utf8" })
      .status === 0;
  const paths = new Set();
  for (const line of refs.split(/\r?\n/)) {
    if (line.trim() === "") {
      continue;
    }
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 4) {
      throw new TestLaneFailure(`pre-push input line must have four fields: ${JSON.stringify(line)}`);
    }
    const [, local, , remote] = fields;
    if (NO_OBJECT.test(local)) {
      continue;
    }
    if (!isCommit(local)) {
      throw new TestLaneFailure(`pushed object ${local} is not a commit in this checkout`);
    }
    const base = [remote, "refs/remotes/origin/main"].find((object) => !NO_OBJECT.test(object) && isCommit(object));
    const listing =
      base === undefined
        ? git(["ls-tree", "-r", "--name-only", local], { cwd, env })
        : git(["diff", "--name-only", "--no-renames", `${base}...${local}`], { cwd, env });
    for (const changedPath of listing.split(/\r?\n/).filter(Boolean)) {
      paths.add(changedPath);
    }
  }
  return [...paths].sort();
}

// Pre-push runs each ownPathsOnly lane whose own paths the pushed commits
// change. A full expansion never selects such a lane, and Git runs no
// pre-commit hook for a merge commit, so without this a change that arrives
// by a merge would run only in CI. Every other lane runs in pre-commit, in
// the smoke lanes, or in CI on each push.
export function prePushLanes(manifest, changedPaths) {
  return manifest.lanes
    .filter((lane) => lane.ownPathsOnly)
    .map((lane) => ({
      lane,
      reasons: changedPaths
        .filter((changedPath) => laneMatchesPath(lane, changedPath))
        .map(
          (changedPath) =>
            `the pushed commits change ${changedPath}, which matches ${lane.paths.find((pattern) => compilePattern(pattern).test(changedPath))}`,
        ),
    }))
    .filter(({ reasons }) => reasons.length > 0);
}

export function planValue(selection, hookOnly = false) {
  return {
    schemaVersion: 2,
    changedPaths: selection.changedPaths,
    unmatchedPaths: selection.unmatched,
    fullExpansion: selection.fullExpansion,
    selected: selection.selectedLanes.map(({ lane, reasons }) => ({
      id: lane.id,
      ring: lane.ring,
      hookEligible: lane.hook,
      executeNow: !hookOnly || lane.hook,
      reasons,
      environments: lane.environments,
      reproduction: lane.reproduction,
    })),
    omitted: selection.omittedLanes.map(({ lane, reason }) => ({
      id: lane.id,
      reason,
      reproduction: lane.reproduction,
    })),
  };
}

export function printPlan(plan) {
  console.log(`[test-loop] plan for ${plan.changedPaths.length} changed path(s)`);
  if (plan.changedPaths.length === 0) {
    console.log("  changed: none");
  } else {
    for (const changedPath of plan.changedPaths) {
      console.log(`  changed: ${changedPath}`);
    }
  }
  if (plan.fullExpansion) {
    console.log("  escalation: full validation (cross-cutting or unowned path)");
  }
  console.log("  selected:");
  for (const selected of plan.selected) {
    const hook = selected.executeNow ? "" : " [remote/explicit; not run by pre-commit]";
    console.log(`    - ${selected.id} (${selected.ring})${hook}`);
    for (const reason of selected.reasons) {
      console.log(`      because: ${reason}`);
    }
    console.log(`      reproduce: ${selected.reproduction}`);
  }
  console.log("  omitted:");
  for (const omitted of plan.omitted) {
    console.log(`    - ${omitted.id}: ${omitted.reason}`);
  }
}

function repositoryIdentity() {
  const head = git(["rev-parse", "HEAD"]);
  // The patch includes staged lockfiles and the Beads export, which exceed the 1 MiB default.
  const dirty = spawnSync("git", ["diff", "--binary", "HEAD"], {
    cwd: ROOT,
    encoding: null,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (dirty.error !== undefined || dirty.status !== 0) {
    throw dirty.error ?? new TestLaneFailure("cannot fingerprint the working tree");
  }
  const untracked = spawnSync(
    "git",
    ["ls-files", "--others", "--exclude-standard", "-z"],
    { cwd: ROOT, encoding: null, maxBuffer: 256 * 1024 * 1024 },
  );
  if (untracked.error !== undefined || untracked.status !== 0) {
    throw untracked.error ?? new TestLaneFailure("cannot fingerprint untracked source files");
  }
  const digest = crypto.createHash("sha256");
  digest.update("nextjshx-dirty-patch/v1\0");
  digest.update(dirty.stdout);
  for (const relativeBuffer of untracked.stdout.toString("utf8").split("\0").filter(Boolean)) {
    const absolute = path.join(ROOT, relativeBuffer);
    const status = fs.lstatSync(absolute);
    digest.update(`untracked\0${portable(relativeBuffer)}\0`);
    if (status.isSymbolicLink()) {
      digest.update(`symlink\0${fs.readlinkSync(absolute)}\0`);
    } else if (status.isFile()) {
      digest.update("file\0");
      digest.update(fs.readFileSync(absolute));
      digest.update("\0");
    } else {
      throw new TestLaneFailure(
        `untracked source is neither a regular file nor a symbolic link: ${portable(relativeBuffer)}`,
      );
    }
  }
  return {
    commit: head,
    dirtyPatch: digest.digest("hex"),
  };
}

/** Signal a whole process group; a group that is gone, or no longer ours, is no error. */
function signalGroup(pgid, signal) {
  try {
    process.kill(-pgid, signal);
  } catch {}
}

/**
 * Stops a lane at its timeout, or when the runner is told to stop. `exited`
 * resolves when the lane's process has exited. The runner sends SIGTERM to
 * the lane's process group and gives the lane up to LEFTOVER_GRACE_MS to
 * exit. Then it sends SIGKILL to the group and to every process that the
 * lane started, also to one in a group of its own (see process-tree.mjs).
 * Before nxhx-s8y.1.134 only the group got SIGKILL, 250 ms after the
 * SIGTERM: when cli.dev timed out while `nextjshx dev` ran in its own group,
 * dev and its Haxe compiler ran on.
 */
async function stopLane(child, exited) {
  if (process.platform === "win32") {
    if (child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    try {
      child.kill("SIGTERM");
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {}
    }
    return;
  }
  if (child.pid === undefined) {
    // The lane did not start.
    return;
  }
  await stopProcessTree(child, exited, {
    graceMs: LEFTOVER_GRACE_MS,
    group: true,
    label: "[test-loop] the lane",
  });
  // Also after npm has exited: another process of the lane would run on.
  signalGroup(child.pid, "SIGKILL");
}

// Each lane runs as the leader of its own process group, and every process
// that it starts joins that group unless it makes a group of its own. So a
// process of the group that still runs after the lane's npm process exited
// was left behind by the lane. Such a process ran for hours: `nextjshx dev`
// starts a Haxe compiler server, and an example script that sent SIGKILL to
// dev alone left that server behind, also after a run that passed
// (nxhx-s8y.1.130). A process that ends within LEFTOVER_SETTLE_MS of the lane
// is still ending, not left behind. The runner reads the process table every
// 100 ms and goes on as soon as the group is empty, so this bound costs a
// lane time only when it leaves a process. On a loaded host, a correct stop
// can take more than a second, so the bound is 10 s, not the 1 s that it was
// (nxhx-s8y.1.134). The runner stops the rest: SIGTERM, up to
// LEFTOVER_GRACE_MS, then SIGKILL.
export const LEFTOVER_SETTLE_MS = 10_000;
const LEFTOVER_GRACE_MS = 5_000;

/**
 * The live processes of process group `pgid`, from `ps`, or null when `ps`
 * cannot run. A zombie has ended and only waits for its parent, so it does
 * not count.
 */
function groupMembers(pgid) {
  const listed = spawnSync("ps", ["-ww", "-A", "-o", "pid=,pgid=,stat=,args="], {
    encoding: "utf8",
    timeout: 10_000,
    killSignal: "SIGKILL",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (listed.status !== 0) {
    return null;
  }
  const members = [];
  for (const line of listed.stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (match !== null && Number(match[2]) === pgid && !match[3].startsWith("Z")) {
      members.push({ pid: Number(match[1]), args: match[4] });
    }
  }
  return members;
}

/** Waits up to `waitMs` for the group to have no live process, and returns the processes that are left. */
async function membersAfter(pgid, waitMs) {
  const deadline = Date.now() + waitMs;
  let members = groupMembers(pgid);
  while (members !== null && members.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    members = groupMembers(pgid);
  }
  return members;
}

/**
 * Stops each process that the lane in process group `pgid` left running, and
 * returns their commands, with the repository folder and the home folder left
 * out (see describeCommand). When `ps` cannot run, it sends SIGKILL to the
 * group and names nothing.
 */
async function stopLeftoverProcesses(
  pgid,
  { settleMs = LEFTOVER_SETTLE_MS, graceMs = LEFTOVER_GRACE_MS } = {},
) {
  if (process.platform === "win32") {
    return [];
  }
  const left = await membersAfter(pgid, settleMs);
  if (left === null) {
    signalGroup(pgid, "SIGKILL");
    return [];
  }
  if (left.length === 0) {
    return [];
  }
  signalGroup(pgid, "SIGTERM");
  const stubborn = await membersAfter(pgid, graceMs);
  if (stubborn === null || stubborn.length > 0) {
    signalGroup(pgid, "SIGKILL");
    await membersAfter(pgid, graceMs);
  }
  return left.map((entry) => describeCommand(entry.args, ROOT));
}

// The lane processes that run now, each with a promise of its exit, so that
// a signal can stop them.
const runningChildren = new Map();

/**
 * Runs `command` as the leader of a new process group, stops the lane at
 * `timeoutSeconds` (see stopLane), and then stops each process of the group
 * that is left (see stopLeftoverProcesses). `leftovers` names those processes.
 */
export async function runProcess(command, args, timeoutSeconds, options = {}) {
  const started = performance.now();
  const child = spawn(command, args, {
    cwd: options.cwd ?? ROOT,
    env: { ...process.env, CI: process.env.CI ?? "1", NO_COLOR: process.env.NO_COLOR ?? "1", ...options.env },
    stdio: options.stdio ?? "inherit",
    detached: process.platform !== "win32",
  });
  const exit = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  // A stop waits for the exit only; the caller gets a spawn error below.
  const exited = exit.catch(() => undefined);
  runningChildren.set(child, exited);
  let timedOut = false;
  let stopping = null;
  const timer = setTimeout(() => {
    timedOut = true;
    // Handled at once: a failed stop must not end the runner before the
    // lane's exit, and the leftover check below still runs.
    stopping = stopLane(child, exited).catch((error) => {
      console.error(`[test-loop] the stop of the lane at its timeout failed: ${error.message}`);
    });
  }, timeoutSeconds * 1000);
  let result;
  try {
    result = await exit;
  } finally {
    clearTimeout(timer);
    runningChildren.delete(child);
  }
  // The stop at the timeout goes on after the lane's exit: it stops the
  // processes that the lane started.
  await stopping;
  const durationMs = Math.round(performance.now() - started);
  const leftovers = child.pid === undefined ? [] : await stopLeftoverProcesses(child.pid, options.leftovers);
  return {
    ...result,
    timedOut,
    leftovers,
    durationMs,
  };
}

/** The outcome of a lane from its process result, its leftover processes, and its undeclared writes. */
export function laneOutcome(execution, undeclaredWrites) {
  if (execution.timedOut) {
    return "timeout";
  }
  if (execution.code !== 0) {
    return execution.signal ? "signal" : "failed";
  }
  if (execution.leftovers.length > 0) {
    return "leftover-processes";
  }
  return undeclaredWrites.length > 0 ? "undeclared-writes" : "passed";
}

/** The error for a lane that left processes running: the lane, each command, and the fix. */
export function describeLeftoverProcesses(laneId, leftovers) {
  return (
    `${laneId} left ${leftovers.length} process(es) running after it ended. The runner stopped them:\n` +
    `${leftovers.map((command) => `  ${command}`).join("\n")}\n` +
    "Stop each process that the lane starts, with every process that it starts in turn, on success, on failure, " +
    "and on a signal: in a finally block, and in an exit handler (see scripts/testing/process-tree.mjs)."
  );
}

function runId() {
  const explicit = process.env.NEXTJSHX_TEST_RUN_ID;
  if (explicit) {
    return explicit.replace(/[^A-Za-z0-9._-]/g, "_");
  }
  return `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`;
}

async function runLane(lane, reasons, currentRunId, lockToken, allRoots) {
  const resultDirectory = path.join(RESULTS_ROOT, "results", currentRunId);
  fs.mkdirSync(resultDirectory, { recursive: true });
  const identity = repositoryIdentity();
  const marker = path.join(ROOT, "tools/cli/.tmp/.nextjshx-cli-build.json");
  const preparedBefore = fs.existsSync(marker);
  console.log(`\n[test-loop] ${lane.id}: ${lane.reproduction}`);
  const setupStarted = performance.now();
  // The runner writes its records between lanes, and they grow with each
  // run, so the check does not read them.
  const writeCheck = startWriteCheck(ROOT, [...lane.mutatingRoots, RUNNER_RECORDS]);
  const setupMs = Math.round(performance.now() - setupStarted);
  const execution = await runProcess("npm", ["run", lane.npmScript], lane.timeoutSeconds, {
    env: { [LOCK_TOKEN_VARIABLE]: lockToken },
  });
  // runProcess has stopped every process that the lane left, so none of
  // them writes after this check.
  const cleanupStarted = performance.now();
  const undeclaredWrites = writeCheck.finish();
  const cleanupMs = Math.round(performance.now() - cleanupStarted);
  const outcome = laneOutcome(execution, undeclaredWrites);
  const value = {
    // Version 2 dropped the `quarantine` field. Version 3 added
    // `undeclaredWrites`, the `undeclared-writes` outcome, and the time of
    // the write check as setup and cleanup. Version 4 added
    // `leftoverProcesses` and the `leftover-processes` outcome.
    schemaVersion: 4,
    runId: currentRunId,
    commit: identity.commit,
    dirtyPatch: identity.dirtyPatch,
    laneId: lane.id,
    selectedReason: reasons,
    environment: {
      node: process.versions.node,
      platform: process.platform,
      architecture: process.arch,
      declared: lane.environments,
    },
    profile: lane.environments.flatMap((environment) => environment.profile),
    bundler: lane.environments.flatMap((environment) => environment.bundler),
    mode: lane.mode,
    durationsMs: {
      setup: setupMs,
      execution: execution.durationMs,
      cleanup: cleanupMs,
    },
    outcome,
    undeclaredWrites,
    leftoverProcesses: execution.leftovers,
    exitCode: execution.code,
    signal: execution.signal,
    timeout: execution.timedOut,
    retryCount: 0,
    preparedArtifact: {
      required: lane.preparation.includes("cli-runtime") || lane.preparation.includes("cli-test"),
      presentBefore: preparedBefore,
      presentAfter: fs.existsSync(marker),
      verificationOwner: lane.preparation.includes("cli-runtime") || lane.preparation.includes("cli-test")
        ? "tools/cli/scripts/ensure-build.mjs"
        : null,
    },
    artifacts: lane.artifacts,
    reproduction: lane.reproduction,
  };
  const resultPath = path.join(resultDirectory, `${lane.id}.json`);
  fs.writeFileSync(resultPath, `${JSON.stringify(value, null, 2)}\n`);
  console.log(
    `[test-loop] ${lane.id}: ${outcome} in ${(execution.durationMs / 1000).toFixed(2)}s ` +
      `(write check ${((setupMs + cleanupMs) / 1000).toFixed(2)}s)`,
  );
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `- \`${lane.id}\`: **${outcome}** in ${(execution.durationMs / 1000).toFixed(2)}s — \`${lane.reproduction}\`\n`,
    );
  }
  if (outcome === "leftover-processes" && undeclaredWrites.length > 0) {
    console.error(`[test-loop] ${describeUndeclaredWrites(lane.id, undeclaredWrites, allRoots)}`);
  }
  if (outcome === "leftover-processes") {
    throw new TestLaneFailure(describeLeftoverProcesses(lane.id, execution.leftovers));
  }
  if (outcome === "undeclared-writes") {
    throw new TestLaneFailure(describeUndeclaredWrites(lane.id, undeclaredWrites, allRoots));
  }
  if (outcome !== "passed") {
    // The paths and processes can explain the failure, for example a lane
    // that stopped before it cleaned up.
    if (undeclaredWrites.length > 0) {
      console.error(`[test-loop] ${describeUndeclaredWrites(lane.id, undeclaredWrites, allRoots)}`);
    }
    if (execution.leftovers.length > 0) {
      console.error(`[test-loop] ${describeLeftoverProcesses(lane.id, execution.leftovers)}`);
    }
    throw new TestLaneFailure(`${lane.id} ${outcome}; reproduce with ${lane.reproduction}`);
  }
}

// npm writes this record of the installed tree on every install.
const INSTALL_RECORD = "node_modules/.package-lock.json";
// The fields that decide which package bytes npm installs at a location.
const INSTALL_IDENTITY = ["version", "resolved", "integrity", "link"];

function describePackage(entry) {
  return entry.link === true ? `a link to ${entry.resolved}` : (entry.version ?? "an unversioned package");
}

// Lists how the installed tree differs from package-lock.json. npm does not
// install an optional package for another platform, so a missing optional
// entry is not a difference.
export function installDrift(locked, installed) {
  const lockedPackages = locked.packages ?? {};
  const installedPackages = installed.packages ?? {};
  const drift = [];
  for (const [location, entry] of Object.entries(lockedPackages)) {
    const present = installedPackages[location];
    if (location === "" || (present === undefined && entry.optional === true)) {
      continue;
    }
    if (present === undefined) {
      drift.push(`${location} ${describePackage(entry)} is in package-lock.json but not in node_modules`);
      continue;
    }
    const field = INSTALL_IDENTITY.find((name) => present[name] !== entry[name]);
    if (field === undefined) {
      continue;
    }
    const installedAs = describePackage(present);
    const lockedAs = describePackage(entry);
    drift.push(
      installedAs === lockedAs
        ? `${location} ${lockedAs} has a different ${field} in node_modules than in package-lock.json`
        : `${location} is ${installedAs} in node_modules but ${lockedAs} in package-lock.json`,
    );
  }
  for (const [location, entry] of Object.entries(installedPackages)) {
    if (location !== "" && !Object.hasOwn(lockedPackages, location)) {
      drift.push(`${location} ${describePackage(entry)} is in node_modules but not in package-lock.json`);
    }
  }
  return drift;
}

// A merge, checkout, or rebase that changes package-lock.json does not
// reinstall the packages, so a lane later failed with an error such as
// "react installation drifted" (nxhx-s8y.1.9). Every lane that declares the
// locked-npm preparation passes this check first. It is one line, so a hook
// output shows the fix.
export function checkLockedInstall(root = ROOT) {
  const record = path.join(root, INSTALL_RECORD);
  if (!fs.existsSync(record)) {
    throw new TestLaneFailure(
      `${INSTALL_RECORD} is missing, so the locked npm packages are not installed in this checkout. Run npm ci, then try again.`,
    );
  }
  const drift = installDrift(readJson(path.join(root, "package-lock.json")), readJson(record));
  if (drift.length > 0) {
    const more = drift.length > 1 ? ` (and ${drift.length - 1} more)` : "";
    throw new TestLaneFailure(
      `node_modules does not match package-lock.json: ${drift[0]}${more}. Run npm ci in this checkout, then try again.`,
    );
  }
}

// Each lane lists in `mutatingRoots` the paths of the checkout that it
// writes. Nothing read that list, so it drifted (nxhx-s8y.1.120). Now the
// runner reads the checkout before and after each lane and fails when a path
// outside the list was added, changed, or removed (nxhx-s8y.1.122).
//
// It reads file metadata, not `git status --ignored`. Git status shows an
// ignored folder as one line, so it cannot see a write into an ignored folder
// that is already there, such as tools/cli/.tmp or .next, where most lanes
// write. With every ignored file listed, it shows names only, not changes.

// Paths that other programs own and change while a lane runs, from any
// session: Git's own data, the Beads database (bd and its hooks write it at
// any time), agent settings and worktrees, Caf's own state (Claude Code start
// hooks run caf, also when a session compacts its context), the pinned bd that
// `npm run beads:install-pinned` installs, and the clean-scan record that the
// Beads secret scan of pre-push and `npm run beads:push` writes. No lane
// writes them, so the check does not read them (nxhx-s8y.1.124,
// nxhx-s8y.1.149).
const UNCHECKED_PATHS = new Set([".git", ".beads", ".claude", ".caf", ".cache/beads-bin", ".cache/beads-gitleaks"]);
// The folders that hold an unchecked path, such as .cache. Such a folder can
// appear together with that path, so only its entries count.
const UNCHECKED_PARENTS = new Set(
  [...UNCHECKED_PATHS].flatMap((file) => {
    const parts = file.split("/");
    return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join("/"));
  }),
);
// The macOS Finder writes this file into each folder that a person opens.
const UNCHECKED_NAMES = new Set([".DS_Store"]);

function writeRootMatcher(mutatingRoots) {
  const patterns = mutatingRoots.map(compilePattern);
  return (relativePath) => patterns.some((pattern) => pattern.test(relativePath));
}

// A folder whose entries the check reads changes only through its entries,
// so its own size and times do not count.
function statSignature(stats, entriesRead) {
  const kind = stats.isDirectory() ? "d" : stats.isSymbolicLink() ? "l" : stats.isFile() ? "f" : "o";
  if (kind === "d" && entriesRead) {
    return `d:${stats.ino}:${stats.mode}`;
  }
  return `${kind}:${stats.ino}:${stats.mode}:${stats.size}:${stats.mtimeMs}`;
}

// Returns each checked path of the checkout with its metadata. The check does
// not read a path that the lane may write, the folders above, or a nested Git
// checkout, such as a worktree. In a node_modules folder it reads each
// package folder (so a new or removed package, or a new file at the top of a
// package, shows) and all of each dot-folder, such as .cache, but not the
// files in the packages: they are about 30,000 entries, which takes seconds
// per lane on a loaded host, and the lanes do not edit installed packages.
function snapshotCheckout(root, mayWrite) {
  const snapshot = new Map();
  // tree: read every entry. packages: a node_modules folder. scope: an
  // @scope folder of node_modules, which holds package folders.
  const readFolder = (relative, mode) => {
    let names;
    try {
      names = fs.readdirSync(relative === "" ? root : path.join(root, relative));
    } catch (error) {
      // A program removed the folder while the check read it.
      if (error.code === "ENOENT" || error.code === "ENOTDIR") {
        return;
      }
      throw error;
    }
    if (relative !== "" && names.includes(".git")) {
      return;
    }
    for (const name of names) {
      const child = relative === "" ? name : `${relative}/${name}`;
      if (UNCHECKED_PATHS.has(child) || UNCHECKED_NAMES.has(name) || mayWrite(child)) {
        continue;
      }
      let stats;
      try {
        stats = fs.lstatSync(path.join(root, child));
      } catch (error) {
        if (error.code === "ENOENT") {
          continue;
        }
        throw error;
      }
      let childMode = null;
      if (stats.isDirectory()) {
        if (name === "node_modules") {
          childMode = "packages";
        } else if (mode === "tree") {
          childMode = "tree";
        } else if (mode === "packages" && name.startsWith(".")) {
          childMode = "tree";
        } else if (mode === "packages" && name.startsWith("@")) {
          childMode = "scope";
        }
      }
      if (!(stats.isDirectory() && UNCHECKED_PARENTS.has(child))) {
        snapshot.set(child, statSignature(stats, childMode !== null));
      }
      if (childMode !== null) {
        readFolder(child, childMode);
      }
    }
  };
  readFolder("", "tree");
  return snapshot;
}

function hasChangedAncestor(changeKeys, change, file) {
  for (let index = file.lastIndexOf("/"); index > 0; index = file.lastIndexOf("/", index - 1)) {
    if (changeKeys.has(`${change}\0${file.slice(0, index)}`)) {
      return true;
    }
  }
  return false;
}

// Lists the paths that differ between two snapshots, sorted by path. An added
// or removed folder stands for everything in it.
function compareSnapshots(before, after) {
  const changes = [];
  for (const [file, signature] of after) {
    const previous = before.get(file);
    if (previous === undefined) {
      changes.push({ change: "added", path: file });
    } else if (previous !== signature) {
      changes.push({ change: "changed", path: file });
    }
  }
  for (const file of before.keys()) {
    if (!after.has(file)) {
      changes.push({ change: "removed", path: file });
    }
  }
  const changeKeys = new Set(changes.map(({ change, path: file }) => `${change}\0${file}`));
  return changes
    .filter(({ change, path: file }) => change === "changed" || !hasChangedAncestor(changeKeys, change, file))
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
}

// Reads the checkout now; finish() reads it again and returns the paths
// outside mutatingRoots that changed in between.
export function startWriteCheck(root, mutatingRoots) {
  const mayWrite = writeRootMatcher(mutatingRoots);
  const before = snapshotCheckout(root, mayWrite);
  return { finish: () => compareSnapshots(before, snapshotCheckout(root, mayWrite)) };
}

const LISTED_WRITES = 20;
const UNLISTED_MARK = "[no lane lists this path]";

// The check cannot tell which program wrote a path, so a path that a person,
// an editor, or an agent changes while a lane runs fails the lane, also in
// pre-commit. That stays a failure, not a warning (nxhx-s8y.1.124): such a
// path is mostly a source file that the lane reads, so the lane may have read
// a half-changed checkout; and for a lane outside the harness group, which CI
// runs without the runner, this check is the only one. The message marks each
// path that no lane lists in `allRoots`: another program may have changed it,
// or the lane writes it and its list misses it, as with the folder that the
// D8 fixtures test made at the repository root. A second run tells them apart.
export function describeUndeclaredWrites(laneId, writes, allRoots) {
  const listed = writeRootMatcher(allRoots);
  const isListed = (file) => {
    for (let end = file.length; end > 0; end = file.lastIndexOf("/", end - 1)) {
      if (listed(file.slice(0, end))) {
        return true;
      }
    }
    return false;
  };
  const lines = writes
    .slice(0, LISTED_WRITES)
    .map(({ change, path: file }) => `  ${change.padEnd(7)} ${file}${isListed(file) ? "" : `  ${UNLISTED_MARK}`}`);
  if (writes.length > LISTED_WRITES) {
    lines.push(`  ... and ${writes.length - LISTED_WRITES} more`);
  }
  const unlisted = writes.filter(({ path: file }) => !isListed(file)).length;
  const otherWriter =
    unlisted === 0
      ? "If another program changed a path while the lane ran, run the lane again."
      : `No lane lists ${unlisted} of these paths. Either the lane writes them, or a person, an editor, or another ` +
        "program changed them while the lane ran, and the lane may have read a half-changed checkout. Run the lane " +
        "again when nothing else writes in this checkout: a path that comes back is the lane's. In CI nothing else " +
        "writes, so there the lane wrote them.";
  return (
    `${laneId} changed ${writes.length} path(s) outside its mutatingRoots in config/test-lanes.json:\n` +
    `${lines.join("\n")}\n` +
    `List each path, or a folder that holds it, in the lane's mutatingRoots, or stop the lane from writing it. ${otherWriter}`
  );
}

// While a runner command runs lanes, it holds one lock per checkout, so a
// second command in the same checkout waits (nxhx-s8y.1.122). Every lane
// takes it, also a lane that writes nothing: its write check needs the
// checkout to itself, or it would report the writes of the other command.
// The lock is a file in the Git folder of the checkout, which is a different
// folder for each worktree, so each worktree has its own lock. The file is
// made complete and then linked into place, so it appears in one step.

// A runner command that a lane of the lock holder starts gets the holder's
// token in this variable and does not wait for its own parent.
const LOCK_TOKEN_VARIABLE = "NEXTJSHX_TEST_LANE_LOCK";

function readLockHolder(lockPath) {
  let text;
  try {
    text = fs.readFileSync(lockPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    return { unreadable: true };
  }
}

// A lock record holds when its runner started, so that a later process that
// gets the same pid does not keep a dead lock for the whole wait
// (nxhx-s8y.1.124). This is processStartTime of
// tools/cli/src/process-identity.ts, without the CLI's process table. The
// runner cannot import that file: it is TypeScript that only the CLI build
// compiles, and the runner is plain JavaScript that must run right after
// `npm ci`, also before it prepares that build for a lane. The two need not
// give the same text, because only the runner reads its lock.
//
// The result is text that only the same process gives, or null when this
// platform does not report it. Linux reads the boot ID and the start time in
// clock ticks from /proc. macOS and other Unix systems ask the system ps, from
// /bin or /usr/bin and never from PATH, for the start time to the second, in
// the C locale and UTC so that each process gets the same text. A macOS
// sandbox refuses to start ps, so there the result is null. A Linux host that
// hides its boot ID gives null too: another runner may read the ID, and a
// stand-in text would make a live lock look dead to it (nxhx-s8y.1.148).
function processStartTime(pid) {
  if (process.platform === "linux") {
    let stat;
    let bootId;
    try {
      stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      bootId = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    } catch {
      return null;
    }
    // The command name in field 2 may hold spaces and parentheses, so count
    // the fields after its closing parenthesis. Field 22 is the start time.
    const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    return bootId !== "" && ticks !== undefined && /^[0-9]+$/.test(ticks) ? `linux:${bootId}:${ticks}` : null;
  }
  const ps = process.platform === "win32" ? undefined : ["/bin/ps", "/usr/bin/ps"].find((file) => fs.existsSync(file));
  if (ps === undefined) {
    return null;
  }
  const result = spawnSync(ps, ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    env: { PATH: "/bin:/usr/bin", LC_ALL: "C", TZ: "UTC0" },
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 5_000,
  });
  const started = result.error === undefined && result.status === 0 ? result.stdout.trim().replace(/\s+/g, " ") : "";
  return started === "" ? null : `ps:${started}`;
}

// EPERM means that the process runs, as another user.
function processRuns(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

// True only when the runner of a lock provably no longer runs: no process
// has its pid, or the process with its pid started at another time. Only a
// runner on this host can be checked. A record without a start time, from a
// host that refuses ps or hides its boot ID, or from before nxhx-s8y.1.124,
// counts as live while its pid runs.
function holderIsGone(holder) {
  if (holder.unreadable || holder.host !== os.hostname() || !Number.isInteger(holder.pid)) {
    return false;
  }
  if (!processRuns(holder.pid)) {
    return true;
  }
  if (typeof holder.startTime !== "string") {
    return false;
  }
  const started = processStartTime(holder.pid);
  // With no start time, the process may have ended since the first look.
  return started === null ? !processRuns(holder.pid) : started !== holder.startTime;
}

function describeHolder(holder) {
  if (holder.unreadable) {
    return "a runner whose lock file cannot be read";
  }
  const lane = holder.lane === undefined ? "" : `, running lane ${holder.lane} since ${holder.laneStartedAt}`;
  return `pid ${holder.pid} on ${holder.host} (${holder.command}), since ${holder.startedAt}${lane}`;
}

function writeAtomically(target, text) {
  const staged = `${target}.${crypto.randomUUID()}`;
  fs.writeFileSync(staged, text);
  fs.renameSync(staged, target);
}

// `hook` names the Git hook that runs this command, if one does; it changes
// only the advice in the messages.
export async function acquireCheckoutLock({
  lockPath,
  command,
  waitSeconds,
  hook,
  pollMilliseconds = 1000,
  inheritedToken = process.env[LOCK_TOKEN_VARIABLE],
  log = (line) => console.log(line),
}) {
  if (inheritedToken !== undefined && readLockHolder(lockPath)?.token === inheritedToken) {
    return { token: inheritedToken, reentrant: true, setLane() {}, release() {} };
  }
  const token = crypto.randomUUID();
  const owner = {
    token,
    pid: process.pid,
    startTime: processStartTime(process.pid),
    host: os.hostname(),
    command,
    startedAt: new Date().toISOString(),
  };
  const staged = `${lockPath}.${token}`;
  fs.writeFileSync(staged, `${JSON.stringify(owner)}\n`);
  try {
    const started = Date.now();
    let noticeAt = -Infinity;
    for (;;) {
      try {
        fs.linkSync(staged, lockPath);
        break;
      } catch (error) {
        if (error.code !== "EEXIST") {
          throw error;
        }
      }
      const holder = readLockHolder(lockPath);
      if (holder === null) {
        continue;
      }
      if (holderIsGone(holder)) {
        // Read it again first, so that a lock that another waiter has just
        // taken stays. Two waiters that both find the same stale lock in the
        // same instant are not fully excluded; that needs a crashed runner too.
        if (readLockHolder(lockPath)?.token === holder.token) {
          fs.rmSync(lockPath, { force: true });
          log(`[test-loop] removed the lane lock of pid ${holder.pid}: that runner no longer runs`);
        }
        continue;
      }
      if (Date.now() - started >= waitSeconds * 1000) {
        const advice =
          hook === undefined
            ? "Wait until it ends, stop it, or run this command in a second worktree."
            : `The ${hook} hook waits only ${waitSeconds}s. Try again when that command has ended, or stop it.`;
        throw new TestLaneFailure(
          `another runner command still runs lanes in this checkout after ${waitSeconds}s: ${describeHolder(holder)}. ` +
            `${advice} Lock: ${lockPath}`,
        );
      }
      if (Date.now() - noticeAt >= 60_000) {
        noticeAt = Date.now();
        const advice =
          hook === undefined
            ? `Waiting up to ${waitSeconds}s; or stop that command, or use a second worktree.`
            : `The ${hook} hook waits up to ${waitSeconds}s; or stop that command.`;
        log(
          `[test-loop] waiting: another runner command runs lanes in this checkout: ${describeHolder(holder)}. ` +
            `Lanes of one checkout run one at a time, because each lane's write check needs the checkout to itself. ${advice}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, pollMilliseconds));
    }
  } finally {
    fs.rmSync(staged, { force: true });
  }
  const release = () => {
    process.removeListener("exit", release);
    if (readLockHolder(lockPath)?.token === token) {
      fs.rmSync(lockPath, { force: true });
    }
  };
  process.on("exit", release);
  return {
    token,
    reentrant: false,
    setLane(laneId) {
      writeAtomically(lockPath, `${JSON.stringify({ ...owner, lane: laneId, laneStartedAt: new Date().toISOString() })}\n`);
    },
    release,
  };
}

// Stops the running lanes and releases the lock when the runner is told to
// stop. Without this, Ctrl-C ended the runner but not the lane, which runs in
// its own process group, and the lane went on writing.
function stopOnSignals(lock) {
  const handlers = new Map();
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    const handler = async () => {
      await Promise.all([...runningChildren].map(([child, exited]) => stopLane(child, exited)));
      lock.release();
      process.exit(128 + os.constants.signals[signal]);
    };
    handlers.set(signal, handler);
    process.once(signal, handler);
  }
  return () => {
    for (const [signal, handler] of handlers) {
      process.removeListener(signal, handler);
    }
  };
}

// The hooks in scripts/hooks set this variable to their name before they run
// lanes. Nothing else tells the runner that a hook runs it: pre-push runs
// `npm run test:smoke` like a person, and the `--hook` of pre-commit only
// picks the hook lanes.
const GIT_HOOK_VARIABLE = "NEXTJSHX_GIT_HOOK";
const HOOK_LOCK_WAIT_SECONDS = 60;

// A second runner command waits as long as the longest lane may run. The
// runner stops a lane at its timeout, so a longer wait means that the other
// command runs many lanes, and the person had better know. In a Git hook it
// waits only a minute: a commit or a push must not hang for half an hour
// behind a command in another terminal (nxhx-s8y.1.124). The message then
// names that command.
export function lockWait(manifest, environment = process.env) {
  const hook = environment[GIT_HOOK_VARIABLE] || undefined;
  return {
    hook,
    seconds: hook === undefined ? Math.max(...manifest.lanes.map((lane) => lane.timeoutSeconds)) : HOOK_LOCK_WAIT_SECONDS,
  };
}

async function runLanes(entries, manifest) {
  if (entries.some(({ lane }) => lane.preparation.includes("locked-npm"))) {
    checkLockedInstall();
  }
  if (entries.length === 0) {
    return;
  }
  const wait = lockWait(manifest);
  const lock = await acquireCheckoutLock({
    // The Git folder of this checkout: each worktree has its own.
    lockPath: path.join(git(["rev-parse", "--absolute-git-dir"]), "nextjshx-test-lanes.lock"),
    command: [path.basename(process.argv[1] ?? "test-lanes.mjs"), ...process.argv.slice(2)].join(" "),
    waitSeconds: wait.seconds,
    hook: wait.hook,
  });
  const removeSignalHandlers = stopOnSignals(lock);
  const allRoots = manifest.lanes.flatMap((lane) => lane.mutatingRoots);
  try {
    const currentRunId = runId();
    for (const entry of entries) {
      lock.setLane(entry.lane.id);
      await runLane(entry.lane, entry.reasons, currentRunId, lock.token, allRoots);
    }
  } finally {
    removeSignalHandlers();
    lock.release();
  }
}

function byGroup(manifest, group) {
  return manifest.lanes
    .filter((lane) => lane.groups.includes(group))
    .map((lane) => ({ lane, reasons: [`declared ${group} group`] }));
}

async function selfTest(manifest) {
  const ordinaryDocs = selectLanes(manifest, ["docs/getting-started.md"]);
  if (ordinaryDocs.fullExpansion || ordinaryDocs.unmatched.length > 0) {
    throw new TestLaneFailure("ordinary documentation did not stay on its declared fast path");
  }
  // Full validation runs every lane, or the selected lane that covers it.
  const unknown = selectLanes(manifest, ["unowned/new-surface.bin"]);
  const ran = new Set(unknown.selectedLanes.map(({ lane }) => lane.id));
  if (
    !unknown.fullExpansion ||
    manifest.lanes.some((lane) => !lane.ownPathsOnly && !ran.has(lane.id) && !ran.has(lane.coveredBy))
  ) {
    throw new TestLaneFailure("unknown paths did not fail safe to full validation");
  }
  if (manifest.lanes.some((lane) => lane.ownPathsOnly && ran.has(lane.id))) {
    throw new TestLaneFailure("a full expansion selected an ownPathsOnly lane");
  }
  const failure = await runProcess(process.execPath, ["-e", "process.exit(7)"], 5, {
    stdio: "ignore",
  });
  if (failure.code !== 7 || failure.timedOut) {
    throw new TestLaneFailure("deliberate child failure did not propagate its nonzero status");
  }
  const timeout = await runProcess(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    0.05,
    { stdio: "ignore" },
  );
  if (!timeout.timedOut || timeout.code === 0) {
    throw new TestLaneFailure("deliberate child timeout did not terminate and classify the process");
  }
  await leftoverSelfTest();
  await ownGroupTimeoutSelfTest();
  // A child process that writes inside and outside its roots: the check must
  // report exactly the write outside.
  const checkout = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-write-check-"));
  try {
    const check = startWriteCheck(checkout, ["declared"]);
    const writer = await runProcess(
      process.execPath,
      ["-e", "const fs = require('fs'); fs.mkdirSync('declared'); fs.writeFileSync('declared/a', ''); fs.writeFileSync('undeclared', '');"],
      30,
      { stdio: "ignore", cwd: checkout },
    );
    const writes = check.finish();
    if (writer.code !== 0 || JSON.stringify(writes) !== JSON.stringify([{ change: "added", path: "undeclared" }])) {
      throw new TestLaneFailure(`the write check did not report exactly the undeclared write: ${JSON.stringify(writes)}`);
    }
  } finally {
    fs.rmSync(checkout, { recursive: true, force: true });
  }
  console.log(
    "[test-loop] self-test: selector expansion, nonzero propagation, timeout cleanup, leftover processes, and the write check passed",
  );
}

// A lane that passes but leaves a child running, as an example script that
// sent SIGKILL to `nextjshx dev` alone left its Haxe server (nxhx-s8y.1.130).
// The child ignores SIGTERM. The lane must fail, name the child without a
// machine path, and leave nothing running. A child that ends 1.5 s after its
// lane, as a slow but correct stop on a loaded host does, is still ending:
// that lane passes (nxhx-s8y.1.134; the runner waited only 1 s before).
async function leftoverSelfTest() {
  if (process.platform === "win32") {
    return;
  }
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-leftover-"));
  const pidFile = path.join(folder, "pid");
  const laneThatStarts = (child, tag) => [
    "-e",
    `const { spawn } = require("node:child_process");
     const child = spawn(process.execPath, ["-e", ${JSON.stringify(child)}, ${JSON.stringify(tag)}], { stdio: "ignore" });
     require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
     child.unref();`,
  ];
  try {
    const slowStop = await runProcess(
      process.execPath,
      laneThatStarts("setTimeout(() => {}, 1500)", "nextjshx-slow-stop-self-test"),
      30,
      { stdio: "ignore" },
    );
    if (laneOutcome(slowStop, []) !== "passed" || slowStop.leftovers.length !== 0) {
      throw new TestLaneFailure(
        `a lane whose child ended 1.5 s after it did not pass: ${JSON.stringify(slowStop)}`,
      );
    }
    // The settle bound is not what this check is about, so it is short here.
    const lane = await runProcess(
      process.execPath,
      laneThatStarts(
        "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)",
        "nextjshx-leftover-self-test",
      ),
      30,
      { stdio: "ignore", leftovers: { settleMs: 1_000, graceMs: 1_000 } },
    );
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    const message = describeLeftoverProcesses("demo.lane", lane.leftovers);
    if (
      laneOutcome(lane, []) !== "leftover-processes" ||
      lane.leftovers.length !== 1 ||
      !lane.leftovers[0].startsWith("node -e ") ||
      !lane.leftovers[0].endsWith(" nextjshx-leftover-self-test") ||
      message.includes(ROOT) ||
      message.includes(os.homedir())
    ) {
      throw new TestLaneFailure(`a lane that left a child running did not fail with its command: ${JSON.stringify(lane)}`);
    }
    // A killed child is gone once init has reaped it.
    const deadline = Date.now() + 5_000;
    while (processRuns(pid)) {
      if (Date.now() > deadline) {
        throw new TestLaneFailure("the child that a lane left running still runs after the lane");
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

// A lane that times out while a process that it started in a group of its
// own runs, as cli.dev starts `nextjshx dev`, which starts the shared Haxe
// compiler. The stand-in for dev ignores SIGTERM. Before nxhx-s8y.1.134, the
// runner signalled only the lane's group, so both ran on.
async function ownGroupTimeoutSelfTest() {
  if (process.platform === "win32") {
    return;
  }
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-own-group-"));
  const pidFile = path.join(folder, "pids");
  // The pid file comes through the environment, so the commands that the
  // runner prints hold no machine path.
  const dev =
    'const haxe = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "nextjshx-own-group-haxe-self-test"], { stdio: "ignore" }); ' +
    'require("node:fs").writeFileSync(process.env.NEXTJSHX_SELF_TEST_PIDS, JSON.stringify([process.pid, haxe.pid])); ' +
    'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);';
  let pids = [];
  try {
    const lane = await runProcess(
      process.execPath,
      [
        "-e",
        `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(dev)}, "nextjshx-own-group-dev-self-test"], { stdio: "ignore", detached: true }).unref();
         setInterval(() => {}, 1000);`,
      ],
      3,
      { stdio: "ignore", env: { NEXTJSHX_SELF_TEST_PIDS: pidFile }, leftovers: { settleMs: 500 } },
    );
    if (!fs.existsSync(pidFile)) {
      throw new TestLaneFailure("the own-group self-test lane did not start its processes before its timeout");
    }
    pids = JSON.parse(fs.readFileSync(pidFile, "utf8"));
    if (laneOutcome(lane, []) !== "timeout") {
      throw new TestLaneFailure(`the own-group self-test lane did not time out: ${JSON.stringify(lane)}`);
    }
    // A killed process is gone once init has reaped it.
    const deadline = Date.now() + 5_000;
    while (pids.some(processRuns)) {
      if (Date.now() > deadline) {
        throw new TestLaneFailure(
          "a process that a lane started in a group of its own, or its child, still runs after the lane timed out",
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } finally {
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

function parseOption(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function main() {
  const command = process.argv[2] ?? "validate";
  const args = process.argv.slice(3);
  const manifest = loadManifest();
  if (command === "validate") {
    console.log(
      `[test-loop] manifest: OK: ${manifest.lanes.length} lanes, each run in CI`,
    );
    return;
  }
  if (command === "self-test") {
    await selfTest(manifest);
    return;
  }
  if (command === "check-staged") {
    const staged = changedPathsFromArguments(["--staged"]);
    const partial = staged.filter((changedPath) => {
      const hookOwned = manifest.lanes.some(
        (lane) => lane.hook && laneMatchesPath(lane, changedPath),
      );
      const unknown = !manifest.lanes.some((lane) => laneMatchesPath(lane, changedPath));
      return (hookOwned || unknown) && hasUnstagedChanges(changedPath);
    });
    if (partial.length > 0) {
      throw new TestLaneFailure(
        `hook-owned files are only partially staged: ${partial.join(", ")}. Stage each complete file so validation sees the bytes being committed.`,
      );
    }
    console.log(`[test-loop] staged ownership: OK: ${staged.length} staged path(s)`);
    return;
  }
  if (command === "explain" || command === "changed") {
    const selection = selectLanes(manifest, changedPathsFromArguments(args));
    const hookOnly = args.includes("--hook");
    const plan = planValue(selection, hookOnly);
    const output = parseOption(args, "--output");
    if (output) {
      const absolute = path.resolve(ROOT, output);
      if (!portable(path.relative(ROOT, absolute)).startsWith(".nextjshx/testing/")) {
        throw new TestLaneFailure("--output must stay under .nextjshx/testing/");
      }
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, `${JSON.stringify(plan, null, 2)}\n`);
    }
    if (args.includes("--json")) {
      console.log(JSON.stringify(plan, null, 2));
    } else {
      printPlan(plan);
    }
    if (command === "changed") {
      const executable = selection.selectedLanes.filter(({ lane }) => !hookOnly || lane.hook);
      await runLanes(executable, manifest);
    }
    return;
  }
  if (command === "focused") {
    const id = parseOption(args, "--id");
    const lane = manifest.lanes.find((candidate) => candidate.id === id);
    if (!lane) {
      throw new TestLaneFailure(`unknown focused lane ${JSON.stringify(id)}`);
    }
    await runLanes([{ lane, reasons: ["explicit focused lane"] }], manifest);
    return;
  }
  if (command === "smoke" || command === "harness") {
    await runLanes(byGroup(manifest, command), manifest);
    return;
  }
  if (command === "pre-push") {
    const changed = pushedPaths(fs.readFileSync(0, "utf8"));
    const entries = prePushLanes(manifest, changed);
    console.log(
      `[test-loop] pre-push: the pushed commits change ${changed.length} path(s); ` +
        (entries.length === 0
          ? "no ownPathsOnly lane owns one"
          : `running ${entries.map(({ lane }) => lane.id).join(", ")}`),
    );
    await runLanes(entries, manifest);
    return;
  }
  throw new TestLaneFailure(
    `unknown command ${JSON.stringify(command)}; expected validate, self-test, check-staged, explain, focused, changed, smoke, harness, or pre-push`,
  );
}

if (process.argv[1] === SELF) {
  main().catch((error) => {
    console.error(`[test-loop] ERROR: ${error.message}`);
    process.exitCode = 1;
  });
}
