package cache_boundaries_negative;

import genes.js.Async.await;
import genes.react.Element;
import js.lib.Promise;
import nextjs.app.PageProps;
import nextjs.raw.Server;
import nextjs.route.SearchParams;

typedef ClosureCallParams = {
	final id:String;
}

/**
 * The typed render calls `connection()` inside a closure, and the check does
 * not follow calls in nested functions, so a fresh build passes (Next dev
 * still reports this page). The compiler steps after typing put the body of
 * a closure that is called at once in its place, so the typed code that a
 * compilation server keeps has the call outside any function.
 */
@:next.page("kept-closure-call/[id]")
class ClosureCallPage {
	@:async
	public static function render(props:PageProps<ClosureCallParams, SearchParams>):Promise<Element> {
		final request = (() -> Server.connection())();
		final params = await(props.params);
		return <main>{params.id}</main>;
	}
}
