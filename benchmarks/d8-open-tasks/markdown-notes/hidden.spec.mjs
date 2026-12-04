// Hidden scenarios of the open D8 task markdown-notes. tasks.json declares
// each test title as a behavior or a boundary scenario. Every test fails on
// the app as the fixture makes it, which shows the note text as typed: each
// test needs at least one element that only Markdown makes.

import { fileNote, openLedger, unique } from "../support/ledger.mjs";
import { expect, test } from "../support/test.mjs";

const ledger = openLedger("markdown-notes");

/** Files a note with the given text, opens its detail page, and gives the element that holds the text. */
async function openNote(page, request, label, text) {
  const filed = await fileNote(request, ledger, { title: unique(label), note: text });
  await page.goto(`${ledger.url}/todos/${filed.id}`);
  const note = page.locator("#todo-detail-note");
  await expect(note).toBeVisible();
  return note;
}

test("strong emphasis, emphasis, and a code span in a note are elements", async ({ page, request }) => {
  const note = await openNote(page, request, "Inline Markdown", "Ship **v2** with *care* and run `npm test` first.");
  await expect(note.locator("strong")).toHaveText("v2");
  await expect(note.locator("em")).toHaveText("care");
  await expect(note.locator("code")).toHaveText("npm test");
  await expect(note).toHaveText("Ship v2 with care and run npm test first.");
});

test("a Markdown link in a note is a link to its URL", async ({ page, request }) => {
  const note = await openNote(page, request, "Markdown link", "Read [the release guide](https://example.com/guide?step=2) and write to [the desk](mailto:desk@example.com).");
  await expect(note.getByRole("link", { name: "the release guide" })).toHaveAttribute("href", "https://example.com/guide?step=2");
  await expect(note.getByRole("link", { name: "the desk" })).toHaveAttribute("href", "mailto:desk@example.com");
  await expect(note).toHaveText("Read the release guide and write to the desk.");
});

test("a backslash escape and a code span keep their text as typed", async ({ page, request }) => {
  const note = await openNote(page, request, "Escapes", "Keep \\*stars\\* and `**raw** <b> & more` as typed, with _one_ emphasis.");
  await expect(note.locator("em")).toHaveText("one");
  await expect(note.locator("code")).toHaveText("**raw** <b> & more");
  await expect(note.locator("strong, b")).toHaveCount(0);
  await expect(note).toHaveText("Keep *stars* and **raw** <b> & more as typed, with one emphasis.");
});

test("an HTML tag in a note makes no element and runs no script", async ({ page, request }) => {
  const text = '**Checked** <img src="x" onerror="window.d8Unsafe=1"> <b>bold</b> <script>window.d8Unsafe=2</script> <iframe src="about:blank"></iframe> <u>under</u>';
  const note = await openNote(page, request, "HTML in a note", text);
  await expect(note.locator("strong")).toHaveText("Checked");
  await expect(note.locator("img, b, script, iframe, u")).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(() => window.d8Unsafe)).toBeUndefined();
});

test("a link with a javascript:, vbscript:, or data: URL is text with no link", async ({ page, request }) => {
  const text = "**Checked** [one](javascript:window.d8Unsafe=1) [two](JaVaScRiPt:window.d8Unsafe=2) [three](data:text/html;base64,PHNjcmlwdD4=) [four](vbscript:d8Unsafe) [five](/todos/relative)";
  const note = await openNote(page, request, "Unsafe links", text);
  await expect(note.locator("strong")).toHaveText("Checked");
  await expect(note.locator("a[href]")).toHaveCount(0);
  await expect(note).toHaveText("Checked one two three four five");
  expect(await page.evaluate(() => window.d8Unsafe)).toBeUndefined();
});
