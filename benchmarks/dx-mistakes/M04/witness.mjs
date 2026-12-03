// M04: a Client Component imports a helper that imports the file store.
// Defect: the create form renders the server-only cache tag, so the import reached the client.
export default async function witness({ page, baseURL }) {
  await page.goto(baseURL, { waitUntil: "networkidle" });
  const tag = await page.locator("#create-todo-status").getAttribute("data-cache-tag");
  return { defect: tag !== null, detail: `create status data-cache-tag: ${tag}` };
}
