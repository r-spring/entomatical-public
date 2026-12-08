// The board's end of the Codex relay (wrapper/entomatical-codex.js, F37): a connection to the socket the relay opens for this window,
// shaped like the one tools/codex-panel-bridge.cjs was given inside the Codex extension. No vscode import, so a node test can run it.
import * as fs from "fs";
import { createHash } from "crypto";
import * as net from "net";
import * as os from "os";
import * as path from "path";

/** Where installed windows place the relay; chatgpt.cliExecutable names this path while the relay is on. */
export const RELAY = path.join(os.homedir(), ".entomatical", process.platform === "win32" ? "entomatical-codex.exe" : "entomatical-codex");
/** The real codex the relay starts: this file's first line. */
export const CODEX_INNER = path.join(os.homedir(), ".entomatical", "codex-inner");
/** The per-host Unix socket, or on Windows the private file announcing the named pipe. */
export const relaySocket = (pid: number) => path.join(os.homedir(), ".entomatical", "codex-relay", `${pid}.${process.platform === "win32" ? "endpoint" : "sock"}`);

type Message = { id?: unknown; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown };
export interface RelayHandlers {
  onInitialized?(): void;
  onFatalError?(error: Error): void;
  onResult?(message: Message): void;
  onNotification?(message: Message): void;
  onServerRequest?(message: Message): void;
}
export interface RelayConnection {
  readonly initialized: boolean;
  registerProvider(name: string, handlers: RelayHandlers): { dispose(): void };
  sendRequest(provider: string, id: string, method: string, params: unknown): void;
  connect(waitMs: number): Promise<boolean>;
  seen(threadId: string, ms: number): Promise<boolean>;
  dispose(): void;
}

const MAX_RELAY_BUFFER = 16 * 1024 * 1024;
const PROOF_RE = /^[a-f0-9]{64}$/;

