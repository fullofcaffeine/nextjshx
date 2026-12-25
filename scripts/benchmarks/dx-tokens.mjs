#!/usr/bin/env node
/**
 * Counts authored code tokens for the D1 density target in docs/vision.md.
 *
 * Why: D1 compares how much code a Haxe app needs with how much its
 * TypeScript twin needs. D1 reads the measured pairs that docs/vision.md
 * names; today that is Field Ledger. The Common Ground commerce showcase is a
 * supplementary pair, counted for context. The numbers must come from the
 * repository, not from a reviewer's notes.
 * What: for each pair of benchmarks/dx-areas.json, lists the authored files of
 * both apps with Git, puts each file in one area, and counts tokens,
 * non-comment lines, and import statements. A file that no rule covers fails
 * the run. It reports each pair and, for information only, the sum of all
 * pairs.
 * How: `npm run benchmark:dx-tokens [-- --json] [-- --files]`.
 * docs/dx-benchmark.md explains the rules for beginners.
 *
 * Shared files: the Haxe apps share examples/showcase-ui, but each twin has
 * its own copy of the primitives it uses. So each pair counts a shared Haxe
 * file once, and the combined total is the sum of the pairs: a shared file
 * counts once in each pair that uses it, like each twin's own copy. A shared
 * file must have the same area in every pair.
 *
 * Counting rules (the same on both sides):
 * - Comments and whitespace are not tokens.
 * - TS, TSX, and MJS: the leaf tokens of the TypeScript parser from the
 *   repository's locked `typescript` package. JSDoc comments are comments. A
 *   JSX text run is one token; a run of only whitespace is none. A template
 *   literal counts its head, middle, and tail pieces.
 * - Haxe: the lexer below. A string, regex, number, identifier, keyword, or
 *   operator is one token. `@:` is one token. An interpolated '...' string
 *   counts like a TS template: 1, plus 2 per `$name`, plus 1 and the
 *   expression's tokens per `${expr}`. HXX is lexed like JSX: `<`, name,
 *   attribute name, `=`, string, `{`, `}`, `/`, `>`, and one token per text run.
 * - CSS: identifiers, numbers with units, strings, hashes, and punctuation.
 *   A Haxe file in a styles area holds CSS in a string table. Each string of an
 *   array literal counts as CSS, and the code around the table counts as Haxe,
 *   so the table cannot look free.
 * - JSON: strings, numbers, true, false, null, and punctuation.
 * - A line is authored when a token covers part of it.
 * - An import statement is a TS import declaration or a Haxe `import` or
 *   `using` statement.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const AREA_MAP = "benchmarks/dx-areas.json";
const SELF = fileURLToPath(import.meta.url);
const ts = createRequire(import.meta.url)("typescript");

export class DxTokensFailure extends Error {}

// ------------------------------------------------------------------ Haxe lexer

const HAXE_OPERATORS = ["...", "->", "=>", "==", "!=", "<=", ">=", "&&", "||", "++", "--", "+=", "-=", "*=", "/=", "??", "?.", "<<"];
// After one of these tokens, `<` opens an HXX element. After a name, it compares
// or opens type parameters.
const HXX_AFTER = new Set(["", "return", "=", "(", ")", ",", "?", ":", "->", "=>", "[", "{", "&&", "||"]);
const isIdStart = (character) => /[A-Za-z_]/.test(character ?? "");
const isIdPart = (character) => /[A-Za-z0-9_]/.test(character ?? "");

// A text run token covers its text without the surrounding whitespace.
function textToken(src, start, end) {
  const text = src.slice(start, end);
  const from = start + (text.length - text.trimStart().length);
  return { text: "<text>", start: from, end: from + text.trim().length };
}

/** Returns the tokens of one Haxe module as `{ text, start, end }` records. */
export function lexHaxe(src) {
  const tokens = [];
  const n = src.length;
  let i = 0;
  const push = (text, start, end = i) => tokens.push({ text, start, end });
  const lastText = () => (tokens.length === 0 ? "" : tokens[tokens.length - 1].text);

  function skipTrivia() {
    for (;;) {
      while (i < n && /\s/.test(src[i])) i += 1;
      if (src.startsWith("//", i)) {
        while (i < n && src[i] !== "\n") i += 1;
      } else if (src.startsWith("/*", i)) {
        const close = src.indexOf("*/", i + 2);
        i = close === -1 ? n : close + 2;
      } else {
        return;
      }
    }
  }

  // A '...' string interpolates `$name` and `${expr}`; `$$` is a plain `$`.
  function lexString() {
    const quote = src[i];
    const start = i;
    const inner = [];
    let pieces = 0;
    i += 1;
    while (i < n && src[i] !== quote) {
      if (src[i] === "\\") {
        i += 2;
        continue;
      }
      if (quote === "'" && src[i] === "$") {
        if (src[i + 1] === "$") {
          i += 2;
          continue;
        }
        if (src[i + 1] === "{") {
          i += 2;
          const before = tokens.length;
          lexCode("}");
          i += 1;
          inner.push(...tokens.splice(before));
          pieces += 1;
          continue;
        }
        if (isIdStart(src[i + 1])) {
          i += 1;
          const nameStart = i;
          while (i < n && isIdPart(src[i])) i += 1;
          inner.push({ text: src.slice(nameStart, i), start: nameStart, end: i });
          pieces += 1;
          continue;
        }
      }
      i += 1;
    }
    const value = src.slice(start + 1, Math.min(i, n));
    i += 1;
    tokens.push({ text: src.slice(start, i), start, end: i, value, interpolated: pieces > 0 });
    tokens.push(...inner);
    for (let piece = 0; piece < pieces; piece += 1) push("<template-piece>", start);
  }

  function lexBraced() {
    push("{", i, i + 1);
    i += 1;
    lexCode("}");
    push("}", i, i + 1);
    i += 1;
  }

  // Lexes one HXX element that starts at `<`, with its children.
  function lexElement() {
    push("<", i, i + 1);
    i += 1;
    let start = i;
    while (i < n && /[A-Za-z0-9_.-]/.test(src[i])) i += 1;
    if (i > start) push(src.slice(start, i), start);
    for (;;) {
      skipTrivia();
      if (src.startsWith("/>", i)) {
        push("/", i, i + 1);
        push(">", i + 1, i + 2);
        i += 2;
        return;
      }
      if (src[i] === ">") {
        push(">", i, i + 1);
        i += 1;
        break;
      }
      if (src[i] === "{") {
        lexBraced();
        continue;
      }
      start = i;
      while (i < n && /[A-Za-z0-9_:-]/.test(src[i])) i += 1;
      if (i === start) {
        throw new DxTokensFailure(`HXX attribute parse error at offset ${i}: ${JSON.stringify(src.slice(i, i + 40))}`);
      }
      push(src.slice(start, i), start);
      skipTrivia();
      if (src[i] === "=") {
        push("=", i, i + 1);
        i += 1;
        skipTrivia();
        if (src[i] === '"' || src[i] === "'") lexString();
        else if (src[i] === "{") lexBraced();
      }
    }
    for (;;) {
      start = i;
      while (i < n && src[i] !== "<" && src[i] !== "{") i += 1;
      if (src.slice(start, i).trim() !== "") tokens.push(textToken(src, start, i));
      if (src[i] === "{") {
        lexBraced();
      } else if (src.startsWith("</", i)) {
        // TypeScript reports the `<` and `/` of a closing tag separately.
        push("<", i, i + 1);
        push("/", i + 1, i + 2);
        i += 2;
        start = i;
        while (i < n && src[i] !== ">") i += 1;
        if (i > start) push(src.slice(start, i), start);
        push(">", i, i + 1);
        i += 1;
        return;
      } else if (src[i] === "<") {
        lexElement();
      } else {
        return;
      }
    }
  }

  // Lexes code until `stop` at bracket depth 0, or to the end of the source.
  function lexCode(stop) {
    let depth = 0;
    for (;;) {
      skipTrivia();
      if (i >= n) return;
      const character = src[i];
      if (stop !== undefined && depth === 0 && character === stop) return;
      const start = i;
      if (character === '"' || character === "'") {
        lexString();
      } else if (character === "~" && src[i + 1] === "/") {
        i += 2;
        while (i < n && src[i] !== "/") i += src[i] === "\\" ? 2 : 1;
        i += 1;
        while (i < n && /[a-z]/.test(src[i])) i += 1;
        push(src.slice(start, i), start);
      } else if (character === "@") {
        i += src[i + 1] === ":" ? 2 : 1;
        push("@:", start);
        for (;;) {
          const nameStart = i;
          while (i < n && isIdPart(src[i])) i += 1;
          if (i > nameStart) push(src.slice(nameStart, i), nameStart);
          if (src[i] === "." && isIdStart(src[i + 1])) {
            push(".", i, i + 1);
            i += 1;
          } else {
            break;
          }
        }
        if (src[i] === "(") {
          push("(", i, i + 1);
          i += 1;
          lexCode(")");
          push(")", i, i + 1);
          i += 1;
        }
      } else if (/[0-9]/.test(character)) {
        while (i < n && /[0-9A-Fa-fxX._]/.test(src[i]) && !(src[i] === "." && src[i + 1] === ".")) i += 1;
        push(src.slice(start, i), start);
      } else if (isIdStart(character)) {
        while (i < n && isIdPart(src[i])) i += 1;
        const text = src.slice(start, i);
        const previous = lastText();
        push(text, start);
        if ((text === "import" || text === "using") && previous !== "@:" && previous !== ".") {
          tokens[tokens.length - 1].import = true;
        }
      } else if (character === "<" && (isIdStart(src[i + 1]) || src[i + 1] === ">") && HXX_AFTER.has(lastText())) {
        lexElement();
      } else {
        const text = HAXE_OPERATORS.find((operator) => src.startsWith(operator, i)) ?? character;
        i += text.length;
        push(text, start);
        if ("([{".includes(text)) depth += 1;
        if (")]}".includes(text)) depth -= 1;
      }
    }
  }

  lexCode(undefined);
  return tokens;
}

