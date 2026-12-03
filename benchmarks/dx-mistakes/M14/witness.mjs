// M14: the persisted priority column is type-asserted, not parsed.
// Defect: a stored P7 row is accepted. A correct decoder rejects the file, so the API answers 500 and
// the server logs the decoder's error; those are allowed. The page is opened only when the row was
// accepted, so a crash while rendering P7 still counts as a runtime rejection.
export const state = `id\tcompleted\tpriority\ttitle\tnote
priority-seven\tfalse\tP7\tAn unknown priority\tThe decoder must reject this row.
`;
// Next logs the decoder's error, then a generic line with the same digest. The witness opens the page
// only after the row was accepted, so a render crash there still shows as an HTTP 500 for "/".
export const allowedErrors = [
  "Invalid todo persistence at line 2",
  "Invalid ledger file at line 2",
  "An error occurred in the Server Components render",
];

export default async function witness({ page, baseURL }) {
  const response = await fetch(`${baseURL}/api/todos`, { headers: { accept: "application/json" } });
  const body = await response.text();
  const accepted = response.status === 200 && body.includes("P7");
  if (accepted) await page.goto(baseURL, { waitUntil: "networkidle" });
  return { defect: accepted, detail: `GET /api/todos returned HTTP ${response.status}${accepted ? " with the P7 row" : ""}` };
}
