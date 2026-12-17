#!/usr/bin/env node
/**
 * Builds through one shared Haxe compilation server, as an editor does, and
 * requires the verdict and the plans of a fresh build.
 *
 * Why: the Haxe extension of VS Code keeps one compilation server
 * (`haxe --wait`). It sends every completion, hover, and file-change notice to
 * that server, and a build can use it too (`haxe --connect`). The server keeps
 * the typed modules of earlier requests and types again only the modules that
 * changed. Build macros run only for the modules that are typed again, so a
 * NextJsHx check or plan that reads only what build macros recorded in the
 * current request sees part of the program. Once, a completion request inside
 * the async `render` of the Field Ledger detail page made the next build
 * through the same server fail with a wrong NXHX-CACHE-SUSPENSE-0008: the page
 * was typed again, but its `@:next.loading` declaration came from the cache.
 * The adapter plan and the environment boundary audit had the same fault: a
 * build after a `server/invalidate` notice planned only some of the Field
 * Ledger adapters, a build of the unchanged source planned none, and a
 * client-only module could call a server-only module from the server without
 * NXHX-BOUNDARY-IMPORT-0002. The typed code of a kept module is also not the
 * code that typing made, because the compiler steps after typing change it; a
 * deleted stylesheet did not make the server type its layout again; and a
 * route query marker type that a kept module defined was defined again.
 * What: these sequences, each on its own server on a free loopback port,
 * except the two route-hrefs sequences, which share one.
 * - Field Ledger (examples/todoapp-next) with its real compiler file
 *   (.nextjshx/toolchain/nextjshx.hxml): a build, the D7 completion request
 *   `control.completion.toplevel` (inside `render`, from
 *   scripts/benchmarks/d7-editor.mjs), a build, a `server/invalidate` notice
 *   for the page file (what the editor sends after an edit), a build, and one
 *   more build of the unchanged source. Each build must pass, as a fresh build
 *   of the unchanged source does, and must write the adapter plan and the
 *   boundary report of a fresh build without a server, byte for byte. The
 *   builds name both files with the defines that `nextjshx build` uses.
 *   Then, on the same server, two D7 questions inside the markup of the same
 *   page: `hxx.hover.tag`, a build that must pass with the plans of a fresh
 *   build, and `hxx.completion.tag`. NextJsHx keeps facts for a later
 *   request as metadata on the page class (marks). For an editor question,
 *   Haxe also looks at that metadata: an entry or a value whose position holds
 *   the cursor answers it, and Haxe compares only offsets, not files. Once, the
 *   marks had the position of the class, so these questions got the list of
 *   compiler metadata names and the hover `Literal null`. Neither answer may
 *   come from metadata: no list of metadata names, and no hover on a metadata
 *   entry or a literal. The cursor is on the tag name `Link`, where the file
 *   has no metadata and no literal, and the only other metadata entry of the
 *   class, the `@:build` entry of genes-ts, has other offsets
 *   (scripts/benchmarks/d7-editor.test.mjs records them).
 *   Then the same rule for the module-level `@:next.loading` function of
 *   haxe/todoapp/app/TodoLoading.hx, to which NextJsHx adds a genes-ts
 *   request (`@:genes.moduleFunction`) and `:keep`: a hover and a completion
 *   on a tag name in its markup, on the module that the server kept (warm),
 *   then each of them and a hover on the annotation name, each one after a
 *   `server/invalidate` notice for the file (cold: the server types the file
 *   again, as a new server or an edit does). Once, the request had the
 *   position of the whole function and `:keep` the position of the
 *   annotation: the hovers got `Literal "render"`, the warm completion got the
 *   metadata names, and the annotation hover got `Metadata @:keep`. A list of
 *   metadata names from an entry that starts in the markup is allowed: it is
 *   the `@:privateAccess` entry that genes-ts gives each element (cause 2 in
 *   docs/dx-benchmark.md), and it answers the cold completion.
 * - The page-layouts and metadata-segment fixtures, whose adapter plans hold
 *   what the Field Ledger plan lacks: CSS imports and every kind of segment
 *   config value. A first and an unchanged build through the server must
 *   write the plan of a fresh build, byte for byte.
 * - Three controls that one file decides. With the file, a build passes.
 *   Without it, the next build must report the exact line of a fresh build
 *   without the file. With the file again, a build passes.
 *   - The cache-boundaries page `NativeLoadingPage`, which only its
 *     handwritten loading.tsx covers. The build without the file reuses every
 *     typed module.
 *   - The cache-boundaries page `DeadBranchPage`, which calls `connection()`
 *     in an `if (false)` branch, with its handwritten loading.tsx. The steps
 *     after typing remove the branch from the typed code that the server
 *     keeps, so the check must use what it found when it typed the page.
 *   - The page-layouts layout `MissingCss` and its stylesheet missing.css.
 *     The server must type the layout again when the stylesheet is gone.
 * - The cache-boundaries page `ClosureCallPage`, whose closure calls
 *   `connection()`. A fresh build passes, because the check does not follow
 *   calls in nested functions. The steps after typing put the body of the
 *   closure, which is called at once, in its place. A first and an unchanged
 *   build through the server must pass too.
 * - The route-hrefs fixture, where AboutRoute and SparseRoute build a query
 *   href for the same pathname and so share one marker type. A first build,
 *   a build after a `server/invalidate` notice for each of the two files, and
 *   an unchanged build must pass, as a fresh build does.
 * - The route href literal control, on the same server, with two modules that
 *   the test writes in an ignored folder: `LiteralCaller` passes the
 *   module-level `final ID` of `LiteralValue` to `TodoRoute.href`. The
 *   literal check (RouteHrefLiteralCheck) reads a class only in the request
 *   that types it, so a class that the server kept after a failed build could
 *   skip the check. The builds install the check in each request, as a
 *   NextJsHx compiler file does. A first build with `ID = "item"` passes.
 *   Then only `LiteralValue` changes to `ID = ".."`, and that build and two
 *   more of the unchanged source must each report the exact
 *   NXHX-ROUTE-HREF-VALUE-0001 line of a fresh build at the unchanged call in
 *   `LiteralCaller`. With `ID = "item"` again, a build passes.
 * - The boundary negative control, the environment-boundaries fixture: a
 *   build of the positive modules passes and leaves the server-only module
 *   `ServerSecrets` in the server. The next build adds the client-only module
 *   `ClientServerOnly`, which calls it, and must report the exact
 *   NXHX-BOUNDARY-IMPORT-0002 line of a fresh build without a server,
 *   although `ServerSecrets` comes from the server. The positive build then
 *   passes again.
 * - The kept-source boundary control, two modules that the test writes in an
 *   ignored folder: the client-only `KeptSource` calls `KeptTarget`. While
 *   `KeptTarget` is `@:next.shared`, a first and an unchanged build pass and
 *   write the boundary report of a fresh build, byte for byte; the unchanged
 *   build keeps both modules. Then only `KeptTarget` changes to
 *   `@:next.serverOnly`, and the next build must report the exact line of a
 *   fresh build at the unchanged call in `KeptSource`. With `@:next.shared`
 *   again, a build passes.
 * The builds use `--no-output`: the checks run after typing, and no
 * generated code is written. A passing build still writes the plans that its
 * defines or its compiler file name, in ignored folders.
 * Each server must prove before the first request of its sequence, and
 * again after the last one, that it is the program that answers on its port
 * (see `withServer`), so no other program on the host answers a build.
 * The sequences that use different fixture folders run at the same time (see
 * SEQUENCE_GROUPS). Each sequence keeps its own server and its own order, so
 * this changes no check; it only makes the lane shorter.
 * How: `npm run test:compiler-server`. Each server, and each Haxe step, runs
 * in its own process group, which the script stops when it ends, also after a
 * failure. A step that takes longer than two minutes fails with its name. Each
 * build, request, and server start prints its time, and each group of
 * sequences prints its total. On exit, also after SIGTERM or SIGINT, the
 * script removes every fixture file that it wrote (see `cleanUp`), and each
 * run first removes what a run that got SIGKILL left (see `removeLeftovers`).
 * compiler-server.test.mjs checks both. The npm script passes `--lane`: then
 * the run fails unless every sequence passed, also when the direct-run guard
 * at the end of this file is false and no sequence runs (see LANE_FLAG).
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { EXAMPLE, QUERIES, codePointOffset, parseAnswer, prepareQuery, resolveSpan, uniqueIndex } from "../benchmarks/d7-editor.mjs";
import { checkServerIdentity, newServerIdentity } from "./haxe-server-identity.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const HAXE = path.join(ROOT, "node_modules/.bin/haxe");
const CLI_INDEX = path.join(ROOT, "tools/cli/.tmp/src/index.js");
const TOOLCHAIN_HXML = ".nextjshx/toolchain/nextjshx.hxml";
const DETAIL = "haxe/todoapp/app/TodoDetailPage.hx";
const COMPLETION = "control.completion.toplevel";
/** D7 questions inside the markup of DETAIL, which no metadata may answer; see `markupQuestion`. */
const MARKUP_QUESTIONS = Object.freeze(["hxx.hover.tag", "hxx.completion.tag"]);
/** The `mode.kind` of a completion list of metadata names in the Haxe display protocol (`CompletionModeKind.Metadata`). */
const METADATA_COMPLETION = 3;
/** A module-level special-file function, which NextJsHx gives a genes-ts request and `:keep`; see `loadingQuestion`. */
const LOADING = "haxe/todoapp/app/TodoLoading.hx";
/** The start of the markup in LOADING: the tag of its root element. */
const LOADING_MARKUP = '<main id="todo-loading"';
/**
 * Editor questions in LOADING, which no metadata may answer. `at` occurs once
 * in the file, and the cursor goes `delta` code points after its start: on the
 * tag name `main` in the markup, or on the annotation name `next.loading`.
 * Each one is asked after a `server/invalidate` notice for LOADING (cold), and
 * the markup questions also on the module that the server kept (warm).
 */
