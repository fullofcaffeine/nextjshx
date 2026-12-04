#!/usr/bin/env node

// Makes the standalone D8 fixtures: Field Ledger (examples/todoapp-next) and
// its TypeScript twin (benchmarks/field-ledger-ts), each in its own folder
// outside the repository, installed offline from packed artifacts and the npm
// cache. See docs/dx-benchmark.md#d8-fixtures.
//
//   node scripts/benchmarks/d8-fixtures.mjs create --out <empty folder>
//   node scripts/benchmarks/d8-fixtures.mjs prove [--out <empty folder>] [--keep] [--retries <n>]
//
// `create` packs the artifacts from the current tree and makes both fixtures.
// `prove` also builds both and runs the shared spec against each from outside.

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const D8_DIR = path.join(ROOT, "benchmarks/d8");
export const TEMPLATE_PATH = path.join(D8_DIR, "AGENTS.template.md");
const CLI_DIR = path.join(ROOT, "tools/cli");
const SHOWCASE_UI_DIR = path.join(ROOT, "examples/showcase-ui");
const PLAYWRIGHT_CLI = path.join(ROOT, "node_modules/@playwright/test/cli.js");
const HAXE_LIBRARY_DIR = "vendor/nextjshx-haxe";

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

export class D8FixtureFailure extends Error {}

function fail(message) {
  throw new D8FixtureFailure(message);
}

// ---------------------------------------------------------------------------
// The AGENTS.md template
// ---------------------------------------------------------------------------

const BLOCK_SLOT = /^\{\{([a-z][a-z-]*):(\d+)-(\d+)\}\}$/;
const INLINE_SLOT = /\{\{[a-z][a-z-]*\}\}/;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Reads the template: a leading comment that states the line limit, then
 * fixed lines, lines with inline `{{slot}}`s, and `{{slot:N-M}}` block lines.
 */
export function parseTemplate(source) {
  const header = /^<!--([\s\S]*?)-->\n/.exec(source);
  if (header === null) fail("the AGENTS.md template must start with its rules comment");
  const limit = /at most (\d+) lines/.exec(header[1]);
  if (limit === null) fail("the AGENTS.md template comment must state 'at most N lines'");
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
  return { limit: Number(limit[1]), lines };
}

function templateLineMatches(entry, text) {
  return entry.kind === "fixed" ? text === entry.text : entry.pattern.test(text);
}

/** Returns the ways a filled copy breaks the template; an empty list means it follows it. */
export function checkFilledCopy(templateSource, copySource) {
  const template = parseTemplate(templateSource);
  const problems = [];
  if (!copySource.endsWith("\n")) problems.push("the copy must end with a newline");
  const lines = copySource.replace(/\n$/, "").split("\n");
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
 * repository, so no fixture command can fall back to a repository binary.
 */
export function cleanEnv(env = process.env, roots = repositoryRoots(), extra = {}) {
  const keep = new Set(["npm_config_cache", "npm_config_userconfig"]);
  const clean = Object.fromEntries(
    Object.entries(env).filter(([name]) => {
      if (name.startsWith("GIT_") || name === "INIT_CWD") return false;
      return !name.toLowerCase().startsWith("npm_") || keep.has(name.toLowerCase());
    }),
  );
  const pathValue = (env.PATH ?? "")
    .split(path.delimiter)
    .filter((entry) => entry !== "" && !roots.some((root) => inside(root, path.resolve(entry))))
    .join(path.delimiter);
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

function run(command, args, { cwd, capture = false, env } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env: env ?? cleanEnv(),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    const where = cwd === undefined ? "" : ` in ${path.basename(cwd)}`;
    fail(`${path.basename(command)} ${args.join(" ")}${where} exited ${result.status ?? result.signal}\n${capture ? `${result.stdout}${result.stderr}` : ""}`);
  }
  return result.stdout ?? "";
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
    integrity: artifact.integrity,
  };
}

/**
 * The CLI as a release would ship it: the compiled runtime, a launcher, and a
 * manifest that names its runtime dependencies. tools/cli itself is a
 * workspace that runs from source and borrows the root's dependencies.
 */
