// Claude accounts: ~/.claude or ~/.claude-accounts/*. Codex accounts: ~/.codex or ~/.codex-accounts/*.
import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFile } from "child_process";
import { randomUUID } from "crypto";
import { promisify } from "util";
import { ACCOUNTS_ROOT, sameFolder, Usage, accountFolders, accountKey, moveAccount, orderAccounts, accountStatuses, authStatus, claudeAccountEnv, discoverAccounts, forgetAuthStatus, freshAuthStatus, legacyUsageKey, meantFor, perPass, readUsage, USAGE_DIR, usageKey, writeFileAtomic } from "./sessions";
import { queryUsage } from "./usage";
import { accountBurnEtas, readHistory, recordUsage } from "./usage-history";
import { acpBinary, acpProgram, discoverAntigravityModels, queryAntigravityUsage, queryGrokWeeklyQuota, type GrokWeeklyQuota } from "./acp";
import { acceptClaudeModelsFromInit, claudeModelsFresh, discoverClaudeModels } from "./claude-models";
import { claudeListedModels } from "./models";
import { CODEX_DIR, codexAccountsRoot, codexCommand, codexHomes, codexHomeStatus, codexStatus, codexUsage, codexWsl, discoverCodex, discoverCodexHome, forgetCodexHome } from "./codex";
import { claudeBinary, claudeCommand } from "./worker";
import { AGY_DIR, antigravitySignIn, grokSignIn } from "./providerUsage";
import { clearLimitsForLogin, formatAccountRefusal, formatQuickPickLimit, limitOf, type LimitAccount, type LimitInfo, type LimitProvider } from "./limits";
import { errMsg, tryOr } from "./util";

const usageCache = new Map<string, { stamp: string; usage?: Usage; recordedAt?: number }>();
const execFileAsync = promisify(execFile);
const infoMsg = (m: string, ...b: string[]) => vscode.window.showInformationMessage(m, ...b), warnMsg = (m: string, ...a: any[]) => vscode.window.showWarningMessage(m, ...a);

function saveUsageRecord(key: string, usage: Usage, cacheKey?: string) {
  fs.mkdirSync(USAGE_DIR, { recursive: true });
  writeFileAtomic(path.join(USAGE_DIR, `${key}.json`), JSON.stringify(usage));
  recordUsage(key, usage, USAGE_DIR);
  if (cacheKey !== undefined) usageCache.delete(cacheKey);
}

function clearAccountQuota(provider: LimitProvider, configDir: string, logins: readonly (string | undefined)[] = []) {
  const key = usageKey(configDir, provider === "claude" ? undefined : provider);
  tryOr(() => fs.rmSync(path.join(USAGE_DIR, `${key}.json`), { force: true }), undefined);
  if (provider === "codex") {
    const rawKey = usageKey(configDir);
    if (rawKey !== key) tryOr(() => fs.rmSync(path.join(USAGE_DIR, `${rawKey}.json`), { force: true }), undefined);
  }
  const legacy = typeof legacyUsageKey === "function" ? legacyUsageKey(configDir) : undefined;
  if (legacy && legacy !== key && accountFolders().filter((d) => legacyUsageKey(d) === legacy).length <= (provider === "claude" ? 1 : 0)) {
    tryOr(() => fs.rmSync(path.join(USAGE_DIR, `${legacy}.json`), { force: true }), undefined);
  }
  usageCache.delete(provider ? `${provider}:${configDir}` : configDir); usageCache.delete(configDir);
  for (const login of logins) if (login?.trim()) tryOr(() => clearLimitsForLogin(provider, login), undefined);
}

const usageRow = (configDir: string, provider?: string) => {
  const key = usageKey(configDir, provider), cacheKey = provider ? `${provider}:${configDir}` : configDir;
  const stamp = tryOr(() => { const s = fs.statSync(path.join(USAGE_DIR, `${key}.json`)); return `${s.ino}:${s.mtimeMs}:${s.size}`; }, undefined);
  const hit = usageCache.get(cacheKey);
  if (stamp !== undefined && hit?.stamp === stamp) return hit.usage;
  const usage = readUsage(configDir, USAGE_DIR, key, provider ? undefined : { knownDirs: accountFolders() });
  if (usage && hit?.recordedAt !== usage.at) recordUsage(key, usage, USAGE_DIR);
  if (stamp !== undefined) usageCache.set(cacheKey, { stamp, usage, recordedAt: usage?.at ?? hit?.recordedAt }); else usageCache.delete(cacheKey);
  return usage;
};

const loginWaiters = new Set<() => void>();
function waitForTerminalExit(term: vscode.Terminal, timeoutMs = 10 * 60_000): Promise<vscode.TerminalExitStatus | undefined> {
  if (term.exitStatus) return Promise.resolve(term.exitStatus);
  return new Promise((resolve) => {
    let settled = false, sub: vscode.Disposable | undefined, poll: NodeJS.Timeout | undefined;
    const cancel = () => finish(term.exitStatus), timer = setTimeout(cancel, timeoutMs);
    timer.unref?.(); loginWaiters.add(cancel);
    const finish = (status: vscode.TerminalExitStatus | undefined) => {
      if (settled) return;
      settled = true; loginWaiters.delete(cancel); clearTimeout(timer); clearInterval(poll);
      tryOr(() => sub?.dispose(), undefined); resolve(status);
    };
    if (typeof vscode.window.onDidCloseTerminal === "function") {
      sub = vscode.window.onDidCloseTerminal((closed) => { if (closed === term) finish(term.exitStatus); });
      if (term.exitStatus) finish(term.exitStatus);
    } else { poll = setInterval(() => { if (term.exitStatus) finish(term.exitStatus); }, 50); poll.unref?.(); }
  });
}

const READINGS_COMPACT_BYTES = 1 << 20, READINGS_KEEP_LINES = 2000, READINGS_TARGET_BYTES = 512 * 1024;
function appendBoundedReading(file: string, line: string) {
  fs.appendFileSync(file, line);
  tryOr(() => {
    if (fs.statSync(file).size <= READINGS_COMPACT_BYTES) return;
    const kept = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-READINGS_KEEP_LINES);
    let totalBytes = kept.reduce((n, l) => n + Buffer.byteLength(l, "utf8") + 1, 0), start = 0;
    if (totalBytes >= READINGS_COMPACT_BYTES - 8 * 1024) while (start < kept.length - 1 && totalBytes > READINGS_TARGET_BYTES) totalBytes -= Buffer.byteLength(kept[start++], "utf8") + 1;
    writeFileAtomic(file, kept.slice(start).join("\n") + "\n");
  }, undefined);
}

let changed = new vscode.EventEmitter<void>(), changedDisposed = false;
export const onAccountsChanged: vscode.Event<void> = (listener, thisArgs, disposables) => changed.event(listener, thisArgs, disposables);
let state: vscode.Memento | undefined, initTimer: ReturnType<typeof setTimeout> | undefined;
export function initAccounts(globalState: vscode.Memento) {
  if (changedDisposed) { changed = new vscode.EventEmitter<void>(); changedDisposed = false; }
  state = globalState; clearTimeout(initTimer);
  initTimer = setTimeout(() => { initTimer = undefined; void rescan(); }, 500); initTimer.unref?.();
}

