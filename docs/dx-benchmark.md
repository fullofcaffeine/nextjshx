# DX benchmark

This page records how NextJsHx compares with plain Next.js and TypeScript on
the targets in [the vision](vision.md#what-better-than-typescript-means). Today
it records one target: D1, less authored code. The other targets get their
rows when someone measures them.

## What D1 measures, and why

NextJsHx claims that Haxe needs less code than TypeScript for the same Next.js
app. D1 tests that claim with numbers.

We compare two apps that do the same thing:

- **Field Ledger in Haxe**: `examples/todoapp-next`, plus the shared UI
  primitives that it uses from `examples/showcase-ui`.
- **The TypeScript twin**: `benchmarks/field-ledger-ts`. A separate agent wrote
  it as a strong Next.js team would. Both apps pass the same browser tests.

We count **tokens**, not lines. A token is one word or symbol of code, such as
`const`, `todo`, `=`, or `"done"`. Line counts depend on formatting. Token
counts depend much less on it.

## The counting rules

The script uses the same rules on both sides:

- Comments and whitespace are not tokens. This includes JSDoc comments.
- **TypeScript, TSX, and `.mjs` files**: each leaf token of the TypeScript
  parser counts once. The parser is the repository's locked `typescript`
  package.
- **Haxe files**: a string, regex, number, name, keyword, or operator counts
  once. The metadata mark `@:` counts once.
- **Interpolated Haxe strings** count like TypeScript template literals.
  `'Hi $name'` counts 3: the string, the name, and one template piece.
  `'${a + b}'` counts 5: the string, the three expression tokens, and one piece.
- **HXX markup** counts like JSX: `<`, the tag name, each attribute name, `=`,
  each value, the braces, `/`, and `>`. A run of text counts once. Text that is
  only whitespace does not count.
- **CSS**: each name, number with its unit, string, color hash, and punctuation
  mark counts once.
- **CSS in a Haxe string table**: Field Ledger keeps its stylesheet in strings
  in `TodoStyles.hx`. Each of those strings counts as CSS. The code around the
  strings counts as Haxe. So the table is neither free nor counted as one token
  per string.
- **JSON**: strings, numbers, `true`, `false`, `null`, and punctuation.
- A **line** counts when some token is on it. Comment lines and blank lines do
  not count.
- An **import** is one import statement: a TypeScript `import` declaration, or
  a Haxe `import` or `using` line. Dynamic `import()` calls do not count.

## The area map

[`benchmarks/dx-areas.json`](../benchmarks/dx-areas.json) puts each file in one
area. The script lists the files of each app with Git, so ignored and
generated files never count. Then it applies the map:

1. If a file matches an exclusion, it does not count. Each exclusion has a
   reason.
2. Otherwise the first matching rule gives the file its area.
3. If nothing matches, the run fails and names the file.
4. If a pattern matches no file, the run also fails. A renamed or deleted file
   cannot silently drop out.

Patterns use the path syntax of `config/test-lanes.json`: `*` stays inside one
folder, and `**` crosses folders. Code rules name folders, so a new file in an
existing code folder gets its area by itself. Config and style files are named
one by one. So a new top-level file, such as `proxy.ts`, fails the run until
someone gives it an area. It cannot slip into config, outside Code.

| Area | What it holds | Field Ledger in Haxe | TypeScript twin |
| --- | --- | --- | --- |
| 1 | Routes, pages, cached reads | `app/`, `cache/` | `app/` pages, `lib/todos/queries.ts` |
| 2 | Server Actions and result states | `actions/`, `mutations/TodoMutationState.hx` | `lib/todos/actions.ts`, `lib/safe-action.ts` |
| 3 | Domain types, codecs, validation | `input/`, `domain/`, `mutations/TodoMutationId.hx` | `lib/todos/schema.ts` |
| 4 | Persistence store | `persistence/` | `lib/todos/store.ts` |
| 5 | Client components and Hooks | `client/` | `components/`, `lib/mutation-feedback.ts`, `lib/todos/lens.ts` |
| 6 | API Route Handler | `routes/` | `app/api/` |
| 7a | App-owned externs and bindings | `persistence/NodeFiles.hx`, `persistence/NodeProcess.hx`, the Haxe UI bindings | none |
| 7b | shadcn primitives | `showcase-ui/src/components/ui/`, `showcase-ui/src/lib/` | `components/ui/`, `lib/utils.ts` |
| 8 | Styles | `ui/TodoStyles.hx`, `examples/todoapp-next/styles/*.css`, `showcase-ui/src/styles/*.css` | `app/**/*.css` |
| 9 | Config | in `examples/todoapp-next/`: `next.config.mjs`, `nextjshx.config.json`, `package.json`, `tsconfig.json`, `app/environment.d.ts`; in `showcase-ui/`: `components.json`, `package.json` | `next.config.ts`, `package.json`, `tsconfig.json`, `eslint.config.mjs`, `postcss.config.mjs`, `components.json` |

Short Haxe paths are under `examples/todoapp-next/haxe/todoapp/`, and
`showcase-ui` means `examples/showcase-ui`. Twin paths are under
`benchmarks/field-ledger-ts/`.

The groups that D1 uses:

- **Code** is areas 1 to 7b. This is the D1 "overall" value.
- **Boundary** is areas 2, 3, and 6: Server Actions, codecs and validation, and
  Route Handlers.
- **Feature areas** are areas 1 to 6, one by one.
- **All** adds styles and config. It is for context only.

These files do not count, on either side:

- READMEs, `.gitignore`, `.gitkeep`, and the npm lockfile.
- The icon and the seed data. Both apps have the same files.
- The twin's `playwright.config.mjs`. It only points the shared browser tests
  at the twin. Tests do not count.
- `showcase-ui/tsconfig.json`. It type-checks the shared UI workspace on its
  own. The twin type-checks its primitives with its one `tsconfig.json`, and
  the Haxe app's `tsconfig.json` counts.
- Shared UI primitives that Field Ledger does not use (Icons, Separator, Sheet,
  Slot). A test fails when a counted code file uses one of them. Then move that
  file into an area.

`showcase-ui/package.json` counts in area 9. It holds the cmdk, Radix, and cva
dependencies that the twin's counted `package.json` also holds.

**The cmd-K shortcut and focus restore count on both sides.** In Haxe, this
code is in the shared `showcase-ui/src/components/ui/command.tsx`, so it counts
in area 7b. In the twin, it is in `components/command-desk.tsx`, so it counts in
area 5. The code total is fair, but the split favours Haxe on the area 5
target. The twin's area 5 holds 134 to 153 tokens of this code: the shortcut
listener (90), the focus-return ref and restore (44), and the focus-target
branch and Hook imports (19). That is about 2 percent of the twin's area 5.
Without that code, the area 5 ratio would be 1.50, not 1.47. Area 7b is harder
for Haxe by the same code: most of the 315-token gap between the two
`command.tsx` files is this code.

## Reproduce the numbers

You need Node.js, Git, and the root dependencies. You do not need Haxe or a
Next build.

```sh
npm ci
npm run benchmark:dx-tokens                # the area table
npm run benchmark:dx-tokens -- --files     # also each file and each exclusion
npm run benchmark:dx-tokens -- --json      # everything as JSON
```

The output is the same on every run for the same files. The script also counts
untracked files that Git does not ignore, so measure a clean tree.

`npm run test:dx-tokens` tests the counting rules and the area map. CI runs it
in the harness job.

## Baseline

Measured with the pinned Next release on the app files of commit `4b92a69`.
Later commits up to this page do not change the apps. "Ratio" is Haxe tokens
divided by twin tokens. Lower is better for Haxe.

| Area | Haxe tokens | Twin tokens | Ratio | D1 target | Haxe lines | Twin lines | Haxe imports | Twin imports |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| 1 Routes, pages, cached reads | 1,903 | 1,199 | 1.59 | at most 1.00 | 244 | 201 | 61 | 25 |
| 2 Server Actions and result states | 1,127 | 436 | 2.58 | at most 1.00 | 183 | 64 | 20 | 8 |
| 3 Domain types, codecs, validation | 1,258 | 355 | 3.54 | at most 1.00 | 153 | 49 | 15 | 1 |
| 4 Persistence store | 2,189 | 1,299 | 1.69 | at most 1.00 | 281 | 127 | 10 | 5 |
| 5 Client components and Hooks | 10,658 | 7,239 | 1.47 | at most 1.00 | 1,230 | 1,156 | 134 | 58 |
| 6 API Route Handler | 739 | 483 | 1.53 | at most 1.00 | 108 | 56 | 18 | 6 |
| 7a App-owned externs and bindings | 1,683 | 0 | - | counts in Code | 303 | 0 | 16 | 0 |
| 7b shadcn primitives | 1,838 | 1,411 | 1.30 | counts in Code | 405 | 311 | 20 | 20 |
| 8 Styles (CSS) | 8,143 | 7,896 | 1.03 | none | 258 | 250 | 0 | 0 |
| 9 Config | 577 | 434 | 1.33 | none | 182 | 108 | 1 | 4 |
| **Code: areas 1 to 7b** | **21,395** | **12,422** | **1.72** | **at most 0.90** | 2,907 | 1,964 | 294 | 123 |
| **Boundary: areas 2, 3, 6** | **3,124** | **1,274** | **2.45** | **at most 0.75** | 444 | 169 | 53 | 15 |
| All: areas 1 to 9 | 30,115 | 20,752 | 1.45 | none | 3,347 | 2,322 | 295 | 127 |

The file with the most imports is `client/SortableTodoList.hx` in Haxe (38)
and `components/todo-workbench.tsx` in the twin (15).

**No D1 target is met today.** Field Ledger in Haxe needs 1.72 times the
twin's code tokens. This is the starting point before the M2 work. D2 (fewer
imports) has its own review. The import columns are only its raw data.

