// Codex accounts, models, usage, app-server JSON-RPC, and rollout/process inspection.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ChildProcess, execFile, spawn, spawnSync } from "child_process";
import { createInterface } from "readline";
import type { Account, Status } from "./board";
import { CodexWsl, fromWsl, rememberCodexHome, toWsl, WSL_PREFIX, wslCommand, wslEnv } from "./wsl";
import { isTempRoot } from "./workspace";
import { Exchange, inRepo, inside, LiveSession, lruGet, lruSet, perPass, readUsage, REPLY_CAP, setDefaultCodexDir, Subagent, Usage, USAGE_DIR, usageKey, UsageWindow, writeFileAtomic } from "./sessions";
import { exactModel } from "./models";
import { cardCompletionMarker, closingQuestion, detailOnlyEndState, type CardMarker, type DetailEndState } from "./metalord-question";
import { argvFits } from "./cardTerminal";
import { codexShellEnv, killProcessTree, programPath } from "./program";
import { errMsg, tryOr } from "./util";
export { killProcessTree };

export let CODEX_DIR = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
setDefaultCodexDir(() => CODEX_DIR);
export const codexAccountsRoot = () => path.join(os.homedir(), ".codex-accounts");
const listCodexHomes = perPass(() => tryOr(
  () => fs.readdirSync(codexAccountsRoot(), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(codexAccountsRoot(), e.name)).sort(),
  [],
));
export const codexHomes = (): string[] => (wsl ? [] : listCodexHomes("").slice());
export const isCodexHome = (dir: unknown): dir is string => typeof dir === "string" && !!dir && codexHomes().includes(dir);

export function codexHomeEnv(configDir: string | undefined): Record<string, string> {
  if (!configDir || configDir === CODEX_DIR) return {};
  if (wsl) throw new Error("Codex runs in WSL, where only the default Codex account is used. Move this task to that account, or turn off chatgpt.runCodexInWindowsSubsystemForLinux.");
  if (!isCodexHome(configDir)) throw new Error(`The Codex account folder ${configDir} is gone. Use More → Switch account to move this task to a signed-in account.`);
  return { CODEX_HOME: configDir };
}

let wsl: CodexWsl | undefined;
export const codexWsl = () => wsl;
export function useCodexWsl(distro: string | undefined, home: string) {
  wsl = distro ? { distro } : undefined; cachedWsl = distro ? { distro, home } : undefined;
  if (distro) rememberCodexHome(distro, home);
  CODEX_DIR = home; SESSIONS = path.join(CODEX_DIR, "sessions");
  rollouts.clear(); located.clear(); rolloutMetaCache.clear(); childRolloutSummaries.clear(); savedUsageAt.clear();
}
let cachedWsl: { distro: string; home: string } | undefined, wslProbeInFlight: Promise<{ distro: string; home: string } | undefined> | undefined;
const WSL_LIST = ["--list", "--quiet"];
const ubuntuIn = (list: string) => list.replace(/\0/g, "").split(/\r?\n/).map((s) => s.trim()).find((s) => s.toLowerCase().startsWith("ubuntu"));
const wslHomeArgs = (distro: string) => ["-d", distro, "--exec", "/bin/bash", "-lc", 'wslpath -w "${CODEX_HOME:-$HOME/.codex}"'];

async function probeCodexWsl(listTimeoutMs: number, homeTimeoutMs: number): Promise<{ distro: string; home: string } | undefined> {
  const run = (args: string[], encoding: BufferEncoding, timeout: number) => new Promise<string | undefined>((ok) => {
    try { execFile(programPath("wsl.exe"), args, { encoding, timeout, windowsHide: true }, (e, out) => ok(e ? undefined : String(out))).unref?.(); } catch { ok(undefined); }
  });
  const distro = ubuntuIn((await run(WSL_LIST, "utf16le", listTimeoutMs)) ?? "");
  const home = distro ? (await run(wslHomeArgs(distro), "utf8", homeTimeoutMs))?.trim() : undefined;
  return distro && home ? (cachedWsl = { distro, home }) : undefined;
}
export function findCodexWsl(): Promise<{ distro: string; home: string } | undefined> {
  if (cachedWsl) return Promise.resolve(cachedWsl);
  if (wslProbeInFlight) return wslProbeInFlight;
  const probe = probeCodexWsl(3_000, 5_000);
  return (wslProbeInFlight = probe.finally(() => { if (wslProbeInFlight === probe) wslProbeInFlight = undefined; }));
}
export async function findCodexWslLater() { return cachedWsl ?? probeCodexWsl(15_000, 15_000); }

export const WSL_NOT_ANSWERING = "Codex runs in WSL (chatgpt.runCodexInWindowsSubsystemForLinux), but WSL is not answering, so no Codex task can start. " +
  "Entomatical keeps checking. If WSL stays stuck, run `wsl --shutdown` in a Windows terminal.";
let wslAwaited = false;
export const awaitCodexWsl = (awaited = true) => { wslAwaited = awaited; };
const nativeAllowed = () => { if (wslAwaited) throw new Error(WSL_NOT_ANSWERING); };

export function checkResumable(transcript: string | undefined) {
  const recordedIn = transcript && /^\\\\(?:\?\\UNC\\)?(?:wsl\$|wsl\.localhost)\\([^\\]+)/i.exec(transcript)?.[1];
  if (!recordedIn || wsl) return;
  nativeAllowed();
  throw new Error(`This Codex session was recorded in WSL (${recordedIn}), but Codex now runs on Windows, which cannot open it. ` +
    "Turn on chatgpt.runCodexInWindowsSubsystemForLinux and reload the window to resume it.");
}

export const codexTextPath = () => (wsl ? `${WSL_PREFIX}${wsl.distro}` : (nativeAllowed(), codexBinary()));
export const toCodexPath = (p: string) => (wsl ? toWsl(p, wsl.distro) : p);
export const fromCodexPath = (p: string) => (wsl ? fromWsl(p, wsl.distro) : p);

