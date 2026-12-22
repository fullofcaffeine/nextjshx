#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import Ajv2020 from "ajv/dist/2020.js";

import {
  findReviewedPinDrift,
  findStagedUnmanagedVersionCopies,
  findUnmanagedVersionCopies,
  PINS,
  planVersionSync,
  unmanagedCopiesProblem,
  writeVersionSync
} from "./next-version.mjs";
import { runNextVersionControls } from "./next-version-controls.mjs";
import { describeNodeSupport, nodeSupportFrom, nodeSupportProblem, runNodeSupportControls, untestedLtsMajors } from "./node-version.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, "../..");
const MATRIX_PATH = path.join(ROOT, "support_matrix.json");
const SCHEMA_PATH = path.join(ROOT, "schemas/support-matrix.schema.json");
const DOC_PATH = path.join(ROOT, "docs/compatibility.md");
const NVMRC_PATH = path.join(ROOT, ".nvmrc");
const RUNTIME_ROOTS = ["src", "runtime", "packages", "lib"];
const SOURCE_EXTENSIONS = new Set([
  ".hx",
  ".hxml",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx"
]);

class MatrixFailure extends Error {}

function relativeLabel(filePath) {
  return path.relative(ROOT, filePath).split(path.sep).join("/");
}

function readText(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (error) {
    throw new MatrixFailure(`cannot read ${relativeLabel(filePath)}: ${error.message}`);
  }
}

function readJson(filePath) {
  try {
    return JSON.parse(readText(filePath));
  } catch (error) {
    if (error instanceof MatrixFailure) {
      throw error;
    }
    throw new MatrixFailure(`invalid JSON in ${relativeLabel(filePath)}: ${error.message}`);
  }
}

function formatAjvErrors(errors) {
  return (errors ?? [])
    .map((error) => `${error.instancePath || "/"} ${error.message}`)
    .join("; ");
}

function npmScriptName(command) {
  const match = /^npm run ([a-z0-9:-]+)$/.exec(command);
  return match?.[1] ?? null;
}

function stableRangeContains(range, version) {
  const match = /^([0-9]+)\.([0-9]+)\.x$/.exec(range);
  if (match === null) {
    return false;
  }
  const [major, minor] = version.split(".");
  return major === match[1] && minor === match[2];
}

function listSourceFiles(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSourceFiles(entryPath));
    } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      files.push(entryPath);
    }
  }
  return files;
}

function assertNoRuntimeSiblingPaths(matrix) {
  const forbidden = new Set(
    Object.values(matrix.sourceOracles).flatMap((oracle) => oracle.candidates)
  );
  const leaks = [];
  for (const rootName of RUNTIME_ROOTS) {
    const runtimeRoot = path.join(ROOT, rootName);
    if (!fs.existsSync(runtimeRoot)) {
      continue;
    }
    for (const filePath of listSourceFiles(runtimeRoot)) {
      const source = readText(filePath);
      for (const candidate of forbidden) {
        if (source.includes(candidate)) {
          leaks.push(`${relativeLabel(filePath)} contains ${candidate}`);
        }
      }
    }
  }
  if (leaks.length > 0) {
    throw new MatrixFailure(
      `sibling checkout paths are tooling-only and cannot appear in runtime/library code: ${leaks.join(", ")}`
    );
  }
}

