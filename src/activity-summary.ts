/**
 * Pure activity, progress, context, and file-footprint summaries from real observed events (FR-15, FR-16, FR-17).
 *
 * No VS Code imports so host code and Node unit tests can call every function directly.
 * Never invents progress percentages or narrates with a model: unknown intervals, missing context readings,
 * and uninstrumented providers stay explicitly unknown.
 */
import * as fs from "fs";

export type WorkCategory = "read" | "edit" | "shell" | "test" | "web" | "agent" | "other";
export type TrackedCategory = "read" | "edit" | "shell" | "test" | "web" | "agent";

export const TRACKED_CATEGORIES: readonly TrackedCategory[] = ["read", "edit", "shell", "test", "web", "agent"];

export interface ActivityEvent {
  t: number;
  hook_event_name?: string;
  tool_name?: string;
  desc?: string;
  kind?: string;
  source?: string;
  error?: unknown;
  failed?: boolean;
  agent_id?: string;
  agent_type?: string;
  file_path?: string;
  todos?: unknown;
  context_tokens?: number;
  context_limit?: number;
  [key: string]: unknown;
}

export interface ActivitySlice {
  start: number;
  end: number;
  count: number;
  dominant: TrackedCategory | "other" | "none";
  state: "active" | "idle" | "unknown";
  errors: number;
  prompts: number;
  compactions: number;
}

export interface ActivityMarkers {
  errors: number;
  prompts: number;
  compactions: number;
  turns: number;
  lastError?: string;
  lastCompactionAt?: number;
}

export interface ObservedContext {
  tokens?: number;
  limit?: number;
  percent?: number;
  source: "observed" | "estimate" | "unknown";
  label: string;
  updatedAt?: number;
}

export interface ObservedTodo {
  content: string;
  status: "pending" | "in_progress" | "completed" | "cancelled" | "unknown";
  observedAt?: number;
}

export interface TouchedFile {
  path: string;
  ops: ("read" | "edit")[];
  count: number;
  lastAt: number;
}

export interface ChildActivityLane {
  id: string;
  title: string;
  status: string;
  doing?: string;
  category?: TrackedCategory | "other";
  counts: Record<TrackedCategory, number>;
  total: number;
  active: boolean;
  lastAt?: number;
}

export interface ChildActivityInput {
  id: string;
  title: string;
  status: string;
  doing?: string;
  active?: boolean;
  events: ActivityEvent[];
}

export interface ActivitySummary {
  counts: Record<TrackedCategory, number>;
  total: number;
  slices: ActivitySlice[];
  sliceMs: number;
  windowStart?: number;
  windowEnd?: number;
  hasUnknownIntervals: boolean;
  unknownReason?: string;
  markers: ActivityMarkers;
  context: ObservedContext;
  todos: ObservedTodo[];
  todosSource: "observed" | "none";
  touchedFiles: TouchedFile[];
  children: ChildActivityLane[];
}

export interface SummarizeOptions {
  now?: number;
  sliceCount?: number;
  sliceMs?: number;
  context?: ObservedContext;
  transcriptPath?: string;
  children?: ChildActivityInput[];
  /** Explicit hint when the provider does not emit per-tool hook events. */
  uninstrumented?: boolean;
}

const TEST_CMD_RE = /\b(npm\s+(test|run\s+(test|lint|typecheck|check|parity))|node\s+(--test|test\/)|pytest|vitest|jest|mocha|cargo\s+test|go\s+test|tsc\b|eslint\b|vitest\b)/i;
const READ_CMD_RE = /^(git\s+(status|diff|log|show|branch|rev-parse)|cat|type|head|tail|ls|dir|rg|grep|find|fd|pwd|get-content|get-childitem|select-string)\b/i;