const CODEX_STRIP_ALWAYS = new Set(["ENTOMATICAL_OPERATOR_TOKEN"]), CODEX_ACCOUNT_CRED_KEYS = new Set(["OPENAI_API_KEY", "CODEX_API_KEY"]), WIN_MAX_CMDLINE = 32_767;
const winCmdLineLength = (parts: string[]) => parts.reduce((n, a) => n + a.length + (a.match(/["\\]/g)?.length ?? 0) + 3, 0);
function cleanCodexEnv(env: NodeJS.ProcessEnv, accountBound: boolean): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...env };
  for (const key of Object.keys(clean)) { const u = key.toUpperCase(); if (CODEX_STRIP_ALWAYS.has(u) || (accountBound && CODEX_ACCOUNT_CRED_KEYS.has(u))) delete clean[key]; }
  return clean;
}
export function codexCommand(args: string[], cwd?: string, env: NodeJS.ProcessEnv = process.env, accountBound = true): { file: string; args: string[]; env: NodeJS.ProcessEnv } {
  const clean = cleanCodexEnv(env, accountBound);
  const run = !wsl ? (nativeAllowed(), { file: codexBinary(), args, env: codexShellEnv(clean) })
    : { ...wslCommand(wsl, args, cwd), env: wslEnv(clean, ["ENTOMATICAL_EVENTS", "ENTOMATICAL_REPO", "TMPDIR"], ["ENTOMATICAL_TASK", "ENTOMATICAL_RUNTIME", "ENTOMATICAL_SESSION", "ENTOMATICAL_NO_SYNC", "ENTOMATICAL_PARENT", "ENTOMATICAL_ROOT", "ENTOMATICAL_TERMINAL_LAUNCH", "ENTOMATICAL_BYPASS_GUARD"]) };
  if (!argvFits(run.file, run.args)) throw new Error("The Codex prompt or follow-up is too long for this system's command line (Windows: 32,767 characters in all; Linux: 128 KiB). Shorten the prompt or put large reference text in a file in the worktree.");
  return run;
}
let binary: string | undefined;
export const codexBinary = () => (binary ??= programPath(installedBinary()));
export const setCodexBinary = (file: string) => { binary = programPath(nativeCodexBinary(file)); };
const npmVendor = (dir: string) => [["x64", "x86_64-pc-windows-msvc"], ["arm64", "aarch64-pc-windows-msvc"]].map(([cpu, triple]) =>
  path.win32.join(dir, "node_modules", "@openai", "codex", "node_modules", "@openai", `codex-win32-${cpu}`, "vendor", triple, "bin", "codex.exe"));
export function nativeCodexBinary(file: string, platform = process.platform, exists = fs.existsSync): string {
  return platform === "win32" && path.win32.isAbsolute(file) && /[\\/]codex(?:\.cmd|\.ps1)?$/i.test(file)
    ? (npmVendor(path.win32.dirname(file)).find((f) => exists(f)) ?? file) : file;
}
export function codexChoice(codexPath: string, cliExecutable: string | null | undefined, wslOn: boolean, platform = process.platform,
  exists = fs.existsSync): { via: "codexPath" | "wsl" | "cliExecutable" | "PATH"; file?: string } {
  return codexPath ? { via: "codexPath", file: codexPath } : platform === "win32" && wslOn ? { via: "wsl" }
    : cliExecutable && exists(cliExecutable) ? { via: "cliExecutable", file: cliExecutable } : { via: "PATH" };
}
const runnable = (file: string) => tryOr(() => { if (!fs.statSync(file).isFile()) return false; fs.accessSync(file, fs.constants.X_OK); return true; }, false);
export function installedBinary(pathVar = process.env.PATH ?? process.env.Path ?? "", platform = process.platform,
  exists: (file: string) => boolean = platform === "win32" ? fs.existsSync : runnable): string {
  const win = platform === "win32", join = win ? path.win32.join : path.posix.join;
  for (const dir of pathVar.split(win ? ";" : ":").filter(Boolean)) {
    if (!win) { if (path.posix.isAbsolute(dir) && exists(join(dir, "codex"))) return join(dir, "codex"); continue; }
    if (!/^[A-Za-z]:[\\/]|^\\\\/.test(dir)) continue;
    if (exists(join(dir, "codex.exe"))) return join(dir, "codex.exe");
    if (exists(join(dir, "codex.cmd"))) { const exe = npmVendor(dir).find((f) => exists(f)); if (exe) return exe; }
  }
  return "codex";
}
export function codexVersion(file: string, args = ["--version"]): Promise<string | undefined> {
  return new Promise((ok) => { try { execFile(programPath(nativeCodexBinary(file)), args, { timeout: 15_000, windowsHide: true }, (e, out) => ok(e ? undefined : String(out).trim().split(/\r?\n/)[0] || undefined)); } catch { ok(undefined); } });
}

export function bundledCodex(extensionPath: string | undefined, platform = process.platform): string | undefined {
  if (!extensionPath) return undefined;
  return tryOr(() => {
    for (const dir of fs.readdirSync(path.join(extensionPath, "bin"))) {
      const file = path.join(extensionPath, "bin", dir, platform === "win32" ? "codex.exe" : "codex");
      if (fs.existsSync(file)) return file;
    }
    return undefined;
  }, undefined);
}

export type Request = (method: string, params?: unknown) => Promise<any>;
export interface RpcClient { request: Request; notify: (method: string, params?: unknown) => void; close: (error: Error) => void }

export function rpcClient(child: ChildProcess, onNotification?: (method: string, params: any) => void, unattended = false, onRequest?: (method: string, params: any) => void): RpcClient {
  const pending = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();
  let next = 1, closed = false;
  const writable = () => !closed && !!child.stdin && !child.stdin.destroyed && child.stdin.writable;
  const write = (m: unknown) => writable() && tryOr(() => { child.stdin!.write(JSON.stringify(m) + "\n"); return true; }, false);
  const request: Request = (method, params = {}) => new Promise((ok, fail) => {
    if (!writable()) return fail(new Error("Codex connection is closed."));
    const id = next++;
    pending.set(id, { ok, fail });
    try { child.stdin!.write(JSON.stringify({ id, method, params }) + "\n"); }
    catch (err) { pending.delete(id); fail(err instanceof Error ? err : new Error(String(err))); }
  });
  const reader = createInterface({ input: child.stdout! });
  const close = (error: Error) => {
    if (closed) return;
    closed = true; reader.close();
    for (const p of pending.values()) p.fail(error);
    pending.clear();
    for (const s of [child.stdin, child.stdout, child.stderr]) tryOr(() => s?.destroy(), undefined);
  };
  child.stdout?.on("error", (e) => close(e instanceof Error ? e : new Error(String(e))));
  child.stderr?.on("error", () => {});
  reader.on("line", (line) => {
    const m = tryOr<any>(() => JSON.parse(line), undefined);
    if (!m) return;
    if (typeof m.id === "number" && !("method" in m)) {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.error) p.fail(new Error(m.error.message || "Codex refused the request.")); else p.ok(m.result);
    } else if (m.method && m.id !== undefined) {
      onRequest?.(m.method, m.params);
      if (unattended) write({ id: m.id, error: { code: -32601, message: "Nobody is attending this session." } });
    } else if (m.method) onNotification?.(m.method, m.params);
  });
  return { request, notify: (method, params) => { write(params === undefined ? { method } : { method, params }); }, close };
}
export function appServer<T>(work: (request: Request) => Promise<T>,
  { file, env = process.env, timeoutMs = 30_000, signal, args = [] }: { file?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal; args?: string[] } = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Cancelled."));
    const run = file ? { file, args: ["app-server", ...args], env } : codexCommand(["app-server", ...args], undefined, env);
    const detached = process.platform !== "win32";
    const child = spawn(run.file, run.args, { env: run.env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"], detached });
    const rpc = rpcClient(child);
    let done = false;
    const finish = (error?: Error, value?: T) => {
      if (done) return;
      done = true; clearTimeout(timer); signal?.removeEventListener("abort", cancel);
      rpc.close(error ?? new Error("Codex closed."));
      tryOr(() => child.stdin?.end(), undefined);
      killProcessTree(child, detached);
      tryOr(() => child.stdin.destroy(), undefined);
      tryOr(() => child.stdout.destroy(), undefined);
      if (error) reject(error); else resolve(value as T);
    };
    const cancel = () => finish(new Error("Cancelled."));
    const timer = setTimeout(() => finish(new Error("Codex did not answer in time. Check its sign-in and try again.")), timeoutMs);
    timer.unref?.();
    signal?.addEventListener("abort", cancel, { once: true });
    child.on("error", (e) => finish(e));
    child.on("exit", () => finish(new Error("Codex exited before answering.")));
    child.stdin.on("error", (e) => finish(e));
    child.stdout.on("error", (e) => finish(e));
    rpc.request("initialize", { clientInfo: { name: "entomatical", version: "1" }, capabilities: {} })
      .then(() => { rpc.notify("initialized"); return work(rpc.request); })
      .then((value) => finish(undefined, value), (e) => finish(e instanceof Error ? e : new Error(String(e))));
  });
}

type ThreadAppServerOpts = { file?: string; signal?: AbortSignal; env?: NodeJS.ProcessEnv; codexHome?: string };
function codexThreadRequest(method: string, params: Record<string, unknown>, opts: ThreadAppServerOpts = {}): Promise<void> {
  const env = opts.env ?? (opts.codexHome ? homeEnv(opts.codexHome) : undefined);
  return appServer(async (request) => { await request(method, params); }, { timeoutMs: 20_000, ...opts, ...(env ? { env } : {}) });
}
export function nameCodexThread(threadId: string, name: string, opts?: ThreadAppServerOpts): Promise<void> {
  return codexThreadRequest("thread/name/set", { threadId, name }, opts);
}
export function archiveCodexThread(threadId: string, opts?: ThreadAppServerOpts): Promise<void> {
  return codexThreadRequest("thread/archive", { threadId }, opts);
}

const MAX_MODEL_PAGES = 100;
export async function listModels(request: Request): Promise<any[]> {
  const pages = async (extra: Record<string, unknown>) => {
    const all: any[] = [], seen = new Set<string>();
    for (let i = 0, cursor: string | undefined; i < MAX_MODEL_PAGES; i++) {
      const page = await request("model/list", { ...extra, ...(cursor ? { cursor } : {}) });
      all.push(...(Array.isArray(page?.data) ? page.data : []));
      const next = typeof page?.nextCursor === "string" && page.nextCursor ? page.nextCursor : undefined;
      if (!next || seen.has(next)) break;
      seen.add(next); cursor = next;
    }
    return all;
  };
  try { return await pages({ includeHidden: true }); } catch { return pages({}); }
}

export interface CodexModel { model: string; efforts: string[]; defaultEffort?: string; isDefault?: boolean; hidden?: boolean }
export interface CodexStatus { loggedIn: boolean; email?: string; plan?: string; models: CodexModel[]; error?: string }

let status: CodexStatus | undefined;
export const codexStatus = () => status;
export const codexModels = () => status?.models ?? [];
export const codexDefaultModel = (models: readonly CodexModel[] = codexModels()) => models.find((m) => m.isDefault && !m.hidden)?.model;
export const codexHiddenIds = (models: readonly CodexModel[] = codexModels()) => models.filter((m) => m.hidden).map((m) => m.model);

export async function codexConfigModel(cwd: string, codexHome?: string): Promise<string | undefined> {
  try {
    const env = codexHome ? homeEnv(codexHome) : undefined;
    return await appServer(async (request) => {
      const model = (await request("config/read", { cwd: toCodexPath(cwd) }))?.config?.model;
      return typeof model === "string" && model.trim() ? model.trim() : undefined;
    }, { timeoutMs: 20_000, ...(env ? { env } : {}) });
  } catch { return undefined; }
}

export interface CodexDiscoverResult { usage?: Usage; usageError?: string }
interface CodexDiscoverOutcome { ok: boolean; loggedIn: boolean; models: CodexModel[]; error?: string; discovered?: CodexDiscoverResult }
let codexDiscoverInFlight: { withUsage: boolean; promise: Promise<CodexDiscoverOutcome> } | undefined;

async function readCodexSessionStatus(request: Request, withModels: boolean, withUsage: boolean): Promise<{ next: CodexStatus; discovered?: CodexDiscoverResult }> {
  const account = (await request("account/read", {}))?.account;
  if (!account) return { next: { loggedIn: false, models: [] } };
  let models: CodexModel[] = [];
  if (withModels) {
    const rows: CodexModel[] = (await listModels(request)).filter((m) => typeof m?.model === "string").map((m) => ({
      model: m.model as string,
      efforts: (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : [])
        .map((e: any) => (typeof e === "string" ? e : e?.reasoningEffort)).filter((e: unknown): e is string => typeof e === "string"),
      defaultEffort: typeof m.defaultReasoningEffort === "string" ? m.defaultReasoningEffort : undefined,
      ...(m.isDefault === true ? { isDefault: true } : {}),
      ...(m.hidden === true ? { hidden: true } : {}),
    }));
    models = [...rows.filter((m) => !m.hidden), ...rows.filter((m) => m.hidden)];
  }
  const next: CodexStatus = { loggedIn: true, email: typeof account.email === "string" ? account.email.toLowerCase() : undefined, plan: account.planType ?? undefined, models };
  if (!withUsage) return { next };
  try { return { next, discovered: { usage: parseCodexUsage((await request("account/rateLimits/read", {}))?.rateLimits) } }; }
  catch (e) { return { next, discovered: { usageError: errMsg(e) } }; }
}

function runDiscoverCodex(withUsage: boolean): Promise<CodexDiscoverOutcome> {
  if (codexDiscoverInFlight && (!withUsage || codexDiscoverInFlight.withUsage)) return codexDiscoverInFlight.promise;
  const run = (async (): Promise<CodexDiscoverOutcome> => {
    try {
      const result = await appServer((req) => readCodexSessionStatus(req, true, withUsage));
      status = result.next;
      return { ok: true, loggedIn: status.loggedIn, models: status.models, ...(result.discovered ? { discovered: result.discovered } : {}) };
    } catch (e) {
      const error = errMsg(e);
      status = (e as NodeJS.ErrnoException).code === "ENOENT" ? undefined : status?.loggedIn ? { ...status, error } : { loggedIn: false, models: [], error };
      return { ok: false, loggedIn: status?.loggedIn ?? false, models: [], error };
    }
  })();
  const entry = { withUsage, promise: run };
  codexDiscoverInFlight = entry;
  void run.finally(() => { if (codexDiscoverInFlight === entry) codexDiscoverInFlight = undefined; });
  return run;
}

export async function discoverCodexResult(): Promise<{ ok: boolean; loggedIn: boolean; models: CodexModel[]; error?: string }> {
  const { ok, loggedIn, models, error } = await runDiscoverCodex(false);
  return { ok, loggedIn, models, ...(error !== undefined ? { error } : {}) };
}

export function discoverCodex(): Promise<void>;
export function discoverCodex(options: { withUsage: true }): Promise<CodexDiscoverResult | undefined>;
export function discoverCodex(options: { withUsage: boolean }): Promise<CodexDiscoverResult | undefined>;
export function discoverCodex(options?: { withUsage?: boolean }): Promise<CodexDiscoverResult | void> {
  const withUsage = options?.withUsage === true;
  return runDiscoverCodex(withUsage).then((r) => (withUsage ? r.discovered : undefined));
}

const homeStatus = new Map<string, CodexStatus>();
export const codexHomeStatus = (home: string): CodexStatus | undefined => (home && home !== CODEX_DIR ? homeStatus.get(home) : status);
export const forgetCodexHome = (home: string) => { homeStatus.delete(home); };
const homeEnv = (home: string): NodeJS.ProcessEnv => ({ ...process.env, ...codexHomeEnv(home) });

export async function discoverCodexHome(home: string, withUsage = false): Promise<CodexDiscoverResult | undefined> {
  try {
    const result = await appServer((req) => readCodexSessionStatus(req, false, withUsage), { env: homeEnv(home) });
    homeStatus.set(home, result.next);
    return result.discovered;
  } catch (e) {
    const error = errMsg(e), before = homeStatus.get(home);
    homeStatus.set(home, before?.loggedIn ? { ...before, error } : { loggedIn: false, models: [], error });
    return undefined;
  }
}

export const codexAccountName = (email: string | undefined, home = "") =>
  `Codex · ${email ?? "API key"}${home && home !== CODEX_DIR ? ` (${path.basename(home)})` : ""}`;
export const codexAccounts = (): Account[] => [
  ...(status?.loggedIn ? [{ name: codexAccountName(status.email), configDir: "", provider: "codex" as const }] : []),
  ...(status ? codexHomes() : []).flatMap((home) => {
    const s = homeStatus.get(home);
    return s?.loggedIn ? [{ name: codexAccountName(s.email, home), configDir: home, provider: "codex" as const }] : [];
  }),
];

export const codexEffortOk = (model: string | undefined, effort: string) =>
  codexModels().filter((m) => (model ? m.model === model : !m.hidden)).some((m) => m.efforts.includes(effort));

export function parseCodexUsage(limits: any, at = Date.now()): Usage {
  const windows: UsageWindow[] = [];
  for (const w of [limits?.primary, limits?.secondary]) {
    const pct = w?.usedPercent ?? w?.used_percent, mins = w?.windowDurationMins ?? w?.window_minutes, reset = w?.resetsAt ?? w?.resets_at;
    if (typeof pct !== "number" || !Number.isFinite(pct) || pct < 0 || pct > 100 || typeof mins !== "number" || !(mins > 0)) continue;
    windows.push({ minutes: mins, pct, resets: typeof reset === "number" && reset > 0 ? reset : undefined });
  }
  if (!windows.length) throw new Error("Codex did not report its usage limits. Try Refresh again later.");
  windows.sort((a, b) => a.minutes - b.minutes);
  return { at, source: "query", windows };
}

export const codexUsage = (signal?: AbortSignal, home = "") =>
  appServer(async (request) => parseCodexUsage((await request("account/rateLimits/read", {}))?.rateLimits), { signal, env: homeEnv(home) });

export const CODEX_HOOKS = ["SessionStart", "UserPromptSubmit", "PermissionRequest", "PostToolUse", "Stop", "Interrupt", "SubagentStart", "SubagentStop", "SessionEnd"];
export const CODEX_HOOK = path.join(os.homedir(), ".entomatical", "codex-hook.js");

export function placeCodexHook(bundled: string, target = CODEX_HOOK) {
  if (!fs.existsSync(bundled)) return;
  const placeOne = (from: string, to: string) => {
    if (!fs.existsSync(from)) return;
    const data = fs.readFileSync(from);
    if (fs.existsSync(to) && fs.readFileSync(to).equals(data)) return;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    writeFileAtomic(to, data);
  };
  placeOne(bundled, target);
  placeOne(path.join(path.dirname(bundled), "common.js"), path.join(path.dirname(target), "common.js"));
}

// shortcut: "node" is looked up by the shell Codex runs hooks in, which Entomatical does not control (audit of 3 December 2026, finding 1).
const hookCommand = (hook: string) => `node "${toCodexPath(hook).replace(/\\/g, "/")}"`;
export function hookArgs(hook = CODEX_HOOK): string[] {
  const command = JSON.stringify(hookCommand(hook));
  return CODEX_HOOKS.flatMap((event) => ["-c", `hooks.${event}=[{matcher="*",hooks=[{type="command",command=${command}}]}]`]);
}
export function hookConfig(hook = CODEX_HOOK): Record<string, unknown> {
  return Object.fromEntries(CODEX_HOOKS.map((event) => [`hooks.${event}`, [{ matcher: "*", hooks: [{ type: "command", command: hookCommand(hook) }] }]]));
}

export interface CodexPermissions { approvalPolicy: "on-request" | "never"; sandbox: "read-only" | "workspace-write" | "danger-full-access" }
export const CODEX_PERMISSIONS: Record<string, CodexPermissions> = {
  ask: { approvalPolicy: "on-request", sandbox: "read-only" },
  auto: { approvalPolicy: "on-request", sandbox: "workspace-write" },
  bypass: { approvalPolicy: "never", sandbox: "danger-full-access" },
};

function codexPermissionOverrides({ permission, role }: { permission?: string; role?: string }): Partial<CodexPermissions> {
  if (permission !== undefined && (typeof permission !== "string" || !Object.hasOwn(CODEX_PERMISSIONS, permission))) {
    throw new Error(`Unknown Codex permission mode "${String(permission)}". Select Ask, Auto or Bypass before starting or resuming.`);
  }
  const policy = permission === undefined ? {} : CODEX_PERMISSIONS[permission];
  return role === "judge" || role === "research" ? { ...policy, sandbox: "read-only" } : policy;
}

export function codexThreadPermissions(task: { permission?: string; role?: string }): CodexPermissions {
  return { approvalPolicy: "never", sandbox: "workspace-write", ...codexPermissionOverrides(task) };
}

function tomlInlineValue(v: unknown): string {
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(tomlInlineValue).join(",")}]`;
  if (v && typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>).filter(([, val]) => val !== undefined);
    return `{${entries.map(([k, val]) => `${/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k)}=${tomlInlineValue(val)}`).join(",")}}`;
  }
  return '""';
}

export function codexArgs(o: { model?: string; effort?: string; permission?: string; role?: string; editorDefaults?: boolean; hook?: string; prompt?: string; resume?: string; platform?: NodeJS.Platform; messaging?: Record<string, unknown> }): string[] {
  const { approvalPolicy, sandbox } = o.editorDefaults ? codexThreadPermissions(o) : codexPermissionOverrides(o);
  const permission = [...(approvalPolicy ? ["-c", `approval_policy="${approvalPolicy}"`] : []), ...(sandbox ? ["-c", `sandbox_mode="${sandbox}"`] : [])];
  const mcp = Object.entries(o.messaging ?? {}).flatMap(([k, v]) => (v === undefined ? [] : ["-c", `${k}=${tomlInlineValue(v)}`]));
  const options = [...(o.model ? ["-m", exactModel("codex", o.model)] : []), ...(o.effort ? ["-c", `model_reasoning_effort=${JSON.stringify(o.effort)}`] : []), ...permission, ...mcp, ...hookArgs(o.hook)];
  const args = o.resume !== undefined
    ? ["resume", ...options, "-c", 'tui.resume_cwd="current"', o.resume || "--last", ...(o.prompt ? ["--", o.prompt] : [])]
    : [...options, "--", o.prompt ?? ""];
  if ((o.platform ?? process.platform) === "win32") {
    const estimated = winCmdLineLength(args) + 512;
    if (estimated > WIN_MAX_CMDLINE) {
      throw new Error(`The Codex prompt is too long for a Windows command line (${estimated.toLocaleString("en")} characters exceeds Windows' 32,767-character limit). Shorten the prompt or move long instructions into a file in the repository.`);
    }
  }
  return args;
}

