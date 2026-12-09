#!/usr/bin/env node
/**
 * Builds through one shared Haxe compilation server, as an editor does, and
 * requires the verdict of a fresh build.
 *
 * Why: the Haxe extension of VS Code keeps one compilation server
 * (`haxe --wait`). It sends every completion, hover, and file-change notice to
 * that server, and a build can use it too (`haxe --connect`). The server keeps
 * the typed modules of earlier requests and types again only the modules that
 * changed. Build macros run only for the modules that are typed again, so a
 * NextJsHx check that reads only what build macros recorded in the current
 * request sees part of the program. Once, a completion request inside the
 * async `render` of the Field Ledger detail page made the next build through
 * the same server fail with a wrong NXHX-CACHE-SUSPENSE-0008: the page was
 * typed again, but its `@:next.loading` declaration came from the cache.
 * What: two sequences, each on its own server on a free loopback port.
 * - Field Ledger (examples/todoapp-next) with its real compiler file
 *   (.nextjshx/toolchain/nextjshx.hxml): a build, the D7 completion request
 *   `control.completion.toplevel` (inside `render`, from
 *   scripts/benchmarks/d7-editor.mjs), a build, a `server/invalidate` notice
 *   for the page file (what the editor sends after an edit), and a build. Each
 *   build must pass, as a fresh build of the unchanged source does.
 * - The negative control, the cache-boundaries fixture page
 *   `NativeLoadingPage`: its handwritten loading.tsx is the only file that
 *   covers it. With the file, a build passes. Without the file, the next build
 *   reuses every typed module and must still report the error of a fresh
 *   build without a server. With the file again, a build passes.
 * The builds use `--no-output`: the check runs after typing, and no
 * generated code is written. A passing build still writes the adapter plan
 * that its compiler file names, in an ignored folder.
 * How: `npm run test:compiler-server`. Each server runs in its own process
 * group, which the script stops when it ends, also after a failure.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { EXAMPLE, QUERIES, parseAnswer, prepareQuery } from "../benchmarks/d7-editor.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const HAXE = path.join(ROOT, "node_modules/.bin/haxe");
const CLI_INDEX = path.join(ROOT, "tools/cli/.tmp/src/index.js");
const TOOLCHAIN_HXML = ".nextjshx/toolchain/nextjshx.hxml";
const DETAIL = "haxe/todoapp/app/TodoDetailPage.hx";
const COMPLETION = "control.completion.toplevel";
const FIXTURE_BUILD = Object.freeze([
  "tests/cache-boundaries/build-negative.hxml",
  "-D",
  "cache_boundary_case=accepted-suspense-native",
  ...["genes.ts", "genes.ts.no_extension", "genes.ts.jsx_import_source=react", "nextjshx.cache-components"].flatMap(
    (define) => ["-D", define],
  ),
  "--no-output",
]);
const FIXTURE_APP = path.join(ROOT, "tests/cache-boundaries/next-app/app");
const NATIVE_LOADING = path.join(FIXTURE_APP, "accepted-suspense-native/[id]/loading.tsx");
const SUSPENSE_CODE = "NXHX-CACHE-SUSPENSE-0008";
const READY_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 10_000;
const COMPILE_TIMEOUT_MS = 600_000;

class CompilerServerFailure extends Error {}

/** Process groups of the servers that are still running; `exit` stops them if a step throws. */
const runningGroups = new Set();

/**
 * Signals a whole process group. ESRCH means that the group is gone. macOS
 * answers EPERM for a group whose last members have exited but are not yet
 * reaped, so EPERM counts as gone once the group leader has exited.
 */
function killGroup(pid, signal, leaderExited = false) {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH" && !(error.code === "EPERM" && leaderExited)) throw error;
  }
}

process.on("exit", () => {
  for (const pid of runningGroups) killGroup(pid, "SIGKILL", true);
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => process.exit(1));
}

