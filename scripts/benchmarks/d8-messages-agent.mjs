// The D8 agent that runs one Claude model through the Messages API with a
// manual tool loop (docs/dx-benchmark.md#agents). It follows the rules at the
// adapter point in d8-agents.mjs.
//
// It sends plain HTTP requests, not SDK calls, because the meter must see
// every request that leaves this process: an SDK retries on its own.

import http from "node:http";
import https from "node:https";

/** The one paid endpoint that the agent accepts. Every other endpoint must be on this machine. */
export const PAID_API = "https://api.anthropic.com";

/** What every request of a pass uses, on both sides. The pass records it. */
export const MESSAGES_SETTINGS = Object.freeze({
  apiVersion: "2026-10-21",
  maxTokens: 16_000,
  effort: "medium",
  inferenceGeo: "global",
  cache: "ephemeral, 5 minutes",
});

// How often one request may be sent again after the provider refused it (429, 529).
const MAX_REFUSALS = 6;
const MAX_WAIT_MS = 60_000;
// The longest text of one tool result, as the harness's shell allows for each stream.
const RESULT_LIMIT = 100_000;

const CUT_ANSWER = `This call did not run: your answer was cut at ${MESSAGES_SETTINGS.maxTokens} output tokens. Write less in one answer.`;

export const TOOLS = Object.freeze([
  {
    name: "shell",
    description: "Runs a bash command in the app folder and returns its exit code, stdout, and stderr. Each call starts a new shell. The network is off, except for this machine.",
    input_schema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The command to run." },
        timeout_seconds: { type: "number", description: "When to stop the command. The default is 600, which is also the maximum." },
      },
      required: ["command"],
      additionalProperties: false,
    },
  },
  {
    name: "read_file",
    description: "Returns the text of a file in the app folder.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string", description: "The path, relative to the app folder." } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "write_file",
    description: "Writes a file in the app folder. It replaces the whole file and makes missing folders.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "The path, relative to the app folder." },
        text: { type: "string", description: "The complete new text of the file." },
      },
      required: ["path", "text"],
      additionalProperties: false,
    },
  },
]);

/** Whether `base` is an http address on this machine. Such an API is a fake one and costs nothing. */
export function isLocalApi(base) {
  if (!URL.canParse(base)) return false;
  const url = new URL(base);
  return url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
}

/**
 * The most that a pass can cost at list prices. The meter stops a run after
 * the request that reaches the cap, so each run can pass its cap by one
 * request, written to the cache, with a full answer. The agent keeps that
 * request below the context limit with an estimate of two bytes for each
 * token. No text has more than one token for each byte, so the request has at
 * most twice the limit.
 */
export function passCeilingUsd({ runs, budgetUsd, contextTokens, rates }) {
  const input = Math.max(rates.uncachedInput, rates.cacheWrite5m, rates.cacheRead);
  return runs * (budgetUsd + (2 * contextTokens * input + MESSAGES_SETTINGS.maxTokens * rates.output) / 1_000_000);
}

/**
 * Why the agent may not use `apiBase`, or null. A paid pass needs the owner's
 * cap for the whole pass, and the pass must not be able to cost more. Both
 * the cap and the meter use the price table, so its rows must be verified.
 */
export function paidPassProblem({ apiBase = PAID_API, paidApiUsd, runs, budgetUsd, contextTokens, rates, verified }) {
  if (isLocalApi(apiBase)) return null;
  if (apiBase !== PAID_API) return `--api-base must be an http address on this machine, or left out for ${PAID_API}`;
  if (paidApiUsd === undefined) return "a pass with the real API costs money: it needs --paid-api-usd <the cap that the owner approved for the whole pass> (nxhx-fpo)";
  if (verified !== true) return "a pass with the real API needs verified prices in benchmarks/d8-prices.json";
  const ceiling = passCeilingUsd({ runs, budgetUsd, contextTokens, rates });
  if (ceiling > paidApiUsd) return `this pass can cost up to $${ceiling.toFixed(2)} (${runs} runs), more than the approved $${paidApiUsd}`;
  return null;
}

