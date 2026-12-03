"use client";

import { useOptimisticAction } from "next-safe-action/hooks";

import { RetryButton } from "@/components/retry-button";
import { Button } from "@/components/ui/button";
import { describeMutation, retry, useOnline, withMutationId } from "@/lib/mutation-feedback";
import { removeTodo, toggleTodo } from "@/lib/todos/actions";
import type { Todo } from "@/lib/todos/schema";
import { cn } from "@/lib/utils";

/** Complete/reopen and delete controls for one row. Authorization belongs inside each action. */
export function TodoRowActions({ id, completed, title }: Pick<Todo, "id" | "completed" | "title">) {
  const online = useOnline();
  const toggle = useOptimisticAction(toggleTodo, {
    currentState: completed,
    updateFn: (done) => !done,
  });
  const remove = useOptimisticAction(removeTodo, {
    currentState: true,
    updateFn: () => false,
  });
  const toggleFeedback = describeMutation(toggle, {
    ready: "Status action ready.",
    rejected: "The status request was rejected.",
  });
  const removeFeedback = describeMutation(remove, {
    ready: "Removal action ready.",
    rejected: "The removal request was rejected.",
  });

  const pending = toggle.isPending || remove.isPending;
  const locked = pending || !online || toggleFeedback.retryable || removeFeedback.retryable;
  // Report the removal while it runs or after it settles; otherwise report the status toggle.
  const [shown, feedback] =
    remove.isPending || removeFeedback.phase !== "ready"
      ? [remove, removeFeedback]
      : [toggle, toggleFeedback];
  const failed = feedback.phase === "rejected" || feedback.phase === "transport-failure";

  let status = feedback.message;
  if (!online) status = "Offline. Reconnect before changing this note.";
  else if (pending) status = "Saving optimistic change…";

  return (
    <div
      className="row-actions"
      data-optimistic-completed={toggle.optimisticState}
      data-optimistic-visible={remove.optimisticState}
      aria-busy={pending}
    >
      <div className="row-action-buttons">
        <form
          className="row-action-form"
          action={(formData) => toggle.execute(withMutationId(formData))}
        >
          <input type="hidden" name="id" value={id} />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={locked}
            className="row-action toggle-action"
            aria-label={`${completed ? "Reopen" : "Complete"} ${title}`}
          >
            {toggle.isPending ? "Updating…" : toggle.optimisticState ? "Reopen" : "Complete"}
          </Button>
        </form>
        <form
          className="row-action-form"
          action={(formData) => remove.execute(withMutationId(formData))}
        >
          <input type="hidden" name="id" value={id} />
          <Button
            type="submit"
            variant="destructive"
            size="sm"
            disabled={locked}
            className="row-action remove-action"
            aria-label={`Delete ${title}`}
          >
            {remove.isPending ? "Removing…" : "Delete"}
          </Button>
        </form>
      </div>
      <div className="row-action-feedback">
        <p
          className={cn("row-action-status", failed && "is-error")}
          data-phase={feedback.phase}
          aria-live="polite"
        >
          {status}
        </p>
        <RetryButton
          hidden={!feedback.retryable}
          disabled={!online || pending}
          onClick={() => retry(shown)}
        />
      </div>
    </div>
  );
}
