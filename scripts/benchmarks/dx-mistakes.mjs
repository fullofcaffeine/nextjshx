#!/usr/bin/env node
/**
 * Runs the D4 "earlier errors" harness from docs/vision.md.
 *
 * Why: D4 claims that NextJsHx rejects realistic mistakes no later than the
 * TypeScript twin. The claim needs a repeatable measurement, not a reviewer's
 * prediction.
 * What: each folder benchmarks/dx-mistakes/Mxx/ holds one mistake as a patch
 * for Field Ledger (haxe.patch) and for its TypeScript twin (ts.patch). For
 * each side, the runner copies the app to a temporary directory (never the
 * working tree), applies the patch, runs the side's stages in order, and stops
 * at the first stage that rejects the mistake.
 * How: `npm run benchmark:dx-mistakes [-- --only M01,M02] [-- --json]
 * [-- --logs <dir>]`. The full run builds each app up to 41 times. It is slow
 * and does not belong in a test lane. docs/dx-benchmark.md explains the
 * stages and the result for beginners. Stage 4 uses the Chromium build that
 * the pinned Playwright installs (`npx --no-install playwright install
 * chromium`), not a browser of the host, and the report names its version.
 *
 * Stages (docs/dx-mistake-catalogue.md and its rulings of 2026-12-02):
 * - Field Ledger: 1 `nextjshx generate --no-check` (the Haxe compile and the
 *   adapter plan); 2 the repository's React Hooks lint of the generated
 *   client modules; 3 `nextjshx build`. Stage 1 already published the
 *   output, so the build finds it unchanged and skips its own strict `tsc`
 *   and route parity check. The type check inside `next build` reads the same
 *   strict tsconfig.json, so a `tsc` error on generated TypeScript still
 *   lands at stage 3 (ruling 4). Forcing the CLI check would repeat the Haxe
 *   compile on every row to check the same files with the same options.
 * - Twin: 1 `next typegen`, `tsc --noEmit`, and the errors and warnings of the
 *   Next TypeScript plugin through a scripted tsserver (ruling 2); 2
 *   `eslint . --max-warnings 0` (ruling 3); 3 `next build`.
 * - Both: 4 `next start`, the mistake's witness scenario, then the shared
 *   Playwright spec. A spec test fails on its third failed attempt; an attempt
 *   in which the browser did not start does not count, and a test left
 *   undecided by such faults makes the row invalid (`specOutcome`). The
 *   witness rejects only when two runs on fresh servers each see a problem
 *   and the mistake's defect (`witnessDecision`); a witness step that fails
 *   twice makes the row invalid. 5 nothing rejects the mistake, but the
 *   witness's defect check proves that the mistake is live. A false defect check makes the row
 *   invalid, not "never". The JSON report records, per cell, the witness runs
 *   and the tests that needed a retry. The exit code is 1 when the run or any
 *   row is invalid.
 * Bands (ruling 1): compile = stages 1 to 3, runtime = 4, never = 5. A side
 * rejects strictly earlier only when its band is earlier.
 *
 * Before any mistake runs, each unpatched side must pass every stage, and
 * every selected witness must see no problem and no defect. Otherwise the run
 * is invalid.
 */

import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SELF = fileURLToPath(import.meta.url);
export const MISTAKES_DIR = "benchmarks/dx-mistakes";
export const SIDES = ["haxe", "ts"];
export const SIDE_LABELS = { haxe: "Field Ledger", ts: "TypeScript twin" };
/** Each side's app folder, relative to the repository root. A patch may touch only this folder. */
export const APP_DIRS = { haxe: "examples/todoapp-next", ts: "benchmarks/field-ledger-ts" };
/** The repository files that the Haxe app needs next to it: the NextJsHx library, Haxe pins, and the shared UI. */
const HAXE_SUPPORT = ["package.json", "package-lock.json", ".haxerc", "haxe_libraries", "src", "examples/showcase-ui"];
/** Packages that scripts/examples/todoapp-next.mjs links into the Haxe app before its build. */
const HAXE_LINKED_PACKAGES = [
  "@dnd-kit/helpers",
  "@dnd-kit/react",
  "@nextjshx/showcase-ui",
  "@tailwindcss/cli",
  "next",
  "nuqs",
  "react",
  "react-dom",
  "react-is",
  "recharts",
  "tailwindcss",
  "typescript",
];
/**
 * The generated client modules that scripts/examples/todoapp-next.mjs lints
 * with the React Hooks rules (verifyReactLint). A test keeps the two lists
 * equal. They cover 6 of the 10 client modules.
 */
export const HAXE_LINTED_MODULES = [
  "todoapp/client/MutationHook.tsx",
  "todoapp/client/FailureRecoveryHook.tsx",
  "todoapp/client/CreateTodoForm.tsx",
  "todoapp/client/FailureRecoveryProbe.tsx",
  "todoapp/client/SortableTodoList.tsx",
  "todoapp/client/TodoRowActions.tsx",
];
/** The run state that the shared spec seeds; a witness may seed its own. */
export const SMOKE_STATE = `id\tcompleted\tpriority\ttitle\tnote
shape-first-release\tfalse\tP0\tRuntime state won the read\tThe production server reopened the isolated state file instead of freezing seed bytes.
prove-production-build\ttrue\tP1\tProve the production build\tKeep Next typegen and the framework build as independent verifiers.
write-adoption-guide\tfalse\tP2\tWrite the adoption guide\tShow where Haxe improves authoring while native Next behavior stays visible.
`;
const MINUTE = 60_000;
const TIMEOUTS = { compile: 20 * MINUTE, lint: 10 * MINUTE, build: 40 * MINUTE, server: 3 * MINUTE, witness: 10 * MINUTE, spec: 60 * MINUTE };

export class DxMistakesFailure extends Error {}

// ------------------------------------------------------------ pure decisions

const BAND_RANK = { unrepresentable: 0, compile: 1, runtime: 2, never: 3 };

/** Names the band of a fine stage (ruling 1). Stage 0 is a mistake that the side's normal API cannot express. */
export function bandOf(stage) {
  if (stage === 0) return "unrepresentable";
  if (stage === 1 || stage === 2 || stage === 3) return "compile";
  if (stage === 4) return "runtime";
  if (stage === 5) return "never";
  throw new DxMistakesFailure(`unknown stage ${JSON.stringify(stage)}`);
}

/**
 * Runs `stages` in order and stops at the first one that rejects.
 *
 * Each stage is `{ stage, step, run }`, and `run(context)` resolves to
 * `{ ok, diagnostic?, defect?, invalid?, record? }`. A harness fault (a
 * timeout, a missing tool) is thrown, not returned, so it can never look like
 * a rejection. `invalid` (such as a witness step that failed twice) stops the
 * row as invalid. `record` fields (witness runs, retried tests) are copied
 * into the result.
 * Returns `{ stage, band, step, diagnostic, defect }` for the first rejection,
 * stage 5 when nothing rejects and the defect check is true, or
 * `{ invalid }` when nothing rejects and the defect check is not true.
 */
export async function runStages(stages, context) {
  let defect = null;
  const record = {};
  for (const { stage, step, run } of stages) {
    const outcome = await run(context);
    if (outcome.defect !== undefined) defect = outcome.defect;
    Object.assign(record, outcome.record);
    if (outcome.invalid !== undefined) return { invalid: outcome.invalid, defect, ...record };
    if (!outcome.ok) {
      return { stage, band: bandOf(stage), step, diagnostic: outcome.diagnostic ?? "", defect, ...record };
    }
  }
  if (defect === true) return { stage: 5, band: bandOf(5), step: "none", diagnostic: "", defect, ...record };
  return {
    invalid: "every stage passed, but the witness defect check did not prove that the mistake is live",
    defect,
    ...record,
  };
}

