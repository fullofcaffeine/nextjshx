#!/usr/bin/env node

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { promises as fs, watch as watchFolder } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { chromium } from "playwright-core";

import { launchBoundedBrowser, parseProcessTable, withStepDeadline } from "./bounded-browser.mjs";
import { eventually, nextUpdateWait } from "./next-update-wait.mjs";

// Playwright gives some calls no timeout, such as the evaluation step of
// locator.evaluate, so each one goes through the shared step deadline
// (docs/testing.md, "Browser step deadlines").
const browserCall = (step, call) =>
  withStepDeadline(call, { label: "dev-loop", step, timeoutMs: 60_000 });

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
// The edited Haxe page as Genes names it in an input change.
const SOURCE_INPUT = path.relative(FIXTURE, SOURCE).split(path.sep).join("/");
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
  // dev then prints one "[nextjshx] debug" line for each Genes session event.
  // The waits below read them to name the step that did not arrive.
  NEXTJSHX_DEV_DEBUG: "1",
};

// How long a step that needs the CPU may take (nxhx-s8y.1.70). On a busy
// macOS host, 32 timed in-place writes of the Haxe page, one at a time with
// Next dev running and no browser, showed no lost write: the Genes watcher
// reported each within 1 s, and the generation came 13 to 34 s after the
// write at a load of 3 to 7 per core and 33 to 80 s after it at 6 to 10 per
// core. A Haxe build, a Next compile, and a page render are CPU-bound, so on
// a developer machine their limits grow with the host load: a limit is
// multiplied by the 1-minute load average per core, from 1 up to
// LOAD_FACTOR_CAP. On CI the factor is always 1, so CI keeps the strict base
// limits. The watcher event has a fixed limit, because Genes compares the
// inputs every 250 ms.
const LOAD_FACTOR_CAP = 4;
const WATCH_EVENT_LIMIT_MS = 30_000;
const STRICT_LIMITS =
  process.env.GITHUB_ACTIONS === "true" || process.env.CI === "true";
// The largest factor that a limit used, for the OK line.
let peakLoadFactor = 1;

function hostLoad() {
  const cores = os.availableParallelism();
  const average = os.loadavg()[0];
  const factor = STRICT_LIMITS
    ? 1
    : Math.min(LOAD_FACTOR_CAP, Math.max(1, average / cores));
  peakLoadFactor = Math.max(peakLoadFactor, factor);
  return { cores, average, factor };
}

// A limit for a CPU-bound step, measured on an idle host, at the current load.
function loadScaled(baseMs) {
  return Math.round(baseMs * hostLoad().factor);
}

function describeLoad(load = hostLoad()) {
  return (
    `host load average ${load.average.toFixed(1)} on ${load.cores} cores, ` +
    `load factor ${load.factor.toFixed(2)}${STRICT_LIMITS ? " (CI: always 1)" : ""}`
  );
}

// How long dev may take to stop in order after SIGTERM: Next stops, and the
// Genes session closes its folder watchers and the shared Haxe compiler. On
// Linux the limit is 8 s. On macOS, the pinned genes-ts tooling closes one
// fs.watch for each watched folder, about 80 for this fixture, and each
// close waits for fseventsd (see FILE_EVENT_LIMIT_MS): 75 to 200 ms
// (genes-dlsh), and about 350 ms while fseventsd lagged. So on a 12-core
// macOS host at a load factor of 1, dev's ordered stop took 7 to 19 s, and
// 29 s once while fseventsd lagged (nxhx-s8y.1.136). Until genes-dlsh lands,
// macOS gets 32 s more, 400 ms for each of those folders; then this can go
// back to 8 s. Like the other CPU-bound limits, it grows with the host load.
const DEV_STOP_BASE_MS = process.platform === "darwin" ? 40_000 : 8_000;
// dev exits about 10 ms after it prints that its cleanup is done. Before
// nxhx-s8y.1.133, a 2 s timer of the pinned genes-ts tooling kept it running.
// The limit grows with the host load like the others, but stays below that
// 2 s, so that a loaded host still catches the old tail.
const EXIT_AFTER_CLEANUP_BASE_MS = 1_000;
const EXIT_AFTER_CLEANUP_CEILING_MS = 1_500;

