package nextjshx.app;

#if macro
import haxe.io.Path;
import haxe.macro.Context;
import haxe.macro.Expr.Position;
import haxe.macro.Type;
import haxe.macro.TypedExprTools;
import nextjshx.adapter.AdapterKind;
import nextjshx.adapter.AdapterPlanRegistry;
import sys.FileSystem;

/** One uncached page that Cache Components renders, recorded while it builds. */
typedef SuspensePage = {
	final owner:Ref<ClassType>;
	final ownerName:String;
	final renderField:String;
	final segmentPath:String;
	final publicPath:String;
	final appDirectory:String;
}

private typedef RequestCall = {
	final api:String;
	final position:Position;
}

/** Request-time APIs that Next requires below `<Suspense>` under Cache Components. */
private final REQUEST_APIS = [
	"nextjs.raw.Server.connection",
	"nextjs.raw.Headers.headers",
	"nextjs.raw.Headers.cookies",
	"nextjs.raw.Headers.mutableCookies"
];

/**
 * Convention files in the page's own folder that can hold the boundary.
 *
 * A loading file wraps the page in `<Suspense>`. A layout or template in the
 * same folder can render a boundary around the page itself, and the check
 * cannot see inside handwritten files, so their presence turns it off.
 */
private final OWN_BOUNDARY_FILES = ["loading", "layout", "template"];

private final CONVENTION_EXTENSIONS = ["tsx", "ts", "jsx", "js"];
private var installed = false;
private var pages:Array<SuspensePage> = [];

/**
 * Reports a Cache Components page whose request-time work has no Suspense
 * boundary in its own route segment.
 *
 * Why: with Cache Components, Next 16 requires `connection()`, `headers()`,
 * and `cookies()` to run below `<Suspense>`. A loading file in a parent
 * segment covers a direct page load, so `next build` passes. It does not
 * cover a client navigation between two pages of that segment, which Next
 * reports only in `next dev` (`blocking-prerender-dynamic`). This check moves
 * that report to the Haxe call.
 *
 * What: a page render that calls one of these APIs itself, outside a nested
 * function, needs `@:next.loading` or `@:next.layout` for the same path, or a
 * loading, layout, or template file in the page's App Router folder. Calls
 * made through helper functions are not followed; Next dev remains the
 * complete check.
 *
 * How: `PageLayoutMacro` registers each uncached page while it builds; one
 * after-typing pass reads the typed render body.
 */
function installSuspenseBoundaryCheck():Void {
	if (installed) {
		return;
	}
	installed = true;
	pages = [];
	Context.onAfterTyping(_ -> checkPages());
}

/** Records one page for the after-typing check. */
function registerSuspensePage(page:SuspensePage):Void {
	pages.push(page);
}

private function checkPages():Void {
	for (page in pages) {
		final call = firstRequestCall(page);
		if (call != null && !hasOwnBoundary(page)) {
			final loading = '@:next.loading("${page.segmentPath}")';
			Context.error('[NXHX-CACHE-SUSPENSE-0008] ${page.ownerName}.${page.renderField} calls ${call.api} with no Suspense boundary in the segment of route "${page.publicPath}". Under Cache Components, Next then blocks client navigations into this page: a loading file in a parent segment covers only a direct page load. Add $loading, or return <Suspense> and call ${call.api} in its child component.',
				call.position);
		}
	}
}

private function firstRequestCall(page:SuspensePage):Null<RequestCall> {
	for (field in page.owner.get().statics.get()) {
		if (field.name == page.renderField) {
			final typed = field.expr();
			return typed == null ? null : switch typed.expr {
				case TFunction(render): findRequestCall(render.expr);
				case _: null;
			};
		}
	}
	return null;
}

private function findRequestCall(expression:TypedExpr):Null<RequestCall> {
	return switch expression.expr {
		// A nested function is another component or a callback; it may run below a boundary.
		case TFunction(_):
			null;
		case TCall({expr: TField(_, FStatic(owner, field))}, _) if (REQUEST_APIS.contains(qualifiedName(owner.get(), field.get()))):
			{api: qualifiedName(owner.get(), field.get()), position: expression.pos};
		case _:
			var found:Null<RequestCall> = null;
			TypedExprTools.iter(expression, child -> {
				if (found == null) {
					found = findRequestCall(child);
				}
			});
			found;
	};
}

private function qualifiedName(owner:ClassType, field:ClassField):String {
	return owner.pack.concat([owner.name, field.name]).join(".");
}

private function hasOwnBoundary(page:SuspensePage):Bool {
	if (AdapterPlanRegistry.declaresSegment(AdapterKind.Loading, page.segmentPath)
		|| AdapterPlanRegistry.declaresSegment(AdapterKind.Layout, page.segmentPath)) {
		return true;
	}
	// Handwritten files of a mixed project are not in the Haxe plan. An adapter
	// left by an earlier generation also counts until publication removes it.
	for (name in OWN_BOUNDARY_FILES) {
		for (extension in CONVENTION_EXTENSIONS) {
			if (FileSystem.exists(Path.join([page.appDirectory, '$name.$extension']))) {
				return true;
			}
		}
	}
	return false;
}
#end
