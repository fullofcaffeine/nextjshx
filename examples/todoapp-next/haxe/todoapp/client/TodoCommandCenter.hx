package todoapp.client;

import nextjs.raw.navigation.AppRouterInstance;
import showcase.ui.Button.ButtonType;
import showcase.ui.Button.ButtonVariant;
import showcase.ui.Button.ButtonAriaHasPopup;
import showcase.ui.Command.UiCommandDialog;
import showcase.ui.Command.UiCommandEmpty;
import showcase.ui.Command.UiCommandGroup;
import showcase.ui.Command.UiCommandInput;
import showcase.ui.Command.UiCommandItem;
import showcase.ui.Command.UiCommandList;
import showcase.ui.Command.UiCommandSeparator;
import todoapp.app.TodoDetailPage;
import todoapp.client.TodoDiscovery.TodoDiscoveryModel;

typedef TodoCommandCenterProps = {
	final open:Bool;
	final setOpen:Bool->Void;
	final discovery:TodoDiscoveryModel;
	final visibleTodos:Array<Todo>;
	final router:AppRouterInstance;
}

/**
 * One command: what the dialog shows, and what the command does.
 *
 * Every field without `?` is required, so a new command cannot miss its label
 * or its action. `run` is the action itself, so no code reads cmdk's search
 * text to decide what to do.
 */
private typedef TodoCommand = {
	final value:String;
	final code:String;
	final label:String;
	final description:String;
	final keywords:Array<String>;

	/** The element that gets the focus afterwards. Without it: the trigger button. */
	final ?focus:TodoFocusTarget;

	final run:Void->Void;
}

private enum abstract TodoFocusTarget(String) to String {
	final Trigger = "todo-command-trigger";
	final Create = "todo-title";
	final Search = "todo-search";
}

/**
 * Renders the keyboard command surface inside the existing client boundary.
 *
 * cmdk owns accessible dialog/list behavior. Haxe owns the command records,
 * URL-backed intent calls, and route construction. This is a module function
 * because it has no component boundary or class identity of its own; the
 * surrounding `SortableTodoList` Client Component owns hydration.
 */
function render(props:TodoCommandCenterProps):Element {
	function item(command:TodoCommand):Element {
		return commandItem(command, () -> {
			command.run();
			props.setOpen(false);
		});
	}
	// Lists and property reads stay out of the markup: inside it, they give
	// holder objects in the TypeScript. A local that a callback also uses does
	// too, so `updateOpen` is only the prop.
	final open = props.open;
	final updateOpen = props.setOpen;
	final moveItems = moveCommands.map(item);
	final lensItems = lensCommands(props.discovery).map(item);
	final todoItems = props.visibleTodos.map(todo -> todoCommandItem(todo, props));

	return <section className="command-register" aria-labelledby="command-register-title">
			<div className="command-register-copy">
				<p className="eyebrow">Keyboard desk / typed intents</p>
				<div><h2 id="command-register-title">Move without leaving the ledger.</h2><p>Search commands, change the shareable lens, or open a visible field note from one focused surface.</p></div>
			</div>
			<UiButton
				id="todo-command-trigger"
				type={Button}
				variant={Outline}
				className="command-trigger"
				ariaHasPopup={Dialog}
				onClick={_ -> props.setOpen(true)}
			>
				<span>Open command desk</span><kbd aria-label="Control or Command plus K"><span aria-hidden="true">⌘</span>K</kbd>
			</UiButton>
			<UiCommandDialog
				open={open}
				onOpenChange={updateOpen}
				modKShortcut
				returnFocusId={Trigger}
				label="Field Ledger command desk"
				loop
				overlayClassName="command-overlay"
				contentClassName="command-dialog"
			>
				<header className="command-dialog-head">
					<p className="eyebrow">Field Ledger / Command desk</p>
					<p>Type an intent. Every lens change stays in the URL.</p>
				</header>
				<UiCommandInput placeholder="Search moves, lenses, and visible notes…" autoFocus />
				<UiCommandList label="Available Field Ledger commands">
					<UiCommandEmpty><p>No command matches this coordinate.</p><span>Try “open”, “board”, or a field-note title.</span></UiCommandEmpty>
					<UiCommandGroup heading="Move">{moveItems}</UiCommandGroup>
					<UiCommandSeparator />
					<UiCommandGroup heading="Lens">{lensItems}</UiCommandGroup>
					<UiCommandSeparator />
					<UiCommandGroup heading="Visible field notes">{todoItems}</UiCommandGroup>
				</UiCommandList>
				<footer className="command-dialog-foot"><span><kbd>↑↓</kbd> survey</span><span><kbd>↵</kbd> commit</span><span><kbd>esc</kbd> close</span></footer>
			</UiCommandDialog>
		</section>;
}

