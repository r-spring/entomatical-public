/** Provider calls for the text helpers (tool-free, or read-only for Plan first's planner), and the detached worker that runs acceptance checks. No VS Code dependency. */
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import * as crypto from "crypto";
import { isDeepStrictEqual } from "util";
import { execFile, spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "child_process";
import { readJson, saveJson, type Receipt } from "./jobs";
import { codexHomeIn, toWsl, wslCommand, WSL_PREFIX } from "./wsl";
import { acpEffortChoice, acpModelChoice, startAcp, type AcpProvider } from "./acp";
import { claudeModelId, exactModel, isExactModel, newestOf, parseModel } from "./models";
import { isTempRoot, makeTemp, tempRoot, workspaceRepo } from "./workspace";
import { codexShellEnv, programPath } from "./program";
import { claudeBinary as _claudeBinary, claudeCommand as _claudeCommand } from "./sessions";
import { CODEX_DIR, codexHomeStatus, codexStatus } from "./codex";
import { formatRefusalFor, limitOf, loginOf, parseLimitMessage, recordRefusal, recordSuccess, type LimitAccount, type LimitInfo } from "./limits";
import { errMsg, tryOr } from "./util";

export type TextModel = string;
export type TextEffort = "low" | "medium" | "high" | "xhigh" | "max";
export type HelperProvider = "claude" | "codex" | AcpProvider;
export interface AcpVia { acp: AcpProvider }
export type TextVia = string | AcpVia;
export const viaProvider = (via?: TextVia): HelperProvider => typeof via === "object" ? via.acp : via ? "codex" : "claude";
/** How a helper starts an ACP agent; tests put a fake agent here. */
export const acpHelper = { start: startAcp };

interface Job { member: string; configDir: string; codexPath: string; effort?: string; provider?: "codex" | AcpProvider; fallbackConfigDirs?: string[]; onOutput?: HelperOutput; read?: string }
/** read: read mode, for Plan first's planner (the user, 8 December 2026). */
export interface HelperOptions { read?: string }
const READ_TOOLS = ["Read", "Grep", "Glob"];
const MAX_HELPER_OUTPUT = 16 << 20;

const textAbortMessage = (signal: AbortSignal): string =>
  signal.reason && typeof signal.reason === "object" && signal.reason.name === "TimeoutError" ? "Text generation timed out." : "Text generation cancelled.";

function readToolLine(name: string, json: string): string {
  const i = tryOr<any>(() => JSON.parse(json || "{}"), {}), s = (v: unknown) => (typeof v === "string" ? v : "");
  if (name === "Read") return `Read ${s(i.file_path) || "a file"}${typeof i.offset === "number" ? ` from line ${i.offset}` : ""}`;
  if (name === "Grep") return `Searched for "${s(i.pattern)}"${s(i.path) ? ` in ${s(i.path)}` : ""}${s(i.glob) ? ` (${s(i.glob)})` : ""}`;
  return `Listed ${s(i.pattern) || "files"}${s(i.path) ? ` in ${s(i.path)}` : ""}`;
}

function withoutToolResults(event: any): { event: any; cut: number } {
  let cut = 0;
  const size = (v: unknown) => (typeof v === "string" ? v.length : JSON.stringify(v ?? "").length);
  const content = Array.isArray(event?.message?.content) ? event.message.content.map((b: any) => {
    if (b?.type !== "tool_result") return b;
    const n = size(b.content); cut += n; return { ...b, content: `[${n} characters returned to the model; not kept]` };
  }) : event?.message?.content;
  const out = { ...event, ...(event?.message ? { message: { ...event.message, content } } : {}) };
  for (const k of ["tool_use_result", "toolUseResult"]) if (out[k] !== undefined) { cut += size(out[k]); out[k] = "[not kept]"; }
  return { event: out, cut };
}

export type HelperOutput = (text: string, stream?: "thinking" | "answer") => void;

export function codexEventLine(event: any): string | undefined {
  const clip = (t: unknown) => (typeof t === "string" ? (t.length > 400 ? `${t.slice(0, 400)}…` : t) : "");
  switch (event?.type) {
    case "thread.started": return "Codex thread started.";
    case "turn.started": return "Turn started.";
    case "item.completed":
      if (event.item?.type === "agent_message" || event.item?.type === "reasoning") return undefined;
      if (event.item?.type === "error") return `Codex reported: ${clip(event.item.message ?? event.item.text ?? "")}`;
      if (event.item?.type === "command_execution" && typeof event.item.command === "string") return `Ran: ${clip(event.item.command)}`;
      return event.item?.type ? `${event.item.type} finished.` : undefined;
    case "turn.completed": { const u = event.usage || {}; return `Turn completed${typeof u.input_tokens === "number" ? ` (${u.input_tokens} input · ${u.output_tokens ?? 0} output tokens)` : ""}.`; }
    case "turn.failed": case "error": return `Codex reported: ${clip(event.error?.message ?? event.message ?? JSON.stringify(event))}`;
    default: return undefined;
  }
}

export function newestModel(models: Array<{ model: string; hidden?: boolean }>, family: "astra" | "sol" | "terra") {
  const found = newestOf("codex", family, models.filter((m) => !m.hidden).map((m) => m.model));
  if (!found) throw new Error(`The signed-in Codex CLI did not advertise a ${family} model.`);
  return found;
}

export const claudeBinary = (env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, home?: string): string => _claudeBinary(env, platform, home);
export const claudeCommand = (binary: string, args: string[], env: NodeJS.ProcessEnv) => _claudeCommand(binary, args, env);

const STRIP_WORKER_ENV = new Set(["CLAUDECODE", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_EFFORT_LEVEL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY", "ENTOMATICAL_OPERATOR_TOKEN"]);
const STRIP_ACP_ENV = new Set(["ENTOMATICAL_SESSION", "CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID"]);

function cleanEnv(strip: Set<string>, configDir = ""): NodeJS.ProcessEnv {
  const env = { ...process.env }, repo = workspaceRepo();
  for (const key of Object.keys(env)) if (strip.has(key.toUpperCase())) delete env[key];
  if (configDir) env.CLAUDE_CONFIG_DIR = configDir;
  if (repo) env.GIT_CEILING_DIRECTORIES = tempRoot(repo);
  return env;
}

export const environment = (configDir: string) => cleanEnv(STRIP_WORKER_ENV, configDir);

export function parseClaudeResponse(parsed: any, member: string, requestedModel = member) {
  const events: any[] = Array.isArray(parsed) ? parsed : [parsed], raw = events.findLast((e) => e?.type === "result");
  if (!raw) throw new Error("Claude returned no result record; inspect its saved provider output.");
  if (raw.is_error || raw.subtype !== "success") throw new Error(raw.result || raw.subtype || "Claude did not finish successfully.");
  const value = raw.structured_output ?? (typeof raw.result === "string" ? JSON.parse(raw.result) : undefined);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Claude returned no structured answer; inspect its saved provider output.");
  const models = Object.keys(raw.modelUsage || {}), exact = isExactModel("claude", member) ? member.toLowerCase() : undefined;
  if (exact) member = parseModel("claude", exact)!.family;
  const undated = (id: string) => id.toLowerCase().replace(/-\d{8}$/, "");
  const family = (m: string, name: string) => new RegExp(`^claude-(?:[0-9]+(?:-[0-9]+)*-)?${name}(?:-|$)`).test(m.toLowerCase());
  const assistants = events.filter((e) => e?.type === "assistant" && !e.error);
  if (raw.subagent_stats?.spawned > 0 || assistants.some((e) => e.parent_tool_use_id != null)) throw new Error("Claude delegated work during a helper call; the answer was not accepted.");
  const main = assistants.filter((e) => !raw.session_id || !e.session_id || e.session_id === raw.session_id);
  if (assistants.length && (!main.length || main.length !== assistants.length || main.some((e) => typeof e.message?.model !== "string" || !e.message.model))) {
    throw new Error("Claude assistant identity is missing or belongs to another session; the answer was not accepted.");
  }
  const observed = [...new Set<string>(main.map((e) => e.message?.model).filter((m): m is string => typeof m === "string"))];
  let actual: string | undefined, method: string;
  if (observed.length) {
    if (observed.length !== 1 || !family(observed[0], member)) throw new Error(`Claude answered with ${observed.join(", ")}, not the requested ${member} model.`);
    actual = observed[0]; method = "assistant-model";
    if (!models.includes(actual)) throw new Error("Claude's answer model is missing from its usage report; identity could not be reconciled.");
  } else if (models.length === 1 && family(models[0], member)) { actual = models[0]; method = "sole-usage-model"; }
  else {
    const pairs = [["input_tokens", "inputTokens"], ["output_tokens", "outputTokens"], ["cache_read_input_tokens", "cacheReadInputTokens"], ["cache_creation_input_tokens", "cacheCreationInputTokens"]];
    const valid = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
    const matched = models.filter((m) => pairs.every(([k, f]) => valid(raw.usage?.[k]) && valid(raw.modelUsage[m]?.[f]) && raw.usage[k] === raw.modelUsage[m][f]));
    if (raw.subagent_stats?.spawned !== 0 || matched.length !== 1 || !family(matched[0], member) || models.some((m) => m !== matched[0] && !family(m, "haiku"))) {
      throw new Error(`Claude's ${member} answer model could not be identified unambiguously; inspect its saved provider output.`);
    }
    actual = matched[0]; method = "main-usage-match";
  }
  if (exact ? undated(actual) !== undated(exact) : requestedModel !== member && actual !== requestedModel) throw new Error(`Claude answered with ${actual}; this ${exact ? "call" : "goal"} is pinned to ${exact ?? requestedModel}.`);
  return { value, model: actual, usage: { usage: raw.usage, modelUsage: raw.modelUsage, totalCostUsd: raw.total_cost_usd, attribution: { method, primaryModel: actual, auxiliaryModels: models.filter((m) => m !== actual) } } };
}

export interface ProviderFailure { message?: string; limited: boolean; window?: string; model?: string; resetsAt?: number; until?: number; untilKnown?: boolean; }

export function providerFailure(stdout: string, stderr: string, claude: boolean, parsedClaude?: unknown): ProviderFailure {
  let message: string | undefined, limited = false, resetsAt: number | undefined;
  if (claude) {
    const parsed = parsedClaude !== undefined ? parsedClaude : tryOr(() => JSON.parse(stdout), []);
    for (const e of (Array.isArray(parsed) ? parsed : [parsed])) {
      if (e?.type === "rate_limit_event" && e.rate_limit_info?.status === "rejected") {
        limited = true;
        if (typeof e.rate_limit_info.resetsAt === "number" && Number.isFinite(e.rate_limit_info.resetsAt) && e.rate_limit_info.resetsAt > 0) resetsAt = e.rate_limit_info.resetsAt;
      }
      if (e?.type === "assistant" && e.error === "rate_limit") limited = true;
      if (e?.type === "result" && (e.is_error || e.api_error_status)) { if (typeof e.result === "string" && e.result.trim()) message = e.result.trim(); if (e.api_error_status === 429) limited = true; }
    }
  } else {
    for (const line of stdout.split("\n").filter(Boolean)) {
      const e = tryOr<any>(() => JSON.parse(line), null), m = e?.error?.message ?? (e?.type === "error" ? e.message : undefined);
      if (typeof m === "string" && m.trim()) message = m.trim();
    }
  }
  const finalMessage = message ?? (stderr.trim().split("\n").filter(Boolean).at(-1) || undefined);
  const parsed = parseLimitMessage(claude ? "claude" : "codex", finalMessage, { resetsAt, errorCode: limited ? "rate_limit" : undefined });
  return parsed ? { message: finalMessage, limited: true, window: parsed.window, ...(parsed.model ? { model: parsed.model } : {}), ...(resetsAt !== undefined ? { resetsAt } : {}), ...(parsed.until !== undefined ? { until: parsed.until } : {}), untilKnown: parsed.untilKnown } : { message: finalMessage, limited: false };
}

const accountLabel = (configDir: string) => (configDir ? path.basename(configDir) : "~/.claude");

function completedCodexAnswer(stdout: string, stderr = "") {
  let pending: string | undefined, error: string | undefined, completed: { text?: string; usage: unknown } | undefined;
  const stopped = (line: string) => { const f = providerFailure(line, stderr, false); return Object.assign(new Error(`Codex stopped: ${f.message || line}`), { limited: f.limited, reason: f.message, failure: f }); };
  for (const line of stdout.split("\n")) {
    const e = tryOr<any>(() => JSON.parse(line), null);
    if (!e) continue;
    if (e.type === "thread.started" || e.type === "turn.started") { pending = undefined; completed = undefined; error = undefined; }
    else if (e.type === "item.completed" && e.item?.type === "agent_message") { pending = e.item.text; completed = undefined; }
    else if (e.type === "turn.completed") { completed = { text: pending, usage: e.usage }; pending = undefined; }
    else if (e.type === "turn.failed") throw stopped(line);
    else if (e.type === "error") error = line;
  }
  if (!completed) throw error ? stopped(error) : new Error("Codex exited without a completed turn.");
  const value = completed.text ? tryOr(() => JSON.parse(completed.text!), null) : null;
  if (value) return { value, text: completed.text!, usage: completed.usage };
  throw new Error("Codex returned no structured answer.");
}

export function insideRepository(dir: string): boolean {
  for (let d = path.resolve(dir); ;) {
    if (fs.existsSync(path.join(d, ".git"))) return true;
    if (isTempRoot(d)) return false;
    const up = path.dirname(d);
    if (up === d) return false;
    d = up;
  }
}

export function neutralExecutionDir(): { dir: string; outsideRepository: boolean } {
  // Inside the open workspace (the user, 13 November 2026): <repo>/.entomatical/tmp/helpers, where git stops at the temp root's marker.
  const repo = workspaceRepo();
  if (repo) { const dir = makeTemp("helpers", repo); return { dir, outsideRepository: !insideRepository(dir) }; }
  for (const base of [os.tmpdir(), path.join(os.homedir(), ".entomatical", "helper-cwd")]) {
    const res = tryOr(() => {
      fs.mkdirSync(base, { recursive: true });
      return !insideRepository(base) ? { dir: fs.mkdtempSync(path.join(base, "entomatical-helper-")), outsideRepository: true } : undefined;
    }, undefined);
    if (res) return res;
  }
  return { dir: fs.mkdtempSync(path.join(os.tmpdir(), "entomatical-helper-")), outsideRepository: false };
}

export function helperInputKey(input: { provider: HelperProvider; model: string; effort: string; prompt: string; schema: unknown }): string {
  return crypto.createHash("sha256").update(JSON.stringify([input.provider, input.model, input.effort, input.prompt, input.schema])).digest("hex");
}

export interface HelperAttempt {
  n: number; provider: HelperProvider; account: string; model: string; effort: string; stream: boolean;
  executable: string; argv: string[]; cwd: string; wslCd: string | null; cwdOutsideRepository: boolean;
  startedAt: string; endedAt: string | null; elapsedMs: number | null;
  outcome: "running" | "answered" | "limited" | "failed" | "cancelled" | "no-stream";
  exitCode: number | null; error: string | null;
  reported: { model: string | null; cwd: string | null; version: string | null };
  usage: unknown; costUsd: number | null; providerOutput: string | null;
}

interface CallResult {
  value: any; model: string; usage: unknown; elapsedMs: number; recoveredSavedOutput?: boolean; configDir?: string; note?: string;
  attempts?: HelperAttempt[]; durationMs?: number; inputKey?: string;
}

function killChildTree(child: ChildProcess, posixGroupId?: number, graceMs?: number): NodeJS.Timeout | undefined {
  if (process.platform === "win32") {
    if (child.pid) {
      const pid = child.pid;
      const fallbackTree = () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const ps = `$p=${pid};$q=New-Object System.Collections.Generic.Queue[int];$q.Enqueue($p);$seen=New-Object System.Collections.Generic.HashSet[int];while($q.Count -gt 0){$cur=$q.Dequeue();if($seen.Add($cur)){Get-CimInstance Win32_Process -Filter ('ParentProcessId='+$cur) -ErrorAction SilentlyContinue|ForEach-Object{$q.Enqueue([int]$_.ProcessId)}}};$seen|ForEach-Object{Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue}`;
        execFile(programPath("powershell"), ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true, timeout: 8_000 }, () => {
          if (child.exitCode === null && child.signalCode === null) tryOr(() => child.kill(), undefined);
        });
      };
      const tk = programPath("taskkill");
      const sysTk = process.env.SystemRoot ? path.join(process.env.SystemRoot, "System32", "taskkill.exe") : "";
      execFile(tk, ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, (err) => {
        if (!err || (child.exitCode !== null || child.signalCode !== null)) return;
        if (sysTk && sysTk.toLowerCase() !== tk.toLowerCase() && fs.existsSync(sysTk)) {
          execFile(sysTk, ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, (err2) => { if (err2) fallbackTree(); });
        } else fallbackTree();
      });
    } else if (child.exitCode === null && child.signalCode === null) tryOr(() => child.kill(), undefined);
    return undefined;
  }
  const pid = posixGroupId ?? child.pid;
  const sig = graceMs ? "SIGTERM" : "SIGKILL";
  if (!pid) { tryOr(() => child.kill(sig), undefined); return undefined; }
  try { process.kill(-pid, sig); } catch { tryOr(() => child.kill(sig), undefined); }
  if (!graceMs) return undefined;
  const timer = setTimeout(() => {
    try { process.kill(-pid, "SIGKILL"); } catch { tryOr(() => child.kill("SIGKILL"), undefined); }
  }, graceMs);
  timer.unref?.();
  return timer;
}

async function call(job: Job, dir: string, model: string, prompt: string, schema: unknown, signal: AbortSignal): Promise<CallResult> {
  const key = "text", output = path.join(dir, `${key}.result.json`);
  const provider: HelperProvider = job.provider ?? "claude", claude = provider === "claude", acp = provider === "grok" || provider === "antigravity";
  const effort = job.effort || (acp ? "" : "medium"), read = acp ? undefined : job.read;
  const inputKey = helperInputKey({ provider, model, effort, prompt, schema });
  const inputFile = path.join(dir, `${key}.input.json`), providerOutput = path.join(dir, `${key}.provider-output.jsonl`);
  const sameInput = () => tryOr(() => readJson<{ inputKey?: string }>(inputFile).inputKey === inputKey, false);
  const aside = (file: string) => fs.renameSync(file, file.replace(/(\.[a-z]+)$/, `-${Date.now()}$1`));

  if (fs.existsSync(output)) {
    const saved = tryOr(() => readJson<CallResult | null>(output), null);
    if (saved && typeof saved === "object" && saved.inputKey === inputKey) {
      if (provider !== "codex") return saved;
      const attempt = saved.attempts?.at(-1);
      if (sameInput() && attempt?.outcome === "answered" && attempt.exitCode === 0) {
        try {
          if (isDeepStrictEqual(completedCodexAnswer(fs.readFileSync(providerOutput, "utf8")).value, saved.value)) return saved;
        } catch { /* missing or incomplete evidence: retry */ }
      }
      if (fs.existsSync(providerOutput)) aside(providerOutput);
    }
    aside(output);
  }
  if (claude && fs.existsSync(providerOutput) && !sameInput()) aside(providerOutput);
  if (claude && fs.existsSync(providerOutput)) {
    let recoveredResult: CallResult | undefined;
    try {
      const parsed = readJson<any>(providerOutput), recovered = parseClaudeResponse(parsed, job.member, model);
      const raw = Array.isArray(parsed) ? parsed.findLast((event) => event?.type === "result") : parsed;
      recoveredResult = { ...recovered, elapsedMs: typeof raw.duration_ms === "number" ? raw.duration_ms : 0, recoveredSavedOutput: true, attempts: [], durationMs: 0, inputKey };
    } catch { /* retry */ }
    if (recoveredResult) { saveJson(output, recoveredResult); job.onOutput?.("Reused the answer saved by an earlier run of this call."); return recoveredResult; }
    fs.copyFileSync(providerOutput, path.join(dir, `${key}.provider-output-${Date.now()}.jsonl`));
  }

  const schemaFile = path.join(dir, `${key}.schema.json`);
  saveJson(schemaFile, schema);
  saveJson(inputFile, { inputKey, provider, model, effort, at: new Date().toISOString() });

  const attempts: HelperAttempt[] = [], operationStarted = Date.now(), out = job.onOutput;
  const recordLimit = (p: HelperProvider, acct: LimitAccount, info: { model?: string; window?: string; until?: number; untilKnown?: boolean; message?: string }) =>
    tryOr(() => recordRefusal({ provider: p, login: loginOf(acct), model: info.model, window: info.window, until: info.until, untilKnown: info.untilKnown, at: Date.now(), source: `helper:${job.member}`, message: info.message }), undefined);
  const recordOk = (p: HelperProvider, acct: LimitAccount, actualModel: string | undefined, started: number) =>
    tryOr(() => recordSuccess({ provider: p, login: loginOf(acct), model: actualModel, at: started, kind: "stop" }), undefined);

  /** Shared execution plumbing for CLI (`attempt`) and ACP (`acpAttempt`): record, temp dir cleanup, abort, and telemetry. */
  const createAttempt = (p: HelperProvider, account: string, stream: boolean, executable: string, argv: string[], started: number, cwdInfo: { cwd: string; wslCd: string | null; cwdOutsideRepository: boolean; exec?: { dir: string } }) => {
    const record: HelperAttempt = {
      n: attempts.length + 1, provider: p, account, model, effort, stream, executable, argv, cwd: cwdInfo.cwd, wslCd: cwdInfo.wslCd, cwdOutsideRepository: cwdInfo.cwdOutsideRepository,
      startedAt: new Date(started).toISOString(), endedAt: null, elapsedMs: null, outcome: "running", exitCode: null, error: null,
      reported: { model: null, cwd: null, version: null }, usage: null, costUsd: null, providerOutput: null,
    };
    attempts.push(record);
    let cleanup: Promise<void> | undefined;
    const removeExec = () => cleanup ??= cwdInfo.exec ? fs.promises.rm(cwdInfo.exec.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined) : Promise.resolve();
    const end = (outcome: HelperAttempt["outcome"], error?: unknown) => {
      if (record.outcome !== "running") return;
      record.outcome = outcome; record.endedAt = new Date().toISOString(); record.elapsedMs = Date.now() - started;
      if (error !== undefined) record.error = errMsg(error);
    };
    const keepCopy = async () => {
      if (!record.providerOutput) return;
      const copyName = `${key}.attempt-${record.n}.provider-output.jsonl`;
      try { await fs.promises.copyFile(providerOutput, path.join(dir, copyName)); record.providerOutput = copyName; } catch { /* evidence only */ }
    };
    const saveOutput = async (content: string) => { await fs.promises.writeFile(providerOutput, content); record.providerOutput = path.basename(providerOutput); };
    const settleSuccess = (acct: LimitAccount, actualModel: string | undefined, answerLabel: string, value: unknown, usage: unknown): CallResult => {
      end("answered"); recordOk(p, acct, actualModel, started);
      out?.(`${answerLabel} answered after ${Math.round((Date.now() - started) / 1000)} s.`);
      return { value, model: actualModel ?? model, usage, elapsedMs: Date.now() - started };
    };
    const bindAbort = (onCancel: () => void) => {
      const fn = () => { end("cancelled", textAbortMessage(signal)); onCancel(); };
      signal.addEventListener("abort", fn, { once: true });
      return () => signal.removeEventListener("abort", fn);
    };
    return { record, removeExec, end, keepCopy, saveOutput, settleSuccess, bindAbort };
  };

  const finishCall = (partial: CallResult, configDir = job.configDir): CallResult => {
    const answered: CallResult = { ...partial, configDir, attempts, durationMs: Date.now() - operationStarted, inputKey };
    saveJson(output, answered);
    return answered;
  };
  const wrapAttemptErr = (e: unknown, overrides?: Record<string, unknown>) =>
    Object.assign(e instanceof Error ? e : new Error(String(e)), { attempts, durationMs: Date.now() - operationStarted, ...overrides });

  if (acp) {
    try { return finishCall(await acpAttempt(provider as AcpProvider)); }
    catch (e) { throw wrapAttemptErr(e); }
  }

  const binary = claude ? claudeBinary() : job.codexPath, wslDistro = !claude && job.codexPath.startsWith(WSL_PREFIX) ? job.codexPath.slice(WSL_PREFIX.length) : undefined;
  const argsFor = (stream: boolean) => claude
    // The full id, not the alias (models.ts CLAUDE_MODEL_IDS, the user, 17 November 2026); the answer is still checked against the family.
    ? ["--print", "--model", exactModel("claude", claudeModelId(model)), "--effort", effort,
      ...(stream ? ["--output-format", "stream-json", "--include-partial-messages", "--thinking-display", "summarized"] : ["--output-format", "json"]),
      "--verbose", "--name", `Entomatical ${job.member} ${key}`, "--json-schema", JSON.stringify(schema), "--settings", JSON.stringify({ fallbackModel: [], switchModelsOnFlag: false }),
      "--safe-mode", "--strict-mcp-config", ...(read ? ["--tools", READ_TOOLS.join(","), "--allowedTools", READ_TOOLS.join(","), "--restricted"] : ["--tools", ""]), "--no-session-persistence", "--permission-mode", "dontAsk"]
    : ["exec", "--ignore-user-config", "--ignore-rules", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only",
      "--model", exactModel("codex", model), "--json", "--output-schema", wslDistro ? toWsl(schemaFile, wslDistro) : schemaFile, "--color", "never",
      ...(read ? [] : ["--disable", "shell_tool"]), "--disable", "multi_agent", "--disable", "apps", "--disable", "plugins", "--disable", "goals",
      "-c", "web_search=\"disabled\"", "-c", `model_reasoning_effort=${JSON.stringify(effort)}`, "-c", "approval_policy=\"never\"",
      // No AGENTS.md from the cwd or its parents: a repository's (20.5 KB in sample-project) went to the model unseen and uncapped (F20-2, 3482f4's review).
      "-c", "project_doc_max_bytes=0", ...(stream ? ["-c", "model_reasoning_summary=\"detailed\""] : []), "-"];

  let streaming = !!out, skippedLimit: { label: string; limit: LimitInfo } | undefined;
  const accounts = claude ? [job.configDir, ...(job.fallbackConfigDirs ?? []).filter((d) => d !== job.configDir)] : [job.configDir];
  const limitedOn: string[] = [], runnableAccounts: string[] = [];
  const codexHomeDir = !claude && !wslDistro ? job.configDir : "";
  const codexEmail = !claude ? (codexHomeDir ? codexHomeStatus(codexHomeDir) : codexStatus())?.email : undefined;
  const codexDir = wslDistro ? codexHomeIn(wslDistro) : (codexHomeDir || process.env.CODEX_HOME || CODEX_DIR);
  const limitAcct = (d: string): LimitAccount => claude
    ? { name: accountLabel(d), provider: "claude", configDir: d }
    : { name: codexEmail ? `Codex · ${codexEmail}${codexHomeDir ? ` (${path.basename(codexHomeDir)})` : ""}` : "Codex", provider: "codex", configDir: codexDir, ...(codexEmail ? { email: codexEmail } : {}) };

  const runLabel = (d: string) => claude ? accountLabel(d) : d ? path.basename(d) : "Codex";
  for (const configDir of accounts) {
    const hit = limitOf(limitAcct(configDir), claude ? model : undefined);
    if (hit) {
      const lbl = runLabel(configDir);
      limitedOn.push(lbl); skippedLimit ??= { label: lbl, limit: hit };
      if (claude) out?.(`Skipping ${lbl} (${hit.window}); trying the next signed-in account.`);
    } else runnableAccounts.push(configDir);
  }
  if (!runnableAccounts.length && skippedLimit) {
    const reason = formatRefusalFor(skippedLimit.label, skippedLimit.limit, skippedLimit.limit.model ? model : undefined);
    throw wrapAttemptErr(new Error(claude ? `Every signed-in Claude account hit a usage limit (${limitedOn.join(", ")}). ${reason}` : reason), { limited: true, allLimited: true, accounts: limitedOn, reason });
  }

  for (const configDir of runnableAccounts) {
    try {
      const run = await attemptOnce(configDir);
      return finishCall({ ...run, ...(limitedOn.length ? { note: `${limitedOn.join(", ")} hit a usage limit, so ${runLabel(configDir)} answered instead.` } : {}) }, configDir);
    } catch (e) {
      const limited = !!(e as { limited?: boolean }).limited;
      if (!limited || configDir === runnableAccounts.at(-1)) {
        const labels = [...limitedOn, runLabel(configDir)], reason = errMsg(e);
        const message = !limitedOn.length ? undefined : limited ? `Every signed-in Claude account hit a usage limit (${labels.join(", ")}). ${reason}` : `${limitedOn.join(", ")} hit a usage limit; ${runLabel(configDir)} then failed: ${reason}`;
        throw wrapAttemptErr(message ? new Error(message) : e, { allLimited: limited, accounts: labels, reason: (e as { reason?: string }).reason, ...(message ? { cause: e } : {}) });
      }
      limitedOn.push(runLabel(configDir));
      out?.(`${runLabel(configDir)} hit a usage limit; trying the next signed-in account.`);
    }
  }
  throw new Error("No runnable account.");

  async function attemptOnce(configDir: string) {
    try { return await attempt(configDir, streaming); }
    catch (e) { if (!(e as { noStream?: boolean }).noStream) throw e; streaming = false; out?.("This CLI cannot stream its output; running again without live output."); return attempt(configDir, false); }
  }

  function attempt(configDir: string, stream: boolean) {
    const args = argsFor(stream), started = Date.now();
    return new Promise<CallResult>((resolve, reject) => {
      if (signal.aborted) return reject(new Error(textAbortMessage(signal)));
      out?.(`${claude ? "Claude" : "Codex"} ${model} · ${effort} effort started on ${claude ? accountLabel(configDir) : "the Codex account"}.`);
      const agents = claude ? undefined : codexAgentsNote(wslDistro, codexHomeDir);
      if (agents) out?.(agents);
      if (read) out?.(claude ? `It may read files in ${read} with Read, Grep and Glob. It has no tool that writes or runs a command.` : `It may run commands in ${read} in Codex's read-only sandbox. It cannot write there.`);
      const exec = read ? undefined : neutralExecutionDir(), cwd = read ?? exec!.dir;
      const baseEnv = claude ? environment(configDir) : { ...environment(""), ...(codexHomeDir ? { CODEX_HOME: codexHomeDir } : {}) }, spawnEnv = wslDistro ? { ...baseEnv, WSL_UTF8: "1" } : !claude ? codexShellEnv(baseEnv) : baseEnv;
      let run: { file: string; args: string[]; verbatim?: true }, child: ChildProcessWithoutNullStreams, ctx: ReturnType<typeof createAttempt> | undefined;
      try {
        run = wslDistro ? wslCommand({ distro: wslDistro }, args, cwd) : claude ? claudeCommand(binary, args, spawnEnv) : { file: binary, args };
        const mask = (xs: string[]) => xs.map((a, i) => (xs[i - 1] === "--json-schema" ? `<${path.basename(schemaFile)}>` : a));
        const shownArgs = run.verbatim && claude ? claudeCommand(binary, mask(args), spawnEnv).args : mask(run.args);
        ctx = createAttempt(claude ? "claude" : "codex", claude ? accountLabel(configDir) : "the Codex account", stream, run.file, shownArgs, started, { cwd, wslCd: wslDistro ? cwd : null, cwdOutsideRepository: read ? !insideRepository(read) : exec!.outsideRepository, exec });
        child = spawn(run.file, run.args, { cwd, env: spawnEnv, windowsHide: true, detached: process.platform !== "win32", ...(run.verbatim ? { windowsVerbatimArguments: true } : {}) });
      } catch (e) {
        void (ctx ? ctx.removeExec() : exec ? fs.promises.rm(exec.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined) : Promise.resolve()).then(() => reject(e));
        return;
      }
      const { record, removeExec, end, keepCopy, saveOutput, settleSuccess, bindAbort } = ctx;
      child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
      let killTimer: NodeJS.Timeout | undefined;
      const clearKillTimer = () => { if (killTimer) { clearTimeout(killTimer); killTimer = undefined; } };
      const kill = () => { if (!killTimer) killTimer = killChildTree(child, undefined, 2_000); };
      const unbindAbort = bindAbort(() => { kill(); reject(new Error(textAbortMessage(signal))); });

      let stdout = "", stderr = "", partial = "", eventsBytes = 0, outputOverflow = false, unkept = 0;
      const events: unknown[] = [], blocks: Record<number, string> = {}, tools: Record<number, { name: string; json: string }> = {};
      const tripOverflow = () => { if (!outputOverflow) { outputOverflow = true; partial = ""; kill(); } };
      const take = (line: string) => {
        let e = tryOr<any>(() => JSON.parse(line), null);
        if (!e) return;
        if (!claude) {
          if (!out) return;
          if (e.type === "item.completed" && e.item?.type === "reasoning" && typeof e.item.text === "string") out(`${e.item.text.trim()}\n\n`, "thinking");
          else { const shown = codexEventLine(e); if (shown) out(shown); }
          return;
        }
        if (e.type !== "stream_event") {
          let size = line.length;
          if (read && e.type === "user") { const kept = withoutToolResults(e); if (kept.cut) { unkept += kept.cut; e = kept.event; size = JSON.stringify(e).length; } }
          if ((eventsBytes += size) > MAX_HELPER_OUTPUT) return tripOverflow();
          events.push(e); return;
        }
        const d = e.event;
        if (!out || e.parent_tool_use_id != null || !d) return;
        if (d.type === "content_block_start") { blocks[d.index] = d.content_block?.type; if (read && d.content_block?.type === "tool_use" && READ_TOOLS.includes(d.content_block.name)) tools[d.index] = { name: d.content_block.name, json: "" }; }
        else if (d.type === "content_block_stop") { if (blocks[d.index] === "thinking") out("\n\n", "thinking"); const t = tools[d.index]; if (t) { delete tools[d.index]; out(readToolLine(t.name, t.json)); } }
        else if (d.type === "content_block_delta") {
          if (d.delta?.type === "thinking_delta" && typeof d.delta.thinking === "string") out(d.delta.thinking, "thinking");
          else if (d.delta?.type === "text_delta" && typeof d.delta.text === "string") out(d.delta.text, "answer");
          else if (d.delta?.type === "input_json_delta" && typeof d.delta.partial_json === "string") { const t = tools[d.index]; if (t) t.json += d.delta.partial_json; else out(d.delta.partial_json, "answer"); }
        }
      };

      child.stdout.on("data", (data: Buffer | string) => {
        if (outputOverflow) return;
        const text = data.toString();
        if (!claude || !stream) { if (stdout.length + text.length > MAX_HELPER_OUTPUT) return tripOverflow(); stdout += text; }
        if (claude && !stream) return;
        if (partial.length + text.length > MAX_HELPER_OUTPUT) { const nl = text.indexOf("\n"); if (nl < 0 || partial.length + nl > MAX_HELPER_OUTPUT) return tripOverflow(); }
        const lines = (partial + text).split("\n"); partial = lines.pop() ?? "";
        if (partial.length > MAX_HELPER_OUTPUT) return tripOverflow();
        for (const l of lines) { if (l.length > MAX_HELPER_OUTPUT) return tripOverflow(); if (!outputOverflow) take(l); }
      });
      child.stderr.on("data", (data: Buffer | string) => {
        const text = String(data).replace(/\0/g, ""); stderr = (stderr + text).slice(-4000);
        for (const l of text.split("\n")) if (l.trim()) out?.(`stderr: ${l.trim().slice(0, 400)}`);
      });
      const failEarly = (e: Error, doKill = false) => { unbindAbort(); clearKillTimer(); end("failed", e); if (doKill) kill(); void removeExec().then(() => reject(e)); };
      child.on("error", (e: Error) => failEarly(e));
      child.stdin.on("error", (e: NodeJS.ErrnoException) => { if (e.code !== "EPIPE" && e.code !== "ERR_STREAM_DESTROYED" && e.code !== "EOF") failEarly(e, true); });
      child.on("close", async (code: number | null) => {
        unbindAbort(); clearKillTimer(); await removeExec(); record.exitCode = code;
        try {
          if (outputOverflow) throw new Error("Provider output exceeded the 16 MiB safety limit.");
          if (partial && (stream || !claude)) { take(partial); partial = ""; }
          if (outputOverflow) throw new Error("Provider output exceeded the 16 MiB safety limit.");
          if (claude && stream) stdout = JSON.stringify(events);
          if (unkept) out?.(`The files it read (${unkept.toLocaleString("en")} characters) went to the model and are not kept in the saved output.`);
          await saveOutput(stdout);
          const parsedClaude = claude ? (stream ? events : tryOr(() => JSON.parse(stdout), undefined)) : undefined;
          Object.assign(record, providerTelemetry(stdout, claude, parsedClaude));
          if (code !== 0 && claude && stream && /unknown option|unrecognized|thinking-display|include-partial-messages/i.test(stderr)) {
            end("no-stream", "This Claude CLI does not support streamed output."); throw Object.assign(new Error("This Claude CLI does not support streamed output."), { noStream: true });
          }
          if (code !== 0) {
            const f = providerFailure(stdout, stderr, claude, parsedClaude);
            if (f.limited) recordLimit(claude ? "claude" : "codex", limitAcct(configDir), f);
            throw Object.assign(new Error(`${claude ? "Claude" : "Codex"} on ${claude ? accountLabel(configDir) : "the Codex account"} stopped (exit ${code}): ${f.message || "it gave no reason; check its sign-in and model access"}`), { limited: f.limited, reason: f.message, exitCode: code, stderrTail: stderr.slice(-2048) });
          }
          let value: any, actual = model, usage: unknown;
          if (claude) {
            let answer;
            try { answer = parseClaudeResponse(parsedClaude !== undefined ? parsedClaude : JSON.parse(stdout), job.member, model); }
            catch (e) {
              const f = providerFailure(stdout, stderr, true, parsedClaude);
              if (f.limited) { recordLimit("claude", limitAcct(configDir), f); throw Object.assign(new Error(`Claude on ${accountLabel(configDir)} hit a usage limit: ${f.message || e}`), { limited: true, reason: f.message }); }
              throw e;
            }
            value = answer.value; actual = answer.model; usage = answer.usage;
          } else {
            let answer;
            try { answer = completedCodexAnswer(stdout, stderr); }
            catch (e) {
              const f = (e as { failure?: ProviderFailure }).failure;
              if (f?.limited) recordLimit("codex", limitAcct(configDir), f);
              throw e;
            }
            value = answer.value; usage = answer.usage;
            if (record.outcome === "running") { out?.(answer.text, "answer"); out?.("Answer received."); }
          }
          if (record.outcome === "cancelled") { await keepCopy(); return; }
          resolve(settleSuccess(limitAcct(configDir), claude ? actual : undefined, actual, value, usage));
        } catch (e) { end((e as { limited?: boolean }).limited ? "limited" : "failed", e); await keepCopy(); reject(e); }
      });
      child.stdin.end(prompt);
    });
  }

  async function acpAttempt(provider: AcpProvider): Promise<CallResult> {
    const name = provider === "grok" ? "Grok" : "Antigravity", started = Date.now(), account = provider === "grok" ? accountLabel(job.configDir) : "the shared Antigravity sign-in";
    const acct: LimitAccount = { name: account, provider, configDir: job.configDir }, existingLimit = limitOf(acct, model || undefined);
    if (existingLimit) throw Object.assign(new Error(formatRefusalFor(account, existingLimit, existingLimit.model ? model : undefined)), { limited: true, allLimited: true });
    if (signal.aborted) throw new Error(textAbortMessage(signal));
    const exec = neutralExecutionDir();
    const { record, removeExec, end, saveOutput, settleSuccess, bindAbort } = createAttempt(provider, account, !!out, provider === "grok" ? "grok" : "agy", provider === "grok" ? ["agent", "stdio"] : ["acp"], started, { cwd: exec.dir, wslCd: null, cwdOutsideRepository: exec.outsideRepository, exec });
    out?.(`${name} ${model || "(its default model)"} · ${effort || "its default"} effort started on ${account}.`);
    let answer = "", stopReason: string | undefined, overflowed = false, session: ReturnType<typeof startAcp> | undefined, unbindAbort = () => {};
    let toolUsed: (t: string) => void = () => {}, failOutput: (e: Error) => void = () => {};
    const usedTool = new Promise<never>((_, rej) => { toolUsed = (t) => rej(new Error(`${name} on ${account} ran a tool (${t}); helpers use no tools, so the answer was discarded. Turn off the agent's preapproved tools or use another account.`)); failOutput = rej; });
    usedTool.catch(() => {});
    const sent = `Reply with only one JSON object, and no other text, that matches this JSON Schema:\n${JSON.stringify(schema)}\n\n${prompt}`;
    try {
      session = acpHelper.start(provider, exec.dir, job.configDir || undefined, (u) => {
        const text = typeof u?.content?.text === "string" && u.content.type === "text" ? u.content.text : undefined;
        if (u?.sessionUpdate === "tool_call" || u?.sessionUpdate === "tool_call_update") {
          const title = String(u.title ?? u.kind ?? u.toolCallId ?? "a tool");
          out?.(`${name} ran a tool (${title}); helpers use no tools, so the turn is cancelled.`); tryOr(() => session?.cancel(), undefined); toolUsed(title);
        } else if (u?.sessionUpdate === "agent_message_chunk" && text !== undefined && !overflowed) {
          if (answer.length + text.length > MAX_HELPER_OUTPUT) { overflowed = true; tryOr(() => session?.cancel(), undefined); return failOutput(new Error("Helper response exceeded 16 MiB output cap and was stopped.")); }
          answer += text; out?.(text, "answer");
        } else if (u?.sessionUpdate === "agent_thought_chunk" && text !== undefined) out?.(text, "thinking");
      }, async () => { out?.(`${name} asked to use a tool; refused, as helpers use no tools.`); return undefined; }, cleanEnv(STRIP_ACP_ENV));
      const s = session, cancelled = new Promise<never>((_, rej) => { unbindAbort = bindAbort(() => { tryOr(() => s.cancel(), undefined); rej(new Error(textAbortMessage(signal))); }); });
      cancelled.catch(() => {});
      const turn = async () => {
        await s.open(exec.dir);
        // The model first: a model change may change the thought levels on offer. Always an exact id (the user, 17 November 2026).
        const pick = acpModelChoice(provider, s.options(), model || undefined, `${name} on ${account}`);
        await s.configure(pick.option.id, pick.value);
        if (effort) await s.configure(acpEffortChoice(s.options(), effort, `${name} on ${account}`).id, effort);
        record.reported.model = s.options().find((o) => o.category === "model")?.currentValue ?? null;
        stopReason = await s.prompt(sent);
      };
      await Promise.race([turn(), cancelled, usedTool]);
    } catch (e) {
      const msg = errMsg(e), parsed = parseLimitMessage(provider, msg);
      if (parsed) recordLimit(provider, acct, { ...parsed, message: msg });
      end(parsed ? "limited" : "failed", e);
      throw e instanceof Error && /^(Agent exited|Agent did not initialize)/.test(e.message) ? new Error(`${name} on ${account} stopped: ${e.message} Check its sign-in.`) : e;
    } finally {
      unbindAbort(); tryOr(() => session?.close(), undefined); await removeExec();
      try { await saveOutput(JSON.stringify({ provider, stopReason: stopReason ?? null, answer }) + "\n"); } catch { /* evidence only */ }
    }
    if (stopReason !== "end_turn") { const e = new Error(`${name} on ${account} ended its turn with ${stopReason ?? "no outcome"}, not an answer.`); end("failed", e); throw e; }
    const value = jsonAnswer(answer);
    if (!value) { const e = new Error(`${name} returned no structured answer; inspect its saved provider output.`); end("failed", e); throw e; }
    const actual = record.reported.model ?? model;
    return { ...settleSuccess(acct, actual || undefined, actual || name, value, null), model: actual };
  }
}

export function jsonAnswer(text: string): Record<string, unknown> | undefined {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1];
  for (const c of [text.trim(), fenced?.trim(), text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)]) {
    const v = c ? tryOr(() => JSON.parse(c), null) : null;
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  }
  return undefined;
}

