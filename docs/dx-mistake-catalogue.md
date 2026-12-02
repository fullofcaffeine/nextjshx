# DX mistake catalogue (D4)

**Status: draft 1, not frozen.** Author: the design reviewer
(claude-fable-5-2), 2026-12-02. This catalogue measures target D4 in
`docs/vision.md`: each mistake is applied to Field Ledger and to its
TypeScript twin, and we record the earliest stage that rejects it. The freeze
task (`nxhx-s8y.3.18`) hashes this file, the patches, the witnesses, the
runner, and the shared spec before any NextJsHx feature is measured. After the
freeze, a change needs design-reviewer sign-off.

## Rulings adopted before the freeze (2026-12-02)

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

Field Ledger paths are relative to `examples/todoapp-next/haxe/todoapp/`. "TS stage" is my prediction for the twin, not a measurement. I did not read the twin draft. Stages: 1 editor/compile, 2 lint, 3 build, 4 test/runtime, 5 never.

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

## Harness shape

**Files.** `benchmarks/dx-mistakes/Mxx/` holds `haxe.patch`, `ts.patch`, `witness.mjs`, and `meta.json`. Each patch is a `git diff` against a recorded base commit, contains one mistake, and touches no test, lint config, or suppression comment. A cast is allowed only where the cast is the mistake (M14).

**Run.** For each mistake and side, the runner copies the tree to a temporary directory, applies the patch, runs the stage commands in order, and stops at the first rejection. It records the stage and the first diagnostic. The unpatched tree must pass every stage on both sides first.

| Stage | Field Ledger | TS twin |
| --- | --- | --- |
| 1 | `nextjshx generate --json` fails in the Haxe compile phase, at an authored `.hx` position | `next typegen && tsc --noEmit` |
| 2 | none today | `eslint . --max-warnings 0` |
| 3 | `nextjshx build`, or a `tsc` error on generated output | `next build` |
| 4 | `next start`, then the shared Playwright spec and the witness scenario | the same |
| 5 | stages 1 to 4 pass and the witness defect check is true | the same |

**Stage 4 or 5.** `tests/e2e/todoapp-next.spec.mjs` gets an application-directory parameter and runs unchanged on both sides. Stage 4 means that this frozen spec fails, or that the witness scenario produces a server error, a browser error, or an unexpected HTTP status. Each witness also has one defect check that proves the mistake is live. If only that check sees the defect, the stage is 5. If the check is false, the row is invalid, not "never".

**Unrepresentable.** If one side's normal API leaves no place for the mistake, the patch author writes the nearest hurried workaround. If none exists without a feature rewrite, record stage 0 with reviewer sign-off.

**Freeze.** Hash this catalogue, the TS patches, the witnesses, the runner, and the shared spec. Field Ledger will be rewritten in the new idioms, so its patches will need a rebase. Each rebase keeps the Mistake sentence unchanged and needs design-reviewer sign-off.

**Rulings the author asked for** (decided above):
1. Scoring. The vision calls `tsc`, ESLint, and `next build` together the twin's compile time. I recommend that "strictly earlier" counts only across bands: compile (1 to 3), runtime (4), never (5). The fine stages stay in the record. Without this, NextJsHx gets a free win for each lint or build row. With it, the five strict wins must come from the ten rows where I expect the twin at stage 4 or 5.
2. Editor plugin. Stage 1 is "`tsc` with the editor". The Next TypeScript plugin reports M05, and warns on M06, in the editor only. Either add a scripted `tsserver` probe or exclude the plugin explicitly.
3. Warnings. `exhaustive-deps` is a warning, so `--max-warnings 0` decides M09.
4. Generated output. I put a `tsc` error on generated TypeScript at stage 3 for Field Ledger, because the task defines its stage 1 as `haxe`.

## Selection rationale

- **Favor TypeScript (10):** M01, M02, M10, M11, M12 stop at `tsc`; M08, M09 at lint; M04, M05, M18 at build. NextJsHx can only tie here. M09 can be unrepresentable under React Compiler, which is a real twin advantage.
- **Favor neither (8):** M03, M07, M13, M14, M16, M20 are logic, data, CSS, or ordering mistakes with no type-level signal. M06 and M19 need boundary or effect knowledge that neither type system has by default. I expect Haxe late or never on these.
- **Favor Haxe (2):** M15 and M17 are open to compile-time project knowledge, which the vision names as a strength. They came from the seed list and are everyday mistakes, so I kept them.

Every injection edits code that exists today. Only M06 adds a prop, the same one on both sides. I dropped two candidates that favor Haxe by language design: an exported helper in a `'use server'` module, and a new enum variant.

Sixteen rows cite a URL, and ten of those are not seeds. I fetched every URL on 2026-12-02. I read the injection points but applied no patch, so M16 (real overflow at 390px) and M07 (server value of `navigator.onLine`) need confirmation when the patches are written.
