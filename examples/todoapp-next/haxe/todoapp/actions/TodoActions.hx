package todoapp.actions;

import js.lib.Promise;
import nextjs.codec.DecodeIssueCode;
import nextjs.codec.DecodeResult;
import nextjs.raw.Cache;
import nextjs.raw.server.WebFormData;
import todoapp.cache.TodoCacheTag.current;
import todoapp.domain.TodoId;
import todoapp.input.TodoInputCodecs.draftMutationForm;
import todoapp.input.TodoInputCodecs.idMutationForm;
import todoapp.input.TodoInputCodecs.orderMutationForm;
import todoapp.mutations.TodoMutationId;
import todoapp.mutations.TodoMutationState;
import todoapp.mutations.TodoMutationState.TodoMutationOperation;
import todoapp.mutations.TodoMutationState.TodoMutationStates;
import todoapp.persistence.TodoStore.create as createTodo;
import todoapp.persistence.TodoStore.rememberApplied;
import todoapp.persistence.TodoStore.remove as removeTodo;
import todoapp.persistence.TodoStore.reorder as reorderTodos;
import todoapp.persistence.TodoStore.toggle as toggleTodo;
import todoapp.persistence.TodoStore.wasApplied;

/**
 * Native todo mutations with closed FormData decoding and serializable results.
 *
 * This deterministic fixture deliberately has no user identity. Production
 * actions must authenticate the current actor and authorize the exact todo
 * inside every action, before calling the persistence layer. Hiding a button
 * in the client is never an authorization boundary.
 *
 * `@:next.serverFunctions("actions/todos")` publishes one directive-first
 * `"use server"` module at `app/actions/todos.ts`. Client code receives typed
 * server references, never the server implementation module.
 */
@:next.serverFunctions("actions/todos")
class TodoActions {
	/**
	 * `@:next.action` opts this method into that public Server Function module;
	 * treat it as an untrusted network entrypoint. `@:async` preserves Next's
	 * required native Promise shape. Neither annotation decodes, authenticates,
	 * authorizes, or makes the mutation idempotent—the body must do those jobs.
	 */
	@:next.action
	@:async
	public static function create(_previous:TodoMutationState, formData:WebFormData):Promise<TodoMutationState> {
		return applyOnce(Create, draftMutationForm(formData), "Review the marked intake fields.", input -> {
			final created = createTodo(input.title, input.note, input.priority);
			return TodoMutationStates.completed(Create, 'Filed "${created.title}" as ${created.id}.');
		});
	}

	@:next.action
	@:async
	public static function toggle(_previous:TodoMutationState, formData:WebFormData):Promise<TodoMutationState> {
		return applyOnce(Toggle, idMutationForm(formData), "The status request was rejected.",
			input -> toggleTodo(input.id) ? TodoMutationStates.completed(Toggle, "Status updated in the shared ledger.") : missing(Toggle, input.id));
	}

	@:next.action
	@:async
	public static function remove(_previous:TodoMutationState, formData:WebFormData):Promise<TodoMutationState> {
		return applyOnce(Remove, idMutationForm(formData), "The removal request was rejected.",
			input -> removeTodo(input.id) ? TodoMutationStates.completed(Remove, "Record removed from the shared ledger.") : missing(Remove, input.id));
	}

	/**
	 * Validates the complete visible order before persisting and invalidating.
	 *
	 * Duplicate/missing IDs are rejected by the shared codec, replay receipts
	 * make retries deterministic, and native `updateTag` provides read-your-own
	 * writes. Authentication/authorization would remain explicit here in a real
	 * application.
	 */
	@:next.action
	@:async
	public static function reorder(_previous:TodoMutationState, formData:WebFormData):Promise<TodoMutationState> {
		return applyOnce(Reorder, orderMutationForm(formData), "The reorder request was rejected.", input -> {
			return if (reorderTodos(input.id)) {
				TodoMutationStates.completed(Reorder, "Ledger order committed.");
			} else {
				invalidId(Reorder, "The ledger changed before this order could be saved.", "ordered ids must be an exact permutation of the current ledger");
			};
		});
	}

	/**
	 * Runs `change` at most once for each mutation id. Only a change that
	 * succeeded leaves a receipt and refreshes the shared ledger.
	 */
	static function applyOnce<Input:{final mutationId:TodoMutationId;}>(operation:TodoMutationOperation, decoded:DecodeResult<Input>, invalid:String,
			change:Input->TodoMutationState):TodoMutationState {
		return switch decoded {
			case Decoded(input):
				final state = if (wasApplied(operation, input.mutationId)) {
					TodoMutationStates.completed(operation, "Already committed; refreshed from the shared ledger.");
				} else {
					change(input);
				};
				if (state.phase == Succeeded) {
					rememberApplied(operation, input.mutationId);
					Cache.updateTag(current());
				}
				state;
			case Rejected(issues):
				TodoMutationStates.rejected(operation, invalid, issues);
		};
	}

	static function missing(operation:TodoMutationOperation, id:TodoId):TodoMutationState {
		return invalidId(operation, "The record no longer exists.", 'todo "$id" was not found');
	}

	static function invalidId(operation:TodoMutationOperation, summary:String, message:String):TodoMutationState {
		return TodoMutationStates.rejected(operation, summary, [{code: DecodeIssueCode.InvalidValue, path: "form.id", message: message}]);
	}
}