function providerTelemetry(stdout: string, claude: boolean, parsedClaude?: unknown): Pick<HelperAttempt, "reported" | "usage" | "costUsd"> {
  const reported: HelperAttempt["reported"] = { model: null, cwd: null, version: null };
  let usage: unknown = null, costUsd: number | null = null;
  try {
    if (claude) {
      const parsed = parsedClaude !== undefined ? parsedClaude : JSON.parse(stdout), events: any[] = Array.isArray(parsed) ? parsed : [parsed];
      const init = events.find((e) => e?.type === "system" && e.subtype === "init"), res = events.findLast((e) => e?.type === "result");
      if (typeof init?.cwd === "string") reported.cwd = init.cwd;
      if (typeof init?.claude_code_version === "string") reported.version = init.claude_code_version;
      const models = [...new Set(events.filter((e) => e?.type === "assistant" && typeof e.message?.model === "string").map((e) => e.message.model))];
      if (models.length === 1) reported.model = models[0] as string;
      if (res) { usage = res.usage ?? null; costUsd = typeof res.total_cost_usd === "number" ? res.total_cost_usd : null; }
    } else for (const l of stdout.split("\n").filter(Boolean)) { const e = tryOr<any>(() => JSON.parse(l), null); if (e?.type === "turn.completed") usage = e.usage ?? null; }
  } catch { /* unparseable */ }
  return { reported, usage, costUsd };
}

