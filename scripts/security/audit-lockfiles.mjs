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
 * types, --no-offline, and the registry on the command line, which wins over
 * every .npmrc file, and npm gets no npm_config_* variables. An offline
 * `npm audit` prints the same empty report as a clean run, so a pass also
 * needs npm's log line that shows the registry answering.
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
// At --loglevel=http, npm logs each request with its status. These lines show
// that the pinned registry answered the advisory request (bulk, or the older
// quick endpoint that npm falls back to).
const REGISTRY_ANSWERS = [
  `POST 200 ${REGISTRY}-/npm/v1/security/advisories/bulk`,
  `POST 200 ${REGISTRY}-/npm/v1/security/audits/quick`,
];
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
 * another registry. --loglevel=http logs the request that auditProblems
 * looks for.
 */
export function npmAuditArgs(directory, policy) {
  return [
    "audit",
    "--package-lock-only",
    ...policy.flags,
    "--no-offline",
    `--registry=${REGISTRY}`,
    "--loglevel=http",
    "--json",
    "--prefix",
    directory,
  ];
}

/**
 * The environment for npm, without npm_config_* variables. npm reads any
 * setting from them, and `npm run` exports the settings of the calling npm.
 * A workspace setting there would audit one workspace of the root lockfile,
 * and no command-line flag undoes it.
 */
export function npmEnvironment(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^npm_config_/i.test(name)));
}

/**
 * Whether npm audit has a locked package to ask the registry about under
 * this policy. npm skips the root and packages without a version, and the CI
 * policy skips development packages. When there is none, npm sends no
 * request, and its empty report is right.
 */
export function auditsAnyPackage(lock, policy) {
  const omitsDev = policy.flags.includes("--omit=dev");
  return Object.entries(lock.packages).some(
    ([key, entry]) => key !== "" && typeof entry.version === "string" && !(omitsDev && entry.dev === true),
  );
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
  let report;
  try {
    report = JSON.parse(run.stdout);
  } catch {
    return [`npm audit exited ${run.status} without a JSON report: ${log.trim()}`];
  }
  if (report?.error !== undefined) {
    // npm puts a registry failure in message and leaves the summary empty.
    const reason = [report.message, report.error?.summary, report.error?.detail, log]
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
    return [`npm audit exited ${run.status}: ${log.trim()}`];
  }
  if (auditsAnything && !REGISTRY_ANSWERS.some((line) => log.includes(line))) {
    return [
      `npm audit printed an empty report, but its log does not show ${REGISTRY} answering the advisory request; ` +
        "it may have run offline or against another registry",
    ];
  }
  return [];
}

/**
 * Runs npm audit on the lockfile in `folder`, relative to the repository or
 * absolute. `auditsAnything` comes from auditsAnyPackage.
 */
export function runAudit(folder, policy, auditsAnything) {
  const directory = path.resolve(ROOT, folder);
  const run = spawnSync("npm", npmAuditArgs(directory, policy), {
    cwd: directory,
    encoding: "utf8",
    env: npmEnvironment(process.env),
    maxBuffer: 64 * 1024 * 1024,
  });
  const problems = auditProblems(run, policy, auditsAnything);
  if (problems.length > 0) {
    return { problems };
  }
  const { metadata } = JSON.parse(run.stdout);
  const found = metadata?.vulnerabilities ?? {};
  const counts = [...SEVERITIES].reverse().map((severity) => `${found[severity] ?? 0} ${severity}`).join(", ");
  const total = metadata?.dependencies?.total ?? "?";
  return { problems, summary: `${total} packages locked; in ${policy.scope}, npm audit found ${counts}` };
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
      const audit = runAudit(folder, policy, auditsAnyPackage(lock, policy));
      local.push(...audit.problems.map((problem) => `${file}: ${problem}`));
      if (local.length === 0) {
        console.log(`security-audit: ${file}: OK: ${audit.summary}`);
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
