package codecs;

import nextjs.codec.Decoder;
import nextjs.codec.Derive;
import nextjs.codec.TextTable;

/** Not decodable: it has no `parse`. */
abstract Opaque(String) {}

/** Decodable, but it has no text for the decode error. */
abstract NoText(String) {
	public static function parse(value:String):Null<NoText> {
		return null;
	}
}

private enum abstract Hidden(String) {
	final One = "one";
}

enum abstract Number(Int) {
	final One = 1;
}

enum abstract Repeated(String) {
	final One = "one";
	final Same = "one";
}

/** This `parse` works on a value that exists already, so it cannot check a text. */
abstract Method(String) {
	public function parse():Null<Method> {
		return null;
	}
}

typedef Target = {
	#if derive_no_rule
	final title:String;
	#elseif derive_wrong_rule
	@:codec.text(5) final count:Int;
	#elseif derive_zero_rule
	@:codec.text(0) final title:String;
	#elseif derive_opaque
	final value:Opaque;
	#elseif derive_no_text
	final value:NoText;
	#elseif derive_optional
	@:optional final done:Bool;
	#elseif derive_nullable
	final done:Null<Bool>;
	#elseif derive_unknown_rule
	@:codec.min(1) final count:Int;
	#elseif derive_two_rules
	@:codec.text(5) @:codec.text(6) final title:String;
	#elseif derive_array
	final ids:Array<Array<Int>>;
	#elseif derive_nested
	final inner:{final done:Bool;};
	#elseif derive_private
	final value:Hidden;
	#elseif derive_number
	final value:Number;
	#elseif derive_repeated
	final value:Repeated;
	#elseif derive_method
	final value:Method;
	#elseif derive_other_parse
	final value:OtherParse;
	#elseif derive_list_rule
	@:codec.unique final count:Int;
	#elseif derive_rule_argument
	@:codec.unique(1) final ids:Array<Int>;
	#elseif derive_nullable_item
	final ids:Array<Null<Int>>;
	#elseif derive_table_list
	final ids:Array<Int>;
	#elseif derive_table_text
	final value:NoWidening;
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
	#elseif (derive_table_list || derive_table_text)
	static final table:TextTable<Target> = Derive.table();
	#else
	static final decoder:Decoder<Target> = Derive.json();
	#end

	static function main():Void {
		decoder;
	}
}

/** Derive cannot call this `parse`, so it must not accept all the values without it. */
enum abstract OtherParse(String) {
	final Public = "public";
	final Internal = "internal";

	public static function parse(value:String):OtherParse {
		return Public;
	}
}

/** Derive can read it, but it does not convert to String, so a table cannot write it. */
enum abstract NoWidening(String) {
	final Only = "only";
}
