package page_layouts;

#if macro
import haxe.macro.Context;
import haxe.macro.Expr;
import nextjshx.app.PageLayoutMacro;
import nextjshx_fixture.FixtureToolchain.installAdapterPlan;

class PageLayoutFixture {
	public static macro function install(outputPath:String):Expr {
		installAdapterPlan(outputPath);
		PageLayoutMacro.install();
		return macro null;
	}

	public static macro function reject():Expr {
		final name = Context.definedValue("page_layout_case");
		if (name == null) {
			Context.fatalError("The page_layout_case define is required by the negative page/layout fixture.", Context.currentPos());
		}
		if (name == "module-user-value-marker") {
			Context.getModule("page_layouts.negative.ModuleUserValueMarker");
			return macro null;
		}
		final typeName = switch name {
			case "css-page": "CssOnPage";
			case "css-nonliteral": "NonliteralCss";
			case "css-missing": "MissingCss";
			case "css-escape": "EscapingCss";
			case "css-duplicate": "DuplicateCss";
			case "missing-render": "MissingRender";
			case "page-props": "StructuralPageProps";
			case "layout-props": "StructuralLayoutProps";
			case "query": "WrongQuery";
			case "params": "WrongParams";
			case "return": "WrongReturn";
			case "public-field": "UnreviewedField";
			case "query-mutation": "MutableSearchParams";
			case "missing-slot-marker": "MissingSlotMarker";
			case "wrong-slot-type": "WrongSlotType";
			case "optional-slot": "OptionalSlot";
			case "mutable-slot": "MutableSlot";
			case _:
				Context.fatalError('Unknown page/layout fixture case "$name".', Context.currentPos());
		};
		Context.getType('page_layouts.negative.$typeName');
		return macro null;
	}
}
#end
