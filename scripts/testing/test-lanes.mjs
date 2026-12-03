#!/usr/bin/env node

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import Ajv2020 from "ajv/dist/2020.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MANIFEST_PATH = path.join(ROOT, "config/test-lanes.json");
const SCHEMA_PATH = path.join(ROOT, "schemas/test-lanes.schema.json");
const RESULTS_ROOT = path.join(ROOT, ".nextjshx/testing");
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

function formatAjvErrors(errors) {
  return (errors ?? [])
    .map((error) => `${error.instancePath || "/"} ${error.message}`)
    .join("; ");
}

function sameMembers(left, right) {
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return sortedLeft.length === sortedRight.length &&
    sortedLeft.every((value, index) => value === sortedRight[index]);
}

function requireSameMembers(actual, expected, label) {
  if (!sameMembers(actual, expected)) {
    throw new TestLaneFailure(
      `${label} must match exactly; expected ${[...expected].sort().join(", ") || "none"}, got ${[...actual].sort().join(", ") || "none"}`,
    );
  }
}

function laneOwnsProfile(lane, profile, stableVersions) {
  if (profile === "repository-internal") {
    return true;
  }
  if (profile === "typescript/optimized") {
    return lane.environments.some((environment) => environment.profile.includes(profile));
  }
  if (profile === "node/turbopack" || profile === "node/webpack") {
    return lane.environments.some((environment) => environment.bundler.includes(profile.slice(5)));
  }
  if (profile.startsWith("node-")) {
    const version = profile.slice(5);
    return stableVersions.node.includes(version) &&
      lane.environments.some((environment) => environment.node.includes(version));
  }
  if (profile === "turbopack" || profile === "webpack") {
    return stableVersions.bundlers.includes(profile) &&
      lane.environments.some((environment) => environment.bundler.includes(profile));
  }
  if (profile === "chromium/production") {
    return lane.evidence.includes("browser");
  }
  if (profile === "react-19") {
    return stableVersions.react.startsWith("19.") &&
      lane.evidence.some((evidence) => ["react-lint", "runtime", "browser"].includes(evidence));
  }
  if (profile === "next-app-router") {
    return stableVersions.next.length > 0 &&
      lane.evidence.some((evidence) => ["next-build", "runtime", "browser"].includes(evidence));
  }
  return false;
}

