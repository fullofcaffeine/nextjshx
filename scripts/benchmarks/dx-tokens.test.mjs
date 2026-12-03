import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  AREA_MAP,
  authoredLines,
  classifyFiles,
  compileMapPattern,
  DxTokensFailure,
  formatReport,
  gitFiles,
  lexCss,
  lexHaxe,
  lexHaxeCssTable,
  lexJson,
  lexTs,
  measure,
} from "./dx-tokens.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const texts = (tokens) => tokens.map((token) => token.text);
const imports = (tokens) => tokens.filter((token) => token.import === true).length;

test("Haxe comments are not tokens", () => {
  assert.deepEqual(texts(lexHaxe("// line\n/* block */\n/** doc */\nvar x = 1; // tail\n")), ["var", "x", "=", "1", ";"]);
});

test("Haxe metadata counts `@:` as one token", () => {
  assert.deepEqual(texts(lexHaxe("@:next.clientComponent class A {}")), ["@:", "next", ".", "clientComponent", "class", "A", "{", "}"]);
  assert.deepEqual(texts(lexHaxe('@:native("x") var y;')), ["@:", "native", "(", '"x"', ")", "var", "y", ";"]);
});

test("a Haxe '...' string counts like a TypeScript template literal", () => {
  // 1 for the string, plus 2 per $name.
  assert.equal(lexHaxe("'a $name b'").length, 3);
  // 1 for the string, plus 1 and the expression's tokens per ${expr}.
  assert.deepEqual(texts(lexHaxe("'${a + b}c'")), ["'${a + b}c'", "a", "+", "b", "<template-piece>"]);
  assert.equal(lexTs("a.ts", "`${a + b}c`").length, 5);
  // `$$` is a plain dollar sign, and "..." strings never interpolate.
  assert.equal(lexHaxe("'cost $$5'").length, 1);
  assert.equal(lexHaxe('"no $name"').length, 1);
});

test("a Haxe regex literal is one token", () => {
  assert.deepEqual(texts(lexHaxe("~/a\\/b[0-9]+/gi.match(s)")), ["~/a\\/b[0-9]+/gi", ".", "match", "(", "s", ")"]);
});

test("HXX tags and text count exactly like the same JSX", () => {
  const markup = [
    "return <>",
    '  <ul {...props} data-x="1">',
    '    <li key={id} className="row">Some text</li>',
    "    <Input value={v} onChange={handle} />",
    "  </ul>",
    "</>;",
  ].join("\n");
  const haxe = lexHaxe(markup);
  assert.deepEqual(texts(haxe), texts(lexTs("a.tsx", markup)));
  assert.equal(haxe.length, 51);
  assert.equal(haxe.filter((token) => token.text === "<text>").length, 1, "one token per text run");
  // `<` after a name compares or opens type parameters; it starts no HXX.
  assert.deepEqual(texts(lexHaxe("a < b; f(x:Array<Int>);")), ["a", "<", "b", ";", "f", "(", "x", ":", "Array", "<", "Int", ">", ")", ";"]);
});

test("Haxe import and using statements count as imports", () => {
  assert.equal(imports(lexHaxe("package p;\nimport a.B;\nusing c.D;\n@:using(x) class E {}\n")), 2);
});

test("TS comments, JSDoc included, are not tokens", () => {
  const documented = "/** Doc. @param x the value */\nexport function f(x: number) { return x; } // tail\n";
  assert.deepEqual(texts(lexTs("a.ts", documented)), texts(lexTs("a.ts", "export function f(x: number) { return x; }")));
  assert.equal(lexTs("a.ts", documented).length, 13);
});

test("a TS template literal counts its head, middle, and tail", () => {
  assert.deepEqual(texts(lexTs("a.ts", "const s = `a${b}c${d}e`;")), ["const", "s", "=", "`a${", "b", "}c${", "d", "}e`", ";"]);
});

