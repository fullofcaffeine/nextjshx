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
 * How: `npm run benchmark:d7-editor [-- --json] [-- --hxml <file>]`. The
 * default build file is the compiler session that `nextjshx generate` writes
 * (.nextjshx/toolchain/nextjshx.hxml). The script runs `generate` first when
 * that file is missing. `--hxml` selects another build file, for example one
 * that uses a candidate genes-ts fix. docs/dx-benchmark.md records the results.
 *
 * Positions: Haxe display offsets count Unicode code points, not bytes or
 * UTF-16 units. Field Ledger has characters such as "—" and "“" before some
 * questions, so the difference matters.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SELF = fileURLToPath(import.meta.url);
export const EXAMPLE = path.join(ROOT, "examples/todoapp-next");
const TOOLCHAIN_HXML = ".nextjshx/toolchain/nextjshx.hxml";
const HAXE = path.join(ROOT, "node_modules/.bin/haxe");

const DETAIL = "haxe/todoapp/app/TodoDetailPage.hx";
const PROBE = "haxe/todoapp/client/FailureRecoveryProbe.hx";

export class D7EditorFailure extends Error {}

/**
 * The questions. `at` is a text that occurs once in `file`; the cursor goes
 * `delta` code points after its start. `edit` replaces a text that occurs once
 * before the question. `expect` names the item a completion list must hold,
 * the text a hover result must hold, or the file and the text at the line that
 * a definition must point to.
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
    expect: { item: "note" },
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
    expect: { item: "note" },
  },
  {
    id: "control.completion.toplevel",
    group: "control",
    kind: "completion",
    what: "identifier `todo` in `switch todo`",
    file: DETAIL,
    at: "switch todo {",
    delta: 9,
    expect: { item: "params" },
  },
  {
    id: "control.hover.field",
    group: "control",
    kind: "hover",
    what: "field `completed`",
    file: DETAIL,
    at: "todo.completed ?",
    delta: 7,
    expect: { text: '"typeName":"Bool"' },
  },
  {
    id: "control.definition.function",
    group: "control",
    kind: "definition",
    what: "function `find`",
    file: DETAIL,
    at: "find(params.id);\n\t\treturn",
    delta: 1,
    expect: { file: "haxe/todoapp/persistence/TodoStore.hx", line: "function find(" },
  },
  {
    id: "control.definition.parameter",
    group: "control",
    kind: "definition",
    what: "parameter `todo`",
    file: DETAIL,
    at: "todo.completed ?",
    delta: 1,
    expect: { file: DETAIL, line: "static function renderTodo(todo:Todo)" },
  },
  {
    id: "hxx.completion.tag",
    group: "hxx",
    kind: "completion",
    what: "tag name `<Link`",
    file: DETAIL,
    at: "<Link className",
    delta: 3,
    expect: { item: "Link" },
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
    expect: { item: "FailureProbe" },
  },
  {
    id: "hxx.completion.prop",
    group: "hxx",
    kind: "completion",
    what: "prop name `recordTitle`",
    file: DETAIL,
    at: "recordTitle={todo.title}",
    delta: 3,
    expect: { item: "recordTitle" },
  },
  {
    id: "hxx.completion.expr-field",
    group: "hxx",
    kind: "completion",
    what: "field in `{todo.title}`",
    file: DETAIL,
    at: "<h2>{todo.title}",
    delta: 12,
    expect: { item: "note" },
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
    expect: { item: "note" },
  },
  {
    id: "hxx.completion.expr-toplevel",
    group: "hxx",
    kind: "completion",
    what: "identifier `state` in `{state}`",
    file: DETAIL,
    at: "<dd>{state}",
    delta: 7,
    expect: { item: "todo" },
  },
  {
    id: "hxx.hover.tag",
    group: "hxx",
    kind: "hover",
    what: "tag `Link`",
    file: DETAIL,
    at: "<Link className",
    delta: 2,
    expect: { text: '"typeName":"Link"' },
  },
  {
    id: "hxx.hover.prop",
    group: "hxx",
    kind: "hover",
    what: "prop `href`",
    file: DETAIL,
    at: "href={TodoListPage",
    delta: 1,
    expect: { text: '"name":"href"' },
  },
  {
    id: "hxx.hover.expr",
    group: "hxx",
    kind: "hover",
    what: "field `title` in `{todo.title}`",
    file: DETAIL,
    at: "<h2>{todo.title}",
    delta: 11,
    expect: { text: '"typeName":"String"' },
  },
  {
    id: "hxx.definition.tag",
    group: "hxx",
    kind: "definition",
    what: "extern tag `Link`",
    file: DETAIL,
    at: "<Link className",
    delta: 2,
    expect: { file: "../../src/nextjs/raw/components/Link.hx", line: "extern class Link {" },
  },
  {
    id: "hxx.definition.local-tag",
    group: "hxx",
    kind: "definition",
    what: "local tag `FailureProbe`",
    file: DETAIL,
    at: "<FailureProbe recordTitle",
    delta: 3,
    expect: { file: DETAIL, line: "final FailureProbe = " },
  },
  {
    id: "hxx.definition.prop",
    group: "hxx",
    kind: "definition",
    what: "prop `recordTitle`",
    file: DETAIL,
    at: "recordTitle={todo.title}",
    delta: 3,
    expect: { file: PROBE, line: "final recordTitle:String;" },
  },
  {
    id: "hxx.definition.expr",
    group: "hxx",
    kind: "definition",
    what: "field `title` in `{todo.title}`",
    file: DETAIL,
    at: "<h2>{todo.title}",
    delta: 11,
    expect: { file: "haxe/todoapp/domain/Todo.hx", line: "final title:String;" },
  },
  {
    id: "hxx.definition.prop-value",
    group: "hxx",
    kind: "definition",
    what: "`TodoListPage` in a prop value",
    file: DETAIL,
    at: "href={TodoListPage",
    delta: 8,
    expect: { file: "haxe/todoapp/app/TodoListPage.hx", line: "class TodoListPage {" },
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

/** 1-based line of the only occurrence of `needle`. */
export function lineOf(text, needle, label) {
  return text.slice(0, uniqueIndex(text, needle, label)).split("\n").length;
}

