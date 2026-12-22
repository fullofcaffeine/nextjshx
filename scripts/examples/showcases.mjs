#!/usr/bin/env node

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs, realpathSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright-core";
import ts from "typescript";

import { launchBoundedBrowser, withStepDeadline } from "../testing/bounded-browser.mjs";
import { pickDevServerEnv } from "../testing/dev-server-env.mjs";
import { startServer, stopProcessTree } from "../testing/process-tree.mjs";
import { NEXT_VERSION, REACT_VERSION } from "../compat/next-version.mjs";
import { assertSupportedNode } from "../compat/node-version.mjs";
import { checkAdapterIgnores } from "./adapter-ignores.mjs";

// Playwright gives some calls no timeout, such as page.evaluate and
// locator.count, so each one goes through the shared step deadline
// (docs/testing.md, "Browser step deadlines").
const browserCall = (step, call) =>
  withStepDeadline(call, { label: "showcases", step, timeoutMs: 60_000 });

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CLI_BIN = path.join(ROOT, "tools/cli/.tmp/src/cli.js");
const NEXT_BIN = path.join(ROOT, "node_modules/next/dist/bin/next");
const TSC_BIN = path.join(ROOT, "node_modules/typescript/bin/tsc6");
// COMMERCE_APP_DIR runs only the commerce browser smoke, against another production build of
// the same app, such as the TypeScript twin in benchmarks/commerce-ts. Build that app first; it
// starts with its own Next. Unset, `verify commerce` checks and builds the Haxe example. An empty
// value fails, so a blank variable cannot test whatever build is in the current folder.
const COMMERCE_APP_DIR = process.env.COMMERCE_APP_DIR;
const GENES_COMMIT = "c708b944889dcf5ca4b09b3012e7b85d95cf690c";
const VIEWPORTS = Object.freeze([
  Object.freeze({ name: "desktop", width: 1440, height: 1000 }),
  Object.freeze({ name: "mobile", width: 390, height: 844 }),
]);
const COMMAND_ENV = Object.freeze({
  ...process.env,
  CI: "1",
  NO_COLOR: "1",
  NEXT_TELEMETRY_DISABLED: "1",
});
const BASE_SHOWCASE_DEPENDENCIES = Object.freeze({
  "@nextjshx/showcase-ui": "0.0.0",
  next: NEXT_VERSION,
  react: REACT_VERSION,
  "react-dom": REACT_VERSION,
});

// Each ownership manifest must list exactly the `adapters` of its showcase,
// and the showcase's .gitignore must end with the same list (see
// adapter-ignores.mjs).
const SHOWCASES = Object.freeze([
  Object.freeze({
    name: "landing",
    workspace: "@nextjshx/showcase-landing",
    directory: path.join(ROOT, "examples/showcase-landing"),
    namespace: "landing",
    dependencies: BASE_SHOWCASE_DEPENDENCIES,
    adapters: Object.freeze([
      "app/_nextjshx/client/6846cd673a8e/TideDial.tsx",
      "app/layout.tsx",
      "app/page.tsx",
    ]),
    prerendered: Object.freeze(["/"]),
    // Also built once with `nextjshx build -- --webpack`; see verifyBuild.
    webpackBuild: true,
  }),
  Object.freeze({
    name: "blog",
    workspace: "@nextjshx/showcase-blog",
    directory: path.join(ROOT, "examples/showcase-blog"),
    namespace: "blog",
    dependencies: BASE_SHOWCASE_DEPENDENCIES,
    adapters: Object.freeze([
      "app/journal/[slug]/page.tsx",
      "app/journal/not-found.tsx",
      "app/layout.tsx",
      "app/page.tsx",
    ]),
    prerendered: Object.freeze([
      "/",
      "/journal/a-trail-is-a-promise",
      "/journal/after-the-burn",
      "/journal/reading-the-snowline",
    ]),
  }),
  Object.freeze({
    name: "commerce",
    workspace: "@nextjshx/showcase-commerce",
    directory: path.join(ROOT, "examples/showcase-commerce"),
    namespace: "commerce",
    dependencies: BASE_SHOWCASE_DEPENDENCIES,
    adapters: Object.freeze([
      "app/_nextjshx/client/d8b33991cc56/ShopClient.tsx",
      "app/_nextjshx/hook/c6198b90b72b/useShopCart.ts",
      "app/layout.tsx",
      "app/page.tsx",
      "app/products/[slug]/page.tsx",
      "app/products/not-found.tsx",
    ]),
    prerendered: Object.freeze([
      "/",
      "/products/frame-window-farm",
      "/products/mist-column",
      "/products/soil-block-press",
    ]),
  }),
  Object.freeze({
    name: "field-atlas",
    workspace: "@nextjshx/showcase-field-atlas",
    directory: path.join(ROOT, "examples/showcase-field-atlas"),
    namespace: "field_atlas",
    dependencies: Object.freeze({
      "@mdx-js/loader": "3.1.1",
      "@mdx-js/react": "3.1.1",
      "@next/mdx": NEXT_VERSION,
      ...BASE_SHOWCASE_DEPENDENCIES,
      "react-is": REACT_VERSION,
      recharts: "3.10.1",
      "rehype-pretty-code": "0.14.5",
      "rehype-slug": "6.0.0",
      "remark-gfm": "4.0.1",
    }),
    adapters: Object.freeze([
      "app/_nextjshx/client/df20b53d0458/SignalPlot.tsx",
      "app/briefing/page.tsx",
      "app/dispatches/soil-signals/layout.tsx",
      "app/layout.tsx",
      "app/page.tsx",
      "mdx-components.tsx",
    ]),
    rootAdapters: Object.freeze(["mdx-components.tsx"]),
    prerendered: Object.freeze(["/", "/briefing", "/dispatches/soil-signals"]),
    // MDX pages also run under webpack `next dev`; see devWebpackSmoke. The
    // MDX page gets its title from the metadata of its Haxe layout.
    webpackDevTitles: Object.freeze({
      "/dispatches/soil-signals": "The soil keeps a second weather | Field Atlas",
    }),
  }),
]);

export class ShowcaseFailure extends Error {}

function commandLine(command, args) {
  return [command, ...args]
    .map((value) => (/^[A-Za-z0-9_./:=@-]+$/.test(value) ? value : JSON.stringify(value)))
    .join(" ");
}

function run(command, args, options = {}) {
  const cwd = options.cwd ?? ROOT;
  console.log(`[showcases] $ ${commandLine(command, args)}`);
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: COMMAND_ENV,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error !== undefined) {
    throw result.error;
  }
  if (result.stdout.length > 0) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr.length > 0) {
    process.stderr.write(result.stderr);
  }
  assert.equal(result.status, 0, `${commandLine(command, args)} failed`);
  return result.stdout;
}

async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, "utf8"));
}

async function pathExists(file) {
  try {
    await fs.access(file);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

async function walk(directory, options = {}) {
  if (!(await pathExists(directory))) {
    return [];
  }
  const files = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (options.ignore?.has(entry.name) === true) {
      continue;
    }
    const absolute = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      throw new ShowcaseFailure(`${path.relative(ROOT, absolute)} must not be a symbolic link`);
    }
    if (entry.isDirectory()) {
      files.push(...(await walk(absolute, options)));
    } else if (entry.isFile()) {
      files.push(absolute);
    } else {
      throw new ShowcaseFailure(`${path.relative(ROOT, absolute)} is a special filesystem entry`);
    }
  }
  return files.sort();
}

function stripHaxeComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

