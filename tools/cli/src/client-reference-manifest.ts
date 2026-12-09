/**
 * Reads Turbopack client-reference manifests as data, never as code.
 *
 * Why: `nextjshx boundaries` measures the client chunks of each generated
 * adapter from `.next/server/app/**\/page_client-reference-manifest.js`. The
 * file is JavaScript that Next runs at server start. NextJsHx must not run
 * build output to inspect it, so it accepts only the exact shapes that Next
 * writes and decodes them with a closed grammar.
 *
 * What: two shapes, both written by Turbopack.
 * - JSON form (the 16.4 line): a fixed first line, then
 *   `globalThis.__RSC_MANIFEST[<json string>] = <json object>;`.
 * - Compact form (the 16.5 line, `client_reference_manifest.rs` and
 *   `chunk_tables.rs` in Next's `crates/next-core`): an arrow-function wrapper
 *   that declares string and list tables (`p0`, `s`, `r`, `l`), two fixed
 *   factories (`e`, `n`), and `const m = <object>;`, then assigns `m`. Values
 *   are JSON literals, table references (`s[i]`, `l[i]`), runs (`r(a,b,...)`),
 *   and factory calls (`e(id,chunks)`, `n(id,chunks,!0)`).
 * Any other line, helper, identifier, or expression is an unsupported shape.
 *
 * How: the decoder checks each line against the template, parses expressions
 * with a small recursive parser, and evaluates table references and factory
 * calls itself. It returns plain JSON data or the reason the shape is unknown.
 */

/** JSON data decoded from a manifest. Functions and `undefined` cannot occur. */
export type ManifestValue =
  | string
  | number
  | boolean
  | null
  | readonly ManifestValue[]
  | { readonly [key: string]: ManifestValue };

export type ManifestObject = { readonly [key: string]: ManifestValue };

export type ClientReferenceManifestDecoding =
  | {
      readonly status: "decoded";
      readonly form: "turbopack-json" | "turbopack-compact";
      /** The page key, such as `/leaf/page`. */
      readonly entry: string;
      readonly manifest: ManifestObject;
    }
  | {
      readonly status: "unsupported";
      /** Where the shape left the known template, for the diagnostic. */
      readonly detail: string;
    };

// JSON form, as Turbopack writes it for the 16.4 line.
const JSON_FIRST_LINE = "globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};";
const JSON_ASSIGNMENT_PREFIX = "globalThis.__RSC_MANIFEST[";

// Compact form, as Turbopack writes it for the 16.5 line. These lines are
// copied byte for byte from the generator; a changed byte is a new shape.
const COMPACT_FIRST_LINE = "(() => {";
const COMPACT_LAST_LINE = "})();";
const RUNS_DECLARATION =
  "const r = (...a) => { const parts = []; for (let i = 0; i < a.length; i += 2) parts.push(s.slice(a[i], a[i] + a[i + 1])); return parts.length === 1 ? parts[0] : [].concat(...parts); };";
const FACTORY_DECLARATION =
  'const e = (id, chunks, async = false) => ({ id, name: "*", chunks, async }), n = (id, chunks, async) => ({ "*": e(id, chunks, async) });';
// Appends `?dpl=<id>` to chunk URLs at run time. It changes no static chunk
// path, so the decoded data is the same with or without it.
const DEPLOYMENT_ID_LINES = [
  "const q = `?dpl=${process.env.NEXT_DEPLOYMENT_ID}`, d = new Map();",
  "for (const v of Object.values(m.clientModules)) { let c = d.get(v.chunks); if (!c) d.set(v.chunks, c = v.chunks.map((x) => typeof x === 'string' ? x + q : [x[0] + q, x[1], x[2]])); v.chunks = c; }",
] as const;
const COMPACT_ASSIGNMENT_PREFIX = "(globalThis.__RSC_MANIFEST ??= {})[";
const COMPACT_ASSIGNMENT_SUFFIX = "] = m;";

const MAX_DEPTH = 32;
const INDEX = /0|[1-9][0-9]*/y;
const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
const IDENTIFIER = /[A-Za-z_$][A-Za-z0-9_$]*/y;

/** Thrown inside the decoder when the input leaves the known template. */
class ManifestShapeError extends Error {}

interface Cursor {
  readonly text: string;
  readonly line: string;
  index: number;
}

