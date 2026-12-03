// Runs the shared Field Ledger journeys (tests/e2e/todoapp-next.spec.mjs) against this app.
// Build first (`npm run build`); each test starts its own `next start` on a free port.
import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "@playwright/test";

import shared from "../../playwright.config.mjs";

const app = path.dirname(fileURLToPath(import.meta.url));
process.env.FIELD_LEDGER_APP_DIR = app;

export default defineConfig({
  ...shared,
  testDir: path.join(app, "../../tests/e2e"),
  outputDir: path.join(app, ".e2e/playwright-results"),
  reporter: [["line"]],
});
