#!/usr/bin/env node
// A fake `codex app-server` for Finish's Codex resolver (finish-resolvers.ts codexResolver; F60, card 59eb1b). It answers initialize,
// thread/start (a new thread "fake-new-thread"), thread/resume (the asked thread) and turn/start, then plays the turn: an agentMessage
// item and turn/completed. With FAKE_RESOLVER_MERGE=1 it runs the prompt's `git merge --no-edit <sha>` in its cwd with -X ours and
// commits, as a resolver would. FAKE_RESOLVER_HANG=1: the turn never completes (the caller's time limit must end it).
// FAKE_RESOLVER_STATUS: the turn's status (default completed). FAKE_RESOLVER_LOG: one JSON line per request, and "exit" when it is killed.
const fs = require("fs");
const readline = require("readline");
const { execFileSync } = require("child_process");
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const log = (m) => { if (process.env.FAKE_RESOLVER_LOG) fs.appendFileSync(process.env.FAKE_RESOLVER_LOG, JSON.stringify(m) + "\n"); };
process.on("SIGTERM", () => { log({ exit: "SIGTERM" }); process.exit(143); });
log({ argv: process.argv.slice(2), cwd: process.cwd() });
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return; // "initialized"
  log({ method: m.method, params: m.params });
  if (m.method === "initialize") return send({ id: m.id, result: {} });
  if (m.method === "thread/start") return send({ id: m.id, result: { thread: { id: "fake-new-thread" } } });
  if (m.method === "thread/resume") return send({ id: m.id, result: { thread: { id: m.params.threadId } } });
  if (m.method === "turn/start") {
    send({ id: m.id, result: { turn: { id: "turn-1", status: "inProgress" } } });
    if (process.env.FAKE_RESOLVER_HANG) return;
    const threadId = m.params.threadId, text = m.params.input.map((i) => i.text).join("");
    let said = "Resolved the conflict.";
    if (process.env.FAKE_RESOLVER_MERGE) {
      const sha = /git merge --no-edit ([0-9a-f]{40,64})/.exec(text)?.[1];
      try { execFileSync("git", ["merge", "--no-edit", "-X", "ours", sha], { cwd: process.cwd(), stdio: "ignore" }); }
      catch { said = "The merge failed."; }
    }
    // Another thread's notification first: the resolver must ignore it.
    send({ method: "item/completed", params: { threadId: "someone-else", item: { type: "agentMessage", text: "not mine" } } });
    send({ method: "item/completed", params: { threadId, item: { type: "commandExecution" } } });
    send({ method: "item/completed", params: { threadId, item: { type: "agentMessage", text: said } } });
    return send({ method: "turn/completed", params: { threadId, turn: { id: "turn-1", status: process.env.FAKE_RESOLVER_STATUS || "completed" } } });
  }
  send({ id: m.id, error: { code: -32601, message: `unknown method ${m.method}` } });
});