export function textCall(dir: string, model: string, configDir: string, prompt: string, schema: unknown, signal: AbortSignal, effort?: string, via?: TextVia, fallbackConfigDirs: string[] = [], onOutput?: HelperOutput, options: HelperOptions = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const provider = viaProvider(via);
  return call({ member: model, effort, configDir, codexPath: typeof via === "string" ? via : "", provider: provider === "claude" ? undefined : provider, fallbackConfigDirs: provider === "claude" ? fallbackConfigDirs : [], onOutput, read: options.read }, dir, model, prompt, schema, signal);
}

export function codexAgentsNote(wslDistro?: string, home?: string): string | undefined {
  home ||= wslDistro ? codexHomeIn(wslDistro) : process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  return home ? tryOr(() => { const f = path.join(home!, "AGENTS.md"), sz = fs.statSync(f).size; return sz > 0 ? `Codex also reads ${wslDistro ? toWsl(f, wslDistro) : f} (${sz} bytes), which is not shown under What was sent.` : undefined; }, undefined) : undefined;
}

export async function textJob(dir: string, model: string, configDir: string, prompt: string, schema: unknown, signal: AbortSignal, effort?: string, codexPath?: TextVia, fallbackConfigDirs: string[] = [], onOutput?: HelperOutput, options: HelperOptions = {}) {
  const run = (m: string) => textCall(dir, m, configDir, prompt, schema, signal, effort, codexPath, fallbackConfigDirs, onOutput, options);
  try { return await run(model); }
  catch (e) {
    // the user, 29 Oct 2026: once Fable's limit is reached everywhere, work carries on with Opus and below. Same effort: Opus takes max too.
    if (codexPath || parseModel("claude", model)?.family !== "fable" || !(e as { allLimited?: boolean }).allLimited) throw e;
    onOutput?.("Every signed-in Claude account hit its Fable limit; asking Opus instead.");
    const earlier = (e as { attempts?: HelperAttempt[] }).attempts ?? [];
    const result = await run("opus").catch((err) => { throw Object.assign(err, { attempts: [...earlier, ...((err as { attempts?: HelperAttempt[] }).attempts ?? [])] }); });
    result.attempts = [...earlier, ...(result.attempts ?? [])].map((a, i) => ({ ...a, n: i + 1 }));
    return { ...result, note: ["Every signed-in Claude account hit its Fable limit, so Opus answered instead.", result.note].filter(Boolean).join(" ") };
  }
}

