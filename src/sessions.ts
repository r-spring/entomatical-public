// Finds Claude Code sessions running in a repo and reads transcripts, subagents, usage, and durable board state.
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import type { Account, Status } from "./board";
import { findProgram, programCommand, programPath } from "./program";
import { cardCompletionMarker, closingQuestion, detailOnlyEndState, type CardMarker, type DetailEndState } from "./metalord-question";
import { errMsg, readJson, renameSyncRetry, tryOr } from "./util";

export interface LiveSession {
  pid: number; processStart?: string; sessionId: string; cwd: string; status?: string; configDir: string;
  account?: string; name?: string; nameSource?: string; provider?: "codex" | "grok" | "antigravity";
  cardStatus?: Status; transcript?: string; address?: string; statusUpdatedAt?: number; procStart?: string; kind?: string; jobId?: string;
}

export const DEFAULT_DIR = path.join(os.homedir(), ".claude");
const norm = (p: string) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
export const sameFolder = (a: string, b: string) => norm(a || DEFAULT_DIR) === norm(b || DEFAULT_DIR);
export const ACCOUNTS_ROOT = path.join(os.homedir(), ".claude-accounts");

export interface AccountStatus { configDir: string; loggedIn: boolean; email?: string; plan?: string }

let found: Account[] = [];
let statuses: AccountStatus[] = [];
export const foundAccounts = () => found;
export const accountStatuses = () => statuses;

