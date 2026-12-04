// The agents that the D8 runner can run (docs/dx-benchmark.md#d8-runner).
//
// The runner is the one harness of the D8 rules. It gives every agent the same
// prompt, the same tools, the same context limit, and the same budget cap, and
// it prices every model call itself. An agent adapter only connects one model
// to that harness.
//
// Only the deterministic stub exists. Real agents spend money, and the owner
// has not yet chosen the models and the budget (Beads nxhx-fpo). The adapter
// point for a real agent is marked below. This file calls no paid API.

import fs from "node:fs";

/**
 * One model call, in the harness's token classes. `fromAnthropicUsage` in
 * d8-runner.mjs makes it from a Messages API `usage` object.
 *
 * @typedef {object} ModelCall
 * @property {string} model          the price-table id of the model that answered
 * @property {number} uncachedInput  input tokens read without the cache
 * @property {number} cacheWrite     input tokens written to the cache (all TTLs)
 * @property {number} cacheWrite1h   the part of cacheWrite with the 1-hour TTL
 * @property {number} cacheRead      input tokens read from the cache
 * @property {number} output         output tokens
 */

/**
 * What the harness gives an agent for one run.
 *
 * @typedef {object} AgentSession
 * @property {string} prompt   the full prompt: the one fixed template with the task text in it
 * @property {string} appDir   the fixture folder; the agent's shell starts there
 * @property {{ budgetUsd: number, contextTokens: number }} limits
 * @property {AbortSignal} signal  aborts when the run's time limit passes
 * @property {{
 *   shell(command: string, options?: { timeoutMs?: number }): Promise<{ exitCode: number | null, signal: string | null, timedOut: boolean, stdout: string, stderr: string }>,
 *   readFile(relativePath: string): Promise<string>,
 *   writeFile(relativePath: string, text: string): Promise<void>,
 * }} tools  the harness tools: `shell` runs in the OS sandbox with the network off;
 *           the file tools refuse every path outside the fixture
 * @property {{ record(call: ModelCall): { stop: boolean, reason?: "budget-cap" | "context-limit" } }} meter
 *           call `record` after every model call, before acting on the answer; stop when it says so
 */

/**
 * How the run ended. `done` means that the agent said that it was done.
 *
 * @typedef {object} AgentResult
 * @property {"done" | "budget-cap" | "context-limit" | "timeout" | "error"} endReason
 * @property {string} [error]  a short reason when endReason is "error"
 */

// The stub's usage per turn: fixed numbers, so a dry run always prices the same
// tokens. The shape is a Messages API usage object, as a real adapter gets it.
function stubUsage(turn, inputText, outputText) {
  const cacheWrite = turn === 0 ? 3000 : 400;
  return {
    input_tokens: Math.ceil(inputText.length / 4) + 20,
    cache_creation_input_tokens: cacheWrite,
    cache_read_input_tokens: turn === 0 ? 0 : 3000 + 400 * (turn - 1),
    output_tokens: Math.ceil(outputText.length / 4) + 40,
    cache_creation: { ephemeral_5m_input_tokens: cacheWrite, ephemeral_1h_input_tokens: 0 },
  };
}

/**
 * A deterministic agent for dry runs. It reads the prompt, runs one command in
 * the sandboxed shell, writes the canned files for its task and side, if the
 * patch file has any, and says that it is done. With no canned files it makes
 * no change. It reports token usage for each turn in the Messages API shape.
 *
 * `patches` maps a task id to a side to `{ "<path in the fixture>": "<text>" }`.
 */
export function stubAgent({ patches = {}, model, fromUsage }) {
  return {
    name: "stub",
    async run(session, task) {
      let turn = 0;
      const step = (input, output) => session.meter.record(fromUsage(model, stubUsage(turn++, input, output)));
      if (step(session.prompt, "I will read AGENTS.md and check the toolchain.").stop) return { endReason: "budget-cap" };
      const probe = await session.tools.shell("node --version");
      if (step(probe.stdout + probe.stderr, "Writing the change.").stop) return { endReason: "budget-cap" };
      const files = patches[task.id]?.[task.side] ?? {};
      for (const [file, text] of Object.entries(files)) {
        await session.tools.writeFile(file, text);
        if (step(file, text).stop) return { endReason: "budget-cap" };
      }
      if (step("", "DONE").stop) return { endReason: "budget-cap" };
      return { endReason: "done" };
    },
  };
}

function readPatches(file) {
  if (file === undefined) return {};
  const patches = JSON.parse(fs.readFileSync(file, "utf8"));
  const valid = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const ok =
    valid(patches) &&
    Object.values(patches).every(
      (sides) => valid(sides) && Object.values(sides).every((files) => valid(files) && Object.values(files).every((text) => typeof text === "string")),
    );
  if (!ok) throw new Error(`${file} must map each task id to each side to { "<path>": "<text>" }`);
  return patches;
}

/**
 * Returns the agent adapter named `name`.
 *
 * ADAPTER POINT FOR REAL AGENTS. A real adapter returns `{ name, run(session, task) }`
 * like the stub, with these rules:
 *
 * - Send exactly `session.prompt`, and give the model only `session.tools`
 *   (shell, readFile, writeFile). Run every tool call through them, so each
 *   command runs in the sandbox with the network off. Only the model API call
 *   itself leaves this process.
 * - Call `session.meter.record(fromAnthropicUsage(model, response.usage))`
 *   after every model call, and stop when it returns `stop: true`. The harness
 *   prices the calls itself; the adapter never reports a cost.
 * - Keep each request within `session.limits.contextTokens`.
 * - Return `{ endReason: "done" }` only when the model ends its turn and says
 *   that it is done; stop on `session.signal`.
 * - Use `task.id` and `task.side` for logging only; never show them to the model.
 *
 * Two routes are open (nxhx-fpo): Claude models through the Messages API with
 * a manual tool loop, or Claude Code. Claude Code runs its own tools, so an
 * adapter for it must start them under the runner's sandbox profile, and read
 * the usage of each model call from its output. Neither exists yet: the owner
 * decides the models and the budget first.
 */
export function createAgent(name, { patchesFile, model, fromUsage }) {
  if (name === "stub") return stubAgent({ patches: readPatches(patchesFile), model, fromUsage });
  throw new Error(
    `no D8 agent adapter named ${JSON.stringify(name)}: only "stub" exists. Real agents wait for the owner's choice of models and budget (nxhx-fpo); see the adapter point in scripts/benchmarks/d8-agents.mjs`,
  );
}
