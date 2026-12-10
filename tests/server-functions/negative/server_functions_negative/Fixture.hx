package server_functions_negative;

#if macro
import haxe.macro.Context;
import haxe.macro.Expr;
import nextjshx.boundary.EnvironmentBoundaryMacro;
import nextjshx.server.ServerFunctionMacro;
import nextjshx_fixture.FixtureToolchain.installAdapterPlan;

class Fixture {
	public static macro function install():Expr {
		installAdapterPlan("tests/server-functions/.tmp/rejected-plan.json");
		EnvironmentBoundaryMacro.install();
		ServerFunctionMacro.install();
		return macro null;
	}

	public static macro function reject():Expr {
		final name = Context.definedValue("server_function_case");
		if (name == null) {
			Context.fatalError("The server_function_case define is required.", Context.currentPos());
		}
		final typeName = switch name {
			case "sync-action": "SyncAction";
			case "class-argument": "ClassArgument";
			case "unknown-result": "UnknownResult";
			case "optional-argument": "OptionalArgument";
			case "bad-path": "BadPath";
			case "unmarked-public": "UnmarkedPublic";
			case "invalid-ref": "InvalidRef";
			case "raw-action-client": "RawActionClient";
			case "private-witness": "PrivateWitness";
			case "wrong-operation": "WrongOperation";
			case "missing-authorizer": "MissingAuthorizer";
			case "witness-result": "WitnessResult";
			case "broad-operation": "BroadOperation";
			case _:
				Context.fatalError('Unknown Server Function fixture case "$name".', Context.currentPos());
		};
		Context.getType('server_functions_negative.$typeName');
		return macro null;
	}
}
#end
