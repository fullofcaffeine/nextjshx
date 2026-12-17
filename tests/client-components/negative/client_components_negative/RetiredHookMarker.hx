package client_components_negative;

/** The retired NextJsHx Hook marker fails, so an extern cannot silently lose its Hook placement checks. */
extern class RetiredHookMarker {
	@:next.hook
	@:jsRequire("react", "useId")
	static function useLabelId():String;
}
