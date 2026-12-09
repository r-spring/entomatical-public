// Finds Claude Code sessions already running in a repo, whoever started them (terminal or Claude Code panel).
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import type { Account, Status } from "./board";
import { findProgram, programCommand, programPath } from "./program";
import { closingQuestion } from "./metalord-question";

export interface LiveSession {
  pid: number;
  /** Linux start ticks of a discovered Codex rollout writer, checked again before Stop. */
  processStart?: string;
  sessionId: string;
  cwd: string;
  status?: string;
  configDir: string;
  account?: string;
  name?: string;
  /** Who named the session, from its session file: "user" for a rename, "auto" for the CLI's generated name. */
  nameSource?: string;
  /** A Codex TUI (codex.ts) or a Grok or Antigravity session (acpSessions.ts) found through /proc; unset = Claude. */
  provider?: "codex" | "grok" | "antigravity";
  /** The card status a Codex rollout, or a Grok or Antigravity session's files, show (statusOf uses it instead of `status`). */
  cardStatus?: Status;
  /** A Codex session's rollout file; Grok's chat_history.jsonl; Antigravity's conversation .db. */
  transcript?: string;
  /** The name other Claude sessions use to message this one (the CLI's own name, placeholder included). */
  address?: string;
  /** When the CLI last wrote `status` (ms). */
  statusUpdatedAt?: number;
  /** When the CLI's process started, as its session file records it (see processStart). With the pid it names one process. */
  procStart?: string;
  /**
   * What the session file says the session is: "interactive" (a terminal or a panel) or "bg", a background session, which is a
   * separate CLI hosted by Claude Code's daemon and held by no window (F41).
   */
  kind?: string;
  /** A background session's id in the CLI's own commands (`claude stop <id>`): the first 8 characters of its session id. */
  jobId?: string;
}

export const DEFAULT_DIR = path.join(os.homedir(), ".claude");

const norm = (p: string) => process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p);
/** Two account folders are the same under host path semantics, "" meaning ~/.claude. */
export const sameFolder = (a: string, b: string) => norm(a || DEFAULT_DIR) === norm(b || DEFAULT_DIR);

export const ACCOUNTS_ROOT = path.join(os.homedir(), ".claude-accounts");

/** One config folder and what the CLI says about its login. configDir "" is ~/.claude. */
export interface AccountStatus {
  configDir: string;
  loggedIn: boolean;
  email?: string;
  plan?: string;
}

let found: Account[] = [];
let statuses: AccountStatus[] = [];
/** Logged-in accounts from the last discoverAccounts() run. */
export const foundAccounts = () => found;
/** Every account folder from the last run, logged in or not. */
export const accountStatuses = () => statuses;

