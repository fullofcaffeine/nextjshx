package nextjshx.adapter;

#if macro
import haxe.io.Path;
import haxe.io.Bytes;
import haxe.macro.Context;
import haxe.macro.Expr;
import haxe.macro.PositionTools;
import haxe.macro.Type.ClassType;
import haxe.macro.Type.ModuleType;
#if nextjshx_genes_compiler_data
import genes.tooling.CompilerData.writeUtf8;
#end
import nextjshx.adapter.AdapterConfig.AdapterConfigValue;
import nextjshx.adapter.AdapterExport.AdapterExportKind;
import nextjshx.boundary.EnvironmentBoundaryMacro;
import nextjshx.compiler.MarkPosition.markPosition;
import nextjshx.compiler.MarkPosition.markText;
import nextjshx.compiler.MarkPosition.markValue;
import nextjshx.compiler.MarkPosition.markedPosition;
import nextjshx.compiler.MarkPosition.positionValue;
import sys.FileSystem;
import sys.io.File;

using StringTools;

/** Macro-facing input captured before an immutable adapter intent is created. */
typedef AdapterIntentRegistration = {
	var kind:AdapterKind;
	var sourceType:String;
	var sourceField:String;
	var typePosition:Position;
	var fieldPosition:Position;
	var metadataPosition:Position;
	var segmentPath:String;
	var targetPath:String;
	var implementation:AdapterImplementation;
	var ?sideEffectImports:Array<String>;
	var imports:Array<AdapterImport>;
	var directives:Array<String>;
	var exports:Array<AdapterExport>;
	var config:Array<AdapterConfig>;
}

private typedef RegisteredIntent = {
	final intent:AdapterIntent;
	final diagnosticPosition:Position;
}
#end

/**
 * Collects, validates, and emits adapter intent during Haxe compilation.
 *
 * Why: build macros run while individual declarations are typed, but adapter
 * collisions and deterministic ordering can only be decided with the complete
 * set. Writing convention files from each macro would make partial output and
 * discovery order observable.
 *
 * What: later NextJsHx build macros call `register` with typed source positions
 * and literal-only intent. `install` schedules one after-typing finalization
 * pass that canonicalizes nested collections, rejects duplicate targets, and
 * emits a versioned JSON plan.
 *
 * How: the registry stores data only. It never evaluates a Haxe field, renders
 * an adapter, or mutates the App Router tree. Publication and ownership remain
 * separate tooling phases. A Haxe compilation server (`haxe --wait`, which
 * editors use) keeps the typed modules of earlier requests and runs build
 * macros only for the modules that it types again, so a kept class registers
 * nothing. The finalization pass therefore also writes each registration as
 * metadata on the class that made it, which a kept class keeps, and reads the
 * metadata of every class that registered nothing in this request. A fresh
 * build reads no metadata, so its plan and diagnostics do not change. The
 * metadata keeps the source positions as values and has no position of its
 * own, so that it answers no editor request; see `MarkPosition`.
 */
class AdapterPlanRegistry {
	#if macro
	public static inline final OUTPUT_DEFINE:String = "nextjshx.adapter-plan-output";
	public static inline final COMPILER_DATA_ID:String = "nextjshx.adapter-plan";
	static inline final COMPILER_DATA_DEFINE:String = "genes.tooling.compiler-data";

	/** Class metadata that keeps one registration of the class for a later request; see `keepRegistrations`. */
	static inline final INTENT_METADATA:String = ":nextjshx.adapterIntent";

	static var installed:Bool = false;
	static var registrations:Array<AdapterIntentRegistration> = [];

	/** The registrations of this request by the class whose macro made them; see `classKey`. */
	static var classRegistrations = new Map<String, Array<AdapterIntentRegistration>>();

	static var generation:Int = 0;
	static var projectRoot:String = "";

	static function fail(code:String, message:String, position:Position):Void {
		Context.error('[$code] $message', position);
	}

