#if macro
import haxe.macro.Context;
import haxe.macro.Expr.Position;
import haxe.macro.Type.ClassField;
import nextjshx.client.ClientComponentMacro;

/**
 * Checks the decoded name position of a copied Client Component prop when the
 * typed field has none.
 *
 * Why: `ClientComponentMacro.namePosition` reads `namePos`, which Haxe 4.3's
 * `ClassField` typedef does not declare. Haxe sets it on every typed field, so
 * the client-components editor check covers a real field. This check gives a
 * field without it: the copy must get the position of the whole field, as
 * Haxe gives a macro field without a name position.
 */
function run():Void {
	final whole = Context.makePosition({file: "NamePositionCheck.hx", min: 10, max: 29});
	final field:ClassField = {
		name: "label",
		type: Context.getType("String"),
		isPublic: true,
		isExtern: false,
		isFinal: true,
		isAbstract: false,
		params: [],
		meta: {
			get: () -> [],
			extract: _ -> [],
			add: (_, _, _) -> {},
			remove: _ -> {},
			has: _ -> false
		},
		kind: FVar(AccNormal, AccNever),
		expr: () -> null,
		pos: whole,
		doc: null,
		overloads: {get: () -> [], toString: () -> "[]"}
	};
	final actual = Context.getPosInfos(@:privateAccess ClientComponentMacro.namePosition(field));
	final expected = Context.getPosInfos(whole);
	if (actual.file != expected.file || actual.min != expected.min || actual.max != expected.max) {
		Context.fatalError('A field without a name position got ${actual.file}:${actual.min}-${actual.max}; expected the whole field.', whole);
	}
}
#end