export function validateManifestValue(
  manifest,
  packageValue = readJson(PACKAGE_PATH),
  workflowSource = readText(WORKFLOW_PATH),
) {
  const schema = readJson(SCHEMA_PATH);
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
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
  const scripts = packageValue.scripts ?? {};
  for (const lane of manifest.lanes) {
    if (!(lane.npmScript in scripts)) {
      throw new TestLaneFailure(`${lane.id} references missing npm script ${lane.npmScript}`);
    }
    if (!lane.reproduction.startsWith(`npm run ${lane.npmScript}`)) {
      throw new TestLaneFailure(`${lane.id} reproduction must invoke npm run ${lane.npmScript}`);
    }
    for (const dependent of lane.reverseDependencies) {
      if (!idSet.has(dependent)) {
        throw new TestLaneFailure(`${lane.id} references unknown reverse dependency ${dependent}`);
      }
    }
    for (const pattern of lane.paths) {
      compilePattern(pattern);
    }
    if (lane.quarantine !== null && lane.claimStatus === "required") {
      throw new TestLaneFailure(`${lane.id} is quarantined and cannot supply a required claim`);
    }
  }

  const surfaceIds = manifest.productSurfaces.map((surface) => surface.id);
  const declaredExampleIds = manifest.examples.map((example) => example.id);
  if (new Set(surfaceIds).size !== surfaceIds.length) {
    throw new TestLaneFailure("product-surface IDs must be unique");
  }
  const lanesWithSurface = new Set();
  for (const surface of manifest.productSurfaces) {
    const layerOwners = [
      ...surface.focusedOwners,
      ...surface.verticalIntegrationOwners,
      ...surface.realRuntimeOrSystemOwners,
      ...surface.browserE2EOwners,
    ];
    for (const laneId of surface.laneIds) {
      if (!idSet.has(laneId)) {
        throw new TestLaneFailure(`${surface.id} references unknown lane ${laneId}`);
      }
      const lane = manifest.lanes.find((candidate) => candidate.id === laneId);
      if (!lane.surfaceIds.includes(surface.id)) {
        throw new TestLaneFailure(
          `${surface.id} borrows ${laneId}, but that lane does not name the surface as an owner`,
        );
      }
      lanesWithSurface.add(laneId);
    }
    if (new Set(layerOwners).size !== layerOwners.length) {
      throw new TestLaneFailure(`${surface.id} assigns one lane to more than one evidence layer`);
    }
    requireSameMembers(layerOwners, surface.laneIds, `${surface.id} layer owners`);
    const evidenceKinds = surface.evidenceOwners.map((owner) => owner.evidence);
    requireSameMembers(evidenceKinds, surface.requiredEvidence, `${surface.id} evidence owners`);
    for (const owner of surface.evidenceOwners) {
      for (const laneId of owner.laneIds) {
        if (!surface.laneIds.includes(laneId)) {
          throw new TestLaneFailure(`${surface.id} assigns ${owner.evidence} to undeclared lane ${laneId}`);
        }
        const lane = manifest.lanes.find((candidate) => candidate.id === laneId);
        if (!lane.evidence.includes(owner.evidence)) {
          throw new TestLaneFailure(`${surface.id} assigns ${owner.evidence} to ${laneId}, which does not execute it`);
        }
      }
    }
    for (const profile of surface.testedProfiles) {
      if (!surface.supportedProfiles.includes(profile)) {
        throw new TestLaneFailure(`${surface.id} tests undeclared profile ${profile}`);
      }
    }
    const profileKinds = surface.profileOwners.map((owner) => owner.profile);
    requireSameMembers(profileKinds, surface.testedProfiles, `${surface.id} profile owners`);
    for (const owner of surface.profileOwners) {
      for (const laneId of owner.laneIds) {
        if (!surface.laneIds.includes(laneId)) {
          throw new TestLaneFailure(`${surface.id} assigns profile ${owner.profile} to undeclared lane ${laneId}`);
        }
        const lane = manifest.lanes.find((candidate) => candidate.id === laneId);
        if (!laneOwnsProfile(lane, owner.profile, stable.versions)) {
          throw new TestLaneFailure(`${surface.id} assigns profile ${owner.profile} to ${laneId}, which does not execute that cell`);
        }
      }
    }
    const expectedQuarantines = surface.laneIds.filter(
      (laneId) => manifest.lanes.find((candidate) => candidate.id === laneId).quarantine !== null,
    );
    requireSameMembers(surface.quarantines, expectedQuarantines, `${surface.id} quarantines`);
  }
  const unscoredLanes = ids.filter((id) => !lanesWithSurface.has(id));
  if (unscoredLanes.length > 0) {
    throw new TestLaneFailure(
      `test lanes have no product-surface scorecard: ${unscoredLanes.join(", ")}`,
    );
  }

  const exampleIds = declaredExampleIds;
  const examplePaths = manifest.examples.map((example) => example.path);
  if (new Set(exampleIds).size !== exampleIds.length) {
    throw new TestLaneFailure("example IDs must be unique");
  }
  if (new Set(examplePaths).size !== examplePaths.length) {
    throw new TestLaneFailure("example paths must be unique");
  }
  for (const example of manifest.examples) {
    for (const laneId of example.laneIds) {
      if (!idSet.has(laneId)) {
        throw new TestLaneFailure(`${example.id} references unknown lane ${laneId}`);
      }
      const lane = manifest.lanes.find((candidate) => candidate.id === laneId);
      if (!lane.exampleIds.includes(example.id)) {
        throw new TestLaneFailure(
          `${example.id} borrows ${laneId}, but that lane does not name the example as an owner`,
        );
      }
    }
    const evidenceKinds = example.evidenceOwners.map((owner) => owner.evidence);
    requireSameMembers(evidenceKinds, example.advertisedEvidence, `${example.id} evidence owners`);
    for (const owner of example.evidenceOwners) {
      for (const laneId of owner.laneIds) {
        if (!example.laneIds.includes(laneId)) {
          throw new TestLaneFailure(`${example.id} assigns ${owner.evidence} to undeclared lane ${laneId}`);
        }
        const lane = manifest.lanes.find((candidate) => candidate.id === laneId);
        if (!lane.evidence.includes(owner.evidence)) {
          throw new TestLaneFailure(`${example.id} assigns ${owner.evidence} to ${laneId}, which does not execute it`);
        }
      }
    }
    if (example.tier === "flagship-application") {
      for (const evidence of ["next-build", "runtime", "browser"]) {
        if (!example.advertisedEvidence.includes(evidence)) {
          throw new TestLaneFailure(`${example.id} flagship tier must advertise ${evidence}`);
        }
      }
    }
    if (
      example.tier === "compile-only-snippet" &&
      example.advertisedEvidence.some((evidence) => ["next-build", "runtime", "browser"].includes(evidence))
    ) {
      throw new TestLaneFailure(`${example.id} compile-only tier cannot advertise runtime evidence`);
    }
  }

  for (const lane of manifest.lanes) {
    for (const surfaceId of lane.surfaceIds) {
      const surface = manifest.productSurfaces.find((candidate) => candidate.id === surfaceId);
      if (surface === undefined || !surface.laneIds.includes(lane.id)) {
        throw new TestLaneFailure(`${lane.id} names unreciprocated product surface ${surfaceId}`);
      }
    }
    for (const exampleId of lane.exampleIds) {
      const example = manifest.examples.find((candidate) => candidate.id === exampleId);
      if (example === undefined || !example.laneIds.includes(lane.id)) {
        throw new TestLaneFailure(`${lane.id} names unreciprocated example ${exampleId}`);
      }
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
  if (matrixLane.claimStatus !== "required" || !matrixLane.groups.includes("release")) {
    throw new TestLaneFailure("fixture.stable.matrix must remain required release evidence");
  }

  for (const workspace of packageValue.workspaces ?? []) {
    if (!workspace.startsWith("examples/")) {
      continue;
    }
    if (!manifest.lanes.some((lane) => lane.paths.some((pattern) => pattern.startsWith(`${workspace}/`)))) {
      throw new TestLaneFailure(`maintained workspace ${workspace} has no test-lane owner`);
    }
    if (!examplePaths.includes(workspace)) {
      throw new TestLaneFailure(`maintained workspace ${workspace} has no declared example tier`);
    }
  }
  for (const surface of manifest.productSurfaces) {
    for (const exampleId of surface.examples) {
      if (!declaredExampleIds.includes(exampleId)) {
        throw new TestLaneFailure(`${surface.id} references unknown example ${exampleId}`);
      }
    }
    const expectedExamples = manifest.examples
      .filter((example) => example.laneIds.some((laneId) => surface.laneIds.includes(laneId)))
      .map((example) => example.id);
    requireSameMembers(surface.examples, expectedExamples, `${surface.id} examples`);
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
// following lines. `raw` is the value without its comment and before quotes
// are removed. A plain value followed by deeper lines (a multi-line plain
// scalar) is marked `continued`, because its full text is not `value`. A line
// at `indent` that is not a simple `key:` (an alias merge, a flow mapping, a
// quoted key) marks the whole mapping `unreadable`.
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
      value: style[1] === ">" ? dedented.split("\n").filter(Boolean).join(" ") : dedented,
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
        add(`${name}.${field}`, entry.value);
      }
    }
  }
  return values;
}

