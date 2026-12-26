import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createAgent } from "./d8-agents.mjs";
import { isLocalApi, messagesAgent, MESSAGES_SETTINGS, PAID_API, paidPassProblem, passCeilingUsd, TOOLS } from "./d8-messages-agent.mjs";
import { createMeter, fromAnthropicUsage, parseArguments, providerFaultOf, readApiKey, renderPrompt, runSession, settleSession } from "./d8-runner.mjs";

// Not a key: a long word that the tests can search for.
const FAKE_KEY = "not-a-key-".repeat(3);
const RATES = { uncachedInput: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1, output: 10 };
const PRICES = { models: { m: RATES } };
const USAGE = { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 50 };

const answer = (stop, content, usage = USAGE) => ({ status: 200, body: { model: "m", stop_reason: stop, content, usage } });
const use = (id, name, input) => ({ type: "tool_use", id, name, input });
const done = answer("end_turn", [{ type: "text", text: "I am done." }]);
const refusal = (status, type, headers = {}) => ({ status, headers, body: { type: "error", error: { type, message: "no" } } });

// A Messages API on this machine. It gives the answers in order: an object, or
// a function that handles the response itself. It keeps every request.
async function fakeApi(t, answers) {
  const requests = [];
  const server = http.createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      const next = answers[requests.length];
      requests.push({ url: request.url, method: request.method, headers: request.headers, body: JSON.parse(text), text });
      if (typeof next === "function") return next(response);
      response.writeHead(next?.status ?? 500, { "content-type": "application/json", ...next?.headers });
      response.end(typeof next?.body === "string" ? next.body : JSON.stringify(next?.body ?? {}));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { base: `http://127.0.0.1:${server.address().port}`, requests };
}

function session({ budgetUsd = 5, contextTokens = 200_000, timeoutMs = 20_000, files = {}, shell } = {}) {
  const log = [];
  return {
    log,
    files,
    prompt: renderPrompt("Add the x endpoint."),
    limits: { budgetUsd, contextTokens },
    signal: AbortSignal.timeout(timeoutMs),
    meter: createMeter({ prices: PRICES, model: "m", budgetUsd, contextTokens }),
    tools: {
      close: async () => 0,
      shell: async (command, options) => {
        log.push(["shell", command, options]);
        return shell?.(command) ?? { exitCode: 0, signal: null, timedOut: false, stdout: "out\n", stderr: "err\n" };
      },
      readFile: async (file) => {
        log.push(["read", file]);
        if (!Object.hasOwn(files, file)) throw new Error(`ENOENT: ${file}`);
        return files[file];
      },
      writeFile: async (file, text) => {
        log.push(["write", file]);
        files[file] = text;
      },
    },
  };
}

async function run(t, answers, options) {
  const api = await fakeApi(t, answers);
  const given = session(options);
  const result = await messagesAgent({ model: "m", fromUsage: fromAnthropicUsage, apiBase: api.base }).run(given);
  return { result, session: given, requests: api.requests };
}

test("the tool loop sends exactly the prompt, runs each call through the harness, and sends the whole answer back", async (t) => {
  const thinking = { type: "thinking", thinking: "", signature: "sig" };
  const first = [thinking, use("a", "write_file", { path: "x.txt", text: "hi" }), use("b", "read_file", { path: "x.txt" })];
  const second = [use("c", "shell", { command: "npm test", timeout_seconds: 30 }), use("d", "read_file", { path: "gone" }), use("e", "shell", {}), use("f", "web", {})];
  const { result, session: given, requests } = await run(t, [answer("tool_use", first), answer("tool_use", second), done]);
  assert.deepEqual(result, { endReason: "done" });
  // In the order of the answer: the read sees the write.
  assert.deepEqual(given.log, [["write", "x.txt"], ["read", "x.txt"], ["shell", "npm test", { timeoutMs: 30_000 }], ["read", "gone"]]);
  assert.equal(requests.length, 3);
  assert.equal(given.meter.calls.length, 3);
  assert.deepEqual([given.meter.unpriced, given.meter.refusals], [[], []]);
  const [one, two, three] = requests.map((request) => request.body);
  assert.deepEqual(one.messages, [{ role: "user", content: given.prompt }]);
  assert.equal(one.system, undefined);
  assert.deepEqual(one.tools, TOOLS.map((tool) => ({ ...tool })));
  assert.deepEqual([one.model, one.max_tokens, one.output_config, one.inference_geo, one.cache_control], ["m", 16_000, { effort: "medium" }, "global", { type: "ephemeral" }]);
  assert.equal(requests[0].url, "/v1/messages");
  assert.equal(requests[0].headers["anthropic-version"], MESSAGES_SETTINGS.apiVersion);
  // The history only grows, so the cache holds and the thinking blocks stay valid.
  assert.deepEqual(two.messages.slice(0, 1), one.messages);
  assert.deepEqual(two.messages[1], { role: "assistant", content: first });
  assert.deepEqual(two.messages[2].content, [
    { type: "tool_result", tool_use_id: "a", content: "written" },
    { type: "tool_result", tool_use_id: "b", content: "hi" },
  ]);
  assert.deepEqual(three.messages.slice(0, 3), two.messages);
  const results = three.messages[4].content;
  assert.match(results[0].content, /^exit code 0\n<stdout>\nout\n[\s\S]*<stderr>\nerr\n/);
  assert.deepEqual(results.map((entry) => entry.is_error === true), [false, true, true, true]);
  assert.match(results[2].content, /command is missing/);
});