const FAILED = /\b(error|errors|fail|failed|failing|failure|failures|not ok)\b|✖|✗/i, ERROR_NAME = /[a-z]Error\b|Exception\b/;
const NONE_FAILED = /\b(fail|failed|failures|errors?)\W{0,3}0\b|\b0 (failed|failures|errors?)\b/i;
const PASSED = /^\s*(?:[✔✓√﹣]\s|ok\s+\d+\b|PASS\b|#\s*Subtest:)/, FAILING_BLOCK = /^\s*✖ failing tests:?\s*$/, STACK = /^\s+at\s/;

export function failureReadout(log: string): { lines: string[]; tail: string } {
  let text = "";
  try {
    const fd = fs.openSync(log, "r");
    try { const sz = fs.fstatSync(fd).size, n = Math.min(sz, 65536), b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, sz - n); text = b.toString("utf8"); } finally { fs.closeSync(fd); }
  } catch { /* no log */ }
  const all = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
  const block = all.findLastIndex((l) => FAILING_BLOCK.test(l));
  const picked = block >= 0 ? all.slice(block + 1).filter((l) => !STACK.test(l) && !PASSED.test(l)) : all.filter((l) => (FAILED.test(l) || ERROR_NAME.test(l)) && !NONE_FAILED.test(l) && !PASSED.test(l));
  return { lines: picked.slice(0, 10).map((l) => l.slice(0, 300)), tail: all.slice(-30).join("\n").slice(-3000) };
}

