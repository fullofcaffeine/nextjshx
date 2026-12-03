import { z } from "zod";

/** Text the store can write verbatim into one TSV cell: non-empty, trimmed, and single-line. */
const cellText = (max: number) =>
  z
    .string()
    .max(max)
    .regex(
      /^\S(?:[^\t\n\r]*\S)?$/,
      `expected non-empty trimmed single-line text of at most ${max} characters`,
    );

export const priorities = ["P0", "P1", "P2"] as const;
export const prioritySchema = z.enum(priorities, "expected exactly P0, P1, or P2");
export type Priority = z.infer<typeof prioritySchema>;

export const todoIdSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "expected a lowercase URL-safe todo id");

export const todoSchema = z.object({
  id: todoIdSchema,
  completed: z.boolean(),
  priority: prioritySchema,
  title: cellText(120),
  note: cellText(240),
});
export type Todo = z.infer<typeof todoSchema>;

const { title, note, priority } = todoSchema.shape;
export const todoDraftSchema = z.strictObject({ title, note, priority });
export type TodoDraft = z.infer<typeof todoDraftSchema>;

/**
 * Client-generated idempotency key, so retrying an ambiguous request applies it at most once.
 * It is not an identity, capability, or CSRF defence.
 */
export const mutationIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9:_-]{1,128}$/, "expected a bounded mutation replay id");

/** Validates submitted FormData as a closed object: unknown fields and file values are rejected. */
const formDataSchema = <Shape extends z.ZodRawShape>(shape: Shape) =>
  z
    .instanceof(FormData)
    .transform((data): Record<string, unknown> => Object.fromEntries(data))
    .pipe(z.strictObject(shape));

export const createTodoInput = formDataSchema({
  mutationId: mutationIdSchema,
  title,
  note,
  priority,
});

export const todoIdInput = formDataSchema({ mutationId: mutationIdSchema, id: todoIdSchema });

export const reorderTodosInput = z.strictObject({
  mutationId: mutationIdSchema,
  ids: z
    .array(todoIdSchema)
    .min(1, "at least one ordered todo id is required")
    .refine((ids) => new Set(ids).size === ids.length, "todo ids must not repeat"),
});
