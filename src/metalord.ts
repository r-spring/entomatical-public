/**
 * Meta Lord (F179, experimental since 10 December 2026): a workspace's On/Off switch and the report of what Meta Lord did.
 * When a card goes idle with one plain offer, the board answers it with a yes (src/metalord-answer.ts); no supervising session runs.
 */
import * as fs from "fs";
import * as path from "path";
import { tryOr } from "./util";

const sessionsMod = () => require("./sessions") as typeof import("./sessions");

export interface MetaLordConfig {
  enabled: boolean;
  paused: boolean;
  /** Answers in a row on one card before Meta Lord leaves it for the user. 0: no limit. */
  maxRoundsPerCard: number;
  /** How long a card stays idle before Meta Lord reads its last reply, so the reply has arrived in full. */
  debounceMs: number;
}

export const DEFAULT_METALORD_CONFIG: MetaLordConfig = { enabled: false, paused: false, maxRoundsPerCard: 5, debounceMs: 4000 };

export interface MetaLordLogEntry {
  at: string;
  cardId: string;
  cardTitle?: string;
  kind: "inspect" | "nudge" | "elrond" | "park" | "action" | "error";
  round?: number;
  event?: "delivery-acknowledged" | "duplicate-suppressed" | "finish-completed" | "user-instruction";
  question?: string;
  questionAt?: string;
  summary: string;
  detail?: string;
}

export const metaLordConfigFile = (boardDir: string) => path.join(boardDir, "metalord.json");
export const metaLordDir = (boardDir: string) => path.join(boardDir, "metalord");
export const metaLordLogFile = (boardDir: string) => path.join(metaLordDir(boardDir), "log.jsonl");

/** Merges saved or patched JSON with safe defaults. Settings of the retired supervisor are dropped. */
export function normalizeMetaLordConfig(raw: unknown, base: MetaLordConfig = DEFAULT_METALORD_CONFIG): MetaLordConfig {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const bool = (k: keyof MetaLordConfig, d: boolean) => (typeof r[k] === "boolean" ? (r[k] as boolean) : d);
  const int = (k: keyof MetaLordConfig, min: number, max: number, d: number) =>
    typeof r[k] === "number" && Number.isFinite(r[k] as number) ? Math.min(max, Math.max(min, Math.floor(r[k] as number))) : d;
  return {
    enabled: bool("enabled", base.enabled),
    paused: bool("paused", base.paused),
    maxRoundsPerCard: int("maxRoundsPerCard", 0, 50, base.maxRoundsPerCard),
    debounceMs: int("debounceMs", 500, 60_000, base.debounceMs),
  };
}

type Cache<T> = Map<string, { mtimeMs: number; size: number; value: T }>;
const configCache: Cache<MetaLordConfig> = new Map();
const logCache: Cache<MetaLordLogEntry[]> = new Map();
const statKey = (file: string) => tryOr(() => { const { mtimeMs, size } = fs.statSync(file); return { mtimeMs, size }; }, undefined);

function readTail(file: string, size: number, cap: number): { text: string; cut: boolean } {
  const fd = fs.openSync(file, "r");
  try {
    const from = Math.max(0, size - cap), buf = Buffer.allocUnsafe(size - from);
    return { text: buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, from)).toString("utf8"), cut: from > 0 };
  } finally {
    try { fs.closeSync(fd); } catch { /* */ }
  }
}

export function readMetaLordConfig(boardDir: string): MetaLordConfig {
  const file = metaLordConfigFile(boardDir), st = statKey(file);
  if (!st) { configCache.delete(file); return { ...DEFAULT_METALORD_CONFIG }; }
  const hit = configCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return { ...hit.value };
  return tryOr(() => {
    const value = normalizeMetaLordConfig(JSON.parse(fs.readFileSync(file, "utf8")), DEFAULT_METALORD_CONFIG);
    configCache.set(file, { ...st, value });
    return { ...value };
  }, { ...DEFAULT_METALORD_CONFIG });
}

export function writeMetaLordConfig(boardDir: string, config: MetaLordConfig): MetaLordConfig {
  const normalized = normalizeMetaLordConfig(config, DEFAULT_METALORD_CONFIG), file = metaLordConfigFile(boardDir);
  fs.mkdirSync(boardDir, { recursive: true });
  sessionsMod().writeFileAtomic(file, JSON.stringify(normalized, null, 2) + "\n");
  configCache.delete(file);
  return normalized;
}

const LOG_MAX_BYTES = 512 * 1024;
const LOG_KEEP_BYTES = 256 * 1024;

export function appendMetaLordLog(boardDir: string, entry: MetaLordLogEntry): void {
  const file = metaLordLogFile(boardDir);
  fs.mkdirSync(metaLordDir(boardDir), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(entry) + "\n", "utf8");
  try {
    const st = fs.statSync(file);
    if (st.size > LOG_MAX_BYTES) {
      let { text, cut } = readTail(file, st.size, LOG_KEEP_BYTES);
      const firstNl = cut ? text.indexOf("\n") : -1;
      if (firstNl >= 0) text = text.slice(firstNl + 1);
      sessionsMod().writeFileAtomic(file, text);
    }
  } catch { /* best effort compaction */ }
  logCache.delete(file);
}

export function readMetaLordLog(boardDir: string, limit = 50): MetaLordLogEntry[] {
  const file = metaLordLogFile(boardDir), st = statKey(file);
  if (!st || st.size <= 0) { logCache.delete(file); return []; }
  const hit = logCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.value.slice(-Math.max(1, limit)).reverse();
  const tail = tryOr(() => readTail(file, st.size, LOG_KEEP_BYTES), undefined);
  if (!tail) return [];
  const lines = tail.text.split("\n");
  if (tail.cut && lines.length) lines.shift();
  const out: MetaLordLogEntry[] = [];
  for (const l of lines) {
    if (!l) continue;
    try {
      const p = JSON.parse(l);
      if (p && typeof p === "object" && typeof p.summary === "string") out.push(p as MetaLordLogEntry);
    } catch { /* skip malformed tail line */ }
  }
  logCache.set(file, { ...st, value: out });
  return out.slice(-Math.max(1, limit)).reverse();
}


export function readExcerpt(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const head = Math.floor(limit / 3);
  return `${text.slice(0, head)}\n[… ${text.length - limit} characters omitted …]\n${text.slice(-(limit - head))}`;
}

