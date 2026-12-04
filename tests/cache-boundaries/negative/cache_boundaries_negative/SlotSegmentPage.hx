package cache_boundaries_negative;

import genes.js.Async.await;
import genes.react.Element;
import js.lib.Promise;
import nextjs.app.PageProps;
import nextjs.raw.Server;
import nextjs.route.SearchParams;

typedef SlotSegmentParams = {
	final id:String;
}

/** A URL segment inside a slot is its own segment; the slot holder's fallback is above it. */
@:next.loading("invalid-suspense-slot")
function render():Element {
	return <main>loading</main>;
}

@:next.page("invalid-suspense-slot/@panel/[id]")
class SlotSegmentPage {
	@:async
	public static function render(props:PageProps<SlotSegmentParams, SearchParams>):Promise<Element> {
		await(Server.connection());
		final params = await(props.params);
		return <main>{params.id}</main>;
	}
}
