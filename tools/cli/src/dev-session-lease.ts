import { randomUUID } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { hostname } from "node:os";
import path from "node:path";

import { cliFailure } from "./cli-diagnostic.js";

/**
 * Project-relative path of the record that a running `nextjshx dev` keeps.
 *
 * While dev runs, its Genes session is the only writer of the generated tree:
 * it publishes each accepted generation and keeps the last one live when a
 * later candidate is rejected. Commands that write the same files (`generate`,
 * `typecheck`, `adopt`, `release`, `repair`, `clean`, and `build`) read this
 * record first and refuse while it names a running process. Otherwise their
 * Haxe build and publication would replace the tree that dev serves, for
 * example with a candidate that dev has just rejected.
 */
export const DEVELOPMENT_SESSION_LEASE_PATH = ".nextjshx/dev-session.json";
const CONTROL_DIRECTORY = ".nextjshx";
const LEASE_PROTOCOL = "nextjshx.dev-session-lease";
const LEASE_VERSION = 1;
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

interface LeaseRecord {
  readonly pid: number;
  readonly hostname: string;
}

/** The project lease of one running `nextjshx dev` session. */
export interface DevelopmentSessionLease {
  /** Remove the record if it still holds this session's exact bytes. */
  release(): void;
}

type LeaseState =
  | { readonly kind: "absent" }
  | { readonly kind: "stale"; readonly bytes: string }
  | { readonly kind: "held"; readonly owner: string };

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { readonly code?: unknown }).code)
    : undefined;
}

function leaseFile(projectRoot: string): string {
  return path.join(projectRoot, ...DEVELOPMENT_SESSION_LEASE_PATH.split("/"));
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return errorCode(error) !== "ESRCH";
  }
}

function parseLease(bytes: string): LeaseRecord | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(bytes);
  } catch {
    return null;
  }
  if (
    typeof decoded !== "object" ||
    decoded === null ||
    Array.isArray(decoded)
  ) {
    return null;
  }
  const value = decoded as Record<string, unknown>;
  if (
    Object.keys(value).sort().join(",") !==
      "hostname,nonce,pid,protocol,version" ||
    value.protocol !== LEASE_PROTOCOL ||
    value.version !== LEASE_VERSION ||
    typeof value.nonce !== "string" ||
    !UUID_V4.test(value.nonce) ||
    !Number.isSafeInteger(value.pid) ||
    (value.pid as number) <= 0 ||
    typeof value.hostname !== "string" ||
    value.hostname.length === 0
  ) {
    return null;
  }
  return Object.freeze({ pid: value.pid as number, hostname: value.hostname });
}

/**
 * Only a record from this host whose process has exited is provably stale.
 * A record from another host, or one that cannot be read, may still belong to
 * a running session, so it counts as held.
 */
function inspectLease(projectRoot: string): LeaseState {
  const file = leaseFile(projectRoot);
  let bytes: string;
  try {
    const stats = lstatSync(file);
    if (stats.isSymbolicLink() || !stats.isFile()) {
      return Object.freeze({
        kind: "held",
        owner: "a link or special file instead of a dev session lease",
      });
    }
    bytes = readFileSync(file, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return Object.freeze({ kind: "absent" });
    }
    return Object.freeze({
      kind: "held",
      owner: `an unreadable dev session lease (${
        error instanceof Error ? error.message : "unknown error"
      })`,
    });
  }
  const record = parseLease(bytes);
  if (record === null) {
    return Object.freeze({
      kind: "held",
      owner: "a damaged dev session lease",
    });
  }
  if (record.hostname === hostname() && !processIsAlive(record.pid)) {
    return Object.freeze({ kind: "stale", bytes });
  }
  return Object.freeze({
    kind: "held",
    owner: `pid ${record.pid} on ${record.hostname}`,
  });
}

/**
 * Refuse a command that writes generated files while `nextjshx dev` owns them.
 * Call it before the command runs Haxe, because the one-shot Haxe build
 * already rewrites the Genes output in place.
 */
