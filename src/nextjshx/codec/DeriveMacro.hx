package nextjshx.codec;

#if macro
import haxe.macro.Context;
import haxe.macro.Expr;
import haxe.macro.Type;

using haxe.macro.TypeTools;

/** One field of the decoded type, with the expression that reads it from `fields` for each transport. */
private typedef DerivedField = {
	final name:String;
	final json:Expr;
	final text:Expr;
	final field:ClassField;
}
#end

/** Compile-time implementation of `nextjs.codec.Derive`. */
class DeriveMacro {
	#if macro
	public static function json():Expr {
		final fields = targetFields("Decoder<T>");
		final build = buildObject(fields, field -> field.json);
		final allowed = {expr: EArrayDecl(names(fields)), pos: Context.currentPos()};
		return macro(value, path) -> nextjs.codec.Decoders.object(value, path, $allowed, $build);
	}

	public static function form(serverAction:Bool):Expr {
		final fields = targetFields("WebFormData->DecodeResult<T>");
		final build = buildObject(fields, field -> field.text);
		final allowed = {expr: EArrayDecl(names(fields)), pos: Context.currentPos()};
		final decode = serverAction ? macro nextjs.codec.FormDataDecoder.serverAction : macro nextjs.codec.FormDataDecoder.object;
		return macro data -> $decode(data, $allowed, $build);
	}

	public static function table():Expr {
		final fields = targetFields("TextTable<T>");
		final build = buildObject(fields, field -> field.text);
		final columns = {expr: EArrayDecl(names(fields)), pos: Context.currentPos()};
		final cells = {expr: EArrayDecl(fields.map(cell)), pos: Context.currentPos()};
		return macro new nextjs.codec.TextTable($columns, $build, record -> $cells);
	}

	/** The text of one field. A list has no single cell, and a closed type must say that it converts to String. */
	static function cell(field:DerivedField):Expr {
		final value = access(macro record, field.name);
		return switch field.field.type.follow() {
			case TAbstract(_.get() => {module: "StdTypes", name: "Int" | "Bool"}, []): macro Std.string($value);
			case type if (type.unify(Context.getType("String"))): macro($value : String);
			case type:
				fail("NXHX-CODEC-DERIVE-FIELD-0002",
					'Derive cannot write the field `${field.name}` of type ${type.toString()} to one text cell. Use a type that converts to String, Int, or Bool.',
					field.field.pos);
		};
	}

	static function names(fields:Array<DerivedField>):Array<Expr> {
		return [for (field in fields) macro $v{field.name}];
	}

	/** A callback that reads the fields in order and stops at the first rejected one, like a decoder written by hand. */
	static function buildObject(fields:Array<DerivedField>, read:DerivedField->Expr):Expr {
		final object:Expr = {
			expr: EObjectDecl([for (field in fields) {field: field.name, expr: macro $i{local(field)}}]),
			pos: Context.currentPos()
		};
		var index = fields.length - 1;
		var result = readField(fields[index], read, macro nextjs.codec.DecodeResultTools.map, object);
		while (--index >= 0) {
			result = readField(fields[index], read, macro nextjs.codec.DecodeResultTools.flatMap, result);
		}
		return arrow("fields", result);
	}

	static function readField(field:DerivedField, read:DerivedField->Expr, compose:Expr, next:Expr):Expr {
		return macro $compose(${read(field)}, ${arrow(local(field), next)});
	}

	/** A field can have the name of a package or of the reader, so its local gets another name. */
	static function local(field:DerivedField):String {
		return field.name + "Value";
	}

	static function arrow(argument:String, body:Expr):Expr {
		return {
			expr: EFunction(FArrow, {args: [{name: argument}], expr: macro return $body}),
			pos: Context.currentPos()
		};
	}

	/** Finds `T` in the declared type of the decoder, and returns its fields in source order. */
	static function targetFields(shape:String):Array<DerivedField> {
		final position = Context.currentPos();
		final target = switch Context.getExpectedType() {
			case null: null;
			case expected: switch expected.follow() {
					case TFun(_, _.follow() => TEnum(_, [value])): value;
					case TInst(_.get() => {module: "nextjs.codec.TextTable"}, [value]): value;
					case _: null;
				}
		};
		final fields = switch target == null ? null : target.follow() {
			case TAnonymous(_.get() => {fields: found}) if (found.length > 0): found.copy();
			case _:
				fail("NXHX-CODEC-DERIVE-TARGET-0001",
					'Derive needs a declared type $shape, where T is a typedef with fields. Example: final draftJson:Decoder<Draft> = Derive.json();',
					position);
		};
		fields.sort((left, right) -> comparePosition(left.pos, right.pos));
		return fields.map(deriveField);
	}

