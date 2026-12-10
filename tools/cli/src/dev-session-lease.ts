import { randomUUID } from "node:crypto";
import {
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import path from "node:path";

import { cliFailure } from "./cli-diagnostic.js";
import {
  currentProcess,
  recordedProcessHasExited,
  type RecordedProcess,
} from "./process-identity.js";
import { publicationLockHolder } from "./publisher.js";
import {
  createExclusive,
  errorCode,
  type FileSnapshot,
  readSnapshot,
  sameSnapshot,
  takeOverStaleFile,
} from "./takeover-marker.js";

/**
 * Project-relative path of the record that a running `nextjshx dev` keeps.
 *
 * While dev runs, its Genes session is the only writer of the generated tree:
 * it publishes each accepted generation and keeps the last one live when a
 * later candidate is rejected. Commands that write the same files (`generate`,
 * `typecheck`, `adopt`, `release`, `repair`, `clean`, and `build`) read this
 * record first and refuse while it names a running process. They read it
 * again under the publication lock, which they hold from their recovery
 * through their Haxe build to their publication, because dev can start
 * after their first read. Otherwise their Haxe build and publication would
 * replace the tree that dev serves, for example with a candidate that dev
 * has just rejected.
 */
export const DEVELOPMENT_SESSION_LEASE_PATH = ".nextjshx/dev-session.json";
const CONTROL_DIRECTORY = ".nextjshx";
const PUBLICATION_LOCK_PATH = ".nextjshx/publish.lock";
const LEASE_PROTOCOL = "nextjshx.dev-session-lease";
/**
 * Version 2 added `startTime`. No release wrote version 1, so this version
 * reads only version 2.
 */
const LEASE_VERSION = 2;
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/**
 * A dev links a complete record into place, so its lease is never empty.
 * Where the filesystem has no hard links, a dev creates the lease and then
 * writes its record, in one step of its own: an empty lease that stays empty
 * this long, measured on this process's clock, belongs to a dev that crashed
 * between the two. The file's modification time is not used, because a
 * network share sets it with the server's clock.
 */
const EMPTY_LEASE_WATCH_MS = 2_000;
const EMPTY_LEASE_POLL_MS = 50;
/**
 * The errors of a hard link on a filesystem without hard links, such as
 * exFAT and some shared folders: ENOTSUP on macOS, EPERM on Linux.
 */
const NO_HARD_LINKS: ReadonlySet<string> = new Set([
  "ENOTSUP",
  "EOPNOTSUPP",
  "EPERM",
  "ENOSYS",
]);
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
  /** Replaces `linkSync`, to act as a filesystem without hard links. */
  readonly link?: (existing: string, target: string) => void;
}

type LeaseState =
  | { readonly kind: "absent" }
  | { readonly kind: "stale"; readonly snapshot: FileSnapshot }
  | { readonly kind: "held"; readonly owner: string };

function leaseFile(projectRoot: string): string {
  return path.join(projectRoot, ...DEVELOPMENT_SESSION_LEASE_PATH.split("/"));
}

function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

/**
 * Parse a lease. An empty lease is a dev's that crashed between its create
 * and its write, or that writes now (EMPTY_LEASE_WATCH_MS). Any other record
 * that this version cannot read is damaged, or comes from a later version.
 */
function parseLease(bytes: string): LeaseRecord | "empty" | null {
  if (bytes === "") {
    return "empty";
  }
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
    value.version !== LEASE_VERSION ||
    Object.keys(value).sort().join(",") !==
      "hostname,nonce,pid,protocol,startTime,version" ||
    !(
      value.startTime === null ||
      (typeof value.startTime === "string" &&
        value.startTime.length > 0 &&
        value.startTime.length <= 256)
    ) ||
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
    startTime: value.startTime,
  });
}

/**
 * Whether an empty lease stays the same empty file while this process
 * watches it for EMPTY_LEASE_WATCH_MS.
 */
function emptyLeaseStays(file: string, empty: FileSnapshot): boolean {
  const deadline = performance.now() + EMPTY_LEASE_WATCH_MS;
  while (performance.now() < deadline) {
    sleepSync(EMPTY_LEASE_POLL_MS);
    let current: FileSnapshot | null;
    try {
      current = readSnapshot(file);
    } catch {
      return false;
    }
    if (!sameSnapshot(current, empty)) {
      return false;
    }
  }
  return true;
}

