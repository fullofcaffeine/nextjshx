package next_core_navigation;

import nextjs.raw.Navigation;

/** Must fail in Haxe: `kind` is a closed PrefetchKind, never an arbitrary string. */
class NegativePrefetchKind {
	static function main():Void {
		Navigation.useRouter().prefetch("/", {kind: "everything"});
	}
}
