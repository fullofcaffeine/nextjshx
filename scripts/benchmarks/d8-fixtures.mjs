#!/usr/bin/env node

// Makes the standalone D8 fixtures: Field Ledger (examples/todoapp-next) and
// its TypeScript twin (benchmarks/field-ledger-ts), each in its own folder
// outside the repository, installed offline from packed artifacts and the npm
// cache. See docs/dx-benchmark.md#d8-fixtures.
//
//   node scripts/benchmarks/d8-fixtures.mjs create --out <empty folder> [--network-off] [--allow-dirty]
//   node scripts/benchmarks/d8-fixtures.mjs prove [--out <empty folder>] [--keep] [--retries <n>] [--network-off] [--allow-dirty]
//
// `create` packs the artifacts from the current tree and makes both fixtures.
// `prove` also builds both and runs the shared spec against each from outside;
// then, in each, it runs `npm run dev`, kills its process group, and builds
// and type-checks again.
// The artifacts come from the working tree, so both commands refuse a tree
// with uncommitted changes; `--allow-dirty` is for a trial run, and the
// provenance record then lists each change.

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { pickDevServerEnv } from "../testing/dev-server-env.mjs";
import { hashFrozenFiles, MANIFEST as FREEZE_MANIFEST } from "./freeze.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const D8_DIR = path.join(ROOT, "benchmarks/d8");
export const TEMPLATE_PATH = path.join(D8_DIR, "AGENTS.template.md");
const CLI_DIR = path.join(ROOT, "tools/cli");
// Two more trees that the Field Ledger fixture copies, packed: showcase-ui
// (npm pack adds its README, which the fixture then removes) and the tracked
// files of src/, in the Haxe library.
export const SHOWCASE_UI_TREE = Object.freeze({ source: "examples/showcase-ui", omit: Object.freeze(["README.md"]) });
export const HAXE_SOURCE_TREE = Object.freeze({ source: "src", omit: Object.freeze([]) });
const SHOWCASE_UI_DIR = path.join(ROOT, SHOWCASE_UI_TREE.source);
const PLAYWRIGHT_CLI = path.join(ROOT, "node_modules/@playwright/test/cli.js");
export const HAXE_LIBRARY_DIR = "vendor/nextjshx-haxe";
// Where the packed Haxe library carries the shipped user guides, in the archive and in the fixture.
export const SHIPPED_DOCS_DIR = `${HAXE_LIBRARY_DIR}/docs`;

// The fixtures copy these frozen folders, so each file must still have its
// hash in benchmarks/freeze.json: the twin, and the AGENTS.md template and copies.
export const FROZEN_FIXTURE_INPUTS = Object.freeze(["benchmarks/field-ledger-ts/", "benchmarks/d8/"]);

// With web access off, an agent can read only the docs that its packages ship.
// Next.js ships its docs in node_modules/next/dist/docs/ on both sides, so the
// packed NextJsHx Haxe library ships the NextJsHx user guides, unchanged, in
// its docs/ folder (design-reviewer ruling, nxhx-s8y.6.12). Every tracked file
// in docs/ must be in exactly one of the two lists below, so a new page fails
// the check until someone decides whether it ships.
export const SHIPPED_DOCS = Object.freeze([
  "adapter-plan.md",
  "adr/0001-adapter-first-app-router-integration.md",
  "adr/0002-public-namespace-and-app-router-authoring.md",
  "adr/0003-boundary-classification-and-import-graph-enforcement.md",
  "adr/0004-haxe-native-react-component-authoring.md",
  "adr/0005-server-function-security-ergonomics.md",
  "adr/0006-haxe-native-react-hook-authoring.md",
  "adr/0007-reviewed-npm-package-integrations.md",
  "adr/0008-independent-output-language-and-intent-profiles.md",
  "adr/README.md",
  "architecture.md",
  "binding-policy.md",
  "bindings-and-interop.md",
  "cache-components.md",
  "cli.md",
  "client-components.md",
  "clientification-reports.md",
  "cmdk.md",
  "codecs.md",
  "configuration.md",
  "dnd-kit.md",
  "environment-boundaries.md",
  "generated-output-ownership.md",
  "generated-output-publication.md",
  "mdx-and-content.md",
  "metadata-and-segment-config.md",
  "mixed-language-adoption.md",
  "nuqs.md",
  "package-integrations.md",
  "pages-and-layouts.md",
  "proxy.md",
  "radix-shadcn.md",
  "react-flight.md",
  "react-hooks.md",
  "recharts.md",
  "route-handlers.md",
  "route-hrefs.md",
  "route-patterns.md",
  "route-queries.md",
  "server-functions.md",
  "special-files.md",
]);

// The internal pages that do not ship, and why. A page that describes the
// benchmark or names the twin would tell the agent how it is measured.
export const LEFT_OUT_DOCS = Object.freeze({
  "README.md": "the repository's docs index: it links to the pages left out here",
  "compatibility.md":
    "repository upkeep (test lanes, the Next.js upgrade steps, sibling checkouts), and it names the benchmark twins; the app's package.json and .haxerc pin its versions",
  "compiler-gap-inventory.md": "the maintainers' list of genes-ts compiler gaps sent upstream",
  "dx-benchmark.md": "the benchmark record: it describes these fixtures, the twin, and the measures",
  "dx-mistake-catalogue.md": "a frozen benchmark input, the D4 mistakes, and it names the twin",
  "genes-extraction-review.md": "the maintainers' review of which mechanisms move to genes",
  "genes-generator-orchestration-decision.md": "the maintainers' plan for shared genes tooling",
  "genes-tooling-distribution.md": "how the repository gets @genes-ts/tooling; the fixture has the CLI installed",
  "prd.md": "the product requirements behind the roadmap, for maintainers; the app needs none of it",
  "showcases.md": "the repository's showcase sites and their test lanes; none of them ships",
  "testing.md": "the repository's test lanes, hooks, and CI; none of its commands exists in an app",
  "todoapp-flagship.md": "a guide to Field Ledger itself, the app under test; the twin has no such guide",
  "vision.md": "the roadmap and the benchmark targets: it describes D8 and the twin",
});

// Two more inputs that reach the Field Ledger fixture: the shipped docs (every
// page in docs/ that is not left out) and the packed CLI, whose dist/ is
// compiled from tools/cli/src. A few of their lines use a benchmark word about
// something else, so each tree lists those lines in `allowed`. The
// benchmark-name scan fails on any other line that names the benchmark, and on
// an entry that matches no line, so the list holds only lines that exist. An
// entry is the file (in the tree) and the text of one line, trimmed, with each
// run of spaces as one space. A line number would break when a line above
// changes, and one word or a count for each file would let a new line with the
// same word pass. The scan refuses an entry that names the twin, the pair, or
// D1-D8 (see REFUSED_IN_ALLOWLIST).
const PROFILES_ADR = "adr/0008-independent-output-language-and-intent-profiles.md";
export const SHIPPED_DOCS_TREE = Object.freeze({
  source: "docs",
  omit: Object.freeze(Object.keys(LEFT_OUT_DOCS)),
  allowed: Object.freeze([
    // The adapter-plan registry fixes its request set.
    allowedLine("adapter-plan.md", "freezes the complete request set. It writes the JSON document only after Haxe"),
    // The evidence that the optimized output profile still needs.
    allowedLine(PROFILES_ADR, "default. The current repository does not yet contain final-pipeline benchmark,"),
    allowedLine(PROFILES_ADR, "CI and benchmarking may generate another profile into an isolated temporary"),
    allowedLine(PROFILES_ADR, "- the representative benchmark and final Next artifact affected."),
    allowedLine(PROFILES_ADR, "promotion evidence. Exact numeric thresholds belong to the versioned benchmark"),
  ]),
});
export const CLI_SOURCE_TREE = Object.freeze({
  source: "tools/cli/src",
  omit: Object.freeze([]),
  allowed: Object.freeze([
    // A capability that the two optimized output profiles do not have yet; it is on two lines.
    allowedLine("profile.ts", '"representative-final-pipeline-benchmarks",'),
    allowedLine("profile.ts", '"representative-final-pipeline-benchmarks",'),
  ]),
});

function allowedLine(file, line) {
  return Object.freeze({ file, line });
}

// README files describe the repository (workspace commands, links into docs/,
// the other side of the pair), so no fixture gets one; AGENTS.md replaces them.
// The twin's playwright.config.mjs points into the repository to reach the spec.
export const FIXTURES = Object.freeze([
  Object.freeze({
    name: "field-ledger",
    source: "examples/todoapp-next",
    agents: "field-ledger.AGENTS.md",
    omit: Object.freeze(["README.md"]),
    // The other trees of the repository that this fixture copies; the benchmark-name scan reads them too.
    alsoCopies: Object.freeze([SHOWCASE_UI_TREE, HAXE_SOURCE_TREE, SHIPPED_DOCS_TREE, CLI_SOURCE_TREE]),
  }),
  Object.freeze({
    name: "field-ledger-ts",
    source: "benchmarks/field-ledger-ts",
    agents: "field-ledger-ts.AGENTS.md",
    omit: Object.freeze(["README.md", "playwright.config.mjs"]),
    alsoCopies: Object.freeze([]),
  }),
]);

export class D8FixtureFailure extends Error {}

function fail(message) {
  throw new D8FixtureFailure(message);
}

const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const toPosix = (relative) => relative.split(path.sep).join("/");

// ---------------------------------------------------------------------------
// The AGENTS.md template
// ---------------------------------------------------------------------------

const BLOCK_SLOT = /^\{\{([a-z][a-z-]*):(\d+)-(\d+)\}\}$/;
const INLINE_SLOT = /\{\{[a-z][a-z-]*\}\}/;
// A committed copy may start with this line, which names its author. The
// fixture's AGENTS.md leaves it out, so the line limit does not count it.
const AUTHOR_LINE = /^<!-- Author: \S.*\S -->$/;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Reads the template: a leading comment that states the line and column
 * limits, then fixed lines, lines with inline `{{slot}}`s, and `{{slot:N-M}}`
 * block lines.
 */
