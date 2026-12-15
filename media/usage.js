// Shared host-time formatting, quota window reading, FR-26 usage limits, and structural state hashing.
const HOST_FORMATTER_LIMIT = 64, HOST_RESULT_LIMIT = 512;
const hostFormatters = new Map(), hostResults = new Map();
const DATE_TIME_FIELDS = ["weekday", "year", "month", "day", "hour", "minute", "second", "fractionalSecondDigits", "dateStyle", "timeStyle"];
function getHostFormatter(method, tz, options, optKey) {
  const fKey = `${method}|${tz || ""}|${optKey}`;
  let fmt = hostFormatters.get(fKey);
  if (fmt) return fmt;
  const hasField = DATE_TIME_FIELDS.some((f) => options[f] !== undefined);
  const base = hasField ? options : method === "toLocaleString" ? { ...options, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }
    : method === "toLocaleTimeString" ? { ...options, hour: "numeric", minute: "numeric", second: "numeric" } : { ...options, year: "numeric", month: "numeric", day: "numeric" };
  if (tz) {
    try { fmt = new Intl.DateTimeFormat([], { ...base, timeZone: tz }); }
    catch { try { fmt = new Intl.DateTimeFormat([], base); } catch { fmt = new Intl.DateTimeFormat([], { ...base, timeZone: "UTC" }); } }
  } else fmt = new Intl.DateTimeFormat([], base);
  if (hostFormatters.size >= HOST_FORMATTER_LIMIT) hostFormatters.delete(hostFormatters.keys().next().value);
  hostFormatters.set(fKey, fmt);
  return fmt;
}
function formatHostDate(at, clock, method, options = {}) {
  const ms = typeof at === "number" ? at : at instanceof Date ? at.getTime() : Date.parse(at);
  if (!Number.isFinite(ms)) return "Invalid Date";
  const offsets = clock?.hostTimeOffsets;
  let offset;
  if (offsets?.length) for (let i = offsets.length - 1; i >= 0; i--) if (offsets[i][0] <= ms) { offset = offsets[i][1]; break; }
  const fixed = typeof offset === "number";
  const tz = fixed ? "UTC" : (typeof clock?.hostTimezone === "string" && clock.hostTimezone.trim() ? clock.hostTimezone.trim() : undefined);
  let optKey = "";
  for (const k in options) if (options[k] !== undefined) optKey += `${k}=${options[k]};`;
  const effectiveMs = fixed ? ms + offset * 1000 : ms, rKey = `${method}|${tz || ""}|${optKey}|${effectiveMs}`, cached = hostResults.get(rKey);
  if (cached !== undefined) return cached;
  const formatted = getHostFormatter(method, tz, options, optKey).format(effectiveMs);
  if (hostResults.size >= HOST_RESULT_LIMIT) hostResults.delete(hostResults.keys().next().value);
  hostResults.set(rKey, formatted);
  return formatted;
}

function usageWindow(usage, key, now = Date.now(), timeZone, hostTimeOffsets, skipReset = false) {
  const value = usage?.[key], resets = usage?.[`${key}Resets`];
  const valid = typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
  const hasReset = typeof resets === "number" && Number.isFinite(resets) && resets > 0, expired = hasReset && resets * 1000 <= now;
  const stale = !usage || !Number.isFinite(usage.at) || now - usage.at >= 15 * 60_000;
  const reset = skipReset ? "" : expired ? "Reset time passed · awaiting a new reading"
    : hasReset ? `Resets ${formatHostDate(resets * 1000, { hostTimezone: timeZone, hostTimeOffsets }, "toLocaleString", { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`
    : "Reset time not reported";
  if (!valid || expired) return { text: expired ? "Awaiting update" : "Not reported", reset, tone: "unknown" };
  const rounded = Math.round(value);
  return {
    value, text: `${rounded}% used · ${100 - rounded}% remaining${stale ? " (last reported)" : ""}`, reset, stale,
    tone: value >= 100 && hasReset ? "limited" : stale ? "stale" : value >= 100 ? "limited" : value >= 80 ? "warning" : "normal",
  };
}
const windowShort = (minutes) => (minutes === 300 ? "5-hour" : minutes === 7 * 1440 ? "weekly" : minutes < 1440 ? `${minutes / 60}-hour` : `${minutes / 1440}-day`);
const shortUsageGroup = (group) => (typeof group === "string" ? group.trim().replace(/\s+models$/i, "").replace(/\s+and\s+/i, "/") : "");
const fiveHourShown = (plan, usage) => !/^max/i.test(plan || "") || typeof usage?.fiveHour === "number";

