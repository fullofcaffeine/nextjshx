#!/usr/bin/env node

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { chromium } from "playwright-core";

import { launchBoundedBrowser, parseProcessTable } from "./bounded-browser.mjs";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const FIXTURE = path.join(ROOT, "tests/fixtures/next-stable");
const SOURCE = path.join(FIXTURE, "haxe/app/HaxePage.hx");
const GLOBAL_CSS = path.join(FIXTURE, "app/globals.css");
const CONFIG = path.join(FIXTURE, "nextjshx.config.json");
const GENERATED_SOURCE = path.join(FIXTURE, "src-gen/app/HaxePage.tsx");
const CLI = path.join(ROOT, "tools/cli/.tmp/src/cli.js");
const DEV_SESSION_LEASE = path.join(FIXTURE, ".nextjshx/dev-session.json");
const LINKED_PACKAGES = ["next", "react", "react-dom", "typescript"];
const ORIGINAL_MARKER = "This page implementation originated in typed Haxe.";
const SECOND_MARKER = "DEV-LOOP-TWO";
const THIRD_MARKER = "DEV-LOOP-THREE";
const WEBPACK_MARKER = "DEV-LOOP-WEBPACK";
const ORIGINAL_CSS_COLOR = "rgb(12, 34, 56)";
const EDITED_CSS_COLOR = "rgb(67, 89, 101)";
const DEVELOPMENT_CONFIG = `${JSON.stringify(
  {
    $schema: "https://nextjshx.dev/schemas/config-v2.json",
    schemaVersion: 2,
    appRoot: "app",
    haxe: { sourceRoots: ["haxe"], generatedRoot: "src-gen" },
    next: { package: "next", typedRoutes: true },
    output: {
      manifest: ".nextjshx/manifest.json",
      format: "project",
      language: "typescript",
      intent: "reviewable",
      profileVersion: 1,
      sourceMaps: "external",
      sourcesContent: true,
      declarations: "public",
      jsxRuntime: "automatic",
    },
  },
  null,
  2,
)}\n`;
const GENERATED_ADAPTERS = [
  "app/@modal/(.)photo/[id]/page.tsx",
  "app/@modal/default.tsx",
  "app/api/echo/[id]/route.ts",
  "app/feed/page.tsx",
  "app/haxe/page.tsx",
  "app/layout.tsx",
  "app/photo/[id]/page.tsx",
  "app/products/[slug]/page.tsx",
  "app/special/error/error.tsx",
  "app/special/loading/loading.tsx",
  "app/special/not-found/not-found.tsx",
  "proxy.ts",
];
const COMMAND_ENV = {
  ...process.env,
  CI: "1",
  NEXT_TELEMETRY_DISABLED: "1",
  NO_COLOR: "1",
};

