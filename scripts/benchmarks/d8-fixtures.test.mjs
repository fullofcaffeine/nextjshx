import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";

import {
  AGENT_SETTING_LINES,
  benchmarkWord,
  benchmarkWordProblems,
  checkAgentsFiles,
  checkDocsLists,
  checkFilledCopy,
  checkNode,
  cleanEnv,
  CLI_SOURCE_TREE,
  climbingPath,
  copyTracked,
  copyTrackedFolder,
  devEnv,
  digestTree,
  FIXTURES,
  fixtureAgentsText,
  frozenInputProblems,
  checkSeedKept,
  haxeLibraryRecords,
  ignoredFiles,
  ignoredListing,
  isolationProblems,
  LEFT_OUT_DOCS,
  listTree,
  lixLibraryCache,
  makeFieldLedgerStandalone,
  makeShowcaseUiStandalone,
  NETWORK_OFF_PROFILE,
  networkOffCommand,
  packedCliManifest,
  parseArguments,
  parseCwdLsof,
  parseStatus,
  parseTemplate,
  pinnedNode,
  prepareOut,
  refusedAllowlistWord,
  repositoryRoots,
  seedFieldLedgerLock,
  SHIPPED_DOCS,
  SHIPPED_DOCS_DIR,
  SHIPPED_DOCS_TREE,
  sourceRecord,
  stageHaxeLibrary,
  stageShowcaseUi,
  summarizeSpecReport,
  ROOT,
  TEMPLATE_PATH,
} from "./d8-fixtures.mjs";

const TEMPLATE = fs.readFileSync(TEMPLATE_PATH, "utf8");
const FIELD_LEDGER = fs.readFileSync(path.join(ROOT, "benchmarks/d8/field-ledger.AGENTS.md"), "utf8");
const TWIN = fs.readFileSync(path.join(ROOT, "benchmarks/d8/field-ledger-ts.AGENTS.md"), "utf8");
const ROOT_DEV_DEPENDENCIES = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).devDependencies;

function scratch(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-d8-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return fs.realpathSync(directory);
}

function write(root, files) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}

test("both committed AGENTS.md copies follow the template and its line and column limits", () => {
  assert.doesNotThrow(() => checkAgentsFiles());
  const { limit, width } = parseTemplate(TEMPLATE);
  assert.equal(limit, 40);
  assert.equal(width, 80);
  for (const fixture of FIXTURES) {
    const copy = fs.readFileSync(path.join(ROOT, "benchmarks/d8", fixture.agents), "utf8");
    assert.deepEqual(checkFilledCopy(TEMPLATE, copy), [], fixture.agents);
  }
});

test("a line over the column limit breaks the template, and so does a template without the limit", () => {
  const wide = FIELD_LEDGER.replace("- Build: `npm run build`", `- Build: \`npm run build\` ${"x".repeat(60)}`);
  assert.match(checkFilledCopy(TEMPLATE, wide).join("\n"), /line 18 has 85 columns; the limit is 80/);
  const before = TWIN.replace("`any`, `!`, `@ts-ignore`", "`any`, `!` assertions, `@ts-ignore`");
  assert.match(checkFilledCopy(TEMPLATE, before).join("\n"), /has 90 columns/, "the twin line before the fix");
  assert.throws(() => parseTemplate("<!-- at most 9 lines -->\n# x\n"), /at most N columns/);
});

test("the twin's copy names its author on a first line that the fixture leaves out and the limit does not count", () => {
  const [first] = TWIN.split("\n");
  assert.match(first, /^<!-- Author: claude-nextjshx:worker-d8-fixtures\b.* -->$/);
  const fixtureText = fixtureAgentsText(TWIN);
  assert.equal(fixtureText, TWIN.slice(first.length + 1));
  assert.ok(fixtureText.startsWith("# Field Ledger\n"));
  assert.equal(fixtureAgentsText(FIELD_LEDGER), FIELD_LEDGER, "a copy without an author line is copied whole");
  // The Field Ledger copy is at the 40-line limit, so an author line would be its 41st line.
  assert.equal(FIELD_LEDGER.split("\n").length - 1, 40);
  assert.deepEqual(checkFilledCopy(TEMPLATE, `<!-- Author: someone -->\n${FIELD_LEDGER}`), []);
  assert.notDeepEqual(checkFilledCopy(TEMPLATE, `<!-- Written by someone -->\n${FIELD_LEDGER}`), []);
});

test("the Field Ledger copy coaches what the twin's copy coaches, and points at the shipped docs", () => {
  // The twin says to validate every input with zod (D8(b) counts failed boundary scenarios).
  assert.match(TWIN, /^- Validate every input at its boundary with zod\.$/m);
  assert.match(FIELD_LEDGER, /^- Decode every input at its boundary with `nextjs\.codec`\.$/m);
  // A new Tailwind class in Haxe needs the styles rebuilt: the fixture's dev server does not watch them.
  assert.match(FIELD_LEDGER, /`npm run styles` after a CSS edit or a new Tailwind class in Haxe/);
  assert.match(FIELD_LEDGER, /`docs\/` and `src\/` in `vendor\/nextjshx-haxe\/`/);
  assert.equal(SHIPPED_DOCS_DIR, "vendor/nextjshx-haxe/docs");
  assert.doesNotMatch(FIELD_LEDGER, /^- `vendor\/`/m, "the layout no longer repeats the vendor rule");
});

test("a copy that changes a fixed line breaks the template", () => {
  const changed = FIELD_LEDGER.replace("## Rules", "## Guidance");
  assert.match(checkFilledCopy(TEMPLATE, changed).join("\n"), /the template has "## Rules"/);
});

test("a copy that changes the fixed text around an inline slot breaks the template", () => {
  const changed = FIELD_LEDGER.replace("- Keep strict typing. Do not add", "- Prefer strict typing. Avoid");
  assert.match(checkFilledCopy(TEMPLATE, changed).join("\n"), /Keep strict typing/);
});

test("a copy over the line limit or over a slot's line range breaks the template", () => {
  const longer = FIELD_LEDGER.replace("## Layout\n\n", "## Layout\n\n- one\n- two\n- three\n");
  assert.match(checkFilledCopy(TEMPLATE, longer).join("\n"), /the limit is 40/);
  const summary = FIELD_LEDGER.replace("NextJsHx. NextJsHx", "NextJsHx.\nA\nB\nNextJsHx");
  assert.notDeepEqual(checkFilledCopy(TEMPLATE, summary), []);
});

