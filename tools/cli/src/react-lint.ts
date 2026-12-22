import { existsSync, readFileSync, realpathSync } from "node:fs";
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

/** The newest supported major of each package. */
export const REACT_LINT_INSTALL =
  "Install them as development dependencies, for example: npm install " +
  "--save-dev " +
  REACT_LINT_PACKAGES.map(
    ({ name, majors }) => `${name}@${Math.max(...majors)}`,
  ).join(" ") +
  " (use eslint@9 with a Node.js older than 20.19)";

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
    try {
      const manifest: unknown = JSON.parse(
        readFileSync(
          path.join(root, "node_modules", name, "package.json"),
          "utf8",
        ),
      );
      const version =
        typeof manifest === "object" &&
        manifest !== null &&
        "version" in manifest &&
        typeof manifest.version === "string"
          ? manifest.version
          : "without a version";
      if (majors.some((major) => version.startsWith(`${major}.`))) {
        entries[key] = createRequire(path.join(root, "package.json")).resolve(
          name,
        );
      }
      return `${name} ${version}`;
    } catch (error) {
      const code =
        error instanceof Error && "code" in error ? ` (${error.code})` : "";
      return `${name} cannot be loaded${code}`;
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

/**
 * What a failed lint process printed, without the folders of this machine. A
 * crash prints a stack with absolute paths, and logs can be public.
 */
export function withoutMachinePaths(
  text: string,
  folders: readonly (readonly [folder: string, shown: string])[],
): string {
  return folders
    .flatMap(([folder, shown]) => [
      [folder, shown] as const,
      [existsSync(folder) ? realpathSync.native(folder) : folder, shown] as const,
    ])
    .sort(([left], [right]) => right.length - left.length)
    .reduce((result, [folder, shown]) => result.replaceAll(folder, shown), text);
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
