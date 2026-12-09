/**
 * Size limits shared by the helpers (4 November 2026 review, item 2.4). A draft or prompt longer than DRAFT_LIMIT cannot be refined,
 * improved or given a completion rule, so a helper's own output over the limit is flagged before it can be applied, never truncated.
 * Manually typed task prompts are not limited by this.
 */
export const DRAFT_LIMIT = 24_000;
export const ANSWERS_LIMIT = 8_000;
export const TITLE_DRAFT_LIMIT = 6_000;
/** Refine draft's handoff mode (plan 70d079 step 4): the handoff doc's text may be this long. The task prompt it becomes keeps DRAFT_LIMIT. */
export const HANDOFF_LIMIT = 60_000;
/** The size of text against DRAFT_LIMIT, for a message that names both. undefined when it fits. */
export function oversize(text: string): { chars: number; limit: number } | undefined {
  return text.length > DRAFT_LIMIT ? { chars: text.length, limit: DRAFT_LIMIT } : undefined;
}

// Canonical usage-limit record (FR-26, docs/plans/2026-12-01-usage-limit-lockout.md).
// Pure derivation from existing usage files (Claude, Codex, Grok) + persisted refusals and newer-evidence
// successes in ~/.entomatical/usage/limits.json (respecting ENTOMATICAL_USAGE_DIR).
import * as fs from "fs";
import * as path from "path";
import { accountStatuses, readUsage, sameFolder, USAGE_DIR, usageKey, writeFileAtomic, type Usage, type UsageWindow } from "./sessions";
import { withLock } from "./jobs";
import { CODEX_DIR, codexStatus } from "./codex";
import { hostClock } from "./local-time";
import { familyLabel, parseModel } from "./models";
import type { GrokWeeklyQuota } from "./acp";
import { AGY_DIR } from "./providerUsage";

export type LimitProvider = "claude" | "codex" | "grok" | "antigravity";

export interface LimitAccount {
  name: string;
  provider?: string;
  configDir?: string;
  email?: string;
  usage?: Usage;
  weeklyQuota?: GrokWeeklyQuota;
}

export interface RefusalEntry {
  provider: LimitProvider;
  login: string;
  model?: string;
  window: string;
  until: number;
  untilKnown: boolean;
  at: number;
  source: string;
  message: string;
}

export interface SuccessEntry {
  provider: LimitProvider;
  login: string;
  model?: string;
  at: number;
  kind: "stop" | "rate_limit_allowed";
}

export interface LimitsStore {
  v: 1;
  refusals: RefusalEntry[];
  successes: SuccessEntry[];
}

export interface LimitInfo {
  window: string;
  until: number;
  untilKnown: boolean;
  source: string;
  model?: string;
}

export interface PostedLimit {
  window: string;
  until: number;
  untilKnown: boolean;
}

export interface AccountLimitState {
  account?: PostedLimit;
  models?: Record<string, PostedLimit>;
}

export type LimitsState = Record<string, AccountLimitState>;

export interface ParsedLimit {
  window: string;
  model?: string;
  until?: number;
  untilKnown: boolean;
}

export interface LimitContext {
  accounts?: readonly LimitAccount[];
  dir?: string;
  now?: number;
  knownDirs?: readonly string[];
}

export const FIVE_HOURS_MS = 5 * 3_600_000;
const SUCCESS_RETENTION_MS = 8 * 86_400_000;
const D6_QUERY_COOLDOWN_MS = 15 * 60_000;
export const CLAUDE_FALLBACK_ORDER = ["fable", "opus", "sonnet", "haiku"] as const;

export function limitsDir(dir?: string): string {
  return dir ?? (process.env.ENTOMATICAL_USAGE_DIR || USAGE_DIR);
}

export function limitsFile(dir?: string): string {
  return path.join(limitsDir(dir), "limits.json");
}

export function normalizeProvider(provider?: string): LimitProvider {
  if (provider === "codex" || provider === "grok" || provider === "antigravity") return provider;
  return "claude";
}

export function windowNameForMinutes(minutes: number): string {
  if (minutes === 300) return "5-hour limit";
  if (minutes === 7 * 1440) return "weekly limit";
  if (minutes < 1440) return `${minutes / 60}-hour limit`;
  return `${minutes / 1440}-day limit`;
}

export function normalizeModelKey(provider: LimitProvider, model?: string): string | undefined {
  const raw = model?.trim();
  if (!raw) return undefined;
  const parsed = parseModel(provider, raw);
  if (parsed?.family) return parsed.family;
  const low = raw.toLowerCase();
  if (low === "model" || low === "default") return undefined;
  return low;
}

/**
 * Canonical login identifier for an account so multiple folders signed into the same login share limits (D5).
 */
export function loginOf(account: LimitAccount, allAccounts?: readonly LimitAccount[]): string {
  const provider = normalizeProvider(account.provider);
  const directEmail = account.email?.trim().toLowerCase();
  if (directEmail) return directEmail;
  if (provider === "claude") {
    const dir = account.configDir ?? "";
    const fromAll = allAccounts?.find((a) => normalizeProvider(a.provider) === "claude" && a.email && sameFolder(a.configDir ?? "", dir))?.email;
    if (fromAll) return fromAll.trim().toLowerCase();
    const fromStatuses = accountStatuses().find((s) => s.loggedIn && s.email && sameFolder(s.configDir, dir))?.email;
    if (fromStatuses) return fromStatuses.trim().toLowerCase();
    const stripped = account.name.replace(/\s*\([^)]*\)\s*$/, "").trim().toLowerCase();
    if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(stripped)) return stripped;
    return usageKey(dir, "claude");
  }
  if (provider === "codex") {
    const fromAll = allAccounts?.find((a) => normalizeProvider(a.provider) === "codex" && a.email)?.email;
    if (fromAll) return fromAll.trim().toLowerCase();
    const stripped = account.name.replace(/^Codex\s*[·:]\s*/i, "").trim().toLowerCase();
    if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(stripped)) return stripped;
    const live = codexStatus();
    if (live?.loggedIn && live.email) return live.email.trim().toLowerCase();
    return "codex";
  }
  if (provider === "grok") {
    const dir = account.configDir ?? "";
    const fromAll = allAccounts?.find((a) => normalizeProvider(a.provider) === "grok" && a.email && a.configDir === dir)?.email;
    if (fromAll) return fromAll.trim().toLowerCase();
    return dir ? usageKey(dir, "grok") : account.name.trim().toLowerCase() || "grok";
  }
  return "antigravity";
}

