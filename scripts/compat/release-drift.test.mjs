/**
 * Tests the nightly check that reports a new stable Next or React release
 * (release-drift.mjs). Every registry answer is a stub: the tests pass a fake
 * fetch, and the real global fetch throws, so no test can use the network.
 * The versions are made up, so a Next bump never has to edit this file.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkReleases,
  compareReleases,
  readInstalledNext,
  readLatestStable,
  reportLines,
  runReleaseDrift,
  satisfiesRange,
} from "./release-drift.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

globalThis.fetch = () => {
  throw new Error("release-drift tests must not use the network");
};

/** A matrix with only the fields the check reads. */
function matrix({ next = "3.4.5", react = "7.8.9" } = {}) {
  return { framework: { next: { stable: { version: next } }, react: { version: react, domVersion: react } } };
}

/** A fake fetch that answers each package from `answers` and records each request. */
function stubRegistry(answers) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, init });
    const name = /\/-\/package\/([^/]+)\/dist-tags$/.exec(url)?.[1];
    const answer = answers[name];
    if (answer instanceof Error) {
      throw answer;
    }
    if (typeof answer === "function") {
      return answer(init);
    }
    const { status = 200, body } = answer;
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  };
  return { fetchImpl, requests };
}

const latest = (version) => ({ body: { latest: version, canary: `${version}-canary.1` } });

/** A stub for the installed next package: the pinned version of matrix() and its react peer range. */
const installedNext = (reactPeer, version = "3.4.5") => () => ({ version, reactPeer });

test("passes when the pinned versions are the registry's latest stable releases", async () => {
  const { fetchImpl, requests } = stubRegistry({ next: latest("3.4.5"), react: latest("7.8.9") });
  const result = await checkReleases(matrix(), { fetchImpl });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(
    result.findings.map(({ name, status }) => [name, status]),
    [
      ["next", "current"],
      ["react", "current"],
    ],
  );
  // One anonymous GET to the public registry per package, with a deadline.
  assert.deepEqual(
    requests.map(({ url }) => url).sort(),
    ["https://registry.npmjs.org/-/package/next/dist-tags", "https://registry.npmjs.org/-/package/react/dist-tags"],
  );
  for (const { init } of requests) {
    assert.equal(init.method, "GET");
    assert.equal(init.credentials, "omit");
    assert.equal(Object.keys(init.headers).some((header) => header.toLowerCase() === "authorization"), false);
    assert.ok(init.signal instanceof AbortSignal);
  }
});

test("fails and names the upgrade steps when a newer stable Next is out", async () => {
  const { fetchImpl } = stubRegistry({ next: latest("3.5.0"), react: latest("7.8.9") });
  const result = await checkReleases(matrix(), { fetchImpl });
  assert.equal(result.exitCode, 1);
  const next = result.findings.find((finding) => finding.name === "next");
  assert.equal(next.status, "newer");
  for (const part of [
    "next 3.5.0",
    "3.4.5",
    "framework.next.stable.version",
    "framework.next.stable.range",
    "npm run next:sync-version",
    "npm run test:support-matrix",
    '"Changing the Next.js version" in docs/compatibility.md',
  ]) {
    assert.ok(next.message.includes(part), `the message must name ${part}: ${next.message}`);
  }
});

test("fails and names the upgrade steps when a newer stable React is out and the pinned Next accepts it", async () => {
  const { fetchImpl } = stubRegistry({ next: latest("3.4.5"), react: latest("7.9.0") });
  const result = await checkReleases(matrix(), { fetchImpl, installedNext: installedNext("^6.0.0 || ^7.0.0") });
  assert.equal(result.exitCode, 1);
  const react = result.findings.find((finding) => finding.name === "react");
  assert.equal(react.status, "newer");
  for (const part of [
    "react 7.9.0",
    "7.8.9",
    "framework.react.version",
    "framework.react.domVersion",
    "framework.next.stable.reactPeer",
    "react-dom",
    "react-is",
    "@types/react",
    "npm run next:sync-version",
    "npm run test:support-matrix",
    '"Changing the React version" in docs/compatibility.md',
  ]) {
    assert.ok(react.message.includes(part), `the message must name ${part}: ${react.message}`);
  }
});

