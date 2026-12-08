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
export interface UsageRun {
  startedAt: number;
  /** The account's reading when the run started, with windows that had already reset taken as 0. */
  start?: Usage;
  endedAt?: number;
  end?: Usage;
}

/** One window of a reading, by name ("5-hour", "weekly", "{n}-hour", "{n}-day"). */
export interface Reading { name: string; pct: number; resets?: number }

/** Measured movement across finished runs. Points are a subtotal when any run crossed a reset or lacked either endpoint. */
export interface WindowCost { name: string; points?: number; reset?: boolean; incomplete?: boolean }
export interface TaskCost { windows: WindowCost[]; runs: number; open: boolean }

const KEEP_LINES = 2000;
const COMPACT_BYTES = 1 << 20;
const COMPACT_TARGET_BYTES = 512 * 1024;
const REPEAT_AFTER = 15 * 60_000;
const historyFile = (key: string, dir: string) => path.join(dir, `${key}.history.jsonl`);

const shortUsageGroup = (group: string) => group.trim().replace(/\s+models$/i, "").replace(/\s+and\s+/i, "/");

/** A reading's windows by name, in the order the board shows them. */
export function readings(u: Usage | undefined): Reading[] {
  if (!u) return [];
  if (u.windows) return u.windows.filter((w) => typeof w.pct === "number").map((w) => ({
    name: w.group ? `${shortUsageGroup(w.group)} ${windowName(w.minutes)}` : windowName(w.minutes),
    pct: w.pct!,
    resets: w.resets,
  }));
  const out: Reading[] = [];
  if (typeof u.fiveHour === "number") out.push({ name: "5-hour", pct: u.fiveHour, resets: u.fiveHourResets });
  if (typeof u.week === "number") out.push({ name: "weekly", pct: u.week, resets: u.weekResets });
  return out;
}

function sameReading(a: Usage, b: Usage): boolean {
  const ra = readings(a), rb = readings(b);
  if (ra.length !== rb.length) return false;
  for (let i = 0; i < ra.length; i++) {
    if (ra[i].name !== rb[i].name || ra[i].pct !== rb[i].pct || ra[i].resets !== rb[i].resets) return false;
  }
  return true;
}

/** The file's last whole reading, read from its tail only: several extension processes append to one history, so no process can cache it. */
function lastInFile(file: string): Usage | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size, tail = Buffer.alloc(Math.min(size, 8192));
    const count = fs.readSync(fd, tail, 0, tail.length, size - tail.length);
    for (const line of tail.subarray(0, count).toString("utf8").split("\n").reverse()) {
      try { const u = JSON.parse(line); if (u && Number.isFinite(u.at)) return u; } catch { /* a torn or cut-off line */ }
    }
  } catch { /* no history yet */ } finally { if (fd !== undefined) fs.closeSync(fd); }
  return undefined;
}

/** Keeps a reading in the account's history when it is new: different windows, or the same ones 15 minutes later. */
export function recordUsage(key: string, usage: Usage | undefined, dir = USAGE_DIR) {
  if (!usage) return;
  const file = historyFile(key, dir);
  // shortcut: two processes reading the tail at the same instant can both append; a lock file if that is ever seen.
  const last = lastInFile(file);
  if (last && (usage.at <= last.at || (sameReading(last, usage) && usage.at - last.at < REPEAT_AFTER))) return;
  if (!last) fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(file, JSON.stringify(usage) + "\n");
  try {
    if (fs.statSync(file).size > COMPACT_BYTES) { // bounded: the newest lines are the useful ones
      const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
      const kept = lines.slice(-KEEP_LINES);
      const lens = new Array<number>(kept.length);
      let totalBytes = 0;
      for (let i = 0; i < kept.length; i++) {
        const n = Buffer.byteLength(kept[i], "utf8") + 1;
        lens[i] = n;
        totalBytes += n;
      }
      let start = 0;
      if (totalBytes >= COMPACT_BYTES - 8 * 1024) {
        while (start < kept.length - 1 && totalBytes > COMPACT_TARGET_BYTES) {
          totalBytes -= lens[start];
          start++;
        }
      }
      writeFileAtomic(file, (start ? kept.slice(start) : kept).join("\n") + "\n");
    }
  } catch { /* the next append tries again */ }
}

