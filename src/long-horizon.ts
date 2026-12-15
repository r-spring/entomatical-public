import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { Task } from "./board";

export const HORIZON_PREFIX = "\n\n[Long Horizon v1]\n";
export const HORIZON_SUFFIX = "\n[/Long Horizon]";

// Draft text stays in the composer. Only these enumerated labels and an optional note ID can accompany a question.
export const horizonChoices = {
  family: ["texture", "mesh", "motion", "browser", "import", "build", "validation", "research", "reporting", "design", "launcher", "general"],
  operation: ["diagnose", "validate", "critique", "test", "synthesize", "transform", "generate"],
  complexity: [1, 2, 3, 4, 5],
  difficulty: [1, 2, 3, 4, 5],
  role: ["unknown", "coordinator", "delegated", "standalone"],
  sources: ["unknown", "single", "join"],
} as const;

export interface LongHorizonBucket {
  family: string;
  operation: string;
  complexity: number;
  difficulty: number;
  role: string;
  sources: string;
}

export interface LongHorizonAdvisorySnapshot {
  policy?: string;
  through?: number;
  model?: string;
  effort?: string;
  holdReason?: string;
}

export interface LongHorizonMeta {
  version: 1;
  inferred: LongHorizonBucket;
  selected: LongHorizonBucket;
  override: boolean;
  inputDigest: string;
  attachedAt: string;
  reuse?: number;
  advisory?: LongHorizonAdvisorySnapshot;
}

export type LongHorizonResolution = "finished" | "merged" | "done" | "cancelled" | "discarded";

export function defaultHorizonDir(): string {
  return path.join(os.homedir(), ".longhorizen");
}

export function horizonResumeCommand(live: boolean): string {
  return "python -B hub.py --project longhorizen pending" + (live ? " --live" : "");
}

export function longHorizonClass(text: string) {
  const rules: [RegExp, string, string][] = [
    [/\b(textures?|normal maps?|roughness|materials?)\b/i, "texture", "Check imports, dimensions, seams and rounding on a fresh input."],
    [/\b(mesh|meshes|vertices|topology|geometry)\b/i, "mesh", "Check winding, open edges and valid shapes as well as rejected ones."],
    [/\b(animation|motion|clock|movement|timing|physics|each tick first adds)\b/i, "motion", "Check units, endpoint and wraparound against a reference."],
    [/\b(browser|playwright|webview|website|ui|button|layout)\b/i, "browser", "Check the primary interaction, empty state, keyboard path and existing behavior."],
    [/\b(import|ingest|migrate|migration)\b/i, "import", "Compare before and after counts, duplicates, missing data and repeated input."],
    [/\b(build|compiler|compile|ci|pipeline)\b/i, "build", "Distinguish a fresh result from stale output and account for earlier errors."],
    [/\b(validate|validation|parser?|check|schema|verify|records, \d+ are missing\. How many are present)\b/i, "validation", "Distinguish a valid input from a boundary case, a missing field and an invalid input."],
    [/\b(research|investigate|sources?|citations?|compare)\b/i, "research", "Map claims to sources and identify conflicting or missing evidence."],
    [/\b(report|analy[sz]e|data|statistics|cards)\b/i, "reporting", "Reconcile denominators, exclusions and unknowns with the source records."],
    [/\b(design|creative|write|redesign|draft|story|critique)\b/i, "design", "Check audience, constraints and an alternative against the same rubric."],
  ];
  const match = rules.find(([pattern]) => pattern.test(text));
  const family = match?.[1] ?? "general";
  const operation = /\b(fix|debug|diagnose|troubleshoot)\b/i.test(text) ? "diagnose"
    : /\b(check|audit|verify|validate)\b/i.test(text) ? "validate"
    : /\b(review|critique)\b/i.test(text) ? "critique"
    : /\b(test|tests)\b/i.test(text) ? "test"
    : /\b(compare|research|analy[sz]e|summari[sz]e)\b/i.test(text) ? "synthesize"
    : /\b(convert|migrate|update|edit|refactor)\b/i.test(text) ? "transform" : "generate";
  const c = /\b(distributed|cross-machine|multi-host)\b/i.test(text) ? 5
    : /\b(pipeline|end.to.end|integration)\b/i.test(text) ? 4
    : /\b(modules|repositories|across|multiple files)\b/i.test(text) ? 3
    : /\b(typo|rename|single line)\b/i.test(text) ? 1 : 2;
  const d = family === "research" ? 5 : family === "design" ? 4
    : operation === "diagnose" ? 3 : c === 1 ? 1 : 2;
  const sources = /\b(reconcile|join|crosswalk|counterparts|relocated)\b/i.test(text) ? "join"
    : /\bsingle\b/i.test(text) ? "single" : "unknown";
  return {
    bucket: { family, operation, complexity: c, difficulty: d, sources, role: "unknown" } as LongHorizonBucket,
    boundaries: new Map(rules.map(([, name, boundary]) => [name, boundary] as const)),
  };
}

