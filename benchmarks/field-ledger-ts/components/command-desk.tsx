"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { useLens, type Lens } from "@/lib/todos/lens";
import type { Todo } from "@/lib/todos/schema";

const TRIGGER_ID = "todo-command-trigger";

type Command = {
  value: string;
  code: string;
  label: string;
  description: string;
  keywords: string[];
} & (
  | { focus: "todo-title" | "todo-search" }
  /** `null` resets every lens parameter to its default. */
  | { lens: Partial<Lens> | null }
);

const moveCommands: Command[] = [
  {
    value: "move:create",
    code: "N",
    label: "File a new field note",
    description: "Move to the validated intake form.",
    keywords: ["new", "create", "add", "capture", "intake"],
    focus: "todo-title",
  },
  {
    value: "move:search",
    code: "/",
    label: "Focus ledger search",
    description: "Continue typing in the URL-backed search field.",
    keywords: ["find", "query", "filter", "lookup"],
    focus: "todo-search",
  },
];

const STATUS_COPY = "Write the chosen status to the shareable URL.";
const PRIORITY_COPY = "Write the chosen priority to the shareable URL.";

const lensCommands: Command[] = [
  {
    value: "lens:status:all",
    code: "A",
    label: "Show all work",
    description: STATUS_COPY,
    keywords: ["status", "any", "everything"],
    lens: { status: "all" },
  },
  {
    value: "lens:status:open",
    code: "O",
    label: "Show open work",
    description: STATUS_COPY,
    keywords: ["status", "active", "unfinished"],
    lens: { status: "open" },
  },
  {
    value: "lens:status:done",
    code: "C",
    label: "Show completed work",
    description: STATUS_COPY,
    keywords: ["status", "done", "complete", "archive"],
    lens: { status: "done" },
  },
  {
    value: "lens:priority:all",
    code: "P*",
    label: "Show every priority",
    description: PRIORITY_COPY,
    keywords: ["priority", "any", "everything"],
    lens: { priority: "all" },
  },
  {
    value: "lens:priority:P0",
    code: "P0",
    label: "Show critical work",
    description: PRIORITY_COPY,
    keywords: ["priority", "P0", "urgent", "critical"],
    lens: { priority: "P0" },
  },
  {
    value: "lens:priority:P1",
    code: "P1",
    label: "Show important work",
    description: PRIORITY_COPY,
    keywords: ["priority", "P1", "important"],
    lens: { priority: "P1" },
  },
  {
    value: "lens:priority:P2",
    code: "P2",
    label: "Show routine work",
    description: PRIORITY_COPY,
    keywords: ["priority", "P2", "routine"],
    lens: { priority: "P2" },
  },
  {
    value: "lens:view:list",
    code: "L",
    label: "Use the ordered list",
    description: "Return to one sortable ordered ledger.",
    keywords: ["view", "list", "order", "sortable"],
    lens: { view: "list" },
  },
  {
    value: "lens:view:board",
    code: "B",
    label: "Use the status board",
    description: "Survey open and completed status lanes.",
    keywords: ["view", "board", "lanes", "kanban"],
    lens: { view: "board" },
  },
  {
    value: "lens:reset",
    code: "00",
    label: "Reset the lens",
    description: "Return status, priority, view, and search to defaults.",
    keywords: ["clear", "default", "all", "remove filters"],
    lens: null,
  },
];

/** A ⌘K / Ctrl+K command palette for lens changes, focus moves, and opening visible notes. */
export function CommandDesk({ todos }: { todos: Todo[] }) {
  const router = useRouter();
  const [, setLens] = useLens();
  const [open, setOpen] = useState(false);
  const returnFocusTo = useRef(TRIGGER_ID);

  function changeOpen(next: boolean) {
    setOpen(next);
    if (next) return;
    const target = returnFocusTo.current;
    returnFocusTo.current = TRIGGER_ID;
    // cmdk's dialog has no Radix trigger to restore focus to, so restore it once the dialog unmounts.
    setTimeout(() => document.getElementById(target)?.focus());
  }

  function run(command: Command) {
    if ("focus" in command) returnFocusTo.current = command.focus;
    else setLens(command.lens);
    changeOpen(false);
  }

  const toggleFromShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey) && !event.altKey) {
      event.preventDefault();
      changeOpen(!open);
    }
  });
  useEffect(() => {
    document.addEventListener("keydown", toggleFromShortcut);
    return () => document.removeEventListener("keydown", toggleFromShortcut);
  }, []);

  return (
    <section className="command-register" aria-labelledby="command-register-title">
      <div className="command-register-copy">
        <p className="eyebrow">Keyboard desk / typed intents</p>
        <div>
          <h2 id="command-register-title">Move without leaving the ledger.</h2>
          <p>
            Search commands, change the shareable lens, or open a visible field note from one
            focused surface.
          </p>
        </div>
      </div>
      <Button
        id={TRIGGER_ID}
        type="button"
        variant="outline"
        className="command-trigger"
        aria-haspopup="dialog"
        onClick={() => changeOpen(true)}
      >
        <span>Open command desk</span>
        <kbd aria-label="Control or Command plus K">
          <span aria-hidden="true">⌘</span>K
        </kbd>
      </Button>
      <CommandDialog
        open={open}
        onOpenChange={changeOpen}
        label="Field Ledger command desk"
        loop
        overlayClassName="command-overlay"
        contentClassName="command-dialog"
      >
        <header className="command-dialog-head">
          <p className="eyebrow">Field Ledger / Command desk</p>
          <p>Type an intent. Every lens change stays in the URL.</p>
        </header>
        <CommandInput placeholder="Search moves, lenses, and visible notes…" />
        <CommandList label="Available Field Ledger commands">
          <CommandEmpty>
            <p>No command matches this coordinate.</p>
            <span>Try “open”, “board”, or a field-note title.</span>
          </CommandEmpty>
          <CommandGroup heading="Move">
            {moveCommands.map((command) => (
              <CommandEntry key={command.value} command={command} onSelect={() => run(command)} />
            ))}
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup heading="Lens">
            {lensCommands.map((command) => (
              <CommandEntry key={command.value} command={command} onSelect={() => run(command)} />
            ))}
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup heading="Visible field notes">
            {todos.map((todo) => (
              <CommandItem
                key={todo.id}
                value={`todo:open:${todo.id}`}
                keywords={[
                  todo.title,
                  todo.note,
                  todo.priority,
                  todo.completed ? "complete" : "open",
                ]}
                onSelect={() => {
                  changeOpen(false);
                  router.push(`/todos/${todo.id}`);
                }}
              >
                <span className="command-item-code" aria-hidden="true">
                  {todo.priority}
                </span>
                <span className="command-item-copy">
                  <strong>Open “{todo.title}”</strong>
                  <small>{todo.note}</small>
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
        <footer className="command-dialog-foot">
          <span>
            <kbd>↑↓</kbd> survey
          </span>
          <span>
            <kbd>↵</kbd> commit
          </span>
          <span>
            <kbd>esc</kbd> close
          </span>
        </footer>
      </CommandDialog>
    </section>
  );
}

function CommandEntry({ command, onSelect }: { command: Command; onSelect: () => void }) {
  return (
    <CommandItem
      value={command.value}
      // cmdk filters on `value` and `keywords`, so include the visible copy alongside the aliases.
      keywords={[command.label, command.description, ...command.keywords]}
      onSelect={onSelect}
    >
      <span className="command-item-code" aria-hidden="true">
        {command.code}
      </span>
      <span className="command-item-copy">
        <strong>{command.label}</strong>
        <small>{command.description}</small>
      </span>
    </CommandItem>
  );
}