let rescanInFlight: Promise<void> | undefined;
let rescanQueued: { refreshUsage: boolean; oneAtATime: boolean; promise: Promise<void>; resolve: () => void; reject: (e: unknown) => void } | undefined;
const saveCodexUsage = (usage: Usage, home = CODEX_DIR) => { saveUsageRecord(usageKey(home), usage, home); usageErrors.delete(home); };
const extraCodexHomes = (): string[] => (typeof codexHomes === "function" ? codexHomes() : []);
const codexStatusOf = (home: string) => (home === CODEX_DIR ? codexStatus() : typeof codexHomeStatus === "function" ? codexHomeStatus(home) : undefined);
const knownCodex = (dir: unknown): string => { if (dir === CODEX_DIR || (typeof dir === "string" && extraCodexHomes().includes(dir))) return dir; throw new Error("Unknown Codex account folder."); };
const staleUsage = (u: Usage | undefined) => !((u?.at ?? 0) > Date.now() - 15 * 60_000);

async function scanCodexHomes(refreshUsage: boolean): Promise<void> {
  await Promise.all(extraCodexHomes().map(async (home) => {
    const prevStatus = codexStatusOf(home), prev = prevStatus?.email, found = await discoverCodexHome(home, refreshUsage || staleUsage(readUsage(home)));
    const next = codexStatusOf(home), switched = !!prevStatus?.loggedIn && (!next?.loggedIn || next.email !== prev);
    if (switched) clearAccountQuota("codex", home, [usageKey(home, "codex"), prev]);
    if (found?.usage) saveCodexUsage(found.usage, home);
    else if (switched && next?.loggedIn) void refreshAccountUsage(home);
    else if (found?.usageError) usageErrors.set(home, found.usageError);
  }));
}

async function doRescan(refreshUsage: boolean, oneAtATime: boolean) {
  const prevCodexEmail = codexStatus()?.email, wantCodexUsage = refreshUsage || staleUsage(readUsage(CODEX_DIR));
  const agyEnabled = !!state?.get<boolean>("antigravityAccount", false);
  const [, codexCombined] = await Promise.all([
    discoverAccounts(oneAtATime, expected(), claudeBinary()), discoverCodex({ withUsage: wantCodexUsage }), scanCodexHomes(refreshUsage),
    ...(agyEnabled ? [discoverAntigravityModels()] : []),
  ]);
  const nextCodex = codexStatus(), codexSwitched = !!prevCodexEmail && (!nextCodex?.loggedIn || nextCodex.email !== prevCodexEmail);
  if (codexSwitched) clearAccountQuota("codex", CODEX_DIR, ["codex", prevCodexEmail]);
  const codexUsageHandled = !!(codexCombined && (codexCombined.usage || codexCombined.usageError));
  if (codexCombined?.usage) saveCodexUsage(codexCombined.usage);
  else if (codexCombined?.usageError) usageErrors.set(CODEX_DIR, codexCombined.usageError);

  const unbound = accountStatuses().filter((s) => s.configDir && !sameFolder(s.configDir, "") && s.loggedIn && s.email && !meantFor(s.configDir, expected()));
  if (state && unbound.length) await state.update("expectedEmails", { ...expected(), ...Object.fromEntries(unbound.map((s) => [s.configDir, s.email!])) });
  const currentGrok = grokFolders(); pruneGrokCaches(currentGrok); changed.fire();

  const codex = !codexUsageHandled && nextCodex?.loggedIn && (wantCodexUsage || codexSwitched);
  const wantAgy = agyEnabled && (refreshUsage || staleUsage(readUsage(AGY_DIR, USAGE_DIR, usageKey(AGY_DIR, "antigravity"))));
  const dirs = [
    ...(refreshUsage ? accountStatuses().filter((s) => s.loggedIn).map((s) => s.configDir) : []),
    ...(codex ? [CODEX_DIR] : []), ...(wantAgy ? [AGY_DIR] : []),
    ...currentGrok.filter((d) => { const q = grokQuotaState(d); return !!q && (refreshUsage || Date.now() - q.attemptedAt >= 15 * 60_000); }),
  ];
  if (oneAtATime) for (const dir of dirs) await refreshAccountUsage(dir); else await Promise.all(dirs.map(refreshAccountUsage));
  if (!(typeof claudeModelsFresh === "function" && claudeModelsFresh())) {
    const before = JSON.stringify(claudeListedModels());
    void discoverClaudeModels(claudeModelFolders(), state).then((next) => {
      if (JSON.stringify(next) !== before) changed.fire();
    }, () => undefined);
  }
}

async function runRescanLoop(refresh: boolean, serial: boolean): Promise<void> {
  try { await doRescan(refresh, serial); } finally {
    const next = rescanQueued;
    if (next) { rescanQueued = undefined; rescanInFlight = runRescanLoop(next.refreshUsage, next.oneAtATime).then(next.resolve, next.reject); } else rescanInFlight = undefined;
  }
}

export function rescan(refreshUsage = false, oneAtATime = false): Promise<void> {
  if (rescanInFlight) {
    if (rescanQueued) { rescanQueued.refreshUsage ||= refreshUsage; rescanQueued.oneAtATime &&= oneAtATime; return rescanQueued.promise; }
    let resolve!: () => void, reject!: (e: unknown) => void;
    const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
    rescanQueued = { refreshUsage, oneAtATime, promise, resolve, reject };
    return promise;
  }
  const current = runRescanLoop(refreshUsage, oneAtATime);
  rescanInFlight = current.then(() => undefined, () => undefined);
  return current;
}