/**
 * Lexes a Haxe module that holds CSS in a string table. Each string that is
 * an element of an array literal becomes CSS tokens; every other token stays
 * a Haxe token.
 */
export function lexHaxeCssTable(src) {
  const tokens = lexHaxe(src);
  const brackets = [];
  return tokens.flatMap((token, index) => {
    if ("([{".includes(token.text)) brackets.push(token.text);
    if (")]}".includes(token.text)) brackets.pop();
    const element =
      token.value !== undefined &&
      !token.interpolated &&
      brackets.at(-1) === "[" &&
      ["[", ","].includes(tokens[index - 1]?.text) &&
      [",", "]"].includes(tokens[index + 1]?.text);
    if (!element) return [token];
    const offset = token.start + 1;
    return lexCss(token.value).map((css) => ({ ...css, start: offset + css.start, end: offset + css.end }));
  });
}

// --------------------------------------------------------------- TS lexer

const { SyntaxKind } = ts;
const IMPORT_PARENTS = new Set([SyntaxKind.ImportDeclaration, SyntaxKind.ImportEqualsDeclaration]);

/** Returns the leaf tokens of one TS, TSX, or MJS module. */
export function lexTs(fileName, src) {
  const kind = /\.[jt]sx$/.test(fileName) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true, kind);
  const tokens = [];
  function visit(node, parent) {
    // The parser attaches JSDoc comments to declarations. They are comments.
    if (node.kind >= SyntaxKind.FirstJSDocNode && node.kind <= SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(sourceFile);
    if (children.length > 0) {
      for (const child of children) visit(child, node);
      return;
    }
    if (node.kind === SyntaxKind.EndOfFileToken || node.kind === SyntaxKind.SyntaxList) return;
    if (node.kind === SyntaxKind.JsxText) {
      if (!node.containsOnlyTriviaWhiteSpaces) tokens.push(textToken(src, node.pos, node.end));
      return;
    }
    const token = { text: node.getText(sourceFile), start: node.getStart(sourceFile), end: node.getEnd() };
    if (node.kind === SyntaxKind.ImportKeyword && IMPORT_PARENTS.has(parent?.kind)) token.import = true;
    tokens.push(token);
  }
  visit(sourceFile, undefined);
  return tokens;
}

