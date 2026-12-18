import assert from "node:assert/strict";
import {
  cpSync,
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
// The real manifest of one app (a root layout, a page, and one Client
// Component, app/counter.jsx) that Turbopack wrote in `next build` with the
// pinned Next release. It names project-relative paths only.
const MANIFEST_FIXTURE = path.join(
  REPOSITORY_ROOT,
  "tools/cli/test/fixtures/client-reference-manifests/turbopack-compact/page_client-reference-manifest.js",
);

function fixtureManifest(): string {
  return readFileSync(MANIFEST_FIXTURE, "utf8");
}

// The real manifest of a page (app/b/page.jsx) with two Client Components,
// app/toggle.jsx and app/counter.jsx, that other pages of the app also use.
// Turbopack wrote it in `next build` with the pinned Next release and
// `experimental.turbopackChunking.generateComponentChunks`, so the chunk that
// merges the two components is a merged chunk [url, paths, sizes]. It names
// project-relative paths only.
const COMPONENT_CHUNKS_FIXTURE = path.join(
  REPOSITORY_ROOT,
  "tools/cli/test/fixtures/client-reference-manifests/turbopack-component-chunks/page_client-reference-manifest.js",
);

// The real manifests of two pages of one app. /a/page uses app/counter.jsx,
// and /b/page uses app/counter.jsx and app/toggle.jsx. Turbopack wrote them in
// `next build` with the pinned Next release, once with
// `experimental.turbopackChunking.generateComponentChunks` (component-chunks)
// and once without it (default). With component chunks, /a/page lists the
// counter's own chunk, and /b/page lists a merged chunk that holds the code of
// the counter and the toggle. They name project-relative paths only.
const SHARED_COMPONENTS_FIXTURES = path.join(
  REPOSITORY_ROOT,
  "tools/cli/test/fixtures/client-reference-manifests/turbopack-shared-components",
);
// The browser chunks of those builds, with their sizes in bytes: the shared
// runtime chunk, the counter's own chunk, the chunk that holds the counter and
// the toggle, and the toggle's own chunk.
const SHARED_COMPONENT_CHUNK_SIZES: ReadonlyMap<string, number> = new Map([
  ["static/chunks/12zzghlqdi8c5.js", 13_756],
  ["static/chunks/1idgksxtenno9.js", 9_994],
  ["static/chunks/0g1nd2qyik-xt.js", 19_870],
  ["static/chunks/39oxlxlio6m3v.js", 9_993],
]);

// The fixed helper lines of the compact form, byte for byte as Next writes them.
const RUNS =
  "const r = (...a) => { const parts = []; for (let i = 0; i < a.length; i += 2) parts.push(s.slice(a[i], a[i] + a[i + 1])); return parts.length === 1 ? parts[0] : [].concat(...parts); };";
const FACTORIES =
  'const e = (id, chunks, async = false) => ({ id, name: "*", chunks, async }), n = (id, chunks, async) => ({ "*": e(id, chunks, async) });';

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

/** The files that mark a completed build of the configured Next release. */
function completedBuild(root: string): void {
  write(path.join(root, ".next/BUILD_ID"), "fixture-build\n");
  write(
    path.join(root, ".next/diagnostics/framework.json"),
    `{"name":"Next.js","version":"${NEXT_VERSION}"}\n`,
  );
}

/** The chunk list of one client module in what Next got from the file. */
function oracleChunks(evaluated: unknown, moduleKey: string): readonly unknown[] {
  assert(typeof evaluated === "object" && evaluated !== null);
  const modules: unknown = Object.getOwnPropertyDescriptor(evaluated, "clientModules")?.value;
  assert(typeof modules === "object" && modules !== null);
  const entry: unknown = Object.getOwnPropertyDescriptor(modules, moduleKey)?.value;
  assert(typeof entry === "object" && entry !== null, `no ${moduleKey}`);
  const chunks: unknown = Object.getOwnPropertyDescriptor(entry, "chunks")?.value;
  assert(Array.isArray(chunks), JSON.stringify(entry));
  return chunks;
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
    write(
      path.join(root, ".next/server/app/leaf/page_client-reference-manifest.js"),
      [
        "(() => {",
        'const p0 = "/_next/static/chunks/";',
        'const s = [p0+"shared.js",p0+"leaf.js"];',
        FACTORIES,
        `const m = {"moduleLoading":{"prefix":""},"clientModules":{${JSON.stringify(projectKey)}:e(1,[s[0],s[1]]),${JSON.stringify(`${projectKey} <module evaluation>`)}:e(1,[s[0]])}};`,
        '(globalThis.__RSC_MANIFEST ??= {})["/leaf/page"] = m;',
        "})();",
        "",
      ].join("\n"),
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

    if (process.platform !== "win32") {
      // The report names a link by its path from the project. It names no
      // folder outside the workspace, because that path can hold private
      // names of this machine.
      const workspace = path.join(root, "workspace");
      const project = path.join(workspace, "apps/site");
      const linkReason = (link: string): string => {
        mkdirSync(path.dirname(link), { recursive: true });
        symlinkSync(newerSource, link);
        return inspectNextClientArtifacts(project, NEXT_VERSION, {
          freshnessInputs: [link],
          workspaceRoot: workspace,
        }).reason;
      };
      cpSync(path.join(root, ".next"), path.join(project, ".next"), {
        recursive: true,
      });
      assert.match(
        linkReason(path.join(project, "haxe/Leaf.hx")),
        /the input haxe\/Leaf\.hx is a symbolic link/,
      );
      assert.match(
        linkReason(path.join(workspace, "haxe_libraries/sample.hxml")),
        /the input \.\.\/\.\.\/haxe_libraries\/sample\.hxml is a symbolic link/,
      );
      const outside = linkReason(path.join(root, "private-name/library"));
      assert.match(outside, /an input outside the workspace is a symbolic link/);
      assert.doesNotMatch(outside, /private-name/);
    }

    const incompatible = inspectNextClientArtifacts(root, "16.3.0");
    assert.equal(incompatible.status, "unavailable");
    assert.match(incompatible.reason, /configured Next 16\.3\.0/);

    if (process.platform !== "win32") {
      const chunkFile = path.join(root, ".next/static/chunks/leaf.js");
      const outside = path.join(root, "outside.js");
      write(outside, "outside");
      rmSync(chunkFile);
      symlinkSync(outside, chunkFile);
      const symlinked = inspectNextClientArtifacts(root, NEXT_VERSION);
      assert.equal(
        symlinked.artifacts.has(target),
        false,
        "a symlinked chunk is not trusted as build evidence",
      );
      assert.match(
        symlinked.unmeasured.get(target) ?? "",
        /^NXHX-BOUNDARY-CHUNKS-0007: .*: its chunk \.next\/static\/chunks\/leaf\.js is not a regular file inside \.next\./,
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

test("reads the real Turbopack manifest of the pinned Next release", () => {
  const root = fixtureRoot();
  try {
    write(path.join(root, ".next/BUILD_ID"), "fixture-build\n");
    write(
      path.join(root, ".next/diagnostics/framework.json"),
      `{"name":"Next.js","version":"${NEXT_VERSION}"}\n`,
    );
    const source = fixtureManifest();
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
    assert(Array.isArray(chunks) && chunks.length === 2, JSON.stringify(counter));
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

    const evidence = inspectNextClientArtifacts(root, NEXT_VERSION);
    assert.equal(evidence.status, "available", evidence.reason);
    const artifact = evidence.artifacts.get("app/counter.jsx");
    assert(artifact !== undefined, "the Client Component has no evidence");
    assert.deepEqual(artifact.chunks, [...expectedChunks].sort());
    assert.equal(artifact.bytes, expectedBytes);
    assert.deepEqual(artifact.manifests, [".next/server/app/page_client-reference-manifest.js"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("decodes the real manifest to what Next gets when it loads the file", () => {
  const source = fixtureManifest();
  const result = decodeClientReferenceManifest(source);
  assert.equal(result.status, "decoded");
  assert.equal(result.entry, "/page");
  assert.deepEqual(decoded(source), nextEvaluation(source, "/page"));

  const merged = readFileSync(COMPONENT_CHUNKS_FIXTURE, "utf8");
  assert.deepEqual(decoded(merged), nextEvaluation(merged, "/b/page"));

  for (const build of ["component-chunks", "default"]) {
    for (const page of ["a", "b"]) {
      const source = readFileSync(path.join(SHARED_COMPONENTS_FIXTURES, build, page, "page_client-reference-manifest.js"), "utf8");
      assert.deepEqual(decoded(source), nextEvaluation(source, `/${page}/page`), `${build}/${page}`);
    }
  }
});

test("measures a merged chunk of a real manifest by its URL, the whole chunk", () => {
  // Review of 4e35d4e: a module with a merged chunk was left out of the
  // evidence without a reason, and the report said the build did not expose it.
  const root = fixtureRoot();
  try {
    completedBuild(root);
    const source = readFileSync(COMPONENT_CHUNKS_FIXTURE, "utf8");
    write(path.join(root, ".next/server/app/b/page_client-reference-manifest.js"), source);
    const chunks = oracleChunks(nextEvaluation(source, "/b/page"), "[project]/app/counter.jsx");
    const merged = chunks.filter((chunk) => Array.isArray(chunk));
    assert.equal(merged.length, 1, `the fixture lost its merged chunk: ${JSON.stringify(chunks)}`);
    const mergedChunk: unknown = merged[0];
    assert(Array.isArray(mergedChunk) && mergedChunk.length === 3);
    const [, components, sizes]: readonly unknown[] = mergedChunk;
    assert(Array.isArray(components) && Array.isArray(sizes) && components.length === 2 && sizes.length === 2);

    // The browser loads the file at the URL, which holds every component's
    // code, so the expected chunks are the URLs that Next lists.
    let expectedBytes = 0;
    const expectedChunks: string[] = [];
    for (const [index, chunk] of chunks.entries()) {
      const url: unknown = Array.isArray(chunk) ? chunk[0] : chunk;
      assert(typeof url === "string" && url.startsWith("/_next/static/chunks/"));
      const relative = `.next/${url.slice("/_next/".length)}`;
      const body = `chunk-${index}-${"x".repeat(index * 7)}`;
      write(path.join(root, relative), body);
      expectedBytes += Buffer.byteLength(body);
      expectedChunks.push(relative);
    }
    // The component files hold the same code again, so they are not counted.
    for (const component of components) {
      assert(typeof component === "string" && component.startsWith("static/chunks/"));
      write(path.join(root, ".next", component), "component".repeat(100));
    }

    const evidence = inspectNextClientArtifacts(root, NEXT_VERSION);
    assert.equal(evidence.status, "available", evidence.reason);
    for (const target of ["app/counter.jsx", "app/toggle.jsx"]) {
      const artifact = evidence.artifacts.get(target);
      assert(artifact !== undefined, `${target} has no evidence`);
      assert.deepEqual(artifact.chunks, [...expectedChunks].sort());
      assert.equal(artifact.bytes, expectedBytes);
      assert.deepEqual(artifact.manifests, [".next/server/app/b/page_client-reference-manifest.js"]);
    }
    assert.deepEqual([...evidence.unmeasured], []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("counts the largest single page load of a component that two pages list in different chunk forms", () => {
  // Review of 148157b: /a/page lists the counter's own chunk and /b/page the
  // merged chunk that holds it. A sum over the chunks of both pages counted
  // the counter's code twice, 43,620 bytes, but no page loads more than
  // 33,626. A build without component chunks gives the same two page loads.
  const bytesOf = (chunks: readonly string[]): number =>
    chunks.reduce((sum, chunk) => {
      const size = SHARED_COMPONENT_CHUNK_SIZES.get(chunk.slice(".next/".length));
      assert(size !== undefined, `the fixture lists an unknown chunk ${chunk}`);
      return sum + size;
    }, 0);
  for (const build of ["component-chunks", "default"]) {
    const root = fixtureRoot();
    try {
      completedBuild(root);
      for (const [chunk, size] of SHARED_COMPONENT_CHUNK_SIZES) {
        write(path.join(root, ".next", chunk), "x".repeat(size));
      }
      // The oracle: the chunk URLs that Next gets for the counter on each page.
      const loads = new Map<string, readonly string[]>();
      for (const page of ["a", "b"]) {
        const relative = `server/app/${page}/page_client-reference-manifest.js`;
        const source = readFileSync(path.join(SHARED_COMPONENTS_FIXTURES, build, page, "page_client-reference-manifest.js"), "utf8");
        write(path.join(root, ".next", relative), source);
        const chunks = oracleChunks(nextEvaluation(source, `/${page}/page`), "[project]/app/counter.jsx");
        loads.set(`.next/${relative}`, chunks.map((chunk) => {
          const url: unknown = Array.isArray(chunk) ? chunk[0] : chunk;
          assert(typeof url === "string" && url.startsWith("/_next/static/chunks/"), `${build}: ${JSON.stringify(chunk)}`);
          return `.next/${url.slice("/_next/".length)}`;
        }).sort());
      }
      const pageA = loads.get(".next/server/app/a/page_client-reference-manifest.js") ?? [];
      const pageB = loads.get(".next/server/app/b/page_client-reference-manifest.js") ?? [];
      assert.deepEqual([bytesOf(pageA), bytesOf(pageB)], [23_750, 33_626], build);
      // The probe shape: the pages share a chunk, and each lists one the other does not.
      assert.equal(bytesOf([...new Set([...pageA, ...pageB])]), 43_620, build);

      const evidence = inspectNextClientArtifacts(root, NEXT_VERSION);
      assert.equal(evidence.status, "available", `${build}: ${evidence.reason}`);
      for (const target of ["app/counter.jsx", "app/toggle.jsx"]) {
        const artifact = evidence.artifacts.get(target);
        assert(artifact !== undefined, `${build}: ${target} has no evidence`);
        assert.equal(artifact.bytes, 33_626, `${build}: ${target}`);
        assert.deepEqual(artifact.chunks, pageB, `${build}: ${target}`);
        assert.deepEqual(artifact.manifests, [".next/server/app/b/page_client-reference-manifest.js"], `${build}: ${target}`);
      }

      // Pages with the same largest load are all named.
      const pageD = readFileSync(path.join(root, ".next/server/app/b/page_client-reference-manifest.js"), "utf8")
        .replace('["/b/page"]', '["/d/page"]');
      write(path.join(root, ".next/server/app/d/page_client-reference-manifest.js"), pageD);
      assert.deepEqual(
        inspectNextClientArtifacts(root, NEXT_VERSION).artifacts.get("app/counter.jsx")?.manifests,
        [
          ".next/server/app/b/page_client-reference-manifest.js",
          ".next/server/app/d/page_client-reference-manifest.js",
        ],
        build,
      );

      // A chunk of a smaller page that cannot be measured still leaves the
      // counter with no byte count: that page could be the largest.
      rmSync(path.join(root, ".next/static/chunks/1idgksxtenno9.js"));
      const missing = inspectNextClientArtifacts(root, NEXT_VERSION);
      assert.equal(missing.artifacts.has("app/counter.jsx"), false, build);
      assert.match(
        missing.unmeasured.get("app/counter.jsx") ?? "",
        /^NXHX-BOUNDARY-CHUNKS-0007: .*: its chunk \.next\/static\/chunks\/1idgksxtenno9\.js is not a regular file inside \.next\./,
        build,
      );
      // The toggle's pages list that file only as a component of a merged
      // chunk, or not at all, so the toggle keeps its count.
      assert.equal(missing.artifacts.get("app/toggle.jsx")?.bytes, 33_626, build);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("reports a listed module whose chunks cannot be measured with a code, never silently", () => {
  const root = fixtureRoot();
  try {
    completedBuild(root);
    write(path.join(root, ".next/static/chunks/a.js"), "aaaa");
    write(path.join(root, ".next/static/chunks/b.js"), "bb");
    const manifest = (chunk: string): string =>
      [
        "(() => {",
        'const s = ["/_next/static/chunks/a.js","/_next/static/chunks/b.js","static/chunks/b.js","/_next/static/../b.js","/_next/static/chunks/gone.js"];',
        FACTORIES,
        `const m = {"clientModules":{"[project]/app/kept.tsx":e(1,[s[0],[s[1],[s[2]],[2]]]),"[project]/app/bad.tsx":e(2,[s[0],${chunk}])}};`,
        '(globalThis.__RSC_MANIFEST ??= {})["/page"] = m;',
        "})();",
        "",
      ].join("\n");
    const unreadable = /^NXHX-BOUNDARY-CHUNKS-0007: the compatible build lists this generated adapter as a client reference, but its chunks cannot be measured: \.next\/server\/app\/page_client-reference-manifest\.js lists it, but chunk 2 is neither a static JavaScript URL inside \/_next\/static\/ nor a merged chunk \[url, paths, sizes\] with one\. /;
    const cases: readonly [string, string, RegExp][] = [
      ["a merged chunk without its sizes", "[s[1],[s[2]]]", unreadable],
      ["a merged chunk with more sizes than paths", "[s[1],[s[2]],[2,2]]", unreadable],
      ["a merged chunk with a negative size", "[s[1],[s[2]],[-2]]", unreadable],
      ["a merged chunk with a path that is not a string", "[s[1],[2],[2]]", unreadable],
      ["a merged chunk with a URL outside /_next/static/", "[s[2],[s[2]],[2]]", unreadable],
      ["a merged chunk with a parent segment in its URL", "[s[3],[s[2]],[2]]", unreadable],
      ["a number", "7", unreadable],
      ["a path relative to .next", "s[2]", unreadable],
      ["a parent segment", "s[3]", unreadable],
      ["a missing chunk file", "s[4]", /^NXHX-BOUNDARY-CHUNKS-0007: .*: its chunk \.next\/static\/chunks\/gone\.js is not a regular file inside \.next\. It gets no byte count rather than a partial one\./],
    ];
    for (const [label, chunk, reason] of cases) {
      write(path.join(root, ".next/server/app/page_client-reference-manifest.js"), manifest(chunk));
      const evidence = inspectNextClientArtifacts(root, NEXT_VERSION);
      assert.equal(evidence.status, "available", `${label}: ${evidence.reason}`);
      assert.equal(evidence.artifacts.get("app/kept.tsx")?.bytes, Buffer.byteLength("aaaabb"), label);
      assert.equal(evidence.artifacts.has("app/bad.tsx"), false, label);
      assert.match(evidence.unmeasured.get("app/bad.tsx") ?? "", reason, label);
      assert.equal(evidence.unmeasured.has("app/kept.tsx"), false, label);
    }

    // Fail closed across manifests too: a module that one manifest lists
    // with readable chunks and another with unreadable ones gets no bytes.
    write(path.join(root, ".next/server/app/page_client-reference-manifest.js"), manifest("7"));
    write(path.join(root, ".next/server/app/other/page_client-reference-manifest.js"), manifest("s[1]").replace('"/page"', '"/other/page"'));
    const both = inspectNextClientArtifacts(root, NEXT_VERSION);
    assert.equal(both.artifacts.has("app/bad.tsx"), false);
    assert.match(both.unmeasured.get("app/bad.tsx") ?? "", unreadable);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Every construct of the compact form, from the cases of Next's own encoder
// tests (crates/next-core/src/next_manifests/chunk_tables.rs): prefixes, runs,
// merged chunks, CSS entries, string ids, async entries, `n` nodes, and the
// run-time deployment-id suffix.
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
  const compact = fixtureManifest();
  // The JSON assignment that Turbopack wrote for earlier Next releases.
  const jsonForm =
    "globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n" +
    'globalThis.__RSC_MANIFEST["/page"] = {"moduleLoading":{"prefix":""},"clientModules":{}};\n\n';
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
    ["the JSON form of earlier releases", jsonForm, /^line 1: expected "\(\(\) => \{"$/],
    ["the webpack form", 'globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST["/page"]={"clientModules":{}};\n', /^line 1: expected "\(\(\) => \{"/],
  ];
  for (const [label, source, detail] of cases) {
    assert.match(unsupportedDetail(source), detail, label);
  }
  assert.equal(Object.hasOwn(globalThis, "executed"), false);
});

test("refuses a __proto__ key, which sets the prototype in Next's object literal", () => {
  for (const source of [
    compactSource(false).replace('"edgeSSRModuleMapping":{}', '"edgeSSRModuleMapping":{"__proto__":{"polluted":true}}'),
    fixtureManifest().replace('{"moduleLoading"', '{"__proto__":{"polluted":true},"moduleLoading"'),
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

test("decodes a page with 4,000 Client Component references at the default chunk cap", () => {
  // The shape that a real build of a generated page with 4,000 Client
  // Components had with the pinned Next release: every client module shares
  // one list of 41 client chunks, and every SSR entry one of 42 server
  // chunks. That build used 21% of the value bound and 44% of the character
  // bound (docs/clientification-reports.md).
  const references = 4_000;
  const hash = (index: number): string => index.toString(36).padStart(13, "0");
  const client = Array.from({ length: 41 }, (_, index) => `p0+"${hash(index)}.js"`);
  const server = Array.from({ length: 42 }, (_, index) => `p1+"app_components_C${index}_jsx_${hash(index)}._.js"`);
  const entries = (entry: (index: number) => string): string =>
    Array.from({ length: references }, (_, index) => entry(index)).join(",");
  const source = [
    "(() => {",
    'const p0 = "/_next/static/chunks/", p1 = "server/chunks/ssr/";',
    `const s = [${[...client, ...server].join(",")}];`,
    RUNS,
    "const l = [r(0,41),r(41,42),[]];",
    FACTORIES,
    `const m = {"moduleLoading":{"prefix":""},"clientModules":{${entries((index) => `"[project]/app/components/C${index}.jsx":e(${index},l[0])`)}},"ssrModuleMapping":{${entries((index) => `"${index}":n(${index + 100_000},l[1])`)}},"edgeSSRModuleMapping":{},"rscModuleMapping":{${entries((index) => `"${index}":n(${index + 200_000},l[2])`)}},"edgeRscModuleMapping":{},"entryCSSFiles":{},"entryJSFiles":{}};`,
    '(globalThis.__RSC_MANIFEST ??= {})["/page"] = m;',
    "})();",
    "",
  ].join("\n");
  const result = decodeClientReferenceManifest(source);
  assert.equal(result.status, "decoded", JSON.stringify(result).slice(0, 300));
  const modules = result.manifest.clientModules;
  assert(typeof modules === "object" && modules !== null);
  assert.equal(Object.keys(modules).length, references);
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

    // A `..` segment leaves the module unmeasured, with the coded reason;
    // `..` inside a file name is not a segment.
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
    assert.deepEqual([...evidence.unmeasured.keys()], ["app/dropped.tsx"]);
    assert.match(evidence.unmeasured.get("app/dropped.tsx") ?? "", /^NXHX-BOUNDARY-CHUNKS-0007: .* chunk 1 is neither a static JavaScript URL/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