	static function compareString(left:String, right:String):Int {
		final leftBytes = Bytes.ofString(left);
		final rightBytes = Bytes.ofString(right);
		final sharedLength = leftBytes.length < rightBytes.length ? leftBytes.length : rightBytes.length;
		for (index in 0...sharedLength) {
			final difference = leftBytes.get(index) - rightBytes.get(index);
			if (difference != 0) {
				return difference;
			}
		}
		return leftBytes.length - rightBytes.length;
	}

	static function kindNamed(name:String):Null<AdapterKind> {
		return switch name {
			case "page": AdapterKind.Page;
			case "layout": AdapterKind.Layout;
			case "loading": AdapterKind.Loading;
			case "error": AdapterKind.Error;
			case "not-found": AdapterKind.NotFound;
			case "default": AdapterKind.DefaultFallback;
			case "route-handler": AdapterKind.RouteHandler;
			case "client-component": AdapterKind.ClientComponent;
			case "react-hook": AdapterKind.ReactHook;
			case "server-function": AdapterKind.ServerFunction;
			case "cache-function": AdapterKind.CacheFunction;
			case "proxy": AdapterKind.Proxy;
			case "mdx-components": AdapterKind.MdxComponents;
			case _: null;
		};
	}

	static function canonicalKind(value:AdapterKind, position:Position):AdapterKind {
		final name:String = value;
		final kind = kindNamed(name);
		if (kind == null) {
			fail("NXHX-PLAN-KIND-0001", 'Unsupported adapter kind "$name".', position);
			return AdapterKind.Page;
		}
		return kind;
	}

	static function normalizedSlashes(value:String):String {
		return Path.normalize(value).split("\\").join("/");
	}

	static function portableSourcePath(value:String, position:Position):String {
		final absolute = normalizedSlashes(FileSystem.fullPath(Path.isAbsolute(value) ? value : Path.join([projectRoot, value])));
		final normalizedRoot = normalizedSlashes(FileSystem.fullPath(projectRoot));
		final prefix = normalizedRoot + "/";
		if (!absolute.startsWith(prefix)) {
			fail("NXHX-PLAN-SOURCE-0001",
				'The adapter source "$value" is outside the configured project root. Compile from the workspace root or configure discovery before registering the declaration.',
				position);
		}
		return absolute.substr(prefix.length);
	}

	static function sourcePosition(position:Position):AdapterSourcePosition {
		final location = PositionTools.toLocation(position);
		return new AdapterSourcePosition(portableSourcePath(location.file.toString(), position), location.range.start.line, location.range.start.character,
			location.range.end.line, location.range.end.character);
	}

	static function validateRelativePath(value:String, label:String, allowEmpty:Bool, position:Position):String {
		if (value == "" && allowEmpty) {
			return value;
		}
		if (value == "" || value != value.split("\\").join("/") || Path.isAbsolute(value)) {
			fail("NXHX-PLAN-PATH-0001", '$label "$value" must be a non-absolute, slash-normalized path relative to the discovered App Router root.', position);
		}
		final parts = value.split("/");
		for (part in parts) {
			if (part == "" || part == "." || part == "..") {
				fail("NXHX-PLAN-PATH-0001", '$label "$value" contains an empty, current-directory, or parent-directory segment.', position);
			}
		}
		return parts.join("/");
	}

	static function requireText(value:String, label:String, position:Position):String {
		if (StringTools.trim(value) == "") {
			fail("NXHX-PLAN-VALUE-0001", '$label must be a non-empty string.', position);
		}
		return value;
	}

