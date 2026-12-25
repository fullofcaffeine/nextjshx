package showcase.ui;

import genes.react.ChangeEvent;
import genes.react.FocusEvent;
import genes.react.KeyboardEvent;
import genes.react.MouseEvent;

// Generated from the TypeScript types of input.tsx by `npm run bindings:ui:update`.
// To change a prop, change the component and run the command again. If this copy
// of the project does not have that command, change this file by hand.
// Of the DOM props that React gives to all elements, it holds only the common ones.

enum abstract InputType(String) to String {
	final Email = "email";
	final Number = "number";
	final Search = "search";
	final Text = "text";
}

typedef InputProps = {
	@:ts.optional
	final ?ariaInvalid:Bool;
	@:ts.optional
	final ?accept:String;
	@:ts.optional
	final ?alt:String;
	@:ts.optional
	final ?autoComplete:String;
	@:ts.optional
	final ?checked:Bool;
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
	final ?height:String;
	@:ts.optional
	final ?list:String;
	@:ts.optional
	final ?max:String;
	@:ts.optional
	final ?maxLength:Int;
	@:ts.optional
	final ?min:String;
	@:ts.optional
	final ?minLength:Int;
	@:ts.optional
	final ?multiple:Bool;
	@:ts.optional
	final ?name:String;
	@:ts.optional
	final ?onChange:ChangeEvent<js.html.InputElement>->Void;
	@:ts.optional
	final ?pattern:String;
	@:ts.optional
	final ?placeholder:String;
	@:ts.optional
	final ?readOnly:Bool;
	@:ts.optional
	final ?required:Bool;
	@:ts.optional
	final ?size:Int;
	@:ts.optional
	final ?src:String;
	@:ts.optional
	final ?step:String;
	@:ts.optional
	final ?type:InputType;
	@:ts.optional
	final ?value:String;
	@:ts.optional
	final ?webkitdirectory:String;
	@:ts.optional
	final ?width:String;
	@:ts.optional
	final ?autoFocus:Bool;
	@:ts.optional
	final ?className:String;
	@:ts.optional
	final ?defaultValue:String;
	@:ts.optional
	final ?hidden:Bool;
	@:ts.optional
	final ?id:String;
	@:ts.optional
	final ?onBlur:FocusEvent<js.html.InputElement>->Void;
	@:ts.optional
	final ?onClick:MouseEvent<js.html.InputElement>->Void;
	@:ts.optional
	final ?onFocus:FocusEvent<js.html.InputElement>->Void;
	@:ts.optional
	final ?onKeyDown:KeyboardEvent<js.html.InputElement>->Void;
	@:ts.optional
	final ?role:String;
	@:ts.optional
	final ?tabIndex:Int;
	@:ts.optional
	final ?title:String;
}

/** The `Input` component. */
@:jsRequire("@nextjshx/showcase-ui/input", "Input")
@:genes.jsxComponentProps("showcase.ui.Input.InputProps")
extern class UiInput {}
