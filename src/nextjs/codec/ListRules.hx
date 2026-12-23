package nextjs.codec;

/** Rules on a decoded list. `Derive` uses them for `@:codec.nonEmpty` and `@:codec.unique`. */
class ListRules {
	public static function nonEmpty<T>(values:Array<T>, path:String):DecodeResult<Array<T>> {
		return values.length == 0 ? Decode.reject(DecodeIssueCode.MissingField, path, "expected at least one value") : Decoded(values);
	}

	/** Reports the first value that repeats an earlier one. Values compare with `==`. */
	public static function unique<T>(values:Array<T>, path:String):DecodeResult<Array<T>> {
		for (index in 0...values.length) {
			if (values.indexOf(values[index]) != index) {
				return Decode.reject(DecodeIssueCode.InvalidValue, Decode.indexPath(path, index), "expected each value only once");
			}
		}
		return Decoded(values);
	}

	/** A JSON list decoder that also applies one rule. */
	public static function checked<T>(decoder:Decoder<Array<T>>, rule:(values:Array<T>, path:String) -> DecodeResult<Array<T>>):Decoder<Array<T>> {
		return (value, path) -> DecodeResultTools.flatMap(decoder(value, path), values -> rule(values, path));
	}
}
