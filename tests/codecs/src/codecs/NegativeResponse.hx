package codecs;

import genes.ts.Undefinable;
import nextjs.codec.ResponseJson;

/** A function in an abstract is still a function. */
abstract Handler(Void->Void) from Void->Void {}

/** Contains itself with a larger parameter each time. */
typedef Growing<T> = {
	final value:T;
	final ?next:Growing<Array<T>>;
}

class NegativeResponse {
	static final label = "a class is not a record";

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
		#elseif response_core_type
		final value:EnumValue = haxe.ds.Option.None;
		ResponseJson.ok({value: value});
		#elseif response_growing
		final value:Growing<Int> = {value: 1};
		ResponseJson.ok(value);
		#elseif response_class
		ResponseJson.ok(NegativeResponse);
		#else
		ResponseJson.ok(() -> "functions are not JSON");
		#end
	}
}
