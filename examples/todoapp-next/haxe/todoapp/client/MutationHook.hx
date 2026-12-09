package todoapp.client;

import js.Browser;
import js.lib.Promise;
import genes.react.React.useCallback;
import genes.react.React.deps;
import nextjs.client.React.startTransition;
import nextjs.raw.Navigation;
import nextjs.raw.react.React as RawReact;
import nextjs.raw.server.WebFormData;
import todoapp.mutations.TodoMutationState;
import todoapp.mutations.TodoMutationState.TodoMutationOperation;
import todoapp.mutations.TodoMutationState.TodoMutationPhase;
import todoapp.mutations.TodoMutationState.TodoMutationStates;

typedef TodoServerMutation = (previous:TodoMutationState, formData:WebFormData) -> Promise<TodoMutationState>;

typedef TodoMutationModel = {
	final state:TodoMutationState;
	final action:WebFormData->Void;
	final submit:WebFormData->Void;
	final retry:Void->Void;
	final pending:Bool;
	final online:Bool;
	final canRetry:Bool;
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
 * The app has no fallback on purpose: the TypeScript twin makes the same
 * call, so both apps behave the same. To try the app on another device,
 * serve it over HTTPS, for example with `next dev --experimental-https`, or
 * through an HTTPS tunnel.
 */
@:native("crypto")
private extern class WebCrypto {
	static function randomUUID():String;
}

/**
 * Haxe-authored React 19 mutation state, optimistic replay, and retry policy.
 *
 * Refs close the pre-render double-submit window without scheduling extra
 * renders. Transport errors are deliberately discarded and converted to a
 * closed user-facing state before they can cross the application boundary.
 *
 * This Hook has no class identity. The shell remains only because the current
 * analyzer bridge lifts a public static field into a native module function;
 * direct module-Hook authoring is a reusable `genes.react` prerequisite.
 */
class MutationHook {
	/**
	 * Coordinates one Server Function with optimistic replay and safe retry.
	 *
	 * Refs close the double-submit window, cloned FormData keeps retries
	 * repeatable, and a Server Function call that throws or fails in transport
	 * becomes a closed mutation state. One error is not caught: outside a
	 * secure context, `WebCrypto.randomUUID()` throws before the call starts
	 * (see `WebCrypto`), and Next shows its error page. React 19 still owns
	 * `useActionState`, transitions, and rendering.
	 *
	 * Each new submission gets a new `mutationId`. The server keeps every id
	 * that it applied and answers a repeated id as "Already committed", so the
	 * id must never repeat for a different change. The random UUID at its end
	 * makes it unique across page reloads, tabs, and visitors. The readable
	 * start (operation, React id, submission number) helps a person who reads
	 * the receipt file, and the frozen D4 benchmark needs it: mistakes M07 and
	 * M20 in `benchmarks/dx-mistakes/` patch this Hook. M20 uses `instanceId`
	 * and `sequence` to build its own id, and M07's patch needs the `sequence`
	 * line as context. So keep those two lines while the D4 patches are
	 * frozen. "Retry safely" sends the saved submission again with its
	 * original id, so the server applies one change at most once.
	 */
	@:next.hook
	public static function useTodoMutation(action:TodoServerMutation, operation:TodoMutationOperation, readyMessage:String,
			optimistic:WebFormData->Void):TodoMutationModel {
		final router = Navigation.useRouter();
		final instanceId = RawReact.useId();
		final sequence = RawReact.useRef(0);
		final active = RawReact.useRef(false);
		final lastSubmission = RawReact.useRef((null : Null<WebFormData>));
		final online = RawReact.useSyncExternalStore(subscribeOnline, readOnline, readServerOnline);
		final initialState = TodoMutationStates.ready(operation, readyMessage);
		final execute = useCallback(function(previous:TodoMutationState, formData:WebFormData):Promise<TodoMutationState> {
			// Start the call inside a Promise continuation so a synchronous host
			// throw and an asynchronous Server Function rejection share one typed
			// transport-failure path without a broad JavaScript catch value.
			return Promise.resolve(true).then(_ready -> action(previous, formData)).then(result -> {
				if (result.phase == TodoMutationPhase.Succeeded) {
					router.refresh();
				}
				active.current = false;
				return result;
			}, _error -> {
				active.current = false;
				return TodoMutationStates.transportFailure(operation);
			});
		}, deps(action, operation, router));
		final actionState = RawReact.useActionState(execute, initialState);
		final state = actionState.first;
		final dispatch = actionState.second;
		final pending = actionState.third;
		final actionSubmission = useCallback((formData:WebFormData) -> {
			if (active.current || pending) {
				return;
			}
			active.current = true;
			sequence.current += 1;
			final submission = cloneFormData(formData);
			submission.set("mutationId", '$operation:$instanceId:${sequence.current}:${WebCrypto.randomUUID()}');
			lastSubmission.current = cloneFormData(submission);
			optimistic(cloneFormData(submission));
			dispatch(submission);
		}, deps(dispatch, instanceId, operation, optimistic, pending));
		final submit = useCallback((formData:WebFormData) -> {
			startTransition(() -> actionSubmission(formData));
		}, deps(actionSubmission));
		final retry = useCallback(() -> {
			final saved = lastSubmission.current;
			if (saved == null || active.current || pending || !online || !state.retryable) {
				return;
			}
			active.current = true;
			final submission = cloneFormData(saved);
			startTransition(() -> {
				optimistic(cloneFormData(submission));
				dispatch(submission);
			});
		}, deps(dispatch, online, optimistic, pending, state.retryable));
		return {
			state: state,
			action: actionSubmission,
			submit: submit,
			retry: retry,
			pending: pending,
			online: online,
			canRetry: state.retryable && online && !pending};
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

	static function cloneFormData(source:WebFormData):WebFormData {
		final clone = new WebFormData();
		source.forEach((value, name, _source) -> clone.appendEntry(name, value));
		return clone;
	}
}
