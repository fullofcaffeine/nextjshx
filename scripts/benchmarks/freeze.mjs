#!/usr/bin/env node
/**
 * Checks that the frozen DX benchmark inputs have not changed.
 *
 * Why: the no-gaming rule in docs/vision.md freezes the TypeScript twins, the
 * D4 mistake catalogue and its harness, and the D1 counting script before any
 * NextJsHx feature is measured. A later change needs design-reviewer sign-off.
 * What: benchmarks/freeze.json lists the frozen paths of each measure and the
 * SHA-256 of each file under them. `check` fails, and names the file, when a
 * listed file is missing or changed, when a frozen folder holds a file that
 * the manifest does not list, or when a rule from outside the frozen files
 * hides a file in a frozen folder (OS metadata files such as .DS_Store are
 * exempt). It also fails unless the last row of the Freeze table in
 * docs/dx-benchmark.md is for the manifest's own SHA-256 and has a sign-off:
 * `Verdict: approved <commit> by <reviewer>`, where <commit> holds this exact
 * manifest. The pre-commit hook sets NEXTJSHX_FREEZE_ALLOW_PENDING=1, so a
 * commit may carry `pending review` until the verdict; CI does not set it, and
 * pre-push unsets it. `update` rewrites the manifest from the working tree.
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
export const ALLOW_PENDING = "NEXTJSHX_FREEZE_ALLOW_PENDING";
export const PENDING = "pending review";
const VERDICT = /^Verdict: approved ([0-9a-f]{7,40}) by (\S+)$/;
// Finder and Windows Explorer write these files into any folder that they show.
const OS_METADATA = new Set([".DS_Store", "Thumbs.db"]);

export class FreezeFailure extends Error {}

const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Git finds the repository from `root`: a hook's GIT_DIR or GIT_INDEX_FILE must
// not point it at another repository or index.
function runGit(args, root, input = undefined) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  return spawnSync("git", args, { cwd: root, encoding: "utf8", env, input, maxBuffer: 1 << 26 });
}

function git(args, root) {
  const result = runGit(args, root);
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

/**
 * Lists the ignored entries in frozen folders that no frozen `.gitignore`
 * ignores. An ignored file is invisible to the listing above, but a tool can
 * still read it from disk: the D4 runner loads every folder in
 * benchmarks/dx-mistakes/. A twin's own `.gitignore` is frozen, so the build
 * and install output that it ignores is safe. A rule from anywhere else
 * (.git/info/exclude, the root .gitignore, a global excludes file) is not.
 *
 * OS metadata files are exempt, but only as files: the runner copies a twin
 * through Git, the counter lists files through Git, and in
 * benchmarks/dx-mistakes/ the runner reads only folders and the files that it
 * names. A folder with such a name could be a mistake folder, so it still fails.
 */
function findHiddenFiles(paths, frozenFiles, root) {
  const folders = paths.filter((frozen) => frozen.endsWith("/"));
  if (folders.length === 0) return [];
  const listed = git(["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--", ...folders], root);
  const entries = listed.split("\0").filter((entry) => entry !== "");
  // Git lists an untracked folder that holds only ignored entries, and then
  // each entry: the entries are judged, not the folder. A folder ends in `/`.
  const ignored = entries.filter((entry) =>
    entry.endsWith("/")
      ? !entries.some((other) => other !== entry && other.startsWith(entry))
      : !OS_METADATA.has(path.posix.basename(entry)),
  );
  if (ignored.length === 0) return [];
  // -z -v --non-matching prints four fields per path: source, line, pattern, path.
  const result = runGit(["check-ignore", "-z", "-v", "--non-matching", "--stdin"], root, `${ignored.join("\0")}\0`);
  if (result.error !== undefined || (result.status !== 0 && result.status !== 1)) {
    throw new FreezeFailure(`git check-ignore failed: ${result.error?.message ?? result.stderr.trim()}`);
  }
  const fields = result.stdout.split("\0");
  const hidden = [];
  for (let index = 0; index + 3 < fields.length; index += 4) {
    const [source, line, , entry] = fields.slice(index, index + 4);
    if (!(source.endsWith(".gitignore") && frozenFiles.has(source))) {
      hidden.push(`hidden: ${entry} (ignored by ${source === "" ? "no named rule" : `${source}:${line}`}, outside the frozen files)`);
    }
  }
  return hidden.sort(compareText);
}