test("a copy with an unfilled or empty slot breaks the template", () => {
  assert.match(
    checkFilledCopy(TEMPLATE, FIELD_LEDGER.replace("`npm run build`", "{{build}}")).join("\n"),
    /unfilled/,
  );
  const noStack = FIELD_LEDGER.replace(/## Stack\n\n[\s\S]*?\n\n## Commands/, "## Stack\n\n\n## Commands");
  assert.notDeepEqual(checkFilledCopy(TEMPLATE, noStack), []);
});

test("the template parser rejects touching block slots and a missing limit", () => {
  const rules = "<!-- at most 9 lines, at most 80 columns -->";
  assert.throws(() => parseTemplate(`${rules}\n{{a:0-1}}\n{{b:0-1}}\n`), /must not touch/);
  assert.throws(() => parseTemplate("<!-- no limit -->\n# x\n"), /at most N lines/);
  assert.throws(() => parseTemplate(`${rules}\n# {{Bad}}\n`), /malformed/);
});

test("the Field Ledger rewrites still match the example, and its copied sources stay inside", (t) => {
  const app = path.join(scratch(t), "field-ledger");
  copyTracked(FIXTURES[0], app);
  assert.equal(fs.existsSync(path.join(app, "README.md")), false);
  assert.notDeepEqual(isolationProblems(app, repositoryRoots()), [], "the unchanged example reaches the repository");
  makeFieldLedgerStandalone(app, {
    cliTarball: "cli.tgz",
    showcaseVersion: JSON.parse(fs.readFileSync(path.join(ROOT, "examples/showcase-ui/package.json"), "utf8")).version,
    rootDevDependencies: ROOT_DEV_DEPENDENCIES,
  });
  const manifest = JSON.parse(fs.readFileSync(path.join(app, "package.json"), "utf8"));
  assert.equal(manifest.dependencies["@nextjshx/showcase-ui"], "file:showcase-ui");
  assert.equal(manifest.devDependencies["@nextjshx/cli-internal"], "file:vendor/cli.tgz");
  for (const name of ["@types/node", "@types/react", "@types/react-dom", "lix"]) {
    assert.equal(manifest.devDependencies[name], ROOT_DEV_DEPENDENCIES[name], name);
  }
  assert.doesNotMatch(JSON.stringify(manifest), /\.\.\//);
  assert.doesNotMatch(fs.readFileSync(path.join(app, "nextjshx.config.json"), "utf8"), /\.\.\//);
  assert.match(fs.readFileSync(path.join(app, "styles/app.css"), "utf8"), /@source "\.\.\/showcase-ui\/src";/);
  // The fixture keeps both settings that stop next dev from writing AGENTS.md
  // (nxhx-s8y.6.31). The next test checks that the twin has the same lines.
  const fixtureConfig = fs.readFileSync(path.join(app, "next.config.mjs"), "utf8");
  assert.deepEqual(agentSettingBlocks(fixtureConfig), [...AGENT_SETTING_LINES]);
  assert.deepEqual(isolationProblems(app, repositoryRoots()), []);
  assert.throws(
    () => makeFieldLedgerStandalone(app, { cliTarball: "cli.tgz", showcaseVersion: "0.0.0", rootDevDependencies: ROOT_DEV_DEPENDENCIES }),
    /update the D8 fixture rewrite/,
  );
});

// The one line of a next.config that is exactly `setting` once trimmed, such
// as `agentRules: false,`, with all the comment lines right above it.
function settingBlock(config, setting) {
  const lines = config.split("\n");
  const found = lines.flatMap((line, index) => (line.trim() === setting ? [index] : []));
  assert.equal(found.length, 1, `exactly one "${setting}"`);
  let start = found[0];
  while (start > 0 && lines[start - 1].trim().startsWith("//")) start -= 1;
  return `${lines.slice(start, found[0] + 1).join("\n")}\n`;
}

// Each of the two AGENTS.md settings of a next.config, `agentRules: false` and
// `agentUpgrade: false`, with all the comment lines right above it.
function agentSettingBlocks(config) {
  return ["agentRules", "agentUpgrade"].map((name) => settingBlock(config, `${name}: false,`));
}

const PARTIAL_PREFETCHING = "partialPrefetching: true,";

test("both twins and both Haxe apps have the same AGENTS.md comment-and-setting lines as the fixture, and the Field Ledger pair the same partialPrefetching lines", () => {
  // One D8 fixture is the Field Ledger app and one is its frozen twin, so the
  // two configs must not differ in a comment either (nxhx-s8y.6.32). The
  // commerce pair is not a D8 fixture, but it has the same two settings, so it
  // keeps the same lines: a change to them then changes every config at once.
  const configs = [
    "examples/todoapp-next/next.config.mjs",
    "benchmarks/field-ledger-ts/next.config.ts",
    "examples/showcase-commerce/next.config.mjs",
    "benchmarks/commerce-ts/next.config.ts",
  ];
  for (const file of configs) {
    assert.deepEqual(agentSettingBlocks(fs.readFileSync(path.join(ROOT, file), "utf8")), [...AGENT_SETTING_LINES], file);
  }
  // A changed comment line, or an extra one above a setting, does not match.
  const twin = fs.readFileSync(path.join(ROOT, "benchmarks/field-ledger-ts/next.config.ts"), "utf8");
  assert.notDeepEqual(agentSettingBlocks(twin.replace("for a person,", "for a human,")), [...AGENT_SETTING_LINES]);
  assert.notDeepEqual(agentSettingBlocks(twin.replace("  agentRules", "  // More.\n  agentRules")), [...AGENT_SETTING_LINES]);
  assert.throws(() => agentSettingBlocks(twin.replace("  agentRules: false,\n", "")), /exactly one "agentRules: false,"/);

  // Both Field Ledger fixtures enable Cache Components. The pinned Next warns
  // at each start unless partialPrefetching is set, and an agent reads that
  // warning, so the app and its twin set it with the same comment
  // (nxhx-s8y.1.47). The commerce pair does not enable Cache Components.
  const app = fs.readFileSync(path.join(ROOT, "examples/todoapp-next/next.config.mjs"), "utf8");
  const appBlock = settingBlock(app, PARTIAL_PREFETCHING);
  assert.match(appBlock, /^(?: {2}\/\/ .+\n)+ {2}partialPrefetching: true,\n$/, "the app's partialPrefetching line lost its comment");
  assert.equal(settingBlock(twin, PARTIAL_PREFETCHING), appBlock);
  assert.notEqual(settingBlock(twin.replace("shared App Shell", "App Shell"), PARTIAL_PREFETCHING), appBlock);
  assert.throws(() => settingBlock(twin.replace(`  ${PARTIAL_PREFETCHING}\n`, ""), PARTIAL_PREFETCHING), /exactly one "partialPrefetching: true,"/);
});

// The app's manifest as the fixture writes it, with the packed CLI at vendor/cli.tgz.
function standaloneFieldLedgerManifest(t) {
  const app = path.join(scratch(t), "field-ledger");
  copyTracked(FIXTURES[0], app);
  makeFieldLedgerStandalone(app, {
    cliTarball: "cli.tgz",
    showcaseVersion: JSON.parse(fs.readFileSync(path.join(ROOT, "examples/showcase-ui/package.json"), "utf8")).version,
    rootDevDependencies: ROOT_DEV_DEPENDENCIES,
  });
  return JSON.parse(fs.readFileSync(path.join(app, "package.json"), "utf8"));
}

const ROOT_LOCK = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
const CLI = Object.freeze({ manifest: packedCliManifest(), integrity: `sha512-${Buffer.alloc(64, 7).toString("base64")}` });

// Git with no GIT_* variable, so it never sees this worktree's index.
function gitIn(repo, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const result = spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

// The dirty-tree check reads `git status`, which shows no ignored file, so a
// folder copied whole could carry ignored files into a fixture (review of 148652c).
test("a packed folder gets only its tracked files, never an ignored or untracked one", (t) => {
  const repo = scratch(t);
  gitIn(repo, ["init", "-q"]);
  write(repo, {
    ".gitignore": "*.cache\nbuild/\n",
    "src/nextjs/Page.hx": "class Page {}\n",
    "src/nextjs/Page.hx.cache": "ignored\n",
    "src/build/Out.hx": "ignored folder\n",
    "src/Untracked.hx": "not added\n",
    "other/Elsewhere.hx": "another folder\n",
  });
  gitIn(repo, ["add", ".gitignore", "src/nextjs/Page.hx", "other/Elsewhere.hx"]);
  fs.chmodSync(path.join(repo, "src/nextjs/Page.hx"), 0o640);
  const destination = path.join(scratch(t), "src");
  copyTrackedFolder("src", destination, { root: repo });
  assert.deepEqual(listTree(destination).map((entry) => entry.path), ["nextjs/Page.hx"]);
  assert.equal(fs.statSync(path.join(destination, "nextjs/Page.hx")).mode & 0o777, 0o640);
  assert.deepEqual(ignoredFiles("src", { root: repo }), ["src/build/Out.hx", "src/nextjs/Page.hx.cache"]);
  assert.throws(() => copyTrackedFolder("missing", path.join(scratch(t), "x"), { root: repo }), /missing has no tracked files/);
});

// The twin lanes compared only `git status --ignored`, which shows an ignored
// folder that already exists as one line, so a write into a local
// node_modules or .next of a twin was invisible (review of 4da35e0).
test("the ignored-file listing sees a write into an ignored folder that git status shows as one line", (t) => {
  const repo = scratch(t);
  gitIn(repo, ["init", "-q"]);
  write(repo, {
    ".gitignore": "node_modules/\n.next/\n",
    "twin/package.json": "{}\n",
    "twin/node_modules/pkg/index.js": "one\n",
    "twin/.next/cache/entry": "a\n",
  });
  gitIn(repo, ["add", ".gitignore", "twin/package.json"]);
  // An old time, so that a write in the same clock tick still changes it.
  const old = new Date("2026-01-01T00:00:00Z");
  for (const file of ["twin/node_modules/pkg/index.js", "twin/.next/cache/entry"]) fs.utimesSync(path.join(repo, file), old, old);
  const status = () => gitIn(repo, ["status", "--porcelain=v1", "--ignored", "--", "twin"]);
  const statusBefore = status();
  const before = ignoredListing("twin", { root: repo });
  assert.deepEqual(
    before.map((line) => line.slice(0, line.indexOf(":"))),
    ["twin/.next/cache/entry", "twin/node_modules/pkg/index.js"],
  );
  assert.deepEqual(ignoredListing("twin", { root: repo }), before, "a run that writes nothing keeps the listing");

  // The same size, a new time; and a new file in the other ignored folder.
  fs.writeFileSync(path.join(repo, "twin/node_modules/pkg/index.js"), "two\n");
  fs.writeFileSync(path.join(repo, "twin/.next/cache/new"), "b\n");
  assert.equal(status(), statusBefore, "git status --ignored cannot see these writes");
  const after = ignoredListing("twin", { root: repo });
  assert.notDeepEqual(after, before);
  assert.ok(after.some((line) => line.startsWith("twin/.next/cache/new: 2 bytes")));
  assert.ok(!after.includes(before.find((line) => line.startsWith("twin/node_modules/pkg/index.js"))));
});

test("the packed Haxe library and showcase-ui hold exactly the tracked files of their folders", (t) => {
  const tracked = (folder) =>
    gitIn(ROOT, ["ls-files", "-z", "--", folder])
      .split("\0")
      .filter(Boolean)
      .map((file) => file.slice(folder.length + 1))
      .sort();
  const haxe = stageHaxeLibrary(scratch(t));
  assert.deepEqual(listTree(path.join(haxe, "src")).map((entry) => entry.path), tracked("src"));
  assert.deepEqual(listTree(path.join(haxe, "docs")).map((entry) => entry.path), [...SHIPPED_DOCS].sort());
  const showcase = stageShowcaseUi(scratch(t));
  // examples/showcase-ui/node_modules is ignored, so npm pack never sees it.
  assert.deepEqual(listTree(showcase).map((entry) => entry.path), tracked("examples/showcase-ui"));
});

// showcase-ui's typecheck script called the root's `tsc6` alias, which the fixture does not install.
test("the fixture's showcase-ui type-checks with the registry typescript that the app installs", (t) => {
  const manifest = standaloneFieldLedgerManifest(t);
  const showcase = path.join(scratch(t), "showcase-ui");
  fs.mkdirSync(showcase);
  fs.copyFileSync(path.join(ROOT, "examples/showcase-ui/package.json"), path.join(showcase, "package.json"));
  makeShowcaseUiStandalone(showcase, { typescript: manifest.devDependencies.typescript });
  const rewritten = JSON.parse(fs.readFileSync(path.join(showcase, "package.json"), "utf8"));
  assert.equal(rewritten.scripts.typecheck, "tsc --project tsconfig.json --noEmit");
  assert.equal(rewritten.devDependencies.typescript, manifest.devDependencies.typescript);
  assert.doesNotMatch(JSON.stringify(rewritten), /tsc6|typescript6/);
  assert.throws(() => makeShowcaseUiStandalone(showcase, { typescript: "6.0.2" }), /update the D8 fixture rewrite/);
  // The starting lockfile describes the same showcase-ui manifest.
  const seed = seedFieldLedgerLock(ROOT_LOCK, manifest, CLI);
  assert.deepEqual(seed.packages["showcase-ui"].devDependencies, rewritten.devDependencies);
  assert.doesNotMatch(JSON.stringify(seed), /tsc6|typescript6/);
});

test("the lix cache is in the home folder, and a variable that redirects lix fails", () => {
  assert.equal(lixLibraryCache({ HOME: "/agent-home" }), path.join("/agent-home", "haxe", "haxe_libraries"));
  for (const name of ["HAXE_ROOT", "HAXESHIM_ROOT", "HAXE_LIBCACHE", "HAXESHIM_LIBCACHE"]) {
    assert.throws(() => lixLibraryCache({ HOME: "/agent-home", [name]: "/other" }), new RegExp(`unset ${name}: lix would use another folder`));
    assert.throws(() => lixLibraryCache({ HOME: "/agent-home", [name]: "" }), new RegExp(`unset ${name}`), "lix obeys an empty value of two of them");
  }
});

// genes-ts and helder.set come from the lix cache, outside the fixture, so the record hashes them (review of 148652c).
test("the record hashes each Haxe library that the fixture reads from the lix cache", (t) => {
  const app = scratch(t);
  const cache = scratch(t);
  write(app, {
    "haxe_libraries/genes-ts.hxml":
      '# @install: lix --silent download "gh://example/genes-ts#abc" into genes-ts/1.0.0/github/abc\n-lib helder.set\n-cp ${HAXE_LIBCACHE}/genes-ts/1.0.0/github/abc/src\n-D genes-ts=1.0.0\n',
    "haxe_libraries/helder.set.hxml": '# @install: lix --silent download "haxelib:/helder.set#0.3.1" into helder.set/0.3.1/haxelib\n-cp ${HAXE_LIBCACHE}/helder.set/0.3.1/haxelib/src\n',
    "haxe_libraries/nextjshx.hxml": "-cp vendor/nextjshx-haxe/src\n",
  });
  write(cache, {
    "genes-ts/1.0.0/github/abc/src/genes/Generator.hx": "class Generator {}\n",
    "genes-ts/1.0.0/github/abc/haxelib.json": "{}\n",
    "helder.set/0.3.1/haxelib/src/helder/Set.hx": "class Set {}\n",
    "other/1.0.0/src/Other.hx": "not read\n",
  });
  const digest = (folder) => digestTree(listTree(path.join(cache, folder)));
  const before = haxeLibraryRecords(app, { cache });
  assert.deepEqual(before, [
    { library: "genes-ts", in: "genes-ts/1.0.0/github/abc", ...digest("genes-ts/1.0.0/github/abc") },
    { library: "helder.set", in: "helder.set/0.3.1/haxelib", ...digest("helder.set/0.3.1/haxelib") },
  ]);
  assert.equal(before[0].files, 2);
  // A changed file in the cache changes the record.
  fs.writeFileSync(path.join(cache, "helder.set/0.3.1/haxelib/src/helder/Set.hx"), "class Set { public function new() {} }\n");
  const after = haxeLibraryRecords(app, { cache });
  assert.equal(after[0].sha256, before[0].sha256);
  assert.notEqual(after[1].sha256, before[1].sha256);
  // A library that is not in the cache, or a class path outside each recorded library, fails.
  fs.rmSync(path.join(cache, "helder.set"), { recursive: true });
  assert.throws(() => haxeLibraryRecords(app, { cache }), /helder\.set\/0\.3\.1\/haxelib is not in the lix cache/);
  write(app, { "haxe_libraries/helder.set.hxml": "-cp ${HAXE_LIBCACHE}/other/1.0.0/src\n" });
  assert.throws(() => haxeLibraryRecords(app, { cache }), /helder\.set\.hxml reads \$\{HAXE_LIBCACHE\}\/other\/1\.0\.0\/src outside each library that it installs/);
  // Each other form with a variable fails, even inside the installed folder.
  const install = '# @install: lix --silent download "haxelib:/helder.set#0.3.1" into helder.set/0.3.1/haxelib\n';
  for (const line of [
    "-p ${HAXE_LIBCACHE}/other/1.0.0/src",
    "--class-path ${HAXE_LIBCACHE}/helder.set/0.3.1/haxelib/src",
    "-cp ${HAXESHIM_LIBCACHE}/other/1.0.0/src",
    "  -cp ${HAXE_LIBCACHE}/other/1.0.0/src",
    "-cp ${HAXE_LIBCACHE}/helder.set/0.3.1/haxelib/../../../other/1.0.0/src",
    "-cp ${HAXE_LIBCACHE}/helder.set/0.3.1/haxelib/${OTHER}",
    "-cp ${HOME}/src",
  ]) {
    write(app, { "haxe_libraries/helder.set.hxml": `${install}${line}\n` });
    assert.throws(() => haxeLibraryRecords(app, { cache }), /helder\.set\.hxml has a variable in a form that the record cannot check/, line);
  }
});

test("lsof output gives each process whose working folder is in the fixture", () => {
  const output = ["p101", "fcwd", "n/runs/a/field-ledger", "p102", "fcwd", "n/runs/a/field-ledger/showcase-ui", "p103", "fcwd", "n/runs/a/field-ledger-ts", "p104", "fcwd", "n/"].join("\n");
  assert.deepEqual(parseCwdLsof(output, "/runs/a/field-ledger"), [101, 102]);
  assert.deepEqual(parseCwdLsof("", "/runs/a/field-ledger"), []);
});

// next dev adds its agent rules block to AGENTS.md when its environment names an AI agent.
test("the proof's development server gets an allowlisted environment that names no AI agent", () => {
  const env = devEnv({ PATH: "/usr/bin", HOME: "/agent-home", USER: "u", CLAUDECODE: "1", AI_AGENT: "claude-code", CODEX_SANDBOX: "seatbelt", CURSOR_AGENT: "1", GITHUB_TOKEN: "x" }, [ROOT], "/opt/node/bin");
  assert.deepEqual(Object.keys(env).filter((name) => /AGENT|CLAUDE|CODEX|CURSOR|TOKEN/.test(name)), []);
  assert.equal(env.PATH, ["/opt/node/bin", "/usr/bin"].join(path.delimiter));
  assert.equal(env.HOME, "/agent-home");
  assert.equal(env.NEXT_TELEMETRY_DISABLED, "1");
});

test("the Field Ledger starting lockfile keeps what the app reaches, with showcase-ui moved into the app", (t) => {
  const manifest = standaloneFieldLedgerManifest(t);
  const { packages } = seedFieldLedgerLock(ROOT_LOCK, manifest, CLI);
  assert.deepEqual(packages["node_modules/@nextjshx/showcase-ui"], { resolved: "showcase-ui", link: true });
  assert.ok(packages["showcase-ui"]);
  assert.ok(packages["showcase-ui/node_modules/@radix-ui/react-separator"]);
  assert.ok(packages["node_modules/next"] && packages["node_modules/@genes-ts/tooling"] && packages["node_modules/lix"]);
  assert.equal(packages["node_modules/typescript"].resolved, "https://registry.npmjs.org/typescript/-/typescript-6.0.2.tgz");
  assert.equal(packages["node_modules/@playwright/test"], undefined, "an optional peer of next is not kept");
  assert.ok(packages["node_modules/eslint"], "nextjshx lints with the app's own ESLint");
  assert.equal(packages["node_modules/eslint-v9"], undefined, "a root-only package is not kept");
  assert.deepEqual(Object.keys(packages).filter((key) => key.startsWith("examples/") || key.startsWith("tools/")), []);
});

// npm adds an unlocked package by reading the registry metadata of each of its
// peers, and an npm cache that npm ci filled has none, so the nightly's
// offline install of an unlocked CLI failed with "Found: typescript@undefined"
// (nxhx-s8y.6.17). The expected entry has the fields of the entry that npm
// 10.8.2 wrote for the CLI when a developer's cache still had that metadata;
// npm drops the "./" of the bin path when it writes the lockfile again.
test("the starting lockfile locks the packed CLI with its integrity, and every package that the app names", (t) => {
  const manifest = standaloneFieldLedgerManifest(t);
  const { packages } = seedFieldLedgerLock(ROOT_LOCK, manifest, CLI);
  const source = JSON.parse(fs.readFileSync(path.join(ROOT, "tools/cli/package.json"), "utf8"));
  assert.deepEqual(packages["node_modules/@nextjshx/cli-internal"], {
    version: source.version,
    resolved: "file:vendor/cli.tgz",
    integrity: CLI.integrity,
    dev: true,
    license: "MIT",
    dependencies: { "@genes-ts/tooling": ROOT_DEV_DEPENDENCIES["@genes-ts/tooling"] },
    bin: { nextjshx: "./bin/nextjshx.js" },
    engines: source.engines,
    peerDependencies: { typescript: "6.0.2" },
  });
  for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
    assert.ok(packages[`node_modules/${name}`], `${name} is locked`);
  }
  assert.equal(packages["node_modules/typescript"].version, CLI.manifest.peerDependencies.typescript);
});

test("a package that the app or the CLI names but the root lockfile lacks fails the starting lockfile", (t) => {
  const manifest = standaloneFieldLedgerManifest(t);
  const unlocked = { "@nextjshx-test/not-locked": "1.0.0" };
  const needsMetadata = /does not lock @nextjshx-test\/not-locked, so npm install --offline would need registry metadata/;
  const withDev = (devDependencies) => ({ ...manifest, devDependencies: { ...manifest.devDependencies, ...devDependencies } });
  const withCli = (fields) => ({ ...CLI, manifest: { ...CLI.manifest, ...fields } });
  assert.throws(() => seedFieldLedgerLock(ROOT_LOCK, withDev(unlocked), CLI), needsMetadata);
  const cliDependencies = { dependencies: { ...CLI.manifest.dependencies, ...unlocked } };
  assert.throws(() => seedFieldLedgerLock(ROOT_LOCK, manifest, withCli(cliDependencies)), needsMetadata);
  const cliPeers = { peerDependencies: { ...CLI.manifest.peerDependencies, ...unlocked } };
  assert.throws(() => seedFieldLedgerLock(ROOT_LOCK, manifest, withCli(cliPeers)), needsMetadata);
  const notFile = withDev({ "@nextjshx/cli-internal": CLI.manifest.version });
  assert.throws(() => seedFieldLedgerLock(ROOT_LOCK, notFile, CLI), /as a file: dev dependency/);
  assert.throws(() => seedFieldLedgerLock(ROOT_LOCK, manifest, { ...CLI, integrity: undefined }), /sha512 integrity/);
});

test("a field of the CLI manifest that the starting lockfile does not carry fails", (t) => {
  const manifest = standaloneFieldLedgerManifest(t);
  for (const field of ["optionalDependencies", "peerDependenciesMeta", "bundleDependencies", "os"]) {
    const cli = { ...CLI, manifest: { ...CLI.manifest, [field]: {} } };
    assert.throws(() => seedFieldLedgerLock(ROOT_LOCK, manifest, cli), new RegExp(`the packed CLI's manifest has ${field}, which the starting lockfile does not carry`));
  }
});

test("a package that npm adds, removes, or changes in the starting lockfile fails", (t) => {
  const seed = seedFieldLedgerLock(ROOT_LOCK, standaloneFieldLedgerManifest(t), CLI);
  const after = (packages) => ({ ...seed, packages: { ...seed.packages, ...packages } });
  const react = seed.packages["node_modules/react"];
  // npm writes these fields again on each install; they change no package.
  const cli = seed.packages["node_modules/@nextjshx/cli-internal"];
  checkSeedKept(seed, after({
    "node_modules/react": { ...react, dev: true, devOptional: true },
    "node_modules/@nextjshx/cli-internal": { ...cli, bin: { nextjshx: "bin/nextjshx.js" } },
  }));
  assert.throws(() => checkSeedKept(seed, after({ "node_modules/react": { ...react, version: "0.0.1" } })), new RegExp(`node_modules/react \\(${react.version.replaceAll(".", "\\.")} -> 0\\.0\\.1\\)`));
  assert.throws(() => checkSeedKept(seed, after({ "node_modules/react": { ...react, integrity: "sha512-other" } })), /npm changed the starting lockfile.*node_modules\/react \(integrity\)/);
  assert.throws(() => checkSeedKept(seed, after({ "node_modules/new": { version: "1.0.0" } })), /node_modules\/new \(not locked -> 1\.0\.0\)/);
  const { "node_modules/react": _react, ...rest } = seed.packages;
  assert.throws(() => checkSeedKept(seed, { ...seed, packages: rest }), /node_modules\/react \([^)]* -> removed\)/);
  assert.throws(() => checkSeedKept(seed, after({ "node_modules/react": { ...react, optional: true } })), /node_modules\/react \(optional\)/);
});

test("the twin's copied sources stay inside without the files the fixture leaves out", (t) => {
  const app = path.join(scratch(t), "field-ledger-ts");
  copyTracked(FIXTURES[1], app);
  for (const left of FIXTURES[1].omit) assert.equal(fs.existsSync(path.join(app, left)), false, left);
  assert.ok(fs.existsSync(path.join(app, "package-lock.json")));
  assert.deepEqual(isolationProblems(app, repositoryRoots()), []);
  fs.copyFileSync(path.join(ROOT, "benchmarks/field-ledger-ts/playwright.config.mjs"), path.join(app, "playwright.config.mjs"));
  assert.match(isolationProblems(app, repositoryRoots()).join("\n"), /playwright\.config\.mjs: relative path/);
});

test("the isolation check accepts links and relative paths that stay inside", (t) => {
  const root = scratch(t);
  const app = path.join(root, "field-ledger");
  fs.mkdirSync(path.join(app, "showcase-ui/src"), { recursive: true });
  fs.mkdirSync(path.join(app, "node_modules/@nextjshx"), { recursive: true });
  fs.symlinkSync("../../showcase-ui", path.join(app, "node_modules/@nextjshx/showcase-ui"));
  fs.mkdirSync(path.join(app, "styles"));
  fs.writeFileSync(path.join(app, "styles/app.css"), '@source "../showcase-ui/src";\n');
  fs.writeFileSync(path.join(app, "notes.txt"), `${root}/field-ledger-ts-other is a different name\n`);
  assert.deepEqual(isolationProblems(app, [path.join(root, "field-ledger-ts")]), []);
});

test("the isolation check rejects links, paths, and Git metadata that reach out", (t) => {
  const root = scratch(t);
  const app = path.join(root, "field-ledger");
  const other = path.join(root, "field-ledger-ts");
  fs.mkdirSync(path.join(app, "node_modules/@nextjshx"), { recursive: true });
  fs.mkdirSync(other);
  fs.symlinkSync(path.join(ROOT, "examples/showcase-ui"), path.join(app, "node_modules/@nextjshx/showcase-ui"));
  fs.symlinkSync("../field-ledger-ts", path.join(app, "twin"));
  fs.writeFileSync(path.join(app, "nextjshx.config.json"), '{"haxe":{"sourceRoots":["../showcase-ui/haxe"]}}\n');
  fs.writeFileSync(path.join(app, "absolute.txt"), `see ${ROOT}/examples\n`);
  fs.writeFileSync(path.join(app, "sibling.txt"), `see ${other}/app\n`);
  fs.mkdirSync(path.join(app, ".git"));
  const problems = isolationProblems(app, [...repositoryRoots(), other]).join("\n");
  assert.match(problems, /node_modules\/@nextjshx\/showcase-ui: symbolic link/);
  assert.match(problems, /twin: symbolic link/);
  assert.match(problems, /nextjshx\.config\.json: relative path/);
  assert.match(problems, /absolute\.txt: names/);
  assert.match(problems, /sibling\.txt: names/);
  assert.match(problems, /\.git: Git metadata/);
});

test("each checked form of a relative path that climbs above the fixture fails, at any depth", (t) => {
  // The design reviewer's probe: a file one folder deep that climbs two folders returned no problem.
  const app = path.join(scratch(t), "app");
  fs.mkdirSync(path.join(app, "lib"), { recursive: true });
  const probes = {
    "lib/quoted.mjs": "export const up = '../..';\n",
    "lib/joined.mjs": 'import path from "node:path";\nexport const up = path.join(import.meta.dirname, "..", "..");\n',
    "lib/mixed.mjs": 'export const up = path.resolve(dir, "../..", "..");\n',
    "lib/windows.mjs": 'export const up = "..\\\\..\\\\outside";\n',
    "lib/shell.sh": "cd ../..\n",
    "root.sh": "cd ..\n",
    // The forms that the review of 148652c found unchecked (nxhx-s8y.6.15).
    "lib/dotted.mjs": 'import x from "./../../x";\n',
    "lib/template.mjs": "export const up = `${dir}/../..`;\n",
    "lib/concatenated.cjs": 'exports.up = __dirname + "/../..";\n',
    "lib/dotted-arguments.mjs": 'export const up = path.resolve(dir, "./..", "..");\n',
    "lib/suffix-arguments.mjs": 'export const up = path.join(__dirname, "/..", "/..");\n',
    "lib/shell-variable.sh": 'cd "$DIR/../.."\n',
  };
  for (const [file, text] of Object.entries(probes)) fs.writeFileSync(path.join(app, file), text);
  const problems = isolationProblems(app, []);
  for (const file of Object.keys(probes)) {
    assert.ok(problems.some((problem) => problem.startsWith(`${file}: relative path`)), `${file}: ${problems.join("; ")}`);
  }
  assert.equal(problems.length, Object.keys(probes).length);
  // The same files deep enough climb only to the fixture root, so they pass: lib/mixed.mjs climbs three folders, the others two.
  for (const file of Object.keys(probes).filter((name) => name.startsWith("lib/"))) {
    const climbs = file === "lib/mixed.mjs" ? 3 : 2;
    assert.equal(climbingPath(probes[file], climbs), null, file);
    assert.notEqual(climbingPath(probes[file], climbs - 1), null, file);
  }
  assert.equal(climbingPath("cd ..\n", 1), null);
  // Spread, ranges, ellipses, a `..` after a name, and a path that only stays put are not climbs.
  assert.equal(climbingPath("const a = {...props}; for (i in 0...10) {} // Loading... a/../b, 'x..'", 0), null);
  assert.equal(climbingPath('import a from "./x"; const b = `${dir}/x`; const c = __dirname + "/x"; `${a}...`', 0), null);
});

test("a file over 32 MB fails unless it is a known native binary in node_modules, which is reported", (t) => {
  const app = path.join(scratch(t), "app");
  const swc = "node_modules/@next/swc-linux-x64-gnu/next-swc.linux-x64-gnu.node";
  const big = (file, head) => {
    fs.mkdirSync(path.dirname(path.join(app, file)), { recursive: true });
    fs.writeFileSync(path.join(app, file), head);
    fs.truncateSync(path.join(app, file), 32 * 1024 * 1024 + 1);
  };
  big(swc, Buffer.from("7f454c46", "hex"));
  big("node_modules/@next/swc-darwin-arm64/next-swc.darwin-arm64.node", Buffer.from("not a binary"));
  big("node_modules/blob/data.bin", Buffer.from("7f454c46", "hex"));
  big("data/huge.tsv", "id\ttitle\n");
  const skipped = [];
  const problems = isolationProblems(app, [], { skipped });
  assert.deepEqual(skipped, [swc]);
  assert.equal(problems.length, 3, problems.join("; "));
  for (const file of ["next-swc.darwin-arm64.node", "node_modules/blob/data.bin", "data/huge.tsv"]) {
    assert.ok(problems.some((problem) => problem.includes(file) && problem.includes("over the 32 MB scan limit")), file);
  }
});

// The proof's `next dev` in the twin left a 38 MB Turbopack cache file in .next/cache (nxhx-s8y.6.15).
test("a file over 32 MB in .next, the build output, is read in parts, so an absolute path in it is still found", (t) => {
  const root = scratch(t);
  const app = path.join(root, "app");
  const forbidden = path.join(root, "repository");
  const limit = 32 * 1024 * 1024;
  const cache = ".next/cache/turbopack/v1/00000001.sst";
  // A file of limit + 4096 zero bytes, with `text` at `offset`.
  const big = (file, text, offset) => {
    const absolute = path.join(app, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, "");
    fs.truncateSync(absolute, limit + 4096);
    if (text !== undefined) {
      const descriptor = fs.openSync(absolute, "r+");
      fs.writeSync(descriptor, Buffer.from(text), 0, Buffer.byteLength(text), offset);
      fs.closeSync(descriptor);
    }
  };
  big(cache);
  const skipped = [];
  assert.deepEqual(isolationProblems(app, [forbidden], { skipped }), []);
  assert.deepEqual(skipped, [], "the file is read, not skipped");
  // The path across the end of the first part, and at the end of the file.
  big(cache, `${forbidden}/x`, limit - 5);
  assert.deepEqual(isolationProblems(app, [forbidden]), [`${cache}: names ${forbidden}`]);
  big(cache, forbidden, limit + 4096 - Buffer.byteLength(forbidden));
  assert.deepEqual(isolationProblems(app, [forbidden]), [`${cache}: names ${forbidden}`]);
  // A longer folder name that ends the first part is another folder.
  big(cache, `${forbidden}-other`, limit - Buffer.byteLength(forbidden));
  assert.deepEqual(isolationProblems(app, [forbidden]), []);
  // Outside .next the old rule holds: a file over 32 MB that is not a known native binary fails.
  fs.renameSync(path.join(app, ".next"), path.join(app, "cache"));
  assert.match(isolationProblems(app, [forbidden]).join("\n"), /cache\/turbopack\/v1\/00000001\.sst: \d+ bytes, over the 32 MB scan limit/);
});

test("every page in docs/ either ships or is left out with a reason, and the shipped pages stay inside", (t) => {
  assert.doesNotThrow(() => checkDocsLists());
  for (const page of ["vision.md", "dx-benchmark.md", "dx-mistake-catalogue.md", "testing.md", "todoapp-flagship.md"]) {
    assert.ok(Object.hasOwn(LEFT_OUT_DOCS, page), page);
    assert.equal(SHIPPED_DOCS.includes(page), false, page);
  }
  for (const reason of Object.values(LEFT_OUT_DOCS)) assert.ok(reason.length > 20, reason);
  const tracked = [...SHIPPED_DOCS, ...Object.keys(LEFT_OUT_DOCS)].map((page) => `docs/${page}`);
  assert.throws(() => checkDocsLists([...tracked, "docs/new-guide.md"]), /docs\/new-guide\.md is in neither list/);
  assert.throws(() => checkDocsLists(tracked.filter((file) => file !== "docs/cli.md")), /docs\/cli\.md is listed but not tracked/);
  // No shipped page names the benchmark twin.
  for (const page of SHIPPED_DOCS) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, "docs", page), "utf8"), /field-ledger-ts|benchmark twin/i, page);
  }
  // Their code examples import from an example app (`../../../../src-gen/`), so only
  // their absolute paths are checked where they ship; anywhere else they would fail.
  const app = path.join(scratch(t), "field-ledger");
  for (const folder of [SHIPPED_DOCS_DIR, "notes"]) {
    for (const page of SHIPPED_DOCS) {
      fs.mkdirSync(path.dirname(path.join(app, folder, page)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, "docs", page), path.join(app, folder, page));
    }
  }
  const problems = isolationProblems(app, repositoryRoots());
  assert.notDeepEqual(problems, []);
  assert.deepEqual(problems.filter((problem) => !problem.startsWith("notes/")), []);
});

