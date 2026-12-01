#!/usr/bin/env node
// The Grok relay (F131, Linux and macOS): grok.cliPath names this file (placed at ~/.entomatical/entomatical-grok), so the Grok
// extension (pawelhuryn.grok-vscode-phuryn) starts it as its CLI. Anything but `agent ... stdio` passes through directly. For
// `agent stdio`, which the extension starts once per panel session (newline-delimited ACP JSON-RPC), it passes every line both ways
// and, for each session it carries, keeps ~/.entomatical/grok-relay/<sessionId>.json current and listens on <sessionId>.sock for
// Entomatical's one-line commands ({"op":"prompt","text"} and {"op":"cancel"}). A board Start leaves pending.json there: the next
// process started in that window's folder takes it, runs grok in the card's worktree, and sends the card's prompt itself once the
// extension has set the session up. A pending start that names `resume` (a card's conversation, after a window reload) instead
// loads that session into the extension's new one. Answers to the relay's own requests (ids "ento-...") never reach the extension.
// Node built-ins only: it runs before Entomatical's own code is loaded.
"use strict";
const fs = require("fs"), net = require("net"), os = require("os"), path = require("path"), { spawn } = require("child_process");

const self = fs.realpathSync(__filename);
const real = (f) => { try { return fs.realpathSync(f); } catch { return undefined; } };
const runnable = (f) => {
  try { if (!fs.statSync(f).isFile()) return false; fs.accessSync(f, fs.constants.X_OK); return real(f) !== self; } catch { return false; }
};
function readInner() {
  try { return fs.readFileSync(path.join(os.homedir(), ".entomatical", "grok-inner"), "utf8").split(/\r?\n/, 2); } catch { return []; }
}
/** ~/.entomatical/grok-inner's first line, else the first runnable grok on PATH that is not this relay. */
function realGrok(inner) {
  if (inner && runnable(inner)) return inner;
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (path.isAbsolute(dir) && runnable(path.join(dir, "grok"))) return path.join(dir, "grok");
  }
  return undefined;
}

function lines(stream, on) {
  let buf = "";
  stream.setEncoding("utf8");
  stream.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) on(buf.slice(0, i));
  });
}
const parse = (line) => { try { const m = JSON.parse(line); return m && typeof m === "object" ? m : {}; } catch { return {}; } };
const exitCode = (code, signal) => code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1);

const args = process.argv.slice(2);
const [inner, memory] = readInner();
const grok = realGrok(inner?.trim());
if (!grok) {
  process.stderr.write("entomatical-grok: no grok found (~/.entomatical/grok-inner names none, and none is on PATH)\n");
  process.exit(127);
}
const limit = process.platform === "linux" ? /^mem=([1-9][0-9]*[MG])$/.exec(memory)?.[1] : undefined;
const env = limit ? { ...process.env, CLAUDE_SCOPE_MEM_MAX: limit } : undefined;

