package nextjs.codec;

import haxe.macro.Expr;

/**
 * Writes a decoder from a type and the rules on its fields.
 *
 * The declared type of the decoder says what to decode, so the field names and
 * rules are written once:
 *
 * ```haxe
 * typedef Draft = {
 *   @:codec.text(120) final title:String;
 *   final priority:Priority;
 * }
 *
 * final draftJson:Decoder<Draft> = Derive.json();
 * final draftForm:WebFormData->DecodeResult<Draft> = Derive.serverAction();
 * ```
 *
 * The result is the same code as a decoder written by hand with `Decoders` or
 * `FormDataDecoder`. There is no reflection and no schema at run time. See
 * docs/codecs.md for the field types and rules.
 */
class Derive {
	/** A closed JSON object decoder for the expected `Decoder<T>`. */
	public static macro function json():Expr {
		return nextjshx.codec.DeriveMacro.json();
	}

	/** A closed form decoder for the expected `WebFormData->DecodeResult<T>`. */
	public static macro function form():Expr {
		return nextjshx.codec.DeriveMacro.form(false);
	}

	/** Like `form`, for a Server Function: React's own `$ACTION_*` fields are ignored. */
	public static macro function serverAction():Expr {
		return nextjshx.codec.DeriveMacro.form(true);
	}

	/** A reader and writer of tab-separated text for the expected `TextTable<T>`. The columns are the fields of `T`, in source order. */
	public static macro function table():Expr {
		return nextjshx.codec.DeriveMacro.table();
	}
}