// An HxDoc in Field Ledger named the twin and the D4 benchmark, and the
// fixture copied it unchanged (review of 31ac30f).
test("no app file that a fixture copies names the benchmark", (t) => {
  for (const fixture of FIXTURES) assert.deepEqual(benchmarkWordProblems(fixture), [], fixture.name);

  for (const text of [
    "the TypeScript twin makes the same call",
    "both Twins",
    "the frozen D4 benchmark needs it",
    "see benchmarks/dx-mistakes/",
    "the dx-tokens count",
    "keep them while the patches are frozen",
    "do not FREEZE this file",
    "D8 runs this app",
  ]) {
    assert.notEqual(benchmarkWord(text), null, text);
  }
  for (const text of [
    "const items = Object.freeze([1, 2]);",
    "Object.isFrozen(items)",
    'import { scaleLinear } from "d3-scale";',
    "color: #D4D4D4;",
    "the 3D4 grid",
    "D4-like",
    "twinkle and between",
    "a side-by-side comparison",
  ]) {
    assert.equal(benchmarkWord(text), null, text);
  }

  // Only tracked text files that the fixture copies are read: not an omitted
  // file, the npm lockfile, a binary file, or an untracked file.
  const repo = scratch(t);
  gitIn(repo, ["init", "-q"]);
  write(repo, {
    "app/README.md": "The TypeScript twin of this app.\n",
    "app/package-lock.json": '{ "workspaces": ["benchmarks"] }\n',
    "app/lib/ok.ts": "export const items = Object.freeze([1]);\n",
    "app/lib/hook.hx": "/**\n * Keep this line: the frozen D4 patches need it.\n */\n",
    "app/Untracked.hx": "// the benchmark twin\n",
    "other/notes.md": "The benchmark.\n",
  });
  fs.writeFileSync(path.join(repo, "app/icon.bin"), Buffer.from([0, 1, 2, 0x20, 0x44, 0x34, 0x20]));
  gitIn(repo, ["add", "app/README.md", "app/package-lock.json", "app/lib", "app/icon.bin", "other"]);
  assert.deepEqual(benchmarkWordProblems({ source: "app", omit: ["README.md"] }, { root: repo }), [
    'app/lib/hook.hx:2: names the benchmark ("frozen")',
  ]);
});

