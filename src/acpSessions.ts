// Found Grok and Antigravity sessions running outside the board (Linux /proc, Windows store/active-session files, and transcript/SQLite status).
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import type { Status } from "./board";
import { AGY_BUSY_STATUS, AGY_CLI_STORE, AGY_HUB_STORE, agyConversationFileWaiting, agyRunningAncestors, agyStoreDir, sqliteFileStamp } from "./agyStore";
import { normalFolder } from "./providerPanel";
import { samePath, sqlite } from "./providerUsage";
import { alive, inRepo, LiveSession, lruGet, lruSet, readTailLines, type Subagent } from "./sessions";
import { readJson, tryOr } from "./util";

export const ownPids = new Set<number>();
const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const GROK_FILE = new RegExp(`/sessions/[^/]+/(${ID})/events\\.jsonl$`), AGY_FILE = new RegExp(`/conversations/(${ID})\\.db$`);
const read = (file: string) => tryOr(() => fs.readFileSync(file, "utf8"), "");
const parent = (dir: string) => { const stat = read(path.join(dir, "stat")); return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1] ?? 0) || 0; };

function owned(procDir: string, pid: number): boolean {
  for (let p = pid, hops = 0; p > 1 && hops < 6; p = parent(path.join(procDir, String(p))), hops++) if (ownPids.has(p)) return true;
  return false;
}

interface AcpOpenFile { pid: number; cwd: string; provider: "grok" | "antigravity"; id: string; file: string }
export interface AcpOpenFilesOptions { stores?: string[]; grokHomes?: string[]; agyHome?: string; platform?: NodeJS.Platform }

const SIMPLE_ID = /^[a-zA-Z0-9_-]{8,128}$/;

function defaultGrokHomes(): string[] {
  const home = os.homedir(), primary = path.join(home, ".grok"), extrasRoot = path.join(home, ".grok-accounts");
  const homes = [primary];
  for (const e of tryOr(() => fs.readdirSync(extrasRoot, { withFileTypes: true }), [])) {
    if (e.isDirectory()) homes.push(path.join(extrasRoot, e.name));
  }
  return homes;
}

function agyDaemonPid(storeDir: string): number | undefined {
  const pidText = read(path.join(storeDir, "antigravity-cli-daemon.pid")).trim();
  const cliPid = /^\d+$/.test(pidText) ? Number(pidText) : 0;
  if (cliPid > 0 && !ownPids.has(cliPid) && alive(cliPid)) return cliPid;
  const daemonDir = path.join(storeDir, "daemon");
  const hubs = tryOr(() => fs.readdirSync(daemonDir).filter((n) => /^hub_.*\.json$/.test(n)), [])
    .map((name) => ({ file: path.join(daemonDir, name), mtime: tryOr(() => fs.statSync(path.join(daemonDir, name)).mtimeMs, 0) }))
    .sort((a, b) => b.mtime - a.mtime);
  for (const { file } of hubs) {
    const pid = readJson<{ pid?: unknown } | undefined>(file, undefined)?.pid;
    if (typeof pid === "number" && Number.isInteger(pid) && pid > 0 && !ownPids.has(pid) && alive(pid)) return pid;
  }
  return undefined;
}

function parseWorkspacePath(rawUri: string): string {
  if (/^file:\/\//i.test(rawUri)) {
    const decoded = tryOr(() => path.resolve(fileURLToPath(rawUri)), "");
    if (decoded) return decoded;
  }
  return normalFolder(rawUri, "win32");
}

const AGY_WAIT_RECENT_MS = 72 * 3600_000;
const agySummaryScanCache = new Map<string, { stamp: string; candidates: { id: string; cwd: string; convFile: string; busy: boolean }[] }>();

