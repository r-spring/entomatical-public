/**
 * The Review and Finish error log (F103). the user, 13 November 2026: "I need the extension to log errors when the Review or Finish
 * doesn't complete." Each way either ends without completing (a thrown error, a model or runner error, a usage limit, a timeout, a
 * refusal, an invalid model reply, a cancel, a window reload) is one JSON line in <board dir>/errors.jsonl, beside tasks.json, kept
 * under LOG_CAP, and a one-line summary goes to the sink (the extension's "Entomatical" Output channel). No VS Code dependency.
 *
 * A run in flight is a small run record in <board dir>/runs/ (startRun), removed when the run ends. One still there when a window
 * activates, whose extension host is gone, was cut off by a reload or a crash: logInterrupted logs it as interrupted.
 * Never logged: prompts, diffs, environment variables, tokens. Text fields are cut and pass through redact().
 * A Finish that did not complete is logged verbosely (the user, 4 December 2026): its entry's detail (errorTrace) holds the card's
 * worktree and branch, every error of the cause chain with the step, what was already done, git's or the runner's words and the stack,
 * and the Output channel shows it under the summary line. The Finish dialog's "Try fixing it" points the card's session at this entry.
 *
 * F144 (the user, 3 December 2026: "we need to log failures from now on"): a Start that does not complete is logged the same way, with
 * the step it reached. Settings under Entomatical › Logging (setLogSettings): whether the file is written, its folder, its size, and
 * what happens when it is full (trim, rotate or no limit).
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export type Level = "error" | "warn" | "info";
export type Action = "review" | "finish" | "start" | "plan";
export type Outcome = "failed" | "runner-error" | "limit" | "timeout" | "refused" | "remote-refused" | "invalid-reply" | "cancelled"
  | "interrupted" | "waiting" | "fallback";
export interface LogEntry {
  at: string; level: Level; action: Action; outcome: Outcome; stage: string; card: { id: string; title: string };
  provider?: string; account?: string; model?: string; effort?: string; permission?: string;
  durationMs?: number; message: string; exitCode?: number | null; stderr?: string; receipt?: string; file?: string;
  /** A Finish that did not complete (the user, 4 December 2026): errorTrace's whole account of it, which the Output channel shows too. */
  detail?: string;
}
export type RunMeta = Pick<LogEntry, "provider" | "account" | "model" | "effort" | "permission" | "receipt" | "file">;

export const LOG_NAME = "errors.jsonl";
export const LOG_CAP = 2 * 1024 * 1024;
const MESSAGE_MAX = 2000, STDERR_MAX = 2048, DETAIL_MAX = 16 * 1024;

/** What happens when the log reaches its size: trim drops the oldest half, rotate starts a new file, grow has no limit. */
export type WhenFull = "trim" | "rotate" | "grow";
export interface LogSettings { enabled: boolean; folder: string; maxBytes: number; whenFull: WhenFull; rotatedFiles: number }
const DEFAULT_SETTINGS: LogSettings = { enabled: true, folder: "", maxBytes: LOG_CAP, whenFull: "trim", rotatedFiles: 3 };
let settings: LogSettings = { ...DEFAULT_SETTINGS };
/** The extension's Logging settings; a value missing or out of range keeps its default. */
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

/** The repository a board folder belongs to (<repo>/.entomatical), or the folder itself (a test's board). */
const repoOf = (boardDir: string) => (path.basename(boardDir) === ".entomatical" ? path.dirname(boardDir) : boardDir);
/**
 * The board's error log: errors.jsonl in the board's folder, or, with Logging › Folder set, in a subfolder of it named after the board's
 * repository (<folder>/my-project/errors.jsonl). ~ is the home folder; a relative folder is taken from the repository.
 */
export function logFile(boardDir: string): string {
  if (!settings.folder) return path.join(boardDir, LOG_NAME);
  const home = settings.folder === "~" || /^~[\\/]/.test(settings.folder) ? path.join(os.homedir(), settings.folder.slice(1)) : settings.folder;
  return path.join(path.resolve(repoOf(boardDir), home), path.basename(repoOf(boardDir)), LOG_NAME);
}
/** errors.1.jsonl … the rotated files beside the log, newest first. */
export const rotatedFile = (file: string, n: number) => file.replace(/\.jsonl$/, `.${n}.jsonl`);

let sink: ((line: string) => void) | undefined;
/** Where each entry's one-line summary goes as well (the Output channel); undefined: only the file. */
export function setSink(fn: ((line: string) => void) | undefined) { sink = fn; }