	static function canonicalImports(values:Array<AdapterImport>, position:Position):Array<AdapterImport> {
		final result = values.copy();
		final seen = new Map<String, Bool>();
		for (value in result) {
			requireText(value.modulePath, "Adapter import module", position);
			requireText(value.symbol, "Adapter import symbol", position);
			if (value.alias != null) {
				requireText(value.alias, "Adapter import alias", position);
			}
			final alias = value.alias == null ? "" : value.alias;
			final key = '${value.modulePath}\x00${value.symbol}\x00$alias\x00${value.typeOnly}';
			if (seen.exists(key)) {
				fail("NXHX-PLAN-IMPORT-0001", 'Adapter import ${value.symbol} from "${value.modulePath}" is duplicated.', position);
			}
			seen.set(key, true);
		}
		result.sort((left, right) -> {
			final leftAlias = left.alias == null ? "" : left.alias;
			final rightAlias = right.alias == null ? "" : right.alias;
			final leftKey = '${left.modulePath}\x00${left.symbol}\x00$leftAlias\x00${left.typeOnly}';
			final rightKey = '${right.modulePath}\x00${right.symbol}\x00$rightAlias\x00${right.typeOnly}';
			return compareString(leftKey, rightKey);
		});
		return result;
	}

	/**
	 * Keeps binding-free module requests in authored order.
	 *
	 * Unlike named imports, these requests may affect CSS cascade order, so the
	 * registry validates and copies them without sorting. The Page/Layout macro
	 * owns the narrower rule that only reviewed CSS requests enter this array.
	 */
	static function canonicalSideEffectImports(values:Null<Array<String>>, position:Position):Array<String> {
		if (values == null) {
			return [];
		}
		final result = values.copy();
		final seen = new Map<String, Bool>();
		for (value in result) {
			requireText(value, "Adapter side-effect import module", position);
			if (seen.exists(value)) {
				fail("NXHX-PLAN-SIDE-EFFECT-IMPORT-0001", 'Adapter side-effect import "$value" is duplicated.', position);
			}
			seen.set(value, true);
		}
		return result;
	}

	static function canonicalDirectives(values:Array<String>, position:Position):Array<String> {
		final result = values.copy();
		final seen = new Map<String, Bool>();
		for (value in result) {
			requireText(value, "Adapter directive", position);
			if (seen.exists(value)) {
				fail("NXHX-PLAN-DIRECTIVE-0001", 'Adapter directive "$value" is duplicated.', position);
			}
			seen.set(value, true);
		}
		return result;
	}

	static function canonicalExports(values:Array<AdapterExport>, position:Position):Array<AdapterExport> {
		final result = values.copy();
		final seen = new Map<String, Bool>();
		for (value in result) {
			requireText(value.name, "Adapter export name", position);
			requireText(value.sourceField, "Adapter export source field", position);
			requireText(value.signature, "Adapter export signature", position);
			if ((value.kind == AdapterExportKind.Default) != (value.name == "default")) {
				fail("NXHX-PLAN-EXPORT-0001", 'Adapter export "${value.name}" has an inconsistent ${value.kind} kind.', position);
			}
			if (seen.exists(value.name)) {
				fail("NXHX-PLAN-EXPORT-0001", 'Adapter export "${value.name}" is duplicated.', position);
			}
			seen.set(value.name, true);
		}
		result.sort((left, right) -> {
			final leftRank = left.kind == AdapterExportKind.Default ? "0" : "1";
			final rightRank = right.kind == AdapterExportKind.Default ? "0" : "1";
			return compareString('$leftRank\x00${left.name}', '$rightRank\x00${right.name}');
		});
		return result;
	}

	static function copiedConfigValue(value:AdapterConfigValue, position:Position):AdapterConfigValue {
		return switch value {
			case StringValue(value):
				requireText(value, "Adapter config string", position);
				StringValue(value);
			case IntegerValue(value):
				IntegerValue(value);
			case BooleanValue(value):
				BooleanValue(value);
			case StringArrayValue(values):
				final copied = values.copy();
				for (entry in copied) {
					requireText(entry, "Adapter config string-array entry", position);
				}
				StringArrayValue(copied);
		};
	}

