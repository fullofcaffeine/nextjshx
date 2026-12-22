import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { ReactLintFinding, ReactLintRequest } from "./react-lint-report.js";

/** The process that runs ESLint, next to this module in the built CLI. */
export const REACT_LINT_RUNNER = fileURLToPath(
  new URL("./react-lint-runner.js", import.meta.url),
);

/**
 * The packages that check React's Hook rules in generated code. The
 * application installs them, as it installs TypeScript. The tests run both
 * ESLint majors. Many Next applications still have 9, and ESLint 10 asks for
 * Node.js 20.19 or newer, while the oldest one that Next supports is 20.9.
 */
export const REACT_LINT_PACKAGES = Object.freeze([
  Object.freeze({ key: "eslint", name: "eslint", majors: [9, 10] }),
  Object.freeze({
    key: "parser",
    name: "@typescript-eslint/parser",
    majors: [8],
  }),
  Object.freeze({
    key: "plugin",
    name: "eslint-plugin-react-hooks",
    majors: [7],
  }),
] as const);

export const REACT_LINT_REQUIREMENT = REACT_LINT_PACKAGES.map(
  ({ name, majors }) => `${name} ${majors.join(" or ")}`,
).join(", ");

export const REACT_LINT_INSTALL =
  "Install them as development dependencies, for example: npm install " +
  "--save-dev eslint@10 @typescript-eslint/parser@8 " +
  "eslint-plugin-react-hooks@7 (use eslint@9 with a Node.js older than 20.19)";

export interface InstalledReactLint {
  /** Null unless every package has a supported version. */
  readonly modules: ReactLintRequest["modules"] | null;
  /** Each package with its version, "missing", or why it cannot be loaded. */
  readonly found: string;
}

/** Look for the lint packages in the application, then in its workspace. */
export function installedReactLint(
  roots: readonly string[],
): InstalledReactLint {
  const entries: Record<string, string> = {};
  const found = REACT_LINT_PACKAGES.map(({ key, name, majors }) => {
    const root = roots.find((candidate) =>
      existsSync(path.join(candidate, "node_modules", name, "package.json")),
    );
    if (root === undefined) {
      return `${name} missing`;
    }
    let version: unknown;
    try {
      const manifest: unknown = JSON.parse(
        readFileSync(
          path.join(root, "node_modules", name, "package.json"),
          "utf8",
        ),
      );
      version =
        typeof manifest === "object" && manifest !== null
          ? (manifest as { readonly version?: unknown }).version
          : undefined;
      if (typeof version !== "string") {
        return `${name} without a version`;
      }
      if (majors.some((major) => (version as string).startsWith(`${major}.`))) {
        entries[key] = createRequire(path.join(root, "package.json")).resolve(
          name,
        );
      }
      return `${name} ${version}`;
    } catch (error) {
      const code =
        error instanceof Error && "code" in error ? String(error.code) : "";
      return `${name} ${typeof version === "string" ? version : ""} cannot be loaded ${code}`
        .replace(/\s+/g, " ")
        .trim();
    }
  }).join("; ");
  const { eslint, parser, plugin } = entries;
  return Object.freeze({
    modules:
      eslint === undefined || parser === undefined || plugin === undefined
        ? null
        : Object.freeze({ eslint, parser, plugin }),
    found,
  });
}

/** Declaration files have no code to check, and other files are no modules. */
export function isLintedModule(file: string): boolean {
  return /\.[cm]?[jt]sx?$/.test(file) && !/\.d\.[cm]?ts$/.test(file);
}

const SHOWN_FINDINGS = 20;

/**
 * One line for each finding. `authored` names the Haxe source of a generated
 * file, or null when the CLI does not know it.
 */
export function describeFindings(
  findings: readonly ReactLintFinding[],
  authored: (file: string) => string | null,
): string {
  const lines = findings.slice(0, SHOWN_FINDINGS).map((finding) => {
    const source = authored(finding.file);
    return (
      `${finding.file}:${finding.line}:${finding.column} ${finding.rule}: ` +
      `${finding.message}${source === null ? "" : ` (from ${source})`}`
    );
  });
  const hidden = findings.length - lines.length;
  return [...lines, ...(hidden > 0 ? [`and ${hidden} more`] : [])].join("\n");
}
