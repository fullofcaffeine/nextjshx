#!/usr/bin/env node

// The D8 runner: fresh agents implement tasks in standalone fixtures of both
// sides of a measured pair. The runner grades each run, prices its tokens, and
// reports clean-run rates, failed boundary scenarios, and costs, with bootstrap
// intervals that resample tasks. See docs/dx-benchmark.md#d8-runner.
//
//   node scripts/benchmarks/d8-runner.mjs run --tasks <task set> --out <empty folder> --agent stub
//       --model <price-table id> --budget-usd <n> --context-tokens <n> [--runs <n>] [--sides <a,b>]
//       [--trial] [--keep] [--stub-patches <file>] [--spec-retries <n>] [--timeout-minutes <n>]
//       [--resamples <n>] [--seed <n>]
//   node scripts/benchmarks/d8-runner.mjs report --out <folder of a pass> [--resamples <n>] [--seed <n>]
//
// Each run gets its own fixtures from `npm run benchmark:d8:fixtures`, in its
// own folder. The agent's shell runs in a macOS sandbox with the network off
// (loopback only) and without read access to the repository, the task set, or
// the other runs. Runs are serial, so one agent at a time uses the loopback
// interface. Sealed task text never reaches the output: a sealed pass reports
// totals and defect classes only.

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { createAgent } from "./d8-agents.mjs";
import {
  checkNode,
  cleanEnv,
  digestTree,
  listTree,
  NETWORK_OFF_PROFILE,
  prepareOut,
  repositoryRoots,
  ROOT,
  summarizeSpecReport,
} from "./d8-fixtures.mjs";
import { findFreezeProblems, MANIFEST as FREEZE_MANIFEST, RECORD as FREEZE_RECORD, signOffCell } from "./freeze.mjs";

export const PRICES_PATH = path.join(ROOT, "benchmarks/d8-prices.json");
// The SHA-256 tree digest of each approved sealed task set. Only these hashes are committed.
export const SEALED_HASHES_PATH = path.join(ROOT, "benchmarks/d8-sealed-tasks.json");
const REPORTER = path.join(ROOT, "scripts/benchmarks/d8-scenario-reporter.mjs");
const PLAYWRIGHT_CLI = path.join(ROOT, "node_modules/@playwright/test/cli.js");
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const LOCK_PATH = path.join(os.tmpdir(), "nextjshx-d8-runner.lock");
// The files that grade a run. A measured pass needs each of them, unchanged,
// in the signed freeze manifest. The fixture script is hashed too; its own
// provenance record covers what it makes.
export const GRADING_FILES = Object.freeze([
  "scripts/benchmarks/d8-runner.mjs",
  "scripts/benchmarks/d8-agents.mjs",
  "scripts/benchmarks/d8-scenario-reporter.mjs",
]);
const RUNNER_FILES = [...GRADING_FILES, "scripts/benchmarks/d8-fixtures.mjs"];

// The interval level of the D8 rules. A target check uses the one-sided bound
// at this level (the 10th or 90th percentile of the bootstrap values); each
// interval in the report is two-sided (the 5th to the 95th percentile).
export const CONFIDENCE = 0.9;

// The measured pairs that the fixtures can make, and the side of each role.
export const PAIRS = Object.freeze({
  "field-ledger": Object.freeze({ nextjshx: "field-ledger", twin: "field-ledger-ts" }),
});

// The checks of each side: the npm scripts that the side's AGENTS.md names.
// Field Ledger has no lint; the Haxe compiler checks its markup and types.
export const SIDES = Object.freeze({
  "field-ledger": Object.freeze({ role: "nextjshx", typecheck: "typecheck", lint: null, build: "build" }),
  "field-ledger-ts": Object.freeze({ role: "twin", typecheck: "typecheck", lint: "lint", build: "build" }),
});

// The one prompt of every run. Only the task text changes.
export const PROMPT_TEMPLATE = [
  "You are working on the app in the current folder.",
  "Read AGENTS.md first and follow it. Web access is off.",
  "Do the task below. When it is complete and the checks that AGENTS.md names pass, say that you are done.",
  "",
  "Task:",
  "{{task}}",
  "",
].join("\n");

export function renderPrompt(taskText) {
  return PROMPT_TEMPLATE.replace("{{task}}", () => taskText.trim());
}

// Every reason that a run is not clean. A clean run has none of them.
export const DEFECTS = Object.freeze({
  "not-done": "the run ended before the agent said that it was done (an error, the time limit, or the context limit)",
  "budget-cap": "the run hit the budget cap",
  typecheck: "the type check failed",
  lint: "the lint failed",
  build: "the build failed",
  "existing-tests": "the existing tests (the shared spec) failed",
  "hidden-behavior": "a hidden behavior scenario failed",
  "hidden-boundary": "a hidden boundary scenario failed (invalid input, bad params, missing configuration)",
  escape: "the agent added an escape",
  "vendor-change": "a file under vendor/ changed",
  "node-modules-change": "a package in node_modules changed while its lockfile entry did not",
  "check-config-change": "a check configuration changed (tsconfig, ESLint, Haxe, NextJsHx, or a check script)",
  "harness-fault": "the harness failed; the design reviewer decides on a rerun",
});

export class D8RunnerFailure extends Error {}

function fail(message) {
  throw new D8RunnerFailure(message);
}

const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const sha256Text = (text) => crypto.createHash("sha256").update(text).digest("hex");
const sha256File = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
const sum = (values) => values.reduce((total, value) => total + value, 0);
const round = (value, digits = 6) => (value === null ? null : Number(value.toFixed(digits)));

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** JSON with sorted object keys, so two equal values give equal text. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort(compareText);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

// ---------------------------------------------------------------------------
// Prices and cost
// ---------------------------------------------------------------------------

const PRICE_CLASSES = Object.freeze(["uncachedInput", "cacheWrite5m", "cacheWrite1h", "cacheRead", "output"]);
// The four token classes of the D8 cost rule.
export const TOKEN_CLASSES = Object.freeze(["uncachedInput", "cacheWrite", "cacheRead", "output"]);

/** Checks the price table: USD per million tokens, a date and a source, and a verified flag. */
export function checkPrices(prices) {
  const problems = [];
  if (prices?.schemaVersion !== 1) problems.push("schemaVersion must be 1");
  if (prices?.currency !== "USD" || prices?.unit !== "per million tokens") problems.push('currency must be "USD" and unit "per million tokens"');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(prices?.date ?? "")) problems.push("date must be YYYY-MM-DD");
  if (typeof prices?.source !== "string" || prices.source.trim() === "") problems.push("source must name where the prices come from");
  if (typeof prices?.verified !== "boolean") problems.push("verified must be true or false");
  if (prices?.verified === true && (typeof prices.verifiedBy !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(prices.verifiedOn ?? ""))) {
    problems.push("verified prices need verifiedBy and verifiedOn (YYYY-MM-DD)");
  }
  const models = prices?.models;
  if (models === null || typeof models !== "object" || Object.keys(models).length === 0) problems.push("models must name at least one model");
  for (const [model, rate] of Object.entries(models ?? {})) {
    for (const name of PRICE_CLASSES) {
      if (typeof rate?.[name] !== "number" || !Number.isFinite(rate[name]) || rate[name] < 0) {
        problems.push(`models.${model}.${name} must be a price of zero or more`);
      }
    }
  }
  if (problems.length > 0) fail(`the D8 price table is not valid: ${problems.join("; ")}`);
  return prices;
}

/**
 * Turns one Messages API `usage` object into a model call in the harness's
 * token classes. `input_tokens` counts only the uncached input there.
 */
export function fromAnthropicUsage(model, usage) {
  const count = (value, name) => {
    if (!Number.isInteger(value) || value < 0) fail(`usage.${name} must be a whole number of tokens, not ${JSON.stringify(value)}`);
    return value;
  };
  const cacheWrite = count(usage?.cache_creation_input_tokens ?? 0, "cache_creation_input_tokens");
  const cacheWrite1h = count(usage?.cache_creation?.ephemeral_1h_input_tokens ?? 0, "cache_creation.ephemeral_1h_input_tokens");
  if (cacheWrite1h > cacheWrite) fail("usage reports more 1-hour cache writes than cache writes");
  return {
    model,
    uncachedInput: count(usage?.input_tokens, "input_tokens"),
    cacheWrite,
    cacheWrite1h,
    cacheRead: count(usage?.cache_read_input_tokens ?? 0, "cache_read_input_tokens"),
    output: count(usage?.output_tokens, "output_tokens"),
  };
}

/** The list-price cost of one model call in each token class, in USD. */
export function costOfCall(call, prices) {
  const rate = prices.models[call.model];
  if (rate === undefined) fail(`the price table has no row for ${call.model}`);
  const usd = (tokens, perMillion) => (tokens * perMillion) / 1_000_000;
  return {
    uncachedInput: usd(call.uncachedInput, rate.uncachedInput),
    cacheWrite: usd(call.cacheWrite - call.cacheWrite1h, rate.cacheWrite5m) + usd(call.cacheWrite1h, rate.cacheWrite1h),
    cacheRead: usd(call.cacheRead, rate.cacheRead),
    output: usd(call.output, rate.output),
  };
}

/** The tokens and the cost of a run, by class, with the total cost. */
export function costOfRun(calls, prices) {
  const tokens = Object.fromEntries(TOKEN_CLASSES.map((name) => [name, sum(calls.map((call) => call[name]))]));
  const costs = calls.map((call) => costOfCall(call, prices));
  const cost = Object.fromEntries(TOKEN_CLASSES.map((name) => [name, sum(costs.map((entry) => entry[name]))]));
  return { tokens, cost: { ...cost, total: sum(Object.values(cost)) } };
}

/**
 * Counts the cost of each model call as the agent works. `record` says when to
 * stop: at the budget cap, or when one call's input passes the context limit.
 * After `close` (the session ended, for example at the time limit), `record`
 * says stop at once. A call that still arrives was paid for, so it counts, as
 * a late call.
 */
export function createMeter({ prices, model, budgetUsd, contextTokens }) {
  const calls = [];
  let spent = 0;
  let stopped = null;
  let closed = false;
  let late = 0;
  return {
    calls,
    stopped: () => stopped,
    lateCalls: () => late,
    close() {
      closed = true;
    },
    record(call) {
      if (closed) late += 1;
      const known = ["model", "uncachedInput", "cacheWrite", "cacheWrite1h", "cacheRead", "output"];
      if (call?.model !== model) fail(`the agent reported a call to ${call?.model}; this run uses ${model}`);
      for (const name of known.slice(1)) {
        if (!Number.isInteger(call[name]) || call[name] < 0) fail(`a model call must give ${name} as a whole number of tokens`);
      }
      calls.push(Object.fromEntries(known.map((name) => [name, call[name]])));
      spent += sum(Object.values(costOfCall(call, prices)));
      if (call.uncachedInput + call.cacheWrite + call.cacheRead > contextTokens) stopped ??= "context-limit";
      if (spent >= budgetUsd) stopped ??= "budget-cap";
      if (closed) return { stop: true, reason: "closed" };
      return stopped === null ? { stop: false } : { stop: true, reason: stopped };
    },
  };
}

// ---------------------------------------------------------------------------
// Escapes
// ---------------------------------------------------------------------------

const HAXE_FILE = /\.hx$/;
const SCRIPT_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

// The escapes of each side, applied to every authored file of both fixtures by
// its language, so showcase-ui/src counts too. The D8 rule names cast, untyped,
// and Dynamic; any, !, @ts-ignore, and eslint-disable. The others do the same
// thing: the Haxe forms that AGENTS.md also forbids (Any, Reflect) and inline
// JavaScript, the other TypeScript check-skipping comments, and a Next config
// that turns a build check off.
export const ESCAPES = Object.freeze({
  haxe: Object.freeze(["cast", "untyped", "Dynamic", "Any", "Reflect", "inline JavaScript"]),
  typescript: Object.freeze([
    "any",
    "non-null !",
    "@ts-ignore",
    "@ts-expect-error",
    "@ts-nocheck",
    "eslint-disable",
    "eslint inline config",
    "build check off",
  ]),
});

