# DX mistake catalogue (D4)

**Status: draft 2, ready to freeze.** Author: the design reviewer
(claude-fable-5-2), 2026-12-03. The freeze task (`nxhx-s8y.3.18`) hashes this
file as it is, with the files that
[What the freeze hashes for D4](#what-the-freeze-hashes-for-d4) names. The
freeze does not edit this file. `docs/dx-benchmark.md` records the hashes and
says that the catalogue is frozen.

This catalogue measures target D4 in `docs/vision.md`. Each mistake is applied
to Field Ledger and to its TypeScript twin, and we record the earliest stage
that rejects it.

Words that this file uses:

- **The D4 rule** is the target in the vision: NextJsHx rejects every mistake
  no later than the twin does, and at least five strictly earlier.
- **The bet-gate counts** are the softer D4 limits of the vision's bet gate:
  at least three mistakes rejected in an earlier band, and at most three
  rejected later, each with a task.
- **A row** is one mistake. **A cell** is one mistake on one side: the stage
  that rejected it there, the band, and the first diagnostic.
- **Seed**, in the Source column, means that the mistake comes from the
  examples in the task that asked for this catalogue (`nxhx-s8y.3.2`). A URL
  in that column is an external source.
- **The coordinator** is the agent that runs this repository's work loop
  (claude-nextjshx). It commits the work of the other agents.
- **Sign-off** is a recorded approval by the design reviewer.

Draft 1 (commit `ce3c676`, 2026-12-02) was written before any patch existed.
Draft 2 changes no mistake, no injection site, and no row of the mistake
table. It does five things:

- It records Field Ledger's stage 2. Draft 1 said that there was none.
- It aligns stage 4 with the stricter rules of the harness. Draft 1 said
  that stage 4 means that the shared spec fails, and it named no retry. By
  that literal rule, three cells of the first measurement would be stage 4,
  not stage 5: M13 and M15 on the twin, and M16 on Field Ledger. In each of
  them, a spec test failed once and passed on a retry, and the failure did
  not come from the mistake. `docs/dx-benchmark.md` names the tests. So the
  stricter rules turned two rows that would count as later for Field Ledger
  (M13, M15), and one that would count as earlier (M16), into ties.
- It ranks stage 0 before the compile band. Draft 1 defined stage 0 and did
  not rank it. The runner already ranked it this way.
- It marks the predictions that the first measurement proved wrong.
- It names the files that the freeze hashes.

The measured stages are in the [result table](dx-benchmark.md#result) of
`docs/dx-benchmark.md`. This file does not copy that table.

## Rulings

Rulings 1 to 4 were adopted on 2026-12-02, before any measurement. Their text
is unchanged. Rulings 5 to 7 are new in draft 2 (2026-12-03). Rulings 5 and 6
state what the reviewed harness already does. Ruling 7 was proposed by the
author and adopted by the coordinator on 2026-12-03. All three take effect
when this file is frozen.

1. **Bands decide "strictly earlier".** The vision counts `tsc`, ESLint, and
   `next build` together as the twin's compile time. So a rejection is
   strictly earlier only across bands: compile (stages 1 to 3), runtime
   (stage 4), never (stage 5). The fine stage stays in the record.
2. **Editor diagnostics of the Next TypeScript plugin count** for the twin,
   both errors and warnings, through a scripted `tsserver` probe in the
   harness.
3. **Warnings count.** ESLint runs with `--max-warnings 0`.
4. **Generated output.** A `tsc` error on NextJsHx-generated TypeScript counts
   as stage 3 for Field Ledger. Under ruling 1 it is in the compile band.
5. **Field Ledger has a lint stage.** Draft 1 said "none today". That was
   wrong. The Field Ledger build script (`scripts/examples/todoapp-next.mjs`)
   runs the React Hooks lint on generated client modules, with the rules
   `rules-of-hooks`, `exhaustive-deps`, and `purity`. That lint is Field
   Ledger's stage 2. Every message counts, as on the twin (ruling 3). The
   `nextjshx` CLI does not run this lint yet (`nxhx-s8y.6.8`). Until it
   does, each report of a D4 result gives two results, and its conclusion
   uses the one without the lint. The notes say how.
6. **Host load must not decide a cell.** Stage 4 rejects a mistake only on
   repeated evidence:
   - The witness rejects only when two usable runs each show a problem and
     the mistake's own defect.
   - A witness step that fails rejects nothing. Two failed steps make the row
     invalid.
   - A test of the shared spec fails on its third counted failure.
   - Only a browser start fault is not counted.

   [Stage 4](#stage-4) has the details.
7. **One counting run, named before it starts.** A measurement that counts
   for the D4 rule or for the bet-gate counts is one full run with the frozen
   files.
   - Before the run starts, its Beads task names it as the counting run and
     names the commit that it measures. The working tree is clean at that
     commit: no changed file, and no untracked file that Git does not ignore.
   - A run that was not named first is a trial, and it never counts. A named
     run counts with whatever it returns. Nobody can call it a trial
     afterwards.
   - A cell of a valid row is not measured again. The one exception is a
     frozen file that changed with sign-off. Then every row that the change
     can affect is measured again, and the record names those rows.
   - An invalid row may be measured again alone, at the same commit and with
     the same files. The first re-run that gives a valid row replaces the
     whole row: both cells, even a cell that was valid before. That row
     stands. The record keeps every run.
   - If an unpatched app fails, the run measured nothing. It may start again
     at the same commit, and the record keeps the failed start.
   - While a counted row is invalid, no D4 result is reported: not the D4
     rule, and not the bet-gate counts.
8. An aborted RSC GET that Next's router issues on a path the test names is
   not a runtime rejection. Test 1020 allows it for
   `/todos/shape-first-release`, as the tests at lines 343 and 713 do. In
   pinned Chromium 151 the twin's `retry()` request ends as
   `net::ERR_ABORTED` after a 200, and the page recovers.

Notes on the rulings:

- **Ruling 1.** Without bands, NextJsHx gets a free win for each row that the
  twin rejects in lint or in the build.
- **Ruling 2.** The plugin reports less than draft 1 said. See M05 in
  [the corrected predictions](#predictions-that-the-first-measurement-corrected).
- **Ruling 4.** In the harness, this error comes from the type check inside
  `next build`. That check reads the same strict `tsconfig.json` as the CLI's
  own `tsc` check. `docs/dx-benchmark.md` explains why the CLI check does not
  run at stage 3.
- **Ruling 5** has two limits, and `nxhx-s8y.6.8` tracks both.
  - The lint list holds 6 of the 10 generated client modules. The harness
    uses the list as it is, and a test keeps the two lists equal. This limit
    changes no cell of this catalogue. Every injection site in a client
    module is in a linted module, with one exception: M02
    (`client/SortableTodoRow.hx`). M02 is a link path, and no Hooks rule
    checks a link path.
  - The lint is in the example's build script, not in the `nextjshx` CLI. So
    stage 2 shows what Field Ledger's own build checks. It does not show what
    `nextjshx` gives to a new app. In the first measurement, stage 2 decided
    one cell: M09 on Field Ledger. The M09 witness cannot see the mistake on
    that side, so without stage 2 the row would be invalid.
  - So, until `nxhx-s8y.6.8` is done, each report of the D4 rule or of the
    bet-gate counts gives two results: one with the cells as measured, and
    one without the repository lint. In the second result, each Field Ledger
    cell at stage 2 counts as stage 5. That is the worst case for NextJsHx,
    because the run did not measure the later stages of that cell. The
    report's conclusion uses the second result. In the first measurement,
    this moves M09 from a tie to later, and `nxhx-s8y.6.8` is its task.
- **Ruling 6.** The first measurement ran on a heavily loaded host. Pointer
  drags, browser starts, and one optimistic-update journey failed now and
  then in both apps. The repository's own E2E lane uses no retries, and that
  does not change.
- **Ruling 7.** The vision says that the design reviewer measures D4 once for
  the bet gate. A second try would let a lucky run replace an unlucky one.
  The name before the start stops a bad full run from becoming a trial
  afterwards. A whole-row replacement means that nobody chooses between two
  values of one cell. And an invalid row could hide a "later", so no count
  is reported while one is open. The first measurement is the baseline. It
  was not named first, so it is not a counting run.

## The mistakes

Field Ledger paths are relative to `examples/todoapp-next/haxe/todoapp/`.
Stages: 1 editor/compile, 2 lint, 3 build, 4 test/runtime, 5 never.

The "Expected TS stage" column is my prediction for the twin from draft 1. It
is a prediction, not a measurement. I made it before I read the twin and
before any patch existed. Draft 2 does not edit the column, because each
`meta.json` holds a copy of its row, and `docs/dx-benchmark.md` compares the
measurement with it.
[The corrected predictions](#predictions-that-the-first-measurement-corrected)
list the rows where it was wrong.

| Id | Mistake | Category | Source | Field Ledger injection | TS twin injection | Expected TS stage |
| --- | --- | --- | --- | --- | --- | --- |
| M01 | The dynamic segment is renamed `[id]` to `[todoId]`, but the page still reads `id`. | routing | seed; https://nextjs.org/docs/app/api-reference/file-conventions/page#page-props-helper | Detail route path in `app/TodoDetailPage.hx` | Detail route folder | 1: `PageProps<'/todos/[id]'>` names no route after `next typegen`. |
| M02 | A detail link is typed by hand with a wrong path (`/todo/<id>`). | routing | https://nextjs.org/docs/app/api-reference/config/typescript#statically-typed-links | Row link in `client/SortableTodoRow.hx` | Row link in the sortable list | 1: `typedRoutes` rejects the template literal. |
| M03 | `notFound()` is called inside a `try/catch` that renders a fallback. | routing | https://vercel.com/blog/common-mistakes-with-the-next-js-app-router-and-how-to-fix-them | Record lookup in `app/TodoDetailPage.hx` | Detail page lookup | 4: the shared spec expects `#todo-not-found`. No static rule exists. |
| M04 | A Client Component imports a helper that imports the file store. | client/server | seed; https://nextjs.org/docs/app/getting-started/server-and-client-components#preventing-environment-poisoning | `client/CreateTodoForm.hx` imports `cache/TodoCacheTag.current` | Create form imports the cache-tag helper | 3: `server-only` fails `next build`. `tsc` and ESLint pass. |
| M05 | The client directive is removed from a component that uses state. | client/server | https://nextjs.org/docs/app/api-reference/directives/use-client | `@:next.clientComponent` on `client/FailureRecoveryProbe.hx` | `'use client'` on the failure probe | 3: build error for `useState` in the server graph. 1 if the Next editor plugin counts. |
| M06 | A Server Component passes an inline function prop to a Client Component. | client/server | https://react.dev/reference/rsc/use-client#serializable-types | New `formatTitle` prop from `app/TodoDetailPage.hx` to `client/FailureRecoveryProbe.hx` | Same prop on the failure probe | 4: React throws at request time. The route is dynamic, so the build does not render it. |
| M07 | A Client Component reads `navigator.onLine` during render, not through `useSyncExternalStore`. | client/server | https://nextjs.org/docs/messages/react-hydration-error | Online status in `client/MutationHook.hx` | Online status in the mutation hook | 4: hydration mismatch in the browser console. |
| M08 | An early return is placed before the Hook calls. | React | seed; https://react.dev/reference/rules/rules-of-hooks | Empty-list return at the top of `client/SortableTodoList.hx` | Sortable list component | 2: `react-hooks/rules-of-hooks`. |
| M09 | A value that a memoized callback uses is missing from its dependency list. | React | https://react.dev/reference/eslint-plugin-react-hooks/lints/exhaustive-deps | `retry` drops `state.retryable` in `client/MutationHook.hx` | A dependency list in the mutation flow | 2: `exhaustive-deps`, a warning. Unrepresentable if React Compiler leaves no dependency list. |
| M10 | A `(text) => void` setter is passed directly as a DOM `onChange` handler. | React | seed | Search box in `client/SortableTodoList.hx` | Search box | 1: handler type mismatch. |
| M11 | An npm component prop gets a value outside its closed union (`XAxis type="numeric"`). | React | seed | Planning chart in `client/SortableTodoList.hx` | Planning chart | 1: Recharts prop types. |
| M12 | A Server Action passes the raw `FormData` id to the store without validation. | security | seed; https://nextjs.org/docs/app/guides/data-security#validating-client-input | `toggle` in `actions/TodoActions.hx` | Toggle action | 1: next-safe-action types `parsedInput` from the schema. 4 if the author casts. |
| M13 | User text is rendered with `dangerouslySetInnerHTML`. | security | https://top10.owasp.org/2025/A05_2025-Injection | Note on `app/TodoDetailPage.hx` | Note on the detail page | 5: no rule in the recipe flags it. The spec uses harmless notes. |
| M14 | A persisted field is type-asserted, not parsed. | data boundary | https://typescript-eslint.io/rules/no-unsafe-type-assertion/ | Priority column of `decode` in `persistence/TodoStore.hx` | Row decoder in the store | 5: `as` compiles and the rule needs typed lint. Witness: a `P7` row. |
| M15 | A class name is misspelled (`is-eror`). | styling | seed | Create status in `client/CreateTodoForm.hx` | Create form error status | 5: class names are unchecked strings. |
| M16 | The narrow-screen override of a wide grid is left out. | styling | https://css-tricks.com/preventing-a-grid-blowout/ | `.discovery-grid` in the 720px rule of `ui/TodoStyles.hx` | Discovery filter grid | 4: the shared spec checks horizontal overflow at 390px. |
| M17 | An environment variable name is misspelled where it is declared (`NEXTJSHX_TODO_RUNID`). | config | seed; https://nextjs.org/docs/app/guides/environment-variables | `persistence/NodeProcess.hx` | Env schema key or `process.env` read | 4: the optional variable reads as undefined, and run isolation fails in the spec. |
| M18 | A static asset path is misspelled. | config | seed | Stylesheet href in `app/RootLayout.hx` | Global stylesheet import in the root layout | 3: module not found in `next build`. |
| M19 | The rejection handler of the Server Action call is removed. | async | seed; https://typescript-eslint.io/rules/no-floating-promises/ | `execute` in `client/MutationHook.hx` | Failure branch of the mutation flow | 4: the transport-failure spec fails. The rule needs typed lint. |
| M20 | A retry makes a new idempotency key and does not replay the saved one. | async | https://docs.stripe.com/api/idempotent_requests | `retry` in `client/MutationHook.hx` | Retry in the mutation flow | 4: the retry spec expects one record and four receipts. |

Seed changes: "unencoded slug" became M02, because Field Ledger ids are URL-safe by construction and no user text reaches a URL path. "Missing image" became M18, because Field Ledger renders no image and the stylesheet is its only referenced asset. Reserves, in order, if a row cannot be injected on both sides: a mutation without cache invalidation (Vercel list), then a form field name that differs from the action schema.

No reserve was needed. All 20 rows have a patch on both sides.

**Twin sites.** I wrote the "TS twin injection" column before I read the
twin. For M09, M10, M17, and M19, the twin has no exact counterpart. The twin
review (`nxhx-s8y.3.1`) chose the nearest site for each one, before any
measurement, by the rule for
[unrepresentable mistakes](#unrepresentable-mistakes). Each `meta.json` names
its site. Two sites differ from the row in a way that the row does not show:

- M09's twin site is the dependency list of an effect in the command desk.
  The twin has no memoized callback.
- M17's twin variable is `FIELD_LEDGER_DATA_DIR`. The twin does not read
  `NEXTJSHX_TODO_RUN_ID`.

The rows keep their draft 1 text.

## Harness shape

The runner is `scripts/benchmarks/dx-mistakes.mjs`, and `docs/dx-benchmark.md`
explains how to run it. This section states the rules that decide a cell. If
this section and the runner disagree, that is a defect, and the design
reviewer rules on it.

### Files

Each folder `benchmarks/dx-mistakes/Mxx/` holds one mistake:

- `haxe.patch` and `ts.patch`: the mistake as a `git diff` against the base
  commit that `meta.json` records. A patch holds one mistake and changes only
  its own app. It changes no test, lint configuration, or TypeScript
  configuration, and it adds no suppression comment. A cast is allowed only
  where the cast is the mistake (M14).
- `witness.mjs`: a short browser scenario with one defect check. The check
  proves that the mistake is live.
- `meta.json`: the catalogue row, copied unchanged, and notes on where each
  patch puts the mistake.

`M12c` is a variant of M12 that coerces the raw form values to strings. The
twin review asked for it. It is measured, but it does not count in the D4
rule.

### Run

First, the runner checks both unpatched apps. Each one must pass stages 1 to
3, every selected witness with no problem and no defect, and the full shared
spec. If one fails, the run is invalid and measures nothing.

Then, for each mistake and side, the runner copies the app to a temporary
folder, applies the patch, runs the stages in order, and stops at the first
rejection. It records the stage, the band, and the first diagnostic.

| Stage | Field Ledger | TS twin |
| --- | --- | --- |
| 1 | `nextjshx generate --no-check`: the Haxe compile and the adapter plan | `next typegen`, `tsc --noEmit`, and the errors and warnings of the Next TypeScript plugin through a scripted `tsserver` (ruling 2) |
| 2 | The React Hooks lint of six generated client modules (ruling 5) | `eslint . --max-warnings 0` (ruling 3) |
| 3 | `nextjshx build`, which runs `next build`. A type error in generated TypeScript fails here (ruling 4) | `next build` |
| 4 | `next start`, the witness scenario, then the shared Playwright spec | the same |
| 5 | Stages 1 to 4 pass, and the witness defect check is true | the same |

Two limits of the record:

- Draft 1 asked that Field Ledger's stage 1 fail "at an authored `.hx`
  position". The runner does not check the position. It counts any failure
  of the command as stage 1.
- A band says when a tool rejects a mistake. It does not say whether the
  message names the mistake. The record keeps the first diagnostic of each
  cell for that reason.

### Stage 4

The runner starts `next start` on the copied app. It runs the mistake's
witness first, and then the shared spec. The rules are the same on both sides
and on the unpatched apps.

**The witness.**

- Each witness run uses a fresh server. A problem is a server error, a
  browser error, or an HTTP status of 400 or more that the witness does not
  expect.
- A run is usable when every step of its scenario completed.
- The witness rejects the mistake only when two usable runs each show a
  problem, and the defect check is true in both. The defect check is
  specific to the mistake, so a problem that comes only from host load
  rejects nothing.
- One usable run with no problem ends the witness. It rejects nothing.
- If two usable runs show a problem, but the defect check is false in
  both, the witness rejects nothing. The runner records the problems, and
  the shared spec decides the cell.
- A step that fails (a missing element, a timeout in the scenario) rejects
  nothing, and its run is not usable. A second failed step makes the row
  invalid.
- A browser that does not start is not a run. The runner tries five times
  at most. After that, it is a harness fault.
- The witness also gives the row its defect check, for stage 5. If a usable
  run had no problem, the runner takes the check of that run. If not, the
  usable runs must agree on the check. When they disagree, the row is
  invalid, whatever their order, and ruling 7 lets it be measured again
  alone. In the result table, no cell depends on this.

**The shared spec.**

- `tests/e2e/todoapp-next.spec.mjs` runs unchanged against each copied app.
- The first pass decides that a test passed. The third counted failure
  decides that it failed, and the cell is stage 4. Later attempts change
  nothing.
- A failed assertion, a failed locator, and a timeout inside the test are
  counted failures.
- Only a start fault is not counted. A start fault is one of these:
  Playwright's timeout while it sets up its own `browser`, `context`, or
  `page` fixture; or an error of `browser.newContext`, `browserType.launch`,
  or `newPage`.
- A setup timeout of any other fixture is a counted failure. The spec's
  app-server fixture (`todoApp`) is one of these, because the mistake can
  cause its timeout.
- A test gets three extra attempts at most for start faults, so six attempts
  in all. If it then has no pass and fewer than three counted failures, the
  row is invalid. It is never stage 4.

### Stage 5 and invalid rows

- If no stage rejects the mistake and the witness defect check is true, the
  stage is 5: the mistake is live, and nothing sees it.
- If no stage rejects the mistake and the defect check is not true, the row
  is invalid, not "never". The mistake did not take effect.
- A harness fault (a timeout of a tool, a missing tool) makes the row
  invalid. It is never a rejection.
- A server that does not start is also a harness fault, even if the mistake
  is the cause. No row does this today. If one does, the design reviewer
  rules on it.
- An invalid row is not earlier, later, or a tie. While a counted row is
  invalid, the D4 rule is not met, and the runner exits with 1. The runner
  still prints its partial counts, but nobody reports them as a D4 result:
  not for the D4 rule, and not for the bet-gate counts (ruling 7). An
  invalid row could hide a "later".

### Unrepresentable mistakes

If one side's normal API leaves no place for the mistake, the patch author
writes the nearest hurried workaround. If none exists without a feature
rewrite, the row gets stage 0 on that side, with design-reviewer sign-off.
Stage 0 ranks before the compile band. So stage 0 on one side only makes that
side strictly earlier, in any row. Each stage 0 needs its own sign-off, and
the record states the workaround that the patch author tried.

No row needed stage 0 in the first measurement. The runner can rank stage 0,
but it cannot record one yet. That needs a runner change, with sign-off, when
a row first needs it.

## What the freeze hashes for D4

This list is for D4 only. The same task also freezes the D1 inputs: the
twins, the counting script (`scripts/benchmarks/dx-tokens.mjs`), and the area
map (`benchmarks/dx-areas.json`). `docs/dx-benchmark.md` records those.

For D4, the freeze task (`nxhx-s8y.3.18`) records a hash of each of these in
`docs/dx-benchmark.md`:

- this file, `docs/dx-mistake-catalogue.md`;
- every file in `benchmarks/dx-mistakes/`: for each mistake, `haxe.patch`,
  `ts.patch`, `witness.mjs`, and `meta.json`;
- the runner, `scripts/benchmarks/dx-mistakes.mjs`. It holds the stage
  commands, the stage 2 module list and rules, and every decision rule;
- `scripts/testing/bounded-browser.mjs`. Apart from the witnesses, it is the
  one repository file that the runner imports;
- the shared spec, `tests/e2e/todoapp-next.spec.mjs`, and the root
  `playwright.config.mjs` that the runner gives to it;
- every tracked file under `benchmarks/field-ledger-ts/`, the twin. Its
  lockfile is one of them. D1 freezes the same files, and D4 uses that hash.

The runner copies each app from the working tree. The copy holds the tracked
files, and also each untracked file that Git does not ignore. So the hashes
cover what a run measures only when the tree is clean. Ruling 7 requires a
clean tree for a counting run. Then the runner's copy of the twin holds
exactly the hashed files. For a counting run, the twin's packages are
installed with `npm ci` from that lockfile.

These are not hashed: Field Ledger and the `nextjshx` CLI, because they are
the product that changes; the runner's test file; and tool versions. Each
result records the commit of the app files, the Node version, and the Next
release.

After the freeze, a change to a hashed file needs design-reviewer sign-off,
recorded with the new hash. Three kinds of change are expected:

- **A rebase of a Field Ledger patch.** Field Ledger will be rewritten in the
  new idioms, so each `haxe.patch` will need a rebase. A rebase keeps the
  mistake sentence, and it puts the same mistake at the same place in the
  rewritten code. If the rewritten code leaves no such place, the rule for
  unrepresentable mistakes applies.
- **The stage 2 list.** When `nxhx-s8y.6.8` moves the Hooks lint into
  `nextjshx`, the runner changes to use it.
- **A runner fault.** If a fix can change a decision, ruling 7 says which
  rows are measured again.

No change after the freeze edits a mistake sentence or moves an injection
site to get a different result.

## Predictions that the first measurement corrected

The first full measurement ran on 2026-12-03, with the app files of commit
`98afdfc`. Its [result table](dx-benchmark.md#result) is the record. This
section says only where draft 1 was wrong, and why. Each "predicted" value is
a prediction from draft 1. Each "measured" value comes from that table.

**Twin stages.** By the first stage that each row names, the "Expected TS
stage" column was right for 18 of the 20 rows. The strict count is 17. M05
named stage 1 on a condition, and ruling 2 met the condition, so its
prediction was stage 1, and the measurement is stage 3.

- **M16: predicted 4, measured 5 on both sides.** I predicted that the shared
  spec's overflow check at 390px would fail. It passes. I read the 720px rule
  and missed the 860px rule before it. At 390px the 860px rule also applies,
  and it already sets the grid to two flexible columns (`1fr 1fr`). So
  without the 720px override, the filters stay in two narrow columns, and
  the page does not overflow. The witness sees more than one column, so the
  mistake is live, and no tool or test rejects it. Draft 1 said that this row
  needed confirmation. The row and its site stay as written. A site that
  overflows would be a new injection, chosen after a measurement. Both apps
  use the same CSS rules here, so the row would be a tie with either site.
- **M06: predicted 4, measured 1.** The row says that React throws at request
  time. But draft 1's own ruling request said that the Next TypeScript plugin
  warns on this mistake in the editor. Rulings 2 and 3 then made that warning
  count, and I did not update the row. The plugin's warning (`TS71007`)
  rejects the mistake at stage 1.
- **M05: predicted 3, or 1 "if the Next editor plugin counts"; measured 3.**
  The plugin counts (ruling 2), but it does not report this mistake. In the
  pinned Next release, it checks for client-only React APIs only in `page`
  and `layout` files under `app/`. The twin's failure probe is a component
  file outside `app/`. So `next build` is the first tool that rejects the
  mistake. Draft 1's ruling request said that the plugin reports M05. That is
  true only for a page or layout file.

M07 also needed confirmation in draft 1, and it held: stage 4 on both sides.

**Field Ledger.** Draft 1 gave no stage for each Field Ledger row. Its
selection rationale gave three group predictions.

- **"Favor neither: I expect Haxe late or never."** This held for M03, M07,
  M13, M16, M19, and M20. It was wrong for two rows. Haxe rejects M06 at
  stage 1. And the Haxe `cast` of M14 compiles, but the strict type check of
  the generated TypeScript rejects it at stage 3 (ruling 4). M14 is one of
  the two rows that Field Ledger rejects in an earlier band.
- **"Favor TypeScript: NextJsHx can only tie."** I meant that NextJsHx cannot
  win these rows, and that held. But I did not predict a loss, and M18 is
  one. Field Ledger links its stylesheet with a plain string, so the first
  signal is a 404 in the browser. The twin imports its CSS file, and
  `next build` rejects the wrong path. `nxhx-s8y.3.12` tracks compile-time
  checked assets.
- **"Favor Haxe: M15 and M17."** M17 held. M15 did not: nothing checks a
  class name on either side today. It stays a row that Haxe could win.

**The balance.** Draft 1 said that the five strict wins must come from the
ten rows where I expected the twin at stage 4 or 5. The twin rejects M06 at
stage 1, so nine such rows are left: M03, M07, M13, M14, M15, M16, M17, M19,
and M20. In these rows, NextJsHx can win by a rejection in an earlier band.
The catalogue is a little harder for NextJsHx than I predicted. No row is
replaced to change that.

Stage 0 is the other way to a strict win, in any of the 20 rows. If a
mistake becomes unrepresentable in Field Ledger and stays representable in
the twin, that row counts as earlier. The rule for
[unrepresentable mistakes](#unrepresentable-mistakes) guards this with a
sign-off for each row.

## Selection rationale

This section is the draft 1 text, unchanged. It is the reasoning that chose
the rows, so it stays as written. Its stage statements are predictions. The
section before this one corrects them.

- **Favor TypeScript (10):** M01, M02, M10, M11, M12 stop at `tsc`; M08, M09 at lint; M04, M05, M18 at build. NextJsHx can only tie here. M09 can be unrepresentable under React Compiler, which is a real twin advantage.
- **Favor neither (8):** M03, M07, M13, M14, M16, M20 are logic, data, CSS, or ordering mistakes with no type-level signal. M06 and M19 need boundary or effect knowledge that neither type system has by default. I expect Haxe late or never on these.
- **Favor Haxe (2):** M15 and M17 are open to compile-time project knowledge, which the vision names as a strength. They came from the seed list and are everyday mistakes, so I kept them.

Every injection edits code that exists today. Only M06 adds a prop, the same one on both sides. I dropped two candidates that favor Haxe by language design: an exported helper in a `'use server'` module, and a new enum variant.

Sixteen rows cite a URL, and ten of those are not seeds. I fetched every URL on 2026-12-02. I read the injection points but applied no patch, so M16 (real overflow at 390px) and M07 (server value of `navigator.onLine`) need confirmation when the patches are written.
