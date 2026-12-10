// Unit tests for two failure paths of the showcase browser smoke in
// showcases.mjs (nxhx-s8y.1.15). Fakes stand in for Chrome and for the
// production server, so no browser or Next process starts. Each test has its
// own timeout, so a call that is not bounded fails here instead of hanging.
// The deadline error is made in a timer, so it has no stack that points at
// the call; the step name in its message must say which call stalled
// (nxhx-s8y.1.110).

import assert from "node:assert/strict";
import test from "node:test";

import { BrowserStepTimeout, launchBoundedBrowser } from "../testing/bounded-browser.mjs";
import { assertImagesDecode, assertNoOverflow, ShowcaseFailure, withServerAndBrowser } from "./showcases.mjs";

const never = () => new Promise(() => {});

test("a page.evaluate that never answers fails at its 60 s deadline and names the step and the page", { timeout: 5_000 }, async (t) => {
  // Playwright gives page.evaluate no timeout of its own. The mocked clock
  // reaches the 60 s deadline that docs/testing.md documents at once.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = { evaluate: never };
  const outcome = assertNoOverflow(page, "landing mobile").then(
    () => assert.fail("a page that never answers cannot pass the overflow check"),
    (error) => error,
  );
  t.mock.timers.tick(60_000);
  const failure = await outcome;
  assert(failure instanceof BrowserStepTimeout, String(failure));
  assert.equal(
    failure.message,
    "showcases: page.evaluate (horizontal overflow, landing mobile) did not finish within 60 s; the browser stopped responding (no retry)",
  );
});

test("an image whose decode() never answers fails at its 60 s deadline and names the image", { timeout: 5_000 }, async (t) => {
  // decode() can stall while Chrome stays healthy, so the error must say
  // which image of which page, not only locator.evaluate.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const loaded = { scrollIntoViewIfNeeded: async () => {}, evaluate: async () => true };
  const stalled = { scrollIntoViewIfNeeded: async () => {}, evaluate: never };
  const images = { count: async () => 3, nth: (index) => (index === 1 ? stalled : loaded) };
  const outcome = assertImagesDecode(images, 3, "commerce products mobile").then(
    () => assert.fail("an image that never decodes cannot pass"),
    (error) => error,
  );
  // The second image's deadline starts after the first image's calls settle.
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(60_000);
  const failure = await outcome;
  assert(failure instanceof BrowserStepTimeout, String(failure));
  assert.equal(
    failure.message,
    "showcases: image.decode() (image 2 of 3, commerce products mobile) did not finish within 60 s; the browser stopped responding (no retry)",
  );
});

// A production server that has exited, as `next start` does when it crashes.
function exitedServer() {
  const server = {
    stopped: false,
    exited: () => true,
    output: () => "▲ Next.js\nFATAL ERROR: JavaScript heap out of memory\n",
    stop: async () => {
      server.stopped = true;
    },
  };
  return server;
}

// A real bounded session over a fake Chrome whose close never answers.
function browserThatCannotClose() {
  return launchBoundedBrowser({
    label: "showcases landing",
    executablePath: "/opt/browsers/chrome",
    launch: async () => ({ close: never }),
    timeouts: { close: 50 },
    processControl: { processList: async () => [], realpath: async (value) => value, kill: () => {} },
    log: () => {},
  });
}

test("when the server exited and the browser close also fails, the server exit stays the cause", { timeout: 5_000 }, async () => {
  const server = exitedServer();
  const pageError = new Error("page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:4100/");
  const failure = await withServerAndBrowser({
    name: "landing",
    server,
    openBrowser: browserThatCannotClose,
    run: async () => {
      throw pageError;
    },
  }).then(
    () => assert.fail("a failed smoke cannot pass"),
    (error) => error,
  );

  // The close failure comes last, so it is the error that reaches the caller.
  assert.match(failure.message, /^showcases landing: browser\.close did not finish within 50 ms/);
  // The first failure is kept: the server exit, with its output, and under it
  // the browser error that the exit caused.
  assert.match(failure.message, /earlier failure: landing server exited unexpectedly:\n▲ Next\.js\nFATAL ERROR/);
  assert(failure.cause instanceof ShowcaseFailure, `cause: ${failure.cause}`);
  assert.equal(
    failure.cause.message,
    "landing server exited unexpectedly:\n▲ Next.js\nFATAL ERROR: JavaScript heap out of memory\n",
  );
  assert.equal(failure.cause.cause, pageError);
  assert.equal(server.stopped, true, "the server must stop even when the close fails");
});

test("when the server exited and the browser closes, the server exit is reported with the browser error as cause", { timeout: 5_000 }, async () => {
  const server = exitedServer();
  const pageError = new Error("page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:4100/");
  let closeCalls = 0;
  const failure = await withServerAndBrowser({
    name: "landing",
    server,
    openBrowser: async () => ({
      close: async () => {
        closeCalls += 1;
      },
    }),
    run: async () => {
      throw pageError;
    },
  }).then(
    () => assert.fail("a failed smoke cannot pass"),
    (error) => error,
  );
  assert(failure instanceof ShowcaseFailure, String(failure));
  assert.match(failure.message, /^landing server exited unexpectedly:\n/);
  assert.equal(failure.cause, pageError);
  assert.equal(closeCalls, 1);
  assert.equal(server.stopped, true);
});

test("while the server runs, a browser error is reported unchanged", { timeout: 5_000 }, async () => {
  const server = { ...exitedServer(), exited: () => false };
  const pageError = new Error("expected heading was not visible");
  const failure = await withServerAndBrowser({
    name: "landing",
    server,
    openBrowser: async () => ({ close: async () => {} }),
    run: async () => {
      throw pageError;
    },
  }).then(
    () => assert.fail("a failed smoke cannot pass"),
    (error) => error,
  );
  assert.equal(failure, pageError);
});