/**
 * Checks one unpatched side: every stage must pass, and no witness may report
 * a problem or a defect. Returns the list of problems; empty means valid.
 */
export function baselineProblems(result) {
  const problems = [];
  if (result.error !== undefined) problems.push(result.error);
  if (result.stage !== undefined && result.stage !== 5) {
    problems.push(`stage ${result.stage} (${result.step}) rejected the unpatched app: ${result.diagnostic}`);
  }
  for (const witness of result.witnesses ?? []) {
    if (witness.invalid !== undefined) {
      problems.push(`${witness.id} witness: ${witness.invalid}`);
      continue;
    }
    for (const problem of witness.problems) problems.push(`${witness.id} witness: ${problem}`);
    if (witness.defect !== false) problems.push(`${witness.id} witness: the defect check is ${witness.defect} on the unpatched app`);
  }
  return problems;
}

/** The process exit code: 1 when the run or any row is invalid, else 0. */
export function exitCode(report) {
  if (!report.valid) return 1;
  return report.rows.some((row) => SIDES.some((side) => row[side]?.invalid !== undefined)) ? 1 : 0;
}

/** Compares one row by band: "earlier" means Field Ledger rejects in an earlier band. */
export function compareRow(row) {
  const haxe = row.haxe;
  const ts = row.ts;
  if (haxe?.band === undefined || ts?.band === undefined) return "invalid";
  const difference = BAND_RANK[haxe.band] - BAND_RANK[ts.band];
  return difference < 0 ? "earlier" : difference > 0 ? "later" : "tie";
}

/**
 * Applies the D4 rule to the counted rows: NextJsHx rejects every mistake no
 * later than the twin, and at least five strictly earlier by band.
 */
export function d4Verdict(rows) {
  const counted = rows.filter((row) => row.counted !== false);
  const by = (comparison) => counted.filter((row) => compareRow(row) === comparison).map((row) => row.id);
  const verdict = { earlier: by("earlier"), tie: by("tie"), later: by("later"), invalid: by("invalid") };
  const complete = verdict.invalid.length === 0;
  const met = complete && verdict.later.length === 0 && verdict.earlier.length >= 5;
  return { ...verdict, counted: counted.length, complete, met };
}

/**
 * Checks a patch against the catalogue's rules. A patch touches only its own
 * app, never a test, lint, or TypeScript config, and adds no suppression
 * comment. It adds a cast only where the cast is the mistake (`allowCast`).
 */
export function patchProblems(text, side, { allowCast = false } = {}) {
  const problems = [];
  const app = `${APP_DIRS[side]}/`;
  const files = new Set();
  for (const line of text.split("\n")) {
    const header = /^diff --git a\/(\S+) b\/(\S+)$/.exec(line);
    if (header !== null) {
      files.add(header[1]);
      files.add(header[2]);
    }
  }
  if (files.size === 0) problems.push("the patch has no `diff --git` header");
  for (const file of files) {
    if (!file.startsWith(app)) problems.push(`${file} is outside ${APP_DIRS[side]}`);
    if (/(^|\/)(eslint\.config\.[cm]?[jt]s|tsconfig\.json|playwright\.config\.[cm]?js|\.eslintrc[^/]*)$|(^|\/)tests?\//.test(file)) {
      problems.push(`${file} is a test, lint, or TypeScript config file`);
    }
  }
  const added = text
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .map((line) => line.slice(1));
  for (const line of added) {
    if (/eslint-disable|@ts-(ignore|expect-error|nocheck)|@:nullSafety\(Off\)|\buntyped\b/.test(line)) {
      problems.push(`adds a suppression: ${line.trim()}`);
    }
    const cast = side === "haxe" ? /\bcast\b/.test(line) : /\bas\s+(?!const\b)[A-Za-z_{[(]/.test(line);
    if (cast && !allowCast) problems.push(`adds a cast: ${line.trim()}`);
  }
  return problems;
}

/** Removes inherited Git variables, so a child process can never act on this repository by accident. */
export function cleanEnv(env, extra = {}) {
  const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("GIT_")));
  return { ...clean, CI: "1", NEXT_TELEMETRY_DISABLED: "1", ...extra };
}

/**
 * Applies a `git diff` patch to the files under `root`. `root` must not be in
 * a Git work tree: the ceiling stops Git from looking above it, so the patch
 * applies to plain files and touches no repository.
 */
export function applyPatch(patchFile, root) {
  const env = cleanEnv(process.env, { GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(root)) });
  const result = spawnSync("git", ["apply", "--whitespace=nowarn", path.resolve(patchFile)], {
    cwd: root,
    env,
    encoding: "utf8",
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new DxMistakesFailure(`${path.basename(patchFile)} does not apply: ${(result.stderr || result.stdout).trim()}`);
  }
}

/** Parses `--only M01,M02`, `--json`, and `--logs <dir>`. */
export function parseArgs(args) {
  const options = { only: null, json: false, logs: null };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--json") options.json = true;
    else if (arg === "--only" || arg === "--logs") {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) throw new DxMistakesFailure(`${arg} needs a value`);
      index += 1;
      if (arg === "--logs") options.logs = path.resolve(value);
      else {
        options.only = value.split(",").map((id) => id.trim()).filter((id) => id !== "");
        const bad = options.only.find((id) => !/^M\d{2}[a-z]?$/.test(id));
        if (bad !== undefined) throw new DxMistakesFailure(`--only expects ids such as M01,M02, not ${bad}`);
      }
    } else throw new DxMistakesFailure(`unknown option ${arg}; expected --only, --json, or --logs`);
  }
  return options;
}

// ------------------------------------------------------------ mistakes

/** Reads every mistake folder, or only the ids in `only`, sorted by id. */
export function loadMistakes(root = ROOT, only = null) {
  const directory = path.join(root, MISTAKES_DIR);
  const ids = fs
    .readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (only !== null) {
    const unknown = only.filter((id) => !ids.includes(id));
    if (unknown.length > 0) throw new DxMistakesFailure(`no mistake folder for ${unknown.join(", ")}`);
  }
  return ids
    .filter((id) => only === null || only.includes(id))
    .map((id) => {
      const folder = path.join(directory, id);
      const meta = JSON.parse(fs.readFileSync(path.join(folder, "meta.json"), "utf8"));
      if (meta.id !== id) throw new DxMistakesFailure(`${id}/meta.json names ${meta.id}`);
      const mistake = { ...meta, folder, patches: {}, witness: path.join(folder, "witness.mjs") };
      for (const side of SIDES) {
        const patch = path.join(folder, `${side}.patch`);
        if (!fs.existsSync(patch)) throw new DxMistakesFailure(`${id} has no ${side}.patch`);
        const problems = patchProblems(fs.readFileSync(patch, "utf8"), side, { allowCast: meta.allowCast?.[side] === true });
        if (problems.length > 0) throw new DxMistakesFailure(`${id}/${side}.patch: ${problems.join("; ")}`);
        mistake.patches[side] = patch;
      }
      if (!fs.existsSync(mistake.witness)) throw new DxMistakesFailure(`${id} has no witness.mjs`);
      return mistake;
    });
}

// ------------------------------------------------------------ processes

