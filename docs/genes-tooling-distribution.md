# How NextJsHx obtains Genes tooling

## Current decision

NextJsHx will not depend on an npm-registry release of `@genes-ts/tooling` yet.

The package source exists in the Genes repository. The npm registry does not
contain a public `@genes-ts/tooling` release. NextJsHx installs the package from
an exact GitHub Release archive instead.

The current setup installs a package archive from a GitHub release whose
immutable-release setting has been checked. That setting prevents the `.tgz`
asset from being replaced after projects start to use it. The recorded SHA-256
checksum provides a second, independent check of the downloaded bytes.

The reviewed archive is now available:

- package: `@genes-ts/tooling` version `0.5.0`.
- Genes source commit: `33cfd69892e0bd4090d1a6814870031713054192`.
- release: [`tooling-v0.5.0`](https://github.com/fullofcaffeine/genes-ts/releases/tag/tooling-v0.5.0).
- archive: [`genes-ts-tooling-0.5.0.tgz`](https://github.com/fullofcaffeine/genes-ts/releases/download/tooling-v0.5.0/genes-ts-tooling-0.5.0.tgz).
- SHA-256: `1b64885214371f7d987f60f9b9974303e22fdf150b64cb0e3a0ba680ba3221c6`.
- npm integrity: `sha512-x3db9dMduNOyP4BEeqLlTmujsnDfUcjQjoZiH3LOwRgrIB1Ti8EINHhaVnQX9e6nZFgnaIoG7P0fWhLAahlT+w==`.
- clean install: Node.js `24.18.0` with npm `11.18.0`.

Version `0.5.0` supplies the complete shared-session handoff that NextJsHx
uses. Genes can check an existing generated app before it takes control of
those files. It can also watch complete input trees that a host declares.

The supported session API returns the exact files that the Genes compiler
owns. It also rejects an unexpected file before NextJsHx publishes a build.
The release keeps the existing ordered support for Haxe libraries outside the
application directory.

The release workflow also checked the archive with npm 10 on Node.js 20.9.0.
Public session events do not contain machine-specific absolute paths.

GitHub marks this release as immutable. This means that GitHub does not permit
changes to the release or its files. The lockfile also checks the archive bytes
during each clean npm install.

## Why we are delaying the npm release

The Genes tooling package is a reusable part of the compiler toolchain. It is
not specific to Next.js. NextJsHx, WordPressHx, and other Haxe-to-JavaScript or
Haxe-to-TypeScript projects can use it.

Publishing it to the npm registry makes a lasting public promise. A published
package name and version cannot later point to different bytes. We want to
prove the first real framework integration before making that promise.

A GitHub archive gives us the same package contents for early integration. It
also lets npm install the package into `node_modules`. The archive delays the
registry release, but it does not permit weaker review or mutable package
bytes.

## What npm means here

`npm` and the npm registry are different things:

- `npm` is the command that installs packages.
- The npm registry is one server from which `npm` can download packages.
- `npm` can also install a local folder, a local archive, a remote archive, or
  a Git repository.

The dependency uses a remote archive URL. It does not use a
registry version such as `@genes-ts/tooling@0.5.0`.

The dependency has this exact form:

```json
{
  "devDependencies": {
    "@genes-ts/tooling": "https://github.com/fullofcaffeine/genes-ts/releases/download/tooling-v0.5.0/genes-ts-tooling-0.5.0.tgz"
  }
}
```

Do not replace this URL with a branch, a moving tag, or a registry version.

## Required record for the archive

Before NextJsHx can depend on the archive, its change must record:

- the exact Genes source commit;
- the exact GitHub release URL;
- the archive SHA-256 checksum;
- the package name and version inside the archive;
- the npm integrity value recorded in the lockfile;
- the Node and npm versions used to install it;
- the tests that prove a clean installation and real Next.js use.

The dependency must use an exact URL. It must not use a branch, a moving tag,
or a URL whose bytes can change.

## How the archive is checked

`npm audit` asks the npm registry about registry packages only, so it skips
this archive without a word. Dependabot alerts do not cover it either,
because the GitHub Advisory Database lists registry packages, not release
archives. So the archive has its own checks.

How its bytes are pinned:

- `support_matrix.json` records the archive URL, its SHA-256, and its npm
  integrity (a SHA-512 hash). `npm run test:support-matrix` requires
  `package.json` to use that exact URL, and `package-lock.json` to lock that
  URL, version, and integrity.
- `npm ci` compares the bytes that it downloads with the lockfile integrity.
  It fails when they differ.
- GitHub marks the release immutable, so its files cannot be replaced.
- `npm run security:audit` downloads the archive from its URL and compares
  its bytes with both recorded hashes. CI runs it on each push, on each pull
  request, and every night. So a changed release file fails CI within a day,
  also while the npm cache in CI still holds the old bytes. The same audit
  fails when another locked package comes from outside the npm registry.

How a vulnerability is found:

- The archive has no npm dependencies of its own: its lockfile entry lists
  none. If a later version adds some, they come from the npm registry, and
  `npm audit` checks them in `package-lock.json`.
- The Genes repository belongs to the same GitHub owner as NextJsHx. A
  vulnerability in the package's own code is reported there, and its fix
  comes as a new immutable `tooling-v*` release.
- To see new releases and published advisories, watch the
  [Genes repository](https://github.com/fullofcaffeine/genes-ts) on GitHub:
  **Watch**, then **Custom**, then **Releases** and **Security alerts**.
- NextJsHx takes a fixed release only through a reviewed release update,
  with the complete record that the previous section lists.

## Sources that are and are not allowed

| Package source | Current use | Reason |
| --- | --- | --- |
| GitHub release `.tgz` with immutable-release protection and an exact checksum | Current source | It gives every machine the same reviewed package bytes without an npm registry release. |
| npm registry package | Deferred | It can become the long-term source after the public package contract is ready. |
| Local `file:../genes/tooling` dependency | Local Genes experiments only | It depends on one developer's directory layout and cannot prove a clean consumer installation. |
| Git branch or moving tag | Not allowed | The same dependency text can produce different package bytes later. |
| Git repository subdirectory | Not used | The supported npm 10 environment cannot reliably install this package from its repository subdirectory. |
| Copied Genes tooling source inside NextJsHx | Not allowed | It creates a second implementation and prevents other Haxe projects from sharing fixes. |

## What users and agents must do

1. Do not run `npm publish` for `@genes-ts/tooling`.
2. Do not add `@genes-ts/tooling@0.5.0` as a registry dependency.
3. Do not change the exact archive URL without a reviewed release update.
4. Do not copy the Genes tooling implementation into this repository.
5. Keep NextJsHx-specific behavior in NextJsHx.
6. Use a local `file:` dependency only for an explicitly marked experiment.
7. Do not treat a local experiment as clean consumer evidence.

`support_matrix.json` is the source of truth for this package identity. The
support-matrix check compares that record with `package.json` and the lockfile.

## Later npm release

The GitHub archive is a temporary delivery method. It does not replace the
long-term npm package.

An npm registry release becomes appropriate after the package has:

- a stable public entry point;
- clear user documentation;
- clean package-content checks;
- at least one proven framework consumer;
- an independent release review;
- a safe first-publication process.

Moving from the archive to npm must not change the package behavior. The
registry package must contain the same reviewed public files and pass the same
consumer tests.

For npm's supported package sources, see the official
[npm install documentation](https://docs.npmjs.com/cli/install/).