function assertSemanticContract(matrix) {
  const packageJson = readJson(path.join(ROOT, "package.json"));
  const haxerc = readJson(path.join(ROOT, ".haxerc"));
  const { node, haxe, typescript, genesTooling } = matrix.toolchain;
  const { next, react, genesTs } = matrix.framework;

  if (packageJson.engines?.node !== node.engine) {
    throw new MatrixFailure(
      `package.json engines.node must match support_matrix.json (${node.engine})`
    );
  }
  if (haxerc.version !== haxe.version) {
    throw new MatrixFailure(
      `.haxerc version must match support_matrix.json (${haxe.version})`
    );
  }
  if (node.engine !== `>=${node.minimumVersion}`) {
    throw new MatrixFailure("Node engine and minimumVersion disagree");
  }
  if (!node.ciVersions.includes(node.minimumVersion)) {
    throw new MatrixFailure("Node CI versions must include minimumVersion");
  }
  if (!node.ciVersions.includes(node.currentLts.version)) {
    throw new MatrixFailure("Node CI versions must include currentLts.version");
  }
  // Test lanes accept any patch of these majors (scripts/compat/node-version.mjs),
  // so the development baseline must be one of the releases they accept.
  const baselineProblem = nodeSupportProblem(node.baselineVersion, nodeSupportFrom(node));
  if (baselineProblem !== null) {
    throw new MatrixFailure(`Node baselineVersion is not a supported release: ${baselineProblem}`);
  }
  if (readText(NVMRC_PATH) !== `${node.baselineVersion}\n`) {
    throw new MatrixFailure(`.nvmrc must hold only toolchain.node.baselineVersion (${node.baselineVersion}) and a newline`);
  }
  if (!stableRangeContains(next.stable.range, next.stable.version)) {
    throw new MatrixFailure(
      "Next stable exact version is outside its declared range; edit framework.next.stable.range too"
    );
  }
  if (next.stable.nodeEngine !== node.engine) {
    throw new MatrixFailure("Next stable Node engine and project Node engine disagree");
  }
  if (react.version !== react.domVersion) {
    throw new MatrixFailure("React and React DOM exact versions must remain aligned");
  }
  if (genesTs.haxeVersion !== haxe.version) {
    throw new MatrixFailure("genes-ts and project Haxe versions disagree");
  }
  if (!genesTs.typescriptSpec.endsWith(`@${typescript.version}`)) {
    throw new MatrixFailure("genes-ts TypeScript spec and workspace TypeScript pin disagree");
  }
  const packageLock = readJson(path.join(ROOT, "package-lock.json"));
  const declaredTooling = packageJson.devDependencies?.[genesTooling.name];
  const lockedTooling = packageLock.packages?.[`node_modules/${genesTooling.name}`];
  if (declaredTooling !== genesTooling.archiveUrl) {
    throw new MatrixFailure("package.json must use the exact Genes tooling archive URL");
  }
  if (
    lockedTooling?.version !== genesTooling.version ||
    lockedTooling?.resolved !== genesTooling.archiveUrl ||
    lockedTooling?.integrity !== genesTooling.npmIntegrity
  ) {
    throw new MatrixFailure("package-lock.json must pin the reviewed Genes tooling archive");
  }

  const lanes = new Map(matrix.lanes.map((lane) => [lane.id, lane]));
  if (lanes.size !== matrix.lanes.length) {
    throw new MatrixFailure("support lane ids must be unique");
  }
  const stableLane = lanes.get("stable-package");
  const upstreamLane = lanes.get("source-upstream");
  if (stableLane?.required !== true || upstreamLane?.required !== false) {
    throw new MatrixFailure("stable-package must be required and source-upstream optional");
  }

  const expectedCommon = {
    react: react.version,
    reactDom: react.domVersion,
    typescript: typescript.version,
    haxe: haxe.version,
    genesTs: genesTs.version
  };
  for (const [laneName, lane] of lanes) {
    for (const [field, expected] of Object.entries(expectedCommon)) {
      if (lane.versions[field] !== expected) {
        throw new MatrixFailure(`${laneName} ${field} must be ${expected}`);
      }
    }
    for (const command of lane.commands.implemented) {
      const script = npmScriptName(command);
      if (script === null || typeof packageJson.scripts?.[script] !== "string") {
        throw new MatrixFailure(`${laneName} implemented command does not exist: ${command}`);
      }
    }
  }
  if (stableLane.versions.next !== next.stable.version) {
    throw new MatrixFailure(
      "stable-package lane and Next stable version disagree; run npm run next:sync-version"
    );
  }
  if (upstreamLane.versions.next !== next.upstream.version) {
    throw new MatrixFailure("source-upstream lane and Next upstream version disagree");
  }

  if (stableLane.status === "verified") {
    const requiredEvidence = [
      "npm run test:fixture:next-stable",
      "npm run test:fixture:next-stable:turbopack",
      "npm run test:fixture:next-stable:webpack",
      "npm run test:fixture:next-stable:smoke"
    ];
    for (const command of requiredEvidence) {
      if (!stableLane.commands.implemented.includes(command)) {
        throw new MatrixFailure(`verified stable-package lane lost evidence: ${command}`);
      }
      if (stableLane.commands.planned.includes(command)) {
        throw new MatrixFailure(`verified stable-package evidence remains planned: ${command}`);
      }
    }
    const expectedBundlers = ["turbopack", "webpack"];
    if (
      stableLane.versions.bundlers.length !== expectedBundlers.length ||
      expectedBundlers.some((bundler) => !stableLane.versions.bundlers.includes(bundler))
    ) {
      throw new MatrixFailure(
        "verified stable-package lane must cover turbopack and webpack"
      );
    }
  }
  if (upstreamLane.versions.bundlers.length !== 0) {
    throw new MatrixFailure(
      "source-upstream is declaration evidence and must not claim a production bundler"
    );
  }

  const genesIdentity = matrix.sourceOracles.genesTs.identity;
  for (const field of ["name", "version", "commit", "haxeVersion", "typescriptSpec"]) {
    if (genesIdentity[field] !== genesTs[field]) {
      throw new MatrixFailure(`genes-ts oracle identity disagrees on ${field}`);
    }
  }
  const nextIdentity = matrix.sourceOracles.nextUpstream.identity;
  if (
    nextIdentity.version !== next.upstream.version ||
    nextIdentity.commit !== next.upstream.commit ||
    nextIdentity.nodeEngine !== node.engine ||
    nextIdentity.typescriptVersion !== typescript.version
  ) {
    throw new MatrixFailure("Next upstream oracle identity disagrees with the matrix");
  }
  const followUpKeys = new Set();
  for (const followUp of next.upstream.followUps) {
    const key = `${followUp.code}\0${followUp.module}\0${followUp.export}`;
    if (followUpKeys.has(key)) {
      throw new MatrixFailure(
        `Next upstream follow-up mapping is duplicated for ${followUp.module}.${followUp.export} ${followUp.code}`
      );
    }
    followUpKeys.add(key);
  }

  for (const [name, oracle] of Object.entries(matrix.sourceOracles)) {
    for (const candidate of oracle.candidates) {
      if (path.isAbsolute(candidate) || !candidate.startsWith("../")) {
        throw new MatrixFailure(`${name} candidate must be a repository-relative sibling path`);
      }
    }
  }
  assertNoRuntimeSiblingPaths(matrix);
}

