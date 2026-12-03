#!/usr/bin/env node
/**
 * Checks that the frozen DX benchmark inputs have not changed.
 *
 * Why: the no-gaming rule in docs/vision.md freezes the TypeScript twins, the
 * D4 mistake catalogue and its harness, and the D1 counting script before any
 * NextJsHx feature is measured. A later change needs design-reviewer sign-off.
 * What: benchmarks/freeze.json lists the frozen paths of each measure and the
 * SHA-256 of each file under them. `check` fails, and names the file, when a listed file is
 * missing or changed, or when a frozen folder holds a file that the manifest
 * does not list. It also fails when docs/dx-benchmark.md does not record the
 * manifest's own SHA-256, because that record is where the sign-off goes.
 * `update` rewrites the manifest from the working tree, after sign-off.
 * How: `npm run benchmark:freeze:check` and `npm run benchmark:freeze:update`.
 * docs/dx-benchmark.md#freeze explains the process.
 *
 * Files are listed with Git, tracked and untracked but not ignored, like the
 * D4 runner's copy of an app. A path that ends in `/` is a frozen folder.
 */

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const MANIFEST = "benchmarks/freeze.json";
export const RECORD = "docs/dx-benchmark.md";

export class FreezeFailure extends Error {}

const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Git finds the repository from `root`: a hook's GIT_DIR or GIT_INDEX_FILE must
// not point it at another repository or index.
function git(args, root) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", env, maxBuffer: 1 << 26 });
  if (result.error !== undefined || result.status !== 0) {
    throw new FreezeFailure(`git ${args[0]} failed: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return result.stdout;
}

function readText(root, file) {
  try {
    return fs.readFileSync(path.join(root, file), "utf8");
  } catch (error) {
    throw new FreezeFailure(`cannot read ${file}: ${error.message}`);
  }
}

function readManifest(root) {
  let manifest;
  try {
    manifest = JSON.parse(readText(root, MANIFEST));
  } catch (error) {
    if (error instanceof FreezeFailure) throw error;
    throw new FreezeFailure(`invalid JSON in ${MANIFEST}: ${error.message}`);
  }
  // `frozen` maps each measure (D1, D4) to its frozen paths; a path may serve both.
  const { frozen, files = [] } = manifest;
  const lists = frozen !== null && typeof frozen === "object" && !Array.isArray(frozen) ? Object.values(frozen) : [];
  const valid = (list) => Array.isArray(list) && list.length > 0 && list.every((entry) => typeof entry === "string" && entry !== "");
  if (lists.length === 0 || !lists.every(valid)) {
    throw new FreezeFailure(`${MANIFEST} "frozen" must map each measure to a list of frozen paths`);
  }
  // `files` is a list of { path, sha256 } entries. A path is never a JSON key
  // next to its hash, because a secret scanner reads such a pair as a key.
  const entry = (item) => typeof item?.path === "string" && /^[0-9a-f]{64}$/.test(item?.sha256 ?? "");
  if (!Array.isArray(files) || !files.every(entry) || new Set(files.map((item) => item.path)).size !== files.length) {
    throw new FreezeFailure(`${MANIFEST} "files" must list each frozen file once, as { "path", "sha256" }`);
  }
  return { raw: manifest, paths: [...new Set(lists.flat())].sort(compareText), files };
}

const covers = (frozen, file) => (frozen.endsWith("/") ? file.startsWith(frozen) : file === frozen);

/** Returns a { path, sha256 } entry for every file under the frozen paths, sorted by path. */
export function hashFrozenFiles(paths, root = ROOT) {
  const listed = git(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...paths], root);
  return [...new Set(listed.split("\0").filter((file) => file !== ""))]
    .filter((file) => fs.existsSync(path.join(root, file)))
    .sort(compareText)
    .map((file) => ({ path: file, sha256: sha256(fs.readFileSync(path.join(root, file))) }));
}

/** Lists each difference between the manifest and the working tree. */
export function findFreezeProblems(root = ROOT) {
  const manifest = readManifest(root);
  const recorded = new Map(manifest.files.map((item) => [item.path, item.sha256]));
  const problems = [];
  const outside = [...recorded.keys()].filter((file) => !manifest.paths.some((frozen) => covers(frozen, file)));
  for (const file of outside) problems.push(`listed, but under no frozen path: ${file}`);
  const actual = new Map(hashFrozenFiles(manifest.paths, root).map((item) => [item.path, item.sha256]));
  for (const [file, hash] of recorded) {
    if (!actual.has(file)) problems.push(`missing: ${file}`);
    else if (actual.get(file) !== hash) problems.push(`changed: ${file}`);
  }
  for (const file of actual.keys()) {
    if (!recorded.has(file)) problems.push(`not listed: ${file}`);
  }
  if (problems.length === 0) {
    const digest = sha256(readText(root, MANIFEST));
    if (!readText(root, RECORD).includes(digest)) {
      problems.push(`not recorded: ${RECORD} does not record the SHA-256 of ${MANIFEST} (${digest})`);
    }
  }
  return problems;
}

/**
 * Rewrites the manifest from the working tree, with today's UTC date and the
 * checked-out commit. Returns null, and writes nothing, when no file changed.
 */
export function updateManifest(
  root = ROOT,
  { date = new Date().toISOString().slice(0, 10), madeFrom = git(["rev-parse", "HEAD"], root).trim() } = {},
) {
  const manifest = readManifest(root);
  const files = hashFrozenFiles(manifest.paths, root);
  const empty = manifest.paths.filter((frozen) => !files.some((item) => covers(frozen, item.path)));
  if (empty.length > 0) {
    throw new FreezeFailure(`${MANIFEST} names frozen paths that hold no file: ${empty.join(", ")}`);
  }
  if (JSON.stringify(files) === JSON.stringify(manifest.files)) return null;
  const next = { ...manifest.raw, date, madeFrom, files };
  const text = `${JSON.stringify(next, null, 2)}\n`;
  fs.writeFileSync(path.join(root, MANIFEST), text);
  return { files: files.length, digest: sha256(text) };
}

const SIGN_OFF =
  "These files are frozen benchmark inputs. A change needs design-reviewer sign-off first " +
  "(the no-gaming rule in docs/vision.md, and ruling 7 of docs/dx-mistake-catalogue.md). " +
  "With that sign-off, run `npm run benchmark:freeze:update`, record the new manifest SHA-256 " +
  `and the sign-off in ${RECORD}#freeze, and commit both with the change. Without it, undo the change.`;

function main(args) {
  const [command, ...rest] = args;
  if (rest.length > 0 || (command !== "check" && command !== "update")) {
    throw new FreezeFailure("usage: freeze.mjs check | update");
  }
  if (command === "update") {
    const result = updateManifest();
    if (result === null) {
      console.log(`benchmark-freeze: ${MANIFEST} is up to date; nothing written`);
      return 0;
    }
    console.log(`benchmark-freeze: wrote ${MANIFEST} with ${result.files} files; its SHA-256 is ${result.digest}`);
    console.log(`benchmark-freeze: record that SHA-256 and the design-reviewer sign-off in ${RECORD}#freeze`);
    return 0;
  }
  const problems = findFreezeProblems();
  if (problems.length === 0) {
    const count = readManifest(ROOT).files.length;
    console.log(`benchmark-freeze: OK: ${count} frozen files match ${MANIFEST}`);
    return 0;
  }
  console.error(`benchmark-freeze: FAIL: the frozen benchmark inputs differ from ${MANIFEST}:`);
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(SIGN_OFF);
  return 1;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof FreezeFailure)) throw error;
    console.error(`benchmark-freeze: FAIL: ${error.message}`);
    process.exitCode = 1;
  }
}
