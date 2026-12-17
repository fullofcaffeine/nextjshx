// Unit tests for failure paths of the showcase browser smoke in
// showcases.mjs (nxhx-s8y.1.15) and for the hydration wait of its next dev
// key pass (nxhx-s8y.1.52), and for the stop of `nextjshx dev` and the Haxe
// compiler that it starts (nxhx-s8y.1.130), also of `next start` when a
// signal ends the script (nxhx-s8y.1.134). Fakes stand in for Chrome, for
// the production server, and for dev, so no browser, Next, or Haxe process
// starts. Each test has its
// own timeout, so a call that is not bounded fails here instead of hanging.
// The deadline error is made in a timer, so it has no stack that points at
// the call; the step name in its message must say which call stalled
// (nxhx-s8y.1.110).

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { BrowserStepTimeout, launchBoundedBrowser } from "../testing/bounded-browser.mjs";
import {
  assertImagesDecode,
  assertNoOverflow,
  loadHydratedRoutes,
  ShowcaseFailure,
  withDevServer,
  withServerAndBrowser,
} from "./showcases.mjs";

const never = () => new Promise(() => {});

// Matches the simple selector shapes that pendingHydration uses: an optional
// tag name, an optional `#id`, then any `[name="value"]` or `[id^="prefix"]`.
function matchesSimple(candidate, selector) {
  const shape = /^([a-z][a-z0-9-]*)?(?:#([^[\s]+))?((?:\[[a-z-]+\^?="[^"]*"\])*)$/.exec(selector);
  assert(shape !== null, `the fake DOM does not support the selector ${selector}`);
  const [, tag, id, attributes] = shape;
  if (tag !== undefined && candidate.tagName !== tag.toUpperCase()) {
    return false;
  }
  if (id !== undefined && candidate.id !== id) {
    return false;
  }
  return [...attributes.matchAll(/\[([a-z-]+)(\^?)="([^"]*)"\]/g)].every(([, name, prefix, value]) => {
    const actual = name === "id" ? candidate.id : candidate.attributes[name];
    return actual !== undefined && (prefix === "^" ? actual.startsWith(value) : actual === value);
  });
}

const matchesAny = (candidate, selectors) =>
  selectors.split(",").some((selector) => matchesSimple(candidate, selector.trim()));

// A fake DOM element. React DOM keeps its fiber on each node that it renders
// or hydrates, under `__reactFiber$` and a random suffix.
function element(tag, { id = "", attributes = {}, hydrated = true, parent = null } = {}) {
  const node = {
    tagName: tag.toUpperCase(),
    id,
    closest: (selector) => {
      for (let current = node; current !== null; current = current.parent) {
        if (matchesAny(current, selector)) {
          return current;
        }
      }
      return null;
    },
  };
  Object.defineProperty(node, "attributes", { value: attributes, enumerable: false });
  Object.defineProperty(node, "parent", { value: parent, enumerable: false });
  if (hydrated) {
    node["__reactFiber$k3x9"] = {};
  }
  return node;
}

// A fake Playwright page over fake documents: each route has a list of body
// elements, and `hydrate(route)` gives the browser a number of polls before
// React claims every element. waitForFunction and evaluate run the page
// function against the document of the current route, as Chrome would.
function fakeDevPage(documents, { pollsUntilHydrated = 2, polls = Infinity } = {}) {
  const log = [];
  let current = null;
  let pollsLeft = 0;
  const document = () => ({
    body: {
      querySelectorAll: () => documents.get(current),
      querySelector: (selector) => documents.get(current).find((node) => matchesAny(node, selector)) ?? null,
    },
  });
  const run = (expression) => new Function("document", `return ${expression}`)(document());
  return {
    log,
    goto: async (url) => {
      current = new URL(url).pathname;
      pollsLeft = pollsUntilHydrated;
      log.push(`goto ${current}`);
    },
    waitForFunction: async (expression, _arg, options) => {
      for (let poll = 0; poll < polls; poll += 1) {
        if (pollsLeft === 0) {
          for (const node of documents.get(current)) {
            node["__reactFiber$k3x9"] ??= {};
          }
        } else {
          pollsLeft -= 1;
        }
        if (run(expression)) {
          log.push(`hydrated ${current}`);
          return true;
        }
      }
      const timeout = new Error(`page.waitForFunction: Timeout ${options.timeout}ms exceeded.`);
      timeout.name = "TimeoutError";
      throw timeout;
    },
    evaluate: async (pageFunction) => run(`(${pageFunction})()`),
  };
}

