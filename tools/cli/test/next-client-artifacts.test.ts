import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { decodeClientReferenceManifest } from "../src/client-reference-manifest.js";
import {
  inspectNextClientArtifacts,
  MANIFEST_SHAPE_CODE,
} from "../src/next-client-artifacts.js";
import { NEXT_VERSION } from "../src/toolchain-identities.js";

const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
// Real manifests of one app (a root layout, a page, and one Client Component,
// app/counter.jsx) that Turbopack wrote in `next build`: the JSON form with the
// Next release pinned before this reader, and the compact form with the
// pinned Next release. They name project-relative paths only. The reader
// checks the build's Next identity separately from the manifest form, so both
// fixtures run under the pinned identity.
const MANIFEST_FIXTURES = path.join(
  REPOSITORY_ROOT,
  "tools/cli/test/fixtures/client-reference-manifests",
);

function fixtureManifest(form: "turbopack-json" | "turbopack-compact"): string {
  return readFileSync(
    path.join(MANIFEST_FIXTURES, form, "page_client-reference-manifest.js"),
    "utf8",
  );
}

/**
 * The independent oracle: what Next itself gets when it loads a manifest,
 * which is to run the file. Only this test runs one, and only a reviewed
 * fixture or a string that the test wrote; the CLI never does.
 */
function nextEvaluation(source: string, entry: string): unknown {
  const context = vm.createContext({ process: { env: { NEXT_DEPLOYMENT_ID: "" } } });
  vm.runInContext(source, context, { timeout: 1000 });
  const manifests: unknown = context["__RSC_MANIFEST"];
  assert(typeof manifests === "object" && manifests !== null);
  const evaluated: unknown = Object.getOwnPropertyDescriptor(manifests, entry)?.value;
  // A JSON round trip drops the other realm's prototypes for deepEqual.
  const plain: unknown = JSON.parse(JSON.stringify(evaluated));
  return plain;
}

function decoded(source: string): unknown {
  const result = decodeClientReferenceManifest(source);
  assert.equal(result.status, "decoded", JSON.stringify(result));
  const plain: unknown = JSON.parse(JSON.stringify(result.manifest));
  return plain;
}

function unsupportedDetail(source: string): string {
  const result = decodeClientReferenceManifest(source);
  assert.equal(result.status, "unsupported", `decoded an unknown shape: ${source.slice(0, 120)}`);
  return result.detail;
}

function fixtureRoot(): string {
  return mkdtempSync(path.join(os.tmpdir(), "nextjshx-client-artifacts-"));
}

function write(file: string, value: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, value, "utf8");
}

