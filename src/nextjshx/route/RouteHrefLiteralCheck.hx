package nextjshx.route;

#if macro
import haxe.macro.Context;
import haxe.macro.Expr;
import haxe.macro.Type;
import haxe.macro.TypedExprTools;
import nextjshx.compiler.MarkPosition.markPosition;

using Lambda;

/** One literal that a throwing segment encoder would certainly reject. */
private typedef LiteralFinding = {
	final message:String;
	final position:Position;
}

/** What one function body does with its locals. */
private typedef LocalFacts = {
	final initializers:Map<Int, TypedExpr>;
	final assigned:Map<Int, Bool>;
	final uses:Map<Int, Int>;
}

/** The module of the runtime encoders that generated `href()` companions call. */
private final SEGMENT_MODULE = "nextjs.route.RouteHrefSegment";

/** The locals that `RouteHrefMacro` declares for the params value and an optional catch-all. */
private final GENERATED_LOCAL = ~/^__nextRoute[0-9]+(?:Params|Optional)$/;

/** Class metadata that marks a class whose typed code this check has read. */
private final CHECKED_METADATA = ":nextjshx.routeHrefLiteralsChecked";

/** Why Next.js cannot route the value; the runtime errors of `RouteHrefSegment` give the same reasons. */
private final SEGMENT_REASON = 'Next.js does not route an empty, "." or ".." segment back to this page.';

private final CATCH_ALL_REASON = "a required catch-all route does not match an empty list.";

/** Bounds the chain of locals and fields that the check follows. */
private final MAX_DEPTH = 32;

private var installed = false;

/**
 * Rejects a literal href param value that Next.js cannot route.
 *
 * Why: the generated `href()` companions call `encodeSegment` and
 * `encodeCatchAll` in `nextjs.route.RouteHrefSegment`. They throw at run time
 * for an empty, `.` or `..` segment and for an empty required catch-all list.
 * When the value is a literal in the source, for example
 * `TodoPage.href({id: ".."})`, the call throws each time it runs. The mistake
 * is then a compile error at the literal, with the same code as the runtime
 * error.
 *
 * What: after typing, the check reads each call to those two encoders. It
 * reports `NXHX-ROUTE-HREF-VALUE-0001` at an empty, `.` or `..` string literal,
 * and `NXHX-ROUTE-HREF-VALUE-0002` at an empty array literal for a required
 * catch-all. Any other value keeps the runtime check. The `OrNull` encoders of
 * `hrefOrNull()` never throw, so the check does not read them.
 *
 * The check reads no condition. It also reports a call that a guard on the
 * same value never lets run: `final id = ""; id != "" ? TodoPage.href({id: id})
 * : null`, or an inline helper with that guard that is called with `""`. The
 * page Suspense check (`SuspenseBoundaryCheck`) has the same rule: it reports
 * a call in an `if (false)` branch. A guarded or untrusted value needs
 * `hrefOrNull()`, which applies the same rule and returns `null`, so it needs
 * no guard.
 *
 * How: a companion is inline, so Haxe copies its body to the call site, for
 * example `var params = new TodoParams("..")` and then
 * `encodeSegment("id", __nextRoute0Params.id)`. From the encoder argument, the
 * check follows only code that cannot change the value on the way:
 *
 * - a string local that is never assigned again (a string cannot change);
 * - an array or params local that is never assigned again, and that is a local
 *   that `RouteHrefMacro` declared or that no other code reads, so no other
 *   code can add an element or change a field first;
 * - a field of an object literal, or a `final` field of a class whose
 *   constructor stores one argument in it unchanged (a `@:structInit` params
 *   class);
 * - a `static final` field, also a module-level `final`, whose initializer is
 *   a string literal. The error then goes to the read of the field.
 *
 * It does not follow a function argument, a `static var`, a call, or any other
 * expression, so a reported literal reaches the encoder unchanged whenever the
 * call runs.
 *
 * A Haxe compilation server (`haxe --wait`, which editors use) keeps the typed
 * classes of earlier requests. After typing, compiler steps change that kept
 * code; for example, they replace a closure that is called at once with its
 * body. So the check reads a class only in the request that types it, and
 * then marks the class; it skips a marked class. A kept class passed the check
 * when it was typed. Display requests, such as a completion, type only part of
 * the program and skip the check; the build reports the mistake.
 */
