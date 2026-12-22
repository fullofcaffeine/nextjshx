import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runProcess } from "../src/process.js";
import {
  type ReactLintReport,
  parseReactLintReport,
} from "../src/react-lint-report.js";
import {
  REACT_LINT_RUNNER,
  installedReactLint,
  isLintedModule,
  withoutMachinePaths,
} from "../src/react-lint.js";

const PACKAGES = path.dirname(
  path.dirname(createRequire(import.meta.url).resolve("eslint/package.json")),
);

// Each module is code that a generated file could hold. None has "use client".
const MODULES = Object.freeze({
  "src-gen/Clean.tsx": `import { useCallback } from "react";
export function useClean(id: string): () => string {
  return useCallback(() => id, [id]);
}
`,
  "src-gen/Conditional.tsx": `import { useState } from "react";
export function Conditional(props: { on: boolean }) {
  if (props.on) {
    useState(0);
  }
  return <p>text</p>;
}
`,
  "src-gen/Dependency.jsx": `import { useCallback } from "react";
export function useDependency(id) {
  return useCallback(() => id, []);
}
`,
  "src-gen/StoredList.ts": `import { useMemo } from "react";
export function useStoredList(value: number): number {
  const list: readonly number[] = [value];
  return useMemo(() => value * 2, list);
}
`,
  "src-gen/Impure.tsx": `export function Impure() {
  return <p>{Math.random()}</p>;
}
`,
  "src-gen/Disabled.ts": `/* eslint-disable */
import { useState } from "react";
export function useDisabled(on: boolean) {
  // eslint-disable-next-line react-hooks/rules-of-hooks
  if (on) useState(0);
}
`,
  "src-gen/ServerLoop.ts": `import { Db } from "./Db";
export function copyAll(ids: string[]) {
  for (const id of ids) Db.useTx(id);
}
`,
});

function lint(
  eslint: string,
  modules: Readonly<Record<string, string>>,
): { readonly version: string; readonly report: ReactLintReport } {
  const root = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), "nextjshx-react-lint-")),
  );
  try {
    mkdirSync(path.join(root, "node_modules/@typescript-eslint"), {
      recursive: true,
    });
    mkdirSync(path.join(root, "src-gen"));
    for (const [name, source] of [
      ["eslint", eslint],
      ["@typescript-eslint/parser", "@typescript-eslint/parser"],
      ["eslint-plugin-react-hooks", "eslint-plugin-react-hooks"],
    ] as const) {
      symlinkSync(
        path.join(PACKAGES, source),
        path.join(root, "node_modules", name),
        "dir",
      );
    }
    // An application configuration that switches the rules off has no effect.
    writeFileSync(
      path.join(root, "eslint.config.js"),
      'module.exports = [{ ignores: ["**/*"] }, { rules: { "react-hooks/rules-of-hooks": "off" } }];\n',
    );
    for (const [file, source] of Object.entries(modules)) {
      writeFileSync(path.join(root, file), source);
    }
    const installed = installedReactLint([root]);
    assert(installed.modules !== null, installed.found);
    const files = Object.keys(modules);
    writeFileSync(
      path.join(root, "request.json"),
      JSON.stringify({ root, modules: installed.modules, files }),
    );
    const result = runProcess({
      command: process.execPath,
      args: [REACT_LINT_RUNNER, "request.json"],
      cwd: root,
      source: "react-lint",
    });
    assert.equal(result.exitCode, 0, result.stderr);
    const report = parseReactLintReport(result.stdout, files);
    assert(report !== null, result.stdout);
    return { version: installed.found, report };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

for (const [major, eslint] of [
  ["9", "eslint-v9"],
  ["10", "eslint"],
] as const) {
  test(`the lint process applies the three Hook rules with ESLint ${major}`, () => {
    const { version, report } = lint(eslint, {
      ...MODULES,
      "src-gen/Broken.tsx": "export const = ;\n",
    });
    assert.match(version, new RegExp(`^eslint ${major}\\.`));
    assert.deepEqual(
      report.findings.map(({ file, line, rule }) => [file, line, rule]),
      [
        ["src-gen/Conditional.tsx", 4, "react-hooks/rules-of-hooks"],
        ["src-gen/Dependency.jsx", 3, "react-hooks/exhaustive-deps"],
        // The rule cannot read a stored list, so it reports the list and value.
        ["src-gen/StoredList.ts", 4, "react-hooks/exhaustive-deps"],
        ["src-gen/StoredList.ts", 4, "react-hooks/exhaustive-deps"],
        ["src-gen/Impure.tsx", 2, "react-hooks/purity"],
        ["src-gen/Disabled.ts", 5, "react-hooks/rules-of-hooks"],
        // Known limit: any name of the form useX counts as a Hook. This one is
        // in a loop, and in a function that is no component: two findings.
        ["src-gen/ServerLoop.ts", 3, "react-hooks/rules-of-hooks"],
        ["src-gen/ServerLoop.ts", 3, "react-hooks/rules-of-hooks"],
      ],
    );
    assert.deepEqual(
      report.unchecked.map((item) => item.file),
      ["src-gen/Broken.tsx"],
    );
    assert(report.findings.every((item) => !item.message.includes("\n")));
    assert.match(
      report.findings.find((item) => item.file === "src-gen/Impure.tsx")
        ?.message ?? "",
      /Math\.random/,
    );
  });
}

test("the lint reads each kind of module, but no declaration, map, or inventory", () => {
  assert.deepEqual(
    [
      "a.ts",
      "a.tsx",
      "a.js",
      "a.jsx",
      "a.mts",
      "a.cjs",
      "a.d.ts",
      "a.d.mts",
      "a.js.map",
      "a.json",
      ".genes-output-index.tsx-0.manifest",
    ].filter(isLintedModule),
    ["a.ts", "a.tsx", "a.js", "a.jsx", "a.mts", "a.cjs"],
  );
});

test("the report of a crash names no folder of the machine", () => {
  assert.equal(
    withoutMachinePaths("ENOENT /w/app/src-gen/a.ts at /w/tool/run.js /w/x", [
      ["/w", "<workspace>"],
      ["/w/app", "<app>"],
      ["/w/tool", "<nextjshx>"],
    ]),
    "ENOENT <app>/src-gen/a.ts at <nextjshx>/run.js <workspace>/x",
  );
});
