// M18: the static stylesheet path is misspelled.
// Defect: a stylesheet of the page does not load.
export default async function witness({ page, baseURL }) {
  const failed = [];
  page.on("response", (response) => {
    const pathname = new URL(response.url()).pathname;
    if (response.status() >= 400 && pathname.endsWith(".css")) failed.push(`${response.status()} ${pathname}`);
  });
  await page.goto(baseURL, { waitUntil: "networkidle" });
  const unloaded = await page.evaluate(() =>
    [...document.querySelectorAll('link[rel="stylesheet"]')].filter((link) => link.sheet === null).map((link) => link.getAttribute("href")),
  );
  const broken = [...failed, ...unloaded];
  return { defect: broken.length > 0, detail: `stylesheets that did not load: ${broken.join(", ") || "none"}` };
}