/** Use the folder's credentials even if the editor inherited a different CLI login. */
export function claudeAccountEnv(configDir: string): Record<string, string | null> {
  const keys = ["CLAUDE_CONFIG_DIR", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ENTOMATICAL_OPERATOR_TOKEN"];
  const cleared = Object.fromEntries([...keys, ...Object.keys(process.env).filter(key => keys.includes(key.toUpperCase()))].map(key => [key, null]));
  return { ...cleared, CLAUDE_CONFIG_DIR: configDir || null };
}

let cachedClaudeBinary: { home: string; pathEnv: string | undefined; platform: NodeJS.Platform; value: string } | undefined;
/**
 * The claude binary to spawn: prefers the native Windows claude.exe (~/.local/bin/claude.exe), then a direct .exe/.com on PATH,
 * then an npm .cmd/.bat shim on PATH. Centralized here and re-exported by worker.ts.
 */
export function claudeBinary(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = os.homedir()): string {
  const isDefault = env === process.env && platform === process.platform && home === os.homedir();
  const pathEnv = env.PATH ?? env.Path;
  if (isDefault && cachedClaudeBinary && cachedClaudeBinary.home === home && cachedClaudeBinary.pathEnv === pathEnv && cachedClaudeBinary.platform === platform) {
    return cachedClaudeBinary.value;
  }
  let value: string;
  if (platform === "win32") {
    const native = path.win32.join(home, ".local", "bin", "claude.exe");
    value = fs.existsSync(native)
      ? native
      : findProgram("claude", env, platform, false) ?? findProgram("claude", env, platform, true) ?? programPath("claude", env, platform);
  } else {
    value = programPath("claude", env, platform);
  }
  if (isDefault) cachedClaudeBinary = { home, pathEnv, platform, value };
  return value;
}

/**
 * How to invoke `claude` with `args`: on Windows, a `.cmd`/`.bat` npm shim cannot be spawned directly without a shell (EINVAL),
 * so it launches through `cmd.exe /d /c` (with strict quoting when args have no cmd-hostile characters). `.exe` runs directly.
 */
export function claudeCommand(binary: string, args: string[], env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform):
  { file: string; args: string[]; verbatim?: true } {
  if (platform !== "win32") return { file: binary, args };
  const file = findProgram(binary, env, platform, false) ?? findProgram(binary, env, platform, true) ?? programPath(binary, env, platform);
  if (!/\.(cmd|bat)$/i.test(file)) return { file, args };
  const cli = path.win32.join(path.win32.dirname(file), "node_modules", "@anthropic-ai", "claude-code", "cli.js");
  if (fs.existsSync(cli)) {
    const node = findProgram("node", env, platform, false);
    if (node) return { file: node, args: [cli, ...args] };
  }
  if (args.every((a) => !/["%\r\n]/.test(a))) return programCommand(file, args, env, platform);
  const escapeCmdArg = (arg: string) => {
    if (/[\r\n]/.test(arg)) throw new Error("Arguments passed to a .cmd program cannot contain newlines.");
    const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
    return quoted.replace(/[()%!^"<>&|]/g, "^$&").replace(/[()%!^"<>&|]/g, "^$&");
  };
  return { file: programPath("cmd.exe", env, platform), args: ["/d", "/s", "/c", `"${[`"${file}"`, ...args.map(escapeCmdArg)].join(" ")}"`], verbatim: true };
}

/** Only the current CLI response can confirm an attempted login. */
export async function freshAuthStatus(configDir: string, binary = claudeBinary()): Promise<AccountStatus | undefined> {
  const env = { ...process.env };
  for (const [key, value] of Object.entries(claudeAccountEnv(configDir))) {
    if (value === null) delete env[key];
    else env[key] = value;
  }
  let stdout = "";
  let success = true;
  try {
    const run = claudeCommand(binary, ["auth", "status"], env);
    stdout = (await promisify(execFile)(run.file, run.args, {
      cwd: os.homedir(), env, timeout: 30_000, windowsHide: true,
      ...(run.verbatim ? { windowsVerbatimArguments: true } : {}),
    })).stdout;
  } catch (e) {
    const error = e as { code?: number; stdout?: string };
    if (error.code !== 1) return undefined;
    success = false; // logged out exits 1 but still prints its JSON
    stdout = error.stdout ?? "";
  }
  try {
    const s = JSON.parse(stdout);
    if (typeof s?.loggedIn !== "boolean" || (s.loggedIn && !success)) return undefined;
    // Emails are compared case-insensitively everywhere, so they are kept in lower case.
    let plan = s.subscriptionType;
    if (plan === "max" && (s.planTier === "max_5x" || s.planTier === "max_20x")) plan = `${s.planTier} (CLI tier)`;
    const status = { configDir, loggedIn: s.loggedIn, email: typeof s.email === "string" ? s.email.trim().toLowerCase() : undefined, plan };
    setAuthStatus(configDir, status);
    return status;
  } catch {
    return undefined;
  }
}

/** A slow or unavailable CLI does not erase the last account seen by discovery. */
export async function authStatus(configDir: string, binary?: string): Promise<AccountStatus> {
  return await freshAuthStatus(configDir, binary) ?? lastStatus().get(configDir) ?? { configDir, loggedIn: false };
}
// Kept on disk too: the first checks after a restart are the slowest (a cold CLI, antivirus), and one that failed then had no earlier
// answer, so the account vanished and its cards could not start ("Account … is not available") until the 15-minute poll.
export const authStatusFile = () => path.join(USAGE_DIR, "auth-status.json");
let statusCache: Map<string, AccountStatus> | undefined;
type AuthStatusRead = { ok: true; map: Map<string, AccountStatus> } | { ok: false; missing: boolean };
const readAuthStatuses = (): AuthStatusRead => {
  const map = new Map<string, AccountStatus>();
  try {
    const parsed = JSON.parse(fs.readFileSync(authStatusFile(), "utf8"));
    if (Array.isArray(parsed)) {
      for (const s of parsed as AccountStatus[]) if (typeof s?.configDir === "string") map.set(s.configDir, s);
    }
    return { ok: true, map };
  } catch (e) {
    return { ok: false, missing: (e as NodeJS.ErrnoException)?.code === "ENOENT" };
  }
};
const lastStatus = () => {
  const res = readAuthStatuses();
  if (res.ok) statusCache = res.map;
  else if (res.missing) statusCache = new Map();
  else statusCache ??= new Map();
  return statusCache;
};
const saveStatuses = (map: Map<string, AccountStatus>) => {
  try { fs.mkdirSync(USAGE_DIR, { recursive: true }); writeFileAtomic(authStatusFile(), JSON.stringify([...map.values()])); } catch { /* the next check saves it */ }
};
/** Updates one folder's cached auth status via read-modify-write so another window's sign-out is never clobbered. */
export const setAuthStatus = (configDir: string, status: AccountStatus) => {
  const res = readAuthStatuses();
  if (!res.ok && !res.missing) {
    (statusCache ??= new Map()).set(configDir, status);
    return;
  }
  const current = res.ok ? res.map : new Map<string, AccountStatus>();
  current.set(configDir, status);
  statusCache = current;
  saveStatuses(current);
};
/** After a sign-out or removal the folder's old login must not stand in for a check that fails (a new login in the same folder). */
export const forgetAuthStatus = (configDir: string) => {
  const res = readAuthStatuses();
  const hadCached = statusCache?.delete(configDir) ?? false;
  if (!res.ok && !res.missing) return;
  const current = res.ok ? res.map : new Map<string, AccountStatus>();
  const had = current.delete(configDir);
  statusCache = current;
  if (had || hadCached) saveStatuses(current);
};

/** ~/.claude plus every folder in ~/.claude-accounts. */
const listAccountFolders = perPass((): string[] => {
  try {
    // "<folder>.lock" is the CLI's lock while it refreshes a login, not an account; running the CLI in it leaves it behind.
    return ["", ...fs.readdirSync(ACCOUNTS_ROOT, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.endsWith(".lock")).map((d) => path.join(ACCOUNTS_ROOT, d.name))];
  } catch {
    return [""]; // no ~/.claude-accounts yet
  }
});
/** One listing per read pass (readPass): a redraw looks each card's transcript up through it. */
export function accountFolders(): string[] {
  return listAccountFolders("").slice();
}

/**
 * The email a folder belongs to (the user, 13 November 2026: "accounts need to stay in their own folders"): the one saved for it when
 * it was logged in through Entomatical, else its own name when that is an email (~/.claude-accounts/personal@example.com).
 */
export function meantFor(configDir: string, saved: Record<string, string>): string | undefined {
  const hit = Object.entries(saved).find(([dir]) => sameFolder(dir, configDir))?.[1];
  const name = configDir ? path.basename(configDir) : "";
  return (hit ?? (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(name) ? name : undefined))?.toLowerCase();
}

/**
 * Asks the CLI which email ~/.claude and each folder in ~/.claude-accounts is logged into. A folder signed in as another email than
 * the one it belongs to (`saved`, see meantFor) is left out: no card, new task or helper call runs in it until it is logged in again.
 */
export async function discoverAccounts(oneAtATime = false, saved: Record<string, string> = {}, binary?: string): Promise<Account[]> {
  const asked: AccountStatus[] = [];
  if (oneAtATime) for (const dir of accountFolders()) asked.push(await authStatus(dir, binary));
  statuses = oneAtATime ? asked : await Promise.all(accountFolders().map((dir) => authStatus(dir, binary)));
  return (found = usableAccounts(statuses, saved));
}

/** The folders cards may run in: signed in, and as the email they belong to. */
export function usableAccounts(all: AccountStatus[], saved: Record<string, string>): Account[] {
  const own = (s: AccountStatus) => { const want = meantFor(s.configDir, saved); return !want || want === s.email; };
  // Two folders logged into the same email get their folder in the name, so the picker can tell them apart.
  const list: Account[] = all.filter((s) => s.loggedIn && s.email && own(s)).map((s) => ({ name: s.email!, configDir: s.configDir }));
  const dupes = new Set(list.map((a) => a.name).filter((n, i, names) => names.indexOf(n) !== i));
  return list.map((a) => (dupes.has(a.name) ? { ...a, name: `${a.name} (${a.configDir ? path.basename(a.configDir!) : "~/.claude"})` } : a));
}

/** The other signed-in Claude account folders ("" = ~/.claude), in the user's order (orderAccounts): where a helper call goes when this one hits a usage limit. */
export const otherAccountDirs = (configDir: string, all: Account[] = orderAccounts(found)) =>
  all.map((a) => a.configDir ?? "").filter((d, i, dirs) => !sameFolder(d, configDir) && dirs.findIndex((e) => sameFolder(e, d)) === i);

/**
 * The account list is a priority list, grouped by provider (the user, 4 December 2026): the Accounts section's arrows move an account
 * up or down among its provider's accounts, and a Claude card that hits its 5-hour or weekly limit moves to the first account below
 * the top that still has room (Board.nextAccount). Kept in the usage folder, so every window and workspace of this machine shares it.
 */
export const accountOrderFile = () => path.join(USAGE_DIR, "account-order.json");
const PROVIDER_ORDER = ["claude", "codex", "grok", "antigravity"];
/** An account's place in the order: its provider and folder. Codex and Antigravity have one account each. */
export const accountKey = (a: { provider?: string; configDir?: string }) =>
  a.provider === "codex" || a.provider === "antigravity" ? a.provider : `${a.provider ?? "claude"}:${a.configDir ? norm(a.configDir) : ""}`;
let orderRead: { at: number; keys: string[] } | undefined;
/** The saved order, read again at most once a second: the list is asked for many times in one redraw. */
export function accountOrder(): string[] {
  if (orderRead && Date.now() - orderRead.at < 1000) return orderRead.keys;
  let keys: string[] = [];
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(accountOrderFile(), "utf8"));
    if (Array.isArray(saved)) keys = saved.filter((k): k is string => typeof k === "string");
  } catch { /* none saved yet: discovery order */ }
  orderRead = { at: Date.now(), keys };
  return keys;
}
/** The accounts by provider (Claude, Codex, Grok, Antigravity), each provider's in the saved order; unsaved ones after, as found. */
export function orderAccounts<T extends { provider?: string; configDir?: string }>(list: readonly T[], keys = accountOrder()): T[] {
  const group = (a: T) => { const i = PROVIDER_ORDER.indexOf(a.provider ?? "claude"); return i < 0 ? PROVIDER_ORDER.length : i; };
  const rank = (a: T) => { const i = keys.indexOf(accountKey(a)); return i < 0 ? keys.length : i; };
  return list.map((a, i) => ({ a, i })).sort((x, y) => group(x.a) - group(y.a) || rank(x.a) - rank(y.a) || x.i - y.i).map((x) => x.a);
}
/** Moves an account of `list` one place up (-1) or down (1) among its provider's; false when it is already first or last there. */
export function moveAccount<T extends { provider?: string; configDir?: string }>(list: readonly T[], key: string, by: -1 | 1): boolean {
  const ordered = orderAccounts(list);
  const i = ordered.findIndex((a) => accountKey(a) === key), j = i + by;
  if (i < 0 || j < 0 || j >= ordered.length || (ordered[i].provider ?? "claude") !== (ordered[j].provider ?? "claude")) return false;
  [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
  const keys = ordered.map(accountKey);
  // A signed-out or removed account keeps its saved place behind the listed ones, for when it is back.
  const saved = [...keys, ...accountOrder().filter((k) => !keys.includes(k))];
  fs.mkdirSync(USAGE_DIR, { recursive: true });
  writeFileAtomic(accountOrderFile(), JSON.stringify(saved));
  orderRead = { at: Date.now(), keys: saved };
  return true;
}

export const inside = (root: string, p: string) => {
  const rel = path.relative(root, p);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
};

/**
 * A session belongs to a repo's board when it runs in the repo, but inside .entomatical only in the board's own
 * worktrees (.entomatical\wt). Anything else there, such as a test repo, is another project.
 */
export const inRepo = (repo: string, cwd: string) => {
  const board = path.join(repo, ".entomatical");
  return inside(repo, cwd) && (!inside(board, cwd) || inside(path.join(board, "wt"), cwd));
};

export function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Canonical async pause (Finding 19). */
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const syncSleepBuf = new Int32Array(new SharedArrayBuffer(4));
function syncSleep(ms: number): void {
  Atomics.wait(syncSleepBuf, 0, 0, ms);
}

let tmpSeq = 0;

// Adapted from vishalguptax/claude-code-manager src/core/atomicWrite.ts (commit 0e2d85f3,
// Apache-2.0). Modified: trimmed to the write-temp-then-rename core.
// Also retries the rename a few times: antivirus on Windows briefly locks files (EPERM/EBUSY/EACCES).
export function writeFileAtomic(filePath: string, data: string | Buffer, durable = false): void {
  const tmp = `${filePath}.${process.pid}.${++tmpSeq}.tmp`;
  let renamed = false;
  try {
    if (durable) { const fd = fs.openSync(tmp, "w"); try { writeWhole(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
    else fs.writeFileSync(tmp, data);
    for (let attempt = 1; ; attempt++) {
      try {
        fs.renameSync(tmp, filePath);
        renamed = true;
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (attempt >= 4 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw err;
        syncSleep(50 * attempt); // yields without 100% CPU busy-wait; at most 300 ms in total
      }
    }
  } finally {
    if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch { /* preserve original error if temp is locked */ }
  }
}

let pass: Map<object, Map<string, { value: unknown }>> | undefined;
/**
 * Runs `work` as one read pass: inside it every perPass reader answers each key once. A pass started inside a pass joins it. The board's
 * redraw and tick ask the same files about every card several times on the extension host's one thread; in the host's profiles of
 * 25 November 2026 (181 cards) those repeats were about a third of each freeze.
 */
export function readPass<T>(work: () => T): T {
  if (pass) return work();
  pass = new Map();
  try { return work(); } finally { pass = undefined; }
}
/** The read pass under way, if any: an object that stays the same for the whole pass (for callers keeping their own per-pass caches). */
export const passToken = (): object | undefined => pass;

/** One stat per path inside a read pass; null when absent or unreadable. */
const statInPass = perPass((file: string): fs.Stats | null => {
  try { return fs.statSync(file); } catch { return null; }
});
/**
 * `read`, answered once per key inside a read pass and every time outside one. A read that throws is asked again. Only for what other
 * processes write (transcripts, rollouts, folder listings): code that writes a file and reads it back in the same pass must not use it.
 */
export function perPass<T>(read: (key: string) => T): (key: string) => T {
  const reader = {};
  return (key) => {
    if (!pass) return read(key);
    let seen = pass.get(reader);
    if (!seen) pass.set(reader, seen = new Map());
    let hit = seen.get(key) as { value: T } | undefined;
    if (!hit) seen.set(key, hit = { value: read(key) });
    return hit.value;
  };
}

/** writeFileAtomic plus fsync of the file and (not on Windows, which cannot open a folder) its folder: the record survives a power cut. */
export function writeFileDurable(filePath: string, data: string): void {
  writeFileAtomic(filePath, data, true);
  fsyncDir(path.dirname(filePath));
}
/** Appends one line and fsyncs it (journals). */
export function appendDurable(filePath: string, line: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const fd = fs.openSync(filePath, "a");
  try { writeWhole(fd, line.endsWith("\n") ? line : line + "\n"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
/** fs.writeSync reports a short write (a full disk) only by its count: that is an error here, never a silently torn record. */
function writeWhole(fd: number, data: string | Buffer) {
  const bytes = typeof data === "string" ? Buffer.from(data) : data;
  if (fs.writeSync(fd, bytes) !== bytes.length) throw new Error("Short write: the disk may be full");
}
function fsyncDir(dir: string) {
  if (process.platform === "win32") return;
  try { const fd = fs.openSync(dir, "r"); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } } catch { /* best effort */ }
}

// ---- Phase 4 (master plan section 11, "External-effect recovery"): durable operation records ----
// One file per operation under .entomatical/operations/<id>.json, written durably before and after its effect. Intent is persisted
// (prepared) before the effect; the observed outcome (effect-observed) before the board's own bookkeeping; committed after it.
// uncertain: the board cannot tell whether the effect happened; nothing replays it until the user or reconciliation settles it.
// abandoned: the effect is known not to have happened (a refusal or reconciliation that found the refs unchanged).
export type OpState = "prepared" | "effect-observed" | "committed" | "uncertain" | "abandoned";
export interface Operation {
  id: string; kind: "integrate" | "target"; card: string; run: string; actor: string;
  /** The board instance that carries it out; another owner leaves a young record alone (it may still be in flight). */
  owner?: string;
  /** the user's explicit authorization for a target effect: when, whether push was granted, and what he acknowledged. */
  authorization?: { by: "user"; at: string; merge: true; push: boolean; acks?: string[] };
  /** What had to hold just before the effect: exact revisions and refs (candidate, target sha, destination head, submitted head). */
  pre: Record<string, string | boolean | undefined>;
  state: OpState; at: string; updated: string;
  /** Result facts: refs after, conflict files, the reason it was abandoned or uncertain. */
  result?: Record<string, unknown>;
  /** The effect succeeded but removing worktrees or branches did not: only cleanup is retried, never the merge or push. */
  cleanup?: "pending" | "done";
  /** Who settled it: the user acknowledging an uncertain one, or reconciliation finding the refs unchanged. */
  settled?: { by: "user" | "reconcile"; at: string };
}
export const OPEN_OPS: OpState[] = ["prepared", "effect-observed", "uncertain"];
const isSettledOp = (op: Operation) =>
  op.state === "abandoned"
  || (op.state === "committed" && (op.kind === "integrate" ? op.cleanup === "done" || op.result?.outcome === "conflict" : op.cleanup !== "pending"));
export class Operations {
  private readonly closedFiles = new Set<string>();
  constructor(private dir: string) {}
  private file(id: string) { return path.join(this.dir, `${id}.json`); }
  private readFile(name: string): Operation {
    const p = path.join(this.dir, name);
    try { return JSON.parse(fs.readFileSync(p, "utf8")); }
    // A damaged record is never read as "no operation": it becomes an uncertain one, kept beside the damaged bytes.
    catch { return { id: name.slice(0, -5), kind: "target", card: "?", run: "?", actor: "?", pre: {}, state: "uncertain", at: "", updated: "", result: { damaged: p } }; }
  }
  list(): Operation[] {
    let names: string[] = [];
    try { names = fs.readdirSync(this.dir).filter((n) => n.endsWith(".json")); } catch { return []; }
    const out: Operation[] = [];
    for (const n of names) {
      const op = this.readFile(n);
      if (isSettledOp(op)) this.closedFiles.add(n);
      else this.closedFiles.delete(n);
      out.push(op);
    }
    return out.sort((a, b) => a.at.localeCompare(b.at));
  }
  /** Lists operations that may still need reconciliation, skipping files already known to be committed (with cleanup done) or abandoned. */
  listOpen(): Operation[] {
    let names: string[] = [];
    try { names = fs.readdirSync(this.dir).filter((n) => n.endsWith(".json")); } catch { return []; }
    const out: Operation[] = [];
    for (const n of names) {
      if (this.closedFiles.has(n)) continue;
      const op = this.readFile(n);
      if (isSettledOp(op)) { this.closedFiles.add(n); continue; }
      out.push(op);
    }
    return out.sort((a, b) => a.at.localeCompare(b.at));
  }
  get(id: string): Operation | undefined {
    if (!id || /[\\/]/.test(id) || id === "." || id === "..") return undefined;
    const name = `${id}.json`, p = path.join(this.dir, name);
    try { fs.accessSync(p, fs.constants.F_OK); } catch { return undefined; }
    const op = this.readFile(name);
    if (isSettledOp(op)) this.closedFiles.add(name);
    else this.closedFiles.delete(name);
    return op;
  }
  open(o: Omit<Operation, "id" | "state" | "at" | "updated">): Operation {
    const at = new Date().toISOString();
    const op: Operation = { ...o, id: `${o.kind}-${o.card}-${Date.parse(at).toString(36)}-${Math.random().toString(36).slice(2, 6)}`, state: "prepared", at, updated: at };
    fs.mkdirSync(this.dir, { recursive: true });
    writeFileDurable(this.file(op.id), JSON.stringify(op, null, 1));
    this.closedFiles.delete(`${op.id}.json`);
    return op;
  }
  set(op: Operation, patch: Partial<Operation>): Operation {
    Object.assign(op, patch, { updated: new Date().toISOString() });
    writeFileDurable(this.file(op.id), JSON.stringify(op, null, 1));
    const name = `${op.id}.json`;
    if (isSettledOp(op)) this.closedFiles.add(name);
    else this.closedFiles.delete(name);
    return op;
  }
  clearCache() { this.closedFiles.clear(); }
}

// ---- Phase 4: durable request journal (inbox) ----
// inbox/done keeps only the newest 200 answers, so a nonce seen before must be remembered elsewhere for as long as a replay could come.
// Each request is journaled "started" (with a hash of its body) before it is handled, and "answered" after; the answer itself is kept
// only when writing it failed, so the next pass answers from the journal instead of handling the request again.
export const REQUEST_HORIZON_MS = 30 * 24 * 3600_000;
export interface RequestEntry { nonce: string; hash: string; state: "started" | "answered"; at: number; answer?: Record<string, unknown> }
export class RequestJournal {
  private entries?: Map<string, RequestEntry>;
  private seenStat = "";
  /** The file ends in a torn line: the next entry starts on a new line, or it would be lost with the torn bytes. */
  private torn = false;
  constructor(private file: string, private horizonMs = REQUEST_HORIZON_MS) {}
  /** Read again whenever the file changed since this window last read or wrote it: another owner window may have journaled requests. */
  private load(): Map<string, RequestEntry> {
    const st = fs.statSync(this.file, { throwIfNoEntry: false }), stat = st ? `${st.size}:${st.mtimeMs}` : "";
    if (this.entries && stat === this.seenStat) return this.entries;
    const m = new Map<string, RequestEntry>();
    let text = "", nextStat = stat;
    if (st) {
      try { text = fs.readFileSync(this.file, "utf8"); } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e;
        nextStat = "";
      }
    }
    this.seenStat = nextStat;
    this.torn = text !== "" && !text.endsWith("\n");
    for (const line of text.split("\n")) { if (!line) continue; try { const e = JSON.parse(line) as RequestEntry; m.set(e.nonce, { ...m.get(e.nonce), ...e }); } catch { /* a torn last line */ } }
    return (this.entries = m);
  }
  get(nonce: string): RequestEntry | undefined { return this.load().get(nonce); }
  /** Shown to get() only once it is on disk (RT-12). A failed append may have left part or all of the line, so the next read decides from the file. */
  record(e: RequestEntry) {
    const m = this.load();
    try { appendDurable(this.file, (this.torn ? "\n" : "") + JSON.stringify(e)); } catch (err) { this.entries = undefined; throw err; }
    m.set(e.nonce, e);
    this.torn = false;
    const st = fs.statSync(this.file, { throwIfNoEntry: false });
    this.seenStat = st ? `${st.size}:${st.mtimeMs}` : "";
  }
  private compacted = 0;
  /**
   * Drops entries older than the horizon once the file passes 1 MB and has doubled since the last compaction (so a busy month of
   * requests is not rewritten on every pass). Requests older than the horizon are refused, never replayed.
   */
  compact(now = Date.now()) {
    let size = 0;
    try { size = fs.statSync(this.file).size; } catch { return; }
    if (size < Math.max(1_000_000, 2 * this.compacted)) return;
    const keep = [...this.load().values()].filter((e) => now - e.at < this.horizonMs);
    const text = keep.map((e) => JSON.stringify(e)).join("\n") + (keep.length ? "\n" : "");
    writeFileDurable(this.file, text); // a failure leaves the old file and the cache that matches it
    this.entries = new Map(keep.map((e) => [e.nonce, e]));
    this.torn = false;
    this.compacted = Buffer.byteLength(text);
    const st = fs.statSync(this.file, { throwIfNoEntry: false });
    this.seenStat = st ? `${st.size}:${st.mtimeMs}` : "";
  }
  get horizon() { return this.horizonMs; }
}

/**
 * Owner lock for a repo's board. The owner rewrites the file with a timestamp on every tick; a claimant defers
 * only to an owner whose heartbeat is fresh and whose pid is alive. A pid alone is not trusted: Windows reuses
 * pids, and a closed window's pid came back as an unrelated process and locked the board.
 * The rewrite is a rename, never a truncate, and a failed read is tried once more a few ms later. Otherwise a
 * claimant that polls just as the owner renews finds the file empty or locked, reads that as "no owner" and takes the board.
 */
/**
 * takeover: only a window's own tick may take the board from a stale or dead owner, since only the tick reloads the old owner's last
 * save first; any other call (a hook-driven update, a click) refuses until then. A takeover rereads the file 10 ms after writing
 * it and holds only if it still names this window: two windows taking over at once would both think they won.
 */
const PROCESS_OWNER_ID = crypto.randomBytes(8).toString("hex");
export function claimOwner(
  file: string,
  pid = process.pid,
  now = Date.now(),
  staleMs = 15_000,
  isAlive: (pid: number) => boolean = alive,
  takeover = false,
  instanceId = PROCESS_OWNER_ID,
): boolean {
  type ReadResult =
    | { kind: "ok"; data: { pid?: unknown; id?: unknown; at?: unknown } }
    | { kind: "missing" }
    | { kind: "corrupt" }
    | { kind: "transient" };
  const read = (): ReadResult => {
    let raw: string;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch (e) {
      return (e as NodeJS.ErrnoException)?.code === "ENOENT" ? { kind: "missing" } : { kind: "transient" };
    }
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? { kind: "ok", data: parsed as { pid?: unknown; id?: unknown; at?: unknown } }
        : { kind: "corrupt" };
    } catch {
      return { kind: "corrupt" };
    }
  };
  let res = read();
  if (res.kind !== "ok") {
    syncSleep(10); // 10 ms, only after a failed read: the owner may be replacing the file right now
    res = read();
  }
  if (res.kind === "transient") return false; // persistent EBUSY/EPERM: never overwrite a potentially live owner
  const o = res.kind === "ok" ? res.data : {};
  const matchesSelf = o.pid === pid && (o.id === undefined || o.id === instanceId);
  if (matchesSelf) {
    writeFileAtomic(file, JSON.stringify({ pid, id: instanceId, at: now }));
    return true;
  }
  const fresh = typeof o.at === "number" && now - o.at < staleMs;
  if (!takeover || (fresh && typeof o.pid === "number" && isAlive(o.pid))) return false;
  writeFileAtomic(file, JSON.stringify({ pid, id: instanceId, at: now }));
  syncSleep(10);
  const after = read();
  return after.kind === "ok" && after.data.pid === pid && after.data.id === instanceId;
}

/**
 * The machine-wide owner file of the 15-minute usage check. It was the call ledger's (removed 4 December 2026), and older builds still
 * claim it, so a window of either never runs the check beside the other.
 */
export const MACHINE_OWNER = path.join(process.env.ENTOMATICAL_LEDGER_DIR || path.join(os.homedir(), ".entomatical", "ledger"), "owner.json");
/** Runs `job` every `everyMs` in one window per machine: each window claims `file` every `claimMs` (taken over after 3 missed claims). */
export function whileMachineOwner(everyMs: number, job: () => unknown, file = MACHINE_OWNER, claimMs = 30_000, pid = process.pid) {
  let owned = false;
  const instanceId = crypto.randomBytes(8).toString("hex");
  const claim = () => {
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); owned = claimOwner(file, pid, Date.now(), 3 * claimMs, undefined, true, instanceId); } catch { owned = false; }
  };
  // Another window may have taken the file since this one's last claim; fail closed if unreadable or owned elsewhere.
  const mine = () => {
    try {
      const o = JSON.parse(fs.readFileSync(file, "utf8"));
      return typeof o?.pid === "number" && o.pid === pid && (!o.id || o.id === instanceId);
    } catch {
      return false;
    }
  };
  const claimer = setInterval(claim, claimMs), first = setTimeout(claim, 5_000);
  claimer.unref?.();
  first.unref?.();
  const runner = setInterval(() => {
    if (!owned) return;
    if (!mine()) { owned = false; return; }
    Promise.resolve().then(job).catch((e) => console.error(`Entomatical: scheduled job failed: ${e instanceof Error ? e.message : String(e)}`));
  }, everyMs);
  runner.unref?.();
  return { dispose: () => { clearInterval(claimer); clearTimeout(first); clearInterval(runner); } };
}

// The CLI keeps <config dir>/sessions/<pid>.json while it runs: pid, sessionId, cwd, name, status (busy | idle).
// Undocumented; seen in CLI 2.1.299 and 2.1.300. Read only.
// A crashed session's file whose pid got reused would read as alive. On Linux the CLI writes procStart, its process's start time
// (/proc/<pid>/stat field 22: equal for a live CLI 2.1.318 session, checked 4 Nov 2026), so a different process with that pid is ignored.
// On Windows (VAL-03) procStart is a FILETIME; to avoid blocking hot synchronous scans with per-PID spawns, we keep a short-lived
// batched async cache refreshed in the background and reject whenever a verified start time disagrees with recorded procStart.
const WIN_PROC_START_TTL_MS = 10_000;
const WIN_PROC_START_RECHECK_MS = 1_000;
const WIN_PROC_START_CACHE_MAX = 512;
const winProcStartCache = new Map<number, { start: string | null; at: number }>();
const winProcStartPending = new Set<number>();
let winProcStartTimer: NodeJS.Timeout | undefined;
let winProcStartInFlight: Promise<void> | undefined;

async function queryWindowsProcessStarts(pids: number[]): Promise<Map<number, string | undefined>> {
  const valid = [...new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 0))];
  const out = new Map<number, string | undefined>();
  if (!valid.length) return out;
  // Every pid is a checked positive integer, so nothing untrusted enters the command.
  const list = valid.join(",");
  const ps = `$ErrorActionPreference = 'SilentlyContinue'; @(${list}) | ForEach-Object { $id = $_; $t = $null; try { $t = (Get-Process -Id $id -ErrorAction Stop).StartTime.ToFileTimeUtc() } catch { try { $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction Stop; if ($p -and $p.CreationDate) { $t = $p.CreationDate.ToFileTimeUtc() } } catch {} }; if ($t) { "$id=$t" } }`;
  try {
    const stdout = (await promisify(execFile)(programPath("powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", ps], { timeout: 15_000, windowsHide: true })).stdout;
    for (const line of stdout.split(/\r?\n/)) {
      const m = /^(\d+)=(\d+)$/.exec(line.trim());
      if (m) out.set(Number(m[1]), m[2]);
    }
  } catch { /* query unavailable: callers fall back conservatively */ }
  return out;
}

let windowsProcessStartReader: (pids: number[]) => Promise<Map<number, string | undefined>> = queryWindowsProcessStarts;

function cacheWinProcStart(pid: number, start: string | null, now = Date.now()) {
  if (winProcStartCache.has(pid)) winProcStartCache.delete(pid);
  winProcStartCache.set(pid, { start, at: now });
  while (winProcStartCache.size > WIN_PROC_START_CACHE_MAX) winProcStartCache.delete(winProcStartCache.keys().next().value!);
}

/** Refreshes cached Windows process start times for `pids` (or all queued PIDs) in one batched async lookup. */
export function refreshWindowsProcessStarts(pids?: number[]): Promise<void> {
  if (pids) for (const pid of pids) if (Number.isInteger(pid) && pid > 0) winProcStartPending.add(pid);
  if (!winProcStartPending.size) return winProcStartInFlight ?? Promise.resolve();
  const run = async () => {
    while (winProcStartPending.size) {
      const batch = [...winProcStartPending];
      winProcStartPending.clear();
      let results: Map<number, string | undefined>;
      try { results = await windowsProcessStartReader(batch); } catch { results = new Map(); }
      const now = Date.now();
      for (const pid of batch) {
        const start = results.get(pid);
        cacheWinProcStart(pid, start && /^\d+$/.test(start) ? start : null, now);
      }
    }
  };
  const next = (winProcStartInFlight ?? Promise.resolve()).then(run, run);
  winProcStartInFlight = next.finally(() => { if (winProcStartInFlight === next) winProcStartInFlight = undefined; });
  return winProcStartInFlight;
}

function queueWindowsProcessStart(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  winProcStartPending.add(pid);
  if (winProcStartTimer) return;
  // Coalesce all PIDs discovered during a single synchronous liveSessions() scan into one batched query.
  winProcStartTimer = setTimeout(() => {
    winProcStartTimer = undefined;
    void refreshWindowsProcessStarts();
  }, 0);
  winProcStartTimer.unref?.();
}

/** Test hook for deterministic Windows process-start verification without spawning PowerShell. */
export function setWindowsProcessStartReaderForTest(reader?: (pids: number[]) => Promise<Map<number, string | undefined>>) {
  windowsProcessStartReader = reader ?? queryWindowsProcessStarts;
  winProcStartCache.clear();
  winProcStartPending.clear();
  if (winProcStartTimer) { clearTimeout(winProcStartTimer); winProcStartTimer = undefined; }
}

export const sameProcess = (s: { pid: number; procStart?: unknown }, platform: NodeJS.Platform = process.platform, now = Date.now()): boolean => {
  // Only the numeric form checked (Linux: clock ticks since boot; Windows: FILETIME): a CLI that wrote it another way must not make every live session look gone.
  if (typeof s.procStart !== "string" || !/^\d+$/.test(s.procStart)) return true;
  if (platform === "linux") {
    try {
      const stat = fs.readFileSync(`/proc/${s.pid}/stat`, "utf8");
      return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] === s.procStart; // fields after "(comm)" start at field 3
    } catch { return true; } // unreadable: alive() already said it runs
  }
  if (platform === "win32") {
    if (!Number.isInteger(s.pid) || s.pid <= 0 || !/^\d{17,19}$/.test(s.procStart)) return true;
    const hit = winProcStartCache.get(s.pid);
    if (hit && now - hit.at < WIN_PROC_START_TTL_MS) {
      if (hit.start === null) return true; // start time truly could not be queried: conservative fallback
      const matches = sameStart(hit.start, s.procStart, "win32");
      if (!matches && now - hit.at >= WIN_PROC_START_RECHECK_MS) queueWindowsProcessStart(s.pid);
      return matches;
    }
    queueWindowsProcessStart(s.pid);
    if (hit && hit.start !== null && !sameStart(hit.start, s.procStart, "win32")) return false;
    return true;
  }
  return true;
};

// ---- M-02: one process by its pid and when it started ----
// A pid alone names whichever process holds it now: Windows gave a stopped helper's pid to an unrelated process within the same
// recovery (12 November 2026, card d99db8). The CLI's session file records when its process started (procStart), in the form the OS
// reports it: Linux, clock ticks since boot (/proc/<pid>/stat field 22, checked 4 November 2026, CLI 2.1.318); Windows, the process's
// creation time as a FILETIME (equal to Get-Process's StartTime.ToFileTimeUtc() for 3 of 3 live sessions, 19 November 2026, CLI 2.1.328).

/**
 * A process the board recorded as one card's own: its pid, when it started (when the record says), and what it is, in words.
 * read: `started` is this OS's own reading (processStart), not what a session file said, so it compares with a later reading
 * whatever form the CLI writes.
 */
export interface OwnedProcess { pid: number; started?: string; what: string; read?: boolean }

/**
 * Two start times name the same start. On Windows to the microsecond: the second reading below (CIM) has no finer digit. For 5 of 5
 * live sessions on 19 November 2026 (CLI 2.1.328, powershell.exe 5.1) Get-Process gave procStart itself and CIM gave procStart with
 * its last digit as 0.
 */
export const sameStart = (a: string, b: string, platform: NodeJS.Platform = process.platform) =>
  platform === "win32" && a.length > 1 && b.length > 1 ? a.slice(0, -1) === b.slice(0, -1) : a === b;

/** When a live process started, in procStart's form; undefined when it is gone, cannot be read, or this OS has no reading. */
export async function processStart(pid: number): Promise<string | undefined> {
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  if (process.platform === "linux") {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] || undefined;
    } catch { return undefined; }
  }
  if (process.platform !== "win32") return undefined;
  try {
    // The pid is a checked integer, and nothing else is put in the command. Get-Process is refused the start time of a process that
    // runs elevated or as another user ("Access is denied"); CIM reads it for those too, to the microsecond (sameStart).
    const ps = `$ErrorActionPreference = 'Stop'; try { (Get-Process -Id ${pid}).StartTime.ToFileTimeUtc() } catch { $p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; if ($p -and $p.CreationDate) { $p.CreationDate.ToFileTimeUtc() } }`;
    const out = (await promisify(execFile)(programPath("powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", ps], { timeout: 15_000, windowsHide: true })).stdout.trim();
    if (/^\d+$/.test(out)) {
      cacheWinProcStart(pid, out);
      return out;
    }
    return undefined;
  } catch { return undefined; }
}