test("a newer React that the pinned Next does not accept waits for Next and does not fail", async () => {
  const { fetchImpl } = stubRegistry({ next: latest("3.4.5"), react: latest("8.0.0") });
  const result = await checkReleases(matrix(), { fetchImpl, installedNext: installedNext("^6.0.0 || 7.0.0-rc-1 || ^7.0.0") });
  assert.equal(result.exitCode, 0);
  const react = result.findings.find((finding) => finding.name === "react");
  assert.equal(react.status, "waiting");
  assert.equal(react.latest, "8.0.0");
  for (const part of ["react 8.0.0", "7.8.9", "next 3.4.5", "^6.0.0 || 7.0.0-rc-1 || ^7.0.0", "peerDependencies.react", "waits for"]) {
    assert.ok(react.message.includes(part), `the message must name ${part}: ${react.message}`);
  }
  // It does not ask for the React bump.
  assert.equal(react.message.includes("To upgrade"), false, react.message);

  const actions = reportLines(result, { githubActions: true });
  assert.equal(actions.some((line) => line.startsWith("::warning ")), false, actions.join("\n"));
  assert.match(actions.at(-1), /^release-drift: OK: no upgrade to do now; react 8\.0\.0 waits for a Next release that accepts it$/);
});

test("a newer React that cannot be compared with the pinned Next's peer range is a warning", async () => {
  const cases = [
    [() => ({ problem: "cannot read node_modules/next/package.json (ENOENT); run npm ci first" }), /cannot read node_modules\/next\/package\.json \(ENOENT\); run npm ci first/],
    [installedNext("^7.0.0", "3.4.4"), /node_modules\/next\/package\.json is next 3\.4\.4, not the pinned 3\.4\.5; run npm ci first/],
    [installedNext("7.x"), /does not read the react peer range "7\.x" of next 3\.4\.5/],
  ];
  for (const [stub, pattern] of cases) {
    const { fetchImpl } = stubRegistry({ next: latest("3.4.5"), react: latest("7.9.0") });
    const result = await checkReleases(matrix(), { fetchImpl, installedNext: stub });
    assert.equal(result.exitCode, 0);
    const react = result.findings.find((finding) => finding.name === "react");
    assert.equal(react.status, "unknown");
    assert.match(react.message, /react 7\.9\.0 is the latest stable release on the npm registry/);
    assert.match(react.message, pattern);
  }
});

test("reads the installed next package only when React is newer", async () => {
  let reads = 0;
  const stub = () => {
    reads += 1;
    return { version: "3.4.5", reactPeer: "^7.0.0" };
  };
  await checkReleases(matrix(), { fetchImpl: stubRegistry({ next: latest("3.5.0"), react: latest("7.8.9") }).fetchImpl, installedNext: stub });
  assert.equal(reads, 0);
  await checkReleases(matrix(), { fetchImpl: stubRegistry({ next: latest("3.4.5"), react: latest("7.9.0") }).fetchImpl, installedNext: stub });
  assert.equal(reads, 1);
});

