// Claude accounts: one config folder each (~/.claude, or a folder in ~/.claude-accounts). Plus the one Codex account (~/.codex).
// Logging in and out goes through each CLI's own login and logout commands; Entomatical never sees the login itself.
import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFile } from "child_process";
import { randomUUID } from "crypto";
import { promisify } from "util";
import { ACCOUNTS_ROOT, sameFolder, Usage, accountFolders, accountKey, moveAccount, orderAccounts, accountStatuses, authStatus, claudeAccountEnv, discoverAccounts, forgetAuthStatus, freshAuthStatus, legacyUsageKey, meantFor, perPass, readUsage, USAGE_DIR, usageKey, writeFileAtomic } from "./sessions";
import { queryUsage } from "./usage";
import { recordUsage } from "./usage-history";
import { acpBinary, discoverAntigravityModels, queryAntigravityUsage, queryGrokWeeklyQuota, type GrokWeeklyQuota } from "./acp";
import { acceptClaudeModelsFromInit, claudeModelsFresh, discoverClaudeModels } from "./claude-models";
import { claudeListedModels } from "./models";
import { CODEX_DIR, codexCommand, codexStatus, codexUsage, discoverCodex } from "./codex";
import { claudeBinary, claudeCommand } from "./worker";
import { AGY_DIR, antigravitySignIn, grokSignIn } from "./providerUsage";
import { clearLimitsForLogin, formatAccountRefusal, formatQuickPickLimit, limitOf, type LimitAccount, type LimitInfo, type LimitProvider } from "./limits";

/** Cached per-account usage reading keyed by file identity/mtime/size so board renders do not re-parse or touch history on unchanged files. */
const usageCache = new Map<string, { stamp: string; usage?: Usage; recordedAt?: number }>();

function clearAccountQuota(provider: LimitProvider, configDir: string, logins: readonly (string | undefined)[] = []) {
  const key = usageKey(configDir, provider === "claude" ? undefined : provider);
  try { fs.rmSync(path.join(USAGE_DIR, `${key}.json`), { force: true }); } catch { /* ignore */ }
  const legacy = typeof legacyUsageKey === "function" ? legacyUsageKey(configDir) : undefined;
  if (legacy && legacy !== key && (provider !== "claude" || accountFolders().filter((d) => legacyUsageKey(d) === legacy).length <= 1)) {
    try { fs.rmSync(path.join(USAGE_DIR, `${legacy}.json`), { force: true }); } catch { /* ignore */ }
  }
  usageCache.delete(provider ? `${provider}:${configDir}` : configDir);
  usageCache.delete(configDir);
  for (const login of logins) {
    if (login?.trim()) {
      try { clearLimitsForLogin(provider, login); } catch { /* ignore */ }
    }
  }
}

/** The latest reading, kept in the account's history too (usage-history.ts) so a task's cost can be worked out later. */
const usageRow = (configDir: string, provider?: string) => {
  const key = usageKey(configDir, provider);
  const cacheKey = provider ? `${provider}:${configDir}` : configDir;
  const file = path.join(USAGE_DIR, `${key}.json`);
  let stamp: string | undefined;
  try {
    const st = fs.statSync(file);
    stamp = `${st.ino}:${st.mtimeMs}:${st.size}`;
  } catch { /* no usage file yet */ }
  const hit = usageCache.get(cacheKey);
  if (stamp !== undefined && hit?.stamp === stamp) return hit.usage;
  const usage = readUsage(configDir, USAGE_DIR, key, provider ? undefined : { knownDirs: accountFolders() });
  if (usage && hit?.recordedAt !== usage.at) recordUsage(key, usage, USAGE_DIR);
  if (stamp !== undefined) usageCache.set(cacheKey, { stamp, usage, recordedAt: usage?.at ?? hit?.recordedAt });
  else usageCache.delete(cacheKey);
  return usage;
};

const loginWaiters = new Set<() => void>();
function waitForTerminalExit(term: vscode.Terminal, timeoutMs = 10 * 60_000): Promise<vscode.TerminalExitStatus | undefined> {
  if (term.exitStatus) return Promise.resolve(term.exitStatus);
  return new Promise((resolve) => {
    let settled = false;
    let sub: vscode.Disposable | undefined;
    let poll: NodeJS.Timeout | undefined;
    let timer: NodeJS.Timeout | undefined;
    const finish = (status: vscode.TerminalExitStatus | undefined) => {
      if (settled) return;
      settled = true;
      loginWaiters.delete(cancel);
      if (timer) clearTimeout(timer);
      if (poll) clearInterval(poll);
      try { sub?.dispose(); } catch { /* already disposed */ }
      resolve(status);
    };
    const cancel = () => finish(term.exitStatus);
    loginWaiters.add(cancel);
    timer = setTimeout(() => finish(term.exitStatus), timeoutMs);
    timer.unref?.();
    if (typeof vscode.window.onDidCloseTerminal === "function") {
      sub = vscode.window.onDidCloseTerminal((closed) => {
        if (closed === term) finish(term.exitStatus);
      });
      if (term.exitStatus) finish(term.exitStatus);
    } else {
      // Fallback for test stubs without onDidCloseTerminal that mutate term.exitStatus directly.
      poll = setInterval(() => { if (term.exitStatus) finish(term.exitStatus); }, 50);
      poll.unref?.();
    }
  });
}

const READINGS_COMPACT_BYTES = 1 << 20;
const READINGS_KEEP_LINES = 2000;
const READINGS_TARGET_BYTES = 512 * 1024;
function appendBoundedReading(file: string, line: string) {
  fs.appendFileSync(file, line);
  try {
    if (fs.statSync(file).size > READINGS_COMPACT_BYTES) {
      const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
      const kept = lines.slice(-READINGS_KEEP_LINES);
      let totalBytes = 0;
      for (const l of kept) totalBytes += Buffer.byteLength(l, "utf8") + 1;
      let start = 0;
      if (totalBytes >= READINGS_COMPACT_BYTES - 8 * 1024) {
        while (start < kept.length - 1 && totalBytes > READINGS_TARGET_BYTES) {
          totalBytes -= Buffer.byteLength(kept[start], "utf8") + 1;
          start++;
        }
      }
      writeFileAtomic(file, kept.slice(start).join("\n") + "\n");
    }
  } catch { /* the next append retries compaction */ }
}

