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
// and waits for the page again, with the same limit. The failure message then
// records facts only: how many compile lines Next printed after the edit and
// before the second write, whether the page showed the update after the second
// write and when, and how many compile lines Next printed after it. A second
// write cannot tell a lost file event from a late one, or from an update that
// Next lost after it saw the first write, so the message draws no conclusion.
// The run fails in each case.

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

// A line in which Next reports a build, such as `[next] ✓ Compiled in 26ms`.
const COMPILE_LINE = /^\[next\].*\bCompil(?:ed|ing)\b.*$/gm;

/** How many compile lines `text` holds, and the last one, without its source prefix. */
export function compileLines(text) {
  const found = text.match(COMPILE_LINE) ?? [];
  const count = found.length === 0 ? "no compile line" : `${found.length} compile line${found.length === 1 ? "" : "s"}`;
  return found.length === 0 ? count : `${count}, the last "${found.at(-1).replace(/^\[next\]\s*/, "").trim()}"`;
}

/**
 * Returns `waitForNextUpdate(label, edit, condition, baseMs)`. It waits until
 * the host has reported a write (`hostReportedWrites(label)` resolves with how
 * long that took), then up to `loadScaled(baseMs)` until `condition` holds.
 * `edit.file` is the file whose write Next must see, and `edit.since` is the
 * length of the dev output (`devOutput()`) before the edit. `root` is the
 * folder that messages name files from, so that they hold no machine path.
 */
export function nextUpdateWait({ root, hostReportedWrites, loadScaled, describeLoad, devOutput }) {
  return async function waitForNextUpdate(label, edit, condition, baseMs = 30_000) {
    const fileEventMs = await hostReportedWrites(label);
    try {
      await eventually(label, condition, loadScaled(baseMs));
    } catch (error) {
      const evidence = await secondWriteEvidence({
        label,
        name: path.relative(root, edit.file).split(path.sep).join("/"),
        edit,
        condition,
        limitMs: loadScaled(baseMs),
        hostReportedWrites,
        devOutput,
      });
      throw new Error(
        `${error.message}. The wait started when the host reported the write, ` +
          `${fileEventMs} ms after it (${describeLoad()}).\n${evidence}`,
      );
    }
  };
}

// Writes the watched file once more with its bytes, and records what Next and
// the page did (see the top of this file).
async function secondWriteEvidence({ label, name, edit, condition, limitMs, hostReportedWrites, devOutput }) {
  const atSecondWrite = devOutput().length;
  const before =
    "Evidence: after the edit and before a second write, " +
    `Next printed ${compileLines(devOutput().slice(edit.since, atSecondWrite))}.`;
  const verdict =
    "Inconclusive: a second write cannot tell a lost file event from a late one, " +
    "or from an update that Next lost after it saw the first write.";
  let second;
  try {
    await fs.writeFile(edit.file, await fs.readFile(edit.file));
    const reportedMs = await hostReportedWrites(`${label}, second write`);
    const started = Date.now();
    const shown = await eventually(`${label} after a second write`, condition, limitMs).then(
      () => true,
      () => false,
    );
    const page = shown
      ? `the page showed the update ${Date.now() - started} ms later`
      : `the page still did not show the update within ${limitMs} ms`;
    second =
      `The test then wrote ${name} again with the same bytes. The host reported that write after ${reportedMs} ms, ` +
      `and ${page}. After the second write, Next printed ${compileLines(devOutput().slice(atSecondWrite))}.`;
  } catch (error) {
    second = `The test could not write ${name} again and wait for the page: ${error.message}`;
  }
  return `${before}\n${second}\n${verdict}`;
}