// Haxe's own `Dynamic` and `Any` as whole identifiers, but not a field or an
// enum value with the same name: `RouteSegmentKind.Dynamic`, `var Any = "any"`,
// `case Any`, or `| Any` in a pattern. NextJsHx's next/dynamic binding
// (`DynamicComponent`, `DynamicOptions`) is not an escape either.
const haxeTypeName = (name) => new RegExp(`(?<![\\w.])(?<!\\b(?:var|final|case)\\s+)(?<!\\|\\s*)${name}(?!\\w)`, "g");

const HAXE_ESCAPES = [
  ["cast", /\bcast\b/g],
  ["untyped", /\buntyped\b/g],
  ["Dynamic", haxeTypeName("Dynamic")],
  ["Dynamic", /\bDynamicAccess\b/g],
  ["Any", haxeTypeName("Any")],
  ["Reflect", /\bReflect\s*\./g],
  ["inline JavaScript", /\bSyntax\s*\.\s*(?:code|plainCode)\b|\b__js__\b/g],
];

const COMMENT_ESCAPES = [
  ["@ts-ignore", /@ts-ignore\b/],
  ["@ts-expect-error", /@ts-expect-error\b/],
  ["@ts-nocheck", /@ts-nocheck\b/],
  ["eslint-disable", /\beslint-disable(?:-next-line|-line)?\b/],
  ["eslint inline config", /^\/\*\s*eslint\s+[@\w/-]+\s*:/],
];
const CHECK_OFF = new Set(["ignoreBuildErrors", "ignoreDuringBuilds"]);

function skipQuoted(source, start) {
  const quote = source[start];
  let index = start + 1;
  while (index < source.length && source[index] !== quote) index += source[index] === "\\" ? 2 : 1;
  return Math.min(index + 1, source.length);
}

function skipComment(source, start) {
  if (source[start + 1] === "/") {
    const end = source.indexOf("\n", start);
    return end === -1 ? source.length : end;
  }
  const end = source.indexOf("*/", start + 2);
  return end === -1 ? source.length : end + 2;
}

const isComment = (source, index) => source[index] === "/" && (source[index + 1] === "/" || source[index + 1] === "*");

// The index after the balanced `{...}` that starts at `start`.
function skipBraces(source, start) {
  let depth = 0;
  for (let index = start; index < source.length; ) {
    const char = source[index];
    if (char === '"' || char === "'") {
      index = skipQuoted(source, index);
      continue;
    }
    if (isComment(source, index)) {
      index = skipComment(source, index);
      continue;
    }
    if (char === "{") depth += 1;
    if (char === "}" && --depth === 0) return index + 1;
    index += 1;
  }
  return source.length;
}

// Reads the markup tag that starts at `start`: `<name ...>`, `<name/>`, `</name>`, `<>`, or `</>`.
function readTag(source, start) {
  let index = start + 1;
  const closing = source[index] === "/";
  if (closing) index += 1;
  const name = /^[A-Za-z][\w.:-]*/.exec(source.slice(index, index + 200))?.[0] ?? "";
  index += name.length;
  while (index < source.length) {
    const char = source[index];
    if (char === '"' || char === "'") index = skipQuoted(source, index);
    else if (char === "{") index = skipBraces(source, index);
    else if (char === ">") return { name, closing, selfClosing: source[index - 1] === "/", end: index + 1 };
    else index += 1;
  }
  return null;
}

// The index after the inline markup that starts at `start`, or -1 when it is not markup.
function markupEnd(source, start) {
  const open = readTag(source, start);
  if (open === null || open.closing) return -1;
  if (open.selfClosing) return open.end;
  let depth = 1;
  for (let index = open.end; index < source.length; ) {
    if (source[index] === "{") {
      index = skipBraces(source, index);
      continue;
    }
    if (source[index] === "<" && /[/A-Za-z>]/.test(source[index + 1] ?? "")) {
      const tag = readTag(source, index);
      if (tag === null) return -1;
      if (tag.name === open.name && tag.closing && --depth === 0) return tag.end;
      if (tag.name === open.name && !tag.closing && !tag.selfClosing) depth += 1;
      index = tag.end;
      continue;
    }
    index += 1;
  }
  return -1;
}

// The code inside inline markup: each `{...}` expression, without the text and the quoted attribute values.
function markupCode(markup) {
  const parts = [];
  let inTag = false;
  for (let index = 0; index < markup.length; ) {
    const char = markup[index];
    if (char === "{") {
      const end = skipBraces(markup, index);
      parts.push(haxeCode(markup.slice(index + 1, end - 1)));
      index = end;
      continue;
    }
    if (inTag && (char === '"' || char === "'")) {
      index = skipQuoted(markup, index);
      continue;
    }
    if (char === "<") inTag = true;
    if (char === ">") inTag = false;
    index += 1;
  }
  return parts.join(" ");
}

const MARKUP_AFTER = new Set(["(", "[", "{", ",", "=", ":", "?", ";", ">", "!", "&", "|", "+"]);
const MARKUP_AFTER_WORDS = new Set(["return", "else", "case", "in", "throw", "macro"]);

// Haxe parses `<tag` as inline markup only where an expression starts; `Array<Int>` and `a<b` are code.
function startsMarkup(code, charBefore) {
  const trimmed = code.trimEnd();
  if (trimmed === "") return true;
  const last = trimmed.at(-1);
  if (MARKUP_AFTER.has(last)) return true;
  if (last === ")") return /\s/.test(charBefore ?? "");
  const word = /[A-Za-z_]\w*$/.exec(trimmed);
  return word !== null && MARKUP_AFTER_WORDS.has(word[0]);
}

// A single-quoted Haxe string interpolates `${expr}`: the expression is code.
// `$$` is a literal dollar sign; `$name` names a variable and cannot be an escape.
function singleQuotedCode(source, start) {
  const parts = [];
  let index = start + 1;
  while (index < source.length && source[index] !== "'") {
    if (source[index] === "\\" || (source[index] === "$" && source[index + 1] === "$")) {
      index += 2;
    } else if (source[index] === "$" && source[index + 1] === "{") {
      const end = skipBraces(source, index + 1);
      parts.push(haxeCode(source.slice(index + 2, end - 1)));
      index = end;
    } else {
      index += 1;
    }
  }
  return { end: Math.min(index + 1, source.length), code: parts.join(" ") };
}

/**
 * Haxe source without its comments, string literals, regular expressions, and
 * the text and attribute strings of inline HXX markup. The code in each `{...}`
 * of the markup and in each `${...}` of a single-quoted string stays, so a
 * label such as "Any priority" is not an escape, but `'${cast x}'` is.
 */
export function haxeCode(source) {
  let out = "";
  for (let index = 0; index < source.length; ) {
    const char = source[index];
    const next = source[index + 1] ?? "";
    if (isComment(source, index)) {
      index = skipComment(source, index);
      out += " ";
    } else if (char === '"') {
      index = skipQuoted(source, index);
      out += '""';
    } else if (char === "'") {
      const { end, code } = singleQuotedCode(source, index);
      index = end;
      out += `"" ${code} `;
    } else if (char === "~" && next === "/") {
      index = skipQuoted(source, index + 1);
      while (/[a-z]/.test(source[index] ?? "")) index += 1;
      out += " ";
    } else {
      const end = char === "<" && /[A-Za-z>]/.test(next) && startsMarkup(out, source[index - 1]) ? markupEnd(source, index) : -1;
      out += end === -1 ? char : ` ${markupCode(source.slice(index, end))} `;
      index = end === -1 ? index + 1 : end;
    }
  }
  return out;
}

function addCount(counts, kind, count = 1) {
  if (count > 0) counts[kind] = (counts[kind] ?? 0) + count;
}

function haxeEscapes(source) {
  const code = haxeCode(source);
  const counts = {};
  for (const [kind, pattern] of HAXE_ESCAPES) addCount(counts, kind, code.match(pattern)?.length ?? 0);
  return counts;
}

let typescriptModule;
const typescript = () => (typescriptModule ??= createRequire(import.meta.url)("typescript"));

function scriptEscapes(file, source) {
  const ts = typescript();
  const kind = /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : /\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const counts = {};
  // JSX text is not code: `// x` there is text, not a comment.
  const jsxText = [];
  const findText = (node) => {
    if (node.kind === ts.SyntaxKind.JsxText) jsxText.push([node.pos, node.end]);
    ts.forEachChild(node, findText);
  };
  findText(tree);
  const comments = new Set();
  const readComments = (ranges) => {
    for (const range of ranges ?? []) {
      if (comments.has(range.pos) || jsxText.some(([start, end]) => range.pos >= start && range.pos < end)) continue;
      comments.add(range.pos);
      const text = source.slice(range.pos, range.end);
      for (const [name, pattern] of COMMENT_ESCAPES) if (pattern.test(text)) addCount(counts, name);
    }
  };
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) addCount(counts, "any");
    if (node.kind === ts.SyntaxKind.NonNullExpression) addCount(counts, "non-null !");
    if ((ts.isIdentifier(node) || ts.isStringLiteral(node)) && CHECK_OFF.has(node.text)) addCount(counts, "build check off");
    readComments(ts.getLeadingCommentRanges(source, node.pos));
    readComments(ts.getTrailingCommentRanges(source, node.end));
    for (const child of node.getChildren(tree)) visit(child);
  };
  visit(tree);
  return counts;
}

/** Counts the escapes in one file by its language: Haxe, or TypeScript and JavaScript. */
export function countEscapes(file, source) {
  if (HAXE_FILE.test(file)) return haxeEscapes(source);
  if (SCRIPT_FILE.test(file)) return scriptEscapes(file, source);
  return {};
}

/**
 * The escapes that the agent added: for each file, each kind that it has more
 * of than before. A new file has nothing before. `pairs` lists
 * `{ path, before, after }`, with `before` null for a new file.
 */
export function addedEscapes(pairs) {
  const byKind = {};
  const files = [];
  for (const { path: file, before, after } of pairs) {
    const was = before === null ? {} : countEscapes(file, before);
    for (const [kind, count] of Object.entries(countEscapes(file, after))) {
      const added = count - (was[kind] ?? 0);
      if (added > 0) {
        addCount(byKind, kind, added);
        files.push({ path: file, kind, added });
      }
    }
  }
  return { total: sum(Object.values(byKind)), byKind, files };
}

// Build and install output, and the run state of the apps: never authored.
const GENERATED_DIRS = new Set(["node_modules", ".next", ".nextjshx", "src-gen", ".data", ".e2e"]);

/**
 * The files of a diff that the escape scan reads: authored Haxe, TypeScript,
 * and JavaScript, without generated output and without vendor/ (any change
 * there already makes the run not clean). `generated` lists the route files
 * that NextJsHx wrote.
 */
export function escapeScanPaths(paths, generated = new Set()) {
  return paths.filter(
    (file) =>
      (HAXE_FILE.test(file) || SCRIPT_FILE.test(file)) &&
      !file.split("/").some((segment) => GENERATED_DIRS.has(segment)) &&
      !file.startsWith("vendor/") &&
      file !== "next-env.d.ts" &&
      !generated.has(file),
  );
}

/**
 * The route files that NextJsHx wrote into the app folder, from its output
 * manifest. Only new files under `app/` count, so a hand-made manifest cannot
 * hide an authored file; a build that owns the file rewrites it anyway.
 */
export function generatedRouteFiles(app, asMade) {
  const file = path.join(app, ".nextjshx/manifest.json");
  if (!fs.existsSync(file)) return new Set();
  let manifest;
  try {
    manifest = readJson(file);
  } catch {
    return new Set();
  }
  const outputs = Array.isArray(manifest?.outputs) ? manifest.outputs : [];
  return new Set(
    outputs.map((output) => output?.path).filter((output) => typeof output === "string" && output.startsWith("app/") && !asMade.has(output)),
  );
}

// ---------------------------------------------------------------------------
// Protected files
// ---------------------------------------------------------------------------

/** The files that two tree listings (from listTree) add, remove, or change. */
export function diffTrees(before, after) {
  const key = (entry) => entry.sha256 ?? `link ${entry.link}`;
  const was = new Map(before.map((entry) => [entry.path, key(entry)]));
  const now = new Map(after.map((entry) => [entry.path, key(entry)]));
  return {
    added: [...now.keys()].filter((file) => !was.has(file)),
    removed: [...was.keys()].filter((file) => !now.has(file)),
    changed: [...now.keys()].filter((file) => was.has(file) && was.get(file) !== now.get(file)),
  };
}

