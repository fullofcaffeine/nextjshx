package showcase.ui;

import genes.react.FocusEvent;
import genes.react.KeyboardEvent;
import genes.react.MouseEvent;
import nextjs.raw.react.ReactNode;

// Generated from the TypeScript types of card.tsx by `npm run bindings:ui:update`.
// To change a prop, change the component and run the command again. If this copy
// of the project does not have that command, change this file by hand.
// Of the DOM props that React gives to all elements, it holds only the common ones.

typedef CardProps = {
	@:ts.optional
	final ?className:String;
	@:ts.optional
	final ?hidden:Bool;
	@:ts.optional
	final ?id:String;
	@:ts.optional
	final ?onBlur:FocusEvent<js.html.DivElement>->Void;
	@:ts.optional
	final ?onClick:MouseEvent<js.html.DivElement>->Void;
	@:ts.optional
	final ?onFocus:FocusEvent<js.html.DivElement>->Void;
	@:ts.optional
	final ?onKeyDown:KeyboardEvent<js.html.DivElement>->Void;
	@:ts.optional
	final ?role:String;
	@:ts.optional
	final ?tabIndex:Int;
	@:ts.optional
	final ?title:String;
	@:ts.optional
	final ?children:ReactNode;
}

/** The `Card` component. */
@:jsRequire("@nextjshx/showcase-ui/card", "Card")
@:genes.jsxComponentProps("showcase.ui.Card.CardProps")
extern class Card {}

/** The `CardAction` component. */
@:jsRequire("@nextjshx/showcase-ui/card", "CardAction")
@:genes.jsxComponentProps("showcase.ui.Card.CardProps")
extern class CardAction {}

/** The `CardContent` component. */
@:jsRequire("@nextjshx/showcase-ui/card", "CardContent")
@:genes.jsxComponentProps("showcase.ui.Card.CardProps")
extern class CardContent {}

/** The `CardDescription` component. */
@:jsRequire("@nextjshx/showcase-ui/card", "CardDescription")
@:genes.jsxComponentProps("showcase.ui.Card.CardProps")
extern class CardDescription {}

/** The `CardFooter` component. */
@:jsRequire("@nextjshx/showcase-ui/card", "CardFooter")
@:genes.jsxComponentProps("showcase.ui.Card.CardProps")
extern class CardFooter {}

/** The `CardHeader` component. */
@:jsRequire("@nextjshx/showcase-ui/card", "CardHeader")
@:genes.jsxComponentProps("showcase.ui.Card.CardProps")
extern class CardHeader {}

/** The `CardTitle` component. */
@:jsRequire("@nextjshx/showcase-ui/card", "CardTitle")
@:genes.jsxComponentProps("showcase.ui.Card.CardProps")
extern class CardTitle {}
