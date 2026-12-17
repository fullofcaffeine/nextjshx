package nextjshx.client;

#if macro
import haxe.macro.Compiler;
import haxe.macro.Context;
import haxe.macro.Expr;
import haxe.macro.Type.ClassField;
import haxe.macro.Type.ClassType;
import nextjshx.compiler.MarkPosition.markPosition;
import nextjshx.compiler.MarkPosition.markText;

using Lambda;

/**
 * A module function that this macro asks genes-ts for: its name, the words
 * that name the React function in a diagnostic, and where the diagnostic
 * points.
 */
private typedef AnalyzerRequest = {
	final name:String;
	final subject:String;
	final position:Position;
}
#end

/**
 * Adds framework-neutral compiler metadata to reviewed Haxe React bodies.
 *
 * A Hook is marked with genes.react's `@:genes.reactHook`. This macro, not
 * `genes.react.ReactAnalyzerFunctionMacro`, turns its body into a module
 * function, for two reasons. genes.react names a component only from an
 * uppercase `@:genes.reactComponent` function, but a Client Component renders
 * from `render` and needs the name `<Type>Component`. And genes.react gives its
 * request the position of the field, which answers editor questions inside the
 * function; this macro gives it the empty position of MarkPosition.hx and
 * checks the name first (`moduleBindings`).
 */
class ReactAnalyzerFunctionMacro {
	#if macro
	static inline final CLIENT_COMPONENT_METADATA = ":next.clientComponent";
	static inline final HOOK_METADATA = ":genes.reactHook";
	static inline final MODULE_FUNCTION_METADATA = ":genes.moduleFunction";
	static inline final MODULE_VALUE_METADATA = ":genes.moduleValue";
	static var installed:Bool = false;

	static function fail<T>(code:String, message:String, position:Position):T {
		return Context.fatalError('[$code] $message', position);
	}

	static function fullTypeName(type:ClassType):String {
		final primaryTypeName = type.pack.concat([type.name]).join(".");
		return type.module == primaryTypeName ? primaryTypeName : '${type.module}.${type.name}';
	}

	static function isModuleFields(type:ClassType):Bool {
		return switch type.kind {
			#if (haxe_ver >= 4.2)
			case KModuleFields(_): true;
			#end
			case _: false;
		};
	}

	/** The Haxe name of the owner of a field: its module for a module-level field. */
	static function ownerName(type:ClassType):String {
		return isModuleFields(type) ? type.module : fullTypeName(type);
	}

	static function hasAccess(field:Field, access:Access):Bool {
		return field.access != null && field.access.contains(access);
	}

	static function hookRequest(type:ClassType, name:String, position:Position):AnalyzerRequest {
		return {name: name, subject: 'Haxe-authored Hook ${ownerName(type)}.$name', position: position};
	}

	static function renderRequest(type:ClassType):AnalyzerRequest {
		return {name: type.name + "Component", subject: 'The render function of Client Component ${fullTypeName(type)}', position: type.pos};
	}

	/** The name that a module-function or module-value request on `field` asks genes-ts for, or `null`. */
	static function requestedName(field:ClassField):Null<String> {
		for (metadata in [MODULE_FUNCTION_METADATA, MODULE_VALUE_METADATA]) {
			switch field.meta.extract(metadata) {
				case [{params: [{expr: EConst(CString(name, _))}]}]:
					return name;
				case _:
			}
		}
		return null;
	}

	/** The request that this macro added to `field` of `owner` in an earlier build, or `null`. */
	static function earlierRequest(owner:ClassType, field:ClassField):Null<AnalyzerRequest> {
		final name = requestedName(field);
		if (name == null) {
			return null;
		}
		if (field.meta.has(HOOK_METADATA)) {
			return hookRequest(owner, field.name, field.pos);
		}
		return field.name == "render" && owner.meta.has(CLIENT_COMPONENT_METADATA) ? renderRequest(owner) : null;
	}