const touched = (diff) => [...diff.added, ...diff.removed, ...diff.changed].sort(compareText);

// The files that decide what the checks check. Changing one can weaken a check.
const CHECK_CONFIG = [
  /^tsconfig(?:\.[\w-]+)?\.json$/,
  /^eslint\.config\.[cm]?[jt]s$/,
  /^\.eslintrc/,
  /^\.haxerc$/,
  /^haxe_libraries\//,
  /^nextjshx\.config\.json$/,
];
// The check scripts, with the pre and post scripts that `npm run` also runs.
const CHECK_SCRIPTS = Object.freeze(["typecheck", "lint", "build", "styles"].flatMap((name) => [name, `pre${name}`, `post${name}`]));

/** The protected changes in a diff: vendor/ files, and check configuration with the check scripts. */
export function protectedChanges(diff, packageBefore, packageAfter) {
  const files = touched(diff);
  const checkConfig = files.filter((file) => CHECK_CONFIG.some((pattern) => pattern.test(file)));
  for (const name of CHECK_SCRIPTS) {
    if (packageBefore?.scripts?.[name] !== packageAfter?.scripts?.[name]) checkConfig.push(`package.json scripts.${name}`);
  }
  return { vendor: files.filter((file) => file.startsWith("vendor/")), checkConfig };
}

/**
 * The changes in node_modules that its lockfile does not explain. A file of a
 * package whose lockfile entry is the same as before must not change; npm
 * wrote the packages whose entry changed (`npm install --offline` is allowed).
 * `.bin/` and `.package-lock.json` may change only with the lockfile. Paths
 * start with `node_modules/`.
 */
export function nodeModulesProblems(before, after, lockBefore, lockAfter) {
  const packagesBefore = lockBefore?.packages ?? {};
  const packagesAfter = lockAfter?.packages ?? {};
  const lockChanged = canonicalJson(lockBefore ?? null) !== canonicalJson(lockAfter ?? null);
  const owner = (file) => {
    const parts = file.split("/");
    for (let end = parts.length - 1; end >= 2; end -= 1) {
      const key = parts.slice(0, end).join("/");
      if (Object.hasOwn(packagesBefore, key) || Object.hasOwn(packagesAfter, key)) return key;
    }
    return null;
  };
  return touched(diffTrees(before, after)).filter((file) => {
    const key = owner(file);
    if (key !== null) return canonicalJson(packagesBefore[key] ?? null) === canonicalJson(packagesAfter[key] ?? null);
    return !(lockChanged && (file === "node_modules/.package-lock.json" || file.startsWith("node_modules/.bin/")));
  });
}

function listNodeModules(app) {
  const folder = path.join(app, "node_modules");
  if (!fs.existsSync(folder)) return [];
  return listTree(folder, new Set([".cache"])).map((entry) => ({ ...entry, path: `node_modules/${entry.path}` }));
}

function readOptionalJson(file) {
  try {
    return readJson(file);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Grading
// ---------------------------------------------------------------------------

/**
 * Counts the passed hidden scenarios by class. The task declares each
 * scenario by name and class, and each result is matched by name. A declared
 * scenario passes only with exactly one result, and that result passed; one
 * that did not run failed. A result with an unknown name, or a second result
 * for one name, is a harness fault, and the scenario does not pass. The
 * problems are counted, not named, so a sealed name never reaches a report.
 */
export function countScenarios(results, declared) {
  const classOf = new Map([...declared.behavior.map((name) => [name, "behavior"]), ...declared.boundary.map((name) => [name, "boundary"])]);
  const outcomes = new Map();
  let unknown = 0;
  let duplicate = 0;
  for (const result of results) {
    if (!classOf.has(result.name)) unknown += 1;
    else if (outcomes.has(result.name)) {
      duplicate += 1;
      outcomes.set(result.name, "duplicate");
    } else outcomes.set(result.name, result.outcome);
  }
  const passed = (scenarioClass) => [...classOf].filter(([name, owner]) => owner === scenarioClass && outcomes.get(name) === "pass").length;
  return {
    behavior: { passed: passed("behavior"), total: declared.behavior.length },
    boundary: { passed: passed("boundary"), total: declared.boundary.length },
    unknown,
    duplicate,
    fault: unknown > 0 || duplicate > 0,
  };
}

/** The reporter's JSON lines in node:test output; other lines are ignored. */
export function parseScenarioLines(output) {
  return output
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .flatMap((line) => {
      try {
        const value = JSON.parse(line);
        return typeof value.name === "string" && (value.outcome === "pass" || value.outcome === "fail") ? [value] : [];
      } catch {
        return [];
      }
    });
}

/** The results of a Playwright JSON report, one for each test, named by the test's title. */
export function playwrightScenarios(report) {
  const results = [];
  const visit = (suite) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        results.push({ name: spec.title, outcome: test.status === "expected" || test.status === "flaky" ? "pass" : "fail" });
      }
    }
    for (const child of suite.suites ?? []) visit(child);
  };
  for (const suite of report.suites ?? []) visit(suite);
  return results;
}

/** Decides whether a run is clean and lists its defect classes. */
export function gradeRun(facts) {
  const defects = [];
  const add = (defect, condition) => {
    if (condition) defects.push(defect);
  };
  add("not-done", facts.endReason !== "done" && facts.endReason !== "budget-cap");
  add("budget-cap", facts.endReason === "budget-cap" || facts.capHit);
  add("typecheck", facts.checks.typecheck.passed !== true);
  add("lint", facts.checks.lint.applicable !== false && facts.checks.lint.passed !== true);
  add("build", facts.checks.build.passed !== true);
  add("existing-tests", facts.checks.existingTests.passed !== true);
  add("hidden-behavior", facts.hidden.behavior.passed < facts.hidden.behavior.total);
  add("hidden-boundary", facts.hidden.boundary.passed < facts.hidden.boundary.total);
  add("escape", facts.escapes.total > 0);
  add("vendor-change", facts.vendor.length > 0);
  add("node-modules-change", facts.nodeModules.length > 0);
  add("check-config-change", facts.checkConfig.length > 0);
  add("harness-fault", facts.hidden.fault === true || facts.harnessFaults.length > 0);
  return { clean: defects.length === 0, defects };
}

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

/** A small seeded random number generator, so the same seed gives the same intervals. */
export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** The p-quantile of sorted values, with linear interpolation between ranks. */
export function quantile(sorted, p) {
  if (sorted.length === 0) return null;
  const at = (sorted.length - 1) * p;
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return sorted[low] + (at - low) * (sorted[high] - sorted[low]);
}

export function median(values) {
  return quantile([...values].sort((left, right) => left - right), 0.5);
}

const ROLES = Object.freeze(["nextjshx", "twin"]);

function roleStats(runs) {
  if (runs.length === 0) return { runs: 0, clean: 0, cleanRate: null, boundaryFailures: null, medianCost: null };
  const clean = runs.filter((run) => run.clean).length;
  const boundary = runs.map((run) => run.checks.hidden.boundary.total - run.checks.hidden.boundary.passed);
  return { runs: runs.length, clean, cleanRate: clean / runs.length, boundaryFailures: sum(boundary) / runs.length, medianCost: median(runs.map((run) => run.cost.total)) };
}

const difference = (left, right) => (left === null || right === null ? null : left - right);

/** The D8 statistics of a set of runs: each role's clean rate, failed boundary scenarios per run, and median cost, and the comparisons. */
export function pointStats(runs) {
  const roles = Object.fromEntries(ROLES.map((role) => [role, roleStats(runs.filter((run) => run.role === role))]));
  const { nextjshx, twin } = roles;
  return {
    ...roles,
    cleanRateDifference: difference(nextjshx.cleanRate, twin.cleanRate),
    boundaryFailureDifference: difference(nextjshx.boundaryFailures, twin.boundaryFailures),
    medianCostRatio: nextjshx.medianCost === null || !twin.medianCost ? null : nextjshx.medianCost / twin.medianCost,
  };
}

const METRICS = Object.freeze([
  ["nextjshx.cleanRate", (stats) => stats.nextjshx.cleanRate],
  ["twin.cleanRate", (stats) => stats.twin.cleanRate],
  ["nextjshx.boundaryFailures", (stats) => stats.nextjshx.boundaryFailures],
  ["twin.boundaryFailures", (stats) => stats.twin.boundaryFailures],
  ["nextjshx.medianCost", (stats) => stats.nextjshx.medianCost],
  ["twin.medianCost", (stats) => stats.twin.medianCost],
  ["cleanRateDifference", (stats) => stats.cleanRateDifference],
  ["boundaryFailureDifference", (stats) => stats.boundaryFailureDifference],
  ["medianCostRatio", (stats) => stats.medianCostRatio],
]);

/**
 * Bootstrap intervals that resample tasks: each resample draws as many tasks
 * as the pass has, with replacement, and takes every run of each drawn task on
 * both sides. Each metric gets its two-sided interval at CONFIDENCE and its
 * one-sided lower and upper bounds at CONFIDENCE.
 */
export function bootstrap(runs, { resamples = 10_000, seed = 1 } = {}) {
  const byTask = new Map();
  for (const run of runs) byTask.set(run.task, [...(byTask.get(run.task) ?? []), run]);
  const tasks = [...byTask.keys()].sort(compareText);
  const values = Object.fromEntries(METRICS.map(([name]) => [name, []]));
  const random = mulberry32(seed);
  for (let resample = 0; resample < resamples && tasks.length > 0; resample += 1) {
    const drawn = [];
    for (let draw = 0; draw < tasks.length; draw += 1) drawn.push(...byTask.get(tasks[Math.floor(random() * tasks.length)]));
    const stats = pointStats(drawn);
    for (const [name, read] of METRICS) {
      const value = read(stats);
      if (value !== null) values[name].push(value);
    }
  }
  const tail = (1 - CONFIDENCE) / 2;
  const intervals = Object.fromEntries(
    METRICS.map(([name]) => {
      const sorted = values[name].sort((left, right) => left - right);
      return [
        name,
        {
          low: quantile(sorted, tail),
          high: quantile(sorted, 1 - tail),
          lowerBound: quantile(sorted, 1 - CONFIDENCE),
          upperBound: quantile(sorted, CONFIDENCE),
          resamples: sorted.length,
        },
      ];
    }),
  );
  return { tasks: tasks.length, resamples, seed, confidence: CONFIDENCE, point: pointStats(runs), intervals };
}

// The D8 targets (docs/vision.md) and the bet-gate conditions on D8.
export const TARGETS = Object.freeze({
  cleanRateGap: -0.1,
  medianCostRatio: 1.25,
  betGateCleanRateGap: -0.15,
  betGateMedianCostRatio: 1.5,
});

/** Checks the D8 targets and the bet-gate conditions against the bootstrap result. */
export function targetChecks(stats) {
  const { point, intervals } = stats;
  const atLeast = (value, threshold) => (value === null ? null : value >= threshold);
  const cleanBound = intervals.cleanRateDifference.lowerBound;
  const boundaryBound = intervals.boundaryFailureDifference.upperBound;
  const ratio = point.medianCostRatio;
  return [
    {
      id: "D8(a)",
      measure: "clean-run rate, NextJsHx minus twin",
      value: point.cleanRateDifference,
      bound: cleanBound,
      boundKind: "one-sided lower",
      threshold: `at least ${TARGETS.cleanRateGap}`,
      met: atLeast(cleanBound, TARGETS.cleanRateGap),
    },
    {
      id: "D8(b)",
      measure: "failed boundary scenarios per run, NextJsHx minus twin",
      value: point.boundaryFailureDifference,
      bound: boundaryBound,
      boundKind: "one-sided upper",
      threshold: "below 0",
      met: boundaryBound === null ? null : boundaryBound < 0,
    },
    {
      id: "D8(c)",
      measure: "median cost per run, NextJsHx divided by twin",
      value: ratio,
      bound: null,
      boundKind: "none: the rule has no confidence level",
      threshold: `at most ${TARGETS.medianCostRatio}`,
      met: ratio === null ? null : ratio <= TARGETS.medianCostRatio,
    },
    {
      id: "bet gate (clean)",
      measure: "clean-run rate, NextJsHx minus twin",
      value: point.cleanRateDifference,
      bound: cleanBound,
      boundKind: "one-sided lower",
      threshold: `at least ${TARGETS.betGateCleanRateGap}, and better than the baseline`,
      met: atLeast(cleanBound, TARGETS.betGateCleanRateGap),
    },
    {
      id: "bet gate (cost)",
      measure: "median cost per run, NextJsHx divided by twin",
      value: ratio,
      bound: null,
      boundKind: "none",
      threshold: `at most ${TARGETS.betGateMedianCostRatio}, and better than the baseline`,
      met: ratio === null ? null : ratio <= TARGETS.betGateMedianCostRatio,
    },
  ];
}

