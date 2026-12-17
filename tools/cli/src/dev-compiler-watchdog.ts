/**
 * Ends the shared Haxe compiler of the Genes session (`haxe --server-listen`)
 * when `nextjshx dev` ends without cleanup, for example by a SIGKILL to dev
 * alone (nxhx-s8y.1.133).
 *
 * The Genes session starts that compiler as a child of dev and stops it when
 * the session closes. A SIGKILL gives dev no chance to close the session, and
 * the compiler then ran on for hours with init as its parent. The pinned
 * genes-ts tooling offers no host-death hook, so dev puts the watchdog of
 * dev-process.ts, which already ends `next dev` in that case, on the
 * compiler too.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import type {
  HaxeWaitEndpoint,
  HaxeWaitServerEvent,
} from "@genes-ts/tooling/haxe-server";

import { SESSION_STATE_DIRECTORY } from "./development-session.js";
import {
  type ProcessTable,
  readProcessTable,
  readProcessTableAsync,
} from "./process-identity.js";

/**
 * The lease of the session's Haxe compiler: the pinned genes-ts tooling
 * writes `haxe-server.json` in the session's state directory before it
 * reports the compiler as started. The CLI tests check this path and the
 * record against the pinned tooling.
 */
export const COMPILER_LEASE_PATH = path.posix.join(
  SESSION_STATE_DIRECTORY,
  "haxe-server.json",
);
const COMPILER_LEASE_SCHEMA = "genes.tooling.haxe-wait-server-lease.v1";

/**
 * The process ID of the compiler that a lease names, or null unless the
 * lease is a genes-ts compiler lease of `owner` for `endpoint`.
 */
export function leasedCompiler(
  leaseFile: string,
  endpoint: HaxeWaitEndpoint,
  owner: number = process.pid,
): number | null {
  let decoded: unknown;
  try {
    // The lease is a JSON record that genes-ts writes, and the pinned
    // tooling exports no reader for it, so dev checks each field it uses.
    decoded = JSON.parse(readFileSync(leaseFile, "utf8"));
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
  const lease = decoded as Record<string, unknown>;
  const server = lease.serverPid;
  return lease.schema === COMPILER_LEASE_SCHEMA &&
    lease.ownerPid === owner &&
    lease.host === endpoint.host &&
    lease.port === endpoint.port &&
    typeof server === "number" &&
    Number.isInteger(server) &&
    server > 1
    ? server
    : null;
}

export interface CompilerWatchdog {
  /**
   * Follow one compiler event of the Genes session. After a `started`
   * event, the returned promise settles when the watchdog runs, or when dev
   * decided to start none. It does not reject.
   */
  observe(event: HaxeWaitServerEvent): Promise<void>;
  /** End the watchdog; call it after the Genes session has closed. */
  stop(): void;
}

/**
 * Keep one watchdog on the Haxe compiler that the Genes session of the
 * project at `projectRoot` runs now. `startWatchdog` starts it for a process
 * ID and returns the function that ends it: in dev, watchProcessTree of
 * dev-process.ts.
 *
 * At each `started` event, Genes has just written the compiler's lease. dev
 * starts a watchdog only for a compiler that the lease names for this
 * process and this endpoint, and that the process table shows as a child of
 * this process. The watchdog records the compiler's start time and process
 * group, and later signals the process ID only while it names that same
 * process. Any other compiler event means that the compiler has exited, or
 * that Genes no longer owns it, so it ends the watchdog.
 */
export function watchSessionCompiler(
  projectRoot: string,
  startWatchdog: (pid: number) => () => void,
  // A macOS sandbox refuses to start `ps` (readProcessTableAsync then
  // rejects); readProcessTable then asks `pgrep` for dev's process group.
  table: () => Promise<ProcessTable | null> = async () =>
    (await readProcessTableAsync().catch(() => null)) ?? readProcessTable(),
): CompilerWatchdog {
  const leaseFile = path.join(projectRoot, ...COMPILER_LEASE_PATH.split("/"));
  let endWatchdog: (() => void) | null = null;
  // Counts events, so that a slow look at the process table does not start
  // a watchdog for a compiler that a later event ended.
  let events = 0;
  let stopped = false;
  const end = (): void => {
    endWatchdog?.();
    endWatchdog = null;
  };
  return Object.freeze({
    async observe(event: HaxeWaitServerEvent): Promise<void> {
      events += 1;
      const current = events;
      end();
      if (stopped || event.kind !== "started") {
        return;
      }
      const server = leasedCompiler(leaseFile, event.endpoint);
      if (server === null) {
        return;
      }
      // A failed look or start leaves the compiler without a watchdog, and
      // dev runs on as before.
      const entry = (await table().catch(() => null))?.get(server);
      if (
        entry?.ppid === process.pid &&
        !stopped &&
        current === events
      ) {
        try {
          endWatchdog = startWatchdog(server);
        } catch {
          endWatchdog = null;
        }
      }
    },
    stop(): void {
      stopped = true;
      end();
    },
  });
}