export function horizonSelection(inferred: LongHorizonBucket, selection?: Record<string, unknown>): LongHorizonBucket {
  if (selection === undefined) return inferred;
  if (!selection || typeof selection !== "object") throw new Error("Invalid class");
  for (const [key, choices] of Object.entries(horizonChoices)) {
    if (!(choices as readonly unknown[]).includes(selection[key])) throw new Error("Invalid class");
  }
  return {
    family: String(selection.family),
    operation: String(selection.operation),
    complexity: Number(selection.complexity),
    difficulty: Number(selection.difficulty),
    sources: String(selection.sources),
    role: String(selection.role),
  };
}

export async function longHorizonPlan(text: string, selection?: Record<string, unknown>, baseDir = defaultHorizonDir()) {
  const inferred = longHorizonClass(text);
  const bucket = horizonSelection(inferred.bucket, selection);
  const boundary = inferred.boundaries.get(bucket.family);
  const { family, operation, complexity: c, difficulty: d } = bucket;
  let advisory = "No recent routing evidence for this draft.";
  let evidence = "No usable local catalog";
  let pending = 0;
  let livePending = 0;
  let comparison = "Compare Luna Low and Terra Low on one fresh, identical example.";
  let advisorySnapshot: LongHorizonAdvisorySnapshot | undefined;
  try {
    const file = path.join(baseDir, "catalog-v1.json");
    const snapshot = JSON.parse(await fs.promises.readFile(file, "utf8"));
    const row = snapshot?.buckets?.[family + "/" + c + "/" + d];
    const elapsed = Date.now() - Date.parse(snapshot.generated);
    const fresh = snapshot.version === 1 && elapsed >= 0 && elapsed < 24 * 3600000;
    if (!fresh) return finishPlan();
    advisorySnapshot = {
      ...(typeof snapshot.policy === "string" ? { policy: snapshot.policy } : {}),
      ...(Number.isSafeInteger(snapshot.through) ? { through: snapshot.through } : {}),
    };
    if (Number.isSafeInteger(snapshot.pending) && snapshot.pending > 0) pending = snapshot.pending;
    if (Number.isSafeInteger(snapshot.pending_live) && snapshot.pending_live > 0) livePending = snapshot.pending_live;
    const stamp = new Date(snapshot.generated).toISOString().slice(0, 10);
    if (!row) evidence = "No matching family and scores on " + stamp;
    if (row && [row.starts, row.passes, row.measured, row.comparisons]
        .every(n => Number.isSafeInteger(n) && n >= 0) && row.passes <= row.starts && row.measured <= row.starts) {
      evidence = stamp + " family totals across operations · " + row.passes + "/" + row.starts
        + " first passes, " + row.measured + " with time and tokens, " + row.comparisons + " comparison answers";
      if (snapshot.policy === "shadow-3") {
        const scoped = row.scopes?.[[operation, bucket.role, bucket.sources].join("/")];
        const pick = scoped?.suggestion;
        const recovery = pick?.recovery;
        const plausible = pick && ["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol"].includes(pick.model)
          && ["low", "medium", "high", "xhigh", "max", "ultra"].includes(pick.effort)
          && Number.isSafeInteger(pick.tokens_per_accept) && pick.tokens_per_accept > 0
          && Number.isSafeInteger(scoped.starts) && scoped.starts <= row.starts
          && Number.isSafeInteger(pick.task_starts) && pick.task_starts <= scoped.starts
          && Number.isSafeInteger(pick.starts) && pick.starts >= 5 && pick.starts <= pick.task_starts
          && Number.isSafeInteger(pick.linked_tasks) && pick.linked_tasks === pick.task_starts - pick.starts
          && Number.isSafeInteger(pick.unlinked_tasks) && pick.unlinked_tasks >= 0 && pick.unlinked_tasks <= pick.starts
          && Number.isSafeInteger(pick.passed) && pick.passed >= 0 && pick.passed <= pick.starts
          && Number.isFinite(pick.estimated_pass) && pick.estimated_pass >= 0.7 && pick.estimated_pass <= 1
          && Number.isSafeInteger(pick.excluded_tasks) && pick.excluded_tasks >= 0
          && recovery && recovery.units === pick.starts && recovery.reviewed === pick.starts
          && recovery.metered === pick.starts && recovery.metered_retries === recovery.retried
          && Number.isSafeInteger(recovery.retried) && recovery.retried >= 0 && recovery.retried <= pick.starts
          && Number.isSafeInteger(recovery.before_first_tokens) && recovery.before_first_tokens >= 0
          && Number.isSafeInteger(recovery.followup_tokens) && recovery.followup_tokens >= 0
          && Number.isSafeInteger(recovery.first_tokens) && recovery.first_tokens > 0
          && (recovery.retried === 0 ? recovery.followup_tokens === 0
            : Number.isFinite(recovery.mean_when_retried) && recovery.mean_when_retried >= 0)
          && !pick.hold;
        const holds: Record<string, string> = {
          "incomplete cost or review": "Cost or review data is incomplete.",
          "below quality floor": "The first-pass estimate is below the quality threshold.",
          "sparse evidence": "Too few comparable starts after grouping related tasks.",
          "unknown setting": "The worker setting is missing.",
          "incomplete linked work": "Related work is awaiting a scored result.",
          "partial objective": "Related tasks span different settings or classes. No complete match.",
          "critical error requires review": "A critical error needs review.",
          "reopened task requires review": "Reopened work needs review.",
          "mixed profiles": "The recorded worker profiles differ.",
          "unsupported setting": "The recorded worker setting is unavailable.",
          "incomplete class labels": "Class or profile labels are incomplete.",
          "manual decision": "This class requires a manual decision.",
        };
        if (bucket.role === "unknown" || bucket.sources === "unknown") {
          advisory = "Select a role and source type for a matched estimate.";
          advisorySnapshot.holdReason = "incomplete class labels";
        } else if (plausible) {
          advisorySnapshot.model = pick.model;
          advisorySnapshot.effort = pick.effort;
          advisory = "Matched estimate · " + pick.model + " " + pick.effort + " · " + pick.passed + "/" + pick.starts
            + " first passes after grouping · " + (pick.starts >= 30 ? "larger sample" : "small sample")
            + (pick.linked_tasks ? " · " + pick.linked_tasks + " related tasks grouped" : "")
            + (pick.unlinked_tasks ? " · " + pick.unlinked_tasks + " without a parent or input key" : "")
            + " · " + pick.tokens_per_accept + " tokens per acceptance"
            + " · " + recovery.retried + "/" + pick.starts + " needed another attempt"
            + (recovery.retried ? " averaging " + Math.round(recovery.mean_when_retried) + " extra tokens" : "")
            + (recovery.before_first_tokens ? " · " + recovery.before_first_tokens + " tokens on earlier interruptions" : "")
            + (pick.excluded_tasks ? " · " + pick.excluded_tasks + " tasks excluded to keep objectives whole" : "") + "."
            + " Your settings stay unchanged.";
        } else {
          const reason = scoped && Object.prototype.hasOwnProperty.call(holds, scoped.reason) ? String(scoped.reason) : "no matching scope";
          advisorySnapshot.holdReason = reason;
          advisory = scoped && Object.prototype.hasOwnProperty.call(holds, scoped.reason) ? holds[scoped.reason]
            : "No recent matching operation, role and source type.";
        }
      }
      if (row.starts && row.passes < row.starts)
        comparison = "Hold the worker fixed and compare the original instructions with one typed example or explicit acceptance criterion.";
      else if (row.comparisons)
        comparison = "Repeat the leading comparison on a new task of this operation. Separate generation from inspection.";
      else if (row.starts >= 3)
        comparison = "Compare Luna Low and Medium on the same input and check whether added effort changes acceptance.";
      if (row.measured < row.starts) comparison += " Fill missing timing and token evidence on the next measured attempt.";
    }
  } catch { /* Missing or invalid local evidence leaves the general comparison available. */ }
  return finishPlan();

  function finishPlan() {
    const checks: Record<string, string> = {
      diagnose: "Reproduce the failure and distinguish the cause from a similar symptom.",
      validate: "Count false approvals and false rejections against a known reference.",
      critique: "Check each finding against the evidence and record missed defects.",
      test: "Use one passing example and one known boundary with explicit expected results.",
      synthesize: "Trace each conclusion to its inputs and flag unresolved disagreement.",
      transform: "Compare before and after, including the parts that must stay unchanged.",
      generate: "Score the result against the brief and record any unmet requirement.",
    };
    const check = checks[operation];
    if (family === "motion") comparison = "Compare the brief with typed helper semantics on a new trajectory.";
    if (family === "validation") comparison = "Compare a single-source check with a matching join at the same settings.";
    if (/\b(publish|deploy|delete|payment|irreversible)\b/i.test(text)) {
      advisory = "Manual decision required for consequential work.";
      advisorySnapshot = {
        ...(advisorySnapshot?.policy !== undefined ? { policy: advisorySnapshot.policy } : {}),
        ...(advisorySnapshot?.through !== undefined ? { through: advisorySnapshot.through } : {}),
        holdReason: "manual decision",
      };
    }
    const label = family + " / " + operation + " / complexity " + c + " / difficulty " + d
      + " / " + bucket.role + " / " + bucket.sources;
    const plan = [
      "Provisional class · " + label + ".",
      "Evidence · " + evidence + ".",
      boundary ?? "Consider missing inputs and a case where no change is correct.",
      check,
      "Work once within existing limits. Record the method and acceptance evidence where allowed. Leave unknowns blank. No additional runs.",
    ].join("\n");
    if (pending) advisory += " Research answers awaiting review · " + pending + ".";
    if (livePending) advisory += " Live submissions awaiting review · " + livePending + ".";
    return {
      plan,
      question: "Design one controlled " + family + " test. " + comparison + " " + check,
      advisory,
      advisorySnapshot,
      pending,
      livePending,
      bucket,
      inferred: inferred.bucket,
      choices: horizonChoices,
    };
  }
}

