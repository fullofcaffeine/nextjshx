package cache_boundaries.app;

import genes.js.Async.await;
import genes.react.Element;
import js.lib.Promise;
import nextjs.app.PageProps;
import nextjs.app.SegmentConfig;
import nextjs.raw.Server;
import nextjs.route.NoParams;
import nextjs.route.SearchParams;

/**
 * A page that blocks on purpose. It waits for `connection()` outside every
 * Suspense boundary, and no loading file covers it. `instant: false` allows
 * that: NextJsHx skips NXHX-CACHE-SUSPENSE-0008 for the page, and `next build`
 * accepts the blocking route only because the adapter exports
 * `instant = false` (nxhx-s8y.1.51).
 */
@:next.page("blocking")
class BlockingPage {
	public static final segment = SegmentConfig.create({instant: false});

	@:async
	public static function render(_props:PageProps<NoParams, SearchParams>):Promise<Element> {
		await(Server.connection());
		return <main><h1 id="blocking-page">Blocking page</h1></main>;
	}
}
