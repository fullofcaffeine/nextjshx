#!/usr/bin/env node

// Keeps a frozen TypeScript twin building and passing the browser tests of its
// Haxe app (lanes twin.field-ledger and twin.commerce; see docs/testing.md,
// "TypeScript twin evidence"). The D1 and D8 benchmarks compare the Haxe apps
// with these twins, so a Next update, a dependency update, or a change to the
// shared browser tests must not break a twin without notice.
//
//   node scripts/benchmarks/twins.mjs field-ledger|commerce
//
// The twins are frozen (benchmarks/freeze.json), so this script never writes
// into them. It copies the twin's files, as Git lists them, to a new folder
// outside the repository. There it installs the twin's own lockfile and runs
// the twin's type check, lint, and production build. Then it runs the browser
// tests of the Haxe app against that build: the shared Field Ledger spec
// through FIELD_LEDGER_APP_DIR, or the commerce smoke through
// COMMERCE_APP_DIR. Last, it removes the copy and requires that Git sees the
// twin folder exactly as before, ignored files included, and that each ignored
// file in it (such as one in a local node_modules or .next) has the same size
// and modification time as before.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

// The twin runs as a standalone app: no npm_* variables of the root `npm run`,
// no Git variables, and no repository folder (such as the root
// node_modules/.bin) on PATH, so a tool missing from the twin cannot come
// from the repository. The D8 fixtures use the same rule.
import { cleanEnv, ignoredListing } from "./d8-fixtures.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PLAYWRIGHT_CLI = path.join(ROOT, "node_modules/@playwright/test/cli.js");
// Runs a command up to three times, so that one network error does not fail the lane.
const RETRY = path.join(ROOT, "scripts/ci/retry.sh");

const TWINS = Object.freeze({
  "field-ledger": Object.freeze({ source: "benchmarks/field-ledger-ts" }),
  commerce: Object.freeze({ source: "benchmarks/commerce-ts" }),
});

class TwinFailure extends Error {}

function seconds(started) {
  return Math.round((Date.now() - started) / 1000);
}

function run(label, command, args, { cwd = ROOT, env = cleanEnv() } = {}) {
  const started = Date.now();
  console.log(`[twins] ${label} ...`);
  const result = spawnSync(command, args, { cwd, env, stdio: "inherit" });
  if (result.error !== undefined) {
    throw new TwinFailure(`${label}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new TwinFailure(`${label} exited ${result.status ?? result.signal}`);
  }
  console.log(`[twins] ${label}: OK (${seconds(started)} s)`);
}

function git(args) {
  const result = spawnSync("git", args, { cwd: ROOT, env: cleanEnv(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new TwinFailure(`git ${args.join(" ")} failed: ${(result.stderr ?? result.error?.message ?? "").trim()}`);
  }
  return result.stdout;
}

// Tracked and untracked files that Git does not ignore, as the working tree
// has them, so a local edit to the twin is what the lane checks.
function twinFiles(source) {
  return git(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", source])
    .split("\0")
    .filter((file) => file !== "" && fs.existsSync(path.join(ROOT, file)));
}

// What Git sees in the twin folder, ignored files and folders included.
function twinStatus(source) {
  return git(["status", "--porcelain=v1", "--ignored", "--", source]);
}

// The lines of the ignored-file listing that the run removed or added: a file
// that the run changed gives one of each.
function listingChanges(before, after) {
  const earlier = new Set(before);
  const later = new Set(after);
  return [
    ...before.filter((line) => !later.has(line)).map((line) => `before: ${line}`),
    ...after.filter((line) => !earlier.has(line)).map((line) => `after: ${line}`),
  ];
}

async function verifyTwin(name) {
  const twin = TWINS[name];
  if (twin === undefined) {
    throw new TwinFailure(`unknown twin ${name}; expected ${Object.keys(TWINS).join(" or ")}`);
  }
  const started = Date.now();
  const statusBefore = twinStatus(twin.source);
  // git status shows an ignored folder that is already there as one line, so a
  // write into a local node_modules or .next of the twin needs this listing.
  const ignoredBefore = ignoredListing(twin.source);
  // A real path, because Next resolves the project folder through symbolic
  // links (on macOS the temporary folder is under the /var link).
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `nextjshx-twin-${name}-`)));
  const app = path.join(temp, "app");
  try {
    const files = twinFiles(twin.source);
    for (const file of files) {
      const target = path.join(app, path.relative(twin.source, file));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(ROOT, file), target);
    }
    console.log(`[twins] ${name}: copied ${files.length} files of ${twin.source} to a temporary folder`);

    // --ignore-scripts as everywhere in CI; the D8 fixtures prove that the twins need no install scripts.
    // npm ci downloads from the registry, so it gets the retries of the CI downloads; each attempt starts
    // from an empty node_modules.
    run(`${name}: npm ci`, "bash", [RETRY, "npm", "ci", "--ignore-scripts"], { cwd: app });
    run(`${name}: npm run typecheck (next typegen, tsc)`, "npm", ["run", "typecheck"], { cwd: app });
    run(`${name}: npm run lint (eslint, no warnings)`, "npm", ["run", "lint"], { cwd: app });
    run(`${name}: npm run build (next build)`, "npm", ["run", "build"], { cwd: app });

    if (name === "field-ledger") {
      // The root config: one worker, zero retries, system Chrome. The twin's
      // own playwright.config.mjs would point at the twin folder, not the copy.
      run(
        `${name}: shared spec tests/e2e/todoapp-next.spec.mjs against the twin`,
        process.execPath,
        [
          PLAYWRIGHT_CLI,
          "test",
          "--config",
          path.join(ROOT, "playwright.config.mjs"),
          "--output",
          path.join(ROOT, ".nextjshx/twins/field-ledger/playwright-results"),
          "--reporter",
          "line",
        ],
        { env: cleanEnv(process.env, undefined, { FIELD_LEDGER_APP_DIR: app }) },
      );
    } else {
      run(
        `${name}: commerce browser smoke against the twin`,
        process.execPath,
        [path.join(ROOT, "scripts/examples/showcases.mjs"), "verify", "commerce"],
        { env: cleanEnv(process.env, undefined, { COMMERCE_APP_DIR: app }) },
      );
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  const statusAfter = twinStatus(twin.source);
  if (statusAfter !== statusBefore) {
    throw new TwinFailure(
      `the run changed what Git sees in the frozen ${twin.source}:\nbefore:\n${statusBefore || "(clean)\n"}after:\n${statusAfter || "(clean)\n"}`,
    );
  }
  const changes = listingChanges(ignoredBefore, ignoredListing(twin.source));
  if (changes.length > 0) {
    const more = changes.length > 20 ? `\n  and ${changes.length - 20} more lines` : "";
    throw new TwinFailure(
      `the run wrote into files that Git ignores in the frozen ${twin.source}, which git status does not show:\n  ${changes.slice(0, 20).join("\n  ")}${more}`,
    );
  }
  console.log(`[twins] OK: ${name} type-checks, lints, builds, and passes its browser tests (${seconds(started)} s)`);
}

try {
  await verifyTwin(process.argv[2]);
} catch (error) {
  console.error(`[twins] ERROR: ${error.message}`);
  process.exitCode = 1;
}
