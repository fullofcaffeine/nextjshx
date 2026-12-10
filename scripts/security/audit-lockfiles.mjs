#!/usr/bin/env node
/**
 * Audits every npm lockfile that Git tracks, with no install.
 *
 * Why: `npm audit` reads one lockfile. The root audit did not see the
 * lockfiles of the benchmark twins, and an empty lockfile passed because it
 * locked nothing.
 * What: `git ls-files` gives the list, so a new lockfile is audited at once.
 * For each `package-lock.json`, the script checks that it locks every
 * dependency that its `package.json` declares. Then it runs
 * `npm audit --package-lock-only` in that folder. The default is the CI
 * policy (`security:audit`): production dependencies, high severity and
 * above. `--full` is the release policy (`security:audit:full`): every
 * dependency, moderate severity and above.
 * npm settings must not narrow the audit. Each run passes the dependency
 * types, --no-offline, --no-legacy-peer-deps, and the registry on the command
 * line, which wins over every .npmrc file, and npm gets no npm_config_*
 * variables. In a workspace root, the command line also names the root and
 * every workspace, so that a workspace setting cannot drop part of the tree.
 * A pass needs proof as well: npm's log must show the registry answering,
 * because an offline `npm audit` prints the same empty report as a clean run.
 * And the packages that npm put in its advisory request must include every
 * package of the lockfile in the policy's scope, so that a setting nobody
 * thought of cannot narrow the audit without a word.
 * `npm audit` asks the registry about registry packages only, and it skips
 * other packages without a word. So each package from another source must be
 * the reviewed `@genes-ts/tooling` archive in `support_matrix.json`. The
 * script downloads that archive and compares its bytes with the SHA-256 and
 * the npm integrity recorded there.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const NPM_LOCKFILE = "package-lock.json";
// The script audits package-lock.json only. It refuses another lockfile, so
// that the lockfile cannot go unaudited without a word.
const OTHER_LOCKFILES = new Set(["npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"]);
const REGISTRY = "https://registry.npmjs.org/";
// At --loglevel=http and above, npm logs each request on a line of its own,
// with its status and time. A whole line like this shows that the pinned
// registry answered the advisory request (bulk, or the older quick endpoint
// that npm falls back to). --color=false keeps color codes out of the line.
const REGISTRY_ANSWER = new RegExp(
  `^npm http fetch POST 200 ${REGISTRY.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}` +
    "-/npm/v1/security/(?:advisories/bulk|audits/quick) \\d+ms$",
  "m",
);
// At --loglevel=silly, npm 10 logs the body of its bulk advisory request
// before it sends it, as util.inspect prints it: one line for a short body,
// or one line per package between these two lines.
const REQUEST_START = "npm silly audit bulk request ";
const REQUEST_END = "npm silly audit }";
const SEVERITIES = ["low", "moderate", "high", "critical"];
// An --include flag wins over every omit setting, wherever that comes from:
// NODE_ENV=production, omit=..., or optional=false in an .npmrc file. So the
// CI policy audits all production dependencies, optional and peer ones
// included, and --full audits every locked package.
export const POLICIES = {
  ci: {
    flags: ["--omit=dev", "--include=optional", "--include=peer", "--audit-level=high"],
    lowest: "high",
    scope: "production dependencies",
  },
  full: {
    flags: ["--include=dev", "--include=optional", "--include=peer", "--audit-level=moderate"],
    lowest: "moderate",
    scope: "all dependencies",
  },
};

/** Splits tracked paths into the npm lockfiles to audit and problems. */
export function selectLockfiles(trackedPaths) {
  const lockfiles = [];
  const problems = [];
  for (const file of trackedPaths) {
    const name = path.posix.basename(file);
    if (name === NPM_LOCKFILE) {
      lockfiles.push(file);
    } else if (OTHER_LOCKFILES.has(name)) {
      problems.push(`${file}: this script audits ${NPM_LOCKFILE} only; use npm, or add support for this lockfile here`);
    }
  }
  if (lockfiles.length === 0) {
    problems.push(`Git tracks no ${NPM_LOCKFILE}, so there is nothing to audit`);
  }
  return { lockfiles: lockfiles.sort(), problems };
}

