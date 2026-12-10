# Generated-output ownership and preflight

NextJsHx treats every generated file as an individually proven capability. A
valid adapter plan and correct rendered bytes do not grant permission to write
an application file. The pure ownership preflight must succeed before the
transactional publisher performs any live mutation.

## Manifest v3

The machine-readable contract is
[generated-output-manifest.schema.json](../schemas/generated-output-manifest.schema.json).
The configured `.nextjshx/manifest.json` has this canonical shape:

```json
{
  "protocol": "nextjshx.generated-output",
  "version": 3,
  "generation": "64-lowercase-hex-characters",
  "nextVersion": "exact-installed-next-version",
  "genesVersion": "1.37.1+commit",
  "outputProfile": {
    "language": "typescript",
    "intent": "reviewable",
    "profileVersion": 1,
    "sourceMaps": "external",
    "sourcesContent": true,
    "declarations": "public",
    "jsxRuntime": "automatic"
  },
  "outputProfileFingerprint": "64-lowercase-hex-characters",
  "compilerOutputs": [
    {
      "path": "src-gen/index.tsx",
      "sha256": "64-lowercase-hex-characters",
      "sizeBytes": 1234,
      "mode": 420
    }
  ],
  "outputs": [
    {
      "path": "src/app/todos/[id]/page.tsx",
      "kind": "app-page-adapter",
      "source": "app.routes.TodoPage",
      "sha256": "64-lowercase-hex-characters"
    }
  ]
}
```

Output records are sorted bytewise by project-relative path. Paths differing
only by case are rejected for cross-filesystem safety.
`outputProfileFingerprint` is the SHA-256 of the normalized output profile.
`compilerOutputs` records each Genes-owned file after Haxe succeeds. The mode
value `420` is decimal for the usual `0644` file mode. This exact list lets the
development session reject edited, missing, or newly added compiler files.
It does not transfer those files to NextJsHx ownership. Genes remains their
owner and publisher.

`generation` includes the profile, adapter records, and compiler-output
records. It identifies the complete generated state without depending on JSON
whitespace, source names, or array input order. Unknown protocol versions,
unknown keys, duplicates, non-canonical ordering, mismatched profile
fingerprints, and inconsistent generation digests fail closed.

Manifest v1 and v2 remain readable during migration. They do not contain the
exact compiler file list, so they cannot authorize the first handoff to the
shared Genes development session. Reading an old manifest never rewrites it.

`nextjshx clean` removes the verified Next adapter set and writes an empty
manifest. It also clears `compilerOutputs` from that manifest. The compiler
files can remain on disk, but no record lists them any more.

When the manifest records no compiler output, after `clean` or in a v1 or v2
manifest, `nextjshx dev` first publishes the current plan through the same
transaction as `generate --no-check`. It does the same when the Genes output
folder is missing or empty, or holds only the staging folder that a stopped
Haxe build leaves. It holds its dev-session lease while it does so.
This publication is the only write to the generated tree that dev makes
outside its Genes session. The new v3 manifest lists every compiler file and
adapter, and dev hands exactly that tree to the Genes session. Only then does
it start Next.js.

The Genes output folder holds only the files that the Genes compiler manifest
lists. Any other entry in it, for example a file that someone saved there,
stops `generate`, `typecheck`, and dev's first publication with
`NXHX-OWNERSHIP-UNOWNED-0008`. These commands neither record nor delete that
entry. Move it out of the folder, or delete it, and run the command again.
The same check gives a symbolic link `NXHX-OWNERSHIP-SYMLINK-0006`, and a
special file, such as a pipe, or a folder that it cannot read
`NXHX-OWNERSHIP-TARGET-0013`. Plan rendering reads the whole folder before
this check, so it usually refuses such an entry first, with
`NXHX-CLI-PLAN-0004`.

A missing manifest means NextJsHx owns no live output. A malformed manifest is
preserved for inspection and is never treated like a missing manifest.

## Pure preflight

Preflight receives the canonical project root, configured manifest path,
explicit project-relative output-root allowlist, an optional exact-file
allowlist, exact Next and Genes versions, the effective output profile, and the
complete intended adapter bytes. It only reads filesystem metadata and
content. It does not create directories, write adapters, remove stale files,
or replace the manifest.

Before returning a plan, it:

1. canonicalizes the real project root, every allowlisted output root, and
   every non-redundant exact output file;
2. rejects absolute, traversal, platform-specific, non-normalized, duplicate,
   reserved, and non-TypeScript targets;
3. rejects symbolic-link targets or path components and output-root escapes;
4. parses the previous manifest with exact version semantics;
5. verifies that every previously owned regular file exists and still matches
   its recorded SHA-256, unless the user ran `nextjshx adopt --all` and the
   difference is one that the plan would publish anyway (see below);
