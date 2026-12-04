import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createAgent } from "./d8-agents.mjs";
import { digestTree, listTree, NETWORK_OFF_PROFILE } from "./d8-fixtures.mjs";
import {
  addedEscapes,
  agentEnv,
  agentProfile,
  bootstrap,
  buildReport,
  checkPrices,
  costOfCall,
  costOfRun,
  countEscapes,
  countScenarios,
  createMeter,
  createTools,
  DEFECTS,
  diffTrees,
  escapeScanPaths,
  fixtureRecordProblems,
  fromAnthropicUsage,
  generatedRouteFiles,
  gradeRun,
  haxeCode,
  loadTaskSet,
  median,
  mulberry32,
  nodeModulesProblems,
  parseArguments,
  parseNetstat,
  parseScenarioLines,
  playwrightScenarios,
  pointStats,
  PRICES_PATH,
  probeProblems,
  probeSandbox,
  protectedChanges,
  PROXY_VARIABLES,
  quantile,
  renderMarkdown,
  renderPrompt,
  resolveInside,
  targetChecks,
} from "./d8-runner.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PLACEHOLDERS = path.join(ROOT, "tests/d8-runner/placeholder-tasks");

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
  assert.throws(() => context.record({ ...call, model: "x" }), /this run uses m/);
  assert.throws(() => context.record({ ...call, output: -1 }), /output/);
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

test("hidden scenarios count by class; a missing scenario failed, and too many passes is a harness fault", () => {
  const declared = { behavior: 2, boundary: 2 };
  const lines = [
    '{"outcome":"pass","name":"lists todos","nesting":0}',
    "not json",
    '{"outcome":"pass","name":"[boundary] rejects a bad id","nesting":0}',
    '{"outcome":"fail","name":"[boundary] rejects a missing title","nesting":0}',
    '{"outcome":"maybe","name":"x"}',
  ].join("\n");
  const results = parseScenarioLines(lines);
  assert.equal(results.length, 3);
  assert.deepEqual(countScenarios(results, declared), { behavior: { passed: 1, total: 2 }, boundary: { passed: 1, total: 2 }, fault: false });
  assert.equal(countScenarios([...results, ...results, ...results], declared).fault, true);
  assert.deepEqual(countScenarios([], declared), { behavior: { passed: 0, total: 2 }, boundary: { passed: 0, total: 2 }, fault: false });
  const report = {
    suites: [
      {
        specs: [
          { title: "creates a todo", tags: [], tests: [{ status: "expected" }] },
          { title: "rejects a long title", tags: ["@boundary"], tests: [{ status: "unexpected" }] },
        ],
        suites: [{ specs: [{ title: "[boundary] bad param", tests: [{ status: "flaky" }] }] }],
      },
    ],
  };
  assert.deepEqual(playwrightScenarios(report), [
    { name: "creates a todo", outcome: "pass" },
    { name: "[boundary] rejects a long title", outcome: "fail" },
    { name: "[boundary] bad param", outcome: "pass" },
  ]);
});

