#!/usr/bin/env node
// The Codex relay (F37): chatgpt.cliExecutable names this script or its Windows launcher, so the
// Codex extension starts it as its CLI. Anything but `app-server` passes through directly. For `app-server` it passes every
// JSON-RPC line both ways and opens a socket on which Entomatical (this window's extension host, our parent) reads both directions
// and adds its own requests to the same server; answers to those (ids "ento-...") never reach the Codex extension.
// Node built-ins only: it runs before Entomatical's own code is loaded.
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), { spawn } = require("child_process");
const NL_RE = /\r?\n/;
const MEM_LIMIT_RE = /^mem=([1-9][0-9]*[MG])$/;
let _waitBuf, _tmpSeq = 0;
const waitMs = (ms) => Atomics.wait((_waitBuf ??= new Int32Array(new SharedArrayBuffer(4))), 0, 0, ms);
const win = process.platform === "win32";
const hostPid = win ? Number(process.env.ENTOMATICAL_CODEX_HOST_PID) : process.ppid;
delete process.env.ENTOMATICAL_CODEX_HOST_PID;

const self = fs.realpathSync(__filename);
const real = (f) => { try { return fs.realpathSync(f); } catch { return undefined; } };
const launcher = win ? real(path.join(path.dirname(self), "entomatical-codex.exe"))?.toLowerCase() : undefined;
const runnable = (f) => {
  try {
    if (!fs.statSync(f).isFile()) return false;
    fs.accessSync(f, fs.constants.X_OK);
    const resolved = real(f);
    return !!resolved && resolved !== self && (!launcher || resolved.toLowerCase() !== launcher);
  } catch { return false; }
};
function readInner() {
  try { return fs.readFileSync(path.join(os.homedir(), ".entomatical", "codex-inner"), "utf8").split(NL_RE, 2); } catch { return []; }
}
/** ~/.entomatical/codex-inner's first line, else the first runnable codex on PATH that is not this relay. */
function realCodex(inner) {
  if (inner && runnable(inner)) return inner;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, win ? "codex.exe" : "codex");
    if (runnable(file)) return file;
  }
  return undefined;
}

const MAX_STDIO_LINE = 64 * 1024 * 1024;
const MAX_CLIENT_LINE = 16 * 1024 * 1024;

