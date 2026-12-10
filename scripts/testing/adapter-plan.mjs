#!/usr/bin/env node

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import Ajv2020 from "ajv/dist/2020.js";

import { NEXT_VERSION } from "../compat/next-version.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const FIXTURE_ROOT = path.join(ROOT, "tests/adapter-plan");
const OUTPUT_ROOT = path.join(FIXTURE_ROOT, ".tmp");
const FORWARD_PATH = path.join(OUTPUT_ROOT, "forward.json");
const REVERSE_PATH = path.join(OUTPUT_ROOT, "reverse.json");
const OVERRIDE_PATH = path.join(OUTPUT_ROOT, "override.json");
const DUPLICATE_PATH = path.join(OUTPUT_ROOT, "duplicate.json");
const APPLICATION_PATH = path.join(OUTPUT_ROOT, "application.js");
const COMPILER_DATA_DESCRIPTOR = path.join(OUTPUT_ROOT, "compiler-data.descriptor");
const COMPILER_DATA_ADAPTER = path.join(OUTPUT_ROOT, "compiler-data-adapter.json");
const COMPILER_DATA_BOUNDARY = path.join(OUTPUT_ROOT, "compiler-data-boundary.json");
const SNAPSHOT_PATH = path.join(ROOT, "tests/snapshots/adapter-plan-v2.json");
const SCHEMA_PATH = path.join(ROOT, "schemas/adapter-plan.schema.json");
const HAXE_VERSION = "4.3.7";
const EXPECTED_TOOLCHAIN = Object.freeze({
  nextjshx: "0.0.0-development",
  haxe: HAXE_VERSION,
  genesTs: "1.50.0+603ed8349775f86438a8b5be99cafa1a36544644",
  next: NEXT_VERSION,
});
const TOOLCHAIN_HELPER = "tests/support/nextjshx_fixture/FixtureToolchain.hx";
const IDENTITY_ROOT = path.join(OUTPUT_ROOT, "identity");
const FAKE_NEXT_VERSION = "99.88.77";
const SENTINEL = "existing-plan-must-survive\n";
const ANSI_ESCAPE = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const DIAGNOSTIC_LINE =
  /^(.*):(\d+): characters (\d+)-(\d+) : \[([A-Z0-9-]+)\] (.+)$/;

function portable(relative) {
  return relative.split(path.sep).join("/");
}

function repositoryRelative(file) {
  const absolute = path.isAbsolute(file) ? path.normalize(file) : path.resolve(ROOT, file);
  const relative = path.relative(ROOT, absolute);
  assert(
    relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative),
    `diagnostic path escapes the repository: ${file}`,
  );
  return portable(relative);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function compilerDataDescriptor() {
  const fields = [
    ["nextjshx.adapter-plan", COMPILER_DATA_ADAPTER],
    ["nextjshx.boundary-plan", COMPILER_DATA_BOUNDARY],
  ];
  return [
    "genes.tooling.compiler-data-request-v1",
    ...fields.map(([id, file]) =>
      [
        Buffer.from(id, "utf8").toString("base64"),
        String(8 * 1024 * 1024),
        Buffer.from(file, "utf8").toString("base64"),
      ].join("\t"),
    ),
    "",
  ].join("\n");
}

function runHaxe(build, expectedStatus = 0, extraArgs = []) {
  return runHaxeArguments([build, ...extraArgs], expectedStatus);
}