/**
 * Whether a recorded process has ended. Gone: "exited". There with the recorded start: "running". There, started at another time
 * than recorded: "replaced". The pid is another process's now, provided the two times are in the same form; the caller decides
 * that (a session file's form is the CLI's own and undocumented). There, with no start recorded or none readable: "unknown", which
 * is never taken for an exit.
 */
export async function ownerState(p: OwnedProcess, isAlive: (pid: number) => boolean = alive, startOf: (pid: number) => Promise<string | undefined> = processStart): Promise<"exited" | "replaced" | "running" | "unknown"> {
  if (!isAlive(p.pid)) return "exited";
  if (!p.started) return "unknown";
  const now = await startOf(p.pid);
  if (now === undefined) return isAlive(p.pid) ? "unknown" : "exited"; // it ended between the two looks, or cannot be read
  return sameStart(now, p.started) ? "running" : "replaced";
}

export function liveSessions(repo: string): LiveSession[] {
  return accountFolders().flatMap((configDir) => {
    const dir = configDir || DEFAULT_DIR;
    const account = found.find((a) => a.configDir === configDir)?.name; // unknown until discoverAccounts finishes
    let files: string[];
    try {
      files = fs.readdirSync(path.join(dir, "sessions")).filter((f) => f.endsWith(".json"));
    } catch {
      return [];
    }
    return files.flatMap((f) => {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(dir, "sessions", f), "utf8"));
        const ok = typeof s.pid === "number" && typeof s.sessionId === "string" && typeof s.cwd === "string";
        if (ok && !alive(s.pid)) {
          if (process.platform === "win32") winProcStartCache.delete(s.pid);
          return [];
        }
        return ok && inRepo(repo, s.cwd) && sameProcess(s)
          ? [{ pid: s.pid, sessionId: s.sessionId, cwd: s.cwd, status: s.status, configDir: dir, account, name: sessionName(s), address: typeof s.name === "string" && s.name ? s.name : undefined,
            ...(typeof s.nameSource === "string" ? { nameSource: s.nameSource } : {}),
            ...(typeof s.statusUpdatedAt === "number" ? { statusUpdatedAt: s.statusUpdatedAt } : {}),
            ...(typeof s.kind === "string" ? { kind: s.kind } : {}),
            ...(typeof s.jobId === "string" && /^[a-zA-Z0-9-]{1,80}$/.test(s.jobId) ? { jobId: s.jobId } : {}),
            ...(typeof s.procStart === "string" && /^\d+$/.test(s.procStart) ? { procStart: s.procStart } : {}) }]
          : [];
      } catch {
        return []; // mid-write or not ours
      }
    });
  });
}

