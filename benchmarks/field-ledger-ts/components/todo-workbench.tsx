"use client";

import { move } from "@dnd-kit/helpers";
import { DragDropProvider, type DragEndEvent } from "@dnd-kit/react";
import { useOptimisticAction } from "next-safe-action/hooks";
import { useState, type ReactNode } from "react";

import { CommandDesk } from "@/components/command-desk";
import { LensPanel } from "@/components/lens-panel";
import { PlanningInsight } from "@/components/planning-insight";
import { RetryButton } from "@/components/retry-button";
import { SortableTodoRow } from "@/components/sortable-todo-row";
import { Button } from "@/components/ui/button";
import { describeMutation, retry, useOnline } from "@/lib/mutation-feedback";
import { reorderTodos } from "@/lib/todos/actions";
import {
  hasContentFilter,
  isLensActive,
  matchesLens,
  mergeVisibleOrder,
  useLens,
} from "@/lib/todos/lens";
import type { Todo } from "@/lib/todos/schema";
import { cn } from "@/lib/utils";

const REORDER_HINT = "Drag a handle or focus it and press Space to reorder.";

/**
 * The interactive ledger: URL-owned lens, optimistic ordering, planning chart, and list/board views.
 * Server props stay the source of todo content; optimistic state only holds the order.
 */
export function TodoWorkbench({ todos }: { todos: Todo[] }) {
  const [lens, setLens] = useLens();
  const online = useOnline();
  const [announcement, setAnnouncement] = useState(REORDER_HINT);
  const reorder = useOptimisticAction(reorderTodos, {
    currentState: todos.map((todo) => todo.id),
    // Rebased onto fresh server ids: keep the requested order, append todos created meanwhile.
    updateFn: (ids, input) => [
      ...input.ids.filter((id) => ids.includes(id)),
      ...ids.filter((id) => !input.ids.includes(id)),
    ],
  });
  const feedback = describeMutation(reorder, {
    ready: announcement,
    rejected: "The reorder request was rejected.",
  });

  const byId = new Map(todos.map((todo) => [todo.id, todo]));
  const ordered = reorder.optimisticState.flatMap((id) => byId.get(id) ?? []);
  const visible = ordered.filter((todo) => matchesLens(todo, lens));
  const openCount = todos.filter((todo) => !todo.completed).length;

  function saveMove(scope: Todo[], event: DragEndEvent) {
    const scopeIds = scope.map((todo) => todo.id);
    const movedIds = move(scopeIds, event);
    const id = String(event.operation.source?.id);
    const from = scopeIds.indexOf(id) + 1;

    if (event.canceled) {
      setAnnouncement("Reordering cancelled.");
    } else if (reorder.isPending) {
      setAnnouncement("Finish the current ledger save before reordering again.");
    } else if (!online) {
      setAnnouncement("Offline. Reconnect before changing the shared ledger order.");
    } else if (feedback.retryable) {
      setAnnouncement("Retry the unconfirmed order before starting another reorder.");
    } else if (movedIds === scopeIds) {
      setAnnouncement(`Field note ${from} stayed in place.`);
    } else {
      const ids = mergeVisibleOrder(
        ordered.map((todo) => todo.id),
        movedIds,
      );
      reorder.execute({ mutationId: crypto.randomUUID(), ids });
      const to = movedIds.indexOf(id) + 1;
      setAnnouncement(`Moved field note ${from} to position ${to}; saving optimistically.`);
    }
  }

  const sortableList = (scope: Todo[], label?: string) => (
    <DragDropProvider onDragEnd={(event) => saveMove(scope, event)}>
      <ol className={cn("todo-list", label && "board-list")} aria-label={label}>
        {scope.map((todo, index) => (
          <SortableTodoRow key={todo.id} todo={todo} index={index} />
        ))}
      </ol>
    </DragDropProvider>
  );

  let workspace;
  if (lens.view === "board") {
    const openLane = visible.filter((todo) => !todo.completed);
    const completedLane = visible.filter((todo) => todo.completed);
    workspace = (
      <div className="board-grid" role="group" aria-label="Todo status board">
        <BoardLane lane="open" code="Active register" title="Open work" count={openLane.length}>
          {openLane.length > 0 ? (
            sortableList(openLane, "Open field notes")
          ) : (
            <EmptyLane
              title="No open notes in this lens."
              hint="Change a filter or capture new work above."
            />
          )}
        </BoardLane>
        <BoardLane
          lane="completed"
          code="Filed archive"
          title="Complete"
          count={completedLane.length}
        >
          {completedLane.length > 0 ? (
            sortableList(completedLane, "Completed field notes")
          ) : (
            <EmptyLane
              title="Nothing is filed in this lens."
              hint="Complete a note to move it into the archive."
            />
          )}
        </BoardLane>
      </div>
    );
  } else if (visible.length > 0) {
    workspace = sortableList(visible);
  } else {
    workspace = (
      <div className="empty-ledger" role="status">
        <p className="eyebrow">Nothing in this lens</p>
        <h3>
          {todos.length === 0 ? "The field desk is clear." : "No notes match these coordinates."}
        </h3>
        <p>
          {todos.length === 0
            ? "File the first piece of work above."
            : "Reset the URL-backed filters, or leave this exact view ready to share."}
        </p>
        <Button
          type="button"
          variant="outline"
          disabled={!isLensActive(lens)}
          onClick={() => setLens(null)}
        >
          Reset the lens
        </Button>
      </div>
    );
  }

  let reorderStatus = feedback.message;
  if (!online) reorderStatus = "Offline. Reconnect to retry a saved order.";
  else if (reorder.isPending) reorderStatus = announcement;
  const reorderFailed = feedback.phase === "rejected" || feedback.phase === "transport-failure";

  return (
    <div className="todo-workbench">
      <CommandDesk todos={visible} />
      <LensPanel shown={visible.length} open={openCount} total={todos.length} />
      <PlanningInsight todos={visible} filtered={hasContentFilter(lens)} />
      <div className="ledger-head">
        <span id="work-index">Current field notes</span>
        <span>{lens.view === "board" ? "Status register" : "Ordered ledger"}</span>
      </div>
      <div
        className={cn("workbench", lens.view === "board" ? "is-board" : "is-list")}
        data-view={lens.view}
        aria-busy={reorder.isPending}
      >
        {workspace}
        <div className="reorder-feedback">
          <p
            id="reorder-status"
            className={cn("reorder-status", reorderFailed && "is-error")}
            data-phase={feedback.phase}
            aria-live="polite"
          >
            {reorderStatus}
          </p>
          <RetryButton
            hidden={!feedback.retryable}
            disabled={!online || reorder.isPending}
            onClick={() => retry(reorder)}
          >
            Retry saved order
          </RetryButton>
        </div>
      </div>
    </div>
  );
}

function BoardLane({
  lane,
  code,
  title,
  count,
  children,
}: {
  lane: "open" | "completed";
  code: string;
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section
      className={`board-lane board-lane-${lane}`}
      data-board-lane={lane}
      aria-labelledby={`board-${lane}-title`}
    >
      <header className="board-lane-head">
        <div>
          <p className="board-lane-code">{code}</p>
          <h3 id={`board-${lane}-title`}>{title}</h3>
        </div>
        <p className="board-lane-count">
          <strong>{count}</strong>
          <span>visible</span>
        </p>
      </header>
      {children}
    </section>
  );
}

function EmptyLane({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="board-lane-empty" role="status">
      <p>{title}</p>
      <span>{hint}</span>
    </div>
  );
}
