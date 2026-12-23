# Command-line workflow

The NextJsHx CLI is the host-native coordinator between typed Haxe, the closed
adapter plan, manifest-owned TypeScript adapters, and Next.js's own validation
tools. It executes binaries directly without a shell, never imports executable
configuration, and does not infer ownership from a directory scan.

The CLI is still an internal foundation package rather than a supported npm
release. From this repository, invoke it through the workspace script:

```sh
npm run nextjshx -- --help
npm run nextjshx -- setup
npm run nextjshx -- generate
npm run nextjshx -- clean
npm run nextjshx -- adopt src/app/catalog/page.tsx
npm run nextjshx -- adopt --all
npm run nextjshx -- release src/app/catalog/page.tsx
npm run nextjshx -- repair src/app/catalog/page.tsx
npm run nextjshx -- profile show
npm run nextjshx -- typecheck
npm run nextjshx -- routes
npm run nextjshx -- boundaries
npm run nextjshx -- doctor
npm run nextjshx -- build -- --turbopack
npm run nextjshx -- dev -- -p 3000
```

Every project command starts from the current directory, discovers the nearest
application package, and requires its closed `nextjshx.config.json`. Pass
`--config <path>` only when explicitly selecting the config at that same
discovered package root. Unknown commands, flags, duplicate flags, and flag
values with no argument fail with `NXHX-CLI-USAGE-0001`.

## `setup`

```sh
nextjshx setup [--json] [--typed-routes]
```

`setup` prepares a discovered TypeScript App Router package for gradual Haxe
adoption. It verifies the installed Next.js, TypeScript, Haxe, genes-ts, and
NextJsHx Haxe-library capabilities, then creates or validates:

- versioned `nextjshx.config.json`;
- a manifest-owned compiler session under `.nextjshx/toolchain/`;
- a small typed Haxe home page only when no native root `page.js`, `.jsx`,
  `.ts`, or `.tsx` exists;
- missing `.next/`, `.nextjshx/`, `src-gen/`, `.genes/`, and `next-env.d.ts`
  ignore entries; and
- missing `dev`, `generate`, and `typecheck` package scripts.

`.genes/` holds the locks and recovery records of the genes-ts dev session.
genes-ts sets that path, and the first `nextjshx dev` creates the folder.
Next writes `next-env.d.ts` and says to ignore it. If Git already tracks the
file, an ignore entry has no effect. Setup says so in its report; run
`git rm --cached next-env.d.ts` once.
Setup keeps every existing line of `.gitignore` and adds each missing entry
once, below a comment. New lines use the line endings of the existing file,
LF or CRLF.

When the app folder is in a Git repository, setup asks Git
(`git check-ignore`) whether it ignores each path. Git applies all of its
rules: wildcards such as `.gen*/`, negations such as `!.*`, a rule for a
parent folder such as `build/`, and the `.gitignore` files of parent
folders. A rule in `.git/info/exclude` or in your global excludes file does
not count, because other clones do not have it. Setup adds an entry only
when Git does not ignore the path and no line of `.gitignore` names it. A
line names a folder with or without a `/` at the start or the end, such as
the `/.next/` line of create-next-app. It names a file only without a `/` at
the end. When a line names the path but Git still does not ignore it, setup
adds nothing and says so in its report.
Either the last line that names the path is a negation, such as
`!.genes/`, or another rule overrides it, such as `!.*` after `.genes/`.

When Git cannot answer, for example outside a Git repository, setup reads
only the lines that name each path, and its report says so. As in Git,
the last such line decides, and a negation keeps the path visible. Setup
does not apply wildcard or parent-folder rules then, so its report can
differ from what Git does later.

