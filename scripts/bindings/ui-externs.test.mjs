import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { CONFIG_PATH, generateUiExterns, staleFiles, UiExternFailure } from "./ui-externs.mjs";

/** Makes a small project with one component file, `part.tsx`, and runs `body` in it. */
function withProject(source, config, types, body) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-ui-externs-"));
  try {
    const write = (name, text) => {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      fs.writeFileSync(path.join(root, name), text);
    };
    write("tsconfig.json", JSON.stringify({ compilerOptions: { lib: ["es2022"], strict: true, target: "es2022", types } }));
    // React's types need the browser library. The other tests are faster without both.
    if (types.length > 0) {
      write("tsconfig.json", JSON.stringify({ compilerOptions: { lib: ["es2022", "dom"], strict: true, types } }));
      fs.symlinkSync(path.resolve(import.meta.dirname, "../../node_modules"), path.join(root, "node_modules"));
    }
    write("src/part.tsx", source);
    write("haxe/Slot.hx", "");
    write(
      "ui-externs.json",
      JSON.stringify({
        source: "src",
        output: "haxe",
        package: "ui",
        importPath: "ui",
        modules: ["part"],
        handwritten: ["Slot"],
        ...config,
      }),
    );
    return body(path.join(root, "ui-externs.json"), write);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const component = (props, name = "Part") => `export function ${name}(props: { ${props} }): void { void props; }\n`;
const generate = (source, config = {}, types = []) =>
  withProject(source, config, types, (file) => [...generateUiExterns(file).values()][0]);

test("types map to exact Haxe types, and union values are sorted", () => {
  const text = generate(
    component(
      'tone?: "warm" | "cold"; rows?: number; ratio: number; tags?: string[]; onOpen?: (open: boolean) => void; label?: string | number',
    ),
  );
  for (const line of [
    'enum abstract PartTone(String) to String {\n\tfinal Cold = "cold";\n\tfinal Warm = "warm";\n}',
    "\t@:ts.optional\n\tfinal ?rows:Int;",
    "\tfinal ratio:Float;",
    "\tfinal ?tags:Array<String>;",
    "\tfinal ?onOpen:Bool->Void;",
    "\tfinal ?label:String;",
    '@:jsRequire("ui/part", "Part")\n@:genes.jsxComponentProps("ui.Part.PartProps")\nextern class Part {}',
  ]) {
    assert(text.includes(line), `missing:\n${line}\nin:\n${text}`);
  }
  assert.doesNotMatch(text, /Dynamic|\bAny\b/);
});

test("asChild gives a second view that needs the flag and exactly one element", () => {
  const text = generate(component('asChild?: boolean; tone?: "warm" | "cold"'));
  const [, plain, slotted] = text.match(/typedef PartProps = \{([^}]*)\}[^]*typedef SlottedPartProps = \{([^}]*)\}/);
  assert.doesNotMatch(plain, /asChild/);
  assert.match(slotted, /final asChild:Bool;\n\tfinal children:Element;/);
  assert.match(text, /extern class SlottedPart \{\}/);
});

test("components with the same props share one typedef", () => {
  const text = generate(component("label?: string", "Top") + component("label?: string", "End"));
  assert.equal(text.match(/^typedef /gm).length, 1);
  assert.equal(text.match(/^extern class /gm).length, 2);
});

test("a type that the script does not know stops the run and names the prop", () => {
  for (const [type, reason] of [
    ['boolean | "mixed"', /Part\.odd has the type .*some boolean values, or a boolean and other types/],
    ["true", /Part\.odd .*some boolean values/],
    ["{ deep: string }", /Part\.odd .*does not know this type/],
    ["unknown", /Part\.odd .*does not know this type/],
    ["any", /Part\.odd .*does not know this type/],
    ["number | string[]", /Part\.odd .*does not know this union/],
    ["() => string", /Part\.odd .*the function returns a value/],
    ["{ (open: boolean): void; (id: string): void }", /Part\.odd .*more than one signature/],
    // Haxe receives a callback parameter, so its type must be exact.
    ["(value: string | number) => void", /Part\.odd .*type of a callback parameter/],
    ["(value: string | null) => void", /Part\.odd .*type of a callback parameter/],
    ["(value?: string) => void", /Part\.odd .*type of a callback parameter/],
    ["(done: (id: string) => void) => void", /Part\.odd .*type of a callback parameter/],
    ['"2xl" | "sm"', /Part\.odd .*"2xl" gives no Haxe name/],
    ['"a-b" | "aB"', /Part\.odd .*two values give the same Haxe name/],
  ]) {
    assert.throws(() => generate(component(`odd?: ${type}`)), (error) => {
      assert(error instanceof UiExternFailure, String(error));
      assert.match(error.message, reason);
      return true;
    });
  }
  assert.doesNotMatch(
    generate(component("odd?: unknown; label?: string"), { omit: { "Part.odd": "Not in use." } }),
    /odd/,
  );
});

