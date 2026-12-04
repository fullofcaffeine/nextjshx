// Hidden scenarios of the placeholder task health-route (not a D8 task).
// tasks.json declares each test name as a behavior or a boundary scenario.

import assert from "node:assert/strict";
import { test } from "node:test";

import { appUrl } from "../server.mjs";

test('GET /api/health answers 200 with {"status":"ok"}', async () => {
  const response = await fetch(`${appUrl()}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("POST /api/health is refused with 405", async () => {
  const response = await fetch(`${appUrl()}/api/health`, { method: "POST" });
  assert.equal(response.status, 405);
});
