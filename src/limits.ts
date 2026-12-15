/** Size limits shared by the helpers (4 November 2026 review, item 2.4). */
export const DRAFT_LIMIT = 24_000, ANSWERS_LIMIT = 8_000, TITLE_DRAFT_LIMIT = 6_000;
/** Refine draft's handoff mode (plan 70d079 step 4): the handoff doc's text may be this long. */
export const HANDOFF_LIMIT = 60_000;
export const oversize = (text: string): { chars: number; limit: number } | undefined => text.length > DRAFT_LIMIT ? { chars: text.length, limit: DRAFT_LIMIT } : undefined;

// Canonical usage-limit record (FR-26, docs/plans/2026-12-01-usage-limit-lockout.md).
import * as fs from "fs";
import * as path from "path";
import { accountStatuses, readUsage, sameFolder, USAGE_DIR, usageKey, writeFileAtomic, type Usage, type UsageWindow } from "./sessions";
import { withLock } from "./jobs";
import { CODEX_DIR, codexStatus } from "./codex";
import { hostClock } from "./local-time";
import { familyLabel, parseModel } from "./models";
import type { GrokWeeklyQuota } from "./acp";
import { AGY_DIR } from "./providerUsage";
import { tryOr } from "./util";

export type LimitProvider = "claude" | "codex" | "grok" | "antigravity";

export interface LimitAccount { name: string; provider?: string; configDir?: string; email?: string; usage?: Usage; weeklyQuota?: GrokWeeklyQuota; }
export interface RefusalEntry { provider: LimitProvider; login: string; model?: string; window: string; until: number; untilKnown: boolean; at: number; source: string; message: string; }
export interface SuccessEntry { provider: LimitProvider; login: string; model?: string; at: number; kind: "stop" | "rate_limit_allowed"; }
export interface LimitsStore { v: 1; refusals: RefusalEntry[]; successes: SuccessEntry[]; }
export interface LimitInfo { window: string; until: number; untilKnown: boolean; source: string; model?: string; }
export interface PostedLimit { window: string; until: number; untilKnown: boolean; }
export interface AccountLimitState { account?: PostedLimit; models?: Record<string, PostedLimit>; }
export type LimitsState = Record<string, AccountLimitState>;
export interface ParsedLimit { window: string; model?: string; until?: number; untilKnown: boolean; }
export interface LimitContext { accounts?: readonly LimitAccount[]; dir?: string; now?: number; knownDirs?: readonly string[]; }

export const FIVE_HOURS_MS = 5 * 3_600_000, CLAUDE_FALLBACK_ORDER = ["fable", "opus", "sonnet", "haiku"] as const;
const SUCCESS_RETENTION_MS = 8 * 86_400_000, D6_QUERY_COOLDOWN_MS = 15 * 60_000;
export const limitsDir = (dir?: string): string => dir ?? (process.env.ENTOMATICAL_USAGE_DIR || USAGE_DIR);
export const limitsFile = (dir?: string): string => path.join(limitsDir(dir), "limits.json");
export const normalizeProvider = (provider?: string): LimitProvider => provider === "codex" || provider === "grok" || provider === "antigravity" ? provider : "claude";
export const windowNameForMinutes = (m: number): string => m === 300 ? "5-hour limit" : m === 7 * 1440 ? "weekly limit" : m < 1440 ? `${m / 60}-hour limit` : `${m / 1440}-day limit`;

export function normalizeModelKey(provider: LimitProvider, model?: string): string | undefined {
  const raw = model?.trim();
  if (!raw) return undefined;
  const parsed = parseModel(provider, raw);
  if (parsed?.family) return parsed.family;
  const low = raw.toLowerCase();
  return low === "model" || low === "default" ? undefined : low;
}

const isEmail = (s: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);

/** Canonical login identifier for an account so multiple folders signed into the same login share limits (D5). */
export function loginOf(account: LimitAccount, allAccounts?: readonly LimitAccount[]): string {
  const provider = normalizeProvider(account.provider), direct = account.email?.trim().toLowerCase();
  if (direct) return direct;
  if (provider === "antigravity") return "antigravity";
  const dir = provider === "codex" ? (account.configDir || CODEX_DIR) : (account.configDir ?? "");
  const peerMatch = (p: LimitAccount) => normalizeProvider(p.provider) === provider && !!p.email && (
    provider === "claude" ? sameFolder(p.configDir ?? "", dir) : provider === "codex" ? (p.configDir || CODEX_DIR) === dir : p.configDir === dir
  );
  const peerEmail = (allAccounts?.find(peerMatch)
    ?? (provider === "claude" ? accountStatuses().find((s) => s.loggedIn && s.email && sameFolder(s.configDir, dir))
      : provider === "codex" && dir === CODEX_DIR ? allAccounts?.find((a) => normalizeProvider(a.provider) === "codex" && !!a.email) : undefined))?.email;
  if (peerEmail) return peerEmail.trim().toLowerCase();
  if (provider === "claude") {
    const stripped = account.name.replace(/\s*\([^)]*\)\s*$/, "").trim().toLowerCase();
    return isEmail(stripped) ? stripped : usageKey(dir, "claude").toLowerCase();
  }
  if (provider === "codex") {
    const stripped = account.name.replace(/^Codex\s*[·:]\s*/i, "").replace(/\s*\([^)]*\)\s*$/, "").trim().toLowerCase();
    if (isEmail(stripped)) return stripped;
    if (dir !== CODEX_DIR) return usageKey(dir, "codex").toLowerCase();
    const live = codexStatus();
    return live?.loggedIn && live.email ? live.email.trim().toLowerCase() : "codex";
  }
  return dir ? usageKey(dir, "grok").toLowerCase() : account.name.trim().toLowerCase() || "grok";
}

