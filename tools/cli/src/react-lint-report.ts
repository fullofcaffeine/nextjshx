/**
 * What the React lint process reads and prints.
 *
 * The CLI starts `react-lint-runner.ts` as a child process, because the ESLint
 * API is asynchronous and loads code from the application. Both sides use the
 * types of this file, and the CLI checks what the process printed before it
 * uses it: a report that is not exactly this shape never counts as a pass.
 */
export const REACT_LINT_RULES = Object.freeze([
  "react-hooks/exhaustive-deps",
  "react-hooks/purity",
  "react-hooks/rules-of-hooks",
] as const);

export type ReactLintRule = (typeof REACT_LINT_RULES)[number];

export interface ReactLintRequest {
  /** The application package. `files` are relative to it. */
  readonly root: string;
  /** The absolute entry file of each lint package. */
  readonly modules: {
    readonly eslint: string;
    readonly parser: string;
    readonly plugin: string;
  };
  readonly files: readonly string[];
}

export interface ReactLintFinding {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly rule: ReactLintRule;
  readonly message: string;
}

/** A file that ESLint could not check, for example after a parse error. */
export interface ReactLintUnchecked {
  readonly file: string;
  readonly message: string;
}

export interface ReactLintReport {
  /** Each file for which ESLint returned a result, in the requested order. */
  readonly files: readonly string[];
  readonly findings: readonly ReactLintFinding[];
  readonly unchecked: readonly ReactLintUnchecked[];
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

function position(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function finding(value: unknown): ReactLintFinding | null {
  const item = record(value);
  const rule = REACT_LINT_RULES.find((name) => name === item?.rule);
  return item !== null &&
    rule !== undefined &&
    typeof item.file === "string" &&
    typeof item.message === "string" &&
    position(item.line) &&
    position(item.column)
    ? Object.freeze({
        file: item.file,
        line: item.line,
        column: item.column,
        rule,
        message: item.message,
      })
    : null;
}

function unchecked(value: unknown): ReactLintUnchecked | null {
  const item = record(value);
  return item !== null &&
    typeof item.file === "string" &&
    typeof item.message === "string"
    ? Object.freeze({ file: item.file, message: item.message })
    : null;
}

function every<T>(
  value: unknown,
  decode: (item: unknown) => T | null,
): readonly T[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const items = value.map(decode).filter((item): item is T => item !== null);
  return items.length === value.length ? Object.freeze(items) : null;
}

/**
 * The report in `text`, or null when it is not a complete report about exactly
 * the files `expected`.
 */
export function parseReactLintReport(
  text: string,
  expected: readonly string[],
): ReactLintReport | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    return null;
  }
  const report = record(decoded);
  const files = every(report?.files, (item) =>
    typeof item === "string" ? item : null,
  );
  const findings = every(report?.findings, finding);
  const failed = every(report?.unchecked, unchecked);
  if (
    files === null ||
    findings === null ||
    failed === null ||
    files.length !== expected.length ||
    files.some((file, index) => file !== expected[index]) ||
    [...findings, ...failed].some((item) => !expected.includes(item.file))
  ) {
    return null;
  }
  return Object.freeze({ files, findings, unchecked: failed });
}