function sanitize(text, workspace) {
  let clean = text.replace(/\x1b\[[0-9;]*m/g, "");
  if (workspace !== undefined) clean = clean.split(workspace).join("<copy>");
  return clean.split(ROOT).join("<repo>").split(os.homedir()).join("~");
}

/**
 * The lines that name a compile or build error, best first. The summary line
 * "Turbopack build failed with N errors" and the build's experiment list
 * ("⨯ agentUpgrade") name no error, so they never match. A bundler crash
 * reads "Error [TurbopackInternalError]: ...".
 */
export const BUILD_PATTERNS = [
  /\.hx:\d+/,
  /error TS\d+/,
  /Type error:/,
  /Module not found/,
  /^Error: (?!Turbopack build failed)/,
  /^Error \[\w+\]: /,
];

function meaningfulLines(text) {
  return text
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function firstIndex(lines, patterns) {
  for (const pattern of patterns) {
    const index = lines.findIndex((line) => pattern.test(line));
    if (index !== -1) return index;
  }
  return 0;
}

/** The first line of `text` that matches one of `patterns`, else the first non-empty line. */
export function firstLine(text, patterns = []) {
  const lines = meaningfulLines(text);
  return (lines[firstIndex(lines, patterns)] ?? "").slice(0, 400);
}

/** The first build error line, with its first "Caused by" reason when the tool prints one. */
export function buildDiagnostic(text) {
  const lines = meaningfulLines(text);
  const index = firstIndex(lines, BUILD_PATTERNS);
  let line = lines[index] ?? "";
  if (lines[index + 1] === "Caused by:" && lines[index + 2]?.startsWith("- ")) line += ` (caused by: ${lines[index + 2].slice(2)})`;
  return line.slice(0, 400);
}

/** Runs one command and resolves to `{ status, output }`. A timeout throws; it is a harness fault. */
function runCommand(command, args, { cwd, env, timeoutMs, log }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child);
    }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (status) => {
      clearTimeout(timer);
      const output = Buffer.concat(chunks).toString("utf8");
      log?.(`$ ${[command, ...args].join(" ")}\n(cwd ${cwd})\n${output}\n[exit ${status}${timedOut ? ", timed out" : ""}]\n`);
      if (timedOut) reject(new DxMistakesFailure(`${path.basename(command)} ${args.slice(0, 2).join(" ")} timed out after ${timeoutMs / MINUTE} min`));
      else resolve({ status, output });
    });
  });
}

function killGroup(child) {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

function copyFiles(files, from, to) {
  for (const file of files) {
    const target = path.join(to, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(from, file), target);
  }
}

/** Copies a directory tree with its symlinks; a copy-on-write clone where the file system has one. */
function cloneTree(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const args = process.platform === "darwin" ? ["-cR", from, to] : ["-a", "--reflink=auto", from, to];
  const result = spawnSync("cp", args, { encoding: "utf8" });
  if (result.status !== 0) throw new DxMistakesFailure(`could not copy ${from}: ${result.stderr.trim()}`);
}

/** Lists tracked and untracked, not ignored, files under `paths`, as Git sees the working tree. */
function listFiles(paths) {
  const result = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...paths], {
    cwd: ROOT,
    env: cleanEnv(process.env),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) throw new DxMistakesFailure(`git ls-files failed: ${result.stderr.trim()}`);
  return result.stdout.split("\0").filter((file) => file !== "" && fs.existsSync(path.join(ROOT, file)));
}

function canConnect(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

function reservePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// ------------------------------------------------------------ workspaces

/**
 * Builds one temporary workspace per side: a snapshot of the app's files, the
 * repository files that it needs, and a clone of its installed packages. The
 * clone is a real directory, because Turbopack rejects a node_modules symlink
 * that points outside the project root.
 */
function createWorkspace(side, tmpRoot) {
  const workspace = path.join(tmpRoot, side);
  const pristine = path.join(tmpRoot, `${side}-pristine`);
  const appFiles = listFiles([APP_DIRS[side]]).map((file) => path.relative(APP_DIRS[side], file));
  copyFiles(appFiles, path.join(ROOT, APP_DIRS[side]), pristine);
  if (side === "haxe") {
    copyFiles(listFiles(HAXE_SUPPORT), ROOT, workspace);
    cloneTree(path.join(ROOT, "node_modules"), path.join(workspace, "node_modules"));
    cloneTree(path.join(ROOT, "examples/showcase-ui/node_modules"), path.join(workspace, "examples/showcase-ui/node_modules"));
  } else {
    const installed = path.join(ROOT, APP_DIRS.ts, "node_modules");
    if (!fs.existsSync(installed)) {
      throw new DxMistakesFailure(`${APP_DIRS.ts}/node_modules is missing; run npm ci in ${APP_DIRS.ts} first`);
    }
    cloneTree(installed, path.join(workspace, APP_DIRS.ts, "node_modules"));
  }
  return { side, root: workspace, app: path.join(workspace, APP_DIRS[side]), pristine, appFiles };
}

/** Restores the app folder to the snapshot: every file except node_modules is replaced, so no build output survives. */
function resetApp(workspace) {
  fs.mkdirSync(workspace.app, { recursive: true });
  for (const entry of fs.readdirSync(workspace.app)) {
    if (entry !== "node_modules") fs.rmSync(path.join(workspace.app, entry), { recursive: true, force: true });
  }
  copyFiles(workspace.appFiles, workspace.pristine, workspace.app);
  if (workspace.side === "haxe") {
    for (const name of HAXE_LINKED_PACKAGES) {
      const link = path.join(workspace.app, "node_modules", name);
      if (fs.existsSync(link)) continue;
      fs.mkdirSync(path.dirname(link), { recursive: true });
      fs.symlinkSync(path.relative(path.dirname(link), path.join(workspace.root, "node_modules", name)), link, "dir");
    }
  }
}

function toolEnv(workspace) {
  const bins = [path.dirname(process.execPath)];
  if (workspace.side === "haxe") bins.push(path.join(workspace.root, "node_modules/.bin"));
  return cleanEnv(process.env, { PATH: [...bins, process.env.PATH].join(path.delimiter) });
}

// ------------------------------------------------------------ Field Ledger stages

const CLI = path.join(ROOT, "tools/cli/.tmp/src/cli.js");

function cliDiagnostic(output) {
  const start = output.indexOf("{");
  if (start === -1) return firstLine(output, [/error|Error/]);
  try {
    const envelope = JSON.parse(output.slice(start));
    const error = envelope.error ?? {};
    const detail = buildDiagnostic(String(error.actual ?? ""));
    return `${error.code ?? "error"}: ${error.message ?? ""} ${detail}`.trim();
  } catch {
    return firstLine(output, [/error|Error/]);
  }
}

function haxeStages(workspace, log) {
  const env = toolEnv(workspace);
  const node = process.execPath;
  return [
    {
      stage: 1,
      step: "nextjshx generate (Haxe)",
      run: async () => {
        const { status, output } = await runCommand(node, [CLI, "generate", "--json", "--no-check"], { cwd: workspace.app, env, timeoutMs: TIMEOUTS.compile, log });
        return { ok: status === 0, diagnostic: sanitize(cliDiagnostic(output), workspace.root) };
      },
    },
    {
      stage: 2,
      step: "React Hooks lint (generated)",
      run: async () => {
        const messages = await lintGeneratedHooks(workspace);
        log?.(`React Hooks lint of ${HAXE_LINTED_MODULES.length} generated modules:\n${messages.join("\n") || "(no errors or warnings)"}\n`);
        return { ok: messages.length === 0, diagnostic: messages[0] ?? "" };
      },
    },
    {
      stage: 3,
      step: "nextjshx build (next build)",
      run: async () => {
        const tailwind = path.join(workspace.root, "node_modules/@tailwindcss/cli/dist/index.mjs");
        const styles = await runCommand(node, [tailwind, "-i", "styles/app.css", "-o", "public/styles.css", "--minify"], { cwd: workspace.app, env, timeoutMs: TIMEOUTS.lint, log });
        if (styles.status !== 0) throw new DxMistakesFailure(`Tailwind failed: ${firstLine(styles.output)}`);
        const { status, output } = await runCommand(node, [CLI, "build", "--json", "--", "--turbopack"], { cwd: workspace.app, env, timeoutMs: TIMEOUTS.build, log });
        return { ok: status === 0, diagnostic: sanitize(cliDiagnostic(output), workspace.root) };
      },
    },
  ];
}

/** The React Hooks rules of scripts/examples/todoapp-next.mjs, applied to the same generated modules. Warnings count. */
async function lintGeneratedHooks(workspace) {
  const [{ ESLint }, typescriptParser, reactHooks] = await Promise.all([
    import("eslint"),
    import("@typescript-eslint/parser").then((module) => module.default),
    import("eslint-plugin-react-hooks").then((module) => module.default),
  ]);
  const linter = new ESLint({
    // ESLint ignores files outside its base path, and the copy is outside the repository.
    cwd: workspace.app,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.{ts,tsx}"],
        languageOptions: {
          parser: typescriptParser,
          parserOptions: { ecmaFeatures: { jsx: true }, ecmaVersion: "latest", sourceType: "module" },
        },
        plugins: { "react-hooks": reactHooks },
        rules: {
          "react-hooks/exhaustive-deps": "error",
          "react-hooks/purity": "error",
          "react-hooks/rules-of-hooks": "error",
        },
      },
    ],
  });
  const messages = [];
  for (const relative of HAXE_LINTED_MODULES) {
    const file = path.join(workspace.app, "src-gen", relative);
    if (!fs.existsSync(file)) throw new DxMistakesFailure(`generated module ${relative} is missing`);
    const [result] = await linter.lintText(fs.readFileSync(file, "utf8"), { filePath: file });
    for (const message of result.messages) {
      if (message.ruleId === null && message.fatal !== true) {
        throw new DxMistakesFailure(`the Hooks lint did not lint ${relative}: ${message.message}`);
      }
      messages.push(`src-gen/${relative}:${message.line}:${message.column} ${message.ruleId ?? "eslint"}: ${message.message}`);
    }
  }
  return messages;
}

