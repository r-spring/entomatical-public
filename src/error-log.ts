/**
 * Review, Finish (F103) and Start (F144) error log (the user, 13 November 2026; the user, 4 December 2026; the user, 3 December 2026).
 * Writes redacted JSON lines to errors.jsonl, a one-line summary (plus errorTrace detail) to the sink, and tracks in-flight runs.
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { errMsg, tryOr, writeJsonAtomic } from "./util";

export type Level = "error" | "warn" | "info";
export type Action = "review" | "finish" | "start" | "plan";
export type Outcome = "failed" | "runner-error" | "limit" | "timeout" | "refused" | "remote-refused" | "invalid-reply" | "cancelled"
  | "interrupted" | "waiting" | "fallback";
export interface LogEntry {
  at: string; level: Level; action: Action; outcome: Outcome; stage: string; card: { id: string; title: string };
  provider?: string; account?: string; model?: string; effort?: string; permission?: string;
  durationMs?: number; message: string; exitCode?: number | null; stderr?: string; receipt?: string; file?: string;
  /** Verbose Finish detail (the user, 4 December 2026). */
  detail?: string;
}
export type RunMeta = Pick<LogEntry, "provider" | "account" | "model" | "effort" | "permission" | "receipt" | "file">;

export const LOG_NAME = "errors.jsonl";
export const LOG_CAP = 2 * 1024 * 1024;
const MESSAGE_MAX = 2000, STDERR_MAX = 2048, DETAIL_MAX = 16 * 1024, REDACT_PAD = 512, ROTATE_BACKOFF_MS = 5_000;

export type WhenFull = "trim" | "rotate" | "grow";
export interface LogSettings { enabled: boolean; folder: string; maxBytes: number; whenFull: WhenFull; rotatedFiles: number }
const DEFAULT_SETTINGS: LogSettings = { enabled: true, folder: "", maxBytes: LOG_CAP, whenFull: "trim", rotatedFiles: 3 };
let settings: LogSettings = { ...DEFAULT_SETTINGS };

export function setLogSettings(s: Partial<LogSettings> = {}) {
  const num = (v: unknown, min: number, max: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d);
  settings = {
    enabled: typeof s.enabled === "boolean" ? s.enabled : DEFAULT_SETTINGS.enabled,
    folder: typeof s.folder === "string" ? s.folder.trim() : "",
    maxBytes: Math.round(num(s.maxBytes, 64 * 1024, 1024 ** 3, DEFAULT_SETTINGS.maxBytes)),
    whenFull: s.whenFull === "rotate" || s.whenFull === "grow" ? s.whenFull : "trim",
    rotatedFiles: Math.round(num(s.rotatedFiles, 1, 50, DEFAULT_SETTINGS.rotatedFiles)),
  };
}
export const logSettings = (): Readonly<LogSettings> => settings;

const repoOf = (boardDir: string) => (path.basename(boardDir) === ".entomatical" ? path.dirname(boardDir) : boardDir);
export function logFile(boardDir: string): string {
  if (!settings.folder) return path.join(boardDir, LOG_NAME);
  const home = settings.folder === "~" || /^~[\\/]/.test(settings.folder) ? path.join(os.homedir(), settings.folder.slice(1)) : settings.folder;
  return path.join(path.resolve(repoOf(boardDir), home), path.basename(repoOf(boardDir)), LOG_NAME);
}
export const rotatedFile = (file: string, n: number) => file.replace(/\.jsonl$/, `.${n}.jsonl`);

let sink: ((line: string) => void) | undefined;
export function setSink(fn: ((line: string) => void) | undefined) { sink = fn; }