let changed = new vscode.EventEmitter<void>();
let changedDisposed = false;
/** Fires after the account list was rescanned. */
export const onAccountsChanged: vscode.Event<void> = (listener, thisArgs, disposables) => changed.event(listener, thisArgs, disposables);

let state: vscode.Memento | undefined;
let initTimer: ReturnType<typeof setTimeout> | undefined;
export function initAccounts(globalState: vscode.Memento) {
  if (changedDisposed) {
    changed = new vscode.EventEmitter<void>();
    changedDisposed = false;
  }
  state = globalState;
  if (initTimer !== undefined) clearTimeout(initTimer);
  // Defer initial CLI scan briefly so activation & cached board render finish instantaneously.
  initTimer = setTimeout(() => {
    initTimer = undefined;
    void rescan();
  }, 500);
  initTimer.unref?.();
}

let rescanInFlight: Promise<void> | undefined;
let rescanQueued: { refreshUsage: boolean; oneAtATime: boolean; promise: Promise<void>; resolve: () => void; reject: (e: unknown) => void } | undefined;

function saveCodexUsage(usage: Usage) {
  fs.mkdirSync(USAGE_DIR, { recursive: true });
  writeFileAtomic(path.join(USAGE_DIR, `${usageKey(CODEX_DIR)}.json`), JSON.stringify(usage));
  recordUsage(usageKey(CODEX_DIR), usage, USAGE_DIR);
  usageCache.delete(CODEX_DIR);
  usageErrors.delete(CODEX_DIR);
}

async function doRescan(refreshUsage: boolean, oneAtATime: boolean) {
  const wantCodexUsage = refreshUsage || !((readUsage(CODEX_DIR)?.at ?? 0) > Date.now() - 15 * 60_000);
  // F88: what the shared Antigravity sign-in has, for the new-task form's model menu, only once Antigravity was connected here; a
  // short name runs the newest id it lists (F92).
  // Combine Codex account/read + model/list + account/rateLimits/read into one app-server session when usage is needed.
  const [, codexCombined] = await Promise.all([
    discoverAccounts(oneAtATime, expected(), claudeBinary()),
    discoverCodex({ withUsage: wantCodexUsage }),
    ...(state?.get<boolean>("antigravityAccount", false) ? [discoverAntigravityModels()] : []),
  ]);
  const codexUsageHandled = !!(codexCombined && (codexCombined.usage || codexCombined.usageError));
  if (codexCombined?.usage) {
    saveCodexUsage(codexCombined.usage);
  } else if (codexCombined?.usageError) {
    usageErrors.set(CODEX_DIR, codexCombined.usageError);
  }
  // A named extra folder (~/.claude-accounts/<name>) that belongs to no email yet is bound to the email it holds now, so a later
  // login of another account into it is caught. The default ~/.claude folder (configDir === "") is exempt (Dec 4 L10) so switching
  // logins there never locks it out permanently.
  const unbound = accountStatuses().filter((s) => s.configDir && !sameFolder(s.configDir, "") && s.loggedIn && s.email && !meantFor(s.configDir, expected()));
  if (state && unbound.length) await state.update("expectedEmails", { ...expected(), ...Object.fromEntries(unbound.map((s) => [s.configDir, s.email!])) });
  const currentGrok = grokFolders();
  pruneGrokCaches(currentGrok);
  changed.fire();
  // No Codex session reports usage to Entomatical, so its reading is asked for when missing or older than 15 minutes
  // (skipped here when already fetched in the combined discoverCodex session above).
  const codex = !codexUsageHandled && codexStatus()?.loggedIn && wantCodexUsage;
  const agyEnabled = !!state?.get<boolean>("antigravityAccount", false);
  const wantAgyUsage = agyEnabled && (refreshUsage || !((readUsage(AGY_DIR, USAGE_DIR, usageKey(AGY_DIR, "antigravity"))?.at ?? 0) > Date.now() - 15 * 60_000));
  const claudeDirs = refreshUsage ? accountStatuses().filter((s) => s.loggedIn).map((s) => s.configDir) : [];
  const dirs = [...claudeDirs, ...(codex ? [CODEX_DIR] : []), ...(wantAgyUsage ? [AGY_DIR] : [])];
  for (const dir of currentGrok) {
    const quota = grokQuotaState(dir);
    if (quota && (refreshUsage || Date.now() - quota.attemptedAt >= 15 * 60_000)) dirs.push(dir);
  }
  if (oneAtATime) for (const dir of dirs) await refreshAccountUsage(dir);
  else await Promise.all(dirs.map(refreshAccountUsage));
  // Claude's models piggyback onto queryUsage()'s initialize reply above. Only spawn a standalone askClaudeModels
  // probe if cached models are missing or older than 6h and no usage query populated them.
  const isFresh = typeof claudeModelsFresh === "function" && claudeModelsFresh();
  if (!isFresh) {
    void (async () => {
      try {
        const before = JSON.stringify(claudeListedModels());
        if (JSON.stringify(await discoverClaudeModels(claudeModelFolders(), state)) !== before) changed.fire();
      } catch { /* the last list stays */ }
    })();
  }
}

async function runRescanLoop(refresh: boolean, serial: boolean): Promise<void> {
  try {
    await doRescan(refresh, serial);
  } finally {
    const next = rescanQueued;
    if (next) {
      rescanQueued = undefined;
      rescanInFlight = runRescanLoop(next.refreshUsage, next.oneAtATime).then(next.resolve, next.reject);
    } else {
      rescanInFlight = undefined;
    }
  }
}

/** `oneAtATime`: for the 15-minute poll, which nobody waits on; each account's check and usage query starts a CLI. */
export function rescan(refreshUsage = false, oneAtATime = false): Promise<void> {
  if (rescanInFlight) {
    if (rescanQueued) {
      rescanQueued.refreshUsage = rescanQueued.refreshUsage || refreshUsage;
      rescanQueued.oneAtATime = rescanQueued.oneAtATime && oneAtATime;
      return rescanQueued.promise;
    }
    let resolve!: () => void, reject!: (e: unknown) => void;
    const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
    rescanQueued = { refreshUsage, oneAtATime, promise, resolve, reject };
    return promise;
  }
  const current = runRescanLoop(refreshUsage, oneAtATime);
  rescanInFlight = current.then(() => undefined, () => undefined);
  return current;
}

