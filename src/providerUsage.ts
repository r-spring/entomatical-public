/**
 * Grok and Antigravity token counts, sign-in identity and recent totals (F93), read only from files each CLI writes for itself.
 * These local measurements make no provider calls. The separate Grok account quota query is in acp.ts.
 *
 * Grok (CLI 1.0.70): <GROK_HOME>/sessions/<encodeURIComponent(cwd)>/<session>/usage.json is the usage ledger `grok usage` prints,
 * cumulative per session with a per-model split and per-turn rows; inputTokens includes cached and cache-write input.
 * <GROK_HOME>/auth.json holds the signed-in email.
 *
 * Antigravity (agy 1.5.2): ~/.gemini/antigravity-cli/conversations/<id>.db is SQLite. trajectory_metadata_blob names an ACP session's workspace
 * (field 1.1, a file URI; a terminal run's comes from its log) and each gen_metadata row is one model call whose field 1.4 holds 2 fresh input, 3 output (with thinking),
 * 5 cache read and 9 thinking. That layout is undocumented: it was read from agy's own files on 6 November 2026 and checked against
 * the usage agy's ACP server reported for the same prompts. agy records no cache writes and no call times. The signed-in email is
 * agy's "applyAuthResult: email=" log line; the token itself is in the OS keyring.
 *
 * Local token totals cover activity on this machine. Subscription quotas come from the provider.
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import type { Measurement, Tokens } from "./metrics";
import { perPass } from "./sessions";

const CACHE_LIMIT = 512;
function lruGet<K, V>(map: Map<K, V>, key: K): V | undefined {
  const v = map.get(key);
  if (v !== undefined) { map.delete(key); map.set(key, v); }
  return v;
}
function lruSet<K, V>(map: Map<K, V>, key: K, value: V, limit = CACHE_LIMIT): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value!);
}

const zero = (): Tokens => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
const add = (a: Tokens, b: Tokens) => { a.input += b.input; a.cacheRead += b.cacheRead; a.cacheWrite += b.cacheWrite; a.output += b.output; };
const total = (t: Tokens) => t.input + t.cacheRead + t.cacheWrite + t.output;
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
const object = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const DAY = 24 * 3600_000, WEEK = 7 * DAY;

/** Same folder on this OS: Windows paths compare without case and with either slash. */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => { const r = path.resolve(p).replace(/[\\/]+$/, ""); return process.platform === "win32" ? r.replace(/\//g, "\\").toLowerCase() : r; };
  return norm(a) === norm(b);
}

// ---- Grok ----

/** One session's usage.json as Tokens per model, plus its turns' end times and totals. Undefined when unreadable. */
export function grokUsageFile(text: string): { models: Record<string, Tokens>; incomplete: boolean; turns: { at: number; total: number; output: number }[]; at?: number } | undefined {
  let j: any;
  try { j = JSON.parse(text); } catch { return undefined; }
  if (!object(j) || !object(j.session)) return undefined;
  const validCounter = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  const tokens = (u: unknown): Tokens | undefined => {
    if (!object(u) || !validCounter(u.inputTokens) || !validCounter(u.outputTokens)) return undefined;
    const cacheRead = count(u.cachedReadTokens), cacheWrite = count(u.cacheCreationTokens);
    return { input: Math.max(0, u.inputTokens - cacheRead - cacheWrite), cacheRead, cacheWrite, output: u.outputTokens };
  };
  const split = j.session.modelUsage;
  let incomplete = split !== undefined && !object(split);
  const models = new Map<string, Tokens>();
  if (object(split)) {
    for (const [model, usage] of Object.entries(split)) {
      const t = tokens(usage);
      if (t) models.set(model, t);
      else incomplete = true;
    }
  }
  // A valid session aggregate can stand in for a missing split. Never add it to model subtotals.
  if (!models.size) {
    const t = tokens(j.session);
    if (t) models.set(typeof j.session.primaryModelId === "string" ? j.session.primaryModelId : "grok", t);
    else incomplete = true;
  }
  const turns = (Array.isArray(j.turns) ? j.turns : []).filter(object).flatMap((t: any) => {
    const tk = tokens(t), at = Date.parse(t.endedAt);
    return tk && Number.isFinite(at) ? [{ at, total: total(tk), output: tk.output }] : [];
  });
  const at = Date.parse(j.updatedAt);
  return { models: Object.fromEntries(models), incomplete, turns, at: Number.isFinite(at) ? at : undefined };
}

/** The session folders Grok keeps for one working directory (its folder name is the directory, URI-encoded). */
function grokSessionDirs(home: string, cwd: string): string[] {
  const root = path.join(home, "sessions");
  let names: string[] = [];
  try { names = fs.readdirSync(root); } catch { return []; }
  const out: string[] = [];
  for (const name of names) {
    let decoded: string;
    try { decoded = decodeURIComponent(name); } catch { continue; }
    if (!path.isAbsolute(decoded) || !samePath(decoded, cwd)) continue;
    try { for (const s of fs.readdirSync(path.join(root, name), { withFileTypes: true })) if (s.isDirectory()) out.push(path.join(root, name, s.name)); } catch { /* skip */ }
  }
  return out;
}

const grokFiles = new Map<string, { key: string; parsed: ReturnType<typeof grokUsageFile> }>();
function readGrokUsage(file: string) {
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch (e) { if ((e as NodeJS.ErrnoException)?.code === "ENOENT") grokFiles.delete(file); throw e; }
  const key = `${st.mtimeMs}:${st.size}`, hit = lruGet(grokFiles, file);
  if (hit?.key === key) return hit.parsed;
  let text: string;
  try { text = fs.readFileSync(file, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException)?.code === "ENOENT") grokFiles.delete(file); throw e; }
  const parsed = grokUsageFile(text);
  lruSet(grokFiles, file, { key, parsed });
  return parsed;
}

