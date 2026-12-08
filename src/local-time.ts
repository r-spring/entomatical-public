import type * as cpTypes from "child_process";
import { lruSet } from "./sessions";

type Offset = [fromMs: number, secondsEast: number | null];
type HostClock = { hostTimezone?: string; hostTimeOffsets?: Offset[] };

let _cp: typeof cpTypes | undefined;
const getCp = () => (_cp ??= require("child_process") as typeof cpTypes);

let _program: typeof import("./program") | undefined;
const getProgram = () => (_program ??= require("./program") as typeof import("./program"));

let _formatHostDate: ((at: number, clock: HostClock, method: "toLocaleTimeString", options: Intl.DateTimeFormatOptions) => string) | undefined;
const getFormatHostDate = () => (_formatHostDate ??= (require("../media/usage.js") as {
  formatHostDate(at: number, clock: HostClock, method: "toLocaleTimeString", options: Intl.DateTimeFormatOptions): string;
}).formatHostDate);

const TWO_DIGIT: readonly string[] = Array.from({ length: 60 }, (_, i) => (i < 10 ? `0${i}` : String(i)));
const HHMMSS_RE = /^(\d\d):(\d\d):(\d\d)$/;
const DEFAULT_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
};

const FORMATTER_CACHE_LIMIT = 64;
const FORMATTED_CACHE_LIMIT = 4096;
const BUCKET_CACHE_LIMIT = 512;
const BUCKET_MS = 900_000; // 15-minute buckets cover all IANA DST and fractional-hour transitions

const formatterCache = new Map<string, Intl.DateTimeFormat | null>();
const formattedCache = new Map<string, string>();
const bucketOffsetCache = new Map<number, number | null>();
let bucketCacheTz: string | undefined;
let lastBucket = -1;
let lastBucketOff: number | null = null;
let cachedTzTrimmed: string | undefined;
let cachedTzSource: string | undefined;

function clearFormatCaches() {
  formattedCache.clear();
  bucketOffsetCache.clear();
  bucketCacheTz = undefined;
  lastBucket = -1;
  lastBucketOff = null;
  cachedTzSource = undefined;
  cachedTzTrimmed = undefined;
}

let asciiClockOk: boolean | undefined;
function canUseAsciiClock(): boolean {
  if (asciiClockOk !== undefined) return asciiClockOk;
  try {
    const fmt = new Intl.DateTimeFormat([], { ...DEFAULT_TIME_OPTIONS, timeZone: "UTC" });
    asciiClockOk = typeof fmt.format === "function"
      && fmt.format(Date.UTC(2026, 0, 1, 0, 5, 9)) === "00:05:09"
      && fmt.format(Date.UTC(2026, 0, 1, 13, 45, 59)) === "13:45:59";
  } catch {
    asciiClockOk = false;
  }
  return asciiClockOk;
}

