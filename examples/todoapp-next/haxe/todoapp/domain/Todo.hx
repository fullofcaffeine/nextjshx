package todoapp.domain;

/** Immutable server-rendered todo projection used by list and detail routes. */
typedef Todo = {
	final id:TodoId;
	final completed:Bool;
	final priority:TodoPriority;
	@:codec.text(120) final title:String;
	@:codec.text(240) final note:String;
}
