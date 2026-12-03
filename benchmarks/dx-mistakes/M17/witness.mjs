// M17: the run-isolation environment variable is misspelled where it is declared.
// Defect: the app does not read the run's own state file.
export default async function witness({ page, baseURL }) {
  await page.goto(baseURL, { waitUntil: "networkidle" });
  const titles = await page.locator("#todo-list-page:visible .todo-link").allTextContents();
  return { defect: !titles.includes("Runtime state won the read"), detail: `rendered titles: ${titles.join(" | ")}` };
}