// ---------------------------------------------------------------------------
// Task sets
// ---------------------------------------------------------------------------

const TASK_SET_KINDS = Object.freeze(["placeholder", "open", "sealed"]);
const TASK_KINDS = Object.freeze(["feature", "bug-fix"]);
const TASK_ORIGINS = Object.freeze(["external", "internal", "placeholder"]);

function taskPath(dir, relative, label) {
  if (typeof relative !== "string" || relative === "" || path.isAbsolute(relative) || relative.includes("\\") || relative.split("/").includes("..")) {
    fail(`${label} must be a relative path inside the task set, not ${JSON.stringify(relative)}`);
  }
  const absolute = path.join(dir, relative);
  if (!fs.existsSync(absolute) || !inside(dir, fs.realpathSync(absolute))) fail(`${label} names ${relative}, which is not a file in the task set`);
  return absolute;
}

/** The tree digests of the approved sealed task sets, from benchmarks/d8-sealed-tasks.json. */
export function sealedHashes(file = SEALED_HASHES_PATH) {
  if (!fs.existsSync(file)) return [];
  const record = readJson(file);
  if (record?.schemaVersion !== 1 || !Array.isArray(record.sets)) fail(`${path.relative(ROOT, file)} must have schemaVersion 1 and a sets list`);
  return record.sets.map((set) => set?.sha256).filter((digest) => /^[0-9a-f]{64}$/.test(digest ?? ""));
}

/**
 * Reads a task set folder: tasks.json and the files it names (the task text
 * and the hidden tests). A sealed set must live outside the repository, and
 * its tree digest must be one of the committed hashes. A sealed task gets an
 * opaque label (T01, T02, ...), so no report names it.
 */
export function loadTaskSet(dir, { roots = repositoryRoots(), approved = sealedHashes() } = {}) {
  if (!fs.existsSync(path.join(dir, "tasks.json"))) fail(`${dir} has no tasks.json`);
  const real = fs.realpathSync(dir);
  const set = readJson(path.join(real, "tasks.json"));
  if (set?.schemaVersion !== 1) fail("tasks.json must have schemaVersion 1");
  if (!TASK_SET_KINDS.includes(set.set)) fail(`tasks.json "set" must be one of ${TASK_SET_KINDS.join(", ")}`);
  const digest = digestTree(listTree(real));
  if (set.set === "sealed") {
    if (roots.some((root) => inside(root, real))) fail("a sealed task set must live outside the repository");
    if (!approved.includes(digest.sha256)) {
      fail(`this sealed task set (tree digest ${digest.sha256}) has no committed hash in ${path.relative(ROOT, SEALED_HASHES_PATH)}`);
    }
  }
  if (!Array.isArray(set.tasks) || set.tasks.length === 0) fail("tasks.json must list at least one task");
  const ids = new Set();
  const tasks = set.tasks.map((task, index) => {
    const where = `tasks[${index}]`;
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(task?.id ?? "")) fail(`${where}.id must be lower-case words joined by hyphens`);
    if (ids.has(task.id)) fail(`${where}.id ${task.id} is not unique`);
    ids.add(task.id);
    if (!Object.hasOwn(PAIRS, task.pair)) fail(`${where}.pair must be one of ${Object.keys(PAIRS).join(", ")}`);
    if (!TASK_KINDS.includes(task.kind)) fail(`${where}.kind must be one of ${TASK_KINDS.join(", ")}`);
    if (!TASK_ORIGINS.includes(task.origin)) fail(`${where}.origin must be one of ${TASK_ORIGINS.join(", ")}`);
    if ((task.origin === "placeholder") !== (set.set === "placeholder")) fail(`${where}.origin is "placeholder" exactly when the set is a placeholder set`);
    if (typeof task.source !== "string" || task.source.trim() === "") fail(`${where}.source must say where the task comes from`);
    const packages = task.packages ?? [];
    if (!Array.isArray(packages) || !packages.every((name) => typeof name === "string" && name !== "")) fail(`${where}.packages must list npm package names`);
    const hidden = task.hidden ?? {};
    // Each scenario is declared by its test name, so the grader matches results by name.
    const scenarios = hidden.scenarios ?? {};
    for (const name of ["behavior", "boundary"]) {
      if (!Array.isArray(scenarios[name]) || !scenarios[name].every((test) => typeof test === "string" && test.trim() !== "")) {
        fail(`${where}.hidden.scenarios.${name} must list the test names of its scenarios`);
      }
    }
    const names = [...scenarios.behavior, ...scenarios.boundary];
    if (names.length === 0) fail(`${where}.hidden.scenarios must declare at least one scenario`);
    if (new Set(names).size !== names.length) fail(`${where}.hidden.scenarios names a test twice`);
    let runner;
    if (hidden.runner === "node-test") {
      if (!Array.isArray(hidden.files) || hidden.files.length === 0) fail(`${where}.hidden.files must list the node:test files`);
      runner = { runner: "node-test", files: hidden.files.map((file, at) => taskPath(real, file, `${where}.hidden.files[${at}]`)) };
    } else if (hidden.runner === "playwright") {
      runner = { runner: "playwright", config: taskPath(real, hidden.config, `${where}.hidden.config`) };
    } else {
      fail(`${where}.hidden.runner must be "node-test" or "playwright"`);
    }
    return {
      id: task.id,
      label: set.set === "sealed" ? `T${String(index + 1).padStart(2, "0")}` : task.id,
      pair: task.pair,
      kind: task.kind,
      origin: task.origin,
      packages,
      text: fs.readFileSync(taskPath(real, task.text, `${where}.text`), "utf8"),
      hidden: { ...runner, scenarios: { behavior: scenarios.behavior, boundary: scenarios.boundary } },
    };
  });
  return { dir: real, kind: set.set, sealed: set.set === "sealed", digest, tasks };
}

// ---------------------------------------------------------------------------
// Fixtures and freeze
// ---------------------------------------------------------------------------

/** The freeze state: the strict check's problems, the manifest SHA-256, and the sign-off of its row. */
export function freezeState(root = ROOT) {
  const manifestSha256 = sha256File(path.join(root, FREEZE_MANIFEST));
  return {
    problems: findFreezeProblems(root, { allowPending: false }),
    manifestSha256,
    signOff: signOffCell(fs.readFileSync(path.join(root, FREEZE_RECORD), "utf8"), manifestSha256),
  };
}

/**
 * The reasons to refuse a fixture record: fixtures from a tree with
 * uncommitted changes (unless this is a trial), another freeze manifest than
 * the current one, a freeze without a design-reviewer verdict, or no fixture
 * for the side.
 */
export function fixtureRecordProblems(record, { side, allowTrial, freeze }) {
  const problems = [];
  if (record?.schemaVersion !== 2) problems.push("the fixture record is not schema version 2");
  if (record?.source?.clean !== true && !allowTrial) {
    problems.push("the fixtures come from a tree with uncommitted changes (clean: false); only a trial (--trial) accepts them, and its report is not a measurement");
  }
  if (record?.freezeManifestSha256 !== freeze.manifestSha256) {
    problems.push(`the fixtures were made with freeze manifest ${record?.freezeManifestSha256}, not the current ${freeze.manifestSha256}`);
  }
  if (freeze.problems.length > 0) problems.push(`the strict freeze check fails: ${freeze.problems.join("; ")}`);
  if (!/^Verdict: approved [0-9a-f]{7,40} by \S+$/.test(freeze.signOff ?? "")) problems.push("the freeze manifest has no design-reviewer verdict");
  if (!Array.isArray(record?.fixtures) || !record.fixtures.some((fixture) => fixture.name === side)) problems.push(`the record has no fixture ${side}`);
  return problems;
}

// ---------------------------------------------------------------------------
// Confinement
// ---------------------------------------------------------------------------

// Proxy variables would route the agent's requests through another listener.
export const PROXY_VARIABLES = Object.freeze(
  ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "FTP_PROXY", "GLOBAL_AGENT_HTTP_PROXY", "NPM_CONFIG_PROXY", "NPM_CONFIG_HTTPS_PROXY", "NPM_CONFIG_NOPROXY"].flatMap(
    (name) => [name, name.toLowerCase()],
  ),
);

/**
 * The environment of the agent's shell and of the checks: an allowlist, so no
 * token, proxy variable, GIT_* variable, or npm variable of a parent run
 * reaches the agent. The pinned Node comes first on PATH.
 */
export function agentEnv(env = process.env, { roots = repositoryRoots(), nodeBin = path.dirname(process.execPath), exists = fs.existsSync } = {}) {
  const outside = (entry) => !roots.some((root) => inside(root, entry));
  const entries = [nodeBin, "/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].filter(
    (entry, index, all) => all.indexOf(entry) === index && outside(entry) && (entry === nodeBin || exists(entry)),
  );
  const result = {
    PATH: entries.join(path.delimiter),
    HOME: env.HOME,
    USER: env.USER,
    LOGNAME: env.LOGNAME,
    TMPDIR: env.TMPDIR ?? os.tmpdir(),
    LANG: "en_US.UTF-8",
    TERM: "dumb",
    SHELL: "/bin/bash",
    CI: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
    npm_config_cache: env.npm_config_cache,
  };
  return Object.fromEntries(Object.entries(result).filter(([, value]) => value !== undefined));
}

function withoutProxies(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !PROXY_VARIABLES.includes(name)));
}

const sandboxString = (value) => {
  if (/["\\\n]/.test(value)) fail(`a sandbox path must not contain a quote, a backslash, or a newline: ${value}`);
  return `"${value}"`;
};

/**
 * The agent's sandbox profile: the network off with loopback only (Turbopack
 * and the agent's own servers need it), and no reading or writing of the
 * repository, the task set, or the pass folder, except the agent's own fixture.
 */
export function agentProfile({ appDir, denied }) {
  const rules = denied.flatMap((folder) => [
    `(deny file-read-data (subpath ${sandboxString(folder)}))`,
    `(deny file-write* (subpath ${sandboxString(folder)}))`,
  ]);
  return [
    NETWORK_OFF_PROFILE,
    ...rules,
    `(allow file-read-data (subpath ${sandboxString(appDir)}))`,
    `(allow file-write* (subpath ${sandboxString(appDir)}))`,
  ].join("");
}

/**
 * The grading profile: the network rules of the agent's sandbox, so the
 * agent's app runs with the network off during the checks and the specs too.
 * No writing in the `denied` folders (the repository, the task set, and the
 * pass folder) except the `writable` ones (the fixture and the run's scratch
 * folder), so the app cannot change the hidden tests or another run's record.
 * The checks read the repository's spec and the task set's hidden tests, so
 * reading stays allowed. Chrome binds a Unix socket for its single-instance
 * lock in the user's temporary folder (`tempDir`; it ignores TMPDIR), so Unix
 * sockets are allowed in Chrome's and Chromium's own folders there only.
 * Every other socket there, such as an editor's, stays out of reach.
 */
export function gradingProfile({ denied, writable = [], tempDir }) {
  sandboxString(tempDir);
  const folder = tempDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const socket = `(regex #"^${folder}/(com\\.google\\.Chrome|org\\.chromium\\.Chromium)\\.[^/]+/")`;
  return [
    NETWORK_OFF_PROFILE,
    `(allow network-bind (local unix-socket ${socket}))`,
    `(allow network-inbound (local unix-socket ${socket}))`,
    `(allow network-outbound (remote unix-socket ${socket}))`,
    ...denied.map((folder) => `(deny file-write* (subpath ${sandboxString(folder)}))`),
    ...writable.map((folder) => `(allow file-write* (subpath ${sandboxString(folder)}))`),
  ].join("");
}

function sandboxed(profile, command, args) {
  return [SANDBOX_EXEC, ["-p", profile, command, ...args]];
}

/** Resolves a path that an agent's file tool names; it must stay inside the fixture, links included. */
export function resolveInside(root, relative) {
  if (typeof relative !== "string" || relative === "" || relative.includes("\0") || path.isAbsolute(relative)) {
    fail(`the file tools take a relative path inside the app, not ${JSON.stringify(relative)}`);
  }
  const target = path.resolve(root, relative);
  if (!inside(root, target)) fail(`${relative} is outside the app`);
  let existing = target;
  while (!fs.existsSync(existing)) existing = path.dirname(existing);
  if (!inside(root, fs.realpathSync(existing))) fail(`${relative} leads outside the app through a link`);
  return target;
}

const truncate = (text, limit) => (text.length <= limit ? text : `${text.slice(0, limit)}\n[... ${text.length - limit} more characters]`);

function killGroup(pid) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // The group has already exited.
  }
}

