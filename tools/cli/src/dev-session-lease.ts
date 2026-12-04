import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import path from "node:path";

import { cliFailure } from "./cli-diagnostic.js";
import {
  currentProcess,
  recordedProcessHasExited,
  type RecordedProcess,
} from "./process-identity.js";
import { publicationLockHolder } from "./publisher.js";

/**
 * Project-relative path of the record that a running `nextjshx dev` keeps.
 *
 * While dev runs, its Genes session is the only writer of the generated tree:
 * it publishes each accepted generation and keeps the last one live when a
 * later candidate is rejected. Commands that write the same files (`generate`,
 * `typecheck`, `adopt`, `release`, `repair`, `clean`, and `build`) read this
 * record first and refuse while it names a running process. They read it
 * again under the publication lock before they publish, because dev can
 * start while their Haxe build runs. Otherwise their Haxe build and
 * publication would replace the tree that dev serves, for example with a
 * candidate that dev has just rejected.
 */
export const DEVELOPMENT_SESSION_LEASE_PATH = ".nextjshx/dev-session.json";
const CONTROL_DIRECTORY = ".nextjshx";
const PUBLICATION_LOCK_PATH = ".nextjshx/publish.lock";
const LEASE_PROTOCOL = "nextjshx.dev-session-lease";
/** Version 2 added `startTime`. Version 1 records are still read. */
const LEASE_VERSION = 2;
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/**
 * This version links a complete record into place, so it never shows an
 * empty or partial lease. Earlier versions wrote the record after they
 * created the file. An incomplete record younger than this can belong to
 * such a dev that writes it now.
 */
const INCOMPLETE_LEASE_GRACE_MS = 5_000;
/** How long a claim waits for another dev that replaces the same record. */
const CLAIM_WAIT_MS = 1_000;
const CLAIM_RETRY_MS = 20;

/** Nonces of the leases that this process holds now. */
const HELD_NONCES = new Set<string>();
/** The exact record bytes of each lease that this process holds now. */
const HELD_RECORDS = new WeakMap<DevelopmentSessionLease, string>();

interface LeaseRecord extends RecordedProcess {
  readonly nonce: string;
}

/** The project lease of one running `nextjshx dev` session. */
export interface DevelopmentSessionLease {
  /** Remove the record if it still holds this session's exact bytes. */
  release(): void;
}

/** @internal Test seams of the claim protocol. */
export interface DevelopmentSessionLeaseHooks {
  /** Runs after a claim has verified a stale record, before it replaces it. */
  readonly beforeTakeover?: () => void;
}

/** The bytes of a lease file and the identity of the file that held them. */
interface LeaseSnapshot {
  readonly bytes: string;
  readonly ino: number;
  readonly mtimeMs: number;
}

type LeaseState =
  | { readonly kind: "absent" }
  | { readonly kind: "stale"; readonly snapshot: LeaseSnapshot }
  | { readonly kind: "held"; readonly owner: string };

type TakeoverOutcome =
  | { readonly kind: "claimed" }
  | { readonly kind: "changed" }
  | { readonly kind: "contended"; readonly marker: string };

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { readonly code?: unknown }).code)
    : undefined;
}

function leaseFile(projectRoot: string): string {
  return path.join(projectRoot, ...DEVELOPMENT_SESSION_LEASE_PATH.split("/"));
}

function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

/**
 * Parse a lease. A record that is not JSON is incomplete: a crash or an
 * earlier version left it before its bytes were written. A JSON record in
 * any other shape is damaged, or comes from a later version.
 */
function parseLease(bytes: string): LeaseRecord | "incomplete" | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(bytes);
  } catch {
    return "incomplete";
  }
  if (
    typeof decoded !== "object" ||
    decoded === null ||
    Array.isArray(decoded)
  ) {
    return null;
  }
  const value = decoded as Record<string, unknown>;
  const keys = Object.keys(value).sort().join(",");
  const version1 =
    value.version === 1 && keys === "hostname,nonce,pid,protocol,version";
  const version2 =
    value.version === LEASE_VERSION &&
    keys === "hostname,nonce,pid,protocol,startTime,version" &&
    (value.startTime === null ||
      (typeof value.startTime === "string" &&
        value.startTime.length > 0 &&
        value.startTime.length <= 256));
  if (
    (!version1 && !version2) ||
    value.protocol !== LEASE_PROTOCOL ||
    typeof value.nonce !== "string" ||
    !UUID_V4.test(value.nonce) ||
    !Number.isSafeInteger(value.pid) ||
    (value.pid as number) <= 0 ||
    typeof value.hostname !== "string" ||
    value.hostname.length === 0
  ) {
    return null;
  }
  return Object.freeze({
    pid: value.pid as number,
    hostname: value.hostname,
    nonce: value.nonce,
    ...(version2 ? { startTime: value.startTime as string | null } : {}),
  });
}