test("satisfiesRange reads the npm range forms of a peer range and refuses others", () => {
  const cases = [
    ["^7.8.0", "7.9.0", true],
    ["^7.8.0", "7.8.0", true],
    ["^7.8.0", "8.0.0", false],
    ["^7.8.0", "7.7.9", false],
    ["^0.2.3", "0.2.9", true],
    ["^0.2.3", "0.3.0", false],
    ["^0.0.3", "0.0.4", false],
    ["~7.8.0", "7.8.5", true],
    ["~7.8.0", "7.9.0", false],
    [">=7.0.0 <8.0.0", "7.5.0", true],
    [">=7.0.0 <8.0.0", "8.0.0", false],
    [">7.0.0", "7.0.0", false],
    ["<=7.0.0", "7.0.0", true],
    ["7.8.9", "7.8.9", true],
    ["=7.8.9", "7.8.10", false],
    ["^6.0.0 || ^7.0.0", "7.1.0", true],
    ["^6.0.0 || ^7.0.0", "8.0.0", false],
    // A stable release never equals a prerelease, and lies above it.
    ["7.0.0-rc-de68d2f4-20241204", "7.0.0", false],
    ["^7.0.0-rc.1", "7.0.0", true],
    ["<7.0.0-0", "7.0.0", false],
    ["<7.0.0-0", "6.9.9", true],
  ];
  for (const [range, version, expected] of cases) {
    assert.equal(satisfiesRange(version, range), expected, `${version} in ${range}`);
  }
  // A form that this check does not read gives null, so the check never guesses.
  for (const range of ["7.x", "*", "", ">=7", "^7", "7.0.0 - 8.0.0", "^7.0.0 ||", "latest", "^7.0.0 || 8.x"]) {
    assert.equal(satisfiesRange("7.1.0", range), null, JSON.stringify(range));
  }
});

test("readInstalledNext reads the version and the react peer range of the installed next", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-release-drift-next-"));
  try {
    assert.match(readInstalledNext(root).problem, /^cannot read node_modules\/next\/package\.json \(ENOENT\); run npm ci first$/);
    const manifest = path.join(root, "node_modules/next/package.json");
    fs.mkdirSync(path.dirname(manifest), { recursive: true });
    fs.writeFileSync(manifest, "{not json");
    assert.match(readInstalledNext(root).problem, /^cannot read node_modules\/next\/package\.json/);
    fs.writeFileSync(manifest, JSON.stringify({ version: "3.4.5", peerDependencies: { "react-dom": "^7.0.0" } }));
    assert.equal(readInstalledNext(root).problem, "node_modules/next/package.json has no version or no peerDependencies.react");
    fs.writeFileSync(manifest, JSON.stringify({ version: "3.4.5", peerDependencies: { react: "^7.0.0", "react-dom": "^7.0.0" } }));
    assert.deepEqual(readInstalledNext(root), { version: "3.4.5", reactPeer: "^7.0.0" });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("compares versions by number, not as text", async () => {
  assert.ok(compareReleases("1.9.0", "1.10.0") < 0);
  assert.ok(compareReleases("1.10.0", "1.9.0") > 0);
  assert.ok(compareReleases("2.0.0", "10.0.0") < 0);
  assert.equal(compareReleases("4.5.6", "4.5.6"), 0);

  const { fetchImpl } = stubRegistry({ next: latest("3.10.0"), react: latest("7.8.10") });
  const newer = await checkReleases(matrix({ next: "3.9.0", react: "7.8.9" }), { fetchImpl, installedNext: installedNext("^7.0.0", "3.9.0") });
  assert.deepEqual(
    newer.findings.map(({ status }) => status),
    ["newer", "newer"],
  );
  // A pin ahead of the latest tag (for example after the tag moves back) is not a problem.
  const ahead = await checkReleases(matrix({ next: "3.11.0", react: "7.8.11" }), { fetchImpl });
  assert.equal(ahead.exitCode, 0);
  assert.deepEqual(
    ahead.findings.map(({ status }) => status),
    ["ahead", "ahead"],
  );
});

test("a prerelease or malformed latest tag is a warning, not a failure", async () => {
  const cases = [
    [{ body: { latest: "3.6.0-rc.0" } }, /prerelease 3\.6\.0-rc\.0/],
    [{ body: { canary: "3.6.0-canary.2" } }, /no usable latest tag/],
    [{ body: { latest: 3 } }, /no usable latest tag/],
    [{ body: { latest: "v3.6.0" } }, /no usable latest tag/],
    [{ body: ["3.6.0"] }, /no usable latest tag/],
    [{ body: "<html>not json" }, /not JSON/],
  ];
  for (const [answer, pattern] of cases) {
    const { fetchImpl } = stubRegistry({ next: answer, react: latest("7.8.9") });
    const result = await checkReleases(matrix(), { fetchImpl });
    assert.equal(result.exitCode, 0, JSON.stringify(answer));
    const next = result.findings.find((finding) => finding.name === "next");
    assert.equal(next.status, "unknown");
    assert.match(next.message, pattern);
    assert.match(next.message, /framework\.next\.stable\.version 3\.4\.5 was not compared/);
  }
});

test("a registry outage or a network error is a warning, not a failure", async () => {
  for (const [answer, pattern] of [
    [{ status: 503, body: "Service Unavailable" }, /HTTP 503/],
    [{ status: 404, body: { error: "Not found" } }, /HTTP 404/],
    [new TypeError("fetch failed"), /fetch failed/],
  ]) {
    const { fetchImpl } = stubRegistry({ next: latest("3.4.5"), react: answer });
    const result = await checkReleases(matrix(), { fetchImpl });
    assert.equal(result.exitCode, 0);
    const react = result.findings.find((finding) => finding.name === "react");
    assert.equal(react.status, "unknown");
    assert.match(react.message, pattern);
  }
});

test("a registry that does not answer in time is a warning, not a failure", async () => {
  // This fake answers only by honoring the abort signal, as the real fetch does.
  const silent = (init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason));
    });
  const { fetchImpl } = stubRegistry({ next: silent, react: latest("7.8.9") });
  const started = Date.now();
  const result = await checkReleases(matrix(), { fetchImpl, timeoutMs: 50 });
  assert.ok(Date.now() - started < 5000, "the deadline must stop the request");
  assert.equal(result.exitCode, 0);
  const next = result.findings.find((finding) => finding.name === "next");
  assert.equal(next.status, "unknown");
  assert.match(next.message, /no answer within 0\.05 s/);
});

