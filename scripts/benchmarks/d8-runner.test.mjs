import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
  BOOTSTRAP,
  buildReport,
  checkPrices,
  checkSealedOptions,
  costOfCall,
  costOfRun,
  countEscapes,
  countScenarios,
  createMeter,
  createTools,
  DEFECTS,
  diffTrees,
  escapeScanPaths,
  failedGrading,
  fixtureRecordProblems,
  fromAnthropicUsage,
  generatedRouteFiles,
  GRADING_FILES,
  gradeRun,
  gradingProfile,
  harnessFailureVerdict,
  haxeCode,
  loadTaskSet,
  median,
  missingRuns,
  mulberry32,
  nodeModulesProblems,
  notMeasuredBecause,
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
  readListenerBaseline,
  renderMarkdown,
  renderPrompt,
  resolveInside,
  runOrder,
  runsBeyondBaseline,
  targetChecks,
  unfrozenGradingFiles,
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
  listenerBaseline: { sha256: "b".repeat(64), listeners: [LISTENER] },
  runner: { files: {}, notFrozen: [] },
  prices: { date: "2026-12-03", source: "test", verified: true, verifiedOn: "2026-12-04", verifiedBy: "coordinator" },
  fixtures: { source: { commit: "c".repeat(40), clean: true }, freezeManifestSha256: "f".repeat(64), toolchain: { node: "20.19.3" } },
  finished: "2026-12-04T00:00:00.000Z",
});

function reportRun(task, role, clean) {
  return {
    ...run(task, role, clean, 0.25),
    side: role === "nextjshx" ? "field-ledger" : "field-ledger-ts",
    run: 1,
    order: 1,
    endReason: "done",
    escapes: { total: clean ? 0 : 1, byKind: clean ? {} : { any: 1 } },
    listeningBefore: [LISTENER],
  };
}

const FULL_PASS = Object.freeze([reportRun("T01", "nextjshx", true), reportRun("T01", "twin", true), reportRun("T02", "nextjshx", false), reportRun("T02", "twin", true)]);