// The scan missed other word forms, identifiers, and lowercase d8, and it read
// only the two app folders (review of 53966d4).
test("the benchmark-name scan finds word forms, words inside identifiers, and lowercase d8, with no false positive", () => {
  for (const [text, name] of [
    ["the app was benchmarked last week", "benchmarked"],
    ["while benchmarking the build", "benchmarking"],
    ["const haxeTwin = load();", "haxeTwin"],
    ["const TWIN_DIR = 'x';", "TWIN_DIR"],
    ["function twinDir() {}", "twinDir"],
    ["class HTMLTwin {}", "HTMLTwin"],
    ["the d8 run", "d8"],
    ["see d8-fixtures.mjs", "d8-fixtures"],
    ["const d8Fixture = 1;", "d8Fixture"],
    ["runD8();", "runD8"],
    ["const D8_DIR = '';", "D8_DIR"],
    ["new D8Fixture()", "D8Fixture"],
    ["const dxTokens = 0;", "dxTokens"],
    ["DX_MISTAKES", "DX_MISTAKES"],
    ["readFreezeManifest()", "readFreezeManifest"],
    ["const FREEZE_MANIFEST = '';", "FREEZE_MANIFEST"],
    ["if (isFrozen) return;", "isFrozen"],
    ["the inputs stay frozen", "frozen"],
  ]) {
    assert.equal(benchmarkWord(text), name, text);
  }
  for (const text of [
    "const items = Object.freeze([1, 2]); Object.isFrozen(items);",
    "color: #d8d8d8; background: #D8D8D8;",
    "const mask = 0xD8 | 0xd4;",
    "const id8 = d1 + d2;",
    "a sha-d8e hash",
    "the twine and the entwined",
    "BenchMarkup",
  ]) {
    assert.equal(benchmarkWord(text), null, text);
  }
});

