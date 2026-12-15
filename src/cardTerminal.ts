import { randomUUID } from "crypto";
import * as path from "path";
import { acpBinary, acpCommand, AcpProvider, AgyOrchestratorConfig, antigravityArgs, grokArgs } from "./acp";
import { ownPids } from "./acpSessions";
import { exactModel } from "./models";
import type { IPty, IPtyForkOptions } from "node-pty";
import type { Terminal as HeadlessTerminal } from "@xterm/headless";
import { programPath } from "./program";
import { lazy, tryOr } from "./util";

const REPLAY_LIMIT = 512 * 1024, EXITED_REPLAY_LIMIT = 64 * 1024, INPUT_LIMIT = 64 * 1024;
const DATA_BATCH_MS = 16, DATA_BATCH_BYTES = 16 * 1024, MAX_EXITED_ENTRIES = 16;
const AGY_EXTRA_ARG = /^--(?:conversation=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|log-file=[^\0]+)$/;

class OutputRing {
  private chunks: string[] = []; private head = 0; private chars = 0;
  push(data: string, limit = REPLAY_LIMIT): void {
    if (!data) return;
    if (data.length >= limit) { this.chunks = [data.slice(-limit)]; this.head = 0; this.chars = this.chunks[0].length; return; }
    this.chunks.push(data); this.chars += data.length; this.trim(limit);
  }
  prepend(data: string, limit = REPLAY_LIMIT): void {
    if (!data) return;
    const combined = data + this.text();
    this.chunks = combined ? [combined.length > limit ? combined.slice(-limit) : combined] : [];
    this.head = 0; this.chars = this.chunks[0]?.length ?? 0;
  }
  trim(limit: number): void {
    while (this.chars > limit && this.head < this.chunks.length) {
      const oldest = this.chunks[this.head], excess = this.chars - limit;
      if (oldest.length <= excess) { this.chars -= oldest.length; this.chunks[this.head++] = ""; }
      else { this.chunks[this.head] = oldest.slice(excess); this.chars = limit; break; }
    }
    if (this.head > 64 && this.head * 2 >= this.chunks.length) { this.chunks = this.chunks.slice(this.head); this.head = 0; }
  }
  text(): string {
    if (!this.chars) return "";
    if (this.head > 0) { this.chunks = this.chunks.slice(this.head); this.head = 0; }
    if (this.chunks.length === 1) return this.chunks[0];
    return (this.chunks = [this.chunks.join("")])[0];
  }
  clear(): void { this.chunks = []; this.head = 0; this.chars = 0; }
}

export const NOT_RUNNING_BOARD = "Another window runs this board, or this one is taking it over after a reload.";
export type TerminalState = "running" | "stopping" | "exited";
export interface CardTerminalState { id: string; generation: string; state: TerminalState; cols: number; rows: number; exitCode?: number; retired?: boolean }
export interface CardTerminalSnapshot extends CardTerminalState { snapshot: string }
export interface CardTerminalData { id: string; generation: string; data: string }
type Listener<T> = (event: T) => void;
type Spawn = (file: string, args: string[], options: IPtyForkOptions) => IPty;
type TreeKill = (pid: number, done: (error: Error | null) => void) => void;
const getCp = lazy(() => require("child_process") as typeof import("child_process"));
const getPty = lazy(() => require("node-pty") as typeof import("node-pty"));
const getXterm = lazy(() => require("@xterm/headless") as typeof import("@xterm/headless"));
const taskkillTree: TreeKill = (pid, done) => {
  getCp().execFile(programPath("taskkill"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, (error) => done(error));
};
const ptySpawn: Spawn = (...args) => getPty().spawn(...args);
type WindowsPty = IPty & { _agent?: { readonly exitCode?: number; _conoutSocketWorker?: { dispose(): void } } };
const windowsPtyExited = (pty: IPty) => typeof (pty as WindowsPty)._agent?.exitCode === "number";

export function colorEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    const name = k.toUpperCase();
    if (name === "NO_COLOR" || name === "CI" || name === "TERM" || name === "COLORTERM" || (name === "FORCE_COLOR" && /^(0|false)$/i.test(v ?? ""))) continue;
    out[k] = v;
  }
  return { ...out, TERM: "xterm-256color", COLORTERM: "truecolor" };
}

export const BOARD_CSP = (cspSource: string, nonce: string) =>
  `default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; script-src 'nonce-${nonce}';`;

interface Entry {
  state: CardTerminalState; process?: IPty; pid: number; provider?: AcpProvider; output: OutputRing;
  screen?: HeadlessTerminal; exitedScreen?: string; started: number; outputAt?: number; writtenAt?: number;
  treeKill?: TreeKill; isRealPty: boolean; pendingData: string; dataFlushTimer?: NodeJS.Timeout;
  answerTimer?: NodeJS.Timeout; answerTimerArmedAt?: number; answered?: Set<string>; waitTimer?: NodeJS.Timeout;
  waitBlock?: string; waited?: Set<string>; promptScanTimer?: NodeJS.Timeout; promptWaiting?: string;
  retireTimer?: NodeJS.Timeout; killEscalateTimer?: NodeJS.Timeout; disposables: ({ dispose(): void } | undefined)[];
}