export async function queueLongHorizon(
  text: string,
  question: string,
  selection?: Record<string, unknown>,
  requestId?: string,
  baseDir = defaultHorizonDir(),
) {
  const { bucket } = longHorizonClass(text);
  const fields: Record<string, unknown> = {
    ...horizonSelection(bucket, selection),
    inferred_family: bucket.family,
    inferred_operation: bucket.operation,
    inferred_complexity: bucket.complexity,
    inferred_difficulty: bucket.difficulty,
    inferred_sources: bucket.sources,
  };
  if (selection !== undefined) {
    if (selection.detail === true) fields.detail = true;
    if (selection.reuse !== undefined) {
      if (typeof selection.reuse !== "number" || !Number.isSafeInteger(selection.reuse) || selection.reuse <= 0) throw new Error("Invalid procedure");
      fields.reuse = selection.reuse;
    }
    if (selection.count === true) {
      if (fields.family !== "validation" || fields.operation !== "validate" || fields.sources !== "single"
          || fields.complexity !== 2 || fields.difficulty !== 2 || fields.reuse || fields.detail
          || question.length > 100) throw new Error("Invalid short count");
      fields.workload = "count";
      fields.acceptance = "Return only the integer count.";
    }
  }
  return writeHorizonCase(fields, question, requestId, baseDir);
}