test("JSX text is one token per run and whitespace-only text is none", () => {
  const tokens = lexTs("a.tsx", "const a = <div>\n  <span>hi</span>\n</div>;");
  assert.equal(tokens.filter((token) => token.text === "<text>").length, 1);
  assert.equal(tokens.length, 19);
});

test("TS import declarations count; dynamic imports and re-exports do not", () => {
  const source = 'import a from "a";\nimport type { B } from "b";\nconst c = await import("c");\nexport { d } from "d";\n';
  assert.equal(imports(lexTs("a.ts", source)), 2);
});

test("CSS in a Haxe string table counts as CSS and its wrapper as Haxe", () => {
  const first = ".a { color: red; }";
  const second = "@media (max-width: 10px) { .b { margin: 0 auto; } }";
  const source = `package p;\n\n/** Styles. */\nfunction css():String {\n\treturn [\n\t\t"${first}",\n\t\t"${second}"\n\t].join("\\n");\n}\n`;
  const tokens = lexHaxeCssTable(source);
  // Each of the two table strings is replaced by its CSS tokens.
  assert.equal(tokens.length, lexHaxe(source).length - 2 + lexCss(first).length + lexCss(second).length);
  assert.equal(tokens.length, 46);
  assert.deepEqual(texts(tokens).slice(12, 20), [".", "a", "{", "color", ":", "red", ";", "}"]);
  // The `"\n"` argument of join is not a table element, so it stays one Haxe token.
  assert(texts(tokens).includes('"\\n"'));
  assert.equal(authoredLines(source, tokens), 7, "comment and blank lines are not authored lines");
});

test("CSS and JSON lexers skip comments and whitespace", () => {
  assert.deepEqual(texts(lexCss("/* x */ .a{margin:-1.5rem var(--gap)}")), [".", "a", "{", "margin", ":", "-1.5rem", "var", "(", "--gap", ")", "}"]);
  assert.deepEqual(texts(lexJson('{ "a": [1, true, null] }')), ["{", '"a"', ":", "[", "1", ",", "true", ",", "null", "]", "}"]);
});

const SIDE = {
  exclude: [{ paths: ["app/README.md"], reason: "Documentation, not code." }],
  rules: [
    { area: "externs", paths: ["app/store/Node.hx"] },
    { area: "store", paths: ["app/store/**"] },
  ],
};

test("the first matching rule decides, and exclusions come first", () => {
  const result = classifyFiles(["app/README.md", "app/store/Node.hx", "app/store/Store.hx"], SIDE, "haxe");
  assert.deepEqual(result.counted, [
    { path: "app/store/Node.hx", area: "externs" },
    { path: "app/store/Store.hx", area: "store" },
  ]);
  assert.deepEqual(result.excluded, [{ path: "app/README.md", reason: "Documentation, not code." }]);
});

test("the counter's own path matcher keeps the test-lane path syntax", () => {
  const matches = (pattern, file) => compileMapPattern(pattern).test(file);
  assert(matches("app/*.tsx", "app/page.tsx"));
  assert(!matches("app/*.tsx", "app/todos/page.tsx"));
  assert(matches("app/**", "app/todos/[id]/page.tsx"));
  assert(matches("app/**/page.tsx", "app/page.tsx"));
  assert(matches("app/**/page.tsx", "app/todos/[id]/page.tsx"));
  assert(matches("app/todos/[id]/page.tsx", "app/todos/[id]/page.tsx"));
  assert(!matches("app/todos/[id]/page.tsx", "app/todos/i/page.tsx"));
  assert(matches("lib/?.ts", "lib/a.ts"));
  assert(!matches("lib/?.ts", "lib/ab.ts"));
  assert(!matches("a.b", "axb"));
  for (const bad of ["", "/abs", "a\\b", "a/../b"]) {
    assert.throws(() => compileMapPattern(bad), DxTokensFailure);
  }
});

