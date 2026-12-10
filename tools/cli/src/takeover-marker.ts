import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import path from "node:path";

import {
  currentProcess,
  recordedProcessHasExited,
  type RecordedProcess,
} from "./process-identity.js";

/** The bytes of a control file and the identity of the file that held them. */
export interface FileSnapshot {
  readonly bytes: string;
  readonly ino: number;
  readonly mtimeMs: number;
}

export type TakeoverOutcome =
  | { readonly kind: "done" }
  | { readonly kind: "changed" }
  | {
      readonly kind: "contended";
      readonly marker: string;
      /**
       * The marker was empty, so it names no process. A takeover that stops
       * between the create and the write of its marker (createExclusive)
       * leaves it so, and only deleting it clears it. A live takeover's
       * marker is empty only between those two calls.
       */
      readonly empty: boolean;
    };

export function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { readonly code?: unknown }).code)
    : undefined;
}

/**
 * Read a regular control file without following a link, or return null when
 * there is none.
 */
export function readSnapshot(file: string): FileSnapshot | null {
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
      throw new Error(`${path.basename(file)} is not a regular file`);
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

/** Whether a snapshot shows the same file with the same bytes. */
export function sameSnapshot(
  current: FileSnapshot | null,
  earlier: FileSnapshot,
): boolean {
  return (
    current !== null &&
    current.bytes === earlier.bytes &&
    current.ino === earlier.ino &&
    current.mtimeMs === earlier.mtimeMs
  );
}

/**
 * Create a private file with `bytes` only when no file exists; it fails with
 * EEXIST otherwise. Until the write, the file is empty, so a crash between
 * the two leaves an empty file.
 */
export function createExclusive(file: string, bytes: string): void {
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
 * The takeover marker of one exact file: `<prefix>.<identity>.takeover` in
 * its folder, where the prefix is the file name up to its first dot and the
 * identity hashes the inode, modification time, and bytes.
 */
function markerFor(file: string, stale: FileSnapshot): string {
  const identity = createHash("sha256")
    .update(`${stale.ino}:${stale.mtimeMs}:${stale.bytes}`)
    .digest("hex")
    .slice(0, 32);
  const name = path.basename(file);
  const dot = name.indexOf(".");
  const prefix = dot === -1 ? name : name.slice(0, dot);
  return path.join(path.dirname(file), `${prefix}.${identity}.takeover`);
}

/** The process that a marker names, or null when it names none. */
function markerOwner(bytes: string): RecordedProcess | null {
  let decoded: unknown;
  try {
    // A marker is a control file that this module wrote; any other content
    // names no owner.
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
  const { pid, hostname, startTime } = value;
  return Object.keys(value).sort().join(",") === "hostname,pid,startTime" &&
    typeof pid === "number" &&
    Number.isSafeInteger(pid) &&
    pid > 0 &&
    typeof hostname === "string" &&
    hostname.length > 0 &&
    (startTime === null || typeof startTime === "string")
    ? Object.freeze({ pid, hostname, startTime })
    : null;
}

function underMarker(
  file: string,
  stale: FileSnapshot,
  act: () => void,
): TakeoverOutcome {
  const marker = markerFor(file, stale);
  try {
    createExclusive(marker, `${JSON.stringify(currentProcess())}\n`);
  } catch (error) {
    if (errorCode(error) === "EEXIST") {
      return Object.freeze({ kind: "contended", marker, empty: false });
    }
    throw error;
  }
  try {
    let current: FileSnapshot | null;
    try {
      current = readSnapshot(file);
    } catch {
      // The next inspection reports what replaced the file.
      return Object.freeze({ kind: "changed" });
    }
    if (!sameSnapshot(current, stale)) {
      return Object.freeze({ kind: "changed" });
    }
    act();
    return Object.freeze({ kind: "done" });
  } finally {
    removeIfPresent(marker);
  }
}

/**
 * Remove the marker of a takeover whose process provably exited, as a crash
 * during the takeover leaves it, the same way: under the marker of this
 * marker. "removed" when the marker is gone or has changed. A marker that
 * names no owner stays: "empty" for an empty one, which a crash between its
 * create and its write leaves, and "held" for any other. A marker whose own
 * marker stays after a crash during this removal is "held" too.
 *
 * An empty marker is not removed after a time, as an empty dev session
 * lease is: a takeover that stalls between the create and the write of its
 * marker would then lose it while it acts, and two takeovers could act at
 * once. The caller's error names the marker to delete instead.
 */
function removeAbandonedMarker(marker: string): "removed" | "empty" | "held" {
  let snapshot: FileSnapshot | null;
  try {
    snapshot = readSnapshot(marker);
  } catch {
    return "held";
  }
  if (snapshot === null) {
    return "removed";
  }
  if (snapshot.bytes === "") {
    return "empty";
  }
  const owner = markerOwner(snapshot.bytes);
  if (owner === null || !recordedProcessHasExited(owner)) {
    return "held";
  }
  return underMarker(marker, snapshot, () => unlinkSync(marker)).kind !==
    "contended"
    ? "removed"
    : "held";
}

/**
 * Run `act`, which replaces or removes `file`, while no other process can
 * change the file. `stale` is the file as the caller read it and proved
 * stale: the process that wrote it has stopped.
 *
 * Only the process that creates the takeover marker of this exact snapshot
 * may act. Two processes that found the same stale file compete for the
 * same marker, and the loser reads the file again. While the marker exists,
 * nothing else changes the file: its own process has stopped, a new record
 * cannot be created because the file exists, and every other takeover needs
 * the marker. Under the marker, the file is read again, and `act` runs only
 * when it is still the same file with the same bytes.
 *
 * The marker records this process. When a takeover finds the marker of a
 * process that has exited, for example one that crashed during `act`, it
 * removes that marker and tries once more. An empty marker stays, and the
 * outcome says so (`empty`).
 */
export function takeOverStaleFile(
  file: string,
  stale: FileSnapshot,
  act: () => void,
): TakeoverOutcome {
  const outcome = underMarker(file, stale, act);
  if (outcome.kind !== "contended") {
    return outcome;
  }
  const marker = removeAbandonedMarker(outcome.marker);
  if (marker === "removed") {
    return underMarker(file, stale, act);
  }
  return marker === "empty"
    ? Object.freeze({ ...outcome, empty: true })
    : outcome;
}
