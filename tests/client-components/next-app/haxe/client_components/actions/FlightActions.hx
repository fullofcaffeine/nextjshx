package client_components.actions;

import nextjs.raw.Navigation;
import nextjs.raw.server.WebFormData;

/** Server Function used as a provenance-bearing Client Component prop. */
@:next.serverFunctions("_nextjshx/actions/flight")
class FlightActions {
	@:next.action
	@:async
	public static function ping(label:String):js.lib.Promise<String> {
		return js.lib.Promise.resolve('Server Function received $label');
	}

	/** Next answers a redirect with a rejected call in the browser. */
	@:next.action
	@:async
	public static function leave(_previous:String, _formData:WebFormData):js.lib.Promise<String> {
		Navigation.redirect("/?left=yes");
		return js.lib.Promise.resolve("not reached");
	}
}
