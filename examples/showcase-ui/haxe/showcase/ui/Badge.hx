package showcase.ui;

import genes.react.Element;
import genes.react.FocusEvent;
import genes.react.KeyboardEvent;
import genes.react.MouseEvent;
import nextjs.raw.react.ReactNode;

// Generated from the TypeScript types of badge.tsx by `npm run bindings:ui:update`.
// To change a prop, change the component and run the command again. If this copy
// of the project does not have that command, change this file by hand.
// Of the DOM props that React gives to all elements, it holds only the common ones.

enum abstract BadgeVariant(String) to String {
	final Default = "default";
	final Destructive = "destructive";
	final Outline = "outline";
	final Secondary = "secondary";
}

typedef BadgeProps = {
	@:ts.optional
	final ?variant:BadgeVariant;
	@:ts.optional
	final ?className:String;
	@:ts.optional
	final ?hidden:Bool;
	@:ts.optional
	final ?id:String;
	@:ts.optional
	final ?onBlur:FocusEvent<js.html.SpanElement>->Void;
	@:ts.optional
	final ?onClick:MouseEvent<js.html.SpanElement>->Void;
	@:ts.optional
	final ?onFocus:FocusEvent<js.html.SpanElement>->Void;
	@:ts.optional
	final ?onKeyDown:KeyboardEvent<js.html.SpanElement>->Void;
	@:ts.optional
	final ?role:String;
	@:ts.optional
	final ?tabIndex:Int;
	@:ts.optional
	final ?title:String;
	@:ts.optional
	final ?children:ReactNode;
}

typedef SlottedBadgeProps = {
	@:ts.optional
	final ?variant:BadgeVariant;
	@:ts.optional
	final ?className:String;
	@:ts.optional
	final ?hidden:Bool;
	@:ts.optional
	final ?id:String;
	@:ts.optional
	final ?onBlur:FocusEvent<js.html.Element>->Void;
	@:ts.optional
	final ?onClick:MouseEvent<js.html.Element>->Void;
	@:ts.optional
	final ?onFocus:FocusEvent<js.html.Element>->Void;
	@:ts.optional
	final ?onKeyDown:KeyboardEvent<js.html.Element>->Void;
	@:ts.optional
	final ?role:String;
	@:ts.optional
	final ?tabIndex:Int;
	@:ts.optional
	final ?title:String;
	final asChild:Bool;
	final children:Element;
}

/** The `Badge` component. */
@:jsRequire("@nextjshx/showcase-ui/badge", "Badge")
@:genes.jsxComponentProps("showcase.ui.Badge.BadgeProps")
extern class Badge {}

/** The `Badge` component with `asChild`: exactly one child element, which replaces the element of the component. */
@:jsRequire("@nextjshx/showcase-ui/badge", "Badge")
@:genes.jsxComponentProps("showcase.ui.Badge.SlottedBadgeProps")
extern class SlottedBadge {}
