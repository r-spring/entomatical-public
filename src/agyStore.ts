// Antigravity conversation store, transcript extraction, and subagent inspection.
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { normalFolder } from "./providerPanel";
import { agyFinishMatch, cardCompletionMarker, closingQuestion, detailOnlyEndState, type AgyFinishSignalKind, type CardMarker, type DetailEndState } from "./metalord-question";
import { sqlite } from "./providerUsage";
import { lruGet, lruSet, readTailLines, writeFileAtomic, type Subagent } from "./sessions";
import { readJson, tryOr } from "./util";

export const AGY_HUB_STORE = "antigravity";
export const AGY_CLI_STORE = "antigravity-cli";
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LOG_SCAN = 256 * 1024, TRANSCRIPT_TAIL_BYTES = 512 * 1024, AGY_WAIT_CACHE_LIMIT = 2048;

export const agyStoreDir = (store: string, home = os.homedir()) => path.join(home, ".gemini", store);

function agyIdFile(store: string, id: string, parts: string[], home?: string): string | undefined {
  if (!ID.test(id)) return undefined;
  const file = path.join(agyStoreDir(store, home), ...parts);
  return tryOr(() => (fs.statSync(file).isFile() ? file : undefined), undefined);
}

export const agyConversationFile = (store: string, id: string, home?: string) => agyIdFile(store, id, ["conversations", `${id}.db`], home);
export const agyTranscriptFile = (store: string, id: string, home?: string) => agyIdFile(store, id, ["brain", id, ".system_generated", "logs", "transcript.jsonl"], home);

export function agyConversationChanged(store: string, id: string, home?: string): number | undefined {
  const file = agyConversationFile(store, id, home);
  if (!file) return undefined;
  let at = 0;
  for (const f of [file, `${file}-wal`]) at = Math.max(at, tryOr(() => fs.statSync(f).mtimeMs, 0));
  return at || undefined;
}

export const AGY_BUSY_STATUS = /RUNNING|BUSY|CANCELING/;
export const AGY_STEP_STATUS_WAITING = 9;
const agyWaitCache = new Map<string, { stamp: string; waiting: boolean }>();
const agyRunningCache = new Map<string, { stamp: string; running: boolean | undefined }>();
const agySinceCache = new Map<string, { key: string; value: AgyTurnOutput | undefined }>();
const agySubagentsCache = new Map<string, { stamp: string; rows: Subagent[] }>();

export function sqliteFileStamp(file: string, onStatError?: () => void): string | undefined {
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch { onStatError?.(); return undefined; }
  if (!st.isFile()) return undefined;
  const wal = tryOr(() => { const ws = fs.statSync(`${file}-wal`); return `${ws.size}:${ws.mtimeMs}`; }, "");
  return `${st.ino}:${st.size}:${st.mtimeMs}|${wal}`;
}

export function agyConversationFileWaiting(file: string): boolean {
  const Db = sqlite()?.DatabaseSync;
  if (!Db) return false;
  const stamp = sqliteFileStamp(file, () => { agyWaitCache.delete(file); });
  if (!stamp) return false;
  if (!Number(stamp.split(":")[1])) return false;
  const hit = lruGet(agyWaitCache, file);
  if (hit && hit.stamp === stamp) return hit.waiting;
  let waiting = false;
  try {
    const db = new Db(file, { readOnly: true });
    try { waiting = !!db.prepare(`SELECT 1 FROM steps WHERE status = ${AGY_STEP_STATUS_WAITING} LIMIT 1`).get(); }
    finally { db.close(); }
  } catch { return false; }
  lruSet(agyWaitCache, file, { stamp, waiting }, AGY_WAIT_CACHE_LIMIT);
  return waiting;
}

export function agyConversationWaiting(store: string, id: string, home?: string): boolean {
  const file = agyConversationFile(store, id, home);
  return file ? agyConversationFileWaiting(file) : false;
}

const isFlag = (v: unknown) => v === 1 || v === true;

