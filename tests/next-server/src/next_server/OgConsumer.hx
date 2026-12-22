package next_server;

import genes.react.Element;
import js.lib.ArrayBuffer;
import js.lib.Promise;
import nextjs.raw.og.ImageResponse;
import nextjs.raw.og.ImageResponseOptions;
import nextjs.raw.server.WebResponse;

/** Strict fixture for `next/og`: direct import, markup, and closed options. */
@:keep
class OgConsumer {
	static function main():Void {
		consume(new ImageResponse(card("Default options")));
		consume(card("Element"));
	}

	public static function card(title:String):Element {
		return <div style={{display: "flex", fontSize: 60}}><h1>{title}</h1></div>;
	}

	public static function get(font:ArrayBuffer):Promise<WebResponse> {
		final image:WebResponse = new ImageResponse(card("NextJsHx"), {
			width: 1200,
			height: 630,
			debug: false,
			emoji: ImageEmoji.FluentFlat,
			renderer: ImageRenderer.Sharp,
			fonts: [
				{
					name: "Inter",
					data: font,
					weight: ImageFontWeight.W700,
					style: ImageFontStyle.Italic,
					lang: "en-US"
				}
			],
			status: 201,
			statusText: "Created",
			headers: {"cache-control": "public, max-age=60"}
		});
		return Promise.resolve(image);
	}

	/** Named types, so that strict TypeScript checks each `@:ts.type` text. */
	public static function named(font:ImageFont):ImageResponse {
		final options:ImageResponseOptions = {fonts: [font]};
		return new ImageResponse(card("Named types"), options);
	}

	public static function renderers():Array<ImageRenderer> {
		return [ImageRenderer.Resvg, ImageRenderer.Sharp];
	}

	public static function emojis():Array<ImageEmoji> {
		return [
			ImageEmoji.Twemoji,
			ImageEmoji.Openmoji,
			ImageEmoji.Blobmoji,
			ImageEmoji.Noto,
			ImageEmoji.Fluent,
			ImageEmoji.FluentFlat
		];
	}

	public static function styles():Array<ImageFontStyle> {
		return [ImageFontStyle.Normal, ImageFontStyle.Italic];
	}

	public static function weights():Array<ImageFontWeight> {
		return [
			ImageFontWeight.W100,
			ImageFontWeight.W200,
			ImageFontWeight.W300,
			ImageFontWeight.W400,
			ImageFontWeight.W500,
			ImageFontWeight.W600,
			ImageFontWeight.W700,
			ImageFontWeight.W800,
			ImageFontWeight.W900
		];
	}

	static function consume<T>(_:T):Void {}
}