function installRouteHrefLiteralCheck():Void {
	if (installed) {
		return;
	}
	installed = true;
	if (Context.defined("display")) {
		return;
	}
	Context.onAfterTyping(checkTypes);
}

private function checkTypes(types:Array<ModuleType>):Void {
	final findings:Array<LiteralFinding> = [];
	for (moduleType in types) {
		switch moduleType {
			case TClassDecl(reference):
				checkClass(reference.get(), findings);
			case TAbstract(reference):
				final implementation = reference.get().impl;
				if (implementation != null) {
					checkClass(implementation.get(), findings);
				}
			case _:
		}
	}
	// A fresh and a reused compilation list the types in different orders; both report in source order.
	findings.sort((left, right) -> {
		final leftInfos = Context.getPosInfos(left.position);
		final rightInfos = Context.getPosInfos(right.position);
		return leftInfos.file < rightInfos.file ? -1 : leftInfos.file > rightInfos.file ? 1 : leftInfos.min - rightInfos.min;
	});
	final reported = new Map<String, Bool>();
	for (finding in findings) {
		final infos = Context.getPosInfos(finding.position);
		final key = '${infos.file}:${infos.min}:${infos.max}:${finding.message}';
		if (!reported.exists(key)) {
			reported.set(key, true);
			// `reportError` does not stop the pass, so each literal gets its own error.
			Context.reportError(finding.message, finding.position);
		}
	}
}

private function checkClass(owner:ClassType, findings:Array<LiteralFinding>):Void {
	if (owner.isExtern || owner.meta.has(CHECKED_METADATA)) {
		return;
	}
	owner.meta.add(CHECKED_METADATA, [], markPosition());
	final fields = owner.statics.get().concat(owner.fields.get());
	if (owner.constructor != null) {
		fields.push(owner.constructor.get());
	}
	for (field in fields) {
		final expression = field.expr();
		if (expression != null) {
			checkBody(expression, findings);
		}
	}
	if (owner.init != null) {
		checkBody(owner.init, findings);
	}
}

private function checkBody(body:TypedExpr, findings:Array<LiteralFinding>):Void {
	final facts:LocalFacts = {initializers: new Map(), assigned: new Map(), uses: new Map()};
	collectFacts(body, facts);
	findEncoderCalls(body, facts, findings);
}

private function collectFacts(expression:TypedExpr, facts:LocalFacts):Void {
	switch expression.expr {
		case TVar(variable, initializer) if (initializer != null):
			facts.initializers.set(variable.id, initializer);
		case TLocal(variable):
			final uses = facts.uses.get(variable.id);
			facts.uses.set(variable.id, uses == null ? 1 : uses + 1);
		case TBinop(OpAssign | OpAssignOp(_), {expr: TLocal(variable)}, _) | TUnop(OpIncrement | OpDecrement, _, {expr: TLocal(variable)}):
			facts.assigned.set(variable.id, true);
		case _:
	}
	TypedExprTools.iter(expression, child -> collectFacts(child, facts));
}

private function findEncoderCalls(expression:TypedExpr, facts:LocalFacts, findings:Array<LiteralFinding>):Void {
	switch expression.expr {
		case TCall({expr: TField(_, FStatic(owner, field))}, arguments) if (owner.get().module == SEGMENT_MODULE):
			switch [field.get().name, arguments] {
				case ["encodeSegment", [{expr: TConst(TString(param))}, value]]:
					checkSegment(param, value, facts, findings);
				case [
					"encodeCatchAll",
					[{expr: TConst(TString(param))}, parts, {expr: TConst(TBool(required))}]
				]:
					checkCatchAll(param, parts, required, facts, findings);
				case _:
			}
		case _:
	}
	TypedExprTools.iter(expression, child -> findEncoderCalls(child, facts, findings));
}

private function checkSegment(param:String, value:TypedExpr, facts:LocalFacts, findings:Array<LiteralFinding>):Void {
	final literal = stringLiteral(value, facts, 0);
	if (literal == null) {
		return;
	}
	switch literal.expr {
		case TConst(TString(text)) if (text == "" || text == "." || text == ".."):
			final message = '[NXHX-ROUTE-HREF-VALUE-0001] Route param "$param" cannot be "$text": $SEGMENT_REASON Change the value to one that is not empty, "." or "..".';
			findings.push({message: message, position: literal.pos});
		case _:
	}
}