// How long the host may take to report a file write (nxhx-s8y.1.136). Next
// learns of an edit only from the file events of the host, and Linux reports
// a write through inotify at once. macOS reports it through fseventsd, one
// daemon for the whole host. On a busy 12-core macOS host, fseventsd used up
// to a full CPU. A plain fs.watch, with no Next running, heard of a write
// 1.6 s later in the median and up to 17.5 s later, at a load factor of 1,
// and once heard of no write for 3 minutes. Turbopack then rebuilt an edit as
// late, and the browser waits, which counted that delay, failed now and then
// on the CSS edit, its restoration, or the last Haxe edit; after one such
// failure, Next still served the old CSS. So after a write that Next must
// see, the test writes a probe file in a folder that it watches itself, again
// each second in case fseventsd drops an event, and the browser wait starts
// when the host reports a probe. In 15 edits with a record of the Next update
// messages, Turbopack started to rebuild at most 0.2 s after that, or before
// it; one run without that record still failed 30 s after the probe, for a
// reason not known (see docs/testing.md). A write that Next misses still
// fails the browser wait, which keeps its limit. The failure then records
// Next's compile lines and whether the page updated after a second write of
// the same bytes (nxhx-s8y.1.138, see next-update-wait.mjs).
const FILE_EVENT_LIMIT_MS = 300_000;
const FILE_EVENT_PROBE_INTERVAL_MS = 1_000;
// The longest time that the host took to report a probe, for the OK line.
let peakFileEventMs = 0;
// The folder of the probes, and what the test's watcher heard there.
let fileEvents = null;

async function watchFileEvents() {
  const folder = await fs.mkdtemp(
    path.join(os.tmpdir(), "nextjshx-dev-loop-events-"),
  );
  const heard = new Map();
  const watcher = watchFolder(folder, { persistent: false }, (_event, name) => {
    if (name !== null && !heard.has(name)) {
      heard.set(name, Date.now());
    }
  });
  fileEvents = { folder, watcher, heard, probes: 0, error: null };
  // Without a listener, a watcher error would end the test before its
  // cleanup. The next probe reports it.
  watcher.on("error", (error) => {
    fileEvents.error = error;
  });
}