test("a tool input of the wrong type, and a long result, stay within what the harness allows", async (t) => {
  const calls = [
    use("a", "shell", { command: ["ls"] }),
    use("b", "shell", { command: "ls", timeout_seconds: 601 }),
    use("c", "read_file", { path: "x", all: true }),
    use("d", "read_file", { path: "big" }),
  ];
  const { requests, session: given } = await run(t, [answer("tool_use", calls), done], { files: { big: "x".repeat(100_010) } });
  const contents = requests[1].body.messages[2].content.map((entry) => entry.content);
  assert.match(contents[0], /command must be a string/);
  assert.match(contents[1], /at most 600/);
  assert.match(contents[2], /all is not an input/);
  assert.match(contents[3], /\[cut: 10 more characters\]$/);
  assert.deepEqual(given.log, [["read", "big"]]);
});

test("the run stops at the budget cap, before it acts on the answer", async (t) => {
  const { result, session: given, requests } = await run(t, [answer("tool_use", [use("a", "shell", { command: "ls" })])], { budgetUsd: 0.0001 });
  assert.deepEqual(result, { endReason: "budget-cap" });
  assert.deepEqual([requests.length, given.log.length, given.meter.calls.length], [1, 0, 1]);
});

test("the run stops before a request that would pass the context limit", async (t) => {
  const { result, requests, session: given } = await run(t, [answer("tool_use", [use("a", "read_file", { path: "big" })])], { contextTokens: 10_000, files: { big: "x".repeat(30_000) } });
  assert.deepEqual(result, { endReason: "context-limit" });
  assert.equal(requests.length, 1);
  assert.equal(given.meter.stopped(), null);
  const over = await run(t, [answer("tool_use", [], { ...USAGE, cache_read_input_tokens: 10_000 })], { contextTokens: 10_000 });
  assert.deepEqual(over.result, { endReason: "context-limit" });
});

test("the time limit aborts the request in flight: its cost is unknown, and the run ends at once", async (t) => {
  let closed;
  const gone = new Promise((resolve) => (closed = resolve));
  const api = await fakeApi(t, [(response) => response.on("close", closed)]);
  const given = session({ timeoutMs: 200 });
  const { result, finished } = await runSession(messagesAgent({ model: "m", fromUsage: fromAnthropicUsage, apiBase: api.base }), given);
  assert.equal(result.endReason, "timeout");
  assert.deepEqual(await settleSession({ meter: given.meter, finished, graceMs: 5_000 }), { agentStopped: true, unsettled: 0 });
  await gone;
  assert.match(given.meter.unpriced.join(), /aborted at the time limit/);
});

test("a time limit during a tool call or a wait ends the run with no new request", async (t) => {
  const slow = { shell: () => new Promise((resolve) => setTimeout(() => resolve({ exitCode: 0, signal: null, timedOut: false, stdout: "", stderr: "" }), 400)), timeoutMs: 200 };
  const tool = await run(t, [answer("tool_use", [use("a", "shell", { command: "sleep" })])], slow);
  assert.deepEqual([tool.result, tool.requests.length], [{ endReason: "timeout" }, 1]);
  const wait = await run(t, [refusal(429, "rate_limit_error", { "retry-after": "30" })], { timeoutMs: 200 });
  assert.deepEqual([wait.result, wait.requests.length], [{ endReason: "timeout" }, 1]);
});

