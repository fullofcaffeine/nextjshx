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
Actions to full commit SHAs, verifies exact Haxe formatting, and audits locked
npm dependencies.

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
- an issue's comment count differs from its exported comments, because
  `bd export` drops comment read errors; or
- Beads changes during three scans in a row. When Beads changes during a
  scan, the scan starts again on the new state, so the state that passes is
  the state that stayed the same for a whole scan.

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
