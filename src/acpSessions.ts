// Found Grok and Antigravity sessions: ones running in a repo that the board did not start (Claude's are in sessions.ts, Codex's in codex.ts).
// Linux only, through /proc, like Codex. A live session holds its own session file open (seen 28 November 2026, grok 1.0.92 and agy 1.5):
// Grok <GROK_HOME>/sessions/<cwd>/<id>/events.jsonl, for its terminal and `grok agent stdio` (the Grok editor extension's panel);
// agy <data dir>/conversations/<id>.db, where the data dir is ~/.gemini/antigravity-cli for agy's terminal and `agy acp`, and
// ~/.gemini/antigravity for the hub (`agy --hub`) that the Antigravity editor extension's panel runs.
import * as fs from "fs";
import * as path from "path";
import type { Status } from "./board";
import { AGY_BUSY_STATUS, agyConversationFileWaiting, agyRunningAncestors } from "./agyStore";
import { normalFolder } from "./providerPanel";
import { samePath, sqlite } from "./providerUsage";
import { inRepo, LiveSession } from "./sessions";

/** Processes this extension host started (ACP runs and card terminals). Their sessions are the board's own, never found ones. */
export const ownPids = new Set<number>();

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const GROK_FILE = new RegExp(`/sessions/[^/]+/(${ID})/events\\.jsonl$`), AGY_FILE = new RegExp(`/conversations/(${ID})\\.db$`);
const read = (file: string) => { try { return fs.readFileSync(file, "utf8"); } catch { return ""; } };
const json = (file: string): any => { try { return JSON.parse(read(file)); } catch { return undefined; } };
const parent = (dir: string) => { const stat = read(path.join(dir, "stat")); return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1] ?? 0) || 0; }; // a comm may hold ") "

/** The process or one of its parents is in ownPids: the board's own `grok` may run under a wrapper script. */
function owned(procDir: string, pid: number): boolean {
  for (let p = pid, hops = 0; p > 1 && hops < 6; p = parent(path.join(procDir, String(p))), hops++) if (ownPids.has(p)) return true;
  return false;
}

interface AcpOpenFile { pid: number; cwd: string; provider: "grok" | "antigravity"; id: string; file: string }

/** Every Grok or Antigravity session file a process in this repo holds open, one per process and session. */
export function acpOpenFiles(repo: string, procDir = "/proc"): AcpOpenFile[] {
  if (process.platform !== "linux") return [];
  let pids: string[];
  try { pids = fs.readdirSync(procDir).filter((n) => /^[1-9]\d*$/.test(n)); } catch { return []; }
  const out: AcpOpenFile[] = [];
  for (const pid of pids) {
    const dir = path.join(procDir, pid), comm = read(path.join(dir, "comm")).trim();
    const provider = comm.startsWith("grok") ? "grok" : comm === "agy" ? "antigravity" : undefined; // grok's comm is its build, e.g. grok-1.0.92-lin
    if (!provider) continue;
    let cwd: string, fds: string[];
    try { cwd = fs.readlinkSync(path.join(dir, "cwd")); fds = fs.readdirSync(path.join(dir, "fd")); } catch { continue; }
    if (!inRepo(repo, cwd) || owned(procDir, Number(pid))) continue;
    const seen = new Set<string>();
    for (const fd of fds) {
      let file: string;
      try { file = fs.readlinkSync(path.join(dir, "fd", fd)); } catch { continue; } // closed during the scan
      const id = (provider === "grok" ? GROK_FILE : AGY_FILE).exec(file)?.[1];
      if (id && !seen.has(id)) { seen.add(id); out.push({ pid: Number(pid), cwd, provider, id, file }); }
    }
  }
  return out;
}

const FIRST_PROMPT_CHUNK = 64 * 1024;
const FIRST_PROMPT_MAX_SCAN = 16 * 1024 * 1024;
const FIRST_PROMPT_MAX_LINE = 4 * 1024 * 1024;

