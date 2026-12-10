/**
 * Ends a managed child's process tree, such as `next dev`, after
 * `nextjshx dev` ends without cleanup.
 *
 * `nextjshx dev` starts this process next to the child and keeps the write
 * end of its standard input. The operating system closes that pipe when the
 * dev process ends in any way, also by a SIGKILL, which no handler can catch.
 * After the child exits, dev kills this watchdog, so the watchdog acts only
 * when dev ended first.
 */
import process from "node:process";

import {
  abandonedTree,
  endProcesses,
  signalQuietly,
} from "./dev-process.js";
import {
  type ProcessTable,
  processIsRunning,
  readProcessTable,
} from "./process-identity.js";

const GRACE_MS = 3_000;

async function endAbandonedTree(
  target: number,
  started: ProcessTable | null,
): Promise<void> {
  const table = readProcessTable();
  if (table === null) {
    // Neither `ps` nor `pgrep` can run, so the watchdog sees neither the
    // child's descendants nor its group. It ends the child alone and checks
    // only that its pid still runs; Next passes a stop signal to its server.
    signalQuietly(target, "SIGTERM");
    const deadline = Date.now() + GRACE_MS;
    while (Date.now() < deadline && processIsRunning(target)) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    if (processIsRunning(target)) {
      signalQuietly(target, "SIGKILL");
    }
    return;
  }
  const tree = abandonedTree(target, started, table);
  if (tree !== null) {
    await endProcesses(tree, GRACE_MS);
  }
}

const target = Number(process.argv[2]);
if (!Number.isInteger(target) || target <= 1) {
  process.exit(2);
}
// Ctrl-C and other group signals reach this process too. Dev handles them
// and kills this watchdog after the child exits, so it waits for the pipe.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => undefined);
}
// The child as it is now, to tell it later from a process that reuses its
// pid. Dev starts this watchdog right after the child.
const started = readProcessTable();
let ended = false;
const onEnd = (): void => {
  if (ended) {
    return;
  }
  ended = true;
  void endAbandonedTree(target, started).then(
    () => process.exit(0),
    () => process.exit(1),
  );
};
process.stdin.once("end", onEnd);
process.stdin.once("error", onEnd);
process.stdin.resume();