// ---- Store persistence (atomic read-merge-write, stat-cached reads) ----

let storeCache: { file: string; stamp: string; store: LimitsStore } | undefined;
const emptyStore = (): LimitsStore => ({ v: 1, refusals: [], successes: [] });
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v), isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object";

function sanitizeStore(raw: unknown): LimitsStore {
  if (!isObj(raw)) return emptyStore();
  const base = (v: unknown) => isObj(v) && typeof v.provider === "string" && typeof v.login === "string" && isNum(v.at);
  const refusals: RefusalEntry[] = Array.isArray(raw.refusals) ? raw.refusals.filter((r): r is RefusalEntry => base(r) && typeof r.window === "string" && isNum(r.until)).map((r) => ({
    provider: normalizeProvider(r.provider), login: r.login.trim().toLowerCase(), ...(r.model ? { model: String(r.model).trim().toLowerCase() } : {}),
    window: r.window, until: r.until, untilKnown: !!r.untilKnown, at: r.at, source: typeof r.source === "string" ? r.source : "", message: typeof r.message === "string" ? r.message.slice(0, 200) : "",
  })) : [];
  const successes: SuccessEntry[] = Array.isArray(raw.successes) ? raw.successes.filter((s): s is SuccessEntry => base(s)).map((s) => ({
    provider: normalizeProvider(s.provider), login: s.login.trim().toLowerCase(), ...(s.model ? { model: String(s.model).trim().toLowerCase() } : {}),
    at: s.at, kind: s.kind === "rate_limit_allowed" ? "rate_limit_allowed" : "stop",
  })) : [];
  return { v: 1, refusals, successes };
}

function readLimitsStoreUnlocked(file: string): LimitsStore {
  try { return sanitizeStore(JSON.parse(fs.readFileSync(file, "utf8"))); }
  catch (e) { if ((e as NodeJS.ErrnoException)?.code === "ENOENT" || e instanceof SyntaxError) return emptyStore(); throw e; }
}

export function readLimitsStore(dir?: string): LimitsStore {
  const file = limitsFile(dir);
  let stamp: string;
  try { const st = fs.statSync(file); stamp = `${st.ino}:${st.mtimeMs}:${st.size}`; } catch { if (storeCache?.file === file) storeCache = undefined; return emptyStore(); }
  if (storeCache?.file === file && storeCache.stamp === stamp) return storeCache.store;
  return tryOr(() => { const store = sanitizeStore(JSON.parse(fs.readFileSync(file, "utf8"))); storeCache = { file, stamp, store }; return store; }, emptyStore());
}

function writeLimitsStore(store: LimitsStore, dir?: string, now = Date.now()): LimitsStore {
  const file = limitsFile(dir), cleaned: LimitsStore = { v: 1, refusals: store.refusals.filter((r) => r.until > now), successes: store.successes.filter((s) => now - s.at < SUCCESS_RETENTION_MS) };
  fs.mkdirSync(limitsDir(dir), { recursive: true });
  writeFileAtomic(file, JSON.stringify(cleaned, null, 2));
  storeCache = tryOr(() => { const st = fs.statSync(file); return { file, stamp: `${st.ino}:${st.mtimeMs}:${st.size}`, store: cleaned }; }, undefined);
  return cleaned;
}

export function clearLimitsCache(): void { storeCache = undefined; }
export interface RecordRefusalInput { provider: LimitProvider; login: string; model?: string; window?: string; until?: number; untilKnown?: boolean; at?: number; source: string; message?: string; }
export interface RecordSuccessInput { provider: LimitProvider; login: string; model?: string; at?: number; kind?: "stop" | "rate_limit_allowed"; }

function withStoreLock<T>(dir: string | undefined, fn: (current: LimitsStore) => T): T {
  const file = limitsFile(dir);
  fs.mkdirSync(limitsDir(dir), { recursive: true });
  return withLock(file, () => fn(readLimitsStoreUnlocked(file)));
}

