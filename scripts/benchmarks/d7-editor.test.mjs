import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import {
  answerOutput,
  askCold,
  askWarm,
  classify,
  codePointOffset,
  D7EditorFailure,
  EXAMPLE,
  formatRecording,
  formatReport,
  judgeCompletion,
  judgeDefinition,
  judgeHover,
  MODES,
  parseAnswer,
  parseArgs,
  prepareQuery,
  QUERIES,
  RECORDING,
  recordAnswer,
  resolveSpan,
  runQuestions,
  sortCompletionItems,
  typeText,
  uniqueIndex,
} from "./d7-editor.mjs";
import { checkServerIdentity, newServerIdentity, SERVER_ID_VARIABLE } from "../testing/haxe-server-identity.mjs";
import { loadManifest } from "../testing/test-lanes.mjs";

/** The lane that runs this file; config/test-lanes.json gives its time limit. */
const LANE = "benchmark.d7-editor";

const readFile = (file) => fs.readFileSync(path.resolve(EXAMPLE, file), "utf8");
const byId = (id) => QUERIES.find((query) => query.id === id);
const answer = (result) => JSON.stringify({ jsonrpc: "2.0", id: 1, result: { result } });
const targetOf = (id) => prepareQuery(byId(id), readFile).target;
const expectedOf = (id) => prepareQuery(byId(id), readFile).expected;

const TODO = "haxe/todoapp/domain/Todo.hx";
const LINK_PROPS = "../../src/nextjs/raw/components/LinkProps.hx";

// Haxe display types and items, in the shape that the compiler writes them.
const named = (typeName, params = [], kind = "TInst") => ({ kind, args: { path: { pack: [], typeName }, params } });
const STRING = named("String");
const BOOL = named("Bool", [], "TAbstract");
const EITHER = named("EitherType", [STRING, named("LinkUrlObject", [], "TType")], "TAbstract");
const fieldItem = (name, type, file, min, max) => ({ kind: "ClassField", type, args: { field: { name, pos: { file, min, max } } } });
const range = (line, from, endLine, to) => ({ start: { line, character: from }, end: { line: endLine, character: to } });

// What plain Haxe answers on 2026-12-04 for `todo.title`, `(null : LinkComponentProps).href`, and
// `TodoListPage.href`: the same symbols as the HXX questions, outside markup (shortened).
const TITLE = fieldItem("title", STRING, TODO, 195, 214);
const HREF = fieldItem("href", EITHER, LINK_PROPS, 1659, 1708);
const ROUTE = named("RouteHref", [named("NextJsHxHrefPattern_4aead08b470c1f37")], "TAbstract");
const PAGE_HREF = fieldItem("href", { kind: "TFun", args: { args: [], ret: ROUTE } }, "haxe/todoapp/app/TodoListPage.hx", 961, 972);
const TITLE_LOCATION = [{ file: TODO, range: range(7, 7, 7, 12) }];

test("offsets count code points, as Haxe display positions do", () => {
  const text = "a—b “c” d";
  assert.equal(codePointOffset(text, text.indexOf("d")), 8);
  assert.equal(codePointOffset("x😀y", 3), 2);
});

test("a cursor text must occur exactly once", () => {
  assert.equal(uniqueIndex("one two", "two", "t"), 4);
  assert.throws(() => uniqueIndex("two two", "two", "t"), D7EditorFailure);
  assert.throws(() => uniqueIndex("one", "two", "t"), D7EditorFailure);
});

test("every question still finds its cursor, edit, and expected span in Field Ledger", () => {
  for (const query of QUERIES) {
    const prepared = prepareQuery(query, readFile);
    assert.equal(prepared.request.params.file, query.file, query.id);
    if (query.kind !== "completion") assert.ok(prepared.target.max > prepared.target.min, query.id);
  }
});

test("each question kind has a plain Haxe control, and HXX covers tag, prop, and expression", () => {
  for (const kind of ["completion", "hover", "definition"]) {
    assert.ok(QUERIES.some((query) => query.group === "control" && query.kind === kind), `control ${kind}`);
    for (const part of ["tag", "prop", "expr"]) {
      assert.ok(
        QUERIES.some((query) => query.group === "hxx" && query.kind === kind && query.id.includes(`.${part}`)),
        `hxx ${kind} ${part}`,
      );
    }
  }
  assert.equal(new Set(QUERIES.map((query) => query.id)).size, QUERIES.length, "question ids are unique");
});

test("a span starts at `from` inside `at` and ends at `from`, `at`, or the first `through`", () => {
  const files = { "A.hx": "class A {\n\tfinal title:String;\n\tfunction f() {\n\t\treturn 1;\n\t}\n}\n" };
  const read = (file) => files[file];
  const field = resolveSpan({ file: "A.hx", at: "final title:String;" }, read, "t");
  assert.deepEqual(field, { file: "A.hx", min: 11, max: 30, ...range(1, 1, 1, 20) });
  const name = resolveSpan({ file: "A.hx", at: "final title:String;", from: "title" }, read, "t");
  assert.deepEqual([name.start, name.end], [range(1, 7, 1, 12).start, range(1, 7, 1, 12).end]);
  const block = resolveSpan({ file: "A.hx", at: "function f(", through: "\n\t}" }, read, "t");
  assert.deepEqual([block.start, block.end], [range(2, 1, 4, 2).start, range(2, 1, 4, 2).end]);
  assert.throws(() => resolveSpan({ file: "A.hx", at: "final", from: "x" }, read, "t"), D7EditorFailure);
  assert.throws(() => resolveSpan({ file: "A.hx", at: "final", through: "never" }, read, "t"), D7EditorFailure);
});

test("the report states exactly what each question expects", () => {
  const link = "../../src/nextjs/raw/components/Link.hx";
  assert.equal(expectedOf("hxx.hover.tag"), `Type \`Link\`: Class<nextjs.raw.components.Link>, declared at ${link}:15:8-19:1`);
  assert.equal(expectedOf("hxx.hover.prop"), `ClassField \`href\`: EitherType<String, LinkUrlObject>, declared at ${LINK_PROPS}:49:2-49:50`);
  assert.equal(expectedOf("hxx.completion.prop"), "a list with ClassField `recordTitle`");
  assert.equal(expectedOf("hxx.definition.expr"), `${TODO}:8:8-8:12`);
  assert.equal(expectedOf("control.definition.function"), "haxe/todoapp/persistence/TodoStore.hx:47:10-47:13");
  assert.equal(expectedOf("hxx.definition.local-tag"), "haxe/todoapp/app/TodoDetailPage.hx:74:9-74:20");
});