// ------------------------------------------------------------ twin stages

function tsStages(workspace, log) {
  const env = toolEnv(workspace);
  const node = process.execPath;
  const bin = (relative) => path.join(workspace.app, "node_modules", relative);
  return [
    {
      stage: 1,
      step: "tsc + Next TS plugin",
      run: async () => {
        const typegen = await runCommand(node, [bin("next/dist/bin/next"), "typegen"], { cwd: workspace.app, env, timeoutMs: TIMEOUTS.compile, log });
        if (typegen.status !== 0) return { ok: false, diagnostic: sanitize(firstLine(typegen.output, [/rror/]), workspace.root) };
        const tsc = await runCommand(node, [bin("typescript/bin/tsc"), "--noEmit"], { cwd: workspace.app, env, timeoutMs: TIMEOUTS.compile, log });
        if (tsc.status !== 0) return { ok: false, diagnostic: sanitize(firstLine(tsc.output, [/error TS\d+/]), workspace.root) };
        const files = workspace.appFiles.filter((file) => /\.(ts|tsx|mts)$/.test(file)).map((file) => path.join(workspace.app, file));
        const diagnostics = await probeTsServer({ appDir: workspace.app, files, tsserver: bin("typescript/lib/tsserver.js"), env, log });
        return { ok: diagnostics.length === 0, diagnostic: diagnostics[0] ?? "" };
      },
    },
    {
      stage: 2,
      step: "eslint --max-warnings 0",
      run: async () => {
        const { status, output } = await runCommand(node, [bin("eslint/bin/eslint.js"), ".", "--max-warnings", "0"], { cwd: workspace.app, env, timeoutMs: TIMEOUTS.lint, log });
        return { ok: status === 0, diagnostic: sanitize(eslintDiagnostic(output), workspace.root) };
      },
    },
    {
      stage: 3,
      step: "next build",
      run: async () => {
        const { status, output } = await runCommand(node, [bin("next/dist/bin/next"), "build"], { cwd: workspace.app, env, timeoutMs: TIMEOUTS.build, log });
        return { ok: status === 0, diagnostic: sanitize(buildDiagnostic(output), workspace.root) };
      },
    },
  ];
}

function eslintDiagnostic(output) {
  const lines = output.split("\n");
  let file = "";
  for (const line of lines) {
    if (/^\S.*\.(ts|tsx|mjs|js)$/.test(line.trim())) file = line.trim();
    const message = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.*)$/.exec(line);
    if (message !== null) return `${file}:${message[1]}:${message[2]} ${message[3]} ${message[4].replace(/\s{2,}/g, " ")}`;
  }
  return firstLine(output, [/problem/]);
}

/**
 * Asks tsserver, with the app's tsconfig and its `next` plugin, for the
 * syntactic and semantic diagnostics of each file. Returns the errors and
 * warnings as `file:line:col TSxxxx message` lines (ruling 2). This is what an
 * editor shows; `tsc` alone never loads the plugin.
 */
export async function probeTsServer({ appDir, files, tsserver, env, log, timeoutMs = TIMEOUTS.compile }) {
  const child = spawn(process.execPath, [tsserver, "--disableAutomaticTypingAcquisition", "--locale", "en"], {
    cwd: appDir,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = Buffer.alloc(0);
  let sequence = 0;
  const pending = new Map();
  child.stdout.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const separator = buffer.indexOf("\r\n\r\n");
      if (separator === -1) return;
      const length = Number(/Content-Length: (\d+)/.exec(buffer.subarray(0, separator).toString("utf8"))?.[1]);
      if (buffer.length < separator + 4 + length) return;
      const message = JSON.parse(buffer.subarray(separator + 4, separator + 4 + length).toString("utf8"));
      buffer = buffer.subarray(separator + 4 + length);
      if (message.type === "response" && pending.has(message.request_seq)) {
        pending.get(message.request_seq)(message);
        pending.delete(message.request_seq);
      }
    }
  });
  child.stderr.resume();
  const request = (command, args) =>
    new Promise((resolve) => {
      sequence += 1;
      pending.set(sequence, resolve);
      child.stdin.write(`${JSON.stringify({ seq: sequence, type: "request", command, arguments: args })}\n`);
    });
  const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const found = [];
  try {
    const opened = await Promise.race([
      request("updateOpen", { openFiles: files.map((file) => ({ file, projectRootPath: appDir })) }),
      exited.then(() => null),
    ]);
    if (opened === null || !opened.success) throw new DxMistakesFailure(`tsserver did not open the app: ${opened?.message ?? "it exited"}`);
    for (const file of files) {
      for (const command of ["syntacticDiagnosticsSync", "semanticDiagnosticsSync"]) {
        const response = await Promise.race([request(command, { file, includeLinePosition: true }), exited.then(() => null)]);
        if (response === null) throw new DxMistakesFailure(`tsserver exited during ${command}`);
        for (const item of response.body ?? []) {
          if (item.category !== "error" && item.category !== "warning") continue;
          const where = `${path.relative(appDir, file)}:${item.startLocation.line}:${item.startLocation.offset}`;
          found.push(`${where} ${item.category} TS${item.code}: ${String(item.message).split("\n")[0]}`);
        }
      }
    }
  } finally {
    clearTimeout(timer);
    child.kill("SIGKILL");
  }
  log?.(`tsserver probe of ${files.length} files:\n${found.join("\n") || "(no errors or warnings)"}\n`);
  return found;
}