const usageRequests = new Map<string, { controller: AbortController; promise: Promise<void> }>();
const usageErrors = new Map<string, string>();

/** Coalesce repeated clicks, and discard requests invalidated by login/logout. */
export function refreshAccountUsage(dir: unknown): Promise<void> {
  if (dir === AGY_DIR) {
    return requestUsage(AGY_DIR, async signal => {
      const usage = await queryAntigravityUsage(signal);
      if (signal.aborted || !usage) return;
      const key = usageKey(AGY_DIR, "antigravity");
      fs.mkdirSync(USAGE_DIR, { recursive: true });
      writeFileAtomic(path.join(USAGE_DIR, `${key}.json`), JSON.stringify(usage));
      recordUsage(key, usage, USAGE_DIR);
      usageCache.delete(`antigravity:${AGY_DIR}`);
    });
  }
  if (typeof dir === "string" && grokFolders().includes(dir)) {
    const quota = grokQuotaState(dir);
    if (!quota) return Promise.resolve();
    return requestUsage(dir, async signal => {
      quota.attemptedAt = Date.now();
      const reading = await queryGrokWeeklyQuota(dir, signal);
      if (!signal.aborted && grokQuotaState(dir) === quota) {
        quota.reading = reading;
        if (reading && typeof reading.percentUsed === "number" && Number.isFinite(reading.percentUsed)) {
          const resets = reading.resetsAt ? Date.parse(reading.resetsAt) : NaN;
          const disk: Usage = {
            week: reading.percentUsed,
            ...(Number.isFinite(resets) ? { weekResets: Math.floor(resets / 1000) } : {}),
            at: Number.isFinite(Date.parse(reading.readAt)) ? Date.parse(reading.readAt) : Date.now(),
            source: "query",
          };
          try {
            fs.mkdirSync(USAGE_DIR, { recursive: true });
            writeFileAtomic(path.join(USAGE_DIR, `${usageKey(dir, "grok")}.json`), JSON.stringify(disk));
          } catch { /* disk quota cache is best-effort */ }
        }
      }
    });
  }
  const codex = dir === CODEX_DIR;
  const configDir = codex ? CODEX_DIR : known(dir);
  return requestUsage(configDir, async signal => {
    const usage = await (codex
      ? codexUsage(signal)
      : queryUsage(configDir, signal, claudeBinary(), (rawModels) => {
          if (typeof acceptClaudeModelsFromInit === "function" && acceptClaudeModelsFromInit(rawModels, state)) changed.fire();
        }));
    if (signal.aborted) return;
    fs.mkdirSync(USAGE_DIR, { recursive: true });
    writeFileAtomic(path.join(USAGE_DIR, `${usageKey(configDir)}.json`), JSON.stringify(usage));
    recordUsage(usageKey(configDir), usage, USAGE_DIR);
    usageCache.delete(configDir);
    // null records a missing or ambiguous five-hour reading. Codex has no readings log.
    if (!codex) appendBoundedReading(path.join(USAGE_DIR, `${usageKey(configDir)}.readings.jsonl`), JSON.stringify({ ...usage, fiveHour: usage.fiveHour ?? null, fiveHourResets: usage.fiveHourResets ?? null }) + "\n");
  });
}

function requestUsage(configDir: string, read: (signal: AbortSignal) => Promise<void>): Promise<void> {
  const pending = usageRequests.get(configDir);
  if (pending) return pending.promise;
  const controller = new AbortController();
  usageErrors.delete(configDir);
  const promise = read(controller.signal).catch((error) => {
    if (!controller.signal.aborted) usageErrors.set(configDir, error instanceof Error ? error.message : "Usage refresh failed. Try Refresh again.");
  }).finally(() => {
    if (usageRequests.get(configDir)?.controller === controller) usageRequests.delete(configDir);
    changed.fire();
  });
  usageRequests.set(configDir, { controller, promise });
  changed.fire();
  return promise;
}

function cancelUsage(configDir: string) {
  usageRequests.get(configDir)?.controller.abort();
  usageRequests.delete(configDir);
  usageErrors.delete(configDir);
}

export function disposeAccounts() {
  if (initTimer !== undefined) {
    clearTimeout(initTimer);
    initTimer = undefined;
  }
  if (rescanQueued) {
    rescanQueued.resolve();
    rescanQueued = undefined;
  }
  rescanInFlight = undefined;
  for (const dir of [...usageRequests.keys()]) cancelUsage(dir);
  for (const cancel of [...loginWaiters]) cancel();
  loginWaiters.clear();
  for (const timer of providerTimers.values()) clearTimeout(timer);
  providerTimers.clear();
  providerCache.clear();
  grokQuotas.clear();
  usageErrors.clear();
  usageCache.clear();
  if (typeof changed.dispose === "function") changed.dispose();
  changedDisposed = true;
}

/** The email each named extra folder is meant for, as typed when logging in through Entomatical. Lower case, like the CLI's. Default ~/.claude is exempt. */
const expected = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(state?.get<Record<string, string>>("expectedEmails", {}) ?? {})
      .filter(([dir]) => dir !== "" && !sameFolder(dir, ""))
      .map(([dir, e]) => [dir, e.toLowerCase()]),
  );
/** Match the normalized addresses returned by the CLI. */
const normal = (email: string | undefined) => email?.trim().toLowerCase();
const label = (configDir: string) => (configDir ? path.basename(configDir) : "main (~/.claude)");

export interface AccountRow {
  configDir: string;
  /** Unset for Claude. */
  provider?: "codex" | "grok" | "antigravity";
  active: boolean;
  folder: string;
  loggedIn: boolean;
  email?: string;
  plan?: string;
  /** Set when the folder is logged into a different email than it was meant for. */
  expected?: string;
  /** Other folders logged into the same email. */
  sameAs?: string;
  /** An extra Grok profile can be moved to the trash; its default home cannot. */
  removable?: boolean;
  /** Antigravity: when agy's log last recorded the sign-in. */
  seenAt?: number;
  /** The CLI's latest 5-hour and weekly quota reading for this folder, if any session has reported one. */
  usage?: Usage;
  weeklyQuota?: GrokWeeklyQuota;
  usageRefreshing: boolean;
  usageError?: string;
}

