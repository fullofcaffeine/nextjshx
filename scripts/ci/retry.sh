#!/usr/bin/env bash
set -euo pipefail

# Runs a download command again when it fails, so that one network error does
# not fail a whole CI job. CI uses it for `lix download`, which fetches the
# pinned Haxe compiler and Haxe libraries, and for the Haxe formatter install.
# Those commands try only once. The TypeScript twin lanes
# (scripts/benchmarks/twins.mjs) also use it for the `npm ci` of each twin.
#
# The policy is fixed: at most 3 attempts, with a 10-second wait after the
# first failure and a 30-second wait after the second. The command's own
# output is not changed, so its real error stays in the log. After the last
# failure, the script exits with the command's exit status.
#
# A retry hides a failure from the job result. So on GitHub Actions each retry
# also writes a warning, which the run summary shows.
readonly WAIT_SECONDS=(10 30)
readonly MAX_ATTEMPTS=$((${#WAIT_SECONDS[@]} + 1))

if [[ $# -eq 0 ]]; then
  echo "Usage: scripts/ci/retry.sh COMMAND [ARGUMENT...]" >&2
  exit 2
fi

attempt=1
while true; do
  status=0
  "$@" || status=$?
  if ((status == 0)); then
    exit 0
  fi
  if ((attempt >= MAX_ATTEMPTS)); then
    echo "[retry] ERROR: attempt $attempt of $MAX_ATTEMPTS failed with exit status $status; giving up: $*" >&2
    exit "$status"
  fi
  wait_seconds="${WAIT_SECONDS[attempt - 1]}"
  message="attempt $attempt of $MAX_ATTEMPTS failed with exit status $status; trying again in ${wait_seconds}s: $*"
  echo "[retry] $message" >&2
  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
    echo "::warning title=Download retried::$message"
  fi
  sleep "$wait_seconds"
  attempt=$((attempt + 1))
done
