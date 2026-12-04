import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  checkAgentsFiles,
  checkFilledCopy,
  cleanEnv,
  copyTracked,
  FIXTURES,
  isolationProblems,
  makeFieldLedgerStandalone,
  parseTemplate,
  prepareOut,
  repositoryRoots,
  seedFieldLedgerLock,
  ROOT,
  TEMPLATE_PATH,
} from "./d8-fixtures.mjs";

const TEMPLATE = fs.readFileSync(TEMPLATE_PATH, "utf8");
const FIELD_LEDGER = fs.readFileSync(path.join(ROOT, "benchmarks/d8/field-ledger.AGENTS.md"), "utf8");
const ROOT_DEV_DEPENDENCIES = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).devDependencies;

function scratch(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-d8-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return fs.realpathSync(directory);
}

test("both committed AGENTS.md copies follow the template and its line limit", () => {
  assert.doesNotThrow(() => checkAgentsFiles());
  const { limit } = parseTemplate(TEMPLATE);
  assert.equal(limit, 40);
  for (const fixture of FIXTURES) {
    const copy = fs.readFileSync(path.join(ROOT, "benchmarks/d8", fixture.agents), "utf8");
    assert.deepEqual(checkFilledCopy(TEMPLATE, copy), [], fixture.agents);
  }
});

test("a copy that changes a fixed line breaks the template", () => {
  const changed = FIELD_LEDGER.replace("## Rules", "## Guidance");
  assert.match(checkFilledCopy(TEMPLATE, changed).join("\n"), /the template has "## Rules"/);
});

test("a copy that changes the fixed text around an inline slot breaks the template", () => {
  const changed = FIELD_LEDGER.replace("- Keep strict typing. Do not add", "- Prefer strict typing. Avoid");
  assert.match(checkFilledCopy(TEMPLATE, changed).join("\n"), /Keep strict typing/);
});

test("a copy over the line limit or over a slot's line range breaks the template", () => {
  const longer = FIELD_LEDGER.replace("## Layout\n\n", "## Layout\n\n- one\n- two\n- three\n");
  assert.match(checkFilledCopy(TEMPLATE, longer).join("\n"), /the limit is 40/);
  const summary = FIELD_LEDGER.replace("NextJsHx. NextJsHx", "NextJsHx.\nA\nB\nNextJsHx");
  assert.notDeepEqual(checkFilledCopy(TEMPLATE, summary), []);
});

test("a copy with an unfilled or empty slot breaks the template", () => {
  assert.match(
    checkFilledCopy(TEMPLATE, FIELD_LEDGER.replace("`npm run build`", "{{build}}")).join("\n"),
    /unfilled/,
  );
  const noStack = FIELD_LEDGER.replace(/## Stack\n\n[\s\S]*?\n\n## Commands/, "## Stack\n\n\n## Commands");
  assert.notDeepEqual(checkFilledCopy(TEMPLATE, noStack), []);
});

test("the template parser rejects touching block slots and a missing limit", () => {
  assert.throws(() => parseTemplate("<!-- at most 9 lines -->\n{{a:0-1}}\n{{b:0-1}}\n"), /must not touch/);
  assert.throws(() => parseTemplate("<!-- no limit -->\n# x\n"), /at most N lines/);
  assert.throws(() => parseTemplate("<!-- at most 9 lines -->\n# {{Bad}}\n"), /malformed/);
});

test("the Field Ledger rewrites still match the example, and its copied sources stay inside", (t) => {
  const app = path.join(scratch(t), "field-ledger");
  copyTracked(FIXTURES[0], app);
  assert.equal(fs.existsSync(path.join(app, "README.md")), false);
  assert.notDeepEqual(isolationProblems(app, repositoryRoots()), [], "the unchanged example reaches the repository");
  makeFieldLedgerStandalone(app, {
    cliTarball: "cli.tgz",
    showcaseVersion: JSON.parse(fs.readFileSync(path.join(ROOT, "examples/showcase-ui/package.json"), "utf8")).version,
    rootDevDependencies: ROOT_DEV_DEPENDENCIES,
  });
  const manifest = JSON.parse(fs.readFileSync(path.join(app, "package.json"), "utf8"));
  assert.equal(manifest.dependencies["@nextjshx/showcase-ui"], "file:showcase-ui");
  assert.equal(manifest.devDependencies["@nextjshx/cli-internal"], "file:vendor/cli.tgz");
  for (const name of ["@types/node", "@types/react", "@types/react-dom", "lix"]) {
    assert.equal(manifest.devDependencies[name], ROOT_DEV_DEPENDENCIES[name], name);
  }
  assert.doesNotMatch(JSON.stringify(manifest), /\.\.\//);
  assert.doesNotMatch(fs.readFileSync(path.join(app, "nextjshx.config.json"), "utf8"), /\.\.\//);
  assert.match(fs.readFileSync(path.join(app, "styles/app.css"), "utf8"), /@source "\.\.\/showcase-ui\/src";/);
  assert.deepEqual(isolationProblems(app, repositoryRoots()), []);
  assert.throws(
    () => makeFieldLedgerStandalone(app, { cliTarball: "cli.tgz", showcaseVersion: "0.0.0", rootDevDependencies: ROOT_DEV_DEPENDENCIES }),
    /update the D8 fixture rewrite/,
  );
});

test("the Field Ledger starting lockfile keeps what the app reaches, with showcase-ui moved into the app", () => {
  const rootLock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "examples/todoapp-next/package.json"), "utf8"));
  manifest.dependencies["@nextjshx/showcase-ui"] = "file:showcase-ui";
  const roots = [...Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }), "@genes-ts/tooling", "lix"];
  const { packages } = seedFieldLedgerLock(rootLock, manifest, roots);
  assert.deepEqual(packages["node_modules/@nextjshx/showcase-ui"], { resolved: "showcase-ui", link: true });
  assert.ok(packages["showcase-ui"]);
  assert.ok(packages["showcase-ui/node_modules/@radix-ui/react-separator"]);
  assert.ok(packages["node_modules/next"] && packages["node_modules/@genes-ts/tooling"] && packages["node_modules/lix"]);
  assert.equal(packages["node_modules/typescript"].resolved, "https://registry.npmjs.org/typescript/-/typescript-6.0.2.tgz");
  assert.equal(packages["node_modules/@playwright/test"], undefined, "an optional peer of next is not kept");
  assert.equal(packages["node_modules/eslint"], undefined, "a root-only package is not kept");
  assert.deepEqual(Object.keys(packages).filter((key) => key.startsWith("examples/") || key.startsWith("tools/")), []);
});

