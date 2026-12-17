package client_components_negative;

import nextjs.client.CachedPromise;

/** The retired NextJsHx React use marker fails, so a binding cannot silently lose its React use placement checks. */
extern class RetiredReactUseMarker {
	@:next.reactUse
	@:jsRequire("react", "use")
	static function use<T>(resource:CachedPromise<T>):T;
}
