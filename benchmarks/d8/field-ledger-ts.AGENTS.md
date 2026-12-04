<!-- Author: claude-nextjshx:worker-twin-field-ledger, the twin's author -->
# Field Ledger

Field Ledger is a todo app on the Next.js App Router, written in TypeScript.

## Stack

Next.js 16 with Cache Components, typed routes, and the React Compiler, React
19, strict TypeScript, zod, next-safe-action, nuqs, dnd-kit, Recharts, cmdk,
and shadcn/ui on Tailwind CSS 4.

## Commands

Run commands in this directory. The dependencies are installed. Web access is
off: add a package with `npm install --offline`, from the npm cache only.

- Type check: `npm run typecheck` (`next typegen`, then `tsc --noEmit`)
- Lint: `npm run lint` (ESLint with the Next.js rules, zero warnings)
- Build: `npm run build`
- Production server: `npm start`
- Development server: `npm run dev`

## Layout

- `app/`: routes, the root layout, loading, error, and not-found states, and
  the JSON Route Handler in `app/api/todos/route.ts`.
- `components/`: Client Components; `components/ui/` holds shadcn/ui.
- `lib/todos/`: zod schemas, Server Actions, cached queries, the nuqs URL
  state, and the TSV store.
- `lib/safe-action.ts`: the next-safe-action client.
- `data/seed.tsv`: the seed todos. State is written to `.data/`, or to
  `FIELD_LEDGER_DATA_DIR` when it is set.

## Rules

- Keep strict typing. Do not add `any`, `!`, `@ts-ignore`, or `eslint-disable`.
- When you finish, the type check, lint, and build must pass.
- Next.js docs for this version are in `node_modules/next/dist/docs/`.
- Validate every input at its boundary with zod.