// ---- Store persistence (atomic read-merge-write, stat-cached reads) ----

let storeCache: { file: string; stamp: string; store: LimitsStore } | undefined;

const emptyStore = (): LimitsStore => ({ v: 1, refusals: [], successes: [] });

function sanitizeStore(raw: unknown): LimitsStore {
  if (!raw || typeof raw !== "object") return emptyStore();
  const obj = raw as Record<string, unknown>;
  const refusals: RefusalEntry[] = Array.isArray(obj.refusals)
    ? obj.refusals.filter((r): r is RefusalEntry =>
        !!r && typeof r === "object"
        && typeof (r as RefusalEntry).provider === "string"
        && typeof (r as RefusalEntry).login === "string"
        && typeof (r as RefusalEntry).window === "string"
        && typeof (r as RefusalEntry).until === "number" && Number.isFinite((r as RefusalEntry).until)
        && typeof (r as RefusalEntry).at === "number" && Number.isFinite((r as RefusalEntry).at))
      .map((r) => ({
        provider: normalizeProvider(r.provider),
        login: r.login.trim().toLowerCase(),
        ...(r.model ? { model: String(r.model).trim().toLowerCase() } : {}),
        window: r.window,
        until: r.until,
        untilKnown: !!r.untilKnown,
        at: r.at,
        source: typeof r.source === "string" ? r.source : "",
        message: typeof r.message === "string" ? r.message.slice(0, 200) : "",
      }))
    : [];
  const successes: SuccessEntry[] = Array.isArray(obj.successes)
    ? obj.successes.filter((s): s is SuccessEntry =>
        !!s && typeof s === "object"
        && typeof (s as SuccessEntry).provider === "string"
        && typeof (s as SuccessEntry).login === "string"
        && typeof (s as SuccessEntry).at === "number" && Number.isFinite((s as SuccessEntry).at))
      .map((s) => ({
        provider: normalizeProvider(s.provider),
        login: s.login.trim().toLowerCase(),
        ...(s.model ? { model: String(s.model).trim().toLowerCase() } : {}),
        at: s.at,
        kind: s.kind === "rate_limit_allowed" ? "rate_limit_allowed" : "stop",
      }))
    : [];
  return { v: 1, refusals, successes };
}

function readLimitsStoreUnlocked(file: string): LimitsStore {
  try {
    const raw = fs.readFileSync(file, "utf8");
    return sanitizeStore(JSON.parse(raw));
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT" || e instanceof SyntaxError) return emptyStore();
    throw e;
  }
}

export function readLimitsStore(dir?: string): LimitsStore {
  const file = limitsFile(dir);
  let stamp: string;
  try {
    const st = fs.statSync(file);
    stamp = `${st.ino}:${st.mtimeMs}:${st.size}`;
  } catch {
    if (storeCache?.file === file) storeCache = undefined;
    return emptyStore();
  }
  if (storeCache && storeCache.file === file && storeCache.stamp === stamp) {
    return storeCache.store;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const store = sanitizeStore(parsed);
    storeCache = { file, stamp, store };
    return store;
  } catch {
    return emptyStore();
  }
}

function writeLimitsStore(store: LimitsStore, dir?: string, now = Date.now()): LimitsStore {
  const targetDir = limitsDir(dir);
  const file = limitsFile(dir);
  const cleaned: LimitsStore = {
    v: 1,
    refusals: store.refusals.filter((r) => r.until > now),
    successes: store.successes.filter((s) => now - s.at < SUCCESS_RETENTION_MS),
  };
  fs.mkdirSync(targetDir, { recursive: true });
  writeFileAtomic(file, JSON.stringify(cleaned, null, 2));
  try {
    const st = fs.statSync(file);
    storeCache = { file, stamp: `${st.ino}:${st.mtimeMs}:${st.size}`, store: cleaned };
  } catch {
    storeCache = undefined;
  }
  return cleaned;
}

export function clearLimitsCache(): void {
  storeCache = undefined;
}

export interface RecordRefusalInput {
  provider: LimitProvider;
  login: string;
  model?: string;
  window?: string;
  until?: number;
  untilKnown?: boolean;
  at?: number;
  source: string;
  message?: string;
}