/** `since`: the card's creation; a session last updated a minute or more before it is another's (Antigravity's rule). */
export function grokMeasurement(home: string, cwd: string | undefined, running: boolean, since = 0): Measurement {
  const m: Measurement = { tokens: zero(), complete: false, source: "unknown", models: {}, gaps: [], diagnostics: [] };
  if (!cwd) { m.gaps.push("This card has no worktree yet, so its Grok sessions cannot be found."); return m; }
  const models: Record<string, Tokens> = Object.create(null);
  for (const dir of grokSessionDirs(home, cwd)) {
    const file = path.join(dir, "usage.json");
    let u: ReturnType<typeof grokUsageFile>;
    try { u = readGrokUsage(file); } catch { m.gaps.push(`Grok's usage file could not be read: ${file}`); continue; }
    if (!u) { m.gaps.push(`Grok's usage file could not be parsed: ${file}`); continue; }
    if (u.at !== undefined && u.at < since - 60_000) continue;
    if (u.incomplete) m.gaps.push(`Grok usage has missing or invalid model or session counters (inputTokens, outputTokens): ${file}`);
    if (!Object.keys(u.models).length) continue;
    for (const [model, t] of Object.entries(u.models)) { add((models[model] ??= zero()), t); add(m.tokens, t); }
    if (u.at) m.at = Math.max(m.at ?? 0, u.at);
  }
  if (!Object.keys(models).length) { if (!m.gaps.length) m.gaps.push("Grok has recorded no usage for this card's worktree yet."); return m; }
  m.models = { ...models };
  m.source = "stream";
  m.total = total(m.tokens);
  if (running) m.gaps.push("A turn is still running; Grok adds its tokens when the turn ends.");
  m.complete = !m.gaps.length;
  return m;
}

/** Signed-in state and email of one Grok home. The token in auth.json is never returned or kept. */
export function grokSignIn(home: string): { signedIn: boolean; email?: string } {
  let j: unknown;
  try { j = JSON.parse(fs.readFileSync(path.join(home, "auth.json"), "utf8")); } catch { return { signedIn: false }; }
  if (!object(j)) return { signedIn: false };
  for (const entry of Object.values(j)) {
    if (!object(entry)) continue;
    const has = (k: string) => typeof entry[k] === "string" && entry[k].length > 0;
    if (has("key") || has("refresh_token")) return { signedIn: true, email: has("email") ? entry.email : undefined };
  }
  return { signedIn: false };
}

export interface Recent { day: number; dayOutput: number; week: number; weekOutput: number }
const emptyRecent = (): Recent => ({ day: 0, dayOutput: 0, week: 0, weekOutput: 0 });

