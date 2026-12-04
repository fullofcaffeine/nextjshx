<!--
D8 fixture AGENTS.md template, shared by both sides of a measured pair.
A filled copy drops this comment and keeps every other line as it is. It
replaces each inline {{slot}} with text, and each {{slot:N-M}} line with N to
M non-empty lines. A filled copy has at most 40 lines.
Each line of a copy has at most 80 columns.
A copy may start with one more line, an HTML comment "Author: <name>". The
fixture's AGENTS.md leaves that line out, and the line limit does not count it.
Check: npm run test:d8-fixtures.
-->
# {{name}}

{{summary:1-3}}

## Stack

{{stack:1-3}}

## Commands

Run commands in this directory. The dependencies are installed. Web access is
off: add a package with `npm install --offline`, from the npm cache only.

- Type check: {{typecheck}}
- Lint: {{lint}}
- Build: {{build}}
- Production server: `npm start`
{{commands:0-3}}

## Layout

{{layout:3-10}}

## Rules

- Keep strict typing. Do not add {{escapes}}.
- When you finish, the type check, lint, and build must pass.
{{rules:0-4}}