/** Classifies an observed tool call into one of the FR-15 work categories without model inference. */
export function classifyTool(toolName?: string, desc?: string, kind?: string): WorkCategory {
  const name = (toolName || "").trim();
  const lower = name.toLowerCase();
  const text = (desc || "").trim();
  const cmd = text.replace(/^[A-Za-z0-9_.-]+\s+/, "").trim();
  const k = (kind || "").toLowerCase();

  if (lower === "agent" || lower === "task" || lower.includes("subagent") || lower === "dispatch") return "agent";
  if (lower === "webfetch" || lower === "websearch" || lower === "fetch" || lower === "searchweb" || lower.includes("browser") || k === "fetch") return "web";
  if (lower === "edit" || lower === "write" || lower === "multiedit" || lower === "notebookedit" || lower === "apply_patch" || lower === "write_file" || lower === "edit_file" || k === "edit") return "edit";
  if (lower === "read" || lower === "grep" || lower === "glob" || lower === "ls" || lower === "list" || lower === "view" || lower === "read_file" || lower === "find" || k === "read") return "read";

  const isShell = lower === "bash" || lower === "powershell" || lower === "shell" || lower === "terminal" || lower === "exec" || lower === "run" || lower === "run_command" || k === "execute";
  if (isShell) {
    if (TEST_CMD_RE.test(cmd) || TEST_CMD_RE.test(text)) return "test";
    if (READ_CMD_RE.test(cmd)) return "read";
    return "shell";
  }
  if (lower.includes("test") || TEST_CMD_RE.test(text)) return "test";
  return "other";
}

function emptyCounts(): Record<TrackedCategory, number> {
  return { read: 0, edit: 0, shell: 0, test: 0, web: 0, agent: 0 };
}

function extractFileOp(e: ActivityEvent): { path: string; op: "read" | "edit" } | undefined {
  const name = (e.tool_name || "").toLowerCase();
  const isEdit = name === "edit" || name === "write" || name === "multiedit" || name === "notebookedit" || name === "apply_patch" || name === "edit_file" || name === "write_file" || e.kind === "edit";
  const isRead = name === "read" || name === "read_file" || name === "view" || e.kind === "read";
  if (!isEdit && !isRead) return undefined;

  let raw = typeof e.file_path === "string" ? e.file_path.trim() : "";
  if (!raw && typeof e.desc === "string") {
    const m = /^[A-Za-z0-9_.-]+\s+(.+)$/.exec(e.desc.trim());
    if (m) raw = m[1].trim();
  }
  if (!raw || raw.length > 260) return undefined;
  // Ignore obvious non-file arguments (flags or shell snippets).
  if (raw.startsWith("-") || raw.includes(" && ") || raw.includes(" | ")) return undefined;
  const cleaned = raw.replace(/…$/, "").replace(/\\/g, "/");
  return cleaned ? { path: cleaned, op: isEdit ? "edit" : "read" } : undefined;
}

function normalizeTodoStatus(raw: unknown): ObservedTodo["status"] {
  if (raw === "pending" || raw === "in_progress" || raw === "completed" || raw === "cancelled") return raw;
  if (raw === "done" || raw === "complete") return "completed";
  if (raw === "active" || raw === "running") return "in_progress";
  return "unknown";
}

function parseTodosList(raw: unknown, observedAt?: number): ObservedTodo[] {
  if (!Array.isArray(raw)) return [];
  const out: ObservedTodo[] = [];
  for (const item of raw.slice(0, 30)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const content = typeof rec.content === "string" ? rec.content.trim()
      : typeof rec.subject === "string" ? rec.subject.trim()
      : typeof rec.title === "string" ? rec.title.trim() : "";
    if (!content) continue;
    out.push({ content: content.slice(0, 140), status: normalizeTodoStatus(rec.status), observedAt });
  }
  return out;
}

const TRANSCRIPT_CACHE_LIMIT = 256;
const transcriptInsightsCache = new Map<string, { mtimeMs: number; size: number; value: { context?: ObservedContext; todos?: ObservedTodo[] } }>();

