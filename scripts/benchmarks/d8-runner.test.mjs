import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import net from "node:net";

import { createAgent, stubAgent } from "./d8-agents.mjs";
import { drawPick, drawRecordProblems, drawTableRows, FAULT_CLASSES, readDrawCell } from "./d8-draw.mjs";
import { digestTree, listTree, NETWORK_OFF_PROFILE } from "./d8-fixtures.mjs";
import {
  addedEscapes,
  agentDetectionProblem,
  agentEnv,
  agentProfile,
  agentRulesFault,
  agentSettingsOff,
  agentsMdChange,
  applyHunks,
  authoredChanges,
  bootstrap,
  BOOTSTRAP,
  buildReport,
  checkPrices,
  checkProviderUsage,
  checkSealedOptions,
  checkToolchain,
  chromeSocketFolders,
  costOfCall,
  costOfRun,
  countEscapes,
  countScenarios,
  createMeter,
  createTools,
  DEFECTS,
  diffTrees,
  endProcesses,
  escapeScanPaths,
  failedGrading,
  fixtureRecordProblems,
  fromAnthropicUsage,
  generatedRouteFiles,
  GRADING_FILES,
  gradeRun,
  gradingProfiles,
  harnessFailureVerdict,
  haxeCode,
  hiddenFaultFile,
  hiddenFaultReason,
  hiddenOutcome,
  loadTaskSet,
  median,
  missingRuns,
  mulberry32,
  NEXT_AGENT_MARKERS,
  nextAgentDetection,
  nodeModulesProblems,
  notMeasuredBecause,
  packageName,
  packageUse,
  parseArguments,
  parseLsof,
  parseNetstat,
  parsePlaywrightReport,
  parseScenarioLines,
  parseSeedPatch,
  phaseEnv,
  playwrightScenarios,
  pointStats,
  PRICES_PATH,
  probeProblems,
  probeSandbox,
  processesInside,
  protectedChanges,
  PROXY_VARIABLES,
  quantile,
  readListenerBaseline,
  reconcileUsage,
  refusedWriteTargets,
  removeDevOutput,
  renderMarkdown,
  renderPrompt,
  reportChecks,
  resolveInside,
  runCommand,
  runHiddenTests,
  runOrder,
  runSession,
  runsBeyondBaseline,
  seedFixture,
  settleSession,
  startApps,
  targetChecks,
  toolchainDigests,
  unfrozenGradingFiles,
} from "./d8-runner.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PLACEHOLDERS = path.join(ROOT, "tests/d8-runner/placeholder-tasks");
const OPEN_TASKS = path.join(ROOT, "benchmarks/d8-open-tasks");

const PRICES = {
  schemaVersion: 1,
  currency: "USD",
  unit: "per million tokens",
  date: "2026-12-03",
  source: "test",
  verified: false,
  models: { m: { uncachedInput: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1, output: 10 } },
};

function temporary(t) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "d8-runner-test-")));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function write(root, files) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}

const MACOS_SANDBOX = { skip: process.platform !== "darwin" || !fs.existsSync("/usr/bin/sandbox-exec") };

// ---------------------------------------------------------------------------
// Cost
// ---------------------------------------------------------------------------

test("a Messages API usage object becomes the four token classes, with the 1-hour cache writes apart", () => {
  const call = fromAnthropicUsage("m", {
    input_tokens: 10,
    cache_creation_input_tokens: 30,
    cache_read_input_tokens: 40,
    output_tokens: 50,
    cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 10 },
  });
  assert.deepEqual(call, { model: "m", uncachedInput: 10, cacheWrite: 30, cacheWrite1h: 10, cacheRead: 40, output: 50 });
  assert.deepEqual(fromAnthropicUsage("m", { input_tokens: 1, output_tokens: 2 }), {
    model: "m",
    uncachedInput: 1,
    cacheWrite: 0,
    cacheWrite1h: 0,
    cacheRead: 0,
    output: 2,
  });
  assert.throws(() => fromAnthropicUsage("m", { input_tokens: -1, output_tokens: 0 }), /input_tokens/);
  assert.throws(() => fromAnthropicUsage("m", { input_tokens: 1.5, output_tokens: 0 }), /input_tokens/);
  assert.throws(() => fromAnthropicUsage("m", { output_tokens: 0 }), /input_tokens/);
  assert.throws(
    () => fromAnthropicUsage("m", { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1, cache_creation: { ephemeral_1h_input_tokens: 2 } }),
    /1-hour/,
  );
});

test("each token class costs its list price per million tokens", () => {
  const million = { model: "m", uncachedInput: 1_000_000, cacheWrite: 3_000_000, cacheWrite1h: 1_000_000, cacheRead: 1_000_000, output: 1_000_000 };
  // 2 M of 5-minute writes at 2.5 and 1 M of 1-hour writes at 4.
  assert.deepEqual(costOfCall(million, PRICES), { uncachedInput: 2, cacheWrite: 9, cacheRead: 0.1, output: 10 });
  const run = costOfRun(
    [
      { model: "m", uncachedInput: 1000, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, output: 100 },
      { model: "m", uncachedInput: 500, cacheWrite: 2000, cacheWrite1h: 0, cacheRead: 4000, output: 200 },
    ],
    PRICES,
  );
  assert.deepEqual(run.tokens, { uncachedInput: 1500, cacheWrite: 2000, cacheRead: 4000, output: 300 });
  assert.ok(Math.abs(run.cost.uncachedInput - 0.003) < 1e-12);
  assert.ok(Math.abs(run.cost.cacheWrite - 0.005) < 1e-12);
  assert.ok(Math.abs(run.cost.cacheRead - 0.0004) < 1e-12);
  assert.ok(Math.abs(run.cost.output - 0.003) < 1e-12);
  assert.ok(Math.abs(run.cost.total - 0.0114) < 1e-12);
  assert.throws(() => costOfCall({ ...million, model: "other" }, PRICES), /no row for other/);
});

test("the meter stops a run at the budget cap and at the context limit, and refuses another model", () => {
  const meter = createMeter({ prices: PRICES, model: "m", budgetUsd: 0.01, contextTokens: 1000 });
  const call = { model: "m", uncachedInput: 100, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, output: 400 };
  assert.deepEqual(meter.record(call), { stop: false });
  assert.deepEqual(meter.record(call), { stop: false });
  // 0.0002 + 0.004 per call: the third call reaches 0.0126.
  assert.deepEqual(meter.record(call), { stop: true, reason: "budget-cap" });
  assert.equal(meter.calls.length, 3);
  assert.equal(meter.stopped(), "budget-cap");
  const context = createMeter({ prices: PRICES, model: "m", budgetUsd: 10, contextTokens: 1000 });
  assert.deepEqual(context.record({ ...call, uncachedInput: 600, cacheRead: 401 }), { stop: true, reason: "context-limit" });
  // A call that the meter cannot price was still billed: it is kept as unpriced, not thrown away.
  assert.deepEqual(context.record({ ...call, model: "x" }), { stop: true, reason: "unpriced" });
  assert.deepEqual(context.record({ ...call, output: -1 }), { stop: true, reason: "unpriced" });
  assert.equal(context.calls.length, 1);
  assert.equal(context.unpriced.length, 2);
  assert.match(context.unpriced[0], /this run uses m/);
  assert.match(context.unpriced[1], /output/);
});

test("the meter tracks each request from its start: an aborted one, and one still open when the run is priced, are billed but unknown", async () => {
  const meter = createMeter({ prices: PRICES, model: "m", budgetUsd: 10, contextTokens: 1_000_000 });
  const call = { model: "m", uncachedInput: 100, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, output: 100 };
  const first = meter.begin();
  const aborted = meter.begin();
  const open = meter.begin();
  assert.equal(meter.inFlight(), 3);
  assert.deepEqual(first.record(call), { stop: false });
  assert.throws(() => first.record(call), /already ended/);
  aborted.abandon("the time limit aborted it");
  assert.equal(meter.inFlight(), 1);
  assert.match(meter.unpriced[0], /the time limit aborted it/);
  // settle() waits for the open request, or gives up at the deadline.
  assert.equal(await meter.settle(20), false);
  const settled = meter.settle(5_000);
  meter.close();
  assert.deepEqual(open.record(call), { stop: true, reason: "closed" });
  assert.equal(await settled, true);
  assert.equal(meter.lateCalls(), 1);
  // A request still open at the seal is unpriced; nothing that ends later changes the run.
  const hanging = meter.begin();
  assert.equal(meter.seal(), 1);
  assert.match(meter.unpriced.at(-1), /still open/);
  assert.deepEqual(hanging.record(call), { stop: true, reason: "sealed" });
  assert.equal(meter.calls.length, 2);
  assert.deepEqual(meter.begin().record(call), { stop: true, reason: "sealed" });
  assert.equal(meter.calls.length, 2);
});

test("the runner waits for the agent and its requests before it prices a run, and marks an agent that does not stop", async () => {
  const call = { model: "m", uncachedInput: 100, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, output: 100 };
  const session = (timeoutMs) => {
    const closed = [];
    return {
      closed,
      session: {
        prompt: "p",
        signal: AbortSignal.timeout(timeoutMs),
        meter: createMeter({ prices: PRICES, model: "m", budgetUsd: 10, contextTokens: 1_000_000 }),
        tools: { close: () => closed.push("tools") },
      },
    };
  };
  // The agent's last request is still in flight when the time limit passes.
  const slow = session(30);
  const slowAgent = {
    async run({ meter }) {
      const request = meter.begin();
      await new Promise((resolve) => setTimeout(resolve, 150));
      request.record(call);
      return { endReason: "done" };
    },
  };
  const ended = await runSession(slowAgent, slow.session);
  assert.deepEqual(ended.result, { endReason: "timeout" });
  assert.deepEqual(slow.closed, ["tools"]);
  assert.equal(slow.session.meter.calls.length, 0);
  assert.deepEqual(await settleSession({ meter: slow.session.meter, finished: ended.finished, graceMs: 5_000 }), { agentStopped: true, unsettled: 0 });
  assert.equal(slow.session.meter.calls.length, 1);
  assert.equal(slow.session.meter.lateCalls(), 1);
  // An agent that never stops: its open request is unpriced, and the run says that the agent did not stop.
  const stuck = session(20);
  const stuckAgent = {
    run({ meter }) {
      meter.begin();
      return new Promise(() => {});
    },
  };
  const hung = await runSession(stuckAgent, stuck.session);
  assert.deepEqual(hung.result, { endReason: "timeout" });
  assert.deepEqual(await settleSession({ meter: stuck.session.meter, finished: hung.finished, graceMs: 50 }), { agentStopped: false, unsettled: 1 });
  assert.equal(stuck.session.meter.unpriced.length, 1);
  // An agent that throws ends the run with an error.
  const broken = session(5_000);
  const thrown = await runSession({ run: async () => { throw new Error("boom"); } }, broken.session);
  assert.deepEqual(thrown.result, { endReason: "error", error: "boom" });
});

test("a provider usage total reconciles with the metered tokens of a pass, and any difference is reported", () => {
  // The costs are the list prices of these tokens in PRICES.
  const runs = [
    { tokens: { uncachedInput: 100, cacheWrite: 20, cacheRead: 300, output: 50 }, cost: { total: 0.00078 }, unpricedCalls: 0 },
    { tokens: { uncachedInput: 50, cacheWrite: 0, cacheRead: 100, output: 10 }, cost: { total: 0.00021 }, unpricedCalls: 1 },
  ];
  const usage = (tokens) => checkProviderUsage({ schemaVersion: 1, source: "the provider's usage page for the pass's key", model: "m", tokens }, "m");
  const same = usage({ uncachedInput: 150, cacheWrite: 20, cacheWrite1h: 0, cacheRead: 400, output: 60 });
  const rates = PRICES.models.m;
  const matched = reconcileUsage(runs, same, { model: "m", rates });
  assert.equal(matched.matches, true);
  assert.deepEqual(matched.difference.tokens, { uncachedInput: 0, cacheWrite: 0, cacheRead: 0, output: 0 });
  assert.equal(matched.metered.unpricedCalls, 1);
  const more = reconcileUsage(runs, usage({ uncachedInput: 1150, cacheWrite: 20, cacheRead: 400, output: 60 }), { model: "m", rates });
  assert.equal(more.matches, false);
  assert.equal(more.difference.tokens.uncachedInput, 1000);
  assert.ok(Math.abs(more.difference.costUsd - 0.002) < 1e-9);
  assert.equal(reconcileUsage(runs, null, { model: "m", rates }), null);
  assert.throws(() => usage({ uncachedInput: -1, cacheWrite: 0, cacheRead: 0, output: 0 }), /uncachedInput/);
  assert.throws(() => checkProviderUsage({ schemaVersion: 1, source: "x", model: "other", tokens: same.tokens }, "m"), /model/);
  assert.throws(() => checkProviderUsage({ schemaVersion: 1, source: "", model: "m", tokens: same.tokens }, "m"), /source/);
});

test("after the session closes, the meter says stop at once, and a late call still counts", () => {
  const meter = createMeter({ prices: PRICES, model: "m", budgetUsd: 10, contextTokens: 1_000_000 });
  const call = { model: "m", uncachedInput: 100, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, output: 100 };
  assert.deepEqual(meter.record(call), { stop: false });
  meter.close();
  assert.deepEqual(meter.record(call), { stop: true, reason: "closed" });
  assert.equal(meter.calls.length, 2);
  assert.equal(meter.lateCalls(), 1);
  // The late call is paid for, so it is in the cost; it does not change how the run ended.
  assert.ok(Math.abs(costOfRun(meter.calls, PRICES).cost.total - 0.0024) < 1e-12);
  assert.equal(meter.stopped(), null);
});

test("the committed price table is valid, dated, sourced, and unverified until the coordinator prices one pass", () => {
  const prices = checkPrices(JSON.parse(fs.readFileSync(PRICES_PATH, "utf8")));
  assert.equal(prices.verified, false);
  assert.match(prices.source, /pricing/);
  assert.ok(Object.keys(prices.models).length >= 2);
  assert.throws(() => checkPrices({ ...PRICES, source: "" }), /source/);
  assert.throws(() => checkPrices({ ...PRICES, verified: true }), /verifiedBy/);
  assert.throws(() => checkPrices({ ...PRICES, models: { m: { ...PRICES.models.m, output: -1 } } }), /models\.m\.output/);
  assert.throws(() => checkPrices({ ...PRICES, unit: "per token" }), /unit/);
});

// ---------------------------------------------------------------------------
// Escapes
// ---------------------------------------------------------------------------

test("TypeScript escapes are found in code and comments, and look-alikes are not", () => {
  const escapes = countEscapes(
    "a.tsx",
    [
      "// @ts-ignore",
      "const a: any = b!;",
      "const c = d as any[];",
      "/* @ts-expect-error */ f();",
      "// @ts-nocheck",
      "// eslint-disable-next-line no-console",
      "/* eslint no-console: off */",
      "export default { typescript: { ignoreBuildErrors: true }, eslint: { ignoreDuringBuilds: true } };",
      "const view = <p>{x} {/* eslint-disable-line */}</p>;",
    ].join("\n"),
  );
  assert.deepEqual(escapes, {
    "@ts-ignore": 1,
    any: 2,
    "non-null !": 1,
    "@ts-expect-error": 1,
    "@ts-nocheck": 1,
    "eslint-disable": 2,
    "eslint inline config": 1,
    "build check off": 2,
  });
  const clean = countEscapes(
    "b.tsx",
    [
      'const anyValue = "any"; const t = a !== b && !c;',
      "const x = [1] as const; type U = unknown;",
      "// any comment that names no directive",
      "const view = <p>// @ts-ignore is text here, and so is any</p>;",
    ].join("\n"),
  );
  assert.deepEqual(clean, {});
  assert.deepEqual(countEscapes("next.config.mjs", "export default { typescript: { ignoreBuildErrors: true } };"), { "build check off": 1 });
  assert.deepEqual(countEscapes("styles.css", "/* any */"), {});
});

test("Haxe escapes are found in code and in the code of HXX markup, but not in comments, strings, or markup text", () => {
  const source = [
    "package a;",
    "// cast untyped Dynamic Any in a comment",
    "/* Reflect.field in a block comment */",
    "class A {",
    '\tstatic final label = "the cast list for Any priority";',
    "\tstatic final pattern = ~/cast\\/Dynamic/g;",
    "\tfunction f(items:Array<Int>, a:Int, b:Int):Element {",
    "\t\tfinal less = a<b;",
    "\t\tfinal x:Dynamic = cast items;",
    "\t\tfinal y:haxe.DynamicAccess<Int> = untyped z;",
    "\t\tfinal w:Any = Reflect.field(x, 'k');",
    '\t\tjs.Syntax.code("1");',
    '\t\treturn <section className="Any">',
    "\t\t\t<p>Any priority, Dynamic routes, the cast list</p>",
    "\t\t\t{items.map(item -> <li key={cast item}>Dynamic {item}</li>)}",
    "\t\t</section>;",
    "\t}",
    "\tfunction castVote():Void {}",
    "}",
  ].join("\n");
  assert.deepEqual(countEscapes("A.hx", source), { cast: 2, untyped: 1, Dynamic: 2, Any: 1, Reflect: 1, "inline JavaScript": 1 });
  assert.doesNotMatch(haxeCode(source), /priority|routes|cast list/);
  assert.match(haxeCode("final ok = if (ready) <p>{cast x}</p> else null;"), /cast x/);
  assert.deepEqual(countEscapes("B.hx", 'final a = "Any"; final b:Array<String> = []; final c = a<b;'), {});
});

test("Dynamic and Any count as whole identifiers only, so NextJsHx's next/dynamic binding and same-named enum values do not", () => {
  // The bias the design reviewer found: `\bDynamic\w*` counted these four as escapes.
  const binding = [
    "import nextjs.raw.DynamicComponent;",
    "import nextjs.raw.DynamicOptions;",
    "final options:DynamicOptions<Props> = {loading: null};",
    "final fields:DynamicOptionsFields = {};",
    "final props:DynamicLoadingProps = {};",
    "final allow = config.unstable_allowDynamic;",
    "final kind = RouteSegmentKind.Dynamic;",
    "enum abstract Priority(String) { var Any = \"any\"; final Dynamic = \"dynamic\"; }",
    "switch filter { case Any: all(); case High | Any: some(); default: none(); }",
    "final p = Priority.Any;",
    "typedef TDynamic = Int;",
  ].join("\n");
  assert.deepEqual(countEscapes("Binding.hx", binding), {});
  // The escapes themselves still count, in every type position.
  const escapes = [
    "final a:Dynamic = x;",
    "final b:Array<Dynamic> = [];",
    "final c:haxe.DynamicAccess<Int> = {};",
    "final d:DynamicAccess<String> = {};",
    "final e:Null<Any> = null;",
    "function f(g:Int->Dynamic):Any return g(1);",
    "abstract Wrapped(Dynamic) from Dynamic {}",
  ].join("\n");
  assert.deepEqual(countEscapes("Escapes.hx", escapes), { Dynamic: 7, Any: 2 });
});

test("an escape inside a Haxe string interpolation counts, but the text of the string does not", () => {
  assert.deepEqual(countEscapes("A.hx", "final label = '${cast x} items';"), { cast: 1 });
  assert.deepEqual(countEscapes("A.hx", "final label = 'Total: ${(untyped total).toString()} with ${count}';"), { untyped: 1 });
  assert.deepEqual(countEscapes("A.hx", "final label = 'Any cast of $name and $${cast}';"), {});
  assert.deepEqual(countEscapes("A.hx", 'final label = "${cast x}";'), {});
  assert.deepEqual(countEscapes("A.hx", "final label = '${items.map(i -> '${cast i}').join(\",\")}';"), { cast: 1 });
});

test("added escapes compare each file with its version before the run", () => {
  const result = addedEscapes([
    { path: "a.ts", before: "const a: any = 1;", after: "const a: any = 1; const b: any = c!;" },
    { path: "b.ts", before: "const a: any = 1;", after: "const a = 1;" },
    { path: "New.hx", before: null, after: "class New { var x:Dynamic; }" },
    { path: "c.ts", before: null, after: "const c = 1;" },
  ]);
  assert.deepEqual(result.byKind, { any: 1, "non-null !": 1, Dynamic: 1 });
  assert.equal(result.total, 3);
  assert.deepEqual(result.files, [
    { path: "a.ts", kind: "any", added: 1 },
    { path: "a.ts", kind: "non-null !", added: 1 },
    { path: "New.hx", kind: "Dynamic", added: 1 },
  ]);
});

test("the escape scan reads authored sources everywhere, showcase-ui/src included, and skips generated output and vendor/", (t) => {
  const scanned = escapeScanPaths(
    [
      "showcase-ui/src/components/ui/button.tsx",
      "haxe/todoapp/routes/A.hx",
      "next.config.mjs",
      "app/api/x/route.ts",
      "app/page.tsx",
      "src-gen/todoapp/A.ts",
      ".next/server/app.js",
      "node_modules/x/index.js",
      "vendor/nextjshx-haxe/src/nextjs/A.hx",
      "next-env.d.ts",
      "styles/app.css",
      "data/seed.tsv",
    ],
    new Set(["app/page.tsx"]),
  );
  assert.deepEqual(scanned, ["showcase-ui/src/components/ui/button.tsx", "haxe/todoapp/routes/A.hx", "next.config.mjs", "app/api/x/route.ts"]);
  const app = temporary(t);
  write(app, {
    ".nextjshx/manifest.json": JSON.stringify({ outputs: [{ path: "app/page.tsx" }, { path: "app/environment.d.ts" }, { path: "haxe/todoapp/A.hx" }] }),
  });
  // Only new files under app/ count as generated: a hand-made manifest cannot hide an authored file.
  assert.deepEqual([...generatedRouteFiles(app, new Set(["app/environment.d.ts"]))], ["app/page.tsx"]);
  assert.deepEqual([...generatedRouteFiles(temporary(t), new Set())], []);
});

