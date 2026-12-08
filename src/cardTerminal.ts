import { randomUUID } from "crypto";
import * as path from "path";
import { acpBinary, acpCommand, AcpProvider, AgyOrchestratorConfig, antigravityArgs, grokArgs } from "./acp";
import { ownPids } from "./acpSessions";
import { exactModel } from "./models";
import type { IPty, IPtyForkOptions } from "node-pty";
import type { Terminal as HeadlessTerminal } from "@xterm/headless";
import { programPath } from "./program";

/** Full terminal output can include secrets. Keep only a bounded, in-memory replay, never board events. */
const REPLAY_LIMIT = 512 * 1024;
const EXITED_REPLAY_LIMIT = 64 * 1024;
const INPUT_LIMIT = 64 * 1024;
/** Coalesce real PTY output chunks before emitting to webviews (16 ms or 16 KiB per terminal). */
const DATA_BATCH_MS = 16;
const DATA_BATCH_BYTES = 16 * 1024;
/** Cap retained exited entries (LRU) so finished terminals do not accumulate indefinitely. */
const MAX_EXITED_ENTRIES = 16;
/** The agy flags the board may add to an Antigravity card terminal (CardTerminalManager.start). */
const AGY_EXTRA_ARG = /^--(?:conversation=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|log-file=[^\0]+)$/;

class OutputRing {
  private chunks: string[] = [];
  private head = 0;
  private chars = 0;

  push(data: string, limit = REPLAY_LIMIT): void {
    if (!data) return;
    if (data.length >= limit) {
      this.chunks = [data.slice(-limit)];
      this.head = 0;
      this.chars = this.chunks[0].length;
      return;
    }
    this.chunks.push(data);
    this.chars += data.length;
    this.trim(limit);
  }

  prepend(data: string, limit = REPLAY_LIMIT): void {
    if (!data) return;
    const combined = data + this.text();
    this.chunks = combined ? [combined.length > limit ? combined.slice(-limit) : combined] : [];
    this.head = 0;
    this.chars = this.chunks[0]?.length ?? 0;
  }

  trim(limit: number): void {
    while (this.chars > limit && this.head < this.chunks.length) {
      const oldest = this.chunks[this.head];
      const excess = this.chars - limit;
      if (oldest.length <= excess) {
        this.chars -= oldest.length;
        this.chunks[this.head++] = "";
      } else {
        this.chunks[this.head] = oldest.slice(excess);
        this.chars = limit;
        break;
      }
    }
    if (this.head > 64 && this.head * 2 >= this.chunks.length) {
      this.chunks = this.chunks.slice(this.head);
      this.head = 0;
    }
  }

  text(): string {
    if (!this.chars) return "";
    if (this.head > 0) {
      this.chunks = this.chunks.slice(this.head);
      this.head = 0;
    }
    if (this.chunks.length === 1) return this.chunks[0];
    const joined = this.chunks.join("");
    this.chunks = [joined];
    return joined;
  }

  clear(): void {
    this.chunks = [];
    this.head = 0;
    this.chars = 0;
  }
}
export const NOT_RUNNING_BOARD = "Another window runs this board, or this one is taking it over after a reload.";
export type TerminalState = "running" | "stopping" | "exited";
export interface CardTerminalState { id: string; generation: string; state: TerminalState; cols: number; rows: number; exitCode?: number; retired?: boolean }
export interface CardTerminalSnapshot extends CardTerminalState { snapshot: string }
export interface CardTerminalData { id: string; generation: string; data: string }
type Listener<T> = (event: T) => void;
type Spawn = (file: string, args: string[], options: IPtyForkOptions) => IPty;
/** Ends a process and everything it started; calls back with an error when it could not (Windows: taskkill /T /F, as board.ts killTree). */
type TreeKill = (pid: number, done: (error: Error | null) => void) => void;
const taskkillTree: TreeKill = (pid, done) => {
  require("child_process").execFile(programPath("taskkill"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, (error: Error | null) => done(error));
};
const ptySpawn: Spawn = (...args) => require("node-pty").spawn(...args);
// node-pty 1.2.0-beta.18's WindowsPtyAgent records native exit before WindowsTerminal reports socket close.
type WindowsPty = IPty & { _agent?: { readonly exitCode?: number; _conoutSocketWorker?: { dispose(): void } } };
function windowsPtyExited(pty: IPty): boolean {
  return typeof (pty as WindowsPty)._agent?.exitCode === "number";
}
/**
 * the user, 15 November 2026: the card's terminal showed plain white on black. A VS Code terminal tells the CLI it can use colour
 * (COLORTERM=truecolor); the extension host's environment does not, and may carry NO_COLOR, FORCE_COLOR=0 or CI from whatever started
 * VS Code. The card's terminal is a colour terminal (xterm.js), so it gets the same as a VS Code terminal. Exported for the tests.
 */
export function colorEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    const name = k.toUpperCase();
    if (name === "NO_COLOR" || name === "CI" || name === "TERM" || name === "COLORTERM" || (name === "FORCE_COLOR" && /^(0|false)$/i.test(v ?? ""))) continue;
    out[k] = v;
  }
  return { ...out, TERM: "xterm-256color", COLORTERM: "truecolor" };
}
/**
 * The board webview's Content-Security-Policy (extension.ts attach). the user, 18 November 2026: the card terminals showed no colours and
 * typing in them lagged. xterm's DOM renderer draws each 24-bit colour as a style="…" attribute on the cell (its _addStyle), which a
 * style-src without 'unsafe-inline' blocks, one CSP violation per cell. style-src-attr lets attributes through; <style> elements still
 * need the nonce and scripts are unchanged.
 */
export const BOARD_CSP = (cspSource: string, nonce: string) =>
  `default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; script-src 'nonce-${nonce}';`;