test("a sealed report that meets every condition is a measurement, and holds totals and defect classes only", () => {
  const measured = buildReport(META, [...FULL_PASS]);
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
  for (const heading of ["## Results by side", "## D8 targets", "## Tokens and cost by class", "## Defect classes"]) assert.ok(markdown.includes(heading), heading);
  assert.doesNotMatch(markdown, /## Runs|T01|T02/);
  assert.match(markdown, /no run rows: it gives totals and defect classes only/);
  assert.match(markdown, /\| NextJsHx \| 2 \| 1 \| 50\.0% \(0\.0% to 100\.0%\)/);
  assert.doesNotMatch(markdown, /Not a D8 measurement/);
});

test("the report of an open or placeholder set has run rows, and says each reason why it is not a measurement", () => {
  const trial = buildReport(
    { ...META, taskSet: { ...META.taskSet, kind: "placeholder" }, agent: { name: "stub", model: "m" }, prices: { ...META.prices, verified: false }, fixtures: { ...META.fixtures, source: { clean: false } } },
    [...FULL_PASS, { ...reportRun("T02", "twin", false), defects: ["harness-fault"] }],
    { resamples: 50, seed: BOOTSTRAP.seed },
  );
  assert.equal(trial.measured, false);
  assert.equal(trial.runs.length, 5);
  const markdown = renderMarkdown(trial);
  assert.match(markdown, /\*\*Not a D8 measurement\.\*\*[\s\S]*placeholders[\s\S]*stub[\s\S]*not verified[\s\S]*uncommitted[\s\S]*harness fault[\s\S]*seed 1 and 10000 resamples, not seed 1 and 50/);
  assert.match(markdown, /\*\*unverified\*\*/);
  assert.match(markdown, /## Runs[\s\S]*\| T01 \| field-ledger \| 1 \| 1 \|/);
  const open = buildReport({ ...META, taskSet: { ...META.taskSet, kind: "open" } }, [...FULL_PASS]);
  assert.deepEqual(open.notMeasuredBecause, ["the open tasks are for development; D8 is measured on the sealed set"]);
});

test("a pass fails closed: one run of 60, one side, unknown listeners, an unfinished pass, unfrozen files, or another seed is not a measurement", () => {
  // The design reviewer's probe gave measured: true for this pass.
  const cells = Array.from({ length: 30 }, (_, at) => `T${String(at + 1).padStart(2, "0")}`).flatMap((task) => ["field-ledger", "field-ledger-ts"].map((side) => ({ task, side })));
  const listeners = Array.from({ length: 100 }, (_, at) => ({ proto: "tcp4", address: "127.0.0.1", port: 40000 + at }));
  const { finished, ...unfinished } = META;
  const probe = { ...unfinished, taskSet: { ...META.taskSet, tasks: 30 }, cells, runner: { files: {}, notFrozen: ["scripts/benchmarks/d8-runner.mjs"] } };
  const runs = [{ ...reportRun("T01", "nextjshx", true), listeningBefore: listeners }];
  const reasons = notMeasuredBecause(probe, runs, { seed: 7, resamples: 10_000 });
  assert.deepEqual(reasons, [
    "the pass did not finish",
    "59 of 60 expected runs are missing (a task, a side, or a run did not run)",
    "1 runs had reachable listeners that the recorded listener baseline does not list; the agent could reach them through loopback",
    "these runner files are not in the signed freeze manifest: scripts/benchmarks/d8-runner.mjs",
    "the bootstrap must use seed 1 and 10000 resamples, not seed 7 and 10000",
  ]);
  assert.equal(buildReport(probe, runs).measured, false);
  // Each condition alone is enough.
  const alone = (meta, passRuns = [...FULL_PASS]) => notMeasuredBecause(meta, passRuns).length;
  assert.equal(alone(META), 0);
  assert.equal(alone(unfinished), 1);
  assert.equal(alone({ ...META, listenerBaseline: null }), 1);
  assert.equal(alone({ ...META, runner: { files: {} } }), 1);
  assert.equal(alone({ ...META, cells: [] }), 1);
  assert.equal(alone({ ...META, bootstrap: { seed: 2, resamples: 10_000 } }), 1);
  assert.equal(alone(META, FULL_PASS.filter((entry) => entry.role === "nextjshx")), 1);
  assert.deepEqual(missingRuns(META, FULL_PASS.slice(1)), ["T01 field-ledger 1"]);
  assert.deepEqual(runsBeyondBaseline(FULL_PASS, null).length, 4);
  assert.deepEqual(runsBeyondBaseline(FULL_PASS, META.listenerBaseline), []);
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
  assert.deepEqual(GRADING_FILES, ["scripts/benchmarks/d8-runner.mjs", "scripts/benchmarks/d8-agents.mjs", "scripts/benchmarks/d8-scenario-reporter.mjs"]);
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
    [{ hidden: { runner: "node-test", files: ["one/hidden.test.mjs"], scenarios: { behavior: [], boundary: [] } } }, /at least one scenario/],
    [{ hidden: { runner: "node-test", files: ["one/hidden.test.mjs"], scenarios: { behavior: 1, boundary: 0 } } }, /test names/],
    [{ hidden: { runner: "node-test", files: ["one/hidden.test.mjs"], scenarios: { behavior: ["same"], boundary: ["same"] } } }, /names a test twice/],
    [{ hidden: { runner: "mocha", files: [], scenarios: { behavior: ["a"], boundary: [] } } }, /node-test/],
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

const MACOS_SANDBOX = { skip: process.platform !== "darwin" || !fs.existsSync("/usr/bin/sandbox-exec") };

test("on macOS the agent's shell runs in the sandbox, and closing the session kills its process groups and refuses every tool", MACOS_SANDBOX, async (t) => {
  const base = temporary(t);
  const app = path.join(base, "app");
  const secret = path.join(base, "repo");
  write(app, { "package.json": "{}" });
  write(secret, { "package.json": "{}" });
  const tools = createTools({ appDir: app, profile: agentProfile({ appDir: app, denied: [secret] }), env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  const read = await tools.shell(`cat package.json && cat ${secret}/package.json`);
  assert.equal(read.stdout, "{}");
  assert.match(read.stderr, /Operation not permitted/);
  await tools.writeFile("app/new.ts", "export {};\n");
  assert.equal(await tools.readFile("app/new.ts"), "export {};\n");
  await assert.rejects(tools.writeFile("../outside.ts", ""), /outside the app/);
  const started = await tools.shell("sleep 30 >/dev/null 2>&1 & echo $!");
  const pid = Number(started.stdout.trim());
  assert.ok(Number.isInteger(pid) && pid > 0);
  assert.doesNotThrow(() => process.kill(pid, 0));
  tools.close();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  // An agent that goes on after the time limit can no longer act.
  assert.throws(() => tools.shell("touch late.txt"), /session is over/);
  await assert.rejects(tools.writeFile("late.ts", ""), /session is over/);
  await assert.rejects(tools.readFile("package.json"), /session is over/);
  assert.ok(!fs.existsSync(path.join(app, "late.txt")));
});

test("on macOS the grading profile keeps the network off and the task set unwritable, and allows Unix sockets only in Chrome's folders", MACOS_SANDBOX, (t) => {
  const base = temporary(t);
  const tasks = path.join(base, "tasks");
  const pass = path.join(base, "pass");
  const app = path.join(pass, "run-1/app");
  const scratch = path.join(pass, "run-1/scratch");
  // Short names: a Unix socket path has at most 104 bytes on macOS.
  const chrome = path.join(base, "com.google.Chrome.a");
  for (const folder of [tasks, app, scratch, chrome]) fs.mkdirSync(folder, { recursive: true });
  const profile = gradingProfile({ denied: [tasks, pass], writable: [app, scratch], tempDir: base });
  const probe = `
const fs = require("node:fs"), net = require("node:net"), path = require("node:path");
const write = (file) => { try { fs.writeFileSync(file, "x"); return "ok"; } catch (error) { return error.code; } };
const listen = (file) => new Promise((resolve) => { const server = net.createServer(); server.on("error", (error) => resolve(error.code)); server.listen(file, () => { server.close(); resolve("ok"); }); });
const connect = () => new Promise((resolve) => { const socket = net.connect(443, "192.0.2.1"); socket.setTimeout(5000, () => { socket.destroy(); resolve("timeout"); }); socket.on("connect", () => { socket.destroy(); resolve("connected"); }); socket.on("error", (error) => resolve(error.code)); });
Promise.all([listen(${JSON.stringify(path.join(chrome, "s"))}), listen(${JSON.stringify(path.join(base, "s"))}), connect()]).then(([inside, outside, publicTcp]) =>
  console.log(JSON.stringify({ tasks: write(${JSON.stringify(path.join(tasks, "x"))}), otherRun: write(${JSON.stringify(path.join(pass, "x"))}), app: write(${JSON.stringify(path.join(app, "x"))}), scratch: write(${JSON.stringify(path.join(scratch, "x"))}), inside, outside, publicTcp })));
`;
  const result = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, process.execPath, "-e", probe], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(result.stdout), {
    tasks: "EPERM",
    otherRun: "EPERM",
    app: "ok",
    scratch: "ok",
    inside: "ok",
    outside: "EPERM",
    publicTcp: "EPERM",
  });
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
  // No seed or resample count by default: a pass uses the fixed ones.
  assert.equal(options.seed, undefined);
  assert.equal(options.resamples, undefined);
  assert.equal(parseArguments([...base, "--listener-baseline", "host.json"]).options.listenerBaseline, "host.json");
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
    "scripts/benchmarks/d8-scenario-reporter.mjs",
    "scripts/benchmarks/d8-runner.test.mjs",
    "benchmarks/d8-prices.json",
    "tests/d8-runner/**",
  ]) {
    assert.ok(lane.paths.includes(file), file);
  }
});