// Sends one request. Resolves to { status, headers, body } once the whole answer is here.
function post(base, headers, body, signal) {
  const url = new URL("/v1/messages", base);
  return new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? https : http).request(
      url,
      { method: "POST", headers: { ...headers, "content-type": "application/json", "content-length": Buffer.byteLength(body) }, signal },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    // An answer can take minutes, and some networks drop an idle connection.
    request.setSocketKeepAlive(true, 30_000);
    request.on("error", reject);
    request.end(body);
  });
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// The provider refused these requests before a model worked on them, so it bills nothing.
const refused = (status) => (status >= 400 && status < 500) || status === 529;

function waitBeforeRetry({ status, headers }, attempt) {
  if (attempt >= MAX_REFUSALS || headers["x-should-retry"] === "false") return null;
  if (status !== 429 && status !== 529) return null;
  const seconds = Number(headers["retry-after"]);
  const wait = headers["retry-after"] !== undefined && Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 1000 * 2 ** (attempt - 1);
  // A longer wait means a spend cap or an outage; the run's time is not for that.
  return wait <= MAX_WAIT_MS ? wait : null;
}

function pause(ms, signal) {
  return new Promise((resolve) => {
    const timer = setTimeout(end, ms);
    function end() {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      resolve();
    }
    signal.addEventListener("abort", end, { once: true });
    if (signal.aborted) end();
  });
}

const cut = (text) => (text.length <= RESULT_LIMIT ? text : `${text.slice(0, RESULT_LIMIT)}\n[cut: ${text.length - RESULT_LIMIT} more characters]`);

function inputProblem(tool, input) {
  if (input === null || typeof input !== "object") return "the input must be an object";
  const { properties, required } = tool.input_schema;
  for (const name of required) if (input[name] === undefined) return `${name} is missing`;
  for (const [name, value] of Object.entries(input)) {
    if (properties[name] === undefined) return `${name} is not an input of ${tool.name}`;
    if (typeof value !== properties[name].type) return `${name} must be a ${properties[name].type}`;
  }
  if (input.timeout_seconds !== undefined && !(input.timeout_seconds > 0 && input.timeout_seconds <= 600)) return "timeout_seconds must be more than 0 and at most 600";
  return null;
}

// Runs one tool call through the harness. A failure goes back to the model, as in any agent.
async function runTool(tools, { id, name, input }) {
  const answer = (content, isError = false) => ({ type: "tool_result", tool_use_id: id, content, ...(isError ? { is_error: true } : {}) });
  const tool = TOOLS.find((entry) => entry.name === name);
  if (tool === undefined) return answer(`there is no tool named ${name}`, true);
  const problem = inputProblem(tool, input);
  if (problem !== null) return answer(problem, true);
  try {
    if (name === "read_file") return answer(cut(await tools.readFile(input.path)));
    if (name === "write_file") {
      await tools.writeFile(input.path, input.text);
      return answer("written");
    }
    const ran = await tools.shell(input.command, { timeoutMs: (input.timeout_seconds ?? 600) * 1000 });
    const end = ran.timedOut ? "timed out" : ran.signal !== null ? `signal ${ran.signal}` : `exit code ${ran.exitCode}`;
    return answer(`${end}\n<stdout>\n${ran.stdout}\n</stdout>\n<stderr>\n${ran.stderr}\n</stderr>`);
  } catch (error) {
    return answer(error.message, true);
  }
}

/**
 * The agent. The key stays in this closure, and every error text goes through
 * `hide`. A fake API on this machine never gets a real key.
 *
 * A run ends with `error` when the model stops without finishing: it refused,
 * its answer was cut with no tool call in it, or it said nothing. That is the side's failure. When
 * the provider fails, the result has `providerFault: true`, and the runner
 * makes the run a harness fault, so the pass is not a measurement.
 */
