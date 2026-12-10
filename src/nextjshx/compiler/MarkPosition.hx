package nextjshx.compiler;

#if macro
import haxe.macro.Context;
import haxe.macro.Expr;

/**
 * The position of a class mark and of each value in it.
 *
 * Why: some NextJsHx checks and plans keep facts as metadata on a class (a
 * mark), because a Haxe compilation server (`haxe --wait`, which editors use)
 * keeps the classes of earlier requests together with their metadata. For a
 * completion, hover, or definition request, Haxe also looks at the metadata of
 * each class in the file under the cursor: a metadata entry or value whose
 * position holds the cursor answers the request. Haxe compares only the
 * offsets of that position, not its file. So a mark at the position of its
 * class, a field, or a call answered requests inside that code, for example
 * inside HXX markup: with the list of compiler metadata names, with the hover
 * `Literal null`, or with no definition.
 *
 * What: each mark entry and each value in it uses `markPosition`, which holds
 * no offset, so it answers no request. Haxe gives the same empty position to
 * the metadata that the compiler adds itself. A mark that must keep a source
 * position, for example the call that a diagnostic points at, keeps it as a
 * value: `positionValue` writes its file and offsets as constants, and
 * `markedPosition` reads back the same position.
 *
 * The metadata that NextJsHx adds for a later compiler step uses
 * `markPosition` too: `:keep` for dead-code elimination, and
 * `:genes.moduleFunction` and `:genes.moduleValue` with their binding name for
 * genes-ts. At the position of the annotation, `:keep` answered a hover on the
 * annotation itself. At the position of the field, a genes-ts request answered
 * every request inside the function, also inside its markup: a hover with the
 * literal binding name (`Literal "render"`), or a completion with the list of
 * metadata names. Dead-code elimination reads only the name of `:keep`.
 * genes-ts reads the position of a request only for a diagnostic about the
 * request, and NextJsHx makes each request well-formed; the diagnostic still
 * names the class and the field. A request whose name another binding of the
 * module has, NextJsHx reports first, at the class or the Hook (see
 * `ReactAnalyzerFunctionMacro.moduleBindings`).
 */
function markPosition():Position {
	return Context.makePosition({min: -1, max: -1, file: "?"});
}

/** A value of a mark, at `markPosition`. */
function markValue(definition:ExprDef):Expr {
	return {expr: definition, pos: markPosition()};
}

/** A text value of a mark. */
function markText(value:String):Expr {
	return markValue(EConst(CString(value, DoubleQuotes)));
}

/** A source position as a value of a mark: its file, start, and end. `markedPosition` reads it back. */
function positionValue(position:Position):Expr {
	final infos = Context.getPosInfos(position);
	return markValue(EArrayDecl([
		markText(infos.file),
		markValue(EConst(CInt(Std.string(infos.min)))),
		markValue(EConst(CInt(Std.string(infos.max))))
	]));
}

/** The position that `positionValue` wrote, or `null` for a value of another shape, which it did not write. */
function markedPosition(value:Expr):Null<Position> {
	switch value.expr {
		case EArrayDecl([
			{expr: EConst(CString(file, _))},
			{expr: EConst(CInt(min, _))},
			{expr: EConst(CInt(max, _))}
		]):
			final start = Std.parseInt(min);
			final end = Std.parseInt(max);
			return start == null || end == null ? null : Context.makePosition({min: start, max: end, file: file});
		case _:
			return null;
	}
}
#end