function usageLine(usage, now = Date.now(), plan) {
  if (!usage) return "Usage not reported yet.";
  const part = (label, key, u = usage) => {
    const q = usageWindow(u, key, now, undefined, undefined, true);
    return q.value !== undefined ? `${label} ${Math.round(q.value)}%` : q.tone === "unknown" && q.text === "Awaiting update" ? `${label} has reset since the last reading` : `${label} unknown`;
  };
  const mins = Math.max(0, Math.floor((now - usage.at) / 60000));
  const age = mins >= 15 ? `last reported ${mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h`} ago` : "";
  const parts = usage.windows ? usage.windows.map((w) => part([shortUsageGroup(w.group), windowShort(w.minutes)].filter(Boolean).join(" "), "w", { at: usage.at, w: w.pct, wResets: w.resets }))
    : [fiveHourShown(plan, usage) && part("5-hour", "fiveHour"), part("weekly", "week"), ...(usage.scoped || []).map((s) => part(s.name, "w", { at: s.at, w: s.pct, wResets: s.resets }))];
  return [...parts, age].filter(Boolean).join(" · ");
}

function limitedClaudeBuckets(state, account, now = Date.now()) {
  if (!account) return [];
  const out = [], seen = new Set();
  const add = (name) => { const clean = typeof name === "string" ? name.trim() : "", k = clean.toLowerCase(); if (clean && clean !== "Model" && !seen.has(k)) { seen.add(k); out.push(clean); } };
  const lim = state?.limits?.[account]?.models;
  if (lim && typeof lim === "object") {
    for (const [family, info] of Object.entries(lim)) if (info && typeof info.until === "number" && info.until > now) add(family.charAt(0).toUpperCase() + family.slice(1));
    return out;
  }
  for (const item of state?.limitedModels?.[account] || []) {
    const resets = typeof item === "object" ? item?.resets : undefined;
    if (!(typeof resets === "number" && Number.isFinite(resets) && resets > 0 && resets * 1000 <= now)) add(typeof item === "string" ? item : item?.name);
  }
  const acct = String(account).trim().toLowerCase();
  for (const r of state?.accountRows || []) {
    if (r?.provider || !r?.loggedIn || !r.email) continue;
    const email = r.email.trim().toLowerCase(), folder = r.folder === "main (~/.claude)" ? "~/.claude" : String(r.folder || "").trim().toLowerCase();
    if (acct === email || acct === `${email} (${folder})`) for (const s of r.usage?.scoped || []) if (usageWindow({ at: s.at, w: s.pct, wResets: s.resets }, "w", now).tone === "limited") add(s.name);
  }
  return out;
}
function limitedClaudeModel(state, account, value, label = "", now = Date.now()) {
  const hit = modelLimit(state, account, value, label, now);
  if (hit) return hit.model ? hit.model.charAt(0).toUpperCase() + hit.model.slice(1) : hit.window;
  const buckets = limitedClaudeBuckets(state, account, now);
  if (!buckets.length) return undefined;
  let family = "", cleanLabel = "";
  if (!value) {
    const def = state?.defaultModels?.[account];
    if (!def) return undefined;
    cleanLabel = String(def).trim().toLowerCase(); family = cleanLabel.split(/\s+/)[0] || "";
  } else {
    family = /^(?:claude-)?([a-z]+)(?:-|$)/.exec(String(value).trim().toLowerCase())?.[1] || "";
    cleanLabel = String(label || "").replace(/^Default:\s*/i, "").trim().toLowerCase();
  }
  return buckets.find((bucket) => { const b = bucket.toLowerCase(); return /^[a-z]+$/.test(b) ? family === b : cleanLabel === b || cleanLabel.startsWith(`${b} `); });
}

const CLAUDE_LIMIT_FALLBACK_ORDER = ["fable", "opus", "sonnet", "haiku"];
function limitTime(until, clock, now = Date.now()) {
  return formatHostDate(until, clock, "toLocaleString", Math.abs(until - now) > 6 * 86_400_000
    ? { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" } : { weekday: "short", hour: "2-digit", minute: "2-digit" });
}
const activeLimitEntry = (entry, now = Date.now()) => (entry && typeof entry.until === "number" && Number.isFinite(entry.until) && entry.until > now ? entry : undefined);
const accountLimit = (state, account, now = Date.now()) => (account ? activeLimitEntry(state?.limits?.[account]?.account, now) : undefined);
function modelFamilyKey(value, label = "") {
  const v = String(value || "").trim().toLowerCase();
  if (v) return /^(?:claude-)?(opus|sonnet|haiku|fable)(?:-|$)/.exec(v)?.[1] || v;
  return String(label || "").replace(/^Default:\s*/i, "").trim().toLowerCase().split(/\s+/)[0] || "";
}
function modelLimit(state, account, value, label = "", now = Date.now()) {
  const models = account && state?.limits?.[account]?.models;
  if (!models || typeof models !== "object") return undefined;
  const key = value ? modelFamilyKey(value, label) : (state?.defaultModels?.[account] ? modelFamilyKey("", state.defaultModels[account]) : "");
  const hit = key && (activeLimitEntry(models[key], now) || activeLimitEntry(models[String(value || "").trim().toLowerCase()], now));
  return hit ? { ...hit, model: key } : undefined;
}
function claudeDefaultFallback(state, account, now = Date.now()) {
  if (!account || accountLimit(state, account, now)) return undefined;
  const def = state?.defaultModels?.[account];
  if (!def) return undefined;
  const fam = modelFamilyKey("", def), hit = modelLimit(state, account, fam, def, now);
  if (!hit) return undefined;
  const idx = CLAUDE_LIMIT_FALLBACK_ORDER.indexOf(fam);
  const order = idx >= 0 ? [...CLAUDE_LIMIT_FALLBACK_ORDER.slice(idx + 1), ...CLAUDE_LIMIT_FALLBACK_ORDER.slice(0, idx)] : CLAUDE_LIMIT_FALLBACK_ORDER;
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  for (const next of order) if (!modelLimit(state, account, next, next, now)) return { limitedFamily: fam, limitedName: cap(fam), nextFamily: next, nextName: cap(next), limit: hit };
  return undefined;
}
const limitOptionText = (account, limit, clock, now = Date.now()) => limit.untilKnown ? `${account} · ${limit.window} until ${limitTime(limit.until, clock, now)}` : `${account} · ${limit.window}, reset time not reported`;
const limitModelOptionText = (label, limit, clock, now = Date.now()) => limit.untilKnown ? `${label} · ${limit.window} on this account until ${limitTime(limit.until, clock, now)}` : `${label} · ${limit.window} on this account, reset time not reported`;
const limitDefaultLabel = (nextName, limitedName) => `Default (${nextName}: ${limitedName} is at its limit)`;
const limitFallbackNote = (savedAccount, limit, otherAccount, clock, now = Date.now()) => limit.untilKnown ? `${savedAccount} is at its ${limit.window} until ${limitTime(limit.until, clock, now)}, so this uses ${otherAccount}.` : `${savedAccount} is at its ${limit.window}, reset time not reported, so this uses ${otherAccount}.`;
const limitModelFallbackNote = (savedModel, account, limit, otherLabel, clock, now = Date.now()) => limit.untilKnown ? `${savedModel} is at its ${limit.window} on ${account} until ${limitTime(limit.until, clock, now)}, so this uses ${otherLabel}.` : `${savedModel} is at its ${limit.window} on ${account}, reset time not reported, so this uses ${otherLabel}.`;
const limitAllProviderNote = (providerLabel, firstUntil, clock, now = Date.now()) => firstUntil ? `Every ${providerLabel} account is at a usage limit. The first resets ${limitTime(firstUntil, clock, now)}.` : `Every ${providerLabel} account is at a usage limit.`;
const limitCardChip = (limit, clock, now = Date.now()) => limit.untilKnown ? `limit: ${limit.window} until ${limitTime(limit.until, clock, now)}` : `limit: ${limit.window}, reset time not reported`;
function accountRowLimit(state, r, now = Date.now()) {
  if (!state?.limits || !r) return undefined;
  const folderShort = r.folder === "main (~/.claude)" ? "~/.claude" : r.folder;
  const codexLabel = r.email || "API key";
  const candidates = r.provider === "codex" ? (r.removable ? [`Codex · ${codexLabel} (${r.folder})`] : [`Codex · ${codexLabel}`, "Codex"])
    : r.provider === "grok" ? [`Grok · ${r.folder === "Default (~/.grok)" ? "~/.grok" : r.folder}`]
    : r.provider === "antigravity" ? [r.email && `Antigravity · ${r.email}`, "Antigravity · Shared", "Antigravity"].filter(Boolean)
    : [r.email && `${r.email} (${folderShort})`, r.email, r.folder].filter(Boolean);
  for (const name of candidates) { const lim = accountLimit(state, name, now); if (lim) return lim; }
  return undefined;
}
const limitAccountRowText = (limit, clock, now = Date.now()) => limit.untilKnown ? `Limited until ${limitTime(limit.until, clock, now)}` : "Limited, reset time not reported";

const NON_COLUMN_KEYS = new Set(["accountRows", "activeAccount", "planningPrompt", "promptTemplates", "dictation", "autoStart", "lastUsed", "error", "setup", "helperModels", "claudeEfforts", "defaultModels", "limitedModels", "rev", "dailyUsage", "usageMeter", "appearance"]);
function stateHash(value, skipRootKeys = false, taskHashOf = null) {
  let h1 = 0x811c9dc5, h2 = 0x9e3779b1, n = 0;
  const tag = (a, b) => { h1 = Math.imul(h1 ^ a, 0x01000193); h2 = Math.imul(h2 ^ b, 0x85ebca6b); n++; };
  const mixLen = (a, b, len) => { tag(a, b); h1 = Math.imul(h1 ^ len, 0x01000193); h2 = Math.imul(h2 ^ ((len + 1) | 0), 0x85ebca6b); n++; };
  const mixStr = (s) => {
    const len = s.length; mixLen(0x53, 0x54, len);
    for (let i = 0; i < len; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 0x01000193); h2 = Math.imul(h2 ^ ((c + 1) | 0), 0x85ebca6b); }
    n += len;
  };
  const visit = (v, isRoot) => {
    if (v === null) return tag(0x4e, 0x4f);
    const t = typeof v;
    if (t === "string") return mixStr(v);
    if (t === "boolean") { const c = v ? 0x54 : 0x46; return tag(c, c + 1); }
    if (t === "number") { tag(0x44, 0x45); if (Number.isFinite(v)) mixStr(String(v)); else tag(0x4e, 0x4f); return; }
    if (t !== "object") return tag(0x55, 0x56);
    if (v instanceof Date) { tag(0x44, 0x45); return mixStr(v.toISOString()); }
    if (Array.isArray(v)) {
      mixLen(0x5b, 0x5c, v.length);
      for (const item of v) if (item === undefined) tag(0x4e, 0x4f); else visit(item, false);
      return tag(0x5d, 0x5e);
    }
    tag(0x7b, 0x7c);
    for (const k of Object.keys(v)) {
      if (isRoot && NON_COLUMN_KEYS.has(k)) continue;
      let val = v[k];
      if (val === undefined) continue;
      if (isRoot && (k === "asana" || k === "obsidian")) val = Boolean(val);
      mixStr(k);
      if (isRoot && k === "tasks" && taskHashOf && Array.isArray(val)) {
        mixLen(0x5b, 0x5c, val.length);
        for (const t2 of val) mixStr(taskHashOf(t2));
        tag(0x5d, 0x5e);
      } else visit(val, false);
    }
    tag(0x7d, 0x7e);
  };
  visit(value === undefined ? {} : value, skipRootKeys);
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}:${n}`;
}
const columnsKey = (state, taskHashOf = null) => stateHash(state || {}, true, taskHashOf);
if (typeof module !== "undefined") module.exports = { formatHostDate, usageWindow, usageLine, windowShort, shortUsageGroup, fiveHourShown, limitedClaudeBuckets, limitedClaudeModel, limitTime, accountLimit, accountRowLimit, modelLimit, claudeDefaultFallback, limitOptionText, limitModelOptionText, limitDefaultLabel, limitFallbackNote, limitModelFallbackNote, limitAllProviderNote, limitCardChip, limitAccountRowText, columnsKey, stateHash };