function assertHaxeSource(file, source) {
  const code = stripHaxeComments(source);
  for (const forbidden of [
    /\bDynamic\b/,
    /\bAny\b/,
    /\buntyped\b/,
    /genes\.ts\.Unknown/,
    /\bcast\s*(?:\(|[A-Za-z_{[])/,
  ]) {
    assert(!forbidden.test(code), `${path.relative(ROOT, file)} contains ${forbidden}`);
  }
  assert(
    !/[A-Za-z_:][A-Za-z0-9_:-]*=\{"[^"{}]*"\}/.test(code),
    `${path.relative(ROOT, file)} wraps a static HXX string in a redundant expression container`,
  );
}

function declaredInitializer(statements, name) {
  for (const statement of statements) {
    if (!ts.isVariableStatement(statement)) {
      continue;
    }
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === name) {
        return declaration.initializer ?? null;
      }
    }
  }
  return null;
}

function isGenesBoundedArrayRead(node) {
  const access = node.expression;
  if (
    !ts.isElementAccessExpression(access) ||
    !ts.isIdentifier(access.expression) ||
    !ts.isIdentifier(access.argumentExpression)
  ) {
    return false;
  }

  let loop = node.parent;
  while (loop !== undefined && !ts.isWhileStatement(loop)) {
    loop = loop.parent;
  }
  if (
    loop === undefined ||
    !ts.isBinaryExpression(loop.expression) ||
    loop.expression.operatorToken.kind !== ts.SyntaxKind.LessThanToken ||
    !ts.isIdentifier(loop.expression.left) ||
    !ts.isBlock(loop.parent) ||
    !ts.isBlock(loop.statement)
  ) {
    return false;
  }

  const counterName = loop.expression.left.text;
  const loopIndex = loop.parent.statements.indexOf(loop);
  let boundedArrayName = null;
  if (ts.isIdentifier(loop.expression.right)) {
    const boundInitializer = declaredInitializer(
      loop.parent.statements.slice(0, loopIndex),
      loop.expression.right.text,
    );
    if (
      boundInitializer !== null &&
      ts.isPropertyAccessExpression(boundInitializer) &&
      boundInitializer.name.text === "length" &&
      ts.isIdentifier(boundInitializer.expression)
    ) {
      boundedArrayName = boundInitializer.expression.text;
    }
  } else if (
    ts.isPropertyAccessExpression(loop.expression.right) &&
    loop.expression.right.name.text === "length" &&
    ts.isIdentifier(loop.expression.right.expression)
  ) {
    boundedArrayName = loop.expression.right.expression.text;
  }
  if (boundedArrayName !== access.expression.text) {
    return false;
  }

  if (access.argumentExpression.text === counterName) {
    let accessStatement = node.parent;
    while (accessStatement.parent !== loop.statement) {
      accessStatement = accessStatement.parent;
    }
    const accessStatementIndex = loop.statement.statements.indexOf(accessStatement);
    return loop.statement.statements.slice(accessStatementIndex + 1).some((statement) => {
      if (!ts.isExpressionStatement(statement)) {
        return false;
      }
      const expression = statement.expression;
      return (
        ((ts.isPrefixUnaryExpression(expression) || ts.isPostfixUnaryExpression(expression)) &&
          expression.operator === ts.SyntaxKind.PlusPlusToken &&
          ts.isIdentifier(expression.operand) &&
          expression.operand.text === counterName)
      );
    });
  }

  const indexInitializer = declaredInitializer(
    loop.statement.statements,
    access.argumentExpression.text,
  );
  return (
    indexInitializer !== null &&
    ts.isPostfixUnaryExpression(indexInitializer) &&
    indexInitializer.operator === ts.SyntaxKind.PlusPlusToken &&
    ts.isIdentifier(indexInitializer.operand) &&
    indexInitializer.operand.text === counterName
  );
}

/**
 * A genes-ts const assertion on a string literal (`"cart-line" as const`).
 * genes-ts writes it when it lifts a literal HXX prop into a props local, so a
 * union attribute such as `type="button"` keeps its literal type. A const
 * assertion on a literal cannot widen or change a type.
 */
function isGenesLiteralConstAssertion(node) {
  return (
    ts.isAsExpression(node) &&
    ts.isStringLiteral(node.expression) &&
    ts.isTypeReferenceNode(node.type) &&
    ts.isIdentifier(node.type.typeName) &&
    node.type.typeName.text === "const" &&
    node.type.typeArguments === undefined
  );
}

function assertTypeScriptSource(file, source, options = {}) {
  assert(!/@ts-(?:ignore|nocheck)/.test(source), `${path.relative(ROOT, file)} suppresses TypeScript`);
  assert(!/from ["']next\/dist\//.test(source), `${path.relative(ROOT, file)} imports private Next runtime code`);
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  let violation = null;
  const inspect = (node) => {
    if (violation !== null) {
      return;
    }
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      violation = "TypeScript any";
      return;
    }
    if (node.kind === ts.SyntaxKind.UnknownKeyword) {
      violation = "TypeScript unknown";
      return;
    }
    if (
      (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) &&
      !(options.allowGenesLiteralConstAssertions === true && isGenesLiteralConstAssertion(node))
    ) {
      violation = "a TypeScript assertion";
      return;
    }
    if (
      ts.isNonNullExpression(node) &&
      !(options.allowGenesBoundedArrayReads === true && isGenesBoundedArrayRead(node))
    ) {
      violation = "a TypeScript non-null assertion";
      return;
    }
    ts.forEachChild(node, inspect);
  };
  inspect(parsed);
  assert.equal(violation, null, `${path.relative(ROOT, file)} contains ${violation}`);
}

function verifyTypeScriptAssertionGuard() {
  const internalFile = path.join(ROOT, ".tmp/genes-bounded-array-read.ts");
  const mapLoop = `function map(items: string[]) {
    const result = new Array(items.length);
    let cursor = 0;
    const bound = items.length;
    while (cursor < bound) {
      const index = cursor++;
      result[index] = render(items[index]!);
    }
  }`;
  const iteratorLoop = `function iterate(items: string[]) {
    let cursor = 0;
    while (cursor < items.length) {
      const item = items[cursor]!;
      ++cursor;
      consume(item);
    }
  }`;
  const options = { allowGenesBoundedArrayReads: true, allowGenesLiteralConstAssertions: true };
  assertTypeScriptSource(internalFile, mapLoop, options);
  assertTypeScriptSource(internalFile, 'const props = {"className": "cart-line" as const};', options);
  for (const widened of ['const id = (value as const);', 'const id = "a" as string;', 'const id = <const>"a";']) {
    assert.throws(() => assertTypeScriptSource(internalFile, widened, options), /TypeScript assertion/);
  }
  assert.throws(
    () => assertTypeScriptSource(internalFile, 'const props = {"className": "cart-line" as const};'),
    /TypeScript assertion/,
  );
  assertTypeScriptSource(internalFile, iteratorLoop, options);
  assert.throws(
    () => assertTypeScriptSource(internalFile, "const first = items[0]!;", options),
    /TypeScript non-null assertion/,
  );
  assert.throws(
    () => assertTypeScriptSource(internalFile, mapLoop),
    /TypeScript non-null assertion/,
  );
}

function assertNoLocalPath(file, source) {
  const relative = path.relative(ROOT, file);
  assert(!source.includes(ROOT), `${relative} contains the repository's machine-local path`);
  assert(
    !/(?:^|["'`\s])\/(?:Users|home|private|tmp|var\/folders)\//m.test(source),
    `${relative} contains a machine-local absolute path`,
  );
  assert(!/(?:^|["'`\s])[A-Za-z]:\\/m.test(source), `${relative} contains a Windows absolute path`);
}

async function verifySourceContracts() {
  verifyTypeScriptAssertionGuard();
  assertSupportedNode();
  assert.equal(run("haxe", ["--version"]).trim(), "4.3.7", "showcases require Haxe 4.3.7");
  const genesLock = await fs.readFile(path.join(ROOT, "haxe_libraries/genes-ts.hxml"), "utf8");
  assert(genesLock.includes(GENES_COMMIT), "showcases lost the reviewed genes-ts commit");
  assertNoLocalPath(path.join(ROOT, "haxe_libraries/genes-ts.hxml"), genesLock);

  const uiPackage = await readJson(path.join(ROOT, "examples/showcase-ui/package.json"));
  assert.equal(uiPackage.private, true, "shared showcase UI must remain private");
  assert.deepEqual(Object.keys(uiPackage.exports).sort(), [
    "./badge",
    "./button",
    "./card",
    "./command",
    "./icons",
    "./input",
    "./separator",
    "./sheet",
    "./textarea",
    "./theme.css",
  ]);
  assert.deepEqual(uiPackage.peerDependencies, { react: REACT_VERSION, "react-dom": REACT_VERSION });

  for (const showcase of SHOWCASES) {
    const packageValue = await readJson(path.join(showcase.directory, "package.json"));
    assert.equal(packageValue.name, showcase.workspace, `${showcase.name} workspace name drifted`);
    assert.equal(packageValue.private, true, `${showcase.name} must remain non-publishable`);
    assert.deepEqual(packageValue.dependencies, showcase.dependencies);
    assert.deepEqual(packageValue.devDependencies, {
      "@tailwindcss/cli": "4.3.3",
      "@typescript-eslint/parser": "8.74.0",
      eslint: "10.16.0",
      "eslint-plugin-react-hooks": "7.1.1",
      tailwindcss: "4.3.3",
      typescript: "6.0.2",
    });

    const config = await readJson(path.join(showcase.directory, "nextjshx.config.json"));
    assert.equal(config.schemaVersion, 2, `${showcase.name} config schema drifted`);
    assert.equal(config.appRoot, "app", `${showcase.name} App Router root drifted`);
    assert.deepEqual(
      config.haxe.sourceRoots,
      ["haxe", "../showcase-ui/haxe"],
      `${showcase.name} Haxe source roots drifted`,
    );
    assert.equal(config.haxe.generatedRoot, "src-gen", `${showcase.name} generated root drifted`);
    // A manual `nextjshx dev` leaves the adapters on disk; Git ignores each one by its exact path.
    checkAdapterIgnores(showcase.directory, showcase.adapters);
    assert.equal(
      "hxml" in config.haxe,
      false,
      `${showcase.name} config exposes compiler-owned HXML`,
    );
    assert.equal(
      "defines" in config.haxe,
      false,
      `${showcase.name} config exposes compiler-owned defines`,
    );
    assert.deepEqual(config.next, { package: "next", typedRoutes: true });
    const legacyMain = {
      landing: "LandingMain.hx",
      blog: "BlogMain.hx",
      commerce: "CommerceMain.hx",
      "field-atlas": "FieldAtlasMain.hx",
    }[showcase.name];
    for (const relative of [
      "nextjshx.hxml",
      `haxe/${legacyMain}`,
      `haxe/${showcase.namespace}/AdapterPlan.hx`,
    ]) {
      assert.equal(
        await exists(path.join(showcase.directory, relative)),
        false,
        `${showcase.name} retains compiler plumbing: ${relative}`,
      );
    }
  }

  const roots = [path.join(ROOT, "examples/showcase-ui"), ...SHOWCASES.map((item) => item.directory)];
  const generatedAdapters = new Set(
    SHOWCASES.flatMap((showcase) =>
      showcase.adapters.map((relative) => path.join(showcase.directory, relative)),
    ),
  );
  let haxeCount = 0;
  let typeScriptCount = 0;
  const ignored = new Set([".next", ".nextjshx", "node_modules", "src-gen"]);
  for (const sourceRoot of roots) {
    for (const file of await walk(sourceRoot, { ignore: ignored })) {
      if (
        generatedAdapters.has(file) ||
        file.endsWith("/public/styles.css") ||
        file.endsWith("/next-env.d.ts") ||
        file.endsWith(".tsbuildinfo")
      ) {
        continue;
      }
      const source = await fs.readFile(file, "utf8");
      assertNoLocalPath(file, source);
      if (file.endsWith(".hx")) {
        haxeCount += 1;
        assertHaxeSource(file, source);
      } else if (file.endsWith(".ts") || file.endsWith(".tsx")) {
        typeScriptCount += 1;
        assertTypeScriptSource(file, source);
      }
    }
  }

  run(process.execPath, [TSC_BIN, "--project", "examples/showcase-ui/tsconfig.json", "--pretty", "false"]);
  console.log(
    `[showcases] source: OK: ${haxeCount} Haxe modules, ${typeScriptCount} native TS modules, exact pins, and no broad or local-path escapes`,
  );
}

function validateOwnedPath(showcase, relative) {
  assert.equal(path.posix.normalize(relative), relative, `${showcase.name} manifest path is not normalized`);
  assert(!path.isAbsolute(relative), `${showcase.name} manifest contains an absolute output`);
  if (showcase.rootAdapters?.includes(relative) === true) {
    return path.join(showcase.directory, relative);
  }
  assert(relative.startsWith("app/"), `${showcase.name} manifest escaped its App Router root`);
  const absolute = path.resolve(showcase.directory, relative);
  const appRoot = path.join(showcase.directory, "app");
  assert(
    absolute.startsWith(`${appRoot}${path.sep}`),
    `${showcase.name} manifest output escaped the App Router root`,
  );
  return absolute;
}

async function readOwnedOutputs(showcase, options = {}) {
  const manifestPath = path.join(showcase.directory, ".nextjshx/manifest.json");
  if (!(await pathExists(manifestPath))) {
    return [];
  }
  const manifest = await readJson(manifestPath);
  assert.equal(manifest.protocol, "nextjshx.generated-output");
  assert.equal(manifest.version, 3);
  assert.equal(manifest.nextVersion, NEXT_VERSION);
  if (options.allowStaleCompilerIdentity !== true) {
    assert.equal(
      manifest.genesVersion,
      `2.7.3+${GENES_COMMIT}`,
      `${showcase.name} manifest genes identity drifted`,
    );
  }
  const paths = manifest.outputs.map((output) => output.path);
  assert.deepEqual(paths, showcase.adapters, `${showcase.name} owned adapter list drifted`);
  for (const output of manifest.outputs) {
    const absolute = validateOwnedPath(showcase, output.path);
    const bytes = await fs.readFile(absolute);
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      output.sha256,
      `${showcase.name} manifest digest drifted for ${output.path}`,
    );
  }
  return paths;
}

async function removeEmptyParents(showcase, adapter) {
  const appRoot = path.join(showcase.directory, "app");
  let current = path.dirname(adapter);
  while (current !== appRoot && current.startsWith(`${appRoot}${path.sep}`)) {
    try {
      await fs.rmdir(current);
    } catch (error) {
      if (error.code === "ENOENT") {
        current = path.dirname(current);
        continue;
      }
      if (error.code === "ENOTEMPTY") {
        return;
      }
      throw error;
    }
    current = path.dirname(current);
  }
}

async function cleanShowcase(showcase) {
  // A compiler-pin update must still be able to remove outputs that are
  // cryptographically owned by the preceding manifest. Fresh generation and
  // every later read enforce the current compiler identity again.
  const owned = await readOwnedOutputs(showcase, { allowStaleCompilerIdentity: true });
  for (const relative of owned) {
    const adapter = validateOwnedPath(showcase, relative);
    await fs.rm(adapter, { force: true });
    await removeEmptyParents(showcase, adapter);
  }
  await Promise.all([
    fs.rm(path.join(showcase.directory, "src-gen"), { recursive: true, force: true }),
    fs.rm(path.join(showcase.directory, ".next"), { recursive: true, force: true }),
    fs.rm(path.join(showcase.directory, ".nextjshx"), { recursive: true, force: true }),
    fs.rm(path.join(showcase.directory, "next-env.d.ts"), { force: true }),
    fs.rm(path.join(showcase.directory, "tsconfig.tsbuildinfo"), { force: true }),
    fs.rm(path.join(showcase.directory, "public/styles.css"), { force: true }),
    // With CI set, Next's telemetry creates `<working directory>/cache` even
    // when it is disabled (see clean() in scripts/testing/cache-boundaries.mjs).
    fs.rm(path.join(showcase.directory, "cache"), { recursive: true, force: true }),
  ]);
}

async function collectDigest(showcase) {
  const entries = [];
  const generated = path.join(showcase.directory, "src-gen");
  for (const file of await walk(generated)) {
    const bytes = await fs.readFile(file);
    entries.push([
      path.posix.join("src-gen", path.relative(generated, file).split(path.sep).join("/")),
      createHash("sha256").update(bytes).digest("hex"),
    ]);
  }
  for (const relative of await readOwnedOutputs(showcase)) {
    const bytes = await fs.readFile(validateOwnedPath(showcase, relative));
    entries.push([relative, createHash("sha256").update(bytes).digest("hex")]);
  }
  const manifest = ".nextjshx/manifest.json";
  const manifestBytes = await fs.readFile(path.join(showcase.directory, manifest));
  entries.push([manifest, createHash("sha256").update(manifestBytes).digest("hex")]);
  return entries.sort(([left], [right]) => left.localeCompare(right));
}

async function verifyGeneratedSource(showcase) {
  const roots = [
    path.join(showcase.directory, "src-gen", showcase.namespace),
    path.join(showcase.directory, "src-gen/showcase"),
  ];
  for (const root of roots) {
    for (const file of await walk(root)) {
      if (file.endsWith(".ts") || file.endsWith(".tsx")) {
        // genes-ts adds `!` only when Haxe's non-null Array<T> model is read in
        // its own length-bounded Array.map loop. Validate that exact proof
        // shape here; public Next adapters remain assertion-free below.
        assertTypeScriptSource(file, await fs.readFile(file, "utf8"), {
          allowGenesBoundedArrayReads: true,
          allowGenesLiteralConstAssertions: true,
        });
      }
    }
  }
  for (const relative of showcase.adapters) {
    const file = validateOwnedPath(showcase, relative);
    assertTypeScriptSource(file, await fs.readFile(file, "utf8"));
  }

  if (showcase.name === "commerce") {
    const implementation = await fs.readFile(
      path.join(showcase.directory, "src-gen/commerce/client/CartHook.tsx"),
      "utf8",
    );
    assert(
      implementation.includes(
        'const [filter, setFilter] = useState<"all" | "systems" | "tools">("all");',
      ),
      "commerce enum state lost its closed Haxe union",
    );
    assert(
      !/TypeArguments|ReactStateSeed|State_Impl_/.test(implementation),
      "commerce state output leaked a compile-time carrier or Haxe wrapper",
    );
    assert(
      implementation.includes(
        "const currentQuantities: CartQuantity[] = quantities;",
      ),
      "commerce memo lost its single-evaluation scalar state snapshot",
    );
    assert(
      implementation.includes(
        [
          "const lines: CartLine[] = useMemo(function () {",
          "\t\treturn CartHook.buildLines(products, currentQuantities);",
          "\t}, [products, currentQuantities]);",
        ].join("\n"),
      ),
      "commerce memo must expose the same named scalars to its calculation and dependency list",
    );
    assert(
      !/\[[^\]]*quantities\[0\][^\]]*\]/.test(implementation),
      "commerce memo regressed to a computed dependency that official React lint cannot analyze",
    );

    const hookAdapter = await fs.readFile(
      path.join(showcase.directory, "app/_nextjshx/hook/c6198b90b72b/useShopCart.ts"),
      "utf8",
    );
    assert.match(
      hookAdapter,
      /^\/\/ Generated by NextJsHx from commerce\.client\.CartHook\.useShopCart\. Implementation graph: sha256:[0-9a-f]{64}\.$/m,
      "commerce Hook adapter lost its exact implementation-graph fingerprint",
    );
    const normalizedHookAdapter = hookAdapter.replace(
      /Implementation graph: sha256:[0-9a-f]{64}\./,
      "Implementation graph: sha256:<digest>.",
    );
    assert.equal(
      normalizedHookAdapter,
      [
        '"use client";',
        "// Generated by NextJsHx from commerce.client.CartHook.useShopCart. Implementation graph: sha256:<digest>.",
        'import { CartHook } from "../../../../src-gen/commerce/client/CartHook";',
        "export const useShopCart: typeof CartHook.useShopCart = CartHook.useShopCart;",
        "",
      ].join("\n"),
      "commerce Hook adapter must remain a canonical directive-first typed const alias",
    );
  }

  if (showcase.name === "field-atlas") {
    const registry = await fs.readFile(
      path.join(showcase.directory, "mdx-components.tsx"),
      "utf8",
    );
    const normalizedRegistry = registry.replace(
      /Implementation graph: sha256:[0-9a-f]{64}\./,
      "Implementation graph: sha256:<digest>.",
    );
    assert.equal(
      normalizedRegistry,
      [
        "// Generated by NextJsHx from field_atlas.content.AtlasMdxComponents.components. Implementation graph: sha256:<digest>.",
        'import { AtlasMdxComponents as NextJsHxMdxRegistry } from "./src-gen/field_atlas/content/AtlasMdxComponents";',
        "export const useMDXComponents: typeof NextJsHxMdxRegistry.components = NextJsHxMdxRegistry.components;",
        "",
      ].join("\n"),
      "Field Atlas MDX registry must remain a zero-wrapper exact typed alias",
    );
    const signalPlot = await fs.readFile(
      path.join(showcase.directory, "src-gen/field_atlas/client/SignalPlot.tsx"),
      "utf8",
    );
    assert(
      signalPlot.includes(
        '<BarChart data={model.rows} responsive accessibilityLayer layout="vertical" className="signal-chart-graph"',
      ),
      "Field Atlas lost the direct responsive Recharts component",
    );
    assert(
      signalPlot.includes('<tr key={row.category}>'),
      "Field Atlas chart table rows lost stable React identities",
    );
    assert(
      !/MDXProvider|Record<string|as MDXComponents|next\/dist\//.test(registry),
      "Field Atlas MDX adapter widened or imported a private framework path",
    );
  }
}

async function verifyDeterminism(showcase) {
  await cleanShowcase(showcase);
  run(process.execPath, [CLI_BIN, "generate", "--no-check"], { cwd: showcase.directory });
  await verifyGeneratedSource(showcase);
  const first = await collectDigest(showcase);
  await cleanShowcase(showcase);
  run(process.execPath, [CLI_BIN, "generate", "--no-check"], { cwd: showcase.directory });
  await verifyGeneratedSource(showcase);
  const second = await collectDigest(showcase);
  assert.deepEqual(second, first, `${showcase.name} Haxe/adapters are not byte-deterministic`);
  console.log(`[showcases] ${showcase.name}: deterministic across ${first.length} generated files`);
}

// Next names its bundler in the line that starts a build or a dev server:
// `▲ Next.js <version> (Turbopack)` or `(webpack)`. The passes below check that
// line, so a lost bundler flag or a changed default fails the lane.
const BUNDLERS = Object.freeze({ "--turbopack": "Turbopack", "--webpack": "webpack" });

function assertBundler(output, bundlerFlag, label) {
  const name = BUNDLERS[bundlerFlag];
  assert(name !== undefined, `unknown bundler flag ${bundlerFlag}`);
  if (!new RegExp(`Next\\.js \\S+ \\(${name}\\)`).test(output)) {
    throw new ShowcaseFailure(`${label} did not use ${name}:\n${output}`);
  }
}

// Without a flag, `npm run build` runs a bare `nextjshx build`, so Next's
// default bundler, Turbopack, applies. With a flag, the CLI gets it after `--`,
// the way docs/cli.md tells a user to choose webpack. The stable fixture matrix
// calls `next build --webpack` directly, so only this pass sends webpack
// through the CLI's build gate.
async function verifyBuild(showcase, bundlerFlag = undefined) {
  const output =
    bundlerFlag === undefined
      ? run("npm", ["run", "build", "--workspace", showcase.workspace])
      : run(process.execPath, [CLI_BIN, "build", "--", bundlerFlag], { cwd: showcase.directory });
  const command = bundlerFlag === undefined ? "nextjshx build" : `nextjshx build -- ${bundlerFlag}`;
  assertBundler(output, bundlerFlag ?? "--turbopack", `${showcase.name}: ${command}`);
  await fs.access(path.join(showcase.directory, ".next/BUILD_ID"));
  const prerender = await readJson(path.join(showcase.directory, ".next/prerender-manifest.json"));
  const routes = new Set(Object.keys(prerender.routes));
  for (const route of showcase.prerendered) {
    assert(routes.has(route), `${showcase.name} did not prerender ${route}`);
  }
  await verifyGeneratedSource(showcase);
  console.log(
    `[showcases] ${showcase.name}: ${command} passed strict TypeScript and prerendered ${showcase.prerendered.length} routes`,
  );
}

async function reservePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(typeof address === "object" && address !== null, "could not reserve a loopback port");
  const port = address.port;
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitForPage(port) {
  const deadline = Date.now() + 30_000;
  let lastError = new Error("production server did not answer");
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, {
        headers: { accept: "text/html" },
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) {
        return;
      }
      lastError = new Error(`production server returned HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw lastError;
}

// Stops a server and every process that it started. `nextjshx dev` starts the
// shared Haxe compiler as its child; a SIGKILL to dev alone after 5 s left
// that compiler running for hours (nxhx-s8y.1.130). See process-tree.mjs.
async function stopServer(child, exitPromise, label) {
  await stopProcessTree(child, exitPromise, { label: `[showcases] ${label}` });
}

async function browserExecutable() {
  const configured = process.env.NEXTJSHX_CHROME;
  if (configured !== undefined && !path.isAbsolute(configured)) {
    throw new ShowcaseFailure("NEXTJSHX_CHROME must be an absolute executable path");
  }
  const candidates = [
    configured,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter((candidate) => candidate !== undefined);
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "EACCES") {
        throw error;
      }
    }
  }
  throw new ShowcaseFailure("no Chrome/Chromium executable found; configure NEXTJSHX_CHROME");
}

function observePage(page) {
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];
  const badResponses = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("requestfailed", (request) => {
    failedRequests.push(`${request.method()} ${request.url()}: ${request.failure()?.errorText ?? "failed"}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 400) {
      badResponses.push({ status: response.status(), pathname: new URL(response.url()).pathname });
    }
  });
  return { pageErrors, consoleErrors, failedRequests, badResponses };
}

export async function assertNoOverflow(page, label) {
  const overflow = await browserCall(
    `page.evaluate (horizontal overflow, ${label})`,
    page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  );
  assert(overflow <= 1, `${label} has ${overflow}px horizontal overflow`);
}

async function assertReducedMotion(page, label) {
  const preference = await browserCall(
    `page.evaluate (reduced-motion media, ${label})`,
    page.evaluate(() => ({
      matches: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
    })),
  );
  assert.equal(preference.matches, true, `${label} did not receive reduced-motion media`);
  assert.equal(
    preference.scrollBehavior,
    "auto",
    `${label} did not disable smooth document scrolling for reduced motion`,
  );
}

function assertBrowserHealth(observed, label, allowedNotFound = null) {
  assert.deepEqual(observed.pageErrors, [], `${label} page errors: ${observed.pageErrors.join(" | ")}`);
  assert.deepEqual(
    observed.failedRequests,
    [],
    `${label} failed requests: ${observed.failedRequests.join(" | ")}`,
  );
  const consoleErrors = observed.consoleErrors.filter(
    (message) =>
      allowedNotFound === null || !/Failed to load resource:.*404 \(Not Found\)/.test(message),
  );
  assert.deepEqual(consoleErrors, [], `${label} console errors: ${consoleErrors.join(" | ")}`);
  const unexpectedResponses = observed.badResponses.filter(
    (response) => response.pathname !== "/favicon.ico" && response.pathname !== allowedNotFound,
  );
  assert.deepEqual(
    unexpectedResponses,
    [],
    `${label} HTTP failures: ${unexpectedResponses.map((item) => `${item.status} ${item.pathname}`).join(" | ")}`,
  );
}

async function open(page, port, route) {
  return page.goto(`http://127.0.0.1:${port}${route}`, {
    waitUntil: "networkidle",
    timeout: 20_000,
  });
}

async function smokeLanding(page, port, viewport) {
  const observed = observePage(page);
  const response = await open(page, port, "/");
  assert.equal(response?.status(), 200);
  await assertReducedMotion(page, `landing ${viewport.name}`);
  await page.locator("#live-tide-dial").waitFor({ state: "visible" });
  assert.equal(await page.locator("#tide-level").textContent(), "62");
  await page.getByRole("button", { name: "Raise simulated tide reading" }).click();
  await page.locator("#tide-level").filter({ hasText: "66" }).waitFor();
  await page.getByRole("button", { name: "Lower simulated tide reading" }).click();
  await page.locator("#tide-level").filter({ hasText: "62" }).waitFor();
  assert.equal(await page.locator("h1").textContent(), "Read the coastbefore it changes.");
  await assertNoOverflow(page, `landing ${viewport.name}`);
  assertBrowserHealth(observed, `landing ${viewport.name}`);
}

async function smokeBlog(page, port, viewport) {
  const observed = observePage(page);
  const response = await open(page, port, "/");
  assert.equal(response?.status(), 200);
  await assertReducedMotion(page, `blog ${viewport.name}`);
  assert.equal(await browserCall(`locator.count (.dispatch-card, blog ${viewport.name})`, page.locator(".dispatch-card").count()), 2);
  await page.getByRole("link", { name: /Read the field note/ }).click();
  await page.locator(".article-shell article").waitFor({ state: "visible" });
  assert.equal(new URL(page.url()).pathname, "/journal/after-the-burn");
  assert.equal(await page.locator("article h1").textContent(), "What returns after the burn");
  assert((await browserCall(`page.title (blog article ${viewport.name})`, page.title())).includes("What returns after the burn"));
  await assertNoOverflow(page, `blog article ${viewport.name}`);

  const missingPath = "/journal/not-in-this-journal";
  const missing = await open(page, port, missingPath);
  assert.equal(missing?.status(), 404);
  await page.locator(".missing-dispatch").waitFor({ state: "visible" });
  assert.equal(await page.locator(".missing-dispatch h1").textContent(), "The cairn ends here.");
  await assertNoOverflow(page, `blog not-found ${viewport.name}`);
  assertBrowserHealth(observed, `blog ${viewport.name}`, missingPath);
}

async function waitForProductCount(page, count) {
  await page.waitForFunction(
    (expected) => document.querySelectorAll(".product-card").length === expected,
    count,
  );
}

async function waitForFocusInside(page, selector, label) {
  await page.waitForFunction(
    (target) => {
      const container = document.querySelector(target);
      return container !== null && container.contains(document.activeElement);
    },
    selector,
  );
  assert(
    await browserCall(
      `locator.evaluate (focus inside ${selector}, ${label})`,
      page.locator(selector).evaluate((container) => container.contains(document.activeElement)),
    ),
    `${label} did not keep focus inside ${selector}`,
  );
}

async function waitForFocusOn(page, selector, label) {
  await page.waitForFunction(
    (target) => document.activeElement === document.querySelector(target),
    selector,
  );
  assert(
    await browserCall(
      `locator.evaluate (focus on ${selector}, ${label})`,
      page.locator(selector).evaluate((element) => element === document.activeElement),
    ),
    `${label} did not restore focus to ${selector}`,
  );
}

/**
 * Checks that `images` matches `expected` images, and that each one decodes
 * and loads. An image's decode() can stall even when Chrome is healthy, so
 * each step names its image and `label`.
 */
export async function assertImagesDecode(images, expected, label) {
  assert.equal(await browserCall(`locator.count (images, ${label})`, images.count()), expected);
  for (let index = 0; index < expected; index += 1) {
    const image = images.nth(index);
    const which = `image ${index + 1} of ${expected}, ${label}`;
    await image.scrollIntoViewIfNeeded();
    await browserCall(`image.decode() (${which})`, image.evaluate((element) => element.decode()));
    assert(
      await browserCall(
        `locator.evaluate (image loaded, ${which})`,
        image.evaluate((element) => element.complete && element.naturalWidth > 0),
      ),
      `${which} did not load`,
    );
  }
}

async function smokeCommerce(page, port, viewport) {
  const observed = observePage(page);
  const response = await open(page, port, "/");
  assert.equal(response?.status(), 200);
  await assertReducedMotion(page, `commerce ${viewport.name}`);
  await waitForProductCount(page, 3);
  await assertImagesDecode(page.locator(".product-visual img"), 3, `commerce products ${viewport.name}`);

  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await waitForProductCount(page, 1);
  await page.getByRole("button", { name: "All", exact: true }).click();
  await waitForProductCount(page, 3);
  await page.getByRole("button", { name: /Add to bag/ }).first().click();
  await page.locator("#cart-count").filter({ hasText: "1" }).waitFor();
  const sheetTriggerSelector = "[data-slot=sheet-trigger]";
  const sheetContentSelector = "[data-slot=sheet-content]";
  const sheetTrigger = page.locator(sheetTriggerSelector);
  assert.equal(await browserCall(`locator.count (${sheetTriggerSelector}, commerce ${viewport.name})`, sheetTrigger.count()), 1);
  await page.getByRole("button", { name: /Bag 1/ }).click();
  await page.locator(sheetContentSelector).waitFor({ state: "visible" });
  await waitForFocusInside(page, sheetContentSelector, `commerce Sheet open ${viewport.name}`);
  await browserCall(`keyboard.press (Shift+Tab, commerce Sheet ${viewport.name})`, page.keyboard.press("Shift+Tab"));
  await waitForFocusInside(page, sheetContentSelector, `commerce Sheet reverse tab ${viewport.name}`);
  await browserCall(`keyboard.press (Tab, commerce Sheet ${viewport.name})`, page.keyboard.press("Tab"));
  await waitForFocusInside(page, sheetContentSelector, `commerce Sheet forward tab ${viewport.name}`);
  await browserCall(`keyboard.press (Escape, commerce Sheet ${viewport.name})`, page.keyboard.press("Escape"));
  await page.locator(sheetContentSelector).waitFor({ state: "hidden" });
  await waitForFocusOn(page, sheetTriggerSelector, `commerce Sheet Escape ${viewport.name}`);

  await sheetTrigger.click();
  await page.locator(sheetContentSelector).waitFor({ state: "visible" });
  await waitForFocusInside(page, sheetContentSelector, `commerce Sheet reopen ${viewport.name}`);
  await page.getByRole("button", { name: "Add one Frame 01" }).click();
  await page.locator("#cart-count").filter({ hasText: "2" }).waitFor();
  assert.equal(await page.locator("#cart-total").textContent(), "$378.00");
  await page.getByRole("button", { name: "Keep shopping" }).click();
  await page.locator(sheetContentSelector).waitFor({ state: "hidden" });
  await waitForFocusOn(page, sheetTriggerSelector, `commerce Sheet close control ${viewport.name}`);
  await page.locator(".product-card h2").first().click();
  await page.locator(".product-detail").waitFor({ state: "visible" });
  assert.equal(new URL(page.url()).pathname, "/products/frame-window-farm");
  assert.equal(await page.locator(".product-detail h1").textContent(), "Frame 01");
  assert((await browserCall(`page.title (commerce detail ${viewport.name})`, page.title())).includes("Frame 01"));
  await assertNoOverflow(page, `commerce detail ${viewport.name}`);

  const missingPath = "/products/not-in-this-season";
  const missing = await open(page, port, missingPath);
  assert.equal(missing?.status(), 404);
  await page.locator(".missing-product").waitFor({ state: "visible" });
  assert.equal(await page.locator(".missing-product h1").textContent(), "This bed is empty.");
  await assertNoOverflow(page, `commerce not-found ${viewport.name}`);
  assertBrowserHealth(observed, `commerce ${viewport.name}`, missingPath);
}

async function smokeFieldAtlas(page, port, viewport) {
  const observed = observePage(page);
  const response = await open(page, port, "/");
  assert.equal(response?.status(), 200);
  await assertReducedMotion(page, `field atlas home ${viewport.name}`);
  assert.equal(await page.locator("h1").textContent(), "Read the ground.Keep the signal.");
  const primary = page.locator(".hero-actions a").first();
  assert.equal(
    await browserCall(
      `locator.evaluate (hero link color, field atlas home ${viewport.name})`,
      primary.evaluate((element) => getComputedStyle(element).color),
    ),
    "rgb(243, 239, 228)",
  );
  await assertNoOverflow(page, `field atlas home ${viewport.name}`);

  const briefing = await open(page, port, "/briefing");
  assert.equal(briefing?.status(), 200);
  assert.equal(await browserCall(`locator.count (.portable-content > *, field atlas briefing ${viewport.name})`, page.locator(".portable-content > *").count()), 8);
  assert.equal(await browserCall(`locator.count (.content-data-series li, field atlas briefing ${viewport.name})`, page.locator(".content-data-series li").count()), 3);
  assert.equal(
    await browserCall(
      `page.evaluate (window.compromised, field atlas briefing ${viewport.name})`,
      page.evaluate(() => Object.hasOwn(window, "compromised")),
    ),
    false,
  );
  await assertNoOverflow(page, `field atlas briefing ${viewport.name}`);

  const dispatch = await open(page, port, "/dispatches/soil-signals");
  assert.equal(dispatch?.status(), 200);
  // The MDX page's metadata comes from the Haxe SoilSignalsLayout.
  assert.equal(await browserCall(`page.title (field atlas dispatch ${viewport.name})`, page.title()), "The soil keeps a second weather | Field Atlas");
  assert.equal(await page.locator("main h1").textContent(), "The soil keeps a second weather.");
  assert.equal(await browserCall(`locator.count (h2[id], field atlas dispatch ${viewport.name})`, page.locator("h2[id]").count()), 2);
  assert.equal(await browserCall(`locator.count ([data-rehype-pretty-code-figure], field atlas dispatch ${viewport.name})`, page.locator("[data-rehype-pretty-code-figure]").count()), 1);
  assert.equal(await browserCall(`locator.count (.dispatch-kicker ~ table tbody tr, field atlas dispatch ${viewport.name})`, page.locator(".dispatch-kicker ~ table tbody tr").count()), 3);
  await page.locator(".signal-chart svg").waitFor({ state: "visible" });
  assert.equal(await browserCall(`locator.count (.signal-plot tbody tr, field atlas dispatch ${viewport.name})`, page.locator(".signal-plot tbody tr").count()), 3);
  assert.equal(
    await page.locator(".signal-chart svg desc").textContent(),
    "Moisture signal by observation plot",
  );
  await assertNoOverflow(page, `field atlas dispatch ${viewport.name}`);
  assertBrowserHealth(observed, `field atlas ${viewport.name}`);
}

// The production smoke of one showcase. `next start` is registered with the
// exit handler of process-tree.mjs when it starts, so a signal to this script
// stops it at any step (nxhx-s8y.1.134). A test passes a fake `nextBin`.
export async function browserSmoke(showcase) {
  const port = await reservePort();
  const { child, exited: exitPromise } = startServer(
    process.execPath,
    [showcase.nextBin ?? NEXT_BIN, "start", ".", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: showcase.directory,
      env: COMMAND_ENV,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
    process.stdout.write(chunk);
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
    process.stderr.write(chunk);
  });
  await withServerAndBrowser({
    name: showcase.name,
    server: {
      exited: () => child.exitCode !== null || child.signalCode !== null,
      output: () => output,
      stop: () => stopServer(child, exitPromise, `${showcase.name}: next start`),
    },
    openBrowser: async () => {
      await waitForPage(port);
      const executablePath = await browserExecutable();
      // Every browser lifecycle step has a deadline, so a stuck Chrome fails with
      // a named step instead of hanging the smoke (see bounded-browser.mjs).
      return launchBoundedBrowser({
        label: `showcases ${showcase.name}`,
        executablePath,
        launch: () =>
          chromium.launch({
            executablePath,
            headless: true,
            args: ["--disable-dev-shm-usage", "--no-sandbox"],
          }),
      });
    },
    run: async (browser) => {
      for (const viewport of VIEWPORTS) {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          reducedMotion: "reduce",
        });
        try {
          const page = await browser.newContextPage(context);
          if (showcase.name === "landing") {
            await smokeLanding(page, port, viewport);
          } else if (showcase.name === "blog") {
            await smokeBlog(page, port, viewport);
          } else if (showcase.name === "commerce") {
            await smokeCommerce(page, port, viewport);
          } else {
            await smokeFieldAtlas(page, port, viewport);
          }
        } catch (error) {
          await browser.closeContext(context, { cause: error });
          throw error;
        }
        await browser.closeContext(context);
      }
    },
  });
  console.log(`[showcases] ${showcase.name}: desktop and mobile production-browser smoke passed`);
}

