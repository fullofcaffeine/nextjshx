# Agent Instructions

NextJsHx is a Next.js-first Haxe framework layer. Typed Haxe compiles through
`genes-ts`; NextJsHx generates small, manifest-owned TypeScript/TSX adapters
for App Router conventions, and the result stays an ordinary Next.js app. More
detail: [architecture](docs/architecture.md), [ADRs](docs/adr/README.md),
[testing](docs/testing.md), and [CONTRIBUTING.md](CONTRIBUTING.md).

## Authority limits

- A task request authorizes scoped working-tree changes, not unrelated commits,
  Git pushes, Dolt pushes, visibility changes, or sibling-repository mutations.
  Follow explicit user and repository authority for those actions.
- Treat sibling repositories such as `../genes`, `../nextjs`, `../next.js`,
  `../haxe.elixir.codex`, `../haxe.ruby`, and `../haxe.c` as read-only
  references unless the active issue and the user explicitly authorize work
  there.
- When authorized work moves into a sibling or upstream repository such as
  `../genes`, first read and follow that repository's complete applicable
  `AGENTS.md` hierarchy, scoped instructions, tracker workflow, test policy,
  formatting rules, security checks, and publication protocol as if operating
  as that repository's native agent. Those target-repository rules govern the
  upstream implementation. Carry NextJsHx context into the work only as
  downstream motivation, reusable requirements, and additional constraints
  that do not conflict; never use this repository's conventions to bypass,
  weaken, or replace the target repository's own rules. Re-check the target
  instructions when changing worktrees, scopes, or task phase because a nested
  `AGENTS.md` may add more specific requirements.
- When a release is part of the active work, run the documented release process
  after its required checks pass. Do not ask for a second confirmation. Do not
  add a separate approval input or approval environment. Starting the release
  workflow is the release action. Stop only when the release version or scope is
  unclear, a required check fails, credentials are missing, or the operation
  could replace or move an existing release. After the workflow finishes,
  verify the exact tag, commit, files, checksums, and published destination.

## Product rules

- Keep the ordinary Next.js runtime, App Router, compiler, bundler, type
  generation, and deployment. Do not add a parallel router or runtime.
- Keep two API layers: `nextjs.raw.*` binds public Next.js entrypoints
  faithfully; `nextjs.*` adds typed ergonomics where Haxe adds value. It must
  need less code, have safer defaults, and fail earlier than raw Next.js, with
  familiar React and Next.js names.
- Interop works both ways: Haxe uses native code through precise externs, and
  TypeScript uses Haxe Hooks, components, and modules through typed exports.
- Haxe checks HXX before any output exists. Strict TypeScript and Next are
  independent second checks.
- Generated TS/TSX must look like careful handwritten Next.js code, for example
  `className="panel"`, not `className={"panel"}`.
- Generated output is manifest-owned. Fail closed on collisions and never
  overwrite an unowned file. Output language (`typescript`, `javascript`) and
  intent (`optimized`, `reviewable`) are independent settings.
- Unsupported behavior fails with an actionable diagnostic. Never weaken a
  check to get a green build, and never hide a Next.js defect with casts or
  edits to `.next`; reduce it to a Next-only reproduction.
- A third-party npm package's installed declarations (`.d.ts`) decide its
  boundary types; pin the package in the reviewed integration inventory.

## Code rules

- Do not use `Dynamic`, `Any`, `untyped`, `cast`, `Reflect`, broad `unknown`,
  unchecked TypeScript assertions, or reflection instead of a typed design. A
  decoded boundary is allowed only when an external contract leaves no typed
  option: keep it to one expression with an inline comment that says why,
  validate at once, convert to a closed type, and test bad input.
- Put each capability in its narrowest reusable owner. A framework-neutral
  Haxe-to-JS/TS mechanism belongs in `genes-ts`; a reusable React, HXX, or
  Hook mechanism belongs in `genes.react`. NextJsHx keeps only Next.js-specific
  composition. Check the pinned genes API first, prove a gap with a minimal
  framework-neutral fixture, and never add Next.js behavior to genes.
- Build the dev loop from `@genes-ts/tooling` primitives. NextJsHx owns `dev`,
  `typecheck`, `build`, the Next process and validation, deciding which
  generated output is accepted and keeping the last accepted output live when a
  compile or check fails, ownership policy, and `NXHX-*` diagnostics.