test("the scenario reporter prints one line per test, and a skipped test, a todo, or a suite does not pass", (t) => {
  const folder = temporary(t);
  write(folder, {
    "scenarios.test.mjs": [
      'import { describe, test } from "node:test";',
      'test("passes", () => {});',
      'test("[boundary] fails", () => { throw new Error("no"); });',
      'test("skipped", { skip: true }, () => {});',
      'test("todo", { todo: true }, () => {});',
      'describe("group", () => { test("[boundary] nested passes", () => {}); });',
    ].join("\n"),
  });
  const result = spawnSync(
    process.execPath,
    ["--test", `--test-reporter=${path.join(ROOT, "scripts/benchmarks/d8-scenario-reporter.mjs")}`, "--test-reporter-destination=stdout", "scenarios.test.mjs"],
    { cwd: folder, encoding: "utf8", env: { PATH: process.env.PATH } },
  );
  const outcomes = Object.fromEntries(parseScenarioLines(result.stdout).map((line) => [line.name, line.outcome]));
  assert.deepEqual(outcomes, { passes: "pass", "[boundary] fails": "fail", skipped: "fail", todo: "fail", "[boundary] nested passes": "pass" });
  assert.deepEqual(countScenarios(parseScenarioLines(result.stdout), { behavior: 3, boundary: 2 }), {
    behavior: { passed: 1, total: 3 },
    boundary: { passed: 1, total: 2 },
    fault: false,
  });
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

const META = Object.freeze({
  taskSet: { kind: "sealed", tasks: 2, digest: "d".repeat(64) },
  agent: { name: "claude-api", model: "m" },
  prompt: { templateSha256: "p".repeat(64) },
  limits: { budgetUsd: 2, contextTokens: 200000, timeoutMinutes: 60 },
  runsPerCell: 1,
  specRetries: 0,
  prices: { date: "2026-12-03", source: "test", verified: true, verifiedOn: "2026-12-04", verifiedBy: "coordinator" },
  fixtures: { source: { commit: "c".repeat(40), clean: true }, freezeManifestSha256: "f".repeat(64), toolchain: { node: "20.19.3" } },
});

function reportRun(task, role, clean) {
  return {
    ...run(task, role, clean, 0.25),
    side: role === "nextjshx" ? "field-ledger" : "field-ledger-ts",
    run: 1,
    endReason: "done",
    escapes: { total: clean ? 0 : 1, byKind: clean ? {} : { any: 1 } },
    listeningBefore: [{ proto: "tcp4", address: "127.0.0.1", port: 5432 }],
  };
}

test("the report has intervals, costs by class, defect classes, and says why it is not a measurement", () => {
  const runs = [reportRun("T01", "nextjshx", true), reportRun("T01", "twin", true), reportRun("T02", "nextjshx", false), reportRun("T02", "twin", true)];
  const measured = buildReport(META, runs, { resamples: 200 });
  assert.equal(measured.measured, true);
  assert.deepEqual(measured.notMeasuredBecause, []);
  assert.equal(measured.totals.nextjshx.defects.build, 1);
  assert.deepEqual(measured.totals.nextjshx.escapes, { any: 1 });
  assert.equal(measured.totals.twin.cost.total, 0.5);
  const markdown = renderMarkdown(measured);
  for (const heading of ["## Results by side", "## D8 targets", "## Tokens and cost by class", "## Defect classes", "## Runs"]) {
    assert.ok(markdown.includes(heading), heading);
  }
  assert.match(markdown, /\| NextJsHx \| 2 \| 1 \| 50\.0% \(0\.0% to 100\.0%\)/);
  assert.match(markdown, /D8\(a\)/);
  assert.doesNotMatch(markdown, /Not a D8 measurement/);
  const trial = buildReport(
    { ...META, taskSet: { ...META.taskSet, kind: "placeholder" }, agent: { name: "stub", model: "m" }, prices: { ...META.prices, verified: false }, fixtures: { ...META.fixtures, source: { clean: false } } },
    [...runs, { ...reportRun("T02", "twin", false), defects: ["harness-fault"] }],
    { resamples: 50 },
  );
  assert.equal(trial.measured, false);
  assert.equal(trial.notMeasuredBecause.length, 5);
  assert.match(renderMarkdown(trial), /\*\*Not a D8 measurement\.\*\*[\s\S]*placeholders[\s\S]*stub[\s\S]*not verified[\s\S]*uncommitted[\s\S]*harness fault/);
  assert.match(renderMarkdown(trial), /\*\*unverified\*\*/);
  const open = buildReport({ ...META, taskSet: { ...META.taskSet, kind: "open" } }, runs, { resamples: 50 });
  assert.deepEqual(open.notMeasuredBecause, ["the open tasks are for development; D8 is measured on the sealed set"]);
});

test("the prompt is one template, and the task text goes in unchanged", () => {
  const prompt = renderPrompt("Use $& and $1 literally.\n");
  assert.match(prompt, /^You are working on the app in the current folder\./);
  assert.match(prompt, /Task:\nUse \$& and \$1 literally\.\n$/);
});

// ---------------------------------------------------------------------------
// Task sets and fixture records
// ---------------------------------------------------------------------------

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
          hidden: { runner: "node-test", files: ["one/hidden.test.mjs"], scenarios: { behavior: 1, boundary: 2 } },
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
  assert.throws(() => loadTaskSet(outside, { roots: [path.dirname(outside)], approved: [digest] }), /outside the repository/);
  // Any change to the sealed folder changes its digest.
  fs.writeFileSync(path.join(outside, "one/task.md"), "Changed.\n");
  assert.throws(() => loadTaskSet(outside, { roots: [ROOT], approved: [digest] }), /has no committed hash/);
});