export function agyRunningAncestors(db: { prepare(sql: string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown } }): Set<string> {
  const busy = new Set<string>();
  try {
    let active: { conversation_id?: unknown; parent_conversation_id?: unknown; status?: unknown; not_fully_idle?: unknown }[];
    try { active = db.prepare("SELECT conversation_id, parent_conversation_id, status, not_fully_idle FROM conversation_summaries WHERE ((status != 'CASCADE_RUN_STATUS_IDLE' AND status != '') OR not_fully_idle = 1) AND (killed IS NULL OR killed = 0) AND parent_conversation_id != ''").all() as typeof active; }
    catch {
      const cols = new Set((db.prepare("PRAGMA table_info(conversation_summaries)").all() as { name?: string }[]).map((c) => c.name));
      if (!cols.has("conversation_id") || !cols.has("parent_conversation_id") || !cols.has("status")) return busy;
      const hasNfi = cols.has("not_fully_idle"), hasKilled = cols.has("killed");
      const activeCond = hasNfi ? "((status != 'CASCADE_RUN_STATUS_IDLE' AND status != '') OR not_fully_idle = 1)" : "(status != 'CASCADE_RUN_STATUS_IDLE' AND status != '')";
      const killedCond = hasKilled ? " AND (killed IS NULL OR killed = 0)" : "";
      active = db.prepare(`SELECT conversation_id, parent_conversation_id, status${hasNfi ? ", not_fully_idle" : ""} FROM conversation_summaries WHERE ${activeCond}${killedCond} AND parent_conversation_id != ''`).all() as typeof active;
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
        cur = typeof (parentOf.get(cur) as { parent_conversation_id?: unknown } | undefined)?.parent_conversation_id === "string"
          ? (parentOf.get(cur) as { parent_conversation_id: string }).parent_conversation_id : "";
      }
    }
  } catch { /* older schema */ }
  return busy;
}

export function agyConversationRunning(store: string, id: string, home?: string): boolean | undefined {
  if (!ID.test(id)) return undefined;
  const Db = sqlite()?.DatabaseSync;
  if (!Db) return undefined;
  const dbFile = path.join(agyStoreDir(store, home), "conversation_summaries.db");
  const stamp = sqliteFileStamp(dbFile);
  if (!stamp) return undefined;
  const cacheKey = `${dbFile}\0${id}`, hit = lruGet(agyRunningCache, cacheKey);
  if (hit && hit.stamp === stamp) return hit.running;
  try {
    const db = new Db(dbFile, { readOnly: true });
    try {
      let row: { status?: unknown; not_fully_idle?: unknown; killed?: unknown } | undefined;
      try { row = db.prepare("SELECT status, not_fully_idle, killed FROM conversation_summaries WHERE conversation_id = ?").get(id) as typeof row; }
      catch { row = db.prepare("SELECT status FROM conversation_summaries WHERE conversation_id = ?").get(id) as typeof row; }
      let result: boolean | undefined;
      if (!row) result = undefined;
      else if (isFlag(row.killed)) result = false;
      else if (isFlag(row.not_fully_idle)) result = true;
      else {
        const status = typeof row.status === "string" ? row.status : "";
        result = status ? (AGY_BUSY_STATUS.test(status) || agyRunningAncestors(db).has(id)) : undefined;
      }
      lruSet(agyRunningCache, cacheKey, { stamp, running: result }, AGY_WAIT_CACHE_LIMIT * 2);
      return result;
    } finally { db.close(); }
  } catch { return undefined; }
}

export function agyLastConversation(store: string, folder: string, home?: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const noted = readJson<unknown>(path.join(agyStoreDir(store, home), "cache", "last_conversations.json"), undefined);
  if (!noted || typeof noted !== "object" || Array.isArray(noted)) return undefined;
  const want = normalFolder(folder, platform);
  return Object.entries(noted as Record<string, unknown>)
    .filter((e): e is [string, string] => typeof e[1] === "string" && normalFolder(e[0], platform) === want && !!agyConversationFile(store, e[1], home))
    .map(([, id]) => ({ id, at: agyConversationChanged(store, id, home) ?? 0 }))
    .sort((a, b) => b.at - a.at)[0]?.id;
}