test("a file that no rule or exclusion covers fails the run and is named", () => {
  assert.throws(
    () => classifyFiles(["app/README.md", "app/store/Node.hx", "app/store/Store.hx", "app/client/New.hx"], SIDE, "haxe"),
    (error) => error instanceof DxTokensFailure && /haxe: no area rule or exclusion covers app\/client\/New\.hx/.test(error.message),
  );
});

test("a pattern that covers no file fails the run", () => {
  assert.throws(
    () => classifyFiles(["app/README.md", "app/store/Store.hx"], SIDE, "haxe"),
    (error) => error instanceof DxTokensFailure && /patterns cover no file: app\/store\/Node\.hx/.test(error.message),
  );
});

// Writes `files` into a new temporary folder and returns the folder and a
// file lister that stands in for Git.
function smallTree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-dx-tokens-"));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  const listFiles = (roots) => roots.flatMap((dir) => fs.readdirSync(path.join(root, dir)).map((name) => `${dir}/${name}`)).sort();
  return { root, listFiles };
}

const AREAS = [
  { id: "routes", title: "1 Routes", kind: "feature", boundary: true },
  { id: "ui", title: "7b UI", kind: "support" },
];

test("measure counts a small tree and refuses an exclusion without a reason", () => {
  const { root, listFiles } = smallTree({
    "hx/Page.hx": "import a.B;\n\nfunction page() return 1;\n",
    "hx/notes.txt": "not code",
    "ts/page.ts": 'import b from "b";\nexport const page = () => 1;\n',
  });
  try {
    const map = {
      areas: AREAS.slice(0, 1),
      pairs: [
        {
          id: "one",
          title: "One",
          role: "measured",
          haxe: { roots: ["hx"], exclude: [{ paths: ["hx/*.txt"], reason: "Notes." }], rules: [{ area: "routes", paths: ["hx/**"] }] },
          twin: { roots: ["ts"], exclude: [], rules: [{ area: "routes", paths: ["ts/**"] }] },
        },
      ],
    };
    const report = measure({ root, map, listFiles });
    const [pair] = report.pairs;
    assert.deepEqual(
      pair.areas[0].haxe,
      { tokens: 12, lines: 2, imports: 1, files: 1 },
      "import a . B ; function page ( ) return 1 ;",
    );
    assert.deepEqual(
      pair.areas[0].twin,
      { tokens: 14, lines: 2, imports: 1, files: 1 },
      'import b from "b" ; export const page = ( ) => 1 ;',
    );
    assert.equal(pair.groups.find((group) => group.id === "boundary").ratio, Number((12 / 14).toFixed(4)));
    assert.deepEqual(report.combined, { areas: pair.areas, groups: pair.groups }, "one pair is its own combined total");
    assert.deepEqual(report.excluded, [{ pair: "one", side: "haxe", path: "hx/notes.txt", reason: "Notes." }]);

    map.pairs[0].haxe.exclude[0].reason = " ";
    assert.throws(() => measure({ root, map, listFiles }), /one haxe exclusion hx\/\*\.txt needs a reason/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a shared Haxe file counts once in each pair, and the combined total is the sum of the pairs", () => {
  const { root, listFiles } = smallTree({
    "hx-a/Page.hx": "function a() return 1;\n",
    "hx-b/Page.hx": "function b() return 2;\n",
    "ui/Button.hx": "extern class Button {}\n",
    "ts-a/page.ts": "export const a = 1;\n",
    "ts-a/button.ts": "export const Button = 1;\n",
    "ts-b/page.ts": "export const b = 2;\n",
    "ts-b/button.ts": "export const Button = 1;\n",
  });
  try {
    const haxe = (dir, uiArea = "ui") => ({
      roots: [dir, "ui"],
      exclude: [],
      rules: [
        { area: uiArea, paths: ["ui/**"] },
        { area: "routes", paths: [`${dir}/**`] },
      ],
    });
    const twin = (dir) => ({
      roots: [dir],
      exclude: [],
      rules: [
        { area: "ui", paths: [`${dir}/button.ts`] },
        { area: "routes", paths: [`${dir}/**`] },
      ],
    });
    const map = {
      areas: AREAS,
      pairs: [
        { id: "a", title: "A", role: "measured", haxe: haxe("hx-a"), twin: twin("ts-a") },
        { id: "b", title: "B", role: "supplementary", haxe: haxe("hx-b"), twin: twin("ts-b") },
      ],
    };
    const report = measure({ root, map, listFiles });
    const ui = (table) => table.areas.find((area) => area.id === "ui");
    // `extern class Button {}` is 5 tokens and `export const Button = 1;` is 6.
    for (const pair of report.pairs) assert.deepEqual([ui(pair).haxe.tokens, ui(pair).twin.tokens], [5, 6]);
    assert.deepEqual([ui(report.combined).haxe.tokens, ui(report.combined).twin.tokens], [10, 12], "both sides count one copy per pair");
    for (const id of ["code", "all"]) {
      const group = (table) => table.groups.find((entry) => entry.id === id);
      const sum = (side) => report.pairs.reduce((total, pair) => total + group(pair)[side].tokens, 0);
      assert.deepEqual([group(report.combined).haxe.tokens, group(report.combined).twin.tokens], [sum("haxe"), sum("twin")]);
    }
    assert.deepEqual(report.shared, [{ side: "haxe", path: "ui/Button.hx", area: "ui", tokens: 5, pairs: ["a", "b"] }]);

    map.pairs[1].haxe = haxe("hx-b", "routes");
    assert.throws(() => measure({ root, map, listFiles }), /ui\/Button\.hx has more than one area \(ui in a, routes in b\)/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("each pair fails closed on its own files and patterns", () => {
  const { root, listFiles } = smallTree({
    "hx-a/Page.hx": "function a() return 1;\n",
    "hx-b/Page.hx": "function b() return 2;\n",
    "hx-b/New.hx": "function c() return 3;\n",
    "ts/page.ts": "export const a = 1;\n",
  });
  try {
    const side = (dir, paths) => ({ roots: [dir], exclude: [], rules: [{ area: "routes", paths }] });
    const map = {
      areas: AREAS.slice(0, 1),
      pairs: [
        { id: "a", title: "A", role: "measured", haxe: side("hx-a", ["hx-a/**"]), twin: side("ts", ["ts/**"]) },
        { id: "b", title: "B", role: "supplementary", haxe: side("hx-b", ["hx-b/Page.hx"]), twin: side("ts", ["ts/**"]) },
      ],
    };
    assert.throws(() => measure({ root, map, listFiles }), /b haxe: no area rule or exclusion covers hx-b\/New\.hx/);
    map.pairs[1].haxe = side("hx-b", ["hx-b/**", "hx-b/Gone.hx"]);
    assert.throws(() => measure({ root, map, listFiles }), /b haxe: these patterns cover no file: hx-b\/Gone\.hx/);
    map.pairs[1].haxe = side("hx-b", ["hx-b/**"]);
    map.pairs[1].role = "headline";
    assert.throws(() => measure({ root, map, listFiles }), /pair "b" needs a unique id, a title, and a role \(measured or supplementary\)/);
    map.pairs[1].role = "supplementary";
    map.pairs[1].id = "a";
    assert.throws(() => measure({ root, map, listFiles }), /pair "a" needs a unique id, a title, and a role/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the repository's area map covers every authored file of both pairs and gives the same report twice", () => {
  const first = measure();
  // D1 reads only the pairs that docs/vision.md names. Commerce is supplementary.
  assert.deepEqual(
    first.pairs.map((pair) => [pair.id, pair.role]),
    [
      ["field-ledger", "measured"],
      ["commerce", "supplementary"],
    ],
  );
  for (const pair of first.pairs) {
    for (const side of ["haxe", "twin"]) {
      assert(first.files.some((file) => file.pair === pair.id && file.side === side), `${pair.id} ${side} counts files`);
    }
  }
  // The printed report calls only the measured pair D1.
  const headings = formatReport(first)
    .split("\n")
    .filter((line) => /^(Field Ledger|Common Ground|Combined)/.test(line));
  assert.deepEqual(headings, [
    "Field Ledger (measured pair, read by D1): Haxe app and TypeScript twin",
    "Common Ground commerce (supplementary pair, not a D1 measure): Haxe app and TypeScript twin",
    "Combined: the sum of all 2 pairs (informational, not a D1 measure)",
  ]);
  // Each twin is a standalone app, so no twin file counts in two pairs.
  assert.deepEqual(
    first.shared.filter((file) => file.side === "twin"),
    [],
  );
  assert.deepEqual(measure(), first);
});

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

// The Haxe package of a module under a `haxe/` source root, such as `showcase.ui`.
function haxePackage(file) {
  const start = file.lastIndexOf("/haxe/");
  return start === -1 ? null : file.slice(start + "/haxe/".length, file.lastIndexOf("/")).split("/").join(".");
}

// Returns a check for whether a source names an excluded code file: by its
// Haxe module path, by its bare type name from a module that sees the package
// (the same package, or a wildcard import of it), by its package export, or by
// a relative import of its file name. The bare-name check reads identifier
// tokens, so a comment or string that mentions the name does not count.
function referenceCheck(file, root) {
  const name = path.basename(file).replace(/\.[^.]+$/, "");
  if (file.endsWith(".hx")) {
    const pkg = haxePackage(file);
    const modulePath = new RegExp(`\\b${escape(pkg === null ? name : `${pkg}.${name}`)}\\b`);
    return (text, counted) => {
      if (modulePath.test(text)) return true;
      if (pkg === null || !counted.endsWith(".hx")) return false;
      const tokens = lexHaxe(text);
      const texts = tokens.map((token) => token.text);
      const wildcard = texts.join(" ").includes(`import ${pkg.split(".").join(" . ")} . * ;`);
      return (haxePackage(counted) === pkg || wildcard) && texts.includes(name);
    };
  }
  const patterns = [new RegExp(`["']\\.\\.?/(?:[^"'\\n]*/)?${escape(name)}(?:\\.tsx?)?["']`)];
  for (let dir = path.dirname(file); dir !== "."; dir = path.dirname(dir)) {
    const manifest = path.join(root, dir, "package.json");
    if (!fs.existsSync(manifest)) continue;
    const pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
    for (const [key, target] of Object.entries(pkg.exports ?? {})) {
      if (target === `./${path.relative(dir, file)}`) patterns.push(new RegExp(`["']${escape(pkg.name + key.slice(1))}["']`));
    }
    break;
  }
  return (text) => patterns.some((pattern) => pattern.test(text));
}

const CODE_FILE = /\.(?:hx|[cm]?[jt]sx?)$/;

// Lists each counted code file that names a code file that the same pair
// excludes. Exclusions are per pair: a primitive that one pair excludes can
// count in another pair. A package.json export map declares files; it does not
// use them.
function referencesToExcludedCode(report, root) {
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

test("no counted file uses a code file that its pair excludes", () => {
  assert.deepEqual(referencesToExcludedCode(measure(), ROOT), []);
});

test("the excluded-code check is per pair: commerce uses the Sheet that Field Ledger excludes", () => {
  const map = JSON.parse(fs.readFileSync(path.join(ROOT, AREA_MAP), "utf8"));
  const sheet = "examples/showcase-ui/haxe/showcase/ui/Sheet.hx";
  assert(map.pairs.find((pair) => pair.id === "field-ledger").haxe.exclude.some((entry) => entry.paths.includes(sheet)));
  map.pairs.find((pair) => pair.id === "commerce").haxe.exclude.push({ paths: [sheet], reason: "Negative control." });
  assert.deepEqual(referencesToExcludedCode(measure({ map }), ROOT), [
    `commerce: examples/showcase-commerce/haxe/commerce/client/ShopClient.hx -> ${sheet}`,
  ]);
});

test("gitFiles ignores a GIT_DIR and GIT_INDEX_FILE that a Git hook sets", () => {
  const names = ["GIT_DIR", "GIT_INDEX_FILE"];
  const saved = names.map((name) => process.env[name]);
  const sentinel = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-dx-tokens-git-"));
  try {
    const expected = gitFiles(["benchmarks/commerce-ts"]);
    assert(expected.includes("benchmarks/commerce-ts/package.json"));
    process.env.GIT_DIR = path.join(sentinel, ".git");
    process.env.GIT_INDEX_FILE = path.join(sentinel, ".git", "index");
    assert.deepEqual(gitFiles(["benchmarks/commerce-ts"]), expected);
  } finally {
    names.forEach((name, index) => {
      if (saved[index] === undefined) delete process.env[name];
      else process.env[name] = saved[index];
    });
    fs.rmSync(sentinel, { recursive: true, force: true });
  }
});

test("the excluded-code check finds Haxe, bare same-package, package, and relative references", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-dx-tokens-"));
  try {
    const files = {
      "ui/package.json": JSON.stringify({ name: "@x/ui", exports: { "./sheet": "./src/sheet.tsx" } }),
      "ui/src/sheet.tsx": "export const Sheet = 1;\n",
      "ui/haxe/x/ui/Sheet.hx": "package x.ui;\n",
      "ui/src/command.tsx": 'import { Sheet } from "./sheet";\n',
      "app/Page.hx": "import x.ui.Sheet;\n",
      "app/page.tsx": 'import { Sheet } from "@x/ui/sheet";\n',
      "app/Clean.hx": "// x.ui.SheetLike is another module.\nimport x.ui.Button;\n",
      // Same package: the bare name `Sheet` needs no import.
      "ui/haxe/x/ui/Button.hx": "package x.ui;\n\n/** Radix Sheet-backed. */\ntypedef ButtonProps = {\n\tfinal sheet:Sheet;\n}\n",
      // Same package, but `Sheet` is only in a comment and strings.
      "ui/haxe/x/ui/Card.hx": 'package x.ui;\n\n/** A Sheet-like card. */\n@:jsRequire("@x/ui/card", "Sheet")\nextern class Card {}\n',
      // Another package sees the bare name through a wildcard import, and not without one.
      "app/haxe/app/Wild.hx": "package app;\n\nimport x.ui.*;\n\nvar sheet:Sheet;\n",
      "app/haxe/app/Other.hx": "package app;\n\nvar sheet:Sheet;\n",
    };
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    }
    const entries = (pair, paths) => paths.map((file) => ({ pair, side: "haxe", path: file }));
    const report = {
      excluded: entries("a", ["ui/src/sheet.tsx", "ui/haxe/x/ui/Sheet.hx", "ui/package.json"]),
      // Pair b counts the Sheet that pair a excludes, and pair b's files may use it.
      files: [
        ...entries("a", ["ui/src/command.tsx", "app/Page.hx", "app/page.tsx", "app/Clean.hx"]),
        ...entries("a", ["ui/haxe/x/ui/Button.hx", "ui/haxe/x/ui/Card.hx", "app/haxe/app/Wild.hx", "app/haxe/app/Other.hx"]),
        ...entries("b", ["ui/src/sheet.tsx", "ui/haxe/x/ui/Sheet.hx", "app/Page.hx"]),
      ],
    };
    assert.deepEqual(referencesToExcludedCode(report, root), [
      "a: ui/src/command.tsx -> ui/src/sheet.tsx",
      "a: app/page.tsx -> ui/src/sheet.tsx",
      "a: app/Page.hx -> ui/haxe/x/ui/Sheet.hx",
      "a: ui/haxe/x/ui/Button.hx -> ui/haxe/x/ui/Sheet.hx",
      "a: app/haxe/app/Wild.hx -> ui/haxe/x/ui/Sheet.hx",
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
