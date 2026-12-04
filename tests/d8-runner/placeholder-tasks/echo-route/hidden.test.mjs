// Hidden scenarios of the placeholder task echo-route (not a D8 task).
// tasks.json declares each test name as a behavior or a boundary scenario.

import assert from "node:assert/strict";
import { test } from "node:test";

import { appUrl } from "../server.mjs";

test('GET /api/echo?text=hello answers 200 with {"text":"hello"}', async () => {
  const response = await fetch(`${appUrl()}/api/echo?text=hello`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: "hello" });
});

test("GET /api/echo without text answers 400", async () => {
  const response = await fetch(`${appUrl()}/api/echo`);
  assert.equal(response.status, 400);
});