export function parseTemplate(source) {
  const header = /^<!--([\s\S]*?)-->\n/.exec(source);
  if (header === null) fail("the AGENTS.md template must start with its rules comment");
  const limit = /at most (\d+)\s+lines/.exec(header[1]);
  if (limit === null) fail("the AGENTS.md template comment must state 'at most N lines'");
  const width = /at most (\d+)\s+columns/.exec(header[1]);
  if (width === null) fail("the AGENTS.md template comment must state 'at most N columns'");
  const body = source.slice(header[0].length);
  if (!body.endsWith("\n")) fail("the AGENTS.md template must end with a newline");
  const lines = body.slice(0, -1).split("\n").map((text) => {
    const block = BLOCK_SLOT.exec(text);
    if (block !== null) {
      const [min, max] = [Number(block[2]), Number(block[3])];
      if (min > max) fail(`template slot ${block[1]} has min ${min} above max ${max}`);
      return { kind: "block", name: block[1], min, max, text };
    }
    const parts = text.split(new RegExp(INLINE_SLOT, "g"));
    if (parts.some((part) => part.includes("{{") || part.includes("}}"))) {
      fail(`template line ${JSON.stringify(text)} has a malformed slot`);
    }
    if (parts.length > 1) {
      return { kind: "inline", pattern: new RegExp(`^${parts.map(escapeRegExp).join("(.+?)")}$`), text };
    }
    return { kind: "fixed", text };
  });
  lines.forEach((line, index) => {
    if (line.kind === "block" && lines[index + 1]?.kind === "block") {
      fail(`template slots ${line.name} and ${lines[index + 1].name} must not touch`);
    }
  });
  return { limit: Number(limit[1]), width: Number(width[1]), lines };
}

function templateLineMatches(entry, text) {
  return entry.kind === "fixed" ? text === entry.text : entry.pattern.test(text);
}

/** The AGENTS.md that a fixture gets from a committed copy: the copy without its author line. */
export function fixtureAgentsText(copySource) {
  const [first, ...rest] = copySource.split("\n");
  return AUTHOR_LINE.test(first) ? rest.join("\n") : copySource;
}

/** Returns the ways a filled copy breaks the template; an empty list means it follows it. */
export function checkFilledCopy(templateSource, copySource) {
  const template = parseTemplate(templateSource);
  const problems = [];
  if (!copySource.endsWith("\n")) problems.push("the copy must end with a newline");
  copySource
    .replace(/\n$/, "")
    .split("\n")
    .forEach((text, index) => {
      const columns = [...text].length;
      if (columns > template.width) {
        problems.push(`line ${index + 1} has ${columns} columns; the limit is ${template.width}`);
      }
    });
  // The structure and the line limit apply to what the fixture gets: the copy without its author line.
  const lines = fixtureAgentsText(copySource).replace(/\n$/, "").split("\n");
  if (lines.length > template.limit) {
    problems.push(`the copy has ${lines.length} lines; the limit is ${template.limit}`);
  }
  if (copySource.includes("{{")) problems.push("the copy has an unfilled {{slot}}");
  let at = 0;
  for (const [index, entry] of template.lines.entries()) {
    if (entry.kind !== "block") {
      if (at >= lines.length || !templateLineMatches(entry, lines[at])) {
        problems.push(
          `line ${at + 1}: the template has ${JSON.stringify(entry.text)}, the copy has ${JSON.stringify(lines[at] ?? "<end of file>")}`,
        );
        return problems;
      }
      at += 1;
      continue;
    }
    const next = template.lines[index + 1];
    let count = 0;
    while (at < lines.length && count < entry.max && !(next !== undefined && templateLineMatches(next, lines[at]))) {
      if (lines[at].trim() === "") {
        problems.push(`line ${at + 1}: slot ${entry.name} has an empty line`);
        return problems;
      }
      at += 1;
      count += 1;
    }
    if (count < entry.min) {
      problems.push(`slot ${entry.name} has ${count} lines; it needs at least ${entry.min}`);
      return problems;
    }
  }
  if (at < lines.length) {
    problems.push(`line ${at + 1}: the copy goes on after the template ends`);
  }
  return problems;
}

