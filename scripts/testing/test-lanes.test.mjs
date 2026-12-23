import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  acquireCheckoutLock,
  checkLockedInstall,
  ciReachedScripts,
  compilePattern,
  describeLeftoverProcesses,
  describeUndeclaredWrites,
  installDrift,
  laneOutcome,
  LEFTOVER_SETTLE_MS,
  loadManifest,
  lockWait,
  npmScriptReferences,
  planValue,
  prePushLanes,
  printPlan,
  pushedPaths,
  runProcess,
  selectLanes,
  startWriteCheck,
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
// marks a use in an app. An entry covers every library file of its lane, or,
// with `files`, only the lane's files that match one of those patterns, so
// that each file needs only the builds of the apps that use that file
// (nxhx-s8y.1.27). Each `@:next.page` gets a generated href() companion that
// calls RouteHrefMacro, so a page uses the route href code.
const CODE_USES = [
  { lane: "route.patterns", use: /@:next\.(?:page|layout|route|loading|error|notFound|default)\b/ },
  { lane: "route.hrefs", use: /@:next\.page\b|\bnextjs\.(?:route|navigation)\./ },
  { lane: "page.layouts", use: /@:next\.(?:page|layout)\b/ },
  // The apps name the metadata types. Only Field Ledger declares a segment
  // config, and no app names SegmentRuntime.
  {
    lane: "metadata.segment",
    files: ["src/nextjs/raw/metadata/**", "src/nextjs/app/MetadataProps.hx", "src/nextjs/app/PageMetadataProps.hx"],
    use: /\bnextjs\.raw\.metadata\.|\b(?:Page)?MetadataProps\b/,
  },
  { lane: "metadata.segment", files: ["src/nextjs/app/SegmentConfig.hx"], use: /\bSegmentConfig\b/ },
  { lane: "special.files", use: /@:next\.(?:loading|error|notFound|default)\b/ },
  { lane: "next.components", use: /\bnextjs\.(?:raw\.)?(?:components|font)\./ },
  { lane: "integration.dnd-kit", use: /\bnextjs\.(?:raw\.)?integrations\.dndkit\./ },
  { lane: "integration.recharts", use: /\bnextjs\.(?:raw\.)?integrations\.recharts\./ },
  // The shared UI uses cmdk, so every app that compiles the shared UI does.
  {
    lane: "integrations.runtime",
    files: ["src/nextjs/raw/integrations/cmdk/**"],
    use: /\bnextjs\.raw\.integrations\.cmdk\./,
  },
  {
    lane: "integrations.runtime",
    files: ["src/nextjs/integrations/nuqs/**", "src/nextjs/raw/integrations/nuqs/**"],
    use: /\bnextjs\.(?:raw\.)?integrations\.nuqs\./,
  },
  { lane: "codecs", use: /\bnextjs\.codec\./ },
  // AdapterPlanRegistry registers the environment of every route module
  // through this macro.
  {
    lane: "environment.boundaries",
    files: ["src/nextjshx/boundary/EnvironmentBoundaryMacro.hx"],
    use: /@:next\.(?:page|layout|route)\b/,
  },
  // PageLayoutMacro and SpecialFileMacro run the Suspense check for every
  // page, layout, and loading file.
  {
    lane: "cache.boundaries",
    files: ["src/nextjshx/app/SuspenseBoundaryCheck.hx"],
    use: /@:next\.(?:page|layout|loading)\b/,
  },
  {
    lane: "cache.boundaries",
    files: ["src/nextjshx/cache/**", "src/nextjs/cache/**", "src/nextjs/raw/cache/**", "src/nextjs/raw/Cache.hx"],
    use: /\bnextjs\.(?:raw\.)?cache\.|@:next\.cache\b/,
  },
  // Each app's build script runs nextjshx build, and the CLI first compiles
  // every file of tools/cli/src (tools/cli/tsconfig.runtime.json).
  { lane: "cli.all", files: ["tools/cli/src/**"], use: /\bnextjshx build\b/ },
  // The app compiles the shared UI Haxe and imports the shared UI package.
  { lane: "showcase.ui", use: /"@nextjshx\/showcase-ui"/ },
];

// Library code: the framework, the CLI, and example workspaces that apps
// share but that are not apps themselves, such as examples/showcase-ui.
const libraryCode = trackedFiles(
  "src",
  "tools/cli/src",
  ...exampleWorkspaces.filter((workspace) => !isApp(workspace)),
);

// A lane that runs no Haxe cannot build an app: todo.smoke and todo.e2e only
// test the build that todo.build left on disk. So they do not count as a build
// here, and a change that selects one of them must also select todo.build, or
// the lane would test a build made before the change (nxhx-s8y.1.113).
const READS_BUILD_OF = new Map([
  ["todo.smoke", "todo.build"],
  ["todo.e2e", "todo.build"],
]);

function buildsApp(lane) {
  return BUILD_RINGS.has(lane.ring) && lane.preparation.includes("haxe-libraries");
}

function appBuilds(changedPath) {
  return selectLanes(manifest, [changedPath])
    .selectedLanes.map((selected) => selected.lane)
    .filter(buildsApp);
}

test("every lane that only reads an app build names the lane that makes it", () => {
  const readers = manifest.lanes
    .filter((lane) => BUILD_RINGS.has(lane.ring) && !buildsApp(lane) && lane.paths.some((pattern) => pattern.startsWith("examples/")))
    .map((lane) => lane.id);
  assert.deepEqual(readers.sort(), [...READS_BUILD_OF.keys()].sort());
});

test("a library change that selects a lane that reads a build also selects that build", () => {
  const stale = new Map();
  for (const file of libraryCode) {
    const ids = idsFor(file);
    for (const [reader, builder] of READS_BUILD_OF) {
      if (ids.has(reader) && !ids.has(builder)) {
        stale.set(`${reader} without ${builder}`, [...(stale.get(`${reader} without ${builder}`) ?? []), file]);
      }
    }
  }
  assert.deepEqual(
    [...stale].map(([gap, files]) => `${gap}: ${files.length} file(s), e.g. ${files[0]}`),
    [],
    "these library changes would test a build made before the change",
  );
});

