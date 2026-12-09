#!/usr/bin/env node
/**
 * Asks the Haxe compiler editor questions inside and outside HXX, for D7.
 *
 * Why: D7 in docs/vision.md says that completion, hover, and go-to-definition
 * work in HXX in VS Code with the Haxe extension. That extension sends each
 * question to the Haxe compiler through the compiler's JSON-RPC display
 * protocol (`haxe <build.hxml> --display '<request>'`). This script sends the
 * same requests without an editor, so anyone can repeat the measurement.
 * What: a fixed list of questions about Field Ledger
 * (examples/todoapp-next). The control questions are in plain Haxe code. When
 * a control question fails, the failure is not caused by HXX. The HXX
 * questions ask about a component tag, a prop, and an embedded `{expr}`. Some
 * questions replace a part of the file first, as an editor buffer does while
 * the user types. The compiler then reads the `contents` field of the request
 * instead of the file on disk.
 * Each question is asked in two modes. Cold: a new compiler process answers
 * it. Warm: a compilation server answers it, as in an editor. An editor keeps
 * one server running (`haxe --wait <port>`) and sends each request through it
 * (`haxe --connect <port> ...`). After a build, the server keeps the typed
 * modules, and for a display request it types again only the field under the
 * cursor, from the new syntax, without the @:build macros. For each warm
 * question, the script starts a new server on a free port, builds once
 * through it with the same build file, asks the question, and stops the
 * server. One server for all questions is not enough: an answer then depends
 * on the questions before it. For example, after the top-level completion in
 * `render`, later answers are cold answers, and the next build through that
 * server fails.
 * How: `npm run benchmark:d7-editor [-- --json] [-- --hxml <file>]
 * [-- --mode cold|warm] [-- --record <file>]`. The default build file is the
 * compiler session that `nextjshx generate` writes
 * (.nextjshx/toolchain/nextjshx.hxml). The script runs `generate` first when
 * that file is missing. `--hxml` selects another build file, for example one
 * that uses a candidate genes-ts fix. `--mode` asks in one mode only.
 * `--record` also saves the answers of both modes (the parts that the
 * verdicts read), so that `npm run test:d7-editor` can judge them again
 * without Haxe. docs/dx-benchmark.md records the results.
 *
 * Verdicts are exact. A completion list must hold an item with the expected
 * name and kind. A hover must give the expected type, item kind, and name, and
 * the declaration position of the symbol. A definition must point at the
 * expected file and range. A text match on the whole answer is not enough: a
 * hover on the markup string itself also has the type String, and the
 * generated `TodoListPage.href` is also a field called `href`.
 *
 * Positions: Haxe display offsets count Unicode code points, not bytes or
 * UTF-16 units. Field Ledger has characters such as "—" and "“" before some
 * questions, so the difference matters. The declaration positions in an answer
 * (`pos.min`, `pos.max`) also count code points.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SELF = fileURLToPath(import.meta.url);
export const EXAMPLE = path.join(ROOT, "examples/todoapp-next");
const TOOLCHAIN_HXML = ".nextjshx/toolchain/nextjshx.hxml";
const HAXE = path.join(ROOT, "node_modules/.bin/haxe");
/** The answers of the last recorded run, which `npm run test:d7-editor` judges again without Haxe. */
export const RECORDING = path.join(ROOT, "benchmarks/d7-editor-answers.json");
/** The two ways to ask a question: a new compiler process, or a compilation server after a build. */
export const MODES = Object.freeze(["cold", "warm"]);
const readExampleFile = (file) => fs.readFileSync(path.resolve(EXAMPLE, file), "utf8");

const DETAIL = "haxe/todoapp/app/TodoDetailPage.hx";
const PROBE = "haxe/todoapp/client/FailureRecoveryProbe.hx";
const TODO = "haxe/todoapp/domain/Todo.hx";
const LINK = "../../src/nextjs/raw/components/Link.hx";
const LINK_PROPS = "../../src/nextjs/raw/components/LinkProps.hx";

export class D7EditorFailure extends Error {}

/** The known defect of the controls in `render` on a warm server (cause 6 in docs/dx-benchmark.md). */
const WARM_ASYNC = "genes-ts cause 6, a warm server types the @:async function `render` again without the Async macro";