const activeGroupPids = new Set<number>();

export async function runChecks(jobFile: string) {
  const dir = path.dirname(jobFile), job = readJson<Pick<Receipt, "revision" | "phase" | "at" | "ruleId"> & { commands: string[]; cwd: string; limitsMs?: number[] }>(jobFile);
  const receipt: Receipt = { status: "running", pid: process.pid, heartbeat: Date.now(), bootTime: Date.now() - os.uptime() * 1000, revision: job.revision, phase: job.phase, at: job.at, ruleId: job.ruleId, commands: job.commands };
  const file = path.join(dir, "receipt.json"), heartbeat = setInterval(() => { receipt.heartbeat = Date.now(); tryOr(() => saveJson(file, receipt), undefined); }, 5000);
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  try {
    saveJson(file, receipt);
    for (let i = 0; i < job.commands.length; i++) {
      const limit = job.limitsMs?.[i];
      let timedOut = false;
      const code = await new Promise<number | null>((resolve, reject) => {
        const log = fs.openSync(path.join(dir, `check-${i}.log`), "a");
        let child: ChildProcess;
        try {
          child = process.platform === "win32"
            ? spawn(programPath("powershell.exe", env), ["-NoProfile", "-NonInteractive", "-Command", job.commands[i]], { cwd: job.cwd, env, windowsHide: true, stdio: ["ignore", log, log] })
            : spawn("/bin/sh", ["-c", job.commands[i]], { cwd: job.cwd, env, stdio: ["ignore", log, log], detached: true });
        } finally { fs.closeSync(log); }
        const gpid = process.platform !== "win32" ? child.pid : undefined;
        if (gpid !== undefined) activeGroupPids.add(gpid);
        const timer = limit ? setTimeout(() => { timedOut = true; killChildTree(child, gpid); }, limit) : undefined;
        const cleanup = () => { clearTimeout(timer); if (gpid !== undefined) activeGroupPids.delete(gpid); };
        child.once("error", (e) => { cleanup(); reject(e); });
        child.once("close", (c) => { cleanup(); resolve(c); });
      });
      saveJson(path.join(dir, `check-${i}.json`), { command: job.commands[i], exitCode: code, at: new Date().toISOString(), ...(timedOut ? { timedOut: true } : {}) });
      if (code !== 0 || timedOut) {
        const log = path.join(dir, `check-${i}.log`);
        receipt.failure = { command: job.commands[i], exitCode: code, ...failureReadout(log), log };
        throw new Error(timedOut
          ? `Acceptance check ${i + 1} timed out: ${job.commands[i]} ran past its limit of ${limit! >= 60_000 ? `${+(limit! / 60_000).toFixed(1)} minutes` : `${+(limit! / 1000).toFixed(1)} seconds`} and was stopped.`
          : `Acceptance check ${i + 1} failed: ${job.commands[i]} exited with ${code}.`);
      }
    }
    receipt.checksPassed = true; receipt.status = "complete";
  } catch (e) { receipt.status = "error"; receipt.checksPassed = false; receipt.error = String(e); }
  finally { clearInterval(heartbeat); tryOr(() => saveJson(file, receipt), undefined); }
}

if (require.main === module) {
  process.once("SIGTERM", () => { for (const pid of activeGroupPids) tryOr(() => process.kill(-pid, "SIGKILL"), undefined); process.exit(143); });
  void runChecks(process.argv[2]).catch((e) => { console.error(e); process.exitCode = 1; });
}
