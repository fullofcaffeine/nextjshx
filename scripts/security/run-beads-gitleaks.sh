#!/usr/bin/env bash
set -euo pipefail

# Scans the current Beads records and the decoded history of every issue with
# Gitleaks before Beads data can leave the machine.
#
# `bd history` prints one full snapshot of an issue for every Dolt commit, so
# the decoded history is hundreds of megabytes of mostly identical lines. This
# script gives Gitleaks each distinct line once, byte for byte, in first-seen
# order. Each JSON string value is on one line (bd escapes its newlines).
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
# Decoding costs about one second per issue. Default mode (pre-push and
# npm run beads:push) therefore skips the whole scan when the exact same Beads
# data was already scanned clean by the exact same scanner. It records one
# SHA-256 "state key", never content, in .cache/beads-gitleaks/ (ignored by
# Git). The key covers:
#   - the Dolt branch and HEAD commit: a Dolt commit hash covers the whole
#     commit history, so the same commit means the same decoded history;
#   - the SHA-256 of `bd export --all`, which holds uncommitted changes too;
#   - the scanner script, the Gitleaks version, binary, and config, and the bd
#     version and binary.
# Any difference, a malformed or unreadable cache, or Beads changing while the
# scan runs means a full decode and scan. A finding is never recorded.
#
# --full (npm run security:beads-history, which public:preflight runs at
# release) ignores the recorded key and always decodes and scans everything.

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
readonly DEFAULT_BD_BIN="$ROOT_DIR/.cache/beads-bin/bd"
readonly CACHE_DIR="$ROOT_DIR/.cache/beads-gitleaks"
readonly CACHE_FILE="$CACHE_DIR/clean-state-v1"
BD_BIN="${NEXTJSHX_BD_BIN:-$DEFAULT_BD_BIN}"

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

reported_version="$(gitleaks version | tr -d '\r\n')"
if [[ "$reported_version" != "$GITLEAKS_VERSION" ]]; then
  echo "[beads-gitleaks] ERROR: expected Gitleaks $GITLEAKS_VERSION, found ${reported_version:-none}." >&2
  exit 1
fi

if ! "$BD_BIN" -C "$ROOT_DIR" context >/dev/null 2>&1; then
  echo "[beads-gitleaks] ERROR: the repository Beads database is unavailable." >&2
  exit 1
fi

# Each assignment stops the script if its file cannot be read.
scanner_hash="$(sha256_of "${BASH_SOURCE[0]}")"
gitleaks_bin="$(command -v gitleaks)"
gitleaks_hash="$(sha256_of "$gitleaks_bin")"
config_hash="$(sha256_of "$ROOT_DIR/.gitleaks.toml")"
bd_hash="$(sha256_of "$BD_BIN")"

umask 077
work_dir="$(mktemp -d "${TMPDIR:-/tmp}/nextjshx-beads-history.XXXXXX")"
cleanup() {
  rm -rf "$work_dir"
}
trap cleanup EXIT
history_dir="$work_dir/history"
mkdir "$history_dir"

# Writes the export to $1 and prints the state key.
beads_state() {
  # Command substitutions do not inherit set -e, so every step checks itself.
  local export_file="$1" status head export_hash
  status="$("$BD_BIN" -C "$ROOT_DIR" vc status --json)" || return 1
  head="$(jq -er 'select((.branch | type) == "string" and (.commit | type) == "string") | .branch + " " + .commit' <<<"$status")" || return 1
  if [[ ! "$head" =~ ^[^[:space:]]+\ [0-9a-v]{32}$ ]]; then
    echo "[beads-gitleaks] ERROR: unexpected Dolt branch or commit from bd vc status." >&2
    return 1
  fi
  "$BD_BIN" -C "$ROOT_DIR" export --all >"$export_file" || return 1
  export_hash="$(sha256_of "$export_file")" || return 1
  printf 'cache-format 1\nscanner %s\ngitleaks %s %s\nconfig %s\nbd %s %s\nbeads %s\nexport %s\n' \
    "$scanner_hash" "$reported_version" "$gitleaks_hash" "$config_hash" \
    "$reported_bd_version" "$bd_hash" "$head" "$export_hash" | sha256_of
}