function shown(text) {
  return text.split(`${ROOT}${path.sep}`).join("").trim();
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function canConnect(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.end();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/**
 * Starts `haxe --wait` in its own process group. The lix `haxe` command is a
 * Node shim that starts the compiler as its child, so stopping the group stops
 * both processes.
 */
async function startServer(cwd) {
  const port = await freePort();
  const child = spawn(HAXE, ["--wait", String(port)], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  runningGroups.add(child.pid);
  let log = "";
  child.stdout.on("data", (chunk) => (log += chunk));
  child.stderr.on("data", (chunk) => (log += chunk));
  const exited = new Promise((resolve) => child.once("exit", resolve));
  let alive = true;
  exited.then(() => (alive = false));
  const stop = async () => {
    killGroup(child.pid, "SIGTERM", !alive);
    let timer;
    await Promise.race([exited, new Promise((resolve) => (timer = setTimeout(resolve, STOP_TIMEOUT_MS)))]);
    clearTimeout(timer);
    // The shim may exit before its compiler child; KILL the whole group either way.
    killGroup(child.pid, "SIGKILL", !alive);
    runningGroups.delete(child.pid);
  };
  const started = Date.now();
  while (!(await canConnect(port))) {
    if (!alive || Date.now() - started > READY_TIMEOUT_MS) {
      const problem = alive ? `gave no answer within ${READY_TIMEOUT_MS} ms` : "exited";
      await stop();
      throw new CompilerServerFailure(`haxe --wait ${port} ${problem}:\n${shown(log)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  console.log(`[compiler-server] haxe --wait ${port} (in ${path.relative(ROOT, cwd) || "."})`);
  return { port, stop };
}

/** Sends one request (a build or a `--display` request) to the server. */
function compile(server, cwd, args, label) {
  const started = Date.now();
  const result = spawnSync(HAXE, ["--connect", String(server.port), ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: COMPILE_TIMEOUT_MS,
  });
  if (result.error !== undefined) throw result.error;
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  console.log(`[compiler-server] ${label}: exit ${result.status} in ${Date.now() - started} ms`);
  return { status: result.status, output };
}

function assertBuildPasses(result, label) {
  if (result.status !== 0 || result.output.includes("NXHX-")) {
    throw new CompilerServerFailure(`${label} must pass, as a fresh build does; it exited ${result.status}:\n${shown(result.output)}`);
  }
}

function assertAnswered(result, label) {
  const answer = parseAnswer(result.output);
  if (result.status !== 0 || answer.error !== undefined) {
    throw new CompilerServerFailure(`${label} got no answer (exit ${result.status}):\n${shown(result.output)}`);
  }
}

function prepareToolchain() {
  const ensured = spawnSync(process.execPath, ["scripts/ensure-build.mjs", "runtime"], {
    cwd: path.join(ROOT, "tools/cli"),
    encoding: "utf8",
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (ensured.error !== undefined || ensured.status !== 0) {
    throw new CompilerServerFailure("tools/cli/scripts/ensure-build.mjs runtime failed");
  }
}

async function fieldLedger() {
  // The compiler-owned session that `nextjshx` commands and editors share.
  const { discoverNextProject, ensureCompilerToolchain } = await import(pathToFileURL(CLI_INDEX).href);
  ensureCompilerToolchain(discoverNextProject(EXAMPLE));
  const build = [TOOLCHAIN_HXML, "--no-output"];
  const query = QUERIES.find((entry) => entry.id === COMPLETION);
  assert(query !== undefined, `scripts/benchmarks/d7-editor.mjs lost the question ${COMPLETION}`);
  assert.equal(query.file, DETAIL, `${COMPLETION} must ask inside the render function of ${DETAIL}`);
  const { request } = prepareQuery(query, (file) => fs.readFileSync(path.resolve(EXAMPLE, file), "utf8"));
  const invalidate = { jsonrpc: "2.0", id: 2, method: "server/invalidate", params: { file: DETAIL } };
  const server = await startServer(EXAMPLE);
  try {
    assertBuildPasses(compile(server, EXAMPLE, build, "Field Ledger build"), "The first Field Ledger build");
    assertAnswered(
      compile(server, EXAMPLE, [TOOLCHAIN_HXML, "--display", JSON.stringify(request)], `completion ${COMPLETION}`),
      `The completion request ${COMPLETION}`,
    );
    assertBuildPasses(
      compile(server, EXAMPLE, build, "Field Ledger build after the completion request"),
      "The Field Ledger build after the completion request",
    );
    assertAnswered(
      compile(server, EXAMPLE, [TOOLCHAIN_HXML, "--display", JSON.stringify(invalidate)], `server/invalidate ${DETAIL}`),
      `The server/invalidate notice for ${DETAIL}`,
    );
    assertBuildPasses(
      compile(server, EXAMPLE, build, `Field Ledger build after ${DETAIL} changed`),
      `The Field Ledger build after ${DETAIL} changed`,
    );
  } finally {
    await server.stop();
  }
}

function writeNativeLoading() {
  fs.mkdirSync(path.dirname(NATIVE_LOADING), { recursive: true });
  fs.writeFileSync(NATIVE_LOADING, "export default function Loading() {\n  return null;\n}\n", "utf8");
}

/** Removes the handwritten loading file and the folders that held only it. */
function removeNativeLoading() {
  fs.rmSync(NATIVE_LOADING, { force: true });
  let directory = path.dirname(NATIVE_LOADING);
  while (directory !== FIXTURE_APP && fs.existsSync(directory) && fs.readdirSync(directory).length === 0) {
    fs.rmdirSync(directory);
    directory = path.dirname(directory);
  }
}

function suspenseLine(output) {
  return output.split("\n").find((line) => line.includes(SUSPENSE_CODE)) ?? null;
}

async function negativeControl() {
  assert.equal(fs.existsSync(NATIVE_LOADING), false, `${path.relative(ROOT, NATIVE_LOADING)} must not exist before the test`);
  // The oracle: a fresh build without a server and without the loading file.
  const fresh = spawnSync(HAXE, FIXTURE_BUILD, { cwd: ROOT, encoding: "utf8", timeout: COMPILE_TIMEOUT_MS });
  if (fresh.error !== undefined) throw fresh.error;
  const expected = suspenseLine(`${fresh.stdout}${fresh.stderr}`);
  assert.equal(fresh.status, 1, "A fresh fixture build without the loading file must fail");
  assert(expected?.includes("cache_boundaries_negative.NativeLoadingPage.render"), `unexpected fresh failure:\n${fresh.stderr}`);
  const server = await startServer(ROOT);
  try {
    writeNativeLoading();
    assertBuildPasses(compile(server, ROOT, FIXTURE_BUILD, "fixture build with loading.tsx"), "The fixture build with loading.tsx");
    removeNativeLoading();
    const missing = compile(server, ROOT, FIXTURE_BUILD, "fixture build without loading.tsx");
    if (missing.status !== 1 || suspenseLine(missing.output) !== expected) {
      throw new CompilerServerFailure(
        `The fixture build without loading.tsx must fail as a fresh build does:\n${expected}\nIt exited ${missing.status}:\n${shown(missing.output)}`,
      );
    }
    writeNativeLoading();
    assertBuildPasses(
      compile(server, ROOT, FIXTURE_BUILD, "fixture build with loading.tsx again"),
      "The fixture build with loading.tsx again",
    );
  } finally {
    removeNativeLoading();
    await server.stop();
  }
}

async function main() {
  prepareToolchain();
  await fieldLedger();
  await negativeControl();
  console.log("[compiler-server] every build through a shared server gave the verdict of a fresh build");
}

try {
  await main();
} catch (error) {
  if (!(error instanceof CompilerServerFailure) && !(error instanceof assert.AssertionError)) throw error;
  console.error(`[compiler-server] ERROR: ${error.message}`);
  process.exitCode = 1;
}
