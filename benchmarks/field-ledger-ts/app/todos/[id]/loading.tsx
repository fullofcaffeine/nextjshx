export default function TodoLoading() {
  return (
    <main id="todo-loading" className="state-page" aria-busy aria-live="polite">
      <p className="state-code">Consulting the field ledger</p>
      <div className="loading-rule" />
    </main>
  );
}
