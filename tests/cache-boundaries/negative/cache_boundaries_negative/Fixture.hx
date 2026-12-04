package cache_boundaries_negative;

#if macro
import haxe.macro.Context;
import haxe.macro.Expr;
import nextjshx.adapter.AdapterPlanRegistry;
import nextjshx.app.PageLayoutMacro;
import nextjshx.app.SpecialFileMacro;
import nextjshx.cache.CacheFunctionMacro;

class Fixture {
	public static macro function install():Expr {
		AdapterPlanRegistry.install("tests/cache-boundaries/.tmp/rejected-plan.json", "0.0.0-development", "4.3.7",
			"1.50.0+603ed8349775f86438a8b5be99cafa1a36544644", "16.4.6");
		PageLayoutMacro.install();
		SpecialFileMacro.install();
		CacheFunctionMacro.install();
		final name = Context.definedValue("cache_boundary_case");
		if (name == null) {
			Context.fatalError("The cache_boundary_case define is required.", Context.currentPos());
		}
		final typeName = switch name {
			case "request-api": "RequestApi";
			case "missing-capability": "MissingCapability";
			case "private-capability": "PrivateCapability";
			case "sync-function": "SyncFunction";
			case "class-argument": "ClassArgument";
			case "sync-page": "SyncPage";
			case "segment-dynamic-params": "CacheDynamicParams";
			case "segment-revalidate": "CacheRevalidate";
			case "raw-implementation": "RawImplementation";
			case "suspense-parent-loading": "ParentLoadingPage";
			case "suspense-own-layout": "OwnLayoutPage";
			case "suspense-stale-loading": "StaleLoadingPage";
			case "suspense-slot-segment": "SlotSegmentPage";
			case "accepted-suspense-slot": "SlotLoadingPage";
			case "accepted-suspense-native": "NativeLoadingPage";
			case "accepted-suspense-blocking" | "segment-instant-capability": "InstantOptOutPage";
			case _:
				Context.fatalError('Unknown cache boundary case "$name".', Context.currentPos());
		};
		Context.getType('cache_boundaries_negative.$typeName');
		return macro null;
	}

	static function main():Void {}
}
#else
class Fixture {
	static function main():Void {}
}
#end
