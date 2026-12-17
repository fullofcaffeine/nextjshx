package client_components_negative;

/** NextJsHx emits the Hook below as the module-level function `useLabel`, which this function already names. */
function useLabel(value:String):String {
	return value;
}

class HookNameCollision {
	@:genes.reactHook
	public static function useLabel(value:String):String {
		return value;
	}
}
