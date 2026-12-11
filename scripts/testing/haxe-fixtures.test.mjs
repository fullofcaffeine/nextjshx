import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { prepareStableCssModule } from "../fixtures/next-stable-css-modules.mjs";
import { copyStableFixture } from "./haxe-fixtures.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SHARED = "tests/fixtures/next-stable";
const COPY = "tests/haxe/.tmp/next-stable";

// haxe.positive declares only tests/haxe/.tmp as written. cli.dev and the
// fixture lanes build the shared fixture in place, so this lane must write
// only into its own copy (nxhx-s8y.1.120).

test("the next-stable build that haxe.positive compiles writes only into its copy", () => {
  const { copy, build } = copyStableFixture();
  assert.equal(path.relative(ROOT, copy).split(path.sep).join("/"), COPY);
  assert.equal(build, `${COPY}/build.hxml`);
  const text = fs.readFileSync(path.join(ROOT, build), "utf8");
  assert(!text.includes(SHARED), `${build} still names ${SHARED}`);
  const outputs = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(-js|--js|-D nextjshx\.(generated-root|adapter-plan-output)=)/.test(line));
  assert.equal(outputs.length, 3, `expected -js and two output defines in ${build}:\n${text}`);
  for (const line of outputs) {
    const target = line.replace(/^(-js|--js)\s+/, "").replace(/^-D [^=]+=/, "");
    assert(target.startsWith(`${COPY}/`), `${line} writes outside ${COPY}`);
  }
  for (const generated of ["src-gen", ".nextjshx", ".next", "node_modules"]) {
    assert(!fs.existsSync(path.join(copy, generated)), `the copy took the shared ${generated}`);
  }
});

test("the CSS Module preparation writes into the fixture folder that it is given", async () => {
  const { copy } = copyStableFixture();
  const result = await prepareStableCssModule(copy);
  assert.equal(result.outputDigests.length, 4);
  for (const output of result.outputDigests) {
    assert(fs.statSync(path.join(copy, output.path)).isFile(), `${output.path} is not in ${COPY}`);
  }
});
