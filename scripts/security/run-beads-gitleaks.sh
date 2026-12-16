#!/usr/bin/env bash
set -euo pipefail

# Scans the Beads data that `npm run beads:push` publishes with Gitleaks before
# it can leave the machine.
#
# What beads:push publishes (bd 1.1.0, embedded mode). `bd dolt push` runs
# CALL DOLT_PUSH('origin', <store branch>), and embedded mode always opens
# branch main (beads cmd/bd/store_factory.go, internal/storage/
# versioncontrolops/remotes.go). Dolt then copies every chunk reachable from
# the HEAD commit of main (dolt libraries/doltcore/env/actions/remotes.go:
# Push calls PullChunks on that one commit hash). So the push publishes every
# committed table at every commit of main, and the commit messages. It does
# not publish other branches or uncommitted changes. dolt_ignore (wisps,
# wisp_*, leases, local_metadata, repo_mtimes, ignored_schema_migrations) keeps
# a table only out of commits made after its pattern existed, so older commits
# can still hold such a table.
#
# What this script reads (nxhx-s8y.1.22). It asks bd, with --readonly, where
# the database is (bd context) and which commit main has (bd vc status). Then
# one run of the pinned Beads reader (scripts/beads/reader/main.go, built by
# npm run beads:install-pinned from the verified Beads source) reads that
# commit read-only, in one process:
#   - every commit reachable from it, with committer, author, and message;
#   - every table, the Dolt system tables such as dolt_ignore included, at
#     every one of those commits: each table change with its rows before and
#     after, every column, with the schema of that commit. That covers
#     deleted issues, their comments and events, older memories and kv values,
#     compaction_snapshots, federation_peers, metadata, and the internal
#     tables.
# The reader prints each distinct "<table>.<column>": <value> line once. It
# fails, and this scan fails, when it cannot read a table: it never reports an
# unreadable table as a table without rows. The scan refuses to run if bd
# reads a branch other than main, the branch that `bd dolt push` publishes.
#
# The commit is immutable, so a Beads write during the scan does not change
# what the scan read. The last line of a pass names the commit it checked:
#   [beads-gitleaks] OK: scanned Dolt branch main at commit <hash>
# scripts/beads/push-safe.sh pushes only while HEAD is still that commit.
#
# Gitleaks 8.30 reads stdin in 100,000-byte chunks and scans each chunk on its
# own. It extends a chunk by up to 25,000 bytes to end at a blank line; with no
# blank line in reach, it cuts mid-line and can miss a secret on the cut. So
# every unit written here is at most 20,000 bytes and is followed by a blank
# line: Gitleaks always finds a blank line within reach and never cuts a unit.
# A line longer than 20,000 bytes is written as 20,000-byte windows that start
# every 10,000 bytes, so any secret up to 10,000 bytes long lies whole inside
# one window. Residual: a single secret longer than 10,000 bytes inside a line
# longer than 20,000 bytes can be split. Real keys and tokens are far shorter
# (a JSON-escaped 8192-bit RSA PEM key is about 6,500 bytes).
#
# Default mode (pre-push and npm run beads:push) skips the scan when the exact
# same Dolt commit was already scanned clean by the exact same scanner. It
# records one SHA-256 "state key", never content, in .cache/beads-gitleaks/
# (ignored by Git). The key covers the Dolt branch and commit (a Dolt commit
# hash covers every table at every earlier commit, which is exactly what the
# push publishes), this script, the reader source and binary, the Gitleaks
# version, binary, and config, and the bd version and binary. Any difference
# or a malformed or unreadable record means a full scan. A finding is never
# recorded.
#
# --full (npm run security:beads-history, which public:preflight runs at
# release) ignores the recorded key and always reads and scans everything.

usage() {
  echo "usage: run-beads-gitleaks.sh [--full]" >&2
  exit 2
}

mode="incremental"
if [[ $# -gt 1 ]]; then
  usage
fi
case "${1:-}" in
  "") ;;
  --full) mode="full" ;;
  *) usage ;;
esac

ROOT_DIR="$(git rev-parse --show-toplevel)"
readonly GITLEAKS_VERSION="8.30.0"
readonly BEADS_VERSION="1.1.0"
readonly BEADS_COMMIT="7eb428cde13c6d2c4743a76533be8df2d418aff5"
readonly BEADS_BUILD_LABEL="nextjshx-pinned"
# The only Dolt branch that `bd dolt push` publishes in embedded mode.
readonly PUBLISHED_BRANCH="main"
readonly DEFAULT_BD_BIN="$ROOT_DIR/.cache/beads-bin/bd"
readonly DEFAULT_READER_BIN="$ROOT_DIR/.cache/beads-bin/beads-reader"
readonly READER_SOURCE="$ROOT_DIR/scripts/beads/reader/main.go"
readonly CACHE_DIR="$ROOT_DIR/.cache/beads-gitleaks"
readonly CACHE_FILE="$CACHE_DIR/clean-state-v1"
BD_BIN="${NEXTJSHX_BD_BIN:-$DEFAULT_BD_BIN}"
READER_BIN="${NEXTJSHX_BEADS_READER_BIN:-$DEFAULT_READER_BIN}"