	static function failCollision(request:AnalyzerRequest, module:String, existing:String):Void {
		fail("NXHX-REACT-ANALYZER-COLLISION-0007",
			'${request.subject} becomes the module-level function ${request.name}, which React\'s analyzers check, but module $module already declares $existing. Rename one of them, or move one of them to another module.',
			request.position);
	}

	/**
	 * The names that the module of `type` already gives to JavaScript bindings
	 * outside `type`, each with the words that name it in a diagnostic.
	 *
	 * Why: genes-ts emits one JavaScript module for each Haxe module. Each of
	 * its types, public module-level fields, and module-function or
	 * module-value requests is one binding there, and genes-ts rejects a
	 * request with the name of another binding
	 * (GENES-MODULE-FUNCTION-COLLISION-005). The requests of this macro have
	 * the empty position of MarkPosition.hx, so that error names no file or
	 * line. For example, a `typedef SortableTodoRowComponent` beside the Client
	 * Component `SortableTodoRow` had that error. So this macro checks the
	 * names first and points at the Client Component or the Hook.
	 *
	 * What: the classes, interfaces, enums, and typedefs of the module, except
	 * extern classes and enums, which genes-ts does not emit, and the public
	 * module-level fields and the requests of the classes that Haxe built
	 * before `type`. Haxe builds the classes of a module one after another, so
	 * `checkModuleFields` checks a module-level field that Haxe builds after a
	 * request.
	 *
	 * A class, interface, or enum counts even when nothing uses it. genes-ts
	 * rejects it only when dead-code elimination keeps it, so an unused one
	 * builds there, and the first use of it, in any module, breaks the build.
	 * This check does not depend on dead-code elimination: the module gives the
	 * same verdict whether or not the type is used.
	 *
	 * An abstract does not count. genes-ts erases it to its underlying type,
	 * for example `string`, so it gives the module no binding. Only the
	 * implementation class of an abstract with a method that is not inline is
	 * a binding (with the abstract's name), and that one stays the genes-ts
	 * check.
	 *
	 * Names that only genes-ts makes also stay its check, for example the name
	 * of an imported class: a Client Component `Name` that imports a class
	 * `NameComponent` gets GENES-MODULE-FUNCTION-COLLISION-005. That error has
	 * no file or line until genes-ts falls back to the position of the field
	 * when a request has none, which is tracked as a separate genes-ts change.
	 */
	static function moduleBindings(type:ClassType):Map<String, String> {
		final bindings = new Map<String, String>();
		for (moduleType in Context.getModule(type.module)) {
			switch moduleType {
				case TInst(_.get() => other, _) if (other.name != type.name):
					// The class of the module-level fields is no binding, and the implementation class of an abstract stays the genes-ts check.
					if (!other.isExtern && !isModuleFields(other) && !other.kind.match(KAbstractImpl(_))) {
						bindings.set(other.name, '${other.isInterface ? "interface" : "class"} ${other.name}');
					}
					for (field in other.statics.get()) {
						final name = requestedName(field);
						if (isModuleFields(other) && field.isPublic) {
							bindings.set(field.name, 'module-level field ${field.name}');
						} else if (name != null) {
							bindings.set(name, 'module-level function $name for ${other.name}.${field.name}');
						}
					}
				case TEnum(_.get() => other, _) if (!other.isExtern):
					bindings.set(other.name, 'enum ${other.name}');
				case TType(_.get() => other, _):
					bindings.set(other.name, 'typedef ${other.name}');
				case _:
			}
		}
		return bindings;
	}

	/**
	 * Fails when a public module-level field of this build has the name of a
	 * request that this macro added to another class of the module before.
	 * `moduleBindings` checks the other order.
	 */
	static function checkModuleFields(type:ClassType, fields:Array<Field>):Void {
		final names = [for (field in fields) if (!hasAccess(field, APrivate)) field.name];
		for (moduleType in Context.getModule(type.module)) {
			switch moduleType {
				case TInst(_.get() => other, _) if (other.name != type.name):
					for (field in other.statics.get()) {
						final request = earlierRequest(other, field);
						if (request != null && names.contains(request.name)) {
							failCollision(request, type.module, 'module-level field ${request.name}');
						}
					}
				case _:
			}
		}
	}

