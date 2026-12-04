package cache_boundaries_negative;

import genes.js.Async.await;
import genes.react.Element;
import js.lib.Promise;
import nextjs.app.PageProps;
import nextjs.raw.Server;
import nextjs.route.SearchParams;

typedef ParentLoadingParams = {
	final id:String;
}

/** The fallback covers a direct load of a note, not a navigation between notes. */
@:next.loading("invalid-suspense")
function render():Element {
	return <main>loading</main>;
}

@:next.page("invalid-suspense/[id]")
class ParentLoadingPage {
	@:async
	public static function render(props:PageProps<ParentLoadingParams, SearchParams>):Promise<Element> {
		await(Server.connection());
		final params = await(props.params);
		return <main>{params.id}</main>;
	}
}