/** A session file's name, unless it is the CLI's placeholder (nameSource "derived": folder name plus two hex digits, e.g. "c40724-15"). */
export const sessionName = (s: { name?: unknown; nameSource?: unknown }) => (typeof s.name === "string" && s.nameSource !== "derived" ? s.name : undefined);

// Seen values: busy, idle, or no status at all. CLI 2.1.312 also writes "waiting" (with waitingFor) while a dialog such as a permission
// prompt waits on the user; an older CLI may not, and its wait still reads as review.
export const statusOf = (s: LiveSession): Status => s.cardStatus ?? (s.status === "busy" ? "running" : s.status === "waiting" ? "needs-input" : "review");

export const transcriptPath = (configDir: string, cwd: string, sessionId: string) =>
  path.join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);

/** Where one Claude session's files sit: its transcripts (<id>.jsonl) and its session folders (<id>, which hold subagents/). */
export interface SessionPlaces { transcripts: string[]; folders: string[] }

/** Rebuilt at most this often (ms), or sooner when a caller's file has gone, but then at most every SESSION_INDEX_FORCED_MS. */
export const SESSION_INDEX_MS = 60_000;
const SESSION_INDEX_FORCED_MS = 5_000;
const FORCED_CHECK_LIMIT = 512;
const PROJECT_FOLDER_CACHE_LIMIT = 512;
type ProjectFolderListing = { mtimeMs: number; scannedAt: number; transcripts: [string, string][]; folders: [string, string][] };
let sessionIndex: { at: number; dirs: string; projectDirs: string[]; places: Map<string, SessionPlaces> } | undefined;
const projectFolderCache = new Map<string, ProjectFolderListing>();
const forcedChecks = new Map<string, { at: number; misses: number }>();
let sessionListings = 0;