/** treeKill: how this entry's tree ends on Windows; only a real node-pty process (or an injected one) has one, never a stand-in pid. */
interface Entry {
  state: CardTerminalState;
  process?: IPty;
  pid: number;
  provider?: AcpProvider;
  output: OutputRing;
  screen?: HeadlessTerminal;
  exitedScreen?: string;
  started: number;
  outputAt?: number;
  writtenAt?: number;
  treeKill?: TreeKill;
  isRealPty: boolean;
  pendingData: string;
  dataFlushTimer?: NodeJS.Timeout;
  answerTimer?: NodeJS.Timeout;
  answerTimerArmedAt?: number;
  answered?: Set<string>;
  waitTimer?: NodeJS.Timeout;
  waitBlock?: string;
  waited?: Set<string>;
  promptScanTimer?: NodeJS.Timeout;
  promptWaiting?: string;
  retireTimer?: NodeJS.Timeout;
  killEscalateTimer?: NodeJS.Timeout;
  disposables: ({ dispose(): void } | undefined)[];
}
/** Start-up checks come in the first seconds; after this a screen showing the same words (a diff of this file) is not a prompt. */
const AUTO_ANSWER_MS = 60_000;
const AUTO_ANSWER_SETTLE_MS = 400;
const AUTO_ANSWER_LATE_SETTLE_MS = 800;
const AUTO_ANSWER_REARM_MIN_MS = 200;
/**
 * Start-up checks answered automatically: [name, lowercase substring prefilter, what the screen shows, keys sent].
 * The prefilter skips the regex in nanoseconds when the screen cannot possibly match.
 */
