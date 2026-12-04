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
// `prove` also builds both and runs the shared spec against each from outside.
// The artifacts come from the working tree, so both commands refuse a tree
// with uncommitted changes; `--allow-dirty` is for a trial run, and the
// provenance record then lists each change.

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { hashFrozenFiles, MANIFEST as FREEZE_MANIFEST } from "./freeze.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const D8_DIR = path.join(ROOT, "benchmarks/d8");
export const TEMPLATE_PATH = path.join(D8_DIR, "AGENTS.template.md");
const CLI_DIR = path.join(ROOT, "tools/cli");
const SHOWCASE_UI_DIR = path.join(ROOT, "examples/showcase-ui");
const PLAYWRIGHT_CLI = path.join(ROOT, "node_modules/@playwright/test/cli.js");
export const HAXE_LIBRARY_DIR = "vendor/nextjshx-haxe";
// Where the packed Haxe library carries the shipped user guides, in the archive and in the fixture.
export const SHIPPED_DOCS_DIR = `${HAXE_LIBRARY_DIR}/docs`;

// README files describe the repository (workspace commands, links into docs/,
// the other side of the pair), so no fixture gets one; AGENTS.md replaces them.
// The twin's playwright.config.mjs points into the repository to reach the spec.
export const FIXTURES = Object.freeze([
  Object.freeze({
    name: "field-ledger",
    source: "examples/todoapp-next",
    agents: "field-ledger.AGENTS.md",
    omit: Object.freeze(["README.md"]),
  }),
  Object.freeze({
    name: "field-ledger-ts",
    source: "benchmarks/field-ledger-ts",
    agents: "field-ledger-ts.AGENTS.md",
    omit: Object.freeze(["README.md", "playwright.config.mjs"]),
  }),
]);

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
  "showcases.md": "the repository's showcase sites and their test lanes; none of them ships",
  "testing.md": "the repository's test lanes, hooks, and CI; none of its commands exists in an app",
  "todoapp-flagship.md": "a guide to Field Ledger itself, the app under test; the twin has no such guide",
  "vision.md": "the roadmap and the benchmark targets: it describes D8 and the twin",
});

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