test("a task set with a path out of its folder, no scenarios, or a wrong origin is refused", (t) => {
  const cases = [
    [{ text: "../task.md" }, /relative path inside the task set/],
    [{ text: "/etc/hosts" }, /relative path inside the task set/],
    [{ hidden: { runner: "node-test", files: ["one/hidden.test.mjs"], scenarios: { behavior: 0, boundary: 0 } } }, /at least one scenario/],
    [{ hidden: { runner: "mocha", files: [], scenarios: { behavior: 1, boundary: 0 } } }, /node-test/],
    [{ origin: "placeholder" }, /placeholder/],
    [{ pair: "dashboard" }, /pair/],
    [{ id: "Bad Id" }, /lower-case/],
    [{ text: "missing.md" }, /not a file/],
  ];
  for (const [extra, message] of cases) {
    const folder = temporary(t);
    sealedSet(folder, extra);
    const digest = digestTree(listTree(folder)).sha256;
    assert.throws(() => loadTaskSet(folder, { roots: [ROOT], approved: [digest] }), message, JSON.stringify(extra));
  }
});

test("the runner refuses a trial fixture record, another freeze manifest, and a freeze without a verdict", () => {
  const record = { schemaVersion: 2, source: { clean: true }, freezeManifestSha256: "a".repeat(64), fixtures: [{ name: "field-ledger" }] };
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
    GIT_DIR: "/repo/.git",
    ANTHROPIC_API_KEY: "secret",
    GITHUB_TOKEN: "secret",
    npm_lifecycle_event: "benchmark:d8:run",
    npm_config_cache: "/cache/npm",
    ...Object.fromEntries(PROXY_VARIABLES.map((name) => [name, "http://127.0.0.1:3128"])),
  };
  const env = agentEnv(parent, { roots: [ROOT], nodeBin: "/opt/node/bin", exists: () => true });
  assert.equal(env.PATH.split(path.delimiter)[0], "/opt/node/bin");
  assert.ok(!env.PATH.includes(ROOT));
  assert.equal(env.npm_config_cache, "/cache/npm");
  assert.equal(env.HOME, AGENT_HOME);
  for (const name of ["GIT_DIR", "ANTHROPIC_API_KEY", "GITHUB_TOKEN", "npm_lifecycle_event", ...PROXY_VARIABLES]) assert.ok(!(name in env), name);
  assert.ok(PROXY_VARIABLES.includes("https_proxy") && PROXY_VARIABLES.includes("NO_PROXY"));
});

test("the sandbox profile denies the network and the denied folders, and allows the agent's fixture last", () => {
  const profile = agentProfile({ appDir: "/runs/r1/fixtures/field-ledger", denied: ["/repo", "/tasks", "/runs"] });
  assert.ok(profile.startsWith(NETWORK_OFF_PROFILE));
  assert.ok(profile.includes('(deny file-read-data (subpath "/repo"))'));
  assert.ok(profile.includes('(deny file-write* (subpath "/runs"))'));
  assert.ok(profile.endsWith('(allow file-read-data (subpath "/runs/r1/fixtures/field-ledger"))(allow file-write* (subpath "/runs/r1/fixtures/field-ledger"))'));
  assert.throws(() => agentProfile({ appDir: '/a"b', denied: [] }), /quote/);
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
    appRead: "ok",
    appWrite: "ok",
    publicTcp: "EPERM",
    nameLookup: "ENOTFOUND",
    loopbackTcp: "ok",
  };
  assert.deepEqual(probeProblems(holds), []);
  assert.equal(probeProblems({ ...holds, deniedReads: [{ label: "repository", outcome: "ok" }] }).length, 1);
  assert.equal(probeProblems({ ...holds, deniedReads: [] }).length, 1);
  assert.equal(probeProblems({ ...holds, publicTcp: "timeout" }).length, 1);
  assert.equal(probeProblems({ ...holds, nameLookup: "resolved" }).length, 1);
  assert.equal(probeProblems({ ...holds, loopbackTcp: "EPERM" }).length, 1);
  assert.equal(probeProblems({ ...holds, appWrite: "EPERM" }).length, 1);
});

test("on macOS the real sandbox holds, and the probe catches a profile without the read denial", { skip: process.platform !== "darwin" || !fs.existsSync("/usr/bin/sandbox-exec") }, (t) => {
  const base = temporary(t);
  const app = path.join(base, "runs/r1/fixtures/app");
  const secret = path.join(base, "repo");
  write(app, { "package.json": "{}" });
  write(secret, { "package.json": "{}" });
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  const denied = [["repository", path.join(secret, "package.json")]];
  const profile = agentProfile({ appDir: app, denied: [secret, path.join(base, "runs")] });
  const result = probeSandbox({ profile, appDir: app, env, denied });
  assert.equal(result.publicTcp, "EPERM");
  assert.equal(result.loopbackTcp, "ok");
  assert.throws(() => probeSandbox({ profile: NETWORK_OFF_PROFILE, appDir: app, env, denied }), /reading the repository gave ok/);
});