export_file="$work_dir/export.jsonl"
state_key="$(beads_state "$export_file")"

if [[ "$mode" == "full" ]]; then
  echo "[beads-gitleaks] --full: ignoring the recorded clean state"
elif [[ ! -e "$CACHE_FILE" ]]; then
  echo "[beads-gitleaks] No recorded clean state: scanning everything"
elif ! recorded_state="$(LC_ALL=C awk 'NR == 1 && length($0) == 64 && $0 !~ /[^0-9a-f]/ { key = $0 } END { if (NR != 1 || key == "") exit 1; print key }' "$CACHE_FILE" 2>/dev/null)"; then
  echo "[beads-gitleaks] The recorded clean state is unreadable or malformed: scanning everything"
elif [[ "$recorded_state" == "$state_key" ]]; then
  echo "[beads-gitleaks] Beads data, scanner, config, and tools are unchanged since the last clean scan: nothing new to scan"
  echo "[beads-gitleaks] OK"
  exit 0
else
  echo "[beads-gitleaks] Beads data, the scanner, its config, or a tool changed since the last clean scan: scanning everything"
fi

issue_ids="$(
  jq -r 'select(type == "object" and ._type == "issue" and (.id | type == "string")) | .id' \
    <"$export_file"
)"
issue_count="$(printf '%s\n' "$issue_ids" | awk 'NF { count++ } END { print count + 0 }')"

echo "[beads-gitleaks] Scanning current records and the decoded history of $issue_count issues"
scan_inputs=("$export_file")
index=0
while IFS= read -r issue_id; do
  if [[ -z "$issue_id" ]]; then
    continue
  fi
  index=$((index + 1))
  history_file="$history_dir/$index.json"
  scan_inputs+=("$history_file")
  if ! "$BD_BIN" -C "$ROOT_DIR" history "$issue_id" --json >"$history_file" 2>&1; then
    if grep -q "converting NULL to string is unsupported" "$history_file"; then
      echo "[beads-gitleaks] ERROR: bd cannot decode migrated history for $issue_id because of upstream beads issue #4867." >&2
      echo "[beads-gitleaks] Refusing to skip Dolt history. Use a beads build containing the NULL-history fix from PR #4912, then rerun this gate." >&2
    else
      echo "[beads-gitleaks] ERROR: bd failed to decode history for $issue_id; refusing a partial security scan." >&2
    fi
    exit 1
  fi
done <<<"$issue_ids"

# Every distinct line of the export and the histories, byte for byte, in
# first-seen order, each unit followed by a blank line (see the top of this
# file). awk reads each file separately, so the last line of one file never
# joins the first line of the next. LC_ALL=C makes awk count and compare
# bytes, so no line is merged with another or dropped as invalid text.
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
' "${scan_inputs[@]}" >"$decoded_history"
echo "[beads-gitleaks] $(cat "$work_dir/distinct-count") distinct lines to scan"

gitleaks stdin \
  --redact \
  --config "$ROOT_DIR/.gitleaks.toml" \
  --no-banner <"$decoded_history"

# Gitleaks found nothing. Record the state only if Beads did not change while
# the scan ran. A lost record costs time on the next push, not safety.
if [[ "$(beads_state "$work_dir/export-after.jsonl")" != "$state_key" ]]; then
  echo "[beads-gitleaks] Beads changed during the scan; the next run scans everything again"
elif ! {
  mkdir -p "$CACHE_DIR" &&
    printf '%s\n' "$state_key" >"$CACHE_FILE.tmp.$$" &&
    mv -f "$CACHE_FILE.tmp.$$" "$CACHE_FILE"
}; then
  rm -f "$CACHE_FILE.tmp.$$"
  echo "[beads-gitleaks] WARNING: could not record the clean state; the next run scans everything" >&2
fi

echo "[beads-gitleaks] OK"