// ------------------------------------------------------------ runtime stage

function nextBin(workspace) {
  return path.join(workspace.app, "node_modules/next/dist/bin/next");
}

/** Starts `next start` with one isolated run folder, as the shared spec does. */
async function startServer(workspace, state, log) {
  const runId = `dx-${randomUUID()}`;
  const runRoot = path.join(workspace.app, workspace.side === "haxe" ? ".nextjshx" : ".e2e", "runs", runId);
  const statePath = path.join(runRoot, "todoapp-state.tsv");
  fs.mkdirSync(runRoot, { recursive: true, mode: 0o700 });
  fs.writeFileSync(statePath, state, { encoding: "utf8", mode: 0o600 });
  const port = await reservePort();
  const env = cleanEnv(process.env, {
    NEXTJSHX_TODO_DETAIL_DELAY_MS: "0",
    NEXTJSHX_TODO_RUN_ID: runId,
    FIELD_LEDGER_DETAIL_DELAY_MS: "0",
    FIELD_LEDGER_DATA_DIR: runRoot,
  });
  const child = spawn(process.execPath, [nextBin(workspace), "start", ".", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: workspace.app,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const baseURL = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + TIMEOUTS.server;
  // Wait for the port, not for a page: a readiness request would render the app with the witness's state,
  // and its server errors would be blamed on the witness.
  while (!(await canConnect(port))) {
    if (child.exitCode !== null) throw new DxMistakesFailure(`next start exited: ${firstLine(output, [/rror/])}`);
    if (Date.now() > deadline) {
      killGroup(child);
      throw new DxMistakesFailure("next start did not listen in time");
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return {
    baseURL,
    runRoot,
    statePath,
    output: () => output,
    async stop() {
      killGroup(child);
      log?.(`next start output:\n${output}\n`);
      fs.rmSync(runRoot, { recursive: true, force: true });
    },
  };
}

/** Reads the browser name and version from the output of `<browser> --version`, or returns null. */
export function parseBrowserVersion(text) {
  const match = /^(\S.*?)\s+(\d+(?:\.\d+)+)$/.exec(String(text).trim());
  return match === null ? null : { name: match[1], version: match[2] };
}

/**
 * The D4 browser: the Playwright release and the Chromium build that it
 * installs. The root package-lock.json is not frozen, so this frozen file
 * holds the pin. A Playwright bump stops the run until this pin changes with
 * design-reviewer sign-off.
 */
export const PINNED_BROWSER = Object.freeze({ playwright: "1.62.1", version: "151.0.7922.34", revision: "1234" });

/**
 * Lists each way in which the installed Playwright differs from
 * PINNED_BROWSER. `playwright` is the version in playwright-core's
 * package.json, and `browsers` is the list in its browsers.json.
 */
export function pinDifferences({ playwright, browsers }) {
  const chromium = browsers.find((browser) => browser.name === "chromium");
  const differences = [];
  if (playwright !== PINNED_BROWSER.playwright) differences.push(`Playwright ${playwright}, not ${PINNED_BROWSER.playwright}`);
  if (chromium?.browserVersion !== PINNED_BROWSER.version) differences.push(`Chromium ${chromium?.browserVersion}, not ${PINNED_BROWSER.version}`);
  if (chromium?.revision !== PINNED_BROWSER.revision) differences.push(`Chromium revision ${chromium?.revision}, not ${PINNED_BROWSER.revision}`);
  return differences;
}

/** Reads the installed playwright-core's version and browser list. */
export function installedPlaywright(root = ROOT) {
  const core = path.join(root, "node_modules/playwright-core");
  return {
    playwright: JSON.parse(fs.readFileSync(path.join(core, "package.json"), "utf8")).version,
    browsers: JSON.parse(fs.readFileSync(path.join(core, "browsers.json"), "utf8")).browsers,
  };
}

let pinned;

/**
 * The browser of stage 4, for the witnesses and the shared spec: the Chromium
 * build of PINNED_BROWSER. Never a browser of the host, which can update
 * itself during a run, so `NEXTJSHX_CHROME` does not apply. The installed
 * Playwright must match the pin, and the binary must report the pinned
 * version. Returns `{ executablePath, record }`, once per run; `record`
 * (name, version, Playwright version, Chromium revision) goes into the report,
 * which holds no local path.
 */
function pinnedBrowser() {
  pinned ??= (async () => {
    const differences = pinDifferences(installedPlaywright());
    if (differences.length > 0) {
      throw new DxMistakesFailure(
        `the installed Playwright is not the D4 pin: ${differences.join("; ")}. A new D4 browser needs design-reviewer sign-off (docs/dx-benchmark.md#freeze)`,
      );
    }
    const { playwright, version, revision } = PINNED_BROWSER;
    const { chromium } = await import("playwright-core");
    const executablePath = chromium.executablePath();
    if (!fs.existsSync(executablePath)) {
      throw new DxMistakesFailure(
        `the Chromium ${version} that Playwright ${playwright} pins is not installed; run \`npx --no-install playwright install chromium\``,
      );
    }
    const result = spawnSync(executablePath, ["--version"], { env: cleanEnv(process.env), encoding: "utf8", timeout: MINUTE });
    const found = parseBrowserVersion(result.stdout ?? "");
    if (result.status !== 0 || found === null || found.version !== version) {
      throw new DxMistakesFailure(
        `the pinned Chromium reports ${JSON.stringify(sanitize((result.stdout ?? "").trim()))}, not version ${version} of Playwright ${playwright}: ${sanitize(result.error?.message ?? (result.stderr ?? "").trim())}`,
      );
    }
    return { executablePath, record: { ...found, playwright, revision } };
  })();
  return pinned;
}

/** The browser did not start or open a page. A harness fault, retried; never a rejection. */
class BrowserStartFailure extends DxMistakesFailure {}
const BROWSER_ATTEMPTS = 5;

/**
 * Decides a witness from its runs so far, or returns null when it needs one
 * more run. Each run is `{ problems, defect, stepFailed }`.
 * - A clean run (no problem, no failed step) means no rejection; its defect
 *   check is the witness's defect.
 * - A rejection needs two runs that each see a problem and the
 *   mistake-specific defect, so host load alone cannot invent one.
 * - Problems in two runs without the defect are reported but reject nothing.
 * - Two runs with problems that disagree on the defect make the witness
 *   invalid, whatever their order.
 * - A witness step that fails twice makes the witness invalid. A failed step
 *   is never a rejection.
 * At most three runs decide: a failed step plus two runs with problems.
 */
export function witnessDecision(runs) {
  const failed = runs.filter((run) => run.stepFailed !== null);
  if (failed.length >= 2) return { invalid: `the witness step failed twice: ${failed.at(-1).stepFailed}` };
  const usable = runs.filter((run) => run.stepFailed === null);
  const clean = usable.find((run) => run.problems.length === 0);
  if (clean !== undefined) return { rejected: false, defect: clean.defect, problems: [], detail: clean.detail ?? "" };
  if (usable.length < 2) return null;
  // Runs that disagree on the defect must not be settled by their order.
  if (new Set(usable.map((run) => run.defect === true)).size > 1) {
    return { invalid: `the witness runs disagree on the defect check: ${usable.map((run) => run.defect).join(", ")}` };
  }
  const last = usable.at(-1);
  const rejected = last.defect === true;
  return { rejected, defect: last.defect, problems: last.problems, detail: last.detail ?? "" };
}

/**
 * Runs one witness until `witnessDecision` decides. The witness module exports
 * `default async ({ page, baseURL, statePath, readState, side })` that
 * resolves to `{ defect, detail }`, and may export `state` (the TSV to seed),
 * `allowedResponses` (such as "404 /todos/missing"), `allowedErrors`, and
 * `viewport`. Browser errors, failed responses, and server errors are
 * problems. Each run uses a fresh server. A browser that does not start is
 * retried, up to BROWSER_ATTEMPTS times. Returns the decision and `runs`.
 */
export async function runWitness(workspace, witnessFile, id, log) {
  const runs = [];
  let decision = null;
  while (decision === null) {
    const run = await witnessWithRetries(workspace, witnessFile, id, log);
    runs.push(run);
    log?.(`${id} witness run ${runs.length}: ${JSON.stringify(run)}\n`);
    decision = witnessDecision(runs);
  }
  return { id, ...decision, runs: runs.length };
}

async function witnessWithRetries(workspace, witnessFile, id, log) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await witnessOnce(workspace, witnessFile, id, log);
    } catch (error) {
      if (!(error instanceof BrowserStartFailure) || attempt === BROWSER_ATTEMPTS) throw error;
      progress(`${id} witness: ${error.message}; attempt ${attempt + 1} of ${BROWSER_ATTEMPTS}`);
    }
  }
}

async function witnessOnce(workspace, witnessFile, id, log) {
  const witness = await import(pathToFileURL(witnessFile).href);
  const server = await startServer(workspace, witness.state ?? SMOKE_STATE, log);
  const [{ chromium }, { launchBoundedBrowser }] = await Promise.all([import("playwright-core"), import("../testing/bounded-browser.mjs")]);
  const { executablePath } = await pinnedBrowser();
  const problems = [];
  const allowedErrors = witness.allowedErrors ?? [];
  const allowed = (text) => allowedErrors.some((marker) => text.includes(marker));
  const serverProblems = () =>
    server
      .output()
      .split("\n")
      .filter((line) => /^\s*⨯/.test(line) && !allowed(line))
      .map((line) => `server error: ${line.trim()}`);
  const result = (defect, detail, stepFailed = null) => ({
    problems: [...new Set(problems)].map((problem) => sanitize(problem, workspace.root)),
    defect,
    detail,
    stepFailed: stepFailed === null ? null : sanitize(stepFailed, workspace.root),
  });
  let browser;
  let page;
  try {
    try {
      browser = await launchBoundedBrowser({
        label: `dx-mistakes ${id}`,
        executablePath,
        launch: () => chromium.launch({ executablePath, headless: true, args: ["--disable-dev-shm-usage", "--no-sandbox"] }),
      });
      page = await browser.newPage({ viewport: witness.viewport ?? { width: 1440, height: 1000 } });
    } catch (error) {
      throw new BrowserStartFailure(`the browser did not start: ${String(error.message).split("\n")[0]}`);
    }
    page.setDefaultTimeout(60_000);
    const allowedResponses = new Set(witness.allowedResponses ?? []);
    page.on("pageerror", (error) => {
      if (!allowed(error.message)) problems.push(`browser error: ${error.message.split("\n")[0]}`);
    });
    page.on("console", (message) => {
      if (message.type() === "error" && !allowed(message.text())) problems.push(`browser console error: ${message.text().split("\n")[0]}`);
    });
    page.on("response", (response) => {
      const status = `${response.status()} ${new URL(response.url()).pathname}`;
      if (response.status() >= 400 && !allowedResponses.has(status)) problems.push(`unexpected HTTP ${status}`);
    });
    const readState = () => fs.readFileSync(server.statePath, "utf8");
    let timer;
    let outcome;
    try {
      outcome = await Promise.race([
        witness.default({ page, baseURL: server.baseURL, statePath: server.statePath, readState, side: workspace.side }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new DxMistakesFailure("witness timed out")), TIMEOUTS.witness);
        }),
      ]).finally(() => clearTimeout(timer));
    } catch (error) {
      if (error instanceof DxMistakesFailure) throw error;
      // A witness step that fails (a missing element, a failed assertion) decides nothing.
      problems.push(...serverProblems());
      return result(null, "", String(error.message).split("\n")[0]);
    }
    problems.push(...serverProblems());
    return result(outcome.defect === true, outcome.detail ?? "");
  } finally {
    if (browser !== undefined) await browser.close().catch(() => {});
    await server.stop();
  }
}

