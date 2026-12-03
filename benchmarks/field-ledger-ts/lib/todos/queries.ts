import "server-only";

import { cacheLife, cacheTag } from "next/cache";

import { listTodos } from "./store";

/** Invalidated by every mutation: `updateTag` in Server Actions, `revalidateTag` in the Route Handler. */
export const TODOS_TAG = "todos";

export async function getTodos() {
  "use cache";
  cacheLife("hours");
  cacheTag(TODOS_TAG);
  return listTodos();
}
