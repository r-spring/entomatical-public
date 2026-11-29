#!/usr/bin/env node
// A fake ACP agent (Grok or Antigravity) for Finish's ACP resolver (finish-resolvers.ts acpResolver; F60, card 59eb1b). Fake ids only.
// FAKE_ACP_MODES: comma-separated mode values it advertises as a `mode` option (none when unset or empty). FAKE_ACP_RESUME=0: it cannot
// resume or load a session. On a prompt it asks permission for each tool call in FAKE_ACP_REQUESTS (a JSON array of toolCall objects),
// logs each outcome, says "Done." and ends the turn. FAKE_ACP_HANG=1: the prompt never ends. FAKE_ACP_LOG: one JSON line per event.
const fs = require("node:fs");
const readline = require("node:readline");
const log = (m) => { if (process.env.FAKE_ACP_LOG) fs.appendFileSync(process.env.FAKE_ACP_LOG, JSON.stringify(m) + "\n"); };
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const modes = (process.env.FAKE_ACP_MODES || "").split(",").filter(Boolean);
let options = [
  { id: "agent_model", name: "Model", category: "model", type: "select", currentValue: "fake-model-a",
    options: [{ value: "fake-model-a", name: "Fake model A" }, { value: "fake-model-b", name: "Fake model B" }] },
  { id: "reasoning", name: "Thinking", category: "thought_level", type: "select", currentValue: "fake-low",
    options: [{ value: "fake-low", name: "Fake low" }, { value: "fake-high", name: "Fake high" }] },
  ...(modes.length ? [{ id: "agent_mode", name: "Mode", category: "mode", type: "select", currentValue: modes[0], options: modes.map((v) => ({ value: v, name: v })) }] : []),
];
let sessionId, nextId = 1000;
const waiting = new Map();
const ask = (toolCall) => new Promise((resolve) => { const id = nextId++; waiting.set(id, resolve); send({ id, method: "session/request_permission", params: { sessionId, toolCall,
  options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }, { optionId: "always", name: "Always", kind: "allow_always" }, { optionId: "no", name: "No", kind: "reject_once" }] } }); });
const say = (text) => send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
process.on("SIGTERM", () => { log({ exit: "SIGTERM" }); process.exit(143); });
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (!m.method) { const r = waiting.get(m.id); waiting.delete(m.id); return r?.(m.result?.outcome); }
  log({ method: m.method, params: m.params });
  const resume = process.env.FAKE_ACP_RESUME !== "0";
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: resume ? { sessionCapabilities: { resume: {} } } : {} } });
  if (m.method === "session/new") { sessionId = "fake-new-session"; return send({ id: m.id, result: { sessionId, configOptions: options } }); }
  if (m.method === "session/resume") { sessionId = m.params.sessionId; return send({ id: m.id, result: { configOptions: options } }); }
  if (m.method === "session/set_config_option") {
    options = options.map((o) => (o.id === m.params.configId ? { ...o, currentValue: m.params.value } : o));
    return send({ id: m.id, result: { configOptions: options } });
  }
  if (m.method === "session/prompt") {
    if (process.env.FAKE_ACP_HANG) return;
    for (const toolCall of JSON.parse(process.env.FAKE_ACP_REQUESTS || "[]")) log({ asked: toolCall.title, outcome: await ask(toolCall) });
    say("Done.");
    return send({ id: m.id, result: { stopReason: "end_turn" } });
  }
  if (m.method === "session/cancel") return log({ cancelled: true });
  if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: "Unsupported" } });
});
