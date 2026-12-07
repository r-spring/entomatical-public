/**
 * Where agy keeps an Antigravity terminal conversation, read so a terminal card can resume the same conversation and follow live turns.
 *
 * Seen with agy 1.5.25 on Windows:
 *   - agy keeps its terminal store under `~/.gemini/antigravity-cli`, with `conversations/<id>.db` and `conversation_summaries.db`.
 *   - `agy --conversation=<id>` opens a conversation of the terminal's own store again, with everything in it; an id the store does not
 *     hold ends agy with "conversation … not found". `agy --continue` takes the store's most recent conversation whatever the folder,
 *     so it is never used.
 *   - A terminal started with `--log-file=<file>` writes "Created conversation <id>" there as it starts, before its folder-trust
 *     question is answered. The store's `cache/last_conversations.json` names the last conversation of each folder a terminal ran in.
 * None of this is a documented interface: every read is checked, and what cannot be read is "unknown", never "not there".
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { normalFolder } from "./providerPanel";
import { sqlite } from "./providerUsage";

/** The store of the server the Antigravity extension runs for a window: the panel's conversations. */
export const AGY_HUB_STORE = "antigravity";
/** The store of agy's own terminal and of `agy acp`. */
export const AGY_CLI_STORE = "antigravity-cli";
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LOG_SCAN = 256 * 1024;

export const agyStoreDir = (store: string, home = os.homedir()) => path.join(home, ".gemini", store);

/** The conversation's file in a store, while the store still holds it. */
export function agyConversationFile(store: string, id: string, home?: string): string | undefined {
  if (!ID.test(id)) return undefined;
  const file = path.join(agyStoreDir(store, home), "conversations", `${id}.db`);
  try { return fs.statSync(file).isFile() ? file : undefined; } catch { return undefined; }
}

/** When the conversation's file, or the journal SQLite keeps beside it, last changed. */
export function agyConversationChanged(store: string, id: string, home?: string): number | undefined {
  const file = agyConversationFile(store, id, home);
  if (!file) return undefined;
  let at = 0;
  for (const f of [file, `${file}-wal`]) { try { at = Math.max(at, fs.statSync(f).mtimeMs); } catch { /* no journal */ } }
  return at || undefined;
}

export const AGY_BUSY_STATUS = /RUNNING|BUSY|CANCELING/;
/** CortexStepStatus.WAITING in Antigravity's conversation SQLite (`steps.status`). */
export const AGY_STEP_STATUS_WAITING = 9;

const AGY_WAIT_CACHE_LIMIT = 128;
const agyWaitCache = new Map<string, { stamp: string; waiting: boolean }>();

/**
 * Whether an Antigravity conversation SQLite file currently has any step paused waiting on the user (`steps.status = 9`, e.g.
 * `ask_question` or an approval prompt). Cached by main DB + WAL stat stamps so unchanged polls do no SQLite I/O.
 */
export function agyConversationFileWaiting(file: string): boolean {
  const Db = sqlite()?.DatabaseSync;
  if (!Db) return false;
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch { agyWaitCache.delete(file); return false; }
  if (!st.isFile() || !st.size) return false;
  let walStamp = "";
  try { const ws = fs.statSync(`${file}-wal`); walStamp = `${ws.size}:${ws.mtimeMs}`; } catch { /* no WAL */ }
  const stamp = `${st.ino}:${st.size}:${st.mtimeMs}|${walStamp}`;
  const hit = agyWaitCache.get(file);
  if (hit && hit.stamp === stamp) {
    agyWaitCache.delete(file);
    agyWaitCache.set(file, hit);
    return hit.waiting;
  }
  let waiting = false;
  try {
    const db = new Db(file, { readOnly: true });
    try {
      waiting = !!db.prepare(`SELECT 1 FROM steps WHERE status = ${AGY_STEP_STATUS_WAITING} LIMIT 1`).get();
    } finally { db.close(); }
  } catch { waiting = false; }
  if (agyWaitCache.has(file)) agyWaitCache.delete(file);
  agyWaitCache.set(file, { stamp, waiting });
  while (agyWaitCache.size > AGY_WAIT_CACHE_LIMIT) agyWaitCache.delete(agyWaitCache.keys().next().value!);
  return waiting;
}

/** Whether an Antigravity conversation in `store` currently has a step paused waiting for user input or approval. */
export function agyConversationWaiting(store: string, id: string, home?: string): boolean {
  const file = agyConversationFile(store, id, home);
  return file ? agyConversationFileWaiting(file) : false;
}

const isFlag = (v: unknown) => v === 1 || v === true;

/**
 * Conversation IDs in an open `conversation_summaries.db` that have at least one non-killed running descendant (subagent/swarm worker).
 * Gracefully returns an empty set when the database lacks `parent_conversation_id` or `killed` columns.
 */