/**
 * Every Claude session's files under <config folder>/projects/<any project folder>, for each config folder given. A resumed session
 * can sit under another account and another project folder than its card computes: card 19d7e9 (9 November 2026) ran in a worktree that
 * was merged and deleted, then was resumed from the main checkout under another account, whose cwd had a lower-case drive letter
 * ("c--..." beside "C--..."), so its subagents were only there. One listing serves every card; `generation` changes when it is redone.
 */
export function sessionPlaces(configDirs: string[], sessionId: string, force = false, now = Date.now()): SessionPlaces & { generation: number } {
  const dirs = configDirs.map((d) => path.resolve(d || DEFAULT_DIR)).filter((d, i, all) => all.findIndex((e) => norm(e) === norm(d)) === i);
  const key = dirs.join("\n");
  const age = sessionIndex ? now - sessionIndex.at : Infinity;
  if (!sessionIndex || sessionIndex.dirs !== key || age >= SESSION_INDEX_MS) {
    const places = new Map<string, SessionPlaces>();
    const place = (id: string) => places.get(id) ?? (places.set(id, { transcripts: [], folders: [] }), places.get(id)!);
    const projectDirs: string[] = [];
    const activeFolders = new Set<string>();
    for (const dir of dirs) {
      const projects = path.join(dir, "projects");
      let folders: fs.Dirent[];
      try { folders = fs.readdirSync(projects, { withFileTypes: true }); } catch { continue; }
      for (const folder of folders) {
        if (!folder.isDirectory()) continue;
        const folderPath = path.join(projects, folder.name);
        projectDirs.push(folderPath);
        activeFolders.add(folderPath);
        let folderMtime = NaN;
        try { folderMtime = fs.statSync(folderPath).mtimeMs; } catch { continue; }
        let listing = projectFolderCache.get(folderPath);
        // Reuse unchanged project folders whose mtime settled before the last scan, avoiding re-reading idle projects.
        if (!listing || listing.mtimeMs !== folderMtime || listing.mtimeMs >= listing.scannedAt - 2_000) {
          let entries: fs.Dirent[];
          try { entries = fs.readdirSync(folderPath, { withFileTypes: true }); } catch { projectFolderCache.delete(folderPath); continue; }
          const transcripts: [string, string][] = [], subFolders: [string, string][] = [];
          for (const e of entries) {
            const file = path.join(folderPath, e.name);
            if (e.isFile() && e.name.endsWith(".jsonl")) transcripts.push([e.name.slice(0, -6), file]);
            else if (e.isDirectory()) subFolders.push([e.name, file]);
          }
          listing = { mtimeMs: folderMtime, scannedAt: now, transcripts, folders: subFolders };
          lruSet(projectFolderCache, folderPath, listing, PROJECT_FOLDER_CACHE_LIMIT);
        }
        for (const [id, file] of listing.transcripts) place(id).transcripts.push(file);
        for (const [id, file] of listing.folders) place(id).folders.push(file);
      }
    }
    for (const cachedDir of [...projectFolderCache.keys()]) {
      if (!activeFolders.has(cachedDir)) projectFolderCache.delete(cachedDir);
    }
    forcedChecks.clear();
    sessionIndex = { at: now, dirs: key, projectDirs, places };
    sessionListings++;
  } else if (force && sessionId && !/[\\/]/.test(sessionId) && sessionId !== "." && sessionId !== "..") {
    // Targeted per-session refresh with miss backoff so one missing session never forces a global rebuild every 5 s.
    const prevForce = lruGet(forcedChecks, sessionId);
    const cooldown = prevForce ? Math.min(SESSION_INDEX_MS, SESSION_INDEX_FORCED_MS * Math.pow(2, Math.min(prevForce.misses, 4))) : SESSION_INDEX_FORCED_MS;
    const since = prevForce ? now - prevForce.at : age;
    if (since >= cooldown) {
      const projectDirs: string[] = [];
      for (const dir of dirs) {
        const projects = path.join(dir, "projects");
        let folders: fs.Dirent[];
        try { folders = fs.readdirSync(projects, { withFileTypes: true }); } catch { continue; }
        for (const folder of folders) if (folder.isDirectory()) projectDirs.push(path.join(projects, folder.name));
      }
      sessionIndex.projectDirs = projectDirs;
      const transcripts: string[] = [], folders: string[] = [];
      for (const folderPath of projectDirs) {
        const tFile = path.join(folderPath, `${sessionId}.jsonl`);
        try { if (fs.statSync(tFile).isFile()) transcripts.push(tFile); } catch { /* not here */ }
        const sDir = path.join(folderPath, sessionId);
        try { if (fs.statSync(sDir).isDirectory()) folders.push(sDir); } catch { /* not here */ }
      }
      if (transcripts.length || folders.length) {
        sessionIndex.places.set(sessionId, { transcripts, folders });
        lruSet(forcedChecks, sessionId, { at: now, misses: 0 }, FORCED_CHECK_LIMIT);
      } else {
        sessionIndex.places.delete(sessionId);
        lruSet(forcedChecks, sessionId, { at: now, misses: (prevForce?.misses ?? 0) + 1 }, FORCED_CHECK_LIMIT);
      }
      sessionListings++;
    }
  }
  const found = sessionIndex.places.get(sessionId);
  return { transcripts: found?.transcripts ?? [], folders: found?.folders ?? [], generation: sessionListings };
}
/** Drops the listing, so the next sessionPlaces call lists again. Tests use it. */
export const forgetSessionPlaces = () => {
  sessionIndex = undefined;
  projectFolderCache.clear();
  forcedChecks.clear();
};

/**
 * The Claude Code panel lists past sessions from its workspace's own project folder only (includeWorktrees: false,
 * extension 2.1.308), so a session run in a task worktree never shows in its history. Hard-link the transcript into
 * the repo's project folder of each config folder: the same append-only file under a second name, never a copy.
 * A config folder on another filesystem or drive (EXDEV) cannot hold a hard link, and a copy would go stale as the
 * session appends, so that folder is skipped: once, quietly, and never retried. Returns the links made.
 */
export function linkIntoHistory(transcript: string, configDirs: string[], repo: string, sessionId: string): string[] {
  let srcDev: number;
  try { srcDev = fs.statSync(transcript).dev; } catch { return []; }
  const made: string[] = [];
  const dirs = configDirs.filter((d, i) => configDirs.findIndex((e) => norm(e) === norm(d)) === i);
  for (const dir of dirs) {
    const seen = transcriptPath(dir, repo, sessionId);
    const pair = `${srcDev}\n${norm(dir)}`;
    if (norm(seen) === norm(transcript) || crossDevice.has(pair) || fs.existsSync(seen)) continue;
    const created = fs.mkdirSync(path.dirname(seen), { recursive: true });
    try {
      fs.linkSync(transcript, seen);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EEXIST") continue;
      if (code !== "EXDEV") throw e;
      if (crossDevice.size >= CROSS_DEVICE_LIMIT) crossDevice.delete(crossDevice.values().next().value!);
      crossDevice.add(pair);
      if (created) fs.rmSync(created, { recursive: true, force: true }); // only the empty folders made just now
      continue;
    }
    made.push(seen);
  }
  return made;
}
/** Source device and target config folder pairs that sit on different filesystems: linkIntoHistory does not try them again. */
const CROSS_DEVICE_LIMIT = 256;
const crossDevice = new Set<string>();

