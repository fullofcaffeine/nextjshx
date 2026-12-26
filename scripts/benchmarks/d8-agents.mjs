// The agents that the D8 runner can run (docs/dx-benchmark.md#d8-runner).
//
// The runner is the one harness of the D8 rules. It gives every agent the same
// prompt, the same tools, the same context limit, and the same budget cap, and
// it prices every model call itself. An agent adapter only connects one model
// to that harness.
//
// Two agents exist: the deterministic stub, and `messages-api`, which runs a
// Claude model through the Messages API (d8-messages-agent.mjs). A pass with
// the real API spends money, so it needs the cap that the owner approved
// (Beads nxhx-fpo). The rules for an adapter are at the adapter point below.

import fs from "node:fs";

import { messagesAgent } from "./d8-messages-agent.mjs";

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
 * @property {{
 *   begin(): { record(call: ModelCall): MeterAnswer, abandon(reason: string): void, refuse(reason: string): void },
 *   record(call: ModelCall): MeterAnswer,
 * }} meter  call `begin()` before sending each model request, then the request's
 *           `record` with its usage before acting on the answer, or `abandon`
 *           when it ended without usage (aborted, or an error), or `refuse`
 *           when the provider turned it away and bills nothing; stop when
 *           `record` says so. `meter.record` is a request that begins and ends at once.
 */

/**
 * @typedef {{ stop: boolean, reason?: "budget-cap" | "context-limit" | "closed" | "unpriced" | "sealed" }} MeterAnswer
 */

/**
 * How the run ended. `done` means that the agent said that it was done.
 *
 * @typedef {object} AgentResult
 * @property {"done" | "budget-cap" | "context-limit" | "timeout" | "error"} endReason
 * @property {string} [error]  a short reason when endReason is "error"
 * @property {boolean} [providerFault]  the provider failed, not the agent: the run is a harness fault
 */

/**
 * What the provider billed the pass's dedicated API key, from the provider's
 * own usage records, in the harness's token classes. The runner compares it
 * with the metered tokens of the pass.
 *
 * @typedef {object} ProviderUsage
 * @property {1} schemaVersion
 * @property {string} source  where the total comes from
 * @property {string} model   the price-table id of the pass's model
 * @property {{ uncachedInput: number, cacheWrite: number, cacheWrite1h?: number, cacheRead: number, output: number }} tokens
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
 * A deterministic agent for dry runs. It sees only what an agent sees: the
 * prompt and the fixture. It runs one command in the sandboxed shell, finds
 * its canned change by a text in the prompt and its side by the fixture
 * (Field Ledger has a `nextjshx.config.json`), writes those files, and says
 * that it is done. With no canned change it makes no change. It reports token
 * usage for each turn in the Messages API shape.
 *
 * It meters as a real adapter must: it opens each request on the meter
 * before it "sends" it, and records the usage when the answer comes. Its
 * `providerUsage()` is its own tally of every request that it was billed for
 * in the pass, as a provider's usage page gives it for a dedicated key. With
 * `abortTurn`, the request of that turn is aborted: billed, but its usage
 * never reaches the meter, as a real aborted request. The tests use it.
 *
 * `patches` lists `{ task, promptIncludes, commands, files: { nextjshx: {...}, twin: {...} } }`,
 * where each side maps a path in the fixture to its text. `commands` is
 * optional: shell commands that the stub runs in the sandboxed shell before
 * it writes the files, on both sides, for example an offline `npm install`
 * of a package that the task needs.
 */
export function stubAgent({ patches = [], model, fromUsage, abortTurn = null }) {
  const billed = { uncachedInput: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 };
  const bill = (call) => {
    for (const name of Object.keys(billed)) billed[name] += call[name];
  };
  return {
    name: "stub",
    async providerUsage() {
      return { schemaVersion: 1, source: "the stub's own tally of the requests that it was billed for", model, tokens: { ...billed } };
    },
    async run(session) {
      let turn = 0;
      const step = (input, output) => {
        if (turn === abortTurn) {
          const aborted = session.meter.begin();
          bill(fromUsage(model, stubUsage(turn++, input, "")));
          aborted.abandon("the stub aborted it");
        }
        const request = session.meter.begin();
        const call = fromUsage(model, stubUsage(turn++, input, output));
        bill(call);
        return request.record(call);
      };
      if (step(session.prompt, "I will read AGENTS.md and check the toolchain.").stop) return { endReason: "budget-cap" };
      const probe = await session.tools.shell("node --version");
      if (step(probe.stdout + probe.stderr, "Writing the change.").stop) return { endReason: "budget-cap" };
      const role = await session.tools.readFile("nextjshx.config.json").then(
        () => "nextjshx",
        () => "twin",
      );
      const patch = patches.find((entry) => session.prompt.includes(entry.promptIncludes));
      for (const command of patch?.commands ?? []) {
        const ran = await session.tools.shell(command);
        if (step(command + ran.stdout + ran.stderr, "Next step.").stop) return { endReason: "budget-cap" };
      }
      for (const [file, text] of Object.entries(patch?.files?.[role] ?? {})) {
        await session.tools.writeFile(file, text);
        if (step(file, text).stop) return { endReason: "budget-cap" };
      }
      if (step("", "DONE").stop) return { endReason: "budget-cap" };
      return { endReason: "done" };
    },
  };
}