/** A spec test fails when this many of its attempts fail for a reason other than a browser start fault. */
const SPEC_FAILURES = 3;
/** Extra attempts that replace attempts lost to browser start faults. */
const SPEC_START_FAULT_ATTEMPTS = 3;
/**
 * Playwright's `--retries`: three failures plus the start-fault allowance. A
 * test with at most three start faults is always decided in these attempts.
 */
export const SPEC_RETRIES = SPEC_FAILURES - 1 + SPEC_START_FAULT_ATTEMPTS;

/**
 * The first lines of the errors of an attempt in which the browser did not
 * start. The harness logs show three of them: Playwright's timeout while it
 * sets up its own browser, context, or page fixture, so before the test's
 * first step (`Test timeout of 90000ms exceeded while setting up "context".`),
 * the interrupted `browser.newContext`, and `TimeoutError: browserType.launch:
 * Timeout 180000ms exceeded.`. A failed new page is the same fault one step
 * later. A setup timeout of any other fixture, such as the spec's app server,
 * can come from the mistake, so it counts as a failure.
 */
const START_FAULT_PATTERNS = [
  /^Test timeout of \d+ms exceeded while setting up "(?:browser|context|page)"\.$/,
  /^(?:\w+: )?browser\.newContext: /,
  /^(?:\w+: )?browserType\.launch: /,
  /^(?:\w+: )?(?:browser|browserContext)\.newPage: /,
];

/**
 * Classifies one attempt of a test in Playwright's JSON report: "passed",
 * "fault" when every error shows that the browser did not start, "failure"
 * for any other failed or timed-out attempt (an assertion, a locator, a
 * timeout inside the test), or "stopped" (interrupted).
 */
export function attemptKind(result) {
  if (result.status === "passed") return "passed";
  if (result.status !== "failed" && result.status !== "timedOut") return "stopped";
  const lines = (result.errors ?? []).map((error) => firstLine(String(error.message ?? "")));
  const fault = lines.length > 0 && lines.every((line) => START_FAULT_PATTERNS.some((pattern) => pattern.test(line)));
  return fault ? "fault" : "failure";
}

/** The first line of an attempt's first error, with the locator that it names. */
function attemptError(result) {
  const lines = meaningfulLines(String(result.errors?.[0]?.message ?? ""));
  const locator = lines.find((line) => line.startsWith("Locator: "));
  return `${lines[0] ?? `the attempt ${result.status}`}${locator === undefined ? "" : ` (${locator})`}`.slice(0, 400);
}