test("the dev key pass waits until React has hydrated each route before it moves on", { timeout: 5_000 }, async () => {
  // networkidle alone says nothing about hydration: on a slow host Chrome can
  // still hydrate when the pass loads the next route or closes the browser,
  // and the key warnings of that hydration would be lost (nxhx-s8y.1.52).
  const documents = new Map([
    ["/", [element("main", { hydrated: false }), element("ul", { hydrated: false })]],
    ["/journal/after-the-burn", [element("article", { hydrated: false })]],
  ]);
  const page = fakeDevPage(documents);
  await loadHydratedRoutes(page, 4100, [...documents.keys()], "blog dev");
  assert.deepEqual(page.log, [
    "goto /",
    "hydrated /",
    "goto /journal/after-the-burn",
    "hydrated /journal/after-the-burn",
  ]);
});

test("a route that React never hydrates fails at its deadline and names the elements", { timeout: 5_000 }, async () => {
  // Next's scripts and the <meta> tags that it streams for a notFound(), the
  // hosts of its dev overlay and route announcer, the text measurement span
  // of Recharts, and the screen-reader elements of dnd-kit are not React's,
  // so they never block the wait; every other element must be, a <meta> of
  // another kind too (nxhx-s8y.1.121). On this not-found page the hidden
  // streamed segment that React leaves when it renders a boundary in the
  // browser is skipped as well. The <template> placeholder of a streamed
  // Suspense boundary that never arrived is named (nxhx-s8y.1.117).
  const portal = element("nextjs-portal", { hydrated: false });
  const segment = element("div", { id: "S:1", hydrated: false });
  const documents = new Map([
    [
      "/",
      [
        element("main"),
        element("script", { hydrated: false }),
        portal,
        element("div", { hydrated: false, parent: portal }),
        element("next-route-announcer", { hydrated: false }),
        element("span", { id: "recharts_measurement_span", hydrated: false }),
        element("div", { id: "dnd-kit-description-1", hydrated: false }),
        element("div", { id: "dnd-kit-announcement-1", hydrated: false }),
        segment,
        element("template", { id: "P:2", hydrated: false, parent: segment }),
        element("meta", { hydrated: false, parent: segment }),
        element("meta", { attributes: { name: "robots", content: "noindex" }, hydrated: false }),
        element("meta", { attributes: { name: "next-error", content: "not-found" }, hydrated: false }),
        element("meta", { attributes: { name: "description", content: "Not Next's" }, hydrated: false }),
        element("section", { id: "bag", hydrated: false }),
        element("li", { hydrated: false }),
        element("template", { id: "B:0", hydrated: false }),
      ],
    ],
  ]);
  const page = fakeDevPage(documents, { polls: 3, pollsUntilHydrated: Infinity });
  const failure = await loadHydratedRoutes(page, 4100, ["/"], "commerce dev").then(
    () => assert.fail("a page that React never hydrates cannot pass"),
    (error) => error,
  );
  assert(failure instanceof ShowcaseFailure, String(failure));
  assert.equal(
    failure.message,
    "commerce dev /: React did not hydrate the page within 60 s; elements without React: meta, section#bag, li, template#B:0",
  );
  assert.equal(failure.cause.name, "TimeoutError");
});

test("a hidden streamed segment fails the wait on a page that Next does not mark as not found", { timeout: 5_000 }, async () => {
  // React also leaves the hidden `S:` segment when a server error makes it
  // render a boundary in the browser. Without the robots tag that Next
  // streams for a notFound(), the segment is named (nxhx-s8y.1.121). The
  // tag that Next streams for a redirect is still skipped.
  const segment = element("div", { id: "S:0", hydrated: false });
  const documents = new Map([
    [
      "/",
      [
        element("main"),
        element("meta", { id: "__next-page-redirect", attributes: { "http-equiv": "refresh" }, hydrated: false }),
        segment,
        element("template", { id: "P:1", hydrated: false, parent: segment }),
      ],
    ],
  ]);
  const page = fakeDevPage(documents, { polls: 3, pollsUntilHydrated: Infinity });
  const failure = await loadHydratedRoutes(page, 4100, ["/"], "todoapp-next dev").then(
    () => assert.fail("a boundary that fell back after a server error cannot pass"),
    (error) => error,
  );
  assert(failure instanceof ShowcaseFailure, String(failure));
  assert.equal(
    failure.message,
    "todoapp-next dev /: React did not hydrate the page within 60 s; elements without React: div#S:0, template#P:1",
  );
});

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