### How this differs from the first measurement

The design review measured Field Ledger on 2026-12-02 with a scratch script:
code 21,396 against 12,451 (1.72), all areas 1.43. This script keeps that
script's token rules, with two fixes:

- **JSDoc comments no longer count.** The TypeScript parser attaches `/** */`
  comments to declarations, and the old script counted them as tokens. This
  removed 29 tokens from the twin's code, 1 from the Haxe side's `command.tsx`,
  and 9 from the Haxe `next.config.mjs`.
- **The code around the CSS string table counts.** The old script read only
  the table's string lines and dropped the rest of `TodoStyles.hx`: the
  function, the 216 commas between strings, and `.join`. That added 238 tokens
  to Haxe styles. Code areas do not change.

The area map also changed one file:

- **The shared UI `package.json` counts.** The old script left it out. It adds
  151 tokens to Haxe config. So the config ratio is 1.33, not 0.98.

Two columns changed meaning:

- **Imports in the Code row now include area 7b.** The old script left the
  shadcn primitives out of its import total, so 274 against 103 became 294
  against 123. The import count of each application file is unchanged.
- **Lines are now authored lines**: lines that a token covers. The old script
  counted every line, comments and blank lines included.

Also, the Haxe `next.config.mjs` gained `agentUpgrade: false` (4 tokens) after
the first measurement. The twin's second review round did not change any count:
with the old rules, every twin file gives the same number as on 2026-12-02. So
the first measurement already counted the same twin files.

The same review also sketched Field Ledger rewritten in proposed idioms and
projected 0.89. That is a design projection from 2026-12-02, not a
measurement. This script does not count the sketch.

## The D1 targets

[The vision](vision.md#what-better-than-typescript-means) states D1 like this:

- Authored code tokens are at most 0.90 times the twin's overall.
- They are at most 0.75 times the twin's in the boundary areas: Server
  Actions, codecs and validation, and Route Handlers.
- They are at most 1.00 times the twin's in every feature area.
- Application-owned externs and bindings count, unless CI regenerates them
  byte-identically from `.d.ts` files.
- CSS counts as CSS on both sides.
- Framework code counts as free only where the twin's counterpart is a
  published npm package.

The bet gate in the vision uses softer limits: at most 1.2 times overall, and
at most 0.80 times in the boundary areas.

Before any NextJsHx feature is measured, the freeze task records hashes of the
twin, this script, and the area map. After that, a change needs design-reviewer
sign-off.