test("an edited buffer goes in `contents`, with the cursor in the edited text", () => {
  const prepared = prepareQuery(byId("hxx.completion.expr-field-typing"), readFile);
  const { contents, offset } = prepared.request.params;
  assert.ok(contents.includes("<h2>{todo.}</h2>"));
  assert.equal([...contents].slice(offset - 6, offset).join(""), "{todo.");
  assert.equal(prepareQuery(byId("hxx.hover.tag"), readFile).request.params.contents, undefined);
});

test("a display type reads as the editor shows it", () => {
  assert.equal(typeText(BOOL), "Bool");
  assert.equal(typeText(EITHER), "EitherType<String, LinkUrlObject>");
  const fun = { kind: "TFun", args: { args: [{ name: "id", opt: true, t: STRING }], ret: BOOL } };
  assert.equal(typeText(fun), "(?id:String) -> Bool");
  assert.equal(typeText(named("Class<nextjs.raw.components.Link>", [], "TType")), "Class<nextjs.raw.components.Link>");
  const anonymous = { kind: "TAnonymous", args: { fields: [{ name: "label", type: STRING }] } };
  assert.equal(typeText(anonymous), "{ label:String }");
  assert.equal(typeText({ kind: "TMono", args: null }), "TMono");
  assert.equal(typeText(undefined), "no type");
});

test("completion works only with an item of the expected kind and name", () => {
  const expect = byId("hxx.completion.expr-field").expect;
  const field = { kind: "ClassField", args: { field: { name: "note" } } };
  assert.deepEqual(judgeCompletion(expect, { items: [field] }), {
    works: true,
    actual: "1 items (ClassField); includes ClassField `note`",
  });
  // The metadata list that every completion inside markup gets today.
  const metadata = { items: [{ kind: "Metadata", args: { name: "@:abi" } }] };
  assert.deepEqual(judgeCompletion(expect, metadata), {
    works: false,
    actual: "1 items (Metadata); lacks ClassField `note`",
  });
  // Look-alike: an item with the right name and the wrong kind.
  const local = { items: [{ kind: "Local", args: { name: "note" } }] };
  assert.deepEqual(judgeCompletion(expect, local), {
    works: false,
    actual: "1 items (Local); lacks ClassField `note` (has Local `note`)",
  });
  assert.deepEqual(judgeCompletion(expect, { items: [] }), { works: false, actual: "no completion items" });
  assert.equal(judgeCompletion(expect, null).works, false);
  const type = { items: [{ kind: "Type", args: { path: { typeName: "Link" } } }] };
  assert.equal(judgeCompletion(byId("hxx.completion.tag").expect, type).works, true);
});

test("hover works only with the expected type, kind, name, and declaration", () => {
  const { expect } = byId("hxx.hover.expr");
  const target = targetOf("hxx.hover.expr");
  assert.deepEqual(judgeHover(expect, { item: TITLE }, target), {
    works: true,
    actual: `ClassField \`title\`: String, declared at ${TODO}:8:2-8:20`,
  });
  assert.deepEqual(judgeHover(expect, null, target), { works: false, actual: "null (no hover)" });
  // Look-alike: a hover on the markup string itself also has the type String.
  const literal = { kind: "Literal", type: STRING, args: { name: '"<main id=\\"todo-detail-page\\" className=\\"page">"' } };
  const verdict = judgeHover(expect, { item: literal }, target);
  assert.equal(verdict.works, false);
  assert.match(verdict.actual, /^Literal `"<main id=.{29}…`: String$/);
  // Look-alike: another String field, declared elsewhere.
  assert.equal(judgeHover(expect, { item: fieldItem("note", STRING, TODO, 216, 234) }, target).works, false);
  // The same name and type with another declaration.
  const moved = fieldItem("title", STRING, "haxe/todoapp/client/FailureRecoveryProbe.hx", 195, 214);
  assert.equal(judgeHover(expect, { item: moved }, target).works, false);
  // A hover on `todo.completed` holds `title` and String in its origin, so a text match on the whole answer passed.
  const completed = fieldItem("completed", BOOL, TODO, 142, 163);
  completed.args.origin = { args: { args: { type: { args: { fields: [{ name: "title", type: STRING }] } } } } };
  assert.ok(JSON.stringify(completed).includes('"typeName":"String"'));
  assert.equal(judgeHover(expect, { item: completed }, target).works, false);
  const control = byId("control.hover.field");
  assert.equal(judgeHover(control.expect, { item: completed }, targetOf(control.id)).works, true);
});

test("hover on the prop `href` rejects the generated `TodoListPage.href`", () => {
  const { expect } = byId("hxx.hover.prop");
  const target = targetOf("hxx.hover.prop");
  assert.equal(judgeHover(expect, { item: HREF }, target).works, true);
  assert.ok(JSON.stringify(PAGE_HREF).includes('"name":"href"'));
  const verdict = judgeHover(expect, { item: PAGE_HREF }, target);
  assert.equal(verdict.works, false);
  const type = "() -> RouteHref<NextJsHxHrefPattern_4aead08b470c1f37>";
  assert.ok(verdict.actual.startsWith(`ClassField \`href\`: ${type}, declared at haxe/todoapp/app/TodoListPage.hx:`));
});

test("definition works only at the expected file and range", () => {
  const target = targetOf("hxx.definition.expr");
  const at = (file, line, from, to) => [{ file, range: range(line, from, line, to) }];
  assert.deepEqual(judgeDefinition(TITLE_LOCATION, target), { works: true, actual: `${TODO}:8:8-8:12` });
  assert.equal(judgeDefinition(at(path.join(EXAMPLE, TODO), 7, 7, 12), target).works, true, "an absolute path");
  assert.equal(judgeDefinition(at(TODO, 8, 7, 12), target).works, false, "another line");
  assert.equal(judgeDefinition(at(TODO, 7, 1, 20), target).works, false, "the whole field");
  const probe = "haxe/todoapp/client/FailureRecoveryProbe.hx";
  assert.equal(judgeDefinition(at(probe, 7, 7, 12), target).works, false, "another file");
  assert.deepEqual(judgeDefinition([null], target), { works: false, actual: "no location ([null])" });
  assert.equal(judgeDefinition(null, target).works, false);
});

