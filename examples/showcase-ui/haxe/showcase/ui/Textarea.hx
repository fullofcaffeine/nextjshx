package showcase.ui;

import genes.react.ChangeEvent;
import genes.react.FocusEvent;
import genes.react.KeyboardEvent;
import genes.react.MouseEvent;

// Generated from the TypeScript types of textarea.tsx by `npm run bindings:ui:update`.
// To change a prop, change the component and run the command again. If this copy
// of the project does not have that command, change this file by hand.
// Of the DOM props that React gives to all elements, it holds only the common ones.

typedef TextareaProps = {
	@:ts.optional
	final ?ariaInvalid:Bool;
	@:ts.optional
	final ?autoComplete:String;
	@:ts.optional
	final ?cols:Int;
	@:ts.optional
	final ?dirName:String;
	@:ts.optional
	final ?disabled:Bool;
	@:ts.optional
	final ?form:String;
	@:ts.optional
	final ?maxLength:Int;
	@:ts.optional
	final ?minLength:Int;
	@:ts.optional
	final ?name:String;
	@:ts.optional
	final ?onChange:ChangeEvent<js.html.TextAreaElement>->Void;
	@:ts.optional
	final ?placeholder:String;
	@:ts.optional
	final ?readOnly:Bool;
	@:ts.optional
	final ?required:Bool;
	@:ts.optional
	final ?rows:Int;
	@:ts.optional
	final ?value:String;
	@:ts.optional
	final ?wrap:String;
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
	final ?onBlur:FocusEvent<js.html.TextAreaElement>->Void;
	@:ts.optional
	final ?onClick:MouseEvent<js.html.TextAreaElement>->Void;
	@:ts.optional
	final ?onFocus:FocusEvent<js.html.TextAreaElement>->Void;
	@:ts.optional
	final ?onKeyDown:KeyboardEvent<js.html.TextAreaElement>->Void;
	@:ts.optional
	final ?role:String;
	@:ts.optional
	final ?tabIndex:Int;
	@:ts.optional
	final ?title:String;
}

/** The `Textarea` component. */
@:jsRequire("@nextjshx/showcase-ui/textarea", "Textarea")
@:genes.jsxComponentProps("showcase.ui.Textarea.TextareaProps")
extern class Textarea {}