// ----------------------------------------------------------- CSS and JSON

const CSS_TOKEN =
  /\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|#[0-9A-Za-z_-]+|-?(?:\d*\.)?\d+[A-Za-z%]*|@?-{0,2}[A-Za-z_][A-Za-z0-9_-]*|::|\S/g;
const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?|true|false|null|[{}[\]:,]/g;

function regexTokens(src, pattern) {
  return [...src.matchAll(pattern)]
    .filter((match) => !match[0].startsWith("/*"))
    .map((match) => ({ text: match[0], start: match.index, end: match.index + match[0].length }));
}

export const lexCss = (src) => regexTokens(src, CSS_TOKEN);
export const lexJson = (src) => regexTokens(src, JSON_TOKEN);

/** Picks the lexer for one file. A Haxe file in a styles area is a CSS table. */
export function lexFile(file, src, areaKind) {
  if (file.endsWith(".hx")) return areaKind === "styles" ? lexHaxeCssTable(src) : lexHaxe(src);
  if (/\.(?:[cm]?[jt]s|[jt]sx)$/.test(file)) return lexTs(file, src);
  if (file.endsWith(".css")) return lexCss(src);
  if (file.endsWith(".json")) return lexJson(src);
  throw new DxTokensFailure(`${file}: no lexer for this file type; exclude it with a reason in ${AREA_MAP}`);
}

