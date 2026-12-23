package client_components.client;

import client_components.actions.FlightActions;
import genes.react.Element;
import js.lib.Error;
import js.lib.Promise;
import nextjs.client.ActionHook;
import nextjs.raw.server.WebFormData;
import nextjs.server.ServerFunction;

typedef ActionPanelProps = {
	final title:String;
}

/** Browser evidence for `ActionHook`: the lock, the retry, a call or a preview that throws, and a redirect. */
@:next.clientComponent
class ActionPanel {
	/** Each call that reached the action, as its key. */
	static final calls:Array<String> = [];

	public static function render(props:ActionPanelProps):Element {
		final local = ActionHook.useAction(record, {initial: "ready", unconfirmed: "unconfirmed", optimistic: preview});
		final server = ActionHook.useAction(ServerFunction.ref(FlightActions.leave), {initial: "ready", unconfirmed: "unconfirmed"});
		return <section id="action-panel" aria-label={props.title}>
			<output id="action-state">{local.state}</output>
			<output id="action-pending">{local.pending ? "pending" : "idle"}</output>
			<output id="action-redirect-state">{server.state}</output>
			<button type="button" id="action-twice" onClick={_ -> {
				local.submit(form("a", "accept"));
				local.submit(form("b", "accept"));
			}}>Submit twice</button>
			<button type="button" id="action-throw" onClick={_ -> local.submit(form("c", "throw-once"))}>Submit a call that throws once</button>
			<button type="button" id="action-reject" onClick={_ -> local.submit(form("d", "reject"))}>Submit a call that rejects</button>
			<button type="button" id="action-preview" onClick={_ -> local.submit(form("x", "no-preview"))}>Submit a form that has no preview</button>
			<button type="button" id="action-new" onClick={_ -> local.submit(form("e", "throw-once"))}>Submit a new form</button>
			<button type="button" id="action-retry" onClick={_ -> local.retry()}>Retry</button>
			<button type="button" id="action-redirect" onClick={_ -> server.submit(new WebFormData())}>Redirect</button>
		</section>;
	}

	static function form(key:String, mode:String):WebFormData {
		final data = new WebFormData();
		data.set("key", key);
		data.set("mode", mode);
		return data;
	}

	/** Fails before the form is sent. */
	static function preview(data:WebFormData):Void {
		if ('${data.get("mode")}' == "no-preview") {
			throw new Error("The preview failed.");
		}
	}

	/** Runs in the browser, so a test can throw before any request starts. */
	static function record(_previous:String, data:WebFormData):Promise<String> {
		final key = '${data.get("key")}';
		final first = calls.indexOf(key) == -1;
		calls.push(key);
		return switch '${data.get("mode")}' {
			case "throw-once" if (first): throw new Error("The call did not start.");
			case "reject": Promise.reject(new Error("The call failed."));
			case _: Promise.resolve(calls.join(","));
		};
	}
}
