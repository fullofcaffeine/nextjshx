package mdx_components_negative;

#if macro
import haxe.macro.Expr;
import nextjshx.client.ClientComponentMacro;
import nextjshx.mdx.MdxComponentsMacro;
import nextjshx_fixture.FixtureToolchain.installAdapterPlan;

class AdapterPlan {
	public static macro function install():Expr {
		installAdapterPlan("tests/mdx-components/.tmp/rejected-plan.json");
		ClientComponentMacro.install();
		MdxComponentsMacro.install();
		return macro null;
	}
}
#end