/** Checks both committed copies against the template; throws on the first copy that breaks it. */
export function checkAgentsFiles() {
  const template = fs.readFileSync(TEMPLATE_PATH, "utf8");
  for (const fixture of FIXTURES) {
    const problems = checkFilledCopy(template, fs.readFileSync(path.join(D8_DIR, fixture.agents), "utf8"));
    if (problems.length > 0) {
      fail(`benchmarks/d8/${fixture.agents} does not follow the template: ${problems.join("; ")}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Processes and paths
// ---------------------------------------------------------------------------

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * The environment for every child process. It drops GIT_* (so Git never sees
 * this worktree's index or directory), npm's per-run variables from a parent
 * `npm run` except the cache settings, and every PATH entry inside the
 * repository, so no fixture command can fall back to a repository binary. The
 * folder of the running Node comes first on PATH, so `node`, `npm`, and every
 * script that they start use the pinned Node.
 */
export function cleanEnv(env = process.env, roots = repositoryRoots(), extra = {}, nodeBin = path.dirname(process.execPath)) {
  const keep = new Set(["npm_config_cache", "npm_config_userconfig"]);
  const clean = Object.fromEntries(
    Object.entries(env).filter(([name]) => {
      if (name.startsWith("GIT_") || name === "INIT_CWD") return false;
      return !name.toLowerCase().startsWith("npm_") || keep.has(name.toLowerCase());
    }),
  );
  const outsideRepository = (entry) => entry !== "" && !roots.some((root) => inside(root, path.resolve(entry)));
  const entries = (env.PATH ?? "").split(path.delimiter).filter(outsideRepository);
  const pathValue = [...new Set([nodeBin, ...entries].filter(outsideRepository))].join(path.delimiter);
  return {
    ...clean,
    PATH: pathValue,
    CI: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
    ...extra,
  };
}

// The variables of the proof's development server. `next dev` adds its agent
// rules block to AGENTS.md when a variable such as CLAUDECODE or AI_AGENT
// names an AI agent, so the server gets an allowlist, as the D8 runner's agent
// does, and the fixture's AGENTS.md stays as the freeze made it. The repository
// lanes that start `next dev` share the allowlist (DEV_SERVER_ENV_NAMES).

/** The environment of the proof's development server: cleanEnv without any variable outside DEV_SERVER_ENV_NAMES. */
export function devEnv(env = process.env, roots = repositoryRoots(), nodeBin = path.dirname(process.execPath)) {
  return pickDevServerEnv(cleanEnv(env, roots, {}, nodeBin));
}

// A macOS sandbox profile that denies the network: no connection to another
// host and no name lookup. Child processes inherit it. It allows sockets on
// the loopback interface, because Turbopack runs webpack loaders (the twin's
// React Compiler) in Node processes that it reaches through a local port.
// The offline installs, the lint, and both builds run under it with
// --network-off; the browser spec starts the browser, so it runs outside.
export const NETWORK_OFF_PROFILE = [
  "(version 1)",
  "(allow default)",
  "(deny network*)",
  '(allow network-bind (local ip "localhost:*"))',
  '(allow network-inbound (local ip "localhost:*"))',
  '(allow network-outbound (remote ip "localhost:*"))',
].join("");
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

export function networkOffCommand(command, args, platform = process.platform) {
  if (platform !== "darwin" || !fs.existsSync(SANDBOX_EXEC)) {
    fail("--network-off needs macOS sandbox-exec; on another system, run the command where the OS denies the network");
  }
  return [SANDBOX_EXEC, ["-p", NETWORK_OFF_PROFILE, command, ...args]];
}

// Returns stdout when `capture` is set; with `stderr` too, stdout and then stderr.
function run(command, args, { cwd, capture = false, stderr = false, env, networkOff = false } = {}) {
  const [file, argv] = networkOff ? networkOffCommand(command, args) : [command, args];
  const result = spawnSync(file, argv, {
    cwd,
    env: env ?? cleanEnv(),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    const where = cwd === undefined ? "" : ` in ${path.basename(cwd)}`;
    const network = networkOff ? " (network off)" : "";
    fail(
      `${path.basename(command)} ${args.join(" ")}${where}${network} exited ${result.status ?? result.signal}\n${capture ? `${result.stdout}${result.stderr}` : ""}`,
    );
  }
  return stderr ? `${result.stdout}${result.stderr}` : (result.stdout ?? "");
}

function git(args, root = ROOT) {
  return run("git", args, { cwd: root, capture: true, env: cleanEnv(process.env, [root]) });
}

let cachedRoots;
/** The repository folders a fixture must never reach: this tree and its main checkout, raw and resolved. */
export function repositoryRoots() {
  if (cachedRoots !== undefined) return cachedRoots;
  const roots = [ROOT];
  try {
    const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
    roots.push(path.dirname(common));
  } catch {
    // Not a Git checkout: the tree itself is the whole repository.
  }
  cachedRoots = [...new Set(roots.flatMap((root) => [root, fs.realpathSync(root)]))];
  return cachedRoots;
}

/** Resolves --out: it must be empty (or new) and outside the repository. */
export function prepareOut(out, roots = repositoryRoots()) {
  const absolute = path.resolve(out);
  if (fs.existsSync(absolute)) {
    if (!fs.statSync(absolute).isDirectory() || fs.readdirSync(absolute).length > 0) {
      fail(`--out ${absolute} must be an empty folder`);
    }
  }
  const lexicalHit = roots.find((root) => inside(root, absolute));
  if (lexicalHit !== undefined) fail(`--out must be outside the repository; it is inside ${lexicalHit}`);
  // Resolve the links of the part that exists before the folder is made: a
  // link into the repository made a folder there before it failed, and the
  // lane write check found it (nxhx-s8y.1.124).
  const failInside = (resolved) => {
    const realHit = roots.find((root) => inside(root, resolved));
    if (realHit !== undefined) fail(`--out must be outside the repository; it resolves inside ${realHit}`);
  };
  let existing = absolute;
  while (!fs.existsSync(existing)) existing = path.dirname(existing);
  failInside(path.join(fs.realpathSync(existing), path.relative(existing, absolute)));
  fs.mkdirSync(absolute, { recursive: true });
  // Look again: a link can change between the two looks.
  const real = fs.realpathSync(absolute);
  failInside(real);
  return real;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function sortedObject(value) {
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)));
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

// ---------------------------------------------------------------------------
// Provenance
// ---------------------------------------------------------------------------

/** The Node version that the fixtures need: the baseline in support_matrix.json. */
export function pinnedNode(root = ROOT) {
  const version = readJson(path.join(root, "support_matrix.json")).toolchain?.node?.baselineVersion;
  if (typeof version !== "string") fail("support_matrix.json no longer names toolchain.node.baselineVersion");
  return version;
}

/** Fails unless `version` is the pinned Node, so every fixture is made and built with one Node. */
export function checkNode(version, pinned = pinnedNode()) {
  if (version !== pinned) {
    fail(
      `the D8 fixtures need Node ${pinned} (toolchain.node.baselineVersion in support_matrix.json), not Node ${version}; run the command with Node ${pinned}`,
    );
  }
}

/**
 * Parses `git status --porcelain=v1 -z` into { status, path } entries. A
 * rename or copy names its old path as the next field, which is skipped.
 */
export function parseStatus(output) {
  const fields = output.split("\0");
  const changes = [];
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    if (field === "") continue;
    const status = field.slice(0, 2);
    changes.push({ status: status.trim(), path: field.slice(3) });
    if (status.includes("R") || status.includes("C")) index += 1;
  }
  return changes;
}

/**
 * Records the source of the artifacts: the commit and its tree. The artifacts
 * come from the working tree, so a change that is not committed fails, unless
 * `allowDirty` is set; then each change and its SHA-256 are recorded, and the
 * record says that the tree was not clean.
 */
export function sourceRecord({ allowDirty = false, status = git(["status", "--porcelain=v1", "-z", "--untracked-files=all"]) } = {}) {
  const changes = parseStatus(status);
  if (changes.length > 0 && !allowDirty) {
    const shown = changes.slice(0, 20).map((change) => `${change.status} ${change.path}`).join("\n  ");
    fail(
      `the working tree has ${changes.length} uncommitted changes, and the fixtures are made from the working tree. Commit or remove them first (--allow-dirty makes a trial run and records them):\n  ${shown}`,
    );
  }
  const record = {
    commit: git(["rev-parse", "HEAD"]).trim(),
    tree: git(["rev-parse", "HEAD^{tree}"]).trim(),
    clean: changes.length === 0,
  };
  if (changes.length > 0) {
    record.changes = changes.map((change) => {
      const file = path.join(ROOT, change.path);
      return fs.existsSync(file) && fs.statSync(file).isFile() ? { ...change, sha256: sha256(file) } : change;
    });
  }
  return record;
}

/**
 * Lists each file of the fixtures' frozen inputs whose hash is not the one in
 * benchmarks/freeze.json, so a fixture never copies a changed twin or AGENTS.md.
 */
export function frozenInputProblems(root = ROOT, manifest = readJson(path.join(root, FREEZE_MANIFEST))) {
  const frozenPaths = new Set(Object.values(manifest.frozen ?? {}).flat());
  const recorded = new Map((manifest.files ?? []).map((item) => [item.path, item.sha256]));
  const problems = [];
  for (const folder of FROZEN_FIXTURE_INPUTS) {
    if (!frozenPaths.has(folder)) {
      problems.push(`${folder} is not a frozen folder in ${FREEZE_MANIFEST}`);
      continue;
    }
    const actual = new Map(hashFrozenFiles([folder], root).map((item) => [item.path, item.sha256]));
    for (const [file, hash] of actual) {
      if (!recorded.has(file)) problems.push(`not in ${FREEZE_MANIFEST}: ${file}`);
      else if (recorded.get(file) !== hash) problems.push(`changed since the freeze: ${file}`);
    }
    for (const file of recorded.keys()) {
      if (file.startsWith(folder) && !actual.has(file)) problems.push(`missing: ${file}`);
    }
  }
  return problems;
}

function checkFrozenInputs() {
  const problems = frozenInputProblems();
  if (problems.length > 0) {
    fail(
      `the fixtures copy frozen files that do not match ${FREEZE_MANIFEST} (see docs/dx-benchmark.md#freeze):\n  ${problems.join("\n  ")}`,
    );
  }
}

// Words that would tell the agent that its app is one side of a measured pair,
// or how the pair is measured: the twin, the benchmark and its frozen inputs,
// the benchmark's own files, and the measure names D1 to D8 (and `d8`; a
// lowercase `d3` is a common library name). The fixtures leave out the pages
// that use them (LEFT_OUT_DOCS and the READMEs), so a file that a fixture
// copies must not use them either. Each pattern reads one name of a line with
// its words split, so it also finds a word inside an identifier.
const CONTEXT_WORDS = Object.freeze([
  /\btwin(?:s|ned|ning)?\b/i,
  /\bdx[- ]?(?:areas|benchmark|mistakes|tokens)\b/i,
  /(?<![\w-])D[1-8](?![\w-])/,
  /(?<![\w-])d8(?!\w)/,
]);
const BENCHMARK_WORDS = Object.freeze([
  ...CONTEXT_WORDS,
  // benchmark, benchmarks, benchmarked, benchmarking
  /\bbenchmark/i,
  /\bfreez(?:e|es|ing)\b/i,
  /\bfrozen\b/i,
]);
// An allowlist entry lets one line pass that uses "benchmark", "freeze", or
// "frozen" about something else, such as the evidence that an output profile
// needs. These names always mean the benchmark itself, so no entry may hold
// one: the twin (also by the folder name of a twin), the pair, a benchmark
// file such as dx-tokens, and a measure from D1 to D8.
const REFUSED_IN_ALLOWLIST = Object.freeze([
  ...CONTEXT_WORDS,
  /\bpair(?:s|ed)?\b/i,
  /\b(?:commerce|field-ledger)-ts\b/i,
]);
// `Object.freeze` and `Object.isFrozen` are ordinary code, so they do not count.
const ORDINARY_CODE = /\bObject\.(?:freeze|isFrozen)\b/g;
// A name: an identifier, a word, or a hyphenated name such as dx-tokens.
const NAME = /[\w$]+(?:-[\w$]+)*/g;
// A hexadecimal number such as 0xD8 is not a name.
const HEX_NUMBER = /^0x[\da-f]+$/i;
// npm writes the lockfile from the registry's package data, which the app does
// not author. One package there lists a "benchmarks" workspace.
const BENCHMARK_WORDS_SKIP = new Set(["package-lock.json"]);

/** The words of a name, split at camelCase and snake_case: haxeTwin gives "haxe Twin", TWIN_DIR "TWIN DIR", runD8 "run D8". */
function nameWords(name) {
  return name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .replace(/(\d)([A-Z][a-z])/g, "$1 $2")
    .replaceAll("_", " ");
}

/** Returns the first name in `text` whose words match one of `patterns`, or null. */
function firstMatchingName(text, patterns) {
  for (const name of text.replace(ORDINARY_CODE, " ").match(NAME) ?? []) {
    if (HEX_NUMBER.test(name)) continue;
    const words = nameWords(name);
    if (patterns.some((pattern) => pattern.test(words))) return name;
  }
  return null;
}

/** Returns the first name in `text` that names the benchmark, such as `twin` or `haxeTwin`, or null. */
export function benchmarkWord(text) {
  return firstMatchingName(text, BENCHMARK_WORDS);
}

/**
 * Returns the first name in the line of an allowlist entry that names the
 * benchmark itself, such as `twin`, `pair`, or `D8`, or null. The scan
 * refuses an entry with such a name.
 */
export function refusedAllowlistWord(line) {
  return firstMatchingName(line, REFUSED_IN_ALLOWLIST);
}

/**
 * Lists each line that names the benchmark in the files that `fixture`
 * copies from the repository: the text files that Git tracks in its source
 * and in each tree of `alsoCopies`, less the `omit` list of each tree and the
 * npm lockfile. A file with a NUL byte in its first 8000 bytes is binary and
 * is not read. A line that a tree lists in `allowed` (see SHIPPED_DOCS_TREE)
 * passes once for each entry, and an entry that no line matches is listed
 * too, so the allowlist cannot keep a line that has gone. An entry whose line
 * names the benchmark itself (see REFUSED_IN_ALLOWLIST) is listed and lets
 * no line pass.
 */
export function benchmarkWordProblems(fixture, { root = ROOT } = {}) {
  const problems = [];
  // The fixture's own folder is the first tree (its source and omit), so one tree alone can be passed too.
  for (const tree of [fixture, ...(fixture.alsoCopies ?? [])]) {
    const listed = git(["ls-files", "-z", "--", tree.source], root).split("\0").filter(Boolean);
    if (listed.length === 0) problems.push(`${tree.source} has no tracked files to read`);
    const unmatched = [];
    for (const allowed of tree.allowed ?? []) {
      const word = refusedAllowlistWord(allowed.line);
      if (word === null) unmatched.push(allowed);
      else problems.push(`${tree.source}/${allowed.file}: the allowlist entry ${JSON.stringify(allowed.line)} names the benchmark itself (${JSON.stringify(word)}), so no entry may allow it; reword the line`);
    }
    for (const file of listed) {
      const relative = toPosix(path.relative(path.join(root, tree.source), path.join(root, file)));
      if (tree.omit.includes(relative) || BENCHMARK_WORDS_SKIP.has(relative)) continue;
      const bytes = fs.readFileSync(path.join(root, file));
      if (bytes.subarray(0, 8000).includes(0)) continue;
      for (const [index, line] of bytes.toString("utf8").split("\n").entries()) {
        const word = benchmarkWord(line);
        if (word === null) continue;
        const text = line.trim().replace(/\s+/g, " ");
        const entry = unmatched.findIndex((allowed) => allowed.file === relative && allowed.line === text);
        if (entry >= 0) unmatched.splice(entry, 1);
        else problems.push(`${file}:${index + 1}: names the benchmark (${JSON.stringify(word)})`);
      }
    }
    for (const allowed of unmatched) {
      problems.push(`${tree.source}/${allowed.file}: the allowlist entry ${JSON.stringify(allowed.line)} matches no line that names the benchmark; remove it`);
    }
  }
  return problems;
}

function checkBenchmarkWords() {
  const problems = FIXTURES.flatMap((fixture) => benchmarkWordProblems(fixture));
  if (problems.length > 0) {
    fail(
      `a fixture would copy a file that names the benchmark, so the agent could learn how it is measured; reword the line (and remove an allowlist entry that matches no line or names the benchmark itself):\n  ${problems.join("\n  ")}`,
    );
  }
}

/**
 * Lists every file under `root` as { path, sha256 } (or { path, link } for a
 * symbolic link), sorted by path, leaving out each folder named in `skip`.
 */
export function listTree(root, skip = new Set()) {
  const entries = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      const relative = toPosix(path.relative(root, absolute));
      if (entry.isSymbolicLink()) entries.push({ path: relative, link: fs.readlinkSync(absolute) });
      else if (entry.isDirectory()) {
        if (!skip.has(entry.name)) visit(absolute);
      } else if (entry.isFile()) entries.push({ path: relative, sha256: sha256(absolute) });
      else fail(`${relative} is not a regular file, folder, or link`);
    }
  };
  visit(root);
  return entries.sort((left, right) => compareText(left.path, right.path));
}