	static function canonicalConfig(values:Array<AdapterConfig>, position:Position):Array<AdapterConfig> {
		final result:Array<AdapterConfig> = [];
		final seen = new Map<String, Bool>();
		for (value in values) {
			requireText(value.name, "Adapter config name", position);
			if (seen.exists(value.name)) {
				fail("NXHX-PLAN-CONFIG-0001", 'Adapter config "${value.name}" is duplicated.', position);
			}
			seen.set(value.name, true);
			result.push(new AdapterConfig(value.name, copiedConfigValue(value.value, position)));
		}
		result.sort((left, right) -> compareString(left.name, right.name));
		return result;
	}

	static function canonicalIntent(registration:AdapterIntentRegistration):RegisteredIntent {
		final position = registration.metadataPosition;
		final kind = canonicalKind(registration.kind, position);
		final sourceType = requireText(registration.sourceType, "Adapter source type", position);
		final sourceField = requireText(registration.sourceField, "Adapter source field", position);
		final segmentPath = validateRelativePath(registration.segmentPath, "Adapter segment path", true, position);
		final targetPath = validateRelativePath(registration.targetPath, "Adapter target path", false, position);
		requireText(registration.implementation.modulePath, "Adapter implementation module", position);
		requireText(registration.implementation.symbol, "Adapter implementation symbol", position);
		final source = new AdapterSource(sourceType, sourceField, sourcePosition(registration.typePosition), sourcePosition(registration.fieldPosition),
			sourcePosition(registration.metadataPosition));
		return {
			intent: new AdapterIntent(kind, source, segmentPath, targetPath,
				new AdapterImplementation(registration.implementation.modulePath, registration.implementation.symbol),
				canonicalSideEffectImports(registration.sideEffectImports, position), canonicalImports(registration.imports, position),
				canonicalDirectives(registration.directives, position), canonicalExports(registration.exports, position),
				canonicalConfig(registration.config, position)),
			diagnosticPosition: position
		};
	}

	static function ensureDirectory(directory:String):Void {
		if (directory == "" || FileSystem.exists(directory)) {
			return;
		}
		ensureDirectory(Path.directory(directory));
		FileSystem.createDirectory(directory);
	}

	static function classKey(type:ClassType):String {
		return '${type.module}\x00${type.name}';
	}

	/** `null`, for a missing import alias. */
	static function nullExpr():Expr {
		return markValue(EConst(CIdent("null")));
	}

	static function flagExpr(value:Bool):Expr {
		return markValue(EConst(CIdent(value ? "true" : "false")));
	}

	static function listExpr(values:Array<Expr>):Expr {
		return markValue(EArrayDecl(values));
	}

	static function configExpr(value:AdapterConfigValue):Expr {
		final call = (name:String, argument:Expr) -> markValue(ECall(markValue(EConst(CIdent(name))), [argument]));
		return switch value {
			case StringValue(text): call("StringValue", markText(text));
			case IntegerValue(number): call("IntegerValue", markValue(EConst(CInt(Std.string(number)))));
			case BooleanValue(flag): call("BooleanValue", flagExpr(flag));
			case StringArrayValue(texts): call("StringArrayValue", listExpr([for (text in texts) markText(text)]));
		};
	}

	/**
	 * The metadata parameters of one registration; `markedIntent` reads them
	 * back. Every parameter has the empty position of a mark, so that no editor
	 * request finds it, and the three source positions are values.
	 */
	static function intentMark(registration:AdapterIntentRegistration):Array<Expr> {
		final sideEffectImports = registration.sideEffectImports == null ? [] : registration.sideEffectImports;
		return [
			markText(registration.kind),
			markText(registration.sourceType),
			markText(registration.sourceField),
			positionValue(registration.typePosition),
			positionValue(registration.fieldPosition),
			positionValue(registration.metadataPosition),
			markText(registration.segmentPath),
			markText(registration.targetPath),
			markText(registration.implementation.modulePath),
			markText(registration.implementation.symbol),
			listExpr([for (value in sideEffectImports) markText(value)]),
			listExpr([
				for (value in registration.imports)
					listExpr([
						markText(value.modulePath),
						markText(value.symbol),
						value.alias == null ? nullExpr() : markText(value.alias),
						flagExpr(value.typeOnly)
					])
			]),
			listExpr([for (value in registration.directives) markText(value)]),
			listExpr([
				for (value in registration.exports)
					listExpr([
						markText(value.kind),
						markText(value.name),
						markText(value.sourceField),
						markText(value.signature)
					])
			]),
			listExpr([
				for (value in registration.config)
					listExpr([markText(value.name), configExpr(value.value)])
			])
		];
	}