/** Returns the rows of the Freeze table, in order, as { digest, signOff }. */
function freezeRows(record) {
  const lines = record.split("\n");
  const start = lines.indexOf("## Freeze");
  if (start === -1) return [];
  const rows = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    // | date | `manifest SHA-256` | made from | change | sign-off |
    const cells = line.split("|").map((cell) => cell.trim());
    const digest = /^`([0-9a-f]{64})`$/.exec(cells[2] ?? "");
    if (cells.length === 7 && cells[0] === "" && cells[6] === "" && digest !== null) {
      rows.push({ digest: digest[1], signOff: cells[5] });
    }
  }
  return rows;
}

/**
 * Returns the sign-off cell of the last row of the Freeze table when that row
 * is for `digest`, or null. An earlier row cannot sign off: restoring its
 * files and manifest is a rollback, and a rollback needs a row of its own.
 */
export function signOffCell(record, digest) {
  const last = freezeRows(record).at(-1);
  return last?.digest === digest ? last.signOff : null;
}

function signOffProblem(root, digest, allowPending) {
  const rows = freezeRows(readText(root, RECORD));
  if (!rows.some((row) => row.digest === digest)) {
    return `not recorded: the Freeze table in ${RECORD} has no row for the SHA-256 of ${MANIFEST} (${digest})`;
  }
  const last = rows.at(-1);
  if (last.digest !== digest) {
    return `not current: the row for ${digest} is not the last row of the Freeze table in ${RECORD}; the last row is for ${last.digest}`;
  }
  const cell = last.signOff;
  const verdict = VERDICT.exec(cell);
  if (verdict !== null) {
    // The approved commit must exist here: a squash or a rebase gives it a new
    // hash, and a shallow clone does not have it.
    if (runGit(["cat-file", "-e", `${verdict[1]}^{commit}`], root).status !== 0) {
      return `not approved: the verdict names ${verdict[1]}: commit not found (merge freeze branches with --no-ff, and use a full clone)`;
    }
    // The approved commit must hold this exact manifest.
    const approved = runGit(["cat-file", "blob", `${verdict[1]}:${MANIFEST}`], root);
    if (approved.status === 0 && sha256(approved.stdout) === digest) return null;
    return `not approved: the verdict names ${verdict[1]}, but ${MANIFEST} at that commit is not this manifest (${digest})`;
  }
  if (cell === PENDING) {
    if (allowPending) return null;
    return `pending review: the row for ${digest} in ${RECORD} has no verdict yet; CI and pre-push need "Verdict: approved <commit> by <reviewer>"`;
  }
  return `not signed off: the row for ${digest} in ${RECORD} must say "${PENDING}" or "Verdict: approved <commit> by <reviewer>", not ${JSON.stringify(cell)}`;
}

/**
 * Lists each difference between the manifest and the working tree, then a
 * missing sign-off. With `allowPending`, a `pending review` row passes.
 */
export function findFreezeProblems(root = ROOT, { allowPending = false } = {}) {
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
  problems.push(...findHiddenFiles(manifest.paths, recorded, root));
  if (problems.length === 0) {
    const problem = signOffProblem(root, sha256(readText(root, MANIFEST)), allowPending);
    if (problem !== null) problems.push(problem);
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
  "These files are frozen benchmark inputs. A change needs design-reviewer sign-off " +
  "(the no-gaming rule in docs/vision.md, and ruling 7 of docs/dx-mistake-catalogue.md). " +
  "Run `npm run benchmark:freeze:update`, add a row for the new manifest SHA-256 with " +
  `"${PENDING}" to the end of the Freeze table in ${RECORD}, and commit it with the change. After the design ` +
  'reviewer approves that commit, put "Verdict: approved <commit> by <reviewer>" in the row in a ' +
  "second commit, and push both: CI and pre-push accept only the verdict. Without sign-off, undo the change.";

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
    console.log(`benchmark-freeze: add a row for it with "${PENDING}" to the end of the Freeze table in ${RECORD}`);
    return 0;
  }
  const allowPending = process.env[ALLOW_PENDING] === "1";
  const problems = findFreezeProblems(ROOT, { allowPending });
  if (problems.length === 0) {
    const count = readManifest(ROOT).files.length;
    const cell = signOffCell(readText(ROOT, RECORD), sha256(readText(ROOT, MANIFEST)));
    console.log(`benchmark-freeze: OK: ${count} frozen files match ${MANIFEST}; sign-off: ${cell}`);
    return 0;
  }
  console.error(`benchmark-freeze: FAIL${allowPending ? "" : " (strict: CI and pre-push)"}: the frozen benchmark inputs do not match ${MANIFEST} and its sign-off:`);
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
