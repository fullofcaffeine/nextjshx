package next_stable;

#if macro
import haxe.macro.Expr;
import nextjshx.app.PageLayoutMacro;
import nextjshx.app.SpecialFileMacro;
import nextjshx.route.RouteHandlerMacro;
import nextjshx.server.ProxyMacro;
import nextjshx_fixture.FixtureToolchain.installAdapterPlan;

class AdapterPlan {
	public static macro function install():Expr {
		installAdapterPlan(".nextjshx/default-plan.json");
		PageLayoutMacro.install();
		SpecialFileMacro.install();
		RouteHandlerMacro.install();
		ProxyMacro.install();
		return macro null;
	}
}
#end
