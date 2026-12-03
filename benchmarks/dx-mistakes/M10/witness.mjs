// M10: a (text) => void setter is passed directly as the search box's onChange handler.
// Defect: typing in the search box does not keep the typed text.
export default async function witness({ page, baseURL }) {
  await page.goto(baseURL, { waitUntil: "networkidle" });
  const search = page.locator("#todo-search");
  await search.fill("production");
  await page.waitForTimeout(1_000);
  const value = await search.inputValue();
  return { defect: value !== "production", detail: `search box value: ${value}` };
}
