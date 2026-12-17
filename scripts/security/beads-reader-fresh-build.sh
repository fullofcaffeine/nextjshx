#!/usr/bin/env bash
# The security.beads-reader lane (nxhx-s8y.1.128). It builds bd and the Beads
# reader with scripts/ci/install-beads.sh, as npm run beads:install-pinned
# does, but into a temporary folder. Then it runs the reader tests
# (npm run test:beads-reader) against that build. So a change to the reader,
# its tests, or the installer is tested on a fresh build, and the pinned build
# in .cache/beads-bin, which the pre-push scan uses, stays as it is.
#
# The installer keeps the verified source archive in .cache/beads-source and
# verifies its SHA-256 again on each use. Go keeps the modules of the pinned
# go.sum in its own module cache. So a later run needs no download.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
build_dir="$(mktemp -d "${TMPDIR:-/tmp}/nextjshx-beads-reader-build.XXXXXX")"
trap 'rm -rf "$build_dir"' EXIT

bash "$ROOT_DIR/scripts/ci/install-beads.sh" \
  --install-dir "$build_dir" \
  --archive-cache "$ROOT_DIR/.cache/beads-source"

NEXTJSHX_BD_BIN="$build_dir/bd" NEXTJSHX_BEADS_READER_BIN="$build_dir/beads-reader" \
  npm --prefix "$ROOT_DIR" run test:beads-reader
