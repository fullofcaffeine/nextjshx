"use server";

import { updateTag } from "next/cache";
import { returnValidationErrors } from "next-safe-action";

import { actionClient } from "@/lib/safe-action";

import { TODOS_TAG } from "./queries";
import { createTodoInput, reorderTodosInput, todoIdInput } from "./schema";
import * as store from "./store";

// Every export here is a public endpoint that receives untrusted input. The demo has no users;
// a real app must authenticate and authorize the caller inside each action before mutating.

export const createTodo = actionClient
  .inputSchema(createTodoInput)
  .action(async ({ parsedInput: { mutationId, ...draft } }) =>
    applyOnce("create", mutationId, () => {
      const todo = store.createTodo(draft);
      return `Filed "${todo.title}" as ${todo.id}.`;
    }),
  );

export const toggleTodo = actionClient
  .inputSchema(todoIdInput)
  .action(async ({ parsedInput: { mutationId, id } }) =>
    applyOnce("toggle", mutationId, () => {
      if (!store.toggleTodo(id)) recordMissing(id);
      return "Status updated in the shared ledger.";
    }),
  );

export const removeTodo = actionClient
  .inputSchema(todoIdInput)
  .action(async ({ parsedInput: { mutationId, id } }) =>
    applyOnce("remove", mutationId, () => {
      if (!store.removeTodo(id)) recordMissing(id);
      return "Record removed from the shared ledger.";
    }),
  );

export const reorderTodos = actionClient
  .inputSchema(reorderTodosInput)
  .action(async ({ parsedInput: { mutationId, ids } }) =>
    applyOnce("reorder", mutationId, () => {
      if (!store.reorderTodos(ids)) {
        returnValidationErrors(reorderTodosInput, {
          _errors: ["The ledger changed before this order could be saved."],
          ids: { _errors: ["ordered ids must be an exact permutation of the current ledger"] },
        });
      }
      return "Ledger order committed.";
    }),
  );

/**
 * Runs a mutation at most once per mutation id, then expires the cached ledger so the action
 * response renders fresh data (read-your-own-writes).
 */
function applyOnce(operation: store.Operation, mutationId: string, mutate: () => string) {
  let message = "Already committed; refreshed from the shared ledger.";
  if (!store.wasApplied(operation, mutationId)) {
    message = mutate();
    store.rememberApplied(operation, mutationId);
  }
  updateTag(TODOS_TAG);
  return { message };
}

function recordMissing(id: string): never {
  returnValidationErrors(todoIdInput, {
    _errors: ["The record no longer exists."],
    id: { _errors: [`todo "${id}" was not found`] },
  });
}
