package nextjs.raw.og;

import genes.react.Element;
import nextjs.raw.og.ImageResponseOptions;
import nextjs.raw.server.WebResponse;

/**
 * A Web response that draws a React element as a PNG image, for example an
 * Open Graph image. Return it from a Route Handler.
 *
 * The renderer supports a part of HTML and CSS only, such as flexbox. Next's
 * documentation of `ImageResponse` lists the limits.
 */
@:jsRequire("next/og", "ImageResponse")
@:ts.type("Omit<import('next/og').ImageResponse, 'json'> & { json(): Promise<unknown> }")
extern class ImageResponse extends WebResponse {
	function new(element:Element, ?options:ImageResponseOptions):Void;
}
