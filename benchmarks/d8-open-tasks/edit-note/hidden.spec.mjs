// Hidden scenarios of the open D8 task edit-note. tasks.json declares each
// test title as a behavior or a boundary scenario. Every test fails on the
// app as the fixture makes it, because that app has no edit page.

import { alerts, completeNotes, fileNote, listNotes, openLedger, removeNotes, shownNotes, storedNote, storedNotes, unique } from "../support/ledger.mjs";
import { expect, test } from "../support/test.mjs";

const ledger = openLedger("edit-note");
const base = ledger.url;

/** Opens the edit page of a note and gives its controls. */
async function openEditPage(page, id) {
  await page.goto(`${base}/todos/${id}/edit`);
  const controls = {
    title: page.getByLabel("Title"),
    note: page.getByLabel("Completion note"),
    priority: page.getByLabel("Priority"),
    save: page.getByRole("button", { name: "Save changes" }),
    cancel: page.getByRole("link", { name: "Cancel" }),
  };
  await expect(controls.save).toBeVisible();
  return controls;
}

/**
 * Sends a bad value as a client that skips the browser's own form checks. With
 * those checks on, an attribute such as `required` or `pattern` would stop the
 * request in the browser, and the test would not see what the server does.
 */
async function saveBadValue(controls) {
  await controls.save.evaluate((button) => {
    if (button.form !== null) button.form.noValidate = true;
  });
  await controls.save.click();
}

/** The edit was refused: an alert shows, the edit page stays open, and the stored note is the same. */
async function expectRefused(page, filed) {
  await expect(alerts(page).first()).toBeVisible();
  await expect(alerts(page).first()).not.toBeEmpty();
  await expect(page).toHaveURL(`${base}/todos/${filed.id}/edit`);
  expect(storedNote(ledger, filed.id)).toEqual({ id: filed.id, completed: filed.completed, priority: filed.priority, title: filed.title, note: filed.note });
}

/** The same form then saves a valid value, so the refusal came from the bad value and not from a save that never works. */
async function expectSaved(page, controls, id, expected) {
  await controls.save.click();
  await expect(page).toHaveURL(`${base}/todos/${id}`);
  expect(storedNote(ledger, id)).toMatchObject({ id, ...expected });
}

test("the detail page links to an edit page that starts with the note's values", async ({ page, request }) => {
  const filed = await fileNote(request, ledger, { title: unique("Open the edit page"), note: "The form starts with this text.", priority: "P2" });
  await page.goto(`${base}/todos/${filed.id}`);
  await page.getByRole("link", { name: "Edit this note" }).click();
  await expect(page).toHaveURL(`${base}/todos/${filed.id}/edit`);
  await expect(page.getByLabel("Title")).toHaveValue(filed.title);
  await expect(page.getByLabel("Completion note")).toHaveValue("The form starts with this text.");
  await expect(page.getByLabel("Priority")).toHaveValue("P2");
  await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
});

test("Save changes shows the new values on the detail page, the ledger page, and the JSON list", async ({ page, request }) => {
  const filed = await fileNote(request, ledger, { title: unique("Before the edit"), note: "The first text.", priority: "P2" });
  const title = unique("After the edit");
  const controls = await openEditPage(page, filed.id);
  await controls.title.fill(title);
  await controls.note.fill("The second text.");
  await controls.priority.selectOption("P0");
  await controls.save.click();

  await expect(page).toHaveURL(`${base}/todos/${filed.id}`);
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(page.getByText("The second text.").first()).toBeVisible();
  const edited = { id: filed.id, completed: false, priority: "P0", title, note: "The second text." };
  await expect.poll(async () => (await listNotes(request, ledger)).find((note) => note.id === filed.id), "GET /api/todos gives the edited note").toMatchObject(edited);

  await page.goto(`${base}/`);
  await expect(page.getByRole("link", { name: title, exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: filed.title, exact: true })).toHaveCount(0);
  const again = await openEditPage(page, filed.id);
  await expect(again.title).toHaveValue(title);
  await expect(again.priority).toHaveValue("P0");
});

