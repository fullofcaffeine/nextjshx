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
# a table only out of commits made after its pattern existed. Migration 0028
# says that repo_mtimes (repository paths and modification times) was
# committed before its pattern was added, so older commits can still hold it.
#
# What this script reads. Every bd call uses --readonly, which opens the
# database read-only and skips bd's maintenance writes (auto-backup, version
# tracking):
#   - `bd export --all`: the current issues with their labels, dependencies,
#     and comments, and the current memories (`bd remember`);
#   - `bd config list --json`: the whole current config table, which holds
#     the memories, the `bd kv` values (not in the export), and bd settings;
#   - `bd history <id> --json` for every issue: 19 of the about 50 columns of
#     the issue at every commit (ID, title, description, design, acceptance
#     criteria, notes, status, priority, type, assignee, owner, creator,
#     estimate, three timestamps, close reason, pinned, and mol_type; beads
#     internal/storage/issueops/history.go);
#   - `bd history <id> --events --json` for every issue: its current audit
#     events. The events table deletes the events of an issue together with
#     the issue (ON DELETE CASCADE), so this reads every current event. An
#     update event stores the whole issue as it was before that update
#     (issueops/update.go), so it also holds some earlier values of the other
#     columns.
# The scan refuses to run if bd reads a branch other than main, the branch
# that `bd dolt push` publishes; if export.exclude_owners or
# export.exclude_owner is set anywhere, because the export then leaves issues
# out; if the export keeps a comment count that differs from its comments,
# because bd export drops comment read errors (a comment written during the
# export changes Beads, so Beads is read again); and if Beads keeps changing
# during MAX_SCAN_ATTEMPTS scans in a row. If both comment reads of an export
# fail, the export shows no comments and a count of 0, and the scan cannot
# tell that from an issue without comments. bd 1.1.0 has no fast read of all
# comments that fails loudly: `bd show --include-comments` for every issue took
# over three minutes. nxhx-s8y.1.22 reads the tables directly instead.
#
# The last line of a pass names the Dolt commit it checked:
#   [beads-gitleaks] OK: scanned Dolt branch main at commit <hash>
# scripts/beads/push-safe.sh pushes only while HEAD is still that commit.
#
# What is published but NOT scanned, because bd 1.1.0 cannot read it:
#   - Earlier values of the other issue columns, for example metadata,
#     external_ref, spec_id, and payload, except where an update event kept
#     them.
#   - Earlier versions and deleted rows of every other table: an older memory
#     or kv value (`bd remember` over a key, `bd forget`), the events,
#     comments, labels, and dependencies of a deleted issue, and the history
#     of every other bd and Dolt table. bd reads history only from
#     dolt_history_issues; `bd diff` and `bd show --as-of` read only the issues
#     table; `bd sql` refuses embedded mode (cmd/bd/sql.go).
#   - Deleted issues: `bd history` needs the issue ID, and no bd command lists
#     the IDs of issues that exist only in history.
#   - compaction_snapshots: the text of an issue from before `bd compact`
#     (issueops/compaction.go). `bd restore <id>` shows it, but only while the
#     issue is still compacted, and `bd restore --apply` keeps the row.
#   - federation_peers: the URL, user name, and encrypted password of each
#     peer. No bd command reads the table (`bd federation list-peers` lists
#     Dolt remotes).
#   - Dolt commit messages, which `bd dolt commit` and `bd vc commit` accept as
#     free text (cmd/bd/dolt.go). No bd command prints them.
#   - The current rows of metadata (repository, clone, and project IDs and the
#     last import time) and of the small internal tables (counters, routes,
#     custom statuses and types, schema versions): no bd command lists them.
# SECURITY.md records these limits. Scanning them needs a reader for the Dolt
# history of every table, which bd 1.1.0 does not provide.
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
# Decoding costs one or two seconds per bd call, two calls per issue. Default
# mode (pre-push and npm run beads:push) therefore skips the whole scan when
# the exact same Beads data was already scanned clean by the exact same
# scanner. It records one SHA-256 "state key", never content, in
# .cache/beads-gitleaks/ (ignored by Git). The key covers:
#   - the Dolt branch and HEAD commit: a Dolt commit hash covers every table
#     at every earlier commit, which is exactly what the push publishes, so
#     the same commit means the same decoded history and events;
#   - the SHA-256 of `bd export --all` and of `bd config list --json`, which
#     hold uncommitted changes too;
#   - the scanner script, the Gitleaks version, binary, and config, and the bd
#     version and binary.
# The key does not hash the audit events, because reading them costs one bd
# call per issue. An uncommitted event is not published, and committing it
# moves HEAD, which forces a full scan.
# Any difference or a malformed or unreadable cache means a full decode and
# scan. If Beads changes while a scan runs, the new state is scanned again from
# the start; the key is recorded only for a state that stayed the same for a
# whole scan. A scan reads Dolt HEAD after every HEAD_CHECK_INTERVAL issues and
# stops early when it moved, so a stale scan does not run to its end. A
# finding is never recorded.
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
# The only Dolt branch that `bd dolt push` publishes in embedded mode.
readonly PUBLISHED_BRANCH="main"
readonly DEFAULT_BD_BIN="$ROOT_DIR/.cache/beads-bin/bd"
readonly CACHE_DIR="$ROOT_DIR/.cache/beads-gitleaks"
readonly CACHE_FILE="$CACHE_DIR/clean-state-v1"
readonly MAX_SCAN_ATTEMPTS=3
# A scan reads Dolt HEAD again after this many issues and stops early when it
# moved. One read costs about as much as decoding one issue.
readonly HEAD_CHECK_INTERVAL=50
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