export function accountRows(): AccountRow[] {
  const all = accountStatuses();
  const codex = codexStatus(); // undefined: Codex is not installed, so it gets no row
  const codexRow: AccountRow[] = codex ? [{
    configDir: CODEX_DIR, provider: "codex", active: false, folder: "Codex (~/.codex)", loggedIn: codex.loggedIn, email: codex.email, plan: codex.plan,
    usage: usageRow(CODEX_DIR), usageRefreshing: usageRequests.has(CODEX_DIR), usageError: usageErrors.get(CODEX_DIR) ?? codex.error,
  }] : [];
  const currentGrok = grokFolders();
  pruneGrokCaches(currentGrok);
  const activeDir = activeConfigDir();
  const expectedMap = expected();
  return orderAccounts([...all.map((s) => { // the user's order within each provider (sessions.ts orderAccounts)
    const want = meantFor(s.configDir, expectedMap);
    const twins = all.filter((o) => o !== s && o.loggedIn && s.loggedIn && o.email === s.email).map((o) => label(o.configDir));
    return {
      configDir: s.configDir,
      active: sameFolder(s.configDir, activeDir),
      folder: label(s.configDir),
      loggedIn: s.loggedIn,
      email: s.email,
      plan: s.plan,
      expected: want && s.loggedIn && want !== s.email ? want : undefined,
      sameAs: twins.length ? twins.join(", ") : undefined,
      usage: usageRow(s.configDir),
      usageRefreshing: usageRequests.has(s.configDir),
      usageError: usageErrors.get(s.configDir),
    };
  }), ...codexRow, ...currentGrok.map((dir): AccountRow => {
    const quota = grokQuotaState(dir);
    return { configDir: dir, provider: "grok", active: false, folder: dir === GROK_DEFAULT ? "Default (~/.grok)" : path.basename(dir),
      removable: dir !== GROK_DEFAULT, loggedIn: !!quota, email: quota?.email, weeklyQuota: quota?.reading,
      usageRefreshing: usageRequests.has(dir), usageError: usageErrors.get(dir) };
  }), ...(state?.get<boolean>("antigravityAccount", false) ? [((): AccountRow => {
    const { email, at } = providerInfo("antigravity", () => antigravitySignIn());
    const usage = usageRow(AGY_DIR, "antigravity");
    return { configDir: "", provider: "antigravity", active: false, folder: "Google sign-in", loggedIn: !!email || !!usage, email, seenAt: at,
      usage, usageRefreshing: usageRequests.has(AGY_DIR), usageError: usageErrors.get(AGY_DIR) };
  })()] : [])]);
}

/** The Accounts section's arrows (the user, 4 December 2026): one place up (-1) or down (1) among the provider's accounts. */
export function moveAccountRow(provider: unknown, configDir: unknown, by: -1 | 1): void {
  const rows = accountRows();
  const row = rows.find((r) => (r.provider ?? "") === (provider ?? "") && r.configDir === configDir);
  if (!row) throw new Error("Unknown account.");
  if (moveAccount(rows, accountKey(row), by)) changed.fire();
}
// F93: the Grok and Antigravity rows read the CLIs' own files; accountRows() runs on every board update, so each read is reused for a minute
// and refreshed asynchronously off the synchronous render path.
type ProviderInfo = { signedIn?: boolean; email?: string; at?: number };
const providerCache = new Map<string, { at: number; info: ProviderInfo }>();
const providerTimers = new Map<string, NodeJS.Timeout>();
function providerInfo(key: string, read: () => ProviderInfo): ProviderInfo {
  const hit = providerCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.info;
  if (!providerTimers.has(key)) {
    const timer = setTimeout(() => {
      providerTimers.delete(key);
      let info: ProviderInfo = {};
      try { info = read(); } catch (e) { console.error("Entomatical: provider account info", e); }
      const prev = providerCache.get(key)?.info;
      providerCache.set(key, { at: Date.now(), info });
      if (JSON.stringify(prev) !== JSON.stringify(info)) changed.fire();
    }, 0);
    timer.unref?.();
    providerTimers.set(key, timer);
  }
  return hit?.info ?? {};
}

/** The IDE setting is the source of truth, including changes made outside Entomatical. */
type EnvEntry = { name: string; value: string };
// A hand-edited setting can hold anything: a bad entry is skipped, so it cannot stop activation.
const ideEnv = (): EnvEntry[] => {
  const v = vscode.workspace.getConfiguration("claudeCode").get<unknown>("environmentVariables", []);
  return Array.isArray(v) ? v.filter((e): e is EnvEntry => typeof e?.name === "string" && typeof e?.value === "string") : [];
};
export function activeConfigDir(): string {
  const configured = ideEnv().filter((e) => e.name.toUpperCase() === "CLAUDE_CONFIG_DIR" && path.isAbsolute(e.value)).pop()?.value;
  const dir = configured ?? process.env.CLAUDE_CONFIG_DIR ?? "";
  return sameFolder(dir, "") ? "" : dir;
}

/** The Claude account folders to ask for the binary's model list, the IDE's own first (claude-models.ts stops at the first that answers). */
export function claudeModelFolders(): string[] {
  const active = activeConfigDir();
  return [active, ...accountFolders().filter((dir) => !sameFolder(dir, active))];
}

/** Select a previously signed-in folder through Claude Code's native environment setting. */
export async function useAccount(dir: unknown): Promise<void> {
  const configDir = known(dir);
  const current = await authStatus(configDir, claudeBinary());
  if (!current.loggedIn) throw new Error("This account is not signed in. Log in, then try again.");
  const want = meantFor(configDir, expected());
  if (want && current.email !== want) throw new Error("This folder is signed in as a different account. Log in again to fix it.");
  if (!configDir && process.env.CLAUDE_CONFIG_DIR && !sameFolder(process.env.CLAUDE_CONFIG_DIR, "")) {
    throw new Error("VS Code inherited another CLAUDE_CONFIG_DIR. Restart VS Code without that variable to select the main account.");
  }
  const allAccounts: LimitAccount[] = accountRows().filter((r) => r.loggedIn && !r.expected && !r.provider)
    .map((r) => ({ name: r.email || r.folder, provider: "claude", configDir: r.configDir, email: r.email, usage: r.usage }));
  const targetAccount: LimitAccount = { name: current.email || label(configDir), provider: "claude", configDir, email: current.email, usage: usageRow(configDir) };
  const limit = limitOf(targetAccount, undefined, { accounts: allAccounts });
  if (limit) throw new Error(formatAccountRefusal(targetAccount.name, limit));
  const config = vscode.workspace.getConfiguration("claudeCode");
  const raw = config.get<unknown>("environmentVariables", []); // the user's other entries are kept as they are, even malformed ones
  const env: unknown[] = (Array.isArray(raw) ? raw : []).filter((e) => !(typeof e?.name === "string" && e.name.toUpperCase() === "CLAUDE_CONFIG_DIR"));
  if (configDir) env.push({ name: "CLAUDE_CONFIG_DIR", value: configDir });
  await config.update("environmentVariables", env, vscode.ConfigurationTarget.Global);
  await rescan();
  void vscode.window.showInformationMessage(`Claude IDE default: ${current.email || label(configDir)}. New chats use this account; existing sessions keep theirs. Reload the window if Claude still shows the previous account.`);
}