// `nextjshx dev` starts the shared Haxe compiler as its child. The dev pass
// sent SIGKILL to dev alone after 5 s, which left that compiler running for
// hours, also after passing runs (nxhx-s8y.1.130). A fake dev here starts a
// fake compiler and exits on SIGTERM without stopping it: the dev pass must
// stop the compiler too, when its body passes and when it fails.
const FAKE_DEV = `const { spawn } = require("node:child_process");
const path = require("node:path");
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "demo-haxe-server"], { stdio: "ignore" });
require("node:fs").writeFileSync(path.join(__dirname, "compiler.pid"), String(child.pid));
process.on("SIGTERM", () => process.exit(143));
console.log("▲ Next.js 0.0.0 (Turbopack)");
console.log("✓ Ready in 1ms");
setInterval(() => {}, 1000);
`;

async function assertProcessGone(pid, label) {
  const deadline = Date.now() + 5_000;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === "ESRCH") {
        return;
      }
      throw error;
    }
    if (Date.now() > deadline) {
      process.kill(pid, "SIGKILL");
      assert.fail(`${label} still runs after the dev pass`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function devPassWithFakeCompiler(body) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-dev-pass-"));
  const cli = path.join(directory, "fake-nextjshx.cjs");
  fs.writeFileSync(cli, FAKE_DEV);
  try {
    const outcome = await withDevServer({ name: "demo", directory }, "--turbopack", body, { cli }).then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    await assertProcessGone(Number(fs.readFileSync(path.join(directory, "compiler.pid"), "utf8")), "the fake Haxe compiler");
    return outcome;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test("a dev pass stops the compiler that dev started when its body passes", { skip: process.platform === "win32", timeout: 60_000 }, async () => {
  const outcome = await devPassWithFakeCompiler(async ({ read }) => {
    assert.match(read(), /Ready in/);
    return "passed";
  });
  assert.deepEqual(outcome, { value: "passed" });
});

test("a dev pass stops the compiler that dev started when its body fails", { skip: process.platform === "win32", timeout: 60_000 }, async () => {
  const failure = new Error("a route did not render");
  const outcome = await devPassWithFakeCompiler(async () => {
    throw failure;
  });
  assert.equal(outcome.error, failure);
});

// nxhx-s8y.1.134: each server is registered with the exit handler of
// process-tree.mjs when it starts, so a signal to the script stops it at any
// step, here while the smoke waits for `next start` to answer. A fake Next
// ignores SIGTERM and starts a child, as a Next worker; it writes both pids
// to its folder.
const FAKE_NEXT_START = `const { spawn } = require("node:child_process");
const worker = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "demo-next-worker"], { stdio: "ignore" });
require("node:fs").writeFileSync("pids", JSON.stringify({ next: process.pid, worker: worker.pid }));
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
`;

test("a signal to the showcase script while next start runs stops next start and its child", { skip: process.platform === "win32", timeout: 60_000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nextjshx-next-start-"));
  const nextBin = path.join(directory, "fake-next.cjs");
  fs.writeFileSync(nextBin, FAKE_NEXT_START);
  const pidFile = path.join(directory, "pids");
  let pids = null;
  try {
    const script = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { browserSmoke } from ${JSON.stringify(new URL("./showcases.mjs", import.meta.url).href)};
         await browserSmoke({ name: "demo", directory: ${JSON.stringify(directory)}, nextBin: ${JSON.stringify(nextBin)} });`,
      ],
      { stdio: "ignore" },
    );
    const exited = new Promise((resolve) => script.once("exit", (code, signal) => resolve({ code, signal })));
    const deadline = Date.now() + 30_000;
    while (!fs.existsSync(pidFile) || fs.readFileSync(pidFile, "utf8") === "") {
      assert(Date.now() < deadline, "the fake next start did not start");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    pids = JSON.parse(fs.readFileSync(pidFile, "utf8"));
    script.kill("SIGTERM");
    assert.deepEqual(await exited, { code: 143, signal: null });
    await assertProcessGone(pids.next, "the fake next start");
    await assertProcessGone(pids.worker, "the child of the fake next start");
  } finally {
    for (const pid of pids === null ? [] : [pids.next, pids.worker]) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