// Treat the webview preview as an untrusted observation. The hub recomputes the answer.
export async function saveHorizonCheck(
  kind: unknown,
  values: unknown,
  preview: unknown,
  requestId?: string,
  baseDir = defaultHorizonDir(),
) {
  if (!Array.isArray(values) || values.length > 35 || !values.every(n => Number.isSafeInteger(n) && Math.abs(n) <= 1000000)
      || !Array.isArray(preview) || preview.length > 32 || !preview.every(Number.isSafeInteger)) {
    throw new Error("Invalid local numbers");
  }
  const labels = { operation: "validate", complexity: 2, difficulty: 2, sources: "single", role: "standalone" };
  if (kind === "remaining" && values.length === 2 && preview.length === 1) {
    const [total, excluded] = values;
    if (excluded >= 0 && excluded <= total) {
      return writeHorizonCase({
        ...labels,
        family: "validation",
        facts: { check: "remaining", rows: [{ total, excluded }], preview },
      }, "", requestId, baseDir);
    }
  }
  if (kind === "tick" && values.length >= 4 && preview.length === values.length - 3) {
    const [initial, velocity, acceleration, ...times] = values;
    if (times.every(t => t >= 0 && t <= 10000)) {
      const rows = times.map(time => ({ rule: "tick", initial, velocity, acceleration, time }));
      return writeHorizonCase({
        ...labels,
        family: "motion",
        facts: { check: "position", rows, preview },
      }, "", requestId, baseDir);
    }
  }
  throw new Error("Invalid local check");
}

