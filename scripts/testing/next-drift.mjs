#!/usr/bin/env node

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import { NEXT_VERSION } from "../compat/next-version.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const COMPATIBILITY = path.join(ROOT, "scripts/bindings/next-compatibility.mjs");
const SURFACE = path.join(ROOT, "scripts/bindings/next-surface.mjs");
const BINDINGS = path.join(ROOT, "scripts/bindings/sync-next-bindings.mjs");
const CONFIG = path.join(ROOT, "config/next-public-entrypoints.json");
const CHECKED_SURFACE = path.join(ROOT, "surface/next-public-surface.json");
const CHECKED_IR = path.join(ROOT, "surface/next-binding-ir.json");
const NEXT_ROOT = path.dirname(fileURLToPath(import.meta.resolve("next/package.json")));
const MATRIX = path.join(ROOT, "support_matrix.json");
const PREFETCH_FIXTURES = path.join(ROOT, "tests/next-drift/prefetch-referenced-types");
const GLOBAL_FIXTURES = path.join(ROOT, "tests/next-drift/global-augmentation-referenced-types");

function run(script, args, expectedStatus = 0, environment = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, ...environment },
    maxBuffer: 16 * 1024 * 1024,
    timeout: 120_000,
  });
  if (result.error !== undefined) {
    throw result.error;
  }
  assert.equal(
    result.status,
    expectedStatus,
    `${path.basename(script)} ${args.join(" ")} exited ${result.status}:\n${result.stdout}${result.stderr}`,
  );
  return result;
}

function bytewise(left, right) {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

function canonicalValue(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalValue);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort(bytewise)
        .map((key) => [key, canonicalValue(value[key])]),
    );
  }
  return value;
}

function sha256(value) {
  return `sha256:${crypto
    .createHash("sha256")
    .update(JSON.stringify(canonicalValue(value)), "utf8")
    .digest("hex")}`;
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function parseJsonOutput(result, label) {
  assert.notEqual(
    result.stdout.trim(),
    "",
    `${label} returned no JSON report:\n${result.stderr}`,
  );
  return JSON.parse(result.stdout);
}

function configuredExport(config, moduleName, exportName) {
  const entrypoint = config.entrypoints.find((candidate) => candidate.module === moduleName);
  assert(entrypoint !== undefined, `missing configured module ${moduleName}`);
  const selected = entrypoint.exports.find((candidate) => candidate.name === exportName);
  assert(selected !== undefined, `missing configured export ${moduleName}.${exportName}`);
  return selected;
}

function candidateReport(tempRoot, id, mutateConfig, expectedStatus) {
  const config = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
  mutateConfig(config);
  const configPath = path.join(tempRoot, `${id}-config.json`);
  const surfacePath = path.join(tempRoot, `${id}-surface.json`);
  writeJson(configPath, config);
  const surface = run(SURFACE, [
    "candidate",
    "--config",
    configPath,
    "--next-package-root",
    NEXT_ROOT,
  ]).stdout;
  fs.writeFileSync(surfacePath, surface, "utf8");
  const result = run(
    BINDINGS,
    [
      "candidate",
      "--surface",
      surfacePath,
      "--next-package-root",
      NEXT_ROOT,
      "--format",
      "json",
    ],
    expectedStatus,
  );
  return parseJsonOutput(result, `${id} candidate`);
}

function unsupportedCandidateReport(tempRoot) {
  const packageRoot = path.join(tempRoot, "unsupported-next");
  fs.mkdirSync(packageRoot, { recursive: true });
  writeJson(path.join(packageRoot, "package.json"), { name: "next", version: NEXT_VERSION });
  const declarationText = 'export type ServerRuntime = { [K in "nodejs"]: string };\n';
  const declarationPath = path.join(packageRoot, "unsupported.d.ts");
  fs.writeFileSync(declarationPath, declarationText, "utf8");
  const source = ts.createSourceFile(
    declarationPath,
    declarationText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const node = source.statements[0];
  const normalized = ts
    .createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: true })
    .printNode(ts.EmitHint.Unspecified, node, source)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .trim();
  const declarationHash = sha256({
    syntaxKind: "TypeAliasDeclaration",
    declaredName: "ServerRuntime",
    text: normalized,
  });

  const surface = JSON.parse(fs.readFileSync(CHECKED_SURFACE, "utf8"));
  for (const entrypoint of surface.publicEntrypoints) {
    // The reduced package has no other declaration file, so no other
    // entrypoint resolves, as a candidate surface would record it.
    if (entrypoint.entrypointDeclaration?.package === "next") {
      delete entrypoint.entrypointDeclaration;
    }
    if (entrypoint.module !== "next/types") {
      entrypoint.exports = [];
      continue;
    }
    entrypoint.entrypointDeclaration = { package: "next", path: "unsupported.d.ts" };
    const selected = entrypoint.exports.find((candidate) => candidate.name === "ServerRuntime");
    assert(selected !== undefined, "missing ServerRuntime candidate fixture");
    selected.signatureHash = sha256({
      name: selected.name,
      kind: selected.kind,
      declarations: [declarationHash],
    });
    selected.declarations = [
      {
        package: "next",
        path: "unsupported.d.ts",
        syntaxKind: "TypeAliasDeclaration",
        declaredName: "ServerRuntime",
        declarationHash,
        internal: false,
      },
    ];
    entrypoint.exports = [selected];
  }
  surface.internalSupportingDeclarations = [];
  const withoutHash = { ...surface };
  delete withoutHash.surfaceHash;
  surface.surfaceHash = sha256(withoutHash);
  const surfacePath = path.join(tempRoot, "unsupported-surface.json");
  writeJson(surfacePath, surface);
  const result = run(
    BINDINGS,
    [
      "candidate",
      "--surface",
      surfacePath,
      "--next-package-root",
      packageRoot,
      "--format",
      "json",
    ],
    1,
  );
  return parseJsonOutput(result, "unsupported-construct candidate");
}

