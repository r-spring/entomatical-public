import { execFile, spawn } from "child_process";
import { createInterface } from "readline";
import * as os from "os";
import { claudeCommand, type Usage } from "./sessions";
import { programPath } from "./program";
import { tryOr } from "./util";

type NamedWindow = { utilization?: unknown; resets_at?: unknown };
type ClaudeLimits = { five_hour?: NamedWindow | null; seven_day?: NamedWindow | null; limits?: unknown };

const CLAUDE_ENV_STRIP = new Set(["CLAUDE_CONFIG_DIR", "CLAUDECODE", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ENTOMATICAL_OPERATOR_TOKEN"]);
const percent = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? v : undefined;
// Whole seconds: Claude's reset time wobbles by milliseconds between queries, which defeated the history's 15-minute dedupe.
const reset = (v: unknown) => { const ms = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : undefined; };

/** Only accept quota fields; neither credentials nor conversation data are retained. */
export function parseUsage(value: unknown): Usage {
  const limits = (value as { rate_limits?: ClaudeLimits | null } | null)?.rate_limits;
  const rows = Array.isArray(limits?.limits) ? limits.limits : [];
  // Compare account-wide meters independent of presentation order and headline selection.
  // undefined means no usable candidate; null means the candidates disagreed.
  const window = (named: NamedWindow | null | undefined, kind: string) => {
    const typed = rows.filter((r) => r?.kind === kind && r.scope == null).map((r): NamedWindow => ({ utilization: r.percent, resets_at: r.resets_at }));
    let reading: { pct: number; resets?: number } | undefined;
    for (const c of [named, ...typed]) {
      const pct = percent(c?.utilization);
      if (pct === undefined) continue;
      const resets = reset(c?.resets_at);
      if (reading && (reading.pct !== pct || (reading.resets !== undefined && resets !== undefined && reading.resets !== resets))) return null;
      reading = { pct, resets: resets ?? reading?.resets };
    }
    return reading;
  };
  const fiveHour = window(limits?.five_hour, "session"), week = window(limits?.seven_day, "weekly_all");
  // Empty and scoped-only lists explicitly replace a previous reading. A missing list or a
  // malformed meter is not evidence that the provider removed its account-wide windows.
  const validList = Array.isArray(limits?.limits) && rows.every((r) => typeof r?.kind === "string" && percent(r.percent) !== undefined);
  if (fiveHour === undefined && week === undefined && !validList) throw new Error("Claude did not report subscription usage. Try Refresh again later.");
  const weeklyOnly = week && fiveHour === undefined && limits?.five_hour == null && validList
    && rows.some((r) => r.kind === "weekly_all" && r.scope == null) && rows.every((r) => r.kind === "weekly_all" || r.kind === "weekly_scoped");
  const quotaCoverage = weeklyOnly ? "weekly-only" : !fiveHour || !week ? "incomplete" : undefined;
  const at = Date.now();
  const scoped = rows.filter((r) => r?.kind === "weekly_scoped" && percent(r.percent) !== undefined).map((r) => ({
    name: typeof r.scope?.model?.display_name === "string" && r.scope.model.display_name ? r.scope.model.display_name as string : "Model",
    pct: r.percent as number, resets: reset(r.resets_at), at,
  }));
  return {
    fiveHour: fiveHour?.pct, week: week?.pct, fiveHourResets: fiveHour?.resets, weekResets: week?.resets,
    ...(quotaCoverage && { quotaCoverage }), ...(scoped.length && { scoped }), at, source: "query",
  };
}

export interface ClaudeControlOptions<T> {
  configDir: string;
  binary: string;
  timeoutMs: number;
  signal?: AbortSignal;
  errors: { cancelled?: string; timeout: string; start: string; exit: string; write: string; refused: string };
  acceptIds: readonly string[];
  onResponse: (requestId: string, response: any, ctx: { send: (id: string, subtype: string) => void; resolve: (value: T) => void; reject: (error: Error) => void }) => void;
}

/** Runs a short-lived Claude control-protocol session (`initialize` / `get_usage`) without any inference turn. */
export function claudeControlSession<T>(opts: ClaudeControlOptions<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const { signal, errors } = opts;
    if (signal?.aborted) return reject(new Error(errors.cancelled ?? "Cancelled."));
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (CLAUDE_ENV_STRIP.has(k.toUpperCase())) delete env[k];
    if (opts.configDir) env.CLAUDE_CONFIG_DIR = opts.configDir;
    const run = claudeCommand(opts.binary, ["--print", "--input-format", "stream-json", "--output-format", "stream-json",
      "--verbose", "--safe-mode", "--no-session-persistence"], env);
    const child = spawn(run.file, run.args, { cwd: os.homedir(), env, windowsHide: true, ...(run.verbatim ? { windowsVerbatimArguments: true } : {}) });
    let done = false;
    const reader = createInterface({ input: child.stdout });
    const finish = (error?: Error, value?: T) => {
      if (done) return;
      done = true; clearTimeout(timer); signal?.removeEventListener("abort", cancel); reader.close();
      for (const s of [child.stdin, child.stdout, child.stderr]) tryOr(() => s.destroy(), undefined);
      if (process.platform === "win32" && typeof execFile === "function" && child.pid && child.exitCode === null && child.signalCode === null) {
        execFile(programPath("taskkill"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, (err) => { if (err && child.exitCode === null && child.signalCode === null) tryOr(() => child.kill(), undefined); });
      } else tryOr(() => child.kill(), undefined);
      if (error) reject(error); else resolve(value!);
    };
    const cancel = () => finish(new Error(errors.cancelled ?? "Cancelled."));
    const timer = setTimeout(() => finish(new Error(errors.timeout)), opts.timeoutMs); timer.unref?.();
    signal?.addEventListener("abort", cancel, { once: true });
    child.on("error", () => finish(new Error(errors.start)));
    child.on("exit", () => finish(new Error(errors.exit)));
    child.stdin.on("error", () => finish(new Error(errors.write)));
    child.stdout.on("error", () => finish(new Error(errors.exit)));
    child.stderr.on("error", () => { /* drained */ }); child.stderr.resume();
    const send = (id: string, subtype: string) => {
      try {
        if (child.stdin.destroyed || !child.stdin.writable) throw new Error("stdin closed");
        child.stdin.write(JSON.stringify({ type: "control_request", request_id: id, request: { subtype } }) + "\n");
      } catch { finish(new Error(errors.write)); }
    };
    reader.on("line", (line) => {
      if (done) return;
      const msg = tryOr(() => JSON.parse(line) as any, null), res = msg?.response;
      if (msg?.type !== "control_response" || !opts.acceptIds.includes(res?.request_id)) return;
      if (res.subtype !== "success") return finish(new Error(errors.refused));
      opts.onResponse(res.request_id, res.response, { send, resolve: (v) => finish(undefined, v), reject: (e) => finish(e) });
    });
    send("initialize", "initialize");
  });
}

/** Same experimental control request used by Claude's usage panel. No user prompt or inference turn. */
export function queryUsage(configDir: string, signal: AbortSignal, binary = "claude", onInitializeModels?: (rawModels: unknown) => void): Promise<Usage> {
  return claudeControlSession({
    configDir, binary, timeoutMs: 60_000, signal, acceptIds: ["initialize", "usage"],
    errors: {
      cancelled: "Usage refresh cancelled.",
      timeout: "Usage refresh timed out. Try Refresh again.",
      start: "Could not start Claude to refresh usage. Check that Claude Code is installed.",
      exit: "Claude closed before returning usage. Try signing in again.",
      write: "Claude could not receive the usage request. Try Refresh again.",
      refused: "Claude could not refresh usage. Try Refresh or sign in again; this Claude version may not support usage requests.",
    },
    onResponse(requestId, response, { send, resolve, reject }) {
      if (requestId === "initialize") {
        if (onInitializeModels && response?.models !== undefined) tryOr(() => onInitializeModels(response.models), undefined);
        return send("usage", "get_usage");
      }
      try { resolve(parseUsage(response)); } catch (error) { reject(error as Error); }
    },
  });
}