test("reads only completed compatible Next client-reference evidence", () => {
  const root = fixtureRoot();
  try {
    const unavailable = inspectNextClientArtifacts(root, NEXT_VERSION);
    assert.equal(unavailable.status, "unavailable");
    assert.match(unavailable.reason, /Next production build/);

    write(path.join(root, ".next/BUILD_ID"), "fixture-build\n");
    write(
      path.join(root, ".next/diagnostics/framework.json"),
      `{"name":"Next.js","version":"${NEXT_VERSION}"}\n`,
    );
    write(path.join(root, ".next/static/chunks/shared.js"), "shared");
    write(path.join(root, ".next/static/chunks/leaf.js"), "leaf-client");
    const target = "src/app/_nextjshx/client/abc/Leaf.tsx";
    const projectKey = `[project]/tmp/${path.basename(root)}/${target}`;
    const manifest = {
      moduleLoading: { prefix: "", crossOrigin: null },
      clientModules: {
        [projectKey]: {
          id: 1,
          name: "*",
          chunks: [
            "/_next/static/chunks/shared.js",
            "/_next/static/chunks/leaf.js",
          ],
          async: false,
        },
        [`${projectKey} <module evaluation>`]: {
          id: 1,
          name: "*",
          chunks: ["/_next/static/chunks/shared.js"],
          async: false,
        },
      },
    };
    write(
      path.join(root, ".next/server/app/leaf/page_client-reference-manifest.js"),
      "globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n" +
        `globalThis.__RSC_MANIFEST["/leaf/page"] = ${JSON.stringify(manifest)};\n`,
    );

    const evidence = inspectNextClientArtifacts(root, NEXT_VERSION);
    assert.equal(evidence.status, "available");
    const artifact = evidence.artifacts.get(target);
    assert(artifact !== undefined);
    assert.deepEqual(artifact.chunks, [
      ".next/static/chunks/leaf.js",
      ".next/static/chunks/shared.js",
    ]);
    assert.equal(artifact.bytes, Buffer.byteLength("leaf-clientshared"));
    assert.deepEqual(artifact.manifests, [
      ".next/server/app/leaf/page_client-reference-manifest.js",
    ]);

    const newerSource = path.join(root, "haxe/Leaf.hx");
    write(newerSource, "class Leaf {}\n");
    const future = new Date(Date.now() + 5_000);
    utimesSync(newerSource, future, future);
    const stale = inspectNextClientArtifacts(root, NEXT_VERSION, {
      freshnessInputs: [newerSource],
    });
    assert.equal(stale.status, "unavailable");
    assert.match(stale.reason, /changed after the completed Next build/);

    const incompatible = inspectNextClientArtifacts(root, "16.3.0");
    assert.equal(incompatible.status, "unavailable");
    assert.match(incompatible.reason, /configured Next 16\.3\.0/);

    if (process.platform !== "win32") {
      const chunkFile = path.join(root, ".next/static/chunks/leaf.js");
      const outside = path.join(root, "outside.js");
      write(outside, "outside");
      rmSync(chunkFile);
      symlinkSync(outside, chunkFile);
      assert.equal(
        inspectNextClientArtifacts(root, NEXT_VERSION).artifacts.has(target),
        false,
        "a symlinked chunk is not trusted as build evidence",
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("never executes client-reference manifest JavaScript", () => {
  const root = fixtureRoot();
  try {
    write(path.join(root, ".next/BUILD_ID"), "fixture-build\n");
    write(
      path.join(root, ".next/diagnostics/framework.json"),
      `{"name":"Next.js","version":"${NEXT_VERSION}"}\n`,
    );
    write(
      path.join(root, ".next/server/app/page_client-reference-manifest.js"),
      "globalThis.__NEXTJSHX_TEST_EXECUTED = true;\n",
    );
    const evidence = inspectNextClientArtifacts(root, NEXT_VERSION);
    // An unknown shape fails closed with the coded reason, and nothing ran.
    assert.equal(evidence.status, "unavailable");
    assert.equal(evidence.artifacts.size, 0);
    assert.equal(MANIFEST_SHAPE_CODE, "NXHX-BOUNDARY-MANIFEST-0006");
    assert.match(
      evidence.reason,
      /^NXHX-BOUNDARY-MANIFEST-0006: \.next\/server\/app\/page_client-reference-manifest\.js is not a client-reference manifest shape that this NextJsHx release reads \(line 1: expected /,
    );
    assert.equal(
      Object.hasOwn(globalThis, "__NEXTJSHX_TEST_EXECUTED"),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reads the real JSON and compact Turbopack manifests of the same app", () => {
  const nextVersion = NEXT_VERSION;
  for (const form of ["turbopack-json", "turbopack-compact"] as const) {
    const root = fixtureRoot();
    try {
      write(path.join(root, ".next/BUILD_ID"), "fixture-build\n");
      write(
        path.join(root, ".next/diagnostics/framework.json"),
        `{"name":"Next.js","version":"${nextVersion}"}\n`,
      );
      const source = fixtureManifest(form);
      write(path.join(root, ".next/server/app/page_client-reference-manifest.js"), source);
      // The chunk files that the oracle lists for the Client Component.
      const oracle = nextEvaluation(source, "/page");
      assert(typeof oracle === "object" && oracle !== null);
      const counter: unknown = Object.getOwnPropertyDescriptor(
        Object.getOwnPropertyDescriptor(oracle, "clientModules")?.value,
        "[project]/app/counter.jsx",
      )?.value;
      assert(typeof counter === "object" && counter !== null);
      const chunks: unknown = Object.getOwnPropertyDescriptor(counter, "chunks")?.value;
      assert(Array.isArray(chunks) && chunks.length === 2, `${form}: ${JSON.stringify(counter)}`);
      let expectedBytes = 0;
      const expectedChunks: string[] = [];
      for (const [index, chunk] of chunks.entries()) {
        assert(typeof chunk === "string" && chunk.startsWith("/_next/static/chunks/"));
        const relative = `.next/${chunk.slice("/_next/".length)}`;
        const body = `chunk-${index}-${"x".repeat(index * 7)}`;
        write(path.join(root, relative), body);
        expectedBytes += Buffer.byteLength(body);
        expectedChunks.push(relative);
      }

      const evidence = inspectNextClientArtifacts(root, nextVersion);
      assert.equal(evidence.status, "available", `${form}: ${evidence.reason}`);
      const artifact = evidence.artifacts.get("app/counter.jsx");
      assert(artifact !== undefined, `${form}: the Client Component has no evidence`);
      assert.deepEqual(artifact.chunks, [...expectedChunks].sort());
      assert.equal(artifact.bytes, expectedBytes);
      assert.deepEqual(artifact.manifests, [".next/server/app/page_client-reference-manifest.js"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("decodes each real manifest to what Next gets when it loads the file", () => {
  for (const form of ["turbopack-json", "turbopack-compact"] as const) {
    const source = fixtureManifest(form);
    const result = decodeClientReferenceManifest(source);
    assert.equal(result.status, "decoded");
    assert.equal(result.form, form);
    assert.equal(result.entry, "/page");
    assert.deepEqual(decoded(source), nextEvaluation(source, "/page"), form);
  }
  // Both forms describe the same app: the same modules and module ids.
  const ids = (form: "turbopack-json" | "turbopack-compact"): unknown => {
    const result = decodeClientReferenceManifest(fixtureManifest(form));
    assert.equal(result.status, "decoded");
    const modules = result.manifest.clientModules;
    assert(typeof modules === "object" && modules !== null && !Array.isArray(modules));
    return Object.entries(modules).map(([key, value]) => {
      const id: unknown =
        typeof value === "object" && value !== null
          ? Object.getOwnPropertyDescriptor(value, "id")?.value
          : null;
      return [key, id];
    });
  };
  assert.deepEqual(ids("turbopack-compact"), ids("turbopack-json"));
});

// Every construct of the compact form, from the cases of Next's own encoder
// tests (crates/next-core/src/next_manifests/chunk_tables.rs): prefixes, runs,
// merged chunks, CSS entries, string ids, async entries, `n` nodes, and the
// run-time deployment-id suffix.
const RUNS =
  "const r = (...a) => { const parts = []; for (let i = 0; i < a.length; i += 2) parts.push(s.slice(a[i], a[i] + a[i + 1])); return parts.length === 1 ? parts[0] : [].concat(...parts); };";
const FACTORIES =
  'const e = (id, chunks, async = false) => ({ id, name: "*", chunks, async }), n = (id, chunks, async) => ({ "*": e(id, chunks, async) });';
const DEPLOYMENT_ID = [
  "const q = `?dpl=${process.env.NEXT_DEPLOYMENT_ID}`, d = new Map();",
  "for (const v of Object.values(m.clientModules)) { let c = d.get(v.chunks); if (!c) d.set(v.chunks, c = v.chunks.map((x) => typeof x === 'string' ? x + q : [x[0] + q, x[1], x[2]])); v.chunks = c; }",
];
const strings = Array.from({ length: 20 }, (_, index) => `p0+"${index}.js"`).join(",");
function compactSource(deploymentId: boolean): string {
  return [
    "(() => {",
    'const p0 = "/_next/static/chunks/", p1 = "static/css/";',
    `const s = [${strings},"m.js",p1+"a.css","body{}"];`,
    RUNS,
    "const l = [r(0,20),[s[1],s[0]]];",
    FACTORIES,
    'const m = {"moduleLoading":{"prefix":"","crossOrigin":"anonymous"},"clientModules":{"[project]/app/a.tsx":e(7,l[0]),"[project]/app/b.tsx":e("b-id",[s[1],[s[20],[s[0]],[42]]],!0),"[project]/app/c.tsx":e(9,r(0,2,5,1))},"ssrModuleMapping":{"7":n(70,l[1]),"9":{"default":e(90,[]),"*":e(91,l[1])}},"edgeSSRModuleMapping":{},"rscModuleMapping":{},"edgeRscModuleMapping":{},"entryCSSFiles":{"[project]/app/layout":[{"path":s[21],"inlined":false},{"path":s[21],"inlined":true,"content":s[22]}]},"entryJSFiles":{"[project]/app/layout":l[1]}};',
    ...(deploymentId ? DEPLOYMENT_ID : []),
    '(globalThis.__RSC_MANIFEST ??= {})["/a/page"] = m;',
    "})();",
    "",
  ].join("\n");
}
const COMPACT_ALL = compactSource(true);

test("decodes every compact-form construct as Next evaluates it", () => {
  const plain = compactSource(false);
  assert.deepEqual(decoded(plain), nextEvaluation(plain, "/a/page"));
  const result = decodeClientReferenceManifest(COMPACT_ALL);
  assert.equal(result.status, "decoded");
  assert.equal(result.entry, "/a/page");
  // The deployment-id suffix only rewrites chunk URLs when Next runs the file,
  // so the decoded data, which names the static chunk files, is the same.
  assert.deepEqual(decoded(COMPACT_ALL), decoded(plain));
  assert.doesNotMatch(JSON.stringify(result.manifest), /dpl=/);
});

test("fails closed on any shape outside the known templates", () => {
  const compact = fixtureManifest("turbopack-compact");
  const json = fixtureManifest("turbopack-json");
  const lines = compact.split("\n");
  const factoriesLine = lines.indexOf(FACTORIES);
  const manifestLine = lines.findIndex((line) => line.startsWith("const m = "));
  assert(factoriesLine > 0 && manifestLine > factoriesLine);
  const withLine = (index: number, line: string): string =>
    [...lines.slice(0, index), line, ...lines.slice(index)].join("\n");
  const replaced = (from: string, to: string): string => {
    assert(compact.includes(from), `fixture lost ${from}`);
    return compact.replace(from, to);
  };
  const cases: readonly [string, string, RegExp][] = [
    ["an extra statement", withLine(manifestLine + 1, "globalThis.executed = true;"), /expected "\(globalThis\.__RSC_MANIFEST \?\?= \{\}\)\["/],
    ["an unknown helper call", replaced("e(39756,l[0])", "f(39756,l[0])"), /expected a JSON value, s\[i\], l\[i\], r\(\.\.\.\), e\(\.\.\.\), or n\(\.\.\.\)/],
    ["a host object", replaced("e(39756,l[0])", "process.env"), /expected a JSON value, s\[i\]/],
    ["a list index outside the table", replaced("e(39756,l[0])", "e(39756,l[99])"), /an index below 4 for l/],
    ["a string index outside the table", replaced("const l = [[s[0]]", "const l = [[s[80]]"), /an index below 8 for s/],
    ["a list that refers to the list table", replaced("const l = [[s[0]]", "const l = [l[0]"), /an index below 0 for l/],
    ["a factory call in a table", replaced("const l = [[s[0]]", "const l = [e(1,[])"), /expected a JSON value, s\[i\], l\[i\], or r\(\.\.\.\)/],
    ["one changed byte in a factory", replaced(FACTORIES, FACTORIES.replace("async = false", "async = true")), /expected "const e = /],
    ["whitespace inside an expression", replaced("e(39756,l[0])", "e(39756, l[0])"), /expected a JSON value/],
    ["a template literal", replaced('"[project]/node_modules/next/dist/esm/client/components/layout-router.js"', "`x`"), /expected a JSON string/],
    ["code after the wrapper", `${compact}globalThis.executed = true;\n`, /expected the end of the file/],
    ["a missing wrapper end", compact.replace("})();\n", ""), /expected "\}\)\(\);"/],
    ["an extra line in the JSON form", `${json.trimEnd()}\nglobalThis.executed = true;\n`, /the JSON form has 2 lines, found 3/],
    ["a table reference in the JSON form", json.replace('"chunks":["', '"chunks":[s[0],"'), /expected a JSON value/],
    ["the webpack form", 'globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST["/page"]={"clientModules":{}};\n', /line 1: expected /],
  ];
  for (const [label, source, detail] of cases) {
    assert.match(unsupportedDetail(source), detail, label);
  }
  assert.equal(Object.hasOwn(globalThis, "executed"), false);
});

test("keeps a __proto__ key as data", () => {
  const source = COMPACT_ALL.replace('"edgeSSRModuleMapping":{}', '"edgeSSRModuleMapping":{"__proto__":{"polluted":true}}');
  const result = decodeClientReferenceManifest(source);
  assert.equal(result.status, "decoded");
  const mapping = result.manifest.edgeSSRModuleMapping;
  assert(typeof mapping === "object" && mapping !== null && !Array.isArray(mapping));
  assert.equal(Object.hasOwn(mapping, "__proto__"), true);
  assert.equal(Object.getPrototypeOf(mapping), Object.prototype);
  assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);
});
