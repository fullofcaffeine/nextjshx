# Field Ledger — TypeScript twin

This is Field Ledger, the flagship todo app from `examples/todoapp-next`, written the way a
strong Next.js team would write it in plain TypeScript. It is the baseline for comparing
NextJsHx with ordinary Next.js, so it must keep the same behavior: routes, accessible names,
test ids, persistence format, and security properties.

Stack: Next.js 16 App Router (Cache Components, typed routes, React Compiler), strict
TypeScript, zod at every boundary, next-safe-action for Server Actions, nuqs, dnd-kit,
Recharts, cmdk, and shadcn/ui components on Tailwind. `app/ledger.css` is the Haxe app's
stylesheet, copied unchanged.

This is a standalone app with its own lockfile, not an npm workspace.

## Run it

```sh
npm ci
npm run build && npm start   # http://localhost:3000
npm run typecheck            # next typegen && tsc --noEmit
npm run lint
```

State lives in `.data/` (override with `FIELD_LEDGER_DATA_DIR`); the tracked seed is
`data/seed.tsv`. `FIELD_LEDGER_DETAIL_DELAY_MS` adds latency to the detail page.

## Test it

The twin runs the same Playwright journeys as the Haxe app. From the repository root, after
`npm ci` there:

```sh
npm --prefix benchmarks/field-ledger-ts run build
npx playwright test -c benchmarks/field-ledger-ts/playwright.config.mjs
```

## Deviations from the Haxe app

- Copy that names the implementation says TypeScript, not Haxe/NextJsHx.
- The error boundary calls `retry()` (Next 16.4), not `reset()`.
- API issue codes are zod's codes; only `invalid_json` matches the Haxe app.
- The detail delay accepts 0–5000 ms, not the Haxe allowlist.
- The read cache is per process ("use cache"), with no per-run scope.
- Action FormData goes through `Object.fromEntries`: a repeated field keeps its last value.
- Issue rows have no `data-code`, and the `data-sortable-*` attributes are gone.
- Every drag end that does not move a row reports "stayed in place".
- No ref-based double-submit guard; pending state disables the controls.
- A rejected reorder reports its issue on `form.ids`, not `form.id`.
- No `generateStaticParams`: the detail page awaits `connection()`.

## Keep it honest

Change this app only to keep it equivalent to the Haxe app, and keep it equally idiomatic:
neither padded nor golfed.
