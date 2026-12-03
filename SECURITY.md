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
history: every committed table at every commit. Before the push,
`scripts/security/run-beads-gitleaks.sh` reads Beads with `bd --readonly` and
scans:

- the current issues with their labels, dependencies, and comments;
- the whole current config table: memories (`bd remember`), `bd kv` values,
  and Beads settings;
- every committed version of every current issue; and
- the current audit events of every issue.

Beads 1.1.0 cannot read the following published data, so the scan does not
cover it:

- earlier versions and deleted rows of every table except the issues table.
  Examples are a memory or `bd kv` value that was later replaced or removed,
  and the events, comments, labels, and dependencies of a deleted issue;
- deleted issues, because no `bd` command lists the IDs of issues that exist
  only in history; and
- the current `metadata` table and the other small internal tables, which
  hold IDs, counters, and settings.

`bd` reads history only from the issues table, and `bd sql` does not work in
the embedded mode that this repository uses. A record that you change or
delete stays in the published history. If a secret reaches Beads, rotate it.
