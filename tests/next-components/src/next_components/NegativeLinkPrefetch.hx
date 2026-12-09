package next_components;

import nextjs.raw.components.LinkProps;

/** Must fail in Haxe: `"full"` is a router.prefetch kind, not a Link prefetch value. */
class NegativeLinkPrefetch {
	static function main():Void {
		final props:LinkProps<String> = {href: "/products", prefetch: "full"};
		consume(props);
	}

	static function consume(_:LinkProps<String>):Void {}
}