export function relayConnection(socket = relaySocket(process.pid)): RelayConnection {
  const providers = new Set<RelayHandlers>();
  const watchers = new Set<{ threadId: string; done: (v: boolean) => void }>();
  let sock: net.Socket | undefined, ready = false, disposed = false, connecting: Promise<boolean> | undefined, connectEnd = 0;
  const each = (fn: (h: RelayHandlers) => void) => {
    if (!providers.size) return;
    for (const h of [...providers]) try { fn(h); } catch { /* one provider's fault */ }
  };
  const clearWatchers = () => {
    if (!watchers.size) return;
    for (const w of [...watchers]) w.done(false);
  };

  const receive = (raw: string, first: () => void) => {
    let e: { dir?: string; line?: string; ready?: boolean };
    try { e = JSON.parse(raw); } catch { return; }
    if (e.dir === "relay") {
      const was = ready;
      ready = !!e.ready;
      first();
      if (ready && !was) each((h) => h.onInitialized?.());
      return;
    }
    if (e.dir === "ext>" && !watchers.size) return;
    if (e.dir === "srv>" && !providers.size) return;
    let m: Message;
    try { m = JSON.parse(e.line ?? ""); } catch { return; }
    if (!m || typeof m !== "object") return;
    if (e.dir === "srv>") {
      if (m.method === undefined && typeof m.id === "string" && m.id.startsWith("ento-")) {
        const msg = { ...m, id: m.id.slice(5) };
        each((h) => h.onResult?.(msg));
      } else if (m.method !== undefined && m.id === undefined) each((h) => h.onNotification?.(m));
      else if (m.method !== undefined && m.id !== undefined) each((h) => h.onServerRequest?.(m));
    } else if (e.dir === "ext>" && m.method !== undefined && m.id !== undefined) {
      const p = m.params ?? {};
      for (const w of [...watchers]) if (p.threadId === w.threadId || p.conversationId === w.threadId) w.done(true);
    }
  };

  const once = (timeoutMs: number) => new Promise<boolean>((resolve) => {
    if (disposed) return resolve(false);
    let address = socket, proof: string | undefined;
    if (process.platform === "win32") {
      try { proof = fs.readFileSync(socket, "utf8"); } catch { return resolve(false); }
      if (!PROOF_RE.test(proof)) return resolve(false);
      address = `\\\\.\\pipe\\entomatical-codex-${createHash("sha256").update(proof).digest("hex")}`;
    }
    const c = net.connect(address);
    let opened = false, buf = "";
    const timeout = setTimeout(() => { if (!opened) c.destroy(); }, Math.max(50, Math.min(1000, timeoutMs)));
    timeout.unref?.();
    const first = () => {
      if (opened) return;
      opened = true;
      clearTimeout(timeout);
      if (disposed) { c.destroy(); resolve(false); return; }
      sock = c;
      resolve(true);
    };
    if (proof) c.once("connect", () => { if (!c.destroyed && c.writable) c.write(proof + "\n"); });
    c.setEncoding("utf8");
    c.on("data", (d: string) => {
      if (buf.length + d.length > MAX_RELAY_BUFFER) {
        buf = "";
        c.destroy();
        return;
      }
      buf += d;
      let pos = 0;
      for (;;) {
        const nl = buf.indexOf("\n", pos);
        if (nl < 0) break;
        const line = buf.slice(pos, nl);
        pos = nl + 1;
        receive(line, first);
        if (c.destroyed) { buf = ""; return; }
      }
      if (pos > 0) buf = buf.slice(pos);
    });
    c.on("error", () => { /* close follows */ });
    c.on("close", () => {
      clearTimeout(timeout);
      buf = "";
      if (!opened) return resolve(false);
      if (sock === c) sock = undefined;
      ready = false;
      clearWatchers();
      if (!disposed) each((h) => h.onFatalError?.(new Error("Codex's panel process ended")));
    });
  });

  return {
    get initialized() { return ready; },
    registerProvider(_name, handlers) {
      providers.add(handlers);
      return { dispose: () => void providers.delete(handlers) };
    },
    sendRequest(_provider, id, method, params) {
      if (!sock || sock.destroyed || !sock.writable) throw new Error("Codex's panel process is not connected");
      sock.write(JSON.stringify({ jsonrpc: "2.0", id: `ento-${id}`, method, params }) + "\n");
    },
    /** Resolves true once connected and the relay has said whether its server is ready; polls for the socket until waitMs. */
    connect(waitMs) {
      if (disposed) return Promise.resolve(false);
      if (sock && !sock.destroyed && sock.writable) return Promise.resolve(true);
      connectEnd = Math.max(connectEnd, Date.now() + waitMs);
      const loop = connecting ??= (async () => {
        let pollMs = 20;
        try {
          for (;;) {
            if (disposed) return false;
            const remaining = Math.max(1, connectEnd - Date.now());
            if (fs.existsSync(socket) && await once(remaining)) return true;
            if (disposed || Date.now() >= connectEnd) return false;
            const wait = Math.min(pollMs, Math.max(1, connectEnd - Date.now()));
            pollMs = Math.min(200, Math.round(pollMs * 1.5));
            await new Promise((r) => {
              const t = setTimeout(r, wait);
              t.unref?.();
            });
          }
        } finally { connecting = undefined; connectEnd = 0; }
      })();
      if (waitMs <= 0) return loop;
      return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (v: boolean) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
        const timer = setTimeout(() => finish(false), waitMs);
        timer.unref?.();
        loop.then(finish, () => finish(false));
      });
    },
    seen(threadId, ms) {
      if (disposed) return Promise.resolve(false);
      return new Promise((resolve) => {
        const w = { threadId, done: (v: boolean) => { clearTimeout(timer); watchers.delete(w); resolve(v); } };
        const timer = setTimeout(() => w.done(false), ms);
        timer.unref?.();
        watchers.add(w);
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      ready = false;
      const current = sock;
      sock = undefined;
      clearWatchers();
      providers.clear();
      try { current?.destroy(); } catch { /* already closed */ }
    },
  };
}

/** This window's connection (the relay's parent is this extension host). */
export const relay = relayConnection();
