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
  processDescendants,
  readProcessTable,
  signalQuietly,
  stillRunning,
} from "./dev-process.js";

const GRACE_MS = 3_000;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ESRCH"
    );
  }
}

async function endAbandonedTree(target: number): Promise<void> {
  const table = readProcessTable();
  if (table === null) {
    // Without `ps`, signal the child alone. Next passes the signal to its
    // own server process.
    signalQuietly(target, "SIGTERM");
    return;
  }
  // The child joined dev's process group, as this watchdog did. A process
  // that reused the pid after the child exited has another group.
  const self = table.get(process.pid);
  const root = table.get(target);
  if (self === undefined || root === undefined || root.pgid !== self.pgid) {
    return;
  }
  const tree = [root, ...processDescendants(target, table)];
  for (const entry of tree) {
    signalQuietly(entry.pid, "SIGTERM");
  }
  const deadline = Date.now() + GRACE_MS;
  while (Date.now() < deadline && tree.some((entry) => alive(entry.pid))) {
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  const after = readProcessTable();
  for (const entry of after === null ? [] : stillRunning(tree, after)) {
    signalQuietly(entry.pid, "SIGKILL");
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
let ended = false;
const onEnd = (): void => {
  if (ended) {
    return;
  }
  ended = true;
  void endAbandonedTree(target).then(
    () => process.exit(0),
    () => process.exit(1),
  );
};
process.stdin.once("end", onEnd);
process.stdin.once("error", onEnd);
process.stdin.resume();
