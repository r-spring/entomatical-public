import type { Board, Task } from "./board";
import { errMsg } from "./util";

export interface QueueTask {
  id: string; title: string; status: string; createdAt: string; sessionId?: string; dependsOn?: string[]; workflow?: unknown;
  openedBy?: string; watchedBy?: string; branch?: string; role?: string; integrated?: { into: string };
  held?: boolean; interrupted?: boolean; discarded?: boolean; cancelled?: boolean; blocked?: string;
  completion?: { commands: string[] }; checks?: { status: string };
}

export const active = (t: QueueTask) => t.status === "running" || (t.status === "queued" && !!t.sessionId);

/** D4 (14 December 2026): maxRunning is a hard WIP cap across Running, Needs you, and Review for root cards; subtasks count only when includeSubtasks is enabled. */
export const isSubtask = (t: QueueTask) => !!(t.openedBy || t.watchedBy);
export const countsForMaxRunning = (t: QueueTask, includeSubtasks = false): boolean => {
  if (t.cancelled || t.discarded) return false;
  if (!includeSubtasks && isSubtask(t)) return false;
  return t.status === "running" || t.status === "needs-input" || t.status === "review" || (t.status === "queued" && !!t.sessionId);
};

const queueByIdCache = new WeakMap<QueueTask[], { length: number; map: Map<string, { index: number; task: QueueTask }> }>();
function taskById(tasks: QueueTask[], id: string): QueueTask | undefined {
  const build = () => {
    const map = new Map<string, { index: number; task: QueueTask }>();
    for (let i = 0; i < tasks.length; i++) if (!map.has(tasks[i].id)) map.set(tasks[i].id, { index: i, task: tasks[i] });
    const entry = { length: tasks.length, map };
    queueByIdCache.set(tasks, entry);
    return entry;
  };
  let hit = queueByIdCache.get(tasks);
  if (!hit || hit.length !== tasks.length) hit = build();
  let found = hit.map.get(id);
  if (found && tasks[found.index] === found.task && found.task.id === id) return found.task;
  if (found) { hit = build(); found = hit.map.get(id); if (found && found.task.id === id) return found.task; }
  return tasks.find((t) => t.id === id);
}

export function needsParentIntegration(t: QueueTask, tasks: QueueTask[] = []): boolean {
  if (!t.openedBy || !t.branch && !t.integrated || t.workflow || t.integrated?.into === t.openedBy) return false;
  const holder = t.integrated && taskById(tasks, t.integrated.into);
  return !(holder?.status === "done" && !holder.cancelled && holder.integrated?.into === t.openedBy);
}

export const finished = (t: QueueTask, tasks: QueueTask[] = []) => !t.discarded && !t.cancelled && (t.status === "done" && !needsParentIntegration(t, tasks)
  || (!(t.watchedBy ?? t.openedBy) && t.status === "review" && !t.interrupted && (!t.completion?.commands.length || t.checks?.status === "complete")));

// The discarded-blocker rule (discarded, blocked, discardedText) is from the parallel F72 build on card 3a156f's helper branch
// (commit 52c573d, src/queue.ts), taken unchanged at the user's choice of 5 November 2026.
export const discardedText = (title: string) => `blocked: ${title} discarded`;

export function waitReason(task: QueueTask, tasks: QueueTask[], maxRunning: number, starting?: (id: string) => boolean, includeSubtasks = false): string | undefined {
  if (!task.workflow && task.blocked) return discardedText(task.blocked);
  for (const id of task.workflow ? [] : task.dependsOn ?? []) {
    const d = taskById(tasks, id);
    if (!d) continue;
    if (d.discarded) return discardedText(d.title);
    if (d.cancelled) return `Blocked: ${d.title} was cancelled`;
    if (d.status === "done" && needsParentIntegration(d, tasks)) return `Waiting for ${d.title} to be integrated`;
    if (!finished(d, tasks)) return d.status === "review" && d.interrupted ? `Waiting: ${d.title} was interrupted` : `Starts after ${d.title}`;
  }
  if (maxRunning <= 0 || (!includeSubtasks && isSubtask(task))) return undefined;
  let running = 0;
  for (const t of tasks) if (t.id !== task.id && (countsForMaxRunning(t, includeSubtasks) || (starting?.(t.id) && (includeSubtasks || !isSubtask(t))))) running++;
  return running >= maxRunning ? `Waiting for a session slot (${running} of ${maxRunning} active)` : undefined;
}

