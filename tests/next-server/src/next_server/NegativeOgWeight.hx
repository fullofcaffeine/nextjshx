package next_server;

import nextjs.raw.og.ImageResponse;

class NegativeOgWeight {
	static function main():Void {
		new ImageResponse(OgConsumer.card("x"), {fonts: [{name: "Inter", data: new js.lib.ArrayBuffer(8), weight: 450}]});
	}
}