/** The `{ next, react }` versions that `matrix` pins, read through PINS. */
function pinnedVersions(matrix) {
  return Object.fromEntries(Object.entries(PINS).map(([pin, { read }]) => [pin, read(matrix)]));
}

/** Names each pin and its version, such as "Next 1.2.3 and React 4.5.6", for `versions`. */
function describePins(versions) {
  return proseList(Object.entries(versions).map(([pin, version]) => `${PINS[pin].name} ${version}`));
}

/**
 * Fails when any copy of the pinned Next or React version disagrees with
 * support_matrix.json, naming each file and the command that fixes it.
 */
function assertVersionCopies(matrix) {
  const versions = pinnedVersions(matrix);
  const plan = planVersionSync(ROOT, versions);
  const problems = [...plan.errors];
  problems.push(...plan.changes.map(
    (change) =>
      `${change.file} holds ${[...new Set(change.stale)].join(", ")} (${change.labels.join("; ")}); run npm run next:sync-version`
  ));
  problems.push(...findReviewedPinDrift(ROOT, versions));
  for (const [pin, version] of Object.entries(versions)) {
    const unmanaged = findUnmanagedVersionCopies(ROOT, version, plan.managedCounts[pin]);
    if (unmanaged.length > 0) {
      problems.push(unmanagedCopiesProblem(pin, version, unmanaged));
    }
  }
  if (problems.length > 0) {
    throw new MatrixFailure(
      `version copies disagree with support_matrix.json (${describePins(versions)}):\n  - ${problems.join("\n  - ")}`
    );
  }
}

function markdownCell(value) {
  return String(value).replaceAll("|", "\\|");
}

/** Joins `items` as prose: "a", "a and b", or "a, b, and c". */
function proseList(items) {
  return items.length <= 2 ? items.join(" and ") : `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}

/**
 * Says that `engines` admits Node majors that no CI job or lane tests. The
 * engine is the Next.js floor (assertSemanticContract), so it has no upper
 * bound, and the lanes accept only the majors of `ciVersions`.
 */
function describeUntestedNode(node) {
  const support = nodeSupportFrom(node);
  const examples = untestedLtsMajors(support).map((major) => `Node ${major}`);
  const others = examples.length === 0 ? "majors that CI does not test" : `untested majors such as ${proseList(examples)}`;
  return `\`engines\` in \`package.json\` is \`${node.engine}\`, the Node floor of the pinned Next.js release, so npm accepts every later Node release, including ${others}. CI runs the stable-package lane on Node ${proseList(node.ciVersions)}, and the test lanes accept only ${describeNodeSupport(support)}. To support another major, add it to \`toolchain.node.ciVersions\`, the stable-package lane, and the Node matrix in \`.github/workflows/governance.yml\`. The Node ${node.minimumVersion} floor does not apply to the applications in \`examples/\`: they pin ESLint 10, which asks for Node 20.19 or newer, and CI builds and tests them only on the baseline, Node ${node.baselineVersion}. For the lint packages of your own application, see [React Hooks lint](cli.md#react-hooks-lint).`;
}

