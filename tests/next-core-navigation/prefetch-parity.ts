// Strict TypeScript parity for the Haxe router.prefetch kinds. The Haxe
// PrefetchKind type must equal the `kind` option that Next's useRouter()
// prefetch accepts: a kind Next adds or removes fails this check.
import type { useRouter } from "next/navigation";

import type { CoreNavigationConsumer } from "./.tmp/next_core_navigation/CoreNavigationConsumer";

type Equal<Left, Right> =
	(<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;

type HaxePrefetchKind = ReturnType<typeof CoreNavigationConsumer.prefetchKinds>[number];
type NextPrefetchOptions = NonNullable<Parameters<ReturnType<typeof useRouter>["prefetch"]>[1]>;
type NextPrefetchKind = NonNullable<NextPrefetchOptions["kind"]>;

export const prefetchKindParity: Equal<HaxePrefetchKind, NextPrefetchKind> = true;