	static function comparePosition(left:Position, right:Position):Int {
		final a = Context.getPosInfos(left);
		final b = Context.getPosInfos(right);
		return a.file == b.file ? a.min - b.min : a.file < b.file ? -1 : 1;
	}

	static function deriveField(field:ClassField):DerivedField {
		if (field.meta.has(":optional") || isNullable(field.type)) {
			fail("NXHX-CODEC-DERIVE-FIELD-0002",
				'Derive does not decode the optional or nullable field `${field.name}`. Write this decoder with Decoders or FormDataDecoder.', field.pos);
		}
		checkRules(field);
		final name = field.name;
		return switch field.type.follow() {
			case TInst(_.get() => {pack: [], name: "Array"}, [item]): deriveList(field, item);
			case type:
				if (field.meta.has(":codec.nonEmpty") || field.meta.has(":codec.unique")) {
					fail("NXHX-CODEC-DERIVE-RULE-0003",
						'`@:codec.nonEmpty` and `@:codec.unique` are rules for an Array field, and `$name` is ${type.toString()}.', field.pos);
				}
				final value = deriveValue(field, type);
				{
					field: field,
					name: name,
					json: macro fields.required($v{name}, ${value.json}),
					text: macro fields.required($v{name}, ${value.text})
				};
		};
	}

	/** A JSON array, or a form field that occurs any number of times. */
	static function deriveList(field:ClassField, item:Type):DerivedField {
		if (isNullable(item)) {
			unsupported(field);
		}
		final name = field.name;
		final value = deriveValue(field, item.follow());
		var json = macro nextjs.codec.Decoders.array(${value.json});
		var text = macro fields.many($v{name}, ${value.text});
		for (rule in [":codec.nonEmpty", ":codec.unique"]) {
			if (field.meta.has(rule)) {
				final check = access(macro nextjs.codec.ListRules, rule == ":codec.unique" ? "unique" : "nonEmpty");
				json = macro nextjs.codec.ListRules.checked($json, $check);
				text = macro nextjs.codec.DecodeResultTools.flatMap($text, values -> $check(values, $v{'form.$name'}));
			}
		}
		return {
			field: field,
			name: name,
			json: macro fields.required($v{name}, $json),
			text: text
		};
	}

	static function checkRules(field:ClassField):Void {
		for (entry in field.meta.get()) {
			switch entry {
				case {name: ":codec.text"}:
				case {name: ":codec.nonEmpty" | ":codec.unique", params: null | []}:
				case {name: name} if (StringTools.startsWith(name, ":codec.")):
					fail("NXHX-CODEC-DERIVE-RULE-0003",
						'Derive does not know the rule `@$name` written this way. The field rules are `@:codec.text(120)`, `@:codec.nonEmpty`, and `@:codec.unique`.',
						entry.pos);
				case _:
			}
		}
	}

	/** The JSON and the text decoder of one value: a field, or an item of a list. */
	static function deriveValue(field:ClassField, type:Type):{json:Expr, text:Expr} {
		final rule = field.meta.extract(":codec.text");
		final text = switch type {
			case TInst(_.get() => {pack: [], name: "String"}, []): singleLine(field, rule);
			case _ if (rule.length > 0):
				fail("NXHX-CODEC-DERIVE-RULE-0003", '`@:codec.text` is a rule for a String field, and `${field.name}` is ${field.type.toString()}.',
					rule[0].pos);
			case TAbstract(_.get() => {module: "StdTypes", name: "Int"}, []):
				return {json: macro nextjs.codec.Decoders.int32, text: macro nextjs.codec.TextDecoders.int32};
			case TAbstract(_.get() => {module: "StdTypes", name: "Bool"}, []):
				return {json: macro nextjs.codec.Decoders.bool, text: macro nextjs.codec.TextDecoders.bool};
			case TAbstract(_.get() => definition, []) if (definition.isPrivate):
				unsupported(field);
			// An enum abstract can also have a `parse` that accepts less than all its values, so `parse` comes first.
			case TAbstract(_.get() => definition, []) if (hasParse(field, definition)): parsedText(field, definition);
			case TAbstract(_.get() => definition, []) if (definition.meta.has(":enum")): closedText(field, type, definition);
			case _: unsupported(field);
		};
		return {json: macro nextjs.codec.Decoders.text($text), text: text};
	}

	/** `follow()` drops `Null<T>`, so this looks at each alias step. */
	static function isNullable(type:Type):Bool {
		return switch type {
			case TAbstract(_.get() => {module: "StdTypes", name: "Null"}, _): true;
			case TType(_, _) | TLazy(_): isNullable(type.follow(true));
			case TMono(_.get() => bound) if (bound != null): isNullable(bound);
			case _: false;
		};
	}