function rehashIr(value) {
  const withoutHash = { ...value };
  delete withoutHash.irHash;
  value.irHash = sha256(withoutHash);
  return value;
}

function exportRecord(ir, moduleName, exportName) {
  const selected = ir.exports.find(
    (candidate) => candidate.module === moduleName && candidate.name === exportName,
  );
  assert(selected !== undefined, `candidate IR is missing ${moduleName}.${exportName}`);
  return selected;
}

// Project one side of a reduced Next package fixture into a candidate binding
// IR. In each fixture the bound declarations are byte-identical on both sides,
// and only the types they reference differ.
function fixtureIr(tempRoot, fixtures, side, id, rewrite = (text) => text) {
  const packageRoot = path.join(tempRoot, id, "next");
  fs.cpSync(path.join(fixtures, side), packageRoot, { recursive: true });
  for (const entry of fs.readdirSync(packageRoot, { recursive: true })) {
    const filePath = path.join(packageRoot, entry);
    if (filePath.endsWith(".d.ts")) {
      fs.writeFileSync(filePath, rewrite(fs.readFileSync(filePath, "utf8")), "utf8");
    }
  }
  writeJson(path.join(packageRoot, "package.json"), { name: "next", version: NEXT_VERSION });
  const surfacePath = path.join(tempRoot, `${id}-surface.json`);
  fs.writeFileSync(
    surfacePath,
    run(SURFACE, ["candidate", "--next-package-root", packageRoot]).stdout,
    "utf8",
  );
  const irPath = path.join(tempRoot, `${id}-ir.json`);
  fs.writeFileSync(
    irPath,
    run(BINDINGS, [
      "candidate",
      "--surface",
      surfacePath,
      "--next-package-root",
      packageRoot,
      "--format",
      "ir",
    ]).stdout,
    "utf8",
  );
  return irPath;
}

function prefetchFixtureIr(tempRoot, side, id = side, rewrite = undefined) {
  return fixtureIr(tempRoot, PREFETCH_FIXTURES, side, `prefetch-${id}`, rewrite);
}

