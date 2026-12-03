# DX benchmark

This page records how NextJsHx compares with plain Next.js and TypeScript on
the targets in [the vision](vision.md#what-better-than-typescript-means). Today
it records two targets: D1, less authored code, and
[D4, earlier errors](#d4-earlier-errors). The other targets get their rows
when someone measures them.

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

## D4 earlier errors

### What D4 measures, and why

NextJsHx claims that Haxe finds mistakes earlier than TypeScript does. D4
tests that claim. [The mistake catalogue](dx-mistake-catalogue.md) lists 20
realistic mistakes. The harness puts each mistake into Field Ledger and into
the TypeScript twin, and it records the first tool that rejects it.

[The vision](vision.md#what-better-than-typescript-means) sets the rule:
NextJsHx rejects every mistake no later than the twin does, and at least five
mistakes strictly earlier.

### Stages and bands

Each side runs its stages in order. The harness stops at the first stage that
rejects the mistake.

| Stage | Field Ledger | TypeScript twin |
| --- | --- | --- |
| 1 | `nextjshx generate --no-check`: the Haxe compile and the adapter plan | `next typegen`, `tsc --noEmit`, and the errors and warnings that the Next TypeScript plugin shows in an editor (a scripted `tsserver`) |
| 2 | The React Hooks lint (`rules-of-hooks`, `exhaustive-deps`, `purity`) that `scripts/examples/todoapp-next.mjs` runs on six generated client modules | `eslint . --max-warnings 0` |
| 3 | `nextjshx build`, which runs `next build`; its type check reads the strict `tsconfig.json` (see the notes) | `next build` |
| 4 | `next start`, the mistake's witness scenario, then the shared Playwright spec | the same |
| 5 | Nothing rejects the mistake, but the witness proves that it is live | the same |

Notes on the stages:

- Catalogue ruling 5 makes Field Ledger's stage 2 the repository's own lint of
  the generated Hooks (6 of 10 client modules; nxhx-s8y.6.8 tracks the gap).
- Warnings count, on both sides (catalogue ruling 3).
- Stage 3 does not run the CLI's own strict `tsc`. `nextjshx build` runs its
  strict `tsc` check and its route parity probe only when it publishes changed
  output (`tools/cli/src/publisher.ts`). Stage 1 already published the output,
  so stage 3 finds nothing changed and skips both. The type check inside
  `next build` reads the same strict `tsconfig.json`, which includes every
  generated file. So a type error in the generated TypeScript still fails
  stage 3: M02 and M14 came from that check. The harness does not force the
  CLI check. It would repeat the Haxe compile on every row, only to check the
  same files with the same options. The one extra check would be the route
  parity probe, which type-checks each planned route against Next's typed
  routes. No row that passes stage 3 changes a route.
- At stage 4, a witness problem is a server error, a browser error, or an
  HTTP status of 400 or more that the witness does not expect. The witness
  rejects the mistake only when two runs, each on a fresh server, both see a
  problem and the mistake's defect. So a slow machine cannot fake a
  rejection. Problems without the defect in both runs are recorded, and the
  shared spec decides the cell. If the two runs disagree on the defect, the
  row is invalid, whatever their order. A witness step that fails (a missing element, a timeout)
  rejects nothing. A second failed step makes the row invalid.
- For the same reason, a test of the shared spec fails only when three of its
  attempts fail, on both sides. The repository's own E2E lane runs with no
  retries. But on the loaded measuring host, pointer drags, browser starts,
  and the optimistic-update journey sometimes failed in both apps.
  [The result](#result) names every cell that needed a retry or a second
  witness run.
- An attempt that fails only because the browser did not start does not
  count. These are Playwright's timeout while it sets up its own browser,
  context, or page fixture, and `browser.newContext`, `browserType.launch`, or
  `newPage` errors. A setup timeout of the spec's app-server fixture counts. A failed assertion
  or locator, or a timeout inside the test, counts. The harness gives a test
  up to three extra attempts for these faults, so six in all. If a test
  neither passes nor fails three times in those attempts, the row is invalid,
  never stage 4.
- If the witness's defect check is false after every stage passes, the
  mistake did not take effect. The row is then invalid, not "never".

The stages make three **bands** (catalogue ruling 1): compile (stages 1 to 3),
runtime (stage 4), and never (stage 5). The vision counts `tsc`, ESLint, and
`next build` together as the twin's compile time. So a side rejects a mistake
strictly earlier only when its band is earlier. The fine stage stays in the
record.

Before it measures any mistake, the harness runs both unpatched apps through
every stage, every selected witness, and the full shared spec. If one of them
fails, the run is invalid and measures nothing.

### The mistake folders

Each folder in `benchmarks/dx-mistakes/` holds one mistake:

- `haxe.patch` and `ts.patch`: the mistake as a `git diff` against commit
  `98afdfc`. A patch changes only its own app. It changes no test or lint
  configuration, and it adds no suppression comment. A cast is allowed only in
  M14, where the cast is the mistake.
- `witness.mjs`: a short browser scenario with one defect check that shows
  the mistake is live.
- `meta.json`: the catalogue row, copied unchanged, the catalogue's predicted
  twin stage, and notes on where each patch puts the mistake.

`M12c` is a variant of M12 and is not counted. It coerces the raw form values
to strings, as the twin review asked ("measure coerced and un-coerced").

### Run the harness

You need what the Field Ledger build needs (`npm ci` and
`npx --no-install lix download`), the twin's own packages
(`npm ci` in `benchmarks/field-ledger-ts`), and Chrome or Chromium. Set
`NEXTJSHX_CHROME` if Chrome is not in a standard place.

```sh
npm run benchmark:dx-mistakes                      # every mistake, a Markdown table
npm run benchmark:dx-mistakes -- --only M01,M02    # some mistakes
npm run benchmark:dx-mistakes -- --json            # everything as JSON
npm run benchmark:dx-mistakes -- --logs <folder>   # the output of every command
```

The harness copies both apps to a temporary folder and never changes the
working tree. It builds each app once per mistake, so a full run takes hours.
It exits with 1 when the run or any row is invalid. For each cell, the JSON
report records the number of witness runs (`witnessRuns`). It also records
the spec tests that passed only on a retry or failed every attempt, and each
attempt in which the browser did not start (`retriedTests`).
It is not in any test lane. `npm run test:dx-mistakes` tests its rules, and CI
runs that in the harness job.

### Result

Measured in full on 2026-12-03, with the app files of commit `98afdfc`, Node
20.19.3, and the pinned Next release. The host was heavily loaded
(load average near 40). Both unpatched apps passed every stage, all 21
witnesses, and all 14 spec tests. So the run is valid. Four rows were
measured again after a review, and M03 after the start-fault fix. Neither
re-run changed a cell (see the end of this section). Under catalogue ruling
7, this run is the baseline, not a counting run: the run that counts for the
bet gate is named in its Beads task before it starts.

Each cell shows the fine stage, the band, and, for the compile band, the tool
that rejected the mistake.

| Id | Mistake | Field Ledger | TypeScript twin | Catalogue's twin prediction | Field Ledger is |
| --- | --- | --- | --- | --- | --- |
| M01 | Renamed dynamic segment, page still reads `id` | 1 compile (Haxe) | 1 compile (`tsc`) | 1 | tie |
| M02 | Hand-typed detail link with a wrong path | 3 compile (`next build` type check) | 1 compile (`tsc`) | 1 | tie |
| M03 | `notFound()` inside a `try/catch` with a fallback | 4 runtime | 4 runtime | 4 | tie |
| M04 | Client Component imports a helper that imports the file store | 3 compile (`next build`, a Turbopack crash) | 3 compile (`next build`) | 3 | tie |
| M05 | Client directive removed from a component with state | 1 compile (Haxe) | 3 compile (`next build`) | 3 | tie |
| M06 | Inline function prop from a Server to a Client Component | 1 compile (Haxe) | 1 compile (Next plugin) | 4 | tie |
| M07 | `navigator.onLine` read during render | 4 runtime | 4 runtime | 4 | tie |
| M08 | Early return before the Hook calls | 1 compile (Haxe) | 2 compile (ESLint) | 2 | tie |
| M09 | Missing dependency in a dependency list | 2 compile (Hooks lint) | 2 compile (ESLint) | 2 | tie |
| M10 | `(text) => void` setter passed as a DOM `onChange` | 1 compile (Haxe) | 1 compile (`tsc`) | 1 | tie |
| M11 | `XAxis type="numeric"`, outside the closed union | 1 compile (Haxe) | 1 compile (`tsc`) | 1 | tie |
| M12 | Raw `FormData` id passed to the store without validation | 1 compile (Haxe) | 1 compile (`tsc`) | 1 | tie |
| M13 | User text rendered with `dangerouslySetInnerHTML` | 5 never | 5 never | 5 | tie |
| M14 | Persisted field type-asserted, not parsed | 3 compile (`next build` type check) | 5 never | 5 | **earlier** |
| M15 | Misspelled class name (`is-eror`) | 5 never | 5 never | 5 | tie |
| M16 | Narrow-screen override of a wide grid left out | 5 never | 5 never | 4 | tie |
| M17 | Misspelled environment variable where it is declared | 1 compile (Haxe) | 4 runtime | 4 | **earlier** |
| M18 | Misspelled static asset path | 4 runtime | 3 compile (`next build`) | 3 | **later** |
| M19 | Rejection handler of the Server Action call removed | 4 runtime | 4 runtime | 4 | tie |
| M20 | Retry makes a new idempotency key | 4 runtime | 4 runtime | 4 | tie |
| M12c | M12 with the raw values coerced to strings (not counted) | 1 compile (Haxe) | 4 runtime | 4 (M12's note) | earlier |

**The D4 rule is not met.** Catalogue ruling 5 asks for two results until
`nextjshx` itself ships the Hooks lint (nxhx-s8y.6.8), and the conclusion uses
the second:

- With the repository's lint of the generated Hooks: Field Ledger rejects 2
  mistakes strictly earlier (M14 and M17), 17 in the same band, and 1 later
  (M18).
- Without that lint, which a user's app does not get today: M09's Field Ledger
  cell counts as stage 5, so Field Ledger rejects 2 earlier, 16 in the same
  band, and 2 later (M18 and M09).

The rule needs no later row and at least five earlier rows.

What decided the rows that are not plain ties:

- **M18, later.** Field Ledger links its stylesheet with a plain string in
  `app/RootLayout.hx`. Nothing checks the string, so the first signal is the
  browser's `404 /style.css`. The twin imports its CSS file, so `next build`
  fails with `Module not found: Can't resolve './leger.css'`.
- **M17, earlier.** Haxe reports the misspelled field where it is used:
  `NodeProcessEnvironment has no field NEXTJSHX_TODO_RUN_ID (Suggestion:
  NEXTJSHX_TODO_RUNID)`. In the twin the variable reads as undefined, the app
  reads the wrong state file, and the shared spec fails.
- **M14, earlier, through generated code (catalogue ruling 4).** The Haxe
  `cast` compiles, but it adds no TypeScript assertion to the output. So the
  strict type check in `next build` rejects the generated `TodoStore.tsx`:
  `Type 'string' is not assignable to type '"P0" | "P1" | "P2"'`. The twin's
  `as` compiles, and its API returns the stored `P7` row without an error.
- **M04, a tie, but the Field Ledger build crashed.** The Haxe helper
  `cache/TodoCacheTag.hx` is not marked as server or client code, and the
  boundary audit skips such modules (`nxhx-s8y.3.14`). So the mistake reaches
  `next build`, where Turbopack fails with an internal error, not a boundary
  error: `Error [TurbopackInternalError]: Failed to write app endpoint
  /page`, caused by `the chunking context (unknown) does not support external
  modules (request: node:fs)`. The twin's `next build` reports seven boundary
  errors, among them `'server-only' cannot be imported from a Client
  Component module`. Both are stage 3, so the row is a tie by the rule, but
  only the twin's error names the mistake.
- **M05 and M08** are ties by band, but the fine stages differ. Haxe rejects
  both at stage 1 (`[NXHX-CLIENT-REF-0006]` and `[NXHX-REACT-HOOK-0002]`). The
  twin rejects them in `next build` and in ESLint.
- **M02** is the reverse. The twin's typed routes reject the link in `tsc`.
  The Haxe link is a plain string, and the error comes only from the type
  check of the generated TypeScript inside `next build`.
- **M06.** The catalogue predicted stage 4 for the twin. The Next TypeScript
  plugin warns at stage 1 (`TS71007: Props must be serializable`), and
  warnings count (rulings 2 and 3).
- **M16.** The catalogue predicted stage 4. The shared spec's overflow check
  did not fail on either side, but each witness saw more than one grid column
  at 390px. So both sides are "never".
- **M12c, not counted.** Field Ledger's store takes a `TodoMutationId`, so a
  coerced `String` still fails to compile. The twin's store takes a `string`,
  and the shared spec fails at runtime.

Cells that needed a spec retry or a second witness run. The measured run's
report did not record these, so they come from its full logs. A spec test is
named by its line in `tests/e2e/todoapp-next.spec.mjs`. The measured run
counted every failed attempt, including an attempt in which the browser did
not start.

- **Passed only on a retry, so the cell stayed "never":** M13 twin (line 343,
  where a browser context did not start, and line 914), M15 twin (line 427,
  the reorder status after a pointer drag), and M16 Field Ledger (line 914).
  The failed attempts at line 914 saw the optimistic rows in the wrong order.
  None of these failures comes from the mistake.
- **Failed all three attempts, which decided the cell at stage 4.** These
  failures come from the mistakes, not from timing or the browser. Each
  counted attempt failed at the same check:
  - M03 on both sides, line 343: `#todo-not-found` is not visible
    (line 375). The `try/catch` renders its fallback, not the not-found view.
    In Field Ledger, retry #1 was not a third failure of this check. It was a
    browser start fault: Playwright timed out while it set up the browser
    context. The current rule does not count that attempt, so M03 was
    measured again (see below).
  - M17 twin, line 343: the row "Runtime state won the read" is missing,
    because the app read the wrong state file. So the click on its detail
    link has no target, and the loading view `#todo-loading` never appears
    (line 361).
  - M19 twin, line 914: the create status never gets the
    `transport-failure` phase (line 935).
  - M20 on both sides, line 914: after "Retry safely", the retried note
    resolves to 2 rows, not 1 (line 951). The retry made a second record.
  - M12c twin, line 845: the toggle status of the malformed row reads "The
    record no longer exists.", not "The status request was rejected"
    (line 870).
- **Decided by a second witness run:** M07 on both sides, M18 Field Ledger,
  and M19 Field Ledger. Both runs saw the same problem. The run logged only
  the second run's defect check, which was true. The re-run below applied
  the current rule, which needs the defect on both runs, and it confirmed
  all four cells.
- In the measured run, the unpatched apps needed no retry and no second
  witness run.

After the review, M04, M07, M18, and M19 were measured again on 2026-12-03
with the fixed runner and the same app files. Both baselines were valid, and
every cell kept its stage and band, so the table did not change. M04's Field
Ledger cell now reports the Turbopack crash. M07 on both sides, M18 Field
Ledger, and M19 Field Ledger each needed two witness runs, and both runs saw
the problem and the defect. The M19 twin again failed line 914 on all three
attempts. The twin's unpatched app passed line 343 only on a retry. No
witness step failed, and no row was invalid.

That twin baseline passed line 343 only on its third attempt. Its first two
attempts were browser start faults. The rule at that time counted them as
failures, so a third fault would have failed the baseline. In a mistake row,
it would have recorded stage 4. The harness now does not count such attempts
(see the notes on the stages). The fix changes a decision only for a test
that failed all three attempts with a start fault among them. A pass after a
start fault, as at line 343 of the M13 twin, is a pass under both rules.
Only M03 Field Ledger had such a test. So M03 was measured again on
2026-12-03 with the fixed runner and the same app files. Both baselines
passed all 14 spec tests on their first attempt. On both sides, all six
attempts of line 343 failed at `#todo-not-found`, with no start fault. So
both cells stay at stage 4, and the row stays a tie.

Injection notes:

- Every injection site in the catalogue still exists. No path was changed.
- The twin sites of M09, M10, M17, and M19 follow the twin-review notes in
  the catalogue, because the twin has no exact counterpart. `meta.json` names
  each site.
- In Field Ledger, M09's missing dependency cannot show at runtime. The
  callback also depends on a function that changes on every render, so it is
  rebuilt each time. Its witness therefore checks nothing on that side. The
  Hooks lint rejected the mistake at stage 2, so the row is still measured.
- The measured run's report took an experiment line of `next build`
  (`⨯ agentUpgrade`) as the first diagnostic of the three Field Ledger build
  rows (M02, M04, M14). The diagnostics above come from the run's full logs.
  A first fix repaired M02 and M14, but M04's report then showed the build's
  banner line. The extraction now also takes `Error [Name]:` lines and adds
  the first `Caused by` reason, so the report shows M04's crash. The stages
  and the stop logic did not change.
