#!/usr/bin/env node
// The Codex relay (F37, Linux and macOS): chatgpt.cliExecutable names this file (placed at ~/.entomatical/entomatical-codex), so the
// Codex extension starts it as its CLI. Anything but `app-server` passes through directly. For `app-server` it passes every
// JSON-RPC line both ways and opens a socket on which Entomatical (this window's extension host, our parent) reads both directions
// and adds its own requests to the same server; answers to those (ids "ento-...") never reach the Codex extension.
// Node built-ins only: it runs before Entomatical's own code is loaded.
"use strict";
const fs = require("fs"), net = require("net"), os = require("os"), path = require("path"), { spawn } = require("child_process");

const self = fs.realpathSync(__filename);
const real = (f) => { try { return fs.realpathSync(f); } catch { return undefined; } };
const runnable = (f) => {
  try { if (!fs.statSync(f).isFile()) return false; fs.accessSync(f, fs.constants.X_OK); return real(f) !== self; } catch { return false; }
};
function readInner() {
  try { return fs.readFileSync(path.join(os.homedir(), ".entomatical", "codex-inner"), "utf8").split(/\r?\n/, 2); } catch { return []; }
}
/** ~/.entomatical/codex-inner's first line, else the first runnable codex on PATH that is not this relay. */
function realCodex(inner) {
  if (inner && runnable(inner)) return inner;
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (path.isAbsolute(dir) && runnable(path.join(dir, "codex"))) return path.join(dir, "codex");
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

const args = process.argv.slice(2);
const [inner, memory] = readInner();
const codex = realCodex(inner?.trim());
if (!codex) {
  process.stderr.write("entomatical-codex: no codex found (~/.entomatical/codex-inner names none, and none is on PATH)\n");
  process.exit(127);
}
const limit = process.platform === "linux" ? /^mem=([1-9][0-9]*[MG])$/.exec(memory)?.[1] : undefined;
const env = limit ? { ...process.env, CLAUDE_SCOPE_MEM_MAX: limit } : undefined;

if (!args.includes("app-server")) { // --version, login and the like: straight through
  const child = spawn(codex, args, { env, stdio: "inherit" });
  child.on("error", (e) => { process.stderr.write(`entomatical-codex: ${e.message}\n`); process.exit(127); });
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1)));
  for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => child.kill(s));
} else {
  const child = spawn(codex, args, { env, stdio: ["pipe", "pipe", "inherit"] });
  child.on("error", (e) => { process.stderr.write(`entomatical-codex: ${e.message}\n`); process.exit(127); });
  child.stdin.on("error", () => { /* the server ended; its exit ends us */ });
  const clients = new Set();
  let ready = false, initId;
  const send = (c, msg) => {
    // A client that stops reading is dropped rather than holding memory for the extension's traffic.
    if (c.writableLength > 16 * 1024 * 1024) return void c.destroy();
    c.write(JSON.stringify(msg) + "\n");
  };
  const tell = (msg) => { for (const c of clients) send(c, msg); };

  lines(process.stdin, (line) => {
    const m = parse(line);
    if (m.method === "initialize" && m.id !== undefined) initId = m.id;
    tell({ dir: "ext>", line });
    child.stdin.write(line + "\n");
  });
  process.stdin.on("end", () => child.stdin.end());
  lines(child.stdout, (line) => {
    const m = parse(line);
    tell({ dir: "srv>", line });
    if (!("method" in m) && typeof m.id === "string" && m.id.startsWith("ento-")) return; // Entomatical's own answer
    process.stdout.write(line + "\n");
    if (!ready && initId !== undefined && !("method" in m) && m.id === initId && "result" in m) {
      ready = true;
      tell({ dir: "relay", ready });
    }
  });

  const dir = path.join(os.homedir(), ".entomatical", "codex-relay");
  const sock = path.join(dir, `${process.ppid}.sock`);
  let ino;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    fs.rmSync(sock, { force: true }); // stale, from a server this window ran before
    const server = net.createServer((c) => {
      clients.add(c);
      const drop = () => clients.delete(c);
      c.on("close", drop);
      c.on("error", drop);
      lines(c, (line) => child.stdin.write(line + "\n"));
      send(c, { dir: "relay", ready });
    });
    server.on("error", (e) => process.stderr.write(`entomatical-codex: socket ${sock}: ${e.message}\n`));
    server.listen(sock, () => { try { ino = fs.statSync(sock).ino; } catch { /* gone */ } });
  } catch (e) { process.stderr.write(`entomatical-codex: socket ${sock}: ${e.message}\n`); } // the extension's traffic still passes
  // Only our own socket: a server the extension started after us may already have replaced it.
  process.on("exit", () => { try { if (ino !== undefined && fs.statSync(sock).ino === ino) fs.rmSync(sock); } catch { /* gone */ } });
  for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => child.kill(s));
  child.on("close", (code, signal) => process.exit(code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1)));
}
