// M06: a Server Component passes an inline function prop (formatTitle) to a Client Component.
// Defect: the drill renders the title through the passed function.
export default async function witness({ page, baseURL }) {
  await page.goto(`${baseURL}/todos/shape-first-release`, { waitUntil: "networkidle" });
  const drill = page.locator(".failure-proof");
  const text = (await drill.count()) === 0 ? "" : await drill.first().textContent();
  return { defect: text.includes("RUNTIME STATE WON THE READ"), detail: `drill text: ${text.trim().slice(0, 160)}` };
}
