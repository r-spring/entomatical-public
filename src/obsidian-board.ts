/** VS Code controls and card hooks for the local Obsidian context store. */
import * as path from "node:path";
import * as vscode from "vscode";
import { appendResult, createNote, listNotes, noteContext } from "./obsidian";
import type { Board, Task } from "./board";

interface ObsidianSnapshot { folder: string; notes: string[]; truncated?: boolean; error?: string }
const REFRESH_MS = 5 * 60_000;
let snapshot: ObsidianSnapshot | undefined;
let changed: () => void = () => undefined;
let refreshId = 0;
let lastRefreshAt = 0;
let hasBoard = false;
/** These settings are resource-scoped: read them for the board's folder (without one VS Code logs a warning on every read). */
export const settingsFor = () => vscode.workspace.getConfiguration("entomatical", vscode.workspace.workspaceFolders?.[0]?.uri);
const folder = () => settingsFor().get<string>("obsidian.folder", "").trim();
export const contextSource = () => settingsFor().get<string>("contextSource", "asana");
/** Windows paths differ only in case (`c:\` from a setting, `C:\` from realpath) and still name one folder. */
const samePath = (a: string, b: string) => process.platform === "win32" ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
const sameObsidianLink = (a: Task["obsidian"], b: Task["obsidian"]) => (!a && !b) || (!!a && !!b && a.note === b.note && samePath(a.folder, b.folder));
function cardWithLink(board: Board, task: Task, link: Task["obsidian"]): Task | undefined {
  const current = typeof board.get === "function" ? board.get(task.id) : task;
  return current && current.createdAt === task.createdAt && sameObsidianLink(current.obsidian, link) ? current : undefined;
}
export const obsidianSnapshot = () => {
  const current = folder();
  return snapshot && current && snapshot.folder === current ? snapshot : undefined;
};

export async function refreshObsidian(): Promise<void> {
  const current = folder(), id = ++refreshId;
  lastRefreshAt = Date.now();
  if (!current) { snapshot = undefined; changed(); return; }
  try {
    const listed = await listNotes(current);
    if (id !== refreshId || current !== folder()) return;
    snapshot = { folder: current, ...listed };
  } catch (e) {
    if (id !== refreshId || current !== folder()) return;
    snapshot = { folder: current, notes: [], error: e instanceof Error ? e.message : String(e) };
  }
  changed();
}

export function refreshObsidianIfStale(): void {
  if (!hasBoard || contextSource() !== "obsidian" || !folder()) return;
  if (!lastRefreshAt || Date.now() - lastRefreshAt >= REFRESH_MS) void refreshObsidian();
}

export function registerObsidian(context: vscode.ExtensionContext, board: Board | undefined, onChange: () => void, isVisible: () => boolean = () => true) {
  changed = onChange;
  hasBoard = !!board;
  lastRefreshAt = 0;
  const report = (p: Promise<unknown>) => p.catch((e) => vscode.window.showErrorMessage(`Entomatical: ${e instanceof Error ? e.message : String(e)}`));
  let timer: ReturnType<typeof setInterval> | undefined;
  if (board) {
    timer = setInterval(() => { if (isVisible() && contextSource() === "obsidian") void refreshObsidian(); }, REFRESH_MS);
    timer.unref?.();
  }
  context.subscriptions.push({ dispose: () => { if (timer !== undefined) clearInterval(timer); changed = () => undefined; snapshot = undefined; lastRefreshAt = 0; hasBoard = false; refreshId++; } },
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!board) return;
      if (e.affectsConfiguration("entomatical.obsidian")) {
        if (contextSource() === "obsidian") void refreshObsidian();
        else { refreshId++; snapshot = undefined; changed(); }
      } else if (e.affectsConfiguration("entomatical.contextSource")) {
        if (contextSource() === "obsidian") void refreshObsidian();
        else changed();
      }
    }),
    vscode.commands.registerCommand("entomatical.contextSource", () => report(chooseSource())),
    vscode.commands.registerCommand("entomatical.obsidianFolder", () => report(chooseFolder())),
    vscode.commands.registerCommand("entomatical.obsidianRefresh", () => report(refreshObsidian())));
  if (board) {
    const before = board.beforeStart;
    board.beforeStart = async (task) => {
      board.noteStartContext.delete(task.id);
      await before(task);
      const live = typeof board.get === "function" ? board.get(task.id) : task;
      const link = live && live.createdAt === task.createdAt ? live.obsidian : undefined;
      if (!link) return;
      try {
        const text = await noteContext(link);
        if (cardWithLink(board, task, link)) board.noteStartContext.set(task.id, text);
      }
      catch (e) { void vscode.window.showWarningMessage(`Entomatical: "${task.title}" starts without its Obsidian note. ${e instanceof Error ? e.message : String(e)}`); }
    };
    if (isVisible() && contextSource() === "obsidian") void refreshObsidian();
  }
}

async function chooseSource() {
  const pick = await vscode.window.showQuickPick([
    { label: "Asana project", description: "Link cards to Asana tasks", source: "asana" },
    { label: "Obsidian vault or folder", description: "Send note text to the session; append its result on Finish or Merge", source: "obsidian" },
    { label: "GitHub issues", description: "Link cards to open GitHub issues in this repository", source: "github" },
    { label: "No context source", description: "Keep existing card links, but hide the new-card selector", source: "none" },
  ], { title: "Entomatical: Choose context source" });
  if (!pick) return;
  if (pick.source === "asana") await vscode.commands.executeCommand("entomatical.asanaProject");
  else if (pick.source === "obsidian") await chooseFolder();
  else if (pick.source === "github") await settingsFor().update("contextSource", "github", vscode.ConfigurationTarget.Workspace);
  else await settingsFor().update("contextSource", "none", vscode.ConfigurationTarget.Workspace);
}