function lines(stream, on, { maxLen = Infinity, authenticating, onOverflow } = {}) {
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
      if ((authenticating?.() && len > 64) || len > maxLen) {
        if (onOverflow && !(authenticating?.())) {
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
  let paused = false, disposed = false;
  const onDrain = () => {
    paused = false;
    if (!disposed && !src.destroyed) src.resume();
  };
  const write = (data) => {
    if (disposed || dst.destroyed || dst.writableEnded) return;
    if (!dst.write(data) && !paused) {
      paused = true;
      src.pause();
      dst.once("drain", onDrain);
    }
  };
  write.dispose = () => {
    disposed = true;
    paused = false;
    dst.removeListener("drain", onDrain);
  };
  return write;
};
const parse = (line) => { try { const m = JSON.parse(line); return m && typeof m === "object" ? m : {}; } catch { return {}; } };

const args = process.argv.slice(2);
const [inner, memory] = readInner();
const codex = realCodex(inner?.trim());
if (!codex) {
  process.stderr.write("entomatical-codex: no codex found (~/.entomatical/codex-inner names none, and none is on PATH)\n");
  process.exit(127);
}
const limit = process.platform === "linux" ? MEM_LIMIT_RE.exec(memory)?.[1] : undefined;
const env = limit ? { ...process.env, CLAUDE_SCOPE_MEM_MAX: limit } : undefined;

if (!args.includes("app-server")) { // --version, login and the like: straight through
  const child = spawn(codex, args, { env, stdio: "inherit", windowsHide: true });
  child.on("error", (e) => { process.stderr.write(`entomatical-codex: ${e.message}\n`); process.exit(127); });
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1)));
  for (const s of win ? ["SIGTERM", "SIGINT"] : ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => { try { child.kill(s); } catch { /* gone */ } });
} else {
  const net = require("net");
  const child = spawn(codex, args, { env, stdio: ["pipe", "pipe", "inherit"], detached: !win, windowsHide: true });
  child.on("error", (e) => { process.stderr.write(`entomatical-codex: ${e.message}\n`); process.exit(127); });
  child.stdin.on("error", () => { /* the server ended; its exit ends us */ });
  process.stdin.on("error", () => { /* extension closed stdin */ });
  const clients = new Set();
  let ready = false, initId;
  const sendRaw = (c, payload) => {
    // A client that stops reading is dropped rather than holding memory for the extension's traffic.
    if (c.writableLength > 16 * 1024 * 1024) return void c.destroy();
    c.write(payload);
  };
  const send = (c, msg) => sendRaw(c, JSON.stringify(msg) + "\n");
  const tell = (msg) => {
    if (!clients.size) return;
    const payload = JSON.stringify(msg) + "\n";
    for (const c of clients) sendRaw(c, payload);
  };

  const toChild = makeWriter(process.stdin, child.stdin);
  const toStdout = makeWriter(child.stdout, process.stdout);

  lines(process.stdin, (line) => {
    if (!ready && line.includes('"initialize"')) {
      const m = parse(line);
      if (m.method === "initialize" && m.id !== undefined) initId = m.id;
    }
    // Pre-filter ext> traffic: src/codexRelay.ts only observes threadId/conversationId for panel-open readiness.
    if (clients.size && (line.includes('"threadId"') || line.includes('"conversationId"'))) {
      tell({ dir: "ext>", line });
    }
    toChild(line + "\n");
  }, { maxLen: MAX_STDIO_LINE, onOverflow: toChild });
  process.stdin.on("end", () => child.stdin.end());
  lines(child.stdout, (line) => {
    const maybeEnto = line.includes('"ento-');
    // Pre-filter srv> traffic: codexRelay/codex-panel-bridge consume ento-* replies, lifecycle notifications,
    // and server-initiated user-input / approval requests (plus serverRequest/resolved) for instant Needs you detection.
    const maybeNote = clients.size > 0 && (
      line.includes('"turn/started"') ||
      line.includes('"turn/completed"') ||
      line.includes('"thread/status/changed"') ||
      line.includes('"serverRequest/resolved"') ||
      line.includes('"item/tool/requestUserInput"') ||
      line.includes('"item/tool/requestOptionPicker"') ||
      line.includes('"item/tool/requestSetupCodexContextPicker"') ||
      line.includes('"item/plan/requestImplementation"') ||
      line.includes('"mcpServer/elicitation/request"') ||
      line.includes('/requestApproval"') ||
      line.includes('"execCommandApproval"') ||
      line.includes('"applyPatchApproval"')
    );
    if (maybeEnto || maybeNote) tell({ dir: "srv>", line });
    const maybeInit = !ready && initId !== undefined && line.includes('"result"');
    if (maybeEnto || maybeInit) {
      const m = parse(line);
      if (maybeEnto && !("method" in m) && typeof m.id === "string" && m.id.startsWith("ento-")) return; // Entomatical's own answer
      toStdout(line + "\n");
      if (maybeInit && !("method" in m) && m.id === initId && "result" in m) {
        ready = true;
        tell({ dir: "relay", ready });
      }
    } else {
      toStdout(line + "\n");
    }
  }, { maxLen: MAX_STDIO_LINE, onOverflow: toStdout });

  const dir = path.join(os.homedir(), ".entomatical", "codex-relay");
  const endpoint = path.join(dir, `${hostPid}.${win ? "endpoint" : "sock"}`);
  // Windows pipes are discoverable outside the user's profile. Require proof from the per-user file before exposing any traffic.
  let proof, sock = endpoint;
  if (win) {
    const { createHash, randomBytes } = require("crypto");
    proof = randomBytes(32).toString("hex");
    sock = `\\\\.\\pipe\\entomatical-codex-${createHash("sha256").update(proof).digest("hex")}`;
  }
  let ino, server;
  try {
    if (!Number.isSafeInteger(hostPid) || hostPid <= 0) throw new Error("the Windows launcher did not supply its parent PID");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!win) {
      fs.chmodSync(dir, 0o700);
      fs.rmSync(sock, { force: true }); // stale, from a server this window ran before
    }
    server = net.createServer((c) => {
      const fromClient = makeWriter(c, child.stdin);
      const drop = () => { clients.delete(c); fromClient.dispose(); };
      c.on("close", drop);
      c.on("error", drop);
      const admit = () => { c.setTimeout(0); clients.add(c); send(c, { dir: "relay", ready }); };
      if (proof) c.setTimeout(1000, () => c.destroy());
      else admit();
      lines(c, (line) => {
        if (clients.has(c)) fromClient(line + "\n");
        else if (line === proof) admit();
        else c.destroy();
      }, { maxLen: MAX_CLIENT_LINE, authenticating: proof ? () => !clients.has(c) : undefined });
    });
    server.on("error", (e) => process.stderr.write(`entomatical-codex: socket ${sock}: ${e.message}\n`));
    server.listen(sock, () => {
      try {
        if (proof) {
          const tmp = `${endpoint}.${process.pid}.${++_tmpSeq}.tmp`;
          let renamed = false;
          try {
            fs.writeFileSync(tmp, proof, { mode: 0o600 });
            for (let attempt = 1; ; attempt++) {
              try { fs.renameSync(tmp, endpoint); renamed = true; break; } catch (e) {
                if (attempt >= 5 || (e.code !== "EPERM" && e.code !== "EBUSY" && e.code !== "EACCES")) throw e;
                waitMs(20 * attempt);
              }
            }
          } finally {
            if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ }
          }
        } else ino = fs.statSync(sock).ino;
      } catch (e) { process.stderr.write(`entomatical-codex: could not announce the panel relay: ${e.message}\n`); }
    });
  } catch (e) { process.stderr.write(`entomatical-codex: socket ${sock}: ${e.message}\n`); } // the extension's traffic still passes
  // Only our own socket: a server the extension started after us may already have replaced it.
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    let ownsSocket = false;
    try {
      ownsSocket = !!(proof || (ino !== undefined && fs.statSync(endpoint).ino === ino));
    } catch { /* gone */ }
    try {
      if (ownsSocket) server?.close();
      else server?.unref();
    } catch { /* closing */ }
    try {
      if (proof ? fs.readFileSync(endpoint, "utf8") === proof : ownsSocket && ino !== undefined && fs.statSync(endpoint).ino === ino) fs.rmSync(endpoint);
    } catch { /* gone */ }
  };
  process.on("exit", cleanup);
  let stopping = false;
  const killGroup = (sig) => {
    try { process.kill(win ? child.pid : -child.pid, sig); } catch { /* already gone */ }
  };
  const stop = (sig) => {
    if (stopping) return;
    stopping = true;
    cleanup();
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
    process.exit(code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1));
  });
}
