/**
 * Keeps the list of generated adapters in an example's `.gitignore` exact.
 *
 * Why: `nextjshx dev`, `generate`, and `typecheck` write small adapters
 * beside the native routes, for example `app/page.tsx`. The test lanes remove
 * them, but a manual `nextjshx dev` leaves them as untracked files. No fixed
 * pattern can ignore them safely: `app/page.tsx` is an adapter in one example
 * and a handwritten page in another, and adapter paths follow the Haxe plan.
 * What: each example's `.gitignore` ends with a block that names every
 * adapter as one anchored path, with glob characters escaped, so each line
 * matches exactly one file. The example's test script owns the adapter list
 * and checks it against the ownership manifest after a real generation. This
 * check keeps the block equal to that list.
 * How: the check compares the block with the list. Then it asks Git, which
 * owns the pattern rules: every adapter must be ignored by its own line, and
 * no tracked file of the example may be ignored by any rule.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

export const ADAPTER_BLOCK_HEADER = [
  "# Adapters that NextJsHx generates beside the native routes. Each line",
  "# names one generated file, so no line can hide a handwritten file. The",
  "# example test keeps this list equal to the ownership manifest.",
];

export class AdapterIgnoreFailure extends Error {}

/**
 * The `.gitignore` line for one project-relative adapter path. The leading
 * `/` anchors it to the example folder. A backslash makes `[`, `]`, `*`, `?`,
 * and `\` literal, so `app/todos/[id]/page.tsx` cannot also match
 * `app/todos/i/page.tsx`.
 */
export function adapterIgnoreLine(relative) {
  if (
    relative !== path.posix.normalize(relative) ||
    relative.startsWith("/") ||
    relative.startsWith("../") ||
    /\s$|[\r\n]/.test(relative)
  ) {
    throw new AdapterIgnoreFailure(`adapter path cannot become an exact ignore line: ${JSON.stringify(relative)}`);
  }
  return `/${relative.replace(/[\\*?[\]]/g, "\\$&")}`;
}

/** The block that must end the example's `.gitignore`. */
export function adapterIgnoreBlock(adapters) {
  return [...ADAPTER_BLOCK_HEADER, ...adapters.map(adapterIgnoreLine)].join("\n") + "\n";
}

// Git finds the repository from `cwd`: a hook's GIT_DIR or GIT_INDEX_FILE must
// not point it at another repository or index.
function git(args, cwd, input = undefined) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env, input, maxBuffer: 1 << 24 });
  // check-ignore exits 1 when it matches no path; -n still prints every path.
  const allowed = args[0] === "check-ignore" ? [0, 1] : [0];
  if (result.error !== undefined || !allowed.includes(result.status)) {
    throw new AdapterIgnoreFailure(`git ${args[0]} failed in ${cwd}: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return result.stdout;
}

/**
 * Throws unless `<directory>/.gitignore` ends with the exact block for
 * `adapters` (the example's owned adapter paths, in manifest order) and Git
 * agrees that the block ignores each adapter and no tracked file.
 */
export function checkAdapterIgnores(directory, adapters) {
  // The repository-relative path of the example's .gitignore, as Git names it.
  const source = `${git(["rev-parse", "--show-prefix"], directory).trim()}.gitignore`;
  const text = fs.readFileSync(path.join(directory, ".gitignore"), "utf8");
  const block = adapterIgnoreBlock(adapters);
  const headers = text.split("\n").filter((line) => line === ADAPTER_BLOCK_HEADER[0]).length;
  if (headers !== 1 || !text.endsWith(block)) {
    throw new AdapterIgnoreFailure(`${source} must end with the exact list of its generated adapters:\n${block}`);
  }

  // -z -v -n prints four fields per path: source, line number, pattern, path.
  // An unmatched path has empty first three fields.
  const fields = git(
    ["check-ignore", "--no-index", "-z", "-v", "-n", "--stdin"],
    directory,
    `${adapters.join("\0")}\0`,
  ).split("\0");
  const matches = new Map();
  for (let index = 0; index + 3 < fields.length; index += 4) {
    matches.set(fields[index + 3], { source: fields[index], pattern: fields[index + 2] });
  }
  for (const adapter of adapters) {
    const match = matches.get(adapter);
    if (match?.source !== source || match.pattern !== adapterIgnoreLine(adapter)) {
      const found = match?.pattern ? `${match.source}: ${match.pattern}` : "no rule";
      throw new AdapterIgnoreFailure(`${source} does not ignore ${adapter} with its own line (Git matched ${found})`);
    }
  }

  const hidden = git(["ls-files", "-z", "--cached", "--ignored", "--exclude-standard", "--", "."], directory)
    .split("\0")
    .filter(Boolean);
  if (hidden.length > 0) {
    throw new AdapterIgnoreFailure(
      `an ignore rule matches tracked files beside ${source}; a handwritten file must stay visible: ${hidden.join(", ")}`,
    );
  }
}