export async function pickAccount(): Promise<void> {
  // The picker opens at once from the last check (the user, 4 December 2026: waiting for a new one held it back for seconds); useAccount
  // asks the CLI about the picked folder itself before it changes anything.
  const scan = rescan();
  scan.catch(() => undefined);
  let rows = accountRows().filter((r) => r.loggedIn && !r.expected && !r.provider);
  if (!rows.length) { await scan; rows = accountRows().filter((r) => r.loggedIn && !r.expected && !r.provider); }
  if (!rows.length) return addAccount();
  const allAccounts: LimitAccount[] = rows.map((r) => ({ name: r.email || r.folder, provider: "claude", configDir: r.configDir, email: r.email, usage: r.usage }));
  type AccountQuickPickItem = vscode.QuickPickItem & { configDir?: string; accountName?: string; limit?: LimitInfo };
  const available: AccountQuickPickItem[] = [];
  const limitedItems: AccountQuickPickItem[] = [];
  for (const r of rows) {
    const accountName = r.email || r.folder;
    const limit = limitOf({ name: accountName, provider: "claude", configDir: r.configDir, email: r.email, usage: r.usage }, undefined, { accounts: allAccounts });
    if (limit) {
      limitedItems.push({
        label: `$(circle-slash) ${accountName}`,
        description: [formatQuickPickLimit(limit), r.active && "IDE default", r.plan, r.sameAs && r.folder].filter(Boolean).join(" · "),
        detail: r.usage ? "Usage readings are shown in the Entomatical Accounts section." : "Usage not reported yet.",
        configDir: r.configDir,
        accountName,
        limit,
      });
    } else {
      available.push({
        label: accountName,
        description: [r.active && "IDE default", r.plan, r.sameAs && r.folder].filter(Boolean).join(" · "),
        detail: r.usage ? "Usage readings are shown in the Entomatical Accounts section." : "Usage not reported yet.",
        configDir: r.configDir,
        accountName,
      });
    }
  }
  const items: AccountQuickPickItem[] = [
    ...available,
    ...(limitedItems.length ? [{ label: "At a usage limit", kind: vscode.QuickPickItemKind?.Separator ?? -1 }, ...limitedItems] : []),
  ];
  const pick = await vscode.window.showQuickPick(items, { title: "Switch Claude account", placeHolder: "Default for new IDE chats and new board tasks (all VS Code windows)" });
  if (!pick || pick.configDir === undefined) return;
  if (pick.limit) {
    void vscode.window.showWarningMessage(`Entomatical: ${formatAccountRefusal(pick.accountName || pick.label, pick.limit)}`);
    return;
  }
  await useAccount(pick.configDir);
}

/** Only folders Entomatical lists may be acted on (the request comes from the webview). */
function known(configDir: unknown): string {
  if (typeof configDir !== "string" || !accountFolders().includes(configDir)) throw new Error("Unknown account folder.");
  return configDir;
}

/**
 * A folder Add account may create: directly inside ~/.claude-accounts, with a plain name, not there yet.
 * A sibling such as ~/.claude-accounts-x, or a path with ../, is refused.
 */
function newAccountFolder(dir: unknown): string | undefined {
  if (typeof dir !== "string" || !dir) return undefined;
  const full = path.resolve(dir);
  const name = path.basename(full);
  const plain = /^[\w.@-]+$/.test(name) && !/^\.+$/.test(name);
  return path.dirname(full) === path.resolve(ACCOUNTS_ROOT) && plain && !fs.existsSync(full) ? full : undefined;
}

