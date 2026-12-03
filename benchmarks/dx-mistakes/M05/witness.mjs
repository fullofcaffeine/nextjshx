// M05: the client directive is removed from the failure drill, which uses state.
// Defect: the drill's button no longer reaches the route's error view.
export const allowedErrors = ["FIELD_LEDGER_RECOVERABLE_RENDER"];

export default async function witness({ page, baseURL }) {
  await page.goto(`${baseURL}/todos/shape-first-release`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Trigger recoverable fault" }).click();
  const reached = await page
    .locator("#todo-error")
    .waitFor({ state: "visible", timeout: 30_000 })
    .then(
      () => true,
      () => false,
    );
  return { defect: !reached, detail: reached ? "the drill reached the error view" : "the drill did not reach the error view" };
}