function renderCompatibilityDoc(matrix) {
  const { node, haxe, typescript, genesTooling } = matrix.toolchain;
  const { next, react, genesTs } = matrix.framework;
  const lines = [
    "<!-- Generated by scripts/compat/support-matrix.mjs. Edit support_matrix.json, then run npm run support:docs. -->",
    "",
    "# Compatibility baseline",
    "",
    `This document is derived from [support_matrix.json](../support_matrix.json), schema version ${matrix.schemaVersion}. The machine-readable matrix is the source of truth.`,
    "",
    `Repository status: **${matrix.releaseStatus}**. ${matrix.evidencePolicy.supportMeaning}`,
    "",
    "## Exact baseline",
    "",
    "| Component | Exact baseline | Notes |",
    "| --- | --- | --- |",
    `| Next.js stable | ${next.stable.version} (${next.stable.range}) | Required package lane; Node ${next.stable.nodeEngine}. |`,
    `| React / React DOM | ${react.version} / ${react.domVersion} | React ${react.majorLane} primary lane. |`,
    `| TypeScript | ${typescript.version} | ${markdownCell(typescript.selection)} |`,
    `| Haxe | ${haxe.version} | Pinned by \`${haxe.config}\`. |`,
    `| genes-ts | ${genesTs.version} at \`${genesTs.commit}\` | ${markdownCell(genesTs.baselineReason)} |`,
    `| @genes-ts/tooling | ${genesTooling.version} from [GitHub Release](${genesTooling.releaseUrl}) | npm installs the exact archive. It is not published to the npm registry. SHA-256: \`${genesTooling.sha256}\`. |`,
    `| Node.js | floor ${node.minimumVersion}; baseline ${node.baselineVersion}; current LTS ${node.currentLts.version} (${node.currentLts.codename}) | CI contract: ${node.ciVersions.join(", ")}. Test lanes accept ${describeNodeSupport(nodeSupportFrom(node))}. \`.nvmrc\` names the baseline. |`,
    "",
    describeUntestedNode(node),
    "",
    "## Evidence lanes",
    "",
    "| Lane | Required | Status | Next.js | Node.js | Bundlers | Implemented evidence | Owning bead |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |"
  ];
  for (const lane of matrix.lanes) {
    lines.push(
      `| ${lane.id} | ${lane.required ? "yes" : "no"} | ${lane.status} | ${lane.versions.next} | ${lane.versions.node.join(", ")} | ${lane.versions.bundlers.length === 0 ? "declarations only" : lane.versions.bundlers.join(", ")} | ${lane.commands.implemented.map((command) => `\`${command}\``).join(", ")} | \`${lane.completionIssue}\` |`
    );
  }
  lines.push(
    "",
    "A `declared` lane has reproducible identities and contract checks but no framework support claim. An `observed` upstream lane has either a matching read-only source oracle or an exact published canary package identity and remains non-blocking declaration evidence. A lane becomes `verified` only after its real Next build and smoke evidence pass.",
    "",
    "Planned fixture commands:",
    ""
  );
  for (const lane of matrix.lanes) {
    for (const command of lane.commands.planned) {
      lines.push(`- \`${command}\` (${lane.id}, owned by \`${lane.completionIssue}\`)`);
    }
  }

  lines.push(
    "",
    "## Changing the Next.js version",
    "",
    "`framework.next.stable.version` in `support_matrix.json` is the only Next.js version a person edits. Scripts import it as `NEXT_VERSION` from `scripts/compat/next-version.mjs`, and CLI tests import the CLI's `NEXT_VERSION`. A patch or minor bump has these steps:",
    "",
    "1. Edit `framework.next.stable.version`. For a minor bump, also edit `framework.next.stable.range`.",
    "2. Run `npm run next:sync-version`. It rewrites the managed Next copies: the stable-package lane, every `next` and `@next/*` pin in the npm `package.json` files, the CLI identity module, the Haxe segment-config reviewed release, the public-entrypoint allowlist, the plan snapshots, and this document. The Haxe test fixtures hold no copy: `tests/support/nextjshx_fixture/FixtureToolchain.hx` reads their toolchain identity from `support_matrix.json` while Haxe compiles. Add `--dry-run` to list the files without writing them. It writes nothing when a copy has lost its managed shape or the matrix fails its checks.",
    "3. Run `npm install` to regenerate `package-lock.json`. Then set the version and integrity of the reviewed `@next/mdx` entry in `config/package-integrations.json` from the lockfile.",
    "4. Run `npm run surface:next:update` and review the new public surface (see [binding-policy.md](binding-policy.md)). Then set `reviewedSurfaceHash` to the new surface hash in `config/next-binding-overrides.json`, `config/next-binding-implementations.json`, and `tests/snapshots/next-binding-overrides-v1.json`. Until you do, `npm run bindings:next:update` refuses with `override review is pinned to …, but the surface is …`. Then run `npm run bindings:next:update`. This first bindings run refuses and prints the drift report, the from and to IR hashes, and the change classifications. Review that report, including each changed referenced type and the exports that reach it, and append an `acceptedTransitions` entry with those hashes, classifications, the owning bead, and a reason to `config/next-binding-overrides.json`. Then run `npm run bindings:next:update` again to regenerate the IR, the generated externs, and the drift report.",
    "5. Bump each benchmark twin by hand, because `next:sync-version` does not rewrite it and lists it as a TODO. In `benchmarks/field-ledger-ts` and `benchmarks/commerce-ts`, set `next`, `react`, and `react-dom` to the pins of the twin's Haxe app, and `eslint-config-next` (the twin's lint) to the same version as `next`. Then run `npm install` there. The twins are frozen benchmark inputs, so this step needs design-reviewer sign-off. Run `npm run benchmark:freeze:update`, add a row for the new manifest SHA-256 with `pending review` to the Freeze table in `docs/dx-benchmark.md`, and commit it with the bump. After the design reviewer approves that commit, put the verdict in the row in a second commit, and push both together: CI and pre-push accept only a verdict. Until the manifest is updated, `npm run benchmark:freeze:check` fails and names each changed twin file.",
    "6. On macOS, run `npm run test:dev`. CI runs only on Linux, so this local run is the only check that Turbopack serves Haxe edits under `nextjshx dev` on macOS. With an older Next pin, Turbopack once missed an edit there (see [`dev`](cli.md#dev)).",
    "",
    "## Changing the React version",
    "",
    "`framework.react.version` in `support_matrix.json` is the only React version a person edits. `react`, `react-dom`, and `react-is` always use this version. Scripts import it as `REACT_VERSION` from `scripts/compat/next-version.mjs`, and CLI tests import the CLI's `REACT_VERSION`. A bump has these steps:",
    "",
    "1. Make sure that the pinned Next.js release accepts the new React release: `framework.next.stable.reactPeer` and `reactDomPeer` hold its peer ranges. Then edit `framework.react.version`.",
    "2. Run `npm run next:sync-version`. It rewrites the managed React copies: `framework.react.domVersion`, the `react` and `reactDom` of each lane, every `react`, `react-dom`, and `react-is` pin in the npm `package.json` files, the CLI identity module, and this document. It changes a Next copy only when `framework.next.stable.version` changed too.",
    "3. When `@types/react` and `@types/react-dom` have a release for the new React minor, set it in the root `package.json`, in `examples/showcase-ui/package.json`, and in the expected versions of `scripts/fixtures/next-stable.mjs`. The sync does not rewrite these pins, because their patch numbers differ from React's.",
    "4. Run `npm install` to regenerate `package-lock.json`.",
    "5. Bump each benchmark twin as step 5 of [Changing the Next.js version](#changing-the-nextjs-version) says. The sync lists each twin as a TODO.",
    "",
    "`npm run test:support-matrix` fails when a copy disagrees with the matrix, and when a tracked file repeats the current Next or React version outside the managed copies and the declared generated or historical files.",
    "",
    "Dependabot opens no version updates for `next`, `@next/*`, `react`, `react-dom`, or `react-is`, because each bump must move all copies together. Instead, the nightly Governance run calls `npm run drift:releases`. It reads the `latest` tag of `next` and `react` from the public npm registry, and it fails, without blocking, when one is newer than this matrix. Its message names these steps. A newer React counts only when the installed `next` accepts it in its `peerDependencies.react`; otherwise the message says that the React upgrade waits for Next. A prerelease tag, a registry error, or a timeout gives only a warning. It never edits a file.",
    "",
    "## Read-only source discovery",
    "",
    "Sibling repositories are optional tooling oracles. They are never runtime dependencies and their paths may not be hardcoded in library code.",
    ""
  );
  for (const [name, oracle] of Object.entries(matrix.sourceOracles)) {
    lines.push(
      `- **${name}:** set \`${oracle.environmentVariable}\`, or use ${oracle.candidates.map((candidate) => `\`${candidate}\``).join(" then ")}. Expected commit: \`${oracle.identity.commit}\`.`
    );
  }
  lines.push(
    "",
    "Commands:",
    "",
    "```sh",
    "npm run test:support-matrix",
    "npm run support:discover",
    "npm run support:require-genes",
    "npm run support:require-upstream",
    "npm run drift:next:stable",
    "npm run drift:next:upstream",
    "```",
    "",
    "The baseline and stable-drift checks are deterministic and require no sibling checkout. Discovery reports missing checkouts as actionable, non-fatal diagnostics. The two `require` commands opt into fail-closed source-oracle lanes. Explicit environment overrides take precedence over default candidates. `drift:next:upstream` uses the exact clean source checkout by default; CI may provide an exact published canary package root with `NEXTJSHX_NEXT_PACKAGE_DIR`. Candidate reports never rewrite the checked stable baseline.",
    "",
    "Pinned upstream drift follow-ups:",
    ""
  );
  for (const followUp of next.upstream.followUps) {
    lines.push(
      `- \`${followUp.code}\` for \`${followUp.module}.${followUp.export}\` → \`${followUp.issue}\``
    );
  }
  if (next.upstream.followUps.length === 0) {
    lines.push("- None recorded for the pinned upstream version.");
  }
  lines.push(
    "",
    "## Runtime and bundler scope",
    "",
    "| Kind | Name | Status | Reason |",
    "| --- | --- | --- | --- |"
  );
  for (const item of matrix.scope.runtimes) {
    lines.push(`| Runtime | ${item.name} | ${item.status} | ${markdownCell(item.reason)} |`);
  }
  for (const item of matrix.scope.bundlers) {
    lines.push(`| Bundler | ${item.name} | ${item.status} | ${markdownCell(item.reason)} |`);
  }
  lines.push("", "Included in the initial product boundary:", "");
  for (const item of matrix.scope.included) {
    lines.push(`- ${item}`);
  }
  lines.push("", "Explicit exclusions:", "");
  for (const item of matrix.scope.exclusions) {
    lines.push(`- ${item}`);
  }
  lines.push("");
  return lines.join("\n");
}