/** Signs a folder in with `claude auth login --email`, waits for it to finish, then checks who got signed in. */
export async function logIn(dir: unknown, knownEmail?: string): Promise<void> {
  const newFolder = newAccountFolder(dir);
  const configDir = newFolder ?? known(dir);
  // Reauthentication goes straight to the browser; only Add account asks for an email.
  const intended = meantFor(configDir, expected());
  const requested = normal(knownEmail);
  if (!newFolder && intended && requested && intended !== requested) {
    throw new Error(`The folder for ${requested} already belongs to ${intended}.`);
  }
  const prevEmail = accountStatuses().find((s) => s.configDir === configDir)?.email;
  const email = requested ?? intended ?? normal(prevEmail);
  if (newFolder) {
    fs.mkdirSync(ACCOUNTS_ROOT, { recursive: true });
    fs.mkdirSync(newFolder);
    // Keep the chosen address when its sanitized folder name differs, even if the first login is cancelled.
    if (requested && requested !== intended) await state?.update("expectedEmails", { ...expected(), [newFolder]: requested });
  }
  const term = vscode.window.createTerminal({
    name: `Log in ${email || label(configDir)}`,
    shellPath: claudeBinary(),
    shellArgs: ["auth", "login", ...(email ? ["--email", email] : [])],
    cwd: os.homedir(),
    env: claudeAccountEnv(configDir),
    iconPath: new vscode.ThemeIcon("account"),
  });
  term.show();
  void vscode.window.showInformationMessage(`Finish signing in${email ? ` as ${email}` : ""} in your browser. Entomatical notices when you are done.`);
  const exit = await waitForTerminalExit(term);
  if (exit?.reason === vscode.TerminalExitReason.User) return void vscode.window.showWarningMessage(`Entomatical: Sign-in for ${label(configDir)} was cancelled.`);
  if (exit?.code === undefined || exit.reason !== vscode.TerminalExitReason.Process) {
    return void vscode.window.showWarningMessage(`Entomatical: Sign-in for ${label(configDir)} was not confirmed. Check the login terminal.`);
  }
  if (exit.code !== 0) return void vscode.window.showWarningMessage(`Entomatical: Sign-in for ${label(configDir)} failed (exit code ${exit.code}). Check the login terminal.`);
  term.dispose();
  const now = await freshAuthStatus(configDir, claudeBinary());
  if (!now) return void vscode.window.showWarningMessage(`Entomatical: Could not verify the current sign-in for ${label(configDir)}.`);
  if (configDir && !sameFolder(configDir, "") && email && !meantFor(configDir, expected())) await state?.update("expectedEmails", { ...expected(), [configDir]: email });
  cancelUsage(configDir);
  clearAccountQuota("claude", configDir, [usageKey(configDir, "claude"), prevEmail, now.email]); // never show the previous login's quota
  await rescan();
  const listed = accountStatuses().find(s => s.configDir === configDir);
  const wanted = meantFor(configDir, expected()) ?? email;
  if (!listed || listed.loggedIn !== now.loggedIn || listed.email !== now.email || (email && wanted !== email)) {
    return void vscode.window.showWarningMessage(`Entomatical: The sign-in for ${label(configDir)} changed during verification. Check the account and try again.`);
  }
  if (!now.loggedIn) return void vscode.window.showWarningMessage(`Entomatical: ${label(configDir)} is not logged in.`);
  if (wanted && now.email !== wanted) {
    const retry = await vscode.window.showWarningMessage(
      `Entomatical: Could not verify ${wanted} in ${label(configDir)}. Claude reported ${now.email || "no email"}.`,
      {
        modal: true,
        detail: `This folder belongs to ${wanted}. Check the account in your browser or open the login link in a private window, then try again.`,
      },
      "Try again",
    );
    if (retry === "Try again") await logIn(configDir, wanted);
    return;
  }
  void vscode.window.showInformationMessage(`Entomatical: ${label(configDir)} is signed in${now.email ? ` as ${now.email}` : ""}.`);
  await refreshAccountUsage(configDir);
}

export async function logOut(dir: unknown): Promise<void> {
  const configDir = known(dir);
  const row = accountRows().find((r) => r.configDir === configDir);
  const ok = await vscode.window.showWarningMessage(`Log ${row?.email ?? label(configDir)} out of ${label(configDir)}?`, { modal: true }, "Log out");
  if (ok !== "Log out") return;
  cancelUsage(configDir);
  const env = { ...process.env };
  for (const [key, value] of Object.entries(claudeAccountEnv(configDir))) {
    if (value === null) delete env[key];
    else env[key] = value;
  }
  const run = claudeCommand(claudeBinary(), ["auth", "logout"], env);
  await promisify(execFile)(run.file, run.args, { env, timeout: 30_000, windowsHide: true, ...(run.verbatim ? { windowsVerbatimArguments: true } : {}) });
  forgetAuthStatus(configDir);
  clearAccountQuota("claude", configDir, [usageKey(configDir, "claude"), row?.email]);
  await rescan();
}

/** Moves an extra account folder to the trash, so it can be restored, and forgets it. */
export async function removeAccount(dir: unknown): Promise<void> {
  const configDir = known(dir);
  if (!configDir) throw new Error("The main account (~/.claude) cannot be removed.");
  if (sameFolder(configDir, activeConfigDir())) throw new Error("This account is the IDE default. Choose another account first.");
  const row = accountRows().find((r) => r.configDir === configDir);
  const ok = await vscode.window.showWarningMessage(`Remove ${row?.email ?? label(configDir)}?`, {
    modal: true,
    detail: `Moves ${configDir} to the trash, with its sign-in and chat history. Tasks that use this account can no longer resume.`,
  }, "Remove");
  if (ok !== "Remove") return;
  cancelUsage(configDir);
  await vscode.workspace.fs.delete(vscode.Uri.file(configDir), { recursive: true, useTrash: true });
  forgetAuthStatus(configDir);
  clearAccountQuota("claude", configDir, [usageKey(configDir, "claude"), row?.email]);
  const { [configDir]: _, ...rest } = state?.get<Record<string, string>>("expectedEmails", {}) ?? {};
  await state?.update("expectedEmails", rest);
  await rescan();
}

/** A new folder in ~/.claude-accounts, named after the email, then logged in. */
export async function addAccount(): Promise<void> {
  const email = await vscode.window.showInputBox({
    title: "Add a Claude account",
    prompt: "Email of the Claude account",
    validateInput: (v) => (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? undefined : "Enter an email address"),
  });
  if (!email) return;
  const existing = accountRows().find((r) => !r.provider && r.loggedIn && !r.expected && r.email === normal(email));
  if (existing) return void vscode.window.showInformationMessage(`Entomatical: ${email} is already signed in (${existing.folder}).`);
  await logIn(path.join(ACCOUNTS_ROOT, normal(email)!.replace(/[^\w.@-]/g, "_")), normal(email));
}

// Grok owns each profile's credentials. Folder names are user labels, not verified identities.
const GROK_ACCOUNTS = path.join(os.homedir(), ".grok-accounts");
const GROK_DEFAULT = path.join(os.homedir(), ".grok");
interface GrokQuotaState { fileStamp: string; email?: string; attemptedAt: number; reading?: GrokWeeklyQuota }
const grokQuotas = new Map<string, GrokQuotaState>();

