import type * as cpTypes from "child_process";
import { lruSet } from "./sessions";

type Offset = [fromMs: number, secondsEast: number | null];
type HostClock = { hostTimezone?: string; hostTimeOffsets?: Offset[] };

let _cp: typeof cpTypes | undefined, _program: typeof import("./program") | undefined;
let _formatHostDate: ((at: number, clock: HostClock, method: "toLocaleTimeString", options: Intl.DateTimeFormatOptions) => string) | undefined;
const getCp = () => (_cp ??= require("child_process") as typeof cpTypes);
const getProgram = () => (_program ??= require("./program") as typeof import("./program"));
const getFormatHostDate = () => (_formatHostDate ??= (require("../media/usage.js") as { formatHostDate(at: number, clock: HostClock, method: "toLocaleTimeString", options: Intl.DateTimeFormatOptions): string }).formatHostDate);

const TWO_DIGIT: readonly string[] = Array.from({ length: 60 }, (_, i) => (i < 10 ? `0${i}` : String(i)));
const HHMMSS_RE = /^(\d\d):(\d\d):(\d\d)$/;
const DEFAULT_TIME_OPTIONS: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false };
const FORMATTER_CACHE_LIMIT = 64, FORMATTED_CACHE_LIMIT = 4096, BUCKET_CACHE_LIMIT = 512, BUCKET_MS = 900_000;
const formatterCache = new Map<string, Intl.DateTimeFormat | null>();
const formattedCache = new Map<string, string>();
const bucketOffsetCache = new Map<number, number | null>();
let bucketCacheTz: string | undefined, lastBucket = -1, lastBucketOff: number | null = null, cachedTzTrimmed: string | undefined, cachedTzSource: string | undefined;

function clearFormatCaches() {
  formattedCache.clear(); bucketOffsetCache.clear();
  bucketCacheTz = undefined; lastBucket = -1; lastBucketOff = null; cachedTzSource = undefined; cachedTzTrimmed = undefined;
}

let asciiClockOk: boolean | undefined;
function canUseAsciiClock(): boolean {
  if (asciiClockOk !== undefined) return asciiClockOk;
  try {
    const fmt = new Intl.DateTimeFormat([], { ...DEFAULT_TIME_OPTIONS, timeZone: "UTC" });
    asciiClockOk = typeof fmt.format === "function" && fmt.format(Date.UTC(2026, 0, 1, 0, 5, 9)) === "00:05:09" && fmt.format(Date.UTC(2026, 0, 1, 13, 45, 59)) === "13:45:59";
  } catch { asciiClockOk = false; }
  return asciiClockOk;
}

