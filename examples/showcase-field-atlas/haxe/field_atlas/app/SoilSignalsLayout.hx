package field_atlas.app;

import genes.react.Element;
import nextjs.app.LayoutProps;
import nextjs.raw.metadata.Metadata;
import nextjs.route.NoParams;

/**
 * Owns the metadata of the native MDX dispatch in
 * `app/dispatches/soil-signals/page.mdx`.
 *
 * `@:next.layout("dispatches/soil-signals")` publishes the segment's
 * `layout.tsx` adapter, and Next applies its metadata to the page below it.
 * The metadata cannot stay in the MDX file: with webpack, the pinned Next
 * release rejects a `metadata` export in `page.mdx` as if the page were a
 * Client Component (see docs/mdx-and-content.md). Here it works with both
 * bundlers, and Haxe checks the fields against Next's `Metadata` type.
 */
@:next.layout("dispatches/soil-signals")
class SoilSignalsLayout {
	public static final metadata:Metadata = {
		title: "The soil keeps a second weather | Field Atlas",
		description: "Dispatch 04 follows the moisture signal beneath a recovering canopy."
	};

	public static function render(props:LayoutProps<NoParams>):Element {
		return <main>{props.children}</main>;
	}
}
