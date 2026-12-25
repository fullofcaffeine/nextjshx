package showcase.ui;

import genes.react.FocusEvent;
import genes.react.KeyboardEvent;
import genes.react.MouseEvent;
import nextjs.raw.react.ReactNode;

// Generated from the TypeScript types of command.tsx by `npm run bindings:ui:update`.
// To change a prop, change the component and run the command again. If this copy
// of the project does not have that command, change this file by hand.
// Of the DOM props that React gives to all elements, it holds only the common ones.

typedef CommandProps = {
	@:ts.optional
	final ?defaultValue:String;
	@:ts.optional
	final ?disablePointerSelection:Bool;
	@:ts.optional
	final ?label:String;
	@:ts.optional
	final ?loop:Bool;
	@:ts.optional
	final ?onValueChange:String->Void;
	@:ts.optional
	final ?shouldFilter:Bool;
	@:ts.optional
	final ?value:String;
	@:ts.optional
	final ?vimBindings:Bool;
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

typedef CommandDialogProps = {
	@:ts.optional
	final ?contentClassName:String;
	@:ts.optional
	final ?defaultOpen:Bool;
	@:ts.optional
	final ?defaultValue:String;
	@:ts.optional
	final ?disablePointerSelection:Bool;
	@:ts.optional
	final ?label:String;
	@:ts.optional
	final ?loop:Bool;
	@:ts.optional
	final ?modKShortcut:Bool;
	@:ts.optional
	final ?modal:Bool;
	@:ts.optional
	final ?onOpenChange:Bool->Void;
	@:ts.optional
	final ?onValueChange:String->Void;
	@:ts.optional
	final ?open:Bool;
	@:ts.optional
	final ?overlayClassName:String;
	@:ts.optional
	final ?returnFocusId:String;
	@:ts.optional
	final ?shouldFilter:Bool;
	@:ts.optional
	final ?value:String;
	@:ts.optional
	final ?vimBindings:Bool;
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

typedef CommandEmptyProps = {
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

typedef CommandGroupProps = {
	@:ts.optional
	final ?forceMount:Bool;
	@:ts.optional
	final ?heading:ReactNode;
	@:ts.optional
	final ?value:String;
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

typedef CommandInputProps = {
	@:ts.optional
	final ?onValueChange:String->Void;
	@:ts.optional
	final ?value:String;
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

typedef CommandItemProps = {
	@:ts.optional
	final ?disabled:Bool;
	@:ts.optional
	final ?focusTargetId:String;
	@:ts.optional
	final ?forceMount:Bool;
	@:ts.optional
	final ?keywords:Array<String>;
	@:ts.optional
	final ?onSelect:String->Void;
	@:ts.optional
	final ?value:String;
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

typedef CommandListProps = {
	@:ts.optional
	final ?label:String;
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

typedef CommandSeparatorProps = {
	@:ts.optional
	final ?alwaysRender:Bool;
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
}

typedef CommandShortcutLabelProps = {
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

/** The `Command` component. */
@:jsRequire("@nextjshx/showcase-ui/command", "Command")
@:genes.jsxComponentProps("showcase.ui.Command.CommandProps")
extern class UiCommand {}

/** The `CommandDialog` component. */
@:jsRequire("@nextjshx/showcase-ui/command", "CommandDialog")
@:genes.jsxComponentProps("showcase.ui.Command.CommandDialogProps")
extern class UiCommandDialog {}

/** The `CommandEmpty` component. */
@:jsRequire("@nextjshx/showcase-ui/command", "CommandEmpty")
@:genes.jsxComponentProps("showcase.ui.Command.CommandEmptyProps")
extern class UiCommandEmpty {}

/** The `CommandGroup` component. */
@:jsRequire("@nextjshx/showcase-ui/command", "CommandGroup")
@:genes.jsxComponentProps("showcase.ui.Command.CommandGroupProps")
extern class UiCommandGroup {}

/** The `CommandInput` component. */
@:jsRequire("@nextjshx/showcase-ui/command", "CommandInput")
@:genes.jsxComponentProps("showcase.ui.Command.CommandInputProps")
extern class UiCommandInput {}

/** The `CommandItem` component. */
@:jsRequire("@nextjshx/showcase-ui/command", "CommandItem")
@:genes.jsxComponentProps("showcase.ui.Command.CommandItemProps")
extern class UiCommandItem {}

/** The `CommandList` component. */
@:jsRequire("@nextjshx/showcase-ui/command", "CommandList")
@:genes.jsxComponentProps("showcase.ui.Command.CommandListProps")
extern class UiCommandList {}

/** The `CommandSeparator` component. */
@:jsRequire("@nextjshx/showcase-ui/command", "CommandSeparator")
@:genes.jsxComponentProps("showcase.ui.Command.CommandSeparatorProps")
extern class UiCommandSeparator {}

/** The `CommandShortcutLabel` component. */
@:jsRequire("@nextjshx/showcase-ui/command", "CommandShortcutLabel")
@:genes.jsxComponentProps("showcase.ui.Command.CommandShortcutLabelProps")
extern class UiCommandShortcutLabel {}