/**
 * Makes a saved conversation resumable from another account folder: `claude --resume` looks for the transcript under its own
 * CLAUDE_CONFIG_DIR. Links the transcript and the files of its session folder (subagent transcripts) to `dest`, falling back to a
 * copy where a hard link is refused (another drive). A conversation is not a login; no credential file is touched.
 * Returns the files made.
 */
export function carryTranscript(transcript: string, dest: string): string[] {
  if (!fs.existsSync(transcript) || norm(transcript) === norm(dest)) return [];
  const made: string[] = [];
  const place = (from: string, to: string) => {
    if (fs.existsSync(to)) {
      // The same file (a hard link) is as long as its source. A shorter one is a copy an earlier move left (another drive): resuming it
      // would drop everything said since, so it is set aside and placed again.
      if (fs.statSync(to).size >= fs.statSync(from).size) return;
      fs.renameSync(to, `${to}.${Date.now()}.stale`);
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try { fs.linkSync(from, to); } catch { fs.copyFileSync(from, to); }
    made.push(to);
  };
  place(transcript, dest);
  const folder = transcript.replace(/\.jsonl$/, ""), destFolder = dest.replace(/\.jsonl$/, "");
  const walk = (dir: string) => {
    for (const entry of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
      const from = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(from);
      else if (entry.isFile()) place(from, path.join(destFolder, path.relative(folder, from)));
    }
  };
  if (folder !== transcript) walk(folder);
  return made;
}

/**
 * The model a saved Claude conversation last ran on: `message.model` of its last assistant message, as the CLI wrote it (a full id,
 * "claude-haiku-5-5"). The CLI's own notices ("<synthetic>") and a subagent's lines name no model the conversation ran on. Read
 * backwards from the end of the file, at most 4 MB of it. Undefined when none is found or the file cannot be read.
 */
export function lastModel(file: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size, step = 256 * 1024;
    let tail = Buffer.alloc(0); // from the piece read last: the start of a line whose beginning is not read yet
    for (let end = size; end > 0 && size - end < 4 * 1024 * 1024; ) {
      const start = Math.max(0, end - step), piece = Buffer.alloc(end - start);
      const count = fs.readSync(fd, piece, 0, piece.length, start);
      tail = Buffer.concat([piece.subarray(0, count), tail]);
      end = start;
      const cut = start ? tail.indexOf(10) + 1 : 0; // before the first line break the line is cut, unless the file starts here
      if (start && !cut) continue;
      const lines = tail.subarray(cut).toString("utf8").split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes('"assistant"') || !lines[i].includes('"model"')) continue;
        try {
          const entry = JSON.parse(lines[i]);
          const model = entry.type === "assistant" && !entry.isSidechain ? entry.message?.model : undefined;
          if (typeof model === "string" && model && !model.startsWith("<")) return model;
        } catch { /* a line still being written */ }
      }
      tail = tail.subarray(0, cut);
    }
  } catch { /* no file, or unreadable: unknown */ } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return undefined;
}

/** One prompt the user sent and, once the turn answered it, the assistant's final text (first 600 characters). */
export interface Exchange { text: string; reply?: string; replyStatus?: "partial" }
export const REPLY_CAP = 600;

const CACHE_LIMIT = 2048; // transcriptTurns: above any board's card count (256 thrashed a 282-card board on every redraw)
const CACHE_BYTE_LIMIT = 32 * 1024 * 1024;
const TITLE_CACHE_LIMIT = 1024;
const AGENT_PARSE_CACHE_LIMIT = 1024;
const AGENT_SUMMARY_CACHE_LIMIT = 4096;
const AGENT_META_CACHE_LIMIT = 2048;
const INTERRUPTED_CACHE_LIMIT = 1024;
const USAGE_CACHE_LIMIT = 256;
const REPLY_CACHE_LIMIT = 1024;
const TITLE_MAX_LINE = 256 * 1024;

/** Canonical LRU helpers (Finding 19): a hit moves the key to the newest end; a set past `limit` drops the oldest. Shared by other modules. */
export function lruGet<K, V>(map: Map<K, V>, key: K): V | undefined {
  const v = map.get(key);
  if (v !== undefined) { map.delete(key); map.set(key, v); }
  return v;
}
export function lruSet<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value!);
}

type TranscriptCacheEntry = { key: string; identity: string; offset: number; anchor: Buffer; exchanges: Exchange[]; times: number[]; view: { exchanges: Exchange[]; times: number[] }; bytes: number };
const cache = new Map<string, TranscriptCacheEntry>();
let cacheBytes = 0;

function estimateExchangesBytes(exchanges: Exchange[]): number {
  let bytes = 256;
  for (let i = 0; i < exchanges.length; i++) {
    const e = exchanges[i];
    bytes += (e.text.length + (e.reply ? e.reply.length : 0)) * 2 + 64;
  }
  return bytes;
}
function cacheDelete(file: string): void {
  const prev = cache.get(file);
  if (prev) { cacheBytes -= prev.bytes; cache.delete(file); }
}
function cacheSet(file: string, entry: TranscriptCacheEntry): void {
  cacheDelete(file);
  cache.set(file, entry);
  cacheBytes += entry.bytes;
  while (cache.size > CACHE_LIMIT || (cacheBytes > CACHE_BYTE_LIMIT && cache.size > 1)) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cacheDelete(oldest);
  }
}

const titleCache = new Map<string, { identity: string; size: number; mtime: number; offset: number; skipping?: boolean; custom?: string; generated?: string }>();
const interruptedCache = new Map<string, { key: string; value: boolean }>();
const subagentMetaCache = new Map<string, { key: string; meta: Record<string, string> }>();
const usageCache = new Map<string, { key: string; usage: Usage | undefined }>();

/** Clears all module-level session/transcript/subagent/usage caches. */
export function clearSessionCaches(): void {
  cache.clear();
  cacheBytes = 0;
  titleCache.clear();
  replyCache.clear();
  agentCache.clear();
  agentSummaries.clear();
  subagentMetaCache.clear();
  interruptedCache.clear();
  usageCache.clear();
  projectFolderCache.clear();
  forcedChecks.clear();
  sessionIndex = undefined;
  crossDevice.clear();
}

/** Follow Claude's title records, including stopped sessions. Later scans read only appended bytes.
 * customOnly: only a rename (custom-title), never Claude's generated ai-title. */
export function sessionTitle(file: string, opts: { customOnly?: boolean } = {}): string | undefined {
  const pick = (hit?: { custom?: string; generated?: string }) => hit?.custom || (opts.customOnly ? undefined : hit?.generated);
  const st0 = statInPass(file);
  if (!st0) {
    titleCache.delete(file);
    return undefined;
  }
  const id0 = `${st0.dev}:${st0.ino}`;
  let hit = lruGet(titleCache, file);
  if (hit?.identity === id0 && hit.size === st0.size && hit.mtime === st0.mtimeMs) return pick(hit);
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const st = fs.fstatSync(fd);
    const identity = `${st.dev}:${st.ino}`;
    if (hit?.identity === identity && hit.size === st.size && hit.mtime === st.mtimeMs) return pick(hit);
    if (!hit || hit.identity !== identity || st.size <= hit.size) hit = { identity, size: 0, mtime: 0, offset: 0, skipping: false };
    let position = hit.offset;
    let lineStartOffset = position;
    let skipping = !!hit.skipping;
    let fragments: Buffer[] = [];
    let fragmentBytes = 0;
    const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, Math.max(1, st.size - position)));
    while (position < st.size) {
      const count = fs.readSync(fd, chunk, 0, Math.min(chunk.length, st.size - position), position);
      if (!count) break;
      const chunkStart = position;
      position += count;
      const slice = chunk.subarray(0, count);
      let start = 0;
      for (let end = slice.indexOf(10); end >= 0; end = slice.indexOf(10, start)) {
        const piece = slice.subarray(start, end);
        start = end + 1;
        lineStartOffset = chunkStart + start;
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
        if (record.length <= TITLE_MAX_LINE) {
          const line = record.toString("utf8");
          if (line.includes('"custom-title"') || line.includes('"ai-title"')) {
            try {
              const entry = JSON.parse(line);
              if (entry.type === "custom-title" && typeof entry.customTitle === "string" && entry.customTitle.trim()) hit.custom = entry.customTitle.trim();
              if (entry.type === "ai-title" && typeof entry.aiTitle === "string" && entry.aiTitle.trim()) hit.generated = entry.aiTitle.trim();
            } catch { /* Preserve the last valid title. */ }
          }
        }
      }
      if (start < count && !skipping) {
        const rem = slice.subarray(start);
        if (fragmentBytes + rem.length > TITLE_MAX_LINE) {
          fragments = [];
          fragmentBytes = 0;
          skipping = true;
        } else {
          fragments.push(Buffer.from(rem));
          fragmentBytes += rem.length;
        }
      }
    }
    hit.offset = skipping ? position : lineStartOffset;
    hit.skipping = skipping;
    hit.size = st.size;
    hit.mtime = st.mtimeMs;
    lruSet(titleCache, file, hit, TITLE_CACHE_LIMIT);
    return pick(hit);
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") { titleCache.delete(file); return undefined; }
    return pick(titleCache.get(file));
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export interface Subagent {
  id: string;
  type: string;
  description: string;
  /** Finished: its last message was a final answer. Otherwise it is working, or died with its parent. */
  done: boolean;
  /** Tool calls so far. */
  steps: number;
  /** What it is doing right now: the last tool call or line of text. */
  doing: string;
  /** False when no transcript was read, so `steps` is not a count. Unset means the count is real. */
  known?: boolean;
  updated: number;
  model?: string;
  effort?: string;
  parentId?: string;
  lifecycle?: "hook" | "transcript";
}

/** Most bytes of one subagent transcript read per pass. */
export const MAX_SUBAGENT_READ = 8 * 1024 * 1024;

// Keep lightweight summaries across board redraws. The smaller cache keeps tool IDs and offsets for incremental reads.
// A redraw visits more than 512 transcript paths on some boards, including copies found under resumed sessions.
const agentSummaries = new Map<string, { key: string; agent: Subagent }>();
const agentCache = new Map<string, { key: string; agent: Subagent; offset: number; identity: string; toolIds: Set<string> }>();

/** One line describing a tool call, e.g. "Read src/board.ts". */
function toolLine(name: string, input: Record<string, unknown>): string {
  const arg = input.file_path ?? input.pattern ?? input.command ?? input.description ?? input.prompt ?? input.query ?? input.url ?? "";
  return `${name} ${String(arg).split("\n")[0]}`.trim().slice(0, 120);
}

