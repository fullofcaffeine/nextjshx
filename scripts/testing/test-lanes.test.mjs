import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkLockedInstall,
  ciReachedScripts,
  compilePattern,
  installDrift,
  loadManifest,
  npmScriptReferences,
  planValue,
  printPlan,
  selectLanes,
  validateManifestValue,
  workflowRunCommands,
} from "./test-lanes.mjs";

const manifest = loadManifest();
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const packageValue = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const workflow = fs.readFileSync(path.join(ROOT, ".github/workflows/governance.yml"), "utf8");

function idsFor(changedPath) {
  return new Set(
    selectLanes(manifest, [changedPath]).selectedLanes.map(({ lane }) => lane.id),
  );
}

function requireIds(changedPath, expected) {
  const ids = idsFor(changedPath);
  for (const id of expected) {
    assert(ids.has(id), `${changedPath} did not select ${id}`);
  }
  return ids;
}

test("ordinary documentation uses the declared fast path", () => {
  // A CLI design page is prose too: editing it must not build the apps.
  for (const doc of ["docs/getting-started.md", "docs/generated-output-publication.md"]) {
    assert.deepEqual([...idsFor(doc)].sort(), ["docs.general", "loop.validate"], doc);
  }
});

test("route semantics select their focused and downstream owners", () => {
  requireIds("src/nextjshx/route/RoutePatternParser.hx", [
    "route.patterns",
    "page.layouts",
    "route.handlers",
    "route.hrefs",
    "fixture.stable.primary",
  ]);
});

// Child Git processes must read this checkout, not the repository or index
// that a Git hook names in GIT_DIR or GIT_INDEX_FILE.
const GIT_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
);

function trackedFiles(...roots) {
  const result = spawnSync("git", ["ls-files", "-z", "--", ...roots], {
    cwd: ROOT,
    encoding: "utf8",
    env: GIT_ENV,
  });
  assert.equal(result.status, 0, `git ls-files failed: ${result.stderr}`);
  return result.stdout.split("\0").filter(Boolean);
}

function owns(lane, file) {
  return lane.paths.some((pattern) => compilePattern(pattern).test(file));
}

// R3 and later lanes build an app; R0 to R2 lanes only check its source.
const BUILD_RINGS = new Set(["R3", "R4", "R5"]);

const exampleWorkspaces = (packageValue.workspaces ?? []).filter((workspace) =>
  workspace.startsWith("examples/"),
);
const isApp = (workspace) => fs.existsSync(path.join(ROOT, workspace, "nextjshx.config.json"));