test("a change to code that apps use selects a build of every app that uses it", () => {
  const missing = new Map();
  for (const { lane: id, files, use } of CODE_USES) {
    const lane = manifest.lanes.find((candidate) => candidate.id === id);
    assert(lane !== undefined, `unknown lane ${id}`);
    const users = apps.filter((app) => use.test(app.text));
    assert(users.length > 0, `no app matches ${use}, so the ${id} check proves nothing`);
    const owned = libraryCode.filter(
      (file) => owns(lane, file) && (files === undefined || files.some((pattern) => compilePattern(pattern).test(file))),
    );
    assert(owned.length > 0, `${id} owns no library code${files === undefined ? "" : ` in ${files.join(", ")}`}`);
    for (const file of owned) {
      const builds = appBuilds(file);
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

// The other direction for the files that nxhx-s8y.1.27 found: a change builds
// only the apps that use the changed file.
test("a library file builds only the apps that use it", () => {
  const ids = (file) => appBuilds(file).map((lane) => lane.id).sort();
  // No app names SegmentRuntime, and the metadata fixture is no app.
  assert.deepEqual(ids("src/nextjs/app/SegmentRuntime.hx"), []);
  assert.deepEqual(ids("tests/metadata-segment/build-positive.hxml"), []);
  // Only Field Ledger declares a segment config.
  assert.deepEqual(ids("src/nextjs/app/SegmentConfig.hx"), ["todo.build"]);
  // Field Atlas is the only showcase that draws a Recharts chart, and Field
  // Ledger draws one too. The Field Ledger browser spec (todo.e2e) only reads
  // an existing build, so a Recharts change must also select todo.build, or
  // the spec could pass against a build made before the change
  // (nxhx-s8y.1.111).
  for (const file of ["src/nextjs/integrations/recharts/StackedBars.hx", "tests/recharts/build-positive.hxml"]) {
    assert.deepEqual(ids(file), ["showcase.field-atlas", "todo.build"], file);
  }
});

// A lane that names a `coveredBy` lane is left out when that lane is also
// selected, because the covering lane runs all of its checks: showcases.all
// builds every showcase, so a change inside one showcase builds it once. A
// hook lane stays when its covering lane is not a hook lane, because
// pre-commit runs only hook lanes.
test("no change selects a lane together with the lane that covers it", () => {
  const twice = new Map();
  for (const file of trackedFiles()) {
    const ids = new Set(selectLanes(manifest, [file]).selectedLanes.map(({ lane }) => lane.id));
    for (const lane of manifest.lanes) {
      const target = manifest.lanes.find((candidate) => candidate.id === lane.coveredBy);
      if (ids.has(lane.id) && ids.has(lane.coveredBy) && (target.hook || !lane.hook)) {
        twice.set(`${lane.id} and ${lane.coveredBy}`, file);
      }
    }
  }
  assert.deepEqual([...twice].map(([pair, file]) => `${pair} (e.g. ${file})`), []);
});

// The selector leaves a lane out on the word of `coveredBy`. So each pair that
// it can leave out must show, from the two lanes' commands, that the covering
// lane runs every check of the covered lane. A new pair needs a case here.
const cliScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "tools/cli/package.json"), "utf8")).scripts;
const showcasesScript = fs.readFileSync(path.join(ROOT, "scripts/examples/showcases.mjs"), "utf8");

function coverageEvidence(covered, covering) {
  const small = packageValue.scripts[covered.npmScript];
  const large = packageValue.scripts[covering.npmScript];
  // `verify <name>` runs verifyAll on that one showcase; `verify` runs it on all.
  if (
    large === "node scripts/examples/showcases.mjs verify" &&
    /^ [a-z-]+$/.test(small.slice(large.length)) &&
    small.startsWith(large) &&
    showcasesScript.includes(
      "requested === undefined\n        ? SHOWCASES\n        : SHOWCASES.filter((showcase) => showcase.name === requested);",
    )
  ) {
    return "the aggregate command for one showcase";
  }
  // verifyAll runs the shared UI check before it builds any showcase.
  if (
    large === "node scripts/examples/showcases.mjs verify" &&
    small === "node scripts/testing/showcase-ui.mjs" &&
    showcasesScript.includes(
      'async function verifyAll(showcases = SHOWCASES) {\n  await verifySourceContracts();\n  run(process.execPath, ["scripts/testing/showcase-ui.mjs"]);\n',
    )
  ) {
    return "the shared UI check that verifyAll runs first";
  }
  // A CLI test subset: the workspace test script runs every compiled test file.
  const subset = /^npm run (test:[a-z]+) --workspace @nextjshx\/cli-internal$/.exec(small)?.[1];
  const files = /^npm run build:test && node --test (.+)$/.exec(cliScripts[subset] ?? "")?.[1].split(" ");
  if (
    large === "npm test --workspace @nextjshx/cli-internal" &&
    cliScripts.test === "npm run build:test && node --test .tmp/test/*.test.js" &&
    files?.every((file) => /^\.tmp\/test\/[A-Za-z0-9-]+\.test\.js$/.test(file))
  ) {
    return `the CLI test files of ${subset}, which the full CLI test glob holds`;
  }
  return undefined;
}

test("each lane that the selector can leave out is provably covered", () => {
  const unproven = [];
  let proven = 0;
  for (const lane of manifest.lanes) {
    const target = manifest.lanes.find((candidate) => candidate.id === lane.coveredBy);
    if (target === undefined || (lane.hook && !target.hook)) {
      continue;
    }
    if (coverageEvidence(lane, target) === undefined) {
      unproven.push(`${lane.id} by ${target.id}`);
    } else {
      proven += 1;
    }
  }
  assert.deepEqual(unproven, []);
  assert(proven >= 9, `only ${proven} coveredBy pairs were checked`);
  // A look-alike command that does more than the aggregate is not covered.
  const blog = manifest.lanes.find((lane) => lane.id === "showcase.blog");
  const all = manifest.lanes.find((lane) => lane.id === "showcases.all");
  const original = packageValue.scripts[blog.npmScript];
  try {
    packageValue.scripts[blog.npmScript] = `${original} && node extra.mjs`;
    assert.equal(coverageEvidence(blog, all), undefined);
  } finally {
    packageValue.scripts[blog.npmScript] = original;
  }
});

// Lanes for the selector cases below: only the fields that selectLanes reads.
function syntheticLane(id, fields = {}) {
  return { id, owners: [id], paths: [`${id}/**`], reverseDependencies: [], hook: false, expansion: "none", alwaysRun: false, ...fields };
}

function selectedIds(lanes, changedPaths) {
  return selectLanes({ lanes }, changedPaths).selectedLanes.map(({ lane }) => lane.id);
}

test("the selector leaves out a lane whose covering lane it selects, and says why", () => {
  const lanes = [
    syntheticLane("one", { coveredBy: "all", reverseDependencies: ["after"] }),
    syntheticLane("all", { paths: ["one/**", "two/**"] }),
    syntheticLane("after"),
    syntheticLane("cheap", { coveredBy: "all", hook: true, paths: ["one/**"] }),
  ];
  // The covered lane's reverse dependencies still run: they are other checks.
  assert.deepEqual(selectedIds(lanes, ["one/page.hx"]), ["all", "after", "cheap"]);
  const omitted = selectLanes({ lanes }, ["one/page.hx"]).omittedLanes.map(({ lane, reason }) => [lane.id, reason]);
  assert.deepEqual(omitted, [["one", "covered: all is selected and runs every check of this lane (coveredBy)"]]);
  // Without the covering lane, the covered lane runs.
  assert.deepEqual(selectedIds(lanes.slice(0, 1).concat(lanes[2]), ["one/page.hx"]), ["one", "after"]);
  // A hook lane goes only when its covering lane is a hook lane too.
  lanes[1].hook = true;
  assert.deepEqual(selectedIds(lanes, ["one/page.hx"]), ["all", "after"]);
  // A covering lane that is itself covered covers nothing.
  lanes[1].coveredBy = "one";
  assert.deepEqual(selectedIds(lanes, ["one/page.hx"]), ["one", "all", "after", "cheap"]);
});

test("a path reverse dependency runs only for the paths that it names", () => {
  const lanes = [
    syntheticLane("library", {
      paths: ["library/**"],
      reverseDependencies: ["fixture"],
      pathReverseDependencies: [{ paths: ["library/used/**"], reverseDependencies: ["app"] }],
    }),
    syntheticLane("fixture"),
    syntheticLane("app", { reverseDependencies: ["browser"] }),
    syntheticLane("browser"),
    // An entry never widens ownership: this path is not the lane's.
    syntheticLane("other", { pathReverseDependencies: [{ paths: ["library/used/**"], reverseDependencies: ["app"] }] }),
  ];
  assert.deepEqual(selectedIds(lanes, ["library/unused/Tool.hx"]), ["library", "fixture"]);
  assert.deepEqual(selectedIds(lanes, ["library/used/Page.hx"]), ["library", "fixture", "app", "browser"]);
  const reasons = selectLanes({ lanes }, ["library/used/Page.hx"]).selectedLanes.find(({ lane }) => lane.id === "app").reasons;
  assert.deepEqual(reasons, ["reverse dependency of library for library/used/Page.hx"]);
});

test("manifest validation rejects an unknown path reverse dependency", () => {
  const invalid = structuredClone(manifest);
  invalid.lanes[0].pathReverseDependencies = [{ paths: ["config/test-lanes.json"], reverseDependencies: ["missing.lane"] }];
  assert.throws(() => validateManifestValue(invalid), /references unknown reverse dependency missing\.lane/);
  invalid.lanes[0].pathReverseDependencies = [{ paths: ["/absolute"], reverseDependencies: ["loop.self"] }];
  assert.throws(() => validateManifestValue(invalid), /unsafe test-lane path pattern "\/absolute"/);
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

// Lanes that own a whole source tree (package.shape, the diagnostics
// inventory, the D8 fixtures, the primary fixture) only prove that the package
// compiles. Each source file also needs a lane that tests what it does: one
// that owns it through a narrower pattern.
const WHOLE_TREE_PATTERNS = new Set(["src/**", "src/nextjshx/**", "src/nextjs/**"]);

function hasFocusedLane(file) {
  return manifest.lanes.some((lane) =>
    lane.paths.some((pattern) => !WHOLE_TREE_PATTERNS.has(pattern) && compilePattern(pattern).test(file)),
  );
}

test("every source file has a focused lane", () => {
  // A file in a new subfolder counts through the pattern of its parent
  // folder; the earlier rule wanted a pattern that starts with its own folder.
  assert(hasFocusedLane("src/nextjs/route/future/RouteFuture.hx"));
  assert(!hasFocusedLane("src/nextjs/unowned/Future.hx"));
  const files = trackedFiles("src");
  assert(files.length > 0, "found no sources");
  assert.deepEqual(files.filter((file) => !hasFocusedLane(file)), []);
});

// A pattern that matches no tracked file selects nothing, so it hides a
// renamed or deleted folder. Each exception names the file that it waits for.
const UNTRACKED_PATTERNS = new Map([
  ["benchmarks/d8-sealed-tasks.json", "the D8 runner reads the hashes of the approved sealed task sets here"],
]);

test("every lane path pattern matches a tracked file", () => {
  const files = trackedFiles();
  const stale = manifest.lanes.flatMap((lane) =>
    [...lane.paths, ...(lane.pathReverseDependencies ?? []).flatMap((entry) => entry.paths)]
      .filter((pattern) => !UNTRACKED_PATTERNS.has(pattern))
      .filter((pattern) => !files.some((file) => compilePattern(pattern).test(file)))
      .map((pattern) => `${lane.id}: ${pattern}`),
  );
  assert.deepEqual(stale, []);
  for (const pattern of UNTRACKED_PATTERNS.keys()) {
    assert(!files.includes(pattern), `${pattern} is tracked now; remove it from UNTRACKED_PATTERNS`);
  }
});

// docs/compatibility.md is generated from support_matrix.json, and its owner,
// support.matrix, expands to full validation.
const GENERATED_DOCS = new Set(["docs/compatibility.md"]);

// Docs pages are prose for people. A lane other than docs.general owns a page
// only when one of the lane's other files names the page, by its path under
// docs/ or by a folder that holds it: that file is the check that reads it.
// So editing prose builds no app (nxhx-s8y.1.27).
test("a docs page selects only the lanes whose checks read it", () => {
  const files = trackedFiles();
  const texts = new Map();
  const text = (file) => {
    if (!texts.has(file)) {
      texts.set(file, fs.readFileSync(path.join(ROOT, file), "utf8"));
    }
    return texts.get(file);
  };
  const problems = [];
  for (const page of trackedFiles("docs")) {
    const selection = selectLanes(manifest, [page]);
    if (selection.fullExpansion !== GENERATED_DOCS.has(page)) {
      problems.push(`${page} ${selection.fullExpansion ? "expands" : "does not expand"} to full validation`);
      continue;
    }
    if (selection.fullExpansion) {
      continue;
    }
    const relative = page.slice("docs/".length);
    const folders = relative.split("/").slice(0, -1).map((_, index, parts) => `docs/${parts.slice(0, index + 1).join("/")}`);
    for (const { lane, reasons } of selection.selectedLanes) {
      if (lane.id === "docs.general" || lane.alwaysRun) {
        continue;
      }
      if (!owns(lane, page)) {
        problems.push(`${page} selects ${lane.id}: ${reasons.join("; ")}`);
      } else if (
        !files.some(
          (file) => !file.startsWith("docs/") && owns(lane, file) && [relative, ...folders].some((name) => text(file).includes(name)),
        )
      ) {
        problems.push(`${lane.id} owns ${page}, but no other file of the lane names it`);
      }
    }
  }
  assert.deepEqual(problems, []);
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
  const selection = selectLanes(manifest, ["package.json"]);
  assertRunsEveryLane(selection, "package.json");
  const plan = planValue(selection, true);
  const executed = plan.selected.filter((lane) => lane.executeNow).map((lane) => lane.id);
  // The coveredBy rule never drops a hook lane for a lane that pre-commit skips.
  // A full expansion never selects an ownPathsOnly lane.
  assert.deepEqual(
    executed,
    manifest.lanes.filter((lane) => lane.hook && !lane.ownPathsOnly).map((lane) => lane.id),
  );
  assert(!executed.includes("security.beads-reader"), "a package.json change builds Beads in pre-commit");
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
    "todo.build",
    "todo.e2e",
  ]);
});

// todo.e2e tests the build that todo.build left, so each library change that
// selects it also selects todo.build (nxhx-s8y.1.113).
test("dnd-kit, nuqs, and server environment changes build Field Ledger before its browser spec", () => {
  for (const file of [
    "src/nextjs/integrations/dndkit/DndKit.hx",
    "src/nextjshx/integrations/dndkit/DndKitHookBindings.hx",
    "src/nextjs/integrations/nuqs/QueryState.hx",
    "src/nextjs/env/ServerEnvironment.hx",
  ]) {
    requireIds(file, ["todo.build", "todo.e2e"]);
  }
});

test("Server Function, cache, and codec changes select focused production evidence", () => {
  requireIds("src/nextjshx/server/ServerFunctionMacro.hx", [
    "server.functions",
    "fixture.stable.primary",
    "todo.build",
    "todo.e2e",
  ]);
  requireIds("src/nextjshx/cache/CacheFunctionMacro.hx", [
    "cache.boundaries",
    "fixture.stable.primary",
    "todo.build",
    "todo.e2e",
  ]);
  for (const file of ["src/nextjs/codec/FormDataDecoder.hx", "src/nextjshx/codec/DeriveMacro.hx"]) {
    requireIds(file, ["codecs", "server.functions", "route.handlers", "todo.e2e"]);
  }
});

test("CLI publication and dev-loop changes expand beyond unit tests", () => {
  // cli.all runs every CLI test, the publication tests too, so cli.publication
  // itself is left out; its reverse dependencies still run.
  const publisher = requireIds("tools/cli/src/publisher.ts", [
    "cli.all",
    "fixture.stable.primary",
    "cli.dev",
    "todo.build",
    "todo.smoke",
    "showcases.all",
  ]);
  assert(!publisher.has("cli.publication"), "cli.publication runs beside cli.all");
  requireIds("tools/cli/src/dev.ts", [
    "cli.dev",
    "cli.all",
    "fixture.stable.primary",
  ]);
});

test("a showcase page builds its showcase once, and shared UI expands to every consumer", () => {
  // showcases.all builds every showcase, so the single blog build is left
  // out; npm run test:focused -- --id showcase.blog still runs it alone.
  const blog = requireIds("examples/showcase-blog/haxe/blog/app/HomePage.hx", ["showcases.source", "showcases.all"]);
  assert(!blog.has("showcase.blog"), "showcase.blog runs beside showcases.all");
  // Every app depends on the shared UI; showcases.all builds all showcases and
  // runs the shared UI check of showcase.ui first.
  requireIds("examples/showcase-ui/src/components/ui/button.tsx", [
    "showcases.all",
    "example.mixed.full",
    "todo.build",
  ]);
});

test("Field Atlas and Todo have maintained owners", () => {
  requireIds("examples/showcase-field-atlas/haxe/field_atlas/app/HomePage.hx", ["showcases.source", "showcases.all"]);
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

// The Todo dev pass waits for hydration with loadHydratedRoutes from
// showcases.mjs (nxhx-s8y.1.117).
test("the shared hydration wait selects every pass that uses it", () => {
  requireIds("scripts/examples/showcases.mjs", ["showcases.unit", "showcases.all", "todo.dev"]);
});

// The runner names leftover processes with describeCommand, and the example
// scripts stop their servers with stopProcessTree (nxhx-s8y.1.130).
test("the shared process stop selects the runner and every script that stops a server with it", () => {
  requireIds("scripts/testing/process-tree.mjs", [
    "process.tree",
    "loop.self",
    "showcases.unit",
    "showcases.all",
    "todo.build",
    "todo.smoke",
    "todo.dev",
    "twin.commerce",
  ]);
  // Every script that imports it, so that a new user gets a lane here too.
  const users = trackedFiles("scripts").filter(
    (file) =>
      file.endsWith(".mjs") && /from "(?:\.\/|\.\.\/testing\/)process-tree\.mjs"/.test(fs.readFileSync(path.join(ROOT, file), "utf8")),
  );
  assert.deepEqual(users.sort(), [
    "scripts/examples/dev-with-styles.mjs",
    "scripts/examples/showcases.mjs",
    "scripts/examples/todoapp-next.mjs",
    "scripts/testing/process-tree.test.mjs",
    "scripts/testing/test-lanes.mjs",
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

// Full validation runs every lane, or the selected lane that covers it, apart
// from the ownPathsOnly lanes, which only their own paths select.
function assertRunsEveryLane(selection, label) {
  assert.equal(selection.fullExpansion, true, `${label} did not expand fully`);
  const ran = new Set(selection.selectedLanes.map(({ lane }) => lane.id));
  const skipped = manifest.lanes
    .filter((lane) => !lane.ownPathsOnly && !ran.has(lane.id) && !ran.has(lane.coveredBy))
    .map((lane) => lane.id);
  assert.deepEqual(skipped, [], `${label} omitted a lane during full expansion`);
  for (const { lane, reason } of selection.omittedLanes) {
    assert.equal(
      reason,
      lane.ownPathsOnly
        ? "only a change to one of its own paths selects this lane (ownPathsOnly), and none changed"
        : `covered: ${lane.coveredBy} is selected and runs every check of this lane (coveredBy)`,
      lane.id,
    );
  }
}

test("workflow, selector, support, and lock changes fail safe to full validation", () => {
  for (const changedPath of [
    ".github/workflows/governance.yml",
    "config/test-lanes.json",
    "support_matrix.json",
    "package-lock.json",
    "tools/cli/package.json",
  ]) {
    assertRunsEveryLane(selectLanes(manifest, [changedPath]), changedPath);
  }
});

test("unowned paths fail safe instead of selecting nothing", () => {
  const selection = selectLanes(manifest, ["new/unowned-contract.bin"]);
  assert.deepEqual(selection.unmatched, ["new/unowned-contract.bin"]);
  assertRunsEveryLane(selection, "new/unowned-contract.bin");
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
  // The nightly run reaches every script of a push run, and the scripts of
  // the nightly-only jobs.
  const reached = [...ciReachedScripts(packageValue.scripts, workflow, { nightly: true })];
  assert(reached.length > 0, "the workflow reader found no CI-reached scripts");
  assert(reached.includes("test:beads-reader:fresh-build"), "the nightly run does not reach the Beads reader lane");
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

// nxhx-s8y.1.128: security.beads-reader builds Beads with Go for minutes, so
// only the nightly run of CI runs it. A lane may run only there when it is in
// the nightly group but not in main, and only from a job whose if: is exactly
// the nightly condition.
const NIGHTLY_IF = "    if: github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'\n";
const BEADS_READER_RUN = "        run: npm run test:beads-reader:fresh-build\n";
const BEADS_READER_UNCOVERED = /test lanes run nowhere in CI: (?:[\w.-]+, )*security\.beads-reader\b/;

// Replaces the first `from` after the start of the beads-reader job.
function inBeadsReaderJob(from, to) {
  const start = workflow.indexOf("\n  beads-reader:\n");
  assert.notEqual(start, -1, "governance.yml has no beads-reader job");
  const at = workflow.indexOf(from, start);
  assert.notEqual(at, -1, `the beads-reader job has no ${JSON.stringify(from)}`);
  return workflow.slice(0, at) + to + workflow.slice(at + from.length);
}

test("a nightly-only lane is covered by a job with the exact nightly condition, and nothing else", () => {
  assert(!workflowRunCommands(workflow).includes(BEADS_READER_RUN.trim().slice("run: ".length)));
  assert(workflowRunCommands(workflow, { nightly: true }).includes("npm run test:beads-reader:fresh-build"));
  assert.doesNotThrow(() => validateManifestValue(manifest, packageValue, workflow));

  const workflows = {
    "schedule only": inBeadsReaderJob(NIGHTLY_IF, "    if: github.event_name == 'schedule'\n"),
    "job continue-on-error": inBeadsReaderJob(NIGHTLY_IF, `${NIGHTLY_IF}    continue-on-error: true\n`),
    "step-level nightly condition": inBeadsReaderJob(NIGHTLY_IF, "    if: false\n").replace(
      BEADS_READER_RUN,
      `        ${NIGHTLY_IF.trim()}\n${BEADS_READER_RUN}`,
    ),
    "command with || true": inBeadsReaderJob(BEADS_READER_RUN, BEADS_READER_RUN.replace("\n", " || true\n")),
  };
  for (const [label, source] of Object.entries(workflows)) {
    requireUncovered(label, source, BEADS_READER_UNCOVERED);
  }

  // A lane in main needs a job that runs on each push; a lane outside the
  // nightly group cannot use the nightly run either.
  for (const groups of [["main", "nightly", "release"], ["release"]]) {
    const changed = structuredClone(manifest);
    changed.lanes.find((lane) => lane.id === "security.beads-reader").groups = groups;
    assert.throws(
      () => validateManifestValue(changed, packageValue, workflow),
      BEADS_READER_UNCOVERED,
      groups.join(", "),
    );
  }
});

test("a change to the Beads reader, its tests, or its installer runs the fresh-build lane in pre-commit", () => {
  for (const changedPath of [
    "scripts/beads/reader/main.go",
    "scripts/ci/install-beads.sh",
    "scripts/security/beads-reader.test.mjs",
    "scripts/security/beads-reader-fresh-build.sh",
  ]) {
    const plan = planValue(selectLanes(manifest, [changedPath]), true);
    const lane = plan.selected.find((selected) => selected.id === "security.beads-reader");
    assert(lane?.executeNow, `${changedPath} does not run security.beads-reader in pre-commit`);
    assert(
      lane.reasons.some((reason) => reason.startsWith(`${changedPath} matches `)),
      `${changedPath} selects security.beads-reader only through full expansion: ${lane.reasons.join("; ")}`,
    );
  }
});

// Review of 1c86dc9 (nxhx-s8y.1.128): a full expansion selected
// security.beads-reader, so each cross-cutting commit built Beads with Go in
// pre-commit. An ownPathsOnly lane is selected only by its own paths.
test("only its own paths select an ownPathsOnly lane, never a full expansion", () => {
  for (const changedPath of [
    "package.json",
    ".github/workflows/governance.yml",
    "scripts/ci/check_security_tooling.py",
    "AGENTS.md",
    "unowned/new-surface.bin",
  ]) {
    const selection = selectLanes(manifest, [changedPath]);
    assert.equal(selection.fullExpansion, true, changedPath);
    assert(!idsFor(changedPath).has("security.beads-reader"), `${changedPath} selected security.beads-reader`);
  }
  // Its own path still selects it, also together with a full expansion, and
  // only for that path.
  const selection = selectLanes(manifest, ["package.json", "scripts/beads/reader/main.go"]);
  const lane = selection.selectedLanes.find(({ lane: candidate }) => candidate.id === "security.beads-reader");
  assert.deepEqual(lane?.reasons, ["scripts/beads/reader/main.go matches scripts/beads/reader/**"]);
});

test("manifest validation rejects an ownPathsOnly lane that runs always or that a reverse dependency selects", () => {
  const always = structuredClone(manifest);
  always.lanes.find((lane) => lane.id === "security.beads-reader").alwaysRun = true;
  assert.throws(() => validateManifestValue(always, packageValue, workflow), /security\.beads-reader sets both ownPathsOnly and alwaysRun/);

  const reverse = structuredClone(manifest);
  reverse.lanes.find((lane) => lane.id === "security.tooling").reverseDependencies.push("security.beads-reader");
  assert.throws(
    () => validateManifestValue(reverse, packageValue, workflow),
    /security\.tooling names security\.beads-reader as a reverse dependency, but only its own paths may select security\.beads-reader \(ownPathsOnly\)/,
  );

  const pathReverse = structuredClone(manifest);
  pathReverse.lanes.find((lane) => lane.id === "loop.validate").pathReverseDependencies = [
    { paths: ["package.json"], reverseDependencies: ["security.beads-reader"] },
  ];
  assert.throws(() => validateManifestValue(pathReverse, packageValue, workflow), /only its own paths may select security\.beads-reader/);
});

// Review of 1c86dc9 (nxhx-s8y.1.128): Git runs no pre-commit hook for a merge
// commit, so a reader change that arrives by a merge ran only in the nightly
// CI run. Pre-push runs the ownPathsOnly lanes that the pushed commits change.
const NO_OBJECT = "0".repeat(40);
// No Git setting of the caller, such as the GIT_INDEX_FILE of a pre-commit
// hook that runs this test, and no user configuration reaches the scratch
// repository.
const scratchGitEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: "1",
};

test("pre-push runs an ownPathsOnly lane when the pushed commits, a merge commit too, change its paths", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-pre-push-test-"));
  try {
    const run = (...args) => {
      const result = spawnSync("git", args, { cwd: repo, env: scratchGitEnv, encoding: "utf8" });
      assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
      return result.stdout.trim();
    };
    const commit = (file, message) => {
      fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      fs.writeFileSync(path.join(repo, file), `${message}\n`);
      run("add", file);
      run("commit", "-q", "-m", message);
      return run("rev-parse", "HEAD");
    };
    run("init", "-q");
    run("config", "user.email", "test@example.invalid");
    run("config", "user.name", "test");
    run("checkout", "-q", "-b", "main");
    const base = commit("docs/first.md", "base");
    run("checkout", "-q", "-b", "worker");
    commit("scripts/beads/reader/main.go", "reader change");
    run("checkout", "-q", "main");
    const unrelated = commit("docs/second.md", "unrelated");
    run("merge", "-q", "--no-ff", "-m", "merge the reader change", "worker");
    const merge = run("rev-parse", "HEAD");
    assert.equal(run("rev-list", "--parents", "-n", "1", merge).split(" ").length, 3, "the push holds a merge commit");

    const lanes = (refs) =>
      prePushLanes(manifest, pushedPaths(refs, { cwd: repo, env: scratchGitEnv })).map(({ lane }) => lane.id);
    const push = (local, remote, ref = "refs/heads/main") => `${ref} ${local} ${ref} ${remote}\n`;

    // Only the merge commit is pushed: its first parent is already remote.
    assert.deepEqual(pushedPaths(push(merge, unrelated), { cwd: repo, env: scratchGitEnv }), ["scripts/beads/reader/main.go"]);
    assert.deepEqual(lanes(push(merge, unrelated)), ["security.beads-reader"]);
    const [entry] = prePushLanes(manifest, ["scripts/beads/reader/main.go"]);
    assert.deepEqual(entry.reasons, [
      "the pushed commits change scripts/beads/reader/main.go, which matches scripts/beads/reader/**",
    ]);
    // An unrelated push runs no lane.
    assert.deepEqual(lanes(push(unrelated, base)), []);
    assert.deepEqual(lanes(push(merge, merge)), []);
    // A new branch is compared with origin/main.
    run("update-ref", "refs/remotes/origin/main", unrelated);
    assert.deepEqual(lanes(push(merge, NO_OBJECT, "refs/heads/topic")), ["security.beads-reader"]);
    run("update-ref", "refs/remotes/origin/main", merge);
    assert.deepEqual(lanes(push(merge, NO_OBJECT, "refs/heads/topic")), []);
    // So is a remote object that this checkout does not have.
    assert.deepEqual(lanes(push(merge, "f".repeat(40))), []);
    // A deleted ref changes nothing; several refs add up.
    assert.deepEqual(lanes(`(delete) ${NO_OBJECT} refs/heads/old ${merge}\n`), []);
    assert.deepEqual(lanes(push(unrelated, base) + push(merge, unrelated, "refs/heads/other")), ["security.beads-reader"]);
    // Without origin/main a new branch counts every file of its commit.
    run("update-ref", "-d", "refs/remotes/origin/main");
    assert.deepEqual(lanes(push(merge, NO_OBJECT, "refs/heads/topic")), ["security.beads-reader"]);
    assert.throws(() => pushedPaths("refs/heads/main only-three fields\n", { cwd: repo, env: scratchGitEnv }), /four fields/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("the pre-push command runs no lane for an unrelated push", () => {
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, env: scratchGitEnv, encoding: "utf8" }).stdout.trim();
  const started = Date.now();
  const result = spawnSync(process.execPath, [path.join(ROOT, "scripts/testing/test-lanes.mjs"), "pre-push"], {
    cwd: ROOT,
    env: scratchGitEnv,
    input: `refs/heads/main ${head} refs/heads/main ${head}\n`,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\[test-loop\] pre-push: the pushed commits change 0 path\(s\); no ownPathsOnly lane owns one/);
  assert(Date.now() - started < 20_000, "an unrelated push must keep pre-push fast");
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
      // The runner's own modules, which load no npm package.
      "scripts/testing/process-tree.mjs",
      "scripts/testing/bounded-browser.mjs",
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

// Each lane lists in mutatingRoots the paths that it writes. The runner checks
// the list: it reads the checkout before and after the lane and fails when a
// path outside the list was added, changed, or removed (nxhx-s8y.1.122).

function writeTree(root, files) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}

// A file that a lane rewrites is older than the lane. Some file systems keep
// a time in steps of a few milliseconds, so a test file gets an old time.
function age(root, ...files) {
  const past = new Date(Date.now() - 60_000);
  for (const file of files) {
    fs.utimesSync(path.join(root, file), past, past);
  }
}

function withCheckout(files, body) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-writes-"));
  try {
    writeTree(root, files);
    return body(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("the write check reports each path outside the lane's roots that the lane adds, changes, or removes", () => {
  withCheckout(
    {
      "docs/a.md": "old",
      "keep/file": "same",
      "keep/mode": "same",
      "src/b.hx": "class B {}",
      "tests/x/.tmp/old.txt": "old",
      "examples/showcase-blog/package.json": "{}",
    },
    (root) => {
      age(root, "docs/a.md", "keep/file", "keep/mode");
      const check = startWriteCheck(root, ["tests/x/.tmp", "examples/showcase-*/.next", "next-env.d.ts"]);
      // Outside the roots.
      fs.writeFileSync(path.join(root, "docs/a.md"), "new");
      fs.writeFileSync(path.join(root, "keep/file"), "SAME");
      fs.chmodSync(path.join(root, "keep/mode"), 0o755);
      fs.rmSync(path.join(root, "src/b.hx"));
      writeTree(root, { "new/deep/one.txt": "1", "new/deep/two.txt": "2" });
      // Inside the roots: a folder made again, a glob root, and a file root.
      fs.rmSync(path.join(root, "tests/x/.tmp"), { recursive: true });
      writeTree(root, {
        "tests/x/.tmp/fresh.txt": "fresh",
        "examples/showcase-blog/.next/server/page.js": "export {}",
        "next-env.d.ts": "/// <reference types=\"next\" />",
      });
      assert.deepEqual(check.finish(), [
        { change: "changed", path: "docs/a.md" },
        { change: "changed", path: "keep/file" },
        { change: "changed", path: "keep/mode" },
        { change: "added", path: "new" },
        { change: "removed", path: "src/b.hx" },
      ]);
    },
  );
});

test("a lane that writes only inside its roots passes the write check", () => {
  withCheckout({ "tests/x/.tmp/a": "a", "src/A.hx": "class A {}" }, (root) => {
    const check = startWriteCheck(root, ["tests/x/.tmp", "tests/x/out"]);
    fs.rmSync(path.join(root, "tests/x/.tmp"), { recursive: true });
    writeTree(root, { "tests/x/out/b": "b" });
    fs.rmSync(path.join(root, "tests/x/out"), { recursive: true });
    assert.deepEqual(check.finish(), []);
  });
});

test("the write check leaves out Git, Beads, agent folders, nested checkouts, and Finder files", () => {
  withCheckout(
    {
      ".git/HEAD": "ref: refs/heads/main\n",
      ".beads/last-touched": "a",
      ".claude/settings.json": "{}",
      ".caf/activity/.tail": "a",
      "vendor/other/.git": "gitdir: elsewhere\n",
      "vendor/other/file.txt": "a",
    },
    (root) => {
      const check = startWriteCheck(root, []);
      writeTree(root, {
        ".git/index": "changed",
        ".beads/last-touched": "b",
        ".beads/embeddeddolt/data": "row",
        ".claude/worktrees/agent-1/file.txt": "a",
        ".caf/activity/.tail": "b",
        ".caf/local/sessions/one.lease.json": "{}",
        "vendor/other/file.txt": "b",
        "vendor/other/new.txt": "c",
        "docs/.DS_Store": "finder",
      });
      fs.rmSync(path.join(root, "docs/.DS_Store"));
      writeTree(root, { ".DS_Store": "finder" });
      // The docs folder itself is new, so it is still reported.
      assert.deepEqual(check.finish(), [{ change: "added", path: "docs" }]);
    },
  );
  // A new worktree has no .caf folder until caf first runs in it.
  withCheckout({ "src/A.hx": "class A {}" }, (root) => {
    const check = startWriteCheck(root, []);
    writeTree(root, { ".caf/activity/.tail": "a" });
    assert.deepEqual(check.finish(), []);
  });
});

// The Beads scripts keep the pinned bd and the clean-scan record of the Beads
// secret scan in .cache, and `npm run beads:push` can write them from another
// terminal while a lane runs (nxhx-s8y.1.124).
test("the write check leaves out the Beads files in .cache, also when .cache is new, but reads the rest of .cache", () => {
  withCheckout({ ".cache/beads-gitleaks/clean-state-v1": "a", ".cache/beads-bin/bd": "bd", ".cache/other/x": "a" }, (root) => {
    age(root, ".cache/beads-gitleaks/clean-state-v1", ".cache/beads-bin/bd", ".cache/other/x");
    const check = startWriteCheck(root, []);
    writeTree(root, { ".cache/beads-gitleaks/clean-state-v1": "b", ".cache/beads-bin/bd": "a newer bd", ".cache/other/x": "b" });
    assert.deepEqual(check.finish(), [{ change: "changed", path: ".cache/other/x" }]);
  });
  withCheckout({ "src/A.hx": "class A {}" }, (root) => {
    const check = startWriteCheck(root, []);
    writeTree(root, { ".cache/beads-gitleaks/clean-state-v1": "a" });
    assert.deepEqual(check.finish(), []);
    writeTree(root, { ".cache/lane-cache/entry": "a" });
    assert.deepEqual(check.finish(), [{ change: "added", path: ".cache/lane-cache" }]);
  });
});

test("the write check reads node_modules caches and package folders, not every package file", () => {
  withCheckout(
    {
      "node_modules/.package-lock.json": "{\"packages\":{}}",
      "node_modules/pkg/index.js": "module.exports = 1;",
      "node_modules/@scope/pkg/index.js": "module.exports = 2;",
      "node_modules/.cache/keep.json": "{}",
      "examples/app/node_modules/.keep": "",
    },
    (root) => {
      age(root, "node_modules/.package-lock.json");
      const check = startWriteCheck(root, ["examples/app/node_modules"]);
      writeTree(root, {
        "node_modules/.package-lock.json": "{\"packages\":{\"a\":{}}}",
        "node_modules/.cache/babel/entry.json": "{}",
        "node_modules/new-pkg/index.js": "",
        "node_modules/@scope/other/index.js": "",
        // A new entry in a package folder changes that folder.
        "node_modules/pkg/added.js": "",
        // A lane that declares an example's node_modules may link packages there.
        "examples/app/node_modules/react/index.js": "",
      });
      assert.deepEqual(check.finish(), [
        { change: "added", path: "node_modules/.cache/babel" },
        { change: "changed", path: "node_modules/.package-lock.json" },
        { change: "added", path: "node_modules/@scope/other" },
        { change: "added", path: "node_modules/new-pkg" },
        { change: "changed", path: "node_modules/pkg" },
      ]);
    },
  );
});

test("a write check failure names the lane, each path, and the fix", () => {
  // Another lane lists cache and tools/cli/.tmp, so this lane probably writes them too.
  assert.equal(
    describeUndeclaredWrites(
      "demo.lane",
      [
        { change: "added", path: "cache" },
        { change: "changed", path: "tools/cli/.tmp/build.json" },
      ],
      ["cache", "tools/cli/.tmp"],
    ),
    "demo.lane changed 2 path(s) outside its mutatingRoots in config/test-lanes.json:\n" +
      "  added   cache\n" +
      "  changed tools/cli/.tmp/build.json\n" +
      "List each path, or a folder that holds it, in the lane's mutatingRoots, or stop the lane " +
      "from writing it. If another program changed a path while the lane ran, run the lane again.",
  );
  const many = Array.from({ length: 23 }, (_, index) => ({ change: "added", path: `f${String(index).padStart(2, "0")}` }));
  const lines = describeUndeclaredWrites("demo.lane", many, ["f*"]).split("\n");
  assert.equal(lines[0], "demo.lane changed 23 path(s) outside its mutatingRoots in config/test-lanes.json:");
  assert.equal(lines[20], "  added   f19");
  assert.equal(lines[21], "  ... and 3 more");
});

// The check cannot tell who wrote a path. A path that no lane lists may be an
// edit by a person, an editor, or an agent while the lane ran, or a write
// that the lane's list misses: the lane still fails, and the message says how
// to tell them apart (nxhx-s8y.1.124).
test("a write check failure marks each path that no lane lists, and says that another program may have changed it", () => {
  assert.equal(
    describeUndeclaredWrites(
      "demo.lane",
      [
        { change: "added", path: "cache" },
        { change: "changed", path: "docs/testing.md" },
        { change: "removed", path: "src/b.hx" },
      ],
      ["cache", "src/a.hx"],
    ),
    "demo.lane changed 3 path(s) outside its mutatingRoots in config/test-lanes.json:\n" +
      "  added   cache\n" +
      "  changed docs/testing.md  [no lane lists this path]\n" +
      "  removed src/b.hx  [no lane lists this path]\n" +
      "List each path, or a folder that holds it, in the lane's mutatingRoots, or stop the lane " +
      "from writing it. No lane lists 2 of these paths. Either the lane writes them, or a person, an editor, " +
      "or another program changed them while the lane ran, and the lane may have read a half-changed checkout. " +
      "Run the lane again when nothing else writes in this checkout: a path that comes back is the lane's. " +
      "In CI nothing else writes, so there the lane wrote them.",
  );
});

// While a runner command runs lanes, it holds one lock per checkout, so a
// second command in the same checkout waits (nxhx-s8y.1.122).

function lockFolder() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-lane-lock-"));
}

const RUNNER_URL = new URL("./test-lanes.mjs", import.meta.url).href;

test("the checkout lock lets one runner command run lanes at a time", async () => {
  const folder = lockFolder();
  const lockPath = path.join(folder, "lane.lock");
  try {
    const first = await acquireCheckoutLock({ lockPath, command: "demo first", waitSeconds: 1, inheritedToken: undefined });
    first.setLane("demo.lane");
    const notices = [];
    await assert.rejects(
      acquireCheckoutLock({
        lockPath,
        command: "demo second",
        waitSeconds: 0.3,
        pollMilliseconds: 20,
        inheritedToken: undefined,
        log: (line) => notices.push(line),
      }),
      (error) => {
        assert.match(
          error.message,
          new RegExp(
            `^another runner command still runs lanes in this checkout after 0\\.3s: pid ${process.pid} on .+ ` +
              `\\(demo first\\), since \\S+, running lane demo\\.lane since \\S+\\. Wait until it ends, stop it, ` +
              "or run this command in a second worktree\\. Lock: ",
          ),
        );
        return true;
      },
    );
    assert.equal(notices.length, 1);
    assert.match(notices[0], /^\[test-loop\] waiting: another runner command runs lanes in this checkout: pid /);
    first.release();
    assert(!fs.existsSync(lockPath), "release left the lock");
    const second = await acquireCheckoutLock({ lockPath, command: "demo second", waitSeconds: 1, inheritedToken: undefined });
    // A second release of the first holder must not remove the lock of the second.
    first.release();
    assert(fs.existsSync(lockPath), "an old holder removed the lock of the new one");
    second.release();
    assert.deepEqual(fs.readdirSync(folder), []);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("a runner command in another process waits for the lock and gets it when it is free", async () => {
  const folder = lockFolder();
  const lockPath = path.join(folder, "lane.lock");
  const holder = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { acquireCheckoutLock } from ${JSON.stringify(RUNNER_URL)};
       const lock = await acquireCheckoutLock({ lockPath: ${JSON.stringify(lockPath)}, command: "demo holder", waitSeconds: 5, inheritedToken: undefined });
       console.log("held");
       setTimeout(() => { lock.release(); }, 700);`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  try {
    await new Promise((resolve, reject) => {
      holder.stdout.on("data", (chunk) => chunk.toString().includes("held") && resolve());
      holder.once("exit", (code) => reject(new Error(`the holder exited with ${code} before it held the lock`)));
    });
    const notices = [];
    const started = Date.now();
    const lock = await acquireCheckoutLock({
      lockPath,
      command: "demo waiter",
      waitSeconds: 20,
      pollMilliseconds: 50,
      inheritedToken: undefined,
      log: (line) => notices.push(line),
    });
    assert(Date.now() - started >= 300, "the waiter did not wait for the holder");
    assert.equal(notices.length, 1);
    assert.match(notices[0], new RegExp(`pid ${holder.pid} on .+ \\(demo holder\\)`));
    lock.release();
  } finally {
    holder.kill();
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("a lock whose runner no longer runs is removed, but a lock of another host is kept", async () => {
  const folder = lockFolder();
  const lockPath = path.join(folder, "lane.lock");
  try {
    const gone = spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" });
    const pid = Number(gone.stdout.trim());
    const stale = { token: "stale", pid, host: os.hostname(), command: "demo crashed", startedAt: new Date().toISOString() };
    fs.writeFileSync(lockPath, JSON.stringify(stale));
    const notices = [];
    const lock = await acquireCheckoutLock({
      lockPath,
      command: "demo next",
      waitSeconds: 1,
      inheritedToken: undefined,
      log: (line) => notices.push(line),
    });
    assert.deepEqual(notices, [`[test-loop] removed the lane lock of pid ${pid}: that runner no longer runs`]);
    lock.release();

    fs.writeFileSync(lockPath, JSON.stringify({ ...stale, host: "another-host.invalid" }));
    await assert.rejects(
      acquireCheckoutLock({ lockPath, command: "demo next", waitSeconds: 0.2, pollMilliseconds: 20, inheritedToken: undefined, log: () => {} }),
      /still runs lanes in this checkout after 0\.2s: pid \d+ on another-host\.invalid \(demo crashed\)/,
    );
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

// A pid names a later process after the first one ends. The lock record holds
// the start time of its runner, so a lock whose pid now names another process
// is removed at once, not after the whole wait (nxhx-s8y.1.124). This test
// writes this process's own pid with another start time: that is what a
// stale record looks like when its pid is reused.
test("a lock whose pid now names a later process is removed, and a lock of the same process is kept", async (t) => {
  const folder = lockFolder();
  const lockPath = path.join(folder, "lane.lock");
  const waitBriefly = (log = () => {}) =>
    acquireCheckoutLock({ lockPath, command: "demo next", waitSeconds: 0.2, pollMilliseconds: 20, inheritedToken: undefined, log });
  try {
    const first = await acquireCheckoutLock({ lockPath, command: "demo first", waitSeconds: 1, inheritedToken: undefined });
    const record = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    first.release();
    // Linux reads the start time from /proc, so CI on Linux always runs the rest.
    if (record.startTime === null && process.platform !== "linux") {
      t.skip("this host reports no process start time, for example in a macOS sandbox that refuses ps");
      return;
    }
    assert.equal(typeof record.startTime, "string");
    assert.notEqual(record.startTime, "");

    fs.writeFileSync(lockPath, JSON.stringify(record));
    await assert.rejects(waitBriefly(), /still runs lanes in this checkout after 0\.2s: pid \d+ /);

    fs.writeFileSync(lockPath, JSON.stringify({ ...record, token: "reused", startTime: `${record.startTime} earlier` }));
    const notices = [];
    const next = await waitBriefly((line) => notices.push(line));
    assert.deepEqual(notices, [`[test-loop] removed the lane lock of pid ${process.pid}: that runner no longer runs`]);
    next.release();

    // A record without a start time, from a host that refuses ps or from
    // before start times, counts as live while its pid runs.
    const { startTime, ...withoutStartTime } = record;
    assert.equal(typeof startTime, "string");
    for (const old of [withoutStartTime, { ...withoutStartTime, startTime: null }]) {
      fs.writeFileSync(lockPath, JSON.stringify(old));
      await assert.rejects(waitBriefly(), /still runs lanes in this checkout/);
    }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

// A commit or a push must not hang for half an hour behind a runner command
// in another terminal. The hooks name themselves in NEXTJSHX_GIT_HOOK, and
// there the runner waits a minute (nxhx-s8y.1.124).
test("in a Git hook the runner waits only a minute for the lock, and the message names the holder and the hook", async () => {
  const longest = Math.max(...manifest.lanes.map((lane) => lane.timeoutSeconds));
  assert.deepEqual(lockWait(manifest, {}), { hook: undefined, seconds: longest });
  assert.deepEqual(lockWait(manifest, { NEXTJSHX_GIT_HOOK: "" }), { hook: undefined, seconds: longest });
  assert.deepEqual(lockWait(manifest, { NEXTJSHX_GIT_HOOK: "pre-commit" }), { hook: "pre-commit", seconds: 60 });
  assert.deepEqual(lockWait(manifest, { NEXTJSHX_GIT_HOOK: "pre-push" }), { hook: "pre-push", seconds: 60 });

  const folder = lockFolder();
  const lockPath = path.join(folder, "lane.lock");
  try {
    const holder = await acquireCheckoutLock({ lockPath, command: "test-lanes.mjs focused --id demo.lane", waitSeconds: 1, inheritedToken: undefined });
    holder.setLane("demo.lane");
    const notices = [];
    await assert.rejects(
      acquireCheckoutLock({
        lockPath,
        command: "test-lanes.mjs changed --staged --hook",
        waitSeconds: 0.2,
        hook: "pre-commit",
        pollMilliseconds: 20,
        inheritedToken: undefined,
        log: (line) => notices.push(line),
      }),
      (error) => {
        assert.match(
          error.message,
          new RegExp(
            `^another runner command still runs lanes in this checkout after 0\\.2s: pid ${process.pid} on .+ ` +
              "\\(test-lanes\\.mjs focused --id demo\\.lane\\), since \\S+, running lane demo\\.lane since \\S+\\. " +
              "The pre-commit hook waits only 0\\.2s\\. Try again when that command has ended, or stop it\\. Lock: ",
          ),
        );
        return true;
      },
    );
    assert.equal(notices.length, 1);
    assert.match(notices[0], /running lane demo\.lane since \S+\. .*The pre-commit hook waits up to 0\.2s; or stop that command\.$/);
    holder.release();
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }

  // Each hook names itself before it runs lanes.
  const hookText = (name) => fs.readFileSync(path.join(ROOT, "scripts/hooks", name), "utf8");
  for (const [name, runnerLine] of [
    ["pre-commit", 'node "$ROOT_DIR/scripts/testing/test-lanes.mjs" changed --staged --hook'],
    ["pre-push", 'npm --prefix "$ROOT_DIR" run test:smoke'],
  ]) {
    const text = hookText(name);
    const named = text.search(new RegExp(`^export NEXTJSHX_GIT_HOOK=${name}$`, "m"));
    assert(named !== -1, `${name} does not set NEXTJSHX_GIT_HOOK=${name}`);
    assert(named < text.indexOf(runnerLine), `${name} sets NEXTJSHX_GIT_HOOK only after it runs lanes`);
  }
});

test("a runner command that a lane of the lock holder starts does not wait for the holder", async () => {
  const folder = lockFolder();
  const lockPath = path.join(folder, "lane.lock");
  try {
    const outer = await acquireCheckoutLock({ lockPath, command: "demo outer", waitSeconds: 1, inheritedToken: undefined });
    const inner = await acquireCheckoutLock({ lockPath, command: "demo inner", waitSeconds: 0.2, inheritedToken: outer.token });
    assert.equal(inner.reentrant, true);
    inner.release();
    assert(fs.existsSync(lockPath), "the nested command released the holder's lock");
    // A token that names no current holder gives no access.
    await assert.rejects(
      acquireCheckoutLock({ lockPath, command: "demo other", waitSeconds: 0.2, pollMilliseconds: 20, inheritedToken: "old", log: () => {} }),
      /still runs lanes in this checkout/,
    );
    outer.release();
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

// A lane leaves a process behind when a process of its process group still
// runs after the lane's npm process exited. An example script that sent
// SIGKILL to `nextjshx dev` alone left its Haxe compiler server running for
// hours, also after runs that passed (nxhx-s8y.1.130).

/** A lane script that starts `node -e <child> <tag>`, writes its pid to `pidFile`, and then runs `after`. */
function laneThatStarts(pidFile, child, tag, after = "") {
  return [
    "-e",
    `const { spawn } = require("node:child_process");
     const child = spawn(process.execPath, ["-e", ${JSON.stringify(child)}, ${JSON.stringify(tag)}], { stdio: "ignore" });
     require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
     child.unref();
     ${after}`,
  ];
}

const STAYS = "setInterval(() => {}, 1000)";
const IGNORES_SIGTERM = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)";

/**
 * A lane script that starts a stand-in for `nextjshx dev` in a process group
 * of its own. The stand-in ignores SIGTERM and starts a stand-in for the Haxe
 * compiler; it writes both pids, as `{ dev, haxe }`, to the file that the
 * environment variable DEMO_PIDS names, so that the commands that the runner
 * prints hold no machine path. The lane then runs until its timeout.
 */
const LANE_WITH_OWN_GROUP_DEV = (() => {
  const dev =
    `const haxe = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(STAYS)}, "demo-haxe-server"], { stdio: "ignore" }); ` +
    'require("node:fs").writeFileSync(process.env.DEMO_PIDS, JSON.stringify({ dev: process.pid, haxe: haxe.pid })); ' +
    IGNORES_SIGTERM;
  return [
    "-e",
    `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(dev)}, "demo-own-group-dev"], { stdio: "ignore", detached: true }).unref();
     setInterval(() => {}, 1000);`,
  ];
})();

/** Waits until no process has `pid`: a killed process is gone once init has reaped it. */
async function assertGone(pid, label) {
  const deadline = Date.now() + 5_000;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === "ESRCH") {
        return;
      }
      throw error;
    }
    if (Date.now() > deadline) {
      process.kill(pid, "SIGKILL");
      assert.fail(`${label} still runs after the lane`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function withPidFile(body) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-leftover-"));
  return Promise.resolve(body(path.join(folder, "pid"))).finally(() => fs.rmSync(folder, { recursive: true, force: true }));
}

test("a lane that passes but leaves a process running fails, names it without a machine path, and leaves nothing", { skip: process.platform === "win32" }, async () => {
  await withPidFile(async (pidFile) => {
    // The child ignores SIGTERM, as a process that hangs in its cleanup does.
    // The settle bound is not what this test is about, so it is short here.
    const lane = await runProcess(process.execPath, laneThatStarts(pidFile, IGNORES_SIGTERM, "demo-haxe-server"), 30, {
      stdio: "ignore",
      leftovers: { settleMs: 500, graceMs: 500 },
    });
    assert.equal(lane.code, 0);
    assert.deepEqual(lane.leftovers, [`node -e ${IGNORES_SIGTERM} demo-haxe-server`]);
    assert.equal(laneOutcome(lane, []), "leftover-processes");
    // A lane that also wrote outside its roots fails for its processes first; runLane prints both.
    assert.equal(laneOutcome(lane, [{ change: "added", path: "x" }]), "leftover-processes");
    await assertGone(Number(fs.readFileSync(pidFile, "utf8")), "the child that ignores SIGTERM");
  });
});

test("a lane that fails or times out keeps its outcome, and its leftover processes are stopped too", { skip: process.platform === "win32" }, async () => {
  await withPidFile(async (pidFile) => {
    const failed = await runProcess(process.execPath, laneThatStarts(pidFile, STAYS, "demo-after-failure", "process.exit(3);"), 30, {
      stdio: "ignore",
      leftovers: { settleMs: 500 },
    });
    assert.equal(failed.code, 3);
    assert.deepEqual(failed.leftovers, [`node -e ${STAYS} demo-after-failure`]);
    assert.equal(laneOutcome(failed, []), "failed");
    await assertGone(Number(fs.readFileSync(pidFile, "utf8")), "the child of a failed lane");
  });
  await withPidFile(async (pidFile) => {
    const hung = await runProcess(process.execPath, laneThatStarts(pidFile, IGNORES_SIGTERM, "demo-after-timeout", `setInterval(() => {}, 1000);`), 1, {
      stdio: "ignore",
      leftovers: { settleMs: 500 },
    });
    assert.equal(hung.timedOut, true);
    assert.equal(laneOutcome(hung, []), "timeout");
    await assertGone(Number(fs.readFileSync(pidFile, "utf8")), "the child of a lane that timed out");
  });
});

// nxhx-s8y.1.134: cli.dev starts `nextjshx dev` in a process group of its
// own, and dev starts the shared Haxe compiler. When the lane timed out, the
// runner sent SIGTERM and, 250 ms later, SIGKILL to the lane's group only, so
// dev and its compiler ran on. Here a stand-in for dev ignores SIGTERM in a
// group of its own, and its child stands in for the compiler.
test("a lane that times out has a process that it started in a group of its own stopped, with that process's child", { skip: process.platform === "win32", timeout: 60_000 }, async () => {
  await withPidFile(async (pidFile) => {
    const lane = await runProcess(process.execPath, LANE_WITH_OWN_GROUP_DEV, 3, {
      stdio: "ignore",
      env: { DEMO_PIDS: pidFile },
      leftovers: { settleMs: 500 },
    });
    const { dev, haxe } = JSON.parse(fs.readFileSync(pidFile, "utf8"));
    try {
      assert.equal(lane.timedOut, true);
      assert.equal(laneOutcome(lane, []), "timeout");
      await assertGone(dev, "the stand-in for dev in its own group");
      await assertGone(haxe, "the child of the stand-in for dev");
    } finally {
      for (const pid of [dev, haxe]) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    }
  });
});

test("a process that ends right after its lane is not left behind, and a lane without one passes", { skip: process.platform === "win32" }, async () => {
  await withPidFile(async (pidFile) => {
    const lane = await runProcess(process.execPath, laneThatStarts(pidFile, "setTimeout(() => {}, 300)", "demo-short"), 30, {
      stdio: "ignore",
    });
    assert.deepEqual(lane.leftovers, []);
    assert.equal(laneOutcome(lane, []), "passed");
  });
});

// nxhx-s8y.1.134: on a loaded host, a correct stop can end more than a second
// after its lane. The runner waited a fixed 1 s and failed such a lane. It now
// reads the process table until the group is empty, up to LEFTOVER_SETTLE_MS,
// and goes on as soon as the group is empty.
test("a process that ends seconds after its lane is still ending, and the runner goes on when it ends", { skip: process.platform === "win32" }, async () => {
  await withPidFile(async (pidFile) => {
    const started = Date.now();
    const lane = await runProcess(process.execPath, laneThatStarts(pidFile, "setTimeout(() => {}, 2000)", "demo-slow-stop"), 30, {
      stdio: "ignore",
    });
    const elapsed = Date.now() - started;
    assert.deepEqual(lane.leftovers, []);
    assert.equal(laneOutcome(lane, []), "passed");
    // The runner went on when the child ended, not at the bound.
    assert(elapsed < LEFTOVER_SETTLE_MS, `the runner went on after ${elapsed} ms`);
  });
});

test("a leftover failure names the lane, each command, and the fix", () => {
  assert.equal(
    describeLeftoverProcesses("demo.lane", ["haxe --server-listen 127.0.0.1:5000", "node tools/cli/.tmp/src/cli.js dev"]),
    "demo.lane left 2 process(es) running after it ended. The runner stopped them:\n" +
      "  haxe --server-listen 127.0.0.1:5000\n" +
      "  node tools/cli/.tmp/src/cli.js dev\n" +
      "Stop each process that the lane starts, with every process that it starts in turn, on success, on failure, " +
      "and on a signal: in a finally block, and in an exit handler (see scripts/testing/process-tree.mjs).",
  );
});