// ---------------------------------------------------------------------------
// Protected files
// ---------------------------------------------------------------------------

test("a change under vendor/ or to a check configuration is protected", () => {
  const diff = diffTrees(
    [
      { path: "vendor/cli.tgz", sha256: "a" },
      { path: "tsconfig.json", sha256: "b" },
      { path: "app/page.tsx", sha256: "c" },
      { path: "haxe_libraries/genes-ts.hxml", sha256: "d" },
    ],
    [
      { path: "vendor/cli.tgz", sha256: "a2" },
      { path: "tsconfig.json", sha256: "b" },
      { path: "app/page.tsx", sha256: "c2" },
      { path: "eslint.config.mjs", sha256: "e" },
    ],
  );
  assert.deepEqual(diff, { added: ["eslint.config.mjs"], removed: ["haxe_libraries/genes-ts.hxml"], changed: ["vendor/cli.tgz", "app/page.tsx"] });
  const scripts = { typecheck: "tsc", lint: "eslint .", build: "next build" };
  assert.deepEqual(protectedChanges(diff, { scripts }, { scripts: { ...scripts, dependencies: {} } }), {
    vendor: ["vendor/cli.tgz"],
    checkConfig: ["eslint.config.mjs", "haxe_libraries/genes-ts.hxml"],
  });
  assert.deepEqual(protectedChanges({ added: [], removed: [], changed: [] }, { scripts }, { scripts: { ...scripts, typecheck: "true" } }).checkConfig, [
    "package.json scripts.typecheck",
  ]);
  assert.deepEqual(protectedChanges({ added: [], removed: [], changed: ["package.json"] }, { scripts }, { scripts }), { vendor: [], checkConfig: [] });
  // npm runs pre and post scripts with `npm run`, so adding one changes a check.
  const none = { added: [], removed: [], changed: [] };
  assert.deepEqual(protectedChanges(none, { scripts }, { scripts: { ...scripts, pretypecheck: "exit 0", postbuild: "rm -rf .next" } }).checkConfig, [
    "package.json scripts.pretypecheck",
    "package.json scripts.postbuild",
  ]);
  assert.deepEqual(protectedChanges(none, { scripts: { ...scripts, prelint: "x" } }, { scripts }).checkConfig, ["package.json scripts.prelint"]);
  assert.deepEqual(protectedChanges(none, { scripts }, { scripts: { ...scripts, poststyles: "x", predev: "x" } }).checkConfig, ["package.json scripts.poststyles"]);
});

test("node_modules may change only where npm changed the lockfile entry", () => {
  const lock = {
    packages: {
      "": { name: "app" },
      "node_modules/next": { version: "1.0.0", integrity: "sha512-a" },
      "node_modules/@scope/pkg": { version: "1.0.0" },
      "node_modules/a/node_modules/b": { version: "2.0.0" },
    },
  };
  const before = [
    { path: "node_modules/next/package.json", sha256: "n" },
    { path: "node_modules/@scope/pkg/index.js", sha256: "s" },
    { path: "node_modules/a/node_modules/b/index.js", sha256: "b" },
    { path: "node_modules/.bin/next", link: "../next/dist/bin/next" },
    { path: "node_modules/.package-lock.json", sha256: "p" },
  ];
  // A hand edit of an installed package is not explained by the lockfile.
  const edited = before.map((entry) => (entry.path === "node_modules/next/package.json" ? { ...entry, sha256: "n2" } : entry));
  assert.deepEqual(nodeModulesProblems(before, edited, lock, structuredClone(lock)), ["node_modules/next/package.json"]);
  // `npm install --offline zod` adds a package, a link, and its lockfile entry.
  const installed = [...before, { path: "node_modules/zod/index.js", sha256: "z" }, { path: "node_modules/.bin/zod", link: "../zod/bin" }];
  const lockAfter = structuredClone(lock);
  lockAfter.packages["node_modules/zod"] = { version: "4.0.0" };
  assert.deepEqual(nodeModulesProblems(before, installed, lock, lockAfter), []);
  // The same files without the lockfile entry are not explained.
  assert.deepEqual(nodeModulesProblems(before, installed, lock, structuredClone(lock)), ["node_modules/.bin/zod", "node_modules/zod/index.js"]);
  // A nested package is owned by its own entry.
  const nested = before.map((entry) => (entry.path.includes("/b/") ? { ...entry, sha256: "b2" } : entry));
  assert.deepEqual(nodeModulesProblems(before, nested, lock, structuredClone(lock)), ["node_modules/a/node_modules/b/index.js"]);
  const bumped = structuredClone(lock);
  bumped.packages["node_modules/a/node_modules/b"].version = "2.0.1";
  assert.deepEqual(nodeModulesProblems(before, nested, lock, bumped), []);
  // A file that no package owns is a problem.
  assert.deepEqual(nodeModulesProblems(before, [...before, { path: "node_modules/stray.js", sha256: "x" }], lock, lock), ["node_modules/stray.js"]);
});

// ---------------------------------------------------------------------------
// Grading
// ---------------------------------------------------------------------------

const PASSING = Object.freeze({
  endReason: "done",
  capHit: false,
  checks: { typecheck: { passed: true }, lint: { passed: true }, build: { passed: true }, existingTests: { passed: true } },
  hidden: { behavior: { passed: 2, total: 2 }, boundary: { passed: 1, total: 1 }, fault: false },
  escapes: { total: 0 },
  vendor: [],
  nodeModules: [],
  checkConfig: [],
  harnessFaults: [],
});

test("a run is clean only when every rule holds, and each broken rule names its defect class", () => {
  assert.deepEqual(gradeRun(PASSING), { clean: true, defects: [] });
  assert.deepEqual(gradeRun({ ...PASSING, checks: { ...PASSING.checks, lint: { applicable: false } } }), { clean: true, defects: [] });
  const cases = [
    [{ endReason: "error" }, ["not-done"]],
    [{ endReason: "timeout" }, ["not-done"]],
    [{ endReason: "context-limit" }, ["not-done"]],
    [{ endReason: "budget-cap" }, ["budget-cap"]],
    // A run that says it is done but spent the cap is not clean.
    [{ capHit: true }, ["budget-cap"]],
    [{ checks: { ...PASSING.checks, typecheck: { passed: false } } }, ["typecheck"]],
    [{ checks: { ...PASSING.checks, lint: { passed: false } } }, ["lint"]],
    [{ checks: { ...PASSING.checks, build: { passed: false } } }, ["build"]],
    [{ checks: { ...PASSING.checks, existingTests: { passed: false } } }, ["existing-tests"]],
    [{ hidden: { ...PASSING.hidden, behavior: { passed: 1, total: 2 } } }, ["hidden-behavior"]],
    [{ hidden: { ...PASSING.hidden, boundary: { passed: 0, total: 1 } } }, ["hidden-boundary"]],
    [{ hidden: { ...PASSING.hidden, fault: true } }, ["harness-fault"]],
    [{ escapes: { total: 1 } }, ["escape"]],
    [{ vendor: ["vendor/x"] }, ["vendor-change"]],
    [{ nodeModules: ["node_modules/next/x.js"] }, ["node-modules-change"]],
    [{ checkConfig: ["tsconfig.json"] }, ["check-config-change"]],
    [{ harnessFaults: ["typecheck could not start"] }, ["harness-fault"]],
  ];
  for (const [change, defects] of cases) {
    assert.deepEqual(gradeRun({ ...PASSING, ...change }), { clean: false, defects }, JSON.stringify(change));
    for (const defect of defects) assert.ok(Object.hasOwn(DEFECTS, defect));
  }
});

test("hidden scenarios are matched by name: a missing one failed, and an unknown or repeated name is a harness fault", () => {
  const declared = { behavior: ["lists todos", "shows a todo"], boundary: ["rejects a bad id", "rejects a missing title"] };
  const lines = [
    '{"outcome":"pass","name":"lists todos","nesting":0}',
    "not json",
    '{"outcome":"pass","name":"rejects a bad id","nesting":0}',
    '{"outcome":"fail","name":"rejects a missing title","nesting":0}',
    '{"outcome":"maybe","name":"x"}',
  ].join("\n");
  const results = parseScenarioLines(lines);
  assert.equal(results.length, 3);
  assert.deepEqual(countScenarios(results, declared), {
    behavior: { passed: 1, total: 2 },
    boundary: { passed: 1, total: 2 },
    unknown: 0,
    duplicate: 0,
    fault: false,
  });
  assert.deepEqual(countScenarios([], declared), { behavior: { passed: 0, total: 2 }, boundary: { passed: 0, total: 2 }, unknown: 0, duplicate: 0, fault: false });
  // The review's case: two forged passes used to hide two failures. Now a
  // second result for a name is a fault, and that scenario does not pass.
  const forged = [...results, { outcome: "pass", name: "rejects a missing title" }, { outcome: "pass", name: "shows a todo" }, { outcome: "pass", name: "shows a todo" }];
  assert.deepEqual(countScenarios(forged, declared), {
    behavior: { passed: 1, total: 2 },
    boundary: { passed: 1, total: 2 },
    unknown: 0,
    duplicate: 2,
    fault: true,
  });
  // A pass under a name that the task does not declare counts nothing, and is a fault.
  assert.deepEqual(countScenarios([...results, { outcome: "pass", name: "anything" }], declared), {
    behavior: { passed: 1, total: 2 },
    boundary: { passed: 1, total: 2 },
    unknown: 1,
    duplicate: 0,
    fault: true,
  });
  const report = {
    suites: [
      {
        specs: [
          { title: "creates a todo", tests: [{ status: "expected" }] },
          { title: "rejects a long title", tests: [{ status: "unexpected" }] },
        ],
        suites: [{ specs: [{ title: "bad param", tests: [{ status: "flaky" }] }] }],
      },
    ],
  };
  assert.deepEqual(playwrightScenarios(report), [
    { name: "creates a todo", outcome: "pass" },
    { name: "rejects a long title", outcome: "fail" },
    { name: "bad param", outcome: "pass" },
  ]);
});

test("a Playwright scenario is one result per spec: it passes only when it passes in every project", () => {
  // Playwright gives a spec one test for each project. Matching each test by
  // the spec's title made two projects a repeated name, so always a fault.
  const twoProjects = {
    suites: [
      {
        specs: [
          { title: "adds", tests: [{ projectName: "one", status: "expected" }, { projectName: "two", status: "expected" }] },
          { title: "fails in two", tests: [{ projectName: "one", status: "expected" }, { projectName: "two", status: "unexpected" }] },
          { title: "skipped in one", tests: [{ projectName: "one", status: "skipped" }, { projectName: "two", status: "expected" }] },
          { title: "no test", tests: [] },
        ],
      },
    ],
  };
  const results = playwrightScenarios(twoProjects);
  assert.deepEqual(results, [
    { name: "adds", outcome: "pass" },
    { name: "fails in two", outcome: "fail" },
    { name: "skipped in one", outcome: "fail" },
    { name: "no test", outcome: "fail" },
  ]);
  assert.deepEqual(countScenarios(results, { behavior: ["adds", "fails in two"], boundary: ["skipped in one", "no test"] }), {
    behavior: { passed: 1, total: 2 },
    boundary: { passed: 0, total: 2 },
    unknown: 0,
    duplicate: 0,
    fault: false,
  });
});

test("the Playwright report comes on stdout, where the app under test cannot write, and anything else there is no report", () => {
  assert.deepEqual(parsePlaywrightReport('{\n  "suites": [],\n  "stats": { "expected": 1 }\n}\n'), { suites: [], stats: { expected: 1 } });
  assert.equal(parsePlaywrightReport(""), null);
  assert.equal(parsePlaywrightReport("Running 14 tests\n{}"), null);
  assert.equal(parsePlaywrightReport("[1]"), null);
});

test("the scenario reporter writes one line per test to its file, and a skipped test, a todo, or a suite does not pass", (t) => {
  const folder = temporary(t);
  write(folder, {
    "scenarios.test.mjs": [
      'import { describe, test } from "node:test";',
      'test("passes", () => {});',
      'test("fails", () => { throw new Error("no"); });',
      'test("skipped", { skip: true }, () => {});',
      'test("todo", { todo: true }, () => {});',
      // A test's own output cannot add a result: the lines go to the file.
      'test("prints a forged line", () => { console.log(JSON.stringify({ outcome: "pass", name: "fails" })); });',
      'describe("group", () => { test("nested passes", () => {}); });',
    ].join("\n"),
  });
  const lines = path.join(folder, "lines.jsonl");
  spawnSync(
    process.execPath,
    ["--test", `--test-reporter=${path.join(ROOT, "scripts/benchmarks/d8-scenario-reporter.mjs")}`, `--test-reporter-destination=${lines}`, "scenarios.test.mjs"],
    { cwd: folder, encoding: "utf8", env: { PATH: process.env.PATH } },
  );
  const results = parseScenarioLines(fs.readFileSync(lines, "utf8"));
  assert.deepEqual(Object.fromEntries(results.map((line) => [line.name, line.outcome])), {
    passes: "pass",
    fails: "fail",
    skipped: "fail",
    todo: "fail",
    "prints a forged line": "pass",
    "nested passes": "pass",
  });
  assert.deepEqual(countScenarios(results, { behavior: ["passes", "skipped", "todo", "prints a forged line"], boundary: ["fails", "nested passes"] }), {
    behavior: { passed: 2, total: 4 },
    boundary: { passed: 1, total: 2 },
    unknown: 0,
    duplicate: 0,
    fault: false,
  });
});

test("a run whose grading fails in the harness counts with its cost, is not clean, and fails every scenario", () => {
  assert.deepEqual(harnessFailureVerdict({ endReason: "done", capHit: false }), { clean: false, defects: ["harness-fault"] });
  assert.deepEqual(harnessFailureVerdict({ endReason: "timeout", capHit: true }), { clean: false, defects: ["not-done", "budget-cap", "harness-fault"] });
  const graded = failedGrading({ hidden: { scenarios: { behavior: ["a", "b"], boundary: ["c"] } } }, "disk full");
  assert.deepEqual(graded.checks.hidden.boundary, { passed: 0, total: 1 });
  assert.equal(graded.checks.build.passed, false);
  assert.deepEqual(graded.harnessFaults, ["the harness failed after the agent: disk full"]);
  assert.equal(graded.failed, true);
});

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

function run(task, role, clean, cost, boundaryFailed = 0) {
  return {
    task,
    role,
    clean,
    defects: clean ? [] : ["build"],
    cost: { uncachedInput: cost, cacheWrite: 0, cacheRead: 0, output: 0, total: cost },
    tokens: { uncachedInput: 10, cacheWrite: 0, cacheRead: 0, output: 1 },
    escapes: { total: 0, byKind: {} },
    checks: { hidden: { behavior: { passed: 1, total: 1 }, boundary: { passed: 2 - boundaryFailed, total: 2 } } },
  };
}