export function redact(text: string): string {
  return text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|[\r\n]+[A-Za-z0-9+/=\r\n]{16,})/g, "[redacted]")
    .replace(/\b(https?:\/\/)([^\s/@:]+:[^\s/@]+)@/gi, "$1[redacted]@")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]")
    .replace(/(\bAuthorization\s*:\s*Token\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[redacted]")
    .replace(/\b(Token)\s+(?=[A-Za-z0-9._~+/=-]*[0-9_~+/=-])[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]")
    .replace(/\b(Token)\s+[A-Za-z0-9._~+/=-]{16,}/g, "$1 [redacted]")
    .replace(/\b([a-z][a-z0-9+.-]*):\/\/([^:/@\s]*):([^/@\s]+)@/gi, "$1://$2:[redacted]@")
    .replace(/\b([A-Za-z0-9_.-]{0,64}(?:token|secret|passw(?:or)?d|api[_-]?key|access[_-]?key|private[_-]?key|auth|credential|cookie)[A-Za-z0-9_.-]{0,64})(["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1$2[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/(?<![A-Za-z0-9_/:])(?:[12]\/\d{6,}(?:\/\d{6,})?:[A-Za-z0-9_-]{16,}|0\/[0-9a-f]{32})\b/gi, "[redacted]")
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|xai-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[abprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})/g, "[redacted]");
}

const clip = (s: string, max: number, end = false) => (s.length <= max ? s : end ? `…${s.slice(-max)}` : `${s.slice(0, max)}…`);
function redactAndClip(s: string, max: number, end = false): string {
  if (s.length <= max) return redact(s);
  const r = redact(end ? s.slice(-(max + REDACT_PAD)) : s.slice(0, max + REDACT_PAD));
  return r.length <= max ? (end ? `…${r}` : `${r}…`) : clip(r, max, end);
}
const str = (v: unknown, max = 300) => (typeof v === "string" && v ? redactAndClip(v, max) : undefined);
const META_KEYS = ["provider", "account", "model", "effort", "permission", "receipt", "file"] as const;
const sanitizeMeta = (raw: Partial<RunMeta>): RunMeta => Object.fromEntries(META_KEYS.flatMap((k) => { const v = str(raw[k]); return v ? [[k, v]] : []; }));
const sanitizeCard = (card: { id?: unknown; title?: unknown } | undefined) => ({ id: String(card?.id ?? ""), title: str(card?.title, 200) ?? "" });

export function summary(e: LogEntry): string {
  const who = [e.provider, e.account, e.model && `${e.model}${e.effort ? ` · ${e.effort}` : ""}`].filter(Boolean).join(", ");
  return `[${e.at}] ${e.level.toUpperCase()} ${e.action} ${e.outcome} at "${e.stage}": "${e.card.title}" (${e.card.id})${who ? ` [${who}]` : ""}`
    + `${e.durationMs !== undefined ? ` after ${Math.round(e.durationMs / 100) / 10} s` : ""}: ${e.message.split("\n")[0]}`
    + `${e.exitCode !== undefined ? ` (exit ${e.exitCode})` : ""}`;
}

let tmpSeq = 0;
const rotateBackoffUntil = new Map<string, number>();
function setRotateBackoff(file: string, until: number) {
  rotateBackoffUntil.delete(file);
  rotateBackoffUntil.set(file, until);
  while (rotateBackoffUntil.size > 32) {
    const oldest = rotateBackoffUntil.keys().next().value;
    if (oldest === undefined) break;
    rotateBackoffUntil.delete(oldest);
  }
}

function rotate(file: string) {
  const keep = settings.rotatedFiles, staged = `${file}.${process.pid}.${++tmpSeq}.rot`;
  fs.renameSync(file, staged);
  const shifted: number[] = [];
  try {
    fs.rmSync(rotatedFile(file, keep), { force: true });
    for (let n = keep - 1; n >= 1; n--) if (fs.existsSync(rotatedFile(file, n))) {
      fs.renameSync(rotatedFile(file, n), rotatedFile(file, n + 1));
      shifted.push(n);
    }
    fs.renameSync(staged, rotatedFile(file, 1));
  } catch (e) {
    for (let i = shifted.length - 1; i >= 0; i--) {
      const n = shifted[i];
      tryOr(() => { if (fs.existsSync(rotatedFile(file, n + 1)) && !fs.existsSync(rotatedFile(file, n))) fs.renameSync(rotatedFile(file, n + 1), rotatedFile(file, n)); }, undefined);
    }
    tryOr(() => { if (fs.existsSync(staged) && !fs.existsSync(file)) fs.renameSync(staged, file); }, undefined);
    throw e;
  }
}

export function appendEntry(boardDir: string, raw: Partial<LogEntry> & Pick<LogEntry, "action" | "card" | "message">, cap = settings.maxBytes): LogEntry {
  const e: LogEntry = {
    at: typeof raw.at === "string" ? raw.at : new Date().toISOString(), level: raw.level ?? "error", action: raw.action, outcome: raw.outcome ?? "failed",
    stage: str(raw.stage, 200) ?? "(unknown)", card: sanitizeCard(raw.card),
    ...sanitizeMeta(raw),
    ...(typeof raw.durationMs === "number" ? { durationMs: Math.round(raw.durationMs) } : {}),
    message: redactAndClip(String(raw.message ?? ""), MESSAGE_MAX),
    ...(raw.exitCode !== undefined ? { exitCode: typeof raw.exitCode === "number" ? raw.exitCode : null } : {}),
    ...(typeof raw.stderr === "string" && raw.stderr.trim() ? { stderr: redactAndClip(raw.stderr.trim(), STDERR_MAX, true) } : {}),
    ...(typeof raw.detail === "string" && raw.detail.trim() ? { detail: redactAndClip(raw.detail.trim(), DETAIL_MAX) } : {}),
  };
  const line = JSON.stringify(e) + "\n", file = logFile(boardDir);
  if (settings.enabled) try {
    let size = tryOr(() => fs.statSync(file).size, -1);
    if (size < 0) { fs.mkdirSync(path.dirname(file), { recursive: true }); size = 0; }
    const now = Date.now(), over = size > 0 && size + Buffer.byteLength(line) > cap && now >= (rotateBackoffUntil.get(file) ?? 0);
    if (over && settings.whenFull === "rotate") {
      try { rotate(file); rotateBackoffUntil.delete(file); } catch { setRotateBackoff(file, Date.now() + ROTATE_BACKOFF_MS); }
    } else if (over && settings.whenFull === "trim") {
      const tmp = `${file}.${process.pid}.${++tmpSeq}.tmp`;
      let renamed = false;
      try {
        const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean), kept: string[] = [];
        for (let i = lines.length - 1, used = 0; i >= 0; i--) {
          const n = Buffer.byteLength(lines[i]) + 1;
          if (used + n > cap / 2) break;
          kept.push(lines[i]); used += n;
        }
        fs.writeFileSync(tmp, kept.length ? kept.reverse().join("\n") + "\n" : "");
        fs.renameSync(tmp, file);
        renamed = true;
        rotateBackoffUntil.delete(file);
      } catch { setRotateBackoff(file, Date.now() + ROTATE_BACKOFF_MS); }
      finally { if (!renamed) tryOr(() => fs.rmSync(tmp, { force: true }), undefined); }
    }
    fs.appendFileSync(file, line);
  } catch { /* evidence only */ }
  tryOr(() => sink?.(e.detail ? `${summary(e)}\n${indent(e.detail)}` : summary(e)), undefined);
  return e;
}

const indent = (text: string) => text.split("\n").map((l) => `    ${l}`).join("\n");
/** Verbose cause chain for a Finish that did not complete (the user, 4 December 2026). */
export function errorTrace(err: unknown, context: string[] = []): string {
  const out = context.filter(Boolean), seen = new Set<unknown>();
  let e: any = err;
  for (let depth = 0; e !== undefined && e !== null && depth < 6 && !seen.has(e); depth++, e = typeof e === "object" ? e.cause : undefined) {
    seen.add(e);
    if (typeof e !== "object") { out.push(`${depth ? "Caused by: " : ""}${String(e)}`); break; }
    out.push(`${depth ? "Caused by " : ""}${e.constructor?.name ?? "Error"}: ${typeof e.message === "string" ? e.message : String(e)}`);
    for (const k of ["step", "remoteRef", "base", "baseTip", "code", "exitCode", "signal"]) if (e[k] !== undefined && e[k] !== "") out.push(`  ${k}: ${String(e[k])}`);
    if (Array.isArray(e.done) && e.done.length) out.push(`  already done: ${e.done.join(" ")}`);
    if (Array.isArray(e.files) && e.files.length) out.push(`  files: ${e.files.join(", ")}`);
    for (const k of ["said", "why", "stderrTail", "stdout", "stderr", "output"]) if (typeof e[k] === "string" && e[k].trim()) out.push(`  ${k}:\n${indent(e[k].trim())}`);
    const frames = typeof e.stack === "string" ? e.stack.split("\n").filter((l: string) => /^\s+at /.test(l)).slice(0, 15) : [];
    if (frames.length) out.push(`  stack:\n${frames.join("\n")}`);
  }
  return out.join("\n");
}

export function errorDetail(err: unknown): { message: string; exitCode?: number | null; stderr?: string; limited: boolean } {
  const chain: any[] = [];
  for (let e: any = err; e && typeof e === "object" && chain.length < 4; e = e.cause) chain.push(e);
  const pick = <T>(f: (e: any) => T | undefined) => chain.map(f).find((v) => v !== undefined);
  const attempt = pick((e) => (Array.isArray(e.attempts) ? [...e.attempts].reverse().find((a: any) => a && a.outcome !== "answered") : undefined));
  const own = pick((e) => (e.exitCode === null || typeof e.exitCode === "number" ? e.exitCode : undefined));
  return {
    message: errMsg(err),
    exitCode: own !== undefined ? own : typeof attempt?.exitCode === "number" ? attempt.exitCode : undefined,
    stderr: pick((e) => (typeof e.stderrTail === "string" ? e.stderrTail : undefined)),
    limited: !!pick((e) => (e.allLimited || e.limited ? true : undefined)),
  };
}

const TIMEOUT = /timed out|time ?out|fifteen minutes|still running after|aborted due to timeout/i;
const LIMIT = /usage limit|Fable limit|rate limit|hit its .* limit/i;
const INVALID = /returned (an invalid|no) |said (Done|Not done|Unsure) but|no structured answer|no result record|was not accepted|ended its turn with/i;
const REFUSED = /already being finished|already running|still working|started working while|Another VS Code window|no worktree|look like secrets|unresolved merge conflicts|uncommitted changes|is not on a branch|not the expected target branch|no longer exists|not Done or cancelled|cannot be reviewed|Review works on|reviews this card|judges this card|worktree is gone|Only a run's master/i;

export function outcomeOf(err: unknown, stage = ""): Outcome {
  const d = errorDetail(err);
  if ((err as { name?: string })?.constructor?.name === "RemoteRefused" || (err as { remoteRef?: string })?.remoteRef) return "remote-refused";
  if (d.limited || LIMIT.test(d.message)) return "limit";
  if (TIMEOUT.test(d.message)) return "timeout";
  if (REFUSED.test(d.message) || stage === "Checking the task") return "refused";
  if (INVALID.test(d.message)) return "invalid-reply";
  if (d.exitCode !== undefined || d.stderr) return "runner-error";
  return "failed";
}

export interface RunLog {
  readonly startedAt: number;
  stage(name: string): void;
  set(meta: RunMeta): void;
  failed(err: unknown, opts?: { outcome?: Outcome; level?: Level; message?: string; context?: string[] }): LogEntry;
  note(level: Level, outcome: Outcome, message: string, err?: unknown): LogEntry;
  end(): void;
}
const runsDir = (boardDir: string) => path.join(boardDir, "runs");
interface RunRecord extends RunMeta { action: Action; card: { id: string; title: string }; pid: number; startedAt: string; stage: string }

export function startRun(boardDir: string, action: Action, card: { id: string; title: string }, meta: RunMeta = {}, firstStage = "Starting"): RunLog {
  const startedAt = Date.now(), safeCard = sanitizeCard(card);
  const file = path.join(runsDir(boardDir), `${action}-${safeCard.id.replace(/[^\w-]/g, "_")}-${startedAt}-${process.pid}.json`);
  let stage = str(firstStage, 200) ?? "(unknown)", m: RunMeta = sanitizeMeta(meta), ended = false;
  const write = () => {
    if (ended) return;
    const record: RunRecord = { action, card: safeCard, pid: process.pid, startedAt: new Date(startedAt).toISOString(), stage, ...m };
    tryOr(() => writeJsonAtomic(file, record), undefined);
  };
  write();
  const entry = (level: Level, outcome: Outcome, message: string, err?: unknown, detail?: string) => {
    const d = err === undefined ? undefined : errorDetail(err);
    return appendEntry(boardDir, { level, action, outcome, stage, card: safeCard, ...m, durationMs: Date.now() - startedAt, message,
      ...(d?.exitCode !== undefined ? { exitCode: d.exitCode } : {}), ...(d?.stderr ? { stderr: d.stderr } : {}), ...(detail ? { detail } : {}) });
  };
  const log: RunLog = {
    startedAt,
    stage(name) { const next = str(name, 200) ?? "(unknown)"; if (next === stage) return; stage = next; write(); },
    set(meta) { m = { ...m, ...sanitizeMeta(meta) }; write(); },
    failed(err, opts = {}) {
      const outcome = opts.outcome ?? outcomeOf(err, stage);
      const e = entry(opts.level ?? (outcome === "cancelled" ? "info" : outcome === "interrupted" ? "warn" : "error"), outcome,
        opts.message ?? errorDetail(err).message, err, action === "finish" && outcome !== "cancelled" ? errorTrace(err, opts.context) : undefined);
      log.end();
      if (err && typeof err === "object") tryOr(() => Object.defineProperty(err, "logged", { value: true, configurable: true }), undefined);
      return e;
    },
    note: (level, outcome, message, err) => entry(level, outcome, message, err),
    end() { if (ended) return; ended = true; tryOr(() => fs.rmSync(file, { force: true }), undefined); },
  };
  return log;
}

export const wasLogged = (err: unknown) => !!(err && typeof err === "object" && (err as { logged?: boolean }).logged);
const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };

export function logInterrupted(boardDir: string, alive: (pid: number) => boolean = pidAlive): LogEntry[] {
  const dir = runsDir(boardDir), logged: LogEntry[] = [];
  const names = tryOr(() => fs.readdirSync(dir).filter((n) => n.endsWith(".json")), [] as string[]);
  for (const name of names) {
    const file = path.join(dir, name);
    let rawText: string;
    try { rawText = fs.readFileSync(file, "utf8"); } catch { continue; }
    let parsed: unknown;
    try { parsed = JSON.parse(rawText); } catch {
      if (!rawText && tryOr(() => Date.now() - fs.statSync(file).mtimeMs < 5_000, true)) continue;
      tryOr(() => fs.rmSync(file, { force: true }), undefined);
      continue;
    }
    if (!parsed || typeof parsed !== "object") { tryOr(() => fs.rmSync(file, { force: true }), undefined); continue; }
    const r = parsed as RunRecord;
    if (r.pid === process.pid || (typeof r.pid === "number" && alive(r.pid))) continue;
    const claim = `${file}.${process.pid}.${++tmpSeq}.claim`;
    try { fs.renameSync(file, claim); } catch { continue; }
    try {
      const started = Date.parse(r.startedAt);
      const action: Action = r.action === "finish" || r.action === "start" || r.action === "plan" ? r.action : "review";
      logged.push(appendEntry(boardDir, { level: "warn", action, outcome: "interrupted", stage: r.stage, card: r.card ?? { id: "", title: "" },
        provider: r.provider, account: r.account, model: r.model, effort: r.effort, permission: r.permission, receipt: r.receipt, file: r.file,
        ...(Number.isFinite(started) ? { durationMs: Date.now() - started } : {}),
        message: `The ${{ finish: "Finish", start: "Start", review: "review", plan: "planner" }[action]} was cut off when its window reloaded or closed (extension host ${r.pid} is gone).` }));
    } finally { tryOr(() => fs.rmSync(claim, { force: true }), undefined); }
  }
  return logged;
}
