// M07: a Client Component reads navigator.onLine during render, not through useSyncExternalStore.
// Defect: the server HTML does not render the online intake status that the browser renders.
export default async function witness({ page, baseURL }) {
  const response = await fetch(baseURL, { headers: { accept: "text/html" } });
  const html = await response.text();
  if (!response.ok) throw new Error(`GET / returned HTTP ${response.status}`);
  await page.goto(baseURL, { waitUntil: "networkidle" });
  const online = html.includes("Intake desk ready.");
  return { defect: !online, detail: `server HTML ${online ? "renders" : "does not render"} the online intake status` };
}
