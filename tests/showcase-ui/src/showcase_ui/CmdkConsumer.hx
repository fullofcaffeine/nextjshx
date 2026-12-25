package showcase_ui;

import genes.react.Element;
import nextjs.raw.integrations.cmdk.Command.CommandDialog;
import nextjs.raw.integrations.cmdk.Command.CommandEmpty;
import nextjs.raw.integrations.cmdk.Command.CommandGroup;
import nextjs.raw.integrations.cmdk.Command.CommandInput;
import nextjs.raw.integrations.cmdk.Command.CommandInputProps;
import nextjs.raw.integrations.cmdk.Command.CommandItem;
import nextjs.raw.integrations.cmdk.Command.CommandList;
import nextjs.raw.integrations.cmdk.Command.CommandRoot;
import nextjs.raw.integrations.cmdk.Command.CommandSeparator;

/**
 * Uses the cmdk bindings of NextJsHx directly, without the shared UI.
 *
 * No sample app does this, so this file is their only compile test. Strict
 * TypeScript then checks each prop against the real package.
 */
class CmdkConsumer {
	public static function render():Element {
		final input:CommandInputProps = {placeholder: "Search", autoFocus: true};
		return <CommandDialog open onOpenChange={_ -> {}} label="Direct commands">
			<CommandRoot label="Direct commands" loop shouldFilter={false} onValueChange={_ -> {}}>
				<CommandInput {...input} />
				<CommandList label="Results">
					<CommandEmpty>Nothing here.</CommandEmpty>
					<CommandGroup heading="Notes">
						<CommandItem value="open" keywords={["note"]} onSelect={_ -> {}}>Open</CommandItem>
					</CommandGroup>
					<CommandSeparator alwaysRender />
				</CommandList>
			</CommandRoot>
		</CommandDialog>;
	}
}
