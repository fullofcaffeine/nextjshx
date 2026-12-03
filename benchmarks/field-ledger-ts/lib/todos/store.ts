import "server-only";

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

import { mutationIdSchema, todoSchema, type Todo, type TodoDraft } from "./schema";

/**
 * A deterministic TSV file store for the demo, not a production database.
 *
 * Every call re-reads the file so independent Next.js workers see the same bytes, and writes
 * replace it atomically. The API is synchronous on purpose: each read-modify-write runs to
 * completion without interleaving with another request in the same process.
 */
const DATA_DIR = process.env.FIELD_LEDGER_DATA_DIR || path.join(process.cwd(), ".data");
const STATE_FILE = path.join(DATA_DIR, "todoapp-state.tsv");
const RECEIPTS_FILE = path.join(DATA_DIR, "todoapp-mutations.tsv");
const SEED_FILE = path.join(process.cwd(), "data/seed.tsv");

const STATE_HEADER = "id\tcompleted\tpriority\ttitle\tnote";
const RECEIPTS_HEADER = "operation\tmutation_id";

const operations = ["create", "toggle", "remove", "reorder"] as const;
export type Operation = (typeof operations)[number];

const recordSchema = z
  .tuple([
    todoSchema.shape.id,
    z.stringbool({ truthy: ["true"], falsy: ["false"], case: "sensitive" }),
    todoSchema.shape.priority,
    todoSchema.shape.title,
    todoSchema.shape.note,
  ])
  .transform(([id, completed, priority, title, note]): Todo => ({
    id,
    completed,
    priority,
    title,
    note,
  }));

const receiptSchema = z.tuple([z.enum(operations), mutationIdSchema]);

export function listTodos(): Todo[] {
  const source = readFileSync(existsSync(STATE_FILE) ? STATE_FILE : SEED_FILE, "utf8");
  const todos = parseTable(source, STATE_HEADER, recordSchema);
  if (new Set(todos.map((todo) => todo.id)).size !== todos.length) {
    throw new Error("Invalid todo state: ids must be unique.");
  }
  return todos;
}

export function findTodo(id: string): Todo | undefined {
  return listTodos().find((todo) => todo.id === id);
}

export function createTodo(draft: TodoDraft): Todo {
  const todos = listTodos();
  const todo = todoSchema.parse({ ...draft, id: nextId(draft.title, todos), completed: false });
  writeTodos([...todos, todo]);
  return todo;
}

/** Returns false when the todo does not exist. */
export function toggleTodo(id: string): boolean {
  const todos = listTodos();
  if (!todos.some((todo) => todo.id === id)) return false;
  writeTodos(
    todos.map((todo) => (todo.id === id ? { ...todo, completed: !todo.completed } : todo)),
  );
  return true;
}

/** Returns false when the todo does not exist. */
export function removeTodo(id: string): boolean {
  const todos = listTodos();
  const kept = todos.filter((todo) => todo.id !== id);
  if (kept.length === todos.length) return false;
  writeTodos(kept);
  return true;
}

/** Saves a new order only when `ids` is an exact permutation of the current todos. */
export function reorderTodos(ids: string[]): boolean {
  const byId = new Map(listTodos().map((todo) => [todo.id, todo]));
  const ordered = ids.flatMap((id) => byId.get(id) ?? []);
  const isPermutation =
    ids.length === byId.size && new Set(ids).size === ids.length && ordered.length === ids.length;
  if (!isPermutation) return false;
  writeTodos(ordered);
  return true;
}

/**
 * Replay receipts, written after the data change they describe. A production database must commit
 * the change and an actor-scoped idempotency key in one transaction instead.
 */
export function wasApplied(operation: Operation, mutationId: string): boolean {
  return readReceipts().some(([op, id]) => op === operation && id === mutationId);
}

export function rememberApplied(operation: Operation, mutationId: string): void {
  const receipts = readReceipts();
  if (receipts.some(([op, id]) => op === operation && id === mutationId)) return;
  const rows = [...receipts, [operation, mutationId]].map((receipt) => receipt.join("\t"));
  writeAtomically(RECEIPTS_FILE, [RECEIPTS_HEADER, ...rows]);
}

function readReceipts() {
  if (!existsSync(RECEIPTS_FILE)) return [];
  const receipts = parseTable(readFileSync(RECEIPTS_FILE, "utf8"), RECEIPTS_HEADER, receiptSchema);
  if (new Set(receipts.map((receipt) => receipt.join("\t"))).size !== receipts.length) {
    throw new Error("Invalid mutation receipts: receipts must be unique.");
  }
  return receipts;
}

/** Parses a headed TSV table, failing as a whole (with the line number) rather than returning partial data. */
function parseTable<T>(source: string, header: string, row: z.ZodType<T, string[]>): T[] {
  const text = source.replaceAll("\r\n", "\n");
  if (text.includes("\r")) throw new Error("Invalid ledger file: use LF or CRLF line endings.");
  const [first, ...lines] = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  if (first !== header)
    throw new Error("Invalid ledger file at line 1: expected the version-1 header.");
  return lines.map((line, index) => {
    const parsed = row.safeParse(line.split("\t"));
    if (!parsed.success) {
      throw new Error(`Invalid ledger file at line ${index + 2}: ${z.prettifyError(parsed.error)}`);
    }
    return parsed.data;
  });
}

function writeTodos(todos: Todo[]) {
  const rows = todos.map(({ id, completed, priority, title, note }) =>
    [id, completed, priority, title, note].join("\t"),
  );
  writeAtomically(STATE_FILE, [STATE_HEADER, ...rows]);
}

let writeSequence = 0;

/** Writes through a temporary file and a rename, so readers never observe a partial file. */
function writeAtomically(file: string, lines: string[]) {
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${++writeSequence}.tmp`;
  writeFileSync(temporary, `${lines.join("\n")}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(temporary, file);
}

/** Derives a stable, unused slug from the title: identical input and state give identical ids. */
function nextId(title: string, todos: Todo[]): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 54)
      .replace(/-+$/, "") || "field-note";
  const taken = new Set(todos.map((todo) => todo.id));
  let candidate = slug;
  for (let suffix = 2; taken.has(candidate); suffix++) candidate = `${slug}-${suffix}`;
  return candidate;
}