/** Validates only the schema of `matrix`, which defaults to support_matrix.json. */
function loadSchemaValidMatrix(matrix = readJson(MATRIX_PATH)) {
  const schema = readJson(SCHEMA_PATH);
  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
    validateFormats: false
  });
  const validate = ajv.compile(schema);
  if (!validate(matrix)) {
    throw new MatrixFailure(`support_matrix.json violates its schema: ${formatAjvErrors(validate.errors)}`);
  }
  return matrix;
}

function loadValidatedMatrix({ checkDocs = true, checkVersionCopies = false } = {}) {
  const matrix = loadSchemaValidMatrix();
  assertSemanticContract(matrix);
  if (checkVersionCopies) {
    assertVersionCopies(matrix);
  }
  if (checkDocs) {
    const expected = renderCompatibilityDoc(matrix);
    const actual = readText(DOC_PATH);
    if (actual !== expected) {
      throw new MatrixFailure(
        "docs/compatibility.md is stale; run npm run support:docs and review the generated diff"
      );
    }
  }
  return matrix;
}

function runGit(directory, args) {
  const result = spawnSync("git", args, {
    cwd: directory,
    encoding: "utf8",
    timeout: 30_000
  });
  if (result.error !== undefined || result.status !== 0) {
    const detail =
      result.error?.message ?? (result.stderr.trim() || `exit ${result.status}`);
    throw new MatrixFailure(`cannot inspect source oracle Git identity: ${detail}`);
  }
  return result.stdout.trim();
}