/** Problems that would make an audit of this lockfile check less than its package.json declares. */
export function lockProblems(file, lock, manifest) {
  const packages = lock?.packages;
  if (!(lock?.lockfileVersion >= 2) || typeof packages !== "object" || packages === null) {
    return [`${file}: needs lockfileVersion 2 or 3 with a "packages" map; run npm install in its folder`];
  }
  const declared = ["dependencies", "devDependencies", "optionalDependencies"].flatMap((field) =>
    Object.keys(manifest?.[field] ?? {}),
  );
  const unlocked = [...new Set(declared)].filter((name) => packages[`node_modules/${name}`] === undefined).sort();
  if (unlocked.length === 0) {
    return [];
  }
  return [
    `${file}: does not lock ${unlocked.join(", ")}, which package.json declares, so npm audit cannot check them; ` +
      "run npm install in its folder",
  ];
}

/**
 * The workspace names of a workspace root, read from its lockfile. npm links
 * each workspace into the top node_modules folder, so each top-level link to
 * a folder inside the root names one. A file: dependency of the root that
 * names a folder inside the root is linked the same way, so its name is
 * passed too, and npm ignores a --workspace flag that names no workspace.
 * But with the workspace flags, npm leaves the dependencies of that file:
 * package out of its advisory request. requestProblems then fails, and its
 * message names the file: dependency; see fileLinkedDependencies.
 * The lockfile must list the same workspaces patterns as
 * package.json, so that it describes the current workspaces. A workspace
 * that the lockfile does not hold has no locked packages to audit, and
 * requestProblems catches a locked package that npm leaves out.
 */
export function workspaceNames(lock, manifest) {
  const declared = JSON.stringify(manifest?.workspaces);
  const locked = JSON.stringify(lock.packages[""]?.workspaces);
  if (declared !== locked) {
    return {
      names: [],
      problems: [
        `package.json declares the workspaces ${declared ?? "none"}, but the lockfile lists ${locked ?? "none"}; ` +
          "run npm install in its folder",
      ],
    };
  }
  const marker = "node_modules/";
  const names = Object.entries(lock.packages)
    .filter(([key]) => key.startsWith(marker) && !key.slice(marker.length).includes(marker))
    .filter(([, entry]) => entry.link === true && typeof entry.resolved === "string")
    .filter(([, entry]) => !entry.resolved.startsWith("..") && !path.isAbsolute(entry.resolved))
    .map(([key]) => key.slice(marker.length));
  return { names: manifest?.workspaces === undefined ? [] : names.sort(), problems: [] };
}

/**
 * The root's file: dependencies that npm links to a folder, by name. In a
 * workspace root, the workspace flags of npmAuditArgs make npm leave the
 * dependencies of such a package out of its advisory request. With npm
 * 10.8.2, json5 behind file:./vendor/local was left out, and the report was
 * clean (fixtures/npm-audit-runs.json, file-root-file-link). requestProblems
 * then fails, so the audit does not pass, and its message names these
 * packages. A file: tarball is no link: unauditedPackages reports it.
 */
export function fileLinkedDependencies(lock) {
  const root = lock.packages[""] ?? {};
  const names = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]
    .flatMap((field) => Object.entries(root[field] ?? {}))
    .filter(([, spec]) => typeof spec === "string" && spec.startsWith("file:"))
    .filter(([name]) => lock.packages[`node_modules/${name}`]?.link === true)
    .map(([name]) => name);
  return [...new Set(names)].sort();
}

/**
 * The installed packages that npm audit cannot check: every entry under a
 * node_modules folder that is not a link to a workspace and does not come from
 * the npm registry.
 */
export function unauditedPackages(lock) {
  const marker = "node_modules/";
  return Object.entries(lock.packages)
    .filter(([key, entry]) => key.includes(marker) && entry.link !== true)
    .filter(([, entry]) => typeof entry.resolved !== "string" || !entry.resolved.startsWith(REGISTRY))
    .map(([key, entry]) => ({
      key,
      name: key.slice(key.lastIndexOf(marker) + marker.length),
      version: entry.version,
      resolved: entry.resolved,
      integrity: entry.integrity,
    }));
}

/** Problems for each unaudited package that is not the reviewed archive. */
export function reviewedArchiveProblems(file, packages, record) {
  return packages
    .filter(
      (entry) =>
        entry.name !== record.name ||
        entry.version !== record.version ||
        entry.resolved !== record.archiveUrl ||
        entry.integrity !== record.npmIntegrity,
    )
    .map(
      (entry) =>
        `${file}: npm audit cannot check ${entry.key} from ${entry.resolved ?? "an unknown source"}; ` +
        "use a registry version, or record a reviewed archive in support_matrix.json and check it here",
    );
}

