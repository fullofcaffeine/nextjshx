package nextjs.client;

import genes.ts.Unknown;
import js.lib.Promise;
import nextjs.client.React.startTransition;
import nextjs.raw.Navigation;
import nextjs.raw.react.React as RawReact;
import nextjs.raw.server.WebFormData;

typedef ActionOptions<State> = {
	/** The state before the first submission. */
	final initial:State;

	/**
	 * The state after a call that failed. The server can have applied the
	 * change or not, so this state must not say that nothing happened.
	 */
	final unconfirmed:State;

	/** Runs in the transition of each send, also of a retry, with the submitted form. */
	final ?optimistic:WebFormData->Void;
}

typedef ActionModel<State> = {
	final state:State;
	final pending:Bool;

	/** For a form `action` or an event handler. It does nothing while a call is in flight. */
	final submit:WebFormData->Void;

	/** Sends the last form again, without a change. It does nothing unless the last call failed. */
	final retry:Void->Void;
}

private typedef ActionResult<State> = {
	final state:State;
	final failed:Bool;
}

/**
 * Calls a Server Function with React's `useActionState`, and adds what React
 * leaves to the application: one call at a time, a state for a failed call, and
 * a retry of the same form.
 *
 * Put an idempotency key in the form before `submit`. A retry sends the same
 * key, so the server can apply the change once.
 *
 * A redirect or a `notFound()` in the action also rejects the call. Next must
 * handle that rejection, so it does not become `unconfirmed`.
 *
 * A form works only after hydration, because `submit` is a browser function.
 */
class ActionHook {
	@:genes.reactHook
	public static function useAction<State>(action:(previous:State, formData:WebFormData) -> Promise<State>, options:ActionOptions<State>):ActionModel<State> {
		final active = RawReact.useRef(false);
		final saved = RawReact.useRef((null : Null<WebFormData>));
		final initial:ActionResult<State> = {state: options.initial, failed: false};
		final result = RawReact.useActionState((previous:ActionResult<State>, formData:WebFormData) -> {
			// The continuation gives a call that throws and a call that rejects the same path.
			return Promise.resolve(true).then(_ -> action(previous.state, formData)).then(state -> {
				active.current = false;
				final answer:ActionResult<State> = {state: state, failed: false};
				return answer;
			}, (error:Unknown) -> {
				active.current = false;
				Navigation.unstable_rethrow(error);
				return {state: options.unconfirmed, failed: true};
			});
		}, initial);
		final send = (formData:WebFormData) -> startTransition(() -> {
			if (options.optimistic != null) {
				options.optimistic(formData);
			}
			// After `optimistic`: a form that it rejects is not sent, and must not replace the saved one.
			active.current = true;
			saved.current = formData;
			result.second(formData);
		});
		return {
			state: result.first.state,
			pending: result.third,
			submit: formData -> {
				if (!active.current) {
					send(formData);
				}
			},
			retry: () -> {
				final formData = saved.current;
				if (formData != null && result.first.failed && !active.current) {
					send(formData);
				}
			}
		};
	}
}
