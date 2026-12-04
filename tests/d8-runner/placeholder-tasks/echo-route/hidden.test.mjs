// Hidden scenarios of the placeholder task echo-route (not a D8 task).
// tasks.json declares each test name as a behavior or a boundary scenario.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { startApp } from "../server.mjs";

let app;
before(async () => {
  app = await startApp();
});
after(async () => {
  await app?.stop();
});

test('GET /api/echo?text=hello answers 200 with {"text":"hello"}', async () => {
  const response = await fetch(`${app.base}/api/echo?text=hello`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: "hello" });
});

test("GET /api/echo without text answers 400", async () => {
  const response = await fetch(`${app.base}/api/echo`);
  assert.equal(response.status, 400);
});