test("definition expects the declared name, not the wider range that genes-ts cause 5 gives", () => {
  // `find`: genes-ts (Async) answers the whole function; the session without Async answers the name.
  const store = "haxe/todoapp/persistence/TodoStore.hx";
  const find = targetOf("control.definition.function");
  assert.equal(judgeDefinition([{ file: store, range: range(46, 0, 48, 1) }], find).works, false);
  assert.equal(judgeDefinition([{ file: store, range: range(46, 9, 46, 13) }], find).works, true);
  // A local variable: genes-ts answers the whole statement; a project without genes-ts answers the name.
  const detail = "haxe/todoapp/app/TodoDetailPage.hx";
  const probe = targetOf("hxx.definition.local-tag");
  assert.equal(judgeDefinition([{ file: detail, range: range(73, 2, 73, 53) }], probe).works, false);
  assert.equal(judgeDefinition([{ file: detail, range: range(73, 8, 73, 20) }], probe).works, true);
});

test("a compiler error is a failure, with the message relative to the example", () => {
  const query = byId("hxx.hover.tag");
  const direct = `${EXAMPLE}${path.sep}haxe/A.hx:75: lines 75-89 : jsx() expects a string literal\n`;
  assert.deepEqual(classify(query, direct), {
    works: false,
    actual: "error: haxe/A.hx:75: lines 75-89 : jsx() expects a string literal",
  });
  const server = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    error: { code: 0, message: "Compiler error", data: [{ message: "jsx() expects a string literal" }] },
  });
  assert.deepEqual(classify(query, server), { works: false, actual: "error: jsx() expects a string literal" });
});

test("classify passes the resolved expectation to the verdict of each kind", () => {
  const hover = byId("hxx.hover.expr");
  assert.equal(classify(hover, answer({ item: TITLE }), { target: targetOf(hover.id) }).works, true);
  const definition = byId("hxx.definition.expr");
  assert.equal(classify(definition, answer(TITLE_LOCATION), { target: targetOf(definition.id) }).works, true);
  const items = [{ kind: "ClassField", args: { field: { name: "recordTitle" } } }];
  assert.equal(classify(byId("hxx.completion.prop"), answer({ items })).works, true);
});

test("a recorded answer keeps what the verdicts read, with no local path", () => {
  const query = byId("hxx.hover.expr");
  const item = { ...TITLE, args: { ...TITLE.args, origin: { kind: 0 } } };
  const output = answer({ documentation: null, range: range(1, 2, 1, 3), item });
  const recorded = recordAnswer(output);
  assert.deepEqual(recorded.result.item.args, TITLE.args);
  const options = { target: targetOf(query.id) };
  assert.deepEqual(classify(query, answerOutput(recorded), options), classify(query, output, options));
  const location = [{ file: path.join(EXAMPLE, TODO), range: range(7, 7, 7, 12) }];
  assert.deepEqual(recordAnswer(answer(location)), { result: TITLE_LOCATION });
  const local = { kind: "Local", args: { name: "todo", type: STRING, pos: { file: "?" } } };
  const completion = recordAnswer(answer({ items: [local], mode: { kind: 2 } }));
  assert.deepEqual(completion, { result: { items: [{ kind: "Local", args: { name: "todo" } }] } });
  const error = recordAnswer(`${EXAMPLE}${path.sep}haxe/A.hx:1: characters 1-2 : Unknown identifier : X\n`);
  assert.deepEqual(error, { error: "haxe/A.hx:1: characters 1-2 : Unknown identifier : X" });
  assert.equal(answerOutput(error), error.error);
});

// The compiler does not always list the items of a warm completion in the same order, so recordings of the
// same answers differed byte for byte (nxhx-s8y.2.21).
test("a recorded completion list has its items sorted by kind and then by name, in any order of the compiler", () => {
  const items = [
    { kind: "Type", args: { path: { pack: [], typeName: "Link" } } },
    { kind: "ClassField", args: { field: { name: "title" } } },
    { kind: "Package", args: { path: { pack: ["js"] } } },
    { kind: "Local", args: { name: "todo", type: STRING } },
    { kind: "Type", args: { path: { pack: ["js", "lib"], typeName: "Date" } } },
    { kind: "ClassField", args: { field: { name: "note" } } },
    { kind: "Keyword", args: { name: "function" } },
    { kind: "Type", args: { path: { pack: [], typeName: "Date" } } },
  ];
  const record = (list) => JSON.stringify(recordAnswer(answer({ items: list, mode: { kind: 2 } })));
  const recorded = JSON.parse(record(items)).result.items;
  const shown = recorded.map((item) => `${item.kind} ${item.args.field?.name ?? item.args.name ?? item.args.path?.typeName ?? "-"}`);
  const order = ["ClassField note", "ClassField title", "Keyword function", "Local todo", "Package -", "Type Date", "Type Date", "Type Link"];
  assert.deepEqual(shown, order);
  // Every order of the same items gives the same bytes.
  const rotations = items.map((_, index) => [...items.slice(index), ...items.slice(0, index)]);
  for (const list of [...rotations, [...items].reverse()]) assert.equal(record(list), record(items));
  // Items with the same kind and name are ordered by the whole item, so the order of the input does not decide.
  const plain = { kind: "Type", args: { path: { typeName: "Route" } } };
  const typed = { kind: "Type", args: { path: { typeName: "Route" }, type: { path: { typeName: "RouteHref" } } } };
  assert.deepEqual(sortCompletionItems([typed, plain]), sortCompletionItems([plain, typed]));
  // The verdict and its summary read the list as a set.
  const expect = { kind: "ClassField", name: "note" };
  const summary = "8 items (ClassField, Keyword, Local, …); includes ClassField `note`";
  for (const list of [items, [...items].reverse(), recorded]) assert.deepEqual(judgeCompletion(expect, { items: list }), { works: true, actual: summary });
  // Also when two items of other kinds have the expected name.
  const namesakes = [{ kind: "Type", args: { path: { typeName: "Todo" } } }, { kind: "Local", args: { name: "Todo" } }];
  const missing = { works: false, actual: "2 items (Local, Type); lacks ClassField `Todo` (has Local `Todo`)" };
  for (const list of [namesakes, [...namesakes].reverse()]) assert.deepEqual(judgeCompletion({ kind: "ClassField", name: "Todo" }, { items: list }), missing);
});