function packCli(staging, destination) {
  run(process.execPath, [path.join(CLI_DIR, "scripts/ensure-build.mjs"), "runtime"], { cwd: ROOT });
  const source = readJson(path.join(CLI_DIR, "package.json"));
  const root = readJson(path.join(ROOT, "package.json"));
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
  const manifest = {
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
 * The Haxe library in the shape of the archive that a GitHub Release will
 * carry for lix (nxhx-s8y.4.2): haxelib.json, LICENSE, and src/.
 */
function packHaxeLibrary(staging, destination) {
  const version = readJson(path.join(CLI_DIR, "package.json")).version;
  const directory = path.join(staging, "haxe");
  fs.mkdirSync(directory, { recursive: true });
  fs.cpSync(path.join(ROOT, "src"), path.join(directory, "src"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, "LICENSE"), path.join(directory, "LICENSE"));
  writeJson(path.join(directory, "haxelib.json"), {
    name: "nextjshx",
    license: "MIT",
    description: readJson(path.join(ROOT, "package.json")).description,
    version,
    classPath: "src/",
  });
  const file = path.join(destination, `nextjshx-haxe-${version}.tar.gz`);
  run("tar", ["-czf", file, "-C", directory, "haxelib.json", "LICENSE", "src"], { capture: true });
  return { id: `nextjshx-haxe@${version}`, file, version, integrity: `sha256-${sha256(file)}` };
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
 * root's `tsc6` alias, and only the packages that `roots` reach are kept (the
 * root lockfile also holds the other workspaces and optional peers such as
 * `@playwright/test`).
 */
export function seedFieldLedgerLock(rootLock, manifest, roots) {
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

function createFieldLedger(fixture, app, artifacts) {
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
  const roots = [
    ...Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }),
    ...Object.keys({ ...artifacts.cli.manifest.dependencies, ...artifacts.cli.manifest.peerDependencies }),
  ].filter((name) => name !== artifacts.cli.manifest.name);
  const seed = seedFieldLedgerLock(readJson(path.join(ROOT, "package-lock.json")), manifest, roots);
  writeJson(path.join(app, "package-lock.json"), seed);
  run("npm", ["install", "--offline", "--ignore-scripts"], { cwd: app });
}

function createTwin(fixture, app) {
  copyTracked(fixture, app);
  run("npm", ["ci", "--offline", "--ignore-scripts"], { cwd: app });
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
// Generated or installed trees: absolute paths are checked there, relative ones are not.
const RELATIVE_SCAN_SKIP = new Set(["node_modules", ".next", ".nextjshx", "src-gen", ".e2e", ".data"]);

/**
 * Lists every way `root` reaches outside itself: a symbolic link that resolves
 * outside it, Git metadata, a file that names a forbidden folder by its
 * absolute path, or an authored file whose relative `../` path climbs above
 * the fixture. Forbidden folders are the repository and the other fixture.
 */
export function isolationProblems(root, forbidden) {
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
      const relative = path.relative(root, absolute);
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
        visit(absolute, authored && !RELATIVE_SCAN_SKIP.has(entry.name));
        continue;
      }
      if (!entry.isFile()) {
        problems.push(`${relative}: not a regular file, folder, or link`);
        continue;
      }
      if (fs.statSync(absolute).size > SCAN_LIMIT) continue;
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
        const depth = path.dirname(relative) === "." ? 0 : path.dirname(relative).split(path.sep).length;
        for (const match of bytes.toString("utf8").matchAll(/(?<![\w.\/-])((?:\.\.\/)+)/g)) {
          const climbs = match[1].length / 3;
          if (climbs > depth) {
            problems.push(`${relative}: relative path ${JSON.stringify(match[1])} climbs out of the fixture`);
            break;
          }
        }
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
    const problems = isolationProblems(fixture.app, [...roots, ...others]);
    if (problems.length > 0) {
      const shown = problems.slice(0, 20).join("\n  ");
      fail(`${fixture.name} is not isolated (${problems.length} problems):\n  ${shown}`);
    }
    console.log(`[d8-fixtures] ${fixture.name}: isolated (no link, path, or Git metadata reaches out)`);
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export function createFixtures(outInput) {
  checkAgentsFiles();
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
    for (const artifact of Object.values(artifacts)) {
      console.log(`[d8-fixtures] packed ${artifact.id} (${artifact.integrity})`);
    }
    const fixtures = FIXTURES.map((fixture) => ({ ...fixture, app: path.join(out, fixture.name) }));
    for (const fixture of fixtures) {
      fs.mkdirSync(fixture.app);
      if (fixture.name === "field-ledger") {
        createFieldLedger(fixture, fixture.app, artifacts);
      } else {
        createTwin(fixture, fixture.app);
      }
      fs.copyFileSync(path.join(D8_DIR, fixture.agents), path.join(fixture.app, "AGENTS.md"));
      const removed = removeGitMetadata(fixture.app);
      console.log(`[d8-fixtures] ${fixture.name}: installed offline${removed > 0 ? `; removed ${removed} Git folders` : ""}`);
    }
    checkIsolation(fixtures);
    let commit = "unknown";
    try {
      commit = git(["rev-parse", "HEAD"]).trim();
    } catch {
      // Recorded as unknown outside a Git checkout.
    }
    writeJson(path.join(out, "d8-fixtures.json"), {
      schemaVersion: 1,
      sourceCommit: commit,
      node: process.versions.node,
      artifacts: Object.values(artifacts).map(({ id, file, integrity }) => ({ id, file: path.basename(file), integrity })),
      fixtures: fixtures.map((fixture) => ({
        name: fixture.name,
        source: fixture.source,
        agentsSha256: sha256(path.join(fixture.app, "AGENTS.md")),
      })),
    });
    return { out, fixtures };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function runSpec(fixture, outputDir, retries) {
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
      "line",
      "--retries",
      String(retries),
    ],
    { cwd: ROOT, env: cleanEnv(process.env, repositoryRoots(), { FIELD_LEDGER_APP_DIR: fixture.app }) },
  );
}

export function proveFixtures({ out, keep, retries }) {
  const target = out ?? fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-d8-fixtures-"));
  const started = Date.now();
  const step = (label, action) => {
    const begin = Date.now();
    console.log(`[d8-fixtures] ${label} ...`);
    action();
    console.log(`[d8-fixtures] ${label}: OK (${Math.round((Date.now() - begin) / 1000)} s)`);
  };
  let succeeded = false;
  try {
    let created;
    step("create both fixtures", () => {
      created = createFixtures(target);
    });
    const [fieldLedger, twin] = created.fixtures;
    step("field-ledger: npm run build (Tailwind, then nextjshx build: Haxe, typegen, tsc, next build)", () =>
      run("npm", ["run", "build"], { cwd: fieldLedger.app }),
    );
    step("field-ledger-ts: npm run lint", () => run("npm", ["run", "lint"], { cwd: twin.app }));
    step("field-ledger-ts: npm run build (next build)", () => run("npm", ["run", "build"], { cwd: twin.app }));
    const results = path.join(created.out, "playwright-results");
    for (const fixture of created.fixtures) {
      step(`${fixture.name}: shared spec from outside the fixture`, () =>
        runSpec(fixture, path.join(results, fixture.name), retries),
      );
    }
    step("isolation after the builds and specs", () => checkIsolation(created.fixtures));
    succeeded = true;
    console.log(`[d8-fixtures] proved both fixtures in ${Math.round((Date.now() - started) / 1000)} s`);
  } finally {
    if (out === undefined && !keep && succeeded) {
      fs.rmSync(target, { recursive: true, force: true });
    } else {
      console.log(`[d8-fixtures] fixtures kept in ${target}`);
    }
  }
}

function parseArguments(argv) {
  const [command, ...rest] = argv;
  const options = { keep: false, retries: 0 };
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index];
    if (flag === "--keep") {
      options.keep = true;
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
  if (command === "create" && options.out === undefined) fail("create needs --out <empty folder outside the repository>");
  if (command !== "create" && command !== "prove") {
    fail("usage: d8-fixtures.mjs create --out <dir> | prove [--out <dir>] [--keep] [--retries <n>]");
  }
  return { command, options };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { command, options } = parseArguments(process.argv.slice(2));
    if (command === "create") {
      const { out } = createFixtures(options.out);
      console.log(`[d8-fixtures] created ${FIXTURES.map((fixture) => fixture.name).join(" and ")} in ${out}`);
    } else {
      proveFixtures(options);
    }
  } catch (error) {
    console.error(`[d8-fixtures] ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
