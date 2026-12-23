package codecs;

import nextjs.codec.DecodeResult;
import nextjs.codec.Decoder;
import nextjs.codec.Derive;
import nextjs.raw.server.WebFormData;

/** Closed text values, so the decoder needs no `parse`. */
enum abstract DerivedPriority(String) {
	final Critical = "P0";
	final Important = "P1";
	final Routine = "P2";

	public inline function value():String {
		return this;
	}
}

/** A domain identity that owns its own check. */
@:expected("a lowercase id")
abstract DerivedId(String) to String {
	private inline function new(value:String) {
		this = value;
	}

	public static function parse(value:String):Null<DerivedId> {
		return ~/^[a-z]+$/.match(value) ? new DerivedId(value) : null;
	}
}

typedef DerivedDraft = {
	@:text(5) final title:String;
	final priority:DerivedPriority;
}

/** A form that adds fields to a shared draft. A field can have the name of the reader that Derive writes. */
typedef DerivedCreate = {
	final id:DerivedId;
	final done:Bool;
	final fields:Int;
} &
	DerivedDraft;

@:keep final draftJson:Decoder<DerivedDraft> = Derive.json();
@:keep final createJson:Decoder<DerivedCreate> = Derive.json();
@:keep final createForm:WebFormData->DecodeResult<DerivedCreate> = Derive.form();
@:keep final createAction:WebFormData->DecodeResult<DerivedCreate> = Derive.action();
