package route_href_fixture.routes;

import nextjs.route.RouteHref;
import nextjshx.route.RouteHrefMacro;

@:ts.type("`/notes/$${string}`")
extern class NotePattern {}

/** A stored note title; its route codec trims it, so a blank title encodes to "". */
@:next.routeCodec(route_href_fixture.routes.NoteRoute.NoteTitleCodec)
abstract NoteTitle(String) {
	public inline function new(value:String) {
		this = value;
	}

	public inline function text():String {
		return this;
	}
}

class NoteTitleCodec {
	public static function decode(value:String):NoteTitle {
		return new NoteTitle(value);
	}

	public static function encode(value:NoteTitle):String {
		return StringTools.trim(value.text());
	}
}

@:structInit
class NoteParams {
	public final title:NoteTitle;

	public inline function new(title:NoteTitle) {
		this.title = title;
	}
}

/** Generated-style companion proving the segment rule also applies to a codec's output. */
class NoteRoute {
	public static inline function href(params:NoteParams):RouteHref<NotePattern> {
		return RouteHrefMacro.build("notes/[title]", params);
	}

	public static extern inline function hrefOrNull(params:NoteParams):Null<RouteHref<NotePattern>> {
		return RouteHrefMacro.buildOrNull("notes/[title]", params);
	}
}
