// Found Grok and Antigravity sessions: ones running in a repo that the board did not start (Claude's are in sessions.ts, Codex's in codex.ts).
// Linux only, through /proc, like Codex. A live session holds its own session file open (seen 28 November 2026, grok 1.0.92 and agy 1.5):
// Grok <GROK_HOME>/sessions/<cwd>/<id>/events.jsonl, for its terminal and `grok agent stdio` (the Grok editor extension's panel);
// agy <data dir>/conversations/<id>.db, where the data dir is ~/.gemini/antigravity-cli for agy's terminal and `agy acp`, and
// ~/.gemini/antigravity for the hub (`agy --hub`) that the Antigravity editor extension's panel runs.
import * as fs from "fs";
import * as path from "path";
import type { Status } from "./board";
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

export interface AcpOpenFile { pid: number; cwd: string; provider: "grok" | "antigravity"; id: string; file: string }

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

/** The first prompt of a Grok session (its chat_history.jsonl): the first user entry Grok numbered, without its <user_query> tags. */
export function grokFirstPrompt(history: string): string | undefined {
  const text = read(history);
  for (const line of text.split("\n")) {
    if (!line.includes('"prompt_index"')) continue;
    let j: any;
    try { j = JSON.parse(line); } catch { continue; }
    if (j?.type !== "user" || j.prompt_index === undefined) continue;
    const parts = typeof j.content === "string" ? [j.content] : Array.isArray(j.content) ? j.content.map((c: any) => (typeof c?.text === "string" ? c.text : "")) : [];
    const prompt = parts.join("\n").replace(/^\s*<user_query>\s*/, "").replace(/\s*<\/user_query>\s*$/, "").trim();
    if (prompt) return prompt;
  }
  return undefined;
}

/**
 * A Grok session's card status from its last history entry: Review after an answer with no tool call, else Running.
 * shortcut: a turn cancelled before Grok answered reads Running until the session closes; Grok writes no turn state to read instead.
 */
function grokStatus(history: string): Status {
  let fd: number | undefined;
  try {
    fd = fs.openSync(history, "r");
    const size = fs.fstatSync(fd).size, n = Math.min(size, 1 << 20), buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, size - n);
    const lines = buf.toString("utf8").trimEnd().split("\n"), last = lines.length > 1 || n === size ? lines.at(-1) : undefined;
    const j = last ? JSON.parse(last) : undefined;
    return j?.type === "assistant" && !j.tool_calls?.length ? "review" : "running";
  } catch { return "running"; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

/** agy's own summary of a conversation (conversation_summaries.db beside its conversations folder), or undefined before agy wrote one. */
export function agySummary(conversation: string): { title: string; preview: string; status: string } | undefined {
  const id = path.basename(conversation, ".db"), Db = sqlite()?.DatabaseSync;
  if (!Db) return undefined;
  try {
    const db = new Db(path.join(path.dirname(path.dirname(conversation)), "conversation_summaries.db"), { readOnly: true });
    try {
      const r = db.prepare("SELECT title, preview, status FROM conversation_summaries WHERE conversation_id = ?").get(id);
      return r ? { title: String(r.title ?? ""), preview: String(r.preview ?? ""), status: String(r.status ?? "") } : undefined;
    } finally { db.close(); }
  } catch { return undefined; }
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
  const out: LiveSession[] = [];
  for (const f of acpOpenFiles(repo, procDir)) {
    if (f.provider === "grok") {
      const dir = path.dirname(f.file), home = path.dirname(path.dirname(path.dirname(dir))), transcript = path.join(dir, "chat_history.jsonl");
      const account = accounts.find((a) => a.provider === "grok" && !!a.configDir && samePath(a.configDir, home))?.name;
      out.push({ pid: f.pid, sessionId: f.id, cwd: f.cwd, configDir: home, account, provider: "grok", transcript,
        name: json(path.join(dir, "summary.json"))?.session_summary || undefined, cardStatus: grokStatus(transcript) });
    } else {
      const s = agySummary(f.file);
      const busy = /RUNNING|BUSY|CANCELING/.test(s?.status ?? ""); // agy's CASCADE_RUN_STATUS_*: IDLE, RUNNING, BUSY, CANCELING, UNSPECIFIED; none waits for the user
      out.push({ pid: f.pid, sessionId: f.id, cwd: f.cwd, configDir: "", account: accounts.find((a) => a.provider === "antigravity")?.name,
        provider: "antigravity", transcript: f.file, name: s?.title || undefined, cardStatus: busy ? "running" : "review" });
    }
  }
  return out.sort((a, b) => a.pid - b.pid);
}
