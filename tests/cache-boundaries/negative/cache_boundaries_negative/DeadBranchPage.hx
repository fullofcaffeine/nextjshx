package cache_boundaries_negative;

import genes.js.Async.await;
import genes.react.Element;
import js.lib.Promise;
import nextjs.app.PageProps;
import nextjs.raw.Server;
import nextjs.route.SearchParams;

typedef DeadBranchParams = {
	final id:String;
}

/**
 * The typed render calls `connection()` in an `if (false)` branch, so a fresh
 * build without a loading file reports it. The compiler steps after typing
 * remove the branch, so the typed code that a compilation server keeps has no
 * call. The harness writes a handwritten loading.tsx in this folder for the
 * first build through the server.
 */
@:next.page("kept-dead-branch/[id]")
class DeadBranchPage {
	static inline final WAIT_FOR_REQUEST = false;

	@:async
	public static function render(props:PageProps<DeadBranchParams, SearchParams>):Promise<Element> {
		if (WAIT_FOR_REQUEST) {
			await(Server.connection());
		}
		final params = await(props.params);
		return <main>{params.id}</main>;
	}
}