function resolveOracle(name, oracle) {
  const override = process.env[oracle.environmentVariable];
  if (override !== undefined && override.trim() !== "") {
    const absolutePath = path.resolve(ROOT, override);
    if (!fs.existsSync(absolutePath)) {
      throw new MatrixFailure(
        `${oracle.environmentVariable} is set but does not name an existing checkout`
      );
    }
    return {
      name,
      absolutePath,
      displayPath: `<${oracle.environmentVariable}>`,
      source: `environment:${oracle.environmentVariable}`,
      preferredMissing: false
    };
  }

  for (const [index, candidate] of oracle.candidates.entries()) {
    const absolutePath = path.resolve(ROOT, candidate);
    if (fs.existsSync(absolutePath)) {
      return {
        name,
        absolutePath,
        displayPath: candidate,
        source: `candidate:${candidate}`,
        preferredMissing: index > 0
      };
    }
  }
  return null;
}

function assertRequiredFiles(resolved, oracle) {
  if (!fs.statSync(resolved.absolutePath).isDirectory()) {
    throw new MatrixFailure(`${resolved.displayPath} is not a directory`);
  }
  const missing = oracle.requiredFiles.filter(
    (relative) => !fs.existsSync(path.join(resolved.absolutePath, relative))
  );
  if (missing.length > 0) {
    throw new MatrixFailure(
      `${resolved.displayPath} is missing oracle files: ${missing.join(", ")}`
    );
  }
}

function assertCleanTrackedCheckout(resolved) {
  const status = runGit(resolved.absolutePath, [
    "status",
    "--porcelain",
    "--untracked-files=no"
  ]);
  if (status !== "") {
    throw new MatrixFailure(
      `${resolved.displayPath} has tracked changes; source-oracle evidence must come from an exact read-only commit`
    );
  }
}

function inspectGenesTs(resolved, oracle) {
  assertRequiredFiles(resolved, oracle);
  assertCleanTrackedCheckout(resolved);
  const haxelib = readJson(path.join(resolved.absolutePath, "haxelib.json"));
  const packageJson = readJson(path.join(resolved.absolutePath, "package.json"));
  const haxerc = readJson(path.join(resolved.absolutePath, ".haxerc"));
  const actual = {
    name: haxelib.name,
    version: haxelib.version,
    commit: runGit(resolved.absolutePath, ["rev-parse", "HEAD"]),
    haxeVersion: haxerc.version,
    typescriptSpec: packageJson.devDependencies?.typescript
  };
  for (const [field, expected] of Object.entries(oracle.identity)) {
    if (actual[field] !== expected) {
      throw new MatrixFailure(
        `${resolved.displayPath} genes-ts ${field} is ${actual[field] ?? "<missing>"}, expected ${expected}`
      );
    }
  }
  return actual;
}