	/**
	 * Makes a reviewed React body visible to ordinary JavaScript analyzers.
	 *
	 * The marker is compiler plumbing, not application-facing ceremony:
	 * genes-ts moves the typed body to one genuine module function while keeping
	 * the static Haxe method as the same callable value. NextJsHx supplies the
	 * React-significant name: the Hook's own name, or `<Type>Component` for the
	 * render function of a Client Component.
	 */
	static function markModuleFunction(type:ClassType, field:Field, request:AnalyzerRequest):Void {
		final metadata = field.meta == null ? [] : field.meta;
		if (metadata.exists(entry -> entry.name == MODULE_FUNCTION_METADATA)) {
			fail("NXHX-REACT-ANALYZER-0006",
				'${field.name} must not declare @:genes.moduleFunction directly; NextJsHx derives the analyzer-visible React function name.', field.pos);
		}
		final existing = moduleBindings(type).get(request.name);
		if (existing != null) {
			failCollision(request, type.module, existing);
		}
		// No position, so that the request answers no editor question inside the function (see MarkPosition.hx).
		metadata.push({name: MODULE_FUNCTION_METADATA, params: [markText(request.name)], pos: markPosition()});
		field.meta = metadata;
	}

	static function markHaxeHooks(type:ClassType, fields:Array<Field>):Void {
		if (type.isExtern || type.isInterface) {
			return;
		}
		for (field in fields) {
			final metadata = field.meta == null ? [] : field.meta;
			if (!metadata.exists(entry -> entry.name == HOOK_METADATA)) {
				continue;
			}
			switch field.kind {
				case FFun(method) if (method.expr != null):
					// genes.react also accepts a module-level Hook. NextJsHx does not emit one yet (nxhx-s8y.3.3), so it says so here.
					if (isModuleFields(type)) {
						fail("NXHX-REACT-ANALYZER-0006",
							'Haxe-authored Hook ${type.module}.${field.name} is a module-level function. NextJsHx does not emit a module-level Hook yet; declare it as a public static method of a class.',
							field.pos);
					}
					if (!hasAccess(field, APublic) || !hasAccess(field, AStatic)) {
						fail("NXHX-REACT-ANALYZER-0006",
							'Haxe-authored Hook ${fullTypeName(type)}.${field.name} must be public static so its checked body can be emitted as an analyzer-visible module function.',
							field.pos);
					}
					markModuleFunction(type, field, hookRequest(type, field.name, field.pos));
				case _:
			}
		}
	}

	static function markClientRender(type:ClassType, fields:Array<Field>):Void {
		if (type.isExtern || type.isInterface || !type.meta.has(CLIENT_COMPONENT_METADATA)) {
			return;
		}
		final renders = fields.filter(field -> field.name == "render");
		if (renders.length != 1) {
			return;
		}
		final render = renders[0];
		switch render.kind {
			case FFun(method) if (method.expr != null && hasAccess(render, APublic) && hasAccess(render, AStatic)):
				markModuleFunction(type, render, renderRequest(type));
			case _:
		}
	}

	public static function install():Void {
		if (installed) {
			return;
		}
		installed = true;
		Compiler.addGlobalMetadata("", "@:build(nextjshx.client.ReactAnalyzerFunctionMacro.build())", true, true, false);
	}

	public static function build():Array<Field> {
		final fields = Context.getBuildFields();
		final localClass = Context.getLocalClass();
		if (localClass == null) {
			return fields;
		}
		final type = localClass.get();
		markHaxeHooks(type, fields);
		markClientRender(type, fields);
		if (isModuleFields(type)) {
			checkModuleFields(type, fields);
		}
		return fields;
	}
	#end
}