const LOADING_QUESTIONS = Object.freeze([
  { name: "a hover in the markup", method: "display/hover", at: LOADING_MARKUP, delta: 2, warm: true },
  { name: "a completion in the markup", method: "display/completion", at: LOADING_MARKUP, delta: 3, warm: true },
  { name: "a hover on the annotation", method: "display/hover", at: "\n@:next.loading(", delta: 5, warm: false },
]);
/** The cache-boundaries build of one fixture case; the case define selects the pages. */
const fixtureBuild = (name) =>
  Object.freeze([
    "tests/cache-boundaries/build-negative.hxml",
    "-D",
    `cache_boundary_case=${name}`,
    ...["genes.ts", "genes.ts.no_extension", "genes.ts.jsx_import_source=react", "nextjshx.cache-components"].flatMap(
      (define) => ["-D", define],
    ),
    "--no-output",
  ]);
const FIXTURE_APP = path.join(ROOT, "tests/cache-boundaries/next-app/app");
const NATIVE_LOADING = "export default function Loading() {\n  return null;\n}\n";
const SUSPENSE_CODE = "NXHX-CACHE-SUSPENSE-0008";
/** Controls that one file decides; see `fileControl`. */
const FILE_CONTROLS = Object.freeze([
  {
    name: "NativeLoadingPage",
    build: fixtureBuild("accepted-suspense-native"),
    root: FIXTURE_APP,
    file: path.join(FIXTURE_APP, "accepted-suspense-native/[id]/loading.tsx"),
    content: NATIVE_LOADING,
    code: SUSPENSE_CODE,
    names: "cache_boundaries_negative.NativeLoadingPage.render",
  },
  {
    name: "DeadBranchPage",
    build: fixtureBuild("kept-dead-branch"),
    root: FIXTURE_APP,
    file: path.join(FIXTURE_APP, "kept-dead-branch/[id]/loading.tsx"),
    content: NATIVE_LOADING,
    code: SUSPENSE_CODE,
    names: "cache_boundaries_negative.DeadBranchPage.render",
  },
  {
    name: "MissingCss",
    build: Object.freeze(["tests/page-layouts/build-negative.hxml", "-D", "page_layout_case=css-missing"]),
    root: path.join(ROOT, "tests/page-layouts/next-app/app"),
    file: path.join(ROOT, "tests/page-layouts/next-app/app/negative/css-missing/missing.css"),
    content: "section {\n  display: block;\n}\n",
    code: "NXHX-PAGE-LAYOUT-CSS-0014",
    names: '"./missing.css"',
  },
]);
const CLOSURE_CALL_BUILD = fixtureBuild("kept-closure-call");
/** The plans of a Field Ledger build, in an ignored folder; `nextjshx build` names its plans with the same defines. */
const PLAN_FOLDER = ".nextjshx/compiler-server";
const PLANS = Object.freeze([
  { name: "adapter plan", define: "nextjshx.adapter-plan-output", file: `${PLAN_FOLDER}/adapter-plan.json`, list: "intents" },
  { name: "boundary report", define: "nextjshx.boundary-plan-output", file: `${PLAN_FOLDER}/boundary-plan.json`, list: "boundaries" },
]);
const PLAN_DEFINES = Object.freeze(PLANS.flatMap((plan) => ["-D", `${plan.define}=${plan.file}`]));
/** Fixture plans with the shapes that the Field Ledger plan lacks: CSS imports and every segment config value kind. */
const FIXTURE_PLANS = Object.freeze([
  { build: "tests/page-layouts/build-positive.hxml", plan: "tests/page-layouts/.tmp/plan.json" },
  { build: "tests/metadata-segment/build-positive.hxml", plan: "tests/metadata-segment/.tmp/plan.json" },
]);
/** Two modules of this fixture build a query href for "about"; the server may type either one again alone. */
const ROUTE_QUERY_BUILD = Object.freeze(["tests/route-hrefs/build-typescript.hxml", "--no-output"]);
const ROUTE_QUERY_FILES = Object.freeze([
  "tests/route-hrefs/src/route_href_fixture/routes/AboutRoute.hx",
  "tests/route-hrefs/src/route_href_fixture/routes/SparseRoute.hx",
]);
/** The ignored folder of the route href literal control; the test writes its modules there. */
const LITERAL_FOLDER = "tests/route-hrefs/.tmp/literal-check";
const LITERAL_CALLER_FILE = path.join(ROOT, LITERAL_FOLDER, "route_href_literal/LiteralCaller.hx");
const LITERAL_VALUE_FILE = path.join(ROOT, LITERAL_FOLDER, "route_href_literal/LiteralValue.hx");
/**
 * ROUTE_QUERY_BUILD with the same defines, so the literal builds reuse the fixture modules that the server
 * keeps, and the two modules. The route-hrefs fixture installs the literal check only when a companion
 * expands, which a kept companion does not do again. A NextJsHx compiler file installs it in every request
 * (`PageLayoutMacro.install` and `RouteHandlerMacro.install`), so this build does that too.
 */