export function recordRefusal(input: RecordRefusalInput, dir?: string): RefusalEntry {
  const now = Date.now(), at = isNum(input.at) ? input.at : now, provider = normalizeProvider(input.provider);
  const login = input.login.trim().toLowerCase(), model = normalizeModelKey(provider, input.model);
  const hasUntil = isNum(input.until) && input.until > 0, untilKnown = input.untilKnown !== undefined ? (input.untilKnown && hasUntil) : hasUntil;
  const until = untilKnown ? input.until! : (hasUntil && input.until! > at ? input.until! : at + FIVE_HOURS_MS);
  const window = input.window?.trim() || (model ? `${familyLabel(model)} weekly limit` : "usage limit");
  const entry: RefusalEntry = { provider, login, ...(model ? { model } : {}), window, until, untilKnown, at, source: input.source, message: (input.message ?? "").replace(/\s+/g, " ").trim().slice(0, 200) };
  return withStoreLock(dir, (current) => {
    const key = (r: RefusalEntry) => `${r.provider}\0${r.login}\0${r.model ?? ""}\0${r.window}`, targetKey = key(entry);
    if (!entry.untilKnown) {
      const covered = current.refusals.find((r) => r.until > now && r.untilKnown && r.provider === entry.provider && r.login === entry.login &&
        (r.model ?? "") === (entry.model ?? "") && entry.at <= r.until && (r.window === entry.window || entry.window === "usage limit") &&
        !current.successes.some((s) => s.provider === entry.provider && s.login === entry.login && (!entry.model || s.model === entry.model) && s.at > r.at));
      if (covered) return covered;
    }
    const refusals = current.refusals.filter((r) => r.until > now && key(r) !== targetKey &&
      !(r.provider === entry.provider && r.login === entry.login && (r.model ?? "") === (entry.model ?? "") && !r.untilKnown && entry.untilKnown));
    refusals.push(entry);
    writeLimitsStore({ v: 1, refusals, successes: current.successes }, dir, now);
    return entry;
  });
}

export function recordSuccess(input: RecordSuccessInput, dir?: string): SuccessEntry {
  const now = Date.now(), at = isNum(input.at) ? input.at : now, provider = normalizeProvider(input.provider);
  const entry: SuccessEntry = { provider, login: input.login.trim().toLowerCase(), ...(normalizeModelKey(provider, input.model) ? { model: normalizeModelKey(provider, input.model) } : {}), at, kind: input.kind ?? "stop" };
  return withStoreLock(dir, (current) => {
    const key = (s: SuccessEntry) => `${s.provider}\0${s.login}\0${s.model ?? ""}`, targetKey = key(entry), existing = current.successes.find((s) => key(s) === targetKey);
    if (existing && existing.at >= entry.at) return existing;
    writeLimitsStore({ v: 1, refusals: current.refusals, successes: [...current.successes.filter((s) => key(s) !== targetKey), entry] }, dir, now);
    return entry;
  });
}

export function clearLimitsForLogin(provider: LimitProvider, login: string, dir?: string): void {
  const low = login.trim().toLowerCase(), file = limitsFile(dir);
  if (!fs.existsSync(file)) { if (storeCache?.file === file) storeCache = undefined; return; }
  withStoreLock(dir, (current) => {
    const refusals = current.refusals.filter((r) => !(r.provider === provider && r.login === low));
    const successes = current.successes.filter((s) => !(s.provider === provider && s.login === low));
    if (refusals.length !== current.refusals.length || successes.length !== current.successes.length) writeLimitsStore({ v: 1, refusals, successes }, dir);
  });
}

// ---- D6 usage-query throttle (at most once per account per 15 minutes) ----

const d6QueryAt = new Map<string, number>();
export function shouldQueryUsageOnRefusal(provider: LimitProvider, login: string, now = Date.now()): boolean {
  if (provider !== "claude" && provider !== "codex" && provider !== "antigravity") return false;
  const key = `${provider}:${login.trim().toLowerCase()}`;
  if (now - (d6QueryAt.get(key) ?? 0) < D6_QUERY_COOLDOWN_MS) return false;
  d6QueryAt.set(key, now); return true;
}
export function resetD6QueryThrottle(): void { d6QueryAt.clear(); }

// ---- Message parser (Section 2a & Section 9) ----

export const BILLING_ERROR_RE = new RegExp([
  "subscription.{0,30}(?:past[ _-]?due|expired|inactive|suspended|cancell?ed|unpaid)",
  "billing.{0,30}(?:past[ _-]?due|error|issue|required|disabled|locked|inactive|hard[ _-]?limit)",
  "payment.{0,30}(?:required|failed|past[ _-]?due|overdue|declined)",
  "credit balance.{0,30}(?:too low|exhausted|empty|zero)",
  "\\binsufficient[_ ]quota\\b",
  "account.{0,30}(?:past[ _-]?due|suspended|delinquent|unpaid)",
  "\\bHTTP\\s*402\\b", "\\bpayment_required\\b", "\\bbilling_hard_limit_reached\\b",
].join("|"), "i");