function git(args) {
  return run("git", args, { cwd: ROOT, capture: true, env: cleanEnv(process.env, [ROOT]) });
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
  fs.mkdirSync(absolute, { recursive: true });
  const real = fs.realpathSync(absolute);
  const realHit = roots.find((root) => inside(root, real));
  if (realHit !== undefined) fail(`--out must be outside the repository; it resolves inside ${realHit}`);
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
  run(process.execPath, [path.join(CLI_DIR, "scripts/ensure-build.mjs"), "runtime"], { cwd: ROOT });
  const directory = path.join(staging, "cli");
  fs.mkdirSync(path.join(directory, "bin"), { recursive: true });
  fs.cpSync(path.join(CLI_DIR, ".tmp/src"), path.join(directory, "dist"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, "LICENSE"), path.join(directory, "LICENSE"));
  const launcher = path.join(directory, "bin/nextjshx.js");
  fs.writeFileSync(
    launcher,
    '#!/usr/bin/env node\n\nimport process from "node:process";\n\nimport { runCli } from "../dist/cli.js";\n\nprocess.exitCode = await runCli(process.argv.slice(2));\n',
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
 * carry for lix (nxhx-s8y.4.2): haxelib.json, LICENSE, src/, and docs/ with
 * the user guides in SHIPPED_DOCS, unchanged.
 */
function packHaxeLibrary(staging, destination) {
  checkDocsLists();
  const version = readJson(path.join(CLI_DIR, "package.json")).version;
  const directory = path.join(staging, "haxe");
  fs.mkdirSync(directory, { recursive: true });
  fs.cpSync(path.join(ROOT, "src"), path.join(directory, "src"), { recursive: true });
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
  const file = path.join(destination, `nextjshx-haxe-${version}.tar.gz`);
  run("tar", ["-czf", file, "-C", directory, "haxelib.json", "LICENSE", "src", "docs"], { capture: true });
  return { id: `nextjshx-haxe@${version}`, file, version };
}

function extract(archive, destination, strip) {
  fs.mkdirSync(destination, { recursive: true });
  run("tar", ["-xzf", archive, "-C", destination, ...(strip ? ["--strip-components", "1"] : [])], { capture: true });
}

// ---------------------------------------------------------------------------
// The fixtures
// ---------------------------------------------------------------------------

export function copyTracked(fixture, destination) {
  const listed = git(["ls-files", "-z", "--", fixture.source]).split("\0").filter(Boolean);
  if (listed.length === 0) fail(`${fixture.source} has no tracked files`);
  for (const file of listed) {
    const relative = path.relative(path.join(ROOT, fixture.source), path.join(ROOT, file));
    if (fixture.omit.includes(relative)) continue;
    const from = path.join(ROOT, file);
    const stats = fs.lstatSync(from);
    if (!stats.isFile()) fail(`${file} is not a regular file`);
    const to = path.join(destination, relative);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    fs.chmodSync(to, stats.mode & 0o777);
  }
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
  const resolved = manifest.devDependencies[cli.manifest.name];
  if (!resolved?.startsWith("file:") || !cli.integrity?.startsWith("sha512-")) {
    fail(`the app must name ${cli.manifest.name} as a file: dev dependency, and the packed CLI needs its sha512 integrity`);
  }
  const { version, license, dependencies, bin, engines, peerDependencies } = cli.manifest;
  const cliEntry = {
    version,
    resolved,
    integrity: cli.integrity,
    dev: true,
    license,
    dependencies,
    bin,
    engines,
    peerDependencies,
  };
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
  fs.rmSync(path.join(app, "showcase-ui/README.md"), { force: true });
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
  const seed = seedFieldLedgerLock(readJson(path.join(ROOT, "package-lock.json")), manifest, artifacts.cli);
  writeJson(path.join(app, "package-lock.json"), seed);
  run("npm", ["install", "--offline", "--ignore-scripts"], { cwd: app, networkOff });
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

// A path climbs once for each `..` segment. These patterns find a run of
// segments at the start of a path (`../x`, `'../..'`, `..\x`, `"..\\x"` in a
// string literal, `cd ..`) and a run of string arguments that are only
// segments (`"..", ".."`, as in path.join or path.resolve). A `..` after a
// name (`a/..`) is not counted.
const CLIMB_RUN = /(?<![\w.\/\\-])(?:\.\.(?:\/|\\\\?|(?=["'`\s]|$)))+/gm;
const CLIMB_ARGUMENTS = /(?:(["'`])(?:\.\.(?:\/|\\\\?)?)+\1\s*,\s*)+(["'`])(?:\.\.(?:\/|\\\\?)?)+\2/g;

/** Returns the first relative path in `text` that climbs more than `depth` folders, or null. */
export function climbingPath(text, depth) {
  for (const pattern of [CLIMB_RUN, CLIMB_ARGUMENTS]) {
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
        } else {
          problems.push(`${relative}: ${size} bytes, over the 32 MB scan limit, and not a known native binary in node_modules`);
        }
        continue;
      }
      const bytes = fs.readFileSync(absolute);
      for (const needle of needles) {
        for (let at = bytes.indexOf(needle.bytes); at !== -1; at = bytes.indexOf(needle.bytes, at + 1)) {
          if (needle.boundary.test(bytes.subarray(at, at + needle.bytes.length + 1).toString("latin1"))) {
            problems.push(`${relative}: names ${needle.folder}`);
            break;
          }
        }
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
  // Fails before any work when this system has no sandbox for --network-off.
  if (networkOff) networkOffCommand("true", []);
  const source = sourceRecord({ allowDirty });
  if (!source.clean) {
    console.log(`[d8-fixtures] WARNING: ${source.changes.length} uncommitted changes (--allow-dirty); this is a trial run`);
  }
  checkAgentsFiles();
  checkFrozenInputs();
  const out = prepareOut(outInput);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-d8-pack-"));
  try {
    const packs = path.join(staging, "packs");
    fs.mkdirSync(packs);
    const artifacts = {
      cli: packCli(staging, packs),
      haxe: packHaxeLibrary(staging, packs),
      showcaseUi: npmPack(SHOWCASE_UI_DIR, packs),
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

export function proveFixtures({ out, keep, retries, allowDirty = false, networkOff = false }) {
  const target = out ?? fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-d8-fixtures-"));
  const started = Date.now();
  const record = { schemaVersion: 1, result: "failed", retriesAllowed: retries, networkOff, steps: [], specs: {} };
  const step = (label, action) => {
    const begin = Date.now();
    console.log(`[d8-fixtures] ${label} ...`);
    action();
    const seconds = Math.round((Date.now() - begin) / 1000);
    record.steps.push({ label, seconds });
    console.log(`[d8-fixtures] ${label}: OK (${seconds} s)`);
  };
  let created;
  try {
    step(`create both fixtures${networkOff ? " (installs with the network off)" : ""}`, () => {
      created = createFixtures(target, { allowDirty, networkOff });
    });
    const [fieldLedger, twin] = created.fixtures;
    const off = networkOff ? ", network off" : "";
    step(`field-ledger: npm run build (Tailwind, then nextjshx build: Haxe, typegen, tsc, next build${off})`, () =>
      run("npm", ["run", "build"], { cwd: fieldLedger.app, networkOff }),
    );
    step(`field-ledger-ts: npm run lint${networkOff ? " (network off)" : ""}`, () =>
      run("npm", ["run", "lint"], { cwd: twin.app, networkOff }),
    );
    step(`field-ledger-ts: npm run build (next build${off})`, () => run("npm", ["run", "build"], { cwd: twin.app, networkOff }));
    const results = path.join(created.out, "playwright-results");
    for (const fixture of created.fixtures) {
      step(`${fixture.name}: shared spec from outside the fixture`, () => {
        const { summary, failure } = runSpec(fixture, path.join(results, fixture.name), retries);
        record.specs[fixture.name] = summary ?? null;
        if (failure !== undefined) throw failure;
      });
    }
    step("isolation after the builds and specs", () => checkIsolation(created.fixtures));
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
      proveFixtures(options);
    }
  } catch (error) {
    console.error(`[d8-fixtures] ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
