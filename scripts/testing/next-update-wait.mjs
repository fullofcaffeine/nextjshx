// The wait of the dev-loop test (dev-loop.mjs) for Next to show a write that
// it must see, and the evidence that a failed wait gives (nxhx-s8y.1.138).
//
// Next learns of a write only from the file events of the host. So after
// each such write, dev-loop.mjs writes a probe file in a folder that it
// watches itself, and the wait for Next starts when the host reports the
// probe (nxhx-s8y.1.136). But Next watches through its own event stream, in
// another process, which can still lag or drop an event: in one failure, the
// host reported the probe after 10 s, and the browser still showed the old
// CSS 30 s later. So when the wait fails, the test writes the watched file
// once more, with the same bytes, waits until the host reports that write,
// and waits for Next again, with the same limit. When Next then shows the
// update, the event of the first write most likely did not reach Next, or
// came late: this points at the file events of the host. When Next still
// does not show it, a lost event does not explain the failure: look at Next
// or NextJsHx. The run fails in both cases; the evidence only goes into the
// failure message, before the dev output, whose Next lines show when Next
// compiled.

import { promises as fs } from "node:fs";
import path from "node:path";

/** Waits until `condition` holds, for up to `timeoutMs`. A throw counts as false. */
export async function eventually(label, condition, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      if (await condition()) {
        return;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `${label} did not complete within ${timeoutMs}ms${lastError === null ? "" : `: ${lastError.message}`}`,
  );
}

/**
 * Returns `waitForNextUpdate(label, watchedFile, condition, baseMs)`. It
 * waits until the host has reported a write (`hostReportedWrites(label)`
 * resolves with how long that took), then up to `loadScaled(baseMs)` until
 * `condition` holds. `watchedFile` is the file whose write Next must see.
 * `root` is the folder that messages name files from, so that they hold no
 * machine path.
 */
export function nextUpdateWait({ root, hostReportedWrites, loadScaled, describeLoad }) {
  return async function waitForNextUpdate(label, watchedFile, condition, baseMs = 30_000) {
    const fileEventMs = await hostReportedWrites(label);
    try {
      await eventually(label, condition, loadScaled(baseMs));
    } catch (error) {
      const evidence = await secondWriteEvidence({
        label,
        name: path.relative(root, watchedFile).split(path.sep).join("/"),
        watchedFile,
        condition,
        limitMs: loadScaled(baseMs),
        hostReportedWrites,
      });
      throw new Error(
        `${error.message}. The wait started when the host reported the write, ` +
          `${fileEventMs} ms after it (${describeLoad()}).\n${evidence}`,
      );
    }
  };
}

// Writes `watchedFile` once more with its bytes, and says whether Next then
// shows the update (see the top of this file).
async function secondWriteEvidence({ label, name, watchedFile, condition, limitMs, hostReportedWrites }) {
  try {
    await fs.writeFile(watchedFile, await fs.readFile(watchedFile));
    const reportedMs = await hostReportedWrites(`${label}, second write`);
    const started = Date.now();
    const shown = await eventually(`${label} after a second write`, condition, limitMs).then(
      () => true,
      () => false,
    );
    const second = `Evidence: the test then wrote ${name} again with the same bytes. The host reported that write after ${reportedMs} ms`;
    return shown
      ? `${second}, and Next showed the update ${Date.now() - started} ms later. So the event of the first write most ` +
          "likely did not reach Next, or came late: this points at the file events of the host, not at Next or NextJsHx."
      : `${second}, but Next still did not show the update within ${limitMs} ms. So a lost host event does not ` +
          "explain the failure: look at Next or NextJsHx.";
  } catch (error) {
    return `Evidence: none. The test could not write ${name} again and wait for Next: ${error.message}`;
  }
}
