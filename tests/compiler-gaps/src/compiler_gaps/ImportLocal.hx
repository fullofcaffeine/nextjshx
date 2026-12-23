package compiler_gaps;

/** A named import whose Haxe field name is also a natural name for its result. */
extern class PathModule {
	@:jsRequire("node:path", "basename")
	static function basename(path:String):String;
}

/**
 * Stores the result of an imported function in a local with the same name.
 * If the local keeps that name, it hides the import in its own initializer,
 * and the call throws a ReferenceError at run time.
 */
@:keep
function lastSegment(path:String):String {
	final basename = PathModule.basename(path);
	return basename;
}