/**
 * The questions. `at` is a text that occurs once in `file`; the cursor goes
 * `delta` code points after its start. `edit` replaces a text that occurs once
 * before the question.
 *
 * `expect` is exact:
 * - completion: the `kind` and `name` of an item that the list must hold;
 * - hover: the `type`, item `kind`, and `name` of the answer, and the
 *   `declaration` span that the answer must give as the symbol position;
 * - definition: the `location` span that the answer must point at.
 * `blocker`, when given, names for a mode (`cold` or `warm`) the known defect
 * that makes the question fail today in that mode; the report shows it next
 * to a failing answer of that mode.
 *
 * A span is a text in a file: `at` occurs once in `file`; `from` (default:
 * all of `at`) occurs once in `at` and starts the span; the span ends at the
 * end of `from`, or with `through`, at the end of the first `through` after
 * the start.
 *
 * Each expectation is what the compiler answers for the same symbol in plain
 * Haxe code, checked on 2026-12-04. A definition points at the declared name;
 * a hover gives the whole declaration of the field or type. For the fields and
 * types, the Field Ledger session gives these answers through an edited buffer
 * with plain references (`Link`, `todo.title`,
 * `(null : LinkComponentProps).href`, ...). For a function, a parameter, or a
 * local variable, it does not: genes-ts drops their name positions (cause 5
 * in docs/dx-benchmark.md), so the session answers the whole function, `[null]`,
 * or the whole statement. Those expectations come from plain Haxe without that
 * defect: the Field Ledger session without `genes.js.Async` (function and
 * parameter), and a project without genes-ts (local variable).
 */