const usageRequests = new Map<string, { controller: AbortController; promise: Promise<void> }>(), usageErrors = new Map<string, string>();
export function refreshAccountUsage(dir: unknown): Promise<void> {
  if (dir === AGY_DIR) {
    return requestUsage(AGY_DIR, async (signal) => {
      const usage = await queryAntigravityUsage(signal);
      if (!signal.aborted && usage) saveUsageRecord(usageKey(AGY_DIR, "antigravity"), usage, `antigravity:${AGY_DIR}`);
    });
  }
  if (typeof dir === "string" && grokFolders().includes(dir)) {
    const quota = grokQuotaState(dir);
    if (!quota) return Promise.resolve();
    return requestUsage(dir, async (signal) => {
      quota.attemptedAt = Date.now();
      const r = await queryGrokWeeklyQuota(dir, signal);
      if (!signal.aborted && grokQuotaState(dir) === quota) {
        quota.reading = r;
        if (r && typeof r.percentUsed === "number" && Number.isFinite(r.percentUsed)) {
          const resets = r.resetsAt ? Date.parse(r.resetsAt) : NaN, at = Date.parse(r.readAt);
          tryOr(() => saveUsageRecord(usageKey(dir, "grok"), { week: r.percentUsed, ...(Number.isFinite(resets) ? { weekResets: Math.floor(resets / 1000) } : {}), at: Number.isFinite(at) ? at : Date.now(), source: "query" }), undefined);
        }
      }
    });
  }
  const codex = dir === CODEX_DIR || (typeof dir === "string" && extraCodexHomes().includes(dir)), configDir = codex ? (dir as string) : known(dir);
  return requestUsage(configDir, async (signal) => {
    const usage = await (codex
      ? (configDir === CODEX_DIR ? codexUsage(signal) : codexUsage(signal, configDir))
      : queryUsage(configDir, signal, claudeBinary(), (m) => { if (typeof acceptClaudeModelsFromInit === "function" && acceptClaudeModelsFromInit(m, state)) changed.fire(); }));
    if (signal.aborted) return;
    saveUsageRecord(usageKey(configDir), usage, configDir);
    if (!codex) appendBoundedReading(path.join(USAGE_DIR, `${usageKey(configDir)}.readings.jsonl`), JSON.stringify({ ...usage, fiveHour: usage.fiveHour ?? null, fiveHourResets: usage.fiveHourResets ?? null }) + "\n");
  });
}

function requestUsage(configDir: string, read: (signal: AbortSignal) => Promise<void>): Promise<void> {
  const pending = usageRequests.get(configDir);
  if (pending) return pending.promise;
  const controller = new AbortController(); usageErrors.delete(configDir);
  const promise = read(controller.signal).catch((error) => {
    if (!controller.signal.aborted) usageErrors.set(configDir, error instanceof Error ? error.message : "Usage refresh failed. Try Refresh again.");
  }).finally(() => { if (usageRequests.get(configDir)?.controller === controller) usageRequests.delete(configDir); changed.fire(); });
  usageRequests.set(configDir, { controller, promise }); changed.fire();
  return promise;
}

function cancelUsage(configDir: string) { usageRequests.get(configDir)?.controller.abort(); usageRequests.delete(configDir); usageErrors.delete(configDir); }

export function disposeAccounts() {
  clearTimeout(initTimer); initTimer = undefined;
  if (rescanQueued) { rescanQueued.resolve(); rescanQueued = undefined; }
  rescanInFlight = undefined;
  for (const dir of [...usageRequests.keys()]) cancelUsage(dir);
  for (const cancel of [...loginWaiters]) cancel();
  loginWaiters.clear();
  for (const timer of providerTimers.values()) clearTimeout(timer);
  providerTimers.clear(); providerCache.clear(); grokQuotas.clear(); usageErrors.clear(); usageCache.clear();
  if (typeof changed.dispose === "function") changed.dispose();
  changedDisposed = true;
}

const expected = (): Record<string, string> => Object.fromEntries(
  Object.entries(state?.get<Record<string, string>>("expectedEmails", {}) ?? {}).filter(([d]) => d !== "" && !sameFolder(d, "")).map(([d, e]) => [d, e.toLowerCase()]),
);
const normal = (email: string | undefined) => email?.trim().toLowerCase();
const label = (configDir: string) => (configDir ? path.basename(configDir) : "main (~/.claude)");

export interface AccountRow {
  configDir: string; provider?: "codex" | "grok" | "antigravity"; active: boolean; folder: string; loggedIn: boolean;
  email?: string; plan?: string; expected?: string; sameAs?: string; removable?: boolean; seenAt?: number;
  usage?: Usage; weeklyQuota?: GrokWeeklyQuota; usageRefreshing: boolean; usageError?: string; burnEtas?: Record<string, number>;
}

const burnEtasFor = (configDir: string, provider: string | undefined, usage: Usage | undefined): Record<string, number> | undefined =>
  usage ? tryOr(() => { const h = readHistory(usageKey(configDir, provider), USAGE_DIR), e = h.length >= 2 ? accountBurnEtas(h, usage) : {}; return Object.keys(e).length ? e : undefined; }, undefined) : undefined;

export function accountRows(): AccountRow[] {
  const all = accountStatuses(), codex = codexStatus(), currentGrok = grokFolders();
  pruneGrokCaches(currentGrok);
  const activeDir = activeConfigDir(), expectedMap = expected();
  const codexRow = (home: string, folder: string, s: { loggedIn: boolean; email?: string; plan?: string; error?: string } | undefined, removable?: boolean): AccountRow => {
    const u = usageRow(home);
    return { configDir: home, provider: "codex", active: false, folder, ...(removable ? { removable } : {}), loggedIn: !!s?.loggedIn, email: s?.email, plan: s?.plan, usage: u, usageRefreshing: usageRequests.has(home), usageError: usageErrors.get(home) ?? s?.error, burnEtas: burnEtasFor(home, undefined, u) };
  };
  return orderAccounts([
    ...all.map((s) => { // the user's order within each provider (sessions.ts orderAccounts)
      const want = meantFor(s.configDir, expectedMap), twins = all.filter((o) => o !== s && o.loggedIn && s.loggedIn && o.email === s.email).map((o) => label(o.configDir)), u = usageRow(s.configDir);
      return {
        configDir: s.configDir, active: sameFolder(s.configDir, activeDir), folder: label(s.configDir), loggedIn: s.loggedIn, email: s.email, plan: s.plan,
        expected: want && s.loggedIn && want !== s.email ? want : undefined, sameAs: twins.length ? twins.join(", ") : undefined,
        usage: u, usageRefreshing: usageRequests.has(s.configDir), usageError: usageErrors.get(s.configDir), burnEtas: burnEtasFor(s.configDir, undefined, u),
      };
    }),
    ...(codex && !state?.get<boolean>("codexRemoved", false) ? [codexRow(CODEX_DIR, "Codex (~/.codex)", codex)] : []),
    ...(codex ? extraCodexHomes().map((home) => codexRow(home, path.basename(home), codexStatusOf(home), true)) : []),
    ...currentGrok.map((dir): AccountRow => {
      const q = grokQuotaState(dir);
      return {
        configDir: dir, provider: "grok", active: false, folder: dir === GROK_DEFAULT ? "Default (~/.grok)" : path.basename(dir),
        removable: dir !== GROK_DEFAULT, loggedIn: !!q, email: q?.email, weeklyQuota: q?.reading,
        usageRefreshing: usageRequests.has(dir), usageError: usageErrors.get(dir), burnEtas: burnEtasFor(dir, "grok", usageRow(dir, "grok")),
      };
    }),
    ...(state?.get<boolean>("antigravityAccount", false) ? [(() => {
      const { email, at } = providerInfo("antigravity", () => antigravitySignIn()), u = usageRow(AGY_DIR, "antigravity"), out = state?.get<number>("antigravityLoggedOutAt") ?? 0;
      const signedOut = out > 0 && (!at || at <= out);
      return {
        configDir: "", provider: "antigravity" as const, active: false, folder: "Google sign-in",
        loggedIn: !signedOut && (!!email || !!u), email: signedOut ? undefined : email, seenAt: at,
        usage: signedOut ? undefined : u, usageRefreshing: usageRequests.has(AGY_DIR), usageError: usageErrors.get(AGY_DIR),
        burnEtas: signedOut ? undefined : burnEtasFor(AGY_DIR, "antigravity", u),
      };
    })()] : []),
  ]);
}

