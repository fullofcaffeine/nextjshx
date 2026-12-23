package todoapp.domain;

/** Closed display and persistence vocabulary for the evidence app. */
enum abstract TodoPriority(String) to String {
	final Critical = "P0";
	final Important = "P1";
	final Routine = "P2";

	/** The text of the priority, for a place that shows or sends it. */
	public inline function value():String {
		return this;
	}
}
