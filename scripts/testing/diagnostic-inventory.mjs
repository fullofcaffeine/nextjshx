#!/usr/bin/env node

// Every NXHX diagnostic code that the framework can raise should be asserted
// by at least one test lane. This check compares two sets:
//
// - raised: codes in string literals of src/**/*.hx and tools/cli/src/**/*.ts;
// - asserted: codes in string, template, and regular-expression literals of
//   the files that the lanes in config/test-lanes.json run, plus the files
//   those tests import or name by repository path (for example, JSON
//   fixture contracts).
//
// Comments do not count on either side. UNASSERTED_BASELINE lists the codes
// that had no asserting lane when this check started. The list only shrinks:
// a new code without a test fails, and a listed code that a lane now asserts
// (or that the source no longer raises) must be removed from the list.
//
// The list is also compared with every committed version of this file on the
// first-parent history of HEAD, so a change cannot pass by adding a code to
// it. On main that history holds every pushed commit, also those of a push
// whose CI run a newer push replaced, or whose run failed (nxhx-s8y.1.18). For
// a pull request, CI checks out a merge commit whose first parent is the base
// branch. The commits of a merged branch do not count. Git follows a rename of
// this file. In GitHub Actions a shallow clone fails; elsewhere it compares
// only the history that it has.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import ts from "typescript";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SELF = path.relative(ROOT, fileURLToPath(import.meta.url)).split(path.sep).join("/");
const CODE = /NXHX-[A-Z0-9]+(?:-[A-Z0-9]+)*-[0-9]{4}/g;
const RAISING_ROOTS = ["src/", "tools/cli/src/"];
const SCRIPT_FILE = /\.(?:[cm]?js|ts|json)$/;
const REPOSITORY_PATH = /^[A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:[cm]?js|json)$/;
// Git must read the repository at its working directory, not one that a Git
// hook names in GIT_DIR or GIT_INDEX_FILE.
const GIT_ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));

const UNASSERTED_BASELINE = [
  "NXHX-BOUNDARY-BUDGET-0001",
  "NXHX-BOUNDARY-INIT-0004",
  "NXHX-BOUNDARY-REPORT-0005",
  "NXHX-CACHE-METADATA-0002",
  "NXHX-CACHE-PATH-0003",
  "NXHX-CACHE-REF-0007",
  "NXHX-CLI-CLEAN-0011",
  "NXHX-CLI-DOCTOR-0008",
  "NXHX-CLI-PROCESS-0002",
  "NXHX-CLIENT-BOUNDARY-0001",
  "NXHX-CLIENT-RENDER-0003",
  "NXHX-CONFIG-NEXT-PACKAGE-0014",
  "NXHX-CONFIG-PROJECT-0010",
  "NXHX-CONFIG-READ-0001",
  "NXHX-CONFIG-REQUIRED-0005",
  "NXHX-CONFIG-SHAPE-0003",
  "NXHX-CONFIG-WORKSPACE-0011",
  "NXHX-DOCTOR-HAXE-0002",
  "NXHX-DOCTOR-NEXT-0003",
  "NXHX-DOCTOR-NODE-0001",
  "NXHX-DOCTOR-PACKAGES-0004",
  "NXHX-DOCTOR-SCRIPTS-0009",
  "NXHX-DOCTOR-TSCONFIG-0008",
  "NXHX-DOCTOR-UNSUPPORTED-0012",
  "NXHX-MDX-PATH-0003",
  "NXHX-MDX-REGISTRY-0001",
  "NXHX-NAV-CROSS-ZONE-0002",
  "NXHX-OWNERSHIP-ROOT-0012",
  "NXHX-PAGE-LAYOUT-BOUNDARY-0001",
  "NXHX-PAGE-LAYOUT-PATH-0002",
  "NXHX-PLAN-CONFIG-0001",
  "NXHX-PLAN-DIRECTIVE-0001",
  "NXHX-PLAN-EXPORT-0001",
  "NXHX-PLAN-IMPORT-0001",
  "NXHX-PLAN-INSTALL-0001",
  "NXHX-PLAN-KIND-0001",
  "NXHX-PLAN-PATH-0001",
  "NXHX-PLAN-SIDE-EFFECT-IMPORT-0001",
  "NXHX-PLAN-SOURCE-0001",
  "NXHX-PLAN-VALUE-0001",
  "NXHX-PROXY-PATH-0007",
  "NXHX-REACT-ANALYZER-0006",
  "NXHX-REACT-METADATA-0005",
  "NXHX-ROUTE-HANDLER-BOUNDARY-0001",
  "NXHX-ROUTE-HANDLER-PATH-0007",
  "NXHX-ROUTE-HANDLER-REQUEST-0004",
  "NXHX-ROUTE-HANDLER-TYPE-0003",
  "NXHX-ROUTE-HREF-0001",
  "NXHX-ROUTE-HREF-PARAMS-0001",
  "NXHX-SERVER-FUNCTION-BOUNDARY-0001",
  "NXHX-SPECIAL-FIELD-0003",
  "NXHX-SPECIAL-PATH-0002",
  "NXHX-TRANSACTION-FILESYSTEM-0009",
  "NXHX-TRANSACTION-RECOVERY-0007",
  "NXHX-TRANSACTION-STAGING-0004",
];

