package cache_boundaries_negative;

import genes.js.Async.await;
import genes.react.Element;
import js.lib.Promise;
import nextjs.app.LayoutProps;
import nextjs.app.PageProps;
import nextjs.raw.Server;
import nextjs.raw.react.Suspense;
import nextjs.raw.react.Suspense.SuspenseProps;
import nextjs.route.SearchParams;

typedef OwnLayoutParams = {
	final id:String;
}

/** A layout renders as part of the mounted segment, so its boundary sits above the page. */
@:next.layout("invalid-suspense-layout/[id]")
function render(props:LayoutProps<OwnLayoutParams>):Element {
	final fallback:Element = <p>loading</p>;
	final suspense:SuspenseProps = {fallback: fallback};
	return <Suspense {...suspense}>{props.children}</Suspense>;
}

@:next.page("invalid-suspense-layout/[id]")
class OwnLayoutPage {
	@:async
	public static function render(props:PageProps<OwnLayoutParams, SearchParams>):Promise<Element> {
		await(Server.connection());
		final params = await(props.params);
		return <main>{params.id}</main>;
	}
}
