// The `test` of every open D8 task: Playwright's own, with a browser that is
// known to answer before a test uses it.
//
// Why: a hidden test must fail only for what the app does. On a busy host,
// Chrome sometimes did not start, or started and did not answer, and the test
// ran into a time limit (seen on 2026-12-04: 4 of about 100 starts). The
// runner gives the hidden tests no retry, so such a start would count as a
// failed scenario of the agent's app.
//
// What: the worker gives each start a short time limit, and it opens and
// closes one context as a check. A browser that fails either step is closed,
// and the worker starts another one, at most three in all. The app under
// test has no part in this check. When the third start fails too, the worker
// reports a harness fault to the runner (support/harness.mjs), so the failed
// scenarios of that run do not count as the agent's without a decision. Each
// later test of the run then fails at once and does not try three more starts.

import { test as base } from "@playwright/test";

import { harnessFaultReported, reportHarnessFault } from "./harness.mjs";

const START_MS = 30_000;
const ANSWER_MS = 20_000;
const STARTS = 3;

/** Rejects when `promise` does not settle in `ms` milliseconds. */
function within(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not finish in ${ms} ms`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Starts the browser and checks that it answers; closes it and throws when it does not. */
async function startBrowser(type, options) {
  const browser = await type.launch({ ...options, timeout: START_MS });
  try {
    const first = await within(browser.newContext(), ANSWER_MS, "the first browser context");
    await within(first.close(), ANSWER_MS, "closing the first browser context");
    return browser;
  } catch (error) {
    await within(browser.close(), ANSWER_MS, "closing the browser").catch(() => {});
    throw error;
  }
}

export const test = base.extend({
  browser: [
    async ({ playwright, browserName, headless, channel, launchOptions }, use) => {
      if (harnessFaultReported()) throw new Error("the grading browser did not start earlier in this run; see the harness fault");
      let browser;
      for (let start = 1; browser === undefined; start += 1) {
        try {
          browser = await startBrowser(playwright[browserName], { ...launchOptions, headless, channel });
        } catch (error) {
          if (start < STARTS) continue;
          reportHarnessFault(`the grading browser did not start or did not answer in ${STARTS} starts: ${error.message.split("\n")[0]}`);
          throw error;
        }
      }
      await use(browser);
      await browser.close();
    },
    // Three starts, each with its limit for the start, the check, and the close.
    { scope: "worker", timeout: STARTS * (START_MS + 3 * ANSWER_MS) },
  ],
});

export { expect } from "@playwright/test";
