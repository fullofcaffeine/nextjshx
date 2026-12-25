package next_core_navigation;

import js.lib.Promise;
import genes.ts.Unknown;
import js.lib.Iterator;
import nextjs.raw.Navigation;
import nextjs.raw.NextConfig;
import nextjs.raw.Route;
import nextjs.raw.compat.Router;
import nextjs.raw.metadata.Metadata;
import nextjs.raw.metadata.ResolvingMetadata;
import nextjs.raw.metadata.ResolvingViewport;
import nextjs.raw.metadata.Viewport;
import nextjs.raw.navigation.AppRouterInstance;
import nextjs.raw.navigation.Never;
import nextjs.raw.navigation.PrefetchOptions.PrefetchKind;
import nextjs.raw.navigation.ReadonlyURLSearchParams.SearchParamEntry;
import nextjs.raw.navigation.RedirectType;
import nextjs.raw.navigation.RouteParams;

typedef ProductParams = {
	final id:String;
	final slug:Array<String>;
}

/** Strict generated-TypeScript parity consumer for every B03 runtime export. */
@:keep
class CoreNavigationConsumer {
	static function main():Void {
		final config:NextConfig = {
			typedRoutes: true,
			trailingSlash: false,
			output: "standalone",
			sassOptions: {implementation: "sass"}
		};
		final metadata:Metadata = {
			title: {absolute: "Products"},
			description: "Product catalog",
			openGraph: {
				title: "Products",
				description: "Product catalog"
			}
		};
		final viewport:Viewport = {
			width: "device-width",
			initialScale: 1,
			viewportFit: "cover",
			colorScheme: "dark"
		};
		final route:Route<Unknown> = "/products";

		consume(config);
		consume(metadata);
		consume(viewport);
		consume(route);

		final pathname:String = Navigation.usePathname();
		final params:RouteParams = Navigation.useParams();
		final typedParams:ProductParams = Navigation.useParams();
		final search = Navigation.useSearchParams();
		final entries:Iterator<SearchParamEntry> = search.entries();
		final segment:Null<String> = Navigation.useSelectedLayoutSegment();
		final slotSegment:Null<String> = Navigation.useSelectedLayoutSegment("modal");
		final segments:Array<String> = Navigation.useSelectedLayoutSegments();
		final slotSegments:Array<String> = Navigation.useSelectedLayoutSegments("modal");

		consume(pathname);
		consume(params);
		consume(typedParams);
		consume(search.size);
		consume(search.get("q"));
		consume(search.getAll("tag"));
		consume(search.has("q"));
		consume(search.has("q", "haxe"));
		consume(entries);
		consume(search.keys());
		consume(search.values());
		search.forEach((value, key) -> {
			consume(value);
			consume(key);
		});
		consume(search.toString());
		consume(segment);
		consume(slotSegment);
		consume(segments);
		consume(slotSegments);

		final router = Navigation.useRouter();
		router.back();
		router.forward();
		router.refresh();
		router.push("/products");
		router.push("/products", {scroll: false, transitionTypes: ["navigation"]});
		router.replace("/products", {scroll: true});
		router.prefetch("/products");
		router.prefetch("/products", {kind: PrefetchKind.NavigationStage, onInvalidate: () -> consume("stale")});
		prefetchWith(router, PrefetchKind.Full);
		consume(prefetchKinds());

		consume(Navigation.RedirectType.push);
		consume(Navigation.RedirectType.replace);

		final compatRouter = Router.useRouter();
		if (compatRouter != null) {
			consume(compatRouter.route);
			consume(compatRouter.pathname);
			consume(compatRouter.asPath);
			consume(compatRouter.isReady);
			compatRouter.back();
			compatRouter.forward();
			compatRouter.reload();
		}
	}

	/**
	 * Every router.prefetch kind; prefetch-parity.ts compares its type with
	 * Next's. This file also imports `nextjs.raw.Navigation`, which a value
	 * named `Navigation` would hide.
	 */
	public static function prefetchKinds():Array<PrefetchKind> {
		return [
			PrefetchKind.Auto,
			PrefetchKind.Full,
			PrefetchKind.Shell,
			PrefetchKind.Prefetch,
			PrefetchKind.NavigationStage
		];
	}

	/** Strict TypeScript checks every PrefetchKind value against Next's options here. */
	public static function prefetchWith(router:AppRouterInstance, kind:PrefetchKind):Void {
		router.prefetch("/products", {kind: kind});
	}

	/** A nullable kind becomes `undefined`, because Next's option does not allow `null`. */
	public static function prefetchMaybeWith(router:AppRouterInstance, kind:Null<PrefetchKind>):Void {
		router.prefetch("/products", {kind: kind});
	}

	public static function keepResolvingMetadata(parent:ResolvingMetadata):ResolvingMetadata {
		return parent;
	}

	public static function keepResolvingViewport(parent:ResolvingViewport):ResolvingViewport {
		return parent;
	}

	public static function redirectPush():Never {
		return Navigation.redirect("/login", RedirectType.Push);
	}

	public static function redirectReplace():Never {
		return Navigation.redirect("/login", RedirectType.Replace);
	}

	public static function permanent():Never {
		return Navigation.permanentRedirect("/moved", Navigation.RedirectType.replace);
	}

	public static function redirectRuntimePush():Never {
		return Navigation.redirect("/login", Navigation.RedirectType.push);
	}

	public static function missing():Never {
		return Navigation.notFound();
	}

	public static function denied():Never {
		return Navigation.forbidden();
	}

	public static function unauthenticated():Never {
		return Navigation.unauthorized();
	}

	/** A call that never returns fits each return type, as `never` does in TypeScript. */
	public static function titleOf(title:Null<String>):String {
		return title == null ? Navigation.notFound() : title;
	}

	public static function countOf(count:Null<Int>):Int {
		if (count == null) {
			return Navigation.redirect("/login", RedirectType.Replace);
		}
		return count;
	}

	@:async
	public static function save(allowed:Bool, known:Bool):Promise<String> {
		if (!known) {
			return Navigation.unauthorized();
		}
		if (!allowed) {
			return Navigation.forbidden();
		}
		return Navigation.permanentRedirect("/saved");
	}

	/** The error of a caught rejection is unknown, and a call that returns lets the caller continue. */
	public static function rethrow(error:Unknown):Bool {
		Navigation.unstable_rethrow(error);
		return true;
	}

	static function consume<T>(_:T):Void {}
}