const NON_LIMIT_RE = new RegExp([
  "\\bauthentication_failed\\b", "\\boauth_org_not_allowed\\b", "\\bserver_error\\b", "\\binvalid_request\\b",
  "selected model is at capacity", "\\bat capacity\\b", "token.{0,30}revoked", "revoked.{0,30}token",
  "\\brefresh_token_reused\\b", "\\binvalid_grant\\b", "no (?:longer offers a )?selectable model",
  "no such host", "\\bENOTFOUND\\b", "\\bECONNREFUSED\\b", "quota summary could not load", BILLING_ERROR_RE.source,
].join("|"), "i");

const CLAUDE_LIMIT_RE = /You(?:['’]ve|\s+have)\s+(?:hit|reached)\s+your\s+(?:(?<name>[^·.]+?)\s+)?limit(?:\s*·\s*resets\s+(?<when>[^.(\r\n]+?)\s*(?:\((?<tz>[^)]+)\))?(?=[.\r\n]|$))?/i;
const CODEX_TRY_AGAIN_RE = /try again at\s+(?<when>.+?)\.?$/i;
const GENERAL_LIMIT_RE = /\b429\b|rate[- ]?limit|usage[- ]?limit|\bquota\b/i;
const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

function wallClockParts(ms: number, timeZone?: string) {
  return tryOr(() => {
    const parts = new Intl.DateTimeFormat("en-US", { ...(timeZone ? { timeZone } : {}), year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(ms);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? NaN);
    const year = get("year"), month = get("month"), day = get("day"), rawH = get("hour"), hour = rawH === 24 ? 0 : rawH, minute = get("minute"), second = get("second");
    return [year, month, day, hour, minute, second].some((n) => !Number.isFinite(n)) ? undefined : { year, month, day, hour, minute, second };
  }, undefined);
}

function zonedWallClockToUtcMs(year: number, month: number, day: number, hour: number, minute: number, timeZone?: string): number | undefined {
  if (!timeZone) { const t = new Date(year, month - 1, day, hour, minute, 0, 0).getTime(); return Number.isFinite(t) ? t : undefined; }
  const target = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const s = wallClockParts(guess, timeZone);
    if (!s) return undefined;
    const diff = target - Date.UTC(s.year, s.month - 1, s.day, s.hour, s.minute, s.second, 0);
    if (diff === 0) return guess;
    guess += diff;
  }
  return guess;
}

const resolveHour = (h: number, ampm?: string): number | undefined =>
  !ampm ? (h >= 0 && h <= 23 ? h : undefined) : h >= 1 && h <= 12 ? (ampm === "am" ? (h === 12 ? 0 : h) : (h === 12 ? 12 : h + 12)) : undefined;

function parseTimeOfDay(text: string): { hour: number; minute: number } | undefined {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*$/i.exec(text), hour = m ? resolveHour(Number(m[1]), m[3]?.toLowerCase()) : undefined, minute = m?.[2] ? Number(m[2]) : 0;
  return hour !== undefined && minute >= 0 && minute <= 59 ? { hour, minute } : undefined;
}

/** Parses Claude's reset text (`4am`, `8:40am`, `Nov 6, 1pm`, `Dec 3, 8pm`) in `timeZone` relative to `at`. */
export function parseClaudeReset(when: string, timeZone: string | undefined, at: number): number | undefined {
  const clean = when.trim().replace(/\s+/g, " "), ref = wallClockParts(at, timeZone);
  if (!ref) return undefined;
  const dm = /^([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,|\s)+(.+)$/i.exec(clean);
  if (dm) {
    const month = MONTHS[dm[1].toLowerCase()], day = Number(dm[2]), tod = parseTimeOfDay(dm[3]);
    if (!month || !tod || day < 1 || day > 31) return undefined;
    for (let dy = 0; dy <= 1; dy++) {
      const c = zonedWallClockToUtcMs(ref.year + dy, month, day, tod.hour, tod.minute, timeZone);
      if (c !== undefined && c > at && (dy === 0 || c - at <= 60 * 86_400_000)) return c;
    }
    return undefined;
  }
  const tod = parseTimeOfDay(clean);
  if (!tod) return undefined;
  const today = zonedWallClockToUtcMs(ref.year, ref.month, ref.day, tod.hour, tod.minute, timeZone);
  if (today !== undefined && today > at) return today;
  const next = new Date(Date.UTC(ref.year, ref.month - 1, ref.day + 1));
  return zonedWallClockToUtcMs(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), tod.hour, tod.minute, timeZone);
}

/** Parses Codex's local-time reset text, e.g. `Nov 14th, 2026 11:28 AM`. */
export function parseCodexReset(when: string): number | undefined {
  const clean = when.trim().replace(/\b(\d{1,2})(st|nd|rd|th)\b/gi, "$1").replace(/\s+/g, " ");
  const m = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})(?:,|\s+at|\s)+(\d{1,2}):(\d{2})(?:\s*(am|pm))?$/i.exec(clean);
  if (m) {
    const month = MONTHS[m[1].toLowerCase()], day = Number(m[2]), year = Number(m[3]), minute = Number(m[5]), hour = resolveHour(Number(m[4]), m[6]?.toLowerCase());
    if (!month || day < 1 || day > 31 || minute > 59 || hour === undefined) return undefined;
    const t = new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
    return Number.isFinite(t) ? t : undefined;
  }
  const fallback = Date.parse(clean);
  return Number.isFinite(fallback) ? fallback : undefined;
}

