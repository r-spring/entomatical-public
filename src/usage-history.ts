/**
 * Usage history and what a task cost in percentage points.
 *
 * Each account's latest quota reading lives in ~/.entomatical/usage/<key>.json (one overwritten file: statusline.js, both wrappers,
 * accounts.ts and codex.ts write it). That alone cannot say what a task cost, so this keeps a history beside it,
 * <key>.history.jsonl, one reading per line, appended whenever a reading differs from the last one kept (or 15 minutes have passed).
 * A task records the account's reading when its session starts running and again when it reaches Review or Done (Board.stampUsage);
 * the difference is how many percentage points of each window the account moved while the task ran. Other sessions on the same
 * account move the same window, so the figure is "the account's usage moved by" rather than "this task alone used"; the card says so.
 * A window that reset during a run has no comparable figure, and says so instead of a number.
 */
import * as fs from "fs";
import * as path from "path";
import { lruGet, lruSet, Usage, USAGE_DIR, windowName, writeFileAtomic } from "./sessions";

/** One run of a task's session: from entering Running to reaching Review or Done. */
export interface UsageRun { startedAt: number; start?: Usage; endedAt?: number; end?: Usage }
/** One window of a reading, by name ("5-hour", "weekly", "{n}-hour", "{n}-day"). */
export interface Reading { name: string; pct: number; resets?: number }
/** Measured movement across finished runs. Points are a subtotal when any run crossed a reset or lacked either endpoint. */
export interface WindowCost { name: string; points?: number; reset?: boolean; incomplete?: boolean }
export interface TaskCost { windows: WindowCost[]; runs: number; open: boolean }

const KEEP_LINES = 2000, COMPACT_BYTES = 1 << 20, COMPACT_TARGET_BYTES = 512 * 1024, REPEAT_AFTER = 15 * 60_000;
const historyFile = (key: string, dir: string) => path.join(dir, `${key}.history.jsonl`);
const shortUsageGroup = (group: string) => group.trim().replace(/\s+models$/i, "").replace(/\s+and\s+/i, "/");

/** A reading's windows by name, in the order the board shows them. */
export function readings(u: Usage | undefined): Reading[] {
  if (!u) return [];
  if (u.windows) return u.windows.filter((w) => typeof w.pct === "number").map((w) => ({
    name: w.group ? `${shortUsageGroup(w.group)} ${windowName(w.minutes)}` : windowName(w.minutes), pct: w.pct!, resets: w.resets,
  }));
  const out: Reading[] = [];
  if (typeof u.fiveHour === "number") out.push({ name: "5-hour", pct: u.fiveHour, resets: u.fiveHourResets });
  if (typeof u.week === "number") out.push({ name: "weekly", pct: u.week, resets: u.weekResets });
  return out;
}

function sameReading(a: Usage, b: Usage): boolean {
  const ra = readings(a), rb = readings(b);
  return ra.length === rb.length && ra.every((x, i) => x.name === rb[i].name && x.pct === rb[i].pct && x.resets === rb[i].resets);
}

/** The file's last whole reading, read from its tail only: several extension processes append to one history, so no process can cache it. */
function lastInFile(file: string): Usage | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size, tail = Buffer.alloc(Math.min(size, 8192));
    const count = fs.readSync(fd, tail, 0, tail.length, size - tail.length);
    for (const line of tail.subarray(0, count).toString("utf8").split("\n").reverse()) {
      try { const u = JSON.parse(line); if (u && Number.isFinite(u.at)) return u; } catch {}
    }
  } catch {} finally { if (fd !== undefined) fs.closeSync(fd); }
  return undefined;
}

/** Appends one JSONL line and compacts the file in place once it exceeds `COMPACT_BYTES`. */
export function appendBoundedJsonl(file: string, line: string, writeAtomic = writeFileAtomic): void {
  fs.appendFileSync(file, line);
  try {
    if (fs.statSync(file).size > COMPACT_BYTES) {
      const kept = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-KEEP_LINES);
      const lens = kept.map((l) => Buffer.byteLength(l, "utf8") + 1);
      let totalBytes = lens.reduce((a, b) => a + b, 0), start = 0;
      if (totalBytes >= COMPACT_BYTES - 8 * 1024) while (start < kept.length - 1 && totalBytes > COMPACT_TARGET_BYTES) totalBytes -= lens[start++];
      writeAtomic(file, (start ? kept.slice(start) : kept).join("\n") + "\n");
    }
  } catch {}
}