	static function singleLine(field:ClassField, rule:Array<MetadataEntry>):Expr {
		return switch rule {
			case [{params: [{expr: EConst(CInt(maximum))}]}] if (Std.parseInt(maximum) > 0):
				macro nextjs.codec.TextDecoders.singleLine($v{Std.parseInt(maximum)});
			case _:
				fail("NXHX-CODEC-DERIVE-RULE-0003", 'The String field `${field.name}` needs one length rule, for example `@:codec.text(120)`.', field.pos);
		};
	}

	/** Accepts exactly the values of an enum abstract over String. */
	static function closedText(field:ClassField, type:Type, definition:AbstractType):Expr {
		if (definition.type.toString() != "String" || definition.impl == null) {
			unsupported(field);
		}
		final path = typePath(definition);
		final values:Array<String> = [];
		final cases:Array<Case> = [];
		for (member in definition.impl.get().statics.get()) {
			if (member.meta.has(":enum")) {
				final value = stringValue(member.expr());
				if (value == null || values.contains(value)) {
					unsupported(field);
				}
				values.push(value);
				cases.push({values: [macro $v{value}], expr: access(path, member.name)});
			}
		}
		final message = "expected exactly " + sentenceList(values);
		final known:Expr = {expr: ESwitch(macro text, cases, macro null), pos: Context.currentPos()};
		final valueType = type.toComplexType();
		return macro(text, path) -> {
			final value:Null<$valueType> = $known;
			return nextjs.codec.Decode.orReject(value, path, $v{message});
		};
	}

	/** Calls the `parse(String):Null<T>` of a domain abstract. */
	static function parsedText(field:ClassField, definition:AbstractType):Expr {
		final message = switch definition.meta.extract(":codec.expected") {
			case [{params: [{expr: EConst(CString(text, _))}]}]: "expected " + text;
			case _:
				fail("NXHX-CODEC-DERIVE-RULE-0003",
					'`${definition.name}` needs a text for its decode error, for example `@:codec.expected("a lowercase id")` on the abstract.', field.pos);
		};
		final parse = access(typePath(definition), "parse");
		return macro(text, path) -> nextjs.codec.Decode.orReject($parse(text), path, $v{message});
	}

	/** True for the `parse` that Derive can call. A closed type with another `parse` fails, so Derive never skips its check. */
	static function hasParse(field:ClassField, definition:AbstractType):Bool {
		if (definition.impl == null) {
			return false;
		}
		for (member in definition.impl.get().statics.get()) {
			// A method on the value is also a static of the implementation class, with `this` as its first argument.
			if (member.name == "parse" && member.isPublic) {
				final callable = switch member.type.follow() {
					case TFun([{name: argument, opt: false, t: _.toString() => "String"}], TAbstract(_.get() => {name: "Null"}, [
						TAbstract(_.get() => {
							module: module,
							name: name
						}, [])
					])): argument != "this" && module == definition.module && name == definition.name;
					case _: false;
				};
				return callable || unsupported(field);
			}
		}
		return false;
	}

	static function typePath(definition:AbstractType):Expr {
		final path = definition.module.split(".");
		if (path[path.length - 1] != definition.name) {
			path.push(definition.name);
		}
		return macro $p{path};
	}

	static function access(target:Expr, name:String):Expr {
		return {expr: EField(target, name), pos: Context.currentPos()};
	}

	static function stringValue(expression:Null<TypedExpr>):Null<String> {
		return switch expression {
			case null: null;
			case {expr: TConst(TString(value))}: value;
			case {expr: TCast(inner, _) | TParenthesis(inner) | TMeta(_, inner)}: stringValue(inner);
			case _: null;
		};
	}

	static function sentenceList(values:Array<String>):String {
		return switch values {
			case [one]: one;
			case [first, second]: '$first or $second';
			case _: values.slice(0, -1).join(", ") + ", or " + values[values.length - 1];
		};
	}

	static function unsupported<T>(field:ClassField):T {
		return fail("NXHX-CODEC-DERIVE-FIELD-0002",
			'Derive cannot decode the field `${field.name}` of type ${field.type.toString()}. Use String with `@:codec.text`, Int, Bool, a public enum abstract over String, or a public abstract with `public static function parse(value:String):Null<T>`, or an Array of one of these; or write this decoder with Decoders or FormDataDecoder.',
			field.pos);
	}

	static function fail<T>(code:String, message:String, position:Position):T {
		return Context.fatalError('[$code] $message', position);
	}
	#end
}