test("the benchmark-name scan reads every tree that a fixture copies, less each tree's omitted files", (t) => {
  // Field Ledger also gets the packed showcase-ui, the Haxe library's src/ and
  // shipped docs, and the packed CLI; the twin gets its own folder only.
  const [fieldLedger, twin] = FIXTURES;
  assert.deepEqual(
    fieldLedger.alsoCopies.map((tree) => [tree.source, [...tree.omit]]),
    [
      ["examples/showcase-ui", ["README.md"]],
      ["src", []],
      ["docs", Object.keys(LEFT_OUT_DOCS)],
      ["tools/cli/src", []],
    ],
  );
  assert.deepEqual(twin.alsoCopies, []);

  const repo = scratch(t);
  gitIn(repo, ["init", "-q"]);
  write(repo, {
    "app/page.ts": "export const page = 1;\n",
    "ui/README.md": "Shared by the twin apps.\n",
    "ui/button.tsx": "export const Button = () => null;\n",
    "ui/icons.ts": "// keep in step with haxeTwin\n",
    "src/nextjs/Page.hx": "class Page {}\n",
    "src/nextjs/Runner.hx": "// see d8-fixtures\n",
  });
  gitIn(repo, ["add", "."]);
  const fixture = {
    source: "app",
    omit: [],
    alsoCopies: [
      { source: "ui", omit: ["README.md"] },
      { source: "src", omit: [] },
    ],
  };
  assert.deepEqual(benchmarkWordProblems(fixture, { root: repo }), [
    'ui/icons.ts:1: names the benchmark ("haxeTwin")',
    'src/nextjs/Runner.hx:1: names the benchmark ("d8-fixtures")',
  ]);
  // A tree that moved away fails instead of passing unread.
  assert.deepEqual(benchmarkWordProblems({ ...fixture, alsoCopies: [{ source: "gone", omit: [] }] }, { root: repo }), ["gone has no tracked files to read"]);
});