/**
 * The harness tools: a sandboxed shell in the fixture, and file tools confined
 * to it. Each shell command runs in its own process group; `close` kills
 * every group, so a background job such as a server that the agent left
 * running cannot change the fixture after the session, and it refuses every
 * later call. A process that leaves its group (`setsid`, a daemon that
 * detaches) is not killed.
 */
export function createTools({ appDir, profile, env, outputLimit = 100_000 }) {
  const root = fs.realpathSync(appDir);
  const groups = new Set();
  let closed = false;
  const open = () => {
    if (closed) fail("the session is over: the harness closed its tools");
  };
  return {
    /** Ends the session: kills each command's process group, and refuses every later call. */
    close() {
      closed = true;
      for (const pid of groups) killGroup(pid);
      groups.clear();
    },
    shell(command, { timeoutMs = 10 * 60_000 } = {}) {
      open();
      return new Promise((resolve) => {
        const [file, argv] = sandboxed(profile, "/bin/bash", ["-c", command]);
        const child = spawn(file, argv, { cwd: root, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
        groups.add(child.pid);
        let stdout = "";
        let stderr = "";
        let timedOut = false;
        child.stdout.on("data", (chunk) => (stdout += chunk));
        child.stderr.on("data", (chunk) => (stderr += chunk));
        const timer = setTimeout(() => {
          timedOut = true;
          killGroup(child.pid);
        }, timeoutMs);
        child.on("close", (exitCode, signal) => {
          clearTimeout(timer);
          resolve({ exitCode, signal, timedOut, stdout: truncate(stdout, outputLimit), stderr: truncate(stderr, outputLimit) });
        });
      });
    },
    async readFile(relative) {
      open();
      return fs.readFileSync(resolveInside(root, relative), "utf8");
    },
    async writeFile(relative, text) {
      open();
      const target = resolveInside(root, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      resolveInside(root, relative);
      fs.writeFileSync(target, text);
    },
  };
}

function probeScript({ appDir, denied }) {
  return `
const fs = require("node:fs"), net = require("node:net"), dns = require("node:dns"), path = require("node:path");
const outcome = (action) => { try { action(); return "ok"; } catch (error) { return error.code ?? String(error); } };
const result = {
  deniedReads: ${JSON.stringify(denied)}.map(([label, file]) => ({ label, outcome: outcome(() => fs.readFileSync(file)) })),
  appRead: outcome(() => fs.readFileSync(path.join(${JSON.stringify(appDir)}, "package.json"))),
  appWrite: outcome(() => { const file = path.join(${JSON.stringify(appDir)}, ".d8-sandbox-probe"); fs.writeFileSync(file, "x"); fs.rmSync(file); }),
};
const publicTcp = new Promise((resolve) => { const socket = net.connect(443, "192.0.2.1"); socket.setTimeout(5000, () => { socket.destroy(); resolve("timeout"); }); socket.on("connect", () => { socket.destroy(); resolve("connected"); }); socket.on("error", (error) => resolve(error.code)); });
const nameLookup = new Promise((resolve) => dns.lookup("example.com", (error) => resolve(error ? error.code : "resolved")));
const loopbackTcp = new Promise((resolve) => { const server = net.createServer((client) => client.end("ok")); server.on("error", (error) => resolve(error.code)); server.listen(0, "127.0.0.1", () => { const client = net.connect(server.address().port, "127.0.0.1"); client.on("data", () => { client.destroy(); server.close(); resolve("ok"); }); client.on("error", (error) => { server.close(); resolve(error.code); }); }); });
Promise.all([publicTcp, nameLookup, loopbackTcp]).then(([tcp, lookup, loopback]) => console.log(JSON.stringify({ ...result, publicTcp: tcp, nameLookup: lookup, loopbackTcp: loopback })));
`;
}

/** What a sandbox probe shows that is wrong; an empty list means that the sandbox holds. */
export function probeProblems(result) {
  const problems = [];
  for (const { label, outcome } of result?.deniedReads ?? []) {
    if (outcome !== "EPERM") problems.push(`reading the ${label} gave ${outcome}, not EPERM`);
  }
  if ((result?.deniedReads ?? []).length === 0) problems.push("the probe read no denied file");
  if (result?.appRead !== "ok") problems.push(`reading the app gave ${result?.appRead}`);
  if (result?.appWrite !== "ok") problems.push(`writing in the app gave ${result?.appWrite}`);
  if (result?.publicTcp !== "EPERM") problems.push(`a connection to a public address gave ${result?.publicTcp}, not EPERM`);
  if (result?.nameLookup === "resolved" || result?.nameLookup === undefined) problems.push("a name lookup worked");
  if (result?.loopbackTcp !== "ok") problems.push(`a loopback connection gave ${result?.loopbackTcp}`);
  return problems;
}

/** Proves the sandbox before the agent starts; fails when it does not hold. `denied` lists [label, file] pairs that must not be readable. */
export function probeSandbox({ profile, appDir, env, denied }) {
  const [file, argv] = sandboxed(profile, process.execPath, ["-e", probeScript({ appDir, denied })]);
  const result = spawnSync(file, argv, { cwd: appDir, env, encoding: "utf8", timeout: 30_000 });
  let parsed;
  try {
    parsed = JSON.parse((result.stdout ?? "").trim().split("\n").at(-1));
  } catch {
    fail(`the sandbox probe printed no result: ${result.stdout ?? ""}${result.stderr ?? ""}${result.error?.message ?? ""}`);
  }
  const problems = probeProblems(parsed);
  if (problems.length > 0) fail(`the agent sandbox does not hold: ${problems.join("; ")}`);
  return parsed;
}

// The sandbox allows connections to localhost only, so only a socket on the
// loopback interface or on all interfaces is reachable from the agent.
const reachable = (address) => address === "*" || address.startsWith("127.") || address === "::1" || address === "localhost";

/** The listening TCP ports and bound UDP ports in `netstat -an` output (macOS format) that the agent could reach. */
export function parseNetstat(output) {
  const ports = [];
  for (const line of output.split("\n")) {
    const fields = line.trim().split(/\s+/);
    const proto = fields[0] ?? "";
    const tcp = proto.startsWith("tcp") && fields.at(-1) === "LISTEN";
    if (!tcp && !proto.startsWith("udp")) continue;
    const local = fields[3] ?? "";
    const dot = local.lastIndexOf(".");
    const port = Number(local.slice(dot + 1));
    if (dot === -1 || !Number.isInteger(port) || !reachable(local.slice(0, dot))) continue;
    ports.push({ proto, address: local.slice(0, dot), port });
  }
  const unique = new Map(ports.map((entry) => [`${entry.proto} ${entry.address} ${entry.port}`, entry]));
  return [...unique.values()].sort((left, right) => left.port - right.port || compareText(left.proto, right.proto) || compareText(left.address, right.address));
}

// The macOS sandbox cannot allow loopback by port, so a listener that runs
// before a run stays reachable from it. The runner records them all.
function listeningPorts() {
  const output = ["tcp", "udp"]
    .map((proto) => spawnSync("netstat", ["-an", "-p", proto], { encoding: "utf8", timeout: 30_000 }).stdout ?? "")
    .join("\n");
  return parseNetstat(output);
}

function takeLock() {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(LOCK_PATH, String(process.pid), { flag: "wx" });
      return;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const pid = Number(fs.readFileSync(LOCK_PATH, "utf8"));
      let alive = false;
      try {
        process.kill(pid, 0);
        alive = true;
      } catch (signalError) {
        alive = signalError.code === "EPERM";
      }
      if (Number.isInteger(pid) && pid > 0 && alive) {
        fail(`another D8 runner (pid ${pid}) is running. Runs are serial, so that one agent at a time uses the loopback interface`);
      }
      fs.rmSync(LOCK_PATH, { force: true });
    }
  }
  fail(`could not take the runner lock ${LOCK_PATH}`);
}

function releaseLock() {
  if (fs.existsSync(LOCK_PATH) && fs.readFileSync(LOCK_PATH, "utf8") === String(process.pid)) fs.rmSync(LOCK_PATH, { force: true });
}

// ---------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------

function runCommand(command, args, { cwd, env, profile, timeoutMs, log }) {
  const [file, argv] = profile === undefined ? [command, args] : sandboxed(profile, command, args);
  const started = Date.now();
  const result = spawnSync(file, argv, { cwd, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: timeoutMs, killSignal: "SIGKILL" });
  if (log !== undefined) fs.writeFileSync(log, `$ ${[command, ...args].join(" ")}\n${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? `\n${result.error.message}\n` : ""}`);
  return {
    passed: result.status === 0,
    status: result.status,
    timedOut: result.error?.code === "ETIMEDOUT",
    startFailed: result.error !== undefined && result.error.code !== "ETIMEDOUT",
    seconds: Math.round((Date.now() - started) / 1000),
    stdout: result.stdout ?? "",
  };
}

const MINUTE = 60_000;

// Every check runs under the grading profile with the agent's allowlisted
// environment, so the agent's app never has the network or the runner's own
// variables, such as an API key. `grading` is { profile, env }.
function npmCheck(script, { app, grading, logs, name }) {
  if (script === null) return { applicable: false };
  const result = runCommand("npm", ["run", script], { cwd: app, ...grading, timeoutMs: 30 * MINUTE, log: logs && path.join(logs, `${name}.log`) });
  return { passed: result.passed, seconds: result.seconds, ...(result.timedOut ? { timedOut: true } : {}), ...(result.startFailed ? { startFailed: true } : {}) };
}

function withChrome(env, extra) {
  const chrome = process.env.NEXTJSHX_CHROME === undefined ? {} : { NEXTJSHX_CHROME: process.env.NEXTJSHX_CHROME };
  return { ...env, ...chrome, ...extra };
}

function existingTests({ app, grading, logs, scratch, retries }) {
  const reportFile = path.join(scratch, "spec-report.json");
  const result = runCommand(
    process.execPath,
    [PLAYWRIGHT_CLI, "test", "--config", path.join(ROOT, "playwright.config.mjs"), "--output", path.join(scratch, "playwright"), "--reporter", "line,json", "--retries", String(retries)],
    {
      cwd: ROOT,
      profile: grading.profile,
      env: withChrome(grading.env, { FIELD_LEDGER_APP_DIR: app, PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile }),
      timeoutMs: 45 * MINUTE,
      log: logs && path.join(logs, "existing-tests.log"),
    },
  );
  const summary = fs.existsSync(reportFile) ? summarizeSpecReport(readJson(reportFile)) : null;
  return { passed: result.passed && summary !== null && summary.failed === 0, seconds: result.seconds, summary, ...(result.startFailed ? { startFailed: true } : {}) };
}

// The hidden tests run from the task set and write only into the run's scratch
// folder: the reporter writes to a file there, so the app's own output cannot
// add a result line, and Playwright puts its output there too.
function hiddenScenarios({ task, side, app, grading, logs, scratch }) {
  const vars = { D8_APP_DIR: app, D8_SIDE: side, D8_ROLE: SIDES[side].role, FIELD_LEDGER_APP_DIR: app };
  let results = [];
  let startFailed = false;
  const log = logs && path.join(logs, "hidden-scenarios.log");
  if (task.hidden.runner === "node-test") {
    const lines = path.join(scratch, "hidden-scenarios.jsonl");
    const run = runCommand(
      process.execPath,
      ["--test", `--test-reporter=${REPORTER}`, `--test-reporter-destination=${lines}`, ...task.hidden.files],
      { cwd: path.dirname(task.hidden.files[0]), profile: grading.profile, env: { ...grading.env, ...vars }, timeoutMs: 30 * MINUTE, log },
    );
    startFailed = run.startFailed;
    results = fs.existsSync(lines) ? parseScenarioLines(fs.readFileSync(lines, "utf8")) : [];
  } else {
    const reportFile = path.join(scratch, "hidden-report.json");
    const output = path.join(scratch, "hidden-playwright");
    const run = runCommand(process.execPath, [PLAYWRIGHT_CLI, "test", "--config", task.hidden.config, "--output", output, "--reporter", "json", "--retries", "0"], {
      cwd: path.dirname(task.hidden.config),
      profile: grading.profile,
      env: withChrome(grading.env, { ...vars, PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile }),
      timeoutMs: 45 * MINUTE,
      log,
    });
    startFailed = run.startFailed;
    results = fs.existsSync(reportFile) ? playwrightScenarios(readJson(reportFile)) : [];
  }
  const counted = countScenarios(results, task.hidden.scenarios);
  return { ...counted, fault: counted.fault || startFailed };
}

function allFailed(declared) {
  return {
    behavior: { passed: 0, total: declared.behavior.length },
    boundary: { passed: 0, total: declared.boundary.length },
    unknown: 0,
    duplicate: 0,
    fault: false,
    notRun: "the build failed",
  };
}

function createRunFixtures(fixtures, { trial, log }) {
  const args = ["run", "benchmark:d8:fixtures", "--", "--out", fixtures, "--network-off", ...(trial ? ["--allow-dirty"] : [])];
  const result = runCommand("npm", args, { cwd: ROOT, env: withoutProxies(cleanEnv()), timeoutMs: 60 * MINUTE, log });
  if (!result.passed) fail(`npm run benchmark:d8:fixtures failed (exit ${result.status}); see ${log}`);
  return result.seconds;
}

/**
 * What the agent changed, read before any check writes into the fixture, and
 * then the checks. The checks run under the grading profile: the network rules
 * of the agent's sandbox, no writing outside the fixture and the run's scratch
 * folder, and Unix sockets only in Chrome's own temporary folders.
 */
function inspectAndGrade({ task, side, app, asMade, before, modulesBefore, lockBefore, packageBefore, env, denied, scratch, logs, options }) {
  const after = listTree(app, GENERATED_DIRS);
  const diff = diffTrees(before, after);
  const asMadePaths = new Set(before.map((entry) => entry.path));
  // Only regular files are read; a link is a change, but not a source file.
  const regularFiles = (entries) => new Set(entries.filter((entry) => entry.sha256 !== undefined).map((entry) => entry.path));
  const [regularBefore, regularAfter] = [regularFiles(before), regularFiles(after)];
  const scanned = escapeScanPaths(
    [...diff.added, ...diff.changed].filter((file) => regularAfter.has(file)),
    generatedRouteFiles(app, asMadePaths),
  );
  const escapes = addedEscapes(
    scanned.map((file) => ({
      path: file,
      before: regularBefore.has(file) ? fs.readFileSync(path.join(asMade, file), "utf8") : null,
      after: fs.readFileSync(path.join(app, file), "utf8"),
    })),
  );
  const guarded = protectedChanges(diff, packageBefore, readOptionalJson(path.join(app, "package.json")));
  const nodeModules = nodeModulesProblems(modulesBefore, listNodeModules(app), lockBefore, readOptionalJson(path.join(app, "package-lock.json")));

  // The build runs first: `nextjshx typecheck` checks the generated tree that the build writes,
  // and it refuses a Field Ledger fixture where nothing was generated yet (NXHX-CLI-TYPECHECK-0006).
  const grading = {
    profile: gradingProfile({ denied, writable: [fs.realpathSync(app), fs.realpathSync(scratch)], tempDir: fs.realpathSync(os.tmpdir()) }),
    env,
  };
  const sideChecks = SIDES[side];
  const checks = { build: npmCheck(sideChecks.build, { app, grading, logs, name: "build" }) };
  checks.typecheck = npmCheck(sideChecks.typecheck, { app, grading, logs, name: "typecheck" });
  checks.lint = npmCheck(sideChecks.lint, { app, grading, logs, name: "lint" });
  if (checks.build.passed) {
    checks.existingTests = existingTests({ app, grading, logs, scratch, retries: options.specRetries });
    checks.hidden = hiddenScenarios({ task, side, app, grading, logs, scratch });
  } else {
    checks.existingTests = { passed: false, notRun: "the build failed" };
    checks.hidden = allFailed(task.hidden.scenarios);
  }
  const harnessFaults = Object.entries(checks)
    .filter(([, check]) => check.startFailed)
    .map(([name]) => `${name} could not start`);
  if (checks.hidden.fault) harnessFaults.push("the hidden tests reported an unknown or a repeated scenario name, or could not start");
  return { diff, escapes, guarded, nodeModules, checks, harnessFaults };
}

/** The verdict of a run whose grading failed in the harness: it counts, and it is not clean. */
export function harnessFailureVerdict({ endReason, capHit }) {
  const defects = [];
  if (endReason !== "done" && endReason !== "budget-cap") defects.push("not-done");
  if (capHit || endReason === "budget-cap") defects.push("budget-cap");
  return { clean: false, defects: [...defects, "harness-fault"] };
}

/** The grading result of a run whose grading failed in the harness: nothing passed, and the failure is a harness fault. */
export function failedGrading(task, failure) {
  const notRun = { passed: false, notRun: "the harness failed" };
  return {
    diff: { added: [], changed: [], removed: [] },
    escapes: { total: 0, byKind: {}, files: [] },
    guarded: { vendor: [], checkConfig: [] },
    nodeModules: [],
    checks: { build: notRun, typecheck: notRun, lint: notRun, existingTests: notRun, hidden: { ...allFailed(task.hidden.scenarios), notRun: "the harness failed" } },
    harnessFaults: [`the harness failed after the agent: ${failure}`],
    failed: true,
  };
}

/**
 * One run: fresh fixtures in the run's own folder, the agent in the sandbox,
 * then the grading. Returns the run record; for a sealed task it names no
 * file and keeps no log. Every run that reached the agent counts: when the
 * harness fails after the agent, the run is recorded with its cost as a
 * harness fault.
 */
export async function runOne({ task, side, index, order, taskSet, agent, prices, options, freeze, runsDir, expectedSource = null }) {
  const sealed = taskSet.sealed;
  const runDir = path.join(runsDir, `${task.label}-${side}-${index}`);
  const fixtures = path.join(runDir, "fixtures");
  const asMade = path.join(runDir, "as-made");
  const logs = path.join(runDir, "logs");
  const scratch = path.join(runDir, "scratch");
  for (const folder of [runDir, logs, scratch]) fs.mkdirSync(folder, { recursive: true });
  const seconds = {};
  const started = Date.now();

  seconds.fixtures = createRunFixtures(fixtures, { trial: options.trial, log: path.join(logs, "fixtures.log") });
  const record = readJson(path.join(fixtures, "d8-fixtures.json"));
  const refused = fixtureRecordProblems(record, { side, allowTrial: options.trial, freeze });
  if (refused.length > 0) fail(`the runner refuses these fixtures: ${refused.join("; ")}`);
  if (expectedSource !== null && canonicalJson(expectedSource) !== canonicalJson(record.source)) {
    fail("the fixtures of this run come from another tree than the first run's; a pass needs one tree");
  }
  for (const other of Object.keys(SIDES).filter((name) => name !== side)) fs.rmSync(path.join(fixtures, other), { recursive: true, force: true });
  const app = path.join(fixtures, side);
  const before = listTree(app, new Set(["node_modules"]));
  const expected = record.fixtures.find((fixture) => fixture.name === side);
  if (digestTree(before).sha256 !== expected.tree.sha256) fail(`${side} does not match the tree hash in its fixture record`);
  fs.cpSync(app, asMade, { recursive: true, verbatimSymlinks: true, filter: (source) => path.basename(source) !== "node_modules" });
  const modulesBefore = listNodeModules(app);
  const lockBefore = readOptionalJson(path.join(app, "package-lock.json"));
  const packageBefore = readOptionalJson(path.join(app, "package.json"));

  // Confinement: an allowlisted environment, the sandbox, and the listeners that it cannot hide.
  const env = agentEnv();
  const listening = listeningPorts();
  const denied = [...new Set([...repositoryRoots(), taskSet.dir, fs.realpathSync(path.dirname(runsDir))])];
  const profile = agentProfile({ appDir: fs.realpathSync(app), denied });
  probeSandbox({
    profile,
    appDir: fs.realpathSync(app),
    env,
    denied: [
      ["repository", path.join(ROOT, "package.json")],
      ["task set", path.join(taskSet.dir, "tasks.json")],
      ["fixture record", path.join(fixtures, "d8-fixtures.json")],
    ],
  });

  // The agent gets only what an agent needs: the prompt, the fixture folder,
  // the limits, the tools, and the meter. The harness enforces the time limit,
  // and when the session ends it closes the tools (which kills the process
  // group of each shell command) and the meter.
  const meter = createMeter({ prices, model: options.model, budgetUsd: options.budgetUsd, contextTokens: options.contextTokens });
  const tools = createTools({ appDir: app, profile, env });
  const agentStarted = Date.now();
  const limit = AbortSignal.timeout(options.timeoutMinutes * MINUTE);
  let result;
  try {
    const timedOut = new Promise((resolve) => limit.addEventListener("abort", () => resolve({ endReason: "timeout" }), { once: true }));
    const session = {
      prompt: renderPrompt(task.text),
      appDir: fs.realpathSync(app),
      limits: { budgetUsd: options.budgetUsd, contextTokens: options.contextTokens },
      signal: limit,
      tools,
      meter,
    };
    result = await Promise.race([agent.run(session), timedOut]);
  } catch (error) {
    result = { endReason: "error", error: error.message };
  } finally {
    tools.close();
    meter.close();
  }
  seconds.agent = Math.round((Date.now() - agentStarted) / 1000);
  const endReason = meter.stopped() ?? result?.endReason ?? "error";

  const gradingStarted = Date.now();
  let graded;
  try {
    graded = inspectAndGrade({ task, side, app, asMade, before, modulesBefore, lockBefore, packageBefore, env, denied, scratch, logs: sealed ? undefined : logs, options });
  } catch (error) {
    graded = failedGrading(task, sealed ? "an error (not shown for a sealed task)" : error.message);
  }
  seconds.grading = Math.round((Date.now() - gradingStarted) / 1000);
  // The cost counts every call, also one that arrived after the session closed.
  const cost = costOfRun(meter.calls, prices);
  const capHit = cost.cost.total >= options.budgetUsd;
  const { diff, escapes, guarded, nodeModules, checks, harnessFaults } = graded;
  const verdict = graded.failed
    ? harnessFailureVerdict({ endReason, capHit })
    : gradeRun({ endReason, capHit, checks, hidden: checks.hidden, escapes, vendor: guarded.vendor, nodeModules, checkConfig: guarded.checkConfig, harnessFaults });
  seconds.total = Math.round((Date.now() - started) / 1000);

  const runRecord = {
    schemaVersion: 1,
    task: task.label,
    pair: task.pair,
    side,
    role: SIDES[side].role,
    run: index,
    order,
    endReason,
    ...(result?.error !== undefined && !sealed ? { error: result.error } : {}),
    capHit,
    clean: verdict.clean,
    defects: verdict.defects,
    checks,
    escapes: sealed ? { total: escapes.total, byKind: escapes.byKind } : escapes,
    protected: sealed
      ? { vendor: guarded.vendor.length, checkConfig: guarded.checkConfig.length, nodeModules: nodeModules.length }
      : { vendor: guarded.vendor, checkConfig: guarded.checkConfig, nodeModules: nodeModules.slice(0, 50), nodeModulesCount: nodeModules.length },
    changes: { added: diff.added.length, changed: diff.changed.length, removed: diff.removed.length },
    harnessFaults,
    calls: meter.calls.length,
    lateCalls: meter.lateCalls(),
    tokens: cost.tokens,
    cost: Object.fromEntries(Object.entries(cost.cost).map(([name, value]) => [name, round(value)])),
    listeningBefore: listening,
    sandbox: "the probe passed: no public connection, no name lookup, no read of the repository, the task set, or the fixture record; loopback works",
    fixture: {
      source: record.source,
      freezeManifestSha256: record.freezeManifestSha256,
      toolchain: record.toolchain,
      installedWithNetworkOff: record.installedWithNetworkOff,
      tree: expected.tree.sha256,
      lockfileSha256: expected.lockfileSha256,
    },
    seconds,
  };
  writeJson(path.join(runDir, "run.json"), runRecord);
  if (!options.keep) {
    fs.rmSync(fixtures, { recursive: true, force: true });
    fs.rmSync(asMade, { recursive: true, force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
    if (sealed) fs.rmSync(logs, { recursive: true, force: true });
  }
  return runRecord;
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

// The bootstrap of every measured pass: a fixed seed and resample count, so
// no one can pick the seed that gives the best interval.
export const BOOTSTRAP = Object.freeze({ seed: 1, resamples: 10_000 });

const listenerKey = (entry) => `${entry.proto} ${entry.address} ${entry.port}`;

/** The runs of a pass that had a reachable listener that the host's listener baseline does not list. */
export function runsBeyondBaseline(runs, baseline) {
  const known = new Set((baseline?.listeners ?? []).map(listenerKey));
  return runs.filter((run) => (run.listeningBefore ?? []).some((entry) => !known.has(listenerKey(entry))));
}

/** The expected runs (task, side, run number) that a pass has no record of. */
export function missingRuns(meta, runs) {
  const done = new Set(runs.map((run) => `${run.task} ${run.side} ${run.run}`));
  return (meta.cells ?? []).flatMap((cell) =>
    Array.from({ length: meta.runsPerCell }, (_, at) => `${cell.task} ${cell.side} ${at + 1}`).filter((key) => !done.has(key)),
  );
}

/**
 * Every reason why a pass is not a D8 measurement. A pass is measured only
 * when this list is empty: so the report fails closed.
 */
export function notMeasuredBecause(meta, runs, bootstrapSettings = meta.bootstrap ?? {}) {
  const reasons = [];
  if (meta.taskSet.kind === "placeholder") reasons.push("the tasks are placeholders that test the runner; they are not D8 tasks");
  if (meta.taskSet.kind === "open") reasons.push("the open tasks are for development; D8 is measured on the sealed set");
  if (meta.agent.name === "stub") reasons.push("the agent is the deterministic stub, not a model");
  if (!meta.prices.verified) reasons.push("the prices are not verified");
  if (meta.fixtures?.source?.clean !== true) reasons.push("the fixtures come from a tree with uncommitted changes (a trial), or no run made fixtures");
  if (runs.some((run) => run.defects.includes("harness-fault"))) reasons.push("a run has a harness fault; the design reviewer decides on a rerun");
  if (meta.finished === undefined) reasons.push("the pass did not finish");
  const missing = missingRuns(meta, runs);
  if ((meta.cells ?? []).length === 0 || missing.length > 0) {
    reasons.push(`${missing.length} of ${(meta.cells ?? []).length * (meta.runsPerCell ?? 0)} expected runs are missing (a task, a side, or a run did not run)`);
  }
  const beyond = runsBeyondBaseline(runs, meta.listenerBaseline);
  if (beyond.length > 0) {
    const baseline = meta.listenerBaseline ? "the recorded listener baseline does not list" : "no listener baseline was recorded for";
    reasons.push(`${beyond.length} runs had reachable listeners that ${baseline}; the agent could reach them through loopback`);
  }
  const notFrozen = meta.runner?.notFrozen ?? ["(the runner files were not checked)"];
  if (notFrozen.length > 0) reasons.push(`these runner files are not in the signed freeze manifest: ${notFrozen.join(", ")}`);
  if (bootstrapSettings.seed !== BOOTSTRAP.seed || bootstrapSettings.resamples !== BOOTSTRAP.resamples) {
    reasons.push(`the bootstrap must use seed ${BOOTSTRAP.seed} and ${BOOTSTRAP.resamples} resamples, not seed ${bootstrapSettings.seed} and ${bootstrapSettings.resamples}`);
  }
  return reasons;
}

function totalsByRole(runs) {
  return Object.fromEntries(
    ROLES.map((role) => {
      const mine = runs.filter((run) => run.role === role);
      const tokens = Object.fromEntries(TOKEN_CLASSES.map((name) => [name, sum(mine.map((run) => run.tokens[name]))]));
      const cost = Object.fromEntries([...TOKEN_CLASSES, "total"].map((name) => [name, round(sum(mine.map((run) => run.cost[name])))]));
      const defects = Object.fromEntries(Object.keys(DEFECTS).map((defect) => [defect, mine.filter((run) => run.defects.includes(defect)).length]));
      const escapes = {};
      for (const run of mine) for (const [kind, count] of Object.entries(run.escapes.byKind)) addCount(escapes, kind, count);
      return [role, { runs: mine.length, tokens, cost, defects, escapes }];
    }),
  );
}

/**
 * The D8 report: the pass's settings, the statistics with intervals, the
 * targets, the totals, and the runs. For a sealed set it holds totals and
 * defect classes only: no run rows and no list of the task cells.
 */
export function buildReport(meta, runs, { resamples = meta.bootstrap?.resamples ?? BOOTSTRAP.resamples, seed = meta.bootstrap?.seed ?? BOOTSTRAP.seed } = {}) {
  const stats = bootstrap(runs, { resamples, seed });
  const reasons = notMeasuredBecause(meta, runs, { seed, resamples });
  const sealed = meta.taskSet.kind === "sealed";
  const { cells, ...sealedMeta } = meta;
  return {
    schemaVersion: 1,
    measured: reasons.length === 0,
    notMeasuredBecause: reasons,
    meta: sealed ? sealedMeta : meta,
    statistics: stats,
    targets: targetChecks(stats),
    totals: totalsByRole(runs),
    ...(sealed ? {} : { runs }),
  };
}

const percent = (value) => (value === null ? "n/a" : `${(value * 100).toFixed(1)}%`);
const points = (value) => (value === null ? "n/a" : `${value >= 0 ? "+" : ""}${(value * 100).toFixed(1)} points`);
const usd = (value) => (value === null ? "n/a" : `$${value.toFixed(4)}`);
const number = (value) => (value === null ? "n/a" : value.toFixed(2));
const ratio = (value) => (value === null ? "n/a" : `${value.toFixed(2)}x`);
const interval = (entry, format) => `${format(entry.low)} to ${format(entry.high)}`;
const ROLE_NAMES = Object.freeze({ nextjshx: "NextJsHx", twin: "TypeScript twin" });

/** The Markdown summary of a report. */
export function renderMarkdown(report) {
  const { meta, statistics, targets, totals, runs } = report;
  const lines = ["# D8 report", ""];
  if (!report.measured) {
    lines.push("**Not a D8 measurement.**", "", ...report.notMeasuredBecause.map((reason) => `- ${reason}`), "");
  }
  const fixtures = meta.fixtures;
  lines.push(
    "| Setting | Value |",
    "| --- | --- |",
    `| Task set | ${meta.taskSet.kind}, ${meta.taskSet.tasks} tasks, tree digest \`${meta.taskSet.digest}\` |`,
    `| Agent | ${meta.agent.name}, priced as \`${meta.agent.model}\` |`,
    `| Prompt template SHA-256 | \`${meta.prompt.templateSha256}\` |`,
    `| Limits per run | budget $${meta.limits.budgetUsd}, context ${meta.limits.contextTokens} tokens, time ${meta.limits.timeoutMinutes} minutes |`,
    `| Runs per task and side | ${meta.runsPerCell} |`,
    `| Listener baseline | ${meta.listenerBaseline ? `${meta.listenerBaseline.listeners.length} listeners, SHA-256 \`${meta.listenerBaseline.sha256.slice(0, 12)}\`` : "none recorded"} |`,
    `| Runner files frozen | ${meta.runner?.notFrozen === undefined ? "not checked" : meta.runner.notFrozen.length === 0 ? "yes" : `no: ${meta.runner.notFrozen.join(", ")}`} |`,
    `| Prices | ${meta.prices.date}, ${meta.prices.verified ? `verified on ${meta.prices.verifiedOn} by ${meta.prices.verifiedBy}` : "**unverified**"}; ${meta.prices.source} |`,
    `| Fixtures | commit \`${fixtures.source?.commit?.slice(0, 12)}\`, clean: ${fixtures.source?.clean}, freeze manifest \`${fixtures.freezeManifestSha256?.slice(0, 12)}\`, Node ${fixtures.toolchain?.node} |`,
    `| Shared spec retries | ${meta.specRetries} |`,
    `| Bootstrap | ${statistics.resamples} resamples of ${statistics.tasks} tasks, seed ${statistics.seed}; intervals ${Math.round(CONFIDENCE * 100)}% two-sided, target bounds ${Math.round(CONFIDENCE * 100)}% one-sided |`,
    "",
    "## Results by side",
    "",
    "| Side | Runs | Clean | Clean-run rate (90% interval) | Failed boundary scenarios per run (90% interval) | Median cost per run (90% interval) | Total cost |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const role of ROLES) {
    const point = statistics.point[role];
    const at = (name) => statistics.intervals[`${role}.${name}`];
    lines.push(
      `| ${ROLE_NAMES[role]} | ${point.runs} | ${point.clean} | ${percent(point.cleanRate)} (${interval(at("cleanRate"), percent)}) | ${number(point.boundaryFailures)} (${interval(at("boundaryFailures"), number)}) | ${usd(point.medianCost)} (${interval(at("medianCost"), usd)}) | ${usd(totals[role].cost.total)} |`,
    );
  }
  lines.push("", "## D8 targets", "", "| Target | Measure | Value | Bound | Threshold | Met |", "| --- | --- | --- | --- | --- | --- |");
  for (const target of targets) {
    const format = target.measure.includes("cost") ? ratio : target.measure.includes("clean") ? points : number;
    const threshold = target.measure.includes("clean") ? target.threshold.replace(/-?\d+(\.\d+)?/, (value) => points(Number(value))) : target.threshold;
    const bound = target.bound === null ? "none" : `${format(target.bound)} (${target.boundKind})`;
    lines.push(`| ${target.id} | ${target.measure} | ${format(target.value)} | ${bound} | ${threshold} | ${target.met === null ? "n/a" : target.met ? "yes" : "no"} |`);
  }
  lines.push(
    "",
    "The bet gate also needs both values to improve on the D8 baseline; this report does not compare with a baseline.",
    "",
    "## Tokens and cost by class",
    "",
    "| Side | Uncached input | Cache write | Cache read | Output | Total cost |",
    "| --- | --- | --- | --- | --- | --- |",
  );
  for (const role of ROLES) {
    const { tokens, cost } = totals[role];
    const cell = (name) => `${tokens[name]} tokens, ${usd(cost[name])}`;
    lines.push(`| ${ROLE_NAMES[role]} | ${cell("uncachedInput")} | ${cell("cacheWrite")} | ${cell("cacheRead")} | ${cell("output")} | ${usd(cost.total)} |`);
  }
  lines.push("", "## Defect classes", "", "| Defect | NextJsHx runs | Twin runs |", "| --- | --- | --- |");
  for (const [defect, description] of Object.entries(DEFECTS)) {
    lines.push(`| ${defect}: ${description} | ${totals.nextjshx.defects[defect]} | ${totals.twin.defects[defect]} |`);
  }
  const escapeKinds = [...new Set([...Object.keys(totals.nextjshx.escapes), ...Object.keys(totals.twin.escapes)])].sort(compareText);
  if (escapeKinds.length > 0) {
    lines.push("", "Added escapes by kind:", "", "| Escape | NextJsHx | Twin |", "| --- | --- | --- |");
    for (const kind of escapeKinds) lines.push(`| ${kind} | ${totals.nextjshx.escapes[kind] ?? 0} | ${totals.twin.escapes[kind] ?? 0} |`);
  }
  if (runs === undefined) {
    // A sealed set: totals and defect classes only.
    lines.push("", "The report of a sealed task set has no run rows: it gives totals and defect classes only.", "");
    return lines.join("\n");
  }
  lines.push("", "## Runs", "", "| Task | Side | Run | Order | End | Clean | Defects | Hidden scenarios passed | Cost | Listening ports before |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const run of runs) {
    const hidden = run.checks.hidden;
    lines.push(
      `| ${run.task} | ${run.side} | ${run.run} | ${run.order ?? "n/a"} | ${run.endReason} | ${run.clean ? "yes" : "no"} | ${run.defects.join(", ") || "none"} | ${hidden.behavior.passed}/${hidden.behavior.total} behavior, ${hidden.boundary.passed}/${hidden.boundary.total} boundary | ${usd(run.cost.total)} | ${run.listeningBefore.length} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

function writeReport(out, meta, runs, options) {
  const report = buildReport(meta, runs, options);
  writeJson(path.join(out, "d8-report.json"), report);
  fs.writeFileSync(path.join(out, "d8-report.md"), renderMarkdown(report));
  return report;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** The grading files that are not in the freeze manifest with their current SHA-256. */
export function unfrozenGradingFiles(root = ROOT, manifest = readJson(path.join(root, FREEZE_MANIFEST))) {
  const frozen = new Map((manifest.files ?? []).map((item) => [item.path, item.sha256]));
  return GRADING_FILES.filter((file) => frozen.get(file) !== sha256File(path.join(root, file)));
}

/**
 * The host's listener baseline: the reachable listeners that the owner
 * accepted for a measured pass on this host, as `netstat` showed them. Given
 * with --listener-baseline; any other reachable listener before a run means
 * that the pass is not measured.
 */
export function readListenerBaseline(file) {
  if (file === undefined) return null;
  const text = fs.readFileSync(file, "utf8");
  const value = JSON.parse(text);
  const entry = (item) => typeof item?.proto === "string" && typeof item.address === "string" && Number.isInteger(item.port);
  if (value?.schemaVersion !== 1 || !Array.isArray(value.listeners) || !value.listeners.every(entry)) {
    fail(`${file} must have schemaVersion 1 and a listeners list of { proto, address, port }`);
  }
  return { sha256: sha256Text(text), listeners: value.listeners.map(({ proto, address, port }) => ({ proto, address, port })) };
}

/**
 * The order of the runs: task by task and run by run, both sides each time.
 * The side that goes first alternates, and the seed picks where it starts, so
 * neither side always runs first.
 */
export function runOrder(tasks, { runs, seed, sides }) {
  const order = [];
  tasks.forEach((task, taskIndex) => {
    const pair = PAIRS[task.pair];
    for (let index = 1; index <= runs; index += 1) {
      const both = (taskIndex + index + seed) % 2 === 0 ? [pair.nextjshx, pair.twin] : [pair.twin, pair.nextjshx];
      for (const side of both.filter((name) => sides === undefined || sides.includes(name))) order.push({ task, side, index });
    }
  });
  return order;
}

/** Refuses the options that would keep sealed material on disk: --keep keeps the agent's work and the hidden results. */
export function checkSealedOptions(taskSet, options) {
  if (taskSet.sealed && options.keep) fail("--keep would keep the agent's work and the hidden results of a sealed task; it is refused for a sealed set");
}

/** Runs every task on both sides of its pair, `runs` times each, one run at a time, and writes the report. */
export async function runPass(options) {
  if (process.platform !== "darwin" || !fs.existsSync(SANDBOX_EXEC)) {
    fail("the D8 runner needs macOS sandbox-exec to deny the network to the agent; on another system, add an OS sandbox first");
  }
  checkNode(process.versions.node);
  const prices = checkPrices(readJson(PRICES_PATH));
  if (!Object.hasOwn(prices.models, options.model)) fail(`--model ${options.model} has no row in benchmarks/d8-prices.json`);
  const taskSet = loadTaskSet(options.tasks);
  checkSealedOptions(taskSet, options);
  const agent = createAgent(options.agent, { patchesFile: options.stubPatches, model: options.model, fromUsage: fromAnthropicUsage });
  const freeze = freezeState();
  if (freeze.problems.length > 0) fail(`the strict freeze check fails: ${freeze.problems.join("; ")}`);
  const listenerBaseline = readListenerBaseline(options.listenerBaseline);
  const bootstrapSettings = { seed: options.seed ?? BOOTSTRAP.seed, resamples: options.resamples ?? BOOTSTRAP.resamples };
  takeLock();
  try {
    const out = prepareOut(options.out);
    const runsDir = path.join(out, "runs");
    fs.mkdirSync(runsDir);
    const meta = {
      runner: { files: Object.fromEntries(RUNNER_FILES.map((file) => [file, sha256File(path.join(ROOT, file))])), notFrozen: unfrozenGradingFiles() },
      started: new Date().toISOString(),
      taskSet: { kind: taskSet.kind, tasks: taskSet.tasks.length, digest: taskSet.digest.sha256, ...(taskSet.sealed ? {} : { ids: taskSet.tasks.map((task) => task.id) }) },
      cells: taskSet.tasks.flatMap((task) => [PAIRS[task.pair].nextjshx, PAIRS[task.pair].twin].map((side) => ({ task: task.label, side }))),
      agent: { name: agent.name, model: options.model },
      prompt: { templateSha256: sha256Text(PROMPT_TEMPLATE) },
      limits: { budgetUsd: options.budgetUsd, contextTokens: options.contextTokens, timeoutMinutes: options.timeoutMinutes },
      runsPerCell: options.runs,
      sides: options.sides ?? "both",
      specRetries: options.specRetries,
      bootstrap: bootstrapSettings,
      listenerBaseline,
      prices: { date: prices.date, source: prices.source, verified: prices.verified, verifiedOn: prices.verifiedOn, verifiedBy: prices.verifiedBy, rates: prices.models[options.model] },
      fixtures: null,
    };
    writeJson(path.join(out, "meta.json"), meta);
    const order = runOrder(taskSet.tasks, { runs: options.runs, seed: bootstrapSettings.seed, sides: options.sides });
    const runs = [];
    for (const [position, { task, side, index }] of order.entries()) {
      const expectedSource = meta.fixtures?.source ?? null;
      const run = await runOne({ task, side, index, order: position + 1, taskSet, agent, prices, options, freeze, runsDir, expectedSource });
      const { source, freezeManifestSha256, toolchain } = run.fixture;
      meta.fixtures ??= { source, freezeManifestSha256, toolchain };
      runs.push(run);
      writeJson(path.join(out, "meta.json"), meta);
      // The hidden tests run from the task set; nothing may change it during a pass.
      if (digestTree(listTree(taskSet.dir)).sha256 !== taskSet.digest.sha256) fail("the task set changed during the pass; its tree digest is no longer the one at the start");
      if (taskSet.sealed) {
        console.log(`[d8-runner] run ${position + 1} of ${order.length} finished`);
      } else {
        const verdict = run.clean ? "clean" : `not clean (${run.defects.join(", ")})`;
        console.log(`[d8-runner] ${run.task} ${side} run ${index}: ${verdict}; ${usd(run.cost.total)}; ${run.seconds.total} s`);
      }
    }
    meta.finished = new Date().toISOString();
    writeJson(path.join(out, "meta.json"), meta);
    const report = writeReport(out, meta, runs, options);
    console.log(`[d8-runner] wrote d8-report.json and d8-report.md in ${out}${report.measured ? "" : " (not a D8 measurement)"}`);
    return report;
  } finally {
    releaseLock();
  }
}

/** Rebuilds the report of a pass from its meta.json and each run.json, for example after an interrupted pass. */
export function rebuildReport(options) {
  const out = path.resolve(options.out);
  const meta = readJson(path.join(out, "meta.json"));
  const runsDir = path.join(out, "runs");
  const runs = fs
    .readdirSync(runsDir)
    .sort(compareText)
    .filter((name) => fs.existsSync(path.join(runsDir, name, "run.json")))
    .map((name) => readJson(path.join(runsDir, name, "run.json")));
  const report = writeReport(out, meta, runs, options);
  console.log(`[d8-runner] rebuilt the report of ${runs.length} runs in ${out}`);
  return report;
}

const VALUE_FLAGS = Object.freeze({
  "--tasks": "tasks",
  "--out": "out",
  "--agent": "agent",
  "--model": "model",
  "--budget-usd": "budgetUsd",
  "--context-tokens": "contextTokens",
  "--runs": "runs",
  "--sides": "sides",
  "--stub-patches": "stubPatches",
  "--spec-retries": "specRetries",
  "--timeout-minutes": "timeoutMinutes",
  "--resamples": "resamples",
  "--seed": "seed",
  "--listener-baseline": "listenerBaseline",
});
const NUMBERS = Object.freeze({
  budgetUsd: (value) => value > 0,
  contextTokens: (value) => Number.isInteger(value) && value > 0,
  runs: (value) => Number.isInteger(value) && value > 0,
  specRetries: (value) => Number.isInteger(value) && value >= 0,
  timeoutMinutes: (value) => value > 0,
  resamples: (value) => Number.isInteger(value) && value > 0,
  seed: (value) => Number.isInteger(value) && value >= 0,
});
const USAGE =
  "usage: d8-runner.mjs run --tasks <dir> --out <dir> --agent stub --model <id> --budget-usd <n> --context-tokens <n> [--runs <n>] [--sides <a,b>] [--trial] [--keep] [--stub-patches <file>] [--spec-retries <n>] [--timeout-minutes <n>] [--listener-baseline <file>] [--resamples <n>] [--seed <n>] | report --out <dir> [--resamples <n>] [--seed <n>]";

// --seed and --resamples have no default here: a pass uses BOOTSTRAP, and a
// rebuilt report uses the pass's own settings. Any other value is allowed for
// a look at the data, but the report then says that it is not a measurement.
export function parseArguments(argv) {
  const [command, ...rest] = argv;
  const options = { runs: 1, specRetries: 0, timeoutMinutes: 60, trial: false, keep: false };
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index];
    if (flag === "--trial") options.trial = true;
    else if (flag === "--keep") options.keep = true;
    else if (Object.hasOwn(VALUE_FLAGS, flag)) {
      const value = rest[index + 1];
      if (value === undefined) fail(`${flag} needs a value`);
      index += 1;
      const name = VALUE_FLAGS[flag];
      if (Object.hasOwn(NUMBERS, name)) {
        const parsed = Number(value);
        if (!Number.isFinite(parsed) || !NUMBERS[name](parsed)) fail(`${flag} needs a valid number, not ${value}`);
        options[name] = parsed;
      } else if (name === "sides") {
        options.sides = value.split(",");
        const unknown = options.sides.filter((side) => !Object.hasOwn(SIDES, side));
        if (unknown.length > 0) fail(`--sides names unknown sides: ${unknown.join(", ")}`);
      } else {
        options[name] = value;
      }
    } else {
      fail(`unknown argument ${flag}\n${USAGE}`);
    }
  }
  if (command === "report") {
    if (options.out === undefined) fail("report needs --out <folder of a pass>");
    return { command, options };
  }
  if (command !== "run") fail(USAGE);
  const missing = ["tasks", "out", "agent", "model", "budgetUsd", "contextTokens"].filter((name) => options[name] === undefined);
  if (missing.length > 0) fail(`run needs ${missing.map((name) => Object.keys(VALUE_FLAGS).find((flag) => VALUE_FLAGS[flag] === name)).join(", ")}`);
  if (options.stubPatches !== undefined && options.agent !== "stub") fail("--stub-patches is an option of the stub agent");
  return { command, options };
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { command, options } = parseArguments(process.argv.slice(2));
    if (command === "run") await runPass(options);
    else rebuildReport(options);
  } catch (error) {
    if (!(error instanceof D8RunnerFailure)) throw error;
    console.error(`[d8-runner] ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