test("a refused request is sent again, and the meter sees each sending", async (t) => {
  const limited = refusal(429, "rate_limit_error", { "retry-after": "0" });
  const { result, requests, session: given } = await run(t, [limited, refusal(529, "overloaded_error"), done]);
  assert.deepEqual(result, { endReason: "done" });
  assert.equal(requests.length, 3);
  assert.equal(requests[0].text, requests[2].text);
  assert.deepEqual(given.meter.refusals, ["the model API answered 429 rate_limit_error", "the model API answered 529 overloaded_error"]);
  assert.deepEqual([given.meter.calls.length, given.meter.unpriced.length], [1, 0]);
  const always = await run(t, Array(9).fill(limited));
  assert.equal(always.requests.length, 6);
  assert.equal(always.result.providerFault, true);
});

test("a refusal that a new request cannot help is not sent again", async (t) => {
  for (const first of [
    refusal(400, "invalid_request_error"),
    refusal(401, "authentication_error"),
    refusal(429, "rate_limit_error", { "x-should-retry": "false" }),
    refusal(429, "rate_limit_error", { "retry-after": "61" }),
  ]) {
    const { result, requests, session: given } = await run(t, [first, done]);
    assert.deepEqual([result.endReason, result.providerFault, requests.length], ["error", true, 1]);
    assert.deepEqual([given.meter.refusals.length, given.meter.unpriced.length], [1, 0]);
  }
});

test("a failure after the provider took the request is never sent again: its cost is unknown", async (t) => {
  for (const first of [
    refusal(500, "api_error"),
    refusal(504, "timeout_error"),
    (response) => response.destroy(),
    (response) => {
      response.writeHead(200, { "content-length": "1000" });
      response.write("{");
      setTimeout(() => response.destroy(), 20);
    },
    { status: 200, body: "not JSON" },
    { status: 200, body: { model: "m", stop_reason: "end_turn", content: [] } },
  ]) {
    const { result, requests, session: given } = await run(t, [first, done]);
    assert.deepEqual([result.endReason, result.providerFault, requests.length], ["error", true, 1]);
    assert.deepEqual([given.meter.unpriced.length, given.meter.calls.length, given.meter.inFlight()], [1, 0, 0]);
  }
});

test("an answer of another model is unpriced and stops the run", async (t) => {
  const { result, session: given } = await run(t, [{ status: 200, body: { ...done.body, model: "other" } }]);
  assert.equal(result.endReason, "error");
  assert.match(given.meter.unpriced.join(), /a call to other/);
});

test("a refusal, a cut answer, and an empty one are the model's own failures, and no half tool call runs", async (t) => {
  for (const stop of ["refusal", "pause_turn", "something_new"]) {
    const { result, session: given } = await run(t, [answer(stop, [use("a", "shell", { command: "rm" })])]);
    assert.deepEqual(result, { endReason: "error", error: `the model stopped with ${stop}` });
    assert.deepEqual([given.log, given.meter.calls.length], [[], 1]);
  }
  assert.deepEqual((await run(t, [answer("max_tokens", [{ type: "text", text: "I will" }])])).result, { endReason: "error", error: "the model stopped with max_tokens" });
  assert.match((await run(t, [answer("end_turn", [])])).result.error, /said nothing/);
  assert.deepEqual((await run(t, [answer("model_context_window_exceeded", [])])).result, { endReason: "context-limit" });
});

test("a tool call in an answer that was cut does not run, and the model can go on", async (t) => {
  const half = [use("a", "write_file", { path: "x", text: "half" }), use("b", "shell", {})];
  const { result, requests, session: given } = await run(t, [answer("max_tokens", half), done]);
  assert.deepEqual([result, given.log], [{ endReason: "done" }, []]);
  const { messages } = requests[1].body;
  assert.deepEqual(messages[1], { role: "assistant", content: half });
  assert.deepEqual(messages[2].content.map((entry) => [entry.tool_use_id, entry.is_error]), [["a", true], ["b", true]]);
  assert.match(messages[2].content[0].content, /cut at 16000 output tokens/);
});

