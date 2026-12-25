package todoapp.client;

import nextjs.integrations.dndkit.DndKit;
import nextjs.raw.components.Link;
import todoapp.app.TodoDetailPage;

using StringTools;

typedef SortableTodoRowProps = {
	final todo:Todo;
	final index:Int;
}

/** One top-level sortable Hook and its checked row/handle refs. */
@:next.clientComponent
class SortableTodoRow {
	/**
	 * Connects one closed Todo record to dnd-kit's sortable row contract.
	 *
	 * The native package owns transforms, listeners, and keyboard/pointer
	 * behavior. Haxe checks row props and reuses the existing mutation boundary
	 * without duplicating record state.
	 */
	public static function render(props:SortableTodoRowProps):Element {
		final sortable = DndKit.useSortable(props.todo.id, props.index);
		final RowActions = TodoRowActions.client();
		final rowRef = sortable.ref;
		final todo = props.todo;
		final stateClass = (todo.completed ? "todo-row is-done" : "todo-row")
			+ (sortable.isDragging ? " is-dragging" : sortable.isDropTarget ? " is-drop-target" : "");
		return <li ref={rowRef} className={stateClass} data-sortable-item="true">
			<button ref={sortable.handleRef} type="button" className="drag-handle" aria-label={"Reorder " + todo.title}><span aria-hidden="true">↕</span></button>
			<span className="sequence">{'${props.index + 1}'.lpad("0", 2)}</span>
			<div>
				<Link className="todo-link" href={TodoDetailPage.href({id: todo.id})} prefetch={false}>{todo.title}</Link>
				<p className="todo-note">{todo.note}</p>
			</div>
			<span className="stamp" aria-label={todo.completed ? "Complete" : "Open"}>{todo.priority.value()}</span>
			<RowActions id={todo.id} completed={todo.completed} title={todo.title} />
		</li>;
	}
}