// Opens a bounded browser with `openBrowser`, runs `run(browser)`, and then
// always closes the browser and stops the production `server`. When the
// server exited during the run, the exit is the failure to report: it holds
// the server output and keeps the browser error as its cause. A browser close
// that also fails keeps that failure as its own cause, so the first failure
// is never lost (nxhx-s8y.1.15).
export async function withServerAndBrowser({ name, server, openBrowser, run }) {
  let browser = null;
  let failure;
  try {
    browser = await openBrowser();
    await run(browser);
  } catch (error) {
    failure = server.exited()
      ? new ShowcaseFailure(`${name} server exited unexpectedly:\n${server.output()}`, { cause: error })
      : error;
    throw failure;
  } finally {
    try {
      // A failed close keeps `failure` as its cause; the server still stops.
      if (browser !== null) {
        await browser.close({ cause: failure });
      }
    } finally {
      await server.stop();
    }
  }
}

// React reports list-key mistakes only in its development build, so the
// production browser smoke above cannot see them. This pass serves the site
// with `nextjshx dev`, requests each prerendered route, and then loads it in
// Chrome (nxhx-s8y.1.46). The server render reports a missing key in the
// server log. Only the browser reconciler reports a repeated key, in the
// console. The pass fails on either warning in either place.
//
// A list that appears only after a click never reaches a server render. For
// commerce, Chrome therefore adds two products to the bag and opens it, so the
// bag lines render (nxhx-s8y.1.50). The other sites have no such list.
const REACT_KEY_WARNING = /Each child in a list should have a unique "key" prop|Encountered two children with the same key/;
// The pinned Next release writes its agent rules and upgrade instructions into
// AGENTS.md each time `next dev` starts. Each showcase config sets
// `agentRules: false` and `agentUpgrade: false`, and each dev server gets
// only the variables of the shared D8 allowlist (dev-server-env.mjs), so a
// run from an agent's shell
// behaves like a run in CI. A dev pass fails if AGENTS.md changes
// (nxhx-s8y.1.43). The dev session of genes-ts keeps its locks and recovery
// records in .genes/tooling, a path that genes-ts fixes. Git ignores .genes/,
// and a dev pass still removes it, and an AGENTS.md, when its run created them.
const DEV_LEFTOVERS = Object.freeze(["AGENTS.md", ".genes"]);

