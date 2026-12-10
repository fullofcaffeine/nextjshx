package route_href_fixture.routes;

import nextjs.route.RouteHandlerHref;
import nextjshx.route.RouteHrefMacro;
import route_href_fixture.routes.TodoRoute.TodoParams;

@:ts.type("`/api/todos/$${string}`")
extern class TodoApiPattern {}

/** Generated-style Route Handler companion: the same segment rule, without page-link identity. */
class TodoApiRoute {
	public static inline function href(params:TodoParams):RouteHandlerHref<TodoApiPattern> {
		return RouteHrefMacro.buildHandler("api/todos/[id]", params);
	}

	public static extern inline function hrefOrNull(params:TodoParams):Null<RouteHandlerHref<TodoApiPattern>> {
		return RouteHrefMacro.buildHandlerOrNull("api/todos/[id]", params);
	}
}
