"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isLensActive, useLens, type Lens } from "@/lib/todos/lens";
import { cn } from "@/lib/utils";

type Choice<T extends string> = { label: string; value: T };

const statusChoices: Choice<Lens["status"]>[] = [
  { label: "All work", value: "all" },
  { label: "Open", value: "open" },
  { label: "Complete", value: "done" },
];
const priorityChoices: Choice<Lens["priority"]>[] = [
  { label: "All levels", value: "all" },
  { label: "P0", value: "P0" },
  { label: "P1", value: "P1" },
  { label: "P2", value: "P2" },
];
const viewChoices: Choice<Lens["view"]>[] = [
  { label: "List", value: "list" },
  { label: "Board", value: "board" },
];

export function LensPanel({ shown, open, total }: { shown: number; open: number; total: number }) {
  const [lens, setLens] = useLens();

  return (
    <section className="discovery-panel" aria-labelledby="discovery-title">
      <div className="discovery-intro">
        <div>
          <p className="eyebrow">Live field lens / URL-owned</p>
          <h2 id="discovery-title">Find the next useful move.</h2>
        </div>
        <p>
          Every control is shareable. Status and view changes join browser history; search edits
          refine the current entry.
        </p>
      </div>
      <div className="discovery-grid">
        <div className="discovery-search">
          <label htmlFor="todo-search">Search title or note</label>
          <Input
            id="todo-search"
            type="search"
            value={lens.search}
            placeholder="Try “production”"
            autoComplete="off"
            maxLength={80}
            className="ledger-input discovery-input"
            onChange={(event) => setLens({ search: event.target.value }, { history: "replace" })}
          />
        </div>
        <ChoiceGroup
          legend="Status"
          choices={statusChoices}
          selected={lens.status}
          onSelect={(status) => setLens({ status })}
        />
        <ChoiceGroup
          legend="Priority"
          choices={priorityChoices}
          selected={lens.priority}
          onSelect={(priority) => setLens({ priority })}
        />
        <ChoiceGroup
          legend="View"
          className="lens-view"
          choices={viewChoices}
          selected={lens.view}
          onSelect={(view) => setLens({ view })}
        />
      </div>
      <div className="discovery-foot">
        <p id="todo-count" aria-live="polite">
          {shown} shown / {open} open / {total} total
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!isLensActive(lens)}
          className="reset-lens"
          onClick={() => setLens(null)}
        >
          Reset lens
        </Button>
      </div>
    </section>
  );
}

function ChoiceGroup<T extends string>({
  legend,
  className,
  choices,
  selected,
  onSelect,
}: {
  legend: string;
  className?: string;
  choices: Choice<T>[];
  selected: T;
  onSelect: (value: T) => void;
}) {
  return (
    <fieldset className={cn("lens-group", className)}>
      <legend>{legend}</legend>
      <div>
        {choices.map(({ label, value }) => (
          <Button
            key={value}
            type="button"
            variant={value === selected ? "default" : "ghost"}
            size="sm"
            className="lens-option"
            aria-pressed={value === selected}
            onClick={() => onSelect(value)}
          >
            {label}
          </Button>
        ))}
      </div>
    </fieldset>
  );
}
