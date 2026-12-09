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
const fs = require("fs"), os = require("os"), path = require("path"), { spawn } = require("child_process");
const NL_RE = /\r?\n/;
const MEM_LIMIT_RE = /^mem=([1-9][0-9]*[MG])$/;
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const RESERVED_PREFIX_RE = /^(taken|failed)-/;
const PENDING_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
let _waitBuf, _tmpSeq = 0;
const waitMs = (ms) => Atomics.wait((_waitBuf ??= new Int32Array(new SharedArrayBuffer(4))), 0, 0, ms);

const self = fs.realpathSync(__filename);
const real = (f) => { try { return fs.realpathSync(f); } catch { return undefined; } };
const runnable = (f) => {
  try { if (!fs.statSync(f).isFile()) return false; fs.accessSync(f, fs.constants.X_OK); return real(f) !== self; } catch { return false; }
};
function readInner() {
  try { return fs.readFileSync(path.join(os.homedir(), ".entomatical", "grok-inner"), "utf8").split(NL_RE, 2); } catch { return []; }
}
/** ~/.entomatical/grok-inner's first line, else the first runnable grok on PATH that is not this relay. */
function realGrok(inner) {
  if (inner && runnable(inner)) return inner;
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (path.isAbsolute(dir) && runnable(path.join(dir, "grok"))) return path.join(dir, "grok");
  }
  return undefined;
}

const win = process.platform === "win32";
const MAX_STDIO_LINE = 64 * 1024 * 1024;
const MAX_CLIENT_LINE = 1024 * 1024;
const CLIENT_IDLE_MS = 30_000;
const MAX_SESSIONS = 16;
const MAX_PROMPTS = 256;

function lines(stream, on, { maxLen = Infinity, onOverflow } = {}) {
  const parts = [];
  let len = 0, skipping = false;
  stream.setEncoding("utf8");
  stream.on("data", (d) => {
    let from = 0;
    for (let nl; (nl = d.indexOf("\n", from)) >= 0; from = nl + 1) {
      const tail = d.slice(from, nl);
      if (skipping) {
        onOverflow(tail + "\n");
        skipping = false;
        continue;
      }
      if (len + tail.length > maxLen) {
        if (onOverflow) {
          for (const p of parts) onOverflow(p);
          parts.length = 0;
          len = 0;
          onOverflow(tail + "\n");
          continue;
        }
        stream.destroy();
        return;
      }
      const line = parts.length ? (parts.push(tail), parts.join("")) : tail;
      parts.length = 0;
      len = 0;
      on(line);
      if (stream.destroyed) return;
    }
    if (from < d.length) {
      const rest = from === 0 ? d : d.slice(from);
      if (skipping) { onOverflow(rest); return; }
      len += rest.length;
      if (len > maxLen) {
        if (onOverflow) {
          for (const p of parts) onOverflow(p);
          parts.length = 0;
          len = 0;
          skipping = true;
          onOverflow(rest);
          return;
        }
        stream.destroy();
        return;
      }
      parts.push(rest);
    }
  });
}
const makeWriter = (src, dst) => {
  let paused = false;
  return (data) => {
    if (dst.destroyed || dst.writableEnded) return;
    if (!dst.write(data) && !paused) {
      paused = true;
      src.pause();
      dst.once("drain", () => {
        paused = false;
        if (!src.destroyed) src.resume();
      });
    }
  };
};
const parse = (line) => { try { const m = JSON.parse(line); return m && typeof m === "object" ? m : {}; } catch { return {}; } };
const exitCode = (code, signal) => code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1);

const args = process.argv.slice(2);
const [inner, memory] = readInner();
const grok = realGrok(inner?.trim());
if (!grok) {
  process.stderr.write("entomatical-grok: no grok found (~/.entomatical/grok-inner names none, and none is on PATH)\n");
  process.exit(127);
}
const limit = process.platform === "linux" ? MEM_LIMIT_RE.exec(memory)?.[1] : undefined;
const env = limit ? { ...process.env, CLAUDE_SCOPE_MEM_MAX: limit } : undefined;