/** The Accounts section's arrows (the user, 4 December 2026): one place up (-1) or down (1) among the provider's accounts. */
export function moveAccountRow(provider: unknown, configDir: unknown, by: -1 | 1): void {
  const rows = accountRows(), row = rows.find((r) => (r.provider ?? "") === (provider ?? "") && r.configDir === configDir);
  if (!row) throw new Error("Unknown account.");
  if (moveAccount(rows, accountKey(row), by)) changed.fire();
}

type ProviderInfo = { signedIn?: boolean; email?: string; at?: number };
const providerCache = new Map<string, { at: number; info: ProviderInfo }>(), providerTimers = new Map<string, NodeJS.Timeout>();
function providerInfo(key: string, read: () => ProviderInfo): ProviderInfo {
  const hit = providerCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.info;
  if (!providerTimers.has(key)) {
    const timer = setTimeout(() => {
      providerTimers.delete(key);
      let info: ProviderInfo = {};
      try { info = read(); } catch (e) { console.error("Entomatical: provider account info", e); }
      const prev = providerCache.get(key)?.info; providerCache.set(key, { at: Date.now(), info });
      if (JSON.stringify(prev) !== JSON.stringify(info)) changed.fire();
    }, 0);
    timer.unref?.(); providerTimers.set(key, timer);
  }
  return hit?.info ?? {};
}

type EnvEntry = { name: string; value: string };
const ideEnv = (): EnvEntry[] => { const v = vscode.workspace.getConfiguration("claudeCode").get<unknown>("environmentVariables", []); return Array.isArray(v) ? v.filter((e): e is EnvEntry => typeof e?.name === "string" && typeof e?.value === "string") : []; };
export function activeConfigDir(): string {
  const dir = ideEnv().filter((e) => e.name.toUpperCase() === "CLAUDE_CONFIG_DIR" && path.isAbsolute(e.value)).pop()?.value ?? process.env.CLAUDE_CONFIG_DIR ?? "";
  return sameFolder(dir, "") ? "" : dir;
}
export const claudeModelFolders = (): string[] => { const a = activeConfigDir(); return [a, ...accountFolders().filter((d) => !sameFolder(d, a))]; };
const claudeLimitRows = (rows: AccountRow[]): LimitAccount[] => rows.filter((r) => r.loggedIn && !r.expected && !r.provider).map((r) => ({ name: r.email || r.folder, provider: "claude", configDir: r.configDir, email: r.email, usage: r.usage }));

export async function useAccount(dir: unknown): Promise<void> {
  const configDir = known(dir), current = await authStatus(configDir, claudeBinary());
  if (!current.loggedIn) throw new Error("This account is not signed in. Log in, then try again.");
  const want = meantFor(configDir, expected());
  if (want && current.email !== want) throw new Error("This folder is signed in as a different account. Log in again to fix it.");
  if (!configDir && process.env.CLAUDE_CONFIG_DIR && !sameFolder(process.env.CLAUDE_CONFIG_DIR, "")) throw new Error("VS Code inherited another CLAUDE_CONFIG_DIR. Restart VS Code without that variable to select the main account.");
  const target: LimitAccount = { name: current.email || label(configDir), provider: "claude", configDir, email: current.email, usage: usageRow(configDir) };
  const limit = limitOf(target, undefined, { accounts: claudeLimitRows(accountRows()) });
  if (limit) throw new Error(formatAccountRefusal(target.name, limit));
  const config = vscode.workspace.getConfiguration("claudeCode"), raw = config.get<unknown>("environmentVariables", []);
  const env: unknown[] = (Array.isArray(raw) ? raw : []).filter((e) => !(typeof e?.name === "string" && e.name.toUpperCase() === "CLAUDE_CONFIG_DIR"));
  if (configDir) env.push({ name: "CLAUDE_CONFIG_DIR", value: configDir });
  await config.update("environmentVariables", env, vscode.ConfigurationTarget.Global);
  await rescan();
  void infoMsg(`Claude IDE default: ${current.email || label(configDir)}. New chats use this account; existing sessions keep theirs. Reload the window if Claude still shows the previous account.`);
}

export async function pickAccount(): Promise<void> {
  // The picker opens at once from the last check (the user, 4 December 2026: waiting for a new one held it back for seconds); useAccount asks the CLI about the picked folder itself.
  const scan = rescan(); scan.catch(() => undefined);
  let rows = accountRows().filter((r) => r.loggedIn && !r.expected && !r.provider);
  if (!rows.length) { await scan; rows = accountRows().filter((r) => r.loggedIn && !r.expected && !r.provider); }
  if (!rows.length) return addAccount();
  const allAccounts = claudeLimitRows(rows);
  type AccountQuickPickItem = vscode.QuickPickItem & { configDir?: string; accountName?: string; limit?: LimitInfo };
  const available: AccountQuickPickItem[] = [], limitedItems: AccountQuickPickItem[] = [];
  for (const r of rows) {
    const accountName = r.email || r.folder, limit = limitOf({ name: accountName, provider: "claude", configDir: r.configDir, email: r.email, usage: r.usage }, undefined, { accounts: allAccounts });
    const base = { description: [...(limit ? [formatQuickPickLimit(limit)] : []), r.active && "IDE default", r.plan, r.sameAs && r.folder].filter(Boolean).join(" · "), detail: r.usage ? "Usage readings are shown in the Entomatical Accounts section." : "Usage not reported yet.", configDir: r.configDir, accountName };
    if (limit) limitedItems.push({ label: `$(circle-slash) ${accountName}`, ...base, limit }); else available.push({ label: accountName, ...base });
  }
  const pick = await vscode.window.showQuickPick([...available, ...(limitedItems.length ? [{ label: "At a usage limit", kind: vscode.QuickPickItemKind?.Separator ?? -1 }, ...limitedItems] : [])], { title: "Switch Claude account", placeHolder: "Default for new IDE chats and new board tasks (all VS Code windows)" });
  if (!pick || pick.configDir === undefined) return;
  if (pick.limit) return void warnMsg(`Entomatical: ${formatAccountRefusal(pick.accountName || pick.label, pick.limit)}`);
  await useAccount(pick.configDir);
}

const known = (configDir: unknown): string => { if (typeof configDir !== "string" || !accountFolders().includes(configDir)) throw new Error("Unknown account folder."); return configDir; };
function newAccountFolder(dir: unknown): string | undefined {
  if (typeof dir !== "string" || !dir) return undefined;
  const full = path.resolve(dir), name = path.basename(full);
  return path.dirname(full) === path.resolve(ACCOUNTS_ROOT) && /^[\w.@-]+$/.test(name) && !/^\.+$/.test(name) && !fs.existsSync(full) ? full : undefined;
}

