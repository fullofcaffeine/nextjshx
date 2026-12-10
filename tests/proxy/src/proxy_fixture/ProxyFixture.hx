package proxy_fixture;

#if macro
import haxe.macro.Context;
import haxe.macro.Expr;
import nextjshx.server.ProxyMacro;
import nextjshx_fixture.FixtureToolchain.installAdapterPlan;

class ProxyFixture {
	public static macro function install(outputPath:String):Expr {
		installAdapterPlan(outputPath);
		ProxyMacro.install();
		return macro null;
	}

	public static macro function reject():Expr {
		final name = Context.definedValue("proxy_case");
		if (name == null) {
			Context.fatalError("The proxy_case define is required by the negative proxy fixture.", Context.currentPos());
		}
		final typeName = switch name {
			case "missing-function": "MissingFunction";
			case "wrong-request": "WrongRequest";
			case "wrong-return": "WrongReturn";
			case "matcher-expression": "MatcherExpression";
			case "duplicate-matcher": "DuplicateMatcher";
			case "extra-public": "ExtraPublic";
			case "boundary-conflict": "BoundaryConflict";
			case _:
				Context.fatalError('Unknown proxy fixture case "$name".', Context.currentPos());
		};
		Context.getType('proxy_fixture.negative.$typeName');
		return macro null;
	}
}
#end
