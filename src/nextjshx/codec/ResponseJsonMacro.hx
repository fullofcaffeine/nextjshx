package nextjshx.codec;

#if macro
import haxe.macro.Context;
import haxe.macro.Expr;
import haxe.macro.Type;

using haxe.macro.TypeTools;
#end

/**
 * Compile-time body check of `nextjs.codec.ResponseJson`.
 *
 * It accepts what `genes.ts.Json.value` accepts, and also an abstract over
 * String, Bool, Int, or Float, such as `enum abstract Priority(String)`. Such a
 * value is a plain JSON value at run time.
 */
class ResponseJsonMacro {
	#if macro
	/** Types `body` and stops the build at the first part that JSON cannot hold. */
	public static function check(body:Expr):Void {
		visit(Context.typeExpr(body).t, "body", [], body.pos);
	}

	static function visit(type:Type, path:String, active:Array<String>, position:Position):Void {
		switch type {
			case TType(_, _):
				// A type that contains itself is checked once.
				final name = type.toString();
				if (!active.contains(name)) {
					visit(type.follow(true), path, active.concat([name]), position);
				}
			case TLazy(resolve):
				visit(resolve(), path, active, position);
			case TMono(reference):
				// An empty array or `null` has no type yet, and is valid JSON.
				final value = reference.get();
				if (value != null) {
					visit(value, path, active, position);
				}
			case TAnonymous(_.get() => {fields: fields}):
				for (field in fields) {
					visit(field.type, '$path.${field.name}', active, position);
				}
			case TInst(_.get() => {pack: [], name: "Array"}, [item]):
				visit(item, '$path[]', active, position);
			case TAbstract(_.get() => {pack: [], name: "Null"}, [value]):
				visit(value, path, active, position);
			case TAbstract(_.get() => {
				module: "genes.ts.JsonValue" | "genes.ts.JsonObject" | "genes.ts.JsonArray" | "genes.ts.JsonPrimitive" | "genes.ts.JsonNonNullValue"
			}, _):
			case _ if (isPrimitive(type)):
			case _:
				Context.error('ResponseJson expects a JSON-compatible value, but `$path` is ${type.toString()}. Use text, numbers, Bool, arrays, records, and abstracts over text, a number, or Bool.',
					position);
		}
	}

	/** An abstract counts by its own underlying type. `Undefinable<T>` wraps `Null<T>`, so it stays refused. */
	static function isPrimitive(type:Type):Bool {
		return switch type {
			case TInst(_.get() => {pack: [], name: "String"}, []): true;
			case TAbstract(_.get() => {pack: [], name: "Bool" | "Int" | "Float"}, []): true;
			case TAbstract(_.get() => {module: "StdTypes" | "UInt"}, _): false;
			case TAbstract(_.get() => {type: underlying}, []): isPrimitive(underlying);
			case TType(_, _): isPrimitive(type.follow(true));
			case _: false;
		};
	}
	#end
}