export function recordRefusal(input: RecordRefusalInput, dir?: string): RefusalEntry {
  const now = Date.now();
  const at = typeof input.at === "number" && Number.isFinite(input.at) ? input.at : now;
  const provider = normalizeProvider(input.provider);
  const login = input.login.trim().toLowerCase();
  const model = normalizeModelKey(provider, input.model);
  const hasFiniteUntil = typeof input.until === "number" && Number.isFinite(input.until) && input.until > 0;
  const untilKnown = input.untilKnown !== undefined ? (input.untilKnown && hasFiniteUntil) : hasFiniteUntil;
  const until = untilKnown ? input.until! : (hasFiniteUntil && input.until! > at ? input.until! : at + FIVE_HOURS_MS);
  const window = input.window?.trim() || (model ? `${familyLabel(model)} weekly limit` : "usage limit");
  const entry: RefusalEntry = {
    provider,
    login,
    ...(model ? { model } : {}),
    window,
    until,
    untilKnown,
    at,
    source: input.source,
    message: (input.message ?? "").replace(/\s+/g, " ").trim().slice(0, 200),
  };
  fs.mkdirSync(limitsDir(dir), { recursive: true });
  return withLock(limitsFile(dir), () => {
    const current = readLimitsStoreUnlocked(limitsFile(dir));
    const key = (r: RefusalEntry) => `${r.provider}\0${r.login}\0${r.model ?? ""}\0${r.window}`;
    const targetKey = key(entry);
    if (!entry.untilKnown) {
      const covered = current.refusals.find((r) =>
        r.until > now && r.untilKnown && r.provider === entry.provider && r.login === entry.login &&
        (r.model ?? "") === (entry.model ?? "") && entry.at <= r.until &&
        (r.window === entry.window || entry.window === "usage limit") &&
        !current.successes.some((s) => s.provider === entry.provider && s.login === entry.login && (!entry.model || s.model === entry.model) && s.at > r.at),
      );
      if (covered) return covered;
    }
    const kept = current.refusals.filter((r) => r.until > now && key(r) !== targetKey);
    // If we already had a refusal for the same (provider, login, model) with unknown reset and now have a known reset (or newer), keep the better one.
    const deduped = kept.filter((r) => !(r.provider === entry.provider && r.login === entry.login && (r.model ?? "") === (entry.model ?? "") && !r.untilKnown && entry.untilKnown));
    deduped.push(entry);
    writeLimitsStore({ v: 1, refusals: deduped, successes: current.successes }, dir, now);
    return entry;
  });
}

export interface RecordSuccessInput {
  provider: LimitProvider;
  login: string;
  model?: string;
  at?: number;
  kind?: "stop" | "rate_limit_allowed";
}

export function recordSuccess(input: RecordSuccessInput, dir?: string): SuccessEntry {
  const now = Date.now();
  const at = typeof input.at === "number" && Number.isFinite(input.at) ? input.at : now;
  const provider = normalizeProvider(input.provider);
  const login = input.login.trim().toLowerCase();
  const model = normalizeModelKey(provider, input.model);
  const entry: SuccessEntry = {
    provider,
    login,
    ...(model ? { model } : {}),
    at,
    kind: input.kind ?? "stop",
  };
  fs.mkdirSync(limitsDir(dir), { recursive: true });
  return withLock(limitsFile(dir), () => {
    const current = readLimitsStoreUnlocked(limitsFile(dir));
    const key = (s: SuccessEntry) => `${s.provider}\0${s.login}\0${s.model ?? ""}`;
    const targetKey = key(entry);
    const existing = current.successes.find((s) => key(s) === targetKey);
    if (existing && existing.at >= entry.at) return existing;
    const successes = current.successes.filter((s) => key(s) !== targetKey);
    successes.push(entry);
    writeLimitsStore({ v: 1, refusals: current.refusals, successes }, dir, now);
    return entry;
  });
}

export function clearLimitsForLogin(provider: LimitProvider, login: string, dir?: string): void {
  const low = login.trim().toLowerCase();
  const file = limitsFile(dir);
  if (!fs.existsSync(file)) { if (storeCache?.file === file) storeCache = undefined; return; }
  fs.mkdirSync(limitsDir(dir), { recursive: true });
  withLock(file, () => {
    const current = readLimitsStoreUnlocked(file);
    const refusals = current.refusals.filter((r) => !(r.provider === provider && r.login === low));
    const successes = current.successes.filter((s) => !(s.provider === provider && s.login === low));
    if (refusals.length !== current.refusals.length || successes.length !== current.successes.length) {
      writeLimitsStore({ v: 1, refusals, successes }, dir);
    }
  });
}

// ---- D6 usage-query throttle (at most once per account per 15 minutes) ----

const d6QueryAt = new Map<string, number>();

export function shouldQueryUsageOnRefusal(provider: LimitProvider, login: string, now = Date.now()): boolean {
  if (provider !== "claude" && provider !== "codex" && provider !== "antigravity") return false;
  const key = `${provider}:${login.trim().toLowerCase()}`;
  const last = d6QueryAt.get(key) ?? 0;
  if (now - last < D6_QUERY_COOLDOWN_MS) return false;
  d6QueryAt.set(key, now);
  return true;
}

export function resetD6QueryThrottle(): void {
  d6QueryAt.clear();
}

// ---- Message parser (Section 2a & Section 9) ----

const NON_LIMIT_RE = new RegExp([
  "\\bauthentication_failed\\b",
  "\\boauth_org_not_allowed\\b",
  "\\bserver_error\\b",
  "\\binvalid_request\\b",
  "selected model is at capacity",
  "\\bat capacity\\b",
  "token.{0,30}revoked",
  "revoked.{0,30}token",
  "\\brefresh_token_reused\\b",
  "\\binvalid_grant\\b",
  "no (?:longer offers a )?selectable model",
  "no such host",
  "\\bENOTFOUND\\b",
  "\\bECONNREFUSED\\b",
  "quota summary could not load",
].join("|"), "i");

const CLAUDE_LIMIT_RE = /You(?:['’]ve|\s+have)\s+(?:hit|reached)\s+your\s+(?:(?<name>[^·.]+?)\s+)?limit(?:\s*·\s*resets\s+(?<when>[^.(\r\n]+?)\s*(?:\((?<tz>[^)]+)\))?(?=[.\r\n]|$))?/i;
const CODEX_TRY_AGAIN_RE = /try again at\s+(?<when>.+?)\.?$/i;
const GENERAL_LIMIT_RE = /\b429\b|rate[- ]?limit|usage[- ]?limit|\bquota\b/i;

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

function wallClockParts(ms: number, timeZone?: string): { year: number; month: number; day: number; hour: number; minute: number; second: number } | undefined {
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      ...(timeZone ? { timeZone } : {}),
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    const parts = fmt.formatToParts(ms);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? NaN);
    const year = get("year"), month = get("month"), day = get("day");
    const rawHour = get("hour"), hour = rawHour === 24 ? 0 : rawHour;
    const minute = get("minute"), second = get("second");
    if ([year, month, day, hour, minute, second].some((n) => !Number.isFinite(n))) return undefined;
    return { year, month, day, hour, minute, second };
  } catch {
    return undefined;
  }
}