export function agyLogConversation(log: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(log, "r");
    const buf = Buffer.alloc(Math.min(LOG_SCAN, fs.fstatSync(fd).size));
    const text = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString("utf8");
    return /\b(?:Created|Resuming) conversation ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/.exec(text)?.[1];
  } catch { return undefined; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

export interface AgyTurnOutput {
  prompt?: string; promptAt?: number; output: string; errors: string[]; waiting?: string; activity?: string; closingQuestion?: string; cardMarker?: CardMarker; detailEndState?: DetailEndState; finishSignal?: string; finishSignalKind?: AgyFinishSignalKind;
}

const altStore = (s: string) => (s === AGY_HUB_STORE ? AGY_CLI_STORE : AGY_HUB_STORE);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : isObj(v) ? [v] : []);
const parseObj = (s: string): Record<string, unknown> | undefined => tryOr(() => { const p = JSON.parse(s); return p && typeof p === "object" ? p as Record<string, unknown> : undefined; }, undefined);

type TailRead = NonNullable<ReturnType<typeof readTailLines>>;

function cachedTranscriptTail<T>(
  cache: Map<string, { key: string; value: T }>,
  store: string, id: string, home: string | undefined,
  maxBytes: number, limit: number,
  fallback: () => T,
  parse: (tail: TailRead) => T,
  cacheMissingTail = true,
): T {
  const file = agyTranscriptFile(store, id, home) ?? agyTranscriptFile(altStore(store), id, home);
  if (!file) return fallback();
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch { cache.delete(file); return fallback(); }
  const key = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}`, hit = lruGet(cache, file);
  if (hit?.key === key) return hit.value;
  const tail = readTailLines(file, maxBytes);
  if (!tail) {
    const empty = fallback();
    if (cacheMissingTail) lruSet(cache, file, { key, value: empty }, limit);
    return empty;
  }
  const value = parse(tail);
  lruSet(cache, file, { key, value }, limit);
  return value;
}

function extractToolNames(toolCalls: unknown, seen: Set<string>, out: string[]): void {
  for (const raw of asList(toolCalls)) {
    if (!raw || typeof raw !== "object") continue;
    const tc = raw as Record<string, unknown>, fn = tc.function && typeof tc.function === "object" ? (tc.function as Record<string, unknown>) : undefined;
    const name = typeof tc.name === "string" ? tc.name : typeof tc.tool_name === "string" ? tc.tool_name : typeof fn?.name === "string" ? fn.name : undefined;
    if (name && name.trim() && !seen.has(name.trim())) { seen.add(name.trim()); if (out.length < 8) out.push(name.trim()); }
  }
}

export function agySinceLastPrompt(store: string, id: string, home?: string): AgyTurnOutput | undefined {
  return cachedTranscriptTail<AgyTurnOutput | undefined>(agySinceCache, store, id, home, TRANSCRIPT_TAIL_BYTES, AGY_WAIT_CACHE_LIMIT, () => undefined, (tail) => {
    const entries = tail.lines.map((l) => l.trim()).filter(Boolean).map(parseObj).filter((p): p is Record<string, unknown> => !!p);
    if (!entries.length) return undefined;
    let lastUser = -1;
    for (let i = entries.length - 1; i >= 0; i--) if (entries[i].type === "USER_INPUT") { lastUser = i; break; }
    const prompt = lastUser >= 0 ? extractAgyText(entries[lastUser].content) || undefined : undefined;
    const after = entries.slice(lastUser + 1), texts: string[] = [], errors: string[] = [], waitingNotes: string[] = [], toolNames: string[] = [], seenTools = new Set<string>();
    let lastStepAt: string | undefined;
    for (const e of after) {
      if (typeof e.created_at === "string" && e.created_at.trim()) lastStepAt = e.created_at.trim();
      if (e.tool_calls !== undefined) extractToolNames(e.tool_calls, seenTools, toolNames);
      if (e.type === "PLANNER_RESPONSE") {
        const text = extractAgyText(e.content);
        if (text) texts.push(text);
      } else if (e.type === "ERROR_MESSAGE" && e.error !== undefined && e.error !== null) {
        const err = typeof e.error === "string" ? e.error.trim() : JSON.stringify(e.error);
        if (err) errors.push(err.slice(0, 600));
      }
      if (e.status === AGY_STEP_STATUS_WAITING || (typeof e.status === "string" && /WAIT/i.test(e.status))) {
        const toolText = Array.isArray(e.tool_calls) || (e.tool_calls && typeof e.tool_calls === "object") ? JSON.stringify(e.tool_calls) : "";
        const body = extractAgyText(e.content) || toolText || (typeof e.type === "string" ? e.type : "waiting step");
        if (body) waitingNotes.push(body.slice(0, 800));
      }
    }
    if (!texts.length && lastUser < 0) {
      for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i].type === "PLANNER_RESPONSE") {
          const text = extractAgyText(entries[i].content);
          if (text) { texts.push(text); break; }
        }
      }
    }
    const activity = after.length > 0 ? `${after.length} step${after.length === 1 ? "" : "s"} since prompt${lastStepAt ? ` (last at ${lastStepAt})` : ""}${toolNames.length ? `; tools: ${toolNames.join(", ")}` : ""}` : undefined;
    const output = texts.join("\n\n").slice(-12_000) || (activity ? `[Turn active or interrupted before final reply: ${activity}]` : "");
    const waiting = waitingNotes.length ? waitingNotes.join("; ").slice(0, 800) : undefined, ending = after.at(-1);
    const endingText = ending?.type === "PLANNER_RESPONSE" ? extractAgyText(ending.content) : "";
    const settledEnding = (lastUser >= 0 || tail.size > TRANSCRIPT_TAIL_BYTES) && !waiting && !errors.length && endingText
      && !(Array.isArray(ending?.tool_calls) ? ending.tool_calls.length : ending?.tool_calls) ? endingText : "";
    const question = settledEnding ? closingQuestion(settledEnding) : undefined;
    const cardMarker = settledEnding ? cardCompletionMarker(settledEnding) : undefined;
    const detailEnd = settledEnding ? detailOnlyEndState(settledEnding) : undefined;
    const finishMatch = settledEnding ? agyFinishMatch(settledEnding) : undefined;
    if (!output && !errors.length && !waiting && !activity) return undefined;
    const created = lastUser >= 0 ? entries[lastUser].created_at : undefined, promptAt = typeof created === "string" ? Date.parse(created) : NaN;
    return { ...(prompt ? { prompt } : {}), ...(Number.isFinite(promptAt) ? { promptAt } : {}), output, errors, ...(waiting ? { waiting } : {}), ...(activity ? { activity } : {}), ...(question ? { closingQuestion: question } : {}), ...(cardMarker ? { cardMarker } : {}), ...(detailEnd ? { detailEndState: detailEnd } : {}), ...(finishMatch ? { finishSignal: finishMatch.signal, finishSignalKind: finishMatch.kind } : {}) };
  }, false);
}
export function agyBrainArtifacts(store: string, id: string, home?: string, cap = 20): string[] {
  if (!ID.test(id)) return [];
  const root = [path.join(agyStoreDir(store, home), "brain", id), path.join(agyStoreDir(altStore(store), home), "brain", id)].find((d) => tryOr(() => fs.statSync(d).isDirectory(), false));
  if (!root) return [];
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (out.length >= cap || depth > 4) return;
    for (const ent of tryOr(() => fs.readdirSync(dir, { withFileTypes: true }), [])) {
      if (out.length >= cap) break;
      if (ent.name === ".system_generated" || ent.name === "scratch" || ent.name.startsWith(".")) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full, depth + 1); else if (ent.isFile()) out.push(full);
    }
  };
  walk(root, 0);
  return out;
}
export interface AgyExtractedEvent {
  key: string; t: number; hook_event_name: "UserPromptSubmit" | "PostToolUse" | "Stop" | "StopFailure" | "PermissionRequest";
  tool_name?: string; desc?: string; file_path?: string; prompt?: string; last_assistant_message?: string; last_message?: string; error?: string;
}
function extractAgyText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item === "string") { if (item.trim()) parts.push(item.trim()); continue; }
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (rec.type === "image" || rec.type === "image_url" || rec.inlineData !== undefined || rec.data !== undefined) continue;
    if (typeof rec.text === "string" && rec.text.trim()) parts.push(rec.text.trim());
    else if (typeof rec.content === "string" && rec.content.trim()) parts.push(rec.content.trim());
  }
  return parts.join("\n").trim();
}
function parseAgyToolCallInfo(raw: Record<string, unknown>): { name: string; desc: string; filePath?: string } {
  const fn = raw.function && typeof raw.function === "object" ? (raw.function as Record<string, unknown>) : undefined;
  const name = (typeof raw.name === "string" ? raw.name : typeof raw.tool_name === "string" ? raw.tool_name : typeof fn?.name === "string" ? fn.name : "Tool").trim() || "Tool";
  const rawArgs = raw.input ?? raw.args ?? raw.arguments ?? fn?.arguments;
  const inputObj = isObj(rawArgs) ? rawArgs : typeof rawArgs === "string" && rawArgs.trim().startsWith("{") && rawArgs.length < 32_768
    ? tryOr(() => { const p = JSON.parse(rawArgs); return isObj(p) ? p : undefined; }, undefined) : undefined;
  let filePath: string | undefined, argText = "";
  if (inputObj) {
    const pick = (keys: string[], maxLen: number) => keys.map((k) => inputObj[k]).find((v) => typeof v === "string" && v.trim() && v.length <= maxLen && !v.startsWith("data:")) as string | undefined;
    filePath = pick(["file_path", "Path", "path", "TargetFile", "AbsolutePath"], 260)?.trim();
    argText = filePath || pick(["pattern", "Pattern", "Query", "query", "command", "CommandLine", "SearchPath", "url", "Url", "description"], 512)?.trim() || "";
  }
  const firstLine = argText ? argText.split("\n")[0].trim() : "";
  return { name, desc: (firstLine ? `${name} ${firstLine}` : name).slice(0, 80), ...(filePath ? { filePath } : {}) };
}
export function extractAgyTranscriptEvents(file: string, maxBytes = 2 * 1024 * 1024): AgyExtractedEvent[] {
  const tail = readTailLines(file, maxBytes);
  if (!tail) return [];
  const baseMs = Number.isFinite(tail.mtimeMs) && tail.mtimeMs > 0 ? Math.floor(tail.mtimeMs) : Date.now(), out: AgyExtractedEvent[] = [];
  for (let idx = 0; idx < tail.lines.length; idx++) {
    const line = tail.lines[idx].trim(), e = line ? parseObj(line) : undefined;
    if (!e) continue;
    const parsedT = typeof e.created_at === "string" ? Date.parse(e.created_at) : typeof e.t === "number" ? e.t : NaN;
    const t = Number.isFinite(parsedT) ? parsedT : baseMs + idx;
    const lineHash = crypto.createHash("sha256").update(line).digest("hex").slice(0, 16);
    if (e.type === "USER_INPUT") {
      const prompt = extractAgyText(e.content);
      if (prompt) out.push({ key: `agy:${lineHash}:UserPromptSubmit:0`, t, hook_event_name: "UserPromptSubmit", prompt: prompt.slice(0, 8000) });
      continue;
    }
    const calls = asList(e.tool_calls);
    for (let tcIdx = 0; tcIdx < calls.length; tcIdx++) {
      if (!calls[tcIdx] || typeof calls[tcIdx] !== "object") continue;
      const info = parseAgyToolCallInfo(calls[tcIdx] as Record<string, unknown>);
      out.push({ key: `agy:${lineHash}:PostToolUse:${tcIdx}`, t, hook_event_name: "PostToolUse", tool_name: info.name, desc: info.desc, ...(info.filePath ? { file_path: info.filePath } : {}) });
    }
    if (e.status === AGY_STEP_STATUS_WAITING || (typeof e.status === "string" && /WAIT/i.test(e.status))) {
      const waitName = calls.length > 0 && calls[0] && typeof calls[0] === "object" ? parseAgyToolCallInfo(calls[0] as Record<string, unknown>).name : "Waiting on user";
      out.push({ key: `agy:${lineHash}:PermissionRequest:0`, t, hook_event_name: "PermissionRequest", tool_name: waitName });
    }
    if (e.type === "PLANNER_RESPONSE" && !calls.length) {
      const reply = extractAgyText(e.content);
      if (reply) { const clipped = reply.slice(0, 12_000); out.push({ key: `agy:${lineHash}:Stop:0`, t, hook_event_name: "Stop", last_assistant_message: clipped, last_message: clipped.split("\n")[0].slice(0, 160) }); }
    } else if (e.type === "ERROR_MESSAGE" && e.error !== undefined && e.error !== null) {
      const err = typeof e.error === "string" ? e.error.trim() : JSON.stringify(e.error);
      if (err) out.push({ key: `agy:${lineHash}:StopFailure:0`, t, hook_event_name: "StopFailure", error: err.slice(0, 600) });
    }
  }
  return out;
}
export function agyConversationEvents(store: string, id: string, home?: string): AgyExtractedEvent[] {
  const alt = altStore(store), file = agyTranscriptFile(store, id, home) ?? agyTranscriptFile(alt, id, home);
  if (file) { const ev = extractAgyTranscriptEvents(file); if (ev.length) return ev; }
  if ((agyConversationRunning(store, id, home) ?? agyConversationRunning(alt, id, home)) === true) return [];
  const last = agyLastAssistantMessage(store, id, home);
  if (!last) return [];
  const t = agyConversationChanged(store, id, home) ?? agyConversationChanged(alt, id, home) ?? Date.now();
  return [{ key: `agy:fallback:Stop:${id}`, t, hook_event_name: "Stop", last_assistant_message: last, last_message: last.split("\n")[0].slice(0, 160) }];
}

const agyParentRolesCache = new Map<string, { key: string; value: Map<string, { role?: string; type?: string; prompt?: string }> }>();
const agyChildStateCache = new Map<string, { key: string; value: { doing?: string; model?: string } }>();

function parseAgyTimestamp(raw: unknown): number {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : NaN;
  if (typeof raw !== "string" || !raw.trim()) return NaN;
  const s = raw.trim();
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : Date.parse(s.replace(" ", "T"));
}

function unquoteArg(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (!s) return undefined;
  if (s.startsWith('"') && s.endsWith('"')) {
    return tryOr(() => {
      const p = JSON.parse(s);
      return typeof p === "string" ? p.trim() || undefined : s;
    }, s.replace(/^"+|"+$/g, "").trim() || undefined);
  }
  return s;
}

function agyParentSubagentRoles(store: string, parentId: string, home?: string): Map<string, { role?: string; type?: string; prompt?: string }> {
  return cachedTranscriptTail(agyParentRolesCache, store, parentId, home, 2 * 1024 * 1024, AGY_WAIT_CACHE_LIMIT, () => new Map(), (tail) => {
    const roles = new Map<string, { role?: string; type?: string; prompt?: string }>(), pending: { role?: string; type?: string; prompt?: string }[] = [];
    for (const raw of tail.lines) {
      const e = raw.trim() ? parseObj(raw.trim()) : undefined;
      if (!e) continue;
      for (const tc of asList(e.tool_calls)) {
        if (!isObj(tc)) continue;
        const name = String(tc.name ?? tc.tool_name ?? "").trim();
        if (name !== "invoke_subagent") continue;
        const rawArgs = tc.args ?? tc.input ?? tc.arguments;
        const args = isObj(rawArgs) ? rawArgs : typeof rawArgs === "string" ? parseObj(rawArgs) : undefined;
        if (!args) continue;
        const role = unquoteArg(args.Role);
        const type = unquoteArg(args.TypeName);
        const prompt = unquoteArg(args.Prompt)?.split("\n")[0].trim() || undefined;
        pending.push({ role, type, prompt });
      }
      if (typeof e.content === "string" && e.content.includes("Created the following subagent")) {
        const m = /"conversationId"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i.exec(e.content);
        if (m) {
          const entry = pending.shift();
          if (entry) roles.set(m[1], entry);
        }
      }
    }
    return roles;
  });
}

function agyChildTranscriptState(store: string, cid: string, home?: string): { doing?: string; model?: string } {
  return cachedTranscriptTail(agyChildStateCache, store, cid, home, 32 * 1024, AGY_WAIT_CACHE_LIMIT * 2, () => ({}), (tail) => {
    let doing: string | undefined, model: string | undefined;
    for (const raw of tail.lines) {
      const e = raw.trim() ? parseObj(raw.trim()) : undefined;
      if (!e) continue;
      if (typeof e.model === "string" && e.model.trim()) model = e.model.trim();
      const calls = asList(e.tool_calls);
      for (const tc of calls) {
        if (isObj(tc)) doing = parseAgyToolCallInfo(tc).desc;
      }
      if (!calls.length && e.type === "PLANNER_RESPONSE") {
        const text = extractAgyText(e.content);
        if (text) doing = text.split("\n")[0].trim().slice(0, 120);
      }
    }
    return { ...(doing ? { doing } : {}), ...(model ? { model } : {}) };
  });
}

function agySubagentRows(store: string, parentId: string, home?: string): Subagent[] {
  const Db = parentId ? sqlite()?.DatabaseSync : undefined;
  if (!Db) return [];
  const dbFile = path.join(agyStoreDir(store, home), "conversation_summaries.db");
  const stamp = sqliteFileStamp(dbFile);
  if (!stamp) return [];
  const cacheKey = `${dbFile}\0${parentId}`, hit = lruGet(agySubagentsCache, cacheKey);
  if (hit && hit.stamp === stamp) return hit.rows.map((r) => ({ ...r }));
  try {
    const db = new Db(dbFile, { readOnly: true });
    try {
      const cols = new Set((db.prepare("PRAGMA table_info(conversation_summaries)").all() as { name?: string }[]).map((c) => c.name).filter((n): n is string => typeof n === "string"));
      if (!cols.has("conversation_id") || !cols.has("parent_conversation_id")) return [];
      const selectCols = ["conversation_id", "parent_conversation_id", "title", "preview", "agent_name", "step_count", "status", "not_fully_idle", "killed", "last_modified_time", "updated_at", "last_modified"].filter((c) => cols.has(c));
      const stmt = db.prepare(`SELECT ${selectCols.join(", ")} FROM conversation_summaries WHERE parent_conversation_id = ?`);
      const hasStepCount = cols.has("step_count");
      const roles = agyParentSubagentRoles(store, parentId, home);
      const out: Subagent[] = [], seen = new Set<string>([parentId]), queue = [{ pid: parentId, depth: 0 }];
      while (queue.length && out.length < 200) {
        const cur = queue.shift()!;
        if (cur.depth >= 8) continue;
        for (const r of stmt.all(cur.pid) as Record<string, unknown>[]) {
          const cid = typeof r.conversation_id === "string" ? r.conversation_id : "";
          if (!cid || seen.has(cid)) continue;
          seen.add(cid);
          const killed = isFlag(r.killed), notIdle = isFlag(r.not_fully_idle), status = typeof r.status === "string" ? r.status : "";
          const running = !killed && (notIdle || AGY_BUSY_STATUS.test(status)), done = killed || (!running && status !== "");
          const title = typeof r.title === "string" ? r.title.trim() : "", preview = typeof r.preview === "string" ? r.preview.trim() : "";
          const agentName = typeof r.agent_name === "string" ? r.agent_name.trim() : "";
          const meta = roles.get(cid);
          const parsedTs = parseAgyTimestamp(r.last_modified_time ?? r.updated_at ?? r.last_modified);
          const updated = Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : (agyConversationChanged(store, cid, home) ?? agyConversationChanged(altStore(store), cid, home) ?? Date.now());
          const steps = typeof r.step_count === "number" && Number.isFinite(r.step_count) ? r.step_count : 0;
          const child = agyChildTranscriptState(store, cid, home);
          const desc = (title || meta?.role || preview || meta?.prompt || "").slice(0, 120);
          const doing = killed ? "stopped" : done ? (title || child.doing || "finished") : (preview || child.doing || "working");
          out.push({
            id: cid, type: (agentName || meta?.type || "subagent").slice(0, 60), description: desc, done, steps, doing: doing.slice(0, 120),
            known: hasStepCount, updated, ...(child.model ? { model: child.model } : {}), ...(cur.pid !== parentId ? { parentId: cur.pid } : {}), lifecycle: "transcript",
          });
          queue.push({ pid: cid, depth: cur.depth + 1 });
        }
      }
      lruSet(agySubagentsCache, cacheKey, { stamp, rows: out.map((r) => ({ ...r })) }, AGY_WAIT_CACHE_LIMIT);
      return out;
    } finally { db.close(); }
  } catch { return []; }
}

export function agySubagents(store: string, parentId: string, home?: string): Subagent[] {
  const primary = agySubagentRows(store, parentId, home);
  return primary.length ? primary : agySubagentRows(altStore(store), parentId, home);
}

export function agyLastAssistantMessage(store: string, id: string, home?: string): string | undefined {
  const fromTranscript = agySinceLastPrompt(store, id, home)?.output;
  if (fromTranscript) return fromTranscript;
  const file = agyConversationFile(store, id, home) ?? agyConversationFile(altStore(store), id, home), Db = sqlite()?.DatabaseSync;
  if (!file || !Db) return undefined;
  try {
    const db = new Db(file, { readOnly: true });
    try {
      const cols = (db.prepare("PRAGMA table_info(steps)").all() as { name?: string }[]).map((c) => c.name).filter((n): n is string => typeof n === "string");
      const textCols = ["response", "assistant_message", "text", "content", "output", "message", "summary", "payload"].filter((c) => cols.includes(c));
      if (!textCols.length) return undefined;
      const orderCol = cols.includes("step_index") ? "step_index DESC, rowid DESC" : "rowid DESC";
      for (const row of db.prepare(`SELECT ${textCols.join(", ")} FROM steps ORDER BY ${orderCol} LIMIT 25`).all() as Record<string, unknown>[]) {
        for (const c of textCols) {
          const val = row[c];
          if (typeof val !== "string" || !val.trim()) continue;
          const s = val.trim();
          if (s.startsWith("{")) {
            const nested = tryOr(() => {
              const j = JSON.parse(s) as Record<string, unknown>;
              return [j.response, j.text, j.content, j.message].find((x) => typeof x === "string" && x.trim()) as string | undefined;
            }, undefined);
            if (nested) return nested.trim().slice(0, 12_000);
          }
          return s.slice(0, 12_000);
        }
      }
      return undefined;
    } finally { db.close(); }
  } catch { return undefined; }
}

/**
 * Registers Entomatical's Antigravity SessionStart hook (`agy-hook.js`) in `~/.gemini/config/hooks.json`
 * so card launch briefs are injected as hidden system messages instead of prepended to the user's prompt.
 * Never overwrites other hook entries or a malformed hooks.json; returns true only when installed and verified.
 */
export function ensureAntigravityHook(hookFile: string, geminiConfigDir = path.join(os.homedir(), ".gemini", "config")): boolean {
  try {
    if (!hookFile || !fs.existsSync(hookFile)) return false;
    const hooksPath = path.join(geminiConfigDir, "hooks.json");
    let cfg: Record<string, unknown> = {};
    if (fs.existsSync(hooksPath)) {
      const parsed = JSON.parse(fs.readFileSync(hooksPath, "utf8")) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
      cfg = parsed as Record<string, unknown>;
    }
    const desired = {
      SessionStart: [
        { type: "command", command: `node "${hookFile.replace(/\\/g, "/")}"`, timeout: 5 },
      ],
    };
    if (JSON.stringify(cfg.entomatical) === JSON.stringify(desired)) return true;
    fs.mkdirSync(geminiConfigDir, { recursive: true });
    cfg.entomatical = desired;
    writeFileAtomic(hooksPath, JSON.stringify(cfg, null, 2) + "\n");
    return true;
  } catch { return false; }
}