export async function queueCodexMessage(thread: string, prompt: string, cwd: string): Promise<void> {
  const run = codexCommand(["queue", "--thread", thread, `--message=${prompt}`, "--resume"], cwd);
  await new Promise<void>((resolve, reject) => {
    execFile(run.file, run.args, { cwd, env: run.env, timeout: 30_000, windowsHide: true }, (error) => (error ? reject(error) : resolve()));
  });
}

export interface HookTrust { key: string; currentHash: string }
export interface CodexApprovals {
  hooks: HookTrust[];
  folder?: string;
  markedUntrusted?: boolean;
  folderUnknown?: string;
  worktree?: string;
  inherited?: boolean;
}

const realPath = (p: string) => tryOr(() => fs.realpathSync.native(p), path.resolve(p));

export function trustRoot(cwd: string, linux = !!wsl): string | undefined {
  for (let dir = realPath(cwd); ;) {
    const dotGit = path.join(dir, ".git"), stat = tryOr(() => fs.statSync(dotGit), undefined);
    if (stat?.isDirectory()) { if (fs.existsSync(path.join(dotGit, "HEAD"))) return dir; }
    else if (stat?.isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, "utf8"));
      if (!m) return undefined;
      if (linux && /^[A-Za-z]:[\\/]/.test(m[1].trim())) return dir;
      const worktrees = path.dirname(realPath(path.resolve(dir, m[1].trim())));
      return path.basename(worktrees) === "worktrees" ? path.dirname(path.dirname(worktrees)) : undefined;
    }
    const up = path.dirname(dir);
    if (up === dir || isTempRoot(dir)) return undefined;
    dir = up;
  }
}
const winPath = (p: string) => p.replace(/^\\\\\?\\/, "").replace(/\//g, "\\").toLowerCase();
const samePath = (a: string, b: string) => (wsl ? a === toCodexPath(b) : process.platform === "win32" ? winPath(a) === winPath(b) : a === b);
export function folderTrust(config: any, cwd: string): { root?: string; level?: string } {
  const root = trustRoot(cwd), projects = config?.projects && typeof config.projects === "object" ? config.projects : {};
  const level = (folder: string | undefined) => {
    const key = folder === undefined ? undefined : Object.keys(projects).find((k) => samePath(k, folder));
    const value = key === undefined ? undefined : projects[key]?.trust_level;
    return typeof value === "string" ? value : undefined;
  };
  return { root, level: level(realPath(cwd)) ?? level(root) };
}
export async function pendingApprovals(cwd: string, hook = CODEX_HOOK, home = ""): Promise<CodexApprovals> {
  const command = hookCommand(hook);
  return appServer(async (request) => {
    const listed: any[] = (await request("hooks/list", { cwds: [toCodexPath(cwd)] }))?.data?.[0]?.hooks ?? [];
    const hooks = listed.filter((h) => h.source === "sessionFlags" && h.command === command && (h.trustStatus === "untrusted" || h.trustStatus === "modified"))
      .map((h) => ({ key: h.key, currentHash: h.currentHash }));
    let read: any;
    try { read = await request("config/read", { cwd: toCodexPath(cwd) }); } catch (e) { return { hooks, folderUnknown: errMsg(e) }; }
    if (!read?.config || typeof read.config !== "object") return { hooks, folderUnknown: "Codex's config/read returned no config." };
    const { root, level } = folderTrust(read.config, cwd);
    if (!root || level === "trusted") return { hooks };
    const repo = wsl ? trustRoot(cwd, false) : undefined;
    if (repo && repo !== root) {
      const repoLevel = folderTrust(read.config, repo).level;
      return repoLevel === "trusted" ? { hooks, folder: repo, worktree: root, inherited: true }
        : { hooks, folder: repo, worktree: root, markedUntrusted: repoLevel === "untrusted" || level === "untrusted" };
    }
    return { hooks, folder: root, markedUntrusted: level === "untrusted" };
  }, { args: hookArgs(hook), env: homeEnv(home) });
}

export async function approveCodex({ hooks, folder, worktree }: Pick<CodexApprovals, "hooks" | "folder" | "worktree">, home = ""): Promise<void> {
  const edits: unknown[] = [];
  if (hooks.length) edits.push({ keyPath: "hooks.state", value: Object.fromEntries(hooks.map((h) => [h.key, { trusted_hash: h.currentHash }])), mergeStrategy: "upsert" });
  const trusted = [folder, worktree].filter((f): f is string => !!f);
  if (trusted.length) edits.push({ keyPath: "projects", value: Object.fromEntries(trusted.map((f) => [toCodexPath(f), { trust_level: "trusted" }])), mergeStrategy: "upsert" });
  if (edits.length) await appServer((request) => request("config/batchWrite", { edits }), { env: homeEnv(home) });
}

let SESSIONS = path.join(CODEX_DIR, "sessions");
const firstLine = (s: string) => s.trim().split("\n")[0].slice(0, 120);

export type RolloutTerminalFact = Readonly<{
  ordinal?: number; turnId?: string; outcome: "completed" | "aborted"; reply?: string;
} & ({ threadAttribution: "explicit"; threadId: string } | { threadAttribution: "unknown" })>;

const rolloutObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object";
const rolloutId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(v);

export function rolloutTerminalFact(row: unknown): RolloutTerminalFact | undefined {
  if (!rolloutObject(row) || row.type !== "event_msg" || !rolloutObject(row.payload)) return;
  const p = row.payload;
  if (p.type !== "task_complete" && p.type !== "turn_aborted") return;
  const attribution = rolloutId(p.thread_id)
    ? { threadAttribution: "explicit" as const, threadId: p.thread_id }
    : { threadAttribution: "unknown" as const };
  return Object.freeze({
    ...attribution,
    ...(typeof row.ordinal === "number" && Number.isSafeInteger(row.ordinal) && row.ordinal >= 0 ? { ordinal: row.ordinal } : {}),
    ...(rolloutId(p.turn_id) ? { turnId: p.turn_id } : {}),
    outcome: p.type === "task_complete" ? "completed" : "aborted",
    ...(p.type === "task_complete" && typeof p.last_agent_message === "string" ? { reply: p.last_agent_message } : {}),
  });
}

export interface Rollout {
  file: string; thread: string; cwd?: string; startedAt?: number; source?: string; parent?: string;
  nickname?: string; role?: string; agentPath?: string; model?: string; exchanges: Exchange[];
  lastUserPromptAt?: number; lastReply?: string; closingQuestion?: string; cardMarker?: CardMarker; detailEndState?: DetailEndState; turn?: "running" | "review";
  turnId?: string; turns: number; pending: Map<string, boolean>; at?: number; rateLimits?: unknown;
  agents: Map<string, { path?: string; kind: string; updated: number; nickname?: string; model?: string; effort?: string }>;
  steps: number; doing: string; done: boolean;
}

const ROLLOUT_SAMPLE = 1024, ROLLOUT_SLICE = 8 * 1024 * 1024, MAX_ROLLOUT_LINE = 64 * 1024 * 1024;
const ROLLOUT_CACHE_LIMIT = 256, LOCATED_CACHE_LIMIT = 256;

interface RolloutEntry {
  identity: string; offset: number; modified: bigint; changed: bigint;
  head: Buffer; end: Buffer; fragments: Buffer[]; fragmentBytes: number; skipping: boolean; state: Rollout;
}
const rollouts = new Map<string, RolloutEntry>();
const rolloutIdentity = (st: fs.BigIntStats) => `${st.dev}:${st.ino}:${st.birthtimeNs}`;
const emptyRollout = (file: string): Rollout => ({
  file, thread: path.basename(file, ".jsonl").slice(-36), exchanges: [], turns: 0,
  pending: new Map(), agents: new Map(), steps: 0, doing: "starting", done: false,
});

function readRolloutRange(fd: number, position: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  return buffer.subarray(0, fs.readSync(fd, buffer, 0, length, position));
}

const BUF_SESSION_META = Buffer.from('"session_meta"');
const BUF_TURN_CONTEXT = Buffer.from('"turn_context"');
const BUF_EVENT_MSG = Buffer.from('"event_msg"');
const BUF_RESPONSE_ITEM = Buffer.from('"response_item"');
const BUF_TASK_STARTED = Buffer.from('"task_started"');
const BUF_TASK_COMPLETE = Buffer.from('"task_complete"');
const BUF_TURN_ABORTED = Buffer.from('"turn_aborted"');
const BUF_TOKEN_COUNT = Buffer.from('"token_count"');
const BUF_ITEM_COMPLETED = Buffer.from('"item_completed"');
const BUF_USER_MESSAGE = Buffer.from('"UserMessage"');
const BUF_AGENT_MESSAGE = Buffer.from('"AgentMessage"');
const BUF_SUBAGENT_ACTIVITY = Buffer.from('"SubAgentActivity"');
const BUF_COLLAB_AGENT = Buffer.from('"CollabAgentToolCall"');
const BUF_FINAL_ANSWER = Buffer.from('"final_answer"');
const BUF_FN_CALL = Buffer.from('"function_call"');
const BUF_CUSTOM_CALL = Buffer.from('"custom_tool_call"');
const BUF_FN_CALL_OUT = Buffer.from('"function_call_output"');
const BUF_CUSTOM_CALL_OUT = Buffer.from('"custom_tool_call_output"');

function processRolloutRecord(state: Rollout, record: Buffer) {
  if (!record.length) return;
  const head = record.length > 512 ? record.subarray(0, 512) : record;
  // Fast-path skip for huge tool outputs: apply() only calls state.pending.delete(p.call_id).
  const isCallOut = (head.includes(BUF_FN_CALL_OUT) || head.includes(BUF_CUSTOM_CALL_OUT))
    && !head.includes(BUF_FN_CALL) && !head.includes(BUF_CUSTOM_CALL);
  if (isCallOut && head.includes(BUF_RESPONSE_ITEM)) {
    if (!state.pending.size) return;
    const m = /"call_id"\s*:\s*"([^"\\]+)"/.exec(head.toString("utf8"));
    if (m) { state.pending.delete(m[1]); return; }
  }
  let relevant = false;
  if (head.includes(BUF_SESSION_META) || head.includes(BUF_TURN_CONTEXT)) relevant = true;
  else if (head.includes(BUF_EVENT_MSG)) {
    if (head.includes(BUF_TASK_STARTED) || head.includes(BUF_TASK_COMPLETE) || head.includes(BUF_TURN_ABORTED) || head.includes(BUF_TOKEN_COUNT)) relevant = true;
    else if (head.includes(BUF_ITEM_COMPLETED)) {
      relevant = record.includes(BUF_USER_MESSAGE) || record.includes(BUF_AGENT_MESSAGE) || record.includes(BUF_SUBAGENT_ACTIVITY) || record.includes(BUF_COLLAB_AGENT);
    }
  } else if (head.includes(BUF_RESPONSE_ITEM)) {
    const tail = record.length > 512 ? record.subarray(record.length - 512) : record;
    relevant = head.includes(BUF_FN_CALL) || head.includes(BUF_CUSTOM_CALL) || head.includes(BUF_FINAL_ANSWER) || tail.includes(BUF_FINAL_ANSWER)
      || (state.pending.size > 0 && (head.includes(BUF_FN_CALL_OUT) || head.includes(BUF_CUSTOM_CALL_OUT)))
      || (record.length <= 4096 && (record.includes(BUF_FN_CALL) || record.includes(BUF_CUSTOM_CALL)));
  } else if (record.length <= 4096) {
    // Fallback for unusually ordered JSON keys on small records (e.g. synthetic test lines).
    relevant = record.includes(BUF_SESSION_META) || record.includes(BUF_TURN_CONTEXT) || record.includes(BUF_EVENT_MSG) || record.includes(BUF_RESPONSE_ITEM);
  }
  if (!relevant) return;
  const line = record.toString("utf8");
  if (line.trim()) try { apply(state, JSON.parse(line)); } catch { /* damaged line */ }
}