test("a failure of the provider, or time lost to its refusals, is a harness fault", () => {
  const fault = (input) => providerFaultOf({ refusals: 0, sealed: false, ...input });
  assert.equal(fault({ result: { providerFault: true, error: "500: secret detail" }, endReason: "error" }), "500: secret detail");
  assert.equal(fault({ result: { providerFault: true, error: "500: secret detail" }, endReason: "error", sealed: true }), "the model API failed");
  assert.match(fault({ result: { endReason: "timeout" }, endReason: "timeout", refusals: 2 }), /turned away 2 requests/);
  assert.equal(fault({ result: { endReason: "timeout" }, endReason: "timeout" }), null);
  assert.equal(fault({ result: { endReason: "done" }, endReason: "done", refusals: 2 }), null);
});

test("a fake API never gets a real key, and an error text never shows one", async (t) => {
  const key = FAKE_KEY;
  const api = await fakeApi(t, [done]);
  const given = session();
  await createAgent("messages-api", { model: "m", fromUsage: fromAnthropicUsage, apiBase: api.base, apiKey: key }).run(given);
  assert.ok(!JSON.stringify(api.requests).includes(key));
  assert.equal(api.requests[0].headers["x-api-key"], "local-fake-key");
  // The provider echoes the key: the error text, which the run record keeps, hides it.
  const echo = await run(t, [{ status: 401, body: { error: { type: "authentication_error", message: "bad key local-fake-key" } } }]);
  assert.match(echo.result.error, /bad key \[key\]/);
  assert.ok(!JSON.stringify(createAgent("messages-api", { model: "m", fromUsage: fromAnthropicUsage, apiKey: key })).includes(key));
});

test("the key comes from standard input only", (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "d8-key-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, "key");
  fs.writeFileSync(file, `${FAKE_KEY}\n`);
  assert.equal(readApiKey(file), FAKE_KEY);
  fs.writeFileSync(file, "\n");
  assert.throws(() => readApiKey(file), /standard input/);
  for (const name of ["d8-messages-agent.mjs", "d8-agents.mjs"]) {
    assert.doesNotMatch(fs.readFileSync(new URL(name, import.meta.url), "utf8"), /process\.env/);
  }
});

test("the real API needs the owner's cap for the whole pass, and no other host is accepted", () => {
  const pass = { runs: 12, budgetUsd: 2, contextTokens: 200_000, rates: RATES, verified: true };
  // Each run: its cap, and one more request with at most twice the context limit and a full answer.
  assert.ok(Math.abs(passCeilingUsd(pass) - 12 * (2 + 1 + 0.16)) < 1e-9);
  assert.match(paidPassProblem(pass), /--paid-api-usd/);
  assert.match(paidPassProblem({ ...pass, paidApiUsd: 37 }), /up to \$37\.92 \(12 runs\)/);
  assert.equal(paidPassProblem({ ...pass, paidApiUsd: 38 }), null);
  assert.match(paidPassProblem({ ...pass, paidApiUsd: 38, verified: false }), /verified prices/);
  assert.match(paidPassProblem({ ...pass, paidApiUsd: 38, apiBase: "nonsense" }), /--api-base/);
  assert.match(paidPassProblem({ ...pass, paidApiUsd: 99, apiBase: "https://api.example.com" }), /--api-base/);
  assert.deepEqual(["http://127.0.0.1:1", "http://localhost:1", "http://[::1]:1"].map(isLocalApi), [true, true, true]);
  assert.deepEqual([PAID_API, "http://127.0.0.1.example.com", "http://example.com"].map(isLocalApi), [false, false, false]);
  const make = (options) => () => messagesAgent({ model: "m", fromUsage: fromAnthropicUsage, ...options });
  assert.throws(make({}), /needs the pass's API key/);
  assert.throws(make({ apiBase: "https://api.example.com", apiKey: "k" }), /only to/);
  const base = ["run", "--tasks", "t", "--out", "o", "--model", "m", "--budget-usd", "2", "--context-tokens", "1000"];
  assert.equal(parseArguments([...base, "--agent", "messages-api", "--paid-api-usd", "30"]).options.paidApiUsd, 30);
  assert.throws(() => parseArguments([...base, "--agent", "stub", "--paid-api-usd", "30"]), /messages-api agent/);
  assert.throws(() => parseArguments([...base, "--agent", "stub", "--api-base", "http://127.0.0.1:1"]), /messages-api agent/);
});
