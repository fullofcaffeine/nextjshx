#!/usr/bin/env node
/**
 * Reports a new stable Next.js or React release.
 *
 * Why: Dependabot opens no version updates for next, @next/*, react,
 * react-dom, or react-is (.github/dependabot.yml), because their versions
 * also live in support_matrix.json and its managed copies and must move
 * together. The canary drift job checks only a pinned canary. Without this
 * check, nothing says that a newer stable release is out.
 * What: it asks the public npm registry for the `latest` dist-tag of `next`
 * and `react` and compares it with support_matrix.json. It exits 1 when a
 * registry release is newer, and prints the upgrade steps. A prerelease or
 * malformed `latest` tag, a registry error, or a timeout gives a warning and
 * exit 0, because the check runs again the next night.
 * How: one anonymous HTTPS GET per package, with a deadline. It reads no npm
 * configuration, sends no credentials, and writes no file. The nightly
 * Governance run calls it as a non-blocking step (`npm run drift:releases`).
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const REGISTRY_URL = "https://registry.npmjs.org";
const DEFAULT_TIMEOUT_MS = 20_000;
const EXACT = /^(\d+)\.(\d+)\.(\d+)$/;
const PRERELEASE = /^\d+\.\d+\.\d+-[0-9A-Za-z.-]+$/;
const NEXT_STEPS = '"Changing the Next.js version" in docs/compatibility.md';
const REACT_STEPS = '"Changing the React version" in docs/compatibility.md';

/** The packages the check watches, where the matrix pins each, and how to move the pin. */
const WATCHED = Object.freeze([
  Object.freeze({
    name: "next",
    field: "framework.next.stable.version",
    pinned: (matrix) => matrix?.framework?.next?.stable?.version,
    upgrade: () =>
      `Dependabot opens no Next version updates. To upgrade, follow ${NEXT_STEPS}: ` +
      "edit framework.next.stable.version in support_matrix.json (and framework.next.stable.range for a new minor or major), " +
      "run npm run next:sync-version and npm install, run npm run surface:next:update and npm run bindings:next:update, " +
      "bump the benchmark twins, then run npm run test:support-matrix.",
  }),
  Object.freeze({
    name: "react",
    field: "framework.react.version",
    pinned: (matrix) => matrix?.framework?.react?.version,
    upgrade: () =>
      `Dependabot opens no React version updates. To upgrade, follow ${REACT_STEPS}: ` +
      "check that framework.next.stable.reactPeer accepts the release, edit framework.react.version in support_matrix.json, " +
      "and run npm run next:sync-version, which moves framework.react.domVersion and the react, react-dom, and react-is copies together. " +
      "Move @types/react and @types/react-dom when they have a matching release, run npm install, " +
      `bump the benchmark twins with the freeze steps of ${NEXT_STEPS}, then run npm run test:support-matrix. ` +
      "When Next also has a newer release, move both in one change.",
  }),
]);

function parse(version) {
  const match = EXACT.exec(version);
  return match === null ? null : match.slice(1).map(Number);
}

