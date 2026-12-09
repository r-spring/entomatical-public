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
import { closingQuestion } from "./metalord-question";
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

/** The Antigravity compact transcript JSONL file (`brain/<id>/.system_generated/logs/transcript.jsonl`), when present. */
export function agyTranscriptFile(store: string, id: string, home?: string): string | undefined {
  if (!ID.test(id)) return undefined;
  const file = path.join(agyStoreDir(store, home), "brain", id, ".system_generated", "logs", "transcript.jsonl");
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
  } catch { return false; }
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

export interface AgyTurnOutput {
  prompt?: string;
  promptAt?: number;
  output: string;
  errors: string[];
  waiting?: string;
  activity?: string;
  closingQuestion?: string;
}

const TRANSCRIPT_TAIL_BYTES = 512 * 1024;

function extractToolNames(toolCalls: unknown, seen: Set<string>, out: string[]): void {
  const list = Array.isArray(toolCalls) ? toolCalls : (toolCalls && typeof toolCalls === "object" ? [toolCalls] : []);
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const tc = raw as Record<string, unknown>;
    const fn = tc.function && typeof tc.function === "object" ? (tc.function as Record<string, unknown>) : undefined;
    const name = typeof tc.name === "string" ? tc.name
      : typeof tc.tool_name === "string" ? tc.tool_name
      : typeof fn?.name === "string" ? fn.name
      : undefined;
    if (name && name.trim() && !seen.has(name.trim())) {
      seen.add(name.trim());
      if (out.length < 8) out.push(name.trim());
    }
  }
}

/** Reads everything emitted by the model in `transcript.jsonl` since the last `USER_INPUT` prompt. Never throws. */
export function agySinceLastPrompt(store: string, id: string, home?: string): AgyTurnOutput | undefined {
  const alt = store === AGY_HUB_STORE ? AGY_CLI_STORE : AGY_HUB_STORE;
  const file = agyTranscriptFile(store, id, home) ?? agyTranscriptFile(alt, id, home);
  if (!file) return undefined;
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    if (!size) return undefined;
    const start = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
    const len = size - start;
    const buf = Buffer.alloc(len);
    const read = fs.readSync(fd, buf, 0, len, start);
    let raw = buf.subarray(0, read).toString("utf8");
    if (start > 0) {
      const nl = raw.indexOf("\n");
      if (nl < 0) return undefined;
      raw = raw.slice(nl + 1);
    }
    const entries: Record<string, unknown>[] = [];
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object") entries.push(parsed as Record<string, unknown>);
      } catch { /* skip malformed line */ }
    }
    if (!entries.length) return undefined;
    let lastUser = -1;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].type === "USER_INPUT") { lastUser = i; break; }
    }
    const prompt = lastUser >= 0 && typeof entries[lastUser].content === "string"
      ? (entries[lastUser].content as string).trim() || undefined
      : undefined;
    const after = entries.slice(lastUser + 1);
    const texts: string[] = [];
    const errors: string[] = [];
    const waitingNotes: string[] = [];
    const toolNames: string[] = [];
    const seenTools = new Set<string>();
    let lastStepAt: string | undefined;
    for (const e of after) {
      if (typeof e.created_at === "string" && e.created_at.trim()) lastStepAt = e.created_at.trim();
      if (e.tool_calls !== undefined) extractToolNames(e.tool_calls, seenTools, toolNames);
      if (e.type === "PLANNER_RESPONSE" && typeof e.content === "string" && e.content.trim()) {
        texts.push(e.content.trim());
      } else if (e.type === "ERROR_MESSAGE" && e.error !== undefined && e.error !== null) {
        const err = typeof e.error === "string" ? e.error.trim() : JSON.stringify(e.error);
        if (err) errors.push(err.slice(0, 600));
      }
      if (e.status === AGY_STEP_STATUS_WAITING || (typeof e.status === "string" && /WAIT/i.test(e.status))) {
        const toolText = Array.isArray(e.tool_calls) || (e.tool_calls && typeof e.tool_calls === "object")
          ? JSON.stringify(e.tool_calls)
          : "";
        const body = typeof e.content === "string" && e.content.trim()
          ? e.content.trim()
          : toolText || (typeof e.type === "string" ? e.type : "waiting step");
        if (body) waitingNotes.push(body.slice(0, 800));
      }
    }
    // Only scan older entries when USER_INPUT scrolled past the tail window; never echo a pre-prompt response as the new turn's reply.
    if (!texts.length && lastUser < 0) {
      for (let i = entries.length - 1; i >= 0; i--) {
        const e = entries[i];
        if (e.type === "PLANNER_RESPONSE" && typeof e.content === "string" && e.content.trim()) {
          texts.push(e.content.trim());
          break;
        }
      }
    }
    const activity = after.length > 0
      ? `${after.length} step${after.length === 1 ? "" : "s"} since prompt${lastStepAt ? ` (last at ${lastStepAt})` : ""}${toolNames.length ? `; tools: ${toolNames.join(", ")}` : ""}`
      : undefined;
    let output = texts.join("\n\n").slice(-12_000);
    if (!output && activity) output = `[Turn active or interrupted before final reply: ${activity}]`;
    const waiting = waitingNotes.length ? waitingNotes.join("; ").slice(0, 800) : undefined;
    const ending = after.at(-1);
    const question = lastUser >= 0 && !waiting && !errors.length && ending?.type === "PLANNER_RESPONSE"
      && typeof ending.content === "string" && !(Array.isArray(ending.tool_calls) ? ending.tool_calls.length : ending.tool_calls)
      ? closingQuestion(ending.content) : undefined;
    if (!output && !errors.length && !waiting && !activity) return undefined;
    const created = lastUser >= 0 ? entries[lastUser].created_at : undefined;
    const promptAt = typeof created === "string" ? Date.parse(created) : NaN;
    return { ...(prompt ? { prompt } : {}), ...(Number.isFinite(promptAt) ? { promptAt } : {}), output, errors, ...(waiting ? { waiting } : {}), ...(activity ? { activity } : {}), ...(question ? { closingQuestion: question } : {}) };
  } catch { return undefined; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

/** Lists non-system artifact files created under an Antigravity conversation's `brain/<id>/` folder. Never throws. */
export function agyBrainArtifacts(store: string, id: string, home?: string, cap = 20): string[] {
  if (!ID.test(id)) return [];
  const alt = store === AGY_HUB_STORE ? AGY_CLI_STORE : AGY_HUB_STORE;
  const bases = [path.join(agyStoreDir(store, home), "brain", id), path.join(agyStoreDir(alt, home), "brain", id)];
  const root = bases.find((dir) => {
    try { return fs.statSync(dir).isDirectory(); } catch { return false; }
  });
  if (!root) return [];
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (out.length >= cap || depth > 4) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (out.length >= cap) break;
      if (ent.name === ".system_generated" || ent.name === "scratch" || ent.name.startsWith(".")) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full, depth + 1);
      else if (ent.isFile()) out.push(full);
    }
  };
  walk(root, 0);
  return out;
}