/** Counts the lines that some token covers. */
export function authoredLines(src, tokens) {
  const lineStarts = [0];
  for (let index = 0; index < src.length; index += 1) {
    if (src[index] === "\n") lineStarts.push(index + 1);
  }
  const lineOf = (offset) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (lineStarts[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  };
  const lines = new Set();
  for (const token of tokens) {
    const last = lineOf(Math.max(token.start, token.end - 1));
    for (let line = lineOf(token.start); line <= last; line += 1) lines.add(line);
  }
  return lines.size;
}

// ---------------------------------------------------------- area map

// CI writes the files of a "generated" area again and compares the bytes. They
// have their own row and stay out of Code, as the D1 rules say.
const AREA_KINDS = new Set(["feature", "support", "generated", "styles", "config"]);
// D1 reads only the measured pairs, the ones that docs/vision.md names. A
// supplementary pair is counted for context.
const PAIR_ROLES = new Set(["measured", "supplementary"]);
const SIDES = ["haxe", "twin"];
const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

// Patterns use the path syntax of config/test-lanes.json: `*` and `?` stay
// inside one folder, `**` crosses folders, and `**/` also matches no folder.
// This is a copy of that matcher, so that this frozen script holds every
// counting rule and a change to the test-lane tool cannot move a file.
export function compileMapPattern(pattern) {
  if (pattern === "" || pattern.startsWith("/") || pattern.includes("\\") || pattern.split("/").includes("..")) {
    throw new DxTokensFailure(`${AREA_MAP}: bad path pattern ${JSON.stringify(pattern)}`);
  }
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "*" && pattern[index + 1] === "*") {
      source += pattern[index + 2] === "/" ? "(?:.*/)?" : ".*";
      index += pattern[index + 2] === "/" ? 2 : 1;
    } else if (character === "*") {
      source += "[^/]*";
    } else if (character === "?") {
      source += "[^/]";
    } else {
      source += /[\\^$.*+?()[\]{}|]/.test(character) ? `\\${character}` : character;
    }
  }
  return new RegExp(`${source}$`);
}