/** Problems when the archive bytes differ from the recorded SHA-256 or npm integrity. */
export function archiveDigestProblems(bytes, record) {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  const problems = [];
  if (sha256 !== record.sha256) {
    problems.push(`${record.archiveUrl} has SHA-256 ${sha256}, but support_matrix.json records ${record.sha256}`);
  }
  if (integrity !== record.npmIntegrity) {
    problems.push(`${record.archiveUrl} has npm integrity ${integrity}, but support_matrix.json records ${record.npmIntegrity}`);
  }
  return problems;
}

function readJson(relative) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relative), "utf8"));
}

function trackedPaths() {
  const result = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(`git ls-files failed: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return result.stdout.split("\0").filter((file) => file !== "");
}

/**
 * The npm audit arguments for the lockfile in `directory`. --prefix makes npm
 * read that lockfile even when a parent folder is an npm workspace root.
 * Command-line flags win over every .npmrc file: --no-offline and --registry
 * keep a folder or user .npmrc from turning the audit off or sending it to
 * another registry. --no-legacy-peer-deps keeps the peer dependencies in the
 * tree that npm audits. --loglevel=silly logs the request lines that
 * auditProblems and requestProblems read, and --color=false keeps them plain.
 *
 * `workspaces` holds the workspace names of a workspace root, from
 * workspaceNames. Then the command line names the root and each workspace,
 * and turns workspaces on. Otherwise a workspace, workspaces, or
 * include-workspace-root setting in an .npmrc file could make npm audit one
 * workspace, only the workspaces, or only the root. In a folder without
 * workspaces, such a setting makes npm fail, or changes nothing.
 */
export function npmAuditArgs(directory, policy, workspaces = []) {
  const workspaceFlags =
    workspaces.length === 0
      ? []
      : ["--workspaces", ...workspaces.map((name) => `--workspace=${name}`), "--include-workspace-root"];
  return [
    "audit",
    "--package-lock-only",
    ...policy.flags,
    "--no-offline",
    `--registry=${REGISTRY}`,
    "--no-legacy-peer-deps",
    "--loglevel=silly",
    "--color=false",
    "--json",
    ...workspaceFlags,
    "--prefix",
    directory,
  ];
}

/**
 * The environment for npm, without npm_config_* variables. npm reads any
 * setting from them, and `npm run` exports the settings of the calling npm.
 */
export function npmEnvironment(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^npm_config_/i.test(name)));
}

/**
 * The locked packages that npm audit must ask the registry about under this
 * policy, as name@version: every entry with a version except the root, and,
 * for the CI policy, no development package. Links have no version. An alias
 * entry records the package's own name, which npm uses. When the set is
 * empty, npm sends no request, and its empty report is right.
 */
export function packagesInScope(lock, policy) {
  const omitsDev = policy.flags.includes("--omit=dev");
  const marker = "node_modules/";
  const nameOf = (key, entry) => {
    if (typeof entry.name === "string") {
      return entry.name;
    }
    const at = key.lastIndexOf(marker);
    return at === -1 ? path.posix.basename(key) : key.slice(at + marker.length);
  };
  return new Set(
    Object.entries(lock.packages)
      .filter(([key, entry]) => key !== "" && typeof entry.version === "string" && !(omitsDev && entry.dev === true))
      .map(([key, entry]) => `${nameOf(key, entry)}@${entry.version}`),
  );
}

/**
 * npm's warning and error lines. At --loglevel=silly the rest of the log is
 * long, and it names local paths and settings.
 */
function npmMessages(log) {
  return log
    .split("\n")
    .filter((line) => /^npm (?:warn|error|ERR!) /.test(line) && !line.includes("A complete log of this run"))
    .join("\n");
}

/**
 * The problems in one npm audit run: `run` is what spawnSync returned. A run
 * passes only when npm exits 0 with an audit report that has no advisory at
 * or above the policy's severity. When the lockfile has a package to audit,
 * npm's log must also show the pinned registry answering: an offline run
 * prints the same empty report as a clean one.
 */
export function auditProblems(run, policy, auditsAnything) {
  if (run.error !== undefined) {
    return [`npm audit did not start: ${run.error.message}`];
  }
  const log = run.stderr ?? "";
  const messages = npmMessages(log);
  const withMessages = messages === "" ? "" : `: ${messages}`;
  let report;
  try {
    report = JSON.parse(run.stdout);
  } catch {
    return [`npm audit exited ${run.status} without a JSON report${withMessages}`];
  }
  if (report?.error !== undefined) {
    // npm puts a registry failure in message and leaves the summary empty.
    const reason = [report.message, report.error?.summary, report.error?.detail, messages]
      .map((text) => (typeof text === "string" ? text.trim() : ""))
      .find((text) => text !== "");
    return [`npm audit failed: ${reason ?? JSON.stringify(report.error)}`];
  }
  if (report?.auditReportVersion !== 2 || typeof report.vulnerabilities !== "object" || report.vulnerabilities === null) {
    return ["npm audit printed JSON that is not a version 2 audit report; check this script against the npm in use"];
  }
  const blocking = SEVERITIES.slice(SEVERITIES.indexOf(policy.lowest));
  const findings = Object.entries(report.vulnerabilities)
    .filter(([, finding]) => blocking.includes(finding.severity))
    .map(([name, finding]) => {
      const advisories = (finding.via ?? [])
        .map((via) => (typeof via === "string" ? `through ${via}` : `${via.title} (${via.url})`))
        .join("; ");
      return `${finding.severity}: ${name} ${finding.range}: ${advisories}`;
    });
  if (findings.length > 0) {
    return findings;
  }
  if (run.status !== 0) {
    return [`npm audit exited ${run.status}${withMessages}`];
  }
  if (auditsAnything && !REGISTRY_ANSWER.test(log)) {
    return [
      `npm audit printed an empty report, but its log does not show ${REGISTRY} answering the advisory request; ` +
        "it may have run offline or against another registry",
    ];
  }
  return [];
}

/**
 * The packages that npm put in its bulk advisory request, as name@version,
 * read from its log at --loglevel=silly; null when the log holds no request
 * body. util.inspect quotes a name that is not a plain identifier.
 */
export function requestedPackages(log) {
  const lines = log.split("\n");
  const start = lines.findIndex((line) => line.startsWith(REQUEST_START));
  if (start === -1) {
    return null;
  }
  const end = lines[start].endsWith("}") ? start : lines.indexOf(REQUEST_END, start);
  if (end === -1) {
    return null;
  }
  const body = lines.slice(start, end + 1).join("\n");
  const sent = new Set();
  for (const [, quoted, plain, versions] of body.matchAll(/(?:'([^']+)'|([\w$]+)): \[([^\]]*)\]/g)) {
    for (const [, version] of versions.matchAll(/'([^']+)'/g)) {
      sent.add(`${quoted ?? plain}@${version}`);
    }
  }
  return sent;
}

/**
 * Problems when npm's advisory request left out a package that `expected`,
 * from packagesInScope, holds. npm then says nothing about that package,
 * whatever the reason: a file: dependency of a workspace root, a workspace
 * or peer setting, or one nobody has found yet. `fileLinks` holds the
 * root's file: dependencies from fileLinkedDependencies when the audit
 * passes workspace flags; the message then names them as the probable cause.
 * It does not check that the missing packages are their dependencies.
 */
export function requestProblems(log, expected, fileLinks = []) {
  const sent = requestedPackages(log);
  if (sent === null) {
    return expected.size === 0
      ? []
      : ["npm audit's log does not show the body of its advisory request; check this script against the npm in use"];
  }
  const missing = [...expected].filter((name) => !sent.has(name)).sort();
  if (missing.length === 0) {
    return [];
  }
  const shown = missing.length > 10 ? `${missing.slice(0, 10).join(", ")}, ...` : missing.join(", ");
  const one = fileLinks.length === 1;
  const cause =
    fileLinks.length === 0
      ? "an npm setting may narrow the audit"
      : `the probable cause is the file: dependenc${one ? "y" : "ies"} ${fileLinks.join(", ")} of this workspace root: ` +
        "with the workspace flags of this audit, npm leaves out the dependencies of a file: package. " +
        (one
          ? `If so, list the folder of ${fileLinks[0]} under workspaces in package.json, or install the package from the npm registry`
          : "If so, list their folders under workspaces in package.json, or install the packages from the npm registry");
  return [
    `npm audit left ${missing.length} locked package(s) in the policy's scope out of its advisory request: ${shown}; ${cause}`,
  ];
}