function agyStoreCandidates(Db: NonNullable<ReturnType<typeof sqlite>>["DatabaseSync"], storeDir: string, dbPath: string, repo: string): { id: string; cwd: string; convFile: string; busy: boolean }[] {
  const stamp = sqliteFileStamp(dbPath);
  if (!stamp) return [];
  const cacheKey = `${dbPath}\0${repo}`, hit = agySummaryScanCache.get(cacheKey);
  if (hit && hit.stamp === stamp) return hit.candidates;
  const candidates: { id: string; cwd: string; convFile: string; busy: boolean }[] = [];
  try {
    const db = new Db(dbPath, { readOnly: true });
    try {
      const busyAncestors = agyRunningAncestors(db);
      let rows: Record<string, unknown>[] = [];
      try {
        rows = db.prepare("SELECT conversation_id, status, not_fully_idle, killed, parent_conversation_id, workspace_uris FROM conversation_summaries WHERE (killed IS NULL OR killed = 0) AND (parent_conversation_id IS NULL OR parent_conversation_id = '')").all() as Record<string, unknown>[];
      } catch {
        rows = tryOr(() => db.prepare("SELECT conversation_id, status, workspace_uris FROM conversation_summaries").all() as Record<string, unknown>[], []);
      }
      for (const r of rows) {
        const id = typeof r.conversation_id === "string" ? r.conversation_id : "";
        if (!SIMPLE_ID.test(id)) continue;
        if (r.killed === 1 || r.killed === true) continue;
        if (typeof r.parent_conversation_id === "string" && r.parent_conversation_id) continue;
        const uris = tryOr<unknown>(() => typeof r.workspace_uris === "string" ? JSON.parse(r.workspace_uris) : [], []);
        const cwd = Array.isArray(uris)
          ? uris.filter((u): u is string => typeof u === "string" && !!u).map(parseWorkspacePath).find((p) => inRepo(repo, p))
          : undefined;
        if (!cwd) continue;
        const convFile = path.join(storeDir, "conversations", `${id}.db`);
        const busy = AGY_BUSY_STATUS.test(String(r.status ?? "")) || r.not_fully_idle === 1 || r.not_fully_idle === true || busyAncestors.has(id);
        candidates.push({ id, cwd, convFile, busy });
      }
    } finally { db.close(); }
  } catch { return []; }
  if (agySummaryScanCache.size > 64) agySummaryScanCache.clear();
  agySummaryScanCache.set(cacheKey, { stamp, candidates });
  return candidates;
}

function windowsAcpOpenFiles(repo: string, options?: AcpOpenFilesOptions): AcpOpenFile[] {
  const out: AcpOpenFile[] = [], seen = new Set<string>();
  const grokHomes = options?.grokHomes?.length ? options.grokHomes : defaultGrokHomes();
  for (const grokHome of grokHomes) {
    const active = readJson<unknown>(path.join(grokHome, "active_sessions.json"), undefined);
    if (!Array.isArray(active)) continue;
    for (const item of active) {
      const id = typeof item?.session_id === "string" ? item.session_id : "";
      const pid = typeof item?.pid === "number" ? item.pid : 0;
      const cwd = typeof item?.cwd === "string" ? item.cwd : "";
      if (!SIMPLE_ID.test(id) || !Number.isInteger(pid) || pid <= 0 || ownPids.has(pid) || !alive(pid) || !cwd || !inRepo(repo, cwd)) continue;
      if (seen.has(`grok:${id}`)) continue;
      let file = path.join(grokHome, "sessions", encodeURIComponent(cwd), id, "events.jsonl");
      for (const dir of grokSessionDirs(grokHome, cwd, "win32")) {
        if (tryOr(() => fs.statSync(path.join(dir, id)).isDirectory(), false)) { file = path.join(dir, id, "events.jsonl"); break; }
      }
      seen.add(`grok:${id}`);
      out.push({ pid, cwd, provider: "grok", id, file });
    }
  }
  const Db = sqlite()?.DatabaseSync;
  if (!Db) return out;
  const stores = options?.stores?.length ? options.stores : [agyStoreDir(AGY_HUB_STORE, options?.agyHome), agyStoreDir(AGY_CLI_STORE, options?.agyHome)];
  const recentCutoff = Date.now() - AGY_WAIT_RECENT_MS;
  for (const storeDir of stores) {
    const pid = agyDaemonPid(storeDir);
    if (!pid) continue;
    const dbPath = path.join(storeDir, "conversation_summaries.db");
    for (const c of agyStoreCandidates(Db, storeDir, dbPath, repo)) {
      if (seen.has(`antigravity:${c.id}`)) continue;
      const st = tryOr(() => fs.statSync(c.convFile), undefined);
      if (!st?.isFile()) continue;
      let waiting = false;
      if (!c.busy) {
        const walMtime = tryOr(() => fs.statSync(`${c.convFile}-wal`).mtimeMs, 0);
        if (Math.max(st.mtimeMs, walMtime) < recentCutoff) continue;
        waiting = agyConversationFileWaiting(c.convFile);
      }
      if (!c.busy && !waiting) continue;
      seen.add(`antigravity:${c.id}`);
      out.push({ pid, cwd: c.cwd, provider: "antigravity", id: c.id, file: c.convFile });
    }
  }
  return out;
}