test("a newer release still fails when the other package cannot be read", async () => {
  const { fetchImpl } = stubRegistry({ next: latest("4.0.0"), react: { status: 500, body: "" } });
  const result = await checkReleases(matrix(), { fetchImpl });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(
    result.findings.map(({ status }) => status),
    ["newer", "unknown"],
  );
});

test("a pinned version that is not exact fails closed", async () => {
  const { fetchImpl } = stubRegistry({ next: latest("3.4.5"), react: latest("7.8.9") });
  await assert.rejects(checkReleases(matrix({ next: "^3.4.5" }), { fetchImpl }), /framework\.next\.stable\.version must be an exact/);
  await assert.rejects(checkReleases({ framework: {} }, { fetchImpl }), /framework\.next\.stable\.version must be an exact/);
});

test("readLatestStable reads only the latest dist-tag", async () => {
  const { fetchImpl } = stubRegistry({ next: { body: { latest: "3.4.6", beta: "3.5.0-beta.1" } } });
  assert.deepEqual(await readLatestStable("next", { fetchImpl }), { latest: "3.4.6" });
});

test("prints plain lines locally and warning annotations on GitHub Actions", async () => {
  const { fetchImpl } = stubRegistry({ next: latest("3.5.0"), react: { status: 503, body: "" } });
  const result = await checkReleases(matrix(), { fetchImpl });

  const local = reportLines(result, { githubActions: false });
  assert.equal(local.some((line) => line.startsWith("::")), false);
  assert.match(local.at(-1), /^release-drift: FAIL: a newer stable release is out: next 3\.5\.0/);

  const actions = reportLines(result, { githubActions: true });
  const annotations = actions.filter((line) => line.startsWith("::warning "));
  assert.equal(annotations.length, 2);
  assert.match(annotations[0], /^::warning title=New stable next release::next 3\.5\.0 /);
  assert.match(annotations[1], /^::warning title=react release not checked::/);
  // A workflow command is one line, so the message escapes its own line breaks and percent signs.
  for (const line of annotations) {
    assert.equal(/[\r\n]/.test(line), false);
  }
  const escaped = reportLines(
    { exitCode: 0, findings: [{ name: "react", status: "unknown", message: "100% down\nretry later" }] },
    { githubActions: true },
  ).find((line) => line.startsWith("::warning "));
  assert.ok(escaped.endsWith("::100%25 down%0Aretry later"), escaped);

  const current = await checkReleases(matrix(), { fetchImpl: stubRegistry({ next: latest("3.4.5"), react: latest("7.8.9") }).fetchImpl });
  assert.match(reportLines(current, { githubActions: true }).at(-1), /^release-drift: OK: the npm registry has no stable release newer than next 3\.4\.5 and react 7\.8\.9$/);
});