export const QUERIES = Object.freeze([
  {
    id: "control.completion.field",
    group: "control",
    kind: "completion",
    what: "field after `todo.`",
    file: DETAIL,
    at: "todo.completed ?",
    delta: 6,
    expect: { kind: "ClassField", name: "note" },
  },
  {
    id: "control.completion.field-typing",
    group: "control",
    kind: "completion",
    what: "field after a just-typed `todo.`",
    file: DETAIL,
    edit: { from: 'todo.completed ? "Complete" : "Open";', to: "todo.;" },
    at: "todo.;",
    delta: 5,
    expect: { kind: "ClassField", name: "note" },
  },
  {
    id: "control.completion.toplevel",
    group: "control",
    kind: "completion",
    what: "identifier `todo` in `switch todo`",
    file: DETAIL,
    at: "switch todo {",
    delta: 9,
    expect: { kind: "Local", name: "params" },
    blocker: { warm: WARM_ASYNC },
  },
  {
    id: "control.hover.field",
    group: "control",
    kind: "hover",
    what: "field `completed`",
    file: DETAIL,
    at: "todo.completed ?",
    delta: 7,
    expect: {
      type: "Bool",
      kind: "ClassField",
      name: "completed",
      declaration: { file: TODO, at: "final completed:Bool;" },
    },
  },
  {
    id: "control.definition.function",
    group: "control",
    kind: "definition",
    what: "function `find`",
    file: DETAIL,
    at: "find(params.id);\n\t\treturn",
    delta: 1,
    expect: { location: { file: "haxe/todoapp/persistence/TodoStore.hx", at: "function find(", from: "find" } },
    blocker: { cold: "genes-ts cause 5, the Async macro drops the function name position", warm: WARM_ASYNC },
  },
  {
    id: "control.definition.parameter",
    group: "control",
    kind: "definition",
    what: "parameter `todo`",
    file: DETAIL,
    at: "todo.completed ?",
    delta: 1,
    expect: { location: { file: DETAIL, at: "static function renderTodo(todo:Todo)", from: "todo" } },
    blocker: { cold: "genes-ts cause 5, the Async macro drops the parameter name position" },
  },
  {
    id: "hxx.completion.tag",
    group: "hxx",
    kind: "completion",
    what: "tag name `<Link`",
    file: DETAIL,
    at: "<Link className",
    delta: 3,
    expect: { kind: "Type", name: "Link" },
  },
  {
    id: "hxx.completion.tag-typing",
    group: "hxx",
    kind: "completion",
    what: "just-typed tag name `<FailurePr`",
    file: DETAIL,
    edit: { from: "<FailureProbe recordTitle", to: "<FailurePr recordTitle" },
    at: "<FailurePr recordTitle",
    delta: 10,
    expect: { kind: "Local", name: "FailureProbe" },
  },
  {
    id: "hxx.completion.prop",
    group: "hxx",
    kind: "completion",
    what: "prop name `recordTitle`",
    file: DETAIL,
    at: "recordTitle={todo.title}",
    delta: 3,
    expect: { kind: "ClassField", name: "recordTitle" },
  },
  {
    id: "hxx.completion.expr-field",
    group: "hxx",
    kind: "completion",
    what: "field in `{todo.title}`",
    file: DETAIL,
    at: "<h2>{todo.title}",
    delta: 12,
    expect: { kind: "ClassField", name: "note" },
  },
  {
    id: "hxx.completion.expr-field-typing",
    group: "hxx",
    kind: "completion",
    what: "field after a just-typed `{todo.}`",
    file: DETAIL,
    edit: { from: "<h2>{todo.title}</h2>", to: "<h2>{todo.}</h2>" },
    at: "<h2>{todo.}",
    delta: 10,
    expect: { kind: "ClassField", name: "note" },
  },
  {
    id: "hxx.completion.expr-toplevel",
    group: "hxx",
    kind: "completion",
    what: "identifier `state` in `{state}`",
    file: DETAIL,
    at: "<dd>{state}",
    delta: 7,
    expect: { kind: "Local", name: "todo" },
  },
  {
    id: "hxx.hover.tag",
    group: "hxx",
    kind: "hover",
    what: "tag `Link`",
    file: DETAIL,
    at: "<Link className",
    delta: 2,
    expect: {
      type: "Class<nextjs.raw.components.Link>",
      kind: "Type",
      name: "Link",
      declaration: { file: LINK, at: "extern class Link {", from: "class Link {", through: "\n}" },
    },
  },
  {
    id: "hxx.hover.prop",
    group: "hxx",
    kind: "hover",
    what: "prop `href`",
    file: DETAIL,
    at: "href={TodoListPage",
    delta: 1,
    expect: {
      type: "EitherType<String, LinkUrlObject>",
      kind: "ClassField",
      name: "href",
      declaration: { file: LINK_PROPS, at: "final href:EitherType<RouteInfer, LinkUrlObject>;" },
    },
  },
  {
    id: "hxx.hover.expr",
    group: "hxx",
    kind: "hover",
    what: "field `title` in `{todo.title}`",
    file: DETAIL,
    at: "<h2>{todo.title}",
    delta: 11,
    expect: {
      type: "String",
      kind: "ClassField",
      name: "title",
      declaration: { file: TODO, at: "final title:String;" },
    },
  },
  {
    id: "hxx.definition.tag",
    group: "hxx",
    kind: "definition",
    what: "extern tag `Link`",
    file: DETAIL,
    at: "<Link className",
    delta: 2,
    expect: { location: { file: LINK, at: "extern class Link {", from: "Link" } },
  },
  {
    id: "hxx.definition.local-tag",
    group: "hxx",
    kind: "definition",
    what: "local tag `FailureProbe`",
    file: DETAIL,
    at: "<FailureProbe recordTitle",
    delta: 3,
    expect: {
      location: { file: DETAIL, at: "final FailureProbe = FailureRecoveryProbe.client();", from: "FailureProbe" },
    },
  },
  {
    id: "hxx.definition.prop",
    group: "hxx",
    kind: "definition",
    what: "prop `recordTitle`",
    file: DETAIL,
    at: "recordTitle={todo.title}",
    delta: 3,
    expect: { location: { file: PROBE, at: "final recordTitle:String;", from: "recordTitle" } },
  },
  {
    id: "hxx.definition.expr",
    group: "hxx",
    kind: "definition",
    what: "field `title` in `{todo.title}`",
    file: DETAIL,
    at: "<h2>{todo.title}",
    delta: 11,
    expect: { location: { file: TODO, at: "final title:String;", from: "title" } },
  },
  {
    id: "hxx.definition.prop-value",
    group: "hxx",
    kind: "definition",
    what: "`TodoListPage` in a prop value",
    file: DETAIL,
    at: "href={TodoListPage",
    delta: 8,
    expect: {
      location: { file: "haxe/todoapp/app/TodoListPage.hx", at: "class TodoListPage {", from: "TodoListPage" },
    },
  },
]);

const METHODS = Object.freeze({
  completion: "display/completion",
  hover: "display/hover",
  definition: "display/definition",
});

/** Index of the only occurrence of `needle`; fails when it is missing or repeated. */
export function uniqueIndex(text, needle, label) {
  const index = text.indexOf(needle);
  if (index < 0) throw new D7EditorFailure(`${label}: text not found: ${JSON.stringify(needle)}`);
  if (text.indexOf(needle, index + 1) >= 0) {
    throw new D7EditorFailure(`${label}: text occurs more than once: ${JSON.stringify(needle)}`);
  }
  return index;
}

/** Haxe display offsets count code points. */
export function codePointOffset(text, utf16Index) {
  return [...text.slice(0, utf16Index)].length;
}

/** Line (0-based) and character (code points) of a UTF-16 index, as in a Haxe range. */
function locate(text, index) {
  const lines = text.slice(0, index).split("\n");
  return { line: lines.length - 1, character: [...lines[lines.length - 1]].length };
}