// Next adds a `next` field to the global RequestInit in types/global.d.ts,
// which its index.d.ts loads. The Web Request constructor takes RequestInit,
// so the globalThis.Request binding reaches Next's NextFetchRequestConfig.
// Each side of this fixture is a reduced Next package with only that file;
// only NextFetchRequestConfig and the Window augmentation differ.
function assertGlobalAugmentationDrift(tempRoot) {
  const beforePath = fixtureIr(tempRoot, GLOBAL_FIXTURES, "before", "global-before");
  const afterPath = fixtureIr(tempRoot, GLOBAL_FIXTURES, "after", "global-after");
  const before = JSON.parse(fs.readFileSync(beforePath, "utf8"));
  assert.deepEqual(
    before.referencedDeclarations.map((declaration) => [
      declaration.path,
      declaration.syntaxKind,
      declaration.declaredName,
      declaration.referencedBy.map((reference) => `${reference.module}.${reference.export}`),
    ]),
    [
      ["types/global.d.ts", "InterfaceDeclaration", "NextFetchRequestConfig", ["globalThis.Request"]],
      ["types/global.d.ts", "InterfaceDeclaration", "RequestInit", ["globalThis.Request"]],
    ],
    "globalThis.Request must reach Next's global RequestInit augmentation, and nothing else",
  );

  const report = parseJsonOutput(
    run(
      BINDINGS,
      ["drift", "--ir", beforePath, "--candidate", afterPath, "--format", "json"],
      1,
    ),
    "global augmentation drift",
  );
  assert.equal(report.decision.status, "blocked");
  assert.deepEqual(
    report.changes.map((change) => [
      change.classification,
      change.code,
      `${change.module}.${change.export}`,
      change.owner,
      change.fixture,
      change.message.match(/referenced type (\w+)/)?.[1],
    ]),
    [
      [
        "breaking",
        "NXHX-DRIFT-REFERENCED-TYPE-CHANGED",
        "globalThis.Request",
        "nxhx-f34.3.5",
        "tests/next-surface/fixtures.json#p0-web-contracts",
        "NextFetchRequestConfig",
      ],
    ],
    "a change in Next's global RequestInit augmentation was not reported against globalThis.Request",
  );
  assert.match(report.changes[0].message, /next:types\/global\.d\.ts/);
  assert(
    !report.changes.some((change) => change.message.includes("Window")),
    "the Window augmentation, which no reviewed export reaches, must not be reported",
  );
}

// Reproduce the Link and router prefetch change that the signature-only gate
// missed during a Next upgrade (nxhx-s8y.1.86): InternalLinkProps gained
// prefetch values, and PrefetchOptions, reached only through AppRouterInstance,
// replaced its enum kind with a string union.
function assertReferencedPrefetchDrift(tempRoot) {
  const beforePath = prefetchFixtureIr(tempRoot, "before");
  const afterPath = prefetchFixtureIr(tempRoot, "after");
  const before = JSON.parse(fs.readFileSync(beforePath, "utf8"));
  const after = JSON.parse(fs.readFileSync(afterPath, "utf8"));
  for (const [moduleName, exportName] of [
    ["next/link", "LinkProps"],
    ["next/navigation", "useRouter"],
  ]) {
    assert.equal(
      exportRecord(before, moduleName, exportName).signatureHash,
      exportRecord(after, moduleName, exportName).signatureHash,
      `${moduleName}.${exportName} must keep its own signature in the prefetch fixture`,
    );
  }

  // The old gate: the same IRs without the referenced-type graph, which is
  // exactly what the IR recorded before. It sees no drift at all.
  const signatureOnly = (ir, id) => {
    const stripped = structuredClone(ir);
    delete stripped.referencedDeclarations;
    const strippedPath = path.join(tempRoot, `prefetch-${id}-signature-only-ir.json`);
    writeJson(strippedPath, rehashIr(stripped));
    return strippedPath;
  };
  const oldGate = parseJsonOutput(
    run(
      BINDINGS,
      [
        "drift",
        "--ir",
        signatureOnly(before, "before"),
        "--candidate",
        signatureOnly(after, "after"),
        "--format",
        "json",
      ],
      0,
    ),
    "signature-only prefetch drift",
  );
  assert.equal(oldGate.decision.status, "clean", "the signature-only control must stay blind");
  assert.deepEqual(oldGate.changes, []);

  // The new gate fails and names each bound declaration and changed type.
  const newGate = parseJsonOutput(
    run(
      BINDINGS,
      ["drift", "--ir", beforePath, "--candidate", afterPath, "--format", "json"],
      1,
    ),
    "referenced-type prefetch drift",
  );
  assert.equal(newGate.decision.status, "blocked");
  assert.deepEqual(
    newGate.changes.map((change) => [
      change.classification,
      change.code,
      `${change.module}.${change.export}`,
      change.owner,
      change.fixture,
      change.message.match(/referenced type (\w+)/)?.[1],
    ]),
    [
      [
        "breaking",
        "NXHX-DRIFT-REFERENCED-TYPE-CHANGED",
        "next/link.LinkProps",
        "nxhx-f34.3.4",
        "tests/next-surface/fixtures.json#p0-components",
        "InternalLinkProps",
      ],
      [
        "breaking",
        "NXHX-DRIFT-REFERENCED-TYPE-CHANGED",
        "next/navigation.useRouter",
        "nxhx-f34.3.3",
        "tests/next-surface/fixtures.json#p0-navigation",
        "PrefetchKind",
      ],
      [
        "breaking",
        "NXHX-DRIFT-REFERENCED-TYPE-CHANGED",
        "next/navigation.useRouter",
        "nxhx-f34.3.3",
        "tests/next-surface/fixtures.json#p0-navigation",
        "PrefetchOptions",
      ],
    ],
    "referenced prefetch drift was not reported against its bound declarations",
  );
  assert.match(newGate.changes[0].message, /next:client\/link\.d\.ts/);
  assert.match(newGate.changes[1].message, /is no longer reached/);
  assert.match(newGate.changes[2].message, /changed from sha256:[0-9a-f]{64} to sha256:/);
  assert(
    !newGate.changes.some((change) => change.message.includes("AppRouterInstance")),
    "the unchanged AppRouterInstance must not be reported; only the type it reaches changed",
  );

  // Formatting noise is not drift: other indentation, CRLF line endings, and
  // line comments in every file keep every referenced hash.
  const reformattedPath = prefetchFixtureIr(tempRoot, "before", "before-reformatted", (text) =>
    text.replace(/ {4}/g, "\t\t").replace(/\n/g, " // formatting only\r\n"),
  );
  const reformatted = JSON.parse(fs.readFileSync(reformattedPath, "utf8"));
  assert.deepEqual(reformatted.referencedDeclarations, before.referencedDeclarations);
  const formattingOnly = parseJsonOutput(
    run(
      BINDINGS,
      ["drift", "--ir", beforePath, "--candidate", reformattedPath, "--format", "json"],
      0,
    ),
    "formatting-only prefetch drift",
  );
  assert.equal(formattingOnly.decision.status, "clean");
}

