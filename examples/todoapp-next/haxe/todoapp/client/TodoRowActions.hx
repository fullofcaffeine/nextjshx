package todoapp.client;

import nextjs.components.NextForm;
import showcase.ui.Button.ButtonSize;
import showcase.ui.Button.ButtonType;
import showcase.ui.Button.ButtonVariant;
import todoapp.domain.TodoId;

typedef TodoRowActionsProps = {
	final id:TodoId;
	final completed:Bool;
	final title:String;
}

private enum abstract RowOptimisticAction(String) {
	final Toggle = "toggle";
	final Remove = "remove";
}

private typedef OptimisticRow = {
	final completed:Bool;
	final visible:Bool;
}

/** Per-record hydrated controls; authorization still lives inside each action. */
@:next.clientComponent
class TodoRowActions {
	/**
	 * Wires toggle/remove Server Function refs to one Todo row.
	 *
	 * Each mutation gets independent pending/retry state and optimistic UI.
	 * React and Next still own action transport; Haxe keeps operation and result
	 * values closed and prevents direct client imports of server bodies.
	 */
	public static function render(props:TodoRowActionsProps):Element {
		final initial:OptimisticRow = {completed: props.completed, visible: true};
		final optimistic = useOptimistic(initial, reduceOptimisticRow);
		final toggle = MutationHook.useTodoMutation(ServerFunction.ref(TodoActions.toggle), Toggle, "Status action ready.",
			_formData -> optimistic.apply(RowOptimisticAction.Toggle));
		final remove = MutationHook.useTodoMutation(ServerFunction.ref(TodoActions.remove), Remove, "Removal action ready.",
			_formData -> optimistic.apply(RowOptimisticAction.Remove));
		final pending = toggle.pending || remove.pending;
		final optimisticCompleted = optimistic.value.completed;
		final optimisticVisible = optimistic.value.visible;
		final locked = pending || toggle.state.retryable || remove.state.retryable;
		final active = remove.pending || remove.state.phase != Ready ? remove : toggle;
		final status = active.state;
		final failed = status.phase == Rejected || status.phase == TransportFailure;
		final statusMessage = !(toggle.online && remove.online) ? "Offline. Reconnect before changing this note." : pending ? "Saving optimistic change…" : status.message;
		return <div className="row-actions" data-optimistic-completed={optimisticCompleted} data-optimistic-visible={optimisticVisible} aria-busy={pending}>
			<div className="row-action-buttons">
					<NextForm action={toggle.action} className="row-action-form"><input type="hidden" name="id" value={props.id} /><UiButton variant={Outline} size={Small} type={Submit} disabled={locked || !toggle.online} className="row-action toggle-action" ariaLabel={(props.completed ? "Reopen " : "Complete ") + props.title}>{toggle.pending ? "Updating…" : optimisticCompleted ? "Reopen" : "Complete"}</UiButton></NextForm>
					<NextForm action={remove.action} className="row-action-form"><input type="hidden" name="id" value={props.id} /><UiButton variant={Destructive} size={Small} type={Submit} disabled={locked || !remove.online} className="row-action remove-action" ariaLabel={"Delete " + props.title}>{remove.pending ? "Removing…" : "Delete"}</UiButton></NextForm>
			</div>
			<div className="row-action-feedback">
				<p className={failed ? "row-action-status is-error" : "row-action-status"} data-phase={status.phase} aria-live="polite">{statusMessage}</p>
				<button type="button" className="mutation-retry" hidden={!status.retryable} disabled={!active.canRetry} onClick={_ -> active.retry()}>Retry safely</button>
			</div>
		</div>;
	}

	static function reduceOptimisticRow(current:OptimisticRow, action:RowOptimisticAction):OptimisticRow {
		return switch action {
			case Toggle: {completed: !current.completed, visible: current.visible};
			case Remove: {completed: current.completed, visible: false};
		};
	}
}