function checkAreaMap(map) {
  const ids = new Set();
  for (const area of map.areas) {
    if (ids.has(area.id) || !AREA_KINDS.has(area.kind) || typeof area.title !== "string") {
      throw new DxTokensFailure(`${AREA_MAP}: area ${JSON.stringify(area.id)} needs a unique id, a title, and a known kind`);
    }
    ids.add(area.id);
  }
  if (!Array.isArray(map.pairs) || map.pairs.length === 0) throw new DxTokensFailure(`${AREA_MAP}: pairs must list at least one pair`);
  const pairIds = new Set();
  for (const pair of map.pairs) {
    if (typeof pair.id !== "string" || pair.id === "" || pairIds.has(pair.id) || typeof pair.title !== "string" || !PAIR_ROLES.has(pair.role)) {
      throw new DxTokensFailure(`${AREA_MAP}: pair ${JSON.stringify(pair.id)} needs a unique id, a title, and a role (measured or supplementary)`);
    }
    pairIds.add(pair.id);
    for (const id of SIDES) {
      const side = pair[id];
      const label = `${pair.id} ${id}`;
      if (side === undefined) throw new DxTokensFailure(`${AREA_MAP}: side ${label} is missing`);
      for (const root of side.roots) compileMapPattern(root);
      for (const entry of side.exclude) {
        if (typeof entry.reason !== "string" || entry.reason.trim() === "") {
          throw new DxTokensFailure(`${AREA_MAP}: ${label} exclusion ${entry.paths.join(", ")} needs a reason`);
        }
      }
      for (const rule of side.rules) {
        if (!ids.has(rule.area)) throw new DxTokensFailure(`${AREA_MAP}: ${label} rule names unknown area ${rule.area}`);
      }
    }
  }
}

/**
 * Puts each file in an area. Exclusions are checked first, then the rules in
 * order; the first matching pattern decides. A file that nothing covers, and
 * a pattern that covers no file, both fail.
 */
export function classifyFiles(files, side, label) {
  const patterns = [];
  const compile = (list) =>
    list.map((pattern) => {
      const entry = { pattern, regex: compileMapPattern(pattern), used: false };
      patterns.push(entry);
      return entry;
    });
  const matches = (entries, file) => {
    const hit = entries.find((entry) => entry.regex.test(file));
    if (hit !== undefined) hit.used = true;
    return hit !== undefined;
  };
  const exclusions = side.exclude.map((entry) => ({ reason: entry.reason, patterns: compile(entry.paths) }));
  const rules = side.rules.map((rule) => ({ area: rule.area, patterns: compile(rule.paths) }));
  const counted = [];
  const excluded = [];
  const unclassified = [];
  for (const file of files) {
    const exclusion = exclusions.find((entry) => matches(entry.patterns, file));
    if (exclusion !== undefined) {
      excluded.push({ path: file, reason: exclusion.reason });
      continue;
    }
    const rule = rules.find((entry) => matches(entry.patterns, file));
    if (rule === undefined) unclassified.push(file);
    else counted.push({ path: file, area: rule.area });
  }
  const problems = [];
  if (unclassified.length > 0) {
    problems.push(
      `${label}: no area rule or exclusion covers ${unclassified.join(", ")}. ` +
        `Add each file to an area, or to an exclusion with a reason, in ${AREA_MAP}.`,
    );
  }
  const stale = patterns.filter((entry) => !entry.used).map((entry) => entry.pattern);
  if (stale.length > 0) {
    problems.push(`${label}: these patterns cover no file: ${stale.join(", ")}. Remove or fix them in ${AREA_MAP}.`);
  }
  if (problems.length > 0) throw new DxTokensFailure(problems.join("\n"));
  return { counted, excluded };
}

/**
 * Lists the tracked and untracked, not ignored, files under the roots. Git
 * finds the repository from `root`: a Git hook's GIT_DIR or GIT_INDEX_FILE
 * must not point it at another repository or index.
 */
export function gitFiles(roots, root = ROOT) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const result = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...roots], {
    cwd: root,
    encoding: "utf8",
    env,
    maxBuffer: 1 << 26,
  });
  if (result.error !== undefined || result.status !== 0) {
    throw new DxTokensFailure(`git ls-files failed: ${result.error?.message ?? result.stderr.trim()}`);
  }
  const files = new Set(result.stdout.split("\0").filter((file) => file !== ""));
  return [...files].filter((file) => fs.existsSync(path.join(root, file))).sort(compareText);
}

// ---------------------------------------------------------- measurement

