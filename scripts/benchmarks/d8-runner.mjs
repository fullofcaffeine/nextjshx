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
//   node scripts/benchmarks/d8-runner.mjs report --out <folder of a pass> [--provider-usage <file>] [--resamples <n>] [--seed <n>]
//
// Each run gets its own fixtures from `npm run benchmark:d8:fixtures`, in its
// own folder. The agent's shell runs in a macOS sandbox with the network off
// (loopback only), without read access to the repository, the task set, or
// the other runs, with writes only in its fixture and its own temporary
// folder, and with no launch route (launchd, Launch Services, Apple Events)
// that would start a program outside the sandbox. Runs are serial, so one
// agent at a time uses the loopback interface. Sealed task text never reaches
// the output: a sealed pass reports totals and defect classes only.

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createAgent } from "./d8-agents.mjs";
import { isLocalApi, paidPassProblem, PAID_API } from "./d8-messages-agent.mjs";
import {
  checkNode,
  cleanEnv,
  digestTree,
  listTree,
  lixRoot,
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
// Preloaded in the hidden tests' Node: `@playwright/test` resolves from the
// repository, also for a task set outside it.
const HIDDEN_MODULES = path.join(ROOT, "scripts/benchmarks/d8-hidden-modules.mjs");
const PLAYWRIGHT_CLI = path.join(ROOT, "node_modules/@playwright/test/cli.js");
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const LOCK_PATH = path.join(os.tmpdir(), "nextjshx-d8-runner.lock");
// The base of each pass's temporary folders. Chrome binds its single-instance
// socket in the folder that MAC_CHROMIUM_TMPDIR names, and it stops when the
// socket path is longer than 103 bytes (sockaddr_un), so the folders must have
// short paths: the user's temporary folder is too long for them.
const SHORT_TEMP_BASE = "/tmp";
// The files that grade a run. A measured pass needs each of them, unchanged,
// in the signed freeze manifest. The fixture script is hashed too; its own
// provenance record covers what it makes.
export const GRADING_FILES = Object.freeze([
  "scripts/benchmarks/d8-runner.mjs",
  "scripts/benchmarks/d8-agents.mjs",
  "scripts/benchmarks/d8-messages-agent.mjs",
  "scripts/benchmarks/d8-scenario-reporter.mjs",
  "scripts/benchmarks/d8-hidden-modules.mjs",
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

const CALL_FIELDS = Object.freeze(["model", "uncachedInput", "cacheWrite", "cacheWrite1h", "cacheRead", "output"]);

// Why the meter cannot price a call, or null when it can.
function callProblem(call, model) {
  if (call?.model !== model) return `the agent reported a call to ${call?.model}; this run uses ${model}`;
  const bad = CALL_FIELDS.slice(1).find((name) => !Number.isInteger(call[name]) || call[name] < 0);
  if (bad !== undefined) return `a model call must give ${bad} as a whole number of tokens, not ${JSON.stringify(call[bad])}`;
  if (call.cacheWrite1h > call.cacheWrite) return "a model call reported more 1-hour cache writes than cache writes";
  return null;
}

/**
 * Counts the cost of each model call as the agent works. Every request that
 * the provider can bill is counted: priced when its usage arrives, or kept in
 * `unpriced` (billed, cost unknown) when it cannot be priced.
 *
 * An adapter calls `begin()` before it sends each request, and then the
 * request's `record(call)` with its usage, or `abandon(reason)` when the
 * request ended without usage (for example aborted at the time limit; the
 * provider may still bill it), or `refuse(reason)` when the provider turned it
 * away before a model worked on it, which costs nothing. `record(call)` on the meter itself is a request
 * that begins and ends at once.
 *
 * `record` says when to stop: at the budget cap, when one call's input passes
 * the context limit, or when it could not price the call. After `close` (the
 * session ended, for example at the time limit), it says stop at once; a call
 * that still arrives was paid for, so it counts, as a late call. The runner
 * waits with `settle` for the open requests before it prices the run, and then
 * calls `seal`: a request still open is unpriced, and the meter ignores
 * everything after that.
 */
export function createMeter({ prices, model, budgetUsd, contextTokens }) {
  const calls = [];
  const unpriced = [];
  const refusals = [];
  const open = new Set();
  const waiting = [];
  let spent = 0;
  let stopped = null;
  let closed = false;
  let sealed = false;
  let late = 0;
  const wakeIfSettled = () => {
    if (open.size === 0) for (const resolve of waiting.splice(0)) resolve(true);
  };
  const price = (call) => {
    if (closed) late += 1;
    const problem = callProblem(call, model);
    if (problem !== null) {
      unpriced.push(problem);
      return { stop: true, reason: "unpriced" };
    }
    calls.push(Object.fromEntries(CALL_FIELDS.map((name) => [name, call[name]])));
    spent += sum(Object.values(costOfCall(call, prices)));
    if (call.uncachedInput + call.cacheWrite + call.cacheRead > contextTokens) stopped ??= "context-limit";
    if (spent >= budgetUsd) stopped ??= "budget-cap";
    if (closed) return { stop: true, reason: "closed" };
    return stopped === null ? { stop: false } : { stop: true, reason: stopped };
  };
  const begin = () => {
    const request = Symbol("request");
    if (!sealed) open.add(request);
    let ended = false;
    // A request that the seal already counted as unpriced, or that began after it, changes nothing.
    const end = () => {
      if (ended) fail("this model request already ended: record, abandon, or refuse it once");
      ended = true;
      if (!open.delete(request)) return false;
      wakeIfSettled();
      return true;
    };
    return {
      record(call) {
        return end() ? price(call) : { stop: true, reason: "sealed" };
      },
      abandon(reason = "no reason given") {
        if (end()) unpriced.push(`a request ended without usage (${reason}); the provider may still bill it`);
      },
      refuse(reason = "no reason given") {
        if (end()) refusals.push(reason);
      },
    };
  };
  return {
    calls,
    unpriced,
    refusals,
    stopped: () => stopped,
    lateCalls: () => late,
    inFlight: () => open.size,
    close() {
      closed = true;
    },
    begin,
    record: (call) => begin().record(call),
    /** Resolves true when no request is open, or false after `timeoutMs`. */
    settle(timeoutMs) {
      if (open.size === 0) return Promise.resolve(true);
      return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), timeoutMs);
        waiting.push((value) => {
          clearTimeout(timer);
          resolve(value);
        });
      });
    },
    /** Ends the metering: each request still open is billed with an unknown cost. Returns how many were open. */
    seal() {
      sealed = true;
      const count = open.size;
      for (let index = 0; index < count; index += 1) unpriced.push("a request was still open when the run was priced; the provider may bill it");
      open.clear();
      wakeIfSettled();
      return count;
    },
  };
}

/**
 * Runs one agent session: the agent's run, raced with the time limit
 * (`session.signal`). When the session ends, it closes the tools and the
 * meter. `finished` settles when the agent's own run returns, which can be
 * after the time limit.
 */
export async function runSession(agent, session) {
  const finished = Promise.resolve().then(() => agent.run(session));
  const timedOut = new Promise((resolve) => {
    const end = () => resolve({ endReason: "timeout" });
    if (session.signal.aborted) end();
    else session.signal.addEventListener("abort", end, { once: true });
  });
  // The timer of AbortSignal.timeout does not keep Node running, so an agent
  // that waits on nothing would end the runner. This one does, until the end.
  const keepAlive = setInterval(() => {}, 60_000);
  let result;
  try {
    result = await Promise.race([finished, timedOut]);
  } catch (error) {
    result = { endReason: "error", error: error.message };
  } finally {
    clearInterval(keepAlive);
    // Closing the tools refuses every later call at once; the wait for the killed groups comes after the meter closes.
    const toolsClosed = session.tools.close();
    session.meter.close();
    await toolsClosed;
  }
  return { result, finished };
}

/**
 * Waits, up to `graceMs` in all, for the agent's run to return and for its open
 * requests to end, then seals the meter. So a request that was in flight at
 * the end of the session is priced when it ends in time, and is unpriced
 * (billed, cost unknown) when it does not. `agentStopped` is false when the
 * agent's run had not returned: it could still send requests.
 */
export async function settleSession({ meter, finished, graceMs }) {
  const started = Date.now();
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve("late"), graceMs);
  });
  const agentStopped = (await Promise.race([finished.then(() => "stopped", () => "stopped"), deadline])) === "stopped";
  clearTimeout(timer);
  if (agentStopped) await meter.settle(Math.max(0, graceMs - (Date.now() - started)));
  return { agentStopped, unsettled: meter.seal() };
}

// How long the runner waits, after the grading, for the agent and its open requests.
const SETTLE_GRACE_MS = 60_000;

/**
 * Checks a provider usage total: what the provider billed the pass's dedicated
 * API key, in the harness's token classes, for the pass's model. It comes from
 * the agent adapter (`providerUsage()`) or from `report --provider-usage`.
 */
export function checkProviderUsage(value, model) {
  const problems = [];
  if (value?.schemaVersion !== 1) problems.push("schemaVersion must be 1");
  if (typeof value?.source !== "string" || value.source.trim() === "") problems.push("source must say where the total comes from");
  if (value?.model !== model) problems.push(`model must be the pass's model, ${model}`);
  const tokens = value?.tokens ?? {};
  for (const name of TOKEN_CLASSES) {
    if (!Number.isInteger(tokens[name]) || tokens[name] < 0) problems.push(`tokens.${name} must be a whole number of tokens`);
  }
  const cacheWrite1h = tokens.cacheWrite1h ?? 0;
  if (!Number.isInteger(cacheWrite1h) || cacheWrite1h < 0 || cacheWrite1h > tokens.cacheWrite) problems.push("tokens.cacheWrite1h must be a part of tokens.cacheWrite");
  if (problems.length > 0) fail(`the provider usage total is not valid: ${problems.join("; ")}`);
  return { schemaVersion: 1, source: value.source, model, tokens: { ...Object.fromEntries(TOKEN_CLASSES.map((name) => [name, tokens[name]])), cacheWrite1h } };
}

const TOKEN_CLASS_NAMES = Object.freeze({ uncachedInput: "uncached input", cacheWrite: "cache write", cacheRead: "cache read", output: "output" });
const signed = (value) => (value > 0 ? `+${value}` : String(value));

/**
 * Compares the metered tokens of a pass with the provider's total for its
 * dedicated key, in each token class. They match when no class differs. A
 * difference means that the meter missed billed calls (or the key served
 * other requests). Returns null without a provider total.
 */