	/** The values of a metadata list, or `null` for a list of another shape. */
	static function markedList<T>(value:Expr, read:Expr->Null<T>):Null<Array<T>> {
		switch value.expr {
			case EArrayDecl(entries):
				final result:Array<T> = [];
				for (entry in entries) {
					final decoded = read(entry);
					if (decoded == null) {
						return null;
					}
					result.push(decoded);
				}
				return result;
			case _:
				return null;
		}
	}

	static function markedText(value:Expr):Null<String> {
		return switch value.expr {
			case EConst(CString(text, _)): text;
			case _: null;
		};
	}

	static function markedImport(value:Expr):Null<AdapterImport> {
		return switch value.expr {
			case EArrayDecl([
				{expr: EConst(CString(modulePath, _))},
				{expr: EConst(CString(symbol, _))},
				{expr: EConst(CIdent("null"))},
				{expr: EConst(CIdent(flag = "true" | "false"))}
			]):
				new AdapterImport(modulePath, symbol, null, flag == "true");
			case EArrayDecl([
				{expr: EConst(CString(modulePath, _))},
				{expr: EConst(CString(symbol, _))},
				{expr: EConst(CString(alias, _))},
				{expr: EConst(CIdent(flag = "true" | "false"))}
			]):
				new AdapterImport(modulePath, symbol, alias, flag == "true");
			case _: null;
		};
	}

	static function markedExport(value:Expr):Null<AdapterExport> {
		return switch value.expr {
			case EArrayDecl([
				{expr: EConst(CString(kind = "default" | "named", _))},
				{expr: EConst(CString(name, _))},
				{expr: EConst(CString(sourceField, _))},
				{expr: EConst(CString(signature, _))}
			]):
				new AdapterExport(kind == "default" ? AdapterExportKind.Default : AdapterExportKind.Named, name, sourceField, signature);
			case _: null;
		};
	}

	static function markedConfigValue(value:Expr):Null<AdapterConfigValue> {
		return switch value.expr {
			case ECall({expr: EConst(CIdent("StringValue"))}, [{expr: EConst(CString(text, _))}]):
				StringValue(text);
			case ECall({expr: EConst(CIdent("IntegerValue"))}, [{expr: EConst(CInt(digits, _))}]):
				final number = Std.parseInt(digits);
				number == null ? null : IntegerValue(number);
			case ECall({expr: EConst(CIdent("BooleanValue"))}, [{expr: EConst(CIdent(flag = "true" | "false"))}]):
				BooleanValue(flag == "true");
			case ECall({expr: EConst(CIdent("StringArrayValue"))}, [texts]):
				final values = markedList(texts, markedText);
				values == null ? null : StringArrayValue(values);
			case _: null;
		};
	}

	static function markedConfig(value:Expr):Null<AdapterConfig> {
		return switch value.expr {
			case EArrayDecl([{expr: EConst(CString(name, _))}, configValue]):
				final decoded = markedConfigValue(configValue);
				decoded == null ? null : new AdapterConfig(name, decoded);
			case _: null;
		};
	}

