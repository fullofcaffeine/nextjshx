// M03: notFound() runs inside a try/catch that renders a fallback.
// Defect: an unknown record shows the fallback instead of the not-found view.
export const allowedResponses = ["404 /todos/not-seeded"];
export const allowedErrors = ["status of 404"];

export default async function witness({ page, baseURL }) {
  await page.goto(`${baseURL}/todos/not-seeded`, { waitUntil: "networkidle" });
  const notFound = await page.locator("#todo-not-found").count();
  return { defect: notFound === 0, detail: `#todo-not-found elements: ${notFound}` };
}