function inspectNextUpstream(resolved, oracle) {
  assertRequiredFiles(resolved, oracle);
  assertCleanTrackedCheckout(resolved);
  const packageJson = readJson(
    path.join(resolved.absolutePath, "packages/next/package.json")
  );
  const actual = {
    version: packageJson.version,
    commit: runGit(resolved.absolutePath, ["rev-parse", "HEAD"]),
    nodeEngine: packageJson.engines?.node,
    typescriptVersion: packageJson.devDependencies?.typescript
  };
  for (const [field, expected] of Object.entries(oracle.identity)) {
    if (actual[field] !== expected) {
      throw new MatrixFailure(
        `${resolved.displayPath} Next upstream ${field} is ${actual[field] ?? "<missing>"}, expected ${expected}`
      );
    }
  }
  return actual;
}

function missingDiagnostic(name, oracle) {
  const candidates = oracle.candidates.map((candidate) => `\`${candidate}\``);
  const preferred = candidates[0];
  const alternatives =
    candidates.length > 1 ? `; recognized fallback: ${candidates.slice(1).join(", ")}` : "";
  return `${name} checkout not found. Set ${oracle.environmentVariable} or place a read-only checkout at ${preferred}${alternatives}. Stable-package checks remain available.`;
}

function discover(matrix, { requireGenes, requireUpstream, json }) {
  const diagnostics = [];
  const results = {};
  const definitions = [
    ["genesTs", matrix.sourceOracles.genesTs, requireGenes, inspectGenesTs],
    [
      "nextUpstream",
      matrix.sourceOracles.nextUpstream,
      requireUpstream,
      inspectNextUpstream
    ]
  ];

  for (const [name, oracle, required, inspect] of definitions) {
    const resolved = resolveOracle(name, oracle);
    if (resolved === null) {
      const diagnostic = missingDiagnostic(name, oracle);
      diagnostics.push({ level: required ? "error" : "info", message: diagnostic });
      results[name] = {
        available: false,
        required
      };
      continue;
    }
    if (resolved.preferredMissing) {
      diagnostics.push({
        level: "info",
        message: `${name} preferred checkout ${oracle.candidates[0]} is absent; using recognized fallback ${resolved.displayPath}.`
      });
    }
    let identity;
    try {
      identity = inspect(resolved, oracle);
    } catch (error) {
      if (required) {
        throw error;
      }
      diagnostics.push({
        level: "info",
        message: `${name} checkout was ignored because it does not match the configured oracle: ${error.message}`
      });
      results[name] = {
        available: false,
        required,
        reason: "identity-mismatch"
      };
      continue;
    }
    results[name] = {
      available: true,
      required,
      path: resolved.displayPath,
      source: resolved.source,
      trackedWorktree: "clean",
      identity
    };
  }

  const output = {
    matrix: "support_matrix.json",
    stablePackageLane: {
      available: true,
      required: true,
      nextVersion: matrix.framework.next.stable.version
    },
    sourceOracles: results,
    diagnostics
  };
  if (json) {
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  } else {
    console.log(
      `[support] stable-package: declared Next.js ${matrix.framework.next.stable.version}`
    );
    for (const [name, result] of Object.entries(results)) {
      if (result.available) {
        console.log(
          `[support] ${name}: matched ${result.path} at ${result.identity.commit}`
        );
      }
    }
    for (const diagnostic of diagnostics) {
      const stream = diagnostic.level === "error" ? console.error : console.log;
      stream(`[support] ${diagnostic.level.toUpperCase()}: ${diagnostic.message}`);
    }
  }

  if (diagnostics.some((diagnostic) => diagnostic.level === "error")) {
    throw new MatrixFailure("one or more required source oracles are unavailable");
  }
}

function parseOptions(args) {
  const options = {
    requireGenes: false,
    requireUpstream: false,
    json: false
  };
  for (const arg of args) {
    if (arg === "--require-genes") {
      options.requireGenes = true;
    } else if (arg === "--require-upstream") {
      options.requireUpstream = true;
    } else if (arg === "--json") {
      options.json = true;
    } else {
      throw new MatrixFailure(`unknown option: ${arg}`);
    }
  }
  return options;
}