function applyRolloutBytes(c: RolloutEntry, bytes: Buffer) {
  let start = 0;
  for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, start)) {
    const piece = bytes.subarray(start, end);
    start = end + 1;
    if (c.skipping) { c.skipping = false; continue; }
    let record: Buffer;
    if (c.fragments.length) {
      if (c.fragmentBytes + piece.length > MAX_ROLLOUT_LINE) { c.fragments.length = 0; c.fragmentBytes = 0; continue; }
      c.fragments.push(piece);
      record = Buffer.concat(c.fragments);
      c.fragments.length = 0; c.fragmentBytes = 0;
    } else record = piece;
    processRolloutRecord(c.state, record);
  }
  if (start < bytes.length && !c.skipping) {
    const rem = bytes.subarray(start);
    if (c.fragmentBytes + rem.length > MAX_ROLLOUT_LINE) { c.fragments.length = 0; c.fragmentBytes = 0; c.skipping = true; }
    else { c.fragments.push(Buffer.from(rem)); c.fragmentBytes += rem.length; }
  }
}

function apply(s: Rollout, r: any) {
  const p = r?.payload, at = Date.parse(r?.timestamp) || Date.now();
  if (!p || typeof p !== "object") return;
  if (r.type === "session_meta") {
    if (typeof p.id === "string" && p.id !== s.thread) return;
    if (typeof p.cwd === "string") s.cwd = p.cwd;
    if (typeof p.timestamp === "string") s.startedAt = Date.parse(p.timestamp) || undefined;
    const spawn = p.source?.subagent?.thread_spawn;
    if (typeof p.source === "string") s.source = p.source;
    else if (spawn) Object.assign(s, { source: "subagent", parent: spawn.parent_thread_id, nickname: spawn.agent_nickname ?? undefined, role: spawn.agent_role ?? undefined, agentPath: spawn.agent_path ?? undefined });
    else if (p.source && typeof p.source === "object") s.source = Object.keys(p.source)[0];
  } else if (r.type === "turn_context") { if (typeof p.model === "string") s.model = p.model; }
  else if (r.type === "event_msg") {
    if (p.type === "task_started") { s.turn = "running"; s.turnId = p.turn_id; s.turns++; s.done = false; s.closingQuestion = undefined; s.cardMarker = undefined; s.detailEndState = undefined; s.pending.clear(); }
    else if (p.type === "task_complete") {
      if (p.turn_id && s.turnId && p.turn_id !== s.turnId) return;
      s.turn = "review"; s.done = true; s.pending.clear();
      if (typeof p.last_agent_message === "string" && p.last_agent_message.trim()) {
        s.closingQuestion = closingQuestion(p.last_agent_message);
        s.cardMarker = cardCompletionMarker(p.last_agent_message);
        s.detailEndState = detailOnlyEndState(p.last_agent_message);
        const reply = p.last_agent_message.trim().slice(0, REPLY_CAP);
        s.lastReply = reply;
        const last = s.exchanges.at(-1);
        if (last) last.reply = reply;
      }
    } else if (p.type === "turn_aborted") {
      if (p.turn_id && s.turnId && p.turn_id !== s.turnId) return;
      s.turn = "review"; s.done = false; s.pending.clear();
    } else if (p.type === "token_count") {
      if (p.rate_limits && typeof p.rate_limits === "object") s.rateLimits = p.rate_limits;
      s.at = at;
    } else if (p.type === "item_completed") {
      const item = p.item, parts = Array.isArray(item?.content) ? item.content : [];
      if (item?.type === "UserMessage") {
        const text = parts.filter((c: any) => c?.type === "text" && typeof c.text === "string").map((c: any) => c.text).join("\n");
        if (text.trim()) { s.exchanges.push({ text }); s.lastUserPromptAt = Date.parse(r.timestamp) || undefined; }
      } else if (item?.type === "AgentMessage") {
        const text = parts.find((c: any) => typeof c?.text === "string")?.text;
        if (text?.trim()) s.doing = firstLine(text);
      } else if (item?.type === "SubAgentActivity" && typeof item.agent_thread_id === "string") {
        const prev = s.agents.get(item.agent_thread_id);
        s.agents.set(item.agent_thread_id, {
          ...prev,
          path: typeof item.agent_path === "string" ? item.agent_path : prev?.path,
          kind: String(item.kind ?? ""),
          updated: at,
          model: typeof item.model === "string" ? item.model : prev?.model,
          effort: typeof item.reasoning_effort === "string" ? item.reasoning_effort : prev?.effort,
        });
      } else if (item?.type === "CollabAgentToolCall" && Array.isArray(item.receiver_agents)) {
        for (const a of item.receiver_agents) {
          if (typeof a?.thread_id !== "string") continue;
          const st = item.agents_states?.[a.thread_id], kind = st === "pending_init" ? "started" : st === "running" || st === undefined ? "interacted" : "completed", prev = s.agents.get(a.thread_id);
          s.agents.set(a.thread_id, { path: prev?.path ?? (typeof item.prompt === "string" ? firstLine(item.prompt) : undefined), kind, updated: at, nickname: typeof a.agent_nickname === "string" ? a.agent_nickname : prev?.nickname, model: prev?.model, effort: prev?.effort });
        }
      }
    }
  } else if (r.type === "response_item") {
    if (p.type === "message" && p.role === "assistant" && p.phase === "final_answer" && Array.isArray(p.content)) {
      const finalText = p.content.filter((c: any) => c?.type === "output_text" && typeof c.text === "string").map((c: any) => c.text).join("\n");
      s.closingQuestion = closingQuestion(finalText);
      s.cardMarker = cardCompletionMarker(finalText);
      s.detailEndState = detailOnlyEndState(finalText);
    }
    if ((p.type === "custom_tool_call" || p.type === "function_call") && typeof p.call_id === "string") {
      const input = typeof p.input === "string" ? p.input : typeof p.arguments === "string" ? p.arguments : "";
      s.steps++; s.doing = firstLine(`${p.name ?? "tool"} ${input}`);
      s.pending.set(p.call_id, p.name === "apply_patch" || p.name === "request_user_input" || p.name === "request_option_picker" || p.name === "ask_user_question" || input.includes("require_escalated"));
    } else if (p.type === "custom_tool_call_output" || p.type === "function_call_output") s.pending.delete(p.call_id);
  }
}
export function readRollout(file: string): Rollout | undefined { return rolloutOnce(file); }
const rolloutOnce = perPass(readRolloutNow);
function readRolloutNow(file: string): Rollout | undefined {
  let c = lruGet(rollouts, file), fd: number | undefined;
  try {
    const seen = fs.statSync(file, { bigint: true });
    if (c && c.offset === Number(seen.size) && c.modified === seen.mtimeNs && c.changed === seen.ctimeNs && c.identity === rolloutIdentity(seen)) return c.state;
    fd = fs.openSync(file, "r");
    const st = fs.fstatSync(fd, { bigint: true }), identity = rolloutIdentity(st), size = Number(st.size);
    if (c && (c.identity !== identity || size <= c.offset)) c = undefined;
    if (c && c.offset > c.end.length && !readRolloutRange(fd, 0, c.head.length).equals(c.head)) c = undefined;
    let position = c ? c.offset - c.end.length : 0, firstChunk: Buffer | undefined;
    if (c && c.end.length > 0) {
      const buf = readRolloutRange(fd, position, Math.min(ROLLOUT_SLICE, size - position));
      if (!buf.subarray(0, c.end.length).equals(c.end)) { c = undefined; position = 0; } else firstChunk = buf;
    }
    if (!c) {
      c = { identity, offset: 0, modified: st.mtimeNs, changed: st.ctimeNs, head: Buffer.alloc(0), end: Buffer.alloc(0), fragments: [], fragmentBytes: 0, skipping: false, state: emptyRollout(file) };
      lruSet(rollouts, file, c, ROLLOUT_CACHE_LIMIT);
    }
    const consume = (bytes: Buffer) => {
      if (!bytes.length) return;
      if (c!.head.length < ROLLOUT_SAMPLE) {
        const need = Math.min(ROLLOUT_SAMPLE - c!.head.length, bytes.length), next = Buffer.alloc(c!.head.length + need);
        if (c!.head.length) c!.head.copy(next, 0);
        bytes.copy(next, c!.head.length, 0, need);
        c!.head = next;
      }
      applyRolloutBytes(c!, bytes);
      if (bytes.length >= ROLLOUT_SAMPLE) c!.end = Buffer.from(bytes.subarray(-ROLLOUT_SAMPLE));
      else {
        const keep = Math.min(c!.end.length, ROLLOUT_SAMPLE - bytes.length), next = Buffer.alloc(keep + bytes.length);
        if (keep) c!.end.copy(next, 0, c!.end.length - keep);
        bytes.copy(next, keep); c!.end = next;
      }
      c!.offset += bytes.length;
    };
    if (firstChunk) { position += firstChunk.length; consume(firstChunk.subarray(c.end.length)); }
    if (position < size) {
      const sliceBuf = Buffer.alloc(Math.min(ROLLOUT_SLICE, size - position));
      while (position < size) {
        const count = fs.readSync(fd, sliceBuf, 0, Math.min(sliceBuf.length, size - position), position);
        if (!count) break;
        position += count;
        consume(sliceBuf.subarray(0, count));
      }
    }
    c.modified = st.mtimeNs; c.changed = st.ctimeNs;
    return c.state;
  } catch (e) {
    rollouts.delete(file);
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") for (const [thread, entry] of located) if (entry.file === file) located.delete(thread);
    return undefined;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

export async function pruneCodexHelpers(repo: string, folder: string, thread: string, codexHome?: string): Promise<void> {
  const file = rolloutFor(thread), home = codexHome || (file ? homeOfRollout(file) : CODEX_DIR);
  let size = "-1", mtime = "-1";
  if (file) {
    const before = fs.statSync(file, { bigint: true, throwIfNoEntry: false }), r = readRollout(file);
    if (before && r?.thread === thread && r.turn === "review" && r.cwd && fs.existsSync(fromCodexPath(r.cwd))
      && !path.relative(fs.realpathSync.native(folder), fs.realpathSync.native(fromCodexPath(r.cwd)))) {
      size = String(before.size);
      mtime = String(before.mtimeNs / 1000000n);
    }
  }
  const script = path.join(__dirname, "..", "tools", "prune-codex-helpers.py");
  const args = ["-I", ...[script, repo, folder, home].map(toCodexPath), thread, file ? toCodexPath(file) : "", size, mtime];
  const executable = wsl ? "wsl.exe" : process.platform === "win32" ? "python.exe" : "python3";
  if (wsl) args.unshift("-d", wsl.distro, "--exec", "python3");
  await new Promise<void>((resolve, reject) => {
    execFile(programPath(executable), args, { cwd: os.homedir(), windowsHide: true, timeout: 45_000 }, (e, _out, stderr) => {
      if (!e) return resolve();
      const why = stderr.includes("No module named 'psutil'") ? "Python needs psutil to inspect the helpers."
        : stderr.trim().split(/\r?\n/).pop() || "The helper inspector could not run.";
      reject(new Error(`Codex helper cleanup could not finish. ${why}`));
    });
  });
}

export const rolloutStatus = (r: Rollout): Status | undefined =>
  r.turn === "running" ? ([...r.pending.values()].some(Boolean) ? "needs-input" : "running") : r.turn;

const dayFolders = perPass((): string[] => {
  const list = (dir: string) => tryOr(() => fs.readdirSync(dir).filter((n) => /^\d+$/.test(n)).sort().reverse(), []);
  return sessionRoots().flatMap((root) => list(root).flatMap((y) => list(path.join(root, y)).flatMap((m) => list(path.join(root, y, m)).map((d) => path.join(root, y, m, d)))));
});
const sessionRoots = () => [SESSIONS, ...codexHomes().map((home) => path.join(home, "sessions"))];
const rolloutFiles = perPass((day: string) => tryOr(() => fs.readdirSync(day).filter((n) => n.startsWith("rollout-") && n.endsWith(".jsonl")), []));

const located = new Map<string, { file?: string; at: number }>();
export function rolloutFor(thread: string): string | undefined {
  const hit = lruGet(located, thread);
  if (hit && (hit.file || Date.now() - hit.at < 10_000)) return hit.file;
  let file: string | undefined;
  for (const day of dayFolders("")) {
    const name = rolloutFiles(day).find((n) => n.endsWith(`-${thread}.jsonl`));
    if (name) { file = path.join(day, name); break; }
  }
  lruSet(located, thread, { file, at: Date.now() }, LOCATED_CACHE_LIMIT);
  return file;
}

export function archivedRolloutFor(thread: string): string | undefined {
  for (const home of new Set([CODEX_DIR, ...codexHomes()])) {
    const dir = path.join(home, "archived_sessions");
    const name = tryOr(() => fs.readdirSync(dir).find((n) => n.startsWith("rollout-") && n.endsWith(`-${thread}.jsonl`)), undefined);
    if (name) return path.join(dir, name);
  }
  return undefined;
}

const META_CACHE_LIMIT = 256;
const rolloutMetaCache = new Map<string, { identity: string; payload: any }>();

function firstRolloutMeta(file: string) {
  let fd: number | undefined;
  try {
    const st = fs.statSync(file, { bigint: true }), hit = lruGet(rolloutMetaCache, file);
    if (hit && hit.identity === rolloutIdentity(st)) return hit.payload;
    fd = fs.openSync(file, "r");
    const fst = fs.fstatSync(fd, { bigint: true }), readLen = Math.min(Number(fst.size), 1 << 18);
    if (!readLen) return undefined;
    const buf = Buffer.alloc(readLen), length = fs.readSync(fd, buf, 0, readLen, 0), newline = buf.subarray(0, length).indexOf(10);
    const payload = tryOr(() => { const rec = JSON.parse(buf.toString("utf8", 0, newline < 0 ? length : newline)); return rec?.type === "session_meta" ? rec.payload : undefined; }, undefined);
    if (newline >= 0) lruSet(rolloutMetaCache, file, { identity: rolloutIdentity(fst), payload }, META_CACHE_LIMIT);
    return payload;
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") rolloutMetaCache.delete(file);
    throw e;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}
export function codexHarness(thread: string): { version?: string; entrypoint?: string; unknown?: string } {
  const file = rolloutFor(thread);
  if (!file) return { unknown: `codex: no rollout file for thread ${thread} in ${SESSIONS} (archived threads are compressed in archived_sessions, which is not read)` };
  let p: any;
  try { p = firstRolloutMeta(file); } catch (e) { return { unknown: `codex: rollout unreadable: ${errMsg(e)}` }; }
  if (typeof p?.cli_version !== "string") return { unknown: `codex: the rollout's first record has no session_meta cli_version (${file})` };
  return { version: p.cli_version, entrypoint: typeof p.originator === "string" ? p.originator : typeof p.source === "string" ? p.source : undefined };
}
const savedUsageAt = new Map<string, number>(), homeOfRollout = (file: string) => codexHomes().find((home) => inside(path.join(home, "sessions"), file)) ?? CODEX_DIR;
export function saveRolloutUsage(file: string | undefined) {
  const r = file ? readRollout(file) : undefined;
  if (!file || !r?.rateLimits || !r.at) return;
  const home = homeOfRollout(file);
  if (r.at <= (savedUsageAt.get(home) ?? 0)) return;
  if ((readUsage(home)?.at ?? 0) >= r.at) { savedUsageAt.set(home, r.at); return; }
  try { fs.mkdirSync(USAGE_DIR, { recursive: true }); writeFileAtomic(path.join(USAGE_DIR, `${usageKey(home)}.json`), JSON.stringify(parseCodexUsage(r.rateLimits, r.at))); savedUsageAt.set(home, r.at); } catch { /* Refresh */ }
}
const CHILD_ROLLOUT_TAIL_THRESHOLD = 2 * 1024 * 1024;
const CHILD_ROLLOUT_TAIL_BYTES = 256 * 1024;
const childRolloutSummaries = new Map<string, { key: string; state: Rollout; stepsKnown: boolean }>();

function readChildRollout(file: string): { state: Rollout; stepsKnown: boolean } | undefined {
  if (rollouts.has(file)) {
    const r = readRollout(file);
    return r ? { state: r, stepsKnown: true } : undefined;
  }
  const st = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
  if (!st) { childRolloutSummaries.delete(file); return undefined; }
  const size = Number(st.size);
  if (size <= CHILD_ROLLOUT_TAIL_THRESHOLD) {
    const r = readRollout(file);
    return r ? { state: r, stepsKnown: true } : undefined;
  }
  const key = `${rolloutIdentity(st)}:${size}:${st.mtimeNs}:${st.ctimeNs}`;
  const hit = lruGet(childRolloutSummaries, file);
  if (hit?.key === key) return { state: hit.state, stepsKnown: hit.stepsKnown };
  const state = emptyRollout(file);
  const meta = tryOr(() => firstRolloutMeta(file), undefined);
  if (meta) apply(state, { type: "session_meta", payload: meta });
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const len = Math.min(size, CHILD_ROLLOUT_TAIL_BYTES), start = size - len;
    const raw = readRolloutRange(fd, start, len);
    const nl = start > 0 ? raw.indexOf(10) : -1;
    const tail = start > 0 ? (nl >= 0 ? raw.subarray(nl + 1) : Buffer.alloc(0)) : raw;
    const entry: RolloutEntry = { identity: rolloutIdentity(st), offset: 0, modified: st.mtimeNs, changed: st.ctimeNs, head: Buffer.alloc(0), end: Buffer.alloc(0), fragments: [], fragmentBytes: 0, skipping: false, state };
    applyRolloutBytes(entry, tail);
    if (entry.fragments.length) processRolloutRecord(state, Buffer.concat(entry.fragments));
  } catch { return undefined; } finally { if (fd !== undefined) fs.closeSync(fd); }
  lruSet(childRolloutSummaries, file, { key, state, stepsKnown: false }, ROLLOUT_CACHE_LIMIT);
  return { state, stepsKnown: false };
}

export function codexSubagents(file: string): Subagent[] {
  const r = readRollout(file);
  if (!r) return [];
  return [...r.agents].map(([id, a]) => {
    const childFile = rolloutFor(id), read = childFile ? readChildRollout(childFile) : undefined, child = read?.state;
    const updated = Math.max(a.updated, childFile ? tryOr(() => fs.statSync(childFile).mtimeMs, 0) : 0);
    const endedByKind = a.kind === "completed" || a.kind === "failed" || a.kind === "errored" || a.kind === "cancelled" || a.kind === "interrupted";
    return {
      id, type: child?.nickname || a.nickname || child?.role || "agent", description: a.path ?? child?.agentPath ?? "",
      done: child?.turn === "running" ? false : endedByKind || !!child?.done || child?.turn === "review",
      steps: child?.steps ?? 0, ...(read && !read.stepsKnown ? { known: false } : {}),
      doing: child?.doing ?? (a.kind === "started" ? "starting" : a.kind), updated,
      ...(child?.model || a.model ? { model: child?.model ?? a.model } : {}),
      ...(a.effort ? { effort: a.effort } : {}),
      lifecycle: "transcript" as const,
    };
  });
}
export interface CodexProcess { pid: number; cwd: string; startTicks?: string; rollouts?: string[] }
const readText = (file: string) => tryOr(() => fs.readFileSync(file, "utf8"), "");
const startTicks = (dir: string, pid = path.basename(dir)) => {
  const stat = readText(path.join(dir, "stat"));
  if (!stat.startsWith(pid + " (codex) ")) return undefined;
  const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  return /^\d+$/.test(ticks ?? "") ? ticks : undefined;
};
function writableRollouts(dir: string): Map<string, string> {
  const files = new Map<string, string>(), fds = path.join(dir, "fd");
  for (const fd of fs.readdirSync(fds)) {
    let file: string;
    try { file = fs.readlinkSync(path.join(fds, fd)); } catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") continue; throw err; }
    if (!path.isAbsolute(file) || !sessionRoots().some((root) => inside(root, file)) || !/^rollout-.*\.jsonl$/.test(path.basename(file))) continue;
    const info = readText(path.join(dir, "fdinfo", fd)), flags = /^flags:\s*([0-7]+)$/m.exec(info);
    if (!flags) throw new Error("Unreadable rollout descriptor");
    const mode = parseInt(flags[1], 8) & 3;
    if (mode !== fs.constants.O_WRONLY && mode !== fs.constants.O_RDWR) continue;
    const st = fs.statSync(file, { bigint: true });
    if (!st.isFile() || st.ino.toString() !== /^ino:\s*(\d+)$/m.exec(info)?.[1] || fs.readlinkSync(path.join(fds, fd)) !== file) throw new Error("Rollout descriptor changed");
    files.set(file, fd);
  }
  return files;
}
export function codexProcesses(repo?: string, procDir = "/proc", exactCwd = false): CodexProcess[] {
  if (process.platform !== "linux") return [];
  const out: CodexProcess[] = [];
  for (const pid of tryOr(() => fs.readdirSync(procDir).filter((n) => /^[1-9]\d*$/.test(n)), [])) {
    const dir = path.join(procDir, pid);
    if (readText(path.join(dir, "comm")).trim() !== "codex") continue;
    const ticks = startTicks(dir), args = readText(path.join(dir, "cmdline")).split("\0");
    if (!args[0] || args.includes("app-server") || args[1] === "exec" || args[1] === "review") continue;
    let cwd: string;
    try { cwd = fs.readlinkSync(path.join(dir, "cwd")); } catch { continue; }
    if (repo && (exactCwd ? path.relative(repo, cwd) !== "" : !inRepo(repo, cwd))) continue;
    out.push({ pid: Number(pid), cwd, startTicks: ticks === startTicks(dir) ? ticks : undefined, rollouts: ticks ? tryOr(() => [...writableRollouts(dir).keys()], undefined) : undefined });
  }
  return out;
}
export function liveCodexSessions(repo: string, account?: string, processes = codexProcesses(repo), unresolved?: Set<string>): LiveSession[] {
  const local = processes.filter((p) => inRepo(repo, p.cwd)), claims = new Map<string, number>();
  const incomplete = new Set(local.filter((p) => !p.startTicks || !p.rollouts).map((p) => path.resolve(p.cwd)));
  for (const p of local) for (const f of p.rollouts ?? []) claims.set(path.basename(f, ".jsonl").slice(-36), (claims.get(path.basename(f, ".jsonl").slice(-36)) ?? 0) + 1);
  const out: LiveSession[] = [];
  for (const p of local) {
    const file = p.rollouts?.length === 1 ? p.rollouts[0] : undefined;
    let r: Rollout | undefined;
    try {
      if (file && !incomplete.has(path.resolve(p.cwd))) {
        const meta = firstRolloutMeta(file);
        if (meta?.source === "cli" && typeof meta.cwd === "string" && path.isAbsolute(meta.cwd) && path.relative(p.cwd, meta.cwd) === ""
          && meta.id === path.basename(file, ".jsonl").slice(-36) && claims.get(meta.id) === 1) r = readRollout(file);
      }
    } catch { /* rollout disappeared */ }
    if (!r) { unresolved?.add(p.cwd); continue; }
    const home = homeOfRollout(file!);
    const hs = home === CODEX_DIR ? undefined : codexHomeStatus(home);
    const homeAccount = home === CODEX_DIR ? account
      : (codexAccounts().find((a) => a.configDir === home)?.name ?? (hs?.loggedIn ? codexAccountName(hs.email, home) : undefined));
    out.push({ pid: p.pid, processStart: p.startTicks, sessionId: r.thread, cwd: p.cwd, configDir: home, account: homeAccount, provider: "codex", cardStatus: rolloutStatus(r) ?? "review", transcript: file });
  }
  return out.sort((a, b) => a.pid - b.pid);
}

const signalCodexWriter = `
import os, signal, sys
numeric, ticks, cwd, rollout, writer = sys.argv[1:]
proc = "/proc/self/fd/3"
with open(proc + "/stat") as f:
    stat = f.read()
with open(proc + "/fdinfo/" + writer) as f:
    flags = next(int(line.split()[1], 8) for line in f if line.startswith("flags:"))
if not (os.path.samefile(proc, numeric) and stat.startswith(os.path.basename(numeric) + " (codex) ")
        and stat.rsplit(") ", 1)[1].split()[19] == ticks and os.readlink(proc + "/cwd") == cwd
        and (flags & os.O_ACCMODE) in (os.O_WRONLY, os.O_RDWR) and os.path.samefile(proc + "/fd/" + writer, rollout)):
    sys.exit(1)
signal.pidfd_send_signal(3, signal.SIGTERM)
`;

export function stopCodexWriter(live: LiveSession, procDir = "/proc"): boolean {
  if (process.platform !== "linux" || live.provider !== "codex" || !live.processStart || !live.transcript
    || !Number.isSafeInteger(live.pid) || live.pid <= 0 || live.pid === process.pid) return false;
  let fd: number | undefined;
  try {
    const numeric = path.join(procDir, String(live.pid));
    fd = fs.openSync(numeric, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
    const pinned = `/proc/self/fd/${fd}`;
    for (const peer of codexProcesses(live.cwd, procDir, true)) {
      if (peer.pid !== live.pid && (!peer.startTicks || !peer.rollouts || peer.rollouts.some((file) => path.basename(file, ".jsonl").slice(-36) === live.sessionId))) return false;
    }
    const meta = firstRolloutMeta(live.transcript);
    if (meta?.id !== live.sessionId || meta.source !== "cli" || typeof meta.cwd !== "string" || path.relative(live.cwd, meta.cwd) !== "") return false;
    const writers = writableRollouts(pinned), writer = writers.get(live.transcript);
    if (writers.size !== 1 || !writer || startTicks(pinned, String(live.pid)) !== live.processStart) return false;
    return spawnSync("/usr/bin/python3", ["-I", "-S", "-c", signalCodexWriter, numeric, live.processStart, live.cwd, live.transcript, writer],
      { stdio: ["ignore", "ignore", "ignore", fd], timeout: 2000 }).status === 0;
  } catch { return false; } finally { if (fd !== undefined) fs.closeSync(fd); }
}