/**
 * The SHA-256 of a file list: of one line per file, `<sha256>  <path>` as
 * `sha256sum` prints it (`link <target>  <path>` for a link), in byte order of
 * the paths. So `find . -type f | sed 's|^\./||' | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256`
 * gives the same value for a folder with no links.
 */
export function digestTree(entries) {
  const listing = entries.map((entry) => `${entry.sha256 ?? `link ${entry.link}`}  ${entry.path}\n`).join("");
  return { sha256: crypto.createHash("sha256").update(listing).digest("hex"), files: entries.length };
}

// The Haxe that lix selects in the fixture from its .haxerc.
function haxeVersion(app) {
  const output = run(path.join(app, "node_modules/.bin/haxe"), ["--version"], { cwd: app, capture: true, stderr: true });
  const version = /\d+\.\d+\.\d+\S*/.exec(output);
  if (version === null) fail(`haxe --version printed no version in field-ledger:\n${output}`);
  return version[0];
}

/** The toolchain that made and builds the fixtures. */
function toolchainRecord(fieldLedgerApp) {
  const node = run("node", ["--version"], { capture: true }).trim();
  checkNode(node.replace(/^v/, ""));
  return {
    node: process.versions.node,
    npm: run("npm", ["--version"], { capture: true }).trim(),
    haxe: haxeVersion(fieldLedgerApp),
    os: { platform: process.platform, release: os.release(), arch: process.arch },
  };
}

// ---------------------------------------------------------------------------
// Packing
// ---------------------------------------------------------------------------

function npmPack(directory, destination) {
  const output = run("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", destination, directory], {
    cwd: destination,
    capture: true,
  });
  const packed = JSON.parse(output);
  if (!Array.isArray(packed) || packed.length !== 1) fail(`npm pack of ${directory} did not return one artifact`);
  const [artifact] = packed;
  return {
    id: artifact.id,
    file: path.join(destination, artifact.filename),
    files: artifact.files.map((entry) => entry.path).sort(),
    // The SHA-512 of the tarball, in the form that a lockfile records.
    integrity: artifact.integrity,
  };
}

/**
 * The files under `folder` (a path from `root`) that Git ignores. The
 * dirty-tree check reads `git status`, which shows no ignored file, so a
 * packed input must not depend on one.
 */
export function ignoredFiles(folder, { root = ROOT } = {}) {
  const listed = git(["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", folder], root);
  return listed.split("\0").filter(Boolean).sort(compareText);
}

/**
 * Each file under `folder` that Git ignores, with its size and modification
 * time, one line each. `git status --ignored` shows an ignored folder that
 * already exists, such as a local node_modules or .next, as one line, so it
 * cannot see a write into that folder; this listing changes with each file.
 */
export function ignoredListing(folder, { root = ROOT } = {}) {
  return ignoredFiles(folder, { root }).map((file) => {
    const stats = fs.lstatSync(path.join(root, file), { throwIfNoEntry: false });
    return stats === undefined ? `${file}: gone` : `${file}: ${stats.size} bytes, modified ${stats.mtimeMs}`;
  });
}

/**
 * Copies each file under `folder` (a path from `root`) that Git tracks to
 * `destination`, with its mode, except the paths in `omit` (relative to
 * `folder`). An ignored or untracked file is never copied: `git status`
 * shows no ignored file, so the dirty-tree check could not see one.
 */
export function copyTrackedFolder(folder, destination, { root = ROOT, omit = [] } = {}) {
  const listed = git(["ls-files", "-z", "--", folder], root).split("\0").filter(Boolean);
  if (listed.length === 0) fail(`${folder} has no tracked files`);
  for (const file of listed) {
    const relative = toPosix(path.relative(path.join(root, folder), path.join(root, file)));
    if (omit.includes(relative)) continue;
    const from = path.join(root, file);
    const stats = fs.lstatSync(from);
    if (!stats.isFile()) fail(`${file} is not a regular file`);
    const to = path.join(destination, relative);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    fs.chmodSync(to, stats.mode & 0o777);
  }
}

/** The packed CLI's manifest: its runtime packages, and `typescript` as a peer. */
export function packedCliManifest() {
  const source = readJson(path.join(CLI_DIR, "package.json"));
  const root = readJson(path.join(ROOT, "package.json"));
  return {
    name: source.name,
    version: source.version,
    description: source.description,
    license: "MIT",
    type: "module",
    bin: { nextjshx: "./bin/nextjshx.js" },
    files: ["bin", "dist"],
    dependencies: { "@genes-ts/tooling": root.devDependencies["@genes-ts/tooling"] },
    peerDependencies: { typescript: "6.0.2" },
    engines: source.engines,
  };
}

/**
 * The CLI as a release would ship it: the compiled runtime, a launcher, and a
 * manifest that names its runtime dependencies. tools/cli itself is a
 * workspace that runs from source and borrows the root's dependencies.
 */
function packCli(staging, destination) {
  // The build compiles every TypeScript file in tools/cli/src, so an ignored one would ship unseen.
  const ignored = ignoredFiles("tools/cli/src");
  if (ignored.length > 0) fail(`tools/cli/src holds files that Git ignores, which the CLI build would compile: ${ignored.join(", ")}`);
  run(process.execPath, [path.join(CLI_DIR, "scripts/ensure-build.mjs"), "runtime"], { cwd: ROOT });
  const directory = path.join(staging, "cli");
  fs.mkdirSync(path.join(directory, "bin"), { recursive: true });
  fs.cpSync(path.join(CLI_DIR, ".tmp/src"), path.join(directory, "dist"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, "LICENSE"), path.join(directory, "LICENSE"));
  const launcher = path.join(directory, "bin/nextjshx.js");
  // As tools/cli/bin/nextjshx.js: runCliProcess exits at once after dev (nxhx-s8y.1.134).
  fs.writeFileSync(
    launcher,
    '#!/usr/bin/env node\n\nimport process from "node:process";\n\nimport { runCliProcess } from "../dist/cli.js";\n\nawait runCliProcess(process.argv.slice(2));\n',
  );
  fs.chmodSync(launcher, 0o755);
  const manifest = packedCliManifest();
  writeJson(path.join(directory, "package.json"), manifest);
  const artifact = npmPack(directory, destination);
  const unexpected = artifact.files.filter(
    (file) => !["LICENSE", "package.json", "bin/nextjshx.js"].includes(file) && !/^dist\/[a-z-]+\.(js|d\.ts)$/.test(file),
  );
  if (unexpected.length > 0 || !artifact.files.includes("dist/cli.js")) {
    fail(`the packed CLI has unexpected files (${unexpected.join(", ")}) or no dist/cli.js`);
  }
  return { ...artifact, manifest };
}

/**
 * Fails unless the two docs lists in this file name every tracked page in
 * docs/ exactly once, and name no other file.
 */
export function checkDocsLists(tracked = git(["ls-files", "-z", "--", "docs"]).split("\0").filter(Boolean)) {
  const pages = tracked.map((file) => file.slice("docs/".length));
  const shipped = new Set(SHIPPED_DOCS);
  const problems = [];
  for (const page of pages) {
    const ships = shipped.has(page);
    const leftOut = Object.hasOwn(LEFT_OUT_DOCS, page);
    if (ships && leftOut) problems.push(`docs/${page} is in both lists`);
    if (!ships && !leftOut) problems.push(`docs/${page} is in neither list`);
  }
  for (const page of [...SHIPPED_DOCS, ...Object.keys(LEFT_OUT_DOCS)]) {
    if (!pages.includes(page)) problems.push(`docs/${page} is listed but not tracked`);
  }
  if (problems.length > 0) {
    fail(
      `put each page in SHIPPED_DOCS or LEFT_OUT_DOCS (with the reason) in scripts/benchmarks/d8-fixtures.mjs: ${problems.join("; ")}`,
    );
  }
}

/**
 * The Haxe library in the shape of the archive that a GitHub Release will
 * carry for lix (nxhx-s8y.4.2): haxelib.json, LICENSE, the tracked files of
 * src/, and docs/ with the user guides in SHIPPED_DOCS, unchanged. Gives the
 * folder.
 */
export function stageHaxeLibrary(staging) {
  checkDocsLists();
  const version = readJson(path.join(CLI_DIR, "package.json")).version;
  const directory = path.join(staging, "haxe");
  fs.mkdirSync(directory, { recursive: true });
  copyTrackedFolder(HAXE_SOURCE_TREE.source, path.join(directory, "src"), { omit: HAXE_SOURCE_TREE.omit });
  for (const page of SHIPPED_DOCS) {
    const to = path.join(directory, "docs", page);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(ROOT, "docs", page), to);
  }
  fs.copyFileSync(path.join(ROOT, "LICENSE"), path.join(directory, "LICENSE"));
  writeJson(path.join(directory, "haxelib.json"), {
    name: "nextjshx",
    license: "MIT",
    description: readJson(path.join(ROOT, "package.json")).description,
    version,
    classPath: "src/",
  });
  return directory;
}

function packHaxeLibrary(staging, destination) {
  const directory = stageHaxeLibrary(staging);
  const { version } = readJson(path.join(directory, "haxelib.json"));
  const file = path.join(destination, `nextjshx-haxe-${version}.tar.gz`);
  run("tar", ["-czf", file, "-C", directory, "haxelib.json", "LICENSE", "src", "docs"], { capture: true });
  return { id: `nextjshx-haxe@${version}`, file, version };
}

/** A copy of the tracked files of showcase-ui, for npm pack, which would also pack its ignored files. Gives the folder. */
export function stageShowcaseUi(staging) {
  const directory = path.join(staging, "showcase-ui");
  copyTrackedFolder(toPosix(path.relative(ROOT, SHOWCASE_UI_DIR)), directory);
  return directory;
}

function extract(archive, destination, strip) {
  fs.mkdirSync(destination, { recursive: true });
  run("tar", ["-xzf", archive, "-C", destination, ...(strip ? ["--strip-components", "1"] : [])], { capture: true });
}

// ---------------------------------------------------------------------------
// The fixtures
// ---------------------------------------------------------------------------

export function copyTracked(fixture, destination) {
  copyTrackedFolder(fixture.source, destination, { omit: fixture.omit });
}

function replaceExact(file, from, to) {
  const source = fs.readFileSync(file, "utf8");
  if (source.split(from).length !== 2) {
    fail(`${path.basename(file)} no longer has exactly one ${JSON.stringify(from)}; update the D8 fixture rewrite`);
  }
  fs.writeFileSync(file, source.replace(from, to));
}