class InventoryFailure extends Error {}

function bytewise(left, right) {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

function readJson(relative) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relative), "utf8"));
}

function trackedFiles() {
  const result = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" });
  if (result.status !== 0) {
    throw new InventoryFailure(`git ls-files failed: ${result.stderr}`);
  }
  return result.stdout.split("\0").filter(Boolean);
}

function runGit(args, root) {
  const result = spawnSync("git", args, { cwd: root, env: GIT_ENV, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.error !== undefined) {
    throw result.error;
  }
  return result;
}

// Reads UNASSERTED_BASELINE as `file` declared it at `revision`.
function baselineAt(root, revision, file) {
  const result = runGit(["show", `${revision}:${file}`], root);
  if (result.status !== 0) {
    throw new InventoryFailure(`cannot read ${file} at ${revision}: ${result.stderr.trim()}`);
  }
  const list = /^const UNASSERTED_BASELINE = \[([^\]]*)\];$/m.exec(result.stdout);
  if (list === null) {
    throw new InventoryFailure(`${file} at ${revision} declares no UNASSERTED_BASELINE list`);
  }
  return new Set(list[1].match(CODE) ?? []);
}

// Returns each committed version of the list on the first-parent history of
// HEAD, newest first, as { revision, codes }, and whether the clone is
// shallow. A commit that deletes the file has no version.
export function baselineHistory(root = ROOT, inActions = process.env.GITHUB_ACTIONS === "true") {
  const shallow = runGit(["rev-parse", "--is-shallow-repository"], root).stdout.trim() === "true";
  if (shallow && inActions) {
    throw new InventoryFailure(
      "this clone is shallow, so it lacks earlier versions of UNASSERTED_BASELINE (CI needs fetch-depth: 0)",
    );
  }
  // With --follow, --name-only gives the file's path in each commit, so a
  // rename keeps the older versions.
  const log = runGit(
    ["log", "--first-parent", "--follow", "--diff-filter=d", "--format=%H", "--name-only", "HEAD", "--", SELF],
    root,
  );
  if (log.status !== 0) {
    throw new InventoryFailure(`cannot list the history of ${SELF}: ${log.stderr.trim()}`);
  }
  const lines = log.stdout.split("\n").filter((line) => line !== "");
  const versions = [];
  for (let index = 0; index + 1 < lines.length; index += 2) {
    versions.push({ revision: lines[index], codes: baselineAt(root, lines[index], lines[index + 1]) });
  }
  if (versions.length === 0 && inActions) {
    throw new InventoryFailure(`found no committed version of ${SELF} on the history of HEAD`);
  }
  return { versions, shallow };
}

// Returns each code in `current` that an earlier version did not list, with
// the newest such version.
export function addedCodes(current, versions) {
  return current.flatMap((code) => {
    const without = versions.find((version) => !version.codes.has(code));
    return without === undefined ? [] : [{ code, revision: without.revision }];
  });
}

function codesIn(texts) {
  return texts.flatMap((text) => text.match(CODE) ?? []);
}