/** The buffer the editor would send and the cursor offset in it. */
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
  let expectedLine = null;
  let expected;
  if (query.kind === "definition") {
    expectedLine = lineOf(readFile(query.expect.file), query.expect.line, `${query.id} expected definition`);
    expected = `${query.expect.file}:${expectedLine}`;
  } else if (query.kind === "completion") {
    expected = `a list with \`${query.expect.item}\``;
  } else {
    const [, key, name] = /"(typeName|name)":"([^"]+)"/.exec(query.expect.text) ?? [null, "text", query.expect.text];
    expected = `${key === "typeName" ? "type" : "field"} \`${name}\``;
  }
  return {
    request,
    expected,
    location: `${query.file}:${before.length}:${[...before[before.length - 1]].length + 1}`,
    expectedLine,
  };
}

function itemName(item) {
  const args = item?.args ?? {};
  return args.field?.name ?? args.name ?? args.path?.typeName ?? args.type?.path?.typeName ?? null;
}

function shortError(output, example) {
  const line = output.split("\n").find((entry) => entry.trim().length > 0) ?? "(no output)";
  return line.split(`${example}${path.sep}`).join("").split(`${ROOT}${path.sep}`).join("").trim();
}

/**
 * Decides whether one answer works. Returns `{ works, actual }`; `actual` is a
 * short human-readable summary of what the compiler answered.
 */
