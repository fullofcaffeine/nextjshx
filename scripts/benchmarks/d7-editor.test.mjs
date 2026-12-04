import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { classify, codePointOffset, D7EditorFailure, EXAMPLE, prepareQuery, QUERIES, uniqueIndex } from "./d7-editor.mjs";

const readFile = (file) => fs.readFileSync(path.resolve(EXAMPLE, file), "utf8");
const byId = (id) => QUERIES.find((query) => query.id === id);
const answer = (result) => JSON.stringify({ jsonrpc: "2.0", id: 1, result: { result } });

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

test("every question still finds its cursor, edit, and expected definition in Field Ledger", () => {
  for (const query of QUERIES) {
    const prepared = prepareQuery(query, readFile);
    assert.equal(prepared.request.params.file, query.file, query.id);
    if (query.kind === "definition") assert.ok(prepared.expectedLine > 0, query.id);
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

test("the report states what each question expects", () => {
  assert.equal(prepareQuery(byId("hxx.hover.tag"), readFile).expected, "type `Link`");
  assert.equal(prepareQuery(byId("hxx.hover.prop"), readFile).expected, "field `href`");
  assert.equal(prepareQuery(byId("hxx.completion.prop"), readFile).expected, "a list with `recordTitle`");
  assert.match(prepareQuery(byId("hxx.definition.expr"), readFile).expected, /^haxe\/todoapp\/domain\/Todo\.hx:\d+$/);
});

test("an edited buffer goes in `contents`, with the cursor in the edited text", () => {
  const query = byId("hxx.completion.expr-field-typing");
  const prepared = prepareQuery(query, readFile);
  const contents = prepared.request.params.contents;
  assert.ok(contents.includes("<h2>{todo.}</h2>"));
  assert.equal([...contents].slice(prepared.request.params.offset - 6, prepared.request.params.offset).join(""), "{todo.");
  assert.equal(prepareQuery(byId("hxx.hover.tag"), readFile).request.params.contents, undefined);
});

test("completion works only when the list holds the expected item", () => {
  const query = byId("hxx.completion.expr-field");
  const metadata = answer({ items: [{ kind: "Metadata", args: { name: "@:abi" } }] });
  assert.deepEqual(classify(query, metadata), { works: false, actual: "1 items (Metadata); lacks `note`" });
  const fields = answer({ items: [{ kind: "ClassField", args: { field: { name: "note" } } }] });
  assert.equal(classify(query, fields).works, true);
  assert.equal(classify(query, answer(null)).works, false);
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

test("hover works only when the answer names the expected type or field", () => {
  const query = byId("hxx.hover.tag");
  assert.equal(classify(query, answer(null)).works, false);
  const link = answer({ item: { kind: "Type", args: { path: { typeName: "Link" } } } });
  assert.deepEqual(classify(query, link), { works: true, actual: "Type `Link`" });
  const other = answer({ item: { kind: "Type", args: { path: { typeName: "Other" } } } });
  assert.equal(classify(query, other).works, false);
});

test("definition works only at the expected file and line", () => {
  const query = byId("hxx.definition.expr");
  const at = (file, line) => answer([{ file, range: { start: { line: line - 1, character: 0 } } }]);
  const options = { expectedLine: 8 };
  assert.equal(classify(query, at("haxe/todoapp/domain/Todo.hx", 8), options).works, true);
  assert.equal(classify(query, at(path.join(EXAMPLE, "haxe/todoapp/domain/Todo.hx"), 8), options).works, true);
  assert.equal(classify(query, at("haxe/todoapp/domain/Todo.hx", 9), options).works, false);
  assert.deepEqual(classify(query, answer([null]), options), { works: false, actual: "no location ([null])" });
});
