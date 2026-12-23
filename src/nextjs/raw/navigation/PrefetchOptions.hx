package nextjs.raw.navigation;

/**
 * How much of a route `router.prefetch` loads.
 *
 * `Auto` (the default) and `Shell` prefetch the route's App Shell. `Full` and
 * `Prefetch` also prefetch the per-link stage. `NavigationStage` also
 * prefetches content deferred with `navigation()`. Each kind matches a Link
 * `prefetch` value, and `Full` matches `prefetch={true}`.
 *
 * The `"navigation"` value is named `NavigationStage` because Haxe brings the
 * values of an imported enum abstract into scope, and a value named
 * `Navigation` would hide the `nextjs.raw.Navigation` class.
 */
@:ts.type("'auto' | 'full' | 'shell' | 'prefetch' | 'navigation'")
enum abstract PrefetchKind(String) to String {
	final Auto = "auto";
	final Full = "full";
	final Shell = "shell";
	final Prefetch = "prefetch";
	final NavigationStage = "navigation";
}

/**
 * Options of App Router `prefetch`.
 *
 * `next/navigation` does not export this type, so the projection reads it
 * through the public `useRouter` hook instead of importing `next/dist`.
 * `onInvalidate` runs when the prefetched data becomes stale.
 *
 * Next types both fields as optional, which allows `undefined` but not
 * `null`, so both have `@:ts.optional`. Pass a `PrefetchKind` or a
 * `Null<PrefetchKind>` value as `kind`; a null value becomes `undefined`.
 */
@:ts.type("NonNullable<Parameters<ReturnType<typeof import('next/navigation').useRouter>['prefetch']>[1]>")
typedef PrefetchOptions = {
	@:ts.optional
	@:optional var kind:PrefetchKind;
	@:ts.optional
	@:optional var onInvalidate:Void->Void;
}