export function classify(query, output, { expectedLine = null, example = EXAMPLE } = {}) {
  const line = output.split("\n").find((entry) => entry.startsWith('{"jsonrpc"'));
  if (line === undefined) return { works: false, actual: `error: ${shortError(output, example)}` };
  const response = JSON.parse(line);
  if (response.error !== undefined) {
    // A compilation server (`haxe --connect`) puts the compiler message in `data`.
    const detail = Array.isArray(response.error.data) ? response.error.data[0]?.message : undefined;
    return { works: false, actual: `error: ${shortError(String(detail ?? response.error.message ?? ""), example)}` };
  }
  const result = response.result?.result ?? null;
  if (query.kind === "completion") {
    const items = Array.isArray(result?.items) ? result.items : [];
    if (items.length === 0) return { works: false, actual: "no completion items" };
    const kinds = [...new Set(items.map((item) => item.kind))];
    const shown = kinds.length > 3 ? `${kinds.slice(0, 3).join(", ")}, …` : kinds.join(", ");
    const works = items.map(itemName).includes(query.expect.item);
    return {
      works,
      actual: `${items.length} items (${shown}); ${works ? "includes" : "lacks"} \`${query.expect.item}\``,
    };
  }
  if (query.kind === "hover") {
    if (result === null) return { works: false, actual: "null (no hover)" };
    const item = result.item ?? {};
    const text = JSON.stringify(item);
    const works = text.includes(query.expect.text);
    const name = itemName(item) ?? item.kind ?? "item";
    return { works, actual: `${item.kind ?? "item"} \`${name}\`${works ? "" : `; lacks ${query.expect.text}`}` };
  }
  const locations = Array.isArray(result) ? result.filter((entry) => entry !== null) : [];
  if (locations.length === 0) return { works: false, actual: `no location (${JSON.stringify(result)})` };
  const expectedFile = path.resolve(example, query.expect.file);
  const found = locations.map((entry) => ({
    file: path.resolve(example, entry.file),
    line: entry.range.start.line + 1,
  }));
  const works = found.some((entry) => entry.file === expectedFile && entry.line === expectedLine);
  const first = found[0];
  return { works, actual: `${path.relative(example, first.file)}:${first.line}` };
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

export function measure({ hxml = TOOLCHAIN_HXML } = {}) {
  if (hxml === TOOLCHAIN_HXML) prepareToolchain();
  if (!fs.existsSync(path.resolve(EXAMPLE, hxml))) throw new D7EditorFailure(`build file not found: ${hxml}`);
  const version = haxeVersion();
  const readFile = (file) => fs.readFileSync(path.resolve(EXAMPLE, file), "utf8");
  const results = QUERIES.map((query) => {
    const prepared = prepareQuery(query, readFile);
    const started = Date.now();
    const answer = spawnSync(HAXE, [hxml, "--display", JSON.stringify(prepared.request)], {
      cwd: EXAMPLE,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (answer.error !== undefined) throw answer.error;
    const verdict = classify(query, `${answer.stdout}\n${answer.stderr}`, { expectedLine: prepared.expectedLine });
    return {
      id: query.id,
      group: query.group,
      kind: query.kind,
      what: query.what,
      location: prepared.location,
      edited: query.edit !== undefined,
      method: prepared.request.method,
      offset: prepared.request.params.offset,
      expected: prepared.expected,
      works: verdict.works,
      actual: verdict.actual,
      milliseconds: Date.now() - started,
    };
  });
  return { haxe: version, hxml, example: path.relative(ROOT, EXAMPLE), results };
}

export function formatReport(report) {
  const lines = [
    `D7 editor questions: ${report.example}, Haxe ${report.haxe}, build file ${report.hxml}`,
    `Each question: haxe ${report.hxml} --display '{"jsonrpc":"2.0","id":1,"method":<method>,"params":{"file":<file>,"offset":<code points>}}'`,
    "",
    "| Question | Position (offset) | Expected | Result | Answer |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const entry of report.results) {
    const position = `\`${entry.location}\` (${entry.offset}${entry.edited ? ", edited buffer" : ""})`;
    const cells = [`${entry.id}: ${entry.what}`, position, entry.expected, entry.works ? "works" : "fails", entry.actual];
    lines.push(`| ${cells.map((cell) => cell.replaceAll("|", "\\|")).join(" | ")} |`);
  }
  for (const group of ["control", "hxx"]) {
    const entries = report.results.filter((entry) => entry.group === group);
    lines.push("", `${group}: ${entries.filter((entry) => entry.works).length} of ${entries.length} work`);
  }
  return `${lines.join("\n")}\n`;
}

function main(args) {
  let json = false;
  let hxml = TOOLCHAIN_HXML;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--json") json = true;
    else if (args[index] === "--hxml" && index + 1 < args.length) hxml = args[++index];
    else throw new D7EditorFailure(`unknown option ${args[index]}; expected --json or --hxml <file>`);
  }
  const report = measure({ hxml });
  process.stdout.write(json ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
}

if (process.argv[1] === SELF) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof D7EditorFailure)) throw error;
    console.error(`[d7-editor] ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
