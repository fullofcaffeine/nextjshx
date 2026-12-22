# Testing

This page explains how NextJsHx is tested. Part 1 is the daily workflow: which
tests to run, what the Git hooks and CI do, and how to write a good test.
Part 2 lists what each test lane proves, feature by feature.

The rule behind everything here: a check proves only what it actually ran. A
generated snapshot cannot stand in for a real type check, and a type check
cannot stand in for a real Next build or a browser.

## Part 1: How to test a change

### Lanes

A **lane** is one named test owner. It has one npm command, the paths it owns,
a timeout, an environment, and a command that reproduces it locally.
[`config/test-lanes.json`](../config/test-lanes.json) lists every lane and is
the only authority for test topology and path ownership.
[`schemas/test-lanes.schema.json`](../schemas/test-lanes.schema.json) checks its
shape.

A lane's `mutatingRoots` list every file and folder in the repository that
the lane creates, changes, or deletes while it runs, also when it removes or
restores them before it ends. A folder covers everything in it, and `*`
matches as it does in `paths`. Writes to the system temporary folder do not
count.

**The runner checks this list.** Before and after each lane, the runner
reads the type, inode, mode, size, and modification time of each path in the
checkout. When a path outside the list was added, changed, or removed, the
lane fails with the outcome `undeclared-writes`, and the error lists the
paths. A new or removed folder shows as one line. To fix the failure, add the
path, or a folder that holds it, to the list, or stop the lane from writing
it. The check does not read a path in the list. It also does not read:

- `.git`, `.beads`, `.claude`, and `.caf`, because Git, Beads, agent tools, and
  Caf write there from other commands;
- `.cache/beads-bin` and `.cache/beads-gitleaks`, the pinned `bd` and Beads
  reader, and the record of the last clean Beads secret scan.
  `npm run beads:install-pinned`, `npm run beads:push`, and the pre-push hook
  write them, also from another terminal while a lane runs. A new `.cache` folder that holds only these
  two is not reported either;
- the runner's own records in `.nextjshx/testing/results`;
- a nested Git checkout, such as a worktree;
- `.DS_Store` files, which the macOS Finder writes;
- the files in an installed package in `node_modules`. The check reads each
  package folder and every dot-folder, such as `node_modules/.cache`, so it
  sees a new or removed package, a new file at the top of a package, and a
  cache write. It does not see an edit deeper in a package: reading every
  package file (about 30,000 entries) takes seconds per lane on a loaded
  host, and no lane edits an installed package.

The check reads file metadata, not `git status --ignored`. Git status shows
an ignored folder as one line, so it does not see a write into an ignored
folder that is already there, such as `tools/cli/.tmp` or `.next`, where
most lanes write. The check cannot see a file that a lane changes and then
puts back with the same size, modification time, and inode.

The check runs in CI and on your machine: in the pre-commit and pre-push
hooks, and in `test:focused`, `test:changed`, `test:smoke`, and
`test:harness`. CI gives the clearest result, because nothing else writes in
its fresh checkout, and it runs the check on every push. But in CI only the
harness lanes go through the runner; the other CI jobs run their npm scripts
directly. So a lane outside the `harness` group is checked only when you run
it with `test:focused` or `test:changed`, or when a hook runs it. On your
machine the check finds an undeclared write before the commit. It adds less
than a second per lane. Each result record holds the paths in
`undeclaredWrites`, and the time of the check in `durationsMs.setup` and
`durationsMs.cleanup`.

**A file that you edit while a lane runs fails the lane.** The check cannot
tell which program wrote a path. So when a person, an editor, or an agent
changes a path outside the lane's list while the lane runs, the lane fails,
also in the pre-commit hook. This is a failure, not a warning:

- Such a path is mostly a source file, which the lane reads. The lane may
  have read a half-changed checkout, and its result record names the
  checkout as it was when the lane started. So the result proves nothing.
- In CI only the harness lanes go through the runner. For the other lanes,
  the check on your machine is the only one, and a warning there is easy to
  miss.
- It is rare now that the check leaves out the Beads files. The main
  checkout was read once a minute for 44 minutes while agents worked. Beads
  wrote under `.beads` in 40 of those minutes, and the only other change
  outside every list was the scan record in `.cache/beads-gitleaks`. In the
  168 lane results of the first day of the check, and in a pre-commit run of
  nxhx-s8y.1.124, each `undeclared-writes` failure was a real write by the
  lane.

The error marks each path that no lane lists in its `mutatingRoots` with
`[no lane lists this path]`. Another program may have changed such a path,
or the lane writes it and its list misses it. Run the lane again when nothing
else writes in the checkout: a path that comes back is the lane's. In CI
nothing else writes, so there the lane wrote it. A path without the mark is
in the list of another lane, so this lane probably writes it too.

**One runner command at a time in each checkout.** While a runner command
runs lanes, it holds a lock, the file `nextjshx-test-lanes.lock` in the Git
folder of the checkout. A second runner command in the same checkout waits.
It prints which command holds the lock and which lane that command runs. It
stops with an error after the longest lane timeout in the manifest
(30 minutes). In the pre-commit and pre-push hooks it stops after
60 seconds, so that a commit or a push does not hang behind a command in
another terminal. The error names the hook and the command that holds the
lock. The hooks set `NEXTJSHX_GIT_HOOK` to their name, and only this
variable tells the runner that a hook runs it. Every lane takes the lock,
also a lane with an empty list, because its write check needs the checkout
to itself. Each linked worktree has its own Git folder and so its own lock:
lanes in two worktrees run at the same time.

A lock whose runner no longer runs on this host is removed. The lock holds
the pid of its runner and when that process started, so a lock whose pid now
names a later process is removed too. Linux reads the start time from
`/proc`, and macOS asks the system `ps`. Where `ps` cannot run, as in a
macOS sandbox, the lock has no start time, and it counts as held while a
process has its pid. A runner command that a lane starts does not wait for
its own parent. When you stop the runner, for example with Ctrl-C, it also
stops the lane that runs and releases the lock.

So to run two lanes at the same time, use a second worktree. For example,
`cli.dev`, the `fixture.stable.*` lanes, and `snapshots` all write into
`tests/fixtures/next-stable`. A lane that only needs to compile shared files
can compile a copy: `haxe.positive` compiles the next-stable fixture as a
copy in `tests/haxe/.tmp`. Its unit test
(`scripts/testing/haxe-fixtures.test.mjs`) then makes the copy again,
without the compiled output, so the compiled output is gone when the lane
ends. To read it, run `node scripts/testing/haxe-fixtures.mjs positive`
alone.

**A lane that leaves a process running fails.** Each lane runs in its own
process group. A process that a lane starts joins that group, unless it
makes a group of its own. When the npm process of the lane exits, the
runner reads the process table (`ps`) every 100 ms until the group is empty,
for up to 10 seconds. A process of the group that still runs then was left
behind by the lane. A lane whose processes end sooner goes on at once.
Before nxhx-s8y.1.134 the limit was one second, and on a loaded host a
correct stop can take longer. The runner sends it
SIGTERM, then SIGKILL after five seconds, and the lane fails with the
outcome `leftover-processes`. The error names each command, without the
repository folder or the home folder. The result record holds the commands
in `leftoverProcesses`. A lane that failed or timed out keeps its own
outcome, and the runner prints the commands and stops the processes too.
This check runs before the write check, so a stopped process cannot write
after it.

This happened on 2026-12-17 (nxhx-s8y.1.130): twelve Haxe compiler servers
ran for hours after their lanes, also after lanes that passed. `nextjshx dev`
starts the shared Haxe compiler as its child, and the showcase and Field
Ledger scripts sent SIGKILL to dev alone 5 seconds after SIGTERM. On a
loaded host, dev needed 9 to 13 seconds to stop in order, so the SIGKILL
ended dev before it stopped the compiler. A script that starts a server
now stops it with `scripts/testing/process-tree.mjs`: SIGTERM, up to
30 seconds, and then SIGKILL to the server and to every process that it
started. The script starts the server with `startServer` of the same module,
which registers the server with the exit handler at once. While the server
runs, SIGINT, SIGTERM, or SIGHUP to the script ends the script through its
exit handler, which sends SIGKILL to the server and its processes.
`npm run test:process-tree` tests the module, and `npm run test:loop:self`
tests the runner check.

The check sees only the lane's group. A process that makes its own group,
such as Chrome from Playwright, the Haxe servers of `compiler.server`, or
`nextjshx dev` in its own group in `cli.dev`, is stopped by the script that
starts it. Where `ps` cannot run, the runner sends SIGKILL to the group and
names nothing.

**A lane that times out is stopped with every process that it started.**
At the timeout, or when you stop the runner, the runner sends SIGTERM to the
lane's group. It gives the lane up to five seconds to exit. Then it sends
SIGKILL to the group and to each process that the lane started, also to a
process in a group of its own, and names each such process that still ran.
It finds these processes through their parent, before the SIGTERM. Before
nxhx-s8y.1.134, only the group got SIGKILL, 250 ms after the SIGTERM. So
when `cli.dev` timed out while `nextjshx dev` ran in its own group, dev and
its Haxe compiler ran on.

**Linux.** The lists in `mutatingRoots` were made on macOS
(nxhx-s8y.1.121), and CI runs on Linux. The check reads only metadata that
Linux has too: type, inode, mode, size, and modification time. The lock
needs a hard link in the Git folder, and on Linux the start time of its
runner comes from `/proc`, not from `ps`. But a lane can write other paths
on Linux, a Linux file system tells `App` and `app` apart, and a container
file system, such as overlayfs, can give a file a new inode when it copies
the file up. So CI, not a run on macOS, shows whether a list is complete.
In the first CI run after a change to the check or to a list, make sure
that:

- no harness lane ends with `undeclared-writes`. If one does, its error and
  result record list the paths: add each path that the lane writes on Linux
  to its list;
- `durationsMs.setup` and `durationsMs.cleanup` of each harness lane stay
  below about a second;
- the pid-reuse test of `npm run test:loop:self` passes in the
  security-tooling job. On Linux it never skips, so it proves the start time
  from `/proc`.

Each lane also names its groups:

- `harness`: the lanes that `npm run test:harness` runs. CI runs this group.
- `smoke`: the quick lanes that `npm run test:smoke` runs.
- `main`, `nightly`, `release`: labels for evidence that the full runs on
  `main`, the daily run, and a release need. A lane in `nightly` but not in
  `main` may run in CI only in the daily run (see
  [What CI runs](#what-ci-runs)).
- `pr-primary`: a label for the stable fixture build that every pull request
  needs.

A lane with `"hook": true` is fast enough for the pre-commit hook.

A lane with `"ownPathsOnly": true` is selected only by its own paths: never
by a full expansion (step 2 below), and no lane may name it as a reverse
dependency. Use it for a lane that is too slow, or needs tools, that a
cross-cutting change must not require. Pre-commit runs it when one of its
paths is staged (if it is a hook lane), and pre-push runs it when the pushed
commits change one of its paths. Only `security.beads-reader` sets it: it
builds Beads with Go, which takes about two minutes and needs Go and, the
first time, the network.

A lane's declared Node cell is the exact release that CI runs it on. Locally,
a lane that checks Node accepts any patch of the majors in
`toolchain.node.ciVersions` of
[`support_matrix.json`](../support_matrix.json), from `minimumVersion` on;
[`scripts/compat/node-version.mjs`](../scripts/compat/node-version.mjs) holds
that rule. [`.nvmrc`](../.nvmrc) names the development baseline, so `nvm use`
selects it. The D8 benchmark fixtures still need that exact baseline, because
each measurement records one toolchain.

### Pick and run lanes

Do not start every change with the complete suite. Ask which lanes own your
changed files, run the smallest owner, then run the smoke lanes:

```sh
npm run test:loop:explain -- --staged
npm run test:focused -- --id <lane-id>
npm run test:smoke
```

`test:loop:explain` lists, for each changed path, the selected lanes and the
rule that selected them, the omitted lanes and why, the declared Node,
bundler, and output-profile cells, and a local reproduction command. To
compare two commits, use `--base <merge-base> --head HEAD`.

Other useful commands:

```sh
npm run test:changed -- --staged   # run every lane that owns a staged path
npm run test:loop:validate         # check the lane manifest and CI coverage
npm run test:loop:self             # check the runner itself
npm run test:harness               # run the harness group
npm test                           # run the complete local suite
```

The smoke lanes validate the manifest, run the runner self-test, check
tsconfig strictness and the diagnostic inventory, compile a positive Haxe
fixture, require an exact negative diagnostic, check a deterministic adapter
plan, run strict generated TypeScript, and run cheap codec and runtime
assertions. They do not start a production Next server or a
browser. CI supplies that evidence.

The selector only chooses local work. It picks lanes in four steps:

1. Each lane that owns a changed path is selected. When the lane has a
   `pathReverseDependencies` entry whose paths match the changed path, the
   lanes of that entry are selected too.
2. Changes to the selector, the manifest, its schema, package or lock files,
   toolchain files, the support matrix, workflows, hooks, security policy,
   core publication code, or any unknown path select every lane, apart from
   the `ownPathsOnly` lanes.
3. The `reverseDependencies` of each selected lane are selected, and then
   theirs, until no lane is added.
4. A lane is left out when its `coveredBy` lane is also selected, because the
   covering lane runs every check of the covered lane. `test:loop:explain`
   lists it as omitted and names the covering lane. A hook lane stays when
   its covering lane is not a hook lane, because pre-commit runs only hook
   lanes. For example, a change inside `examples/showcase-blog` builds the
   blog once, in `showcases.all`, not also in `showcase.blog`.

A page under `docs/` and the passive Beads export `.beads/issues.jsonl`
select `docs.general` and the always-run `loop.validate`. Another lane owns a
docs page only when one of its other files names that page, so that its
check reads the page. For example, `architecture` owns `docs/architecture.md`
because `scripts/ci/check_architecture_docs.py` reads it. So an edit to prose
builds no app. The one exception is the generated `docs/compatibility.md`:
its owner, `support.matrix`, selects every lane. Agent and contributor
instructions, security policy, compatibility claims, architecture decisions,
schemas, and generated docs keep their own owners.

Library code needs a build (ring R3 or later) of every example app that uses
it. Put a build in `reverseDependencies` when all files of the lane need it,
and in a `pathReverseDependencies` entry when only some files need it. List a
single showcase when only that showcase uses the code, and `showcases.all`
when more than one does. `scripts/testing/test-lanes.test.mjs` has a list of
library files, each with the text that marks a use in an app, for example
each `@:next.page` for the page and href code. It fails when a change to one
of these files selects no build of an app that uses the file. The list does
not hold every library file. The test also checks the other direction, that a
change builds no other app, but only for a few files, such as
`src/nextjs/app/SegmentRuntime.hx` and the Recharts code.

`todo.smoke` and `todo.e2e` run no Haxe: they test the Field Ledger build that
`todo.build` left on disk. So they do not count as a build, and a lane that
selects either of them must also select `todo.build`. Otherwise the lane could
test a build made before the change. The same test file fails when a change
to library code selects `todo.smoke` or `todo.e2e` without `todo.build`.

### What CI runs

CI runs every lane on each push and pull request to `main`, except the
nightly-only lanes that the manifest marks, which run in the daily run
(below).
`npm run test:loop:validate` fails when a
lane runs nowhere in CI. A lane counts as covered when one of these is true:

- it is in the `harness` group;
- `.github/workflows/governance.yml` runs its npm script, directly or through
  `package.json` scripts whose whole body is `npm run a && npm run b`;
- it is in the `nightly` group but not in `main`, and a job whose `if:` is
  exactly
  `github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'`
  runs its npm script. Only `security.beads-reader` uses this: it builds `bd`
  and the Beads reader with Go, which takes minutes and downloads the Go
  modules of the pinned Beads source. Pre-commit runs it when the reader, its
  tests, or `scripts/ci/install-beads.sh` change, pre-push when the pushed
  commits change them, and the `beads-reader` job each night. A lane in
  `main` must run on each push;
- it sets `coveredBy` to an aggregate lane that CI runs on each push and
  that runs every check of this lane. For example, one showcase sets
  `coveredBy` to `showcases.all`. The selector also relies on this claim (step 4 above).
  For each pair that the selector can leave out, a test in
  `scripts/testing/test-lanes.test.mjs` reads the two commands and fails
  unless they show the claim. A new pair needs a new case there.

The workflow reader counts only exact whole-line commands. A `run:` value
counts only when every non-empty line is exactly `npm run <name>`. Anything
else does not count, including comments, options, extra arguments, `cd`, `||`,
and quoted values with escapes. A step or job also does not count when it has:

- an `if:` other than `always()`;
- a `continue-on-error` other than `false`;
- a `working-directory`, `shell`, or `defaults`;
- a `runs-on` that is not an ubuntu runner.

The reader does not model `npm_config_*` variables in `env:`, trigger filters,
or what earlier steps change. Reviewers own those.

### Hooks, CI, and the release gate

Install the tracked hooks once with `npm run hooks:install`. Never skip them.

**Pre-commit** exports Beads issues, checks that manifest-owned staged files
are complete, formats fully staged Haxe files, rejects machine-local paths and
bad whitespace, validates staged JSON, scans staged bytes for secrets, and runs
only the `hook` lanes that own the staged paths. An unknown or cross-cutting
path runs every `hook` lane. It does not start Next servers or browsers.

**The lane runner checks the installed packages first.** A merge, checkout,
or rebase that changes `package-lock.json` does not change `node_modules`.
Without a check, the next lane fails with a confusing error, such as "react
installation drifted". So, before the first lane that lists `locked-npm` in
its `preparation`, the runner compares `package-lock.json` with
`node_modules/.package-lock.json`, the record that npm writes on each install.
If they differ, the runner stops with one line that names the first
difference and tells you to run `npm ci`. The check applies to the pre-commit
and pre-push hooks, to `test:focused` and the other runner commands, and to
CI. Each linked worktree has its own `node_modules`, and the runner checks the
one in its own checkout. A missing optional package for another platform is
not a difference. When `node_modules` is missing completely, every runner
command gives the same advice. The runner loads its only npm package, `ajv`,
when it first reads the manifest. If `ajv` cannot load, the runner does this
check first. The hooks do not run `npm ci` for you. A post-merge hook
would miss a rebase or a reset, and it would have to go in the Beads wrappers
in `.beads/hooks`.

Pre-commit also checks every staged file, whatever lane owns it, for a copy of
the pinned Next or React version
(`node scripts/compat/support-matrix.mjs check-staged`). The
`support.matrix` lane runs the same rule on every tracked file, but it does not
own `docs/` or most scripts, so a version number in prose or a code comment
would otherwise reach a commit. A script imports `NEXT_VERSION` or
`REACT_VERSION`, and prose says "the pinned Next release" or "the pinned React
release". The paths in `UNMANAGED_VERSION_PATHS` in
`scripts/compat/next-version.mjs` may hold the number, and so may the managed
copies that `npm run next:sync-version` rewrites. A managed copy counts only
as often as the sync expects it in that file, so a pin-shaped copy outside a
dependency section is reported. The check reads the staged bytes and the
staged `support_matrix.json`, and it fails when Git cannot read a staged
file. Control 7 of `npm run test:support-matrix` proves the check.

**Pre-push** scans every reachable Git revision and the decoded Beads history
for secrets, runs `scripts/ci/check_security_tooling.py` (pins, hook wiring,
and machine-local paths in tracked files), and runs `npm run test:smoke`.
Then it runs each `ownPathsOnly` lane whose paths the pushed commits change:
`node scripts/testing/test-lanes.mjs pre-push` reads the pushed refs that Git
gives the hook. Each ref is compared with its remote commit, and a new branch,
or a remote commit that the checkout does not have, with `origin/main`. Like
`--base`, the diff starts at the merge base, so a merge commit counts with the
changes that it brings in. Git runs no pre-commit hook for a merge commit, so
this is where a merged change to the Beads reader runs before the push. An
unrelated push runs no lane and takes about a second. The pushed refs only
select these lanes. The smoke lanes and these lanes test the checked-out tree,
with its changes that are not committed, and not the pushed commits. So a
push of a ref that is not checked out does not test that ref before the push.

The Beads scan (`scripts/security/run-beads-gitleaks.sh`, also run by
`npm run beads:push`) asks `bd --readonly` which Dolt commit `main` has, the
only branch that `bd dolt push` publishes, and refuses another branch. Then one
run of the pinned Beads reader (`scripts/beads/reader/main.go`) reads that
commit read-only: every reachable commit with its message, and every table at
every commit, as the changed rows before and after each change. The reader
fails on any table that it cannot read, and the scan then refuses to pass.
`npm run beads:install-pinned` builds the reader next to `bd`, from the same
verified Beads source; the scan refuses a reader built from other source. The
last line of a pass names the Dolt commit that it checked.
`npm run beads:push` refuses to push when HEAD moved after the scan, and it
scans again at once when HEAD moved during the push.
[SECURITY.md](../SECURITY.md#what-the-beads-scan-covers) says what the scan
covers. The reader prints each distinct value line once. Gitleaks scans stdin
in chunks that end at a blank line when one is within reach, so every line is
followed by a blank line, and a line longer than 20,000 bytes is split into
20,000-byte windows that overlap by 10,000 bytes. A single secret longer than
10,000 bytes inside such a long line could still be split. After a clean scan
it records one SHA-256 hash, never record text, in `.cache/beads-gitleaks/`,
which Git ignores. The hash covers the Dolt branch and commit, the scanner,
the reader, the Gitleaks binary and config, and the `bd` binary. When all of
them are unchanged, the next scan takes seconds. Any change or a malformed
record means a full scan, and a finding is never recorded.
`npm run security:beads-history` passes `--full`, which ignores the record;
`public:preflight` uses it. The tests of the scan, with a fake `bd` and a fake
reader, are in `scripts/security/run-beads-gitleaks.test.mjs` and run in
`npm run test:security-tooling`. The tests of the real reader, on a scratch
Dolt database that the pinned `bd` builds, are in
`scripts/security/beads-reader.test.mjs`. `npm run test:beads-reader` runs
them against the pinned build in `.cache/beads-bin`, and `public:preflight`
runs that script before the release scan. The `security.beads-reader` lane
(`npm run test:beads-reader:fresh-build`) builds `bd` and the reader with
`scripts/ci/install-beads.sh` in a temporary folder and runs the same tests
against that build. It needs Go and takes about 95 seconds when the Go caches
are warm. The installer keeps the verified source archive in
`.cache/beads-source` (`--archive-cache`) and checks its SHA-256 again on each
use: an archive with another checksum fails the install. So a later run needs
no network. The lane sets `ownPathsOnly`, so a full expansion never selects
it. Pre-commit runs it when one of its paths is staged, and pre-push when the
pushed commits change one of them.

**CI is the push gate** (owner decision of 2026-12-02). Work is pushed to
`main` after the pre-push hook passes, and CI then runs every lane on that
commit, except the nightly-only lanes that the manifest marks, which run in
the daily run (see [What CI runs](#what-ci-runs)). CI finds a problem after
the push; it does not prevent the push. A red CI run on `main` stops new work
until it is fixed.

CI runs separate jobs for full-history secrets, Haxe formatting, the
compatibility contract, stable Next declarations, the Turbopack and webpack
production builds, the harness, the showcases with the commerce TypeScript
twin, the flagship Playwright suite with the mixed-adoption example and the
Field Ledger TypeScript twin, and security tooling (the production
dependency audit, lane validation, and pins). Canary declaration drift is
reported but does not block. A daily scheduled run is a cold full backstop.
It also reports a newer stable Next or React release on the npm registry
(see [New stable release evidence](#new-stable-release-evidence)), and that
job does not block either. The daily run also runs the
`security.beads-reader` lane in the `beads-reader` job. That job sets up the
exact Go of the pinned Beads `go.mod` with `actions/setup-go`, sets
`GOTOOLCHAIN=local` so that no other Go runs, and caches no Go modules or
build output. A push or pull request skips the job. The final job fails
unless every declared job succeeded.

**CI tries a Haxe download again when it fails.** Each job that needs Haxe
runs `npx --no-install lix download`. It fetches the pinned Haxe compiler from
GitHub and the pinned Haxe libraries. The formatter job also runs
`haxelib install`. Lix tries a download only once. haxelib 4.1.1, the version
in the pinned Haxe, tries a library file 3 times, but only 1 second apart. So
one network error can fail a job. For example, governance run 47282293964
failed with "socket hang up". So CI runs these commands through
`scripts/ci/retry.sh`:

- It makes at most 3 attempts. It waits 10 seconds after the first failure
  and 30 seconds after the second.
- On GitHub Actions it stops an attempt after 150 seconds, with its child
  processes, because a download can also hang. That counts as a failure. On your
  machine there is no limit.
- It does not change the command's output, so the real error stays in the log.
- Each retry also writes a warning to the run summary, so that frequent
  retries stay visible. The warning and the script's own log lines show the
  command with `%`, CR, and LF escaped, as GitHub's workflow-command rules
  say, so an argument cannot start a new workflow command.
- When the last attempt fails, the step fails with the command's exit status.

Lix moves a download into place only when it is complete, so a new attempt
does not use a partial file. On your machine, run the commands without the
script, and run them again when a download fails. The Gitleaks installer uses
the retry option of curl, and npm has its own retries.
`npm run test:security-tooling` runs `scripts/ci/retry.test.mjs`, which
proves the policy with a fake download, and
`scripts/ci/check_security_tooling.py`, which checks the workflow. Each
workflow line that names lix or haxelib, other than a comment or a step name,
must be exactly `bash scripts/ci/retry.sh npx --no-install lix download` or
the formatter install `bash scripts/ci/retry.sh npx --no-install haxelib
install formatter <version> --quiet`. The command must stay one shell line: a
one-line `run:` with no deeper line after it, or a line of a `run: |` block.
So an extra option, quotes, a second command, `|| true`, a backslash, or a
folded block fails. The check reads lines, not shell, so a reviewer still
owns other ways to hide a download, such as a variable that holds the word
lix.

CI does not cache the Haxe toolchain. Lix downloads Haxe and the libraries in
3 to 5 seconds per job, so a cache would save little time. Also, Lix checks no
checksum for these files. npm checks each package from its cache against the
integrity hash in the lockfile, but nothing would check a Haxe toolchain from
a cache. A bad cache entry, for example one that a compromised job on `main`
saved, would then run in each later job until the cache key changed.

**The full preflight runs at release.** `npm run public:preflight` combines
Haxe formatting, whitespace, both history scans (the Beads scan in `--full`
mode), the full dependency audit, and `npm test`.

### Feedback rings

Each lane has a ring. The ring says when the evidence is useful, not how true
it is.

| Ring | Use |
| --- | --- |
| R0 focused | Prove one owner while coding: `npm run test:focused -- --id <lane-id>`. |
| R1 local smoke | Catch cheap cross-layer failures: `npm run test:smoke`. |
| R2 pull-request primary | One clean Haxe-to-Next path: the stable Turbopack fixture on Node 20.19.3. |
| R3 extended | Expensive lanes, such as builds with a browser. |
| R4 full | Every current lane on `main` and in the daily run. |
| R5 release | Every claimed Node and bundler cell from clean inputs. |

### Write a test for a behavior change

Before you change meaningful behavior, write down what a user, the framework,
or a consumer should observe. Put this record in the Bead or pull request:

```text
Claim:
Given / preconditions:
When / action or compilation path:
Then / observable result:
Error or edge behavior:
Lowest faithful owner and command:
Expected red reason:
Independent oracle and where it comes from:
Next broader owner:
Tracer bullet, when this is a new capability:
```

Gherkin is optional. What matters is that the behavior and its owner are clear
before a snapshot or a browser run exists.

**Choose the first test.** Use the cheapest layer that still contains the
failure:

- parsing, normalization, selection, codecs, or state changes: a focused
  deterministic test;
- invalid Haxe authoring: an exact negative compile fixture;
- generated signatures: focused generation plus strict TypeScript;
- Next conventions: a real production Next build or runtime owner;
- hydration, navigation, visible mutations, history, focus, and recovery:
  Playwright or another real browser.

A mock is useful only when the mocked boundary is not what you are testing.

**Show it fails first.** Run the test against the missing behavior. Record the
command and the short expected failure. A separate red commit is optional. A
setup failure is not useful red evidence.

**Use an independent expectation.** The expected result must come from outside
the code under test: a public specification, a hand-written minimal result, a
pinned upstream implementation, an invariant, a reviewed golden file with its
source, or a real consumer. Never compute the expected value with the
production code. Never accept a regenerated snapshot only because the
generator produced it.

**Start new capabilities with one tracer bullet.** Before adding many
fixtures, prove one narrow path end to end:

```text
Haxe/HXX source
  -> pinned Genes output
  -> strict TypeScript
  -> Next production build and next start
  -> HTTP or browser observation, when the behavior needs it
```

Stop at the lowest observer that proves the behavior. A generated signature can
stop at strict TypeScript and a production build. Hydration, navigation,
Server Function transport, cache invalidation, and recovery need a running app
or a browser.

**Keep a double lock.** When a build or browser test finds a stable compiler,
generator, codec, or selector bug, add a focused regression at the owner and
keep the real-boundary test. They answer different questions.

**Review high-risk changes separately.** Compiler representation, runtime,
package publication, security, migration, ownership, and compatibility-claim
changes need a review pass that is separate from the implementation. It asks:
was the test really red, is the oracle independent, are negative cases or real
consumers missing, did a mock remove the boundary, did the selector miss a
consumer, and is the claim broader than the evidence? Record the findings and
what you did about them in the Bead or pull request. The reviewer can be
another agent, a person, or a clearly separate self-review.

**Keep claims to what ran.** A green Todo app does not prove the showcases or
the packed CLI. A Turbopack build does not prove webpack or another Node
version. NextJsHx Haxe fixtures do not prove general Genes conformance; the
official Haxe target suite is a Genes claim.

### Why a compiler-aware testing trophy

NextJsHx uses a testing trophy adapted to a compiler, not a fixed ratio of
unit, integration, and end-to-end tests. Most serious bugs happen where two
stages disagree:

```text
Haxe source
  -> Haxe typing and macros
  -> Genes TypeScript/TSX generation
  -> NextJsHx ownership and publication
  -> strict TypeScript and Next analysis
  -> Next build and runtime/browser behavior
```

A route macro can pass its unit test and still emit a shape Next rejects. A
snapshot can look right while TypeScript rejects it. A build can pass while
hydration or cache invalidation fails in the browser. So:

1. **Broad static and compiler checks** reject invalid states early: Haxe
   typing, exact negative diagnostics, deterministic Genes output, strict
   TypeScript, React lint, Next type generation, schemas, and policy checks.
2. **Integration tests are the largest executable layer.** They prove that
   Haxe, Genes, generated TSX, publication, TypeScript, and Next agree.
3. **Focused unit tests** own isolated logic: route parsing, normalization,
   plan validation, selectors, fingerprints, codecs, and state machines.
4. **Fewer production end-to-end journeys** prove what only a running app can
   show: hydration, navigation, streaming, Server Functions, caching, errors,
   security boundaries, and fast refresh.

Every public behavior gets the cheapest focused check for its local invalid
states, one real cross-tool path, and an end-to-end journey when runtime or
browser behavior is part of the claim.

Maintained examples are QA products too. Each one compiles from Haxe, strictly
checks its generated TS/TSX, completes a Next production build, and runs the
behavior it teaches. Browser checks use Playwright with zero retries. Page
errors, console errors, hydration warnings, failed requests, and unexpected
responses fail the test.

### Results, caches, and retries

Focused, changed, smoke, and harness runs write ignored records under
`.nextjshx/testing/`. Each record holds the commit and dirty-patch identity,
the selection reason, the environment, the time taken, the outcome, timeout
and retry state, prepared-build state, the paths that the lane wrote outside
its `mutatingRoots`, the processes that it left running, artifacts, and the
reproduction command.

Failing tests are never retried into green. Playwright has zero automatic
retries. Every lane has a timeout and its own process group with TERM/KILL
cleanup. The runner self-test checks that a failing child, a timeout, and a
lane that leaves a child running are reported as failures, and that the
child is stopped.

A cache or prepared build only saves time. A miss must still produce a correct
run. Generated adapters, `.next`, plans, CLI output, and snapshots are never the
only proof of a claim.

#### Prepared CLI build

`tools/cli/scripts/ensure-build.mjs` has two modes:

- `runtime` compiles only `src/**/*.ts`, which is enough for fixtures that call
  `.tmp/src/cli.js`;
- `test` compiles `src/**/*.ts` and `test/**/*.ts` once for the CLI test lanes.

The helper hashes the CLI sources (and tests in `test` mode), the root and CLI
package metadata, the lockfile, the TypeScript package, the tsconfigs, the
mode, the platform, the architecture, and the exact Node version. It reuses
output only when that fingerprint, the required files, and the digest of the
emitted tree all match. Any change forces a rebuild, and no environment
variable can declare stale output valid. Both modes use the same strict
TypeScript settings.

#### Browser step deadlines

On a heavily loaded host, Chrome can stop answering after it starts.
`browser.newPage()` has no timeout of its own, so a test could wait forever. `scripts/testing/bounded-browser.mjs` gives each
browser lifecycle step its own deadline: launch 120 s, new context 60 s, new
page 60 s, and close 30 s. A step that misses its deadline fails with an error
that names the step, and the test is not retried. The module then stops only
the Chrome process that this Node process launched. It does not change
navigation or assertion timeouts; each test keeps those.

Chrome can also exit and leave a helper process behind. Its own watchdog ends a
teardown that takes more than 10 s, and then a busy network helper can live on
and hold the output pipes that `browser.close()` waits for. So during a close,
the module looks every 2 s for the rest of a Chrome that it launched and that
has exited, stops it, and writes one line about it. The checks end with the
close or at its deadline.
`npm run test:bounded-browser` tests the module.

Some Playwright calls inside a test also have no timeout of their own:
`page.evaluate`, the evaluation step of `locator.evaluate`, `locator.count`,
`page.title`, `page.setViewportSize`, `page.close`, `page.keyboard.press`, and
the context calls `addCookies`, `cookies`, `clearCookies`, and `route`. Each
browser script sends such a call through `withStepDeadline` from the same
module, with a deadline of 60 s. That is longer than the 30 s action timeout of
Playwright, so a slow element still fails with the Playwright error. A call
that has its own timeout, such as `goto`, `click`, `waitFor`, or
`textContent`, keeps it. When a call misses its deadline, the error names the
step, and the browser close that follows keeps that error as its cause. The
error comes from a timer, so its stack does not show the call. For this
reason, each call gives a step name that says what it reads and where, for
example `image.decode() (image 2 of 3, commerce products mobile)`, not only
`locator.evaluate`. `npm run test:showcases:unit` proves this with a fake page
whose `page.evaluate` never answers and a fake image whose `decode()` never
answers. The frozen D4 runner,
`scripts/benchmarks/dx-mistakes.mjs`, does not wrap single calls. It gives
each whole witness one deadline instead.

### Dependency audits

CI runs `npm run security:audit`. It audits every `package-lock.json` that
Git tracks, with no install, and rejects high or critical findings in
production dependencies. The release gate, `npm run public:preflight`, runs
`npm run security:audit:full`, which rejects moderate or higher findings in
the same lockfiles, development tools included. The nightly
`full-dependency-audit` job runs that full audit too, and a finding turns the
nightly run red. A push or pull request never runs the job. Both audits also
compare the `@genes-ts/tooling` archive, which npm audit cannot check, with its
recorded hashes. Dependabot proposes dependency updates.
[Dependency audits and updates](../SECURITY.md#dependency-audits-and-updates)
explains the twins and the archive. The pinned production fixture proves that
the locked versions still build and run together.

### Next.js `agentUpgrade`

Next 16.4 has an upgrade reminder that is on by default
(`experimental.agentUpgrade: "security"`). With the pinned Next release, the
reminder asks the npm registry about Next security advisories in these cases:

- `next dev` asks each time it starts outside CI, for a person, an agent, or
  a script. The answer sets the DevTools security notice. In CI, it asks only
  when Next finds an AI coding agent.
- `next build` asks only when Next finds an AI coding agent, or when a person
  runs it in an interactive terminal outside CI, where Next can show an
  upgrade menu.

Next finds an agent from variables such as `CLAUDECODE` or `AI_AGENT`. When it
finds one and the installed Next is affected, the command stops with an
upgrade notice, and a retry within five minutes continues. That makes the
result depend on the network, the clock, and who runs the command. Every
next.config in `tests/` and `examples/` therefore sets `agentUpgrade: false`:
these builds stay offline and give the same result for a person, an agent, and
CI. Next's private variable `__NEXT_AGENT_UPGRADE` can turn the check on again
over a `false` config; no lane sets it. Security is not lost, because
`npm run security:audit` and Dependabot report vulnerable packages.
`npm run test:next-config-offline` loads every tracked next.config outside
`benchmarks/` and fails when one does not set `agentUpgrade: false`, or when
one in `examples/` does not also set `agentRules: false`. So a new fixture or
example cannot leave the settings out. Its lane, `next-config.offline`, owns
every `next.config.*` path and takes less than a second, so the pre-commit
hook runs it when a config changes, without a Next build. The starter config
from `nextjshx setup --typed-routes` keeps Next's default, so real
applications still get the reminder. The TypeScript benchmark twins in
`benchmarks/field-ledger-ts` and `benchmarks/commerce-ts` set it too, with
`agentRules: false`, as their Haxe apps do (nxhx-s8y.6.31), and
`npm run test:d8-fixtures` checks their lines.

### Next.js `agentRules`

With the pinned Next release, `next dev` writes its agent rules into
`AGENTS.md` in the app folder each time it starts, for a person, an agent, or
CI. It also writes upgrade instructions there unless
`experimental.agentUpgrade` is `false`. Earlier releases wrote the rules only
when they found an AI coding agent, for example from the `CLAUDECODE` or
`AI_AGENT` variable. In an example, that file is new and Git does not track
it, so the tree is not clean after a dev run. Every next.config in `examples/`
therefore sets `agentRules: false` and `agentUpgrade: false`, and `next dev`
writes no `AGENTS.md` there. The lanes that start `next dev` also give the server
only the variables in `scripts/testing/dev-server-env.mjs`, the same list as
the D8 fixture proof. The lanes fail if `AGENTS.md` changes. Both D8
fixtures keep both settings: the Field Ledger example and its frozen twin
have them (see [dx-benchmark.md](dx-benchmark.md#agentsmd)). The starter
config keeps Next's default.

## Part 2: What each lane proves

Each section below names a command and the evidence it produces. The linked
feature documents hold the full contracts.

### Boundary-decision evidence

`npm run test:architecture` validates every ADR's required metadata and
sections, accepted-index links, and architecture index. ADR 0003 additionally
locks the seven-category boundary model, one-Haxe-module rule, generated
component/action refs, targeted DCE policy, generic directive and side-effect
primitives, Haxe/renderer/Next enforcement split, cache request-API limits,
environment containment, and all rejected alternatives.

ADR 0004 additionally locks server-default and neutral component semantics,
zero-argument client declarations, the caller-sensitive `.client()` static
extension, deterministic private adapter targets, children/slot composition,
native async Server Components with Suspense/error handling, third-party and
native TypeScript interop, compatibility migration, the layered evidence split,
and rejected nominal/direct-emission/custom-runtime alternatives.

This is contract evidence, not a substitute for the downstream executable
fixtures. Client components, Server Functions, cache boundaries,
serializability, and explicit environment markers each provide Haxe failures,
strict generated TypeScript, `next build`, and runtime/browser or HTTP proof
under that decision. The architecture test prevents those implementations from
silently redefining the graph.

### Environment-boundary and containment evidence

`npm run test:environment-boundaries` compiles explicit `@:next.serverOnly`
and `@:next.clientOnly` modules twice in both genes-ts output profiles and
requires byte-identical generated trees. Six exact side-effect imports must
remain binding-free and ahead of application statements under full DCE. The
focused semantic modules are also rejected if they contain TypeScript `any`, a
compiler cast, suppression, private Next import, or compiler-host path, and the
complete Next fixture runs with strict TypeScript and `skipLibCheck: false`.

Four isolated Haxe negatives require exact source-positioned diagnostics for
client request-header access, client-to-server-only import, server-to-client-
only import, and two boundary owners in one Haxe module. Those early checks are
deliberately incomplete: the harness separately creates a native TypeScript
Client Component that imports the generated server-only implementation and
requires pinned `next build` to fail. Next remains the final graph oracle.

The positive production build receives one named sentinel through
`ServerEnvironment.get`, proves server rendering observed it, and scans every
browser JavaScript chunk. The client-only helper must be present while both the
server environment key and its sentinel value are absent. This is executable
containment evidence for the fixture, not a claim that a marker sanitizes
values returned in HTML, props, or Server Function results. The complete
contract is in [environment-boundaries.md](environment-boundaries.md).

`npm run test:clientification-boundaries` builds two equivalent routes through
the real CLI and pinned Next production compiler. The positive route
server-renders a substantial shared catalogue and hydrates one leaf counter;
the negative control places the client boundary above the catalogue. Its
deterministic report must stay path-sanitized, map both adapters to final
client-reference chunks, show the catalogue only in the high Haxe dependency
subtree, and measure the leaf closure as smaller. See
[clientification-reports.md](clientification-reports.md).

### Client Component and serializable-prop evidence

`npm run test:client-components` compiles one Haxe-owned hydrated component and
one server page twice, requires identical generated tree digests, validates the
schema plus reviewed plan snapshot, and checks that the server module imports
only the generated boundary adapter. The adapter must contain exactly one
first-position `"use client"`, retain a precise
`ComponentType<Parameters<typeof Implementation.render>[0]>` signature, and
keep the implementation reachable under full Haxe DCE.

The runner also asks the compiler two editor questions about a prop of the
referenced component, in an editor buffer of the server page (no file
changes): go-to-definition and hover on `label` in
`propsOf(Counter).label`. The server page types the component with a
generated props class that copies each authored props field. Definition must
select the authored name `label`, and hover must give the whole authored
declaration, as plain Haxe answers for the authored field. Before
nxhx-s8y.2.22, the copy had no name position of its own, so definition
selected the whole field. The copy reads the name position from a field that
the Haxe `ClassField` typedef does not declare, so
`tests/client-components/build-name-position.hxml` also gives it a field
without one: the copy must then get the position of the whole field.

The positive fixture exercises strings, booleans, integers, floats, a string
enum abstract, nested immutable records, arrays, nullability,
undefined-capable values, ReactNode child composition, a reviewed Next Hook, a
Haxe custom Hook, raw and semantic state/memo tuples, generic Haxe Hook export,
native TSX consumption, import aliasing, an ordinary `use*` helper, and conditional
and looped React `use` over `CachedPromise`. Twenty-eight isolated failures lock
exact paths and messages for the original prop/graph controls plus Hook
conditions, aliases, loops, callbacks, event handlers, protected blocks,
post-return and outside-render calls, special `use`, uncached Promise input,
locally provable purity defects, callable semantic state, non-inline memo
dependencies, wrong replacement values, and unreviewed Hook exports. Failed
typing must not leave an adapter plan.

The runner then builds the actual host CLI, publishes the adapters into a clean
Next fixture, runs the pinned official React Hook/dependency/purity rules on applicable
native/adaptor TSX plus independent negative controls, runs strict TypeScript
and a pinned-Next Turbopack production build, and regenerates to prove byte
stability. A production browser observes `usePathname`, the server-composed
child, and a hydrated Haxe counter click from `2` to `3`; page errors, console
errors, and failed responses are all fatal. The normative contract is in
[client-components.md](client-components.md) and
[react-hooks.md](react-hooks.md).

### Server Function and action-ref evidence

`npm run test:server-functions` compiles a Haxe-owned native action module, a
Client Component action consumer, and a Server Component observer twice. It
requires identical generated trees and plans, exact `use server` plus named
async wrapper signatures, and a client implementation that imports only the
generated action ref with its precise `FormData -> Promise<Void>` type.

Eight isolated failures reject a synchronous export, a class argument, a broad
result, an optional argument, a convention-colliding path, an unmarked public
field, an invalid ref, and a raw Client Component-to-action implementation
edge. No failure may leave a plan. The renderer unit lane also refuses missing
directives, wrong imports, weakened signatures, renamed exports, or route
config on the action module.

The runner publishes through the real CLI, runs strict TypeScript and a pinned-Next
Turbopack production build, then submits a native form in Chrome. The
HTTP exchange must execute the Haxe action, set an HTTP-only SameSite cookie,
and expose the mutation through a re-rendered Haxe Server Component. Codec
evidence proves React's reserved `$ACTION_*` field is hidden without allowing
an arbitrary extra form field. Page errors, console errors, and failed
responses are fatal. The normative declaration, value, transport, and security
contract is in [server-functions.md](server-functions.md).

### Cache Component and invalidation evidence

`npm run test:cache-boundaries` compiles shared, private, and remote standalone
cached functions plus a module-cached page twice. It requires identical plans,
validates the closed `cache-function` intent, and proves that function
directives occur inside each precise async wrapper while the page directive is
the first bytes of its convention module. Generated consumers import the
cached adapter rather than the raw implementation, and no plan or adapter may
contain `any` or `unknown`.

Nine isolated failures reject a known direct request-header read from ordinary
caching, missing Cache Components authorization, private caching without its
experimental opt-in, a synchronous cached function, a class-valued argument,
a synchronous module-cached page, Cache-Components-incompatible
`dynamicParams` and `revalidate` segment exports, and a page importing the raw
cached implementation instead of its generated ref. Failed typing must not
publish a plan.
Renderer tests independently reject unsupported directives, unsafe targets,
weakened signatures, config fields, and a Next version other than the pinned one.

The runner publishes with the real CLI, runs strict TypeScript and a pinned
Next Turbopack production build, and checks deterministic regeneration. It
then starts `next start` and calls the Route Handler: two equal keys must reuse
one invocation, a different key must compute separately, and an immediate
`revalidateTag` must force the first key to compute again. Private and remote
variants receive directive/build proof; the runtime semantics exercised here
are deliberately the stable shared-cache path. The normative capability,
authoring, and security contract is in
[cache-components.md](cache-components.md).

### Public-surface inventory evidence

`npm run test:next-surface` renders the reviewed pinned-Next allowlist twice
through the pinned TypeScript 6.0.2 checker and requires both results to match
the checked manifest byte for byte. It reverses the source entrypoint, export,
and exclusion arrays and requires the same normalized output, independently
recomputes the aggregate surface hash, and verifies the exact P0/P1/P2 module
classification and package-relative declaration paths.

The fixture also proves that every `next/dist/**` declaration origin is indexed
separately with no compatibility promise and no allowed runtime import. It
checks that Web `Request` comes only from the pinned DOM library and that a
publicly declared overload such as `next/cache.cacheLife` is not mislabeled as
internal. Negative cases reject a missing export, a wrong export kind, a wrong
Next version, a changed signature hash, and an unknown fixture reference. The
normative selection and update policy is documented in
[binding-policy.md](binding-policy.md).

### Declaration-ingestion and drift evidence

`npm run test:next-bindings` renders the binding IR, generated
`ServerRuntime.hx`, curated implementation records, and clean JSON/Markdown
drift reports twice and requires byte-for-byte equality with the checked
files. It independently recomputes canonical IR, generated-file,
curated-source, and report hashes; verifies exact pinned Next and TypeScript
6.0.2 identities; and accounts for all 68 exports and 78 selected declaration
nodes without install-tree or machine-local paths. The checked implementation
manifest must account for the exact 38 B03-B04 exports and 35 source outputs;
the B05 manifest must then account for 27 more P0 exports, the P2 `next/og` and
`next/web-vitals` exports, and 25 more source outputs. The final state is 67
curated exports, one generated export, and no pending export.

The safety matrix requires all upstream `any` and `unknown` occurrences to
have one signature-pinned reviewed action and compares the complete eight-entry
exception set to a checked snapshot. A supported literal-union probe succeeds;
a mapped-type probe must report the construct and stop before Haxe emission.
The generated positive Haxe fixture accepts the three Next runtime literals
and `undefined` absence, while the paired compile-fail probe rejects an
arbitrary `"deno"` string.

Synthetic valid IR candidates exercise every drift decision: an internal-only
declaration move is compatible, a new export is additive, changed declaration
documentation requires behavioral review, and a removed export is breaking
with its owner and fixture. The checked referenced-type graph must reach
`InternalLinkProps` from `LinkProps` and `PrefetchOptions` from `useRouter`.
It must also reach Next's global `RequestInit` augmentation and its
`NextFetchRequestConfig` from `globalThis.Request`, and must not hold the
`Window` augmentation, which no reviewed export reaches.
A changed referenced type is breaking for every export that reaches it. The
report names it once per module: `InternalLinkProps` gives one finding for
both `next/link` exports, and `RequestCookies` gives one finding for the two
`next/headers` exports and one for the five `next/server` exports. An export
whose own signature changed still lists its changed referenced types:
`NextConfig` reports both. An unchanged referenced type that moves is
compatible, a baseline without the graph asks for one behavioral review, and a
candidate without the graph is breaking. The test also proves that CI cannot run the update
mode and that a changed generated extern is refused without an exact
`acceptedTransitions` record. The normative parser, override, and review rules
are documented in [binding-policy.md](binding-policy.md).

### Installed and upstream declaration-drift evidence

`npm run test:next-drift` exercises the real package-root projection rather
than stopping at synthetic IR. It renders the installed pinned-Next surface
twice, requires byte-identical JSON/Markdown reports, and proves that the
candidate IR hash is exactly the checked stable hash. This is the local form of
the blocking `npm run drift:next:stable` CI lane.

Negative candidate packages are modeled without changing `node_modules`: one
reviewed export is absent and one changes kind. Both produce a blocking report
whose stable diagnostic names the exact owning binding Bead and fixture. A
separate candidate moves an unchanged declaration between internal paths and
must remain compatible with zero breaking changes. Without that normalization,
routine Next refactors could look like public API breaks; without the negative
controls, a real removed or changed public export could be mislabeled as a
private move.

The referenced-type control reproduces the Link and router prefetch change
that the signature-only gate missed. It projects the two reduced packages in
`tests/next-drift/prefetch-referenced-types` into candidate IRs. Their
`LinkProps` and `useRouter` declarations are identical, so the same IRs
without the referenced-type graph give a clean report. With the graph, drift
exits 1 and names `InternalLinkProps` for `next/link.LinkProps`, and
`PrefetchOptions` and `PrefetchKind` for `next/navigation.useRouter`. A copy
of the first package with only formatting changes stays clean.

The global-augmentation control projects the two reduced packages in
`tests/next-drift/global-augmentation-referenced-types`. Each holds only an
`index.d.ts` that loads `types/global.d.ts`, where Next adds `next` to the
global `RequestInit`. The graph of `globalThis.Request` holds exactly that
`RequestInit` augmentation and `NextFetchRequestConfig`. When
`NextFetchRequestConfig` gains a field, drift exits 1 and names it for
`globalThis.Request`; the changed `Window` augmentation, which no reviewed
export reaches, is not reported. The policy is in
[binding-policy.md](binding-policy.md#referenced-types).

`npm run drift:next:upstream` reads either the exact configured, clean source
checkout or the package root named by `NEXTJSHX_NEXT_PACKAGE_DIR`. It writes a
separate candidate surface plus classified JSON and Markdown under
`.nextjshx/next-drift/`; it never changes the checked stable surface or IR. CI
installs the exact canary that `support_matrix.json` pins, newer than the
stable pin, without lifecycle scripts, and runs this lane as non-blocking early
warning, while always copying the Markdown report into the workflow summary.
Canary evidence is never accepted by refreshing the stable hashes. The
report's **Actionable Beads** section maps each breaking or behavioral finding
to the Bead listed under `framework.next.upstream.followUps`; the lane fails
when a finding has no Bead. The package-version row is lane identity, not a
separate product-surface task.

### New stable release evidence

Dependabot opens no version updates for Next and React (see
[`.github/dependabot.yml`](../.github/dependabot.yml)), so nothing else says
when a newer stable release is out. `npm run drift:releases` reads the
`latest` dist-tag of `next` and `react` from the public npm registry and
compares it with `support_matrix.json`. It sends one anonymous GET per
package, with a 20-second deadline, and writes no file.

- A registry release newer than the pin: exit 1, and the message names the
  upgrade steps of "Changing the Next.js version" or "Changing the React
  version" in [compatibility.md](compatibility.md).
- A newer React that the pinned Next does not accept: exit 0, and the message
  says that the React upgrade waits for a Next release. The check reads
  `peerDependencies.react` from the installed `next` package
  (`node_modules/next/package.json`), which npm installs from the lockfile, so
  this needs no request.
- A prerelease or malformed `latest` tag, an HTTP or network error, a missed
  deadline, a missing or different installed `next`, or a peer range form
  that the check does not read: a warning and exit 0, because the check runs
  again the next night.
- On GitHub Actions, each newer release and each warning is also a warning
  annotation on the run's summary page.

The nightly `stable-release-watch` job installs the locked packages, then runs
the check as a step that continues on error, like the canary drift step. The
whole job also continues on error, so a failed install does not turn the
nightly run red. `governance-result` does not need the job. A push or pull
request never runs it.

`npm run test:release-drift` (lane `compat.release-drift`, in the CI harness
job) proves these rules against stubbed registry answers and stubbed `next`
packages with made-up versions. The test replaces the global `fetch` with one
that throws, so it cannot use the network. One more test reads the installed
`next`: it must be the pinned version, and the pinned React must satisfy its
react peer range, so the check can read the real range.

### Blocking Node and bundler matrix

The stable production fixture runs as a four-cell blocking matrix:

| Node.js | Turbopack | webpack |
| --- | --- | --- |
| 20.9.0, the declared engine floor | build + runtime smoke | build + runtime smoke |
| 24.18.0, the pinned current LTS | build + runtime smoke | build + runtime smoke |

Every cell compiles Haxe, publishes owned adapters transactionally, runs Next
type generation and strict TypeScript, builds the pinned Next
application, and exercises the same HTTP and browser smoke contract. This
distinguishes the actual minimum supported Node release from the 20.19.3
development baseline, and makes webpack compatibility a tested statement
rather than a planned one.

### Core and navigation parity evidence

`npm run test:next-core-navigation` compiles one positive Haxe consumer through
genes-ts, then validates the emitted output against the pinned public Next
declarations with strict TypeScript 6.0.2 and `skipLibCheck: false`.
The consumer calls every selected `next/navigation` runtime export, every
supported router and read-only search-params method, `router.prefetch` with
and without its options, both exact runtime `RedirectType` properties, the
nullable compat router, and all six B03 root types.

Output assertions require public namespace imports from `next/navigation` and
`next/compat/router`, reject every `next/dist/**` import and TypeScript `any`,
and prove each redirect/error wrapper returns exact TypeScript `never`. They
also lock the `NextConfig` `any`-to-`unknown` safety projection, exact
Metadata/Viewport/Route projections, and cast-free runtime redirect literals
and prefetch kinds. `prefetch-parity.ts` checks in strict TypeScript that the
Haxe `PrefetchKind` values equal the `kind` option of Next's `router.prefetch`.

Five focused Haxe failures reject mutation through
`ReadonlyURLSearchParams`, a numeric search-params entry, an arbitrary
redirect literal, a non-Boolean router option, and an unknown prefetch kind. A separate generated-TypeScript failure proves the raw open
Metadata representation does not bypass Next's nested validation and that a
fixed `useParams` target must satisfy Next's public generic constraint. The
runner deletes all temporary output on success or failure.

### Component and font TSX parity evidence

`npm run test:next-components` compiles one HXX consumer that uses all 18 B04
exports, then runs strict TypeScript 6.0.2 with `skipLibCheck: false` against
the pinned Next and React 19. The emitted consumer must import Link, Image, Form,
dynamic, Script, Inter, Roboto, and local font directly from their public Next
entrypoints. Local Haxe modules may appear only as type imports; a component or
font wrapper import fails the test. The runner also rejects `next/dist/**` and
TypeScript `any` anywhere in the emitted B04 boundary.

The consumer also renders `nextjs.raw.react.Suspense`, requiring a direct
public named import from React and strict checking of `fallback`, `name`, and
children. This small shared React surface was added when Cache Components
required the maintained todo app's request-time list beneath a Suspense
boundary; keeping it in `nextjs.raw.react` avoids an app-specific wrapper.

The same positive fixture references `NextLink`, `NextImage`, `NextForm`, and
`NextScript` only as HXX tags. Exact output assertions prove each semantic,
JSX-safe name survives as a capitalized component import and tag and never
becomes the intrinsic `<link>`, `<img>`, `<form>`, or `<script>` spelling. This
guards a collision first found during real showcase prerendering without
weakening or replacing the faithful raw bindings.

The positive fixture covers required and spread props in actual TSX,
`useLinkStatus`, `getImageProps`, static image metadata, a custom image loader,
a typed dynamic component, font calls with and without CSS variables, and each
named Link prefetch value. `prefetch-parity.ts` checks in strict TypeScript
that the Haxe Link prefetch values equal the named values of Next's own
`prefetch` prop. Six focused Haxe failures prove missing Link href, the
router-only `"full"` as a Link prefetch, missing Image alt, Form
`prefetch: true`, an unknown Script strategy, and a wrong Inter axis fail before
generation. A separate emitted-TSX oracle proves Next/React reject missing
component props, a `"full"` Link prefetch, a dynamic component without its
required prop, an invalid Script strategy, and a font variable without the
`--` prefix. This split is
intentional: Haxe provides earlier ergonomic errors where it can, while the
canonical Next declarations independently protect the final output.

### Reviewed package-integration evidence

`npm run integrations:check` validates the schema-closed package inventory
against the installed npm tree and lockfile. It requires exact direct version
pins, SHA-512 package integrity, license and repository provenance, the public
declaration selected by the ESM import condition, declaration SHA-256, required
exports parsed through TypeScript, safe owned-source/evidence paths, canonical
ordering, and the no-broad-type policy in repository-owned Haxe and native
facades.

`npm run test:integrations` runs the same positive contract plus exact negative
controls for version drift, a removed public export, changed declaration bytes,
and a repository-escaping evidence path. Package-specific child fixtures extend
this shared lane with strict Haxe/TypeScript/Next and browser behavior rather
than reimplementing provenance checks. The normative ownership and upgrade
workflow is in [ADR 0007](adr/0007-reviewed-npm-package-integrations.md) and
[package-integrations.md](package-integrations.md).

### Maintained showcase matrix

`npm run test:showcases` turns the shared shadcn package and three example sites
into one release-facing lane. It validates authored source and exact pins,
requires the focused HXX positive/negative UI contract, compiles each site twice
and compares all durable generated bytes, then runs strict TypeScript and the
real Next production build. Expected prerendered routes are read from Next's
manifest rather than inferred from console output.

Each built site is then served with `next start` and driven in system Chrome at
1440 × 1000 and 390 × 844. The lane checks hydration, typed navigation,
generated metadata, custom not-found views, horizontal overflow, console/page
errors, failed requests, lazy images, the tide controls, blog navigation,
commerce filtering, cart quantity and total, and product navigation.
If the server exits during this pass, the lane reports the exit with the
server output, and the browser error becomes its cause. A browser close that
also fails keeps that report as its own cause. `npm run test:showcases:unit`
tests this with a fake server and a fake Chrome.

React reports a missing or repeated list `key` only in its development build,
so the production browser cannot see these mistakes. After the browser pass,
each site runs once under `nextjshx dev` with Turbopack. The lane requests
every prerendered route and then loads it in Chrome. Before it loads the next
route, it waits until React has hydrated every element of the page, because
React reports a repeated key while it hydrates and an idle network does not
show that hydration is done. React marks each element that it hydrates with a
private property (`__reactFiber$…`); if a React release renames it, the wait
fails after 60 s and names the elements, so the lane fails instead of passing
by mistake. The wait skips the elements that are added outside React: Next's
scripts, the `<meta>` tags that Next writes into the stream for a
`notFound()` (`name="robots"`, and `name="next-error"` in development) or a
redirect (`id="__next-page-redirect"`), the hosts of its dev overlay and
route announcer, the span that Recharts adds to measure text, and the
screen-reader instructions and live region that dnd-kit adds. Any other
element without React fails the wait, a `<meta>` of another kind too.
That includes the server markup of a streamed Suspense boundary that has not
arrived, its `<template>` placeholder and its fallback: React removes it when
the content of the boundary arrives, or when React renders the boundary in
the browser instead, so the wait lasts until then. React streams a finished
part of such a boundary in a hidden `<div id="S:n">`. It moves the content
into the boundary when the boundary arrives, but leaves the div, hidden,
when it renders the boundary in the browser instead. It does that for a
`notFound()` inside a streamed page, and also after a server error in the
boundary. So the wait skips the div only on a page with the
`<meta name="robots" content="noindex">` that Next writes into `<body>` for
a `notFound()`. On any other page the div fails the wait.
The commerce bag lines appear only after a click, so for commerce Chrome
then adds two products to the bag and opens it. The lane fails if React's
missing-key or repeated-key warning appears in the server log or the browser
console. The server render reports a missing key. Only the browser
reconciler reports a repeated key.

Each dev server, the webpack pass of Field Atlas included, gets only the
variables of the shared allowlist, and the lane fails if `AGENTS.md` changes
(see [Next.js `agentRules`](#nextjs-agentrules)). The dev session keeps its
locks in a `.genes` folder. Git ignores that folder, and the lane removes it.

Field Atlas then runs once more under `nextjshx dev` with webpack. `@next/mdx`
compiles MDX through its own webpack rule, so a page that works with Turbopack
can fail with webpack. This pass requests every prerendered route and fails
unless each one answers HTTP 200 and the MDX dispatch page has the title from
its Haxe layout. It uses no browser, so only the MDX showcase pays for one more
dev server start.

The landing site, the cheapest to build, is then built once more with
`nextjshx build -- --webpack`. The stable fixture matrix calls
`next build --webpack` directly, so this is the only lane that sends webpack
through the CLI's complete build gate. Each build and dev pass also reads the
line where Next names its bundler, for example `▲ Next.js <version> (webpack)`,
and fails if Next used a different bundler. A bare build must use Turbopack.

The `content.blocks` lane renders portable content in React's development build
and fails on the missing-key warning. React's server renderer never reports a
repeated key, so the lane also walks the rendered element tree. Every element
of a children array needs a key, and keys in one array must differ. The input
repeats paragraph text and data labels. The walk reads `_store.validated`, a
private field of React elements; if a React release drops it, the walk fails
instead of passing. The lane also renders each block on its own with
`renderBlock(block)`: the element must have no key (not the string `"null"`)
and the same markup as the keyed form.

These checks have limits:

- The Field Ledger key check is in the `todo.dev` lane, because the shared
  Playwright spec is frozen.
- A list that appears only after an interaction is checked only when a lane
  makes that interaction. The lanes open the commerce bag, and they show the
  Field Ledger form issues, Board lanes, and command desk.

Cleanup removes only dedicated build roots and adapters listed in the validated
ownership manifest. The detailed site/surface map and TSX ownership rationale
are in [showcases.md](showcases.md).

### Request, cache, and Route Handler parity evidence

`npm run test:next-server` compiles a Route Handler-style Haxe consumer that
uses all 27 B05 P0 exports: the Web Request/Response contracts, every reviewed
`next/headers` and `next/cache` function, and the selected `next/server`
classes, callables, configuration types, and helpers. It then validates the
emitted TypeScript with version 6.0.2, `strict: true`, and
`skipLibCheck: false`. The fixture explicitly loads Next's published ambient
type declarations because importing `next/server` reaches compiled-module
stubs that Next documents for library-check-enabled consumers.

Output assertions require direct public imports from `next/headers`,
`next/cache`, and `next/server`; no repository-owned extern may become a local
runtime wrapper. The runner rejects `next/dist/**`, TypeScript `any`, and
machine-local paths across the emitted B05 boundary. It also locks Promise
returns for async request APIs, the safe `Request`/`Response` JSON projection,
typed `NextResponse.json` bodies, closed cache/path values, explicit mutable
cookie intent, discriminated proxy matchers, and native URL/user-agent calls.

Six Haxe failures reject a raw string cache profile, the obsolete one-argument
`revalidateTag` call, mutation through read-only headers or cookies, a host
matcher without its required value, and assigning untrusted request JSON to a
string. Eight strict TypeScript failures independently reject invalid Next
arguments and proxy results. A deliberate negative control compiles the same
unchecked JSON claim against upstream `NextRequest` alone: it succeeds because
the DOM declaration still returns `Promise<any>`. The paired safe projection
fails on `unknown`, demonstrating why B05 needed the Haxe-side correction
without changing the Next runtime.

The lane also compiles a TSX consumer of the P2 `next/og` `ImageResponse`. Three
more Haxe failures reject a text element, an unknown renderer, and a font weight
that is not a multiple of 100; two more strict TypeScript failures reject the
text element and the unknown renderer. `og-parity.ts` checks that the Haxe
emoji, renderer, font weight, and font style values equal Next's own unions. The
lane does not draw an image.

For `next/web-vitals`, the lane compiles a component that reports metrics, and
one more Haxe failure rejects a `switch` that misses a metric name. Next ships
no declaration for the metric, so the lane runs Next's included library with a
small browser stand-in and compares the reported field names with the Haxe type.
It also compares the metric names with the calls in Next's hook, and the Haxe
type with the declaration that strict projects copy.
A control expects TypeScript to refuse Next's own declaration; it fails when
Next ships the missing types, and then the workaround must go.

### Semantic codec evidence

`npm run test:codecs` compiles the same exact JSON, native form, and URL query
decoders through the TypeScript and classic JavaScript genes-ts profiles. The
TypeScript lane uses compiler 6.0.2 with `strict: true` and
`skipLibCheck: false`; its generated success response must retain the complete
anonymous body shape instead of widening to an opaque response.

The Node lane executes native `Request`, `FormData`, and `URLSearchParams`
behavior. Positive controls decode a closed todo body, form Boolean, both
signed 32-bit endpoints, and repeated tags. Eight malformed controls require
typed issue codes and paths for invalid JSON syntax, a wrong JSON field type,
a missing JSON field, an extra JSON field, an unparseable form request, a
duplicate scalar form field, an extra query field, and integer overflow. Two
focused compile-fail builds prove an `Unknown` cannot be
returned as a domain string and a function cannot pass the checked response
encoder.

The runner scans emitted semantic modules for TypeScript `any`,
`Register.unsafeCast`, TypeScript suppression comments, private `next/dist/**`
imports, and machine-local paths, then deletes temporary output on success or
failure. The normative API and the reason it was introduced are documented in
[codecs.md](codecs.md).

### Positive and negative Haxe fixtures

[tests/haxe/fixtures.json](../tests/haxe/fixtures.json) is validated against a
closed JSON Schema. A positive entry names a repository-relative `.hxml` build
that must exit successfully. A negative entry additionally records the exact
nonzero exit, stable `NXHX-*` diagnostic code, source file, line, character
range, and message. The negative runner rejects a changed location, a changed
code, an extra NextJsHx diagnostic, and an unexpected success.

Keep negative fixtures focused on one contract. When adding one:

1. Put its Haxe input and build file under `tests/negative/<case>/`.
2. Emit one actionable diagnostic with a stable category code.
3. Add the exact expected diagnostic to `tests/haxe/fixtures.json`.
4. Run `npm run test:haxe:negative` and review the failure before accepting any
   expectation change.

### Adapter-plan evidence

`npm run test:adapter-plan` produces the schema-v2 plan from real typed Haxe
declarations without generating or executing application JavaScript. Forward
and reverse registration orders must produce identical bytes, and the result
must validate against
[schemas/adapter-plan.schema.json](../schemas/adapter-plan.schema.json) and the
reviewed snapshot. The fixture also checks repository-relative type, field, and
metadata ranges.

The duplicate-target case starts with sentinel plan bytes. Compilation must
fail with one exact `NXHX-PLAN-DUPLICATE-0001` diagnostic at the canonical
conflicting source range while leaving that sentinel unchanged. This proves
complete plan validation precedes plan publication; it does not grant
permission to write an App Router target.

### Route-pattern evidence

`npm run test:routes` parses root, static, dynamic, catch-all, optional
catch-all, String-backed abstract, codec-backed domain, grouped, parallel, and
all four interception-depth routes from real typed Haxe declarations. Forward
and reverse registration orders must produce the same canonical topology model
and match
[route-patterns-v1.json](../tests/snapshots/route-patterns-v1.json). The builds
use `--no-output`, and the runner rejects both application JavaScript and an
absolute compiler-host path in the result.

The negative matrix compiles one failure at a time and compares the exact
source file, line, character or line range, stable diagnostic code, and
message. It covers unsafe paths; malformed groups, slots, and interception
markers; insufficient interception depth; duplicate or misplaced params;
missing and extra fields; every wrong cardinality; optional fields; and invalid
or missing codecs. The fixture classpath includes the installed genes-ts source
directly so optional catch-all evidence checks the actual
`genes.ts.Undefinable<Array<String>>` type without activating runtime code
generation. The normative contract is documented in
[route-patterns.md](route-patterns.md).

### Page and layout declaration evidence

`npm run test:page-layouts` installs the global declaration macro before
typing application classes. Its positive matrix covers root, dynamic, grouped,
parallel, and intercepted pages; root, nested, and typed parallel-slot layouts;
synchronous and Promise element results; Promise-shaped params/search params;
React-node children/slots; and canonical injected page hrefs. The
schema-validated snapshot locks all four exact
source ranges, extensionless implementation imports, convention targets, and
route-literal `PageProps`/`LayoutProps` signatures while proving render
business logic never enters the plan.

A second genes-ts lane inspects exact `Route<Pattern>` href projections, proves
inline callers retain no server page import, and passes strict TypeScript with
`skipLibCheck: false`. Eleven isolated macro controls lock missing render,
structural props lookalikes, unvalidated query input, dynamic-param mismatch,
wrong render output, an unreviewed public field, and unmarked, mutable,
optional, or wrongly typed layout slots. A direct search-parameter mutation is
the twelfth Haxe failure.
Failed typing must leave no plan bytes, including for
ordinary Haxe errors after plan preparation. The normative contract and
positive/negative examples are in [pages-and-layouts.md](pages-and-layouts.md).

### Metadata, static-param, and segment-config evidence

`npm run test:metadata-segment` extends the page/layout contract with three
positive declarations: static page metadata, Promise-returning generated page
metadata and static params, and synchronous layout metadata/static params. The
schema-validated snapshot locks exact `Metadata` and `ResolvingMetadata`
imports, route-aware props, static-param array signatures, and tagged literal
config. A genes-ts build proves the compile-time `SegmentConfig` marker and
`segment` field are erased before runtime output.

The runner builds the host CLI, renders the real adapters, and requires direct
literal exports with no assertion or broad type. Strict TypeScript with
`skipLibCheck: false` independently checks the complete implementation/adapter
boundary. Fourteen isolated failures cover wrong or conflicting metadata,
structural props, wrong parent metadata, static-param route mismatch or static
route use, experimental runtime, meaningless `true` revalidation, invalid
duration/regions/field names, runtime config expressions, and foreign qualified
lookalikes for the config marker or runtime values.

The stable fixture is the final oracle: the pinned Next release's plugin and production
build accept the direct config, prerender two Haxe-generated product slugs, emit
static and generated titles, and return 404 for a slug excluded by
`dynamicParams: false`. The normative authoring contract is in
[metadata-and-segment-config.md](metadata-and-segment-config.md).

### Route Handler declaration evidence

`npm run test:route-handlers` installs the global declaration macro before
typing application classes and produces a schema-v1 adapter plan with no
application output. Its reviewed snapshot requires one
`api/echo/[id]/route.ts` intent, a derived relative genes-ts import, a public
`next/server` request type import, and canonical DELETE, GET, and POST exports.
Direct responses retain a direct `globalThis.Response` signature; async Haxe
methods retain `Promise<globalThis.Response>`. Every export independently uses
Next's `RouteContext<"/api/echo/[id]">` route literal, and the runner rejects
broad TypeScript boundary types or a compiler-host path.

Five isolated negative modules lock exact source ranges, codes, and messages
for a duplicate GET export, unsupported TRACE annotation, a structural context
substitute, route params missing the dynamic `id`, and a String return. Each
failure must leave the rejected plan absent. The stable fixture then proves the
same API beyond snapshots: genes-ts emits the implementation, the CLI renders
and publishes the adapter, strict Next/TypeScript checks it, Turbopack builds
it, and a production server executes GET, POST, and DELETE. The normative
authoring contract and positive/negative examples are in
[route-handlers.md](route-handlers.md).

### Loading, error, not-found, and slot-default declaration evidence

`npm run test:special-files` installs the special-file declaration macro and
types Haxe-owned loading, error, not-found, and parallel-slot default
components without emitting application JavaScript. Its schema-v1 snapshot
locks exact convention targets,
extensionless genes-ts imports, one default export per file, server-owned
loading/not-found modes, and the error boundary's first-position `"use
client"` directive. The error signature remains exactly
`Error & { digest?: string }` plus `reset: () => void`; every component imports
React's module-owned JSX type and contain no broad TypeScript boundary.

The generated-TSX lane proves semantic `ErrorProps` exposes the Error message
and a directly usable reset callback, permits async loading/default components,
and passes strict TypeScript with `skipLibCheck: false`. Nine isolated macro
controls lock missing render, unexpected loading/not-found arguments, a
structural error-props lookalike with a wrong reset signature, an async client
error, a non-element result, a structural default-props lookalike, a default
outside a slot, and wrong inherited default params. A direct one-argument reset
call supplies the tenth Haxe control. Every failure emits one exact diagnostic
and no rejected plan bytes.

The stable fixture goes beyond plan and source snapshots. It transactionally
publishes all twelve convention adapters, completes pinned-Next typegen, strict
TypeScript, and a Turbopack production build, then starts `next start`. Raw HTTP
proves static/generated metadata and generated params, that the Haxe loading
fallback precedes resolved bytes, and that both not-found paths retain status
404. System Chrome, controlled through pinned browser-core code without a
downloaded browser binary, proves a typed intercepted route preserves its feed
and opens a Haxe dialog on soft navigation, reloads to the canonical Haxe photo
page with the Haxe slot default, visibly hydrates the Haxe 404, and sends a
client render failure through the Haxe error/reset contract. The normative
special-file contract and examples are in [special-files.md](special-files.md).

### Request proxy declaration evidence

`npm run test:proxy` installs the root proxy declaration macro, snapshots one
canonical `proxy.ts` intent with bytewise-sorted matcher literals, and compiles
the retained genes-ts implementation under strict TypeScript with library
checks enabled. Seven isolated failures lock missing functions, wrong request
and return types, matcher expressions and duplicates, unreviewed public fields,
and competing boundary annotations. Each rejected declaration leaves no plan.

The CLI corpus independently renders both supported roots, rejects custom
placement, permits only the exact root convention file outside the App Router
allowlist, carries that authority through the closed recovery journal, and
preserves an existing native proxy. The stable fixture then lets the pinned Next
type-check and build the adapter and verifies a Haxe-authored response header on
a matcher-selected production request. The normative contract and positive and
negative examples are in [proxy.md](proxy.md).

### Production todo-app evidence

`npm run test:example:todoapp` builds and starts the maintained
`examples/todoapp-next` vertical slice. The source gate verifies exact Next,
React, TypeScript, Haxe, and config identities; parses the fixed five-column TSV
seed independently; checks deterministic IDs and state; and rejects broad or
unchecked Haxe escapes in all application modules.

The source gates of the todo app, the showcases, and the mixed-adoption
example also check each example's `.gitignore`. It must end with the exact
path of each adapter that the example's test expects in the ownership
manifest, so a manual `nextjshx dev` leaves no untracked file. Git then
confirms that each line ignores its adapter and that no rule ignores a
tracked file. See [`setup`](cli.md#setup) for the pattern rules. Only the
rules that the repository commits count: a personal rule in
`.git/info/exclude` or the global excludes file exists in one clone only,
so it does not fail the check. A failure names the rule that Git matched.
`npm run test:adapter-ignores` tests the check in temporary Git
repositories.

The build gate creates an owner-only ignored runtime state file, invokes the
real `nextjshx build -- --turbopack` workflow, compiles the source-owned shadcn
theme, and requires fourteen exact manifest-owned adapters for actions, five
Client Components, the document layout, root list, dynamic detail, error,
loading, not-found, one typed Route Handler, and one shared cached-function
file. It inspects the
emitted application modules and adapters for broad TypeScript types, unsafe
compiler casts, assertions, suppressions, and private Next imports. The
generated list must retain a URL-encoded ``Route<`/todos/${string}`>`` value;
cached consumers must import the generated function ref instead of its raw
implementation; and the detail adapter must retain exact params, metadata, and
static-param contracts without Cache-Components-incompatible segment exports.
Next typegen, strict TypeScript, and the production build remain independent
final verifiers.

Before `next start`, the smoke gate replaces one seed record with another valid
state file using the same IDs. Raw HTTP proves the root and detail routes reopen
those shared bytes, calculate the deterministic count, emit typed links, and
produce generated metadata. The `todos/[id]/loading.tsx` boundary means Next
commits the streamed not-found document as HTTP 200; the test therefore requires
the Haxe not-found payload, Next's `robots=noindex`, and its 404 control-flow
marker instead of asserting a non-streamed status. System Chrome first submits
invalid input and requires a typed `form.title` issue without persistence
changes. It then creates a record, follows its dynamic typed detail link,
toggles an existing record, deletes the created record, and checks the TSV bytes
after every successful action. Then it reloads before each of four row clicks:
it reopens the same record, completes it again, and deletes two new records
that take the same place in the list. Each click must change the record, not
show "Already committed", because the server answers a repeated mutation id as
a replay (nxhx-s8y.1.63). The shared Playwright spec is frozen, so this check
lives here. Finally it clicks the original typed detail/back
links, hydrates the custom not-found DOM, and rejects unexpected page, console,
or network errors. Before the form flow, exact HTTP checks require a typed GET
projection with known header/cookie values, an exact malformed-JSON 400 that
does not alter bytes, and a valid 201 mutation. Because the list cache is primed
before that write, the created row appearing after reload proves the Route
Handler's immediate `revalidateTag`; subsequent action-driven list changes prove
`updateTag`. This preserves Next's runtime behavior while proving the Haxe layer
improves route, codec, cache, and mutation authoring without a parallel runtime.

`npm run test:example:todoapp:dev` (lane `todo.dev`) starts `nextjshx dev`
with Turbopack on a clean tree and loads `/`, a known note, and an unknown note
once. With Cache Components, `next dev` validates a client navigation into each
page at every depth of the route; `next build` does not run this check. The
lane sets `NEXT_PRIVATE_DEBUG_VALIDATION=1`, waits for Next's result line for
each page (`All depths passed` or `Failed`), and fails unless every page
passed and the log has no `blocking-prerender` or other `Error: Route` report.
It is the runtime oracle for `NXHX-CACHE-SUSPENSE-0008`, and it also covers
calls that the Haxe check does not follow, such as one made through a helper
function. A Haxe error in the first generation fails the lane at once.

The same lane is the Field Ledger check for React list keys. React reports a
missing or repeated `key` only in its development build, so the production
lanes cannot see these mistakes. After the route checks, system Chrome loads
each page and waits until React has hydrated it, with the wait of the
showcase lane (see
[Maintained showcase matrix](#maintained-showcase-matrix)). Then it makes
the clicks that show lists that no server render shows: it submits a blank
title to get the form issues, it opens the Board view with its two lanes,
and it opens the command desk. The lane fails if React's missing-key or
repeated-key warning appears in the server log or the browser console.

The example sets `agentRules: false`, and the dev server gets only the
variables of the shared allowlist (see [Next.js `agentRules`](#nextjs-agentrules)).
The lane fails if `AGENTS.md` changes. It removes the generated state and the
`.genes` folder of the dev session, which Git also ignores.

The example also sets `partialPrefetching: true` (see
[Partial Prefetching](cache-components.md#partial-prefetching)). The lane
fails unless the `next dev` log says `Partial Prefetching enabled` and has no
warning that `partialPrefetching` is not set.

`npm run test:example:todoapp:e2e` is the separate browser layer. Pinned
`@playwright/test` 1.62.1 runs fourteen tests with `fullyParallel: false`, one
worker, and zero retries. Every test creates a lowercase run ID, an owner-only
`.nextjshx/runs/<id>` directory and TSV, a run-scoped cache key/tag, a fresh
loopback port, and a new `next start` process, then removes only that run's
state. This isolates both persistence and Next Cache Components data instead of
assuming a clean result because the file alone was replaced.

The navigation journey uses a bounded server delay to make the actual Haxe
`todos/[id]/loading.tsx` observable before the detail page, then verifies typed
back navigation and the streamed Haxe not-found view. Four sorting journeys exercise
desktop pointer input, keyboard input, mobile pointer input, and board-lane
movement. A separate empty-ledger journey removes every persisted record and
requires useful live List and Board empty states, zeroed planning values, and
header-only valid TSV bytes. Two URL-state journeys verify typed discovery and
selection across reload and browser history. The planning journey requires the Recharts SVG,
keyboard focus, description, current-lens summary, and always-visible semantic
table to agree before and after priority/search changes, then checks the same
surface at 390 × 844 without horizontal overflow. The command-center journey
covers its visible
trigger, platform shortcut, dialog semantics, grouped commands, Todo-aware
navigation, create focus, responsive layout, Escape dismissal, and focus
return. The API journey sends malformed bytes, locks the typed 400/no-mutation
result, and proves a primed cached list changes after the next visible render.
The action journey covers rejected input, create, a newly created detail route,
toggle, and delete. The recovery journey triggers one named Haxe Client
Component fault, observes the typed Haxe `error.tsx`, and invokes Next's exact
reset callback after the deliberately bounded fault expires. The optimistic
recovery journey lets each real create, toggle, delete, and reorder Server
Action commit while Playwright replaces its browser response with HTTP 503. It
observes pending UI, rollback to server props, offline-disabled retry,
reconnect, replay-safe success, final persisted order, and one unique receipt
per operation. The control lives entirely in Playwright routing; no fault
switch or test credential enters the production application.

Diagnostics are fixture-level, so early assertion failures cannot skip them.
Every page error, console error, hydration warning, request failure, and
unexpected HTTP failure is blocking. The recovery marker and Next's exact
aborted RSC requests for intentionally abandoned routes are classified by
marker, method, error, query kind, and pathname; no general error regex is
ignored. The dedicated `todoapp-production-e2e` CI job builds and runs this
against the pinned production server on every push and pull request. The same
job then runs the spec against the TypeScript twin (see
[TypeScript twin evidence](#typescript-twin-evidence)).

### Typed route-href evidence

`npm run test:route-hrefs` exercises generated-style Haxe companions rather
than exposing the internal path-string macro as an application API. Named
non-generic `@:structInit` params classes give editors and compiler diagnostics
the exact per-route call shape while preserving concise object syntax. The
companions inline at every server and client call site, so their output contains
neither a route-helper class nor a page-implementation import.

The positive matrix covers root, static, String-backed, codec-backed,
multi-parameter, catch-all, optional catch-all, and Route Handler paths, each
`hrefOrNull()` form, then required, optional, repeated, renamed, domain-codec,
and zero-pair query forms. It asserts native TypeScript templates and
`URLSearchParams`, per-segment and query encoding, canonical query-key order,
absent compiler markers/assertions, and zero emitted helper modules when no
runtime codec is needed. The runtime test runs the same assertions on the
classic JavaScript output and on the TypeScript output, which the runner
compiles with `tsc`. It compares the unroutable-value rule with the installed
Next release (`tests/route-hrefs/next-routing-oracle.mjs`): a value is accepted
exactly when Next's own route matcher sends the browser-normalized href back to
the same page and value. Twenty-one Haxe compile-fail calls prove the six
pathname errors, missing, extra, wrong, unsupported, malformed-codec,
forged-string, and mutable-field query errors, a dynamic-path arity error, and
seven literal values that the segment rule rejects at compile time. A
twenty-second strict-TypeScript control proves a well-typed
`Route<"/not-in-next-route-graph">` claim still fails when Next did not
discover that URL.

Finally, the runner invokes pinned Next `typegen` with `typedRoutes: true` and
checks all generated Haxe output under strict TypeScript with
`skipLibCheck: false`. Its App Router tree includes one native route beneath a
route group and proves Next exposes the normalized `/catalog/[sku]` URL beside
all Haxe patterns through tracked concrete `Route<literal>` assignments rather
than parsing generated `.next` declarations. The CLI command suite
independently inventories canonical, grouped, parallel, and intercepted route
roles, preserves native ownership, ignores private and non-convention files,
validates exact owner-only temporary parity-probe bytes, rejects duplicate or
orphan view ownership, and requires one real default convention per named slot.

The optional catch-all absent form currently includes a trailing slash because
the pinned Next release's generated `Route<T>` contract accepts `/archive/` but omits the
equivalent bare `/archive`; `nxhx-ax5` owns the framework-neutral upstream
investigation. The normative downstream contract is documented in
[route-hrefs.md](route-hrefs.md), and the closed outbound query contract is in
[route-queries.md](route-queries.md).

### Configuration and discovery evidence

`npm run test:config-discovery` strictly compiles the host-native TypeScript
tooling before exercising it. The positive matrix covers the closed schema-v1
model, a single npm package, app and src/app detection before initialization,
and a pnpm monorepo whose application package is distinct from its workspace
root. It records declared package-manager and Next.js versions without running
package scripts.

The negative matrix rejects unknown root and nested keys, unknown config
versions, unsafe paths, filesystem-shaped package names, duplicate Haxe
defines, executable config text, ambiguous App Router roots, conflicting
package-manager evidence, and an App Router symlink that escapes the package.
Every failure asserts its stable `NXHX-CONFIG-*` code and actionable diagnostic
fields. The normative contract is documented in
[configuration.md](configuration.md).

### Generated-output ownership evidence

`npm run test:ownership-preflight` strictly compiles and runs the pure
filesystem preflight. It proves canonical manifest bytes and generation hashes,
classifies verified create/update/unchanged/remove states, and asserts that no
target or control file changes while planning.

Adversarial cases cover absolute and traversal paths, reserved configuration,
targets outside allowlisted roots, non-TypeScript outputs, case-equivalent
duplicates, unknown or inconsistent manifests, existing unowned files even
with matching bytes, modified and missing owned files, symlink targets,
symlinked parents, and symlinked output roots. Diagnostics assert stable
`NXHX-OWNERSHIP-*` codes, exact digest evidence where relevant, claiming Haxe
source context for collisions, and safe resolutions. The normative contract is
documented in
[generated-output-ownership.md](generated-output-ownership.md).

### Transactional publication and recovery evidence

`npm run test:publication` exercises the formatter, journal schema, exclusive
lock, atomic publisher, validation rollback, and recovery as one filesystem
contract. It injects an interruption after the prepared and publishing phases,
after every create/update/remove, after the manifest-last rename, after the
published phase, during every reverse rollback mutation, and after commit.

Every interrupted forward state must restore the exact previous adapters and
manifest unless a validator is deliberately supplied to commit an already
published state. Every interrupted rollback must resume to the same previous
state. The suite separately proves that formatter/syntax errors never touch a
live sentinel, unchanged files retain inode and nanosecond modification time,
failed post-publication typechecking restores prior bytes and modes, a
hand-edited unexpected digest blocks recovery without being overwritten,
concurrent publishers fail at the exclusive lock, and only a provably dead
same-host lock can be cleared. The normative protocol and diagnostic families
are documented in
[generated-output-publication.md](generated-output-publication.md).

### CLI workflow evidence

`npm run test:cli` strictly builds the command package and covers both the
closed adapter-plan parser/renderer and all six user-facing commands. The
positive generation corpus proves exact create/update/unchanged/remove
reporting, direct Haxe/Next/TypeScript process order, and no residual lock or
journal. Negative cases prove a blocked native target remains unowned, a Haxe failure leaves live bytes untouched, and a
post-publication validation failure restores exact prior adapters and manifest.

Checked-route cases require the fresh rendered plan to match the verified live
tree before Next parity can be reported. Typecheck cases prove that typecheck
publishes the fresh plan through the `generate --no-check` transaction before
it checks, on a fresh checkout, after `clean`, and after a Haxe edit, and that
an unowned or hand-edited target still stops it before any write. A simulated
second terminal that publishes during the checks makes typecheck,
`routes --check`, and build fail instead of reporting bytes that are no longer
live. While a dev session holds its project lease, typecheck and the other
commands that write generated files stop before Haxe runs, and the dev loop
proves the same refusal against a real `nextjshx dev`. After `clean`, the
startup step of dev publishes the plan through the same transaction, with one
Haxe build, and hands Genes an exact claim of every recorded file; an unowned
file at a planned path still stops it, and only the exact lease that dev holds
lets it write. The route matrix covers
root, dynamic, catch-all, and optional-catch-all cardinality. Doctor evidence
checks healthy and interrupted transactions plus an optional Next source oracle
at its exact version and commit. Separate tests reject unknown plan keys,
unsafe paths, non-canonical arrays, statement injection through a TypeScript
signature, `any`, and broad `unknown`; both successful and failing CLI paths
also assert stable JSON envelopes.

Production-build cases assert the full doctor → clean generation → publication
→ Next typegen → strict TypeScript → Next build → stale verification order.
They independently fail Haxe, native ownership, TypeScript, and Next; reject a
skipped Next type phase, plan drift, symlinked cleanup, trace upload, partial or
unknown flags, and conflicting bundlers; and prove reviewed ordinary flags
reach `next build`. The stable consumer fixture then runs that real command
against pinned Haxe, genes-ts, TypeScript, and Next packages. It verifies
byte-stable snapshots for the root layout, canonical and intercepted photo
pages, feed, slot default, `/haxe`, product, loading/error/not-found, and proxy
adapters plus the generated Route Handler. Production HTTP and browser checks
then prove the Haxe layout renders native and generated children, soft
navigation selects the intercepted modal, and reload selects the canonical
page plus slot default.

### Closed CSS Module evidence

The stable fixture contains the first Next-specific proof of Genes' closed CSS
Module support. The expected class names come from a reviewed JSON file, not
from the companion generator. Pinned Lightning CSS processes the real
stylesheet and must report the same names.

The runner generates the companion twice and compares all output hashes. It
then compiles a deliberate `styles.missing` access and requires Haxe's missing
field error. The valid source continues through Genes, `next typegen`, strict
TypeScript, and a production Next build.

The native root page imports the same authored CSS Module and exposes Next's sorted
runtime keys. The HTTP smoke requires those keys to match the processor list.
Chrome then requires the Haxe page's computed color and dashed-key runtime
value. This division keeps the expected list, Haxe type, and real Next loader
as separate checks.

The fixture enables the Haxe import through a separate test-only profile. It
prepares the staged CSS files before `nextjshx generate`. It does
not claim that normal setup, `nextjshx build`, or watch mode owns this flow yet.
Those commands need a later host integration that prepares CSS after safe
generated-root cleanup.

### Development-loop evidence

Genes owns the reusable HXML, watch, compiler-server, build-order, and safe-file
update tests. Its released package checks quick edit bursts, missed filesystem
events, compiler restart, direct-compile fallback, crash recovery, and exact
last-working files. NextJsHx does not copy those generic tests.

The CLI unit tests use a controlled Genes session. They prove that Next starts
only after an accepted generation. They also prove that a Haxe failure does not
restart Next. A fatal startup failure and a stop signal close only work started
by the command. Argument tests keep the supported Next.js flags unchanged.

`npm run test:dev` then starts the pinned Haxe, Genes, and Next.js tools against
the stable fixture. It uses system Chrome with zero retries. It runs a bare
`nextjshx dev` and fails unless Next starts with its default bundler,
Turbopack, on every platform. A valid Haxe Server Component edit must first
appear in generated TSX. The browser must then receive the update through
Next.js Fast Refresh.

The test also edits a stylesheet requested by the Haxe root layout. The browser
must show the new computed style through Next.js. There is no CSS copy and no
second style watcher.

A deliberate Haxe syntax error must show the raw Haxe message. The browser and
all last-working generated bytes must remain unchanged. Fixing the source must
publish the repaired files and update the browser without restarting Next.js.

The test closes Chrome after this last browser check, before it starts the
next dev session. Then it stops dev and starts `nextjshx dev -- --webpack`,
which is how [the CLI guide](cli.md#dev) tells a user to choose webpack, the
compatibility bundler of the support matrix. Next must name webpack when it
starts and must serve the page with the old text. One Haxe edit must give an
accepted generation, and then the same Next process must serve the edited
page over HTTP. This pass makes one edit and uses no browser. In the first two
CI runs with it, on commits e3fa231 and de08477, it took about 25 s and 31 s,
from the stop of the first dev session to the stop of the webpack session in
the log timestamps. `cli.dev` took 161.27 s and 190.63 s in those runs, and
162.69 s and 165.46 s in the two runs before the pass. The variation between
runs is about as large as the pass.

Finally, the test stops and restarts `nextjshx dev`. The new process imports the
exact accepted generation, serves the page, and does not rewrite any generated
byte. Bounded signal cleanup then stops only the compiler and Next.js processes
that the command created. Then the test runs `nextjshx clean` and starts dev
again. dev must publish the plan first, hand that tree to Genes, and serve the
page.

Last, the test changes the tree while dev is stopped. After a Haxe edit and
`generate`, and again after an edit and `clean`, dev must stop with the
`.genes` resolution; after the test follows it, dev must serve the edit.
After a hand edit in `src-gen/` without a Genes record, dev must stop and
name `generate`, not the `.genes` folder. A Haxe error in the first publication must stop dev with the Haxe diagnostic
and write no adapter or manifest. Ctrl-C during the Haxe build of the first
publication must exit with 130, and the next dev must start. A deleted
`src-gen/` that holds only a staging folder of the Genes compiler, as a
stopped Haxe build leaves it, and a version 2 manifest must make dev publish
the plan first and start; the compiler must delete the staging folder. A
manifest of the wrong shape must stop dev with a coded diagnostic and stay
unchanged.

The test runs dev with `NEXTJSHX_DEV_DEBUG=1` (see [`dev`](cli.md#dev)), so
each wait for a Haxe result can see the steps of the build. The Genes watcher
must report a change of the edited page within 30 s. A change of another
input does not count. Genes compares the inputs every 250 ms, so a longer
silence means that dev missed the edit. The build then gets 90 s. In the
webpack session, the edit can wait for two builds, because that session
first builds the existing generation again. The CPU sets the time of a Haxe
build, a Next compile, and a page render. Thus, on a developer machine, these
limits, the waits for Next to serve the page, the limit of each page request
(1.5 s), and the browser waits after an edit are multiplied by the 1-minute load average
per core, from 1 up to 4. On CI (`GITHUB_ACTIONS` or `CI` is `true`), the
factor is always 1, so CI keeps the strict base limits. The OK line gives
the largest factor that a run used. A timeout names the first step that did
not arrive, for example `the Haxe output of the build
(candidate-generated)`, gives the time of each earlier step, the host load
and the factor, and shows the last session events. A wait for Next to serve
the page names the first missing step of the dev start in the same way.

Next learns of an edit only from the file events of the host. Linux reports
a write through inotify at once. macOS reports it through `fseventsd`, one
daemon for the whole host. On a busy 12-core macOS host, `fseventsd` used up
to a full CPU. A plain `fs.watch`, with no Next running, heard of a write
1.6 s later in the median and up to 17.5 s later, at a load factor of 1
(nxhx-s8y.1.136). Once it heard of no write for 3 minutes. Turbopack heard
of an edit as late. The browser waits counted that delay, and they failed
now and then on that host: at the CSS edit, at its restoration, and at the
last Haxe edit. After one such failure, Next still served the old CSS,
also after a reload. So after each write that Next must see, the test
writes a probe file in a temporary folder that it watches itself. It writes
the probe again each second, in case `fseventsd` drops an event. The
browser wait starts when the host reports the probe, and it keeps its
limit. In 15 edits with a record of the Next update messages, Turbopack
started to rebuild at most 0.2 s after the host reported the probe, or
before it. In one run without that record, the host reported the probe of
the CSS edit after 10 s, and the browser still had the old color 30 s later.
The cause of that failure is not known. A write that Next misses still
fails the browser wait. The host gets 5 minutes to report a probe. A
timeout there says that the host is slow, not Next. The OK line gives the
longest time that the host took to report a probe.

Next watches the files through its own event stream, in another process,
so an event that the probe already showed can still reach Next late, or not
at all. So when a wait for Next fails, the test writes the file that Next
must see once more, with the same bytes. For a CSS edit, this is the
stylesheet. For a Haxe edit, it is the generated TSX module. The test waits
until the host reports that write, and then waits for the page again, with
the same limit. The run still fails, and the failure message adds facts
(nxhx-s8y.1.138): how many compile lines Next printed after the edit and
before the second write, whether the page showed the update after the
second write and how many milliseconds later, and how many compile lines
Next printed after it. The message draws no conclusion. A second write
cannot tell a lost file event from a late one, or from an update that Next
lost after it saw the first write. In two local runs on a loaded macOS
host, with `fseventsd` at 82% of a CPU, the page showed the update 120 ms
and 225 ms after the second write. In the second run, Next had printed a
compile line after the first write and none after the second.
`node --test scripts/testing/next-update-wait.test.mjs`, the first step of
`npm run test:dev`, tests this with a stub for the browser.

After SIGTERM, dev must stop within 8 s on Linux and within 40 s on macOS.
The pinned genes-ts tooling closes one `fs.watch` for each watched folder,
about 80 for this fixture. On macOS each close waits for `fseventsd`: 75 to
200 ms (genes-dlsh), and about 350 ms while `fseventsd` lagged. So dev
needed 7 to 19 s to stop on the macOS host, and 29 s once while
`fseventsd` lagged. The macOS limit allows 400 ms for each folder. When
genes-dlsh lands, it can go back to 8 s. dev must then exit
within 1 s after it prints that its cleanup is done. Both limits also grow
with the load factor. The exit limit stays at most 1.5 s, under the 2 s
timer that kept dev running before nxhx-s8y.1.133.

Measured latency on a 12-core macOS host (nxhx-s8y.1.70), from the write of
the Haxe page to each step. Each write was in place (`fs.writeFile`) and came
0.5 to 2 s after the previous generation, so no two writes overlapped. A Next
dev session ran beside dev and served `/haxe` after each generation. No
browser ran:

| Load per core | Writes | Watcher event | Accepted generation |
| --- | --- | --- | --- |
| 3 to 7 | 22 | 8 to 46 ms | 12.7 to 33.7 s |
| 6 to 10, with 24 extra busy processes | 10 | 11 to 537 ms | 32.7 to 80.0 s |

No lost edit was observed in these 32 timed writes: each edit and
restoration gave a generation. This does not prove that dev never loses an
edit. Zero losses in 32 writes only limit the loss rate to about 9% (95%
confidence), under these conditions only. None of the six earlier lane
timeouts was recorded with session events, so their cause is not proven
either. A restoration to the bytes of an earlier generation also gave a new
generation: the watcher reports every write, and Genes publishes the files
that differ from the live generation. An in-place write, such as
`fs.writeFile`, empties the file before it writes the new bytes. Under load,
Genes can see the empty file first. Then a short build of that state fails,
and the build of the complete file follows. For this reason, the failure
step of the test waits for the raw Haxe message of its own edit, not for any
compile failure.

### Compilation-server evidence

An editor keeps one Haxe compilation server (`haxe --wait`). The server
keeps the typed modules of earlier requests and types again only the modules
that changed, so build macros do not run again for the other modules. A
NextJsHx check must give the same verdict there as in a fresh build, and a
plan must have the same bytes.

`npm run test:compiler-server` starts a server on a free loopback port and
builds through it with `haxe --connect` and `--no-output`. Field Ledger, with
its real compiler file `.nextjshx/toolchain/nextjshx.hxml`, must pass four
builds: the first one, one after the D7 completion request
`control.completion.toplevel` inside the async `render` of the detail page,
one after a `server/invalidate` notice for that page file, which an editor
sends after an edit, and one more of the unchanged source. Before the first
fix, the second and third builds failed with a wrong
`NXHX-CACHE-SUSPENSE-0008`: the page was typed again, but its
`@:next.loading` declaration came from the server.

Each Field Ledger build also writes the adapter plan and the boundary report,
which it names with the defines that `nextjshx build` uses
(`nextjshx.adapter-plan-output` and `nextjshx.boundary-plan-output`), in
`.nextjshx/compiler-server/`. Both files must have the bytes that a fresh
build without a server writes. Before the second fix, the plan after the
completion request listed 6 of the 14 adapters, and the plan of the unchanged
build listed none: only the modules that the server typed again registered
their adapters. The boundary report had the same fault.

Those fixes keep facts as metadata on the page class (marks), which the
server keeps with the class. For an editor question, Haxe also looks at the
metadata of each class in the file: an entry or a value whose position holds
the cursor answers the question, and Haxe compares only offsets, not files.
So, after those builds, the test asks on the same server two D7 questions
inside the markup of the detail page: `hxx.hover.tag`, then one more build,
which must also write the plans of a fresh build, then `hxx.completion.tag`.
Each question is the first request after a build, as in the warm mode of
`npm run benchmark:d7-editor`. Neither answer may come from metadata: no
list of metadata names, and no hover on a metadata entry or a literal. The
cursor is on the tag name `Link`, where the file has no metadata and no
literal. Before the third fix (nxhx-s8y.1.92), the marks had the position of
the class, so the completion got the 195 compiler metadata names and the
hover got `Literal null`. Now every mark has the empty position of
`src/nextjshx/compiler/MarkPosition.hx`, which holds no offset, and a source
position that a mark keeps is a value in it.

The same rule holds for the metadata that NextJsHx adds for a later compiler
step: `:keep` for dead-code elimination, and the genes-ts requests
`@:genes.moduleFunction` and `@:genes.moduleValue`. The test asks about the
module-level `@:next.loading` function in `haxe/todoapp/app/TodoLoading.hx`:
a hover and a completion on the tag name `main` in its markup, on the module
that the server kept, and then each of them and a hover on the annotation
name `next.loading`, each one after a `server/invalidate` notice for the file,
so that the server types the file again, as a new server does. Before the
fix (nxhx-s8y.1.95 and nxhx-s8y.1.96), the genes-ts request had the position
of the whole function and `:keep` the position of the annotation. So both
hovers in the markup got `Literal "render"`, the completion on the kept
module got the 195 metadata names, and the hover on the annotation got
`Metadata @:keep`. A list of metadata names is allowed only from an entry
that starts in the markup: that is the `@:privateAccess` entry that genes-ts
gives each element (cause 2 in [the DX benchmark](dx-benchmark.md)), and it
also answers the completion after the notice.

Three negative controls each depend on one file. With the file, a build
passes. Without it, the next build must fail with the exact line of a fresh
build without a server. With the file again, a build passes.

- The cache-boundaries page `NativeLoadingPage`, which only its handwritten
  `loading.tsx` covers. The build without the file reuses every typed module.
  Before the fix, that build passed.
- The cache-boundaries page `DeadBranchPage`, which calls `connection()` in an
  `if (false)` branch, with its handwritten `loading.tsx`. A fresh build
  without the file reports the call. The compiler steps after typing remove
  the branch from the typed code that the server keeps. Before the fix, the
  check read that code again, and the build without the file passed. Now the
  check keeps what it found when it typed the page, as class metadata.
- The page-layouts layout `MissingCss` with its stylesheet `missing.css`
  (`NXHX-PAGE-LAYOUT-CSS-0014`). Before the fix, the server kept the layout
  after the stylesheet was deleted, and the build passed. Now the stylesheet
  is a file of the layout's module (`Context.registerModuleDependency`), so the
  server types the layout again.

The cache-boundaries page `ClosureCallPage` calls `connection()` in a closure.
A fresh build passes, because the check does not follow calls in nested
functions. The compiler steps after typing put the body of the closure, which
the page calls at once, in its place. Before the fix, the unchanged second
build through the server failed with a wrong `NXHX-CACHE-SUSPENSE-0008`.

In the route-hrefs fixture, `AboutRoute` and `SparseRoute` both build a query
href for "about", so they share one marker type. A first build, a build after
a `server/invalidate` notice for each of the two files, and an unchanged build
must pass. Before the fix, the fresh build failed: the second call for the
same pathname got the marker type in place of its `RoutePath` type. With only
that fixed, the build after the notice for the module that did not define the
marker failed with "Type name ... is redefined": the macro remembered markers
only for one request.

The route href literal control runs on the same server as the route-hrefs
sequence above, so it reuses the fixture modules that the server keeps. The
test writes two modules in the ignored folder
`tests/route-hrefs/.tmp/literal-check`: `LiteralCaller` passes the
module-level `final ID` of `LiteralValue` to `TodoRoute.href`. The literal
check (`nextjshx.route.RouteHrefLiteralCheck`) reads a class only in the
request that types it, and skips a class that the server kept, so a kept
caller could escape it. A first build with `ID = "item"` passes. Then only
`LiteralValue` changes to `ID = ".."`. That build and two more of the
unchanged source must each report the exact `NXHX-ROUTE-HREF-VALUE-0001` line
of a fresh build, at the unchanged call in `LiteralCaller`. With
`ID = "item"` again, a build passes. The route-hrefs fixture installs the
check only when a companion expands, and a kept companion does not expand
again. So these builds install the check in each request with an init macro,
as `PageLayoutMacro.install` and `RouteHandlerMacro.install` do in a NextJsHx
compiler file. Without that macro, the build after the change passed.

The boundary negative control uses the environment-boundaries fixture. A
build of the positive modules passes and leaves the server-only module
`ServerSecrets` in the server. The next build adds the client-only module
`ClientServerOnly`, which calls `ServerSecrets`, and must fail with the exact
`NXHX-BOUNDARY-IMPORT-0002` line of a fresh build without a server. Before the
fix, that build passed: `ServerSecrets` came from the server, so the audit did
not know that it is server-only. The positive build then passes again. Both
builds have the same `environment_boundary_case` define, so they share one
cache in the server.

The kept-source boundary control writes two modules in an ignored folder. The
client-only `KeptSource` calls `KeptTarget`. While `KeptTarget` is
`@:next.shared`, a first build and an unchanged build, which keeps both
modules, must pass and write the boundary report of a fresh build. Then only
`KeptTarget` changes to `@:next.serverOnly`. The next build must fail with the
exact line of a fresh build, at the call in the unchanged `KeptSource`: the
server types `KeptSource` again because a module that it depends on changed.
This control passed before these changes too. With `@:next.shared` again, a
build passes.

Each server, and each Haxe step, runs in its own process group, which the test
stops at the end, also after a failure. A step that takes longer than two
minutes fails with its name, before the lane's own limit of 600 seconds.

The sequences that use different fixture folders run at the same time, in five
groups: Field Ledger; the cache-boundaries controls; MissingCss and the fixture
plans; the two boundary controls; and route-hrefs. Each sequence keeps its own
server and its own order, so no check changes; only the two route-hrefs
sequences share one server, on purpose. The sequences of one group run
one after another, because they use the same fixture folders and plan files.
Server starts run one at a time, so two servers cannot get the same free port.
A failure stops only its group, and the script reports the failures of all
groups at the end. Each build, request, and server start prints its time, and
each group prints its total. MissingCss is the first sequence of its group, so
`compiler-server.test.mjs` (see below) no longer runs most of the lane a
second time before it can stop it.

Before this change (nxhx-s8y.1.98), the lane took 156 s in CI on commit
61aeb51: 90 s for the script and 66 s for the test, which ran the sequences
again until MissingCss. On a loaded developer host it took 573 s once, at a
load average of 45, and 416 to 447 s in other runs. On a 12-core macOS host,
in alternate runs at a load average of 48 to 96, the lane took 190, 193, and
204 s before the change (108 to 117 s for the script, 73 to 96 s for the
test) and 45, 52, and 61 s after it (43 to 55 s for the script, 2 to 6 s for
the test). The Field Ledger group is now the longest, at 42 to 54 s. A server
start took 0.1 to 0.3 s, so one shared server would save little.

Each server must also prove that it is the program that answers on its
port, once before the first request of its sequence and once after the last
one. The script finds a free port and then starts the server on it, and
another program can start to listen on that port between these two steps.
Then that program answers each build, and a build that it answers can look
like a build that passed. D7 once recorded such an answer (nxhx-s8y.2.18).
The lane uses the check of the D7 warm mode,
`scripts/testing/haxe-server-identity.mjs` (nxhx-s8y.1.139). The script
gives each server a new random id in the environment variable
`NXHX_HAXE_SERVER_ID`, and an init macro that runs through
`haxe --connect <port>` prints that variable from the environment of the
program that runs it. When the answer does not hold the id, the sequence
fails with a message that names the port and the answer.
`compiler-server.test.mjs` puts another program on the port that answers
with the id of another server, before the first request and after the last
one. Each sequence must fail with that message, and the first one must send
no request to the other program. The check adds two short Haxe calls to
each of the seven servers.

The lane writes fixture files beside real fixtures, so it also removes them
when it stops early. A SIGTERM or SIGINT, which a lane runner sends at its time
limit, ends the script before its `finally` blocks run, so the exit handler
stops every process group and removes every fixture file that the test wrote.
A SIGKILL cannot be handled, so each run first removes a leftover control file
that has the content the test writes; a file with other content stops the run
with a message that names it. Before this fix, a SIGTERM during the MissingCss
control left `missing.css`, which broke `page.layouts` and the next run.
`scripts/testing/compiler-server.test.mjs`, which the npm script runs after
the lane, sends SIGTERM while `missing.css` exists, when the other groups
also run, and requires that no file in the fixture folders differs from
before and that no process still uses the port of any server that the lane
started. The lane prints each port before the server starts, so this also
covers a server that the stop interrupted. It also checks both leftover
cases.

The test imports `withServer` from the lane's script, so the script runs its
sequences only when Node starts it as the script. That check can be false,
for example after a change of the entry path or under a wrapper. Then the
script only loads and exits 0, and the lane passes with no build. So the npm
script passes `--lane`, and with it the script fails at exit unless every
sequence passed (nxhx-s8y.1.140). The check is outside the direct-run guard,
and the last line of a pass gives the number of sequences.
`compiler-server.test.mjs` runs the step of the npm script that starts the
lane, with a preload that makes `process.argv[1]` name another file, as a
wrapper does. That run must fail with a message that names the guard, and it
must start no server. The same run without `--lane` must pass.

### Generated snapshots

`npm run test:snapshots` compiles the pinned stable fixture from scratch and
compares the complete split genes-ts output tree with
`tests/snapshots/next-stable-generated/`. It checks missing, extra, and changed
files after normalizing only line endings and trailing whitespace.

To update intentionally:

```sh
npm run test:snapshots:update
git diff -- tests/snapshots
npm run test:snapshots
```

The stable fixture has eleven more snapshots,
`tests/snapshots/next-stable-haxe-*`. They hold the adapters that the CLI writes
for Next, and `npm run test:fixture:next-stable` compares them. The header
comment of each adapter holds a digest of all generated code. A compiler change
therefore alters all eleven, and a failure names every changed adapter and says
whether only its digest changed. To update them, without a Next build:

```sh
npm run test:fixture:next-stable:update
git diff -- tests/snapshots
npm run test:fixture:next-stable
```

Snapshot updates are disabled in CI. Review the generated imports, exports,
directives, types, and manifest; never update snapshots merely to silence a
failure.

### Strict TypeScript and packed consumers

Fixture TypeScript configurations retain `strict: true`, `skipLibCheck: false`,
and `noEmitOnError: true` where emitting a consumer. Next build type errors are
not disabled. The package-shape harness performs `npm pack`, checks the exact
tarball allowlist and integrity, installs that local tarball into an isolated
consumer with lifecycle scripts disabled and npm in offline mode, runs strict
TypeScript, and executes the emitted ESM.

The current artifact is a deliberately tiny harness self-test. The release
packaging Bead will point the same clean-consumer flow at the real npm CLI and
Haxelib artifacts once those packages exist.

### Generic compiler-gap evidence

`npm run test:compiler-gaps` compiles the same framework-neutral Haxe source
through genes-ts TypeScript and classic JavaScript/declaration profiles. Strict
TypeScript consumers validate both. The runner records missing output shapes
as deliberate drift assertions, so adopting a new compiler commit requires an
explicit inventory review rather than silently changing the evidence.

The [compiler gap inventory](compiler-gap-inventory.md) records each reduced
input, desired TypeScript and JavaScript output, current output, workaround,
risk, priority, and owning Bead. Repro source must not contain downstream
framework names or paths.

### DX benchmark counter evidence

`npm run test:dx-tokens` tests the token counter behind target D1 in
[the DX benchmark](dx-benchmark.md). It checks Haxe comments, `@:` metadata,
interpolated strings, regex literals, HXX markup that must count exactly like
the same JSX, TypeScript comments and template literals, and CSS held in a
Haxe string table. It checks that the counter's own copy of the test-lane
path matcher keeps that path syntax. It also proves that a file with no area
fails the run in each pair, and that every authored file of both pairs (Field
Ledger, the
measured pair, and the supplementary commerce showcase, each with its
TypeScript twin) has an area or an exclusion with a reason in
`benchmarks/dx-areas.json`. It checks that the run itself fails when a
counted file uses a UI primitive that its own pair excludes, also by a bare
type name from the same Haxe package. It checks that a shared Haxe file counts once in each pair, that
the combined total is the sum of the pairs, and that the report calls only the
measured pair D1. CI runs it in the harness job.

### DX benchmark earlier-errors evidence

`npm run test:dx-mistakes` tests the rules of the D4 harness in
[the DX benchmark](dx-benchmark.md#d4-earlier-errors). It checks that a patch
applies to a temporary copy as a whole or not at all, that the run stops at
the first stage that rejects a mistake, that stages map to the right band, and
that an unpatched app that fails a stage makes the run invalid. It checks the
witness rule (a rejection needs the mistake's defect on two runs, and a failed
witness step makes the row invalid, never a rejection), the non-zero exit code
for an invalid row, and that the generated-Hooks lint list equals the one in
`scripts/examples/todoapp-next.mjs`. It also checks
that each of the 20 catalogue mistakes has a folder in
`benchmarks/dx-mistakes/` whose two patches apply to the current Field Ledger
and twin files. CI runs it in the harness job.

The measurement itself, `npm run benchmark:dx-mistakes`, builds each app about
forty times and takes hours. It is in no test lane. Run it by hand when the
apps or the catalogue change.

### DX benchmark editor-support evidence

`npm run test:d7-editor` (lane `benchmark.d7-editor`) tests the rules of the
D7 editor questions in
[the DX benchmark](dx-benchmark.md#d7-editor-support) without Haxe. It checks
that a cursor offset counts code points, as Haxe does, and that every
question still finds its cursor text, its edit, and its expected text in the
current Field Ledger files. It checks that each question kind
(completion, hover, definition) has a plain Haxe control and HXX questions
about a tag, a prop, and an expression. It checks that an edited buffer goes
in the request's `contents`. It also checks that the verdicts are exact. A
completion list works only when it holds an item of the expected kind and
name. A hover works only when it gives the expected type, item kind, name,
and declaration position. A definition works only at the expected file and
range, which is the declared name. A compiler error is a failure. Look-alike
answers fail: a hover on the markup string (also a `String`), the generated
`TodoListPage.href` (also a field called `href`), and the wider definition
ranges that genes-ts once gave for a function and a local variable. It
checks the report, which puts the cold answers (a new compiler process per
question) and the warm answers (a compilation server after a build) side by
side, and the `--mode` and `--record` options. It runs the Haxe steps with
a stand-in for the `haxe` command, which starts a second process as the lix
command does. It checks that both processes are stopped after a warm
question, also after a failed build. It checks that a stop sends SIGKILL to
a process that ignores SIGTERM, after the grace period. It checks that a warm
question fails with a message that names the port, and gives no answer, when
the program on the port is not the server that the script started. The test
uses three cases: another program that took the port before the server
listened on it and answers as an HTTP server, the same with a program that
answers with the id of another server, and no server after the question.
The other program gets only the check, not the build or the question. It
checks the identity check itself
(`scripts/testing/haxe-server-identity.mjs`): only a line with the whole id
of the server passes, and the check deletes the temporary folder of its
macro, also after a failed call. It checks that a recorded completion list
has its items sorted by kind and then by name, for any order of the
compiler, and that the verdict and the report read a list as a set. It makes each step hang in
turn (the start of a server, the check of a server, a build, a warm
question, and a cold question), and checks that the step fails after its
time limit and leaves no process. The start of a server has its own limit,
so a slow start cannot use up the limit of a later step. The check needs the process ids that the
stand-in writes. When a step times out before the stand-in has written them,
which a slow start under load can cause, the step runs again with twice the
limit, from 2 s. All tries share half of the lane's limit, which the test
reads from `config/test-lanes.json` (60 s, so 30 s), and a try starts only
while twice its limit is left. So a slow host fails with the test's own
message, which names the missing process-id files, before the lane times out.
Before nxhx-s8y.2.17, each step could try up to 16 s, about 120 s for the
four steps. It checks that when a command exits, its guard
stops the processes that the command left. It also starts a warm question in
a separate script and sends SIGKILL to that script while the build hangs.
The server, the build, and their compilers must stop too. Last, it replays
the recorded compiler answers of both modes in
`benchmarks/d7-editor-answers.json` through the same code as the
measurement, and through the report. In both modes, they
must give 11 of 14 HXX questions and 6 of 6 controls. Only the three prop
questions may fail, each with an empty answer (no list, no hover, no
location), because a prop name has no Haxe expression of its own (cause 4
in the DX benchmark). In each mode, a question must name a known blocker
exactly when its recorded answer fails, and the three prop questions must
name cause 4. The controls that genes-ts causes 5 and 6 blocked must
answer the declared name, and each hover and definition inside markup must
give the expected declaration. The marks that NextJsHx keeps on the page
class have no position of their own, and `npm run test:compiler-server`
fails when metadata answers a markup question. The recording must hold no
machine-local path anywhere in a string, and each of its completion lists
must be sorted as `--record` sorts it. CI runs it in the harness job.

The measurement, `npm run benchmark:d7-editor`, needs the pinned Haxe and the
compiler session that `nextjshx generate` writes, and it takes several
minutes, because the warm mode builds the project once for each question.
It is in no test lane. Run it by hand when genes-ts, the HXX macros, or the
questions change. Add `-- --record benchmarks/d7-editor-answers.json` to save
the new answers of both modes for the replay, and update the expected counts
in the test when they change. Record again also after an edit to a Field Ledger file
that a recorded answer points at, such as `haxe/todoapp/domain/Todo.hx`
(the hover on `completed`) or `haxe/todoapp/persistence/TodoStore.hx` (the
definition of `find`). The replay then fails with that command in its
message. Record again also after a change to the NextJsHx macros in
`src/nextjshx` that changes the metadata they keep on a class, such as the
marks of the adapter plan or the environment boundary check. Until
nxhx-s8y.1.92, the warm answers in markup came from these marks, and the
replay cannot see such a change. Two recordings of the same sources give the
same file, apart from the date in `recorded`.

### DX benchmark freeze evidence

`npm run test:dx-freeze` checks that the frozen inputs of
[the DX benchmark](dx-benchmark.md#freeze) did not change: the twins, the D4
catalogue and its harness, the D1 counting script and area map, and the D8
`AGENTS.md` template and copies. It runs
the check of `npm run benchmark:freeze:check`. The check compares each frozen
file with its SHA-256 in `benchmarks/freeze.json`. It names each file that is
missing or changed, each file in a frozen folder that the manifest does not
list, and each file in a frozen folder that a rule from outside the frozen
files ignores, apart from `.DS_Store` and `Thumbs.db` files. Then it needs the
last row of the Freeze table of `docs/dx-benchmark.md` to be for the
manifest's SHA-256, with a design-reviewer verdict whose commit holds that
manifest. The pre-commit hook sets `NEXTJSHX_FREEZE_ALLOW_PENDING=1`, so a
commit may carry `pending review` instead. Pre-push unsets the variable and
runs this lane with the smoke lanes. CI runs it in the harness job, without
the variable. The tests prove the check in a temporary Git repository: it
names a changed, a missing, a new, and a hidden file, it accepts output that
a frozen `.gitignore` ignores, it accepts `.DS_Store` and `Thumbs.db` files
but not folders with those names, and it accepts `pending review` only in
hook mode. It rejects a missing row, an empty sign-off, a verdict for another
manifest, a verdict whose commit is not in the clone, and a rollback to a row
that is not the last one. The tests also check that the lane's paths cover
every frozen path, that the pre-commit hook sets the variable, and that
pre-push unsets it before the smoke lanes.

### D8 fixture evidence

`npm run test:d8-fixtures` tests the rules of the standalone D8 fixtures in
[the DX benchmark](dx-benchmark.md#d8-fixtures). It checks that both
`AGENTS.md` copies follow the one template and its line and column limits,
and that a changed fixed line, an unfilled slot, a long copy, or a wide line
fails. It checks that the Field Ledger standalone changes still match the
example, that the starting lockfile keeps only what the app reaches, that
every page in `docs/` either ships in the Haxe archive or is left out with a
reason, and that the copied sources of both apps stay inside their fixture.
It checks that no copied file names the benchmark, apart from an exact
allowlist of lines in the shipped docs and the CLI. A new line that names
it fails. So does an allowlist entry that matches no line, or that names
the twin, the pair, or a measure from `D1` to `D8`.
Negative controls prove that the isolation check rejects an outside link, an
absolute repository path, every form of climbing relative path (`'../..'`,
`"..", ".."`, and others), a large file that is not a known native binary, and
Git metadata. They also prove that a dirty tree, another Node version, and a
twin or `AGENTS.md` file that does not match `benchmarks/freeze.json` fail.
CI runs it in the harness job.

The proof, `npm run benchmark:d8:prove`, packs the artifacts, installs both
fixtures offline, builds both, and runs the shared spec against each. It is
in no test lane, because it takes about ten minutes. The nightly CI job
`d8-fixture-proof` runs it with `--retries 2`. Run it by hand when the apps,
the packed packages, or the fixture script change, and on the exact commit
before each measured D8 pass.

`npm run test:d8-runner` (lane `benchmark.d8-runner`, in the CI harness job)
tests the rules of [the D8 runner](dx-benchmark.md#d8-runner) without a model
or a fixture: the cost of each token class and the budget and context stops,
the meter that tracks each request from its start (an aborted, an open, or an
unpriceable request is billed with an unknown cost), the wait for the agent
and its open requests before the pricing, the reconciliation with a provider
usage total (the stub gives one, and can abort a request), the escape scan of both sides with look-alike negatives (JSX text, HXX markup
text, comments, strings, and NextJsHx's own `Dynamic`-named binding and enum
values) and Haxe string interpolations, the `vendor/`, `node_modules`, and
check-configuration guards (with pre and post scripts), the grading and each
defect class, the hidden scenarios matched by name (an unknown or a repeated
name is a fault, and a Playwright test passes only in every project) and
their reporter, the bootstrap that resamples tasks, its
fixed seed, and the target bounds, a report that fails closed on each missing
condition (a Chrome socket before the grading, an unreconciled provider
total, a listener baseline outside the signed freeze manifest) and gives a
sealed set totals only, the report's own re-check of the grading files and
the listener baseline against the signed freeze manifest, the task-set,
hidden-app, and sealed-hash rules, the refusal of a trial fixture record, an
unsigned freeze, and
`--keep` for a sealed set, the alternating side order, the allowlisted agent
environment, the closed session, and the file-tool confinement. It also
checks the write set of each sandbox profile (writes are refused everywhere
except the fixture, the phase's own folders, and a few devices), the targets
of the write probe, the toolchain digest check, and that a phase command's
background process dies with its process group. It also
finds a real Chrome socket folder. On macOS it
also runs a real sandbox probe, with a profile that lacks the read denial and
a profile that denies writes in a list of folders only (as before
nxhx-s8y.6.16) as the negative controls, checks that the agent's shell cannot
read a denied folder or write a stand-in tool folder and that closing the
session kills a process that the shell left running, checks what each
grading phase's profile reaches (no tool folder, no other phase's temporary
folder, and no socket of another browser), and starts a stand-in app under
the agent's profile, which cannot read the task set or write the hidden
results. The dry run, `npm run benchmark:d8:dry-run`, makes four sets of
fixtures and builds them, so it is in no lane.

### TypeScript twin evidence

The D1 and D8 benchmarks compare the Haxe apps with their TypeScript twins
(see [the DX benchmark](dx-benchmark.md)). A twin that no longer builds, or
that fails its browser tests, makes these comparisons worthless. Two lanes keep
each twin working after a Next update, a dependency update, or a change to the
shared browser tests:

- `npm run test:twin:field-ledger` (lane `twin.field-ledger`) checks
  `benchmarks/field-ledger-ts`.
- `npm run test:twin:commerce` (lane `twin.commerce`) checks
  `benchmarks/commerce-ts`.

Both lanes run `scripts/benchmarks/twins.mjs`. The twins are frozen (see
[Freeze](dx-benchmark.md#freeze)), so the script never writes into a twin
folder. It copies the files that Git lists for the twin, untracked files
included, to a new temporary folder outside the repository. So the lane checks
a local edit to the twin too. In the copy, the script does these steps:

1. It installs the twin's own lockfile with `npm ci --ignore-scripts`. The
   install downloads from the registry, so it runs through
   `scripts/ci/retry.sh`, as the CI downloads do: one network error does not
   fail the lane.
2. It runs `npm run typecheck`: `next typegen`, then `tsc --noEmit`.
3. It runs `npm run lint`: ESLint, with no warnings allowed.
4. It runs `npm run build`: `next build`.
5. It runs the browser tests of the Haxe app against that build. For Field
   Ledger, this is the shared spec `tests/e2e/todoapp-next.spec.mjs` with the
   root Playwright config (one worker, zero retries). `FIELD_LEDGER_APP_DIR`
   points it at the copy. For commerce, this is the desktop and mobile commerce
   smoke of `scripts/examples/showcases.mjs`. `COMMERCE_APP_DIR` points it at
   the copy.

The twin runs as a standalone app. Its commands get no `npm_*` variable from
the root `npm run`, and `PATH` holds no repository folder. So a tool that the
twin does not install cannot come from the root `node_modules`. The D8
fixtures use the same rule. At the end, the script removes the copy. It fails
if `git status --ignored` shows the twin folder differently than before the
run. `git status` shows an ignored folder that is already there, such as a
local `node_modules` or `.next` in the twin, as one line, so it cannot see a
write into that folder. So the script also lists each ignored file of the twin
folder with its size and modification time, before and after the run, and
fails if the two lists differ. Playwright keeps the Field Ledger results, with
the traces of failed tests, in `.nextjshx/twins/field-ledger/playwright-results`.
Git ignores that folder.

A change to a twin, to the shared spec, to the root Playwright config, or to
the commerce smoke and the modules that it imports selects the lane that uses
it. CI runs the Field Ledger twin in the `todoapp-production-e2e` job, after
the suite of the Haxe app. It runs the commerce twin in the `showcase-matrix`
job. Both jobs already use system Chrome. Measured on a developer laptop on
2026-12-08, over three runs of each lane, the Field Ledger lane took 3 to 4
minutes: 30 to 60 seconds for `npm ci`, about 10 seconds each for the type
check and the lint, about 30 seconds for the build, and about 100 seconds for
the 14 journeys. The commerce lane took about 2 minutes: 30 to 60 seconds for
`npm ci`, about 10 seconds for the type check, about 6 seconds for the lint,
about 25 seconds for the build, and 25 to 40 seconds for the smoke.

The nightly `d8-fixture-proof` job also builds the Field Ledger twin and runs
the shared spec against it, but only in a packed fixture and only on the
schedule. These lanes run on each push and pull request.

### Compiler-upstream changes

If a fixture exposes a genes-ts compiler gap, first reduce it to a generic,
framework-neutral reproduction. Any compiler fix belongs in an isolated
worktree of `../genes`, must remain uncoupled from NextJsHx, and must pass the
complete genes-ts TypeScript and classic-JavaScript regression suites before a
pull request is opened. NextJsHx records the tested commit only after that
upstream change is available remotely.