/**
 * Resolves a span (see QUERIES) to its file, its code-point offsets `min` and
 * `max`, and its Haxe range `start` and `end`. A missing or repeated text
 * fails, so a changed Field Ledger file cannot move an expectation silently.
 */
export function resolveSpan(span, readFile, label) {
  const text = readFile(span.file);
  const at = uniqueIndex(text, span.at, label);
  const begin = span.from === undefined ? at : at + uniqueIndex(span.at, span.from, `${label} start`);
  let end = begin + (span.from ?? span.at).length;
  if (span.through !== undefined) {
    const through = text.indexOf(span.through, begin);
    if (through < 0) throw new D7EditorFailure(`${label}: text not found: ${JSON.stringify(span.through)}`);
    end = through + span.through.length;
  }
  return {
    file: span.file,
    min: codePointOffset(text, begin),
    max: codePointOffset(text, end),
    start: locate(text, begin),
    end: locate(text, end),
  };
}

/** `file:line:column-line:column` of a Haxe range: 1-based, the last column included. */
export function rangeText(file, range) {
  return `${file}:${range.start.line + 1}:${range.start.character + 1}-${range.end.line + 1}:${range.end.character}`;
}

/** The buffer the editor would send, the cursor offset in it, and the resolved expectation. */
export function prepareQuery(query, readFile) {
  const original = readFile(query.file);
  let contents = original;
  if (query.edit !== undefined) {
    const at = uniqueIndex(original, query.edit.from, `${query.id} edit`);
    contents = original.slice(0, at) + query.edit.to + original.slice(at + query.edit.from.length);
  }
  const cursor = uniqueIndex(contents, query.at, query.id) + query.delta;
  const before = contents.slice(0, cursor).split("\n");
  const params = { file: query.file, offset: codePointOffset(contents, cursor), wasAutoTriggered: false };
  if (query.edit !== undefined) params.contents = contents;
  const request = { jsonrpc: "2.0", id: 1, method: METHODS[query.kind], params };
  const { expect } = query;
  let target = null;
  let expected;
  if (query.kind === "definition") {
    target = resolveSpan(expect.location, readFile, `${query.id} expected location`);
    expected = rangeText(target.file, target);
  } else if (query.kind === "hover") {
    target = resolveSpan(expect.declaration, readFile, `${query.id} expected declaration`);
    expected = `${expect.kind} \`${expect.name}\`: ${expect.type}, declared at ${rangeText(target.file, target)}`;
  } else {
    expected = `a list with ${expect.kind} \`${expect.name}\``;
  }
  return {
    request,
    expected,
    location: `${query.file}:${before.length}:${[...before[before.length - 1]].length + 1}`,
    target,
  };
}

function itemName(item) {
  const args = item?.args ?? {};
  return args.field?.name ?? args.name ?? args.path?.typeName ?? args.type?.path?.typeName ?? null;
}

/** The declaration position of a hover item: a field's, or a type's or variable's own. */
function itemPos(item) {
  return item?.args?.field?.pos ?? item?.args?.pos ?? null;
}

/**
 * Short text of a Haxe display type, as an editor shows it: `Bool`,
 * `EitherType<String, LinkUrlObject>`, `() -> String`.
 */
export function typeText(type) {
  if (type === null || type === undefined) return "no type";
  const args = type.args ?? {};
  switch (type.kind) {
    case "TInst":
    case "TEnum":
    case "TType":
    case "TAbstract": {
      const params = args.params ?? [];
      return params.length === 0 ? args.path.typeName : `${args.path.typeName}<${params.map(typeText).join(", ")}>`;
    }
    case "TFun": {
      const shown = args.args.map((arg) => `${arg.opt ? "?" : ""}${arg.name ? `${arg.name}:` : ""}${typeText(arg.t)}`);
      return `(${shown.join(", ")}) -> ${typeText(args.ret)}`;
    }
    case "TAnonymous":
      return `{ ${args.fields.map((field) => `${field.name}:${typeText(field.type)}`).join(", ")} }`;
    default:
      // TMono and TDynamic: their kind is enough to tell them from an expected type.
      return type.kind;
  }
}

function shortError(output, example) {
  const line = output.split("\n").find((entry) => entry.trim().length > 0) ?? "(no output)";
  return line.split(`${example}${path.sep}`).join("").split(`${ROOT}${path.sep}`).join("").trim();
}

function relativeFile(file, example) {
  return path.relative(example, path.resolve(example, file));
}