export function claudeAccountEnv(configDir: string): Record<string, string | null> {
  const keys = ["CLAUDE_CONFIG_DIR", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ENTOMATICAL_OPERATOR_TOKEN"];
  const cleared = Object.fromEntries([...keys, ...Object.keys(process.env).filter((k) => keys.includes(k.toUpperCase()))].map((k) => [k, null]));
  return { ...cleared, CLAUDE_CONFIG_DIR: configDir || null };
}

let cachedClaudeBinary: { home: string; pathEnv: string | undefined; platform: NodeJS.Platform; value: string } | undefined;
export function claudeBinary(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = os.homedir()): string {
  const isDefault = env === process.env && platform === process.platform && home === os.homedir();
  const pathEnv = env.PATH ?? env.Path;
  if (isDefault && cachedClaudeBinary && cachedClaudeBinary.home === home && cachedClaudeBinary.pathEnv === pathEnv && cachedClaudeBinary.platform === platform) {
    return cachedClaudeBinary.value;
  }
  let value: string;
  if (platform === "win32") {
    const native = path.win32.join(home, ".local", "bin", "claude.exe");
    value = fs.existsSync(native) ? native : findProgram("claude", env, platform, false) ?? findProgram("claude", env, platform, true) ?? programPath("claude", env, platform);
  } else value = programPath("claude", env, platform);
  if (isDefault) cachedClaudeBinary = { home, pathEnv, platform, value };
  return value;
}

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
    return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`.replace(/[()%!^"<>&|]/g, "^$&").replace(/[()%!^"<>&|]/g, "^$&");
  };
  return { file: programPath("cmd.exe", env, platform), args: ["/d", "/s", "/c", `"${[`"${file}"`, ...args.map(escapeCmdArg)].join(" ")}"`], verbatim: true };
}

export async function freshAuthStatus(configDir: string, binary = claudeBinary()): Promise<AccountStatus | undefined> {
  const env = { ...process.env };
  for (const [k, v] of Object.entries(claudeAccountEnv(configDir))) { if (v === null) delete env[k]; else env[k] = v; }
  let stdout = "", success = true;
  try {
    const run = claudeCommand(binary, ["auth", "status"], env);
    stdout = (await promisify(execFile)(run.file, run.args, { cwd: os.homedir(), env, timeout: 30_000, windowsHide: true, ...(run.verbatim ? { windowsVerbatimArguments: true } : {}) })).stdout;
  } catch (e) {
    const err = e as { code?: number; stdout?: string };
    if (err.code !== 1) return undefined;
    success = false;
    stdout = err.stdout ?? "";
  }
  try {
    const s = JSON.parse(stdout);
    if (typeof s?.loggedIn !== "boolean" || (s.loggedIn && !success)) return undefined;
    let plan = s.subscriptionType;
    if (plan === "max" && (s.planTier === "max_5x" || s.planTier === "max_20x")) plan = `${s.planTier} (CLI tier)`;
    const status = { configDir, loggedIn: s.loggedIn, email: typeof s.email === "string" ? s.email.trim().toLowerCase() : undefined, plan };
    setAuthStatus(configDir, status);
    return status;
  } catch { return undefined; }
}

export async function authStatus(configDir: string, binary?: string): Promise<AccountStatus> {
  return await freshAuthStatus(configDir, binary) ?? lastStatus().get(configDir) ?? { configDir, loggedIn: false };
}

export const authStatusFile = () => path.join(USAGE_DIR, "auth-status.json");
let statusCache: Map<string, AccountStatus> | undefined;
const readAuthStatuses = (): { ok: true; map: Map<string, AccountStatus> } | { ok: false; missing: boolean } => {
  const map = new Map<string, AccountStatus>();
  try {
    const parsed = JSON.parse(fs.readFileSync(authStatusFile(), "utf8"));
    if (Array.isArray(parsed)) for (const s of parsed as AccountStatus[]) if (typeof s?.configDir === "string") map.set(s.configDir, s);
    return { ok: true, map };
  } catch (e) { return { ok: false, missing: (e as NodeJS.ErrnoException)?.code === "ENOENT" }; }
};
const lastStatus = () => {
  const res = readAuthStatuses();
  return (statusCache = res.ok ? res.map : res.missing ? new Map() : (statusCache ?? new Map()));
};
const saveStatuses = (map: Map<string, AccountStatus>) =>
  tryOr(() => { fs.mkdirSync(USAGE_DIR, { recursive: true }); writeFileAtomic(authStatusFile(), JSON.stringify([...map.values()])); }, undefined);
export const setAuthStatus = (configDir: string, status: AccountStatus) => {
  const res = readAuthStatuses();
  if (!res.ok && !res.missing) { (statusCache ??= new Map()).set(configDir, status); return; }
  const current = res.ok ? res.map : new Map<string, AccountStatus>();
  current.set(configDir, status);
  saveStatuses((statusCache = current));
};
export const forgetAuthStatus = (configDir: string) => {
  const res = readAuthStatuses(), hadCached = statusCache?.delete(configDir) ?? false;
  if (!res.ok && !res.missing) return;
  const current = res.ok ? res.map : new Map<string, AccountStatus>(), had = current.delete(configDir);
  if (had || hadCached) saveStatuses((statusCache = current)); else statusCache = current;
};

const listAccountFolders = perPass((): string[] => tryOr(
  () => ["", ...fs.readdirSync(ACCOUNTS_ROOT, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.endsWith(".lock")).map((d) => path.join(ACCOUNTS_ROOT, d.name))],
  [""],
));
export const accountFolders = (): string[] => listAccountFolders("").slice();

export function meantFor(configDir: string, saved: Record<string, string>): string | undefined {
  const hit = Object.entries(saved).find(([dir]) => sameFolder(dir, configDir))?.[1];
  const name = configDir ? path.basename(configDir) : "";
  return (hit ?? (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(name) ? name : undefined))?.toLowerCase();
}

export async function discoverAccounts(oneAtATime = false, saved: Record<string, string> = {}, binary?: string): Promise<Account[]> {
  const asked: AccountStatus[] = [];
  if (oneAtATime) for (const dir of accountFolders()) asked.push(await authStatus(dir, binary));
  statuses = oneAtATime ? asked : await Promise.all(accountFolders().map((dir) => authStatus(dir, binary)));
  return (found = usableAccounts(statuses, saved));
}

export function usableAccounts(all: AccountStatus[], saved: Record<string, string>): Account[] {
  const list: Account[] = all.filter((s) => s.loggedIn && s.email && (!meantFor(s.configDir, saved) || meantFor(s.configDir, saved) === s.email)).map((s) => ({ name: s.email!, configDir: s.configDir }));
  const dupes = new Set(list.map((a) => a.name).filter((n, i, names) => names.indexOf(n) !== i));
  return list.map((a) => (dupes.has(a.name) ? { ...a, name: `${a.name} (${a.configDir ? path.basename(a.configDir!) : "~/.claude"})` } : a));
}

export const otherAccountDirs = (configDir: string, all: Account[] = orderAccounts(found)) =>
  all.map((a) => a.configDir ?? "").filter((d, i, dirs) => !sameFolder(d, configDir) && dirs.findIndex((e) => sameFolder(e, d)) === i);

export const accountOrderFile = () => path.join(USAGE_DIR, "account-order.json");
const PROVIDER_ORDER = ["claude", "codex", "grok", "antigravity"];
let defaultCodexDirFn = () => process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
export function setDefaultCodexDir(fn: () => string): void { defaultCodexDirFn = fn; }
export const accountKey = (a: { provider?: string; configDir?: string }) => {
  if (a.provider === "antigravity") return "antigravity";
  if (a.provider === "codex") return !a.configDir || norm(a.configDir) === norm(defaultCodexDirFn()) ? "codex" : `codex:${norm(a.configDir)}`;
  return `${a.provider ?? "claude"}:${a.configDir ? norm(a.configDir) : ""}`;
};
let orderRead: { at: number; keys: string[] } | undefined;

export function accountOrder(): string[] {
  if (orderRead && Date.now() - orderRead.at < 1000) return orderRead.keys;
  const saved = readJson<unknown>(accountOrderFile(), undefined);
  return (orderRead = { at: Date.now(), keys: Array.isArray(saved) ? saved.filter((k): k is string => typeof k === "string") : [] }).keys;
}
export function orderAccounts<T extends { provider?: string; configDir?: string }>(list: readonly T[], keys = accountOrder()): T[] {
  const idx = (i: number, max: number) => (i < 0 ? max : i);
  const group = (a: T) => idx(PROVIDER_ORDER.indexOf(a.provider ?? "claude"), PROVIDER_ORDER.length);
  const rank = (a: T) => idx(keys.indexOf(accountKey(a)), keys.length);
  return list.map((a, i) => ({ a, i })).sort((x, y) => group(x.a) - group(y.a) || rank(x.a) - rank(y.a) || x.i - y.i).map((x) => x.a);
}
export function moveAccount<T extends { provider?: string; configDir?: string }>(list: readonly T[], key: string, by: -1 | 1): boolean {
  const ordered = orderAccounts(list), i = ordered.findIndex((a) => accountKey(a) === key), j = i + by;
  if (i < 0 || j < 0 || j >= ordered.length || (ordered[i].provider ?? "claude") !== (ordered[j].provider ?? "claude")) return false;
  [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
  const keys = ordered.map(accountKey), saved = [...keys, ...accountOrder().filter((k) => !keys.includes(k))];
  fs.mkdirSync(USAGE_DIR, { recursive: true });
  writeFileAtomic(accountOrderFile(), JSON.stringify(saved));
  orderRead = { at: Date.now(), keys: saved };
  return true;
}

export const inside = (root: string, p: string) => {
  const rel = path.relative(root, p);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
};

export const inRepo = (repo: string, cwd: string) => {
  const board = path.join(repo, ".entomatical");
  return inside(repo, cwd) && (!inside(board, cwd) || inside(path.join(board, "wt"), cwd));
};

export function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const syncSleepBuf = new Int32Array(new SharedArrayBuffer(4));
const syncSleep = (ms: number) => { Atomics.wait(syncSleepBuf, 0, 0, ms); };

let tmpSeq = 0;

// Adapted from vishalguptax/claude-code-manager src/core/atomicWrite.ts (commit 0e2d85f3,
// Apache-2.0). Modified: trimmed to the write-temp-then-rename core.
// Also retries the rename a few times: antivirus on Windows briefly locks files (EPERM/EBUSY/EACCES).
export function writeFileAtomic(filePath: string, data: string | Buffer, durable = false, mode?: number): void {
  const tmp = `${filePath}.${process.pid}.${++tmpSeq}.tmp`;
  let renamed = false, created = false;
  try {
    if (durable || mode !== undefined) {
      const fd = fs.openSync(tmp, "wx", mode);
      created = true;
      try { writeWhole(fd, data); if (mode !== undefined) fs.fchmodSync(fd, mode); if (durable) fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    } else { created = true; fs.writeFileSync(tmp, data); }
    renameSyncRetry(tmp, filePath);
    renamed = true;
  } finally { if (created && !renamed) tryOr(() => fs.rmSync(tmp, { force: true }), undefined); }
}

let pass: Map<object, Map<string, { value: unknown }>> | undefined;
export function readPass<T>(work: () => T): T { if (pass) return work(); pass = new Map(); try { return work(); } finally { pass = undefined; } }
export const passToken = (): object | undefined => pass;
const statInPass = perPass((file: string): fs.Stats | null => tryOr(() => fs.statSync(file), null));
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
export function writeFileDurable(filePath: string, data: string): void { writeFileAtomic(filePath, data, true); fsyncDir(path.dirname(filePath)); }
export function appendDurable(filePath: string, line: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const fd = fs.openSync(filePath, "a");
  try { writeWhole(fd, line.endsWith("\n") ? line : line + "\n"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function writeWhole(fd: number, data: string | Buffer) {
  const bytes = typeof data === "string" ? Buffer.from(data) : data;
  if (fs.writeSync(fd, bytes) !== bytes.length) throw new Error("Short write: the disk may be full");
}
function fsyncDir(dir: string) {
  if (process.platform === "win32") return;
  try { const fd = fs.openSync(dir, "r"); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } } catch { /* best effort */ }
}

export type OpState = "prepared" | "effect-observed" | "committed" | "uncertain" | "abandoned";
export interface Operation {
  id: string; kind: "integrate" | "target"; card: string; run: string; actor: string; owner?: string;
  authorization?: { by: "user"; at: string; merge: true; push: boolean; acks?: string[] };
  pre: Record<string, string | boolean | undefined>; state: OpState; at: string; updated: string;
  result?: Record<string, unknown>; cleanup?: "pending" | "done"; settled?: { by: "user" | "reconcile"; at: string };
}
export const OPEN_OPS: OpState[] = ["prepared", "effect-observed", "uncertain"];
const isSettledOp = (op: Operation) => op.state === "abandoned"
  || (op.state === "committed" && (op.kind === "integrate" ? op.cleanup === "done" || op.result?.outcome === "conflict" : op.cleanup !== "pending"));

export class Operations {
  private readonly closedFiles = new Set<string>();
  constructor(private dir: string) {}
  private file(id: string) { return path.join(this.dir, `${id}.json`); }
  private readFile(name: string): Operation {
    const p = path.join(this.dir, name);
    return readJson<Operation>(p, { id: name.slice(0, -5), kind: "target", card: "?", run: "?", actor: "?", pre: {}, state: "uncertain", at: "", updated: "", result: { damaged: p } });
  }
  private track(name: string, op: Operation) { if (isSettledOp(op)) this.closedFiles.add(name); else this.closedFiles.delete(name); return op; }
  private listFiltered(skipClosed: boolean): Operation[] {
    const out: Operation[] = [];
    for (const n of tryOr(() => fs.readdirSync(this.dir).filter((f) => f.endsWith(".json")), [])) {
      if (skipClosed && this.closedFiles.has(n)) continue;
      const op = this.track(n, this.readFile(n));
      if (!skipClosed || !this.closedFiles.has(n)) out.push(op);
    }
    return out.sort((a, b) => a.at.localeCompare(b.at));
  }
  list(): Operation[] { return this.listFiltered(false); }
  listOpen(): Operation[] { return this.listFiltered(true); }
  get(id: string): Operation | undefined {
    if (!id || /[\\/]/.test(id) || id === "." || id === "..") return undefined;
    const name = `${id}.json`;
    return tryOr(() => { fs.accessSync(path.join(this.dir, name), fs.constants.F_OK); return this.track(name, this.readFile(name)); }, undefined);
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
    return this.track(`${op.id}.json`, op);
  }
  clearCache() { this.closedFiles.clear(); }
}

export const REQUEST_HORIZON_MS = 30 * 24 * 3600_000;
export interface RequestEntry { nonce: string; hash: string; state: "started" | "answered"; at: number; answer?: Record<string, unknown> }
export class RequestJournal {
  private entries?: Map<string, RequestEntry>;
  private seenStat = ""; private torn = false; private compacted = 0;
  constructor(private file: string, private horizonMs = REQUEST_HORIZON_MS) {}
  private stamp() { const st = fs.statSync(this.file, { throwIfNoEntry: false }); return st ? `${st.size}:${st.mtimeMs}` : ""; }
  private load(): Map<string, RequestEntry> {
    const stat = this.stamp();
    if (this.entries && stat === this.seenStat) return this.entries;
    const m = new Map<string, RequestEntry>();
    let text = "", nextStat = stat;
    if (stat) {
      try { text = fs.readFileSync(this.file, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e; nextStat = ""; }
    }
    this.seenStat = nextStat; this.torn = text !== "" && !text.endsWith("\n");
    for (const line of text.split("\n")) if (line) try { const e = JSON.parse(line) as RequestEntry; m.set(e.nonce, { ...m.get(e.nonce), ...e }); } catch { /* torn */ }
    return (this.entries = m);
  }
  get(nonce: string): RequestEntry | undefined { return this.load().get(nonce); }
  record(e: RequestEntry) {
    const m = this.load();
    try { appendDurable(this.file, (this.torn ? "\n" : "") + JSON.stringify(e)); } catch (err) { this.entries = undefined; throw err; }
    m.set(e.nonce, e); this.torn = false; this.seenStat = this.stamp();
  }
  compact(now = Date.now()) {
    const size = tryOr(() => fs.statSync(this.file).size, 0);
    if (!size || size < Math.max(1_000_000, 2 * this.compacted)) return;
    const keep = [...this.load().values()].filter((e) => now - e.at < this.horizonMs), text = keep.map((e) => JSON.stringify(e)).join("\n") + (keep.length ? "\n" : "");
    writeFileDurable(this.file, text);
    this.entries = new Map(keep.map((e) => [e.nonce, e])); this.torn = false; this.compacted = Buffer.byteLength(text); this.seenStat = this.stamp();
  }
  get horizon() { return this.horizonMs; }
}

const PROCESS_OWNER_ID = crypto.randomBytes(8).toString("hex");
export function claimOwner(
  file: string, pid = process.pid, now = Date.now(), staleMs = 15_000,
  isAlive: (pid: number) => boolean = alive, takeover = false, instanceId = PROCESS_OWNER_ID,
): boolean {
  type ReadResult = { kind: "ok"; data: { pid?: unknown; id?: unknown; at?: unknown } } | { kind: "missing" | "corrupt" | "transient" };
  const read = (): ReadResult => {
    let raw: string;
    try { raw = fs.readFileSync(file, "utf8"); } catch (e) { return (e as NodeJS.ErrnoException)?.code === "ENOENT" ? { kind: "missing" } : { kind: "transient" }; }
    return tryOr(() => { const p = JSON.parse(raw); return p && typeof p === "object" && !Array.isArray(p) ? { kind: "ok", data: p } : { kind: "corrupt" }; }, { kind: "corrupt" });
  };
  let res = read();
  if (res.kind !== "ok") { syncSleep(10); res = read(); }
  if (res.kind === "transient") return false;
  const o = res.kind === "ok" ? res.data : {};
  if (o.pid === pid && (o.id === undefined || o.id === instanceId)) {
    if (o.id === instanceId && typeof o.at === "number" && now >= o.at && now - o.at < Math.min(1500, Math.floor(staleMs / 4))) return true;
    writeFileAtomic(file, JSON.stringify({ pid, id: instanceId, at: now }));
    return true;
  }
  if (!takeover || (typeof o.at === "number" && now - o.at < staleMs && typeof o.pid === "number" && isAlive(o.pid))) return false;
  writeFileAtomic(file, JSON.stringify({ pid, id: instanceId, at: now }));
  syncSleep(10);
  const after = read();
  return after.kind === "ok" && after.data.pid === pid && after.data.id === instanceId;
}

export const MACHINE_OWNER = path.join(process.env.ENTOMATICAL_LEDGER_DIR || path.join(os.homedir(), ".entomatical", "ledger"), "owner.json");
export function whileMachineOwner(everyMs: number, job: () => unknown, file = MACHINE_OWNER, claimMs = 30_000, pid = process.pid) {
  let owned = false;
  const instanceId = crypto.randomBytes(8).toString("hex");
  const claim = () => { owned = tryOr(() => { fs.mkdirSync(path.dirname(file), { recursive: true }); return claimOwner(file, pid, Date.now(), 3 * claimMs, undefined, true, instanceId); }, false); };
  const mine = () => { const o = readJson<{ pid?: unknown; id?: unknown } | undefined>(file, undefined); return typeof o?.pid === "number" && o.pid === pid && (!o.id || o.id === instanceId); };
  const claimer = setInterval(claim, claimMs), first = setTimeout(claim, 5_000);
  const runner = setInterval(() => {
    if (!owned) return;
    if (!mine()) { owned = false; return; }
    Promise.resolve().then(job).catch((e) => console.error(`Entomatical: scheduled job failed: ${errMsg(e)}`));
  }, everyMs);
  claimer.unref?.(); first.unref?.(); runner.unref?.();
  return { dispose: () => { clearInterval(claimer); clearTimeout(first); clearInterval(runner); } };
}

const WIN_PROC_START_TTL_MS = 10_000, WIN_PROC_START_RECHECK_MS = 1_000, WIN_PROC_START_CACHE_MAX = 512;
const winProcStartCache = new Map<number, { start: string | null; at: number }>(), winProcStartPending = new Set<number>();
let winProcStartTimer: NodeJS.Timeout | undefined, winProcStartInFlight: Promise<void> | undefined;

async function queryWindowsProcessStarts(pids: number[]): Promise<Map<number, string | undefined>> {
  const valid = [...new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 0))], out = new Map<number, string | undefined>();
  if (!valid.length) return out;
  const ps = `$ErrorActionPreference = 'SilentlyContinue'; @(${valid.join(",")}) | ForEach-Object { $id = $_; $t = $null; try { $t = (Get-Process -Id $id -ErrorAction Stop).StartTime.ToFileTimeUtc() } catch { try { $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction Stop; if ($p -and $p.CreationDate) { $t = $p.CreationDate.ToFileTimeUtc() } } catch {} }; if ($t) { "$id=$t" } }`;
  try {
    const stdout = (await promisify(execFile)(programPath("powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", ps], { timeout: 15_000, windowsHide: true })).stdout;
    for (const line of stdout.split(/\r?\n/)) { const m = /^(\d+)=(\d+)$/.exec(line.trim()); if (m) out.set(Number(m[1]), m[2]); }
  } catch { /* conservative fallback */ }
  return out;
}
let windowsProcessStartReader: (pids: number[]) => Promise<Map<number, string | undefined>> = queryWindowsProcessStarts;
const cacheWinProcStart = (pid: number, start: string | null, now = Date.now()) => lruSet(winProcStartCache, pid, { start, at: now }, WIN_PROC_START_CACHE_MAX);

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
      for (const pid of batch) { const start = results.get(pid); cacheWinProcStart(pid, start && /^\d+$/.test(start) ? start : null, now); }
    }
  };
  const next = (winProcStartInFlight ?? Promise.resolve()).then(run, run);
  return (winProcStartInFlight = next.finally(() => { if (winProcStartInFlight === next) winProcStartInFlight = undefined; }));
}
function queueWindowsProcessStart(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  winProcStartPending.add(pid);
  if (!winProcStartTimer) (winProcStartTimer = setTimeout(() => { winProcStartTimer = undefined; void refreshWindowsProcessStarts(); }, 0)).unref?.();
}
export function setWindowsProcessStartReaderForTest(reader?: (pids: number[]) => Promise<Map<number, string | undefined>>) {
  windowsProcessStartReader = reader ?? queryWindowsProcessStarts;
  winProcStartCache.clear(); winProcStartPending.clear();
  if (winProcStartTimer) { clearTimeout(winProcStartTimer); winProcStartTimer = undefined; }
}
const linuxProcStart = (pid: number) => tryOr(() => {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
  return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] || undefined;
}, undefined);
export const sameProcess = (s: { pid: number; procStart?: unknown }, platform: NodeJS.Platform = process.platform, now = Date.now()): boolean => {
  if (typeof s.procStart !== "string" || !/^\d+$/.test(s.procStart)) return true;
  if (platform === "linux") return (linuxProcStart(s.pid) ?? s.procStart) === s.procStart;
  if (platform !== "win32" || !Number.isInteger(s.pid) || s.pid <= 0 || !/^\d{17,19}$/.test(s.procStart)) return true;
  const hit = winProcStartCache.get(s.pid);
  if (hit && now - hit.at < WIN_PROC_START_TTL_MS) {
    if (hit.start === null) return true;
    const matches = sameStart(hit.start, s.procStart, "win32");
    if (!matches && now - hit.at >= WIN_PROC_START_RECHECK_MS) queueWindowsProcessStart(s.pid);
    return matches;
  }
  queueWindowsProcessStart(s.pid);
  return !(hit && hit.start !== null && !sameStart(hit.start, s.procStart, "win32"));
};
export interface OwnedProcess { pid: number; started?: string; what: string; read?: boolean }
export const sameStart = (a: string, b: string, platform: NodeJS.Platform = process.platform) =>
  platform === "win32" && a.length > 1 && b.length > 1 ? a.slice(0, -1) === b.slice(0, -1) : a === b;
export async function processStart(pid: number): Promise<string | undefined> {
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  if (process.platform === "linux") return linuxProcStart(pid);
  if (process.platform !== "win32") return undefined;
  try {
    const ps = `$ErrorActionPreference = 'Stop'; try { (Get-Process -Id ${pid}).StartTime.ToFileTimeUtc() } catch { $p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; if ($p -and $p.CreationDate) { $p.CreationDate.ToFileTimeUtc() } }`;
    const out = (await promisify(execFile)(programPath("powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", ps], { timeout: 15_000, windowsHide: true })).stdout.trim();
    if (/^\d+$/.test(out)) { cacheWinProcStart(pid, out); return out; }
    return undefined;
  } catch { return undefined; }
}
export async function ownerState(p: OwnedProcess, isAlive: (pid: number) => boolean = alive, startOf: (pid: number) => Promise<string | undefined> = processStart): Promise<"exited" | "replaced" | "running" | "unknown"> {
  if (!isAlive(p.pid)) return "exited";
  if (!p.started) return "unknown";
  const now = await startOf(p.pid);
  if (now === undefined) return isAlive(p.pid) ? "unknown" : "exited";
  return sameStart(now, p.started) ? "running" : "replaced";
}
export function liveSessions(repo: string): LiveSession[] {
  return accountFolders().flatMap((configDir) => {
    const dir = configDir || DEFAULT_DIR, account = found.find((a) => a.configDir === configDir)?.name;
    return tryOr(() => fs.readdirSync(path.join(dir, "sessions")).filter((f) => f.endsWith(".json")), []).flatMap((f) => {
      const s = readJson<any>(path.join(dir, "sessions", f), null);
      if (!s || typeof s.pid !== "number" || typeof s.sessionId !== "string" || typeof s.cwd !== "string") return [];
      if (!alive(s.pid)) { if (process.platform === "win32") winProcStartCache.delete(s.pid); return []; }
      return inRepo(repo, s.cwd) && sameProcess(s) ? [{
        pid: s.pid, sessionId: s.sessionId, cwd: s.cwd, status: s.status, configDir: dir, account, name: sessionName(s), address: typeof s.name === "string" && s.name ? s.name : undefined,
        ...(typeof s.nameSource === "string" ? { nameSource: s.nameSource } : {}),
        ...(typeof s.statusUpdatedAt === "number" ? { statusUpdatedAt: s.statusUpdatedAt } : {}),
        ...(typeof s.kind === "string" ? { kind: s.kind } : {}),
        ...(typeof s.jobId === "string" && /^[a-zA-Z0-9-]{1,80}$/.test(s.jobId) ? { jobId: s.jobId } : {}),
        ...(typeof s.procStart === "string" && /^\d+$/.test(s.procStart) ? { procStart: s.procStart } : {}),
      }] : [];
    });
  });
}

export const sessionName = (s: { name?: unknown; nameSource?: unknown }) => (typeof s.name === "string" && s.nameSource !== "derived" ? s.name : undefined);
export const statusOf = (s: LiveSession): Status => s.cardStatus ?? (s.status === "busy" ? "running" : s.status === "waiting" ? "needs-input" : "review");
export const transcriptPath = (configDir: string, cwd: string, sessionId: string) =>
  path.join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);

export interface SessionPlaces { transcripts: string[]; folders: string[] }
export const SESSION_INDEX_MS = 60_000;
const SESSION_INDEX_FORCED_MS = 5_000, FORCED_CHECK_LIMIT = 512, PROJECT_FOLDER_CACHE_LIMIT = 512;
type ProjectFolderListing = { mtimeMs: number; scannedAt: number; transcripts: [string, string][]; folders: [string, string][] };
let sessionIndex: { at: number; dirs: string; projectDirs: string[]; places: Map<string, SessionPlaces> } | undefined;
const projectFolderCache = new Map<string, ProjectFolderListing>();
const forcedChecks = new Map<string, { at: number; misses: number }>();
let sessionListings = 0;

function collectProjectDirs(dirs: string[]): string[] {
  return dirs.flatMap((dir) => {
    const projects = path.join(dir, "projects");
    return tryOr(() => fs.readdirSync(projects, { withFileTypes: true }), []).filter((d) => d.isDirectory()).map((d) => path.join(projects, d.name));
  });
}
export function sessionPlaces(configDirs: string[], sessionId: string, force = false, now = Date.now()): SessionPlaces & { generation: number } {
  const dirs = configDirs.map((d) => path.resolve(d || DEFAULT_DIR)).filter((d, i, all) => all.findIndex((e) => norm(e) === norm(d)) === i);
  const key = dirs.join("\n"), age = sessionIndex ? now - sessionIndex.at : Infinity;
  if (!sessionIndex || sessionIndex.dirs !== key || age >= SESSION_INDEX_MS) {
    const places = new Map<string, SessionPlaces>(), place = (id: string) => places.get(id) ?? (places.set(id, { transcripts: [], folders: [] }), places.get(id)!);
    const projectDirs = collectProjectDirs(dirs), activeFolders = new Set(projectDirs);
    for (const folderPath of projectDirs) {
      const folderMtime = tryOr(() => fs.statSync(folderPath).mtimeMs, NaN);
      if (Number.isNaN(folderMtime)) continue;
      let listing = projectFolderCache.get(folderPath);
      if (!listing || listing.mtimeMs !== folderMtime || listing.mtimeMs >= listing.scannedAt - 2_000) {
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(folderPath, { withFileTypes: true }); } catch { projectFolderCache.delete(folderPath); continue; }
        const transcripts: [string, string][] = [], subFolders: [string, string][] = [];
        for (const e of entries) {
          const file = path.join(folderPath, e.name);
          if (e.isFile() && e.name.endsWith(".jsonl")) transcripts.push([e.name.slice(0, -6), file]);
          else if (e.isDirectory()) subFolders.push([e.name, file]);
        }
        lruSet(projectFolderCache, folderPath, listing = { mtimeMs: folderMtime, scannedAt: now, transcripts, folders: subFolders }, PROJECT_FOLDER_CACHE_LIMIT);
      }
      for (const [id, file] of listing.transcripts) place(id).transcripts.push(file);
      for (const [id, file] of listing.folders) place(id).folders.push(file);
    }
    for (const cachedDir of [...projectFolderCache.keys()]) if (!activeFolders.has(cachedDir)) projectFolderCache.delete(cachedDir);
    forcedChecks.clear();
    sessionIndex = { at: now, dirs: key, projectDirs, places };
    sessionListings++;
  } else if (force && sessionId && !/[\\/]/.test(sessionId) && sessionId !== "." && sessionId !== "..") {
    const prevForce = lruGet(forcedChecks, sessionId);
    const cooldown = prevForce ? Math.min(SESSION_INDEX_MS, SESSION_INDEX_FORCED_MS * Math.pow(2, Math.min(prevForce.misses, 4))) : SESSION_INDEX_FORCED_MS;
    if ((prevForce ? now - prevForce.at : age) >= cooldown) {
      const projectDirs = collectProjectDirs(dirs), transcripts: string[] = [], folders: string[] = [];
      sessionIndex.projectDirs = projectDirs;
      for (const folderPath of projectDirs) {
        if (tryOr(() => fs.statSync(path.join(folderPath, `${sessionId}.jsonl`)).isFile(), false)) transcripts.push(path.join(folderPath, `${sessionId}.jsonl`));
        if (tryOr(() => fs.statSync(path.join(folderPath, sessionId)).isDirectory(), false)) folders.push(path.join(folderPath, sessionId));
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
  const foundPlace = sessionIndex.places.get(sessionId);
  return { transcripts: foundPlace?.transcripts ?? [], folders: foundPlace?.folders ?? [], generation: sessionListings };
}
export const forgetSessionPlaces = () => { sessionIndex = undefined; projectFolderCache.clear(); forcedChecks.clear(); };

const CROSS_DEVICE_LIMIT = 256, crossDevice = new Set<string>();
export function linkIntoHistory(transcript: string, configDirs: string[], repo: string, sessionId: string): string[] {
  const srcDev = tryOr(() => fs.statSync(transcript).dev, -1);
  if (srcDev < 0) return [];
  const made: string[] = [];
  for (const dir of configDirs.filter((d, i) => configDirs.findIndex((e) => norm(e) === norm(d)) === i)) {
    const seen = transcriptPath(dir, repo, sessionId), pair = `${srcDev}\n${norm(dir)}`;
    if (norm(seen) === norm(transcript) || crossDevice.has(pair) || fs.existsSync(seen)) continue;
    const created = fs.mkdirSync(path.dirname(seen), { recursive: true });
    try { fs.linkSync(transcript, seen); made.push(seen); } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EEXIST") continue;
      if (code !== "EXDEV") throw e;
      if (crossDevice.size >= CROSS_DEVICE_LIMIT) crossDevice.delete(crossDevice.values().next().value!);
      crossDevice.add(pair);
      if (created) fs.rmSync(created, { recursive: true, force: true });
    }
  }
  return made;
}

export function carryTranscript(transcript: string, dest: string): string[] {
  if (!fs.existsSync(transcript) || norm(transcript) === norm(dest)) return [];
  const made: string[] = [];
  const place = (from: string, to: string) => {
    if (fs.existsSync(to)) {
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

/** Reads complete lines from the tail of `file` (at most `maxBytes`), dropping a cut-off first line. */
export function readTailLines(file: string, maxBytes: number, onMissing?: () => void):
  { lines: string[]; size: number; mtimeMs: number; dev: number; ino: number } | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const st = fs.fstatSync(fd);
    if (!st.size) return undefined;
    const n = Math.min(st.size, maxBytes), start = st.size - n, buf = Buffer.allocUnsafe(n);
    const count = fs.readSync(fd, buf, 0, n, start);
    let text = buf.subarray(0, count).toString("utf8");
    if (start > 0) {
      const nl = text.indexOf("\n");
      if (nl < 0) return undefined;
      text = text.slice(nl + 1);
    }
    return { lines: text.trimEnd().split(/\r?\n/), size: st.size, mtimeMs: st.mtimeMs, dev: st.dev, ino: st.ino };
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") onMissing?.();
    return undefined;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

export function lastModel(file: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size, step = 256 * 1024;
    let tail = Buffer.alloc(0);
    for (let end = size; end > 0 && size - end < 4 * 1024 * 1024; ) {
      const start = Math.max(0, end - step), piece = Buffer.alloc(end - start);
      const count = fs.readSync(fd, piece, 0, piece.length, start);
      tail = Buffer.concat([piece.subarray(0, count), tail]);
      end = start;
      const cut = start ? tail.indexOf(10) + 1 : 0;
      if (start && !cut) continue;
      const lines = tail.subarray(cut).toString("utf8").split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes('"assistant"') || !lines[i].includes('"model"')) continue;
        const model = tryOr(() => { const e = JSON.parse(lines[i]); return e.type === "assistant" && !e.isSidechain ? e.message?.model : undefined; }, undefined);
        if (typeof model === "string" && model && !model.startsWith("<")) return model;
      }
      tail = tail.subarray(0, cut);
    }
  } catch { /* unreadable */ } finally { if (fd !== undefined) fs.closeSync(fd); }
  return undefined;
}

export interface Exchange { text: string; reply?: string; replyStatus?: "partial" }
export const REPLY_CAP = 600;

const CACHE_LIMIT = 2048, CACHE_BYTE_LIMIT = 32 * 1024 * 1024, TITLE_CACHE_LIMIT = 1024, TITLE_MAX_LINE = 256 * 1024;
const AGENT_PARSE_CACHE_LIMIT = 1024, AGENT_SUMMARY_CACHE_LIMIT = 4096, AGENT_META_CACHE_LIMIT = 2048;
const INTERRUPTED_CACHE_LIMIT = 1024, USAGE_CACHE_LIMIT = 256, REPLY_CACHE_LIMIT = 1024;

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
  for (const e of exchanges) bytes += (e.text.length + (e.reply ? e.reply.length : 0)) * 2 + 64;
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

export function clearSessionCaches(): void {
  cache.clear(); cacheBytes = 0;
  titleCache.clear(); replyCache.clear(); agentCache.clear(); agentSummaries.clear();
  subagentMetaCache.clear(); interruptedCache.clear(); usageCache.clear();
  projectFolderCache.clear(); forcedChecks.clear(); sessionIndex = undefined; crossDevice.clear();
}

export function sessionTitle(file: string, opts: { customOnly?: boolean } = {}): string | undefined {
  const pick = (hit?: { custom?: string; generated?: string }) => hit?.custom || (opts.customOnly ? undefined : hit?.generated);
  const st0 = statInPass(file);
  if (!st0) { titleCache.delete(file); return undefined; }
  const id0 = `${st0.dev}:${st0.ino}`;
  let hit = lruGet(titleCache, file);
  if (hit?.identity === id0 && hit.size === st0.size && hit.mtime === st0.mtimeMs) return pick(hit);
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const st = fs.fstatSync(fd);
    const identity = `${st.dev}:${st.ino}`;
    if (hit?.identity === identity && hit.size === st.size && hit.mtime === st.mtimeMs) return pick(hit);
    if (!hit || hit.identity !== identity || st.size <= hit.size || st.size < hit.offset) hit = { identity, size: 0, mtime: 0, offset: 0, skipping: false };
    let position = hit.offset, lineStartOffset = position, skipping = !!hit.skipping, fragmentBytes = 0;
    let fragments: Buffer[] = [];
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
              if (entry?.type === "custom-title" && typeof entry.customTitle === "string" && entry.customTitle.trim()) hit.custom = entry.customTitle.trim();
              if (entry?.type === "ai-title" && typeof entry.aiTitle === "string" && entry.aiTitle.trim()) hit.generated = entry.aiTitle.trim();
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
  id: string; type: string; description: string; done: boolean; steps: number; doing: string;
  known?: boolean; updated: number; model?: string; effort?: string; parentId?: string; lifecycle?: "hook" | "transcript";
}

export const MAX_SUBAGENT_READ = 8 * 1024 * 1024;
const agentSummaries = new Map<string, { key: string; agent: Subagent }>();
const agentCache = new Map<string, { key: string; agent: Subagent; offset: number; identity: string; toolIds: Set<string> }>();

function toolLine(name: string, input: Record<string, unknown>): string {
  const arg = input.file_path ?? input.pattern ?? input.command ?? input.description ?? input.prompt ?? input.query ?? input.url ?? "";
  return `${name} ${String(arg).split("\n")[0]}`.trim().slice(0, 120);
}

export function readSubagent(file: string): Subagent | undefined {
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") { agentSummaries.delete(file); agentCache.delete(file); }
    return undefined;
  }
  const identity = `${st.dev}:${st.ino}`, key = `${identity}:${st.size}:${st.mtimeMs}`, summary = lruGet(agentSummaries, file);
  if (summary?.key === key) return summary.agent;
  const hit = lruGet(agentCache, file);
  if (hit?.key === key) { lruSet(agentSummaries, file, { key, agent: hit.agent }, AGENT_SUMMARY_CACHE_LIMIT); return hit.agent; }
  const metaFile = file.replace(/\.jsonl$/, ".meta.json"), mst = statInPass(metaFile);
  let meta: Record<string, string> = {};
  if (mst) {
    const mkey = `${mst.size}:${mst.mtimeMs}`, mhit = lruGet(subagentMetaCache, metaFile);
    meta = mhit?.key === mkey ? mhit.meta : readJson<Record<string, string>>(metaFile, {});
    if (!mhit || mhit.key !== mkey) if (Object.keys(meta).length) lruSet(subagentMetaCache, metaFile, { key: mkey, meta }, AGENT_META_CACHE_LIMIT);
  } else subagentMetaCache.delete(metaFile);

  const previous = hit && hit.identity === identity && st.size >= hit.offset && st.size !== hit.offset ? hit : undefined;
  let offset = previous?.offset ?? 0, steps = previous?.agent.steps ?? 0, doing = previous?.agent.doing ?? "starting", done = previous?.agent.done ?? false, model = previous?.agent.model;
  const toolIds = previous?.toolIds ?? new Set<string>();
  const applyLine = (e: any) => {
    if (!e || typeof e !== "object") return;
    if (e.type === "error" || e.isApiErrorMessage === true || e.subtype === "error" || (typeof e.error === "string" && e.error.trim())) {
      const msg = typeof e.error === "string" ? e.error : typeof e.message === "string" ? e.message : "Error";
      doing = String(msg).trim().split("\n")[0].slice(0, 120) || "error"; done = true; return;
    }
    if (e.type !== "assistant" || !Array.isArray(e.message?.content)) return;
    if (typeof e.message.model === "string") model = e.message.model;
    for (const part of e.message.content) {
      if (part.type === "tool_use") {
        if (!part.id || !toolIds.has(part.id)) steps++;
        if (part.id) toolIds.add(part.id);
        doing = toolLine(part.name, part.input ?? {});
      } else if (part.type === "text" && part.text?.trim()) doing = part.text.trim().split("\n")[0].slice(0, 120);
    }
    const stopReason = e.message.stop_reason;
    done = (typeof stopReason === "string" && stopReason.length > 0 && stopReason !== "tool_use" && stopReason !== "pause_turn")
      || /^(?:API Error:|You've hit your limit|Rate limit|Usage limit|\[Request interrupted)/i.test(doing);
  };
  const dropPartial = st.size - offset > MAX_SUBAGENT_READ;
  const start = dropPartial ? st.size - MAX_SUBAGENT_READ : offset;
  const len = st.size - start;
  if (len > 0) {
    let fd: number | undefined;
    try {
      fd = fs.openSync(file, "r");
      const buffer = Buffer.allocUnsafe(len);
      let count = 0;
      while (count < len) {
        const n = fs.readSync(fd, buffer, count, len - count, start + count);
        if (n <= 0) break;
        count += n;
      }
      const slice = buffer.subarray(0, count);
      const first = dropPartial ? slice.indexOf(10) + 1 : 0;
      const end = slice.lastIndexOf(10);
      if (end >= 0 && (!dropPartial || end >= first)) offset = start + end + 1;
      if (end >= first) {
        for (const line of slice.subarray(first, end).toString("utf8").split(/\r?\n/)) {
          if (!line.trim()) continue;
          try { applyLine(JSON.parse(line)); } catch { /* partial */ }
        }
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") { agentSummaries.delete(file); agentCache.delete(file); }
      return undefined;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  const agent: Subagent = { id: path.basename(file).slice(6, -6), type: meta.agentType ?? "agent", description: meta.description ?? "", done, steps, doing, updated: st.mtimeMs, model, parentId: meta.parentAgentId, lifecycle: "transcript" };
  lruSet(agentCache, file, { key, agent, offset, identity, toolIds }, AGENT_PARSE_CACHE_LIMIT);
  lruSet(agentSummaries, file, { key, agent }, AGENT_SUMMARY_CACHE_LIMIT);
  return agent;
}

const subagentFiles = perPass((dir: string): string[] | undefined => tryOr(() => {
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
}, undefined));

export function subagents(transcript: string): Subagent[] {
  const dir = path.join(transcript.replace(/\.jsonl$/, ""), "subagents"), files = subagentFiles(dir);
  return files ? files.flatMap((f) => { const a = readSubagent(path.join(dir, f)); return a ? [a] : []; }) : [];
}

export const notTyped = (text: string) => /^\s*(?:\[Request interrupted\b|<(?:task-notification|system-reminder|teammate-message|cross-session-message|agent-message|browser_instruction|ide_opened_file|ide_selection|local-command-(?:caveat|stdout|stderr)|command-(?:name|message|args)|bash-(?:input|stdout|stderr))(?=[\s>]))/.test(text);

const msgText = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.filter((p: any) => p?.type === "text").map((p: any) => p.text).join("\n") : "";

export function transcriptInterrupted(file: string): boolean {
  const st0 = statInPass(file);
  if (!st0) { interruptedCache.delete(file); return false; }
  const key0 = `${st0.dev}:${st0.ino}:${st0.size}:${st0.mtimeMs}`, hit0 = lruGet(interruptedCache, file);
  if (hit0?.key === key0) return hit0.value;
  const tail = readTailLines(file, 64 * 1024, () => interruptedCache.delete(file));
  if (!tail) return false;
  let result = false;
  for (let i = tail.lines.length - 1; i >= 0; i--) {
    const line = tail.lines[i];
    if (!line.includes('"user"') && !line.includes('"assistant"')) continue;
    const e = tryOr<any>(() => JSON.parse(line), null);
    if (!e || (e.type !== "user" && e.type !== "assistant")) continue;
    result = e.type === "user" && msgText(e.message?.content).startsWith("[Request interrupted");
    break;
  }
  lruSet(interruptedCache, file, { key: `${tail.dev}:${tail.ino}:${tail.size}:${tail.mtimeMs}`, value: result }, INTERRUPTED_CACHE_LIMIT);
  return result;
}

export const transcriptExchanges = (file: string): Exchange[] => transcriptTurns(file).exchanges;

export function transcriptTurns(file: string): { exchanges: Exchange[]; times: number[] } { return turnsOnce(file); }
const turnsOnce = perPass(transcriptTurnsNow);
function transcriptTurnsNow(file: string): { exchanges: Exchange[]; times: number[] } {
  const st = statInPass(file);
  if (!st) { cacheDelete(file); return { exchanges: [], times: [] }; }
  const key = `${st.size}:${st.mtimeMs}`, identity = `${st.dev}:${st.ino}`, hit = lruGet(cache, file);
  if (hit?.identity === identity && hit.key === key) return hit.view;
  let fd: number;
  try { fd = fs.openSync(file, "r"); } catch (e) { if ((e as NodeJS.ErrnoException)?.code === "ENOENT") cacheDelete(file); return { exchanges: [], times: [] }; }
  try {
    let from = hit && hit.identity === identity && st.size >= hit.offset ? hit : undefined;
    if (from?.anchor.length) {
      const now = Buffer.allocUnsafe(from.anchor.length);
      if (fs.readSync(fd, now, 0, now.length, from.offset - now.length) !== now.length || !now.equals(from.anchor)) from = undefined;
    }
    const exchanges = from ? from.exchanges.slice() : [], times = from ? from.times.slice() : [];
    let position = from?.offset ?? 0, pending = Buffer.alloc(0);
    const sliceBuf = position < st.size ? Buffer.allocUnsafe(Math.min(TRANSCRIPT_SLICE, st.size - position)) : undefined;
    while (position < st.size && sliceBuf) {
      const count = fs.readSync(fd, sliceBuf, 0, Math.min(sliceBuf.length, st.size - position), position);
      if (!count) break;
      position += count;
      const data = pending.length ? Buffer.concat([pending, sliceBuf.subarray(0, count)]) : sliceBuf.subarray(0, count);
      const end = data.lastIndexOf(10) + 1;
      if (end) applyTurnsBytes(data.subarray(0, end), exchanges, times);
      pending = end < data.length ? Buffer.from(data.subarray(end)) : Buffer.alloc(0);
    }
    const offset = position - pending.length;
    let view = { exchanges, times };
    if (pending.length) { const more = exchanges.slice(), moreTimes = times.slice(); applyTurnsBytes(pending, more, moreTimes); view = { exchanges: more, times: moreTimes }; }
    const anchorBuf = Buffer.allocUnsafe(Math.min(TRANSCRIPT_ANCHOR, offset));
    const anchorCount = anchorBuf.length ? fs.readSync(fd, anchorBuf, 0, anchorBuf.length, offset - anchorBuf.length) : 0;
    cacheSet(file, { key, identity, offset, anchor: anchorCount === anchorBuf.length ? anchorBuf : anchorBuf.subarray(0, anchorCount), exchanges, times, view, bytes: estimateExchangesBytes(exchanges) });
    return view;
  } catch (e) { if ((e as NodeJS.ErrnoException)?.code === "ENOENT") cacheDelete(file); return { exchanges: [], times: [] }; } finally { fs.closeSync(fd); }
}
export const TRANSCRIPT_SLICE = 8 * 1024 * 1024;
const TRANSCRIPT_ANCHOR = 64;
const BUF_TYPE_USER = Buffer.from('"type":"user"');
const BUF_TYPE_ASSISTANT = Buffer.from('"type":"assistant"');
const BUF_CONTENT_ARR = Buffer.from('"content":[');
const BUF_CONTENT_ARR_SP = Buffer.from('"content": [');
const BUF_PART_TEXT = Buffer.from('"type":"text"');
const BUF_PART_TEXT_SP = Buffer.from('"type": "text"');
function applyTurnsLine(piece: Buffer, into: Exchange[], at: number[]) {
  if (!piece.length) return;
  if (!piece.includes(BUF_TYPE_USER) && !piece.includes(BUF_TYPE_ASSISTANT)) return;
  // Array message content only yields text from {type:"text"} parts; skip pure tool_result / tool_use / thinking blobs without decoding UTF-8 or JSON.parse.
  if ((piece.includes(BUF_CONTENT_ARR) || piece.includes(BUF_CONTENT_ARR_SP)) && !piece.includes(BUF_PART_TEXT) && !piece.includes(BUF_PART_TEXT_SP)) return;
  try {
    const e = JSON.parse(piece.toString("utf8"));
    if (e.isMeta || e.isSidechain) return;
    const said = typedText(msgText(e.message?.content));
    if (!said.trim()) return;
    if (e.type === "user") { if (!notTyped(said)) { into.push({ text: said }); at.push(Date.parse(e.timestamp)); } }
    else if (e.type === "assistant" && into.length) into[into.length - 1] = { ...into[into.length - 1], reply: said.trim().slice(0, REPLY_CAP) };
  } catch { /* partial */ }
}
function applyTurnsBytes(bytes: Buffer, into: Exchange[], at: number[]) {
  let start = 0;
  for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, start)) {
    applyTurnsLine(bytes.subarray(start, end), into, at);
    start = end + 1;
  }
  if (start < bytes.length) applyTurnsLine(bytes.subarray(start), into, at);
}
export function typedText(text: string): string {
  const end = "</browser_instruction>", i = text.startsWith("<browser_instruction>") ? text.indexOf(end) : -1;
  return i < 0 ? text : text.slice(i + end.length).trimStart();
}
export interface UsageWindow { minutes: number; pct?: number; resets?: number; group?: string; groupDescription?: string }
export interface Usage {
  quotaCoverage?: "weekly-only" | "incomplete"; fiveHour?: number; week?: number; fiveHourResets?: number; weekResets?: number;
  windows?: UsageWindow[]; scoped?: { name: string; pct: number; resets?: number; at: number }[]; at: number; source: "statusline" | "stream" | "query";
}
export const windowName = (minutes: number) => minutes === 300 ? "5-hour" : minutes === 7 * 1440 ? "weekly" : minutes < 1440 ? `${minutes / 60}-hour` : `${minutes / 1440}-day`;
export const USAGE_DIR = process.env.ENTOMATICAL_USAGE_DIR || path.join(os.homedir(), ".entomatical", "usage");
export const legacyUsageKey = (configDir: string) => (configDir && norm(configDir) !== norm(DEFAULT_DIR) ? path.basename(configDir).replace(/[^\w.@-]/g, "_") : "main");
export function usageKey(configDir: string, provider?: string): string {
  const trimmed = (configDir || "").replace(/[\\/]+$/, ""), resolved = norm(trimmed || DEFAULT_DIR);
  const prov = (provider || (trimmed && path.basename(resolved) === ".codex" ? "codex" : "claude")).toLowerCase().replace(/[^a-z0-9_-]/g, "_");
  const label = prov === "claude" && (!trimmed || resolved === norm(DEFAULT_DIR)) ? "main" : (path.basename(resolved).replace(/[^\w.@-]/g, "_") || "account");
  return `${prov}-${label}-${crypto.createHash("sha256").update(`${prov}:${resolved}`).digest("hex").slice(0, 12)}`;
}

function parseUsageFile(file: string): Usage | undefined {
  const st = fs.statSync(file, { throwIfNoEntry: false, bigint: true });
  if (!st) { usageCache.delete(file); return undefined; }
  const cacheKey = `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`, hit = lruGet(usageCache, file);
  if (hit?.key === cacheKey) return hit.usage ? { ...hit.usage } : undefined;
  const raw = readJson<any>(file, null);
  if (!raw || !Number.isFinite(raw.at) || raw.at <= 0 || raw.at > Date.now() + 60_000) return undefined;
  const pct = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? v : undefined);
  const reset = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
  const windows = Array.isArray(raw.windows) ? raw.windows.filter((w: any) => typeof w?.minutes === "number" && w.minutes > 0).map((w: any) => ({
    minutes: w.minutes, pct: pct(w.pct), resets: reset(w.resets),
    ...(typeof w.group === "string" && w.group.trim() ? { group: w.group.trim() } : {}),
    ...(typeof w.groupDescription === "string" && w.groupDescription.trim() ? { groupDescription: w.groupDescription.trim() } : {}),
  })) : undefined;
  const scoped = Array.isArray(raw.scoped) ? raw.scoped.filter((s: any) => typeof s?.name === "string" && pct(s.pct) !== undefined && Number.isFinite(s.at)).map((s: any) => ({ name: s.name, pct: s.pct, resets: reset(s.resets), at: s.at })) : undefined;
  const usage: Usage = {
    fiveHour: pct(raw.fiveHour), week: pct(raw.week), fiveHourResets: reset(raw.fiveHourResets), weekResets: reset(raw.weekResets),
    ...(windows?.length ? { windows } : {}), ...(scoped?.length ? { scoped } : {}),
    ...(raw.quotaCoverage === "weekly-only" || raw.quotaCoverage === "incomplete" ? { quotaCoverage: raw.quotaCoverage } : {}),
    at: raw.at, source: raw.source === "query" ? "query" : raw.source === "stream" ? "stream" : "statusline",
  };
  lruSet(usageCache, file, { key: cacheKey, usage }, USAGE_CACHE_LIMIT);
  return { ...usage };
}
function supportsLegacyUsage(configDir: string, key: string): boolean {
  if (/^(?:grok|antigravity)-/.test(key)) return false;
  const trimmed = (configDir || "").replace(/[\\/]+$/, "");
  if (!trimmed) return !key.startsWith("codex-");
  const resolved = norm(trimmed), accountsRoot = norm(ACCOUNTS_ROOT);
  if (resolved === norm(defaultCodexDirFn()) || path.basename(resolved) === ".codex") return true;
  if (key.startsWith("codex-")) return false;
  return resolved === norm(DEFAULT_DIR)
    || (resolved !== accountsRoot && inside(accountsRoot, resolved))
    || path.basename(path.dirname(resolved)) === ".claude-accounts";
}
export function readUsage(configDir: string, dir = USAGE_DIR, key = usageKey(configDir), options?: { knownDirs?: readonly string[] }): Usage | undefined {
  const direct = parseUsageFile(path.join(dir, `${key}.json`));
  if (direct) return direct;
  if (!supportsLegacyUsage(configDir, key)) return undefined;
  const legacy = legacyUsageKey(configDir);
  if (legacy === key || (options?.knownDirs && new Set(options.knownDirs.filter((d) => legacyUsageKey(d) === legacy).map((d) => norm(d || DEFAULT_DIR))).size > 1)) return undefined;
  return parseUsageFile(path.join(dir, `${legacy}.json`));
}
const replyCache = new Map<string, { key: string; text?: string; closing?: string; marker?: CardMarker; detailEnd?: DetailEndState }>();
function readLastAssistant(file: string): { key: string; text?: string; closing?: string; marker?: CardMarker; detailEnd?: DetailEndState } | undefined {
  const st0 = statInPass(file);
  if (!st0) { replyCache.delete(file); return undefined; }
  const key0 = `${st0.size}:${st0.mtimeMs}`, hit0 = lruGet(replyCache, file);
  if (hit0?.key === key0) return hit0;
  const tail = readTailLines(file, 256 * 1024, () => replyCache.delete(file));
  if (!tail) return undefined;
  let reply: string | undefined, closing: string | undefined, marker: CardMarker | undefined, detailEnd: DetailEndState | undefined, newerTurn = false;
  for (let i = tail.lines.length - 1; i >= 0; i--) {
    const line = tail.lines[i];
    if (!line.includes('"type":"assistant"') && !line.includes('"type":"user"')) continue;
    try {
      const e = JSON.parse(line);
      if (e.isSidechain || e.isMeta) continue;
      if (e.type === "user") { newerTurn = true; continue; }
      if (e.type !== "assistant") continue;
      const content = e.message?.content, text = Array.isArray(content) ? msgText(content) : "";
      if (Array.isArray(content) && content.some((p) => p.type === "tool_use")) newerTurn = true;
      if (text.trim()) {
        reply = text.trim().split("\n")[0].slice(0, 160);
        if (!newerTurn && e.message?.stop_reason === "end_turn") { closing = closingQuestion(text); marker = cardCompletionMarker(text); detailEnd = detailOnlyEndState(text); }
        break;
      }
    } catch { /* partial line */ }
  }
  const entry = { key: `${tail.size}:${tail.mtimeMs}`, text: reply, closing, marker, detailEnd };
  lruSet(replyCache, file, entry, REPLY_CACHE_LIMIT);
  return entry;
}
export function lastAssistantText(file: string, part: "text" | "closing" = "text"): string | undefined {
  return readLastAssistant(file)?.[part];
}
export function lastAssistantMarker(file: string): CardMarker | undefined {
  return readLastAssistant(file)?.marker;
}
export function lastAssistantDetailEnd(file: string): DetailEndState | undefined {
  return readLastAssistant(file)?.detailEnd;
}
export function transitionNote(from: Status, to: Status, adopted: boolean | undefined, error?: string): "input" | "done" | undefined {
  if (adopted) return undefined;
  if (error && to === "review") return "done";
  if (from === to) return undefined;
  return to === "needs-input" ? "input" : to === "review" && (from === "running" || from === "needs-input") ? "done" : undefined;
}
export interface TranscriptView { text: string; source: "transcript" | "events" | "missing"; turns: number; file?: string }
const EVENTS_READ_CAP = 16 * 1024 * 1024;
export function eventsTranscriptExchanges(eventsFile: string): Exchange[] {
  let raw = "";
  try {
    const st = fs.statSync(eventsFile);
    if (!st.isFile() || st.size <= 0) return [];
    const bytes = Math.min(st.size, EVENTS_READ_CAP), fd = fs.openSync(eventsFile, "r");
    try { const buf = Buffer.allocUnsafe(bytes); raw = buf.subarray(0, fs.readSync(fd, buf, 0, bytes, 0)).toString("utf8"); } finally { fs.closeSync(fd); }
  } catch { return []; }
  const out: Exchange[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const ev = tryOr<Record<string, unknown> | null>(() => JSON.parse(line), null);
    if (!ev) continue;
    const kind = ev.hook_event_name;
    if (kind === "UserPromptSubmit" && typeof ev.prompt === "string" && ev.prompt.trim()) out.push({ text: ev.prompt.trim() });
    else if (kind === "Stop" || kind === "AgentReply" || kind === "TurnComplete" || kind === "StopFailure") {
      const replyText = (["last_assistant_message", "reply", "message", "error"] as const)
        .map((k) => (typeof ev[k] === "string" ? ev[k].trim() : "")).find(Boolean) ?? "";
      if (!replyText) continue;
      const last = out[out.length - 1];
      if (!last) out.push({ text: "(turn)", reply: replyText });
      else if (!last.reply) last.reply = replyText;
      else if (last.reply !== replyText) last.reply = `${last.reply}\n\n${replyText}`;
    }
  }
  return out;
}
export function formatReadOnlyTranscript(opts: {
  title: string; id: string; provider?: string; status?: string; transcriptFile?: string; eventsFile?: string; exchanges?: readonly Exchange[];
}): TranscriptView {
  let source: TranscriptView["source"] = "missing", file = opts.transcriptFile, turns: Exchange[] = opts.exchanges?.length ? [...opts.exchanges] : [];
  if (turns.length) source = "transcript";
  else if (opts.transcriptFile && fs.existsSync(opts.transcriptFile)) {
    const parsed = transcriptExchanges(opts.transcriptFile);
    if (parsed.length) { turns = parsed; source = "transcript"; file = opts.transcriptFile; }
  }
  if (!turns.length && opts.eventsFile && fs.existsSync(opts.eventsFile)) {
    const fallback = eventsTranscriptExchanges(opts.eventsFile);
    if (fallback.length) { turns = fallback; source = "events"; file = opts.eventsFile; }
  }
  if (!turns.length) {
    const checked = [opts.transcriptFile, opts.eventsFile].filter(Boolean);
    return {
      text: [
        `# Transcript: ${opts.title} (${opts.id})`, "", "Read-only view (sending messages and launching sessions are disabled).", "",
        "No saved transcript or recorded turn history was found for this card.",
        "The provider transcript file may have been pruned, moved, or never written before the session exited.",
        ...(checked.length ? ["", "Checked paths:", ...checked.map((p) => `- ${p}`)] : []),
      ].join("\n"),
      source: "missing", turns: 0, file: checked[0],
    };
  }
  const lines = [
    `# Transcript: ${opts.title} (${opts.id})`, "",
    `Read-only snapshot · Source: ${source}${file ? ` (${path.basename(file)})` : ""} · ${turns.length} ${turns.length === 1 ? "turn" : "turns"} · Read-only view (sending messages and launching sessions are disabled).`,
    ...turns.flatMap((t, i) => ["", `## Turn ${i + 1} — User`, "", t.text.trim() || "_(Empty prompt)_", "", "### Assistant", "", t.reply?.trim() || "_(No recorded assistant reply for this turn.)_"]),
  ];
  return { text: `${lines.join("\n")}\n`, source, turns: turns.length, file };
}