function zonedWallClockToUtcMs(year: number, month: number, day: number, hour: number, minute: number, timeZone?: string): number | undefined {
  if (!timeZone) {
    const d = new Date(year, month - 1, day, hour, minute, 0, 0);
    return Number.isFinite(d.getTime()) ? d.getTime() : undefined;
  }
  const target = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const shown = wallClockParts(guess, timeZone);
    if (!shown) return undefined;
    const shownAsUtc = Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute, shown.second, 0);
    const diff = target - shownAsUtc;
    if (diff === 0) return guess;
    guess += diff;
  }
  return guess;
}

function parseTimeOfDay(text: string): { hour: number; minute: number } | undefined {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*$/i.exec(text);
  if (!m) return undefined;
  let hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const ampm = m[3]?.toLowerCase();
  if (minute < 0 || minute > 59) return undefined;
  if (ampm) {
    if (hour < 1 || hour > 12) return undefined;
    if (ampm === "am") hour = hour === 12 ? 0 : hour;
    else hour = hour === 12 ? 12 : hour + 12;
  } else if (hour < 0 || hour > 23) {
    return undefined;
  }
  return { hour, minute };
}

/**
 * Parses Claude's reset text (`4am`, `8:40am`, `Nov 6, 1pm`, `Dec 3, 8pm`) in `timeZone` relative to `at`.
 */
export function parseClaudeReset(when: string, timeZone: string | undefined, at: number): number | undefined {
  const clean = when.trim().replace(/\s+/g, " ");
  const ref = wallClockParts(at, timeZone);
  if (!ref) return undefined;

  // Date + time: "Dec 3, 8pm" or "Nov 6, 1:30pm" or "Dec 3 8pm"
  const dateMatch = /^([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,|\s)+(.+)$/i.exec(clean);
  if (dateMatch) {
    const month = MONTHS[dateMatch[1].toLowerCase()];
    const day = Number(dateMatch[2]);
    const tod = parseTimeOfDay(dateMatch[3]);
    if (!month || !tod || day < 1 || day > 31) return undefined;
    for (let dy = 0; dy <= 1; dy++) {
      const candidate = zonedWallClockToUtcMs(ref.year + dy, month, day, tod.hour, tod.minute, timeZone);
      if (candidate !== undefined && candidate > at && (dy === 0 || candidate - at <= 60 * 86_400_000)) return candidate;
    }
    return undefined;
  }

  // Time alone: "4am", "8:40am", "8pm" -> next occurrence strictly after `at`
  const tod = parseTimeOfDay(clean);
  if (!tod) return undefined;
  const today = zonedWallClockToUtcMs(ref.year, ref.month, ref.day, tod.hour, tod.minute, timeZone);
  if (today !== undefined && today > at) return today;
  // Advance one calendar day in the target zone
  const nextCal = new Date(Date.UTC(ref.year, ref.month - 1, ref.day + 1));
  return zonedWallClockToUtcMs(nextCal.getUTCFullYear(), nextCal.getUTCMonth() + 1, nextCal.getUTCDate(), tod.hour, tod.minute, timeZone);
}

/**
 * Parses Codex's local-time reset text, e.g. `Nov 14th, 2026 11:28 AM`.
 */
export function parseCodexReset(when: string): number | undefined {
  const clean = when.trim().replace(/\b(\d{1,2})(st|nd|rd|th)\b/gi, "$1").replace(/\s+/g, " ");
  const m = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})(?:,|\s+at|\s)+(\d{1,2}):(\d{2})(?:\s*(am|pm))?$/i.exec(clean);
  if (m) {
    const month = MONTHS[m[1].toLowerCase()];
    const day = Number(m[2]), year = Number(m[3]);
    let hour = Number(m[4]);
    const minute = Number(m[5]), ampm = m[6]?.toLowerCase();
    if (!month || day < 1 || day > 31 || minute > 59) return undefined;
    if (ampm) {
      if (hour < 1 || hour > 12) return undefined;
      if (ampm === "am") hour = hour === 12 ? 0 : hour;
      else hour = hour === 12 ? 12 : hour + 12;
    } else if (hour > 23) return undefined;
    const d = new Date(year, month - 1, day, hour, minute, 0, 0);
    return Number.isFinite(d.getTime()) ? d.getTime() : undefined;
  }
  const fallback = Date.parse(clean);
  return Number.isFinite(fallback) ? fallback : undefined;
}

/**
 * Parses a provider refusal message (Section 2a & Section 9).
 * Returns undefined for non-limit errors (auth failures, server errors, capacity, revoked tokens, Antigravity network loss).
 */