/** Read a regular lease file, or return null when there is none. */
function readLease(file: string): LeaseSnapshot | null {
  let descriptor: number;
  try {
    descriptor = openSync(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return null;
    }
    throw error;
  }
  try {
    const stats = fstatSync(descriptor);
    if (!stats.isFile()) {
      throw new Error("the lease is not a regular file");
    }
    return Object.freeze({
      bytes: readFileSync(descriptor, "utf8"),
      ino: stats.ino,
      mtimeMs: stats.mtimeMs,
    });
  } finally {
    closeSync(descriptor);
  }
}

/**
 * A record is stale only when it proves that its dev has stopped: its process
 * on this host has exited, or it is an incomplete record that no running dev
 * still writes. A record from another host, or one that cannot be read, may
 * still belong to a running session, so it counts as held.
 */
function inspectLease(projectRoot: string): LeaseState {
  const file = leaseFile(projectRoot);
  let snapshot: LeaseSnapshot | null;
  try {
    const stats = lstatSync(file);
    if (stats.isSymbolicLink() || !stats.isFile()) {
      return Object.freeze({
        kind: "held",
        owner: "a link or special file instead of a dev session lease",
      });
    }
    snapshot = readLease(file);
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
  if (snapshot === null) {
    return Object.freeze({ kind: "absent" });
  }
  const record = parseLease(snapshot.bytes);
  if (record === "incomplete") {
    return Date.now() - snapshot.mtimeMs >= INCOMPLETE_LEASE_GRACE_MS
      ? Object.freeze({ kind: "stale", snapshot })
      : Object.freeze({
          kind: "held",
          owner:
            "an incomplete dev session lease that a starting dev may still write",
        });
  }
  if (record === null) {
    return Object.freeze({
      kind: "held",
      owner: "a damaged dev session lease",
    });
  }
  const heldHere = record.pid === process.pid && HELD_NONCES.has(record.nonce);
  if (!heldHere && recordedProcessHasExited(record)) {
    return Object.freeze({ kind: "stale", snapshot });
  }
  return Object.freeze({
    kind: "held",
    owner: `pid ${record.pid} on ${record.hostname}`,
  });
}

/**
 * Whether the lease file of the project holds exactly the record of `lease`,
 * which this process has not released.
 */
function holdsLease(
  projectRoot: string,
  lease: DevelopmentSessionLease,
): boolean {
  const bytes = HELD_RECORDS.get(lease);
  if (bytes === undefined) {
    return false;
  }
  try {
    return readLease(leaseFile(projectRoot))?.bytes === bytes;
  } catch {
    return false;
  }
}

/**
 * Refuse a command that writes generated files while `nextjshx dev` owns them.
 * Call it before the command runs Haxe, because the one-shot Haxe build
 * already rewrites the Genes output in place, and again under the publication
 * lock before the command publishes.
 *
 * `holder` is the lease of the dev session that runs the command itself:
 * dev publishes its first generation through the same transaction as
 * `generate` when the ownership manifest records no Genes output. Only the
 * exact record of that unreleased lease lets the command write.
 */
export function requireNoDevelopmentSession(
  projectRoot: string,
  command: string,
  holder?: DevelopmentSessionLease,
): void {
  if (holder !== undefined && holdsLease(projectRoot, holder)) {
    return;
  }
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
      "terminal reports each rejected edit. To check types while dev runs, " +
      "run nextjshx routes --check: it writes no generated file. If no dev " +
      `session runs, delete ${DEVELOPMENT_SESSION_LEASE_PATH}.`,
  );
}

function ensureControlDirectory(projectRoot: string): string {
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
  return control;
}

