package mixed_adoption_negative;

#if macro
import haxe.macro.Context;
import haxe.macro.Expr;
import nextjshx.client.ClientComponentMacro;
import nextjshx_fixture.FixtureToolchain.installAdapterPlan;

class Fixture {
	public static macro function install():Expr {
		installAdapterPlan("tests/mixed-adoption/.tmp/rejected-plan.json");
		ClientComponentMacro.install();
		return macro null;
	}

	public static macro function reject():Expr {
		Context.getType("mixed_adoption_negative.UnsafeCallbackProps");
		return macro null;
	}
}
#end