export function toStart(tasks: QueueTask[], maxRunning: number, includeSubtasks = false): QueueTask[] {
  const out: QueueTask[] = [];
  let running = tasks.filter((t) => countsForMaxRunning(t, includeSubtasks)).length;
  for (const t of tasks.filter((t) => t.held && t.status === "queued" && !t.sessionId).sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const gated = maxRunning > 0 && (includeSubtasks || !isSubtask(t));
    if (gated && running >= maxRunning) continue;
    if (waitReason(t, tasks, 0)) continue;
    out.push(t);
    if (includeSubtasks || !isSubtask(t)) running++;
  }
  return out;
}

const QUIET_ALERT_MS = 45 * 60_000;
export const quietForAlert = (c: { headless?: boolean; status: string; adopted?: boolean; started: boolean; interactive: boolean; held: boolean },
  activity: () => number | undefined, now: number) => {
  if (!c.headless || c.status !== "running" || c.adopted || !c.started || c.interactive || c.held) return false;
  const at = activity();
  return at !== undefined && now - at >= QUIET_ALERT_MS;
};

export class PanelUpdateError extends Error {}
type Dispatch = { state: "waiting" | "started" } | { state: "retry"; at: number } | { state: "failed" | "result-error"; error: string };

export async function dispatchHeld(board: Board, task: Task, launch: () => Promise<unknown>): Promise<Dispatch> {
  const { openedBy, watchedBy, transfers, terminalLaunch } = task, dispatched = board.dispatchTime(task);
  const current = () => board.isOwner() && board.get(task.id) === task && !task.cancelled && !task.takenOver && !task.controller &&
    !task.stepHold && task.openedBy === openedBy && task.watchedBy === watchedBy && task.transfers === transfers;
  if (!task.held || task.sessionId || task.status !== "queued" || board.isStarting(task.id) || !current()) return { state: "waiting" };
  const resumingAttempt = task.startRetryAt && task.workflow?.attempt && task.workflow.outcome === "pending" && !task.workflow.scope;
  if ((task.workflow && !resumingAttempt && board.readinessOf(task)?.state !== "ready") || board.startWait(task)) return { state: "waiting" };
  if (task.launchError && !task.startRetryAt) return { state: "waiting" };
  if (task.startRetryAt && task.startRetryAt > Date.now()) return { state: "retry", at: task.startRetryAt };
  const retry = !!task.startRetryAt;
  try {
    await launch();
    if (current() && (task.sessionId || task.cardTerminalStarted || active(task))) {
      if (task.held || task.launchError || task.startRetryAt) board.update(task, { held: undefined, launchError: undefined, startRetryAt: undefined });
      return { state: "started" };
    }
  } catch (e) {
    if (e instanceof PanelUpdateError) return { state: "result-error", error: e.message };
    if (!current() || !task.held || task.status !== "queued" || task.sessionId) return { state: "waiting" };
    if (board.startWait(task)) { if (retry) board.update(task, { startRetryAt: undefined }); return { state: "waiting" }; }
    const error = errMsg(e), unconfirmed = task.panelPending || task.terminalLaunch !== terminalLaunch || dispatched !== board.dispatchTime(task) || (task.workflow?.scope && task.workflow.attempt);
    const startRetryAt = retry || unconfirmed || !!(e as { modelRefused?: boolean } | null)?.modelRefused || board.profileProblem(task) ? undefined : Date.now() + 15_000;
    board.update(task, { launchError: error, startRetryAt });
    return startRetryAt ? { state: "retry", at: startRetryAt } : { state: "failed", error };
  }
  return { state: "waiting" };
}
