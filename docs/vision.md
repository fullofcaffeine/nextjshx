# NextJsHx vision and production-ready definition

This page states what NextJsHx is for, how we measure whether it is better
than writing the same application in TypeScript, and when it is ready for a
production release. The roadmap in Beads follows this page. When a task and
this page disagree, update one of them in the same change.

## Goal

Write ordinary Next.js applications with **less code, more safety, and more
pleasure** than idiomatic TypeScript, while Next.js stays the runtime, router,
bundler, and deployment model.

NextJsHx is **AI-first**: we design it first for AI agents that work with a
person. The aim is that the compiler tells the agent early what is wrong and
where, and that the person reviews typed source. What helps an agent must also
help a person who reads or writes the code. This aim is a bet, and D8 tests it.

"Better" is a measured claim. It is not a slogan. Every target below is
compared with an *equally idiomatic* TypeScript twin of the same application.
The twin uses Next 16 App Router, strict TypeScript, `typedRoutes` and the
global `PageProps<'/route'>` helpers, React Compiler, zod for boundary
validation, a published typed Server Action library, the official React Hooks
lint, and `server-only`. A separate agent writes the twin without seeing the
targets. The twin must be the code a strong Next.js team would write. It must
not be padded to make Haxe look good.

## Built for agent engineering

AI agents, working with a person, will write most NextJsHx code. Our
hypothesis: for an agent, a strict compiler that knows the project is worth
more than fluency in the language. This is a bet. D8 tests it, and the bet
gate can stop it.

We judge the whole loop of an agent: whether the result is correct, how many
repairs it needs, and what it costs. The token count of the code is one part of
that cost. We do not give up readable code or a compile-time check to make it
smaller. D1 and the bet gate do not change.

What holds today: Field Ledger uses no `Dynamic`, `cast`, or `untyped`, by
rule. Diagnostics carry a stable code and the authored position. The Pages
Router is not bound.

What we will build:

1. **Enforced strictness.** The compiler rejects `Dynamic`, `cast`, `untyped`,
   and inline JavaScript in application code, and checks null safety. Externs
   are generated from `.d.ts` files.
2. **One source of truth.** Types derive codecs, forms, hrefs, and params.
3. **Compile-time project knowledge.** Wrong environment names, assets, route
   params, and client/server imports fail in `nextjshx typecheck`.
4. **A curated surface.** Application code imports `nextjs.*`. Deprecated and
   unstable Next APIs stay in `nextjs.raw.*`, and using them from application
   code is a diagnostic.
5. **Diagnostics with fixes.** Every `NXHX-*` diagnostic gives the code, the
   authored position, one fix sentence, and a catalogue link. `--json` prints
   them as records. Errors in generated TypeScript map back to the authored
   position.
6. **Agent onboarding.** The starter ships a short `AGENTS.md` that lists the
   Haxe and HXX slips seen most often in D8 open-set runs.

Known costs, which D8 measures:

- Models know little Haxe and no NextJsHx API, so each session pays for docs.
- New npm packages need externs.
- Each check runs Haxe and then `tsc`.
- Runtime errors point at generated code.
- Next.js keeps improving its own agent support.

If D8 fails, we report it. We do not change the measure.

## What "better than TypeScript" means

There are two measured pairs:

1. Field Ledger (`examples/todoapp-next`) and its TypeScript twin.
2. A port of the official Next.js Learn dashboard. Here Vercel's own
   TypeScript code is the twin, counted unchanged, so the comparison does not
   depend on an application designed around Haxe strengths.

| Id | Target | Measure |
| --- | --- | --- |
| D1 | Less authored code | Authored code tokens are at most 0.90x the twin's overall, at most 0.75x in the boundary areas (Server Actions, codecs and validation, Route Handlers), and at most 1.00x in every feature area. Application-owned externs and bindings count, unless CI regenerates them byte-identically from `.d.ts` files. CSS counts as CSS on both sides. Framework code counts as free only where the twin's counterpart is a published npm package. |
| D2 | Fewer imports | Total imports and the largest import count in one file are both at most the twin's. Package preludes (`import.hx`) carry the common imports. |
| D3 | Small first app | A layout, a page, a dynamic route, and a client component need no more tokens than the twin, counting every file that is not generated. They need no hand-written configuration beyond defaults. |
| D4 | Earlier errors | A catalogue of 20 realistic mistakes. The design reviewer chooses at least half of them from external lists, including mistakes that TypeScript tooling catches well. NextJsHx rejects every mistake no later than the twin does, and at least five strictly earlier. The twin's "compile time" is `tsc`, ESLint, and `next build` together. |
| D5 | Clean output | Generated application modules contain no Haxe runtime registration (`Register`, `__name__`, `$hxClasses`) and no `any`. Client first-load JavaScript is at most the twin's plus 5%. |
| D6 | A fast loop | Warm edit-to-diagnostic p50 is at most the twin's. Warm edit-to-rendered p50 is at most the twin's plus 300 ms. We publish p50 and p95 for both. |
| D7 | Editor support | Completion, hover, and go-to-definition work in HXX in VS Code with the Haxe extension. The setup is documented and tested on the starter. |
| D8 | Agent outcomes | Fresh agents implement 10 sealed feature tasks on each side. (a) The NextJsHx clean-run rate is at most 10 points below the twin's, at 90% confidence. (b) NextJsHx has fewer failed boundary scenarios (invalid input, bad params, missing configuration), at 90% confidence. (c) Median cost per run is at most 1.25 times the twin's. |