# Every database read goes through here. --readonly opens the database
# read-only and turns off bd's post-command maintenance, so the scan never
# writes Beads data.
bd_read() {
  "$BD_BIN" --readonly -C "$ROOT_DIR" "$@"
}

if ! bd_read context >/dev/null 2>&1; then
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

# bd export --all leaves out the issues of owners listed in
# export.exclude_owners or export.exclude_owner (cmd/bd/export.go). This script
# takes issue IDs only from the export, so those issues, their history, and
# their events would go unscanned. `bd config get` reports the value that the
# export reads from config files and the environment; beads_state checks the
# config table. Only one object with this key and an empty string value
# proves the filter unset: a missing or null value, or the answer nested under
# "data" (as with BD_JSON_ENVELOPE=1), does not.
for key in export.exclude_owners export.exclude_owner; do
  if ! owner_setting="$(bd_read config get "$key" --json)" ||
    ! jq -se --arg key "$key" 'length == 1 and (.[0] | .key == $key and .value == "")' \
      <<<"$owner_setting" >/dev/null 2>&1; then
    echo "[beads-gitleaks] ERROR: $key is set (or unreadable) in a Beads config file or the environment; bd export --all would leave those owners' issues out of the scan. Unset it, then retry." >&2
    exit 1
  fi
done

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

# Writes the export to $1, the config table to $2, and the parts of the state
# (branch, commit, and hashes, never content) to $3, and prints the state key.
beads_state() {
  # Command substitutions do not inherit set -e, so every step checks itself.
  local export_file="$1" config_file="$2" parts_file="$3" head export_hash config_table_hash
  head="$(dolt_head)" || return 1
  if [[ "${head%% *}" != "$PUBLISHED_BRANCH" ]]; then
    echo "[beads-gitleaks] ERROR: bd reads Dolt branch ${head%% *}, but bd dolt push publishes $PUBLISHED_BRANCH; refusing to scan the wrong data." >&2
    return 1
  fi
  bd_read export --all >"$export_file" || return 1
  bd_read config list --json >"$config_file" || return 1
  if ! jq -e '(.["export.exclude_owners"] // "") == "" and (.["export.exclude_owner"] // "") == ""' \
    "$config_file" >/dev/null 2>&1; then
    echo "[beads-gitleaks] ERROR: the Beads config table sets export.exclude_owners or export.exclude_owner (or bd config list is unreadable); bd export --all would leave those owners' issues out of the scan. Unset it, then retry." >&2
    return 1
  fi
  export_hash="$(sha256_of "$export_file")" || return 1
  config_table_hash="$(sha256_of "$config_file")" || return 1
  printf 'Dolt HEAD %s\nexport %s\nconfig table %s\n' "$head" "$export_hash" "$config_table_hash" >"$parts_file" || return 1
  printf 'cache-format 2\nscanner %s\ngitleaks %s %s\nconfig %s\nbd %s %s\nbeads %s\nexport %s\nconfig-table %s\n' \
    "$scanner_hash" "$reported_version" "$gitleaks_hash" "$config_hash" \
    "$reported_bd_version" "$bd_hash" "$head" "$export_hash" "$config_table_hash" | sha256_of
}

