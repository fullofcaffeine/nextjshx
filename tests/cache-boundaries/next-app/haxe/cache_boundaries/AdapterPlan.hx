package cache_boundaries;

#if macro
import haxe.macro.Expr;
import nextjshx.app.PageLayoutMacro;
import nextjshx.cache.CacheFunctionMacro;
import nextjshx.route.RouteHandlerMacro;
import nextjshx_fixture.FixtureToolchain.installAdapterPlan;

class AdapterPlan {
	public static macro function install(outputPath:String):Expr {
		installAdapterPlan(outputPath);
		PageLayoutMacro.install();
		RouteHandlerMacro.install();
		CacheFunctionMacro.install();
		return macro null;
	}
}
#end