const emptyTotals = () => ({ tokens: 0, lines: 0, imports: 0, files: 0 });

function addTotals(totals, file) {
  totals.tokens += file.tokens;
  totals.lines += file.lines;
  totals.imports += file.imports;
  totals.files += 1;
}

const ratio = (haxe, twin) => (twin === 0 ? null : Number((haxe / twin).toFixed(4)));

/**
 * Lists the files that more than one pair counts on the same side. Each such
 * file must have one area in every pair, so the per-area sums stay meaningful.
 */
function sharedFiles(files) {
  const byFile = new Map();
  for (const file of files) {
    const key = `${file.side}\0${file.path}`;
    byFile.set(key, [...(byFile.get(key) ?? []), file]);
  }
  const shared = [];
  for (const copies of byFile.values()) {
    if (copies.length < 2) continue;
    const areas = [...new Set(copies.map((copy) => copy.area))];
    if (areas.length > 1) {
      const where = copies.map((copy) => `${copy.area} in ${copy.pair}`).join(", ");
      throw new DxTokensFailure(`${AREA_MAP}: ${copies[0].path} has more than one area (${where}). Give a shared file one area in every pair.`);
    }
    const [first] = copies;
    shared.push({ side: first.side, path: first.path, area: first.area, tokens: first.tokens, pairs: copies.map((copy) => copy.pair) });
  }
  return shared;
}

// ------------------------------------------------- excluded code in use
//
// An exclusion says that a pair does not use a file, so the file does not
// count. A counted file that uses an excluded code file would make that code
// free. So measure() fails, and names both files, when that happens.

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const CODE_FILE = /\.(?:hx|[cm]?[jt]sx?)$/;

// The Haxe package of a module under a `haxe/` source root, such as `showcase.ui`.
function haxePackage(file) {
  const start = file.lastIndexOf("/haxe/");
  return start === -1 ? null : file.slice(start + "/haxe/".length, file.lastIndexOf("/")).split("/").join(".");
}

// Returns a check for whether a source names an excluded code file: by its
// Haxe module path, by its bare type name from a module that sees the package
// (the same package, or a wildcard import of it), by a wildcard import of its
// package in an import.hx, by its package export, or by
// a relative import of its file name. The bare-name check reads identifier
// tokens, so a comment or string that mentions the name does not count.
function referenceCheck(file, root) {
  const name = path.basename(file).replace(/\.[^.]+$/, "");
  if (file.endsWith(".hx")) {
    const pkg = haxePackage(file);
    const modulePath = new RegExp(`\\b${escapeRegex(pkg === null ? name : `${pkg}.${name}`)}\\b`);
    return (text, counted) => {
      if (modulePath.test(text)) return true;
      if (pkg === null || !counted.endsWith(".hx")) return false;
      const texts = lexHaxe(text).map((token) => token.text);
      const wildcard = texts.join(" ").includes(`import ${pkg.split(".").join(" . ")} . * ;`);
      // An import.hx gives its imports to every module of its package and below,
      // so a wildcard there can hide a use in another file. Name each module.
      if (wildcard && path.basename(counted) === "import.hx") return true;
      return (haxePackage(counted) === pkg || wildcard) && texts.includes(name);
    };
  }
  const patterns = [new RegExp(`["']\\.\\.?/(?:[^"'\\n]*/)?${escapeRegex(name)}(?:\\.tsx?)?["']`)];
  for (let dir = path.dirname(file); dir !== "."; dir = path.dirname(dir)) {
    const manifest = path.join(root, dir, "package.json");
    if (!fs.existsSync(manifest)) continue;
    const pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
    for (const [key, target] of Object.entries(pkg.exports ?? {})) {
      if (target === `./${path.relative(dir, file)}`) patterns.push(new RegExp(`["']${escapeRegex(pkg.name + key.slice(1))}["']`));
    }
    break;
  }
  return (text) => patterns.some((pattern) => pattern.test(text));
}

/**
 * Lists each counted code file that names a code file that the same pair
 * excludes, as "pair: counted -> excluded". Exclusions are per pair: a
 * primitive that one pair excludes can count in another pair. A package.json
 * export map declares files; it does not use them.
 */
