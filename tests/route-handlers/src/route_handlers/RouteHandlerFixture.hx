package route_handlers;

#if macro
import haxe.macro.Context;
import haxe.macro.Expr;
import nextjshx.route.RouteHandlerMacro;
import nextjshx_fixture.FixtureToolchain.installAdapterPlan;

class RouteHandlerFixture {
	public static macro function install(outputPath:String):Expr {
		installAdapterPlan(outputPath);
		RouteHandlerMacro.install();
		return macro null;
	}

	public static macro function reject():Expr {
		final name = Context.definedValue("route_handler_case");
		if (name == null) {
			Context.fatalError("The route_handler_case define is required by the negative Route Handler fixture.", Context.currentPos());
		}
		final typeName = switch name {
			case "duplicate": "DuplicateHandlers";
			case "unsupported": "UnsupportedHandler";
			case "context": "NonRouteContextHandler";
			case "params": "WrongParamsHandler";
			case "response": "WrongResponseHandler";
			case "topology": "ParallelRouteHandler";
			case _:
				Context.fatalError('Unknown Route Handler fixture case "$name".', Context.currentPos());
		};
		Context.getType('route_handlers.negative.$typeName');
		return macro null;
	}
}
#end