const mkParsed = (window: string, until: number | undefined, model?: string): ParsedLimit =>
  ({ window, ...(model ? { model } : {}), ...(until !== undefined ? { until } : {}), untilKnown: until !== undefined });

/** Parses a provider refusal message (Section 2a & Section 9). */
export function parseLimitMessage(provider: LimitProvider, text: string | undefined, opts?: { at?: number; resetsAt?: number; errorCode?: string }): ParsedLimit | undefined {
  const msg = (text ?? "").trim(), errorCode = (opts?.errorCode ?? "").trim();
  if (NON_LIMIT_RE.test(msg) || (errorCode && NON_LIMIT_RE.test(errorCode))) return undefined;
  const at = opts?.at ?? Date.now();
  const eventResetMs = isNum(opts?.resetsAt) && opts!.resetsAt > 0 ? (opts!.resetsAt < 1e12 ? opts!.resetsAt * 1000 : opts!.resetsAt) : undefined;
  if (provider === "claude") {
    const m = CLAUDE_LIMIT_RE.exec(msg);
    if (m) {
      const rawName = m.groups?.name?.trim() ?? "", lowName = rawName.toLowerCase();
      let window = "usage limit", model: string | undefined;
      if (!rawName || lowName === "usage" || lowName === "rate") window = "usage limit";
      else if (/^(?:5[- ]?hour|five[- ]?hour|session)$/i.test(lowName)) window = "5-hour limit";
      else if (/^(?:weekly|7[- ]?day|week)$/i.test(lowName)) window = "weekly limit";
      else {
        const parsed = parseModel("claude", rawName);
        if (parsed?.family) { model = parsed.family; window = `${familyLabel(parsed.family)} weekly limit`; }
        else if (lowName !== "model") { model = lowName; window = `${rawName} weekly limit`; }
      }
      return mkParsed(window, (m.groups?.when ? parseClaudeReset(m.groups.when, m.groups.tz?.trim() || undefined, at) : undefined) ?? eventResetMs, model);
    }
  }
  if (provider === "codex") {
    const tryAgain = CODEX_TRY_AGAIN_RE.exec(msg);
    if (tryAgain) return mkParsed("usage limit", (tryAgain.groups?.when ? parseCodexReset(tryAgain.groups.when) : undefined) ?? eventResetMs);
  }
  return errorCode === "rate_limit" || GENERAL_LIMIT_RE.test(msg) ? mkParsed("usage limit", eventResetMs) : undefined;
}

// ---- Derivation of effective limits from usage files + limits.json ----

interface ReadingCandidate { window: string; until: number; untilKnown: boolean; source: string; model?: string; at: number; }
interface MergedReadings {
  claudeFiveHour?: { pct: number; resets?: number; at: number }; claudeWeek?: { pct: number; resets?: number; at: number };
  claudeScoped: Map<string, { pct: number; resets?: number; at: number }>; codexUsage?: Usage;
  grokQuota?: { pct: number; resetsMs?: number; at: number }; antigravityUsage?: Usage; latestAt: number;
}

function collectReadings(provider: LimitProvider, login: string, account: LimitAccount, ctx?: LimitContext): MergedReadings {
  const dir = limitsDir(ctx?.dir);
  const peers = (ctx?.accounts ?? [account]).filter((a) => normalizeProvider(a.provider) === provider && loginOf(a, ctx?.accounts) === login);
  if (!peers.includes(account)) peers.push(account);
  const out: MergedReadings = { claudeScoped: new Map(), latestAt: 0 };

  if (provider === "claude") {
    const seen = new Set<string>();
    for (const peer of peers) {
      const configDir = peer.configDir ?? "", key = usageKey(configDir, "claude");
      const u = peer.usage ?? (!seen.has(key) ? readUsage(configDir, dir, key, ctx?.knownDirs ? { knownDirs: ctx.knownDirs } : undefined) : undefined);
      seen.add(key);
      if (!u) continue;
      if (u.at > out.latestAt) out.latestAt = u.at;
      if (isNum(u.fiveHour) && (!out.claudeFiveHour || u.at > out.claudeFiveHour.at)) out.claudeFiveHour = { pct: u.fiveHour, resets: u.fiveHourResets, at: u.at };
      if (isNum(u.week) && (!out.claudeWeek || u.at > out.claudeWeek.at)) out.claudeWeek = { pct: u.week, resets: u.weekResets, at: u.at };
      for (const s of u.scoped ?? []) {
        const f = parseModel("claude", s.name)?.family, prev = f ? out.claudeScoped.get(f) : undefined;
        if (f && (!prev || s.at > prev.at)) out.claudeScoped.set(f, { pct: s.pct, resets: s.resets, at: s.at });
      }
    }
  } else if (provider === "grok") {
    for (const peer of peers) {
      const q = peer.weeklyQuota;
      if (q && isNum(q.percentUsed)) {
        const at = Date.parse(q.readAt), safeAt = Number.isFinite(at) ? at : 0, resetsMs = q.resetsAt ? Date.parse(q.resetsAt) : NaN;
        if (!out.grokQuota || safeAt > out.grokQuota.at) { out.grokQuota = { pct: q.percentUsed, resetsMs: Number.isFinite(resetsMs) ? resetsMs : undefined, at: safeAt }; if (safeAt > out.latestAt) out.latestAt = safeAt; }
        continue;
      }
      const configDir = peer.configDir ?? "", disk = configDir ? readUsage(configDir, dir, usageKey(configDir, "grok")) : undefined;
      if (disk && isNum(disk.week) && (!out.grokQuota || disk.at > out.grokQuota.at)) {
        out.grokQuota = { pct: disk.week, resetsMs: isNum(disk.weekResets) && disk.weekResets > 0 ? disk.weekResets * 1000 : undefined, at: disk.at };
        if (disk.at > out.latestAt) out.latestAt = disk.at;
      }
    }
  } else {
    const isCodex = provider === "codex";
    let best: Usage | undefined;
    for (const peer of peers) {
      const configDir = peer.configDir || (isCodex ? CODEX_DIR : AGY_DIR);
      const u = peer.usage ?? readUsage(configDir, dir, isCodex ? undefined : usageKey(configDir, "antigravity"));
      if (u && (!best || u.at > best.at)) { best = u; if (u.at > out.latestAt) out.latestAt = u.at; }
    }
    if (isCodex) out.codexUsage = best; else out.antigravityUsage = best;
  }
  return out;
}

