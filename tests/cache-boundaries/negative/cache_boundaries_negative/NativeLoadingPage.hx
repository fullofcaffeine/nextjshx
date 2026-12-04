package cache_boundaries_negative;

import genes.js.Async.await;
import genes.react.Element;
import js.lib.Promise;
import nextjs.app.PageProps;
import nextjs.raw.Server;
import nextjs.route.SearchParams;

typedef NativeLoadingParams = {
	final id:String;
}

/** The harness writes a handwritten loading.tsx in this folder, as a mixed project would. */
@:next.page("accepted-suspense-native/[id]")
class NativeLoadingPage {
	@:async
	public static function render(props:PageProps<NativeLoadingParams, SearchParams>):Promise<Element> {
		await(Server.connection());
		final params = await(props.params);
		return <main>{params.id}</main>;
	}
}
