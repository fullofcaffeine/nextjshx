import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { generateUiExterns, staleFiles, UiExternFailure } from "./ui-externs.mjs";

/** Makes a small project with one component file, `part.tsx`, and runs `body` in it. */
function withProject(source, config, body) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-ui-externs-"));
  try {
    const write = (name, text) => {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      fs.writeFileSync(path.join(root, name), text);
    };
    write("tsconfig.json", JSON.stringify({ compilerOptions: { lib: ["es2022"], strict: true, target: "es2022", types: [] } }));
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
const generate = (source, config = {}) =>
  withProject(source, config, (file) => [...generateUiExterns(file).values()][0]);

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
    ['boolean | "mixed"', /Part\.odd has the type .*mixes a boolean/],
    ["{ deep: string }", /Part\.odd .*does not know this type/],
    ["unknown", /Part\.odd .*does not know this type/],
    ["any", /Part\.odd .*does not know this type/],
    ["number | string[]", /Part\.odd .*does not know this union/],
    ["() => string", /Part\.odd .*the function returns a value/],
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

test("a TypeScript error and a config entry without a match stop the run", () => {
  assert.throws(() => generate("export const Part = missing;\n"), /TypeScript reports 1 error/);
  assert.throws(() => generate(component("label?: string"), { omit: { "Part.gone": "Old." } }), /match nothing: omit Part\.gone/);
  assert.throws(
    () => generate(component('tone?: "warm"'), { values: { "Part.tone": ["cold"] } }),
    /does not have the value cold/,
  );
});

test("a changed byte is stale, and a Haxe file that nobody lists is an error", () => {
  withProject(component("label?: string"), {}, (file, write) => {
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