async function run(command, args, cwd = ROOT) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: COMMAND_ENV,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${path.basename(command)} exited ${code ?? signal}`));
      }
    });
  });
}

async function runCaptured(command, args, cwd) {
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: COMMAND_ENV,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("exit", (code, signal) =>
      resolve({ code: code ?? signal, stdout, stderr }),
    );
  });
}

async function devSessionLeaseExists() {
  try {
    await fs.lstat(DEV_SESSION_LEASE);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

function acceptedGeneration(value) {
  return /\[nextjshx\] generation \d+ ready \(\d+ changed files?\)/.test(value);
}

async function reservePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(
    address !== null && typeof address !== "string",
    "could not reserve a loopback port",
  );
  await new Promise((resolve, reject) =>
    server.close((error) => (error === undefined ? resolve() : reject(error))),
  );
  return address.port;
}

async function browserExecutable() {
  const configured = process.env.NEXTJSHX_CHROME;
  if (configured !== undefined && !path.isAbsolute(configured)) {
    throw new Error(
      "NEXTJSHX_CHROME must be an absolute browser executable path",
    );
  }
  const candidates = [
    configured,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter((candidate) => candidate !== undefined);
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "EACCES") {
        throw error;
      }
    }
  }
  throw new Error(
    "no system Chrome/Chromium found; set NEXTJSHX_CHROME to its absolute path",
  );
}

async function removeGeneratedState() {
  await Promise.all([
    fs.rm(path.join(FIXTURE, "src-gen"), { recursive: true, force: true }),
    fs.rm(path.join(FIXTURE, ".genes"), { recursive: true, force: true }),
    fs.rm(path.join(FIXTURE, ".next"), { recursive: true, force: true }),
    fs.rm(path.join(FIXTURE, ".nextjshx"), { recursive: true, force: true }),
    fs.rm(path.join(FIXTURE, "next-env.d.ts"), { force: true }),
    fs.rm(path.join(FIXTURE, "tsconfig.tsbuildinfo"), { force: true }),
    ...GENERATED_ADAPTERS.map((relative) =>
      fs.rm(path.join(FIXTURE, relative), { force: true }),
    ),
  ]);
  for (const relative of [
    "app/api/echo/[id]",
    "app/api/echo",
    "app/api",
    "app/haxe",
    "app/products/[slug]",
    "app/products",
  ]) {
    await fs.rmdir(path.join(FIXTURE, relative)).catch((error) => {
      if (error.code !== "ENOENT" && error.code !== "ENOTEMPTY") {
        throw error;
      }
    });
  }
}

async function linkDependencies() {
  const created = [];
  for (const name of LINKED_PACKAGES) {
    const source = path.join(ROOT, "node_modules", name);
    const destination = path.join(FIXTURE, "node_modules", name);
    await fs.access(path.join(source, "package.json"));
    try {
      await fs.lstat(destination);
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.symlink(source, destination, "dir");
      created.push(destination);
    }
  }
  return created;
}

async function removeCreatedLinks(created) {
  for (const link of created.reverse()) {
    await fs.rm(link, { force: true });
  }
  await fs.rmdir(path.join(FIXTURE, "node_modules")).catch((error) => {
    if (error.code !== "ENOENT" && error.code !== "ENOTEMPTY") {
      throw error;
    }
  });
}

async function filesUnder(candidate) {
  let stats;
  try {
    stats = await fs.lstat(candidate);
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
  if (stats.isSymbolicLink()) {
    throw new Error(
      `generated-state digest encountered a symlink: ${candidate}`,
    );
  }
  if (stats.isFile()) {
    return [candidate];
  }
  if (!stats.isDirectory()) {
    throw new Error(
      `generated-state digest encountered a special file: ${candidate}`,
    );
  }
  const result = [];
  for (const entry of await fs.readdir(candidate, { withFileTypes: true })) {
    result.push(...(await filesUnder(path.join(candidate, entry.name))));
  }
  return result;
}

async function lastGoodDigest() {
  const roots = [
    path.join(FIXTURE, "src-gen"),
    path.join(FIXTURE, ".nextjshx/manifest.json"),
    ...GENERATED_ADAPTERS.map((relative) => path.join(FIXTURE, relative)),
  ];
  const files = (await Promise.all(roots.map(filesUnder)))
    .flat()
    .sort((left, right) => Buffer.from(left).compare(Buffer.from(right)));
  const hash = crypto.createHash("sha256");
  for (const file of files) {
    hash.update(path.relative(FIXTURE, file).replaceAll("\\", "/"));
    hash.update("\0");
    hash.update(await fs.readFile(file));
    hash.update("\n");
  }
  return hash.digest("hex");
}

async function adapterDigests() {
  return new Map(
    await Promise.all(
      GENERATED_ADAPTERS.map(async (relative) => [
        relative,
        crypto
          .createHash("sha256")
          .update(await fs.readFile(path.join(FIXTURE, relative)))
          .digest("hex"),
      ]),
    ),
  );
}

function changedAdapters(before, after) {
  return GENERATED_ADAPTERS.filter(
    (relative) => before.get(relative) !== after.get(relative),
  );
}

async function eventually(label, condition, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      if (await condition()) {
        return;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `${label} did not complete within ${timeoutMs}ms${lastError === null ? "" : `: ${lastError.message}`}`,
  );
}

// The process table, with the columns that bounded-browser.mjs reads:
// pid, ppid, pgid, and the full command line.
function processTable() {
  const result = spawnSync(
    "ps",
    ["-ww", "-A", "-o", "pid=,ppid=,pgid=,args="],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.status !== 0) {
    throw new Error(`ps could not list processes: ${result.stderr}`);
  }
  return parseProcessTable(result.stdout);
}

// A process and all its descendants, from the process table.
function processTree(root, table = processTable()) {
  const children = new Map();
  for (const { pid, ppid } of table) {
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }
  const tree = [root];
  for (let index = 0; index < tree.length; index += 1) {
    tree.push(...(children.get(tree[index]) ?? []));
  }
  return tree;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

async function portIsFree(port) {
  const server = net.createServer();
  return await new Promise((resolve) => {
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

// The processes of a running dev session: dev, Next dev and its server, the
// shared Haxe compiler, and anything else they started.
function devProcesses(child, devOutput) {
  const match = /\[nextjshx\] Next dev started with pid (\d+)/.exec(devOutput);
  assert(match !== null, "dev did not report the pid of Next dev");
  const tree = processTree(child.pid);
  const nextPid = Number(match[1]);
  assert(tree.includes(nextPid), "Next dev is not a child of dev");
  assert(
    processTree(nextPid).length > 1,
    "Next dev has no server process, so this check would prove less",
  );
  sessionProcesses = tree;
  return tree;
}

async function assertDevProcessesGone(label, tree, port) {
  await eventually(
    `${label}: every dev, Next, and Haxe process stopped`,
    async () => tree.every((pid) => !isAlive(pid)),
    8_000,
  );
  await eventually(
    `${label}: the Next dev port is free`,
    async () => await portIsFree(port),
    8_000,
  );
  sessionProcesses = [];
}

function startDev(port, { ownGroup = false, bundlerFlag = null } = {}) {
  output = "";
  // With ownGroup, dev leads its own process group, as a job in a terminal
  // or a command of the D8 runner does. Without bundlerFlag, dev gets no
  // bundler flag, so Next uses its default bundler.
  dev = spawn(
    process.execPath,
    [
      CLI,
      "dev",
      "--",
      ...(bundlerFlag === null ? [] : [bundlerFlag]),
      "-H",
      "127.0.0.1",
      "-p",
      String(port),
    ],
    {
      cwd: FIXTURE,
      detached: ownGroup,
      env: COMMAND_ENV,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  devGroup = ownGroup ? dev.pid : null;
  const child = dev;
  devExit = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  for (const stream of [dev.stdout, dev.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      output += chunk;
      process.stdout.write(chunk);
    });
  }
}

async function waitForDev(label, port, timeoutMs) {
  await eventually(
    label,
    async () => {
      if (dev.exitCode !== null || dev.signalCode !== null) {
        throw new Error(`dev exited before readiness:\n${output}`);
      }
      const response = await fetch(`http://127.0.0.1:${port}/haxe`, {
        signal: AbortSignal.timeout(1_500),
      });
      return response.ok;
    },
    timeoutMs,
  );
}