/** Tokens every Grok session of this home used on this machine in the last 24 hours and 7 days, by each turn's end time. */
export function grokRecent(home: string, now = Date.now()): Recent {
  const r = emptyRecent(), root = path.join(home, "sessions");
  let cwds: string[] = [];
  try { cwds = fs.readdirSync(root); } catch { return r; }
  for (const c of cwds) {
    let sessions: string[] = [];
    try { sessions = fs.readdirSync(path.join(root, c)); } catch { continue; }
    for (const s of sessions) {
      const file = path.join(root, c, s, "usage.json");
      try {
        if (fs.statSync(file).mtimeMs < now - WEEK) continue;
        for (const t of readGrokUsage(file)?.turns ?? []) {
          if (t.at < now - WEEK) continue;
          r.week += t.total; r.weekOutput += t.output;
          if (t.at >= now - DAY) { r.day += t.total; r.dayOutput += t.output; }
        }
      } catch { /* not a session folder, or no usage yet */ }
    }
  }
  return r;
}

// ---- Antigravity ----

export const AGY_DIR = path.join(os.homedir(), ".gemini", "antigravity-cli");

type Fields = Map<number, (number | Uint8Array | null)[]>;
/** Decode varints and length-delimited fields. Mark fixed-width fields present without decoding their values. */
export function protoFields(b: Uint8Array): Fields {
  const out: Fields = new Map();
  let i = 0;
  const varint = () => {
    let r = 0, s = 0, x: number;
    do { if (i >= b.length || s > 63) throw new Error("bad varint"); x = b[i++]; r += (x & 0x7f) * 2 ** s; s += 7; } while (x & 0x80);
    return r;
  };
  while (i < b.length) {
    const key = varint(), field = Math.floor(key / 8), type = key % 8;
    if (!field) throw new Error("field 0");
    let v: number | Uint8Array | null;
    if (type === 0) v = varint();
    else if (type === 2) { const n = varint(); if (i + n > b.length) throw new Error("truncated field"); v = b.subarray(i, i + n); i += n; }
    else if (type === 1 || type === 5) { i += type === 1 ? 8 : 4; if (i > b.length) throw new Error("truncated field"); v = null; }
    else throw new Error(`wire type ${type}`);
    const list = out.get(field);
    if (list) list.push(v); else out.set(field, [v]);
  }
  return out;
}
function sub(f: Fields | undefined, n: number): Fields | undefined {
  const v = f?.get(n)?.[0];
  if (v === undefined) return undefined;
  if (!(v instanceof Uint8Array)) throw new Error("Invalid call metadata");
  return protoFields(v);
}
function num(f: Fields, n: number): number {
  const v = f.get(n)?.[0];
  if (v === undefined) return 0; // omitted protobuf scalar
  if (typeof v !== "number" || !Number.isSafeInteger(v)) throw new Error("Invalid token counter");
  return v;
}

/** One gen_metadata row (one model call) as Tokens; undefined when the row has no usage record. */
export function agyCallTokens(blob: Uint8Array): Tokens | undefined {
  const u = sub(sub(protoFields(blob), 1), 4);
  return u ? { input: num(u, 2), cacheRead: num(u, 5), cacheWrite: 0, output: num(u, 3) } : undefined;
}
/** The workspace folders a trajectory_metadata_blob row names (file URIs turned into paths). */
export function agyWorkspaces(blob: Uint8Array): string[] {
  const out: string[] = [];
  for (const w of protoFields(blob).get(1) ?? []) {
    if (!(w instanceof Uint8Array)) continue;
    for (const uri of protoFields(w).get(1) ?? []) {
      if (!(uri instanceof Uint8Array)) continue;
      try { out.push(fileURLToPath(Buffer.from(uri).toString("utf8"))); } catch { /* not a file URI */ }
    }
  }
  return out;
}

