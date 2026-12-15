import * as vscode from "vscode";
import * as crypto from "crypto";
import type { HelperOutput } from "./worker";
import { hostClock } from "./local-time";
import { copyText as toClipboard } from "./copy-text";
import { focusGuard } from "./focus-guard";
import { errMsg } from "./util";

/**
 * Refine draft, a card's Review and Plan first's planner (8 December 2026) each run in their own editor tab beside the board (the user, 4 November 2026).
 * Everything here lives in memory: nothing is written to disk.
 */
export type HelperKind = "refine" | "work" | "plan";
interface Segment { source: string; stream: "thinking" | "answer"; text: string }
export interface ResultView { text: string; notes: string[]; done?: { goal: string; conditions: { text: string; evidence: string; check: string; basis: string; note: string }[]; lines: string[]; where: string } }
interface Run {
  requestId: string; kind: HelperKind; title: string; target: string; detail: string; draft: string; answers: string; prompt?: string;
  startedAt: number; finishedAt?: number; status: "running" | "done" | "failed" | "cancelled"; stage?: string;
  log: { at: number; text: string }[]; logVersion: number; segments: Segment[]; result?: ResultView; model?: string; error?: string; cancel: () => void;
}
interface DisplayState { segments: Segment[]; latest: Map<string, Segment>; chunkCount: number; lastChunkLen: number }

const LOG_LIMIT = 300, LOG_LINE_LIMIT = 400, STREAM_LIMIT = 120_000, STREAM_POST_MS = 150, MAX_CLOSED_RUNS_PER_BOARD = 8;
const copyText = (text: string) => Buffer.from(text, "utf16le").toString("utf16le");
const diagnostic = (text: string, limit = LOG_LINE_LIMIT) => copyText(text.length > limit ? text.slice(0, limit - 1) + "…" : text);
const finishedCancel = () => {};

function foldDisplay(state: DisplayState, source: string, stream: Segment["stream"], text: string) {
  const prev = state.latest.get(source);
  if (prev?.stream === stream) prev.text += text;
  else { const seg = { source, stream, text }; state.segments.push(seg); state.latest.set(source, seg); }
}
function buildDisplay(chunks: Segment[]): DisplayState {
  const state: DisplayState = { segments: [], latest: new Map(), chunkCount: chunks.length, lastChunkLen: chunks.at(-1)?.text.length ?? 0 };
  for (const chunk of chunks) foldDisplay(state, chunk.source, chunk.stream, chunk.text);
  return state;
}

const LABEL: Record<HelperKind, [string, string]> = { refine: ["Refine draft", "Refine"], work: ["Review work", "Review"], plan: ["Plan first", "Plan"] };
export function helperTitle(kind: HelperKind, taskTitle?: string) {
  if (!taskTitle) return LABEL[kind][0];
  return `${LABEL[kind][1]}: ${taskTitle.length > 40 ? `${taskTitle.slice(0, 40)}…` : taskTitle}`;
}

export class HelperTabs implements vscode.Disposable {
  static readonly viewType = "entomatical.helperTab";
  private panels = new Map<string, vscode.WebviewPanel>();
  private runs = new Map<string, Run & { boardKey?: number | null }>();
  private byRequest = new Map<string, string>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private shown = new Map<string, number[]>();
  private shownLog = new Map<string, number>();
  private display = new Map<string, DisplayState>();
  constructor(private readonly extensionUri: vscode.Uri, private readonly beforeShowReadOnly?: () => void) {}

  start(key: string, run: Omit<Run, "startedAt" | "status" | "log" | "logVersion" | "segments">, boardKey?: number) {
    const prev = this.runs.get(key);
    if (prev) { this.retire(key, prev); if (prev.status === "running") prev.cancel(); }
    const entry = { ...run, boardKey, startedAt: Date.now(), status: "running" as const, log: [], logVersion: 0, segments: [] };
    this.runs.set(key, entry); this.byRequest.set(run.requestId, key);
    this.open(key, false);
    return this.progress(key, new WeakRef<Run>(entry));
  }