// Haxe string literals without comments. Haxe single-quoted strings may
// interpolate, but codes only appear in their literal text.
function haxeLiterals(source) {
  const literals = [];
  let index = 0;
  while (index < source.length) {
    const character = source[index];
    const next = source[index + 1];
    if (character === "/" && next === "/") {
      const end = source.indexOf("\n", index);
      index = end < 0 ? source.length : end;
    } else if (character === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      index = end < 0 ? source.length : end + 2;
    } else if (character === '"' || character === "'") {
      let end = index + 1;
      while (end < source.length && source[end] !== character) {
        end += source[end] === "\\" ? 2 : 1;
      }
      literals.push(source.slice(index + 1, end));
      index = end + 1;
    } else {
      index += 1;
    }
  }
  return literals;
}

// JavaScript and TypeScript literals from the parsed syntax tree.
function scriptLiterals(relative, source) {
  const kind = relative.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const file = ts.createSourceFile(relative, source, ts.ScriptTarget.Latest, true, kind);
  const literals = [];
  const visit = (node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isRegularExpressionLiteral(node) ||
      node.kind === ts.SyntaxKind.TemplateHead ||
      node.kind === ts.SyntaxKind.TemplateMiddle ||
      node.kind === ts.SyntaxKind.TemplateTail
    ) {
      literals.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return literals;
}

function jsonStrings(value) {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(jsonStrings);
  }
  if (value !== null && typeof value === "object") {
    return Object.values(value).flatMap(jsonStrings);
  }
  return [];
}

function raisedCodes(files) {
  const raised = new Set();
  for (const relative of files) {
    const haxe = relative.startsWith("src/") && relative.endsWith(".hx");
    const cli = relative.startsWith("tools/cli/src/") && relative.endsWith(".ts");
    if (!haxe && !cli) {
      continue;
    }
    const source = fs.readFileSync(path.join(ROOT, relative), "utf8");
    for (const code of codesIn(haxe ? haxeLiterals(source) : scriptLiterals(relative, source))) {
      raised.add(code);
    }
  }
  return raised;
}

function workspaceDirectories() {
  const directories = new Map();
  for (const workspace of readJson("package.json").workspaces ?? []) {
    directories.set(readJson(`${workspace}/package.json`).name, workspace);
  }
  return directories;
}

// Lane commands run compiled CLI tests from .tmp; their sources sit beside it.
function sourceFor(packageDirectory, argument) {
  const relative = argument.startsWith(".tmp/")
    ? argument.slice(".tmp/".length).replace(/\.js$/, ".ts")
    : argument;
  const joined = path.posix.join(packageDirectory, relative);
  if (!path.posix.basename(joined).includes("*")) {
    return [joined];
  }
  const directory = path.posix.dirname(joined);
  const pattern = new RegExp(
    `^${path.posix.basename(joined).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`,
  );
  return fs
    .readdirSync(path.join(ROOT, directory))
    .filter((name) => pattern.test(name))
    .map((name) => `${directory}/${name}`);
}

function scriptEntries(packageDirectory, scriptName, workspaces, seen = new Set()) {
  const key = `${packageDirectory}:${scriptName}`;
  if (seen.has(key)) {
    return [];
  }
  seen.add(key);
  const command = readJson(path.posix.join(packageDirectory, "package.json")).scripts?.[scriptName];
  if (typeof command !== "string") {
    throw new InventoryFailure(`${packageDirectory}/package.json has no script ${scriptName}`);
  }
  const entries = [];
  for (const segment of command.split("&&")) {
    const tokens = segment.trim().split(/\s+/);
    const [program] = tokens;
    if (program === "npm") {
      const target = tokens[1] === "run" ? tokens[2] : tokens[1] === "test" ? "test" : undefined;
      if (target === undefined) {
        throw new InventoryFailure(`cannot follow ${JSON.stringify(segment.trim())} in ${scriptName}`);
      }
      const workspaceIndex = tokens.indexOf("--workspace");
      const directory =
        workspaceIndex < 0 ? packageDirectory : workspaces.get(tokens[workspaceIndex + 1]);
      if (directory === undefined) {
        throw new InventoryFailure(`unknown workspace in ${JSON.stringify(segment.trim())}`);
      }
      entries.push(...scriptEntries(directory, target, workspaces, seen));
    } else if (program === "node" || program === "playwright") {
      const end = tokens.indexOf("--");
      const files = tokens
        .slice(1, end < 0 ? tokens.length : end)
        .filter((token) => !token.startsWith("-") && SCRIPT_FILE.test(token));
      const used = program === "node" && !tokens.includes("--test") ? files.slice(0, 1) : files;
      entries.push(...used.flatMap((file) => sourceFor(packageDirectory, file)));
    }
  }
  return entries;
}