/** One subagent transcript (`agent-<id>.jsonl`). Missing file returns undefined. */
export function readSubagent(file: string): Subagent | undefined {
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") {
      agentSummaries.delete(file);
      agentCache.delete(file);
    }
    return undefined;
  }
  const identity = `${st.dev}:${st.ino}`;
  const key = `${identity}:${st.size}:${st.mtimeMs}`;
  const summary = lruGet(agentSummaries, file);
  if (summary?.key === key) return summary.agent;
  const hit = lruGet(agentCache, file);
  if (hit?.key === key) {
    lruSet(agentSummaries, file, { key, agent: hit.agent }, AGENT_SUMMARY_CACHE_LIMIT);
    return hit.agent;
  }
  const metaFile = file.replace(/\.jsonl$/, ".meta.json");
  let meta: Record<string, string> = {};
  const mst = statInPass(metaFile);
  if (mst) {
    const mkey = `${mst.size}:${mst.mtimeMs}`;
    const mhit = lruGet(subagentMetaCache, metaFile);
    if (mhit?.key === mkey) {
      meta = mhit.meta;
    } else {
      try {
        meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
        lruSet(subagentMetaCache, metaFile, { key: mkey, meta }, AGENT_META_CACHE_LIMIT);
      } catch {
        // older layout or mid-write meta file
      }
    }
  } else {
    subagentMetaCache.delete(metaFile);
  }
  const previous = hit && hit.identity === identity && st.size >= hit.offset && st.size !== hit.offset ? hit : undefined;
  let offset = previous?.offset ?? 0;
  const toolIds = previous?.toolIds ?? new Set<string>();
  let steps = previous?.agent.steps ?? 0;
  let doing = previous?.agent.doing ?? "starting";
  let done = previous?.agent.done ?? false;
  let model = previous?.agent.model;
  // A subagent transcript can pass 512 MB, more than one string can hold. Read at most the last
  // MAX_SUBAGENT_READ bytes; steps then count only the tail that was read.
  const start = Math.max(offset, st.size - MAX_SUBAGENT_READ);
  let fd: number;
  try { fd = fs.openSync(file, "r"); } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") {
      agentSummaries.delete(file);
      agentCache.delete(file);
    }
    return undefined;
  }
  const buffer = Buffer.alloc(st.size - start);
  let count: number;
  try { count = fs.readSync(fd, buffer, 0, buffer.length, start); } finally { fs.closeSync(fd); }
  const slice = buffer.subarray(0, count);
  const first = start > offset ? slice.indexOf(10) + 1 : 0;
  const end = slice.lastIndexOf(10);
  const complete = end < first ? "" : slice.subarray(first, end).toString("utf8");
  if (end >= 0) offset = start + end + 1;
  for (const line of complete.split("\n")) {
    try {
      const e = JSON.parse(line);
      if (e.type !== "assistant" || !Array.isArray(e.message?.content)) continue;
      if (typeof e.message.model === "string") model = e.message.model;
      for (const part of e.message.content) {
        if (part.type === "tool_use") {
          if (!part.id || !toolIds.has(part.id)) steps++;
          if (part.id) toolIds.add(part.id);
          doing = toolLine(part.name, part.input ?? {});
        } else if (part.type === "text" && part.text?.trim()) doing = part.text.trim().split("\n")[0].slice(0, 120);
      }
      done = e.message.stop_reason === "end_turn";
    } catch {
      // partial line still being written
    }
  }
  const agent: Subagent = { id: path.basename(file).slice(6, -6), type: meta.agentType ?? "agent", description: meta.description ?? "", done, steps, doing, updated: st.mtimeMs, model, parentId: meta.parentAgentId, lifecycle: "transcript" };
  lruSet(agentCache, file, { key, agent, offset, identity, toolIds }, AGENT_PARSE_CACHE_LIMIT);
  lruSet(agentSummaries, file, { key, agent }, AGENT_SUMMARY_CACHE_LIMIT);
  return agent;
}

/** The agent-*.jsonl files under a session's subagents folder, relative to it; undefined when it cannot be listed. One listing per read pass. */
const subagentFiles = perPass((dir: string): string[] | undefined => {
  try {
    const files: string[] = [];
    const visit = (root: string) => {
      for (const e of fs.readdirSync(root, { withFileTypes: true })) {
        if (e.isSymbolicLink()) continue;
        const file = path.join(root, e.name);
        if (e.isDirectory()) visit(file);
        else if (e.name.startsWith("agent-") && e.name.endsWith(".jsonl")) files.push(path.relative(dir, file));
      }
    };
    visit(dir);
    return files;
  } catch {
    return undefined;
  }
});

/**
 * The subagents a session spawned, from <transcript folder>\<session id>\subagents\agent-*.jsonl and their
 * .meta.json. Same CLI layout caveat as the transcripts themselves.
 */
export function subagents(transcript: string): Subagent[] {
  const dir = path.join(transcript.replace(/\.jsonl$/, ""), "subagents");
  const files = subagentFiles(dir);
  if (!files) return [];
  return files.flatMap((f) => {
    const agent = readSubagent(path.join(dir, f));
    return agent ? [agent] : [];
  });
}