# Prints which parts differ between two parts files from beads_state.
what_changed() {
  local label changed=""
  for label in "Dolt HEAD" "export" "config table"; do
    if [[ "$(grep "^$label " "$1")" != "$(grep "^$label " "$2")" ]]; then
      changed="${changed:+$changed, }$label"
    fi
  done
  echo "${changed:-unknown}"
}

# Prints the "<branch> <commit>" recorded in a parts file from beads_state.
head_of() {
  sed -n 's/^Dolt HEAD //p' "$1"
}

# The last line of every pass names the Dolt commit that passed.
# scripts/beads/push-safe.sh reads it and pushes only while HEAD is that commit.
report_clean() {
  local head
  head="$(head_of "$1")"
  echo "[beads-gitleaks] OK: scanned Dolt branch ${head%% *} at commit ${head#* }"
}

# Decodes and scans the state read into $1 (export) and $2 (config table),
# whose parts are in $3. Exits on a finding or on any read error. When it
# stops before Gitleaks runs, it sets incomplete to the reason, and the caller
# reads Beads again.
scan_state() {
  local export_file="$1" config_file="$2" scanned_head current_head lost_comments issue_ids issue_count index issue_id history_file events_file
  incomplete=""
  scanned_head="$(head_of "$3")"
  # bd export drops comment read errors (cmd/bd/export.go), so an issue whose
  # comment_count differs from its exported comments lost some of them. It
  # also reads the comments and then the counts in two queries, so a comment
  # written between them gives the same sign. A write changes the state that
  # the caller reads next; a read error that stays does not, and is refused.
  lost_comments="$(
    jq -r 'select(type == "object" and ._type == "issue") | select((.comment_count // 0) != ((.comments // []) | length)) | .id' \
      <"$export_file"
  )"
  if [[ -n "$lost_comments" ]]; then
    incomplete="bd export --all returned a comment count that differs from the exported comments for $(printf '%s\n' "$lost_comments" | awk 'END { print NR }') issues (first: $(printf '%s\n' "$lost_comments" | head -n 1))"
    echo "[beads-gitleaks] $incomplete: reading Beads again"
    return 0
  fi

  issue_ids="$(
    jq -r 'select(type == "object" and ._type == "issue" and (.id | type == "string")) | .id' \
      <"$export_file"
  )"
  issue_count="$(printf '%s\n' "$issue_ids" | awk 'NF { count++ } END { print count + 0 }')"

  echo "[beads-gitleaks] Scanning current records, the config table, and the decoded history and audit events of $issue_count issues"
  rm -rf "$history_dir"
  mkdir "$history_dir"
  scan_inputs=("$export_file")
  index=0
  while IFS= read -r issue_id; do
    if [[ -z "$issue_id" ]]; then
      continue
    fi
    index=$((index + 1))
    history_file="$history_dir/$index.json"
    events_file="$history_dir/$index.events.json"
    scan_inputs+=("$history_file" "$events_file")
    if ! bd_read history "$issue_id" --json >"$history_file" 2>&1; then
      if grep -q "converting NULL to string is unsupported" "$history_file"; then
        echo "[beads-gitleaks] ERROR: bd cannot decode migrated history for $issue_id because of upstream beads issue #4867." >&2
        echo "[beads-gitleaks] Refusing to skip Dolt history. Use a beads build containing the NULL-history fix from PR #4912, then rerun this gate." >&2
      else
        echo "[beads-gitleaks] ERROR: bd failed to decode history for $issue_id; refusing a partial security scan." >&2
      fi
      exit 1
    fi
    if ! bd_read history "$issue_id" --events --json >"$events_file" 2>&1; then
      echo "[beads-gitleaks] ERROR: bd failed to read the audit events of $issue_id; refusing a partial security scan." >&2
      exit 1
    fi
    # A scan of a state that changed cannot pass, so stop it early when Dolt
    # HEAD moves, not after decoding every issue.
    if ((index % HEAD_CHECK_INTERVAL == 0)); then
      current_head="$(dolt_head)" || exit 1
      if [[ "$current_head" != "$scanned_head" ]]; then
        incomplete="Dolt HEAD moved during the scan"
        echo "[beads-gitleaks] Dolt HEAD moved after $index of $issue_count issues: stopping this scan early"
        return 0
      fi
    fi
  done <<<"$issue_ids"
  scan_inputs+=("$config_file")

  # Every distinct line of the export, the histories, the events, and the
  # config table, byte for byte, in first-seen order, each unit followed by a
  # blank line (see the top of this file). awk reads each file separately, so
  # the last line of one file never joins the first line of the next. LC_ALL=C
  # makes awk count and compare bytes, so no line is merged with another or
  # dropped as invalid text.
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
}

