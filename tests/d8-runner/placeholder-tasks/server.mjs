// The app of the placeholder hidden tests. The D8 runner starts the built app
// in the fixture with `next start` under the agent's sandbox profile, before
// these tests run, and gives its URL in D8_BASE_URL. A hidden test never
// starts the app itself: the hidden tests run under a profile that can read
// the task set, and the agent's app must not.

import process from "node:process";

export function appUrl() {
  const base = process.env.D8_BASE_URL;
  if (base === undefined) throw new Error("D8_BASE_URL is not set; the D8 runner starts the app and sets it");
  return base;
}