// A maintained app is an example workspace with a NextJsHx config. Its text is
// the Haxe in every source root that it compiles (shared roots such as
// examples/showcase-ui/haxe included) and its package.json. Comment lines are
// left out, so a teaching comment that names an API is not a use.
const apps = exampleWorkspaces.filter(isApp).map((workspace) => {
  const configPath = path.join(ROOT, workspace, "nextjshx.config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const roots = config.haxe.sourceRoots.map((root) => path.posix.normalize(`${workspace}/${root}`));
  const haxe = trackedFiles(...roots).filter((file) => file.endsWith(".hx"));
  const text = [...haxe, `${workspace}/package.json`]
    .flatMap((file) => fs.readFileSync(path.join(ROOT, file), "utf8").split("\n"))
    .filter((line) => !/^\s*(?:\*|\/\/|\/\*)/.test(line))
    .join("\n");
  return { workspace, text };
});

// Library code that apps use: the lane that owns it, and the exact text that
// marks a use in an app. Each `@:next.page` gets a generated href() companion
// that calls RouteHrefMacro, so a page uses the route href code.
const CODE_USES = {
  "route.patterns": /@:next\.(?:page|layout|route|loading|error|notFound|default)\b/,
  "route.hrefs": /@:next\.page\b|\bnextjs\.(?:route|navigation)\./,
  "page.layouts": /@:next\.(?:page|layout)\b/,
  "metadata.segment": /\bnextjs\.raw\.metadata\.|\bSegment(?:Config|Runtime)\b/,
  "special.files": /@:next\.(?:loading|error|notFound|default)\b/,
  "next.components": /\bnextjs\.(?:raw\.)?(?:components|font)\./,
  "integration.dnd-kit": /\bnextjs\.(?:raw\.)?integrations\.dndkit\./,
  "integration.recharts": /\bnextjs\.(?:raw\.)?integrations\.recharts\./,
  // The app's build script runs runBuildCommand.
  "cli.commands": /\bnextjshx build\b/,
  // The app compiles the shared UI Haxe and imports the shared UI package.
  "showcase.ui": /"@nextjshx\/showcase-ui"/,
};

test("a change to code that apps use selects a build of every app that uses it", () => {
  // Library code: the framework, the CLI, and example workspaces that apps
  // share but that are not apps themselves, such as examples/showcase-ui.
  const shared = exampleWorkspaces.filter((workspace) => !isApp(workspace));
  const code = trackedFiles("src", "tools/cli/src", ...shared);
  const missing = new Map();
  for (const [id, signal] of Object.entries(CODE_USES)) {
    const lane = manifest.lanes.find((candidate) => candidate.id === id);
    assert(lane !== undefined, `unknown lane ${id}`);
    const users = apps.filter((app) => signal.test(app.text));
    assert(users.length > 0, `no app matches ${signal}, so the ${id} check proves nothing`);
    const owned = code.filter((file) => owns(lane, file));
    assert(owned.length > 0, `${id} owns no library code`);
    for (const file of owned) {
      const builds = selectLanes(manifest, [file])
        .selectedLanes.map((selected) => selected.lane)
        .filter((selected) => BUILD_RINGS.has(selected.ring));
      for (const { workspace } of users) {
        if (!builds.some((build) => owns(build, `${workspace}/nextjshx.config.json`))) {
          missing.set(`${id} -> ${workspace}`, file);
        }
      }
    }
  }
  assert.deepEqual(
    [...missing].map(([gap, file]) => `${gap} (e.g. ${file})`),
    [],
    "these library changes select no build of an app that uses the code",
  );
});

// An aggregate build covers the single builds that name it in `coveredBy`:
// showcases.all builds every showcase. A change that selects the aggregate
// must not also select a single build through a reverse dependency. The single
// build still runs when the change is inside that app.
test("no change builds a showcase twice", () => {
  const twice = new Map();
  for (const file of trackedFiles()) {
    const selection = selectLanes(manifest, [file]);
    if (selection.fullExpansion) {
      continue;
    }
    const ids = new Set(selection.selectedLanes.map(({ lane }) => lane.id));
    for (const { lane } of selection.selectedLanes) {
      if (BUILD_RINGS.has(lane.ring) && ids.has(lane.coveredBy) && !owns(lane, file)) {
        twice.set(`${lane.id} and ${lane.coveredBy}`, file);
      }
    }
  }
  assert.deepEqual([...twice].map(([pair, file]) => `${pair} (e.g. ${file})`), []);
});

// The offline check loads every tracked next.config with Node. A change to one
// must select that cheap check, not wait for CI or a Next build lane.
test("every tracked next.config selects the offline config check", () => {
  const configs = trackedFiles(":(glob)**/next.config.*");
  assert(configs.includes("examples/showcase-blog/next.config.mjs"), `found ${configs.join(", ")}`);
  for (const config of configs) {
    requireIds(config, ["next-config.offline"]);
  }
});

// Lanes that own all of `src/` only prove that the package compiles. Each route
// source file also needs the lane that tests what it does.
test("every route source file has a focused lane", () => {
  const files = trackedFiles("src/nextjshx/route", "src/nextjs/route");
  assert(files.length > 0, "found no route sources");
  const unowned = files.filter((file) => {
    const directory = `${path.posix.dirname(file)}/`;
    return !manifest.lanes.some((lane) =>
      lane.paths.some((pattern) => pattern.startsWith(directory) && compilePattern(pattern).test(file)),
    );
  });
  assert.deepEqual(unowned, []);
});

test("the plan explains why each lane was selected or omitted", () => {
  const selection = selectLanes(manifest, ["docs/getting-started.md"]);
  const plan = planValue(selection);
  assert.deepEqual(Object.keys(plan).sort(), [
    "changedPaths",
    "fullExpansion",
    "omitted",
    "schemaVersion",
    "selected",
    "unmatchedPaths",
  ]);
  const lines = [];
  const original = console.log;
  console.log = (line) => lines.push(line);
  try {
    printPlan(plan);
  } finally {
    console.log = original;
  }
  const output = lines.join("\n");
  assert.match(output, /docs\.general \(R0\)\n\s+because: docs\/getting-started\.md matches docs\/\*\*/);
  assert.match(output, /haxe\.positive: no changed path/);
});

test("pre-commit runs only the hook lanes of the changed paths", () => {
  const hookIds = (changedPath) =>
    planValue(selectLanes(manifest, [changedPath]), true)
      .selected.filter((lane) => lane.executeNow)
      .map((lane) => lane.id)
      .sort();
  assert.deepEqual(hookIds("docs/getting-started.md"), ["docs.general", "loop.validate"]);
  // A Haxe fixture selects haxe.positive, but that lane is slow, so pre-push
  // (smoke) and CI (harness) run it instead of pre-commit.
  const haxe = selectLanes(manifest, ["scripts/testing/haxe-fixtures.mjs"]);
  assert(haxe.selectedLanes.some(({ lane }) => lane.id === "haxe.positive"));
  assert(!hookIds("scripts/testing/haxe-fixtures.mjs").includes("haxe.positive"));
});

test("a cross-cutting change still expands, but pre-commit runs only the cheap hook lanes", () => {
  const plan = planValue(selectLanes(manifest, ["package.json"]), true);
  assert.equal(plan.fullExpansion, true);
  assert.equal(plan.selected.length, manifest.lanes.length);
  const executed = plan.selected.filter((lane) => lane.executeNow).map((lane) => lane.id);
  assert.deepEqual(executed, manifest.lanes.filter((lane) => lane.hook).map((lane) => lane.id));
  // These lanes take several seconds each; CI's harness runs all of them.
  const slow = [
    "haxe.positive",
    "adapter.plan",
    "route.patterns",
    "next.surface",
    "next.bindings",
    "snapshots",
    "compiler.gaps",
  ];
  for (const id of slow) {
    assert(!executed.includes(id), `${id} runs in pre-commit`);
  }
});

test("raw Next bindings select inventory, strict consumers, and the primary fixture", () => {
  requireIds("src/nextjs/raw/Navigation.hx", [
    "next.bindings",
    "next.core.navigation",
    "next.components",
    "next.server",
    "fixture.stable.primary",
  ]);
});

test("Client Component and Hook changes select React and browser owners", () => {
  requireIds("src/nextjshx/client/ReactHooksMacro.hx", [
    "client.components",
    "fixture.stable.primary",
    "example.mixed.full",
    "showcases.all",
    "todo.e2e",
  ]);
});

test("Server Function, cache, and codec changes select focused production evidence", () => {
  requireIds("src/nextjshx/server/ServerFunctionMacro.hx", [
    "server.functions",
    "fixture.stable.primary",
    "todo.e2e",
  ]);
  requireIds("src/nextjshx/cache/CacheFunctionMacro.hx", [
    "cache.boundaries",
    "fixture.stable.primary",
    "todo.e2e",
  ]);
  requireIds("src/nextjs/codec/FormDataDecoder.hx", [
    "codecs",
    "server.functions",
    "route.handlers",
    "todo.e2e",
  ]);
});

test("CLI publication and dev-loop changes expand beyond unit tests", () => {
  requireIds("tools/cli/src/publisher.ts", [
    "cli.publication",
    "cli.all",
    "fixture.stable.primary",
    "cli.dev",
    "todo.build",
    "todo.smoke",
    "showcases.all",
  ]);
  requireIds("tools/cli/src/dev.ts", [
    "cli.dev",
    "cli.all",
    "fixture.stable.primary",
  ]);
});

test("one showcase stays selectable and shared UI expands to every consumer", () => {
  requireIds("examples/showcase-blog/haxe/blog/app/HomePage.hx", [
    "showcases.source",
    "showcase.blog",
    "showcases.all",
  ]);
  // Every app depends on the shared UI; showcases.all builds all showcases.
  requireIds("examples/showcase-ui/src/components/ui/button.tsx", [
    "showcase.ui",
    "showcases.all",
    "example.mixed.full",
    "todo.build",
  ]);
});

test("Field Atlas and Todo have maintained owners", () => {
  requireIds("examples/showcase-field-atlas/haxe/field_atlas/app/HomePage.hx", [
    "showcases.source",
    "showcase.field-atlas",
    "showcases.all",
  ]);
  requireIds("examples/todoapp-next/haxe/todoapp/actions/TodoActions.hx", [
    "todo.source",
    "todo.build",
    "todo.smoke",
    "todo.e2e",
  ]);
});

test("shared styled-example development tooling selects every consumer", () => {
  requireIds("scripts/examples/dev-with-styles.mjs", [
    "cli.dev",
    "example.mixed.full",
    "todo.build",
    "todo.smoke",
    "todo.e2e",
    "showcases.all",
  ]);
});

test("the shared dev-server environment allowlist selects every consumer", () => {
  requireIds("scripts/testing/dev-server-env.mjs", [
    "benchmark.d8-fixtures",
    "benchmark.d8-runner",
    "todo.dev",
    "showcases.all",
  ]);
});

test("workflow, selector, support, and lock changes fail safe to full validation", () => {
  for (const changedPath of [
    ".github/workflows/governance.yml",
    "config/test-lanes.json",
    "support_matrix.json",
    "package-lock.json",
    "tools/cli/package.json",
  ]) {
    const selection = selectLanes(manifest, [changedPath]);
    assert.equal(selection.fullExpansion, true, `${changedPath} did not expand fully`);
    assert.equal(
      selection.selectedLanes.length,
      manifest.lanes.length,
      `${changedPath} omitted a lane during full expansion`,
    );
  }
});

test("unowned paths fail safe instead of selecting nothing", () => {
  const selection = selectLanes(manifest, ["new/unowned-contract.bin"]);
  assert.deepEqual(selection.unmatched, ["new/unowned-contract.bin"]);
  assert.equal(selection.fullExpansion, true);
  assert.equal(selection.selectedLanes.length, manifest.lanes.length);
});

test("manifest validation rejects a stale reverse dependency", () => {
  const invalid = structuredClone(manifest);
  invalid.lanes[0].reverseDependencies.push("missing.lane");
  assert.throws(
    () => validateManifestValue(invalid),
    /references unknown reverse dependency missing\.lane/,
  );
});

test("older manifest schema versions are rejected", () => {
  const invalid = structuredClone(manifest);
  invalid.schemaVersion = 2;
  assert.throws(
    () => validateManifestValue(invalid),
    /test-lane manifest violates its schema: \/schemaVersion must be equal to constant/,
  );
});

test("the removed scorecard and observation fields are refused", () => {
  const withTopLevel = structuredClone(manifest);
  withTopLevel.selectionMode = "observation";
  assert.throws(() => validateManifestValue(withTopLevel), /must NOT have additional properties/);
  for (const field of ["claimStatus", "quarantine", "surfaceIds", "exampleIds", "evidence"]) {
    const withLaneField = structuredClone(manifest);
    withLaneField.lanes[0][field] = null;
    assert.throws(() => validateManifestValue(withLaneField), /must NOT have additional properties/, field);
  }
});

test("every maintained workspace has a test-lane owner", () => {
  const invalid = structuredClone(manifest);
  for (const lane of invalid.lanes) {
    const kept = lane.paths.filter((pattern) => !pattern.startsWith("examples/showcase-blog/"));
    lane.paths = kept.length > 0 ? kept : ["unused/placeholder"];
  }
  assert.throws(
    () => validateManifestValue(invalid),
    /maintained workspace examples\/showcase-blog has no test-lane owner/,
  );
});

test("every lane runs in CI through the harness, a workflow command, or coveredBy", () => {
  assert.doesNotThrow(() => validateManifestValue(manifest, packageValue, workflow));
});

// The security checker pins the exact body of every root script that CI
// reaches, because the coverage rule above trusts those names. This test ties
// its PINNED_SCRIPTS list to the same reader.
test("every root script that CI reaches has an exact pin in the security checker", () => {
  const listPins =
    "import json, sys; sys.path.insert(0, sys.argv[1]); import check_security_tooling as c; " +
    "print(json.dumps([name for name, _ in c.PINNED_SCRIPTS]))";
  const result = spawnSync("python3", ["-I", "-B", "-c", listPins, path.join(ROOT, "scripts/ci")], {
    encoding: "utf8",
  });
  // Without python3, spawnSync sets error and no stderr.
  assert.equal(
    result.status,
    0,
    `cannot list the security checker's pins: ${result.error?.message ?? result.stderr}`,
  );
  const pinned = new Set(JSON.parse(result.stdout));
  const reached = [...ciReachedScripts(packageValue.scripts, workflow)];
  assert(reached.length > 0, "the workflow reader found no CI-reached scripts");
  assert.deepEqual(
    reached.filter((name) => !pinned.has(name)).sort(),
    [],
    "CI reaches these root scripts, but PINNED_SCRIPTS in scripts/ci/check_security_tooling.py does not pin them",
  );
});

test("a harness lane that leaves the harness without other CI coverage fails", () => {
  // tsconfig.strictness and diagnostics.inventory moved out of the security
  // checker in S2, and browser.bounded guards every harness browser step.
  for (const laneId of ["tsconfig.strictness", "diagnostics.inventory", "browser.bounded"]) {
    const invalid = structuredClone(manifest);
    const lane = invalid.lanes.find((candidate) => candidate.id === laneId);
    lane.groups = lane.groups.filter((group) => group !== "harness");
    assert.throws(
      () => validateManifestValue(invalid, packageValue, workflow),
      new RegExp(`test lanes run nowhere in CI: ${laneId.replaceAll(".", "\\.")}\\.`),
    );
  }
});

test("harness lanes are covered only while CI runs the harness script", () => {
  const withoutHarness = workflow.replace("run: npm run test:harness\n", "run: echo skipped\n");
  assert.notEqual(withoutHarness, workflow);
  assert.throws(
    () => validateManifestValue(manifest, packageValue, withoutHarness),
    /test lanes run nowhere in CI: .*browser\.bounded/,
  );
});

test("removing a workflow command leaves its lane uncovered", () => {
  const withoutMixed = workflow.replace(
    "run: npm run test:example:mixed-adoption\n",
    "run: echo skipped\n",
  );
  assert.notEqual(withoutMixed, workflow);
  assert.throws(
    () => validateManifestValue(manifest, packageValue, withoutMixed),
    /coveredBy example\.mixed\.full, but CI does not run example\.mixed\.full directly/,
  );
});

test("npm run compositions expand recursively, including matrix values", () => {
  const reached = ciReachedScripts(packageValue.scripts, workflow);
  for (const script of [
    "test:example:todoapp:build",
    "test:example:todoapp:e2e",
    "test:fixture:next-stable:webpack",
    "test:fixture:next-stable:primary",
    "test:fixture:next-stable:matrix",
  ]) {
    assert(reached.has(script), `CI does not reach ${script}`);
  }
  const synthetic = [
    "jobs:",
    "  build:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: npm run outer",
    "",
  ].join("\n");
  const scripts = {
    outer: "npm run middle && npm run mixed",
    middle: "npm run inner",
    inner: "node inner.mjs",
    // A body that is not only `npm run` parts reaches nothing beyond itself.
    mixed: "node first.mjs && npm run hidden",
    hidden: "node hidden.mjs",
    unrelated: "node unrelated.mjs",
  };
  assert.deepEqual(
    [...ciReachedScripts(scripts, synthetic)].sort(),
    ["inner", "middle", "mixed", "outer"],
  );
});

test("a script name that only starts with a covered name is a different script", () => {
  assert.deepEqual(npmScriptReferences("npm run test:loop:self-check"), ["test:loop:self-check"]);
  const lookAlike = workflow.replace(
    "run: npm run test:loop:self\n",
    "run: npm run test:loop:self-check\n",
  );
  assert.notEqual(lookAlike, workflow);
  const lookAlikePackage = structuredClone(packageValue);
  lookAlikePackage.scripts["test:loop:self-check"] = "node --version";
  assert.throws(
    () => validateManifestValue(manifest, lookAlikePackage, lookAlike),
    /test lanes run nowhere in CI: loop\.self\./,
  );
});

test("comments, other packages, and non-blocking steps do not count as CI coverage", () => {
  assert.deepEqual(npmScriptReferences("echo ok # npm run test:loop:self"), []);
  assert.deepEqual(
    npmScriptReferences("npm run test:config --workspace @nextjshx/cli-internal"),
    [],
  );
  assert.deepEqual(npmScriptReferences("npm --prefix other run test:loop:self"), []);
  assert.deepEqual(npmScriptReferences("npm test"), []);
  assert.deepEqual(npmScriptReferences("npm run -s lint"), []);
  const synthetic = [
    "jobs:",
    "  # - run: npm run commented-job",
    "  advisory:",
    "    runs-on: ubuntu-latest",
    "    continue-on-error: true",
    "    steps:",
    "      - run: npm run advisory-job",
    "  checks:",
    "    runs-on: ubuntu-24.04",
    "    strategy:",
    "      matrix:",
    "        tool:",
    "          - name: First",
    "            script: first",
    "          - name: Second",
    "            script: second",
    "    steps:",
    "      - name: Optional",
    "        continue-on-error: true",
    "        run: npm run optional-step",
    "      - name: Matrix",
    "        run: npm run ${{ matrix.tool.script }}",
    "      - name: Folded",
    "        run: >-",
    "          npm run folded",
    "          --if-present",
    "",
  ].join("\n");
  // The folded scalar is left out: the reader does not apply YAML folding.
  assert.deepEqual(workflowRunCommands(synthetic), ["npm run first", "npm run second"]);
});

test("coveredBy must name a lane that CI runs directly", () => {
  const unknown = structuredClone(manifest);
  unknown.lanes.find((lane) => lane.id === "cli.config").coveredBy = "missing.lane";
  assert.throws(
    () => validateManifestValue(unknown, packageValue, workflow),
    /cli\.config is coveredBy unknown lane missing\.lane/,
  );

  const chained = structuredClone(manifest);
  chained.lanes.find((lane) => lane.id === "todo.source").coveredBy = "cli.config";
  assert.throws(
    () => validateManifestValue(chained, packageValue, workflow),
    /todo\.source is coveredBy cli\.config, but CI does not run cli\.config directly/,
  );

  const stale = structuredClone(manifest);
  stale.lanes.find((lane) => lane.id === "loop.validate").coveredBy = "cli.all";
  assert.throws(
    () => validateManifestValue(stale, packageValue, workflow),
    /loop\.validate declares coveredBy cli\.all, but CI already runs it directly/,
  );

  const missing = structuredClone(manifest);
  delete missing.lanes.find((lane) => lane.id === "cli.config").coveredBy;
  assert.throws(
    () => validateManifestValue(missing, packageValue, workflow),
    /test lanes run nowhere in CI: cli\.config\./,
  );
});

// The workflow reader counts only exact whole-line commands in steps that it
// can read: each case below would otherwise let a lane look covered while CI
// could skip it, ignore its failure, or run something else. The cases come
// from the S4a and S4b review probes.
const MIXED_STEP =
  "      - name: Build and browser-test the mixed TypeScript and Haxe adoption example\n" +
  "        run: npm run test:example:mixed-adoption\n";
const MIXED_RUN = "run: npm run test:example:mixed-adoption\n";
const TODO_JOB = "    name: Todo app production Playwright E2E\n";
const HARNESS_STEP = "        run: npm run test:harness\n";
const MIXED_UNCOVERED = /test lanes run nowhere in CI: (?:[\w.-]+, )*example\.mixed\.full\b/;
const HARNESS_UNCOVERED = /test lanes run nowhere in CI: .*browser\.bounded/;

function edited(anchor, replacement, source = workflow) {
  assert(source.includes(anchor), `workflow no longer contains ${JSON.stringify(anchor)}`);
  return source.replace(anchor, replacement);
}

function requireUncovered(label, source, pattern) {
  assert.throws(
    () => validateManifestValue(manifest, packageValue, source),
    pattern,
    `${label} still counted as CI coverage`,
  );
}

test("conditional and non-blocking steps and jobs do not count as CI coverage", () => {
  const withStepKey = (line) =>
    edited(MIXED_STEP, MIXED_STEP.replace("        run:", `        ${line}\n        run:`));
  const withJobKey = (line) => edited(TODO_JOB, `${TODO_JOB}    ${line}\n`);
  const cases = {
    "step if: false": withStepKey("if: false"),
    "step if: schedule only": withStepKey("if: github.event_name == 'schedule'"),
    "step if: success() && false": withStepKey("if: ${{ success() && false }}"),
    "job if: false": withJobKey("if: false"),
    "job continue-on-error: true": withJobKey("continue-on-error: true"),
    "job continue-on-error: expression": withJobKey(
      "continue-on-error: ${{ github.event_name != 'push' }}",
    ),
    "step continue-on-error: True": withStepKey("continue-on-error: True"),
    "step continue-on-error: ${{ true }}": withStepKey("continue-on-error: ${{ true }}"),
    "step continue-on-error: true # note": withStepKey("continue-on-error: true # note"),
    "step continue-on-error after run": edited(
      MIXED_STEP,
      `${MIXED_STEP}        continue-on-error: true\n`,
    ),
    "step with an alias merge key": withStepKey("<<: *optional"),
    "job with an alias merge key": withJobKey("<<: *optional"),
    "job defaults": withJobKey("defaults:\n      run:\n        working-directory: tools/cli"),
    "workflow defaults": edited("\njobs:\n", "\ndefaults:\n  run:\n    shell: sh\n\njobs:\n"),
    "job that needs a conditional job": withJobKey("needs: [gated]").replace(
      "\n  todoapp-production-e2e:\n",
      "\n  gated:\n    if: false\n    runs-on: ubuntu-latest\n    steps:\n      - run: true\n\n" +
        "  todoapp-production-e2e:\n",
    ),
  };
  for (const [label, source] of Object.entries(cases)) {
    requireUncovered(label, source, MIXED_UNCOVERED);
  }
});

test("commands that run elsewhere, ignore failure, or never run do not count", () => {
  const runs = (body) => edited(MIXED_RUN, `run: ${body}\n`);
  const cases = {
    "working-directory": edited(
      MIXED_STEP,
      MIXED_STEP.replace("        run:", "        working-directory: examples/mixed-adoption\n        run:"),
    ),
    "|| true": runs("npm run test:example:mixed-adoption || true"),
    "|| fallback": runs("npm run test:example:mixed-adoption || echo failed"),
    "pipe without pipefail": runs("npm run test:example:mixed-adoption | tee mixed.log"),
    "echo npm run": runs("echo npm run test:example:mixed-adoption"),
    "shell if false": runs(
      "|\n          if false; then\n            npm run test:example:mixed-adoption\n          fi",
    ),
    heredoc: runs("|\n          cat <<'EOF'\n          npm run test:example:mixed-adoption\n          EOF"),
    "earlier && part of a non-final statement": runs(
      "|\n          npm run test:example:mixed-adoption && true\n          echo done",
    ),
    "after set +e": runs("|\n          set +e\n          npm run test:example:mixed-adoption"),
    "after cd": runs("|\n          cd examples\n          npm run test:example:mixed-adoption"),
    "extra arguments": runs("npm run test:example:mixed-adoption -- --project chromium"),
    "multi-line plain scalar": runs(
      "npm run test:example:mixed-adoption\n          -- --project chromium",
    ),
    "custom shell": edited(
      MIXED_STEP,
      MIXED_STEP.replace("        run:", "        shell: sh\n        run:"),
    ),
  };
  for (const [label, source] of Object.entries(cases)) {
    requireUncovered(label, source, MIXED_UNCOVERED);
  }
  // `npm test` in another directory runs another package's test script, which
  // must not cover the root `test` aggregate and, through it, the harness.
  const withoutMixed = edited(MIXED_STEP, "");
  requireUncovered(
    "working-directory",
    edited(HARNESS_STEP, "        working-directory: tools/cli\n        run: npm test\n", withoutMixed),
    HARNESS_UNCOVERED,
  );
  requireUncovered(
    "cd before npm test",
    edited(HARNESS_STEP, "        run: cd tools/cli && npm test\n", withoutMixed),
    HARNESS_UNCOVERED,
  );
  requireUncovered(
    "harness with a lane filter",
    edited(HARNESS_STEP, "        run: npm run test:harness -- --id snapshots\n"),
    HARNESS_UNCOVERED,
  );
});

test("a matrix with exclude entries does not expand matrix commands", () => {
  const excluded = edited(
    "          - name: webpack\n            script: test:fixture:next-stable:webpack\n",
    "          - name: webpack\n            script: test:fixture:next-stable:webpack\n" +
      "        exclude:\n          - bundler:\n              name: webpack\n" +
      "              script: test:fixture:next-stable:webpack\n",
  );
  requireUncovered("matrix exclude", excluded, /run nowhere in CI: .*fixture\.stable\.matrix/);
  // A field expands only from the matrix key that the expression names.
  const commands = workflowRunCommands(
    [
      "jobs:",
      "  build:",
      "    runs-on: ubuntu-latest",
      "    strategy:",
      "      matrix:",
      "        tool:",
      "          - name: First",
      "            script: first",
      "        other:",
      "          - script: other",
      "    steps:",
      "      - run: npm run ${{ matrix.tool.script }}",
      "",
    ].join("\n"),
  );
  assert.deepEqual(commands, ["npm run first"]);
});

test("equivalent spellings of a blocking command still count", () => {
  const withStepKey = (line) =>
    edited(MIXED_STEP, MIXED_STEP.replace("        run:", `        ${line}\n        run:`));
  const cases = {
    "quoted run": edited(MIXED_RUN, 'run: "npm run test:example:mixed-adoption"\n'),
    "single-quoted run": edited(MIXED_RUN, "run: 'npm run test:example:mixed-adoption'\n"),
    "block run": edited(
      MIXED_RUN,
      "run: |\n          npm run test:example:todoapp\n\n          npm run test:example:mixed-adoption\n",
    ),
    "run as the first key": edited(MIXED_STEP, "      - run: npm run test:example:mixed-adoption\n"),
    "if: always()": withStepKey("if: always()"),
    "continue-on-error: false": withStepKey("continue-on-error: false"),
    CRLF: workflow.replace(/\n/g, "\r\n"),
  };
  for (const [label, source] of Object.entries(cases)) {
    assert.doesNotThrow(() => validateManifestValue(manifest, packageValue, source), label);
  }
});

test("a command counts only when every line is exactly npm run <name>", () => {
  assert.deepEqual(npmScriptReferences("npm run a\n\n  npm run b  "), ["a", "b"]);
  assert.deepEqual(npmScriptReferences("\tnpm run a\t\n npm run b"), ["a", "b"]);
  assert.deepEqual(npmScriptReferences("npm run a && npm run b", "&&"), ["a", "b"]);
  // Shell text that bash may skip, ignore, or reinterpret counts for nothing,
  // including the probes that fooled the earlier shell tokenizer.
  for (const command of [
    "npm run a\ntrue",
    "set -e\nnpm run a",
    "# note\nnpm run a",
    "npm run a # note",
    "npm run a && true",
    "npm run a || true",
    "npm run a | cat",
    "npm run a > log.txt",
    "npm run a -- --flag",
    "npm run -s a",
    "npm run a --workspace other",
    "cd tools/cli\nnpm run a",
    'echo "Run \\"this\\":\nnpm run a\ndone"',
    "echo ${X:-a; npm run a; b}\ntrue",
    "echo $'a\\'; npm run a; '",
    "cat <<EOF\n  EOF\nnpm run a\nEOF",
    "hash -p /usr/bin/true npm\nnpm run a",
    "npm() { true; }\nnpm run a",
    "npm run ${{ inputs.script }}",
    "npm run a\r\ntrue",
    // Only spaces and tabs are blanks to bash; other whitespace stays.
    "\u00a0npm run a",
    "npm run a\u00a0",
    "npm run a\f",
    "\vnpm run a",
  ]) {
    assert.deepEqual(npmScriptReferences(command), [], command);
  }
  for (const body of ["npm run a; npm run b", "npm run a && npm run b || true", "node x.mjs && npm run a"]) {
    assert.deepEqual(npmScriptReferences(body, "&&"), [], body);
  }
});

test("quoted escapes, folded scalars, and other runners do not count", () => {
  const cases = {
    "double-quoted escape": edited(
      MIXED_RUN,
      'run: "echo \\"; npm run test:example:mixed-adoption; echo \\""\n',
    ),
    "single-quoted escape": edited(
      MIXED_RUN,
      "run: 'echo ''; npm run test:example:mixed-adoption; ''" + "'\n",
    ),
    "folded run": edited(MIXED_RUN, "run: >-\n          npm run\n          test:example:mixed-adoption\n"),
    "windows runner": edited(
      "    name: Todo app production Playwright E2E\n    runs-on: ubuntu-latest\n",
      "    name: Todo app production Playwright E2E\n    runs-on: windows-latest\n",
    ),
    "runner expression": edited(
      "    name: Todo app production Playwright E2E\n    runs-on: ubuntu-latest\n",
      "    name: Todo app production Playwright E2E\n    runs-on: ${{ matrix.os }}\n",
    ),
    "unknown needed job": edited(TODO_JOB, `${TODO_JOB}    needs: nope\n`),
  };
  for (const [label, source] of Object.entries(cases)) {
    requireUncovered(label, source, MIXED_UNCOVERED);
  }
});

// npm records the tree that it installed in node_modules/.package-lock.json.
// A merge or checkout that changes package-lock.json leaves node_modules as it
// was, and a lane then failed with "react installation drifted"
// (nxhx-s8y.1.9). The runner compares the two files before the first lane.
const LOCKED_TREE = {
  name: "demo",
  lockfileVersion: 3,
  packages: {
    "": { name: "demo", workspaces: ["app"] },
    app: { name: "demo-app", version: "1.0.0" },
    "node_modules/demo-app": { resolved: "app", link: true },
    "node_modules/react": {
      version: "9.8.7",
      resolved: "https://registry.npmjs.org/react/-/react-9.8.7.tgz",
      integrity: "sha512-locked",
      license: "MIT",
    },
    "node_modules/@next/swc-linux-x64-gnu": {
      version: "16.4.6",
      optional: true,
      os: ["linux"],
      cpu: ["x64"],
    },
  },
};

// What npm writes after an install on a platform that skips the Linux build.
function installedTree(locked = LOCKED_TREE) {
  const packages = structuredClone(locked.packages);
  delete packages[""];
  delete packages["node_modules/@next/swc-linux-x64-gnu"];
  return { name: locked.name, lockfileVersion: locked.lockfileVersion, packages };
}

function checkoutWith(locked, installed) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-install-"));
  fs.writeFileSync(path.join(root, "package-lock.json"), JSON.stringify(locked));
  if (installed !== undefined) {
    fs.mkdirSync(path.join(root, "node_modules"));
    fs.writeFileSync(path.join(root, "node_modules/.package-lock.json"), JSON.stringify(installed));
  }
  return root;
}

