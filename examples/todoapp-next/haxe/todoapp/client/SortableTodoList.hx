package todoapp.client;

import nextjs.integrations.dndkit.DndKit;
import nextjs.integrations.recharts.StackedBars;
import nextjs.raw.Navigation;
import nextjs.raw.integrations.dndkit.DragDropProvider;
import nextjs.raw.integrations.dndkit.DragEndEvent;
import nextjs.raw.integrations.recharts.Bar;
import nextjs.raw.integrations.recharts.BarChart;
import nextjs.raw.integrations.recharts.CartesianGrid;
import nextjs.raw.integrations.recharts.ChartTypes;
import nextjs.raw.integrations.recharts.XAxis;
import nextjs.raw.integrations.recharts.YAxis;
import nextjs.raw.server.WebFormData;
import showcase.ui.Button.ButtonSize;
import showcase.ui.Button.ButtonType;
import showcase.ui.Button.ButtonVariant;
import showcase.ui.Input.InputType;
import todoapp.client.TodoCommandCenter.render as renderCommandCenter;
import todoapp.client.TodoDiscovery.TodoView;
import todoapp.input.TodoInputCodecs.orderMutationForm;

typedef SortableTodoListProps = {
	final todos:Array<Todo>;
}

private typedef Choice<T> = {
	final label:String;
	final value:T;
}

/**
 * Hydrated sortable-list boundary with explicit drag-end outcomes.
 *
 * Optimistic state projects only order, while current server props remain the
 * source of todo content. New records append and removed records disappear
 * without an Effect or a second copy of server-owned data.
 */
@:next.clientComponent
class SortableTodoList {
	static final reorderHint = "Drag a handle or focus it and press Space to reorder.";