/**
 * Text with what looks like a credential replaced by [redacted]: NAME=value where the name says token, secret, key, password, auth,
 * credential or cookie; a Bearer value; API keys and tokens by their known prefixes.
 */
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
const REDACT_PAD = 512;
const clip = (s: string, max: number, end = false) => (s.length <= max ? s : end ? `…${s.slice(-max)}` : `${s.slice(0, max)}…`);
/** Redacts a bounded window slightly larger than `max` before clipping, so credentials straddling the cut boundary do not lose their prefix. */
function redactAndClip(s: string, max: number, end = false): string {
  if (s.length <= max) return redact(s);
  const slice = end ? s.slice(-(max + REDACT_PAD)) : s.slice(0, max + REDACT_PAD);
  const redacted = redact(slice);
  return redacted.length <= max ? (end ? `…${redacted}` : `${redacted}…`) : clip(redacted, max, end);
}
const str = (v: unknown, max = 300) => (typeof v === "string" && v ? redactAndClip(v, max) : undefined);
const META_KEYS = ["provider", "account", "model", "effort", "permission", "receipt", "file"] as const;
function sanitizeMeta(raw: Partial<RunMeta>): RunMeta {
  return Object.fromEntries(META_KEYS.flatMap((k) => { const v = str(raw[k]); return v ? [[k, v]] : []; }));
}
function sanitizeCard(card: { id?: unknown; title?: unknown } | undefined): { id: string; title: string } {
  return { id: String(card?.id ?? ""), title: str(card?.title, 200) ?? "" };
}

/** One line for the Output channel. */
export function summary(e: LogEntry): string {
  const who = [e.provider, e.account, e.model && `${e.model}${e.effort ? ` · ${e.effort}` : ""}`].filter(Boolean).join(", ");
  return `[${e.at}] ${e.level.toUpperCase()} ${e.action} ${e.outcome} at "${e.stage}": "${e.card.title}" (${e.card.id})${who ? ` [${who}]` : ""}`
    + `${e.durationMs !== undefined ? ` after ${Math.round(e.durationMs / 100) / 10} s` : ""}: ${e.message.split("\n")[0]}`
    + `${e.exitCode !== undefined ? ` (exit ${e.exitCode})` : ""}`;
}

let tmpSeq = 0;
const ROTATE_BACKOFF_MS = 5_000;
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

/** Rotate: errors.jsonl becomes errors.1.jsonl, each older one moves up one, and the one past rotatedFiles is deleted. */
function rotate(file: string) {
  const keep = settings.rotatedFiles;
  const staged = `${file}.${process.pid}.${++tmpSeq}.rot`;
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
      try { if (fs.existsSync(rotatedFile(file, n + 1)) && !fs.existsSync(rotatedFile(file, n))) fs.renameSync(rotatedFile(file, n + 1), rotatedFile(file, n)); } catch { /* */ }
    }
    try { if (fs.existsSync(staged) && !fs.existsSync(file)) fs.renameSync(staged, file); } catch { /* */ }
    throw e;
  }
}

/**
 * Appends one entry: only LogEntry's own fields are kept (anything else the caller passes, an env or a prompt, is dropped), text is
 * cut and redacted. Past cap (Logging › Max Size unless given) the file is trimmed to its newest half, rotated, or left to grow, as
 * Logging › When Full says. With Logging › Enabled off only the Output channel gets the line. Never throws: the log must not break
 * Start, Review or Finish.
 */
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
    let size = -1;
    try { size = fs.statSync(file).size; } catch { /* no log yet */ }
    if (size < 0) { fs.mkdirSync(path.dirname(file), { recursive: true }); size = 0; }
    const now = Date.now();
    const backoffUntil = rotateBackoffUntil.get(file) ?? 0;
    if (settings.whenFull === "rotate" && size > 0 && size + Buffer.byteLength(line) > cap && now >= backoffUntil) {
      try { rotate(file); rotateBackoffUntil.delete(file); }
      catch { setRotateBackoff(file, Date.now() + ROTATE_BACKOFF_MS); } // a file held open on Windows: append, and try again later
    } else if (settings.whenFull === "trim" && size > 0 && size + Buffer.byteLength(line) > cap && now >= backoffUntil) {
      const tmp = `${file}.${process.pid}.${++tmpSeq}.tmp`;
      let renamed = false;
      try {
        const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean), kept: string[] = [];
        for (let i = lines.length - 1, used = 0; i >= 0; i--) {
          const n = Buffer.byteLength(lines[i]) + 1;
          if (used + n > cap / 2) break;
          kept.push(lines[i]); used += n;
        }
        kept.reverse();
        fs.writeFileSync(tmp, kept.length ? kept.join("\n") + "\n" : "");
        fs.renameSync(tmp, file);
        renamed = true;
        rotateBackoffUntil.delete(file);
      } catch {
        // Windows handle contention (EPERM/EBUSY) or transient I/O error: back off briefly and still append the new entry.
        setRotateBackoff(file, Date.now() + ROTATE_BACKOFF_MS);
      } finally {
        if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch { /* */ }
      }
    }
    fs.appendFileSync(file, line);
  } catch { /* the log is evidence, never a blocker */ }
  try { sink?.(e.detail ? `${summary(e)}\n${indent(e.detail)}` : summary(e)); } catch { /* a closed channel */ }
  return e;
}