private function checkCatchAll(param:String, parts:TypedExpr, required:Bool, facts:LocalFacts, findings:Array<LiteralFinding>):Void {
	final list = arrayLiteral(parts, facts, 0);
	if (list == null) {
		return;
	}
	switch list.expr {
		case TArrayDecl(values):
			if (required && values.length == 0) {
				final message = '[NXHX-ROUTE-HREF-VALUE-0002] Route param "$param" needs at least one segment: $CATCH_ALL_REASON Add at least one segment to the list.';
				findings.push({message: message, position: list.pos});
			}
			for (value in values) {
				checkSegment(param, value, facts, findings);
			}
		case _:
	}
}

/**
 * Removes the wrappers that do not change a value: implicit casts, parentheses,
 * metadata, a block of one expression (Haxe types `final p:Params = {id: ".."}`
 * as `{new Params("..");}`), and Genes' presence proof.
 */
private function unwrap(expression:TypedExpr):TypedExpr {
	return switch expression.expr {
		case TCast(inner, null) | TParenthesis(inner) | TMeta(_, inner) | TBlock([inner]):
			unwrap(inner);
		case TCall({expr: TField(_, FStatic(owner, field))}, [inner]) if (isPresenceProof(owner.get(), field.get())):
			unwrap(inner);
		case _:
			expression;
	};
}

/** `Undefinable.assumePresent()` erases to this marker call, which returns its argument. */
private function isPresenceProof(owner:ClassType, field:ClassField):Bool {
	return owner.pack.join(".") == "genes.internal" && owner.name == "UndefinablePresentMarker" && field.name == "assumePresent";
}

/** The string literal that the value always is, or `null`. */
private function stringLiteral(value:TypedExpr, facts:LocalFacts, depth:Int):Null<TypedExpr> {
	if (depth > MAX_DEPTH) {
		return null;
	}
	final expression = unwrap(value);
	return switch expression.expr {
		case TConst(TString(_)):
			expression;
		case TLocal(variable):
			final initializer = stableInitializer(variable, facts, false);
			initializer == null ? null : stringLiteral(initializer, facts, depth + 1);
		case TField(_, FStatic(_, field)):
			staticLiteral(field.get(), expression.pos);
		case TField(record, access):
			final fieldValue = recordField(record, access, facts, depth + 1);
			fieldValue == null ? null : stringLiteral(fieldValue, facts, depth + 1);
		case _:
			null;
	};
}

/**
 * The string literal of a `static final` field, placed at the read `use`, or
 * `null`.
 *
 * A module-level `final` is such a field too. Haxe runs the initializer once,
 * no code can assign the field again, and a string cannot change, so each read
 * gets the literal. The check follows only an initializer that is the literal
 * itself: for an initializer that reads another field, the value depends on
 * the order in which the fields start. The error goes to the read, because the
 * declaration can be in another file and serve other calls. An array or an
 * object in such a field is not followed: other code can still change its
 * contents.
 */
private function staticLiteral(field:ClassField, use:Position):Null<TypedExpr> {
	if (!field.isFinal || !field.kind.match(FVar(AccNormal, _))) {
		return null;
	}
	final initializer = field.expr();
	if (initializer == null) {
		return null;
	}
	final literal = unwrap(initializer);
	return switch literal.expr {
		case TConst(TString(_)): {expr: literal.expr, pos: use, t: literal.t};
		case _: null;
	};
}

/** The array literal that the value always is, with no element added or changed, or `null`. */
private function arrayLiteral(value:TypedExpr, facts:LocalFacts, depth:Int):Null<TypedExpr> {
	if (depth > MAX_DEPTH) {
		return null;
	}
	final expression = unwrap(value);
	return switch expression.expr {
		case TArrayDecl(_):
			expression;
		case TLocal(variable):
			final initializer = stableInitializer(variable, facts, true);
			initializer == null ? null : arrayLiteral(initializer, facts, depth + 1);
		case TField(record, access):
			final fieldValue = recordField(record, access, facts, depth + 1);
			fieldValue == null ? null : arrayLiteral(fieldValue, facts, depth + 1);
		case _:
			null;
	};
}

