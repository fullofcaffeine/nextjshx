import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  CliDiagnosticError,
  type ProcessRequest,
  type ProcessResult,
  discoverNextProject,
  ensureCompilerToolchain,
  readNextJsHxConfig,
  runCli,
  runGenerateCommand,
  runInitCommand,
  runProcess,
} from "../src/index.js";
import {
  GENES_TS_IDENTITY,
  NEXT_VERSION,
  REACT_VERSION,
} from "../src/toolchain-identities.js";
import { installFakeReactLint } from "./support/react-lint-packages.js";

const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);

function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function fixtureRoot(options: { readonly nativePage?: boolean } = {}): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nextjshx-init-"));
  mkdirSync(path.join(root, "src/app"), { recursive: true });
  writeJson(path.join(root, "package.json"), {
    name: "init-fixture",
    private: true,
    packageManager: "npm@10.8.2",
    scripts: {},
    dependencies: {
      next: NEXT_VERSION,
      react: REACT_VERSION,
      "react-dom": REACT_VERSION,
    },
    devDependencies: { typescript: "6.0.2" },
  });
  writeJson(path.join(root, "package-lock.json"), {
    name: "init-fixture",
    lockfileVersion: 3,
  });
  writeJson(path.join(root, "tsconfig.json"), {
    compilerOptions: { strict: true },
  });
  writeJson(path.join(root, "node_modules/next/package.json"), {
    name: "next",
    version: NEXT_VERSION,
  });
  writeJson(path.join(root, "node_modules/typescript/package.json"), {
    name: "typescript",
    version: "6.0.2",
  });
  installFakeReactLint(root);
  if (options.nativePage === true) {
    writeFileSync(
      path.join(root, "src/app/page.tsx"),
      "export default function NativePage() { return null; }\n",
      "utf8",
    );
  }
  return root;
}

// The config that setup writes, with another folder for the Genes output.
function writeAppConfig(root: string, generatedRoot: string): void {
  writeJson(path.join(root, "nextjshx.config.json"), {
    $schema: "https://nextjshx.dev/schemas/config-v2.json",
    schemaVersion: 2,
    appRoot: "src/app",
    haxe: { sourceRoots: ["haxe"], generatedRoot },
    next: { package: "next", typedRoutes: false },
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
  });
}

// What git answers outside a repository. A test with `git: "outside"` gets
// this answer without starting git, so it does not depend on git or on the
// folder that holds the temporary fixture.
const OUTSIDE_GIT: ProcessResult = Object.freeze({
  exitCode: 128,
  stdout: "",
  stderr: "fatal: not a git repository (or any of the parent directories): .git\n",
});

// Setup asks Git whether .gitignore ignores its paths. `real` starts the
// real git, for a fixture in a real repository.
function runtime(
  requests: ProcessRequest[],
  git: "outside" | "real" = "outside",
) {
  return {
    haxeCommand: { command: "fake-haxe", argsPrefix: [] },
    uuid: () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    processRunner: (request: ProcessRequest): ProcessResult => {
      requests.push(request);
      if (request.source === "git") {
        return git === "real" ? runProcess(request) : OUTSIDE_GIT;
      }
      return Object.freeze({
        exitCode: 0,
        stdout: request.args.includes("--version") ? "4.3.7\n" : "",
        stderr: "",
      });
    },
  };
}

// The end of each .gitignore reason outside a Git repository, where setup
// cannot ask Git.
const LINES_ONLY =
  "the app folder is not in a Git repository, so setup read only the lines that name each path";

// A Node script for a process that reads its input and never exits, like a
// process that never sees the end of its input.
const NEVER_EXITS = "process.stdin.resume(); setInterval(() => {}, 1000)";

// The fixture's own Git commands read no user or system configuration, and
// a hook's GIT_DIR cannot point them at another repository.
function git(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
  );
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1" },
  });
  assert.equal(
    result.status,
    0,
    `git ${args.join(" ")} failed: ${result.stderr}`,
  );
  return result.stdout;
}

// The independent answer to "does Git ignore this path?": create the real
// file, or a file in the real folder, as `next dev` or `nextjshx dev` does,
// and ask whether Git lists it as an untracked file. Like setup, it reads only
// the .gitignore files, not .git/info/exclude.
function gitShows(root: string, entry: string): boolean {
  const file = entry.endsWith("/") ? `${entry}oracle-file` : entry;
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), "", "utf8");
  const listed = git(
    root,
    "ls-files",
    "-z",
    "--others",
    "--exclude-per-directory=.gitignore",
    "--",
    file,
  );
  return listed !== "";
}

function gitignoreReason(result: {
  readonly files: readonly { readonly path: string; readonly reason: string }[];
}): string | undefined {
  return result.files.find((file) => file.path === ".gitignore")?.reason;
}

function projectBytes(
  root: string,
  files: readonly string[],
): Map<string, string> {
  return new Map(
    files.map((file) => [file, readFileSync(path.join(root, file), "utf8")]),
  );
}