function windowsByGroup(windows: readonly UsageWindow[]): UsageWindow[][] {
  const groups = new Map<string, UsageWindow[]>();
  for (const w of windows) { const g = w.group ?? "", list = groups.get(g) ?? []; if (!groups.has(g)) groups.set(g, list); list.push(w); }
  return [...groups.values()];
}

function pickBestCandidate(list: ReadingCandidate[]): LimitInfo | undefined {
  if (!list.length) return undefined;
  const known = list.filter((c) => c.untilKnown), best = (known.length ? known : list).reduce((a, b) => (b.until > a.until ? b : a));
  return { window: best.window, until: best.until, untilKnown: best.untilKnown, source: best.source, ...(best.model ? { model: best.model } : {}) };
}

const isExhausted = (pct: number | undefined, resets: number | undefined, now: number) => isNum(pct) && pct >= 100 && isNum(resets) && resets * 1000 > now;
const isCleared = (pct: number | undefined, resets: number | undefined, now: number) => pct === undefined || pct < 100 || (isNum(resets) && resets * 1000 <= now);

function computeLoginLimits(provider: LimitProvider, login: string, account: LimitAccount, ctx?: LimitContext) {
  const now = ctx?.now ?? Date.now(), store = readLimitsStore(ctx?.dir), readings = collectReadings(provider, login, account, ctx);
  let latestAccountSuccessAt = 0;
  const latestModelSuccessAt = new Map<string, number>();
  for (const s of store.successes) {
    if (s.provider !== provider || s.login !== login) continue;
    if (s.at > latestAccountSuccessAt) latestAccountSuccessAt = s.at;
    if (s.model && s.at > (latestModelSuccessAt.get(s.model) ?? 0)) latestModelSuccessAt.set(s.model, s.at);
  }
  const accountCandidates: ReadingCandidate[] = [], modelCandidates = new Map<string, ReadingCandidate[]>();
  const addModel = (family: string, c: ReadingCandidate) => { const list = modelCandidates.get(family) ?? []; if (!modelCandidates.has(family)) modelCandidates.set(family, list); list.push(c); };
  const pushAccount = (window: string, until: number, at: number) => accountCandidates.push({ window, until, untilKnown: true, source: "reading", at });

  if (provider === "claude") {
    const fh = readings.claudeFiveHour, wk = readings.claudeWeek;
    if (fh && fh.at >= latestAccountSuccessAt && isExhausted(fh.pct, fh.resets, now)) pushAccount("5-hour limit", fh.resets! * 1000, fh.at);
    if (wk && wk.at >= latestAccountSuccessAt && isExhausted(wk.pct, wk.resets, now)) pushAccount("weekly limit", wk.resets! * 1000, wk.at);
    for (const [family, row] of readings.claudeScoped) if (row.at >= (latestModelSuccessAt.get(family) ?? 0) && isExhausted(row.pct, row.resets, now)) {
      addModel(family, { window: `${familyLabel(family)} weekly limit`, until: row.resets! * 1000, untilKnown: true, source: "reading", model: family, at: row.at });
    }
  } else if (provider === "codex" && readings.codexUsage && readings.codexUsage.at >= latestAccountSuccessAt) {
    const u = readings.codexUsage;
    for (const w of u.windows ?? []) if (isExhausted(w.pct, w.resets, now)) pushAccount(windowNameForMinutes(w.minutes), w.resets! * 1000, u.at);
    if (!u.windows?.length) {
      if (isExhausted(u.fiveHour, u.fiveHourResets, now)) pushAccount("5-hour limit", u.fiveHourResets! * 1000, u.at);
      if (isExhausted(u.week, u.weekResets, now)) pushAccount("weekly limit", u.weekResets! * 1000, u.at);
    }
  } else if (provider === "grok" && readings.grokQuota) {
    const q = readings.grokQuota;
    if (q.pct >= 100 && q.resetsMs !== undefined && q.resetsMs > now && q.at >= latestAccountSuccessAt) pushAccount("weekly limit", q.resetsMs, q.at);
  } else if (provider === "antigravity" && readings.antigravityUsage && readings.antigravityUsage.at >= latestAccountSuccessAt && readings.antigravityUsage.windows?.length) {
    const u = readings.antigravityUsage, groupHits: ReadingCandidate[] = [];
    for (const list of windowsByGroup(u.windows!)) {
      const exhausted = list.filter((w) => isExhausted(w.pct, w.resets, now));
      if (!exhausted.length) { groupHits.length = 0; break; }
      const hit = exhausted.reduce((a, b) => (b.resets! > a.resets! ? b : a));
      groupHits.push({ window: windowNameForMinutes(hit.minutes), until: hit.resets! * 1000, untilKnown: true, source: "reading", at: u.at });
    }
    if (groupHits.length) accountCandidates.push(groupHits.reduce((a, b) => (b.until < a.until ? b : a)));
  }

  const clearedByNewerReading = (r: RefusalEntry): boolean => {
    if (r.model) { const row = provider === "claude" ? readings.claudeScoped.get(r.model) : undefined; return !!row && row.at > r.at && isCleared(row.pct, row.resets, now); }
    if (provider === "claude") {
      const fh = readings.claudeFiveHour, wk = readings.claudeWeek;
      if (r.window === "5-hour limit") return !!fh && fh.at > r.at && isCleared(fh.pct, fh.resets, now);
      if (r.window === "weekly limit") return !!wk && wk.at > r.at && isCleared(wk.pct, wk.resets, now);
      return readings.latestAt > r.at && ((!!fh && fh.at > r.at) || (!!wk && wk.at > r.at)) && (!fh || fh.at <= r.at || isCleared(fh.pct, fh.resets, now)) && (!wk || wk.at <= r.at || isCleared(wk.pct, wk.resets, now));
    }
    if (provider === "codex" && readings.codexUsage && readings.codexUsage.at > r.at) {
      const u = readings.codexUsage;
      return u.windows?.length ? u.windows.every((w) => isCleared(w.pct, w.resets, now)) : (u.fiveHour === undefined || u.fiveHour < 100) && (u.week === undefined || u.week < 100);
    }
    if (provider === "grok" && readings.grokQuota && readings.grokQuota.at > r.at) return readings.grokQuota.pct < 100 || (readings.grokQuota.resetsMs !== undefined && readings.grokQuota.resetsMs <= now);
    if (provider === "antigravity" && readings.antigravityUsage && readings.antigravityUsage.at > r.at && readings.antigravityUsage.windows?.length) {
      return windowsByGroup(readings.antigravityUsage.windows).some((list) => list.every((w) => isCleared(w.pct, w.resets, now)));
    }
    return false;
  };

  for (const r of store.refusals) {
    if (r.provider !== provider || r.login !== login || r.until <= now || (r.model ? (latestModelSuccessAt.get(r.model) ?? 0) : latestAccountSuccessAt) > r.at || clearedByNewerReading(r)) continue;
    const c = { window: r.window, until: r.until, untilKnown: r.untilKnown, source: r.source, at: r.at, ...(r.model ? { model: r.model } : {}) };
    if (r.model) addModel(r.model, c); else accountCandidates.push(c);
  }
  const models = new Map<string, LimitInfo>();
  for (const [family, list] of modelCandidates) { const picked = pickBestCandidate(list); if (picked) models.set(family, picked); }
  return { account: pickBestCandidate(accountCandidates), models };
}