export function referencesToExcludedCode(report, root = ROOT) {
  const findings = [];
  for (const excludedFile of report.excluded.filter((entry) => CODE_FILE.test(entry.path))) {
    const uses = referenceCheck(excludedFile.path, root);
    const sameApp = (counted) => counted.pair === excludedFile.pair && counted.side === excludedFile.side;
    for (const file of report.files.filter((counted) => sameApp(counted) && CODE_FILE.test(counted.path))) {
      const text = fs.readFileSync(path.join(root, file.path), "utf8");
      if (uses(text, file.path)) findings.push(`${excludedFile.pair}: ${file.path} -> ${excludedFile.path}`);
    }
  }
  return findings;
}

/**
 * Measures every pair of the area map and returns a deterministic report:
 * one table per pair and the combined table, which is the sum of the pairs.
 */
export function measure({ root = ROOT, map = JSON.parse(fs.readFileSync(path.join(root, AREA_MAP), "utf8")), listFiles = gitFiles } = {}) {
  checkAreaMap(map);
  const kindOf = new Map(map.areas.map((area) => [area.id, area.kind]));
  const files = [];
  const excluded = [];
  for (const pair of map.pairs) {
    for (const side of SIDES) {
      const classified = classifyFiles(listFiles(pair[side].roots, root), pair[side], `${pair.id} ${side}`);
      for (const { path: file, area } of classified.counted) {
        const src = fs.readFileSync(path.join(root, file), "utf8");
        const tokens = lexFile(file, src, kindOf.get(area));
        files.push({
          pair: pair.id,
          side,
          path: file,
          area,
          tokens: tokens.length,
          lines: authoredLines(src, tokens),
          imports: tokens.filter((token) => token.import === true).length,
        });
      }
      excluded.push(...classified.excluded.map((entry) => ({ pair: pair.id, side, ...entry })));
    }
  }
  const uses = referencesToExcludedCode({ files, excluded }, root);
  if (uses.length > 0) {
    throw new DxTokensFailure(
      `a counted file uses a code file that its pair excludes in ${AREA_MAP}, so that code would count as free. ` +
        `Give the excluded file an area in that pair, or stop using it:\n${uses.map((use) => `  ${use}`).join("\n")}`,
    );
  }
  const shared = sharedFiles(files);
  const total = (subset, areaIds) => {
    const result = { haxe: emptyTotals(), twin: emptyTotals() };
    for (const file of subset) if (areaIds.includes(file.area)) addTotals(result[file.side], file);
    return { ...result, ratio: ratio(result.haxe.tokens, result.twin.tokens) };
  };
  const label = (areas) => areas.map((area) => area.title.split(" ")[0]).join(", ");
  const code = map.areas.filter((area) => area.kind === "feature" || area.kind === "support");
  const boundary = map.areas.filter((area) => area.boundary === true);
  const generated = map.areas.filter((area) => area.kind === "generated");
  const groups = [
    ["code", `Code: areas ${label(code)}`, code],
    ...(generated.length === 0
      ? []
      : [["codeAndGenerated", `Code and generated: also ${label(generated)}`, [...code, ...generated]]]),
    ["boundary", `Boundary: areas ${label(boundary)}`, boundary],
    ["all", `All: areas ${label(map.areas)}`, map.areas],
  ];
  const codeIds = code.map((area) => area.id);
  const tables = (subset) => ({
    areas: map.areas.map((area) => ({ ...area, ...total(subset, [area.id]) })),
    groups: groups.map(([id, title, areas]) => ({ id, title, ...total(subset, areas.map((area) => area.id)) })),
  });
  const mostImports = (subset, side) => {
    const candidates = subset.filter((file) => file.side === side && codeIds.includes(file.area));
    const best = candidates.reduce((top, file) => (file.imports > top.imports ? file : top), { path: null, imports: 0 });
    return { path: best.path, imports: best.imports };
  };
  return {
    pairs: map.pairs.map((pair) => {
      const subset = files.filter((file) => file.pair === pair.id);
      return {
        id: pair.id,
        title: pair.title,
        role: pair.role,
        ...tables(subset),
        mostImports: { haxe: mostImports(subset, "haxe"), twin: mostImports(subset, "twin") },
      };
    }),
    combined: tables(files),
    shared,
    files,
    excluded,
  };
}

