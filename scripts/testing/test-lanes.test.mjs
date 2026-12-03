import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ciReachedScripts,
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
  assert.deepEqual(
    [...idsFor("docs/getting-started.md")].sort(),
    ["docs.general", "loop.validate"],
  );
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

test("selection explains independent product surfaces", () => {
  const selection = selectLanes(manifest, ["src/nextjshx/route/RoutePatternParser.hx"]);
  const plan = planValue(manifest, selection);
  const route = plan.selected.find((lane) => lane.id === "route.patterns");
  assert.deepEqual(route.productSurfaces, ["haxe-generation"]);
  const fixture = plan.selected.find((lane) => lane.id === "fixture.stable.primary");
  assert(fixture.productSurfaces.includes("haxe-generation"));
  assert(fixture.productSurfaces.includes("package-cli"));
  assert(fixture.productSurfaces.includes("next-runtime"));
  assert(fixture.productSurfaces.includes("react-next-semantics"));
  assert(fixture.productSurfaces.includes("compatibility-matrices"));
});

test("human explanation includes surfaces for selected and omitted lanes", () => {
  const selection = selectLanes(manifest, ["docs/getting-started.md"]);
  const plan = planValue(manifest, selection);
  const lines = [];
  const original = console.log;
  console.log = (line) => lines.push(line);
  try {
    printPlan(plan);
  } finally {
    console.log = original;
  }
  const output = lines.join("\n");
  assert.match(output, /docs\.general[\s\S]*surfaces: repository-governance/);
  assert.match(output, /haxe\.positive: no changed path[\s\S]*surfaces: haxe-generation/);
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
  requireIds("tools/cli/src/generated-output-publisher.ts", [
    "cli.publication",
    "cli.all",
    "fixture.stable.primary",
    "cli.dev",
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
  requireIds("examples/showcase-ui/src/components/ui/button.tsx", [
    "showcase.ui",
    "showcase.landing",
    "showcase.blog",
    "showcase.commerce",
    "showcase.field-atlas",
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

test("surface scorecards cannot borrow an unknown lane", () => {
  const invalid = structuredClone(manifest);
  invalid.productSurfaces[0].laneIds.push("missing.surface.owner");
  assert.throws(
    () => validateManifestValue(invalid),
    /repository-governance references unknown lane missing\.surface\.owner/,
  );
});

test("surface scorecards cannot borrow a valid lane owned by another surface", () => {
  const invalid = structuredClone(manifest);
  invalid.productSurfaces.find((surface) => surface.id === "package-cli").laneIds.push("todo.e2e");
  assert.throws(
    () => validateManifestValue(invalid),
    /package-cli borrows todo\.e2e, but that lane does not name the surface as an owner/,
  );
});

test("example claims cannot exceed the evidence their declared lanes execute", () => {
  const invalid = structuredClone(manifest);
  invalid.examples.find((example) => example.id === "showcase-ui").advertisedEvidence.push("browser");
  assert.throws(
    () => validateManifestValue(invalid),
    /showcase-ui evidence owners must match exactly/,
  );
});

test("examples cannot borrow a valid lane owned by another application", () => {
  const invalid = structuredClone(manifest);
  invalid.examples.find((example) => example.id === "showcase-ui").laneIds.push("todo.e2e");
  assert.throws(
    () => validateManifestValue(invalid),
    /showcase-ui borrows todo\.e2e, but that lane does not name the example as an owner/,
  );
});

test("surface scorecards cannot require evidence their lanes do not provide", () => {
  const invalid = structuredClone(manifest);
  invalid.productSurfaces
    .find((surface) => surface.id === "repository-governance")
    .requiredEvidence.push("browser");
  assert.throws(
    () => validateManifestValue(invalid),
    /repository-governance evidence owners must match exactly/,
  );
});

test("schema v1 manifests are rejected after scorecards became required", () => {
  const invalid = structuredClone(manifest);
  invalid.schemaVersion = 1;
  assert.throws(
    () => validateManifestValue(invalid),
    /test-lane manifest violates its schema: \/schemaVersion must be equal to constant/,
  );
});

test("tested profiles require a real lane and support-cell owner", () => {
  const invalid = structuredClone(manifest);
  const surface = invalid.productSurfaces.find((candidate) => candidate.id === "package-cli");
  surface.supportedProfiles.push("invented/profile");
  surface.testedProfiles.push("invented/profile");
  surface.profileOwners.push({profile: "invented/profile", laneIds: ["cli.all"]});
  assert.throws(
    () => validateManifestValue(invalid),
    /package-cli assigns profile invented\/profile to cli\.all, which does not execute that cell/,
  );
});

test("last clean proof is null or a closed content-addressed receipt", () => {
  const invalid = structuredClone(manifest);
  invalid.productSurfaces[0].lastCleanProof = {green: true, claim: "trust me"};
  assert.throws(
    () => validateManifestValue(invalid),
    /test-lane manifest violates its schema/,
  );
});

test("every maintained workspace has one declared example tier", () => {
  const invalid = structuredClone(manifest);
  invalid.examples = invalid.examples.filter((example) => example.id !== "showcase-blog");
  for (const lane of invalid.lanes) {
    lane.exampleIds = lane.exampleIds.filter((exampleId) => exampleId !== "showcase-blog");
  }
  assert.throws(
    () => validateManifestValue(invalid),
    /maintained workspace examples\/showcase-blog has no declared example tier/,
  );
});

test("compile-only examples cannot borrow build or browser claims", () => {
  const invalid = structuredClone(manifest);
  invalid.examples.find((example) => example.id === "showcase-landing").tier =
    "compile-only-snippet";
  assert.throws(
    () => validateManifestValue(invalid),
    /showcase-landing compile-only tier cannot advertise runtime evidence/,
  );
});

test("every lane runs in CI through the harness, a workflow command, or coveredBy", () => {
  assert.doesNotThrow(() => validateManifestValue(manifest, packageValue, workflow));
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