async function readOptionalText(file) {
  try {
    return await fs.readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

// Adds the first two products to the bag, opens the bag so its lines render,
// and adds one more of the first product so the lines render again.
async function fillCommerceBag(page, port) {
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle", timeout: 120_000 });
  await waitForProductCount(page, 3);
  const addButtons = page.getByRole("button", { name: /Add to bag/ });
  await addButtons.nth(0).click();
  await page.locator("#cart-count").filter({ hasText: "1" }).waitFor();
  await addButtons.nth(1).click();
  await page.locator("#cart-count").filter({ hasText: "2" }).waitFor();
  await page.locator("[data-slot=sheet-trigger]").click();
  await page.locator("[data-slot=sheet-content]").waitFor({ state: "visible" });
  await page.locator(".cart-line").nth(1).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Add one Frame 01" }).click();
  await page.locator("#cart-count").filter({ hasText: "3" }).waitFor();
  await browserCall("keyboard.press (Escape, commerce bag under next dev)", page.keyboard.press("Escape"));
  await page.locator("[data-slot=sheet-content]").waitFor({ state: "hidden" });
}

async function waitForDevOutput(read, predicate, label, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate(read())) {
    if (Date.now() > deadline) {
      throw new ShowcaseFailure(`nextjshx dev did not ${label} within ${timeoutMs / 1000} s:\n${read()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

// Serves the showcase with `nextjshx dev` and the given bundler flag, waits
// until Next is ready with that bundler, and runs `body`. `read()` returns the
// server output so far and fails if the server has exited; `waitForQuiet()`
// waits until the server has written nothing for two seconds. The server always stops after
// `body`, together with each process that it started, such as the shared Haxe
// compiler, and the run's leftovers are removed. A test passes another `cli`.
export async function withDevServer(showcase, bundlerFlag, body, { cli = CLI_BIN } = {}) {
  const existedBefore = new Map(
    await Promise.all(
      DEV_LEFTOVERS.map(async (name) => [name, await pathExists(path.join(showcase.directory, name))]),
    ),
  );
  const agentsFile = path.join(showcase.directory, "AGENTS.md");
  const agentsBefore = await readOptionalText(agentsFile);
  const port = await reservePort();
  const { child, exited: exitPromise } = startServer(
    process.execPath,
    [cli, "dev", "--", bundlerFlag, "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: showcase.directory,
      env: { ...pickDevServerEnv(), CI: "1", NO_COLOR: "1", NEXT_TELEMETRY_DISABLED: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  let lastOutputAt = Date.now();
  const record = (chunk) => {
    output += chunk;
    lastOutputAt = Date.now();
  };
  child.stdout.on("data", record);
  child.stderr.on("data", record);
  const read = () => {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new ShowcaseFailure(`${showcase.name}: nextjshx dev exited early:\n${output}`);
    }
    return output;
  };
  const waitForQuiet = () => waitForDevOutput(read, () => Date.now() - lastOutputAt >= 2_000, "go quiet", 30_000);
  try {
    await waitForDevOutput(read, (value) => /✓ Ready in/.test(value), "become ready", 300_000);
    assertBundler(read(), bundlerFlag, `${showcase.name}: nextjshx dev -- ${bundlerFlag}`);
    const result = await body({ port, read, waitForQuiet });
    // Next writes AGENTS.md at startup, so the file has its final bytes now.
    assert.equal(
      await readOptionalText(agentsFile),
      agentsBefore,
      `${showcase.name}: next dev changed AGENTS.md; check agentRules in next.config and the dev server environment:\n${output}`,
    );
    return result;
  } finally {
    await stopServer(child, exitPromise, `${showcase.name}: nextjshx dev -- ${bundlerFlag}`);
    for (const [name, existed] of existedBefore) {
      if (!existed) {
        await fs.rm(path.join(showcase.directory, name), { recursive: true, force: true });
      }
    }
  }
}

// Requests each prerendered route and returns the HTML of each, by route.
async function requestDevRoutes(showcase, port, read, bundler) {
  const pages = new Map();
  for (const route of showcase.prerendered) {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      headers: { accept: "text/html" },
      signal: AbortSignal.timeout(120_000),
    });
    const html = await response.text();
    if (response.status !== 200) {
      throw new ShowcaseFailure(
        `${showcase.name}: next dev with ${bundler} answered ${route} with HTTP ${response.status}:\n${read()}`,
      );
    }
    pages.set(route, html);
  }
  return pages;
}

/**
 * Runs in the page. Lists the elements under <body> that React has not
 * rendered or hydrated yet, as `tag#id`. React DOM keeps its fiber on each
 * node that it renders or hydrates, in an own property named `__reactFiber$`
 * plus a random suffix. That name is private to React DOM, not an API. If a
 * React release renames it, no element counts as hydrated, waitForHydration
 * reaches its deadline, and the pass fails (it does not pass by mistake); then
 * update the prefix here. Some elements are added outside React, so they and
 * the elements in them are skipped: Next's <script> tags, the `<meta>` tags
 * that Next writes into the stream for a `notFound()` (`name="robots"`, and
 * in development also `name="next-error"`) or a redirect
 * (`#__next-page-redirect`; all three in getServerInsertedHTML), the hosts
 * of Next's dev overlay (`nextjs-portal`)
 * and route announcer (`next-route-announcer`), the span that Recharts
 * appends to <body> to measure text
 * (`#recharts_measurement_span`), and the screen-reader instructions and
 * live region that the Accessibility plugin of dnd-kit appends to <body>
 * (`dnd-kit-description-<n>`, `dnd-kit-announcement-<n>`, in
 * @dnd-kit/dom). Any other element without React fails the wait and is
 * named, so a new one needs a reviewed entry here.
 *
 * Streaming leaves two kinds of elements without React. The server markup
 * of a Suspense boundary that has not arrived yet, its `<template id="B:n">`
 * placeholder and its fallback, is not skipped: React removes it when the
 * content of the boundary arrives, or when React renders the boundary in
 * the browser instead, so the wait lasts until then. React streams a
 * finished part of such a boundary in a hidden `<div id="S:n">`: React
 * moves its content into the boundary when the boundary arrives, but leaves
 * the div, hidden, when it renders the boundary in the browser instead. It
 * does that for a `notFound()` inside a streamed page (nxhx-s8y.1.117), and
 * also after a server error in the boundary. So the div is skipped only on a
 * page that has the `<meta name="robots" content="noindex">` that Next
 * writes into <body> for a `notFound()`; React puts the robots tag of a
 * page's own metadata into <head>. After a server error the div is named
 * (nxhx-s8y.1.121).
 */
function pendingHydration() {
  const outsideReact = [
    "script",
    'meta[name="robots"]',
    'meta[name="next-error"]',
    "meta#__next-page-redirect",
    "nextjs-portal",
    "next-route-announcer",
    "#recharts_measurement_span",
    '[id^="dnd-kit-description-"]',
    '[id^="dnd-kit-announcement-"]',
  ];
  if (document.body.querySelector('meta[name="robots"][content="noindex"]') !== null) {
    outsideReact.push('[id^="S:"]');
  }
  return [...document.body.querySelectorAll("*")]
    .filter((element) => element.closest(outsideReact.join(", ")) === null)
    .filter((element) => !Object.keys(element).some((key) => key.startsWith("__reactFiber$")))
    .map((element) => `${element.tagName.toLowerCase()}${element.id === "" ? "" : `#${element.id}`}`);
}

const HYDRATION_TIMEOUT_MS = 60_000;

/**
 * Waits until React has hydrated every element of the page (see
 * pendingHydration). `networkidle` alone gives no positive signal: on a slow
 * host Chrome can still be hydrating when the pass loads the next route or
 * closes the browser, and a key warning that React reports during hydration
 * would then never reach the console (nxhx-s8y.1.52).
 */
async function waitForHydration(page, label) {
  try {
    await page.waitForFunction(`(${pendingHydration})().length === 0`, undefined, {
      timeout: HYDRATION_TIMEOUT_MS,
      polling: 250,
    });
  } catch (error) {
    if (error?.name !== "TimeoutError") {
      throw error;
    }
    const pending = await browserCall(`page.evaluate (pending hydration, ${label})`, page.evaluate(pendingHydration));
    throw new ShowcaseFailure(
      `${label}: React did not hydrate the page within ${HYDRATION_TIMEOUT_MS / 1_000} s; elements without React: ${pending.join(", ")}`,
      { cause: error },
    );
  }
}

// Loads each route in Chrome and waits until React has hydrated it. The Todo
// dev pass (scripts/examples/todoapp-next.mjs) uses it too.
export async function loadHydratedRoutes(page, port, routes, label) {
  for (const route of routes) {
    await page.goto(`http://127.0.0.1:${port}${route}`, { waitUntil: "networkidle", timeout: 120_000 });
    await waitForHydration(page, `${label} ${route}`);
  }
}

async function devReactKeySmoke(showcase) {
  // Turbopack matches the bundler of the production build in these lanes.
  await withDevServer(showcase, "--turbopack", async ({ port, read, waitForQuiet }) => {
    await requestDevRoutes(showcase, port, read, "Turbopack");
    const executablePath = await browserExecutable();
    const browser = await launchBoundedBrowser({
      label: `showcases ${showcase.name} dev`,
      executablePath,
      launch: () =>
        chromium.launch({
          executablePath,
          headless: true,
          args: ["--disable-dev-shm-usage", "--no-sandbox"],
        }),
    });
    const consoleWarnings = [];
    let failure;
    try {
      const context = await browser.newContext();
      try {
        const page = await browser.newContextPage(context);
        page.on("console", (message) => {
          if (REACT_KEY_WARNING.test(message.text())) {
            consoleWarnings.push(message.text());
          }
        });
        await loadHydratedRoutes(page, port, showcase.prerendered, `${showcase.name} dev`);
        if (showcase.name === "commerce") {
          await fillCommerceBag(page, port);
        }
      } catch (error) {
        await browser.closeContext(context, { cause: error });
        throw error;
      }
      await browser.closeContext(context);
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      await browser.close({ cause: failure });
    }
    // Wait for two quiet seconds so every render has finished logging.
    await waitForQuiet();
    const output = read();
    const warnings = [
      ...output.split(/\r?\n/).filter((line) => REACT_KEY_WARNING.test(line)),
      ...consoleWarnings,
    ];
    assert.deepEqual(
      warnings,
      [],
      `${showcase.name}: React reported a missing or repeated list key under next dev:\n${output}`,
    );
  });
  console.log(
    `[showcases] ${showcase.name}: next dev and Chrome rendered every prerendered route${showcase.name === "commerce" ? " and the bag lines" : ""} without a React key warning`,
  );
}

// `@next/mdx` compiles `.mdx` files with its own webpack rule. Under that rule
// the pinned Next release checks every App Router `page.mdx` as a Client
// Component, so a page that exports `metadata` fails with webpack and still
// passes every Turbopack check above (nxhx-s8y.1.49). A user who chooses
// webpack with `nextjshx dev -- --webpack` meets such a failure. This pass
// serves an MDX showcase once with webpack, requests each prerendered route,
// and checks the title that each listed page gets from its Haxe layout. It
// uses no browser, so it adds only one dev server start and the webpack
// compiles.
async function devWebpackSmoke(showcase) {
  await withDevServer(showcase, "--webpack", async ({ port, read }) => {
    const pages = await requestDevRoutes(showcase, port, read, "webpack");
    for (const [route, title] of Object.entries(showcase.webpackDevTitles)) {
      const html = pages.get(route);
      assert(html !== undefined, `${showcase.name}: ${route} is not a prerendered route`);
      if (!html.includes(`<title>${title}</title>`)) {
        throw new ShowcaseFailure(`${showcase.name}: next dev with webpack did not title ${route} "${title}":\n${html}`);
      }
    }
  });
  console.log(
    `[showcases] ${showcase.name}: next dev with webpack rendered every prerendered route and its Haxe layout title`,
  );
}

async function verifyAll(showcases = SHOWCASES) {
  await verifySourceContracts();
  run(process.execPath, ["scripts/testing/showcase-ui.mjs"]);
  run(process.execPath, ["tools/cli/scripts/ensure-build.mjs", "runtime"]);
  for (const showcase of showcases) {
    try {
      await verifyDeterminism(showcase);
      await verifyBuild(showcase);
      await browserSmoke(showcase);
      await devReactKeySmoke(showcase);
      if (showcase.webpackDevTitles !== undefined) {
        await devWebpackSmoke(showcase);
      }
      if (showcase.webpackBuild === true) {
        await verifyBuild(showcase, "--webpack");
      }
    } finally {
      await cleanShowcase(showcase);
    }
  }
  console.log(
    "[showcases] OK: shared UI, deterministic Haxe/adapter output, strict Turbopack builds, static routes, desktop/mobile behavior, keyed lists under next dev, MDX pages and titles under webpack next dev, and a webpack nextjshx build",
  );
}

async function main() {
  const mode = process.argv[2] ?? "verify";
  if (mode === "source") {
    await verifySourceContracts();
  } else if (mode === "verify") {
    const requested = process.argv[3];
    const selected =
      requested === undefined
        ? SHOWCASES
        : SHOWCASES.filter((showcase) => showcase.name === requested);
    if (selected.length === 0) {
      throw new ShowcaseFailure(
        `unknown showcase ${requested}; expected ${SHOWCASES.map((item) => item.name).join(", ")}`,
      );
    }
    if (COMMERCE_APP_DIR === undefined) {
      await verifyAll(selected);
    } else if (COMMERCE_APP_DIR.trim() === "") {
      // An empty value would resolve to the current folder and test whatever build is there.
      throw new ShowcaseFailure(
        "COMMERCE_APP_DIR is set but empty; name the app folder to test, or unset it to verify the Haxe example",
      );
    } else if (requested === "commerce") {
      const directory = path.resolve(COMMERCE_APP_DIR);
      const nextBin = path.join(directory, "node_modules/next/dist/bin/next");
      // Name the folder relative to the repository, so logs hold no machine-local path.
      const relative = path.relative(ROOT, directory);
      const inside = !relative.startsWith("..") && !path.isAbsolute(relative);
      const shown = inside ? relative || "." : COMMERCE_APP_DIR;
      console.log(`[showcases] commerce: COMMERCE_APP_DIR is set; browser smoke only, against ${shown}`);
      try {
        await fs.access(nextBin);
      } catch {
        throw new ShowcaseFailure(`COMMERCE_APP_DIR: ${shown} has no Next of its own; run npm ci and npm run build there first`);
      }
      await browserSmoke({ ...selected[0], directory, nextBin });
    } else {
      throw new ShowcaseFailure("COMMERCE_APP_DIR applies only to `verify commerce`");
    }
  } else if (mode === "clean") {
    for (const showcase of SHOWCASES) {
      await cleanShowcase(showcase);
    }
    console.log("[showcases] clean: OK");
  } else {
    throw new ShowcaseFailure(`unknown mode ${mode}; expected source, verify, or clean`);
  }
}

// Run only as a script: showcases.test.mjs imports this module.
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(`[showcases] ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
