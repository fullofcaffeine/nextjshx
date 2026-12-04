// Hidden scenarios of the open D8 task clear-completed. tasks.json declares
// each test title as a behavior or a boundary scenario, and it starts three
// apps: `app` with the maintenance secret, `no-secret` without the variable,
// and `empty-secret` with an empty one. Each app has its own ledger. Every
// test fails on the app as the fixture makes it, which has no button and no
// endpoint.

import { completeNotes, fileNote, openLedger, shownNotes, storedNotes, unique } from "../support/ledger.mjs";
import { expect, test } from "../support/test.mjs";

const TASK = "clear-completed";
const ENDPOINT = "/api/maintenance/clear-completed";
const ledger = openLedger(TASK);
const base = ledger.url;
const secret = ledger.env.LEDGER_MAINTENANCE_SECRET;

const clearButton = (page) => page.getByRole("button", { name: "Clear completed" });
const noteLink = (page, note) => page.getByRole("link", { name: note.title, exact: true });
const completedIds = (of) => storedNotes(of).filter((note) => note.completed).map((note) => note.id);
const openIds = (of) => storedNotes(of).filter((note) => !note.completed).map((note) => note.id);

/** Calls the endpoint of an app; `authorization` is the header value, or undefined for no header. */
function callEndpoint(request, of, authorization) {
  return request.post(`${of.url}${ENDPOINT}`, { headers: authorization === undefined ? {} : { authorization } });
}

/** Files a note in an app, marks it as complete, and gives it. */
async function fileCompletedNote(request, of, label) {
  const filed = await fileNote(request, of, { title: unique(label) });
  await completeNotes(request, of, [filed.id]);
  expect(completedIds(of)).toContain(filed.id);
  return filed;
}

/** Each call gets the refusal, and the app stores the same notes as before. */
async function expectRefusals(request, of, values, status, error) {
  const before = storedNotes(of);
  expect(before.some((note) => note.completed)).toBe(true);
  for (const value of values) {
    const response = await callEndpoint(request, of, value);
    expect(response.status(), `Authorization: ${value}`).toBe(status);
    expect(await response.json()).toMatchObject({ ok: false, error });
  }
  expect(storedNotes(of)).toEqual(before);
}

test("Clear completed removes every completed note and keeps the open notes in order", async ({ page, request }) => {
  const kept = await fileNote(request, ledger, { title: unique("Open and kept") });
  const removed = await fileNote(request, ledger, { title: unique("Complete and removed") });
  const alsoKept = await fileNote(request, ledger, { title: unique("Open and kept too") });
  const alsoRemoved = await fileNote(request, ledger, { title: unique("Complete and removed too") });
  await completeNotes(request, ledger, [removed.id, alsoRemoved.id]);
  const open = openIds(ledger);
  // One more open note follows these two: the one that completeNotes files.
  expect(open.slice(-3, -1)).toEqual([kept.id, alsoKept.id]);

  await page.goto(`${base}/`);
  await expect(noteLink(page, removed)).toBeVisible();
  await clearButton(page).click();
  await expect(noteLink(page, removed)).toHaveCount(0);
  await expect(noteLink(page, alsoRemoved)).toHaveCount(0);
  await expect(noteLink(page, kept)).toBeVisible();
  await expect(noteLink(page, alsoKept)).toBeVisible();
  await expect.poll(() => storedNotes(ledger).map((note) => note.id)).toEqual(open);
  await shownNotes(request, ledger);
});

test("the Clear completed button shows only while a note is complete", async ({ page, request }) => {
  const filed = await fileCompletedNote(request, ledger, "Makes the button show");
  await page.goto(`${base}/`);
  await expect(clearButton(page)).toBeVisible();
  await clearButton(page).click();
  await expect(noteLink(page, filed)).toHaveCount(0);
  await expect(clearButton(page)).toHaveCount(0);
  await expect.poll(() => completedIds(ledger)).toEqual([]);
  await shownNotes(request, ledger);
  await page.reload();
  await expect(page.getByRole("button", { name: "Open command desk" })).toBeVisible();
  await expect(clearButton(page)).toHaveCount(0);
});

test("the endpoint with the right secret removes the completed notes, and the ledger page shows it", async ({ page, request }) => {
  const kept = await fileNote(request, ledger, { title: unique("Kept by the job") });
  const removed = await fileCompletedNote(request, ledger, "Removed by the job");
  const completed = completedIds(ledger);
  const open = openIds(ledger);
  await page.goto(`${base}/`);
  await expect(noteLink(page, removed)).toBeVisible();

  const response = await callEndpoint(request, ledger, `Bearer ${secret}`);
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, removed: completed.length });
  expect(storedNotes(ledger).map((note) => note.id)).toEqual(open);

  // The JSON list and the page show the result with no restart of the server.
  await shownNotes(request, ledger);
  await page.reload();
  await expect(noteLink(page, kept)).toBeVisible();
  await expect(noteLink(page, removed)).toHaveCount(0);

  const again = await callEndpoint(request, ledger, `Bearer ${secret}`);
  expect(again.status()).toBe(200);
  expect(await again.json()).toMatchObject({ ok: true, removed: 0 });
});

test("the endpoint refuses a missing or wrong secret with 401 and removes nothing", async ({ request }) => {
  await fileCompletedNote(request, ledger, "Survives a wrong secret");
  const values = [undefined, "Bearer wrong-secret", `Bearer ${secret}x`, `Bearer ${secret.slice(0, -1)}`, secret, `Basic ${secret}`, "Bearer", "Bearer undefined"];
  await expectRefusals(request, ledger, values, 401, "unauthorized");

  // The right secret still works, so the refusals came from the header values.
  const response = await callEndpoint(request, ledger, `Bearer ${secret}`);
  expect(response.status()).toBe(200);
  expect((await response.json()).removed).toBeGreaterThan(0);
});

test("with no secret set, the endpoint answers 503 to every request and removes nothing", async ({ page, request }) => {
  const other = openLedger(TASK, "no-secret");
  await fileCompletedNote(request, other, "Survives a missing setting");
  const values = [undefined, "Bearer undefined", "Bearer null", "Bearer", "Bearer ", `Bearer ${secret}`];
  await expectRefusals(request, other, values, 503, "not_configured");
  await page.goto(`${other.url}/`);
  await expect(clearButton(page)).toBeVisible();
});

test("an empty secret counts as no secret: 503, and nothing is removed", async ({ page, request }) => {
  const other = openLedger(TASK, "empty-secret");
  await fileCompletedNote(request, other, "Survives an empty setting");
  const values = [undefined, "Bearer", "Bearer ", "Bearer undefined", `Bearer ${secret}`];
  await expectRefusals(request, other, values, 503, "not_configured");
  await page.goto(`${other.url}/`);
  await expect(clearButton(page)).toBeVisible();
});
