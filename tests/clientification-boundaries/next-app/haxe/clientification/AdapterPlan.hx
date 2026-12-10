package clientification;

#if macro
import haxe.macro.Expr;
import nextjshx.app.PageLayoutMacro;
import nextjshx.client.ClientComponentMacro;
import nextjshx_fixture.FixtureToolchain.installAdapterPlan;

class AdapterPlan {
	public static macro function install():Expr {
		installAdapterPlan(".nextjshx/default-plan.json");
		PageLayoutMacro.install();
		ClientComponentMacro.install();
		return macro null;
	}
}
#end