/** The commands that only move the focus. */
private final moveCommands:Array<TodoCommand> = [
	{
		value: "move:create",
		code: "N",
		label: "File a new field note",
		description: "Move to the validated intake form.",
		keywords: ["new", "create", "add", "capture", "intake"],
		focus: Create,
		run: () -> {}
	},
	{
		value: "move:search",
		code: "/",
		label: "Focus ledger search",
		description: "Continue typing in the URL-backed search field.",
		keywords: ["find", "query", "filter", "lookup"],
		focus: Search,
		run: () -> {}
	}
];

/** The commands that change the URL-owned lens. */
function lensCommands(discovery:TodoDiscoveryModel):Array<TodoCommand> {
	final statusCopy = "Write the chosen status to the shareable URL.";
	final priorityCopy = "Write the chosen priority to the shareable URL.";
	return [
		{
			value: "lens:status:all",
			code: "A",
			label: "Show all work",
			description: statusCopy,
			keywords: ["status", "any", "everything"],
			run: () -> discovery.selectStatus(All)
		},
		{
			value: "lens:status:open",
			code: "O",
			label: "Show open work",
			description: statusCopy,
			keywords: ["status", "active", "unfinished"],
			run: () -> discovery.selectStatus(Open)
		},
		{
			value: "lens:status:done",
			code: "C",
			label: "Show completed work",
			description: statusCopy,
			keywords: ["status", "done", "complete", "archive"],
			run: () -> discovery.selectStatus(Done)
		},
		{
			value: "lens:priority:all",
			code: "P*",
			label: "Show every priority",
			description: priorityCopy,
			keywords: ["priority", "any", "everything"],
			run: () -> discovery.selectPriority(All)
		},
		{
			value: "lens:priority:P0",
			code: "P0",
			label: "Show critical work",
			description: priorityCopy,
			keywords: ["priority", "P0", "urgent", "critical"],
			run: () -> discovery.selectPriority(Critical)
		},
		{
			value: "lens:priority:P1",
			code: "P1",
			label: "Show important work",
			description: priorityCopy,
			keywords: ["priority", "P1", "important"],
			run: () -> discovery.selectPriority(Important)
		},
		{
			value: "lens:priority:P2",
			code: "P2",
			label: "Show routine work",
			description: priorityCopy,
			keywords: ["priority", "P2", "routine"],
			run: () -> discovery.selectPriority(Routine)
		},
		{
			value: "lens:view:list",
			code: "L",
			label: "Use the ordered list",
			description: "Return to one sortable ordered ledger.",
			keywords: ["view", "list", "order", "sortable"],
			run: () -> discovery.selectView(List)
		},
		{
			value: "lens:view:board",
			code: "B",
			label: "Use the status board",
			description: "Survey open and completed status lanes.",
			keywords: ["view", "board", "lanes", "kanban"],
			run: () -> discovery.selectView(Board)
		},
		{
			value: "lens:reset",
			code: "00",
			label: "Reset the lens",
			description: "Return status, priority, view, and search to defaults.",
			keywords: ["clear", "default", "all", "remove filters"],
			run: () -> discovery.resetFilters()
		}
	];
}

/** Builds the dialog row of one command. */
function commandItem(command:TodoCommand, select:Void->Void):Element {
	// cmdk searches `value` and `keywords`, not the children. So the keywords
	// also hold the text that the user can read.
	final value = command.value;
	final keywords = [command.label, command.description].concat(command.keywords);
	final focus = command.focus ?? Trigger;
	return <UiCommandItem
		key={value}
		value={value}
		keywords={keywords}
		focusTargetId={focus}
		onSelect={_ -> select()}
	>
		<span className="command-item-code" aria-hidden="true">{command.code}</span>
		<span className="command-item-copy"><strong>{command.label}</strong><small>{command.description}</small></span>
	</UiCommandItem>;
}

/** Builds the dialog row that opens one visible Todo record. */
function todoCommandItem(todo:Todo, props:TodoCommandCenterProps):Element {
	final value = 'todo:open:${todo.id}';
	final keywords = [
		todo.title,
		todo.note,
		todo.priority.value(),
		todo.completed ? "complete" : "open"
	];
	return <UiCommandItem
		key={value}
		value={value}
		keywords={keywords}
		onSelect={_ -> {
			props.setOpen(false);
			props.router.push(TodoDetailPage.href({id: todo.id}));
		}}
	>
		<span className="command-item-code" aria-hidden="true">{todo.priority.value()}</span>
		<span className="command-item-copy"><strong>{'Open “${todo.title}”'}</strong><small>{todo.note}</small></span>
	</UiCommandItem>;
}
