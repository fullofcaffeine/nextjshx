// M12: the toggle Server Action passes the raw FormData id to the store without validation.
// Defect: a malformed id reaches the store, which reports a missing record instead of a rejected request.
export default async function witness({ page, baseURL }) {
  await page.goto(baseURL, { waitUntil: "networkidle" });
  const row = page.locator("#todo-list-page:visible .todo-row").filter({ hasText: "Runtime state won the read" });
  const complete = row.getByRole("button", { name: "Complete Runtime state won the read" });
  await complete
    .locator("xpath=ancestor::form[1]")
    .locator('input[name="id"]')
    .evaluate((input) => {
      input.value = "INVALID ID";
    });
  await complete.click();
  const status = row.locator('[data-phase="rejected"]');
  await status.waitFor({ state: "visible", timeout: 30_000 });
  const text = (await status.textContent()) ?? "";
  return { defect: !text.includes("The status request was rejected"), detail: `status: ${text.trim()}` };
}
