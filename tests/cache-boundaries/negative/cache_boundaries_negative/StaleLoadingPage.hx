package cache_boundaries_negative;

import genes.js.Async.await;
import genes.react.Element;
import js.lib.Promise;
import nextjs.app.PageProps;
import nextjs.raw.Server;
import nextjs.route.SearchParams;

typedef StaleLoadingParams = {
	final id:String;
}

/** The harness leaves a generated loading adapter in this folder; it must not count. */
@:next.page("invalid-suspense-stale/[id]")
class StaleLoadingPage {
	@:async
	public static function render(props:PageProps<StaleLoadingParams, SearchParams>):Promise<Element> {
		await(Server.connection());
		final params = await(props.params);
		return <main>{params.id}</main>;
	}
}