function shorten(text) {
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

/** Reads one compiler output: `{ error }` with a short message, or `{ result }`. */
export function parseAnswer(output, example = EXAMPLE) {
  const line = output.split("\n").find((entry) => entry.startsWith('{"jsonrpc"'));
  if (line === undefined) return { error: shortError(output, example) };
  const response = JSON.parse(line);
  if (response.error !== undefined) {
    // A compilation server (`haxe --connect`) puts the compiler message in `data`.
    const detail = Array.isArray(response.error.data) ? response.error.data[0]?.message : undefined;
    return { error: shortError(String(detail ?? response.error.message ?? ""), example) };
  }
  return { result: response.result?.result ?? null };
}

/** A completion works when the list holds an item with the expected kind and name. */
export function judgeCompletion(expect, result) {
  const items = Array.isArray(result?.items) ? result.items : [];
  if (items.length === 0) return { works: false, actual: "no completion items" };
  const kinds = [...new Set(items.map((item) => item.kind))];
  const shown = kinds.length > 3 ? `${kinds.slice(0, 3).join(", ")}, …` : kinds.join(", ");
  const works = items.some((item) => item.kind === expect.kind && itemName(item) === expect.name);
  const namesake = works ? undefined : items.find((item) => itemName(item) === expect.name);
  const other = namesake === undefined ? "" : ` (has ${namesake.kind} \`${expect.name}\`)`;
  const verb = works ? "includes" : "lacks";
  return { works, actual: `${items.length} items (${shown}); ${verb} ${expect.kind} \`${expect.name}\`${other}` };
}

/**
 * A hover works when the answer has the expected type, item kind, and name,
 * and gives the resolved `declaration` span as the symbol position.
 * `readFile` only shows that position as lines in `actual`.
 */
export function judgeHover(expect, result, declaration, { example = EXAMPLE, readFile = readExampleFile } = {}) {
  if (result === null) return { works: false, actual: "null (no hover)" };
  const item = result.item ?? {};
  const name = itemName(item);
  const type = typeText(item.type);
  const pos = itemPos(item);
  const declared =
    pos !== null &&
    relativeFile(pos.file, example) === relativeFile(declaration.file, example) &&
    pos.min === declaration.min &&
    pos.max === declaration.max;
  const works = item.kind === expect.kind && name === expect.name && type === expect.type && declared;
  let at = "";
  if (pos !== null) {
    const file = relativeFile(pos.file, example);
    at = `, declared at ${file} code points ${pos.min}-${pos.max}`;
    try {
      const text = readFile(file);
      const index = (offset) => [...text].slice(0, offset).join("").length;
      const range = { start: locate(text, index(pos.min)), end: locate(text, index(pos.max)) };
      at = `, declared at ${rangeText(file, range)}`;
    } catch {
      // The file is not readable here (for example a library outside the repository); keep the offsets.
    }
  }
  return { works, actual: `${item.kind ?? "item"} \`${shorten(name ?? "?")}\`: ${type}${at}` };
}

/** A definition works when one location is the resolved `location` span: the same file and range. */
export function judgeDefinition(result, location, { example = EXAMPLE } = {}) {
  const locations = Array.isArray(result) ? result.filter((entry) => entry !== null) : [];
  if (locations.length === 0) return { works: false, actual: `no location (${JSON.stringify(result)})` };
  const same = (a, b) => a.line === b.line && a.character === b.character;
  const works = locations.some(
    (entry) =>
      relativeFile(entry.file, example) === relativeFile(location.file, example) &&
      same(entry.range.start, location.start) &&
      same(entry.range.end, location.end),
  );
  const first = locations[0];
  return { works, actual: rangeText(relativeFile(first.file, example), first.range) };
}

/**
 * Decides whether one answer works. `target` is the resolved expectation from
 * `prepareQuery` (a declaration for a hover, a location for a definition).
 * Returns `{ works, actual }`; `actual` is a short human-readable summary of
 * what the compiler answered.
 */
export function classify(query, output, { target = null, example = EXAMPLE, readFile = readExampleFile } = {}) {
  const answer = parseAnswer(output, example);
  if (answer.error !== undefined) return { works: false, actual: `error: ${answer.error}` };
  if (query.kind === "completion") return judgeCompletion(query.expect, answer.result);
  if (query.kind === "hover") return judgeHover(query.expect, answer.result, target, { example, readFile });
  return judgeDefinition(answer.result, target, { example });
}

/**
 * The recorded form of one answer: only the parts that the verdicts read, with
 * every file relative to the example, so a recording holds no local path.
 * `answerOutput` turns it back into compiler output.
 */
export function recordAnswer(output, example = EXAMPLE) {
  const answer = parseAnswer(output, example);
  if (answer.error !== undefined) return { error: answer.error };
  const pos = (value) => (value ? { file: relativeFile(value.file, example), min: value.min, max: value.max } : null);
  const item = (entry, hover) => {
    const args = entry.args ?? {};
    const kept = {};
    if (args.field !== undefined) {
      kept.field = hover ? { name: args.field.name, pos: pos(args.field.pos) } : { name: args.field.name };
    }
    if (args.name !== undefined) kept.name = args.name;
    if (args.path?.typeName !== undefined) kept.path = { typeName: args.path.typeName };
    if (args.type?.path?.typeName !== undefined) kept.type = { path: { typeName: args.type.path.typeName } };
    if (hover && args.pos !== undefined) kept.pos = pos(args.pos);
    return hover ? { kind: entry.kind, type: entry.type ?? null, args: kept } : { kind: entry.kind, args: kept };
  };
  const result = answer.result;
  if (Array.isArray(result)) {
    const location = (entry) => ({ file: relativeFile(entry.file, example), range: entry.range });
    return { result: result.map((entry) => (entry === null ? null : location(entry))) };
  }
  if (Array.isArray(result?.items)) return { result: { items: result.items.map((entry) => item(entry, false)) } };
  if (result?.item !== undefined) return { result: { range: result.range, item: item(result.item, true) } };
  return { result };
}

/** Compiler output for a recorded answer, as `classify` reads it. */
export function answerOutput(recorded) {
  if (recorded.error !== undefined) return recorded.error;
  return JSON.stringify({ jsonrpc: "2.0", id: 1, result: { result: recorded.result } });
}

const RECORDING_DESCRIPTION =
  "Compiler answers to the D7 editor questions (docs/dx-benchmark.md#d7-editor-support), written by npm run benchmark:d7-editor -- --record benchmarks/d7-editor-answers.json. answers.cold holds the answers of a new compiler process per question; answers.warm holds the answers of a new compilation server per question, after one build through it. Each answer keeps only the parts that the verdicts read, with files relative to examples/todoapp-next. npm run test:d7-editor judges these answers again without Haxe. Record again when genes-ts, the HXX macros, or the questions change, or when a Field Ledger file that an answer points at changes, such as Todo.hx, TodoStore.hx, or TodoDetailPage.hx.";

/**
 * The text of a recording file: the answers of each mode, one answer per
 * line, so that a new recording gives a readable diff.
 */
export function formatRecording({ recorded, haxe, hxml, answers }) {
  const head = JSON.stringify({ description: RECORDING_DESCRIPTION, recorded, haxe, hxml }, null, 2).slice(0, -2);
  const modes = MODES.map((mode) => {
    const lines = QUERIES.map((query) => `      ${JSON.stringify(query.id)}: ${JSON.stringify(answers[mode][query.id])}`);
    return `    ${JSON.stringify(mode)}: {\n${lines.join(",\n")}\n    }`;
  });
  return `${head},\n  "answers": {\n${modes.join(",\n")}\n  }\n}\n`;
}

function haxeVersion() {
  const result = spawnSync(HAXE, ["--version"], { cwd: EXAMPLE, encoding: "utf8" });
  if (result.error !== undefined || result.status !== 0) {
    throw new D7EditorFailure(`cannot run the pinned Haxe through ${path.relative(ROOT, HAXE)}; run npm ci first`);
  }
  return `${result.stdout}${result.stderr}`.trim();
}

function run(command, args, cwd) {
  const shown = [command === process.execPath ? "node" : command, ...args].map((part) =>
    path.isAbsolute(part) ? path.relative(ROOT, part) : part,
  );
  console.error(`[d7-editor] $ ${shown.join(" ")} (in ${path.relative(ROOT, cwd) || "."})`);
  const result = spawnSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "inherit", "inherit"] });
  if (result.error !== undefined || result.status !== 0) throw new D7EditorFailure(`${args.join(" ")} failed`);
}