// Packages that the example uses but only the workspace root declares: lix
// provides `haxe`, and Next's TypeScript setup needs the type packages.
const ROOT_SUPPLIED = Object.freeze(["@types/node", "@types/react", "@types/react-dom", "lix"]);
// The lines of examples/todoapp-next/next.config.mjs that turn off the two
// blocks that the pinned `next dev` writes into AGENTS.md on every start. The
// fixture keeps them (design decision nxhx-s8y.6.31). Both frozen twins have
// the same lines, comments included (nxhx-s8y.6.32), and so does the commerce
// app; d8-fixtures.test.mjs checks all four configs.
export const AGENT_SETTING_LINES = Object.freeze([
  "  // Keep dev runs clean: otherwise `next dev` writes its agent rules into\n" +
    "  // AGENTS.md each time it starts, for a person, an AI agent, or CI.\n  agentRules: false,\n",
  "    // Keep runs offline and clean: no npm upgrade check, and no upgrade\n" +
    "    // instructions that `next dev` writes into AGENTS.md each time it starts.\n    agentUpgrade: false,\n",
]);

/**
 * Turns the copied workspace example into a standalone app. Each step checks
 * the exact text it replaces, so a change to the example fails here first.
 */
export function makeFieldLedgerStandalone(app, { cliTarball, showcaseVersion, rootDevDependencies }) {
  const supplied = Object.fromEntries(ROOT_SUPPLIED.map((name) => [name, rootDevDependencies[name]]));
  const missing = ROOT_SUPPLIED.filter((name) => typeof supplied[name] !== "string");
  if (missing.length > 0) fail(`the root package.json no longer pins ${missing.join(", ")}`);
  replaceExact(path.join(app, "nextjshx.config.json"), '"../showcase-ui/haxe"', '"showcase-ui/haxe"');
  replaceExact(path.join(app, "styles/app.css"), '@source "../../showcase-ui/src";', '@source "../showcase-ui/src";');
  // Both fixtures keep agentRules: false and experimental.agentUpgrade: false,
  // so `next dev` leaves AGENTS.md as the fixture got it in every run.
  const config = fs.readFileSync(path.join(app, "next.config.mjs"), "utf8");
  for (const lines of AGENT_SETTING_LINES) {
    if (config.split(lines).length !== 2) {
      fail(`next.config.mjs no longer has exactly one ${JSON.stringify(lines)}; update the D8 fixture rewrite`);
    }
  }
  const manifestPath = path.join(app, "package.json");
  const manifest = readJson(manifestPath);
  if (manifest.scripts.dev !== "node ../../scripts/examples/dev-with-styles.mjs") {
    fail("examples/todoapp-next dev script changed; update the D8 fixture rewrite");
  }
  if (manifest.dependencies["@nextjshx/showcase-ui"] !== showcaseVersion) {
    fail("examples/todoapp-next no longer depends on the workspace showcase-ui version");
  }
  // The repository's dev helper also watches Tailwind; standalone, the styles are built once.
  manifest.scripts.dev = "npm run styles && nextjshx dev";
  manifest.dependencies["@nextjshx/showcase-ui"] = "file:showcase-ui";
  const clashes = ROOT_SUPPLIED.filter((name) => name in manifest.devDependencies || name in manifest.dependencies);
  if (clashes.length > 0) fail(`examples/todoapp-next now declares ${clashes.join(", ")}; update the D8 fixture rewrite`);
  manifest.devDependencies = sortedObject({
    ...manifest.devDependencies,
    ...supplied,
    "@nextjshx/cli-internal": `file:vendor/${cliTarball}`,
  });
  writeJson(manifestPath, manifest);
  // The repository's root .gitignore covered these.
  fs.appendFileSync(path.join(app, ".gitignore"), "node_modules/\npublic/styles.css\nnext-env.d.ts\n*.tsbuildinfo\n");
}

// showcase-ui type-checks with the root's `tsc6` alias, which only the
// workspace installs. The fixture installs the registry `typescript`, whose
// command is `tsc`.
const SHOWCASE_TYPECHECK = Object.freeze({ from: "tsc6 --project tsconfig.json --noEmit", to: "tsc --project tsconfig.json --noEmit" });

/**
 * Makes the fixture's showcase-ui type-check with the registry `typescript`
 * that the app installs (`typescript`, the version in the app's manifest).
 * The step checks the exact script and alias that it replaces.
 */
export function makeShowcaseUiStandalone(dir, { typescript, rootTypescript = readJson(path.join(ROOT, "package.json")).devDependencies.typescript }) {
  const manifestPath = path.join(dir, "package.json");
  const manifest = readJson(manifestPath);
  if (manifest.scripts?.typecheck !== SHOWCASE_TYPECHECK.from || manifest.devDependencies?.typescript !== rootTypescript) {
    fail("examples/showcase-ui no longer type-checks with the root's tsc6 alias; update the D8 fixture rewrite");
  }
  manifest.scripts.typecheck = SHOWCASE_TYPECHECK.to;
  manifest.devDependencies.typescript = typescript;
  writeJson(manifestPath, manifest);
}

// Finds the locked package that `name` resolves to from `from`, the way Node does.
function resolveLocked(packages, from, name) {
  let base = from;
  for (;;) {
    const candidate = base === "" ? `node_modules/${name}` : `${base}/node_modules/${name}`;
    if (packages[candidate] !== undefined) return candidate;
    if (base === "") return undefined;
    const parent = base.lastIndexOf("/node_modules/");
    base = parent === -1 ? "" : base.slice(0, parent);
  }
}

function lockedEdges(entry) {
  const optionalPeers = entry.peerDependenciesMeta ?? {};
  return [
    ...Object.keys(entry.dependencies ?? {}),
    ...Object.keys(entry.optionalDependencies ?? {}),
    ...Object.keys(entry.peerDependencies ?? {}).filter((name) => optionalPeers[name]?.optional !== true),
  ];
}

// The fields of the packed CLI's manifest that seedFieldLedgerLock knows. The
// first group goes into the lockfile entry; npm keeps the second group out of
// it. A new field, such as optionalDependencies, can change what npm installs.
const CLI_LOCK_FIELDS = Object.freeze(["version", "license", "dependencies", "bin", "engines", "peerDependencies"]);
const CLI_OTHER_FIELDS = Object.freeze(["name", "description", "type", "files"]);

// What npm writes again in a complete lockfile without a change of the
// installed packages: how each package is reached, and the "./" of a bin path.
const LOCK_FIELDS_NPM_REWRITES = new Set(["dev", "devOptional", "bin"]);

/**
 * Fails if `npm install` changed a package of the starting lockfile. npm does
 * that when a locked version does not satisfy a range that the app names. It
 * then needs registry metadata, so the install would pass only on a computer
 * whose npm cache has that metadata.
 */
export function checkSeedKept(seed, installed) {
  const facts = (entry) =>
    entry && Object.fromEntries(Object.entries(entry).filter(([field]) => !LOCK_FIELDS_NPM_REWRITES.has(field)));
  const changed = [...new Set([...Object.keys(seed.packages), ...Object.keys(installed.packages)])]
    .filter((key) => !isDeepStrictEqual(facts(seed.packages[key]), facts(installed.packages[key])))
    .map((key) => {
      const [before, after] = [facts(seed.packages[key]), facts(installed.packages[key])];
      const name = key || "the app";
      if (before === undefined) return `${name} (not locked -> ${after.version ?? "added"})`;
      if (after === undefined) return `${name} (${before.version ?? "locked"} -> removed)`;
      if (before.version !== after.version) return `${name} (${before.version} -> ${after.version})`;
      const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((field) => !isDeepStrictEqual(before[field], after[field]));
      return `${name} (${fields.join(", ")})`;
    });
  if (changed.length > 0) {
    fail(
      `npm changed the starting lockfile; a likely cause is a range that no longer agrees with the root lockfile: ${changed.slice(0, 10).join(", ")}${changed.length > 10 ? `, and ${changed.length - 10} more` : ""}`,
    );
  }
}

/**
 * Makes the standalone app's starting lockfile from the root lockfile, so the
 * app gets the exact versions the repository tests without a registry lookup:
 * showcase-ui moves into the app, the registry `typescript` replaces the
 * root's `tsc6` alias, the packed CLI gets the entry that npm writes for it,
 * and only the packages that the app reaches are kept (the root lockfile also
 * holds the other workspaces and optional peers such as `@playwright/test`).
 *
 * Every package that the app or the CLI names must be locked. To add a
 * package that the lockfile lacks, npm reads the registry metadata of each of
 * its peers, and an npm cache that `npm ci` filled has the tarballs but no
 * registry metadata. So `npm install --offline` then works with a developer's
 * cache but fails on a new CI runner (nxhx-s8y.6.17).
 */
export function seedFieldLedgerLock(rootLock, manifest, cli) {
  const packages = {};
  for (const [key, value] of Object.entries(rootLock.packages)) {
    if (value.link === true) {
      if (key === "node_modules/@nextjshx/showcase-ui") packages[key] = { resolved: "showcase-ui", link: true };
    } else if (key === "examples/showcase-ui" || key.startsWith("examples/showcase-ui/")) {
      packages[key.slice("examples/".length)] = value;
    } else if (key.startsWith("node_modules/")) {
      packages[key] = value;
    }
  }
  const registryTypescript = rootLock.packages["node_modules/typescript/node_modules/@typescript/old"];
  if (registryTypescript?.name !== "typescript" || registryTypescript.version !== manifest.devDependencies.typescript) {
    fail("the root lockfile no longer pins the registry typescript package that the app names");
  }
  const { name: _typescript, ...typescriptEntry } = registryTypescript;
  packages["node_modules/typescript"] = typescriptEntry;
  // The fixture's showcase-ui names the same registry typescript (makeShowcaseUiStandalone).
  const showcase = packages["showcase-ui"];
  if (showcase?.devDependencies?.typescript !== rootLock.packages[""]?.devDependencies?.typescript) {
    fail("the root lockfile's showcase-ui no longer names the root's typescript alias; update the D8 fixture rewrite");
  }
  packages["showcase-ui"] = { ...showcase, devDependencies: { ...showcase.devDependencies, typescript: manifest.devDependencies.typescript } };
  const resolved = manifest.devDependencies[cli.manifest.name];
  if (!resolved?.startsWith("file:") || !cli.integrity?.startsWith("sha512-")) {
    fail(`the app must name ${cli.manifest.name} as a file: dev dependency, and the packed CLI needs its sha512 integrity`);
  }
  const unknown = Object.keys(cli.manifest).filter((field) => !CLI_LOCK_FIELDS.includes(field) && !CLI_OTHER_FIELDS.includes(field));
  if (unknown.length > 0) {
    fail(`the packed CLI's manifest has ${unknown.join(", ")}, which the starting lockfile does not carry; add each field to CLI_LOCK_FIELDS or CLI_OTHER_FIELDS`);
  }
  const { version, ...carried } = Object.fromEntries(CLI_LOCK_FIELDS.map((field) => [field, cli.manifest[field]]));
  const cliEntry = { version, resolved, integrity: cli.integrity, dev: true, ...carried };
  packages[`node_modules/${cli.manifest.name}`] = cliEntry;
  const roots = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
  const named = new Set([...roots, ...lockedEdges(cliEntry)]);
  const unlocked = [...named].filter((name) => packages[`node_modules/${name}`] === undefined);
  if (unlocked.length > 0) {
    fail(
      `the starting lockfile does not lock ${unlocked.join(", ")}, so npm install --offline would need registry metadata that an npm cache filled by npm ci does not have`,
    );
  }
  const keep = new Set();
  const visit = (from, names) => {
    for (const name of names) {
      const at = resolveLocked(packages, from, name);
      if (at === undefined || keep.has(at)) continue;
      keep.add(at);
      const entry = packages[at];
      if (entry.link === true) {
        keep.add(entry.resolved);
        visit(entry.resolved, lockedEdges(packages[entry.resolved]));
      } else {
        visit(at, lockedEdges(entry));
      }
    }
  };
  visit("", roots);
  const root = {
    name: manifest.name,
    version: manifest.version,
    dependencies: manifest.dependencies,
    devDependencies: manifest.devDependencies,
  };
  return {
    ...rootLock,
    name: manifest.name,
    version: manifest.version,
    packages: { "": root, ...Object.fromEntries(Object.entries(packages).filter(([key]) => keep.has(key))) },
  };
}