/** Best-effort read of the latest readable assistant/step text from an Antigravity transcript or `conversations/<id>.db`. Never throws. */
export function agyLastAssistantMessage(store: string, id: string, home?: string): string | undefined {
  const fromTranscript = agySinceLastPrompt(store, id, home)?.output;
  if (fromTranscript) return fromTranscript;
  const file = agyConversationFile(store, id, home);
  const Db = sqlite()?.DatabaseSync;
  if (!file || !Db) return undefined;
  try {
    const db = new Db(file, { readOnly: true });
    try {
      const cols = (db.prepare("PRAGMA table_info(steps)").all() as { name?: string }[])
        .map((c) => c.name)
        .filter((n): n is string => typeof n === "string");
      const textCols = ["response", "assistant_message", "text", "content", "output", "message", "summary", "payload"]
        .filter((c) => cols.includes(c));
      if (!textCols.length) return undefined;
      const orderCol = cols.includes("step_index") ? "step_index DESC, rowid DESC" : "rowid DESC";
      const rows = db.prepare(`SELECT ${textCols.join(", ")} FROM steps ORDER BY ${orderCol} LIMIT 25`).all() as Record<string, unknown>[];
      for (const row of rows) {
        for (const c of textCols) {
          const val = row[c];
          if (typeof val === "string" && val.trim()) {
            const s = val.trim();
            if (s.startsWith("{")) {
              try {
                const j = JSON.parse(s) as Record<string, unknown>;
                const nested = [j.response, j.text, j.content, j.message].find((x) => typeof x === "string" && x.trim()) as string | undefined;
                if (nested) return nested.trim().slice(0, 12_000);
              } catch { /* raw text */ }
            }
            return s.slice(0, 12_000);
          }
        }
      }
      return undefined;
    } finally { db.close(); }
  } catch { return undefined; }
}