export function acpOpenFiles(repo: string, procDir = "/proc", options?: AcpOpenFilesOptions): AcpOpenFile[] {
  const platform = options?.platform ?? process.platform;
  if (platform === "win32") return windowsAcpOpenFiles(repo, options);
  if (platform !== "linux") return [];
  const pids = tryOr(() => fs.readdirSync(procDir).filter((n) => /^[1-9]\d*$/.test(n)), []);
  const out: AcpOpenFile[] = [];
  for (const pid of pids) {
    const dir = path.join(procDir, pid), comm = read(path.join(dir, "comm")).trim();
    const provider = comm.startsWith("grok") ? "grok" : comm === "agy" ? "antigravity" : undefined;
    if (!provider) continue;
    let cwd: string, fds: string[];
    try { cwd = fs.readlinkSync(path.join(dir, "cwd")); fds = fs.readdirSync(path.join(dir, "fd")); } catch { continue; }
    if (!inRepo(repo, cwd) || owned(procDir, Number(pid))) continue;
    const seen = new Set<string>();
    for (const fd of fds) {
      const file = tryOr(() => fs.readlinkSync(path.join(dir, "fd", fd)), "");
      const id = file ? (provider === "grok" ? GROK_FILE : AGY_FILE).exec(file)?.[1] : undefined;
      if (id && !seen.has(id)) { seen.add(id); out.push({ pid: Number(pid), cwd, provider, id, file }); }
    }
  }
  return out;
}

const FIRST_PROMPT_CHUNK = 64 * 1024, FIRST_PROMPT_MAX_SCAN = 16 * 1024 * 1024, FIRST_PROMPT_MAX_LINE = 4 * 1024 * 1024;
const extractText = (content: unknown) =>
  (typeof content === "string" ? [content] : Array.isArray(content) ? content.map((c: any) => (typeof c?.text === "string" ? c.text : "")) : []).join("\n");

function parseGrokPromptLine(line: string): string | undefined {
  if (!line.includes('"prompt_index"')) return undefined;
  const j = tryOr<any>(() => JSON.parse(line), undefined);
  if (j?.type !== "user" || j.prompt_index === undefined) return undefined;
  return extractText(j.content).replace(/^\s*<user_query>\s*/, "").replace(/\s*<\/user_query>\s*$/, "").trim() || undefined;
}

