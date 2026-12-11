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
pull request targets it, CI runs every lane on that commit. Before a release
or a repository visibility change, run the full gate:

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
moderate or higher advisory in any dependency. Both audits also fail when:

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

Before the push, `scripts/security/run-beads-gitleaks.sh` reads Beads with
`bd --readonly` and scans:

- the current issues with their labels, dependencies, and comments;
- the whole current config table: memories (`bd remember`), `bd kv` values,
  and Beads settings;
- 19 of the about 50 columns of every current issue at every commit: the ID,
  title, description, design, acceptance criteria, notes, status, priority,
  type, assignee, owner, creator, estimate, three timestamps, close reason,
  `pinned`, and `mol_type`. `bd history` reads no other column; and
- the current audit events of every issue. An update event holds the whole
  issue as it was before that update, so it also keeps some earlier values of
  the other columns.

The scan refuses to run, and does not pass, when it cannot see all of that
data:

- `export.exclude_owners` or `export.exclude_owner` is set in a Beads config
  file, the environment, or the config table. `bd export --all` then leaves
  those owners' issues out, and the scan finds issues through the export;
- an issue's comment count differs from its exported comments, and the count
  still differs when the scan reads Beads again. `bd export` drops comment
  read errors. It also reads the comments and the counts in two steps. A
  comment written between the steps also makes them differ, but only in that
  one export; or
- Beads changes during three scans in a row. When Beads changes during a
  scan, the scan starts again on the new state, so the state that passes is
  the state that stayed the same for a whole scan. The scan reads the Dolt
  commit again after every 50 issues and starts again at once when it moved.

If both comment reads of an export fail, the export shows no comments and a
count of 0. The scan cannot tell this from an issue without comments.

The last line of a scan that passes names the Dolt commit that it checked.
`bd dolt push` publishes the commit that `main` has when the push runs, and
Beads 1.1.0 cannot push a named commit. So `npm run beads:push` refuses to
push when the commit changed after the scan. `bd` reads the commit once more
inside the push, a moment later, and a write in that moment is published.
The script reads the commit again after the push. When it changed, the
script scans the new state at once. If that scan finds a secret, the push
may already have published it: rotate the secret.

Beads 1.1.0 cannot read the following published data, so the scan does not
cover it:

- earlier values of the other issue columns, for example `metadata`,
  `external_ref`, `spec_id`, and `payload`, except where an update event kept
  them;
- earlier versions and deleted rows of every other table. Examples are a
  memory or `bd kv` value that was later replaced or removed, and the events,
  comments, labels, and dependencies of a deleted issue;
- deleted issues, because no `bd` command lists the IDs of issues that exist
  only in history;
- `compaction_snapshots`, which holds the text of an issue from before
  `bd compact`. `bd restore <id>` shows a snapshot only while its issue is
  still compacted, and restoring the issue keeps the snapshot;
- `federation_peers`, which holds the URL, user name, and encrypted password
  of each federation peer. No `bd` command reads it;
- Dolt commit messages, which `bd dolt commit -m` and `bd vc commit -m` accept
  as free text. No `bd` command prints them; and
- the current `metadata` table (repository, clone, and project IDs and the
  last import time) and the small internal tables (counters, routes, custom
  statuses and types, and schema versions).

`bd` reads history only from the issues table, and `bd sql` does not work in
the embedded mode that this repository uses. A record that you change or
delete stays in the published history. Do not put a secret in a commit
message or a federation peer. If a secret reaches Beads, rotate it.
