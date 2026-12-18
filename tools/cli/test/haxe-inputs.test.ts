import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  discoverNextProject,
  haxeInputPaths,
} from "../src/index.js";
import { NEXT_VERSION } from "../src/toolchain-identities.js";

function writeJson(file: string, value: object): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function fixture(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nextjshx-haxe-inputs-"));
  mkdirSync(path.join(root, "app"), { recursive: true });
  mkdirSync(path.join(root, "haxe"), { recursive: true });
  mkdirSync(path.join(root, "shared"), { recursive: true });
  mkdirSync(path.join(root, "vendor/sample"), { recursive: true });
  mkdirSync(path.join(root, "assets"), { recursive: true });
  mkdirSync(path.join(root, "schema"), { recursive: true });
  writeJson(path.join(root, "package.json"), {
    name: "haxe-inputs-fixture",
    private: true,
    packageManager: "npm@10.8.2",
    dependencies: { next: NEXT_VERSION },
  });
  writeJson(path.join(root, "package-lock.json"), {
    name: "haxe-inputs-fixture",
    lockfileVersion: 3,
  });
  writeJson(path.join(root, "node_modules/next/package.json"), {
    name: "next",
    version: NEXT_VERSION,
    bin: { next: "dist/bin/next" },
  });
  mkdirSync(path.join(root, "node_modules/next/dist/bin"), { recursive: true });
  writeFileSync(path.join(root, "node_modules/next/dist/bin/next"), "#!/usr/bin/env node\n", "utf8");
  writeJson(path.join(root, "nextjshx.config.json"), {
    schemaVersion: 1,
    boundaries: Object.freeze({}),
    appRoot: "app",
    haxe: {
      hxml: "build.hxml",
      generatedRoot: "src-gen",
      defines: ["genes.ts", "genes.ts.no_extension"],
      extraInputs: ["schema/domain.json"],
    },
    next: { package: "next", typedRoutes: true },
    output: { manifest: ".nextjshx/manifest.json", format: "project" },
  });
  writeFileSync(
    path.join(root, "build.hxml"),
    "-cp haxe\nnested.hxml\n-resource assets/message.txt@message\n-lib sample\n-js src-gen/index.tsx\n",
    "utf8",
  );
  writeFileSync(path.join(root, "nested.hxml"), "--class-path shared\n", "utf8");
  mkdirSync(path.join(root, "haxe_libraries"), { recursive: true });
  writeFileSync(path.join(root, "haxe_libraries/sample.hxml"), "-cp vendor/sample\n-lib deep\n", "utf8");
  writeFileSync(path.join(root, "haxe_libraries/deep.hxml"), "-cp vendor/deep\n", "utf8");
  writeJson(path.join(root, ".haxerc"), { version: "4.3.7", resolveLibs: "scoped" });
  writeFileSync(path.join(root, "haxe/Main.hx"), "class Main {}\n", "utf8");
  writeFileSync(path.join(root, "shared/Label.hx"), "class Label {}\n", "utf8");
  writeFileSync(path.join(root, "vendor/sample/Library.hx"), "class Library {}\n", "utf8");
  writeFileSync(path.join(root, "assets/message.txt"), "first\n", "utf8");
  writeJson(path.join(root, "schema/domain.json"), { version: 1 });
  return root;
}

