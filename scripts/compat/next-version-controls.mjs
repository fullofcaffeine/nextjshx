/**
 * Regression controls for the Next and React version sync and the
 * unmanaged-copy check.
 *
 * Why: a sync that silently skips a copy, or rewrites a history note, would
 * make a Next or React bump look complete when it is not. A pre-commit check that
 * misses a staged copy lets it reach main and turn CI red.
 * What: controls 1 to 6 copy the managed files into a temporary directory,
 * change one thing, and run the planner and writer there. Control 7 stages
 * files in a temporary Git repository and runs the pre-commit check there.
 * The checked-in tree is never written.
 * How: `npm run test:support-matrix` runs these controls after its checks.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  BENCHMARK_TWINS,
  FIXTURE_TOOLCHAIN_HELPER,
  findStagedUnmanagedVersionCopies,
  findTwinPinDrift,
  managedFiles,
  planVersionSync,
  unmanagedCopiesProblem,
  writeVersionSync,
} from "./next-version.mjs";

const HISTORY_FILES = ["config/next-binding-overrides.json", "docs/next-history-control.md"];
const FAKE_VERSION = "99.88.77";
const FAKE_REACT_VERSION = "88.77.66";
const FAKE_VERSIONS = Object.freeze({ next: FAKE_VERSION, react: FAKE_REACT_VERSION });

function replaceOnce(text, from, to, label) {
  assert.equal(text.split(from).length - 1, 1, `${label}: expected one ${JSON.stringify(from)}`);
  return text.replace(from, to);
}

/**
 * Control 7: the pre-commit check of staged files. It runs in a temporary Git
 * repository whose `support_matrix.json` is a copy of the real one. Git finds
 * that repository from its directory: a hook's GIT_DIR or GIT_INDEX_FILE must
 * not point the control at the repository being committed.
 */
