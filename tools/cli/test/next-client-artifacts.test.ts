import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import {
  decodeClientReferenceManifest,
  MANIFEST_DECODING_LIMITS,
} from "../src/client-reference-manifest.js";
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
function nextEvaluation(source: string, entry: string, deploymentId = ""): unknown {
  const context = vm.createContext({ process: { env: { NEXT_DEPLOYMENT_ID: deploymentId } } });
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
});

/**
 * Next's run of the deployment-id lines appends `?dpl=<id>` to each client
 * chunk URL, the URL of a merged chunk included. The decoder names the static
 * chunk files, so the oracle is Next's result with exactly that suffix taken
 * off; the check that every URL had the suffix proves that the lines ran.
 */
function withoutDeploymentId(evaluated: unknown, id: string): unknown {
  const suffix = `?dpl=${id}`;
  const strip = (url: unknown): unknown => {
    assert(typeof url === "string" && url.endsWith(suffix), `no ${suffix}: ${JSON.stringify(url)}`);
    return url.slice(0, -suffix.length);
  };
  assert(typeof evaluated === "object" && evaluated !== null);
  const copy: unknown = JSON.parse(JSON.stringify(evaluated));
  assert(typeof copy === "object" && copy !== null);
  const modules: unknown = Object.getOwnPropertyDescriptor(copy, "clientModules")?.value;
  assert(typeof modules === "object" && modules !== null);
  for (const entry of Object.values(modules)) {
    assert(typeof entry === "object" && entry !== null);
    const chunks: unknown = Object.getOwnPropertyDescriptor(entry, "chunks")?.value;
    assert(Array.isArray(chunks));
    Object.defineProperty(entry, "chunks", {
      value: chunks.map((chunk: unknown) =>
        Array.isArray(chunk) ? [strip(chunk[0]), chunk[1], chunk[2]] : strip(chunk),
      ),
      enumerable: true,
    });
  }
  return copy;
}

test("decodes the deployment-id variant as Next evaluates it, without the run-time suffix", () => {
  const id = "deployment-7";
  const oracle = withoutDeploymentId(nextEvaluation(COMPACT_ALL, "/a/page", id), id);
  assert.deepEqual(decoded(COMPACT_ALL), oracle);
  assert.deepEqual(decoded(COMPACT_ALL), decoded(compactSource(false)));
});

