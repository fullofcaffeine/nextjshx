#!/usr/bin/env node

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const FIXTURE = path.join(ROOT, "tests/content-blocks");
const TEMP = path.join(FIXTURE, ".tmp");
const TYPESCRIPT = path.join(TEMP, "typescript");
const RUNTIME = path.join(TEMP, "runtime");

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    env,
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.status})\n${result.stdout}${result.stderr}`,
    );
  }
  return `${result.stdout}${result.stderr}`;
}

// React prints these warnings in its development build. Its server renderer
// reports a missing key, but only the browser reconciler reports a repeated
// one, so `keyProblems` below checks repeated keys directly.
const REACT_KEY_WARNING = /unique "key" prop|Encountered two children with the same key/;

function isElement(value) {
  return typeof value === "object" && value !== null && typeof value.$$typeof === "symbol";
}

/**
 * Applies React's list-key rule to a rendered element tree.
 *
 * Every element of a children array needs a key, and the keys of one array
 * must differ. Static children, the several authored children of one element,
 * are exempt as in React: its development JSX runtime marks each of them with
 * `_store.validated`. So the tree must come from React's development build.
 *
 * `_store` is a private field of React elements, not an API. If a React
 * release removes or renames it, every static child counts as a child without
 * a key, so the audit fails rather than passes; then read how that release
 * marks static children (nxhx-s8y.1.52). The server-render warning check in
 * `main` does not depend on the field.
 */
function keyProblems(element) {
  const problems = [];
  const visit = (children, where) => {
    if (isElement(children)) {
      visit(children.props.children, `${where} > ${String(children.type)}`);
      return;
    }
    if (!Array.isArray(children)) {
      return;
    }
    const seen = new Set();
    children.forEach((child, index) => {
      if (Array.isArray(child)) {
        visit(child, `${where}[${index}]`);
        return;
      }
      if (!isElement(child)) {
        return;
      }
      const label = `${where}[${index}] <${String(child.type)}>`;
      if (child.key === null) {
        if (!child._store?.validated) {
          problems.push(`${label} has no key`);
        }
      } else if (seen.has(child.key)) {
        problems.push(`${label} repeats key "${child.key}"`);
      } else {
        seen.add(child.key);
      }
      visit(child.props.children, label);
    });
  };
  visit(element, "render");
  return problems;
}

// Repeated text is legal in remote content, so it must not repeat a key.
function auditRenderedKeys() {
  process.env.NODE_ENV = "development";
  const load = createRequire(path.join(RUNTIME, "index.js"));
  const { ContentBlock } = load("./nextjs/content/ContentBlock.js");
  const { ContentBlockRenderer } = load("./nextjs/content/ContentBlockRenderer.js");
  const prose = () => ContentBlock.Prose({ paragraphs: ["Same words.", "Same words."] });
  const series = ContentBlock.DataSeries({
    title: "Repeated labels",
    unit: "pts",
    points: [
      { label: "North", value: 1 },
      { label: "North", value: 2 },
    ],
  });
  const problems = keyProblems(ContentBlockRenderer.render([prose(), prose(), series]));
  assert.deepEqual(problems, [], `the semantic renderer broke React's list-key rule:\n${problems.join("\n")}`);
  // render keys each block by its decoder path; renderBlock(block), the form
  // for one block on its own, gives it no key (nxhx-s8y.1.52).
  assert.deepEqual(
    ContentBlockRenderer.render([prose(), series]).props.children.map((child) => child.key),
    ["$[0]", "$[1]"],
  );
  for (const block of [prose(), series]) {
    assert.equal(ContentBlockRenderer.renderBlock(block).key, null, "renderBlock(block) gave a block on its own a key");
  }
}

function treeDigest(root) {
  const hash = crypto.createHash("sha256");
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort(
      (left, right) => left.name.localeCompare(right.name),
    )) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(file);
      } else {
        hash.update(path.relative(root, file));
        hash.update(fs.readFileSync(file));
      }
    }
  };
  visit(root);
  return hash.digest("hex");
}

function main() {
  fs.rmSync(TEMP, { recursive: true, force: true });
  run("haxe", ["tests/content-blocks/build-typescript.hxml"]);
  const first = treeDigest(TYPESCRIPT);
  run("haxe", ["tests/content-blocks/build-typescript.hxml"]);
  assert.equal(treeDigest(TYPESCRIPT), first, "portable content output drifted");

  run("tsc6", [
    "--project",
    "tests/content-blocks/tsconfig.json",
    "--noEmit",
  ]);

  const decoder = fs.readFileSync(
    path.join(TYPESCRIPT, "nextjs/content/PortableContentDecoder.tsx"),
    "utf8",
  );
  const renderer = fs.readFileSync(
    path.join(TYPESCRIPT, "nextjs/content/ContentBlockRenderer.tsx"),
    "utf8",
  );
  assert(decoder.includes("executable MDX and JSX are never accepted"));
  assert(renderer.includes('className="content-data-series"'));
  assert(renderer.includes('className="content-code"'));
  assert(!/\sas\s|@ts-(?:ignore|nocheck)|Register\\.unsafeCast/.test(decoder));
  assert(!/\sas\s|@ts-(?:ignore|nocheck)|Register\\.unsafeCast/.test(renderer));

  const negative = spawnSync(
    "haxe",
    ["tests/content-blocks/build-negative.hxml"],
    { cwd: ROOT, encoding: "utf8" },
  );
  const negativeOutput = `${negative.stdout}${negative.stderr}`.trim();
  assert.notEqual(negative.status, 0, "incomplete content renderer compiled");
  assert(
    negativeOutput.includes("Unmatched patterns: Metric"),
    `incomplete renderer lost the exhaustive Haxe diagnostic\n${negativeOutput}`,
  );

  run("tsc6", [
    "--target",
    "ES2020",
    "--module",
    "commonjs",
    "--moduleResolution",
    "node",
    "--ignoreDeprecations",
    "6.0",
    "--jsx",
    "react-jsx",
    "--strict",
    "--skipLibCheck",
    "false",
    "--rootDir",
    TYPESCRIPT,
    "--outDir",
    RUNTIME,
    path.join(TYPESCRIPT, "index.tsx"),
  ]);
  fs.writeFileSync(
    path.join(RUNTIME, "package.json"),
    '{"type":"commonjs"}\n',
    "utf8",
  );
  // React reports a list child without a stable `key` only in its development
  // build, so the runtime proof forces that build and fails on the warning.
  const output = run(process.execPath, [
    path.join(RUNTIME, "index.js"),
  ], { ...process.env, NODE_ENV: "development" });
  assert(output.includes("content-blocks-runtime: OK"));
  assert(
    !REACT_KEY_WARNING.test(output),
    `the semantic renderer rendered a list without stable React keys\n${output}`,
  );
  auditRenderedKeys();
  fs.rmSync(TEMP, { recursive: true, force: true });
  process.stdout.write(
    "content-blocks: OK: deterministic strict output, 8 closed variants, unique list keys, exhaustive-switch failure, escaped executable text, and 7 malformed controls\n",
  );
}

try {
  main();
} catch (error) {
  fs.rmSync(TEMP, { recursive: true, force: true });
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exitCode = 1;
}
