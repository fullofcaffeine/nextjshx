// Tests for the wait of the dev-loop test for a Next update
// (next-update-wait.mjs). A stub stands in for the browser wait, one for the
// probe that waits until the host reports a write, and a string for the dev
// output, so no Next, Chrome, or file watcher runs.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { compileLines, nextUpdateWait } from "./next-update-wait.mjs";

const LIMIT_MS = 300;
// A compile line from before the edit, which the evidence must not count.
const EARLIER_OUTPUT = "[next] ✓ Compiled in 39ms\n";

/**
 * A wait for a Next update of the CSS file in a temporary root. The browser
 * wait is `condition(state)`; `state.reports` counts the host reports, so the
 * second report comes after the second write. `onReport(state)` can add dev
 * output when the host reports a write.
 */
async function withWait(condition, body, { failSecondReport = false, onReport = () => {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-next-update-"));
  const file = path.join(root, "app", "globals.css");
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, "h1 { color: rgb(67, 89, 101); }\n");
  // An old time, so that the test can see the second write.
  fs.utimesSync(file, new Date(0), new Date(0));
  const state = { reports: 0, labels: [], output: EARLIER_OUTPUT };
  const waitForNextUpdate = nextUpdateWait({
    root,
    hostReportedWrites: async (label) => {
      state.reports += 1;
      state.labels.push(label);
      if (failSecondReport && state.reports === 2) {
        throw new Error(`${label}: the host reported no file write within 300000 ms`);
      }
      onReport(state);
      return state.reports === 1 ? 1_200 : 800;
    },
    loadScaled: () => LIMIT_MS,
    describeLoad: () => "host load average 9.0 on 12 cores, load factor 1.00",
    devOutput: () => state.output,
  });
  const since = state.output.length;
  try {
    await body({
      waitForNextUpdate: (label) => waitForNextUpdate(label, { file, since }, async () => condition(state)),
      file,
      state,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const FIRST_FAILURE =
  `browser CSS update through Next dev did not complete within ${LIMIT_MS}ms. ` +
  "The wait started when the host reported the write, 1200 ms after it " +
  "(host load average 9.0 on 12 cores, load factor 1.00).";
const INCONCLUSIVE =
  "Inconclusive: a second write cannot tell a lost file event from a late one, " +
  "or from an update that Next lost after it saw the first write.";

async function failure(waitForNextUpdate) {
  return await waitForNextUpdate("browser CSS update through Next dev").then(
    () => assert.fail("a wait that failed at its limit cannot pass"),
    (error) => error,
  );
}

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
// drop an event after the test's own probe arrived. The failure records what
// Next printed and whether the page updated after a second write of the same
// bytes, and draws no conclusion: in a run on a loaded host, Next compiled
// after the first write, printed nothing after the second, and the page still
// updated 225 ms after it.
test("a failed wait writes the file once more with the same bytes, and records the compiles and the update", async () => {
  await withWait(
    (state) => state.reports >= 2,
    async ({ waitForNextUpdate, file, state }) => {
      const bytes = fs.readFileSync(file);
      const error = await failure(waitForNextUpdate);
      const lines = error.message.split("\n");
      assert.equal(lines.length, 4, error.message);
      assert.equal(lines[0], FIRST_FAILURE);
      assert.equal(
        lines[1],
        'Evidence: after the edit and before a second write, Next printed 1 compile line, the last "✓ Compiled in 26ms".',
      );
      assert.match(
        lines[2],
        /^The test then wrote app\/globals\.css again with the same bytes\. The host reported that write after 800 ms, and the page showed the update \d+ ms later\. After the second write, Next printed no compile line\.$/,
      );
      assert.equal(lines[3], INCONCLUSIVE);
      assert.doesNotMatch(error.message, /not at Next|fault of/);
      assert.equal(state.reports, 2);
      assert.deepEqual(fs.readFileSync(file), bytes);
      assert.notEqual(fs.statSync(file).mtimeMs, 0, "the wait did not write the file again");
      assert(!error.message.includes(os.tmpdir()), "the message holds a machine path");
    },
    {
      onReport: (state) => {
        if (state.reports === 1) {
          state.output += "[next] ✓ Compiled in 26ms\n[next]  GET /haxe 200 in 60ms\n";
        }
      },
    },
  );
});

test("a failed wait records when the page does not update after the second write either", async () => {
  await withWait(
    () => false,
    async ({ waitForNextUpdate, state }) => {
      const error = await failure(waitForNextUpdate);
      assert.equal(
        error.message,
        `${FIRST_FAILURE}\n` +
          "Evidence: after the edit and before a second write, Next printed no compile line.\n" +
          "The test then wrote app/globals.css again with the same bytes. The host reported that write after 800 ms, " +
          `and the page still did not show the update within ${LIMIT_MS} ms. After the second write, Next printed ` +
          '2 compile lines, the last "✓ Compiled in 8ms".\n' +
          INCONCLUSIVE,
      );
      assert.deepEqual(state.labels, [
        "browser CSS update through Next dev",
        "browser CSS update through Next dev, second write",
      ]);
    },
    {
      onReport: (state) => {
        if (state.reports === 2) {
          state.output += "[next] ○ Compiling /haxe ...\n[next] ✓ Compiled in 8ms\n";
        }
      },
    },
  );
});

test("a failed wait keeps its message when the second write cannot be made or reported", async () => {
  await withWait(
    () => false,
    async ({ waitForNextUpdate }) => {
      const error = await failure(waitForNextUpdate);
      assert.equal(
        error.message,
        `${FIRST_FAILURE}\n` +
          "Evidence: after the edit and before a second write, Next printed no compile line.\n" +
          "The test could not write app/globals.css again and wait for the page: " +
          "browser CSS update through Next dev, second write: the host reported no file write within 300000 ms\n" +
          INCONCLUSIVE,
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
      const error = await failure(waitForNextUpdate);
      assert(
        error.message.startsWith(
          `browser CSS update through Next dev did not complete within ${LIMIT_MS}ms: locator.evaluate timed out. `,
        ),
        error.message,
      );
      assert.match(error.message, /and the page still did not show the update within 300 ms\./);
    },
  );
});

test("compile lines are Next's build lines only", () => {
  assert.equal(compileLines(""), "no compile line");
  assert.equal(compileLines("[next]  GET /haxe 200 in 60ms\n[nextjshx] generation 4 ready\n"), "no compile line");
  assert.equal(
    compileLines("[next] ✓ Compiled in 1.2s (512 modules)\n[haxe] Compiled\n"),
    '1 compile line, the last "✓ Compiled in 1.2s (512 modules)"',
  );
});