function runStagedCopyControl(root, versions) {
  const version = versions.next;
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const repo = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "nextjshx-next-version-staged-"));
  const git = (args, extraEnv = {}) => {
    const config = ["-c", "user.name=version-control", "-c", "user.email=version-control@example.invalid"];
    const hooks = ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];
    const result = spawnSync("git", [...config, ...hooks, ...args], { cwd: repo, env: { ...env, ...extraEnv }, encoding: "utf8" });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.error?.message ?? result.stderr}`);
  };
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text, "utf8");
  };
  const stage = (files) => {
    for (const [file, text] of Object.entries(files)) write(file, text);
    git(["add", "--", ...Object.keys(files)]);
  };
  // One result per pin; `check` returns the findings of each pin by name.
  const results = (options = { env }) => findStagedUnmanagedVersionCopies(repo, options);
  const check = (options = { env }) => Object.fromEntries(results(options).map(({ pin, findings }) => [pin, findings]));
  const none = { next: [], react: [] };
  const baseline = {
    "docs/guide.md": "# Guide\n\nRun the pinned Next release.\n",
    "scripts/tool.mjs": "export const answer = 42;\n",
    "package.json": `${JSON.stringify({ name: "control", dependencies: { next: FAKE_VERSION, react: FAKE_REACT_VERSION } }, null, 2)}\n`,
  };
  const pinnedManifest = baseline["package.json"].replace(FAKE_VERSION, version).replace(FAKE_REACT_VERSION, versions.react);
  const matrix = fs.readFileSync(path.join(root, "support_matrix.json"), "utf8");
  try {
    git(["init", "-q"]);
    // A committed copy that this commit does not change is not checked: the
    // rule applies to the staged files only.
    stage({ ...baseline, "docs/history.md": `Upgraded to Next ${version}.\n`, "support_matrix.json": matrix });
    git(["commit", "-q", "-m", "baseline"]);
    assert.deepEqual(
      results(),
      Object.entries(versions).map(([pin, pinned]) => ({ pin, version: pinned, findings: [] })),
      "nothing staged, nothing found",
    );

    // The pinned version comes from the staged matrix, not the working tree.
    const stagedMatrix = JSON.parse(matrix);
    stagedMatrix.framework.next.stable.version = FAKE_VERSION;
    stage({ "support_matrix.json": `${JSON.stringify(stagedMatrix, null, 2)}\n`, "docs/guide.md": `${baseline["docs/guide.md"]}Next ${FAKE_VERSION}\n` });
    write("support_matrix.json", matrix);
    assert.deepEqual(
      results().find(({ pin }) => pin === "next"),
      { pin: "next", version: FAKE_VERSION, findings: ["docs/guide.md:4"] },
      "the check must read the pinned version from the staged support_matrix.json",
    );
    stage({ "support_matrix.json": matrix, "docs/guide.md": baseline["docs/guide.md"] });

    // A docs-only change that writes the version into prose fails and names the line.
    stage({ "docs/guide.md": `${baseline["docs/guide.md"]}Measured with Next.js ${version}.\n` });
    assert.deepEqual(check(), { ...none, next: ["docs/guide.md:4"] }, "a staged prose copy must be reported");
    const message = unmanagedCopiesProblem("next", version, ["docs/guide.md:4"]);
    assert.match(message, new RegExp(`^unmanaged copies of Next ${version.replaceAll(".", "\\.")} would go stale`));
    assert.match(message, /import NEXT_VERSION from scripts\/compat\/next-version\.mjs/);
    assert.match(message, /say "the pinned Next release" \(prose\): docs\/guide\.md:4$/);

    // The same holds for the React version, with the React fix in the message.
    stage({ "docs/guide.md": `${baseline["docs/guide.md"]}Measured with React ${versions.react}.\n` });
    assert.deepEqual(check(), { ...none, react: ["docs/guide.md:4"] }, "a staged React prose copy must be reported");
    const reactMessage = unmanagedCopiesProblem("react", versions.react, ["docs/guide.md:4"]);
    assert.match(reactMessage, new RegExp(`^unmanaged copies of React ${versions.react.replaceAll(".", "\\.")} would go stale`));
    assert.match(reactMessage, /import REACT_VERSION from scripts\/compat\/next-version\.mjs/);
    assert.match(reactMessage, /say "the pinned React release" \(prose\): docs\/guide\.md:4$/);

    // Removing the line again passes.
    stage({ "docs/guide.md": baseline["docs/guide.md"] });
    assert.deepEqual(check(), none, "a removed prose copy must pass");

    // A code comment in a script fails.
    stage({ "scripts/tool.mjs": `// Next ${version} renamed this option.\n${baseline["scripts/tool.mjs"]}` });
    assert.deepEqual(check(), { ...none, next: ["scripts/tool.mjs:1"] }, "a staged comment copy must be reported");
    stage({ "scripts/tool.mjs": `// React ${versions.react} renamed this hook.\n${baseline["scripts/tool.mjs"]}` });
    assert.deepEqual(check(), { ...none, react: ["scripts/tool.mjs:1"] }, "a staged React comment copy must be reported");
    stage({ "scripts/tool.mjs": baseline["scripts/tool.mjs"] });

    // The declared unmanaged paths and a managed npm pin pass; a second copy
    // in the same manifest is not managed and fails.
    stage({
      "package-lock.json": `{ "packages": { "node_modules/next": { "version": "${version}" } } }\n`,
      ".beads/issues.jsonl": `{"title":"Patch Next ${version}"}\n`,
      "surface/next.json": `{ "next": "${version}" }\n`,
      "docs/compatibility.md": `Next.js stable: ${version}\nReact: ${versions.react}\n`,
      "package.json": pinnedManifest,
    });
    assert.deepEqual(check(), none, "unmanaged paths and managed copies must pass");
    const described = JSON.parse(pinnedManifest);
    stage({ "package.json": `${JSON.stringify({ ...described, description: `Built on Next ${version}` }, null, 2)}\n` });
    assert.deepEqual(check(), { ...none, next: ["package.json:4,7"] }, "a copy beside the managed pin must be reported");
    // The managed Next pin does not excuse a React copy, and the other way round.
    stage({ "package.json": `${JSON.stringify({ ...described, description: `Built on React ${versions.react}` }, null, 2)}\n` });
    assert.deepEqual(check(), { ...none, react: ["package.json:5,7"] }, "a React copy beside the managed pin must be reported");
    // A "next" key outside the dependency sections has the shape of a pin, but
    // the sync does not own it, so it is reported too.
    stage({ "package.json": `${JSON.stringify({ ...described, config: { next: version } }, null, 2)}\n` });
    assert.deepEqual(check(), { ...none, next: ["package.json:4,8"] }, "a pin-shaped copy outside the dependency sections must be reported");
    stage({ "package.json": baseline["package.json"] });

    // A root file whose name looks like an index stage ("1:") is read by its name.
    stage({ "1:notes.md": `Next ${version}\n` });
    assert.deepEqual(check(), { ...none, next: ["1:notes.md:1"] }, "a file named 1:notes.md must be read as itself");
    git(["rm", "-q", "--cached", "--", "1:notes.md"]);

    // The check reads the bytes being committed: an unstaged copy passes, and a
    // staged copy that the working tree no longer holds still fails.
    write("docs/guide.md", `${baseline["docs/guide.md"]}Next ${version}\n`);
    assert.deepEqual(check(), none, "an unstaged copy is not committed");
    git(["add", "docs/guide.md"]);
    write("docs/guide.md", baseline["docs/guide.md"]);
    assert.deepEqual(check(), { ...none, next: ["docs/guide.md:4"] }, "a staged copy must fail even when the working tree changed");
    git(["add", "docs/guide.md"]);

    // `git commit -a` and `git commit <path>` give the hook another index in
    // GIT_INDEX_FILE; the check must read that index.
    const otherIndex = path.join(repo, "other-index");
    fs.copyFileSync(path.join(repo, ".git", "index"), otherIndex);
    write("scripts/tool.mjs", `// Next ${version}\n`);
    git(["add", "scripts/tool.mjs"], { GIT_INDEX_FILE: otherIndex });
    const committed = check({ env: { ...env, GIT_INDEX_FILE: otherIndex } });
    assert.deepEqual(committed, { ...none, next: ["scripts/tool.mjs:1"] }, "the check must read the index in GIT_INDEX_FILE");
    assert.deepEqual(check(), none, "the default index does not hold the copy");

    // A staged file that Git cannot read fails the check: git grep reports it
    // on stderr but still exits 0 or 1. This case comes last, because the
    // index keeps pointing at the removed object.
    stage({ "docs/lost.md": `Next ${version}\n` });
    const lost = spawnSync("git", ["rev-parse", ":docs/lost.md"], { cwd: repo, env, encoding: "utf8" }).stdout.trim();
    assert.match(lost, /^[0-9a-f]{40,64}$/, "the staged blob must have an object name");
    fs.rmSync(path.join(repo, ".git", "objects", lost.slice(0, 2), lost.slice(2)));
    assert.throws(() => results(), /git grep --cached could not read every staged file: .*unable to read/, "an unreadable staged blob must fail");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

