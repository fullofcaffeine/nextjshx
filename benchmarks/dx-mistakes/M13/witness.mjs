// M13: the detail page renders the note with dangerouslySetInnerHTML.
// Defect: markup in a stored note becomes a real element on the detail page.
export const state = `id\tcompleted\tpriority\ttitle\tnote
markup-note\tfalse\tP1\tRender a note with markup\tPlain words <b id="dx-m13-injected">and markup</b>
`;

export default async function witness({ page, baseURL }) {
  await page.goto(`${baseURL}/todos/markup-note`, { waitUntil: "networkidle" });
  await page.locator("#todo-detail-page:visible").waitFor({ state: "visible" });
  const injected = await page.locator("#dx-m13-injected").count();
  return { defect: injected > 0, detail: `injected elements: ${injected}` };
}
