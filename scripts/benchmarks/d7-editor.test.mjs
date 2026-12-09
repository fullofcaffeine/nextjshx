import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  answerOutput,
  classify,
  codePointOffset,
  D7EditorFailure,
  EXAMPLE,
  formatRecording,
  formatReport,
  judgeCompletion,
  judgeDefinition,
  judgeHover,
  parseArgs,
  prepareQuery,
  QUERIES,
  RECORDING,
  recordAnswer,
  resolveSpan,
  runQuestions,
  typeText,
  uniqueIndex,
} from "./d7-editor.mjs";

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
const HREF = fieldItem("href", EITHER, LINK_PROPS, 1020, 1069);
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
  assert.equal(expectedOf("hxx.hover.prop"), `ClassField \`href\`: EitherType<String, LinkUrlObject>, declared at ${LINK_PROPS}:35:2-35:50`);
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

test("the report is a Markdown table with one row per question and a count per group", () => {
  const entry = (id, group, works, extra = {}) => ({
    id,
    group,
    what: `what ${id}`,
    location: "haxe/A.hx:1:2",
    offset: 1,
    edited: false,
    expected: "a list with Local `a|b`",
    works,
    actual: "answer",
    ...extra,
  });
  const report = {
    example: "examples/todoapp-next",
    haxe: "4.3.7",
    hxml: "build.hxml",
    results: [
      entry("control.one", "control", true, { blocker: "shown only when the answer fails" }),
      entry("control.two", "control", false, { blocker: "genes-ts cause 5" }),
      entry("hxx.one", "hxx", false, { edited: true, offset: 7, blocker: null }),
    ],
  };
  const request = '{"jsonrpc":"2.0","id":1,"method":<method>,"params":{"file":<file>,"offset":<code points>}}';
  assert.equal(
    formatReport(report),
    [
      "D7 editor questions: examples/todoapp-next, Haxe 4.3.7, build file build.hxml",
      `Each question: haxe build.hxml --display '${request}'`,
      "",
      "| Question | Position (offset) | Expected | Result | Answer |",
      "| --- | --- | --- | --- | --- |",
      "| control.one: what control.one | `haxe/A.hx:1:2` (1) | a list with Local `a\\|b` | works | answer |",
      "| control.two: what control.two | `haxe/A.hx:1:2` (1) | a list with Local `a\\|b` | fails | answer (known blocker: genes-ts cause 5) |",
      "| hxx.one: what hxx.one | `haxe/A.hx:1:2` (7, edited buffer) | a list with Local `a\\|b` | fails | answer |",
      "",
      "control: 1 of 2 work",
      "",
      "hxx: 0 of 1 work",
      "",
    ].join("\n"),
  );
});

test("the options are --json, --hxml <file>, and --record <file>", () => {
  assert.deepEqual(parseArgs([]), { json: false, hxml: ".nextjshx/toolchain/nextjshx.hxml", record: null });
  const all = parseArgs(["--json", "--hxml", "b.hxml", "--record", "a.json"]);
  assert.deepEqual(all, { json: true, hxml: "b.hxml", record: "a.json" });
  assert.throws(() => parseArgs(["--hxml"]), D7EditorFailure);
  assert.throws(() => parseArgs(["--fast"]), D7EditorFailure);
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

test("the recorded answers still give 0 of 14 HXX questions and 4 of 6 controls", () => {
  const again = "Field Ledger, genes-ts, or the questions changed; run `npm run benchmark:d7-editor -- --record benchmarks/d7-editor-answers.json` again";
  const text = fs.readFileSync(RECORDING, "utf8");
  const recording = JSON.parse(text);
  const ids = QUERIES.map((query) => query.id);
  assert.deepEqual(Object.keys(recording.answers), ids, `one answer per question. ${again}`);
  assert.equal(formatRecording(recording), text, `the recording is not in the format that --record writes. ${again}`);
  const strings = [];
  JSON.stringify(recording, (key, value) => (typeof value === "string" && strings.push(value), value));
  assert.deepEqual(localPaths(strings), [], "the recording holds a machine-local path");

  const report = runQuestions({
    ask: (request, query) => answerOutput(recording.answers[query.id]),
    haxe: recording.haxe,
    hxml: recording.hxml,
  });
  const failing = report.results.filter((entry) => !entry.works).map((entry) => entry.id);
  const hxx = ids.filter((id) => id.startsWith("hxx."));
  const controls = ["control.definition.function", "control.definition.parameter"];
  assert.deepEqual(failing, [...controls, ...hxx], again);
  const table = formatReport(report);
  assert.ok(table.endsWith("\ncontrol: 4 of 6 work\n\nhxx: 0 of 14 work\n"), `${again}\n${table}`);
  // Both failing controls fail because of genes-ts cause 5, and the report says so.
  for (const id of controls) {
    const entry = report.results.find((result) => result.id === id);
    assert.match(entry.blocker, /^genes-ts cause 5, /, id);
    assert.ok(table.includes(`${entry.actual} (known blocker: ${entry.blocker}) |`), id);
  }
  const find = report.results.find((entry) => entry.id === "control.definition.function");
  assert.equal(find.actual, "haxe/todoapp/persistence/TodoStore.hx:47:1-49:1", again);
  const hover = report.results.find((entry) => entry.id === "control.hover.field");
  assert.equal(hover.actual, `ClassField \`completed\`: Bool, declared at ${TODO}:6:2-6:22`, again);
  assert.equal(hover.actual, hover.expected, again);
  const error = report.results.find((entry) => entry.id === "hxx.hover.expr");
  const message = "haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal";
  assert.equal(error.actual, `error: ${message}`, again);
});
