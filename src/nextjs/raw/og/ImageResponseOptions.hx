package nextjs.raw.og;

import nextjs.raw.server.WebRequest.WebHeadersInit;

/** The emoji set that the image uses. Next's default is `Twemoji`. */
@:ts.type("'twemoji' | 'openmoji' | 'blobmoji' | 'noto' | 'fluent' | 'fluentFlat'")
enum abstract ImageEmoji(String) to String {
	final Twemoji = "twemoji";
	final Openmoji = "openmoji";
	final Blobmoji = "blobmoji";
	final Noto = "noto";
	final Fluent = "fluent";
	final FluentFlat = "fluentFlat";
}

/**
 * The library that converts the drawn SVG to a PNG. Next's default is `Resvg`.
 *
 * Do not use `Sharp` when a user controls an image source. `Sharp` works only
 * in the Node.js runtime; Next uses `Resvg` in the Edge runtime, and when the
 * `sharp` package is not installed.
 */
@:ts.type("'resvg' | 'sharp'")
enum abstract ImageRenderer(String) to String {
	final Resvg = "resvg";
	final Sharp = "sharp";
}

@:ts.type("'normal' | 'italic'")
enum abstract ImageFontStyle(String) to String {
	final Normal = "normal";
	final Italic = "italic";
}

@:ts.type("100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900")
enum abstract ImageFontWeight(Int) to Int {
	final W100 = 100;
	final W200 = 200;
	final W300 = 300;
	final W400 = 400;
	final W500 = 500;
	final W600 = 600;
	final W700 = 700;
	final W800 = 800;
	final W900 = 900;
}

/**
 * A font for the image. Next also accepts a Node.js `Buffer` as `data`; this
 * binding takes the `ArrayBuffer` that `fetch` and `Blob` give.
 */
typedef ImageFont = {
	final data:js.lib.ArrayBuffer;
	final name:String;
	@:ts.optional
	@:optional var weight:ImageFontWeight;
	@:ts.optional
	@:optional var style:ImageFontStyle;
	@:ts.optional
	@:optional var lang:String;
}

typedef ImageResponseOptionsFields = {
	/** Width in pixels. Next's default is 1200. */
	@:ts.optional
	@:optional var width:Int;

	/** Height in pixels. Next's default is 630. */
	@:ts.optional
	@:optional var height:Int;

	/** Draw debug information on the image. */
	@:ts.optional
	@:optional var debug:Bool;

	@:ts.optional
	@:optional var fonts:Array<ImageFont>;
	@:ts.optional
	@:optional var emoji:ImageEmoji;
	@:ts.optional
	@:optional var renderer:ImageRenderer;
	@:ts.optional
	@:optional var headers:WebHeadersInit;
	@:ts.optional
	@:optional var status:Int;
	@:ts.optional
	@:optional var statusText:String;
}

/** The image options and the standard response options. */
@:ts.type("NonNullable<ConstructorParameters<typeof import('next/og').ImageResponse>[1]>")
abstract ImageResponseOptions(ImageResponseOptionsFields) from ImageResponseOptionsFields {}