// ---- Shared provider lifecycle helpers (login, logout, remove, quota/cache clearing) ----

const clearedEnv = (keys: readonly string[]): Record<string, null> =>
  Object.fromEntries([...new Set([...keys, ...Object.keys(process.env).filter((k) => keys.includes(k.toUpperCase()))])].map((k) => [k, null]));

interface LoginSpec {
  name: string; shellPath: string; shellArgs: string[]; env: Record<string, string | null>; prompt: string;
  watch?: vscode.Disposable; onExit: (exit: vscode.TerminalExitStatus | undefined, term: vscode.Terminal) => Promise<void> | void;
}
async function runLogin(spec: LoginSpec): Promise<void> {
  const term = vscode.window.createTerminal({ name: spec.name, shellPath: spec.shellPath, shellArgs: spec.shellArgs, cwd: os.homedir(), env: spec.env, iconPath: new vscode.ThemeIcon("account") });
  term.show(); void infoMsg(spec.prompt);
  const exit = await waitForTerminalExit(term);
  spec.watch?.dispose(); await spec.onExit(exit, term);
}

const confirmModal = async (message: string, button: "Log out" | "Remove", detail?: string) => (await warnMsg(message, { modal: true, ...(detail ? { detail } : {}) }, button)) === button;
const execLogout = (run: { file: string; args: string[]; env?: NodeJS.ProcessEnv; verbatim?: true }): Promise<void> =>
  execFileAsync(run.file, run.args, { env: run.env, timeout: 30_000, windowsHide: true, ...(run.verbatim ? { windowsVerbatimArguments: true } : {}) }).then(() => undefined);

interface LifecycleTarget {
  logoutMsg: string; logoutDetail?: string; removeMsg?: string; removeDetail?: string;
  loggedIn: boolean; signOutLabel: string; trashDir?: string;
  before?: () => void; signOut: () => Promise<void>; afterLogout: () => Promise<void> | void; afterRemove?: () => Promise<void> | void;
}
function forgetProvider(provider: LimitProvider, dir: string, logins: readonly (string | undefined)[] = [], opts?: { auth?: boolean; grok?: boolean; agy?: boolean; codex?: boolean }) {
  if (opts?.grok) { grokQuotas.delete(dir); const k = `grok:${dir}`; clearTimeout(providerTimers.get(k)); providerTimers.delete(k); providerCache.delete(k); }
  if (opts?.agy) providerCache.delete("antigravity");
  if (opts?.auth) forgetAuthStatus(dir);
  cancelUsage(dir); clearAccountQuota(provider, dir, logins);
  if (opts?.codex && dir !== CODEX_DIR && typeof forgetCodexHome === "function") forgetCodexHome(dir);
}

const lifecycleTarget: Record<LimitProvider, (dir: unknown, removing: boolean) => LifecycleTarget> = {
  claude(dir, removing) {
    const configDir = known(dir);
    if (removing) {
      if (!configDir) throw new Error("The main account (~/.claude) cannot be removed.");
      if (sameFolder(configDir, activeConfigDir())) throw new Error("This account is the IDE default. Choose another account first.");
    }
    const row = accountRows().find((r) => !r.provider && r.configDir === configDir), who = row?.email ?? label(configDir);
    const clear = () => forgetProvider("claude", configDir, [usageKey(configDir, "claude"), row?.email], { auth: true });
    return {
      logoutMsg: `Log ${who} out of ${label(configDir)}?`, removeMsg: `Remove ${who}?`,
      removeDetail: `Signs it out, then moves ${configDir} to the trash with its chat history. Tasks that use this account can no longer resume.`,
      loggedIn: !!row?.loggedIn, signOutLabel: who, trashDir: configDir, before: () => cancelUsage(configDir),
      signOut: () => { const env = accountProcessEnv(configDir); return execLogout({ ...claudeCommand(claudeBinary(), ["auth", "logout"], env), env }); },
      afterLogout: () => { clear(); return rescan(); },
      async afterRemove() { clear(); const { [configDir]: _, ...rest } = state?.get<Record<string, string>>("expectedEmails", {}) ?? {}; await state?.update("expectedEmails", rest); await rescan(); },
    };
  },
  grok(dir, removing) {
    const folder = knownGrok(dir);
    if (removing && folder === GROK_DEFAULT) throw new Error("The default Grok profile cannot be removed.");
    const who = grokQuotas.get(folder)?.email ?? `Grok profile ${path.basename(folder)}`;
    return {
      logoutMsg: `Log ${who} out of Grok?`, logoutDetail: "Keeps the profile and its history. Open sessions may still use the old sign-in.",
      removeMsg: `Remove Grok account ${path.basename(folder)}?`,
      removeDetail: "Signs this profile out of Grok, then moves it and its history to the trash. Open sessions may still use it.",
      loggedIn: grokSignIn(folder).signedIn, signOutLabel: `Grok profile ${path.basename(folder)}`, trashDir: folder,
      signOut: () => execLogout(acpProgram("grok", ["logout"], folder)),
      afterLogout: () => { forgetProvider("grok", folder, [usageKey(folder, "grok"), grokQuotas.get(folder)?.email], { grok: true }); changed.fire(); },
    };
  },
  antigravity(_dir, _removing) {
    const row = accountRows().find((r) => r.provider === "antigravity"), prevEmail = providerCache.get("antigravity")?.info?.email ?? antigravitySignIn().email;
    const clear = () => forgetProvider("antigravity", AGY_DIR, ["antigravity", prevEmail], { agy: true });
    return {
      logoutMsg: `Log ${prevEmail ?? "Antigravity"} out of Antigravity?`,
      logoutDetail: "Antigravity has one Google sign-in on this machine, so this signs out Antigravity itself too.",
      removeMsg: `Remove ${row?.email ?? "Antigravity"} from Entomatical?`,
      removeDetail: `${row?.loggedIn ? "Signs Antigravity out on this machine (its one Google sign-in, so Antigravity itself too), then takes" : "Takes"} the row off the board. Add account → Antigravity brings it back.`,
      loggedIn: !!row?.loggedIn, signOutLabel: "Antigravity",
      async signOut() { await execLogout(acpProgram("antigravity", ["logout"])); await state?.update("antigravityLoggedOutAt", Date.now()); await state?.update("antigravityLoginId", randomUUID()); },
      afterLogout: () => { clear(); changed.fire(); },
      async afterRemove() { clear(); await state?.update("antigravityAccount", false); changed.fire(); },
    };
  },
  codex(dir) {
    const home = knownCodex(dir), status = codexStatusOf(home), prevEmail = status?.email, isExtra = home !== CODEX_DIR;
    return {
      logoutMsg: `Log ${prevEmail ?? codexName(home)} out of Codex?`,
      removeMsg: isExtra ? `Remove Codex account ${path.basename(home)}?` : `Remove ${prevEmail ?? "Codex"} from Entomatical?`,
      removeDetail: isExtra ? `Signs it out of Codex, then moves ${home} and its history to the trash. Tasks that use this account can no longer resume.` : `${status?.loggedIn ? "Signs Codex out on this machine, then takes" : "Takes"} the row off the board. Add account → Codex brings it back.`,
      loggedIn: !!status?.loggedIn, signOutLabel: isExtra ? codexName(home) : "Codex", ...(isExtra ? { trashDir: home } : {}),
      before: () => cancelUsage(home), signOut: () => execLogout(codexCommand(["logout"], undefined, { ...process.env, ...codexHomeVars(home) })),
      afterLogout: () => { forgetCodex(home, prevEmail); return rescan(); },
      async afterRemove() { forgetCodex(home, prevEmail); if (isExtra) return rescan(); await state?.update("codexRemoved", true); changed.fire(); },
    };
  },
};