if (!(args[0] === "agent" && args.includes("stdio"))) { // --version, login and the like: straight through
  const child = spawn(grok, args, { env, stdio: "inherit" });
  child.on("error", (e) => { process.stderr.write(`entomatical-grok: ${e.message}\n`); process.exit(127); });
  child.on("exit", (code, signal) => process.exit(exitCode(code, signal)));
  for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => child.kill(s));
} else {
  const dir = path.join(os.homedir(), ".entomatical", "grok-relay");
  const quietMs = Number(process.env.ENTOMATICAL_GROK_QUIET_MS) || 2500; // the extension's own setup requests come first; tests shorten it
  const warn = (what, e) => process.stderr.write(`entomatical-grok: ${what}: ${e instanceof Error ? e.message : e}\n`);
  const writeAtomic = (file, text) => { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, text, { mode: 0o600 }); fs.renameSync(tmp, file); };
  // Session ids become file names here.
  const safeId = (id) => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(id) && id !== "pending" && !/^(taken|failed)-/.test(id);

  /**
   * A board Start's pending.json, when it is meant for this process: written for this window's folder less than 60 s ago. It names
   * either a prompt (a new session) or `resume`, a session to load (the board brings a card's conversation back after a reload).
   */
  function take() {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.chmodSync(dir, 0o700);
      const file = path.join(dir, "pending.json");
      const fits = (p) => !!p && typeof p.id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(p.id) && (typeof p.prompt === "string" || safeId(p.resume))
        && typeof p.cwd === "string" && typeof p.from === "string"
        && real(p.from) === real(process.cwd()) && fs.statSync(p.cwd).isDirectory();
      if (Date.now() - fs.statSync(file).mtimeMs > 60_000) return undefined;
      const seen = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!fits(seen)) return undefined; // another window's, or the extension's credential probe: it stays for the process it is meant for
      const taken = path.join(dir, `taken-${process.pid}.json`);
      fs.renameSync(file, taken); // atomic: of two processes, one gets it
      const p = JSON.parse(fs.readFileSync(taken, "utf8"));
      if (p.id !== seen.id) { fs.renameSync(taken, file); return undefined; } // a newer start's, written in between: not ours
      return { ...p, taken };
    } catch (e) {
      if (e?.code !== "ENOENT") warn(`pending start in ${dir}`, e);
      return undefined;
    }
  }
  const pending = take();
  const cwd = pending ? pending.cwd : process.cwd();

  const child = spawn(grok, args, { env, cwd, stdio: ["pipe", "pipe", "inherit"] });
  child.on("error", (e) => { process.stderr.write(`entomatical-grok: ${e.message}\n`); process.exit(127); });
  child.stdin.on("error", () => { /* grok ended; its exit ends us */ });
  const toGrok = (msg) => child.stdin.write(JSON.stringify(msg) + "\n");
  const toExt = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");

  /** Each session this process carries: { running, cancelled, failed, launch, ino }. */
  const sessions = new Map();
  /** Open session/prompt requests, by JSON id: their session. */
  const prompts = new Map();
  const newIds = new Set();
  let launchNew, launchSession, launched = false, quiet, seq = 0;
  /** A resume start: the extension's session/new, held until grok has loaded the card's session (`loading` meanwhile). */
  let held, loading = false;
  const quote = (text) => text.split(/\r?\n/).map((l) => `> ${l}`).join("\n");

  const save = (id) => {
    const s = sessions.get(id);
    try {
      writeAtomic(path.join(dir, `${id}.json`), JSON.stringify({ pid: process.pid, cwd, running: s.running,
        ...(s.cancelled ? { cancelled: true } : {}), ...(s.failed ? { failed: true } : {}), ...(s.launch ? { launch: s.launch } : {}), updated: new Date().toISOString() }));
    } catch (e) { warn(`state ${id}`, e); } // the extension's traffic still passes
  };
  const started = (id, requestId) => {
    const s = sessions.get(id);
    prompts.set(JSON.stringify(requestId), id);
    Object.assign(s, { running: true, cancelled: false, failed: false });
    save(id);
  };
  /** The prompt as a quoted line in the panel (the extension draws no bubble for a live user chunk), then the turn itself. */
  const prompt = (id, text) => {
    toExt({ jsonrpc: "2.0", method: "session/update", params: { sessionId: id, update: { sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: `\n\n> From the Entomatical board:\n${quote(text)}\n\n` } } } });
    const rid = `ento-${++seq}`;
    started(id, rid);
    toGrok({ jsonrpc: "2.0", id: rid, method: "session/prompt", params: { sessionId: id, prompt: [{ type: "text", text }] } });
  };
  const command = (id, line, c) => {
    const answer = (o) => { if (!c.destroyed) c.write(JSON.stringify(o) + "\n"); };
    const m = parse(line), s = sessions.get(id);
    if (m.op === "prompt" && typeof m.text === "string") {
      if (s.running) return answer({ error: "A turn is already running in this Grok session. Wait for it to end, or press Stop." });
      prompt(id, m.text);
      answer({ ok: true });
    } else if (m.op === "cancel") {
      toGrok({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: id } });
      answer({ ok: true });
    } else if (m.op === "close") {
      if (!s.launch || s.launch !== m.launch || m.cwd !== cwd || sessions.size !== 1)
        return answer({ error: "This relay is not dedicated to this card. Close its session in the Grok panel before finishing." });
      answer({ ok: true });
      child.kill("SIGTERM"); // its close handler ends the relay and removes this session's state
    } else answer({ error: `unknown command ${JSON.stringify(m.op ?? null)}` });
  };
  const carry = (id) => {
    if (!safeId(id) || sessions.has(id)) return;
    const s = { running: false };
    sessions.set(id, s);
    save(id);
    const sock = path.join(dir, `${id}.sock`);
    try {
      fs.rmSync(sock, { force: true }); // stale, from a process that carried this session before
      const server = net.createServer((c) => {
        c.on("error", () => { /* a client that went away */ });
        lines(c, (line) => { try { command(id, line, c); } catch (e) { warn(`socket ${sock}`, e); } });
      });
      server.on("error", (e) => warn(`socket ${sock}`, e));
      server.listen(sock, () => { try { s.ino = fs.statSync(sock).ino; } catch { /* gone */ } });
    } catch (e) { warn(`socket ${sock}`, e); }
  };
  const launch = () => {
    if (launched || !launchSession) return;
    if (sessions.get(launchSession).running) return arm(); // a turn typed in the panel first: after it
    launched = true;
    sessions.get(launchSession).launch = pending.id;
    if (pending.resume) save(launchSession); // loaded: the board waits for this, then sends its follow-up
    else prompt(launchSession, pending.prompt);
    try { fs.rmSync(pending.taken, { force: true }); } catch (e) { warn(`pending start ${pending.taken}`, e); }
  };
  const arm = () => { clearTimeout(quiet); quiet = setTimeout(launch, quietMs); };

  lines(process.stdin, (line) => {
    const m = parse(line), p = m.params && typeof m.params === "object" ? m.params : undefined;
    if (m.method === "session/new" && m.id !== undefined && pending?.resume && held === undefined) {
      held = m.id;
      loading = true;
      toGrok({ jsonrpc: "2.0", id: "ento-load", method: "session/load", params: { sessionId: pending.resume, cwd, mcpServers: p?.mcpServers ?? [] } });
      return;
    }
    if (m.method === "session/new" && m.id !== undefined) {
      newIds.add(JSON.stringify(m.id));
      if (pending && launchNew === undefined && p) { launchNew = JSON.stringify(m.id); p.cwd = pending.cwd; line = JSON.stringify(m); }
    } else if (m.method === "session/load" && p) carry(p.sessionId);
    else if (m.method === "session/prompt" && m.id !== undefined && p && safeId(p.sessionId)) { carry(p.sessionId); started(p.sessionId, m.id); }
    child.stdin.write(line + "\n");
    if (launchSession && !launched) arm(); // the extension is still talking: wait for its quiet
  });
  process.stdin.on("end", () => child.stdin.end());
  lines(child.stdout, (line) => {
    const m = parse(line);
    const answer = !("method" in m) && m.id !== undefined, key = answer ? JSON.stringify(m.id) : undefined;
    if (answer && prompts.has(key)) {
      const id = prompts.get(key), s = sessions.get(id);
      prompts.delete(key);
      Object.assign(s, { running: false, cancelled: !m.error && m.result?.stopReason === "cancelled", failed: !!m.error });
      save(id);
    }
    if (answer && m.id === "ento-load") {
      loading = false;
      if (m.error) {
        toExt({ jsonrpc: "2.0", id: held, error: m.error });
        try { writeAtomic(path.join(dir, `failed-${pending.id}.json`), JSON.stringify({ error: m.error })); } catch (e) { warn("failed resume", e); }
        return;
      }
      toExt({ jsonrpc: "2.0", id: held, result: { ...(m.result && typeof m.result === "object" ? m.result : {}), sessionId: pending.resume } });
      carry(pending.resume);
      launchSession = pending.resume;
      return arm();
    }
    // grok replays a loaded session's prompts as user_message_chunk, which the extension draws only for its own session/load: quoted instead.
    const u = m.method === "session/update" ? m.params?.update : undefined;
    if (loading && u?.sessionUpdate === "user_message_chunk" && typeof u.content?.text === "string" && u._meta?.hideFromScrollback !== true) {
      m.params.update = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `\n\n${quote(u.content.text)}\n\n` } };
      line = JSON.stringify(m);
    }
    if (answer && typeof m.id === "string" && m.id.startsWith("ento-")) return; // the relay's own answer
    process.stdout.write(line + "\n");
    if (answer && newIds.delete(key) && m.result && typeof m.result === "object") {
      carry(m.result.sessionId);
      if (key === launchNew && sessions.has(m.result.sessionId)) { launchSession = m.result.sessionId; arm(); }
    }
  });

  // Only our own files: a process the extension started after us may already carry the same session.
  process.on("exit", () => {
    for (const [id, s] of sessions) {
      const file = path.join(dir, `${id}.json`), sock = path.join(dir, `${id}.sock`);
      try { if (JSON.parse(fs.readFileSync(file, "utf8")).pid === process.pid) fs.rmSync(file); } catch { /* gone */ }
      try { if (s.ino !== undefined && fs.statSync(sock).ino === s.ino) fs.rmSync(sock); } catch { /* gone */ }
    }
    if (pending) try { fs.rmSync(pending.taken, { force: true }); } catch { /* gone */ }
  });
  for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => child.kill(s));
  child.on("close", (code, signal) => process.exit(exitCode(code, signal)));
}