	/**
	 * Composes URL-owned discovery, optimistic ordering, charts, and list/board
	 * presentations inside one hydrated boundary.
	 *
	 * dnd-kit, nuqs, Recharts, and React retain their native runtimes. Haxe
	 * keeps route/filter/priority/order/action values closed and ensures both
	 * views project one server-owned collection rather than synchronized stores.
	 */
	public static function render(props:SortableTodoListProps):Element {
		final order = useOptimistic(todoIds(props.todos), (_current:Array<String>, next:Array<String>) -> next);
		final mutation = MutationHook.useTodoMutation(ServerFunction.ref(TodoActions.reorder), Reorder, reorderHint,
			formData -> switch orderMutationForm(formData) {
				case Decoded(input): order.apply(input.id.map(id -> (id : String)));
				case Rejected(_): {}
			});
		final announcement = useState(reorderHint);
		final discovery = TodoDiscovery.useTodoDiscovery();
		final commandOpen = useState(false);
		final router = Navigation.useRouter();
		final currentIds = mergeCurrentIds(order.value, props.todos);
		final projection = TodoDiscovery.project(currentIds, props.todos, discovery.status, discovery.priority, discovery.search);
		final planning = TodoPlanning.project(projection.visible);
		final chart = StackedBars.create(planning.rows, "Open", "var(--planning-open)", "Filed", "var(--planning-filed)");
		final planningRows = planning.rows.map(planningRow);
		final contentFiltered = discovery.status != All || discovery.priority != All || StringTools.trim(discovery.search).length > 0;
		final planningScope = contentFiltered ? "Current lens" : "All work";
		final planningMessage = planning.total == 0 ? "No field notes are visible in this lens." : planning.urgentOpen == 0 ? "No urgent P0 work remains in this lens." : planning.urgentOpen == 1 ? "1 urgent P0 field note remains." : '${planning.urgentOpen} urgent P0 field notes remain.';
		final board = discovery.view == Board;
		final Row = SortableTodoRow.client();

		function reorder(scopeIds:Array<String>, event:DragEndEvent) {
			final message = if (mutation.pending) "Finish the current ledger save before reordering again." else if (!mutation.online)
				"Offline. Reconnect before changing the shared ledger order." else if (mutation.state.retryable)
				"Retry the unconfirmed order before starting another reorder." else switch DndKit.reorder(scopeIds, event, id -> id) {
				case Moved(next, from, to):
					final formData = new WebFormData();
					for (id in TodoDiscovery.mergeVisibleOrder(currentIds, next)) {
						formData.append("id", id);
					}
					mutation.submit(formData);
					'Moved field note ${from + 1} to position ${to + 1}; saving optimistically.';
				case Unchanged(_, index): 'Field note ${index + 1} stayed in place.';
				case Cancelled: "Reordering cancelled.";
				case MissingSource: "Reordering ended without a source item.";
				case MissingTarget: "Reordering ended outside the list.";
				case UnsupportedSourceId | UnsupportedTargetId: "Reordering rejected an unsupported package ID.";
				case InvalidProjectedIndex(index): 'Reordering rejected invalid package position $index.';
				case SourceNotFound(id) | TargetNotFound(id): 'Reordering ignored stale field note $id.';
			};
			announcement.set(message);
		}

		function sortable(scope:Array<Todo>, empty:Element, list:Array<Element>->Element):Element {
			final ids = todoIds(scope);
			return <DragDropProvider onDragEnd={event -> reorder(ids, event)}>
				{scope.length == 0 ? empty : list(scope.mapWithIndex((todo, index) -> <Row key={todo.id} todo={todo} index={index} />))}
			</DragDropProvider>;
		}

		final reorderFailed = mutation.state.phase == Rejected || mutation.state.phase == TransportFailure;
		final reorderMessage = !mutation.online ? "Offline. Reconnect to retry a saved order." : mutation.pending
			|| mutation.state.phase == Ready ? announcement.value : mutation.state.message;
		final workbenchClass = board ? "workbench is-board" : "workbench is-list";
		final view = discovery.view;
		final pending = mutation.pending;
		var workspace:Element;
		if (board) {
			final lanes = TodoDiscovery.boardLanes(projection.visible);
			workspace = <div className="board-grid" role="group" aria-label="Todo status board">
				{boardLane("open", "Active register", "Open work", lanes.open.length, sortable(lanes.open,
					emptyLane("No open notes in this lens.", "Change a filter or capture new work above."), rows ->
						<ol className="todo-list board-list" aria-label="Open field notes" data-sortable-list="open-field-notes">{rows}</ol>))}
				{boardLane("completed", "Filed archive", "Complete", lanes.completed.length, sortable(lanes.completed,
					emptyLane("Nothing is filed in this lens.", "Complete a note to move it into the archive."), rows ->
						<ol className="todo-list board-list" aria-label="Completed field notes" data-sortable-list="completed-field-notes">{rows}</ol>))}
			</div>;
		} else {
			workspace = sortable(projection.visible, <div className="empty-ledger" role="status">
				<p className="eyebrow">Nothing in this lens</p>
				<h3>{projection.total == 0 ? "The field desk is clear." : "No notes match these coordinates."}</h3>
				<p>{projection.total == 0 ? "File the first piece of work above." : "Reset the URL-backed filters, or leave this exact view ready to share."}</p>
				<UiButton type={Button} variant={Outline} disabled={!discovery.filtered} onClick={_ -> discovery.resetFilters()}>Reset the lens</UiButton>
			</div>, rows -> <ol className="todo-list" data-sortable-list="field-notes">{rows}</ol>);
		}

		return <div className="todo-workbench">
			{renderCommandCenter({
				open: commandOpen.value,
				setOpen: next -> commandOpen.set(next),
				discovery: discovery,
				visibleTodos: projection.visible,
				router: router
			})}
			<section className="discovery-panel" aria-labelledby="discovery-title">
				<div className="discovery-intro">
					<div><p className="eyebrow">Live field lens / URL-owned</p><h2 id="discovery-title">Find the next useful move.</h2></div>
					<p>Every control is shareable. Status and view changes join browser history; search edits refine the current entry.</p>
				</div>
				<div className="discovery-grid">
					<div className="discovery-search">
						<label htmlFor="todo-search">Search title or note</label>
						<UiInput id="todo-search" type={Search} value={discovery.search} placeholder="Try “production”" autoComplete="off" maxLength={80} className="ledger-input discovery-input" onChange={event -> discovery.setSearch(event.currentTarget.value)} />
					</div>
					{choices("Status", "lens-group", discovery.status, discovery.selectStatus, [
						{label: "All work", value: All},
						{label: "Open", value: Open},
						{label: "Complete", value: Done}
					])}
					{choices("Priority", "lens-group", discovery.priority, discovery.selectPriority, [
						{label: "All levels", value: All},
						{label: "P0", value: Critical},
						{label: "P1", value: Important},
						{label: "P2", value: Routine}
					])}
					{choices("View", "lens-group lens-view", discovery.view, discovery.selectView, [{label: "List", value: List}, {label: "Board", value: Board}])}
				</div>
				<div className="discovery-foot">
					<p id="todo-count" aria-live="polite">{'${projection.visible.length} shown / ${projection.open} open / ${projection.total} total'}</p>
					<UiButton type={Button} variant={Outline} size={Small} disabled={!discovery.filtered} className="reset-lens" onClick={_ -> discovery.resetFilters()}>Reset lens</UiButton>
				</div>
			</section>
			<section className="planning-insight" aria-labelledby="planning-title" data-planning-scope={contentFiltered ? "filtered" : "all"}>
				<div className="planning-copy">
					<div><p className="eyebrow">Priority runway / {planningScope}</p><h2 id="planning-title">See where the work is sitting.</h2></div>
					<p>Open and filed notes share one typed projection, so the chart, summary, and table cannot disagree about the current lens.</p>
				</div>
				<div className="planning-summary" aria-live="polite">
					<p><strong data-planning-open>{planning.open}</strong><span>Open</span></p>
					<p><strong data-planning-completed>{planning.completed}</strong><span>Filed</span></p>
					<p><strong data-planning-percent>{'${planning.completionPercent}%'}</strong><span>Complete</span></p>
					<p className={planning.urgentOpen > 0 ? "planning-urgent is-active" : "planning-urgent"}>{planningMessage}</p>
				</div>
				<div className="planning-visual">
					<div className="planning-plot">
						<div className="planning-legend" aria-hidden="true"><span className="is-open">Open</span><span className="is-filed">Filed</span></div>
						<BarChart data={chart.rows} responsive accessibilityLayer layout={Vertical} className="planning-chart" desc="Open and completed field notes grouped by P0, P1, and P2 priority." margin={{top: 8, right: 8, bottom: 8, left: 0}} tabIndex={0}>
							<CartesianGrid horizontal={false} vertical stroke="var(--planning-grid)" strokeDasharray="2 4" />
							<XAxis type={AxisType.Number} allowDecimals={false} axisLine={false} tickLine={false} tickCount={2} />
							<YAxis type={AxisType.Category} dataKey={StackedBarCategoryKey.Category} axisLine={false} tickLine={false} width={34} />
							<Bar dataKey={chart.primary.key} name={chart.primary.label} fill={chart.primary.color} stackId="work" barSize={18} isAnimationActive={false} />
							<Bar dataKey={chart.secondary.key} name={chart.secondary.label} fill={chart.secondary.color} stackId="work" barSize={18} isAnimationActive={false} />
						</BarChart>
					</div>
					<div className="planning-table-wrap">
						<table className="planning-table">
							<caption>Planning values for {planningScope.toLowerCase()}; the same values are drawn in the chart.</caption>
							<thead><tr><th scope="col">Priority</th><th scope="col">Open</th><th scope="col">Filed</th><th scope="col">Total</th></tr></thead>
							<tbody>{planningRows}</tbody>
						</table>
					</div>
				</div>
			</section>
			<div className="ledger-head"><span id="work-index">Current field notes</span><span>{board ? "Status register" : "Ordered ledger"}</span></div>
			<div className={workbenchClass} data-view={view} aria-busy={pending}>
				{workspace}
				<div className="reorder-feedback">
					<p id="reorder-status" className={reorderFailed ? "reorder-status is-error" : "reorder-status"} data-phase={mutation.state.phase} aria-live="polite">{reorderMessage}</p>
					<button type="button" className="mutation-retry" hidden={!mutation.state.retryable} disabled={!mutation.canRetry} onClick={_ -> mutation.retry()}>Retry saved order</button>
				</div>
			</div>
		</div>;
	}