/** A profile may be signed out or reassigned outside the board. Never attribute the former login's reading to its replacement. */
function grokQuotaState(dir: string): GrokQuotaState | undefined {
  const previous = grokQuotas.get(dir);
  let fileStamp: string | undefined;
  try {
    const st = fs.statSync(path.join(dir, "auth.json"));
    fileStamp = `${st.ino}:${st.mtimeMs}:${st.ctimeMs}:${st.size}`;
  } catch { /* signed out */ }
  if (previous && previous.fileStamp === fileStamp) return previous;
  const login = fileStamp && grokSignIn(dir);
  if (previous && fileStamp && login && login.signedIn && login.email && login.email === previous.email) {
    previous.fileStamp = fileStamp; // a token refresh on the same account
    return previous;
  }
  if (previous) {
    grokQuotas.delete(dir);
    cancelUsage(dir);
    clearAccountQuota("grok", dir, [usageKey(dir, "grok"), previous.email]);
  }
  if (!fileStamp || !login || !login.signedIn) return undefined;
  const current: GrokQuotaState = { fileStamp, email: login.email, attemptedAt: 0 };
  grokQuotas.set(dir, current);
  return current;
}
function readGrokFolders(): string[] {
  let profiles: string[] = [];
  try { profiles = fs.readdirSync(GROK_ACCOUNTS, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(GROK_ACCOUNTS, e.name)); }
  catch { /* no managed profiles yet */ }
  try { if (fs.statSync(GROK_DEFAULT).isDirectory()) profiles.unshift(GROK_DEFAULT); } catch { /* no default profile */ }
  return profiles;
}
const listGrokFolders = typeof perPass === "function" ? perPass((): string[] => readGrokFolders()) : (_key: string) => readGrokFolders();
function grokFolders(): string[] { return listGrokFolders("").slice(); }
/** Drop cache entries for Grok profile folders removed outside Entomatical. */
function pruneGrokCaches(currentFolders: readonly string[]) {
  const active = new Set(currentFolders);
  for (const dir of [...grokQuotas.keys()]) {
    if (!active.has(dir)) {
      grokQuotas.delete(dir);
      cancelUsage(dir);
    }
  }
  for (const key of [...providerCache.keys()]) {
    if (key.startsWith("grok:") && !active.has(key.slice(5))) {
      providerCache.delete(key);
      const timer = providerTimers.get(key);
      if (timer) { clearTimeout(timer); providerTimers.delete(key); }
    }
  }
  const managedPrefix = GROK_ACCOUNTS + path.sep;
  for (const dir of [...usageErrors.keys()]) {
    if ((dir === GROK_DEFAULT || dir.startsWith(managedPrefix)) && !active.has(dir)) usageErrors.delete(dir);
  }
}
/** Configured task profiles. These labels do not assert that a provider is signed in. */
export function externalProviderAccounts(): { name: string; configDir: string; provider: "grok" | "antigravity"; weeklyQuota?: GrokWeeklyQuota }[] {
  return [
    ...grokFolders().map((dir) => {
      const quota = grokQuotaState(dir);
      const weeklyQuota = usageErrors.has(dir) ? undefined : quota?.reading;
      return { name: `Grok · ${dir === GROK_DEFAULT ? "~/.grok" : path.basename(dir)}`, configDir: dir, provider: "grok" as const, ...(weeklyQuota && { weeklyQuota }) };
    }),
    ...(state?.get<boolean>("antigravityAccount", false) ? [(() => {
      const { email } = providerInfo("antigravity", () => antigravitySignIn());
      return { name: email ? `Antigravity · ${email}` : "Antigravity", configDir: "", provider: "antigravity" as const };
    })()] : []),
  ];
}
function knownGrok(dir: unknown): string {
  if (typeof dir !== "string" || !grokFolders().includes(dir)) throw new Error("Unknown Grok account folder.");
  return dir;
}
/** The installed grok or agy, else its full path from PATH on Windows (acpBinary; audit of 3 December 2026, finding 1). */
const providerBinary = (provider: "grok" | "antigravity"): string => acpBinary(provider);
function providerTerminal(provider: "grok" | "antigravity", dir: string, login: boolean): vscode.Terminal {
  const providerKeys = provider === "grok"
    ? ["XAI_API_KEY", "GROK_DEPLOYMENT_KEY"]
    : ["GEMINI_HOME", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "AGY_ADC_AUTH"];
  const sharedStrip = new Set(["ENTOMATICAL_OPERATOR_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "ASANA_PAT"]);
  const keys = [...providerKeys, ...Object.keys(process.env).filter((key) => sharedStrip.has(key.toUpperCase()))];
  const cleared = Object.fromEntries([...new Set([...keys, ...Object.keys(process.env).filter((key) => providerKeys.includes(key.toUpperCase()))])].map((key) => [key, null]));
  return vscode.window.createTerminal({
    name: `${login ? "Sign in" : "Open"} ${provider === "grok" ? `Grok · ${path.basename(dir)}` : "Antigravity"}`,
    shellPath: providerBinary(provider),
    shellArgs: login ? (provider === "grok" ? ["login"] : ["acp", "--login"]) : [],
    cwd: os.homedir(),
    env: provider === "grok" ? { ...cleared, GROK_HOME: dir } : cleared,
    iconPath: new vscode.ThemeIcon("account"),
  });
}
const providerLogins = new Set<string>();
/** A successful shared sign-in can change whose ACP default is displayed, even when agy reports no email. */
export const antigravityLoginId = (): string => state?.get<string>("antigravityLoginId", "") ?? "";
async function providerLogin(provider: "grok" | "antigravity", dir: string): Promise<void> {
  const key = `${provider}:${dir}`;
  if (providerLogins.has(key)) throw new Error("Sign-in is already in progress for this account.");
  providerLogins.add(key);
  try {
    const term = providerTerminal(provider, dir, true);
    term.show();
    void vscode.window.showInformationMessage(provider === "grok"
      ? "Follow the Grok sign-in instructions in the terminal. The folder name is a label; Entomatical cannot verify the identity."
      // agy shows a code after the browser step and waits for it in the terminal: on 6 November 2026 a sign-in finished in the browser alone
      // sat there unfinished because this message did not say so (F86).
      : "Sign in with Google in the browser, then paste the code it shows into the \"Sign in Antigravity\" terminal and press Enter. Antigravity uses its shared local sign-in.");
    const exit = await waitForTerminalExit(term);
    if (exit?.code === 0) {
      term.dispose();
      if (provider === "antigravity") {
        const prevEmail = providerCache.get("antigravity")?.info?.email;
        providerCache.delete("antigravity");
        await state?.update("antigravityLoginId", randomUUID());
        cancelUsage(AGY_DIR);
        clearAccountQuota("antigravity", AGY_DIR, ["antigravity", prevEmail]);
        void refreshAccountUsage(AGY_DIR);
      }
      if (provider === "grok") {
        clearAccountQuota("grok", dir, [usageKey(dir, "grok"), grokQuotas.get(dir)?.email]);
        void refreshAccountUsage(dir);
      }
      void vscode.window.showInformationMessage("Sign-in finished.");
    } else {
      void vscode.window.showWarningMessage("Sign-in did not finish successfully. Check the terminal.");
    }
  } finally {
    providerLogins.delete(key);
    for (const timer of providerTimers.values()) clearTimeout(timer);
    providerTimers.clear();
    providerCache.clear();
    changed.fire();
  } // the row shows the new sign-in at once
}
export async function addGrokAccount(): Promise<void> {
  const label = (await vscode.window.showInputBox({ title: "Add a Grok account", prompt: "A label for this Grok account (letters, numbers, @, dot, dash or underscore)" }))?.trim();
  if (!label) return;
  if (!/^[\w@-][\w.@-]{0,79}$/.test(label) || /\.$/.test(label) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(label)) throw new Error("Enter a valid account label.");
  fs.mkdirSync(GROK_ACCOUNTS, { recursive: true });
  const dir = path.join(GROK_ACCOUNTS, label);
  try { fs.mkdirSync(dir); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new Error("A Grok account with that label already exists.");
    throw e;
  }
  changed.fire();
  await providerLogin("grok", dir);
}
export const grokLogIn = (dir: unknown) => providerLogin("grok", knownGrok(dir));
export function openGrok(dir: unknown): void { providerTerminal("grok", knownGrok(dir), false).show(); }
export async function removeGrokAccount(dir: unknown): Promise<void> {
  const folder = knownGrok(dir);
  if (folder === GROK_DEFAULT) throw new Error("The default Grok profile cannot be removed.");
  const ok = await vscode.window.showWarningMessage(`Remove Grok account ${path.basename(folder)}?`,
    { modal: true, detail: "Moves this profile and its Grok sign-in and history to the trash. Open sessions may still use it." }, "Remove");
  if (ok !== "Remove") return;
  await vscode.workspace.fs.delete(vscode.Uri.file(folder), { recursive: true, useTrash: true });
  const prevEmail = grokQuotas.get(folder)?.email;
  grokQuotas.delete(folder);
  const cacheKey = `grok:${folder}`;
  const pendingTimer = providerTimers.get(cacheKey);
  if (pendingTimer) { clearTimeout(pendingTimer); providerTimers.delete(cacheKey); }
  providerCache.delete(cacheKey);
  cancelUsage(folder);
  clearAccountQuota("grok", folder, [usageKey(folder, "grok"), prevEmail]);
  changed.fire();
}
export async function addAntigravityAccount(): Promise<void> {
  await state?.update("antigravityAccount", true);
  changed.fire();
  void discoverAntigravityModels().then(() => changed.fire()); // F88: the form's models, without waiting for the 15-minute scan
  void refreshAccountUsage(AGY_DIR);
  // Antigravity has one shared Google sign-in per machine, often already working. A forced `agy acp --login` could replace it with
  // another Google account, so connecting only adds the row and offers sign-in (found in the 5 November 2026 Windows check, F86).
  const pick = await vscode.window.showInformationMessage(
    "Antigravity added. It uses the Google sign-in Antigravity already has on this machine. Sign in only if Antigravity is not signed in yet.", "Sign in");
  if (pick === "Sign in") await providerLogin("antigravity", "");
}
export const antigravityLogIn = () => providerLogin("antigravity", "");
export function openAntigravity(): void { providerTerminal("antigravity", "", false).show(); }
export async function hideAntigravityAccount(): Promise<void> {
  const prevEmail = providerCache.get("antigravity")?.info?.email;
  providerCache.delete("antigravity");
  cancelUsage(AGY_DIR);
  clearAccountQuota("antigravity", AGY_DIR, ["antigravity", prevEmail]);
  await state?.update("antigravityAccount", false);
  changed.fire();
}

/** Signs Codex in with its own `codex login` (browser), waits for it, then reads who got signed in. */
export async function codexLogIn(): Promise<void> {
  cancelUsage(CODEX_DIR);
  const prevEmail = codexStatus()?.email;
  clearAccountQuota("codex", CODEX_DIR, ["codex", prevEmail]); // never show the previous login's quota
  const login = codexCommand(["login"], os.homedir()); // in WSL mode, the WSL Codex signs in to its own ~/.codex
  const stripKeys = new Set(["ENTOMATICAL_OPERATOR_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY"]);
  const termEnv: Record<string, string | null> = Object.fromEntries(
    [...new Set([...stripKeys, ...Object.keys(process.env).filter((k) => stripKeys.has(k.toUpperCase()))])].map((k) => [k, null]),
  );
  if (login.env && login.env.WSLENV !== process.env.WSLENV) termEnv.WSLENV = login.env.WSLENV ?? null;
  if (login.env && login.env.PATH !== process.env.PATH) termEnv.PATH = login.env.PATH ?? null;
  const term = vscode.window.createTerminal({ name: "Log in Codex", shellPath: login.file, shellArgs: login.args, cwd: os.homedir(), env: termEnv, iconPath: new vscode.ThemeIcon("account") });
  term.show();
  void vscode.window.showInformationMessage("Finish signing in to Codex in your browser. Entomatical notices when you are done.");
  const exit = (await waitForTerminalExit(term))?.code;
  if (exit === 0) term.dispose(); // a failed login stays open so its message can be read
  await rescan();
  if (exit !== 0) {
    return void vscode.window.showWarningMessage(exit === undefined
      ? "Entomatical: Codex sign-in was not confirmed. Check the Log in Codex terminal."
      : `Entomatical: Codex sign-in failed (exit code ${exit}). Check the Log in Codex terminal for the error. An earlier sign-in does not mean this attempt succeeded.`);
  }
  const now = codexStatus();
  if (!now?.loggedIn) return void vscode.window.showWarningMessage("Entomatical: Codex is not logged in.");
  void vscode.window.showInformationMessage(`Entomatical: Codex is signed in as ${now.email ?? "an API key"}.`);
}

export async function codexLogOut(): Promise<void> {
  const prevEmail = codexStatus()?.email;
  const ok = await vscode.window.showWarningMessage(`Log ${prevEmail ?? "Codex"} out of Codex?`, { modal: true }, "Log out");
  if (ok !== "Log out") return;
  cancelUsage(CODEX_DIR);
  const logout = codexCommand(["logout"]);
  await promisify(execFile)(logout.file, logout.args, { env: logout.env, timeout: 30_000, windowsHide: true });
  clearAccountQuota("codex", CODEX_DIR, ["codex", prevEmail]);
  await rescan();
}