export function agyRunningAncestors(db: { prepare(sql: string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown } }): Set<string> {
  const busy = new Set<string>();
  try {
    let active: { conversation_id?: unknown; parent_conversation_id?: unknown; status?: unknown; not_fully_idle?: unknown }[];
    try {
      active = db.prepare(
        "SELECT conversation_id, parent_conversation_id, status, not_fully_idle FROM conversation_summaries WHERE ((status != 'CASCADE_RUN_STATUS_IDLE' AND status != '') OR not_fully_idle = 1) AND killed = 0 AND parent_conversation_id != ''"
      ).all() as typeof active;
    } catch {
      active = db.prepare(
        "SELECT conversation_id, parent_conversation_id, status FROM conversation_summaries WHERE status != 'CASCADE_RUN_STATUS_IDLE' AND status != '' AND killed = 0 AND parent_conversation_id != ''"
      ).all() as typeof active;
    }
    if (!active.length) return busy;
    const parentOf = db.prepare("SELECT parent_conversation_id FROM conversation_summaries WHERE conversation_id = ?");
    for (const row of active) {
      if (!isFlag(row.not_fully_idle) && !AGY_BUSY_STATUS.test(typeof row.status === "string" ? row.status : "")) continue;
      const seen = new Set<string>(typeof row.conversation_id === "string" ? [row.conversation_id] : []);
      let cur = typeof row.parent_conversation_id === "string" ? row.parent_conversation_id : "";
      for (let hops = 0; cur && !seen.has(cur) && hops < 16; hops++) {
        seen.add(cur);
        busy.add(cur);
        const up = parentOf.get(cur) as { parent_conversation_id?: unknown } | undefined;
        cur = typeof up?.parent_conversation_id === "string" ? up.parent_conversation_id : "";
      }
    }
  } catch { /* older schema without parent_conversation_id/killed */ }
  return busy;
}

/**
 * Whether an Antigravity conversation (or any non-killed subagent/swarm descendant) is currently running in `store`.
 * Returns `undefined` when the store, row, or status column cannot be read (unknown, never guessed).
 */
export function agyConversationRunning(store: string, id: string, home?: string): boolean | undefined {
  if (!ID.test(id)) return undefined;
  const Db = sqlite()?.DatabaseSync;
  if (!Db) return undefined;
  try {
    const db = new Db(path.join(agyStoreDir(store, home), "conversation_summaries.db"), { readOnly: true });
    try {
      let row: { status?: unknown; not_fully_idle?: unknown; killed?: unknown } | undefined;
      try {
        row = db.prepare("SELECT status, not_fully_idle, killed FROM conversation_summaries WHERE conversation_id = ?").get(id) as typeof row;
      } catch {
        row = db.prepare("SELECT status FROM conversation_summaries WHERE conversation_id = ?").get(id) as typeof row;
      }
      if (!row) return undefined;
      if (isFlag(row.killed)) return false;
      if (isFlag(row.not_fully_idle)) return true;
      const status = typeof row.status === "string" ? row.status : "";
      if (!status) return undefined;
      if (AGY_BUSY_STATUS.test(status)) return true;
      return agyRunningAncestors(db).has(id);
    } finally { db.close(); }
  } catch { return undefined; }
}

/**
 * The conversation agy's terminal last ran in a folder. agy notes one per folder in its store's `cache/last_conversations.json`, as
 * folder → id (seen 6 December 2026). It is how a card finds its terminal's conversation when the board has no record of it: a terminal
 * started by a build before that day, or one whose log was never written. A card's worktree is its own, so the conversation is the
 * card's. Only one the store still holds; of several spellings of the folder, the one written to last.
 */
export function agyLastConversation(store: string, folder: string, home?: string, platform: NodeJS.Platform = process.platform): string | undefined {
  let noted: unknown;
  try { noted = JSON.parse(fs.readFileSync(path.join(agyStoreDir(store, home), "cache", "last_conversations.json"), "utf8")); } catch { return undefined; }
  if (!noted || typeof noted !== "object" || Array.isArray(noted)) return undefined;
  const want = normalFolder(folder, platform);
  return Object.entries(noted as Record<string, unknown>)
    .filter((e): e is [string, string] => typeof e[1] === "string" && normalFolder(e[0], platform) === want && !!agyConversationFile(store, e[1], home))
    .map(([, id]) => ({ id, at: agyConversationChanged(store, id, home) ?? 0 }))
    .sort((a, b) => b.at - a.at)[0]?.id;
}

/** The conversation a terminal's own log names as made or opened at its start (`agy --log-file`). */
export function agyLogConversation(log: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(log, "r");
    const buf = Buffer.alloc(Math.min(LOG_SCAN, fs.fstatSync(fd).size));
    const text = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString("utf8");
    return /\b(?:Created|Resuming) conversation ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/.exec(text)?.[1];
  } catch { return undefined; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