	static function boardLane(lane:String, code:String, title:String, count:Int, body:Element):Element {
		return <section className={'board-lane board-lane-$lane'} data-board-lane={lane} aria-labelledby={'board-$lane-title'}>
			<header className="board-lane-head">
				<div><p className="board-lane-code">{code}</p><h3 id={'board-$lane-title'}>{title}</h3></div>
				<p className="board-lane-count"><strong>{count}</strong><span>visible</span></p>
			</header>
			{body}
		</section>;
	}

	static function emptyLane(title:String, hint:String):Element {
		return <div className="board-lane-empty" role="status"><p>{title}</p><span>{hint}</span></div>;
	}

	/**
	 * Renders one priority row of the planning table.
	 *
	 * The rows are rendered as a list, so React needs a stable `key`. The
	 * priority (`P0`, `P1`, `P2`) names each row once, so it is the key.
	 */
	static function planningRow(row:StackedBarDatum):Element {
		return <tr key={row.category} data-planning-priority={row.category}>
			<th scope="row">{row.category}</th>
			<td>{row.primary}</td>
			<td>{row.secondary}</td>
			<td>{row.primary + row.secondary}</td>
		</tr>;
	}

	/**
	 * Renders one group of lens buttons. The buttons are a list, so React needs
	 * a stable `key`. The filter value names each button of a group once, so it
	 * is the key. `T` gives the options, the selected value, and `select` one
	 * closed type, so a status button cannot select a priority.
	 */
	static function choices<T:String>(legend:String, className:String, selected:T, select:T->Void, options:Array<Choice<T>>):Element {
		return <fieldset className={className}><legend>{legend}</legend><div>{options.map(option -> <UiButton
			key={(option.value : String)}
			type={Button}
			variant={option.value == selected ? Default : Ghost}
			size={Small}
			className="lens-option"
			ariaPressed={option.value == selected}
			onClick={_ -> select(option.value)}
		>{option.label}</UiButton>)}</div></fieldset>;
	}

	static function todoIds(todos:Array<Todo>):Array<String> {
		return todos.map(todo -> (todo.id : String));
	}

	static function mergeCurrentIds(order:Array<String>, todos:Array<Todo>):Array<String> {
		final ids = todoIds(todos);
		return order.filter(id -> ids.contains(id)).concat(ids.filter(id -> !order.contains(id)));
	}
}