test("refuses r(...) without its declaration line, where Next throws", () => {
  const source = compactSource(false).replace(`${RUNS}\n`, "");
  assert.throws(() => nextEvaluation(source, "/a/page"), /r is not defined/);
  assert.match(unsupportedDetail(source), /expected a JSON value, s\[i\], or l\[i\]/);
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
    ["an unknown helper call", replaced("e(39756,l[0])", "f(39756,l[0])"), /expected a JSON value, s\[i\], l\[i\], e\(\.\.\.\), or n\(\.\.\.\)/],
    ["r(...) without its declaration line", replaced("e(39756,l[0])", "e(39756,r(0,1))"), /expected a JSON value, s\[i\], l\[i\], e\(\.\.\.\), or n\(\.\.\.\)/],
    ["a host object", replaced("e(39756,l[0])", "process.env"), /expected a JSON value, s\[i\]/],
    ["a list index outside the table", replaced("e(39756,l[0])", "e(39756,l[99])"), /an index below 4 for l/],
    ["a string index outside the table", replaced("const l = [[s[0]]", "const l = [[s[80]]"), /an index below 8 for s/],
    ["a list that refers to the list table", replaced("const l = [[s[0]]", "const l = [l[0]"), /an index below 0 for l/],
    ["a factory call in a table", replaced("const l = [[s[0]]", "const l = [e(1,[])"), /expected a JSON value, s\[i\], or l\[i\]/],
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

test("refuses a __proto__ key, which sets the prototype in Next's object literal", () => {
  for (const source of [
    compactSource(false).replace('"edgeSSRModuleMapping":{}', '"edgeSSRModuleMapping":{"__proto__":{"polluted":true}}'),
    fixtureManifest("turbopack-json").replace('{"moduleLoading"', '{"__proto__":{"polluted":true},"moduleLoading"'),
  ]) {
    assert.match(unsupportedDetail(source), /expected an object key other than "__proto__"/);
  }
  // The oracle shows the divergence: Next makes it the prototype, not data.
  const evaluated: unknown = vm.runInNewContext('({"__proto__":{"polluted":true}})');
  assert(typeof evaluated === "object" && evaluated !== null);
  assert.equal(Object.hasOwn(evaluated, "__proto__"), false);
  assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);
});

/** A compact manifest with `count` strings in `s` and the given `m` object. */
function tableSource(count: number, manifest: string, runs = true): string {
  return [
    "(() => {",
    `const s = [${Array.from({ length: count }, (_, index) => `"${index}.js"`).join(",")}];`,
    ...(runs ? [RUNS] : []),
    FACTORIES,
    `const m = ${manifest};`,
    '(globalThis.__RSC_MANIFEST ??= {})["/page"] = m;',
    "})();",
    "",
  ].join("\n");
}

test("decodes a long run without overflowing the call stack", () => {
  // A spread of 130,000 strings into push() threw a RangeError (review of 4e35d4e).
  const count = 130_000;
  const result = decodeClientReferenceManifest(tableSource(count, `{"clientModules":{"a":e(1,r(0,${count}))}}`));
  assert.equal(result.status, "decoded");
  const modules = result.manifest.clientModules;
  assert(typeof modules === "object" && modules !== null);
  const moduleA: unknown = Object.getOwnPropertyDescriptor(modules, "a")?.value;
  assert(typeof moduleA === "object" && moduleA !== null);
  const chunks: unknown = Object.getOwnPropertyDescriptor(moduleA, "chunks")?.value;
  assert(Array.isArray(chunks) && chunks.length === count && chunks[count - 1] === `${count - 1}.js`);
});

test("fails closed when the decoded manifest would exceed its bounds", () => {
  // Repeated runs: 60,000 runs of 100,000 strings would be 6e9 values.
  const amplified = tableSource(100_000, `{"clientModules":{"a":e(1,r(${Array.from({ length: 60_000 }, () => "0,100000").join(",")}))}}`);
  assert.match(
    unsupportedDetail(amplified),
    new RegExp(`expected at most ${MANIFEST_DECODING_LIMITS.maxValues} decoded values`),
  );

  // A shared list costs its size at each reference, so many small references add up.
  const limits = { ...MANIFEST_DECODING_LIMITS, maxValues: 2_000 };
  const shared = (references: number): string =>
    [
      "(() => {",
      `const s = [${Array.from({ length: 100 }, (_, index) => `"${index}.js"`).join(",")}];`,
      `const l = [[${Array.from({ length: 100 }, (_, index) => `s[${index}]`).join(",")}],[]];`,
      FACTORIES,
      `const m = {"clientModules":{${Array.from({ length: references }, (_, index) => `"m${index}":e(${index},l[0])`).join(",")}},"x":l[1]};`,
      '(globalThis.__RSC_MANIFEST ??= {})["/page"] = m;',
      "})();",
      "",
    ].join("\n");
  assert.equal(decodeClientReferenceManifest(shared(10), limits).status, "decoded");
  const many = decodeClientReferenceManifest(shared(30), limits);
  assert.equal(many.status, "unsupported");
  assert.match(many.detail, /expected at most 2000 decoded values/);

  // Nesting deeper than maxDepth fails; a manifest just inside it decodes as Next evaluates it.
  const nested = (depth: number): string =>
    tableSource(1, `{"clientModules":{},"x":${"[".repeat(depth)}${"]".repeat(depth)}}`, false);
  const inside = nested(MANIFEST_DECODING_LIMITS.maxDepth - 1);
  assert.deepEqual(decoded(inside), nextEvaluation(inside, "/page"));
  assert.match(
    unsupportedDetail(nested(MANIFEST_DECODING_LIMITS.maxDepth + 1)),
    new RegExp(`expected an expression at most ${MANIFEST_DECODING_LIMITS.maxDepth} levels deep`),
  );

  // A source longer than maxSourceLength is refused before it is parsed.
  const short = { ...MANIFEST_DECODING_LIMITS, maxSourceLength: 100 };
  const tooLong = decodeClientReferenceManifest(compactSource(false), short);
  assert.equal(tooLong.status, "unsupported");
  assert.match(tooLong.detail, /^the file is longer than 100 characters$/);
});

test("reports an oversized or amplified manifest with the coded reason instead of failing", () => {
  const root = fixtureRoot();
  try {
    write(path.join(root, ".next/BUILD_ID"), "fixture-build\n");
    write(
      path.join(root, ".next/diagnostics/framework.json"),
      `{"name":"Next.js","version":"${NEXT_VERSION}"}\n`,
    );
    const manifest = path.join(root, ".next/server/app/page_client-reference-manifest.js");
    write(manifest, tableSource(100_000, `{"clientModules":{"a":e(1,r(${Array.from({ length: 60_000 }, () => "0,100000").join(",")}))}}`));
    const amplified = inspectNextClientArtifacts(root, NEXT_VERSION);
    assert.equal(amplified.status, "unavailable");
    assert.match(amplified.reason, /^NXHX-BOUNDARY-MANIFEST-0006: .* \(line 5, column \d+: expected at most 2000000 decoded values/);

    // A sparse file larger than the bound: its size is checked before any read.
    write(manifest, "");
    truncateSync(manifest, MANIFEST_DECODING_LIMITS.maxSourceLength + 1);
    const oversized = inspectNextClientArtifacts(root, NEXT_VERSION);
    assert.equal(oversized.status, "unavailable");
    assert.match(oversized.reason, new RegExp(`^NXHX-BOUNDARY-MANIFEST-0006: .* \\(the file is larger than ${MANIFEST_DECODING_LIMITS.maxSourceLength} bytes\\)`));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** A compact manifest whose strings share one prefix of `prefixLength` characters. */
function prefixSource(prefixLength: number, count: number): string {
  return [
    "(() => {",
    `const p0 = "/_next/static/${"a".repeat(prefixLength)}/";`,
    `const s = [${Array.from({ length: count }, (_, index) => `p0+"${index}.js"`).join(",")}];`,
    RUNS,
    FACTORIES,
    `const m = {"clientModules":{"[project]/app/x.tsx":e(1,r(0,${count}))}};`,
    '(globalThis.__RSC_MANIFEST ??= {})["/page"] = m;',
    "})();",
    "",
  ].join("\n");
}

test("bounds the decoded string characters, prefixes joined, before the strings are built", () => {
  // Review of 8ef89c6: a 1 MB prefix joined into 6,000 strings is 6e9
  // characters from a 1 MB file, and splitting each chunk path aborted Node.
  const joined = prefixSource(1_000_000, 6_000);
  assert(joined.length < 1_100_000);
  assert.match(
    unsupportedDetail(joined),
    new RegExp(`line 3, column \\d+: expected at most ${MANIFEST_DECODING_LIMITS.maxCharacters} decoded string characters`),
  );

  // Each reference to a shared list costs its characters again, as in a JSON copy.
  const limits = { ...MANIFEST_DECODING_LIMITS, maxCharacters: 10_000 };
  const shared = (references: number): string =>
    [
      "(() => {",
      `const s = [${Array.from({ length: 10 }, (_, index) => `"${String(index).padStart(100, "x")}"`).join(",")}];`,
      `const l = [[${Array.from({ length: 10 }, (_, index) => `s[${index}]`).join(",")}],[]];`,
      FACTORIES,
      `const m = {"clientModules":{${Array.from({ length: references }, (_, index) => `"m${index}":e(${index},l[0])`).join(",")}},"x":l[1]};`,
      '(globalThis.__RSC_MANIFEST ??= {})["/page"] = m;',
      "})();",
      "",
    ].join("\n");
  assert.equal(decodeClientReferenceManifest(shared(5), limits).status, "decoded");
  const many = decodeClientReferenceManifest(shared(9), limits);
  assert.equal(many.status, "unsupported");
  assert.match(many.detail, /expected at most 10000 decoded string characters/);

  // Within the bounds, a long prefix decodes as Next evaluates it.
  const fits = prefixSource(1_000, 20);
  assert.deepEqual(decoded(fits), nextEvaluation(fits, "/page"));
});

test("reports the prefix amplification through the CLI reader, and checks chunk path segments", () => {
  const root = fixtureRoot();
  try {
    write(path.join(root, ".next/BUILD_ID"), "fixture-build\n");
    write(
      path.join(root, ".next/diagnostics/framework.json"),
      `{"name":"Next.js","version":"${NEXT_VERSION}"}\n`,
    );
    const manifest = path.join(root, ".next/server/app/page_client-reference-manifest.js");
    write(manifest, prefixSource(1_000_000, 6_000));
    const amplified = inspectNextClientArtifacts(root, NEXT_VERSION);
    assert.equal(amplified.status, "unavailable");
    assert.match(amplified.reason, /^NXHX-BOUNDARY-MANIFEST-0006: .* decoded string characters/);

    // A `..` segment drops the module; `..` inside a file name is not a segment.
    write(path.join(root, ".next/static/chunks/a..b.js"), "ab");
    write(
      manifest,
      [
        "(() => {",
        'const s = ["/_next/static/chunks/a..b.js","/_next/static/../x.js"];',
        FACTORIES,
        'const m = {"clientModules":{"[project]/app/kept.tsx":e(1,[s[0]]),"[project]/app/dropped.tsx":e(2,[s[1]])}};',
        '(globalThis.__RSC_MANIFEST ??= {})["/page"] = m;',
        "})();",
        "",
      ].join("\n"),
    );
    const evidence = inspectNextClientArtifacts(root, NEXT_VERSION);
    assert.equal(evidence.status, "available", evidence.reason);
    assert.deepEqual([...evidence.artifacts.keys()], ["app/kept.tsx"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
