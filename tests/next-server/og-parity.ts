import type { ImageResponse } from "next/og";

import type { OgConsumer } from "./.tmp/og/next_server/OgConsumer";

// Each Haxe value set must equal Next's own union: a value that Next adds or
// removes makes one of these assignments fail.
type Options = NonNullable<ConstructorParameters<typeof ImageResponse>[1]>;
type Font = NonNullable<Options["fonts"]>[number];
type Equal<Left, Right> =
  (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;

export const emoji: Equal<ReturnType<typeof OgConsumer.emojis>[number], NonNullable<Options["emoji"]>> = true;
export const renderer: Equal<ReturnType<typeof OgConsumer.renderers>[number], NonNullable<Options["renderer"]>> = true;
export const weight: Equal<ReturnType<typeof OgConsumer.weights>[number], NonNullable<Font["weight"]>> = true;
export const style: Equal<ReturnType<typeof OgConsumer.styles>[number], NonNullable<Font["style"]>> = true;