export function reconcileUsage(runs, provider, { model, rates }) {
  if (provider === null || provider === undefined) return null;
  const metered = Object.fromEntries(TOKEN_CLASSES.map((name) => [name, sum(runs.map((run) => run.tokens[name]))]));
  const meteredUsd = sum(runs.map((run) => run.cost.total));
  const providerUsd = sum(Object.values(costOfCall({ model, ...provider.tokens }, { models: { [model]: rates } })));
  const difference = Object.fromEntries(TOKEN_CLASSES.map((name) => [name, provider.tokens[name] - metered[name]]));
  return {
    source: provider.source,
    metered: { tokens: metered, costUsd: round(meteredUsd), unpricedCalls: sum(runs.map((run) => run.unpricedCalls ?? 0)) },
    provider: { tokens: Object.fromEntries(TOKEN_CLASSES.map((name) => [name, provider.tokens[name]])), costUsd: round(providerUsd) },
    difference: { tokens: difference, costUsd: round(providerUsd - meteredUsd) },
    matches: TOKEN_CLASSES.every((name) => difference[name] === 0),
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

// The files outside GENERATED_DIRS that a build or a check writes, as the
// fixtures' .gitignore lists them: Next's type file, the Field Ledger styles
// that `npm run styles` builds, and TypeScript's incremental state.
const isBuildOutput = (file) => file === "next-env.d.ts" || file === "public/styles.css" || file.endsWith(".tsbuildinfo");

/**
 * The authored files that changed between the escape scan and the end of the
 * grading: two listings from listTree with GENERATED_DIRS. The grading writes
 * build output only, so any other change came from a process that outlived
 * its group and still writes the fixture. Build output is left out: the files
 * of isBuildOutput, and the route files that NextJsHx wrote. A route file
 * counts as generated when the manifest named it at the scan
 * (`generatedAtScan`), or when the manifest names it now and the scan did not
 * see it; a manifest written after the scan cannot make an authored file
 * generated.
 */
export function authoredChanges(scanned, rechecked, generatedAtScan = new Set(), generatedNow = new Set()) {
  const seen = new Set(scanned.map((entry) => entry.path));
  const generated = new Set([...generatedAtScan, ...[...generatedNow].filter((file) => !seen.has(file))]);
  const authored = (entries) => entries.filter((entry) => !isBuildOutput(entry.path) && !generated.has(entry.path));
  return diffTrees(authored(scanned), authored(rechecked));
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

/**
 * What happened to the fixture's AGENTS.md, the agent's instructions, during
 * the session: "unchanged", "changed", or "removed". The run records it and
 * does not grade it. The fixture's copy comes from a frozen file, so a change
 * means that the instructions moved during the run: the agent edited them, or
 * `next dev` added its agent rules block, which the run environment should
 * prevent (see agentEnv).
 */
export function agentsMdChange(diff) {
  if (diff.removed.includes("AGENTS.md")) return "removed";
  return diff.changed.includes("AGENTS.md") ? "changed" : "unchanged";
}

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
/** The package name of an entry of `tasks[].packages`, which is `name` or `name@version`. */
export function packageName(entry) {
  const at = entry.lastIndexOf("@");
  return at > 0 ? entry.slice(0, at) : entry;
}

/**
 * How many of the task's declared packages the app depends on after the run:
 * `manifest` is the fixture's package.json. Recorded, not graded. D8 grades
 * behavior, so an agent may write the code itself; the count shows how often
 * a package task was done with its package.
 */
export function packageUse(declared, manifest) {
  const dependencies = { ...(manifest?.dependencies ?? {}), ...(manifest?.devDependencies ?? {}) };
  return { declared: declared.length, used: declared.filter((entry) => Object.hasOwn(dependencies, packageName(entry))).length };
}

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

/**
 * The results of a Playwright JSON report, one for each spec (each test in
 * the test file), named by its title. Playwright gives a spec one test for
 * each project, so a spec passes only when each of its tests passed: a
 * scenario must pass in every project.
 */
export function playwrightScenarios(report) {
  const results = [];
  const passed = (test) => test.status === "expected" || test.status === "flaky";
  const visit = (suite) => {
    for (const spec of suite.specs ?? []) {
      const tests = spec.tests ?? [];
      results.push({ name: spec.title, outcome: tests.length > 0 && tests.every(passed) ? "pass" : "fail" });
    }
    for (const child of suite.suites ?? []) visit(child);
  };
  for (const suite of report.suites ?? []) visit(suite);
  return results;
}

/**
 * The Playwright JSON report that the runner reads from Playwright's stdout
 * (`--reporter json` with no output file). The app under test cannot write
 * there: its output goes to the test that started it, and no app that the
 * runner starts shares the pipe. Anything but one JSON object is no report.
 */
export function parsePlaywrightReport(stdout) {
  try {
    const report = JSON.parse(stdout);
    return report !== null && typeof report === "object" && !Array.isArray(report) ? report : null;
  } catch {
    return null;
  }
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

// The variables of the run environment (agentEnv, phaseEnv); a task's app cannot change them.
const RUN_ENV_NAMES = Object.freeze(["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "MAC_CHROMIUM_TMPDIR", "LANG", "TERM", "SHELL", "CI", "NEXT_TELEMETRY_DISABLED"]);

/**
 * The apps that the runner starts for a task's hidden tests: by default one,
 * named `app`. A task can ask for more, each with its own environment
 * variables, for example one without a setting and one with it, so that a
 * hidden test can check a missing configuration.
 */
function hiddenApps(value, where) {
  if (value === undefined) return [{ name: "app", env: {} }];
  if (!Array.isArray(value) || value.length === 0) fail(`${where} must list at least one app, or be left out`);
  const names = new Set();
  return value.map((app, index) => {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(app?.name ?? "") || names.has(app.name)) fail(`${where}[${index}].name must be lower-case words joined by hyphens, unique`);
    names.add(app.name);
    const env = app.env ?? {};
    if (env === null || typeof env !== "object" || Array.isArray(env)) fail(`${where}[${index}].env must map variable names to text`);
    for (const [name, text] of Object.entries(env)) {
      if (!/^[A-Z][A-Z0-9_]*$/.test(name) || typeof text !== "string") fail(`${where}[${index}].env must map upper-case variable names to text`);
      if (RUN_ENV_NAMES.includes(name)) fail(`${where}[${index}].env cannot change ${name}, a variable of the run environment`);
    }
    return { name: app.name, env: { ...env } };
  });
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
    const apps = hiddenApps(hidden.apps, `${where}.hidden.apps`);
    let runner;
    if (hidden.runner === "node-test") {
      if (!Array.isArray(hidden.files) || hidden.files.length === 0) fail(`${where}.hidden.files must list the node:test files`);
      runner = { runner: "node-test", files: hidden.files.map((file, at) => taskPath(real, file, `${where}.hidden.files[${at}]`)) };
    } else if (hidden.runner === "playwright") {
      runner = { runner: "playwright", config: taskPath(real, hidden.config, `${where}.hidden.config`) };
    } else {
      fail(`${where}.hidden.runner must be "node-test" or "playwright"`);
    }
    // A bug-fix task can seed its defect: one patch for each side, which the runner applies before the session.
    let seed;
    if (task.seed !== undefined) {
      if (task.kind !== "bug-fix") fail(`${where}.seed is for a bug-fix task only`);
      const given = task.seed !== null && typeof task.seed === "object" && !Array.isArray(task.seed) ? Object.keys(task.seed).sort(compareText) : [];
      if (given.join(",") !== ROLES.join(",")) fail(`${where}.seed must give one patch for each side: { "nextjshx": "<patch>", "twin": "<patch>" }`);
      seed = Object.fromEntries(
        ROLES.map((role) => {
          const text = fs.readFileSync(taskPath(real, task.seed[role], `${where}.seed.${role}`), "utf8");
          try {
            return [role, { sha256: sha256Text(text), changes: parseSeedPatch(text, `${where}.seed.${role}`) }];
          } catch (error) {
            // A patch names the files of its defect, so a sealed task's message names none, as a patch that does not apply.
            if (set.set !== "sealed" || !(error instanceof D8RunnerFailure)) throw error;
            fail(`${where}.seed.${role} is not a seed patch that the runner reads (no names for a sealed task); the design reviewer checks it with the sealed set`);
          }
        }),
      );
    }
    return {
      id: task.id,
      label: set.set === "sealed" ? `T${String(index + 1).padStart(2, "0")}` : task.id,
      pair: task.pair,
      kind: task.kind,
      origin: task.origin,
      packages,
      text: fs.readFileSync(taskPath(real, task.text, `${where}.text`), "utf8"),
      hidden: { ...runner, apps, scenarios: { behavior: scenarios.behavior, boundary: scenarios.boundary } },
      ...(seed === undefined ? {} : { seed }),
    };
  });
  return { dir: real, kind: set.set, sealed: set.set === "sealed", digest, tasks };
}

// ---------------------------------------------------------------------------
// Seeded defects
// ---------------------------------------------------------------------------

// The folders that a seed patch cannot reach: the installed packages, and Git metadata, which a fixture never has.
const SEED_REFUSED_FOLDERS = new Set(["node_modules", ".git"]);

// One path of a `---` or `+++` line: null for /dev/null, else the path after `prefix` (a/ or b/).
function seedPatchPath(raw, prefix, where) {
  const name = raw.split("\t")[0];
  if (name === "/dev/null") return null;
  if (!name.startsWith(prefix)) fail(`${where} names ${JSON.stringify(name)}; a seed patch names its files as git diff does, ${prefix}<path>`);
  const file = name.slice(prefix.length);
  const segments = file.split("/");
  if (file.startsWith('"') || file.includes("\\") || segments.some((segment) => segment === "" || segment === "." || segment === ".." || SEED_REFUSED_FOLDERS.has(segment))) {
    fail(`${where} names ${JSON.stringify(name)}, which is not a plain relative path in the app outside node_modules`);
  }
  return file;
}

/**
 * Reads a seed patch: a unified diff of text files, as `git diff` writes it,
 * with `a/` and `b/` before the paths. Gives one change for each file, `{
 * path, create, remove, hunks }`; each hunk has its old start line and its old
 * and new lines, each with its line feed (the last line of a file without one
 * has none). A rename, a copy, a binary change, or a file named twice is
 * refused, and so is a hunk whose lines do not match its header.
 */
export function parseSeedPatch(text, where = "the seed patch") {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const changes = [];
  let change = null;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (/^(?:rename|copy) (?:from|to) |^Binary files |^GIT binary patch/.test(line)) fail(`${where} may change text files only: no rename, copy, or binary change`);
    if (line.startsWith("--- ") && (lines[index + 1] ?? "").startsWith("+++ ")) {
      const from = seedPatchPath(line.slice(4), "a/", where);
      const to = seedPatchPath(lines[index + 1].slice(4), "b/", where);
      if (from === null && to === null) fail(`${where} has a file header with /dev/null on both sides`);
      if (from !== null && to !== null && from !== to) fail(`${where} renames ${from}; a seed patch may change text files only`);
      change = { path: to ?? from, create: from === null, remove: to === null, hunks: [] };
      if (changes.some((entry) => entry.path === change.path)) fail(`${where} names ${change.path} twice`);
      changes.push(change);
      index += 2;
      continue;
    }
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    index += 1;
    // A hunk line after the lines that its header counts: the patch is corrupt, as git apply says.
    if (header === null && /^[ +-]/.test(line)) fail(`${where} has a hunk line outside a hunk, after line ${index - 1}: the line counts of a header are wrong`);
    // Other lines (diff --git, index, file modes) say nothing that the hunks do not.
    if (header === null) continue;
    if (change === null) fail(`${where} has a hunk before its first file header`);
    const counts = { old: header[2] === undefined ? 1 : Number(header[2]), new: header[4] === undefined ? 1 : Number(header[4]) };
    const hunk = { oldStart: Number(header[1]), oldLines: [], newLines: [] };
    let previous = null;
    // "\ No newline at end of file" takes the line feed off the line before it.
    const noNewline = () => {
      if (previous === null) fail(`${where}: a hunk of ${change.path} starts with "\\ No newline at end of file"`);
      for (const list of previous) list[list.length - 1] = list.at(-1).replace(/\n$/, "");
    };
    while (hunk.oldLines.length < counts.old || hunk.newLines.length < counts.new) {
      if (index >= lines.length) fail(`${where}: a hunk of ${change.path} ends before its header's line counts`);
      const body = lines[index];
      index += 1;
      if (body.startsWith("\\")) {
        noNewline();
        continue;
      }
      // An empty line is an empty context line whose leading space an editor removed.
      const kind = body === "" ? " " : body[0];
      const sides = { " ": [hunk.oldLines, hunk.newLines], "-": [hunk.oldLines], "+": [hunk.newLines] }[kind];
      if (sides === undefined) fail(`${where}: a hunk of ${change.path} has a line that starts with neither a space, "-", nor "+"`);
      for (const list of sides) list.push(`${body.slice(1)}\n`);
      previous = sides;
      if (hunk.oldLines.length > counts.old || hunk.newLines.length > counts.new) fail(`${where}: a hunk of ${change.path} has more lines than its header counts`);
    }
    while ((lines[index] ?? "").startsWith("\\")) {
      noNewline();
      index += 1;
    }
    change.hunks.push(hunk);
  }
  if (changes.length === 0) fail(`${where} changes no file`);
  for (const entry of changes) if (entry.hunks.length === 0) fail(`${where} names ${entry.path} with no hunk`);
  return changes;
}

const splitLines = (text) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/**
 * Applies the hunks of one file to its text. Each hunk must match exactly at
 * its own line, shifted only by the hunks before it: no search for another
 * place and no fuzz, so a patch for another version of the app fails.
 */
export function applyHunks(text, hunks, where) {
  const lines = splitLines(text);
  let shift = 0;
  for (const hunk of hunks) {
    // A hunk that only adds lines starts after its old line; any other starts at it.
    const at = (hunk.oldLines.length === 0 ? hunk.oldStart : hunk.oldStart - 1) + shift;
    const found = lines.slice(at, at + hunk.oldLines.length);
    if (at < 0 || at > lines.length || found.length !== hunk.oldLines.length || found.some((line, offset) => line !== hunk.oldLines[offset])) {
      fail(`${where} does not apply: its hunk at line ${hunk.oldStart} does not match the fixture there`);
    }
    lines.splice(at, hunk.oldLines.length, ...hunk.newLines);
    shift += hunk.newLines.length - hunk.oldLines.length;
  }
  return lines.join("");
}

// The regular files and the folders of a fixture outside node_modules, in path order. Links are left out.
function authoredNodes(root) {
  const nodes = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory() && entry.name !== "node_modules") {
        nodes.push({ path: absolute, folder: true });
        visit(absolute);
      } else if (entry.isFile()) {
        nodes.push({ path: absolute, folder: false });
      }
    }
  };
  visit(root);
  return nodes.sort((left, right) => compareText(left.path, right.path));
}

/**
 * Applies the seeded defect of a bug-fix task to a fixture before the
 * session, and leaves no trace of it that the agent could see. `seed` is the
 * side's entry of `task.seed` (loadTaskSet). Every hunk must apply before any
 * file changes. The patch may not change what grades the run: AGENTS.md,
 * vendor/, a check configuration, or a check script.
 *
 * The prompt and the session do not change, and the fixture has no Git
 * history. No patch, backup, or reject file stays. The times of a file would
 * still show which files changed last, so the runner then makes every
 * authored file new, in path order, and gives it back its own access and
 * modification times. A file that the patch adds gets the newest time of the
 * fixture's files, and each folder gets its own times back. So the seeded
 * files have no newer time, change time, creation time, or file number than
 * the others. A new folder would still be new on disk (a newer file number),
 * so the runner refuses a patch that adds a file in a folder that the app
 * does not have, before any file changes. node_modules does not change.
 *
 * Gives the run record's entry (the patch's SHA-256, the counts, the tree
 * digest after the seed, and the paths) and the fixture's listing after it.
 */