const LITERAL_BUILD = Object.freeze([
  ...ROUTE_QUERY_BUILD,
  ...["--macro", "nextjshx.route.RouteHrefLiteralCheck.installRouteHrefLiteralCheck()"],
  ...["-cp", LITERAL_FOLDER, "--macro", "include('route_href_literal')"],
]);
const LITERAL_CODE = "NXHX-ROUTE-HREF-VALUE-0001";
const LITERAL_CALLER = [
  "package route_href_literal;",
  "",
  "/** The test never changes this caller. */",
  "class LiteralCaller {",
  "\tpublic static function link() {",
  "\t\treturn route_href_fixture.routes.TodoRoute.href({id: LiteralValue.ID});",
  "\t}",
  "}",
  "",
].join("\n");
const literalValue = (id) => ["package route_href_literal;", "", `final ID = ${JSON.stringify(id)};`, ""].join("\n");
// Both boundary builds have the case define, so they share one cache in the server.
const BOUNDARY_CASE = Object.freeze(["-D", "environment_boundary_case=client-server-only"]);
const BOUNDARY_POSITIVE = Object.freeze(["tests/environment-boundaries/build-typescript.hxml", ...BOUNDARY_CASE, "--no-output"]);
const BOUNDARY_NEGATIVE = Object.freeze(["tests/environment-boundaries/build-negative.hxml", ...BOUNDARY_CASE]);
const BOUNDARY_CODE = "NXHX-BOUNDARY-IMPORT-0002";
/** The ignored folder of the kept-source boundary control; the test writes its modules there. */
const KEPT_FOLDER = "tests/environment-boundaries/.tmp/kept-source";
const KEPT_REPORT = path.join(ROOT, KEPT_FOLDER, "boundary-plan.json");
const KEPT_SOURCE_FILE = path.join(ROOT, KEPT_FOLDER, "environment_boundaries_kept/KeptSource.hx");
const KEPT_TARGET_FILE = path.join(ROOT, KEPT_FOLDER, "environment_boundaries_kept/KeptTarget.hx");
const KEPT_BUILD = Object.freeze([
  ...["-lib", "genes-ts", "-cp", "src", "-cp", "tests/environment-boundaries/src", "-cp", KEPT_FOLDER],
  ...["-js", `${KEPT_FOLDER}/index.js`, "--no-output", "-dce", "full"],
  ...["genes.ts", "genes.ts.no_extension", "js-es=6", `nextjshx.boundary-plan-output=${KEPT_FOLDER}/boundary-plan.json`].flatMap(
    (define) => ["-D", define],
  ),
  ...["--macro", "environment_boundaries.BoundaryFixture.install()", "--macro", "include('environment_boundaries_kept')"],
]);
const KEPT_SOURCE = [
  "package environment_boundaries_kept;",
  "",
  "/** The test never changes this caller. */",
  "@:next.clientOnly",
  "class KeptSource {",
  "\tpublic static function value():String {",
  "\t\treturn KeptTarget.value();",
  "\t}",
  "}",
  "",
].join("\n");
const keptTarget = (metadata) =>
  ["package environment_boundaries_kept;", "", metadata, "class KeptTarget {", "\tpublic static function value():String {", '\t\treturn "kept";', "\t}", "}", ""].join(
    "\n",
  );
const READY_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 10_000;
/** How long one Haxe step (a build or a `--display` request) may take; the lane itself has 600 s. */
const STEP_TIMEOUT_MS = 120_000;

class CompilerServerFailure extends Error {}

/** Process groups of the servers and Haxe steps that are still running; `exit` stops them if a step throws. */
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

/**
 * Fixture files that the test wrote and has not removed yet, each with the
 * folder below which `removeFixtureFile` removes the folders it empties, and
 * folders that the test writes as a whole.
 */
const ownedFiles = new Map();
const ownedFolders = new Set();

