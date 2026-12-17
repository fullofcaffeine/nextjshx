#!/usr/bin/env bash
set -euo pipefail

readonly BEADS_VERSION="1.1.0"
readonly BEADS_COMMIT="7eb428cde13c6d2c4743a76533be8df2d418aff5"
readonly BEADS_ARCHIVE_SHA256="c2903ff26ca0554a1edf0551094ec4ce30ccfd1595aa746944633995f2801ec6"
readonly BEADS_ARCHIVE_URL="https://github.com/gastownhall/beads/archive/${BEADS_COMMIT}.tar.gz"
readonly BEADS_BUILD_LABEL="nextjshx-pinned"
# The read-only Beads reader of the secret scan (nxhx-s8y.1.22). It is built
# inside the verified Beads source tree, so the go.mod and go.sum of the
# pinned commit pin its dependencies; -mod=readonly refuses any other module.
READER_SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/scripts/beads/reader/main.go"
readonly READER_SOURCE

usage() {
  cat <<'USAGE'
Usage: scripts/ci/install-beads.sh --install-dir DIR [--archive FILE] [--archive-cache DIR]

Builds the reviewed Beads commit that fixes NULL values in migrated Dolt
history, and the read-only reader that the Beads secret scan uses
(scripts/beads/reader/main.go) from the same source tree. --archive permits
an already-downloaded archive, but its SHA-256 is still verified before
extraction. --archive-cache keeps the verified archive in DIR and uses it on
later runs instead of a download; its SHA-256 is verified again on each use,
and a cached archive with another checksum fails the install.
USAGE
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    echo "[beads-install] ERROR: sha256sum or shasum is required." >&2
    return 1
  fi
}

install_dir=""
archive=""
archive_cache=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --install-dir)
      if [[ $# -lt 2 ]]; then
        echo "[beads-install] ERROR: --install-dir requires a value." >&2
        exit 1
      fi
      install_dir="$2"
      shift 2
      ;;
    --archive)
      if [[ $# -lt 2 ]]; then
        echo "[beads-install] ERROR: --archive requires a value." >&2
        exit 1
      fi
      archive="$2"
      shift 2
      ;;
    --archive-cache)
      if [[ $# -lt 2 ]]; then
        echo "[beads-install] ERROR: --archive-cache requires a value." >&2
        exit 1
      fi
      archive_cache="$2"
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "[beads-install] ERROR: unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ -z "$install_dir" ]]; then
  echo "[beads-install] ERROR: --install-dir is required." >&2
  exit 1
fi
if ! command -v go >/dev/null 2>&1; then
  echo "[beads-install] ERROR: Go is required to build the pinned Beads source." >&2
  exit 1
fi

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/nextjshx-beads-install.XXXXXX")"
cleanup() {
  rm -rf "$tmp_dir"
}
trap cleanup EXIT

cached_archive=""
from_cache=0
if [[ -n "$archive_cache" ]]; then
  cached_archive="$archive_cache/beads-$BEADS_COMMIT.tar.gz"
fi
if [[ -z "$archive" && -n "$cached_archive" && -f "$cached_archive" ]]; then
  # A copy, so the bytes that pass the checksum are the bytes that tar reads.
  archive="$tmp_dir/beads.tar.gz"
  cp "$cached_archive" "$archive"
  from_cache=1
fi
if [[ -z "$archive" ]]; then
  archive="$tmp_dir/beads.tar.gz"
  curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error \
    --connect-timeout 15 --max-time 300 \
    --retry 5 --retry-all-errors --retry-delay 2 \
    --output "$archive" "$BEADS_ARCHIVE_URL"
elif [[ ! -f "$archive" ]]; then
  echo "[beads-install] ERROR: archive does not exist: $archive" >&2
  exit 1
fi

actual_sha256="$(sha256_file "$archive")"
if [[ "$actual_sha256" != "$BEADS_ARCHIVE_SHA256" ]]; then
  echo "[beads-install] ERROR: checksum mismatch for the pinned Beads source." >&2
  echo "[beads-install] expected: $BEADS_ARCHIVE_SHA256" >&2
  echo "[beads-install] actual:   $actual_sha256" >&2
  if [[ "$from_cache" == 1 ]]; then
    echo "[beads-install] The archive came from the cache. Remove $cached_archive to download it again." >&2
  fi
  exit 1
fi
# Only verified bytes reach the cache. The move makes the cached file appear
# complete or not at all.
if [[ -n "$cached_archive" && ! -f "$cached_archive" ]]; then
  mkdir -p "$archive_cache"
  cp "$archive" "$cached_archive.partial.$$"
  mv -f "$cached_archive.partial.$$" "$cached_archive"
fi

tar -xzf "$archive" -C "$tmp_dir"
source_dir="$tmp_dir/beads-$BEADS_COMMIT"
binary="$tmp_dir/bd"
(
  cd "$source_dir"
  CGO_ENABLED=1 GOFLAGS=-tags=gms_pure_go go build \
    -trimpath \
    -ldflags="-X main.Build=$BEADS_BUILD_LABEL -X main.Commit=$BEADS_COMMIT -X main.Branch=main" \
    -o "$binary" \
    ./cmd/bd
)

expected_version="bd version $BEADS_VERSION ($BEADS_BUILD_LABEL: main@${BEADS_COMMIT:0:12})"
reported_version="$("$binary" version 2>/dev/null | tr -d '\r\n')"
if [[ "$reported_version" != "$expected_version" ]]; then
  echo "[beads-install] ERROR: pinned binary reported an unexpected identity." >&2
  echo "[beads-install] expected: $expected_version" >&2
  echo "[beads-install] actual:   ${reported_version:-none}" >&2
  exit 1
fi

# bd is built first, from the unchanged tree, so its bytes stay those that
# .beads-toolchain pins. The reader carries the SHA-256 of its source, which
# scripts/security/run-beads-gitleaks.sh compares with the checkout.
reader_sha256="$(sha256_file "$READER_SOURCE")"
reader="$tmp_dir/beads-reader"
mkdir "$source_dir/cmd/nextjshx-beads-reader"
cp "$READER_SOURCE" "$source_dir/cmd/nextjshx-beads-reader/main.go"
(
  cd "$source_dir"
  CGO_ENABLED=1 GOFLAGS="-tags=gms_pure_go -mod=readonly" go build \
    -trimpath \
    -ldflags="-X main.sourceSHA256=$reader_sha256" \
    -o "$reader" \
    ./cmd/nextjshx-beads-reader
)
expected_reader="nextjshx-beads-reader source-sha256 $reader_sha256"
reported_reader="$("$reader" version 2>/dev/null | tr -d '\r\n')"
if [[ "$reported_reader" != "$expected_reader" ]]; then
  echo "[beads-install] ERROR: the Beads reader reported an unexpected identity." >&2
  echo "[beads-install] expected: $expected_reader" >&2
  echo "[beads-install] actual:   ${reported_reader:-none}" >&2
  exit 1
fi

mkdir -p "$install_dir"
install -m 0755 "$binary" "$install_dir/bd"
install -m 0755 "$reader" "$install_dir/beads-reader"
echo "[beads-install] Verified Beads $BEADS_VERSION at $BEADS_COMMIT ($BEADS_ARCHIVE_SHA256)"
echo "[beads-install] Built the Beads reader from scripts/beads/reader/main.go ($reader_sha256)"