D1 was restated on 2026-12-02 by owner decision. The density design review measured Field Ledger at
1.72x the twin's code tokens and projected a best of 0.89x with every proposed change. Markup and
shadcn primitives are the same size on both sides, so 0.80x overall would need golfing.

[`docs/dx-benchmark.md`](dx-benchmark.md) records the current value of each
target and the command that measured it.

**No gaming.** Before any NextJsHx feature is measured, the twins, the mistake
catalogue, and the counting script are frozen with recorded hashes. Any later
change needs design-reviewer sign-off. The loop never redefines a target to
pass it. An unmet target is reported to the owner.

**D8 rules.**

- **Tasks.** The design reviewer writes them and the owner approves the list.
  At least half come from external sources. At least two need an npm package
  with no binding. At least one is a bug fix. Half run on each measured pair.
  Task text describes behavior only. Three more tasks are open for
  development.
- **Sealing.** Sealed tasks and hidden tests stay outside the repository, and
  only their hashes are committed. The loop sees totals and defect classes
  only.
- **Fixtures.** Each side is a standalone copy installed from packed
  artifacts. Each has an `AGENTS.md` from one template with one line limit.
  Web access is off.
- **Runs.** Two pinned models. One harness with shell and file tools. The same
  prompt, context limit, and budget cap. Five runs per task, side, and model.
  A run ends when the agent says it is done. The owner sets the models and the
  budget.
- **Clean run.** Every hidden scenario passes. Typecheck, lint, build, and
  existing tests pass. No escape is added (`cast`, `untyped`, `Dynamic`;
  `any`, `!`, `@ts-ignore`, `eslint-disable`). A run that hits the cap is not
  clean.
- **Cost.** List price of uncached input, cache-write, cache-read, and output
  tokens. Each is reported. Every run counts.
- **Statistics.** Bootstrap intervals that resample tasks. The sealed set runs
  once at the gate (three runs per cell) and once at release. A rerun needs a
  harness fault that the design reviewer confirms.

## Haxe strengths we build on

1. **One declaration, many derived uses.** Macros derive code from a single
   declaration, so the developer does not write it twice.
   - A route contract gives the href companion, the decoded params, typed
     `generateStaticParams`, and sitemap entries.
   - A data type gives its codec: decode, encode, and validation. Server
     Functions, Route Handlers, search params, forms, environment variables,
     and content all use that codec. No schema duplicates a type.
   - A form comes from its input type. The type gives the field names, the
     defaults, the typed field errors, and progressive enhancement through the
     native `<form action>`.
2. **Typed HXX that knows the framework.**
   - Writing `<Counter/>` in a Server Component resolves to the client
     boundary automatically.
   - Enum-abstract props accept string literals (`variant="outline"`).
   - `aria-*` and `data-*` keep their native names.
   - Children, refs, and callbacks are checked at the HXX span.
3. **Closed states that are exhaustive by default.**
   - Algebraic data types model async and UI states, action results, and
     decode results.
   - Abstracts with invariants are parsed at every boundary. An invalid route
     param becomes `notFound()`.
4. **Compile-time knowledge of the project.**
   - Typed environment variables, with server and client separation.
   - Assets that must exist, with image dimensions read at compile time.
   - Exact CSS Module keys.
   - Content collections typed from frontmatter.
   - Metadata derived from the same data as the page.
5. **Less ceremony.**
   - Module-level functions for every convention: pages, layouts, components,
     Hooks, actions, and Route Handlers.
   - Package preludes instead of 20-line import blocks.
   - Zero-configuration defaults.
   - `notFound()` and `redirect()` typed as functions that never return.
   - A `render` function with no parameters when a page needs none.
6. **Safe by default.**
   - Server Function arguments are decoded at runtime, not only typed.
   - Route params and href values are validated.
   - Server-only modules cannot reach the client graph, even through an
     unclassified helper module.