test("runReleaseDrift reads support_matrix.json, prints the report, and writes no file", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-release-drift-"));
  try {
    const matrixText = `${JSON.stringify(matrix(), null, 2)}\n`;
    fs.writeFileSync(path.join(root, "support_matrix.json"), matrixText);
    const out = [];
    const exitCode = await runReleaseDrift({
      root,
      env: {},
      fetchImpl: stubRegistry({ next: latest("3.4.6"), react: latest("7.8.9") }).fetchImpl,
      print: (line) => out.push(line),
    });
    assert.equal(exitCode, 1);
    assert.match(out.join("\n"), /next 3\.4\.6 is the latest stable release/);
    assert.deepEqual(fs.readdirSync(root), ["support_matrix.json"]);
    assert.equal(fs.readFileSync(path.join(root, "support_matrix.json"), "utf8"), matrixText);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runReleaseDrift reads the react peer range from the installed next under its root", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-release-drift-"));
  try {
    fs.writeFileSync(path.join(root, "support_matrix.json"), JSON.stringify(matrix()));
    const manifest = path.join(root, "node_modules/next/package.json");
    fs.mkdirSync(path.dirname(manifest), { recursive: true });
    fs.writeFileSync(manifest, JSON.stringify({ version: "3.4.5", peerDependencies: { react: "^7.0.0" } }));
    const out = [];
    const exitCode = await runReleaseDrift({
      root,
      env: {},
      fetchImpl: stubRegistry({ next: latest("3.4.5"), react: latest("8.0.0") }).fetchImpl,
      print: (line) => out.push(line),
    });
    assert.equal(exitCode, 0);
    assert.match(out.join("\n"), /The pinned next 3\.4\.5 accepts only react \^7\.0\.0/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the installed next is the pinned one, and the parser reads its react peer range", () => {
  const real = JSON.parse(fs.readFileSync(path.join(ROOT, "support_matrix.json"), "utf8"));
  const next = readInstalledNext(ROOT);
  assert.equal(next.problem, undefined, next.problem);
  assert.equal(next.version, real.framework.next.stable.version);
  // The pinned React satisfies the pinned Next; null would mean that the parser cannot read the real range.
  assert.equal(satisfiesRange(real.framework.react.version, next.reactPeer), true, next.reactPeer);
});

test("reads the pins from the real support_matrix.json shape", async () => {
  const real = JSON.parse(fs.readFileSync(path.join(ROOT, "support_matrix.json"), "utf8"));
  const pinnedNext = real.framework.next.stable.version;
  const pinnedReact = real.framework.react.version;
  const { fetchImpl } = stubRegistry({ next: latest(pinnedNext), react: latest(pinnedReact) });
  const result = await checkReleases(real, { fetchImpl });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(
    result.findings.map(({ name, pinned, status }) => [name, pinned, status]),
    [
      ["next", pinnedNext, "current"],
      ["react", pinnedReact, "current"],
    ],
  );
});
