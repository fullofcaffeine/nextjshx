package todoapp.routes;

import genes.js.Async.await;
import js.lib.Promise;
import nextjs.cache.CacheFunction;
import nextjs.codec.DecodeIssue;
import nextjs.codec.DecodeResult;
import nextjs.codec.RequestDecoder;
import nextjs.codec.ResponseJson;
import nextjs.raw.Cache;
import nextjs.raw.Headers;
import nextjs.raw.server.NextRequest;
import nextjs.raw.server.NextResponse.NextResponseBody;
import nextjs.route.NoParams;
import nextjs.route.RouteContext;
import todoapp.cache.CachedTodos;
import todoapp.cache.TodoCacheTag.current;
import todoapp.domain.Todo;
import todoapp.input.TodoInputCodecs.draftJson;
import todoapp.persistence.TodoStore.cacheScope;
import todoapp.persistence.TodoStore.create as createTodo;

typedef TodoRequestContext = {
	final source:String;
	final visitor:String;
}

typedef TodoListResponse = {
	final ok:Bool;
	final todos:Array<Todo>;
	final request:TodoRequestContext;
}

typedef TodoCreateResponse = {
	final ok:Bool;
	final todo:Null<Todo>;
	final issues:Array<DecodeIssue>;
	final request:TodoRequestContext;
}

/**
 * Typed public HTTP boundary for the same domain used by the Haxe UI.
 *
 * Request-only headers and cookies are read here, outside the reusable shared
 * cache. A production mutation must authenticate and authorize before storage.
 *
 * `@:next.route("api/todos")` owns `app/api/todos/route.ts` and checks the
 * Route Handler signatures. Next still supplies `NextRequest`, routing,
 * streaming, and deployment; this annotation only declares the convention
 * file and its typed Haxe implementation.
 */
@:next.route("api/todos")
class TodoApi {
	/**
	 * `@:next.GET` names the exact HTTP export expected by Next.
	 * `@:async` emits a native async function, and `await(...)` emits native
	 * JavaScript await—there is no Haxe scheduler or Promise wrapper.
	 */
	@:next.GET
	@:async
	public static function get(_request:NextRequest, _context:RouteContext<NoParams>):Promise<NextResponseBody<TodoListResponse>> {
		final requestContext = await(readRequestContext());
		final list = CacheFunction.ref(CachedTodos.list);
		final todos = await(list(cacheScope()));
		return ResponseJson.ok({ok: true, todos: todos, request: requestContext});
	}

	/**
	 * `@:next.POST` exposes this method as the route's POST handler. The
	 * annotation does not validate request data or authorize callers, so this
	 * body immediately decodes into a closed model before mutation.
	 */
	@:next.POST
	@:async
	public static function create(request:NextRequest, _context:RouteContext<NoParams>):Promise<NextResponseBody<TodoCreateResponse>> {
		final requestContext = await(readRequestContext());
		return switch await(RequestDecoder.json(request, draftJson)) {
			case Decoded(draft):
				final created = createTodo(draft.title, draft.note, draft.priority);
				Cache.revalidateTag(current(), {expire: 0});
				reply({
					ok: true,
					todo: created,
					issues: [],
					request: requestContext
				}, 201);
			case Rejected(issues):
				reply({
					ok: false,
					todo: null,
					issues: issues,
					request: requestContext
				}, 400);
		};
	}

	@:async
	static function readRequestContext():Promise<TodoRequestContext> {
		final requestHeaders = await(Headers.headers());
		final requestCookies = await(Headers.cookies());
		return {
			source: requestHeaders.get("x-field-ledger-client") ?? "unspecified",
			visitor: requestCookies.get("field-ledger-visitor").orNull()?.value ?? "anonymous"
		};
	}

	static function reply(body:TodoCreateResponse, status:Int):NextResponseBody<TodoCreateResponse> {
		return ResponseJson.withStatus(body, status);
	}
}