function writePrivateFile(file: string, bytes: string): void {
  const descriptor = openSync(file, "wx", 0o600);
  try {
    fchmodSync(descriptor, 0o600);
    writeSync(descriptor, bytes);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function removeIfPresent(file: string): void {
  try {
    unlinkSync(file);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") {
      throw error;
    }
  }
}

/**
 * Replace one verified stale record with this dev's record.
 *
 * Only the dev that creates the takeover marker of this exact record may
 * replace it. Two devs that found the same stale record compete for the same
 * marker, and the loser reads the lease again. While the marker exists,
 * nothing else changes the record: its own dev has stopped, a new claim
 * fails because the file exists, and every other takeover needs the marker.
 * The rename then replaces the record atomically, so the lease never goes
 * missing in between.
 */
function takeOver(
  file: string,
  temporary: string,
  stale: LeaseSnapshot,
  hooks: DevelopmentSessionLeaseHooks,
): TakeoverOutcome {
  const identity = createHash("sha256")
    .update(`${stale.ino}:${stale.mtimeMs}:${stale.bytes}`)
    .digest("hex")
    .slice(0, 32);
  const marker = path.join(
    path.dirname(file),
    `dev-session.${identity}.takeover`,
  );
  try {
    closeSync(openSync(marker, "wx", 0o600));
  } catch (error) {
    if (errorCode(error) === "EEXIST") {
      return Object.freeze({ kind: "contended", marker });
    }
    throw error;
  }
  try {
    let current: LeaseSnapshot | null;
    try {
      current = readLease(file);
    } catch {
      // The next inspection reports what replaced the record.
      return Object.freeze({ kind: "changed" });
    }
    if (
      current === null ||
      current.bytes !== stale.bytes ||
      current.ino !== stale.ino ||
      current.mtimeMs !== stale.mtimeMs
    ) {
      return Object.freeze({ kind: "changed" });
    }
    hooks.beforeTakeover?.();
    renameSync(temporary, file);
    return Object.freeze({ kind: "claimed" });
  } finally {
    removeIfPresent(marker);
  }
}

function refuseRunningSession(owner: string): never {
  cliFailure(
    "NXHX-CLI-DEV-0010",
    "This project already has another nextjshx dev session.",
    DEVELOPMENT_SESSION_LEASE_PATH,
    "no running nextjshx dev session for this project",
    owner,
    "Use the running dev session, or stop it first. If no dev session " +
      `runs, delete ${DEVELOPMENT_SESSION_LEASE_PATH}, then start dev ` +
      "again.",
  );
}

/**
 * Link the complete record at `temporary` into place. A new lease is a hard
 * link, which fails when the file exists; a stale one is replaced by
 * `takeOver`. Either way the lease is never empty or partial.
 */
function claimLease(
  projectRoot: string,
  file: string,
  temporary: string,
  hooks: DevelopmentSessionLeaseHooks,
): void {
  const deadline = Date.now() + CLAIM_WAIT_MS;
  let contended: string | null = null;
  for (;;) {
    try {
      linkSync(temporary, file);
      return;
    } catch (error) {
      if (errorCode(error) !== "EEXIST") {
        throw error;
      }
    }
    const state = inspectLease(projectRoot);
    if (state.kind === "held") {
      refuseRunningSession(state.owner);
    }
    contended = null;
    if (state.kind === "stale") {
      const outcome = takeOver(file, temporary, state.snapshot, hooks);
      if (outcome.kind === "claimed") {
        return;
      }
      if (outcome.kind === "contended") {
        contended = outcome.marker;
      }
    }
    if (Date.now() >= deadline) {
      break;
    }
    if (contended !== null) {
      sleepSync(CLAIM_RETRY_MS);
    }
  }
  if (contended !== null) {
    const marker = path
      .relative(projectRoot, contended)
      .split(path.sep)
      .join("/");
    cliFailure(
      "NXHX-CLI-DEV-0010",
      "Another nextjshx dev is claiming this project, or an earlier claim was interrupted.",
      marker,
      "no other dev replacing the stale dev session lease",
      "the takeover marker of the stale lease stayed for " +
        `${CLAIM_WAIT_MS} ms`,
      "Check for another nextjshx dev process, then start dev again. If " +
        `none runs, delete ${marker}, then start dev again.`,
    );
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

/**
 * Record that this process runs `nextjshx dev` for the project. Take it
 * before the Genes session can publish, and release it only after the
 * session has closed.
 *
 * dev also refuses while another command holds the publication lock. That
 * command takes the lock first and then reads this lease; dev writes this
 * lease first and then reads the lock. Whichever comes second sees the other
 * and stops.
 */
export function acquireDevelopmentSessionLease(
  projectRoot: string,
  hooks: DevelopmentSessionLeaseHooks = {},
): DevelopmentSessionLease {
  const control = ensureControlDirectory(projectRoot);
  const file = leaseFile(projectRoot);
  const nonce = randomUUID();
  const identity = currentProcess();
  const bytes = `${JSON.stringify(
    {
      protocol: LEASE_PROTOCOL,
      version: LEASE_VERSION,
      nonce,
      pid: identity.pid,
      hostname: identity.hostname,
      startTime: identity.startTime,
    },
    null,
    2,
  )}\n`;
  // The complete record goes into a private file first; the claim links it
  // into place.
  const temporary = path.join(control, `dev-session.${nonce}.tmp`);
  writePrivateFile(temporary, bytes);
  try {
    claimLease(projectRoot, file, temporary, hooks);
  } finally {
    removeIfPresent(temporary);
  }
  HELD_NONCES.add(nonce);
  const lease = leaseFor(file, bytes, nonce);
  let publisher: string | null;
  try {
    publisher = publicationLockHolder(projectRoot);
  } catch (error) {
    lease.release();
    throw error;
  }
  if (publisher !== null) {
    lease.release();
    cliFailure(
      "NXHX-CLI-DEV-0010",
      "nextjshx dev cannot start while another nextjshx command publishes generated files.",
      PUBLICATION_LOCK_PATH,
      "no running generated-output publication for this project",
      publisher,
      "Wait for the other command, such as generate or typecheck, to " +
        "finish, then start dev again.",
    );
  }
  return lease;
}

function leaseFor(
  file: string,
  bytes: string,
  nonce: string,
): DevelopmentSessionLease {
  let released = false;
  const lease: DevelopmentSessionLease = Object.freeze({
    release(): void {
      if (released) {
        return;
      }
      released = true;
      HELD_RECORDS.delete(lease);
      try {
        // Exact bytes are the release authority: never remove a replacement.
        if (readFileSync(file, "utf8") === bytes) {
          unlinkSync(file);
        }
      } catch (error) {
        if (errorCode(error) !== "ENOENT") {
          throw error;
        }
      } finally {
        HELD_NONCES.delete(nonce);
      }
    },
  });
  HELD_RECORDS.set(lease, bytes);
  return lease;
}
