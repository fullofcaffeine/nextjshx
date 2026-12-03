import Link from "next/link";

export default function TodoNotFound() {
  return (
    <main id="todo-not-found" className="state-page">
      <p className="state-code">404 / unfiled</p>
      <h2>No note lives here.</h2>
      <p>
        The requested record is absent from the deterministic ledger. Next.js still owns routing,
        streaming status, and search-index behavior.
      </p>
      <Link className="back-link" href="/">
        ← Review active field notes
      </Link>
    </main>
  );
}