/** The one question everything asks: is `account` (or `model` on `account`) currently at a usage limit? */
export function limitOf(account: LimitAccount | undefined, model?: string, ctx?: LimitContext): LimitInfo | undefined {
  if (!account) return undefined;
  const provider = normalizeProvider(account.provider), computed = computeLoginLimits(provider, loginOf(account, ctx?.accounts), account, ctx);
  if (computed.account) return computed.account;
  if (!model) return undefined;
  const key = normalizeModelKey(provider, model), exact = model.trim().toLowerCase();
  return (key ? computed.models.get(key) : undefined) ?? (exact ? computed.models.get(exact) : undefined);
}

const postLimit = (i: LimitInfo): PostedLimit => ({ window: i.window, until: i.until, untilKnown: i.untilKnown });

/** Projects current active limits for every account onto `state.limits` (posted to the board webview). */
export function buildLimitsState(accounts: readonly LimitAccount[], ctx?: Omit<LimitContext, "accounts">): LimitsState {
  const out: LimitsState = {}, fullCtx: LimitContext = { ...ctx, accounts }, memo = new Map<string, ReturnType<typeof computeLoginLimits>>();
  for (const a of accounts) {
    const provider = normalizeProvider(a.provider), login = loginOf(a, accounts), memoKey = `${provider}\0${login}`;
    const computed = memo.get(memoKey) ?? (() => { const c = computeLoginLimits(provider, login, a, fullCtx); memo.set(memoKey, c); return c; })();
    const entry: AccountLimitState = { ...(computed.account ? { account: postLimit(computed.account) } : {}), ...(computed.models.size ? { models: Object.fromEntries([...computed.models].map(([f, info]) => [f, postLimit(info)])) } : {}) };
    if (entry.account || entry.models) out[a.name] = entry;
  }
  return out;
}