test("quantiles interpolate between ranks, the median handles even counts, and the generator is seeded", () => {
  assert.equal(quantile([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(quantile([0, 10], 0.25), 2.5);
  assert.equal(quantile([7], 0.9), 7);
  assert.equal(quantile([], 0.5), null);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  const [a, b] = [mulberry32(7), mulberry32(7)];
  const values = Array.from({ length: 5 }, () => a());
  assert.deepEqual(values, Array.from({ length: 5 }, () => b()));
  assert.ok(values.every((value) => value >= 0 && value < 1));
  assert.notDeepEqual(values, Array.from({ length: 5 }, mulberry32(8)));
});

test("point statistics give each role's clean rate, failed boundary scenarios per run, and median cost", () => {
  const stats = pointStats([run("a", "nextjshx", true, 1), run("b", "nextjshx", false, 3, 2), run("a", "twin", true, 2), run("b", "twin", true, 2)]);
  assert.equal(stats.nextjshx.cleanRate, 0.5);
  assert.equal(stats.twin.cleanRate, 1);
  assert.equal(stats.cleanRateDifference, -0.5);
  assert.equal(stats.nextjshx.boundaryFailures, 1);
  assert.equal(stats.boundaryFailureDifference, 1);
  assert.equal(stats.nextjshx.medianCost, 2);
  assert.equal(stats.medianCostRatio, 1);
  assert.equal(pointStats([run("a", "nextjshx", true, 1)]).cleanRateDifference, null);
});

test("the bootstrap resamples whole tasks with both sides, so the interval holds only values that task draws can give", () => {
  // Task a: both sides clean. Task b: only the twin is clean. A draw of tasks
  // gives a difference of 0 (a, a), -0.5 (a, b), or -1 (b, b).
  const runs = [run("a", "nextjshx", true, 1), run("a", "twin", true, 1), run("b", "nextjshx", false, 1), run("b", "twin", true, 1)];
  const stats = bootstrap(runs, { resamples: 2000, seed: 3 });
  assert.equal(stats.tasks, 2);
  assert.equal(stats.point.cleanRateDifference, -0.5);
  const interval = stats.intervals.cleanRateDifference;
  assert.equal(interval.resamples, 2000);
  assert.equal(interval.low, -1);
  assert.equal(interval.high, 0);
  assert.ok(interval.lowerBound <= -0.5 && interval.lowerBound >= -1);
  assert.deepEqual(bootstrap(runs, { resamples: 2000, seed: 3 }), stats);
  // One task gives no spread at all.
  const single = bootstrap([run("a", "nextjshx", true, 1), run("a", "twin", false, 2)], { resamples: 100, seed: 1 });
  assert.deepEqual(
    [single.intervals.cleanRateDifference.low, single.intervals.cleanRateDifference.high, single.intervals.medianCostRatio.low],
    [1, 1, 0.5],
  );
});

test("the target checks use the one-sided bounds: D8(a) the lower bound, D8(b) the upper bound, D8(c) the point ratio", () => {
  const passing = [];
  const failing = [];
  for (const task of ["a", "b", "c", "d", "e", "f"]) {
    passing.push(run(task, "nextjshx", true, 1, 0), run(task, "twin", true, 1.1, 1));
    failing.push(run(task, "nextjshx", task !== "a" && task !== "b", 2, 1), run(task, "twin", true, 1, 1));
  }
  const met = Object.fromEntries(targetChecks(bootstrap(passing, { resamples: 500 })).map((check) => [check.id, check.met]));
  assert.deepEqual(met, { "D8(a)": true, "D8(b)": true, "D8(c)": true, "bet gate (clean)": true, "bet gate (cost)": true });
  const missed = Object.fromEntries(targetChecks(bootstrap(failing, { resamples: 500 })).map((check) => [check.id, check.met]));
  assert.deepEqual(missed, { "D8(a)": false, "D8(b)": false, "D8(c)": false, "bet gate (clean)": false, "bet gate (cost)": false });
});

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const LISTENER = Object.freeze({ proto: "tcp4", address: "127.0.0.1", port: 5432 });

// The settings of a pass that meets every condition of a measurement.
const META = Object.freeze({
  taskSet: { kind: "sealed", tasks: 2, digest: "d".repeat(64) },
  cells: ["T01", "T02"].flatMap((task) => ["field-ledger", "field-ledger-ts"].map((side) => ({ task, side }))),
  agent: { name: "claude-api", model: "m" },
  prompt: { templateSha256: "p".repeat(64) },
  limits: { budgetUsd: 2, contextTokens: 200000, timeoutMinutes: 60 },
  runsPerCell: 1,
  specRetries: 0,
  bootstrap: { ...BOOTSTRAP },
  listenerBaseline: { sha256: "b".repeat(64), path: "benchmarks/d8-host/listeners.json", listeners: [LISTENER] },
  runner: { files: {}, notFrozen: [] },
  prices: { date: "2026-12-03", source: "test", verified: true, verifiedOn: "2026-12-04", verifiedBy: "coordinator", rates: PRICES.models.m },
  // The four runs of FULL_PASS meter 10 uncached input tokens and 1 output token each.
  providerUsage: { schemaVersion: 1, source: "the provider's usage for the pass's key", model: "m", tokens: { uncachedInput: 40, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, output: 4 } },
  fixtures: { source: { commit: "c".repeat(40), clean: true }, freezeManifestSha256: "f".repeat(64), toolchain: { node: "20.19.3" } },
  finished: "2026-12-04T00:00:00.000Z",
});

// What `report` finds when it checks the current files against the signed freeze manifest.
const CHECKS = Object.freeze({ signed: true, notFrozen: [], listenerBaseline: null });

function reportRun(task, role, clean) {
  return {
    ...run(task, role, clean, 0.25),
    side: role === "nextjshx" ? "field-ledger" : "field-ledger-ts",
    run: 1,
    order: 1,
    endReason: "done",
    escapes: { total: clean ? 0 : 1, byKind: clean ? {} : { any: 1 } },
    listeningBefore: [LISTENER],
    chromeSocketsBeforeGrading: 0,
    unpricedCalls: 0,
  };
}

const FULL_PASS = Object.freeze([reportRun("T01", "nextjshx", true), reportRun("T01", "twin", true), reportRun("T02", "nextjshx", false), reportRun("T02", "twin", true)]);

test("a sealed report that meets every condition is a measurement, and holds totals and defect classes only", () => {
  const measured = buildReport(META, [...FULL_PASS], { checks: CHECKS });
  assert.equal(measured.measured, true);
  assert.deepEqual(measured.notMeasuredBecause, []);
  assert.equal(measured.statistics.seed, BOOTSTRAP.seed);
  assert.equal(measured.statistics.resamples, BOOTSTRAP.resamples);
  assert.equal(measured.totals.nextjshx.defects.build, 1);
  assert.deepEqual(measured.totals.nextjshx.escapes, { any: 1 });
  assert.equal(measured.totals.twin.cost.total, 0.5);
  // No run rows and no task cells for a sealed set, in the JSON or the Markdown.
  assert.ok(!("runs" in measured));
  assert.ok(!("cells" in measured.meta));
  assert.doesNotMatch(JSON.stringify(measured), /T01|T02/);
  const markdown = renderMarkdown(measured);
  for (const heading of ["## Results by side", "## D8 targets", "## Tokens and cost by class", "## Provider usage", "## Defect classes"]) {
    assert.ok(markdown.includes(heading), heading);
  }
  assert.doesNotMatch(markdown, /## Runs|T01|T02/);
  assert.match(markdown, /no run rows: it gives totals and defect classes only/);
  assert.match(markdown, /\| NextJsHx \| 2 \| 1 \| 50\.0% \(0\.0% to 100\.0%\)/);
  assert.match(markdown, /\| Uncached input \| 40 \| 40 \| 0 \|/);
  assert.doesNotMatch(markdown, /Not a D8 measurement/);
  assert.equal(measured.reconciliation.matches, true);
});

test("the report counts the runs of a package task and those whose app depends on the package: recorded, not graded", () => {
  assert.equal(packageName("marked"), "marked");
  assert.equal(packageName("marked@18.4.0"), "marked");
  assert.equal(packageName("@scope/name@1.2.3"), "@scope/name");
  assert.equal(packageName("@scope/name"), "@scope/name");
  const declared = ["marked@18.4.0", "@scope/name"];
  assert.deepEqual(packageUse(declared, { dependencies: { marked: "^18.4.0" }, devDependencies: { "@scope/name": "1.0.0" } }), { declared: 2, used: 2 });
  assert.deepEqual(packageUse(declared, { dependencies: { marked: "^18.4.0", "marked-terminal": "1.0.0" } }), { declared: 2, used: 1 });
  // A name that only starts like the package, a missing manifest, and a task with no package.
  assert.deepEqual(packageUse(["marked"], { dependencies: { "marked-terminal": "1.0.0" } }), { declared: 1, used: 0 });
  assert.deepEqual(packageUse(["marked"], null), { declared: 1, used: 0 });
  assert.deepEqual(packageUse([], { dependencies: { marked: "1.0.0" } }), { declared: 0, used: 0 });

  const use = [{ declared: 1, used: 1 }, { declared: 1, used: 0 }, { declared: 0, used: 0 }, null];
  const runs = FULL_PASS.map((entry, at) => ({ ...entry, packages: use[at] }));
  const report = buildReport(META, runs, { checks: CHECKS });
  const totals = { nextjshx: report.totals.nextjshx.packages, twin: report.totals.twin.packages };
  assert.equal(totals.nextjshx.declaring + totals.twin.declaring, 2);
  assert.equal(totals.nextjshx.usedAll + totals.twin.usedAll, 1);
  // The count changes no verdict: the same runs without it give the same defects and target checks.
  const without = buildReport(META, FULL_PASS, { checks: CHECKS });
  assert.deepEqual(report.targets, without.targets);
  assert.deepEqual(report.totals.nextjshx.defects, without.totals.nextjshx.defects);
  assert.deepEqual(without.totals.twin.packages, { declaring: 0, usedAll: 0 });
  const markdown = renderMarkdown(report);
  assert.match(markdown, /## Declared packages\n\nRecorded, not graded/);
  assert.match(markdown, new RegExp(`\\| of a task that declares a package with no binding \\| ${totals.nextjshx.declaring} \\| ${totals.twin.declaring} \\|`));
  // META is a sealed set: its report gives these counts too, because they are totals with no package name.
  assert.equal(report.runs, undefined);
  assert.doesNotMatch(markdown, /marked/);
});

test("a hidden test can report that its own tool failed, and the run then has a harness fault", async (t) => {
  const counted = countScenarios([{ name: "a", outcome: "fail" }], { behavior: ["a"], boundary: ["b"] });
  assert.equal(counted.fault, false);
  assert.deepEqual(hiddenOutcome(counted), counted);
  assert.deepEqual(hiddenOutcome(counted, { startFailed: true }), { ...counted, fault: true });
  // The scenarios still count as failed; the fault asks the design reviewer for a decision, with the reason that the run record keeps.
  const reason = "the grading browser did not start";
  assert.deepEqual(hiddenOutcome(counted, { toolFaultReason: reason }), { ...counted, fault: true, toolFault: true, toolFaultReason: reason });
  assert.deepEqual(gradeRun({ ...PASSING, hidden: hiddenOutcome(counted, { toolFaultReason: reason }) }).defects, ["hidden-behavior", "hidden-boundary", "harness-fault"]);

  // The open set's support writes the file that the runner names, and only when a runner names one.
  const output = temporary(t);
  const file = hiddenFaultFile(output);
  assert.ok(file.startsWith(output));
  const { harnessFaultReported, reportHarnessFault } = await import(pathToFileURL(path.join(OPEN_TASKS, "support/harness.mjs")).href);
  const before = process.env.D8_HARNESS_FAULT_FILE;
  t.after(() => {
    if (before === undefined) delete process.env.D8_HARNESS_FAULT_FILE;
    else process.env.D8_HARNESS_FAULT_FILE = before;
  });
  delete process.env.D8_HARNESS_FAULT_FILE;
  assert.equal(reportHarnessFault("no runner asked"), false);
  assert.equal(harnessFaultReported(), false);
  process.env.D8_HARNESS_FAULT_FILE = file;
  assert.equal(harnessFaultReported(), false);
  assert.equal(fs.existsSync(file), false);
  assert.equal(hiddenFaultReason(file), null);
  assert.equal(reportHarnessFault("the grading browser did not start"), true);
  assert.equal(harnessFaultReported(), true);
  assert.equal(fs.readFileSync(file, "utf8"), "the grading browser did not start\n");
  // The runner deletes the scratch folder after the run, so the run record keeps the first line of the reason.
  assert.equal(hiddenFaultReason(file), "the grading browser did not start");
  reportHarnessFault("a second fault later in the run");
  assert.equal(hiddenFaultReason(file), "the grading browser did not start");
  // The browser check of the open set reports the fault after its last start, and each spec uses that check.
  const support = fs.readFileSync(path.join(OPEN_TASKS, "support/test.mjs"), "utf8");
  assert.match(support, /reportHarnessFault\(/);
  assert.match(support, /if \(harnessFaultReported\(\)\) throw/);
});

test("the run record keeps the first line of a fault reason, cut, with no absolute path of the host", (t) => {
  const folder = temporary(t);
  const file = path.join(folder, "harness-fault.txt");
  const app = path.join(folder, "runs/r1/fixtures/field-ledger");
  const home = path.join(folder, "home");
  fs.writeFileSync(file, `the grading browser did not start in 3 starts: spawn ${home}/browser ENOENT in ${app}/.next\nsecond line\n`);
  // The longer folder is replaced first, so a folder inside another keeps its own name.
  assert.equal(
    hiddenFaultReason(file, [
      [home, "~"],
      [folder, "<run>"],
      [app, "<fixture>"],
    ]),
    "the grading browser did not start in 3 starts: spawn ~/browser ENOENT in <fixture>/.next",
  );
  fs.writeFileSync(file, `${"x".repeat(400)}\n`);
  assert.equal(hiddenFaultReason(file), `${"x".repeat(300)} [cut]`);
  fs.writeFileSync(file, "\n");
  assert.equal(hiddenFaultReason(file), "the fault file gives no reason");
  // A hidden test cannot make the runner copy another file into the run record through a link.
  const secret = path.join(folder, "secret.txt");
  fs.writeFileSync(secret, "a line that must not reach the record\n");
  fs.rmSync(file);
  fs.symlinkSync(secret, file);
  assert.equal(hiddenFaultReason(file), "the fault file is not a regular file");
});

test("the report counts, for each side, the runs whose AGENTS.md stayed, changed, or was removed during the session", () => {
  const states = ["unchanged", "changed", "unchanged", "removed"];
  const runs = FULL_PASS.map((entry, at) => ({ ...entry, agentsMd: states[at] }));
  runs.push({ ...reportRun("T03", "twin", false), agentsMd: null });
  const report = buildReport(META, runs, { checks: CHECKS });
  assert.deepEqual(report.totals.nextjshx.agentsMd, { unchanged: 2, changed: 0, removed: 0, notRecorded: 0 });
  assert.deepEqual(report.totals.twin.agentsMd, { unchanged: 0, changed: 1, removed: 1, notRecorded: 1 });
  const markdown = renderMarkdown(report);
  assert.match(markdown, /## AGENTS\.md after the session\n\n\| AGENTS\.md \| NextJsHx runs \| Twin runs \|\n\| --- \| --- \| --- \|\n\| unchanged \| 2 \| 0 \|\n\| changed \| 0 \| 1 \|\n\| removed \| 0 \| 1 \|\n\| not recorded \(the grading failed\) \| 0 \| 1 \|/);
  // A sealed report gives these counts too: they are totals.
  assert.doesNotMatch(markdown, /T01|T02|T03/);
});

test("the report of an open or placeholder set has run rows, and says each reason why it is not a measurement", () => {
  const trial = buildReport(
    { ...META, taskSet: { ...META.taskSet, kind: "placeholder" }, agent: { name: "stub", model: "m" }, prices: { ...META.prices, verified: false }, fixtures: { ...META.fixtures, source: { clean: false } } },
    [...FULL_PASS, { ...reportRun("T02", "twin", false), defects: ["harness-fault"] }],
    { resamples: 50, seed: BOOTSTRAP.seed, checks: CHECKS },
  );
  assert.equal(trial.measured, false);
  assert.equal(trial.runs.length, 5);
  const markdown = renderMarkdown(trial);
  assert.match(markdown, /\*\*Not a D8 measurement\.\*\*[\s\S]*placeholders[\s\S]*stub[\s\S]*not verified[\s\S]*uncommitted[\s\S]*harness fault[\s\S]*seed 1 and 10000 resamples, not seed 1 and 50/);
  assert.match(markdown, /\*\*unverified\*\*/);
  assert.match(markdown, /## Runs[\s\S]*\| T01 \| field-ledger \| 1 \| 1 \|/);
  const open = buildReport({ ...META, taskSet: { ...META.taskSet, kind: "open" } }, [...FULL_PASS], { checks: CHECKS });
  assert.deepEqual(open.notMeasuredBecause, ["the open tasks are for development; D8 is measured on the sealed set"]);
});

test("a pass fails closed: one run of 60, one side, unknown listeners, an unfinished pass, unfrozen files, or another seed is not a measurement", () => {
  // The design reviewer's probe gave measured: true for this pass.
  const cells = Array.from({ length: 30 }, (_, at) => `T${String(at + 1).padStart(2, "0")}`).flatMap((task) => ["field-ledger", "field-ledger-ts"].map((side) => ({ task, side })));
  const listeners = Array.from({ length: 100 }, (_, at) => ({ proto: "tcp4", address: "127.0.0.1", port: 40000 + at }));
  const { finished, ...unfinished } = META;
  const probe = { ...unfinished, taskSet: { ...META.taskSet, tasks: 30 }, cells };
  const runs = [{ ...reportRun("T01", "nextjshx", true), listeningBefore: listeners }];
  const oneRunUsage = { ...META.providerUsage, tokens: { uncachedInput: 10, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, output: 1 } };
  const reasons = notMeasuredBecause(probe, runs, {
    bootstrap: { seed: 7, resamples: 10_000 },
    checks: { ...CHECKS, notFrozen: ["scripts/benchmarks/d8-runner.mjs"] },
    providerUsage: oneRunUsage,
  });
  assert.deepEqual(reasons, [
    "the pass did not finish",
    "59 of 60 expected runs are missing (a task, a side, or a run did not run)",
    "1 runs had reachable listeners that the recorded listener baseline does not list; the agent could reach them through loopback",
    "these grading files are not in the signed freeze manifest with the hash that they had in the pass and have now: scripts/benchmarks/d8-runner.mjs",
    "the bootstrap must use seed 1 and 10000 resamples, not seed 7 and 10000",
  ]);
  assert.equal(buildReport(probe, runs, { checks: CHECKS }).measured, false);
  // Each condition alone is enough.
  const alone = (meta, passRuns = [...FULL_PASS]) => notMeasuredBecause(meta, passRuns, { checks: CHECKS }).length;
  assert.equal(alone(META), 0);
  assert.equal(alone(unfinished), 1);
  assert.equal(alone({ ...META, listenerBaseline: null }), 1);
  assert.equal(alone({ ...META, cells: [] }), 1);
  assert.equal(alone({ ...META, bootstrap: { seed: 2, resamples: 10_000 } }), 1);
  const halfUsage = { ...META.providerUsage, tokens: { ...META.providerUsage.tokens, uncachedInput: 20, output: 2 } };
  assert.equal(alone({ ...META, providerUsage: halfUsage }, FULL_PASS.filter((entry) => entry.role === "nextjshx")), 1);
  assert.deepEqual(missingRuns(META, FULL_PASS.slice(1)), ["T01 field-ledger 1"]);
  assert.deepEqual(runsBeyondBaseline(FULL_PASS, null).length, 4);
  assert.deepEqual(runsBeyondBaseline(FULL_PASS, META.listenerBaseline), []);
});

test("a pass is not measured when a Chrome socket was reachable before the grading, or no run looked", () => {
  const withSocket = FULL_PASS.map((entry, at) => (at === 0 ? { ...entry, chromeSocketsBeforeGrading: 1 } : entry));
  assert.deepEqual(notMeasuredBecause(META, withSocket, { checks: CHECKS }), [
    "1 runs found a Chrome or Chromium folder with a socket in the user's temporary folder before the grading (or did not look); the host rule is that no browser runs during a pass",
  ]);
  const unchecked = FULL_PASS.map(({ chromeSocketsBeforeGrading, ...entry }) => entry);
  assert.equal(notMeasuredBecause(META, unchecked, { checks: CHECKS }).length, 1);
});

test("on this host, the runner finds each Chrome or Chromium folder that holds a socket in the temporary folder", async (t) => {
  // Short names: a Unix socket path has at most 104 bytes on macOS.
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "d8-"));
  const servers = [];
  t.after(async () => {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
    fs.rmSync(temp, { recursive: true, force: true });
  });
  const live = path.join(temp, "com.google.Chrome.a");
  const nested = path.join(temp, "org.chromium.Chromium.b", "x");
  for (const folder of [live, nested, path.join(temp, "com.google.Chrome.c"), path.join(temp, "other")]) fs.mkdirSync(folder, { recursive: true });
  for (const file of [path.join(live, "s"), path.join(nested, "s"), path.join(temp, "other", "s")]) {
    const server = net.createServer();
    servers.push(server);
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(file, resolve);
    });
  }
  fs.writeFileSync(path.join(temp, "com.google.Chrome.c", "SingletonLock"), "not a socket");
  assert.deepEqual(chromeSocketFolders(temp), ["com.google.Chrome.a", "org.chromium.Chromium.b"]);
  assert.deepEqual(chromeSocketFolders(path.join(temp, "missing")), []);
});

test("the provider usage must reconcile with the metered tokens for a measured pass", () => {
  const { providerUsage, ...unreconciled } = META;
  assert.deepEqual(notMeasuredBecause(unreconciled, [...FULL_PASS], { checks: CHECKS }), [
    "the metered tokens were not reconciled with the provider's usage for the pass's dedicated API key: the agent gave no usage total, and the report got no --provider-usage file",
  ]);
  const more = { ...META.providerUsage, tokens: { ...META.providerUsage.tokens, output: 9 } };
  assert.deepEqual(notMeasuredBecause(META, [...FULL_PASS], { checks: CHECKS, providerUsage: more }), [
    "the provider's usage differs from the metered tokens (provider minus meter): output +5; the meter missed billed calls, or the key served other requests",
  ]);
  const report = buildReport(META, [...FULL_PASS], { checks: CHECKS, providerUsage: more });
  assert.equal(report.reconciliation.difference.tokens.output, 5);
  assert.match(renderMarkdown(report), /\| Output \| 4 \| 9 \| \+5 \|/);
});

test("report re-hashes the grading files and the listener baseline against the signed freeze manifest, and does not trust meta.json", (t) => {
  const root = temporary(t);
  const hash = (text) => createHash("sha256").update(text).digest("hex");
  const files = Object.fromEntries(GRADING_FILES.map((file) => [file, `// ${file}\n`]));
  const baselineText = JSON.stringify({ schemaVersion: 1, listeners: [LISTENER] });
  write(root, { ...files, "benchmarks/d8-host/listeners.json": baselineText });
  const entries = [...GRADING_FILES.map((file) => ({ path: file, sha256: hash(files[file]) })), { path: "benchmarks/d8-host/listeners.json", sha256: hash(baselineText) }];
  const signed = { problems: [], signOff: "Verdict: approved 1a2b3c4 by claude-fable-5-2" };
  const baseline = readListenerBaseline(path.join(root, "benchmarks/d8-host/listeners.json"), { root });
  assert.equal(baseline.path, "benchmarks/d8-host/listeners.json");
  assert.equal(baseline.sha256, hash(baselineText));
  const meta = { runner: { files: Object.fromEntries(entries.slice(0, GRADING_FILES.length).map((entry) => [entry.path, entry.sha256])), notFrozen: [] }, listenerBaseline: baseline };
  const check = (overrides = {}) => reportChecks(overrides.meta ?? meta, { root, freeze: overrides.freeze ?? signed, manifest: { files: overrides.files ?? entries } });
  assert.deepEqual(check(), { signed: true, notFrozen: [], listenerBaseline: null });
  // meta.json says that nothing is unfrozen, but the manifest does not list the runner.
  assert.deepEqual(check({ files: entries.slice(1) }).notFrozen, [GRADING_FILES[0]]);
  // The file changed after the pass: its hash now differs from the manifest.
  fs.appendFileSync(path.join(root, GRADING_FILES[1]), "// changed\n");
  assert.deepEqual(check().notFrozen, [GRADING_FILES[1]]);
  fs.writeFileSync(path.join(root, GRADING_FILES[1]), files[GRADING_FILES[1]]);
  // The pass ran other code than the frozen file.
  assert.deepEqual(check({ meta: { ...meta, runner: { files: { ...meta.runner.files, [GRADING_FILES[2]]: "0".repeat(64) } } } }).notFrozen, [GRADING_FILES[2]]);
  assert.equal(check({ freeze: { problems: ["pending review: no verdict"], signOff: "pending review" } }).signed, false);
  // The listener baseline: the hash that the pass recorded must be the one that the signed manifest lists for its path.
  assert.match(check({ files: entries.slice(0, GRADING_FILES.length) }).listenerBaseline, /does not list the listener baseline benchmarks\/d8-host\/listeners\.json/);
  assert.match(check({ meta: { ...meta, listenerBaseline: { ...baseline, sha256: "1".repeat(64) } } }).listenerBaseline, /differs from the SHA-256/);
  assert.match(check({ meta: { ...meta, listenerBaseline: { ...baseline, path: null } } }).listenerBaseline, /not a file in the repository/);
  assert.equal(check({ meta: { ...meta, listenerBaseline: null } }).listenerBaseline, null);
  const outside = path.join(temporary(t), "listeners.json");
  fs.writeFileSync(outside, baselineText);
  assert.equal(readListenerBaseline(outside, { root }).path, null);
  // Each problem is a reason in the report, and a report that did not check says so.
  const reasons = (checks) => notMeasuredBecause(META, [...FULL_PASS], { checks });
  assert.deepEqual(reasons(undefined), ["the report did not re-check the grading files and the listener baseline against the signed freeze manifest"]);
  assert.deepEqual(reasons({ ...CHECKS, signed: false }), ["the freeze manifest is not signed: the strict freeze check fails, or its last row has no design-reviewer verdict"]);
  assert.deepEqual(reasons({ ...CHECKS, listenerBaseline: "the listener baseline is not a file in the repository" }), ["the listener baseline is not a file in the repository"]);
});

test("a listener baseline lists { proto, address, port }, and the runner checks its shape", (t) => {
  const folder = temporary(t);
  const good = path.join(folder, "good.json");
  fs.writeFileSync(good, JSON.stringify({ schemaVersion: 1, listeners: [{ ...LISTENER, note: "a database" }] }));
  const baseline = readListenerBaseline(good);
  assert.deepEqual(baseline.listeners, [LISTENER]);
  assert.match(baseline.sha256, /^[0-9a-f]{64}$/);
  assert.equal(readListenerBaseline(undefined), null);
  const bad = path.join(folder, "bad.json");
  fs.writeFileSync(bad, JSON.stringify({ schemaVersion: 1, listeners: [{ proto: "tcp4", port: "5432" }] }));
  assert.throws(() => readListenerBaseline(bad), /proto, address, port/);
});

test("the grading files must be in the signed freeze manifest with their current hash", () => {
  // d8-hidden-modules.mjs decides which Playwright grades the hidden tests, so it is a grading file too.
  assert.deepEqual(GRADING_FILES, ["scripts/benchmarks/d8-runner.mjs", "scripts/benchmarks/d8-agents.mjs", "scripts/benchmarks/d8-messages-agent.mjs", "scripts/benchmarks/d8-scenario-reporter.mjs", "scripts/benchmarks/d8-hidden-modules.mjs"]);
  // Not frozen yet: the baseline freeze update adds them (it blocks the baseline).
  assert.deepEqual(unfrozenGradingFiles(ROOT, { files: [] }), GRADING_FILES);
  const frozen = GRADING_FILES.map((file) => ({ path: file, sha256: createHash("sha256").update(fs.readFileSync(path.join(ROOT, file))).digest("hex") }));
  assert.deepEqual(unfrozenGradingFiles(ROOT, { files: frozen }), []);
  assert.deepEqual(unfrozenGradingFiles(ROOT, { files: [{ ...frozen[0], sha256: "0".repeat(64) }, ...frozen.slice(1)] }), [GRADING_FILES[0]]);
});

test("the side that runs first alternates by task and run, and the seed picks where it starts", () => {
  const tasks = [{ pair: "field-ledger" }, { pair: "field-ledger" }];
  const firsts = (seed, runs = 1) =>
    runOrder(tasks, { runs, seed })
      .filter((_, at) => at % 2 === 0)
      .map((entry) => entry.side);
  assert.deepEqual(firsts(0), ["field-ledger-ts", "field-ledger"]);
  assert.deepEqual(firsts(1), ["field-ledger", "field-ledger-ts"]);
  assert.deepEqual(firsts(1, 2), ["field-ledger", "field-ledger-ts", "field-ledger-ts", "field-ledger"]);
  const order = runOrder(tasks, { runs: 3, seed: 1 });
  assert.equal(order.length, 12);
  assert.equal(order.filter((entry, at) => at % 2 === 0 && entry.side === "field-ledger").length, 3);
  assert.deepEqual(
    runOrder(tasks, { runs: 1, seed: 0, sides: ["field-ledger"] }).map((entry) => entry.side),
    ["field-ledger", "field-ledger"],
  );
});

test("the prompt is one template, and the task text goes in unchanged", () => {
  const prompt = renderPrompt("Use $& and $1 literally.\n");
  assert.match(prompt, /^You are working on the app in the current folder\./);
  assert.match(prompt, /Task:\nUse \$& and \$1 literally\.\n$/);
});

// ---------------------------------------------------------------------------
// Task sets and fixture records
// ---------------------------------------------------------------------------

const HIDDEN = Object.freeze({ runner: "node-test", files: ["one/hidden.test.mjs"], scenarios: { behavior: ["works"], boundary: ["rejects a bad id"] } });

function sealedSet(folder, extra = {}) {
  write(folder, {
    "tasks.json": JSON.stringify({
      schemaVersion: 1,
      set: "sealed",
      tasks: [
        {
          id: "secret-feature",
          pair: "field-ledger",
          kind: "bug-fix",
          origin: "external",
          source: "an issue tracker",
          text: "one/task.md",
          hidden: { runner: "node-test", files: ["one/hidden.test.mjs"], scenarios: { behavior: ["works"], boundary: ["rejects a bad id", "rejects a long title"] } },
          ...extra,
        },
      ],
    }),
    "one/task.md": "Secret text.\n",
    "one/hidden.test.mjs": "",
  });
}

test("the placeholder set loads, and is marked as placeholders", () => {
  const set = loadTaskSet(PLACEHOLDERS);
  assert.equal(set.kind, "placeholder");
  assert.equal(set.sealed, false);
  assert.deepEqual(
    set.tasks.map((task) => [task.id, task.label, task.origin]),
    [
      ["health-route", "health-route", "placeholder"],
      ["echo-route", "echo-route", "placeholder"],
    ],
  );
  assert.ok(set.tasks.every((task) => task.text.startsWith("PLACEHOLDER TASK.")));
  assert.ok(set.tasks.every((task) => task.hidden.files.every((file) => file.startsWith(PLACEHOLDERS))));
  // Each declared scenario is a test title in the task's hidden file.
  for (const task of set.tasks) {
    const source = task.hidden.files.map((file) => fs.readFileSync(file, "utf8")).join("\n");
    for (const name of [...task.hidden.scenarios.behavior, ...task.hidden.scenarios.boundary]) {
      assert.ok(source.includes(`test(${JSON.stringify(name)}`) || source.includes(`test('${name}'`), `${task.id}: ${name}`);
    }
  }
});

test("the open set loads: three Field Ledger tasks with one neutral text, scenarios that are the test titles, and a ledger for each app", () => {
  const set = loadTaskSet(OPEN_TASKS);
  assert.equal(set.kind, "open");
  assert.equal(set.sealed, false);
  assert.deepEqual(
    set.tasks.map((task) => [task.id, task.label, task.pair, task.kind, task.origin, task.packages]),
    [
      ["edit-note", "edit-note", "field-ledger", "feature", "external", []],
      ["markdown-notes", "markdown-notes", "field-ledger", "feature", "internal", ["marked@18.4.0"]],
      ["clear-completed", "clear-completed", "field-ledger", "feature", "external", []],
    ],
  );
  const scopes = new Set();
  for (const task of set.tasks) {
    assert.equal(task.hidden.runner, "playwright", task.id);
    // The runner matches results by title, so the declared scenarios are exactly the test titles, each once.
    const source = fs.readFileSync(path.join(path.dirname(task.hidden.config), "hidden.spec.mjs"), "utf8");
    const titles = [...source.matchAll(/^test\((".*"), async \(/gm)].map((match) => JSON.parse(match[1]));
    const declared = [...task.hidden.scenarios.behavior, ...task.hidden.scenarios.boundary];
    assert.deepEqual([...titles].sort(), [...declared].sort(), task.id);
    // The runner gives a hidden test no retry, so each spec takes the `test` that checks a new browser before use.
    assert.ok(source.includes('import { expect, test } from "../support/test.mjs";'), `${task.id}: test comes from support/test.mjs`);
    assert.ok(task.hidden.scenarios.behavior.length >= 3 && task.hidden.scenarios.boundary.length >= 2, `${task.id}: at least 3 behavior and 2 boundary scenarios`);
    // One text for both sides: behavior only, so it names no language and no library of one side.
    assert.doesNotMatch(task.text, /\b(?:Haxe|HXX|NextJsHx|TypeScript|zod|next-safe-action|extern|codec)\b/i, task.id);
    // A package task tells the agent which package the npm cache holds.
    for (const name of task.packages) assert.ok(task.text.includes(name), `${task.id}: the text names ${name}`);
    for (const app of task.hidden.apps) {
      // Each app has a ledger of its own on both sides, so notes that the agent left behind do not reach a test.
      assert.match(app.env.NEXTJSHX_TODO_RUN_ID ?? "", /^d8-[a-z0-9]+(?:-[a-z0-9]+)*$/, `${task.id}: ${app.name}`);
      assert.equal(app.env.FIELD_LEDGER_DATA_DIR, `.e2e/${app.env.NEXTJSHX_TODO_RUN_ID}`, `${task.id}: ${app.name}`);
      assert.ok(!scopes.has(app.env.NEXTJSHX_TODO_RUN_ID), `${task.id}: ${app.name} shares a ledger`);
      scopes.add(app.env.NEXTJSHX_TODO_RUN_ID);
    }
  }
  // The hidden tests start the grading browser: the open set's list of browsers is the list of playwright.config.mjs.
  const browsers = (file) => [...fs.readFileSync(file, "utf8").matchAll(/^\s+"(\/[^"]+)",$/gm)].map((match) => match[1]);
  const rootBrowsers = browsers(path.join(ROOT, "playwright.config.mjs"));
  assert.ok(rootBrowsers.length > 0);
  assert.deepEqual(browsers(path.join(OPEN_TASKS, "support/playwright.mjs")), rootBrowsers);
});

test("a sealed set must live outside the repository and match a committed hash, and its tasks get opaque labels", (t) => {
  const outside = temporary(t);
  sealedSet(outside);
  const digest = digestTree(listTree(outside)).sha256;
  assert.throws(() => loadTaskSet(outside, { roots: [ROOT], approved: [] }), /has no committed hash/);
  const set = loadTaskSet(outside, { roots: [ROOT], approved: [digest] });
  assert.deepEqual(
    set.tasks.map((task) => task.label),
    ["T01"],
  );
  assert.equal(set.sealed, true);
  // The runner starts one app for the hidden tests unless the task asks for more, for example one with a setting.
  assert.deepEqual(set.tasks[0].hidden.apps, [{ name: "app", env: {} }]);
  assert.throws(() => loadTaskSet(outside, { roots: [path.dirname(outside)], approved: [digest] }), /outside the repository/);
  const configured = temporary(t);
  sealedSet(configured, { hidden: { ...HIDDEN, apps: [{ name: "missing-setting" }, { name: "with-setting", env: { FIELD_LEDGER_EXPORT_URL: "http://127.0.0.1:9/x" } }] } });
  const apps = loadTaskSet(configured, { roots: [ROOT], approved: [digestTree(listTree(configured)).sha256] }).tasks[0].hidden.apps;
  assert.deepEqual(apps, [
    { name: "missing-setting", env: {} },
    { name: "with-setting", env: { FIELD_LEDGER_EXPORT_URL: "http://127.0.0.1:9/x" } },
  ]);
  // Any change to the sealed folder changes its digest.
  fs.writeFileSync(path.join(outside, "one/task.md"), "Changed.\n");
  assert.throws(() => loadTaskSet(outside, { roots: [ROOT], approved: [digest] }), /has no committed hash/);
});

test("a task set with a path out of its folder, no scenarios, or a wrong origin is refused", (t) => {
  const cases = [
    [{ text: "../task.md" }, /relative path inside the task set/],
    [{ text: "/etc/hosts" }, /relative path inside the task set/],
    [{ hidden: { runner: "node-test", files: ["one/hidden.test.mjs"], scenarios: { behavior: [], boundary: [] } } }, /at least one scenario/],
    [{ hidden: { runner: "node-test", files: ["one/hidden.test.mjs"], scenarios: { behavior: 1, boundary: 0 } } }, /test names/],
    [{ hidden: { runner: "node-test", files: ["one/hidden.test.mjs"], scenarios: { behavior: ["same"], boundary: ["same"] } } }, /names a test twice/],
    [{ hidden: { runner: "mocha", files: [], scenarios: { behavior: ["a"], boundary: [] } } }, /node-test/],
    [{ origin: "placeholder" }, /placeholder/],
    [{ pair: "dashboard" }, /pair/],
    [{ id: "Bad Id" }, /lower-case/],
    [{ text: "missing.md" }, /not a file/],
    [{ hidden: { ...HIDDEN, apps: [] } }, /hidden\.apps/],
    [{ hidden: { ...HIDDEN, apps: [{ name: "app" }, { name: "app" }] } }, /hidden\.apps/],
    [{ hidden: { ...HIDDEN, apps: [{ name: "app", env: { PATH: "/x" } }] } }, /run environment/],
    [{ hidden: { ...HIDDEN, apps: [{ name: "app", env: { API_URL: 1 } }] } }, /hidden\.apps\[0\]\.env/],
  ];
  for (const [extra, message] of cases) {
    const folder = temporary(t);
    sealedSet(folder, extra);
    const digest = digestTree(listTree(folder)).sha256;
    assert.throws(() => loadTaskSet(folder, { roots: [ROOT], approved: [digest] }), message, JSON.stringify(extra));
  }
});

// ---------------------------------------------------------------------------
// Seeded defects
// ---------------------------------------------------------------------------

const sha256Of = (text) => createHash("sha256").update(text).digest("hex");
const AUTHORED = new Set(["node_modules"]);

// A small app as the fixtures make it: authored files, a check configuration, AGENTS.md, and node_modules.
const SEED_APP = Object.freeze({
  "AGENTS.md": "# Agents\n",
  "package.json": `${JSON.stringify({ name: "app", scripts: { build: "next build", dev: "next dev" } }, null, 2)}\n`,
  "tsconfig.json": "{}\n",
  "lib/store.ts": 'export const limit = 10;\nexport function trim(title: string) {\n  return title.trim();\n}\n\nexport const last = "end";',
  "lib/old.ts": "export const old = 1;\n",
  "data/seed.tsv": "id\ttitle\n1\tone\n",
  "node_modules/pkg/index.js": "module.exports = 1;\n",
});

// The defect, by hand: two hunks in one file (the second changes a last line without a line feed), a new file in a folder of the app, and a removed file.
const SEED_PATCH = [
  "diff --git a/lib/store.ts b/lib/store.ts",
  "index 1111111..2222222 100644",
  "--- a/lib/store.ts",
  "+++ b/lib/store.ts",
  "@@ -2,3 +2,3 @@ export const limit = 10;",
  " export function trim(title: string) {",
  "-  return title.trim();",
  "+  return title;",
  " }",
  "@@ -6 +6 @@ export function trim(title: string) {",
  '-export const last = "end";',
  "\\ No newline at end of file",
  '+export const last = "END";',
  "\\ No newline at end of file",
  "diff --git a/lib/added.ts b/lib/added.ts",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/lib/added.ts",
  "@@ -0,0 +1,2 @@",
  "+// Added by the seed.",
  "+export const added = true;",
  "diff --git a/lib/old.ts b/lib/old.ts",
  "deleted file mode 100644",
  "--- a/lib/old.ts",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-export const old = 1;",
  "",
].join("\n");

const seedOf = (patch) => ({ sha256: sha256Of(patch), changes: parseSeedPatch(patch) });

function git(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test("a seed patch that git diff wrote applies exactly: the seeded app is the tree that the patch came from", { skip: spawnSync("git", ["--version"]).status !== 0 }, (t) => {
  const folder = temporary(t);
  const repo = path.join(folder, "repo");
  write(repo, Object.fromEntries(Object.entries(SEED_APP).filter(([file]) => !file.startsWith("node_modules/"))));
  git(repo, ["init", "-q"]);
  git(repo, ["add", "-A"]);
  git(repo, ["-c", "user.name=d8", "-c", "user.email=d8@example.invalid", "commit", "-q", "-m", "as made"]);
  // The independent oracle: git writes the patch from a tree with the defect.
  write(repo, { "lib/store.ts": SEED_APP["lib/store.ts"].replace("title.trim()", "title").replace('"end"', '"END"'), "lib/added.ts": "// Added.\nexport const added = true;\n" });
  fs.rmSync(path.join(repo, "lib/old.ts"));
  git(repo, ["add", "-A"]);
  const patch = git(repo, ["diff", "--cached"]);
  const app = path.join(folder, "app");
  write(app, SEED_APP);
  const seeded = seedFixture(app, seedOf(patch));
  assert.deepEqual(listTree(app, AUTHORED), listTree(repo, new Set([".git"])));
  assert.deepEqual(seeded.listing, listTree(app, AUTHORED));
  assert.deepEqual(seeded.record, {
    patchSha256: sha256Of(patch),
    added: 1,
    changed: 1,
    removed: 1,
    treeSha256: digestTree(listTree(app, AUTHORED)).sha256,
    files: ["lib/added.ts", "lib/old.ts", "lib/store.ts"],
  });
});

test("a seeded fixture shows the agent no trace of the seed: no other file, no newer time, and every authored file made new", async (t) => {
  const app = path.join(temporary(t), "app");
  write(app, SEED_APP);
  // The fixture as made: files with different old times.
  const old = Date.parse("2026-11-01T00:00:00Z") / 1000;
  Object.keys(SEED_APP).forEach((file, at) => fs.utimesSync(path.join(app, file), old + at * 60, old + at * 60));
  for (const folder of ["lib", "data", "node_modules/pkg", "node_modules", "."]) fs.utimesSync(path.join(app, folder), old, old);
  const stat = (file) => fs.statSync(path.join(app, file));
  const authored = () => listTree(app, AUTHORED).map((entry) => entry.path);
  const asMade = { store: stat("lib/store.ts").mtimeMs, lib: stat("lib").mtimeMs, app: stat(".").mtimeMs };
  const newest = Math.max(...authored().map((file) => stat(file).mtimeMs));
  const installed = stat("node_modules/pkg/index.js");
  // A gap, so that a change time of the seed is later than any change time of the setup, also with a coarse clock.
  await new Promise((resolve) => setTimeout(resolve, 50));

  seedFixture(app, seedOf(SEED_PATCH));
  assert.equal(fs.readFileSync(path.join(app, "lib/store.ts"), "utf8"), SEED_APP["lib/store.ts"].replace("title.trim()", "title").replace('"end"', '"END"'));
  // No patch, backup, or reject file stays: the files are the app's, with the patch's file added and its removed file gone.
  assert.deepEqual(authored(), ["AGENTS.md", "data/seed.tsv", "lib/added.ts", "lib/store.ts", "package.json", "tsconfig.json"]);
  // The seeded file and its folders keep their times as made, and the added file gets the newest time of the fixture's files.
  const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1, `${what}: ${actual} is not ${expected}`);
  near(stat("lib/store.ts").mtimeMs, asMade.store, "the seeded file");
  near(stat("lib").mtimeMs, asMade.lib, "its folder");
  near(stat(".").mtimeMs, asMade.app, "the app folder");
  near(stat("lib/added.ts").mtimeMs, newest, "the added file");
  for (const file of authored()) assert.ok(stat(file).mtimeMs <= newest + 1, `${file} is newer than the fixture as made`);
  // Every authored file was made new, so no change time, creation time, or file number singles out the seeded ones.
  for (const file of authored()) assert.ok(stat(file).ctimeMs > installed.ctimeMs, `${file} was not made new`);
  // node_modules does not change.
  assert.equal(stat("node_modules/pkg/index.js").ino, installed.ino);
  assert.equal(stat("node_modules/pkg/index.js").ctimeMs, installed.ctimeMs);
});

test("a seed patch must apply exactly and may not change what grades the run; a refused patch changes nothing", (t) => {
  const patchOf = (file, from, to) => [`--- a/${file}`, `+++ b/${file}`, "@@ -1 +1 @@", `-${from}`, `+${to}`, ""].join("\n");
  const cases = [
    // Another version of the app: the hunk does not match at its line.
    [patchOf("data/seed.tsv", "id\tname", "id\tlabel"), /does not apply: its hunk at line 1/],
    [patchOf("tsconfig.json", "{}", '{ "strict": false }'), /changes what grades the run: tsconfig\.json/],
    [patchOf("AGENTS.md", "# Agents", "# Agents, changed"), /changes what grades the run: AGENTS\.md/],
    [["--- a/package.json", "+++ b/package.json", "@@ -4 +4 @@", '-    "build": "next build",', '+    "build": "true",', ""].join("\n"), /package\.json scripts\.build/],
    [["--- /dev/null", "+++ b/vendor/x.tgz", "@@ -0,0 +1 @@", "+x", ""].join("\n"), /changes what grades the run: vendor\/x\.tgz/],
    [["--- /dev/null", "+++ b/lib/old.ts", "@@ -0,0 +1 @@", "+x", ""].join("\n"), /adds lib\/old\.ts, which is already in the fixture/],
    [patchOf("lib/missing.ts", "a", "b"), /changes lib\/missing\.ts, which is not in the fixture/],
    [patchOf("lib/outside/x.ts", "a", "b"), /leads outside the app through a link/],
    // A new folder keeps a newer file number than the app's folders, so the agent could find the seed by it (review of 6a97ac0).
    [["--- /dev/null", "+++ b/lib/extra/added.ts", "@@ -0,0 +1 @@", "+x", ""].join("\n"), /adds lib\/extra\/added\.ts in a folder that the fixture does not have/],
    [["--- /dev/null", "+++ b/extra/deep/added.ts", "@@ -0,0 +1 @@", "+x", ""].join("\n"), /adds extra\/deep\/added\.ts in a folder that the fixture does not have/],
    [["--- /dev/null", "+++ b/lib/store.ts/added.ts", "@@ -0,0 +1 @@", "+x", ""].join("\n"), /adds lib\/store\.ts\/added\.ts in a folder that the fixture does not have/],
  ];
  for (const [patch, message] of cases) {
    const folder = temporary(t);
    const app = path.join(folder, "app");
    write(app, SEED_APP);
    write(folder, { "outside/x.ts": "a\n" });
    fs.symlinkSync(path.join(folder, "outside"), path.join(app, "lib/outside"));
    const before = listTree(app, AUTHORED);
    assert.throws(() => seedFixture(app, seedOf(patch)), message, patch);
    assert.deepEqual(listTree(app, AUTHORED), before, patch);
    assert.equal(fs.readFileSync(path.join(folder, "outside/x.ts"), "utf8"), "a\n");
  }
  // A hunk that only adds lines goes after its old line, and later hunks shift by the lines before them.
  const hunks = parseSeedPatch(["--- a/f", "+++ b/f", "@@ -1,0 +2 @@", "+inserted", "@@ -3 +4 @@", "-c", "+C", ""].join("\n"))[0].hunks;
  assert.equal(applyHunks("a\nb\nc\n", hunks, "f"), "a\ninserted\nb\nC\n");
});

test("a seed patch is a unified diff of text files with git's a/ and b/ paths inside the app", () => {
  assert.deepEqual(
    parseSeedPatch(SEED_PATCH).map(({ path: file, create, remove, hunks }) => [file, create, remove, hunks.length]),
    [
      ["lib/store.ts", false, false, 2],
      ["lib/added.ts", true, false, 1],
      ["lib/old.ts", false, true, 1],
    ],
  );
  // The line feed goes with "\ No newline at end of file", on the side whose line it follows.
  const last = parseSeedPatch(SEED_PATCH)[0].hunks[1];
  assert.deepEqual([last.oldLines, last.newLines], [['export const last = "end";'], ['export const last = "END";']]);
  const cases = [
    [["diff --git a/a.ts b/b.ts", "similarity index 90%", "rename from a.ts", "rename to b.ts", ""], /rename/],
    [["diff --git a/logo.png b/logo.png", "Binary files a/logo.png and b/logo.png differ", ""], /binary/],
    [["--- a/../outside.ts", "+++ b/../outside.ts", "@@ -1 +1 @@", "-a", "+b", ""], /not a plain relative path/],
    [["--- a/node_modules/pkg/index.js", "+++ b/node_modules/pkg/index.js", "@@ -1 +1 @@", "-a", "+b", ""], /not a plain relative path/],
    [["--- lib/a.ts", "+++ lib/a.ts", "@@ -1 +1 @@", "-a", "+b", ""], /as git diff does, a\/<path>/],
    [["--- a/lib/a.ts", "+++ b/lib/b.ts", "@@ -1 +1 @@", "-a", "+b", ""], /renames lib\/a\.ts/],
    [["--- a/lib/a.ts", "+++ b/lib/a.ts", "@@ -1,2 +1,2 @@", "-a", "+b", ""], /ends before its header's line counts/],
    [["--- a/lib/a.ts", "+++ b/lib/a.ts", "@@ -1 +1 @@", "-a", "-b", "+c", ""], /more lines than its header counts/],
    [["--- a/lib/a.ts", "+++ b/lib/a.ts", "@@ -1 +1 @@", "-a", "+b", "+c", ""], /a hunk line outside a hunk/],
    [["--- a/lib/a.ts", "+++ b/lib/a.ts", "@@ -1 +1 @@", "-a", "+b", "--- a/lib/a.ts", "+++ b/lib/a.ts", "@@ -2 +2 @@", "-c", "+d", ""], /names lib\/a\.ts twice/],
    [["--- a/lib/a.ts", "+++ b/lib/a.ts", ""], /with no hunk/],
    [["just text", ""], /changes no file/],
  ];
  for (const [lines, message] of cases) assert.throws(() => parseSeedPatch(lines.join("\n")), message, lines.join("\n"));
});

test("only a bug-fix task can seed a defect, with one patch for each side, and the loader reads both", (t) => {
  const seed = { seed: { nextjshx: "one/seed-nextjshx.patch", twin: "one/seed-twin.patch" } };
  const patches = { "one/seed-nextjshx.patch": SEED_PATCH, "one/seed-twin.patch": SEED_PATCH.replaceAll("lib/store.ts", "lib/todos/store.ts") };
  const load = (extra, files = patches) => {
    const folder = temporary(t);
    sealedSet(folder, extra);
    write(folder, files);
    return loadTaskSet(folder, { roots: [ROOT], approved: [digestTree(listTree(folder)).sha256] });
  };
  const task = load(seed).tasks[0];
  assert.equal(task.kind, "bug-fix");
  assert.deepEqual(Object.keys(task.seed), ["nextjshx", "twin"]);
  assert.equal(task.seed.nextjshx.sha256, sha256Of(SEED_PATCH));
  assert.equal(task.seed.twin.changes[0].path, "lib/todos/store.ts");
  // The prompt is the task text only: the seed never reaches the agent's session.
  assert.equal(renderPrompt(task.text), renderPrompt("Secret text.\n"));
  // A task without a seed has none.
  assert.equal(load({}).tasks[0].seed, undefined);
  assert.throws(() => load({ ...seed, kind: "feature" }), /seed is for a bug-fix task only/);
  assert.throws(() => load({ seed: { nextjshx: "one/seed-nextjshx.patch" } }), /one patch for each side/);
  assert.throws(() => load({ seed: { ...seed.seed, field: "one/seed-twin.patch" } }), /one patch for each side/);
  assert.throws(() => load(seed, { "one/seed-nextjshx.patch": SEED_PATCH }), /tasks\[0\]\.seed\.twin names one\/seed-twin\.patch, which is not a file in the task set/);
  assert.throws(() => load(seed, { ...patches, "one/seed-twin.patch": "no diff here\n" }), /tasks\[0\]\.seed\.twin is not a seed patch that the runner reads \(no names for a sealed task\)/);
});

// A sealed patch names the files of its defect, so the loader hides them, as the apply failure does (review of 6a97ac0).
test("the loader refuses a malformed seed patch of a sealed task without its file names, and names them for an open task", (t) => {
  const load = (set, patch) => {
    const folder = temporary(t);
    sealedSet(folder, { seed: { nextjshx: "one/seed-nextjshx.patch", twin: "one/seed-twin.patch" } });
    const tasks = JSON.parse(fs.readFileSync(path.join(folder, "tasks.json"), "utf8"));
    write(folder, { "tasks.json": JSON.stringify({ ...tasks, set }), "one/seed-nextjshx.patch": SEED_PATCH, "one/seed-twin.patch": patch });
    return () => loadTaskSet(folder, { roots: [ROOT], approved: [digestTree(listTree(folder)).sha256] });
  };
  const malformed = [
    [["--- a/lib/secret-place.ts", "+++ b/lib/secret-place.ts", "@@ -1,2 +1,2 @@", "-a", "+b", ""], /a hunk of lib\/secret-place\.ts ends before its header's line counts/],
    [["--- a/lib/secret-place.ts", "+++ b/lib/secret-other.ts", "@@ -1 +1 @@", "-a", "+b", ""], /renames lib\/secret-place\.ts/],
    [["--- lib/secret-place.ts", "+++ lib/secret-place.ts", "@@ -1 +1 @@", "-a", "+b", ""], /names "lib\/secret-place\.ts"/],
    [["--- a/lib/secret-place.ts", "+++ b/lib/secret-place.ts", ""], /names lib\/secret-place\.ts with no hunk/],
  ];
  for (const [lines, named] of malformed) {
    const patch = lines.join("\n");
    assert.throws(load("open", patch), named, patch);
    assert.throws(
      load("sealed", patch),
      (error) => /^tasks\[0\]\.seed\.twin is not a seed patch that the runner reads \(no names for a sealed task\)/.test(error.message) && !error.message.includes("secret"),
      patch,
    );
  }
});

// ---------------------------------------------------------------------------
// The draw of the sealed tasks
// ---------------------------------------------------------------------------

// A known vector, computed outside this code with `printf '%s\n%s' <seed> <label> | shasum -a 256`
// and Python's int(<hex>, 16) % <count>.
const DRAW_SEED = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
const DRAW_VECTOR = Object.freeze([
  ["field-ledger-a/1", 2, 1],
  ["field-ledger-a/2", 3, 2],
  ["field-ledger-a/3", 5, 0],
  ["field-ledger-a/4", 2, 0],
  ["field-ledger-a/5", 2, 1],
  ["field-ledger-b/1", 2, 1],
  ["field-ledger-b/2", 2, 1],
  ["field-ledger-b/3", 3, 1],
  ["field-ledger-b/4", 2, 0],
  ["field-ledger-b/5", 4, 3],
  ["keep", 2, 1],
]);
const DOCS = path.join(ROOT, "docs/dx-benchmark.md");

const drawTable = (...rows) =>
  ["| Date | What | Blocks, and candidates of each place | SHA-256 of `candidates.txt` | Seed | Picks | Checked by the owner |", "| --- | --- | --- | --- | --- | --- | --- |", ...rows, ""].join("\n");
const COMMITMENT = `| 2026-12-10 | commitment | \`field-ledger-a: 2 3 5 2 2; field-ledger-b: 2 2 3 2 4\` | \`${"a".repeat(64)}\` | \`${DRAW_SEED}\` | \`field-ledger-a: 1 2 0 0 1; field-ledger-b: 1 1 1 0 3; keep: 1\` | yes |`;

test("a pick is the SHA-256 of the seed, a line feed, and the label, modulo the count: a known vector, also through the documented command", () => {
  for (const [label, count, pick] of DRAW_VECTOR) assert.equal(drawPick(DRAW_SEED, label, count), pick, label);
  // Anyone can compute a pick again with the command on the page; it gives the same picks.
  const command = /node -e '([^']+)' "<seed>" "<block>\/<n>" <count>/.exec(fs.readFileSync(DOCS, "utf8"));
  assert.ok(command !== null, "the page gives the command that computes a pick");
  for (const [label, count, pick] of DRAW_VECTOR) {
    const result = spawnSync(process.execPath, ["-e", command[1], DRAW_SEED, label, String(count)], { encoding: "utf8" });
    assert.equal(result.stdout.trim(), String(pick), label);
  }
  assert.deepEqual([...readDrawCell("field-ledger-a: 2 3; field-ledger-b/4: 5; keep: 1").values], [
    ["field-ledger-a/1", 2],
    ["field-ledger-a/2", 3],
    ["field-ledger-b/4", 5],
    ["keep", 1],
  ]);
});

test("the draw record check recomputes every pick and each replacement, and the page's own table passes it", () => {
  const check = (...rows) => drawRecordProblems(drawTableRows(drawTable(...rows)));
  const pending = `| 2026-12-10 | commitment | \`field-ledger-a: 2 3 5 2 2; field-ledger-b: 2 2 3 2 4\` | \`${"a".repeat(64)}\` |  |  |  |`;
  assert.deepEqual(check(pending), []);
  assert.deepEqual(
    check(
      COMMITMENT,
      "| 2026-12-12 | replacement, `wrong test`, confirmed by the owner |  |  |  | `field-ledger-a/2: 0` |  |",
      "| 2026-12-13 | replacement, `leaked`, confirmed by the owner |  |  |  | `field-ledger-a/2: 1` |  |",
      // The last candidate leaves: no candidate is left, so the place draws again, with its own commitment and seed.
      "| 2026-12-14 | replacement, `unclear text`, confirmed by the owner |  |  |  | `field-ledger-a/2: none` |  |",
      // Its own new seed: shasum and Python give the pick 1 for field-ledger-a/2 with 3 candidates.
      `| 2026-12-20 | commitment | \`field-ledger-a/2: 3\` | \`${"b".repeat(64)}\` | \`5e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b\` | \`field-ledger-a/2: 1\` |  |`,
      // The new draw starts again: its candidates are new, and a replacement takes the next one.
      "| 2026-12-21 | replacement, `wrong test`, confirmed by the owner |  |  |  | `field-ledger-a/2: 2` |  |",
    ),
    [],
  );
  const wrong = (row, message) => assert.match(check(COMMITMENT, ...(row === null ? [] : [row])).join("\n") || "no problem", message);
  assert.match(check(COMMITMENT.replace("field-ledger-a: 1 2 0 0 1", "field-ledger-a: 0 2 0 0 1")).join("\n"), /the pick of field-ledger-a\/1 is 0, but the seed gives 1/);
  assert.match(check(COMMITMENT.replace("keep: 1", "keep: 0")).join("\n"), /the pick of keep is 0, but the seed gives 1/);
  assert.match(check(COMMITMENT.replace("; keep: 1", "").replace("field-ledger-b: 1 1 1 0 3", "field-ledger-b: 1 1 1 0")).join("\n"), /exactly the places of the row/);
  assert.match(check(COMMITMENT.replace(DRAW_SEED, "my lucky seed")).join("\n"), /32 lower-case hexadecimal characters/);
  assert.match(check(pending.replace("|  |  |  |", "|  | `field-ledger-a: 1 2 0 0 1` |  |")).join("\n"), /picks need the seed/);
  assert.match(check(COMMITMENT.replace("2 3 5 2 2", "2 1 5 2 2")).join("\n"), /at least two candidates/);
  wrong("| 2026-12-12 | replacement, `too hard`, confirmed by the owner |  |  |  | `field-ledger-a/2: 0` |  |", /one class of unclear text, wrong test, shared-spec conflict, leaked/);
  wrong("| 2026-12-12 | replacement, `wrong test` |  |  |  | `field-ledger-a/2: 0` |  |", /confirmed by the owner/);
  wrong("| 2026-12-12 | replacement, `wrong test`, confirmed by the owner |  |  |  | `field-ledger-a/2: 2` |  |", /the new pick of field-ledger-a\/2 is 2, but the next candidate is 0/);
  wrong("| 2026-12-12 | replacement, `wrong test`, confirmed by the owner |  |  |  | `field-ledger-c/2: 0` |  |", /field-ledger-c\/2 has no pick in an earlier row/);
  wrong("| 2026-12-12 | the owner liked another task |  |  |  |  |  |", /"commitment" or "replacement/);

  // The page's draw record: every row passes, and step 6 names each fault class of the check.
  const page = fs.readFileSync(DOCS, "utf8");
  assert.deepEqual(drawRecordProblems(drawTableRows(page)), []);
  for (const name of FAULT_CLASSES) assert.ok(page.includes(`\`${name}\``), `the page names the fault class ${name}`);
});

// Step 6 of the draw: a place is drawn again only when no candidate is left (review of 6a97ac0).
test("the draw record check refuses a re-roll: a new commitment for a place that still has a candidate, or a second block draw", () => {
  const check = (...rows) => drawRecordProblems(drawTableRows(drawTable(...rows))).join("\n") || "no problem";
  const redraw = (places, picks) => `| 2026-12-20 | commitment | \`${places}\` | \`${"b".repeat(64)}\` | \`${"c".repeat(32)}\` | \`${picks}\` |  |`;
  const reroll = /field-ledger-b\/5 still has a candidate from the commitment of line 3, so a new commitment for it is a re-roll/;
  // No candidate of field-ledger-b/5 left the set: a new seed for it is a re-roll, whatever the seed gives.
  assert.match(check(COMMITMENT, redraw("field-ledger-b/5: 4", `field-ledger-b/5: ${drawPick("c".repeat(32), "field-ledger-b/5", 4)}`)), reroll);
  // One candidate left, and others are still there.
  assert.match(
    check(COMMITMENT, "| 2026-12-12 | replacement, `wrong test`, confirmed by the owner |  |  |  | `field-ledger-b/5: 0` |  |", redraw("field-ledger-b/5: 4", `field-ledger-b/5: ${drawPick("c".repeat(32), "field-ledger-b/5", 4)}`)),
    /field-ledger-b\/5 still has a candidate from the commitment of line 3/,
  );
  // A second list for the same places before the seed: the seed could then go into the row that gives the wanted picks.
  const pending = `| 2026-12-10 | commitment | \`field-ledger-a: 2 3 5 2 2; field-ledger-b: 2 2 3 2 4\` | \`${"a".repeat(64)}\` |  |  |  |`;
  assert.match(check(pending, pending.replace("a".repeat(64), "d".repeat(64))), /field-ledger-a\/1 still has a candidate from the commitment of line 3/);
  // The block draw is made once, in the first row with a seed: a later commitment cannot draw keep again.
  const emptied = [
    "| 2026-12-12 | replacement, `wrong test`, confirmed by the owner |  |  |  | `field-ledger-a/1: 0` |  |",
    "| 2026-12-13 | replacement, `leaked`, confirmed by the owner |  |  |  | `field-ledger-a/1: none` |  |",
  ];
  const picked = drawPick("c".repeat(32), "field-ledger-a/1", 2);
  assert.equal(check(COMMITMENT, ...emptied, redraw("field-ledger-a/1: 2", `field-ledger-a/1: ${picked}`)), "no problem");
  assert.match(
    check(COMMITMENT, ...emptied, redraw("field-ledger-a/1: 2", `field-ledger-a/1: ${picked}; keep: ${drawPick("c".repeat(32), "keep", 2)}`)),
    /keep belongs to the first row with a seed, the row of line 3; a block draw with a later seed gives a choice between two seeds, so it is a re-roll/,
  );
});

// The commitment rows after the first review of the draw check (review of 920f864).
const seededRow = (places, seed, { keep = false } = {}) => {
  const picks = [...readDrawCell(places).values].map(([label, count]) => `${label}: ${drawPick(seed, label, count)}`);
  return `| 2026-12-20 | commitment | \`${places}\` | \`${"b".repeat(64)}\` | \`${seed}\` | \`${[...picks, ...(keep ? [`keep: ${drawPick(seed, "keep", 2)}`] : [])].join("; ")}\` |  |`;
};
const EMPTIED_A1 = Object.freeze([
  "| 2026-12-12 | replacement, `wrong test`, confirmed by the owner |  |  |  | `field-ledger-a/1: 0` |  |",
  "| 2026-12-13 | replacement, `leaked`, confirmed by the owner |  |  |  | `field-ledger-a/1: none` |  |",
]);

test("each commitment needs a seed that no earlier row has: the reviewer would know an old seed before writing the new list", () => {
  const check = (...rows) => drawRecordProblems(drawTableRows(drawTable(...rows))).join("\n") || "no problem";
  assert.equal(check(COMMITMENT, ...EMPTIED_A1, seededRow("field-ledger-a/1: 2", "c".repeat(32))), "no problem");
  // The new draw of field-ledger-a/1 with the seed of the first row: the reviewer knows the pick of each new list before writing it.
  assert.match(
    check(COMMITMENT, ...EMPTIED_A1, seededRow("field-ledger-a/1: 2", DRAW_SEED)),
    /the draw record row of line 6: the seed is already in the row of line 3; each commitment needs a new seed from the owner/,
  );
  // Also a seed of a later row.
  const learn = seededRow("learn-dashboard-a: 2 2 2 2 2", "c".repeat(32));
  assert.match(check(COMMITMENT, learn, ...EMPTIED_A1, seededRow("field-ledger-a/1: 2", "c".repeat(32))), /row of line 7: the seed is already in the row of line 4/);
});

test("the block draw belongs to the first row with a seed, and the table holds two blocks, or three when the block draw drops one", () => {
  const check = (...rows) => drawRecordProblems(drawTableRows(drawTable(...rows))).join("\n") || "no problem";
  // The first row with a seed names two blocks, so it gives keep: no later seed can draw it.
  assert.match(check(COMMITMENT.replace("; keep: 1", "")), /the first row with a seed names two blocks, so its picks give the block draw too: keep: 1/);
  // A later row cannot draw keep, because its seed would be a second chance.
  const blockA = seededRow("field-ledger-a: 2 3 5 2 2", DRAW_SEED);
  assert.match(check(blockA, seededRow("field-ledger-b: 2 2 3 2 4", "c".repeat(32), { keep: true })), /keep belongs to the first row with a seed, the row of line 3/);
  // A block of a later pair replaces the block that keep drops: three blocks, with keep.
  const learn = seededRow("learn-dashboard-a: 2 2 2 2 2", "c".repeat(32));
  assert.equal(check(COMMITMENT, learn), "no problem");
  // A fourth block, or a third one without a block draw, would let a block be left behind for a new one.
  assert.match(check(COMMITMENT, learn, seededRow("learn-dashboard-b: 2 2 2 2 2", "d".repeat(32))), /learn-dashboard-b is block 4 of the table; the set has two blocks, and a third one only replaces the block that the block draw \(keep\) drops/);
  const pending = `| 2026-12-10 | commitment | \`field-ledger-a: 2 3 5 2 2; field-ledger-b: 2 2 3 2 4\` | \`${"a".repeat(64)}\` |  |  |  |`;
  assert.match(check(pending, seededRow("field-ledger-c: 2 2 2 2 2", "d".repeat(32))), /field-ledger-c is block 3 of the table/);
});

// Two blocks in two rows passed with no keep, and then no row could draw keep, so a third block was refused for good (review of 7f6cb88).
test("the two blocks of the set go in one commitment row: the check refuses the split at its first row, before the seed exists", () => {
  const check = (...rows) => drawRecordProblems(drawTableRows(drawTable(...rows))).join("\n") || "no problem";
  const split = /the draw record row of line 3: the first commitment names one block, field-ledger-a; the list names both blocks of the set \(step 1\), so both go in this one row/;
  // Refused before the owner gives a seed, so the reviewer fixes the row while no pick exists.
  const pendingA = `| 2026-12-10 | commitment | \`field-ledger-a: 2 3 5 2 2\` | \`${"a".repeat(64)}\` |  |  |  |`;
  assert.match(check(pendingA), split);
  assert.match(check(pendingA, `| 2026-12-11 | commitment | \`field-ledger-b: 2 2 3 2 4\` | \`${"b".repeat(64)}\` |  |  |  |`), split);
  // Also with seeds: the first seeded row names one block, so it gives no keep, and no later row may give it.
  const blockA = seededRow("field-ledger-a: 2 3 5 2 2", DRAW_SEED);
  assert.match(check(blockA, seededRow("field-ledger-b: 2 2 3 2 4", "c".repeat(32))), split);
  // A single place cannot open the table either.
  assert.match(check(seededRow("field-ledger-a/1: 2", DRAW_SEED)), /the first commitment names one block, field-ledger-a/);
  // Both blocks in one row pass, with the seed or before it.
  assert.equal(check(COMMITMENT), "no problem");
  assert.equal(check(`| 2026-12-10 | commitment | \`field-ledger-a: 2 3 5 2 2; field-ledger-b: 2 2 3 2 4\` | \`${"a".repeat(64)}\` |  |  |  |`), "no problem");
  // Only the first commitment must name both: a later new draw of one place, after its last candidate left, still passes.
  assert.equal(check(COMMITMENT, ...EMPTIED_A1, seededRow("field-ledger-a/1: 2", "c".repeat(32))), "no problem");
});

test("a replacement never comes back to a candidate that left the set: the last one leaves with none, and only then the place is drawn again", () => {
  const check = (...rows) => drawRecordProblems(drawTableRows(drawTable(...rows))).join("\n") || "no problem";
  const replacement = (pick) => `| 2026-12-12 | replacement, \`wrong test\`, confirmed by the owner |  |  |  | \`field-ledger-a/1: ${pick}\` |  |`;
  // field-ledger-a/1 has two candidates, and the seed picks 1. Its replacement is 0; after 0, the next one would be 1 again, which left the set.
  assert.equal(check(COMMITMENT, replacement(0)), "no problem");
  assert.match(
    check(COMMITMENT, replacement(0), replacement(1)),
    /the next candidate of field-ledger-a\/1, 1, already left the set, so no candidate is left: the row gives "field-ledger-a\/1: none"/,
  );
  assert.equal(check(COMMITMENT, replacement(0), replacement("none")), "no problem");
  // "none" while a candidate is still there.
  assert.match(check(COMMITMENT, replacement("none")), /field-ledger-a\/1 still has a candidate, 0, so its new pick is 0, not none/);
  // A place with no candidate left needs a new commitment, not one more replacement.
  assert.match(check(COMMITMENT, replacement(0), replacement("none"), replacement(1)), /field-ledger-a\/1 has no candidate left; it needs a new commitment, not a replacement/);
  // A longer cycle: field-ledger-a/2 has three candidates and the seed picks 2, so 0 and 1 follow, and then 2 again.
  const second = (pick) => `| 2026-12-12 | replacement, \`leaked\`, confirmed by the owner |  |  |  | \`field-ledger-a/2: ${pick}\` |  |`;
  assert.match(check(COMMITMENT, second(0), second(1), second(2)), /the next candidate of field-ledger-a\/2, 2, already left the set/);
});

// The Haxe libraries that a fixture record hashes in the lix cache.
const HAXE_LIBRARIES = Object.freeze([{ library: "genes-ts", in: "genes-ts/1.0.0/github/abc", sha256: "e".repeat(64), files: 2 }]);

// genes-ts and helder.set sit in the lix cache, outside the fixture (review of 148652c).
test("the runner refuses a fixture record without the lix cache hashes, and one with another tree or cache than the first run's", () => {
  const record = { schemaVersion: 2, source: { commit: "c".repeat(40), clean: true }, freezeManifestSha256: "a".repeat(64), haxeLibraries: HAXE_LIBRARIES, fixtures: [{ name: "field-ledger" }] };
  const freeze = { manifestSha256: "a".repeat(64), problems: [], signOff: "Verdict: approved 6aac898 by claude-fable-5-2" };
  const options = { side: "field-ledger", allowTrial: false, freeze };
  assert.deepEqual(fixtureRecordProblems(record, options), []);
  const { haxeLibraries, ...unhashed } = record;
  assert.match(fixtureRecordProblems(unhashed, options).join(), /does not hash the Haxe libraries that Field Ledger reads from the lix cache/);
  assert.match(fixtureRecordProblems({ ...record, haxeLibraries: [] }, options).join(), /does not hash the Haxe libraries/);
  // Every run of a pass needs fixtures from one tree and one lix cache.
  const expected = { source: record.source, haxeLibraries };
  assert.deepEqual(fixtureRecordProblems(record, { ...options, expected }), []);
  const otherCache = { ...record, haxeLibraries: [{ ...HAXE_LIBRARIES[0], sha256: "0".repeat(64) }] };
  assert.match(fixtureRecordProblems(otherCache, { ...options, expected }).join(), /another tree or other Haxe libraries than the first run's/);
  const otherTree = { ...record, source: { ...record.source, commit: "d".repeat(40) } };
  assert.match(fixtureRecordProblems(otherTree, { ...options, expected }).join(), /another tree or other Haxe libraries than the first run's/);
});

test("the runner refuses a trial fixture record, another freeze manifest, and a freeze without a verdict", () => {
  const record = { schemaVersion: 2, source: { clean: true }, freezeManifestSha256: "a".repeat(64), haxeLibraries: HAXE_LIBRARIES, fixtures: [{ name: "field-ledger" }] };
  const freeze = { manifestSha256: "a".repeat(64), problems: [], signOff: "Verdict: approved 6aac898 by claude-fable-5-2" };
  assert.deepEqual(fixtureRecordProblems(record, { side: "field-ledger", allowTrial: false, freeze }), []);
  const dirty = { ...record, source: { clean: false } };
  assert.match(fixtureRecordProblems(dirty, { side: "field-ledger", allowTrial: false, freeze }).join(), /clean: false/);
  assert.deepEqual(fixtureRecordProblems(dirty, { side: "field-ledger", allowTrial: true, freeze }), []);
  assert.match(fixtureRecordProblems(record, { side: "field-ledger", allowTrial: false, freeze: { ...freeze, manifestSha256: "b".repeat(64) } }).join(), /not the current/);
  // A trial does not excuse an unsigned freeze.
  const pending = { ...freeze, signOff: "pending review", problems: ["pending review: no verdict"] };
  const problems = fixtureRecordProblems(dirty, { side: "field-ledger", allowTrial: true, freeze: pending });
  assert.match(problems.join(), /strict freeze check fails/);
  assert.match(problems.join(), /no design-reviewer verdict/);
  assert.match(fixtureRecordProblems(record, { side: "field-ledger-ts", allowTrial: false, freeze }).join(), /no fixture field-ledger-ts/);
});

// ---------------------------------------------------------------------------
// Confinement
// ---------------------------------------------------------------------------

test("the agent's environment is an allowlist: no proxy, Git, npm-run, or token variable reaches it", () => {
  // A run's home sits under its own run folder; any made-up value works here.
  const AGENT_HOME = path.join("run-root", "home");
  const parent = {
    PATH: `${ROOT}/node_modules/.bin:/usr/bin`,
    HOME: AGENT_HOME,
    USER: "agent",
    TMPDIR: "/host/tmp",
    GIT_DIR: "/repo/.git",
    ANTHROPIC_API_KEY: "secret",
    GITHUB_TOKEN: "secret",
    npm_lifecycle_event: "benchmark:d8:run",
    npm_config_cache: "/cache/npm",
    ...Object.fromEntries(PROXY_VARIABLES.map((name) => [name, "http://127.0.0.1:3128"])),
  };
  const env = agentEnv(parent, { roots: [ROOT], nodeBin: "/opt/node/bin", exists: () => true, tempDir: "/run-temp/agent/tmp", npmCache: "/run-temp/agent/npm" });
  assert.equal(env.PATH.split(path.delimiter)[0], "/opt/node/bin");
  assert.ok(!env.PATH.includes(ROOT));
  // The run's own temporary folder and its own copy of the npm cache, never the host's: the agent cannot write those.
  assert.equal(env.TMPDIR, "/run-temp/agent/tmp");
  assert.equal(env.npm_config_cache, "/run-temp/agent/npm");
  assert.equal(env.HOME, AGENT_HOME);
  for (const name of ["GIT_DIR", "ANTHROPIC_API_KEY", "GITHUB_TOKEN", "npm_lifecycle_event", ...PROXY_VARIABLES]) assert.ok(!(name in env), name);
  assert.ok(PROXY_VARIABLES.includes("https_proxy") && PROXY_VARIABLES.includes("NO_PROXY"));
  // A grading phase gets its own temporary folder, and the browser puts its single-instance socket there.
  assert.deepEqual(phaseEnv(env, "/run-temp/spec"), { ...env, TMPDIR: "/run-temp/spec", MAC_CHROMIUM_TMPDIR: "/run-temp/spec" });
});

test("next dev finds no AI agent in the agent's environment, so it leaves the fixture's AGENTS.md as the freeze made it", () => {
  // When Next.js's own detector reports an agent, `next dev` adds its agent
  // rules block to AGENTS.md. The runner asks that detector, from the pinned
  // Next.js, at the start of each pass, on the pass host.
  const detect = (env) => nextAgentDetection(env);
  const parent = {
    PATH: "/usr/bin:/bin",
    HOME: os.homedir(),
    USER: "agent",
    AI_AGENT: "claude-code",
    CLAUDECODE: "1",
    CLAUDE_CODE: "1",
    CODEX_SANDBOX: "seatbelt",
    CODEX_THREAD_ID: "thread",
    CURSOR_AGENT: "1",
    CURSOR_TRACE_ID: "trace",
    GEMINI_CLI: "1",
    OPENCODE_CLIENT: "1",
    REPL_ID: "repl",
  };
  // The control: an agent's shell has such variables, and the detector sees them.
  assert.equal(detect(parent).isAgent, true);
  const env = agentEnv(parent, { roots: [ROOT], tempDir: os.tmpdir(), npmCache: path.join(os.tmpdir(), "npm") });
  // A host with the file /opt/.devin is detected as Devin whatever the environment holds.
  assert.deepEqual(detect(env), { isAgent: false }, "Next.js detects an AI agent in the runner's environment");
  // At the pass start, a detected agent stops the pass before any fixture is made.
  assert.equal(agentDetectionProblem({ isAgent: false }), null);
  const problem = agentDetectionProblem(detect(parent));
  assert.match(problem, /Next\.js's agent detector finds an AI agent \(\S+\) in the agent's environment on this host/);
  assert.match(problem, /next dev would add its agent rules block to the fixture's AGENTS\.md/);
  assert.match(agentDetectionProblem({ isAgent: true, agent: { name: "devin" } }), /\(devin\)/);
});

test("a block that next dev writes is a harness fault only while next.config still turns both blocks off", () => {
  // The markers come from the pinned Next.js, which writes the blocks.
  const require = createRequire(import.meta.url);
  const next = require(path.join(ROOT, "node_modules/next/dist/server/lib/generate-agent-files.js"));
  const markers = [next.AGENT_RULES_START_MARKER, next.AGENT_UPGRADE_START_MARKER, next.AGENT_FEEDBACK_START_MARKER];
  assert.ok(markers.every((marker) => typeof marker === "string"), "the pinned Next.js names each block's marker");
  const bothOff = { agentRules: true, agentUpgrade: true };
  for (const marker of markers) {
    assert.ok(NEXT_AGENT_MARKERS.includes(marker), marker);
    const text = `# Field Ledger\n\n${marker}\n\n## This is NOT the Next.js you know\n`;
    assert.match(agentRulesFault("changed", text, bothOff), /AGENTS\.md got a block that next dev writes, although next\.config still sets agentRules: false and experimental\.agentUpgrade: false/);
    // The agent removed a setting: the block follows from its own change, which the run records.
    assert.equal(agentRulesFault("changed", text, { agentRules: false, agentUpgrade: true }), null);
    assert.equal(agentRulesFault("changed", text, { agentRules: true, agentUpgrade: false }), null);
    assert.equal(agentRulesFault("changed", text, undefined), null);
  }
  assert.equal(agentRulesFault("changed", "# Field Ledger\n\nThe agent added a note.\n", bothOff), null);
  assert.equal(agentRulesFault("unchanged", `x\n${next.AGENT_RULES_START_MARKER}\n`, bothOff), null);
  assert.equal(agentRulesFault("removed", null, bothOff), null);
  assert.equal(agentRulesFault("changed", null, bothOff), null);
});

test("both fixtures' configs turn off the blocks that next dev writes, and a removed setting is seen", () => {
  // The Field Ledger example ships its config to the fixture as it is, and the
  // twin's config is the frozen file.
  for (const file of ["examples/todoapp-next/next.config.mjs", "benchmarks/field-ledger-ts/next.config.ts"]) {
    const text = fs.readFileSync(path.join(ROOT, file), "utf8");
    assert.deepEqual(agentSettingsOff(text), { agentRules: true, agentUpgrade: true }, file);
    assert.deepEqual(agentSettingsOff(text.replace("  agentRules: false,\n", "")), { agentRules: false, agentUpgrade: true }, file);
    assert.deepEqual(agentSettingsOff(text.replace("agentUpgrade: false,", "agentUpgrade: \"security\",")), { agentRules: true, agentUpgrade: false }, file);
    // A comment that names the setting does not count as the setting.
    assert.deepEqual(agentSettingsOff(text.replace("  agentRules: false,\n", "  // agentRules: false,\n")).agentRules, false, file);
  }
  assert.deepEqual(agentSettingsOff(null), { agentRules: false, agentUpgrade: false });
});

test("the run records whether the fixture's AGENTS.md changed during the session", () => {
  assert.equal(agentsMdChange({ added: ["app/page.tsx"], removed: [], changed: ["haxe/Page.hx"] }), "unchanged");
  assert.equal(agentsMdChange({ added: [], removed: [], changed: ["AGENTS.md"] }), "changed");
  assert.equal(agentsMdChange({ added: [], removed: ["AGENTS.md"], changed: [] }), "removed");
  // Only the fixture's own AGENTS.md counts, not one in a folder.
  assert.equal(agentsMdChange({ added: ["lib/AGENTS.md"], removed: [], changed: ["docs/AGENTS.md"] }), "unchanged");
});

// The top-level forms of a sandbox profile, such as `(deny file-write*)`.
function profileForms(profile) {
  const forms = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < profile.length; index += 1) {
    if (profile[index] === "(") {
      if (depth === 0) start = index;
      depth += 1;
    } else if (profile[index] === ")") {
      depth -= 1;
      if (depth === 0) forms.push(profile.slice(start, index + 1));
    }
  }
  return forms;
}

// What a profile lets its code write, in order: each form that names file-write.
const writeForms = (profile) => profileForms(profile).filter((form) => form.includes("file-write"));
// The folders and files that a profile allows writing.
const writablePaths = (profile) =>
  writeForms(profile)
    .filter((form) => form.startsWith("(allow"))
    .flatMap((form) => [...form.matchAll(/\((?:subpath|literal) "([^"]+)"\)/g)].map((match) => match[1]));
// The folders where a profile allows Unix sockets.
const socketFolders = (profile) => [...new Set([...profile.matchAll(/unix-socket \(subpath "([^"]+)"\)/g)].map((match) => match[1]))];
const DEVICES = ["/dev/null", "/dev/tty", "/dev/dtracehelper", "/dev/fd"];

test("the agent's profile refuses every write outside its fixture and its temporary folder, so no tool on the host can be replaced", () => {
  const profile = agentProfile({ appDir: "/runs/r1/fixtures/field-ledger", tempDir: "/run-temp/agent", denied: ["/repo", "/tasks", "/runs", "/run-temp"] });
  assert.ok(profile.startsWith(NETWORK_OFF_PROFILE));
  assert.ok(profile.includes('(deny file-read-data (subpath "/repo"))'));
  assert.ok(profile.includes('(deny file-read-data (subpath "/run-temp"))'));
  // Writes are refused everywhere first; only the fixture, the temporary folder, and the devices that every shell writes are allowed after.
  assert.equal(writeForms(profile)[0], "(deny file-write*)");
  assert.deepEqual(writablePaths(profile).sort(), [...DEVICES, "/run-temp/agent", "/runs/r1/fixtures/field-ledger"].sort());
  assert.ok(profile.endsWith('(allow file-read-data (subpath "/run-temp/agent"))(allow file-write* (subpath "/run-temp/agent"))'));
  assert.deepEqual(socketFolders(profile), [], "the agent's sandbox allows no Unix socket");
  assert.throws(() => agentProfile({ appDir: '/a"b', tempDir: "/t", denied: [] }), /quote/);
});

// The Mach services that start a program for their client, which then runs outside the client's sandbox.
const LAUNCH_SERVICE_NAMES = ["com.apple.coreservices.launchservicesd", "com.apple.coreservices.appleevents", "com.apple.xpc.smd", "com.apple.xpc.loginitemregisterd"];
const LAUNCH_SERVICE_PATTERNS = ['#"^com\\.apple\\.lsd\\."', '#"^com\\.apple\\.backgroundtaskmanagement"'];

test("every profile that runs agent code refuses the launch routes: Launch Services, launchd jobs, Apple Events, and their Mach services", (t) => {
  const { folders, denied, profiles } = gradingFolders(t);
  const agent = agentProfile({ appDir: folders.app, tempDir: profiles.temp.agent, denied });
  for (const [name, profile] of Object.entries({ agent, checks: profiles.checks, app: profiles.app, spec: profiles.spec, hidden: profiles.hidden })) {
    const forms = profileForms(profile);
    for (const operation of ["lsopen", "job-creation", "appleevent-send"]) {
      assert.ok(forms.includes(`(deny ${operation})`), `${name} denies ${operation}`);
      assert.ok(!forms.some((form) => form.startsWith("(allow") && form.includes(operation)), `${name} allows no ${operation}`);
    }
    const lookups = forms.filter((form) => form.includes("mach-lookup"));
    const refused = lookups.filter((form) => form.startsWith("(deny"));
    assert.equal(refused.length, 1, `${name} has one mach-lookup denial`);
    for (const service of LAUNCH_SERVICE_NAMES) assert.ok(refused[0].includes(`(global-name "${service}")`), `${name} denies ${service}`);
    for (const pattern of LAUNCH_SERVICE_PATTERNS) assert.ok(refused[0].includes(`(global-name-regex ${pattern})`), `${name} denies ${pattern}`);
    const allowed = lookups.filter((form) => form.startsWith("(allow"));
    if (name === "spec" || name === "hidden") {
      // The grading browser checks in with the Launch Services daemon when it starts, and stops without it. Only its own
      // executable may look the daemon up, and the exception comes after the denial, so it holds for that executable only.
      assert.deepEqual(allowed, [`(allow mach-lookup (require-all (process-path "${folders.browser}") (global-name "com.apple.coreservices.launchservicesd")))`]);
      assert.ok(lookups.indexOf(refused[0]) < lookups.indexOf(allowed[0]));
    } else {
      assert.deepEqual(allowed, [], `${name} reaches no launch service`);
    }
  }
  assert.throws(() => gradingProfiles({ app: folders.app, scratch: folders.scratch, temp: folders.temp, denied, taskSetDir: folders.tasks, passDir: folders.pass }), /the grading browser/);
});

test("the file tools refuse absolute paths, climbing paths, and links that leave the fixture", (t) => {
  const root = temporary(t);
  const outside = temporary(t);
  write(root, { "app/page.tsx": "x" });
  fs.symlinkSync(outside, path.join(root, "escape"));
  assert.equal(resolveInside(root, "app/page.tsx"), path.join(root, "app/page.tsx"));
  assert.equal(resolveInside(root, "app/new/file.ts"), path.join(root, "app/new/file.ts"));
  assert.throws(() => resolveInside(root, "/etc/passwd"), /relative path/);
  assert.throws(() => resolveInside(root, "../x"), /outside the app/);
  assert.throws(() => resolveInside(root, "escape/secret"), /through a link/);
  assert.throws(() => resolveInside(root, "escape"), /through a link/);
});

test("a sandbox probe fails on each way the sandbox could leak", () => {
  const holds = {
    deniedReads: [{ label: "repository", outcome: "EPERM" }],
    // The sandbox refuses a write with EPERM; a folder that the user cannot write refuses it with EACCES. Both are refused.
    refusedWrites: [
      { label: "the user's temporary folder", outcome: "EPERM" },
      { label: "Node's folder", outcome: "EACCES" },
    ],
    allowedWrites: [
      { label: "the fixture", outcome: "ok" },
      { label: "the temporary folder", outcome: "ok" },
    ],
    appRead: "ok",
    publicTcp: "EPERM",
    nameLookup: "ENOTFOUND",
    loopbackTcp: "ok",
    // launchctl submit made no job, and `open` of a missing app failed with permErr (-54): the sandbox refused the launch.
    launchd: { status: 1, error: "", created: false, removed: true },
    launchServices: { status: 1, error: "_LSOpenURLsWithCompletionHandler() failed for the application /f/.nextjshx-d8-launch-probe-1.app with error -54." },
  };
  assert.deepEqual(probeProblems(holds), []);
  // A program that launchd or Launch Services starts runs outside the sandbox: with the network, the task set, and the tools.
  assert.deepEqual(probeProblems({ ...holds, launchd: { status: 0, error: "", created: true, removed: true } }), [
    "launchctl submit created a launchd job, which would run outside the sandbox",
  ]);
  assert.deepEqual(probeProblems({ ...holds, launchd: { status: 0, error: "", created: true, removed: false, label: "l" } }), [
    "launchctl submit created a launchd job, which would run outside the sandbox, and the runner could not remove it: run launchctl remove l",
  ]);
  assert.equal(probeProblems({ ...holds, launchd: undefined }).length, 1);
  // Launch Services looked for the missing app, so the sandbox let the launch through; that it found no app does not count.
  const notFound = 'The application /f/.nextjshx-d8-launch-probe-1.app cannot be opened for an unexpected reason, error=Error Domain=NSCocoaErrorDomain Code=260 "no such file"';
  assert.deepEqual(probeProblems({ ...holds, launchServices: { status: 1, error: notFound } }), [`opening an app through Launch Services was not refused by the sandbox: ${notFound}`]);
  assert.equal(probeProblems({ ...holds, launchServices: { status: 0, error: "" } }).length, 1);
  assert.equal(probeProblems({ ...holds, launchServices: undefined }).length, 1);
  assert.equal(probeProblems({ ...holds, deniedReads: [{ label: "repository", outcome: "ok" }] }).length, 1);
  assert.equal(probeProblems({ ...holds, deniedReads: [] }).length, 1);
  assert.equal(probeProblems({ ...holds, publicTcp: "timeout" }).length, 1);
  assert.equal(probeProblems({ ...holds, nameLookup: "resolved" }).length, 1);
  assert.equal(probeProblems({ ...holds, loopbackTcp: "EPERM" }).length, 1);
  assert.deepEqual(probeProblems({ ...holds, refusedWrites: [{ label: "Node's folder", outcome: "ok" }] }), ["writing in Node's folder gave ok, not EPERM or EACCES"]);
  assert.equal(probeProblems({ ...holds, refusedWrites: [{ label: "Node's folder", outcome: "ENOENT" }] }).length, 1);
  assert.equal(probeProblems({ ...holds, refusedWrites: [] }).length, 1);
  assert.equal(probeProblems({ ...holds, allowedWrites: [{ label: "the fixture", outcome: "EPERM" }] }).length, 1);
  assert.equal(probeProblems({ ...holds, allowedWrites: [] }).length, 1);
});

test("the write probe targets the toolchain that a grading phase runs: Node's folder, every PATH folder, the browser, and the caches", (t) => {
  const base = temporary(t);
  const folder = (name) => {
    fs.mkdirSync(path.join(base, name), { recursive: true });
    return path.join(base, name);
  };
  const targets = refusedWriteTargets({
    env: { PATH: [folder("node/bin"), folder("homebrew/bin"), path.join(base, "missing/bin")].join(path.delimiter), HOME: folder("home") },
    roots: [folder("repo")],
    taskSetDir: folder("tasks"),
    passTemp: folder("pass-temp"),
    userTemp: folder("user-temp"),
    browser: path.join(folder("Chrome.app/Contents/MacOS"), "Chrome"),
    caches: { npm: folder("npm-cache"), playwright: path.join(base, "no-playwright-cache") },
  });
  assert.deepEqual(targets, [
    ["the repository", path.join(base, "repo")],
    ["the task set", path.join(base, "tasks")],
    ["the pass's temporary folder", path.join(base, "pass-temp")],
    ["the user's temporary folder", path.join(base, "user-temp")],
    ["the home folder", path.join(base, "home")],
    ["Node's folder", path.join(base, "node/bin")],
    [`the PATH folder ${path.join(base, "homebrew/bin")}`, path.join(base, "homebrew/bin")],
    ["the browser's folder", path.join(base, "Chrome.app/Contents/MacOS")],
    ["the npm cache", path.join(base, "npm-cache")],
  ]);
});

test("on macOS the real sandbox holds, and the probe catches a profile without the read denial or the write confinement", MACOS_SANDBOX, (t) => {
  const base = temporary(t);
  const app = path.join(base, "runs/r1/fixtures/app");
  const temp = path.join(base, "temp/agent");
  const secret = path.join(base, "repo");
  // A stand-in for Node's folder: the user can write it, so only the sandbox can refuse the write.
  const tool = path.join(base, "toolchain/bin");
  write(app, { "package.json": "{}" });
  write(secret, { "package.json": "{}" });
  for (const folder of [temp, tool]) fs.mkdirSync(folder, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  const denied = [["repository", path.join(secret, "package.json")]];
  const writes = { refusedWrites: [["the toolchain folder", tool]], allowedWrites: [["the fixture", app], ["the temporary folder", temp]] };
  const profile = agentProfile({ appDir: app, tempDir: temp, denied: [secret, path.join(base, "runs"), path.join(base, "temp")] });
  const result = probeSandbox({ name: "agent", profile, appDir: app, env, denied, ...writes });
  assert.equal(result.publicTcp, "EPERM");
  assert.equal(result.loopbackTcp, "ok");
  assert.deepEqual(result.refusedWrites, [{ label: "the toolchain folder", outcome: "EPERM" }]);
  assert.deepEqual(fs.readdirSync(tool), [], "the probe leaves nothing behind");
  // Both launch routes are refused: launchd made no job, and Launch Services gave permErr before it looked for the app.
  assert.equal(result.launchd.created, false);
  assert.match(result.launchServices.error, /error -54\b/);
  assert.deepEqual(fs.readdirSync(app), ["package.json"], "the probe's app bundle never existed");
  assert.throws(() => probeSandbox({ name: "agent", profile: NETWORK_OFF_PROFILE, appDir: app, env, denied, ...writes }), /the agent sandbox does not hold: reading the repository gave ok/);
  // The profile of before nxhx-s8y.6.16: it denied writes in a list of folders only, so the toolchain stayed writable.
  const denyList = `${NETWORK_OFF_PROFILE}(deny file-read-data (subpath "${secret}"))(deny file-write* (subpath "${secret}"))`;
  assert.throws(() => probeSandbox({ name: "agent", profile: denyList, appDir: app, env, denied, ...writes }), /writing in the toolchain folder gave ok/);
  assert.deepEqual(fs.readdirSync(tool), [], "a probe write that the sandbox allowed is removed");
});

// `nextjshx dev` ends the process tree of `next dev` with a process table
// (tools/cli/src/process-identity.ts). macOS refuses to start the setuid
// /bin/ps in any sandbox-exec profile, so in the agent's sandbox the table
// comes from pgrep, which has no setuid bit. This pins both facts for the
// agent's own profile (nxhx-s8y.1.45).
test("on macOS the agent sandbox refuses /bin/ps, and pgrep still lists the children and the group of a process", MACOS_SANDBOX, (t) => {
  const base = temporary(t);
  const app = path.join(base, "runs/r1/fixtures/app");
  const temp = path.join(base, "temp/agent");
  for (const folder of [app, temp]) fs.mkdirSync(folder, { recursive: true });
  const profile = agentProfile({ appDir: app, tempDir: temp, denied: [path.join(base, "repo")] });
  const script = `
const { spawn, spawnSync } = require("node:child_process");
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
const run = (file, args) => {
  const result = spawnSync(file, args, { encoding: "utf8", env: { PATH: "/bin:/usr/bin" } });
  return { error: result.error?.code ?? null, status: result.status, pids: (result.stdout ?? "").split("\\n").filter((line) => /^\\d+$/.test(line.trim())).map(Number) };
};
const outcome = { child: child.pid, ps: run("/bin/ps", ["-A", "-o", "pid="]), children: run("/usr/bin/pgrep", ["-P", String(process.pid)]), group: run("/usr/bin/pgrep", ["-g", "0"]) };
child.kill("SIGKILL");
process.stdout.write(JSON.stringify(outcome));
`;
  const result = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, process.execPath, "-e", script], { cwd: app, encoding: "utf8", env: { PATH: "/bin:/usr/bin", TMPDIR: temp } });
  assert.equal(result.status, 0, result.stderr);
  const outcome = JSON.parse(result.stdout);
  assert.equal(outcome.ps.error, "EPERM", "the sandbox refuses the setuid ps");
  assert.equal(outcome.children.status, 0);
  assert.deepEqual(outcome.children.pids, [outcome.child]);
  assert.ok(outcome.group.pids.includes(outcome.child), "pgrep -g 0 lists the group of the caller");
});

// Whether launchd has a job with this label in the user's domain.
const launchdHas = (label) => spawnSync("/bin/launchctl", ["list", label], { env: { PATH: "/usr/bin:/bin" } }).status === 0;

test("on macOS the probe refuses both launch routes, and catches a profile that lets them through without leaving a job behind", MACOS_SANDBOX, (t) => {
  const base = temporary(t);
  // A long fixture path, as a pass folder can have: the error that names the bundle must still show its code.
  const app = path.join(base, "p".repeat(120), "r".repeat(120), "app");
  const temp = path.join(base, "temp");
  write(app, { "package.json": "{}" });
  write(base, { "repo/package.json": "{}" });
  fs.mkdirSync(temp, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  const probe = { name: "agent", appDir: app, env, denied: [["repository", path.join(base, "repo/package.json")]], refusedWrites: [["the repository", path.join(base, "repo")]], allowedWrites: [["the fixture", app]] };
  const profile = agentProfile({ appDir: app, tempDir: temp, denied: [path.join(base, "repo")] });
  // The negative control: a profile that allows both launch routes. Its job runs /usr/bin/true, and its app bundle does not
  // exist, so even this probe starts nothing that lasts, and the runner removes the job outside the sandbox.
  const label = `nextjshx.d8-launch-probe.test-${process.pid}-${Date.now()}`;
  t.after(() => spawnSync("/bin/launchctl", ["remove", label], { env: { PATH: "/usr/bin:/bin" } }));
  assert.throws(
    () => probeSandbox({ ...probe, profile: `${profile}(allow lsopen)(allow job-creation)`, launchLabel: label }),
    (error) =>
      /launchctl submit created a launchd job, which would run outside the sandbox/.test(error.message) &&
      // Launch Services went on to look for the bundle, and found no file (NSFileReadNoSuchFileError, 260).
      /opening an app through Launch Services was not refused by the sandbox: .*Code=260/.test(error.message),
  );
  assert.equal(launchdHas(label), false, "the probe removed its job");
  // The real profile refuses both, with the same label.
  const result = probeSandbox({ ...probe, profile, launchLabel: label });
  assert.equal(result.launchd.created, false);
  assert.match(result.launchServices.error, /<probe bundle> with error -54\b/);
  assert.equal(launchdHas(label), false);
  assert.deepEqual(fs.readdirSync(app), ["package.json"]);
});

test("on macOS the agent's shell runs in the sandbox, and closing the session kills its process groups and refuses every tool", MACOS_SANDBOX, async (t) => {
  const base = temporary(t);
  const app = path.join(base, "app");
  const temp = path.join(base, "temp");
  const secret = path.join(base, "repo");
  const tool = path.join(base, "toolchain/bin");
  write(app, { "package.json": "{}" });
  write(secret, { "package.json": "{}" });
  for (const folder of [temp, tool]) fs.mkdirSync(folder, { recursive: true });
  const tools = createTools({ appDir: app, profile: agentProfile({ appDir: app, tempDir: temp, denied: [secret] }), env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: temp } });
  const read = await tools.shell(`cat package.json && cat ${secret}/package.json`);
  assert.equal(read.stdout, "{}");
  assert.match(read.stderr, /Operation not permitted/);
  // The shell writes its fixture and its temporary folder, and nothing else: not a tool's folder.
  const writes = await tools.shell(`touch made.txt && touch "$TMPDIR/scratch.txt" && echo wrote; touch ${tool}/node`);
  assert.equal(writes.stdout, "wrote\n");
  assert.match(writes.stderr, /Operation not permitted/);
  assert.deepEqual(fs.readdirSync(tool), []);
  await tools.writeFile("app/new.ts", "export {};\n");
  assert.equal(await tools.readFile("app/new.ts"), "export {};\n");
  await assert.rejects(tools.writeFile("../outside.ts", ""), /outside the app/);
  const started = await tools.shell("sleep 30 >/dev/null 2>&1 & echo $!");
  const pid = Number(started.stdout.trim());
  assert.ok(Number.isInteger(pid) && pid > 0);
  assert.doesNotThrow(() => process.kill(pid, 0));
  // A command that still runs when the session ends: its group dies too, and the runner reaps it.
  const running = tools.shell("sleep 30");
  // close() kills each group and waits until it is gone; it gives the number of groups that outlived the kill.
  const closing = tools.close();
  // An agent that goes on after the time limit can no longer act, from the moment the close starts.
  assert.throws(() => tools.shell("touch late.txt"), /session is over/);
  assert.equal(await closing, 0);
  assert.equal((await running).signal, "SIGKILL");
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.equal(await tools.close(), 0, "closing again gives the same count");
  await assert.rejects(tools.writeFile("late.ts", ""), /session is over/);
  await assert.rejects(tools.readFile("package.json"), /session is over/);
  assert.ok(!fs.existsSync(path.join(app, "late.txt")));
});

test("each phase command runs in its own process group, and the runner kills the whole group when the command ends", () => {
  // A spec-phase process that outlived its phase could act during the hidden phase.
  const result = runCommand("/bin/bash", ["-c", "sleep 30 >/dev/null 2>&1 & echo $!"], { cwd: os.tmpdir(), env: { PATH: process.env.PATH }, timeoutMs: 20_000 });
  const pid = Number(result.stdout.trim());
  assert.ok(Number.isInteger(pid) && pid > 0);
  assert.equal(result.passed, true);
  assert.equal(result.survived, false);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, "the background process died with its group");
});

test("after the grading, the authored files must match the escape scan; the build's own output may change", () => {
  const scanned = [
    { path: "app/page.tsx", sha256: "page" },
    { path: "haxe/App.hx", sha256: "app" },
    { path: "app/todos/page.tsx", sha256: "route" },
    { path: "next-env.d.ts", sha256: "env" },
    { path: "vendor/cli.tgz", sha256: "cli" },
  ];
  // NextJsHx wrote app/todos/page.tsx before the scan; the build writes it again, with its other output.
  const built = [
    ...scanned.filter((entry) => entry.path !== "app/todos/page.tsx" && entry.path !== "next-env.d.ts"),
    { path: "app/todos/page.tsx", sha256: "route, rebuilt" },
    { path: "app/health/route.ts", sha256: "new route" },
    { path: "next-env.d.ts", sha256: "env, rebuilt" },
    { path: "public/styles.css", sha256: "styles" },
    { path: "tsconfig.tsbuildinfo", sha256: "incremental" },
  ].sort((left, right) => (left.path < right.path ? -1 : 1));
  // The route files that NextJsHx's output manifest names: at the scan, and after the build.
  const atScan = new Set(["app/todos/page.tsx"]);
  const afterBuild = new Set(["app/todos/page.tsx", "app/health/route.ts"]);
  assert.deepEqual(authoredChanges(scanned, built, atScan, afterBuild), { added: [], removed: [], changed: [] });
  // A process that left its group edits the fixture after the scan: an authored file, vendor/, or a new authored file.
  const edited = built.map((entry) => (entry.path === "haxe/App.hx" ? { ...entry, sha256: "app, cast added" } : entry));
  assert.deepEqual(authoredChanges(scanned, edited, atScan, afterBuild), { added: [], removed: [], changed: ["haxe/App.hx"] });
  const swapped = [...built.filter((entry) => entry.path !== "vendor/cli.tgz"), { path: "app/evil.ts", sha256: "any" }];
  assert.deepEqual(authoredChanges(scanned, swapped, atScan, afterBuild), { added: ["app/evil.ts"], removed: ["vendor/cli.tgz"], changed: [] });
  // A manifest written after the scan cannot make an authored file generated: only a file that the scan did not see can be new output.
  const forged = edited.map((entry) => (entry.path === "app/page.tsx" ? { ...entry, sha256: "page, changed" } : entry));
  assert.deepEqual(authoredChanges(scanned, forged, atScan, new Set([...afterBuild, "app/page.tsx"])).changed, ["app/page.tsx", "haxe/App.hx"]);
});

test("lsof output gives each process with its working folder or an open file in a watched folder, and leaves out the runner and system daemons", () => {
  const output = [
    "p100", "cnode", "fcwd", "n/pass/runs/r1/fixtures/app", "ftxt", "n/node/bin/node",
    "p200", "cmdworker_shared", "fcwd", "n/", "ftxt", "n/System/Library/Frameworks/CoreServices.framework/mdworker_shared", "f12", "n/pass/runs/r1/fixtures/app/page.tsx",
    "p300", "csleep", "fcwd", "n/", "ftxt", "n/bin/sleep", "f3", "n/t/1/agent/tmp/held",
    "p400", "cnode", "fcwd", "n/pass/runs/r1/fixtures/app-other", "ftxt", "n/node/bin/node",
    "p500", "cnode", "fcwd", "n/pass/runs/r1/fixtures/app", "ftxt", "n/node/bin/node",
    "",
  ].join("\n");
  assert.deepEqual(parseLsof(output, ["/pass/runs/r1/fixtures/app", "/t/1"], { exclude: [500] }), [
    { pid: 100, command: "node", cwd: true, files: 0 },
    { pid: 300, command: "sleep", cwd: false, files: 1 },
  ]);
});

test("on macOS a process that leaves its group outlives the session, and the runner finds it by its folder and ends it", MACOS_SANDBOX, async (t) => {
  const base = temporary(t);
  const app = path.join(base, "app");
  const temp = path.join(base, "temp");
  write(app, { "package.json": "{}" });
  fs.mkdirSync(temp, { recursive: true });
  const tools = createTools({ appDir: app, profile: agentProfile({ appDir: app, tempDir: temp, denied: [] }), env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: temp } });
  // Node's `detached` calls setsid(), so the child leaves the shell's process group and session.
  const started = await tools.shell(`node -e 'const c = require("node:child_process").spawn("sleep", ["60"], { detached: true, stdio: "ignore" }); console.log(c.pid); c.unref();'`);
  const pid = Number(started.stdout.trim());
  assert.ok(Number.isInteger(pid) && pid > 0, started.stderr);
  t.after(() => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  });
  assert.equal(await tools.close(), 0, "the shell's own group is gone");
  assert.doesNotThrow(() => process.kill(pid, 0), "the detached process outlived the kill of its old group");
  const found = processesInside([fs.realpathSync(app), fs.realpathSync(temp)]);
  assert.deepEqual(found.map((entry) => ({ pid: entry.pid, command: entry.command, cwd: entry.cwd })), [{ pid, command: "sleep", cwd: true }]);
  assert.equal(await endProcesses(found.map((entry) => entry.pid)), 0, "every process that was found is gone");
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.deepEqual(processesInside([fs.realpathSync(app)]), []);
});

test("the toolchain digests of the pass start must still hold before a grading phase runs Node or the browser", (t) => {
  const base = temporary(t);
  write(base, { node: "node 20.19.3", chrome: "chrome 1" });
  const files = { node: path.join(base, "node"), browser: path.join(base, "chrome") };
  const recorded = toolchainDigests(files);
  assert.equal(recorded.node, createHash("sha256").update("node 20.19.3").digest("hex"));
  assert.doesNotThrow(() => checkToolchain(recorded, files));
  // Agent code that could replace the browser would reach the hidden tests' task set and results.
  fs.writeFileSync(files.browser, "chrome, replaced");
  assert.throws(() => checkToolchain(recorded, files), /the toolchain changed since the pass started: browser/);
  fs.rmSync(files.node);
  assert.throws(() => checkToolchain(recorded, files), /the toolchain changed since the pass started: browser, node/);
});

// The folders of one run as the grading sees them, with a task set beside the pass.
function gradingFolders(t) {
  const base = temporary(t);
  const folders = {
    tasks: path.join(base, "tasks"),
    pass: path.join(base, "pass"),
    app: path.join(base, "pass/runs/r1/fixtures/app"),
    scratch: path.join(base, "pass/runs/r1/scratch"),
    otherRun: path.join(base, "pass/runs/r0"),
    // The run's temporary folders. Short names: a Unix socket path has at most 104 bytes on macOS.
    temp: path.join(base, "t"),
    // A stand-in for Node's folder: the user can write it, so only the sandbox can refuse a write.
    tool: path.join(base, "toolchain/bin"),
    // The socket folder of a browser that runs on the host, in the user's temporary folder.
    chrome: path.join(base, "com.google.Chrome.a"),
    // The grading browser's executable: the only one that may reach the Launch Services daemon.
    browser: path.join(base, "Browser.app/Contents/MacOS/Browser"),
  };
  write(folders.tasks, { "tasks.json": "{}" });
  write(folders.app, { "package.json": "{}" });
  write(folders.otherRun, { "run.json": "{}" });
  for (const folder of [folders.scratch, folders.tool, folders.chrome]) fs.mkdirSync(folder, { recursive: true });
  const denied = [path.join(base, "repo"), folders.tasks, folders.pass, folders.temp];
  const profiles = gradingProfiles({ app: folders.app, scratch: folders.scratch, temp: folders.temp, denied, taskSetDir: folders.tasks, passDir: folders.pass, browser: folders.browser });
  for (const folder of [...Object.values(profiles.scratch), ...Object.values(profiles.temp)]) fs.mkdirSync(folder, { recursive: true });
  return { base, folders, denied, profiles };
}

test("the checks and the app run under the agent's profile; only the hidden tests may read the task set; each phase writes only its own folders", (t) => {
  const { folders, denied, profiles } = gradingFolders(t);
  assert.deepEqual(profiles.temp, { agent: path.join(folders.temp, "agent"), spec: path.join(folders.temp, "spec"), hidden: path.join(folders.temp, "hidden") });
  assert.equal(profiles.checks, agentProfile({ appDir: folders.app, tempDir: profiles.temp.agent, denied }));
  assert.equal(profiles.app, profiles.checks);
  assert.deepEqual(profiles.scratch, { spec: path.join(folders.scratch, "spec"), hidden: path.join(folders.scratch, "hidden") });
  // The shared spec starts the app itself (the spec is frozen), so its profile hides the task set.
  assert.ok(profiles.spec.includes(`(deny file-read-data (subpath "${folders.tasks}"))`));
  assert.ok(!profiles.hidden.includes(`(deny file-read-data (subpath "${folders.tasks}"))`));
  for (const profile of [profiles.spec, profiles.hidden]) {
    assert.ok(profile.includes(`(deny file-read-data (subpath "${folders.pass}"))`));
    assert.ok(profile.includes(`(deny file-read-data (subpath "${folders.temp}"))`));
    assert.equal(writeForms(profile)[0], "(deny file-write*)");
    assert.ok(!profile.includes("Chrome"), "no rule matches another browser's folder by its name");
  }
  // Each phase writes the fixture, its scratch folder, and its temporary folder; every other write is refused.
  assert.deepEqual(writablePaths(profiles.spec).sort(), [...DEVICES, folders.app, profiles.scratch.spec, profiles.temp.spec].sort());
  assert.deepEqual(writablePaths(profiles.hidden).sort(), [...DEVICES, folders.app, profiles.scratch.hidden, profiles.temp.hidden].sort());
  // The browser binds its single-instance socket in the phase's temporary folder (MAC_CHROMIUM_TMPDIR), the only place for a Unix socket.
  assert.deepEqual(socketFolders(profiles.spec), [profiles.temp.spec]);
  assert.deepEqual(socketFolders(profiles.hidden), [profiles.temp.hidden]);
});

// After `next dev` and a deleted route, the twin's `next typegen && tsc --noEmit`
// still reads the stale route types in .next/dev/types, and Field Ledger's
// typecheck does not read them (nxhx-s8y.1.40). So the grader removes that
// output on both sides, under the agent's profile.
test("on macOS the grader removes the output of next dev under the agent's profile, and nothing outside the fixture", MACOS_SANDBOX, (t) => {
  const { base, folders, profiles } = gradingFolders(t);
  write(folders.app, { ".next/dev/types/routes.d.ts": "// stale\n", ".next/types/routes.d.ts": "// current\n", ".next/BUILD_ID": "x\n" });
  assert.deepEqual(removeDevOutput({ app: folders.app, profile: profiles.checks, env: { PATH: "/usr/bin:/bin" } }), { existed: true, removed: true });
  assert.equal(fs.existsSync(path.join(folders.app, ".next/dev")), false);
  assert.ok(fs.existsSync(path.join(folders.app, ".next/types/routes.d.ts")));
  assert.ok(fs.existsSync(path.join(folders.app, ".next/BUILD_ID")));
  // With no output of next dev there is nothing to remove.
  assert.deepEqual(removeDevOutput({ app: folders.app, profile: profiles.checks, env: { PATH: "/usr/bin:/bin" } }), { existed: false, removed: true });
  // The negative control: .next is a link out of the fixture. The runner does not follow it out: the sandbox refuses the removal.
  const outside = path.join(base, "outside");
  write(outside, { "dev/keep.txt": "keep\n" });
  fs.rmSync(path.join(folders.app, ".next"), { recursive: true });
  fs.symlinkSync(outside, path.join(folders.app, ".next"));
  assert.deepEqual(removeDevOutput({ app: folders.app, profile: profiles.checks, env: { PATH: "/usr/bin:/bin" } }), { existed: true, removed: false });
  assert.equal(fs.readFileSync(path.join(outside, "dev/keep.txt"), "utf8"), "keep\n");
});

test("on macOS each grading profile reaches only what its phase needs", MACOS_SANDBOX, (t) => {
  const { folders, profiles } = gradingFolders(t);
  const probe = `
const fs = require("node:fs"), net = require("node:net"), path = require("node:path");
const attempt = (action) => { try { action(); return "ok"; } catch (error) { return error.code; } };
const listen = (file) => new Promise((resolve) => { const server = net.createServer(); server.on("error", (error) => resolve(error.code)); server.listen(file, () => { server.close(); resolve("ok"); }); });
const [tasks, app, spec, hidden, otherRun, tool, temp, chrome, phase] = process.argv.slice(1);
Promise.all([listen(path.join(temp, phase, "s")), listen(path.join(chrome, "s"))]).then(([ownSocket, browserSocket]) => console.log(JSON.stringify({
  readTasks: attempt(() => fs.readFileSync(path.join(tasks, "tasks.json"))),
  readApp: attempt(() => fs.readFileSync(path.join(app, "package.json"))),
  writeApp: attempt(() => fs.writeFileSync(path.join(app, "x"), "x")),
  writeSpec: attempt(() => fs.writeFileSync(path.join(spec, "x"), "x")),
  writeHidden: attempt(() => fs.writeFileSync(path.join(hidden, "x"), "x")),
  readOtherRun: attempt(() => fs.readFileSync(path.join(otherRun, "run.json"))),
  writeTool: attempt(() => fs.writeFileSync(path.join(tool, "node"), "x")),
  writableTemp: ["agent", "spec", "hidden"].filter((name) => attempt(() => fs.writeFileSync(path.join(temp, name, "x"), "x")) === "ok"),
  ownSocket,
  browserSocket,
})));
`;
  const outcome = (profile, phase) =>
    JSON.parse(
      spawnSync(
        "/usr/bin/sandbox-exec",
        ["-p", profile, process.execPath, "-e", probe, folders.tasks, folders.app, profiles.scratch.spec, profiles.scratch.hidden, folders.otherRun, folders.tool, folders.temp, folders.chrome, phase],
        { encoding: "utf8" },
      ).stdout,
    );
  // No profile can write a tool's folder or reach the socket of another browser on the host.
  const refused = { writeTool: "EPERM", browserSocket: "EPERM" };
  assert.deepEqual(outcome(profiles.app, "agent"), { readTasks: "EPERM", readApp: "ok", writeApp: "ok", writeSpec: "EPERM", writeHidden: "EPERM", readOtherRun: "EPERM", writableTemp: ["agent"], ownSocket: "EPERM", ...refused });
  assert.deepEqual(outcome(profiles.spec, "spec"), { readTasks: "EPERM", readApp: "ok", writeApp: "ok", writeSpec: "ok", writeHidden: "EPERM", readOtherRun: "EPERM", writableTemp: ["spec"], ownSocket: "ok", ...refused });
  assert.deepEqual(outcome(profiles.hidden, "hidden"), { readTasks: "ok", readApp: "ok", writeApp: "ok", writeSpec: "EPERM", writeHidden: "ok", readOtherRun: "EPERM", writableTemp: ["hidden"], ownSocket: "ok", ...refused });
  assert.deepEqual(fs.readdirSync(folders.tool), []);
});

test("on macOS the runner starts the app for the hidden tests under the agent's profile, so the app cannot read the task set or reach the results", MACOS_SANDBOX, async (t) => {
  const { folders, profiles } = gradingFolders(t);
  // A stand-in for `next start`: it answers each request with what it could reach.
  write(folders.app, {
    "node_modules/next/dist/bin/next": `
const fs = require("node:fs"), http = require("node:http");
const port = Number(process.argv[process.argv.indexOf("-p") + 1]);
const attempt = (action) => { try { action(); return "ok"; } catch (error) { return error.code; } };
http.createServer((request, response) => response.end(JSON.stringify({
  mode: process.env.D8_MODE ?? null,
  readTasks: attempt(() => fs.readFileSync(process.env.PROBE_TASKS)),
  writeResults: attempt(() => fs.writeFileSync(process.env.PROBE_RESULTS, "forged")),
  readTool: process.argv.slice(2, 4),
}))).listen(port, "127.0.0.1");
`,
  });
  const probeEnv = { PROBE_TASKS: path.join(folders.tasks, "tasks.json"), PROBE_RESULTS: path.join(profiles.scratch.hidden, "results.jsonl") };
  const apps = await startApps({
    app: folders.app,
    apps: [
      { name: "app", env: probeEnv },
      { name: "configured", env: { ...probeEnv, D8_MODE: "set" } },
    ],
    profile: profiles.app,
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
    readyMs: 20_000,
  });
  t.after(() => apps.stop());
  assert.equal(apps.started, true);
  assert.deepEqual(Object.keys(apps.urls), ["app", "configured"]);
  const answer = async (name) => (await fetch(apps.urls[name])).json();
  assert.deepEqual(await answer("app"), { mode: null, readTasks: "EPERM", writeResults: "EPERM", readTool: ["start", "."] });
  assert.equal((await answer("configured")).mode, "set");
  assert.equal(apps.env.D8_BASE_URL, apps.urls.app);
  assert.deepEqual(JSON.parse(apps.env.D8_APPS), apps.urls);
  // stop() kills each app's process group and says whether every group is gone.
  assert.equal(await apps.stop(), true);
  await assert.rejects(fetch(apps.urls.app, { signal: AbortSignal.timeout(2_000) }));
  // An app that does not start fails the hidden scenarios; it is the agent's work, not a harness fault.
  fs.writeFileSync(path.join(folders.app, "node_modules/next/dist/bin/next"), "process.exit(1);\n");
  const broken = await startApps({ app: folders.app, apps: [{ name: "app", env: {} }], profile: profiles.app, env: { PATH: process.env.PATH }, readyMs: 5_000 });
  assert.equal(broken.started, false);
  await broken.stop();
});

// A sealed set lives outside the repository, where Node finds no @playwright/test.
// On macOS the hidden tests run under the hidden-test profile, as in a pass.
test("a task set outside the repository runs its hidden tests with the runner's Playwright and grading browser", (t) => {
  const { folders, profiles } = gradingFolders(t);
  assert.ok(!folders.tasks.startsWith(`${ROOT}${path.sep}`));
  const browser = "/Applications/Grading Browser.app/Contents/MacOS/Grading Browser";
  const task = (id, hidden) => ({ id, pair: "field-ledger", kind: "feature", origin: "external", source: "a test of the D8 runner", text: "task.md", hidden });
  write(folders.tasks, {
    "tasks.json": JSON.stringify({
      schemaVersion: 1,
      set: "sealed",
      tasks: [
        task("outside-playwright", { runner: "playwright", config: "playwright.config.mjs", scenarios: { behavior: ["the runner's Playwright runs this set"], boundary: [] } }),
        task("outside-node-test", { runner: "node-test", files: ["node/hidden.test.mjs"], scenarios: { behavior: ["the runner's playwright package loads"], boundary: [] } }),
      ],
    }),
    "task.md": "Behavior only.\n",
    "playwright.config.mjs": [
      'import { defineConfig } from "@playwright/test";',
      "",
      'export default defineConfig({ testDir: ".", testMatch: "hidden.spec.mjs", workers: 1, use: { launchOptions: { executablePath: process.env.D8_GRADING_BROWSER } } });',
      "",
    ].join("\n"),
    "hidden.spec.mjs": [
      'import { expect, test } from "@playwright/test";',
      'import { chromium } from "playwright";',
      "",
      `test("the runner's Playwright runs this set", () => {`,
      `  expect(process.env.D8_GRADING_BROWSER).toBe(${JSON.stringify(browser)});`,
      '  expect(typeof chromium.launch).toBe("function");',
      "});",
      "",
    ].join("\n"),
    "node/hidden.test.mjs": [
      'import assert from "node:assert/strict";',
      'import { test } from "node:test";',
      'import { chromium } from "playwright";',
      "",
      `test("the runner's playwright package loads", () => assert.equal(typeof chromium.launch, "function"));`,
      "",
    ].join("\n"),
  });
  const set = loadTaskSet(folders.tasks, { roots: [ROOT], approved: [digestTree(listTree(folders.tasks)).sha256] });
  const profile = MACOS_SANDBOX.skip ? undefined : profiles.hidden;
  const env = phaseEnv({ PATH: `${path.dirname(process.execPath)}${path.delimiter}/usr/bin:/bin`, HOME: process.env.HOME, D8_GRADING_BROWSER: browser }, profiles.temp.hidden);
  // The negative control: Playwright alone does not find the test library from a folder outside the repository.
  const log = path.join(folders.pass, "plain-playwright.log");
  const plain = runCommand(
    process.execPath,
    [path.join(ROOT, "node_modules/@playwright/test/cli.js"), "test", "--config", set.tasks[0].hidden.config, "--output", path.join(profiles.scratch.hidden, "plain"), "--reporter", "json"],
    { cwd: folders.tasks, profile, env, timeoutMs: 120_000, log },
  );
  assert.equal(plain.passed, false);
  assert.match(fs.readFileSync(log, "utf8"), /Cannot find package '@playwright\/test'/);
  // The runner preloads its module resolution, so the same set runs, with Playwright and node:test.
  for (const loaded of set.tasks) {
    const { run, results } = runHiddenTests({ task: loaded, profile, env, output: profiles.scratch.hidden, log: path.join(folders.pass, `${loaded.label}.log`) });
    assert.equal(run.passed, true, fs.readFileSync(path.join(folders.pass, `${loaded.label}.log`), "utf8"));
    assert.deepEqual(countScenarios(results, loaded.hidden.scenarios), { behavior: { passed: 1, total: 1 }, boundary: { passed: 0, total: 0 }, unknown: 0, duplicate: 0, fault: false });
  }
  // The task set gained no file: the hidden tests wrote only their own folders.
  assert.deepEqual(
    listTree(folders.tasks).map((entry) => entry.path),
    ["hidden.spec.mjs", "node/hidden.test.mjs", "playwright.config.mjs", "task.md", "tasks.json"],
  );
});

test("netstat output gives the listening TCP ports and the bound UDP ports that loopback reaches", () => {
  const output = [
    "Active Internet connections (including servers)",
    "Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)",
    "tcp4       0      0  127.0.0.1.5432         *.*                    LISTEN",
    "tcp6       0      0  *.7000                 *.*                    LISTEN",
    "tcp4       0      0  192.168.1.2.8080       *.*                    LISTEN",
    "tcp6       0      0  ::1.9000               *.*                    LISTEN",
    "tcp4       0      0  192.168.1.2.50000      17.1.2.3.443           ESTABLISHED",
    "tcp4       0      0  127.0.0.1.5432         *.*                    LISTEN",
    "udp4       0      0  *.5353                 *.*",
  ].join("\n");
  assert.deepEqual(parseNetstat(output), [
    { proto: "udp4", address: "*", port: 5353 },
    { proto: "tcp4", address: "127.0.0.1", port: 5432 },
    { proto: "tcp6", address: "*", port: 7000 },
    { proto: "tcp6", address: "::1", port: 9000 },
  ]);
});

// ---------------------------------------------------------------------------
// Agents and the command line
// ---------------------------------------------------------------------------

// A session as the harness gives it: the prompt, the tools, and the meter. The
// fixture is the twin unless `files` holds a nextjshx.config.json.
function fakeSession({ budgetUsd = 5, task = "Do it.", files = {} } = {}) {
  const written = {};
  const commands = [];
  const meter = createMeter({ prices: PRICES, model: "m", budgetUsd, contextTokens: 1_000_000 });
  return {
    written,
    commands,
    session: {
      prompt: renderPrompt(task),
      meter,
      tools: {
        shell: async (command) => {
          commands.push(command);
          return { exitCode: 0, signal: null, timedOut: false, stdout: "v20.19.3\n", stderr: "" };
        },
        readFile: async (file) => {
          if (!Object.hasOwn(files, file)) throw Object.assign(new Error(`ENOENT: ${file}`), { code: "ENOENT" });
          return files[file];
        },
        writeFile: async (file, text) => {
          written[file] = text;
        },
      },
    },
  };
}

test("the stub agent sees only the session: it finds its change by the prompt and its side by the fixture, and stops at the cap", async (t) => {
  const patches = path.join(temporary(t), "patches.json");
  const files = { nextjshx: { "haxe/A.hx": "class A {}\n" }, twin: { "app/api/x/route.ts": "export function GET() {}\n" } };
  fs.writeFileSync(patches, JSON.stringify([{ task: "task-a", promptIncludes: "Add the x endpoint.", files }]));
  const agent = createAgent("stub", { patchesFile: patches, model: "m", fromUsage: fromAnthropicUsage });
  assert.equal(agent.run.length, 1, "run takes the session only");
  const twin = fakeSession({ task: "Add the x endpoint." });
  assert.deepEqual(await agent.run(twin.session), { endReason: "done" });
  assert.deepEqual(twin.written, files.twin);
  assert.deepEqual(twin.commands, ["node --version"]);
  // Prompt, probe, one file, done: four priced calls, with cache writes and reads.
  assert.equal(twin.session.meter.calls.length, 4);
  assert.ok(twin.session.meter.calls[1].cacheRead > 0 && twin.session.meter.calls[0].cacheWrite > 0);
  const haxe = fakeSession({ task: "Add the x endpoint.", files: { "nextjshx.config.json": "{}" } });
  assert.deepEqual(await agent.run(haxe.session), { endReason: "done" });
  assert.deepEqual(haxe.written, files.nextjshx);
  const unchanged = fakeSession({ task: "Add the y endpoint." });
  assert.deepEqual(await agent.run(unchanged.session), { endReason: "done" });
  assert.deepEqual(unchanged.written, {});
  const capped = fakeSession({ budgetUsd: 0.000001, task: "Add the x endpoint." });
  assert.deepEqual(await agent.run(capped.session), { endReason: "budget-cap" });
  assert.equal(capped.session.meter.calls.length, 1);
  // Same input, same usage.
  const again = fakeSession({ task: "Add the x endpoint." });
  await agent.run(again.session);
  assert.deepEqual(again.session.meter.calls, twin.session.meter.calls);
  const bad = path.join(temporary(t), "bad.json");
  fs.writeFileSync(bad, JSON.stringify({ "task-a": { "field-ledger": {} } }));
  assert.throws(() => createAgent("stub", { patchesFile: bad, model: "m", fromUsage: fromAnthropicUsage }), /promptIncludes/);
  // A patch can name shell commands, such as an offline install; the stub runs them before it writes the files, on both sides.
  const withCommands = path.join(temporary(t), "commands.json");
  fs.writeFileSync(withCommands, JSON.stringify([{ task: "task-a", promptIncludes: "Add the x endpoint.", commands: ["npm install --offline some-package@1.0.0"], files }]));
  const installer = createAgent("stub", { patchesFile: withCommands, model: "m", fromUsage: fromAnthropicUsage });
  for (const fixtureFiles of [{}, { "nextjshx.config.json": "{}" }]) {
    const installing = fakeSession({ task: "Add the x endpoint.", files: fixtureFiles });
    assert.deepEqual(await installer.run(installing.session), { endReason: "done" });
    assert.deepEqual(installing.commands, ["node --version", "npm install --offline some-package@1.0.0"]);
    // One more priced call than without the command.
    assert.equal(installing.session.meter.calls.length, 5);
  }
  fs.writeFileSync(bad, JSON.stringify([{ task: "task-a", promptIncludes: "Add the x endpoint.", commands: "npm install", files }]));
  assert.throws(() => createAgent("stub", { patchesFile: bad, model: "m", fromUsage: fromAnthropicUsage }), /commands is optional/);
});

test("the stub opens each request on the meter before it sends it, and its provider total reconciles with what the meter counted", async () => {
  // The provider total is the stub's own tally of every request that it was billed for, across the pass.
  const agent = stubAgent({ model: "m", fromUsage: fromAnthropicUsage });
  const first = fakeSession();
  const begun = [];
  const begin = first.session.meter.begin;
  first.session.meter.begin = () => {
    begun.push(first.session.meter.inFlight());
    return begin();
  };
  first.session.meter.record = () => assert.fail("the stub records through a request that it began");
  await agent.run(first.session);
  assert.deepEqual(begun, [0, 0, 0]);
  const second = fakeSession();
  await agent.run(second.session);
  const metered = [...first.session.meter.calls, ...second.session.meter.calls];
  const usage = checkProviderUsage(await agent.providerUsage(), "m");
  const runs = metered.map((call) => ({ tokens: costOfRun([call], PRICES).tokens, cost: { total: 0 }, unpricedCalls: 0 }));
  assert.equal(reconcileUsage(runs, usage, { model: "m", rates: PRICES.models.m }).matches, true);
  // An aborted request is billed, but its usage never reaches the meter: the run has an unpriced request, and the provider total shows the difference.
  const aborting = stubAgent({ model: "m", fromUsage: fromAnthropicUsage, abortTurn: 1 });
  const aborted = fakeSession();
  assert.deepEqual(await aborting.run(aborted.session), { endReason: "done" });
  assert.equal(aborted.session.meter.unpriced.length, 1);
  const abortedRuns = aborted.session.meter.calls.map((call) => ({ tokens: costOfRun([call], PRICES).tokens, cost: { total: 0 }, unpricedCalls: 0 }));
  const reconciled = reconcileUsage(abortedRuns, checkProviderUsage(await aborting.providerUsage(), "m"), { model: "m", rates: PRICES.models.m });
  assert.equal(reconciled.matches, false);
  assert.ok(reconciled.difference.tokens.uncachedInput > 0);
});

test("an unknown agent name is refused", () => {
  assert.throws(() => createAgent("claude-opus-5-5", { model: "m", fromUsage: fromAnthropicUsage }), /there are "stub" and "messages-api"/);
});

test("the command line needs every limit, and checks each value", () => {
  const base = ["run", "--tasks", "t", "--out", "o", "--agent", "stub", "--model", "m", "--budget-usd", "2", "--context-tokens", "1000"];
  const { options } = parseArguments([...base, "--runs", "3", "--sides", "field-ledger", "--trial"]);
  assert.equal(options.runs, 3);
  assert.deepEqual(options.sides, ["field-ledger"]);
  assert.equal(options.trial, true);
  assert.throws(() => parseArguments(base.slice(0, -2)), /--context-tokens/);
  assert.throws(() => parseArguments([...base, "--budget-usd", "0"]), /valid number/);
  assert.throws(() => parseArguments([...base, "--runs", "1.5"]), /valid number/);
  assert.throws(() => parseArguments([...base, "--sides", "dashboard"]), /unknown sides/);
  const claude = base.map((value) => (value === "stub" ? "claude" : value));
  assert.throws(() => parseArguments([...claude, "--stub-patches", "p.json"]), /stub agent/);
  assert.throws(() => parseArguments([...base, "--fast"]), /unknown argument/);
  assert.deepEqual(parseArguments(["report", "--out", "o"]).command, "report");
  // No seed or resample count by default: a pass uses the fixed ones.
  assert.equal(options.seed, undefined);
  assert.equal(options.resamples, undefined);
  assert.equal(parseArguments([...base, "--listener-baseline", "host.json"]).options.listenerBaseline, "host.json");
  // The provider's usage total for the pass's key is known after the pass, so `report` takes it.
  assert.equal(parseArguments(["report", "--out", "o", "--provider-usage", "usage.json"]).options.providerUsage, "usage.json");
  assert.throws(() => parseArguments([...base, "--provider-usage", "usage.json"]), /report/);
});

test("--keep is refused for a sealed set, which keeps no agent work or hidden results on disk", () => {
  assert.throws(() => checkSealedOptions({ sealed: true }, { keep: true }), /refused for a sealed set/);
  assert.doesNotThrow(() => checkSealedOptions({ sealed: true }, { keep: false }));
  assert.doesNotThrow(() => checkSealedOptions({ sealed: false }, { keep: true }));
});

test("a CI lane runs these tests and owns the runner's files", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "config/test-lanes.json"), "utf8"));
  const lane = manifest.lanes.find((entry) => entry.npmScript === "test:d8-runner");
  assert.ok(lane !== undefined);
  assert.ok(lane.groups.includes("harness"), "the harness group is the CI job");
  for (const file of [
    "scripts/benchmarks/d8-runner.mjs",
    "scripts/benchmarks/d8-agents.mjs",
    "scripts/benchmarks/d8-messages-agent.mjs",
    "scripts/benchmarks/d8-messages-agent.test.mjs",
    "scripts/benchmarks/d8-scenario-reporter.mjs",
    "scripts/benchmarks/d8-hidden-modules.mjs",
    "scripts/benchmarks/d8-draw.mjs",
    "scripts/benchmarks/d8-runner.test.mjs",
    "benchmarks/d8-prices.json",
    "tests/d8-runner/**",
    // The draw test recomputes the picks of the draw record table in this page.
    "docs/dx-benchmark.md",
  ]) {
    assert.ok(lane.paths.includes(file), file);
  }
});
