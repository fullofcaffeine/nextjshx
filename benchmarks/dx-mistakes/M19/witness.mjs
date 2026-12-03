// M19: the rejection handler of the Server Action call is removed.
// Defect: a lost action response is not reported as a transport failure.
export const allowedResponses = ["503 /"];
export const allowedErrors = ["status of 503"];

export default async function witness({ page, baseURL }) {
  await page.goto(baseURL, { waitUntil: "networkidle" });
  let intercepted = false;
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (intercepted || request.method() !== "POST" || request.headers()["next-action"] === undefined) {
      await route.continue();
      return;
    }
    intercepted = true;
    await route.fulfill({ status: 503, contentType: "text/plain; charset=utf-8", body: "controlled transport failure" });
  });
  await page.locator("#todo-title").fill("Witness a lost connection");
  await page.locator("#todo-note").fill("The action response never arrives.");
  await page.locator("#create-todo-form button[type=submit]").click();
  const reported = await page
    .locator('#create-todo-status[data-phase="transport-failure"]')
    .waitFor({ state: "visible", timeout: 30_000 })
    .then(
      () => true,
      () => false,
    );
  return { defect: !reported, detail: reported ? "the lost response is a transport failure" : "the lost response is not reported" };
}
