package codecs;

import genes.ts.Undefinable;
import nextjs.codec.ResponseJson;

/** A function in an abstract is still a function. */
abstract Handler(Void->Void) from Void->Void {}

class NegativeResponse {
	static function main():Void {
		#if response_abstract
		final handler:Handler = () -> {};
		ResponseJson.ok({items: [{run: handler}]});
		#elseif response_undefinable
		final note:Undefinable<String> = "text";
		ResponseJson.ok({note: note});
		#elseif response_date
		ResponseJson.ok({created: new js.lib.Date()});
		#elseif response_unknown
		final value = genes.ts.Unknown.fromBoundary("text");
		ResponseJson.withStatus({value: value}, 201);
		#else
		ResponseJson.ok(() -> "functions are not JSON");
		#end
	}
}
