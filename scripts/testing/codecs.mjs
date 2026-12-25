#!/usr/bin/env node

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const FIXTURE = path.join(ROOT, "tests/codecs");
const OUTPUT = path.join(FIXTURE, ".tmp");
const TYPESCRIPT_OUTPUT = path.join(OUTPUT, "typescript");
const CLASSIC_ENTRY = path.join(OUTPUT, "classic/index.js");
const TSC = path.join(ROOT, "node_modules/typescript/bin/tsc6");
const HAXE_VERSION = "4.3.7";
const ANSI_ESCAPE = /\x1b\[[0-?]*[ -/]*[@-~]/g;

class CodecFailure extends Error {}

function run(command, args, expectedStatus = 0) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, CI: "1", NO_COLOR: "1", NEXT_TELEMETRY_DISABLED: "1" },
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error !== undefined) {
    throw result.error;
  }
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status !== expectedStatus) {
    throw new CodecFailure(
      `${path.basename(command)} ${args.join(" ")} exited ${result.status}; expected ${expectedStatus}:\n${output}`,
    );
  }
  return output;
}

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return walk(absolute);
    }
    if (!entry.isFile()) {
      throw new CodecFailure(`generated codec output contains a link: ${absolute}`);
    }
    return [absolute];
  });
}

function clean() {
  fs.rmSync(OUTPUT, { recursive: true, force: true });
}

function normalize(output) {
  return output
    .replace(ANSI_ESCAPE, "")
    .replaceAll("\\", "/")
    .replaceAll(`${ROOT.replaceAll("\\", "/")}/`, "")
    .trim();
}

function verifyGeneratedOutput() {
  const owned = walk(TYPESCRIPT_OUTPUT).filter((file) => {
    const relative = path.relative(TYPESCRIPT_OUTPUT, file).replaceAll("\\", "/");
    return relative.startsWith("nextjs/codec/") || relative === "codecs/CodecFixture.ts";
  });
  assert(owned.length >= 10, "codec fixture did not retain the semantic modules");
  for (const file of owned) {
    const source = fs.readFileSync(file, "utf8");
    const relative = path.relative(ROOT, file);
    assert(!/\bany\b/.test(source), `${relative} contains TypeScript any`);
    assert(!source.includes("Register.unsafeCast"), `${relative} contains an unchecked cast`);
    assert(!/@ts-(?:ignore|nocheck)/.test(source), `${relative} suppresses TypeScript`);
    assert(!source.includes("next/dist/"), `${relative} imports private Next code`);
    assert(!source.includes(ROOT), `${relative} leaked the compiler host path`);
  }

  const fixture = fs.readFileSync(path.join(TYPESCRIPT_OUTPUT, "codecs/CodecFixture.ts"), "utf8");
  for (const evidence of [
    "RequestDecoder.json",
    "RequestDecoder.form",
    "FormDataDecoder.object",
    "QueryDecoder.object",
    "ResponseJson.invalid",
    "NextResponse.json",
    "invalid_json",
    'decodePriority(value: string): DecodeResult<"P0" | "P1">',
    "Decode.accept",
  ]) {
    assert(fixture.includes(evidence), `generated fixture lost ${evidence}`);
  }
  const derived = fs.readFileSync(path.join(TYPESCRIPT_OUTPUT, "codecs/DerivedFixture.ts"), "utf8");
  assert(!/\bany\b|unsafeCast/.test(derived), "a derived decoder widened its type");
  assert.match(derived, /priority: "P0" \| "P1" \| "P2"/, "a derived decoder lost its closed values");

  assert.match(
    fixture,
    /const responseBody: \{[\s\S]*completed: boolean,[\s\S]*ok: boolean,[\s\S]*title: string[\s\S]*\}/,
    "checked success response lost its precise body type",
  );
}