const indent = (text: string) => text.split("\n").map((l) => `    ${l}`).join("\n");
/**
 * Everything an error carries, for a Finish that did not complete (the user, 4 December 2026: "it must be logged verbosely"): context
 * lines first (the card's worktree and branch), then each error of its cause chain with its own fields (the Finish step, what was
 * already done, git's or the runner's words, the exit code) and its stack. appendEntry redacts it and cuts it to 16 KB.
 */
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

/** What an error carries about its runner: exit code and stderr tail (worker.ts, finish.ts), also on its cause; a usage limit. */
export function errorDetail(err: unknown): { message: string; exitCode?: number | null; stderr?: string; limited: boolean } {
  const chain: any[] = [];
  for (let e: any = err; e && typeof e === "object" && chain.length < 4; e = e.cause) chain.push(e);
  const pick = <T>(f: (e: any) => T | undefined) => chain.map(f).find((v) => v !== undefined);
  const attempt = pick((e) => (Array.isArray(e.attempts) ? [...e.attempts].reverse().find((a: any) => a && a.outcome !== "answered") : undefined));
  const own = pick((e) => (e.exitCode === null || typeof e.exitCode === "number" ? e.exitCode : undefined));
  const exitCode = own !== undefined ? own : typeof attempt?.exitCode === "number" ? attempt.exitCode : undefined;
  return { message: err instanceof Error ? err.message : String(err), exitCode, stderr: pick((e) => (typeof e.stderrTail === "string" ? e.stderrTail : undefined)),
    limited: !!pick((e) => (e.allLimited || e.limited ? true : undefined)) };
}

const TIMEOUT = /timed out|time ?out|fifteen minutes|still running after|aborted due to timeout/i;
const LIMIT = /usage limit|Fable limit|rate limit|hit its .* limit/i;
const INVALID = /returned (an invalid|no) |said (Done|Not done|Unsure) but|no structured answer|no result record|was not accepted|ended its turn with/i;
const REFUSED = /already being finished|already running|still working|started working while|Another VS Code window|no worktree|look like secrets|unresolved merge conflicts|uncommitted changes|is not on a branch|not the expected target branch|no longer exists|not Done or cancelled|cannot be reviewed|Review works on|reviews this card|judges this card|worktree is gone|Only a run's master/i;

/** The outcome an error stands for. RemoteRefused and refusals by text; the rest by the runner's own words. */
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
  /** The stage reached; kept in the run record, so an interrupted run says where it was. */
  stage(name: string): void;
  set(meta: RunMeta): void;
  /** The run ended without completing; level error, unless given (a cancel is info). A Finish's entry also gets errorTrace, after context. */
  failed(err: unknown, opts?: { outcome?: Outcome; level?: Level; message?: string; context?: string[] }): LogEntry;
  /** Something worth a line that did not end the run (a fallback commit message). */
  note(level: Level, outcome: Outcome, message: string, err?: unknown): LogEntry;
  /** The run ended (completed, or already logged): removes its run record. */
  end(): void;
}
const runsDir = (boardDir: string) => path.join(boardDir, "runs");
interface RunRecord extends RunMeta { action: Action; card: { id: string; title: string }; pid: number; startedAt: string; stage: string }