async function runLogout(provider: LimitProvider, dir?: unknown): Promise<void> {
  const t = lifecycleTarget[provider](dir, false);
  if (!(await confirmModal(t.logoutMsg, "Log out", t.logoutDetail))) return;
  t.before?.(); await t.signOut(); await t.afterLogout();
}
async function runRemove(provider: LimitProvider, dir?: unknown): Promise<void> {
  const t = lifecycleTarget[provider](dir, true);
  if (!(await confirmModal(t.removeMsg!, "Remove", t.removeDetail))) return;
  t.before?.();
  if (t.trashDir) {
    if (t.loggedIn) try { await t.signOut(); } catch (e) { void warnMsg(`Entomatical: Signing ${t.signOutLabel} out failed (${errMsg(e)}); its folder is in the trash, with its sign-in.`); }
    await vscode.workspace.fs.delete(vscode.Uri.file(t.trashDir), { recursive: true, useTrash: true });
  } else if (t.loggedIn) {
    try { await t.signOut(); } catch (e) { return void warnMsg(`Entomatical: Signing ${t.signOutLabel} out failed (${errMsg(e)}), so its row stays.`); }
  }
  await (t.afterRemove ?? t.afterLogout)();
}

// ---- Claude ----

export async function logIn(dir: unknown, knownEmail?: string): Promise<void> {
  const newFolder = newAccountFolder(dir), configDir = newFolder ?? known(dir);
  const intended = meantFor(configDir, expected()), requested = normal(knownEmail);
  if (!newFolder && intended && requested && intended !== requested) throw new Error(`The folder for ${requested} already belongs to ${intended}.`);
  const prevEmail = accountStatuses().find((s) => s.configDir === configDir)?.email, email = requested ?? intended ?? normal(prevEmail);
  if (newFolder) {
    fs.mkdirSync(ACCOUNTS_ROOT, { recursive: true }); fs.mkdirSync(newFolder);
    if (requested && requested !== intended) await state?.update("expectedEmails", { ...expected(), [newFolder]: requested });
  }
  const handoff = remoteBrowser(configDir);
  await runLogin({
    name: `Log in ${email || label(configDir)}`, shellPath: claudeBinary(), shellArgs: ["auth", "login", ...(email ? ["--email", email] : [])],
    env: { ...claudeAccountEnv(configDir), ...handoff?.env }, watch: handoff && openRemoteLink(handoff, configDir),
    prompt: `Finish signing in${email ? ` as ${email}` : ""} in your browser. Entomatical notices when you are done.`,
    async onExit(exit, term) {
      if (exit?.reason === vscode.TerminalExitReason.User) return void warnMsg(`Entomatical: Sign-in for ${label(configDir)} was cancelled.`);
      if (exit?.code === undefined || exit.reason !== vscode.TerminalExitReason.Process) return void warnMsg(`Entomatical: Sign-in for ${label(configDir)} was not confirmed. Check the login terminal.`);
      if (exit.code !== 0) return void warnMsg(`Entomatical: Sign-in for ${label(configDir)} failed (exit code ${exit.code}). Check the login terminal.`);
      term.dispose();
      const now = await freshAuthStatus(configDir, claudeBinary());
      if (!now) return void warnMsg(`Entomatical: Could not verify the current sign-in for ${label(configDir)}.`);
      if (configDir && !sameFolder(configDir, "") && email && !meantFor(configDir, expected())) await state?.update("expectedEmails", { ...expected(), [configDir]: email });
      cancelUsage(configDir); clearAccountQuota("claude", configDir, [usageKey(configDir, "claude"), prevEmail, now.email]);
      await rescan();
      const listed = accountStatuses().find((s) => s.configDir === configDir), wanted = meantFor(configDir, expected()) ?? email;
      if (!listed || listed.loggedIn !== now.loggedIn || listed.email !== now.email || (email && wanted !== email)) return void warnMsg(`Entomatical: The sign-in for ${label(configDir)} changed during verification. Check the account and try again.`);
      if (!now.loggedIn) return void warnMsg(`Entomatical: ${label(configDir)} is not logged in.`);
      if (wanted && now.email !== wanted) {
        if ((await warnMsg(`Entomatical: Could not verify ${wanted} in ${label(configDir)}. Claude reported ${now.email || "no email"}.`,
          { modal: true, detail: `This folder belongs to ${wanted}. Check the account in your browser or open the login link in a private window, then try again.` }, "Try again")) === "Try again") await logIn(configDir, wanted);
        return;
      }
      void infoMsg(`Entomatical: ${label(configDir)} is signed in${now.email ? ` as ${now.email}` : ""}.`);
      await refreshAccountUsage(configDir);
    },
  });
}

function accountProcessEnv(configDir: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const [k, v] of Object.entries(claudeAccountEnv(configDir))) if (v === null) delete env[k]; else env[k] = v;
  return env;
}

interface SignInHandoff { env: Record<string, string>; link: string; dir: string }
function remoteBrowser(configDir: string): SignInHandoff | undefined {
  if (!vscode.env?.remoteName) return undefined;
  const dir = path.join(configDir || path.join(os.homedir(), ".claude"), ".entomatical-signin"), link = path.join(dir, "link.txt");
  fs.mkdirSync(dir, { recursive: true }); fs.rmSync(link, { force: true });
  const write = "require('fs').writeFileSync(process.argv[1], process.argv[2] || '')";
  const helper = path.join(dir, process.platform === "win32" ? "browser.cmd" : "browser.sh");
  if (process.platform === "win32") fs.writeFileSync(helper, `@set ELECTRON_RUN_AS_NODE=1\r\n@"${process.execPath}" -e "${write}" "${link}" %*\r\n`);
  else { const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`; fs.writeFileSync(helper, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${q(process.execPath)} -e ${q(write)} ${q(link)} "$1"\n`, { mode: 0o755 }); }
  return { env: { BROWSER: helper }, link, dir };
}