/**
 * The OK line for a passing run. `report` is npm's JSON report, `packages` is
 * the number of packages from packagesInScope, all of them in npm's advisory
 * request, and `workspaces` comes from workspaceNames. npm's own package
 * total counts every locked package, whatever the policy, and stays the same
 * when npm audits less, so the line does not use it.
 */
export function auditSummary(report, policy, packages, workspaces) {
  const found = report.metadata?.vulnerabilities ?? {};
  const counts = [...SEVERITIES].reverse().map((severity) => `${found[severity] ?? 0} ${severity}`).join(", ");
  const owners =
    workspaces.length === 0
      ? ""
      : ` of the root and its ${workspaces.length} workspace${workspaces.length === 1 ? "" : "s"}`;
  return `npm audit asked about all ${packages} locked package versions in ${policy.scope}${owners}, and found ${counts}`;
}

/**
 * Runs npm audit on the lockfile in `folder`, relative to the repository or
 * absolute. `packages` comes from packagesInScope, and `workspaces` from
 * workspaceNames. `fileLinks` comes from fileLinkedDependencies in a
 * workspace root, and is empty elsewhere: the workspace flags make npm leave
 * out the dependencies of a file: package.
 */
export function runAudit(folder, policy, packages, workspaces, fileLinks = []) {
  const directory = path.resolve(ROOT, folder);
  const run = spawnSync("npm", npmAuditArgs(directory, policy, workspaces), {
    cwd: directory,
    encoding: "utf8",
    env: npmEnvironment(process.env),
    maxBuffer: 256 * 1024 * 1024,
  });
  const problems = auditProblems(run, policy, packages.size > 0);
  if (problems.length === 0) {
    problems.push(...requestProblems(run.stderr ?? "", packages, fileLinks));
  }
  if (problems.length > 0) {
    return { problems };
  }
  return { problems, summary: auditSummary(JSON.parse(run.stdout), policy, packages.size, workspaces) };
}