	/** The registration that `intentMark` wrote, or `null` for metadata of another shape, which this class did not write. */
	static function markedIntent(entry:MetadataEntry):Null<AdapterIntentRegistration> {
		return switch entry.params {
			case [
				{expr: EConst(CString(kindName, _))},
				{expr: EConst(CString(sourceType, _))},
				{expr: EConst(CString(sourceField, _))},
				typePositionValue,
				fieldPositionValue,
				metadataPositionValue,
				{expr: EConst(CString(segmentPath, _))},
				{expr: EConst(CString(targetPath, _))},
				{expr: EConst(CString(implementationModule, _))},
				{expr: EConst(CString(implementationSymbol, _))},
				sideEffectImportList,
				importList,
				directiveList,
				exportList,
				configList
			]:
				final kind = kindNamed(kindName);
				final typePosition = markedPosition(typePositionValue);
				final fieldPosition = markedPosition(fieldPositionValue);
				final metadataPosition = markedPosition(metadataPositionValue);
				final sideEffectImports = markedList(sideEffectImportList, markedText);
				final imports = markedList(importList, markedImport);
				final directives = markedList(directiveList, markedText);
				final exports = markedList(exportList, markedExport);
				final config = markedList(configList, markedConfig);
				if (kind == null || typePosition == null || fieldPosition == null || metadataPosition == null || sideEffectImports == null
					|| imports == null || directives == null || exports == null || config == null) {
					null;
				} else {
					{
						kind: kind,
						sourceType: sourceType,
						sourceField: sourceField,
						typePosition: typePosition,
						fieldPosition: fieldPosition,
						metadataPosition: metadataPosition,
						segmentPath: segmentPath,
						targetPath: targetPath,
						implementation: new AdapterImplementation(implementationModule, implementationSymbol),
						sideEffectImports: sideEffectImports,
						imports: imports,
						directives: directives,
						exports: exports,
						config: config
					};
				}
			case _: null;
		};
	}

	/**
	 * Writes the registrations of this request on their classes and returns the
	 * registrations of the classes that a compilation server kept.
	 *
	 * The first after-typing call receives every type of the compilation, also
	 * the kept ones. A kept class registered nothing in this request, so its
	 * metadata from the request that typed it is read. The metadata is written
	 * here, after typing, and not by `register`: a build macro that calls
	 * `register` may still change the metadata of its class later from an
	 * older copy, which would drop the new entry.
	 */
	static function keepRegistrations(types:Array<ModuleType>):Array<AdapterIntentRegistration> {
		final kept:Array<AdapterIntentRegistration> = [];
		for (moduleType in types) {
			switch moduleType {
				case TClassDecl(reference):
					final owner = reference.get();
					final registered = classRegistrations.get(classKey(owner));
					if (registered != null) {
						for (registration in registered) {
							owner.meta.add(INTENT_METADATA, intentMark(registration), markPosition());
						}
					} else {
						for (entry in owner.meta.extract(INTENT_METADATA)) {
							final registration = markedIntent(entry);
							if (registration != null) {
								kept.push(registration);
							}
						}
					}
				case _:
			}
		}
		return kept;
	}

	static function preparePlan(toolchain:AdapterToolchain, planned:Array<AdapterIntentRegistration>):String {
		final values = [for (registration in planned) canonicalIntent(registration)];
		values.sort((left, right) -> {
			final target = compareString(left.intent.targetPath, right.intent.targetPath);
			if (target != 0) {
				return target;
			}
			final kind = compareString(left.intent.kind, right.intent.kind);
			if (kind != 0) {
				return kind;
			}
			return compareString(left.intent.source.displayName(), right.intent.source.displayName());
		});
		for (index in 1...values.length) {
			final previous = values[index - 1];
			final current = values[index];
			if (previous.intent.targetPath == current.intent.targetPath) {
				fail("NXHX-PLAN-DUPLICATE-0001",
					'Adapter target "${current.intent.targetPath}" is requested by both ${previous.intent.source.displayName()} at ${previous.intent.source.metadataPosition.displayStart()} and ${current.intent.source.displayName()}. Choose one Haxe declaration for each generated file.',
					current.diagnosticPosition);
			}
		}
		final plan = new AdapterPlan(toolchain, [for (value in values) value.intent]);
		return AdapterPlanJson.encode(plan);
	}