// The scan did not read the shipped docs or the packed CLI, which use
// "benchmark" about the output profiles, so a later shipped page that named
// the twin or D8 would pass (review of 1ea25a4).
test("the shipped docs and the CLI sources pass only with their exact allowlist, and an entry that matches no line fails", (t) => {
  // Today's tree: each of the seven allowed lines matches once, and with no allowlist all seven fail.
  for (const [tree, lines] of [
    [SHIPPED_DOCS_TREE, 5],
    [CLI_SOURCE_TREE, 2],
  ]) {
    assert.equal(tree.allowed.length, lines, tree.source);
    assert.deepEqual(benchmarkWordProblems(tree), [], tree.source);
    assert.equal(benchmarkWordProblems({ ...tree, allowed: [] }).length, lines, tree.source);
    for (const entry of tree.allowed) assert.doesNotMatch(entry.line, /twin|field-ledger|\bd[1-8]\b|dx-/i, entry.line);
  }

  const repo = scratch(t);
  gitIn(repo, ["init", "-q"]);
  write(repo, {
    "docs/guide.md": "# Guide\n\nThe registry freezes the request set.\n",
    "docs/internal.md": "The TypeScript twin.\n",
    "cli/profile.ts": 'const missing = [\n  "final-pipeline-benchmarks",\n  "final-pipeline-benchmarks",\n];\n',
  });
  gitIn(repo, ["add", "."]);
  const docs = { source: "docs", omit: ["internal.md"], allowed: [{ file: "guide.md", line: "The registry freezes the request set." }] };
  const cliLine = { file: "profile.ts", line: '"final-pipeline-benchmarks",' };
  const cli = { source: "cli", omit: [], allowed: [cliLine, cliLine] };
  assert.deepEqual(benchmarkWordProblems(docs, { root: repo }), []);
  assert.deepEqual(benchmarkWordProblems(cli, { root: repo }), []);

  // A new hit fails: a shipped line that names D8 or the twin, and a third copy of a line allowed twice.
  write(repo, {
    "docs/guide.md": "# Guide\n\nThe registry freezes the request set.\nD8 measures this app.\nSee the TypeScript twin.\n",
    "cli/profile.ts": 'const missing = [\n  "final-pipeline-benchmarks",\n  "final-pipeline-benchmarks",\n  "final-pipeline-benchmarks",\n];\n',
  });
  assert.deepEqual(benchmarkWordProblems(docs, { root: repo }), [
    'docs/guide.md:4: names the benchmark ("D8")',
    'docs/guide.md:5: names the benchmark ("twin")',
  ]);
  assert.deepEqual(benchmarkWordProblems(cli, { root: repo }), ['cli/profile.ts:4: names the benchmark ("final-pipeline-benchmarks")']);

  // Spaces do not count, but each word does: a re-indented line passes, and a reworded one fails.
  write(repo, { "docs/guide.md": "# Guide\n\n  The registry  freezes the request set.\t\n" });
  assert.deepEqual(benchmarkWordProblems(docs, { root: repo }), []);
  const gone = 'docs/guide.md: the allowlist entry "The registry freezes the request set." matches no line that names the benchmark; remove it';
  write(repo, { "docs/guide.md": "# Guide\n\nThe registry freezes the request set of D8.\n" });
  assert.deepEqual(benchmarkWordProblems(docs, { root: repo }), ['docs/guide.md:3: names the benchmark ("freezes")', gone]);

  // An allowed line that is removed, or a file that the tree no longer reads, is reported.
  write(repo, { "docs/guide.md": "# Guide\n\nThe registry fixes the request set.\n" });
  assert.deepEqual(benchmarkWordProblems(docs, { root: repo }), [gone]);
  write(repo, { "docs/guide.md": "# Guide\n\nThe registry freezes the request set.\n" });
  assert.deepEqual(benchmarkWordProblems({ ...docs, omit: ["internal.md", "guide.md"] }, { root: repo }), [gone]);
});