export function parseLimitMessage(
  provider: LimitProvider,
  text: string | undefined,
  opts?: { at?: number; resetsAt?: number; errorCode?: string },
): ParsedLimit | undefined {
  const msg = (text ?? "").trim();
  const errorCode = (opts?.errorCode ?? "").trim();
  if (NON_LIMIT_RE.test(msg) || (errorCode && NON_LIMIT_RE.test(errorCode))) return undefined;

  const at = opts?.at ?? Date.now();
  const eventResetMs = typeof opts?.resetsAt === "number" && Number.isFinite(opts.resetsAt) && opts.resetsAt > 0
    ? (opts.resetsAt < 1e12 ? opts.resetsAt * 1000 : opts.resetsAt)
    : undefined;

  if (provider === "claude") {
    const m = CLAUDE_LIMIT_RE.exec(msg);
    if (m) {
      const rawName = m.groups?.name?.trim() ?? "";
      const lowName = rawName.toLowerCase();
      let window = "usage limit";
      let model: string | undefined;
      if (!rawName || lowName === "usage" || lowName === "rate") {
        window = "usage limit";
      } else if (/^(?:5[- ]?hour|five[- ]?hour|session)$/i.test(lowName)) {
        window = "5-hour limit";
      } else if (/^(?:weekly|7[- ]?day|week)$/i.test(lowName)) {
        window = "weekly limit";
      } else {
        const parsed = parseModel("claude", rawName);
        if (parsed?.family) {
          model = parsed.family;
          window = `${familyLabel(parsed.family)} weekly limit`;
        } else if (lowName !== "model") {
          model = lowName;
          window = `${rawName} weekly limit`;
        }
      }
      let until: number | undefined;
      if (m.groups?.when) {
        until = parseClaudeReset(m.groups.when, m.groups.tz?.trim() || undefined, at);
      }
      if (until === undefined && eventResetMs !== undefined) {
        until = eventResetMs;
      }
      return { window, ...(model ? { model } : {}), ...(until !== undefined ? { until } : {}), untilKnown: until !== undefined };
    }
    if (errorCode === "rate_limit" || GENERAL_LIMIT_RE.test(msg)) {
      const until = eventResetMs;
      return { window: "usage limit", ...(until !== undefined ? { until } : {}), untilKnown: until !== undefined };
    }
    return undefined;
  }

  if (provider === "codex") {
    const tryAgain = CODEX_TRY_AGAIN_RE.exec(msg);
    if (tryAgain || GENERAL_LIMIT_RE.test(msg) || errorCode === "rate_limit") {
      let until: number | undefined;
      if (tryAgain?.groups?.when) {
        until = parseCodexReset(tryAgain.groups.when);
      }
      if (until === undefined && eventResetMs !== undefined) {
        until = eventResetMs;
      }
      return { window: "usage limit", ...(until !== undefined ? { until } : {}), untilKnown: until !== undefined };
    }
    return undefined;
  }

  // Grok and Antigravity: general test after non-limit exclusions
  if (GENERAL_LIMIT_RE.test(msg) || errorCode === "rate_limit") {
    const until = eventResetMs;
    return { window: "usage limit", ...(until !== undefined ? { until } : {}), untilKnown: until !== undefined };
  }
  return undefined;
}

// ---- Derivation of effective limits from usage files + limits.json ----

interface ReadingCandidate {
  window: string;
  until: number;
  untilKnown: boolean;
  source: string;
  model?: string;
  at: number;
}

interface MergedReadings {
  claudeFiveHour?: { pct: number; resets?: number; at: number };
  claudeWeek?: { pct: number; resets?: number; at: number };
  claudeScoped: Map<string, { pct: number; resets?: number; at: number }>;
  codexUsage?: Usage;
  grokQuota?: { pct: number; resetsMs?: number; at: number };
  antigravityUsage?: Usage;
  latestAt: number;
}

function collectReadings(provider: LimitProvider, login: string, account: LimitAccount, ctx?: LimitContext): MergedReadings {
  const dir = limitsDir(ctx?.dir);
  const peers = (ctx?.accounts ?? [account]).filter((a) => normalizeProvider(a.provider) === provider && loginOf(a, ctx?.accounts) === login);
  if (!peers.some((p) => p === account)) peers.push(account);
  const out: MergedReadings = { claudeScoped: new Map(), latestAt: 0 };

  if (provider === "claude") {
    const seenDirs = new Set<string>();
    for (const peer of peers) {
      const configDir = peer.configDir ?? "";
      const key = usageKey(configDir, "claude");
      const u = peer.usage ?? (!seenDirs.has(key) ? readUsage(configDir, dir, key, ctx?.knownDirs ? { knownDirs: ctx.knownDirs } : undefined) : undefined);
      seenDirs.add(key);
      if (!u) continue;
      if (u.at > out.latestAt) out.latestAt = u.at;
      if (typeof u.fiveHour === "number" && Number.isFinite(u.fiveHour)) {
        if (!out.claudeFiveHour || u.at > out.claudeFiveHour.at) {
          out.claudeFiveHour = { pct: u.fiveHour, resets: u.fiveHourResets, at: u.at };
        }
      }
      if (typeof u.week === "number" && Number.isFinite(u.week)) {
        if (!out.claudeWeek || u.at > out.claudeWeek.at) {
          out.claudeWeek = { pct: u.week, resets: u.weekResets, at: u.at };
        }
      }
      for (const s of u.scoped ?? []) {
        const parsed = parseModel("claude", s.name);
        if (!parsed?.family) continue; // "Model" or unknown bucket names grey nothing (Section 2)
        const prev = out.claudeScoped.get(parsed.family);
        if (!prev || s.at > prev.at) {
          out.claudeScoped.set(parsed.family, { pct: s.pct, resets: s.resets, at: s.at });
        }
      }
    }
    return out;
  }

  if (provider === "codex") {
    for (const peer of peers) {
      const configDir = peer.configDir || CODEX_DIR;
      const u = peer.usage ?? readUsage(configDir, dir);
      if (!u) continue;
      if (!out.codexUsage || u.at > out.codexUsage.at) {
        out.codexUsage = u;
        if (u.at > out.latestAt) out.latestAt = u.at;
      }
    }
    return out;
  }

  if (provider === "grok") {
    for (const peer of peers) {
      const q = peer.weeklyQuota;
      if (q && typeof q.percentUsed === "number" && Number.isFinite(q.percentUsed)) {
        const at = Date.parse(q.readAt);
        const safeAt = Number.isFinite(at) ? at : 0;
        const resetsMs = q.resetsAt ? Date.parse(q.resetsAt) : NaN;
        if (!out.grokQuota || safeAt > out.grokQuota.at) {
          out.grokQuota = { pct: q.percentUsed, resetsMs: Number.isFinite(resetsMs) ? resetsMs : undefined, at: safeAt };
          if (safeAt > out.latestAt) out.latestAt = safeAt;
        }
        continue;
      }
      const configDir = peer.configDir ?? "";
      if (!configDir) continue;
      const disk = readUsage(configDir, dir, usageKey(configDir, "grok"));
      if (disk && typeof disk.week === "number" && Number.isFinite(disk.week)) {
        const resetsMs = typeof disk.weekResets === "number" && disk.weekResets > 0 ? disk.weekResets * 1000 : undefined;
        if (!out.grokQuota || disk.at > out.grokQuota.at) {
          out.grokQuota = { pct: disk.week, resetsMs, at: disk.at };
          if (disk.at > out.latestAt) out.latestAt = disk.at;
        }
      }
    }
    return out;
  }

  if (provider === "antigravity") {
    for (const peer of peers) {
      const configDir = peer.configDir || AGY_DIR;
      const u = peer.usage ?? readUsage(configDir, dir, usageKey(configDir, "antigravity"));
      if (!u) continue;
      if (!out.antigravityUsage || u.at > out.antigravityUsage.at) {
        out.antigravityUsage = u;
        if (u.at > out.latestAt) out.latestAt = u.at;
      }
    }
    return out;
  }

  return out;
}