function main() {
  const [command = "check", ...args] = process.argv.slice(2);
  if (command === "check") {
    if (args.length > 0) {
      throw new MatrixFailure("check does not accept options");
    }
    const matrix = loadValidatedMatrix({ checkVersionCopies: true });
    const controls = runNextVersionControls(ROOT, pinnedVersions(matrix));
    const nodeControls = runNodeSupportControls(matrix.toolchain.node);
    console.log(
      `support-matrix: OK: schema v${matrix.schemaVersion}, Next.js ${matrix.framework.next.stable.version} and React ${matrix.framework.react.version} in ${controls.managed} managed files with ${controls.controls} sync controls, Node ${matrix.toolchain.node.ciVersions.join("/")} with ${nodeControls} lane-rule controls, Haxe ${matrix.toolchain.haxe.version}, genes-ts ${matrix.framework.genesTs.version}`
    );
    return;
  }
  if (command === "check-staged") {
    // The pre-commit hook runs this for every staged path. It reads the staged
    // files from the Git index and skips the schema checks, so it stays fast;
    // the check command above runs the same rule on every tracked file.
    if (args.length > 0) {
      throw new MatrixFailure("check-staged does not accept options");
    }
    const results = findStagedUnmanagedVersionCopies(ROOT);
    const problems = results
      .filter(({ findings }) => findings.length > 0)
      .map(({ pin, version, findings }) => unmanagedCopiesProblem(pin, version, findings));
    if (problems.length > 0) {
      throw new MatrixFailure(problems.join("\n"));
    }
    const pinned = describePins(Object.fromEntries(results.map(({ pin, version }) => [pin, version])));
    console.log(`support-matrix: OK: no staged file holds an unmanaged copy of ${pinned}`);
    return;
  }
  if (command === "docs") {
    if (args.length !== 1 || args[0] !== "--write") {
      throw new MatrixFailure("docs requires --write");
    }
    const matrix = loadValidatedMatrix({ checkDocs: false });
    fs.writeFileSync(DOC_PATH, renderCompatibilityDoc(matrix), "utf8");
    console.log("support-matrix: wrote docs/compatibility.md");
    return;
  }
  if (command === "controls") {
    if (args.length > 0) {
      throw new MatrixFailure("controls does not accept options");
    }
    const controls = runNextVersionControls(ROOT, pinnedVersions(loadSchemaValidMatrix()));
    console.log(
      `support-matrix: OK: ${controls.controls} version sync controls over ${controls.managed} managed files`
    );
    return;
  }
  if (command === "sync-next") {
    const dryRun = args.length === 1 && args[0] === "--dry-run";
    if (args.length > 1 || (args.length === 1 && !dryRun)) {
      throw new MatrixFailure("sync-next accepts only --dry-run");
    }
    const versions = pinnedVersions(loadSchemaValidMatrix());
    const plan = planVersionSync(ROOT, versions);
    if (plan.errors.length > 0) {
      throw new MatrixFailure(
        `refusing to sync version copies:\n  - ${plan.errors.join("\n  - ")}`
      );
    }
    // The lanes and the React DOM version are managed copies too. Check the
    // matrix as it will be after the sync, including the range, before
    // writing anything.
    const matrixChange = plan.changes.find((change) => change.file === "support_matrix.json");
    const matrix = loadSchemaValidMatrix(JSON.parse(matrixChange?.after ?? readText(MATRIX_PATH)));
    assertSemanticContract(matrix);
    const doc = renderCompatibilityDoc(matrix);
    const docChanged = readText(DOC_PATH) !== doc;
    if (!dryRun) {
      writeVersionSync(ROOT, plan);
      if (docChanged) {
        fs.writeFileSync(DOC_PATH, doc, "utf8");
      }
    }
    const verb = dryRun ? "would rewrite" : "rewrote";
    for (const change of plan.changes) {
      console.log(`support-matrix: ${verb} ${change.file} (${change.labels.join("; ")})`);
    }
    if (docChanged) {
      console.log(`support-matrix: ${verb} docs/compatibility.md`);
    }
    const reviewed = findReviewedPinDrift(ROOT, versions);
    for (const problem of reviewed) {
      console.log(`support-matrix: TODO: ${problem}`);
    }
    console.log(
      `support-matrix: ${describePins(versions)}: ${plan.changes.length} managed file(s) ${dryRun ? "out of date" : "rewritten"}${reviewed.length > 0 ? "; finish the TODO steps, then run npm run test:support-matrix" : ""}`
    );
    return;
  }
  if (command === "discover") {
    const options = parseOptions(args);
    const matrix = loadValidatedMatrix();
    discover(matrix, options);
    return;
  }
  throw new MatrixFailure(
    "usage: support-matrix.mjs check | check-staged | docs --write | controls | sync-next [--dry-run] | discover [--require-genes] [--require-upstream] [--json]"
  );
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`support-matrix: ERROR: ${message}`);
  process.exitCode = 1;
}