/** Lists the tests of a Playwright JSON report, named as the line reporter names them (`file:line:col › title`). */
function specTests(report, root) {
  const tests = [];
  const visit = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      const file = path.relative(root, path.resolve(String(report.config?.rootDir ?? root), spec.file)).split(path.sep).join("/");
      const name = `${file}:${spec.line}:${spec.column} › ${[...titles, spec.title].join(" › ")}`;
      for (const test of spec.tests ?? []) tests.push({ name, results: test.results ?? [] });
    }
    for (const child of suite.suites ?? []) visit(child, [...titles, child.title]);
  };
  for (const fileSuite of report.suites ?? []) visit(fileSuite, []);
  return tests;
}

/**
 * Decides the shared spec from Playwright's JSON report and exit status.
 * Each test's attempts are read in order. An attempt that fails only because
 * the browser did not start does not count. The first pass, or the third
 * failure that counts, decides the test; later attempts change nothing.
 * Returns `{ ok: false, diagnostic }` when a test failed, `{ ok: false,
 * invalid }` when a test that ran was not decided (its attempts ran out on
 * start faults, or the run stopped) or the run failed without a failed test,
 * else `{ ok: true }`. `retriedTests` lists the tests that passed only on a
 * retry, those that failed, and each start-fault attempt.
 */
export function specOutcome(report, status, root = ROOT) {
  const retriedTests = { passedOnRetry: [], failedAllAttempts: [], startFaults: [] };
  const failed = [];
  const undecided = [];
  for (const { name, results } of specTests(report, root)) {
    const attempts = results.filter((result) => result.status !== "skipped");
    // A test with no attempt did not run: --max-failures stopped the spec before it.
    if (attempts.length === 0) continue;
    let failures = 0;
    let verdict = null;
    let error = "";
    for (const [index, result] of attempts.entries()) {
      const kind = attemptKind(result);
      if (kind === "passed") {
        verdict = "passed";
        if (index > 0) retriedTests.passedOnRetry.push(name);
      } else if (kind === "fault") {
        retriedTests.startFaults.push(`${name} (attempt ${index + 1})`);
      } else if (kind === "failure") {
        failures += 1;
        error = attemptError(result);
        if (failures === SPEC_FAILURES) verdict = "failed";
      }
      if (verdict !== null || kind === "stopped") break;
    }
    if (verdict === "failed") {
      retriedTests.failedAllAttempts.push(name);
      failed.push(`${name}: ${error}`);
    } else if (verdict === null) {
      undecided.push(`${name}: no decision after ${attempts.length} attempts (${failures} failed, the others did not start the browser or stopped)`);
    }
  }
  if (failed.length > 0) return { ok: false, diagnostic: `shared spec: ${failed[0]}`, retriedTests };
  if (undecided.length > 0) return { ok: false, invalid: `shared spec: ${undecided.join("; ")}`, retriedTests };
  if (status !== 0) {
    const reason = firstLine(String(report.errors?.[0]?.message ?? ""));
    return { ok: false, invalid: `the shared spec exited with ${status}, but no test failed: ${reason}`, retriedTests };
  }
  return { ok: true, retriedTests };
}

/**
 * Runs the frozen shared spec against the copied app and decides it with
 * `specOutcome`. Unlike the zero-retry E2E lane, a test fails only when three
 * attempts fail, on both sides alike: on a loaded host, pointer-drag journeys
 * fail now and then in both apps. An attempt in which the browser did not
 * start is not counted, and Playwright's extra retries replace it, at most
 * three times; a test that runs out of attempts on such faults makes the row
 * invalid, never stage 4. Playwright cannot stop on the third failure, so a
 * failed test also uses its extra attempts; they change nothing.
 */
export async function runSpec(workspace, { maxFailures, log } = {}) {
  const reportFile = path.join(workspace.root, ".playwright-report.json");
  fs.rmSync(reportFile, { force: true });
  // playwright.config.mjs launches the browser that NEXTJSHX_CHROME names: here, always the pinned Chromium.
  const { executablePath } = await pinnedBrowser();
  const env = cleanEnv(process.env, { FIELD_LEDGER_APP_DIR: workspace.app, PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile, NEXTJSHX_CHROME: executablePath });
  const args = [
    path.join(ROOT, "node_modules/@playwright/test/cli.js"),
    "test",
    "--config",
    path.join(ROOT, "playwright.config.mjs"),
    "--output",
    path.join(workspace.root, ".playwright-results"),
    "--reporter",
    "line,json",
    "--retries",
    String(SPEC_RETRIES),
    ...(maxFailures === undefined ? [] : ["--max-failures", String(maxFailures)]),
  ];
  const { status, output } = await runCommand(process.execPath, args, { cwd: ROOT, env, timeoutMs: TIMEOUTS.spec, log });
  let report;
  try {
    report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
  } catch {
    throw new DxMistakesFailure(`the shared spec wrote no readable JSON report (exit ${status}): ${sanitize(firstLine(output, [/Error/]), workspace.root)}`);
  }
  const outcome = specOutcome(report, status);
  for (const key of ["diagnostic", "invalid"]) {
    if (outcome[key] !== undefined) outcome[key] = sanitize(outcome[key], workspace.root);
  }
  return outcome;
}

function runtimeStage(workspace, mistake, log) {
  return {
    stage: 4,
    step: "runtime (witness, shared spec)",
    run: async () => {
      const witness = await runWitness(workspace, mistake.witness, mistake.id, log);
      const record = { witnessRuns: witness.runs };
      if (witness.invalid !== undefined) return { invalid: witness.invalid, record };
      if (witness.rejected) return { ok: false, diagnostic: witness.problems[0], defect: true, record };
      // Problems seen twice without the mistake's defect are recorded; the spec still decides.
      if (witness.problems.length > 0) record.witnessProblems = witness.problems;
      const spec = await runSpec(workspace, { maxFailures: 1, log });
      record.retriedTests = spec.retriedTests;
      // A test that only start faults left undecided rejects nothing: the row is invalid.
      if (spec.invalid !== undefined) return { invalid: spec.invalid, defect: witness.defect, record };
      return { ok: spec.ok, diagnostic: spec.diagnostic, defect: witness.defect, record };
    },
  };
}

// ------------------------------------------------------------ orchestration

function sideStages(workspace, log) {
  return workspace.side === "haxe" ? haxeStages(workspace, log) : tsStages(workspace, log);
}

function logger(logs, name) {
  if (logs === null) return undefined;
  fs.mkdirSync(logs, { recursive: true });
  const file = path.join(logs, `${name}.log`);
  fs.writeFileSync(file, "");
  return (text) => fs.appendFileSync(file, `${text}\n`);
}

function progress(message) {
  process.stderr.write(`[dx-mistakes] ${message}\n`);
}

/** Runs one unpatched side: stages 1 to 3, every selected witness, and the full spec. */
async function runBaseline(workspace, mistakes, logs) {
  const log = logger(logs, `baseline-${workspace.side}`);
  resetApp(workspace);
  try {
    for (const { stage, step, run } of sideStages(workspace, log)) {
      progress(`baseline ${workspace.side}: stage ${stage} ${step}`);
      const outcome = await run();
      if (!outcome.ok) return { stage, step, diagnostic: outcome.diagnostic };
    }
    const witnesses = [];
    for (const mistake of mistakes) {
      progress(`baseline ${workspace.side}: witness ${mistake.id}`);
      witnesses.push(await runWitness(workspace, mistake.witness, mistake.id, log));
    }
    progress(`baseline ${workspace.side}: shared spec`);
    const spec = await runSpec(workspace, { log });
    if (spec.invalid !== undefined) return { error: spec.invalid, witnesses, retriedTests: spec.retriedTests };
    if (!spec.ok) return { stage: 4, step: "shared spec", diagnostic: spec.diagnostic, witnesses, retriedTests: spec.retriedTests };
    return { stage: 5, witnesses, retriedTests: spec.retriedTests };
  } catch (error) {
    if (!(error instanceof DxMistakesFailure)) throw error;
    return { error: sanitize(error.message, workspace.root) };
  }
}

