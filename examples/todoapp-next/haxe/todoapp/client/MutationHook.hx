package todoapp.client;

import js.Browser;
import js.lib.Promise;
import nextjs.client.ActionHook;
import nextjs.raw.react.React as RawReact;
import nextjs.raw.server.WebFormData;
import todoapp.mutations.TodoMutationState;
import todoapp.mutations.TodoMutationState.TodoMutationOperation;
import todoapp.mutations.TodoMutationState.TodoMutationStates;

typedef TodoServerMutation = (previous:TodoMutationState, formData:WebFormData) -> Promise<TodoMutationState>;

typedef TodoMutationModel = {
	final state:TodoMutationState;
	final submit:WebFormData->Void;
	final retry:Void->Void;
	final pending:Bool;
	final online:Bool;
	final failed:Bool;
}

@:native("navigator")
private extern class OnlineNavigator {
	static final onLine:Bool;
}

/**
 * The browser's Web Crypto object, `globalThis.crypto`, with only the one
 * call that this Hook needs.
 *
 * `randomUUID()` returns a new random version-4 UUID, such as
 * `"3b241101-e2bb-4255-8caf-4136c566a962"`.
 *
 * Browsers offer it only in a secure context: an HTTPS page, or a page on
 * `localhost`. A page opened over plain HTTP from another address, such as
 * a phone that opens `http://192.168.1.20:3000`, has no `randomUUID`. There,
 * each change (a new note, Complete, Delete, or a reorder) throws
 * `crypto.randomUUID is not a function`, and Next shows its error page.
 * The app adds no fallback. To try the app on another device, serve it over
 * HTTPS, for example with `next dev --experimental-https`, or through an
 * HTTPS tunnel.
 */
@:native("crypto")
private extern class WebCrypto {
	static function randomUUID():String;
}

/**
 * The mutation state that all todo forms and the sortable list share.
 *
 * `ActionHook` owns the Server Function call, the lock against a double
 * submit, and the retry. This Hook adds the replay identity and the online
 * status.
 */
class MutationHook {
	/**
	 * Each new submission gets a new `mutationId`. The server keeps every id
	 * that it applied and answers a repeated id as "Already committed", so the
	 * id must never repeat for a different change. The random UUID makes it
	 * unique across page reloads, tabs, and visitors, but it needs a secure
	 * context (see `WebCrypto`). The operation at the start helps a person who
	 * reads the receipt file. "Retry safely" sends the saved submission again
	 * with its original id, so the server applies one change at most once.
	 */
	@:genes.reactHook
	public static function useTodoMutation(action:TodoServerMutation, operation:TodoMutationOperation, readyMessage:String,
			optimistic:WebFormData->Void):TodoMutationModel {
		final online = RawReact.useSyncExternalStore(subscribeOnline, readOnline, readServerOnline);
		final mutation = ActionHook.useAction(action, {
			initial: TodoMutationStates.ready(operation, readyMessage),
			unconfirmed: TodoMutationStates.transportFailure(operation),
			optimistic: optimistic
		});
		final submit = (formData:WebFormData) -> {
			formData.set("mutationId", '$operation:${WebCrypto.randomUUID()}');
			mutation.submit(formData);
		};
		return {
			state: mutation.state,
			submit: submit,
			retry: mutation.retry,
			pending: mutation.pending,
			online: online,
			failed: mutation.state.phase == Rejected || mutation.state.phase == TransportFailure};
	}

	/** The button is hidden unless the server may have missed the change. */
	public static function retryButton(mutation:TodoMutationModel, label:String):Element {
		return <button
			type="button"
			className="mutation-retry"
			hidden={!mutation.state.retryable}
			disabled={!mutation.online || mutation.pending}
			onClick={_ -> mutation.retry()}
		>{label}</button>;
	}

	static function subscribeOnline(listener:Void->Void):Void->Void {
		final notify = (_:js.html.Event) -> listener();
		Browser.window.addEventListener("online", notify);
		Browser.window.addEventListener("offline", notify);
		return () -> {
			Browser.window.removeEventListener("online", notify);
			Browser.window.removeEventListener("offline", notify);
		};
	}

	static function readOnline():Bool {
		return OnlineNavigator.onLine;
	}

	static function readServerOnline():Bool {
		return true;
	}
}