interface Conversation { workspaces: string[]; tokens?: Tokens; calls: number; unreadableRows: number; readFailed?: boolean; changed: number }
const conversations = new Map<string, { key: string; c: Conversation }>();
let sqliteModule: any;
/** node:sqlite ships with the Node inside VS Code 1.10x and VSCodium (Node 24.21 there on 6 November 2026); older hosts have none. */
export function sqlite(): any {
  if (sqliteModule === undefined) { try { sqliteModule = require("node:sqlite"); } catch { sqliteModule = null; } }
  return sqliteModule;
}
function readConversation(file: string, needTokens = true): Conversation {
  let changed = 0, key = "";
  try {
    const st = fs.statSync(file);
    changed = st.mtimeMs;
    key = `${st.mtimeMs}:${st.size};`;
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") conversations.delete(file);
    throw e;
  }
  try {
    const st = fs.statSync(file + "-wal");
    changed = Math.max(changed, st.mtimeMs);
    key += `${st.mtimeMs}:${st.size};`;
  } catch { /* no WAL */ }
  const hit = lruGet(conversations, file);
  if (hit?.key === key && (!needTokens || hit.c.tokens !== undefined)) return hit.c;
  const db = new (sqlite().DatabaseSync)(file, { readOnly: true });
  try {
    let workspaces: string[];
    if (hit?.key === key) {
      workspaces = hit.c.workspaces;
    } else {
      const ws = new Set<string>();
      // One row at a time (a conversation holds hundreds of ~80 KB rows); a row that does not decode is skipped, not the conversation.
      for (const row of db.prepare("SELECT data FROM trajectory_metadata_blob").iterate()) {
        try { if (row.data) for (const w of agyWorkspaces(row.data)) ws.add(w); } catch { /* skip row */ }
      }
      workspaces = [...ws];
    }
    if (!needTokens) {
      const c: Conversation = { workspaces, calls: 0, unreadableRows: 0, changed };
      lruSet(conversations, file, { key, c });
      return c;
    }
    const tokens = zero();
    let calls = 0, unreadableRows = 0, readFailed = false;
    try {
      for (const row of db.prepare("SELECT data FROM gen_metadata").iterate()) {
        try {
          if (!(row.data instanceof Uint8Array)) throw new Error("Expected a call metadata blob");
          const t = agyCallTokens(row.data);
          if (t) { add(tokens, t); calls++; }
        } catch { unreadableRows++; }
      }
    } catch { readFailed = true; }
    const c: Conversation = { workspaces, tokens, calls, unreadableRows, ...(readFailed ? { readFailed: true } : {}), changed };
    if (!readFailed) lruSet(conversations, file, { key, c });
    return c;
  } finally { db.close(); }
}
/**
 * agy's own last-change time per conversation (conversation_summaries.db). File times are no use for that: agy's search indexer opens
 * every conversation at startup, which touches their files (6 November 2026: October conversations read as changed that day).
 */
function summaryTimes(root: string): Map<string, number> {
  const times = new Map<string, number>();
  try {
    const db = new (sqlite().DatabaseSync)(path.join(root, "conversation_summaries.db"), { readOnly: true });
    try {
      for (const r of db.prepare("SELECT conversation_id, last_modified_time FROM conversation_summaries").iterate()) {
        const at = Date.parse(String(r.last_modified_time).replace(" ", "T").replace(/(\.\d{3})\d*/, "$1")); // "2026-11-07 04:19:13.190991323+00:00"
        if (r.conversation_id && at) times.set(String(r.conversation_id), at);
      }
    } finally { db.close(); }
  } catch { /* no index: file times are used */ }
  return times;
}
const scans = new Map<string, { at: number; files: { file: string; at: number }[] }>();
/** The conversation files changed at or after `since`, newest first. The folder holds hundreds, so a scan is reused for 15 s. */
function recentConversations(since: number, dir = path.join(AGY_DIR, "conversations")): { file: string; at: number }[] {
  let scan = scans.get(dir);
  if (!scan || Date.now() - scan.at > 15_000) {
    let names: string[] = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".db")); } catch { names = []; }
    const times = summaryTimes(path.dirname(dir));
    const files = names.map((n) => {
      const file = path.join(dir, n), known = times.get(n.slice(0, -3));
      if (known !== undefined) return { file, at: known };
      let at = 0; // not summarized yet: the file's own time
      for (const f of [file, file + "-wal"]) { try { at = Math.max(at, fs.statSync(f).mtimeMs); } catch { /* none */ } }
      return { file, at };
    });
    lruSet(scans, dir, scan = { at: Date.now(), files: files.sort((a, b) => b.at - a.at) }, 32);
  }
  return scan.files.filter((f) => f.at >= since);
}

/**
 * The conversations agy's terminal runs in `cwd` started. Their files name no workspace (agy 1.5.2, 6 November 2026: only ACP sessions
 * fill trajectory_metadata_blob), but each run's log names its folder ("CLI store manager for workspace <dir>") and then every
 * conversation it created. cache/last_conversations.json keeps the newest per folder, in case the log is gone.
 */
interface RunLogEntry { identity: string; size: number; mtimeMs: number; offset: number; tail: string; workspace?: string; ids: string[] }
const runLogs = new Map<string, RunLogEntry>();
const RUN_LOG_CHUNK = 64 * 1024;
const RUN_LOG_MAX_SCAN = 8 << 20;

