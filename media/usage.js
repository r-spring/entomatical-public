// Use the owning machine's offset at this instant. Snapshots with only a zone use Intl as before.
// Cache Intl.DateTimeFormat instances (~5 total) keyed by method|tz|optKey instead of rebuilding a formatter on every
// locale call or churning a 4,096-entry ms-keyed LRU.
const HOST_FORMATTER_LIMIT = 64;
const HOST_RESULT_LIMIT = 512;
const hostFormatters = new Map();
const hostResults = new Map();
const DATE_TIME_FIELDS = ["weekday", "year", "month", "day", "hour", "minute", "second", "fractionalSecondDigits", "dateStyle", "timeStyle"];
function getHostFormatter(method, tz, options, optKey) {
  const fKey = `${method}|${tz || ""}|${optKey}`;
  let fmt = hostFormatters.get(fKey);
  if (fmt) return fmt;
  let hasField = false;
  for (let i = 0; i < DATE_TIME_FIELDS.length; i++) {
    if (options[DATE_TIME_FIELDS[i]] !== undefined) { hasField = true; break; }
  }
  const base = hasField ? options
    : method === "toLocaleString" ? { ...options, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }
    : method === "toLocaleTimeString" ? { ...options, hour: "numeric", minute: "numeric", second: "numeric" }
    : { ...options, year: "numeric", month: "numeric", day: "numeric" };
  if (tz) {
    try { fmt = new Intl.DateTimeFormat([], { ...base, timeZone: tz }); }
    catch {
      try { fmt = new Intl.DateTimeFormat([], base); }
      catch { fmt = new Intl.DateTimeFormat([], { ...base, timeZone: "UTC" }); }
    }
  } else {
    fmt = new Intl.DateTimeFormat([], base);
  }
  if (hostFormatters.size >= HOST_FORMATTER_LIMIT) hostFormatters.delete(hostFormatters.keys().next().value);
  hostFormatters.set(fKey, fmt);
  return fmt;
}
function formatHostDate(at, clock, method, options = {}) {
  const ms = typeof at === "number" ? at : at instanceof Date ? at.getTime() : Date.parse(at);
  if (!Number.isFinite(ms)) return "Invalid Date";
  const offsets = clock?.hostTimeOffsets;
  let offset;
  if (offsets?.length) {
    for (let i = offsets.length - 1; i >= 0; i--) {
      if (offsets[i][0] <= ms) { offset = offsets[i][1]; break; }
    }
  }
  const fixed = typeof offset === "number";
  const tz = fixed ? "UTC" : (typeof clock?.hostTimezone === "string" && clock.hostTimezone.trim() ? clock.hostTimezone.trim() : undefined);
  let optKey = "";
  for (const k in options) if (options[k] !== undefined) optKey += `${k}=${options[k]};`;
  const effectiveMs = fixed ? ms + offset * 1000 : ms;
  const rKey = `${method}|${tz || ""}|${optKey}|${effectiveMs}`;
  const cached = hostResults.get(rKey);
  if (cached !== undefined) return cached;
  const fmt = getHostFormatter(method, tz, options, optKey);
  const formatted = fmt.format(effectiveMs);
  if (hostResults.size >= HOST_RESULT_LIMIT) hostResults.delete(hostResults.keys().next().value);
  hostResults.set(rKey, formatted);
  return formatted;
}

// A reported quota is a snapshot, never an estimate of available requests.
function usageWindow(usage, key, now = Date.now(), timeZone, hostTimeOffsets, skipReset = false) {
  const value = usage?.[key];
  const resets = usage?.[`${key}Resets`];
  const valid = typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
  const hasReset = typeof resets === "number" && Number.isFinite(resets) && resets > 0;
  const expired = hasReset && resets * 1000 <= now;
  const stale = !usage || !Number.isFinite(usage.at) || now - usage.at >= 15 * 60_000;
  const reset = skipReset ? ""
    : expired ? "Reset time passed · awaiting a new reading"
    : hasReset ? `Resets ${formatHostDate(resets * 1000, { hostTimezone: timeZone, hostTimeOffsets }, "toLocaleString", { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`
    : "Reset time not reported";
  if (!valid || expired) return { text: expired ? "Awaiting update" : "Not reported", reset, tone: "unknown" };
  const rounded = Math.round(value);
  return {
    value,
    text: `${rounded}% used · ${100 - rounded}% remaining${stale ? " (last reported)" : ""}`,
    reset,
    stale,
    // A limit that was reached stays reached until its reset time, however old the reading (an expired window returned above).
    tone: value >= 100 && hasReset ? "limited" : stale ? "stale" : value >= 100 ? "limited" : value >= 80 ? "warning" : "normal",
  };
}