  private progress(key: string, ref: WeakRef<Run>) {
    let streamChars = 0;
    const live = () => { const e = this.runs.get(key); return e?.status === "running" && e === ref.deref() ? e : undefined; };
    const log = (entry: Run, text: string) => {
      const line = diagnostic(text);
      entry.log.push({ at: Date.now(), text: line });
      if (entry.log.length > LOG_LIMIT) entry.log.shift();
      entry.logVersion++;
      return line;
    };
    const append = (source: string, text: string, stream?: Segment["stream"]) => {
      const entry = live();
      if (!entry) return;
      if (!stream) { log(entry, source ? `${source}: ${text.slice(0, LOG_LINE_LIMIT)}` : text); this.post(key, true); return; }
      if (!text) return;
      text = copyText(text.slice(-STREAM_LIMIT));
      const chunks = entry.segments, last = chunks.at(-1);
      if (last?.source === source && last.stream === stream) last.text += text;
      else chunks.push({ source, stream, text });
      streamChars += text.length;
      if (streamChars > STREAM_LIMIT) {
        let excess = streamChars - STREAM_LIMIT, count = 0;
        while (excess >= chunks[count].text.length) { excess -= chunks[count].text.length; count++; }
        if (count) chunks.splice(0, count);
        if (excess) chunks[0].text = copyText(chunks[0].text.slice(excess));
        streamChars = STREAM_LIMIT;
        this.dropViewCache(key);
      }
      this.post(key, true);
    };
    const output = (label = ""): HelperOutput => { const s = diagnostic(label); return (text, stream) => append(s, text, stream); };
    const end = (fields: Partial<Run>) => {
      const entry = live();
      if (!entry) return;
      Object.assign(entry, fields, { finishedAt: Date.now(), cancel: finishedCancel });
      this.post(key);
      this.retireIfUnowned(key, entry);
    };
    return {
      output,
      prompt: (text: string) => { const e = live(); if (e) { e.prompt = text; this.post(key); } },
      line: output(),
      stage: (text: string) => { const e = live(); if (e) { e.stage = log(e, text); this.post(key); } },
      finish: (result: ResultView, model?: string) => end({ status: "done", result, model: model && diagnostic(model) }),
      fail: (error: string, cancelled: boolean) => end({ status: cancelled ? "cancelled" : "failed", error: diagnostic(error, 4_000) }),
    };
  }

  show(requestId: string) { const key = this.byRequest.get(requestId); if (key) this.open(key, true); }

  releaseBoard(boardKey: number) {
    for (const [key, run] of this.runs) {
      if (run.boardKey !== boardKey) continue;
      run.boardKey = null;
      this.retireIfUnowned(key, run);
    }
  }

  private clearPost(key: string) { clearTimeout(this.timers.get(key)); this.timers.delete(key); }
  private dropViewCache(key: string) { this.shown.delete(key); this.display.delete(key); }

  private retireIfUnowned(key: string, run: Run & { boardKey?: number | null }) {
    if (this.panels.has(key)) return;
    if (run.boardKey === null || ((run.boardKey === undefined || run.kind === "work") && run.status !== "running")) {
      this.retire(key, run);
      return;
    }
    if (run.status !== "running" && typeof run.boardKey === "number") {
      this.runs.delete(key);
      this.runs.set(key, run);
      const closed = [...this.runs].filter(([k, r]) => r.boardKey === run.boardKey && r.status !== "running" && !this.panels.has(k));
      for (let i = 0; i < closed.length - MAX_CLOSED_RUNS_PER_BOARD; i++) this.retire(closed[i][0], closed[i][1]);
    }
  }