function openRemoteLink(handoff: SignInHandoff, configDir: string): vscode.Disposable {
  let done = false;
  const timer = setInterval(() => {
    if (done || !fs.existsSync(handoff.link)) return;
    done = true; clearInterval(timer);
    const link = tryOr(() => fs.readFileSync(handoff.link, "utf8").trim().replace(/^"(.*)"$/, "$1"), "");
    void openSignInLink(link, configDir).catch((e) => warnMsg(`Entomatical: Could not open the sign-in page for ${label(configDir)} (${errMsg(e)}). Use the link in the login terminal.`));
  }, 300);
  timer.unref?.();
  return { dispose: () => { done = true; clearInterval(timer); fs.rmSync(handoff.dir, { recursive: true, force: true }); } };
}

async function openSignInLink(link: string, configDir: string): Promise<void> {
  let back: string | null = null;
  try { back = new URL(link).searchParams.get("redirect_uri"); } catch { throw new Error("Claude gave no usable link"); }
  const port = back && /^http:\/\/(?:localhost|127\.0\.0\.1):(\d+)\//.exec(back)?.[1];
  if (port) {
    const here = await vscode.env.asExternalUri(vscode.Uri.parse(`http://localhost:${port}/`));
    if (here.authority !== `localhost:${port}` && here.authority !== `127.0.0.1:${port}`) return void warnMsg(`Entomatical: Port ${port} could not be forwarded to this computer as itself, so the sign-in for ${label(configDir)} cannot come back by itself. Open the link in the login terminal and paste the code the page shows into that terminal.`);
  }
  await vscode.env.openExternal(link as unknown as vscode.Uri);
}

export const logOut = (dir: unknown): Promise<void> => runLogout("claude", dir);
export const removeAccount = (dir: unknown): Promise<void> => runRemove("claude", dir);

export async function addAccount(): Promise<void> {
  const email = await vscode.window.showInputBox({ title: "Add a Claude account", prompt: "Email of the Claude account", validateInput: (v) => (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? undefined : "Enter an email address") });
  if (!email) return;
  const existing = accountRows().find((r) => !r.provider && r.loggedIn && !r.expected && r.email === normal(email));
  if (existing) return void infoMsg(`Entomatical: ${email} is already signed in (${existing.folder}).`);
  await logIn(path.join(ACCOUNTS_ROOT, normal(email)!.replace(/[^\w.@-]/g, "_")), normal(email));
}

// ---- Grok & Antigravity ----

const GROK_ACCOUNTS = path.join(os.homedir(), ".grok-accounts"), GROK_DEFAULT = path.join(os.homedir(), ".grok");
interface GrokQuotaState { fileStamp: string; email?: string; attemptedAt: number; reading?: GrokWeeklyQuota }
const grokQuotas = new Map<string, GrokQuotaState>();

function grokQuotaState(dir: string): GrokQuotaState | undefined {
  const prev = grokQuotas.get(dir), fileStamp = tryOr(() => { const s = fs.statSync(path.join(dir, "auth.json")); return `${s.ino}:${s.mtimeMs}:${s.ctimeMs}:${s.size}`; }, undefined);
  if (prev && prev.fileStamp === fileStamp) return prev;
  const login = fileStamp && grokSignIn(dir);
  if (prev && fileStamp && login && login.signedIn && login.email && login.email === prev.email) { prev.fileStamp = fileStamp; return prev; }
  if (prev) forgetProvider("grok", dir, [usageKey(dir, "grok"), prev.email], { grok: true });
  if (!fileStamp || !login || !login.signedIn) return undefined;
  const cur: GrokQuotaState = { fileStamp, email: login.email, attemptedAt: 0 };
  grokQuotas.set(dir, cur); return cur;
}

function readGrokFolders(): string[] {
  const profiles = tryOr(() => fs.readdirSync(GROK_ACCOUNTS, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(GROK_ACCOUNTS, e.name)), [] as string[]);
  try { if (fs.statSync(GROK_DEFAULT).isDirectory()) profiles.unshift(GROK_DEFAULT); } catch { /* none */ }
  return profiles;
}
const listGrokFolders = typeof perPass === "function" ? perPass((): string[] => readGrokFolders()) : (_key: string) => readGrokFolders();
const grokFolders = (): string[] => listGrokFolders("").slice();

function pruneGrokCaches(currentFolders: readonly string[]) {
  const active = new Set(currentFolders), managedPrefix = GROK_ACCOUNTS + path.sep;
  for (const dir of [...grokQuotas.keys()]) if (!active.has(dir)) { grokQuotas.delete(dir); cancelUsage(dir); }
  for (const key of [...providerCache.keys()]) if (key.startsWith("grok:") && !active.has(key.slice(5))) { providerCache.delete(key); clearTimeout(providerTimers.get(key)); providerTimers.delete(key); }
  for (const dir of [...usageErrors.keys()]) if ((dir === GROK_DEFAULT || dir.startsWith(managedPrefix)) && !active.has(dir)) usageErrors.delete(dir);
}

export const externalProviderAccounts = (): { name: string; configDir: string; provider: "grok" | "antigravity"; weeklyQuota?: GrokWeeklyQuota }[] => [
  ...grokFolders().map((dir) => {
    const q = grokQuotaState(dir), weeklyQuota = usageErrors.has(dir) ? undefined : q?.reading;
    return { name: `Grok · ${dir === GROK_DEFAULT ? "~/.grok" : path.basename(dir)}`, configDir: dir, provider: "grok" as const, ...(weeklyQuota && { weeklyQuota }) };
  }),
  ...(state?.get<boolean>("antigravityAccount", false) ? [{ name: providerInfo("antigravity", () => antigravitySignIn()).email ? `Antigravity · ${providerInfo("antigravity", () => antigravitySignIn()).email}` : "Antigravity", configDir: "", provider: "antigravity" as const }] : []),
];