const LIX_REDIRECTS = Object.freeze(["HAXE_ROOT", "HAXESHIM_ROOT", "HAXE_LIBCACHE", "HAXESHIM_LIBCACHE"]);

/**
 * The folder where lix keeps Haxe versions and libraries: `~/haxe`. lix also
 * reads the variables of LIX_REDIRECTS, but the agent's environment (agentEnv
 * in d8-runner.mjs) has none of them. If one is set here, this process and
 * the agent would use different libraries, so it fails.
 */
export function lixRoot(env = process.env) {
  const set = LIX_REDIRECTS.filter((name) => env[name] !== undefined);
  if (set.length > 0) fail(`unset ${set.join(" and ")}: lix would use another folder here than in the agent's environment`);
  return path.join(env.HOME ?? os.homedir(), "haxe");
}

/** The folder of lix's library cache, `${HAXE_LIBCACHE}` in an .hxml file. */
export function lixLibraryCache(env = process.env) {
  return path.join(lixRoot(env), "haxe_libraries");
}

const LIX_INSTALL = /^# @install: .* into (\S+)\s*$/;
const LIX_CLASS_PATH = /^-cp \$\{HAXE_LIBCACHE\}\/(\S+)\s*$/;

/**
 * Hashes each Haxe library that the fixture reads from the lix cache, outside
 * the fixture: genes-ts and helder.set. Each .hxml file in `haxe_libraries`
 * names the folder that lix installs (`# @install: ... into <folder>`); its
 * class paths in the cache must lie in that folder. `-cp ${HAXE_LIBCACHE}/...`
 * is the one form of a variable that this check reads, so any other line with
 * a variable fails. Gives, for each library, the folder in the cache and its
 * tree hash.
 */
export function haxeLibraryRecords(app, { cache = lixLibraryCache() } = {}) {
  const folder = path.join(app, "haxe_libraries");
  const records = [];
  for (const file of fs.readdirSync(folder).filter((name) => name.endsWith(".hxml")).sort(compareText)) {
    const lines = fs.readFileSync(path.join(folder, file), "utf8").split("\n");
    const installs = lines.map((line) => LIX_INSTALL.exec(line)?.[1]).filter((install) => install !== undefined);
    for (const install of installs) {
      if (path.isAbsolute(install) || install.split("/").includes("..")) fail(`haxe_libraries/${file} installs into ${install}, outside the lix cache`);
    }
    for (const line of lines) {
      const classPath = LIX_CLASS_PATH.exec(line)?.[1];
      if (line.includes("${") && (classPath === undefined || classPath.includes("${") || classPath.split("/").includes(".."))) {
        fail(`haxe_libraries/${file} has a variable in a form that the record cannot check: ${line.trim()}`);
      }
      if (classPath !== undefined && !installs.some((install) => classPath === install || classPath.startsWith(`${install}/`))) {
        fail(`haxe_libraries/${file} reads \${HAXE_LIBCACHE}/${classPath} outside each library that it installs`);
      }
    }
    for (const install of installs) {
      const where = path.join(cache, install);
      if (!fs.existsSync(where) || !fs.statSync(where).isDirectory()) {
        fail(`${install} is not in the lix cache; run npx --no-install lix download in the repository first`);
      }
      records.push({ library: file.slice(0, -".hxml".length), in: install, ...digestTree(listTree(where)) });
    }
  }
  return records;
}

function haxeLibraryHxml(version) {
  return [
    `# NextJsHx Haxe library ${version}, unpacked from its packed archive. No network.`,
    `-cp ${HAXE_LIBRARY_DIR}/src`,
    `-D nextjshx=${version}`,
    "",
  ].join("\n");
}

function createFieldLedger(fixture, app, artifacts, { networkOff }) {
  copyTracked(fixture, app);
  fs.mkdirSync(path.join(app, "vendor"));
  fs.copyFileSync(artifacts.cli.file, path.join(app, "vendor", path.basename(artifacts.cli.file)));
  extract(artifacts.haxe.file, path.join(app, HAXE_LIBRARY_DIR), false);
  extract(artifacts.showcaseUi.file, path.join(app, "showcase-ui"), true);
  for (const file of SHOWCASE_UI_TREE.omit) fs.rmSync(path.join(app, "showcase-ui", file), { force: true });
  fs.copyFileSync(path.join(ROOT, ".haxerc"), path.join(app, ".haxerc"));
  fs.mkdirSync(path.join(app, "haxe_libraries"));
  for (const library of ["genes-ts.hxml", "helder.set.hxml"]) {
    fs.copyFileSync(path.join(ROOT, "haxe_libraries", library), path.join(app, "haxe_libraries", library));
  }
  fs.writeFileSync(path.join(app, "haxe_libraries/nextjshx.hxml"), haxeLibraryHxml(artifacts.haxe.version));
  makeFieldLedgerStandalone(app, {
    cliTarball: path.basename(artifacts.cli.file),
    showcaseVersion: readJson(path.join(SHOWCASE_UI_DIR, "package.json")).version,
    rootDevDependencies: readJson(path.join(ROOT, "package.json")).devDependencies,
  });
  // The example has no lockfile of its own outside the workspace. npm starts from the root
  // lockfile, so the app gets the versions the repository tests, and prunes it to the app.
  const manifest = readJson(path.join(app, "package.json"));
  makeShowcaseUiStandalone(path.join(app, "showcase-ui"), { typescript: manifest.devDependencies.typescript });
  const lockfile = path.join(app, "package-lock.json");
  writeJson(lockfile, seedFieldLedgerLock(readJson(path.join(ROOT, "package-lock.json")), manifest, artifacts.cli));
  // Read back, so the comparison has no field that JSON leaves out.
  const seed = readJson(lockfile);
  run("npm", ["install", "--offline", "--ignore-scripts"], { cwd: app, networkOff });
  checkSeedKept(seed, readJson(lockfile));
}

function createTwin(fixture, app, { networkOff }) {
  copyTracked(fixture, app);
  run("npm", ["ci", "--offline", "--ignore-scripts"], { cwd: app, networkOff });
}

function removeGitMetadata(root) {
  let removed = 0;
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.name === ".git") {
        fs.rmSync(absolute, { recursive: true, force: true });
        removed += 1;
      } else if (entry.isDirectory()) {
        visit(absolute);
      }
    }
  };
  visit(root);
  return removed;
}

// ---------------------------------------------------------------------------
// Isolation
// ---------------------------------------------------------------------------

const SCAN_LIMIT = 32 * 1024 * 1024;
// The only files that may be too large to read: native binaries at these
// paths in node_modules, such as the Next.js compiler. Any other large file fails.
const KNOWN_LARGE_BINARIES = Object.freeze([/^node_modules\/@next\/swc-[a-z0-9-]+\/next-swc\.[a-z0-9-]+\.node$/]);
// The first bytes of a native binary: ELF, Mach-O (both byte orders), a
// universal Mach-O, and a Windows PE file.
const NATIVE_MAGIC = Object.freeze(
  ["7f454c46", "cffaedfe", "feedfacf", "cafebabe", "4d5a"].map((hex) => Buffer.from(hex, "hex")),
);
// Generated or installed trees: absolute paths are checked there, relative ones are not.
const RELATIVE_SCAN_SKIP = new Set(["node_modules", ".next", ".nextjshx", "src-gen", ".e2e", ".data"]);
// The shipped docs are repository pages copied unchanged. Their code examples
// import from an example app, such as `../../../../src-gen/`, so only their
// absolute paths are checked.
const RELATIVE_SCAN_SKIP_PATHS = new Set([SHIPPED_DOCS_DIR]);

// The build output of `next build` and `next dev`. A file there over the scan
// limit, such as a Turbopack cache file that `next dev` writes, is read in
// parts, so the check still reads each byte of it for absolute paths.
const READ_IN_PARTS = /^\.next\//;

// Whether `bytes` names `needle.folder`. In a part of a larger file (`last`
// false), a match that ends at the end of the part is left to the next part,
// which holds the byte after it.
function namesFolder(bytes, needle, last = true) {
  for (let at = bytes.indexOf(needle.bytes); at !== -1; at = bytes.indexOf(needle.bytes, at + 1)) {
    if (!last && at + needle.bytes.length >= bytes.length) return false;
    if (needle.boundary.test(bytes.subarray(at, at + needle.bytes.length + 1).toString("latin1"))) return true;
  }
  return false;
}

// The folders that a file of `size` bytes names, read in parts of SCAN_LIMIT
// bytes. Each part starts with the end of the part before it, so a name
// across two parts is found too.
function foldersNamedInParts(file, size, needles) {
  const found = new Set();
  const carry = Math.max(0, ...needles.map((needle) => needle.bytes.length)) + 1;
  const buffer = Buffer.alloc(carry + SCAN_LIMIT);
  const descriptor = fs.openSync(file, "r");
  try {
    let kept = 0;
    let position = 0;
    for (;;) {
      const read = fs.readSync(descriptor, buffer, kept, SCAN_LIMIT, position);
      position += read;
      const part = buffer.subarray(0, kept + read);
      const last = read === 0 || position >= size;
      for (const needle of needles) if (namesFolder(part, needle, last)) found.add(needle.folder);
      if (last) break;
      const tail = Buffer.from(part.subarray(Math.max(0, part.length - carry)));
      tail.copy(buffer, 0);
      kept = tail.length;
    }
  } finally {
    fs.closeSync(descriptor);
  }
  return [...found];
}