// A window's short name from its length in minutes: Claude's two keep their names, a provider's others say how long they are.
function windowShort(minutes) {
  return minutes === 300 ? "5-hour" : minutes === 7 * 1440 ? "weekly" : minutes < 1440 ? `${minutes / 60}-hour` : `${minutes / 1440}-day`;
}
function shortUsageGroup(group) {
  return typeof group === "string" ? group.trim().replace(/\s+models$/i, "").replace(/\s+and\s+/i, "/") : "";
}

// For the Max family, show the five-hour meter whenever Claude reports a value.
// A missing meter alone does not establish the account's entitlement.
function fiveHourShown(plan, usage) {
  return !/^max/i.test(plan || "") || typeof usage?.fiveHour === "number";
}

// The quick pick's one-line summary of an account (Switch account), by the same rules as the board's Accounts rows.
// A provider that reports its own windows (Codex) is read at their real lengths; Claude's reading has fiveHour and week.
function usageLine(usage, now = Date.now(), plan) {
  if (!usage) return "Usage not reported yet.";
  const part = (label, key, u = usage) => {
    const q = usageWindow(u, key, now, undefined, undefined, true);
    return q.value !== undefined ? `${label} ${Math.round(q.value)}%` : q.tone === "unknown" && q.text === "Awaiting update" ? `${label} has reset since the last reading` : `${label} unknown`;
  };
  const mins = Math.max(0, Math.floor((now - usage.at) / 60000));
  const age = mins >= 15 ? `last reported ${mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h`} ago` : "";
  const parts = usage.windows ? usage.windows.map((w) => part([shortUsageGroup(w.group), windowShort(w.minutes)].filter(Boolean).join(" "), "w", { at: usage.at, w: w.pct, wResets: w.resets }))
    : [fiveHourShown(plan, usage) && part("5-hour", "fiveHour"), part("weekly", "week"),
      ...(usage.scoped || []).map((s) => part(s.name, "w", { at: s.at, w: s.pct, wResets: s.resets }))];
  return [...parts, age].filter(Boolean).join(" · ");
}

// Per-model weekly limits at 100% on a Claude account (backed by canonical state.limits, with legacy limitedModels/accountRows fallback).
function limitedClaudeBuckets(state, account, now = Date.now()) {
  if (!account) return [];
  const out = [], seen = new Set();
  const add = (name) => {
    const clean = typeof name === "string" ? name.trim() : "";
    if (!clean || clean === "Model") return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) { seen.add(key); out.push(clean); }
  };
  const lim = state?.limits?.[account]?.models;
  if (lim && typeof lim === "object") {
    for (const [family, info] of Object.entries(lim)) {
      if (info && typeof info.until === "number" && info.until > now) add(family.charAt(0).toUpperCase() + family.slice(1));
    }
    return out;
  }
  for (const item of state?.limitedModels?.[account] || []) {
    const name = typeof item === "string" ? item : item?.name;
    const resets = typeof item === "object" ? item?.resets : undefined;
    if (typeof resets === "number" && Number.isFinite(resets) && resets > 0 && resets * 1000 <= now) continue;
    add(name);
  }
  const acct = String(account).trim().toLowerCase();
  for (const r of state?.accountRows || []) {
    if (r?.provider || !r?.loggedIn || !r.email) continue;
    const email = r.email.trim().toLowerCase();
    const folder = r.folder === "main (~/.claude)" ? "~/.claude" : String(r.folder || "").trim().toLowerCase();
    if (acct !== email && acct !== `${email} (${folder})`) continue;
    for (const s of r.usage?.scoped || []) {
      if (usageWindow({ at: s.at, w: s.pct, wResets: s.resets }, "w", now).tone === "limited") add(s.name);
    }
  }
  return out;
}

// Returns the exhausted bucket name when a Claude model choice (or an account's default model) is at 100% usage on this account.
function limitedClaudeModel(state, account, value, label = "", now = Date.now()) {
  const hit = modelLimit(state, account, value, label, now);
  if (hit) return hit.model ? hit.model.charAt(0).toUpperCase() + hit.model.slice(1) : hit.window;
  const buckets = limitedClaudeBuckets(state, account, now);
  if (!buckets.length) return undefined;
  let family = "", cleanLabel = "";
  if (!value) {
    const def = state?.defaultModels?.[account];
    if (!def) return undefined;
    cleanLabel = String(def).trim().toLowerCase();
    family = cleanLabel.split(/\s+/)[0] || "";
  } else {
    const v = String(value).trim().toLowerCase();
    family = /^(?:claude-)?([a-z]+)(?:-|$)/.exec(v)?.[1] || "";
    cleanLabel = String(label || "").replace(/^Default:\s*/i, "").trim().toLowerCase();
  }
  for (const bucket of buckets) {
    const b = bucket.toLowerCase();
    if (/^[a-z]+$/.test(b) ? family === b : cleanLabel === b || cleanLabel.startsWith(`${b} `)) return bucket;
  }
  return undefined;
}

// ---- FR-26 shared usage-limit helpers (used by media/board/*.js and media/plan-setup.js) ----
const CLAUDE_LIMIT_FALLBACK_ORDER = ["fable", "opus", "sonnet", "haiku"];
function limitTime(until, clock, now = Date.now()) {
  const opts = Math.abs(until - now) > 6 * 86_400_000
    ? { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }
    : { weekday: "short", hour: "2-digit", minute: "2-digit" };
  return formatHostDate(until, clock, "toLocaleString", opts);
}
function activeLimitEntry(entry, now = Date.now()) {
  return entry && typeof entry.until === "number" && Number.isFinite(entry.until) && entry.until > now ? entry : undefined;
}
function accountLimit(state, account, now = Date.now()) {
  if (!account) return undefined;
  return activeLimitEntry(state?.limits?.[account]?.account, now);
}
function modelFamilyKey(value, label = "") {
  const v = String(value || "").trim().toLowerCase();
  if (v) {
    const claude = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:-|$)/.exec(v);
    if (claude) return claude[1];
    return v;
  }
  const clean = String(label || "").replace(/^Default:\s*/i, "").trim().toLowerCase();
  return clean.split(/\s+/)[0] || "";
}
function modelLimit(state, account, value, label = "", now = Date.now()) {
  if (!account) return undefined;
  const models = state?.limits?.[account]?.models;
  if (!models || typeof models !== "object") return undefined;
  let key = "";
  if (!value) {
    const def = state?.defaultModels?.[account];
    if (!def) return undefined;
    key = modelFamilyKey("", def);
  } else {
    key = modelFamilyKey(value, label);
  }
  if (!key) return undefined;
  const hit = activeLimitEntry(models[key], now) || activeLimitEntry(models[String(value || "").trim().toLowerCase()], now);
  return hit ? { ...hit, model: key } : undefined;
}
function claudeDefaultFallback(state, account, now = Date.now()) {
  if (!account || accountLimit(state, account, now)) return undefined;
  const def = state?.defaultModels?.[account];
  if (!def) return undefined;
  const fam = modelFamilyKey("", def);
  const hit = modelLimit(state, account, fam, def, now);
  if (!hit) return undefined;
  const idx = CLAUDE_LIMIT_FALLBACK_ORDER.indexOf(fam);
  const order = idx >= 0
    ? [...CLAUDE_LIMIT_FALLBACK_ORDER.slice(idx + 1), ...CLAUDE_LIMIT_FALLBACK_ORDER.slice(0, idx)]
    : CLAUDE_LIMIT_FALLBACK_ORDER;
  for (const next of order) {
    if (!modelLimit(state, account, next, next, now)) {
      const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
      return { limitedFamily: fam, limitedName: cap(fam), nextFamily: next, nextName: cap(next), limit: hit };
    }
  }
  return undefined;
}
function limitOptionText(account, limit, clock, now = Date.now()) {
  return limit.untilKnown
    ? `${account} · ${limit.window} until ${limitTime(limit.until, clock, now)}`
    : `${account} · ${limit.window}, reset time not reported`;
}
function limitModelOptionText(label, limit, clock, now = Date.now()) {
  return limit.untilKnown
    ? `${label} · ${limit.window} on this account until ${limitTime(limit.until, clock, now)}`
    : `${label} · ${limit.window} on this account, reset time not reported`;
}
function limitDefaultLabel(nextName, limitedName) {
  return `Default (${nextName}: ${limitedName} is at its limit)`;
}
function limitFallbackNote(savedAccount, limit, otherAccount, clock, now = Date.now()) {
  return limit.untilKnown
    ? `${savedAccount} is at its ${limit.window} until ${limitTime(limit.until, clock, now)}, so this uses ${otherAccount}.`
    : `${savedAccount} is at its ${limit.window}, reset time not reported, so this uses ${otherAccount}.`;
}
function limitModelFallbackNote(savedModel, account, limit, otherLabel, clock, now = Date.now()) {
  return limit.untilKnown
    ? `${savedModel} is at its ${limit.window} on ${account} until ${limitTime(limit.until, clock, now)}, so this uses ${otherLabel}.`
    : `${savedModel} is at its ${limit.window} on ${account}, reset time not reported, so this uses ${otherLabel}.`;
}
function limitAllProviderNote(providerLabel, firstUntil, clock, now = Date.now()) {
  return firstUntil
    ? `Every ${providerLabel} account is at a usage limit. The first resets ${limitTime(firstUntil, clock, now)}.`
    : `Every ${providerLabel} account is at a usage limit.`;
}
function limitCardChip(limit, clock, now = Date.now()) {
  return limit.untilKnown
    ? `limit: ${limit.window} until ${limitTime(limit.until, clock, now)}`
    : `limit: ${limit.window}, reset time not reported`;
}
function accountRowLimit(state, r, now = Date.now()) {
  if (!state?.limits || !r) return undefined;
  const folderShort = r.folder === "main (~/.claude)" ? "~/.claude" : r.folder;
  const candidates = r.provider === "codex"
    ? (state.codex?.accounts || [])
    : r.provider === "grok"
    ? [`Grok · ${r.folder === "Default (~/.grok)" ? "~/.grok" : r.folder}`]
    : r.provider === "antigravity"
    ? [r.email && `Antigravity · ${r.email}`, "Antigravity · Shared", "Antigravity"].filter(Boolean)
    : [r.email && `${r.email} (${folderShort})`, r.email, r.folder].filter(Boolean);
  for (const name of candidates) {
    const lim = accountLimit(state, name, now);
    if (lim) return lim;
  }
  return undefined;
}
function limitAccountRowText(limit, clock, now = Date.now()) {
  return limit.untilKnown
    ? `Limited until ${limitTime(limit.until, clock, now)}`
    : "Limited, reset time not reported";
}

// What the task columns are drawn from. The host re-posts the whole state on a timer for the Accounts rows; when this is unchanged
// the columns are left as they are, so a follow-up being typed keeps its undo history, selection and scroll.
// Hash structurally without allocating or retaining a multi-MB JSON string, and ignore fields that only affect the form or Accounts.
const NON_COLUMN_KEYS = new Set([
  "accountRows", "activeAccount", "planningPrompt", "planningPromptCodex",
  "dictation", "autoStart", "lastUsed", "error", "setup",
  "helperModels", "claudeEfforts", "defaultModels", "limitedModels", "rev", "dailyUsage", "usageMeter", "appearance",
]);
function stateHash(value, skipRootKeys = false, taskHashOf = null) {
  let h1 = 0x811c9dc5, h2 = 0x9e3779b1, n = 0;
  const mixStr = (s) => {
    const len = s.length;
    h1 = Math.imul(h1 ^ 0x53, 0x01000193); h2 = Math.imul(h2 ^ 0x54, 0x85ebca6b);
    h1 = Math.imul(h1 ^ len, 0x01000193); h2 = Math.imul(h2 ^ ((len + 1) | 0), 0x85ebca6b);
    for (let i = 0; i < len; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 ^ ((c + 1) | 0), 0x85ebca6b);
    }
    n += len + 2;
  };
  const visit = (v, isRoot) => {
    if (v === null) { h1 = Math.imul(h1 ^ 0x4e, 0x01000193); h2 = Math.imul(h2 ^ 0x4f, 0x85ebca6b); n++; return; }
    const t = typeof v;
    if (t === "string") { mixStr(v); return; }
    if (t === "boolean") { const c = v ? 0x54 : 0x46; h1 = Math.imul(h1 ^ c, 0x01000193); h2 = Math.imul(h2 ^ (c + 1), 0x85ebca6b); n++; return; }
    if (t === "number") {
      h1 = Math.imul(h1 ^ 0x44, 0x01000193); h2 = Math.imul(h2 ^ 0x45, 0x85ebca6b); n++;
      if (Number.isFinite(v)) mixStr(String(v));
      else { h1 = Math.imul(h1 ^ 0x4e, 0x01000193); h2 = Math.imul(h2 ^ 0x4f, 0x85ebca6b); n++; }
      return;
    }
    if (t !== "object") { h1 = Math.imul(h1 ^ 0x55, 0x01000193); h2 = Math.imul(h2 ^ 0x56, 0x85ebca6b); n++; return; }
    if (v instanceof Date) { h1 = Math.imul(h1 ^ 0x44, 0x01000193); h2 = Math.imul(h2 ^ 0x45, 0x85ebca6b); n++; mixStr(v.toISOString()); return; }
    if (Array.isArray(v)) {
      const len = v.length;
      h1 = Math.imul(h1 ^ 0x5b, 0x01000193); h2 = Math.imul(h2 ^ 0x5c, 0x85ebca6b);
      h1 = Math.imul(h1 ^ len, 0x01000193); h2 = Math.imul(h2 ^ ((len + 1) | 0), 0x85ebca6b);
      n += 2;
      for (let i = 0; i < len; i++) {
        const item = v[i];
        if (item === undefined) { h1 = Math.imul(h1 ^ 0x4e, 0x01000193); h2 = Math.imul(h2 ^ 0x4f, 0x85ebca6b); n++; }
        else visit(item, false);
      }
      h1 = Math.imul(h1 ^ 0x5d, 0x01000193); h2 = Math.imul(h2 ^ 0x5e, 0x85ebca6b); n++;
      return;
    }
    h1 = Math.imul(h1 ^ 0x7b, 0x01000193); h2 = Math.imul(h2 ^ 0x7c, 0x85ebca6b); n++;
    const keys = Object.keys(v);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (isRoot && NON_COLUMN_KEYS.has(k)) continue;
      let val = v[k];
      if (val === undefined) continue;
      if (isRoot && (k === "asana" || k === "obsidian")) val = Boolean(val);
      mixStr(k);
      if (isRoot && k === "tasks" && taskHashOf && Array.isArray(val)) {
        const len = val.length;
        h1 = Math.imul(h1 ^ 0x5b, 0x01000193); h2 = Math.imul(h2 ^ 0x5c, 0x85ebca6b);
        h1 = Math.imul(h1 ^ len, 0x01000193); h2 = Math.imul(h2 ^ ((len + 1) | 0), 0x85ebca6b);
        n += 2;
        for (let j = 0; j < len; j++) mixStr(taskHashOf(val[j]));
        h1 = Math.imul(h1 ^ 0x5d, 0x01000193); h2 = Math.imul(h2 ^ 0x5e, 0x85ebca6b); n++;
      } else {
        visit(val, false);
      }
    }
    h1 = Math.imul(h1 ^ 0x7d, 0x01000193); h2 = Math.imul(h2 ^ 0x7e, 0x85ebca6b); n++;
  };
  visit(value === undefined ? {} : value, skipRootKeys);
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}:${n}`;
}
function columnsKey(state, taskHashOf = null) {
  return stateHash(state || {}, true, taskHashOf);
}
if (typeof module !== "undefined") module.exports = { formatHostDate, usageWindow, usageLine, windowShort, shortUsageGroup, fiveHourShown, limitedClaudeBuckets, limitedClaudeModel, limitTime, accountLimit, accountRowLimit, modelLimit, claudeDefaultFallback, limitOptionText, limitModelOptionText, limitDefaultLabel, limitFallbackNote, limitModelFallbackNote, limitAllProviderNote, limitCardChip, limitAccountRowText, columnsKey, stateHash };
