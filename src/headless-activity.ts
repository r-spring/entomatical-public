import * as vscode from "vscode";
import type { Board, Task } from "./board";

const SCHEME = "entomatical-activity";
const BOARD_REFRESH_COOLDOWN_MS = 250;

/** A read-only view of a headless card; opening or closing it never touches its process. */
export class HeadlessActivity implements vscode.Disposable, vscode.TextDocumentContentProvider {
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;
  private readonly registration: vscode.Disposable;
  private readonly boardChange: vscode.Disposable;
  private readonly visibleChange?: vscode.Disposable;
  private readonly closeDoc?: vscode.Disposable;
  private timer?: NodeJS.Timeout;
  private boardCooldown?: ReturnType<typeof setTimeout>;
  private boardPending = false;
  private readonly contents = new Map<string, string>();
  private readonly stamps = new Map<string, string>();
  private readonly fresh = new Set<string>();
  private readonly lazyTimer: boolean;

  constructor(private readonly board: Board) {
    this.registration = vscode.workspace.registerTextDocumentContentProvider(SCHEME, this);
    this.boardChange = board.onChange(() => this.onBoardChange());
    this.visibleChange = vscode.window?.onDidChangeVisibleTextEditors?.(() => this.refresh());
    this.closeDoc = vscode.workspace?.onDidCloseTextDocument?.((doc) => {
      if (doc.uri?.scheme !== SCHEME) return;
      this.contents.delete(doc.uri.path);
      this.stamps.delete(doc.uri.path);
      this.fresh.delete(doc.uri.path);
      this.syncTimer(this.activeDocs().refreshUris.some((u) => u.path !== doc.uri.path));
    });
    // Start the 3s poller lazily in VS Code when an activity document is visible; keep eager timer for minimal test doubles without visibleTextEditors.
    this.lazyTimer = Array.isArray(vscode.window?.visibleTextEditors);
    if (!this.lazyTimer) this.startTimer();
    else this.syncTimer(this.activeDocs().refreshUris.length > 0);
  }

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
        if (this.boardPending) {
          this.boardPending = false;
          this.refresh();
        }
      }, BOARD_REFRESH_COOLDOWN_MS);
      this.boardCooldown.unref?.();
    } else {
      this.boardPending = true;
    }
  }

  private activeDocs(): { refreshUris: vscode.Uri[]; keepPaths: Set<string> } {
    const refreshByPath = new Map<string, vscode.Uri>();
    const keepPaths = new Set<string>();
    const visible = vscode.window?.visibleTextEditors;
    if (Array.isArray(visible)) {
      for (const editor of visible) {
        const uri = editor.document?.uri;
        if (uri?.scheme === SCHEME) {
          refreshByPath.set(uri.path, uri);
          keepPaths.add(uri.path);
        }
      }
      for (const group of vscode.window?.tabGroups?.all ?? []) {
        for (const tab of group.tabs ?? []) {
          const input = tab.input as { uri?: vscode.Uri; original?: vscode.Uri; modified?: vscode.Uri } | undefined;
          for (const uri of [input?.uri, input?.original, input?.modified]) {
            if (uri?.scheme === SCHEME) keepPaths.add(uri.path);
          }
        }
      }
      return { refreshUris: [...refreshByPath.values()], keepPaths };
    }
    // Fallback for minimal test doubles without visibleTextEditors/tabGroups.
    for (const doc of vscode.workspace?.textDocuments ?? []) {
      if (doc.uri?.scheme !== SCHEME) continue;
      refreshByPath.set(doc.uri.path, doc.uri);
      keepPaths.add(doc.uri.path);
    }
    return { refreshUris: [...refreshByPath.values()], keepPaths };
  }

  private stampFor(uri: vscode.Uri): string | undefined {
    const fn = (this.board as unknown as { cardActivityStamp?: (id: string) => string }).cardActivityStamp;
    if (typeof fn !== "function") return undefined;
    return fn.call(this.board, uri.path.slice(1).replace(/\.md$/, ""));
  }

  private refresh() {
    const { refreshUris, keepPaths } = this.activeDocs();
    this.syncTimer(refreshUris.length > 0);
    for (const uri of refreshUris) {
      const stamp = this.stampFor(uri);
      if (stamp !== undefined && this.stamps.get(uri.path) === stamp && this.contents.has(uri.path)) continue;
      const next = this.render(uri);
      if (stamp !== undefined) this.stamps.set(uri.path, stamp);
      if (this.contents.get(uri.path) !== next) {
        this.contents.set(uri.path, next);
        this.fresh.add(uri.path);
        this.changed.fire(uri);
      }
    }
    for (const key of this.contents.keys()) {
      if (!keepPaths.has(key)) {
        this.contents.delete(key);
        this.stamps.delete(key);
        this.fresh.delete(key);
      }
    }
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
    const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${task.id}.md` });
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc, { preview: true });
  }

  dispose() {
    if (this.timer) { clearInterval(this.timer); this.timer = undefined; }
    if (this.boardCooldown) { clearTimeout(this.boardCooldown); this.boardCooldown = undefined; }
    this.boardPending = false;
    this.visibleChange?.dispose();
    this.closeDoc?.dispose();
    this.boardChange.dispose();
    this.registration.dispose();
    this.changed.dispose();
    this.contents.clear();
    this.stamps.clear();
    this.fresh.clear();
  }
}