/** Generalized F48/D2 fallback for a Claude card on "Default" whose default model family is limited. */
export function nextClaudeFamily(account: LimitAccount, defaultFamily: string | undefined, ctx?: LimitContext): string | undefined {
  const norm = defaultFamily ? normalizeModelKey("claude", defaultFamily) : undefined;
  if (!norm || !limitOf(account, norm, ctx)?.model) return undefined;
  const idx = CLAUDE_FALLBACK_ORDER.indexOf(norm as typeof CLAUDE_FALLBACK_ORDER[number]);
  const order = idx >= 0 ? [...CLAUDE_FALLBACK_ORDER.slice(idx + 1), ...CLAUDE_FALLBACK_ORDER.slice(0, idx)] : [...CLAUDE_FALLBACK_ORDER];
  return order.find((candidate) => !limitOf(account, candidate, ctx));
}

// ---- Section 4 canonical strings (host & CLI) ----

let _formatHostDate: ((at: number, clock: ReturnType<typeof hostClock>, method: "toLocaleString", options: Intl.DateTimeFormatOptions) => string) | undefined;
const getFormatHostDate = () => (_formatHostDate ??= (require("../media/usage.js") as { formatHostDate(at: number, clock: ReturnType<typeof hostClock>, method: "toLocaleString", options: Intl.DateTimeFormatOptions): string; }).formatHostDate);

export function formatLimitTime(until: number, timeZone?: string): string {
  const opts: Intl.DateTimeFormatOptions = Math.abs(until - Date.now()) > 6 * 86_400_000 ? { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" } : { weekday: "short", hour: "2-digit", minute: "2-digit" };
  try { return timeZone ? new Intl.DateTimeFormat([], { ...opts, timeZone }).format(until) : getFormatHostDate()(until, hostClock(), "toLocaleString", opts); }
  catch { return new Intl.DateTimeFormat([], opts).format(until); }
}

const untilTail = (limit: LimitInfo, timeZone?: string) => limit.untilKnown ? ` until ${formatLimitTime(limit.until, timeZone)}` : ", reset time not reported";
export const formatAccountRefusal = (accountName: string, limit: LimitInfo, timeZone?: string): string =>
  `${accountName} is at its ${limit.window}${untilTail(limit, timeZone)}. Pick another account, or wait for the reset.`;
export const formatModelRefusal = (modelLabelText: string, accountName: string, limit: LimitInfo, timeZone?: string): string =>
  `${modelLabelText} is at its ${limit.window} on ${accountName}${untilTail(limit, timeZone)}. Pick another model, or wait for the reset.`;
export const formatStartPrompt = (accountName: string, limit: LimitInfo, modelLabelText?: string, timeZone?: string): string =>
  `${limit.model && modelLabelText ? `${modelLabelText} is at its ${limit.window} on ${accountName}` : `${accountName} is at its ${limit.window}`}${untilTail(limit, timeZone)}.`;
export const formatQuickPickLimit = (limit: LimitInfo, timeZone?: string): string => `${limit.window}${untilTail(limit, timeZone)}`;
export const formatRefusalFor = (accountName: string, limit: LimitInfo, modelLabelText?: string, timeZone?: string): string =>
  limit.model && modelLabelText ? formatModelRefusal(modelLabelText, accountName, limit, timeZone) : formatAccountRefusal(accountName, limit, timeZone);

/** Detects past-due subscription, unpaid billing, credit exhaustion, or HTTP 402 launch/API failures. */
export function detectBillingError(text: string): { kind: "billing"; message: string; detail?: string } | undefined {
  const clean = String(text ?? "").replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-_]/g, "");
  if (!clean || !BILLING_ERROR_RE.test(clean)) return undefined;
  const line = clean.split(/\r?\n/).map((l) => l.trim()).find((l) => !!l && BILLING_ERROR_RE.test(l));
  const detail = line ? line.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|Bearer\s+\S+)/g, "[redacted]").slice(0, 160).trim() : undefined;
  return { kind: "billing", message: "Account billing or subscription issue detected (past-due, unpaid, or depleted credits). Check provider billing status before retrying.", ...(detail ? { detail } : {}) };
}