function inRaisingRoot(relative) {
  return RAISING_ROOTS.some((root) => relative.startsWith(root));
}

// Only tracked test sources count. Build output such as tools/cli/.tmp is
// compiled framework source, not a test.
function assertedCodes(tracked) {
  const followable = (relative) =>
    relative !== SELF && tracked.has(relative) && !inRaisingRoot(relative);
  const workspaces = workspaceDirectories();
  const pending = [];
  for (const lane of readJson("config/test-lanes.json").lanes) {
    pending.push(...scriptEntries(".", lane.npmScript, workspaces));
  }
  const visited = new Set();
  const asserted = new Set();
  while (pending.length > 0) {
    const relative = path.posix.normalize(pending.shift());
    if (visited.has(relative) || !followable(relative)) {
      continue;
    }
    visited.add(relative);
    const source = fs.readFileSync(path.join(ROOT, relative), "utf8");
    let literals;
    if (relative.endsWith(".json")) {
      literals = jsonStrings(JSON.parse(source));
    } else {
      literals = scriptLiterals(relative, source);
      for (const imported of ts.preProcessFile(source, true, true).importedFiles) {
        if (imported.fileName.startsWith(".")) {
          const target = path.posix.join(path.posix.dirname(relative), imported.fileName);
          const typescriptTarget = target.replace(/\.js$/, ".ts");
          pending.push(fs.existsSync(path.join(ROOT, target)) ? target : typescriptTarget);
        }
      }
      pending.push(...literals.filter((literal) => REPOSITORY_PATH.test(literal)));
    }
    for (const code of codesIn(literals)) {
      asserted.add(code);
    }
  }
  return { asserted, files: visited.size };
}

function main() {
  const tracked = trackedFiles();
  const raised = raisedCodes(tracked);
  if (raised.size === 0) {
    throw new InventoryFailure("found no NXHX codes in src/ or tools/cli/src/");
  }
  const { asserted, files } = assertedCodes(new Set(tracked));
  const unasserted = [...raised].filter((code) => !asserted.has(code)).sort(bytewise);
  const baseline = new Set(UNASSERTED_BASELINE);
  if (baseline.size !== UNASSERTED_BASELINE.length) {
    throw new InventoryFailure("UNASSERTED_BASELINE repeats a code");
  }
  const failures = [];
  const missing = unasserted.filter((code) => !baseline.has(code));
  if (missing.length > 0) {
    failures.push(`no test lane asserts these raised codes: ${missing.join(", ")}`);
  }
  const stale = UNASSERTED_BASELINE.filter((code) => !unasserted.includes(code));
  if (stale.length > 0) {
    failures.push(
      `remove these codes from UNASSERTED_BASELINE (a lane asserts them or the source no longer raises them): ${stale.join(", ")}`,
    );
  }
  const { versions, shallow } = baselineHistory();
  const added = addedCodes(UNASSERTED_BASELINE, versions);
  if (added.length > 0) {
    const named = added.map(({ code, revision }) => `${code} (not listed at ${revision.slice(0, 12)})`);
    failures.push(
      `UNASSERTED_BASELINE may only shrink, but it lists codes that an earlier commit on the first-parent history of HEAD did not: ${named.join(", ")}. Assert each code in a test lane instead`,
    );
  }
  if (failures.length > 0) {
    throw new InventoryFailure(failures.join("\n"));
  }
  const compared = `no larger than its ${versions.length} committed version(s)${shallow ? " in this shallow clone" : ""}`;
  console.log(
    `[diagnostic-inventory] OK: ${raised.size} raised codes, ${raised.size - unasserted.length} asserted by ${files} lane files, ${unasserted.length} in the shrink-only baseline, ${compared}`,
  );
}

// Run only as a script, not when a test imports this module. Node gives the
// module its real path, so compare with the real path of the script argument:
// a script path through a symbolic link must still run the check.
if (process.argv[1] !== undefined && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    if (error instanceof InventoryFailure) {
      console.error(`[diagnostic-inventory] ERROR: ${error.message}`);
      process.exitCode = 1;
    } else {
      throw error;
    }
  }
}