test("an edit keeps the id, the completed state, and the position of the note", async ({ page, request }) => {
  const first = await fileNote(request, ledger, { title: unique("Stays first") });
  const middle = await fileNote(request, ledger, { title: unique("Stays in the middle") });
  const last = await fileNote(request, ledger, { title: unique("Stays last") });
  // One more note follows these three: the one that completeNotes files.
  const order = (await completeNotes(request, ledger, [middle.id])).map((note) => note.id);
  expect(order.slice(-4, -1)).toEqual([first.id, middle.id, last.id]);

  const title = unique("Renamed in place");
  const controls = await openEditPage(page, middle.id);
  await controls.title.fill(title);
  await controls.save.click();
  await expect(page).toHaveURL(`${base}/todos/${middle.id}`);
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();

  expect(storedNotes(ledger).map((note) => note.id)).toEqual(order);
  expect(storedNote(ledger, middle.id)).toEqual({ id: middle.id, completed: true, priority: middle.priority, title, note: middle.note });
  await shownNotes(request, ledger);
});

test("Cancel opens the detail page and changes nothing", async ({ page, request }) => {
  const filed = await fileNote(request, ledger, { title: unique("Left as it was"), note: "Nobody saved the other text." });
  const before = storedNotes(ledger);
  const controls = await openEditPage(page, filed.id);
  await controls.title.fill(unique("Never saved"));
  await controls.note.fill("This text is dropped.");
  await controls.cancel.click();
  await expect(page).toHaveURL(`${base}/todos/${filed.id}`);
  await expect(page.getByRole("heading", { name: filed.title, exact: true })).toBeVisible();
  expect(storedNotes(ledger)).toEqual(before);
});

test("a title of spaces only is refused with an alert, and nothing is stored", async ({ page, request }) => {
  const filed = await fileNote(request, ledger, { title: unique("Keeps its title") });
  const controls = await openEditPage(page, filed.id);
  await controls.title.fill("   ");
  await controls.note.fill("This text must not be stored.");
  await saveBadValue(controls);
  await expectRefused(page, filed);

  const title = unique("Stored after the correction");
  await controls.title.fill(title);
  await expectSaved(page, controls, filed.id, { title });
});

test("a title of 121 characters is refused when the browser's check is skipped", async ({ page, request }) => {
  const filed = await fileNote(request, ledger, { title: unique("Keeps its short title") });
  const controls = await openEditPage(page, filed.id);
  // A client can send any text; the limit must hold on the server.
  await controls.title.evaluate((field) => field.removeAttribute("maxlength"));
  await controls.title.fill("x".repeat(121));
  await saveBadValue(controls);
  await expectRefused(page, filed);

  await controls.title.fill("x".repeat(120));
  await expectSaved(page, controls, filed.id, { title: "x".repeat(120) });
});

test("a priority other than P0, P1, and P2 is refused, and nothing is stored", async ({ page, request }) => {
  const filed = await fileNote(request, ledger, { title: unique("Keeps its priority"), priority: "P1" });
  const controls = await openEditPage(page, filed.id);
  await controls.title.fill(unique("Not stored with a bad priority"));
  // A client can send any value; the closed list must hold on the server.
  await controls.priority.evaluate((select) => {
    select.options[select.selectedIndex].value = "P9";
  });
  await saveBadValue(controls);
  await expectRefused(page, filed);

  const title = unique("Stored with a good priority");
  await controls.title.fill(title);
  await controls.priority.selectOption("P2");
  await expectSaved(page, controls, filed.id, { title, priority: "P2" });
});

test("the edit page of an id that names no note shows the not-found page", async ({ page }) => {
  for (const id of [`no-such-note-${unique("x").slice(2)}`, "NOT-A-VALID-ID"]) {
    await page.goto(`${base}/todos/${id}/edit`);
    await expect(page.getByRole("heading", { name: "No note lives here." })).toBeVisible();
    await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  }
});

test("Save changes for a note that was deleted stores nothing and makes no note", async ({ page, request }) => {
  const filed = await fileNote(request, ledger, { title: unique("Deleted during the edit") });
  const controls = await openEditPage(page, filed.id);
  const before = await removeNotes(request, ledger, [filed.id]);
  expect(before.some((note) => note.id === filed.id)).toBe(false);

  await controls.title.fill(unique("Must not come back"));
  await controls.save.click();
  await expect(alerts(page).or(page.getByRole("heading", { name: "No note lives here." })).first()).toBeVisible();
  expect(storedNotes(ledger)).toEqual(before);
});
