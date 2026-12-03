import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { setTimeout } from "node:timers/promises";
import { z } from "zod";

import { FailureDrill } from "@/components/failure-drill";
import { todoIdSchema } from "@/lib/todos/schema";
import { findTodo } from "@/lib/todos/store";

export const maxDuration = 5;

/** Optional artificial latency, so end-to-end tests can observe the streamed loading state. */
const detailDelayMs = z.coerce
  .number()
  .int()
  .min(0)
  .max(5_000)
  .default(0)
  .parse(process.env.FIELD_LEDGER_DETAIL_DELAY_MS);

async function loadTodo(params: PageProps<"/todos/[id]">["params"]) {
  await connection();
  const id = todoIdSchema.safeParse((await params).id);
  return id.success ? findTodo(id.data) : undefined;
}

export async function generateMetadata({ params }: PageProps<"/todos/[id]">): Promise<Metadata> {
  const todo = await loadTodo(params);
  return todo
    ? { title: `${todo.title} — Field Ledger`, description: todo.note }
    : { title: "Missing field note — Field Ledger" };
}

export default async function TodoPage({ params }: PageProps<"/todos/[id]">) {
  const todo = await loadTodo(params);
  await setTimeout(detailDelayMs);
  if (!todo) notFound();

  const status = todo.completed ? "Complete" : "Open";
  return (
    <main id="todo-detail-page" className="page detail">
      <article className="detail-copy">
        <p className="eyebrow">
          {todo.priority} / {status}
        </p>
        <h2>{todo.title}</h2>
        <p id="todo-detail-note" className="detail-note">
          {todo.note}
        </p>
        <FailureDrill recordTitle={todo.title} />
        <Link className="back-link" href="/">
          ← Return to the ledger
        </Link>
      </article>
      <dl className="fact-sheet">
        <div className="fact">
          <dt>Record</dt>
          <dd>{todo.id}</dd>
        </div>
        <div className="fact">
          <dt>Priority</dt>
          <dd>{todo.priority}</dd>
        </div>
        <div className="fact">
          <dt>Status</dt>
          <dd>{status}</dd>
        </div>
        <div className="fact">
          <dt>Runtime</dt>
          <dd>Node.js</dd>
        </div>
      </dl>
    </main>
  );
}
