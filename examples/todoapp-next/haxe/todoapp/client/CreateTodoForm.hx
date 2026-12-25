package todoapp.client;

import nextjs.components.NextForm;
import showcase.ui.Badge;
import showcase.ui.Badge.BadgeVariant;
import showcase.ui.Button.ButtonType;
import showcase.ui.Card;
import showcase.ui.Input.InputType;
import showcase.ui.Textarea.Textarea;
import todoapp.input.TodoInputCodecs;

using Lambda;

typedef CreateTodoFormProps = {}

/**
 * `@:next.clientComponent` is the checked Haxe equivalent of a first-line
 * `"use client"` directive. Haxe validates props, Hooks, callbacks, and HXX;
 * the generated adapter lets React hydrate it through ordinary Next.js.
 */
@:next.clientComponent
class CreateTodoForm {
	/**
	 * Owns the create form's native action state and optimistic draft preview.
	 *
	 * The component builds real `FormData`, calls the generated Server Function
	 * reference through the shared mutation Hook, and renders closed issue
	 * paths. React/Next still own form transport and transition scheduling.
	 */
	public static function render(_props:CreateTodoFormProps):Element {
		final draft = useOptimistic((null : Null<TodoDraft>), (_, next) -> next);
		final mutation = MutationHook.useTodoMutation(ServerFunction.ref(TodoActions.create), Create, "Intake desk ready.",
			formData -> switch draftMutationForm(formData) {
				case Decoded(input): draft.apply(input);
				case Rejected(_): {}
			});
		// HXX prints direct props when a prop is a local. A property read here
		// gives a holder object in the TypeScript.
		final action = mutation.submit;
		final pending = mutation.pending;
		final state = mutation.state;
		final locked = pending || state.retryable;
		final draftHidden = draft.value == null;
		final issueRows = state.issues.map(issue ->
			<li key={issue.path + ":" + issue.code} data-code={issue.code} data-path={issue.path}><code>{issue.path}</code>{issue.message}</li>);
		final statusMessage = !mutation.online ? "Offline. Reconnect to file or retry this note." : pending ? "Filing an optimistic field note…" : state.message;
		return <Card className="intake-card">
			<CardHeader className="intake-heading">
				<div><Badge variant={Outline} className="intake-badge">New field note</Badge><h2>File work while it is clear.</h2></div>
				<p>Closed-schema FormData enters a typed Haxe action; the refreshed ledger remains native Next.</p>
			</CardHeader>
			<CardContent className="intake-content">
				<div aria-busy={pending}>
				<NextForm action={action} id="create-todo-form" className="intake-form">
					<div className="intake-field intake-title"><label htmlFor="todo-title">Title <span>120 max</span></label><UiInput id="todo-title" type={Text} name="title" placeholder="e.g. Prove mutation refresh" autoComplete="off" maxLength={120} required disabled={locked} ariaInvalid={hasIssue(state.issues, "form.title")} className="ledger-input" /></div>
					<div className="intake-field intake-note"><label htmlFor="todo-note">Completion note <span>240 max</span></label><Textarea id="todo-note" name="note" placeholder="What would make this record complete?" rows={4} maxLength={240} required disabled={locked} ariaInvalid={hasIssue(state.issues, "form.note")} className="ledger-input ledger-textarea" /></div>
					<div className="intake-field intake-priority"><label htmlFor="todo-priority">Priority</label><select id="todo-priority" name="priority" defaultValue="P1" disabled={locked} aria-invalid={hasIssue(state.issues, "form.priority")}><option value="P0">P0 / critical</option><option value="P1">P1 / important</option><option value="P2">P2 / routine</option></select></div>
					<div className="intake-commit">
						<UiButton type={Submit} disabled={locked} className="intake-submit">{pending ? "Filing…" : "File the note"}</UiButton>
						<p id="create-todo-status" className={mutation.failed ? "mutation-status is-error" : "mutation-status"} data-phase={state.phase} aria-live="polite">{statusMessage}</p>
						{MutationHook.retryButton(mutation, "Retry safely")}
					</div>
					<ul id="create-todo-issues" className="mutation-issues">{issueRows}</ul>
				</NextForm>
				</div>
				<div className="optimistic-draft" hidden={draftHidden} data-pending={pending} aria-live="polite">
					<div><span>Pending receipt</span><strong>{draft.value?.priority}</strong></div>
					<h3>{draft.value?.title}</h3><p>{draft.value?.note}</p>
				</div>
			</CardContent>
		</Card>;
	}

	static function hasIssue(issues:Array<nextjs.codec.DecodeIssue>, path:String):Bool {
		return issues.exists(issue -> issue.path == path);
	}
}