/**
 * Stops every process group that still runs and removes every fixture file
 * and folder that the test wrote. It is synchronous, so it can run on `exit`:
 * a SIGTERM or SIGINT (for example, from the lane runner at its time limit)
 * ends the script before its `finally` blocks run, and a file left behind
 * would break page.layouts, cache.boundaries, or the next run of this test.
 */
function cleanUp() {
  for (const pid of runningGroups) {
    try {
      killGroup(pid, "SIGKILL", true);
    } catch (error) {
      console.error(`[compiler-server] could not stop process group ${pid}: ${error.message}`);
    }
  }
  runningGroups.clear();
  for (const [file, root] of ownedFiles) {
    try {
      removeFixtureFile(root, file);
    } catch (error) {
      console.error(`[compiler-server] could not remove ${path.relative(ROOT, file)}: ${error.message}`);
    }
  }
  for (const folder of ownedFolders) {
    try {
      fs.rmSync(folder, { recursive: true, force: true });
      ownedFolders.delete(folder);
    } catch (error) {
      console.error(`[compiler-server] could not remove ${path.relative(ROOT, folder)}: ${error.message}`);
    }
  }
}

process.on("exit", cleanUp);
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
 * Server starts run one at a time, also when the groups of sequences run at
 * the same time: a free port stays free only until a process listens on it, so
 * two starts at once could get the same port.
 */
let serverStarts = Promise.resolve();

/**
 * Starts `haxe --wait` in its own process group, for `purpose`, on a free
 * port, or on `port` when given (for compiler-server.test.mjs). The lix `haxe`
 * command is a Node shim that starts the compiler as its child, so stopping
 * the group stops both processes. The server gets a new random id in its
 * environment; see `withServer`.
 */
function startServer(cwd, purpose, options) {
  const started = serverStarts.then(() => launchServer(cwd, purpose, options));
  serverStarts = started.catch(() => {});
  return started;
}

async function launchServer(cwd, purpose, { port: chosen } = {}) {
  const port = chosen ?? (await freePort());
  const identity = newServerIdentity();
  const where = `haxe --wait ${port} (in ${path.relative(ROOT, cwd) || "."}) for ${purpose}`;
  // Printed before the wait, so that compiler-server.test.mjs knows every port, also of a server that a stop interrupts.
  console.log(`[compiler-server] ${where}: starting`);
  const child = spawn(HAXE, ["--wait", String(port)], {
    cwd,
    detached: true,
    env: { ...process.env, ...identity.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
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
  console.log(`[compiler-server] ${where}: ready in ${Date.now() - started} ms`);
  return { port, id: identity.id, cwd, purpose, stop };
}

/** Fails unless the program that answers on the port of `server` is that server (scripts/testing/haxe-server-identity.mjs). */
async function checkIdentity(server, when) {
  const problem = await checkServerIdentity({
    port: server.port,
    id: server.id,
    run: (args) => timedHaxe(server.cwd, args, `The identity check of haxe --wait ${server.port} ${when}`),
  });
  if (problem !== null) throw new CompilerServerFailure(`The server for ${server.purpose}: ${problem}`);
}

/**
 * Starts a server for `purpose` and runs `body(server)`, which sends the
 * requests of one sequence, then stops the server, also after a failure.
 * Another program can listen on the free port before the server does, and
 * then it answers every request, so a build that it answers can look like a
 * build that passed. So the server must answer its identity check before the
 * first request and again after the last one; the program on the port between
 * the two checks is that server. `options.port` as in `startServer`.
 */
export async function withServer(cwd, purpose, body, options = {}) {
  const server = await startServer(cwd, purpose, options);
  try {
    await checkIdentity(server, "before the first request");
    await body(server);
    await checkIdentity(server, "after the last request");
  } finally {
    await server.stop();
  }
}

/**
 * Runs one Haxe step in its own process group and returns its exit status and
 * output. A step that takes longer than STEP_TIMEOUT_MS fails with its label,
 * and the whole group is stopped: a signal to the lix shim alone would not stop
 * the compiler that the shim started.
 */
function runHaxe(cwd, args, label) {
  return new Promise((resolve, reject) => {
    const child = spawn(HAXE, args, { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    if (child.pid !== undefined) runningGroups.add(child.pid);
    const streams = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"]) child[name].setEncoding("utf8").on("data", (chunk) => (streams[name] += chunk));
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid, "SIGKILL");
    }, STEP_TIMEOUT_MS);
    const finish = (settle) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.pid !== undefined) {
        // No process of the step may outlive it.
        killGroup(child.pid, "SIGKILL", true);
        runningGroups.delete(child.pid);
      }
      settle();
    };
    child.once("error", (error) => finish(() => reject(error)));
    child.once("close", (status) =>
      finish(() => {
        if (timedOut) {
          reject(new CompilerServerFailure(`${label} took longer than ${STEP_TIMEOUT_MS / 1000} s, so the test stopped it`));
        } else {
          resolve({ status, output: `${streams.stdout}${streams.stderr}` });
        }
      }),
    );
  });
}

/** Runs one Haxe step with `runHaxe` and prints its exit status and time. */
async function timedHaxe(cwd, args, label) {
  const started = Date.now();
  const result = await runHaxe(cwd, args, label);
  console.log(`[compiler-server] ${label}: exit ${result.status} in ${Date.now() - started} ms`);
  return result;
}

/** Sends one request (a build or a `--display` request) to the server. */
function compile(server, cwd, args, label) {
  return timedHaxe(cwd, ["--connect", String(server.port), ...args], label);
}

