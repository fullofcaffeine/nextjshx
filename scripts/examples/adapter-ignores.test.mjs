/**
 * Tests the check that keeps the adapter list in an example's `.gitignore`
 * exact (adapter-ignores.mjs). Each test builds a small Git repository in a
 * temporary folder, with one example in `examples/demo`, and asks Git for the
 * answer, as the check does.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import {
  ADAPTER_BLOCK_HEADER,
  AdapterIgnoreFailure,
  adapterIgnoreBlock,
  adapterIgnoreLine,
  checkAdapterIgnores,
} from "./adapter-ignores.mjs";

const ADAPTERS = ["app/page.tsx", "app/todos/[id]/page.tsx"];
const BLOCK = adapterIgnoreBlock(ADAPTERS);

// The fixture's own Git commands do not read the user's Git configuration,
// and a hook's GIT_DIR cannot point them at another repository.
function git(cwd, ...args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1" },
  });
  assert.equal(result.status, 0, `git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout;
}

function write(root, relative, text) {
  fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
  fs.writeFileSync(path.join(root, relative), text, "utf8");
}

/**
 * Creates the repository and returns the example folder. Git tracks the
 * example's `.gitignore`, its handwritten files, and `files`. The adapters
 * are then written to disk, as a manual `nextjshx dev` leaves them.
 */
function example(t, { gitignore = `node_modules/\n${BLOCK}`, files = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-adapter-ignores-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q");
  write(root, "examples/demo/.gitignore", gitignore);
  write(root, "examples/demo/app/layout.tsx", "export default function Layout() { return null; }\n");
  for (const [relative, text] of Object.entries(files)) write(root, relative, text);
  git(root, "add", "--", ".");
  for (const adapter of ADAPTERS) write(root, `examples/demo/${adapter}`, "// generated\n");
  return { root, directory: path.join(root, "examples/demo") };
}

const fails = (directory, message) =>
  assert.throws(
    () => checkAdapterIgnores(directory, ADAPTERS),
    (error) => error instanceof AdapterIgnoreFailure && message.test(error.message),
  );

test("each adapter line is anchored and matches one literal path", () => {
  assert.equal(adapterIgnoreLine("app/todos/[id]/page.tsx"), "/app/todos/\\[id\\]/page.tsx");
  assert.equal(adapterIgnoreLine("app/a*b?.tsx"), "/app/a\\*b\\?.tsx");
  for (const bad of ["/app/page.tsx", "../page.tsx", "app/./page.tsx", "app/page.tsx ", "app/\npage.tsx"]) {
    assert.throws(() => adapterIgnoreLine(bad), AdapterIgnoreFailure, bad);
  }
});

test("the exact block passes, and Git ignores each adapter by its own line", (t) => {
  const { root, directory } = example(t);
  checkAdapterIgnores(directory, ADAPTERS);
  // An independent look at Git: no adapter is left as an untracked file.
  assert.equal(git(root, "ls-files", "--others", "--exclude-standard"), "");
});

test("CRLF line endings pass, because Git reads each line the same way", (t) => {
  // A checkout with core.autocrlf=true writes the .gitignore like this.
  const { root, directory } = example(t, { gitignore: `node_modules/\n${BLOCK}`.replace(/\n/g, "\r\n") });
  checkAdapterIgnores(directory, ADAPTERS);
  assert.equal(git(root, "ls-files", "--others", "--exclude-standard"), "");
});

test("text after the block fails", (t) => {
  const { directory } = example(t, { gitignore: `${BLOCK}/notes.md\n` });
  fails(directory, /examples\/demo\/\.gitignore must end with the exact list of its generated adapters/);
});

test("a second block header fails", (t) => {
  const { directory } = example(t, { gitignore: `${ADAPTER_BLOCK_HEADER.join("\n")}\n/old/page.tsx\n${BLOCK}` });
  fails(directory, /must end with the exact list of its generated adapters/);
});

test("a nested negation that keeps an adapter visible fails and names its rule", (t) => {
  const { directory } = example(t, { files: { "examples/demo/app/.gitignore": "!page.tsx\n" } });
  fails(
    directory,
    /does not ignore app\/page\.tsx with its own line \(Git matched examples\/demo\/app\/\.gitignore:1: !page\.tsx\)/,
  );
});

test("a force-added adapter fails and names the line that ignores it", (t) => {
  const { root, directory } = example(t);
  git(root, "add", "--force", "--", "examples/demo/app/page.tsx");
  fails(
    directory,
    /\n  app\/page\.tsx: ignored by examples\/demo\/\.gitignore:5: \/app\/page\.tsx \(a generated adapter; stop tracking it: git rm --cached examples\/demo\/app\/page\.tsx\)$/,
  );
});

test("a committed rule that hides a tracked handwritten file fails and names the rule", (t) => {
  const { root, directory } = example(t);
  // Git still tracks layout.tsx, but it would not show a new file like it.
  write(root, ".gitignore", "# Build output\nlayout.tsx\n");
  fails(directory, /A handwritten file must stay visible.*\n  app\/layout\.tsx: ignored by \.gitignore:2: layout\.tsx$/s);
});

test("a personal rule in .git/info/exclude does not fail the check", (t) => {
  // Only this clone reads .git/info/exclude, and the repository cannot change
  // it. The global excludes file (core.excludesFile) is personal in the same way.
  const { root, directory } = example(t);
  write(root, ".git/info/exclude", "layout.tsx\n");
  checkAdapterIgnores(directory, ADAPTERS);
  // The control: in this clone, Git does apply the personal rule.
  assert.equal(git(root, "check-ignore", "--no-index", "examples/demo/app/layout.tsx").trim(), "examples/demo/app/layout.tsx");
});
