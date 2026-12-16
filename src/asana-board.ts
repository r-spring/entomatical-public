/** VS Code side of the Asana context store (asana.ts). */
import * as vscode from "vscode";
import { Asana, AsanaTask, finishComment, projectGid } from "./asana";
import { CONTEXT_REFRESH_MS, ContextSnapshotStore } from "./async-context-board";
import type { Board, Task } from "./board";
import { errMsg } from "./util";

const SECRET = "entomatical.asana.token";
let secrets: vscode.SecretStorage | undefined;
let changed: () => void = () => undefined;

interface AsanaRequest { project: string; generation: number }
export interface AsanaSelection extends AsanaRequest { choice: string }
export interface AsanaSnapshot extends AsanaRequest { projectName?: string; tasks: AsanaTask[]; truncated?: boolean; error?: string }

const store = new ContextSnapshotStore<AsanaSnapshot>();
const settingsFor = () => vscode.workspace.getConfiguration("entomatical", vscode.workspace.workspaceFolders?.[0]?.uri);
const project = () => projectGid(settingsFor().get<string>("asana.project", "") ?? "");
const asanaActive = () => !["obsidian", "github", "none"].includes(settingsFor().get<string>("contextSource", "asana") ?? "asana");
export const asanaSnapshot = () => store.get(project());
const staleSelection = () => new Error("The Asana selection expired. Refresh and pick again.");
const selectionLive = (r: AsanaRequest) => store.isLive(r.generation, r.project, project());
const currentSnapshot = (r: AsanaRequest) => {
  const snap = store.snapshot;
  if (!snap || snap.project !== r.project || !selectionLive(r)) throw staleSelection();
  return snap;
};
const cardWithLink = (board: Board, task: Task, gid: string | undefined) => {
  const cur = board.get(task.id);
  return cur && cur.createdAt === task.createdAt && cur.asana?.gid === gid ? cur : undefined;
};
const client = async () => new Asana(process.env.ASANA_PAT?.trim() || (await secrets?.get(SECRET))?.trim() || "");

export async function refreshAsana(): Promise<AsanaSnapshot | undefined> {
  const gid = project(), id = store.begin(gid);
  if (store.snapshot && store.snapshot.project !== gid) { store.set(undefined, undefined); changed(); }
  if (!gid) return;
  const req = { project: gid, generation: id };
  let next: AsanaSnapshot;
  try {
    const asana = await client();
    if (!store.isCurrent(id, gid, project())) return;
    const [projectName, open] = await Promise.all([asana.projectName(gid), asana.openTasks(gid)]);
    next = { ...req, projectName, tasks: open.tasks, truncated: open.truncated || undefined };
  } catch (e) {
    next = { ...req, tasks: [], error: errMsg(e) };
  }
  if (!store.isCurrent(id, gid, project())) return;
  store.set(gid, next);
  changed();
  return next;
}

export const refreshAsanaIfStale = (): void => { if (store.isStale(asanaActive(), !!project())) void refreshAsana(); };

export function registerAsana(context: vscode.ExtensionContext, board: Board | undefined, onChange: () => void, isVisible: () => boolean = () => true) {
  secrets = context.secrets;
  changed = onChange;
  store.hasBoard = !!board;
  store.lastRefreshAt = 0;
  const report = (p: Promise<unknown>) => p.catch((e) => vscode.window.showErrorMessage(`Entomatical: ${errMsg(e)}`));
  const timer = board ? setInterval(() => { if (isVisible() && asanaActive()) void refreshAsana(); }, CONTEXT_REFRESH_MS) : undefined;
  timer?.unref?.();
  context.subscriptions.push(
    { dispose: () => { if (timer !== undefined) clearInterval(timer); changed = () => undefined; secrets = undefined; store.reset(); } },
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!board) return;
      if (e.affectsConfiguration("entomatical.asana")) {
        if (asanaActive()) void refreshAsana();
        else { store.generation++; store.set(undefined, undefined); changed(); }
      } else if (e.affectsConfiguration("entomatical.contextSource")) {
        if (asanaActive()) void refreshAsana();
        else changed();
      }
    }),
    vscode.commands.registerCommand("entomatical.asanaToken", () => report(setToken())),
    vscode.commands.registerCommand("entomatical.asanaProject", () => report(chooseProject())),
    vscode.commands.registerCommand("entomatical.asanaRefresh", () => report(refreshAsana())),
  );
  if (board) {
    const before = board.beforeStart;
    board.beforeStart = async (task) => {
      board.startContext.delete(task.id);
      await before?.(task);
      const live = typeof board.get === "function" ? board.get(task.id) : task;
      const gid = live && live.createdAt === task.createdAt ? live.asana?.gid : undefined;
      if (!gid) return;
      try {
        const asana = await client();
        if (!cardWithLink(board, task, gid)) return;
        const text = await asana.context(gid);
        if (cardWithLink(board, task, gid)) board.startContext.set(task.id, text);
      } catch (e) { void vscode.window.showWarningMessage(`Entomatical: "${task.title}" starts without its Asana context. ${errMsg(e)}`); }
    };
    if (isVisible() && asanaActive()) void refreshAsana();
  }
}