test("the report puts the cold and warm answers side by side, with a count per group and mode", () => {
  const verdict = (works, blocker = null) => ({ works, actual: works ? "answer" : "other", blocker, milliseconds: 1 });
  const entry = (id, group, cold, warm, extra = {}) => ({
    id,
    group,
    what: `what ${id}`,
    location: "haxe/A.hx:1:2",
    offset: 1,
    edited: false,
    expected: "a list with Local `a|b`",
    cold,
    warm,
    ...extra,
  });
  const report = {
    example: "examples/todoapp-next",
    haxe: "4.3.7",
    hxml: "build.hxml",
    modes: ["cold", "warm"],
    results: [
      entry("control.one", "control", verdict(true, "shown only when the answer fails"), verdict(false, "warm cause")),
      entry("control.two", "control", verdict(false, "genes-ts cause 5"), verdict(true)),
      entry("hxx.one", "hxx", verdict(false), verdict(false), { edited: true, offset: 7 }),
    ],
  };
  const request = '{"jsonrpc":"2.0","id":1,"method":<method>,"params":{"file":<file>,"offset":<code points>}}';
  const warm = [
    "haxe --wait <port>",
    "then haxe --connect <port> build.hxml --no-output",
    "then haxe --connect <port> build.hxml --display '<request>'",
  ].join(", ");
  const head = "| Question | Position (offset) | Expected |";
  const rows = [
    "| control.one: what control.one | `haxe/A.hx:1:2` (1) | a list with Local `a\\|b` |",
    "| control.two: what control.two | `haxe/A.hx:1:2` (1) | a list with Local `a\\|b` |",
    "| hxx.one: what hxx.one | `haxe/A.hx:1:2` (7, edited buffer) | a list with Local `a\\|b` |",
  ];
  assert.equal(
    formatReport(report),
    [
      "D7 editor questions: examples/todoapp-next, Haxe 4.3.7, build file build.hxml",
      "Cold, a new process per question: haxe build.hxml --display '<request>'",
      `Warm, a new compilation server per question: ${warm}`,
      `<request>: ${request}`,
      "",
      `${head} Cold | Cold answer | Warm | Warm answer |`,
      "| --- | --- | --- | --- | --- | --- | --- |",
      `${rows[0]} works | answer | fails | other (known blocker: warm cause) |`,
      `${rows[1]} fails | other (known blocker: genes-ts cause 5) | works | answer |`,
      `${rows[2]} fails | other | fails | other |`,
      "",
      "control: cold 1 of 2 work, warm 1 of 2 work",
      "",
      "hxx: cold 0 of 1 work, warm 0 of 1 work",
      "",
    ].join("\n"),
  );
  // One mode: only its line, its columns, and its counts.
  const cold = formatReport({ ...report, modes: ["cold"] });
  assert.ok(!/warm/i.test(cold), cold);
  assert.ok(cold.includes(`${head} Cold | Cold answer |\n| --- | --- | --- | --- | --- |\n`), cold);
  assert.ok(cold.endsWith("\ncontrol: cold 1 of 2 work\n\nhxx: cold 0 of 1 work\n"), cold);
});

test("the options are --json, --hxml <file>, --mode cold|warm, and --record <file>", () => {
  const both = ["cold", "warm"];
  assert.deepEqual(parseArgs([]), { json: false, hxml: ".nextjshx/toolchain/nextjshx.hxml", modes: both, record: null });
  const all = parseArgs(["--json", "--hxml", "b.hxml", "--record", "a.json"]);
  assert.deepEqual(all, { json: true, hxml: "b.hxml", modes: both, record: "a.json" });
  assert.deepEqual(parseArgs(["--mode", "warm"]).modes, ["warm"]);
  assert.deepEqual(parseArgs(["--mode", "cold"]).modes, ["cold"]);
  assert.throws(() => parseArgs(["--mode", "hot"]), D7EditorFailure);
  assert.throws(() => parseArgs(["--mode", "warm", "--record", "a.json"]), /both modes/);
  assert.throws(() => parseArgs(["--hxml"]), D7EditorFailure);
  assert.throws(() => parseArgs(["--fast"]), D7EditorFailure);
});

/**
 * A stand-in for the lix `haxe` command. Like that command, it starts the
 * compiler as a second process: the server (`--wait`) does it, and so does a
 * call that hangs. Unlike that command, it does not stop that process on
 * SIGTERM, so only a stop of the whole process group stops both. It writes
 * both process ids of the server to `pids`, and of a hung call to `call-pids`.
 * It writes each such file whole: first to a temporary file, which it then
 * renames. So a file that exists always holds both ids, also when a stop
 * comes in the middle of the write.
 * The identity check (`--connect <port> ... --macro`) connects to the port,
 * sends its arguments, and prints what the program there answers, as the lix
 * command does. The server answers it with the id in its environment, as the
 * init macro of the real check prints it. The build and the question do not
 * connect.
 * Files in its folder change what it does: `fail-build` makes the build fail;
 * `hang-start`, `hang-check`, `hang-build`, and `hang-question` make that step
 * never end (the server never listens, or the call never exits);
 * `stop-server` makes a question stop the server and its compiler with
 * SIGKILL before it answers; `leave-compiler` makes a question answer and
 * exit once its compiler is ready, and leave that compiler running; with
 * `ignore-sigterm`, a compiler ignores SIGTERM and writes the file `sigterm`
 * when it gets one, and the server listens only once its compiler says that
 * it is ready, so no stop can come before the compiler ignores SIGTERM.
 */