/** Starts a run's record (a review or a Finish) and returns its logger. */
export function startRun(boardDir: string, action: Action, card: { id: string; title: string }, meta: RunMeta = {}, firstStage = "Starting"): RunLog {
  const startedAt = Date.now(), safeCard = sanitizeCard(card);
  const file = path.join(runsDir(boardDir), `${action}-${safeCard.id.replace(/[^\w-]/g, "_")}-${startedAt}-${process.pid}.json`);
  let stage = str(firstStage, 200) ?? "(unknown)", m: RunMeta = sanitizeMeta(meta), ended = false;
  const write = () => {
    if (ended) return;
    const tmp = `${file}.${process.pid}.${++tmpSeq}.tmp`;
    let renamed = false;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const record: RunRecord = { action, card: safeCard, pid: process.pid, startedAt: new Date(startedAt).toISOString(), stage, ...m };
      fs.writeFileSync(tmp, JSON.stringify(record));
      fs.renameSync(tmp, file);
      renamed = true;
    } catch { /* evidence only */ }
    finally {
      if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch { /* */ }
    }
  };
  write();
  const entry = (level: Level, outcome: Outcome, message: string, err?: unknown, detail?: string) => {
    const d = err === undefined ? undefined : errorDetail(err);
    return appendEntry(boardDir, { level, action, outcome, stage, card: safeCard, ...m, durationMs: Date.now() - startedAt, message,
      ...(d?.exitCode !== undefined ? { exitCode: d.exitCode } : {}), ...(d?.stderr ? { stderr: d.stderr } : {}), ...(detail ? { detail } : {}) });
  };
  const log: RunLog = {
    startedAt,
    stage(name) { stage = str(name, 200) ?? "(unknown)"; write(); },
    set(meta) { m = { ...m, ...sanitizeMeta(meta) }; write(); },
    failed(err, opts = {}) {
      const outcome = opts.outcome ?? outcomeOf(err, stage);
      const verbose = action === "finish" && outcome !== "cancelled";
      const e = entry(opts.level ?? (outcome === "cancelled" ? "info" : outcome === "interrupted" ? "warn" : "error"), outcome, opts.message ?? errorDetail(err).message, err,
        verbose ? errorTrace(err, opts.context) : undefined);
      log.end();
      if (err && typeof err === "object") try { Object.defineProperty(err, "logged", { value: true, configurable: true }); } catch { /* frozen */ }
      return e;
    },
    note: (level, outcome, message, err) => entry(level, outcome, message, err),
    end() { if (ended) return; ended = true; try { fs.rmSync(file, { force: true }); } catch { /* left for the next activation */ } },
  };
  return log;
}

/** The error was logged already (RunLog.failed marks it), so an outer catch does not log it again. */
export const wasLogged = (err: unknown) => !!(err && typeof err === "object" && (err as { logged?: boolean }).logged);

const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };
/**
 * At activation: each run record whose extension host is gone (a reload, a crash, VS Code closed) is logged as interrupted at the
 * stage it had reached, then removed. A record of a live host (another window's run) is left alone.
 */
export function logInterrupted(boardDir: string, alive: (pid: number) => boolean = pidAlive): LogEntry[] {
  const dir = runsDir(boardDir), logged: LogEntry[] = [];
  let names: string[] = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { return logged; }
  for (const name of names) {
    const file = path.join(dir, name);
    let rawText: string;
    try { rawText = fs.readFileSync(file, "utf8"); } catch { continue; } // claimed/removed by another window, or momentarily busy
    let parsed: unknown;
    try { parsed = JSON.parse(rawText); } catch {
      // Avoid deleting a freshly truncated file if another build wrote non-atomically; non-empty corrupt JSON is removed immediately.
      if (!rawText) {
        try { if (Date.now() - fs.statSync(file).mtimeMs < 5_000) continue; } catch { continue; }
      }
      try { fs.rmSync(file, { force: true }); } catch { /* */ }
      continue;
    }
    if (!parsed || typeof parsed !== "object") {
      try { fs.rmSync(file, { force: true }); } catch { /* */ }
      continue;
    }
    const r = parsed as RunRecord;
    if (typeof r.pid === "number" && r.pid !== process.pid && alive(r.pid)) continue;
    if (r.pid === process.pid) continue; // this window's own run
    const claim = `${file}.${process.pid}.${++tmpSeq}.claim`;
    try { fs.renameSync(file, claim); } catch { continue; } // another window claimed or removed it first
    try {
      const started = Date.parse(r.startedAt);
      const action: Action = r.action === "finish" || r.action === "start" || r.action === "plan" ? r.action : "review";
      logged.push(appendEntry(boardDir, { level: "warn", action, outcome: "interrupted", stage: r.stage, card: r.card ?? { id: "", title: "" },
        provider: r.provider, account: r.account, model: r.model, effort: r.effort, permission: r.permission, receipt: r.receipt, file: r.file,
        ...(Number.isFinite(started) ? { durationMs: Date.now() - started } : {}),
        message: `The ${{ finish: "Finish", start: "Start", review: "review", plan: "planner" }[action]} was cut off when its window reloaded or closed (extension host ${r.pid} is gone).` }));
    } finally {
      try { fs.rmSync(claim, { force: true }); } catch { /* */ }
    }
  }
  return logged;
}