/** Builds with a new compiler process, without a server: the oracle of a server build. */
function freshBuild(cwd, args, label) {
  return timedHaxe(cwd, args, label);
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

/** The first output line with the diagnostic code, or `null`. */
function codeLine(output, code) {
  return output.split("\n").find((line) => line.includes(code)) ?? null;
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

function removePlans() {
  for (const plan of PLANS) fs.rmSync(path.join(EXAMPLE, plan.file), { force: true });
}

/** Reads the plans that the last build wrote; each one must exist and hold its list. */
function readPlans(label) {
  return PLANS.map((plan) => {
    const file = path.join(EXAMPLE, plan.file);
    if (!fs.existsSync(file)) throw new CompilerServerFailure(`${label} wrote no ${plan.name} (${plan.file})`);
    const text = fs.readFileSync(file, "utf8");
    const entries = JSON.parse(text)[plan.list];
    assert(Array.isArray(entries), `${plan.file} has no ${plan.list} list`);
    return { plan, text, entries: entries.length };
  });
}

function assertPlansMatch(label, fresh) {
  readPlans(label).forEach((written, index) => {
    const expected = fresh[index];
    if (written.text !== expected.text) {
      const { name, list } = written.plan;
      throw new CompilerServerFailure(
        `${label} must write the ${name} of a fresh build; it has ${written.entries} ${list}, a fresh build ${expected.entries}`,
      );
    }
  });
}

async function fieldLedger() {
  // The compiler-owned session that `nextjshx` commands and editors share.
  const { discoverNextProject, ensureCompilerToolchain } = await import(pathToFileURL(CLI_INDEX).href);
  ensureCompilerToolchain(discoverNextProject(EXAMPLE));
  const build = [TOOLCHAIN_HXML, ...PLAN_DEFINES, "--no-output"];
  const query = QUERIES.find((entry) => entry.id === COMPLETION);
  assert(query !== undefined, `scripts/benchmarks/d7-editor.mjs lost the question ${COMPLETION}`);
  assert.equal(query.file, DETAIL, `${COMPLETION} must ask inside the render function of ${DETAIL}`);
  const readFile = (file) => fs.readFileSync(path.resolve(EXAMPLE, file), "utf8");
  const { request } = prepareQuery(query, readFile);
  const invalidate = { jsonrpc: "2.0", id: 2, method: "server/invalidate", params: { file: DETAIL } };
  // The oracle: a fresh build without a server writes the plans of the whole program.
  removePlans();
  assertBuildPasses(await freshBuild(EXAMPLE, build, "A fresh Field Ledger build"), "A fresh Field Ledger build");
  const freshPlans = readPlans("A fresh Field Ledger build");
  for (const { plan, entries } of freshPlans) {
    assert(entries > 0, `The ${plan.name} of a fresh Field Ledger build must not be empty`);
  }
  try {
    await withServer(EXAMPLE, "Field Ledger", async (server) => {
      const serverBuild = async (label) => {
        removePlans();
        assertBuildPasses(await compile(server, EXAMPLE, build, label), label);
        assertPlansMatch(label, freshPlans);
      };
      const ask = (question, label) =>
        compile(server, EXAMPLE, [TOOLCHAIN_HXML, ...PLAN_DEFINES, "--display", JSON.stringify(question)], label);
      const display = async (question, label) => assertAnswered(await ask(question, label), label);
      await serverBuild("The first Field Ledger build");
      await display(request, `The completion request ${COMPLETION}`);
      await serverBuild("The Field Ledger build after the completion request");
      await display(invalidate, `The server/invalidate notice for ${DETAIL}`);
      await serverBuild(`The Field Ledger build after ${DETAIL} changed`);
      await serverBuild("The Field Ledger build of the unchanged source");
      // After the sequences above, so that these questions change none of them. Each one is the first request
      // after a build: an answer can depend on the questions before it (see scripts/benchmarks/d7-editor.mjs).
      const [hover, completion] = MARKUP_QUESTIONS;
      await markupQuestion(ask, hover, readFile);
      await serverBuild(`The Field Ledger build after ${hover}`);
      await markupQuestion(ask, completion, readFile);
      // The special-file function in LOADING: first on the module that the server kept, then after an edit.
      const markup = resolveSpan({ file: LOADING, at: LOADING_MARKUP }, readFile, `${LOADING} markup`).start;
      const reload = { jsonrpc: "2.0", id: 2, method: "server/invalidate", params: { file: LOADING } };
      for (const question of LOADING_QUESTIONS.filter((entry) => entry.warm)) {
        await loadingQuestion(ask, question, "warm", markup, readFile);
      }
      for (const question of LOADING_QUESTIONS) {
        await display(reload, `The server/invalidate notice for ${LOADING}`);
        await loadingQuestion(ask, question, "cold", markup, readFile);
      }
    });
  } finally {
    removePlans();
  }
}

/**
 * Describes an answer that metadata gives, or returns `null` for another
 * answer. `markup`, when given, is the line and character where the markup at
 * the cursor starts. The range of a list of metadata names starts where the
 * metadata entry that answers starts. genes-ts gives each element of the
 * markup a `@:privateAccess` entry with the position of the element (cause 2
 * in docs/dx-benchmark.md), so a list from an entry that starts in the markup
 * is that defect of genes-ts, which D7 judges. An entry that starts before
 * the markup belongs to the function or its declaration.
 */
function metadataAnswer(result, markup = null) {
  if (Array.isArray(result?.items) && result.mode?.kind === METADATA_COMPLETION) {
    const start = result.replaceRange?.start;
    const inMarkup = (point) => point.line > markup.line || (point.line === markup.line && point.character >= markup.character);
    if (markup !== null && start !== undefined && inMarkup(start)) return null;
    const entry = start === undefined ? "" : `, from an entry that starts at line ${start.line + 1}, column ${start.character + 1}`;
    return `a list of ${result.items.length} metadata names${entry}`;
  }
  const item = result?.item;
  if (item?.kind === "Metadata" || item?.kind === "Literal") {
    const range = result.range === undefined ? "" : `, for lines ${result.range.start.line + 1}-${result.range.end.line + 1}`;
    return `the hover ${item.kind} \`${item.args?.name ?? "?"}\`${range}`;
  }
  return null;
}

/**
 * Asks one D7 question inside the markup of DETAIL with `ask`, and fails when
 * metadata answers it. Other answers, such as the genes-ts error for a markup
 * literal that no macro processed, are D7's to judge.
 */
async function markupQuestion(ask, id, readFile) {
  const query = QUERIES.find((entry) => entry.id === id);
  assert(query !== undefined, `scripts/benchmarks/d7-editor.mjs lost the question ${id}`);
  assert.equal(query.file, DETAIL, `${id} must ask in ${DETAIL}`);
  const { request, location } = prepareQuery(query, readFile);
  const label = `The question ${id} at ${location}`;
  const answer = parseAnswer((await ask(request, label)).output);
  const from = answer.error === undefined ? metadataAnswer(answer.result) : null;
  if (from !== null) {
    throw new CompilerServerFailure(
      `${label} got ${from}. The cursor is on the tag name, so this answer comes from metadata that a NextJsHx macro wrote on the page class. Give each such mark the empty position of src/nextjshx/compiler/MarkPosition.hx.`,
    );
  }
}

/**
 * Asks one of LOADING_QUESTIONS with `ask`, and fails when metadata answers
 * it. In `mode` "cold", a `server/invalidate` notice for LOADING came just
 * before, so the server types the file again with every build macro, as a new
 * server or an edit does; in "warm", the server answers from the module that
 * the last build typed. NextJsHx gives the function a genes-ts request
 * (`@:genes.moduleFunction`) and `:keep`. Once, the request had the position
 * of the whole function, so a hover in the markup got `Literal "render"` and
 * a warm completion got the list of compiler metadata names, and `:keep` had
 * the position of the annotation, so a hover on it got `Metadata @:keep`.
 * Other answers, such as a genes-ts error for the markup, are D7's to judge.
 */
async function loadingQuestion(ask, { name, method, at, delta }, mode, markup, readFile) {
  const text = readFile(LOADING);
  const cursor = uniqueIndex(text, at, `${LOADING} question`) + delta;
  const before = text.slice(0, cursor).split("\n");
  const request = { jsonrpc: "2.0", id: 1, method, params: { file: LOADING, offset: codePointOffset(text, cursor), wasAutoTriggered: false } };
  const label = `The ${mode} question ${name} at ${LOADING}:${before.length}:${[...before[before.length - 1]].length + 1}`;
  const answer = parseAnswer((await ask(request, label)).output);
  const from = answer.error === undefined ? metadataAnswer(answer.result, markup) : null;
  if (from !== null) {
    throw new CompilerServerFailure(
      `${label} got ${from}. This answer comes from metadata that a NextJsHx macro wrote on the function. Give that metadata the empty position of src/nextjshx/compiler/MarkPosition.hx.`,
    );
  }
}

/** Builds one fixture, fresh when `server` is null, and returns the adapter plan that it wrote. */
async function buildFixturePlan(server, { build, plan }, label) {
  const file = path.join(ROOT, plan);
  fs.rmSync(file, { force: true });
  assertBuildPasses(server === null ? await freshBuild(ROOT, [build], label) : await compile(server, ROOT, [build], label), label);
  if (!fs.existsSync(file)) throw new CompilerServerFailure(`${label} wrote no adapter plan (${plan})`);
  return fs.readFileSync(file, "utf8");
}

async function fixturePlans() {
  // The oracle: a fresh build of each fixture without a server.
  const fresh = [];
  for (const fixture of FIXTURE_PLANS) fresh.push(await buildFixturePlan(null, fixture, `A fresh build of ${fixture.build}`));
  await withServer(ROOT, "the fixture plans", async (server) => {
    for (const round of ["first", "unchanged"]) {
      for (const [index, fixture] of FIXTURE_PLANS.entries()) {
        const label = `The ${round} build of ${fixture.build}`;
        if ((await buildFixturePlan(server, fixture, label)) !== fresh[index]) {
          throw new CompilerServerFailure(`${label} must write the adapter plan of a fresh build (${fixture.plan})`);
        }
      }
    }
  });
}

/** Writes a fixture file that the test owns, with its folders; `cleanUp` removes it if the test stops early. */
function writeFixtureFile(root, file, content) {
  ownedFiles.set(file, root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
}

/** Removes a fixture file that the test owns, and the folders below `root` that held only it. */
function removeFixtureFile(root, file) {
  fs.rmSync(file, { force: true });
  let directory = path.dirname(file);
  while (directory !== root && fs.existsSync(directory) && fs.readdirSync(directory).length === 0) {
    fs.rmdirSync(directory);
    directory = path.dirname(directory);
  }
  ownedFiles.delete(file);
}

/**
 * Removes what an earlier run left when it got SIGKILL, which no handler can
 * catch. A control file with the content that this test writes is such a
 * leftover. A control file with other content was not written by this test,
 * so the test stops and names it rather than delete it.
 */
function removeLeftovers() {
  for (const { root, file, content } of FILE_CONTROLS) {
    if (!fs.existsSync(file)) continue;
    const relative = path.relative(ROOT, file);
    if (!fs.statSync(file).isFile() || fs.readFileSync(file, "utf8") !== content) {
      throw new CompilerServerFailure(`${relative} must not exist: this test writes and removes it. Remove it, then run the test again.`);
    }
    removeFixtureFile(root, file);
    console.log(`[compiler-server] removed ${relative}, which an earlier run that was stopped left behind`);
  }
  fs.rmSync(path.join(ROOT, KEPT_FOLDER), { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, LITERAL_FOLDER), { recursive: true, force: true });
}

/**
 * A control that one file decides. With the file, a build passes. Without it,
 * the next build must report the exact line of a fresh build without a server
 * and without the file, although the server kept the typed modules of the
 * first build. With the file again, a build passes.
 */
async function fileControl({ name, build, root, file, content, code, names }) {
  const relative = path.relative(ROOT, file);
  assert.equal(fs.existsSync(file), false, `${relative} must not exist before the test`);
  // The oracle: a fresh build without a server and without the file.
  const fresh = await freshBuild(ROOT, build, `A fresh ${name} build without ${relative}`);
  const expected = codeLine(fresh.output, code);
  assert.equal(fresh.status, 1, `A fresh ${name} build without ${relative} must fail`);
  assert(expected?.includes(names), `unexpected fresh failure:\n${shown(fresh.output)}`);
  try {
    await withServer(ROOT, `the ${name} control`, async (server) => {
      writeFixtureFile(root, file, content);
      assertBuildPasses(await compile(server, ROOT, build, `${name} build with the file`), `The ${name} build with ${relative}`);
      removeFixtureFile(root, file);
      const missing = await compile(server, ROOT, build, `${name} build without the file`);
      if (missing.status !== 1 || codeLine(missing.output, code) !== expected) {
        throw new CompilerServerFailure(
          `The ${name} build without ${relative} must fail as a fresh build does:\n${shown(expected)}\nIt exited ${missing.status}:\n${shown(missing.output)}`,
        );
      }
      writeFixtureFile(root, file, content);
      assertBuildPasses(await compile(server, ROOT, build, `${name} build with the file again`), `The ${name} build with ${relative} again`);
    });
  } finally {
    removeFixtureFile(root, file);
  }
}

/** A page that a fresh build accepts must also pass in a first and an unchanged build through a server. */
async function closureCall() {
  assertBuildPasses(await freshBuild(ROOT, CLOSURE_CALL_BUILD, "A fresh ClosureCallPage build"), "A fresh ClosureCallPage build");
  await withServer(ROOT, "ClosureCallPage", async (server) => {
    for (const round of ["first", "unchanged"]) {
      const label = `The ${round} ClosureCallPage build`;
      assertBuildPasses(await compile(server, ROOT, CLOSURE_CALL_BUILD, label), label);
    }
  });
}

/** Two modules share one route query marker type; the server types either one again alone. */
async function routeQuery(server) {
  assertBuildPasses(await freshBuild(ROOT, ROUTE_QUERY_BUILD, "A fresh route-hrefs build"), "A fresh route-hrefs build");
  assertBuildPasses(await compile(server, ROOT, ROUTE_QUERY_BUILD, "The first route-hrefs build"), "The first route-hrefs build");
  for (const [index, file] of ROUTE_QUERY_FILES.entries()) {
    const invalidate = { jsonrpc: "2.0", id: index + 1, method: "server/invalidate", params: { file } };
    const notice = `The server/invalidate notice for ${file}`;
    assertAnswered(await compile(server, ROOT, [...ROUTE_QUERY_BUILD, "--display", JSON.stringify(invalidate)], notice), notice);
    const label = `The route-hrefs build after ${path.basename(file)} changed`;
    assertBuildPasses(await compile(server, ROOT, ROUTE_QUERY_BUILD, label), label);
  }
  const label = "The route-hrefs build of the unchanged source";
  assertBuildPasses(await compile(server, ROOT, ROUTE_QUERY_BUILD, label), label);
}

/**
 * A literal that RouteHrefLiteralCheck rejects must fail each build through
 * the server until the literal changes, as in a fresh build, although the
 * check skips a class that it read in an earlier request. Only the module that
 * holds the literal changes; the caller stays the same.
 */
async function literalControl(server) {
  const folder = path.join(ROOT, LITERAL_FOLDER);
  ownedFolders.add(folder);
  try {
    writeTestModule(LITERAL_CALLER_FILE, LITERAL_CALLER);
    // The oracle: a fresh build without a server, with the bad literal.
    writeTestModule(LITERAL_VALUE_FILE, literalValue(".."));
    const fresh = await freshBuild(ROOT, LITERAL_BUILD, 'A fresh literal-check build with ID = ".."');
    const expected = codeLine(fresh.output, LITERAL_CODE);
    assert.equal(fresh.status, 1, 'A fresh literal-check build with ID = ".." must fail');
    assert(expected?.includes("route_href_literal/LiteralCaller.hx"), `unexpected fresh failure:\n${shown(fresh.output)}`);
    writeTestModule(LITERAL_VALUE_FILE, literalValue("item"));
    const first = 'The first literal-check build, with ID = "item"';
    assertBuildPasses(await compile(server, ROOT, LITERAL_BUILD, first), first);
    writeTestModule(LITERAL_VALUE_FILE, literalValue(".."));
    for (const round of ['with ID = ".."', "of the unchanged source", "of the unchanged source again"]) {
      const label = `The literal-check build ${round}`;
      const result = await compile(server, ROOT, LITERAL_BUILD, label);
      if (result.status !== 1 || codeLine(result.output, LITERAL_CODE) !== expected) {
        throw new CompilerServerFailure(
          `${label} must fail as a fresh build does, at the unchanged call:\n${shown(expected)}\nIt exited ${result.status}:\n${shown(result.output)}`,
        );
      }
    }
    writeTestModule(LITERAL_VALUE_FILE, literalValue("item"));
    const fixed = 'The literal-check build with ID = "item" again';
    assertBuildPasses(await compile(server, ROOT, LITERAL_BUILD, fixed), fixed);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
    ownedFolders.delete(folder);
  }
}

/** The route-hrefs sequences share one server, so the literal control reuses the fixture modules that it keeps. */
async function routeHrefs() {
  await withServer(ROOT, "route-hrefs", async (server) => {
    await routeQuery(server);
    await literalControl(server);
  });
}

async function boundaryControl() {
  // The oracle: a fresh build of the negative case without a server.
  const fresh = await freshBuild(ROOT, BOUNDARY_NEGATIVE, "A fresh build of the client-server-only boundary case");
  const expected = codeLine(fresh.output, BOUNDARY_CODE);
  assert.equal(fresh.status, 1, "A fresh build of the client-server-only boundary case must fail");
  assert(expected?.includes("environment_boundaries.positive.ServerSecrets"), `unexpected fresh failure:\n${shown(fresh.output)}`);
  await withServer(ROOT, "the boundary control", async (server) => {
    assertBuildPasses(await compile(server, ROOT, BOUNDARY_POSITIVE, "boundary build"), "The boundary build of the positive modules");
    const negative = await compile(server, ROOT, BOUNDARY_NEGATIVE, "boundary build with ClientServerOnly");
    if (negative.status !== 1 || codeLine(negative.output, BOUNDARY_CODE) !== expected) {
      throw new CompilerServerFailure(
        `The boundary build with ClientServerOnly must fail as a fresh build does:\n${expected}\nIt exited ${negative.status}:\n${shown(negative.output)}`,
      );
    }
    assertBuildPasses(
      await compile(server, ROOT, BOUNDARY_POSITIVE, "boundary build again"),
      "The boundary build of the positive modules again",
    );
  });
}

/**
 * Writes a module that the test owns in an ignored folder, for the kept-source
 * or the literal control. Haxe compares file times in whole seconds, so each
 * write gets a later time than the one before.
 */
let moduleTime = Math.floor(Date.now() / 1000);
function writeTestModule(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
  moduleTime += 2;
  fs.utimesSync(file, moduleTime, moduleTime);
}

/** Builds the kept-source control, fresh when `server` is null, and returns the result with the report that it wrote. */
async function keptBuild(server, label) {
  fs.rmSync(KEPT_REPORT, { force: true });
  const result = server === null ? await freshBuild(ROOT, KEPT_BUILD, label) : await compile(server, ROOT, KEPT_BUILD, label);
  return { ...result, report: fs.existsSync(KEPT_REPORT) ? fs.readFileSync(KEPT_REPORT, "utf8") : null };
}

async function keptSourceControl() {
  const shared = keptTarget("@:next.shared");
  const serverOnly = keptTarget("@:next.serverOnly");
  const folder = path.join(ROOT, KEPT_FOLDER);
  ownedFolders.add(folder);
  try {
    writeTestModule(KEPT_SOURCE_FILE, KEPT_SOURCE);
    // The oracles: fresh builds without a server, with each version of KeptTarget.
    writeTestModule(KEPT_TARGET_FILE, serverOnly);
    const freshNegative = await keptBuild(null, "A fresh kept-source build with a server-only KeptTarget");
    const expected = codeLine(freshNegative.output, BOUNDARY_CODE);
    assert.equal(freshNegative.status, 1, "A fresh kept-source build with a server-only KeptTarget must fail");
    assert(expected?.includes("environment_boundaries_kept.KeptSource"), `unexpected fresh failure:\n${shown(freshNegative.output)}`);
    writeTestModule(KEPT_TARGET_FILE, shared);
    const freshPositive = await keptBuild(null, "A fresh kept-source build with a shared KeptTarget");
    assertBuildPasses(freshPositive, "A fresh kept-source build with a shared KeptTarget");
    assert(freshPositive.report !== null, `A fresh kept-source build wrote no boundary report (${KEPT_FOLDER}/boundary-plan.json)`);
    await withServer(ROOT, "the kept-source control", async (server) => {
      const passes = async (label) => {
        const result = await keptBuild(server, label);
        assertBuildPasses(result, label);
        if (result.report !== freshPositive.report) {
          throw new CompilerServerFailure(`${label} must write the boundary report of a fresh build (${KEPT_FOLDER}/boundary-plan.json)`);
        }
      };
      await passes("The first kept-source build");
      await passes("The kept-source build of the unchanged source");
      writeTestModule(KEPT_TARGET_FILE, serverOnly);
      const negative = await keptBuild(server, "The kept-source build with a server-only KeptTarget");
      if (negative.status !== 1 || codeLine(negative.output, BOUNDARY_CODE) !== expected) {
        throw new CompilerServerFailure(
          `The kept-source build with a server-only KeptTarget must fail as a fresh build does, at the unchanged call:\n${shown(expected)}\nIt exited ${negative.status}:\n${shown(negative.output)}`,
        );
      }
      writeTestModule(KEPT_TARGET_FILE, shared);
      await passes("The kept-source build with a shared KeptTarget again");
    });
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
    ownedFolders.delete(folder);
  }
}

const [NATIVE_LOADING_CONTROL, DEAD_BRANCH_CONTROL, MISSING_CSS_CONTROL] = FILE_CONTROLS;

/**
 * The sequences, in groups that share no fixture folder, output file, or
 * server. The groups run at the same time; the sequences of a group run one
 * after another, because they use the same fixture folders and write the same
 * plan files. A failure stops only its group, and the script reports the
 * failures of every group at the end. The MissingCss control comes first in
 * its group, so compiler-server.test.mjs, which stops the script once
 * missing.css exists, does not wait for the other sequences first.
 */
const SEQUENCE_GROUPS = Object.freeze([
  { name: "Field Ledger", sequences: [fieldLedger] },
  {
    name: "cache-boundaries",
    sequences: [() => fileControl(NATIVE_LOADING_CONTROL), () => fileControl(DEAD_BRANCH_CONTROL), closureCall],
  },
  { name: "page-layouts and metadata-segment", sequences: [() => fileControl(MISSING_CSS_CONTROL), fixturePlans] },
  { name: "environment-boundaries", sequences: [boundaryControl, keptSourceControl] },
  { name: "route-hrefs", sequences: [routeHrefs] },
]);

const SEQUENCE_COUNT = SEQUENCE_GROUPS.reduce((count, group) => count + group.sequences.length, 0);
let passedSequences = 0;

const elapsed = (started) => `${((Date.now() - started) / 1000).toFixed(1)} s`;

async function runGroup({ name, sequences }) {
  const started = Date.now();
  try {
    for (const sequence of sequences) {
      await sequence();
      passedSequences += 1;
    }
  } catch (error) {
    console.error(`[compiler-server] ${name}: failed after ${elapsed(started)}`);
    throw error;
  }
  console.log(`[compiler-server] ${name}: passed in ${elapsed(started)}`);
}

const isFailure = (error) => error instanceof CompilerServerFailure || error instanceof assert.AssertionError;

async function main() {
  const started = Date.now();
  removeLeftovers();
  prepareToolchain();
  const results = await Promise.allSettled(SEQUENCE_GROUPS.map(runGroup));
  const errors = results.filter((result) => result.status === "rejected").map((result) => result.reason);
  const unexpected = errors.find((error) => !isFailure(error));
  if (unexpected !== undefined) throw unexpected;
  for (const error of errors) console.error(`[compiler-server] ERROR: ${error.message}`);
  if (errors.length > 0) {
    process.exitCode = 1;
    return;
  }
  console.log(
    `[compiler-server] every build through a shared server gave the verdict and the plans of a fresh build ` +
      `(${passedSequences} of ${SEQUENCE_COUNT} sequences, ${elapsed(started)})`,
  );
}

/**
 * The npm script of the lane passes this flag. With it, the run fails unless every sequence passed
 * (nxhx-s8y.1.140). The direct-run guard below can be false, for example after a change of the entry path, under
 * a wrapper, or through a symlink. Then no sequence runs, and without this check the script exits 0, so the lane
 * passes with no build. The check is outside the guard, so a false guard cannot skip it.
 * compiler-server.test.mjs runs the lane's command with the guard false and requires this failure.
 */
const LANE_FLAG = "--lane";
if (process.argv.slice(2).includes(LANE_FLAG)) {
  process.on("exit", (code) => {
    if (code !== 0 || passedSequences === SEQUENCE_COUNT) return;
    console.error(
      `[compiler-server] ERROR: ${passedSequences} of ${SEQUENCE_COUNT} sequences passed, and no failure was reported. ` +
        `With ${LANE_FLAG}, every sequence must pass. When none ran, the direct-run guard at the end of the script ` +
        `was false: process.argv[1] is ${shown(process.argv[1] ?? "(none)")}.`,
    );
    process.exitCode = 1;
  });
}

// compiler-server.test.mjs imports `withServer`, so the lane runs only when this file is the script.
if (process.argv[1] !== undefined && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    if (!isFailure(error)) throw error;
    console.error(`[compiler-server] ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
