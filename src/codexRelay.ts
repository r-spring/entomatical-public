// Board's end of the Codex relay (wrapper/entomatical-codex.js, F37). No vscode import.
import * as fs from "fs";
import { createHash } from "crypto";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import { tryOr } from "./util";

export const RELAY = path.join(os.homedir(), ".entomatical", process.platform === "win32" ? "entomatical-codex.exe" : "entomatical-codex");
export const CODEX_INNER = path.join(os.homedir(), ".entomatical", "codex-inner");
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
    for (const h of [...providers]) try { fn(h); } catch { /* one provider's fault */ }
  };
  const clearWatchers = () => { for (const w of [...watchers]) w.done(false); };

  const receive = (raw: string, first: () => void) => {
    const e = tryOr<{ dir?: string; line?: string; ready?: boolean } | undefined>(() => JSON.parse(raw), undefined);
    if (!e) return;
    if (e.dir === "relay") {
      const was = ready;
      ready = !!e.ready;
      first();
      if (ready && !was) each((h) => h.onInitialized?.());
      return;
    }
    if ((e.dir === "ext>" && !watchers.size) || (e.dir === "srv>" && !providers.size)) return;
    const m = tryOr<Message | undefined>(() => JSON.parse(e.line ?? ""), undefined);
    if (!m || typeof m !== "object") return;
    if (e.dir === "srv>") {
      if (m.method === undefined && typeof m.id === "string" && m.id.startsWith("ento-")) each((h) => h.onResult?.({ ...m, id: (m.id as string).slice(5) }));
      else if (m.method !== undefined && m.id === undefined) each((h) => h.onNotification?.(m));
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
      proof = tryOr(() => fs.readFileSync(socket, "utf8"), "");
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
      if (buf.length + d.length > MAX_RELAY_BUFFER) { buf = ""; c.destroy(); return; }
      buf += d;
      let pos = 0;
      for (let nl: number; (nl = buf.indexOf("\n", pos)) >= 0; pos = nl + 1) {
        receive(buf.slice(pos, nl), first);
        if (c.destroyed) { buf = ""; return; }
      }
      if (pos > 0) buf = buf.slice(pos);
    });
    c.on("error", () => {});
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
            await new Promise((r) => setTimeout(r, wait).unref?.());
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
      tryOr(() => current?.destroy(), undefined);
    },
  };
}

export const relay = relayConnection();