A capability that is not specific to Next.js belongs in genes-ts or
`genes.react`, as `AGENTS.md` explains. Examples are codec derivation,
module-level React components, and Hook dependency inference. The loop may
open genes pull requests from an isolated worktree under the genes repository's
own rules. Framework-neutral code may incubate in `nextjs.*` only behind a
filed extraction task. NextJsHx pins only merged genes commits. While an
upstream change waits for review, the loop continues with other ready work.

## Non-goals for the first production release

- A parallel router or runtime. Next.js stays the semantic oracle.
- Parity with the Pages Router.
- ContractHx (one Haxe contract compiled to a Next client and a Phoenix or
  Rails server). It remains the strategic next step after the first
  production release.
- Separate `optimized` and `reviewable` output profiles. The first release
  ships one output, and that output meets D5.
- Typed content collections. Checked assets are in scope.

## Production-ready definition

NextJsHx is production-ready when all of these hold on one commit of `main`:

| Id | Condition |
| --- | --- |
| P1 | **Security.** No critical or high advisory in production dependencies, checked when the release candidate is cut and again at publication. No audit exception without an expiry date. Next.js is on the current stable minor. A documented upgrade runbook exists. |
| P2 | **Installation.** A new application starts from an empty directory with one documented command (`npm create nextjshx@latest`). It needs only a supported Node.js release (any patch of 22, 24, or 26; Node 20 reached end of life in April 2026). The generated project installs Haxe through a lix development dependency. `dev`, `build`, and `start` all work. CI tests this from the packed artifacts. |
| P3 | **Developer experience.** Targets D1 to D8 are met and recorded in `docs/dx-benchmark.md`, measured with the frozen twins, catalogue, and counting script. |
| P4 | **Documentation.** A ten-minute first-app guide. Task guides for routes, data, forms, actions, client components, styling, environment, and deployment. An API reference. A diagnostic catalogue. Editor setup. Migration from TypeScript through mixed adoption. A fresh agent with no prior context builds a named feature from the docs alone. |
| P5 | **Quality.** CI is green on `main`. The starter, Field Ledger, and the showcases pass a real Next production build and browser tests. Every `NXHX-*` diagnostic has a negative fixture. |
| P6 | **Upstream.** genes-ts and `@genes-ts/tooling` are on current releases. Every known compiler gap is fixed upstream, or filed with its workaround documented. |
| P7 | **Distribution.** The license is MIT. The CLI and `create-nextjshx` are on npm. The Haxe library installs through lix from a GitHub Release. |
| P8 | **Caf.** NextJsHx is linked into the Caf graph, following an accepted design. The Caf scaffold follows after the release. |
| P9 | **Review.** An independent Fable release review approves the exact release-candidate commit. The reviewer gets the evidence, not the coordinator's summary. |

When P1 to P9 hold, the loop runs the documented release process and
publishes the first release (owner decision of 2026-12-02). The first release
is version 0.1.0: production-quality, with an API that may still change.

## Milestones

- **M0, unstick.** Push the stranded work. Upgrade Next.js to a patched
  release. Relicense to MIT. Slim the process. Get CI green.
- **M1, catch up.** Move genes-ts and the tooling to current releases. Reset
  the tracker. Send compiler gaps upstream.
- **Bet gate.** Freeze the benchmarks first. Name the bet-test
  slice in Beads before work starts. Tag the last commit before the slice as
  the baseline commit. The slice can start before the D8 baseline runs (owner
  decision of 2026-12-23). The baseline then runs on the Field Ledger of the
  tagged commit, before the gate measurement. It uses the models and the host
  of the gate measurement. After M1
  and the slice, the design reviewer measures D1, D2, D4, and D8 once and
  reports to the owner. The owner decides: continue, narrow the claim, keep
  NextJsHx as the genes-ts proving ground, or stop. The report recommends
  "continue" only if all hold:
  - Authored code tokens are at most 1.2x the twin's overall, each slice change
    lands within 20% of its projected saving, the boundary areas are at most
    0.80x, and an itemized list of remaining changes, each measured on one
    file, reaches 0.90x.
  - At least three catalogue mistakes are rejected in an earlier band. At
    most three are rejected later, each with a task.
  - The D8 clean-run rate is at most 15 points below the twin's, at 90%
    confidence. Median cost is at most 1.5x. Both improve on the baseline.

  Until the owner decides, the loop works only on the bet-test slice, M0, M1,
  security, and upstream genes tasks.
- **M2, authoring better than TypeScript.** Build the six strengths above, and
  measure D1 to D5 against the TypeScript twins.
- **M3, ship.** Starter and `create-nextjshx`, packaging, documentation,
  editor support, the D6 and D7 measurements, and the Caf graph link. The
  Caf scaffold design starts here and lands after the release.
- **M4, release.** The release review (P9) and publication.
