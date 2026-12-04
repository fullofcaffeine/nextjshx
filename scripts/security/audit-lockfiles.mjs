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
const SEVERITIES = ["low", "moderate", "high", "critical"];
export const POLICIES = {
  ci: { flags: ["--omit=dev", "--audit-level=high"], lowest: "high", scope: "production dependencies" },
  full: { flags: ["--audit-level=moderate"], lowest: "moderate", scope: "all dependencies" },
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
 * Runs npm audit on the lockfile in `folder`, relative to the repository or
 * absolute. --prefix makes npm read that lockfile even when a parent folder
 * is an npm workspace root.
 */
export function runAudit(folder, policy) {
  const directory = path.resolve(ROOT, folder);
  const result = spawnSync(
    "npm",
    ["audit", "--package-lock-only", ...policy.flags, "--json", "--prefix", directory],
    { cwd: directory, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.error !== undefined) {
    return { problems: [`npm audit did not start: ${result.error.message}`] };
  }
  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    return { problems: [`npm audit exited ${result.status} without a JSON report: ${result.stderr.trim()}`] };
  }
  if (report.error !== undefined) {
    return { problems: [`npm audit failed: ${report.error.summary ?? JSON.stringify(report.error)}`] };
  }
  const found = report.metadata?.vulnerabilities ?? {};
  const blocking = SEVERITIES.slice(SEVERITIES.indexOf(policy.lowest));
  const problems = Object.entries(report.vulnerabilities ?? {})
    .filter(([, finding]) => blocking.includes(finding.severity))
    .map(([name, finding]) => {
      const advisories = (finding.via ?? [])
        .map((via) => (typeof via === "string" ? `through ${via}` : `${via.title} (${via.url})`))
        .join("; ");
      return `${finding.severity}: ${name} ${finding.range}: ${advisories}`;
    });
  if (result.status !== 0 && problems.length === 0) {
    problems.push(`npm audit exited ${result.status}: ${result.stderr.trim()}`);
  }
  const counts = [...SEVERITIES].reverse().map((severity) => `${found[severity] ?? 0} ${severity}`).join(", ");
  const total = report.metadata?.dependencies?.total ?? "?";
  return { problems, summary: `${total} packages locked; in ${policy.scope}, npm audit found ${counts}` };
}

async function downloadArchive(record) {
  const response = await fetch(record.archiveUrl, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) {
    throw new Error(`${record.archiveUrl} answered HTTP ${response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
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
      const audit = runAudit(folder, policy);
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
      digest = [`cannot download ${record.archiveUrl}: ${error.message}`];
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