/** Keeps a reading in the account's history when it is new: different windows, or the same ones 15 minutes later. */
export function recordUsage(key: string, usage: Usage | undefined, dir = USAGE_DIR) {
  if (!usage) return;
  const file = historyFile(key, dir), last = lastInFile(file);
  if (last && (usage.at <= last.at || (sameReading(last, usage) && usage.at - last.at < REPEAT_AFTER))) return;
  if (!last) fs.mkdirSync(dir, { recursive: true });
  appendBoundedJsonl(file, JSON.stringify(usage) + "\n");
}

const HISTORY_CACHE_LIMIT = 64;
const historyCache = new Map<string, { identity: string; offset: number; size: number; mtime: number; anchor: Buffer; entries: Usage[]; sorted: Usage[] }>();

/** The account's kept readings, oldest first. Bad lines are skipped. Cached by file identity, size and mtime with incremental tail reads. */
export function readHistory(key: string, dir = USAGE_DIR): Usage[] {
  const file = historyFile(key, dir);
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch { historyCache.delete(file); return []; }
  const identity = `${st.dev}:${st.ino}`, hit = lruGet(historyCache, file);
  if (hit && hit.identity === identity && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.sorted.slice();
  let fd: number;
  try { fd = fs.openSync(file, "r"); } catch { historyCache.delete(file); return []; }
  try {
    let from = hit && hit.identity === identity && st.size > hit.size ? hit : undefined;
    if (from?.anchor.length) {
      const now = Buffer.allocUnsafe(from.anchor.length);
      if (fs.readSync(fd, now, 0, now.length, from.offset - now.length) !== now.length || !now.equals(from.anchor)) from = undefined;
    }
    const entries = from ? from.entries.slice() : [], offset = from ? from.offset : 0, toRead = st.size - offset;
    let nextOffset = offset, anchor = from?.anchor ?? Buffer.alloc(0), view: Usage[];
    const parseInto = (chunk: string, target: Usage[]) => {
      for (const line of chunk.split("\n")) {
        if (!line.trim()) continue;
        try { const u = JSON.parse(line); if (u && Number.isFinite(u.at) && u.at > 0) target.push(u); } catch {}
      }
    };
    if (toRead > 0) {
      const buf = Buffer.allocUnsafe(toRead), slice = buf.subarray(0, fs.readSync(fd, buf, 0, toRead, offset)), end = slice.lastIndexOf(0x0a) + 1;
      if (end > 0) { parseInto(slice.subarray(0, end).toString("utf8"), entries); nextOffset = offset + end; }
      view = entries.slice().sort((a, b) => a.at - b.at);
      if (end < slice.length) { const extra = entries.slice(); parseInto(slice.subarray(end).toString("utf8"), extra); view = extra.sort((a, b) => a.at - b.at); }
      const anchorLen = Math.min(64, nextOffset), anchorBuf = Buffer.allocUnsafe(anchorLen);
      const anchorCount = anchorLen ? fs.readSync(fd, anchorBuf, 0, anchorLen, nextOffset - anchorLen) : 0;
      anchor = anchorCount === anchorLen ? anchorBuf : anchorBuf.subarray(0, anchorCount);
    } else view = entries.slice().sort((a, b) => a.at - b.at);
    lruSet(historyCache, file, { identity, offset: nextOffset, size: st.size, mtime: st.mtimeMs, anchor, entries, sorted: view }, HISTORY_CACHE_LIMIT);
    return view.slice();
  } catch { historyCache.delete(file); return []; }
  finally { fs.closeSync(fd); }
}

export function startReading(latest: Usage | undefined, at: number): Usage | undefined {
  if (!latest) return undefined;
  const expired = (pct?: number, resets?: number) => Number.isFinite(pct) && typeof resets === "number" && resets * 1000 <= at;
  if (latest.windows) return { ...latest, windows: latest.windows.map((w) => { if (!expired(w.pct, w.resets)) return w; const { resets: _r, ...rest } = w; return { ...rest, pct: 0 }; }) };
  const next: Usage = { ...latest };
  if (expired(latest.fiveHour, latest.fiveHourResets)) { next.fiveHour = 0; delete next.fiveHourResets; }
  if (expired(latest.week, latest.weekResets)) { next.week = 0; delete next.weekResets; }
  return next;
}

/** Percentage points each window moved over the task's runs. */
export function taskCost(runs: UsageRun[] | undefined): TaskCost | undefined {
  if (!runs?.length) return undefined;
  const finished = runs.filter(r => r.endedAt).map(r => ({ starts: readings(r.start), ends: readings(r.end), endAt: r.end?.at }));
  const names = new Set(finished.flatMap(r => [...r.ends, ...r.starts].map(x => x.name)));
  const windows = Array.from(names, (name): WindowCost => {
    const cost: WindowCost = { name };
    for (const run of finished) {
      const s = run.starts.find(r => r.name === name), e = run.ends.find(r => r.name === name);
      if (!s || !e) { cost.incomplete = true; continue; }
      if ((s.resets !== undefined && run.endAt !== undefined && s.resets * 1000 <= run.endAt) || e.pct < s.pct) { cost.reset = true; continue; }
      cost.points = (cost.points ?? 0) + (e.pct - s.pct);
    }
    return cost;
  });
  return { windows, runs: runs.length, open: !runs.at(-1)!.endedAt };
}

/** Task shape needed for FR-19 daily account/task usage rollup. */
export interface UsageRollupTask { id: string; title: string; account?: string; provider?: string; usageRuns?: UsageRun[] }
export interface DailyWindowTotal { name: string; points?: number; resetCount: number; unknownCount: number; measuredRuns: number }
export interface DailyTaskUsage { id: string; title: string; windows: DailyWindowTotal[]; runs: number; concurrent: boolean; crossedMidnight: boolean; unknownRuns: number }
export interface DailyAccountUsage { account: string; provider: string; windows: DailyWindowTotal[]; tasks: DailyTaskUsage[]; concurrent: boolean; crossedMidnight: boolean; unknownRuns: number }
export interface DailyUsageDay { day: string; accounts: DailyAccountUsage[] }
export interface DailyUsageRollup { days: DailyUsageDay[]; note: string }

/** Formats a timestamp as YYYY-MM-DD in the supplied UTC offset (seconds) or local time. */
export function localDayKey(ms: number, offsetSeconds?: number): string {
  const off = typeof offsetSeconds === "number" && Number.isFinite(offsetSeconds), d = new Date(off ? ms + offsetSeconds * 1000 : ms);
  const y = off ? d.getUTCFullYear() : d.getFullYear(), m = (off ? d.getUTCMonth() : d.getMonth()) + 1, day = off ? d.getUTCDate() : d.getDate();
  return `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

interface IndexedRun { taskId: string; taskTitle: string; account: string; provider: string; startedAt: number; endedAt: number; start?: Usage; end?: Usage; day: string; crossedMidnight: boolean; concurrent: boolean }

export function dailyUsageRollup(tasks: UsageRollupTask[], options: { maxDays?: number; offsetSeconds?: number } = {}): DailyUsageRollup {
  const maxDays = Math.max(1, options.maxDays ?? 14), indexed: IndexedRun[] = [];
  for (const t of tasks) {
    if (!t.usageRuns?.length) continue;
    const account = t.account || "~/.claude", provider = t.provider || "claude";
    for (const run of t.usageRuns) {
      if (!run || !Number.isFinite(run.startedAt) || !run.endedAt || !Number.isFinite(run.endedAt)) continue;
      const startDay = localDayKey(run.startedAt, options.offsetSeconds), day = localDayKey(run.endedAt, options.offsetSeconds);
      indexed.push({ taskId: t.id, taskTitle: t.title || t.id, account, provider, startedAt: run.startedAt, endedAt: run.endedAt, start: run.start, end: run.end, day, crossedMidnight: startDay !== day, concurrent: false });
    }
  }
  const byAccount = new Map<string, IndexedRun[]>();
  for (const r of indexed) { const list = byAccount.get(r.account) ?? []; if (!list.length) byAccount.set(r.account, list); list.push(r); }
  type Top2 = { id1?: string; v1: number; id2?: string; v2: number };
  const track = (top: Top2, taskId: string, val: number, cmp: (a: number, b: number) => boolean) => {
    if (top.id1 === taskId) { if (cmp(val, top.v1)) top.v1 = val; }
    else if (cmp(val, top.v1)) { top.id2 = top.id1; top.v2 = top.v1; top.id1 = taskId; top.v1 = val; }
    else if (top.id2 === taskId) { if (cmp(val, top.v2)) top.v2 = val; }
    else if (cmp(val, top.v2)) { top.id2 = taskId; top.v2 = val; }
  };
  const gt = (a: number, b: number) => a > b, lt = (a: number, b: number) => a < b;
  const other = (top: Top2, id: string) => (top.id1 === id ? top.v2 : top.v1);
  for (const list of byAccount.values()) {
    if (list.length < 2) continue;
    const normal = list.filter((r) => r.startedAt < r.endedAt), degen = list.filter((r) => r.startedAt >= r.endedAt);
    if (normal.length >= 2) {
      normal.sort((a, b) => a.startedAt - b.startedAt);
      const top: Top2 = { v1: -Infinity, v2: -Infinity }, bot: Top2 = { v1: Infinity, v2: Infinity };
      for (const r of normal) { if (other(top, r.taskId) > r.startedAt) r.concurrent = true; track(top, r.taskId, r.endedAt, gt); }
      for (let i = normal.length - 1; i >= 0; i--) { const r = normal[i]; if (other(bot, r.taskId) < r.endedAt) r.concurrent = true; track(bot, r.taskId, r.startedAt, lt); }
    }
    if (degen.length && normal.length) {
      if (normal.length < 2) normal.sort((a, b) => a.startedAt - b.startedAt);
      const topNorm: Top2 = { v1: -Infinity, v2: -Infinity }, topDegen: Top2 = { v1: -Infinity, v2: -Infinity };
      let k = 0, p = 0;
      for (const d of [...degen].sort((a, b) => a.endedAt - b.endedAt)) {
        while (k < normal.length && normal[k].startedAt < d.endedAt) track(topNorm, normal[k].taskId, normal[k++].endedAt, gt);
        if (other(topNorm, d.taskId) > d.startedAt) d.concurrent = true;
      }
      const degenByStart = [...degen].sort((a, b) => a.startedAt - b.startedAt);
      for (const o of [...normal].sort((a, b) => a.endedAt - b.endedAt)) {
        while (p < degenByStart.length && degenByStart[p].startedAt < o.endedAt) track(topDegen, degenByStart[p].taskId, degenByStart[p++].endedAt, gt);
        if (other(topDegen, o.taskId) > o.startedAt) o.concurrent = true;
      }
    }
  }
  const addRunToWindows = (map: Map<string, DailyWindowTotal>, run: IndexedRun): boolean => {
    const starts = readings(run.start), ends = readings(run.end), names = new Set([...starts, ...ends].map((r) => r.name));
    if (!names.size) return true;
    let anyUnknown = false;
    for (const name of names) {
      let cur = map.get(name);
      if (!cur) { cur = { name, resetCount: 0, unknownCount: 0, measuredRuns: 0 }; map.set(name, cur); }
      const s = starts.find((r) => r.name === name), e = ends.find((r) => r.name === name), endAt = run.end?.at ?? run.endedAt;
      if (!s || !e) { cur.unknownCount++; anyUnknown = true; }
      else if ((s.resets !== undefined && s.resets * 1000 <= endAt) || e.pct < s.pct) cur.resetCount++;
      else { cur.points = Math.round(((cur.points ?? 0) + (e.pct - s.pct)) * 10) / 10; cur.measuredRuns++; }
    }
    return anyUnknown;
  };
  type TaskBucket = { id: string; title: string; windows: Map<string, DailyWindowTotal>; runs: number; concurrent: boolean; crossedMidnight: boolean; unknownRuns: number };
  type AccBucket = { account: string; provider: string; windows: Map<string, DailyWindowTotal>; tasks: Map<string, TaskBucket>; concurrent: boolean; crossedMidnight: boolean; unknownRuns: number };
  const dayMap = new Map<string, Map<string, AccBucket>>();
  for (const r of indexed) {
    const accMap = dayMap.get(r.day) ?? new Map<string, AccBucket>();
    if (!dayMap.has(r.day)) dayMap.set(r.day, accMap);
    const acc = accMap.get(r.account) ?? { account: r.account, provider: r.provider, windows: new Map(), tasks: new Map(), concurrent: false, crossedMidnight: false, unknownRuns: 0 };
    if (!accMap.has(r.account)) accMap.set(r.account, acc);
    const taskEntry = acc.tasks.get(r.taskId) ?? { id: r.taskId, title: r.taskTitle, windows: new Map(), runs: 0, concurrent: false, crossedMidnight: false, unknownRuns: 0 };
    if (!acc.tasks.has(r.taskId)) acc.tasks.set(r.taskId, taskEntry);
    taskEntry.runs++;
    if (r.concurrent) { acc.concurrent = true; taskEntry.concurrent = true; }
    if (r.crossedMidnight) { acc.crossedMidnight = true; taskEntry.crossedMidnight = true; }
    if (addRunToWindows(acc.windows, r)) acc.unknownRuns++;
    if (addRunToWindows(taskEntry.windows, r)) taskEntry.unknownRuns++;
  }
  const days: DailyUsageDay[] = [...dayMap.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, maxDays).map(([day, accMap]) => ({
    day,
    accounts: [...accMap.values()].sort((a, b) => a.account.localeCompare(b.account)).map((acc) => ({
      account: acc.account, provider: acc.provider, windows: [...acc.windows.values()], concurrent: acc.concurrent, crossedMidnight: acc.crossedMidnight, unknownRuns: acc.unknownRuns,
      tasks: [...acc.tasks.values()].sort((a, b) => ((b.windows.get("5-hour")?.points ?? b.windows.get("weekly")?.points ?? -1) - (a.windows.get("5-hour")?.points ?? a.windows.get("weekly")?.points ?? -1)) || a.title.localeCompare(b.title))
        .map((t) => ({ id: t.id, title: t.title, windows: [...t.windows.values()], runs: t.runs, concurrent: t.concurrent, crossedMidnight: t.crossedMidnight, unknownRuns: t.unknownRuns })),
    })),
  }));
  return { days, note: "Account-level percentage points moved while each task ran. Concurrent sessions on the same account share the same window." };
}

export interface AccountUsageSnapshot { account: string; usage?: Usage; weeklyQuota?: { percentUsed: number; resetsAt?: string; readAt: string } }
export interface ResetHeadroomAdvice { account: string; nextResetAt?: number; resetWindow?: string; maxPct?: number; maxWindow?: string; stale: boolean; headroomHint?: string }

export function resetHeadroomAdvice(snapshot: AccountUsageSnapshot, now = Date.now()): ResetHeadroomAdvice {
  const staleThreshold = 15 * 60_000, list: { name: string; pct?: number; resetsAt?: number }[] = [];
  let stale = true;
  if (snapshot.usage) {
    stale = !Number.isFinite(snapshot.usage.at) || now - snapshot.usage.at >= staleThreshold;
    const addResets = (name: string, pct: number | undefined, resets: number | undefined) => {
      const resetsAt = typeof resets === "number" && Number.isFinite(resets) && resets > 0 ? resets * 1000 : undefined;
      if (!resetsAt || resetsAt > now) list.push({ name, pct, resetsAt });
    };
    for (const r of readings(snapshot.usage)) addResets(r.name, r.pct, r.resets);
    for (const s of snapshot.usage.scoped ?? []) addResets(`${s.name} weekly`, s.pct, s.resets);
  } else if (snapshot.weeklyQuota) {
    const readMs = Date.parse(snapshot.weeklyQuota.readAt), resetsAt = snapshot.weeklyQuota.resetsAt ? Date.parse(snapshot.weeklyQuota.resetsAt) : NaN;
    stale = !Number.isFinite(readMs) || now - readMs >= staleThreshold;
    if (!Number.isFinite(resetsAt) || resetsAt > now) list.push({ name: "weekly", pct: snapshot.weeklyQuota.percentUsed, resetsAt: Number.isFinite(resetsAt) ? resetsAt : undefined });
  }
  let maxWindow: { name: string; pct: number; resetsAt?: number } | undefined, nextReset: { name: string; resetsAt: number } | undefined;
  for (const w of list) {
    if (typeof w.pct === "number" && (!maxWindow || w.pct > maxWindow.pct)) maxWindow = { name: w.name, pct: w.pct, resetsAt: w.resetsAt };
    if (w.resetsAt && w.resetsAt > now && (!nextReset || w.resetsAt < nextReset.resetsAt)) nextReset = { name: w.name, resetsAt: w.resetsAt };
  }
  const chosenReset = maxWindow?.resetsAt && maxWindow.resetsAt > now ? { name: maxWindow.name, resetsAt: maxWindow.resetsAt } : nextReset;
  const pct = maxWindow ? Math.round(maxWindow.pct) : undefined, rem = pct !== undefined ? Math.max(0, 100 - pct) : 0;
  const headroomHint = !maxWindow ? "Usage unknown" : pct! >= 80 ? `${maxWindow.name} at ${pct}% (${rem}% left)${stale ? " · stale reading" : ""}`
    : stale ? `${maxWindow.name} last reported ${pct}% (stale reading)` : `${maxWindow.name} at ${pct}% (${rem}% left)`;
  return { account: snapshot.account, nextResetAt: chosenReset?.resetsAt, resetWindow: chosenReset?.name, maxPct: pct, maxWindow: maxWindow?.name, stale, headroomHint };
}

export interface BurnEta { window: string; exhaustsAt: number; pctPerHour: number }
const DEFAULT_BURN_MIN_PCT = 20, DEFAULT_BURN_MIN_SPAN_MS = 5 * 60_000, DEFAULT_BURN_MIN_DELTA_PCT = 1, MIN_BURN_PCT_PER_HOUR = 0.5;

export function burnRateEta(history: readonly Usage[], windowName: string, now = Date.now(), opts?: { lookbackMs?: number; minPct?: number; minSpanMs?: number; minDeltaPct?: number }): BurnEta | undefined {
  const lookbackMs = opts?.lookbackMs ?? (/5-hour|^\d+-hour/i.test(windowName) ? 2 * 3_600_000 : 12 * 3_600_000);
  const minPct = opts?.minPct ?? DEFAULT_BURN_MIN_PCT, minSpanMs = opts?.minSpanMs ?? DEFAULT_BURN_MIN_SPAN_MS, minDeltaPct = opts?.minDeltaPct ?? DEFAULT_BURN_MIN_DELTA_PCT;
  const points: { at: number; pct: number; resets?: number }[] = [];
  for (const u of history) {
    if (typeof u?.at !== "number" || !Number.isFinite(u.at) || u.at > now + 60_000 || u.at < now - lookbackMs) continue;
    const match = readings(u).find((r) => r.name === windowName);
    if (match && Number.isFinite(match.pct)) points.push({ at: u.at, pct: match.pct, resets: match.resets });
  }
  if (points.length < 2) return undefined;
  points.sort((a, b) => a.at - b.at);
  const last = points[points.length - 1];
  if (last.pct < minPct || last.pct >= 100 || typeof last.resets !== "number" || !Number.isFinite(last.resets) || last.resets * 1000 <= now) return undefined;
  const cycle: typeof points = [last];
  for (let i = points.length - 2; i >= 0; i--) {
    const p = points[i], next = cycle[cycle.length - 1];
    if ((typeof p.resets === "number" && Math.abs(p.resets - last.resets) > 120) || p.pct > next.pct + 10) break;
    cycle.push(p);
  }
  cycle.reverse();
  const first = cycle[0];
  if (cycle.length < 2 || last.at - first.at < minSpanMs || last.pct - first.pct < minDeltaPct) return undefined;
  let sumX = 0, sumY = 0, sxx = 0, sxy = 0;
  for (const p of cycle) { sumX += p.at - first.at; sumY += p.pct; }
  const meanX = sumX / cycle.length, meanY = sumY / cycle.length;
  for (const p of cycle) { const dx = (p.at - first.at) - meanX; sxx += dx * dx; sxy += dx * (p.pct - meanY); }
  const slope = sxx > 0 ? sxy / sxx : 0, pctPerHour = slope * 3_600_000;
  if (!Number.isFinite(slope) || slope <= 0 || pctPerHour < MIN_BURN_PCT_PER_HOUR) return undefined;
  const exhaustsAt = Math.round(last.at + (100 - last.pct) / slope);
  return Number.isFinite(exhaustsAt) && exhaustsAt > now && exhaustsAt < last.resets * 1000 ? { window: windowName, exhaustsAt, pctPerHour: Math.round(pctPerHour * 10) / 10 } : undefined;
}

export function accountBurnEtas(history: readonly Usage[], current?: Usage, now = Date.now()): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of readings(current ?? history[history.length - 1])) { const eta = burnRateEta(history, r.name, now); if (eta) out[r.name] = eta.exhaustsAt; }
  return out;
}
