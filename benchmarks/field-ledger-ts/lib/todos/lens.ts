import { parseAsString, parseAsStringLiteral, useQueryStates, type inferParserType } from "nuqs";

import { priorities, type Priority, type Todo } from "./schema";

/** URL search params for the discovery lens. Unknown values fall back to the defaults. */
export const lensParsers = {
  status: parseAsStringLiteral(["all", "open", "done"]).withDefault("all"),
  priority: parseAsStringLiteral(["all", ...priorities]).withDefault("all"),
  view: parseAsStringLiteral(["list", "board"]).withDefault("list"),
  search: parseAsString.withDefault(""),
};

export type Lens = inferParserType<typeof lensParsers>;

/** The URL is the single store for the lens; every component reads and writes it through this hook. */
export function useLens() {
  return useQueryStates(lensParsers);
}

/** Whether any part of the lens differs from its default; `setLens(null)` resets them all. */
export function isLensActive(lens: Lens) {
  return hasContentFilter(lens) || lens.view !== "list";
}

export function hasContentFilter({ status, priority, search }: Lens) {
  return status !== "all" || priority !== "all" || search.trim() !== "";
}

export function matchesLens(todo: Todo, { status, priority, search }: Lens) {
  const query = search.trim().toLowerCase();
  return (
    (status === "all" || todo.completed === (status === "done")) &&
    (priority === "all" || todo.priority === priority) &&
    (todo.title.toLowerCase().includes(query) || todo.note.toLowerCase().includes(query))
  );
}

/**
 * Applies a reorder of the visible todos to the full order: visible slots receive the moved ids
 * in their new order, and todos hidden by the lens keep their positions.
 */
export function mergeVisibleOrder(allIds: string[], movedVisibleIds: string[]) {
  const visible = new Set(movedVisibleIds);
  let slot = 0;
  return allIds.map((id) => (visible.has(id) ? movedVisibleIds[slot++] : id));
}

export type PlanningRow = { priority: Priority; open: number; filed: number };

/** One projection feeds the summary, the chart, and the table, so they cannot disagree. */
export function planningSnapshot(todos: Todo[]) {
  const rows: PlanningRow[] = priorities.map((priority) => {
    const matching = todos.filter((todo) => todo.priority === priority);
    const filed = matching.filter((todo) => todo.completed).length;
    return { priority, open: matching.length - filed, filed };
  });
  const filed = rows.reduce((sum, row) => sum + row.filed, 0);
  return {
    rows,
    total: todos.length,
    open: todos.length - filed,
    filed,
    percentComplete: todos.length === 0 ? 0 : Math.round((filed / todos.length) * 100),
    urgentOpen: rows[0].open, // P0
  };
}