const STAND_IN = String.raw`#!/usr/bin/env node
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const args = process.argv.slice(2);
const file = (name) => path.join(__dirname, name);
const has = (name) => fs.existsSync(file(name));
const forever = () => setInterval(() => {}, 1000);
const compiler = (pids, ready = () => {}) => {
  const child = spawn(process.execPath, [__filename, "--compiler"], { stdio: ["ignore", "pipe", "ignore"] });
  const temporary = file(pids + "." + process.pid + ".tmp");
  fs.writeFileSync(temporary, process.pid + " " + child.pid);
  fs.renameSync(temporary, file(pids));
  child.stdout.once("data", ready);
};
const identify = (socket) => {
  socket.on("error", () => {});
  socket.once("data", () => socket.end("${SERVER_ID_VARIABLE}=" + process.env.${SERVER_ID_VARIABLE} + "\n"));
};
const listen = () => net.createServer(identify).listen(Number(args[1]), "127.0.0.1");
const check = () => {
  const port = Number(args[1]);
  let reply = "";
  const socket = net.connect(port, "127.0.0.1", () => socket.write(args.join("\n") + "\0"));
  socket.setEncoding("utf8").on("data", (chunk) => (reply += chunk));
  socket.on("close", () => process.stdout.write(reply));
  socket.on("error", () => {
    process.stderr.write("Couldn't connect on 127.0.0.1:" + port + "\n");
    process.exitCode = 1;
  });
};
if (args[0] === "--compiler") {
  if (has("ignore-sigterm")) process.on("SIGTERM", () => fs.writeFileSync(file("sigterm"), ""));
  process.stdout.write("ready\n");
  forever();
} else if (args[0] === "--wait") {
  process.on("SIGTERM", () => process.exit(0));
  if (has("hang-start")) compiler("pids", forever);
  else if (has("ignore-sigterm")) compiler("pids", listen);
  else {
    compiler("pids");
    listen();
  }
} else if (args.includes("--macro") && has("hang-check")) {
  compiler("call-pids");
  forever();
} else if (args.includes("--macro")) {
  check();
} else if (args.includes("--no-output") && has("hang-build")) {
  compiler("call-pids");
  forever();
} else if (args.includes("--no-output") && has("fail-build")) {
  process.stderr.write("src/Main.hx:1: characters 1-2 : Type not found : Missing\n");
  process.exitCode = 1;
} else if (args.includes("--display") && has("hang-question")) {
  compiler("call-pids");
  forever();
} else if (args.includes("--display") && has("stop-server")) {
  for (const pid of fs.readFileSync(file("pids"), "utf8").split(" ")) process.kill(Number(pid), "SIGKILL");
  process.stderr.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { result: [] } }) + "\n");
} else if (args.includes("--display") && has("leave-compiler")) {
  compiler("call-pids", () => {
    process.stderr.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { result: [] } }) + "\n", () => process.exit(0));
  });
} else if (args.includes("--display")) {
  process.stderr.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { result: [] } }) + "\n");
}
`;

const REQUEST = Object.freeze({ jsonrpc: "2.0", id: 1, method: "display/definition", params: {} });

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

async function until(predicate, milliseconds) {
  const deadline = Date.now() + milliseconds;
  while (!predicate() && Date.now() < deadline) await delay(50);
  return predicate();
}

/** The process ids in `text`, or null when it does not hold exactly two positive ids. */
function parsePids(text) {
  return /^[1-9]\d* [1-9]\d*$/.test(text) ? text.split(" ").map(Number) : null;
}

test("a process-id file that is empty or cut short gives no process id", () => {
  assert.deepEqual(parsePids("123 456"), [123, 456]);
  // Number("") is 0, and process.kill(0) signals the caller's whole process group.
  for (const text of ["", "123", "123 ", "0 456", "123 456\n"]) assert.equal(parsePids(text), null, JSON.stringify(text));
});

/** Runs `body` with a folder that holds the stand-in; `pids(name)` reads a process-id file of it. */
async function withStandIn(body) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "d7-warm-"));
  const command = path.join(folder, "haxe");
  fs.writeFileSync(command, STAND_IN, { mode: 0o755 });
  const file = (name) => path.join(folder, name);
  const pids = (name) => {
    const text = fs.readFileSync(file(name), "utf8");
    const ids = parsePids(text);
    assert.ok(ids !== null, `${name} holds two process ids, not ${JSON.stringify(text)}`);
    return ids;
  };
  try {
    await body({ command, file, pids });
  } catch (error) {
    // After a failed check, stop what the stand-in left, so that the test leaves no process either way. Only
    // a positive id: process.kill(0) signals the test's own process group, and an empty file once read as 0
    // made this cleanup stop the whole test run with SIGKILL, before it could name the failed test.
    for (const name of ["pids", "call-pids"].filter((name) => fs.existsSync(file(name)))) {
      for (const pid of parsePids(fs.readFileSync(file(name), "utf8")) ?? []) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // The process is gone already.
        }
      }
    }
    throw error;
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

test("a warm question stops its server and the compiler that it starts, also after a failed build", async () => {
  await withStandIn(async ({ command, file, pids }) => {
    const answer = await askWarm("build.hxml", REQUEST, { command });
    assert.deepEqual(parseAnswer(answer.output), { result: [] });
    assert.equal(pids("pids").length, 2);
    assert.deepEqual(pids("pids").filter(alive), [], "the server and its compiler are stopped");

    fs.rmSync(file("pids"));
    fs.writeFileSync(file("fail-build"), "");
    const failure = "the build through haxe --connect failed: src/Main.hx:1: characters 1-2 : Type not found : Missing";
    await assert.rejects(askWarm("build.hxml", REQUEST, { command }), (error) => {
      assert.ok(error instanceof D7EditorFailure);
      assert.equal(error.message, failure);
      return true;
    });
    assert.deepEqual(pids("pids").filter(alive), [], "the server and its compiler are stopped after a failed build");
  });
});

