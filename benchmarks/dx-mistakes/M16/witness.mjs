// M16: the 720px rule no longer collapses the discovery grid to one column.
// Defect: at 390px the discovery grid still has more than one column.
export const viewport = { width: 390, height: 844 };

export default async function witness({ page, baseURL }) {
  await page.goto(baseURL, { waitUntil: "networkidle" });
  const columns = await page
    .locator(".discovery-grid")
    .first()
    .evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(" ").filter((track) => track !== "").length);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  return { defect: columns > 1, detail: `discovery grid columns at 390px: ${columns}; horizontal overflow: ${overflow}px` };
}
