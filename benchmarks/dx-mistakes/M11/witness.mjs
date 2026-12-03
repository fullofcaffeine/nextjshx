// M11: the planning chart's XAxis gets type="numeric", outside Recharts' closed union.
// Defect: the x axis no longer draws numeric ticks.
export default async function witness({ page, baseURL }) {
  await page.goto(baseURL, { waitUntil: "networkidle" });
  // Recharts 3 draws tick labels in a separate layer, not inside the axis group.
  const ticks = page.locator(".planning-chart .recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value");
  await ticks
    .first()
    .waitFor({ state: "attached", timeout: 30_000 })
    .catch(() => {});
  const labels = (await ticks.allTextContents()).map((label) => label.trim());
  const numeric = labels.length > 0 && labels.every((label) => /^\d+$/.test(label));
  return { defect: !numeric, detail: `x-axis ticks: ${labels.join(", ") || "none"}` };
}