async function setToken() {
  const value = await vscode.window.showInputBox({
    title: "Asana personal access token", password: true, ignoreFocusOut: true,
    prompt: process.env.ASANA_PAT ? "ASANA_PAT is set and is used first. A token saved here is used only when ASANA_PAT is empty." : "Saved in VS Code's secret storage. Leave empty to remove it.",
  });
  if (value === undefined) return;
  if (value.trim()) await secrets!.store(SECRET, value.trim()); else await secrets!.delete(SECRET);
  await refreshAsana();
}

async function chooseProject() {
  const asana = await client();
  const reading = <T>(title: string, run: () => Promise<T>) => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, run);
  const spaces = await reading("Entomatical: reading Asana workspaces", () => asana.workspaces());
  if (!spaces.length) throw new Error("This Asana token sees no workspace.");
  const none = { label: "No Asana project", description: "turn the Asana link off for this workspace", gid: "" };
  let pick: { label: string; gid: string } | undefined;
  for (;;) {
    const space = await vscode.window.showQuickPick([none, ...spaces.map((w) => ({ label: w.name, description: w.gid, gid: w.gid }))],
      { title: "Asana workspace (step 1 of 2)", matchOnDescription: true });
    if (!space) return;
    if (!space.gid) { pick = none; break; }
    const projects = await reading(`Entomatical: reading projects in ${space.label}`, () => asana.projects(space.gid));
    if (!projects.length) { void vscode.window.showWarningMessage(`Entomatical: ${space.label} has no open projects this token can see.`); continue; }
    pick = await vscode.window.showQuickPick(projects.map((p) => ({ label: p.name, description: p.gid, gid: p.gid })),
      { title: `Asana project in ${space.label} (step 2 of 2; Escape goes back)`, matchOnDescription: true });
    if (pick) break;
  }
  const settings = settingsFor();
  await settings.update("asana.project", pick.gid || undefined, vscode.ConfigurationTarget.Workspace);
  await settings.update("contextSource", pick.gid ? "asana" : "none", vscode.ConfigurationTarget.Workspace);
  await refreshAsana();
}

export async function linkAsana(board: Board, task: Task, selection: AsanaSelection): Promise<void> {
  const { choice, project: gid } = selection, shown = currentSnapshot(selection), previous = task.asana?.gid;
  if (choice === "new") {
    const asana = await client();
    currentSnapshot(selection);
    board.mustOwn();
    if (!cardWithLink(board, task, previous)) throw new Error("The card's Asana link changed. Open Asana task again.");
    const link = await asana.create(gid, task.title, task.prompt);
    const current = cardWithLink(board, task, previous);
    if (!current || !selectionLive(selection)) throw new Error(`Asana created "${link.name}" (${link.gid}). The selection expired during creation. Refresh and pick the task again.`);
    board.mustOwn();
    board.update(current, { asana: link });
    void refreshAsana();
    return;
  }
  const found = shown.tasks.find((t) => t.gid === choice);
  if (!found) throw new Error("That Asana task is no longer open in the project. Refresh and pick again.");
  board.update(task, { asana: { gid: found.gid, name: found.name, url: found.url } });
}

export async function pickAsanaLink(board: Board, task: Task): Promise<void> {
  board.mustOwn();
  const linked = task.asana?.gid;
  if (task.asana) {
    const options = [{ label: "$(close) Unlink", description: task.asana.name, action: "unlink" },
      ...(project() ? [{ label: "Change Asana task…", description: "", action: "change" }] : [])];
    const action = await vscode.window.showQuickPick(options, { title: `Asana task for "${task.title}"` });
    if (!action) return;
    board.mustOwn();
    const current = cardWithLink(board, task, linked);
    if (!current) throw new Error("The card's Asana link changed. Open Asana task again.");
    task = current;
    if (action.action === "unlink") { board.update(task, { asana: undefined }); board.startContext.delete(task.id); return; }
  }
  if (!project()) throw new Error("No Asana project is set. Run Entomatical: Choose Asana Project.");
  const shown = await refreshAsana();
  if (!shown || !store.isCurrent(shown.generation, shown.project, project())) throw staleSelection();
  if (shown.error) throw new Error(shown.error);
  const items = [
    { label: "$(add) New Asana task from this card", gid: "new" },
    ...shown.tasks.map((t) => ({ label: t.name, description: t.gid === task.asana?.gid ? "linked" : "", gid: t.gid })),
  ];
  const pick = await vscode.window.showQuickPick(items, { title: `Asana task for "${task.title}"`, placeHolder: shown.projectName });
  if (!pick) return;
  board.mustOwn();
  const current = cardWithLink(board, task, linked);
  if (!current) throw new Error("The card's Asana link changed. Open Asana task again.");
  await linkAsana(board, current, { project: shown.project, generation: shown.generation, choice: pick.gid });
  const updated = board.get(current.id) ?? current;
  if (updated.sessionId) void vscode.window.showInformationMessage(`Entomatical: linked to "${updated.asana?.name}". This session already started, so its context was not sent; Finish still adds a comment there.`);
}

export async function commentOnFinish(task: Task, branch: string | undefined, reply: string | undefined): Promise<void> {
  if (!task.asana) return;
  try { await (await client()).comment(task.asana.gid, finishComment(task.title, task.id, branch, reply)); }
  catch (e) { void vscode.window.showWarningMessage(`Entomatical: "${task.title}" is finished, but its Asana comment was not added. ${errMsg(e)}`); }
}
