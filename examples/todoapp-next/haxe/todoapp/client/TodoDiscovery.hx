package todoapp.client;

import nextjs.integrations.nuqs.Nuqs;
import nextjs.integrations.nuqs.Parsers;
import nextjs.integrations.nuqs.QueryState.DefaultQueryState;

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

/** The four filters of the URL. Each one holds its value and writes a new one. */
typedef TodoLens = {
	final status:DefaultQueryState<TodoStatusFilter>;
	final priority:DefaultQueryState<TodoPriorityFilter>;
	final view:DefaultQueryState<TodoView>;
	final search:DefaultQueryState<String>;
}

typedef TodoProjection = {
	final visible:Array<Todo>;
	final total:Int;
	final open:Int;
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
	 * Reads the four query states of the URL and returns them as one record.
	 * Invalid URL strings never enter it: each literal parser resolves them to
	 * its declared default before this function receives the value.
	 */
	@:genes.reactHook
	public static function useLens():TodoLens {
		return {
			status: Nuqs.useQueryState("status", Parsers.stringLiteral([TodoStatusFilter.All, Open, Done], TodoStatusFilter.All)),
			priority: Nuqs.useQueryState("priority", Parsers.stringLiteral([All, Critical, Important, Routine], TodoPriorityFilter.All)),
			view: Nuqs.useQueryState("view", Parsers.stringLiteral([List, Board], TodoView.List)),
			search: Nuqs.useQueryState("search", Parsers.string(""))
		};
	}

	/** The board view does not hide a record, so it does not count here. */
	public static function filtersContent(lens:TodoLens):Bool {
		return lens.status.value != All || lens.priority.value != All || lens.search.value.trim() != "";
	}

	public static function isActive(lens:TodoLens):Bool {
		return filtersContent(lens) || lens.view.value != List;
	}

	public static function reset(lens:TodoLens) {
		lens.status.clear();
		lens.priority.clear();
		lens.view.clear();
		lens.search.clear();
	}

	/** Preserves authored/server order while deriving a filter-only projection. */
	public static function project(orderedIds:Array<String>, todos:Array<Todo>, lens:TodoLens):TodoProjection {
		final query = lens.search.value.trim().toLowerCase();
		final open = todos.filter(todo -> !todo.completed).length;
		return {
			visible: [
				for (id in orderedIds)
					for (todo in todos)
						if (todo.id == id && matches(todo, lens, query))
							todo
			],
			total: todos.length,
			open: open
		};
	}

	/**
	 * Reorders only the visible slots and leaves hidden records in their prior
	 * positions, so changing a filter never silently moves server-owned work.
	 */
	public static function mergeVisibleOrder(current:Array<String>, movedVisible:Array<String>):Array<String> {
		var slot = 0;
		return current.map(id -> movedVisible.contains(id) ? movedVisible[slot++] : id);
	}

	static function matches(todo:Todo, lens:TodoLens, query:String):Bool {
		final statusMatches = switch lens.status.value {
			case All: true;
			case Open: !todo.completed;
			case Done: todo.completed;
		};
		final priorityMatches = switch lens.priority.value {
			case All: true;
			case Critical: todo.priority == Critical;
			case Important: todo.priority == Important;
			case Routine: todo.priority == Routine;
		};
		return statusMatches && priorityMatches && (todo.title.toLowerCase().contains(query) || todo.note.toLowerCase().contains(query));
	}
}