6. rejects every existing intended target absent from that verified manifest,
   unless the user ran `nextjshx adopt --all` and the target's bytes are
   identical to its planned adapter;
7. hashes the complete intended bytes and creates the next canonical manifest;
8. classifies each path as `create`, `update`, `unchanged`, or `remove`.

Every check completes before publication receives authority to change one
byte. The next transactional layer must re-use this result immediately and
still journal and recheck state around publication; preflight does not claim to
eliminate filesystem races by itself.

The implemented formatter, staging, atomic write, journal, rollback, lock, and
crash-recovery contract is documented in
[generated-output publication and recovery](generated-output-publication.md).

## Paths NextJsHx never owns implicitly

Reserved targets include `.nextjshx/**`, `.next/**`, `.git/**`,
`node_modules/**`, `public/**`, package and workspace manifests, lockfiles,
`next-env.d.ts`, `next.config.*`, `tsconfig*.json`, environment files, and
deployment configuration. Generated ownership is limited to `.ts` and `.tsx`
files under explicit output roots or an explicitly reviewed exact-file entry.
The current exact-file use is Next's `proxy.ts` convention: `proxy.ts` beside
`app/`, or `src/proxy.ts` beside `src/app/`. This does not authorize sibling
files in the package root or `src/`, and an exact file already covered by a
broad root is rejected as redundant. Genes output is not owned merely because
a NextJsHx command orchestrated its build.

An existing native target is rejected even when its bytes happen to equal the
planned adapter. Its diagnostic identifies the target and claiming Haxe source,
then offers only explicit choices: move or rename the Haxe route, keep the
native route, adopt ownership through a reviewed workflow, or remove one
source. Default exports and route modules are never merged automatically.

The reviewed workflows are `nextjshx adopt <path>` for one file and
`nextjshx adopt --all` for every planned file at once. The second one is for
a fresh clone of a repository that commits its adapters: Git ignores the
manifest, so the clone has adapters that NextJsHx does not own. Both commands
claim a file only when its bytes are identical to the planned adapter, and
only when the user runs them. `generate`, `typecheck`, and `build` never
adopt a file. See [committed adapters](cli.md#committed-adapters).

`adopt --all` publishes the complete plan, as `generate` does. With a
manifest, it therefore also rewrites each owned adapter whose planned bytes
changed and deletes each owned adapter that the plan drops. It changes only
owned files, and validation and rollback cover these changes.

`adopt --all` also recovers after a `git pull` that changes or deletes an
owned adapter. It accepts only a result that the fresh plan would publish
anyway:

- an owned file whose new bytes are identical to its planned adapter becomes
  owned in place, without a rewrite;
- an owned file that is deleted, and that the plan drops, loses its manifest
  record; and
- an owned file that is deleted, but that the plan keeps, is created again
  from the plan.

An owned file whose bytes match neither its recorded digest nor its planned
adapter stops the whole command with `NXHX-OWNERSHIP-MODIFIED-0009`.
NextJsHx neither claims nor overwrites those bytes. The diagnostic gives both
acceptable digests, and the user decides: delete the file to accept the
plan, or change the Haxe source until it plans those bytes. This is
consistent with
[ADR 0001](adr/0001-adapter-first-app-router-integration.md): every owned
digest is still checked, ownership comes only from exact byte equality with
the fresh plan, and only an explicit command accepts a change.

`adopt --all` checks every file before it stops, so one run names each file
that it cannot accept, also an unowned file that differs from its planned
adapter (`NXHX-OWNERSHIP-UNOWNED-0008`). The diagnostic describes the first
file in path order. Its `mismatches` list gives the code, target, expected
state, and actual digest of each file.

A missing or hand-modified owned output also blocks ordinary generation. The
diagnostic includes the expected and current digest when bytes exist. Repair,
adopt, release, cleanup, journaling, and atomic publication remain explicit
operations; there is no force path that bypasses containment or symlink checks.
The implemented `clean` command submits an empty intended tree to the ordinary
transactional publisher, so all records are verified before any deletion and
native siblings remain untouched.

The explicit `adopt`, `release`, and `repair` commands use the same lock,
journal, validation, rollback, and recovery machinery. Their journal entries
keep ownership digests (manifest claims) separate from live-file digests
(rollback and publication bytes). That permits metadata-only adoption and
release without rewriting the file, and lets repair restore locally modified
bytes on validation failure. For the commands that name one path, every
non-target path must retain the same source, kind, digest, and verified live
bytes. `adopt --all` names no path and publishes the complete plan. Repair
cannot change source identity or adapter kind; use release followed by adopt
for that reviewed migration.

Focused evidence is available through:

```sh
npm run test:ownership-preflight
npm run test:proxy
```
