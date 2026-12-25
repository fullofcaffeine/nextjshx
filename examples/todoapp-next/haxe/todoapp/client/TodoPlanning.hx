package todoapp.client;

import nextjs.integrations.recharts.StackedBars;
import nextjs.raw.integrations.recharts.ChartTypes.StackedBarDatum;
import todoapp.domain.TodoPriority;

/** Closed planning totals derived from the currently visible Todo records. */
typedef TodoPlanningSnapshot = {
	final total:Int;
	final open:Int;
	final completed:Int;
	final completionPercent:Int;
	final urgentOpen:Int;
	final rows:Array<StackedBarDatum>;
}

/**
 * Projects Todo records into the exact summary consumed by the chart.
 *
 * This pure module function owns no React state, class identity, or Recharts
 * runtime. It counts the open and completed records of each priority, then
 * hands ordinary native chart data to the reviewed Recharts facade.
 */
function project(todos:Array<Todo>):TodoPlanningSnapshot {
	final priorities:Array<TodoPriority> = [Critical, Important, Routine];
	final rows = priorities.mapWithIndex((priority, index) -> {
		final matching = todos.filter(todo -> rowIndex(todo.priority) == index);
		final completed = matching.filter(todo -> todo.completed).length;
		return StackedBars.row(priority, matching.length - completed, completed);
	});
	final total = todos.length;
	final completed = todos.filter(todo -> todo.completed).length;
	return {
		total: total,
		open: total - completed,
		completed: completed,
		completionPercent: total == 0 ? 0 : Math.round(completed / total * 100),
		urgentOpen: rows[0].primary,
		rows: rows
	};
}

/** The chart row of a priority. A new priority does not compile until it has a row here. */
private function rowIndex(priority:TodoPriority):Int {
	return switch priority {
		case Critical: 0;
		case Important: 1;
		case Routine: 2;
	};
}