const knownGrok = (dir: unknown): string => { if (typeof dir !== "string" || !grokFolders().includes(dir)) throw new Error("Unknown Grok account folder."); return dir; };
const SHARED_STRIP = ["ENTOMATICAL_OPERATOR_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "ASANA_PAT"];
function providerTermOpts(provider: "grok" | "antigravity", dir: string, login: boolean) {
  const cleared = clearedEnv([...(provider === "grok" ? ["XAI_API_KEY", "GROK_DEPLOYMENT_KEY"] : ["GEMINI_HOME", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "AGY_ADC_AUTH"]), ...SHARED_STRIP]);
  return {
    name: `${login ? "Sign in" : "Open"} ${provider === "grok" ? `Grok · ${path.basename(dir)}` : "Antigravity"}`,
    shellPath: acpBinary(provider), shellArgs: login ? (provider === "grok" ? ["login"] : ["acp", "--login"]) : [],
    env: provider === "grok" ? { ...cleared, GROK_HOME: dir } : cleared,
  };
}
const providerTerminal = (provider: "grok" | "antigravity", dir: string, login: boolean) => vscode.window.createTerminal({ ...providerTermOpts(provider, dir, login), cwd: os.homedir(), iconPath: new vscode.ThemeIcon("account") });
const providerLogins = new Set<string>();
export const antigravityLoginId = (): string => state?.get<string>("antigravityLoginId", "") ?? "";

async function providerLogin(provider: "grok" | "antigravity", dir: string): Promise<void> {
  const key = `${provider}:${dir}`;
  if (providerLogins.has(key)) throw new Error("Sign-in is already in progress for this account.");
  providerLogins.add(key);
  try {
    await runLogin({
      ...providerTermOpts(provider, dir, true),
      prompt: provider === "grok" ? "Follow the Grok sign-in instructions in the terminal. The folder name is a label; Entomatical cannot verify the identity."
        : "Sign in with Google in the browser, then paste the code it shows into the \"Sign in Antigravity\" terminal and press Enter. Antigravity uses its shared local sign-in.",
      async onExit(exit, term) {
        if (exit?.code !== 0) return void warnMsg("Sign-in did not finish successfully. Check the terminal.");
        term.dispose();
        if (provider === "antigravity") {
          const prevEmail = providerCache.get("antigravity")?.info?.email;
          await state?.update("antigravityLoginId", randomUUID()); await state?.update("antigravityLoggedOutAt", undefined);
          forgetProvider("antigravity", AGY_DIR, ["antigravity", prevEmail], { agy: true }); void refreshAccountUsage(AGY_DIR);
        } else {
          clearAccountQuota("grok", dir, [usageKey(dir, "grok"), grokQuotas.get(dir)?.email]); void refreshAccountUsage(dir);
        }
        void infoMsg("Sign-in finished.");
      },
    });
  } finally {
    providerLogins.delete(key);
    for (const timer of providerTimers.values()) clearTimeout(timer);
    providerTimers.clear(); providerCache.clear(); changed.fire();
  }
}

const checkLabel = (lbl: string) => { if (!/^[\w@-][\w.@-]{0,79}$/.test(lbl) || /\.$/.test(lbl) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(lbl)) throw new Error("Enter a valid account label."); };
async function addLabelledAccount(opts: { title: string; prompt: string; existsMsg: string; root: () => string; onEmpty?: () => Promise<void>; guard?: () => void; onCreated: (dir: string) => Promise<void> }) {
  const input = await vscode.window.showInputBox({ title: opts.title, prompt: opts.prompt }), lbl = input?.trim();
  if (input === undefined) return;
  if (!lbl) return opts.onEmpty ? opts.onEmpty() : undefined;
  checkLabel(lbl); opts.guard?.();
  const root = opts.root(), dir = path.join(root, lbl); fs.mkdirSync(root, { recursive: true });
  try { fs.mkdirSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new Error(opts.existsMsg); throw e; }
  changed.fire(); await opts.onCreated(dir);
}

export const addGrokAccount = () => addLabelledAccount({ title: "Add a Grok account", prompt: "A label for this Grok account (letters, numbers, @, dot, dash or underscore)", existsMsg: "A Grok account with that label already exists.", root: () => GROK_ACCOUNTS, onCreated: (dir) => providerLogin("grok", dir) });
export const grokLogIn = (dir: unknown) => providerLogin("grok", knownGrok(dir));
export const openGrok = (dir: unknown) => providerTerminal("grok", knownGrok(dir), false).show();
export const grokLogOut = (dir: unknown): Promise<void> => runLogout("grok", dir);
export const removeGrokAccount = (dir: unknown): Promise<void> => runRemove("grok", dir);

export async function addAntigravityAccount(): Promise<void> {
  await state?.update("antigravityAccount", true); changed.fire();
  void discoverAntigravityModels().then(() => changed.fire()); void refreshAccountUsage(AGY_DIR);
  if ((await infoMsg("Antigravity added. It uses the Google sign-in Antigravity already has on this machine. Sign in only if Antigravity is not signed in yet.", "Sign in")) === "Sign in") await providerLogin("antigravity", "");
}
export const antigravityLogIn = () => providerLogin("antigravity", "");
export const openAntigravity = () => providerTerminal("antigravity", "", false).show();
export const antigravityLogOut = (): Promise<void> => runLogout("antigravity");
export const hideAntigravityAccount = (): Promise<void> => runRemove("antigravity");

// ---- Codex ----

const codexName = (home: string) => (home === CODEX_DIR ? "Codex" : `Codex · ${path.basename(home)}`);
const codexHomeVars = (home: string): Record<string, string> => (home === CODEX_DIR ? {} : { CODEX_HOME: home });
const forgetCodex = (home: string, prevEmail: string | undefined) => forgetProvider("codex", home, [home === CODEX_DIR ? "codex" : usageKey(home, "codex"), prevEmail], { codex: true });

export async function codexLogIn(dir: unknown = CODEX_DIR): Promise<void> {
  const home = knownCodex(dir);
  if (home === CODEX_DIR) await state?.update("codexRemoved", false);
  cancelUsage(home);
  const prevEmail = codexStatusOf(home)?.email, login = codexCommand(["login"], os.homedir());
  const termEnv: Record<string, string | null> = clearedEnv(["ENTOMATICAL_OPERATOR_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY"]);
  if (login.env && login.env.WSLENV !== process.env.WSLENV) termEnv.WSLENV = login.env.WSLENV ?? null;
  if (login.env && login.env.PATH !== process.env.PATH) termEnv.PATH = login.env.PATH ?? null;
  Object.assign(termEnv, codexHomeVars(home));
  const name = `Log in ${codexName(home)}`;
  await runLogin({
    name, shellPath: login.file, shellArgs: login.args, env: termEnv, prompt: "Finish signing in to Codex in your browser. Entomatical notices when you are done.",
    async onExit(exit, term) {
      const code = exit?.code;
      if (code === 0) { term.dispose(); forgetCodex(home, prevEmail); }
      await rescan();
      if (code !== 0) return void warnMsg(code === undefined ? `Entomatical: Codex sign-in was not confirmed. Check the ${name} terminal.` : `Entomatical: Codex sign-in failed (exit code ${code}). Check the ${name} terminal for the error. An earlier sign-in does not mean this attempt succeeded.`);
      const now = codexStatusOf(home);
      if (!now?.loggedIn) return void warnMsg(`Entomatical: ${codexName(home)} is not logged in.`);
      void infoMsg(`Entomatical: ${codexName(home)} is signed in as ${now.email ?? "an API key"}.`);
    },
  });
}

export const addCodexAccount = () => addLabelledAccount({
  title: "Add a Codex account", prompt: "A label for this Codex account (letters, numbers, @, dot, dash or underscore). Leave it empty for the default Codex folder (~/.codex).",
  existsMsg: "A Codex account with that label already exists.", root: codexAccountsRoot, onEmpty: () => codexLogIn(CODEX_DIR),
  guard: () => { if (typeof codexWsl === "function" && codexWsl()) throw new Error("Codex runs in WSL, where only the default Codex account is used. Leave the label empty to sign it in."); },
  onCreated: (dir) => codexLogIn(dir),
});
export const codexLogOut = (dir: unknown = CODEX_DIR): Promise<void> => runLogout("codex", dir);
export const removeCodexAccount = (dir: unknown = CODEX_DIR): Promise<void> => runRemove("codex", dir);
