package cache_boundaries_negative;

import genes.js.Async.await;
import genes.react.Element;
import js.lib.Promise;
import nextjs.app.PageProps;
import nextjs.raw.Server;
import nextjs.route.NoParams;
import nextjs.route.SearchParams;

/** A page directly in a slot folder is covered by the fallback of the folder that holds the slot. */
@:next.loading("accepted-suspense-slot")
function render():Element {
	return <main>loading</main>;
}

@:next.page("accepted-suspense-slot/@panel")
class SlotLoadingPage {
	@:async
	public static function render(_props:PageProps<NoParams, SearchParams>):Promise<Element> {
		await(Server.connection());
		return <aside>panel</aside>;
	}
}
