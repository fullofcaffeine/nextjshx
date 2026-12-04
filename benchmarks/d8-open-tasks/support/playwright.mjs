// The Playwright settings of every open D8 task (docs/dx-benchmark.md#task-sets).
//
// The D8 runner starts the built app before these tests and gives its URL in
// D8_BASE_URL and D8_APPS. A hidden test never starts the app. The tests use
// the grading browser, the one that the repository's playwright.config.mjs
// picks: NEXTJSHX_CHROME, or the first system Chrome or Chromium. Keep the
// list below equal to the list in that file; a test of the D8 runner compares
// the two choices.

import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { defineConfig } from "@playwright/test";

export function gradingBrowser() {
  const configured = process.env.NEXTJSHX_CHROME;
  if (configured !== undefined && !path.isAbsolute(configured)) {
    throw new Error("NEXTJSHX_CHROME must be an absolute browser executable path");
  }
  const executablePath = [
    configured,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].find((candidate) => candidate !== undefined && existsSync(candidate));
  if (executablePath === undefined) {
    throw new Error("no system Chrome/Chromium executable found; configure NEXTJSHX_CHROME");
  }
  return executablePath;
}

/**
 * The configuration of one task. `configUrl` is the `import.meta.url` of the
 * task's playwright.config.mjs, and the task's tests are in hidden.spec.mjs
 * next to it. One worker and one project, so each test gives one result, and
 * the runner matches it with a scenario of tasks.json by the test's title.
 */
export function hiddenConfig(configUrl) {
  return defineConfig({
    testDir: path.dirname(fileURLToPath(configUrl)),
    testMatch: "hidden.spec.mjs",
    fullyParallel: false,
    workers: 1,
    retries: 0,
    forbidOnly: true,
    timeout: 90_000,
    expect: { timeout: 10_000 },
    use: {
      headless: true,
      viewport: { width: 1440, height: 1000 },
      // A control that the app does not have fails its test soon, not at the test's time limit.
      actionTimeout: 15_000,
      navigationTimeout: 30_000,
      launchOptions: {
        executablePath: gradingBrowser(),
        args: ["--disable-dev-shm-usage", "--no-sandbox"],
      },
      trace: "off",
      screenshot: "off",
      video: "off",
    },
  });
}