test("the identity check passes only when the program on the port prints the id of the server", async () => {
  const { id, env } = newServerIdentity();
  assert.deepEqual(env, { [SERVER_ID_VARIABLE]: id });
  assert.notEqual(newServerIdentity().id, id, "each server gets a new id");
  const calls = [];
  const run = (output) => async (args) => {
    const folder = args[args.indexOf("-cp") + 1];
    calls.push({ args, folder, module: fs.readFileSync(path.join(folder, "HaxeServerId.hx"), "utf8") });
    return { output };
  };
  assert.equal(await checkServerIdentity({ port: 4000, id, run: run(`Waiting\n  ${SERVER_ID_VARIABLE}=${id}\n`) }), null);
  const [call] = calls;
  // It asks through haxe --connect, as a build does, and the macro prints the variable of the program that runs it.
  assert.deepEqual(call.args, ["--connect", "4000", "-cp", call.folder, "--macro", "HaxeServerId.print()"]);
  assert.ok(call.module.includes(`Sys.println("${SERVER_ID_VARIABLE}=" + Sys.getEnv("${SERVER_ID_VARIABLE}"));`), call.module);
  assert.equal(fs.existsSync(call.folder), false, "the check deletes the folder of the module");
  const failure = (answer) =>
    "the program that answers on port 4000 is not the haxe --wait 4000 that this script started, so the script uses " +
    `none of its answers; it answered the identity check with: ${answer}`;
  const other = `${SERVER_ID_VARIABLE}=${randomUUID()}`;
  assert.equal(await checkServerIdentity({ port: 4000, id, run: run(`${other}\n`) }), failure(other));
  // Only the whole id counts.
  const longer = `${SERVER_ID_VARIABLE}=${id}0`;
  assert.equal(await checkServerIdentity({ port: 4000, id, run: run(`${longer}\n`) }), failure(longer));
  assert.equal(await checkServerIdentity({ port: 4000, id, run: run(`${SERVER_ID_VARIABLE}=null\n`) }), failure(`${SERVER_ID_VARIABLE}=null`));
  assert.equal(await checkServerIdentity({ port: 4000, id, run: run("\n") }), failure("(no output)"));
  const shown = await checkServerIdentity({ port: 4000, id, run: run("\n  Couldn't connect\nmore\n"), show: (output) => `<${output.trim()}>` });
  assert.equal(shown, failure("<Couldn't connect\nmore>"));
  // A failed call also deletes the folder.
  let folder;
  const broken = async (args) => {
    folder = args[args.indexOf("-cp") + 1];
    throw new Error("the call failed");
  };
  await assert.rejects(checkServerIdentity({ port: 4000, id, run: broken }), /the call failed/);
  assert.equal(fs.existsSync(folder), false);
});

// On 2026-12-16, another program took the free port before the server listened on it, and its answer
// "HTTP/1.1 505 HTTP Version Not Supported" went into a first recording (nxhx-s8y.2.18).
test("a warm question fails, and gives no answer, when the server it started does not answer on its port", async () => {
  await withStandIn(async ({ command, file, pids }) => {
    const identity = (port) =>
      `the program that answers on port ${port} is not the haxe --wait ${port} that this script started, so the ` +
      "script uses none of its answers; it answered the identity check with: ";
    // Another program took the port before the server listened on it: an HTTP server, as on 2026-12-16, or a
    // Haxe server of another run, which prints an id of its own.
    const otherId = `${SERVER_ID_VARIABLE}=${randomUUID()}`;
    const others = [
      { reply: "HTTP/1.1 505 HTTP Version Not Supported\r\n\r\n", answer: "HTTP/1.1 505 HTTP Version Not Supported" },
      { reply: `${otherId}\n`, answer: otherId },
    ];
    for (const { reply, answer } of others) {
      const received = [];
      const other = net.createServer((socket) => {
        socket.on("error", () => {});
        socket.once("data", (chunk) => {
          received.push(String(chunk));
          socket.end(reply);
        });
      });
      await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
      const { port } = other.address();
      try {
        await assert.rejects(askWarm("build.hxml", REQUEST, { command, port }), (error) => {
          assert.ok(error instanceof D7EditorFailure);
          assert.equal(error.message, `${identity(port)}${answer}`);
          return true;
        });
      } finally {
        await new Promise((resolve) => other.close(resolve));
      }
      // The other program got only the identity check: no build and no question went to it.
      assert.equal(received.length, 1, received.join("\n---\n"));
      assert.ok(received[0].startsWith(`--connect\n${port}\n`) && received[0].includes("\n--macro\n"), received[0]);
      // The server could not listen on the port. Its process ids may be missing, when the check failed before
      // the stand-in started, but askWarm settles only when no process of its group is left.
      if (fs.existsSync(file("pids"))) assert.deepEqual(pids("pids").filter(alive), [], "the server and its compiler are stopped");
      fs.rmSync(file("pids"), { force: true });
    }

    // The server stops while it answers the question, so the check after the question finds no server there.
    fs.writeFileSync(file("stop-server"), "");
    await assert.rejects(askWarm("build.hxml", REQUEST, { command }), (error) => {
      assert.ok(error instanceof D7EditorFailure);
      const port = error.message.match(/port (\d+)/)?.[1];
      assert.equal(error.message, `${identity(port)}Couldn't connect on 127.0.0.1:${port}`);
      return true;
    });
    assert.deepEqual(pids("pids").filter(alive), [], "the server and its compiler are stopped");
  });
});

test("a stop sends SIGKILL to a process that ignores SIGTERM, after the grace period", async () => {
  await withStandIn(async ({ command, file, pids }) => {
    fs.writeFileSync(file("ignore-sigterm"), "");
    const started = Date.now();
    await askWarm("build.hxml", REQUEST, { command, grace: 500 });
    assert.ok(fs.existsSync(file("sigterm")), "the compiler of the server got SIGTERM and ignored it");
    assert.deepEqual(pids("pids").filter(alive), [], "the server and its compiler are stopped");
    assert.ok(Date.now() - started >= 500, "the stop waited for the grace period before SIGKILL");
  });
});

