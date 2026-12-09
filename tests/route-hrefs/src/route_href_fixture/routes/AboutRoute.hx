package route_href_fixture.routes;

import nextjs.route.RouteHref;
import nextjs.route.RouteHrefWithQuery;
import nextjshx.route.RouteHrefMacro;
import nextjshx.route.RouteQueryMacro;
import route_href_fixture.routes.SparseRoute.SparseQuery;

@:ts.type("\"/about\"")
extern class AboutPattern {}

/** Generated-style companion for a static route. */
class AboutRoute {
	public static inline function href():RouteHref<AboutPattern> {
		return RouteHrefMacro.build("about");
	}

	/**
	 * SparseRoute also builds a query href for "about", in another module. Both
	 * share one marker type for the pathname, also when a Haxe compilation
	 * server types only one of the two modules again.
	 */
	public static inline function hrefWithQuery(query:SparseQuery):RouteHrefWithQuery<AboutPattern> {
		return RouteQueryMacro.build("about", query);
	}
}
