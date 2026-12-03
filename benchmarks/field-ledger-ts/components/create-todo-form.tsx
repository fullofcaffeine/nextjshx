"use client";

import { useOptimisticAction } from "next-safe-action/hooks";

import { RetryButton } from "@/components/retry-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { describeMutation, retry, useOnline, withMutationId } from "@/lib/mutation-feedback";
import { createTodo } from "@/lib/todos/actions";
import { createTodoInput, type TodoDraft } from "@/lib/todos/schema";
import { cn } from "@/lib/utils";

export function CreateTodoForm() {
  const online = useOnline();
  const action = useOptimisticAction(createTodo, {
    currentState: null as TodoDraft | null,
    // Preview only drafts the server would accept.
    updateFn: (_, formData) => createTodoInput.safeParse(formData).data ?? null,
  });
  const feedback = describeMutation(action, {
    ready: "Intake desk ready.",
    rejected: "Review the marked intake fields.",
  });
  const draft = action.optimisticState;
  const locked = action.isPending || feedback.retryable;
  const invalid = (field: string) =>
    feedback.issues.some((issue) => issue.path === `form.${field}`);
  const failed = feedback.phase === "rejected" || feedback.phase === "transport-failure";

  let status = feedback.message;
  if (!online) status = "Offline. Reconnect to file or retry this note.";
  else if (action.isPending) status = "Filing an optimistic field note…";

  return (
    <Card className="intake-card">
      <CardHeader className="intake-heading">
        <div>
          <Badge variant="outline" className="intake-badge">
            New field note
          </Badge>
          <h2>File work while it is clear.</h2>
        </div>
        <p>
          Closed-schema FormData enters a validated Server Action; the refreshed ledger remains
          native Next.
        </p>
      </CardHeader>
      <CardContent className="intake-content">
        <div aria-busy={action.isPending}>
          <form
            id="create-todo-form"
            className="intake-form"
            action={(formData) => {
              if (!locked) action.execute(withMutationId(formData));
            }}
          >
            <div className="intake-field intake-title">
              <label htmlFor="todo-title">
                Title <span>120 max</span>
              </label>
              <Input
                id="todo-title"
                name="title"
                placeholder="e.g. Prove mutation refresh"
                autoComplete="off"
                maxLength={120}
                required
                disabled={locked}
                aria-invalid={invalid("title")}
                className="ledger-input"
              />
            </div>
            <div className="intake-field intake-note">
              <label htmlFor="todo-note">
                Completion note <span>240 max</span>
              </label>
              <Textarea
                id="todo-note"
                name="note"
                placeholder="What would make this record complete?"
                rows={4}
                maxLength={240}
                required
                disabled={locked}
                aria-invalid={invalid("note")}
                className="ledger-input ledger-textarea"
              />
            </div>
            <div className="intake-field intake-priority">
              <label htmlFor="todo-priority">Priority</label>
              <select
                id="todo-priority"
                name="priority"
                defaultValue="P1"
                disabled={locked}
                aria-invalid={invalid("priority")}
              >
                <option value="P0">P0 / critical</option>
                <option value="P1">P1 / important</option>
                <option value="P2">P2 / routine</option>
              </select>
            </div>
            <div className="intake-commit">
              <Button type="submit" disabled={locked} className="intake-submit">
                {action.isPending ? "Filing…" : "File the note"}
              </Button>
              <p
                id="create-todo-status"
                className={cn("mutation-status", failed && "is-error")}
                data-phase={feedback.phase}
                aria-live="polite"
              >
                {status}
              </p>
              <RetryButton
                hidden={!feedback.retryable}
                disabled={!online || action.isPending}
                onClick={() => retry(action)}
              />
            </div>
            <ul id="create-todo-issues" className="mutation-issues">
              {feedback.issues.map((issue) => (
                <li key={issue.path + issue.message} data-path={issue.path}>
                  <code>{issue.path}</code>
                  {issue.message}
                </li>
              ))}
            </ul>
          </form>
        </div>
        <div
          className="optimistic-draft"
          hidden={!draft}
          data-pending={action.isPending}
          aria-live="polite"
        >
          <div>
            <span>Pending receipt</span>
            <strong>{draft?.priority}</strong>
          </div>
          <h3>{draft?.title}</h3>
          <p>{draft?.note}</p>
        </div>
      </CardContent>
    </Card>
  );
}