export function requireNoDevelopmentSession(
  projectRoot: string,
  command: string,
): void {
  const state = inspectLease(projectRoot);
  if (state.kind !== "held") {
    return;
  }
  cliFailure(
    "NXHX-CLI-DEV-0010",
    `${command} cannot write generated files while nextjshx dev owns them.`,
    DEVELOPMENT_SESSION_LEASE_PATH,
    "no running nextjshx dev session for this project",
    state.owner,
    `Stop nextjshx dev, then run ${command} again. While dev runs, it ` +
      "compiles, checks, and publishes each Haxe edit itself, and its " +
      "terminal reports each rejected edit. If no dev session runs, delete " +
      `${DEVELOPMENT_SESSION_LEASE_PATH}.`,
  );
}

function ensureControlDirectory(projectRoot: string): void {
  const control = path.join(projectRoot, CONTROL_DIRECTORY);
  try {
    mkdirSync(control, { mode: 0o700 });
  } catch (error) {
    if (errorCode(error) !== "EEXIST") {
      throw error;
    }
  }
  const stats = lstatSync(control);
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    cliFailure(
      "NXHX-CLI-DEV-0010",
      "The NextJsHx control directory is unsafe.",
      CONTROL_DIRECTORY,
      "a real directory",
      stats.isSymbolicLink() ? "symbolic link" : "non-directory entry",
      "Move the blocking entry, then start nextjshx dev again.",
    );
  }
}

/**
 * Record that this process runs `nextjshx dev` for the project. Take it
 * before the Genes session can publish, and release it only after the
 * session has closed.
 */
export function acquireDevelopmentSessionLease(
  projectRoot: string,
): DevelopmentSessionLease {
  ensureControlDirectory(projectRoot);
  const file = leaseFile(projectRoot);
  const bytes = `${JSON.stringify(
    {
      protocol: LEASE_PROTOCOL,
      version: LEASE_VERSION,
      nonce: randomUUID(),
      pid: process.pid,
      hostname: hostname(),
    },
    null,
    2,
  )}\n`;
  // A second attempt follows only the removal of a provably stale record.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let descriptor: number | null = null;
    try {
      descriptor = openSync(file, "wx", 0o600);
      fchmodSync(descriptor, 0o600);
      writeSync(descriptor, bytes);
      closeSync(descriptor);
      descriptor = null;
      return leaseFor(file, bytes);
    } catch (error) {
      if (descriptor !== null) {
        closeSync(descriptor);
      }
      if (errorCode(error) !== "EEXIST") {
        throw error;
      }
    }
    const state = inspectLease(projectRoot);
    if (state.kind === "held") {
      cliFailure(
        "NXHX-CLI-DEV-0010",
        "This project already has another nextjshx dev session.",
        DEVELOPMENT_SESSION_LEASE_PATH,
        "no running nextjshx dev session for this project",
        state.owner,
        "Use the running dev session, or stop it first. If no dev session " +
          `runs, delete ${DEVELOPMENT_SESSION_LEASE_PATH}, then start dev ` +
          "again.",
      );
    }
    if (state.kind === "stale" && readFileSync(file, "utf8") === state.bytes) {
      unlinkSync(file);
    }
  }
  cliFailure(
    "NXHX-CLI-DEV-0010",
    "The dev session lease changed while dev claimed it.",
    DEVELOPMENT_SESSION_LEASE_PATH,
    "one dev session claiming the project",
    "a concurrent claim",
    "Check for another nextjshx dev process, then start dev again.",
  );
}

function leaseFor(file: string, bytes: string): DevelopmentSessionLease {
  let released = false;
  return Object.freeze({
    release(): void {
      if (released) {
        return;
      }
      released = true;
      try {
        // Exact bytes are the release authority: never remove a replacement.
        if (readFileSync(file, "utf8") === bytes) {
          unlinkSync(file);
        }
      } catch (error) {
        if (errorCode(error) !== "ENOENT") {
          throw error;
        }
      }
    },
  });
}
