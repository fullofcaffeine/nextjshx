// The environment of a `next dev` server that a test starts.
//
// `next dev` writes its agent rules into AGENTS.md when a variable such as
// CLAUDECODE or AI_AGENT names an AI coding agent. A test's dev server
// therefore gets only the variables in this list, so a run from an agent's
// shell behaves like a run in CI. The D8 fixture proof
// (scripts/benchmarks/d8-fixtures.mjs), the todo.dev lane, and the showcase
// dev passes share this one list (nxhx-s8y.1.43). A test that needs one more
// variable sets it on top of the picked ones.

import process from "node:process";

export const DEV_SERVER_ENV_NAMES = Object.freeze([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "TMPDIR",
  "LANG",
  "TERM",
  "SHELL",
  "HAXE_ROOT",
  "HAXESHIM_ROOT",
  "HAXE_LIBCACHE",
  "HAXESHIM_LIBCACHE",
  "CI",
  "NEXT_TELEMETRY_DISABLED",
  "npm_config_cache",
  "npm_config_userconfig",
  "npm_config_audit",
  "npm_config_fund",
  "npm_config_update_notifier",
]);

/** Returns the variables of `env` whose names are in DEV_SERVER_ENV_NAMES. */
export function pickDevServerEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => DEV_SERVER_ENV_NAMES.includes(name)));
}