export function messagesAgent({ model, fromUsage, apiBase = PAID_API, apiKey }) {
  const local = isLocalApi(apiBase);
  if (!local && apiBase !== PAID_API) throw new Error(`the messages-api agent sends requests only to ${PAID_API} or to this machine`);
  if (!local && !apiKey) throw new Error("the messages-api agent needs the pass's API key");
  const key = local ? "local-fake-key" : apiKey;
  const hide = (text) => text.replaceAll(key, "[key]");

  // One answer of the model, or how the run ends. It sends the request again
  // only when the provider refused it; each sending is a request on the meter.
  async function ask(session, messages) {
    const body = JSON.stringify({
      model,
      max_tokens: MESSAGES_SETTINGS.maxTokens,
      output_config: { effort: MESSAGES_SETTINGS.effort },
      inference_geo: MESSAGES_SETTINGS.inferenceGeo,
      cache_control: { type: "ephemeral" },
      tools: TOOLS,
      messages,
    });
    const fault = (error) => ({ end: { endReason: "error", error: hide(error), providerFault: true } });
    for (let attempt = 1; ; attempt += 1) {
      if (session.signal.aborted) return { end: { endReason: "timeout" } };
      const request = session.meter.begin();
      let response;
      try {
        response = await post(apiBase, { "x-api-key": key, "anthropic-version": MESSAGES_SETTINGS.apiVersion }, body, session.signal);
      } catch (error) {
        if (session.signal.aborted) {
          request.abandon("aborted at the time limit");
          return { end: { endReason: "timeout" } };
        }
        // The provider may have taken the request. Sending it again would hide that cost.
        request.abandon("the connection failed");
        return fault(`the connection to the model API failed: ${error.code ?? error.message}`);
      }
      const answer = parse(response.body);
      if (response.status === 200) {
        let call;
        try {
          // The model that answered, not the one that was asked: the meter refuses any other.
          call = fromUsage(answer.model, answer.usage);
        } catch {
          request.abandon("the answer had no valid usage");
          return fault("the model API gave an answer with no valid usage");
        }
        const metered = request.record(call);
        if (metered.stop) return { end: { endReason: ["budget-cap", "context-limit"].includes(metered.reason) ? metered.reason : session.signal.aborted ? "timeout" : "error" } };
        return { answer };
      }
      const reason = hide(`the model API answered ${response.status} ${answer?.error?.type ?? ""}`.trim());
      if (!refused(response.status)) {
        request.abandon(reason);
        return fault(`${reason}: ${answer?.error?.message ?? "no message"}`);
      }
      request.refuse(reason);
      const wait = waitBeforeRetry(response, attempt);
      if (wait === null) return fault(`${reason}: ${answer?.error?.message ?? "no message"}`);
      await pause(wait, session.signal);
    }
  }

  return {
    name: local ? "messages-api-fake" : "messages-api",
    settings: { ...MESSAGES_SETTINGS },
    async run(session) {
      const messages = [{ role: "user", content: session.prompt }];
      for (;;) {
        const { answer, end } = await ask(session, messages);
        if (end !== undefined) return end;
        const content = Array.isArray(answer.content) ? answer.content : [];
        const stop = answer.stop_reason;
        if (stop === "end_turn") {
          if (content.some((block) => block.type === "text" && block.text.trim() !== "")) return { endReason: "done" };
          return { endReason: "error", error: "the model ended its turn and said nothing" };
        }
        if (stop === "model_context_window_exceeded") return { endReason: "context-limit" };
        const calls = content.filter((block) => block.type === "tool_use");
        // A cut answer can hold half a tool call, so none of its calls runs. The model hears why and can go on.
        const wasCut = stop === "max_tokens";
        if ((stop !== "tool_use" && !wasCut) || calls.length === 0) return { endReason: "error", error: `the model stopped with ${stop}` };
        // The whole content goes back unchanged: the API checks the thinking blocks in it.
        messages.push({ role: "assistant", content });
        const results = [];
        for (const call of calls) results.push(wasCut ? { type: "tool_result", tool_use_id: call.id, content: CUT_ANSWER, is_error: true } : await runTool(session.tools, call));
        messages.push({ role: "user", content: results });
        // The next request holds this one, its answer, and the results. Two bytes for each token is more tokens than most text and code has (see passCeilingUsd).
        const { usage } = answer;
        const before = usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + usage.output_tokens;
        if (before + Buffer.byteLength(JSON.stringify(results)) / 2 > session.limits.contextTokens) return { endReason: "context-limit" };
      }
    },
  };
}
