import { revalidateTag } from "next/cache";
import { cookies, headers } from "next/headers";
import { NextResponse } from "next/server";

import { getTodos, TODOS_TAG } from "@/lib/todos/queries";
import { todoDraftSchema, type Todo } from "@/lib/todos/schema";
import { createTodo } from "@/lib/todos/store";

type RequestContext = { source: string; visitor: string };
type ApiIssue = { code: string; path: string; message: string };

type TodoListResponse = { ok: true; todos: Todo[]; request: RequestContext };
type TodoCreateResponse =
  | { ok: true; todo: Todo; issues: []; request: RequestContext }
  | { ok: false; todo: null; issues: ApiIssue[]; request: RequestContext };

export async function GET() {
  const request = await readRequestContext();
  return NextResponse.json<TodoListResponse>({ ok: true, todos: await getTodos(), request });
}

// Public, unauthenticated endpoint: a real app must authenticate and authorize before creating.
export async function POST(req: Request) {
  const request = await readRequestContext();

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    const issues = [
      { code: "invalid_json", path: "$", message: "request body must contain valid JSON" },
    ];
    return NextResponse.json<TodoCreateResponse>(
      { ok: false, todo: null, issues, request },
      { status: 400 },
    );
  }

  const draft = todoDraftSchema.safeParse(body);
  if (!draft.success) {
    const issues = draft.error.issues.map((issue) => ({
      code: issue.code,
      path: ["$", ...issue.path].join("."),
      message: issue.message,
    }));
    return NextResponse.json<TodoCreateResponse>(
      { ok: false, todo: null, issues, request },
      { status: 400 },
    );
  }

  const todo = createTodo(draft.data);
  // updateTag only exists in Server Actions; expire immediately so the next render reads the new todo.
  revalidateTag(TODOS_TAG, { expire: 0 });
  return NextResponse.json<TodoCreateResponse>(
    { ok: true, todo, issues: [], request },
    { status: 201 },
  );
}

/** Request-only headers and cookies stay outside the shared `getTodos` cache. */
async function readRequestContext(): Promise<RequestContext> {
  const [headerList, cookieStore] = await Promise.all([headers(), cookies()]);
  return {
    source: headerList.get("x-field-ledger-client") ?? "unspecified",
    visitor: cookieStore.get("field-ledger-visitor")?.value ?? "anonymous",
  };
}