Setup does not ignore the generated adapters. They sit beside native routes
in the App Router directory, and their paths change when the Haxe plan
changes, so no fixed ignore entry can cover them. They do not have to be in
Git: like `src-gen/`, which they import, they are made again from Haxe, and
the first `typecheck` on a fresh checkout creates them. The examples in this
repository do not commit them. If your repository commits them, read
[Committed adapters](#committed-adapters).

`dev`, `generate`, and `typecheck` leave the adapters on disk, so Git shows
them as untracked files. To hide them, list each adapter by its exact path
in `.gitignore`, as the examples in this repository do:

```gitignore
/app/page.tsx
/app/todos/\[id\]/page.tsx
```

The `/` at the start anchors the line to the folder of the `.gitignore`
file. The backslashes make `[` and `]` literal. Without them, Git reads
`[id]` as one letter, `i` or `d`, and the line does not match the adapter.
Do not use a folder or wildcard pattern, such as `app/**/page.tsx`. Such a
pattern can also match a handwritten route, and then Git does not show that
new file. When the Haxe plan adds, moves, or removes an adapter, update the
list. The `outputs` list of `.nextjshx/manifest.json` names every current
adapter. In this repository, the tests of each example compare its list
with that manifest. If you do not keep such a list, run `nextjshx clean`
after the dev session stops. It removes every adapter that NextJsHx owns.
The genes-ts output in `src-gen/` stays, and the next `dev` publishes the
adapters again before it starts; see
[Start after `clean`](#start-after-clean).

Ignored adapters can stay on disk after `.nextjshx/` is gone, for example
when you delete that folder by hand. Then `git status` is clean, because Git
ignores both. But NextJsHx no longer owns the adapters, so `typecheck`,
`generate`, `build`, and `dev` stop with `NXHX-OWNERSHIP-UNOWNED-0008`. To
remove the adapters, run `nextjshx clean` before you delete `.nextjshx/`.
After that folder is gone, `clean` finds no manifest and removes nothing.

The steps below can delete files, so use them only for leftover adapters.
The same diagnostic also names a handwritten route that has the path of a
Haxe route. What decides is whether a person wrote the file, not whether
Git tracks it. A repository that commits its adapters tracks its leftover
adapters too, and you still adopt or delete them, as in
[Committed adapters](#committed-adapters). NextJsHx starts every adapter
with a header line such as this one:

```ts
// Generated by NextJsHx from app.FeedPage.render.
```

The header names the Haxe type and field that the adapter comes from. It
can end with an `Implementation graph: sha256:` digest. It is the first
line, or the second line when the adapter starts with a directive such as
`"use client"`. A file without this header is not an adapter. If you wrote
the file, keep it. Resolve the route collision instead: move the Haxe
route, as in [Committed adapters](#committed-adapters).

To recover, try these steps in order, in the app folder (in this
repository, the example folder):

1. Run `nextjshx adopt --all`, as the diagnostic says. It owns each adapter
   whose bytes equal its planned adapter and creates the missing ones; see
   [Committed adapters](#committed-adapters). If old adapters differ from
   their planned adapters, the command names each of them and writes
   nothing. If such a file is a leftover adapter, delete it and run the
   command again.
2. Delete the old adapters by name, and then run `typecheck` or `dev`. The
   diagnostic names one adapter in each run. If your `.gitignore` lists each
   adapter, as the examples in this repository do, those lines name all of
   them.
3. Use `git clean` only when you cannot do step 1 or 2. It deletes every
   file that Git ignores, not only the adapters. Without a path,
   `git clean -fdX` deletes every ignored file in the app folder. That
   includes `.env.local`, which can hold secrets that you cannot make
   again, and `node_modules/`. Give it the App Router folder, such as `app`
   or `src/app`, and do a dry run first:

   ```sh
   git clean -ndX -- app
   ```

   With `-n`, Git lists the files and deletes nothing. Read the list. Only
   when it names nothing that you want to keep, run `git clean -fdX -- app`.
   A `proxy.ts` or `mdx-components.tsx` adapter is outside that folder, so
   delete it by name.

Application config contains source roots, Next capabilities, and output policy;
it cannot override compiler-owned Genes defines, planner installation, output
extensions, or pinned toolchain identities. Setup creates two HXML files. One
contains the source roots, libraries, macros, and stable defines. It does not
name a JavaScript or TypeScript output file. This makes it suitable for the
shared Genes development session, which creates its own private output before
it replaces the last working files. The second HXML file includes the first and
adds the output file for a normal one-shot build. These files, the empty
compiler entry point, and the released planner installer are private
implementation files. Commands regenerate them from config and verify their
manifest before compilation. Do not check them in or edit them.

Every existing application path is preserved. A byte-identical setup file is reported
unchanged; different bytes, symbolic links, executable Next config, native
routes, and existing package scripts are reported as preserved with the exact
proposed alternative. The package lock is never written. The `dev` proposal is
`nextjshx dev --`, so ordinary `npm run dev -- -p 3100` arguments flow through
the reviewed Next argument boundary.

Package metadata is replaced only after its original digest is rechecked, and
its mode is retained. Install the pinned NextJsHx Lix scope for the same
reviewed release or source revision as the CLI before invoking `setup`; the
command fails before mutation when `-lib nextjshx` cannot be resolved.

`init` remains a deprecated compatibility alias for `setup`. A conventional
schema-v1 config can be migrated only when setup proves that its HXML contains
the released libraries, classpaths, output, package includes, full DCE, and one
released AdapterPlan installer. Custom defines, macros, or HXML behavior fail
before setup writes. Authored legacy files are preserved for deliberate later
cleanup; maintained schema-v2 applications do not need them.

Setup snapshots every application file it may change and records the
directories that were absent before it began. If a later setup stage fails, it
restores exact prior bytes and modes, removes only setup-created files, and
prunes only still-empty directories that setup created. A concurrent change
during rollback is preserved and reported instead of overwritten.

Compiler-toolchain publication is independently transactional: it stages a complete tree,
verifies exact prior ownership, swaps atomically, and restores the exact
previous tree if publication fails. An unowned, modified, missing, or symlinked
entry blocks the complete update. Repeated setup is byte-stable.

Typed routes are disabled by default. `--typed-routes` creates a minimal
`next.config.mjs` only when no `next.config.js`, `.mjs`, `.ts`, or `.mts`
exists. It never executes or rewrites an existing Next config; when one exists,
it reports a manual reviewed patch and keeps `nextjshx.config.json` disabled.
When an existing NextJsHx config has typed routes disabled, the command likewise
reports manual action and does not create a contradictory Next config.
The starter `next.config.mjs` keeps Next's default upgrade reminder
(`experimental.agentUpgrade`), so Next can still tell you about a vulnerable
Next release; only this repository's fixtures and examples turn it off, to keep
their test builds offline.

Positive example: a new TypeScript App Router package receives the complete
baseline and three missing scripts; the second invocation reports unchanged
and produces no byte changes.

Negative control: an existing native `src/app/page.tsx`, custom `dev` script,
unsupported custom legacy HXML, and executable `next.config.mjs` remain
byte-for-byte intact. The result reports each collision or migration blocker
and prints the safe next action.

## `profile`

```sh
nextjshx profile show [--json] [--config <path>]
nextjshx profile list [--json] [--config <path>]
nextjshx profile validate [--json] [--config <path>]
nextjshx profile diff --to <language/intent> [--json] [--config <path>]
```

These commands inspect the configured output language and intent without
generating or publishing files. `show` reports the selected cell, profile
version, deterministic fingerprint, current maturity, migration state, and
known unsupported capabilities. `list` adds the complete closed profile-cell
registry. `validate` reports the same facts and exits nonzero until the
configured cell has completed every recorded release gate. `diff` compares the
configured policy with one explicit `typescript|javascript` and
`reviewable|optimized` target, reporting its fingerprint, maturity, policy
field changes, derived compiler-define changes, and capability gaps.

The maturity registry is deliberately honest: a profile accepted by the config
schema is not thereby qualified for release. Unsupported work is named rather
than silently weakening source maps, declarations, analyzer visibility, output
quality, or static checking. Environment variables such as `NODE_ENV` do not
select or alter a profile.

Positive example: `profile show --json` can be used by CI to record the exact
profile fingerprint without changing `nextjshx.config.json`, `.nextjshx/`, or
the ownership manifest. Negative control: `profile validate` exits with status
1 for a preview, experimental, or planned cell while still returning its
structured result. `profile diff` is deliberately a policy/compiler-input
comparison at this stage; it does not claim to build or compare implementation
trees before isolated alternate-root generation exists. Transactional profile
switching and generated-tree inspection are separate follow-up work; these
read-only commands do not imply mutation authority.

## `clean`

```sh
nextjshx clean [--json] [--config <path>]
```

`clean` removes the complete verified adapter ownership set through the same
lock, exact-hash preflight, journal, rollback, and manifest-last publisher used
by `generate`. It supplies an empty intended output tree; it does not scan the
App Router directory for files that merely look generated.

Every manifest record is checked before the first output is deleted. A missing
manifest is a mutation-free success because NextJsHx owns nothing. A malformed
manifest, missing owned output, changed digest, symlinked target, containment
failure, or active transaction blocks the complete clean. There is no
`--force` flag.

After successful removal, the CLI prunes only empty parent directories below
the configured App Router root. A directory containing native CSS, components,
tests, assets, or any other sibling remains. The canonical empty ownership
manifest is retained; it explicitly records zero owned outputs and makes a
repeated clean idempotent.

`clean` does not remove the genes-ts output in `src-gen/`, but the empty
manifest no longer records it. You do not have to run `generate` before the
next command. `typecheck` and `generate` publish the tree again, and so does
`dev` before it starts its session; see
[Start after `clean`](#start-after-clean).

Positive example: one verified generated `src/app/todos/page.tsx` beside a
native `src/app/todos/styles.css` is removed while the stylesheet and its
directory remain.

Negative control: if a second manifest-owned adapter was hand-edited, clean
reports its expected and current digest and preserves both the edited adapter
and every otherwise-valid owned sibling. Replacing an owned target with a
symlink likewise preserves the complete tree.

## `adopt`, `release`, and `repair`

```sh
nextjshx adopt <path> [--json] [--config <path>]
nextjshx adopt --all [--json] [--config <path>]
nextjshx release <path> [--json] [--config <path>]
nextjshx repair <path> [--json] [--config <path>]
```

`adopt <path>`, `release`, and `repair` transfer or repair exactly one
adapter. Each compiles a fresh Haxe plan, proves every other manifest entry
and live file is unchanged, journals ownership and live-byte state
separately, publishes atomically, and runs Next route type generation plus
strict TypeScript. `adopt --all` is different: it publishes the complete
plan, as `generate` does, so it can also change other owned adapters; see
[Committed adapters](#committed-adapters).

- `adopt` moves a byte-identical native adapter into Haxe ownership without
  rewriting it. The path must be absent from the old manifest and present in
  the fresh Haxe plan.
- `release` removes ownership without removing or rewriting the verified file.
  Remove the owning Haxe declaration first so the fresh plan omits the path.
- `repair` restores one missing or modified owned adapter from the same Haxe
  source identity and adapter kind. Failure restores the exact prior bytes,
  mode, and manifest.

There is no force option. Traversal, symlinks, special files, unrelated drift,
wrong operations, changed ownership identities, or failed validation block the
whole transaction.

Positive example: after removing a Haxe route declaration,
`nextjshx release src/app/catalog/page.tsx` leaves the adapter in place as
ordinary native Next.js source. Negative control: `adopt` rejects a native file
that differs by one byte from the freshly formatted adapter and leaves the
manifest untouched.

### Committed adapters

Some teams commit the adapters, for example to review them in pull requests.
Git still ignores `.nextjshx/`, so a fresh clone has the adapters but no
ownership manifest. NextJsHx then owns none of them. `typecheck`, `generate`,
and `build` refuse each one with `NXHX-OWNERSHIP-UNOWNED-0008`, because
NextJsHx never claims a file only because it looks generated.

Run `nextjshx adopt --all` once in the clone. It compiles Haxe and publishes
the complete plan through the same transaction as `generate`, with one
difference: an existing file that NextJsHx does not own becomes owned when
its bytes are identical to its planned adapter. Its bytes, inode, and mode do
not change. A missing adapter is created. Then the command runs the Next and
strict TypeScript checks. After that, `typecheck`, `build`, and `generate`
work as usual.

Because it publishes the complete plan, `adopt --all` also does what
`generate` does when a manifest exists: it rewrites each owned adapter whose
planned bytes changed, and deletes each owned adapter that the plan no
longer has. It changes only files that NextJsHx owns, and the checks and the
rollback cover these changes too.

If a check fails, every file is restored. The adopted adapters keep their
bytes, inode, and mode, the created adapters are deleted, and the manifest
is as it was, or absent in a fresh clone. Folders stay, as after a failed
`generate`: an empty folder that the command made for a new adapter, the
empty `.nextjshx/plans/` and `.nextjshx/transactions/` folders, and the
genes-ts output in `src-gen/`.

If an existing file differs from its planned adapter, even by one byte, the
command stops with `NXHX-OWNERSHIP-UNOWNED-0008` and writes nothing. It
checks every file before it stops, so one run names all of them. The
`blocked` list names each file. The JSON diagnostic has a `mismatches` list
with the planned and current digest of each file, and the human output
prints that list when more than one file differs. If a file is a stale copy
of the adapter, delete it and run the command again. Git tracks such a copy,
but its `// Generated by NextJsHx from` header shows that NextJsHx wrote it.
If it is a real native route that a person wrote, keep it and move the Haxe
route.

Line endings are a common cause of such a difference. NextJsHx writes
adapters with LF line endings. With `core.autocrlf=true`, which the Git for
Windows installer suggests, Git checks out text files with CRLF line
endings, so each committed adapter then differs from its planned adapter. To
prevent this, commit a `.gitattributes` file with these lines in the
repository root:

```gitattributes
*.ts text eol=lf
*.tsx text eol=lf
```

Git then checks out these files with LF line endings on every system. Files
that are already checked out keep their CRLF line endings. Delete those
adapters and run `nextjshx adopt --all` again: it creates them from the
plan.

`--all` is accepted only by `adopt`, and never together with a path. The JSON
result has `path: null`. Its `publication.adopted` list names the files whose
current bytes became owned; they also appear under `unchanged`, because their
bytes did not change. A second run adopts nothing and checks the same tree.

A later `git pull` can add, change, or delete a committed adapter. The local
manifest still records the adapters that this checkout published. Thus
`generate`, `typecheck`, and `build` stop: a new adapter gives
`NXHX-OWNERSHIP-UNOWNED-0008`, a changed adapter gives
`NXHX-OWNERSHIP-MODIFIED-0009`, and a deleted adapter gives
`NXHX-OWNERSHIP-MISSING-0010`. Run `nextjshx adopt --all` again. It compares
each adapter with its record and with the fresh Haxe plan:

| After the pull | `adopt --all` |
| --- | --- |
| A new adapter equals its planned adapter. | Owns it in place (`adopted`). |
| A changed adapter equals its planned adapter. | Owns the new bytes in place (`adopted`). |
| An adapter is deleted, and the plan drops it too. | Drops its record (`remove`). |
| An adapter is deleted, but the plan still has it. | Creates it again (`create`). |
| A changed adapter matches neither its record nor its planned adapter. | Stops with `NXHX-OWNERSHIP-MODIFIED-0009` and writes nothing. |

The first four results are what `generate` would publish from the same Haxe
source, so they are safe to accept. A teammate who generated the adapter from
that source made the same bytes. In the last case the bytes came from
somewhere else, for example a hand edit, or a local Haxe change that the pull
did not include. NextJsHx does not choose for you. The diagnostic gives the
recorded and planned digests, and the command names every such file in one
run. To keep the planned result, delete the file and run the command again.
Deleting the file loses any change that Git has not committed. To keep the
pulled bytes, change the Haxe source until it plans them, and then run the
command again.

The same rule applies when the pull changes an adapter that the plan drops,
with one difference: NextJsHx cannot keep owning bytes that the plan does not
have. To keep them as a handwritten file, move the file out of the project,
run the command, and then move the file back. The command drops the record
of the missing file, so NextJsHx no longer owns the path.

`generate`, `typecheck`, and `build` never accept these changes. Their
diagnostics name `adopt --all`. A team that commits adapters thus runs one
more command after some pulls, so the simplest policy is still not to commit
them.

Positive example: a clone with committed `alpha` and `beta` adapters and a
new Haxe `gamma` page reports `adopted (2)` and `create (1)`, and a later
`typecheck` reports all three `unchanged`. A later pull changes `alpha` to
its new planned adapter and deletes `beta` with its Haxe page; the command
then reports `adopted (1)` and `remove (1)`. Negative control: when the
committed `beta` adapter has one extra space, the command stops before
running Next or TypeScript, writes no manifest, and leaves both files
unchanged. After a pull, an `alpha` adapter with one extra space likewise
stops the command with `NXHX-OWNERSHIP-MODIFIED-0009`.

## `generate`

```sh
nextjshx generate [--json] [--no-check] [--config <path>]
```

`generate` performs one complete ownership transaction:

1. recover or roll back any journaled interrupted publication whose live bytes
   still match an authorized state;
2. run the configured Haxe build with every configured define and a fresh
   `.nextjshx/plans/<uuid>.json` plan override;
3. require the exact NextJsHx, Haxe, genes-ts, and installed Next identities;
4. parse the plan as a closed canonical model and render only narrow delegating
   TypeScript/TSX adapters;
5. format and parse the complete adapter tree, then classify every path as
   `create`, `update`, `unchanged`, or `remove` against the verified manifest;
6. stage forward and rollback bytes, journal the transaction, publish adapters,
   and replace the ownership manifest last; and
7. run `next typegen .` followed by strict no-emit `tsc` on the production
   files of `tsconfig.json` (see
   [Route types from `next dev`](#route-types-from-next-dev)), committing only
   after both pass.

The normal result reports all four dispositions plus `blocked (0)`. A failed
ownership preflight reports the specific blocked target in human output and in
the JSON error envelope without converting it into an owned file. An unchanged
adapter is not rewritten, preserving its inode, mode, and modification time. `--no-check`
skips only the post-publication Next/TypeScript oracle; all plan, format,
syntax, path, ownership, lock, journal, and digest checks remain mandatory.
Use that flag only when a higher-level workflow will immediately run an
equivalent validation gate.

A later `generate`, `build`, or `repair` runs the check even when every adapter
is unchanged, for two reasons:

- the ownership manifest does not record whether a tree was checked, so an
  earlier `--no-check` run can leave an unchecked tree; and
- the check also reads files that the manifest does not hash, such as
  `tsconfig.json`, native TypeScript files, and installed dependencies, so a
  native edit can break a tree that passed before.

Thus `validation: passed` always means that the check ran on the current tree.

Positive example: changing one Haxe page, adding another, and deleting a third
can produce one `update`, one `create`, one `remove`, and any number of
`unchanged` adapters in a single committed generation.

Negative example: without the transaction boundary, a successful first file
write followed by a TypeScript error could leave a mixed App Router tree and a
misleading manifest. Here, the same TypeScript failure restores the exact prior
adapter and manifest bytes. A Haxe failure occurs before publication, while a
native unowned target or hand-edited owned target blocks the whole operation
without overwriting either file.

## `typecheck`

```sh
nextjshx typecheck [--json] [--config <path>]
```

`typecheck` checks the current Haxe source. It does five steps:

1. It compiles Haxe normally, so the genes-ts output is current.
2. It publishes the current adapter plan through the same transaction as
   `generate --no-check`.
3. It runs `next typegen .`, resolves JSON/JSONC and extended TypeScript
   configuration, requires effective `strict: true` with no strict family
   option explicitly disabled, and runs strict no-emit TypeScript on the
   production files (see
   [Route types from `next dev`](#route-types-from-next-dev)).
4. It checks React's Hook rules in the generated code (see
   [React Hooks lint](#react-hooks-lint)).
5. It reads the adapters, the genes-ts output, and the ownership manifest
   again, and fails if they changed during steps 3 and 4.

`typecheck` writes files. Step 1 rewrites the genes-ts output (`src-gen/` by
default) in place, also when a later step stops. Step 2 writes the adapters in
the App Router directory and the ownership manifest. The command also writes
private files in `.nextjshx/`, and `next typegen` writes route types in
`.next/`. It also writes `next-env.d.ts` when the file is missing or when
`next dev` wrote it last, because the two commands import route types from
different folders. Next owns that file and
[tells you to ignore it in Git](https://nextjs.org/docs/app/api-reference/config/typescript#next-envdts),
so this change never needs a commit.
No NextJsHx command checks the current Haxe source without writing.
`routes --check` writes no adapter, genes-ts output, or manifest, because it
compiles Haxe with `--no-output`. But it checks only the tree that is already
published: it refuses a fresh checkout and a stale tree with
`NXHX-CLI-ROUTE-0007`.

Step 2 prevents a false green result. Step 1 already replaced the genes-ts
modules that the adapters import. If `typecheck` checked the adapters as they
were, it would check old adapters against new modules, and it would not see a
new route at all. After step 2, `typecheck` checks exactly the bytes that
`generate` and `build` publish from the same source. When the tree is already
current, step 2 writes nothing.

Step 2 keeps every ownership guard. The publisher takes the lock and checks
the complete tree before it writes. An unowned file at a planned path
(`NXHX-OWNERSHIP-UNOWNED-0008`), a hand-edited owned adapter
(`NXHX-OWNERSHIP-MODIFIED-0009`), a deleted owned adapter
(`NXHX-OWNERSHIP-MISSING-0010`), or an interrupted transaction stops
`typecheck` before any write and before Next runs. Thus `typecheck` creates
an adapter only at a free path, and it changes or removes only an adapter that
NextJsHx owns and that still has its recorded bytes.

The publication is never silent. The human output prints
`publication: published` or `publication: unchanged`, and lists each `create`,
`update`, `unchanged`, and `remove` path. The JSON result has the same
`publication` object as `generate`. Its `action` is `"published"` or
`"unchanged"`. Its `created`, `updated`, `unchanged`, `removed`, and `adopted`
lists name the paths, and `transactionId` is `null` when nothing was written.

Steps 3 and 4 run without the publication lock, so another command can replace
the tree while the checks read it. Step 5 finds that change and fails with
`NXHX-CLI-TYPECHECK-0006`, because the result no longer describes the live
tree. The diagnostic lists each changed path. Step 5 only reads, so the other
command's tree stays. Run `typecheck` again after that command finishes.
Step 5 cannot see a change that is undone before it reads the tree.

While `nextjshx dev` runs, `typecheck` refuses with `NXHX-CLI-DEV-0010` before
step 1. It checks again under the publication lock before step 2. The dev
session is then the only writer of the generated tree. To check types while
dev runs, use `nextjshx routes --check`; see
[Other commands while `dev` runs](#other-commands-while-dev-runs).

Earlier versions refused a stale tree with `NXHX-CLI-TYPECHECK-0006` until
`generate` ran. But almost every Haxe edit makes the tree stale: a page edit
changes the implementation digest in the header of its adapter, and any change
to the genes-ts output changes the manifest generation. Thus `typecheck`
refused after nearly every edit, although the Haxe build had already replaced
the modules that the old adapters import.

If a check fails, the published tree stays, because the compiler errors name
lines in its adapters. The next `typecheck` finds the tree current and checks
it again. A `generate` after the failed `typecheck` also finds the tree
current, so it restores nothing. If a failed check must restore the earlier
adapters, run `generate` instead of `typecheck`. `generate` runs the same
checks before it commits, and when they fail, it restores the earlier adapters
and manifest. It does not restore the genes-ts output, which its Haxe build
has already replaced.

A fresh checkout has no ownership manifest, because `setup` tells Git to
ignore `.nextjshx/`. Then NextJsHx owns no file yet, every planned adapter is
a `create`, and `typecheck` creates the complete tree and the manifest. After
`clean`, the empty manifest also owns no adapter, so `typecheck` creates the
tree again in the same way.

The fresh-checkout case assumes that the repository does not commit its
adapters. If it commits them, they are existing files at planned paths,
and `typecheck` refuses them. Run `nextjshx adopt --all` first, and again
after a pull that changes or deletes an adapter; see
[Committed adapters](#committed-adapters).

`NXHX-CLI-TYPECHECK-0006` means that a check failed, cannot run, or no longer
describes the live tree: `next typegen` failed, `tsconfig.json` is missing,
cannot be resolved, or is not strict, strict TypeScript failed, or the tree
changed during the checks. `routes --check` also uses it when its typed route
parity probe fails. Fix the tool errors in the diagnostic. A stale adapter
tree is not a `typecheck` failure, because step 2 publishes the current plan.
`routes --check` does not publish, so it still refuses a stale tree with
`NXHX-CLI-ROUTE-0007`. The final step of `build` still refuses adapters that
changed during the build with `NXHX-CLI-BUILD-0009`.

### React Hooks lint

`typecheck`, `generate`, `build`, `routes --check`, `adopt`, `release`, and
`repair` run three rules of `eslint-plugin-react-hooks` on each JavaScript or
TypeScript module that NextJsHx owns: `rules-of-hooks`, `exhaustive-deps`, and `purity`. The Haxe
compiler already rejects a misplaced call of a Hook that it knows. The lint is
an independent second check. It also finds a missing dependency, for example a
value that a `useCallback` reads but `deps(...)` does not name.

The application must have these development dependencies, in its own
`node_modules` or in the one of its workspace. `doctor` and `setup` check them:

- `eslint` 9 or 10. ESLint 10 needs Node.js 20.19 or newer. With an older
  Node.js, use ESLint 9.
- `@typescript-eslint/parser` 8.
- `eslint-plugin-react-hooks` 7.

```sh
npm install --save-dev eslint@10 @typescript-eslint/parser@8 eslint-plugin-react-hooks@7
```

A finding, a missing package, or a module that ESLint cannot read stops the
command with `NXHX-CLI-REACT-0017`. Each finding names the generated line, the
rule, and the Haxe module to fix, when that file is in a source root of the
application. NextJsHx does not know the Haxe line.
`generate` and `build` put this text in the `actual` field of
`NXHX-TRANSACTION-VALIDATION-0008`.

An ESLint configuration of the application and an `eslint-disable` comment do
not change this check. It does not read TypeScript files that you wrote:
check those with your own ESLint configuration. `generate --no-check` and `dev`
do not run the lint.

React treats each function whose name is `use` and then a capital letter as a
Hook. So the lint also rejects a server helper such as `Db.useTx()` in a loop.
Rename such a function.

React's lint can check a dependency list only when the Hook call holds it. So
the lint rejects a raw `React.useMemo(calculate, list)` that gets its list from
a variable. Write the list in the call, for example `[value]`.

Positive example: in `examples/todoapp-next`, `typecheck` prints
`React Hooks lint: passed`.

Negative control: in `haxe/todoapp/client/MutationHook.hx`, put the `submit`
function in `useCallback(..., deps(send))`, where `final send = mutation.submit`.
The function also uses `operation`, which the list does not name. Haxe and
TypeScript still accept the file, but `typecheck` stops:

```text
src-gen/todoapp/client/MutationHook.tsx:27:5 react-hooks/exhaustive-deps: React Hook useCallback has a missing dependency: 'operation'. Either include it or remove the dependency array. (from haxe/todoapp/client/MutationHook.hx)
```

### `typecheck` examples

Positive example: in `examples/todoapp-next`, after `generate`, add a Haxe
page with `@:next.page("about")`. Then `typecheck` reports
`publication: published`, `create (1)` with `app/about/page.tsx`, and every
other adapter `unchanged`, and passes the checks. A later `generate` reports
every adapter `unchanged`. A text edit in that page gives `update (1)`, and
deleting the page gives `remove (1)`.

Negative control: with the same new page, a hand edit to an owned adapter
stops `typecheck` with `NXHX-OWNERSHIP-MODIFIED-0009`. The edit stays, and no
adapter is created. A native file at the new page's path stops `typecheck`
with `NXHX-OWNERSHIP-UNOWNED-0008`, and the file stays unchanged. While
`nextjshx dev` runs in another terminal, `typecheck` stops with
`NXHX-CLI-DEV-0010`, and the tree that dev serves stays byte for byte.

### Route types from `next dev`

Step 3 checks the files that `tsconfig.json` selects, except the route types
of `next dev` in `.next/dev/types`. `generate`, `build`, and `routes --check`
use the same files.

Next 16 writes route types to two folders. `next typegen` and `next build`
write `.next/types`, and `next dev` writes `.next/dev/types`. Next adds both
folders to the `include` list of `tsconfig.json`, and it adds them again if
you remove one. Both folders declare the same global types, for example
`LayoutProps`. Thus, after one `next dev` run, a plain
`tsc --project tsconfig.json` with `skipLibCheck: false` fails with
duplicate declarations, such as `TS2300: Duplicate identifier 'LayoutProps'`.
`next build` removes `.next/dev/types` from its own TypeScript check, and
NextJsHx does the same.

For the check, NextJsHx writes a temporary project in `.nextjshx/plans/`. The
project extends `tsconfig.json`, so all compiler options, `skipLibCheck`
included, stay yours. It lists the production files, and NextJsHx removes it
after the check. An incremental cache stays where
`tsc --project tsconfig.json` keeps it, for example `tsconfig.tsbuildinfo`.
NextJsHx does not change `tsconfig.json` or delete `.next/dev/types`, so your
editor still sees the current route types while `dev` runs.

The temporary project checks the same program as
`tsc --project tsconfig.json` in these cases too:

- **A custom `distDir`.** With `distDir: "build"` in `next.config`, Next
  writes its route types to `build/types` and `build/dev/types`, and NextJsHx
  skips `build/dev/types`. NextJsHx does not run `next.config`. It finds
  `distDir` in the pair of entries that Next adds to the `include` of
  `tsconfig.json`: `<distDir>/types/**/*.ts` and `<distDir>/dev/types/**/*.ts`.
  Your own folders can have the same shape, for example `lib/types` and
  `lib/dev/types`. So NextJsHx skips `<distDir>/dev/types` only when
  `<distDir>/types/routes.d.ts` starts with the line that Next writes,
  `// This file is generated automatically by Next.js`. `next typegen` writes
  that file just before the check. Otherwise `tsc` checks the folder as your
  code. Without a confirmed pair, for example with
  `experimental.strictRouteTypes`, it skips `.next/dev/types`. `doctor` also
  accepts the pair as Next's route types.
- **Project references.** `extends` does not copy `references`, so the
  temporary project copies the `references` of `tsconfig.json`. `tsc` then
  reads the declaration output of a referenced project, not its source, and a
  reference that is not built fails with `TS6305`, as with plain `tsc`.
  NextJsHx runs `tsc --project`, not `tsc --build`, so it does not build the
  referenced projects. Build them first, for example with
  `tsc --build path/to/lib`.
- **`${configDir}`.** In an option that a project inherits, TypeScript
  replaces `${configDir}` with the folder of the project that `tsc` reads.
  For the temporary project, that is `.nextjshx/plans/`. So the temporary
  project states each option that `${configDir}` changes again, with the
  value that it has for `tsconfig.json`, for example `typeRoots` or `outDir`.
  `paths` is the only limit. If an entry of `paths` starts with
  `${configDir}`, every entry of `paths` must start with it. A relative
  entry would then resolve from `.nextjshx/plans/`, so the check stops with
  `NXHX-CLI-TYPECHECK-0006` and names the keys that have relative entries.

## `routes`

```sh
nextjshx routes [--json] [--check] [--config <path>]
```

`routes` compiles Haxe with `--no-output`, reads a fresh plan, and reports both
Haxe route intents and native `page.*`/`route.*` convention files under the
configured App Router root with:

- explicit `haxe` or `native` origin, source declaration/file, and adapter kind;
- App Router segment path, generated filesystem target, and public pattern;
- topology role (`canonical`, `parallel-view`, or `intercepted-view`), ordered
  slot ancestry, and an interception source-to-target record when present;
- parameter name, segment index, and cardinality (`single`, `catch-all`, or
  `optional-catch-all`);
- current ownership state (`planned`, `owned-current`, `owned-update`,
  `owned-modified`, `owned-missing`, `native`, `native-collision`, or `unsafe`);
- parity status.

The parameter report describes route grammar and cardinality. Haxe domain types
and codecs remain source-level contracts and are not reconstructed from the
schema-v1 adapter plan. Route groups and slots are retained in `segmentPath`
but removed from `publicPattern`, matching their URL behavior:

```text
/catalog/[sku] | native | page | src/app/(shop)/catalog/[sku]/page.tsx | topology=canonical | slots=none | interception=none | params=sku:single | ownership=native | parity=accepted
/photo/[id] | haxe | page | app/@modal/(.)photo/[id]/page.tsx | topology=intercepted-view | slots=modal | interception=(.):/->/photo/[id] | params=id:single | ownership=owned-current | parity=accepted
```

The scanner never claims or rewrites that file. It ignores Next private/hidden
directories and colocated non-convention files. It does not follow symlinks.
The supported native inventory uses Next's default `.js`, `.jsx`, `.ts`, and
`.tsx` route extensions. It understands named route groups, parallel slots,
and all four documented interception markers. Canonical owners must be unique;
parallel/intercepted view identity is unique per slot ancestry, intercepting
source, and canonical target; and every intercepted view must have a canonical
hard-navigation page. A candidate with a different simple extension,
malformed/ambiguous topology, duplicate ownership, an orphan interception, or a
non-final catch-all fails with `NXHX-CLI-ROUTE-0007` instead of inventing a
route:

```text
src/app/@modal/(.)photo/[id]/page.tsx
NXHX-CLI-ROUTE-0007: An intercepted view has no canonical hard-navigation page.
```

Before `generate`, `typecheck`, `routes --check`, `build`, or `dev` publishes
or trusts the future tree, the CLI also requires exactly one real, nonsymlink
`default.js`, `.jsx`, `.ts`, or `.tsx` for every named slot. A reviewed
`@:next.default("path/@slot")` intent satisfies the same check. Missing or
competing Haxe/native defaults fail before stale generated bytes can mask the
problem.

Custom `pageExtensions` remain native and outside this inventory until their
effective executable Next configuration can be obtained without duplicating
it. `--check` first requires the generated tree to be current, then runs Next
type generation and strict application TypeScript. It also writes owner-only
temporary `Route<literal>` assignments for every normalized public pattern,
checks them through a private extending tsconfig, and removes both probe files
in a `finally` cleanup. A route is labeled `accepted` only if those assignments
compile against Next's effective generated augmentation. The CLI does not edit
or parse `.next/types` as a stable API. The default is explicitly
`not-checked`.

`--check` never publishes. On a fresh checkout, which has no ownership
manifest, it stops with `NXHX-CLI-ROUTE-0007` and `manifest:missing`, and
names `generate` (or `adopt --all` for committed adapters). After the checks,
it reads the tree again, as `typecheck` does. If another command changed the
tree during the checks, it fails with `NXHX-CLI-ROUTE-0007` instead of
reporting parity for bytes that are no longer live.

## `boundaries`

```sh
nextjshx boundaries [--json] [--config <path>]
```

`boundaries` compiles a fresh path-sanitized Haxe evidence plan without
emitting implementation output. It reports classified Haxe owners, source
ranges, generated adapters and property contracts, direct typed dependencies,
and known generated boundary references. With a completed build from the
configured Next version, it safely joins exact Client Component adapters to
client-reference manifests, final static chunks, and observed bytes.

Facts are scoped as `haxe-known`, `next-observed`, or `unavailable`; native and
third-party transitive edges are never described as Haxe-complete. JSON uses
relative paths and `projectRoot: "."`. See
[component-boundary reports](clientification-reports.md) for examples, warning
budgets, limitations, and remediation.

## `doctor`

```sh
nextjshx doctor [--json] [--config <path>]
```

`doctor` is read-only apart from creating and removing its unique temporary
plan. It reports stable `NXHX-DOCTOR-*` checks for:

- the Node engine and exact Haxe 4.3.7 compiler;
- genes-ts at the exact release and GitHub commit pinned in `support_matrix.json`, and
  the required `genes.ts` and `genes.ts.no_extension` defines;
- installed Next and React/React DOM at the versions pinned in `support_matrix.json`, and TypeScript 6.0.2;
- the packages of the [React Hooks lint](#react-hooks-lint);
- the configured App Router root, Haxe build, generated root, and package
  scripts;
- effective strict TypeScript and the `.next/types` include;
- exact ownership-manifest bytes and digests;
- active journals, locks, journal temporaries, or residual transaction
  workspaces;
- a fresh canonical adapter plan and residual stale plan artifacts;
- an optional Next source oracle at the exact upstream version and commit that
  `support_matrix.json` pins; and
- the remaining explicitly deferred App Router features.

`pass`, `warn`, `fail`, and `info` are distinct statuses. Any `fail` makes the
command exit nonzero. An unconfigured upstream checkout is informational; a
configured checkout with the wrong identity fails because it is claiming to be
an evidence oracle.

## `build`

```sh
nextjshx build [--json] [--config <path>] [-- <Next build flags>]
```

`build` is the complete production gate. It deliberately calls the real
framework commands instead of emulating Next.js:

1. run the complete doctor and stop on any failing prerequisite. When the
   Haxe code does not compile, the error has the Haxe output with its files
   and lines;
2. inspect the entire configured Haxe generated root, then remove it only when
   it is a dedicated real tree with no symlink, special, shared-writable,
   protected, or authored-looking entry;
3. run normal Haxe generation, require a freshly recreated safe generated
   tree, and transactionally publish the adapter plan;
4. run `next typegen .`, strict no-emit TypeScript, and the
   [React Hooks lint](#react-hooks-lint) inside that transaction;
5. invoke `next build .` with Next's type-error gate enabled;
6. reject output saying type validation was skipped or lacking the pinned
   `Running TypeScript` phase; and
7. compile a new no-output Haxe plan, require every rendered adapter to be
   byte-identical to the verified manifest, and require that manifest to be
   the generation that step 3 published.

The reviewed value-free flags from the pinned Next release pass through unchanged:
`--debug`/`-d`, `--experimental-analyze`, `--experimental-cpu-prof`,
`--experimental-debug-memory-usage`,
`--experimental-next-config-strip-types`, `--no-mangling`, `--profile`, and
one of `--turbo`, `--turbopack`, or `--webpack`. Put them after `--` to make the
boundary explicit. Duplicates, conflicting bundlers, positional arguments, and
unknown flags fail closed against the exact supported Next version.

`--experimental-upload-trace` is intentionally blocked because trace upload can
send sensitive project data away from the build host. Partial/debug-path modes
and `--debug-prerender` (which Next itself marks as not for production) are also
blocked because they cannot prove a complete production build.
Run an exceptional Next invocation explicitly outside this acceptance gate if
you need one; its success is not reported as `nextjshx build` success.

Positive example: `nextjshx build -- --profile --webpack` cleans only
`src-gen/`, publishes an unchanged or updated adapter transaction, passes both
TypeScript gates and Next's full build, and reports the verified manifest
generation digest.

Negative example: without the final fresh-plan verification, a build-time tool
or concurrent source change could leave `.next` based on adapters that no
longer match Haxe intent. Here, a post-build `create`, `update`, or `remove`
classification fails with `NXHX-CLI-BUILD-0009`. Another command that
publishes a different tree during `next build` also fails the build with
`NXHX-CLI-BUILD-0009`, even when that tree matches the changed Haxe source,
because `.next` can mix both trees. A single symlink inside `src-gen/` fails
doctor before cleanup and preserves all sibling bytes.

## `dev`

```sh
nextjshx dev [--config <path>] [-- <Next dev flags>]
```

### What `dev` owns

`dev` combines the shared Genes development session with one ordinary
`next dev` process. Each tool keeps a clear job:

- Genes reads HXML inputs, watches files, runs Haxe, and safely publishes one
  complete generated result.
- NextJsHx checks routes, boundaries, adapter ownership, and the exact Next.js
  files for that result.
- Next.js remains the only owner of App Router compilation, browser updates,
  React Fast Refresh, and framework runtime behavior.

Setup creates a target-free HXML file for the shared session. During each
build, NextJsHx macros return their adapter and boundary plans directly to the
host. These private values are not written as temporary application files.

The session builds each revision in a private directory. NextJsHx checks the
complete candidate before any public file changes. Genes then publishes the
compiler output, Next adapters, and ownership records together. A rejected
revision cannot leave a mixture of old and new generated files.

`nextjshx dev` adds no bundler flag, and `nextjshx build` adds none either.
Next then uses its own default bundler, Turbopack, on every platform. This
matches the [support matrix](compatibility.md#runtime-and-bundler-scope):
Turbopack is the primary bundler, and webpack is a tested compatibility
bundler. To use webpack, pass its flag after `--`, for example
`nextjshx dev -- --webpack` or `nextjshx build -- --webpack`. An explicit
`--turbopack`, `--turbo`, or `--webpack` goes to Next unchanged. Next names
the bundler when it starts, for example
`[next] ▲ Next.js <version> (Turbopack)`.

Before nxhx-s8y.1.55, a bare `nextjshx dev` on macOS used webpack. With an
older Next pin, a Next-only test on macOS found that Turbopack missed an
in-place edit to `app/page.tsx` (nxhx-f34.6.10). With the pinned Next release,
the same kind of test saw each of 60 edits to a page, an imported module, and a
generated module, both in place and by atomic rename, and `npm run test:dev`
passed its Haxe edit, failure, and recovery steps under Turbopack on macOS.
The original failure no longer reproduces, even on the older Next pin, and
its cause is unknown, so no Next release is credited with a fix. macOS now
uses the same default as the other platforms. CI runs only on Linux, so run
`npm run test:dev` on macOS for every Next upgrade to catch a return of the
problem; the [Next upgrade steps](compatibility.md#changing-the-nextjs-version)
list it. `npm run test:dev` also starts `nextjshx dev -- --webpack` once and
checks that Next serves a Haxe edit. Webpack has a known
difference for MDX: `@next/mdx` makes webpack check an App Router `page.mdx` as
a Client Component (see
[MDX and portable content](mdx-and-content.md#metadata-for-an-mdx-page)).

The watch list comes from the real HXML and project configuration. It includes
source roots, resources, libraries, package files, the lockfile, `.haxerc`, and
declared `haxe.extraInputs`.

Genes groups quick file changes into one newest build. It never overlaps Haxe
compiles. It also checks the filesystem regularly, so a missed operating-system
notification cannot silently lose an edit.

To see each step and its time, start dev with `NEXTJSHX_DEV_DEBUG=1`. dev
then prints one `[nextjshx] debug` line for each Genes session event, with
the time at which Genes recorded it. Examples are `inputs-changed` when the
watcher sees an edit, `build-started`, `candidate-generated` when Haxe has
finished, and `generation-accepted`. The variable changes nothing else.
On a busy computer, the Haxe build was the slow step in our measurements. On
a 12-core Mac at a load of 6 to 10 runnable processes per core, the watcher
saw each timed edit within 0.6 s, but the new generation came 33 to 80 s
after the edit (nxhx-s8y.1.70). When an edit seems to be lost, these lines
show whether Genes saw it and which step is still running.

The session owns one private Haxe compiler server. Normal source edits reuse
that server. Changes to compiler inputs restart it. If the server fails, Genes
uses a bounded direct compile and can create a new server on a later edit.

`dev` can start from an existing accepted generation. Manifest version 3 lists
every compiler file and every Next adapter with exact hashes. Startup checks
that list again before it hands the files to Genes. Extra, missing, edited, or
linked files are rejected.

When the ownership manifest lists no compiler file, for example after
`clean`, or when the `src-gen/` folder is missing or empty, dev first
publishes the current plan itself; see
[Start after `clean`](#start-after-clean). A `src-gen/` folder that holds only
the staging folder of a stopped Haxe build counts as empty.

After startup, a Haxe syntax or type error keeps the exact last working files
and the same Next process alive. Fixing the source publishes the next complete
result. Tool output uses stable `[haxe]`, `[next]`, and `[nextjshx]` prefixes.

Many editors, and Node's `fs.writeFile`, empty a file before they write its
new bytes. On a busy machine, a build can start between these two steps.
Haxe cannot build an empty file, so dev skips that build and prints a note
such as `[nextjshx] haxe/app/Page.hx is empty, for example while an editor
saves it, so dev skipped this build`. The last working files stay.
The write that finishes the save starts the next build. A file that stays
empty, for example a new empty file, gets the same note at each build, and
the note tells you to write its module or delete the file. Before
nxhx-s8y.1.73, dev reported this moment as the setup error
`NXHX-CLI-SETUP-0016`. Commands that do not watch files, such as `setup` and
`generate`, still refuse an empty Haxe file with `NXHX-CLI-SETUP-0016`, and
the message says that the file is empty. When dev starts while a Haxe file is
empty, it stops with `NXHX-CLI-DEV-0010` and names the file.

Empty means exactly zero bytes, the state that a save leaves. A file that
holds only whitespace, only a byte order mark, or only comments is not
empty. Every command, dev too, refuses it with `NXHX-CLI-SETUP-0016` as a
module with no package declaration.

Reviewed pinned-Next dev flags pass through byte-for-byte only after `--`:
`--turbopack`/`--turbo` or `--webpack`, `-p`/`--port`,
`-H`/`--hostname`, `--inspect`, `--disable-source-maps`,
`--no-server-fast-refresh`, `--experimental-cpu-prof`,
`--experimental-https` and its CA/cert/key values, and
`--experimental-next-config-strip-types`. Duplicate aliases, conflicting
bundlers, positional input, invalid ports, and unknown flags fail closed.
`--experimental-upload-trace` is blocked because Next warns that the trace can
contain sensitive project data.

Pressing Ctrl-C stops the session. The `SIGTERM` and `SIGHUP` system signals do
the same. A Next.js exit also starts cleanup. After a signal, dev exits with
130 for Ctrl-C, 143 for `SIGTERM`, and 129 for `SIGHUP`. This is also true
when the signal comes during the first publication, while its Haxe build
runs, and when the same Ctrl-C stops Next.js before dev sees it. Before
nxhx-s8y.1.136, dev on macOS then exited with 0 if the signal came while dev
was busy, for example while it accepted a generation. The command stops
only the Haxe and Next.js processes that it created.
It never kills unrelated processes by name.

A signal to a whole process group often reaches dev twice. For example, with
`npm run dev`, or with the helper that runs the styled examples, dev gets the
signal from the group and then one more copy from npm or the helper. During
the first 2 seconds after a signal, dev ignores more signals, so it can stop
its session and remove its file `.nextjshx/dev-session.json`. Before
nxhx-s8y.1.41, the copy ended dev at once, and the file stayed behind. A
signal after these 2 seconds ends dev at once, so a second Ctrl-C still
stops a cleanup that does not finish. The file then stays, and the next
command treats it as stale.

`next dev` stays in the process group of `nextjshx dev`. Thus a signal to the
whole group also stops `next dev` and its child processes. Examples are
Ctrl-C in a terminal and a `SIGKILL` from a job runner. When only the
`nextjshx dev` process gets a `SIGKILL`, no cleanup code can run. A small
watchdog process then stops `next dev` and its child processes within a few
seconds. This frees the port. A second watchdog stops the shared Haxe
compiler (`haxe --server-listen`) of the Genes session. Before
nxhx-s8y.1.133, that compiler continued to run for hours. When only
`next dev` dies, for example by the out-of-memory killer or `kill -9` of its
process ID, it cannot stop its server. Then `nextjshx dev` stops the
processes that it last saw below `next dev`, and then it exits.

dev exits as soon as its cleanup is done. Before nxhx-s8y.1.133, a timer of
the pinned genes-ts tooling kept it running for 2 more seconds. Until
nxhx-s8y.1.134, the `nextjshx` command that npm installs still waited for
that timer; only `npm run nextjshx` in this repository exited at once. On macOS,
most of the cleanup time is the step in which the Genes session stops
watching its inputs. The pinned genes-ts tooling watches each folder of the
Haxe class paths separately, and macOS stops these watches one at a time.
On a busy computer, one watch took 75 to 95 milliseconds to stop, so
`examples/todoapp-next`, with 95 folders, needed about 7 seconds. During this
step, dev cannot respond to a signal. Linux stops the watches at once. If a
process manager ends dev with `SIGKILL` during this step, the two watchdogs
stop Next and the Haxe compiler. The next dev treats the files that dev left
as stale.

To find the child processes of `next dev`, `nextjshx dev` reads the process
table. Linux reads `/proc`, so it needs no `ps`. macOS and other Unix systems
run `/bin/ps` or `/usr/bin/ps`, never a `ps` from `PATH`. A process counts as
the same process only when its process group and its start time are the
same. Thus a later process that gets the same process ID is not signalled.
The cleanup has these limits:

- **macOS sandboxes.** macOS does not start the setuid `/bin/ps` in a
  `sandbox-exec` sandbox, for example one in which a tool runs the commands
  of a coding agent. There, NextJsHx uses `pgrep`, which lists the
  processes in the process group of `nextjshx dev`. `pgrep` gives no start
  time, so the process group and the process ID alone identify a process.
  The same is true when `ps` worked first but takes longer than 5 seconds
  later, for example on a busy computer: a process from the `ps` table then
  matches a process from the `pgrep` table when it has the same process ID
  and was in the process group of `nextjshx dev` in both tables. If
  neither `ps` nor `pgrep` can run, the watchdog stops only `next dev`: it
  sends `SIGTERM`, and after 3 seconds `SIGKILL`. It checks only that the
  process ID still runs. Next passes `SIGTERM` to its own server.
- **When `next dev` dies alone.** `nextjshx dev` looks at the child processes
  of `next dev` half a second after each burst of Next's output, for example
  after the line that Next's server prints when it is ready. It can miss a
  process that Next started after its last output. In a sandbox without
  `ps`, it does not look, because `pgrep` needs one run for each process.
- **The Haxe compiler.** The Genes session starts the compiler, so dev
  gets its process ID from the lease file that the session writes when the
  compiler is ready (`.nextjshx/development-session/haxe-server.json`). dev
  starts the compiler's watchdog only when the lease names this dev and the
  compiler's address, and the process table shows the compiler as a child
  of dev. If neither `ps` nor `pgrep` can run, dev starts no watchdog for
  the compiler. dev stops the watchdog when the compiler exits or the
  session stops it. A Haxe build (`haxe --connect`) that runs at that
  moment ends when the compiler stops. A signal to the whole process group,
  such as Ctrl-C or the `SIGKILL` of a job runner, stops all of these
  processes.
- **Windows.** dev starts no watchdog on Windows. When only
  `nextjshx dev` ends without its cleanup there, `next dev` and the Haxe
  compiler continue to run.
- **`setsid`.** A process that leaves the process group, for example with
  `setsid` or as a daemon, does not get a signal to the group. `pgrep` does
  not list it either. With `ps` or `/proc`, `nextjshx dev` still finds it
  while its parent runs.

Positive example: edit a Haxe Server Component, make a syntax error, and fix
it. The page Fast Refreshes after the first edit, remains on byte-identical
last-good generated output during the error, and Fast Refreshes again after
the fix without restarting Next.

Negative example: `haxe --watch & next dev` can overlap compiles or expose a
half-written result. It can also lose a quick edit or leave a child process
running. The shared session prevents those failures and keeps the previous
accepted result until the complete replacement passes.

Maintained styled examples compose the same command with Tailwind's own watcher:

```sh
npm run dev --workspace @nextjshx/showcase-landing
npm run dev --workspace @nextjshx/showcase-blog -- --webpack -p 3100
```

Their small repository helper first rebuilds the internal CLI and stylesheet,
then owns the Tailwind watcher alongside `nextjshx dev`; either exit or a
terminal signal cleans up both owners. Application packages without a style
compiler can keep npm argument forwarding ergonomic by retaining the explicit
boundary in the script itself:

```json
{
  "scripts": {
    "dev": "nextjshx dev --"
  }
}
```

Then `npm run dev -- -p 3100` uses the reviewed platform default. It forwards
the port to Next.js without a second separator. You can also choose a bundler
after that separator. `nextjshx setup` proposes this script only when it can
preserve an existing package script and show the exact change.

### Start after `clean`

After `clean`, the manifest records no compiler file and no adapter, but the
genes-ts output stays in `src-gen/`. A manifest older than version 3 also has
no compiler-file list. In both cases, Genes cannot take over the tree, because
no exact record lists its files. The same is true when someone deletes
`src-gen/` or empties it: the manifest still lists the files, but they are
gone. The Haxe build writes each file into a staging folder in `src-gen/`
first, named `.genes-output-<name>.stage`, and then moves the finished files
into place. A `src-gen/` folder that holds only such a staging folder, which
a stopped build can leave, counts as empty too.

Thus `dev` first publishes the current plan itself, as `typecheck` does. It
runs one Haxe build and the same transaction as `generate --no-check`. The dev
terminal prints `published the current plan first` with the number of
created, updated, and removed adapters. Then the new manifest lists every
compiler file and adapter, and dev hands that tree to Genes as usual.

Before that, dev finishes or rolls back a publication that an earlier command
left incomplete, as `generate` does. When it does, the dev terminal says
`rolled back the interrupted publication` or `finished the interrupted
publication`.

This publication keeps every ownership guard. dev holds its project lease, so
no other command writes in the meantime. A file that NextJsHx does not own at
a planned path stops dev with `NXHX-OWNERSHIP-UNOWNED-0008`. So does a file in
`src-gen/` that the Genes compiler manifest does not list. Then dev writes no
adapter and no manifest, but, as with `typecheck`, its Haxe build has already
rewritten `src-gen/` in place. If this Haxe build fails, dev stops with the
Haxe diagnostic, because no working tree exists yet. Fix the source, then
start dev again. Ctrl-C during this Haxe build stops dev with exit code 130.
The build stops before the publication, so dev writes no adapter and no
manifest, and the next `dev` publishes the plan first again. After `clean`,
this is always true. After you delete `src-gen/`, it is true when the build
stops before it moves its files into place. That move is the last and
shortest step of the build. If Ctrl-C comes during it, `src-gen/` can hold
some of them without the record of the Genes compiler. Then the next `dev`
does not publish first. Run `nextjshx generate` before you start dev again,
and if dev then stops with `NXHX-CLI-DEV-0010`, follow its resolution; see
[Start after another command published](#start-after-another-command-published).

On a fresh checkout without a manifest, dev does not do this. There, the Genes
session runs the first build itself, and dev waits for a source fix after a
Haxe error.

### Start after another command published

The Genes session keeps a record of the last tree that it accepted, in
`.genes/`. When dev starts again, Genes continues from that record. It
refuses a tree that differs from its record, because it cannot tell an
authorized publication from damage. `generate`, `typecheck`, `build`, `clean`,
`adopt`, `release`, and `repair` publish without the Genes session. So, when
you stop dev, edit Haxe, run one of them, and start dev again, the record
no longer fits the tree. The same happens when dev publishes the plan first
after such an edit. The pinned genes-ts tooling has no way yet for NextJsHx to
hand over a tree that another command published.

Then dev stops with `NXHX-CLI-DEV-0010` before it starts Next, and the
subject names the `.genes` folder of the project. Genes changes no generated
file. To continue, stop every `nextjshx dev` for the project, delete the
`.genes` folder, and run `nextjshx dev` again. The folder holds only the
locks and records of the dev session. Without a record, Genes takes over the
tree from the exact list in the ownership manifest, as after a first
`generate`. When the manifest does not list the live tree exactly, for
example after a hand edit in `src-gen/`, the resolution also tells you to run
`nextjshx generate` first. An edit while dev is stopped is safe when you start
dev directly: dev continues from its record and then builds the edit.

dev tells three other causes apart, with the same code:

- No dev session has recorded the tree, and the ownership manifest does not
  list it exactly, for example after `generate` and then a hand edit in
  `src-gen/`. The subject is the ownership manifest, and the resolution tells
  you to run `nextjshx generate` and then `nextjshx dev`. `.genes` holds no
  record to delete.
- No dev session has recorded the tree, so dev gave Genes the exact list
  from the ownership manifest, and the generated files changed after dev
  checked them and before Genes took them over. Another process wrote there
  while dev started, for example a command whose Haxe build was still
  running. The subject is the project folder, and the resolution tells you
  to stop that process, run `nextjshx generate`, and then `nextjshx dev`.
- Genes cannot recover its own state for another reason, for example a
  damaged record or a file that it cannot read. The subject is the `.genes`
  folder, and the resolution tells you to fix the problem that the Genes
  message names, or to delete the `.genes` folder when the message names a
  record or a lock of the dev session.

### Other commands while `dev` runs

While it runs, `dev` is the only writer of the generated tree. Inside dev,
the Genes session writes the tree, with one exception: the first publication
that dev makes before its Genes session starts (see
[Start after `clean`](#start-after-clean)). That publication uses the same
transaction as `generate --no-check`, and only the lease of this dev lets it
write. Before it publishes anything, dev records its process ID, host, and
process start time in `.nextjshx/dev-session.json`. It removes that file
after its session stops. `generate`, `typecheck`, `adopt`, `release`,
`repair`, `clean`, and `build` read the file first. While it names a running process, they stop with
`NXHX-CLI-DEV-0010` before they run Haxe. Their one-shot Haxe build would
rewrite the genes-ts output in place, and their publication would replace the
adapters that dev serves. For example, after dev rejects a candidate and
keeps the last accepted tree, a `typecheck` in another terminal could build
and publish that candidate anyway. Stop `dev` first, then run the command.

Read-only commands, such as `routes`, `boundaries`, `doctor`, and `profile`,
still run. To check types while dev runs, use `nextjshx routes --check`. It
compiles Haxe without output, then runs `next typegen` and strict TypeScript
on the tree that dev published last. If that tree does not match the current
Haxe source, for example because dev rejected your last edit, it refuses with
`NXHX-CLI-ROUTE-0007`. The dev terminal then tells you why dev rejected the
edit. `next typegen` and the running `next dev` write different folders:
`next typegen` writes `.next/types`, and it leaves `.next/dev/types` alone
while `next dev` holds `.next/dev/lock`. But each one writes its own folder
into `next-env.d.ts`. So after `routes --check`, `next-env.d.ts` imports
`.next/types/routes.d.ts` instead of `.next/dev/types/routes.d.ts`.

A writer can start before dev does. Therefore it takes the publication lock,
`.nextjshx/publish.lock`, and reads the file again. If dev started in the
meantime, the writer stops with `NXHX-CLI-DEV-0010` before its Haxe build. In
turn, `dev` does not start while another command holds the publication lock.
A writer takes the lock and then reads the dev file. `dev` writes the dev
file and then reads the lock. Thus the second of the two always sees the
first one and stops. The writer holds the lock from its recovery through its
Haxe build to its publication. So a dev that starts during the Haxe build
stops with `NXHX-CLI-DEV-0010`, and the build cannot rewrite genes-ts files
that a dev session serves. Before nxhx-s8y.1.41, the lock was free during the
build. Start dev again when the other command has finished.

Two writers do not wait for each other either. A second writer that starts
while the first one holds the lock, for example `typecheck` during a long
`generate`, stops at once with `NXHX-TRANSACTION-LOCKED-0001`. Run it again
when the first one has finished. Before nxhx-s8y.1.41, the second writer
first ran its own Haxe build into the same generated folder. NextJsHx sets no
time limit on the Haxe build, because a correct build of a large project can
be slow. A Haxe build that does not stop, for example because a macro loops,
holds the lock until you stop the command, for example with Ctrl+C. Its
process has then exited, so the next writer removes the stale lock and
continues.

A second `dev` for the same project stops with the same code. Two `dev`
processes that start at the same time cannot both claim the project. The
file appears complete, in one step, and only when no file exists: dev writes
its record to a private file and makes a hard link to it. One rename
replaces a stale file, and only one claimant gets to do it: the one that
creates the takeover marker of that exact file,
`.nextjshx/dev-session.<identity>.takeover`. The marker names its process.
If that process crashed before it removed the marker, the next `dev`
removes the marker and continues. A crash between the creation of the
marker and the write of its process leaves an empty marker. An empty marker
names no process, so nothing proves that its dev has stopped, and dev does
not remove it after a time: a live dev that stalls at that point would lose
its marker, and two devs could replace the file at once. So the next `dev`
stops with `NXHX-CLI-DEV-0010`, says that the marker is empty, and names it.
If no other `dev` runs, delete that marker, then start dev again.

Some filesystems have no hard links, for example exFAT and some shared
folders. There, dev creates the file only when no file exists and then
writes its record. A crash between the two steps leaves an empty file. Such
a file is stale when it stays empty while the next `dev` or writer watches
it for 2 seconds. NextJsHx does not use the time of the file, because a
network share sets it with the clock of the server.

Limit, only on such filesystems: a live dev that stalls for more than 2
seconds between the two steps looks crashed, and the next `dev` replaces its
file. The stalled dev then reads its file back, finds the other record, and
stops with `NXHX-CLI-DEV-0010`. One small window stays open: if the stalled
dev writes and reads back its record after the other dev has checked the
file for the last time but before it replaces it, both devs continue. The
genes-ts session lock then lets only one of them start its session, and the
other stops. If the one that stops is the second dev, it removes its record
when it stops, so the dev that runs has no file until it restarts. Without
hard links, no file call puts a complete file in place only when no file
exists, so this window has no small fix there. A lease in the shape of a
folder would close it: dev would write its record into a new folder and
then rename that folder onto the lease path, and that rename fails when a
folder that holds a record is already there.

If a `dev` process is killed, its file stays. A later command on the same
host ignores the file when its process has exited, and the next `dev`
replaces it. The file is also stale when its process ID now belongs to a
different process, because that process has a different start time. In a
container, process IDs start again after a restart, so the new `dev` can even
have the same process ID. A file from another host, a file that is not a
complete record, or a damaged file still blocks, because nothing proves that
its dev process has stopped. If no dev session runs, delete
`.nextjshx/dev-session.json`.

Linux reads the start time from `/proc`; macOS runs `/bin/ps`. In a macOS
sandbox that refuses `ps`, or on a Linux host that hides its boot ID, the file
records no start time. Then a live process with the recorded process ID keeps
the file live, and dev stops with `NXHX-CLI-DEV-0010` until that process exits
or you delete the file.

Limit: the host name stands for one set of process IDs. Two containers or
machines can have the same host name and share the project folder, for
example a container started with `--network host` and its host, or two
machines on one network volume. Then each one reads the other's live file as
stale, because it cannot see the other's processes. The publication lock has
the same limit. Do not run NextJsHx commands for one project in two such
places at the same time.

## Machine-readable output

All finite commands accept `--json`. The long-running `dev` event stream
does not: passing `--json` fails with `NXHX-CLI-USAGE-0001`. Finite-command
success uses one stable envelope:

```json
{
  "ok": true,
  "result": {
    "command": "routes"
  }
}
```

Failures go to standard error, exit nonzero, and preserve the originating
diagnostic rather than flattening it:

```json
{
  "ok": false,
  "error": {
    "code": "NXHX-CLI-ROUTE-0007",
    "message": "routes --check refuses to validate stale or unpublished adapter identity.",
    "subject": "generated adapter tree and ownership manifest",
    "expected": "every planned output and the configured output profile classified unchanged against the verified manifest",
    "actual": "update:src/app/orders/[id]/page.tsx",
    "resolution": "Run nextjshx generate, review the transaction result, then rerun this validation command.",
    "docs": "docs/cli.md"
  }
}
```

An ownership failure from `generate` additionally includes a top-level
`"blocked": ["project/relative/target.tsx"]` array. When `adopt --all` finds
files that it cannot accept, `blocked` names each of them, and the error has
a `mismatches` array with the `code`, `target`, `expected`, `actual`, and
`source` of each file. Successful generation keeps
`result.blocked` as an empty array because publication cannot commit a partial
tree. A successful build JSON result includes its pass-through arguments,
cleaned and freshly generated entry counts, publication result, manifest
generation, and verified-output count, but omits the potentially large raw Next
build log; human output retains that log.

Haxe can print warnings in a build that succeeds, for example for a deprecated
function. The commands that run Haxe write this text to standard error, in
full. `build` compiles more than once, but shows the same warnings only once.
With `--json` the text is in a top-level `haxeOutput` array instead, in the
success envelope and in the failure envelope, so each stream still holds one
JSON document. The field is absent when Haxe printed nothing. `nextjshx dev`
does not show these warnings yet.

CLI-originated diagnostics use `NXHX-CLI-*`; config, ownership, and transaction
failures retain their narrower stable families and documentation links. Raw
Haxe, Next, and TypeScript output is bounded and attached to the actionable
process diagnostic. No command executes through a shell or falls back to a
package-manager script lookup.

Focused evidence is available through:

```sh
npm run test:cli
npm run test:dev
```

The suite covers plan injection rejection, canonical rendering, complete change
reporting, Haxe failure isolation, validation rollback, stale-tree refusal,
blocked native targets, route cardinality and parity, exact upstream identity,
transaction-state diagnosis, the complete production-build order and failure
matrix, safe cleanup, Next flag policy, skipped type checking, post-build drift,
and success/error JSON envelopes.
`test:dev` additionally runs a real Next browser session through valid Haxe
edit, syntax failure, exact last-good retention, recovery, Fast Refresh, and
bounded process cleanup.