/** Runs every control against copies of the managed files under `root`, for `versions` (`{ next, react }`). */
export function runNextVersionControls(root, versions) {
  const version = versions.next;
  const baseline = planVersionSync(root, versions);
  assert.deepEqual(baseline.errors, [], "the checked-in tree must have no managed-copy errors");
  const managed = managedFiles(baseline);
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
  const expectRefusal = (file, why, files = tracked) => {
    const before = managed.map(read);
    const plan = planVersionSync(temp, versions, { tracked: files });
    assert(
      plan.errors.some((error) => error.startsWith(`${file}:`)),
      `${why} must fail and name ${file}; errors: ${JSON.stringify(plan.errors)}`,
    );
    assert.throws(() => writeVersionSync(temp, plan), /refusing to sync/);
    assert.deepEqual(managed.map(read), before, `${why}: a refused sync must write nothing`);
  };

  try {
    // 1. A bump of both pins rewrites every managed copy and no history note.
    fresh();
    const history = HISTORY_FILES.map(read);
    const bump = planVersionSync(temp, FAKE_VERSIONS, { tracked });
    assert.deepEqual(bump.errors, []);
    assert.deepEqual(bump.changes.map((change) => change.file).sort(), managed, "every managed copy must change");
    writeVersionSync(temp, bump);
    assert.deepEqual(HISTORY_FILES.map(read), history, "history notes must stay unchanged");
    const again = planVersionSync(temp, FAKE_VERSIONS, { tracked });
    assert.deepEqual([again.errors, again.changes], [[], []], "a second sync must change nothing");
    for (const [pin, fake] of Object.entries(FAKE_VERSIONS)) {
      for (const file of managed) {
        assert.equal(read(file).split(fake).length - 1, baseline.managedCounts[pin].get(file) ?? 0, `${file} ${pin} copy count`);
      }
    }
    // A React-only bump changes exactly the React copies and leaves every Next copy alone.
    fresh();
    const reactOnly = planVersionSync(temp, { ...versions, react: FAKE_REACT_VERSION }, { tracked });
    assert.deepEqual(reactOnly.errors, []);
    assert.deepEqual(
      reactOnly.changes.map((change) => change.file).sort(),
      [...baseline.managedCounts.react.keys()].sort(),
      "a React bump must change exactly the files with React copies",
    );
    assert(
      reactOnly.changes.every((change) => change.pins.every((pin) => pin === "react")),
      `a React bump must change only React copies: ${JSON.stringify(reactOnly.changes.map(({ file, labels }) => ({ file, labels })))}`,
    );

    // 2. A renamed single-file copy matches zero times.
    fresh();
    edit("src/nextjshx/app/SegmentConfigMacro.hx", `REVIEWED_NEXT = "${version}"`, `REVIEWED_NEXT_RELEASE = "16.4.5"`);
    expectRefusal("src/nextjshx/app/SegmentConfigMacro.hx", "a zero-match copy");

    // 3. A reshaped npm pin is not an exact pin.
    fresh();
    edit("examples/showcase-blog/package.json", `"next": "${version}"`, `"next": "^${version}"`);
    expectRefusal("examples/showcase-blog/package.json", "a reshaped pin");
    fresh();
    edit("examples/showcase-blog/package.json", `"react-dom": "${versions.react}"`, `"react-dom": "~${versions.react}"`);
    expectRefusal("examples/showcase-blog/package.json", "a reshaped React DOM pin");

    // 4. A duplicated single-file copy matches too many times.
    fresh();
    const identity = `export const NEXT_VERSION = "${version}";`;
    edit("tools/cli/src/toolchain-identities.ts", identity, `${identity}\n${identity}`);
    expectRefusal("tools/cli/src/toolchain-identities.ts", "an over-matched copy");
    fresh();
    const reactIdentity = `export const REACT_VERSION = "${versions.react}";`;
    edit("tools/cli/src/toolchain-identities.ts", reactIdentity, `${reactIdentity}\n${reactIdentity}`);
    expectRefusal("tools/cli/src/toolchain-identities.ts", "an over-matched React copy");

    // 5. A Haxe fixture that calls AdapterPlanRegistry.install itself holds its
    // own toolchain copy, which no sync rewrites; only the shared helper may.
    // An alias in the same file does not hide the call. A fixture that only
    // registers intents, as tests/adapter-plan does, may name the registry,
    // and so may a comment beside an unrelated install word (nxhx-s8y.1.109).
    fresh();
    const installArguments = `".nextjshx/default-plan.json", "0.0.0-development", "4.3.7", "1.0.0+control", "${version}"`;
    const fixture = "tests/control-app/haxe/control_app/AdapterPlan.hx";
    const writeFixture = (file, text) => {
      fs.mkdirSync(path.dirname(path.join(temp, file)), { recursive: true });
      fs.writeFileSync(path.join(temp, file), text, "utf8");
    };
    for (const file of [fixture, FIXTURE_TOOLCHAIN_HELPER]) {
      writeFixture(file, `AdapterPlanRegistry.install(${installArguments});\n`);
    }
    const helperOnly = planVersionSync(temp, versions, { tracked: [...tracked, FIXTURE_TOOLCHAIN_HELPER] });
    assert.deepEqual(helperOnly.errors, [], "the shared fixture helper may call AdapterPlanRegistry.install");
    expectRefusal(fixture, "a fixture's own AdapterPlanRegistry.install call", [...tracked, FIXTURE_TOOLCHAIN_HELPER, fixture]);
    const [ownCopy] = planVersionSync(temp, versions, { tracked: [...tracked, fixture] }).errors;
    assert.match(ownCopy, new RegExp(`call installAdapterPlan from ${FIXTURE_TOOLCHAIN_HELPER.replaceAll(".", "\\.")}`));
    assert.match(ownCopy, /^tests\/control-app\/haxe\/control_app\/AdapterPlan\.hx:1: calls AdapterPlanRegistry\.install itself \(`AdapterPlanRegistry\.install\(`\)/);
    const registry = "import nextjshx.adapter.AdapterPlanRegistry";
    // Each case: what hides the call, the fixture text, and the line and code that the error must quote.
    for (const [alias, text, quoted] of [
      ["an alias of the registry", `${registry} as Plans;\nPlans.install(${installArguments});\n`, "2: calls AdapterPlanRegistry.install itself (`Plans.install(`)"],
      ["an older in alias of the registry", `${registry} in Plans;\nPlans.install(${installArguments});\n`, "2: calls AdapterPlanRegistry.install itself (`Plans.install(`)"],
      ["a typedef of the registry", `${registry};\ntypedef Plans = AdapterPlanRegistry;\nPlans.install(${installArguments});\n`, "3: calls AdapterPlanRegistry.install itself (`Plans.install(`)"],
      ["a typedef of an alias", `${registry} as Plans;\ntypedef Again = Plans;\nAgain.install(${installArguments});\n`, "3: calls AdapterPlanRegistry.install itself (`Again.install(`)"],
      ["a variable that holds the registry", `${registry};\nfinal plans = AdapterPlanRegistry;\nplans . install (${installArguments});\n`, "3: calls AdapterPlanRegistry.install itself (`plans . install (`)"],
      ["a fully qualified name", `nextjshx.adapter.AdapterPlanRegistry.install(${installArguments});\n`, "1: calls AdapterPlanRegistry.install itself (`AdapterPlanRegistry.install(`)"],
      ["a string that looks like a comment", `final glob = "app/**/*.hx // generated"; AdapterPlanRegistry.install(${installArguments});\n`, "1: calls AdapterPlanRegistry.install itself"],
      // install as a value, not followed by `(`, is a call too once the file
      // calls that value (nxhx-s8y.1.114).
      ["a variable that holds install", `${registry};\nfinal f = AdapterPlanRegistry.install;\nf(${installArguments});\n`, "2: calls AdapterPlanRegistry.install itself (`AdapterPlanRegistry.install`)"],
      ["a bound install", `${registry};\nfinal start = AdapterPlanRegistry.install.bind(${installArguments.split(", ")[0]});\n`, "2: calls AdapterPlanRegistry.install itself (`AdapterPlanRegistry.install`)"],
      ["a registry in parentheses", `${registry};\n(AdapterPlanRegistry).install(${installArguments});\n`, "2: calls AdapterPlanRegistry.install itself (`AdapterPlanRegistry).install(`)"],
      ["an alias of install", `${registry}.install as startPlan;\nstartPlan(${installArguments});\n`, `1: imports AdapterPlanRegistry.install (\`${registry}.install\`)`],
      ["an import of install", `${registry}.install;\ninstall(${installArguments});\n`, `1: imports AdapterPlanRegistry.install (\`${registry}.install\`)`],
      ["a wildcard import", `${registry}.*;\ninstall(${installArguments});\n`, `1: imports AdapterPlanRegistry.install (\`${registry}.*\`)`],
      ["a static extension", `using nextjshx.adapter.AdapterPlanRegistry;\n".nextjshx/default-plan.json".install(${installArguments.split(", ").slice(1).join(", ")});\n`, "1: imports AdapterPlanRegistry.install (`using nextjshx.adapter.AdapterPlanRegistry`)"],
    ]) {
      writeFixture(fixture, text);
      expectRefusal(fixture, `a fixture's install call through ${alias}`, [...tracked, fixture]);
      const errors = planVersionSync(temp, versions, { tracked: [...tracked, fixture] }).errors;
      assert(errors.some((error) => error.startsWith(`${fixture}:${quoted}`)), `${alias}: the error must quote ${quoted}; errors: ${JSON.stringify(errors)}`);
    }
    // The usual fixture shape: a macro named install that calls other install
    // macros. Neither a comment that names the old call nor intent
    // registration is an install call of the registry.
    const fixtureMacro = (body) =>
      `${registry};\nclass AdapterPlan {\n\tpublic static macro function install(outputPath:String):Expr {\n${body}\t\tPageLayoutMacro.install();\n\t\treturn macro null;\n\t}\n}\n`;
    for (const [allowed, text] of [
      ["only registers intents", fixtureMacro(`\t\tinstallAdapterPlan(outputPath);\n\t\tAdapterPlanRegistry.register(registration);\n`)],
      ["names AdapterPlanRegistry.install only in a line comment", fixtureMacro(`\t\t// This fixture called AdapterPlanRegistry.install(outputPath, ...) before.\n\t\tinstallAdapterPlan(outputPath);\n`)],
      ["names AdapterPlanRegistry.install only in a block comment", `/**\n * Calls installAdapterPlan, not AdapterPlanRegistry.install(...).\n * import nextjshx.adapter.AdapterPlanRegistry.install;\n */\n${fixtureMacro("\t\tinstallAdapterPlan(outputPath);\n")}`],
      ["names a type of the registry module", `${registry}.AdapterIntentRegistration;\n${fixtureMacro("\t\tinstallAdapterPlan(outputPath);\n")}`],
    ]) {
      writeFixture(fixture, text);
      assert.deepEqual(
        planVersionSync(temp, versions, { tracked: [...tracked, fixture] }).errors,
        [],
        `a fixture that calls installAdapterPlan and ${allowed} may name AdapterPlanRegistry`,
      );
    }

    // 6. A benchmark twin whose React pin, locked Next, or lint pin leaves its Haxe app's pin is reported,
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

  // 7. The pre-commit check rejects a staged unmanaged copy in any path.
  runStagedCopyControl(root, versions);
  return { controls: 7, managed: managed.length };
}
