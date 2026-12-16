import * as fs from "fs";
import * as path from "path";
import type { Task } from "./board";
import { inWorktreeRoot } from "./git";
import { readJson } from "./util";

/** A deleted card's import marker outlives its row in tasks.json. */
export function speechImportIds(repo: string): Set<string> {
  const file = path.join(repo, ".entomatical", "speech-imported.json");
  let ids: unknown;
  try { ids = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return new Set(); throw e; }
  if (!Array.isArray(ids) || !ids.every(id => typeof id === "string")) throw new Error(`Invalid speech import history in ${file}`);
  return new Set(ids);
}

/** Import metadata without moving/deleting worktrees, transcripts, or the retired board. */
export function speechHistory(repo: string, current: Task[], remembered = speechImportIds(repo)): Task[] {
  const raw = readJson<unknown>(path.join(repo, ".entomatical-speech", "tasks.json"), []);
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const source: Task[] = [];
  for (const t of raw as Task[]) {
    if (!t || typeof t.id !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(t.id)
      || typeof t.prompt !== "string" || typeof t.title !== "string" || remembered.has(t.id) || seen.has(t.id)) continue;
    seen.add(t.id);
    source.push(t);
  }
  const imported = new Map<string, string>(), existingLegacy = new Set<string>(), ids = new Set<string>();
  for (const t of current) { ids.add(t.id); if (t.legacySpeechId) { imported.set(t.legacySpeechId, t.id); existingLegacy.add(t.legacySpeechId); } }
  for (const task of source) {
    if (imported.has(task.id)) continue;
    let id = task.id;
    while (ids.has(id)) id = `speech-${id}`;
    ids.add(id); imported.set(task.id, id);
  }
  return source.filter(t => !existingLegacy.has(t.id)).map(t => ({ ...history(repo, t),
    id: imported.get(t.id)!, parentId: typeof t.parentId === "string" && t.parentId ? imported.get(t.parentId) || t.parentId : undefined, legacySpeechId: t.id }));
}

function history(repo: string, row: Task): Task {
  const text = (v: unknown) => (typeof v === "string" ? v : undefined), now = new Date().toISOString();
  const provider = (["codex", "grok", "antigravity"] as unknown[]).includes(row.provider) ? row.provider : undefined;
  const worktree = text(row.worktree), branch = text(row.branch);
  const own = worktree !== undefined && branch !== undefined && inWorktreeRoot(repo, worktree, [".entomatical-speech"]);
  const card: Task = { id: row.id, title: row.title, prompt: row.prompt, status: row.status === "review" ? "review" : "done",
    createdAt: text(row.createdAt) ?? now, updatedAt: text(row.updatedAt) ?? now, statusAt: text(row.statusAt),
    provider, sessionId: text(row.sessionId), transcript: text(row.transcript), ...(own ? { worktree, branch } : {}) };
  for (const key of Object.keys(card) as (keyof Task)[]) if (card[key] === undefined) delete card[key];
  return card;
}