async function chooseFolder() {
  const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
    title: "Choose an Obsidian vault or folder", openLabel: "Use folder" });
  if (!picked?.[0]) return;
  const settings = settingsFor();
  await settings.update("obsidian.folder", picked[0].fsPath, vscode.ConfigurationTarget.Workspace);
  await settings.update("contextSource", "obsidian", vscode.ConfigurationTarget.Workspace);
  await refreshObsidian();
}

/** A new card's choice, or the same choice from More on an existing card. */
export async function linkObsidian(board: Board, task: Task, choice: string, expectedFolder?: string, expectedId?: number): Promise<void> {
  if (!choice) return;
  board.mustOwn();
  const previous = task.obsidian;
  const current = expectedFolder ?? folder();
  if (!current || current !== folder() || (expectedId !== undefined && expectedId !== refreshId)) {
    throw new Error("That Obsidian note list expired. Refresh and pick again.");
  }
  if (choice === "new") {
    // Store the folder as the setting names it, as an existing note's link does; createNote returns its realpath.
    const link = { folder: current, note: (await createNote(current, task.title, task.prompt)).note };
    if (current !== folder() || (expectedId !== undefined && expectedId !== refreshId)) {
      throw new Error(`The new note "${link.note}" was created, but the Obsidian folder changed before it could be linked.`);
    }
    const live = cardWithLink(board, task, previous);
    if (!live) throw new Error("The card changed before the Obsidian link could be saved.");
    try { board.update(live, { obsidian: link }); }
    catch (e) { throw new Error(`The new note "${link.note}" was created but could not be linked. ${e instanceof Error ? e.message : String(e)}`); }
    void refreshObsidian();
    return;
  }
  const snap = obsidianSnapshot();
  if (!snap || snap.folder !== current || !snap.notes.includes(choice)) throw new Error("That Obsidian note is not in the current folder list. Refresh and pick again.");
  // Re-check the file, including its resolved location, before saving its link.
  await noteContext({ folder: current, note: choice });
  board.mustOwn();
  if (current !== folder() || (expectedId !== undefined && expectedId !== refreshId)) {
    throw new Error("The Obsidian folder changed before the link could be saved. Refresh and pick again.");
  }
  const live = cardWithLink(board, task, previous);
  if (!live) throw new Error("The card changed before the Obsidian link could be saved.");
  board.update(live, { obsidian: { folder: current, note: choice } });
}

export async function pickObsidianLink(board: Board, task: Task): Promise<void> {
  board.mustOwn();
  const linked = task.obsidian;
  await refreshObsidian();
  const shownFolder = folder();
  const shownId = refreshId;
  const shown = obsidianSnapshot();
  const afterRefresh = cardWithLink(board, task, linked);
  if (!afterRefresh) throw new Error("The card's Obsidian link changed. Open Obsidian note again.");
  task = afterRefresh;
  if (shown?.error && !task.obsidian) throw new Error(shown.error);
  const items = [
    ...(shownFolder && !shown?.error ? [{ label: "$(add) New Obsidian note from this card", note: "new" }] : []),
    ...(task.obsidian ? [{ label: "$(close) Unlink", description: task.obsidian.note, note: "unlink" }] : []),
    ...(shown?.notes ?? []).map((note) => ({ label: note, description: note === task.obsidian?.note && samePath(shownFolder, task.obsidian.folder) ? "linked" : "", note })),
  ];
  if (!items.length) throw new Error("No Obsidian folder is set. Run Entomatical: Choose Obsidian Folder.");
  const pick = await vscode.window.showQuickPick(items, { title: `Obsidian note for "${task.title}"`, placeHolder: shown?.truncated ? "Only the first 500 notes are listed; choose a smaller folder" : shown?.folder });
  if (!pick) return;
  board.mustOwn();
  if (refreshId !== shownId || folder() !== shownFolder) throw new Error("The Obsidian selection expired. Refresh and pick again.");
  const current = cardWithLink(board, task, linked);
  if (!current) throw new Error("The card's Obsidian link changed. Open Obsidian note again.");
  if (pick.note === "unlink") {
    board.update(current, { obsidian: undefined });
    board.noteStartContext.delete(current.id);
    return;
  }
  await linkObsidian(board, current, pick.note, shownFolder, shownId);
  const updated = (typeof board.get === "function" ? board.get(current.id) : current) ?? current;
  if (updated.sessionId) void vscode.window.showInformationMessage(`Entomatical: linked to "${updated.obsidian?.note}". This session already started, so its context was not sent; Finish still appends the result.`);
}

/** After Finish or Merge: warn on failure but do not undo the completed task. */
export async function appendOnFinish(task: Task, branch: string | undefined, reply: string | undefined): Promise<void> {
  if (!task.obsidian) return;
  try { await appendResult(task.obsidian, task.title, task.id, branch, reply); }
  catch (e) { void vscode.window.showWarningMessage(`Entomatical: "${task.title}" is finished, but its Obsidian note was not updated. ${e instanceof Error ? e.message : String(e)}`); }
}