test("on macOS the agent's shell runs in the sandbox, and the harness kills what it left running", { skip: process.platform !== "darwin" || !fs.existsSync("/usr/bin/sandbox-exec") }, async (t) => {
  const base = temporary(t);
  const app = path.join(base, "app");
  const secret = path.join(base, "repo");
  write(app, { "package.json": "{}" });
  write(secret, { "package.json": "{}" });
  const tools = createTools({ appDir: app, profile: agentProfile({ appDir: app, denied: [secret] }), env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  const read = await tools.shell(`cat package.json && cat ${secret}/package.json`);
  assert.equal(read.stdout, "{}");
  assert.match(read.stderr, /Operation not permitted/);
  const started = await tools.shell("sleep 30 >/dev/null 2>&1 & echo $!");
  const pid = Number(started.stdout.trim());
  assert.ok(Number.isInteger(pid) && pid > 0);
  assert.doesNotThrow(() => process.kill(pid, 0));
  tools.stopAll();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  await tools.writeFile("app/new.ts", "export {};\n");
  assert.equal(await tools.readFile("app/new.ts"), "export {};\n");
  await assert.rejects(tools.writeFile("../outside.ts", ""), /outside the app/);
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

function fakeSession(budgetUsd = 5) {
  const written = {};
  const commands = [];
  const meter = createMeter({ prices: PRICES, model: "m", budgetUsd, contextTokens: 1_000_000 });
  return {
    written,
    commands,
    session: {
      prompt: renderPrompt("Do it."),
      meter,
      tools: {
        shell: async (command) => {
          commands.push(command);
          return { exitCode: 0, signal: null, timedOut: false, stdout: "v20.19.3\n", stderr: "" };
        },
        writeFile: async (file, text) => {
          written[file] = text;
        },
      },
    },
  };
}

test("the stub agent writes its canned files, reports usage in the Messages API shape, and stops at the cap", async (t) => {
  const patches = path.join(temporary(t), "patches.json");
  fs.writeFileSync(patches, JSON.stringify({ "task-a": { "field-ledger-ts": { "app/api/x/route.ts": "export function GET() {}\n" } } }));
  const agent = createAgent("stub", { patchesFile: patches, model: "m", fromUsage: fromAnthropicUsage });
  const patched = fakeSession();
  assert.deepEqual(await agent.run(patched.session, { id: "task-a", side: "field-ledger-ts" }), { endReason: "done" });
  assert.deepEqual(Object.keys(patched.written), ["app/api/x/route.ts"]);
  assert.deepEqual(patched.commands, ["node --version"]);
  // Prompt, probe, one file, done: four priced calls, with cache writes and reads.
  assert.equal(patched.session.meter.calls.length, 4);
  assert.ok(patched.session.meter.calls[1].cacheRead > 0 && patched.session.meter.calls[0].cacheWrite > 0);
  const unchanged = fakeSession();
  assert.deepEqual(await agent.run(unchanged.session, { id: "task-b", side: "field-ledger" }), { endReason: "done" });
  assert.deepEqual(unchanged.written, {});
  const capped = fakeSession(0.000001);
  assert.deepEqual(await agent.run(capped.session, { id: "task-a", side: "field-ledger-ts" }), { endReason: "budget-cap" });
  assert.equal(capped.session.meter.calls.length, 1);
  // Same input, same usage.
  const again = fakeSession();
  await agent.run(again.session, { id: "task-a", side: "field-ledger-ts" });
  assert.deepEqual(again.session.meter.calls, patched.session.meter.calls);
});

test("only the stub agent exists until the owner chooses models and budget", () => {
  assert.throws(() => createAgent("claude-opus-5-5", { model: "m", fromUsage: fromAnthropicUsage }), /nxhx-fpo/);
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
});

test("a CI lane runs these tests and owns the runner's files", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "config/test-lanes.json"), "utf8"));
  const lane = manifest.lanes.find((entry) => entry.npmScript === "test:d8-runner");
  assert.ok(lane !== undefined);
  assert.ok(lane.groups.includes("harness"), "the harness group is the CI job");
  for (const file of [
    "scripts/benchmarks/d8-runner.mjs",
    "scripts/benchmarks/d8-agents.mjs",
    "scripts/benchmarks/d8-scenario-reporter.mjs",
    "scripts/benchmarks/d8-runner.test.mjs",
    "benchmarks/d8-prices.json",
    "tests/d8-runner/**",
  ]) {
    assert.ok(lane.paths.includes(file), file);
  }
});