- `@genes-ts/tooling` is not on the npm registry. Use the exact GitHub Release
  archive recorded in `support_matrix.json`. Do not replace it with a registry
  version, moving Git reference, `file:` dependency, or copied source, and do
  not `npm publish` it. Read `docs/genes-tooling-distribution.md` first.
- Prefer module-level Haxe functions and values. Use a class only when class
  identity or a framework or compiler contract needs it, and say why there.
- Prefer typed collection operations (`map`, `filter`, `find`, `findIndex`,
  `some`, `every`, `flatMap`, `reduce`, `reduceRight`, `at`) when the genes
  output stays close to JavaScript. Inspect the output, and keep a clear loop
  rather than a retained Lambda helper. hxnodejs does not own Array behavior.
- Examples are teaching material. Each one explains why Haxe helps, comments
  the first use of each NextJsHx API, and compares against an equally idiomatic
  vanilla Next.js/TypeScript version that is never made worse on purpose.

## Evidence and testing

- Claims need executable evidence: Haxe fixtures, snapshots, strict TypeScript
  and Next checks, and runtime or browser proof. Performance claims need
  measured warm edit-loop latency and generated-file churn.
- `config/test-lanes.json` owns test topology. Run
  `npm run test:loop:explain -- --staged`, then
  `npm run test:focused -- --id <lane-id>`, then `npm run test:smoke`. CI runs
  every lane. See [docs/testing.md](docs/testing.md).
- For a behavior change, record the scenario, the red command (a command that
  fails before the change), and an independent oracle (a source of the
  expected result that does not come from the code under test). Start a new
  capability with one real Haxe → Genes → strict TypeScript → production
  Next → runtime or browser tracer bullet.
  High-risk changes get a separate verification pass.
- Pull requests state the origin, the change and its limits, a positive
  example, a negative control, and the verification run.

## Workflow and publication safety

- Use Beads (`bd`) for all work, blockers, decisions, and follow-ups; never
  Markdown TODO lists. Run `bd prime`. Keep memory in `bd remember`.
- Install the tracked hooks with `npm run hooks:install`. Never skip them.
- CI is the push gate (owner decision of 2026-12-02). The pre-push hook scans
  for secrets and runs the smoke lanes; CI then runs every lane on each push
  and pull request to `main`. CI finds a problem after the push; it does not
  prevent it. A red CI run on `main` stops new work until it is fixed. The
  full `npm run public:preflight` runs at release and before a repository
  visibility change.
- Publish Beads data with `npm run beads:push`, not a raw `bd dolt push`.
- Never publish secrets, credentials, private vulnerability details, personal
  data, or machine-local absolute paths in Git, artifacts, logs, or Beads.
- End a session with the session-completion steps in [CLAUDE.md](CLAUDE.md).
  The authority limits at the top of this file take precedence: those steps
  push only work that you are already authorized to push.

<!-- BEGIN @genes-ts/tooling:agent-guidance -->
<!-- genes-agent-guidance-version: 1 -->
## Genes development workflow

This project uses Genes to generate TypeScript or JavaScript from typed Haxe.
Use the project commands and settings that the repository documents.

### Keep these owners separate

- Haxe and Genes read authored Haxe and create one complete candidate tree.
- Genes tooling serializes builds and protects the last accepted public tree.
- The host validates candidates and owns framework commands, diagnostics, and server behavior.

Do not make generated files the source of truth. Do not repair a failed build
by editing a candidate or the public generated tree.

### Use this safe development loop

1. Edit authored Haxe, configuration, or other declared inputs.
2. Wait for a structured Genes event that identifies the observed revision.
3. Use `inspect()` to read the current lifecycle state.
4. Use `firstAccepted` before you start a service that needs generated files.
5. Use `waitForIdle()` before tests or tools read the newest accepted generation.
6. Treat an accepted-generation event as the publication barrier.

A failed revision does not erase the last accepted generation. Fix the authored
input and wait for a later accepted generation. Do not infer success from a
delay, a log line, or the presence of one generated file.

### Verify production work

Run the repository's documented production build, validator, and test gates.
A development-session event is not a substitute for those gates. Record the
accepted generation, source revision, and manifest digest when automation needs
an exact handoff.

For the public API and event contract, read the
[Genes tooling guide](https://github.com/fullofcaffeine/genes-ts/blob/main/tooling/README.md)
and the
[DevelopmentSession v1 contract](https://github.com/fullofcaffeine/genes-ts/blob/main/tooling/development-session/v1/README.md).
<!-- END @genes-ts/tooling:agent-guidance -->
