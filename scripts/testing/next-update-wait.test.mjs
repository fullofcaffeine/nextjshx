// Tests for the wait of the dev-loop test for a Next update
// (next-update-wait.mjs). A stub stands in for the browser wait, and another
// for the probe that waits until the host reports a write, so no Next, Chrome,
// or file watcher runs.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { nextUpdateWait } from "./next-update-wait.mjs";

const LIMIT_MS = 300;

/**
 * A wait for a Next update of the CSS file in a temporary root. The browser
 * wait is `condition(state)`; `state.reports` counts the host reports, so the
 * second report comes after the second write.
 */
async function withWait(condition, body, { failSecondReport = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-next-update-"));
  const file = path.join(root, "app", "globals.css");
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, "h1 { color: rgb(67, 89, 101); }\n");
  // An old time, so that the test can see the second write.
  fs.utimesSync(file, new Date(0), new Date(0));
  const state = { reports: 0, labels: [] };
  const waitForNextUpdate = nextUpdateWait({
    root,
    hostReportedWrites: async (label) => {
      state.reports += 1;
      state.labels.push(label);
      if (failSecondReport && state.reports === 2) {
        throw new Error(`${label}: the host reported no file write within 300000 ms`);
      }
      return state.reports === 1 ? 1_200 : 800;
    },
    loadScaled: () => LIMIT_MS,
    describeLoad: () => "host load average 9.0 on 12 cores, load factor 1.00",
  });
  try {
    await body({ waitForNextUpdate: (label) => waitForNextUpdate(label, file, async () => condition(state)), file, state });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const FIRST_FAILURE =
  `browser CSS update through Next dev did not complete within ${LIMIT_MS}ms. ` +
  "The wait started when the host reported the write, 1200 ms after it " +
  "(host load average 9.0 on 12 cores, load factor 1.00).";

test("an update that Next shows passes without a second write", async () => {
  await withWait(
    () => true,
    async ({ waitForNextUpdate, file, state }) => {
      await waitForNextUpdate("browser CSS update through Next dev");
      assert.equal(state.reports, 1);
      assert.equal(fs.statSync(file).mtimeMs, 0, "the wait wrote the file again");
    },
  );
});

// nxhx-s8y.1.138: Next watches through its own event stream, which can lag or
// drop an event after the test's own probe arrived. An update that comes
// after a second write of the same bytes points at a lost host event.
test("a failed wait writes the file once more with the same bytes, and says that Next then updated", async () => {
  await withWait(
    (state) => state.reports >= 2,
    async ({ waitForNextUpdate, file, state }) => {
      const bytes = fs.readFileSync(file);
      const error = await waitForNextUpdate("browser CSS update through Next dev").then(
        () => assert.fail("a wait that failed at its limit cannot pass"),
        (failure) => failure,
      );
      assert(error.message.startsWith(`${FIRST_FAILURE}\n`), error.message);
      assert.match(
        error.message,
        /\nEvidence: the test then wrote app\/globals\.css again with the same bytes\. The host reported that write after 800 ms, and Next showed the update \d+ ms later\. So the event of the first write most likely did not reach Next, or came late: this points at the file events of the host, not at Next or NextJsHx\.$/,
      );
      assert.equal(state.reports, 2);
      assert.deepEqual(fs.readFileSync(file), bytes);
      assert.notEqual(fs.statSync(file).mtimeMs, 0, "the wait did not write the file again");
      assert.doesNotMatch(error.message, new RegExp(os.tmpdir().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    },
  );
});

test("a failed wait says when Next does not update after the second write either", async () => {
  await withWait(
    () => false,
    async ({ waitForNextUpdate, state }) => {
      const error = await waitForNextUpdate("browser CSS update through Next dev").then(
        () => assert.fail("a wait that failed at its limit cannot pass"),
        (failure) => failure,
      );
      assert.equal(
        error.message,
        `${FIRST_FAILURE}\n` +
          "Evidence: the test then wrote app/globals.css again with the same bytes. The host reported that write " +
          `after 800 ms, but Next still did not show the update within ${LIMIT_MS} ms. So a lost host event does not ` +
          "explain the failure: look at Next or NextJsHx.",
      );
      assert.equal(state.reports, 2);
      assert.deepEqual(state.labels, [
        "browser CSS update through Next dev",
        "browser CSS update through Next dev, second write",
      ]);
    },
  );
});

test("a failed wait keeps its message when the evidence cannot be collected", async () => {
  await withWait(
    () => false,
    async ({ waitForNextUpdate }) => {
      const error = await waitForNextUpdate("browser CSS update through Next dev").then(
        () => assert.fail("a wait that failed at its limit cannot pass"),
        (failure) => failure,
      );
      assert.equal(
        error.message,
        `${FIRST_FAILURE}\n` +
          "Evidence: none. The test could not write app/globals.css again and wait for Next: " +
          "browser CSS update through Next dev, second write: the host reported no file write within 300000 ms",
      );
    },
    { failSecondReport: true },
  );
});

test("a browser call that throws counts as no update, and its last error stays in the message", async () => {
  await withWait(
    () => {
      throw new Error("locator.evaluate timed out");
    },
    async ({ waitForNextUpdate }) => {
      const error = await waitForNextUpdate("browser CSS update through Next dev").then(
        () => assert.fail("a wait that failed at its limit cannot pass"),
        (failure) => failure,
      );
      assert(
        error.message.startsWith(
          `browser CSS update through Next dev did not complete within ${LIMIT_MS}ms: locator.evaluate timed out. `,
        ),
        error.message,
      );
      assert.match(error.message, /but Next still did not show the update within 300 ms/);
    },
  );
});
