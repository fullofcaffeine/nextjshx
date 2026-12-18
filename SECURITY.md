# Security policy

NextJsHx processes source code, TypeScript declarations, route and filesystem
metadata, generated paths, package configuration, environment boundaries, and
tool output. Please report behavior that could cross one of those trust
boundaries privately.

## Reporting a vulnerability

Use GitHub's
[private vulnerability reporting form](https://github.com/fullofcaffeine/nextjshx/security/advisories/new)
as the preferred channel. If that form is unavailable, email
[boss@fullofcaffeine.com](mailto:boss@fullofcaffeine.com) with the subject
`[NextJsHx security]`.

Do not open a public issue, pull request, discussion, or Beads issue containing
vulnerability details. Do not attach live credentials, private source,
personal data, destructive payloads, or secrets from another system. Send only
the minimum sanitized material needed to establish a protected follow-up
channel.

## Current support status

There is no published or supported release. Security fixes target the active
development branch on a best-effort basis until a release policy says
otherwise.

## Relevant security scope

Examples include:

- generated-code, directive, export, or module-specifier injection;
- path traversal, symlink escape, unsafe overwrite, or deletion outside
  manifest-owned generated files;
- server-only values, environment data, or implementation modules entering a
  client bundle;
- malformed declaration, config, manifest, route, request, form, or JSON input
  escaping its typed boundary;
- shell, argument, package-manager, watcher, or build-tool invocation
  injection;
- dependency, CI action, vendoring, package, checksum, or release provenance
  compromise; and
- secret exposure through Git history, generated output, logs, or Beads/Dolt
  issue history.

Ordinary unsupported features, performance questions, documentation errors,
and non-security type or code-generation bugs belong in the normal workflow
once they can be discussed without exposing a vulnerability. When uncertain,
report privately first.

## Repository safeguards

Tracked hooks scan staged content, full reachable Git history, and decoded
Beads records. CI installs a checksum-pinned Gitleaks binary, pins external
Actions to full commit SHAs, verifies exact Haxe formatting, and audits every
tracked npm lockfile.

The pre-push hook scans every reachable Git revision and decoded Beads
history before a push leaves the machine. When a push reaches `main`, or a
pull request targets it, CI runs every lane on that commit, except the Beads
reader lane, which CI runs each night. Before a release or a repository
visibility change, run the full gate:

```sh
npm run public:preflight
```

Publish Beads data only with `npm run beads:push`. Repository-host settings such
as private vulnerability reporting, secret scanning, push protection,
Dependabot security updates, and branch protection must be enabled and verified
separately from repository files.

### Dependency audits and updates

`npm run security:audit` audits every `package-lock.json` that Git tracks. It
does not install anything: `scripts/security/audit-lockfiles.mjs` takes the
list from `git ls-files` and runs `npm audit --package-lock-only` in each
lockfile's folder. A new lockfile is therefore audited at once. CI runs the
audit on each push, on each pull request, and every night. It fails on a high
or critical advisory in production dependencies. The release gate runs
`npm run security:audit:full`. That audits the same lockfiles and fails on a
moderate or higher advisory in any dependency. The nightly CI run also runs
that full audit, in its own job, so an advisory that would block a release
shows within a day. When the job is red, read its log. For an advisory, update
the package; a twin's package goes through the freeze flow
([Freeze](docs/dx-benchmark.md#freeze)). For a registry error, run the job
again. Other work continues meanwhile, because pushes and pull requests do not
run this job. Both audits also fail when:

- a lockfile does not lock a dependency that its `package.json` declares,
  because npm audit would not check that dependency;
- Git tracks a lockfile of another package manager, which npm audit cannot
  read;
- a locked package does not come from the npm registry and is not the
  reviewed `@genes-ts/tooling` archive;
- the lockfile lists other `workspaces` patterns than its `package.json`;
- npm audit fails or does not print an audit report. The message gives
  npm's reason, for example a registry that does not answer;
- the report is empty, but no whole line of npm's log shows
  `https://registry.npmjs.org/` answering the advisory request, in the form
  `npm http fetch POST 200 <advisory URL> <time>ms`. An offline npm audit
  sends no request and prints the same empty report as a clean run; or
- npm's advisory request leaves out a locked package in the audited scope.
  npm logs the request body at `--loglevel=silly`, and the script compares
  each name and version in it with the lockfile. So a setting that makes
  npm audit less of the lockfile fails the audit, also a setting that no
  one has found yet. npm's report gives the same package total when it
  audits less, so that total is no evidence.

The script gives npm no `npm_config_*` environment variables. On the command
line, which wins over every `.npmrc` file, it passes `--no-offline`, the
registry `https://registry.npmjs.org/`, `--no-legacy-peer-deps`, and the
dependency types. So these settings cannot make an audit check less. With
`legacy-peer-deps=true`, npm drops peer dependencies from the tree that it
audits. The CI audit omits development dependencies and includes optional
and peer ones. The release audit includes every type, also when
`NODE_ENV=production` or `omit=dev` is set. The command line also passes
`--color=false`, so that npm's log stays plain.

The repository root is an npm workspace root. For a workspace root, the
script reads the workspace names from the lockfile, where npm links each
workspace into `node_modules`. Then the command line names the root and
each workspace: `--workspaces --workspace=<name> ...
--include-workspace-root`. So a `workspace`, `workspaces`, or
`include-workspace-root` setting in any `.npmrc` file cannot make npm audit
one workspace, only the workspaces, or only the root. In a folder without
workspaces, such as a twin, a `workspace` or `workspaces=true` setting makes
npm fail, and the other settings change nothing. Each OK line gives the
number of locked package versions that npm asked the registry about.

These workspace flags have one limit. In a workspace root, npm then leaves
out the dependencies of a `file:` dependency of the root, for example
`"local": "file:./vendor/local"`. If such a dependency has an advisory, npm
still prints a clean report. The request check finds the missing packages,
so the audit fails, and its message names the `file:` dependency as the
probable cause. The check does not prove that the missing packages are
dependencies of that package. To audit the dependencies of that package,
list its folder under `workspaces` in `package.json`, or install the package
from the npm registry.

The tracked lockfiles are `package-lock.json` and the lockfiles of the two
benchmark twins, `benchmarks/field-ledger-ts/` and `benchmarks/commerce-ts/`.
The test apps in `tests/*/next-app/` have no lockfile: their tests link the
root `node_modules`, so the root lockfile holds what they run.

`.github/dependabot.yml` has an npm entry for each lockfile folder.
`npm run test:security-tooling` fails when a folder has no entry.

- The root and its npm workspaces get weekly version updates and security
  updates, except that `next`, `@next/*`, `react`, `react-dom`, and
  `react-is` get no version updates. Their versions also live in files that
  Dependabot does not edit, such as `support_matrix.json`, and one-package
  bumps let `react-is` move away from `react`. Move them together by hand
  ([Changing the Next.js version](docs/compatibility.md#changing-the-nextjs-version)).
  A Dependabot security update for one of them fails CI. Do not merge it:
  make the same change through those steps, then close it.
- The twins get security updates only. Their lockfiles are frozen benchmark
  inputs ([Freeze](docs/dx-benchmark.md#freeze)), so a pull request
  limit of 0 turns their version updates off. Security updates have their
  own limit, so Dependabot still opens them when the repository setting is
  on. Such a pull request changes a frozen file, and the strict freeze check
  fails on it. Do not merge it. Make the same lockfile change through the
  freeze flow, with the design reviewer's sign-off, and then close the
  Dependabot pull request. A fix that moves `next`, `react`, or `react-dom`
  is a Next.js bump
  ([Changing the Next.js version](docs/compatibility.md#changing-the-nextjs-version)).
  A high or critical advisory in a twin's production dependencies also fails
  CI's audit until the fix lands, so treat that review as urgent.
- The release audit also checks each twin's development tools, such as
  ESLint, TypeScript, and Tailwind, at moderate severity and above. So a
  moderate advisory in one of them blocks a release until its fix lands
  through the freeze flow. This cost is deliberate. The release gate owns
  the whole tree, and the benchmark installs and runs these tools on
  contributors' machines. A separate twin policy would add code and hide
  those advisories. Run `npm run security:audit:full` well before a release,
  so that a freeze review has time.

Each entry also sets `rebase-strategy: disabled`, and the same check fails
when an entry does not. With automatic rebases, a push to `main` made
Dependabot rebase its open pull requests. Each rebase started a full
Governance run, and those runs held the runners that the run for `main`
waited for. The setting stops only the automatic rebases. Dependabot still
opens version updates and security updates as before.

- To rebase one Dependabot pull request, add a comment that contains only
  `@dependabot rebase`. Do this before you merge an older pull request, so
  that CI tests it on the current `main`.
- `@dependabot recreate` makes the pull request again and drops any edits
  that were pushed to it.
- GitHub's documentation says that pull requests opened before the setting
  keep automatic rebases until 30 days after they were opened.
- Each pull request has its own Governance concurrency group. So a newer push
  to a pull request, such as a requested rebase, cancels the older run of that
  pull request. A run for `main` that has started is never cancelled.
  `scripts/ci/check_security_tooling.py` requires the top-level concurrency
  block and refuses a concurrency block in a job, which could cancel a
  started run.

`@genes-ts/tooling` comes from a GitHub Release archive, not from the npm
registry, so npm audit cannot check it. `npm run security:audit` downloads
the archive and compares its bytes with the SHA-256 and the npm integrity in
`support_matrix.json`. When the download fails, it tries once more after a
short pause. The audit fails when both tries fail or the bytes differ.
[How the archive is checked](docs/genes-tooling-distribution.md#how-the-archive-is-checked)
says how its integrity is pinned and how a vulnerability in it is found.

### What the Beads scan covers

`npm run beads:push` publishes the Dolt branch `main` with its full commit
history: every committed table at every commit, and the commit messages.
`dolt_ignore` keeps a table out only of the commits made after its pattern was
added. For example, `repo_mtimes` (repository paths and modification times)
was committed before Beads ignored it, so older commits can still hold it.

Before the push, `scripts/security/run-beads-gitleaks.sh` asks
`bd --readonly` which commit `main` has. Then the Beads reader
(`scripts/beads/reader/main.go`) reads that commit read-only, in one process:

- every commit that the commit can reach, with its committer, author, dates,
  signature, and message; and
- every table at every one of those commits, the Dolt system tables such as
  `dolt_ignore` included. For each change that a commit made to a table, the
  reader reads the changed rows before and after the change, with every
  column. Each value that the history holds is on the "after" side of the
  change that put it there. So the scan also covers deleted issues with their
  comments and events, older memories and `bd kv` values,
  `compaction_snapshots`, `federation_peers`, `metadata`, and the small
  internal tables.

`npm run beads:install-pinned` builds the reader from the checksum-verified
Beads source, next to `bd`. The build can use only the dependencies that the
pinned Beads `go.sum` lists. The scan refuses a reader that was not built from
the reader source in the checkout. The `security.beads-reader` test lane
builds `bd` and the reader the same way in a temporary folder, and tests the
reader on a scratch Dolt database. Pre-commit runs it when the reader, its
tests, or the installer change, and pre-push when the pushed commits, a merge
commit too, change them. CI runs it in the nightly run, with the exact Go of
the pinned Beads `go.mod`.

The scan refuses to pass when it cannot read all of that data. The reader
stops with an error on a read error, on a first commit that holds data, on a
commit that changed data but has no change entry, and on a data change
without a changed row. It never reports a table that it could not read as a
table without rows. The scan also refuses a Dolt branch other than `main`,
and a database that is not an embedded Dolt database.

The reader opens the database as `bd --readonly` does, and it only reads
fixed commits. It refuses to run without `DOLT_METRICS_DISABLED`, which the
scan sets, so the Dolt driver writes no metrics file into the database folder
and sends no usage event.

The last line of a scan that passes names the Dolt commit that it checked.
`bd dolt push` publishes the commit that `main` has when the push runs, and
Beads 1.1.0 cannot push a named commit. So `npm run beads:push` refuses to
push when the commit changed after the scan. `bd` reads the commit once more
inside the push, a moment later, and a write in that moment is published.
The script reads the commit again after the push. When it changed, the
script scans the new state at once. If that scan finds a secret, the push
may already have published it: rotate the secret. Rotation is the remedy:
removing a secret from Beads does not unpublish it, because the published
Dolt history keeps it.

The scan does not cover:

- table definitions, such as column names, types, and default values. The
  Beads schema migrations write them, and no Beads command writes issue text
  into them; and
- uncommitted changes. `bd dolt push` does not publish them, and the scan
  reads the commit that contains them before that commit is pushed.

A record that you change or delete stays in the published history. Do not put
a secret in a commit message or a federation peer. If a secret reaches Beads,
rotate it. Rotation is the remedy: removing a secret from Beads does not
unpublish it, because the published Dolt history keeps it.