for command_name in jq gitleaks; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "[beads-gitleaks] ERROR: $command_name is required." >&2
    exit 1
  fi
done

if command -v sha256sum >/dev/null 2>&1; then
  sha256_of() { sha256sum "$@" | awk '{ print $1 }'; }
elif command -v shasum >/dev/null 2>&1; then
  sha256_of() { shasum -a 256 "$@" | awk '{ print $1 }'; }
else
  echo "[beads-gitleaks] ERROR: sha256sum or shasum is required." >&2
  exit 1
fi

if [[ ! -x "$BD_BIN" ]]; then
  echo "[beads-gitleaks] ERROR: the reviewed Beads binary is missing: $BD_BIN" >&2
  echo "[beads-gitleaks] Run npm run beads:install-pinned, then retry." >&2
  exit 1
fi

expected_bd_version="bd version $BEADS_VERSION ($BEADS_BUILD_LABEL: main@${BEADS_COMMIT:0:12})"
reported_bd_version="$("$BD_BIN" version 2>/dev/null | tr -d '\r\n')"
if [[ "$reported_bd_version" != "$expected_bd_version" ]]; then
  echo "[beads-gitleaks] ERROR: expected $expected_bd_version, found ${reported_bd_version:-none}." >&2
  echo "[beads-gitleaks] Run npm run beads:install-pinned to restore the reviewed binary." >&2
  exit 1
fi

# The reader must be built from the reader source in this checkout.
if [[ ! -x "$READER_BIN" ]]; then
  echo "[beads-gitleaks] ERROR: the Beads reader is missing: $READER_BIN" >&2
  echo "[beads-gitleaks] Run npm run beads:install-pinned, then retry." >&2
  exit 1
fi
expected_reader="nextjshx-beads-reader source-sha256 $(sha256_of "$READER_SOURCE")"
reported_reader="$("$READER_BIN" version 2>/dev/null | tr -d '\r\n')"
if [[ "$reported_reader" != "$expected_reader" ]]; then
  echo "[beads-gitleaks] ERROR: expected $expected_reader, found ${reported_reader:-none}." >&2
  echo "[beads-gitleaks] Run npm run beads:install-pinned to build the reader from this checkout." >&2
  exit 1
fi

reported_version="$(gitleaks version | tr -d '\r\n')"
if [[ "$reported_version" != "$GITLEAKS_VERSION" ]]; then
  echo "[beads-gitleaks] ERROR: expected Gitleaks $GITLEAKS_VERSION, found ${reported_version:-none}." >&2
  exit 1
fi

# Every bd call goes through here. --readonly opens the database read-only
# and turns off bd's post-command maintenance, so the scan never writes Beads
# data.
bd_read() {
  "$BD_BIN" --readonly -C "$ROOT_DIR" "$@"
}

# Where the embedded database is. The reader reads only embedded mode, the
# mode of this repository; a Dolt server would hold the data elsewhere.
if ! context="$(bd_read context --json 2>/dev/null)" ||
  ! location="$(jq -er 'select(.backend == "dolt" and .dolt_mode == "embedded" and (.beads_dir | type) == "string" and (.database | type) == "string" and (.database | test("^[A-Za-z_][A-Za-z0-9_]*$"))) | .beads_dir + "/embeddeddolt\n" + .database' <<<"$context")"; then
  echo "[beads-gitleaks] ERROR: the repository Beads database is unavailable, or it is not an embedded Dolt database." >&2
  exit 1
fi
data_dir="$(sed -n 1p <<<"$location")"
database="$(sed -n 2p <<<"$location")"

# Prints the Dolt branch and HEAD commit that bd reads, as "<branch> <commit>".
dolt_head() {
  local status head
  status="$(bd_read vc status --json)" || return 1
  head="$(jq -er 'select((.branch | type) == "string" and (.commit | type) == "string") | .branch + " " + .commit' <<<"$status")" || return 1
  if [[ ! "$head" =~ ^[^[:space:]]+\ [0-9a-v]{32}$ ]]; then
    echo "[beads-gitleaks] ERROR: unexpected Dolt branch or commit from bd vc status." >&2
    return 1
  fi
  echo "$head"
}

