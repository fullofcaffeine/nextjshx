// M01: the detail route segment is renamed to [todoId], but the page still reads `id`.
// Defect: the detail page of a seeded record does not show that record.
export default async function witness({ page, baseURL }) {
  await page.goto(`${baseURL}/todos/shape-first-release`, { waitUntil: "networkidle" });
  const heading = page.locator("#todo-detail-page:visible h2");
  const text = (await heading.count()) === 0 ? null : await heading.first().textContent();
  return { defect: text !== "Runtime state won the read", detail: `detail heading: ${text}` };
}