interface Tables {
  readonly strings: readonly string[];
  readonly lists: readonly (readonly ManifestValue[])[];
  /** `s[i]`, `l[i]`, and `r(...)` are allowed only in the compact form. */
  readonly references: boolean;
  /** Factory calls are allowed only in the manifest expression. */
  readonly factories: boolean;
}

const JSON_ONLY: Tables = Object.freeze({
  strings: [],
  lists: [],
  references: false,
  factories: false,
});

function isManifestObject(value: ManifestValue): value is ManifestObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isList(value: ManifestValue): value is readonly ManifestValue[] {
  return Array.isArray(value);
}

function shapeError(cursor: Cursor, expected: string): never {
  const found = cursor.text.slice(cursor.index, cursor.index + 24);
  throw new ManifestShapeError(
    `${cursor.line}, column ${cursor.index + 1}: expected ${expected}, found ${found === "" ? "the end of the line" : JSON.stringify(found)}`,
  );
}

function expect(cursor: Cursor, literal: string): void {
  if (!cursor.text.startsWith(literal, cursor.index)) {
    shapeError(cursor, JSON.stringify(literal));
  }
  cursor.index += literal.length;
}

function accept(cursor: Cursor, literal: string): boolean {
  if (!cursor.text.startsWith(literal, cursor.index)) {
    return false;
  }
  cursor.index += literal.length;
  return true;
}

function sticky(cursor: Cursor, pattern: RegExp): string | null {
  pattern.lastIndex = cursor.index;
  const match = pattern.exec(cursor.text);
  if (match === null) {
    return null;
  }
  cursor.index += match[0].length;
  return match[0];
}

function expectEnd(cursor: Cursor): void {
  if (cursor.index !== cursor.text.length) {
    shapeError(cursor, "the end of the line");
  }
}

/** A JSON string literal, decoded with JSON.parse after an exact scan. */
function parseString(cursor: Cursor): string {
  if (cursor.text[cursor.index] !== '"') {
    shapeError(cursor, "a JSON string");
  }
  let end = cursor.index + 1;
  while (end < cursor.text.length && cursor.text[end] !== '"') {
    end += cursor.text[end] === "\\" ? 2 : 1;
  }
  if (end >= cursor.text.length) {
    shapeError(cursor, "a closed JSON string");
  }
  const literal = cursor.text.slice(cursor.index, end + 1);
  let decoded: unknown;
  try {
    // The one decoded boundary: a JSON string token, scanned above, that
    // JSON.parse only unescapes. Its type is checked on the next line.
    decoded = JSON.parse(literal);
  } catch {
    shapeError(cursor, "a valid JSON string");
  }
  if (typeof decoded !== "string") {
    shapeError(cursor, "a JSON string");
  }
  cursor.index = end + 1;
  return decoded;
}

function parseIndex(cursor: Cursor): number {
  const digits = sticky(cursor, INDEX);
  const value = digits === null ? Number.NaN : Number(digits);
  if (!Number.isSafeInteger(value)) {
    shapeError(cursor, "a table index");
  }
  return value;
}

function tableEntry<T>(cursor: Cursor, table: readonly T[], name: string): T {
  const start = cursor.index;
  const index = parseIndex(cursor);
  expect(cursor, "]");
  const value = table[index];
  if (value === undefined) {
    cursor.index = start;
    shapeError(cursor, `an index below ${table.length} for ${name}`);
  }
  return value;
}

/** `r(start,length,...)`: the runs `s[start..start+length]`, concatenated. */
function parseRuns(cursor: Cursor, tables: Tables): readonly ManifestValue[] {
  const values: string[] = [];
  do {
    const start = parseIndex(cursor);
    expect(cursor, ",");
    const length = parseIndex(cursor);
    if (length === 0 || start + length > tables.strings.length) {
      shapeError(cursor, `a run inside the ${tables.strings.length} strings of s`);
    }
    values.push(...tables.strings.slice(start, start + length));
  } while (accept(cursor, ","));
  expect(cursor, ")");
  return Object.freeze(values);
}

/** `e(id,chunks)` or `n(id,chunks)`, with `,!0` for an async module. */
function parseFactory(
  cursor: Cursor,
  tables: Tables,
  factory: "e" | "n",
  depth: number,
): ManifestValue {
  const id =
    cursor.text[cursor.index] === '"'
      ? parseString(cursor)
      : Number(sticky(cursor, NUMBER) ?? shapeError(cursor, "a module id"));
  expect(cursor, ",");
  const chunks = parseExpression(cursor, tables, depth + 1);
  if (!isList(chunks)) {
    shapeError(cursor, "a chunk list");
  }
  const async = accept(cursor, ",!0");
  expect(cursor, ")");
  const entry: ManifestObject = Object.freeze({ id, name: "*", chunks, async });
  return factory === "e" ? entry : Object.freeze({ "*": entry });
}