attempt=1
state_key="$(beads_state "$work_dir/export-1.jsonl" "$work_dir/config-1.json" "$work_dir/parts-1")"

if [[ "$mode" == "full" ]]; then
  echo "[beads-gitleaks] --full: ignoring the recorded clean state"
elif [[ ! -e "$CACHE_FILE" ]]; then
  echo "[beads-gitleaks] No recorded clean state: scanning everything"
elif ! recorded_state="$(LC_ALL=C awk 'NR == 1 && length($0) == 64 && $0 !~ /[^0-9a-f]/ { key = $0 } END { if (NR != 1 || key == "") exit 1; print key }' "$CACHE_FILE" 2>/dev/null)"; then
  echo "[beads-gitleaks] The recorded clean state is unreadable or malformed: scanning everything"
elif [[ "$recorded_state" == "$state_key" ]]; then
  echo "[beads-gitleaks] Beads data, scanner, config, and tools are unchanged since the last clean scan: nothing new to scan"
  report_clean "$work_dir/parts-1"
  exit 0
else
  echo "[beads-gitleaks] Beads data, the scanner, its config, or a tool changed since the last clean scan: scanning everything"
fi

# A scan passes only if Beads stayed the same from its first read to its last,
# so the state it scanned is the state that a push would publish. If Beads
# changes during a scan, the new state is scanned from the start, at most
# MAX_SCAN_ATTEMPTS times in all.
while :; do
  scan_state "$work_dir/export-$attempt.jsonl" "$work_dir/config-$attempt.json" "$work_dir/parts-$attempt"
  next=$((attempt + 1))
  next_key="$(beads_state "$work_dir/export-$next.jsonl" "$work_dir/config-$next.json" "$work_dir/parts-$next")"
  if [[ "$next_key" == "$state_key" ]]; then
    if [[ -z "$incomplete" ]]; then
      break
    fi
    # Beads reads the same before and after the scan, so the stop does not
    # come from a write that a new scan would cover.
    echo "[beads-gitleaks] ERROR: $incomplete, and Beads did not change; refusing a partial security scan." >&2
    exit 1
  fi
  changed="$(what_changed "$work_dir/parts-$attempt" "$work_dir/parts-$next")"
  if ((attempt >= MAX_SCAN_ATTEMPTS)); then
    echo "[beads-gitleaks] ERROR: Beads changed during each of $MAX_SCAN_ATTEMPTS scans (last change: $changed), so no scan covered the data that a push would publish. Refusing; retry when Beads writes have stopped." >&2
    exit 1
  fi
  echo "[beads-gitleaks] Beads changed during the scan ($changed): scanning the new state (attempt $next of $MAX_SCAN_ATTEMPTS)"
  attempt=$next
  state_key="$next_key"
done

# Gitleaks found nothing in a state that did not change while it was scanned.
# A lost record costs time on the next push, not safety.
if ! {
  mkdir -p "$CACHE_DIR" &&
    printf '%s\n' "$state_key" >"$CACHE_FILE.tmp.$$" &&
    mv -f "$CACHE_FILE.tmp.$$" "$CACHE_FILE"
}; then
  rm -f "$CACHE_FILE.tmp.$$"
  echo "[beads-gitleaks] WARNING: could not record the clean state; the next run scans everything" >&2
fi

report_clean "$work_dir/parts-$attempt"