test("an install that matches package-lock.json passes without the optional packages of other platforms", () => {
  assert.deepEqual(installDrift(LOCKED_TREE, installedTree()), []);
  const root = checkoutWith(LOCKED_TREE, installedTree());
  try {
    assert.doesNotThrow(() => checkLockedInstall(root));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a lockfile change that npm ci has not installed fails first, in one line that says run npm ci", () => {
  const installed = installedTree();
  installed.packages["node_modules/react"] = {
    version: "9.7.0",
    resolved: "https://registry.npmjs.org/react/-/react-9.7.0.tgz",
    integrity: "sha512-old",
  };
  const root = checkoutWith(LOCKED_TREE, installed);
  try {
    assert.throws(
      () => checkLockedInstall(root),
      (error) => {
        assert.equal(
          error.message,
          "node_modules does not match package-lock.json: node_modules/react is 9.7.0 in node_modules " +
            "but 9.8.7 in package-lock.json. Run npm ci in this checkout, then try again.",
        );
        return true;
      },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("added, removed, relinked, and re-downloaded packages are differences too", () => {
  const locked = structuredClone(LOCKED_TREE);
  locked.packages["node_modules/zod"] = { version: "4.1.0", resolved: "https://example.test/zod.tgz", integrity: "sha512-z" };
  locked.packages["node_modules/demo-app"] = { resolved: "examples/app", link: true };
  const installed = installedTree();
  installed.packages["node_modules/left-pad"] = { version: "1.3.0" };
  installed.packages["node_modules/react"].integrity = "sha512-other";
  assert.deepEqual(installDrift(locked, installed), [
    "node_modules/demo-app is a link to app in node_modules but a link to examples/app in package-lock.json",
    "node_modules/react 9.8.7 has a different integrity in node_modules than in package-lock.json",
    "node_modules/zod 4.1.0 is in package-lock.json but not in node_modules",
    "node_modules/left-pad 1.3.0 is in node_modules but not in package-lock.json",
  ]);
  // A missing package that is not optional is a difference, even when the
  // lockfile names a platform for it.
  const required = structuredClone(LOCKED_TREE);
  delete required.packages["node_modules/@next/swc-linux-x64-gnu"].optional;
  assert.deepEqual(installDrift(required, installedTree()), [
    "node_modules/@next/swc-linux-x64-gnu 16.4.6 is in package-lock.json but not in node_modules",
  ]);
  const root = checkoutWith(locked, installed);
  try {
    assert.throws(() => checkLockedInstall(root), / \(and 3 more\)\. Run npm ci in this checkout, then try again\.$/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// A tool cache can create node_modules without an install.
test("a node_modules without npm's install record fails with the same advice", () => {
  const root = checkoutWith(LOCKED_TREE, undefined);
  fs.mkdirSync(path.join(root, "node_modules/.cache"), { recursive: true });
  try {
    assert.throws(
      () => checkLockedInstall(root),
      /^Error: node_modules\/\.package-lock\.json is missing, so the locked npm packages are not installed in this checkout\. Run npm ci, then try again\.$/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// With no node_modules at all, the runner must still start and give the same
// advice, not a stack trace about its own npm package (nxhx-s8y.1.107). The
// test copies the runner and the files that it reads into a temporary
// checkout without node_modules, so the real node_modules is never touched.
test("a checkout without node_modules gets the npm ci advice from every runner command", () => {
  // The real path, because the runner starts only when its own path matches.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-no-modules-")));
  const runner = path.join(root, "scripts/testing/test-lanes.mjs");
  try {
    for (const file of [
      "scripts/testing/test-lanes.mjs",
      "config/test-lanes.json",
      "schemas/test-lanes.schema.json",
      "package.json",
      "package-lock.json",
      ".github/workflows/governance.yml",
    ]) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, file), path.join(root, file));
    }
    // The proof needs a folder from which no ajv package can be found.
    assert.throws(
      () => createRequire(runner).resolve("ajv/dist/2020.js"),
      { code: "MODULE_NOT_FOUND" },
      `${os.tmpdir()} can reach an ajv package; set TMPDIR to a folder outside any node_modules tree`,
    );
    const env = { ...process.env };
    delete env.NODE_PATH;
    for (const args of [["smoke"], ["focused", "--id", "loop.validate"], ["validate"]]) {
      const result = spawnSync(process.execPath, [runner, ...args], { cwd: root, encoding: "utf8", env, timeout: 30_000 });
      assert.equal(
        result.stderr,
        "[test-loop] ERROR: node_modules/.package-lock.json is missing, so the locked npm packages are not " +
          "installed in this checkout. Run npm ci, then try again.\n",
        args.join(" "),
      );
      assert.equal(result.status, 1, args.join(" "));
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