async function writeAtomicJson(file: string, payload: unknown): Promise<string> {
  const dir = path.dirname(file);
  const tmp = file + "." + crypto.randomBytes(6).toString("hex") + ".tmp";
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await fs.promises.writeFile(tmp, JSON.stringify(payload), { flag: "wx", mode: 0o600, encoding: "utf8" });
    await fs.promises.rename(tmp, file);
    return file;
  } catch (e) {
    await fs.promises.unlink(tmp).catch(() => undefined);
    throw e;
  }
}

async function writeHorizonCase(
  fields: Record<string, unknown>,
  question: string,
  requestId?: string,
  baseDir = defaultHorizonDir(),
): Promise<string> {
  const dir = path.join(baseDir, "inbox");
  const suffix = typeof requestId === "string" && requestId.trim()
    ? crypto.createHash("sha256").update(requestId.trim()).digest("hex").slice(0, 16)
    : crypto.randomUUID();
  const task = String(fields.family) + "-" + suffix;
  const file = path.join(dir, task + ".json");
  return writeAtomicJson(file, { task, ...fields, question });
}

function sameBucket(a: LongHorizonBucket, b: LongHorizonBucket): boolean {
  return a.family === b.family && a.operation === b.operation && a.complexity === b.complexity
    && a.difficulty === b.difficulty && a.role === b.role && a.sources === b.sources;
}

/**
 * Validate opt-in Long Horizon metadata sent from the composer when the author clicked "Use test case".
 * Recomputes inferred labels and inputDigest server-side so raw prompt text never leaves the task and forged labels are rejected.
 */
