package nextjs.raw;

import genes.ts.Unknown;
import nextjs.raw.navigation.AppRouterInstance;
import nextjs.raw.navigation.ReadonlyURLSearchParams;
import nextjs.raw.navigation.RedirectType;
import nextjs.raw.navigation.RedirectType.RedirectRuntimeType;
import nextjs.raw.navigation.RedirectType.RedirectTypes;

/** Faithful namespace binding for the reviewed `next/navigation` exports. */
@:jsRequire("next/navigation")
extern class Navigation {
	/** Runtime literal object exported by Next for redirect history behavior. */
	static final RedirectType:RedirectTypes;

	/*
	 * The next five functions never return: they throw an error that Next
	 * handles. TypeScript's `never` fits every return type. Haxe has no such
	 * type, so each call takes the type that its place needs.
	 */
	static function forbidden<T>():T;
	static function notFound<T>():T;
	@:overload(function<T>(url:String, type:RedirectType):T {})
	static function permanentRedirect<T>(url:String, ?type:RedirectRuntimeType):T;
	@:overload(function<T>(url:String, type:RedirectType):T {})
	static function redirect<T>(url:String, ?type:RedirectRuntimeType):T;
	static function unauthorized<T>():T;

	/** Throws an error again when it belongs to Next, such as a redirect. It returns for any other error. */
	static function unstable_rethrow(error:Unknown):Void;

	/**
	 * Reads route params, inferring a fixed Haxe record from the assignment target
	 * when one is supplied. Next's own generic constraint remains the TypeScript
	 * oracle for the emitted call.
	 */
	@:genes.reactHook
	static function useParams<T>():T;

	@:genes.reactHook
	static function usePathname():String;
	@:genes.reactHook
	static function useRouter():AppRouterInstance;
	@:genes.reactHook
	static function useSearchParams():ReadonlyURLSearchParams;
	@:genes.reactHook
	static function useSelectedLayoutSegment(?parallelRouteKey:String):Null<String>;
	@:genes.reactHook
	static function useSelectedLayoutSegments(?parallelRouteKey:String):Array<String>;
}