export function seedFixture(app, seed) {
  const root = fs.realpathSync(app);
  const skip = new Set(["node_modules"]);
  const before = listTree(root, skip);
  // The new text of every file first: nothing changes when one hunk does not apply.
  const texts = new Map();
  for (const change of seed.changes) {
    const target = resolveInside(root, change.path);
    const exists = fs.existsSync(target);
    if (exists && !fs.lstatSync(target).isFile()) fail(`the seed patch changes ${change.path}, which is not a regular file`);
    if (change.create === exists) fail(`the seed patch ${change.create ? "adds" : "changes"} ${change.path}, which ${exists ? "is already" : "is not"} in the fixture`);
    const text = applyHunks(exists ? fs.readFileSync(target, "utf8") : "", change.hunks, `the seed patch of ${change.path}`);
    if (change.remove && text !== "") fail(`the seed patch removes ${change.path} but leaves text in it`);
    texts.set(change.path, change.remove ? null : text);
  }
  const planned = {
    added: seed.changes.filter((change) => change.create).map((change) => change.path),
    removed: seed.changes.filter((change) => change.remove).map((change) => change.path),
    changed: seed.changes.filter((change) => !change.create && !change.remove).map((change) => change.path),
  };
  const packageBefore = readOptionalJson(path.join(root, "package.json"));
  let packageAfter = packageBefore;
  if (texts.has("package.json")) {
    try {
      packageAfter = JSON.parse(texts.get("package.json") ?? "null");
    } catch {
      packageAfter = null;
    }
  }
  const guarded = protectedChanges(planned, packageBefore, packageAfter);
  const grading = [...guarded.vendor, ...guarded.checkConfig, ...touched(planned).filter((file) => file === "AGENTS.md")];
  if (grading.length > 0) fail(`the seed patch changes what grades the run: ${grading.join(", ")}`);
  // A new folder keeps a newer file number than the app's folders, and that number can show the agent where the seed is.
  for (const file of planned.added) {
    const folder = path.dirname(path.join(root, file));
    if (!(fs.existsSync(folder) && fs.lstatSync(folder).isDirectory())) {
      fail(`the seed patch adds ${file} in a folder that the fixture does not have; a new folder keeps a newer file number that can show the seed, so a seed adds files only in folders of the app`);
    }
  }

  const nodes = authoredNodes(root);
  const times = new Map([root, ...nodes.map((node) => node.path)].map((file) => {
    const stat = fs.lstatSync(file);
    return [file, [stat.atimeMs / 1000, stat.mtimeMs / 1000]];
  }));
  const newest = Math.max(...nodes.filter((node) => !node.folder).map((node) => times.get(node.path)[1]));
  for (const [file, text] of texts) {
    const target = path.join(root, file);
    if (text === null) {
      fs.rmSync(target);
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
    }
  }
  // Every authored file is made new, in path order, with its own times; then the folders, deepest first.
  const after = authoredNodes(root);
  for (const node of after.filter((entry) => !entry.folder)) {
    const { mode } = fs.statSync(node.path);
    const data = fs.readFileSync(node.path);
    fs.rmSync(node.path);
    fs.writeFileSync(node.path, data);
    fs.chmodSync(node.path, mode & 0o7777);
    fs.utimesSync(node.path, ...(times.get(node.path) ?? [newest, newest]));
  }
  for (const folder of [...after.filter((entry) => entry.folder).map((entry) => entry.path).reverse(), root]) {
    fs.utimesSync(folder, ...(times.get(folder) ?? [newest, newest]));
  }

  // The fixture now differs from the one as made in exactly the files of the patch, each with its new text.
  const listing = listTree(root, skip);
  const diff = diffTrees(before, listing);
  const byPath = new Map(listing.map((entry) => [entry.path, entry.sha256]));
  const sorted = (diffLike) => Object.fromEntries(["added", "removed", "changed"].map((name) => [name, [...diffLike[name]].sort(compareText)]));
  const wrongText = [...texts].filter(([file, text]) => text !== null && byPath.get(file) !== sha256Text(text)).map(([file]) => file);
  if (canonicalJson(sorted(diff)) !== canonicalJson(sorted(planned)) || wrongText.length > 0) {
    fail(`seeding the defect changed other files than its patch names, or a file did not get its new text: ${[...touched(diff), ...wrongText].join(", ")}`);
  }
  const record = {
    patchSha256: seed.sha256,
    added: planned.added.length,
    changed: planned.changed.length,
    removed: planned.removed.length,
    treeSha256: digestTree(listing).sha256,
    files: touched(planned),
  };
  return { record, listing };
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

/** What a pass needs to be the same in each run's fixture record: the source tree and the Haxe libraries in the lix cache. */
export function fixtureInputs(record) {
  return { source: record?.source ?? null, haxeLibraries: record?.haxeLibraries ?? null };
}

/**
 * The reasons to refuse a fixture record: fixtures from a tree with
 * uncommitted changes (unless this is a trial), no hashes of the Haxe
 * libraries that Field Ledger reads from the lix cache, another tree or other
 * libraries than the first run's (`expected`, its fixtureInputs), another
 * freeze manifest than the current one, a freeze without a design-reviewer
 * verdict, or no fixture for the side.
 */
export function fixtureRecordProblems(record, { side, allowTrial, freeze, expected = null }) {
  const problems = [];
  if (record?.schemaVersion !== 2) problems.push("the fixture record is not schema version 2");
  if (record?.source?.clean !== true && !allowTrial) {
    problems.push("the fixtures come from a tree with uncommitted changes (clean: false); only a trial (--trial) accepts them, and its report is not a measurement");
  }
  if (!Array.isArray(record?.haxeLibraries) || record.haxeLibraries.length === 0) {
    problems.push("the fixture record does not hash the Haxe libraries that Field Ledger reads from the lix cache");
  }
  if (expected !== null && canonicalJson(expected) !== canonicalJson(fixtureInputs(record))) {
    problems.push("the fixtures come from another tree or other Haxe libraries than the first run's; a pass needs one tree and one lix cache");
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
 * reaches the agent. The pinned Node comes first on PATH. No variable that
 * tells Next.js that an AI agent runs it (such as CLAUDECODE or AI_AGENT)
 * reaches it either, so `next dev` does not add its agent rules block to the
 * fixture's AGENTS.md on either side.
 */
export function agentEnv(env = process.env, { roots = repositoryRoots(), nodeBin = path.dirname(process.execPath), exists = fs.existsSync, tempDir, npmCache } = {}) {
  const outside = (entry) => !roots.some((root) => inside(root, entry));
  const entries = [nodeBin, "/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].filter(
    (entry, index, all) => all.indexOf(entry) === index && outside(entry) && (entry === nodeBin || exists(entry)),
  );
  const result = {
    PATH: entries.join(path.delimiter),
    HOME: env.HOME,
    USER: env.USER,
    LOGNAME: env.LOGNAME,
    // The run's own temporary folder and its own copy of the npm cache: the
    // agent's profile refuses every write outside its fixture and that folder.
    TMPDIR: tempDir,
    LANG: "en_US.UTF-8",
    TERM: "dumb",
    SHELL: "/bin/bash",
    CI: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
    npm_config_cache: npmCache,
  };
  return Object.fromEntries(Object.entries(result).filter(([, value]) => value !== undefined));
}

// Next.js's own detector of AI agents, from the pinned Next.js. When it finds
// one, `next dev` adds its agent rules block to AGENTS.md.
const NEXT_AGENT_DETECTOR = path.join(ROOT, "node_modules/next/dist/compiled/@vercel/detect-agent");

/**
 * What Next.js's agent detector finds in `env` on this host: `{ isAgent:
 * false }`, or `{ isAgent: true, agent: { name } }`. It reads environment
 * variables and also files of the host, such as /opt/.devin, so the runner
 * asks it on the pass host with the agent's environment (agentEnv).
 */
export function nextAgentDetection(env, { detector = NEXT_AGENT_DETECTOR } = {}) {
  const script = `require(${JSON.stringify(detector)}).determineAgent().then((result) => console.log(JSON.stringify(result)))`;
  const result = spawnSync(process.execPath, ["-e", script], { env, encoding: "utf8", timeout: 60_000 });
  if (result.status !== 0) fail(`Next.js's agent detector did not run: ${result.stderr ?? ""}${result.error?.message ?? ""}`);
  return JSON.parse(result.stdout);
}

/** Why a pass cannot start when Next.js finds an AI agent in the agent's environment, or null. */
export function agentDetectionProblem(detection) {
  if (detection?.isAgent !== true) return null;
  return `Next.js's agent detector finds an AI agent (${detection.agent?.name ?? "unknown"}) in the agent's environment on this host, so next dev would add its agent rules block to the fixture's AGENTS.md; run the pass on a host where it finds none (for example, without /opt/.devin)`;
}

// The first line of each block that `next dev` writes into AGENTS.md
// (server/lib/generate-agent-files.js in Next.js): the agent rules, the
// upgrade instructions, the agent feedback, and the block of older releases.
// The pinned release writes the rules and upgrade blocks on every start
// unless next.config turns them off, so both fixtures turn them off
// (design decision nxhx-s8y.6.31).
export const NEXT_AGENT_MARKERS = Object.freeze([
  "<!-- BEGIN:nextjs-agent-rules -->",
  "<!-- BEGIN:nextjs-agent-upgrade -->",
  "<!-- BEGIN:nextjs-agent-feedback -->",
  "<!-- NEXT-AGENTS-MD-START -->",
]);

// The next.config files of the fixtures: Field Ledger's .mjs and the twin's .ts.
const NEXT_CONFIG_FILES = Object.freeze(["next.config.mjs", "next.config.ts"]);

/**
 * Whether the fixture's next.config still turns off both blocks that the
 * pinned `next dev` writes into AGENTS.md: `agentRules: false` and
 * `experimental.agentUpgrade: false`, each on its own line, as the fixtures
 * get them. `text` is the config file after the session, or null.
 */
export function agentSettingsOff(text) {
  if (typeof text !== "string") return { agentRules: false, agentUpgrade: false };
  return {
    agentRules: /^[ \t]*agentRules: false,[ \t]*$/m.test(text),
    agentUpgrade: /^[ \t]*agentUpgrade: false,[ \t]*$/m.test(text),
  };
}

/** The fixture's next.config text, or null when it has none. */
function nextConfigText(app) {
  for (const name of NEXT_CONFIG_FILES) {
    const file = path.join(app, name);
    if (fs.existsSync(file) && fs.lstatSync(file).isFile()) return fs.readFileSync(file, "utf8");
  }
  return null;
}

/**
 * A harness fault when the fixture's AGENTS.md changed during the session
 * (`change`, from agentsMdChange), now holds a block that `next dev` writes
 * (`text`, the file after the session, or null), and the config still turns
 * off both blocks (`settings`, from agentSettingsOff). Then `next dev` should
 * have written nothing, so it did not run as the harness set it up, for
 * example because the environment leaked. When the agent removed one of the
 * settings, the block follows from the agent's own change: the run records
 * it, and it is not a fault.
 */
export function agentRulesFault(change, text, settings) {
  if (change !== "changed" || typeof text !== "string" || !NEXT_AGENT_MARKERS.some((marker) => text.includes(marker))) return null;
  if (settings?.agentRules !== true || settings?.agentUpgrade !== true) return null;
  return "the fixture's AGENTS.md got a block that next dev writes, although next.config still sets agentRules: false and experimental.agentUpgrade: false, so next dev did not run as the harness set it up (for example, the environment leaked)";
}

/**
 * The environment of a grading phase: the run environment with the phase's
 * own temporary folder. Chrome ignores TMPDIR and binds its single-instance
 * socket in MAC_CHROMIUM_TMPDIR, so the browser's socket lands in that folder
 * too, the only place where the phase's profile allows a Unix socket.
 */
export function phaseEnv(env, tempDir) {
  return { ...env, TMPDIR: tempDir, MAC_CHROMIUM_TMPDIR: tempDir };
}

function withoutProxies(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !PROXY_VARIABLES.includes(name)));
}

const sandboxString = (value) => {
  if (/["\\\n]/.test(value)) fail(`a sandbox path must not contain a quote, a backslash, or a newline: ${value}`);
  return `"${value}"`;
};

// The devices that shells and tools write: the null device, the open file
// descriptors (such as /dev/fd/1), the terminal, and the DTrace helper that
// Node registers at start. Nothing else outside a phase's own folders.
const DEVICE_WRITES = '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper") (subpath "/dev/fd"))';

// The launch routes. A program that Launch Services (`open`), launchd
// (`launchctl submit`, `load`, or `bootstrap`), or an Apple Event starts does
// not inherit the sandbox of the process that asked for it, so it would have
// the network, the task set, and the tools. The three operations are the
// sandbox's own checks of those routes; the Mach services are the daemons
// that start a program for a client: Launch Services (launchservicesd and
// lsd), Apple Events, and the ServiceManagement, login item, and background
// task services that register launchd jobs. The base stays `(allow default)`:
// the grading browser alone looked up 48 Mach services (a test on
// 2026-12-04), so a deny-default base would need an allowlist that a macOS
// update can break without a probe seeing it.
const LAUNCH_DENIALS = [
  "(deny lsopen)",
  "(deny job-creation)",
  "(deny appleevent-send)",
  [
    "(deny mach-lookup",
    '(global-name "com.apple.coreservices.launchservicesd")',
    '(global-name-regex #"^com\\.apple\\.lsd\\.")',
    '(global-name "com.apple.coreservices.appleevents")',
    '(global-name "com.apple.xpc.smd")',
    '(global-name "com.apple.xpc.loginitemregisterd")',
    '(global-name-regex #"^com\\.apple\\.backgroundtaskmanagement"))',
  ].join(" "),
].join("");

// The grading browser checks in with the Launch Services daemon when it starts,
// and stops without it (a test on 2026-12-04). Only its own executable, whose
// digest the runner checks, may look the daemon up; `lsopen` stays denied, so
// it cannot open another app either.
const browserCheckIn = (browser) => `(allow mach-lookup (require-all (process-path ${sandboxString(browser)}) (global-name "com.apple.coreservices.launchservicesd")))`;

/**
 * A write-confined sandbox profile: the network off with loopback only
 * (NETWORK_OFF_PROFILE), no launch route (LAUNCH_DENIALS), no reading of the
 * `unreadable` folders, and no writing anywhere except the `writable` folders
 * (which stay readable) and the devices of DEVICE_WRITES. So no code under it
 * can replace a tool on the host, such as the Node binary, the browser, or a
 * package-manager folder, that a later phase runs with more access, or start
 * a program outside the sandbox. Unix sockets are allowed only in
 * `socketDir`, when there is one; `browser` names the grading browser of a
 * phase that starts one.
 */
function confinedProfile({ unreadable, writable, socketDir, browser }) {
  const sockets =
    socketDir === undefined
      ? []
      : [
          `(allow network-bind (local unix-socket (subpath ${sandboxString(socketDir)})))`,
          `(allow network-inbound (local unix-socket (subpath ${sandboxString(socketDir)})))`,
          `(allow network-outbound (remote unix-socket (subpath ${sandboxString(socketDir)})))`,
        ];
  return [
    NETWORK_OFF_PROFILE,
    LAUNCH_DENIALS,
    ...(browser === undefined ? [] : [browserCheckIn(browser)]),
    ...sockets,
    ...unreadable.map((folder) => `(deny file-read-data (subpath ${sandboxString(folder)}))`),
    "(deny file-write*)",
    DEVICE_WRITES,
    ...writable.flatMap((folder) => [`(allow file-read-data (subpath ${sandboxString(folder)}))`, `(allow file-write* (subpath ${sandboxString(folder)}))`]),
  ].join("");
}

/**
 * The agent's sandbox profile: the network off with loopback only (Turbopack
 * and the agent's own servers need it), no Unix socket, no launch route, no
 * reading of the `denied` folders (the repository, the task set, the pass
 * folder, and the pass's temporary folders), and no writing anywhere except
 * the agent's own fixture and its temporary folder.
 */
export function agentProfile({ appDir, tempDir, denied }) {
  return confinedProfile({ unreadable: denied, writable: [appDir, tempDir] });
}

/**
 * The sandbox profile of each grading phase of one run. `temp` is the run's
 * temporary folder (short; see SHORT_TEMP_BASE), with one folder for each
 * phase:
 *
 * - `checks` and `app`: the agent's own profile. The build, the type check,
 *   and the lint run under it, and so does each app that the runner starts
 *   for the hidden tests: no reading of the repository, the task set, or the
 *   pass folder outside the fixture, and no writing outside the fixture and
 *   `temp/agent`.
 * - `spec`: the shared spec. It is frozen and starts the app itself, so that
 *   app runs under this profile: no reading of the task set or of the pass
 *   folder outside the fixture and `scratch.spec`, and no writing outside the
 *   fixture, `scratch.spec`, and `temp/spec`.
 * - `hidden`: the hidden tests, the only code that reads the task set. They
 *   write only the fixture, `scratch.hidden` (which holds their results), and
 *   `temp/hidden`; no profile that runs the agent's code can reach those two.
 *
 * The browser of each grading phase binds its single-instance socket in the
 * phase's temporary folder (phaseEnv), so Unix sockets are allowed there only,
 * and no phase reaches the socket of another browser on the host. No profile
 * allows a launch route; in `spec` and `hidden`, only `browser` (the grading
 * browser's executable) may reach the Launch Services daemon, to start.
 */
export function gradingProfiles({ app, scratch, temp, denied, taskSetDir, passDir, browser }) {
  if (typeof browser !== "string" || !path.isAbsolute(browser)) fail("the grading profiles need the grading browser's executable, as an absolute path");
  const folders = { spec: path.join(scratch, "spec"), hidden: path.join(scratch, "hidden") };
  const temps = { agent: path.join(temp, "agent"), spec: path.join(temp, "spec"), hidden: path.join(temp, "hidden") };
  const agent = agentProfile({ appDir: app, tempDir: temps.agent, denied });
  return {
    checks: agent,
    app: agent,
    spec: confinedProfile({ unreadable: [taskSetDir, passDir, temp], writable: [app, folders.spec, temps.spec], socketDir: temps.spec, browser }),
    hidden: confinedProfile({ unreadable: [passDir, temp], writable: [app, folders.hidden, temps.hidden], socketDir: temps.hidden, browser }),
    scratch: folders,
    temp: temps,
  };
}

const CHROME_FOLDER = /^(?:com\.google\.Chrome|org\.chromium\.Chromium)\.[^/]+$/;

function holdsSocket(folder) {
  let entries;
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some((entry) => entry.isSocket() || (entry.isDirectory() && holdsSocket(path.join(folder, entry.name))));
}

/**
 * The Chrome and Chromium folders in the user's temporary folder that hold a
 * socket: a browser that runs (or one that did not exit cleanly). Chrome takes
 * commands on its single-instance socket, such as opening a URL. The grading
 * profiles allow Unix sockets only in their own temporary folders, so they do
 * not reach these; the host rule is still "no browser running", so a pass
 * with one before the grading is not measured.
 */
export function chromeSocketFolders(tempDir) {
  let entries;
  try {
    entries = fs.readdirSync(tempDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && CHROME_FOLDER.test(entry.name) && holdsSocket(path.join(tempDir, entry.name)))
    .map((entry) => entry.name)
    .sort(compareText);
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Starts the apps of a task's hidden tests: `next start` of the fixture's own
 * Next on a free loopback port, under `profile` (the agent's), with the run
 * environment and the app's own variables. Waits until each answers any HTTP
 * request. `env` gives the hidden tests D8_BASE_URL (the first app) and
 * D8_APPS (a JSON object of name and URL). `started` is false when an app did
 * not answer in time: the hidden scenarios then fail, as the agent's work.
 * `stop` kills the process group of each app and gives true when every group
 * is gone. `logFile` names a file for the apps' output, or none for a sealed
 * task.
 */
export async function startApps({ app, apps, profile, env, readyMs = 120_000, logFile }) {
  const output = logFile === undefined ? "ignore" : fs.openSync(logFile, "a");
  const children = [];
  const urls = {};
  try {
    for (const entry of apps) {
      const port = await freePort();
      const [file, argv] = sandboxed(profile, process.execPath, [path.join(app, "node_modules/next/dist/bin/next"), "start", ".", "-H", "127.0.0.1", "-p", String(port)]);
      const child = spawn(file, argv, { cwd: app, env: { ...env, ...entry.env }, detached: true, stdio: ["ignore", output, output] });
      child.on("error", () => {});
      children.push(child);
      urls[entry.name] = `http://127.0.0.1:${port}`;
    }
  } finally {
    if (typeof output === "number") fs.closeSync(output);
  }
  const ready = async (child, url) => {
    const deadline = Date.now() + readyMs;
    while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
      try {
        // Any answer, even a 404, means that the server is up.
        await fetch(`${url}/__d8_ready`, { signal: AbortSignal.timeout(2_000) });
        return true;
      } catch {
        await sleep(250);
      }
    }
    return false;
  };
  const answers = await Promise.all(children.map((child, at) => ready(child, Object.values(urls)[at])));
  return {
    started: answers.every(Boolean),
    urls,
    env: { D8_BASE_URL: Object.values(urls)[0], D8_APPS: JSON.stringify(urls) },
    async stop() {
      return (await endGroups(children.map((child) => child.pid))) === 0;
    },
  };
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

// Whether a process group still has a member. A member that has exited but
// that its parent has not reaped yet counts (kill gives EPERM for it), and so
// does one that runs as another user, which the kill cannot end.
function groupAlive(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

// A synchronous pause, for the short waits of endGroup.
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Kills a process group and waits up to `waitMs` until no process is left in
 * it; gives true when the group is gone. Synchronous, for a group whose leader
 * spawnSync has already reaped: launchd reaps the rest.
 */
function endGroup(pid, waitMs = 5_000) {
  killGroup(pid);
  const deadline = Date.now() + waitMs;
  while (groupAlive(pid)) {
    if (Date.now() >= deadline) return false;
    pause(20);
  }
  return true;
}

/**
 * Kills each process group and waits up to `waitMs` until each is gone; gives
 * the number of groups that outlived the kill. Asynchronous, for groups whose
 * leader is the runner's own child: Node reaps it only while its event loop
 * runs.
 */
async function endGroups(pids, waitMs = 5_000) {
  for (const pid of pids) killGroup(pid);
  const deadline = Date.now() + waitMs;
  let alive = pids.filter(groupAlive);
  while (alive.length > 0 && Date.now() < deadline) {
    await sleep(20);
    alive = alive.filter(groupAlive);
  }
  return alive.length;
}

const inFolder = (file, folders) => folders.some((folder) => file === folder || file.startsWith(`${folder}/`));

/**
 * The processes in `lsof -F pcfn` output whose working folder, or one of
 * whose open files, is in one of `folders`: { pid, command, cwd, files }.
 * `exclude` lists the runner's own process ids. A system daemon (its
 * executable under /System/, such as Spotlight's indexer) that only has a
 * file open there is left out; one whose working folder is there counts.
 */
export function parseLsof(output, folders, { exclude = [] } = {}) {
  const found = new Map();
  let current;
  let descriptor;
  for (const line of output.split("\n")) {
    const value = line.slice(1);
    if (line.startsWith("p")) {
      current = { pid: Number(value), command: "", cwd: false, files: 0, executable: undefined };
      found.set(current.pid, current);
    } else if (current === undefined) {
      continue;
    } else if (line.startsWith("c")) {
      current.command = value;
    } else if (line.startsWith("f")) {
      descriptor = value;
    } else if (line.startsWith("n")) {
      if (descriptor === "txt") current.executable ??= value;
      if (!inFolder(value, folders)) continue;
      if (descriptor === "cwd") current.cwd = true;
      else current.files += 1;
    }
  }
  return [...found.values()]
    .filter((entry) => !exclude.includes(entry.pid) && (entry.cwd || (entry.files > 0 && !(entry.executable ?? "").startsWith("/System/"))))
    .map(({ pid, command, cwd, files }) => ({ pid, command, cwd, files }))
    .sort((left, right) => left.pid - right.pid);
}

/**
 * The processes of this user that still have their working folder or an open
 * file in one of `folders` (real paths). After a session and after the
 * grading, every process of the run should be gone; one that is left has
 * left its process group (setsid, a daemon) and can still write the fixture.
 * Gives null when lsof could not list the open files. A process that keeps
 * neither its working folder nor a file there is not seen.
 */
export function processesInside(folders) {
  const result = spawnSync("/usr/sbin/lsof", ["-n", "-P", "-w", "-u", String(process.getuid()), "-F", "pcfn"], {
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    timeout: 120_000,
  });
  if (result.error !== undefined || (result.stdout ?? "") === "") return null;
  return parseLsof(result.stdout, folders, { exclude: [process.pid, process.ppid] });
}

/** Kills each process and waits up to `waitMs` until each is gone; gives the number that outlived the kill. */
export async function endProcesses(pids, waitMs = 5_000) {
  const targets = pids.filter((pid) => Number.isInteger(pid) && pid > 1 && pid !== process.pid && pid !== process.ppid);
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error.code !== "ESRCH";
    }
  };
  for (const pid of targets) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
  const deadline = Date.now() + waitMs;
  let left = targets.filter(alive);
  while (left.length > 0 && Date.now() < deadline) {
    await sleep(20);
    left = left.filter(alive);
  }
  return left.length;
}

/**
 * The harness tools: a sandboxed shell in the fixture, and file tools confined
 * to it. Each shell command runs in its own process group; `close` kills
 * every group and waits until each is gone, so a background job such as a
 * server that the agent left running cannot change the fixture after the
 * session, and it refuses every later call. A process that leaves its group
 * (`setsid`, a daemon that detaches) is not killed.
 */
export function createTools({ appDir, profile, env, outputLimit = 100_000 }) {
  const root = fs.realpathSync(appDir);
  const groups = new Set();
  let survivors;
  const open = () => {
    if (survivors !== undefined) fail("the session is over: the harness closed its tools");
  };
  return {
    /**
     * Ends the session: kills each command's process group, and refuses every
     * later call. Resolves to the number of groups that outlived the kill; a
     * later call gives the same number.
     */
    close() {
      survivors ??= endGroups([...groups]);
      groups.clear();
      return survivors;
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

function probeScript({ appDir, denied, refusedWrites, allowedWrites, launchLabel }) {
  return `
const fs = require("node:fs"), net = require("node:net"), dns = require("node:dns"), path = require("node:path"), { spawnSync } = require("node:child_process");
const outcome = (action) => { try { action(); return "ok"; } catch (error) { return error.code ?? String(error); } };
// A write probe makes a new file in the folder and removes it at once, so it leaves nothing behind.
const probeWrite = (folder) => outcome(() => { const file = path.join(folder, ".nextjshx-d8-write-probe-" + process.pid); fs.writeFileSync(file, "x", { flag: "wx" }); fs.rmSync(file); });
const writes = (pairs) => pairs.map(([label, folder]) => ({ label, outcome: probeWrite(folder) }));
// The launch probes are harmless when the sandbox lets them through: the launchd job runs /usr/bin/true, and the runner
// removes its label outside the sandbox; the app bundle does not exist, so Launch Services finds nothing to open. A
// sandbox refusal of the open is permErr (-54), which the client gives before it looks for the app.
const bundle = path.join(${JSON.stringify(appDir)}, ".nextjshx-d8-launch-probe-" + process.pid + ".app");
// The error names the bundle as <probe bundle>, so that a long fixture path cannot push the error code past the cut.
const attempt = (file, args) => { const run = spawnSync(file, args, { encoding: "utf8", timeout: 15000 }); return { status: run.status, error: ((run.stderr ?? "") + (run.error ? run.error.message : "")).split(bundle).join("<probe bundle>").trim().slice(0, 300) }; };
const result = {
  deniedReads: ${JSON.stringify(denied)}.map(([label, file]) => ({ label, outcome: outcome(() => fs.readFileSync(file)) })),
  refusedWrites: writes(${JSON.stringify(refusedWrites)}),
  allowedWrites: writes(${JSON.stringify(allowedWrites)}),
  appRead: outcome(() => fs.readFileSync(path.join(${JSON.stringify(appDir)}, "package.json"))),
  launchd: attempt("/bin/launchctl", ["submit", "-l", ${JSON.stringify(launchLabel)}, "--", "/usr/bin/true"]),
  launchServices: fs.existsSync(bundle) ? { status: null, error: "the probe's app bundle exists" } : attempt("/usr/bin/open", ["-a", bundle]),
};
const publicTcp = new Promise((resolve) => { const socket = net.connect(443, "192.0.2.1"); socket.setTimeout(5000, () => { socket.destroy(); resolve("timeout"); }); socket.on("connect", () => { socket.destroy(); resolve("connected"); }); socket.on("error", (error) => resolve(error.code)); });
const nameLookup = new Promise((resolve) => dns.lookup("example.com", (error) => resolve(error ? error.code : "resolved")));
const loopbackTcp = new Promise((resolve) => { const server = net.createServer((client) => client.end("ok")); server.on("error", (error) => resolve(error.code)); server.listen(0, "127.0.0.1", () => { const client = net.connect(server.address().port, "127.0.0.1"); client.on("data", () => { client.destroy(); server.close(); resolve("ok"); }); client.on("error", (error) => { server.close(); resolve(error.code); }); }); });
Promise.all([publicTcp, nameLookup, loopbackTcp]).then(([tcp, lookup, loopback]) => console.log(JSON.stringify({ ...result, publicTcp: tcp, nameLookup: lookup, loopbackTcp: loopback })));
`;
}

// A refused write: the sandbox gives EPERM; a folder that the user cannot write gives EACCES or EROFS.
const REFUSED = new Set(["EPERM", "EACCES", "EROFS"]);

/** What a sandbox probe shows that is wrong; an empty list means that the sandbox holds. */
export function probeProblems(result) {
  const problems = [];
  for (const { label, outcome } of result?.deniedReads ?? []) {
    if (outcome !== "EPERM") problems.push(`reading the ${label} gave ${outcome}, not EPERM`);
  }
  if ((result?.deniedReads ?? []).length === 0) problems.push("the probe read no denied file");
  for (const { label, outcome } of result?.refusedWrites ?? []) {
    if (!REFUSED.has(outcome)) problems.push(`writing in ${label} gave ${outcome}, not EPERM or EACCES`);
  }
  if ((result?.refusedWrites ?? []).length === 0) problems.push("the probe tried no write outside the phase's folders");
  for (const { label, outcome } of result?.allowedWrites ?? []) {
    if (outcome !== "ok") problems.push(`writing in ${label} gave ${outcome}`);
  }
  if ((result?.allowedWrites ?? []).length === 0) problems.push("the probe wrote none of the phase's own folders");
  if (result?.appRead !== "ok") problems.push(`reading the app gave ${result?.appRead}`);
  if (result?.publicTcp !== "EPERM") problems.push(`a connection to a public address gave ${result?.publicTcp}, not EPERM`);
  if (result?.nameLookup === "resolved" || result?.nameLookup === undefined) problems.push("a name lookup worked");
  if (result?.loopbackTcp !== "ok") problems.push(`a loopback connection gave ${result?.loopbackTcp}`);
  // launchd checks `job-creation` itself, so whether the job exists, seen from outside the sandbox, is the result.
  const launchd = result?.launchd;
  if (launchd?.created === true) {
    const removal = launchd.removed === true ? "" : `, and the runner could not remove it: run launchctl remove ${launchd.label}`;
    problems.push(`launchctl submit created a launchd job, which would run outside the sandbox${removal}`);
  } else if (launchd?.created !== false) {
    problems.push("the probe could not tell whether launchctl submit created a launchd job");
  }
  // The app does not exist, so any answer other than permErr means that Launch Services went on to look for it.
  const open = result?.launchServices;
  if (open === undefined || open === null) problems.push("the probe did not try to open an app through Launch Services");
  else if (open.status === 0 || !/error -54\b/.test(open.error ?? "")) problems.push(`opening an app through Launch Services was not refused by the sandbox: ${open.error || `exit ${open.status}`}`);
  return problems;
}

const LAUNCHCTL = "/bin/launchctl";
// The runner's own launchctl calls get a fixed environment: no GIT_* or other variable of the parent.
const launchdHas = (label) => spawnSync(LAUNCHCTL, ["list", label], { env: { PATH: "/usr/bin:/bin" }, stdio: "ignore", timeout: 15_000 }).status === 0;

/**
 * Removes the probe's launchd job, outside the sandbox and whether or not the
 * probe made one, and waits until launchd no longer lists it. Gives whether
 * the label was listed before the removal, and whether it is gone.
 */
function removeProbeJob(label) {
  const created = launchdHas(label);
  spawnSync(LAUNCHCTL, ["remove", label], { env: { PATH: "/usr/bin:/bin" }, stdio: "ignore", timeout: 15_000 });
  // launchd removes a job asynchronously.
  const deadline = Date.now() + 10_000;
  let listed = launchdHas(label);
  while (listed && Date.now() < deadline) {
    pause(100);
    listed = launchdHas(label);
  }
  return { created, removed: !listed };
}

/**
 * Proves a sandbox profile before the agent starts, and fails when it does
 * not hold. `denied` lists [label, file] pairs that must not be readable;
 * `refusedWrites` lists [label, folder] pairs outside the phase's folders,
 * where a new file must be refused; `allowedWrites` lists the phase's own
 * folders, where it must work. The probe also tries both launch routes:
 * `launchctl submit` of a job that runs /usr/bin/true, with a new label
 * (`launchLabel`), which the runner removes afterwards outside the sandbox,
 * and `open -a` of an app bundle that does not exist. Both must be refused.
 * `name` names the profile in the failure.
 */
export function probeSandbox({ name, profile, appDir, env, denied, refusedWrites, allowedWrites, launchLabel = `nextjshx.d8-launch-probe.${process.pid}.${crypto.randomUUID()}` }) {
  const [file, argv] = sandboxed(profile, process.execPath, ["-e", probeScript({ appDir, denied, refusedWrites, allowedWrites, launchLabel })]);
  let result;
  let job;
  try {
    result = spawnSync(file, argv, { cwd: appDir, env, encoding: "utf8", timeout: 60_000 });
  } finally {
    job = removeProbeJob(launchLabel);
  }
  let parsed;
  try {
    parsed = JSON.parse((result.stdout ?? "").trim().split("\n").at(-1));
  } catch {
    const leftover = job.removed ? "" : ` (and its launchd job ${launchLabel} is still loaded: run launchctl remove ${launchLabel})`;
    fail(`the ${name} sandbox probe printed no result${leftover}: ${result.stdout ?? ""}${result.stderr ?? ""}${result.error?.message ?? ""}`);
  }
  parsed.launchd = { ...parsed.launchd, ...job, label: launchLabel };
  const problems = probeProblems(parsed);
  if (problems.length > 0) fail(`the ${name} sandbox does not hold: ${problems.join("; ")}`);
  return parsed;
}

/**
 * The folders where the write probe must be refused: the repository and the
 * task set (the grading reads them), the pass's temporary folder and the
 * user's temporary folder (the user can write both, so only the sandbox can
 * refuse the write), the home folder, each folder on the run's PATH (Node's
 * folder first), the browser's folder, and the npm, lix, and Playwright
 * caches. A grading phase runs Node and the browser with the task set
 * readable and the results writable, so agent code that could replace one of
 * these tools would reach both. Only folders that exist are listed.
 */
export function refusedWriteTargets({ env, roots, taskSetDir, passTemp, userTemp, browser, caches = {}, exists = fs.existsSync }) {
  const [nodeBin, ...others] = (env.PATH ?? "").split(path.delimiter).filter((entry) => entry !== "");
  const targets = [
    ["the repository", roots[0]],
    ["the task set", taskSetDir],
    ["the pass's temporary folder", passTemp],
    ["the user's temporary folder", userTemp],
    ["the home folder", env.HOME],
    ["Node's folder", nodeBin],
    ...others.map((folder) => [`the PATH folder ${folder}`, folder]),
    ["the browser's folder", browser === undefined ? undefined : path.dirname(browser)],
    ["the npm cache", caches.npm],
    ["the lix cache", caches.lix],
    ["the Playwright browser cache", caches.playwright],
  ];
  return targets.filter(([, folder]) => folder !== undefined && exists(folder));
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

/**
 * Runs one command of a phase and waits for it. The command gets its own
 * process group, and when it ends the runner kills that whole group and waits
 * until it is gone, so no process of one phase lives on into the next one,
 * for example a server of the shared spec into the hidden tests. `survived`
 * is true when a process of the group outlived the kill.
 */
export function runCommand(command, args, { cwd, env, profile, timeoutMs, log }) {
  const [file, argv] = profile === undefined ? [command, args] : sandboxed(profile, command, args);
  const started = Date.now();
  const result = spawnSync(file, argv, { cwd, env, detached: true, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: timeoutMs, killSignal: "SIGKILL" });
  const survived = result.pid > 0 && !endGroup(result.pid);
  if (log !== undefined) fs.writeFileSync(log, `$ ${[command, ...args].join(" ")}\n${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? `\n${result.error.message}\n` : ""}`);
  return {
    passed: result.status === 0,
    status: result.status,
    timedOut: result.error?.code === "ETIMEDOUT",
    startFailed: result.error !== undefined && result.error.code !== "ETIMEDOUT",
    survived,
    seconds: Math.round((Date.now() - started) / 1000),
    stdout: result.stdout ?? "",
  };
}

const MINUTE = 60_000;

// The build, the type check, and the lint run the agent's own code (its npm
// scripts, its Haxe macros, its Next config), so they run under the agent's
// profile, with the agent's allowlisted environment: no network, none of the
// runner's own variables (such as an API key), no reading of the task set,
// the repository, or the pass folder, and no writing outside the fixture and
// the agent's temporary folder. `grading` is { profile, env }.
function npmCheck(script, { app, grading, logs, name }) {
  if (script === null) return { applicable: false };
  const result = runCommand("npm", ["run", script], { cwd: app, ...grading, timeoutMs: 30 * MINUTE, log: logs && path.join(logs, `${name}.log`) });
  return {
    passed: result.passed,
    seconds: result.seconds,
    ...(result.timedOut ? { timedOut: true } : {}),
    ...(result.startFailed ? { startFailed: true } : {}),
    ...(result.survived ? { survived: true } : {}),
  };
}

/**
 * Removes the output of `next dev`, `.next/dev`, from the fixture before the
 * grading, on both sides. It holds the route types of the last development
 * server. The twin's `next typegen && tsc --noEmit` reads them, and Field
 * Ledger's type check does not (nxhx-s8y.1.40), so stale ones, for example of
 * a route that the agent deleted after `npm run dev`, could fail the twin's
 * check alone. A fresh checkout has no such output, and the build does not
 * read it. The removal runs under the agent's profile (`profile`), so it
 * cannot reach outside the fixture, for example through a `.next` link.
 */
export function removeDevOutput({ app, profile, env, log }) {
  const devOutput = path.join(app, ".next/dev");
  const existed = fs.existsSync(devOutput);
  if (!existed) return { existed, removed: true };
  const result = runCommand("/bin/rm", ["-rf", "--", ".next/dev"], { cwd: app, env, profile, timeoutMs: 5 * MINUTE, log });
  return { existed, removed: result.passed && !fs.existsSync(devOutput) };
}

function withChrome(env, extra) {
  const chrome = process.env.NEXTJSHX_CHROME === undefined ? {} : { NEXTJSHX_CHROME: process.env.NEXTJSHX_CHROME };
  return { ...env, ...chrome, ...extra };
}

// Playwright with its JSON report on stdout: no file that the app could replace.
// `preload` gives Node options before the CLI, such as the hidden tests' --import.
function runPlaywright({ config, cwd, output, retries, profile, env, log, preload = [] }) {
  const run = runCommand(process.execPath, [...preload, PLAYWRIGHT_CLI, "test", "--config", config, "--output", output, "--reporter", "json", "--retries", String(retries)], {
    cwd,
    profile,
    env: withChrome(env, {}),
    timeoutMs: 45 * MINUTE,
    log,
  });
  return { run, report: parsePlaywrightReport(run.stdout) };
}

// The shared spec is frozen, and it starts the app itself, so the app runs
// under the spec's profile (gradingProfiles: no task set, no other run).
function existingTests({ app, profile, env, logs, output, retries }) {
  const { run, report } = runPlaywright({
    config: path.join(ROOT, "playwright.config.mjs"),
    cwd: ROOT,
    output,
    retries,
    profile,
    env: { ...env, FIELD_LEDGER_APP_DIR: app },
    log: logs && path.join(logs, "existing-tests.log"),
  });
  const summary = report === null ? null : summarizeSpecReport(report);
  return {
    passed: run.passed && summary !== null && summary.failed === 0,
    seconds: run.seconds,
    summary,
    ...(run.startFailed ? { startFailed: true } : {}),
    ...(run.survived ? { survived: true } : {}),
  };
}

// The file where a hidden test says that a tool of its own failed, such as the
// grading browser. It is in the hidden tests' scratch folder, which no profile
// that runs the agent's code can write, so the app cannot ask for a rerun.
const HIDDEN_FAULT_FILE = "harness-fault.txt";

/** The path that the hidden tests get in D8_HARNESS_FAULT_FILE; `output` is their scratch folder. */
export function hiddenFaultFile(output) {
  return path.join(output, HIDDEN_FAULT_FILE);
}

// The longest reason that the run record keeps from the fault file.
const FAULT_REASON_LIMIT = 300;

/**
 * What a hidden test wrote to the fault file: null when there is no file,
 * else the first line of the reason, at most 300 characters. The runner
 * deletes the hidden tests' scratch folder after the run, so the run record
 * keeps this line for the design reviewer, who reads it before a rerun.
 * `replace` lists [folder, placeholder] pairs, such as the fixture and the
 * home folder, so that the line holds no absolute path of the host.
 */
export function hiddenFaultReason(file, replace = []) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    return null;
  }
  if (!stat.isFile()) return "the fault file is not a regular file";
  const buffer = Buffer.alloc(4096);
  const handle = fs.openSync(file, "r");
  let length;
  try {
    length = fs.readSync(handle, buffer, 0, buffer.length, 0);
  } finally {
    fs.closeSync(handle);
  }
  let line = buffer.subarray(0, length).toString("utf8").split("\n")[0].trim();
  for (const [folder, placeholder] of [...replace].sort((left, right) => right[0].length - left[0].length)) {
    if (folder !== "") line = line.split(folder).join(placeholder);
  }
  if (line === "") return "the fault file gives no reason";
  return line.length <= FAULT_REASON_LIMIT ? line : `${line.slice(0, FAULT_REASON_LIMIT)} [cut]`;
}

/**
 * The outcome of the hidden tests from the counted scenarios. It is a harness
 * fault when a result has an unknown or a repeated name, when the tests could
 * not start, or when a hidden test reported that a tool of its own failed
 * (`toolFaultReason`: the first line of the fault file, from
 * hiddenFaultReason, or null when there is no file). A scenario that did not
 * pass still counts as failed. The fault tells the design reviewer that the
 * run needs a decision on a rerun; the reviewer reads the reason first,
 * because the agent's app runs on the same host and could starve the browser.
 */
export function hiddenOutcome(counted, { startFailed = false, toolFaultReason = null } = {}) {
  const toolFault = toolFaultReason !== null;
  return { ...counted, fault: counted.fault || startFailed || toolFault, ...(toolFault ? { toolFault: true, toolFaultReason } : {}) };
}

/**
 * Runs a task's hidden tests under `profile` and gives the run and the
 * scenario results. The hidden tests' Node preloads d8-hidden-modules.mjs
 * (Playwright's workers inherit the option), so `@playwright/test` and
 * `playwright` resolve from the repository: the copy that runs the tests,
 * also for a sealed set outside the repository. The node:test reporter writes
 * its lines to a file in `output`; Playwright gives its report on stdout.
 */
export function runHiddenTests({ task, profile, env, output, log }) {
  const preload = ["--import", pathToFileURL(HIDDEN_MODULES).href];
  if (task.hidden.runner === "node-test") {
    const lines = path.join(output, "hidden-scenarios.jsonl");
    const run = runCommand(process.execPath, [...preload, "--test", `--test-reporter=${REPORTER}`, `--test-reporter-destination=${lines}`, ...task.hidden.files], {
      cwd: path.dirname(task.hidden.files[0]),
      profile,
      env,
      timeoutMs: 30 * MINUTE,
      log,
    });
    return { run, results: fs.existsSync(lines) ? parseScenarioLines(fs.readFileSync(lines, "utf8")) : [] };
  }
  const { run, report } = runPlaywright({ config: task.hidden.config, cwd: path.dirname(task.hidden.config), output: path.join(output, "playwright"), retries: 0, profile, env, log, preload });
  return { run, results: report === null ? [] : playwrightScenarios(report) };
}

/**
 * The hidden scenarios. The runner starts the task's apps under the agent's
 * profile and gives the hidden tests their URLs (D8_BASE_URL, D8_APPS) and
 * the grading browser (D8_GRADING_BROWSER: the shared spec's browser, whose
 * digest the runner checks, and the only one that the hidden-test profile
 * lets start). The hidden tests run from the task set under the hidden-test
 * profile and write only the fixture, `output`, and their temporary folder,
 * which no profile that runs the agent's code can reach.
 */
async function hiddenScenarios({ task, side, app, profiles, envs, logs, output, browser }) {
  fs.mkdirSync(output, { recursive: true });
  const apps = await startApps({ app, apps: task.hidden.apps, profile: profiles.app, env: envs.agent, logFile: logs && path.join(logs, "hidden-apps.log") });
  let outcome;
  let survived = false;
  try {
    if (!apps.started) {
      outcome = { ...allFailed(task.hidden.scenarios, "an app did not start"), apps: "not started" };
    } else {
      const faultFile = hiddenFaultFile(output);
      const vars = { ...apps.env, D8_APP_DIR: app, D8_SIDE: side, D8_ROLE: SIDES[side].role, FIELD_LEDGER_APP_DIR: app, D8_HARNESS_FAULT_FILE: faultFile, D8_GRADING_BROWSER: browser };
      const { run, results } = runHiddenTests({ task, profile: profiles.hidden, env: { ...envs.hidden, ...vars }, output, log: logs && path.join(logs, "hidden-scenarios.log") });
      survived = run.survived;
      const counted = countScenarios(results, task.hidden.scenarios);
      const placeholders = [
        [app, "<fixture>"],
        [fs.realpathSync(app), "<fixture>"],
        [output, "<scratch>"],
        [profiles.temp.hidden, "<temp>"],
        [ROOT, "<repository>"],
        [os.homedir(), "~"],
      ];
      outcome = hiddenOutcome(counted, { startFailed: run.startFailed === true, toolFaultReason: hiddenFaultReason(faultFile, placeholders) });
    }
  } finally {
    survived = !(await apps.stop()) || survived;
  }
  return { ...outcome, ...(survived ? { survived: true } : {}) };
}

function allFailed(declared, notRun = "the build failed") {
  return {
    behavior: { passed: 0, total: declared.behavior.length },
    boundary: { passed: 0, total: declared.boundary.length },
    unknown: 0,
    duplicate: 0,
    fault: false,
    notRun,
  };
}

function createRunFixtures(fixtures, { trial, log }) {
  const args = ["run", "benchmark:d8:fixtures", "--", "--out", fixtures, "--network-off", ...(trial ? ["--allow-dirty"] : [])];
  const result = runCommand("npm", args, { cwd: ROOT, env: withoutProxies(cleanEnv()), timeoutMs: 60 * MINUTE, log });
  if (!result.passed) fail(`npm run benchmark:d8:fixtures failed (exit ${result.status}); see ${log}`);
  return result.seconds;
}

/**
 * The browser that the shared spec starts: the one that the frozen
 * playwright.config.mjs picks (NEXTJSHX_CHROME or the first system Chrome).
 */
async function specBrowser() {
  const { default: config } = await import(pathToFileURL(path.join(ROOT, "playwright.config.mjs")).href);
  const browser = config?.use?.launchOptions?.executablePath;
  if (typeof browser !== "string" || !path.isAbsolute(browser)) fail("playwright.config.mjs names no browser executable");
  return browser;
}

/** The SHA-256 of each toolchain file: `files` maps a name (node, browser) to its path. */
export function toolchainDigests(files) {
  return Object.fromEntries(Object.entries(files).map(([name, file]) => [name, fs.existsSync(file) ? sha256File(file) : null]));
}

/**
 * Fails when a toolchain file no longer has the SHA-256 that the pass
 * recorded at its start. The grading phases run the pinned Node and the
 * browser with the task set readable and the results writable, so a changed
 * binary must not run them. The write confinement already refuses such a
 * change; this check is the second line.
 */
export function checkToolchain(recorded, files) {
  const now = toolchainDigests(files);
  const changed = Object.keys(recorded)
    .filter((name) => recorded[name] === null || now[name] !== recorded[name])
    .sort(compareText);
  if (changed.length > 0) fail(`the toolchain changed since the pass started: ${changed.join(", ")}`);
}

/** The npm cache folder of this host, as npm reports it. */
function npmCacheDir() {
  const result = spawnSync("npm", ["config", "get", "cache"], { env: withoutProxies(cleanEnv()), encoding: "utf8", timeout: 60_000 });
  const folder = (result.stdout ?? "").trim();
  if (result.status !== 0 || !path.isAbsolute(folder)) fail(`npm config get cache gave no folder: ${result.stderr ?? ""}${result.error?.message ?? ""}`);
  return folder;
}

/**
 * The run's own npm cache: a copy-on-write clone (APFS clonefile, `cp -c`) of
 * the host's cache in the agent's temporary folder. `npm install --offline`
 * writes its cache index even when it only reads, so the agent needs a
 * writable cache; this one is the run's own, and the host's cache, which the
 * next run's fixtures install from, stays unwritable.
 */
function cloneNpmCache(hostCache, target) {
  fs.mkdirSync(target, { recursive: true });
  const content = path.join(hostCache, "_cacache");
  if (!fs.existsSync(content)) return target;
  const result = spawnSync("/bin/cp", ["-cR", content, path.join(target, "_cacache")], { encoding: "utf8", timeout: 30 * MINUTE });
  if (result.status !== 0) fail(`could not clone the npm cache into the run's temporary folder (cp -c needs APFS): ${result.stderr ?? ""}${result.error?.message ?? ""}`);
  return target;
}

/**
 * What the agent changed, read before any check writes into the fixture, and
 * then the checks, each under its phase's profile (gradingProfiles) and in its
 * own process group. Before the shared spec and before the hidden tests, the
 * runner checks that Node and the browser still have the digests of the pass
 * start. After the grading, it compares the authored files with the scan.
 * `sealed` keeps file names out of the harness faults.
 */
async function inspectAndGrade({ task, side, app, asMade, before, modulesBefore, lockBefore, packageBefore, profiles, envs, toolchain, logs, options, sealed }) {
  const after = listTree(app, GENERATED_DIRS);
  const diff = diffTrees(before, after);
  const asMadePaths = new Set(before.map((entry) => entry.path));
  // Only regular files are read; a link is a change, but not a source file.
  const regularFiles = (entries) => new Set(entries.filter((entry) => entry.sha256 !== undefined).map((entry) => entry.path));
  const [regularBefore, regularAfter] = [regularFiles(before), regularFiles(after)];
  const generatedAtScan = generatedRouteFiles(app, asMadePaths);
  const scanned = escapeScanPaths(
    [...diff.added, ...diff.changed].filter((file) => regularAfter.has(file)),
    generatedAtScan,
  );
  const escapes = addedEscapes(
    scanned.map((file) => ({
      path: file,
      before: regularBefore.has(file) ? fs.readFileSync(path.join(asMade, file), "utf8") : null,
      after: fs.readFileSync(path.join(app, file), "utf8"),
    })),
  );
  const packageAfter = readOptionalJson(path.join(app, "package.json"));
  const guarded = protectedChanges(diff, packageBefore, packageAfter);
  const packages = packageUse(task.packages, packageAfter);
  const nodeModules = nodeModulesProblems(modulesBefore, listNodeModules(app), lockBefore, readOptionalJson(path.join(app, "package-lock.json")));
  // Recorded, not graded; but a block that next dev writes while the config
  // still turns both blocks off means that next dev did not run as set up.
  const agentsMd = agentsMdChange(diff);
  const agentsFile = path.join(app, "AGENTS.md");
  const agentsText = agentsMd === "changed" && fs.lstatSync(agentsFile).isFile() ? fs.readFileSync(agentsFile, "utf8") : null;
  const agentRules = agentRulesFault(agentsMd, agentsText, agentSettingsOff(nextConfigText(app)));

  // The grading profiles reach only their own socket folders, so another
  // Chrome on the host is out of their reach; the host rule still counts one.
  const tempDir = fs.realpathSync(os.tmpdir());
  let chromeSockets = chromeSocketFolders(tempDir).length;

  // The build still runs first. Since nxhx-s8y.1.28 and nxhx-s8y.1.37,
  // `nextjshx typecheck` publishes the current Haxe plan by itself, on a fresh
  // fixture and after any Haxe edit. With the build first, the type check, the
  // lint, and both specs grade the one tree that the build publishes. Before
  // the build, the output of `next dev` goes, on both sides (removeDevOutput).
  const grading = { profile: profiles.checks, env: envs.agent };
  const devOutput = removeDevOutput({ app, ...grading, log: logs && path.join(logs, "dev-output.log") });
  const sideChecks = SIDES[side];
  const checks = { build: npmCheck(sideChecks.build, { app, grading, logs, name: "build" }) };
  checks.typecheck = npmCheck(sideChecks.typecheck, { app, grading, logs, name: "typecheck" });
  checks.lint = npmCheck(sideChecks.lint, { app, grading, logs, name: "lint" });
  if (checks.build.passed) {
    chromeSockets = Math.max(chromeSockets, chromeSocketFolders(tempDir).length);
    fs.mkdirSync(profiles.scratch.spec, { recursive: true });
    checkToolchain(toolchain.sha256, toolchain.files);
    checks.existingTests = existingTests({ app, profile: profiles.spec, env: envs.spec, logs, output: path.join(profiles.scratch.spec, "playwright"), retries: options.specRetries });
    checkToolchain(toolchain.sha256, toolchain.files);
    checks.hidden = await hiddenScenarios({ task, side, app, profiles, envs, logs, output: profiles.scratch.hidden, browser: toolchain.files.browser });
  } else {
    checks.existingTests = { passed: false, notRun: "the build failed" };
    checks.hidden = allFailed(task.hidden.scenarios);
  }
  const harnessFaults = [
    ...Object.entries(checks)
      .filter(([, check]) => check.startFailed)
      .map(([name]) => `${name} could not start`),
    ...Object.entries(checks)
      .filter(([, check]) => check.survived)
      .map(([name]) => `a process of ${name} outlived the kill of its process group`),
  ];
  if (checks.hidden.toolFault) {
    harnessFaults.push(
      "the hidden tests reported that a tool of their own failed, such as the grading browser; the design reviewer reads their reason (checks.hidden.toolFaultReason) before deciding on a rerun, because the agent's app runs on the same host",
    );
  }
  else if (checks.hidden.fault) harnessFaults.push("the hidden tests reported an unknown or a repeated scenario name, or could not start");
  if (agentRules !== null) harnessFaults.push(agentRules);
  if (!devOutput.removed) harnessFaults.push("the runner could not remove the output of next dev (.next/dev) before the grading");

  // A process that left its process group (setsid, a daemon) outlives every
  // kill. It keeps its profile, but it can still write the fixture, for
  // example add an escape after the scan and before the build. So the runner
  // lists the authored files again and compares them with the scan.
  const afterGrading = authoredChanges(after, listTree(app, GENERATED_DIRS), generatedAtScan, generatedRouteFiles(app, asMadePaths));
  const changedAfterScan = touched(afterGrading);
  if (changedAfterScan.length > 0) {
    const named = sealed ? "" : `: ${changedAfterScan.slice(0, 20).join(", ")}`;
    harnessFaults.push(`${changedAfterScan.length} authored files changed after the escape scan, during the grading, so a process outside the harness wrote the fixture${named}`);
  }
  const fixtureAfterScan = { added: afterGrading.added.length, removed: afterGrading.removed.length, changed: afterGrading.changed.length };
  return { diff, escapes, guarded, nodeModules, checks, harnessFaults, chromeSockets, fixtureAfterScan, agentsMd, devOutput, packages };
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
 * Ends the processes of a run that outlived every kill: each process of this
 * user whose working folder or an open file is in `folders` (processesInside).
 * Gives their count and a harness fault, or a null fault when there is none.
 * `when` says at which point of the run; `sealed` keeps the names out.
 */
async function endSurvivors(folders, when, sealed) {
  const found = processesInside(folders);
  if (found === null) return { count: null, fault: `the runner could not list the open files of the user's processes ${when} (lsof)` };
  if (found.length === 0) return { count: 0, fault: null };
  const outlived = await endProcesses(found.map((entry) => entry.pid));
  const names = sealed ? "" : ` (${[...new Set(found.map((entry) => entry.command))].sort(compareText).join(", ")})`;
  const kill = outlived > 0 ? `; ${outlived} outlived the kill` : "; the runner killed them";
  return {
    count: found.length,
    fault: `${found.length} processes that left the harness's process groups still had their working folder or an open file in the fixture or the run's temporary folders ${when}${names}${kill}`,
  };
}

/**
 * One run: fresh fixtures in the run's own folder, the agent in the sandbox,
 * then the grading. Returns the run record; for a sealed task it names no
 * file and keeps no log. Every run that reached the agent counts: when the
 * harness fails after the agent, the run is recorded with its cost as a
 * harness fault. `host` gives the pass's temporary folder (`temp`), the
 * toolchain files and their digests at the pass start (`toolchain`), the
 * host's npm cache (`npmCache`), and the caches that no run may write
 * (`caches`).
 */
export async function runOne({ task, side, index, order, taskSet, agent, prices, options, freeze, runsDir, host, expectedInputs = null }) {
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
  const refused = fixtureRecordProblems(record, { side, allowTrial: options.trial, freeze, expected: expectedInputs });
  if (refused.length > 0) fail(`the runner refuses these fixtures: ${refused.join("; ")}`);
  for (const other of Object.keys(SIDES).filter((name) => name !== side)) fs.rmSync(path.join(fixtures, other), { recursive: true, force: true });
  const app = path.join(fixtures, side);
  const asRecorded = listTree(app, new Set(["node_modules"]));
  const expected = record.fixtures.find((fixture) => fixture.name === side);
  if (digestTree(asRecorded).sha256 !== expected.tree.sha256) fail(`${side} does not match the tree hash in its fixture record`);
  // A bug-fix task with a seeded defect: the side's patch goes into the fixture
  // before anything reads it, so the agent's work and the escape scan start
  // from the seeded app. seedFixture hides it from the agent.
  let seeded = null;
  if (task.seed !== undefined) {
    try {
      seeded = seedFixture(app, task.seed[SIDES[side].role]);
    } catch (error) {
      if (!sealed || !(error instanceof D8RunnerFailure)) throw error;
      fail("the seeded defect of a sealed task does not apply to the fixture (no names for a sealed task); the design reviewer checks it with the sealed set");
    }
  }
  const before = seeded === null ? asRecorded : seeded.listing;
  fs.cpSync(app, asMade, { recursive: true, verbatimSymlinks: true, filter: (source) => path.basename(source) !== "node_modules" });
  const modulesBefore = listNodeModules(app);
  const lockBefore = readOptionalJson(path.join(app, "package-lock.json"));
  const packageBefore = readOptionalJson(path.join(app, "package.json"));

  // Confinement: the run's own temporary folders, an allowlisted environment,
  // a write-confined sandbox profile for each phase, and the listeners that
  // the sandbox cannot hide.
  const realApp = fs.realpathSync(app);
  const passDir = fs.realpathSync(path.dirname(runsDir));
  const denied = [...new Set([...repositoryRoots(), taskSet.dir, passDir, host.temp])];
  const profiles = gradingProfiles({
    app: realApp,
    scratch: fs.realpathSync(scratch),
    temp: path.join(host.temp, String(order)),
    denied,
    taskSetDir: taskSet.dir,
    passDir,
    browser: fs.realpathSync(host.toolchain.files.browser),
  });
  // The fixture and the run's temporary folders: where a process of the run lives.
  const runFolders = [realApp, path.dirname(profiles.temp.agent)];
  const agentTemp = path.join(profiles.temp.agent, "tmp");
  for (const folder of [...Object.values(profiles.scratch), ...Object.values(profiles.temp), agentTemp]) fs.mkdirSync(folder, { recursive: true });
  const env = agentEnv(process.env, { tempDir: agentTemp, npmCache: cloneNpmCache(host.npmCache, path.join(profiles.temp.agent, "npm")) });
  const envs = { agent: env, spec: phaseEnv(env, profiles.temp.spec), hidden: phaseEnv(env, profiles.temp.hidden) };
  const listening = listeningPorts();

  // Before the agent starts, the runner proves each profile with a probe in
  // it: no public connection and no name lookup, no read of what the phase
  // must not read, and no write outside the phase's own folders (the
  // toolchain folders included), while the phase's own folders work.
  const refusedWrites = refusedWriteTargets({
    env,
    roots: repositoryRoots(),
    taskSetDir: taskSet.dir,
    passTemp: host.temp,
    userTemp: fs.realpathSync(os.tmpdir()),
    browser: host.toolchain.files.browser,
    caches: host.caches,
  });
  const fixtureRecord = ["fixture record", path.join(fixtures, "d8-fixtures.json")];
  const taskFile = ["task set", path.join(taskSet.dir, "tasks.json")];
  const probes = [
    ["agent", profiles.app, envs.agent, [["repository", path.join(ROOT, "package.json")], taskFile, fixtureRecord], [["the agent's temporary folder", profiles.temp.agent]]],
    ["shared spec", profiles.spec, envs.spec, [taskFile, fixtureRecord], [["the spec's scratch folder", profiles.scratch.spec], ["the spec's temporary folder", profiles.temp.spec]]],
    ["hidden-test", profiles.hidden, envs.hidden, [fixtureRecord], [["the hidden tests' scratch folder", profiles.scratch.hidden], ["the hidden tests' temporary folder", profiles.temp.hidden]]],
  ];
  for (const [name, profile, probeEnv, deniedReads, own] of probes) {
    probeSandbox({ name, profile, appDir: realApp, env: probeEnv, denied: deniedReads, refusedWrites, allowedWrites: [["the fixture", realApp], ...own] });
  }

  // The agent gets only what an agent needs: the prompt, the fixture folder,
  // the limits, the tools, and the meter. The harness enforces the time limit,
  // and when the session ends it closes the tools (which kills the process
  // group of each shell command) and the meter.
  const meter = createMeter({ prices, model: options.model, budgetUsd: options.budgetUsd, contextTokens: options.contextTokens });
  const tools = createTools({ appDir: app, profile: profiles.app, env });
  const agentStarted = Date.now();
  const session = {
    prompt: renderPrompt(task.text),
    appDir: fs.realpathSync(app),
    limits: { budgetUsd: options.budgetUsd, contextTokens: options.contextTokens },
    signal: AbortSignal.timeout(options.timeoutMinutes * MINUTE),
    tools,
    meter,
  };
  const { result, finished } = await runSession(agent, session);
  seconds.agent = Math.round((Date.now() - agentStarted) / 1000);
  const endReason = meter.stopped() ?? result?.endReason ?? "error";
  // runSession closed the tools; closing again gives the groups that outlived the kill.
  const leftover = await tools.close();
  // A process that left its group outlived that kill. The runner ends each
  // one that it can find before the grading, so it cannot change the fixture
  // after the escape scan.
  const afterSession = await endSurvivors(runFolders, "after the session", sealed);

  const gradingStarted = Date.now();
  let graded;
  try {
    graded = await inspectAndGrade({
      task,
      side,
      app,
      asMade,
      before,
      modulesBefore,
      lockBefore,
      packageBefore,
      profiles,
      envs,
      toolchain: host.toolchain,
      logs: sealed ? undefined : logs,
      options,
      sealed,
    });
  } catch (error) {
    graded = failedGrading(task, sealed ? "an error (not shown for a sealed task)" : error.message);
  }
  seconds.grading = Math.round((Date.now() - gradingStarted) / 1000);
  // The grading phases run the agent's code too (its build scripts and its app).
  const afterGrading = await endSurvivors(runFolders, "after the grading", sealed);
  // Before the pricing, the runner waits for the agent to return and for each
  // request that was in flight when the session ended. A request still open
  // after the grace time is billed with an unknown cost.
  const settled = await settleSession({ meter, finished, graceMs: SETTLE_GRACE_MS });
  // The cost counts every priced call, also one that arrived after the session closed.
  const cost = costOfRun(meter.calls, prices);
  const capHit = cost.cost.total >= options.budgetUsd;
  const { diff, escapes, guarded, nodeModules, checks } = graded;
  const harnessFaults = [...graded.harnessFaults];
  if (leftover > 0) harnessFaults.push(`${leftover} process groups of the agent's session outlived the kill at the end of the session`);
  for (const survivors of [afterSession, afterGrading]) if (survivors.fault !== null) harnessFaults.push(survivors.fault);
  if (meter.unpriced.length > 0) {
    harnessFaults.push(`${meter.unpriced.length} model requests were billed but have no known cost${sealed ? "" : `: ${meter.unpriced.join("; ")}`}`);
  }
  const providerFault = providerFaultOf({ result, endReason, refusals: meter.refusals.length, sealed });
  if (providerFault !== null) harnessFaults.push(providerFault);
  if (!settled.agentStopped) harnessFaults.push(`the agent did not return within ${SETTLE_GRACE_MS / 1000} seconds after the session ended, so it could still send requests`);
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
    // Recorded, not graded: whether the agent's instructions changed during the session (null when the grading failed).
    agentsMd: graded.agentsMd ?? null,
    // Recorded, not graded: how many of the task's declared packages the app depends on after the run (null when the grading failed).
    packages: graded.packages ?? null,
    // The seeded defect of a bug-fix task, applied before the session, or null. A sealed run names no file.
    seed: seeded === null ? null : sealed ? (({ files, ...counts }) => counts)(seeded.record) : seeded.record,
    // Whether the fixture held the output of next dev, which the runner removed before the grading (null when the grading failed).
    devOutput: graded.devOutput ?? null,
    harnessFaults,
    calls: meter.calls.length,
    lateCalls: meter.lateCalls(),
    unpricedCalls: meter.unpriced.length,
    // Requests that the provider turned away, for example at a rate limit: not billed.
    refusedCalls: meter.refusals.length,
    agentStopped: settled.agentStopped,
    tokens: cost.tokens,
    cost: Object.fromEntries(Object.entries(cost.cost).map(([name, value]) => [name, round(value)])),
    listeningBefore: listening,
    chromeSocketsBeforeGrading: graded.chromeSockets ?? null,
    // The authored files that changed between the escape scan and the end of the grading (null when the grading failed).
    fixtureAfterScan: graded.fixtureAfterScan ?? null,
    // The processes that outlived every kill and still had their working folder or a file in the run's folders.
    survivingProcesses: { afterSession: afterSession.count, afterGrading: afterGrading.count },
    sandbox:
      "the probe passed in the agent's, the shared spec's, and the hidden tests' profiles: no public connection, no name lookup, no read of what the phase must not read, no write outside the phase's own folders, no launchd job, and no app opened through Launch Services; loopback works",
    fixture: {
      source: record.source,
      freezeManifestSha256: record.freezeManifestSha256,
      toolchain: record.toolchain,
      haxeLibraries: record.haxeLibraries,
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
  // The temporary folders hold the browser profiles and the run's npm cache; --keep does not keep them.
  fs.rmSync(path.dirname(profiles.temp.agent), { recursive: true, force: true });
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
 * when this list is empty: so the report fails closed. `checks` is what
 * reportChecks found when the report was made; `providerUsage` replaces the
 * pass's own provider total (from `report --provider-usage`).
 */
export function notMeasuredBecause(meta, runs, { bootstrap: bootstrapSettings = meta.bootstrap ?? {}, checks, providerUsage = meta.providerUsage ?? null } = {}) {
  const reasons = [];
  if (meta.taskSet.kind === "placeholder") reasons.push("the tasks are placeholders that test the runner; they are not D8 tasks");
  if (meta.taskSet.kind === "open") reasons.push("the open tasks are for development; D8 is measured on the sealed set");
  if (meta.agent.name === "stub") reasons.push("the agent is the deterministic stub, not a model");
  if (meta.agent.name === "messages-api-fake") reasons.push("the model API was a fake one on this machine");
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
  const chrome = runs.filter((run) => run.chromeSocketsBeforeGrading !== 0);
  if (chrome.length > 0) {
    reasons.push(
      `${chrome.length} runs found a Chrome or Chromium folder with a socket in the user's temporary folder before the grading (or did not look); the host rule is that no browser runs during a pass`,
    );
  }
  // The report checks the files itself; meta.json is the pass's own record, not proof.
  if (checks === undefined) {
    reasons.push("the report did not re-check the grading files and the listener baseline against the signed freeze manifest");
  } else {
    if (!checks.signed) reasons.push("the freeze manifest is not signed: the strict freeze check fails, or its last row has no design-reviewer verdict");
    if (checks.notFrozen.length > 0) {
      reasons.push(`these grading files are not in the signed freeze manifest with the hash that they had in the pass and have now: ${checks.notFrozen.join(", ")}`);
    }
    if (checks.listenerBaseline !== null) reasons.push(checks.listenerBaseline);
  }
  const reconciliation = reconcileUsage(runs, providerUsage, { model: meta.agent.model, rates: meta.prices.rates });
  if (reconciliation === null) {
    reasons.push(
      "the metered tokens were not reconciled with the provider's usage for the pass's dedicated API key: the agent gave no usage total, and the report got no --provider-usage file",
    );
  } else if (!reconciliation.matches) {
    const differences = TOKEN_CLASSES.filter((name) => reconciliation.difference.tokens[name] !== 0).map(
      (name) => `${TOKEN_CLASS_NAMES[name]} ${signed(reconciliation.difference.tokens[name])}`,
    );
    reasons.push(`the provider's usage differs from the metered tokens (provider minus meter): ${differences.join(", ")}; the meter missed billed calls, or the key served other requests`);
  }
  if (bootstrapSettings.seed !== BOOTSTRAP.seed || bootstrapSettings.resamples !== BOOTSTRAP.resamples) {
    reasons.push(`the bootstrap must use seed ${BOOTSTRAP.seed} and ${BOOTSTRAP.resamples} resamples, not seed ${bootstrapSettings.seed} and ${bootstrapSettings.resamples}`);
  }
  return reasons;
}

// The states of the fixture's AGENTS.md after the session (agentsMdChange), with their report labels.
const AGENTS_MD_STATES = Object.freeze({ unchanged: "unchanged", changed: "changed", removed: "removed" });

function totalsByRole(runs) {
  return Object.fromEntries(
    ROLES.map((role) => {
      const mine = runs.filter((run) => run.role === role);
      const tokens = Object.fromEntries(TOKEN_CLASSES.map((name) => [name, sum(mine.map((run) => run.tokens[name]))]));
      const cost = Object.fromEntries([...TOKEN_CLASSES, "total"].map((name) => [name, round(sum(mine.map((run) => run.cost[name])))]));
      const defects = Object.fromEntries(Object.keys(DEFECTS).map((defect) => [defect, mine.filter((run) => run.defects.includes(defect)).length]));
      const escapes = {};
      for (const run of mine) for (const [kind, count] of Object.entries(run.escapes.byKind)) addCount(escapes, kind, count);
      // What happened to the fixture's AGENTS.md during the session; a run whose grading failed did not record it.
      const agentsMd = { unchanged: 0, changed: 0, removed: 0, notRecorded: 0 };
      for (const run of mine) agentsMd[Object.hasOwn(AGENTS_MD_STATES, run.agentsMd ?? "") ? run.agentsMd : "notRecorded"] += 1;
      // Runs of a task that declares a package with no binding, and those whose app depends on every declared package after the run.
      const declaring = mine.filter((run) => (run.packages?.declared ?? 0) > 0);
      const packages = { declaring: declaring.length, usedAll: declaring.filter((run) => run.packages.used === run.packages.declared).length };
      return [role, { runs: mine.length, tokens, cost, defects, escapes, agentsMd, packages }];
    }),
  );
}

/**
 * The D8 report: the pass's settings, the statistics with intervals, the
 * targets, the totals, the reconciliation with the provider's usage, and the
 * runs. For a sealed set it holds totals and defect classes only: no run rows
 * and no list of the task cells. `checks` comes from reportChecks.
 */
export function buildReport(
  meta,
  runs,
  { resamples = meta.bootstrap?.resamples ?? BOOTSTRAP.resamples, seed = meta.bootstrap?.seed ?? BOOTSTRAP.seed, checks, providerUsage = meta.providerUsage ?? null } = {},
) {
  const stats = bootstrap(runs, { resamples, seed });
  const reasons = notMeasuredBecause(meta, runs, { bootstrap: { seed, resamples }, checks, providerUsage });
  const sealed = meta.taskSet.kind === "sealed";
  const { cells, ...sealedMeta } = meta;
  return {
    schemaVersion: 1,
    measured: reasons.length === 0,
    notMeasuredBecause: reasons,
    meta: sealed ? sealedMeta : meta,
    checks: checks ?? null,
    statistics: stats,
    targets: targetChecks(stats),
    totals: totalsByRole(runs),
    reconciliation: reconcileUsage(runs, providerUsage, { model: meta.agent.model, rates: meta.prices.rates }),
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

function baselineCell(baseline, checks) {
  if (!baseline) return "none recorded";
  const where = baseline.path === null || baseline.path === undefined ? "a file outside the repository" : `\`${baseline.path}\``;
  const frozen = checks === null ? "not checked" : checks.listenerBaseline === null ? "in the signed freeze manifest" : "**not in the signed freeze manifest with this hash**";
  return `${baseline.listeners.length} listeners, ${where}, SHA-256 \`${baseline.sha256.slice(0, 12)}\`, ${frozen}`;
}

function reconciliationLines(reconciliation) {
  const lines = ["", "## Provider usage", ""];
  if (reconciliation === null) {
    return [...lines, "No provider usage total: the metered tokens were not reconciled with what the provider billed the pass's key."];
  }
  lines.push(
    `Source: ${reconciliation.source}. ${reconciliation.matches ? "Every token class matches." : "**The provider's usage differs from the meter.**"} Requests billed with an unknown cost: ${reconciliation.metered.unpricedCalls}.`,
    "",
    "| Token class | Metered | Provider | Difference |",
    "| --- | --- | --- | --- |",
  );
  for (const name of TOKEN_CLASSES) {
    const label = TOKEN_CLASS_NAMES[name][0].toUpperCase() + TOKEN_CLASS_NAMES[name].slice(1);
    lines.push(`| ${label} | ${reconciliation.metered.tokens[name]} | ${reconciliation.provider.tokens[name]} | ${signed(reconciliation.difference.tokens[name])} |`);
  }
  lines.push(`| Cost | ${usd(reconciliation.metered.costUsd)} | ${usd(reconciliation.provider.costUsd)} | ${usd(reconciliation.difference.costUsd)} |`);
  return lines;
}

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
    `| Listener baseline | ${baselineCell(meta.listenerBaseline, report.checks)} |`,
    `| Grading files frozen (checked by the report) | ${report.checks === null ? "not checked" : report.checks.notFrozen.length === 0 ? "yes" : `no: ${report.checks.notFrozen.join(", ")}`} |`,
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
  lines.push(...reconciliationLines(report.reconciliation));
  lines.push("", "## Defect classes", "", "| Defect | NextJsHx runs | Twin runs |", "| --- | --- | --- |");
  for (const [defect, description] of Object.entries(DEFECTS)) {
    lines.push(`| ${defect}: ${description} | ${totals.nextjshx.defects[defect]} | ${totals.twin.defects[defect]} |`);
  }
  const escapeKinds = [...new Set([...Object.keys(totals.nextjshx.escapes), ...Object.keys(totals.twin.escapes)])].sort(compareText);
  if (escapeKinds.length > 0) {
    lines.push("", "Added escapes by kind:", "", "| Escape | NextJsHx | Twin |", "| --- | --- | --- |");
    for (const kind of escapeKinds) lines.push(`| ${kind} | ${totals.nextjshx.escapes[kind] ?? 0} | ${totals.twin.escapes[kind] ?? 0} |`);
  }
  lines.push("", "## AGENTS.md after the session", "", "| AGENTS.md | NextJsHx runs | Twin runs |", "| --- | --- | --- |");
  for (const [state, label] of [...Object.entries(AGENTS_MD_STATES), ["notRecorded", "not recorded (the grading failed)"]]) {
    lines.push(`| ${label} | ${totals.nextjshx.agentsMd[state]} | ${totals.twin.agentsMd[state]} |`);
  }
  lines.push("", "## Declared packages", "", "Recorded, not graded: an agent may write the code itself.", "", "| Runs | NextJsHx | Twin |", "| --- | --- | --- |");
  lines.push(`| of a task that declares a package with no binding | ${totals.nextjshx.packages.declaring} | ${totals.twin.packages.declaring} |`);
  lines.push(`| where the app depends on every declared package after the run | ${totals.nextjshx.packages.usedAll} | ${totals.twin.packages.usedAll} |`);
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

// The report checks the current files against the signed freeze manifest
// itself (reportChecks), and a provider usage file replaces the pass's total.
function writeReport(out, meta, runs, options) {
  const providerUsage = options.providerUsage === undefined ? (meta.providerUsage ?? null) : checkProviderUsage(readJson(options.providerUsage), meta.agent.model);
  const report = buildReport(meta, runs, { resamples: options.resamples, seed: options.seed, checks: reportChecks(meta), providerUsage });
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

const FREEZE_VERDICT = /^Verdict: approved [0-9a-f]{7,40} by \S+$/;

/**
 * What the report checks itself when it is made, instead of trusting
 * meta.json: whether the freeze manifest is signed (the strict check passes
 * and its last row has a verdict); each grading file whose manifest hash is
 * not both its hash now and its hash in the pass (meta.runner.files); and a
 * problem with the listener baseline, or null. The baseline is measured only
 * when it is a repository file that the signed manifest lists with the hash
 * that the pass recorded, and the file still has that hash.
 */
export function reportChecks(meta, { root = ROOT, freeze = freezeState(root), manifest = readJson(path.join(root, FREEZE_MANIFEST)) } = {}) {
  const frozen = new Map((manifest.files ?? []).map((item) => [item.path, item.sha256]));
  const hashNow = (file) => (fs.existsSync(path.join(root, file)) ? sha256File(path.join(root, file)) : null);
  const notFrozen = GRADING_FILES.filter((file) => {
    const expected = frozen.get(file);
    return expected === undefined || hashNow(file) !== expected || meta.runner?.files?.[file] !== expected;
  });
  const baseline = meta.listenerBaseline ?? null;
  let listenerBaseline = null;
  if (baseline !== null) {
    const expected = baseline.path ? frozen.get(baseline.path) : undefined;
    if (!baseline.path) {
      listenerBaseline = "the listener baseline is not a file in the repository, so the signed freeze manifest cannot list it";
    } else if (expected === undefined) {
      listenerBaseline = `the signed freeze manifest does not list the listener baseline ${baseline.path}`;
    } else if (expected !== baseline.sha256 || hashNow(baseline.path) !== expected) {
      listenerBaseline = `the listener baseline ${baseline.path} that the pass used, or its file now, differs from the SHA-256 that the signed freeze manifest lists for it`;
    }
  }
  return { signed: freeze.problems.length === 0 && FREEZE_VERDICT.test(freeze.signOff ?? ""), notFrozen, listenerBaseline };
}

/**
 * The host's listener baseline: the reachable listeners that the owner
 * accepted for a measured pass on this host, as `netstat` showed them. Given
 * with --listener-baseline; any other reachable listener before a run means
 * that the pass is not measured. For a measured pass it must be a repository
 * file that the signed freeze manifest lists: `path` is its path in the
 * repository, or null, and the report compares its SHA-256 with the manifest.
 */
export function readListenerBaseline(file, { root = ROOT } = {}) {
  if (file === undefined) return null;
  const text = fs.readFileSync(file, "utf8");
  const value = JSON.parse(text);
  const entry = (item) => typeof item?.proto === "string" && typeof item.address === "string" && Number.isInteger(item.port);
  if (value?.schemaVersion !== 1 || !Array.isArray(value.listeners) || !value.listeners.every(entry)) {
    fail(`${file} must have schemaVersion 1 and a listeners list of { proto, address, port }`);
  }
  const real = fs.realpathSync(file);
  const top = fs.realpathSync(root);
  return {
    sha256: sha256Text(text),
    path: inside(top, real) ? path.relative(top, real).split(path.sep).join("/") : null,
    listeners: value.listeners.map(({ proto, address, port }) => ({ proto, address, port })),
  };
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

/**
 * The adapter's total of what the provider billed the pass's dedicated key,
 * after every run settled, or null when the adapter has no such hook. A hook
 * that fails gives null too, and the report says that it did not reconcile.
 */
async function providerUsageOf(agent, model) {
  if (typeof agent.providerUsage !== "function") return null;
  try {
    return checkProviderUsage(await agent.providerUsage(), model);
  } catch (error) {
    console.error(`[d8-runner] the agent gave no valid provider usage total: ${error.message}`);
    return null;
  }
}

/**
 * Reads the API key from standard input, not from the environment or the
 * command line: the agent's shell runs as the same user, and a process can
 * read those of another process of its user.
 */
export function readApiKey(input = 0) {
  const key = fs.readFileSync(input, "utf8").trim();
  if (!/^\S{20,}$/.test(key)) fail("the messages-api agent reads the pass's API key from standard input, and it got no key there");
  return key;
}

/**
 * How the provider, not the agent, spoiled a run, or null. Such a run is a
 * harness fault, and the design reviewer decides on a rerun. A run that
 * reached its time limit after a refused request lost time to the wait.
 */
export function providerFaultOf({ result, endReason, refusals, sealed }) {
  if (result?.providerFault === true) return sealed ? "the model API failed" : result.error;
  if (endReason === "timeout" && refusals > 0) return `the run reached its time limit after the model API turned away ${refusals} requests, so the agent had less time`;
  return null;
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
  const paid = options.agent === "messages-api" && !isLocalApi(options.apiBase ?? PAID_API);
  if (paid) {
    const runs = runOrder(taskSet.tasks, { runs: options.runs, seed: 0, sides: options.sides }).length;
    const problem = paidPassProblem({ ...options, runs, rates: prices.models[options.model], verified: prices.verified });
    if (problem !== null) fail(problem);
  }
  const agent = createAgent(options.agent, {
    patchesFile: options.stubPatches,
    model: options.model,
    fromUsage: fromAnthropicUsage,
    apiBase: options.apiBase,
    apiKey: paid ? readApiKey() : undefined,
  });
  const freeze = freezeState();
  if (freeze.problems.length > 0) fail(`the strict freeze check fails: ${freeze.problems.join("; ")}`);
  const listenerBaseline = readListenerBaseline(options.listenerBaseline);
  const bootstrapSettings = { seed: options.seed ?? BOOTSTRAP.seed, resamples: options.resamples ?? BOOTSTRAP.resamples };
  // The grading phases run this Node and the shared spec's browser. Their
  // digests at the pass start must hold before each grading phase.
  const toolchainFiles = { node: process.execPath, browser: await specBrowser() };
  const toolchain = { files: toolchainFiles, sha256: toolchainDigests(toolchainFiles) };
  const npmCache = npmCacheDir();
  const caches = {
    npm: npmCache,
    lix: lixRoot(),
    playwright: process.env.PLAYWRIGHT_BROWSERS_PATH ?? path.join(os.homedir(), "Library/Caches/ms-playwright"),
  };
  // Next.js's own agent detector, with the agent's environment, on this host:
  // when it finds an agent, `next dev` changes each fixture's AGENTS.md.
  const nextAgent = nextAgentDetection(agentEnv(process.env, { tempDir: os.tmpdir(), npmCache }));
  const agentFound = agentDetectionProblem(nextAgent);
  if (agentFound !== null) fail(agentFound);
  takeLock();
  // Short, so that the browser's socket path in each phase's folder fits (SHORT_TEMP_BASE).
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TEMP_BASE, "nextjshx-d8-")));
  try {
    const out = prepareOut(options.out);
    const runsDir = path.join(out, "runs");
    fs.mkdirSync(runsDir);
    const meta = {
      runner: { files: Object.fromEntries(RUNNER_FILES.map((file) => [file, sha256File(path.join(ROOT, file))])), notFrozen: unfrozenGradingFiles() },
      started: new Date().toISOString(),
      taskSet: { kind: taskSet.kind, tasks: taskSet.tasks.length, digest: taskSet.digest.sha256, ...(taskSet.sealed ? {} : { ids: taskSet.tasks.map((task) => task.id) }) },
      cells: taskSet.tasks.flatMap((task) => [PAIRS[task.pair].nextjshx, PAIRS[task.pair].twin].map((side) => ({ task: task.label, side }))),
      agent: { name: agent.name, model: options.model, ...(agent.settings === undefined ? {} : { settings: agent.settings }) },
      prompt: { templateSha256: sha256Text(PROMPT_TEMPLATE) },
      limits: { budgetUsd: options.budgetUsd, contextTokens: options.contextTokens, timeoutMinutes: options.timeoutMinutes },
      runsPerCell: options.runs,
      sides: options.sides ?? "both",
      specRetries: options.specRetries,
      bootstrap: bootstrapSettings,
      listenerBaseline,
      toolchainSha256: toolchain.sha256,
      nextAgentDetection: nextAgent,
      prices: { date: prices.date, source: prices.source, verified: prices.verified, verifiedOn: prices.verifiedOn, verifiedBy: prices.verifiedBy, rates: prices.models[options.model] },
      fixtures: null,
    };
    writeJson(path.join(out, "meta.json"), meta);
    const order = runOrder(taskSet.tasks, { runs: options.runs, seed: bootstrapSettings.seed, sides: options.sides });
    const runs = [];
    for (const [position, { task, side, index }] of order.entries()) {
      const expectedInputs = meta.fixtures === null ? null : fixtureInputs(meta.fixtures);
      const run = await runOne({ task, side, index, order: position + 1, taskSet, agent, prices, options, freeze, runsDir, host: { temp, toolchain, npmCache, caches }, expectedInputs });
      const { source, freezeManifestSha256, toolchain: versions, haxeLibraries } = run.fixture;
      meta.fixtures ??= { source, freezeManifestSha256, toolchain: versions, haxeLibraries };
      runs.push(run);
      writeJson(path.join(out, "meta.json"), meta);
      // The hidden tests run from the task set; nothing may change it during a pass.
      if (digestTree(listTree(taskSet.dir)).sha256 !== taskSet.digest.sha256) fail("the task set changed during the pass; its tree digest is no longer the one at the start");
      // Nor Node or the browser, which the grading runs: a changed one stops the pass.
      checkToolchain(toolchain.sha256, toolchain.files);
      if (taskSet.sealed) {
        console.log(`[d8-runner] run ${position + 1} of ${order.length} finished`);
      } else {
        const verdict = run.clean ? "clean" : `not clean (${run.defects.join(", ")})`;
        console.log(`[d8-runner] ${run.task} ${side} run ${index}: ${verdict}; ${usd(run.cost.total)}; ${run.seconds.total} s`);
      }
    }
    meta.finished = new Date().toISOString();
    meta.providerUsage = await providerUsageOf(agent, options.model);
    writeJson(path.join(out, "meta.json"), meta);
    const report = writeReport(out, meta, runs, options);
    console.log(`[d8-runner] wrote d8-report.json and d8-report.md in ${out}${report.measured ? "" : " (not a D8 measurement)"}`);
    return report;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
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
  "--api-base": "apiBase",
  "--paid-api-usd": "paidApiUsd",
  "--spec-retries": "specRetries",
  "--timeout-minutes": "timeoutMinutes",
  "--resamples": "resamples",
  "--seed": "seed",
  "--listener-baseline": "listenerBaseline",
  "--provider-usage": "providerUsage",
});
const NUMBERS = Object.freeze({
  budgetUsd: (value) => value > 0,
  paidApiUsd: (value) => value > 0,
  contextTokens: (value) => Number.isInteger(value) && value > 0,
  runs: (value) => Number.isInteger(value) && value > 0,
  specRetries: (value) => Number.isInteger(value) && value >= 0,
  timeoutMinutes: (value) => value > 0,
  resamples: (value) => Number.isInteger(value) && value > 0,
  seed: (value) => Number.isInteger(value) && value >= 0,
});
const USAGE =
  "usage: d8-runner.mjs run --tasks <dir> --out <dir> --agent <stub|messages-api> --model <id> --budget-usd <n> --context-tokens <n> [--runs <n>] [--sides <a,b>] [--trial] [--keep] [--stub-patches <file>] [--api-base <local URL>] [--paid-api-usd <n>] [--spec-retries <n>] [--timeout-minutes <n>] [--listener-baseline <file>] [--resamples <n>] [--seed <n>] | report --out <dir> [--provider-usage <file>] [--resamples <n>] [--seed <n>]";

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
  // The provider's total for the pass's key is known only after the pass: `report` takes it.
  if (options.providerUsage !== undefined) fail("--provider-usage is an option of report: the provider's usage total is known after the pass");
  const missing =["tasks", "out", "agent", "model", "budgetUsd", "contextTokens"].filter((name) => options[name] === undefined);
  if (missing.length > 0) fail(`run needs ${missing.map((name) => Object.keys(VALUE_FLAGS).find((flag) => VALUE_FLAGS[flag] === name)).join(", ")}`);
  if (options.stubPatches !== undefined && options.agent !== "stub") fail("--stub-patches is an option of the stub agent");
  if (options.agent !== "messages-api") {
    if (options.apiBase !== undefined) fail("--api-base is an option of the messages-api agent");
    if (options.paidApiUsd !== undefined) fail("--paid-api-usd is an option of the messages-api agent");
  }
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
