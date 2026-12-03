import type { Metadata } from "next";
import { connection } from "next/server";
import { NuqsAdapter } from "nuqs/adapters/next/app";
import { Suspense } from "react";

import { CreateTodoForm } from "@/components/create-todo-form";
import { TodoWorkbench } from "@/components/todo-workbench";
import { getTodos } from "@/lib/todos/queries";

export const metadata: Metadata = {
  title: "Open work — Field Ledger",
  description: "Deterministic server-rendered work, linked through typed routes.",
};

export const maxDuration = 5;

export default function LedgerPage() {
  return (
    <Suspense
      name="field-ledger-list"
      fallback={
        <main id="todo-list-loading" className="state-page" aria-busy aria-live="polite">
          <p className="state-code">Opening the shared ledger</p>
          <div className="loading-rule" />
        </main>
      }
    >
      <Ledger />
    </Suspense>
  );
}

async function Ledger() {
  // The ledger file changes at runtime, so keep it out of the build-time static shell.
  await connection();
  const todos = await getTodos();

  return (
    <main id="todo-list-page" className="page">
      <section className="hero" aria-labelledby="ledger-title">
        <div>
          <p className="eyebrow">Production evidence / 001</p>
          <h1 id="ledger-title">Work worth shipping.</h1>
        </div>
        <p className="lede">
          A small, durable ledger proving TypeScript Server Components, deterministic file
          persistence, typed routes, and native Next metadata in one vertical slice.
        </p>
      </section>
      <section className="intake-section" aria-label="Create a field note">
        <CreateTodoForm />
      </section>
      <section aria-label="Explore current field notes">
        <NuqsAdapter defaultOptions={{ history: "push" }}>
          <TodoWorkbench todos={todos} />
        </NuqsAdapter>
      </section>
    </main>
  );
}
