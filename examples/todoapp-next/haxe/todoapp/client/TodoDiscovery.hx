package todoapp.client;

import nextjs.integrations.nuqs.Nuqs;
import nextjs.integrations.nuqs.Parsers;
import nextjs.raw.integrations.nuqs.QueryOptions;

using StringTools;

enum abstract TodoStatusFilter(String) to String {
	final All = "all";
	final Open = "open";
	final Done = "done";
}

enum abstract TodoPriorityFilter(String) to String {
	final All = "all";
	final Critical = "P0";
	final Important = "P1";
	final Routine = "P2";
}

enum abstract TodoView(String) to String {
	final List = "list";
	final Board = "board";
}

typedef TodoDiscoveryModel = {
	final status:TodoStatusFilter;
	final priority:TodoPriorityFilter;
	final view:TodoView;
	final search:String;
	final filtered:Bool;
	final selectStatus:TodoStatusFilter->Void;
	final selectPriority:TodoPriorityFilter->Void;
	final selectView:TodoView->Void;
	final setSearch:String->Void;
	final resetFilters:Void->Void;
}

typedef TodoProjection = {
	final visible:Array<Todo>;
	final total:Int;
	final open:Int;
	final done:Int;
}

/** Closed status lanes derived from one filtered, server-owned projection. */
typedef TodoBoardLanes = {
	final open:Array<Todo>;
	final completed:Array<Todo>;
}

/**
 * URL-owned discovery intent plus pure projections over server-owned records.
 *
 * The Hook needs no runtime class identity. This static shell is retained only
 * for the current analyzer bridge, which lifts the checked Hook to a native
 * module function. Pure projections remain here so Hook state and the derived
 * URL model share one closed vocabulary; the class should become a module when
 * NextJsHx consumes the generic `genes.react` module-Hook surface.
 */
class TodoDiscovery {
	/**
	 * One reviewed Hook turns nuqs's four tuples into a closed application model.
	 * Invalid URL strings never enter the model: each literal parser resolves
	 * them to its declared default before this function receives the value.
	 */
	@:genes.reactHook
	public static function useTodoDiscovery():TodoDiscoveryModel {
		final status = Nuqs.useQueryState("status", Parsers.stringLiteral([TodoStatusFilter.All, Open, Done], TodoStatusFilter.All));
		final priority = Nuqs.useQueryState("priority", Parsers.stringLiteral([All, Critical, Important, Routine], TodoPriorityFilter.All));
		final view = Nuqs.useQueryState("view", Parsers.stringLiteral([List, Board], TodoView.List));
		final search = Nuqs.useQueryState("search", Parsers.string(""));
		final replaceHistory:QueryOptions = {history: Replace};
		return {
			status: status.value,
			priority: priority.value,
			view: view.value,
			search: search.value,
			filtered: status.value != All || priority.value != All || view.value != List || search.value.length > 0,
			selectStatus: next -> status.set(next),
			selectPriority: next -> priority.set(next),
			selectView: next -> view.set(next),
			setSearch: next -> if (next.length == 0) search.clearWithOptions(replaceHistory) else search.setWithOptions(next, replaceHistory),
			resetFilters: () -> {
				status.clear();
				priority.clear();
				view.clear();
				search.clear();
			}
		};
	}

	/** Preserves authored/server order while deriving a filter-only projection. */
	public static function project(orderedIds:Array<String>, todos:Array<Todo>, status:TodoStatusFilter, priority:TodoPriorityFilter,
			search:String):TodoProjection {
		final query = search.trim().toLowerCase();
		final open = todos.filter(todo -> !todo.completed).length;
		return {
			visible: [
				for (id in orderedIds)
					for (todo in todos)
						if (todo.id == id && matches(todo, status, priority, query))
							todo
			],
			total: todos.length,
			open: open,
			done: todos.length - open
		};
	}

	/** Partitions visible records without copying them into synchronized state. */
	public static function boardLanes(visible:Array<Todo>):TodoBoardLanes {
		return {open: visible.filter(todo -> !todo.completed), completed: visible.filter(todo -> todo.completed)};
	}

	/**
	 * Reorders only the visible slots and leaves hidden records in their prior
	 * positions, so changing a filter never silently moves server-owned work.
	 */
	public static function mergeVisibleOrder(current:Array<String>, movedVisible:Array<String>):Array<String> {
		var slot = 0;
		return current.map(id -> movedVisible.contains(id) ? movedVisible[slot++] : id);
	}

	static function matches(todo:Todo, status:TodoStatusFilter, priority:TodoPriorityFilter, query:String):Bool {
		final statusMatches = switch status {
			case All: true;
			case Open: !todo.completed;
			case Done: todo.completed;
		};
		final priorityMatches = switch priority {
			case All: true;
			case Critical: todo.priority == Critical;
			case Important: todo.priority == Important;
			case Routine: todo.priority == Routine;
		};
		return statusMatches && priorityMatches && (todo.title.toLowerCase().contains(query) || todo.note.toLowerCase().contains(query));
	}
}