function parseExpression(cursor: Cursor, tables: Tables, depth: number): ManifestValue {
  if (depth > MAX_DEPTH) {
    shapeError(cursor, `an expression at most ${MAX_DEPTH} levels deep`);
  }
  const character = cursor.text[cursor.index];
  if (character === "{") {
    cursor.index += 1;
    const entries: [string, ManifestValue][] = [];
    if (!accept(cursor, "}")) {
      do {
        const key = parseString(cursor);
        expect(cursor, ":");
        entries.push([key, parseExpression(cursor, tables, depth + 1)]);
      } while (accept(cursor, ","));
      expect(cursor, "}");
    }
    // fromEntries defines own properties, so a "__proto__" key stays data.
    return Object.freeze(Object.fromEntries(entries));
  }
  if (character === "[") {
    cursor.index += 1;
    const values: ManifestValue[] = [];
    if (!accept(cursor, "]")) {
      do {
        values.push(parseExpression(cursor, tables, depth + 1));
      } while (accept(cursor, ","));
      expect(cursor, "]");
    }
    return Object.freeze(values);
  }
  if (character === '"') {
    return parseString(cursor);
  }
  const number = sticky(cursor, NUMBER);
  if (number !== null) {
    return Number(number);
  }
  const start = cursor.index;
  const name = sticky(cursor, IDENTIFIER);
  switch (name) {
    case "true":
      return true;
    case "false":
      return false;
    case "null":
      return null;
    case "s":
      if (tables.references) {
        expect(cursor, "[");
        return tableEntry(cursor, tables.strings, "s");
      }
      break;
    case "l":
      if (tables.references) {
        expect(cursor, "[");
        return tableEntry(cursor, tables.lists, "l");
      }
      break;
    case "r":
      if (tables.references) {
        expect(cursor, "(");
        return parseRuns(cursor, tables);
      }
      break;
    case "e":
    case "n":
      if (tables.factories) {
        expect(cursor, "(");
        return parseFactory(cursor, tables, name, depth);
      }
      break;
    default:
      break;
  }
  cursor.index = start;
  return shapeError(
    cursor,
    tables.factories
      ? "a JSON value, s[i], l[i], r(...), e(...), or n(...)"
      : tables.references
        ? "a JSON value, s[i], l[i], or r(...)"
        : "a JSON value",
  );
}

/** `const p0 = "<dir>", p1 = "<dir>";`, numbered from 0 in order. */
function parsePrefixes(cursor: Cursor): readonly string[] {
  expect(cursor, "const ");
  const prefixes: string[] = [];
  do {
    expect(cursor, `p${prefixes.length} = `);
    prefixes.push(parseString(cursor));
  } while (accept(cursor, ", "));
  expect(cursor, ";");
  expectEnd(cursor);
  return Object.freeze(prefixes);
}

/** `const s = [p0+"a.js","b.js"];` */
function parseStrings(cursor: Cursor, prefixes: readonly string[]): readonly string[] {
  expect(cursor, "const s = [");
  const strings: string[] = [];
  do {
    if (accept(cursor, "p")) {
      const start = cursor.index;
      const index = parseIndex(cursor);
      const prefix = prefixes[index];
      if (prefix === undefined) {
        cursor.index = start;
        shapeError(cursor, `a prefix index below ${prefixes.length}`);
      }
      expect(cursor, "+");
      strings.push(prefix + parseString(cursor));
    } else {
      strings.push(parseString(cursor));
    }
  } while (accept(cursor, ","));
  expect(cursor, "];");
  expectEnd(cursor);
  return Object.freeze(strings);
}

function lineCursor(lines: readonly string[], index: number): Cursor {
  return { text: lines[index] ?? "", line: `line ${index + 1}`, index: 0 };
}