function parseGrokPromptLine(line: string): string | undefined {
  if (!line.includes('"prompt_index"')) return undefined;
  let j: any;
  try { j = JSON.parse(line); } catch { return undefined; }
  if (j?.type !== "user" || j.prompt_index === undefined) return undefined;
  const parts = typeof j.content === "string" ? [j.content] : Array.isArray(j.content) ? j.content.map((c: any) => (typeof c?.text === "string" ? c.text : "")) : [];
  const prompt = parts.join("\n").replace(/^\s*<user_query>\s*/, "").replace(/\s*<\/user_query>\s*$/, "").trim();
  return prompt || undefined;
}

/** The first prompt of a Grok session (its chat_history.jsonl): the first user entry Grok numbered, without its <user_query> tags. */
function grokFirstPrompt(history: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(history, "r");
    const size = Math.min(fs.fstatSync(fd).size, FIRST_PROMPT_MAX_SCAN);
    if (!size) return undefined;
    const chunk = Buffer.alloc(Math.min(FIRST_PROMPT_CHUNK, size));
    let position = 0;
    let fragments: Buffer[] = [];
    let fragmentBytes = 0;
    let skipping = false;
    while (position < size) {
      const count = fs.readSync(fd, chunk, 0, Math.min(chunk.length, size - position), position);
      if (!count) break;
      position += count;
      const slice = chunk.subarray(0, count);
      let start = 0;
      for (let end = slice.indexOf(10); end >= 0; end = slice.indexOf(10, start)) {
        const piece = slice.subarray(start, end);
        start = end + 1;
        if (skipping) { skipping = false; continue; }
        let record: Buffer;
        if (fragments.length) {
          fragments.push(piece);
          record = Buffer.concat(fragments);
          fragments = [];
          fragmentBytes = 0;
        } else {
          record = piece;
        }
        const prompt = parseGrokPromptLine(record.toString("utf8"));
        if (prompt) return prompt;
      }
      if (start < count && !skipping) {
        const rem = slice.subarray(start);
        if (fragmentBytes + rem.length > FIRST_PROMPT_MAX_LINE) {
          fragments = [];
          fragmentBytes = 0;
          skipping = true;
        } else {
          fragments.push(Buffer.from(rem));
          fragmentBytes += rem.length;
        }
      }
    }
    if (!skipping && fragments.length) {
      const prompt = parseGrokPromptLine(Buffer.concat(fragments).toString("utf8"));
      if (prompt) return prompt;
    }
    return undefined;
  } catch { return undefined; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

const GROK_STATUS_CACHE_LIMIT = 256;
const grokStatusCache = new Map<string, { stamp: string; status: Status }>();
const grokEventCache = new Map<string, { stamp: string; result?: { status: Status; interrupted?: boolean }; pendingPermAt?: number }>();

const GROK_ACTIVE_EVENTS = new Set(["turn_started", "loop_started", "tool_started", "tool_completed", "first_token", "permission_resolved", "phase_changed"]);
const GROK_WAITING_TOOLS = new Set(["ask_user_question", "ask_question", "exit_plan_mode"]);
const GROK_PERM_WAIT_MS = 250;

/**
 * Turn status from Grok's `events.jsonl` (`turn_started`, `permission_requested`, `phase_changed`, `turn_ended`).
 * Returns `undefined` when the file is missing, empty, or contains no turn lifecycle events yet.
 */
export function grokEventStatus(eventsFile: string, now = Date.now()): { status: Status; interrupted?: boolean } | undefined {
  let st: fs.Stats;
  try {
    st = fs.statSync(eventsFile);
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") grokEventCache.delete(eventsFile);
    return undefined;
  }
  if (!st.size) return undefined;
  const stamp = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}`;
  const hit = grokEventCache.get(eventsFile);
  if (hit && hit.stamp === stamp) {
    grokEventCache.delete(eventsFile);
    grokEventCache.set(eventsFile, hit);
    if (hit.pendingPermAt !== undefined) return { status: now - hit.pendingPermAt > GROK_PERM_WAIT_MS ? "needs-input" : "running" };
    return hit.result;
  }
  let fd: number | undefined;
  try {
    fd = fs.openSync(eventsFile, "r");
    const size = fs.fstatSync(fd).size, n = Math.min(size, 1 << 20), buf = Buffer.alloc(n);
    const count = n ? fs.readSync(fd, buf, 0, n, size - n) : 0;
    const lines = buf.subarray(0, count).toString("utf8").trimEnd().split("\n");
    const start = n < size ? 1 : 0; // first line may be cut mid-record when reading a tail slice
    let result: { status: Status; interrupted?: boolean } | undefined;
    let pendingPermAt: number | undefined;
    for (let i = lines.length - 1; i >= start; i--) {
      if (!lines[i]) continue;
      let j: any;
      try { j = JSON.parse(lines[i]); } catch { continue; }
      const type = typeof j?.type === "string" ? j.type : "";
      if (type === "turn_ended") {
        const interrupted = j.outcome === "interrupted" || j.outcome === "error";
        result = { status: "review", ...(interrupted ? { interrupted: true } : {}) };
        break;
      }
      if (type === "phase_changed" && j.phase === "permission_prompt") {
        // permission_prompt phase fires only when a permission UI is actually waiting on the user.
        result = { status: "needs-input" };
        break;
      }
      if (type === "permission_requested") {
        const at = typeof j.ts === "string" ? Date.parse(j.ts) : NaN;
        pendingPermAt = Number.isFinite(at) ? at : st.mtimeMs;
        result = { status: now - pendingPermAt > GROK_PERM_WAIT_MS ? "needs-input" : "running" };
        break;
      }
      if (type === "tool_started" && GROK_WAITING_TOOLS.has(String(j.tool_name ?? j.tool ?? j.name ?? ""))) {
        result = { status: "needs-input" };
        break;
      }
      if (GROK_ACTIVE_EVENTS.has(type)) {
        result = { status: "running" };
        break;
      }
    }
    if (grokEventCache.has(eventsFile)) grokEventCache.delete(eventsFile);
    grokEventCache.set(eventsFile, { stamp, result, pendingPermAt });
    while (grokEventCache.size > GROK_STATUS_CACHE_LIMIT) grokEventCache.delete(grokEventCache.keys().next().value!);
    return result;
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") grokEventCache.delete(eventsFile);
    return undefined;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function grokSessionDirs(grokHome: string, cwd: string, platform: NodeJS.Platform = process.platform): string[] {
  const sessionsRoot = path.join(grokHome, "sessions");
  const want = normalFolder(cwd, platform);
  const dirs: string[] = [];
  const exact = path.join(sessionsRoot, encodeURIComponent(cwd));
  try {
    if (fs.statSync(exact).isDirectory()) dirs.push(exact);
  } catch { /* check case-folded/normalized variants below */ }
  if (!dirs.length) {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(sessionsRoot, { withFileTypes: true }); } catch { return []; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      let decoded: string;
      try { decoded = decodeURIComponent(e.name); } catch { continue; }
      if (normalFolder(decoded, platform) === want) dirs.push(path.join(sessionsRoot, e.name));
    }
  }
  return dirs;
}

function newestGrokSessionFile(grokHome: string, cwd: string, fileName: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const dirs = grokSessionDirs(grokHome, cwd, platform);
  let newestFile: string | undefined, newestMtime = -1;
  for (const dir of dirs) {
    let sessions: fs.Dirent[];
    try { sessions = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const s of sessions) {
      if (!s.isDirectory()) continue;
      const candidate = path.join(dir, s.name, fileName);
      try {
        const st = fs.statSync(candidate);
        if (st.isFile() && st.size > 0 && st.mtimeMs > newestMtime) { newestMtime = st.mtimeMs; newestFile = candidate; }
      } catch { /* missing file */ }
    }
  }
  return newestFile;
}

/**
 * Latest turn status for a Grok interactive terminal running in `cwd` under `grokHome`, from its newest `events.jsonl`.
 * Returns `undefined` when no matching session with turn lifecycle events exists yet.
 */
export function grokTerminalStatus(grokHome: string, cwd: string, platform: NodeJS.Platform = process.platform, now = Date.now()): { status: Status; interrupted?: boolean } | undefined {
  const newestFile = newestGrokSessionFile(grokHome, cwd, "events.jsonl", platform);
  return newestFile ? grokEventStatus(newestFile, now) : undefined;
}

/** Latest assistant reply text from a Grok session's `chat_history.jsonl` for `cwd`. Returns `undefined` if unavailable. */
export function grokLastAssistantMessage(grokHome: string, cwd: string, platform: NodeJS.Platform = process.platform, currentTurnOnly = false): string | undefined {
  const history = newestGrokSessionFile(grokHome, cwd, "chat_history.jsonl", platform);
  return grokHistoryTail(history, "assistant", currentTurnOnly);
}

/** The most recent user turn of the bound conversation. An unknown or missing history cannot acknowledge a send. */
export function grokLastUserPrompt(grokHome: string, cwd: string, session: string | undefined, includeIndex = false): string | undefined {
  if (!session || !/^[a-zA-Z0-9_-]+$/.test(session)) return undefined;
  for (const dir of grokSessionDirs(grokHome, cwd)) {
    const prompt = grokHistoryTail(path.join(dir, session, "chat_history.jsonl"), "user", false, includeIndex);
    if (prompt) return prompt;
  }
  return undefined;
}

function grokHistoryTail(history: string | undefined, role: "user" | "assistant", currentTurnOnly: boolean, includeIndex = false): string | undefined {
  if (!history) return undefined;
  let fd: number | undefined;
  try {
    fd = fs.openSync(history, "r");
    const size = fs.fstatSync(fd).size;
    if (!size) return undefined;
    const n = Math.min(size, 1 << 20), buf = Buffer.alloc(n);
    const count = fs.readSync(fd, buf, 0, n, size - n);
    const lines = buf.subarray(0, count).toString("utf8").trimEnd().split("\n");
    const start = n < size ? 1 : 0;
    for (let i = lines.length - 1; i >= start; i--) {
      if (!lines[i]) continue;
      if (role === "user") {
        const prompt = parseGrokPromptLine(lines[i]);
        if (prompt) return includeIndex ? JSON.stringify([JSON.parse(lines[i]).prompt_index, prompt]) : prompt;
        continue;
      }
      let j: any;
      try { j = JSON.parse(lines[i]); } catch { continue; }
      if (currentTurnOnly && (j?.type !== "assistant" || j.tool_calls?.length)) return undefined;
      if (j?.type !== "assistant") continue;
      const parts = typeof j.content === "string" ? [j.content]
        : Array.isArray(j.content) ? j.content.map((c: any) => (typeof c?.text === "string" ? c.text : "")) : [];
      const text = parts.join("\n").trim();
      if (text) return currentTurnOnly ? text : text.slice(0, 12_000);
      if (currentTurnOnly) return undefined;
    }
    return undefined;
  } catch { return undefined; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

/**
 * A Grok session's card status: prefers `events.jsonl` turn lifecycle events when present, falling back to `chat_history.jsonl`
 * (Review after an answer with no tool call, else Running).
 */
function grokStatus(history: string, eventsFile?: string): Status {
  const fromEvents = eventsFile ? grokEventStatus(eventsFile)?.status : undefined;
  if (fromEvents) return fromEvents;
  let st: fs.Stats;
  try {
    st = fs.statSync(history);
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") grokStatusCache.delete(history);
    return "running";
  }
  const stamp = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}`;
  const hit = grokStatusCache.get(history);
  if (hit && hit.stamp === stamp) {
    grokStatusCache.delete(history);
    grokStatusCache.set(history, hit);
    return hit.status;
  }
  let fd: number | undefined;
  try {
    fd = fs.openSync(history, "r");
    const size = fs.fstatSync(fd).size, n = Math.min(size, 1 << 20), buf = Buffer.alloc(n);
    const count = n ? fs.readSync(fd, buf, 0, n, size - n) : 0;
    const lines = buf.subarray(0, count).toString("utf8").trimEnd().split("\n"), last = lines.length > 1 || n === size ? lines.at(-1) : undefined;
    const j = last ? JSON.parse(last) : undefined;
    const status: Status = j?.type === "assistant" && !j.tool_calls?.length ? "review" : "running";
    if (grokStatusCache.has(history)) grokStatusCache.delete(history);
    grokStatusCache.set(history, { stamp, status });
    while (grokStatusCache.size > GROK_STATUS_CACHE_LIMIT) grokStatusCache.delete(grokStatusCache.keys().next().value!);
    return status;
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") grokStatusCache.delete(history);
    return "running";
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

type AgySummary = { title: string; preview: string; status: string; notFullyIdle?: boolean; killed?: boolean; childRunning?: boolean };

function agySummaries(conversations: string[]): Map<string, AgySummary> {
  const out = new Map<string, AgySummary>();
  const Db = sqlite()?.DatabaseSync;
  if (!Db || !conversations.length) return out;
  const byDb = new Map<string, { file: string; id: string }[]>();
  for (const file of conversations) {
    const dbPath = path.join(path.dirname(path.dirname(file)), "conversation_summaries.db");
    let group = byDb.get(dbPath);
    if (!group) byDb.set(dbPath, group = []);
    group.push({ file, id: path.basename(file, ".db") });
  }
  for (const [dbPath, items] of byDb) {
    try {
      const db = new Db(dbPath, { readOnly: true });
      try {
        const busyAncestors = agyRunningAncestors(db);
        let stmt: ReturnType<typeof db.prepare>;
        try { stmt = db.prepare("SELECT title, preview, status, not_fully_idle, killed FROM conversation_summaries WHERE conversation_id = ?"); }
        catch { stmt = db.prepare("SELECT title, preview, status FROM conversation_summaries WHERE conversation_id = ?"); }
        for (const { file, id } of items) {
          const r = stmt.get(id);
          if (r) out.set(file, {
            title: String(r.title ?? ""), preview: String(r.preview ?? ""), status: String(r.status ?? ""),
            notFullyIdle: r.not_fully_idle === 1 || r.not_fully_idle === true,
            killed: r.killed === 1 || r.killed === true,
            childRunning: busyAncestors.has(id),
          });
        }
      } finally { db.close(); }
    } catch { /* unreadable or missing summary DB */ }
  }
  return out;
}

/** agy's own summary of a conversation (conversation_summaries.db beside its conversations folder), or undefined before agy wrote one. */
function agySummary(conversation: string): { title: string; preview: string; status: string } | undefined {
  return agySummaries([conversation]).get(conversation);
}

/**
 * A found card's prompt. Grok: its first prompt. Antigravity: agy's preview, which is the first prompt until agy titles the
 * conversation and then the title (agy keeps the prompt itself only inside undocumented protobuf step rows).
 */
export function acpFirstPrompt(provider: "grok" | "antigravity", transcript: string): string | undefined {
  if (provider === "grok") return grokFirstPrompt(transcript);
  const s = agySummary(transcript);
  return s?.preview || s?.title || undefined;
}

/** Live Grok and Antigravity sessions in this repo that the board did not start, with the account each belongs to. */
export function liveAcpSessions(repo: string, accounts: { name: string; configDir?: string; provider?: string }[] = [], procDir = "/proc"): LiveSession[] {
  const openFiles = acpOpenFiles(repo, procDir);
  const agyMap = agySummaries(openFiles.filter((f) => f.provider === "antigravity").map((f) => f.file));
  const out: LiveSession[] = [];
  for (const f of openFiles) {
    if (f.provider === "grok") {
      const dir = path.dirname(f.file), home = path.dirname(path.dirname(path.dirname(dir))), transcript = path.join(dir, "chat_history.jsonl");
      const account = accounts.find((a) => a.provider === "grok" && !!a.configDir && samePath(a.configDir, home))?.name;
      out.push({ pid: f.pid, sessionId: f.id, cwd: f.cwd, configDir: home, account, provider: "grok", transcript,
        name: json(path.join(dir, "summary.json"))?.session_summary || undefined, cardStatus: grokStatus(transcript, f.file) });
    } else {
      const s = agyMap.get(f.file);
      const waiting = !s?.killed && agyConversationFileWaiting(f.file);
      const busy = !s?.killed && (!!s?.notFullyIdle || !!s?.childRunning || AGY_BUSY_STATUS.test(s?.status ?? "")); // agy's CASCADE_RUN_STATUS_*: IDLE, RUNNING, BUSY, CANCELING, UNSPECIFIED; or not_fully_idle / a running subagent/swarm descendant
      out.push({ pid: f.pid, sessionId: f.id, cwd: f.cwd, configDir: "", account: accounts.find((a) => a.provider === "antigravity")?.name,
        provider: "antigravity", transcript: f.file, name: s?.title || undefined, cardStatus: waiting ? "needs-input" : busy ? "running" : "review" });
    }
  }
  return out.sort((a, b) => a.pid - b.pid);
}
