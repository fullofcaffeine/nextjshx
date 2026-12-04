package cache_boundaries_negative;

import genes.js.Async.await;
import genes.react.Element;
import js.lib.Promise;
import nextjs.app.PageProps;
import nextjs.app.SegmentConfig;
import nextjs.raw.Server;
import nextjs.route.SearchParams;

typedef InstantOptOutParams = {
	final id:String;
}

/** `instant: false` lets the page block; Next skips its navigation check for it. */
@:next.page("accepted-suspense-blocking/[id]")
class InstantOptOutPage {
	public static final segment = SegmentConfig.create({instant: false});

	@:async
	public static function render(props:PageProps<InstantOptOutParams, SearchParams>):Promise<Element> {
		await(Server.connection());
		final params = await(props.params);
		return <main>{params.id}</main>;
	}
}
