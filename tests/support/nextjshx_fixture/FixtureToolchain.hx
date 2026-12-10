package nextjshx_fixture;

#if macro
import haxe.Json;
import haxe.io.Path;
import haxe.macro.Context;
import nextjshx.adapter.AdapterPlanRegistry;
import sys.FileSystem;
import sys.io.File;

using StringTools;

/** The fields of `support_matrix.json` that the toolchain identity reads. */
private typedef SupportMatrixIdentity = {
	final ?toolchain:{
		final ?haxe:{
			final ?version:String;
		};
	};
	final ?framework:{
		final ?genesTs:{
			final ?version:String;
			final ?commit:String;
		};
		final ?next:{
			final ?stable:{
				final ?version:String;
			};
		};
	};
}

/** The field of the root `package.json` that holds the NextJsHx version. */
private typedef PackageIdentity = {
	final ?version:String;
}

/** The toolchain identity that an adapter plan records. */
private typedef ToolchainIdentity = {
	final nextjshx:String;
	final haxe:String;
	final genesTs:String;
	final next:String;
}

/**
 * Starts the adapter plan of a Haxe test fixture, with the toolchain identity
 * that `nextjshx setup` writes for an application.
 *
 * Why: each fixture installer used to repeat the NextJsHx, Haxe, genes-ts, and
 * Next versions, so every Next upgrade had to rewrite 17 files.
 * What: the identity comes from the files that own it: `support_matrix.json`
 * for Haxe, genes-ts, and Next, and the root `package.json` for NextJsHx. The
 * CLI identity module holds the same values, and the CLI checks the plan
 * against them.
 * How: call it first in the fixture's install macro, where the fixture
 * called `AdapterPlanRegistry.install` before. `outputPath` keeps its meaning,
 * and the `nextjshx.adapter-plan-output` define still overrides it.
 */
function installAdapterPlan(outputPath:String):Void {
	final identity = readIdentity(repositoryRoot());
	AdapterPlanRegistry.install(outputPath, identity.nextjshx, identity.haxe, identity.genesTs, identity.next);
}

/** The repository root: the folder above the `tests/support` class path that holds this module. */
private function repositoryRoot():String {
	final helperFile = FileSystem.fullPath(Context.resolvePath("nextjshx_fixture/FixtureToolchain.hx"));
	return Path.normalize(Path.join([Path.directory(helperFile), "..", "..", ".."]));
}

private function readIdentity(root:String):ToolchainIdentity {
	final matrix:SupportMatrixIdentity = readJson(root, "support_matrix.json");
	final packageManifest:PackageIdentity = readJson(root, "package.json");
	final genesVersion = requireText(matrix?.framework?.genesTs?.version, "support_matrix.json", "framework.genesTs.version");
	final genesCommit = requireText(matrix?.framework?.genesTs?.commit, "support_matrix.json", "framework.genesTs.commit");
	return {
		nextjshx: requireText(packageManifest?.version, "package.json", "version"),
		haxe: requireText(matrix?.toolchain?.haxe?.version, "support_matrix.json", "toolchain.haxe.version"),
		genesTs: '$genesVersion+$genesCommit',
		next: requireText(matrix?.framework?.next?.stable?.version, "support_matrix.json", "framework.next.stable.version"),
	};
}

private function readJson<T>(root:String, file:String):T {
	final path = Path.join([root, file]);
	if (!FileSystem.exists(path)) {
		fail('$file is missing at the repository root $root.');
	}
	// JSON has no typed decoder in Haxe: this one expression takes the untyped
	// value, and readIdentity checks each field with requireText before use.
	return try Json.parse(File.getContent(path)) catch (error:haxe.Exception) fail('$file is not valid JSON: ${error.message}');
}

private function requireText(value:Null<String>, file:String, field:String):String {
	if (value == null || !Std.isOfType(value, String) || value.trim() == "") {
		return fail('$file must give $field as a non-empty string.');
	}
	return value;
}

private function fail<T>(message:String):T {
	return Context.fatalError('The fixture adapter plan cannot read its toolchain identity: $message', Context.currentPos());
}
#end