async function devSessionLease() {
  return JSON.parse(await fs.readFile(DEV_SESSION_LEASE, "utf8"));
}

// Start dev and wait until it starts Next, without waiting for Next to
// compile a page.
async function startDevUntilNext(label, port) {
  startDev(port);
  const deadline = Date.now() + 120_000;
  while (!/\[nextjshx\] Next dev started with pid \d+/.test(output)) {
    if (dev.exitCode !== null || dev.signalCode !== null) {
      throw new Error(
        `${label}: dev exited before it started Next:\n${output}`,
      );
    }
    if (Date.now() > deadline) {
      throw new Error(`${label}: dev did not start Next within 120000ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function stopStartedDev(label, port) {
  const tree = processTree(dev.pid);
  sessionProcesses = tree;
  const stopped = await stopDev(dev, devExit);
  assert.equal(
    stopped.code,
    143,
    `${label}: SIGTERM should produce exit 143, received ${stopped.code ?? stopped.signal}`,
  );
  assert.equal(
    await devSessionLeaseExists(),
    false,
    `${label}: dev left its project lease`,
  );
  await assertDevProcessesGone(label, tree, port);
  dev = null;
  devExit = null;
}

// A dev start that must stop with a diagnostic before it starts Next.
async function refusedDevStart(label) {
  startDev(await reservePort());
  let timer = null;
  const exited = await Promise.race([
    devExit,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label}: dev did not stop within 120000ms`)),
        120_000,
      );
    }),
  ]).finally(() => clearTimeout(timer));
  assert.equal(
    exited.code,
    1,
    `${label}: dev did not stop with a diagnostic:\n${output}`,
  );
  assert.doesNotMatch(output, /Next dev started/, `${label}: dev started Next`);
  assert.equal(
    await devSessionLeaseExists(),
    false,
    `${label}: a refused dev left its project lease`,
  );
  dev = null;
  devExit = null;
  return output;
}

async function runCli(label, args) {
  const result = await runCaptured(process.execPath, [CLI, ...args], FIXTURE);
  assert.equal(
    result.code,
    0,
    `${label} failed:\n${result.stdout}${result.stderr}`,
  );
  return result;
}

// True while the one-shot Haxe build of dev's first publication runs below
// root. Only that build passes the adapter-plan define; the Genes session
// starts its own Haxe compiler later and without it.
function firstPublicationHaxeRuns(root) {
  const table = processTable();
  const args = new Map(table.map((entry) => [entry.pid, entry.args]));
  return processTree(root, table)
    .slice(1)
    .some((pid) =>
      (args.get(pid) ?? "").includes("nextjshx.adapter-plan-output="),
    );
}

async function adaptersPresent() {
  const present = [];
  for (const relative of GENERATED_ADAPTERS) {
    try {
      await fs.lstat(path.join(FIXTURE, relative));
      present.push(relative);
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
    }
  }
  return present;
}

async function stopDev(child, exitPromise) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return await exitPromise;
  }
  child.kill("SIGTERM");
  let cleanupTimer = null;
  try {
    return await Promise.race([
      exitPromise,
      new Promise((_, reject) => {
        cleanupTimer = setTimeout(
          () => reject(new Error("dev cleanup exceeded 8 seconds")),
          8_000,
        );
      }),
    ]);
  } finally {
    if (cleanupTimer !== null) {
      clearTimeout(cleanupTimer);
    }
  }
}

let originalSource = null;
let originalCss = null;
let originalConfig = null;
let createdLinks = [];
let browser = null;
let dev = null;
let devExit = null;
let devGroup = null;
let output = "";
// The processes of the current dev session, so that a failed run still kills
// them. Empty once a check has seen them stop.
let sessionProcesses = [];