async function runMistake(workspace, mistake, logs) {
  const log = logger(logs, `${mistake.id}-${workspace.side}`);
  resetApp(workspace);
  try {
    applyPatch(mistake.patches[workspace.side], workspace.root);
    const stages = [...sideStages(workspace, log), runtimeStage(workspace, mistake, log)];
    return await runStages(
      stages.map((stage) => ({
        ...stage,
        run: (context) => {
          progress(`${mistake.id} ${workspace.side}: stage ${stage.stage} ${stage.step}`);
          return stage.run(context);
        },
      })),
      {},
    );
  } catch (error) {
    if (!(error instanceof DxMistakesFailure)) throw error;
    return { invalid: `harness fault: ${sanitize(error.message, workspace.root)}`, defect: null };
  }
}

async function measure({ only, logs }) {
  const mistakes = loadMistakes(ROOT, only);
  // Before any build, so that a missing browser stops the run at once.
  const browser = (await pinnedBrowser()).record;
  progress(`browser: ${browserLine(browser)}`);
  const ensure = spawnSync(process.execPath, ["tools/cli/scripts/ensure-build.mjs", "runtime"], { cwd: ROOT, env: cleanEnv(process.env), encoding: "utf8" });
  if (ensure.status !== 0) throw new DxMistakesFailure(`could not build the NextJsHx CLI: ${ensure.stderr.trim()}`);
  const tmpRoot = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "nextjshx-dx-mistakes-"));
  try {
    const workspaces = {};
    const baseline = {};
    for (const side of SIDES) {
      progress(`copying ${SIDE_LABELS[side]} to a temporary workspace`);
      workspaces[side] = createWorkspace(side, tmpRoot);
      const result = await runBaseline(workspaces[side], mistakes, logs);
      baseline[side] = {
        problems: baselineProblems(result),
        repeatedWitnesses: (result.witnesses ?? []).filter((witness) => witness.runs > 1).map((witness) => `${witness.id} (${witness.runs} runs)`),
        retriedTests: result.retriedTests ?? null,
      };
    }
    const valid = SIDES.every((side) => baseline[side].problems.length === 0);
    const rows = [];
    if (valid) {
      for (const mistake of mistakes) {
        const row = { id: mistake.id, title: mistake.title, counted: mistake.counted !== false, expected: mistake.expected ?? {} };
        for (const side of SIDES) row[side] = await runMistake(workspaces[side], mistake, logs);
        row.comparison = compareRow(row);
        rows.push(row);
      }
    }
    const complete = only === null;
    return { schemaVersion: 1, mistakes: mistakes.map((mistake) => mistake.id), browser, baseline, valid, rows, d4: valid ? { ...d4Verdict(rows), allMistakes: complete } : null };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------ output

function cell(result) {
  if (result === undefined) return "-";
  if (result.invalid !== undefined) return "invalid";
  return `${result.stage} ${result.band}`;
}

/** What a cell needed beyond one witness run and first-attempt tests. */
export function cellNotes(result) {
  const notes = [];
  if (result.witnessRuns > 1) notes.push(`decided after ${result.witnessRuns} witness runs`);
  if (result.witnessProblems !== undefined) notes.push(`witness problems without the defect: ${result.witnessProblems.join("; ")}`);
  const retried = result.retriedTests;
  if (retried !== undefined && retried !== null) {
    if (retried.passedOnRetry.length > 0) notes.push(`passed only on a retry: ${retried.passedOnRetry.join("; ")}`);
    if (retried.failedAllAttempts.length > 0) notes.push(`failed three counted attempts: ${retried.failedAllAttempts.join("; ")}`);
    if (retried.startFaults.length > 0) notes.push(`browser start faults, not counted as attempts: ${retried.startFaults.join("; ")}`);
  }
  return notes;
}

/** Names the browser of a report, for example "Google Chrome for Testing 151.0.7922.34 (Playwright 1.62.1, Chromium revision 1234)". */
export function browserLine({ name, version, playwright, revision }) {
  return `${name} ${version} (Playwright ${playwright}, Chromium revision ${revision})`;
}

/** Formats the report as Markdown. Row order and text depend only on the results. */
export function formatReport(report) {
  const lines = ["# D4 earlier errors", "", `- Browser: ${browserLine(report.browser)}`];
  for (const side of SIDES) {
    const { problems, repeatedWitnesses = [], retriedTests } = report.baseline[side];
    const notes = cellNotes({ retriedTests });
    if (repeatedWitnesses.length > 0) notes.unshift(`witnesses run more than once: ${repeatedWitnesses.join(", ")}`);
    const suffix = notes.length === 0 ? "" : ` (${notes.join("; ")})`;
    lines.push(`- Unpatched ${SIDE_LABELS[side]}: ${problems.length === 0 ? "passes every stage" : `INVALID: ${problems.join(" | ")}`}${suffix}`);
  }
  if (!report.valid) {
    lines.push("", "The run is invalid: an unpatched side did not pass every stage. No mistake was measured.", "");
    return `${lines.join("\n")}\n`;
  }
  lines.push("", "| Id | Mistake | Field Ledger | TypeScript twin | Field Ledger is |", "| --- | --- | --- | --- | --- |");
  for (const row of report.rows) {
    const note = row.counted ? "" : " (not counted)";
    lines.push(`| ${row.id} | ${row.title}${note} | ${cell(row.haxe)} | ${cell(row.ts)} | ${row.comparison} |`);
  }
  lines.push("", "First diagnostic of each rejection:", "");
  for (const row of report.rows) {
    for (const side of SIDES) {
      const result = row[side];
      const text = result.invalid ?? (result.stage === 5 ? "nothing rejected it; the witness defect check is true" : `${result.step}: ${result.diagnostic}`);
      const notes = cellNotes(result);
      const suffix = notes.length === 0 ? "" : ` (${notes.join("; ")})`;
      lines.push(`- ${row.id} ${SIDE_LABELS[side]}: ${`${text}${suffix}`.replace(/\|/g, "\\|")}`);
    }
  }
  const d4 = report.d4;
  lines.push(
    "",
    `D4 rule (${d4.counted} counted rows${d4.allMistakes ? "" : ", partial selection"}): strictly earlier ${d4.earlier.length} (${d4.earlier.join(", ") || "none"}); later ${d4.later.length} (${d4.later.join(", ") || "none"}); ties ${d4.tie.length}; invalid ${d4.invalid.length} (${d4.invalid.join(", ") || "none"}).`,
    `D4 rule met: ${d4.met ? "yes" : "no"}.`,
    "",
  );
  return `${lines.join("\n")}\n`;
}

async function main(args) {
  const options = parseArgs(args);
  const report = await measure(options);
  process.stdout.write(options.json ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
  process.exitCode = exitCode(report);
}

if (process.argv[1] === SELF) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof DxMistakesFailure)) throw error;
    console.error(`[dx-mistakes] ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