test("each Haxe step fails after its timeout and leaves no process", async () => {
  // Every try below comes from one budget: half the time limit of this file's lane. So on a slow host this
  // test fails with its own message before the lane runner stops the file, and the other tests keep the
  // other half. A try may start only while twice its timeout is left: the rest is for the start and stop.
  const lane = loadManifest().lanes.find(({ id }) => id === LANE);
  assert.ok(lane !== undefined, `config/test-lanes.json has no ${LANE} lane`);
  const budget = (lane.timeoutSeconds * 1000) / 2;
  const deadline = Date.now() + budget;
  const remaining = () => deadline - Date.now();
  // The server start has its own limit. In the build and question steps it is longer, so a slow start under
  // a heavy load cannot use up the time of the step under test. It still ends before the budget does.
  const startTimeout = (timeout) => Math.min(30_000, remaining() - timeout);
  const start = (command, timeout) => askWarm("build.hxml", REQUEST, { command, startTimeout: timeout, timeout });
  const warm = (command, timeout) => askWarm("build.hxml", REQUEST, { command, startTimeout: startTimeout(timeout), timeout });
  const cold = (command, timeout) => askCold("build.hxml", REQUEST, { command, timeout });
  const steps = [
    { hang: "hang-start", ask: start, message: "haxe --wait \\d+ did not accept connections", files: ["pids"] },
    { hang: "hang-check", ask: warm, message: "the identity check through haxe --connect did not finish", files: ["pids", "call-pids"] },
    { hang: "hang-build", ask: warm, message: "the build through haxe --connect did not finish", files: ["pids", "call-pids"] },
    { hang: "hang-question", ask: warm, message: "the question through haxe --connect did not finish", files: ["pids", "call-pids"] },
    { hang: "hang-question", ask: cold, message: "haxe build\\.hxml --display did not finish", files: ["call-pids"] },
  ];
  await withStandIn(async ({ command, file, pids }) => {
    for (const step of steps) {
      const label = `${step.ask === cold ? "cold" : "warm"} ${step.hang}`;
      fs.writeFileSync(file(step.hang), "");
      // The step must time out after the stand-in has started its processes, or the check below has no
      // process to look at. Under a heavy load, starting Node twice can take longer than 2 s. So when a
      // try ends before the stand-in wrote its process ids, it runs again with twice the time, while the
      // budget lasts.
      let slow = "";
      for (let timeout = 2_000; ; timeout *= 2) {
        if (2 * timeout > remaining()) {
          const secondsLeft = (Math.max(0, remaining()) / 1000).toFixed(1);
          assert.fail(
            `${label}: ${slow}A try of ${timeout / 1000} s needs ${(2 * timeout) / 1000} s, but only ${secondsLeft} s are left of the ` +
              `${budget / 1000} s that the tries of this test share (half the limit of the ${LANE} lane).`,
          );
        }
        await assert.rejects(step.ask(command, timeout), (error) => {
          assert.ok(error instanceof D7EditorFailure, label);
          assert.match(error.message, new RegExp(`^${step.message} within ${timeout / 1000} s$`), label);
          return true;
        });
        const missing = step.files.filter((name) => !fs.existsSync(file(name)));
        if (missing.length === 0) break;
        slow = `The stand-in did not write ${missing.join(" and ")} within ${timeout / 1000} s, so no process of the step could be checked. `;
        for (const name of step.files) fs.rmSync(file(name), { force: true });
      }
      // askWarm and askCold settle only when no process of a step is left, also an exited one that its
      // parent has not reaped yet. So the check needs no wait, and a script that returns too early fails it.
      const left = step.files.flatMap(pids);
      assert.equal(left.length, 2 * step.files.length, label);
      assert.deepEqual(left.filter(alive), [], `${label}: every process of the step is stopped`);
      for (const name of [step.hang, ...step.files]) fs.rmSync(file(name));
    }
  });
});

// The guard exited with its command and left the rest of its group running; only the stop after the call
// stopped that rest, so a SIGKILL of the script between the two left it running (review of b0ae4bf).
test("when its command exits, the guard stops what the command left in its group", async () => {
  await withStandIn(async ({ command, file, pids }) => {
    // The question answers and exits, and its compiler, which ignores SIGTERM, keeps running.
    fs.writeFileSync(file("leave-compiler"), "");
    fs.writeFileSync(file("ignore-sigterm"), "");
    const answer = await askCold("build.hxml", REQUEST, { command });
    assert.deepEqual(parseAnswer(answer.output), { result: [] });
    assert.equal(answer.status, 0, "the guard reports the status of its command");
    const left = pids("call-pids");
    assert.equal(left.length, 2);
    assert.deepEqual(left.filter(alive), [], "the question and its compiler are stopped");
    // The guard sent SIGKILL before the stop after the call could send SIGTERM.
    assert.equal(fs.existsSync(file("sigterm")), false, "the compiler never got SIGTERM");
  });
});

test("no process of a warm question outlives the script, also when the script gets SIGKILL", async () => {
  await withStandIn(async ({ command, file, pids }) => {
    // The build hangs, so the server, the build, and their compilers run when the script dies.
    fs.writeFileSync(file("hang-build"), "");
    const script = [
      `import { askWarm } from ${JSON.stringify(new URL("./d7-editor.mjs", import.meta.url).href)};`,
      `await askWarm("build.hxml", ${JSON.stringify(REQUEST)}, { command: ${JSON.stringify(command)} });`,
    ].join("\n");
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore" });
    const exited = new Promise((resolve) => child.once("exit", resolve));
    try {
      assert.ok(await until(() => fs.existsSync(file("call-pids")), 20_000), "the build through the server started");
      const all = [...pids("pids"), ...pids("call-pids")];
      assert.deepEqual(all.filter(alive), all, "the server, the build, and their compilers run");
      child.kill("SIGKILL");
      assert.equal(await exited, null);
      assert.ok(await until(() => !all.some(alive), 15_000), `still running after the script got SIGKILL: ${all.filter(alive)}`);
    } finally {
      child.kill("SIGKILL");
    }
  });
});

