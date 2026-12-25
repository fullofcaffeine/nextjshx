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
		final completed = useOptimistic(props.completed, (_, next:Bool) -> next);
		final visible = useOptimistic(true, (_, next:Bool) -> next);
		final toggle = MutationHook.useTodoMutation(ServerFunction.ref(TodoActions.toggle), Toggle, "Status action ready.",
			_formData -> completed.apply(!props.completed));
		final remove = MutationHook.useTodoMutation(ServerFunction.ref(TodoActions.remove), Remove, "Removal action ready.", _formData -> visible.apply(false));
		final pending = toggle.pending || remove.pending;
		final optimisticCompleted = completed.value;
		final optimisticVisible = visible.value;
		final locked = pending || toggle.state.retryable || remove.state.retryable;
		final active = remove.pending || remove.state.phase != Ready ? remove : toggle;
		final status = active.state;
		final statusMessage = !(toggle.online && remove.online) ? "Offline. Reconnect before changing this note." : pending ? "Saving optimistic change…" : status.message;
		return <div className="row-actions" data-optimistic-completed={optimisticCompleted} data-optimistic-visible={optimisticVisible} aria-busy={pending}>
			<div className="row-action-buttons">
					<NextForm action={toggle.submit} className="row-action-form"><input type="hidden" name="id" value={props.id} /><UiButton variant={Outline} size={Sm} type={Submit} disabled={locked || !toggle.online} className="row-action toggle-action" ariaLabel={(props.completed ? "Reopen " : "Complete ") + props.title}>{toggle.pending ? "Updating…" : optimisticCompleted ? "Reopen" : "Complete"}</UiButton></NextForm>
					<NextForm action={remove.submit} className="row-action-form"><input type="hidden" name="id" value={props.id} /><UiButton variant={Destructive} size={Sm} type={Submit} disabled={locked || !remove.online} className="row-action remove-action" ariaLabel={"Delete " + props.title}>{remove.pending ? "Removing…" : "Delete"}</UiButton></NextForm>
			</div>
			<div className="row-action-feedback">
				<p className={active.failed ? "row-action-status is-error" : "row-action-status"} data-phase={status.phase} aria-live="polite">{statusMessage}</p>
				{MutationHook.retryButton(active, "Retry safely")}
			</div>
		</div>;
	}
}