try {
  clean();
  assert.equal(run("haxe", ["--version"]).trim(), HAXE_VERSION);
  run("haxe", ["tests/codecs/build-typescript.hxml"]);
  run(process.execPath, [TSC, "--project", "tests/codecs/tsconfig.json", "--pretty", "false"]);
  run("haxe", ["tests/codecs/build-classic.hxml"]);
  verifyGeneratedOutput();

  const runtime = run(process.execPath, [CLASSIC_ENTRY]);
  assert.equal(
    runtime.trim(),
    "codecs-runtime: OK: JSON, form, and query boundaries",
  );

  for (const [define, expected] of [
    ["response_function", "`body` is () -> String."],
    ["response_abstract", "`body.items[].run` is codecs.Handler."],
    ["response_undefinable", "`body.note` is genes.ts.Undefinable<String>."],
    ["response_date", "`body.created` is js.lib.Date."],
    ["response_unknown", "`body.value` is genes.ts.Unknown."],
    ["response_core_type", "`body.value` is EnumValue."],
    ["response_growing", "`body.next.next"],
    ["response_class", "`body` is "],
  ]) {
    const failure = normalize(run("haxe", ["tests/codecs/build-negative-response.hxml", "-D", define], 1));
    assert(
      failure.includes(`ResponseJson expects a JSON-compatible value, but ${expected}`),
      `${define} diagnostic drifted:\n${failure}`,
    );
  }

  const boundaryFailure = normalize(
    run("haxe", ["tests/codecs/build-negative-boundary.hxml"], 1),
  );
  assert(
    boundaryFailure.includes("genes.ts.Unknown should be String"),
    `unknown boundary diagnostic drifted:\n${boundaryFailure}`,
  );

  for (const [define, position, expected] of [
    ["derive_no_rule", "39: characters 2-21", "[NXHX-CODEC-DERIVE-RULE-0003] The String field `title` needs one length rule"],
    ["derive_wrong_rule", "41: characters 2-14", "[NXHX-CODEC-DERIVE-RULE-0003] `@:codec.text` is a rule for a String field, and `count` is Int."],
    ["derive_zero_rule", "43: characters 18-37", "[NXHX-CODEC-DERIVE-RULE-0003] The String field `title` needs one length rule"],
    ["derive_opaque", "45: characters 2-21", "[NXHX-CODEC-DERIVE-FIELD-0002] Derive cannot decode the field `value` of type codecs.Opaque."],
    ["derive_no_text", "47: characters 2-21", "[NXHX-CODEC-DERIVE-RULE-0003] `NoText` needs a text for its decode error"],
    ["derive_optional", "49: characters 13-29", "[NXHX-CODEC-DERIVE-FIELD-0002] Derive does not decode the optional or nullable field `done`."],
    ["derive_nullable", "51: characters 2-24", "[NXHX-CODEC-DERIVE-FIELD-0002] Derive does not decode the optional or nullable field `done`."],
    ["derive_unknown_rule", "53: characters 2-13", "[NXHX-CODEC-DERIVE-RULE-0003] Derive does not know the rule `@:codec.min` written this way."],
    ["derive_two_rules", "55: characters 34-53", "[NXHX-CODEC-DERIVE-RULE-0003] The String field `title` needs one length rule"],
    ["derive_array", "57: characters 2-30", "[NXHX-CODEC-DERIVE-FIELD-0002] Derive cannot decode the field `ids` of type Array<Array<Int>>."],
    ["derive_nested", "59: characters 2-33", "[NXHX-CODEC-DERIVE-FIELD-0002] Derive cannot decode the field `inner`"],
    ["derive_private", "61: characters 2-21", "[NXHX-CODEC-DERIVE-FIELD-0002] Derive cannot decode the field `value`"],
    ["derive_number", "63: characters 2-21", "[NXHX-CODEC-DERIVE-FIELD-0002] Derive cannot decode the field `value` of type codecs.Number."],
    ["derive_repeated", "65: characters 2-23", "[NXHX-CODEC-DERIVE-FIELD-0002] Derive cannot decode the field `value` of type codecs.Repeated."],
    ["derive_method", "67: characters 2-21", "[NXHX-CODEC-DERIVE-FIELD-0002] Derive cannot decode the field `value` of type codecs.Method."],
    ["derive_other_parse", "69: characters 2-25", "[NXHX-CODEC-DERIVE-FIELD-0002] Derive cannot decode the field `value` of type codecs.OtherParse."],
    ["derive_list_rule", "71: characters 17-33", "[NXHX-CODEC-DERIVE-RULE-0003] `@:codec.nonEmpty` and `@:codec.unique` are rules for an Array field"],
    ["derive_rule_argument", "73: characters 2-16", "[NXHX-CODEC-DERIVE-RULE-0003] Derive does not know the rule `@:codec.unique` written this way."],
    ["derive_nullable_item", "75: characters 2-29", "[NXHX-CODEC-DERIVE-FIELD-0002] Derive cannot decode the field `ids` of type Array<Null<Int>>."],
    ["derive_table_list", "77: characters 2-23", "[NXHX-CODEC-DERIVE-FIELD-0002] Derive cannot write the field `ids` of type Array<Int> to one text cell."],
    ["derive_table_text", "79: characters 2-25", "[NXHX-CODEC-DERIVE-FIELD-0002] Derive cannot write the field `value` of type codecs.NoWidening to one text cell."],
    ["derive_no_type", "88: characters 25-38", "[NXHX-CODEC-DERIVE-TARGET-0001] Derive needs a declared type Decoder<T>"],
    ["derive_scalar", "90: characters 41-54", "[NXHX-CODEC-DERIVE-TARGET-0001] Derive needs a declared type Decoder<T>"],
  ]) {
    const failure = normalize(run("haxe", ["tests/codecs/build-negative-derive.hxml", "-D", define], 1));
    assert(
      failure.includes(`NegativeDerive.hx:${position} : ${expected}`),
      `${define} diagnostic drifted:\n${failure}`,
    );
  }
  // Control: the same fixture compiles without a define, so each failure above comes from its own case.
  run("haxe", ["tests/codecs/build-negative-derive.hxml"]);

  console.log(
    "codecs: OK: exact JSON/form/query decoding, typed response bodies, 9 malformed runtime controls, signed 32-bit edges, decoders written from a type, and 32 compile failures",
  );
} catch (error) {
  console.error(`[codecs] ERROR: ${error.message}`);
  process.exitCode = 1;
} finally {
  clean();
}
