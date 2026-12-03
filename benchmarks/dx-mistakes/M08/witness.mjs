// M08: an early return for an empty ledger is placed before the Hook calls.
// Defect: with an empty ledger, the early return skips the discovery panel.
export const state = "id\tcompleted\tpriority\ttitle\tnote\n";

export default async function witness({ page, baseURL }) {
  await page.goto(baseURL, { waitUntil: "networkidle" });
  const search = await page.locator("#todo-search").count();
  return { defect: search === 0, detail: `search boxes with an empty ledger: ${search}` };
}