const readLastConversations = perPass((root: string): Record<string, string> => {
  try {
    const last = JSON.parse(fs.readFileSync(path.join(root, "cache", "last_conversations.json"), "utf8"));
    return object(last) ? last as Record<string, string> : {};
  } catch { return {}; }
});
const listCliLogs = perPass((logs: string): string[] => {
  try { return fs.readdirSync(logs).filter((n) => n.startsWith("cli-") && n.endsWith(".log")); } catch { return []; }
});

function scanRunLog(file: string, st: fs.Stats): RunLogEntry {
  const identity = `${st.dev}:${st.ino}`;
  let hit = lruGet(runLogs, file);
  if (hit && hit.identity === identity && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit;
  if (!hit || hit.identity !== identity || st.size < hit.offset || (st.size === hit.offset && st.mtimeMs !== hit.mtimeMs)) {
    hit = { identity, size: 0, mtimeMs: 0, offset: 0, tail: "", ids: [] };
  }
  const limit = Math.min(st.size, RUN_LOG_MAX_SCAN);
  if (hit.offset < limit) {
    let fd: number | undefined;
    try {
      fd = fs.openSync(file, "r");
      const chunk = Buffer.alloc(Math.min(RUN_LOG_CHUNK, limit - hit.offset));
      const seenIds = new Set(hit.ids);
      let pos = hit.offset;
      let tail = hit.tail;
      const wsRe = /store manager for workspace (.+?)\r?$/;
      const convRe = /Created conversation ([0-9a-f-]{36})/g;
      const scanLine = (line: string) => {
        if (!hit!.workspace) {
          const m = wsRe.exec(line);
          if (m) hit!.workspace = m[1];
        }
        if (line.includes("Created conversation ")) {
          convRe.lastIndex = 0;
          for (let m; (m = convRe.exec(line)); ) {
            if (!seenIds.has(m[1])) { seenIds.add(m[1]); hit!.ids.push(m[1]); }
          }
        }
      };
      while (pos < limit) {
        const count = fs.readSync(fd, chunk, 0, Math.min(chunk.length, limit - pos), pos);
        if (!count) break;
        pos += count;
        const text = tail + chunk.subarray(0, count).toString("utf8");
        const lines = text.split("\n");
        tail = lines.pop() ?? "";
        for (const line of lines) scanLine(line);
        if (tail.length > 4096) { scanLine(tail); tail = tail.slice(-256); }
      }
      if (pos >= st.size && tail) scanLine(tail);
      hit.offset = pos;
      hit.tail = tail;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") runLogs.delete(file);
      throw e;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  hit.size = st.size;
  hit.mtimeMs = st.mtimeMs;
  lruSet(runLogs, file, hit);
  return hit;
}

function agyRunConversations(cwd: string, since: number, root: string): string[] {
  const ids = new Set<string>();
  for (const [dir, id] of Object.entries(readLastConversations(root))) if (typeof id === "string" && samePath(dir, cwd)) ids.add(id);
  const logs = path.join(root, "log");
  for (const n of listCliLogs(logs)) {
    const file = path.join(logs, n);
    try {
      const st = fs.statSync(file);
      if (st.mtimeMs < since) continue;
      const hit = scanRunLog(file, st);
      if (hit.workspace && samePath(hit.workspace, cwd)) for (const id of hit.ids) ids.add(id);
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") runLogs.delete(file);
      /* unreadable log: skipped */
    }
  }
  return [...ids];
}

export const AGY_NO_CACHE_WRITES = "Antigravity records no cache writes; input, cache read and output come from its own conversation files.";
export function antigravityMeasurement(cwd: string | undefined, since: number, running: boolean, model: string, dir?: string): Measurement {
  const m: Measurement = { tokens: zero(), complete: false, source: "unknown", models: {}, gaps: [], diagnostics: [] };
  if (!cwd) { m.gaps.push("This card has no worktree yet, so its Antigravity conversations cannot be found."); return m; }
  if (!sqlite()) { m.gaps.push("This editor's Node has no SQLite module, so Antigravity's conversation files cannot be read."); return m; }
  let found = 0;
  const folder = dir ?? path.join(AGY_DIR, "conversations");
  const runs = new Set(agyRunConversations(cwd, since - 60_000, path.dirname(folder)).map((id) => path.join(folder, id + ".db")).filter((f) => fs.existsSync(f)));
  for (const file of new Set([...runs, ...recentConversations(since - 60_000, dir).map((f) => f.file)])) {
    const inRuns = runs.has(file);
    let c: Conversation;
    try {
      c = readConversation(file, inRuns);
      if (!inRuns) {
        if (!c.workspaces.some((w) => samePath(w, cwd))) continue;
        c = readConversation(file, true);
      }
    } catch {
      if (inRuns) m.gaps.push(`An Antigravity conversation file could not be read: ${file}`);
      continue;
    }
    if (c.readFailed) m.gaps.push(`Antigravity call records could not be read from ${path.basename(file)}.`);
    if (c.unreadableRows) m.gaps.push(`Antigravity conversation ${path.basename(file)} has unreadable call rows: ${c.unreadableRows}.`);
    if (!c.calls || !c.tokens) continue;
    found++;
    add((m.models[model] ??= zero()), c.tokens); add(m.tokens, c.tokens);
    m.at = Math.max(m.at ?? 0, c.changed);
  }
  if (!found) { if (!m.gaps.length) m.gaps.push("Antigravity has recorded no usage for this card's worktree yet."); return m; }
  m.source = "stream";
  m.total = total(m.tokens);
  m.gaps.push(AGY_NO_CACHE_WRITES);
  if (running) m.gaps.push("A turn is still running; Antigravity adds each model call's tokens as it ends.");
  m.complete = m.gaps.length === 1;
  return m;
}

/**
 * Tokens of the Antigravity conversations on this machine last changed within 24 hours and 7 days: each conversation's whole total,
 * as agy records no call times (the row says "conversations active in"). The first read decodes the week's conversations; later
 * reads decode only files that changed.
 */
export function antigravityRecent(now = Date.now(), dir?: string): Recent {
  const r = emptyRecent();
  if (!sqlite()) return r;
  for (const { file, at } of recentConversations(now - WEEK, dir)) {
    try {
      const c = readConversation(file, true);
      if (!c.tokens) continue;
      const t = total(c.tokens);
      r.week += t; r.weekOutput += c.tokens.output;
      if (at >= now - DAY) { r.day += t; r.dayOutput += c.tokens.output; }
    } catch { /* unreadable conversation: left out */ }
  }
  return r;
}

const signInLogs = new Map<string, { key: string; email: string | null }>();
const SIGN_IN_CHUNK = 64 * 1024;
const SIGN_IN_OVERLAP = 256;
const SIGN_IN_MAX_SCAN = 4 << 20;

function scanLogSignIn(file: string, size: number): string | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const minStart = Math.max(0, size - SIGN_IN_MAX_SCAN);
    const buf = Buffer.alloc(Math.min(SIGN_IN_CHUNK + SIGN_IN_OVERLAP, Math.max(1, size - minStart)));
    const re = /applyAuthResult: email=([^\s,]+)/g;
    for (let end = size; end > minStart; ) {
      const start = Math.max(minStart, end - SIGN_IN_CHUNK);
      const readEnd = Math.min(size, end + SIGN_IN_OVERLAP);
      const count = fs.readSync(fd, buf, 0, Math.min(buf.length, readEnd - start), start);
      if (count > 0) {
        const text = buf.subarray(0, count).toString("utf8");
        if (text.includes("applyAuthResult: email=")) {
          re.lastIndex = 0;
          let last: string | undefined;
          for (let m; (m = re.exec(text)); ) last = m[1];
          if (last) return last;
        }
      }
      end = start;
    }
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * The email of agy's latest sign-in, from the newest of its logs that records one, and when that log was last written.
 * agy also logs "You are not logged into Antigravity." at startup in sessions that then sign in, so that line is not read as signed out.
 */
export function antigravitySignIn(dir = path.join(AGY_DIR, "log")): { email?: string; at?: number } {
  let files: { file: string; at: number; size: number }[] = [];
  try {
    files = fs.readdirSync(dir).filter((n) => n.endsWith(".log")).flatMap((n) => {
      try { const st = fs.statSync(path.join(dir, n)); return st.isFile() ? [{ file: path.join(dir, n), at: st.mtimeMs, size: st.size }] : []; } catch { return []; }
    });
  } catch { return {}; }
  for (const f of files.sort((a, b) => b.at - a.at).slice(0, 40)) {
    const key = `${f.at}:${f.size}`;
    const hit = lruGet(signInLogs, f.file);
    if (hit?.key === key) {
      if (hit.email !== null) return { email: hit.email, at: f.at };
      continue;
    }
    let email: string | null;
    try {
      email = f.size > 0 ? scanLogSignIn(f.file, f.size) : null;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") signInLogs.delete(f.file);
      continue;
    }
    lruSet(signInLogs, f.file, { key, email });
    if (email !== null) return { email, at: f.at };
  }
  return {};
}
