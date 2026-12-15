#!/usr/bin/env node
// The Codex relay (F37): chatgpt.cliExecutable names this script or its Windows launcher, so the
// Codex extension starts it as its CLI. Anything but `app-server` passes through directly. For `app-server` it passes every
// JSON-RPC line both ways and opens a socket on which Entomatical (this window's extension host, our parent) reads both directions
// and adds its own requests to the same server; answers to those (ids "ento-...") never reach the Codex extension.
// Node built-ins only: it runs before Entomatical's own code is loaded.
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), { spawn } = require("child_process");
const { real, readInner, findBinary, memLimitEnv, lines, makeWriter, parse, writeAtomic, passthrough, makeStop, drainExit } = require("./relay-core.js");
const win = process.platform === "win32";
const hostPid = win ? Number(process.env.ENTOMATICAL_CODEX_HOST_PID) : process.ppid;
delete process.env.ENTOMATICAL_CODEX_HOST_PID;

const self = fs.realpathSync(__filename);
const launcher = win ? real(path.join(path.dirname(self), "entomatical-codex.exe"))?.toLowerCase() : undefined;

const MAX_STDIO_LINE = 64 * 1024 * 1024;
const MAX_CLIENT_LINE = 16 * 1024 * 1024;

const args = process.argv.slice(2);
const [inner, memory] = readInner("codex-inner");
const codex = findBinary(win ? "codex.exe" : "codex", inner?.trim(), self, launcher);
if (!codex) {
  process.stderr.write("entomatical-codex: no codex found (~/.entomatical/codex-inner names none, and none is on PATH)\n");
  process.exit(127);
}
const env = memLimitEnv(memory);

if (!args.includes("app-server")) { // --version, login and the like: straight through
  passthrough(codex, args, { env, name: "entomatical-codex", win });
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
      line.includes('"thread/goal/updated"') ||
      line.includes('"thread/goal/cleared"') ||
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
        if (proof) writeAtomic(endpoint, proof, { mode: 0o600, delayMs: (a) => 20 * a });
        else ino = fs.statSync(sock).ino;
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
  const stop = makeStop(child, { win, onStop: cleanup });
  for (const s of win ? ["SIGTERM", "SIGINT"] : ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => stop(s));
  process.stdout.on("error", () => stop("SIGTERM"));
  child.on("close", (code, signal) => {
    if (stop.isStopping() && !win) stop.killGroup("SIGKILL");
    cleanup();
    // Exit once the extension has every line already queued: process.exit drops what is still queued (as entomatical-claude.js).
    drainExit(code, signal);
  });
}
