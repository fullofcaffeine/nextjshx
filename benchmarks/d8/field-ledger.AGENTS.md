# Field Ledger

Field Ledger is a todo app on the Next.js App Router, written in Haxe with
NextJsHx. NextJsHx compiles the Haxe to TypeScript and writes the Next.js files.

## Stack

Haxe 4.3 (through lix) with genes-ts and NextJsHx, Next.js 16 with Cache
Components and typed routes, React 19, Tailwind CSS 4, nuqs, dnd-kit, Recharts.

## Commands

Run commands in this directory. The dependencies are installed. Web access is
off: add a package with `npm install --offline`, from the npm cache only.

- Type check: `npm run typecheck` (Haxe, then `next typegen` and `tsc`)
- Lint: none; the Haxe compiler checks the HXX markup and its types
- Build: `npm run build`
- Production server: `npm start`
- Development server: `npm run dev`
- Styles: `npm run styles` after a CSS edit or a new Tailwind class in Haxe
- Generate without checks: `npm run generate`

## Layout

- `haxe/todoapp/`: `app/` pages and layouts, `actions/` Server Actions, `cache/`
  cached reads, `routes/` the JSON Route Handler, `client/` Client Components,
  `domain/` and `input/` types and decoding, `persistence/` the TSV store.
- `showcase-ui/`: shadcn/ui components (`src/`) and Haxe externs (`haxe/`).
- `app/`: NextJsHx writes the route files listed in `.nextjshx/manifest.json`.
  `src-gen/` is the compiled Haxe. Edit the Haxe, not the generated files.
- `styles/app.css`: the Tailwind input; `data/seed.tsv`: the seed todos.

## Rules

- Keep strict typing. Do not add `Dynamic`, `cast`, or `untyped`.
- When you finish, the type check, lint, and build must pass.
- Next.js docs for this version are in `node_modules/next/dist/docs/`.
- NextJsHx docs and Haxe API: `docs/` and `src/` in `vendor/nextjshx-haxe/`.
- Decode every input at its boundary with `nextjs.codec`.
