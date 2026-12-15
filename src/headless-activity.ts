import * as vscode from "vscode";
import type { Board, Task } from "./board";

const SCHEME = "entomatical-activity";
const BOARD_REFRESH_COOLDOWN_MS = 250;

/** Read-only view of a headless card; opening or closing never touches its process. */
export class HeadlessActivity implements vscode.Disposable, vscode.TextDocumentContentProvider {
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;
  private readonly subs: vscode.Disposable[] = [];
  private timer?: NodeJS.Timeout;
  private boardCooldown?: ReturnType<typeof setTimeout>;
  private boardPending = false;
  private readonly contents = new Map<string, string>();
  private readonly stamps = new Map<string, string>();
  private readonly fresh = new Set<string>();
  private readonly lazyTimer: boolean;

  constructor(private readonly board: Board) {
    this.subs.push(
      vscode.workspace.registerTextDocumentContentProvider(SCHEME, this),
      board.onChange(() => this.onBoardChange()),
      ...(vscode.window?.onDidChangeVisibleTextEditors ? [vscode.window.onDidChangeVisibleTextEditors(() => this.refresh())] : []),
      ...(vscode.workspace?.onDidCloseTextDocument ? [vscode.workspace.onDidCloseTextDocument((doc) => {
        if (doc.uri?.scheme !== SCHEME) return;
        this.drop(doc.uri.path);
        this.syncTimer(this.activeDocs().refreshUris.some((u) => u.path !== doc.uri.path));
      })] : []),
    );
    this.lazyTimer = Array.isArray(vscode.window?.visibleTextEditors);
    if (!this.lazyTimer) this.startTimer();
    else this.syncTimer(this.activeDocs().refreshUris.length > 0);
  }

  private drop(p: string) { this.contents.delete(p); this.stamps.delete(p); this.fresh.delete(p); }
  private startTimer() {
    if (this.timer) return;
    this.timer = setInterval(() => this.refresh(), 3000);
    this.timer.unref?.();
  }
  private syncTimer(hasVisible: boolean) {
    if (!this.lazyTimer) return;
    if (hasVisible) this.startTimer();
    else if (this.timer) { clearInterval(this.timer); this.timer = undefined; }
  }

  private onBoardChange() {
    if (!this.boardCooldown) {
      this.refresh();
      this.boardCooldown = setTimeout(() => {
        this.boardCooldown = undefined;
        if (this.boardPending) { this.boardPending = false; this.refresh(); }
      }, BOARD_REFRESH_COOLDOWN_MS);
      this.boardCooldown.unref?.();
    } else this.boardPending = true;
  }

  private activeDocs(): { refreshUris: vscode.Uri[]; keepPaths: Set<string> } {
    const refreshByPath = new Map<string, vscode.Uri>(), keepPaths = new Set<string>();
    const visible = vscode.window?.visibleTextEditors;
    if (Array.isArray(visible)) {
      for (const ed of visible) if (ed.document?.uri?.scheme === SCHEME) { refreshByPath.set(ed.document.uri.path, ed.document.uri); keepPaths.add(ed.document.uri.path); }
      for (const group of vscode.window?.tabGroups?.all ?? []) {
        for (const tab of group.tabs ?? []) {
          const inp = tab.input as { uri?: vscode.Uri; original?: vscode.Uri; modified?: vscode.Uri } | undefined;
          for (const uri of [inp?.uri, inp?.original, inp?.modified]) if (uri?.scheme === SCHEME) keepPaths.add(uri.path);
        }
      }
    } else {
      for (const doc of vscode.workspace?.textDocuments ?? []) {
        if (doc.uri?.scheme === SCHEME) { refreshByPath.set(doc.uri.path, doc.uri); keepPaths.add(doc.uri.path); }
      }
    }
    return { refreshUris: [...refreshByPath.values()], keepPaths };
  }

  private stampFor(uri: vscode.Uri): string | undefined {
    const fn = (this.board as unknown as { cardActivityStamp?: (id: string) => string }).cardActivityStamp;
    return typeof fn === "function" ? fn.call(this.board, uri.path.slice(1).replace(/\.md$/, "")) : undefined;
  }

  private refresh() {
    const { refreshUris, keepPaths } = this.activeDocs();
    this.syncTimer(refreshUris.length > 0);
    for (const uri of refreshUris) {
      const stamp = this.stampFor(uri);
      if (stamp !== undefined && this.stamps.get(uri.path) === stamp && this.contents.has(uri.path)) continue;
      const next = this.render(uri);
      if (stamp !== undefined) this.stamps.set(uri.path, stamp);
      if (this.contents.get(uri.path) !== next) { this.contents.set(uri.path, next); this.fresh.add(uri.path); this.changed.fire(uri); }
    }
    for (const key of this.contents.keys()) if (!keepPaths.has(key)) this.drop(key);
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    if (this.fresh.delete(uri.path)) {
      const cached = this.contents.get(uri.path);
      if (cached !== undefined) return cached;
    }
    const content = this.render(uri);
    this.contents.set(uri.path, content);
    const stamp = this.stampFor(uri);
    if (stamp !== undefined) this.stamps.set(uri.path, stamp);
    return content;
  }

  private render(uri: vscode.Uri): string {
    const id = uri.path.slice(1).replace(/\.md$/, ""), task = this.board.get(id);
    if (!task) return `# Card ${id}\n\nThis card is no longer on the board.\n`;
    const activity = this.board.doingOf(task)?.text;
    const timeline = this.board.timelineOf(task).map((item) => `- ${item.text}`).join("\n");
    const exchanges = this.board.prompts(task, Infinity).map((p, i) =>
      `## Prompt ${i + 1}\n\n${p.text}\n\n### ${p.replyStatus === "partial" ? "Partial reply (turn not completed)" : "Reply"}\n\n${p.reply ?? "(no reply yet)"}`).join("\n\n");
    return `# ${task.title} (${task.id})\n\nRead-only headless activity; this is not an interactive terminal or a complete tool log.\n\n`
      + `Card status: ${task.status}${task.interrupted ? " (interrupted)" : ""}${task.takenOver ? " (taken over)" : ""}\n\n`
      + `## Current activity\n\n${activity ?? "No current activity reported."}\n\n`
      + `## Recent timeline\n\n${timeline || "No activity reported yet."}\n\n${exchanges}\n`;
  }

  async open(task: Task) {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.from({ scheme: SCHEME, path: `/${task.id}.md` }));
    await vscode.window.showTextDocument(doc, { preview: true });
  }

  dispose() {
    if (this.timer) { clearInterval(this.timer); this.timer = undefined; }
    if (this.boardCooldown) { clearTimeout(this.boardCooldown); this.boardCooldown = undefined; }
    this.boardPending = false;
    for (const s of this.subs.splice(0)) s.dispose();
    this.changed.dispose();
    this.contents.clear();
    this.stamps.clear();
    this.fresh.clear();
  }
}
