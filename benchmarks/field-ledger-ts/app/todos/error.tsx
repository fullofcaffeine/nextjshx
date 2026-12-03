"use client";

import { Button } from "@/components/ui/button";

export default function TodoError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <main id="todo-error" className="state-page error-state">
      <p className="state-code">Route fault / contained</p>
      <h2>The ledger held its place.</h2>
      <p id="todo-error-message" role="alert">
        The record view stopped safely: {error instanceof Error ? error.message : String(error)}
      </p>
      <Button type="button" variant="outline" className="error-reset" onClick={() => retry()}>
        Retry this field note
      </Button>
    </main>
  );
}