function windowsByGroup(windows: readonly UsageWindow[]): UsageWindow[][] {
  const groups = new Map<string, UsageWindow[]>();
  for (const w of windows) {
    const g = w.group ?? "";
    let list = groups.get(g);
    if (!list) { list = []; groups.set(g, list); }
    list.push(w);
  }
  return [...groups.values()];
}

function pickBestCandidate(list: ReadingCandidate[]): LimitInfo | undefined {
  if (!list.length) return undefined;
  const known = list.filter((c) => c.untilKnown);
  const pool = known.length ? known : list;
  let best = pool[0];
  for (let i = 1; i < pool.length; i++) {
    if (pool[i].until > best.until) best = pool[i];
  }
  return {
    window: best.window,
    until: best.until,
    untilKnown: best.untilKnown,
    source: best.source,
    ...(best.model ? { model: best.model } : {}),
  };
}

function computeLoginLimits(provider: LimitProvider, login: string, account: LimitAccount, ctx?: LimitContext): {
  account?: LimitInfo;
  models: Map<string, LimitInfo>;
} {
  const now = ctx?.now ?? Date.now();
  const store = readLimitsStore(ctx?.dir);
  const readings = collectReadings(provider, login, account, ctx);

  const loginSuccesses = store.successes.filter((s) => s.provider === provider && s.login === login);
  let latestAccountSuccessAt = 0;
  const latestModelSuccessAt = new Map<string, number>();
  for (const s of loginSuccesses) {
    if (s.at > latestAccountSuccessAt) latestAccountSuccessAt = s.at;
    if (s.model) {
      const prev = latestModelSuccessAt.get(s.model) ?? 0;
      if (s.at > prev) latestModelSuccessAt.set(s.model, s.at);
    }
  }

  const accountCandidates: ReadingCandidate[] = [];
  const modelCandidates = new Map<string, ReadingCandidate[]>();
  const addModelCandidate = (family: string, c: ReadingCandidate) => {
    let list = modelCandidates.get(family);
    if (!list) { list = []; modelCandidates.set(family, list); }
    list.push(c);
  };

  // 1. Readings at 100% whose reset is still ahead, unless cleared by newer evidence.
  if (provider === "claude") {
    const fh = readings.claudeFiveHour;
    if (fh && fh.pct >= 100 && typeof fh.resets === "number" && fh.resets * 1000 > now && fh.at >= latestAccountSuccessAt) {
      accountCandidates.push({ window: "5-hour limit", until: fh.resets * 1000, untilKnown: true, source: "reading", at: fh.at });
    }
    const wk = readings.claudeWeek;
    if (wk && wk.pct >= 100 && typeof wk.resets === "number" && wk.resets * 1000 > now && wk.at >= latestAccountSuccessAt) {
      accountCandidates.push({ window: "weekly limit", until: wk.resets * 1000, untilKnown: true, source: "reading", at: wk.at });
    }
    for (const [family, row] of readings.claudeScoped) {
      const modelOkAt = latestModelSuccessAt.get(family) ?? 0;
      if (row.pct >= 100 && typeof row.resets === "number" && row.resets * 1000 > now && row.at >= modelOkAt) {
        addModelCandidate(family, {
          window: `${familyLabel(family)} weekly limit`,
          until: row.resets * 1000,
          untilKnown: true,
          source: "reading",
          model: family,
          at: row.at,
        });
      }
    }
  } else if (provider === "codex" && readings.codexUsage) {
    const u = readings.codexUsage;
    if (u.at >= latestAccountSuccessAt) {
      for (const w of u.windows ?? []) {
        if (typeof w.pct === "number" && w.pct >= 100 && typeof w.resets === "number" && w.resets * 1000 > now) {
          accountCandidates.push({ window: windowNameForMinutes(w.minutes), until: w.resets * 1000, untilKnown: true, source: "reading", at: u.at });
        }
      }
      if (!u.windows?.length) {
        if (typeof u.fiveHour === "number" && u.fiveHour >= 100 && typeof u.fiveHourResets === "number" && u.fiveHourResets * 1000 > now) {
          accountCandidates.push({ window: "5-hour limit", until: u.fiveHourResets * 1000, untilKnown: true, source: "reading", at: u.at });
        }
        if (typeof u.week === "number" && u.week >= 100 && typeof u.weekResets === "number" && u.weekResets * 1000 > now) {
          accountCandidates.push({ window: "weekly limit", until: u.weekResets * 1000, untilKnown: true, source: "reading", at: u.at });
        }
      }
    }
  } else if (provider === "grok" && readings.grokQuota) {
    const q = readings.grokQuota;
    if (q.pct >= 100 && q.resetsMs !== undefined && q.resetsMs > now && q.at >= latestAccountSuccessAt) {
      accountCandidates.push({ window: "weekly limit", until: q.resetsMs, untilKnown: true, source: "reading", at: q.at });
    }
  } else if (provider === "antigravity" && readings.antigravityUsage) {
    const u = readings.antigravityUsage;
    if (u.at >= latestAccountSuccessAt && u.windows?.length) {
      // ponytail: Antigravity groups models under shared quota buckets without per-model IDs; refine to model-level lockouts if agy usage adds exact model IDs per bucket.
      const groups = windowsByGroup(u.windows);
      const groupHits: ReadingCandidate[] = [];
      let allGroupsExhausted = groups.length > 0;
      for (const list of groups) {
        const exhausted = list.filter((w) => typeof w.pct === "number" && w.pct >= 100 && typeof w.resets === "number" && w.resets * 1000 > now);
        if (!exhausted.length) { allGroupsExhausted = false; break; }
        const hit = exhausted.reduce((a, b) => (b.resets! > a.resets! ? b : a));
        groupHits.push({ window: windowNameForMinutes(hit.minutes), until: hit.resets! * 1000, untilKnown: true, source: "reading", at: u.at });
      }
      if (allGroupsExhausted && groupHits.length) {
        accountCandidates.push(groupHits.reduce((a, b) => (b.until < a.until ? b : a)));
      }
    }
  }

  // 2. Persisted refusals whose `until` is ahead, unless cleared by a newer reading under 100% or newer success.
  const clearedByNewerReading = (r: RefusalEntry): boolean => {
    if (r.model) {
      if (provider === "claude") {
        const row = readings.claudeScoped.get(r.model);
        if (row && row.at > r.at && (row.pct < 100 || (typeof row.resets === "number" && row.resets * 1000 <= now))) return true;
      }
      return false;
    }
    if (provider === "claude") {
      if (r.window === "5-hour limit") {
        const fh = readings.claudeFiveHour;
        return !!fh && fh.at > r.at && (fh.pct < 100 || (typeof fh.resets === "number" && fh.resets * 1000 <= now));
      }
      if (r.window === "weekly limit") {
        const wk = readings.claudeWeek;
        return !!wk && wk.at > r.at && (wk.pct < 100 || (typeof wk.resets === "number" && wk.resets * 1000 <= now));
      }
      // Generic account-wide refusal: cleared when a newer reading reports under 100% for its windows.
      if (readings.latestAt > r.at) {
        const fh = readings.claudeFiveHour;
        const wk = readings.claudeWeek;
        const fhClear = !fh || fh.at <= r.at || fh.pct < 100 || (typeof fh.resets === "number" && fh.resets * 1000 <= now);
        const wkClear = !wk || wk.at <= r.at || wk.pct < 100 || (typeof wk.resets === "number" && wk.resets * 1000 <= now);
        if ((fh && fh.at > r.at) || (wk && wk.at > r.at)) return fhClear && wkClear;
      }
      return false;
    }
    if (provider === "codex" && readings.codexUsage && readings.codexUsage.at > r.at) {
      const u = readings.codexUsage;
      if (u.windows?.length) {
        return u.windows.every((w) => w.pct === undefined || w.pct < 100 || (typeof w.resets === "number" && w.resets * 1000 <= now));
      }
      const fhClear = u.fiveHour === undefined || u.fiveHour < 100;
      const wkClear = u.week === undefined || u.week < 100;
      return fhClear && wkClear;
    }
    if (provider === "grok" && readings.grokQuota && readings.grokQuota.at > r.at) {
      return readings.grokQuota.pct < 100 || (readings.grokQuota.resetsMs !== undefined && readings.grokQuota.resetsMs <= now);
    }
    if (provider === "antigravity" && readings.antigravityUsage && readings.antigravityUsage.at > r.at) {
      const u = readings.antigravityUsage;
      if (u.windows?.length) {
        return windowsByGroup(u.windows).some((list) =>
          list.every((w) => w.pct === undefined || w.pct < 100 || (typeof w.resets === "number" && w.resets * 1000 <= now)),
        );
      }
    }
    return false;
  };

  for (const r of store.refusals) {
    if (r.provider !== provider || r.login !== login) continue;
    if (r.until <= now) continue;
    if (r.model) {
      const modelOkAt = latestModelSuccessAt.get(r.model) ?? 0;
      if (modelOkAt > r.at) continue;
      if (clearedByNewerReading(r)) continue;
      addModelCandidate(r.model, { window: r.window, until: r.until, untilKnown: r.untilKnown, source: r.source, model: r.model, at: r.at });
    } else {
      if (latestAccountSuccessAt > r.at) continue;
      if (clearedByNewerReading(r)) continue;
      accountCandidates.push({ window: r.window, until: r.until, untilKnown: r.untilKnown, source: r.source, at: r.at });
    }
  }

  const models = new Map<string, LimitInfo>();
  for (const [family, list] of modelCandidates) {
    const picked = pickBestCandidate(list);
    if (picked) models.set(family, picked);
  }
  return { account: pickBestCandidate(accountCandidates), models };
}