function prepareToolchain() {
  if (fs.existsSync(path.join(EXAMPLE, TOOLCHAIN_HXML))) return;
  console.error(`[d7-editor] ${TOOLCHAIN_HXML} is missing; running nextjshx generate once`);
  run(process.execPath, ["scripts/ensure-build.mjs", "runtime"], path.join(ROOT, "tools/cli"));
  run(process.execPath, [path.join(ROOT, "tools/cli/bin/nextjshx.js"), "generate"], EXAMPLE);
}

/**
 * Asks every question in each of `modes` through `ask(mode, request, query)`,
 * which resolves to `{ output, milliseconds }`, and judges each answer. One
 * row per question holds the verdict of each mode. `measure` asks Haxe; the
 * test replays a recording through the same function.
 */
export async function runQuestions({ modes = MODES, ask, haxe, hxml }) {
  const results = [];
  for (const query of QUERIES) {
    const prepared = prepareQuery(query, readExampleFile);
    const row = {
      id: query.id,
      group: query.group,
      kind: query.kind,
      what: query.what,
      location: prepared.location,
      edited: query.edit !== undefined,
      method: prepared.request.method,
      offset: prepared.request.params.offset,
      expected: prepared.expected,
    };
    for (const mode of modes) {
      const { output, milliseconds = null } = await ask(mode, prepared.request, query);
      const verdict = classify(query, output, { target: prepared.target });
      row[mode] = { works: verdict.works, actual: verdict.actual, blocker: query.blocker?.[mode] ?? null, milliseconds };
    }
    results.push(row);
  }
  return { haxe, hxml, example: path.relative(ROOT, EXAMPLE), modes: [...modes], results };
}