function getFormatter(tz: string | undefined, optKey: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat | null {
  const key = `${tz ?? ""}|${optKey}`;
  const hit = formatterCache.get(key);
  if (hit !== undefined) return hit;
  let fmt: Intl.DateTimeFormat | null = null;
  try {
    const candidate = tz ? new Intl.DateTimeFormat([], { ...options, timeZone: tz }) : new Intl.DateTimeFormat([], options);
    if (typeof candidate?.format === "function") fmt = candidate;
  } catch {
    try {
      const fallback = new Intl.DateTimeFormat([], options);
      if (typeof fallback?.format === "function") fmt = fallback;
    } catch {
      try {
        const utc = new Intl.DateTimeFormat([], { ...options, timeZone: "UTC" });
        if (typeof utc?.format === "function") fmt = utc;
      } catch {
        fmt = null;
      }
    }
  }
  lruSet(formatterCache, key, fmt, FORMATTER_CACHE_LIMIT);
  return fmt;
}

function formatSecOfDay(totalSec: number): string {
  const daySec = ((totalSec % 86400) + 86400) % 86400;
  const h = (daySec / 3600) | 0;
  const rem = daySec - h * 3600;
  const m = (rem / 60) | 0;
  const s = rem - m * 60;
  return `${TWO_DIGIT[h]}:${TWO_DIGIT[m]}:${TWO_DIGIT[s]}`;
}

function parseFormattedDaySec(text: string): number {
  const m = HHMMSS_RE.exec(text);
  if (!m) return -1;
  const h = Number(m[1]), min = Number(m[2]), sec = Number(m[3]);
  if (h > 23 || min > 59 || sec > 59) return -1;
  return h * 3600 + min * 60 + sec;
}

function findOffset(offsets: Offset[] | undefined, ms: number): number | null | undefined {
  if (!offsets || !offsets.length) return undefined;
  for (let i = offsets.length - 1; i >= 0; i--) {
    if (offsets[i][0] <= ms) return offsets[i][1];
  }
  return undefined;
}

function isDefaultOptions(options?: Intl.DateTimeFormatOptions): boolean {
  if (!options) return true;
  for (const k in options) {
    const v = (options as Record<string, unknown>)[k];
    if (v === undefined) {
      if (k === "hour" || k === "minute" || k === "second" || k === "hour12") return false;
      continue;
    }
    if (k === "hour" || k === "minute" || k === "second") { if (v !== "2-digit") return false; continue; }
    if (k === "hour12") { if (v !== false) return false; continue; }
    return false;
  }
  return true;
}

function bucketOffsetModDay(tz: string | undefined, bucket: number): number | null {
  if (tz !== bucketCacheTz) {
    bucketOffsetCache.clear();
    bucketCacheTz = tz;
    lastBucket = -1;
    lastBucketOff = null;
  } else if (bucket === lastBucket) {
    return lastBucketOff;
  }
  const hit = bucketOffsetCache.get(bucket);
  if (hit !== undefined) {
    lastBucket = bucket;
    lastBucketOff = hit;
    return hit;
  }
  const fmt = getFormatter(tz, "default", DEFAULT_TIME_OPTIONS);
  if (!fmt) {
    lruSet(bucketOffsetCache, bucket, null, BUCKET_CACHE_LIMIT);
    lastBucket = bucket;
    lastBucketOff = null;
    return null;
  }
  const startMs = bucket * BUCKET_MS;
  const endMs = startMs + BUCKET_MS - 1000;
  const startLocal = parseFormattedDaySec(fmt.format(startMs));
  const endLocal = parseFormattedDaySec(fmt.format(endMs));
  if (startLocal < 0 || endLocal < 0) {
    lruSet(bucketOffsetCache, bucket, null, BUCKET_CACHE_LIMIT);
    lastBucket = bucket;
    lastBucketOff = null;
    return null;
  }
  const startUtc = (((Math.floor(startMs / 1000) % 86400) + 86400) % 86400);
  const endUtc = (((Math.floor(endMs / 1000) % 86400) + 86400) % 86400);
  const startOff = ((startLocal - startUtc) % 86400 + 86400) % 86400;
  const endOff = ((endLocal - endUtc) % 86400 + 86400) % 86400;
  const off = startOff === endOff ? startOff : null;
  lruSet(bucketOffsetCache, bucket, off, BUCKET_CACHE_LIMIT);
  lastBucket = bucket;
  lastBucketOff = off;
  return off;
}

/** Parse `zdump -i` output into transition offsets, including fractional-hour and historical seconds. */
function parseSystemOffsets(output: string): Offset[] | undefined {
  const rows = output.trim().split(/\r?\n/).slice(1); // TZ="..."
  const offsets: Offset[] = [];
  for (const row of rows) {
    const [date, time, offset] = row.split("\t");
    const parts = /^([+-])(\d\d)(\d\d)?(\d\d)?$/.exec(offset);
    if (!parts) return undefined;
    const seconds = (parts[1] === "-" ? -1 : 1) * (Number(parts[2]) * 3600 + Number(parts[3] || 0) * 60 + Number(parts[4] || 0));
    let from = 0;
    if (offsets.length) {
      const [h, m = "00", s = "00"] = time.split(":");
      from = Date.parse(`${date}T${h}:${m}:${s}Z`) - seconds * 1000;
      if (!Number.isFinite(from)) return undefined;
    } else if (date !== "-" || time !== "-") return undefined;
    if (offsets.at(-1)?.[1] !== seconds) offsets.push([from, seconds]);
  }
  if (!offsets.length) return undefined;
  offsets.push([Date.UTC(2100, 0), null]); // Outside the dump, use the named zone.
  return offsets;
}

const BC_OFFSETS: Offset[] = [[Date.UTC(2026, 2, 8, 10), -7 * 3600]];

function applyTzutil(clock: HostClock, raw: string): boolean {
  if (raw.trim() !== "British Columbia Standard Time") return false;
  clock.hostTimezone = "America/Vancouver";
  // This Windows ID denotes BC's permanent Pacific time from the final spring transition.
  // https://news.gov.bc.ca/releases/2026AG0013-000209
  clock.hostTimeOffsets = BC_OFFSETS;
  return true;
}

let cached: HostClock | undefined;
let refineState: "idle" | "running" | "done" = "idle";
const refinedListeners = new Set<() => void>();

function notifyRefined() {
  refineState = "done";
  clearFormatCaches();
  for (const fn of refinedListeners) {
    try { fn(); } catch { /* listener error */ }
  }
  refinedListeners.clear();
}

function finishRefineNoChange() {
  refineState = "done";
  refinedListeners.clear();
}

function startAsyncRefine(clock: HostClock) {
  if (refineState !== "idle") return;
  refineState = "running";
  const cp = getCp();
  if (process.platform === "win32") {
    if (!clock.hostTimezone || clock.hostTimezone === "America/Vancouver") {
      try {
        const child = cp.execFile(getProgram().programPath("tzutil.exe"), ["/g"], { encoding: "utf8", windowsHide: true, timeout: 2000 }, (err, stdout) => {
          if (!err && typeof stdout === "string" && applyTzutil(clock, stdout)) notifyRefined();
          else finishRefineNoChange();
        });
        child.unref?.();
      } catch { finishRefineNoChange(); }
    } else {
      finishRefineNoChange();
    }
    return;
  }
  if (process.env.TZ === "" || process.env.TZ === "UTC") {
    finishRefineNoChange();
    return;
  }
  try {
    const child = cp.execFile("zdump", ["-i", "-c", "1970,2100", "--", process.env.TZ ?? "/etc/localtime"], {
      encoding: "utf8", timeout: 2000, windowsHide: true,
    }, (err, stdout) => {
      if (!err && typeof stdout === "string") {
        const offsets = parseSystemOffsets(stdout);
        if (offsets) {
          clock.hostTimeOffsets = offsets;
          notifyRefined();
          return;
        }
      }
      finishRefineNoChange();
    });
    child.unref?.();
  } catch { finishRefineNoChange(); }
}

export function warmHostClock(onRefined?: () => void): HostClock {
  if (onRefined && refineState !== "done") refinedListeners.add(onRefined);
  return hostClock();
}

export function hostClock(): HostClock {
  if (cached) return cached;
  cached = { hostTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  if (process.platform !== "win32" && (process.env.TZ === "" || process.env.TZ === "UTC")) {
    cached.hostTimezone = "UTC";
    return cached;
  }
  const cp = getCp();
  if (typeof cp.execFile === "function") {
    // Non-blocking: return the ICU zone immediately and refine OS transition offsets asynchronously.
    startAsyncRefine(cached);
    return cached;
  }
  // Synchronous fallback for isolated test harnesses that stub only execFileSync.
  try {
    if (process.platform === "win32") {
      if (!cached.hostTimezone || cached.hostTimezone === "America/Vancouver") {
        const id = cp.execFileSync(getProgram().programPath("tzutil.exe"), ["/g"], { encoding: "utf8", windowsHide: true, timeout: 2000 });
        applyTzutil(cached, id);
      }
    } else {
      const out = cp.execFileSync("zdump", ["-i", "-c", "1970,2100", "--", process.env.TZ ?? "/etc/localtime"], {
        encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"],
      });
      cached.hostTimeOffsets = parseSystemOffsets(out);
    }
  } catch { /* Keep the named zone if the host's rules cannot be read. */ }
  return cached;
}

export const localTimeZone = () => hostClock().hostTimezone;

export function localTime(ms: number, options?: Intl.DateTimeFormatOptions): string {
  const clock = cached ?? hostClock();
  const isDefault = options === undefined || isDefaultOptions(options);
  if (isDefault && Number.isFinite(ms) && (asciiClockOk ?? canUseAsciiClock())) {
    const offset = findOffset(clock.hostTimeOffsets, ms);
    if (typeof offset === "number") {
      return formatSecOfDay(Math.floor(ms / 1000) + offset);
    }
    const rawTz = clock.hostTimezone;
    if (rawTz !== cachedTzSource) {
      cachedTzSource = rawTz;
      cachedTzTrimmed = typeof rawTz === "string" && rawTz.trim() ? rawTz.trim() : undefined;
    }
    const tz = cachedTzTrimmed;
    if (tz === "UTC") {
      return formatSecOfDay(Math.floor(ms / 1000));
    }
    const bucket = Math.floor(ms / BUCKET_MS);
    const bucketOff = bucketOffsetModDay(tz, bucket);
    if (bucketOff !== null) {
      return formatSecOfDay(Math.floor(ms / 1000) + bucketOff);
    }
    const fmt = getFormatter(tz, "default", DEFAULT_TIME_OPTIONS);
    if (fmt) return fmt.format(ms);
  }

  const merged: Intl.DateTimeFormatOptions = isDefault ? DEFAULT_TIME_OPTIONS : { ...DEFAULT_TIME_OPTIONS, ...options };
  if (!Number.isFinite(ms)) return getFormatHostDate()(ms, clock, "toLocaleTimeString", merged);

  const offset = findOffset(clock.hostTimeOffsets, ms);
  const fixed = typeof offset === "number";
  const tz = typeof clock.hostTimezone === "string" && clock.hostTimezone.trim() ? clock.hostTimezone.trim() : undefined;
  let optKey = "";
  if (isDefault) {
    optKey = "default";
  } else {
    for (const k in merged) {
      const v = (merged as Record<string, unknown>)[k];
      if (v !== undefined) optKey += `${k}=${String(v)};`;
    }
  }
  const secKey = merged.fractionalSecondDigits ? ms : Math.floor(ms / 1000);
  const cacheKey = `${secKey}|${fixed ? `+${offset}` : `z${tz ?? ""}`}|${optKey}`;
  const hit = formattedCache.get(cacheKey);
  if (hit !== undefined) {
    formattedCache.delete(cacheKey);
    formattedCache.set(cacheKey, hit);
    return hit;
  }

  const fmt = getFormatter(fixed ? "UTC" : tz, optKey, merged);
  const text = fmt
    ? fmt.format(fixed ? ms + offset * 1000 : ms)
    : getFormatHostDate()(ms, clock, "toLocaleTimeString", merged);
  lruSet(formattedCache, cacheKey, text, FORMATTED_CACHE_LIMIT);
  return text;
}
