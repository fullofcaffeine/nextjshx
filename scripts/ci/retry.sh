#!/usr/bin/env bash
set -euo pipefail

# Runs a download command again when it fails, so that one network error does
# not fail a whole CI job. CI uses it for `lix download`, which fetches the
# pinned Haxe compiler and Haxe libraries, and for the Haxe formatter install.
# Lix tries a download only once. haxelib 4.1.1, the version in the pinned
# Haxe, tries a library file 3 times, only 1 second apart. The TypeScript twin
# lanes (scripts/benchmarks/twins.mjs) also use it for the `npm ci` of each
# twin.
#
# The policy is fixed: at most 3 attempts, with a 10-second wait after the
# first failure and a 30-second wait after the second. The command's own
# output is not changed, so its real error stays in the log. After the last
# failure, the script exits with the command's exit status.
#
# A download can also hang: lix and haxelib have no time limit. So on GitHub
# Actions `timeout` from GNU coreutils stops an attempt after 150 seconds, with
# its child processes, and that counts as a failure (exit status 124). Normally
# `npm ci` and `lix download` together take less than 20 seconds there. Three
# attempts and the two waits take at most 520 seconds. On your machine there is
# no limit: you see a download that hangs, and `timeout` would keep Ctrl-C from
# reaching the command.
#
# A retry hides a failure from the job result. So on GitHub Actions each retry
# also writes a warning, which the run summary shows.
readonly WAIT_SECONDS=(10 30)
readonly MAX_ATTEMPTS=$((${#WAIT_SECONDS[@]} + 1))
readonly LIMIT_SECONDS=150

if [[ $# -eq 0 ]]; then
  echo "Usage: scripts/ci/retry.sh COMMAND [ARGUMENT...]" >&2
  exit 2
fi

# GitHub reads each output line that starts with "::" as a workflow command,
# so a newline in an argument could add one. This escapes the message text as
# GitHub's workflow-command rules say: % first, then CR and LF.
escape_message() {
  local text="$1"
  text="${text//'%'/%25}"
  text="${text//$'\r'/%0D}"
  text="${text//$'\n'/%0A}"
  printf '%s' "$text"
}

command_text="$(escape_message "$*")"
readonly command_text

limited=("$@")
if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
  # A command that ignores the first signal is killed 10 seconds later.
  limited=(timeout -k 10 "$LIMIT_SECONDS" "$@")
fi

attempt=1
while true; do
  status=0
  "${limited[@]}" || status=$?
  if ((status == 0)); then
    exit 0
  fi
  failure="failed with exit status $status"
  if ((status == 124)); then
    failure="was stopped after ${LIMIT_SECONDS}s"
  fi
  if ((attempt >= MAX_ATTEMPTS)); then
    echo "[retry] ERROR: attempt $attempt of $MAX_ATTEMPTS $failure; giving up: $command_text" >&2
    exit "$status"
  fi
  wait_seconds="${WAIT_SECONDS[attempt - 1]}"
  message="attempt $attempt of $MAX_ATTEMPTS $failure; trying again in ${wait_seconds}s: $command_text"
  echo "[retry] $message" >&2
  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
    echo "::warning title=Download retried::$message"
  fi
  sleep "$wait_seconds"
  attempt=$((attempt + 1))
done