/** The expression stored in one field of a params object that no other code can change, or `null`. */
private function recordField(record:TypedExpr, access:FieldAccess, facts:LocalFacts, depth:Int):Null<TypedExpr> {
	final name = switch access {
		case FInstance(_, _, field) | FAnon(field): field.get().name;
		case _: return null;
	};
	final literal = recordLiteral(record, facts, depth);
	return literal == null ? null : switch literal.expr {
		case TObjectDecl(fields):
			final match = fields.find(entry -> entry.name == name);
			match == null ? null : match.expr;
		case TNew(owner, _, arguments):
			constructorArgument(owner.get(), name, arguments);
		case _:
			null;
	};
}

/** The object literal or constructor call that a params value always is, or `null`. */
private function recordLiteral(value:TypedExpr, facts:LocalFacts, depth:Int):Null<TypedExpr> {
	if (depth > MAX_DEPTH) {
		return null;
	}
	final expression = unwrap(value);
	return switch expression.expr {
		case TObjectDecl(_) | TNew(_, _, _):
			expression;
		case TLocal(variable):
			final initializer = stableInitializer(variable, facts, true);
			initializer == null ? null : recordLiteral(initializer, facts, depth + 1);
		case _:
			null;
	};
}

/**
 * The initializer of a local that keeps its value, or `null`.
 *
 * The local must never be assigned again. A local that holds an array or an
 * object (`exclusive`) must also be one that `RouteHrefMacro` declared, or one
 * that only this read uses: then no other code can add an element or change a
 * field before the encoder reads it.
 */
private function stableInitializer(variable:TVar, facts:LocalFacts, exclusive:Bool):Null<TypedExpr> {
	if (facts.assigned.exists(variable.id)) {
		return null;
	}
	if (exclusive && !GENERATED_LOCAL.match(variable.name) && facts.uses.get(variable.id) != 1) {
		return null;
	}
	return facts.initializers.get(variable.id);
}

/**
 * The argument of `new Owner(...)` that ends up in the field `name`, or `null`.
 *
 * Haxe builds a `@:structInit` value such as `{id: ".."}` by calling the
 * constructor with the field values as arguments. The argument counts only
 * when the field is `final` and the constructor stores that one argument in it
 * unchanged, as `this.id = id`.
 */
private function constructorArgument(owner:ClassType, name:String, arguments:Array<TypedExpr>):Null<TypedExpr> {
	final field = owner.fields.get().find(entry -> entry.name == name);
	if (field == null || !field.isFinal || owner.constructor == null) {
		return null;
	}
	final constructor = owner.constructor.get().expr();
	final definition = constructor == null ? null : switch constructor.expr {
		case TFunction(value): value;
		case _: null;
	};
	if (definition == null) {
		return null;
	}
	final stored:Array<TypedExpr> = [];
	var changed = false;
	final assignedArguments = new Map<Int, Bool>();
	function scan(expression:TypedExpr):Void {
		switch expression.expr {
			case TBinop(OpAssign, {expr: TField({expr: TConst(TThis)}, FInstance(_, _, target))}, value) if (target.get().name == name):
				stored.push(value);
			case TBinop(OpAssignOp(_), {expr: TField({expr: TConst(TThis)}, FInstance(_, _, target))}, _) if (target.get().name == name):
				changed = true;
			case TBinop(OpAssign | OpAssignOp(_), {expr: TLocal(variable)}, _) | TUnop(OpIncrement | OpDecrement, _, {expr: TLocal(variable)}):
				assignedArguments.set(variable.id, true);
			case _:
		}
		TypedExprTools.iter(expression, scan);
	}
	scan(definition.expr);
	if (changed || stored.length != 1) {
		return null;
	}
	final source = switch unwrap(stored[0]).expr {
		case TLocal(variable): variable;
		case _: return null;
	};
	if (assignedArguments.exists(source.id)) {
		return null;
	}
	for (index in 0...definition.args.length) {
		if (definition.args[index].v.id == source.id) {
			return index < arguments.length ? arguments[index] : null;
		}
	}
	return null;
}
#end
