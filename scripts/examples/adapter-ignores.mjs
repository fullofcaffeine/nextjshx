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
 * no tracked file of the example may be ignored by any rule that the
 * repository commits. A failure names the rule (`git check-ignore -v`).
 *
 * The check reads the repository as every clone and CI read it. A personal
 * rule, in `.git/info/exclude` or the global excludes file, exists in one
 * clone only, and the repository cannot change it, so it does not fail the
 * check. Git reads a CRLF line as the same pattern, and a checkout with
 * core.autocrlf=true writes one, so CRLF line endings pass too.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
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
  const result = withStdin(input, (stdin) =>
    spawnSync("git", args, { cwd, encoding: "utf8", env, maxBuffer: 1 << 24, stdio: [stdin, "pipe", "pipe"] }),
  );
  // check-ignore exits 1 when it matches no path; -n still prints every path.
  const allowed = args[0] === "check-ignore" ? [0, 1] : [0];
  if (result.error !== undefined || !allowed.includes(result.status)) {
    throw new AdapterIgnoreFailure(`git ${args[0]} failed in ${cwd}: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return result.stdout;
}

// Calls `run` with the standard input for a child process: "ignore" when there
// is no input, or else an open temporary file that holds `input`. Never a
// pipe: on macOS a child sometimes never saw the end of input that spawnSync
// wrote to a pipe, and waited forever (nxhx-s8y.1.127). A file always ends.
function withStdin(input, run) {
  if (input === undefined) return run("ignore");
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-git-input-"));
  try {
    const file = path.join(folder, "input");
    fs.writeFileSync(file, input);
    const stdin = fs.openSync(file, "r");
    try {
      return run(stdin);
    } finally {
      fs.closeSync(stdin);
    }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Throws unless `<directory>/.gitignore` ends with the exact block for
 * `adapters` (the example's owned adapter paths, in manifest order) and Git
 * agrees that the block ignores each adapter and no tracked file.
 */
export function checkAdapterIgnores(directory, adapters) {
  // The repository-relative path of the example's .gitignore, as Git names it.
  const source = `${git(["rev-parse", "--show-prefix"], directory).trim()}.gitignore`;
  const text = fs.readFileSync(path.join(directory, ".gitignore"), "utf8").replace(/\r\n/g, "\n");
  const block = adapterIgnoreBlock(adapters);
  const headers = text.split("\n").filter((line) => line === ADAPTER_BLOCK_HEADER[0]).length;
  if (headers !== 1 || !text.endsWith(block)) {
    throw new AdapterIgnoreFailure(`${source} must end with the exact list of its generated adapters:\n${block}`);
  }

  const matches = matchingRules(directory, adapters);
  for (const adapter of adapters) {
    const match = matches.get(adapter);
    if (match?.source !== source || match.pattern !== adapterIgnoreLine(adapter)) {
      throw new AdapterIgnoreFailure(
        `${source} does not ignore ${adapter} with its own line (Git matched ${match?.rule ?? "no rule"})`,
      );
    }
  }

  // Only the .gitignore files: --exclude-standard would also read the
  // personal rules (see the top of this file).
  const hidden = git(["ls-files", "-z", "--cached", "--ignored", "--exclude-per-directory=.gitignore", "--", "."], directory)
    .split("\0")
    .filter(Boolean);
  if (hidden.length > 0) {
    const rules = matchingRules(directory, hidden);
    const prefix = source.slice(0, -".gitignore".length);
    const lines = hidden.map((file) => {
      const adapter = adapters.includes(file)
        ? ` (a generated adapter; stop tracking it: git rm --cached ${prefix}${file})`
        : "";
      return `  ${file}: ignored by ${rules.get(file)?.rule ?? "no named rule"}${adapter}`;
    });
    throw new AdapterIgnoreFailure(
      `an ignore rule matches tracked files beside ${source}. A handwritten file must stay visible, ` +
        `and an example does not commit its adapters:\n${lines.join("\n")}`,
    );
  }
}

/**
 * Maps each path (relative to `directory`) that an ignore rule matches to that
 * rule, a `!` rule included. --no-index also reports a tracked path. -z -v -n
 * prints four fields per path: source, line number, pattern, path. An
 * unmatched path has empty first three fields.
 */
function matchingRules(directory, files) {
  const fields = git(
    ["check-ignore", "--no-index", "-z", "-v", "-n", "--stdin"],
    directory,
    `${files.join("\0")}\0`,
  ).split("\0");
  const matches = new Map();
  for (let index = 0; index + 3 < fields.length; index += 4) {
    const [source, line, pattern, file] = fields.slice(index, index + 4);
    if (pattern !== "") matches.set(file, { source, pattern, rule: `${source}:${line}: ${pattern}` });
  }
  return matches;
}