function grokFirstPrompt(history: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(history, "r");
    const size = Math.min(fs.fstatSync(fd).size, FIRST_PROMPT_MAX_SCAN);
    if (!size) return undefined;
    const chunk = Buffer.alloc(Math.min(FIRST_PROMPT_CHUNK, size));
    let position = 0, fragments: Buffer[] = [], fragmentBytes = 0, skipping = false;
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
        const record = fragments.length ? (fragments.push(piece), Buffer.concat(fragments)) : piece;
        if (fragments.length) { fragments = []; fragmentBytes = 0; }
        const prompt = parseGrokPromptLine(record.toString("utf8"));
        if (prompt) return prompt;
      }
      if (start < count && !skipping) {
        const rem = slice.subarray(start);
        if (fragmentBytes + rem.length > FIRST_PROMPT_MAX_LINE) { fragments = []; fragmentBytes = 0; skipping = true; }
        else { fragments.push(Buffer.from(rem)); fragmentBytes += rem.length; }
      }
    }
    return !skipping && fragments.length ? parseGrokPromptLine(Buffer.concat(fragments).toString("utf8")) : undefined;
  } catch { return undefined; } finally { if (fd !== undefined) fs.closeSync(fd); }
}
const GROK_STATUS_CACHE_LIMIT = 256, GROK_PERM_WAIT_MS = 250;
const grokStatusCache = new Map<string, { stamp: string; status: Status }>();
const grokEventCache = new Map<string, { stamp: string; result?: { status: Status; interrupted?: boolean }; pendingPermAt?: number }>();
const GROK_ACTIVE_EVENTS = new Set(["turn_started", "loop_started", "tool_started", "tool_completed", "first_token", "permission_resolved", "phase_changed"]);
const GROK_WAITING_TOOLS = new Set(["ask_user_question", "ask_question", "exit_plan_mode"]);
export function grokEventStatus(eventsFile: string, now = Date.now()): { status: Status; interrupted?: boolean } | undefined {
  let st: fs.Stats;
  try { st = fs.statSync(eventsFile); } catch (e) { if ((e as NodeJS.ErrnoException)?.code === "ENOENT") grokEventCache.delete(eventsFile); return undefined; }
  if (!st.size) return undefined;
  const stamp = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}`, hit = lruGet(grokEventCache, eventsFile);
  if (hit && hit.stamp === stamp) return hit.pendingPermAt !== undefined ? { status: now - hit.pendingPermAt > GROK_PERM_WAIT_MS ? "needs-input" : "running" } : hit.result;
  const tail = readTailLines(eventsFile, 1 << 20, () => grokEventCache.delete(eventsFile));
  if (!tail) return undefined;
  let result: { status: Status; interrupted?: boolean } | undefined, pendingPermAt: number | undefined;
  for (let i = tail.lines.length - 1; i >= 0; i--) {
    const j = tail.lines[i] ? tryOr<any>(() => JSON.parse(tail.lines[i]), undefined) : undefined;
    if (!j) continue;
    const type = typeof j.type === "string" ? j.type : "";
    if (type === "turn_ended") { result = { status: "review", ...(j.outcome === "interrupted" || j.outcome === "error" ? { interrupted: true } : {}) }; break; }
    if (type === "phase_changed" && j.phase === "permission_prompt") { result = { status: "needs-input" }; break; }
    if (type === "permission_requested") {
      const at = typeof j.ts === "string" ? Date.parse(j.ts) : NaN;
      pendingPermAt = Number.isFinite(at) ? at : st.mtimeMs;
      result = { status: now - pendingPermAt > GROK_PERM_WAIT_MS ? "needs-input" : "running" }; break;
    }
    if (type === "tool_started" && GROK_WAITING_TOOLS.has(String(j.tool_name ?? j.tool ?? j.name ?? ""))) { result = { status: "needs-input" }; break; }
    if (GROK_ACTIVE_EVENTS.has(type)) { result = { status: "running" }; break; }
  }
  lruSet(grokEventCache, eventsFile, { stamp, result, pendingPermAt }, GROK_STATUS_CACHE_LIMIT);
  return result;
}

export function grokSessionDirs(grokHome: string, cwd: string, platform: NodeJS.Platform = process.platform): string[] {
  const sessionsRoot = path.join(grokHome, "sessions"), want = normalFolder(cwd, platform), exact = path.join(sessionsRoot, encodeURIComponent(cwd));
  if (tryOr(() => fs.statSync(exact).isDirectory(), false)) return [exact];
  const dirs: string[] = [];
  for (const e of tryOr(() => fs.readdirSync(sessionsRoot, { withFileTypes: true }), [])) {
    if (!e.isDirectory()) continue;
    const decoded = tryOr(() => decodeURIComponent(e.name), "");
    if (decoded && normalFolder(decoded, platform) === want) dirs.push(path.join(sessionsRoot, e.name));
  }
  return dirs;
}

function newestGrokSessionFile(grokHome: string, cwd: string, fileName: string, platform: NodeJS.Platform = process.platform): string | undefined {
  let newestFile: string | undefined, newestMtime = -1;
  for (const dir of grokSessionDirs(grokHome, cwd, platform)) {
    for (const s of tryOr(() => fs.readdirSync(dir, { withFileTypes: true }), [])) {
      if (!s.isDirectory()) continue;
      const candidate = path.join(dir, s.name, fileName);
      try {
        const st = fs.statSync(candidate);
        if (st.isFile() && st.size > 0 && st.mtimeMs > newestMtime) { newestMtime = st.mtimeMs; newestFile = candidate; }
      } catch { /* missing */ }
    }
  }
  return newestFile;
}

export function parseGrokSubagentsFromFile(eventsFile: string): Subagent[] {
  const tail = readTailLines(eventsFile, 2 * 1024 * 1024);
  if (!tail) return [];
  const byId = new Map<string, Subagent>();
  const SUBAGENT_TOOL_RE = /^(?:agent|task|subagent|spawn_agent|invoke_subagent)$/i;
  const START_EV = new Set(["subagent_started", "subagent_spawned", "agent_started"]);
  const PROG_EV = new Set(["subagent_progress", "subagent_update"]);
  const END_EV = new Set(["subagent_completed", "subagent_ended", "subagent_failed", "subagent_error", "subagent_cancelled", "agent_completed", "agent_failed"]);
  for (let i = 0; i < tail.lines.length; i++) {
    const line = tail.lines[i].trim();
    if (!line) continue;
    const j = tryOr<Record<string, unknown> | undefined>(() => { const p = JSON.parse(line); return p && typeof p === "object" ? p as Record<string, unknown> : undefined; }, undefined);
    if (!j) continue;
    const type = typeof j.type === "string" ? j.type : "";
    const atRaw = typeof j.ts === "string" ? Date.parse(j.ts) : typeof j.t === "number" ? j.t : NaN;
    const at = Number.isFinite(atRaw) ? atRaw : tail.mtimeMs;
    if (type === "turn_ended") {
      const endedReason = j.outcome === "interrupted" || j.outcome === "error" ? String(j.outcome) : "finished";
      for (const a of byId.values()) if (!a.done) { a.done = true; if (a.doing === "starting" || a.doing === "working") a.doing = endedReason; a.updated = Math.max(a.updated, at); }
      continue;
    }
    const rawId = j.subagent_id ?? j.agent_id ?? j.id ?? j.tool_call_id, toolName = String(j.tool_name ?? j.tool ?? j.name ?? "");
    const isExplicit = START_EV.has(type) || PROG_EV.has(type) || END_EV.has(type);
    const isSubagentTool = (type === "tool_started" || type === "tool_completed" || type === "tool_failed") && SUBAGENT_TOOL_RE.test(toolName);
    if (!isExplicit && !isSubagentTool) continue;
    const id = typeof rawId === "string" && rawId.trim() ? rawId.trim() : `grok-sub-${i}`;
    const desc = (typeof j.description === "string" ? j.description : typeof j.title === "string" ? j.title : typeof j.prompt === "string" ? j.prompt : "").trim();
    const existing = byId.get(id) ?? {
      id,
      type: typeof j.subagent_type === "string" && j.subagent_type.trim() ? j.subagent_type.trim() : (typeof j.agent_type === "string" && j.agent_type.trim() ? j.agent_type.trim() : "subagent"),
      description: desc.slice(0, 120), done: false, steps: 0, doing: "starting", updated: at,
      ...(typeof j.model === "string" ? { model: j.model } : {}), lifecycle: "transcript" as const,
    };
    existing.updated = Math.max(existing.updated, at);
    if (desc && !existing.description) existing.description = desc.slice(0, 120);
    if (PROG_EV.has(type) || type === "tool_started") {
      existing.steps++;
      existing.doing = (typeof j.doing === "string" ? j.doing : typeof j.status === "string" ? j.status : desc || "working").trim().slice(0, 120) || "working";
    }
    if (END_EV.has(type) || type === "tool_completed" || type === "tool_failed") {
      existing.done = true;
      const msg = typeof j.error === "string" && j.error.trim() ? j.error.trim()
        : typeof j.summary === "string" && j.summary.trim() ? j.summary.trim()
        : type.includes("fail") || type.includes("error") ? "failed" : type.includes("cancel") ? "cancelled" : "finished";
      existing.doing = msg.slice(0, 120);
    }
    byId.set(id, existing);
  }
  return [...byId.values()];
}

export function grokSubagents(grokHome: string, cwd: string, platform: NodeJS.Platform = process.platform, sessionId?: string): Subagent[] {
  if (sessionId && /^[a-zA-Z0-9_-]+$/.test(sessionId)) {
    for (const dir of grokSessionDirs(grokHome, cwd, platform)) {
      const candidate = path.join(dir, sessionId, "events.jsonl");
      if (tryOr(() => fs.statSync(candidate).isFile(), false)) return parseGrokSubagentsFromFile(candidate);
    }
  }
  const newestFile = newestGrokSessionFile(grokHome, cwd, "events.jsonl", platform);
  return newestFile ? parseGrokSubagentsFromFile(newestFile) : [];
}

export function grokTerminalStatus(grokHome: string, cwd: string, platform: NodeJS.Platform = process.platform, now = Date.now()): { status: Status; interrupted?: boolean } | undefined {
  const newestFile = newestGrokSessionFile(grokHome, cwd, "events.jsonl", platform);
  return newestFile ? grokEventStatus(newestFile, now) : undefined;
}

export function grokLastAssistantMessage(grokHome: string, cwd: string, platform: NodeJS.Platform = process.platform, currentTurnOnly = false): string | undefined {
  return grokHistoryTail(newestGrokSessionFile(grokHome, cwd, "chat_history.jsonl", platform), "assistant", currentTurnOnly);
}

export function grokLastUserPrompt(grokHome: string, cwd: string, session: string | undefined, includeIndex = false): string | undefined {
  if (!session || !/^[a-zA-Z0-9_-]+$/.test(session)) return undefined;
  for (const dir of grokSessionDirs(grokHome, cwd)) {
    const prompt = grokHistoryTail(path.join(dir, session, "chat_history.jsonl"), "user", false, includeIndex);
    if (prompt) return prompt;
  }
  return undefined;
}

function grokHistoryTail(history: string | undefined, role: "user" | "assistant", currentTurnOnly: boolean, includeIndex = false): string | undefined {
  const tail = history ? readTailLines(history, 1 << 20) : undefined;
  if (!tail) return undefined;
  for (let i = tail.lines.length - 1; i >= 0; i--) {
    const line = tail.lines[i];
    if (!line) continue;
    if (role === "user") {
      const prompt = parseGrokPromptLine(line);
      if (prompt) return includeIndex ? JSON.stringify([JSON.parse(line).prompt_index, prompt]) : prompt;
      continue;
    }
    const j = tryOr<any>(() => JSON.parse(line), undefined);
    if (!j) continue;
    if (currentTurnOnly && (j.type !== "assistant" || j.tool_calls?.length)) return undefined;
    if (j.type !== "assistant") continue;
    const text = extractText(j.content).trim();
    if (text) return currentTurnOnly ? text : text.slice(0, 12_000);
    if (currentTurnOnly) return undefined;
  }
  return undefined;
}

function grokStatus(history: string, eventsFile?: string): Status {
  const fromEvents = eventsFile ? grokEventStatus(eventsFile)?.status : undefined;
  if (fromEvents) return fromEvents;
  let st: fs.Stats;
  try { st = fs.statSync(history); }
  catch (e) { if ((e as NodeJS.ErrnoException)?.code === "ENOENT") grokStatusCache.delete(history); return "running"; }
  const stamp = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}`, hit = lruGet(grokStatusCache, history);
  if (hit && hit.stamp === stamp) return hit.status;
  const tail = readTailLines(history, 1 << 20, () => grokStatusCache.delete(history));
  if (!tail) return "running";
  const last = tail.lines.at(-1);
  const j = last ? tryOr<any>(() => JSON.parse(last), undefined) : undefined;
  const status: Status = j?.type === "assistant" && !j.tool_calls?.length ? "review" : "running";
  lruSet(grokStatusCache, history, { stamp, status }, GROK_STATUS_CACHE_LIMIT);
  return status;
}