/** The lines without the trailing empty lines that the template leaves. */
function contentLines(source: string): readonly string[] {
  const lines = source.split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

/** `<prefix><json string><suffix>`, which names the page. */
function parseAssignmentEntry(cursor: Cursor, prefix: string): string {
  expect(cursor, prefix);
  return parseString(cursor);
}

/** The manifest expression, which must evaluate to an object. */
function parseManifest(cursor: Cursor, tables: Tables): ManifestObject {
  const start = cursor.index;
  const value = parseExpression(cursor, tables, 0);
  if (!isManifestObject(value)) {
    cursor.index = start;
    shapeError(cursor, "a manifest object");
  }
  return value;
}

function decodeJsonForm(lines: readonly string[]): ClientReferenceManifestDecoding {
  if (lines.length !== 2) {
    throw new ManifestShapeError(`the JSON form has 2 lines, found ${lines.length}`);
  }
  const cursor = lineCursor(lines, 1);
  const entry = parseAssignmentEntry(cursor, JSON_ASSIGNMENT_PREFIX);
  expect(cursor, "] = ");
  const manifest = parseManifest(cursor, JSON_ONLY);
  expect(cursor, ";");
  expectEnd(cursor);
  return Object.freeze({ status: "decoded", form: "turbopack-json", entry, manifest });
}

/** `const l = [[s[0]],r(0,20)];`: every entry is a chunk list. */
function parseLists(cursor: Cursor, strings: readonly string[]): readonly (readonly ManifestValue[])[] {
  expect(cursor, "const l = ");
  const start = cursor.index;
  // `l` cannot refer to its own entries, so the list table is empty here.
  const declared = parseExpression(
    cursor,
    { strings, lists: [], references: true, factories: false },
    0,
  );
  const lists = isList(declared) ? declared.filter(isList) : [];
  if (!isList(declared) || lists.length !== declared.length) {
    cursor.index = start;
    shapeError(cursor, "a list of chunk lists");
  }
  expect(cursor, ";");
  expectEnd(cursor);
  return Object.freeze(lists);
}

function decodeCompactForm(lines: readonly string[]): ClientReferenceManifestDecoding {
  let index = 1;
  let prefixes: readonly string[] = [];
  let strings: readonly string[] = [];
  let lists: readonly (readonly ManifestValue[])[] = [];
  if (lines[index]?.startsWith("const p0 = ")) {
    prefixes = parsePrefixes(lineCursor(lines, index));
    index += 1;
  }
  if (lines[index]?.startsWith("const s = [")) {
    strings = parseStrings(lineCursor(lines, index), prefixes);
    index += 1;
  }
  if (lines[index] === RUNS_DECLARATION) {
    index += 1;
  }
  if (lines[index]?.startsWith("const l = [")) {
    lists = parseLists(lineCursor(lines, index), strings);
    index += 1;
  }
  const factories = lineCursor(lines, index);
  expect(factories, FACTORY_DECLARATION);
  expectEnd(factories);
  index += 1;

  const body = lineCursor(lines, index);
  expect(body, "const m = ");
  const manifest = parseManifest(body, { strings, lists, references: true, factories: true });
  expect(body, ";");
  expectEnd(body);
  index += 1;

  if (lines[index] === DEPLOYMENT_ID_LINES[0]) {
    const loop = lineCursor(lines, index + 1);
    expect(loop, DEPLOYMENT_ID_LINES[1]);
    expectEnd(loop);
    index += 2;
  }
  const assignment = lineCursor(lines, index);
  const entry = parseAssignmentEntry(assignment, COMPACT_ASSIGNMENT_PREFIX);
  expect(assignment, COMPACT_ASSIGNMENT_SUFFIX);
  expectEnd(assignment);
  index += 1;

  const last = lineCursor(lines, index);
  expect(last, COMPACT_LAST_LINE);
  expectEnd(last);
  if (index + 1 !== lines.length) {
    throw new ManifestShapeError(`line ${index + 2}: expected the end of the file after ${JSON.stringify(COMPACT_LAST_LINE)}`);
  }
  return Object.freeze({ status: "decoded", form: "turbopack-compact", entry, manifest });
}

/** Decodes a client-reference manifest without executing any of it. */
export function decodeClientReferenceManifest(source: string): ClientReferenceManifestDecoding {
  const lines = contentLines(source);
  try {
    if (lines[0] === JSON_FIRST_LINE) {
      return decodeJsonForm(lines);
    }
    if (lines[0] === COMPACT_FIRST_LINE) {
      return decodeCompactForm(lines);
    }
    throw new ManifestShapeError(
      `line 1: expected ${JSON.stringify(JSON_FIRST_LINE)} or ${JSON.stringify(COMPACT_FIRST_LINE)}`,
    );
  } catch (error) {
    if (error instanceof ManifestShapeError) {
      return Object.freeze({ status: "unsupported", detail: error.message });
    }
    throw error;
  }
}