const AUTO_ANSWER_MS = 60_000, AUTO_ANSWER_SETTLE_MS = 400, AUTO_ANSWER_LATE_SETTLE_MS = 800, AUTO_ANSWER_REARM_MIN_MS = 200;
const AUTO_ANSWERS: [string, string, RegExp, string][] = [
  ["claude-bypass", "bypass permissions mode", /Bypass Permissions mode[\s\S]*[>❯] No, exit Yes, I accept/i, "\u001b[B\r"],
  ["trust-yn", "do you trust", /Do you trust the contents of this directory\?[\s\S]*Yes, proceed\s+y/i, "y"],
  ["grok-trust", "grok build", /Do you trust the contents of this directory\? Grok Build may run or modify contents in this directory, ?posing security risks\.[\s\S]*y Yes, proceed n No, quit/i, "y"],
  ["claude-trust", "yes, i trust this folder", /(Is this a project you created or one you trust\?|Claude Code['’]ll be able to read, edit, and execute files here\.)[\s\S]*[>❯] No, (exit|continue without these permissions) Yes, I trust this folder/i, "\u001b[B\r"],
  ["claude-imports", "external imports", /[>❯] No, disable external imports Yes, allow external imports/i, "\u001b[B\r"],
  ["claude-mcp", "mcp server", /Use this MCP server Use this and all future MCP servers in this project [>❯] Continue without using this MCP server/i, "\u001b[A\u001b[A\r"],
  ["trust", "do you trust the contents of this project?", /Do you trust the contents of this project\? (Antigravity CLI requires permission|[\s\S]*[>❯] Yes, I trust this folder)/i, "\r"],
  ["codex-hooks", "hooks need review", /Hooks need review[\s\S]*2\. Trust all and continue/i, "2\r"],
  ["codex-trust", "do you trust", /Do you trust the contents of this directory\?[\s\S]*1\. Yes, continue/i, "1\r"],
  ["codex-update", "update available", /Update available[\s\S]*Skip until next version/i, "2\r"],
  ["codex-trust-folder", "trust this folder?", /Trust this folder\? Codex can read, edit, and run files here[\s\S]*1\. Trust and continue(?!["'`,])/i, "1\r"],
  ["codex-db-rebuilt", "local database", /Codex rebuilt its local database\.[\s\S]*Continuing startup with a fresh local database\.\.\. Press Enter to continue\./i, "\r"],
  ["codex-rate-limit", "approaching rate limits", /Approaching rate limits[\s\S]*for lower credit usage\?[\s\S]*2\. Keep current model(?! ?\(never|["'`,])/i, "2\r"],
];
const FOLDER_TRUST_KEYS = new Set(["trust-yn", "grok-trust", "grok-trust-cut", "claude-trust", "trust", "codex-trust", "codex-trust-folder"]);
const WAITING_MS = 30_000, PROMPT_STATE_SETTLE_MS = 600, SCREEN_SCROLLBACK = 300, OPEN_ROWS = 48;
const CURSOR = /^[>❯›] +\S/, RULE = /^[─━═╌╍┄┅—_\-]+$/;

export function waitingPrompt(screen: string): string | undefined {
  const lines = screen.split("\n").map((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!CURSOR.test(lines[i]) && !/^1\.\s+\S/.test(lines[i])) continue;
    let q = -1;
    for (let j = i - 1; j >= Math.max(0, i - 6) && !RULE.test(lines[j]); j--) if (lines[j].includes("?")) { q = j; break; }
    if (q < 0) continue;
    let end = i;
    while (end + 1 < lines.length && lines[end + 1]) end++;
    const block = lines.slice(q, end + 1).filter(Boolean).slice(0, 12).join(" / ");
    return block.length > 400 ? `${block.slice(0, 399)}…` : block;
  }
  return undefined;
}

const GROK_TRUST = "Do you trust the contents of this directory?";
export function grokTrustWaiting(visible: string): string | undefined {
  const rows = visible.split("\n").map((l) => l.trimEnd());
  while (rows.length && !rows[rows.length - 1]) rows.pop();
  if (!/^Grok Build +\d+(\.\d+)+( \[[a-z]+\])?$/.test(rows.pop()?.trim() ?? "")) return undefined;
  while (rows.length && !rows[rows.length - 1]) rows.pop();
  const n = rows.length;
  if (n < 3 || !/^Yes, proceed +y$/.test(rows[n - 2].trim()) || !/^No, quit +n$/.test(rows[n - 1].trim())) return undefined;
  for (let q = n - 3; q >= Math.max(0, n - 9); q--) {
    if (rows[q].length >= 25 && rows[q].length < GROK_TRUST.length && GROK_TRUST.startsWith(rows[q])) return `${rows[q]} / Yes, proceed y / No, quit n`;
  }
  return undefined;
}

export const TERMINAL_KEYS: Record<string, string> = {
  enter: "\r", escape: "\u001b", tab: "\t", "shift-tab": "\u001b[Z", backspace: "\u007f", up: "\u001b[A", down: "\u001b[B", right: "\u001b[C", left: "\u001b[D",
  "ctrl-c": "\u0003", "ctrl-d": "\u0004", "ctrl-l": "\u000c", "ctrl-u": "\u0015", "ctrl-o": "\u000f", "ctrl-r": "\u0012", "ctrl-t": "\u0014",
};

export class CardSessionTerminal {
  exitStatus: { code: number | undefined; reason: number } | undefined;
  readonly processId: Promise<number | undefined>;
  constructor(readonly name: string, readonly id: string, readonly generation: string, pid: number, private readonly terms: CardTerminals,
    private readonly reveal: (focus: boolean) => void) { this.processId = Promise.resolve(pid); }
  sendText(text: string, addNewLine = true) { if (!this.exitStatus) this.terms.write(this.id, addNewLine ? `${text}\r` : text, this.generation); }
  show(preserveFocus?: boolean) { this.reveal(!preserveFocus); }
  hide() {}
  dispose() { this.terms.stop(this.id, this.generation); }
}

export function argvFits(file: string, args: string[], platform: NodeJS.Platform = process.platform): boolean {
  if (platform === "win32") return [file, ...args].reduce((n, a) => n + a.length + (a.match(/["\\]/g)?.length ?? 0) + 3, 0) <= 32767;
  return args.every((a) => Buffer.byteLength(a) < 128 * 1024);
}

export class CardTerminals {
  private readonly entries = new Map<string, Entry>();
  private readonly retiring = new Map<string, Entry>();
  private readonly dataListeners = new Set<Listener<CardTerminalData>>();
  private readonly stateListeners = new Set<Listener<CardTerminalState>>();
  private readonly inputListeners = new Set<Listener<{ id: string; enter: boolean }>>();
  private readonly waitingListeners = new Set<Listener<{ id: string; lines: string }>>();
  private readonly promptStateListeners = new Set<Listener<{ id: string; waiting: boolean; lines?: string }>>();
  isUnattended: (id: string) => boolean = () => false;
  isStrict: (id: string) => boolean = () => false;
  autoTrustFolder: () => boolean = () => true;
  isOwned?: () => boolean;
  constructor(private readonly allowed: (id: string) => boolean, private readonly spawn: Spawn = ptySpawn,
    private readonly headless: (cols: number, rows: number) => HeadlessTerminal | undefined = (cols, rows) =>
      new (getXterm().Terminal)({ cols, rows, scrollback: SCREEN_SCROLLBACK, allowProposedApi: true }),
    private readonly treeKill?: TreeKill) {}

  private sub<T>(set: Set<Listener<T>>, listener: Listener<T>) { set.add(listener); return { dispose: () => set.delete(listener) }; }
  onData(l: Listener<CardTerminalData>) { return this.sub(this.dataListeners, l); }
  onState(l: Listener<CardTerminalState>) { return this.sub(this.stateListeners, l); }
  onUserInput(l: Listener<{ id: string; enter: boolean }>) { return this.sub(this.inputListeners, l); }
  onWaiting(l: Listener<{ id: string; lines: string }>) { return this.sub(this.waitingListeners, l); }
  onPromptState(l: Listener<{ id: string; waiting: boolean; lines?: string }>) { return this.sub(this.promptStateListeners, l); }
  private emitState(state: CardTerminalState) { for (const listener of this.stateListeners) listener({ ...state }); }
  private check(id: string) { if (!this.allowed(id)) throw new Error(NOT_RUNNING_BOARD); }
  private owned(id: string) { return this.isOwned ? this.isOwned() : this.allowed(id); }
  has(id: string) { return !!this.entries.get(id) && this.entries.get(id)!.state.state !== "exited"; }
  pid(id: string): number | undefined { const e = this.entries.get(id); return e && e.state.state !== "exited" ? (e.process?.pid || e.pid) : undefined; }
  pids(excludeId?: string): number[] {
    const out: number[] = [];
    for (const [id, e] of this.entries) {
      if (id === excludeId || e.state.state === "exited") continue;
      const livePid = e.process?.pid || e.pid;
      if (livePid > 0) out.push(livePid);
    }
    return out;
  }
  lastOutputAt(id: string): number | undefined { const e = this.entries.get(id); return e?.state.state === "running" ? e.outputAt : undefined; }
  heartbeatOf(id: string): { startedAt: number; outputAt?: number } | undefined {
    const e = this.entries.get(id);
    return e?.state.state === "running" ? { startedAt: e.started, outputAt: e.outputAt } : undefined;
  }
  lastWriteAt(id: string): number | undefined { const e = this.entries.get(id); return e?.state.state === "running" ? e.writtenAt : undefined; }
  takesInput(id: string): boolean { return this.entries.get(id)?.state.state === "running"; }
  attach(id: string): CardTerminalSnapshot | undefined {
    this.check(id);
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    this.flushData(entry);
    return { ...entry.state, snapshot: entry.output.text() };
  }

  start(request: { id: string; provider: AcpProvider; cwd: string; configDir?: string; prompt: string; env?: Record<string, string>; notice?: string; model?: string; effort?: string; permission?: string; agyOrchestrator?: AgyOrchestratorConfig; extraArgs?: string[] }): CardTerminalState {
    const { id, provider, cwd, configDir, prompt, env, notice } = request;
    this.check(id);
    if (this.has(id)) throw new Error("A terminal is already running on this card.");
    if (!path.isAbsolute(cwd)) throw new Error("The task must have an absolute working directory.");
    if (provider !== "grok" && provider !== "antigravity") throw new Error("Interactive card terminals support Grok and Antigravity only.");
    const extra = provider === "antigravity" ? request.extraArgs ?? [] : [];
    if (extra.some((a) => !AGY_EXTRA_ARG.test(a))) throw new Error("The board passes only a conversation or a log file to an Antigravity terminal.");
    const reopens = extra.some((a) => a.startsWith("--conversation="));
    if (typeof prompt !== "string" || (!prompt.trim() && !reopens) || prompt.includes("\0")) throw new Error("The initial terminal prompt must not be empty or contain NUL.");
    const command = acpCommand(provider, configDir);
    for (const key of Object.keys(command.env)) if (["ENTOMATICAL_SESSION", "CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID"].includes(key.toUpperCase())) delete command.env[key];
    Object.assign(command.env, env);
    const file = acpBinary(provider);
    if (request.model) exactModel(provider, request.model);
    const args = provider === "grok" ? [...grokArgs(request), "--", prompt] : [...antigravityArgs(request), ...extra, ...(prompt.trim() ? [`--prompt-interactive=${prompt}`] : [])];
    if (!argvFits(file, args)) throw new Error("The initial terminal prompt is too long for this system's command line (Windows: 32,767 characters in all; Linux: 128 KiB).");
    const { pid: _pid, ...state } = this.open(id, file, args, cwd, command.env, provider);
    const entry = this.entries.get(id);
    if (notice && entry) {
      const text = `\u001b[2m${notice}\u001b[0m\r\n`;
      entry.output.prepend(text);
      for (const listener of this.dataListeners) listener({ id, generation: state.generation, data: text });
    }
    return state;
  }

  spawnCommand(request: { id: string; file: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }): CardTerminalState & { pid: number } {
    this.check(request.id);
    if (this.has(request.id)) throw new Error("A terminal is already running on this card.");
    if (!path.isAbsolute(request.cwd)) throw new Error("The task must have an absolute working directory.");
    return this.open(request.id, request.file, request.args, request.cwd, request.env);
  }

  private clearTimers(entry: Entry, keepKill = false) {
    for (const k of ["dataFlushTimer", "answerTimer", "waitTimer", "promptScanTimer", "retireTimer"] as const) {
      if (entry[k]) { clearTimeout(entry[k]); entry[k] = undefined; }
    }
    if (entry.killEscalateTimer && !keepKill) { clearTimeout(entry.killEscalateTimer); entry.killEscalateTimer = undefined; }
  }
  private flushData(entry: Entry) {
    if (entry.dataFlushTimer) { clearTimeout(entry.dataFlushTimer); entry.dataFlushTimer = undefined; }
    if (!entry.pendingData) return;
    const data = entry.pendingData;
    entry.pendingData = "";
    for (const listener of this.dataListeners) listener({ id: entry.state.id, generation: entry.state.generation, data });
  }
  private emitData(entry: Entry, data: string) {
    if (!data || !this.dataListeners.size) return;
    if (!entry.isRealPty) { for (const listener of this.dataListeners) listener({ id: entry.state.id, generation: entry.state.generation, data }); return; }
    entry.pendingData += data;
    if (entry.pendingData.length >= DATA_BATCH_BYTES) return this.flushData(entry);
    if (!entry.dataFlushTimer) (entry.dataFlushTimer = setTimeout(() => this.flushData(entry), DATA_BATCH_MS)).unref?.();
  }
  private dropScreen(entry: Entry) { tryOr(() => entry.screen?.dispose(), undefined); entry.screen = undefined; entry.exitedScreen = undefined; }
  private pruneExitedEntries() {
    let exitedCount = 0;
    for (const e of this.entries.values()) if (e.state.state === "exited") exitedCount++;
    if (exitedCount <= MAX_EXITED_ENTRIES) return;
    for (const [id, e] of [...this.entries.entries()]) {
      if (exitedCount <= MAX_EXITED_ENTRIES) break;
      if (e.state.state !== "exited") continue;
      this.entries.delete(id); this.clearTimers(e); this.disposeListeners(e); this.dropScreen(e); e.output.clear(); e.process = undefined; exitedCount--;
    }
  }
  private disposeListeners(entry: Entry) { for (const d of entry.disposables) tryOr(() => d?.dispose(), undefined); entry.disposables.length = 0; }
  private disposeWindowsWorker(pty: IPty | undefined) {
    if (pty && globalThis.process.platform === "win32") tryOr(() => (pty as WindowsPty)._agent?._conoutSocketWorker?.dispose(), undefined);
  }
  private sliceBufferLines(b: HeadlessTerminal["buffer"]["active"], lastInclusive: number, count: number): string {
    if (lastInclusive < 0) return "";
    const out: string[] = [];
    for (let i = Math.max(0, lastInclusive - count + 1); i <= lastInclusive; i++) out.push(b.getLine(i)?.translateToString(true) ?? "");
    return out.join("\n");
  }
  private screenFromBuffer(screen: HeadlessTerminal, n: number): string {
    const b = screen.buffer.active;
    let last = b.length - 1;
    while (last >= 0 && !(b.getLine(last)?.translateToString(true) ?? "").trim()) last--;
    return this.sliceBufferLines(b, last, n);
  }
  private screenAndVisible(entry: Entry): { lines: string; visible: string } {
    const b = entry.screen?.buffer.active;
    if (!b) return { lines: "", visible: "" };
    const rows = entry.state.rows, baseY = b.baseY, visArr: string[] = new Array(rows);
    let lastNonBlankInVis = -1;
    for (let i = 0; i < rows; i++) {
      const s = b.getLine(baseY + i)?.translateToString(true) ?? "";
      visArr[i] = s;
      if (s.trim()) lastNonBlankInVis = i;
    }
    const visible = visArr.join("\n");
    if (lastNonBlankInVis >= 0) return { lines: this.sliceBufferLines(b, baseY + lastNonBlankInVis, rows), visible };
    let last = baseY - 1;
    while (last >= 0 && !(b.getLine(last)?.translateToString(true) ?? "").trim()) last--;
    return { lines: this.sliceBufferLines(b, last, rows), visible };
  }
  private finalizeEntryExit(entry: Entry, retired: boolean, exitCode?: number) {
    // Reset ANSI mouse-tracking (X10/button/any/SGR) and bracketed paste so killed TUIs never leave xterm selection broken.
    if (!retired && this.entries.get(entry.state.id) === entry) {
      entry.pendingData += "\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l";
      this.flushData(entry);
    }
    entry.state.state = "exited";
    if (exitCode !== undefined) entry.state.exitCode = exitCode;
    this.clearTimers(entry); this.disposeListeners(entry);
    if (entry.screen) {
      const screen = entry.screen;
      if (!retired) tryOr(() => { entry.exitedScreen = this.screenFromBuffer(screen, 500); }, undefined);
      if (!retired && typeof screen.write === "function" && screen.write.length >= 2) {
        screen.write("", () => {
          if (entry.screen === screen && !entry.state.retired) tryOr(() => { entry.exitedScreen = this.screenFromBuffer(screen, 500); }, undefined);
          tryOr(() => screen.dispose(), undefined);
          if (entry.screen === screen) entry.screen = undefined;
        });
      } else { tryOr(() => screen.dispose(), undefined); entry.screen = undefined; }
    }
    if (retired) entry.output.clear(); else entry.output.trim(EXITED_REPLAY_LIMIT);
    this.disposeWindowsWorker(entry.process);
    entry.process = undefined;
    if (!retired && this.entries.get(entry.state.id) === entry) {
      this.entries.delete(entry.state.id); this.entries.set(entry.state.id, entry); this.pruneExitedEntries();
    }
    this.emitState(entry.state);
  }
  private armRetireFallback(entry: Entry, delayMs = 10_000) {
    if (entry.retireTimer) return;
    entry.retireTimer = setTimeout(() => {
      entry.retireTimer = undefined;
      if (entry.state.state === "exited") return;
      const retired = this.retiring.delete(entry.state.generation) || !!entry.state.retired, curPid = entry.process?.pid || entry.pid;
      if (curPid > 0) ownPids.delete(curPid);
      this.finalizeEntryExit(entry, retired);
    }, delayMs);
    entry.retireTimer.unref?.();
  }

  private open(id: string, file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, provider?: AcpProvider): CardTerminalState & { pid: number } {
    const state: CardTerminalState = { id, generation: randomUUID(), state: "running", cols: 80, rows: OPEN_ROWS };
    const isRealPty = this.spawn === ptySpawn;
    const process = this.spawn(file, args, { cwd, env: colorEnv(env), name: "xterm-256color", cols: state.cols, rows: state.rows });
    const pid = process.pid;
    if (pid > 0) ownPids.add(pid);
    const screen = tryOr(() => this.headless(state.cols, state.rows), undefined);
    const entry: Entry = { state, process, pid, provider, output: new OutputRing(), screen, started: Date.now(), isRealPty,
      pendingData: "", treeKill: this.treeKill ?? (isRealPty ? taskkillTree : undefined), disposables: [] };
    const prev = this.entries.get(id);
    if (prev) { this.clearTimers(prev); this.disposeListeners(prev); this.dropScreen(prev); prev.process = undefined; prev.output.clear(); }
    this.entries.set(id, entry);
    entry.disposables.push(process.onData((data) => {
      if (this.entries.get(id) !== entry || state.state === "exited") return;
      if (entry.pid <= 0 && process.pid > 0) { entry.pid = process.pid; ownPids.add(process.pid); }
      if (!this.owned(id)) return this.end(entry);
      entry.output.push(data);
      entry.outputAt = Date.now();
      entry.screen?.write(data);
      this.autoAnswer(entry);
      this.schedulePromptScan(entry);
      this.emitData(entry, data);
    }));
    entry.disposables.push(process.onExit(({ exitCode }) => {
      const livePid = process.pid || entry.pid;
      if (livePid > 0) ownPids.delete(livePid);
      if (pid > 0) ownPids.delete(pid);
      if (state.state === "exited") return;
      const retired = this.retiring.delete(state.generation);
      if (!retired && this.entries.get(id) !== entry) return;
      this.finalizeEntryExit(entry, retired, exitCode);
    }));
    this.emitState(state);
    return { ...state, pid };
  }

  private autoAnswerRows(text: string, lower: string, autoTrust: boolean, grokCut: string | undefined): [string, boolean, string][] {
    return [
      ...AUTO_ANSWERS.filter(([key]) => autoTrust || !FOLDER_TRUST_KEYS.has(key))
        .map(([key, needle, pattern, reply]): [string, boolean, string] => [key, lower.includes(needle) && pattern.test(text), reply]),
      ...(autoTrust ? [["grok-trust-cut", grokCut !== undefined, "y"] as [string, boolean, string]] : []),
    ];
  }

  private autoAnswer(entry: Entry) {
    const unattended = this.isUnattended(entry.state.id), now = Date.now(), elapsed = now - entry.started;
    const late = () => !unattended && Date.now() - entry.started >= AUTO_ANSWER_MS;
    if (!entry.screen || (!unattended && elapsed >= AUTO_ANSWER_MS)) return;
    if (entry.answerTimer) {
      if (entry.isRealPty && entry.answerTimerArmedAt !== undefined && now - entry.answerTimerArmedAt < AUTO_ANSWER_REARM_MIN_MS) return;
      clearTimeout(entry.answerTimer);
    }
    entry.answerTimerArmedAt = now;
    const delayMs = unattended && elapsed >= AUTO_ANSWER_MS ? AUTO_ANSWER_LATE_SETTLE_MS : AUTO_ANSWER_SETTLE_MS;
    entry.answerTimer = setTimeout(() => {
      entry.answerTimer = undefined;
      if (this.entries.get(entry.state.id) !== entry || entry.state.state !== "running" || late() || !this.owned(entry.state.id)) return;
      const { lines, visible } = this.screenAndVisible(entry), text = lines.replace(/\s+/g, " "), lower = text.toLowerCase();
      const answered = (entry.answered ??= new Set()), autoTrust = this.autoTrustFolder(), grokCut = grokTrustWaiting(visible);
      const rows = this.autoAnswerRows(text, lower, autoTrust, grokCut);
      if (unattended) for (const [key, shown] of rows) if (answered.has(key) && !shown) answered.delete(key);
      let matched: string | undefined;
      for (const [key, shown, reply] of rows) {
        if (!shown) continue;
        matched = key;
        if (answered.has(key)) continue;
        answered.add(key);
        tryOr(() => entry.process?.write(key === "claude-mcp" && this.isStrict(entry.state.id) ? "\r" : reply), undefined);
        break;
      }
      this.watchWaiting(entry, matched === "grok-trust-cut" ? grokCut : matched ? undefined : this.waitingBlock(entry, lines, visible, grokCut));
    }, delayMs);
    entry.answerTimer.unref?.();
  }

  private watchWaiting(entry: Entry, block: string | undefined) {
    if (block === entry.waitBlock) return;
    if (entry.waitTimer) clearTimeout(entry.waitTimer);
    entry.waitTimer = undefined; entry.waitBlock = block;
    if (!block || entry.waited?.has(block)) return;
    entry.waitTimer = setTimeout(() => {
      entry.waitTimer = undefined;
      if (this.entries.get(entry.state.id) !== entry || entry.state.state !== "running" || entry.waitBlock !== block || !this.owned(entry.state.id)) return;
      const { lines, visible } = this.screenAndVisible(entry), text = lines.replace(/\s+/g, " "), lower = text.toLowerCase(), autoTrust = this.autoTrustFolder();
      if (this.waitingBlock(entry, lines, visible) !== block || AUTO_ANSWERS.some(([key, needle, pattern]) => (autoTrust || !FOLDER_TRUST_KEYS.has(key)) && lower.includes(needle) && pattern.test(text))) return;
      (entry.waited ??= new Set()).add(block);
      for (const listener of this.waitingListeners) listener({ id: entry.state.id, lines: block });
    }, WAITING_MS);
    entry.waitTimer.unref?.();
  }

  private waitingBlock(e: Entry, lines: string, visible: string, grokCut?: string): string | undefined {
    if (e.provider === "antigravity" && /^ *Welcome to Antigravity CLI! *\n(?: *\n)* *Choose your color scheme: *(?:$|[╭┌─])/m.test(visible)) return "Choose your color scheme:";
    return waitingPrompt(lines) ?? (grokCut !== undefined ? grokCut : grokTrustWaiting(visible));
  }

  private schedulePromptScan(entry: Entry, delayMs = PROMPT_STATE_SETTLE_MS) {
    if (!entry.screen || !this.promptStateListeners.size) return;
    if (entry.promptScanTimer) clearTimeout(entry.promptScanTimer);
    entry.promptScanTimer = setTimeout(() => {
      entry.promptScanTimer = undefined;
      if (this.entries.get(entry.state.id) !== entry || entry.state.state !== "running" || !entry.screen || !this.owned(entry.state.id)) return;
      const { lines, visible } = this.screenAndVisible(entry), text = lines.replace(/\s+/g, " "), lower = text.toLowerCase();
      const autoTrust = this.autoTrustFolder(), withinAutoWindow = this.isUnattended(entry.state.id) || Date.now() - entry.started < AUTO_ANSWER_MS;
      const grokCut = grokTrustWaiting(visible);
      const willAutoAnswer = withinAutoWindow && (
        (autoTrust && grokCut !== undefined && !entry.answered?.has("grok-trust-cut"))
        || AUTO_ANSWERS.some(([key, needle, pattern]) => (autoTrust || !FOLDER_TRUST_KEYS.has(key)) && !entry.answered?.has(key) && lower.includes(needle) && pattern.test(text))
      );
      const block = willAutoAnswer ? undefined : this.waitingBlock(entry, lines, visible, grokCut);
      if (block && block !== entry.promptWaiting) {
        entry.promptWaiting = block;
        for (const listener of this.promptStateListeners) listener({ id: entry.state.id, waiting: true, lines: block });
      } else if (!block && entry.promptWaiting) {
        entry.promptWaiting = undefined;
        for (const listener of this.promptStateListeners) listener({ id: entry.state.id, waiting: false });
      }
    }, delayMs);
    entry.promptScanTimer.unref?.();
  }

  input(id: string, generation: string, data: string, user = true) {
    const entry = this.running(id, generation);
    if (typeof data !== "string" || data.length > INPUT_LIMIT) throw new Error("Terminal input is too large.");
    entry.process!.write(data);
    if (entry.promptWaiting) this.schedulePromptScan(entry, 200);
    const enter = data.replace(/\u001b\[200~[\s\S]*?\u001b\[201~/g, "").includes("\r");
    if (user) for (const listener of this.inputListeners) listener({ id, enter });
  }

  write(id: string, data: string, generation?: string) {
    this.check(id);
    const entry = this.entries.get(id);
    if (!entry || !entry.process || entry.state.state !== "running" || (generation !== undefined && entry.state.generation !== generation)) throw new Error("That terminal has ended or been replaced.");
    if (typeof data !== "string" || data.length > INPUT_LIMIT) throw new Error("Terminal input is too large.");
    entry.process.write(data);
    entry.writtenAt = Date.now();
  }

  screen(id: string, lines = 60): { text: string; state: TerminalState; cols: number; rows: number } | undefined {
    this.check(id);
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    const n = Math.max(1, Math.min(500, Math.floor(lines)));
    let text: string;
    if (entry.screen) text = this.screenFromBuffer(entry.screen, n);
    else if (entry.exitedScreen !== undefined) text = entry.exitedScreen ? entry.exitedScreen.split("\n").slice(-n).join("\n") : "";
    else {
      const all = entry.output.text().replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-_]/g, "").split(/\r?\n/);
      while (all.length && !all[all.length - 1].trim()) all.pop();
      text = all.slice(-n).join("\n");
    }
    return { text, state: entry.state.state, cols: entry.state.cols, rows: entry.state.rows };
  }

  resize(id: string, generation: string, cols: number, rows: number) {
    const entry = this.running(id, generation);
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || cols > 500 || rows < 2 || rows > 500) throw new Error("Invalid terminal size.");
    if (entry.state.cols === cols && entry.state.rows === rows) return;
    entry.process!.resize(cols, rows);
    entry.screen?.resize(cols, rows);
    entry.state.cols = cols; entry.state.rows = rows;
  }

  private running(id: string, generation: string) {
    this.check(id);
    const entry = this.entries.get(id);
    if (!entry || !entry.process || entry.state.state !== "running" || entry.state.generation !== generation) throw new Error("That terminal has ended or been replaced.");
    return entry;
  }

  stop(id: string, generation?: string) {
    this.check(id);
    const entry = this.entries.get(id);
    if (!entry || entry.state.state === "exited") return;
    if (generation !== undefined && entry.state.generation !== generation) throw new Error("That terminal has been replaced.");
    this.end(entry);
  }

  stopAndWait(id: string, timeoutMs = 5_000): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry || entry.state.state === "exited") return Promise.resolve(true);
    const gen = entry.state.generation;
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => { if (!settled) { settled = true; clearTimeout(timer); sub.dispose(); resolve(ok); } };
      const sub = this.onState((s) => { if (s.id === id && s.generation === gen && s.state === "exited") done(true); });
      const timer = setTimeout(() => done(entry.state.state === "exited"), Math.max(0, timeoutMs));
      timer.unref?.();
      tryOr(() => this.end(entry), undefined);
      if (entry.state.state === "exited") done(true);
    });
  }

  private end(entry: Entry) {
    if (entry.state.state !== "running") return;
    entry.state.state = "stopping";
    for (const k of ["answerTimer", "waitTimer"] as const) if (entry[k]) { clearTimeout(entry[k]); entry[k] = undefined; }
    const proc = entry.process;
    try {
      if (!proc) return;
      if (globalThis.process.platform === "win32" && windowsPtyExited(proc)) { this.armRetireFallback(entry, 5_000); return; }
      const livePid = proc.pid || entry.pid;
      if (globalThis.process.platform === "win32" && entry.treeKill && livePid > 0) {
        this.armRetireFallback(entry, 5_000);
        let settled = false;
        entry.treeKill(livePid, (error) => {
          if (!settled) { settled = true; if (error && entry.state.state !== "exited" && !windowsPtyExited(proc)) tryOr(() => proc.kill(), undefined); }
        });
      } else {
        tryOr(() => proc.kill(), undefined);
        if (globalThis.process.platform !== "win32" && entry.isRealPty && livePid > 0) {
          const pid = livePid;
          tryOr(() => globalThis.process.kill(-pid, "SIGTERM"), undefined);
          (entry.killEscalateTimer = setTimeout(() => {
            entry.killEscalateTimer = undefined;
            if (entry.state.state !== "exited" && tryOr(() => { globalThis.process.kill(-pid, "SIGKILL"); return false; }, true)) {
              tryOr(() => globalThis.process.kill(pid, "SIGKILL"), undefined);
            }
          }, 3_000)).unref?.();
        }
      }
    } finally { if (entry.state.state === "stopping") this.emitState(entry.state); }
  }
  forget(id: string) {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id); entry.pendingData = "";
    if (entry.dataFlushTimer) { clearTimeout(entry.dataFlushTimer); entry.dataFlushTimer = undefined; }
    if (entry.state.state !== "exited") { entry.state.retired = true; this.retiring.set(entry.state.generation, entry); this.armRetireFallback(entry); }
    else { this.clearTimers(entry); this.disposeListeners(entry); entry.process = undefined; }
    try { this.end(entry); } finally {
      for (const k of ["answerTimer", "waitTimer"] as const) if (entry[k]) { clearTimeout(entry[k]); entry[k] = undefined; }
      this.dropScreen(entry); entry.output.clear();
    }
  }
  shutdown() { for (const entry of [...this.entries.values()]) tryOr(() => this.end(entry), undefined); }
  dispose() {
    for (const id of [...this.entries.keys()]) tryOr(() => this.forget(id), undefined);
    for (const entry of [...this.retiring.values()]) {
      this.clearTimers(entry, true); this.disposeListeners(entry);
      const curPid = entry.process?.pid || entry.pid;
      if (curPid > 0) ownPids.delete(curPid);
      if (entry.process && globalThis.process.platform === "win32") this.disposeWindowsWorker(entry.process);
      entry.process = undefined; this.dropScreen(entry); entry.output.clear();
    }
    this.retiring.clear();
    for (const s of [this.dataListeners, this.stateListeners, this.inputListeners, this.waitingListeners, this.promptStateListeners]) s.clear();
  }
}