  dispose() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    const panels = [...this.panels.values()];
    this.panels.clear(); this.runs.clear(); this.byRequest.clear();
    this.shown.clear(); this.shownLog.clear(); this.display.clear();
    for (const panel of panels) try { panel.dispose(); } catch { /* already disposed */ }
  }

  private retire(key: string, run: Run) {
    this.runs.delete(key);
    if (this.byRequest.get(run.requestId) === key) this.byRequest.delete(run.requestId);
    this.clearPost(key);
    this.dropViewCache(key);
    this.shownLog.delete(key);
  }

  private open(key: string, reveal: boolean) {
    const run = this.runs.get(key)!;
    let panel = this.panels.get(key);
    if (panel) {
      panel.title = run.title;
      if (reveal || (!panel.visible && !focusGuard?.isProtected?.())) panel.reveal(undefined, !reveal);
      this.post(key);
      return;
    }
    const media = vscode.Uri.joinPath(this.extensionUri, "media");
    panel = vscode.window.createWebviewPanel(HelperTabs.viewType, run.title, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, localResourceRoots: [media] });
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, "media", "icon.svg");
    const nonce = crypto.randomBytes(16).toString("hex");
    const uri = (f: string) => panel!.webview.asWebviewUri(vscode.Uri.joinPath(media, f));
    panel.webview.html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${panel.webview.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${uri("board.css")}"></head>
<body class="helper-tab"><script nonce="${nonce}" src="${uri("usage.js")}"></script><script nonce="${nonce}" src="${uri("copy-select.js")}"></script><script nonce="${nonce}" src="${uri("helper-tab.js")}"></script></body></html>`;
    panel.webview.onDidReceiveMessage((m) => {
      if (m?.type === "copyText") return toClipboard(m.text);
      if (this.panels.get(key) !== panel) return;
      const current = this.runs.get(key);
      if (m?.type === "ready") { this.post(key); return; }
      if (!current || m?.requestId !== current.requestId) return;
      if (m.type === "cancel" && current.status === "running") current.cancel();
      // The whole text in an editor tab, for reading, copying or printing at any length (the user, 4 November 2026).
      if (m.type === "open" && (m.what === "sent" || m.what === "result")) {
        const content = m.what === "sent" ? sentText(current) : current.result ? [current.result.text, ...current.result.notes].join("\n\n") : undefined;
        if (content) {
          this.beforeShowReadOnly?.();
          void Promise.resolve(
            (require("./readonly-docs") as typeof import("./readonly-docs"))
              .showReadOnly(`${current.title} · ${m.what === "sent" ? "what was sent" : "result"}.md`, content),
          ).catch((e) => vscode.window.showErrorMessage(`Entomatical: ${errMsg(e)}`));
        }
      }
    });
    panel.onDidDispose(() => {
      if (this.panels.get(key) !== panel) return;
      this.panels.delete(key);
      this.clearPost(key);
      this.dropViewCache(key);
      this.shownLog.delete(key);
      const current = this.runs.get(key);
      if (current) this.retireIfUnowned(key, current);
    });
    this.panels.set(key, panel);
  }

  private post(key: string, batched = false) {
    if (!this.panels.has(key)) return;
    if (batched) {
      if (!this.timers.has(key)) this.timers.set(key, setTimeout(() => { this.timers.delete(key); this.send(key, true); }, STREAM_POST_MS));
      return;
    }
    this.clearPost(key);
    this.send(key, false);
  }

  private syncDisplay(key: string, run: Run): Segment[] {
    const chunks = run.segments;
    let state = this.display.get(key);
    if (!state) { state = buildDisplay(chunks); this.display.set(key, state); return state.segments; }
    if (state.chunkCount > 0 && state.chunkCount <= chunks.length) {
      const prev = chunks[state.chunkCount - 1];
      if (prev.text.length > state.lastChunkLen) foldDisplay(state, prev.source, prev.stream, prev.text.slice(state.lastChunkLen));
    }
    for (let i = state.chunkCount; i < chunks.length; i++) foldDisplay(state, chunks[i].source, chunks[i].stream, chunks[i].text);
    state.chunkCount = chunks.length;
    state.lastChunkLen = chunks.at(-1)?.text.length ?? 0;
    return state.segments;
  }

  private send(key: string, partial: boolean) {
    const run = this.runs.get(key), panel = this.panels.get(key);
    if (!run || !panel) return;
    const had = this.shown.get(key), segments = this.syncDisplay(key, run);
    this.shown.set(key, segments.map((s) => s.text.length));
    const logChanged = this.shownLog.get(key) !== run.logVersion;
    this.shownLog.set(key, run.logVersion);
    if (partial) {
      const head = { requestId: run.requestId, status: run.status, stage: run.stage, ...(logChanged ? { log: run.log } : {}) };
      if (had) {
        const append = segments.flatMap((s, i) => (s.text.length === had[i] ? [] : [{ i, source: s.source, stream: s.stream, text: s.text.slice(had[i] ?? 0) }]));
        void panel.webview.postMessage({ partial: true, run: head, append });
      } else void panel.webview.postMessage({ partial: true, run: { ...head, segments } });
      return;
    }
    const { cancel, boardKey, logVersion, ...shown } = run;
    void panel.webview.postMessage({ run: { ...shown, segments, sent: sentText(run) }, ...hostClock() });
  }
}

const sentText = (run: Run) => run.prompt || [run.draft, run.answers ? `\nCLARIFICATION ANSWERS:\n${run.answers}` : ""].join("");

export function usageNote(usage: any): string | undefined {
  const u = usage?.usage ?? usage;
  if (!u || typeof u !== "object") return undefined;
  const n = (k: string) => (typeof u[k] === "number" ? u[k] : 0);
  const total = n("input_tokens") + n("cache_read_input_tokens") + n("cache_creation_input_tokens") + n("output_tokens");
  if (!total) return undefined;
  const cost = typeof usage?.totalCostUsd === "number" ? `, CLI estimate $${usage.totalCostUsd.toFixed(2)}` : "";
  return `Used ${total.toLocaleString("en")} tokens (${n("output_tokens").toLocaleString("en")} written${cost}).`;
}

export function refineView(value: any): ResultView {
  const apply = "The result is also on the board under the new-task box: apply it, or answer the questions, there.";
  if (value.kind === "unchanged") return { text: "Your draft is already clear.", notes: [apply] };
  if (value.kind === "questions") return { text: value.questions.map((q: any) => [q.question, `Why: ${q.reason}`, q.suggested ? `Suggested answer: ${q.suggested}` : ""].filter(Boolean).join("\n")).join("\n\n"), notes: [apply] };
  return { text: value.revision, notes: [...(value.assumptions || []).map((a: string) => `Assumption: ${a}`), apply] };
}
