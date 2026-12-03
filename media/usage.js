// Use the owning machine's offset at this instant. Snapshots with only a zone use Intl as before.
// The same instant, method, options and clock always print the same text, and each locale call builds a formatter: a redraw of 181 cards
// asked for about 3,600 of them (9 % of the extension host's freezes in its profiles of 25 November 2026), so answers are kept.
const HOST_DATE_LIMIT = 4096;
const hostDates = new Map();
function formatHostDate(at, clock, method, options = {}) {
  const date = new Date(at);
  const ms = date.getTime();
  const offset = clock?.hostTimeOffsets?.findLast(([from]) => from <= ms)?.[1];
  const fixed = typeof offset === "number";
  const tz = typeof clock?.hostTimezone === "string" && clock.hostTimezone.trim() ? clock.hostTimezone.trim() : undefined;
  let optKey = "";
  for (const k in options) if (options[k] !== undefined) optKey += `${k}=${options[k]};`;
  const key = `${ms}|${method}|${fixed ? `+${offset}` : `z${tz || ""}`}|${optKey}`;
  let text = hostDates.get(key);
  if (text !== undefined) {
    hostDates.delete(key);
    hostDates.set(key, text);
    return text;
  }
  if (fixed) {
    text = new Date(ms + offset * 1000)[method]([], { ...options, timeZone: "UTC" });
  } else if (tz) {
    try {
      text = date[method]([], { ...options, timeZone: tz });
    } catch {
      try { text = date[method]([], options); }
      catch { text = date[method]([], { ...options, timeZone: "UTC" }); }
    }
  } else {
    text = date[method]([], options);
  }
  if (hostDates.size >= HOST_DATE_LIMIT) hostDates.delete(hostDates.keys().next().value);
  hostDates.set(key, text);
  return text;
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
  const parts = usage.windows ? usage.windows.map((w) => part(windowShort(w.minutes), "w", { at: usage.at, w: w.pct, wResets: w.resets }))
    : [fiveHourShown(plan, usage) && part("5-hour", "fiveHour"), part("weekly", "week"),
      ...(usage.scoped || []).map((s) => part(s.name, "w", { at: s.at, w: s.pct, wResets: s.resets }))];
  return [...parts, age].filter(Boolean).join(" · ");
}

// What the task columns are drawn from. The host re-posts the whole state on a timer for the Accounts rows; when this is unchanged
// the columns are left as they are, so a follow-up being typed keeps its undo history, selection and scroll.
// Hash structurally without allocating or retaining a multi-MB JSON string, and ignore fields that only affect the form or Accounts.
const NON_COLUMN_KEYS = new Set([
  "accountRows", "activeAccount", "planningPrompt", "planningPromptCodex",
  "battleRoyale", "dictation", "autoStart", "lastUsed", "error", "setup",
  "helperModels", "claudeEfforts", "defaultModels",
]);
function stateHash(value, skipRootKeys = false) {
  let h1 = 0x811c9dc5, h2 = 0x9e3779b1, n = 0;
  const mix = (c) => {
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ ((c + 1) | 0), 0x85ebca6b);
    n++;
  };
  const mixStr = (s) => {
    mix(0x53); mix(s.length);
    for (let i = 0; i < s.length; i++) mix(s.charCodeAt(i));
  };
  const visit = (v, isRoot) => {
    if (v === null) { mix(0x4e); return; }
    const t = typeof v;
    if (t === "boolean") { mix(v ? 0x54 : 0x46); return; }
    if (t === "number") { mix(0x44); if (Number.isFinite(v)) mixStr(String(v)); else mix(0x4e); return; }
    if (t === "string") { mixStr(v); return; }
    if (t !== "object") { mix(0x55); return; }
    if (v instanceof Date) { mix(0x44); mixStr(v.toISOString()); return; }
    if (Array.isArray(v)) {
      mix(0x5b); mix(v.length);
      for (let i = 0; i < v.length; i++) {
        if (v[i] === undefined) mix(0x4e);
        else visit(v[i], false);
      }
      mix(0x5d);
      return;
    }
    mix(0x7b);
    const keys = Object.keys(v);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (isRoot && NON_COLUMN_KEYS.has(k)) continue;
      let val = v[k];
      if (val === undefined) continue;
      if (isRoot && (k === "asana" || k === "obsidian")) val = Boolean(val);
      mixStr(k);
      visit(val, false);
    }
    mix(0x7d);
  };
  visit(value === undefined ? {} : value, skipRootKeys);
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}:${n}`;
}
function columnsKey(state) {
  return stateHash(state || {}, true);
}
if (typeof module !== "undefined") module.exports = { formatHostDate, usageWindow, usageLine, windowShort, fiveHourShown, columnsKey, stateHash };
