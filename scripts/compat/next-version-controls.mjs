/**
 * Regression controls for the Next version sync.
 *
 * Why: a sync that silently skips a copy, or rewrites a history note, would
 * make a Next bump look complete when it is not.
 * What: each control copies the managed files into a temporary directory,
 * changes one thing, and runs the planner and writer there. The checked-in
 * tree is never written.
 * How: `npm run test:support-matrix` runs these controls after its checks.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { BENCHMARK_TWINS, findTwinPinDrift, planNextVersionSync, writeNextVersionSync } from "./next-version.mjs";

const HISTORY_FILES = ["config/next-binding-overrides.json", "docs/next-history-control.md"];
const FAKE_VERSION = "99.88.77";

function replaceOnce(text, from, to, label) {
  assert.equal(text.split(from).length - 1, 1, `${label}: expected one ${JSON.stringify(from)}`);
  return text.replace(from, to);
}

/** Runs every control against copies of the managed files under `root`. */
export function runNextVersionControls(root, version) {
  const baseline = planNextVersionSync(root, version);
  assert.deepEqual(baseline.errors, [], "the checked-in tree must have no managed-copy errors");
  const managed = [...baseline.managedCounts.keys()].sort();
  const tracked = [...managed, ...HISTORY_FILES];
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-next-version-"));
  const fresh = () => {
    fs.rmSync(temp, { recursive: true, force: true });
    for (const file of managed.concat(HISTORY_FILES[0])) {
      fs.mkdirSync(path.dirname(path.join(temp, file)), { recursive: true });
      fs.copyFileSync(path.join(root, file), path.join(temp, file));
    }
    fs.mkdirSync(path.join(temp, "docs"), { recursive: true });
    fs.writeFileSync(path.join(temp, HISTORY_FILES[1]), `Upgraded from Next ${version} after a review.\n`, "utf8");
  };
  const read = (file) => fs.readFileSync(path.join(temp, file), "utf8");
  const edit = (file, from, to) => fs.writeFileSync(path.join(temp, file), replaceOnce(read(file), from, to, file), "utf8");
  const expectRefusal = (file, why) => {
    const before = managed.map(read);
    const plan = planNextVersionSync(temp, version, { tracked });
    assert(
      plan.errors.some((error) => error.startsWith(`${file}:`)),
      `${why} must fail and name ${file}; errors: ${JSON.stringify(plan.errors)}`,
    );
    assert.throws(() => writeNextVersionSync(temp, plan), /refusing to sync/);
    assert.deepEqual(managed.map(read), before, `${why}: a refused sync must write nothing`);
  };

  try {
    // 1. A bump rewrites every managed copy and no history note.
    fresh();
    const history = HISTORY_FILES.map(read);
    const bump = planNextVersionSync(temp, FAKE_VERSION, { tracked });
    assert.deepEqual(bump.errors, []);
    assert.deepEqual(bump.changes.map((change) => change.file).sort(), managed, "every managed copy must change");
    writeNextVersionSync(temp, bump);
    assert.deepEqual(HISTORY_FILES.map(read), history, "history notes must stay unchanged");
    const again = planNextVersionSync(temp, FAKE_VERSION, { tracked });
    assert.deepEqual([again.errors, again.changes], [[], []], "a second sync must change nothing");
    for (const file of managed) {
      assert.equal(read(file).split(FAKE_VERSION).length - 1, baseline.managedCounts.get(file), `${file} copy count`);
    }

    // 2. A renamed single-file copy matches zero times.
    fresh();
    edit("src/nextjshx/app/SegmentConfigMacro.hx", `REVIEWED_NEXT = "${version}"`, `REVIEWED_NEXT_RELEASE = "16.4.5"`);
    expectRefusal("src/nextjshx/app/SegmentConfigMacro.hx", "a zero-match copy");

    // 3. A reshaped npm pin is not an exact pin.
    fresh();
    edit("examples/showcase-blog/package.json", `"next": "${version}"`, `"next": "^${version}"`);
    expectRefusal("examples/showcase-blog/package.json", "a reshaped pin");

    // 4. A duplicated single-file copy matches too many times.
    fresh();
    const identity = `export const NEXT_VERSION = "${version}";`;
    edit("tools/cli/src/toolchain-identities.ts", identity, `${identity}\n${identity}`);
    expectRefusal("tools/cli/src/toolchain-identities.ts", "an over-matched copy");

    // 5. A benchmark twin whose React pin, locked Next, or lint pin leaves its Haxe app's pin is reported,
    // and so is a twin list that misses a pair of the benchmark's area map.
    assert.deepEqual(findTwinPinDrift(root), [], "the checked-in twins must pin their Haxe apps' Next and React");
    fresh();
    const twinFiles = BENCHMARK_TWINS.flatMap(({ twin, app }) => [`${twin}/package.json`, `${twin}/package-lock.json`, `${app}/package.json`]);
    for (const file of ["benchmarks/dx-areas.json", ...twinFiles]) {
      fs.mkdirSync(path.dirname(path.join(temp, file)), { recursive: true });
      fs.copyFileSync(path.join(root, file), path.join(temp, file));
    }
    assert.deepEqual(findTwinPinDrift(temp), [], "copied twins must match before the edit");
    const [first, second] = BENCHMARK_TWINS;
    const missing = findTwinPinDrift(temp, [first]);
    assert.equal(missing.length, 1, `a twin list without ${second.twin} must be reported; got ${JSON.stringify(missing)}`);
    assert.match(missing[0], /^benchmarks\/dx-areas\.json pairs .* and BENCHMARK_TWINS .* disagree/);
    const react = JSON.parse(read(`${first.app}/package.json`)).dependencies.react;
    edit(`${first.twin}/package.json`, `"react": "${react}"`, `"react": "${react}-drift"`);
    const lockedNext = new RegExp(`("node_modules/next": \\{\\s*"version": ")${version.replaceAll(".", "\\.")}"`);
    const lockFile = `${second.twin}/package-lock.json`;
    fs.writeFileSync(path.join(temp, lockFile), read(lockFile).replace(lockedNext, `$1${FAKE_VERSION}"`), "utf8");
    const drift = findTwinPinDrift(temp);
    assert.equal(drift.length, 2, `one problem per drifted twin; got ${JSON.stringify(drift)}`);
    assert.match(drift[0], new RegExp(`^${first.twin}/package\\.json pins react ${react}-drift, but its Haxe app ${first.app} pins ${react}`));
    assert.match(drift[1], new RegExp(`^${second.twin}/package-lock\\.json installs next@${FAKE_VERSION}`));

    // The twin's lint, eslint-config-next, ships with each Next release, so its
    // pin and its locked version must equal the Haxe app's next pin too.
    for (const file of twinFiles) fs.copyFileSync(path.join(root, file), path.join(temp, file));
    assert.deepEqual(findTwinPinDrift(temp), [], "restored twins must match before the lint edit");
    edit(`${second.twin}/package.json`, `"eslint-config-next": "${version}"`, `"eslint-config-next": "${FAKE_VERSION}"`);
    const lockedLint = new RegExp(`("node_modules/eslint-config-next": \\{\\s*"version": ")${version.replaceAll(".", "\\.")}"`);
    const firstLock = `${first.twin}/package-lock.json`;
    fs.writeFileSync(path.join(temp, firstLock), read(firstLock).replace(lockedLint, `$1${FAKE_VERSION}"`), "utf8");
    const lint = findTwinPinDrift(temp);
    assert.equal(lint.length, 2, `one lint problem per drifted twin; got ${JSON.stringify(lint)}`);
    assert.match(lint[0], new RegExp(`^${first.twin}/package-lock\\.json installs eslint-config-next@${FAKE_VERSION}`));
    assert.match(
      lint[1],
      new RegExp(`^${second.twin}/package\\.json pins eslint-config-next ${FAKE_VERSION}, but its Haxe app ${second.app} pins next ${version}`),
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  return { controls: 5, managed: managed.length };
}