function runHaxeArguments(args, expectedStatus) {
  const result = spawnSync("haxe", args, {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
  if (result.error !== undefined) {
    throw result.error;
  }
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  assert.equal(result.status, expectedStatus, `haxe ${args.join(" ")} exited ${result.status}:\n${output}`);
  return output;
}

function verifyHaxeVersion() {
  const result = spawnSync("haxe", ["--version"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  if (result.error !== undefined) {
    throw result.error;
  }
  assert.equal(result.status, 0, "haxe --version failed");
  assert.equal(result.stdout.trim(), HAXE_VERSION, `expected Haxe ${HAXE_VERSION}`);
}

function schemaValidator() {
  const schema = readJson(SCHEMA_PATH);
  return new Ajv2020({ allErrors: true, strict: true }).compile(schema);
}

function validateSchema(plan, validate) {
  assert(validate(plan), `adapter plan violates its JSON Schema:\n${JSON.stringify(validate.errors, null, 2)}`);
}

function validateSchemaBoundary(plan, validate) {
  const cases = [
    ["unknown schema version", (value) => {
      value.schemaVersion = 3;
    }],
    ["missing CSS import list", (value) => {
      delete value.intents[0].sideEffectImports;
    }],
    ["unknown root property", (value) => {
      value.unreviewed = true;
    }],
    ["unsupported adapter kind", (value) => {
      value.intents[0].kind = "arbitrary";
    }],
    ["absolute target", (value) => {
      value.intents[0].targetPath = "/tmp/page.tsx";
    }],
    ["traversing target", (value) => {
      value.intents[0].targetPath = "todos/../page.tsx";
    }],
    ["backslash target", (value) => {
      value.intents[0].targetPath = "todos\\page.tsx";
    }],
    ["unreviewed config value", (value) => {
      value.intents[0].config[0].value.kind = "expression";
    }],
  ];
  for (const [label, mutate] of cases) {
    const candidate = structuredClone(plan);
    mutate(candidate);
    assert.equal(validate(candidate), false, `adapter-plan schema accepted ${label}`);
  }
}

function validatePosition(position, expectedFile) {
  assert.equal(position.file, expectedFile);
  for (const key of ["startLine", "startCharacter", "endLine", "endCharacter"]) {
    assert(Number.isInteger(position[key]) && position[key] >= 1, `${expectedFile} ${key} is invalid`);
  }
  assert(
    position.endLine > position.startLine ||
      (position.endLine === position.startLine && position.endCharacter > position.startCharacter),
    `${expectedFile} source range must be non-empty`,
  );
}

function validatePlanContract(plan, encoded) {
  assert.equal(plan.$schema, "https://nextjshx.dev/schemas/adapter-plan.schema.json");
  assert.equal(plan.schemaVersion, 2);
  assert.deepEqual(plan.toolchain, EXPECTED_TOOLCHAIN);
  assert.deepEqual(
    plan.intents.map((intent) => intent.targetPath),
    ["todos/[id]/page.tsx", "todos/_components/TodoToggle.tsx"],
    "intents must use canonical target order",
  );

  const [page, client] = plan.intents;
  assert.equal(page.kind, "page");
  assert.equal(client.kind, "client-component");
  assert.deepEqual(page.exports.map((entry) => entry.name), ["default"]);
  assert.deepEqual(
    page.config.map((entry) => entry.name),
    ["dynamicParams", "preferredRegion", "revalidate", "runtime"],
  );
  assert.deepEqual(client.directives, ["use client", "use strict"]);
  assert.deepEqual(
    page.imports.map((entry) => entry.modulePath),
    ["../../../../src-gen/adapter_plan/PageDeclaration", "next"],
  );

  const expectedFiles = new Map([
    ["adapter_plan.PageDeclaration", "tests/adapter-plan/src/adapter_plan/PageDeclaration.hx"],
    ["adapter_plan.ClientDeclaration", "tests/adapter-plan/src/adapter_plan/ClientDeclaration.hx"],
  ]);
  for (const intent of plan.intents) {
    const expectedFile = expectedFiles.get(intent.source.typeName);
    assert(expectedFile !== undefined, `unexpected source type ${intent.source.typeName}`);
    validatePosition(intent.source.typePosition, expectedFile);
    validatePosition(intent.source.fieldPosition, expectedFile);
    validatePosition(intent.source.metadataPosition, expectedFile);
  }

  assert(!encoded.includes(portable(ROOT)), "plan leaked the compiler host's absolute workspace path");
  assert(!fs.existsSync(APPLICATION_PATH), "--no-output unexpectedly published application JavaScript");
}

function parseDiagnostic(output) {
  const normalized = output.replace(ANSI_ESCAPE, "").replaceAll("\\", "/");
  const customLines = normalized
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.includes("[NXHX-"));
  assert.equal(customLines.length, 1, `expected one NextJsHx diagnostic:\n${normalized}`);
  const match = DIAGNOSTIC_LINE.exec(customLines[0]);
  assert(match !== null, `unparseable NextJsHx diagnostic:\n${customLines[0]}`);
  return {
    file: repositoryRelative(match[1]),
    line: Number(match[2]),
    characterStart: Number(match[3]),
    characterEnd: Number(match[4]),
    code: match[5],
    message: match[6],
  };
}

function validateDuplicateDiagnostic(plan, output) {
  const page = plan.intents.find((intent) => intent.source.typeName === "adapter_plan.PageDeclaration");
  const client = plan.intents.find((intent) => intent.source.typeName === "adapter_plan.ClientDeclaration");
  assert(page !== undefined && client !== undefined, "fixture plan sources are incomplete");
  const pagePosition = page.source.metadataPosition;
  const clientPosition = client.source.metadataPosition;
  const diagnostic = parseDiagnostic(output);
  assert.deepEqual(diagnostic, {
    file: pagePosition.file,
    line: pagePosition.startLine,
    characterStart: pagePosition.startCharacter,
    characterEnd: pagePosition.endCharacter,
    code: "NXHX-PLAN-DUPLICATE-0001",
    message:
      `Adapter target "todos/[id]/page.tsx" is requested by both ` +
      `adapter_plan.ClientDeclaration.render at ${clientPosition.file}:` +
      `${clientPosition.startLine}:${clientPosition.startCharacter} and ` +
      `adapter_plan.PageDeclaration.render. Choose one Haxe declaration for each generated file.`,
  });
  assert.equal(fs.readFileSync(DUPLICATE_PATH, "utf8"), SENTINEL);
}

/**
 * Every fixture installer gets its toolchain identity from one helper, which
 * reads support_matrix.json and package.json. A copy of the helper in a
 * scratch repository root proves that a new Next version reaches the plan
 * with no installer edit, and that a matrix without the Next version stops
 * the build, names the field, and writes no plan.
 */
function validateFixtureToolchainHelper() {
  const support = path.join(IDENTITY_ROOT, "tests/support");
  const planPath = path.join(IDENTITY_ROOT, "plan.json");
  const matrixPath = path.join(IDENTITY_ROOT, "support_matrix.json");
  fs.mkdirSync(path.join(support, "nextjshx_fixture"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, TOOLCHAIN_HELPER), path.join(support, "nextjshx_fixture/FixtureToolchain.hx"));
  fs.copyFileSync(path.join(ROOT, "package.json"), path.join(IDENTITY_ROOT, "package.json"));
  const compile = (expectedStatus) =>
    runHaxeArguments(
      [
        ...["-cp", "src", "-cp", repositoryRelative(support), "-cp", "tests/adapter-plan/src"],
        ...["-main", "adapter_plan.NoRuntime", "-js", repositoryRelative(path.join(IDENTITY_ROOT, "application.js")), "--no-output"],
        ...["--macro", `nextjshx_fixture.FixtureToolchain.installAdapterPlan('${repositoryRelative(planPath)}')`],
      ],
      expectedStatus,
    );

  const matrix = readJson(path.join(ROOT, "support_matrix.json"));
  matrix.framework.next.stable.version = FAKE_NEXT_VERSION;
  fs.writeFileSync(matrixPath, JSON.stringify(matrix), "utf8");
  compile(0);
  assert.deepEqual(
    readJson(planPath).toolchain,
    { ...EXPECTED_TOOLCHAIN, next: FAKE_NEXT_VERSION },
    "the fixture helper must take the Next version from support_matrix.json",
  );

  delete matrix.framework.next.stable.version;
  fs.writeFileSync(matrixPath, JSON.stringify(matrix), "utf8");
  fs.rmSync(planPath);
  const output = compile(1);
  assert.match(
    output,
    /The fixture adapter plan cannot read its toolchain identity: support_matrix\.json must give framework\.next\.stable\.version as a non-empty string\./,
    `the fixture helper failed for the wrong reason:\n${output}`,
  );
  assert(!fs.existsSync(planPath), "the fixture helper wrote a plan without a Next version");
}

try {
  verifyHaxeVersion();
  fs.rmSync(OUTPUT_ROOT, { recursive: true, force: true });
  fs.mkdirSync(OUTPUT_ROOT, { recursive: true });

  fs.writeFileSync(COMPILER_DATA_DESCRIPTOR, compilerDataDescriptor(), {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  runHaxe("tests/adapter-plan/build-forward.hxml", 0, [
    "-lib",
    "genes-ts",
    "-D",
    "nextjshx_genes_compiler_data",
    "-D",
    `genes.tooling.compiler-data=${COMPILER_DATA_DESCRIPTOR}`,
  ]);
  assert.equal(
    fs.existsSync(FORWARD_PATH),
    false,
    "the compiler-data build also wrote the legacy adapter-plan file",
  );
  const compilerDataAdapter = fs.readFileSync(COMPILER_DATA_ADAPTER, "utf8");
  const compilerDataBoundary = readJson(COMPILER_DATA_BOUNDARY);
  assert.equal(compilerDataBoundary.schemaVersion, 1);
  assert.deepEqual(compilerDataBoundary.boundaries, []);

  runHaxe("tests/adapter-plan/build-forward.hxml", 0, [
    "-D",
    "nextjshx.adapter-plan-output=tests/adapter-plan/.tmp/override.json",
  ]);
  assert(fs.existsSync(OVERRIDE_PATH), "the CLI adapter-plan output define was ignored");
  assert(!fs.existsSync(FORWARD_PATH), "the default plan path was written despite the CLI override");

  runHaxe("tests/adapter-plan/build-forward.hxml");
  runHaxe("tests/adapter-plan/build-reverse.hxml");

  const forward = fs.readFileSync(FORWARD_PATH, "utf8");
  const reverse = fs.readFileSync(REVERSE_PATH, "utf8");
  assert.equal(
    compilerDataAdapter,
    forward,
    "the private compiler-data plan differs from the reviewed file-plan contract",
  );
  assert.equal(
    fs.readFileSync(OVERRIDE_PATH, "utf8"),
    forward,
    "the CLI-selected plan differs from the registry's default output",
  );
  assert.equal(reverse, forward, "registration order changed adapter-plan bytes");
  const plan = JSON.parse(forward);
  const validate = schemaValidator();
  validateSchema(plan, validate);
  validateSchemaBoundary(plan, validate);
  validatePlanContract(plan, forward);
  assert.equal(
    fs.readFileSync(SNAPSHOT_PATH, "utf8"),
    forward,
    "adapter-plan snapshot drifted; review the generated schema-v2 contract",
  );

  fs.writeFileSync(DUPLICATE_PATH, SENTINEL, "utf8");
  const duplicateOutput = runHaxe("tests/adapter-plan/build-duplicate.hxml", 1);
  validateDuplicateDiagnostic(plan, duplicateOutput);
  validateFixtureToolchainHelper();

  console.log(
    "adapter-plan: OK: private compiler data, schema v2, CLI output override, canonical bytes, portable positions, duplicate fail-closed behavior, fixture toolchain identity from support_matrix.json",
  );
} catch (error) {
  console.error(`[adapter-plan] ERROR: ${error.message}`);
  process.exitCode = 1;
}