const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-next-drift-"));
try {
  const firstOutput = path.join(temporaryRoot, "stable-first");
  const secondOutput = path.join(temporaryRoot, "stable-second");
  run(COMPATIBILITY, ["stable", "--output-dir", firstOutput]);
  run(COMPATIBILITY, ["stable", "--output-dir", secondOutput]);
  for (const suffix of ["-surface.json", ".json", ".md"]) {
    const first = fs.readFileSync(path.join(firstOutput, `next-stable-drift${suffix}`), "utf8");
    const second = fs.readFileSync(path.join(secondOutput, `next-stable-drift${suffix}`), "utf8");
    assert.equal(first, second, `stable ${suffix} report changed across identical runs`);
  }
  assert.equal(
    fs.readFileSync(path.join(firstOutput, "next-stable-drift-surface.json"), "utf8"),
    fs.readFileSync(CHECKED_SURFACE, "utf8"),
    "explicit stable package projection differs from the checked surface",
  );
  const stableReport = JSON.parse(
    fs.readFileSync(path.join(firstOutput, "next-stable-drift.json"), "utf8"),
  );
  assert.equal(stableReport.decision.status, "clean");
  assert.equal(stableReport.decision.exitCode, 0);
  assert.deepEqual(stableReport.changes, []);
  assert.equal(stableReport.baseline.irHash, stableReport.candidate.irHash);

  const unbuiltPackageRoot = path.join(temporaryRoot, "unbuilt-next");
  fs.mkdirSync(unbuiltPackageRoot, { recursive: true });
  writeJson(path.join(unbuiltPackageRoot, "package.json"), {
    name: "next",
    version: JSON.parse(fs.readFileSync(MATRIX, "utf8")).framework.next.upstream.version,
  });
  const unbuiltResult = run(
    COMPATIBILITY,
    ["upstream", "--output-dir", path.join(temporaryRoot, "unbuilt-report")],
    1,
    { NEXTJSHX_NEXT_PACKAGE_DIR: unbuiltPackageRoot },
  );
  assert.match(unbuiltResult.stderr, /has no built dist declarations/);
  assert.match(unbuiltResult.stderr, /NEXTJSHX_NEXT_PACKAGE_DIR/);

  const missingReport = candidateReport(
    temporaryRoot,
    "missing-export",
    (config) => {
      configuredExport(config, "next/og", "ImageResponse").name = "MissingImageResponse";
    },
    1,
  );
  const removed = missingReport.changes.find(
    (change) =>
      change.code === "NXHX-DRIFT-EXPORT-REMOVED" &&
      change.module === "next/og" &&
      change.export === "ImageResponse",
  );
  assert.deepEqual(
    { owner: removed?.owner, fixture: removed?.fixture },
    {
      owner: "nxhx-f34.3.5",
      fixture: "tests/next-surface/fixtures.json#p2-og",
    },
    "removed-export report lost its owning binding or fixture",
  );

  const kindReport = candidateReport(
    temporaryRoot,
    "kind-drift",
    (config) => {
      configuredExport(config, "next/image", "default").kind = "type";
    },
    1,
  );
  const changedKind = kindReport.changes.find(
    (change) =>
      change.code === "NXHX-DRIFT-SIGNATURE-CHANGED" &&
      change.module === "next/image" &&
      change.export === "default",
  );
  assert.deepEqual(
    { owner: changedKind?.owner, fixture: changedKind?.fixture },
    {
      owner: "nxhx-f34.3.4",
      fixture: "tests/next-surface/fixtures.json#p0-components",
    },
    "kind-drift report lost its owning binding or fixture",
  );

  const unsupportedReport = unsupportedCandidateReport(temporaryRoot);
  const unsupported = unsupportedReport.changes.find(
    (change) =>
      change.code === "NXHX-DRIFT-UNSUPPORTED-CONSTRUCT" &&
      change.module === "next/types" &&
      change.export === "ServerRuntime",
  );
  assert.deepEqual(
    {
      classification: unsupported?.classification,
      owner: unsupported?.owner,
      fixture: unsupported?.fixture,
    },
    {
      classification: "unsupported-construct",
      owner: "nxhx-f34.3.3",
      fixture: "tests/next-surface/fixtures.json#p0-core-types",
    },
    "unsupported candidate construct did not produce an actionable classified report",
  );

  const movedIr = JSON.parse(fs.readFileSync(CHECKED_IR, "utf8"));
  const movedExport = movedIr.exports.find(
    (candidate) => candidate.module === "next/navigation" && candidate.name === "redirect",
  );
  assert(movedExport !== undefined, "missing navigation redirect baseline");
  movedExport.declarations[0].path = "dist/compatible-internal-move/redirect.d.ts";
  const withoutHash = { ...movedIr };
  delete withoutHash.irHash;
  movedIr.irHash = sha256(withoutHash);
  const movedPath = path.join(temporaryRoot, "internal-move-ir.json");
  writeJson(movedPath, movedIr);
  const moveResult = run(
    BINDINGS,
    ["drift", "--candidate", movedPath, "--format", "json"],
    0,
  );
  const moveReport = JSON.parse(moveResult.stdout);
  assert.equal(moveReport.decision.status, "compatible");
  assert.equal(moveReport.counts.compatible, 1);
  assert.equal(moveReport.counts.breaking, 0);
  assert.deepEqual(
    moveReport.changes.map((change) => [change.code, change.owner, change.fixture]),
    [
      [
        "NXHX-DRIFT-DECLARATION-MOVED",
        "nxhx-f34.3.3",
        "tests/next-surface/fixtures.json#p0-navigation",
      ],
    ],
    "equivalent internal declaration move was not classified compatibly",
  );

  assertReferencedPrefetchDrift(temporaryRoot);
  assertGlobalAugmentationDrift(temporaryRoot);

  run(SURFACE, ["candidate"], 1);
  run(BINDINGS, ["candidate"], 1);
  console.log(
    "[next-drift] OK: blocking stable report, deterministic package projection, actionable unbuilt-checkout diagnostics, classified removal/kind/unsupported drift, owner/fixture routing, compatible internal moves, referenced-type prefetch drift, and Next's global RequestInit augmentation",
  );
} finally {
  fs.rmSync(temporaryRoot, { recursive: true, force: true });
}