export function parseLongHorizonAttachment(raw: unknown, prompt: string): LongHorizonMeta | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const marker = prompt.lastIndexOf(HORIZON_PREFIX);
  if (marker < 0 || !prompt.endsWith(HORIZON_SUFFIX)) return undefined;
  const original = prompt.slice(0, marker).trim();
  if (!original) return undefined;
  const rec = raw as Record<string, unknown>;
  const { bucket: inferred } = longHorizonClass(original);
  let selected: LongHorizonBucket;
  try {
    selected = horizonSelection(inferred, rec.selected as Record<string, unknown> | undefined);
  } catch {
    return undefined;
  }
  const reuse = typeof rec.reuse === "number" && Number.isSafeInteger(rec.reuse) && rec.reuse > 0 ? rec.reuse : undefined;
  let advisory: LongHorizonAdvisorySnapshot | undefined;
  if (rec.advisory && typeof rec.advisory === "object") {
    const a = rec.advisory as Record<string, unknown>;
    const snap: LongHorizonAdvisorySnapshot = {
      ...(typeof a.policy === "string" && a.policy.length <= 64 ? { policy: a.policy } : {}),
      ...(typeof a.through === "number" && Number.isSafeInteger(a.through) && a.through >= 0 ? { through: a.through } : {}),
      ...(typeof a.model === "string" && a.model.length <= 64 ? { model: a.model } : {}),
      ...(typeof a.effort === "string" && a.effort.length <= 32 ? { effort: a.effort } : {}),
      ...(typeof a.holdReason === "string" && a.holdReason.length <= 80 ? { holdReason: a.holdReason } : {}),
    };
    if (Object.keys(snap).length) advisory = snap;
  }
  return {
    version: 1,
    inferred,
    selected,
    override: !sameBucket(inferred, selected),
    inputDigest: crypto.createHash("sha256").update(original, "utf8").digest("hex"),
    attachedAt: new Date().toISOString(),
    ...(reuse !== undefined ? { reuse } : {}),
    ...(advisory ? { advisory } : {}),
  };
}

/**
 * Write an anonymized outcome receipt to ~/.longhorizen/outcomes/<card_id>.json for opted-in cards only.
 * Never exports raw prompts, titles, paths, or account emails, and never treats card completion as an independent review pass.
 */
export async function writeLongHorizonOutcome(
  task: Pick<Task, "id" | "parentId" | "provider" | "model" | "sentModel" | "effort" | "profile" | "checks" | "judged" | "interrupted" | "turns" | "usageRuns" | "codexGoal" | "createdAt" | "longHorizon">,
  repoPath: string,
  resolution: LongHorizonResolution,
  baseDir = defaultHorizonDir(),
): Promise<string | undefined> {
  const meta = task.longHorizon;
  if (!meta) return undefined;
  const resolvedAt = new Date().toISOString();
  const startMs = Date.parse(task.createdAt || meta.attachedAt);
  const endMs = Date.parse(resolvedAt);
  const elapsedSeconds = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
    ? Math.round((endMs - startMs) / 1000)
    : null;
  const tokensMeasured = typeof task.codexGoal?.tokensUsed === "number" && Number.isFinite(task.codexGoal.tokensUsed)
    ? Math.round(task.codexGoal.tokensUsed)
    : null;
  const payload = {
    version: 1,
    source: "entomatical",
    card_id: task.id,
    objective: task.parentId || task.id,
    input_digest: meta.inputDigest,
    project_hash: crypto.createHash("sha256").update(path.resolve(repoPath), "utf8").digest("hex").slice(0, 16),
    inferred: meta.inferred,
    selected: meta.selected,
    override: meta.override,
    reuse: meta.reuse ?? null,
    advisory: {
      policy: meta.advisory?.policy ?? null,
      through: meta.advisory?.through ?? null,
      model: meta.advisory?.model ?? null,
      effort: meta.advisory?.effort ?? null,
      hold_reason: meta.advisory?.holdReason ?? null,
    },
    provider: task.provider ?? "claude",
    requested_model: task.model || null,
    served_model: task.sentModel || null,
    requested_effort: task.effort || null,
    profile: task.profile?.mode === "strict"
      ? `strict:${task.profile.snapshot.id}@${task.profile.snapshot.revision}`
      : "provider-defaults",
    resolution,
    independent_review_required: true,
    checks_status: task.checks?.status ?? null,
    judged: task.judged ?? null,
    interrupted: task.interrupted === true,
    turns: typeof task.turns === "number" ? task.turns : null,
    usage_runs: Array.isArray(task.usageRuns) ? task.usageRuns.length : 0,
    tokens_measured: tokensMeasured,
    created_at: task.createdAt || meta.attachedAt,
    resolved_at: resolvedAt,
    elapsed_seconds: elapsedSeconds,
  };
  const safeId = task.id.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeId) return undefined;
  return writeAtomicJson(path.join(baseDir, "outcomes", safeId + ".json"), payload);
}
