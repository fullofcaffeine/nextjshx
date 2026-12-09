package nextjs.raw.navigation;

import genes.ts.Undefinable;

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
 * `null`. `kind` is therefore `Undefinable`: a `PrefetchKind` value converts
 * to it implicitly, and TypeScript never sees a `null` kind. This works around
 * a genes-ts gap (nxhx-s8y.2.14): with `@:ts.optional`, genes asserts a
 * `PrefetchKind` variable to `T | null`, which strict TypeScript rejects.
 */
@:ts.type("NonNullable<Parameters<ReturnType<typeof import('next/navigation').useRouter>['prefetch']>[1]>")
typedef PrefetchOptions = {
	@:optional var kind:Undefinable<PrefetchKind>;
	@:ts.optional
	@:optional var onInvalidate:Void->Void;
}
