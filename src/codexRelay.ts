// The board's end of the Codex relay (wrapper/entomatical-codex.js, F37): a connection to the socket the relay opens for this window,
// shaped like the one tools/codex-panel-bridge.cjs was given inside the Codex extension. No vscode import, so a node test can run it.
import * as fs from "fs";
import * as net from "net";
import * as os from "os";
import * as path from "path";

/** Where installed windows place the relay; chatgpt.cliExecutable names this path while the relay is on. */
export const RELAY = path.join(os.homedir(), ".entomatical", "entomatical-codex");
/** The real codex the relay starts: this file's first line. */
export const CODEX_INNER = path.join(os.homedir(), ".entomatical", "codex-inner");
/** The relay's socket for the extension host with this pid (the relay's parent). */
export const relaySocket = (pid: number) => path.join(os.homedir(), ".entomatical", "codex-relay", `${pid}.sock`);

type Message = { id?: unknown; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown };
export interface RelayHandlers {
  onInitialized?(): void;
  onFatalError?(error: Error): void;
  onResult?(message: Message): void;
  onNotification?(message: Message): void;
}
export interface RelayConnection {
  readonly initialized: boolean;
  registerProvider(name: string, handlers: RelayHandlers): { dispose(): void };
  sendRequest(provider: string, id: string, method: string, params: unknown): void;
  connect(waitMs: number): Promise<boolean>;
  seen(threadId: string, ms: number): Promise<boolean>;
}

export function relayConnection(socket = relaySocket(process.pid)): RelayConnection {
  const providers = new Set<RelayHandlers>();
  const watchers = new Set<{ threadId: string; done: (v: boolean) => void }>();
  let sock: net.Socket | undefined, ready = false, connecting: Promise<boolean> | undefined;
  const each = (fn: (h: RelayHandlers) => void) => { for (const h of [...providers]) try { fn(h); } catch { /* one provider's fault */ } };

  const receive = (raw: string, first: () => void) => {
    let e: { dir?: string; line?: string; ready?: boolean };
    try { e = JSON.parse(raw); } catch { return; }
    if (e.dir === "relay") {
      const was = ready;
      ready = !!e.ready;
      if (ready && !was) each((h) => h.onInitialized?.());
      return first();
    }
    let m: Message;
    try { m = JSON.parse(e.line ?? ""); } catch { return; }
    if (!m || typeof m !== "object") return;
    if (e.dir === "srv>") {
      if (m.method === undefined && typeof m.id === "string" && m.id.startsWith("ento-")) {
        const msg = { ...m, id: m.id.slice(5) };
        each((h) => h.onResult?.(msg));
      } else if (m.method !== undefined && m.id === undefined) each((h) => h.onNotification?.(m));
    } else if (e.dir === "ext>" && m.method !== undefined && m.id !== undefined) {
      const p = m.params ?? {};
      for (const w of [...watchers]) if (p.threadId === w.threadId || p.conversationId === w.threadId) w.done(true);
    }
  };

  const once = () => new Promise<boolean>((resolve) => {
    const c = net.connect(socket);
    let opened = false, buf = "";
    const first = () => { if (!opened) { opened = true; sock = c; resolve(true); } };
    c.setEncoding("utf8");
    c.on("data", (d: string) => {
      buf += d;
      for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) receive(buf.slice(0, i), first);
    });
    c.on("error", () => { /* close follows */ });
    c.on("close", () => {
      if (!opened) return resolve(false);
      if (sock === c) sock = undefined;
      ready = false;
      each((h) => h.onFatalError?.(new Error("Codex's panel process ended")));
    });
  });

  return {
    get initialized() { return ready; },
    registerProvider(_name, handlers) {
      providers.add(handlers);
      return { dispose: () => void providers.delete(handlers) };
    },
    sendRequest(_provider, id, method, params) {
      if (!sock) throw new Error("Codex's panel process is not connected");
      sock.write(JSON.stringify({ jsonrpc: "2.0", id: `ento-${id}`, method, params }) + "\n");
    },
    /** Resolves true once connected and the relay has said whether its server is ready; polls for the socket until waitMs. */
    connect(waitMs) {
      if (sock) return Promise.resolve(true);
      return connecting ??= (async () => {
        const end = Date.now() + waitMs;
        try {
          for (;;) {
            if (fs.existsSync(socket) && await once()) return true;
            if (Date.now() >= end) return false;
            await new Promise((r) => setTimeout(r, 200));
          }
        } finally { connecting = undefined; }
      })();
    },
    seen(threadId, ms) {
      return new Promise((resolve) => {
        const w = { threadId, done: (v: boolean) => { clearTimeout(timer); watchers.delete(w); resolve(v); } };
        const timer = setTimeout(() => w.done(false), ms);
        watchers.add(w);
      });
    },
  };
}

/** This window's connection (the relay's parent is this extension host). */
export const relay = relayConnection();
