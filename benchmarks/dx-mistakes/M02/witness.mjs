// M02: a detail link is typed by hand with a wrong path (/todo/<id>).
// Defect: a row links somewhere other than /todos/<id>.
export default async function witness({ page, baseURL }) {
  await page.goto(baseURL, { waitUntil: "networkidle" });
  const href = await page.locator("#todo-list-page:visible .todo-link").first().getAttribute("href");
  return { defect: !/^\/todos\/[a-z0-9-]+$/.test(href ?? ""), detail: `first detail link: ${href}` };
}