// Write a probe, again each FILE_EVENT_PROBE_INTERVAL_MS, until the host
// reports it. Returns how long that took.
async function hostReportedWrites(label) {
  fileEvents.probes += 1;
  const name = `probe-${fileEvents.probes}`;
  const probe = path.join(fileEvents.folder, name);
  const startedAt = Date.now();
  let writtenAt = 0;
  while (!fileEvents.heard.has(name)) {
    if (fileEvents.error !== null) {
      throw new Error(
        `${label}: the watcher of the file-event probes failed: ${fileEvents.error.message}`,
      );
    }
    if (Date.now() - startedAt > FILE_EVENT_LIMIT_MS) {
      throw new Error(
        `${label}: the host reported no file write within ` +
          `${FILE_EVENT_LIMIT_MS} ms, so Next could not see the edit either. ` +
          "This is a fault of the host, not of NextJsHx or Next" +
          (process.platform === "darwin"
            ? ": macOS reports file writes through fseventsd, so see whether it uses a full CPU."
            : "."),
      );
    }
    if (Date.now() - writtenAt >= FILE_EVENT_PROBE_INTERVAL_MS) {
      writtenAt = Date.now();
      await fs.writeFile(probe, String(writtenAt));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const delay = fileEvents.heard.get(name) - startedAt;
  peakFileEventMs = Math.max(peakFileEventMs, delay);
  return delay;
}

// waitForNextUpdate(label, { file, since }, condition, baseMs): wait until
// Next shows a write of `file` that it must see: first until the host has
// reported the write (see FILE_EVENT_LIMIT_MS), then up to baseMs at the host
// load until `condition` holds. `since` is the length of the dev output
// before the edit. When the wait fails, the file is written once more, and
// the failure records Next's compile lines and whether the page then updated
// (nxhx-s8y.1.138; see next-update-wait.mjs).
const waitForNextUpdate = nextUpdateWait({
  root: ROOT,
  hostReportedWrites,
  loadScaled,
  describeLoad,
  devOutput: () => output,
});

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

// The Genes session events in dev output, from its NEXTJSHX_DEV_DEBUG lines:
// "[nextjshx] debug <time> #<sequence> <kind> <facts>".
function sessionEvents(text) {
  return [
    ...text.matchAll(/^\[nextjshx\] debug (\S+) #\d+ (\S+)(.*)$/gm),
  ].map((match) => {
    const revision = /\brevision=(\d+)/.exec(match[3]);
    const paths = /\bpaths=(\S+)/.exec(match[3]);
    return {
      at: Date.parse(match[1]),
      kind: match[2],
      revision: revision === null ? null : Number(revision[1]),
      paths: paths === null ? [] : paths[1].split(","),
      line: match[0],
    };
  });
}

// The steps of one Haxe build after a write, in order, up to its result.
const GENERATION_STEPS = [
  ["inputs-changed", "the Genes watcher event for the write"],
  ["build-started", "the start of the Haxe build"],
  ["candidate-generated", "the Haxe output of the build"],
  ["generation-accepted", "the accepted generation"],
];
const FAILURE_STEPS = [
  ["inputs-changed", "the Genes watcher event for the write"],
  ["build-started", "the start of the Haxe build"],
  ["failed", "the reported Haxe failure"],
];

// When each step arrived for the newest revision in which the watcher
// reported the written input. Only a change of that input counts, so an
// unrelated change cannot stand in for the write. A step of an older revision
// does not count: an in-place write can first show Genes the emptied file,
// and the webpack pass starts with a build of the existing generation.
function stepTimes(events, steps) {
  const inputs = events.filter(
    (event) =>
      event.kind === "inputs-changed" && event.paths.includes(SOURCE_INPUT),
  );
  const newest = inputs.at(-1)?.revision ?? null;
  return steps.map(([kind, name]) => {
    const event =
      kind === "inputs-changed"
        ? inputs[0]
        : newest === null
          ? undefined
          : events.find(
              (candidate) =>
                candidate.kind === kind &&
                candidate.revision !== null &&
                candidate.revision >= newest,
            );
    return { kind, name, at: event?.at ?? null };
  });
}

// Wait for the result of a Haxe write: an accepted generation, or with
// `failure`, the raw Haxe error. Genes must report the write within
// WATCH_EVENT_LIMIT_MS; the build then gets baseMs at the host load. A
// timeout names the first step that did not arrive and shows the last
// session events.
async function waitForHaxeResult(
  label,
  from,
  writtenAt,
  { failure = null, baseMs = 90_000 } = {},
) {
  const steps = failure === null ? GENERATION_STEPS : FAILURE_STEPS;
  let load = hostLoad();
  for (;;) {
    if (dev.exitCode !== null || dev.signalCode !== null) {
      throw new Error(`${label}: dev exited before the Haxe result`);
    }
    const text = output.slice(from);
    const times = stepTimes(sessionEvents(text), steps);
    const result = times.at(-1).at !== null;
    if (result && (failure === null || failure.test(text))) {
      return;
    }
    const current = hostLoad();
    if (current.factor > load.factor) {
      load = current;
    }
    const waited = Date.now() - writtenAt;
    const watched = times[0].at !== null;
    const limit = watched
      ? Math.round(baseMs * load.factor)
      : WATCH_EVENT_LIMIT_MS;
    if (waited > limit) {
      throw new Error(
        haxeTimeoutDiagnostic({ label, text, writtenAt, waited, limit, load, times }),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function haxeTimeoutDiagnostic({
  label,
  text,
  writtenAt,
  waited,
  limit,
  load,
  times,
}) {
  const missing = times.find((step) => step.at === null);
  const events = sessionEvents(text);
  const arrival = (step) =>
    step.at === null ? "never" : `+${step.at - writtenAt} ms`;
  return [
    `${label} did not complete within ${waited} ms after the Haxe write ` +
      `(limit ${limit} ms, ${describeLoad(load)}).`,
    missing === undefined
      ? "Every Genes step arrived, but dev did not print the expected Haxe error."
      : `The first step that did not arrive: ${missing.name} (${missing.kind}).`,
    `Steps after the write: ${times
      .map((step) => `${step.kind} ${arrival(step)}`)
      .join(", ")}.`,
    events.length === 0
      ? "Genes reported no session event after the write."
      : "Last Genes session events after the write:",
    ...events.slice(-12).map((event) => `  ${event.line}`),
  ].join("\n");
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
    // With CI set, Next's telemetry creates `<working directory>/cache` even
    // when it is disabled (see clean() in scripts/testing/cache-boundaries.mjs).
    fs.rm(path.join(FIXTURE, "cache"), { recursive: true, force: true }),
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
async function devProcesses(child) {
  const match = /\[nextjshx\] Next dev started with pid (\d+)/.exec(output);
  assert(match !== null, "dev did not report the pid of Next dev");
  // Genes starts the compiler with its first build, which can still run
  // when Next serves a page from the existing generation.
  await eventually(
    "the shared Haxe compiler is ready",
    async () => output.includes("[nextjshx] shared Haxe compiler is ready"),
    loadScaled(60_000),
  );
  const table = processTable();
  const tree = processTree(child.pid, table);
  const nextPid = Number(match[1]);
  assert(tree.includes(nextPid), "Next dev is not a child of dev");
  assert(
    processTree(nextPid, table).length > 1,
    "Next dev has no server process, so this check would prove less",
  );
  // nxhx-s8y.1.133: the Genes session starts the shared Haxe compiler as a
  // child of dev, and a stop must end it too.
  assert(
    table.some(
      (entry) =>
        entry.ppid === child.pid && / --server-listen 127\.0\.0\.1:\d+$/.test(entry.args),
    ),
    "dev runs no shared Haxe compiler, so this check would prove less",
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
  cleanupPrintedAt = null;
  const child = dev;
  devExit = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) =>
      resolve({ code, signal, at: Date.now() }),
    );
  });
  devOutputEnded = Promise.all(
    [dev.stdout, dev.stderr].map(
      (stream) => new Promise((resolve) => stream.once("close", resolve)),
    ),
  );
  for (const stream of [dev.stdout, dev.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      output += chunk;
      if (
        cleanupPrintedAt === null &&
        output.includes("[nextjshx] development processes stopped")
      ) {
        cleanupPrintedAt = Date.now();
      }
      process.stdout.write(chunk);
    });
  }
}

// dev ends at once after it prints that its cleanup is done. Before
// nxhx-s8y.1.133, a timer of the pinned genes-ts tooling kept it running
// for 2 more seconds.
async function assertExitAfterCleanup(label, exited) {
  // The exit can come before dev's last output.
  await devOutputEnded;
  assert.notEqual(
    cleanupPrintedAt,
    null,
    `${label}: dev did not print the end of its cleanup:\n${output}`,
  );
  const tail = exited.at - cleanupPrintedAt;
  const limit = Math.min(
    loadScaled(EXIT_AFTER_CLEANUP_BASE_MS),
    EXIT_AFTER_CLEANUP_CEILING_MS,
  );
  assert(
    tail < limit,
    `${label}: dev exited ${tail} ms after its cleanup was done (limit ${limit} ms, ${describeLoad()})`,
  );
}

// The steps of a dev start up to the first page, as dev output shows them.
const READINESS_STEPS = [
  [
    "a Haxe generation",
    /\[nextjshx\] (generation \d+ ready|verified existing generation)/,
  ],
  ["the start of Next dev", /\[nextjshx\] Next dev started/],
  ["the Next ready line", /^\[next\] .*Ready in/m],
  ["the Next compile of /haxe", /^\[next\] .*Compiling \/haxe/m],
  ["a Next answer to GET /haxe", /^\[next\]\s+GET \/haxe \d+/m],
];

// Wait until Next serves /haxe. The limit grows with the host load, and so
// does the limit of each request (1.5 s at factor 1): on a busy host, Next
// can need longer than 1.5 s to render the page, and a request that is
// always cancelled first can never succeed (nxhx-s8y.1.70). A timeout names
// the first step that did not appear.
async function waitForDev(label, port, timeoutMs) {
  const limit = loadScaled(timeoutMs);
  try {
    await eventually(
      label,
      async () => {
        if (dev.exitCode !== null || dev.signalCode !== null) {
          throw new Error(`dev exited before readiness:\n${output}`);
        }
        const response = await fetch(`http://127.0.0.1:${port}/haxe`, {
          signal: AbortSignal.timeout(loadScaled(1_500)),
        });
        return response.ok;
      },
      limit,
    );
  } catch (error) {
    const missing = READINESS_STEPS.find(
      ([, pattern]) => !pattern.test(output),
    );
    const events = sessionEvents(output);
    throw new Error(
      [
        `${error.message} (limit ${limit} ms, ${describeLoad()}).`,
        missing === undefined
          ? "Next answered GET /haxe, but not with a success status in time."
          : `The first step that did not appear: ${missing[0]}.`,
        events.length === 0
          ? "Genes reported no session event."
          : "Last Genes session events:",
        ...events.slice(-8).map((event) => `  ${event.line}`),
      ].join("\n"),
    );
  }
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
  await assertExitAfterCleanup(label, stopped);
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

// Send SIGTERM to dev and wait for its exit, up to DEV_STOP_BASE_MS at the
// host load.
async function stopDev(child, exitPromise) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return await exitPromise;
  }
  const load = hostLoad();
  const limit = Math.round(DEV_STOP_BASE_MS * load.factor);
  const from = output.length;
  child.kill("SIGTERM");
  let cleanupTimer = null;
  try {
    return await Promise.race([
      exitPromise,
      new Promise((_, reject) => {
        cleanupTimer = setTimeout(() => {
          const events = sessionEvents(output.slice(from));
          reject(
            new Error(
              [
                `dev did not stop within ${limit} ms after SIGTERM ` +
                  `(${DEV_STOP_BASE_MS} ms on ${process.platform} at load factor 1, ${describeLoad(load)}).`,
                events.length === 0
                  ? "Genes reported no session event after SIGTERM."
                  : "Genes session events after SIGTERM:",
                ...events.slice(-8).map((event) => `  ${event.line}`),
              ].join("\n"),
            ),
          );
        }, limit);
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
// When dev printed that its cleanup is done, and when its output ended; see
// assertExitAfterCleanup.
let cleanupPrintedAt = null;
let devOutputEnded = null;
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
  // Each time `next dev` starts, the pinned Next release rewrites the agent
  // rules block in AGENTS.md unless the block is the one that this Next writes
  // (older releases did so only when they detected an AI agent). Keep the
  // fixture's block current, so this test leaves the tree clean. After a
  // Next.js bump, this check names a stale block before `next dev` rewrites it.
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
  await watchFileEvents();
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
  const headerColor = () =>
    browserCall(
      "locator.evaluate (#nextjshx-fixture color)",
      styledHeader.evaluate((element) => getComputedStyle(element).color),
    );
  assert.equal(await copy.textContent(), ORIGINAL_MARKER);
  assert.equal(
    await headerColor(),
    ORIGINAL_CSS_COLOR,
    "the initial Haxe-requested stylesheet did not reach Next dev",
  );

  // Next—not the Haxe compiler—owns this stylesheet edit. Seeing the browser
  // update proves the annotation produced an ordinary Next CSS import rather
  // than a copied file or a second style watcher.
  const beforeCssEdit = output.length;
  await fs.writeFile(
    GLOBAL_CSS,
    originalCss.replace(ORIGINAL_CSS_COLOR, EDITED_CSS_COLOR),
    "utf8",
  );
  await waitForNextUpdate(
    "browser CSS update through Next dev",
    { file: GLOBAL_CSS, since: beforeCssEdit },
    async () => (await headerColor()) === EDITED_CSS_COLOR,
  );
  const beforeCssRestoration = output.length;
  await fs.writeFile(GLOBAL_CSS, originalCss, "utf8");
  await waitForNextUpdate(
    "browser CSS restoration through Next dev",
    { file: GLOBAL_CSS, since: beforeCssRestoration },
    async () => (await headerColor()) === ORIGINAL_CSS_COLOR,
  );

  const initialAdapters = await adapterDigests();
  const secondSource = originalSource.replace(ORIGINAL_MARKER, SECOND_MARKER);
  const beforeSecond = output.length;
  const secondWrittenAt = Date.now();
  await fs.writeFile(SOURCE, secondSource, "utf8");
  await waitForHaxeResult(
    "valid Haxe generation",
    beforeSecond,
    secondWrittenAt,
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
  await waitForNextUpdate(
    "browser Fast Refresh after a valid Haxe edit",
    { file: GENERATED_SOURCE, since: beforeSecond },
    async () => (await copy.textContent()) === SECOND_MARKER,
  );
  const lastGood = await lastGoodDigest();

  const brokenSource = secondSource.replace(
    "\tpublic static function render",
    "\tpublic static final __devBroken:String = ;\n\n\tpublic static function render",
  );
  assert.notEqual(brokenSource, secondSource, "negative edit anchor drifted");
  const beforeFailure = output.length;
  const failureWrittenAt = Date.now();
  await fs.writeFile(SOURCE, brokenSource, "utf8");
  // The raw Haxe message of this edit, not any compile failure: an in-place
  // write can first show Genes the emptied file, and that build fails too.
  await waitForHaxeResult(
    "raw Haxe compile failure",
    beforeFailure,
    failureWrittenAt,
    {
      failure:
        /\[haxe\] haxe\/app\/HaxePage\.hx:\d+: characters \d+-\d+ : Unexpected ;[\s\S]*HAXE_COMPILE_FAILED/,
    },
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
  const recoveryWrittenAt = Date.now();
  await fs.writeFile(SOURCE, thirdSource, "utf8");
  await waitForHaxeResult(
    "Haxe recovery",
    beforeRecovery,
    recoveryWrittenAt,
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
  await waitForNextUpdate(
    "browser Fast Refresh after Haxe recovery",
    { file: GENERATED_SOURCE, since: beforeRecovery },
    async () => (await copy.textContent()) === THIRD_MARKER,
  );

  // nxhx-s8y.1.73: many editors, and fs.writeFile, empty a file before they
  // write its new bytes. Here that moment lasts until dev has built the empty
  // file. dev must skip that build with a short note, not a setup error, and
  // keep the last accepted files. The restoration below is the second half
  // of the save, and its generation must succeed.
  const beforeEmpty = output.length;
  const acceptedBeforeEmpty = await lastGoodDigest();
  const emptyWrittenAt = Date.now();
  await fs.writeFile(SOURCE, "", "utf8");
  // Genes reports the skipped build as a failed revision. The wait ends at
  // the note, or at the setup error or Haxe failure of the old behavior, so
  // the checks below can name what dev printed.
  await waitForHaxeResult(
    "dev's report of a build of the empty Haxe file",
    beforeEmpty,
    emptyWrittenAt,
    {
      failure:
        /^\[nextjshx\] haxe\/app\/HaxePage\.hx is empty, |NXHX-CLI-SETUP-0016|Haxe build failed/m,
    },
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
  const restorationWrittenAt = Date.now();
  await fs.writeFile(SOURCE, originalSource, "utf8");
  await waitForHaxeResult(
    "fixture restoration generation",
    beforeRestoration,
    restorationWrittenAt,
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
  await waitForNextUpdate(
    "fixture restoration rebuild",
    { file: GENERATED_SOURCE, since: beforeRestoration },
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
  const firstProcesses = await devProcesses(dev);
  const stopped = await stopDev(dev, devExit);
  assert.equal(
    stopped.code,
    143,
    `SIGTERM should produce exit 143, received ${stopped.code ?? stopped.signal}`,
  );
  await assertExitAfterCleanup("SIGTERM to dev", stopped);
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
  const webpackWrittenAt = Date.now();
  await fs.writeFile(SOURCE, webpackSource, "utf8");
  // dev starts with a build of the existing generation, so this edit can wait
  // for that build to end before its own build starts.
  await waitForHaxeResult(
    "valid Haxe generation under webpack",
    beforeWebpackEdit,
    webpackWrittenAt,
  );
  await waitForNextUpdate(
    "webpack next dev serves the Haxe edit",
    { file: GENERATED_SOURCE, since: beforeWebpackEdit },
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
  const restartProcesses = await devProcesses(dev);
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
  const killedProcesses = await devProcesses(dev);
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

  // A SIGKILL to dev alone, as a test harness, `kill -9`, or the
  // out-of-memory killer sends, runs no handler either, and Next and the
  // shared Haxe compiler keep running. dev's watchdogs then stop them; the
  // compiler ran on for hours before nxhx-s8y.1.133.
  const lonePort = await reservePort();
  startDev(lonePort);
  await waitForDev("Next dev readiness before a SIGKILL to dev alone", lonePort, 90_000);
  const lonePid = dev.pid;
  const loneProcesses = await devProcesses(dev);
  dev.kill("SIGKILL");
  const lone = await devExit;
  assert.equal(lone.signal, "SIGKILL", "the SIGKILL did not end dev");
  await assertDevProcessesGone("SIGKILL to dev alone", loneProcesses, lonePort);
  assert.equal((await devSessionLease()).pid, lonePid);
  dev = null;
  devExit = null;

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
  const cleanProcesses = await devProcesses(dev);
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
    "[dev-loop] OK: dev handled CSS and Haxe updates under Turbopack, kept exact last-good bytes after an error and against a concurrent typecheck, recovered, skipped the build of a Haxe file that a save left empty, served a Haxe edit under webpack, reused the accepted generation without rewriting it, started again after clean, named the recovery after another command published and after a hand edit without a Genes record, exited 130 on Ctrl-C during its first publication, republished a deleted src-gen that held only a Genes staging folder and a version 2 manifest, refused a Haxe error and a wrong-shape manifest, and left no process or port behind after SIGTERM, Ctrl-C, and a group SIGKILL; " +
      `the largest load factor of its time limits was ${peakLoadFactor.toFixed(2)} ` +
      (STRICT_LIMITS
        ? "(CI: always 1, the strict base limits)"
        : `(1 keeps the base limits; at most ${LOAD_FACTOR_CAP})`) +
      `, and the host reported a file write after at most ${peakFileEventMs} ms`,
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
  if (fileEvents !== null) {
    fileEvents.watcher.close();
    await fs.rm(fileEvents.folder, { recursive: true, force: true });
  }
  await removeGeneratedState();
  await removeCreatedLinks(createdLinks);
}