type AgySummary = { title: string; preview: string; status: string; notFullyIdle?: boolean; killed?: boolean; childRunning?: boolean };

function agySummaries(conversations: string[]): Map<string, AgySummary> {
  const out = new Map<string, AgySummary>(), Db = sqlite()?.DatabaseSync;
  if (!Db || !conversations.length) return out;
  const byDb = new Map<string, { file: string; id: string }[]>();
  for (const file of conversations) {
    const dbPath = path.join(path.dirname(path.dirname(file)), "conversation_summaries.db");
    (byDb.get(dbPath) ?? byDb.set(dbPath, []).get(dbPath)!).push({ file, id: path.basename(file, ".db") });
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
            notFullyIdle: r.not_fully_idle === 1 || r.not_fully_idle === true, killed: r.killed === 1 || r.killed === true, childRunning: busyAncestors.has(id),
          });
        }
      } finally { db.close(); }
    } catch { /* missing/unreadable DB */ }
  }
  return out;
}
export function acpFirstPrompt(provider: "grok" | "antigravity", transcript: string): string | undefined {
  if (provider === "grok") return grokFirstPrompt(transcript);
  const s = agySummaries([transcript]).get(transcript);
  return s?.preview || s?.title || undefined;
}
export function liveAcpSessions(repo: string, accounts: { name: string; configDir?: string; provider?: string }[] = [], procDir = "/proc"): LiveSession[] {
  const grokHomes = accounts.filter((a) => a.provider === "grok" && !!a.configDir).map((a) => a.configDir!);
  const openFiles = acpOpenFiles(repo, procDir, grokHomes.length ? { grokHomes: [...new Set([...grokHomes, ...defaultGrokHomes()])] } : undefined), agyMap = agySummaries(openFiles.filter((f) => f.provider === "antigravity").map((f) => f.file)), out: LiveSession[] = [];
  for (const f of openFiles) {
    if (f.provider === "grok") {
      const dir = path.dirname(f.file), home = path.dirname(path.dirname(path.dirname(dir))), transcript = path.join(dir, "chat_history.jsonl");
      out.push({ pid: f.pid, sessionId: f.id, cwd: f.cwd, configDir: home, account: accounts.find((a) => a.provider === "grok" && !!a.configDir && samePath(a.configDir, home))?.name, provider: "grok", transcript,
        name: readJson<{ session_summary?: string } | undefined>(path.join(dir, "summary.json"), undefined)?.session_summary || undefined, cardStatus: grokStatus(transcript, f.file) });
    } else {
      const s = agyMap.get(f.file), waiting = !s?.killed && agyConversationFileWaiting(f.file), busy = !s?.killed && (!!s?.notFullyIdle || !!s?.childRunning || AGY_BUSY_STATUS.test(s?.status ?? ""));
      out.push({ pid: f.pid, sessionId: f.id, cwd: f.cwd, configDir: "", account: accounts.find((a) => a.provider === "antigravity")?.name,
        provider: "antigravity", transcript: f.file, name: s?.title || undefined, cardStatus: waiting ? "needs-input" : busy ? "running" : "review" });
    }
  }
  return out.sort((a, b) => a.pid - b.pid);
}