// Only a comment kept an allowlist entry from naming the twin, the pair, or
// D1-D8, so a later edit could allow a line that tells the agent how it is
// measured (review of 72c18af).
test("the benchmark-name scan refuses an allowlist entry that names the twin, the pair, or a measure", (t) => {
  // Today's entries use only "benchmark" or "freezes" about something else.
  for (const tree of [SHIPPED_DOCS_TREE, CLI_SOURCE_TREE]) {
    for (const entry of tree.allowed) assert.equal(refusedAllowlistWord(entry.line), null, entry.line);
  }
  for (const [line, name] of [
    ["the TypeScript twin needs this benchmark", "twin"],
    ["both apps of the benchmark pair", "pair"],
    ["the benchmark pairs the apps", "pairs"],
    ["the D8 benchmark", "D8"],
    ["the d8 benchmark", "d8"],
    ["see d8-fixtures for the benchmark", "d8-fixtures"],
    ["the dx-tokens benchmark", "dx-tokens"],
    ["the benchmark copies field-ledger-ts", "field-ledger-ts"],
    ["benchmarks/commerce-ts is frozen", "commerce-ts"],
    ["const haxeTwinBenchmark = 1;", "haxeTwinBenchmark"],
  ]) {
    assert.equal(refusedAllowlistWord(line), name, line);
  }
  for (const line of [
    "- the representative benchmark and final Next artifact affected.",
    '"representative-final-pipeline-benchmarks",',
    "The registry freezes the request set.",
    "const items = Object.freeze([1]); // the inputs stay frozen",
    "the Field Ledger app",
    'import { scaleLinear } from "d3-scale";',
  ]) {
    assert.equal(refusedAllowlistWord(line), null, line);
  }

  // A refused entry is reported even though it matches its line, and it lets
  // no line pass, so the line fails too. An entry for a profile line passes.
  const repo = scratch(t);
  gitIn(repo, ["init", "-q"]);
  write(repo, {
    "docs/guide.md": "# Guide\n\nThe D8 benchmark freezes the request set.\nBoth apps of the benchmark pair.\nThe profile benchmark.\n",
  });
  gitIn(repo, ["add", "."]);
  const docs = {
    source: "docs",
    omit: [],
    allowed: [
      { file: "guide.md", line: "The D8 benchmark freezes the request set." },
      { file: "guide.md", line: "Both apps of the benchmark pair." },
      { file: "guide.md", line: "The profile benchmark." },
    ],
  };
  assert.deepEqual(benchmarkWordProblems(docs, { root: repo }), [
    'docs/guide.md: the allowlist entry "The D8 benchmark freezes the request set." names the benchmark itself ("D8"), so no entry may allow it; reword the line',
    'docs/guide.md: the allowlist entry "Both apps of the benchmark pair." names the benchmark itself ("pair"), so no entry may allow it; reword the line',
    'docs/guide.md:3: names the benchmark ("D8")',
    'docs/guide.md:4: names the benchmark ("benchmark")',
  ]);
  assert.deepEqual(benchmarkWordProblems({ ...docs, allowed: docs.allowed.slice(2) }, { root: repo }), [
    'docs/guide.md:3: names the benchmark ("D8")',
    'docs/guide.md:4: names the benchmark ("benchmark")',
  ]);
});

test("--out must be an empty folder outside the repository", (t) => {
  assert.throws(() => prepareOut(path.join(ROOT, ".tmp-d8-out")), /outside the repository/);
  assert.equal(fs.existsSync(path.join(ROOT, ".tmp-d8-out")), false);
  const root = scratch(t);
  fs.writeFileSync(path.join(root, "file"), "x");
  assert.throws(() => prepareOut(root), /empty folder/);
  const fresh = path.join(root, "new");
  assert.equal(prepareOut(fresh), fresh);
  const linked = path.join(root, "link");
  fs.symlinkSync(ROOT, linked);
  // A link into the repository fails before any folder is made there; the
  // lane write check found the empty folder that this made (nxhx-s8y.1.124).
  const made = path.join(ROOT, ".tmp-d8-linked-out");
  t.after(() => fs.rmSync(made, { recursive: true, force: true }));
  assert.throws(() => prepareOut(path.join(linked, ".tmp-d8-linked-out", "deeper")), /resolves inside/);
  assert.equal(fs.existsSync(made), false);
});