function readPatches(file) {
  if (file === undefined) return [];
  const patches = JSON.parse(fs.readFileSync(file, "utf8"));
  const files = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value) && Object.values(value).every((text) => typeof text === "string");
  const ok =
    Array.isArray(patches) &&
    patches.every(
      (entry) =>
        typeof entry?.task === "string" &&
        typeof entry.promptIncludes === "string" &&
        entry.promptIncludes !== "" &&
        (entry.commands === undefined || (Array.isArray(entry.commands) && entry.commands.every((command) => typeof command === "string" && command !== ""))) &&
        ["nextjshx", "twin"].every((role) => entry.files?.[role] === undefined || files(entry.files[role])),
    );
  if (!ok) throw new Error(`${file} must list { task, promptIncludes, commands: ["<shell command>"], files: { nextjshx: { "<path>": "<text>" }, twin: { ... } } }, where commands is optional`);
  return patches;
}

/**
 * Returns the agent adapter named `name`.
 *
 * ADAPTER POINT FOR REAL AGENTS. A real adapter returns `{ name, run(session) }`
 * like the stub, with these rules:
 *
 * - Send exactly `session.prompt`, and give the model only `session.tools`
 *   (shell, readFile, writeFile). Run every tool call through them, so each
 *   command runs in the sandbox with the network off. Only the model API call
 *   itself leaves this process.
 * - Call `const request = session.meter.begin()` before sending each model
 *   request, then `request.record(fromAnthropicUsage(model, response.usage))`
 *   when the answer comes, and stop when it returns `stop: true`. When a
 *   request ends without usage (aborted on `session.signal`, a lost stream,
 *   an error after the provider took it), call `request.abandon(reason)`: the
 *   provider may still bill it, so the run records it with an unknown cost.
 *   When the provider turned it away before a model worked on it (a rate
 *   limit), call `request.refuse(reason)`: it costs nothing, and the run
 *   counts it. Each sending is a request of its own, a repeated one too.
 *   The harness prices the calls itself; the adapter never reports a cost.
 * - Let a request in flight finish, or abandon it, and then return. After the
 *   session ends, the harness waits up to a minute (after the grading) for
 *   the adapter's `run` to return and for each open request; then it prices
 *   the run. A request still open then has an unknown cost, and a `run` that
 *   has not returned is a harness fault.
 * - Offer `providerUsage()` when the provider can give the usage of the
 *   pass's dedicated API key (a ProviderUsage). The runner calls it after the
 *   last run, and the report compares it with the metered tokens. Without it,
 *   the owner gives the total to `report --provider-usage <file>`.
 * - Keep each request within `session.limits.contextTokens`.
 * - Return `{ endReason: "done" }` only when the model ends its turn and says
 *   that it is done; stop on `session.signal`. When the session ends, the
 *   harness closes the tools and the meter: a later call fails or stops.
 * - The session holds only what an agent needs. The adapter learns nothing of
 *   the task or the side beyond the prompt and the fixture.
 *
 * Claude Code would be another route. It runs its own tools, so an adapter
 * for it must start them under the runner's sandbox profile, and read the
 * usage of each model call from its output. That adapter does not exist.
 */
export function createAgent(name, { patchesFile, model, fromUsage, apiBase, apiKey }) {
  if (name === "stub") return stubAgent({ patches: readPatches(patchesFile), model, fromUsage });
  if (name === "messages-api") return messagesAgent({ model, fromUsage, apiBase, apiKey });
  throw new Error(`no D8 agent adapter named ${JSON.stringify(name)}: there are "stub" and "messages-api"; see the adapter point in scripts/benchmarks/d8-agents.mjs`);
}