try {
  originalSource = await fs.readFile(SOURCE, "utf8");
  originalCss = await fs.readFile(GLOBAL_CSS, "utf8");
  originalConfig = await fs.readFile(CONFIG, "utf8");
  assert(
    originalSource.includes(ORIGINAL_MARKER),
    "dev fixture marker drifted",
  );
  assert(
    originalCss.includes(ORIGINAL_CSS_COLOR),
    "dev fixture CSS marker drifted",
  );
  // When `next dev` detects an AI agent (from variables such as CLAUDECODE or
  // AI_AGENT), it rewrites the agent rules block in AGENTS.md unless the block
  // is the one that this Next writes. Keep the fixture's block current, so an
  // agent's run of this test leaves the tree clean. CI sets no such variable,
  // so only this check sees a stale block after a Next.js bump.
  const { hasCurrentAgentRules } = createRequire(import.meta.url)(
    path.join(ROOT, "node_modules/next/dist/server/lib/generate-agent-files.js"),
  );
  assert(
    hasCurrentAgentRules(FIXTURE),
    "tests/fixtures/next-stable/AGENTS.md: the Next.js agent rules block is not the one that the installed next dev writes; copy it from node_modules/next/dist/server/lib/generate-agent-files.js",
  );
  await fs.writeFile(CONFIG, DEVELOPMENT_CONFIG, "utf8");
  await removeGeneratedState();
  createdLinks = await linkDependencies();
  // The test build also compiles the CLI test helpers, and this script
  // shares versionTwoManifest with the CLI tests.
  await run(process.execPath, ["tools/cli/scripts/ensure-build.mjs", "test"]);
  const { versionTwoManifest } = await import(
    pathToFileURL(
      path.join(ROOT, "tools/cli/.tmp/test/support/legacy-manifest.js"),
    ).href
  );
  const port = await reservePort();
  startDev(port);
  // This one bound includes both the initial Haxe generation and Next's lazy
  // cold route compilation. Browser/CSS observations remain at 30 s with no
  // retries, while Haxe generation admission and the accepted-generation
  // restart are bounded below.
  await waitForDev("Next dev readiness", port, 180_000);
  // startDev passes no bundler flag. Next names its bundler in the ready line,
  // so this proves that a bare `nextjshx dev` uses Next's default, Turbopack,
  // on every platform, and that every edit of this first session goes
  // through Turbopack. The webpack pass after it checks the other bundler.
  assert.match(
    output,
    /^\[next\] .*Next\.js \S+ \(Turbopack\)$/m,
    `a bare nextjshx dev did not start Next with Turbopack:\n${output}`,
  );

  const executablePath = await browserExecutable();
  // Every browser lifecycle step has a deadline, so a stuck Chrome fails with
  // a named step instead of hanging the dev loop (see bounded-browser.mjs).
  browser = await launchBoundedBrowser({
    label: "dev-loop",
    executablePath,
    launch: () =>
      chromium.launch({
        executablePath,
        headless: true,
        args: ["--disable-dev-shm-usage", "--no-sandbox"],
      }),
  });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/haxe`, {
    waitUntil: "networkidle",
    timeout: 20_000,
  });
  const copy = page.locator("#haxe-page p");
  const styledHeader = page.locator("#nextjshx-fixture");
  assert.equal(await copy.textContent(), ORIGINAL_MARKER);
  assert.equal(
    await styledHeader.evaluate((element) => getComputedStyle(element).color),
    ORIGINAL_CSS_COLOR,
    "the initial Haxe-requested stylesheet did not reach Next dev",
  );

  // Next—not the Haxe compiler—owns this stylesheet edit. Seeing the browser
  // update proves the annotation produced an ordinary Next CSS import rather
  // than a copied file or a second style watcher.
  await fs.writeFile(
    GLOBAL_CSS,
    originalCss.replace(ORIGINAL_CSS_COLOR, EDITED_CSS_COLOR),
    "utf8",
  );
  await eventually(
    "browser CSS update through Next dev",
    async () =>
      (await styledHeader.evaluate(
        (element) => getComputedStyle(element).color,
      )) === EDITED_CSS_COLOR,
  );
  await fs.writeFile(GLOBAL_CSS, originalCss, "utf8");
  await eventually(
    "browser CSS restoration through Next dev",
    async () =>
      (await styledHeader.evaluate(
        (element) => getComputedStyle(element).color,
      )) === ORIGINAL_CSS_COLOR,
  );

  const initialAdapters = await adapterDigests();
  const secondSource = originalSource.replace(ORIGINAL_MARKER, SECOND_MARKER);
  const beforeSecond = output.length;
  await fs.writeFile(SOURCE, secondSource, "utf8");
  await eventually(
    "valid Haxe generation",
    async () => acceptedGeneration(output.slice(beforeSecond)),
    90_000,
  );
  await eventually("valid generated Haxe bytes", async () =>
    (await fs.readFile(GENERATED_SOURCE, "utf8")).includes(SECOND_MARKER),
  );
  const secondAdapters = await adapterDigests();
  assert.deepEqual(
    changedAdapters(initialAdapters, secondAdapters),
    ["app/haxe/page.tsx"],
    "one Haxe page edit should invalidate only its reachable Next adapter",
  );
  await eventually(
    "browser Fast Refresh after a valid Haxe edit",
    async () => (await copy.textContent()) === SECOND_MARKER,
  );
  const lastGood = await lastGoodDigest();

  const brokenSource = secondSource.replace(
    "\tpublic static function render",
    "\tpublic static final __devBroken:String = ;\n\n\tpublic static function render",
  );
  assert.notEqual(brokenSource, secondSource, "negative edit anchor drifted");
  const beforeFailure = output.length;
  await fs.writeFile(SOURCE, brokenSource, "utf8");
  await eventually(
    "raw Haxe compile failure",
    async () => output.slice(beforeFailure).includes("HAXE_COMPILE_FAILED"),
    90_000,
  );
  assert.equal(dev.exitCode, null, "Haxe failure terminated the dev owner");
  assert.equal(
    await copy.textContent(),
    SECOND_MARKER,
    "browser left the last-good Haxe tree",
  );
  assert.equal(
    await lastGoodDigest(),
    lastGood,
    "failed Haxe compile mutated last-good generated bytes",
  );

  // dev owns the generated tree while it runs. A typecheck from a second
  // terminal must refuse before its Haxe build or publication can replace
  // the last accepted tree that dev keeps serving.
  assert(await devSessionLeaseExists(), "running dev holds no project lease");
  const concurrentTypecheck = await runCaptured(
    process.execPath,
    [CLI, "typecheck", "--json"],
    FIXTURE,
  );
  assert.equal(
    concurrentTypecheck.code,
    1,
    `typecheck during dev did not refuse:\n${concurrentTypecheck.stdout}${concurrentTypecheck.stderr}`,
  );
  assert.equal(
    JSON.parse(concurrentTypecheck.stderr).error.code,
    "NXHX-CLI-DEV-0010",
    "typecheck during dev refused with an unexpected diagnostic",
  );
  assert.equal(
    await lastGoodDigest(),
    lastGood,
    "typecheck during dev changed the last accepted generated bytes",
  );

  const thirdSource = originalSource.replace(ORIGINAL_MARKER, THIRD_MARKER);
  const beforeRecovery = output.length;
  await fs.writeFile(SOURCE, thirdSource, "utf8");
  await eventually(
    "Haxe recovery",
    async () => acceptedGeneration(output.slice(beforeRecovery)),
    90_000,
  );
  await eventually("recovered generated Haxe bytes", async () =>
    (await fs.readFile(GENERATED_SOURCE, "utf8")).includes(THIRD_MARKER),
  );
  const thirdAdapters = await adapterDigests();
  assert.deepEqual(
    changedAdapters(secondAdapters, thirdAdapters),
    ["app/haxe/page.tsx"],
    "Haxe recovery should invalidate only its reachable Next adapter",
  );
  await eventually(
    "browser Fast Refresh after Haxe recovery",
    async () => (await copy.textContent()) === THIRD_MARKER,
  );

  // nxhx-s8y.1.73: many editors, and fs.writeFile, empty a file before they
  // write its new bytes. Here that moment lasts until dev has built the empty
  // file. dev must skip that build with a short note, not a setup error, and
  // keep the last accepted files. The restoration below is the second half
  // of the save, and its generation must succeed.
  const beforeEmpty = output.length;
  const acceptedBeforeEmpty = await lastGoodDigest();
  await fs.writeFile(SOURCE, "", "utf8");
  const emptyBuildReported = () => {
    const reported = output.slice(beforeEmpty);
    return (
      reported.includes("[nextjshx] haxe/app/HaxePage.hx is empty") ||
      reported.includes("NXHX-CLI-SETUP-0016") ||
      reported.includes("Haxe build failed")
    );
  };
  await eventually(
    "dev's report of a build of the empty Haxe file",
    async () => emptyBuildReported(),
    90_000,
  );
  assert.match(
    output.slice(beforeEmpty),
    /^\[nextjshx\] haxe\/app\/HaxePage\.hx is empty, for example while an editor saves it, so dev skipped this build\. /m,
    "dev did not report the build of an empty Haxe file as a skipped build",
  );
  for (const unwanted of ["NXHX-CLI-SETUP-0016", "Haxe build failed"]) {
    assert(
      !output.slice(beforeEmpty).includes(unwanted),
      `dev reported ${unwanted} for a Haxe file that a save left empty`,
    );
  }
  assert.equal(
    await lastGoodDigest(),
    acceptedBeforeEmpty,
    "a skipped build of an empty Haxe file changed the accepted files",
  );
  assert.equal(await copy.textContent(), THIRD_MARKER);

  const beforeRestoration = output.length;
  await fs.writeFile(SOURCE, originalSource, "utf8");
  await eventually(
    "fixture restoration generation",
    async () => acceptedGeneration(output.slice(beforeRestoration)),
    90_000,
  );
  await eventually("restored generated Haxe bytes", async () =>
    (await fs.readFile(GENERATED_SOURCE, "utf8")).includes(ORIGINAL_MARKER),
  );
  const restoredAdapters = await adapterDigests();
  assert.deepEqual(
    changedAdapters(thirdAdapters, restoredAdapters),
    ["app/haxe/page.tsx"],
    "fixture restoration should invalidate only its reachable Next adapter",
  );
  await eventually(
    "fixture restoration rebuild",
    async () => (await copy.textContent()) === ORIGINAL_MARKER,
  );
  // That was the last use of Chrome. Close it now, not at the end, so the
  // bounded close (see bounded-browser.mjs) runs before the later sessions
  // load the host (nxhx-s8y.1.68).
  const usedBrowser = browser;
  browser = null;
  await usedBrowser.close();
  assert.equal(
    [...output.matchAll(/\[nextjshx\] shared Haxe compiler is ready/g)].length,
    1,
    "the integration fixture should start one shared Haxe compiler",
  );
  const firstProcesses = devProcesses(dev, output);
  const stopped = await stopDev(dev, devExit);
  assert.equal(
    stopped.code,
    143,
    `SIGTERM should produce exit 143, received ${stopped.code ?? stopped.signal}`,
  );
  assert.equal(
    await devSessionLeaseExists(),
    false,
    "stopped dev left its project lease",
  );
  await assertDevProcessesGone("SIGTERM to dev", firstProcesses, port);
  dev = null;
  devExit = null;

  // nxhx-s8y.1.60: the support matrix lists webpack as a compatibility
  // bundler, so one pass chooses it as docs/cli.md tells a user to, with
  // `nextjshx dev -- --webpack`, and edits the Haxe page once. The same Next
  // process must then serve the edit, so webpack saw the new generated files.
  // The pass starts from the accepted generation and uses no browser, so it
  // costs one dev start, one webpack compile of the page, and one Haxe build.
  const webpackPort = await reservePort();
  startDev(webpackPort, { bundlerFlag: "--webpack" });
  await waitForDev("Next dev readiness with webpack", webpackPort, 180_000);
  assert.match(
    output,
    /^\[next\] .*Next\.js \S+ \(webpack\)$/m,
    `nextjshx dev -- --webpack did not start Next with webpack:\n${output}`,
  );
  // The page must serve the old text first, so the check below needs a
  // recompile by the webpack watcher (nxhx-s8y.1.68).
  const beforeWebpackPage = await fetch(
    `http://127.0.0.1:${webpackPort}/haxe`,
    { signal: AbortSignal.timeout(20_000) },
  );
  const beforeWebpackHtml = await beforeWebpackPage.text();
  assert(
    beforeWebpackPage.ok &&
      beforeWebpackHtml.includes(ORIGINAL_MARKER) &&
      !beforeWebpackHtml.includes(WEBPACK_MARKER),
    "webpack next dev did not serve the page before the Haxe edit",
  );
  const webpackSource = originalSource.replace(ORIGINAL_MARKER, WEBPACK_MARKER);
  const beforeWebpackEdit = output.length;
  await fs.writeFile(SOURCE, webpackSource, "utf8");
  await eventually(
    "valid Haxe generation under webpack",
    async () => acceptedGeneration(output.slice(beforeWebpackEdit)),
    90_000,
  );
  await eventually(
    "webpack next dev serves the Haxe edit",
    async () => {
      const response = await fetch(`http://127.0.0.1:${webpackPort}/haxe`, {
        signal: AbortSignal.timeout(20_000),
      });
      return response.ok && (await response.text()).includes(WEBPACK_MARKER);
    },
    60_000,
  );
  assert.equal(
    [...output.matchAll(/\[nextjshx\] Next dev started with pid \d+/g)].length,
    1,
    "the Haxe edit under webpack restarted Next",
  );
  await stopStartedDev("SIGTERM after the webpack edit", webpackPort);
  const beforeRestart = await lastGoodDigest();

  // Ctrl-C in a terminal sends SIGINT to every process of the job's group.
  const restartPort = await reservePort();
  startDev(restartPort, { ownGroup: true });
  await waitForDev(
    "Next dev readiness from the existing generation",
    restartPort,
    90_000,
  );
  assert.equal(
    await lastGoodDigest(),
    beforeRestart,
    "starting from an accepted generation must not rewrite generated files",
  );
  const restartProcesses = devProcesses(dev, output);
  process.kill(-devGroup, "SIGINT");
  const interrupted = await devExit;
  assert.equal(
    interrupted.code,
    130,
    `Ctrl-C should produce exit 130, received ${interrupted.code ?? interrupted.signal}`,
  );
  assert.equal(
    await devSessionLeaseExists(),
    false,
    "dev stopped with Ctrl-C left its project lease",
  );
  await assertDevProcessesGone("Ctrl-C", restartProcesses, restartPort);
  dev = null;
  devExit = null;
  devGroup = null;

  // The D8 runner ends a session with a SIGKILL to its process group, so no
  // handler runs. Next shares dev's group, so it stops too.
  const killPort = await reservePort();
  startDev(killPort, { ownGroup: true });
  await waitForDev("Next dev readiness before a group kill", killPort, 90_000);
  const killedPid = dev.pid;
  const killedProcesses = devProcesses(dev, output);
  process.kill(-devGroup, "SIGKILL");
  const killed = await devExit;
  assert.equal(killed.signal, "SIGKILL", "the group kill did not end dev");
  await assertDevProcessesGone("group SIGKILL", killedProcesses, killPort);
  // No handler ran, so the lease stays, and it names a process that no
  // longer runs: the next command treats it as stale.
  assert.equal((await devSessionLease()).pid, killedPid);
  assert.equal(isAlive(killedPid), false);
  dev = null;
  devExit = null;
  devGroup = null;

  // `clean` removes every adapter but keeps src-gen, and its empty manifest
  // records none of it. dev then publishes the plan first, as typecheck
  // does, and hands that tree to Genes. Before, this start stopped with
  // NXHX-CLI-PROCESS-0002 until `generate` ran (nxhx-s8y.1.61).
  const cleaned = await runCaptured(
    process.execPath,
    [CLI, "clean", "--json"],
    FIXTURE,
  );
  assert.equal(
    cleaned.code,
    0,
    `clean after dev failed:\n${cleaned.stdout}${cleaned.stderr}`,
  );
  assert.equal(
    JSON.parse(cleaned.stdout).result.removed.length,
    GENERATED_ADAPTERS.length,
    "clean did not remove every adapter",
  );
  const cleanPort = await reservePort();
  startDev(cleanPort);
  await waitForDev("Next dev readiness after clean", cleanPort, 120_000);
  assert.match(
    output,
    new RegExp(
      `\\[nextjshx\\] published the current plan first, .*: ${GENERATED_ADAPTERS.length} created, 0 updated, 0 removed`,
    ),
    "dev after clean did not publish the plan first",
  );
  assert.match(
    output,
    /\[nextjshx\] verified existing generation \d+/,
    "dev after clean did not hand the published tree to Genes",
  );
  assert.equal((await adapterDigests()).size, GENERATED_ADAPTERS.length);
  const cleanProcesses = devProcesses(dev, output);
  const cleanStopped = await stopDev(dev, devExit);
  assert.equal(
    cleanStopped.code,
    143,
    `SIGTERM should produce exit 143, received ${cleanStopped.code ?? cleanStopped.signal}`,
  );
  await assertDevProcessesGone("SIGTERM after clean", cleanProcesses, cleanPort);
  dev = null;
  devExit = null;

  // nxhx-s8y.1.64: stop dev, edit Haxe, run generate, start dev. generate
  // published a newer tree, so the record of the last dev session no longer
  // fits it, and the pinned genes-ts tooling cannot take that tree over. dev
  // must say so and name the command that lets it start. Before the fix it
  // stopped with "Fix the reported source or setup error".
  const MANIFEST = path.join(FIXTURE, ".nextjshx/manifest.json");
  const STALE_RECORD =
    /NXHX-CLI-DEV-0010: Development cannot start because the Genes session records do not match the generated tree\./;
  const FOLLOW_RESOLUTION =
    /resolution: .*Stop every nextjshx dev for this project, delete the \.genes folder \(it holds only the locks and records of the dev session\), then run nextjshx dev again\./;
  const generatedSource = originalSource.replace(
    ORIGINAL_MARKER,
    SECOND_MARKER,
  );
  await fs.writeFile(SOURCE, generatedSource, "utf8");
  await runCli("generate after dev", ["generate", "--no-check", "--json"]);
  const generatedTree = await lastGoodDigest();
  const afterGenerate = await refusedDevStart("dev after generate");
  assert.match(afterGenerate, STALE_RECORD);
  assert.match(afterGenerate, FOLLOW_RESOLUTION);
  assert.equal(
    await lastGoodDigest(),
    generatedTree,
    "a refused dev start changed generated files",
  );
  // Follow the resolution: dev takes over the tree that generate published.
  await fs.rm(path.join(FIXTURE, ".genes"), { recursive: true, force: true });
  const generatedPort = await reservePort();
  startDev(generatedPort);
  await waitForDev(
    "Next dev readiness after the resolution",
    generatedPort,
    120_000,
  );
  assert.match(output, /\[nextjshx\] verified existing generation \d+/);
  const generatedPage = await fetch(`http://127.0.0.1:${generatedPort}/haxe`, {
    signal: AbortSignal.timeout(20_000),
  });
  assert(
    (await generatedPage.text()).includes(SECOND_MARKER),
    "dev did not serve the tree that generate published",
  );
  await stopStartedDev("SIGTERM after generate", generatedPort);

  // The same after clean: dev publishes the edited plan first, which makes
  // the record of the last dev session stale too.
  const cleanedSource = originalSource.replace(ORIGINAL_MARKER, THIRD_MARKER);
  await fs.writeFile(SOURCE, cleanedSource, "utf8");
  await runCli("clean after an edit", ["clean", "--json"]);
  const afterClean = await refusedDevStart("dev after an edit and clean");
  assert.match(afterClean, /\[nextjshx\] published the current plan first/);
  assert.match(afterClean, STALE_RECORD);
  assert.match(afterClean, FOLLOW_RESOLUTION);
  await fs.rm(path.join(FIXTURE, ".genes"), { recursive: true, force: true });

  // nxhx-s8y.1.67: with no Genes record, a tree that the manifest does not
  // list exactly, here after a hand edit in src-gen, makes dev name
  // generate. The .genes folder holds no record to delete.
  const beforeHandEdit = await fs.readFile(GENERATED_SOURCE);
  await fs.writeFile(GENERATED_SOURCE, `${beforeHandEdit}// edited by hand\n`);
  const withoutRecord = await refusedDevStart(
    "dev without a Genes record after a hand edit",
  );
  assert.match(
    withoutRecord,
    /NXHX-CLI-DEV-0010: Development cannot start because no record lists the generated tree exactly\./,
  );
  assert.match(
    withoutRecord,
    /resolution: .*Run nextjshx generate, which rebuilds the generated files/,
  );
  assert.doesNotMatch(withoutRecord, /delete the \.genes folder/);
  await fs.writeFile(GENERATED_SOURCE, beforeHandEdit);

  // nxhx-s8y.1.65: a Haxe error in the first publication writes no adapter
  // and no manifest. dev stops with the Haxe diagnostic.
  await runCli("clean before a Haxe error", ["clean", "--json"]);
  const emptyManifest = await fs.readFile(MANIFEST, "utf8");
  const brokenCleanedSource = cleanedSource.replace(
    "\tpublic static function render",
    "\tpublic static final __devBroken:String = ;\n\n\tpublic static function render",
  );
  assert.notEqual(
    brokenCleanedSource,
    cleanedSource,
    "negative edit anchor drifted",
  );
  await fs.writeFile(SOURCE, brokenCleanedSource, "utf8");
  const brokenStart = await refusedDevStart(
    "dev with a Haxe error after clean",
  );
  assert.match(brokenStart, /NXHX-CLI-HAXE-0003/);
  assert.equal(await fs.readFile(MANIFEST, "utf8"), emptyManifest);
  assert.deepEqual(await adaptersPresent(), []);
  await fs.writeFile(SOURCE, cleanedSource, "utf8");

  // nxhx-s8y.1.65: Ctrl-C during the Haxe build of the first publication
  // exits 130, not 1 with Haxe's Sys.Break, and leaves a tree that the next
  // dev starts from.
  const interruptPort = await reservePort();
  startDev(interruptPort, { ownGroup: true });
  await eventually(
    "the Haxe build of dev's first publication",
    async () => {
      if (
        dev.exitCode !== null ||
        /published the current plan first/.test(output)
      ) {
        throw new Error(
          `the first publication ended before Ctrl-C:\n${output}`,
        );
      }
      return firstPublicationHaxeRuns(dev.pid);
    },
    60_000,
  );
  const interruptedProcesses = processTree(dev.pid);
  sessionProcesses = interruptedProcesses;
  process.kill(-devGroup, "SIGINT");
  const interruptedPublication = await devExit;
  assert.equal(
    interruptedPublication.code,
    130,
    `Ctrl-C during the first publication should produce exit 130, received ${interruptedPublication.code ?? interruptedPublication.signal}:\n${output}`,
  );
  assert.match(
    output,
    /\[nextjshx\] received SIGINT; stopping development processes/,
  );
  assert.doesNotMatch(output, /NXHX-CLI-HAXE-0003/);
  assert.equal(
    await devSessionLeaseExists(),
    false,
    "Ctrl-C left the project lease",
  );
  await assertDevProcessesGone(
    "Ctrl-C during the first publication",
    interruptedProcesses,
    interruptPort,
  );
  if (!/published the current plan first/.test(output)) {
    assert.equal(await fs.readFile(MANIFEST, "utf8"), emptyManifest);
    assert.deepEqual(await adaptersPresent(), []);
  }
  dev = null;
  devExit = null;
  devGroup = null;
  const afterInterruptPort = await reservePort();
  await startDevUntilNext("dev after Ctrl-C", afterInterruptPort);
  assert.match(output, /\[nextjshx\] verified existing generation \d+/);
  await stopStartedDev("SIGTERM after Ctrl-C", afterInterruptPort);

  // nxhx-s8y.1.64: with src-gen deleted, the manifest lists files that are
  // gone. dev publishes the plan again first. The source did not change, so
  // the record of the last dev session fits the new bytes. nxhx-s8y.1.67:
  // here src-gen holds what Ctrl-C during the Haxe build of that first
  // publication can leave: only the staging folder of the Genes compiler,
  // which writes every file there before it moves the finished set into
  // place. The compiler must delete it, and dev must still publish first.
  const stagedModule = await fs.readFile(GENERATED_SOURCE);
  await fs.rm(path.join(FIXTURE, "src-gen"), { recursive: true, force: true });
  const stage = path.join(
    FIXTURE,
    "src-gen",
    `.genes-output-index.tsx-${crypto
      .createHash("sha256")
      .update("index.tsx")
      .digest("hex")}.stage`,
  );
  await fs.mkdir(path.join(stage, "app"), { recursive: true });
  await fs.writeFile(path.join(stage, "app/HaxePage.tsx"), stagedModule);
  const deletedPort = await reservePort();
  await startDevUntilNext(
    "dev after src-gen was deleted and a Haxe build stopped",
    deletedPort,
  );
  assert.match(output, /\[nextjshx\] published the current plan first/);
  assert.match(output, /\[nextjshx\] verified existing generation \d+/);
  await assert.rejects(
    fs.lstat(stage),
    { code: "ENOENT" },
    "the Genes compiler left its old staging folder",
  );
  await stopStartedDev("SIGTERM after src-gen was deleted", deletedPort);

  // nxhx-s8y.1.65: a version 2 manifest lists no Genes file, so dev
  // publishes the plan first and writes version 3.
  const currentManifest = JSON.parse(await fs.readFile(MANIFEST, "utf8"));
  assert.equal(currentManifest.version, 3);
  await fs.writeFile(MANIFEST, versionTwoManifest(currentManifest), "utf8");
  const olderPort = await reservePort();
  await startDevUntilNext("dev with a version 2 manifest", olderPort);
  assert.match(output, /\[nextjshx\] published the current plan first/);
  assert.match(output, /\[nextjshx\] verified existing generation \d+/);
  await stopStartedDev("SIGTERM after a version 2 manifest", olderPort);
  assert.equal(JSON.parse(await fs.readFile(MANIFEST, "utf8")).version, 3);

  // nxhx-s8y.1.65: a manifest of the wrong shape stops dev before Haxe
  // runs, with a coded diagnostic, and stays for inspection.
  const wrongManifest = `${JSON.stringify({ version: 3, outputs: {} })}\n`;
  await fs.writeFile(MANIFEST, wrongManifest, "utf8");
  const wrongStart = await refusedDevStart("dev with a wrong-shape manifest");
  assert.match(wrongStart, /NXHX-OWNERSHIP-MANIFEST-0001/);
  assert.match(wrongStart, /resolution: /);
  assert.equal(await fs.readFile(MANIFEST, "utf8"), wrongManifest);

  console.log(
    "[dev-loop] OK: dev handled CSS and Haxe updates under Turbopack, kept exact last-good bytes after an error and against a concurrent typecheck, recovered, skipped the build of a Haxe file that a save left empty, served a Haxe edit under webpack, reused the accepted generation without rewriting it, started again after clean, named the recovery after another command published and after a hand edit without a Genes record, exited 130 on Ctrl-C during its first publication, republished a deleted src-gen that held only a Genes staging folder and a version 2 manifest, refused a Haxe error and a wrong-shape manifest, and left no process or port behind after SIGTERM, Ctrl-C, and a group SIGKILL",
  );
} catch (error) {
  console.error(`[dev-loop] ERROR: ${error.message}\n${output}`);
  process.exitCode = 1;
} finally {
  if (originalSource !== null) {
    await fs.writeFile(SOURCE, originalSource, "utf8");
  }
  if (originalCss !== null) {
    await fs.writeFile(GLOBAL_CSS, originalCss, "utf8");
  }
  if (browser !== null) {
    // The catch above already reported any earlier failure. A failed close is
    // reported too, and the remaining cleanup still runs.
    await browser.close().catch((error) => {
      console.error(`[dev-loop] ERROR: ${error.message}`);
      process.exitCode = 1;
    });
  }
  if (dev !== null && devExit !== null) {
    await stopDev(dev, devExit).catch(() => undefined);
  }
  for (const pid of [
    ...(devGroup === null ? [] : [-devGroup]),
    ...sessionProcesses,
  ]) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // The process has already stopped.
    }
  }
  if (originalConfig !== null) {
    await fs.writeFile(CONFIG, originalConfig, "utf8");
  }
  await removeGeneratedState();
  await removeCreatedLinks(createdLinks);
}