/**
 * The one question everything asks: is `account` (or `model` on `account`) currently at a usage limit?
 */
export function limitOf(account: LimitAccount | undefined, model?: string, ctx?: LimitContext): LimitInfo | undefined {
  if (!account) return undefined;
  const provider = normalizeProvider(account.provider);
  const login = loginOf(account, ctx?.accounts);
  const computed = computeLoginLimits(provider, login, account, ctx);
  if (computed.account) return computed.account;
  if (model) {
    const key = normalizeModelKey(provider, model);
    if (key && computed.models.has(key)) return computed.models.get(key);
    const exact = model.trim().toLowerCase();
    if (exact && computed.models.has(exact)) return computed.models.get(exact);
  }
  return undefined;
}

/**
 * Projects current active limits for every account onto `state.limits` (posted to the board webview).
 */
export function buildLimitsState(accounts: readonly LimitAccount[], ctx?: Omit<LimitContext, "accounts">): LimitsState {
  const out: LimitsState = {};
  const fullCtx: LimitContext = { ...ctx, accounts };
  const memo = new Map<string, { account?: LimitInfo; models: Map<string, LimitInfo> }>();
  for (const a of accounts) {
    const provider = normalizeProvider(a.provider);
    const login = loginOf(a, accounts);
    const memoKey = `${provider}\0${login}`;
    let computed = memo.get(memoKey);
    if (!computed) {
      computed = computeLoginLimits(provider, login, a, fullCtx);
      memo.set(memoKey, computed);
    }
    const entry: AccountLimitState = {};
    if (computed.account) {
      entry.account = { window: computed.account.window, until: computed.account.until, untilKnown: computed.account.untilKnown };
    }
    if (computed.models.size) {
      const models: Record<string, PostedLimit> = {};
      for (const [family, info] of computed.models) {
        models[family] = { window: info.window, until: info.until, untilKnown: info.untilKnown };
      }
      entry.models = models;
    }
    if (entry.account || entry.models) out[a.name] = entry;
  }
  return out;
}

