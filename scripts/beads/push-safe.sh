#!/usr/bin/env bash
set -euo pipefail

# Publishes Beads data after the Git and Beads secret scans pass, and only
# while Dolt HEAD is the commit that the Beads scan checked.
#
# `bd dolt push` publishes the commit that branch main has when the push runs,
# and bd 1.1.0 cannot push a named commit. So a Beads write (an auto-commit by
# bd or another agent) that lands after the scan would be published unscanned.
# The scan's last line names the commit it checked, and this script refuses to
# push when HEAD moved since then. bd reads HEAD once more inside the push, a
# moment later. A write in that moment moves HEAD past the scanned commit, so
# HEAD is read again after the push, and a moved HEAD is scanned at once.

ROOT_DIR="$(git rev-parse --show-toplevel)"

# Prints the Dolt branch and HEAD commit that bd reads, as "<branch> <commit>".
dolt_head() {
  "$ROOT_DIR/.cache/beads-bin/bd" --readonly -C "$ROOT_DIR" vc status --json |
    jq -er 'select((.branch | type) == "string" and (.commit | type) == "string") | .branch + " " + .commit'
}

echo "[beads-push] Scanning reachable Git and Dolt refs before publication..."
bash "$ROOT_DIR/scripts/security/run-gitleaks.sh"

echo "[beads-push] Scanning decoded current and historical Beads records..."
scan_log="$(mktemp "${TMPDIR:-/tmp}/nextjshx-beads-push.XXXXXX")"
trap 'rm -f "$scan_log"' EXIT
bash "$ROOT_DIR/scripts/security/run-beads-gitleaks.sh" | tee "$scan_log"
scanned_head="$(tail -n 1 "$scan_log" | sed -n 's/^\[beads-gitleaks\] OK: scanned Dolt branch \([^ ]*\) at commit \([0-9a-v]\{32\}\)$/\1 \2/p')"
if [[ -z "$scanned_head" ]]; then
  echo "[beads-push] ERROR: the Beads scan did not name the Dolt commit it checked; refusing to push." >&2
  exit 1
fi

current_head="$(dolt_head)"
if [[ "$current_head" != "$scanned_head" ]]; then
  echo "[beads-push] ERROR: Beads moved from $scanned_head to $current_head after the scan, so the push would publish data that no scan checked. Refusing; run npm run beads:push again to scan and push the new state." >&2
  exit 1
fi

echo "[beads-push] Pushing the audited Dolt history ($scanned_head)..."
"$ROOT_DIR/.cache/beads-bin/bd" -C "$ROOT_DIR" dolt push "$@"

head_after_push="$(dolt_head)"
if [[ "$head_after_push" != "$scanned_head" ]]; then
  echo "[beads-push] WARNING: Beads moved from $scanned_head to $head_after_push while bd dolt push ran, so the push may have published a commit that no scan checked. Scanning it now..." >&2
  if ! bash "$ROOT_DIR/scripts/security/run-beads-gitleaks.sh"; then
    echo "[beads-push] ERROR: the Beads state after the push did not pass the scan, and the push may already have published it. Rotate any secret that the scan found. Rotation is the remedy: removing a secret from Beads does not unpublish it, because the published Dolt history keeps it. See \"What the Beads scan covers\" in SECURITY.md." >&2
    exit 1
  fi
fi
