import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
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