/** Runs `action`, and once more after `delayMs` when it throws. */
export async function withOneRetry(action, delayMs) {
  try {
    return await action();
  } catch {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return action();
  }
}

/**
 * Downloads the reviewed archive. One retry after a short pause rides out a
 * brief network fault; the caller still compares every byte with the
 * recorded hashes.
 */
function downloadArchive(record) {
  return withOneRetry(async () => {
    const response = await fetch(record.archiveUrl, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) {
      throw new Error(`${record.archiveUrl} answered HTTP ${response.status}`);
    }
    return Buffer.from(await response.arrayBuffer());
  }, 3_000);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--full")) {
    console.error("usage: audit-lockfiles.mjs [--full]");
    return 2;
  }
  const policy = args[0] === "--full" ? POLICIES.full : POLICIES.ci;
  const record = readJson("support_matrix.json").toolchain.genesTooling;
  const { lockfiles, problems } = selectLockfiles(trackedPaths());
  for (const problem of problems) {
    console.error(`security-audit: ${problem}`);
  }
  const archiveUsers = [];

  for (const file of lockfiles) {
    const folder = path.posix.dirname(file);
    const lock = readJson(file);
    const manifest = readJson(path.posix.join(folder, "package.json"));
    const local = lockProblems(file, lock, manifest);
    if (local.length === 0) {
      const unaudited = unauditedPackages(lock);
      local.push(...reviewedArchiveProblems(file, unaudited, record));
      if (unaudited.length > 0 && local.length === 0) {
        archiveUsers.push(file);
      }
      const workspaces = workspaceNames(lock, manifest);
      local.push(...workspaces.problems.map((problem) => `${file}: ${problem}`));
      if (workspaces.problems.length === 0) {
        const fileLinks = workspaces.names.length === 0 ? [] : fileLinkedDependencies(lock);
        const audit = runAudit(folder, policy, packagesInScope(lock, policy), workspaces.names, fileLinks);
        local.push(...audit.problems.map((problem) => `${file}: ${problem}`));
        if (local.length === 0) {
          console.log(`security-audit: ${file}: OK: ${audit.summary}`);
        }
      }
    }
    for (const problem of local) {
      console.error(`security-audit: ${problem}`);
    }
    problems.push(...local);
  }

  if (archiveUsers.length > 0) {
    let digest;
    try {
      digest = archiveDigestProblems(await downloadArchive(record), record);
    } catch (error) {
      digest = [`cannot download ${record.archiveUrl} (2 tries): ${error.message}`];
    }
    for (const problem of digest) {
      console.error(`security-audit: ${problem}`);
    }
    problems.push(...digest);
    if (digest.length === 0) {
      console.log(
        `security-audit: ${record.name} ${record.version} (${archiveUsers.join(", ")}): OK: npm audit cannot check ` +
          "this GitHub Release archive; its bytes match the SHA-256 and npm integrity in support_matrix.json",
      );
    }
  }

  if (problems.length > 0) {
    console.error(`security-audit: FAILED: ${problems.length} problem(s), ${policy.scope}, ${policy.lowest} and above`);
    return 1;
  }
  console.log(
    `security-audit: OK: ${lockfiles.length} tracked lockfiles, ${policy.scope}, nothing at ${policy.lowest} severity or above`,
  );
  return 0;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
