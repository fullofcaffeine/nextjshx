// M15: the create form's error class is misspelled (is-eror).
// Defect: a rejected create shows its status without the is-error class.
export default async function witness({ page, baseURL }) {
  await page.goto(baseURL, { waitUntil: "networkidle" });
  await page.locator("#todo-title").fill("   ");
  await page.locator("#todo-note").fill("This should remain outside the ledger.");
  await page.locator("#create-todo-form button[type=submit]").click();
  const status = page.locator('#create-todo-status[data-phase="rejected"]');
  await status.waitFor({ state: "visible", timeout: 30_000 });
  const className = (await status.getAttribute("class")) ?? "";
  return { defect: !/\bis-error\b/.test(className), detail: `create status class: ${className}` };
}
