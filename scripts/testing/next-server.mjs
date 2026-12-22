#!/usr/bin/env node

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const FIXTURE = path.join(ROOT, "tests/next-server");
const OUTPUT = path.join(FIXTURE, ".tmp");
const TSC = path.join(ROOT, "node_modules/typescript/bin/tsc6");

class NextServerFailure extends Error {}

function run(command, args, expectedStatus = 0, hint = "") {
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
    throw new NextServerFailure(
      `${path.basename(command)} ${args.join(" ")} exited ${result.status}; expected ${expectedStatus}:\n${hint}${output}`,
    );
  }
  return output;
}

function emitted(relative) {
  const file = path.join(OUTPUT, ...relative.split("/"));
  assert(fs.statSync(file).isFile(), `${relative} must be emitted`);
  return fs.readFileSync(file, "utf8");
}

function collectFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    return entry.isDirectory() ? collectFiles(absolute) : [absolute];
  });
}

function verifyPositiveOutput() {
  const consumer = emitted("next_server/ServerConsumer.ts");
  for (const expected of [
    /from "next\/cache"/,
    /from "next\/headers"/,
    /from "next\/server"/,
    /import \{NextRequest, URLPattern, after, connection, userAgentFromString, userAgent, NextResponse\} from "next\/server"/,
    /import type \{NextFetchEvent\} from "next\/server"/,
  ]) {
    assert.match(consumer, expected, `direct public import is missing: ${expected}`);
  }

  const runtimeImports = consumer
    .split("\n")
    .filter((line) => /^import (?!type\b)/.test(line))
    .join("\n");
  assert(
    !runtimeImports.includes("/nextjs/raw/"),
    "a B05 Haxe extern became a local runtime wrapper import",
  );

  for (const evidence of [
    "cacheLife(\"minutes\")",
    "cacheLife(\"inventory\")",
    "cacheTag(\"todos\", \"tenant:42\")",
    "revalidatePath(\"/todos\", \"page\")",
    "revalidateTag(\"todos\", \"max\")",
    "unstable_cache(callback",
    "unstable_cacheLife(\"hours\")",
    "unstable_cacheTag(\"legacy\")",
    "unstable_noStore()",
    "await headers()",
    "await cookies()",
    "await draftMode()",
    "mutableCookies.set",
    "new NextRequest(",
    "NextResponse.json(",
    "NextResponse.redirect(",
    "NextResponse.rewrite(",
    "NextResponse.next(",
    "new URLPattern(",
    "after(globalThis.Promise.resolve",
    "connection()",
    "userAgentFromString(",
    "userAgent({\"headers\"",
    "import('next/server').MiddlewareConfig",
    "import('next/server').ProxyConfig",
    "import('next/server').NextMiddleware",
    "import('next/server').NextProxy",
  ]) {
    assert(consumer.includes(evidence), `positive fixture did not exercise ${evidence}`);
  }

  assert.match(
    consumer,
    /request: Omit<import\('next\/server'\)\.NextRequest, 'json'> & \{ json\(\): Promise<unknown> \}/,
    "NextRequest JSON did not remain an explicit unknown boundary",
  );
  assert.match(
    consumer,
    /Promise<Omit<globalThis\.Response, 'json'> & \{ json\(\): Promise<unknown> \}>/,
    "route-handler response did not use the safe Web Response projection",
  );
  assert.match(
    consumer,
    /const response: Omit<import\('next\/server'\)\.NextResponse<\{[\s\S]*json\(\): Promise<\{/,
    "locally created JSON responses did not retain their body type",
  );

  const curatedOutput = collectFiles(path.join(OUTPUT, "nextjs", "raw"))
    .filter((file) => file.endsWith(".ts"))
    .map((file) => fs.readFileSync(file, "utf8"))
    .join("\n");
  const publicBoundary = `${consumer}\n${curatedOutput}`;
  assert(!publicBoundary.includes("next/dist"), "B05 emitted a private Next import");
  assert(!/\bany\b/.test(publicBoundary), "B05 widened a generated boundary to TypeScript any");
  assert(!publicBoundary.includes("/Users/"), "B05 emitted a machine-local path");

  const middlewareTypes = emitted("nextjs/raw/server/MiddlewareConfig.ts");
  assert(!/\?:[^\n]*\| null/.test(middlewareTypes), "proxy option fields widened undefined to null");
}

function verifyOgOutput() {
  const consumer = emitted("og/next_server/OgConsumer.tsx");
  assert.match(consumer, /import \{ImageResponse\} from "next\/og"/, "next/og is not a direct public import");
  for (const evidence of [
    "<h1>{title}</h1></div>;",
    'new ImageResponse(OgConsumer.card("Default options"))',
    '"renderer": "sharp"',
    '"weight": 700',
    "static renderers(): ('resvg' | 'sharp')[]",
    "static named(font: ImageFont): Omit<import('next/og').ImageResponse, 'json'>",
    "const options: NonNullable<ConstructorParameters<typeof import('next/og').ImageResponse>[1]>",
  ]) {
    assert(consumer.includes(evidence), `the next/og fixture did not emit ${evidence}`);
  }
  assert(!consumer.includes("next/dist"), "next/og emitted a private Next import");
  assert(!/\bany\b/.test(consumer), "next/og widened a generated boundary to TypeScript any");
}

function verifyWebVitalsOutput() {
  const consumer = emitted("web-vitals/next_server/WebVitalsConsumer.tsx");
  assert.match(consumer, /import \{useReportWebVitals\} from "next\/web-vitals"/, "next/web-vitals is not a direct public import");
  assert(consumer.includes("useReportWebVitals(WebVitalsConsumer.report);"), "the hook lost its stable callback");
  assert(!consumer.includes("next/dist"), "next/web-vitals emitted a private Next import");
  const metric = emitted("web-vitals/nextjs/raw/webvitals/WebVitalsMetric.tsx");
  assert(!/\bany\b/.test(`${consumer}\n${metric}`), "next/web-vitals widened a generated boundary to TypeScript any");
  const haxeFields = [...metric.matchAll(/^\t(\w+)\??:/gm)].map((match) => match[1]).sort();
  const nextFields = JSON.parse(run(process.execPath, ["tests/next-server/web-vitals-fields.cjs"]));
  assert.deepEqual(haxeFields, nextFields, "WebVitalsMetric differs from the metric that Next reports");

  const hook = fs.readFileSync(path.join(ROOT, "node_modules/next/dist/client/web-vitals.js"), "utf8");
  const nextNames = [...hook.matchAll(/_webvitals\.on([A-Z]+)\)/g)].map((match) => match[1]).sort();
  const haxeNames = [...(/^\tname: (.*),$/m.exec(metric)?.[1] ?? "").matchAll(/'(\w+)'/g)].map((match) => match[1]).sort();
  assert.deepEqual(haxeNames, nextNames, "WebVitalsName differs from the metrics that Next's hook reports");
}

function verifyHaxeFailures() {
  const cases = [
    ["tests/next-server/build-negative-cache-profile.hxml", /String should be nextjs\.raw\.cache\.CacheLifeProfile/],
    ["tests/next-server/build-negative-revalidate-tag.hxml", /Not enough arguments, expected profile/],
    ["tests/next-server/build-negative-readonly-headers.hxml", /ReadonlyHeaders has no field set/],
    ["tests/next-server/build-negative-readonly-cookies.hxml", /ReadonlyRequestCookies has no field set/],
    ["tests/next-server/build-negative-matcher.hxml", /Object requires field value/],
    ["tests/next-server/build-negative-json.hxml", /genes\.ts\.Unknown should be String/],
    ["tests/next-server/build-negative-og-element.hxml", /String should be genes\.react\.Element/],
    ["tests/next-server/build-negative-og-renderer.hxml", /String should be Null<nextjs\.raw\.og\.ImageRenderer>/],
    ["tests/next-server/build-negative-og-weight.hxml", /Int should be Null<nextjs\.raw\.og\.ImageFontWeight>/],
    ["tests/next-server/build-negative-web-vitals-metric.hxml", /Unmatched patterns: TTFB/],
  ];
  for (const [build, diagnostic] of cases) {
    assert.match(run("haxe", [build], 1), diagnostic, `${build} diagnostic drifted`);
  }
}

function verifyTypeScriptControls() {
  run(TSC, ["--project", "tests/next-server/tsconfig.blindspot.json", "--pretty", "false"]);
  const missingTypes = run(
    TSC,
    ["--project", "tests/next-server/tsconfig.web-vitals.json", "--pretty", "false"],
    2,
    "Next now declares its web-vitals module; see upstream-web-vitals.ts\n",
  );
  assert.match(
    missingTypes,
    /TS7016: Could not find a declaration file for module 'next\/dist\/compiled\/web-vitals'/,
  );
  const diagnostics = run(
    TSC,
    ["--project", "tests/next-server/tsconfig.invalid.json", "--pretty", "false"],
    2,
  );
  for (const expected of [
    /Argument of type '"segment"' is not assignable/,
    /Expected 2 arguments, but got 1/,
    /Type 'string' is not assignable to type 'Promise<any>'/,
    /Argument of type '"temporary"' is not assignable/,
    /Argument of type '42' is not assignable to parameter of type 'URLPatternInput/,
    /Type 'string' is not assignable to type 'Headers'/,
    /Type 'number' is not assignable to type 'NextMiddlewareResult/,
    /Type 'unknown' is not assignable to type 'string'/,
    /Argument of type 'string' is not assignable to parameter of type 'ReactElement/,
    /Type '"canvas"' is not assignable to type '"resvg" \| "sharp" \| undefined'/,
  ]) {
    assert.match(diagnostics, expected, `strict TypeScript diagnostic drifted: ${expected}`);
  }
}

try {
  fs.rmSync(OUTPUT, { recursive: true, force: true });
  run("haxe", ["tests/next-server/build-typescript.hxml"]);
  verifyPositiveOutput();
  run("haxe", ["tests/next-server/build-og.hxml"]);
  verifyOgOutput();
  run("haxe", ["tests/next-server/build-web-vitals.hxml"]);
  verifyWebVitalsOutput();
  run(TSC, ["--project", "tests/next-server/tsconfig.json", "--pretty", "false"]);
  verifyHaxeFailures();
  verifyTypeScriptControls();
  console.log(
    "[next-server] OK: 27 P0 Web/server exports, next/og, and next/web-vitals, direct imports, ten Haxe failures, ten TypeScript failures, and the upstream JSON-any and web-vitals controls",
  );
} catch (error) {
  console.error(`[next-server] ERROR: ${error.message}`);
  process.exitCode = 1;
} finally {
  fs.rmSync(OUTPUT, { recursive: true, force: true });
}
