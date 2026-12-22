package next_server;

import nextjs.raw.og.ImageResponse;

class NegativeOgRenderer {
	static function main():Void {
		new ImageResponse(OgConsumer.card("x"), {renderer: "canvas"});
	}
}