const AUTO_ANSWERS: [string, string, RegExp, string][] = [
  // Claude Code 2.1.325: title "WARNING: Claude Code running in Bypass Permissions mode", options "No, exit" (first, the cursor's start)
  // then "Yes, I accept", no numbers. Down then Enter.
  ["claude-bypass", "bypass permissions mode", /Bypass Permissions mode[\s\S]*[>❯] No, exit Yes, I accept/i, "\u001b[B\r"],
  ["trust-yn", "do you trust", /Do you trust the contents of this directory\?[\s\S]*Yes, proceed\s+y/i, "y"],
  // Grok 1.0.77: "Do you trust the contents of this directory? Grok Build may run or modify contents in this directory, posing security
  // risks." over the key options "y  Yes, proceed" and "n  No, quit" ("Enter or y to trust · n or Esc to quit"); y trusts.
  ["grok-trust", "grok build", /Do you trust the contents of this directory\? Grok Build may run or modify contents in this directory, ?posing security risks\.[\s\S]*y Yes, proceed n No, quit/i, "y"],
  // The selection cursor is "❯" in current Claude Code (">" before); Windows 11 November 2026: "❯ No, exit" went unanswered.
  ["claude-trust", "yes, i trust this folder", /(Is this a project you created or one you trust\?|Claude Code['’]ll be able to read, edit, and execute files here\.)[\s\S]*[>❯] No, (exit|continue without these permissions) Yes, I trust this folder/i, "\u001b[B\r"],
  // Dialog text and cursor start read from Claude Code CLI 2.1.325's own code: imports start on "No", MCP on "Continue without", so
  // Up, Up picks "Use this MCP server" (this server only, not all future ones).
  ["claude-imports", "external imports", /[>❯] No, disable external imports Yes, allow external imports/i, "\u001b[B\r"],
  ["claude-mcp", "mcp server", /Use this MCP server Use this and all future MCP servers in this project [>❯] Continue without using this MCP server/i, "\u001b[A\u001b[A\r"],
  // agy preselects "Yes, I trust this folder", but a card terminal too short for its screen cuts the options off.
  ["trust", "do you trust the contents of this project?", /Do you trust the contents of this project\? (Antigravity CLI requires permission|[\s\S]*[>❯] Yes, I trust this folder)/i, "\r"],
  ["codex-hooks", "hooks need review", /Hooks need review[\s\S]*2\. Trust all and continue/i, "2\r"],
  ["codex-trust", "do you trust", /Do you trust the contents of this directory\?[\s\S]*1\. Yes, continue/i, "1\r"],
  ["codex-update", "update available", /Update available[\s\S]*Skip until next version/i, "2\r"],
  ["codex-trust-folder", "trust this folder?", /Trust this folder\? Codex can read, edit, and run files here[\s\S]*1\. Trust and continue(?!["'`,])/i, "1\r"],
  ["codex-db-rebuilt", "local database", /Codex rebuilt its local database\.[\s\S]*Continuing startup with a fresh local database\.\.\. Press Enter to continue\./i, "\r"],
  ["codex-rate-limit", "approaching rate limits", /Approaching rate limits[\s\S]*for lower credit usage\?[\s\S]*2\. Keep current model(?! ?\(never|["'`,])/i, "2\r"],
];
/** AUTO_ANSWERS keys that answer a provider's folder-trust gate (gated by entomatical.terminal.autoTrustFolder). */
const FOLDER_TRUST_KEYS = new Set(["trust-yn", "grok-trust", "grok-trust-cut", "claude-trust", "trust", "codex-trust", "codex-trust-folder"]);
/** Unattended card terminals (F89): a selection prompt no row answers that stays this long on the screen becomes one "Waiting at:" card event. */
const WAITING_MS = 30_000;
/** Fast prompt settle for interactive Needs you detection on any card terminal (all providers, full session lifetime). */
const PROMPT_STATE_SETTLE_MS = 600;
const CURSOR = /^[>❯›] +\S/;
const RULE = /^[─━═╌╍┄┅—_\-]+$/;
/**
 * A selection prompt on a card screen (F89): the question (a line with "?") and the lines below it down to the end of the
 * option list, joined with " / ", or undefined. An option line starts with the cursor glyph or "1."; the question is at most six lines
 * above it, with no rule line between (so a question in the agent's reply above Claude's or Codex's input box is not one).
 */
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
/**
 * Grok's folder trust cut off by a narrow card terminal (F89; Grok 1.0.77 recorded at 32 columns, 1.0.92 at 32 and 41): the question cut
 * before its "?" at the left edge ("Do you trust the contents of thi"), at most six lines above "Yes, proceed   y" directly over "No, quit
 * n", then only blank lines to Grok's version footer, the last line on the screen. waitingPrompt does not see it (no "?", no cursor), so
 * this returns it joined like waitingPrompt's. autoAnswer types "y" at it once, as the grok-trust-cut row (25 November 2026: a narrow
 * Grok card terminal sat there and never ran its task), and makes one "Waiting at:" event if it is still there 30 s later; any other cut
 * screen only gets the "Waiting at:" event. visible: the terminal's rows as
 * shown, without scrollback, so a dialog scrolled away is not taken for one waiting.
 */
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
/** Lines of scrollback the headless screen keeps for a parent's `board.js screen` (F89). */
const SCREEN_SCROLLBACK = 300;
/** Rows a card terminal opens with. Twice the old 24, so the default length is 100% longer (the user, 25 November 2026). */
const OPEN_ROWS = 48;

/**
 * Keys a parent card may send with `board.js type --key` (F89), as the bytes a terminal sends for them. Text goes separately and cannot
 * carry control characters, so these are the only way to send Escape, Ctrl+C or arrows.
 */
export const TERMINAL_KEYS: Record<string, string> = {
  enter: "\r", escape: "\u001b", tab: "\t", "shift-tab": "\u001b[Z", backspace: "\u007f", up: "\u001b[A", down: "\u001b[B", right: "\u001b[C", left: "\u001b[D",
  "ctrl-c": "\u0003", "ctrl-d": "\u0004", "ctrl-l": "\u000c", "ctrl-u": "\u0015", "ctrl-o": "\u000f", "ctrl-r": "\u0012", "ctrl-t": "\u0014",
};

/**
 * The part of vscode.Terminal the board uses (send, show, dispose, process id, exit), for a Claude or Codex session that runs in its
 * card's terminal instead of a VS Code terminal (F89). The board keeps it in the same map as its VS Code terminals, so Start, Resume,
 * follow-ups, Stop and the start warning work unchanged.
 */
export class CardSessionTerminal {
  exitStatus: { code: number | undefined; reason: number } | undefined;
  readonly processId: Promise<number | undefined>;
  constructor(readonly name: string, readonly id: string, readonly generation: string, pid: number, private readonly terms: CardTerminals,
    private readonly reveal: (focus: boolean) => void) { this.processId = Promise.resolve(pid); }
  sendText(text: string, addNewLine = true) { if (!this.exitStatus) this.terms.write(this.id, addNewLine ? `${text}\r` : text, this.generation); }
  show(preserveFocus?: boolean) { this.reveal(!preserveFocus); }
  hide() { /* the card terminal stays on its card */ }
  dispose() { this.terms.stop(this.id, this.generation); }
}

/** Whether the provider's argv fits the OS: Windows' 32,767-character command line (node-pty quotes each argument and may escape
 * every " or \, so those count twice), or Linux's 128 KiB per argument (MAX_ARG_STRLEN, NUL included). */
export function argvFits(file: string, args: string[], platform: NodeJS.Platform = process.platform): boolean {
  if (platform === "win32") return [file, ...args].reduce((n, a) => n + a.length + (a.match(/["\\]/g)?.length ?? 0) + 3, 0) <= 32767;
  return args.every((a) => Buffer.byteLength(a) < 128 * 1024);
}
/** Direct PTYs: the terminal stream is private to the owning board and is never interpreted as completion. */
export class CardTerminals {
  private readonly entries = new Map<string, Entry>();
  private readonly retiring = new Map<string, Entry>(); // forgotten by card ID, owned by generation until the PTY exits
  private readonly dataListeners = new Set<Listener<CardTerminalData>>();
  private readonly stateListeners = new Set<Listener<CardTerminalState>>();
  private readonly inputListeners = new Set<Listener<{ id: string; enter: boolean }>>();
  private readonly waitingListeners = new Set<Listener<{ id: string; lines: string }>>();
  private readonly promptStateListeners = new Set<Listener<{ id: string; waiting: boolean; lines?: string }>>();
  /** A card nobody sits at (an orchestrator's, one a run opened): its start-up watch has no 60 s limit. Set by the board. */
  isUnattended: (id: string) => boolean = () => false;
  /** Whether a card runs a strict capability profile (strict-claude.ts): its Claude project-MCP question is answered "Continue without". */
  isStrict: (id: string) => boolean = () => false;
  /** Whether folder-trust prompts should be answered automatically (entomatical.terminal.autoTrustFolder). Set by the board. */
  autoTrustFolder: () => boolean = () => true;
  /** Zero-I/O cached ownership predicate used in the PTY onData hot path instead of sync owner.json checks. */
  isOwned?: () => boolean;
  constructor(private readonly allowed: (id: string) => boolean, private readonly spawn: Spawn = ptySpawn,
    private readonly headless: (cols: number, rows: number) => HeadlessTerminal | undefined = (cols, rows) =>
      new (require("@xterm/headless").Terminal)({ cols, rows, scrollback: SCREEN_SCROLLBACK, allowProposedApi: true }),
    private readonly treeKill?: TreeKill) {}

  onData(listener: Listener<CardTerminalData>) { this.dataListeners.add(listener); return { dispose: () => this.dataListeners.delete(listener) }; }
  onState(listener: Listener<CardTerminalState>) { this.stateListeners.add(listener); return { dispose: () => this.stateListeners.delete(listener) }; }
  /** the user typed in a card terminal (keys or a paste in the board's webview), not the board or a parent card (F89). enter: he pressed Enter (outside a paste). */
  onUserInput(listener: Listener<{ id: string; enter: boolean }>) { this.inputListeners.add(listener); return { dispose: () => this.inputListeners.delete(listener) }; }
  /** An unattended card's terminal has shown the same unanswered selection prompt for 30 s (F89): its question and option lines. */
  onWaiting(listener: Listener<{ id: string; lines: string }>) { this.waitingListeners.add(listener); return { dispose: () => this.waitingListeners.delete(listener) }; }
  /** Fast interactive prompt-state transitions on any live card terminal (waiting: true when an unanswered selection prompt settles; false when cleared). */
  onPromptState(listener: Listener<{ id: string; waiting: boolean; lines?: string }>) { this.promptStateListeners.add(listener); return { dispose: () => this.promptStateListeners.delete(listener) }; }
  private emitState(state: CardTerminalState) { for (const listener of this.stateListeners) listener({ ...state }); }
  // Right after a window reload the new window owns the board only once its first takeover tick succeeds (up to 15 s while the
  // old extension host's heartbeat is fresh). The webview attaches again on its next render, so this is a wait, not a loss.
  private check(id: string) { if (!this.allowed(id)) throw new Error(NOT_RUNNING_BOARD); }
  has(id: string) { return !!this.entries.get(id) && this.entries.get(id)!.state.state !== "exited"; }
  /** Live PTY process id for this card, if any. */
  pid(id: string): number | undefined { const e = this.entries.get(id); return e && e.state.state !== "exited" ? (e.process?.pid || e.pid) : undefined; }
  /** Live PTY process ids across all cards except `excludeId` (M-02: never signal another card's PTY). */
  pids(excludeId?: string): number[] {
    const out: number[] = [];
    for (const [id, e] of this.entries) {
      if (id === excludeId || e.state.state === "exited") continue;
      const livePid = e.process?.pid || e.pid;
      if (livePid > 0) out.push(livePid);
    }
    return out;
  }
  /** When a live card terminal last printed anything: the card's own activity signal, whatever provider or hooks it has (F80 Quiet). */
  lastOutputAt(id: string): number | undefined { const e = this.entries.get(id); return e?.state.state === "running" ? e.outputAt : undefined; }
  /** When the board or a parent card last typed into this card's live terminal (write): a follow-up may be on its way to a turn. */
  lastWriteAt(id: string): number | undefined { const e = this.entries.get(id); return e?.state.state === "running" ? e.writtenAt : undefined; }
  /** The card's terminal takes input: running, and not being ended (has() stays true until the process has gone). */
  takesInput(id: string): boolean { return this.entries.get(id)?.state.state === "running"; }
  attach(id: string): CardTerminalSnapshot | undefined {
    this.check(id);
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    this.flushData(entry);
    return { ...entry.state, snapshot: entry.output.text() };
  }
  /**
   * extraArgs: fixed agy flags the board adds (Board.startCardTerminal): `--conversation=<id>` to open the card's conversation again,
   * or `--log-file=<file>` on a new one. Only a terminal that opens a conversation again may start without a prompt: it shows that
   * conversation and waits.
   */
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
    // Discard ambient controller identity before installing the board-issued task environment.
    for (const key of Object.keys(command.env)) if (["ENTOMATICAL_SESSION", "CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID"].includes(key.toUpperCase())) delete command.env[key];
    Object.assign(command.env, env);
    // No shell command: execute the provider directly, passing the prompt as a single argv value.
    const file = acpBinary(provider);
    // The card's choices go in as fixed flags before the prompt (grokArgs and antigravityArgs refuse any other value): the model, effort
    // and permission mode of either provider. A model is only ever an exact id (the user, 17 November 2026): the
    // board resolves it first (Board.startCardTerminal), and a short name or alias reaching here is refused.
    if (request.model) exactModel(provider, request.model);
    const args = provider === "grok" ? [...grokArgs(request), "--", prompt] : [...antigravityArgs(request), ...extra, ...(prompt.trim() ? [`--prompt-interactive=${prompt}`] : [])];
    // An orchestrator's brief alone is over 9,000 characters (F89), so only the OS's own argv limit applies.
    if (!argvFits(file, args)) throw new Error("The initial terminal prompt is too long for this system's command line (Windows: 32,767 characters in all; Linux: 128 KiB).");
    const { pid: _pid, ...state } = this.open(id, file, args, cwd, command.env, provider);
    // A board notice (not the provider's output) shown first in the terminal and kept in its replay.
    const entry = this.entries.get(id);
    if (notice && entry) {
      const text = `\u001b[2m${notice}\u001b[0m\r\n`;
      entry.output.prepend(text);
      for (const listener of this.dataListeners) listener({ id, generation: state.generation, data: text });
    }
    return state;
  }
  /**
   * A Claude or Codex session in its card's terminal (F89): the board builds the exact command and environment it gives a VS Code
   * terminal (the task's account, hooks file and ENTOMATICAL_* identity), so nothing is stripped here.
   */
  spawnCommand(request: { id: string; file: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }): CardTerminalState & { pid: number } {
    this.check(request.id);
    if (this.has(request.id)) throw new Error("A terminal is already running on this card.");
    if (!path.isAbsolute(request.cwd)) throw new Error("The task must have an absolute working directory.");
    return this.open(request.id, request.file, request.args, request.cwd, request.env);
  }
  private clearTimers(entry: Entry) {
    if (entry.dataFlushTimer) { clearTimeout(entry.dataFlushTimer); entry.dataFlushTimer = undefined; }
    if (entry.answerTimer) { clearTimeout(entry.answerTimer); entry.answerTimer = undefined; }
    if (entry.waitTimer) { clearTimeout(entry.waitTimer); entry.waitTimer = undefined; }
    if (entry.promptScanTimer) { clearTimeout(entry.promptScanTimer); entry.promptScanTimer = undefined; }
    if (entry.retireTimer) { clearTimeout(entry.retireTimer); entry.retireTimer = undefined; }
    if (entry.killEscalateTimer) { clearTimeout(entry.killEscalateTimer); entry.killEscalateTimer = undefined; }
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
    if (!entry.isRealPty) {
      for (const listener of this.dataListeners) listener({ id: entry.state.id, generation: entry.state.generation, data });
      return;
    }
    entry.pendingData += data;
    if (entry.pendingData.length >= DATA_BATCH_BYTES) {
      this.flushData(entry);
      return;
    }
    if (!entry.dataFlushTimer) {
      entry.dataFlushTimer = setTimeout(() => this.flushData(entry), DATA_BATCH_MS);
      entry.dataFlushTimer.unref?.();
    }
  }
  private pruneExitedEntries() {
    let exitedCount = 0;
    for (const e of this.entries.values()) if (e.state.state === "exited") exitedCount++;
    if (exitedCount <= MAX_EXITED_ENTRIES) return;
    for (const [id, e] of [...this.entries.entries()]) {
      if (exitedCount <= MAX_EXITED_ENTRIES) break;
      if (e.state.state !== "exited") continue;
      this.entries.delete(id);
      this.clearTimers(e);
      this.disposeListeners(e);
      try { e.screen?.dispose(); } catch { /* already disposed */ }
      e.screen = undefined;
      e.output.clear();
      e.exitedScreen = undefined;
      e.process = undefined;
      exitedCount--;
    }
  }
  private disposeListeners(entry: Entry) {
    for (const d of entry.disposables) try { d?.dispose(); } catch { /* already disposed */ }
    entry.disposables.length = 0;
  }
  private disposeWindowsWorker(pty: IPty | undefined) {
    if (pty && globalThis.process.platform === "win32") {
      const internal = pty as WindowsPty;
      try { internal._agent?._conoutSocketWorker?.dispose(); } catch { /* already disposed */ }
    }
  }
  private screenFromBuffer(screen: HeadlessTerminal, n: number): string {
    const buffer = screen.buffer.active;
    let last = buffer.length - 1;
    while (last >= 0 && !(buffer.getLine(last)?.translateToString(true) ?? "").trim()) last--;
    if (last < 0) return "";
    const first = Math.max(0, last - n + 1);
    const out: string[] = [];
    for (let i = first; i <= last; i++) out.push(buffer.getLine(i)?.translateToString(true) ?? "");
    return out.join("\n");
  }
  /** Read visible viewport rows and trailing `rows` non-blank screen lines in a single buffer pass. */
  private screenAndVisible(entry: Entry): { lines: string; visible: string } {
    const b = entry.screen?.buffer.active;
    if (!b) return { lines: "", visible: "" };
    const rows = entry.state.rows;
    const baseY = b.baseY;
    const visArr: string[] = new Array(rows);
    let lastNonBlankInVis = -1;
    for (let i = 0; i < rows; i++) {
      const s = b.getLine(baseY + i)?.translateToString(true) ?? "";
      visArr[i] = s;
      if (s.trim()) lastNonBlankInVis = i;
    }
    const visible = visArr.join("\n");
    if (lastNonBlankInVis >= 0) {
      const lastIdx = baseY + lastNonBlankInVis;
      const firstIdx = Math.max(0, lastIdx - rows + 1);
      if (firstIdx >= baseY) {
        return { lines: visArr.slice(firstIdx - baseY, lastNonBlankInVis + 1).join("\n"), visible };
      }
      const prefix: string[] = [];
      for (let i = firstIdx; i < baseY; i++) prefix.push(b.getLine(i)?.translateToString(true) ?? "");
      for (let i = 0; i <= lastNonBlankInVis; i++) prefix.push(visArr[i]);
      return { lines: prefix.join("\n"), visible };
    }
    let last = baseY - 1;
    while (last >= 0 && !(b.getLine(last)?.translateToString(true) ?? "").trim()) last--;
    if (last < 0) return { lines: "", visible };
    const first = Math.max(0, last - rows + 1);
    const out: string[] = [];
    for (let i = first; i <= last; i++) out.push(b.getLine(i)?.translateToString(true) ?? "");
    return { lines: out.join("\n"), visible };
  }
  private armRetireFallback(entry: Entry, delayMs = 10_000) {
    if (entry.retireTimer) return;
    entry.retireTimer = setTimeout(() => {
      entry.retireTimer = undefined;
      if (entry.state.state === "exited") return;
      const retired = this.retiring.delete(entry.state.generation) || !!entry.state.retired;
      const curPid = entry.process?.pid || entry.pid;
      if (curPid > 0) ownPids.delete(curPid);
      if (!retired && this.entries.get(entry.state.id) === entry) {
        this.flushData(entry);
        entry.state.state = "exited";
      }
      this.clearTimers(entry);
      this.disposeListeners(entry);
      if (entry.process && globalThis.process.platform === "win32") this.disposeWindowsWorker(entry.process);
      entry.process = undefined;
      if (entry.screen) {
        const screen = entry.screen;
        if (!retired) try { entry.exitedScreen = this.screenFromBuffer(screen, 500); } catch { /* screen unavailable */ }
        if (!retired && typeof screen.write === "function" && screen.write.length >= 2) {
          screen.write("", () => {
            if (entry.screen === screen && !entry.state.retired) {
              try { entry.exitedScreen = this.screenFromBuffer(screen, 500); } catch { /* screen unavailable */ }
            }
            try { screen.dispose(); } catch { /* already disposed */ }
            if (entry.screen === screen) entry.screen = undefined;
          });
        } else {
          try { screen.dispose(); } catch { /* already disposed */ }
          entry.screen = undefined;
        }
      }
      if (retired) entry.output.clear();
      else entry.output.trim(EXITED_REPLAY_LIMIT);
      entry.state.state = "exited";
      if (!retired && this.entries.get(entry.state.id) === entry) {
        this.entries.delete(entry.state.id);
        this.entries.set(entry.state.id, entry);
        this.pruneExitedEntries();
      }
      this.emitState(entry.state);
    }, delayMs);
    entry.retireTimer.unref?.();
  }
  private open(id: string, file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, provider?: AcpProvider): CardTerminalState & { pid: number } {
    const state: CardTerminalState = { id, generation: randomUUID(), state: "running", cols: 80, rows: OPEN_ROWS };
    const isRealPty = this.spawn === ptySpawn;
    const process = this.spawn(file, args, { cwd, env: colorEnv(env), name: "xterm-256color", cols: state.cols, rows: state.rows });
    const pid = process.pid;
    if (pid > 0) ownPids.add(pid); // the card's own session, never a found one
    let screen: HeadlessTerminal | undefined;
    try { screen = this.headless(state.cols, state.rows); } catch { screen = undefined; } // no screen for a parent; the terminal itself still works
    // Tests replace spawn with stand-ins whose pids are not theirs to end, so only node-pty's own processes get taskkill by default.
    const entry: Entry = {
      state, process, pid, provider, output: new OutputRing(), screen, started: Date.now(), isRealPty,
      pendingData: "",
      treeKill: this.treeKill ?? (isRealPty ? taskkillTree : undefined),
      disposables: [],
    };
    const prev = this.entries.get(id);
    if (prev) {
      this.clearTimers(prev);
      this.disposeListeners(prev);
      try { prev.screen?.dispose(); } catch { /* already disposed */ }
      prev.screen = undefined;
      prev.exitedScreen = undefined;
      prev.process = undefined;
      prev.output.clear();
    }
    this.entries.set(id, entry);
    entry.disposables.push(process.onData((data) => {
      if (this.entries.get(id) !== entry || state.state === "exited") return;
      if (entry.pid <= 0 && process.pid > 0) { entry.pid = process.pid; ownPids.add(process.pid); }
      if (!(this.isOwned ? this.isOwned() : this.allowed(id))) { this.end(entry); return; }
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
      this.flushData(entry);
      state.state = "exited"; state.exitCode = exitCode;
      this.clearTimers(entry);
      this.disposeListeners(entry);
      if (entry.screen) {
        const screen = entry.screen;
        if (!retired) try { entry.exitedScreen = this.screenFromBuffer(screen, 500); } catch { /* screen unavailable */ }
        if (!retired && typeof screen.write === "function" && screen.write.length >= 2) {
          screen.write("", () => {
            if (entry.screen === screen && !entry.state.retired) {
              try { entry.exitedScreen = this.screenFromBuffer(screen, 500); } catch { /* screen unavailable */ }
            }
            try { screen.dispose(); } catch { /* already disposed */ }
            if (entry.screen === screen) entry.screen = undefined;
          });
        } else {
          try { screen.dispose(); } catch { /* already disposed */ }
          entry.screen = undefined;
        }
      }
      if (retired) entry.output.clear();
      else entry.output.trim(EXITED_REPLAY_LIMIT);
      // Pinned node-pty beta leaves its Windows ConPTY worker alive on natural exit. Dispose
      // only that worker: calling kill() after exit can enumerate and signal a reused PID.
      this.disposeWindowsWorker(process);
      entry.process = undefined;
      if (!retired && this.entries.get(id) === entry) {
        // Move to LRU tail and evict oldest exited entries beyond MAX_EXITED_ENTRIES.
        this.entries.delete(id);
        this.entries.set(id, entry);
        this.pruneExitedEntries();
      }
      this.emitState(state);
    }));
    this.emitState(state);
    return { ...state, pid };
  }
  private autoAnswer(entry: Entry) {
    // Unattended cards (orchestrators, cards a run opened) have no 60 s limit.
    const unattended = this.isUnattended(entry.state.id);
    const now = Date.now();
    const elapsed = now - entry.started;
    const late = () => !unattended && Date.now() - entry.started >= AUTO_ANSWER_MS;
    if (!entry.screen || (!unattended && elapsed >= AUTO_ANSWER_MS)) return;
    if (entry.answerTimer) {
      // Avoid clearing and re-arming the settle timer on every burst chunk during steady streaming.
      if (entry.isRealPty && entry.answerTimerArmedAt !== undefined && now - entry.answerTimerArmedAt < AUTO_ANSWER_REARM_MIN_MS) return;
      clearTimeout(entry.answerTimer);
    }
    entry.answerTimerArmedAt = now;
    // Past the initial 60s startup window, throttle unattended re-checks to reduce churn during steady streaming output.
    const delayMs = unattended && elapsed >= AUTO_ANSWER_MS ? AUTO_ANSWER_LATE_SETTLE_MS : AUTO_ANSWER_SETTLE_MS;
    entry.answerTimer = setTimeout(() => {
      entry.answerTimer = undefined;
      if (this.entries.get(entry.state.id) !== entry || entry.state.state !== "running" || late()) return;
      if (!(this.isOwned ? this.isOwned() : this.allowed(entry.state.id))) return;
      const { lines, visible } = this.screenAndVisible(entry);
      const text = lines.replace(/\s+/g, " ");
      const lower = text.toLowerCase();
      const answered = (entry.answered ??= new Set());
      // Grok's trust cut off by a narrow terminal is matched on the visible rows (grokTrustWaiting), not the text; "y" trusts.
      const autoTrust = this.autoTrustFolder();
      const grokCut = grokTrustWaiting(visible);
      const rows: [string, boolean, string][] = [
        ...AUTO_ANSWERS
          .filter(([key]) => autoTrust || !FOLDER_TRUST_KEYS.has(key))
          .map(([key, needle, pattern, reply]): [string, boolean, string] => [key, lower.includes(needle) && pattern.test(text), reply]),
        ...(autoTrust ? [["grok-trust-cut", grokCut !== undefined, "y"] as [string, boolean, string]] : []),
      ];
      // An unattended card answers a dialog again once it has left the screen and come back.
      if (unattended) for (const [key, shown] of rows) if (answered.has(key) && !shown) answered.delete(key);
      let matched: string | undefined;
      for (const [key, shown, reply] of rows) {
        if (!shown) continue;
        matched = key;
        if (answered.has(key)) continue;
        answered.add(key);
        // A strict card gets only its profile's MCP servers (passed with --mcp-config, never asked about): Enter keeps the cursor's
        // "Continue without using this MCP server".
        const keys = key === "claude-mcp" && this.isStrict(entry.state.id) ? "\r" : reply;
        try { entry.process?.write(keys); } catch { /* ended */ }
        break;
      }
      // Grok's cut trust still on the visible rows 30 s after its "y" (the key did not take) becomes one Waiting event.
      this.watchWaiting(entry, matched === "grok-trust-cut" ? grokCut : matched ? undefined : this.waitingBlock(entry, lines, visible, grokCut));
    }, delayMs);
    entry.answerTimer.unref?.();
  }
  private watchWaiting(entry: Entry, block: string | undefined) {
    if (block === entry.waitBlock) return; // the same prompt: its 30 s run on
    if (entry.waitTimer) clearTimeout(entry.waitTimer);
    entry.waitTimer = undefined; entry.waitBlock = block;
    if (!block || entry.waited?.has(block)) return;
    entry.waitTimer = setTimeout(() => {
      entry.waitTimer = undefined;
      if (this.entries.get(entry.state.id) !== entry || entry.state.state !== "running" || entry.waitBlock !== block) return;
      if (!(this.isOwned ? this.isOwned() : this.allowed(entry.state.id))) return;
      const { lines, visible } = this.screenAndVisible(entry);
      const text = lines.replace(/\s+/g, " ");
      const lower = text.toLowerCase();
      const autoTrust = this.autoTrustFolder();
      if (this.waitingBlock(entry, lines, visible) !== block || AUTO_ANSWERS.some(([key, needle, pattern]) => (autoTrust || !FOLDER_TRUST_KEYS.has(key)) && lower.includes(needle) && pattern.test(text))) return;
      (entry.waited ??= new Set()).add(block);
      for (const listener of this.waitingListeners) listener({ id: entry.state.id, lines: block });
    }, WAITING_MS);
    entry.waitTimer.unref?.();
  }
  private waitingBlock(e: Entry, lines: string, visible: string, grokCut?: string): string | undefined {
    // agy's first-run picker has a label rather than a question. Report only its visible welcome screen.
    if (e.provider === "antigravity" && /^ *Welcome to Antigravity CLI! *\n(?: *\n)* *Choose your color scheme: *(?:$|[╭┌─])/m.test(visible)) return "Choose your color scheme:";
    return waitingPrompt(lines) ?? (grokCut !== undefined ? grokCut : grokTrustWaiting(visible));
  }
  private schedulePromptScan(entry: Entry, delayMs = PROMPT_STATE_SETTLE_MS) {
    if (!entry.screen || !this.promptStateListeners.size) return;
    if (entry.promptScanTimer) clearTimeout(entry.promptScanTimer);
    entry.promptScanTimer = setTimeout(() => {
      entry.promptScanTimer = undefined;
      if (this.entries.get(entry.state.id) !== entry || entry.state.state !== "running" || !entry.screen) return;
      if (!(this.isOwned ? this.isOwned() : this.allowed(entry.state.id))) return;
      const { lines, visible } = this.screenAndVisible(entry);
      const text = lines.replace(/\s+/g, " ");
      const lower = text.toLowerCase();
      const autoTrust = this.autoTrustFolder();
      const unattended = this.isUnattended(entry.state.id);
      const withinAutoWindow = unattended || Date.now() - entry.started < AUTO_ANSWER_MS;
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
  /** Input from the board's webview. user: false marks bytes xterm sent by itself (replies to the program's terminal queries). */
  input(id: string, generation: string, data: string, user = true) {
    const entry = this.running(id, generation);
    if (typeof data !== "string" || data.length > INPUT_LIMIT) throw new Error("Terminal input is too large.");
    entry.process!.write(data);
    if (entry.promptWaiting) this.schedulePromptScan(entry, 200);
    const enter = data.replace(/\u001b\[200~[\s\S]*?\u001b\[201~/g, "").includes("\r");
    if (user) for (const listener of this.inputListeners) listener({ id, enter });
  }
  /** Input from the board itself (a prompt, a follow-up) or a parent card (F89): never reported as the user's. */
  write(id: string, data: string, generation?: string) {
    this.check(id);
    const entry = this.entries.get(id);
    if (!entry || !entry.process || entry.state.state !== "running" || (generation !== undefined && entry.state.generation !== generation)) throw new Error("That terminal has ended or been replaced.");
    if (typeof data !== "string" || data.length > INPUT_LIMIT) throw new Error("Terminal input is too large.");
    entry.process.write(data);
    entry.writtenAt = Date.now();
  }
  /**
   * What the card's terminal shows, as plain text (F89, `board.js screen`): the last `lines` lines of the headless screen, scrollback
   * included, with trailing blank lines dropped. Undefined when the card has no terminal.
   */
  screen(id: string, lines = 60): { text: string; state: TerminalState; cols: number; rows: number } | undefined {
    this.check(id);
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    const n = Math.max(1, Math.min(500, Math.floor(lines)));
    let text: string;
    if (entry.screen) {
      text = this.screenFromBuffer(entry.screen, n);
    } else if (entry.exitedScreen !== undefined) {
      text = entry.exitedScreen ? entry.exitedScreen.split("\n").slice(-n).join("\n") : "";
    } else {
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
  /** M-02: idempotent awaited stop for a card's own PTY; resolves true once exited, false on timeout. */
  stopAndWait(id: string, timeoutMs = 5_000): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry || entry.state.state === "exited") return Promise.resolve(true);
    const gen = entry.state.generation;
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        sub.dispose();
        resolve(ok);
      };
      const sub = this.onState((s) => { if (s.id === id && s.generation === gen && s.state === "exited") done(true); });
      const timer = setTimeout(() => done(entry.state.state === "exited"), Math.max(0, timeoutMs));
      timer.unref?.();
      try { this.end(entry); } catch { /* fall through to state check */ }
      if (entry.state.state === "exited") done(true);
    });
  }
  /**
   * On Windows node-pty's kill() ends only the processes attached to the pseudo-console. Claude starts its tool shells with consoles of
   * their own, so a ping run by its PowerShell tool lived on after Stop (F89, 11 November 2026). The whole tree ends first, while the
   * root is still running so taskkill can find its children; kill() follows only if taskkill could not end it. After a natural exit
   * nothing is signalled (see open()). Linux keeps kill() (SIGHUP to the session leader).
   */
  private end(entry: Entry) {
    if (entry.state.state !== "running") return;
    entry.state.state = "stopping";
    if (entry.answerTimer) { clearTimeout(entry.answerTimer); entry.answerTimer = undefined; }
    if (entry.waitTimer) { clearTimeout(entry.waitTimer); entry.waitTimer = undefined; }
    const proc = entry.process;
    try {
      if (!proc) return;
      if (globalThis.process.platform === "win32" && windowsPtyExited(proc)) {
        // Native exit was recorded before socket close; allow tail output to drain to onExit,
        // but arm a fallback timer so the ConPTY worker and retiring state cannot leak if onExit never fires.
        this.armRetireFallback(entry, 5_000);
        return;
      }
      const livePid = proc.pid || entry.pid;
      if (globalThis.process.platform === "win32" && entry.treeKill && livePid > 0) {
        // Arm the retire fallback so has(id) and stopAndWait never stay stuck in "stopping" if ConPTY never fires onExit.
        this.armRetireFallback(entry, 5_000);
        let settled = false;
        entry.treeKill(livePid, (error) => {
          if (settled) return;
          settled = true;
          if (error && entry.state.state !== "exited" && !windowsPtyExited(proc)) try { proc.kill(); } catch { /* already gone */ }
        });
      } else {
        try { proc.kill(); } catch { /* already gone */ }
        if (globalThis.process.platform !== "win32" && entry.isRealPty && livePid > 0) {
          const pid = livePid;
          try { globalThis.process.kill(-pid, "SIGTERM"); } catch { /* process group may already be gone */ }
          entry.killEscalateTimer = setTimeout(() => {
            entry.killEscalateTimer = undefined;
            if (entry.state.state === "exited") return;
            try { globalThis.process.kill(-pid, "SIGKILL"); } catch {
              try { globalThis.process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
            }
          }, 3_000);
          entry.killEscalateTimer.unref?.();
        }
      }
    } finally { if (entry.state.state === "stopping") this.emitState(entry.state); }
  }
  /** Drop the visible terminal immediately. Its own exit callback releases the retiring process. */
  forget(id: string) {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    entry.pendingData = "";
    if (entry.dataFlushTimer) { clearTimeout(entry.dataFlushTimer); entry.dataFlushTimer = undefined; }
    if (entry.state.state !== "exited") {
      entry.state.retired = true;
      this.retiring.set(entry.state.generation, entry);
      this.armRetireFallback(entry);
    } else {
      this.clearTimers(entry);
      this.disposeListeners(entry);
      entry.process = undefined;
    }
    try { this.end(entry); }
    finally {
      if (entry.answerTimer) { clearTimeout(entry.answerTimer); entry.answerTimer = undefined; }
      if (entry.waitTimer) { clearTimeout(entry.waitTimer); entry.waitTimer = undefined; }
      try { entry.screen?.dispose(); } catch { /* already disposed */ }
      entry.screen = undefined;
      entry.exitedScreen = undefined;
      entry.output.clear();
    }
  }
  shutdown() { for (const entry of [...this.entries.values()]) try { this.end(entry); } catch { /* isolate per-entry errors */ } }
  dispose() {
    for (const id of [...this.entries.keys()]) try { this.forget(id); } catch { /* isolate per-entry errors */ }
    for (const entry of [...this.retiring.values()]) {
      this.clearTimers(entry);
      this.disposeListeners(entry);
      const curPid = entry.process?.pid || entry.pid;
      if (curPid > 0) ownPids.delete(curPid);
      if (entry.process && globalThis.process.platform === "win32") this.disposeWindowsWorker(entry.process);
      entry.process = undefined;
      try { entry.screen?.dispose(); } catch { /* already disposed */ }
      entry.screen = undefined;
      entry.exitedScreen = undefined;
      entry.output.clear();
    }
    this.retiring.clear();
    this.dataListeners.clear();
    this.stateListeners.clear();
    this.inputListeners.clear();
    this.waitingListeners.clear();
    this.promptStateListeners.clear();
  }
}