/** Compares two exact x.y.z versions by number: negative, zero, or positive. */
export function compareReleases(left, right) {
  const [a, b] = [parse(left), parse(right)];
  if (a === null || b === null) {
    throw new Error(`cannot compare ${JSON.stringify(left)} with ${JSON.stringify(right)}: both must be exact x.y.z versions`);
  }
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/**
 * Reads the `latest` dist-tag of `name` from the public npm registry.
 * Returns `{ latest }` for an exact stable version, or `{ problem }` with the
 * reason it could not be read. It never throws for a registry problem.
 */
export async function readLatestStable(name, { fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const url = `${REGISTRY_URL}/-/package/${encodeURIComponent(name)}/dist-tags`;
  // A referenced timer, unlike AbortSignal.timeout, keeps Node running until
  // the deadline even when the pending request holds no open handle.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("registry deadline", "TimeoutError")), timeoutMs);
  let text;
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      credentials: "omit",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    text = await response.text();
    if (!response.ok) {
      return { problem: `the registry answered HTTP ${response.status} for ${url}` };
    }
  } catch (error) {
    if (controller.signal.aborted) {
      return { problem: `the registry gave no answer within ${timeoutMs / 1000} s for ${url}` };
    }
    return { problem: `the registry request failed for ${url}: ${error?.message ?? String(error)}` };
  } finally {
    clearTimeout(timer);
  }
  let tags;
  try {
    // The registry's dist-tags answer is untyped JSON; the checks below accept
    // only an object whose `latest` is a version string.
    tags = JSON.parse(text);
  } catch {
    return { problem: `the registry answer for ${url} is not JSON` };
  }
  const latest = tags !== null && typeof tags === "object" && !Array.isArray(tags) ? tags.latest : undefined;
  if (typeof latest === "string" && PRERELEASE.test(latest)) {
    return { problem: `the registry's latest tag names the prerelease ${latest}, which this check ignores` };
  }
  if (typeof latest !== "string" || parse(latest) === null) {
    return { problem: `the registry answer for ${url} has no usable latest tag` };
  }
  return { latest };
}

/**
 * Compares each watched package's pin in `matrix` with the registry.
 * Returns the findings and the exit code: 1 when any registry release is
 * newer than its pin, otherwise 0. A pin that is not an exact version throws.
 */
export async function checkReleases(matrix, options = {}) {
  const pins = WATCHED.map((watched) => {
    const pinned = watched.pinned(matrix);
    if (typeof pinned !== "string" || parse(pinned) === null) {
      throw new Error(`support_matrix.json ${watched.field} must be an exact x.y.z version, not ${JSON.stringify(pinned)}`);
    }
    return { watched, pinned };
  });
  const findings = await Promise.all(
    pins.map(async ({ watched, pinned }) => {
      const { name, field } = watched;
      const answer = await readLatestStable(name, options);
      if (answer.latest === undefined) {
        return { name, pinned, status: "unknown", message: `${name}: ${answer.problem}; ${field} ${pinned} was not compared.` };
      }
      const order = compareReleases(answer.latest, pinned);
      if (order > 0) {
        return {
          name,
          pinned,
          latest: answer.latest,
          status: "newer",
          message: `${name} ${answer.latest} is the latest stable release on the npm registry, newer than ${field} ${pinned} in support_matrix.json. ${watched.upgrade(pinned)}`,
        };
      }
      return {
        name,
        pinned,
        latest: answer.latest,
        status: order === 0 ? "current" : "ahead",
        message:
          order === 0
            ? `${name} ${pinned} is the latest stable release on the npm registry.`
            : `${name} ${pinned} in support_matrix.json is newer than the registry's latest tag ${answer.latest}.`,
      };
    }),
  );
  return { findings, exitCode: findings.some((finding) => finding.status === "newer") ? 1 : 0 };
}

/** Escapes a GitHub Actions workflow-command message, which must stay on one line. */
function escapeAnnotation(text) {
  return text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

/**
 * The report for `result`, one line per finding and a summary line. On GitHub
 * Actions, each newer release and each package that could not be checked also
 * gets a warning annotation, which the run's summary page shows.
 */
export function reportLines(result, { githubActions }) {
  const lines = [];
  for (const finding of result.findings) {
    lines.push(`release-drift: ${finding.message}`);
    if (githubActions && finding.status === "newer") {
      lines.push(`::warning title=New stable ${finding.name} release::${escapeAnnotation(finding.message)}`);
    } else if (githubActions && finding.status === "unknown") {
      lines.push(`::warning title=${finding.name} release not checked::${escapeAnnotation(finding.message)}`);
    }
  }
  const newer = result.findings.filter((finding) => finding.status === "newer");
  const unknown = result.findings.filter((finding) => finding.status === "unknown");
  if (newer.length > 0) {
    lines.push(`release-drift: FAIL: a newer stable release is out: ${newer.map(({ name, latest }) => `${name} ${latest}`).join(", ")}`);
  } else if (unknown.length > 0) {
    lines.push(`release-drift: WARN: not checked: ${unknown.map(({ name }) => name).join(", ")}; no newer stable release found for the rest`);
  } else {
    lines.push(
      `release-drift: OK: the npm registry has no stable release newer than ${result.findings.map(({ name, pinned }) => `${name} ${pinned}`).join(" and ")}`,
    );
  }
  return lines;
}

/** Reads support_matrix.json under `root`, checks the registry, prints the report, and returns the exit code. */
export async function runReleaseDrift({ root = ROOT, env = process.env, fetchImpl = globalThis.fetch, print = console.log } = {}) {
  const matrix = JSON.parse(fs.readFileSync(path.join(root, "support_matrix.json"), "utf8"));
  const result = await checkReleases(matrix, { fetchImpl });
  for (const line of reportLines(result, { githubActions: env.GITHUB_ACTIONS === "true" })) {
    print(line);
  }
  return result.exitCode;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await runReleaseDrift();
  } catch (error) {
    console.error(`release-drift: ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