head="$(dolt_head)"
if [[ "${head%% *}" != "$PUBLISHED_BRANCH" ]]; then
  echo "[beads-gitleaks] ERROR: bd reads Dolt branch ${head%% *}, but bd dolt push publishes $PUBLISHED_BRANCH; refusing to scan the wrong data." >&2
  exit 1
fi
commit="${head#* }"

# Each assignment stops the script if its file cannot be read.
scanner_hash="$(sha256_of "${BASH_SOURCE[0]}")"
gitleaks_bin="$(command -v gitleaks)"
gitleaks_hash="$(sha256_of "$gitleaks_bin")"
config_hash="$(sha256_of "$ROOT_DIR/.gitleaks.toml")"
bd_hash="$(sha256_of "$BD_BIN")"
reader_hash="$(sha256_of "$READER_BIN")"
state_key="$(
  printf 'cache-format 3\nscanner %s\ngitleaks %s %s\nconfig %s\nbd %s %s\nreader %s %s\nbeads %s\n' \
    "$scanner_hash" "$reported_version" "$gitleaks_hash" "$config_hash" \
    "$reported_bd_version" "$bd_hash" "$reported_reader" "$reader_hash" "$head" | sha256_of
)"

# The last line of every pass names the Dolt commit that passed.
# scripts/beads/push-safe.sh reads it and pushes only while HEAD is that commit.
report_clean() {
  echo "[beads-gitleaks] OK: scanned Dolt branch ${head%% *} at commit ${head#* }"
}

if [[ "$mode" == "full" ]]; then
  echo "[beads-gitleaks] --full: ignoring the recorded clean state"
elif [[ ! -e "$CACHE_FILE" ]]; then
  echo "[beads-gitleaks] No recorded clean state: scanning everything"
elif ! recorded_state="$(LC_ALL=C awk 'NR == 1 && length($0) == 64 && $0 !~ /[^0-9a-f]/ { key = $0 } END { if (NR != 1 || key == "") exit 1; print key }' "$CACHE_FILE" 2>/dev/null)"; then
  echo "[beads-gitleaks] The recorded clean state is unreadable or malformed: scanning everything"
elif [[ "$recorded_state" == "$state_key" ]]; then
  echo "[beads-gitleaks] The Dolt commit, scanner, reader, config, and tools are unchanged since the last clean scan: nothing new to scan"
  report_clean
  exit 0
else
  echo "[beads-gitleaks] The Dolt commit, the scanner, the reader, its config, or a tool changed since the last clean scan: scanning everything"
fi

umask 077
work_dir="$(mktemp -d "${TMPDIR:-/tmp}/nextjshx-beads-history.XXXXXX")"
cleanup() {
  rm -rf "$work_dir"
}
trap cleanup EXIT

# The driver would otherwise write a metrics file into the database folder
# and send a usage event; the reader refuses to run without this variable.
echo "[beads-gitleaks] Reading every table and commit message at every commit reachable from $commit"
published="$work_dir/published"
if ! DOLT_METRICS_DISABLED=1 "$READER_BIN" scan --data-dir "$data_dir" --database "$database" --commit "$commit" >"$published"; then
  echo "[beads-gitleaks] ERROR: the Beads reader could not read all published data; refusing a partial security scan." >&2
  exit 1
fi

# Every distinct line, byte for byte, in first-seen order, each unit followed
# by a blank line (see the top of this file). LC_ALL=C makes awk count and
# compare bytes, so no line is merged with another or dropped as invalid text.
decoded_history="$work_dir/distinct-lines"
LC_ALL=C awk -v count_file="$work_dir/distinct-count" '
  seen[$0]++ { next }
  { distinct++ }
  length($0) <= 20000 { print; print ""; next }
  {
    for (start = 1; ; start += 10000) {
      print substr($0, start, 20000)
      print ""
      if (start + 19999 >= length($0)) break
    }
  }
  END { print distinct + 0 > count_file }
' "$published" >"$decoded_history"
echo "[beads-gitleaks] $(cat "$work_dir/distinct-count") distinct lines to scan"

gitleaks stdin \
  --redact \
  --config "$ROOT_DIR/.gitleaks.toml" \
  --no-banner <"$decoded_history"

# Gitleaks found nothing in an immutable commit. A lost record costs time on
# the next push, not safety.
if ! {
  mkdir -p "$CACHE_DIR" &&
    printf '%s\n' "$state_key" >"$CACHE_FILE.tmp.$$" &&
    mv -f "$CACHE_FILE.tmp.$$" "$CACHE_FILE"
}; then
  rm -f "$CACHE_FILE.tmp.$$"
  echo "[beads-gitleaks] WARNING: could not record the clean state; the next run scans everything" >&2
fi

report_clean