/**
 * A record is stale only when it proves that its dev has stopped: its process
 * on this host has exited, or it is an empty lease that stays empty while
 * this process watches it. A record from another host, or one that cannot be
 * read, may still belong to a running session, so it counts as held.
 */
function inspectLease(projectRoot: string): LeaseState {
  const file = leaseFile(projectRoot);
  let snapshot: FileSnapshot | null;
  try {
    const stats = lstatSync(file);
    if (stats.isSymbolicLink() || !stats.isFile()) {
      return Object.freeze({
        kind: "held",
        owner: "a link or special file instead of a dev session lease",
      });
    }
    snapshot = readSnapshot(file);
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
  if (record === "empty") {
    // When the lease changed while this process watched it, read it again.
    return emptyLeaseStays(file, snapshot)
      ? Object.freeze({ kind: "stale", snapshot })
      : inspectLease(projectRoot);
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
    return readSnapshot(leaseFile(projectRoot))?.bytes === bytes;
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

function removeIfPresent(file: string): void {
  try {
    unlinkSync(file);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") {
      throw error;
    }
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

function refuseChangedLease(): never {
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
 * Put a new lease in place: a hard link of the complete record at
 * `temporary`, which fails with EEXIST when a lease exists. Where the
 * filesystem has no hard links, create the lease exclusively, which also
 * fails then, and write the record. That lease is empty until the write;
 * see EMPTY_LEASE_WATCH_MS.
 *
 * Limit, only without hard links: a dev A that stalls for more than
 * EMPTY_LEASE_WATCH_MS between its create and its write looks crashed, and
 * a dev B replaces its empty lease (takeOverStaleFile). A's read-back below
 * then finds B's record, and A stops. One window stays open: when A writes
 * and reads back after B has read the empty lease again under its takeover
 * marker and before B's rename, both pass. The window is a few system calls
 * long and opens only after such a stall. The Genes session lock then lets
 * only one of the two start its session; the other stops and releases its
 * lease. When that is B, its release removes the lease, which then holds
 * B's record, so A runs on without a lease until it restarts. No small fix
 * closes the window: apart from a hard link, Node has no call that puts a
 * complete file in place only when no file exists.
 */
function placeLease(
  file: string,
  temporary: string,
  bytes: string,
  link: (existing: string, target: string) => void,
): void {
  try {
    link(temporary, file);
    return;
  } catch (error) {
    const code = errorCode(error);
    if (code === undefined || !NO_HARD_LINKS.has(code)) {
      throw error;
    }
  }
  createExclusive(file, bytes);
  // Another dev replaces an empty lease only after it watched it stay empty.
  if (readSnapshot(file)?.bytes !== bytes) {
    refuseChangedLease();
  }
}

/**
 * Put this dev's complete record in place. A new lease is linked into place
 * (placeLease); a stale one is replaced by one rename under its takeover
 * marker (takeOverStaleFile).
 */
function claimLease(
  projectRoot: string,
  file: string,
  temporary: string,
  bytes: string,
  hooks: DevelopmentSessionLeaseHooks,
): void {
  const deadline = Date.now() + CLAIM_WAIT_MS;
  let contended: { readonly marker: string; readonly empty: boolean } | null =
    null;
  for (;;) {
    try {
      placeLease(file, temporary, bytes, hooks.link ?? linkSync);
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
      const outcome = takeOverStaleFile(file, state.snapshot, () => {
        hooks.beforeTakeover?.();
        renameSync(temporary, file);
      });
      if (outcome.kind === "done") {
        return;
      }
      if (outcome.kind === "contended") {
        contended = outcome;
      }
    }
    if (Date.now() >= deadline) {
      break;
    }
    if (contended !== null) {
      sleepSync(CLAIM_RETRY_MS);
    }
  }
  if (contended === null) {
    refuseChangedLease();
  }
  const marker = path
    .relative(projectRoot, contended.marker)
    .split(path.sep)
    .join("/");
  if (contended.empty) {
    cliFailure(
      "NXHX-CLI-DEV-0010",
      "An interrupted claim left an empty takeover marker, which blocks every dev.",
      marker,
      "no other dev replacing the stale dev session lease",
      "an empty takeover marker that names no process; a dev stopped " +
        "between creating the marker and writing it",
      `If no other nextjshx dev runs, delete ${marker}, then start dev ` +
        "again.",
    );
  }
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
  createExclusive(temporary, bytes);
  try {
    claimLease(projectRoot, file, temporary, bytes, hooks);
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
