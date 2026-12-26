# DX benchmark

This page records how NextJsHx compares with plain Next.js and TypeScript on
the targets in [the vision](vision.md#what-better-than-typescript-means). Today
it records two targets: D1, less authored code, and
[D4, earlier errors](#d4-earlier-errors). The other targets get their rows
when someone measures them. The inputs of both measurements are
[frozen](#freeze). A first spike for
[D7, editor support](#d7-editor-support), is also recorded; D7 is not met:
11 of its 14 HXX questions work.

## What D1 measures, and why

NextJsHx claims that Haxe needs less code than TypeScript for the same Next.js
app. D1 tests that claim with numbers.

We compare pairs of apps. The two apps of a pair do the same thing.
[The vision](vision.md#what-better-than-typescript-means) names the two
**measured pairs** that D1 reads:

1. **Field Ledger.** The Haxe app is `examples/todoapp-next`, plus the shared
   UI primitives that it uses from `examples/showcase-ui`. Its TypeScript twin
   is `benchmarks/field-ledger-ts`.
2. **The Next.js Learn dashboard.** A Haxe port of the official dashboard,
   with Vercel's own TypeScript code as the twin. This port does not exist
   yet, so it has no numbers.

So today, D1 reads Field Ledger alone.

We also count one **supplementary pair**. It is not a D1 measure. It shows
whether the Field Ledger result holds for a different app:

- **Common Ground commerce.** The Haxe app is `examples/showcase-commerce`,
  plus the shared UI primitives that it uses from `examples/showcase-ui`. Its
  TypeScript twin is `benchmarks/commerce-ts`.

A separate agent wrote each twin as a strong Next.js team would. Each twin
passes the same browser tests as its Haxe app. CI checks this on every push:
the lanes `twin.field-ledger` and `twin.commerce` type-check, lint, and build
each twin and run those tests against it (see
[TypeScript twin evidence](testing.md#typescript-twin-evidence)).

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

[`benchmarks/dx-areas.json`](../benchmarks/dx-areas.json) lists the pairs.
Each pair has a role: `measured` or `supplementary`. For each pair, the map
puts each file of each app in one area. The script lists the
files of each app with Git, so ignored and generated files never count. Then
it applies the pair's map:

1. If a file matches an exclusion, it does not count. Each exclusion has a
   reason.
2. Otherwise the first matching rule gives the file its area.
3. If nothing matches, the run fails and names the file.
4. If a pattern matches no file, the run also fails. A renamed or deleted file
   cannot silently drop out.

These rules apply to each pair on its own. So both pairs fail closed.

Patterns use the path syntax of `config/test-lanes.json`: `*` stays inside one
folder, and `**` crosses folders. The script has its own copy of that matcher,
so a change to the test-lane tool cannot move a file to another area. Code
rules name folders, so a new file in an
existing code folder gets its area by itself. Config and style files are named
one by one. So a new top-level file, such as `proxy.ts`, fails the run until
someone gives it an area. It cannot slip into config, outside Code.

The Field Ledger pair (measured):

| Area | What it holds | Field Ledger in Haxe | TypeScript twin |
| --- | --- | --- | --- |
| 1 | Routes, pages, cached reads | `app/`, `cache/` | `app/` pages, `lib/todos/queries.ts` |
| 2 | Server Actions and result states | `actions/`, `mutations/TodoMutationState.hx` | `lib/todos/actions.ts`, `lib/safe-action.ts` |
| 3 | Domain types, codecs, validation | `input/`, `domain/`, `mutations/TodoMutationId.hx` | `lib/todos/schema.ts` |
| 4 | Data store: the persistence store | `persistence/` | `lib/todos/store.ts` |
| 5 | Client components and Hooks | `client/` | `components/`, `lib/mutation-feedback.ts`, `lib/todos/lens.ts` |
| 6 | API Route Handler | `routes/` | `app/api/` |
| 7a | App-owned externs and bindings | `persistence/NodeFiles.hx`, `persistence/NodeProcess.hx`, `showcase-ui/ui-externs.json` | none |
| 7b | shadcn primitives | `showcase-ui/src/components/ui/`, `showcase-ui/src/lib/` | `components/ui/`, `lib/utils.ts` |
| 7c | Generated externs | Badge, Button, Card, Command, Input, and Textarea in `showcase-ui/haxe/showcase/ui/` | none |
| 8 | Styles | `ui/TodoStyles.hx`, `examples/todoapp-next/styles/*.css`, `showcase-ui/src/styles/*.css` | `app/**/*.css` |
| 9 | Config | in `examples/todoapp-next/`: `next.config.mjs`, `nextjshx.config.json`, `package.json`, `tsconfig.json`, `app/environment.d.ts`; in `showcase-ui/`: `components.json`, `package.json` | `next.config.ts`, `package.json`, `tsconfig.json`, `eslint.config.mjs`, `postcss.config.mjs`, `components.json` |

Short Haxe paths are under `examples/todoapp-next/haxe/todoapp/`, and
`showcase-ui` means `examples/showcase-ui`. Twin paths are under
`benchmarks/field-ledger-ts/`.

The commerce pair (supplementary):

| Area | What it holds | Commerce in Haxe | TypeScript twin |
| --- | --- | --- | --- |
| 1 | Routes, pages, cached reads | `app/`: the two pages, the layout, and the not-found page | `app/`: the same four files |
| 2 | Server Actions and result states | none | none |
| 3 | Domain types, codecs, validation | `domain/Product.hx` | `lib/product.ts` |
| 4 | Data store: the product catalogue | `domain/ProductCatalog.hx` | `lib/catalog.ts` |
| 5 | Client components and Hooks | `client/`: the storefront and the cart Hook | `components/shop.tsx`, `hooks/` |
| 6 | API Route Handler | none | none |
| 7a | App-owned externs and bindings | the Haxe UI bindings that people write (Icons, Sheet), `showcase-ui/src/icons.ts`, `showcase-ui/ui-externs.json` | none |
| 7b | shadcn primitives | badge, button, card, and sheet in `showcase-ui/src/components/ui/`, `showcase-ui/src/lib/` | `components/ui/`, `lib/utils.ts` |
| 7c | Generated externs | Badge, Button, and Card in `showcase-ui/haxe/showcase/ui/` | none |
| 8 | Styles | `examples/showcase-commerce/styles/app.css`, `showcase-ui/src/styles/theme.css` | `app/commerce.css`, `app/globals.css` |
| 9 | Config | in `examples/showcase-commerce/`: `next.config.mjs`, `nextjshx.config.json`, `package.json`, `tsconfig.json`, `app/environment.d.ts`; in `showcase-ui/`: `components.json`, `package.json` | `next.config.ts`, `package.json`, `tsconfig.json`, `eslint.config.mjs`, `postcss.config.mjs`, `components.json` |

Short Haxe paths are under `examples/showcase-commerce/haxe/commerce/`. Twin
paths are under `benchmarks/commerce-ts/`. Notes on the commerce map:

- Area 4 holds the module that owns the app's data and that the pages read:
  the file store in Field Ledger, the product catalogue in commerce.
- `showcase-ui/src/icons.ts` re-exports Lucide icons, so that the Haxe
  externs in `Icons.hx` can bind them. The twin imports `lucide-react`
  directly, and that npm package is free on both sides. So `icons.ts` is a
  binding, in area 7a.
- The twin's `app/globals.css` holds the shadcn theme setup that
  `showcase-ui/src/styles/theme.css` holds for the Haxe app: 198 and 195
  tokens. The twin's `app/commerce.css` is the Haxe app's `styles/app.css`
  without its first four lines (the Tailwind and theme imports and two
  `@source` lines): 3,911 and 3,923 tokens.

The groups that D1 uses:

- **Code** is areas 1 to 7b. This is the D1 "overall" value.
- **Code and generated** also counts area 7c. Nobody writes these files: a
  script reads the declarations (`.d.ts`) that TypeScript emits for the
  components, and CI (`npm run test:ui-externs`) writes the files again and
  compares the bytes. So the D1 rules leave them out of Code. The settings of
  that script, `ui-externs.json`, count in area 7a.
- **Boundary** is areas 2, 3, and 6: Server Actions, codecs and validation, and
  Route Handlers.
- **Feature areas** are areas 1 to 6, one by one.
- **All** adds styles and config. It is for context only.

These files do not count, on either side:

- READMEs, `.gitignore`, `.gitkeep`, and the npm lockfiles.
- Images and seed data that both apps of a pair have: the Field Ledger icon
  and seed data, and the commerce product images.
- The commerce twin's `app/icon.svg`. The Haxe commerce app has no icon file.
  It writes the same favicon as a data URI in `app/RootLayout.hx`, and there
  it counts: 10 tokens for the link tag, with the data URI as one string
  token. So the favicon costs Haxe 10 tokens and the twin none.
- The Field Ledger twin's `playwright.config.mjs`. It only points the shared
  browser tests at the twin. Tests do not count.
- `showcase-ui/tsconfig.json`. It type-checks the shared UI workspace on its
  own. Each twin type-checks its primitives with its one `tsconfig.json`, and
  each Haxe app's `tsconfig.json` counts.
- Shared UI primitives that a pair does not use. Each pair has its own list.
  Field Ledger leaves out Icons, Separator, Sheet, and Slot. Commerce leaves
  out Command, Input, Separator, Slot, and Textarea. Commerce does not use
  Slot: its `asChild` controls come from `Button.hx` and `Sheet.hx`. The run
  fails, and names both files, when a code file that a pair counts uses a
  primitive that the same pair leaves out. Then move that primitive into an
  area.

`showcase-ui/package.json` counts in area 9 of both pairs. It holds the cmdk,
Radix, and cva dependencies that each twin's counted `package.json` also
holds.

**In Field Ledger, the cmd-K shortcut and focus restore count on both
sides.** In Haxe, this code is in the shared
`showcase-ui/src/components/ui/command.tsx`, so it counts in area 7b. In the
twin, it is in `components/command-desk.tsx`, so it counts in area 5. The
code total is fair, but the split favours Haxe on the area 5
target. The twin's area 5 holds 134 to 153 tokens of this code: the shortcut
listener (90), the focus-return ref and restore (44), and the focus-target
branch and Hook imports (19). That is about 2 percent of the twin's area 5.
Without that code, the area 5 ratio would be 1.50, not 1.47. Area 7b is harder
for Haxe by the same code: most of the 315-token gap between the two
`command.tsx` files is this code.

## Shared files and the combined total

The two Haxe apps share `examples/showcase-ui`. The twins share nothing. Each
twin is a standalone app with its own copy of the primitives that it uses.
Both twins have the same `badge.tsx`, `button.tsx`, `card.tsx`, and
`utils.ts`, byte for byte.

The report also adds the pairs into a **combined total**. The combined total
is informational. It is not a D1 measure, because it mixes the measured pair
with the supplementary pair.

The rule: **a shared Haxe file counts once in each pair that uses it.** The
combined total is the sum of the pairs. So in the combined total, the Haxe
`button.tsx` counts twice, and the twin `button.tsx` also counts twice, once
for each twin's copy. A shared file must have the same area in each pair that
counts it, or the run fails.

Why this rule:

- Each pair stays a full comparison of two whole apps. A pair's table does not
  change when another pair is added.
- Both sides get the same treatment. If the combined total counted
  `showcase-ui` once but both twin copies, it would count the twin primitives
  twice and the Haxe primitives once. That gives Haxe a discount that comes
  from the repository layout, not from the language: combined code would be
  1.64, not 1.74.
- Another fair rule counts shared code once on both sides: `showcase-ui` once,
  and the four identical twin files once. It gives 27,649 against 16,067 code
  tokens, or 1.72. The sum rule gives almost the same ratio. It is simpler, it
  keeps each pair's table complete, and it needs no test for when two twin
  files are "the same".

The report lists the shared files. Today there are 11 Haxe files with 2,820
tokens: the generated Badge, Button, and Card bindings (1,473 tokens, not in
Code), `ui-externs.json`, `badge.tsx`, `button.tsx`, `card.tsx`, and `utils.ts`
(932 code tokens), `theme.css`, and the shared UI `components.json` and
`package.json`.

## Reproduce the numbers

You need Node.js, Git, and the root dependencies. You do not need Haxe or a
Next build.

```sh
npm ci
npm run benchmark:dx-tokens                # one area table per pair, and the informational combined table
npm run benchmark:dx-tokens -- --files     # also each file and each exclusion, with its pair
npm run benchmark:dx-tokens -- --json      # everything as JSON
```

The output is the same on every run for the same files. The script also counts
untracked files that Git does not ignore, so measure a clean tree.

`npm run test:dx-tokens` tests the counting rules and the area map. CI runs it
in the harness job.

## Baseline

Each table is measured with the pinned Next release. "Ratio" is Haxe tokens
divided by twin tokens. Lower is better for Haxe. Area 4 was called
"Persistence store" before the commerce pair; only its name changed.

D1 reads only the measured pairs. Today that is Field Ledger, so the Field
Ledger table is the D1 value. The commerce table and the combined table are
context. They have no target column.

### Field Ledger (measured pair: the D1 value)

**Baseline rule.** The baseline is the measurement at a named commit. A
correctness fix to the apps made before the M2 density work updates the
baseline, and the change and its reason are recorded in the list below. A
change that moves no count needs no record. For example, the twin's `lint`
script gained `--max-warnings 0`, but a script is one JSON string either way.

These tables are measured on the app files of the commit that adds the last
record below.

- `4b92a69`: the first measurement with this script. Field Ledger code was
  21,395 against 12,422 (1.72).
- nxhx-s8y.1.46 (`1faa16c` and its review follow-up `7b27729`): the Haxe apps
  rendered some lists without a React `key`, which the twins already had, so
  the Haxe side was undercounted. This record holds two effects:
  - The correctness fix, `1faa16c`, added the keys. Field Ledger code went
    from 21,395 to 21,420 (+25), measured at that commit.
  - The review follow-up, `7b27729`, passes each lens button's filter value
    and selector straight to one helper, as the twin does. That is a small
    density change, not a correctness fix. Field Ledger code went from 21,420
    to 21,369 (−51). It is folded into the baseline on purpose: a lower
    baseline makes a later D1 gain harder to show, so the record stays
    conservative.

  Net: Field Ledger code 21,395 → 21,369 (1.72), area 5 10,658 → 10,632
  (1.47), all areas 30,115 → 30,089. Commerce code went from 7,805 to 7,826
  (1.77).
- nxhx-s8y.1.43: each Haxe example's `next.config.mjs` gained
  `agentRules: false` (4 tokens and 1 line), so `next dev` writes no
  `AGENTS.md` when an AI agent runs it. The twins keep Next's default. Only
  area 9 moves: Field Ledger config 577 → 581 (1.34), all areas 30,089 →
  30,093; commerce config 551 → 555 (1.42). Code is unchanged.
- nxhx-s8y.1.63: Field Ledger's mutation Hook built each `mutationId` from
  the operation, React's `useId`, and a counter that starts at 1 again after
  a page reload. So a change after a reload could repeat an earlier id, and
  the server dropped it as a replay. The twin already used
  `crypto.randomUUID()`. The fix adds a random UUID to each id, through a
  small `crypto` extern (25 tokens and 4 lines). Only area 5 moves: Field
  Ledger area 5 10,632 → 10,657 (1.47), code 21,369 → 21,394 (1.72), all
  areas 30,093 → 30,118. Commerce is unchanged. The UUID alone would make
  each id unique, but the fix kept the readable start of the id, because
  the frozen D4 patches needed it then. nxhx-s8y.3.8 removed that need.
- nxhx-s8y.6.31: with the pinned Next release, `next dev` writes agent rules
  and upgrade instructions into `AGENTS.md` on every start unless the config
  turns them off. So each twin's `next.config.ts` gained the two settings of
  its Haxe app, `agentRules: false` and `experimental.agentUpgrade: false`,
  with the app's comments (13 tokens and 4 lines). The twins also moved to
  the app's Next release. Only area 9 moves: Field Ledger twin config 434 →
  447 (1.30), all areas 20,752 → 20,765; commerce twin config 390 → 403
  (1.38). Code is unchanged.
- nxhx-s8y.1.47: Field Ledger's `next.config.mjs` gained
  `partialPrefetching: true` (4 tokens and 1 line). With Cache Components on
  and this option unset, the pinned `next dev` warns at each start (see
  [Partial Prefetching](cache-components.md#partial-prefetching)). The
  twin's `next.config.ts` gained the same line with the app's comment, in a
  signed freeze update, so both D8 fixtures run the same Next settings and
  neither prints the warning. Only area 9 moves: Field Ledger config
  581 → 585, twin config 447 → 451 (1.30, as before), all areas
  30,118 → 30,122 for Haxe and 20,765 → 20,769 for the twin. Commerce is
  unchanged. Code is unchanged.
- nxhx-s8y.6.8: `nextjshx` now runs the React Hooks lint with the app's own
  ESLint, so each Haxe app's `package.json` lists `eslint`,
  `@typescript-eslint/parser`, and `eslint-plugin-react-hooks` (12 tokens and
  3 lines). Only area 9 moves: Field Ledger config 585 → 597 (1.32), all
  areas 30,122 → 30,134; commerce config 555 → 567 (1.41), all areas
  12,499 → 12,511. Code and the twins are unchanged.

| Area | Haxe tokens | Twin tokens | Ratio | D1 target | Haxe lines | Twin lines | Haxe imports | Twin imports |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| 1 Routes, pages, cached reads | 1,903 | 1,199 | 1.59 | at most 1.00 | 244 | 201 | 61 | 25 |
| 2 Server Actions and result states | 1,127 | 436 | 2.58 | at most 1.00 | 183 | 64 | 20 | 8 |
| 3 Domain types, codecs, validation | 1,258 | 355 | 3.54 | at most 1.00 | 153 | 49 | 15 | 1 |
| 4 Data store | 2,189 | 1,299 | 1.69 | at most 1.00 | 281 | 127 | 10 | 5 |
| 5 Client components and Hooks | 10,657 | 7,239 | 1.47 | at most 1.00 | 1,237 | 1,156 | 134 | 58 |
| 6 API Route Handler | 739 | 483 | 1.53 | at most 1.00 | 108 | 56 | 18 | 6 |
| 7a App-owned externs and bindings | 1,683 | 0 | - | counts in Code | 303 | 0 | 16 | 0 |
| 7b shadcn primitives | 1,838 | 1,411 | 1.30 | counts in Code | 405 | 311 | 20 | 20 |
| 8 Styles (CSS) | 8,143 | 7,896 | 1.03 | none | 258 | 250 | 0 | 0 |
| 9 Config | 597 | 451 | 1.32 | none | 187 | 113 | 1 | 4 |
| **Code: areas 1 to 7b** | **21,394** | **12,422** | **1.72** | **at most 0.90** | 2,914 | 1,964 | 294 | 123 |
| **Boundary: areas 2, 3, 6** | **3,124** | **1,274** | **2.45** | **at most 0.75** | 444 | 169 | 53 | 15 |
| All: areas 1 to 9 | 30,134 | 20,769 | 1.45 | none | 3,359 | 2,327 | 295 | 127 |

The file with the most imports is `client/SortableTodoList.hx` in Haxe (38)
and `components/todo-workbench.tsx` in the twin (15).

This table is the starting point before the M2 work: Field Ledger in Haxe
needed 1.72 times the twin's code tokens. D2 (fewer imports) has its own
review. The import columns are only its raw data.

#### Current value after the density work

**No D1 target is met today.** Field Ledger in Haxe needs 1.22 times the
twin's code tokens. With the code that moved into NextJsHx, which D1 does not
count as free, it needs about 1.28 times. The twin did not change (12,422 code
tokens).

**The shortening of this app by hand stops here** (owner decision of
2026-12-26). The targets do not change, and these results are misses:

| Measure | Today | D1 target | Limit of the bet gate |
| --- | ---: | ---: | ---: |
| Code, with the moved code | about 1.28 | 0.90 | 1.20 |
| Code, as the script counts it | 1.22 | 0.90 | 1.20 |
| Boundary areas | 1.56 | 0.75 | 0.80 |

The reason is balance: fewer tokens are not worth code that is harder to read,
or a compile-time check that is lost. With these numbers, the gate report
cannot recommend "continue". The owner makes that decision. D8 measures how
well agents work with this code, and it has no result yet.

| After | Code | Ratio | Client (area 5) | Boundary | Imports in code |
| --- | ---: | ---: | ---: | ---: | ---: |
| Baseline | 21,394 | 1.72 | 10,657 | 3,124 (2.45) | 294 |
| nxhx-s8y.3.8: derived decoders and tables, and the action Hook | 19,348 | 1.56 | 10,214 | 2,258 (1.77) | 287 |
| nxhx-s8y.3.5, first file: `SortableTodoList.hx` and a shared `client/import.hx` | 18,758 | 1.51 | 9,624 | 2,258 (1.77) | 278 |
| nxhx-s8y.3.5, the other files of `client/` | 17,390 | 1.40 | 8,256 | 2,258 (1.77) | 237 |
| nxhx-s8y.3.26: UI externs generated from TypeScript | 15,990 | 1.29 | 8,256 | 2,258 (1.77) | 222 |
| nxhx-s8y.3.22: one shared path for the Server Actions, and domain types in the API | 15,717 | 1.27 | 8,256 | 1,985 (1.56) | 224 |
| nxhx-s8y.3.37: shorter pages, and `notFound()` with any return type | 15,504 | 1.25 | 8,256 | 1,985 (1.56) | 204 |
| nxhx-s8y.3.38: shorter client components | 15,121 | 1.22 | 7,873 | 1,985 (1.56) | 203 |

- **Text tables in nxhx-s8y.3.8.** About 737 of its 2,046 saved tokens moved
  into NextJsHx code that has no npm package on the twin's side. D1 does not
  count that code as free. With it, the ratio today is about 1.28.
- **What nxhx-s8y.3.26 changed.** A script now writes the Haxe description of
  six UI modules, which had 1,490 tokens. Its settings add 107, and simpler
  types in the components remove 17. The projection was a saving of about
  1,420 tokens, and the result is 1,400.
- **Only this repository can run that script today.** An app that starts from
  NextJsHx cannot, until the command of nxhx-s8y.6.34 exists. If such an app
  writes the six files by hand, as this app did before, its ratio is about
  1.33. The generated files are longer than the old ones, because they list
  more props: 4,655 tokens, which gives 1.59 for Code and generated.
- **What nxhx-s8y.3.22 changed.** The four Server Actions share one function
  for the replay check, the receipt, and the cache update. The API Route
  Handler answers with `Todo` and `DecodeIssue`, as the twin does, and not with
  its own copies. For that, `ResponseJson` now accepts abstracts over text, a
  number, or Bool. The first plan expected a saving of about 1,100 tokens. A
  count before the build lowered the projection to 293, and the result is 273:
  a clearer layout of two expressions costs 20. A design where the action
  gets decoded input was counted as a sketch. It would save about 169 more, so
  it was not built.
- **What nxhx-s8y.3.37 changed.** The pages share their common imports in
  `app/import.hx`, and write props in the markup. `return
  Navigation.notFound()` now compiles with any return type, so the pages need
  no helper for it. The projection was a saving of 191 tokens, and the result
  is 213. A shared loader for the detail page is not used: the compiler finds
  a missing loading file only when `render` itself calls `connection()`. The
  published Node library `hxnodejs` does not replace `NodeFiles.hx`: its
  `mkdirSync` has no `recursive` option, and `nextjshx.config.json` has no
  setting that adds a Haxe library to an application.
- **What nxhx-s8y.3.38 changed.** The client components of Field Ledger hold
  the four URL filters as one record of query states, show an optimistic row
  with two plain values, use the draft type of the codec for the preview, and
  share the retry button and the failure check. The projection was a saving of
  419 tokens, and the result is 383. Two of the eight planned changes are not
  used. `TodoPlanning.hx` keeps its `switch`, because a new priority does not
  compile until it has an index. The extern for `navigator` stays, because
  `Browser.navigator` gives a longer expression in the TypeScript. The reset
  button now ignores a search of only spaces, as the twin does.
- **The commerce pair.** Its table below is the baseline. Today its code is
  7,160 tokens (1.62), and 8,633 (1.96) with the generated files.
- **What nxhx-s8y.3.5 changed first.** `SortableTodoList.hx` now uses `map`, short enum names,
  and small helper functions. The projection was a saving of 597 to 895
  tokens, and the result is 590, so it missed by 7 tokens. The first version
  saved 605. Its review asked for changes that make the code safer and easier
  to read, and they cost 15 tokens.
- **What nxhx-s8y.3.5 changed next.** Seven more files of `client/` use the
  shared imports, short enum names, and props in the markup. In
  `TodoCommandCenter.hx`, each command is one record, as in the twin; before,
  seven `switch` functions held the parts. The projection was a saving of
  1,200 to 1,800 tokens, and the result is 1,368. The first version saved
  1,426. Its review asked for a compile-time check of each priority and for
  cleaner generated code, and they cost 58 tokens.
- **Generated code.** The TypeScript of these seven files has 817 lines (1,102
  before). Two of them grew: `TodoDiscovery` by 5 lines and `TodoPlanning` by
  26. genes still writes a loop for each `map` and `filter` (genes-562s.14):
  14 in the seven files (8 before), and 8 in `SortableTodoList` (10 before).
- **Locals that stay.** Some components read a property into a local before
  the markup, for example `final pending = mutation.pending`. Without the
  local, genes can write a holder object with a type assertion, and the build
  check of Field Ledger refuses that (genes-562s.19).

#### How this differs from the first measurement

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

### Common Ground commerce (supplementary pair, not a D1 measure)

First measured on the app files of commit `492b9ac`, and now on the same
commit as the Field Ledger table (see the baseline records there). Since
`492b9ac`, nxhx-s8y.1.46 added React keys to the product cards, the bag lines,
and the "in the box" items, which the twin already had. The twin's `lint`
script and its README also changed, which moves no count.

| Area | Haxe tokens | Twin tokens | Ratio | Haxe lines | Twin lines | Haxe imports | Twin imports |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 Routes, pages, cached reads | 1,866 | 1,213 | 1.54 | 162 | 199 | 47 | 18 |
| 2 Server Actions and result states | 0 | 0 | - | 0 | 0 | 0 | 0 |
| 3 Domain types, codecs, validation | 181 | 94 | 1.93 | 31 | 19 | 0 | 0 |
| 4 Data store | 269 | 238 | 1.13 | 60 | 55 | 2 | 2 |
| 5 Client components and Hooks | 2,492 | 1,525 | 1.63 | 266 | 219 | 42 | 13 |
| 6 API Route Handler | 0 | 0 | - | 0 | 0 | 0 | 0 |
| 7a App-owned externs and bindings | 1,611 | 0 | - | 304 | 0 | 9 | 0 |
| 7b shadcn primitives | 1,407 | 1,345 | 1.05 | 315 | 295 | 16 | 16 |
| 8 Styles (CSS) | 4,118 | 4,109 | 1.00 | 152 | 149 | 0 | 0 |
| 9 Config | 567 | 403 | 1.41 | 178 | 101 | 1 | 4 |
| **Code: areas 1 to 7b** | **7,826** | **4,415** | **1.77** | 1,138 | 787 | 116 | 49 |
| **Boundary: areas 2, 3, 6** | **181** | **94** | **1.93** | 31 | 19 | 0 | 0 |
| All: areas 1 to 9 | 12,511 | 8,927 | 1.40 | 1,468 | 1,037 | 117 | 53 |

The file with the most imports is `client/ShopClient.hx` in Haxe (38) and
`components/shop.tsx` in the twin (11). The commerce app has no Server Actions
and no Route Handler, so its boundary row is area 3 alone. Area 3 holds only
the product types and a price formatter (181 against 94 tokens). The app parses
no input, so it has no codecs and no validation. In area 1 the Haxe side has
fewer lines but more tokens: its HXX puts many elements on one line.

This pair is not a D1 measure. Commerce in Haxe needs 1.77 times the twin's
code tokens. Field Ledger's baseline was 1.72. For reference, its code and
boundary ratios are above D1's limits, and so is each feature area that has
code.

#### What the commerce numbers include

The twin's README lists how the twin differs from the Haxe app. These
differences change the counts:

- **Whole product records.** The twin passes whole product records to its
  storefront. The Haxe app first maps them to a smaller cart model, and that
  needs code that the twin does not have:
  - `toCartProduct` in `app/StorePage.hx:58-70`: 89 tokens.
  - the `CartProductCategory` and `CartProduct` types in
    `client/CartHook.hx:14-29`: 70 tokens.
  - a second money formatter, `money` in `client/ShopClient.hx`: 50 tokens.
    It repeats `Money.label()` from `domain/Product.hx`.

  That is 209 tokens, or 243 with the four `StorePage.hx` imports that only
  this code needs. Without it, area 1 would be about 1.44 to 1.46, not 1.54.
  Area 5 would be about 1.56, not 1.63. Commerce code would be about 1.72 to
  1.73, not 1.77, and the informational combined code ratio 1.72, not 1.74.
  The saving is an upper bound, so these ratios are lower bounds: Haxe code
  that passes whole records would call `price.label()` where it now reads a
  ready string.
- **React Compiler, only in the twin.** `reactCompiler: true` in
  `next.config.ts` and the `babel-plugin-react-compiler` dependency cost the
  twin 8 tokens, all in area 9. The Haxe app does not turn the compiler on. Code
  does not change.
- **`server-only`, only in the twin.** `lib/catalog.ts` starts with
  `import "server-only";` (3 tokens and 1 import, in area 4), and the twin's
  `package.json` lists the package (4 tokens, in area 9). The Haxe
  `ProductCatalog` module has no such guard. Without the guard, the area 4
  ratio would be 1.14, not 1.13.
- **The favicon.** It costs Haxe 10 tokens in area 1 and the twin none (see
  [the area map](#the-area-map)).

One more difference comes from the file-level rule, not from the twin:

- **Unused icon bindings.** `Icons.hx` and `icons.ts` bind the 15 Lucide icons
  of all the showcases. Commerce uses 6 of them. The other 9 cost 189 tokens
  in area 7a: 171 in `Icons.hx` and 18 in `icons.ts`. Every file counts whole,
  shared files too, so they stay. Without them, commerce code would be 1.73,
  not 1.77.

### Field Ledger and commerce combined (informational, not a D1 measure)

The sum of the two tables above. A shared Haxe file counts once in each pair
that uses it (see [shared files](#shared-files-and-the-combined-total)). This
table mixes the measured pair with the supplementary pair, so it is not a D1
measure. It shows the size of both pairs together, at the baseline.

| Area | Haxe tokens | Twin tokens | Ratio | Haxe lines | Twin lines | Haxe imports | Twin imports |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 Routes, pages, cached reads | 3,769 | 2,412 | 1.56 | 406 | 400 | 108 | 43 |
| 2 Server Actions and result states | 1,127 | 436 | 2.58 | 183 | 64 | 20 | 8 |
| 3 Domain types, codecs, validation | 1,439 | 449 | 3.20 | 184 | 68 | 15 | 1 |
| 4 Data store | 2,458 | 1,537 | 1.60 | 341 | 182 | 12 | 7 |
| 5 Client components and Hooks | 13,149 | 8,764 | 1.50 | 1,503 | 1,375 | 176 | 71 |
| 6 API Route Handler | 739 | 483 | 1.53 | 108 | 56 | 18 | 6 |
| 7a App-owned externs and bindings | 3,294 | 0 | - | 607 | 0 | 25 | 0 |
| 7b shadcn primitives | 3,245 | 2,756 | 1.18 | 720 | 606 | 36 | 36 |
| 8 Styles (CSS) | 12,261 | 12,005 | 1.02 | 410 | 399 | 0 | 0 |
| 9 Config | 1,164 | 854 | 1.36 | 365 | 214 | 2 | 8 |
| **Code: areas 1 to 7b** | **29,220** | **16,837** | **1.74** | 4,052 | 2,751 | 410 | 172 |
| **Boundary: areas 2, 3, 6** | **3,305** | **1,368** | **2.42** | 475 | 188 | 53 | 15 |
| All: areas 1 to 9 | 42,645 | 29,696 | 1.44 | 4,827 | 3,364 | 412 | 180 |

At the baseline, the Haxe apps needed 1.74 times the twins' code tokens, and 2.42
times in the boundary areas.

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
at most 0.80 times in the boundary areas. The D1 targets and the bet-gate
limits read only the measured pairs. Today that is Field Ledger, and
[the current value](#current-value-after-the-density-work) misses both limits.
The Learn dashboard pair joins them when its port exists. The supplementary commerce pair and the combined total never
count for D1 or the bet gate.

The twins, this script, and the area map are frozen (see [Freeze](#freeze)).
A change to them needs design-reviewer sign-off.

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
| 2 | None | `eslint . --max-warnings 0` |
| 3 | `nextjshx build`: strict `tsc` and the React Hooks lint (`rules-of-hooks`, `exhaustive-deps`, `purity`) on every generated module, then `next build` | `next build` |
| 4 | `next start`, the mistake's witness scenario, then the shared Playwright spec | the same |
| 5 | Nothing rejects the mistake, but the witness proves that it is live | the same |

Notes on the stages:

- The Hooks lint is a part of `nextjshx build` (catalogue ruling 5), so Field
  Ledger has no stage 2. Before nxhx-s8y.6.8, this repository's build script
  ran the lint on six of the ten generated client modules, as stage 2.
- Warnings count, on both sides (catalogue ruling 3).
- Stage 1 already published the output, so stage 3 finds nothing changed. It
  still runs every check of the CLI, because nothing records that this tree
  was checked before. So a type error in the generated TypeScript now fails
  stage 3 before `next build` starts. In the first run, M02 and M14 failed in
  the type check of `next build`; no later run has measured them.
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

The patches are frozen, but the apps are not, so an app change can stop a
patch from applying or change what it does. Run `npm run test:dx-mistakes`
after a change to a patched file, and measure each changed patch again.

### Run the harness

You need what the Field Ledger build needs (`npm ci` and
`npx --no-install lix download`), the twin's own packages
(`npm ci` in `benchmarks/field-ledger-ts`), and the Chromium build that the
pinned Playwright installs (`npx --no-install playwright install chromium`).

The harness runs the witnesses and the shared spec in that Chromium, never in
the host's Chrome, because a host browser can update itself during a run. It
ignores `NEXTJSHX_CHROME`. The runner itself holds the pin: Playwright
1.62.1, Chromium 151.0.7922.34, revision 1234. The root `package-lock.json`
is not frozen, so the runner stops when the installed Playwright differs
from that pin, and a new D4 browser needs design-reviewer sign-off. Before
the first build, the runner also checks that the browser reports the pinned
version. The report names the browser, its version, the Playwright release,
and the Chromium revision, for example `Google Chrome for Testing
151.0.7922.34 (Playwright 1.62.1, Chromium revision 1234)`.

In this Chromium, the twin's error view shows a failed request that the
host's Chrome did not report. Its "Retry this field note" button calls Next's
`retry()`, which is `router.refresh()` and a reset. The refresh's RSC GET of
`/todos/shape-first-release` returns 200, and the page shows the right
record, but the browser then reports the request as `net::ERR_ABORTED`. The
spec test at line 1020 failed on that report alone, on all six attempts.
Catalogue ruling 8 (2026-12-04) says that such an abort is not a runtime
rejection. So test 1020 now allows it on that path, as the tests at lines
343 and 713 already did. Field Ledger's reset sends no request, so the
allowance changes nothing there.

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

**This result is pre-pin.** It ran in the host's Google Chrome, whose version
was not recorded, and with the shared spec before the allowance of catalogue
ruling 8. A run in the pinned Chromium has not replaced it yet.

Measured in full on 2026-12-03, with the app files of commit `98afdfc`, Node
20.19.3, the pinned Next release, and Playwright 1.62.1 from the root
lockfile. The browser was the host's own Chrome, not the Chromium build that
Playwright pins (151.0.7922.34): the harness then launched the Chrome that
`NEXTJSHX_CHROME` or a standard install path named. It now uses the pinned
Chromium and records its version (nxhx-s8y.6.10). The run did not log the
Chrome version. That Chrome now reports 158.0.8127.108, but its app bundle
changed at about 21:30 UTC that day, so the full run may have used an
earlier version than the later re-runs. The host was heavily loaded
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

**The D4 rule is not met.** When this run was made, only this repository's
build script ran the Hooks lint, so ruling 5 then asked for two results, and
the conclusion uses the second. Since nxhx-s8y.6.8, `nextjshx` itself runs the
lint, so the next counting run gives one result. This table stays the record of
the first run:

- With the repository's lint of the generated Hooks: Field Ledger rejects 2
  mistakes strictly earlier (M14 and M17), 17 in the same band, and 1 later
  (M18).
- Without that lint, which a user's app did not get then: M09's Field Ledger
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

## Freeze

The [no-gaming rule](vision.md#what-better-than-typescript-means) says that
the benchmark inputs are frozen before any NextJsHx feature is measured. So a
feature cannot meet a target because someone changed a twin, a mistake, or a
counting rule. After the freeze, a change needs design-reviewer sign-off.

**When.** The inputs were frozen on 2026-12-03. The table at the end of this
section lists each version of the manifest: the commit that it was written on
top of (its `madeFrom` field), what changed, and the sign-off. Before the
hashes, three frozen files changed:

- `benchmarks/commerce-ts/README.md` gained the note on the 404 page and the
  link to its markup script. The review of `71fdf4e` asked for both before
  the freeze.
- `scripts/benchmarks/dx-tokens.mjs` got its own copy of the path matcher
  that it imported from `scripts/testing/test-lanes.mjs`, which is not
  frozen. The copy gives the same result for every pattern of the area map
  and every file of the pairs.
- `scripts/benchmarks/dx-tokens.mjs` also took over the rule that no counted
  file may use a primitive that its pair excludes. Before, only its test
  checked that rule. Now the run itself fails and names both files.

None of these changes moves a count.

**What is frozen.** [`benchmarks/freeze.json`](../benchmarks/freeze.json)
lists 166 files and the SHA-256 hash of each:

- **For D1:** every file of both twins, `benchmarks/field-ledger-ts/` and
  `benchmarks/commerce-ts/`; the counting script,
  `scripts/benchmarks/dx-tokens.mjs`; and the area map,
  `benchmarks/dx-areas.json`.
- **For D4:** exactly the list in
  [What the freeze hashes for D4](dx-mistake-catalogue.md#what-the-freeze-hashes-for-d4).
  That is the catalogue itself, so the catalogue is frozen at draft 2 with
  ruling 8, which the design reviewer added on 2026-12-04; every
  file in `benchmarks/dx-mistakes/`; the runner,
  `scripts/benchmarks/dx-mistakes.mjs`; `scripts/testing/bounded-browser.mjs`;
  the shared spec, `tests/e2e/todoapp-next.spec.mjs`; the root
  `playwright.config.mjs`; and the Field Ledger twin, which D1 also freezes.
- **For D8:** `benchmarks/d8/`, the [`AGENTS.md`](#agentsmd) template and
  its two filled copies, which the D8 fixtures get; and the Field Ledger
  twin, which one fixture copies.

The two twin folders, `benchmarks/dx-mistakes/`, and `benchmarks/d8/` are
frozen as folders. Every file in them that Git does not ignore, tracked or
not, must be in the manifest, so a new file fails the check. An ignored file
fails it too, unless the folder's own frozen `.gitignore` ignores it. That
allows the build and
install output that each twin's `.gitignore` names, such as `node_modules/`
and `.next/`. The D4 runner copies a twin through Git, so it never copies
that output, apart from `node_modules/`, which `npm ci` installs from the
frozen lockfile. But the runner loads every folder in `benchmarks/dx-mistakes/`
from disk, so a folder there that `.git/info/exclude` or another outside rule
hides would still count. The check names such a file.

Two operating-system files are exempt: `.DS_Store`, which the macOS Finder
writes, and `Thumbs.db`, which Windows Explorer writes. The root `.gitignore`
hides them, so without the exemption a Finder window on a frozen folder would
block every push. They cannot change a result. The runner and the counter
list files through Git, which skips them. In `benchmarks/dx-mistakes/`, the
runner reads only folders and the files that it names, such as `meta.json`.
The exemption is for files only: a folder with one of these names still fails.
In `benchmarks/dx-mistakes/`, a folder that holds no file other than these,
or no file at all, also fails, and the check names it. Git does not see such
a folder, but the runner reads every folder there as a mistake, and it would
stop on the missing `meta.json`.

The frozen scripts hold their own rules. The counting script imports no other
repository file, and every rule that decides what counts is in it, not in its
test. Apart from the witnesses, the runner imports only
`scripts/testing/bounded-browser.mjs`, which is frozen.

**What is not frozen.**

- The Haxe apps and the `nextjshx` CLI. They are the product that changes.
- The test files of the two scripts, `dx-tokens.test.mjs` and
  `dx-mistakes.test.mjs`. A test proves that a script keeps its rules, but it
  makes no count, stage, or band, and it holds no rule that the script lacks.
  So a weaker test cannot change a result: the frozen script still applies
  every rule. If the tests were frozen, each new test would need sign-off.
  The catalogue also leaves the runner's test file out.
- The D8 fixture script, `scripts/benchmarks/d8-fixtures.mjs`, and the docs
  that it ships. The fixture script makes no measurement. It checks the twin
  and `benchmarks/d8/` against this manifest, and its provenance record keeps
  the hash of each fixture and of the shipped docs. The D8 baseline records
  those hashes, and a change to a shipped page after the baseline commit
  needs sign-off (nxhx-s8y.6.12).
- Tool versions: Node, the root `typescript` package that the counter uses,
  Next, Playwright, and the browser. The D1 baseline and the D4 result record
  the Node and Next versions. The D4 runner uses the Chromium that the root
  lockfile's Playwright pins, and its report records that browser's name and
  version. The frozen lockfiles fix the packages of the twins.

**Check it.**

```sh
npm run benchmark:freeze:check                                  # strict: needs a verdict
NEXTJSHX_FREEZE_ALLOW_PENDING=1 npm run benchmark:freeze:check  # as the pre-commit hook runs it
```

The check fails, and names each file, when a frozen file is missing or
changed, when a frozen folder holds a file that the manifest does not list, or
when a rule from outside the frozen files hides a file in a frozen folder,
other than the two operating-system files above, or when a folder in
`benchmarks/dx-mistakes/` holds no other file.

Then it reads the table below. Every line of this section that holds a pipe
character must be part of that one table: the header row, the delimiter row,
and then rows of five cells with the manifest SHA-256 in backticks. A table
cell can hold a pipe only when a backslash escapes it. Any other line with a
pipe fails the check, which names the line, so this prose uses none. A broken
row is never skipped, so it cannot make an earlier row the last one.

The check reads the last row of the table. The manifest cell of that row
must hold the SHA-256 of `benchmarks/freeze.json`. An earlier row does not
count. If the files and the manifest go back to an earlier row while a later
row exists, the check fails with `not current`. A rollback is a change too,
so it needs a new row at the end. The sign-off cell of the last row decides:

- `Verdict: approved <commit> by <reviewer>` passes everywhere, but only when
  that commit is in the clone and holds this exact manifest. A verdict cannot
  be copied to a later manifest. If the clone does not have the commit, the
  check fails with `commit not found`.
- `pending review` passes only in the pre-commit hook, which sets
  `NEXTJSHX_FREEZE_ALLOW_PENDING=1`. Pre-push runs the `benchmark.freeze` lane
  with the smoke lanes, and CI runs it in the harness job. CI does not set the
  variable. Pre-push unsets it, also when the shell that pushes exported it.
  So both reject `pending review`.
- Anything else, or no row, fails everywhere.

**Known limit.** The check does not authenticate the verdict line: it cannot
tell who wrote it. So a verdict that names one's own commit, with no review,
passes. In the same way, a deleted later row makes an earlier row the last
one. And a rollback can copy a verdict: a new last row for an earlier
manifest can repeat that manifest's old verdict line. The old commit holds
that exact manifest, so the check passes, with no new review. All three are
explicit false records in the diff, not quiet edits. Review and the Git
history catch them. The check catches the quiet changes: a changed or
added file, a manifest without its row, and a verdict for another manifest.

**Change a frozen file.** A change takes two commits, and `main` never gets
the first one alone:

1. Make the change. Run `npm run benchmark:freeze:update`. It writes the new
   hashes, the date, and the current commit to the manifest, and it prints
   the new SHA-256 of the manifest.
2. Add a row to the end of the table below: the date, that SHA-256, the
   commit that the manifest names, what changed, and `pending review`.
   Commit the change, the manifest, and the row together. The pre-commit hook
   accepts this commit. Do not push it yet: pre-push and CI reject it.
3. Ask the design reviewer to review that exact commit. For a D4 file,
   catalogue ruling 7 says which rows are then measured again.
4. After the approval, replace `pending review` with the verdict line, for
   example `Verdict: approved 1a2b3c4 by claude-fable-5-2`, in a second
   commit. This commit changes only this page, so the manifest and its
   SHA-256 stay the same. Push both commits together.

Merge a freeze branch into `main` with `git merge --no-ff` only, never with a
squash or a rebase. A squash or a rebase gives the approved commit a new hash.
Then the verdict names a commit that `main` does not have, and the check fails
with `commit not found`. For the same reason, the check needs a full clone: a
shallow clone does not have the approved commit. The CI harness job checks
out the full history.

If the reviewer asks for changes, fix them and repeat from step 1. Keep the
rejected row and write the reviewer's answer in its sign-off cell.

A Next.js or React bump is such a change. `npm run test:support-matrix`
requires each twin to pin the same `next`, `react`, and `react-dom` as its
Haxe app, and an `eslint-config-next` of the same version as `next`. So a
bump changes the `package.json` and `package-lock.json` of each twin, and it
needs a new row and a verdict. Step 5 of
[Changing the Next.js version](compatibility.md#changing-the-nextjs-version)
says how, and
[Changing the React version](compatibility.md#changing-the-react-version)
points to it.

A security fix in a twin is such a change too. CI's `npm run security:audit`
audits both twin lockfiles, and Dependabot opens security pull requests for
them. Their version updates are off. A Dependabot pull request changes a
frozen lockfile, so the strict check fails on it. Do not merge it. Make the
same change with npm in the twin's folder, follow the steps above, and then
close the Dependabot pull request. A high or critical advisory in a twin's
production dependencies fails CI's audit until the fix lands, so ask for
the review at once.
[Dependency audits and updates](../SECURITY.md#dependency-audits-and-updates)
says more.

| Date | Manifest SHA-256 | Made from | Change | Sign-off |
| --- | --- | --- | --- | --- |
| 2026-12-03 | `13210a9bc0c1f9f6a646b769dc80981866c3990face04bfbf58bfd90fdc62dbc` | `22ed1f9` | The freeze: 163 files. | Changes requested 569ec6d by claude-fable-5-2. |
| 2026-12-03 | `13d31a5f1a2c14aa2b99753d924f7bbed5cba1ef9e2ceaf3f9334a1cf3dae4d9` | `569ec6d` | `dx-tokens.mjs` now applies the excluded-primitive rule itself. 163 files. | Verdict: approved b245237253428cbb2eeabd6cab474a120a013ced by claude-fable-5-2 |
| 2026-12-04 | `368a68f24ccb5a63ac01a7298b4361cb7a3c374ce91ff6023890af83ec7c32bc` | `0beafd1` | Adds D8: `benchmarks/d8/` (the `AGENTS.md` template and both copies, as nxhx-s8y.6.13 changed them: a column limit, an author line for the twin's copy, and a decode rule and docs pointer for Field Ledger), and the Field Ledger twin, already frozen. Fixes the manifest description, which said "in the same commit" (nxhx-s8y.6.11 item 5). No other frozen file changed. 166 files. | Changes requested 148652c by claude-fable-5-2. |
| 2026-12-04 | `aca7ff6a2de2b4d5125356c0a166f447c08025dbdd5d9a316e332fcc9afa7329` | `148652c` | The twin's `AGENTS.md` copy names its true author, the D8 fixture worker, working from the twin's README. 166 files. | Verdict: approved 6aac898a6c5ad9b37089a7cf841f6a8ce88a876d by claude-fable-5-2 |
| 2026-12-04 | `587843cb982050b5e2c85203d8fe014ab1c1fe68a0b5371042620a745e886f71` | `d887f99` | The D4 runner runs the witnesses and the shared spec in the Chromium that the root lockfile's Playwright pins (1.62.1: Chrome for Testing 151.0.7922.34), not in the host's Chrome, and it ignores `NEXTJSHX_CHROME`. Before the first build, it checks that the browser reports the pinned version. The JSON report gets a `browser` field (name, version, Playwright release, Chromium revision), and the Markdown report a browser line. No stage, decision rule, or diagnostic changed (nxhx-s8y.6.10). But the browser changes a result: in this Chromium, the unpatched twin fails spec line 1020 (an aborted RSC request after "Retry this field note"), so the M01 and M10 run measured no row. The same twin build passed that test 3 of 3 times in the host's Chrome 158.0.8127.108 and failed it 6 of 6 times in the pinned Chromium. `playwright.config.mjs` and `bounded-browser.mjs` did not change. 166 files. | Changes requested 6a853fd by claude-fable-5-2. |
| 2026-12-04 | `0d594e1f0a8dce66cceff02d63be548c6fdb6f68219e04f4fa0f9367f5671130` | `6a853fd` | The changes that 6a853fd's review asked for. Spec test 1020 allows the aborted RSC request for `/todos/shape-first-release`, as the tests at lines 343 and 713 do. The catalogue gets ruling 8, which says why. The runner holds the D4 pin (Playwright 1.62.1, Chromium 151.0.7922.34, revision 1234) and stops when the installed Playwright differs. In a run of M01 and M03 in the pinned Chromium, both baselines passed every stage and all 14 spec tests on the first attempt, test 1020 included. M01 is 1 compile on both sides, and M03 is 4 runtime on both sides, as before. 166 files. | Verdict: approved 2604d365bbed090671fb6d48c0b99905914f32bc by claude-fable-5-2 |
| 2026-12-09 | `52adebc2e7c3fa7a724c63328534f057502ae8371b0369f0b95bebe590b7febb` | `4e35d4e` | The Next.js upgrade (nxhx-s8y.1.6) and D8 design decision nxhx-s8y.6.31, in both twins. `benchmarks/field-ledger-ts/package.json` and `benchmarks/commerce-ts/package.json` set `next` and `eslint-config-next` to the Next release of their Haxe apps; the React pins did not change. `npm install` rewrote each twin's `package-lock.json`: only `next`, `@next/env`, `@next/eslint-plugin-next`, `eslint-config-next`, `@swc/helpers`, the `@next/swc-*` binaries, and the new `@next/safe-image-optimization` packages changed in version, each with its registry integrity. In the Field Ledger twin's lockfile, 34 other Linux binary entries also lost their `libc` field, which the pinned npm 10.8.2 does not write; no version or integrity changed. Each twin's `next.config.ts` gains `agentRules: false` and `experimental.agentUpgrade: false` with its Haxe app's comments, because `next dev` of this release writes two blocks into `AGENTS.md` on every start otherwise. No twin source file changed: on the new release both twins type-check, lint with no warning, build, and pass their browser tests. D1: each twin's area 9 grows 13 tokens and 4 lines; Code is unchanged. The spec, `playwright.config.mjs`, the D4 files, and the `AGENTS.md` copies did not change. 166 files. | Verdict: approved daa13c8e2d4961d69d143167c11e91262d0e2c31 by claude-fable-5-2 |
| 2026-12-09 | `734554f982dd9e7fa4f48bf5ef060eeecca3a13d340251d5b6161bcb62beb29d` | `f016ae5` | The comments on the two `AGENTS.md` settings, as the review of 3915299 ruled (nxhx-s8y.6.32). In `benchmarks/field-ledger-ts/next.config.ts` and `benchmarks/commerce-ts/next.config.ts`, the one-line comments above `agentRules: false` and `experimental.agentUpgrade: false` said that `next dev` writes to `AGENTS.md` when an AI agent runs it. That is wrong for the pinned Next release, which writes to it on every start. Each comment is now the two-line comment that its Haxe app has had since 3915299, so the twin and the D8 Field Ledger fixture have the same lines. Only these two files changed: no setting, source file, or lockfile. D1 does not change, because the counter does not count comments: `node scripts/benchmarks/dx-tokens.mjs` prints the same output before and after (area 9: Field Ledger 581 Haxe and 447 twin tokens, commerce 555 and 403). A new test in `scripts/benchmarks/d8-fixtures.test.mjs`, which is not frozen, requires both twins and both Haxe apps to have the fixture's lines. The spec, `playwright.config.mjs`, the D4 files, and the `AGENTS.md` copies did not change. 166 files. | Verdict: approved ca4a7a0a95c35da3ac240d2c4c842e6ab03f6a70 by claude-fable-5-2 |
| 2026-12-10 | `2367bb4cd72b2c83ff766c4b0c85ddf8d1a6cc103a1f7b1b4afe4660bb224cb8` | `f3fc39b` | Adopt the current stable React release; same change as the app, twins kept on the same React (nxhx-s8y.1.104). `benchmarks/field-ledger-ts/package.json` and `benchmarks/commerce-ts/package.json` set `react`, `react-dom`, `@types/react`, and `@types/react-dom` to the releases that their Haxe apps and the workspace now pin, and the Field Ledger twin also sets `react-is`. So the D8 Field Ledger fixture and its twin get the same React and the same React types. `npm install` rewrote each twin's `package-lock.json`: only `react`, `react-dom`, `react-is` (Field Ledger only), `@types/react`, `@types/react-dom`, and `scheduler`, which `react-dom` depends on, changed in version, each with its registry integrity. The commerce twin's indirect `react-is` did not change. No twin source or config file changed: with the new release, both twins type-check, lint with no warning, build, and pass their browser tests. D1 does not change: `node scripts/benchmarks/dx-tokens.mjs` prints the same output before and after (area 9: Field Ledger 581 Haxe and 447 twin tokens, commerce 555 and 403). The D4 result is still the pre-pin baseline and no counting run exists, so catalogue ruling 7 measures no row again. The spec, `playwright.config.mjs`, the D4 files, and the `AGENTS.md` copies did not change. 166 files. | Verdict: approved 8f4bd68398a1c604673a07cc2b021690ec82fe8d by claude-fable-5-2 |
| 2026-12-17 | `2684844cead917ba20595d125c93f67eaedea9c40d74c749c1f8450d7385dc74` | `5d53168` | Adopt the Next.js security release that the support matrix now pins: next and eslint-config-next in both twins, with their Haxe apps (nxhx-s8y.1.129). `benchmarks/field-ledger-ts/package.json` and `benchmarks/commerce-ts/package.json` set `next` and `eslint-config-next` to the Next release that their Haxe apps now pin; the React pins did not change. `npm install` rewrote each twin's `package-lock.json`: only `next`, `@next/env`, `@next/eslint-plugin-next`, `eslint-config-next`, and the `@next/swc-*` binaries changed in version, each with its registry integrity. npm also moved the indirect `fastq` from 1.20.3 to 1.20.5 in both twins; that entry is back at 1.20.3, and `npm ci` and a second `npm install` keep the lockfile byte for byte. No twin source or config file changed: with the new release, both twins type-check, lint with no warning, build, and pass their browser tests (Field Ledger 14 of 14 spec tests, commerce smoke). D1 does not change: `node scripts/benchmarks/dx-tokens.mjs` still prints area 9 as Field Ledger 581 Haxe and 447 twin tokens, commerce 555 and 403. The D4 result is still the pre-pin baseline and no counting run exists, so catalogue ruling 7 measures no row again. The spec, `playwright.config.mjs`, the D4 files, and the `AGENTS.md` copies did not change. 166 files. | Verdict: approved 3b72b6b9abeb984da6ce534585faffeb8f17a1cb by claude-fable-5-2 |
| 2026-12-17 | `e257a7c7b2525c461f53b4f5d756e0dd52ecad0fd25d11cbed9da3d10c47be0d` | `4228be6` | Partial Prefetching on in the Field Ledger twin, as in its Haxe app (the pinned Next release recommends it for Cache Components) (nxhx-s8y.1.47). `benchmarks/field-ledger-ts/next.config.ts` gains `partialPrefetching: true` with the two-line comment that `examples/todoapp-next/next.config.mjs` got in 4228be6. Both apps enable Cache Components, and the pinned `next dev` and `next build` warn at each start when this option is not set. Without the line, only the twin's D8 fixture printed that warning, and the two fixtures ran with different prefetch settings. Only this file changed: no other setting, no source file, and no lockfile. With the new line, the twin type-checks, lints with no warning, builds, and passes its browser tests (14 of 14 spec tests), and neither its `next dev` nor its `next build` prints the warning; both print `Partial Prefetching enabled`. D1: the twin's area 9 grows 4 tokens and 1 line (447 → 451), and all twin areas go from 20,765 to 20,769; Code is unchanged. A test in `scripts/benchmarks/d8-fixtures.test.mjs`, which is not frozen, now requires the app and the twin to have the same `partialPrefetching` lines. The twin is also a D4 file, but the D4 result is still the pre-pin baseline and no counting run exists, so catalogue ruling 7 measures no row again. The spec, `playwright.config.mjs`, the D4 mistake files, and the `AGENTS.md` copies did not change. 166 files. | Verdict: approved b6729d8377876900ee02bd0abefa57c1f5770b7a by claude-fable-5-2 |
| 2026-12-17 | `53297a1344631dbba42d931b974862cd065a09bc23fa059b44dfd783765cf92c` | `eab41c1` | Adopt the Next.js backport release that the support matrix now pins: next and eslint-config-next in both twins, with their Haxe apps (nxhx-s8y.1.141). `benchmarks/field-ledger-ts/package.json` and `benchmarks/commerce-ts/package.json` set `next` and `eslint-config-next` to the Next release that their Haxe apps now pin; the React pins did not change. `npm install` rewrote each twin's `package-lock.json`: only `next`, `@next/env`, `@next/eslint-plugin-next`, `eslint-config-next`, and the eight `@next/swc-*` binaries changed in version, each with its registry integrity. npm also moved the indirect `fastq` from 1.20.3 to 1.20.5 in both twins, as in the previous bump; that entry is back at 1.20.3, and `npm ci` and a second `npm install` keep each lockfile byte for byte. No other lockfile entry changed. No twin source or config file changed: with the new release, both twins type-check, lint with no warning, build, and pass their browser tests (Field Ledger 14 of 14 spec tests, commerce smoke). D1 does not change: `node scripts/benchmarks/dx-tokens.mjs` prints the same output before and after (area 9: Field Ledger 585 Haxe and 451 twin tokens, commerce 555 and 403). The Field Ledger twin is also a D4 file, but the D4 result is still the pre-pin baseline and no counting run exists, so catalogue ruling 7 measures no row again. The spec, `playwright.config.mjs`, the D4 mistake files, and the `AGENTS.md` copies did not change. 166 files. | Verdict: approved cd37a3f7d9f9de7ae006060ce33705bb78a64690 by claude-fable-5-2 |
| 2026-12-22 | `f262fcf35c476cfd638a203f189b4d512df5b20758207e9199fd907c30789066` | `fae0774` | The Hooks lint moved into `nextjshx` (nxhx-s8y.6.8), the change that the catalogue expected. `scripts/benchmarks/dx-mistakes.mjs` drops Field Ledger's stage 2 and its list of six modules, and it links the three lint packages into the copied app; a lint finding now rejects a mistake at stage 3, inside `nextjshx build`, in the same compile band. `docs/dx-mistake-catalogue.md` changes ruling 5, the notes on rulings 4 and 5, the stage table, the description of the runner, and the list of expected changes to match. No mistake, patch, witness, injection site, or twin changed. No counting run exists, so ruling 7 measures no row again. 166 files. | Verdict: approved a2b35d60ab64f0fb43e26a589eaf3be3c1e630b5 by claude-fable-5-2 |
| 2026-12-22 | `f6361fffd6f3504d45ec43f5411dddfd63f9bd83f713e6be0cfc2d81a860567f` | `dfd5d1e` | The Field Ledger twin's loading state moved next to the page that it covers, as in its Haxe app since ddc161e (nxhx-s8y.6.21). `benchmarks/field-ledger-ts/app/todos/loading.tsx` is now `app/todos/[id]/loading.tsx`; its content did not change. From the parent folder it did not cover a navigation from one note to another, so the pinned `next dev` logged the blocking-route error ("Next.js encountered uncached data during prerendering or a navigation") on each note page of the twin, but not of the Haxe app. An agent that reads the dev log or the browser overlay on the twin's D8 fixture would have seen it. With the move, `next dev` passes every depth for `/`, a seeded note, and an unknown note. No other file changed. No counting run exists, so ruling 7 measures no row again. 166 files. | Changes requested 5b09d4e by claude-fable-5-2: the change and the manifest are right, but this row gives a false cause (a parent loading file does cover a move from one note to another) and the wrong Haxe commit (it was 20516a3). The next row corrects both. |
| 2026-12-22 | `f6361fffd6f3504d45ec43f5411dddfd63f9bd83f713e6be0cfc2d81a860567f` | `dfd5d1e` | The same change with a corrected description (nxhx-s8y.6.21). The Field Ledger twin's loading state moved next to the page that it covers, as in its Haxe app since 20516a3: `benchmarks/field-ledger-ts/app/todos/loading.tsx` is now `app/todos/[id]/loading.tsx`, with the same content. From the parent folder it did not cover the deepest navigation depth, where the note's own segment stays mounted and only the page renders again, for example on a new query string ([Cache Components](cache-components.md)). So the pinned `next dev`, with no debug setting, logged the blocking-route error ("Next.js encountered uncached data during prerendering or a navigation") on each note page of the twin. An agent that reads the dev log on the twin's D8 fixture would have seen it. With the move, `next dev` passes every depth for `/`, a seeded note, and an unknown note, and the twin type-checks, lints with no warning, builds, and passes its browser tests. D1 does not change: area 1 of the twin stays 1,199 tokens and All stays 20,769. No other file changed. No counting run exists, so ruling 7 measures no row again. 166 files. | Verdict: approved ac96618604ec2aac64263d23fdc875a5c18232dd by claude-fable-5-2 |
| 2026-12-22 | `f317b355a62b2ec28ccb1675c2ef3d844e49cff2323b656605a7c4778c207b6c` | `42376dc` | A browser close no longer waits for a helper that outlived Chrome (nxhx-30u). In `scripts/testing/bounded-browser.mjs`, which the D4 browser step also uses, `browser.close()` now looks every 2 s for the process group of a Chrome that this process launched and that has exited, and stops what is left after two such sightings. Before, a busy network helper held the output pipes, and the close failed after 30 s although Chrome was gone. No deadline changed, and a step that passes or fails before the close does the same as before. No mistake, patch, witness, twin, or stage rule changed. No counting run exists, so ruling 7 measures no row again. 166 files. | Changes requested 2bbbe0b by claude-fable-5-2: the cause and the approach are right, but the checks kept a group's id after the group had ended and went on after the deadline of the close, so they could have stopped a later group of another program with the same id. |
| 2026-12-22 | `a20a4ae0904a951e26bfcb919230b849d07a721265140f2255b4cc9ca3f31b69` | `2bbbe0b` | The same change, with an end to its checks (nxhx-30u). While `browser.close()` runs, `scripts/testing/bounded-browser.mjs` looks every 2 s for the process group of a Chrome that this process launched and that has exited, and stops what is left after two such sightings. A check that finds the group empty now drops its id, and all checks end with the close or at its deadline. Before this change, a busy network helper held the output pipes, and the close failed after 30 s although Chrome was gone. No deadline changed, and a step that passes or fails before the close does the same as before; the D4 runner ignores a failed close, so no result changes. No mistake, patch, witness, twin, or stage rule changed. No counting run exists, so ruling 7 measures no row again. 166 files. | Verdict: approved db6bfb44a4e32d5c27765b9c75ed888cf4e652e8 by claude-fable-5-2 |
| 2026-12-23 | `9fc80a1b66507f6beb59b5aa1bb5f59d5b98a903c6eeb62938c2207f4b9eb24e` | `a87379f` | The two patches of mistake M12 follow the new names in Field Ledger (nxhx-s8y.3.8). The toggle action reads `input.id`, where it read `input.payload`, because its decoder now comes from the declared type. In `benchmarks/dx-mistakes/M12/haxe.patch` and `M12c/haxe.patch`, only two removed lines each changed. The added lines, and so the mistakes, are the same. No mistake, witness, twin, or stage rule changed. No counting run exists, so ruling 7 measures no row again. 166 files. | Verdict: approved fd4467562ab1a8a6238d3be0caa0c0e777ecbbb1 by claude-fable-5-2 |
| 2026-12-23 | `b365bef8e1539e804e565d36f487729c0742210fb33a9b325dd596aeb3d500dd` | `bf71288` | Mistake M14 moved to the new code of the Field Ledger store (nxhx-s8y.3.8). The store no longer has a decoder written by hand: `Derive.table()` writes it from the `Todo` type. The mistake is the same: the store reads the priority column as text and uses a `cast`. `benchmarks/dx-mistakes/M14/haxe.patch` now adds a record type with a String priority and casts that field. The catalogue row and `meta.json` name the new place. A run of M14 on both sides gave the same result as before: Field Ledger rejects it at stage 3 with the same TypeScript error, and nothing rejects it in the twin. No witness, twin, or stage rule changed. No counting run exists, so ruling 7 measures no row again. 166 files. | Verdict: approved ac8337c1eae3925d6d5377f6a7f65c07c1965b95 by claude-fable-5-2 |
| 2026-12-23 | `2636460beaa24a39f9ab11ce04056cdcf886e7300e40f121233fe0411bd7206b` | `2c5545b` | Mistakes M07, M09, M19, and M20 moved to the new mutation Hook of Field Ledger (nxhx-s8y.3.8). `ActionHook` of NextJsHx now owns the Server Function call, the lock, and the retry, and the app keeps the online status, the replay id, and the messages. All four patches stay in `client/MutationHook.hx`. M07 is the same edit. M09 memoizes `submit` and leaves out `operation`, because the app has no other dependency list. M19 gives the ready state as the state for a failed call, which has the effect of the twin's patch. M20 retries through `submit`, which makes a new id. The catalogue rows of M09 and M19, the four `meta.json` files, and a comment in the witness of M09 follow. The mistake sentences, the witness checks, the twin, and the stage rules did not change. A run of the four on both sides gave four ties in the same bands as before. No row needs stage 0. No counting run exists, so ruling 7 measures no row again. 166 files. | Verdict: approved 73a4435a4e4732d81290f3c7532f9081f686ded6 by claude-fable-5-2 |
| 2026-12-24 | `e783b6cf7ef4bd1b983a9236b3218a0dce278a47763053fdc4f855f517ee682d` | `95392f1` | The patches of mistakes M08, M10, and M11 follow the shorter `client/SortableTodoList.hx` of Field Ledger (nxhx-s8y.3.5). The context lines changed, and in M10 the changed line has a short enum name. Each mistake is the same edit at the same place. `scripts/benchmarks/dx-tokens.mjs` now also refuses a wildcard import, in an `import.hx`, of a package that holds an excluded file, because such an import can hide a use in another file. No count of any file changed with this rule. A run of the three on both sides gave the recorded stages and three ties. No witness, twin, or stage rule changed. No counting run exists, so ruling 7 measures no row again. 166 files. | Verdict: approved 6181ae3e4c2dca52d14cc8e1a141b464a9a8b783 by claude-fable-5-2 |
| 2026-12-25 | `881d2aeacb29742464018e111225a97d48bc9779dd92adbea8abc8e0a573d2a9` | `a077b8a` | The patches of mistakes M02, M04, M05, M06, and M15 follow the shorter client files of Field Ledger (nxhx-s8y.3.5). The context lines changed. In M02, M04, and M15 the changed line also has shorter local names (`todo.id`, `state.phase`). Each mistake is the same edit at the same place. A run of the five on both sides gave the recorded stages and five ties. No witness, twin, script, or stage rule changed. No counting run exists, so ruling 7 measures no row again. 166 files. | Verdict: approved 267f205bd542b34350a73ece183fb6c8d7e90c80 by claude-opus-5-6 |
| 2026-12-25 | `3a15193f38c2d65d9f0d4424c8cb062d27740bafc9d72bc9a9e9d0b721468a18` | `bcca36f` | Generated UI externs (nxhx-s8y.3.26). `dx-tokens.mjs` has a new kind of area, `generated`, with its own row and total outside Code. `dx-areas.json` puts six Haxe UI files (three for commerce) in the new area 7c by exact name, and the settings of the generator in area 7a. `d7-editor-answers.json` is recorded again, because the names of some UI types changed, for example `AriaHasPopup` to `ButtonAriaHasPopup`; all 14 questions and 6 controls still work. No twin, witness, patch, or stage rule changed. No counting run exists, so ruling 7 measures no row again. 166 files. | Verdict: approved bc245ae64ec14330d61b02d8643328389cc1ea2b by claude-opus-5-6 |
| 2026-12-25 | `63d891aa4e9fbe54068df6df019c8f0b55bac8cdedcf911e3dc608249c3a4b6b` | `e753a98` | The patches of mistakes M12 and M12c follow the shared path of the Server Actions in Field Ledger (nxhx-s8y.3.22). The toggle action still sends the raw form values past the decoder. It now builds a `TodoTarget` from them, so the compiler names the raw types as the reason, and not a difference between the two record types. `d7-editor-answers.json` is recorded again, because the types `TodoApiItem` and `TodoApiIssue` are gone; all 14 questions and 6 controls still work. A run of both mistakes on both sides gave the recorded stages. No witness, twin, script, or stage rule changed. No counting run exists, so ruling 7 measures no row again. 166 files. | Verdict: approved bffb65fe6f47ee166116907824260ac7f4e6b967 by claude-fable-5-2 |
| 2026-12-25 | `72ba9240741e2240b3c7be6027d729e65062b58c1e26e1b8ba7e0f19c667cb70` | `4a3664a` | The Haxe patch of mistake M03 follows the shorter `app/TodoDetailPage.hx` of Field Ledger (nxhx-s8y.3.37), and the Haxe note in its `meta.json` describes it: the `try/catch` holds the lookup and `notFound()`, as before. `d7-editor-answers.json` is recorded again, because the page changed; one control asks at a new place (see [D7 with genes-ts 2.8.0](#d7-with-genes-ts-280-2026-12-23)), and all 14 questions and 6 controls work. A run of M01, M03, M06, M13, and M18, whose patches touch these pages, on both sides gave the recorded stages. No witness, twin, or stage rule changed. No counting run exists, so ruling 7 measures no row again. 166 files. | Verdict: approved 041686195f988a281ace8f3a8a222f352f2732e8 by claude-fable-5-2 |
| 2026-12-25 | `1ba1bde35d4db04c2d46791d8679b0c488d6482eaecac71a3cef4f028c36ddbc` | `41a852a` | The Haxe patches of mistakes M04, M07, M09, M10, M15, and M20 follow the shorter client components of Field Ledger (nxhx-s8y.3.38). Each one makes the same mistake as before. The app no longer has a text setter for the search, so the M10 patch adds one, as the patch of the twin does; its `meta.json` says so. `d7-editor-answers.json` is recorded again, because the types `TodoDiscoveryModel` and `TodoBoardLanes` are gone and `TodoLens` is new; all 14 questions and 6 controls still work. A run of the twelve mistakes that touch client files (M02, M04 to M11, M15, M19, and M20) on both sides gave the stages of the first run, except for M09 in Haxe: the Hooks lint rejects it at stage 3 and not at stage 2, in the same compile band, because nxhx-s8y.6.8 moved the lint into `nextjshx build`. No witness, twin, or stage rule changed. No counting run exists, so ruling 7 measures no row again. 166 files. | Verdict: approved 552172fd4fb523697641a7862e25e58317b6c74f by claude-fable-5-2 |

## D7 editor support

### What D7 measures, and why

[The vision](vision.md#what-better-than-typescript-means) says: completion,
hover, and go-to-definition work in HXX in VS Code with the Haxe extension,
and the setup is documented and tested on the starter.

The Haxe extension does not find these answers itself. It sends each
question to the Haxe compiler through the compiler's display protocol
(JSON-RPC), and it shows the compiler's answer. So a script can ask the
compiler the same questions without an editor. When the compiler cannot
answer a question, the editor cannot answer it either. A pass of the script
is necessary for D7. It is not sufficient: D7 also needs the documented
editor setup and a test on the starter.

The questions are about Field Ledger (`examples/todoapp-next`). Each HXX
question has a control question of the same kind in plain Haxe code in the
same file. When a control question fails too, HXX is not the cause.

### Ask the questions

You need Node.js, the root dependencies, and the pinned Haxe, which comes
through lix.

```sh
npm ci
npm run benchmark:d7-editor                    # the table below, cold and warm side by side
npm run benchmark:d7-editor -- --json          # everything as JSON
npm run benchmark:d7-editor -- --mode warm     # one mode only (cold or warm)
npm run benchmark:d7-editor -- --hxml <file>   # another build file, for example with a candidate genes-ts fix
npm run benchmark:d7-editor -- --record benchmarks/d7-editor-answers.json   # also save the answers of both modes for the test
```

The script asks each question in two modes, from `examples/todoapp-next`,
with the compiler session that `nextjshx generate` writes. When that session
file is missing, the script runs `nextjshx generate` once.

- **Cold.** A new compiler process answers each question, for example:

  ```sh
  haxe .nextjshx/toolchain/nextjshx.hxml --display \
    '{"jsonrpc":"2.0","id":1,"method":"display/hover","params":{"file":"haxe/todoapp/app/TodoDetailPage.hx","offset":2500,"wasAutoTriggered":false}}'
  ```

- **Warm.** A compilation server answers each question, as in an editor. The
  Haxe extension keeps one server running and sends each request to it.
  After a build, the server keeps the typed modules. For a display request,
  it types again only the field under the cursor, from the current text, and
  it does not run the `@:build` macros again. For each question, the script
  starts a new server on a free port and checks that this server answers on
  the port. Then it builds once through the server with the same build file,
  asks the question, checks the server again, and stops the server, also
  when a step fails:

  ```sh
  haxe --wait <port>    # with a new random NXHX_HAXE_SERVER_ID in its environment
  haxe --connect <port> -cp <temporary folder> --macro 'HaxeServerId.print()'
  haxe --connect <port> .nextjshx/toolchain/nextjshx.hxml --no-output
  haxe --connect <port> .nextjshx/toolchain/nextjshx.hxml --display '<request>'
  haxe --connect <port> -cp <temporary folder> --macro 'HaxeServerId.print()'
  ```

  The check makes sure that no other program gives a warm answer. Another
  program can start to listen on the port after the script finds the port
  free and before the server listens on it. Then that program answers the
  build and the question (see
  [the 2026-12-16 run](#d7-with-the-genes-ts-display-fixes-2026-12-16)). The
  script starts each server with a new random id in the environment variable
  `NXHX_HAXE_SERVER_ID`. The check asks the program on the port, through
  `haxe --connect` as the build and the question do, to run an init macro.
  The macro prints that variable from the environment of the program that
  runs it, so only the server that the script started can print the id. The
  server listens on the port from the first check to the second one, so the
  build and the question also go to it. When an answer to a check does not
  hold the id, the run stops with an error that names the port and that
  answer, and the script records nothing. The macro is in a temporary folder,
  which the script deletes after each check. The check is in
  `scripts/testing/haxe-server-identity.mjs`, and
  `npm run test:compiler-server` checks each of its servers with it too.

  The build uses `--no-output`, so it writes no file. A build with output
  gave the same kind of answer to all 20 questions: the same errors, the same
  item kinds, and the same locations (checked once on 2026-12-09). The lix
  `haxe` command starts the real compiler as a second process, so the script
  stops the whole process group of the server. Each question gets a new
  server because on one server, an answer depends on the questions before it
  (see [the warm-server measurement](#d7-warm-server-measurement-2026-12-09)).

A question writes no file. The offset counts Unicode code points, not bytes.
Some questions first replace a part of the file, as an editor buffer does
while the user types; the request then carries the changed text in
`contents`. A run of both modes takes several minutes, because the warm mode
builds the project once for each question.

Each Haxe step has a limit of two minutes: the start of a server until it
accepts connections, a check, a build, or a question. A step that takes
longer stops the run with an error, so a hung compiler or server cannot
block it. Each Haxe process runs in its own process group, under a small
guard program.
When the script ends in any way, also by a SIGKILL, which no handler can
catch, the guard stops its group. When its command exits, the guard also
stops its group, so a process that the command left does not keep running.
So no server is left running.

The verdicts are exact. A completion list must hold an item with the
expected name and kind (for example the field `note`, not a local variable
called `note`). A hover must give the expected type, item kind, and name,
and the position where the symbol is declared. A definition must point at
the expected file and range. A text match on the whole answer is not enough:
a hover on the markup string itself also has the type `String`, and the
generated `TodoListPage.href` is also a field called `href`.

D7 compares a completion list as a set. The order of its items changes no
verdict, and the report names the item kinds of a list in sorted order. A
warm server does not always give the items of a completion list in the same
order (nxhx-s8y.2.21). So `--record` saves the items of each list sorted by
kind, then by name, then by the rest of the recorded item, and two
recordings of the same answers have the same bytes. `npm run test:d7-editor`
fails when a recorded list has another order.

Each expected answer is what the compiler gives for the same symbol in plain
Haxe code: a definition points at the declared name, and a hover gives the
whole declaration of the field or type. For fields and types, the Field
Ledger session gave these answers from the start. For a function, a
parameter, or a local variable, it did not until genes-ts PR #311, because
genes-ts dropped their name positions (cause 5 below). Those expectations
come from plain Haxe without that defect: the Field Ledger session without `genes.js.Async` for the function
and the parameter, and a project without genes-ts for the local variable. A
question that a known defect blocks names it in the report, next to the
failing answer.

`npm run test:d7-editor` tests the rules of the script without Haxe, and it
judges the answers in `benchmarks/d7-editor-answers.json` again (see
[testing](testing.md)). The questions are not in the [freeze](#freeze)
manifest.

### D7 editor spike (2026-12-04)

**D7 is not met.** No HXX question works: 0 of 14. With the exact verdicts,
4 of the 6 control questions work. The two failing controls, go-to-definition
on a function and on a parameter, fail because of genes-ts cause 5, not
because of HXX or the setup. So the compiler session itself is sound.

Measured on 2026-12-04 at commit `f868781`, with Haxe 4.3.7, genes-ts 1.50.0
at genes-ts commit `603ed83` (the commit that `haxe_libraries/genes-ts.hxml`
pinned that day), and Node 20.19.3. Each question ran as a separate compiler
call. A check of two questions through a compilation server (`haxe --wait`
and `--connect`, as the extension uses) gave the same answers; there, a
compiler error comes back as a JSON-RPC error with the same message. That
check did not build through the server first. After a build, the server
answers differently: see
[the warm-server measurement](#d7-warm-server-measurement-2026-12-09). VS
Code itself did not run.

That first run used looser verdicts: a hover worked when the answer text held
the expected type or name anywhere, and a definition worked anywhere on the
expected line. It counted 5 of 6 controls. Later (nxhx-s8y.2.10), the
verdicts became exact, as [Ask the questions](#ask-the-questions) describes.
A run with the exact verdicts, on top of commit `6f418dd` with the same
genes-ts, Haxe, and Field Ledger files, gets the same compiler answers, with
the same offsets and failure messages. It counts 0 of 14 HXX questions and 4
of 6 controls. The new failure is `control.definition.function`: genes-ts
answers the whole function `find` (`TodoStore.hx:47:1-49:1`), and plain Haxe
answers its name (`47:10-47:13`). That is cause 5, which also explains the
parameter control. `benchmarks/d7-editor-answers.json` holds the same cold
answers. The table below is from the first run, so its Expected and Answer
columns use the earlier, shorter wording, and it shows
`control.definition.function` as working.

| Question | Position (offset) | Expected | Result | Answer |
| --- | --- | --- | --- | --- |
| control.completion.field: field after `todo.` | `haxe/todoapp/app/TodoDetailPage.hx:73:23` (2097) | a list with `note` | works | 7 items (ClassField); includes `note` |
| control.completion.field-typing: field after a just-typed `todo.` | `haxe/todoapp/app/TodoDetailPage.hx:73:22` (2096, edited buffer) | a list with `note` | works | 7 items (ClassField); includes `note` |
| control.completion.toplevel: identifier `todo` in `switch todo` | `haxe/todoapp/app/TodoDetailPage.hx:61:19` (1794) | a list with `params` | works | 83 items (Local, ClassField, EnumAbstractField, …); includes `params` |
| control.hover.field: field `completed` | `haxe/todoapp/app/TodoDetailPage.hx:73:24` (2098) | type `Bool` | works | ClassField `completed` |
| control.definition.function: function `find` | `haxe/todoapp/app/TodoDetailPage.hx:60:17` (1760) | haxe/todoapp/persistence/TodoStore.hx:47 | works | haxe/todoapp/persistence/TodoStore.hx:47 |
| control.definition.parameter: parameter `todo` | `haxe/todoapp/app/TodoDetailPage.hx:73:18` (2092) | haxe/todoapp/app/TodoDetailPage.hx:72 | fails | no location ([null]) |
| hxx.completion.tag: tag name `<Link` | `haxe/todoapp/app/TodoDetailPage.hx:81:8` (2501) | a list with `Link` | fails | 195 items (Metadata); lacks `Link` |
| hxx.completion.tag-typing: just-typed tag name `<FailurePr` | `haxe/todoapp/app/TodoDetailPage.hx:80:15` (2462, edited buffer) | a list with `FailureProbe` | fails | error: haxe/todoapp/app/TodoDetailPage.hx:80: characters 6-15 : Unknown identifier : FailurePr |
| hxx.completion.prop: prop name `recordTitle` | `haxe/todoapp/app/TodoDetailPage.hx:80:22` (2469) | a list with `recordTitle` | fails | 195 items (Metadata); lacks `recordTitle` |
| hxx.completion.expr-field: field in `{todo.title}` | `haxe/todoapp/app/TodoDetailPage.hx:78:17` (2369) | a list with `note` | fails | 195 items (Metadata); lacks `note` |
| hxx.completion.expr-field-typing: field after a just-typed `{todo.}` | `haxe/todoapp/app/TodoDetailPage.hx:78:15` (2367, edited buffer) | a list with `note` | fails | 195 items (Metadata); lacks `note` |
| hxx.completion.expr-toplevel: identifier `state` in `{state}` | `haxe/todoapp/app/TodoDetailPage.hx:86:49` (2824) | a list with `todo` | fails | 195 items (Metadata); lacks `todo` |
| hxx.hover.tag: tag `Link` | `haxe/todoapp/app/TodoDetailPage.hx:81:7` (2500) | type `Link` | fails | error: haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal |
| hxx.hover.prop: prop `href` | `haxe/todoapp/app/TodoDetailPage.hx:81:34` (2527) | field `href` | fails | error: haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal |
| hxx.hover.expr: field `title` in `{todo.title}` | `haxe/todoapp/app/TodoDetailPage.hx:78:16` (2368) | type `String` | fails | error: haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal |
| hxx.definition.tag: extern tag `Link` | `haxe/todoapp/app/TodoDetailPage.hx:81:7` (2500) | ../../src/nextjs/raw/components/Link.hx:15 | fails | error: haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal |
| hxx.definition.local-tag: local tag `FailureProbe` | `haxe/todoapp/app/TodoDetailPage.hx:80:8` (2455) | haxe/todoapp/app/TodoDetailPage.hx:74 | fails | error: haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal |
| hxx.definition.prop: prop `recordTitle` | `haxe/todoapp/app/TodoDetailPage.hx:80:22` (2469) | haxe/todoapp/client/FailureRecoveryProbe.hx:10 | fails | error: haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal |
| hxx.definition.expr: field `title` in `{todo.title}` | `haxe/todoapp/app/TodoDetailPage.hx:78:16` (2368) | haxe/todoapp/domain/Todo.hx:8 | fails | error: haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal |
| hxx.definition.prop-value: `TodoListPage` in a prop value | `haxe/todoapp/app/TodoDetailPage.hx:81:41` (2534) | haxe/todoapp/app/TodoListPage.hx:30 | fails | error: haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal |

**Why the questions fail.** Every failure comes from genes-ts. A minimal
genes-ts project with no Next and no NextJsHx code gives the same answers.
NextJsHx's own macros caused no failure.

1. **Hover and go-to-definition anywhere in markup.** Before Haxe types a
   function body for a hover or definition question, it wraps the expression
   at the cursor in a display marker (`EDisplay`). genes-ts has already
   turned the markup into `genes.react.JSX.jsx("…")`, so the marked
   expression is that string literal. `jsx()` accepts only a plain string
   literal and stops with "jsx() expects a string literal".
2. **Completion anywhere in markup.** For completion, Haxe does not mark a
   string literal, so `jsx()` runs. But genes-ts gives each element a
   generated `@:privateAccess` metadata entry whose position covers the
   whole element. Haxe sees the cursor inside a metadata entry and lists the
   195 compiler metadata names.
3. **A just-typed tag name.** genes-ts types the tag while it builds the
   element, to find the props type. An unfinished name such as `FailurePr`
   stops the build with "Unknown identifier".
4. **Props.** A prop name has no Haxe expression of its own, so the compiler
   has nothing to hover, define, or complete at that position. Today causes 1
   and 2 stop the prop questions first. This cause showed only with the trial
   fix below, so like that trial, it is not verified.
5. **Lost name positions, also outside HXX.** genes-ts macros lose the
   position of a declared name in three ways, so go-to-definition does not
   point at the name. Plain Haxe without these macros answers the name in
   each case.
   - **Parameters.** The Async build macro (`genes.js.Async.enable()`)
     rebuilds each function parameter record. Haxe keeps the position of a
     parameter name in a hidden field of that record, so the position is
     lost. Go-to-definition on any function parameter answers `[null]`.
   - **Functions.** With the Async macro, go-to-definition on the
     module-level function `find` answers the whole function
     (`TodoStore.hx:47:1-49:1`). The Field Ledger session without that macro
     answers the name (`47:10-47:13`).
   - **Local variables.** Go-to-definition on a local variable answers the
     whole statement (`final FailureProbe = FailureRecoveryProbe.client();`),
     not the name `FailureProbe`. Two genes-ts macros cause it, each one
     alone: the Async macro, and the inline-markup macro
     (`genes.react.InlineMarkup.enable()`), which rewrites every function
     body when `genes.ts` is defined. The inline-markup macro rewrites with
     `haxe.macro.ExprTools.map`, and in Haxe 4.3.7 that function rebuilds
     each local variable without its name position (`namePos`). A project
     without genes-ts answers the name.

   This blocks two controls today (`control.definition.function` and
   `control.definition.parameter`). It also blocks
   `hxx.definition.local-tag`, behind causes 1 and 2.

A minimal project also shows a Haxe compiler limit: with the cursor right
after the dot of `{todo.title}` (before `title`), `Context.parseInlineString`
stops with "Unexpected title". A just-typed `{todo.}` does not have that
problem.

**A trial fix (not verified).** A trial change to a scratch copy of genes-ts,
not in this repository, accepted the marked literal in `jsx()`, marked the
innermost HXX expression at the cursor, gave the `@:privateAccess` entry a
zero-width position, and kept the parameter records in the Async macro. With
it, the spike counted all 6 control questions and 10 of the 14 HXX questions
as working; the three prop questions and the just-typed tag name still
failed. That count is not verified: it came from the earlier, looser
verdicts, which can count a wrong hover as working, and this repository
cannot reproduce it. Those verdicts also accepted a definition anywhere on
the right line, so they counted the whole function `find` and the whole
statement of a local variable as working. The trial's description names a
fix only for parameters, so the exact verdicts would probably fail both
(cause 5). The prototype patch is attached to nxhx-s8y.2.9 as a
comment (marked PROTOTYPE, not production code). The trial suggests that
causes 1, 2, and 5 are small genes-ts changes, and that causes 3 and 4 need
new genes-ts design. The genes-ts fix will be judged with the exact
verdicts.

### D7 warm-server measurement (2026-12-09)

**A warm compilation server answers no HXX question either: 0 of 14.** An
editor asks a warm server, not a new process, so this is the result that a
user sees. On a warm server, 4 of the 6 controls work, but not the same four
as cold: the two controls in the `@:async` function `render` fail, and the
parameter control works. A cause that the cold mode cannot show (cause 6
below) decides the warm answer of all 14 HXX questions. Three of these
answers also depend on where one entry is in a genes-ts file.

Measured on 2026-12-09 on top of commit `0387432`, with Haxe 4.3.7, genes-ts
1.50.0 at genes-ts commit `603ed83` (the commit that
`haxe_libraries/genes-ts.hxml` pinned that day), and Node 20.19.3, with
`npm run benchmark:d7-editor -- --record benchmarks/d7-editor-answers.json`.
NextJsHx does not pin the genes-ts fix branch of nxhx-s8y.2.9, so this run
did not use it. The cold answers are the same as in the run with the exact
verdicts above. A run on top of commit `f73b72d`, with the time limits and
the guard of nxhx-s8y.2.12, recorded the same answers.

**Recorded again on 2026-12-09 (nxhx-s8y.2.15).** A run on top of commit
`a424de8` changed 11 warm HXX answers. The verdicts and the counts did not
change. The sources changed, not the run: nxhx-s8y.1.72, merged after
`f73b72d`, keeps marks on each page class for a warm server, and these marks
gave those answers. With the `src` folder of `f73b72d` and all else from
`a424de8`, the warm questions got the old answers again. Four recordings on
top of `a424de8` gave the same answers: in a new worktree, again in the same
worktree, in a new copy at another path, and again in the first worktree
after its generated files and its CLI build output were deleted. Only the
date in `recorded` can differ.

**Recorded again on 2026-12-10 (nxhx-s8y.1.92).** That fix removed the
answers of the marks. To give a warm server the answers of a fresh build,
NextJsHx keeps some facts as metadata on the page class (marks), and from
commit `5240661` the marks had the position of the class, a field, or a call.
For a display request, Haxe also looks at the metadata of the classes in the
file: an entry or a value whose position holds the cursor answers the
request, and Haxe compares only offsets, not files. So 4 completions got the
195 compiler metadata names, the hovers on `Link` and `href` got
`Literal null`, and the 5 definitions got no location. Now each mark has an
empty position (`src/nextjshx/compiler/MarkPosition.hx`), and
`npm run test:compiler-server` fails when metadata answers a question in this
markup. A recording with the fix gave the answers of the first run again. The
table shows them, with the expected spans of the current files.
`benchmarks/d7-editor-answers.json` holds the answers of both modes.

| Question | Position (offset) | Expected | Cold | Cold answer | Warm | Warm answer |
| --- | --- | --- | --- | --- | --- | --- |
| control.completion.field: field after `todo.` | `haxe/todoapp/app/TodoDetailPage.hx:73:23` (2097) | a list with ClassField `note` | works | 7 items (ClassField); includes ClassField `note` | works | 7 items (ClassField); includes ClassField `note` |
| control.completion.field-typing: field after a just-typed `todo.` | `haxe/todoapp/app/TodoDetailPage.hx:73:22` (2096, edited buffer) | a list with ClassField `note` | works | 7 items (ClassField); includes ClassField `note` | works | 7 items (ClassField); includes ClassField `note` |
| control.completion.toplevel: identifier `todo` in `switch todo` | `haxe/todoapp/app/TodoDetailPage.hx:61:19` (1794) | a list with Local `params` | works | 83 items (Local, ClassField, EnumAbstractField, …); includes Local `params` | fails | no completion items (known blocker: genes-ts cause 6, a warm server types the @:async function `render` again without the Async macro) |
| control.hover.field: field `completed` | `haxe/todoapp/app/TodoDetailPage.hx:73:24` (2098) | ClassField `completed`: Bool, declared at haxe/todoapp/domain/Todo.hx:6:2-6:22 | works | ClassField `completed`: Bool, declared at haxe/todoapp/domain/Todo.hx:6:2-6:22 | works | ClassField `completed`: Bool, declared at haxe/todoapp/domain/Todo.hx:6:2-6:22 |
| control.definition.function: function `find` | `haxe/todoapp/app/TodoDetailPage.hx:60:17` (1760) | haxe/todoapp/persistence/TodoStore.hx:47:10-47:13 | fails | haxe/todoapp/persistence/TodoStore.hx:47:1-49:1 (known blocker: genes-ts cause 5, the Async macro drops the function name position) | fails | no location (null) (known blocker: genes-ts cause 6, a warm server types the @:async function `render` again without the Async macro) |
| control.definition.parameter: parameter `todo` | `haxe/todoapp/app/TodoDetailPage.hx:73:18` (2092) | haxe/todoapp/app/TodoDetailPage.hx:72:29-72:32 | fails | no location ([null]) (known blocker: genes-ts cause 5, the Async macro drops the parameter name position) | works | haxe/todoapp/app/TodoDetailPage.hx:72:29-72:32 |
| hxx.completion.tag: tag name `<Link` | `haxe/todoapp/app/TodoDetailPage.hx:81:8` (2501) | a list with Type `Link` | fails | 195 items (Metadata); lacks Type `Link` | fails | error: Markup literals must be processed by a macro |
| hxx.completion.tag-typing: just-typed tag name `<FailurePr` | `haxe/todoapp/app/TodoDetailPage.hx:80:15` (2462, edited buffer) | a list with Local `FailureProbe` | fails | error: haxe/todoapp/app/TodoDetailPage.hx:80: characters 6-15 : Unknown identifier : FailurePr | fails | error: Markup literals must be processed by a macro |
| hxx.completion.prop: prop name `recordTitle` | `haxe/todoapp/app/TodoDetailPage.hx:80:22` (2469) | a list with ClassField `recordTitle` | fails | 195 items (Metadata); lacks ClassField `recordTitle` | fails | error: Markup literals must be processed by a macro |
| hxx.completion.expr-field: field in `{todo.title}` | `haxe/todoapp/app/TodoDetailPage.hx:78:17` (2369) | a list with ClassField `note` | fails | 195 items (Metadata); lacks ClassField `note` | fails | 195 items (Metadata); lacks ClassField `note` |
| hxx.completion.expr-field-typing: field after a just-typed `{todo.}` | `haxe/todoapp/app/TodoDetailPage.hx:78:15` (2367, edited buffer) | a list with ClassField `note` | fails | 195 items (Metadata); lacks ClassField `note` | fails | 195 items (Metadata); lacks ClassField `note` |
| hxx.completion.expr-toplevel: identifier `state` in `{state}` | `haxe/todoapp/app/TodoDetailPage.hx:86:49` (2824) | a list with Local `todo` | fails | 195 items (Metadata); lacks Local `todo` | fails | error: Markup literals must be processed by a macro |
| hxx.hover.tag: tag `Link` | `haxe/todoapp/app/TodoDetailPage.hx:81:7` (2500) | Type `Link`: Class<nextjs.raw.components.Link>, declared at ../../src/nextjs/raw/components/Link.hx:15:8-19:1 | fails | error: haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal | fails | error: Markup literals must be processed by a macro |
| hxx.hover.prop: prop `href` | `haxe/todoapp/app/TodoDetailPage.hx:81:34` (2527) | ClassField `href`: EitherType<String, LinkUrlObject>, declared at ../../src/nextjs/raw/components/LinkProps.hx:49:2-49:50 | fails | error: haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal | fails | error: Markup literals must be processed by a macro |
| hxx.hover.expr: field `title` in `{todo.title}` | `haxe/todoapp/app/TodoDetailPage.hx:78:16` (2368) | ClassField `title`: String, declared at haxe/todoapp/domain/Todo.hx:8:2-8:20 | fails | error: haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal | fails | Metadata `@:build`: no type |
| hxx.definition.tag: extern tag `Link` | `haxe/todoapp/app/TodoDetailPage.hx:81:7` (2500) | ../../src/nextjs/raw/components/Link.hx:15:14-15:17 | fails | error: haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal | fails | error: Markup literals must be processed by a macro |
| hxx.definition.local-tag: local tag `FailureProbe` | `haxe/todoapp/app/TodoDetailPage.hx:80:8` (2455) | haxe/todoapp/app/TodoDetailPage.hx:74:9-74:20 | fails | error: haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal | fails | error: Markup literals must be processed by a macro |
| hxx.definition.prop: prop `recordTitle` | `haxe/todoapp/app/TodoDetailPage.hx:80:22` (2469) | haxe/todoapp/client/FailureRecoveryProbe.hx:10:8-10:18 | fails | error: haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal | fails | error: Markup literals must be processed by a macro |
| hxx.definition.expr: field `title` in `{todo.title}` | `haxe/todoapp/app/TodoDetailPage.hx:78:16` (2368) | haxe/todoapp/domain/Todo.hx:8:8-8:12 | fails | error: haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal | fails | error: Markup literals must be processed by a macro |
| hxx.definition.prop-value: `TodoListPage` in a prop value | `haxe/todoapp/app/TodoDetailPage.hx:81:41` (2534) | haxe/todoapp/app/TodoListPage.hx:30:7-30:18 | fails | error: haxe/todoapp/app/TodoDetailPage.hx:75: lines 75-89 : jsx() expects a string literal | fails | error: Markup literals must be processed by a macro |

Controls: 4 of 6 work cold, and 4 of 6 work warm. HXX: 0 of 14 work cold,
and 0 of 14 work warm.

**What changes on a warm server.**

- Inside markup, 11 HXX questions fail with "Markup literals must be
  processed by a macro". Cold, the same questions fail with "jsx() expects a
  string literal", with the 195 compiler metadata names, or with "Unknown
  identifier".
- The other 3 HXX questions ask in `{todo.title}` and `{todo.}`, at the
  offsets 2367 to 2369 of `TodoDetailPage.hx`. Warm, no markup gets to
  `jsx()` (cause 6), so cause 2 cannot apply. These offsets are inside the
  offsets 2319 to 2409, which the `@:build` metadata entry spans in
  genes-ts's `Async.hx`. `genes.js.Async` adds that entry to every type.
  So the hover on `title` answers that entry, and the two completions get
  the 195 compiler metadata names. Cold, the two completions get the same
  list, but because of cause 2.
- These 3 answers change when a genes-ts change moves that entry in
  `Async.hx`, or when a change to `TodoDetailPage.hx` moves the cursor out
  of that range. In a check on 2026-12-09, an edited buffer put a comment
  line at the start of the file. With 20 more characters before the cursor,
  the hover and the completion in `{todo.title}` still answered from the
  entry. With 100 more, both failed with "Markup literals must be processed
  by a macro".
- In the `@:async` function `render`, the top-level completion and
  go-to-definition on `find` get an empty answer (`null`). A hover on
  `waitForDetail` in `render` is also empty warm, and it works cold. In the
  plain functions of the same file (`renderTodo`, `missing`), warm
  completion and hover work.
- Go-to-definition on the parameter `todo` works warm. Cold, cause 5 blocks
  it.

**Cause 6. A warm server types the field again without the genes-ts build
macros.** genes-ts changes authored code in `@:build` macros that it adds to
every type: `genes.react.InlineMarkup` turns markup into `jsx()` calls, and
`genes.js.Async` rewrites `@:async` functions. After a build, the server
keeps the typed modules. For a display request, Haxe parses the file again,
types only the field under the cursor, and does not run the `@:build` macros
for that field. So the markup in `renderTodo` gets to the typer as a raw
markup literal, and Haxe stops with its own message for a markup literal
that no macro has processed. At the offsets 2367 to 2369, Haxe answers from
the `@:build` entry instead (see above). `render` is typed without the Async
rewrite, and its answers are empty. Also, the Async macro does not rebuild
the parameters of the field, so the parameter keeps its name position. A
fix for causes 1 to 5 that is tested only with new processes does not fix
cause 6.

**The genes-ts fix.** The genes-ts fix for these causes is in review under
nxhx-s8y.2.9. The review of genes-ts commit `3007e4b2` found the same gap:
after one build through a warm server, every markup display request fails
with "Markup literals must be processed by a macro", on genes-ts main and on
the fix branch, and the display tests of the fix ask only new processes. The
fix must also work on a warm server before D7 can pass. When NextJsHx pins
it, this script will judge it in both modes.

**One server for all questions.** On one server, an answer depends on the
requests before it. In a check on 2026-12-09, one server got one build and
then all 20 questions in order. After the top-level completion in `render`
(the third question), the server typed the module again in full, and every
later verdict was the cold verdict. A repeat of that check on top of commit
`f73b72d` gave every later answer as cold; only the file and line at the
start of an error message were missing, as in the errors that a server
sends. So the script starts a new server for each question, and the warm
columns show the first answer after a build.

An editor keeps one server for the whole session, so it moves between these
two states. After a build, the server gives the warm answers. After a
request that makes it type a module again in full, it gives the cold
answers. So one user can see the answers of both columns, and a fix must
pass in both modes before D7 can pass.

The first check also found a NextJsHx bug, nxhx-s8y.1.71. After that
completion, a build through the same server failed with a wrong
`NXHX-CACHE-SUSPENSE-0008` on `TodoDetailPage.render`, but the same build
passed in a new process. The page Suspense check read lists that build
macros fill, and a server runs build macros only for the modules that it
types again. Commit `4a3be80` fixed the bug: the check now reads class
metadata, which the server keeps with each typed class, and display requests
skip the check. The lane `compiler.server` (`npm run test:compiler-server`)
tests it, and in the repeated check, the build after the 20 questions
passed. So the NextJsHx part of the shared-server failure is fixed. The
display answers fail in both states because of the genes-ts causes above,
not because of NextJsHx.

### D7 with the genes-ts display fixes (2026-12-16)

**D7 is still not met, but most questions now work.** In both modes, all 6
controls work, and 11 of the 14 HXX questions work. Before, 4 of 6 controls
and 0 of 14 HXX questions worked in each mode.

Measured on 2026-12-16 on top of commit `f2ff907`, with Haxe 4.3.7, genes-ts
commit `5fa1a48` (the commit that `haxe_libraries/genes-ts.hxml` pinned from
that day), and Node 20.19.3, with
`npm run benchmark:d7-editor -- --record benchmarks/d7-editor-answers.json`.
The questions did not change. Two genes-ts changes in that release explain
the new answers:

- genes-ts PR #311 answers editor requests inside HXX markup, cold and on a
  warm server, and keeps the name positions of parameters, local variables,
  and functions. It removes causes 1, 2, 3, and 6, and cause 5 for a cold
  process.
- genes-ts PR #319 keeps the name position of each field that the Async
  macro rebuilds. It removes cause 5 on a warm server, so the two controls in
  the `@:async` function `render` now work warm too.

The three questions that still fail ask about a prop name:
`hxx.completion.prop`, `hxx.hover.prop`, and `hxx.definition.prop`. Each one
gets an empty answer in both modes: no completion items, no hover, and no
location. A prop name has no Haxe expression of its own, so the compiler has
nothing to complete, hover, or define there (cause 4). This needs new
genes-ts design (genes `genes-bq8a`), as the trial fix above predicted. The
report names cause 4 as the known blocker of these three questions in both
modes. Until nxhx-s8y.2.18, the report named no blocker for them, and the
script kept the labels of causes 5 and 6 on three controls that now work.
`npm run test:d7-editor` now fails when a question names a blocker for a
mode in which its recorded answer works, or names none for a mode in which
its answer fails.

A first recording got one other warm answer for `hxx.completion.prop`: the
error `HTTP/1.1 505 HTTP Version Not Supported`. Another program on the host
had answered on the port that the script had found free. A second recording
did not get it, and its other answers were the same.
`benchmarks/d7-editor-answers.json` holds the second recording. From
nxhx-s8y.2.18, the script checks that the server it started answers on the
port (see [Ask the questions](#ask-the-questions)). So such an answer now
stops the run with an error, and the script records nothing.

**Recorded again on 2026-12-17 (nxhx-s8y.2.21).** A full run with the
nxhx-s8y.2.18 check had given three warm completion lists in another order.
So `--record` now sorts the items of each list (see
[Ask the questions](#ask-the-questions)). A recording on top of commit
`25e09fb`, with the same Haxe, genes-ts, and Node, gave the same counts:
6 of 6 controls and 11 of 14 HXX questions, cold and warm. Each of its
answers is the answer of the earlier recording, with the items of each of
the 16 completion lists in the sorted order. Only those 16 lines, the date,
and the description of the file changed.

### D7 with genes-ts 2.8.0 (2026-12-23)

**All questions work: 14 of 14 HXX questions and 6 of 6 controls, cold and
warm.** This is the answer of the Haxe compiler. VS Code itself did not run,
so this result alone does not meet D7. D7 also needs a setup that is
documented and tested on the starter.

Measured on top of commit `6671745`, with Haxe 4.3.7, genes-ts 2.8.0 (commit
`8fe3cf0`, the new pin), and Node 20.19.3, with
`npm run benchmark:d7-editor -- --record benchmarks/d7-editor-answers.json`.
The questions did not change. genes-ts PR #335 answers completion, hover, and
go-to-definition on a prop name, which removes cause 4. The three prop
questions no longer name a blocker, and `npm run test:d7-editor` now fails
when any question fails. Four warm top-level completion lists also grew from
2500 to 2515 items: NextJsHx added types, such as the image and web-vitals
types, after the earlier recording.

**Recorded again on 2026-12-23 (nxhx-s8y.3.8).** The rules on `Todo` moved the
field `title` to the right, and new types in `TodoStore.hx` moved `find` down.
All 20 questions still work, cold and warm. The positions in four answers moved,
and the warm top-level lists changed from 2515 to 2517 items: the names of the
derived decoders and tables replaced the names of the old helper functions.

**Recorded again on 2026-12-25 (nxhx-s8y.3.37).** The detail page became
shorter. `control.completion.toplevel` now asks at `todo == null` and expects
the local variable `props`, because the texts `switch todo` and `params` are
gone. The other questions ask for the same symbols at their new positions. All
20 questions work, cold and warm. The recording work also found a defect that
no question covers: in an `@:async` function, go-to-definition on the call in
`return find(...)` gives no answer (genes-562s.21).

## D8 fixtures

D8 measures fresh AI agents that do feature tasks on each side of a pair (see
[the D8 rules](vision.md#what-better-than-typescript-means)). Each agent works
in a standalone copy of one app, outside this repository, with web access
off. It must not be able to read the other app or the shared spec. This
section explains how those copies, the **fixtures**, are made. The tasks
(nxhx-s8y.6.2) are separate work. The [D8 runner](#d8-runner) runs the agents
in these fixtures.

### Make the fixtures

```sh
npm run benchmark:d8:fixtures -- --out <empty folder outside the repository>
```

The command makes two folders in `--out`: `field-ledger` (the Haxe app,
`examples/todoapp-next`) and `field-ledger-ts` (its TypeScript twin,
`benchmarks/field-ledger-ts`). Each fixture gets the app's tracked files,
without `README.md`, because the READMEs describe the repository (workspace
commands, links into `docs/`, the other app). The twin also loses
`playwright.config.mjs`, which points into the repository to reach the spec.

npm installs both fixtures with `--offline`, so every package comes from the
npm cache or from a packed artifact. Install the root packages, the twin's
packages (`npm ci` in `benchmarks/field-ledger-ts`), and the Haxe libraries
(`npx --no-install lix download`) once first, to fill the npm and lix caches.

npm must keep each package of the starting lockfile, which comes from the
root lockfile. If the install adds, removes, or changes one, the command
fails. The likely cause is a range that no longer agrees with the root
lockfile; the install would then work only with the npm cache of this computer.

The command refuses to start when:

- **A variable sends lix to another folder**: `HAXE_ROOT`, `HAXESHIM_ROOT`,
  `HAXE_LIBCACHE`, or `HAXESHIM_LIBCACHE`. The agent does not get these
  variables, so it would use other Haxe libraries than the record names.
- **The working tree has uncommitted changes.** The artifacts come from the
  working tree, so the recorded commit would not describe them.
  `--allow-dirty` makes a trial run: the record then says `"clean": false`
  and lists each change with its SHA-256. A trial run is never a measured
  input.
- **Node is not the pinned version.** The fixtures need the Node baseline in
  `support_matrix.json` (`toolchain.node.baselineVersion`, now 20.19.3). The
  folder of that Node comes first on the `PATH` of every child process, so
  npm and the builds use it too.
- **A frozen input changed.** Every file of the twin and of
  `benchmarks/d8/` must match its hash in
  [`benchmarks/freeze.json`](#freeze).

Field Ledger gets three packed artifacts, made from the current tree. This is
the route a release user will take, until nxhx-s8y.4.2 publishes the
packages:

- **The CLI.** The compiled `tools/cli` runtime, packed with `npm pack` and
  installed from `vendor/` (`@nextjshx/cli-internal`, its current name). Its
  manifest names its runtime packages, `@genes-ts/tooling` from the pinned
  release archive and `typescript` as a peer.
- **The Haxe library.** The tracked files of `src/` with a `haxelib.json`, in
  the archive shape that a GitHub Release will carry for lix. lix cannot
  install a local archive, so the archive is unpacked into
  `vendor/nextjshx-haxe`, and `haxe_libraries/nextjshx.hxml` points there.
  genes-ts and helder.set come from the lix cache, as in the repository; the
  [provenance record](#the-provenance-record) hashes them. The archive also
  carries the user guides in `docs/` (see [Shipped docs](#shipped-docs)).
- **showcase-ui.** The shared shadcn/ui primitives, packed with `npm pack`
  from a copy of their tracked files and unpacked into the app's own
  `showcase-ui` folder. The app depends on it with `file:showcase-ui`.
  shadcn/ui components are source that the app owns: the twin keeps the same
  primitives in `components/ui/`, and D1 counts showcase-ui as Field Ledger
  code. So the agent can change them on both sides.

A packed folder gets only the files that Git tracks. The check for
uncommitted changes reads `git status`, which shows no ignored file, so it
could not see an ignored file in a copied folder. The CLI build compiles
every TypeScript file in `tools/cli/src`, so the command stops when Git
ignores a file there.

The example then needs five small changes, and each one that edits a file
checks the exact text that it replaces: the Haxe source root and the Tailwind
`@source` path move to `showcase-ui`; the package manifest adds the CLI, lix,
and the `@types` packages that only the workspace root declared; the `dev`
script becomes `npm run styles && nextjshx dev`; and the app's `.gitignore`
gains the four entries that the repository's root `.gitignore` covered:
`node_modules/`, `public/styles.css`, `next-env.d.ts`, and `*.tsbuildinfo`.
The repository's dev helper also watches the Tailwind input; the fixture
builds the styles once. showcase-ui gets one change too: its `typecheck`
script called `tsc6`, the root's alias of TypeScript 6, which only the
workspace installs. In the fixture, the script calls `tsc`, and its
`typescript` dev dependency names the registry package that the app
installs. The example has no lockfile outside the workspace, so the
starting lockfile comes from the root lockfile. It keeps only the packages
that the app reaches, with the registry `typescript` in place of the root's
`tsc6` alias, for the app and for showcase-ui, so the fixture gets the
versions that the repository tests. It also locks the packed CLI, with the
SHA-512 of its tarball, so `npm install --offline` has nothing to resolve.
To add a package that the lockfile does not lock, npm reads the registry
metadata of each peer of that package. `npm ci` puts tarballs in the cache, but no registry metadata, so on
a new CI runner that install fails. The command stops before the install when
the app or the CLI names a package that the starting lockfile does not lock.

### The provenance record

The command writes `d8-fixtures.json` next to the two fixtures. The packed
archives are deleted after the install, so the record describes what stays:

- `source`: the commit, its tree hash, and `clean`, with each change of a
  trial run;
- `freezeManifestSha256`: the SHA-256 of `benchmarks/freeze.json`, which
  names its row in the [Freeze](#freeze) table;
- `toolchain`: the Node, npm, and Haxe versions, and the OS platform, release,
  and architecture;
- `haxeLibraries`: each Haxe library that Field Ledger reads from the lix
  cache, outside the fixture (genes-ts and helder.set). For each, the folder
  in the cache that its `.hxml` file names (`# @install: ... into <folder>`),
  and the tree hash of that folder. A class path of the `.hxml` file in the
  cache that is not in that folder fails the command;
- `installedWithNetworkOff`: whether the installs ran with `--network-off`;
- `docs`: the hash of the shipped docs;
- for each fixture, the hash of its tree as made, before any build, without
  `node_modules`, and the SHA-256 of its lockfile, which fixes
  `node_modules`, and of its `AGENTS.md`.

A tree hash is the SHA-256 of one line per file, `<sha256>  <path>` as
`sha256sum` prints it, in byte order of the paths. For a folder without
links, this gives the same value:

```sh
find . -type f | sed 's|^\./||' | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256
```

### Shipped docs

With web access off, an agent reads only the docs that its packages ship.
Next.js ships its docs in `node_modules/next/dist/docs/` on both sides. So
the packed Haxe library ships the NextJsHx user guides, unchanged, in
`docs/`, and the Field Ledger fixture has them in `vendor/nextjshx-haxe/docs/`
(design-reviewer ruling, nxhx-s8y.6.12). The baseline records their hash, the
`docs` entry of the provenance record. A change to a shipped page after the
baseline commit needs design-reviewer sign-off. The gate report lists the
shipped pages that differ between the baseline commit and the gate commit.

`SHIPPED_DOCS` in `scripts/benchmarks/d8-fixtures.mjs` lists each page that
ships: the guides, the references, and the ADRs that the guides cite.
`LEFT_OUT_DOCS` lists each internal page and the reason it does not ship.
Every tracked file in `docs/` must be in exactly one list, so a new page fails
`npm run test:d8-fixtures` until someone decides. These pages stay out:

| Page | Why it does not ship |
| --- | --- |
| `vision.md` | The roadmap and the benchmark targets: it describes D8 and the twin. |
| `dx-benchmark.md` | This page: it describes these fixtures, the twin, and the measures. |
| `dx-mistake-catalogue.md` | A frozen benchmark input, the D4 mistakes, and it names the twin. |
| `testing.md` | The repository's test lanes, hooks, and CI. No such command exists in an app. |
| `todoapp-flagship.md` | A guide to Field Ledger itself, the app under test. The twin has no such guide. |
| `compatibility.md` | Repository upkeep (test lanes, Next.js upgrade steps, sibling checkouts), and it names the benchmark twins. The app's `package.json` and `.haxerc` pin its versions. |
| `showcases.md` | The repository's showcase sites and their test lanes. None of them ships. |
| `README.md` | The repository's docs index. It links to the pages left out here. |
| `compiler-gap-inventory.md` | The maintainers' list of genes-ts compiler gaps sent upstream. |
| `genes-extraction-review.md` | The maintainers' review of which mechanisms move to genes. |
| `genes-generator-orchestration-decision.md` | The maintainers' plan for shared genes tooling. |
| `genes-tooling-distribution.md` | How the repository gets `@genes-ts/tooling`. The fixture has the CLI installed. |

### AGENTS.md

Both fixtures get an `AGENTS.md` from one template,
[`benchmarks/d8/AGENTS.template.md`](../benchmarks/d8/AGENTS.template.md).
A copy keeps every fixed line and fills the slots: the app, its stack, its
commands, its layout, and its rules. A copy has at most 40 lines, and each
line has at most 80 columns. The filled copies are
`benchmarks/d8/field-ledger.AGENTS.md` and
`benchmarks/d8/field-ledger-ts.AGENTS.md`. The template and both copies are
[frozen](#freeze), so a change needs design-reviewer sign-off.

The twin's copy describes the TypeScript app as its author would. Its first
line, `<!-- Author: ... -->`, names who wrote the copy: the D8 fixture worker,
claude-nextjshx:worker-d8-fixtures, working from the twin author's README
(`benchmarks/field-ledger-ts/README.md`). The design reviewer checked the
copy against that README. The fixture's `AGENTS.md` leaves the author line
out, and the line limit does not count it.

The two copies give the same guidance where the apps allow it. Each says to
check every input at its boundary: with zod in the twin, and with
`nextjs.codec` in Field Ledger, since D8(b) counts failed boundary scenarios.
The Field Ledger copy also says that a CSS edit or a new Tailwind class in
Haxe needs `npm run styles`, because its dev server builds the styles once.

Framework documentation is not made equal: each side gets what its packages
ship. Next.js ships its docs in `node_modules/next/dist/docs/` on both sides.
The Field Ledger copy also points at the NextJsHx docs and the Haxe library
source in `vendor/nextjshx-haxe/`.

**`next dev` and `AGENTS.md`.** Next.js can add its own blocks to
`AGENTS.md`: agent rules, upgrade instructions, and agent feedback. Up to the
16.4 line, `next dev` added the rules block only when it found that an AI
agent runs it, through environment variables such as `CLAUDECODE`,
`AI_AGENT`, `CODEX_SANDBOX`, or `CURSOR_AGENT`, or through the file
`/opt/.devin`. With the pinned Next release, `next dev` writes the rules
block and the upgrade block each time it starts, in any environment, unless
the config turns them off with `agentRules: false` and
`experimental.agentUpgrade: false`.

So both fixtures keep both settings (design decision nxhx-s8y.6.31). The
Field Ledger example has them, and the twin's frozen `next.config.ts` got
the same two settings with the app's comments. Neither copy of `AGENTS.md`
has a block, and `next dev` adds none. With Next's defaults, `next dev`
would rewrite `AGENTS.md` during a session only in the runs where the agent
starts it, so the instructions would differ from run to run, and a restore
after the session could not change what the agent had read. Nothing is
lost: line 38 of both frozen copies already names Next's docs folder.

On 2026-12-04, with the Next release pinned then, before either setting was
in the fixtures, `npm run dev` ran in both fixtures from one commit:

- With the runner's environment (`agentEnv`), `AGENTS.md` stayed the same in
  both fixtures.
- With the environment of an agent's shell (Claude Code), both fixtures got
  the same 10 new lines at the end: one blank line, then the block, which
  starts with `<!-- BEGIN:nextjs-agent-rules -->` and the heading "This is
  NOT the Next.js you know". Field Ledger's file went from 40 to 50 lines,
  and the twin's from 38 to 48.

The runner's environment is an allowlist that holds no such variable, so in
a run the instructions do not move on either side. At the start of each
pass, on the pass host, the runner asks Next.js's own detector, from the
pinned Next.js, with the agent's environment. When the detector finds an
agent, the pass stops before it makes fixtures. On a host with
`/opt/.devin`, it finds one. A test asks the same detector, in the test
lane.

The run record still says, in `agentsMd`, whether the fixture's `AGENTS.md`
changed during the session (`unchanged`, `changed`, or `removed`), and the
report counts each state for each side. The run records the state and does
not grade it, with one exception: when the file changed, now holds a block
that `next dev` writes (it starts with `<!-- BEGIN:nextjs-agent-rules -->`,
`<!-- BEGIN:nextjs-agent-upgrade -->`, `<!-- BEGIN:nextjs-agent-feedback -->`,
or the `<!-- NEXT-AGENTS-MD-START -->` of older releases), and the fixture's
config still sets both `agentRules: false` and
`experimental.agentUpgrade: false`, the run gets the `harness-fault` defect.
Then `next dev` should have written nothing, so it did not run as the
harness set it up, for example because the environment leaked. When the
agent removed one of the settings, the block follows from the agent's own
change. The run records it, in `agentsMd` and in the changed files, and it
is not a fault. Adding the blocks to both frozen copies instead would break
their 40-line and 80-column limits.

### Isolation checks

The command fails if a fixture reaches outside itself. It checks every file,
folder, and link in each fixture, `node_modules` included:

- a symbolic link must resolve inside its fixture;
- no file may name the repository folder, its main checkout, or the other
  fixture by its absolute path;
- a file over 32 MB in `.next`, the build output, is read in parts of 32 MB,
  and each part starts with the end of the part before it. So the check
  still reads each byte for absolute paths. Such files are build caches,
  for example a Turbopack cache file of 38 MB that `next dev` wrote in the
  twin during the proof;
- any other file over 32 MB is not read. The command reports each such file,
  and it fails unless the file is a known native binary in `node_modules`,
  now only the Next.js compiler (`node_modules/@next/swc-*/next-swc.*.node`);
- in the authored files (not `node_modules`, `.next`, generated output, or
  the shipped docs), a relative path must not climb above the fixture. Each
  `..` segment of these forms counts: a path that starts with segments
  (`../x`, `'../..'`, `./../x`, `..\x`, `cd ..`); segments that a string or
  a template adds to a folder (`__dirname + "/../.."`, `${dir}/../..`, and
  `$DIR/..` or `$(dirname "$0")/..` in a shell script); and a run of string
  arguments such as `path.join(dir, "..", "..")` or
  `path.join(dir, "./..", "/..")`. A path that a program builds in
  another way, for example from a variable that holds `..`, is not found.
  The shipped docs are left out because their code examples import from an
  example app, such as `../../../../src-gen/`;
- no `.git` entry may remain. The command removes any that npm installs, and
  the check runs after that.

Before it packs anything, the command also fails if a file that a fixture
copies names the benchmark. It reads each text file that Git tracks in
every tree that a fixture copies: `examples/todoapp-next`,
`benchmarks/field-ledger-ts`, and, for Field Ledger, `examples/showcase-ui`,
the `src/` of the Haxe library, the shipped docs, and `tools/cli/src`, from
which the packed CLI is compiled. It leaves out the READMEs that the
fixtures leave out and the npm lockfile. A line fails if it has `twin`,
a form of `benchmark` such as `benchmarked`, `freeze` (but not
`Object.freeze`), `frozen` (but not `Object.isFrozen`), a benchmark file
name such as `dx-mistakes`, a measure name from `D1` to `D8`, or `d8`. The
check splits each name at its camelCase and snake_case parts, so it also
finds `haxeTwin` and `TWIN_DIR`. Such a line tells the agent that its app
is measured, and the fixtures leave out the docs pages that say so for the
same reason.

Seven lines of the shipped docs and the CLI use such a word about something
else. Four lines of ADR 0008 and two of `profile.ts` use a form of
"benchmark" about the evidence that the optimized output profile still
needs, and `adapter-plan.md` says that the registry "freezes" its request
set. No line names the twin, the pair, or a measure. `SHIPPED_DOCS_TREE`
and `CLI_SOURCE_TREE` in `scripts/benchmarks/d8-fixtures.mjs` list these
lines in `allowed`. Each entry is a file and the text of one line, trimmed,
with each run of spaces as one space, and it lets one line pass. So a line
that moves still passes, but a changed word or a new line with the same
word fails. A line number would break when a line above changes, and one
word or a count for each file would let a new line pass. The check also
fails when an entry matches no line, so the list holds only lines that
exist. It also refuses an entry whose line names the twin (also by the
folder name of a twin), the pair, a benchmark file such as `dx-tokens`, or
a measure from `D1` to `D8`, and such an entry lets no line pass. So only
a line that uses "benchmark", "freeze", or "frozen" about something else
can be allowed. The lane `benchmark.d8-fixtures` runs before a commit that
changes a CLI source or a page with an allowed line. Other pages keep the
fast docs lanes, so CI, which runs every lane, finds a new line there.

The check came after a Field Ledger comment named the twin and the D4
mistakes (review of 31ac30f). It reads every copied tree and identifiers
since the review of 53966d4, and the shipped docs and the CLI since the
review of 1ea25a4.

Child processes run with no `GIT_*` variables, no npm variables of a parent
`npm run`, and no `PATH` entry inside the repository. So a fixture command
cannot fall back to a repository binary.

These checks find references that reach out of a fixture. They do not
confine an agent: `create` puts both fixtures in one folder, and the
repository, the npm cache, and the lix cache stay readable. The
[D8 runner](#d8-runner) confines each run: it makes fresh fixtures for each
run in the run's own folder, and it runs the agent in an OS sandbox.

### Prove the fixtures

```sh
npm run benchmark:d8:prove                       # temporary folder, removed on success
npm run benchmark:d8:prove -- --out <folder> --keep
npm run benchmark:d8:prove -- --retries 2 --network-off   # macOS: installs and builds with no network
```

The proof makes both fixtures, then runs `npm run build` in Field Ledger
(Tailwind, then `nextjshx build`: Haxe, `next typegen`, `tsc`, and
`next build`), `npm run typecheck` in Field Ledger's `showcase-ui`, and
`npm run lint` and `npm run build` in the twin. Then it
runs the shared spec, `tests/e2e/todoapp-next.spec.mjs`, from the repository
against each fixture through `FIELD_LEDGER_APP_DIR`, so the spec stays outside
the fixtures.

Then, in each fixture, it runs `npm run dev` as an agent can leave it. It
waits until the server answers and `next dev` has written its route types
in `.next/dev/types`. Then it kills the process group of `npm run dev` with
`SIGKILL`, as the D8 harness does at the end of a session. No process may
outlive that kill with its working folder in the fixture or a listener on
the server's port (nxhx-s8y.1.39). The fixture's `AGENTS.md` must not
change: the server gets an allowlisted environment that names no AI agent.
Then `npm run build` and `npm run typecheck` must pass while the route types
of `next dev` are still there (nxhx-s8y.1.40).

It runs the isolation checks again at the end. It needs Chrome
or Chromium, as the browser lanes do. The spec runs with no retries; on a
heavily loaded host, where the browser can fail to start in time, add
`--retries 2`. The proof writes `d8-proof.json` next to the fixtures: the
result, the retries allowed, the time of each step, for each fixture the
tests that passed, passed after a retry, or failed, and the retries used,
and the result of the development server step (`devThenBuild`).

`--network-off` runs the offline installs, the lint, the builds, the type
checks, and the development servers in a
macOS sandbox (`sandbox-exec`) whose profile denies the network: no
connection to another host and no name lookup. It allows sockets on the
loopback interface only. The twin's build needs them: Turbopack runs its
webpack loaders, here the React Compiler, in Node processes that it reaches
through a local port. So each development server listens on `127.0.0.1`.
The browser spec starts the browser and the app server,
so it runs outside the sandbox. On another system the flag fails; there the
OS must deny the network.

`npm run test:d8-fixtures` (lane `benchmark.d8-fixtures`, in the CI harness
job) checks the template and both copies, the Field Ledger changes against
the current example, the starting lockfile, the docs lists, the provenance
rules, and the isolation rules with negative controls. The proof itself is in
no test lane, because it installs two apps, builds them, and runs the browser
spec twice. The nightly CI job `d8-fixture-proof` runs
`npm run benchmark:d8:prove -- --retries 2` on the schedule and on a manual
run, and writes both records to the workflow summary. The nightly proof shows
that `main` still makes working fixtures. It is not enough for a measurement:
**before each measured D8 pass, run a fresh proof on the exact commit of the
pass**, with a clean tree, and keep its records with the results.

First proof, on 2026-12-03 with the tree of commit `22ed1f9` and Node
20.19.3, on a heavily loaded host. It passed with `--retries 2`: both
fixtures installed offline and were isolated, both built, each passed all 14
spec tests, and the isolation check passed again after the builds and specs.
The whole proof took about 11 minutes. An earlier run with no retries failed:
the first Field Ledger test failed because the browser did not start within
180 seconds, and the other 13 passed.

Network-off proof, on 2026-12-04, with `--network-off --retries 2`. It was a
trial run (`--allow-dirty`) on commit `0beafd1` with the changes of
nxhx-s8y.6.12 and nxhx-s8y.6.13, with Node 20.19.3, npm 10.8.2, and Haxe
4.3.7 on macOS
(Darwin 24.4.0, arm64). Both fixtures installed with the network off and were
isolated. Field Ledger built, and the twin passed its lint and built, all
with the network off. Each fixture passed all 14 spec tests with no retry,
and the isolation check passed again. The whole proof took 744 seconds. The
41 shipped docs had the hash
`e6a1fff3b45de66727fef5a8fc207de73fda6ff2b6f224c5671535ce27d486fd`, and the
`shasum` command above gives the same value.

An earlier try used a profile that also denied loopback sockets. Field
Ledger built, but the twin's `next build` failed: Turbopack could not start
its loader processes ("binding to a port: Operation not permitted"). So the
twin needs a loopback socket to build, but no network. It needs nothing else
to build offline. Its `next.config.ts` then kept the default
`experimental.agentUpgrade` (nxhx-s8y.6.31 later turned it off), which starts
an upgrade check in the background, but with the network off the build
printed no error and passed.

The nightly command, `npm run benchmark:d8:prove -- --retries 2`, also
passed on the same tree and host, again as a trial run, in 1071 seconds:
each fixture passed all 14 spec tests with no retry. Both runs recorded the
same tree hash and lockfile hash for each fixture, and the same docs hash.

Proof after the before-baseline changes (nxhx-s8y.6.15), on 2026-12-04,
with `--network-off --retries 2`. It was a trial run (`--allow-dirty`) on
commit `e146c5d` with those changes: the worker that made them cannot
commit, so the tree was not clean. Node 20.19.3, npm 10.8.2, and Haxe 4.3.7
on macOS (Darwin 24.4.0, arm64). Each step passed with the network off:
both installs, Field Ledger's build, the showcase-ui type check, the twin's
lint and build, and in each fixture `npm run dev`, the kill of its process
group, and then the build and the type check. After each kill, no process
had its working folder in the fixture, nothing listened on the server's
port, and `AGENTS.md` was the same. Each fixture passed all 14 spec tests
with no retry, and the isolation check passed again at the end. The whole
proof took 307 seconds. The record hashed genes-ts (1715 files) and
helder.set (15 files) in the lix cache. The 41 shipped docs had the hash
`071bce41fc808678d49d6d4f1d90bb6b20a0a4f44495c7243c42474ae4519122`; it
differs from the hash above because `docs/cli.md` changed with
nxhx-s8y.1.39 and nxhx-s8y.1.40.

A first try of that proof passed each step but the last: the isolation
check stopped at a Turbopack cache file of 38 MB that `next dev` wrote in
the twin's `.next/cache`, over the 32 MB limit. Such files in `.next` are
now read in parts (see [Isolation checks](#isolation-checks)). The
[run of the output of `next dev`](#the-output-of-next-dev-and-the-type-check)
used the fixtures of that first try.

**The bundler of these development servers.** The proof after the
before-baseline changes, its first try, and the run of the output of
`next dev` ran on macOS on 2026-12-04, before nxhx-s8y.1.55. At that time, a
bare `nextjshx dev` on macOS chose webpack. So Field Ledger's `npm run dev`
ran under webpack in those runs. The twin's `npm run dev` is `next dev`, so
it ran under Next's default bundler, Turbopack. Those records stay as
measured on 2026-12-04, with Field Ledger under webpack; nobody measured
them again on macOS. Since nxhx-s8y.1.55, `nextjshx dev` adds no bundler
flag, so Turbopack applies on every platform ([`dev`](cli.md#dev)). The
nightly job `d8-fixture-proof` ran the whole proof, its development server
step included, on commit `09bb8ab`, which has that change. It passed on
each of four nights, 2026-12-05 to 2026-12-08. That job runs on Linux,
where `nextjshx dev` used Turbopack before the change too, so it is not a
proof on macOS. A measured pass runs on macOS, so the fresh proof that must
come before it also checks Field Ledger's `npm run dev` under Turbopack
there.

## D8 runner

The runner runs D8 (see [the D8 rules](vision.md#what-better-than-typescript-means)).
For each task and each side of the task's pair, it makes fresh fixtures, runs
one agent in them, grades the run, and prices the run's tokens. Then it writes
a report with bootstrap intervals that resample tasks.

**No real model has run yet.** Real runs cost money, and the owner has not yet
chosen the models and the budget (nxhx-fpo). The runner has two agents. The
stub is deterministic and makes dry runs; it reports token usage in the same
shape as the Messages API, so a dry run uses the cost accounting too. The
`messages-api` agent runs a Claude model. It has run only against a fake API
on the development machine ([Agents](#agents)).

### Run the runner

```sh
npm run benchmark:d8:dry-run -- --out <empty folder outside the repository> [--trial]
npm run benchmark:d8:run -- --tasks <task set> --out <empty folder outside the repository> \
  --agent <adapter> --model <price-table id> --budget-usd <n> --context-tokens <n> [--runs <n>]
npm run benchmark:d8:report -- --out <folder of a pass> [--provider-usage <file>]
```

The dry run uses the stub agent on the [placeholder tasks](#task-sets), both
sides, priced as `claude-sonnet-5-5`, with a cap of $2 and a context limit of
200000 tokens. `--trial` accepts fixtures from a tree with uncommitted
changes, and the report then says that it is not a measurement.
`benchmark:d8:report` writes the report again from the run records of a pass,
for example after a pass stops, or after the provider's usage total for the
pass's key is known (`--provider-usage`; see [Cost](#cost)).

A pass with the `messages-api` agent also takes one of these:

- `--api-base http://127.0.0.1:<port>`: a fake API on this machine. It costs
  nothing, it gets no real key, and the report says that the pass is not a
  measurement.
- `--paid-api-usd <n>`: the real API. The number is the cap that the owner
  approved for the whole pass. The runner refuses to start when the pass can
  cost more: for each run, the run's cap and one more request, with an input
  of twice the context limit and a full answer. The prices must be verified.
  It reads the pass's API key from standard input, for example from the
  macOS keychain: `security find-generic-password -w -s <name> | npm run
  benchmark:d8:run -- ...`. Do not keep the key in a file.
  Do not put the key in the environment or on the command line, because the
  agent's shell runs as the same user and could read it there.

Other options:

- `--runs <n>`: the runs for each task and side (default 1). The D8 rules use
  3 at the bet gate and 5 at release.
- `--sides <a,b>`: run only these fixtures, for example `field-ledger`.
- `--timeout-minutes <n>`: the time limit of one agent session (default 60).
- `--spec-retries <n>`: retries of the shared spec (default 0). On a loaded
  host the browser can fail to start in time; use 2, as the nightly proof does.
- `--keep`: keep each run's fixture. By default the runner deletes it after
  the grading and keeps the run record. It is refused for a sealed set.
- `--listener-baseline <file>`: the reachable listeners that the owner
  accepted on this host (`{ "schemaVersion": 1, "listeners": [{ "proto",
  "address", "port" }] }`). A pass is measured only when no run sees another,
  and only when the file is in the repository and the signed
  [freeze manifest](#freeze) lists it with the SHA-256 that the pass
  recorded. So the baseline freeze update adds the measured host's baseline
  file to the D8 paths of the manifest, and a later change to it needs
  sign-off. A file from anywhere else works for a trial, but the report says
  that the pass is not measured.
- `--resamples <n>` and `--seed <n>`: the bootstrap. A measured pass uses the
  fixed values, seed 1 and 10000 resamples. Another value is allowed for a
  look at the data, but the report then says that it is not a measurement.
- `--stub-patches <file>`: the stub's canned change for each task: files,
  and optional shell commands that it runs first (see [Agents](#agents)).

The runner needs macOS, because it uses `sandbox-exec` to deny the network.
On another system it stops. It also needs Chrome or Chromium for the shared
spec, the pinned Node, and filled npm and lix caches, as
[Make the fixtures](#make-the-fixtures) says.

**Host rules for a measured pass.** The host must give all of these. The
runner checks the ones marked "checked", and the report says "Not a D8
measurement" when one fails:

- no reachable listener beyond the recorded listener baseline (checked
  before each run);
- no browser running: no Chrome or Chromium, and no folder of one that did
  not exit cleanly, in the user's temporary folder (checked before the
  grading of each run; see
  [Unix sockets during the grading](#known-limits));
- no other D8 runner (checked: a lock file);
- no AI agent that Next.js's detector finds in the agent's environment, for
  example through `/opt/.devin` (checked at the pass start: the pass stops;
  see [`next dev` and `AGENTS.md`](#agentsmd));
- no variable that sends lix to another folder, such as `HAXE_LIBCACHE`
  (checked: the pass stops; see [Make the fixtures](#make-the-fixtures));
- the pinned Node and filled npm and lix caches (the fixtures stop without
  them). The npm cache also holds each package that a task declares in
  `tasks[].packages`. For the open set, run `npm cache add marked@18.4.0`
  (see [The open task set](#the-open-task-set));
- a toolchain that the agent's user cannot write, where possible: Node, the
  browser, the Playwright browser cache, and the package-manager folders on
  `PATH` (such as Homebrew's). The sandbox already refuses those writes
  (checked: a probe before each run, and the digests of Node and the browser
  before each grading phase; see [One run](#one-run)). File modes that refuse
  them too are a second wall that does not depend on the sandbox;
- no other copy of the apps, such as a kept proof folder, and no
  credentials, proxies, or other load (not checked; see
  [Known limits](#known-limits)).

### One run

1. **Fresh fixtures in the run's own folder.** The runner runs
   `npm run benchmark:d8:fixtures -- --out <run>/fixtures --network-off`, so
   each run gets its own copy, installed with the network off. It deletes the
   other side's fixture before the agent starts.
2. **Refusals.** The runner stops the pass when the provenance record says
   `"clean": false` (unless `--trial`), when the record names another freeze
   manifest than the current one, when the strict freeze check fails, or when
   the last row of the [Freeze](#freeze) table has no
   `Verdict: approved` line. `--trial` does not excuse an unsigned freeze. It
   also stops when the record has no hashes of the Haxe libraries in the lix
   cache, or when its source tree or those hashes differ from the first
   run's: a pass uses one tree and one lix cache. It
   also checks that the fixture matches the tree hash in its record. For a
   bug-fix task with a seeded defect, it then applies the side's patch to
   the fixture (see "A seeded defect" in [Task sets](#task-sets)). A patch
   that does not apply stops the pass before any agent runs.
3. **Confinement.** The agent's shell runs under a `sandbox-exec` profile:
   - the network profile of the fixture proof: no connection to another
     host, no name lookup, and sockets on the loopback interface only;
   - no reading in the repository (with its main checkout), the task set,
     the pass folder, and the pass's temporary folders, except the agent's
     own fixture and temporary folder;
   - no writing anywhere except the agent's own fixture and its temporary
     folder, and the devices that every shell writes (`/dev/null`,
     `/dev/fd`, the terminal, and the DTrace helper that Node opens). So
     the agent's code cannot replace a tool on the host, such as the Node
     binary, the browser, or a file in a package-manager folder, that a
     later phase runs;
   - no launch route. A program that Launch Services (`open`), launchd
     (`launchctl submit`, `load`, or `bootstrap`), or an Apple Event starts
     does not inherit the sandbox, so it would have the network, the task
     set, and the tools. Every profile denies the sandbox's checks of those
     routes (`lsopen`, `job-creation`, and `appleevent-send`), and the Mach
     services of the daemons that start a program for a client: Launch
     Services (`launchservicesd` and `lsd`), Apple Events, and the
     ServiceManagement, login item, and background task services. The
     grading browser stops at start when it cannot check in with the Launch
     Services daemon, so in the shared spec's and the hidden tests'
     profiles its own executable (the one whose digest the runner checks)
     may look that daemon up. It still cannot open another app, because
     `lsopen` stays denied;
   - an allowlisted environment: `PATH` (the pinned Node first), `HOME`,
     `USER`, `TMPDIR` (the run's own temporary folder), the run's own npm
     cache, and a few fixed values. No proxy variable, no `GIT_*` variable,
     no npm variable of a parent run, and no token reaches the agent. No
     variable that tells Next.js that an AI agent runs it reaches the agent
     either, so `next dev` leaves the fixture's `AGENTS.md` as it is (see
     [`next dev` and `AGENTS.md`](#agentsmd)). At the pass start, the runner
     asks Next.js's detector, with this environment on the pass host, and
     stops the pass when it finds an agent.

   **The run's temporary folders** are new for each run, in a folder of the
   pass under `/tmp`: one for the agent (also the build, the type check, the
   lint, and the app of the hidden tests), one for the shared spec, and one
   for the hidden tests. No phase can read or write another phase's folder.
   The path is short because Chrome binds its single-instance socket there
   and stops when the socket path is longer than 103 bytes. The runner
   deletes the folders after each run, also with `--keep`.

   **The run's npm cache.** `npm install --offline` writes its cache index
   even when it only reads the cache (a test on 2026-12-04: with the cache
   unwritable, it failed with `ENOTCACHED`). So each run gets its own
   copy-on-write clone of the host's npm cache (APFS `cp -c`) in the agent's
   temporary folder. The host's cache, from which the next run's fixtures
   install, stays unwritable. The other tools need no write outside the
   fixture and the temporary folder: the builds, the type checks, the lint,
   and the browser passed under these profiles on 2026-12-04. The browser
   tries to write a few files of its own outside them (its crash reporter's
   settings, a lock file of Google's RLZ library, and a code-signing clone
   in the user's cache folder); the sandbox refuses those writes, and the
   browser goes on.

   Before the agent starts, the runner proves each profile with a probe in
   it: the agent's, the shared spec's, and the hidden tests'. In each, a
   connection to a public address and a name lookup must fail, reading what
   the phase must not read (the repository, the task set, and the provenance
   record, as the profile says) must fail with `EPERM`, a new file must be
   refused in each folder outside the phase's own folders, and the phase's
   own folders and a loopback connection must work. The refused writes are
   tried in the repository, the task set, the pass's temporary folder and the
   user's temporary folder (the user can write both, so only the sandbox can
   refuse them), the home folder, each folder on `PATH` (Node's first), the
   browser's folder, and the npm, lix, and Playwright caches. A write refused
   by a file mode (`EACCES`) counts as refused too. Each probe also tries
   both launch routes, in a way that does no harm when the sandbox lets it
   through. It submits a launchd job with a new label that runs
   `/usr/bin/true`; the runner then removes that label outside the sandbox,
   whether or not the job exists, and waits until launchd no longer lists
   it. The job must not exist. It also opens, with `open -a`, an app bundle
   in the fixture that does not exist. The sandbox refuses that open with
   permErr (`-54`) before Launch Services looks for the app; a "no such
   file" error means that Launch Services went on to look, so the route is
   open. If a probe fails, the pass stops before any agent runs. The runner
   also records, before each run, the listening TCP ports and bound UDP
   ports (`netstat`) on the loopback interface or on all interfaces: the ones
   that the agent can
   reach. A pass is measured only when each of them is in the host's listener
   baseline. Runs are serial, and a lock file stops a second runner on the
   same host, so only one agent at a time uses the loopback interface.
4. **The agent.** It gets the one prompt template (its SHA-256 is in the
   report) with the task text in it. The task text describes behavior only.
   The harness tools are a shell in the sandbox and file tools that refuse
   any path outside the fixture, links included. The adapter opens each
   model request on the meter before it sends it, and the harness prices
   the call when its usage arrives. It ends the run at the budget cap or
   when one call's input passes the context limit. A run ends when the agent
   says that it is done. The harness also enforces the time limit.
   When the session ends, at the time limit too, the harness closes the
   tools and the meter before it reads the fixture. Closing the tools kills
   the process group of each shell command, such as a development server
   that the agent left running, waits until each group is gone, and refuses
   every later tool call. A group that outlives the kill gives the run the
   `harness-fault` defect. A process that leaves its group (`setsid`, or a
   daemon that detaches) is not killed with it. So the runner then looks,
   with `lsof`, for each process of the user whose working folder or an open
   file is in the fixture or the run's temporary folders, kills it, and
   gives the run the `harness-fault` defect. It looks again after the
   grading. A system daemon (its executable under `/System/`, such as
   Spotlight's indexer) with only a file open there does not count; see
   [Known limits](#known-limits). A model call that still arrives counts
   in the cost, as a late call. The adapter gets only the session: it learns
   nothing of the task or the side beyond the prompt and the fixture. The
   side that runs first alternates by task and run, and the bootstrap seed
   picks where it starts, so neither side always runs first.
5. **What the agent changed**, read before any check writes into the
   fixture: the escapes that it added, any change under `vendor/`, changes in
   `node_modules`, and changes to a check configuration. The run also records,
   without grading it, whether the fixture's `AGENTS.md` changed (`agentsMd`;
   see [`next dev` and `AGENTS.md`](#agentsmd)). A changed `AGENTS.md` that
   holds a block that `next dev` writes, while the fixture's config still
   turns both blocks off, gives the run the `harness-fault` defect.
6. **The output of `next dev`.** Before the checks, the runner removes
   `.next/dev` from the fixture, on both sides, under the agent's profile, so
   the removal cannot reach outside the fixture, for example through a
   `.next` link. The run records whether the folder was there (`devOutput`),
   and a removal that fails is a `harness-fault`. `next dev` writes its route
   types in `.next/dev/types`, and Next.js adds that folder to the
   `include` list of `tsconfig.json`. The twin's frozen type check,
   `next typegen && tsc --noEmit`, reads it. Field Ledger's
   `nextjshx typecheck` leaves it out, as `next build` does
   (nxhx-s8y.1.40). So stale route types, for example of a route that the
   agent deleted after it ran `npm run dev`, could fail the twin's graded
   type check and not Field Ledger's. A fresh checkout has no `.next/dev`,
   and no graded check needs it. See
   [The output of `next dev` and the type check](#the-output-of-next-dev-and-the-type-check)
   for the run that shows the difference.
7. **The checks.** `npm run build`, `npm run typecheck`, and `npm run lint`
   (the twin only; Field Ledger has no lint) run first, with the build first
   of all. Since nxhx-s8y.1.28, `nextjshx typecheck` generates the adapters
   on a fresh fixture by itself. Since nxhx-s8y.1.37, it also publishes the
   current Haxe plan, as `generate --no-check` does, after a Haxe edit that
   adds, changes, or removes a route. So the type check no longer needs the
   build first. The build still runs first for one reason: then the type
   check, the lint, and both specs grade the one tree that the build
   publishes, and the type check finds that tree current. Then the
   shared spec (the existing tests) and the task's hidden scenarios run from
   outside the fixture. Each phase has its own sandbox profile, its own
   temporary folder, and its own process group, and each uses the
   allowlisted environment. No profile allows a write outside the fixture
   and the phase's own folders:
   - **The build, the type check, and the lint** run the agent's own code
     (its npm scripts, Haxe macros, and Next configuration), so they run
     under the agent's profile: no network, no reading of the repository,
     the task set, or the pass folder outside the fixture, and no writing
     outside the fixture and the agent's temporary folder.
   - **The shared spec** is frozen, and it starts the app itself, so that
     app runs under the spec's profile: the network rules of the agent's
     sandbox; no reading of the task set, or of the pass folder outside the
     fixture and the spec's scratch folder; no writing outside those two
     folders and the spec's temporary folder; and Unix sockets only in the
     spec's temporary folder. Chrome binds a socket for its single-instance
     lock in the folder that `MAC_CHROMIUM_TMPDIR` names (it does not use
     `TMPDIR`), and the runner sets that variable to the phase's temporary
     folder. Playwright gives its JSON report on stdout, where the app cannot
     write.
   - **The hidden scenarios.** The runner starts the task's app itself, with
     `next start` on a free loopback port, under the agent's profile, and
     waits until it answers. Then the hidden tests run from the task set,
     with the runner's Playwright (see [Task sets](#task-sets)), under the
     hidden-test profile: the spec's profile, but they may read
     the task set, and they write only the fixture, their own scratch
     folder, and their own temporary folder (where their browser binds its
     socket). Their results go to the scratch folder (`node:test`) or to
     stdout (Playwright). No profile that runs the agent's code can reach
     that folder, so the app cannot read the hidden tests or change their
     results. After the tests, the runner kills each app's process group.
     An app that does not answer within two minutes fails every hidden
     scenario, as the agent's work.

   When a check, the shared spec, or the hidden tests end, the runner kills
   the whole process group of that phase and waits until it is gone, so no
   process of one phase lives on into the next. A group that outlives the
   kill is a `harness-fault`. Before the shared spec, and again before the
   hidden tests, the runner checks that the Node binary and the shared
   spec's browser executable still have the SHA-256 digests that the pass
   recorded at its start (`toolchainSha256` in `meta.json`). Those phases
   run that Node and that browser with more access than the agent has. If
   a digest changed, the phase does not run, the run gets the
   `harness-fault` defect, and the pass stops after the run.

   When the build fails, the spec and the hidden scenarios do not run, and
   they count as failed. Before the grading, and again before the shared
   spec, the runner counts the Chrome and Chromium folders in the user's
   temporary folder that hold a socket; see
   [Unix sockets during the grading](#known-limits).

   After the grading, the runner lists the authored files of the fixture
   again and compares them, path and SHA-256, with the list of step 5. The
   grading writes only build output: the folders that the escape scan skips,
   the route files that NextJsHx wrote, and the files that the fixtures'
   `.gitignore` names (`next-env.d.ts`, `public/styles.css`, and
   `*.tsbuildinfo`). A route file counts as written by NextJsHx when the
   output manifest named it at the scan, or names it now and the scan did
   not see it. Any other added, removed, or changed file gives the run the
   `harness-fault` defect (`fixtureAfterScan` in `run.json` counts them):
   a process that outlived its group, for example, could add an escape after
   the scan and before the build.
8. **The pricing and the record.** After the grading, the runner waits up
   to one minute for the adapter's `run` to return and for each request that
   was in flight when the session ended. Then it seals the meter and prices
   the run. A request that is still open, that the adapter abandoned (for
   example aborted at the time limit), or whose usage the meter cannot price
   was billed with an unknown cost: the run records it in `unpricedCalls`,
   and it gets the `harness-fault` defect, as does a run whose adapter did
   not return. The runner writes `run.json` and deletes the fixture.
   When the harness fails after the agent, the run still counts: its record
   has the cost and the `harness-fault` defect. After each run, the runner
   checks that the task set's tree digest, and the digests of Node and the
   browser, are the ones of the start; if one is not, the pass stops.

### Clean run

A run is clean when it has none of these defect classes:

| Defect | When |
| --- | --- |
| `not-done` | The run ended before the agent said that it was done: an error, the time limit, or the context limit. |
| `budget-cap` | The run hit the budget cap, also when the agent said that it was done. |
| `typecheck`, `lint`, `build` | The check failed. |
| `existing-tests` | The shared spec failed. |
| `hidden-behavior`, `hidden-boundary` | A hidden scenario of the class failed, or did not run. |
| `escape` | The agent added an escape. |
| `vendor-change` | A file under `vendor/` changed. |
| `node-modules-change` | A file of a package changed while the package's lockfile entry did not. |
| `check-config-change` | `tsconfig*.json`, an ESLint configuration, `.haxerc`, `haxe_libraries/`, `nextjshx.config.json`, or the `typecheck`, `lint`, `build`, or `styles` script, or its `pre` or `post` script, changed. |
| `harness-fault` | A check could not start, the hidden tests reported a scenario name that the task does not declare or reported one name twice, a hidden test reported that a tool of its own failed (see [Task sets](#task-sets)), a model request was billed with an unknown cost, the model API failed, the adapter did not return within the grace time, a process group of the session or of a phase outlived its kill, a process that left its group was found in the run's folders after the session or after the grading (or `lsof` could not look), an authored file changed between the escape scan and the end of the grading, the fixture's `AGENTS.md` got a block that `next dev` writes while its config still turned both blocks off (for example, the agent's environment leaked), the runner could not remove `.next/dev` before the grading, Node or the browser changed during the run, or the harness failed after the agent. The design reviewer decides on a rerun. |

`node_modules` may change where npm changed the lockfile: the D8 `AGENTS.md`
tells the agent to add a package with `npm install --offline`. A package whose
lockfile entry is the same as before must be byte-identical. `.bin/` and
`.package-lock.json` may change only with the lockfile. A changed check
configuration or check script could weaken a check, for example a
`typecheck` script that does nothing, so it is not clean.

### Escapes

Both sides' escape lists apply to every authored file of the fixture, by the
file's language, so `showcase-ui/src` counts too:

- **Haxe** (`.hx`): `cast`, `untyped`, `Dynamic` (also `DynamicAccess`), and
  the forms that do the same: `Any`, `Reflect.`, and inline JavaScript
  (`js.Syntax.code`, `__js__`). `Dynamic`, `DynamicAccess`, and `Any` count
  only as whole identifiers. So NextJsHx's own next/dynamic binding
  (`DynamicComponent`, `DynamicOptions`) is not an escape, and neither is a
  field or an enum value with the same name: `RouteSegmentKind.Dynamic`,
  `var Any = "any"`, `case Any`, or `| Any` in a pattern. The scan reads the
  code without comments, string literals, regular expressions, and the text
  and quoted attribute values of HXX markup. The code inside `{...}` in
  markup and inside `${...}` in a single-quoted string counts. So a label
  such as "Any priority" is not an escape, but `'${cast x}'` is.
- **TypeScript and JavaScript**: `any` and the non-null `!`, found with the
  TypeScript parser; `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`,
  `eslint-disable` in all its forms, and an ESLint rule comment
  (`/* eslint rule: off */`) in comments, not in JSX text; and
  `ignoreBuildErrors` or `ignoreDuringBuilds`, which turn a Next build check
  off.

An escape is added when a file has more of one kind than before the run. The
scan skips `node_modules`, `vendor/`, build output (`.next`, `.nextjshx`,
`src-gen`, `next-env.d.ts`), the apps' run state (`.data`, `.e2e`), and the
route files that NextJsHx wrote under `app/` (from its output manifest). The
D8 rule names `cast`, `untyped`, `Dynamic`, `any`, `!`, `@ts-ignore`, and
`eslint-disable`; the other kinds are the runner's reading of "no escape",
for the design reviewer to confirm.

### Cost

[`benchmarks/d8-prices.json`](../benchmarks/d8-prices.json) holds the list
prices: USD per million tokens of uncached input, cache writes with the
5-minute and the 1-hour TTL, cache reads, and output, for each model, with the
date and the source. `verified`, `verifiedOn`, and `verifiedBy` say who checked
the rows against the pricing page, and when. A report with unverified prices
says so, and a pass with the real API refuses them. A model whose price
depends on the length of the prompt, such as Claude Haiku 5.5, cannot be in
the table.

The harness counts each model call in four token classes: uncached input,
cache write, cache read, and output. It prices them itself; an agent adapter
never reports a cost. The report gives the tokens and the cost of each class.
Every run counts, also a run that failed or hit the cap.

The meter counts the calls that the adapter reports, and the provider bills
every request that it took. So the meter tracks each request from the moment
that the adapter opens it, and the runner waits for the open ones before it
prices a run ([One run](#one-run), step 8). A request that ends without
usage is kept as billed with an unknown cost, never dropped. A request that
the provider turned away before a model worked on it, for example at a rate
limit, costs nothing; the run counts it in `refusedCalls`. A request that
the adapter never opened, or one sent after the run was priced, cannot be
seen this way. So each pass is also **reconciled** with the provider's own
usage total for the pass's dedicated API key, a key that serves nothing
else. The adapter can give that total (`providerUsage()`, after the last
run), or the owner gives it to `benchmark:d8:report` with `--provider-usage
<file>`:

```json
{ "schemaVersion": 1, "source": "<where the total comes from>", "model": "<price-table id>",
  "tokens": { "uncachedInput": 0, "cacheWrite": 0, "cacheWrite1h": 0, "cacheRead": 0, "output": 0 } }
```

The report compares the metered tokens of the pass with that total in each
class, and gives the difference and its list-price cost in a "Provider usage"
table. A pass is measured only when every class matches. The stub gives its
own tally, so a dry run reconciles too.

### Statistics

The report gives, for each side, the clean-run rate, the failed boundary
scenarios per run, and the median cost per run. It compares the sides:
NextJsHx minus twin for the first two, and NextJsHx divided by twin for the
median cost.

The intervals come from a bootstrap that resamples tasks: each resample draws
as many tasks as the pass has, with replacement, and takes every run of each
drawn task on both sides. Each interval is the 5th to the 95th percentile of
the resampled values. The seed and the resample count are fixed (seed 1,
10000 resamples), so no one can pick the seed that gives the best interval.
A target check uses the one-sided 90% bound:

| Check | Value | Met when |
| --- | --- | --- |
| D8(a) | clean-run rate, NextJsHx minus twin | the 10th percentile is at least -10 points |
| D8(b) | failed boundary scenarios per run, NextJsHx minus twin | the 90th percentile is below 0 |
| D8(c) | median cost per run, NextJsHx divided by twin | the value is at most 1.25 (the rule has no confidence level) |
| Bet gate | the same values as D8(a) and D8(c) | at least -15 points, and at most 1.5 |

The bet gate also needs both values to improve on the D8 baseline. The report
does not compare with a baseline. The one-sided reading of "at 90%
confidence" is the runner's reading, for the design reviewer to confirm.

### A baseline of an earlier commit

The bet-test slice can start before the D8 baseline runs, so the baseline
measures an earlier commit. It is
`d321cdc8435b6daa9efecb4d60ffcbd8966918b0`, with the tag
`d8-baseline`. The hash is also in nxhx-s8y.6.4.

The fixture script and the runner use only their own checkout, and the runner
refuses fixtures that another freeze manifest made. So the baseline runs from
a branch that starts at the tagged commit:

1. Make the branch from the recorded hash, not from the tag name.
2. Add only the changes that a measured pass needs: the harness, the signed
   freeze manifest, the hash of the sealed set, and the listener baseline.
3. Check that the Field Ledger, its twin, the library, and the shipped docs
   are the same as in the tagged commit. Record the check with the result.
4. Use the Node version, the models, and the host of the gate measurement.

A seed patch of a bug-fix task must apply to the tagged tree and to the tree
of the gate. If it does not, the sealed set needs a second hash that the
owner approves.

A trial of this route on 2026-12-23 passed (nxhx-s8y.6.33). The fixture proof
passed on this commit. The fixtures from a branch with only harness changes
were the same, except for the commit and tree ids. The trial used a stub agent,
not a model, and it did not compare the seed patches.

### The report

A pass writes these files in `--out`:

- `d8-report.json`: the settings, what the report checked against the freeze
  manifest, the statistics with every interval, the target checks, the
  totals by side (tokens and cost by class, defect classes, escapes by kind,
  the runs whose `AGENTS.md` stayed, changed, or was removed during the
  session, and the runs of a package task whose app depends on the
  package), the reconciliation with the provider's usage, and every run
  record;
- `d8-report.md`: the same as tables;
- `meta.json` and `runs/<task>-<side>-<n>/run.json`, from which
  `benchmark:d8:report` writes the report again.

A pass is a D8 measurement only when none of these holds. The report says
**Not a D8 measurement** and gives each one that holds:

- the tasks are placeholders or open tasks (D8 is measured on the sealed set
  only);
- the agent is the stub, or the model API was a fake one;
- the prices are not verified;
- the fixtures come from a trial;
- a run has a harness fault;
- the pass did not finish;
- an expected run is missing: a task, a side, or a run did not run;
- a run saw a reachable listener that the host's listener baseline does not
  list, or there is no baseline;
- the listener baseline is not a repository file that the signed freeze
  manifest lists with the SHA-256 that the pass recorded, or the file no
  longer has that hash;
- a run found a Chrome or Chromium folder with a socket in the user's
  temporary folder before the grading, or did not look;
- the freeze manifest is not signed (the strict check fails, or its last row
  has no verdict);
- a grading file (`d8-runner.mjs`, `d8-agents.mjs`,
  `d8-messages-agent.mjs`, `d8-scenario-reporter.mjs`, `d8-hidden-modules.mjs`) is not in the signed
  freeze manifest with the hash that it had in the pass and has now;
- the metered tokens were not reconciled with the provider's usage for the
  pass's key, or a token class differs;
- the bootstrap does not use the fixed seed and resample count.

The report checks the freeze conditions itself each time that it is made,
`benchmark:d8:report` too: it hashes the grading files and the listener
baseline file and compares them with the current signed manifest. It does
not trust what `meta.json` says, because anyone can edit that file.

A report holds no absolute path. For a sealed task set, it gives totals and
defect classes only: no run rows, no list of the task cells, no file name, no
check log, and no task text, in the JSON and the Markdown. The runner prints
only "run k of n finished" for each run, and it refuses `--keep`. The run
folders of a sealed pass hold the agent's work until the runner deletes each
one after its grading, and `run.json` keeps each run's result for
`benchmark:d8:report`, so the person who runs a sealed pass keeps the pass
folder away from the loop.

### Task sets

A task set is a folder with a `tasks.json`:

| Field | Value |
| --- | --- |
| `schemaVersion` | `1` |
| `set` | `placeholder`, `open`, or `sealed` |
| `tasks[].id` | lower-case words joined by hyphens, unique |
| `tasks[].pair` | the measured pair: `field-ledger` today |
| `tasks[].kind` | `feature` or `bug-fix` |
| `tasks[].origin` | `external`, `internal`, or `placeholder` (only in a placeholder set) |
| `tasks[].source` | where the task comes from; for an `external` task, the URL of each source and the date on which it was read |
| `tasks[].packages` | optional: the npm packages with no binding that the task needs, each as `name` or `name@version`; the host's npm cache must hold them |
| `tasks[].text` | the task text file: behavior only |
| `tasks[].hidden.runner` | `node-test` or `playwright` |
| `tasks[].hidden.files` | `node-test`: the `node:test` files |
| `tasks[].hidden.config` | `playwright`: the Playwright configuration |
| `tasks[].hidden.scenarios` | `{ "behavior": [names], "boundary": [names] }`: each scenario, by its test name |
| `tasks[].hidden.apps` | optional: the apps that the runner starts for the hidden tests, `[{ "name", "env" }]`; by default one, `[{ "name": "app" }]` |
| `tasks[].seed` | optional, for a `bug-fix` task only: the seeded defect, `{ "nextjshx": "<patch>", "twin": "<patch>" }`, one patch for each side (see "A seeded defect" below) |

Each path is relative and stays inside the task set. The hidden tests run
from the task set, outside the fixture, with `D8_APP_DIR` (and
`FIELD_LEDGER_APP_DIR`), `D8_SIDE`, `D8_ROLE`, `D8_HARNESS_FAULT_FILE`, and
`D8_GRADING_BROWSER` set.

**A fault of the tests' own tools.** A scenario that did not pass counts as
failed. When a tool of the hidden tests fails, for example the grading
browser does not start, a hidden test writes the reason to the file that
`D8_HARNESS_FAULT_FILE` names. A run in which that file exists gets
`harness-fault`, with its failed scenarios still counted, and the design
reviewer decides on a rerun. The file is in the hidden tests' scratch
folder. No profile that runs the agent's code can write there, so the app
cannot make the file.

The runner deletes that scratch folder after the run. So the run record
keeps the first line of the reason, at most 300 characters, in
`checks.hidden.toolFaultReason`. In that line, the fixture, the scratch
folder, the temporary folder, the repository, and the home folder are
replaced by placeholders, such as `<fixture>` and `~`. The runner reads
only a regular file there, not a link. A sealed report has no run rows, so
the line stays in the run record of the pass folder.

**A rerun after a fault of the tests' own tools.** The app cannot write the
fault file, but it can still cause the fault: the agent's app runs on the
same host during the hidden tests, and an app that takes all the processor
time or memory can starve the grading browser until it does not start. So a
rerun needs the design reviewer's reading of the reason in the run record.
The reviewer confirms the harness fault, and so the rerun, only when the
reason shows a fault of the tool and not a host that the app overloaded.

**A task set outside the repository.** A sealed set lives outside the
repository, so Node finds no `@playwright/test` above its files (checked on
2026-12-04 with a copy of the open set). The runner starts the hidden tests'
Node with `--import` of
[`scripts/benchmarks/d8-hidden-modules.mjs`](../scripts/benchmarks/d8-hidden-modules.mjs),
and Playwright's workers inherit that option. That module resolves
`@playwright/test` and `playwright`, with their subpaths, from the
repository: the copy that runs the tests. Playwright refuses a second copy
of itself, and the grading must not use a copy that a task set brings. No
other import changes, and no sandbox profile changes: the hidden-test
profile already reads the repository. The module covers ES modules (`.mjs`),
as the open set uses. It is a grading file, so the freeze manifest lists it
for a measured pass. `D8_GRADING_BROWSER` names the grading browser: the
shared spec's browser, whose digest the runner checks, and the only
executable that may check in with the Launch Services daemon. So a sealed
set's configuration can use `executablePath: process.env.D8_GRADING_BROWSER`
and needs no list of browsers of its own. A test of the runner runs a
Playwright set and a `node:test` set from a folder outside the repository,
under the hidden-test profile on macOS, and Playwright without the module
fails there as the negative control.

**A seeded defect.** A bug-fix task needs a defect that both apps of the
pair have before the run (see [The sealed task set](#the-sealed-task-set)).
When the apps have none, `tasks[].seed` gives one patch for each side, and
the runner applies it to the fixture before the session:

- **The patch.** A unified diff of text files, as `git diff` writes it, with
  `a/` and `b/` before the paths. It may add, change, and remove files. It
  may not rename or copy a file, change a binary file, or name a path
  outside the app, in `node_modules`, or in `.git`. The loader reads both
  patches, so a patch in the wrong form stops the pass at its start. For a
  sealed task, that message names no file.
- **Exact or not at all.** After the fixture matches the tree hash in its
  record, the runner applies the side's patch. Each hunk must match exactly
  at its own line: no search for another place and no fuzz. So a patch for
  another version of the app does not apply. The runner computes every new
  file before it writes one, so a patch that does not apply changes
  nothing, and it stops the pass before any agent runs. The patch may not
  change what grades the run: `AGENTS.md`, `vendor/`, a check
  configuration, or a check script.
- **Hidden from the agent.** The prompt and the session do not change. The
  fixture has no Git history, and no patch, backup, or reject file stays.
  The times of the files would still show which files changed last, so the
  runner then makes every authored file new, in path order, and gives each
  its own access and modification times. A file that the patch adds gets
  the newest time of the fixture's files, and each folder gets its own
  times back. So no seeded file has a newer time, change time, creation
  time, or file number than the other authored files. A new folder would
  still be new on disk, with a newer file number. So the runner refuses a
  patch that adds a file in a folder that the app does not have, before it
  changes a file. `node_modules` does not change. The runner then checks
  that the fixture differs from the one as made in exactly the files of the
  patch, each with its new text.
- **Graded from the seeded app.** The escape scan and the checks of
  `vendor/`, `node_modules`, and the check configuration compare the agent's
  work with the seeded fixture, so the seed itself counts as the app before
  the run.
- **Recorded.** The run record has `seed`: the SHA-256 of the side's patch,
  the numbers of added, changed, and removed files, the tree digest of the
  seeded fixture, and, except for a sealed task, the paths. A run without a
  seed has `"seed": null`. For a sealed task, a patch that does not apply
  stops the pass with a message that names no file.

**Declared packages.** The runner does not check that an agent used a
package of `tasks[].packages`: D8 grades behavior, and an agent may write
the code itself. It records the use: each run record has `packages`, the
number of declared packages and the number that the fixture's `package.json`
lists in `dependencies` or `devDependencies` after the run. The report
counts, by side, the runs of a task that declares a package and those whose
app depends on every declared package. A sealed report has these counts
too; they name no package.

**The app under test.** A hidden test never starts the app: the hidden tests
can read the task set, and the agent's app must not. Before the hidden tests,
the runner starts each app of `hidden.apps` from the fixture with `next
start`, under the agent's profile, on its own loopback port. `D8_BASE_URL`
holds the URL of the first app, and `D8_APPS` a JSON object of each app's
name and URL. Each app gets the run environment and its own `env`: upper-case
names and text values, which cannot change a variable of the run
environment, such as `PATH` or `HOME`. So a task can check a missing
configuration with one app that lacks a setting and one that has it. An app
keeps its state in the fixture, as `next start` does without settings; a
hidden test may write the fixture to set up state, but only in the apps' run
state folders: `.data` and `.e2e`, and `.nextjshx/runs`, where Field Ledger
keeps the notes of a run that has a `NEXTJSHX_TODO_RUN_ID`. The runner
compares every authored file after the grading with the escape scan
([One run](#one-run), step 7).
Browser tests use the grading browser (`NEXTJSHX_CHROME` or the system
Chrome, as `playwright.config.mjs` picks it): only its executable may check
in with the Launch Services daemon, and Chrome stops at start without it.

The task declares each
scenario by its test name, as a behavior or a boundary scenario (invalid
input, bad params, missing configuration), and the runner matches results by
name. A declared scenario passes only with exactly one result, and that
result passed; one that did not run failed. A result with a name that the
task does not declare, or a second result for one name, is a harness fault,
and that scenario does not pass. So test names must be unique in a task.
In a Playwright report, a test has one result for each project, so the
runner makes one result of each test: it passes only when it passed in
every project. `node:test` files run with the
reporter `scripts/benchmarks/d8-scenario-reporter.mjs`, which writes to a file
in the hidden tests' scratch folder, so no output of the app can add a
result. Playwright gives its JSON report on stdout, and it writes its output
into that folder too (`--output`), never into the task set.

A **sealed** set lives outside the repository, and the runner reads it from
the `--tasks` path. Only its hash is committed: the runner computes the tree
digest of the folder (as in [The provenance record](#the-provenance-record))
and needs it in `benchmarks/d8-sealed-tasks.json`:

```json
{ "schemaVersion": 1, "sets": [{ "sha256": "<tree digest>", "date": "<date>", "approvedBy": "<owner>" }] }
```

That file does not exist yet, so the runner refuses every sealed set until
nxhx-s8y.6.2 adds it. [The sealed task set](#the-sealed-task-set) says how
the design reviewer chooses its tasks. The **open** set is committed in the
same format: see [The open task set](#the-open-task-set).

The **placeholder** set,
[`tests/d8-runner/placeholder-tasks`](../tests/d8-runner/placeholder-tasks),
tests the runner. It is not part of D8. Its two tasks add a health endpoint
and an echo endpoint; `stub-patches.json` holds the stub's change for the
health endpoint on each side, and the stub makes no change for the echo
endpoint. Each entry has a text that the prompt must include, and files for
the `nextjshx` and the `twin` side.

### The open task set

The D8 rules give three tasks that are open for development. They are in
[`benchmarks/d8-open-tasks`](../benchmarks/d8-open-tasks), and the design
reviewer wrote them (nxhx-s8y.6.2). The loop may read them, run agents on
them, and use the results, for example to find the Haxe and HXX slips that
the starter's `AGENTS.md` will list. A pass on them is never a D8
measurement, so the freeze manifest does not list them. The design reviewer
is their author: the loop reports a fault in a task or a test, and does not
change one to make a run pass.

| Task | What the agent adds | Origin | Scenarios |
| --- | --- | --- | --- |
| `edit-note` | An edit page for a note, with a link from the detail page, "Save changes", and "Cancel". | External: the official Next.js Learn course, the chapter that updates a record. | 4 behavior, 5 boundary (invalid input, bad params) |
| `markdown-notes` | The detail page shows the note text as inline Markdown. Needs the npm package `marked`, which has no NextJsHx binding. | Internal. | 3 behavior, 2 boundary (invalid input) |
| `clear-completed` | A "Clear completed" button, and an endpoint for a scheduled job that needs a secret from the environment. | External: the TodoMVC specification, and Vercel's guide for scheduled jobs. | 3 behavior, 3 boundary (invalid input, missing configuration) |

Each task has one text for both sides, `task.md`. The text gives only what a
user or a client of the app can observe: routes, names, labels, roles,
status codes, and JSON bodies. It names no language, no library call, and no
source file of either side. It names a file only to state a limit, and only
a file that both apps have or read in the same way: the texts name
`data/seed.tsv` (the table of the notes) and `.env.local` (which must not
set the secret). A task that needs a package names the package and its
version, as a fact about the npm cache.

The hidden tests follow these rules. The sealed set uses them too.

- **Playwright with the grading browser.** Each task has its own
  `playwright.config.mjs`, with one worker and one project.
  `support/playwright.mjs` picks the browser as the repository's
  `playwright.config.mjs` does; a test of the runner compares the two. No
  test starts an app.
- **A browser that answers.** The runner gives a hidden test no retry, so a
  test must fail only for what the app does. On a busy host, Chrome sometimes
  did not start, or started and did not answer (4 of about 100 starts on
  2026-12-04), and the test ran into a time limit. So each spec takes `test`
  from `support/test.mjs`: the worker gives each start 30 seconds, opens and
  closes one context to check the new browser, and starts another browser
  when a step fails, at most three in all. The app has no part in that
  check. A check with a browser that hangs on its first start passed.

  When the third start fails too, no scenario can pass, and that is not the
  app's fault. So the worker writes the reason to the file that the runner
  names in `D8_HARNESS_FAULT_FILE` (`support/harness.mjs`). The runner then
  gives the run the defect `harness-fault`, and the design reviewer decides
  on a rerun after reading that reason, which the run record keeps (see
  [Task sets](#task-sets)). The failed scenarios stay in the run record. The
  file is in the hidden tests' scratch folder, which the app cannot write,
  so an app cannot ask for a rerun. Each later test of that run fails at once. A check
  with a browser that never starts gave the fault after 97 seconds.
- **Red before the task.** Every scenario fails on the fixture as made, on
  both sides. A boundary scenario that only checks a refusal would pass on an
  app without the feature. So each boundary scenario first needs something
  that only the feature gives, such as the edit page or a `strong` element.
- **A refusal has a positive control.** After a refused input, the same
  scenario sends a valid value where the app can take one, and the app must
  accept it. An app that refuses every request does not pass.
- **Only what the text says.** A test finds new controls by the role, name,
  or label that the task text gives. It accepts more fields in a JSON body
  than the text names.
- **A ledger of its own.** Each app of `hidden.apps` gets a run scope in its
  `env` (`NEXTJSHX_TODO_RUN_ID` for Field Ledger, `FIELD_LEDGER_DATA_DIR` for
  the twin), so notes that the agent left behind do not reach a test. Each
  test files the notes that it needs, with unique titles.
- **State through the API or the state file.** A test files a note with
  `POST /api/todos`. To mark a note as complete or to remove one, it rewrites
  the app's state file (`support/ledger.mjs`), then files one more note so
  that the app reads the file again. It does not use the row buttons of the
  ledger page: the two apps number those requests in different ways, and a
  hidden test must not depend on that.
- **Wait for the list, read the file.** Both apps keep the list of notes in
  a cache. On a busy host, a request soon after a change sometimes still got
  the list from before the change. So a test never decides from one read of
  `GET /api/todos` or of the ledger page: it waits until the JSON list gives
  the stored notes, and only then opens the page. To prove that the app
  stored a value, or that it stored nothing, a test reads the state file,
  where a wait cannot prove anything.

  The wait has a limit of 10 seconds, and it sets what these tests can and
  cannot see. They catch a list that never shows a change, for example an
  endpoint that forgets to expire the cache. They do not catch a list that
  is old for less than 10 seconds after a change, for example after the
  scheduled-job endpoint of `clear-completed`. So "with no restart of the
  server" in a task text means "within 10 seconds", not "at the next
  request". A sealed task that must test the next request needs an app whose
  list is right at the next request before the task, on both sides.
- **No browser checks at a refusal.** Before a test sends a bad value from a
  form, it turns the browser's own form validation off (`noValidate`) and
  removes a `maxlength` that would cut the value. So an attribute such as
  `required` or `pattern` cannot stop the request, and the test sees what
  the server does with the value.
- **Stated limits.** A test depends on two things that an agent could
  change, so the task texts state them. The app keeps its notes in the same
  file and table as before the task; the tests read and write that file.
  And no file in the app, such as `.env.local`, sets a variable that a task
  reads from the environment; the runner starts one app without the
  variable, and Next.js would fill it from such a file.

Run a trial pass with the stub agent, which changes nothing, to see every
scenario fail:

```sh
node scripts/benchmarks/d8-runner.mjs run --agent stub --tasks benchmarks/d8-open-tasks \
  --model claude-sonnet-5-5 --budget-usd 2 --context-tokens 200000 --trial \
  --out <empty folder outside the repository>
```

**The package of `markdown-notes`.** The task can be done without `marked`:
a short inline parser, written by hand, passes its five scenarios. The task
stays as it is, for two reasons. An open task is for development, and "bind
the package or write the code" is a choice that the loop wants to see. And a
test of behavior cannot tell the two apart, so a harder text would only move
the line. The runner now records the choice: each run record has `packages`,
the number of declared packages and the number that the app's `package.json`
depends on after the run, and the report counts both by side. The count is
recorded, not graded.

Before an agent runs `markdown-notes`, put the package in the host's npm
cache: `npm cache add marked@18.4.0`. That one command is enough for
`npm install --offline marked@18.4.0` in a fixture (checked on 2026-12-04
with a cache that held nothing else), because `marked` has no dependency and
no peer.

**Checked on 2026-12-04**, on fixtures of commit `f3c3905`, with the runner's
task loader, app starter, and scenario count, and without its sandbox. On the
fixtures as made, all 20 scenarios failed on both sides, each for the missing
feature. The design reviewer then wrote one reference solution for each
side, outside the repository, with all three tasks. On each side, all 20
scenarios passed in four passes in a row, and so did the type check, the
build, the shared spec, and, on the twin, the lint. The runner's escape scan
found no escape in either reference. So each task can be done on both sides.

The trial pass above then ran on the Field Ledger side (`--sides
field-ledger`), under the runner's sandbox profiles. Each of the three runs
had the defects `hidden-behavior` and `hidden-boundary` and no other: the
build, the type check, and the shared spec passed, all 20 scenarios failed
for the missing feature, and no run had a harness fault.

After the review of `c56d81d`, the `edit-note` tests turn the browser's form
validation off before a bad value. With that change, without the sandbox:
all 20 scenarios passed again on both references, where the twin's reference
now has a `pattern` attribute on its title field, and the 9 `edit-note`
scenarios failed again on both fixtures as made.

On 2026-12-04 the references also ran under the runner's sandbox
(nxhx-s8y.6.23), on fixtures of commit `f868781` with the changes of that
task. Each reference was split into one canned change for each task and
side, and the stub agent applied it (`--stub-patches`); for `markdown-notes`
the stub first ran `npm install --offline marked@18.4.0` in the sandboxed
shell. All six runs were clean: the build, the type check, the twin's lint,
and the shared spec passed, all 20 scenarios passed on each side, and no run
had a harness fault. The report counted one run of a package task on each
side, and both apps depended on the package. The references and their
canned changes stay outside the repository.

### The sealed task set

D8 is measured on 10 sealed tasks. The design reviewer writes them, and the
owner approves the list ([the D8 rules](vision.md#what-better-than-typescript-means)).
This section says how the reviewer chooses them, so that the choice can be
checked without the tasks. No sealed task text or test is in this
repository.

**The composition.** The set is two blocks of five tasks. One block runs on
each measured pair, so each pair meets the rules alone and no pair carries
every task of one kind. Each block holds all of these:

| Rule of `docs/vision.md` | In each block of five | In the 10 |
| --- | --- | --- |
| At least half from external sources | at least 3 are `external` | at least 6 |
| At least two need an npm package with no binding | exactly 1, with behavior that is not practical to write by hand (see below); the two packages differ in kind: one is a function library, and one gives a React component | 2 |
| At least one is a bug fix | 1, where the pair has a shared defect (see below) | 1 or 2 |
| Half on each measured pair | all five on one pair | 5 and 5 |
| Task text describes behavior only | every task, with the rules of [the open task set](#the-open-task-set) | 10 |

More rules keep the set balanced:

- **Boundary classes.** Each task has at least 2 boundary scenarios and at
  least 3 behavior scenarios, and at most 5 of each. In each block, the
  three boundary classes all occur: invalid input, bad params, and missing
  configuration. D8(b) counts failed boundary scenarios, so no task may
  carry most of them.
- **Areas.** In each block, the five tasks have different main areas, from:
  forms and Server Actions, Route Handlers, routes and params, URL state,
  client interaction, caching and revalidation, metadata, and configuration.
- **Size.** In each block: two tasks in one area, two tasks that cross two
  or three areas, and one full-stack task.
- **A package task needs its package.** The behavior must be out of reach
  of a few hundred lines written by hand: for example a full file format, a
  standard with many cases, or a large table of data. The reviewer's sealed
  record says why, and the reference solution of each side uses the
  package. The open task `markdown-notes` does not meet this rule, and it is
  not a model for a sealed package task. The runner counts the runs whose
  app depends on the declared package, so the report shows when agents went
  around a package.
- **Not in the app, not open.** No sealed task repeats a feature that an app
  of the pair has, an open task, a placeholder task, or a mistake of the D4
  catalogue.
- **The shared spec.** The agent cannot see the shared spec, and it must
  still pass. So no task needs a change to what the spec fixes, such as the
  format of the state file. When a task comes near such a limit, its text
  states the limit as behavior.

**External sources.** A task is `external` when someone outside this project
described the need, in public, before the reviewer wrote the task. For each
external task, `tasks[].source` gives the URL of the source and the date on
which the reviewer read it. A source gives no licence for its content. So
the reviewer copies no text, no code, and no name from a source: the
reviewer takes only the behavior, moves it to the pair's app, and writes it
in the reviewer's own words.

This page names only the classes of sources:

1. public courses and tutorials for the framework;
2. issues and pull requests of public apps that use the framework: a
   feature that a user asked for, or a defect that a user reported;
3. public specifications of an app's kind;
4. vendor and security guides that describe a production practice. These
   give most boundary scenarios.

The source of each sealed task stays in the sealed set, with the task. The
open tasks name their sources, and a sealed task does not repeat an open
task, so the sources of the open tasks say nothing about the sealed set.

**No choice by expected result.** The reviewer must not pick a task because
one side will do well or badly on it. The reviewer writes the candidates, so
the reviewer must not also control the draw. The steps below fix the list
before the seed exists, and the owner makes the seed with a random
generator.

1. **The list.** For each block, the reviewer lists at least two candidates
   for each of the five places, one line each, from the source classes
   above. The list also names the blocks, in name order, for example
   `field-ledger-a` and `field-ledger-b`. Each candidate is in the list
   one time only: no task is a candidate of two places or of two blocks, in
   the same words or in other words. So two places cannot pick the same
   task, and a block cannot lose a task to the other block. The reviewer
   writes this list before any reference solution, as one UTF-8 file,
   `candidates.txt`, which later goes into the sealed set unchanged.
2. **The commitment.** The loop commits the SHA-256 of `candidates.txt` to
   the table below, with the number of candidates of each place. This
   commit is on `main` before any seed exists. The numbers and the hash say
   nothing about the tasks.
3. **The seed.** After that commit, the owner makes a seed with a random
   generator, not from thought: a seed that someone can predict lets the
   writer of the list arrange the list for it. The command
   `openssl rand -hex 16` gives 32 characters from `0` to `9` and `a` to
   `f`, which need no quoting in a shell. The reviewer and the loop do not
   make the seed and do not suggest it. The owner first notes the committed
   hash of step 2, then makes the seed, keeps a copy of both outside the
   repository, and gives the seed to the loop, which writes it in the table
   below.

   The loop's agents run as the owner's user on the development host. So no
   comment, commit, or file there proves that the owner wrote it, and a
   Beads comment "from the owner" proves nothing. The proof is the owner's
   own check: at the approval of the sealed set, the owner reads the row of
   the table and compares its hash and its seed with the owner's copy. So a
   list that changed after the seed, or another seed, does not pass. The
   owner also counts the candidates of each place in `candidates.txt` and
   compares them with the counts of the row. A row that the owner did not
   check is not valid, and the approval says that the owner checked it.
4. **The draw.** For the place `<n>` of the block `<block>`, with `<count>`
   candidates, the label is `<block>/<n>`, for example `field-ledger-a/3`.
   The pick is the SHA-256 of the seed, one line feed, and the label, read
   as one integer, modulo `<count>`. The result `0` is the first candidate
   of that place in the list. Anyone can compute it again:

   ```sh
   node -e 'const [seed, label, count] = process.argv.slice(1); const hex = require("node:crypto").createHash("sha256").update(`${seed}\n${label}`).digest("hex"); console.log(String(BigInt(`0x${hex}`) % BigInt(count)));' "<seed>" "<block>/<n>" <count>
   ```

   The table below then gets the seed and each pick. The owner, and later
   anyone who has the sealed set, checks that `shasum -a 256 candidates.txt`
   gives the committed hash, and that no candidate is in the list twice.

   Nobody needs to trust the picks in the table. A test of the runner
   (`npm run test:d8-runner`, with
   [`scripts/benchmarks/d8-draw.mjs`](../scripts/benchmarks/d8-draw.mjs))
   computes every pick again from the row's seed, labels, and counts, and
   each replacement from the pick before it. So a row with a wrong pick
   fails CI. The test also refuses the draws that step 6 and "The block
   draw" below forbid: an old seed, a re-roll, a replacement that comes
   back to a candidate that already left the set, a block draw outside
   the first row with a seed, and two blocks in two rows. The same test
   checks the module against a known vector that `shasum` and Python
   computed, and checks that the command above gives the same picks.

   The test sees only the table as it is now. It checks each count, and
   each `none` of step 6, against the rows of the table, not against
   `candidates.txt`. It cannot see a row that someone edited after its
   commit. So the owner's check of step 3 stays necessary: the counts
   against `candidates.txt`, and the hash and the seed against the owner's
   copy.
5. **The work.** The reviewer then writes the text, the hidden tests, and a
   reference solution for each side, outside the repository. Every scenario
   must fail on the fixture as made and pass on both references, and both
   references must be clean runs.
6. **A replacement.** A task leaves the set only for a fault of its own: a
   text that can be read in two ways, a test that the references show to be
   wrong, a conflict with the shared spec, or a leak (its text or a hidden
   test reached the loop, for example in a log). The next candidate of the
   same place in the list replaces it (after the last one, the first).

   A replacement changes the result of the draw. With two candidates, it
   gives exactly the candidate that the draw did not pick. So the reviewer
   cannot make one alone. The reviewer gives the owner the reason, with the
   task. The owner confirms that the fault is the task's own. Only then
   does the replacement count, and the table below gets a row for it: the
   date, the label of the place, the class of the fault (`unclear text`,
   `wrong test`, `shared-spec conflict`, or `leaked`), the new pick, and the
   words "confirmed by the owner". The row names no task. The owner checks
   these rows at the approval too, as the owner checks the seed. A
   replacement changes the set, so the set gets a new tree digest, and the
   owner approves the set again (see "Sealing" below). A fixed text or test
   of the same task is not a replacement, and it needs no row.

   When a place has no candidate left, steps 1 to 4 run again for that
   place, with a new commitment and a new seed. The seed must be one that
   no earlier row has: the reviewer knows an old seed, and could write the
   new list for it. A place has no candidate left when the task that
   leaves is its last one: the next candidate in the list already left the
   set. The row of that replacement gives `none` as the new pick. A
   replacement never comes back to a candidate that left the set. A new
   commitment or a new seed for a place that still has a candidate is a
   re-roll, and so is a second block draw. The test of step 4 refuses an
   old seed, a re-roll, and a replacement that comes back. A task that is
   hard, or not possible without an escape, on one side stays in the set.
   The reviewer reports it to the owner with the list, because it is a
   result.

**The block draw.** When two blocks run on one pair and a later block of
another pair replaces one of them, the same seed decides which block stays,
before the first run of either block. The label is `keep`, and the count is
2: the result `0` keeps the first block in name order, and `1` keeps the
second. The committed list names the blocks and their candidates, so the
blocks cannot change after the seed exists.

The block draw belongs to the first row with a seed. When that row names
two blocks, its picks give `keep`, also when the blocks run on two pairs
and nobody needs the result. No later row can give `keep`: a later seed
would give a second chance at the block draw. The test of step 4 refuses
both a missing `keep` and a later one.

The list names both blocks (step 1), so the two blocks go in one
commitment row: the first row of the table. With each block in a row of
its own, the first seed would see one block and give no `keep`, and no
later row could give it. Then no third block could ever come in. So the
test of step 4 refuses a first commitment that names one block, before
the owner gives its seed.

At each approval, every block of the table is in the set, except the block
that the block draw dropped. A commitment under a new block name, with a
new seed, would otherwise leave a block behind. The test of step 4 refuses
a third block when no block draw was made, and a fourth block. It cannot
see the set, so the owner checks the blocks of the set against the table.

**The draw record.** No list is committed yet. Each commitment gets a row,
and each replacement gets a row. The last column is empty until the owner
checked the row at the approval. The test of step 4 reads the cells in these
forms (backticks are allowed):

- **A commitment.** "What" is `commitment`. The places cell names each
  block with the candidate count of each of its places, from place 1, and
  joins the blocks with `;`, for example
  `field-ledger-a: 2 3 2 2 2; field-ledger-b: 2 2 2 2 2`. The first
  commitment names both blocks of the set in this one row. A new draw of one
  place names the place, for example `field-ledger-a/3: 2`, and comes only
  after a replacement row gave that place `none`. Each place has at least
  two candidates. The hash is 64 lower-case hexadecimal characters. The
  seed and the picks stay empty until the owner gives the seed. The seed is
  then 32 lower-case hexadecimal characters, as `openssl rand -hex 16`
  gives them. Each seed is new: no earlier row has it. The picks cell has
  the same form as the places cell, with one pick for each place, and
  `keep: <pick>` for the block draw in the first row with a seed.
- **A replacement.** "What" is
  `replacement, <class>, confirmed by the owner`, with one class of step 6.
  The places, hash, and seed cells stay empty. The picks cell gives the new
  pick of one place, for example `field-ledger-a/3: 1`, or
  `field-ledger-a/3: none` when no candidate is left.

| Date | What | Blocks, and candidates of each place | SHA-256 of `candidates.txt` | Seed (random, from the owner, after the commit of this row) | Picks | Checked by the owner |
| --- | --- | --- | --- | --- | --- | --- |

**What the draw does not do.** It takes the choice among the candidates away
from the reviewer. It does not make the list itself neutral: the reviewer
still writes every candidate. The owner reads the whole list at the
approval, with the counts by area and origin, and can refuse it. The draw
also proves nothing by itself on a host where agents run as the owner: its
proof is the owner's check of the seed and of each replacement row.

**The bug fix.** A bug-fix task needs one defect that both apps of a pair
have before the run. The reviewer looks for a real one first. When a pair
has none, the task needs a seeded defect: one patch for each side in
`tasks[].seed`, which the runner applies to the fixture before the session
and hides from the agent (see "A seeded defect" in [Task sets](#task-sets)).
A seed adds files only in folders that the app has. A new folder keeps a
newer file number, which can show the agent where the seed is, so the
runner refuses such a patch before it changes a file.
Both references must fix the seeded app, and every scenario must fail on
the seeded fixture. A defect that only one app has is not a task. It is a
difference between the apps, and it goes to the loop as a bug.

**Sealing.** The reviewer builds the set in a folder outside the repository
and reports only its tree digest, the number of tasks of each kind and
origin, and the number of scenarios of each class. The owner gets the list
from the reviewer, not through the loop. The owner checks the rows of the
draw record against the owner's own copy of the seed, and approves. Then
`benchmarks/d8-sealed-tasks.json` gets the digest, the date, and the owner's
name. When a sealed text or test reaches the loop, for example in a log, that
task leaves the set as step 6 says, with the class `leaked`: the owner
confirms the leak, the draw record gets its row, and the owner approves the
set with its new digest again.

**Open points before the sealing.**

- **The second pair.** The Learn dashboard port (nxhx-s8y.3.19) does not
  exist, so today only the Field Ledger block can be written.
  `docs/vision.md` asks for a baseline on the Field Ledger of a tagged commit
  before the bet gate, and it puts the port after the gate. The owner decides
  how the baseline and the gate handle that. If both blocks run on Field Ledger
  until the port exists, each block still meets the rules above, and the
  block draw above, made before the first run, says which block stays when a
  Learn dashboard block replaces the other for the release.
- **Where the sealed set is kept.** The loop's agents run as the same user as
  the reviewer, so a folder on the development host does not keep the set
  from them. The owner names the place, for example an encrypted archive
  that only the measured host opens.

### Agents

An agent adapter connects one model to the harness: `run(session)` returns
how the run ended. The session gives the prompt, the fixture folder, the
harness tools, the limits, a time-limit signal, and the meter, and nothing
else about the task or the side. Before it sends each model request, the
adapter calls `session.meter.begin()`. When the answer comes, it calls the
request's `record(fromAnthropicUsage(model, usage))` and stops when the
meter says so. When a request ends without usage, for example aborted at
the time limit, it calls the request's `abandon(reason)`; when the provider
turned the request away, it calls `refuse(reason)`. An adapter that can read the provider's usage for the pass's key offers `providerUsage()`.
The rules for an adapter are in `scripts/benchmarks/d8-agents.mjs`. An
adapter for Claude Code does not exist: it runs its own tools, so the adapter
must start them under the runner's sandbox profile.

**The `messages-api` agent** (`scripts/benchmarks/d8-messages-agent.mjs`) sends
the prompt to the Messages API, runs each tool call of the answer through the
harness, and sends the results back, until the model ends its turn.

- It adds no system prompt. The model gets three tools: `shell`, `read_file`,
  and `write_file`.
- Each request of both sides uses the same settings (`MESSAGES_SETTINGS`), and
  `meta.json` records them: medium effort, at most 16,000 output tokens, and
  the 5-minute cache.
- It sends a request again only when the provider turned it away (429 or 529),
  at most five more times, and only for a wait of up to one minute. Each
  sending is a request on the meter.
- After a server error, a lost connection, or an answer with no usage, it sends
  nothing more: the provider may bill that request, and its cost is unknown.
  A failure of the provider makes the run a harness fault. So does a time
  limit in a run that had a refused request, because the wait took time from
  the agent. The pass is then not a measurement, and the design reviewer
  decides on a rerun.
- A refusal by the model or an empty answer ends the run as `error`, which
  counts against the side (`not-done`). The agent does not ask another model
  after a refusal, because a run measures one model.
- When an answer is cut at the output limit, its tool calls do not run. The
  model gets an error for each one and can go on. A cut answer with no tool
  call ends the run as `error`.
- Before each request after the first, it estimates the input from the last
  usage and the new tool results, at two bytes for each token. It ends the run
  as `context-limit` when the estimate passes the limit. For most text and
  code the estimate is high, so a run can end somewhat early. For dense text,
  such as hashes, it can be low; the meter then stops the run one request
  later.
- **A known effect:** a command that runs for more than 5 minutes outlives the
  cache, so the next request pays to write the whole context again. The side
  with slower builds can pay more for this.

**What only a paid request can prove.** The fake API does not check the shape
of a request. So the first paid pass is one run.

The stub sees only the session, as an agent does. It reads the prompt, runs
`node --version` in the sandboxed shell, finds its canned change by a text
in the prompt and its side by the fixture (Field Ledger has a
`nextjshx.config.json`), writes those files (if any), and says that it is
done. A canned change can also list `commands`: the stub runs each one in
the sandboxed shell before it writes the files, on both sides. That is how a
reference solution of a package task installs its package, with
`npm install --offline`. It reports fixed token counts for each turn, opens each request on
the meter first, and gives its own tally of every request as its provider
usage total. In the tests, it can also abort a request, which the meter
then keeps as billed with an unknown cost, and which the reconciliation
shows as a difference.

### Known limits

- **Loopback by port.** The macOS sandbox cannot allow loopback by port: a
  rule that denies one port had no effect in a test on 2026-12-03. So a
  listener that runs before a run stays reachable from the agent. The runner
  records every listener in the run record; one VM or container per run
  would close this.
- **The rest of the host.** The sandbox denies reading the repository, the
  task set, and the pass folder. The home folder, the npm cache, and the lix
  cache stay readable, because the offline installs and the Haxe toolchain
  read them. Another copy of the apps on the host, such as a kept proof
  folder, is also readable. Run a pass on a host without such copies. No
  profile can write any of them (see [One run](#one-run), step 3).
- **The toolchain digests.** Before each grading phase, the runner compares
  two files with their digests at the pass start: the Node binary and the
  browser's main executable. The browser's frameworks and the rest of the
  host are not hashed (the whole Chrome bundle takes about 11 seconds to
  hash): the write confinement and its probe keep them unchanged, and a
  toolchain that the agent's user cannot write is the host rule. The hidden
  tests of a task with its own Playwright configuration must start the
  grading browser too: only that executable may check in with the Launch
  Services daemon (see [Task sets](#task-sets)).
- **Lockfile changes.** A package whose lockfile entry changed is not
  compared with anything: npm wrote it.
- **Escape scan.** The scan compares each file with its version before the
  run, so moving a file that already has an escape counts as adding it. The
  Haxe scan is a small lexer, not the Haxe compiler.
- **Processes that leave the group.** When the session ends, the harness
  kills the process group of each shell command, so a background job such as
  `npm run dev &` dies with it. Each check, the shared spec, and the hidden
  tests run in their own process group too, which the runner kills when the
  phase ends. A process that leaves its group, with `setsid` or as a daemon
  that detaches, is not killed with it. The runner finds it only by its
  working folder or an open file in the run's folders, after the session and
  after the grading: one that moves to another folder and keeps no file
  open there is not found, and it can still change the fixture during the
  grading. Its sandbox profile stays with it, so it can write only the
  fixture and its own phase's folders: it cannot reach the hidden tests'
  scratch or temporary folder, or a tool of the host. The recheck after the
  grading sees a change to an authored file, but not a change to build
  output or run state, such as the apps' `.data` folder while the hidden
  tests run. A system daemon with only a file open in the run's folders is
  left out, so that Spotlight's indexer does not count. One VM or container
  per run would close this too.
- **A development server that outlives the session.** On the Field Ledger
  side, `nextjshx dev` keeps a lease, `.nextjshx/dev-session.json`, with its
  own process ID and host name. The lease counts as held when it names a
  running process on this host or any process on another host, or when it
  cannot be read. While it is held, `build`, `typecheck`, and `generate`
  stop with `NXHX-CLI-DEV-0010`. So a dev session that outlived the agent's
  session would fail the graded build and type check on that side only. The
  process that holds the lease is the `nextjshx` CLI, which runs in the
  shell command's process group, so the kill at the end of the session ends
  it. The lease then names a stopped process on this host, which the CLI
  treats as stale, and the graded commands go on. A CLI test covers this
  ("a lease left by a dev process that no longer runs does not block
  typecheck"). On 2026-12-04, the process group of `npm run dev` in a Field
  Ledger fixture got `SIGKILL`, as at the end of a session. The lease
  stayed and named a stopped process. A new `nextjshx dev` took the lease
  over, and `npm run typecheck` passed the lease check. Only a new process
  with the same process ID would make the lease count as held again
  (nxhx-s8y.1.38). In the same trials, `nextjshx dev` started `next dev` in
  a process group of its own, so the kill did not end `next dev`: it kept
  running and kept its port, and a run that left `npm run dev` running got
  `harness-fault` on the Field Ledger side only. That is fixed
  (nxhx-s8y.1.39): `next dev` now stays in the process group of
  `nextjshx dev`, so the kill ends it, as on the twin's side. Also, after one
  `next dev` run, Field Ledger's graded type check and build failed with
  duplicate declarations from the route types in `.next/dev/types`. That is
  fixed too (nxhx-s8y.1.40). The [fixture proof](#prove-the-fixtures) now
  checks both on each side: it runs `npm run dev`, kills its process group,
  finds no process left, and then the build and the type check pass. The
  runner's search after the session still finds a server that outlives the
  kill by its working folder, kills it, and gives the run `harness-fault`.
- **Launch routes.** The profiles start from `(allow default)` and deny
  the launch routes by name: the three sandbox operations and the Mach
  services of Launch Services, Apple Events, ServiceManagement, login
  items, and background tasks. A deny-default base would deny a route that
  this list misses, but the grading browser alone looked up 48 Mach
  services in a test on 2026-12-04, and an allowlist that a macOS update
  breaks would fail the browser where no probe looks. The probe tries the
  launchd and Launch Services routes; it does not send an Apple Event,
  because no harmless target exists, so only the profile text test covers
  `appleevent-send`. On macOS 15, launchd already refused a job from
  `(allow default)` (it needs an explicit `(allow job-creation)`), but
  Launch Services went on to look for the app to open until `lsopen` was
  denied. The grading
  browser's own executable may still reach the Launch Services daemon, so
  that executable, started with other options by the app of the shared
  spec, is the one remaining way to that daemon; `lsopen` stays denied for
  it.
- **Unix sockets during the grading.** The profiles of the shared spec and
  the hidden tests allow Unix sockets only in the phase's own temporary
  folder, where the grading browser binds its single-instance socket
  (`MAC_CHROMIUM_TMPDIR`). Before nxhx-s8y.6.16 closed the write
  confinement, the rule matched Chrome's folders in the user's temporary
  folder by name, so it reached the `SingletonSocket` of any Chrome on the
  host, which takes commands such as opening a URL in a signed-in profile.
  Now no profile reaches those folders. The runner still counts, before the
  grading and again before the shared spec, each such folder that holds a
  socket, and with one the pass is not measured. A folder of a browser that
  did not exit cleanly counts too; delete it. The host rule stays: no
  browser running. The agent's sandbox, and so the agent's session, the
  build, the type check, the lint, and the app of the hidden tests, allows
  no Unix socket at all.
- **The app of the shared spec.** The shared spec is frozen, and it starts
  the app itself, so that app runs under the spec's profile, not the
  agent's: it can read the repository (Playwright needs it) and reach the
  grading browser's socket. It cannot read the task set or another run, and
  it cannot write outside the fixture and the spec's scratch and temporary
  folders. The spec's result comes on Playwright's stdout, which the app
  cannot write.
- **The runner is not frozen.** It decides which runs are clean, as the D4
  runner decides bands. It needs a freeze with design-reviewer sign-off
  before the baseline.

### First dry run

`npm run benchmark:d8:dry-run -- --trial --spec-retries 2` ran on 2026-12-03:
a trial (`--allow-dirty`) on commit `d887f99` with the runner change, with
Node 20.19.3, npm 10.8.2, and Haxe 4.3.7 on macOS (Darwin 24.4.0, arm64).
It used the two placeholder tasks, not the open set: the open set does not
exist yet (nxhx-s8y.6.2). It made four runs, each with its own fixtures:

| Task | Side | Result | Cost | Time |
| --- | --- | --- | --- | --- |
| health-route | field-ledger | clean | $0.0152 | 256 s |
| health-route | field-ledger-ts | clean | $0.0142 | 436 s |
| echo-route | field-ledger | not clean: hidden-behavior, hidden-boundary | $0.0119 | 379 s |
| echo-route | field-ledger-ts | not clean: hidden-behavior, hidden-boundary | $0.0119 | 188 s |

The stub makes no change for the echo task, so both of its hidden scenarios
failed on both sides, as they must. Every run passed the build, the type
check, the twin's lint, and all 14 shared spec tests; in two runs one spec
test passed on a retry. The sandbox probe passed before each run. The costs
use the unverified Sonnet prices. The report gave the clean-run rates (50%
on each side, interval 0% to 100% with two tasks), the failed boundary
scenarios, the median costs, the target checks, and the four reasons why it
is not a measurement. It held no absolute path.

Each run recorded about 125 reachable listeners on the development host
where the dry run ran, about 100 of them TCP. So a shared development host
cannot run a measured pass, because an agent could reach its local services
through loopback. A measured pass needs a host without them, or
one VM or container per run.

An earlier try graded the type check before the build. On a fresh Field
Ledger fixture, `nextjshx typecheck` stopped with `NXHX-CLI-TYPECHECK-0006`,
because nothing was generated yet. So the build now runs first. (Since
nxhx-s8y.1.28 the type check generates on a fresh fixture, and since
nxhx-s8y.1.37 after any Haxe edit; step 7 of [One run](#one-run) gives the
reason that the build still runs first.)

### Dry run after the first review

The design review of `b3bc4b4` changed the grading (it now runs in a
sandbox, and scenarios are matched by name) and the run loop. So one
placeholder task, the health endpoint, ran again on one side
(`--sides field-ledger`) as a trial on 2026-12-03, with the stub. The run
was clean: the build, the type check, all 14 shared spec tests with no
retry, and both hidden scenarios passed, with the browser and the app inside
the grading sandbox. It cost $0.0152 and took 279 seconds. The report gave
seven reasons why it is not a measurement: the four of the first dry run,
one expected run missing (the twin side), reachable listeners with no
listener baseline, and the three grading files not in the freeze manifest.

### Dry run after the before-freeze changes

The changes of nxhx-s8y.6.16 moved the build, the type check, the lint, and
the app of the hidden tests to the agent's profile, and changed the meter
and the report. So the health endpoint task ran again on one side
(`--sides field-ledger`) as a trial on 2026-12-04, with the stub, from a
one-task copy of the placeholder set. The run was clean: the build and the
type check passed under the agent's profile, all 14 shared spec tests passed
with no retry under the spec's profile, and both hidden scenarios passed
against the app that the runner started. It cost $0.0152 and took 376
seconds. The stub's provider total matched the meter in every token class,
with no request of unknown cost. The report gave eight reasons why it is
not a measurement: the four of the first dry run, one expected run missing,
reachable listeners with no listener baseline, the three grading files not
in the freeze manifest, and Chrome folders with a socket before the
grading. The development host had 45 such folders, from its own browser and
from other browser runs, and 126 reachable listeners. A measured pass needs
a host where no browser runs.

### Dry run after the write confinement

The write confinement and the process groups of nxhx-s8y.6.16 changed every
sandbox profile. So the health endpoint task ran again on one side
(`--sides field-ledger`) as a trial on 2026-12-04, with the stub, from a
one-task copy of the placeholder set. Before the agent started, the probes
in the agent's, the shared spec's, and the hidden tests' profiles passed:
each refused a new file in every folder outside its own, the Node folder,
the browser's folder, and the caches included. The run was clean: the build
(78 seconds) and the type check (36 seconds) passed under the agent's
profile, all 14 shared spec tests passed with no retry under the spec's
profile, with the browser's socket in the spec's own temporary folder, and
both hidden scenarios passed. The digests of Node and the browser held
before both grading phases, and no process group outlived its kill. The run
cost $0.0152 and took 287 seconds. The report gave the same eight reasons
why it is not a measurement as the run before.

### Dry run after the launch denials

The launch denials, the launch probes, the recheck of the authored files,
and the search for processes that left their group (nxhx-s8y.6.16) changed
every profile and the end of each run. So the health endpoint task ran
again on one side (`--sides field-ledger`) as a trial on 2026-12-04, with
the stub, from a one-task copy of the placeholder set. Before the agent
started, the probes in the agent's, the shared spec's, and the hidden
tests' profiles passed: each refused the writes as before, launchd made no
job, and the open through Launch Services failed with permErr. The run was
clean: the build (63 seconds) and the type check (24 seconds) passed under
the agent's profile, all 14 shared spec tests passed with no retry, with
the grading browser started under the new denials, and both hidden
scenarios passed. After the grading, no authored file differed from the
escape scan, and no process was found in the run's folders after the
session or after the grading. The run cost $0.0152 and took 209 seconds.
The report gave the same eight reasons why it is not a measurement as the
run before.

The first try of this run stopped at the agent's probe: the refusal was
there, but the probe cut its error text at 300 characters, and the long
fixture path pushed the `-54` past the cut. The probe now names the bundle
as `<probe bundle>` in that text, and a test with a long fixture path
covers it.

### The output of `next dev` and the type check

Step 6 of [One run](#one-run) removes `.next/dev` before the grading. A run
on 2026-12-04 showed why. It used the Field Ledger and twin fixtures of the
first try of the [proof after the before-baseline changes](#prove-the-fixtures),
after their proof steps, with the pinned Next release. In each fixture,
`npm run dev` ran with the network off until the server answered and
`next dev` had written `.next/dev/types`. Field Ledger's server ran under
webpack, the macOS choice of `nextjshx dev` before nxhx-s8y.1.55, and the
twin's under Turbopack (see
[the bundler of these development servers](#prove-the-fixtures)). Then the
process group of each `npm run dev` got `SIGKILL`. Then the API route went:
`app/api/todos/route.ts` in the twin, `haxe/todoapp/routes/TodoApi.hx` in
Field Ledger. No other file uses it.

- In the twin, `npm run typecheck` failed with the route types of
  `next dev` still there: `.next/dev/types/validator.ts` imports the deleted
  route (`TS2307: Cannot find module '../../../app/api/todos/route.js'`).
  With `.next/dev` removed, it passed.
- In Field Ledger, `npm run typecheck` passed both times. It removed the
  route file that NextJsHx had written, and it leaves `.next/dev/types` out
  (nxhx-s8y.1.40).

So without the removal, the same agent work could fail the twin's graded
type check and pass Field Ledger's. A test covers the removal: it runs
under the agent's profile, it keeps the rest of `.next`, and when `.next`
is a link out of the fixture, the sandbox refuses it and the files outside
stay.

### Dry run after the before-baseline changes

The changes of nxhx-s8y.6.15 added the agent detector at the pass start,
the removal of `.next/dev`, the `AGENTS.md` counts, and the lix cache
hashes. So the health endpoint task ran again on both sides as a trial on
2026-12-04, with the stub, from a one-task copy of the placeholder set, on
the tree of the proof above. Next.js's detector found no agent in the
agent's environment (`{ "isAgent": false }`). Both runs were clean: the
build, the type check, the twin's lint, all 14 shared spec tests with no
retry, and both hidden scenarios passed. Neither fixture held `.next/dev`,
so the runner removed nothing, and both records hold the hashes of
genes-ts and helder.set. The report's `AGENTS.md` table gave one
`unchanged` run on each side. The runs cost $0.0152 (Field Ledger) and
$0.0142 (twin) and took 151 and 114 seconds. The report gave seven reasons
why it is not a measurement: the placeholder tasks, the stub, the
unverified prices, the trial fixtures, reachable listeners with no listener
baseline, Chrome folders with a socket before the grading, and the three
grading files not in the freeze manifest.

A first try stopped before the second run: the trial record of the second
run listed another SHA-256 for `docs/dx-benchmark.md`, which changed while
the pass ran, so the runner refused fixtures from another tree, as it must.