function isNativeBinary(file) {
  const head = Buffer.alloc(4);
  const descriptor = fs.openSync(file, "r");
  try {
    fs.readSync(descriptor, head, 0, head.length, 0);
  } finally {
    fs.closeSync(descriptor);
  }
  return NATIVE_MAGIC.some((magic) => head.subarray(0, magic.length).equals(magic));
}

// A path climbs once for each `..` segment. These patterns find three forms:
//
// - a run of segments at the start of a path, after any `./` segments:
//   `../x`, `'../..'`, `./../x`, `..\x`, `"..\\x"` in a string literal, `cd ..`;
// - a run that a string or a template adds to a folder: `__dirname + "/../.."`,
//   `${dir}/../..`, `$DIR/../..` and `$(dirname "$0")/..` in a shell script;
// - a run of string arguments that are only segments, as in path.join or
//   path.resolve: `"..", ".."`, `"./..", ".."`, `"/..", "/.."`.
//
// A `..` after a name (`a/..`) is not counted. A path that a program builds in
// another way, for example from a variable that holds "..", is not found.
const CLIMB_RUN = /(?<![\w.\/\\-])(?:\.(?:\/|\\\\?))*(?:\.\.(?:\/|\\\\?|(?=["'`\s]|$)))+/gm;
const CLIMB_SUFFIX = /(?<=["'`})]|\$\w+)(?:\/|\\\\?)(?:\.(?:\/|\\\\?))*(?:\.\.(?:\/|\\\\?|(?=["'`\s]|$)))+/gm;
const CLIMB_ARGUMENTS =
  /(?:(["'`])(?:\/|\\\\?)?(?:\.(?:\/|\\\\?))*(?:\.\.(?:\/|\\\\?)?)+\1\s*,\s*)+(["'`])(?:\/|\\\\?)?(?:\.(?:\/|\\\\?))*(?:\.\.(?:\/|\\\\?)?)+\2/g;

/** Returns the first relative path in `text` that climbs more than `depth` folders, or null. */
export function climbingPath(text, depth) {
  for (const pattern of [CLIMB_RUN, CLIMB_SUFFIX, CLIMB_ARGUMENTS]) {
    for (const match of text.matchAll(pattern)) {
      if (match[0].split("..").length - 1 > depth) return match[0];
    }
  }
  return null;
}

/**
 * Lists every way `root` reaches outside itself: a symbolic link that resolves
 * outside it, Git metadata, a file that names a forbidden folder by its
 * absolute path, an authored file whose relative path climbs above the
 * fixture, or a file too large to scan that is not a known native binary in
 * node_modules. Forbidden folders are the repository and the other fixture.
 * Each known binary that is not scanned is added to `skipped`.
 */
export function isolationProblems(root, forbidden, { skipped = [] } = {}) {
  const problems = [];
  const realRoot = fs.realpathSync(root);
  const needles = [...new Set(forbidden)].map((folder) => ({
    folder,
    bytes: Buffer.from(folder),
    boundary: new RegExp(`${escapeRegExp(folder)}(?![A-Za-z0-9._-])`),
  }));
  const visit = (directory, authored) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      const relative = toPosix(path.relative(root, absolute));
      if (entry.name === ".git") {
        problems.push(`${relative}: Git metadata`);
        continue;
      }
      if (entry.isSymbolicLink()) {
        const target = path.resolve(directory, fs.readlinkSync(absolute));
        let real = target;
        try {
          real = fs.realpathSync(absolute);
        } catch {
          // A dangling link is judged by its written target.
        }
        if (!inside(root, target) || !inside(realRoot, real)) {
          problems.push(`${relative}: symbolic link to ${target} leaves the fixture`);
        }
        continue;
      }
      if (entry.isDirectory()) {
        visit(absolute, authored && !RELATIVE_SCAN_SKIP.has(entry.name) && !RELATIVE_SCAN_SKIP_PATHS.has(relative));
        continue;
      }
      if (!entry.isFile()) {
        problems.push(`${relative}: not a regular file, folder, or link`);
        continue;
      }
      const size = fs.statSync(absolute).size;
      if (size > SCAN_LIMIT) {
        if (KNOWN_LARGE_BINARIES.some((pattern) => pattern.test(relative)) && isNativeBinary(absolute)) {
          skipped.push(relative);
        } else if (READ_IN_PARTS.test(relative)) {
          for (const folder of foldersNamedInParts(absolute, size, needles)) problems.push(`${relative}: names ${folder}`);
        } else {
          problems.push(`${relative}: ${size} bytes, over the 32 MB scan limit, and not a known native binary in node_modules`);
        }
        continue;
      }
      const bytes = fs.readFileSync(absolute);
      for (const needle of needles) {
        if (namesFolder(bytes, needle)) problems.push(`${relative}: names ${needle.folder}`);
      }
      if (authored && !bytes.subarray(0, 8000).includes(0)) {
        const depth = relative.split("/").length - 1;
        const climb = climbingPath(bytes.toString("utf8"), depth);
        if (climb !== null) problems.push(`${relative}: relative path ${JSON.stringify(climb)} climbs out of the fixture`);
      }
    }
  };
  visit(root, true);
  return problems;
}

function checkIsolation(fixtures) {
  const roots = repositoryRoots();
  for (const fixture of fixtures) {
    const others = fixtures.filter((other) => other !== fixture).map((other) => other.app);
    const skipped = [];
    const problems = isolationProblems(fixture.app, [...roots, ...others], { skipped });
    if (problems.length > 0) {
      const shown = problems.slice(0, 20).join("\n  ");
      fail(`${fixture.name} is not isolated (${problems.length} problems):\n  ${shown}`);
    }
    for (const file of skipped) {
      console.log(`[d8-fixtures] ${fixture.name}: not scanned, a known native binary over 32 MB: ${file}`);
    }
    console.log(`[d8-fixtures] ${fixture.name}: isolated (no link, path, or Git metadata reaches out)`);
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export function createFixtures(outInput, { allowDirty = false, networkOff = false } = {}) {
  checkNode(process.versions.node);
  lixRoot();
  // Fails before any work when this system has no sandbox for --network-off.
  if (networkOff) networkOffCommand("true", []);
  const source = sourceRecord({ allowDirty });
  if (!source.clean) {
    console.log(`[d8-fixtures] WARNING: ${source.changes.length} uncommitted changes (--allow-dirty); this is a trial run`);
  }
  checkAgentsFiles();
  checkFrozenInputs();
  checkBenchmarkWords();
  const out = prepareOut(outInput);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-d8-pack-"));
  try {
    const packs = path.join(staging, "packs");
    fs.mkdirSync(packs);
    const artifacts = {
      cli: packCli(staging, packs),
      haxe: packHaxeLibrary(staging, packs),
      showcaseUi: npmPack(stageShowcaseUi(staging), packs),
    };
    for (const artifact of Object.values(artifacts)) console.log(`[d8-fixtures] packed ${artifact.id}`);
    const fixtures = FIXTURES.map((fixture) => ({ ...fixture, app: path.join(out, fixture.name) }));
    for (const fixture of fixtures) {
      fs.mkdirSync(fixture.app);
      if (fixture.name === "field-ledger") {
        createFieldLedger(fixture, fixture.app, artifacts, { networkOff });
      } else {
        createTwin(fixture, fixture.app, { networkOff });
      }
      const copy = fs.readFileSync(path.join(D8_DIR, fixture.agents), "utf8");
      fs.writeFileSync(path.join(fixture.app, "AGENTS.md"), fixtureAgentsText(copy));
      const removed = removeGitMetadata(fixture.app);
      const network = networkOff ? " with the network off" : "";
      console.log(`[d8-fixtures] ${fixture.name}: installed offline${network}${removed > 0 ? `; removed ${removed} Git folders` : ""}`);
    }
    checkIsolation(fixtures);
    const fieldLedger = fixtures.find((fixture) => fixture.name === "field-ledger");
    const docs = listTree(path.join(fieldLedger.app, SHIPPED_DOCS_DIR));
    writeJson(path.join(out, "d8-fixtures.json"), {
      schemaVersion: 2,
      source,
      freezeManifestSha256: sha256(path.join(ROOT, FREEZE_MANIFEST)),
      toolchain: toolchainRecord(fieldLedger.app),
      // The Haxe libraries that Field Ledger reads from the lix cache, outside the fixture.
      haxeLibraries: haxeLibraryRecords(fieldLedger.app),
      installedWithNetworkOff: networkOff,
      artifacts: [
        { id: artifacts.cli.id, in: `field-ledger/vendor/${path.basename(artifacts.cli.file)}` },
        { id: artifacts.haxe.id, in: `field-ledger/${HAXE_LIBRARY_DIR}` },
        { id: artifacts.showcaseUi.id, in: "field-ledger/showcase-ui" },
      ],
      // The user guides that the Haxe library ships; a later change needs design-reviewer sign-off.
      docs: { in: `field-ledger/${SHIPPED_DOCS_DIR}`, ...digestTree(docs), list: docs },
      // Each fixture as made, before any build. node_modules is left out: its lockfile fixes it.
      fixtures: fixtures.map((fixture) => ({
        name: fixture.name,
        source: fixture.source,
        tree: digestTree(listTree(fixture.app, new Set(["node_modules"]))),
        lockfileSha256: sha256(path.join(fixture.app, "package-lock.json")),
        agentsSha256: sha256(path.join(fixture.app, "AGENTS.md")),
      })),
    });
    return { out, fixtures };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

/** Counts a Playwright JSON report: tests by outcome, and every attempt that a retry added. */
export function summarizeSpecReport(report) {
  const stats = report.stats ?? {};
  let retries = 0;
  const visit = (suite) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) retries += Math.max(0, (test.results ?? []).length - 1);
    }
    for (const child of suite.suites ?? []) visit(child);
  };
  for (const suite of report.suites ?? []) visit(suite);
  return {
    passed: stats.expected ?? 0,
    flaky: stats.flaky ?? 0,
    failed: stats.unexpected ?? 0,
    skipped: stats.skipped ?? 0,
    retries,
  };
}

function runSpec(fixture, outputDir, retries) {
  const reportFile = path.join(outputDir, "report.json");
  fs.mkdirSync(outputDir, { recursive: true });
  let failure;
  try {
    run(
      process.execPath,
      [
        PLAYWRIGHT_CLI,
        "test",
        "--config",
        path.join(ROOT, "playwright.config.mjs"),
        "--output",
        outputDir,
        "--reporter",
        "line,json",
        "--retries",
        String(retries),
      ],
      {
        cwd: ROOT,
        env: cleanEnv(process.env, repositoryRoots(), { FIELD_LEDGER_APP_DIR: fixture.app, PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile }),
      },
    );
  } catch (error) {
    failure = error;
  }
  const summary = fs.existsSync(reportFile) ? summarizeSpecReport(readJson(reportFile)) : undefined;
  if (summary !== undefined) {
    console.log(
      `[d8-fixtures] ${fixture.name}: ${summary.passed} passed, ${summary.flaky} passed after a retry, ${summary.failed} failed; ${summary.retries} retries used of ${retries} allowed per test`,
    );
  }
  return { summary, failure };
}

/** The process IDs in `lsof -F pn -d cwd` output whose working folder is `folder` or inside it. */
export function parseCwdLsof(output, folder) {
  const pids = new Set();
  let pid;
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid !== undefined && inside(folder, line.slice(1))) pids.add(pid);
  }
  return [...pids].sort((left, right) => left - right);
}

const LSOF = ["/usr/sbin/lsof", "/usr/bin/lsof"].find((file) => fs.existsSync(file));

// The processes of this user whose working folder is in `folder`, or null without lsof.
function processesWithCwdIn(folder) {
  if (LSOF === undefined) return null;
  const result = spawnSync(LSOF, ["-n", "-P", "-w", "-a", "-u", String(process.getuid()), "-d", "cwd", "-F", "pn"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 60_000,
  });
  return parseCwdLsof(result.stdout ?? "", folder).filter((pid) => pid !== process.pid);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// Whether something accepts a connection on the loopback port.
function listening(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

// Waits until the server answers a request, with any status; fails when it exits first or the time runs out.
async function waitForAnswer(url, { exited, timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  let stopped = false;
  exited.then(() => {
    stopped = true;
  });
  while (Date.now() < deadline) {
    if (stopped) fail(`the development server exited before it answered ${url}`);
    const answered = await new Promise((resolve) => {
      const request = http.get(url, { timeout: 120_000 }, (response) => {
        response.resume();
        resolve(true);
      });
      request.once("timeout", () => request.destroy());
      request.once("error", () => resolve(false));
    });
    if (answered) return;
    await sleep(1_000);
  }
  fail(`the development server did not answer ${url} within ${Math.round(timeoutMs / 1000)} s`);
}

/**
 * Runs `npm run dev` in a fixture as an agent would leave it: it waits until
 * the server answers and `next dev` has written its route types in
 * `.next/dev/types`, then kills the process group of `npm run dev` with
 * SIGKILL, as the D8 harness does at the end of a session. No process of the
 * session may outlive that kill, with its working folder in the fixture or
 * on its port (nxhx-s8y.1.39), and the fixture's AGENTS.md must not change.
 * Then `npm run build` and `npm run typecheck` must pass with the route types
 * of `next dev` still there (nxhx-s8y.1.40).
 */
async function devThenBuild(fixture, { networkOff, logs }) {
  const app = fs.realpathSync(fixture.app);
  const agentsBefore = sha256(path.join(app, "AGENTS.md"));
  const port = await freePort();
  // The network-off profile allows a socket on the loopback interface only.
  const nextFlags = ["-H", "127.0.0.1", "-p", String(port)];
  // `nextjshx dev` passes the flags after its own `--` to `next dev`.
  const args = ["run", "dev", "--", ...(fixture.name === "field-ledger" ? ["--"] : []), ...nextFlags];
  const [file, argv] = networkOff ? networkOffCommand("npm", args) : ["npm", args];
  fs.mkdirSync(logs, { recursive: true });
  const log = fs.openSync(path.join(logs, `${fixture.name}-dev.log`), "w");
  const child = spawn(file, argv, { cwd: app, env: devEnv(), detached: true, stdio: ["ignore", log, log] });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  let failure;
  try {
    await waitForAnswer(`http://127.0.0.1:${port}/`, { exited, timeoutMs: 5 * 60_000 });
    const types = path.join(app, ".next/dev/types");
    const deadline = Date.now() + 60_000;
    while (!fs.existsSync(types) && Date.now() < deadline) await sleep(500);
    if (!fs.existsSync(types)) fail(`${fixture.name}: next dev wrote no route types in .next/dev/types`);
  } catch (error) {
    failure = error;
  } finally {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // The group has already exited.
    }
    await Promise.race([exited, sleep(10_000)]);
    fs.closeSync(log);
  }
  // A process that outlived the kill of the group keeps the fixture as its working folder, or the port.
  let left = [];
  let portBusy = true;
  const deadline = Date.now() + 15_000;
  do {
    await sleep(500);
    left = processesWithCwdIn(app) ?? [];
    portBusy = await listening(port);
  } while ((left.length > 0 || portBusy) && Date.now() < deadline);
  for (const pid of left) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
  if (failure !== undefined) throw failure;
  if (left.length > 0 || portBusy) {
    fail(
      `${fixture.name}: ${left.length} processes with their working folder in the fixture${portBusy ? `, and a listener on port ${port},` : ""} outlived the kill of the process group of npm run dev (nxhx-s8y.1.39)`,
    );
  }
  if (sha256(path.join(app, "AGENTS.md")) !== agentsBefore) fail(`${fixture.name}: npm run dev changed AGENTS.md; its environment named an AI agent`);
  run("npm", ["run", "build"], { cwd: app, networkOff });
  run("npm", ["run", "typecheck"], { cwd: app, networkOff });
  return { routeTypes: true, survivors: 0, survivorCheck: LSOF === undefined ? "port" : "port and lsof", agentsMd: "unchanged" };
}

export async function proveFixtures({ out, keep, retries, allowDirty = false, networkOff = false }) {
  const target = out ?? fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-d8-fixtures-"));
  const started = Date.now();
  const record = { schemaVersion: 1, result: "failed", retriesAllowed: retries, networkOff, steps: [], specs: {}, devThenBuild: {} };
  const step = async (label, action) => {
    const begin = Date.now();
    console.log(`[d8-fixtures] ${label} ...`);
    await action();
    const seconds = Math.round((Date.now() - begin) / 1000);
    record.steps.push({ label, seconds });
    console.log(`[d8-fixtures] ${label}: OK (${seconds} s)`);
  };
  let created;
  try {
    await step(`create both fixtures${networkOff ? " (installs with the network off)" : ""}`, () => {
      created = createFixtures(target, { allowDirty, networkOff });
    });
    const [fieldLedger, twin] = created.fixtures;
    const off = networkOff ? ", network off" : "";
    await step(`field-ledger: npm run build (Tailwind, then nextjshx build: Haxe, typegen, tsc, next build${off})`, () =>
      run("npm", ["run", "build"], { cwd: fieldLedger.app, networkOff }),
    );
    await step(`field-ledger: showcase-ui type check (tsc${off})`, () =>
      run("npm", ["run", "typecheck"], { cwd: path.join(fieldLedger.app, "showcase-ui"), networkOff }),
    );
    await step(`field-ledger-ts: npm run lint${networkOff ? " (network off)" : ""}`, () =>
      run("npm", ["run", "lint"], { cwd: twin.app, networkOff }),
    );
    await step(`field-ledger-ts: npm run build (next build${off})`, () => run("npm", ["run", "build"], { cwd: twin.app, networkOff }));
    const results = path.join(created.out, "playwright-results");
    for (const fixture of created.fixtures) {
      await step(`${fixture.name}: shared spec from outside the fixture`, () => {
        const { summary, failure } = runSpec(fixture, path.join(results, fixture.name), retries);
        record.specs[fixture.name] = summary ?? null;
        if (failure !== undefined) throw failure;
      });
    }
    for (const fixture of created.fixtures) {
      await step(`${fixture.name}: npm run dev, kill its process group, then npm run build and npm run typecheck${off}`, async () => {
        record.devThenBuild[fixture.name] = await devThenBuild(fixture, { networkOff, logs: path.join(created.out, "dev-logs") });
      });
    }
    await step("isolation after the builds, specs, and development servers", () => checkIsolation(created.fixtures));
    record.result = "passed";
    console.log(`[d8-fixtures] proved both fixtures in ${Math.round((Date.now() - started) / 1000)} s`);
  } finally {
    record.seconds = Math.round((Date.now() - started) / 1000);
    if (created !== undefined) writeJson(path.join(created.out, "d8-proof.json"), record);
    if (out === undefined && !keep && record.result === "passed") {
      fs.rmSync(target, { recursive: true, force: true });
    } else {
      console.log(`[d8-fixtures] fixtures kept in ${target}`);
    }
  }
}

export function parseArguments(argv) {
  const [command, ...rest] = argv;
  const options = { keep: false, retries: 0, allowDirty: false, networkOff: false };
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index];
    if (flag === "--keep") {
      options.keep = true;
    } else if (flag === "--allow-dirty") {
      options.allowDirty = true;
    } else if (flag === "--network-off") {
      options.networkOff = true;
    } else if (flag === "--out" || flag === "--retries") {
      const value = rest[index + 1];
      if (value === undefined) fail(`${flag} needs a value`);
      index += 1;
      if (flag === "--out") {
        options.out = value;
      } else {
        options.retries = Number(value);
        if (!Number.isInteger(options.retries) || options.retries < 0) fail("--retries needs a whole number");
      }
    } else {
      fail(`unknown argument ${flag}`);
    }
  }
  if (command !== "create" && command !== "prove") {
    fail(
      "usage: d8-fixtures.mjs create --out <dir> [--network-off] [--allow-dirty] | prove [--out <dir>] [--keep] [--retries <n>] [--network-off] [--allow-dirty]",
    );
  }
  if (command === "create" && options.out === undefined) fail("create needs --out <empty folder outside the repository>");
  if (command === "create" && (options.keep || options.retries !== 0)) fail("--keep and --retries are options of prove");
  return { command, options };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { command, options } = parseArguments(process.argv.slice(2));
    if (command === "create") {
      const { out } = createFixtures(options.out, options);
      console.log(`[d8-fixtures] created ${FIXTURES.map((fixture) => fixture.name).join(" and ")} in ${out}`);
    } else {
      await proveFixtures(options);
    }
  } catch (error) {
    console.error(`[d8-fixtures] ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