// ---------------------------------------------------------------- output

export function formatReport(report, { files = false } = {}) {
  const lines = [];
  const tables = [...report.pairs, report.combined];
  const width = Math.max(...tables.flatMap((table) => [...table.areas, ...table.groups]).map((row) => row.title.length)) + 2;
  const cell = (value, size) => String(value).padStart(size);
  const row = (title, item) =>
    title.padEnd(width) +
    cell(item.haxe.tokens, 7) +
    cell(item.twin.tokens, 7) +
    cell(item.ratio === null ? "-" : item.ratio.toFixed(2), 7) +
    cell(item.haxe.lines, 12) +
    cell(item.twin.lines, 12) +
    cell(item.haxe.imports, 14) +
    cell(item.twin.imports, 14);
  const table = (heading, item) => {
    lines.push("");
    lines.push(heading);
    lines.push(
      "Area".padEnd(width) +
        cell("Haxe", 7) +
        cell("Twin", 7) +
        cell("Ratio", 7) +
        cell("Haxe lines", 12) +
        cell("Twin lines", 12) +
        cell("Haxe imports", 14) +
        cell("Twin imports", 14),
    );
    for (const area of item.areas) lines.push(row(area.title, area));
    lines.push("");
    for (const group of item.groups) lines.push(row(group.title, group));
  };
  lines.push("Authored code tokens. Each pair compares a Haxe app with its TypeScript twin. D1 reads only the measured pairs.");
  const roleLabel = { measured: "measured pair, read by D1", supplementary: "supplementary pair, not a D1 measure" };
  for (const pair of report.pairs) {
    table(`${pair.title} (${roleLabel[pair.role]}): Haxe app and TypeScript twin`, pair);
    const most = (side) => `${pair.mostImports[side].imports} in ${pair.mostImports[side].path ?? "no file"}`;
    lines.push(`Most imports in one code file: Haxe ${most("haxe")}; twin ${most("twin")}`);
  }
  table(`Combined: the sum of all ${report.pairs.length} pairs (informational, not a D1 measure)`, report.combined);
  lines.push("");
  for (const side of SIDES) {
    const shared = report.shared.filter((file) => file.side === side);
    const tokens = shared.reduce((sum, file) => sum + file.tokens, 0);
    lines.push(
      shared.length === 0
        ? `Shared ${side} files: none.`
        : `Shared ${side} files: ${shared.length} files, ${tokens} tokens. Each pair that uses one counts it once, like each twin's own copy.`,
    );
  }
  lines.push(`Excluded files: ${report.excluded.length}. Add --files to list every file and each exclusion reason.`);
  if (files) {
    const pairWidth = Math.max(...report.pairs.map((pair) => pair.id.length)) + 1;
    lines.push("");
    lines.push(`${cell("Tokens", 7)}${cell("Lines", 7)}${cell("Imports", 9)}  ${"Pair".padEnd(pairWidth)} ${"Area".padEnd(9)} File`);
    for (const file of report.files) {
      lines.push(`${cell(file.tokens, 7)}${cell(file.lines, 7)}${cell(file.imports, 9)}  ${file.pair.padEnd(pairWidth)} ${file.area.padEnd(9)} ${file.path}`);
    }
    lines.push("");
    for (const entry of report.excluded) lines.push(`excluded  ${entry.pair}  ${entry.path}: ${entry.reason}`);
  }
  return `${lines.join("\n")}\n`;
}

function main(args) {
  const unknown = args.filter((arg) => arg !== "--json" && arg !== "--files");
  if (unknown.length > 0) throw new DxTokensFailure(`unknown option ${unknown[0]}; expected --json or --files`);
  const report = measure();
  process.stdout.write(args.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report, { files: args.includes("--files") }));
}

if (process.argv[1] === SELF) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof DxTokensFailure)) throw error;
    console.error(`[dx-tokens] ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