/** Strings that hold a machine-local path anywhere: POSIX or Windows absolute, home-relative, or a file URL. */
function localPaths(strings) {
  const patterns = [
    /(?:^|[\s"'`(=:,;[{<])\/[\w.@-]+\//, // a POSIX absolute path with two or more segments
    /(?:^|[^\w])[A-Za-z]:[\\/]/, // C:\... or C:/...
    /\\\\[\w.$-]+\\/, // \\server\share
    /(?:^|[\s"'`(=:,;[{<])~[\\/]/, // ~/...
    /\$HOME\b|\$\{HOME\}|%USERPROFILE%|%HOMEPATH%/i,
    /\bfile:\/\//i,
  ];
  return strings.filter((value) => patterns.some((pattern) => pattern.test(value)));
}

test("the local-path check finds a path anywhere in a string", () => {
  // Built from parts, so that the repository's own local-path guard does not reject this file.
  const posix = (...parts) => ["", ...parts].join("/");
  const windows = (drive, ...parts) => [`${drive}:`, ...parts].join("\\");
  const local = [
    posix("Users", "someone", "haxe", "A.hx"),
    `error: ${posix("home", "someone", "work", "A.hx")}:1: characters 1-2 : Unknown identifier : X`,
    `see (${posix("private", "tmp", "x", "A.hx")})`,
    windows("C", "work", "A.hx"),
    `at d:${posix("work", "A.hx")}:3`,
    "\\\\server\\share\\A.hx",
    "cache in ~/haxe/haxe_libraries",
    "$HOME/haxe",
    "%USERPROFILE%\\haxe",
    `file://${posix("tmp", "A.hx")}`,
  ];
  assert.deepEqual(localPaths(local), local);
  const relative = [
    "../../src/nextjs/raw/components/Link.hx",
    "haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal",
    "@:abi",
    "Class<nextjs.raw.components.Link>",
    "(?id:String) -> Bool",
    "a / b",
  ];
  assert.deepEqual(localPaths(relative), []);
});

test("the recorded answers give 11 of 14 HXX questions and 6 of 6 controls in both modes", async () => {
  const again = "Field Ledger, genes-ts, the NextJsHx macros, or the questions changed; run `npm run benchmark:d7-editor -- --record benchmarks/d7-editor-answers.json` again";
  const text = fs.readFileSync(RECORDING, "utf8");
  const recording = JSON.parse(text);
  const ids = QUERIES.map((query) => query.id);
  assert.deepEqual(Object.keys(recording.answers), MODES, `one set of answers per mode. ${again}`);
  for (const mode of MODES) assert.deepEqual(Object.keys(recording.answers[mode]), ids, `one ${mode} answer per question. ${again}`);
  assert.equal(formatRecording(recording), text, `the recording is not in the format that --record writes. ${again}`);
  for (const mode of MODES) {
    for (const [id, recorded] of Object.entries(recording.answers[mode])) {
      const items = recorded.result?.items;
      if (!Array.isArray(items)) continue;
      const sorted = JSON.stringify(items) === JSON.stringify(sortCompletionItems(items));
      assert.ok(sorted, `${mode} ${id}: the completion items are not sorted by kind and then by name, as --record writes them. ${again}`);
    }
  }
  const strings = [];
  JSON.stringify(recording, (key, value) => (typeof value === "string" && strings.push(value), value));
  assert.deepEqual(localPaths(strings), [], "the recording holds a machine-local path");

  const report = await runQuestions({
    ask: async (mode, request, query) => ({ output: answerOutput(recording.answers[mode][query.id]) }),
    haxe: recording.haxe,
    hxml: recording.hxml,
  });
  const table = formatReport(report);
  const counts = "\ncontrol: cold 6 of 6 work, warm 6 of 6 work\n\nhxx: cold 11 of 14 work, warm 11 of 14 work\n";
  assert.ok(table.endsWith(counts), `${again}\n${table}`);
  const failing = (mode) => report.results.filter((entry) => !entry[mode].works).map((entry) => entry.id);
  const entry = (id) => report.results.find((result) => result.id === id);

  // In both modes, only the three prop questions fail. A prop name has no Haxe expression of its own, so the
  // compiler has nothing to complete, hover, or define there (cause 4 in docs/dx-benchmark.md). The answers are
  // empty, not errors: no list, no hover, and no location.
  const props = ["hxx.completion.prop", "hxx.hover.prop", "hxx.definition.prop"];
  const empty = ["no completion items", "null (no hover)", "no location (null)"];
  for (const mode of MODES) {
    assert.deepEqual(failing(mode), props, `${mode}. ${again}`);
    assert.deepEqual(props.map((id) => entry(id)[mode].actual), empty, `${mode}. ${again}`);
  }

  // A question names a known blocker for a mode exactly when its recorded answer fails in that mode, so a
  // label cannot outlive its defect: the labels of causes 5 and 6 stayed on three controls after genes-ts
  // v2.7.1 had removed both causes (nxhx-s8y.2.18). The three prop questions wait for genes-bq8a.
  for (const mode of MODES) {
    const named = report.results.filter((result) => result[mode].blocker !== null).map((result) => result.id);
    assert.deepEqual(named, failing(mode), `${mode}: the questions that name a blocker. Update the blocker labels in QUERIES`);
    for (const id of props) {
      assert.equal(entry(id)[mode].blocker, "genes-ts cause 4, a prop name has no Haxe expression of its own (genes-bq8a)");
    }
  }
  assert.ok(table.includes("| no completion items (known blocker: genes-ts cause 4, a prop name"), table);

  // The controls that genes-ts cause 5 (cold) and cause 6 (warm) blocked now answer the name of the declaration
  // in both modes, the same as plain Haxe without the genes-ts macros.
  for (const id of ["control.completion.toplevel", "control.definition.function", "control.definition.parameter"]) {
    for (const mode of MODES) assert.equal(entry(id)[mode].works, true, `${mode} ${id}. ${again}`);
  }
  for (const mode of MODES) {
    assert.equal(entry("control.definition.function")[mode].actual, "haxe/todoapp/persistence/TodoStore.hx:47:10-47:13", again);
  }
  const hover = entry("control.hover.field");
  assert.equal(hover.cold.actual, `ClassField \`completed\`: Bool, declared at ${TODO}:6:2-6:22`, again);
  for (const mode of MODES) assert.equal(hover[mode].actual, hover.expected, `${mode}. ${again}`);

  // Inside markup, a hover and a definition give the declaration of the symbol at the cursor, in both modes.
  // Before, a cold question stopped with "jsx() expects a string literal", and a warm one with "Markup literals
  // must be processed by a macro" (causes 1 and 6).
  for (const id of ["hxx.hover.tag", "hxx.hover.expr", "hxx.definition.tag", "hxx.definition.local-tag", "hxx.definition.expr"]) {
    for (const mode of MODES) assert.equal(entry(id)[mode].actual, entry(id).expected, `${mode} ${id}. ${again}`);
  }
});