const SPAWN_OPTIONS = Object.freeze({ cwd: EXAMPLE, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** Runs Haxe once and returns its whole output. */
function haxeOutput(args, command = HAXE) {
  const started = Date.now();
  const answer = spawnSync(command, args, SPAWN_OPTIONS);
  if (answer.error !== undefined) throw answer.error;
  return { output: `${answer.stdout}\n${answer.stderr}`, status: answer.status, milliseconds: Date.now() - started };
}

/** A TCP port on 127.0.0.1 that no process listens on now. */
async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

function accepts(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/**
 * The compilation servers that run now. The lix `haxe` command is a Node
 * program that starts the real compiler as its own child, so each server
 * runs in its own process group, and a stop signals the whole group. The
 * exit and signal handlers below stop every server that is still running.
 */
const servers = new Set();

function signalGroup(server, signal) {
  // No pid: the server never started, so no process of it can be left.
  if (server.pid === undefined) return false;
  try {
    process.kill(-server.pid, signal);
    return true;
  } catch (error) {
    // ESRCH: no process of the group is left.
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

function stopAll(signal) {
  for (const server of servers) signalGroup(server, signal);
}

const onExit = () => stopAll("SIGKILL");
const onSignal = (signal) => {
  stopAll("SIGTERM");
  process.exit(128 + os.constants.signals[signal]);
};
const SIGNALS = Object.freeze(["SIGINT", "SIGTERM", "SIGHUP"]);

function watchServers() {
  process.on("exit", onExit);
  for (const signal of SIGNALS) process.on(signal, onSignal);
}

function unwatchServers() {
  process.off("exit", onExit);
  for (const signal of SIGNALS) process.off(signal, onSignal);
}

/** Starts `haxe --wait <port>` on a free port and resolves when it accepts connections. */
async function startServer(command) {
  const port = await freePort();
  const child = spawn(command, ["--wait", String(port)], { cwd: EXAMPLE, detached: true, stdio: "ignore" });
  const server = { pid: child.pid, port, exited: false };
  servers.add(server);
  server.exit = new Promise((resolve) => {
    child.once("exit", () => {
      server.exited = true;
      resolve();
    });
  });
  child.once("error", () => {
    server.exited = true;
  });
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (server.exited) break;
    if (await accepts(port)) return server;
    await delay(100);
  }
  await stopServer(server);
  throw new D7EditorFailure(`haxe --wait ${port} did not accept connections`);
}

/** Stops the whole process group of a server, and waits until no process of it is left. */
async function stopServer(server) {
  signalGroup(server, "SIGTERM");
  for (let attempt = 0; attempt < 50 && signalGroup(server, 0); attempt += 1) await delay(100);
  if (signalGroup(server, "SIGKILL")) await server.exit;
  servers.delete(server);
}

/**
 * Asks one question through a new compilation server: start it, build once
 * through it with the same build file, ask, and stop it, also on failure.
 * The build passes `--no-output`, so that no question writes a file.
 * `command` is the Haxe command; the test passes a stand-in.
 */
export async function askWarm(hxml, request, command = HAXE) {
  const server = await startServer(command);
  try {
    const connect = ["--connect", String(server.port), hxml];
    const build = haxeOutput([...connect, "--no-output"], command);
    if (build.status !== 0 || server.exited) {
      const reason = server.exited ? "the server stopped" : shortError(build.output, EXAMPLE);
      throw new D7EditorFailure(`the build through haxe --connect failed: ${reason}`);
    }
    return haxeOutput([...connect, "--display", JSON.stringify(request)], command);
  } finally {
    await stopServer(server);
  }
}

/**
 * Asks Haxe every question in each of `modes`. `answers`, when given,
 * receives the recorded form of each answer by mode and question id.
 */
export async function measure({ hxml = TOOLCHAIN_HXML, modes = MODES, answers = null } = {}) {
  if (hxml === TOOLCHAIN_HXML) prepareToolchain();
  if (!fs.existsSync(path.resolve(EXAMPLE, hxml))) throw new D7EditorFailure(`build file not found: ${hxml}`);
  const haxe = haxeVersion();
  const ask = async (mode, request, query) => {
    const answer =
      mode === "cold" ? haxeOutput([hxml, "--display", JSON.stringify(request)]) : await askWarm(hxml, request);
    if (answers !== null) (answers[mode] ??= {})[query.id] = recordAnswer(answer.output);
    return answer;
  };
  watchServers();
  try {
    return await runQuestions({ modes, ask, haxe, hxml });
  } finally {
    stopAll("SIGKILL");
    unwatchServers();
  }
}

const REQUEST = '{"jsonrpc":"2.0","id":1,"method":<method>,"params":{"file":<file>,"offset":<code points>}}';

export function formatReport(report) {
  const lines = [`D7 editor questions: ${report.example}, Haxe ${report.haxe}, build file ${report.hxml}`];
  if (report.modes.includes("cold")) lines.push(`Cold, a new process per question: haxe ${report.hxml} --display '<request>'`);
  if (report.modes.includes("warm")) {
    lines.push(
      `Warm, a new compilation server per question: haxe --wait <port>, then haxe --connect <port> ${report.hxml} --no-output, then haxe --connect <port> ${report.hxml} --display '<request>'`,
    );
  }
  const headings = report.modes.flatMap((mode) => {
    const name = `${mode[0].toUpperCase()}${mode.slice(1)}`;
    return [name, `${name} answer`];
  });
  lines.push(
    `<request>: ${REQUEST}`,
    "",
    `| Question | Position (offset) | Expected | ${headings.join(" | ")} |`,
    `|${" --- |".repeat(3 + headings.length)}`,
  );
  for (const entry of report.results) {
    const position = `\`${entry.location}\` (${entry.offset}${entry.edited ? ", edited buffer" : ""})`;
    const answers = report.modes.flatMap((mode) => {
      const { works, actual, blocker } = entry[mode];
      return [works ? "works" : "fails", actual + (!works && blocker ? ` (known blocker: ${blocker})` : "")];
    });
    const cells = [`${entry.id}: ${entry.what}`, position, entry.expected, ...answers];
    lines.push(`| ${cells.map((cell) => cell.replaceAll("|", "\\|")).join(" | ")} |`);
  }
  for (const group of ["control", "hxx"]) {
    const entries = report.results.filter((entry) => entry.group === group);
    const counts = report.modes.map((mode) => {
      const working = entries.filter((entry) => entry[mode].works).length;
      return `${mode} ${working} of ${entries.length} work`;
    });
    lines.push("", `${group}: ${counts.join(", ")}`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Reads the command-line options. `--hxml` is relative to the example;
 * `--record` to the current folder, and it needs both modes.
 */
export function parseArgs(args) {
  const options = { json: false, hxml: TOOLCHAIN_HXML, modes: [...MODES], record: null };
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--json") options.json = true;
    else if (args[index] === "--hxml" && index + 1 < args.length) options.hxml = args[++index];
    else if (args[index] === "--mode" && MODES.includes(args[index + 1])) options.modes = [args[++index]];
    else if (args[index] === "--record" && index + 1 < args.length) options.record = args[++index];
    else {
      throw new D7EditorFailure(
        `unknown option ${args[index]}; expected --json, --hxml <file>, --mode ${MODES.join("|")}, or --record <file>`,
      );
    }
  }
  if (options.record !== null && options.modes.length !== MODES.length) {
    throw new D7EditorFailure("--record saves the answers of both modes; leave out --mode");
  }
  return options;
}

async function main(args) {
  const options = parseArgs(args);
  const answers = options.record === null ? null : {};
  const report = await measure({ hxml: options.hxml, modes: options.modes, answers });
  if (options.record !== null) {
    const recorded = new Date().toISOString().slice(0, 10);
    const text = formatRecording({ recorded, haxe: report.haxe, hxml: report.hxml, answers });
    fs.writeFileSync(path.resolve(options.record), text);
    console.error(`[d7-editor] wrote the answers to ${options.record}`);
  }
  process.stdout.write(options.json ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
}

if (process.argv[1] === SELF) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof D7EditorFailure)) throw error;
    console.error(`[d7-editor] ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
