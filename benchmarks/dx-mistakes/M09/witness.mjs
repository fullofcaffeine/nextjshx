// M09: a value that a callback or effect uses is missing from its dependency list.
// The two sides have different injection sites (see meta.json), so the defect checks differ.
export default async function witness({ page, baseURL, side }) {
  await page.goto(baseURL, { waitUntil: "networkidle" });
  if (side === "ts") {
    // The cmd-K listener keeps the `open` value of its first render, so a second cmd-K cannot close the desk.
    const dialog = page.getByRole("dialog", { name: "Field Ledger command desk" });
    await page.keyboard.press("ControlOrMeta+K");
    await dialog.waitFor({ state: "visible" });
    await page.keyboard.press("ControlOrMeta+K");
    const closed = await dialog.waitFor({ state: "hidden", timeout: 15_000 }).then(
      () => true,
      () => false,
    );
    return { defect: !closed, detail: closed ? "a second cmd-K closes the desk" : "a second cmd-K leaves the desk open" };
  }
  // Field Ledger: `retry` omits `state.retryable`. Its `optimistic` dependency is a new function on
  // every render, so the callback is rebuilt on every render and no runtime scenario sees a stale value.
  return { defect: false, detail: "no runtime scenario can observe the missing dependency in Field Ledger" };
}