test("init creates a byte-stable new-app baseline without changing the lockfile", () => {
  const root = fixtureRoot();
  const requests: ProcessRequest[] = [];
  try {
    const lockBefore = readFileSync(
      path.join(root, "package-lock.json"),
      "utf8",
    );
    chmodSync(path.join(root, "package.json"), 0o640);
    const first = runInitCommand({ start: root, runtime: runtime(requests) });
    assert.equal(first.action, "initialized");
    assert.equal(first.typedRoutes, "disabled");
    assert.deepEqual(
      first.scripts.map((script) => [script.name, script.action]),
      [
        ["dev", "added"],
        ["generate", "added"],
        ["typecheck", "added"],
      ],
    );
    const created = [
      ".gitignore",
      "haxe/nextjshx_app/HomePage.hx",
      ".nextjshx/toolchain/nextjshx.hxml",
      ".nextjshx/toolchain/nextjshx.session.hxml",
      ".nextjshx/toolchain/src/nextjshx_toolchain/Main.hx",
      ".nextjshx/toolchain/src/nextjshx_toolchain/AdapterPlan.hx",
      ".nextjshx/toolchain/manifest.json",
      "nextjshx.config.json",
      "package.json",
    ];
    // The same block that the maintained examples commit.
    // `.genes/` holds the locks of the genes-ts dev session, which the first
    // `dev` creates. Next writes `next-env.d.ts` and says to ignore it.
    assert.equal(
      readFileSync(path.join(root, ".gitignore"), "utf8"),
      [
        "# NextJsHx generated and transactional output",
        ".next/",
        ".nextjshx/",
        "src-gen/",
        "# Locks and recovery records of the genes-ts dev session",
        ".genes/",
        "# Written by Next for TypeScript",
        "next-env.d.ts",
        "",
      ].join("\n"),
    );
    const beforeRepeat = projectBytes(root, created);
    const second = runInitCommand({ start: root, runtime: runtime(requests) });
    assert.equal(second.action, "unchanged");
    assert.deepEqual(projectBytes(root, created), beforeRepeat);
    assert.equal(
      readFileSync(path.join(root, "package-lock.json"), "utf8"),
      lockBefore,
    );
    assert.equal(statSync(path.join(root, "package.json")).mode & 0o777, 0o640);
    const hxml = readFileSync(
      path.join(root, ".nextjshx/toolchain/nextjshx.hxml"),
      "utf8",
    );
    const sessionHxml = readFileSync(
      path.join(root, ".nextjshx/toolchain/nextjshx.session.hxml"),
      "utf8",
    );
    assert.match(
      hxml,
      /^\.nextjshx\/toolchain\/nextjshx\.session\.hxml$/mu,
    );
    assert.match(hxml, /^-js src-gen\/index\.tsx$/mu);
    assert.doesNotMatch(sessionHxml, /^(?:-js|--js)(?:\s|$)/mu);
    assert.match(
      sessionHxml,
      /--macro nextjshx_toolchain\.AdapterPlan\.install\(\)/,
    );
    assert.match(sessionHxml, /^-D genes\.ts$/mu);
    assert.match(sessionHxml, /^-D nextjshx_genes_compiler_data$/mu);
    assert.match(sessionHxml, /^-D genes\.ts\.no_extension$/mu);
    assert.match(sessionHxml, /^-D genes\.ts\.jsx_import_source=react$/mu);
    assert.match(sessionHxml, /^-D nextjshx\.app-root=src\/app$/mu);
    assert.match(sessionHxml, /^-D nextjshx\.generated-root=src-gen$/mu);
    assert.equal(existsSync(path.join(root, "nextjshx.hxml")), false);
    assert.equal(existsSync(path.join(root, "haxe/NextJsHxMain.hx")), false);
    assert.equal(
      existsSync(path.join(root, "haxe/nextjshx_app/AdapterPlan.hx")),
      false,
    );
    assert.match(
      readFileSync(path.join(root, "haxe/nextjshx_app/HomePage.hx"), "utf8"),
      /@:next\.page\(""\)/,
    );
    assert.match(
      readFileSync(path.join(root, "haxe/nextjshx_app/HomePage.hx"), "utf8"),
      /\nfunction render\(_:/,
    );
    assert.doesNotMatch(
      readFileSync(path.join(root, "haxe/nextjshx_app/HomePage.hx"), "utf8"),
      /\bclass HomePage\b/,
    );
    assert.equal(
      readNextJsHxConfig(path.join(root, "nextjshx.config.json")).appRoot,
      "src/app",
    );
    // Each run also asks Git once whether .gitignore ignores the paths.
    assert.deepEqual(
      requests
        .filter((request) => request.source === "git")
        .map((request) => [request.command, request.args[0]]),
      [
        ["git", "check-ignore"],
        ["git", "check-ignore"],
      ],
    );
    const haxeRequests = requests.filter((request) => request.source !== "git");
    assert.equal(haxeRequests.length, 6);
    assert(
      haxeRequests.every(
        (request) =>
          request.source === "haxe" && request.command === "fake-haxe",
      ),
    );
    assert.deepEqual(
      haxeRequests
        .filter((request) => request.args.includes("-lib"))
        .map((request) => request.args[request.args.indexOf("-lib") + 1]),
      ["genes-ts", "nextjshx", "genes-ts", "nextjshx"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setup adds new entries once to an existing .gitignore and keeps its content", () => {
  const root = fixtureRoot();
  try {
    // An app that an earlier setup prepared: it ignores the NextJsHx folders
    // but not the folder of the genes-ts dev session or the file of Next.
    const authored = [
      "node_modules/",
      "# Local notes",
      "*.log",
      "# NextJsHx generated and transactional output",
      ".next/",
      ".nextjshx/",
      "src-gen/",
      "",
    ].join("\n");
    const gitignore = path.join(root, ".gitignore");
    writeFileSync(gitignore, authored, "utf8");
    chmodSync(gitignore, 0o640);

    const first = runInitCommand({ start: root, runtime: runtime([]) });
    assert.deepEqual(
      first.files.find((file) => file.path === ".gitignore"),
      {
        path: ".gitignore",
        action: "updated",
        reason: `added .genes/, next-env.d.ts; ${LINES_ONLY}`,
      },
    );
    const updated = `${authored}\n# Locks and recovery records of the genes-ts dev session\n.genes/\n# Written by Next for TypeScript\nnext-env.d.ts\n`;
    assert.equal(readFileSync(gitignore, "utf8"), updated);
    assert.equal(statSync(gitignore).mode & 0o777, 0o640);

    const second = runInitCommand({ start: root, runtime: runtime([]) });
    assert.equal(
      second.files.find((file) => file.path === ".gitignore")?.action,
      "unchanged",
    );
    assert.equal(readFileSync(gitignore, "utf8"), updated);
    assert.equal(
      updated.split("\n").filter((line) => line === ".genes/").length,
      1,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Lines that name each folder literally get the same answer from Git and
// from setup's own reading, so these tests run with and without a Git
// repository.
for (const repository of [false, true]) {
  const where = repository ? "in a Git repository" : "outside Git";
  const note = repository ? "" : `; ${LINES_ONLY}`;
  const gitMode: "outside" | "real" = repository ? "real" : "outside";

  test(`setup accepts each spelling of an ignored folder and adds no copy (${where})`, () => {
    const root = fixtureRoot();
    try {
      if (repository) {
        git(root, "init", "-q");
      }
      // create-next-app writes `/.next/`. With or without a leading or a
      // trailing `/`, each line ignores the folder at the app root.
      const gitignore = path.join(root, ".gitignore");
      const authored = [
        "/node_modules",
        "/.next/",
        "/.nextjshx",
        "src-gen",
        ".genes   ",
        "/next-env.d.ts",
        "",
      ].join("\n");
      writeFileSync(gitignore, authored, "utf8");
      const result = runInitCommand({
        start: root,
        runtime: runtime([], gitMode),
      });
      assert.deepEqual(
        result.files.find((file) => file.path === ".gitignore"),
        {
          path: ".gitignore",
          action: "unchanged",
          reason: `all generated and dev-session paths are ignored${note}`,
        },
      );
      assert.equal(readFileSync(gitignore, "utf8"), authored);

      // Git keeps leading spaces, so ` .next/` names another folder.
      writeFileSync(gitignore, "/.next/\n .nextjshx/\n", "utf8");
      const second = runInitCommand({
        start: root,
        runtime: runtime([], gitMode),
      });
      assert.equal(
        gitignoreReason(second),
        `added .nextjshx/, src-gen/, .genes/, next-env.d.ts${note}`,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test(`setup keeps a negation in .gitignore and says that it added nothing for it (${where})`, () => {
    const root = fixtureRoot();
    try {
      if (repository) {
        git(root, "init", "-q");
      }
      const gitignore = path.join(root, ".gitignore");
      // The last line that names a folder decides, as in Git: `!` keeps
      // `.genes/` visible, and `src-gen` ignores the folder again.
      const authored = [
        ".genes/",
        "# This team commits its dev-session records",
        "!/.genes",
        "!src-gen/",
        "src-gen",
        "",
      ].join("\n");
      writeFileSync(gitignore, authored, "utf8");
      const first = runInitCommand({
        start: root,
        runtime: runtime([], gitMode),
      });
      assert.deepEqual(
        first.files.find((file) => file.path === ".gitignore"),
        {
          path: ".gitignore",
          action: "updated",
          reason: `added .next/, .nextjshx/, next-env.d.ts; kept the negation !/.genes, so Git does not ignore .genes/${note}`,
        },
      );
      const updated = `${authored}\n# NextJsHx generated and transactional output\n.next/\n.nextjshx/\n# Written by Next for TypeScript\nnext-env.d.ts\n`;
      assert.equal(readFileSync(gitignore, "utf8"), updated);

      const second = runInitCommand({
        start: root,
        runtime: runtime([], gitMode),
      });
      assert.deepEqual(
        second.files.find((file) => file.path === ".gitignore"),
        {
          path: ".gitignore",
          action: "unchanged",
          reason: `kept the negation !/.genes, so Git does not ignore .genes/; all other generated and dev-session paths are ignored${note}`,
        },
      );
      assert.equal(second.action, "unchanged");
      assert.equal(readFileSync(gitignore, "utf8"), updated);
      if (repository) {
        assert.equal(gitShows(root, ".genes/"), true);
        assert.equal(gitShows(root, "src-gen/"), false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

// Wildcard, negation, and parent-folder rules: Git applies them, and setup's
// own reading of the lines that name each folder does not. In a Git
// repository the report must agree with Git; outside Git it says that it
// read only those lines.
const WILDCARD_CASES: readonly {
  readonly name: string;
  readonly lines: readonly string[];
  readonly generatedRoot: string;
  readonly inGit: string;
  readonly shownByGit: readonly string[];
  readonly outsideGit: string;
}[] = [
  {
    // `!.*` shows every folder whose name starts with a dot again.
    name: "a later !.* stops Git from ignoring .genes/",
    lines: [".genes/", "!.*"],
    generatedRoot: "src-gen",
    inGit:
      "added .next/, .nextjshx/, src-gen/, next-env.d.ts; another rule overrides the line .genes/, so Git does not ignore .genes/",
    shownByGit: [".genes/"],
    outsideGit: `added .next/, .nextjshx/, src-gen/, next-env.d.ts; ${LINES_ONLY}`,
  },
  {
    name: "a later .gen*/ ignores .genes/ again after !.genes/",
    lines: ["!.genes/", ".gen*/"],
    generatedRoot: "src-gen",
    inGit: "added .next/, .nextjshx/, src-gen/, next-env.d.ts",
    shownByGit: [],
    outsideGit: `added .next/, .nextjshx/, src-gen/, next-env.d.ts; kept the negation !.genes/, so Git does not ignore .genes/; ${LINES_ONLY}`,
  },
  {
    // Git cannot show a file again when it ignores a parent folder.
    name: "build/ ignores build/src-gen/ despite !build/src-gen/",
    lines: ["build/", "!build/src-gen/"],
    generatedRoot: "build/src-gen",
    inGit: "added .next/, .nextjshx/, .genes/, next-env.d.ts",
    shownByGit: [],
    outsideGit: `added .next/, .nextjshx/, .genes/, next-env.d.ts; kept the negation !build/src-gen/, so Git does not ignore build/src-gen/; ${LINES_ONLY}`,
  },
  {
    name: "one wildcard .*/ ignores every folder whose name starts with a dot",
    lines: [".*/"],
    generatedRoot: "src-gen",
    inGit: "added src-gen/, next-env.d.ts",
    shownByGit: [],
    outsideGit: `added .next/, .nextjshx/, src-gen/, .genes/, next-env.d.ts; ${LINES_ONLY}`,
  },
  {
    name: "a wildcard *.d.ts ignores next-env.d.ts",
    lines: ["*.d.ts"],
    generatedRoot: "src-gen",
    inGit: "added .next/, .nextjshx/, src-gen/, .genes/",
    shownByGit: [],
    outsideGit: `added .next/, .nextjshx/, src-gen/, .genes/, next-env.d.ts; ${LINES_ONLY}`,
  },
  {
    name: "next-env.d.ts/ names a folder, so it does not ignore the file",
    lines: ["next-env.d.ts/"],
    generatedRoot: "src-gen",
    inGit: "added .next/, .nextjshx/, src-gen/, .genes/, next-env.d.ts",
    shownByGit: [],
    outsideGit: `added .next/, .nextjshx/, src-gen/, .genes/, next-env.d.ts; ${LINES_ONLY}`,
  },
  {
    name: "a later !*.d.ts stops Git from ignoring next-env.d.ts",
    lines: ["next-env.d.ts", "!*.d.ts"],
    generatedRoot: "src-gen",
    inGit:
      "added .next/, .nextjshx/, src-gen/, .genes/; another rule overrides the line next-env.d.ts, so Git does not ignore next-env.d.ts",
    shownByGit: ["next-env.d.ts"],
    outsideGit: `added .next/, .nextjshx/, src-gen/, .genes/; ${LINES_ONLY}`,
  },
];

for (const scenario of WILDCARD_CASES) {
  test(`setup's .gitignore report agrees with Git: ${scenario.name}`, () => {
    for (const repository of [true, false]) {
      const gitMode: "outside" | "real" = repository ? "real" : "outside";
      const root = fixtureRoot();
      try {
        if (repository) {
          git(root, "init", "-q");
        }
        if (scenario.generatedRoot !== "src-gen") {
          writeAppConfig(root, scenario.generatedRoot);
        }
        writeFileSync(
          path.join(root, ".gitignore"),
          `${scenario.lines.join("\n")}\n`,
          "utf8",
        );
        const first = runInitCommand({
          start: root,
          runtime: runtime([], gitMode),
        });
        assert.equal(
          gitignoreReason(first),
          repository ? scenario.inGit : scenario.outsideGit,
        );
        if (!repository) {
          continue;
        }
        // Setup adds nothing on a second run, also for a folder that a line
        // names and Git still does not ignore.
        const before = readFileSync(path.join(root, ".gitignore"), "utf8");
        const second = runInitCommand({
          start: root,
          runtime: runtime([], gitMode),
        });
        assert.equal(
          second.files.find((file) => file.path === ".gitignore")?.action,
          "unchanged",
        );
        assert.equal(
          readFileSync(path.join(root, ".gitignore"), "utf8"),
          before,
        );
        for (const entry of [
          ".next/",
          ".nextjshx/",
          `${scenario.generatedRoot}/`,
          ".genes/",
          "next-env.d.ts",
        ]) {
          assert.equal(
            gitShows(root, entry),
            scenario.shownByGit.includes(entry),
            `Git and the report disagree about ${entry}`,
          );
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
}

test("setup says that an ignore entry has no effect while Git tracks next-env.d.ts", () => {
  const root = fixtureRoot();
  const tracked =
    "Git tracks next-env.d.ts, so the entry has no effect until you run git rm --cached next-env.d.ts";
  try {
    git(root, "init", "-q");
    writeFileSync(path.join(root, "next-env.d.ts"), "// dev\n", "utf8");
    git(root, "add", "next-env.d.ts");
    const setup = () =>
      gitignoreReason(runInitCommand({ start: root, runtime: runtime([], "real") }));
    assert.equal(
      setup(),
      `added .next/, .nextjshx/, src-gen/, .genes/, next-env.d.ts; ${tracked}`,
    );
    assert.equal(
      setup(),
      `all generated and dev-session paths are ignored; ${tracked}`,
    );
    // The project keeps the file in Git on purpose, so setup has no advice.
    writeFileSync(path.join(root, ".gitignore"), "!next-env.d.ts\n", "utf8");
    assert.equal(
      setup(),
      "added .next/, .nextjshx/, src-gen/, .genes/; kept the negation !next-env.d.ts, so Git does not ignore next-env.d.ts",
    );
    writeFileSync(path.join(root, ".gitignore"), "next-env.d.ts\n", "utf8");
    git(root, "rm", "-q", "--cached", "next-env.d.ts");
    assert.equal(setup(), "added .next/, .nextjshx/, src-gen/, .genes/");
    assert.equal(gitShows(root, "next-env.d.ts"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setup counts only committed .gitignore rules, and reads the lines when git does not start or does not answer", () => {
  // What setup runs in place of git: the real git, a command that does not
  // exist, or a process that never answers, stopped after 500 ms.
  const gitModes: Readonly<
    Record<string, (request: ProcessRequest) => ProcessRequest>
  > = {
    answers: (request) => request,
    "does not start": (request) => ({
      ...request,
      command: "nextjshx-test-missing-git",
    }),
    "does not answer": (request) => ({
      ...request,
      command: process.execPath,
      args: ["-e", NEVER_EXITS],
      timeoutMs: 500,
    }),
  };
  const reasons: Readonly<Record<string, string>> = {
    answers: "added .next/, .nextjshx/, src-gen/, next-env.d.ts",
    "does not start":
      "added .next/, .nextjshx/, src-gen/, next-env.d.ts; the git command did not start, so setup read only the lines that name each path",
    "does not answer":
      "added .next/, .nextjshx/, src-gen/, next-env.d.ts; git did not answer in time, so setup read only the lines that name each path",
  };
  for (const [mode, replace] of Object.entries(gitModes)) {
    const root = fixtureRoot();
    try {
      git(root, "init", "-q");
      // A personal rule exists in this clone only, so setup still adds
      // .next/ to the .gitignore that every clone shares.
      writeFileSync(path.join(root, ".git/info/exclude"), ".next/\n", "utf8");
      writeFileSync(path.join(root, ".gitignore"), ".genes/\n", "utf8");
      const real = runtime([], "real");
      const result = runInitCommand({
        start: root,
        runtime: {
          ...real,
          processRunner: (request: ProcessRequest): ProcessResult =>
            real.processRunner(
              request.source === "git" ? replace(request) : request,
            ),
        },
      });
      assert.equal(gitignoreReason(result), reasons[mode], mode);
      assert.equal(gitShows(root, ".next/"), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("setup asks the real git outside a repository and then reads the lines", () => {
  const root = fixtureRoot();
  const requests: ProcessRequest[] = [];
  const real = runtime(requests, "real");
  // A user whose git speaks German. Setup reads git's English error text,
  // so it must ask git for English whatever the user's locale is. The
  // variables come first, so setup's own environment for git overrides them,
  // as it overrides the user's environment in runProcess.
  const german = {
    ...real,
    processRunner: (request: ProcessRequest): ProcessResult =>
      real.processRunner({
        ...request,
        env: {
          LANG: "de_DE.UTF-8",
          LANGUAGE: "de",
          LC_ALL: "de_DE.UTF-8",
          LC_MESSAGES: "de_DE.UTF-8",
          ...request.env,
        },
      }),
  };
  try {
    writeFileSync(path.join(root, ".gitignore"), "/.next/\n", "utf8");
    // Outside a repository, git exits at once with an error. Setup must
    // read that answer on each run and in each locale, so the test repeats
    // the run.
    for (let run = 0; run < 10; run += 1) {
      const result = runInitCommand({
        start: root,
        runtime: run % 2 === 0 ? real : german,
      });
      assert.equal(
        gitignoreReason(result),
        run === 0
          ? `added .nextjshx/, src-gen/, .genes/, next-env.d.ts; ${LINES_ONLY}`
          : `all generated and dev-session paths are ignored; ${LINES_ONLY}`,
      );
    }
    // Also where git has no translations installed, as on many CI machines.
    const locales = requests
      .filter((request) => request.source === "git")
      .map((request) => request.env?.LC_ALL);
    assert.deepEqual(locales, Array.from({ length: 10 }, () => "C"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the process runner returns the result of a process that exits before it reads its input", () => {
  // The process exits without reading 1 MiB of input, so writing the input
  // fails with EPIPE every time. The process started and ran, so this is
  // its result, not NXHX-CLI-PROCESS-0002.
  const result = runProcess({
    command: process.execPath,
    args: ["-e", "process.stderr.write('fatal: early'); process.exit(128)"],
    cwd: os.tmpdir(),
    input: "x".repeat(1 << 20),
    source: "git",
  });
  assert.deepEqual(result, {
    exitCode: 128,
    stdout: "",
    stderr: "fatal: early",
  });

  // The documented contract of `input`: a process that exits 0 after it
  // read only part of the input is a success too, so a caller that sends
  // input checks the output itself.
  const partial = runProcess({
    command: process.execPath,
    args: ["-e", "process.stdout.write('one record'); process.exit(0)"],
    cwd: os.tmpdir(),
    input: "x".repeat(1 << 20),
    source: "git",
  });
  assert.deepEqual(partial, {
    exitCode: 0,
    stdout: "one record",
    stderr: "",
  });
});

test("the process runner stops a process that reads its input and never exits", () => {
  // On macOS a process sometimes never saw the end of input that spawnSync
  // wrote to its pipe, and waited forever (nxhx-s8y.1.127). spawnSync
  // enforces the time limit itself, so the hang cannot stop this test.
  const started = Date.now();
  let failure: unknown;
  try {
    runProcess({
      command: process.execPath,
      args: ["-e", NEVER_EXITS],
      cwd: os.tmpdir(),
      input: "probe\0",
      source: "git",
      timeoutMs: 500,
    });
  } catch (error) {
    failure = error;
  }
  assert(Date.now() - started < 10_000, "the time limit did not stop the process");
  assert(failure instanceof CliDiagnosticError);
  const { docs: _docs, ...diagnostic } = failure.diagnostic;
  // The failure names the command and the limit, and no machine path.
  assert.deepEqual(diagnostic, {
    code: "NXHX-CLI-PROCESS-0002",
    message: "The git process did not finish within 500 ms.",
    subject: "git",
    expected: "a git process that finishes within 500 ms",
    actual: `ETIMEDOUT: ${path.basename(process.execPath)} was stopped after waiting 500 ms`,
    resolution:
      "Check that git runs on its own from the application package, then retry.",
  });
});

test("setup asks Git about a folder whose name has a leading dash, a space, and a line break", () => {
  const root = fixtureRoot();
  const requests: ProcessRequest[] = [];
  const generatedRoot = "-gen out\nfiles";
  try {
    git(root, "init", "-q");
    writeAppConfig(root, generatedRoot);
    // Setup sends the names to Git with NUL after each one, so a dash, a
    // space, or a line break is part of the name. Only Git applies the
    // wildcard, so the report shows that Git read each name whole and
    // answered for each one in order.
    writeFileSync(
      path.join(root, ".gitignore"),
      ".next/\n.genes/\nnext-env.d.ts\n-gen*/\n",
      "utf8",
    );
    const first = runInitCommand({
      start: root,
      runtime: runtime(requests, "real"),
    });
    assert.equal(gitignoreReason(first), "added .nextjshx/");
    const second = runInitCommand({
      start: root,
      runtime: runtime(requests, "real"),
    });
    assert.equal(
      gitignoreReason(second),
      "all generated and dev-session paths are ignored",
    );
    // The independent answer: Git does not list a file in that folder.
    assert.equal(gitShows(root, `${generatedRoot}/`), false);
    // Each run asked Git two questions: what it ignores, and what it tracks.
    assert.deepEqual(
      requests
        .filter((request) => request.source === "git")
        .map((request) => request.args[0]),
      ["check-ignore", "ls-files", "check-ignore", "ls-files"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setup writes new .gitignore lines with the line endings of the file", () => {
  const root = fixtureRoot();
  try {
    const gitignore = path.join(root, ".gitignore");
    // No line break at the end: setup ends the last line first.
    writeFileSync(gitignore, "node_modules/\r\n/.next/", "utf8");
    runInitCommand({ start: root, runtime: runtime([]) });
    assert.equal(
      readFileSync(gitignore, "utf8"),
      [
        "node_modules/",
        "/.next/",
        "",
        "# NextJsHx generated and transactional output",
        ".nextjshx/",
        "src-gen/",
        "# Locks and recovery records of the genes-ts dev session",
        ".genes/",
        "# Written by Next for TypeScript",
        "next-env.d.ts",
        "",
      ].join("\r\n"),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setup supports a workspace-contained sibling Haxe source root without claiming the workspace", () => {
  const workspace = mkdtempSync(
    path.join(os.tmpdir(), "nextjshx-setup-workspace-"),
  );
  const root = path.join(workspace, "packages/web");
  try {
    writeJson(path.join(workspace, "package.json"), {
      name: "setup-workspace",
      private: true,
      packageManager: "pnpm@10.13.1",
      workspaces: ["packages/*"],
    });
    writeFileSync(
      path.join(workspace, "pnpm-lock.yaml"),
      "lockfileVersion: '9.0'\n",
      "utf8",
    );
    writeJson(path.join(root, "package.json"), {
      name: "setup-web",
      private: true,
      scripts: {},
      dependencies: {
        next: NEXT_VERSION,
        react: REACT_VERSION,
        "react-dom": REACT_VERSION,
      },
      devDependencies: { typescript: "6.0.2" },
    });
    writeJson(path.join(root, "tsconfig.json"), {
      compilerOptions: { strict: true },
    });
    mkdirSync(path.join(root, "app"), { recursive: true });
    mkdirSync(path.join(root, "haxe/web_app"), { recursive: true });
    writeFileSync(
      path.join(root, "haxe/web_app/Page.hx"),
      'package web_app;\n@:next.page("") class Page { public static function render():genes.react.Element return <main />; }\n',
      "utf8",
    );
    mkdirSync(path.join(workspace, "packages/shared-haxe/shared"), {
      recursive: true,
    });
    writeFileSync(
      path.join(workspace, "packages/shared-haxe/shared/Label.hx"),
      'package shared;\nfunction label():String return "shared";\n',
      "utf8",
    );
    writeJson(path.join(workspace, "node_modules/next/package.json"), {
      name: "next",
      version: NEXT_VERSION,
    });
    writeJson(path.join(workspace, "node_modules/typescript/package.json"), {
      name: "typescript",
      version: "6.0.2",
    });
    installFakeReactLint(workspace);
    writeJson(path.join(root, "nextjshx.config.json"), {
      $schema: "https://nextjshx.dev/schemas/config-v2.json",
      schemaVersion: 2,
      appRoot: "app",
      haxe: {
        sourceRoots: ["haxe", "../shared-haxe"],
        generatedRoot: "src-gen",
      },
      next: {
        package: "next",
        typedRoutes: false,
        cacheComponents: true,
        experimentalCacheDirectives: ["private", "remote"],
      },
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
    });

    const first = runInitCommand({
      start: root,
      command: "setup",
      runtime: runtime([]),
    });
    assert.equal(first.action, "initialized");
    const hxml = readFileSync(
      path.join(root, ".nextjshx/toolchain/nextjshx.session.hxml"),
      "utf8",
    );
    assert.match(hxml, /-cp haxe/);
    assert.match(hxml, /-cp \.\.\/shared-haxe/);
    assert.match(hxml, /--macro include\('shared'\)/);
    assert.match(hxml, /^-D nextjshx\.app-root=app$/mu);
    assert.match(hxml, /^-D nextjshx\.generated-root=src-gen$/mu);
    assert.match(hxml, /^-D nextjshx\.cache-components$/mu);
    assert.match(hxml, /^-D nextjshx\.experimental\.cache-private$/mu);
    assert.match(hxml, /^-D nextjshx\.experimental\.cache-remote$/mu);
    assert.equal(existsSync(path.join(workspace, ".nextjshx")), false);
    assert.equal(existsSync(path.join(workspace, ".gitignore")), false);

    const second = runInitCommand({
      start: root,
      command: "setup",
      runtime: runtime([]),
    });
    assert.equal(second.action, "unchanged");
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("init names the missing packages of the React Hooks lint", () => {
  const root = fixtureRoot();
  try {
    rmSync(path.join(root, "node_modules/eslint"), { recursive: true });
    assert.throws(
      () => runInitCommand({ start: root, runtime: runtime([]) }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-INIT-0015");
        assert.match(error.diagnostic.actual, /^eslint missing; /);
        assert.match(error.diagnostic.resolution, /npm install --save-dev/);
        return true;
      },
    );
    assert.equal(existsSync(path.join(root, "nextjshx.config.json")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("init fails before mutation when required capabilities or package scripts are unsafe", () => {
  const missingTypescript = fixtureRoot();
  try {
    rmSync(path.join(missingTypescript, "node_modules/typescript"), {
      recursive: true,
      force: true,
    });
    const packageBefore = readFileSync(
      path.join(missingTypescript, "package.json"),
      "utf8",
    );
    assert.throws(
      () =>
        runInitCommand({
          start: missingTypescript,
          runtime: runtime([]),
        }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-INIT-0015");
        return true;
      },
    );
    assert.equal(
      readFileSync(path.join(missingTypescript, "package.json"), "utf8"),
      packageBefore,
    );
    assert.equal(
      existsSync(path.join(missingTypescript, "nextjshx.config.json")),
      false,
    );
  } finally {
    rmSync(missingTypescript, { recursive: true, force: true });
  }

  const unsafeScripts = fixtureRoot();
  try {
    const manifest = {
      name: "init-fixture",
      private: true,
      packageManager: "npm@10.8.2",
      scripts: ["next dev"],
      dependencies: {
        next: NEXT_VERSION,
        react: REACT_VERSION,
        "react-dom": REACT_VERSION,
      },
      devDependencies: { typescript: "6.0.2" },
    };
    writeJson(path.join(unsafeScripts, "package.json"), manifest);
    const packageBefore = readFileSync(
      path.join(unsafeScripts, "package.json"),
      "utf8",
    );
    assert.throws(
      () =>
        runInitCommand({
          start: unsafeScripts,
          runtime: runtime([]),
        }),
      CliDiagnosticError,
    );
    assert.equal(
      readFileSync(path.join(unsafeScripts, "package.json"), "utf8"),
      packageBefore,
    );
    assert.equal(
      existsSync(path.join(unsafeScripts, "nextjshx.config.json")),
      false,
    );
  } finally {
    rmSync(unsafeScripts, { recursive: true, force: true });
  }
});

test("init requires the NextJsHx Haxe library before writing any baseline file", () => {
  const root = fixtureRoot();
  const requests: ProcessRequest[] = [];
  const failingRuntime = runtime(requests);
  try {
    const packageBefore = readFileSync(path.join(root, "package.json"), "utf8");
    assert.throws(
      () =>
        runInitCommand({
          start: root,
          runtime: {
            ...failingRuntime,
            processRunner: (request: ProcessRequest): ProcessResult => {
              requests.push(request);
              const libraryIndex = request.args.indexOf("-lib");
              const library =
                libraryIndex === -1
                  ? null
                  : (request.args[libraryIndex + 1] ?? null);
              return Object.freeze({
                exitCode: library === "nextjshx" ? 1 : 0,
                stdout: request.args.includes("--version") ? "4.3.7\n" : "",
                stderr:
                  library === "nextjshx"
                    ? "Library nextjshx is not installed"
                    : "",
              });
            },
          },
        }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-INIT-0015");
        assert.match(error.diagnostic.message, /NextJsHx Haxe library/);
        return true;
      },
    );
    assert.equal(
      readFileSync(path.join(root, "package.json"), "utf8"),
      packageBefore,
    );
    assert.equal(existsSync(path.join(root, "nextjshx.config.json")), false);
    assert.equal(existsSync(path.join(root, ".gitignore")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an interrupted setup restores its baseline and preserves a colliding temporary", () => {
  const root = fixtureRoot();
  const requests: ProcessRequest[] = [];
  const fixedRuntime = runtime(requests);
  const temporary = path.join(
    root,
    "package.json.nextjshx-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.tmp",
  );
  try {
    const packageBefore = readFileSync(path.join(root, "package.json"), "utf8");
    writeFileSync(temporary, "native temporary bytes\n", "utf8");
    assert.throws(
      () => runInitCommand({ start: root, runtime: fixedRuntime }),
      /EEXIST/,
    );
    assert.equal(
      readFileSync(path.join(root, "package.json"), "utf8"),
      packageBefore,
    );
    assert.equal(readFileSync(temporary, "utf8"), "native temporary bytes\n");
    assert.equal(existsSync(path.join(root, "nextjshx.config.json")), false);
    assert.equal(existsSync(path.join(root, ".gitignore")), false);
    assert.equal(existsSync(path.join(root, "haxe")), false);

    rmSync(temporary);
    const completed = runInitCommand({ start: root, runtime: fixedRuntime });
    assert.equal(completed.action, "initialized");
    assert.equal(
      readFileSync(path.join(root, "nextjshx.config.json"), "utf8").length > 0,
      true,
    );
    assert.match(
      readFileSync(path.join(root, "package.json"), "utf8"),
      /"dev": "nextjshx dev --"/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setup rolls back all application bytes before the final toolchain transaction", () => {
  const root = fixtureRoot();
  try {
    const packageBefore = readFileSync(path.join(root, "package.json"), "utf8");
    const crashingRuntime = {
      ...runtime([]),
      faultInjector: (point: "before-toolchain") => {
        if (point === "before-toolchain") {
          throw new Error("injected setup crash");
        }
      },
    };
    assert.throws(
      () =>
        runInitCommand({
          start: root,
          command: "setup",
          typedRoutes: true,
          runtime: crashingRuntime,
        }),
      /injected setup crash/,
    );
    assert.equal(
      readFileSync(path.join(root, "package.json"), "utf8"),
      packageBefore,
    );
    for (const relative of [
      "nextjshx.config.json",
      ".gitignore",
      "next.config.mjs",
      "haxe/nextjshx_app/HomePage.hx",
      ".nextjshx",
    ]) {
      assert.equal(
        existsSync(path.join(root, relative)),
        false,
        `setup rollback retained ${relative}`,
      );
    }
    assert.equal(existsSync(path.join(root, "haxe")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test(
  "init never follows a symbolic-link Haxe parent",
  { skip: process.platform === "win32" },
  () => {
    const root = fixtureRoot();
    try {
      const outside = path.join(root, "outside");
      mkdirSync(outside);
      symlinkSync(outside, path.join(root, "haxe"));
      assert.throws(
        () => runInitCommand({ start: root, runtime: runtime([]) }),
        (error) => {
          assert(error instanceof CliDiagnosticError);
          assert.equal(error.diagnostic.code, "NXHX-CLI-INIT-0015");
          return true;
        },
      );
      assert.deepEqual(
        readFileSync(path.join(root, "package-lock.json"), "utf8"),
        `${JSON.stringify(
          { name: "init-fixture", lockfileVersion: 3 },
          null,
          2,
        )}\n`,
      );
      assert.equal(existsSync(path.join(root, "nextjshx.config.json")), false);
      assert.deepEqual(readdirSync(outside), []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("setup is canonical, init remains an alias, and typed-routes stays scoped", async () => {
  const root = fixtureRoot();
  try {
    let stdout = "";
    let stderr = "";
    const exitCode = await runCli(
      ["setup", "--json"],
      {
        cwd: root,
        stdout: (value) => {
          stdout += value;
        },
        stderr: (value) => {
          stderr += value;
        },
      },
      runtime([]),
    );
    assert.equal(exitCode, 0);
    assert.equal(stderr, "");
    assert.match(stdout, /"command": "setup"/);
    stdout = "";
    const alias = await runCli(
      ["init", "--json"],
      {
        cwd: root,
        stdout: (value) => {
          stdout += value;
        },
        stderr: (value) => {
          stderr += value;
        },
      },
      runtime([]),
    );
    assert.equal(alias, 0);
    assert.match(stdout, /"command": "init"/);
    stdout = "";
    const invalid = await runCli(
      ["generate", "--typed-routes", "--json"],
      {
        cwd: root,
        stdout: (value) => {
          stdout += value;
        },
        stderr: (value) => {
          stderr += value;
        },
      },
      runtime([]),
    );
    assert.equal(invalid, 1);
    assert.equal(stdout, "");
    assert.match(stderr, /NXHX-CLI-USAGE-0001/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("init preserves native routes, scripts, executable config, and conflicting files", () => {
  const root = fixtureRoot({ nativePage: true });
  const requests: ProcessRequest[] = [];
  try {
    writeJson(path.join(root, "package.json"), {
      name: "init-fixture",
      private: true,
      packageManager: "npm@10.8.2",
      scripts: {
        dev: "next dev --turbopack",
      },
      dependencies: {
        next: NEXT_VERSION,
        react: REACT_VERSION,
        "react-dom": REACT_VERSION,
      },
      devDependencies: { typescript: "6.0.2" },
    });
    const nextConfig =
      "export default async function config() { return { reactStrictMode: true }; }\n";
    writeFileSync(path.join(root, "next.config.mjs"), nextConfig, "utf8");
    writeFileSync(
      path.join(root, "nextjshx.hxml"),
      "# authored HXML\n",
      "utf8",
    );
    const native = readFileSync(path.join(root, "src/app/page.tsx"), "utf8");

    const result = runInitCommand({
      start: root,
      typedRoutes: true,
      runtime: runtime(requests),
    });
    assert.equal(result.action, "partial");
    assert.equal(result.typedRoutes, "manual");
    assert.match(
      readFileSync(path.join(root, "nextjshx.config.json"), "utf8"),
      /"typedRoutes": false/,
    );
    assert.equal(
      result.scripts.find((script) => script.name === "dev")?.action,
      "preserved",
    );
    assert.equal(
      result.files.some((file) => file.path === "nextjshx.hxml"),
      false,
      "setup neither owns nor reports an unrelated authored HXML",
    );
    assert.equal(
      existsSync(path.join(root, "haxe/nextjshx_app/HomePage.hx")),
      false,
    );
    assert.equal(
      readFileSync(path.join(root, "src/app/page.tsx"), "utf8"),
      native,
    );
    assert.equal(
      readFileSync(path.join(root, "next.config.mjs"), "utf8"),
      nextConfig,
    );
    assert.equal(
      readFileSync(path.join(root, "nextjshx.hxml"), "utf8"),
      "# authored HXML\n",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("explicit typed routes creates matching Next and NextJsHx configuration", () => {
  const root = fixtureRoot();
  try {
    const result = runInitCommand({
      start: root,
      typedRoutes: true,
      runtime: runtime([]),
    });
    assert.equal(result.typedRoutes, "enabled");
    const starterConfig = readFileSync(
      path.join(root, "next.config.mjs"),
      "utf8",
    );
    assert.match(starterConfig, /typedRoutes: true/);
    // The starter keeps Next's default upgrade reminders. Only repository
    // fixtures and examples turn them off to keep harness builds offline.
    assert.doesNotMatch(starterConfig, /agentUpgrade/);
    assert.match(
      readFileSync(path.join(root, "nextjshx.config.json"), "utf8"),
      /"typedRoutes": true/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("typed routes preserves a disabled existing NextJsHx configuration without creating a Next config", () => {
  const root = fixtureRoot();
  try {
    const first = runInitCommand({ start: root, runtime: runtime([]) });
    assert.equal(first.typedRoutes, "disabled");
    const configBefore = readFileSync(
      path.join(root, "nextjshx.config.json"),
      "utf8",
    );
    assert.equal(existsSync(path.join(root, "next.config.mjs")), false);

    const second = runInitCommand({
      start: root,
      typedRoutes: true,
      runtime: runtime([]),
    });
    assert.equal(second.typedRoutes, "manual");
    assert.equal(second.action, "unchanged");
    assert.equal(existsSync(path.join(root, "next.config.mjs")), false);
    assert.equal(
      readFileSync(path.join(root, "nextjshx.config.json"), "utf8"),
      configBefore,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function writeLegacyProject(root: string, customMacro = false): void {
  mkdirSync(path.join(root, "haxe/legacy_app"), { recursive: true });
  writeFileSync(
    path.join(root, "haxe/LegacyMain.hx"),
    "class LegacyMain { public static function main():Void {} }\n",
    "utf8",
  );
  writeFileSync(
    path.join(root, "haxe/legacy_app/Page.hx"),
    'package legacy_app;\n@:next.page("") class Page { public static function render():genes.react.Element return <main />; }\n',
    "utf8",
  );
  writeFileSync(
    path.join(root, "haxe/legacy_app/AdapterPlan.hx"),
    [
      "package legacy_app;",
      "#if macro",
      "import haxe.macro.Expr;",
      "import nextjshx.adapter.AdapterPlanRegistry;",
      "import nextjshx.app.PageLayoutMacro;",
      "class AdapterPlan {",
      "public static macro function install():Expr {",
      `AdapterPlanRegistry.install(".nextjshx/default-plan.json", "0.0.0-development", "4.3.7", "${GENES_TS_IDENTITY}", "${NEXT_VERSION}");`,
      "PageLayoutMacro.install();",
      "return macro null;",
      "}",
      "}",
      "#end",
      "",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    path.join(root, "nextjshx.hxml"),
    [
      "-lib genes-ts",
      "-cp haxe",
      "--main LegacyMain",
      "-js src-gen/index.tsx",
      "--macro legacy_app.AdapterPlan.install()",
      "--macro include('legacy_app')",
      ...(customMacro ? ["--macro custom.Extension.install()"] : []),
      "-dce full",
      "",
    ].join("\n"),
    "utf8",
  );
  writeJson(path.join(root, "nextjshx.config.json"), {
    $schema: "https://nextjshx.dev/schemas/config-v1.json",
    schemaVersion: 1,
    appRoot: "src/app",
    haxe: {
      hxml: "nextjshx.hxml",
      generatedRoot: "src-gen",
      defines: [
        "genes.ts",
        "genes.ts.no_extension",
        "genes.ts.jsx_import_source=react",
      ],
    },
    next: { package: "next", typedRoutes: false },
    output: {
      manifest: ".nextjshx/manifest.json",
      format: "project",
    },
  });
}

test("setup migrates a conventional schema-v1 plan without rewriting authored legacy bytes", () => {
  const root = fixtureRoot();
  try {
    writeLegacyProject(root);
    const hxmlBefore = readFileSync(path.join(root, "nextjshx.hxml"), "utf8");
    const adapterBefore = readFileSync(
      path.join(root, "haxe/legacy_app/AdapterPlan.hx"),
      "utf8",
    );
    const result = runInitCommand({
      start: root,
      command: "setup",
      runtime: runtime([]),
    });
    assert.equal(result.command, "setup");
    assert.equal(result.action, "initialized");
    const migrated = JSON.parse(
      readFileSync(path.join(root, "nextjshx.config.json"), "utf8"),
    ) as {
      schemaVersion: number;
      haxe: Record<string, unknown>;
    };
    assert.equal(migrated.schemaVersion, 2);
    assert.deepEqual(migrated.haxe.sourceRoots, ["haxe"]);
    assert.equal(Object.hasOwn(migrated.haxe, "hxml"), false);
    assert.equal(Object.hasOwn(migrated.haxe, "defines"), false);
    assert.equal(
      readFileSync(path.join(root, "nextjshx.hxml"), "utf8"),
      hxmlBefore,
    );
    assert.equal(
      readFileSync(path.join(root, "haxe/legacy_app/AdapterPlan.hx"), "utf8"),
      adapterBefore,
    );
    assert.equal(
      existsSync(path.join(root, ".nextjshx/toolchain/manifest.json")),
      true,
    );
    const repeated = runInitCommand({
      start: root,
      command: "setup",
      runtime: runtime([]),
    });
    assert.equal(repeated.action, "unchanged");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setup rejects custom legacy compiler behavior before writing project bytes", () => {
  const root = fixtureRoot();
  try {
    writeLegacyProject(root, true);
    const configBefore = readFileSync(
      path.join(root, "nextjshx.config.json"),
      "utf8",
    );
    const packageBefore = readFileSync(path.join(root, "package.json"), "utf8");
    assert.throws(
      () =>
        runInitCommand({
          start: root,
          command: "setup",
          runtime: runtime([]),
        }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-INIT-0015");
        assert.match(error.diagnostic.message, /unsupported custom HXML/);
        return true;
      },
    );
    assert.equal(
      readFileSync(path.join(root, "nextjshx.config.json"), "utf8"),
      configBefore,
    );
    assert.equal(
      readFileSync(path.join(root, "package.json"), "utf8"),
      packageBefore,
    );
    assert.equal(existsSync(path.join(root, ".gitignore")), false);
    assert.equal(existsSync(path.join(root, ".nextjshx")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setup rejects custom legacy AdapterPlan behavior before writing project bytes", () => {
  const root = fixtureRoot();
  try {
    writeLegacyProject(root);
    const adapter = path.join(root, "haxe/legacy_app/AdapterPlan.hx");
    writeFileSync(
      adapter,
      readFileSync(adapter, "utf8").replace(
        "return macro null;",
        'haxe.macro.Context.define("legacy.custom", "enabled");\nreturn macro null;',
      ),
      "utf8",
    );
    const configBefore = readFileSync(
      path.join(root, "nextjshx.config.json"),
      "utf8",
    );
    const packageBefore = readFileSync(path.join(root, "package.json"), "utf8");
    assert.throws(
      () =>
        runInitCommand({
          start: root,
          command: "setup",
          runtime: runtime([]),
        }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-INIT-0015");
        assert.match(
          error.diagnostic.message,
          /unsupported custom AdapterPlan/,
        );
        return true;
      },
    );
    assert.equal(
      readFileSync(path.join(root, "nextjshx.config.json"), "utf8"),
      configBefore,
    );
    assert.equal(
      readFileSync(path.join(root, "package.json"), "utf8"),
      packageBefore,
    );
    assert.equal(existsSync(path.join(root, ".gitignore")), false);
    assert.equal(existsSync(path.join(root, ".nextjshx")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setup refuses modified compiler-owned toolchain bytes", () => {
  const root = fixtureRoot();
  try {
    runInitCommand({ start: root, command: "setup", runtime: runtime([]) });
    const configBefore = readFileSync(
      path.join(root, "nextjshx.config.json"),
      "utf8",
    );
    const ownedHxml = path.join(root, ".nextjshx/toolchain/nextjshx.hxml");
    writeFileSync(ownedHxml, "# local edit\n", "utf8");
    assert.throws(
      () =>
        runInitCommand({
          start: root,
          command: "setup",
          runtime: runtime([]),
        }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-SETUP-0016");
        assert.match(error.diagnostic.message, /was modified/);
        return true;
      },
    );
    assert.equal(
      readFileSync(path.join(root, "nextjshx.config.json"), "utf8"),
      configBefore,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setup accepts a shared import.hx, which is not a module and has no package", () => {
  const root = fixtureRoot();
  try {
    runInitCommand({ start: root, command: "setup", runtime: runtime([]) });
    const hxml = path.join(root, ".nextjshx/toolchain/nextjshx.hxml");
    const before = readFileSync(hxml, "utf8");
    const preludePath = path.join(root, "haxe/import.hx");
    const setup = (): unknown =>
      runInitCommand({ start: root, command: "setup", runtime: runtime([]) });
    writeFileSync(preludePath, "import haxe.ds.Option;\n", "utf8");
    setup();
    assert.equal(readFileSync(hxml, "utf8"), before);

    // An empty file is the state of a save, so it is still refused.
    writeFileSync(preludePath, "", "utf8");
    assert.throws(setup, /empty/);
    // Only the exact name is special: another file needs its package.
    rmSync(preludePath);
    writeFileSync(
      path.join(root, "haxe/imports.hx"),
      "import haxe.ds.Option;\n",
      "utf8",
    );
    assert.throws(setup, /default-package Haxe module/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setup refuses unowned entries inside the compiler-owned toolchain", () => {
  const root = fixtureRoot();
  try {
    runInitCommand({ start: root, command: "setup", runtime: runtime([]) });
    writeFileSync(
      path.join(root, ".nextjshx/toolchain/local-note.txt"),
      "do not delete me\n",
      "utf8",
    );
    assert.throws(
      () =>
        runInitCommand({
          start: root,
          command: "setup",
          runtime: runtime([]),
        }),
      (error) => {
        assert(error instanceof CliDiagnosticError);
        assert.equal(error.diagnostic.code, "NXHX-CLI-SETUP-0016");
        assert.match(error.diagnostic.message, /unowned entry/);
        return true;
      },
    );
    assert.equal(
      readFileSync(
        path.join(root, ".nextjshx/toolchain/local-note.txt"),
        "utf8",
      ),
      "do not delete me\n",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("compiler-toolchain publication restores exact previous bytes after an injected crash", () => {
  const root = fixtureRoot();
  try {
    runInitCommand({ start: root, command: "setup", runtime: runtime([]) });
    const toolchain = path.join(root, ".nextjshx/toolchain");
    const before = projectBytes(root, [
      ".nextjshx/toolchain/nextjshx.hxml",
      ".nextjshx/toolchain/nextjshx.session.hxml",
      ".nextjshx/toolchain/src/nextjshx_toolchain/Main.hx",
      ".nextjshx/toolchain/src/nextjshx_toolchain/AdapterPlan.hx",
      ".nextjshx/toolchain/manifest.json",
    ]);
    mkdirSync(path.join(root, "haxe/second"), { recursive: true });
    writeFileSync(
      path.join(root, "haxe/second/Second.hx"),
      'package second;\n\nfunction label():String return "second";\n',
      "utf8",
    );
    const discovery = discoverNextProject(root);
    assert.throws(
      () =>
        ensureCompilerToolchain(discovery, {
          uuid: () => "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          faultInjector: (point) => {
            if (point === "after-publish") {
              throw new Error("injected toolchain crash");
            }
          },
        }),
      /injected toolchain crash/,
    );
    assert.deepEqual(
      projectBytes(root, [...before.keys()]),
      before,
      "failed toolchain publication did not restore exact previous bytes",
    );
    assert.deepEqual(
      readdirSync(path.dirname(toolchain))
        .filter((entry) => entry.startsWith(".toolchain-"))
        .sort(),
      [],
      "failed toolchain publication left transaction artifacts",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the generated new-app baseline compiles and publishes through the real Haxe toolchain", async () => {
  const root = fixtureRoot();
  try {
    const libraries = path.join(root, "haxe_libraries");
    mkdirSync(libraries);
    copyFileSync(
      path.join(REPOSITORY_ROOT, "haxe_libraries/genes-ts.hxml"),
      path.join(libraries, "genes-ts.hxml"),
    );
    copyFileSync(
      path.join(REPOSITORY_ROOT, "haxe_libraries/helder.set.hxml"),
      path.join(libraries, "helder.set.hxml"),
    );
    writeJson(path.join(root, ".haxerc"), {
      version: "4.3.7",
      resolveLibs: "scoped",
    });
    writeFileSync(
      path.join(libraries, "nextjshx.hxml"),
      [
        "# Test-only project-local stand-in for an installed NextJsHx Lix scope.",
        `-cp ${path.join(REPOSITORY_ROOT, "src")}`,
        "-D nextjshx=0.0.0-development",
        "",
      ].join("\n"),
      "utf8",
    );

    const initialized = runInitCommand({ start: root });
    assert.equal(initialized.action, "initialized");
    const generated = await runGenerateCommand({
      start: root,
      validate: false,
    });
    assert.equal(generated.validation, "skipped");
    assert.deepEqual(generated.blocked, []);
    assert.equal(existsSync(path.join(root, "src/app/page.tsx")), true);
    assert.equal(existsSync(path.join(root, ".nextjshx/manifest.json")), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
