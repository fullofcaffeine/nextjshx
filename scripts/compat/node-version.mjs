/**
 * One rule for the Node.js releases that local test lanes accept.
 *
 * Why: lanes used to demand one exact Node patch, such as the CI baseline.
 * A contributor with another patch of a supported major could not run them,
 * although the result does not depend on the patch.
 * What: `toolchain.node` in `support_matrix.json` is the only source. A lane
 * accepts a release when its major is the major of one of the CI versions
 * (`ciVersions`) and it is not older than `minimumVersion`. CI still installs
 * the exact versions that `.github/workflows/governance.yml` names; this rule
 * only decides what a lane accepts. `.nvmrc` names `baselineVersion`, and
 * `npm run test:support-matrix` checks that it does.
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const EXACT = /^(\d+)\.(\d+)\.(\d+)$/;

function parse(version) {
  const match = EXACT.exec(version);
  return match === null ? null : match.slice(1).map(Number);
}

function compare(left, right) {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/** Reads the supported majors and the minimum release from a `toolchain.node` record. */
export function nodeSupportFrom(node) {
  const minimum = parse(node?.minimumVersion ?? "");
  const ci = (node?.ciVersions ?? []).map(parse);
  if (minimum === null || ci.length === 0 || ci.includes(null)) {
    throw new Error("support_matrix.json toolchain.node needs an exact minimumVersion and exact ciVersions");
  }
  const majors = [...new Set(ci.map((version) => version[0]))].sort((left, right) => left - right);
  return Object.freeze({ minimumVersion: node.minimumVersion, minimum, majors });
}

/** Reads the Node support rule from `support_matrix.json` under `root`. */
export function readNodeSupport(root = ROOT) {
  const matrix = JSON.parse(fs.readFileSync(path.join(root, "support_matrix.json"), "utf8"));
  return nodeSupportFrom(matrix?.toolchain?.node);
}

/** Says which releases the rule accepts, for example "Node 20 from 20.9.0, or Node 24". */
export function describeNodeSupport(support) {
  const parts = support.majors.map((major) =>
    major === support.minimum[0] ? `Node ${major} from ${support.minimumVersion}` : `Node ${major}`,
  );
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")}, or ${parts.at(-1)}`;
}

/**
 * The long-term-support (even) Node majors between the oldest and the newest
 * supported major that CI does not test, for example [22] for Node 20 and 24.
 * `engines` in package.json is the Next.js floor, so npm installs on them, but
 * the lanes refuse them. docs/compatibility.md names them as untested.
 */
export function untestedLtsMajors(support) {
  const untested = [];
  for (let major = support.majors[0] + 1; major < support.majors.at(-1); major++) {
    if (major % 2 === 0 && !support.majors.includes(major)) {
      untested.push(major);
    }
  }
  return untested;
}

/** Returns why `version` is not accepted, or null when it is. */
export function nodeSupportProblem(version, support) {
  const parsed = parse(version);
  if (parsed !== null && support.majors.includes(parsed[0]) && compare(parsed, support.minimum) >= 0) {
    return null;
  }
  return `this lane needs ${describeNodeSupport(support)} (toolchain.node in support_matrix.json), not Node ${version}`;
}

/** Fails unless `version`, by default the running Node, is a supported release. */
export function assertSupportedNode(version = process.versions.node, support = readNodeSupport()) {
  const problem = nodeSupportProblem(version, support);
  if (problem !== null) {
    throw new Error(problem);
  }
}

/**
 * Checks the rule against the matrix it reads. Each control is a release
 * built from the matrix, so a matrix change cannot leave the rule untested.
 * Returns the number of controls.
 */
export function runNodeSupportControls(node) {
  const support = nodeSupportFrom(node);
  const [minMajor, minMinor, minPatch] = support.minimum;
  const below = minPatch > 0 ? `${minMajor}.${minMinor}.${minPatch - 1}` : minMinor > 0 ? `${minMajor}.${minMinor - 1}.99` : null;
  let unlisted = minMajor + 1;
  while (support.majors.includes(unlisted)) unlisted++;
  const accepted = [
    node.minimumVersion,
    node.baselineVersion,
    node.currentLts.version,
    ...node.ciVersions,
    ...support.majors.map((major) => (major === minMajor ? `${major}.${minMinor}.${minPatch + 1}` : `${major}.0.0`)),
    ...support.majors.map((major) => `${major}.99.99`),
  ];
  const refused = [
    ...(below === null ? [] : [below]),
    `${minMajor - 1}.99.99`,
    `${unlisted}.0.0`,
    // docs/compatibility.md calls these majors untested, so no lane may accept them.
    ...untestedLtsMajors(support).map((major) => `${major}.0.0`),
    `${minMajor}`,
    `v${node.minimumVersion}`,
    "",
  ];
  for (const version of accepted) {
    const problem = nodeSupportProblem(version, support);
    if (problem !== null) {
      throw new Error(`the Node rule must accept ${version}: ${problem}`);
    }
  }
  for (const version of refused) {
    if (nodeSupportProblem(version, support) === null) {
      throw new Error(`the Node rule must refuse ${JSON.stringify(version)}`);
    }
  }
  return accepted.length + refused.length;
}