/** Text Claude writes into the user's side of a transcript, not typed by the user. */
export const notTyped = (text: string) => /^\s*(?:\[Request interrupted\b|<(?:task-notification|system-reminder|teammate-message|cross-session-message|agent-message|browser_instruction|ide_opened_file|ide_selection|local-command-(?:caveat|stdout|stderr)|command-(?:name|message|args)|bash-(?:input|stdout|stderr))(?=[\s>]))/.test(text);

/** An idle process can still be running tools. Only a transcript's explicit interruption note proves an interrupted turn. */
export function transcriptInterrupted(file: string): boolean {
  const st0 = statInPass(file);
  if (!st0) {
    interruptedCache.delete(file);
    return false;
  }
  const key0 = `${st0.dev}:${st0.ino}:${st0.size}:${st0.mtimeMs}`;
  const hit0 = lruGet(interruptedCache, file);
  if (hit0?.key === key0) return hit0.value;
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const st = fs.fstatSync(fd);
    const key = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}`;
    if (hit0?.key === key) return hit0.value;
    const size = st.size, start = Math.max(0, size - 64 * 1024);
    const buffer = Buffer.allocUnsafe(size - start);
    const count = buffer.length ? fs.readSync(fd, buffer, 0, buffer.length, start) : 0;
    const lines = buffer.subarray(0, count).toString("utf8").split("\n");
    if (start) lines.shift();
    let result = false;
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line.includes('"user"') && !line.includes('"assistant"')) continue;
      let e: any;
      try { e = JSON.parse(line); } catch { continue; }
      if (e.type !== "user" && e.type !== "assistant") continue;
      const content = e.message?.content;
      const text = typeof content === "string" ? content : Array.isArray(content)
        ? content.filter((p: any) => p?.type === "text").map((p: any) => p.text).join("\n") : "";
      result = e.type === "user" && text.startsWith("[Request interrupted");
      break;
    }
    lruSet(interruptedCache, file, { key, value: result }, INTERRUPTED_CACHE_LIMIT);
    return result;
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") interruptedCache.delete(file);
    /* unreadable is unknown, never evidence of interruption */
  }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  return false;
}

/**
 * What the user typed into a session, oldest first, each with the last assistant text before the next prompt (its answer).
 * Skips tool results, injected <...> blocks and interruption notes.
 */
export const transcriptExchanges = (file: string): Exchange[] => transcriptTurns(file).exchanges;

/**
 * transcriptExchanges, with when each prompt was written (ms, NaN when the line has no timestamp). A transcript only grows, so a
 * later call reads only the bytes appended since (the board reads a live card's transcript on every render; 11 November 2026, a whole
 * read each time froze the extension host); a replaced, rewritten or shorter file is read again from the start. A last line with no
 * newline yet is read but not kept: it may still be being written.
 */
export function transcriptTurns(file: string): { exchanges: Exchange[]; times: number[] } {
  return turnsOnce(file);
}
/** One stat per transcript per read pass: a redraw asks for each card's turns from prompts, lastReply and the timeline. */
const turnsOnce = perPass(transcriptTurnsNow);
function transcriptTurnsNow(file: string): { exchanges: Exchange[]; times: number[] } {
  const st = statInPass(file);
  if (!st) {
    cacheDelete(file);
    return { exchanges: [], times: [] };
  }
  const key = `${st.size}:${st.mtimeMs}`, identity = `${st.dev}:${st.ino}`;
  const hit = lruGet(cache, file);
  if (hit?.key === key) return hit.view;
  let fd: number;
  try { fd = fs.openSync(file, "r"); } catch (e) { if ((e as NodeJS.ErrnoException)?.code === "ENOENT") cacheDelete(file); return { exchanges: [], times: [] }; }
  try {
    let from = hit && hit.identity === identity && st.size >= hit.offset ? hit : undefined;
    // Rewritten in place rather than appended to (same file, not shorter): the bytes before where the last read stopped differ.
    if (from?.anchor.length) {
      const now = Buffer.allocUnsafe(from.anchor.length);
      if (fs.readSync(fd, now, 0, now.length, from.offset - now.length) !== now.length || !now.equals(from.anchor)) from = undefined;
    }
    // Copies: an Exchange handed out earlier must not change under its holder when the last one gets its reply.
    const exchanges = from ? from.exchanges.slice() : [], times = from ? from.times.slice() : [];
    // Read in slices, each cut at its last newline: a first read of a large transcript never makes one string of all of it.
    let position = from?.offset ?? 0, pending = Buffer.alloc(0);
    const sliceBuf = position < st.size ? Buffer.allocUnsafe(Math.min(TRANSCRIPT_SLICE, st.size - position)) : undefined;
    while (position < st.size && sliceBuf) {
      const count = fs.readSync(fd, sliceBuf, 0, Math.min(sliceBuf.length, st.size - position), position);
      if (!count) break;
      position += count;
      const data = pending.length ? Buffer.concat([pending, sliceBuf.subarray(0, count)]) : sliceBuf.subarray(0, count);
      const end = data.lastIndexOf(10) + 1;
      if (end) applyTurns(data.subarray(0, end).toString("utf8"), exchanges, times);
      pending = end < data.length ? Buffer.from(data.subarray(end)) : Buffer.alloc(0);
    }
    const offset = position - pending.length;
    let view = { exchanges, times };
    if (pending.length) {
      const more = exchanges.slice(), moreTimes = times.slice();
      applyTurns(pending.toString("utf8"), more, moreTimes);
      view = { exchanges: more, times: moreTimes };
    }
    const anchorBuf = Buffer.allocUnsafe(Math.min(TRANSCRIPT_ANCHOR, offset));
    const anchorCount = anchorBuf.length ? fs.readSync(fd, anchorBuf, 0, anchorBuf.length, offset - anchorBuf.length) : 0;
    const anchor = anchorCount === anchorBuf.length ? anchorBuf : anchorBuf.subarray(0, anchorCount);
    cacheSet(file, { key, identity, offset, anchor, exchanges, times, view, bytes: estimateExchangesBytes(exchanges) });
    return view;
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") cacheDelete(file);
    return { exchanges: [], times: [] };
  } finally {
    fs.closeSync(fd);
  }
}

/** Bytes of a transcript read per slice, and bytes kept from before where a read stopped to tell an append from a rewrite. */
export const TRANSCRIPT_SLICE = 8 * 1024 * 1024;
const TRANSCRIPT_ANCHOR = 64;

/** Adds the prompts and answers in these complete transcript lines to `into`, with each prompt's time in `at`. */
function applyTurns(text: string, into: Exchange[], at: number[]) {
  for (const line of text.split("\n")) {
    const user = line.includes('"type":"user"');
    if (!user && !line.includes('"type":"assistant"')) continue;
    try {
      const e = JSON.parse(line);
      if (e.isMeta || e.isSidechain) continue;
      const c = e.message?.content;
      const said = typedText(typeof c === "string" ? c : Array.isArray(c) ? c.filter((p) => p?.type === "text").map((p) => p.text).join("\n") : "");
      if (!said.trim()) continue;
      if (e.type === "user") { if (!notTyped(said)) { into.push({ text: said }); at.push(Date.parse(e.timestamp)); } }
      else if (e.type === "assistant" && into.length) into[into.length - 1] = { ...into[into.length - 1], reply: said.trim().slice(0, REPLY_CAP) };
    } catch {
      // a line still being written
    }
  }
}

/** What the user typed. While Claude in Chrome is connected, Claude Code (2.1.318) puts its ~4,100-character
 *  <browser_instruction> block in front of a panel prompt, and the card showed that instead (seen on the Linux machine, 4 November 2026). */
export function typedText(text: string): string {
  const end = "</browser_instruction>";
  const i = text.startsWith("<browser_instruction>") ? text.indexOf(end) : -1;
  return i < 0 ? text : text.slice(i + end.length).trimStart();
}


/** One quota window as its provider reports it: its length in minutes, percent used (0-100) and reset time in seconds. */
export interface UsageWindow {
  minutes: number;
  pct?: number;
  resets?: number;
  group?: string;
  groupDescription?: string;
}

/**
 * One account's latest quota reading, as the CLI reported it. Percentages 0-100; reset times in seconds.
 * Claude's two subscription windows are `fiveHour` and `week`. A provider with other limits (Codex) reports `windows` instead,
 * each with its real length, so the board labels them as that provider applies them rather than forcing them into Claude's shape.
 */
export interface Usage {
  /** Explicit window coverage from a Claude quota reply. Older snapshots may omit it. */
  quotaCoverage?: "weekly-only" | "incomplete";
  fiveHour?: number;
  week?: number;
  fiveHourResets?: number;
  weekResets?: number;
  windows?: UsageWindow[];
  /** Claude's per-model weekly limits (Fable). Only a usage query reports them, so each keeps the time of its own reading. */
  scoped?: { name: string; pct: number; resets?: number; at: number }[];
  at: number;
  source: "statusline" | "stream" | "query";
}

/** A window's short name from its length: "5-hour", "weekly", else "{n}-hour" or "{n}-day". The board's labels add " limit". */
export const windowName = (minutes: number) =>
  minutes === 300 ? "5-hour" : minutes === 7 * 1440 ? "weekly" : minutes < 1440 ? `${minutes / 60}-hour` : `${minutes / 1440}-day`;

export const USAGE_DIR = process.env.ENTOMATICAL_USAGE_DIR || path.join(os.homedir(), ".entomatical", "usage");

/** Legacy basename-only usage key, retained solely for conservative single-owner migration (RT-11). */
export const legacyUsageKey = (configDir: string) => (configDir && norm(configDir) !== norm(DEFAULT_DIR) ? path.basename(configDir).replace(/[^\w.@-]/g, "_") : "main");

/**
 * Canonical file name for an account's usage (RT-11): namespaced by provider and canonical full folder path so
 * ~/.claude, ~/.claude-accounts/main, and distinct providers with the same folder basename never collide.
 * Mirrored identically in wrapper/entomatical-claude.js usageKey.
 */
export function usageKey(configDir: string, provider?: string): string {
  const trimmed = (configDir || "").replace(/[\\/]+$/, "");
  const effectiveDir = trimmed || DEFAULT_DIR;
  const resolved = norm(effectiveDir);
  const prov = (provider || (trimmed && path.basename(resolved) === ".codex" ? "codex" : "claude")).toLowerCase().replace(/[^a-z0-9_-]/g, "_");
  const isDefaultClaude = prov === "claude" && (!trimmed || resolved === norm(DEFAULT_DIR));
  const label = isDefaultClaude ? "main" : (path.basename(resolved).replace(/[^\w.@-]/g, "_") || "account");
  const hash = crypto.createHash("sha256").update(`${prov}:${resolved}`).digest("hex").slice(0, 12);
  return `${prov}-${label}-${hash}`;
}

function parseUsageFile(file: string): Usage | undefined {
  const st = fs.statSync(file, { throwIfNoEntry: false });
  if (!st) {
    usageCache.delete(file);
    return undefined;
  }
  const cacheKey = `${st.size}:${st.mtimeMs}`;
  const hit = lruGet(usageCache, file);
  if (hit?.key === cacheKey) return hit.usage ? { ...hit.usage } : undefined;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!raw || !Number.isFinite(raw.at) || raw.at <= 0 || raw.at > Date.now() + 60_000) return undefined;
    const pct = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? v : undefined;
    const reset = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
    const windows = Array.isArray(raw.windows)
      ? raw.windows.filter((w: any) => typeof w?.minutes === "number" && w.minutes > 0).map((w: any) => ({
          minutes: w.minutes,
          pct: pct(w.pct),
          resets: reset(w.resets),
          ...(typeof w.group === "string" && w.group.trim() ? { group: w.group.trim() } : {}),
          ...(typeof w.groupDescription === "string" && w.groupDescription.trim() ? { groupDescription: w.groupDescription.trim() } : {}),
        }))
      : undefined;
    const scoped = Array.isArray(raw.scoped)
      ? raw.scoped.filter((s: any) => typeof s?.name === "string" && pct(s.pct) !== undefined && Number.isFinite(s.at)).map((s: any) => ({ name: s.name, pct: s.pct, resets: reset(s.resets), at: s.at }))
      : undefined;
    const usage: Usage = { fiveHour: pct(raw.fiveHour), week: pct(raw.week), fiveHourResets: reset(raw.fiveHourResets), weekResets: reset(raw.weekResets),
      ...(windows?.length ? { windows } : {}),
      ...(scoped?.length ? { scoped } : {}),
      ...(raw.quotaCoverage === "weekly-only" || raw.quotaCoverage === "incomplete" ? { quotaCoverage: raw.quotaCoverage } : {}),
      at: raw.at, source: raw.source === "query" ? "query" : raw.source === "stream" ? "stream" : "statusline" };
    lruSet(usageCache, file, { key: cacheKey, usage }, USAGE_CACHE_LIMIT);
    return { ...usage };
  } catch {
    return undefined; // no reading yet
  }
}

export function readUsage(configDir: string, dir = USAGE_DIR, key = usageKey(configDir), options?: { knownDirs?: readonly string[] }): Usage | undefined {
  const direct = parseUsageFile(path.join(dir, `${key}.json`));
  if (direct) return direct;
  const legacy = legacyUsageKey(configDir);
  if (legacy === key) return undefined;
  // Conservative legacy migration (RT-11): only read an un-namespaced legacy file when no second known account shares that legacy key.
  if (options?.knownDirs) {
    const owners = new Set(options.knownDirs.filter((d) => legacyUsageKey(d) === legacy).map((d) => norm(d || DEFAULT_DIR)));
    if (owners.size > 1) return undefined;
  }
  return parseUsageFile(path.join(dir, `${legacy}.json`));
}

const replyCache = new Map<string, { key: string; text?: string; closing?: string }>();

/** First line of the latest assistant text in a transcript, capped at 160 characters. Reads only the tail, and only when the file changed. */
export function lastAssistantText(file: string, part: "text" | "closing" = "text"): string | undefined {
  const st0 = statInPass(file);
  if (!st0) {
    replyCache.delete(file);
    return undefined;
  }
  const key0 = `${st0.size}:${st0.mtimeMs}`;
  const hit0 = lruGet(replyCache, file);
  if (hit0?.key === key0) return hit0[part];
  let fd: number;
  try {
    fd = fs.openSync(file, "r");
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") replyCache.delete(file);
    return undefined;
  }
  try {
    const { size, mtimeMs } = fs.fstatSync(fd);
    const key = `${size}:${mtimeMs}`;
    if (hit0?.key === key) return hit0[part];
    const length = Math.min(size, 256 * 1024);
    const buffer = Buffer.allocUnsafe(length);
    const count = fs.readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.subarray(0, count).toString("utf8").split("\n");
    let reply: string | undefined;
    let closing: string | undefined;
    let newerTurn = false;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"type":"assistant"') && !lines[i].includes('"type":"user"')) continue;
      try {
        const e = JSON.parse(lines[i]);
        if (e.isSidechain || e.isMeta) continue;
        if (e.type === "user") { newerTurn = true; continue; }
        if (e.type !== "assistant") continue;
        const content = e.message?.content;
        const text = Array.isArray(content) ? content.filter((p: { type: string }) => p.type === "text").map(p => p.text).join("\n") : undefined;
        if (Array.isArray(content) && content.some(p => p.type === "tool_use")) newerTurn = true;
        if (typeof text === "string" && text.trim()) {
          reply = text.trim().split("\n")[0].slice(0, 160);
          if (!newerTurn && e.message?.stop_reason === "end_turn") closing = closingQuestion(text);
          break;
        }
      } catch {
        // a cut-off first line of the tail, or still being written
      }
    }
    const entry = { key, text: reply, closing };
    lruSet(replyCache, file, entry, REPLY_CACHE_LIMIT);
    return entry[part];
  } finally {
    fs.closeSync(fd);
  }
}

/** Which notification a status change deserves. Found sessions get none: the user is already working in them. */
export function transitionNote(from: Status, to: Status, adopted: boolean | undefined, error?: string): "input" | "done" | undefined {
  if (adopted) return undefined;
  if (error && to === "review") return "done"; // an API error ended the turn, from any column (a first prompt refused within one poll, a follow-up in Review)
  if (from === to) return undefined;
  if (to === "needs-input") return "input";
  if (to === "review" && (from === "running" || from === "needs-input")) return "done";
  return undefined;
}