function cacheTranscriptInsights(
  transcriptPath: string,
  mtimeMs: number,
  size: number,
  value: { context?: ObservedContext; todos?: ObservedTodo[] },
) {
  transcriptInsightsCache.delete(transcriptPath);
  transcriptInsightsCache.set(transcriptPath, { mtimeMs, size, value });
  while (transcriptInsightsCache.size > TRANSCRIPT_CACHE_LIMIT) {
    const oldest = transcriptInsightsCache.keys().next().value;
    if (oldest !== undefined) transcriptInsightsCache.delete(oldest);
    else break;
  }
}

/**
 * Tail-reads observed context usage (and optional latest TodoWrite snapshot) from a Claude or Codex JSONL transcript.
 * Reads at most the last 96 KB so large transcripts stay fast and never block the board.
 * Cached by `(transcriptPath, mtimeMs, size)` with a bounded LRU so redraws do not synchronously re-read unchanged transcripts.
 */
export function readTranscriptInsights(transcriptPath?: string): { context?: ObservedContext; todos?: ObservedTodo[] } {
  if (!transcriptPath) return {};
  let st: fs.Stats;
  try {
    st = fs.statSync(transcriptPath);
  } catch {
    transcriptInsightsCache.delete(transcriptPath);
    return {};
  }
  const hit = transcriptInsightsCache.get(transcriptPath);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    transcriptInsightsCache.delete(transcriptPath);
    transcriptInsightsCache.set(transcriptPath, hit);
    return hit.value;
  }
  if (st.size <= 0) {
    const empty: { context?: ObservedContext; todos?: ObservedTodo[] } = {};
    cacheTranscriptInsights(transcriptPath, st.mtimeMs, 0, empty);
    return empty;
  }
  let fd: number | undefined;
  try {
    fd = fs.openSync(transcriptPath, "r");
    const fst = fs.fstatSync(fd);
    const size = fst.size;
    if (size <= 0) {
      const empty: { context?: ObservedContext; todos?: ObservedTodo[] } = {};
      cacheTranscriptInsights(transcriptPath, fst.mtimeMs, 0, empty);
      return empty;
    }
    const len = Math.min(size, 96 * 1024);
    const buf = Buffer.alloc(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, size - len);
    const text = buf.subarray(0, bytesRead).toString("utf8");
    const lines = (len < size ? text.slice(text.indexOf("\n") + 1) : text).split("\n");

    let context: ObservedContext | undefined;
    let todos: ObservedTodo[] | undefined;

    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      let obj: Record<string, unknown>;
      try { obj = JSON.parse(line); } catch { continue; }
      const ts = typeof obj.timestamp === "string" ? Date.parse(obj.timestamp) : typeof obj.t === "number" ? obj.t : undefined;

      if (!context) {
        // Claude JSONL assistant entry: message.usage.{input_tokens, cache_read_input_tokens, cache_creation_input_tokens}
        const msg = obj.message as Record<string, unknown> | undefined;
        const usage = (msg?.usage ?? obj.usage) as Record<string, unknown> | undefined;
        if (usage && typeof usage === "object") {
          const input = typeof usage.input_tokens === "number" ? usage.input_tokens : undefined;
          const cacheRead = typeof usage.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : 0;
          const cacheCreate = typeof usage.cache_creation_input_tokens === "number" ? usage.cache_creation_input_tokens : 0;
          if (input !== undefined && Number.isFinite(input)) {
            const tokens = input + cacheRead + cacheCreate;
            const limit = typeof usage.context_window === "number" && usage.context_window > 0 ? usage.context_window : undefined;
            const percent = limit ? Math.min(100, Math.round((tokens / limit) * 100)) : undefined;
            context = {
              tokens,
              limit,
              percent,
              source: "observed",
              label: formatContextLabel(tokens, limit, percent, "observed"),
              updatedAt: Number.isFinite(ts) ? ts : undefined,
            };
          }
        }
        // Codex rollout token_count event: payload.info.last_token_usage / model_context_window
        const payload = obj.payload as Record<string, unknown> | undefined;
        const info = payload?.info as Record<string, unknown> | undefined;
        const last = info?.last_token_usage as Record<string, unknown> | undefined;
        if (!context && last && typeof last.input_tokens === "number") {
          const tokens = last.input_tokens + (typeof last.cached_input_tokens === "number" ? last.cached_input_tokens : 0);
          const limit = typeof info?.model_context_window === "number" && info.model_context_window > 0 ? info.model_context_window : undefined;
          const percent = limit ? Math.min(100, Math.round((tokens / limit) * 100)) : undefined;
          context = {
            tokens,
            limit,
            percent,
            source: "observed",
            label: formatContextLabel(tokens, limit, percent, "observed"),
            updatedAt: Number.isFinite(ts) ? ts : undefined,
          };
        }
      }

      if (!todos) {
        const msg = obj.message as Record<string, unknown> | undefined;
        const content = Array.isArray(msg?.content) ? msg.content : [];
        for (let j = content.length - 1; j >= 0; j--) {
          const block = content[j] as Record<string, unknown> | undefined;
          if (block?.type === "tool_use" && block.name === "TodoWrite") {
            const parsed = parseTodosList((block.input as Record<string, unknown> | undefined)?.todos, Number.isFinite(ts) ? ts : undefined);
            if (parsed.length) { todos = parsed; break; }
          }
        }
      }

      if (context && todos) break;
    }
    const result = { context, todos };
    cacheTranscriptInsights(transcriptPath, fst.mtimeMs, size, result);
    return result;
  } catch {
    transcriptInsightsCache.delete(transcriptPath);
    return {};
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

export function formatTokensShort(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(Math.round(tokens));
}

export function formatContextLabel(tokens: number | undefined, limit: number | undefined, percent: number | undefined, source: "observed" | "estimate" | "unknown"): string {
  if (source === "unknown" || tokens === undefined) return "Context unknown";
  const prefix = source === "estimate" ? "Est. context" : "Observed context";
  const tok = formatTokensShort(tokens);
  if (limit && percent !== undefined) return `${prefix}: ${tok} / ${formatTokensShort(limit)} (${percent}%)`;
  return `${prefix}: ${tok} tokens`;
}

function summarizeChild(child: ChildActivityInput): ChildActivityLane {
  const counts = emptyCounts();
  let total = 0;
  let lastCategory: TrackedCategory | "other" | undefined;
  let lastAt: number | undefined;
  for (const e of child.events) {
    if (Number.isFinite(e.t)) lastAt = Math.max(lastAt ?? 0, e.t);
    if (e.hook_event_name === "PostToolUse" || (e.tool_name && e.hook_event_name !== "PermissionRequest")) {
      const cat = classifyTool(e.tool_name, e.desc, e.kind);
      if (cat !== "other") counts[cat]++;
      total++;
      lastCategory = cat;
    }
  }
  return {
    id: child.id,
    title: child.title,
    status: child.status,
    doing: child.doing,
    category: lastCategory,
    counts,
    total,
    active: child.active ?? child.status === "running",
    lastAt,
  };
}

/**
 * Builds the complete FR-15, FR-16, FR-17 activity summary from observed card events.
 */
export function summarizeActivity(events: ActivityEvent[], options: SummarizeOptions = {}): ActivitySummary {
  const sliceCount = Math.max(4, Math.min(24, options.sliceCount ?? 12));
  const sorted = [...events].filter((e) => e && Number.isFinite(e.t)).sort((a, b) => a.t - b.t);

  const counts = emptyCounts();
  let total = 0;
  const markers: ActivityMarkers = { errors: 0, prompts: 0, compactions: 0, turns: 0 };
  const fileMap = new Map<string, { ops: Set<"read" | "edit">; count: number; lastAt: number }>();
  let latestTodos: ObservedTodo[] = [];
  let eventContext: ObservedContext | undefined;

  // Track observed active spans so gaps between SessionEnd and the next SessionStart are marked unknown/idle honestly.
  const categorized: Array<{ t: number; cat?: TrackedCategory | "other"; error?: boolean; prompt?: boolean; compaction?: boolean }> = [];

  for (const e of sorted) {
    const name = e.hook_event_name || "";
    const isSubagent = e.agent_id !== undefined && e.agent_id !== "";
    let isError = false, isPrompt = false, isCompaction = false;
    let cat: TrackedCategory | "other" | undefined;

    if (name === "UserPromptSubmit" && !isSubagent) {
      markers.turns++;
    }
    if (name === "PermissionRequest" || name === "Notification") {
      markers.prompts++;
      isPrompt = true;
    }
    if ((name === "SessionStart" && e.source === "compact") || name === "PreCompact" || name === "Compact") {
      markers.compactions++;
      markers.lastCompactionAt = e.t;
      isCompaction = true;
    }
    if (name === "StopFailure" || name === "RefusalStop" || e.failed === true || (typeof e.error === "string" && e.error.trim().length > 0)) {
      markers.errors++;
      markers.lastError = typeof e.error === "string" && e.error.trim() ? e.error.trim() : name || "Tool error";
      isError = true;
    }

    if (name === "PostToolUse" || name === "SubagentStart" || (e.tool_name && name !== "PermissionRequest")) {
      cat = isSubagent || name === "SubagentStart" ? "agent" : classifyTool(e.tool_name, e.desc, e.kind);
      if (cat !== "other") counts[cat]++;
      total++;
      const fop = extractFileOp(e);
      if (fop) {
        const prev = fileMap.get(fop.path) ?? { ops: new Set<"read" | "edit">(), count: 0, lastAt: e.t };
        prev.ops.add(fop.op);
        prev.count++;
        prev.lastAt = Math.max(prev.lastAt, e.t);
        fileMap.set(fop.path, prev);
      }
    }

    if (e.todos !== undefined) {
      const parsed = parseTodosList(e.todos, e.t);
      if (parsed.length) latestTodos = parsed;
    }

    if (typeof e.context_tokens === "number" && Number.isFinite(e.context_tokens)) {
      const limit = typeof e.context_limit === "number" && e.context_limit > 0 ? e.context_limit : undefined;
      const percent = limit ? Math.min(100, Math.round((e.context_tokens / limit) * 100)) : undefined;
      eventContext = {
        tokens: e.context_tokens,
        limit,
        percent,
        source: "observed",
        label: formatContextLabel(e.context_tokens, limit, percent, "observed"),
        updatedAt: e.t,
      };
    }

    if (cat !== undefined || isError || isPrompt || isCompaction) {
      categorized.push({ t: e.t, cat, error: isError, prompt: isPrompt, compaction: isCompaction });
    }
  }

  // Optional transcript insights (only read if context or todos weren't already provided directly).
  const transcript = (!options.context && !eventContext) || !latestTodos.length
    ? readTranscriptInsights(options.transcriptPath)
    : {};
  const context: ObservedContext = options.context ?? eventContext ?? transcript.context ?? {
    source: "unknown",
    label: "Context not reported",
  };
  const todos = latestTodos.length ? latestTodos : (transcript.todos ?? []);

  // Build fixed time slices (FR-15).
  let slices: ActivitySlice[] = [];
  let sliceMs = options.sliceMs ?? 60_000;
  let windowStart: number | undefined;
  let windowEnd: number | undefined;
  let hasUnknownIntervals = false;
  let unknownReason: string | undefined;

  if (!sorted.length) {
    hasUnknownIntervals = true;
    unknownReason = options.uninstrumented
      ? "Provider does not emit tool hook events"
      : "No observed events yet";
    // Keep windowStart/windowEnd undefined so 0-event cards stay deterministic across redraws (never Date.now()).
    windowStart = undefined;
    windowEnd = undefined;
    slices = Array.from({ length: sliceCount }, (_, i) => ({
      start: i * sliceMs,
      end: (i + 1) * sliceMs,
      count: 0,
      dominant: "none",
      state: "unknown",
      errors: 0,
      prompts: 0,
      compactions: 0,
    }));
  } else {
    const firstT = sorted[0].t;
    const lastT = Math.max(sorted[sorted.length - 1].t, firstT + 1);
    const span = Math.max(lastT - firstT, sliceCount * 10_000);
    if (!options.sliceMs) {
      // Choose a clean fixed slice width covering the observed span.
      const raw = Math.ceil(span / sliceCount);
      const steps = [10_000, 30_000, 60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000];
      sliceMs = steps.find((s) => s >= raw) ?? Math.ceil(raw / 60_000) * 60_000;
    }
    windowEnd = lastT;
    windowStart = Math.max(firstT, windowEnd - sliceCount * sliceMs);
    if (windowEnd - firstT < sliceCount * sliceMs) {
      windowStart = firstT;
      windowEnd = firstT + sliceCount * sliceMs;
    }

    // Track intervals where no session was confirmed active (between SessionEnd and next SessionStart, or before first event).
    const gaps: Array<[number, number]> = [];
    let endedAt: number | undefined;
    for (const e of sorted) {
      if (e.hook_event_name === "SessionEnd") endedAt = e.t;
      else if (endedAt !== undefined && e.hook_event_name === "SessionStart" && e.t > endedAt) {
        gaps.push([endedAt, e.t]);
        endedAt = undefined;
      }
    }

    slices = Array.from({ length: sliceCount }, (_, i) => {
      const start = windowStart! + i * sliceMs;
      const end = start + sliceMs;
      const inSlice = categorized.filter((c) => c.t >= start && (i === sliceCount - 1 ? c.t <= end : c.t < end));
      const sliceCounts: Record<string, number> = {};
      let errors = 0, prompts = 0, compactions = 0;
      for (const item of inSlice) {
        if (item.cat) sliceCounts[item.cat] = (sliceCounts[item.cat] || 0) + 1;
        if (item.error) errors++;
        if (item.prompt) prompts++;
        if (item.compaction) compactions++;
      }
      let dominant: ActivitySlice["dominant"] = "none";
      let maxN = 0;
      for (const [k, v] of Object.entries(sliceCounts)) {
        if (v > maxN) { maxN = v; dominant = k as TrackedCategory | "other"; }
      }
      const inGap = gaps.some(([gStart, gEnd]) => start >= gStart && end <= gEnd);
      const afterObserved = start > lastT;
      let state: ActivitySlice["state"] = "idle";
      if (inSlice.length > 0) state = "active";
      else if (inGap || afterObserved || options.uninstrumented) {
        state = "unknown";
        hasUnknownIntervals = true;
      }
      return { start, end, count: inSlice.length, dominant, state, errors, prompts, compactions };
    });

    if (hasUnknownIntervals) {
      unknownReason = options.uninstrumented
        ? "Provider does not emit tool hook events"
        : "Unobserved intervals are marked unknown";
    }
  }

  const touchedFiles: TouchedFile[] = [...fileMap.entries()]
    .map(([filePath, info]) => ({
      path: filePath,
      ops: ([...(info.ops.has("edit") ? ["edit"] : []), ...(info.ops.has("read") ? ["read"] : [])] as ("read" | "edit")[]),
      count: info.count,
      lastAt: info.lastAt,
    }))
    .sort((a, b) => {
      const ae = a.ops.includes("edit") ? 1 : 0, be = b.ops.includes("edit") ? 1 : 0;
      if (ae !== be) return be - ae;
      return b.lastAt - a.lastAt;
    })
    .slice(0, 25);

  const children = (options.children ?? []).map(summarizeChild);

  return {
    counts,
    total,
    slices,
    sliceMs,
    windowStart,
    windowEnd,
    hasUnknownIntervals,
    unknownReason,
    markers,
    context,
    todos,
    todosSource: todos.length ? "observed" : "none",
    touchedFiles,
    children,
  };
}