test("the twin's copied sources stay inside without the files the fixture leaves out", (t) => {
  const app = path.join(scratch(t), "field-ledger-ts");
  copyTracked(FIXTURES[1], app);
  for (const left of FIXTURES[1].omit) assert.equal(fs.existsSync(path.join(app, left)), false, left);
  assert.ok(fs.existsSync(path.join(app, "package-lock.json")));
  assert.deepEqual(isolationProblems(app, repositoryRoots()), []);
  fs.copyFileSync(path.join(ROOT, "benchmarks/field-ledger-ts/playwright.config.mjs"), path.join(app, "playwright.config.mjs"));
  assert.match(isolationProblems(app, repositoryRoots()).join("\n"), /playwright\.config\.mjs: relative path/);
});

test("the isolation check accepts links and relative paths that stay inside", (t) => {
  const root = scratch(t);
  const app = path.join(root, "field-ledger");
  fs.mkdirSync(path.join(app, "showcase-ui/src"), { recursive: true });
  fs.mkdirSync(path.join(app, "node_modules/@nextjshx"), { recursive: true });
  fs.symlinkSync("../../showcase-ui", path.join(app, "node_modules/@nextjshx/showcase-ui"));
  fs.mkdirSync(path.join(app, "styles"));
  fs.writeFileSync(path.join(app, "styles/app.css"), '@source "../showcase-ui/src";\n');
  fs.writeFileSync(path.join(app, "notes.txt"), `${root}/field-ledger-ts-other is a different name\n`);
  assert.deepEqual(isolationProblems(app, [path.join(root, "field-ledger-ts")]), []);
});

test("the isolation check rejects links, paths, and Git metadata that reach out", (t) => {
  const root = scratch(t);
  const app = path.join(root, "field-ledger");
  const other = path.join(root, "field-ledger-ts");
  fs.mkdirSync(path.join(app, "node_modules/@nextjshx"), { recursive: true });
  fs.mkdirSync(other);
  fs.symlinkSync(path.join(ROOT, "examples/showcase-ui"), path.join(app, "node_modules/@nextjshx/showcase-ui"));
  fs.symlinkSync("../field-ledger-ts", path.join(app, "twin"));
  fs.writeFileSync(path.join(app, "nextjshx.config.json"), '{"haxe":{"sourceRoots":["../showcase-ui/haxe"]}}\n');
  fs.writeFileSync(path.join(app, "absolute.txt"), `see ${ROOT}/examples\n`);
  fs.writeFileSync(path.join(app, "sibling.txt"), `see ${other}/app\n`);
  fs.mkdirSync(path.join(app, ".git"));
  const problems = isolationProblems(app, [...repositoryRoots(), other]).join("\n");
  assert.match(problems, /node_modules\/@nextjshx\/showcase-ui: symbolic link/);
  assert.match(problems, /twin: symbolic link/);
  assert.match(problems, /nextjshx\.config\.json: relative path/);
  assert.match(problems, /absolute\.txt: names/);
  assert.match(problems, /sibling\.txt: names/);
  assert.match(problems, /\.git: Git metadata/);
});

test("--out must be an empty folder outside the repository", (t) => {
  assert.throws(() => prepareOut(path.join(ROOT, ".tmp-d8-out")), /outside the repository/);
  assert.equal(fs.existsSync(path.join(ROOT, ".tmp-d8-out")), false);
  const root = scratch(t);
  fs.writeFileSync(path.join(root, "file"), "x");
  assert.throws(() => prepareOut(root), /empty folder/);
  const fresh = path.join(root, "new");
  assert.equal(prepareOut(fresh), fresh);
  const linked = path.join(root, "link");
  fs.symlinkSync(ROOT, linked);
  assert.throws(() => prepareOut(path.join(linked, "x")), /resolves inside/);
});

test("child processes get no GIT_* variables, npm run variables, or repository PATH entries", () => {
  const env = cleanEnv(
    {
      GIT_DIR: "/x",
      GIT_INDEX_FILE: "/y",
      npm_config_local_prefix: ROOT,
      npm_package_name: "nextjshx",
      npm_config_cache: "/cache",
      INIT_CWD: ROOT,
      PATH: [path.join(ROOT, "node_modules/.bin"), "/usr/bin"].join(path.delimiter),
    },
    [ROOT],
  );
  assert.equal(env.GIT_DIR, undefined);
  assert.equal(env.GIT_INDEX_FILE, undefined);
  assert.equal(env.npm_config_local_prefix, undefined);
  assert.equal(env.npm_package_name, undefined);
  assert.equal(env.INIT_CWD, undefined);
  assert.equal(env.npm_config_cache, "/cache");
  assert.equal(env.PATH, "/usr/bin");
});