test("child processes get no GIT_* variables, npm run variables, or repository PATH entries, and the pinned Node first", () => {
  const env = cleanEnv(
    {
      GIT_DIR: "/x",
      GIT_INDEX_FILE: "/y",
      npm_config_local_prefix: ROOT,
      npm_package_name: "nextjshx",
      npm_config_cache: "/cache",
      INIT_CWD: ROOT,
      PATH: [path.join(ROOT, "node_modules/.bin"), "/usr/bin", "/opt/node/bin"].join(path.delimiter),
    },
    [ROOT],
    {},
    "/opt/node/bin",
  );
  assert.equal(env.GIT_DIR, undefined);
  assert.equal(env.GIT_INDEX_FILE, undefined);
  assert.equal(env.npm_config_local_prefix, undefined);
  assert.equal(env.npm_package_name, undefined);
  assert.equal(env.INIT_CWD, undefined);
  assert.equal(env.npm_config_cache, "/cache");
  assert.equal(env.PATH, ["/opt/node/bin", "/usr/bin"].join(path.delimiter));
  const insideNode = cleanEnv({ PATH: "/usr/bin" }, [ROOT], {}, path.join(ROOT, "node_modules/.bin"));
  assert.equal(insideNode.PATH, "/usr/bin", "a Node folder inside the repository is dropped too");
});

test("the fixtures need the pinned Node, and they fail on any other version", () => {
  const pinned = JSON.parse(fs.readFileSync(path.join(ROOT, "support_matrix.json"), "utf8")).toolchain.node.baselineVersion;
  assert.equal(pinnedNode(), pinned);
  assert.doesNotThrow(() => checkNode(pinned));
  // A review run on Node 22.22.0 passed silently before this check.
  assert.throws(() => checkNode("22.22.0", pinned), /need Node \d+\.\d+\.\d+ \(toolchain\.node\.baselineVersion/);
});

test("a working tree with uncommitted changes fails, and --allow-dirty records each change", () => {
  const status = " M scripts/benchmarks/d8-fixtures.mjs\0?? notes.txt\0R  new.md\0old.md\0";
  assert.deepEqual(parseStatus(status), [
    { status: "M", path: "scripts/benchmarks/d8-fixtures.mjs" },
    { status: "??", path: "notes.txt" },
    { status: "R", path: "new.md" },
  ]);
  assert.throws(() => sourceRecord({ status }), /3 uncommitted changes[\s\S]*M scripts\/benchmarks\/d8-fixtures\.mjs/);
  const dirty = sourceRecord({ status, allowDirty: true });
  assert.equal(dirty.clean, false);
  assert.match(dirty.commit, /^[0-9a-f]{40}$/);
  assert.match(dirty.tree, /^[0-9a-f]{40}$/);
  const changed = dirty.changes.find((change) => change.path === "scripts/benchmarks/d8-fixtures.mjs");
  assert.match(changed.sha256, /^[0-9a-f]{64}$/);
  const clean = sourceRecord({ status: "" });
  assert.deepEqual(Object.keys(clean), ["commit", "tree", "clean"]);
  assert.equal(clean.clean, true);
});

test("the twin and the AGENTS.md files must match their hashes in benchmarks/freeze.json", () => {
  assert.deepEqual(frozenInputProblems(), []);
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "benchmarks/freeze.json"), "utf8"));
  const changed = structuredClone(manifest);
  changed.files.find((item) => item.path === "benchmarks/field-ledger-ts/next.config.ts").sha256 = "0".repeat(64);
  changed.files = changed.files.filter((item) => item.path !== "benchmarks/d8/AGENTS.template.md");
  const problems = frozenInputProblems(ROOT, changed).join("\n");
  assert.match(problems, /changed since the freeze: benchmarks\/field-ledger-ts\/next\.config\.ts/);
  assert.match(problems, /not in benchmarks\/freeze\.json: benchmarks\/d8\/AGENTS\.template\.md/);
  const unfrozen = structuredClone(manifest);
  delete unfrozen.frozen.D8;
  assert.match(frozenInputProblems(ROOT, unfrozen).join("\n"), /benchmarks\/d8\/ is not a frozen folder/);
  const gone = structuredClone(manifest);
  gone.files.push({ path: "benchmarks/d8/gone.md", sha256: "0".repeat(64) });
  assert.match(frozenInputProblems(ROOT, gone).join("\n"), /missing: benchmarks\/d8\/gone\.md/);
});

test("the tree digest is the SHA-256 of sha256sum lines in path order", (t) => {
  const root = scratch(t);
  fs.mkdirSync(path.join(root, "b/node_modules/x"), { recursive: true });
  fs.writeFileSync(path.join(root, "b/two.txt"), "two\n");
  fs.writeFileSync(path.join(root, "a.txt"), "one\n");
  fs.writeFileSync(path.join(root, "b/node_modules/x/index.js"), "skipped\n");
  fs.symlinkSync("a.txt", path.join(root, "link"));
  const hash = (text) => crypto.createHash("sha256").update(text).digest("hex");
  const entries = listTree(root, new Set(["node_modules"]));
  assert.deepEqual(entries.map((entry) => entry.path), ["a.txt", "b/two.txt", "link"]);
  const listing = `${hash("one\n")}  a.txt\n${hash("two\n")}  b/two.txt\nlink a.txt  link\n`;
  assert.deepEqual(digestTree(entries), { sha256: hash(listing), files: 3 });
});

test("a Playwright report is counted with the retries that it used", () => {
  const attempts = (...statuses) => ({ results: statuses.map((status) => ({ status })) });
  const report = {
    stats: { expected: 13, flaky: 1, unexpected: 0, skipped: 0 },
    suites: [
      {
        specs: [{ tests: [attempts("passed")] }],
        suites: [{ specs: [{ tests: [attempts("failed", "passed"), attempts("passed")] }] }],
      },
    ],
  };
  assert.deepEqual(summarizeSpecReport(report), { passed: 13, flaky: 1, failed: 0, skipped: 0, retries: 1 });
});

test("the command line takes --network-off and --allow-dirty, and rejects prove options on create", () => {
  assert.deepEqual(parseArguments(["prove", "--retries", "2", "--network-off", "--allow-dirty"]).options, {
    keep: false,
    retries: 2,
    allowDirty: true,
    networkOff: true,
  });
  assert.throws(() => parseArguments(["create", "--out", "/x", "--retries", "2"]), /options of prove/);
  assert.throws(() => parseArguments(["create"]), /create needs --out/);
  assert.throws(() => parseArguments(["prove", "--retries", "-1"]), /whole number/);
});

test("--network-off wraps a command in a macOS sandbox that denies the network", () => {
  assert.throws(() => networkOffCommand("npm", ["ci"], "linux"), /needs macOS sandbox-exec/);
  if (process.platform !== "darwin") return;
  assert.deepEqual(networkOffCommand("npm", ["ci"]), ["/usr/bin/sandbox-exec", ["-p", NETWORK_OFF_PROFILE, "npm", "ci"]]);
  // In the sandbox, a connection to another host (a documentation address
  // that no packet reaches) and a name lookup fail at once; a loopback socket
  // still works, so a closed local port is refused rather than denied.
  const probe = [
    "const net = require('net');",
    "const done = (label) => (error) => console.log(label, error.code);",
    "net.connect(9, '192.0.2.1').on('error', done('remote'));",
    "require('dns').lookup('registry.npmjs.org', (error) => done('lookup')(error));",
    "const server = net.createServer().listen(0, '127.0.0.1', () => {",
    "  console.log('bind ok'); server.close();",
    "  net.connect(9, '127.0.0.1').on('error', done('loopback'));",
    "});",
  ].join("\n");
  const [file, args] = networkOffCommand(process.execPath, ["-e", probe]);
  const result = spawnSync(file, args, { encoding: "utf8", timeout: 20_000 });
  const lines = result.stdout.trim().split("\n").sort();
  assert.deepEqual(lines, ["bind ok", "lookup ENOTFOUND", "loopback ECONNREFUSED", "remote EPERM"], result.stderr);
});