/**
 * Generalized F48/D2 fallback for a Claude card on "Default" whose default model family is limited:
 * returns the next non-limited family down (Fable -> Opus -> Sonnet -> Haiku), or undefined if none or not limited.
 */
export function nextClaudeFamily(
  account: LimitAccount,
  defaultFamily: string | undefined,
  ctx?: LimitContext,
): string | undefined {
  if (!defaultFamily) return undefined;
  const norm = normalizeModelKey("claude", defaultFamily);
  if (!norm) return undefined;
  const hit = limitOf(account, norm, ctx);
  if (!hit || !hit.model) return undefined; // account-wide limit or not limited
  const idx = CLAUDE_FALLBACK_ORDER.indexOf(norm as typeof CLAUDE_FALLBACK_ORDER[number]);
  const order = idx >= 0
    ? [...CLAUDE_FALLBACK_ORDER.slice(idx + 1), ...CLAUDE_FALLBACK_ORDER.slice(0, idx)]
    : [...CLAUDE_FALLBACK_ORDER];
  for (const candidate of order) {
    if (!limitOf(account, candidate, ctx)) return candidate;
  }
  return undefined;
}

// ---- Section 4 canonical strings (host & CLI) ----

let _formatHostDate: ((at: number, clock: ReturnType<typeof hostClock>, method: "toLocaleString", options: Intl.DateTimeFormatOptions) => string) | undefined;
const getFormatHostDate = () => (_formatHostDate ??= (require("../media/usage.js") as {
  formatHostDate(at: number, clock: ReturnType<typeof hostClock>, method: "toLocaleString", options: Intl.DateTimeFormatOptions): string;
}).formatHostDate);

export function formatLimitTime(until: number, timeZone?: string): string {
  const opts: Intl.DateTimeFormatOptions = Math.abs(until - Date.now()) > 6 * 86_400_000
    ? { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }
    : { weekday: "short", hour: "2-digit", minute: "2-digit" };
  try {
    if (!timeZone) return getFormatHostDate()(until, hostClock(), "toLocaleString", opts);
    return new Intl.DateTimeFormat([], { ...opts, timeZone }).format(until);
  } catch {
    return new Intl.DateTimeFormat([], opts).format(until);
  }
}

export function formatAccountRefusal(accountName: string, limit: LimitInfo, timeZone?: string): string {
  if (limit.untilKnown) {
    return `${accountName} is at its ${limit.window} until ${formatLimitTime(limit.until, timeZone)}. Pick another account, or wait for the reset.`;
  }
  return `${accountName} is at its ${limit.window}, reset time not reported. Pick another account, or wait for the reset.`;
}

export function formatModelRefusal(modelLabelText: string, accountName: string, limit: LimitInfo, timeZone?: string): string {
  if (limit.untilKnown) {
    return `${modelLabelText} is at its ${limit.window} on ${accountName} until ${formatLimitTime(limit.until, timeZone)}. Pick another model, or wait for the reset.`;
  }
  return `${modelLabelText} is at its ${limit.window} on ${accountName}, reset time not reported. Pick another model, or wait for the reset.`;
}

export function formatStartPrompt(accountName: string, limit: LimitInfo, modelLabelText?: string, timeZone?: string): string {
  if (limit.model && modelLabelText) {
    return limit.untilKnown
      ? `${modelLabelText} is at its ${limit.window} on ${accountName} until ${formatLimitTime(limit.until, timeZone)}.`
      : `${modelLabelText} is at its ${limit.window} on ${accountName}, reset time not reported.`;
  }
  return limit.untilKnown
    ? `${accountName} is at its ${limit.window} until ${formatLimitTime(limit.until, timeZone)}.`
    : `${accountName} is at its ${limit.window}, reset time not reported.`;
}

export function formatQuickPickLimit(limit: LimitInfo, timeZone?: string): string {
  return limit.untilKnown
    ? `${limit.window} until ${formatLimitTime(limit.until, timeZone)}`
    : `${limit.window}, reset time not reported`;
}

export function formatRefusalFor(accountName: string, limit: LimitInfo, modelLabelText?: string, timeZone?: string): string {
  return limit.model && modelLabelText
    ? formatModelRefusal(modelLabelText, accountName, limit, timeZone)
    : formatAccountRefusal(accountName, limit, timeZone);
}