	static function writePlan(outputPath:String, encoded:String):Void {
		final absoluteOutput = Path.join([projectRoot, outputPath]);
		ensureDirectory(Path.directory(absoluteOutput));
		File.saveContent(absoluteOutput, encoded);
	}

	/** Installs one deterministic registry and JSON emission pass. */
	public static function install(outputPath:String, nextjshxVersion:String, haxeVersion:String, genesTsVersion:String, nextVersion:String):Void {
		EnvironmentBoundaryMacro.install();
		projectRoot = FileSystem.fullPath(Sys.getCwd());
		final configuredOutput = Context.definedValue(OUTPUT_DEFINE);
		final selectedOutput = configuredOutput == null ? outputPath : configuredOutput;
		final portableOutput = validateRelativePath(selectedOutput, "Adapter plan output", false, Context.currentPos());
		if (!portableOutput.endsWith(".json")) {
			fail("NXHX-PLAN-PATH-0001", 'Adapter plan output "$selectedOutput" must use a .json extension.', Context.currentPos());
		}
		final toolchain = new AdapterToolchain(requireText(nextjshxVersion, "NextJsHx version", Context.currentPos()),
			requireText(haxeVersion, "Haxe version", Context.currentPos()), requireText(genesTsVersion, "genes-ts version", Context.currentPos()),
			requireText(nextVersion, "Next.js version", Context.currentPos()));
		registrations = [];
		classRegistrations = new Map<String, Array<AdapterIntentRegistration>>();
		installed = true;
		generation++;
		final currentGeneration = generation;
		var prepared:Null<String> = null;
		Context.onAfterTyping(types -> {
			if (prepared == null && currentGeneration == generation) {
				// This request's registrations keep their order; a fresh build adds none.
				prepared = preparePlan(toolchain, registrations.concat(keepRegistrations(types)));
			}
		});
		Context.onAfterGenerate(() -> {
			if (prepared != null && currentGeneration == generation) {
				#if nextjshx_genes_compiler_data
				if (Context.defined(COMPILER_DATA_DEFINE)) {
					// The shared Genes session keeps these bytes private until the
					// NextJsHx host validates the complete generated application.
					writeUtf8(COMPILER_DATA_ID, prepared);
				} else {
					writePlan(portableOutput, prepared);
				}
				#else
				writePlan(portableOutput, prepared);
				#end
			}
		});
	}

	/**
	 * Registers one typed intent from a NextJsHx declaration build macro.
	 *
	 * The class that the macro builds keeps the intent for a later request of a
	 * compilation server; see `keepRegistrations`. A macro that registers
	 * outside a class, such as an initialization macro, runs again in every
	 * request.
	 */
	public static function register(registration:AdapterIntentRegistration):Void {
		if (!installed) {
			fail("NXHX-PLAN-INSTALL-0001", "The adapter-plan registry was not installed. Add the NextJsHx plan macro before typing annotated declarations.",
				registration.metadataPosition);
		}
		final copy:AdapterIntentRegistration = {
			kind: registration.kind,
			sourceType: registration.sourceType,
			sourceField: registration.sourceField,
			typePosition: registration.typePosition,
			fieldPosition: registration.fieldPosition,
			metadataPosition: registration.metadataPosition,
			segmentPath: registration.segmentPath,
			targetPath: registration.targetPath,
			implementation: registration.implementation,
			sideEffectImports: registration.sideEffectImports == null ? [] : registration.sideEffectImports.copy(),
			imports: registration.imports.copy(),
			directives: registration.directives.copy(),
			exports: registration.exports.copy(),
			config: registration.config.copy()
		};
		registrations.push(copy);
		final owner = Context.getLocalClass();
		if (owner != null) {
			final key = classKey(owner.get());
			final registered = classRegistrations.get(key);
			if (registered == null) {
				classRegistrations.set(key, [copy]);
			} else {
				registered.push(copy);
			}
		}
	}
	#end
}