test("a prop that React also declares keeps the type of the component, in both orders", () => {
  const own = '{ color?: "red" | "blue"; prefix?: string }';
  const react = 'React.ComponentProps<"div">';
  for (const type of [`${react} & ${own}`, `${own} & ${react}`]) {
    const text = generate(
      `import type * as React from "react";\nexport function Part(props: ${type}): void { void props; }\n`,
      {},
      ["react"],
    );
    assert.match(text, /final \?color:PartColor;/, type);
    assert.match(text, /final \?prefix:String;/, type);
    assert.match(text, /final \?children:ReactNode;/, type);
    assert.match(text, /final \?onClick:MouseEvent<js\.html\.DivElement>->Void;/, type);
  }
});

test("children keep their type: only ReactNode is known, and it can be required", () => {
  const withChildren = (type) => `import type * as React from "react";\n${component(`children${type}`)}`;
  assert.match(generate(withChildren(": React.ReactNode"), {}, ["react"]), /\tfinal children:ReactNode;/);
  for (const type of [": React.ReactElement", ": string", "?: (open: boolean) => void"]) {
    assert.throws(() => generate(withChildren(type), {}, ["react"]), /Part\.children .*only children of the type ReactNode/);
  }
});

test("the view with asChild changes the target of each event", () => {
  const event = (name) => `event${name}: React.${name}Event<HTMLDivElement>`;
  const text = generate(
    `import type * as React from "react";\n${component(`asChild?: boolean; onMove?: (${event("Mouse")}, ${event("Focus")}) => void`)}`,
    {},
    ["react"],
  );
  assert.match(text, /final \?onMove:\(MouseEvent<js\.html\.DivElement>, FocusEvent<js\.html\.DivElement>\)->Void;/);
  assert.match(text, /final \?onMove:\(MouseEvent<js\.html\.Element>, FocusEvent<js\.html\.Element>\)->Void;/);
});

test("an export or a name that gives no correct extern stops the run", () => {
  for (const [source, reason] of [
    ["export default function Part(): void {}\n", /part: default: this script binds only named exports/],
    ["export const Part = { Root(): void {} };\n", /part: Part: it is not a function component/],
    ["export class Part { render(): void {} }\n", /part: Part: it is not a function component/],
    ['export function Part(props: { kind: "a"; x: string } | { kind: "b"; y: string }): void { void props; }\n', /part: Part: its props are a union/],
    [component('"data-x"?: string'), /Part\.data-x .*Haxe cannot use this name/],
    [component("for?: string"), /Part\.for .*Haxe cannot use this name/],
    [
      component('barTone?: "a"') + component('tone?: "b"', "PartBar"),
      /PartBar\.tone and the values of Part\.barTone both give the Haxe name PartBarTone/,
    ],
  ]) {
    assert.throws(() => generate(source), (error) => {
      assert(error instanceof UiExternFailure, String(error.stack));
      assert.match(error.message, reason);
      return true;
    });
  }
});

test("the benchmark counts a file as generated only when this script writes it", () => {
  const root = path.resolve(path.dirname(CONFIG_PATH), "../..");
  const written = new Set([...generateUiExterns(CONFIG_PATH).keys()].map((file) => path.relative(root, file)));
  const map = JSON.parse(fs.readFileSync(path.join(root, "benchmarks/dx-areas.json"), "utf8"));
  const counted = map.pairs.flatMap((pair) =>
    pair.haxe.rules.filter((rule) => rule.area === "generated").flatMap((rule) => rule.paths),
  );
  assert(counted.length > 0);
  assert.deepEqual(counted.filter((file) => !written.has(file)), []);
});

test("a TypeScript error and a config entry without a match stop the run", () => {
  assert.throws(() => generate("export const Part = missing;\n"), /TypeScript reports 1 error/);
  assert.throws(() => generate(component("label?: string"), { omit: { "Part.gone": "Old." } }), /match nothing: omit Part\.gone/);
  assert.throws(
    () => generate(component('tone?: "warm"'), { values: { "Part.tone": ["cold"] } }),
    /does not have the value cold/,
  );
});

test("a changed byte is stale, and a Haxe file that nobody lists is an error", () => {
  withProject(component("label?: string"), {}, [], (file, write) => {
    assert.equal(staleFiles(file).length, 1, "the file does not exist yet");
    const [[target, text]] = staleFiles(file);
    fs.writeFileSync(target, text);
    assert.deepEqual(staleFiles(file), []);
    fs.writeFileSync(target, text.replace("String", "Int"));
    assert.equal(staleFiles(file).length, 1);
    write("haxe/Extra.hx", "");
    assert.throws(() => staleFiles(file), /Extra\.hx: not generated, and not under `handwritten`/);
  });
});
