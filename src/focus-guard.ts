import { errMsg } from "./util";

/** Coordinates automatic focus-grab protection across the VS Code window (compose, typing, dictation). */
export interface WebviewFocusState {
  visible: boolean;
  composeOpen: boolean;
  typing: boolean;
  promptFocused: boolean;
  dictating: boolean;
  hasFocus: boolean;
}

const DEFAULT_WEBVIEW: WebviewFocusState = { visible: true, composeOpen: false, typing: false, promptFocused: false, dictating: false, hasFocus: false };

export class FocusGuard {
  private readonly webviews = new Map<number, WebviewFocusState>();
  private dictating = false;
  private editorTypingUntil = 0;
  private editorTimer: NodeJS.Timeout | undefined;
  private readonly deferred = new Map<string, () => unknown>();
  private readonly releaseListeners = new Set<() => void>();
  private readonly waiters = new Set<() => void>();
  private wasProtected = false;
  private flushing = false;

  constructor(private readonly editorTypingGraceMs = 2500) {}

  isProtected(): boolean {
    if (this.dictating || performance.now() < this.editorTypingUntil) return true;
    for (const w of this.webviews.values()) {
      if (w.dictating || (w.visible && (w.composeOpen || w.typing || w.promptFocused))) return true;
    }
    return false;
  }

  setWebview(id: number, patch: Partial<WebviewFocusState>): void {
    const next: WebviewFocusState = { ...(this.webviews.get(id) ?? DEFAULT_WEBVIEW), ...patch };
    if (!next.visible) next.hasFocus = false;
    this.webviews.set(id, next);
    this.sync();
  }

  removeWebview(id: number): void { if (this.webviews.delete(id)) this.sync(); }

  setDictating(active: boolean): void {
    if (this.dictating === active) return;
    this.dictating = active;
    this.sync();
  }

  private armEditorTimer(delayMs: number): void {
    if (this.editorTimer) clearTimeout(this.editorTimer);
    this.editorTimer = setTimeout(() => {
      this.editorTimer = undefined;
      const remaining = this.editorTypingUntil - performance.now();
      if (remaining > 0) { this.armEditorTimer(Math.ceil(remaining) + 10); return; }
      this.sync();
    }, delayMs);
    this.editorTimer.unref?.();
  }

  noteEditorTyping(): void {
    this.editorTypingUntil = performance.now() + this.editorTypingGraceMs;
    this.armEditorTimer(this.editorTypingGraceMs + 25);
    this.sync();
  }

  private runDeferred(key: string, action: () => unknown): void {
    void Promise.resolve().then(action).catch((e) => console.error(`Entomatical: deferred action ${key}`, errMsg(e)));
  }

  runOrDefer(key: string, action: () => unknown): boolean {
    if (!this.isProtected()) { this.deferred.delete(key); this.runDeferred(key, action); return true; }
    this.deferred.set(key, action);
    return false;
  }

  waitUntilUnprotected(signal?: AbortSignal): Promise<void> {
    if (!this.isProtected() || signal?.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => { this.waiters.delete(done); signal?.removeEventListener("abort", done); resolve(); };
      this.waiters.add(done);
      signal?.addEventListener("abort", done, { once: true });
    });
  }

  onDidRelease(listener: () => void): { dispose(): void } {
    this.releaseListeners.add(listener);
    return { dispose: () => { this.releaseListeners.delete(listener); } };
  }

  reset(): void {
    if (this.editorTimer) { clearTimeout(this.editorTimer); this.editorTimer = undefined; }
    this.webviews.clear();
    this.dictating = false;
    this.editorTypingUntil = 0;
    this.deferred.clear();
    this.wasProtected = false;
    for (const done of [...this.waiters]) done();
    this.waiters.clear();
  }

  private sync(): void {
    const now = this.isProtected();
    const released = this.wasProtected && !now;
    this.wasProtected = now;
    if (!now && (released || this.deferred.size > 0 || this.waiters.size > 0)) this.flush();
  }

  private flush(): void {
    if (this.flushing || this.isProtected()) return;
    this.flushing = true;
    try {
      for (const done of [...this.waiters]) { if (this.isProtected()) break; done(); }
      for (const listener of [...this.releaseListeners]) {
        if (this.isProtected()) break;
        try { listener(); } catch (e) { console.error("Entomatical: focusGuard release listener", errMsg(e)); }
      }
      for (const [key, action] of [...this.deferred]) {
        if (this.isProtected()) break;
        this.deferred.delete(key);
        this.runDeferred(key, action);
      }
    } finally { this.flushing = false; }
  }
}

export const focusGuard = new FocusGuard();
