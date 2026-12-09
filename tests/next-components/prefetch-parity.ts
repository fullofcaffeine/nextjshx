// Strict TypeScript parity for the Haxe Link prefetch values. The Haxe
// LinkPrefetchMode type must equal the named values in Next's own Link prefetch
// prop: a value Next adds or removes fails this check.
import type { LinkProps } from "next/link";

import type { ComponentConsumer } from "./.tmp/next_components/ComponentConsumer";

type Equal<Left, Right> =
	(<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;

type HaxeLinkPrefetch = ReturnType<typeof ComponentConsumer.linkPrefetchModes>[number];
type NextLinkPrefetch = Exclude<NonNullable<LinkProps<string>["prefetch"]>, boolean>;

export const linkPrefetchParity: Equal<HaxeLinkPrefetch, NextLinkPrefetch> = true;
