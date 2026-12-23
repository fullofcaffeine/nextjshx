package codecs;

import nextjs.codec.Decoder;
import nextjs.codec.Derive;

/** Not decodable: it has no `parse`. */
abstract Opaque(String) {}

/** Decodable, but it has no text for the decode error. */
abstract NoText(String) {
	public static function parse(value:String):Null<NoText> {
		return null;
	}
}

typedef Target = {
	#if derive_no_rule
	final title:String;
	#elseif derive_wrong_rule
	@:text(5) final count:Int;
	#elseif derive_zero_rule
	@:text(0) final title:String;
	#elseif derive_opaque
	final value:Opaque;
	#elseif derive_no_text
	final value:NoText;
	#elseif derive_optional
	@:optional final done:Bool;
	#elseif derive_nullable
	final done:Null<Bool>;
	#else
	final done:Bool;
	#end
}

/** Each define must fail in Haxe, at the field or the call that is wrong. */
class NegativeDerive {
	#if derive_no_type
	static final decoder = Derive.json();
	#elseif derive_scalar
	static final decoder:Decoder<String> = Derive.json();
	#else
	static final decoder:Decoder<Target> = Derive.json();
	#end

	static function main():Void {
		decoder;
	}
}
