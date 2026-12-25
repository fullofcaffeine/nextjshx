package showcase.ui;

import genes.react.Element;
import genes.react.FocusEvent;
import genes.react.KeyboardEvent;
import genes.react.MouseEvent;
import nextjs.raw.react.ReactNode;

// Generated from the TypeScript types of button.tsx by `npm run bindings:ui:update`.
// To change a prop, change the component and run the command again. If this copy
// of the project does not have that command, change this file by hand.
// Of the DOM props that React gives to all elements, it holds only the common ones.

enum abstract ButtonAriaHasPopup(String) to String {
	final Dialog = "dialog";
	final Grid = "grid";
	final Listbox = "listbox";
	final Menu = "menu";
	final Tree = "tree";
}

enum abstract ButtonSize(String) to String {
	final Default = "default";
	final Icon = "icon";
	final IconLg = "icon-lg";
	final IconSm = "icon-sm";
	final Lg = "lg";
	final Sm = "sm";
}

enum abstract ButtonVariant(String) to String {
	final Default = "default";
	final Destructive = "destructive";
	final Ghost = "ghost";
	final Link = "link";
	final Outline = "outline";
	final Secondary = "secondary";
}

enum abstract ButtonType(String) to String {
	final Button = "button";
	final Reset = "reset";
	final Submit = "submit";
}

typedef ButtonProps = {
	@:ts.optional
	final ?ariaHasPopup:ButtonAriaHasPopup;
	@:ts.optional
	final ?ariaLabel:String;
	@:ts.optional
	final ?ariaPressed:Bool;
	@:ts.optional
	final ?size:ButtonSize;
	@:ts.optional
	final ?variant:ButtonVariant;
	@:ts.optional
	final ?disabled:Bool;
	@:ts.optional
	final ?form:String;
	@:ts.optional
	final ?formAction:String;
	@:ts.optional
	final ?formEncType:String;
	@:ts.optional
	final ?formMethod:String;
	@:ts.optional
	final ?formNoValidate:Bool;
	@:ts.optional
	final ?formTarget:String;
	@:ts.optional
	final ?name:String;
	@:ts.optional
	final ?type:ButtonType;
	@:ts.optional
	final ?value:String;
	@:ts.optional
	final ?className:String;
	@:ts.optional
	final ?hidden:Bool;
	@:ts.optional
	final ?id:String;
	@:ts.optional
	final ?onBlur:FocusEvent<js.html.ButtonElement>->Void;
	@:ts.optional
	final ?onClick:MouseEvent<js.html.ButtonElement>->Void;
	@:ts.optional
	final ?onFocus:FocusEvent<js.html.ButtonElement>->Void;
	@:ts.optional
	final ?onKeyDown:KeyboardEvent<js.html.ButtonElement>->Void;
	@:ts.optional
	final ?role:String;
	@:ts.optional
	final ?tabIndex:Int;
	@:ts.optional
	final ?title:String;
	@:ts.optional
	final ?children:ReactNode;
}

typedef SlottedButtonProps = {
	@:ts.optional
	final ?ariaHasPopup:ButtonAriaHasPopup;
	@:ts.optional
	final ?ariaLabel:String;
	@:ts.optional
	final ?ariaPressed:Bool;
	@:ts.optional
	final ?size:ButtonSize;
	@:ts.optional
	final ?variant:ButtonVariant;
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

/** The `Button` component. */
@:jsRequire("@nextjshx/showcase-ui/button", "Button")
@:genes.jsxComponentProps("showcase.ui.Button.ButtonProps")
extern class UiButton {}

/** The `Button` component with `asChild`: exactly one child element, which replaces the element of the component. */
@:jsRequire("@nextjshx/showcase-ui/button", "Button")
@:genes.jsxComponentProps("showcase.ui.Button.SlottedButtonProps")
extern class SlottedButton {}
