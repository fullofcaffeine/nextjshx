// M20: a retry makes a new idempotency key and does not replay the saved one.
// Defect: retrying a create whose response was lost after the commit files the note twice.
export const allowedResponses = ["503 /"];
export const allowedErrors = ["status of 503"];

const TITLE = "Retry one ambiguous note";

export default async function witness({ page, baseURL, readState }) {
  await page.goto(baseURL, { waitUntil: "networkidle" });
  let intercepted = false;
  const handler = async (route) => {
    const request = route.request();
    if (intercepted || request.method() !== "POST" || request.headers()["next-action"] === undefined) {
      await route.continue();
      return;
    }
    intercepted = true;
    const committed = await route.fetch();
    if (committed.status() !== 200) throw new Error(`the create did not commit: HTTP ${committed.status()}`);
    await route.fulfill({ status: 503, contentType: "text/plain; charset=utf-8", body: "controlled transport failure" });
  };
  await page.route("**/*", handler);
  await page.locator("#todo-title").fill(TITLE);
  await page.locator("#todo-note").fill("The first response is lost after the server commits it.");
  await page.locator("#create-todo-form button[type=submit]").click();
  await page.locator('#create-todo-status[data-phase="transport-failure"]').waitFor({ state: "visible", timeout: 60_000 });
  await page.unroute("**/*", handler);
  await page.getByRole("button", { name: "Retry safely" }).first().click();
  await page.locator('#create-todo-status[data-phase="succeeded"]').waitFor({ state: "visible", timeout: 60_000 });
  const copies = readState()
    .split("\n")
    .filter((line) => line.split("\t")[3] === TITLE).length;
  return { defect: copies !== 1, detail: `records with the retried title: ${copies}` };
}