test("the Haxe inputs include nested HXML, classpaths, resources, libraries of libraries, and extra inputs", () => {
  const root = fixture();
  try {
    assert.deepEqual(
      haxeInputPaths(discoverNextProject(root)).map((file) => path.relative(root, file)),
      [
        ".haxerc",
        "assets/message.txt",
        "build.hxml",
        "bun.lock",
        "bun.lockb",
        "haxe",
        "haxe_libraries",
        "haxe_libraries/deep.hxml",
        "haxe_libraries/sample.hxml",
        "haxelib.json",
        "lix.scope",
        "nested.hxml",
        "nextjshx.config.json",
        "package-lock.json",
        "package.json",
        "pnpm-lock.yaml",
        "schema/domain.json",
        "shared",
        "vendor/deep",
        "vendor/sample",
        "yarn.lock",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a symbolic link in an input folder does not stop the list", () => {
  const root = fixture();
  try {
    symlinkSync("sample.hxml", path.join(root, "haxe_libraries/alias.hxml"));
    assert.ok(
      haxeInputPaths(discoverNextProject(root)).includes(path.join(root, "haxe_libraries")),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a library file that is a symbolic link is still an input", () => {
  const root = fixture();
  try {
    const libraries = path.join(root, "haxe_libraries");
    rmSync(libraries, { recursive: true });
    mkdirSync(path.join(root, "libraries"));
    writeFileSync(path.join(root, "libraries/sample-1.0.hxml"), "-cp vendor/sample\n", "utf8");
    symlinkSync("sample-1.0.hxml", path.join(root, "libraries/sample.hxml"));
    symlinkSync("libraries", libraries);
    const inputs = haxeInputPaths(discoverNextProject(root)).map((file) => path.relative(root, file));
    assert.ok(inputs.includes("haxe_libraries/sample.hxml"), "the linked library file is listed");
    assert.ok(inputs.includes("vendor/sample"), "the sources of the linked library are listed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("HXML lines are read by the rules of Haxe", () => {
  // Haxe 4.3.7 accepts each of these lines. It gives an option the rest of its
  // line as one value, and a quote, a backslash or a # inside it is plain text.
  const lines: readonly (readonly [line: string, input: string])[] = [
    ["-cp my folder", "my folder"],
    ['-cp "quoted folder"', "quoted folder"],
    ["-cp 'single folder'", "single folder"],
    ["-cp it's", "it's"],
    ["-cp a#b", "a#b"],
    ["-cp back\\slash", "back\\slash"],
    ['"-cp whole line"', "whole line"],
    ["  -cp indented", "indented"],
    ["-p short", "short"],
    ["--class-path=equals", "equals"],
    ["-r assets/short.txt@short", "assets/short.txt"],
    ["-L deep", "vendor/deep"],
    ["in ner.hxml", "in ner.hxml"],
    ["# -cp comment\n-C sub\n-cp moved", "sub/moved"],
  ];
  for (const [line, input] of lines) {
    const root = fixture();
    try {
      writeFileSync(path.join(root, "build.hxml"), `${line}\n`, "utf8");
      const inputs = haxeInputPaths(discoverNextProject(root)).map((file) => path.relative(root, file));
      assert.ok(inputs.includes(input), `${line} gives ${input}, not ${inputs.join(", ")}`);
      assert.ok(!inputs.includes("comment"), "a comment names no input");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("a library inside the repository is an input", () => {
  const root = fixture();
  try {
    // lix puts the folder of `.haxerc` in SCOPE_DIR.
    writeFileSync(
      path.join(root, "haxe_libraries/deep.hxml"),
      "-cp ${SCOPE_DIR}/vendor/deep\n-cp ${NEXTJSHX_TEST_UNKNOWN}/lost\n",
      "utf8",
    );
    const inputs = haxeInputPaths(discoverNextProject(root)).map((file) => path.relative(root, file));
    assert.ok(inputs.includes("vendor/deep"), "the sources of the local library are listed");
    assert.ok(!inputs.some((file) => file.endsWith("lost")), "an unknown variable names no input");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a library file comes from the folder of .haxerc, as in lix", () => {
  const root = fixture();
  try {
    const app = path.join(root, "apps/web");
    mkdirSync(app, { recursive: true });
    for (const entry of [
      ".haxerc", "app", "build.hxml", "haxe", "haxe_libraries", "nested.hxml",
      "nextjshx.config.json", "node_modules", "package.json",
    ]) {
      renameSync(path.join(root, entry), path.join(app, entry));
    }
    writeJson(path.join(root, "package.json"), { name: "workspace", private: true, workspaces: ["apps/*"] });
    mkdirSync(path.join(root, "haxe_libraries"));
    writeFileSync(path.join(root, "haxe_libraries/sample.hxml"), "-cp other\n", "utf8");
    const discovery = discoverNextProject(app);
    assert.notEqual(discovery.workspaceRoot, discovery.packageRoot, "the app is one package of a workspace");
    const inputs = haxeInputPaths(discovery).map((file) => path.relative(discovery.workspaceRoot, file));
    assert.ok(inputs.includes("apps/web/haxe_libraries/sample.hxml"), "the library file of the app is read");
    assert.ok(!inputs.includes("haxe_libraries/sample.hxml"), "the library file of the workspace is not");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