if (!(args[0] === "agent" && args.includes("stdio"))) { // --version, login and the like: straight through
  const child = spawn(grok, args, { env, stdio: "inherit", windowsHide: true });
  child.on("error", (e) => { process.stderr.write(`entomatical-grok: ${e.message}\n`); process.exit(127); });
  child.on("exit", (code, signal) => process.exit(exitCode(code, signal)));
  for (const s of win ? ["SIGTERM", "SIGINT"] : ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => { try { child.kill(s); } catch { /* gone */ } });
} else {
  const net = require("net");
  const dir = path.join(os.homedir(), ".entomatical", "grok-relay");
  const quietMs = Number(process.env.ENTOMATICAL_GROK_QUIET_MS) || 2500; // the extension's own setup requests come first; tests shorten it
  const warn = (what, e) => process.stderr.write(`entomatical-grok: ${what}: ${e instanceof Error ? e.message : e}\n`);
  const writeAtomic = (file, text) => {
    const tmp = `${file}.${process.pid}.${++_tmpSeq}.tmp`;
    let renamed = false;
    try {
      fs.writeFileSync(tmp, text, { mode: 0o600 });
      for (let attempt = 1; ; attempt++) {
        try { fs.renameSync(tmp, file); renamed = true; return; } catch (e) {
          if (attempt >= 5 || (e.code !== "EPERM" && e.code !== "EBUSY" && e.code !== "EACCES")) throw e;
          waitMs(25 * attempt);
        }
      }
    } finally {
      if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ }
    }
  };
  // Session ids become file names here.
  const safeId = (id) => typeof id === "string" && SAFE_ID_RE.test(id) && id !== "pending" && !RESERVED_PREFIX_RE.test(id);

  /**
   * A board Start's pending.json, when it is meant for this process: written for this window's folder less than 60 s ago. It names
   * either a prompt (a new session) or `resume`, a session to load (the board brings a card's conversation back after a reload).
   */
  function take() {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.chmodSync(dir, 0o700);
      const file = path.join(dir, "pending.json");
      const fits = (p) => !!p && typeof p.id === "string" && PENDING_ID_RE.test(p.id) && (typeof p.prompt === "string" || safeId(p.resume))
        && typeof p.cwd === "string" && typeof p.from === "string"
        && real(p.from) === real(process.cwd()) && fs.statSync(p.cwd).isDirectory();
      if (Date.now() - fs.statSync(file).mtimeMs > 60_000) return undefined;
      const seen = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!fits(seen)) return undefined; // another window's, or the extension's credential probe: it stays for the process it is meant for
      const taken = path.join(dir, `taken-${process.pid}.json`);
      fs.renameSync(file, taken); // atomic: of two processes, one gets it
      let p;
      try {
        p = JSON.parse(fs.readFileSync(taken, "utf8"));
      } catch (e) {
        try { fs.rmSync(taken, { force: true }); } catch { /* gone */ }
        throw e;
      }
      if (p.id !== seen.id) {
        // Restore without clobbering any newer pending.json written in between.
        try { fs.linkSync(taken, file); } catch (e) { if (e?.code !== "EEXIST") warn(`restore pending start in ${dir}`, e); }
        try { fs.rmSync(taken, { force: true }); } catch { /* gone */ }
        return undefined;
      }
      return { ...p, taken };
    } catch (e) {
      if (e?.code !== "ENOENT") warn(`pending start in ${dir}`, e);
      return undefined;
    }
  }
  let pending = take();
  const cwd = pending ? pending.cwd : process.cwd();

  const child = spawn(grok, args, { env, cwd, stdio: ["pipe", "pipe", "inherit"], detached: !win, windowsHide: true });
  child.on("error", (e) => { process.stderr.write(`entomatical-grok: ${e.message}\n`); process.exit(127); });
  child.stdin.on("error", () => { /* grok ended; its exit ends us */ });
  process.stdin.on("error", () => { /* extension closed stdin */ });
  const toChild = makeWriter(process.stdin, child.stdin);
  const toStdout = makeWriter(child.stdout, process.stdout);
  const toGrok = (msg) => { if (!child.stdin.destroyed && !child.stdin.writableEnded) return child.stdin.write(JSON.stringify(msg) + "\n"); return true; };
  const toExt = (msg) => { if (!process.stdout.destroyed && !process.stdout.writableEnded) process.stdout.write(JSON.stringify(msg) + "\n"); };

  /** Each session this process carries: { running, waiting, waitingIds, cancelled, failed, launch, ino, server }. */
  const sessions = new Map();
  /** Open session/prompt requests, by JSON id: their session. */
  const prompts = new Map();
  /** Open agent->client requests waiting on the user (permission, ask_user_question, exit_plan_mode, elicitation), by JSON id -> session id. */
  const pendingUserRequests = new Map();
  const USER_WAIT_METHOD_RE = /^(?:session\/request_permission|elicitation\/create|_?x\.ai\/(?:ask_user_question|exit_plan_mode))$|ask_user|ask_question|exit_plan|request_permission|user_input|request_approval/i;
  const newIds = new Set();
  let launchNew, launchSession, launched = false, quiet, seq = 0;
  /** A resume start: the extension's session/new, held until grok has loaded the card's session (`loading` meanwhile). */
  let held, loading = false;
  const quote = (text) => text.split(NL_RE).map((l) => `> ${l}`).join("\n");

  const save = (id) => {
    const s = sessions.get(id);
    if (!s) return;
    try {
      writeAtomic(path.join(dir, `${id}.json`), JSON.stringify({ pid: process.pid, cwd, running: s.running,
        ...(s.waiting ? { waiting: true } : {}),
        ...(s.cancelled ? { cancelled: true } : {}), ...(s.failed ? { failed: true } : {}), ...(s.launch ? { launch: s.launch } : {}), updated: new Date().toISOString() }));
    } catch (e) { warn(`state ${id}`, e); } // the extension's traffic still passes
  };
  const clearWaiting = (id, s) => {
    if (!s?.waitingIds?.size) return;
    for (const key of s.waitingIds) pendingUserRequests.delete(key);
    s.waitingIds.clear();
    s.waiting = false;
  };
  const closeSession = (id, s) => {
    const file = path.join(dir, `${id}.json`), sock = path.join(dir, `${id}.sock`);
    let ownsSock = false;
    try { ownsSock = s.ino !== undefined && fs.statSync(sock).ino === s.ino; } catch { /* gone */ }
    try { if (ownsSock) s.server?.close(); else s.server?.unref(); } catch { /* closing */ }
    try { if (JSON.parse(fs.readFileSync(file, "utf8")).pid === process.pid) fs.rmSync(file); } catch { /* gone */ }
    try { if (ownsSock && fs.statSync(sock).ino === s.ino) fs.rmSync(sock); } catch { /* gone */ }
  };
  const evictSessions = () => {
    if (sessions.size < MAX_SESSIONS) return;
    for (const [id, s] of sessions) {
      if (s.running || id === launchSession) continue;
      closeSession(id, s);
      clearWaiting(id, s);
      sessions.delete(id);
      for (const [k, sid] of prompts) if (sid === id) prompts.delete(k);
      if (sessions.size < MAX_SESSIONS) break;
    }
  };
  const started = (id, requestId) => {
    const s = sessions.get(id);
    if (!s) return;
    if (prompts.size >= MAX_PROMPTS) {
      const oldest = prompts.keys().next().value;
      if (oldest !== undefined) prompts.delete(oldest);
    }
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
    return toGrok({ jsonrpc: "2.0", id: rid, method: "session/prompt", params: { sessionId: id, prompt: [{ type: "text", text }] } });
  };
  let stop;
  const command = (id, line, c) => {
    const answer = (o) => { if (!c.destroyed) c.write(JSON.stringify(o) + "\n"); };
    if (stopping) return answer({ error: "This Grok relay is shutting down." });
    const m = parse(line), s = sessions.get(id);
    if (!s) return answer({ error: "This Grok session is no longer carried by this relay." });
    if (m.op === "prompt" && typeof m.text === "string") {
      if (s.running) return answer({ error: "A turn is already running in this Grok session. Wait for it to end, or press Stop." });
      if (!prompt(id, m.text) && !c.destroyed) { c.pause(); child.stdin.once("drain", () => { if (!c.destroyed) c.resume(); }); }
      answer({ ok: true });
    } else if (m.op === "cancel") {
      toGrok({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: id } });
      answer({ ok: true });
    } else if (m.op === "close") {
      if (!s.launch || s.launch !== m.launch || m.cwd !== cwd || sessions.size !== 1)
        return answer({ error: "This relay is not dedicated to this card. Close its session in the Grok panel before finishing." });
      answer({ ok: true });
      stop("SIGTERM"); // ends grok's group (with SIGKILL fallback) and removes this session's state
    } else answer({ error: `unknown command ${JSON.stringify(m.op ?? null)}` });
  };
  const carry = (id) => {
    if (!safeId(id) || sessions.has(id)) return;
    evictSessions();
    const s = { running: false, waiting: false, waitingIds: new Set() };
    sessions.set(id, s);
    save(id);
    const sock = path.join(dir, `${id}.sock`);
    try {
      fs.rmSync(sock, { force: true }); // stale, from a process that carried this session before
      const server = net.createServer((c) => {
        c.on("error", () => { /* a client that went away */ });
        c.setTimeout(CLIENT_IDLE_MS, () => c.destroy());
        lines(c, (line) => { try { command(id, line, c); } catch (e) { warn(`socket ${sock}`, e); } }, { maxLen: MAX_CLIENT_LINE });
      });
      s.server = server;
      server.on("error", (e) => warn(`socket ${sock}`, e));
      server.listen(sock, () => { try { s.ino = fs.statSync(sock).ino; } catch { /* gone */ } });
    } catch (e) { warn(`socket ${sock}`, e); }
  };
  const launch = () => {
    if (launched || !launchSession) return;
    const s = sessions.get(launchSession);
    if (!s) return;
    if (s.running) return arm(); // a turn typed in the panel first: after it
    launched = true;
    s.launch = pending.id;
    if (pending.resume) save(launchSession); // loaded: the board waits for this, then sends its follow-up
    else prompt(launchSession, pending.prompt);
    try { fs.rmSync(pending.taken, { force: true }); } catch (e) { warn(`pending start ${pending.taken}`, e); }
  };
  const arm = () => { clearTimeout(quiet); quiet = setTimeout(launch, quietMs); };

  lines(process.stdin, (line) => {
    if (pendingUserRequests.size > 0 && line.includes('"id"')) {
      const m = parse(line);
      if (!("method" in m) && m.id !== undefined) {
        const key = JSON.stringify(m.id);
        const sid = pendingUserRequests.get(key);
        if (sid) {
          pendingUserRequests.delete(key);
          const s = sessions.get(sid);
          if (s?.waitingIds) {
            s.waitingIds.delete(key);
            const next = s.waitingIds.size > 0;
            if (s.waiting !== next) { s.waiting = next; save(sid); }
          }
        }
      }
    }
    if (line.includes('"session/')) {
      const m = parse(line), p = m.params && typeof m.params === "object" ? m.params : undefined;
      if (m.method === "session/new" && m.id !== undefined && pending?.resume && held === undefined) {
        held = m.id;
        loading = true;
        toGrok({ jsonrpc: "2.0", id: "ento-load", method: "session/load", params: { sessionId: pending.resume, cwd, mcpServers: p?.mcpServers ?? [] } });
        return;
      }
      if (m.method === "session/new" && m.id !== undefined) {
        newIds.add(JSON.stringify(m.id));
        if (pending && !pending.resume && !launched && launchNew === undefined && p) { launchNew = JSON.stringify(m.id); p.cwd = pending.cwd; line = JSON.stringify(m); }
      } else if (m.method === "session/load" && p) carry(p.sessionId);
      else if (m.method === "session/prompt" && m.id !== undefined && p && safeId(p.sessionId)) { carry(p.sessionId); started(p.sessionId, m.id); }
    }
    toChild(line + "\n");
    if (launchSession && !launched) arm(); // the extension is still talking: wait for its quiet
  }, { maxLen: MAX_STDIO_LINE, onOverflow: toChild });
  process.stdin.on("end", () => child.stdin.end());
  lines(child.stdout, (line) => {
    const maybeAnswer = (prompts.size > 0 || newIds.size > 0) && line.includes('"id"') && (line.includes('"result"') || line.includes('"error"'));
    const maybeEnto = line.includes('"ento-');
    const maybeReplay = loading && line.includes('"user_message_chunk"');
    const maybeUserReq = line.includes('"method"') && line.includes('"id"');
    if (!maybeAnswer && !maybeEnto && !maybeReplay && !maybeUserReq) {
      toStdout(line + "\n");
      return;
    }
    const m = parse(line);
    if (maybeUserReq && typeof m.method === "string" && m.id !== undefined && USER_WAIT_METHOD_RE.test(m.method)) {
      const sid = (typeof m.params?.sessionId === "string" && sessions.has(m.params.sessionId) ? m.params.sessionId : undefined)
        ?? (launchSession && sessions.has(launchSession) ? launchSession : undefined)
        ?? (sessions.size === 1 ? sessions.keys().next().value : undefined);
      if (sid) {
        const s = sessions.get(sid);
        const key = JSON.stringify(m.id);
        pendingUserRequests.set(key, sid);
        s.waitingIds.add(key);
        if (!s.waiting) { s.waiting = true; save(sid); }
      }
    }
    const answer = !("method" in m) && m.id !== undefined, key = answer ? JSON.stringify(m.id) : undefined;
    if (answer && prompts.has(key)) {
      const id = prompts.get(key), s = sessions.get(id);
      prompts.delete(key);
      if (s) {
        const stillRunning = [...prompts.values()].includes(id);
        if (!stillRunning) clearWaiting(id, s);
        Object.assign(s, { running: stillRunning, cancelled: !stillRunning && !m.error && m.result?.stopReason === "cancelled", failed: !stillRunning && !!m.error });
        save(id);
      }
    }
    if (answer && m.id === "ento-load") {
      loading = false;
      if (m.error) {
        toExt({ jsonrpc: "2.0", id: held, error: m.error });
        const failed = pending;
        launched = true;
        pending = undefined;
        if (failed) {
          try { writeAtomic(path.join(dir, `failed-${failed.id}.json`), JSON.stringify({ error: m.error })); } catch (e) { warn("failed resume", e); }
          try { fs.rmSync(failed.taken, { force: true }); } catch { /* gone */ }
        }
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
    toStdout(line + "\n");
    if (answer && newIds.delete(key) && m.result && typeof m.result === "object") {
      carry(m.result.sessionId);
      if (key === launchNew && sessions.has(m.result.sessionId)) { launchSession = m.result.sessionId; arm(); }
    }
  }, { maxLen: MAX_STDIO_LINE, onOverflow: toStdout });

  // Only our own files: a process the extension started after us may already carry the same session.
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(quiet);
    for (const [id, s] of sessions) closeSession(id, s);
    if (pending) try { fs.rmSync(pending.taken, { force: true }); } catch { /* gone */ }
  };
  process.on("exit", cleanup);
  let stopping = false;
  const killGroup = (sig) => {
    try { process.kill(win ? child.pid : -child.pid, sig); } catch { /* already gone */ }
  };
  stop = (sig) => {
    if (stopping) return;
    stopping = true;
    if (win) {
      killGroup(sig);
      process.exit(128 + (os.constants.signals[sig] ?? 0));
    }
    killGroup(sig);
    setTimeout(() => {
      killGroup("SIGKILL");
      process.exit(128 + (os.constants.signals[sig] ?? 0));
    }, 3000).unref();
  };
  for (const s of win ? ["SIGTERM", "SIGINT"] : ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => stop(s));
  process.stdout.on("error", () => stop("SIGTERM"));
  child.on("close", (code, signal) => {
    if (stopping && !win) killGroup("SIGKILL");
    cleanup();
    process.exit(exitCode(code, signal));
  });
}
