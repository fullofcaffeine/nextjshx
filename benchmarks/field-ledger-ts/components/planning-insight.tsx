"use client";

import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";

import { planningSnapshot } from "@/lib/todos/lens";
import type { Todo } from "@/lib/todos/schema";
import { cn } from "@/lib/utils";

export function PlanningInsight({ todos, filtered }: { todos: Todo[]; filtered: boolean }) {
  const planning = planningSnapshot(todos);
  const scope = filtered ? "Current lens" : "All work";

  let urgency = `${planning.urgentOpen} urgent P0 field notes remain.`;
  if (planning.total === 0) urgency = "No field notes are visible in this lens.";
  else if (planning.urgentOpen === 0) urgency = "No urgent P0 work remains in this lens.";
  else if (planning.urgentOpen === 1) urgency = "1 urgent P0 field note remains.";

  return (
    <section
      className="planning-insight"
      aria-labelledby="planning-title"
      data-planning-scope={filtered ? "filtered" : "all"}
    >
      <div className="planning-copy">
        <div>
          <p className="eyebrow">Priority runway / {scope}</p>
          <h2 id="planning-title">See where the work is sitting.</h2>
        </div>
        <p>
          Open and filed notes share one typed projection, so the chart, summary, and table cannot
          disagree about the current lens.
        </p>
      </div>
      <div className="planning-summary" aria-live="polite">
        <p>
          <strong data-planning-open>{planning.open}</strong>
          <span>Open</span>
        </p>
        <p>
          <strong data-planning-completed>{planning.filed}</strong>
          <span>Filed</span>
        </p>
        <p>
          <strong data-planning-percent>{planning.percentComplete}%</strong>
          <span>Complete</span>
        </p>
        <p className={cn("planning-urgent", planning.urgentOpen > 0 && "is-active")}>{urgency}</p>
      </div>
      <div className="planning-visual">
        <div className="planning-plot">
          <div className="planning-legend" aria-hidden="true">
            <span className="is-open">Open</span>
            <span className="is-filed">Filed</span>
          </div>
          <BarChart
            data={planning.rows}
            responsive
            accessibilityLayer
            layout="vertical"
            className="planning-chart"
            desc="Open and completed field notes grouped by P0, P1, and P2 priority."
            margin={{ top: 8, right: 8, bottom: 8, left: 0 }}
            tabIndex={0}
          >
            <CartesianGrid
              horizontal={false}
              vertical
              stroke="var(--planning-grid)"
              strokeDasharray="2 4"
            />
            <XAxis
              type="number"
              allowDecimals={false}
              axisLine={false}
              tickLine={false}
              tickCount={2}
            />
            <YAxis
              type="category"
              dataKey="priority"
              axisLine={false}
              tickLine={false}
              width={34}
            />
            <Bar
              dataKey="open"
              name="Open"
              fill="var(--planning-open)"
              stackId="work"
              barSize={18}
              isAnimationActive={false}
            />
            <Bar
              dataKey="filed"
              name="Filed"
              fill="var(--planning-filed)"
              stackId="work"
              barSize={18}
              isAnimationActive={false}
            />
          </BarChart>
        </div>
        <div className="planning-table-wrap">
          <table className="planning-table">
            <caption>
              Planning values for {scope.toLowerCase()}; the same values are drawn in the chart.
            </caption>
            <thead>
              <tr>
                <th scope="col">Priority</th>
                <th scope="col">Open</th>
                <th scope="col">Filed</th>
                <th scope="col">Total</th>
              </tr>
            </thead>
            <tbody>
              {planning.rows.map((row) => (
                <tr key={row.priority} data-planning-priority={row.priority}>
                  <th scope="row">{row.priority}</th>
                  <td>{row.open}</td>
                  <td>{row.filed}</td>
                  <td>{row.open + row.filed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
