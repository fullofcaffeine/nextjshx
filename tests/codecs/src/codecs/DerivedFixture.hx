package codecs;

import nextjs.codec.DecodeResult;
import nextjs.codec.Decoder;
import nextjs.codec.Derive;
import nextjs.codec.TextTable;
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
@:codec.expected("a lowercase id")
abstract DerivedId(String) to String {
	private inline function new(value:String) {
		this = value;
	}

	public static function parse(value:String):Null<DerivedId> {
		return ~/^[a-z]+$/.match(value) ? new DerivedId(value) : null;
	}
}

/** Its own `parse` accepts less than all the values, so Derive must use it. */
@:codec.expected("public")
enum abstract DerivedAudience(String) to String {
	final Public = "public";
	final Internal = "internal";

	public static function parse(value:String):Null<DerivedAudience> {
		return value == "public" ? Public : null;
	}
}

typedef DerivedDraft = {
	@:codec.text(5) final title:String;
	final priority:DerivedPriority;
}

/** A form that adds fields to a shared draft. Fields can have a name that the generated code also uses. */
typedef DerivedCreate = {
	final id:DerivedId;
	final done:Bool;
	final fields:Int;
	final nextjs:Bool;
	final codecs:DerivedAudience;
} &
	DerivedDraft;

typedef DerivedOrder = {
	@:codec.nonEmpty @:codec.unique final ids:Array<DerivedId>;
	final priorities:Array<DerivedPriority>;
	@:codec.text(5) final tags:Array<String>;
}

typedef DerivedRecord = {
	final id:DerivedId;
	final done:Bool;
	final count:Int;
	final audience:DerivedAudience;
	@:codec.text(5) final title:String;
}

@:keep final recordTable:TextTable<DerivedRecord> = Derive.table();
@:keep final orderJson:Decoder<DerivedOrder> = Derive.json();
@:keep final orderForm:WebFormData->DecodeResult<DerivedOrder> = Derive.form();
@:keep final draftJson:Decoder<DerivedDraft> = Derive.json();
@:keep final createJson:Decoder<DerivedCreate> = Derive.json();
@:keep final createForm:WebFormData->DecodeResult<DerivedCreate> = Derive.form();
@:keep final createAction:WebFormData->DecodeResult<DerivedCreate> = Derive.serverAction();