const HISTORY_CACHE_LIMIT = 64;
const historyCache = new Map<string, { identity: string; offset: number; size: number; mtime: number; anchor: Buffer; entries: Usage[]; sorted: Usage[] }>();

/** The account's kept readings, oldest first. Bad lines are skipped. Cached by file identity, size and mtime with incremental tail reads. */
export function readHistory(key: string, dir = USAGE_DIR): Usage[] {
  const file = historyFile(key, dir);
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch { historyCache.delete(file); return []; }
  const identity = `${st.dev}:${st.ino}`;
  const hit = lruGet(historyCache, file);
  if (hit && hit.identity === identity && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.sorted.slice();
  let fd: number;
  try { fd = fs.openSync(file, "r"); } catch { historyCache.delete(file); return []; }
  try {
    let from = hit && hit.identity === identity && st.size >= hit.offset ? hit : undefined;
    if (from?.anchor.length) {
      const now = Buffer.allocUnsafe(from.anchor.length);
      if (fs.readSync(fd, now, 0, now.length, from.offset - now.length) !== now.length || !now.equals(from.anchor)) from = undefined;
    }
    const entries = from ? from.entries.slice() : [];
    const offset = from ? from.offset : 0;
    const toRead = st.size - offset;
    let nextOffset = offset;
    if (toRead > 0) {
      const buf = Buffer.allocUnsafe(toRead);
      const count = fs.readSync(fd, buf, 0, toRead, offset);
      const slice = buf.subarray(0, count);
      const end = slice.lastIndexOf(0x0a) + 1;
      const parseLines = (chunk: string) => {
        for (const line of chunk.split("\n")) {
          if (!line.trim()) continue;
          try {
            const u = JSON.parse(line);
            if (u && Number.isFinite(u.at) && u.at > 0) entries.push(u);
          } catch { /* a torn line */ }
        }
      };
      if (end > 0) { parseLines(slice.subarray(0, end).toString("utf8")); nextOffset = offset + end; }
      const sorted = entries.slice().sort((a, b) => a.at - b.at);
      let view = sorted;
      if (end < slice.length) {
        const extra = entries.slice();
        for (const line of slice.subarray(end).toString("utf8").split("\n")) {
          if (!line.trim()) continue;
          try { const u = JSON.parse(line); if (u && Number.isFinite(u.at) && u.at > 0) extra.push(u); } catch { /* partial line */ }
        }
        view = extra.sort((a, b) => a.at - b.at);
      }
      const anchorLen = Math.min(64, nextOffset);
      const anchorBuf = Buffer.allocUnsafe(anchorLen);
      const anchorCount = anchorLen ? fs.readSync(fd, anchorBuf, 0, anchorLen, nextOffset - anchorLen) : 0;
      const anchor = anchorCount === anchorLen ? anchorBuf : anchorBuf.subarray(0, anchorCount);
      lruSet(historyCache, file, { identity, offset: nextOffset, size: st.size, mtime: st.mtimeMs, anchor, entries, sorted: view }, HISTORY_CACHE_LIMIT);
      return view.slice();
    }
    const sorted = entries.slice().sort((a, b) => a.at - b.at);
    lruSet(historyCache, file, { identity, offset: nextOffset, size: st.size, mtime: st.mtimeMs, anchor: from?.anchor ?? Buffer.alloc(0), entries, sorted }, HISTORY_CACHE_LIMIT);
    return sorted.slice();
  } catch {
    historyCache.delete(file);
    return [];
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * The reading to take as a run's start: the latest one, except that a window whose reset time had passed by `at` is taken as
 * 0% with no reset time, since the account's usage of it had restarted (any use since is unrecorded, so 0 is the best known value).
 */
export function startReading(latest: Usage | undefined, at: number): Usage | undefined {
  if (!latest) return undefined;
  // Older cache files can contain a reset timestamp for a window whose percentage was missing.
  const measuredAndExpired = (pct?: number, resets?: number) => Number.isFinite(pct) && typeof resets === "number" && resets * 1000 <= at;
  if (latest.windows) return {
    ...latest,
    windows: latest.windows.map((w) => {
      if (!measuredAndExpired(w.pct, w.resets)) return w;
      const { resets: _resets, ...rest } = w;
      return { ...rest, pct: 0 };
    }),
  };
  const next: Usage = { ...latest };
  if (measuredAndExpired(latest.fiveHour, latest.fiveHourResets)) {
    next.fiveHour = 0;
    delete next.fiveHourResets;
  }
  if (measuredAndExpired(latest.week, latest.weekResets)) {
    next.week = 0;
    delete next.weekResets;
  }
  return next;
}

/** Percentage points each window moved over the task's runs. */
export function taskCost(runs: UsageRun[] | undefined): TaskCost | undefined {
  if (!runs?.length) return undefined;
  const finished = runs.filter(run => run.endedAt).map(run => ({
    starts: readings(run.start), ends: readings(run.end), endAt: run.end?.at,
  }));
  const names = new Set(finished.flatMap(run => [...run.ends, ...run.starts].map(r => r.name)));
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
export interface UsageRollupTask {
  id: string;
  title: string;
  account?: string;
  provider?: string;
  usageRuns?: UsageRun[];
}

export interface DailyWindowTotal {
  name: string;
  points?: number;
  resetCount: number;
  unknownCount: number;
  measuredRuns: number;
}

export interface DailyTaskUsage {
  id: string;
  title: string;
  windows: DailyWindowTotal[];
  runs: number;
  concurrent: boolean;
  crossedMidnight: boolean;
  unknownRuns: number;
}

export interface DailyAccountUsage {
  account: string;
  provider: string;
  windows: DailyWindowTotal[];
  tasks: DailyTaskUsage[];
  concurrent: boolean;
  crossedMidnight: boolean;
  unknownRuns: number;
}

export interface DailyUsageDay {
  day: string;
  accounts: DailyAccountUsage[];
}

export interface DailyUsageRollup {
  days: DailyUsageDay[];
  note: string;
}

/** Formats a timestamp as YYYY-MM-DD in the supplied UTC offset (seconds) or local time. */
export function localDayKey(ms: number, offsetSeconds?: number): string {
  const hasOffset = typeof offsetSeconds === "number" && Number.isFinite(offsetSeconds);
  const d = hasOffset
    ? new Date(ms + offsetSeconds * 1000)
    : new Date(ms);
  const y = hasOffset ? d.getUTCFullYear() : d.getFullYear();
  const m = (hasOffset ? d.getUTCMonth() : d.getMonth()) + 1;
  const day = hasOffset ? d.getUTCDate() : d.getDate();
  return `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

interface IndexedRun {
  taskId: string;
  taskTitle: string;
  account: string;
  provider: string;
  startedAt: number;
  endedAt: number;
  start?: Usage;
  end?: Usage;
  day: string;
  crossedMidnight: boolean;
  concurrent: boolean;
}

/**
 * FR-19: Aggregates existing percentage-point readings by calendar day and account, with task drill-down.
 * Keeps concurrent-session overlap, midnight-spanning runs, reset crossings, and unknown measurements explicit.
 */
export function dailyUsageRollup(
  tasks: UsageRollupTask[],
  options: { maxDays?: number; offsetSeconds?: number } = {},
): DailyUsageRollup {
  const maxDays = Math.max(1, options.maxDays ?? 14);
  const indexed: IndexedRun[] = [];

  for (const t of tasks) {
    if (!t.usageRuns?.length) continue;
    const account = t.account || "~/.claude";
    const provider = t.provider || "claude";
    for (const run of t.usageRuns) {
      if (!run || !Number.isFinite(run.startedAt)) continue;
      const endedAt = run.endedAt;
      if (!endedAt || !Number.isFinite(endedAt)) continue;
      const startDay = localDayKey(run.startedAt, options.offsetSeconds);
      const endDay = localDayKey(endedAt, options.offsetSeconds);
      indexed.push({
        taskId: t.id,
        taskTitle: t.title || t.id,
        account,
        provider,
        startedAt: run.startedAt,
        endedAt,
        start: run.start,
        end: run.end,
        day: endDay,
        crossedMidnight: startDay !== endDay,
        concurrent: false,
      });
    }
  }

  // Flag runs that overlapped another task's run on the same account so shared-window attribution stays explicit.
  // O(R log R) sweep-line per account: tracks top-2 distinct-taskId endpoints so all overlapping runs are marked without O(R^2) scans.
  const byAccount = new Map<string, IndexedRun[]>();
  for (const r of indexed) {
    let list = byAccount.get(r.account);
    if (!list) { list = []; byAccount.set(r.account, list); }
    list.push(r);
  }
  const trackMax = (
    top: { id1?: string; v1: number; id2?: string; v2: number },
    taskId: string,
    val: number,
  ) => {
    if (top.id1 === taskId) {
      if (val > top.v1) top.v1 = val;
    } else if (val > top.v1) {
      top.id2 = top.id1; top.v2 = top.v1;
      top.id1 = taskId; top.v1 = val;
    } else if (top.id2 === taskId) {
      if (val > top.v2) top.v2 = val;
    } else if (val > top.v2) {
      top.id2 = taskId; top.v2 = val;
    }
  };
  const trackMin = (
    bot: { id1?: string; v1: number; id2?: string; v2: number },
    taskId: string,
    val: number,
  ) => {
    if (bot.id1 === taskId) {
      if (val < bot.v1) bot.v1 = val;
    } else if (val < bot.v1) {
      bot.id2 = bot.id1; bot.v2 = bot.v1;
      bot.id1 = taskId; bot.v1 = val;
    } else if (bot.id2 === taskId) {
      if (val < bot.v2) bot.v2 = val;
    } else if (val < bot.v2) {
      bot.id2 = taskId; bot.v2 = val;
    }
  };
  for (const list of byAccount.values()) {
    if (list.length < 2) continue;
    const normal: IndexedRun[] = [];
    const degen: IndexedRun[] = [];
    for (const r of list) {
      if (r.startedAt < r.endedAt) normal.push(r);
      else degen.push(r);
    }
    if (normal.length >= 2) {
      normal.sort((a, b) => a.startedAt - b.startedAt);
      const top = { id1: undefined as string | undefined, v1: -Infinity, id2: undefined as string | undefined, v2: -Infinity };
      for (const r of normal) {
        const otherMaxEnd = top.id1 === r.taskId ? top.v2 : top.v1;
        if (otherMaxEnd > r.startedAt) r.concurrent = true;
        trackMax(top, r.taskId, r.endedAt);
      }
      const bot = { id1: undefined as string | undefined, v1: Infinity, id2: undefined as string | undefined, v2: Infinity };
      for (let i = normal.length - 1; i >= 0; i--) {
        const r = normal[i];
        const otherMinStart = bot.id1 === r.taskId ? bot.v2 : bot.v1;
        if (otherMinStart < r.endedAt) r.concurrent = true;
        trackMin(bot, r.taskId, r.startedAt);
      }
    } else if (normal.length === 1) {
      // single normal run cannot overlap another normal run, only possibly a degenerate run below
    }
    if (degen.length && normal.length) {
      if (normal.length < 2) normal.sort((a, b) => a.startedAt - b.startedAt);
      // A degenerate run (endedAt <= startedAt) overlaps a normal run o iff o.startedAt < d.endedAt && d.startedAt < o.endedAt.
      const degenByEnd = [...degen].sort((a, b) => a.endedAt - b.endedAt);
      const topNorm = { id1: undefined as string | undefined, v1: -Infinity, id2: undefined as string | undefined, v2: -Infinity };
      let k = 0;
      for (const d of degenByEnd) {
        while (k < normal.length && normal[k].startedAt < d.endedAt) {
          trackMax(topNorm, normal[k].taskId, normal[k].endedAt);
          k++;
        }
        const otherMaxEnd = topNorm.id1 === d.taskId ? topNorm.v2 : topNorm.v1;
        if (otherMaxEnd > d.startedAt) d.concurrent = true;
      }
      const degenByStart = [...degen].sort((a, b) => a.startedAt - b.startedAt);
      const normalByEnd = [...normal].sort((a, b) => a.endedAt - b.endedAt);
      const topDegen = { id1: undefined as string | undefined, v1: -Infinity, id2: undefined as string | undefined, v2: -Infinity };
      let p = 0;
      for (const o of normalByEnd) {
        while (p < degenByStart.length && degenByStart[p].startedAt < o.endedAt) {
          trackMax(topDegen, degenByStart[p].taskId, degenByStart[p].endedAt);
          p++;
        }
        const otherMaxEnd = topDegen.id1 === o.taskId ? topDegen.v2 : topDegen.v1;
        if (otherMaxEnd > o.startedAt) o.concurrent = true;
      }
    }
  }

  const addRunToWindows = (map: Map<string, DailyWindowTotal>, run: IndexedRun): boolean => {
    const starts = readings(run.start);
    const ends = readings(run.end);
    const names = new Set([...starts, ...ends].map((r) => r.name));
    if (!names.size) return true; // completely unknown run
    let anyUnknown = false;
    for (const name of names) {
      let cur = map.get(name);
      if (!cur) {
        cur = { name, resetCount: 0, unknownCount: 0, measuredRuns: 0 };
        map.set(name, cur);
      }
      const s = starts.find((r) => r.name === name);
      const e = ends.find((r) => r.name === name);
      if (!s || !e) {
        cur.unknownCount++;
        anyUnknown = true;
        continue;
      }
      const endAt = run.end?.at ?? run.endedAt;
      if ((s.resets !== undefined && s.resets * 1000 <= endAt) || e.pct < s.pct) {
        cur.resetCount++;
        continue;
      }
      cur.points = Math.round(((cur.points ?? 0) + (e.pct - s.pct)) * 10) / 10;
      cur.measuredRuns++;
    }
    return anyUnknown;
  };

  const dayMap = new Map<string, Map<string, {
    account: string;
    provider: string;
    windows: Map<string, DailyWindowTotal>;
    tasks: Map<string, { id: string; title: string; windows: Map<string, DailyWindowTotal>; runs: number; concurrent: boolean; crossedMidnight: boolean; unknownRuns: number }>;
    concurrent: boolean;
    crossedMidnight: boolean;
    unknownRuns: number;
  }>>();

  for (const r of indexed) {
    let accMap = dayMap.get(r.day);
    if (!accMap) { accMap = new Map(); dayMap.set(r.day, accMap); }
    let acc = accMap.get(r.account);
    if (!acc) {
      acc = { account: r.account, provider: r.provider, windows: new Map(), tasks: new Map(), concurrent: false, crossedMidnight: false, unknownRuns: 0 };
      accMap.set(r.account, acc);
    }
    let taskEntry = acc.tasks.get(r.taskId);
    if (!taskEntry) {
      taskEntry = { id: r.taskId, title: r.taskTitle, windows: new Map(), runs: 0, concurrent: false, crossedMidnight: false, unknownRuns: 0 };
      acc.tasks.set(r.taskId, taskEntry);
    }
    taskEntry.runs++;
    if (r.concurrent) { acc.concurrent = true; taskEntry.concurrent = true; }
    if (r.crossedMidnight) { acc.crossedMidnight = true; taskEntry.crossedMidnight = true; }
    const accUnknown = addRunToWindows(acc.windows, r);
    const taskUnknown = addRunToWindows(taskEntry.windows, r);
    if (accUnknown) acc.unknownRuns++;
    if (taskUnknown) taskEntry.unknownRuns++;
  }

  const days: DailyUsageDay[] = [...dayMap.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, maxDays)
    .map(([day, accMap]) => ({
      day,
      accounts: [...accMap.values()]
        .sort((a, b) => a.account.localeCompare(b.account))
        .map((acc) => ({
          account: acc.account,
          provider: acc.provider,
          windows: [...acc.windows.values()],
          concurrent: acc.concurrent,
          crossedMidnight: acc.crossedMidnight,
          unknownRuns: acc.unknownRuns,
          tasks: [...acc.tasks.values()]
            .sort((a, b) => {
              const ap = a.windows.get("5-hour")?.points ?? a.windows.get("weekly")?.points ?? -1;
              const bp = b.windows.get("5-hour")?.points ?? b.windows.get("weekly")?.points ?? -1;
              return bp - ap || a.title.localeCompare(b.title);
            })
            .map((t) => ({
              id: t.id,
              title: t.title,
              windows: [...t.windows.values()],
              runs: t.runs,
              concurrent: t.concurrent,
              crossedMidnight: t.crossedMidnight,
              unknownRuns: t.unknownRuns,
            })),
        })),
    }));

  return {
    days,
    note: "Account-level percentage points moved while each task ran. Concurrent sessions on the same account share the same window.",
  };
}

export interface AccountUsageSnapshot {
  account: string;
  usage?: Usage;
  weeklyQuota?: { percentUsed: number; resetsAt?: string; readAt: string };
}

export interface ResetHeadroomAdvice {
  account: string;
  nextResetAt?: number;
  resetWindow?: string;
  maxPct?: number;
  maxWindow?: string;
  stale: boolean;
  headroomHint?: string;
}

/**
 * FR-20: Computes a non-blocking headroom hint and the next known reset timestamp for an account.
 * Never blocks Start or invents reset times when readings are missing.
 */
export function resetHeadroomAdvice(snapshot: AccountUsageSnapshot, now = Date.now()): ResetHeadroomAdvice {
  const staleThreshold = 15 * 60_000;
  const list: Array<{ name: string; pct?: number; resetsAt?: number }> = [];
  let stale = true;

  if (snapshot.usage) {
    stale = !Number.isFinite(snapshot.usage.at) || now - snapshot.usage.at >= staleThreshold;
    for (const r of readings(snapshot.usage)) {
      const resetsAt = typeof r.resets === "number" && Number.isFinite(r.resets) && r.resets > 0 ? r.resets * 1000 : undefined;
      if (resetsAt && resetsAt <= now) continue; // expired reading; await fresh one
      list.push({ name: r.name, pct: r.pct, resetsAt });
    }
    for (const s of snapshot.usage.scoped ?? []) {
      const resetsAt = typeof s.resets === "number" && Number.isFinite(s.resets) && s.resets > 0 ? s.resets * 1000 : undefined;
      if (resetsAt && resetsAt <= now) continue;
      list.push({ name: `${s.name} weekly`, pct: s.pct, resetsAt });
    }
  } else if (snapshot.weeklyQuota) {
    const readMs = Date.parse(snapshot.weeklyQuota.readAt);
    stale = !Number.isFinite(readMs) || now - readMs >= staleThreshold;
    const resetsAt = snapshot.weeklyQuota.resetsAt ? Date.parse(snapshot.weeklyQuota.resetsAt) : NaN;
    if (!Number.isFinite(resetsAt) || resetsAt > now) {
      list.push({ name: "weekly", pct: snapshot.weeklyQuota.percentUsed, resetsAt: Number.isFinite(resetsAt) ? resetsAt : undefined });
    }
  }

  let maxWindow: { name: string; pct: number; resetsAt?: number } | undefined;
  let nextReset: { name: string; resetsAt: number } | undefined;
  for (const w of list) {
    if (typeof w.pct === "number" && (!maxWindow || w.pct > maxWindow.pct)) {
      maxWindow = { name: w.name, pct: w.pct, resetsAt: w.resetsAt };
    }
    if (w.resetsAt && w.resetsAt > now && (!nextReset || w.resetsAt < nextReset.resetsAt)) {
      nextReset = { name: w.name, resetsAt: w.resetsAt };
    }
  }

  const chosenReset = maxWindow?.resetsAt && maxWindow.resetsAt > now
    ? { name: maxWindow.name, resetsAt: maxWindow.resetsAt }
    : nextReset;

  let headroomHint: string | undefined;
  if (maxWindow) {
    const pct = Math.round(maxWindow.pct);
    const rem = Math.max(0, 100 - pct);
    if (pct >= 80) {
      headroomHint = `${maxWindow.name} at ${pct}% (${rem}% left)${stale ? " · stale reading" : ""}`;
    } else if (stale) {
      headroomHint = `${maxWindow.name} last reported ${pct}% (stale reading)`;
    } else {
      headroomHint = `${maxWindow.name} at ${pct}% (${rem}% left)`;
    }
  } else {
    headroomHint = "Usage unknown";
  }

  return {
    account: snapshot.account,
    nextResetAt: chosenReset?.resetsAt,
    resetWindow: chosenReset?.name,
    maxPct: maxWindow ? Math.round(maxWindow.pct) : undefined,
    maxWindow: maxWindow?.name,
    stale,
    headroomHint,
  };
}
