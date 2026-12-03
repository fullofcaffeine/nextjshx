"use client";

import { useSortable } from "@dnd-kit/react/sortable";
import Link from "next/link";

import { TodoRowActions } from "@/components/todo-row-actions";
import type { Todo } from "@/lib/todos/schema";
import { cn } from "@/lib/utils";

export function SortableTodoRow({ todo, index }: { todo: Todo; index: number }) {
  const { ref, handleRef, isDragging, isDropTarget } = useSortable({ id: todo.id, index });

  return (
    <li
      ref={ref}
      className={cn(
        "todo-row",
        todo.completed && "is-done",
        isDragging ? "is-dragging" : isDropTarget && "is-drop-target",
      )}
    >
      <button
        ref={handleRef}
        type="button"
        className="drag-handle"
        aria-label={`Reorder ${todo.title}`}
      >
        <span aria-hidden="true">↕</span>
      </button>
      <span className="sequence">{String(index + 1).padStart(2, "0")}</span>
      <div>
        <Link className="todo-link" href={`/todos/${todo.id}`} prefetch={false}>
          {todo.title}
        </Link>
        <p className="todo-note">{todo.note}</p>
      </div>
      <span className="stamp" aria-label={todo.completed ? "Complete" : "Open"}>
        {todo.priority}
      </span>
      <TodoRowActions id={todo.id} completed={todo.completed} title={todo.title} />
    </li>
  );
}