// GitHub Actions treats `if: always()` like no condition for this purpose:
// the job or step runs whenever its job runs.
function runsUnconditionally(keys) {
  const condition = keys.get("if");
  if (condition !== undefined && !/^(?:always\(\)|\$\{\{\s*always\(\)\s*\}\})$/.test(condition.raw)) {
    return false;
  }
  // A failure counts only when continue-on-error is absent or a literal false.
  const continueOnError = keys.get("continue-on-error");
  return continueOnError === undefined || continueOnError.raw === "false";
}

// Lists the shell commands that the blocking steps of a GitHub Actions
// workflow always run. This is a deliberately small reader for the subset of
// YAML the governance workflow uses (block mappings, step lists, and `|`/`>`
// scalars), so the repository needs no YAML dependency. It fails closed: when
// it cannot tell that a step always runs, blocks CI when it fails, and runs in
// the repository root with the default shell, it leaves the step out, which
// can only make a lane look uncovered. A job or step is left out when it has
// an `if:` other than `always()`, a `continue-on-error` other than a literal
// `false`, a `working-directory`, `shell`, or `defaults`, a line the reader
// cannot parse, or (for a job) a `needs` entry that is itself left out.
// `${{ matrix.<key>.<field> }}` expands to every value that the job's literal
// matrix lists. npmScriptReferences then reads each command the same way.
// The reader does not model what earlier steps change (files, PATH, or npm
// configuration in `env:`); reviewers own those.
export function workflowRunCommands(source) {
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
    if (jobId === undefined || unreadable || !runsUnconditionally(jobKeys) || jobKeys.has("defaults")) {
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
        run === undefined ||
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

// Splits shell text into words and operators. A word records whether it was
// written without quotes or escapes (`plain`) and whether it expands anything
// (`dynamic`). Comments, line continuations, and here-document bodies are
// removed. Command substitution, backquotes, and an unterminated quote become
// the `unreadable` operator.
function shellTokens(text) {
  const tokens = [];
  const heredocs = [];
  let word = null;
  let expectDelimiter = false;
  let index = 0;
  const current = () => (word ??= { text: "", plain: true, dynamic: false });
  const flush = () => {
    if (word === null) {
      return;
    }
    if (expectDelimiter) {
      heredocs.push(word.text);
      expectDelimiter = false;
    } else {
      tokens.push({ type: "word", ...word });
    }
    word = null;
  };
  const operator = (value) => {
    flush();
    tokens.push({ type: "operator", value });
  };
  while (index < text.length) {
    const character = text[index];
    if (character === "\\") {
      if (text[index + 1] === "\n") {
        index += 2;
        continue;
      }
      current().text += text[index + 1] ?? "";
      word.plain = false;
      index += 2;
    } else if (character === "'" || character === '"') {
      const close = text.indexOf(character, index + 1);
      if (close < 0) {
        operator("unreadable");
        return tokens;
      }
      const quoted = text.slice(index + 1, close);
      current().text += quoted;
      word.plain = false;
      word.dynamic ||= character === '"' && /[$`\\]/.test(quoted);
      index = close + 1;
    } else if (character === "`" || (character === "$" && text[index + 1] === "(")) {
      operator("unreadable");
      index += 1;
    } else if (character === "#" && word === null) {
      while (index < text.length && text[index] !== "\n") {
        index += 1;
      }
    } else if (character === "\n") {
      const previous = tokens.at(-1);
      if (word !== null || !(previous?.type === "operator" && ["&&", "||", "|"].includes(previous.value))) {
        operator("\n");
      }
      index += 1;
      for (const delimiter of heredocs.splice(0)) {
        while (index < text.length) {
          const lineEnd = text.indexOf("\n", index) < 0 ? text.length : text.indexOf("\n", index);
          const bodyLine = text.slice(index, lineEnd);
          index = lineEnd + 1;
          if (bodyLine.trim() === delimiter) {
            break;
          }
        }
      }
    } else if (/[ \t\r]/.test(character)) {
      flush();
      index += 1;
    } else if (/[&|;()<>]/.test(character)) {
      const value = /^(?:&&|\|\||;;|<<-|<<<|<<|>>|>&|<&|&>|>\||[&|;()<>])/.exec(text.slice(index))[0];
      operator(value);
      expectDelimiter = value === "<<" || value === "<<-";
      index += value.length;
    } else {
      current().text += character;
      word.dynamic ||= character === "$";
      index += 1;
    }
  }
  flush();
  return tokens;
}

// Reserved words and grouping change which commands run, so a statement that
// starts with one stops the reader. Builtins that change the working
// directory, shell options, or what later names mean stop it too.
const SHELL_CONTROL_WORDS = new Set([
  "if", "then", "elif", "else", "fi", "case", "esac", "for", "select", "while",
  "until", "do", "done", "function", "{", "}", "!", "[[", "time", "coproc",
]);
const SHELL_STATE_WORDS = new Set([
  "cd", "pushd", "popd", "exec", "exit", "return", "trap", "source", ".", "eval",
  "alias", "shopt", "export", "declare", "typeset", "readonly", "local", "unset",
]);
const SHELL_SEPARATORS = new Set(["\n", ";"]);
const SHELL_LISTS = new Set(["&&", "||", "|"]);
// npm options that change neither which package nor which script runs.
const NPM_QUIET_OPTIONS = new Set(["-s", "--silent", "-q", "--quiet"]);

// Returns the script name when `words` is exactly `npm run <name>` or
// `npm test` (with only quiet options), and nothing else: extra arguments,
// options such as --workspace or --prefix, and redirections do not count.
function npmScriptOf(words) {
  if (words[0]?.text !== "npm" || !words[0].plain) {
    return undefined;
  }
  const rest = words.slice(1).filter((word) => !(word.plain && NPM_QUIET_OPTIONS.has(word.text)));
  if (rest.some((word) => word.dynamic)) {
    return undefined;
  }
  if (rest.length === 2 && ["run", "run-script"].includes(rest[0].text)) {
    return rest[1].text;
  }
  if (rest.length === 1 && ["test", "t", "tst"].includes(rest[0].text)) {
    return "test";
  }
  return undefined;
}

// Returns the root package.json script names that a shell command runs with
// `npm run <name>` or `npm test` and whose failure fails the command. Names
// are whole words, so a script whose name only starts with another script's
// name is a different script.
//
// The reader fails closed. With `errexit` (GitHub's default `bash -e`), every
// top-level statement counts, but inside `a && b` only the last command counts
// unless it is the final statement. Without it (npm's `sh -c` for package
// scripts), only the final statement counts. A statement that uses `||` or a
// pipe does not count, and neither does a command with a redirection.
// Comments and here-document bodies are not commands. Reading stops, so nothing after counts, at control flow
// (`if`, `case`, loops, `!`, groups, subshells, background jobs), a command
// name it cannot read (quoted, `$`-expanded, or an assignment), `set +...`,
// and builtins such as `cd` that change how later commands run.
export function npmScriptReferences(command, { errexit = false } = {}) {
  const tokens = shellTokens(command.replace(/\$\{\{.*?\}\}/g, "$GITHUB_EXPRESSION"));
  const statements = [[]];
  for (const token of tokens) {
    if (token.type === "operator" && SHELL_SEPARATORS.has(token.value)) {
      statements.push([]);
    } else {
      statements.at(-1).push(token);
    }
  }
  const nonEmpty = statements.filter((statement) => statement.length > 0);
  const references = [];
  for (const [position, statement] of nonEmpty.entries()) {
    const commands = [[]];
    const listOperators = new Set();
    for (const token of statement) {
      if (token.type === "word") {
        commands.at(-1).push(token);
      } else if (SHELL_LISTS.has(token.value)) {
        listOperators.add(token.value);
        commands.push([]);
      } else if (/^[<>]|^&>$/.test(token.value)) {
        commands.at(-1).push({ type: "word", text: token.value, plain: false, dynamic: true });
      } else {
        return references;
      }
    }
    for (const words of commands) {
      const name = words[0];
      if (
        name === undefined ||
        !name.plain ||
        name.dynamic ||
        /^[A-Za-z_][A-Za-z0-9_]*=/.test(name.text) ||
        SHELL_CONTROL_WORDS.has(name.text) ||
        SHELL_STATE_WORDS.has(name.text) ||
        (name.text === "set" && words.some((word) => word.text.startsWith("+")))
      ) {
        return references;
      }
    }
    if (listOperators.has("||") || listOperators.has("|")) {
      continue;
    }
    const final = position === nonEmpty.length - 1;
    const blocking = final ? commands : errexit ? commands.slice(-1) : [];
    for (const words of blocking) {
      const script = npmScriptOf(words);
      if (script !== undefined) {
        references.push(script);
      }
    }
  }
  return references;
}

// Returns every root npm script that CI runs. A script is reached when the
// workflow runs it, when a reached script runs it, or when its whole body is
// `npm run a && npm run b ...` and every one of those parts is reached (CI then
// runs everything that script would run, for example in separate jobs).
export function ciReachedScripts(scripts, workflowSource) {
  const reached = new Set();
  const pending = workflowRunCommands(workflowSource).flatMap((command) =>
    npmScriptReferences(command, { errexit: true }),
  );
  while (pending.length > 0) {
    const name = pending.pop();
    if (reached.has(name) || !Object.hasOwn(scripts, name)) {
      continue;
    }
    reached.add(name);
    pending.push(...npmScriptReferences(scripts[name]));
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, body] of Object.entries(scripts)) {
      if (reached.has(name)) {
        continue;
      }
      const parts = body.split("&&").map((part) => /^npm run (\S+)$/.exec(part.trim())?.[1]);
      if (parts.every((part) => part !== undefined && reached.has(part))) {
        reached.add(name);
        changed = true;
      }
    }
  }
  return reached;
}

// Every lane must run somewhere in CI. A lane is covered directly when it is
// in the `harness` group (and CI runs the harness script) or when CI reaches
// its npm script. A subset lane that CI does not run directly may name, with
// `coveredBy`, an aggregate lane that CI runs directly and that executes the
// same checks; reviewers keep that second claim true.
export function validateCiCoverage(manifest, scripts, workflowSource) {
  const reached = ciReachedScripts(scripts, workflowSource);
  const harnessRuns = reached.has(HARNESS_SCRIPT);
  const lanesById = new Map(manifest.lanes.map((lane) => [lane.id, lane]));
  const direct = (lane) =>
    (harnessRuns && lane.groups.includes("harness")) || reached.has(lane.npmScript);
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
    } else if (target.coveredBy !== undefined || !direct(target)) {
      problems.push(`${lane.id} is coveredBy ${target.id}, but CI does not run ${target.id} directly`);
    }
  }
  if (uncovered.length > 0) {
    problems.unshift(
      `test lanes run nowhere in CI: ${uncovered.join(", ")}. Put each lane in the harness group, ` +
        "run its npm script from .github/workflows/governance.yml, or set coveredBy to an aggregate lane that CI runs",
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

export function compilePattern(pattern) {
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
  return new RegExp(`${source}$`);
}

function laneMatchesPath(lane, changedPath) {
  return lane.paths.some((pattern) => compilePattern(pattern).test(changedPath));
}

export function selectLanes(manifest, changedPaths) {
  const normalizedPaths = [...new Set(changedPaths.map(portable).filter(Boolean))].sort();
  const selected = new Map();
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
    }
  }

  if (fullExpansion) {
    const reason =
      unmatched.length > 0
        ? `fail-safe full expansion for unowned path(s): ${unmatched.join(", ")}`
        : "fail-safe full expansion requested by a cross-cutting owner";
    for (const lane of manifest.lanes) {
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

  const selectedLanes = manifest.lanes
    .filter((lane) => selected.has(lane.id))
    .map((lane) => ({ lane, reasons: [...new Set(selected.get(lane.id))] }));
  const omittedLanes = manifest.lanes
    .filter((lane) => !selected.has(lane.id))
    .map((lane) => ({
      lane,
      reason: "no changed path, always-run rule, full expansion, or reverse dependency selected this owner",
    }));
  return { changedPaths: normalizedPaths, selectedLanes, omittedLanes, unmatched, fullExpansion };
}

function git(args) {
  const result = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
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

export function surfaceIdsForLane(manifest, laneId) {
  return manifest.lanes.find((lane) => lane.id === laneId).surfaceIds;
}

export function planValue(manifest, selection, hookOnly = false) {
  return {
    schemaVersion: 1,
    selectionMode: "observation",
    changedPaths: selection.changedPaths,
    unmatchedPaths: selection.unmatched,
    fullExpansion: selection.fullExpansion,
    selected: selection.selectedLanes.map(({ lane, reasons }) => ({
      id: lane.id,
      ring: lane.ring,
      claimStatus: lane.claimStatus,
      hookEligible: lane.hook,
      executeNow: !hookOnly || lane.hook,
      reasons,
      productSurfaces: surfaceIdsForLane(manifest, lane.id),
      environments: lane.environments,
      reproduction: lane.reproduction,
    })),
    omitted: selection.omittedLanes.map(({ lane, reason }) => ({
      id: lane.id,
      reason,
      productSurfaces: surfaceIdsForLane(manifest, lane.id),
      reproduction: lane.reproduction,
    })),
  };
}

export function printPlan(plan) {
  console.log(`[test-loop] observation plan for ${plan.changedPaths.length} changed path(s)`);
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
    console.log(`    - ${selected.id} (${selected.ring}, ${selected.claimStatus})${hook}`);
    console.log(`      surfaces: ${selected.productSurfaces.join(", ")}`);
    for (const reason of selected.reasons) {
      console.log(`      because: ${reason}`);
    }
    console.log(`      reproduce: ${selected.reproduction}`);
  }
  console.log("  omitted:");
  for (const omitted of plan.omitted) {
    console.log(`    - ${omitted.id}: ${omitted.reason}`);
    console.log(`      surfaces: ${omitted.productSurfaces.join(", ")}`);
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

async function stopProcessGroup(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  try {
    if (process.platform === "win32") {
      child.kill("SIGTERM");
    } else {
      process.kill(-child.pid, "SIGTERM");
    }
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, 250));
  if (child.exitCode === null && child.signalCode === null) {
    try {
      if (process.platform === "win32") {
        child.kill("SIGKILL");
      } else {
        process.kill(-child.pid, "SIGKILL");
      }
    } catch {}
  }
}

export async function runProcess(command, args, timeoutSeconds, options = {}) {
  const started = performance.now();
  const child = spawn(command, args, {
    cwd: options.cwd ?? ROOT,
    env: { ...process.env, CI: process.env.CI ?? "1", NO_COLOR: process.env.NO_COLOR ?? "1" },
    stdio: options.stdio ?? "inherit",
    detached: process.platform !== "win32",
  });
  let timedOut = false;
  const timer = setTimeout(async () => {
    timedOut = true;
    await stopProcessGroup(child);
  }, timeoutSeconds * 1000);
  const result = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timer);
  return {
    ...result,
    timedOut,
    durationMs: Math.round(performance.now() - started),
  };
}

function runId() {
  const explicit = process.env.NEXTJSHX_TEST_RUN_ID;
  if (explicit) {
    return explicit.replace(/[^A-Za-z0-9._-]/g, "_");
  }
  return `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`;
}

async function runLane(lane, reasons, currentRunId) {
  const resultDirectory = path.join(RESULTS_ROOT, "results", currentRunId);
  fs.mkdirSync(resultDirectory, { recursive: true });
  const identity = repositoryIdentity();
  const marker = path.join(ROOT, "tools/cli/.tmp/.nextjshx-cli-build.json");
  const preparedBefore = fs.existsSync(marker);
  console.log(`\n[test-loop] ${lane.id}: ${lane.reproduction}`);
  const execution = await runProcess("npm", ["run", lane.npmScript], lane.timeoutSeconds);
  const outcome = execution.timedOut
    ? "timeout"
    : execution.code === 0
      ? "passed"
      : execution.signal
        ? "signal"
        : "failed";
  const value = {
    schemaVersion: 1,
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
      setup: 0,
      execution: execution.durationMs,
      cleanup: 0,
    },
    outcome,
    exitCode: execution.code,
    signal: execution.signal,
    timeout: execution.timedOut,
    retryCount: 0,
    quarantine: lane.quarantine,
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
  console.log(`[test-loop] ${lane.id}: ${outcome} in ${(execution.durationMs / 1000).toFixed(2)}s`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `- \`${lane.id}\`: **${outcome}** in ${(execution.durationMs / 1000).toFixed(2)}s — \`${lane.reproduction}\`\n`,
    );
  }
  if (outcome !== "passed") {
    throw new TestLaneFailure(`${lane.id} ${outcome}; reproduce with ${lane.reproduction}`);
  }
}

async function runLanes(entries) {
  const currentRunId = runId();
  for (const entry of entries) {
    await runLane(entry.lane, entry.reasons, currentRunId);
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
  const unknown = selectLanes(manifest, ["unowned/new-surface.bin"]);
  if (!unknown.fullExpansion || unknown.selectedLanes.length !== manifest.lanes.length) {
    throw new TestLaneFailure("unknown paths did not fail safe to full validation");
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
  console.log("[test-loop] self-test: selector expansion, nonzero propagation, and timeout cleanup passed");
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
      `[test-loop] manifest: OK: ${manifest.lanes.length} stable lanes, each run in CI; affected execution remains ${manifest.selectionMode}`,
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
    const plan = planValue(manifest, selection, hookOnly);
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
      await runLanes(executable);
    }
    return;
  }
  if (command === "focused") {
    const id = parseOption(args, "--id");
    const lane = manifest.lanes.find((candidate) => candidate.id === id);
    if (!lane) {
      throw new TestLaneFailure(`unknown focused lane ${JSON.stringify(id)}`);
    }
    await runLanes([{ lane, reasons: ["explicit focused lane"] }]);
    return;
  }
  if (command === "smoke" || command === "harness") {
    await runLanes(byGroup(manifest, command));
    return;
  }
  throw new TestLaneFailure(
    `unknown command ${JSON.stringify(command)}; expected validate, self-test, check-staged, explain, focused, changed, smoke, or harness`,
  );
}

if (process.argv[1] === SELF) {
  main().catch((error) => {
    console.error(`[test-loop] ERROR: ${error.message}`);
    process.exitCode = 1;
  });
}