function getFormatter(tz: string | undefined, optKey: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat | null {
  const key = `${tz ?? ""}|${optKey}`, hit = formatterCache.get(key);
  if (hit !== undefined) return hit;
  const tryFmt = (opts: Intl.DateTimeFormatOptions) => { try { const f = new Intl.DateTimeFormat([], opts); return typeof f?.format === "function" ? f : null; } catch { return null; } };
  const fmt = (tz ? tryFmt({ ...options, timeZone: tz }) : tryFmt(options)) ?? tryFmt(options) ?? tryFmt({ ...options, timeZone: "UTC" });
  lruSet(formatterCache, key, fmt, FORMATTER_CACHE_LIMIT);
  return fmt;
}

function formatSecOfDay(totalSec: number): string {
  const daySec = ((totalSec % 86400) + 86400) % 86400, h = (daySec / 3600) | 0, rem = daySec - h * 3600, m = (rem / 60) | 0;
  return `${TWO_DIGIT[h]}:${TWO_DIGIT[m]}:${TWO_DIGIT[rem - m * 60]}`;
}

function parseFormattedDaySec(text: string): number {
  const m = HHMMSS_RE.exec(text);
  if (!m) return -1;
  const h = Number(m[1]), min = Number(m[2]), sec = Number(m[3]);
  return h > 23 || min > 59 || sec > 59 ? -1 : h * 3600 + min * 60 + sec;
}

function findOffset(offsets: Offset[] | undefined, ms: number): number | null | undefined {
  if (!offsets?.length) return undefined;
  for (let i = offsets.length - 1; i >= 0; i--) if (offsets[i][0] <= ms) return offsets[i][1];
  return undefined;
}

function isDefaultOptions(options?: Intl.DateTimeFormatOptions): boolean {
  if (!options) return true;
  for (const k in options) {
    const v = (options as Record<string, unknown>)[k];
    if (v === undefined) { if (k === "hour" || k === "minute" || k === "second" || k === "hour12") return false; }
    else if (k === "hour" || k === "minute" || k === "second") { if (v !== "2-digit") return false; }
    else if (k === "hour12") { if (v !== false) return false; }
    else return false;
  }
  return true;
}

function bucketOffsetModDay(tz: string | undefined, bucket: number): number | null {
  if (tz !== bucketCacheTz) { bucketOffsetCache.clear(); bucketCacheTz = tz; lastBucket = -1; lastBucketOff = null; }
  else if (bucket === lastBucket) return lastBucketOff;
  const hit = bucketOffsetCache.get(bucket);
  const store = (off: number | null) => { lruSet(bucketOffsetCache, bucket, off, BUCKET_CACHE_LIMIT); lastBucket = bucket; lastBucketOff = off; return off; };
  if (hit !== undefined) { lastBucket = bucket; lastBucketOff = hit; return hit; }
  const fmt = getFormatter(tz, "default", DEFAULT_TIME_OPTIONS);
  if (!fmt) return store(null);
  const startMs = bucket * BUCKET_MS, endMs = startMs + BUCKET_MS - 1000;
  const startLocal = parseFormattedDaySec(fmt.format(startMs)), endLocal = parseFormattedDaySec(fmt.format(endMs));
  if (startLocal < 0 || endLocal < 0) return store(null);
  const utcMod = (ms: number) => ((Math.floor(ms / 1000) % 86400) + 86400) % 86400;
  const startOff = ((startLocal - utcMod(startMs)) % 86400 + 86400) % 86400, endOff = ((endLocal - utcMod(endMs)) % 86400 + 86400) % 86400;
  return store(startOff === endOff ? startOff : null);
}

/** Parse `zdump -i` output into transition offsets, including fractional-hour and historical seconds. */
function parseSystemOffsets(output: string): Offset[] | undefined {
  const offsets: Offset[] = [];
  for (const row of output.trim().split(/\r?\n/).slice(1)) {
    const [date, time, offset] = row.split("\t"), parts = /^([+-])(\d\d)(\d\d)?(\d\d)?$/.exec(offset);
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
  return offsets.length ? [...offsets, [Date.UTC(2100, 0), null]] : undefined;
}

const BC_OFFSETS: Offset[] = [[Date.UTC(2026, 2, 8, 10), -7 * 3600]];
function applyTzutil(clock: HostClock, raw: string): boolean {
  if (raw.trim() !== "British Columbia Standard Time") return false;
  clock.hostTimezone = "America/Vancouver"; clock.hostTimeOffsets = BC_OFFSETS; return true;
}

let cached: HostClock | undefined, refineState: "idle" | "running" | "done" = "idle";
const refinedListeners = new Set<() => void>();
const notifyRefined = () => { refineState = "done"; clearFormatCaches(); for (const fn of refinedListeners) try { fn(); } catch {} refinedListeners.clear(); };
const finishRefineNoChange = () => { refineState = "done"; refinedListeners.clear(); };

function startAsyncRefine(clock: HostClock) {
  if (refineState !== "idle") return;
  refineState = "running";
  const cp = getCp();
  if (process.platform === "win32") {
    if (clock.hostTimezone && clock.hostTimezone !== "America/Vancouver") return finishRefineNoChange();
    try {
      cp.execFile(getProgram().programPath("tzutil.exe"), ["/g"], { encoding: "utf8", windowsHide: true, timeout: 2000 }, (err, stdout) => {
        if (!err && typeof stdout === "string" && applyTzutil(clock, stdout)) notifyRefined(); else finishRefineNoChange();
      }).unref?.();
    } catch { finishRefineNoChange(); }
    return;
  }
  if (process.env.TZ === "" || process.env.TZ === "UTC") return finishRefineNoChange();
  try {
    cp.execFile("zdump", ["-i", "-c", "1970,2100", "--", process.env.TZ ?? "/etc/localtime"], { encoding: "utf8", timeout: 2000, windowsHide: true }, (err, stdout) => {
      const offsets = !err && typeof stdout === "string" ? parseSystemOffsets(stdout) : undefined;
      if (offsets) { clock.hostTimeOffsets = offsets; notifyRefined(); } else finishRefineNoChange();
    }).unref?.();
  } catch { finishRefineNoChange(); }
}

export function warmHostClock(onRefined?: () => void): HostClock {
  if (onRefined && refineState !== "done") refinedListeners.add(onRefined);
  return hostClock();
}

export function hostClock(): HostClock {
  if (cached) return cached;
  cached = { hostTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  if (process.platform !== "win32" && (process.env.TZ === "" || process.env.TZ === "UTC")) { cached.hostTimezone = "UTC"; finishRefineNoChange(); return cached; }
  const cp = getCp();
  if (typeof cp.execFile === "function") { startAsyncRefine(cached); return cached; }
  try {
    if (process.platform === "win32") {
      if (!cached.hostTimezone || cached.hostTimezone === "America/Vancouver") applyTzutil(cached, cp.execFileSync(getProgram().programPath("tzutil.exe"), ["/g"], { encoding: "utf8", windowsHide: true, timeout: 2000 }));
    } else cached.hostTimeOffsets = parseSystemOffsets(cp.execFileSync("zdump", ["-i", "-c", "1970,2100", "--", process.env.TZ ?? "/etc/localtime"], { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }));
  } catch {}
  finishRefineNoChange();
  return cached;
}

export const localTimeZone = () => hostClock().hostTimezone;

export function localTime(ms: number, options?: Intl.DateTimeFormatOptions): string {
  const clock = cached ?? hostClock(), isDefault = options === undefined || isDefaultOptions(options);
  if (isDefault && Number.isFinite(ms) && (asciiClockOk ?? canUseAsciiClock())) {
    const offset = findOffset(clock.hostTimeOffsets, ms);
    if (typeof offset === "number") return formatSecOfDay(Math.floor(ms / 1000) + offset);
    const rawTz = clock.hostTimezone;
    if (rawTz !== cachedTzSource) { cachedTzSource = rawTz; cachedTzTrimmed = typeof rawTz === "string" && rawTz.trim() ? rawTz.trim() : undefined; }
    const tz = cachedTzTrimmed;
    if (tz === "UTC") return formatSecOfDay(Math.floor(ms / 1000));
    const bucketOff = bucketOffsetModDay(tz, Math.floor(ms / BUCKET_MS));
    if (bucketOff !== null) return formatSecOfDay(Math.floor(ms / 1000) + bucketOff);
    const fmt = getFormatter(tz, "default", DEFAULT_TIME_OPTIONS);
    if (fmt) return fmt.format(ms);
  }
  const merged: Intl.DateTimeFormatOptions = isDefault ? DEFAULT_TIME_OPTIONS : { ...DEFAULT_TIME_OPTIONS, ...options };
  if (!Number.isFinite(ms)) return getFormatHostDate()(ms, clock, "toLocaleTimeString", merged);
  const offset = findOffset(clock.hostTimeOffsets, ms), fixed = typeof offset === "number";
  const tz = typeof clock.hostTimezone === "string" && clock.hostTimezone.trim() ? clock.hostTimezone.trim() : undefined;
  let optKey = isDefault ? "default" : "";
  if (!isDefault) for (const k in merged) { const v = (merged as Record<string, unknown>)[k]; if (v !== undefined) optKey += `${k}=${String(v)};`; }
  const cacheKey = `${merged.fractionalSecondDigits ? ms : Math.floor(ms / 1000)}|${fixed ? `+${offset}` : `z${tz ?? ""}`}|${optKey}`;
  const hit = formattedCache.get(cacheKey);
  if (hit !== undefined) { formattedCache.delete(cacheKey); formattedCache.set(cacheKey, hit); return hit; }
  const fmt = getFormatter(fixed ? "UTC" : tz, optKey, merged);
  const text = fmt ? fmt.format(fixed ? ms + offset * 1000 : ms) : getFormatHostDate()(ms, clock, "toLocaleTimeString", merged);
  lruSet(formattedCache, cacheKey, text, FORMATTED_CACHE_LIMIT);
  return text;
}
