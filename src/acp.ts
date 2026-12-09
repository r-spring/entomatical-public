// ACP transport for Grok and Antigravity. It does not read or write provider credentials.
import { execFile, spawn, ChildProcessWithoutNullStreams } from "child_process";
import { createInterface } from "readline";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { exactModel, familyLabel, isExactModel, newestOf, parseModel, tryResolve } from "./models";
import { ownPids } from "./acpSessions";
import { programCommand, programPath } from "./program";
import type { Usage, UsageWindow } from "./sessions";

export type AcpProvider = "grok" | "antigravity";
export interface AcpOption { id: string; name: string; category?: string; currentValue?: string; values: { value: string; name: string }[] }
export const ACP_PERMISSION_LABELS: Record<string, string> = { allow_once: "Allow once", allow_always: "Allow always", reject_once: "Reject once", reject_always: "Reject always" };
type JsonObject = Record<string, any>;
type Pending = { resolve: (value: any) => void; reject: (error: Error) => void };

export interface GrokWeeklyQuota { percentUsed: number; readAt: string; resetsAt?: string }

/** The Antigravity models a task can pick (the user, 6 November 2026: only Opus and Argon; 14 November 2026: Carbon too), each the newest version `agy models` lists (fix 11: claude-opus-5-5 and gemini-4-argon on 6 November 2026,
 *  gemini-4-carbon on 14 November 2026), passed to agy as --model and --effort. Opus stays first, so it stays preselected. agy 1.5.2
 *  offers low, medium and high for each and refuses max ("claude-opus-5-5 has no "max" effort"), so the default is the highest it
 *  offers: the user asked for max by default. */
export const ANTIGRAVITY_FAMILIES = ["neon", "opus", "argon", "carbon"];
export const ANTIGRAVITY_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const ANTIGRAVITY_DEFAULT_EFFORT = "high";
const EFFORT_IN_ID = /-(low|medium|high|xhigh|max)$/;
const EFFORT_IN_LABEL = /\s*\((low|medium|high|xhigh|extra(?:\s+high)?|max)\)$/i;
/** What `agy models` last listed for this machine's sign-in; undefined until it answered (no agy, or not asked yet). */
let agyListed: [string, string][] | undefined;
/** `agy models` output: one "id<TAB>name" line per model, after a "Fetching available models..." line. */
export const parseAgyModels = (text: string): [string, string][] =>
  text.split(/\r?\n/).map((l) => l.split("\t")).filter((p) => p.length === 2 && /^[\w.-]+$/.test(p[0].trim()) && p[1].trim()).map(([id, name]) => [id.trim(), name.trim()]);
export const setAntigravityModels = (models: [string, string][] | undefined) => { agyListed = models; };
/** The ids `agy models` last listed, as listed (some carry their effort: claude-opus-5-5-high, gemini-4-neon-xhigh); [] before it answered. */
export const antigravityListed = (): string[] => (agyListed ?? []).map(([id]) => id);
/**
 * `agy models` grouped by base model id (stripping any trailing effort suffix) with each model's available effort levels in
 * ANTIGRAVITY_EFFORTS order. Matches `agy acp`'s model/thought_level split and `agy --model <base> --effort <level>`.
 */
export function antigravityGrouped(): { id: string; label: string; efforts: string[] }[] {
  const byId = new Map<string, { id: string; label: string; efforts: string[] }>();
  for (const [rawId, rawLabel] of agyListed ?? []) {
    const effort = EFFORT_IN_ID.exec(rawId)?.[1];
    const id = effort ? rawId.replace(EFFORT_IN_ID, "") : rawId;
    const label = effort ? rawLabel.replace(EFFORT_IN_LABEL, "") : rawLabel;
    let entry = byId.get(id);
    if (!entry) { entry = { id, label, efforts: [] }; byId.set(id, entry); }
    if (effort && !entry.efforts.includes(effort)) entry.efforts.push(effort);
  }
  for (const entry of byId.values()) entry.efforts.sort((a, b) => ANTIGRAVITY_EFFORTS.indexOf(a) - ANTIGRAVITY_EFFORTS.indexOf(b));
  return [...byId.values()];
}
/** The effort levels a given Antigravity model accepts (--effort); empty for models with fixed reasoning or ids that already carry an effort suffix. */
export function antigravityEffortsFor(model?: string): string[] {
  if (!model || EFFORT_IN_ID.test(model)) return [];
  const grouped = antigravityGrouped();
  if (grouped.length) {
    const exact = grouped.find((m) => m.id === model);
    if (exact) return exact.efforts;
    const family = parseModel("antigravity", model)?.family;
    if (family) {
      const byFamily = grouped.find((m) => parseModel("antigravity", m.id)?.family === family);
      if (byFamily) return byFamily.efforts;
    }
    return [];
  }
  const family = parseModel("antigravity", model)?.family ?? "";
  if (!ANTIGRAVITY_FAMILIES.includes(family)) return [];
  return family === "neon" ? ["low", "medium", "high", "xhigh"] : ["low", "medium", "high"];
}
/** Whether an Antigravity model accepts a separate --effort flag (empty for fixed-effort models like Orchestrator or ids carrying their own effort suffix). */
export const antigravityTakesEffort = (model?: string) => antigravityEffortsFor(model).length > 0;
/**
 * The models an Antigravity card can pick, as [value, label] (F88, F92). the user, 6 November 2026: "List agy's own models", after
 * linux's sign-in listed neither of his two and agy quietly ran its own default. His preferred families where the sign-in lists
 * them, each the newest version it lists ("Opus (claude-opus-5-5)"; fix 11: a short name always runs the newest); otherwise
 * everything it lists, grouped by base model; the fallback families until agy has answered ("Neon (newest)").
 */
export function antigravityModels(): [string, string][] {
  const ids = antigravityListed();
  if (!ids.length) return ANTIGRAVITY_FAMILIES.map((f) => [f, `${familyLabel(f)} (newest)`]);
  const preferred = ANTIGRAVITY_FAMILIES.map((f) => [f, newestOf("antigravity", f, ids)?.replace(EFFORT_IN_ID, "")] as const).filter(([, id]) => id);
  return preferred.length ? preferred.map(([f, id]) => [f, `${familyLabel(f)} (${id})`]) : antigravityGrouped().map((m) => [m.id, m.label]);
}
/** The form's Antigravity menu: every distinct base model `agy models` lists, paired with agy's own name (efforts are picked in the Effort menu); fallback families until it has answered. */
export const antigravityChoices = (): [string, string][] => (agyListed?.length ? antigravityGrouped().map((m) => [m.id, m.label]) : antigravityModels());
/** The first model offered, at high when it accepts effort. */
export const antigravityDefault = () => {
  const model = antigravityChoices()[0][0];
  const efforts = antigravityEffortsFor(model);
  return { model, effort: efforts.includes(ANTIGRAVITY_DEFAULT_EFFORT) ? ANTIGRAVITY_DEFAULT_EFFORT : efforts[0] };
};
let agyDiscoverInFlight: Promise<{ ok: boolean; ids: string[]; error?: string }> | undefined;
/** Asks agy which models its sign-in has, returning refresh status separately from the retained cache. */
export function discoverAntigravityModelsResult(): Promise<{ ok: boolean; ids: string[]; error?: string }> {
  if (agyDiscoverInFlight) return agyDiscoverInFlight;
  const { file, args, env, verbatim } = acpProgram("antigravity", ["models"]);
  const probe = new Promise<{ ok: boolean; ids: string[]; error?: string }>((resolve) => {
    try {
      const child = execFile(file, args, { env, windowsVerbatimArguments: verbatim, timeout: 20_000, windowsHide: true, encoding: "utf8" }, (error, stdout) => {
        if (error) {
          resolve({ ok: false, ids: [], error: error.message || "agy models failed" });
          return;
        }
        const listed = parseAgyModels(stdout);
        if (listed.length) agyListed = listed;
        resolve({ ok: true, ids: listed.map(([id]) => id) });
      });
      child.unref?.();
    } catch (e) {
      resolve({ ok: false, ids: [], error: e instanceof Error ? e.message : String(e) });
    }
  }).finally(() => { if (agyDiscoverInFlight === probe) agyDiscoverInFlight = undefined; });
  agyDiscoverInFlight = probe;
  return probe;
}
/** Asks agy which models its sign-in has (the account scan, and Connect Antigravity); a failed or slow answer keeps the last list. */
export async function discoverAntigravityModels(): Promise<void> {
  await discoverAntigravityModelsResult();
}
/** Antigravity's permission/execution modes as agy flags (agy --help: --mode accept-edits|auto|plan,
 *  --dangerously-skip-permissions). Ask ("Request review") passes none: agy asks unless its own settings allow the tool. */
export const ANTIGRAVITY_PERMISSIONS: Record<string, string[]> = {
  ask: [],
  edits: ["--mode=accept-edits"],
  auto: ["--mode=auto"],
  plan: ["--mode=plan"],
  bypass: ["--dangerously-skip-permissions"],
};
/** Grok's permission modes as CLI flags (grok --help, Grok Build 1.0.104: --permission-mode default|acceptEdits|auto|dontAsk|bypassPermissions|plan). */
export const GROK_PERMISSIONS: Record<string, string[]> = {
  ask: ["--permission-mode=default"],
  edits: ["--permission-mode=acceptEdits"],
  auto: ["--permission-mode=auto"],
  dontAsk: ["--permission-mode=dontAsk"],
  plan: ["--permission-mode=plan"],
  bypass: ["--permission-mode=bypassPermissions"],
};
/** the user, 6 November 2026: a Grok or Antigravity card runs the provider's most permissive mode unless another is picked (F88). */
export const PROVIDER_DEFAULT_PERMISSION = "bypass";
export const providerPermissionOk = (provider: AcpProvider, permission?: string) =>
  !!permission && Object.hasOwn(provider === "grok" ? GROK_PERMISSIONS : ANTIGRAVITY_PERMISSIONS, permission);
/**
 * A model the form offers, or any version of one (fix 11): gemini-4-neon or neon is Neon; claude-opus-5-5 is Opus; an older
 * gemini-3.7-flash-low is the offered gemini-3.8-flash-low (the effort in agy's own ids must match when present).
 */
export function antigravityModelOk(model?: string): boolean {
  if (!model) return false;
  const grouped = antigravityGrouped().map((m) => m.id);
  const offered = antigravityModels().map(([v]) => v);
  const p = parseModel("antigravity", model);
  if (grouped.includes(model) || offered.includes(model) || antigravityListed().includes(model)) return true;
  if (!p) return false;
  if (grouped.length) {
    return grouped.some((v) => parseModel("antigravity", v)?.family === p.family
      && (!EFFORT_IN_ID.test(model) || antigravityEffortsFor(v).includes(EFFORT_IN_ID.exec(model)![1])));
  }
  return offered.some((v) => parseModel("antigravity", v)?.family === p.family
    && (ANTIGRAVITY_FAMILIES.includes(v) ? !EFFORT_IN_ID.test(model) : EFFORT_IN_ID.exec(v)?.[1] === EFFORT_IN_ID.exec(model)?.[1]));
}
/** Antigravity Orchestrator per-role model and effort overrides (passed to agy via --settings). */
export interface AgyOrchestratorConfig {
  planner?: string;
  plannerEffort?: string;
  executor?: string;
  executorEffort?: string;
}
export interface AgyOrchestratorOptions {
  planners: { id: string; label: string; efforts: string[] }[];
  executors: { id: string; label: string; efforts: string[] }[];
  defaultPlannerFor: Record<string, string>;
  defaultExecutor: string;
}
const ANTIGRAVITY_ORCHESTRATOR_PLANNERS = ["gemini-4-neon", "gemini-4-carbon", "claude-opus-5-5"];
const ANTIGRAVITY_ORCHESTRATOR_EXECUTORS = ["gemini-4-hydrogen", "gemini-4-neon", "claude-sonnet-5-5"];
const EFFORT_DISPLAY_LABELS: Record<string, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max" };
const FALLBACK_BASE_LABELS: Record<string, string> = {
  "gemini-4-neon": "Gemini 4 Neon",
  "gemini-4-carbon": "Gemini 4 Carbon",
  "gemini-4-hydrogen": "Gemini 4 Hydrogen",
  "claude-opus-5-5": "Claude Opus 5.5",
  "claude-sonnet-5-5": "Claude Sonnet 5.5",
};
export const isAntigravityOrchestrator = (model?: string): boolean =>
  !!model && /^gemini-pro-orchestrator(?:-[a-z0-9-]+)?$/i.test(model.trim());
export function normalizeAgyOrchestrator(raw: unknown): AgyOrchestratorConfig | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const pick = (k: keyof AgyOrchestratorConfig) => (typeof r[k] === "string" && r[k].trim() ? r[k].trim() : undefined);
  const out: AgyOrchestratorConfig = {
    ...(pick("planner") ? { planner: pick("planner") } : {}),
    ...(pick("plannerEffort") ? { plannerEffort: pick("plannerEffort") } : {}),
    ...(pick("executor") ? { executor: pick("executor") } : {}),
    ...(pick("executorEffort") ? { executorEffort: pick("executorEffort") } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}
/** Default Planner base id for an Antigravity Orchestrator model when the user leaves Planner on Default. */
export function antigravityOrchestratorDefaultPlanner(model?: string): string | undefined {
  const m = model?.trim().toLowerCase();
  if (m === "gemini-pro-orchestrator-neon") return "gemini-4-neon";
  if (m === "gemini-pro-orchestrator") return "gemini-4-carbon";
  if (m === "gemini-pro-orchestrator-argon") {
    const argon = antigravityGrouped().find((g) => g.id === "gemini-4-argon" && g.efforts.length > 0);
    return argon?.id;
  }
  return undefined;
}
/** Planner and Executor choices (and their effort tiers) for Antigravity Orchestrator cards. */
export function antigravityOrchestratorOptions(): AgyOrchestratorOptions {
  const grouped = antigravityGrouped();
  const pickGroup = (ids: string[]) => {
    if (grouped.length) {
      return ids
        .map((id) => grouped.find((g) => g.id === id && g.efforts.length > 0))
        .filter((g): g is { id: string; label: string; efforts: string[] } => !!g);
    }
    return ids.map((id) => ({
      id,
      label: FALLBACK_BASE_LABELS[id] ?? id,
      efforts: id === "gemini-4-neon" || id === "gemini-4-hydrogen" ? ["low", "medium", "high", "xhigh"] : ["low", "medium", "high"],
    }));
  };
  const plannerIds = [...ANTIGRAVITY_ORCHESTRATOR_PLANNERS];
  if (grouped.some((g) => g.id === "gemini-4-argon" && g.efforts.length > 0)) plannerIds.push("gemini-4-argon");
  const planners = pickGroup(plannerIds);
  const executors = pickGroup(ANTIGRAVITY_ORCHESTRATOR_EXECUTORS);
  const defaultPlannerFor: Record<string, string> = {};
  for (const orch of ["gemini-pro-orchestrator-neon", "gemini-pro-orchestrator", "gemini-pro-orchestrator-argon"]) {
    const def = antigravityOrchestratorDefaultPlanner(orch);
    if (def && planners.some((p) => p.id === def)) defaultPlannerFor[orch] = def;
  }
  const defaultExecutor = executors.find((e) => e.id === "gemini-4-hydrogen")?.id ?? executors[0]?.id ?? "gemini-4-hydrogen";
  return { planners, executors, defaultPlannerFor, defaultExecutor };
}
/** Exact agy display label (e.g. "Gemini 4 Neon (XHigh)") for a base model + effort, required by agy --settings. */
export function antigravityVariantLabel(baseModel: string, effort: string): string | undefined {
  const base = baseModel.trim(), eff = effort.trim().toLowerCase();
  if (!base || !eff) return undefined;
  if (agyListed?.length) {
    return agyListed.find(([id]) => id === `${base}-${eff}`)?.[1];
  }
  const baseLabel = FALLBACK_BASE_LABELS[base];
  const effLabel = EFFORT_DISPLAY_LABELS[eff];
  return baseLabel && effLabel ? `${baseLabel} (${effLabel})` : undefined;
}
/**
 * Validates Orchestrator Planner/Executor selections and returns resolved variant IDs and display labels.
 * With `fillDefaults` true (Antigravity panel), unspecified Executor falls back to the default Executor at default effort,
 * and unspecified Planner uses the Orchestrator model's default Planner when listed.
 */
export function antigravityOrchestratorVariants(
  model: string | undefined,
  cfg: AgyOrchestratorConfig | undefined,
  fillDefaults = false,
): { plannerId?: string; plannerLabel?: string; executorId?: string; executorLabel?: string } | undefined {
  const norm = normalizeAgyOrchestrator(cfg);
  if (!norm) return undefined;
  if (!isAntigravityOrchestrator(model)) throw new Error("Orchestrator planner/executor settings apply only to Antigravity Orchestrator models.");
  const opts = antigravityOrchestratorOptions();
  let plannerId: string | undefined;
  let plannerLabel: string | undefined;
  const defaultPlanner = antigravityOrchestratorDefaultPlanner(model);
  if (norm.planner || norm.plannerEffort || (fillDefaults && defaultPlanner && opts.planners.some((p) => p.id === defaultPlanner))) {
    const plannerBase = norm.planner || defaultPlanner;
    if (!plannerBase) throw new Error(`Choose a Planner model for ${model} before setting Planner effort.`);
    const plannerEntry = opts.planners.find((p) => p.id === plannerBase);
    if (!plannerEntry) throw new Error(`Unknown Orchestrator planner ${plannerBase}. Valid planners: ${opts.planners.map((p) => p.id).join(", ") || "none"}.`);
    const allowed = plannerEntry.efforts;
    const pEffort = norm.plannerEffort || (allowed.includes(ANTIGRAVITY_DEFAULT_EFFORT) ? ANTIGRAVITY_DEFAULT_EFFORT : allowed[0]);
    if (!pEffort || !allowed.includes(pEffort)) throw new Error(`Unknown planner effort ${norm.plannerEffort} for ${plannerBase}. Valid levels: ${allowed.join(", ")}.`);
    plannerLabel = antigravityVariantLabel(plannerBase, pEffort);
    if (!plannerLabel) throw new Error(`Antigravity does not list ${plannerBase} at ${pEffort} effort.`);
    plannerId = `${plannerBase}-${pEffort}`;
  }
  let executorId: string | undefined;
  let executorLabel: string | undefined;
  if (norm.executor || norm.executorEffort || fillDefaults) {
    const executorBase = norm.executor || opts.defaultExecutor;
    const executorEntry = opts.executors.find((e) => e.id === executorBase);
    if (!executorEntry) throw new Error(`Unknown Orchestrator executor ${executorBase}. Valid executors: ${opts.executors.map((e) => e.id).join(", ") || "none"}.`);
    const allowed = executorEntry.efforts;
    const eEffort = norm.executorEffort || (allowed.includes(ANTIGRAVITY_DEFAULT_EFFORT) ? ANTIGRAVITY_DEFAULT_EFFORT : allowed[0]);
    if (!eEffort || !allowed.includes(eEffort)) throw new Error(`Unknown executor effort ${norm.executorEffort} for ${executorBase}. Valid levels: ${allowed.join(", ")}.`);
    executorLabel = antigravityVariantLabel(executorBase, eEffort);
    if (!executorLabel) throw new Error(`Antigravity does not list ${executorBase} at ${eEffort} effort.`);
    executorId = `${executorBase}-${eEffort}`;
  }
  if (!plannerLabel && !executorLabel) return undefined;
  return {
    ...(plannerId ? { plannerId, plannerLabel } : {}),
    ...(executorId ? { executorId, executorLabel } : {}),
  };
}
/** Validates and translates Orchestrator Planner/Executor selections into agy's --settings.orchestrator payload. */
export function antigravityOrchestratorSettings(model: string | undefined, cfg: AgyOrchestratorConfig | undefined): { orchestrator: { planner?: string; executor?: string } } | undefined {
  const v = antigravityOrchestratorVariants(model, cfg, false);
  if (!v) return undefined;
  return { orchestrator: { ...(v.plannerLabel ? { planner: v.plannerLabel } : {}), ...(v.executorLabel ? { executor: v.executorLabel } : {}) } };
}
/** agy's flags for a task's model, effort and permission; throws on a value the board does not offer. The terminal passes the resolved id. */
export function antigravityArgs(o: { model?: string; effort?: string; permission?: string; agyOrchestrator?: AgyOrchestratorConfig }): string[] {
  if (o.model && !antigravityModelOk(o.model)) throw new Error(`Unknown Antigravity model ${o.model}. Valid models: ${antigravityChoices().map(([id]) => id).join(", ")}${!agyListed?.length ? " (each runs its newest version), or a full id of one of them" : ""}.`);
  if (o.effort) {
    const allowed = o.model ? antigravityEffortsFor(o.model) : ANTIGRAVITY_EFFORTS;
    if (o.model && !allowed.length) throw new Error(`Antigravity's ${o.model} takes no effort level: it runs at the effort agy gives it.`);
    if (!allowed.includes(o.effort)) throw new Error(`Unknown effort level ${o.effort} for Antigravity${o.model ? ` ${o.model}` : ""}. Valid levels: ${allowed.join(", ")}`);
  }
  if (o.permission && !Object.hasOwn(ANTIGRAVITY_PERMISSIONS, o.permission)) throw new Error(`Unknown permission mode ${o.permission}.`);
  const orchSettings = antigravityOrchestratorSettings(o.model, o.agyOrchestrator);
  return [
    ...(o.model ? [`--model=${o.model}`] : []),
    ...(o.effort ? [`--effort=${o.effort}`] : []),
    ...(orchSettings ? [`--settings=${JSON.stringify(orchSettings)}`] : []),
    ...(o.permission ? ANTIGRAVITY_PERMISSIONS[o.permission] : []),
  ];
}
/** agy's flags for headless print mode (`agy -p --output-format=stream-json`), used when custom Orchestrator settings must be passed per session. */
export function antigravityPrintArgs(o: { model: string; permission?: string; agyOrchestrator?: AgyOrchestratorConfig; conversation?: string; prompt: string }): string[] {
  return [
    ...antigravityArgs({ model: o.model, permission: o.permission ?? "bypass", agyOrchestrator: o.agyOrchestrator }),
    ...(o.conversation ? [`--conversation=${o.conversation}`] : []),
    "--disable-slash-commands",
    "--output-format=stream-json",
    `--print=${o.prompt}`,
  ];
}
/**
 * Grok's flags for a task's model, effort and permission; throws on a value the board does not offer. The model is the exact id the board
 * resolved from `grok models` (Board.grokLaunchModel; grok 1.0.77: "-m, --model <MODEL>  Model ID to use"). The effort is one of the
 * levels Grok advertised (Board.grokEfforts; grok 1.0.100: "--reasoning-effort <EFFORT>  Reasoning effort for reasoning models").
 */
export function grokArgs(o: { model?: string; effort?: string; permission?: string }): string[] {
  if (o.permission && !Object.hasOwn(GROK_PERMISSIONS, o.permission)) throw new Error(`Unknown permission mode ${o.permission}.`);
  if (o.effort && !/^[a-z]+$/.test(o.effort)) throw new Error(`Unknown effort level ${o.effort} for Grok.`);
  return [...(o.model ? [`--model=${exactModel("grok", o.model)}`] : []), ...(o.effort ? [`--reasoning-effort=${o.effort}`] : []), ...(o.permission ? GROK_PERMISSIONS[o.permission] : [])];
}
/**
 * `grok models` output (grok 1.0.77): a "Default model: grok-4.7" line, then "  * grok-4.7 (default)" and "  - grok-4.6" lines.
 * ids: as listed; default: the id it names as its default, if any.
 */
export function parseGrokModels(text: string): { ids: string[]; default?: string } {
  const ids: string[] = [];
  let marked: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*[*-]\s+([\w.-]+)(\s.*)?$/.exec(line); // text after the id and a space (a label, "(default)") is not part of it
    if (!m) continue;
    ids.push(m[1]);
    if (/\(default\)/i.test(m[2] ?? "")) marked = m[1];
  }
  const named = /^\s*Default model:\s*([\w.-]+)\s*$/m.exec(text)?.[1];
  return { ids, default: marked ?? named };
}
/**
 * The exact model id to select on an open ACP session (the user, 17 November 2026: exact ids only): a named model resolved against what
 * the session advertises (the newest id of its family, fix 11), or, with none named, the id the session reports it is on
 * (currentValue), selected explicitly. who names the account in a refusal. Throws when the session advertises no model choice, does
 * not offer the name, or would run a short name or alias such as "auto".
 */
export function acpModelChoice(provider: AcpProvider, options: AcpOption[], asked: string | undefined, who: string): { option: AcpOption; value: string } {
  const option = options.find((o) => o.category === "model");
  const offered = option?.values.map((v) => v.value) ?? [];
  if (!option) throw new Error(`${who} advertises no model choice, so the exact model it would run is unknown and nothing was started.`);
  const value = asked ? tryResolve(provider, asked, offered) : option.currentValue;
  if (!value || !offered.includes(value)) throw new Error(asked ? `${who} does not advertise model ${asked}. It offers: ${offered.join(", ") || "none"}.`
    : `${who} does not say which model it is on, so the exact model is unknown. Add a new card with one of its models, or move this card to another account. It offers: ${offered.join(", ") || "none"}.`);
  if (!isExactModel(provider, value)) throw new Error(`${who} would run "${value}", which is not an exact model id, so nothing was started. Add a new card with one of its exact ids, or move this card to another account: ${offered.filter((v) => isExactModel(provider, v)).join(", ") || "none"}.`);
  return { option, value };
}
const grokSeen = new Map<string, { ids: string[]; default?: string }>();
/**
 * What `grok models` last listed for a profile: its ids, for the form's model menu of a Grok terminal card (the user, 28 November 2026:
 * every model the binary lists), and the default it named, for the "Default: …" entry. asked: whether it has answered yet.
 */
export const grokListed = (grokHome: string) => ({ asked: grokSeen.has(grokHome), ids: grokSeen.get(grokHome)?.ids ?? [], default: grokSeen.get(grokHome)?.default });
/** Keeps a profile's answer for grokListed. A failed read (nothing listed) keeps the ids of the last good one. */
export function rememberGrokModels(grokHome: string, listed: { ids: string[]; default?: string }) {
  const prev = grokSeen.get(grokHome);
  grokSeen.set(grokHome, listed.ids.length ? listed : { ids: prev?.ids ?? [], default: listed.default ?? prev?.default });
}
const grokDiscoverInFlight = new Map<string, Promise<{ ok: boolean; ids: string[]; default?: string; error?: string }>>();
/** Asks `grok models` (with this profile's GROK_HOME) which models it has and which is its default; a failure keeps the last good list and reports ok: false. */
export function discoverGrokModels(grokHome: string): Promise<{ ok: boolean; ids: string[]; default?: string; error?: string }> {
  const inflight = grokDiscoverInFlight.get(grokHome);
  if (inflight) return inflight;
  const { file, args, env, verbatim } = acpProgram("grok", ["models"], grokHome); // no profile: throws, as acpCommand does
  const probe = new Promise<{ ok: boolean; ids: string[]; default?: string; error?: string }>((resolve) => {
    try {
      const child = execFile(file, args, { env, windowsVerbatimArguments: verbatim, timeout: 20_000, windowsHide: true, encoding: "utf8" },
        (error, stdout) => {
          if (error) {
            rememberGrokModels(grokHome, { ids: [] });
            resolve({ ok: false, ids: [], error: error.message || "grok models failed" });
            return;
          }
          const listed = parseGrokModels(stdout);
          rememberGrokModels(grokHome, listed);
          resolve({ ok: true, ...listed });
        });
      child.unref?.();
    } catch (e) {
      rememberGrokModels(grokHome, { ids: [] });
      resolve({ ok: false, ids: [], error: e instanceof Error ? e.message : String(e) });
    }
  }).finally(() => { if (grokDiscoverInFlight.get(grokHome) === probe) grokDiscoverInFlight.delete(grokHome); });
  grokDiscoverInFlight.set(grokHome, probe);
  return probe;
}

/** The agent owns authentication. Remove ambient keys so a selected CLI login is not silently replaced. */
export const ANTIGRAVITY_AUTH_ENV = ["GEMINI_HOME", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "AGY_ADC_AUTH"];

/** The installed grok or agy itself, in the folder its installer uses. */
function installedAcp(provider: AcpProvider, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
  const exe = platform === "win32" ? ".exe" : "";
  const installed = provider === "grok" ? [path.join(os.homedir(), ".grok", "bin", `grok${exe}`)]
    : [path.join(os.homedir(), ".gemini", "bin", `agy${exe}`), ...(env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, "agy", "bin", `agy${exe}`)] : [])];
  return installed.find((file) => fs.existsSync(file));
}

/** The grok or agy program itself, for a terminal that starts it directly (node-pty, the agy terminal): installed, else from PATH. */
export function acpBinary(provider: AcpProvider, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return installedAcp(provider, env, platform) ?? programPath(provider === "grok" ? "grok" : "agy", env, platform);
}

/**
 * How to start grok or agy with `args`, and the environment it gets (its own sign-in only). Not installed: from PATH, never from the
 * working folder (audit of 3 December 2026, finding 1). Pass `verbatim` on as windowsVerbatimArguments.
 */
export function acpProgram(provider: AcpProvider, args: string[], grokHome?: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform):
  { file: string; args: string[]; env: NodeJS.ProcessEnv; verbatim?: true } {
  const clean = { ...env };
  const clear = (...names: string[]) => { for (const key of Object.keys(clean)) if (names.includes(key.toUpperCase())) delete clean[key]; };
  clear("ENTOMATICAL_OPERATOR_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "ASANA_PAT");
  if (provider === "grok") {
    if (!grokHome) throw new Error("Choose a Grok profile before starting a task.");
    clear("GROK_HOME", "XAI_API_KEY", "GROK_DEPLOYMENT_KEY");
    clean.GROK_HOME = grokHome;
  } else clear(...ANTIGRAVITY_AUTH_ENV);
  const installed = installedAcp(provider, env, platform);
  if (installed) return { file: installed, args, env: clean };
  // Fixed arguments only: a .cmd shim goes through cmd.exe, by full paths, with no prompt or card path on its command line.
  return { ...programCommand(provider === "grok" ? "grok" : "agy", args, clean, platform), env: clean };
}

/** How to start grok or agy as an ACP agent (see acpProgram). */
export function acpCommand(provider: AcpProvider, grokHome?: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform) {
  return acpProgram(provider, provider === "grok" ? ["agent", "stdio"] : ["acp"], grokHome, env, platform);
}

function killAcpChild(child: ChildProcessWithoutNullStreams, detached: boolean): void {
  const pid = child.pid;
  const aliveChild = () => child.exitCode === null && child.signalCode === null;
  try { child.stdin.end(); } catch { /* closed */ }
  if (!pid || !aliveChild()) {
    try { child.kill(); } catch { /* already gone */ }
    return;
  }
  if (process.platform === "win32") {
    execFile(programPath("taskkill"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, (error) => {
      if (error && aliveChild()) try { child.kill(); } catch { /* already gone */ }
    });
    return;
  }
  const send = (sig: NodeJS.Signals) => {
    if (detached) {
      try { process.kill(-pid, sig); return; } catch { /* fall back to direct child */ }
    }
    try { child.kill(sig); } catch { /* already gone */ }
  };
  send("SIGTERM");
  const escalate = setTimeout(() => { if (aliveChild()) send("SIGKILL"); }, 3000);
  escalate.unref?.();
  child.once("exit", () => clearTimeout(escalate));
}

/** A connection owns one conversation. Loading a previous session is conditional on the agent's capability. */
export class AcpSession {
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private closed = false;
  private sessionId?: string;
  private busy = false;
  private configOptions: JsonObject[] = [];
  private modes: JsonObject[] = [];
  private readonly reader;
  get isClosed(): boolean { return this.closed; }

  constructor(readonly child: ChildProcessWithoutNullStreams,
    private readonly onUpdate: (update: JsonObject) => void = () => {},
    private readonly onPermission: (request: JsonObject) => Promise<string | undefined> = async () => undefined,
    private readonly detached = false) {
    this.reader = createInterface({ input: child.stdout });
    this.reader.on("line", (line) => {
      let message: JsonObject;
      try { message = JSON.parse(line); } catch { return; }
      if (!message || typeof message !== "object") return;
      if (typeof message.method === "string" && message.id !== undefined) {
        void this.respond(message);
      } else if (typeof message.method === "string") {
        if (message.method === "session/update" && this.sessionId && message.params?.sessionId === this.sessionId) {
          const update = message.params.update;
          if (update?.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) this.configOptions = update.configOptions;
          this.onUpdate(update);
        }
      } else if (typeof message.id === "number") {
        const p = this.pending.get(message.id);
        if (!p) return;
        this.pending.delete(message.id);
        if (message.error) p.reject(new Error(message.error.message || "Agent rejected the request.")); else p.resolve(message.result);
      }
    });
    child.on("error", (error) => this.fail(error));
    child.on("exit", () => this.fail(new Error("Agent exited before completing the request.")));
    child.stdin.on("error", (error) => this.fail(error));
    child.stdout.on("error", (error) => this.fail(error));
    child.stderr.on("error", () => { /* drained */ });
    // stderr is drained, but not copied into conversation history or exposed as identity information.
    child.stderr.resume();
  }

  private write(message: JsonObject) {
    if (this.closed || !this.child.stdin.writable) throw new Error("Agent connection is closed.");
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }
  private request(method: string, params: JsonObject): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      try { this.write({ id, method, params }); } catch (error) { this.pending.delete(id); reject(error); }
    });
  }
  private async respond(message: JsonObject) {
    if (message.method !== "session/request_permission") {
      this.onUpdate({ sessionUpdate: "unsupported_client_request", method: String(message.method).slice(0, 120) });
      try { this.write({ id: message.id, error: { code: -32601, message: "Unsupported client method" } }); } catch { /* closed */ }
      return;
    }
    let chosen: string | undefined;
    try { if (!this.closed && this.sessionId && message.params?.sessionId === this.sessionId) chosen = await this.onPermission(message.params); } catch { /* refused */ }
    if (this.closed) return;
    const options = Array.isArray(message.params?.options) ? message.params.options : [];
    const matching = options.filter((option: JsonObject) => typeof chosen === "string" && option?.optionId === chosen);
    const allowed = matching.length === 1 && Object.hasOwn(ACP_PERMISSION_LABELS, matching[0].kind);
    try { this.write({ id: message.id, result: { outcome: allowed ? { outcome: "selected", optionId: chosen } : { outcome: "cancelled" } } }); } catch { /* closed */ }
  }
  private fail(error: Error) {
    if (this.closed) return;
    this.closed = true;
    this.reader.close();
    try { this.child.stdin.destroy(); } catch { /* closed */ }
    try { this.child.stdout.destroy(); } catch { /* closed */ }
    try { this.child.stderr.destroy(); } catch { /* closed */ }
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
  }
  private async initialize() {
    const init = await this.request("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "entomatical", version: "1" } });
    if (init?.protocolVersion !== 1) throw new Error("The agent does not support ACP version 1.");
    return init;
  }
  /** The same read-only request as Grok Build's /usage. It needs neither a conversation nor a model turn. */
  async grokWeeklyQuota(): Promise<GrokWeeklyQuota | undefined> {
    await this.initialize();
    const { config } = await this.request("_x.ai/billing", {}) ?? {};
    const percentUsed = config?.creditUsagePercent, period = config?.currentPeriod;
    if (typeof period?.type === "string" && period.type !== "USAGE_PERIOD_TYPE_WEEKLY") return undefined;
    if (period?.type !== "USAGE_PERIOD_TYPE_WEEKLY" || typeof percentUsed !== "number" || !Number.isFinite(percentUsed) || percentUsed < 0 || percentUsed > 100) {
      throw new Error("Grok did not report a weekly usage percentage. Check /usage in Grok.");
    }
    const end = typeof period.end === "string" ? Date.parse(period.end) : NaN;
    if (period.end != null && !Number.isFinite(end)) throw new Error("Grok reported an invalid weekly reset time.");
    return { percentUsed, readAt: new Date().toISOString(), ...(Number.isFinite(end) ? { resetsAt: new Date(end).toISOString() } : {}) };
  }
  async open(cwd: string, resumeId?: string, mcpServers: { name: string; command: string; args: string[]; env: { name: string; value: string }[] }[] = []): Promise<string> {
    const timer = setTimeout(() => { this.fail(new Error("Agent did not initialize within 30 seconds.")); killAcpChild(this.child, this.detached); }, 30_000);
    timer.unref?.();
    try {
    const init = await this.initialize();
    const canResume = init?.agentCapabilities?.sessionCapabilities?.resume != null;
    if (resumeId && !canResume && !init?.agentCapabilities?.loadSession) throw new Error("This agent cannot load an existing ACP session.");
    const method = !resumeId ? "session/new" : canResume ? "session/resume" : "session/load";
    // session/load may replay prior updates before its response, which must not be confused with a new turn.
    const result = await this.request(method, { cwd, mcpServers, ...(resumeId ? { sessionId: resumeId } : {}) });
    const id = resumeId ?? result?.sessionId;
    if (typeof id !== "string" || !id || id.length > 256 || /[\x00-\x1f\x7f]/.test(id)) throw new Error("The agent did not return a valid session ID.");
    this.sessionId = id;
    this.configOptions = Array.isArray(result?.configOptions) ? result.configOptions : [];
    this.modes = Array.isArray(result?.modes?.availableModes) ? result.modes.availableModes : [];
    return id;
    } finally { clearTimeout(timer); }
  }
  /** A safe, bounded snapshot suitable for a task card; no account or credential material. */
  options(): AcpOption[] {
    const options = this.configOptions.filter((item) => item.type === "select" && ["model", "thought_level", "mode"].includes(item.category)
      && typeof item.id === "string" && item.id.length <= 120 && typeof item.name === "string" && Array.isArray(item.options))
      .slice(0, 20).map((item) => ({ id: item.id, name: item.name.slice(0, 120),
        ...(typeof item.category === "string" ? { category: item.category.slice(0, 80) } : {}),
        ...(typeof item.currentValue === "string" ? { currentValue: item.currentValue.slice(0, 200) } : {}),
        values: item.options.flatMap((entry: JsonObject) => Array.isArray(entry.options) ? entry.options : [entry])
          .filter((entry: JsonObject) => typeof entry?.value === "string" && typeof entry?.name === "string" && entry.value.length <= 200)
          .slice(0, 100).map((entry: JsonObject) => ({ value: entry.value, name: entry.name.slice(0, 120) })) }));
    if (!options.some((option) => option.category === "mode") && this.modes.length) options.push({ id: "__acp_mode", name: "Mode", category: "mode", currentValue: undefined,
      values: this.modes.filter((mode) => typeof mode.id === "string" && typeof mode.name === "string" && mode.id.length <= 200).slice(0, 100).map((mode) => ({ value: mode.id, name: mode.name.slice(0, 120) })) });
    return options;
  }
  /** Only selections explicitly advertised by this session may be sent back to the agent. Bounded by a startup deadline (RT-15). */
  async configure(id: string, value: string, timeoutMs = 30_000): Promise<void> {
    if (!this.sessionId) throw new Error("Open the agent session first.");
    const runBounded = async <T>(work: () => Promise<T>): Promise<T> => {
      const timer = setTimeout(() => {
        this.fail(new Error(`Agent did not apply ${id} within ${Math.max(1, Math.ceil(timeoutMs / 1000))} seconds.`));
        killAcpChild(this.child, this.detached);
      }, timeoutMs);
      timer.unref?.();
      try { return await work(); }
      finally { clearTimeout(timer); }
    };
    const option = this.configOptions.find((item) => item.id === id && item.type === "select");
    if (option && typeof option.id === "string" && Array.isArray(option.options)) {
      const values = option.options.flatMap((item: JsonObject) => Array.isArray(item.options) ? item.options : [item]);
      if (!values.some((item: JsonObject) => item.value === value)) throw new Error(`The agent did not offer ${id} ${value}.`);
      const result = await runBounded(() => this.request("session/set_config_option", { sessionId: this.sessionId, configId: option.id, value }));
      if (!Array.isArray(result?.configOptions)) throw new Error("The agent did not confirm its configuration.");
      this.configOptions = result.configOptions;
      if (!this.configOptions.some((item) => item.id === option.id && item.currentValue === value)) throw new Error(`The agent did not apply ${id} ${value}.`);
      return;
    }
    if (id === "__acp_mode" && this.modes.some((mode) => mode.id === value)) {
      await runBounded(() => this.request("session/set_mode", { sessionId: this.sessionId, modeId: value }));
      return;
    }
    throw new Error(`The agent did not advertise a ${id} selector.`);
  }
  async prompt(text: string): Promise<string> {
    if (!this.sessionId) throw new Error("Open the agent session first.");
    if (this.busy) throw new Error("The agent is already handling a turn.");
    this.busy = true;
    try {
      const result = await this.request("session/prompt", { sessionId: this.sessionId, prompt: [{ type: "text", text }] });
      if (typeof result?.stopReason !== "string") throw new Error("The agent did not report a turn outcome.");
      return result.stopReason;
    } finally { this.busy = false; }
  }
  cancel() { if (this.sessionId && this.busy) try { this.write({ method: "session/cancel", params: { sessionId: this.sessionId } }); } catch { /* closed */ } }
  close(killChild = true) {
    if (killChild) try { this.child.stdin.end(); } catch { /* closed */ }
    this.fail(new Error("Agent connection closed."));
    if (killChild) killAcpChild(this.child, this.detached);
  }
}

/**
 * The advertised mode an unattended Ask card runs in: a value of the agent's own `mode` option whose id or name says it asks first
 * (ask, approve, approval, confirm, untrusted, manual), else one that says read-only, else one named plan. A value whose words also
 * say it allows without asking (auto, accept, always, bypass, yolo, skip, allow, full, dangerous) never counts. Only ids the agent
 * advertised are returned; nothing is invented. Live 6 November 2026: Grok advertised no mode; Antigravity advertised default,
 * accept-edits and plan, and in default it ran a shell command and wrote a file without any permission request.
 */
export function askMode(options: AcpOption[]): { option: AcpOption; value: string } | undefined {
  const option = options.find((o) => o.category === "mode");
  if (!option) return undefined;
  const words = (v: { value: string; name: string }) => `${v.value} ${v.name}`.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const allows = new Set(["auto", "accept", "always", "bypass", "yolo", "skip", "allow", "full", "dangerous", "dangerously"]);
  const candidates = option.values.filter((v) => !words(v).some((w) => allows.has(w)));
  const tests: ((w: string[]) => boolean)[] = [
    (w) => w.some((x) => ["ask", "approve", "approval", "confirm", "untrusted", "manual"].includes(x)),
    (w) => w.includes("readonly") || w.some((x, i) => x === "read" && w[i + 1] === "only"),
    (w) => w.includes("plan"),
  ];
  for (const test of tests) { const found = candidates.find((v) => test(words(v))); if (found) return { option, value: found.value }; }
  return undefined;
}

/** Why an unattended Grok or Antigravity card cannot run with Ask on this account (askMode found nothing). */
export function noAskMode(account: string | undefined, options: AcpOption[] | undefined): string {
  const modes = options?.find((o) => o.category === "mode")?.values.map((v) => v.value) ?? [];
  return `${account ?? "This agent"} advertises no mode that asks for approval (modes: ${modes.join(", ") || "none"}), so Ask cannot be enforced on an unattended card. Use Bypass, or a Claude or Codex account.`;
}

export function startAcp(provider: AcpProvider, cwd: string, grokHome?: string, onUpdate?: (update: JsonObject) => void,
  onPermission?: (request: JsonObject) => Promise<string | undefined>, env: NodeJS.ProcessEnv = process.env): AcpSession {
  const run = acpCommand(provider, grokHome, env);
  const detached = process.platform !== "win32";
  const child = spawn(run.file, run.args, { cwd, env: run.env, windowsHide: true, detached, windowsVerbatimArguments: run.verbatim });
  const pid = child.pid;
  if (pid) { ownPids.add(pid); child.on("exit", () => ownPids.delete(pid)); } // the board's own session, never a found one
  return new AcpSession(child, onUpdate, onPermission, detached);
}

export async function queryGrokWeeklyQuota(dir: string, signal: AbortSignal): Promise<GrokWeeklyQuota | undefined> {
  signal.throwIfAborted();
  const session = startAcp("grok", dir, dir);
  const stop = () => { try { session.child.stdin.end(); } catch { /* closed */ } session.close(); };
  const timer = setTimeout(stop, 20_000);
  timer.unref?.();
  signal.addEventListener("abort", stop, { once: true });
  try { return await session.grokWeeklyQuota(); }
  finally { clearTimeout(timer); signal.removeEventListener("abort", stop); stop(); }
}

function parseAgyWindowMinutes(window: unknown, name: unknown): number | undefined {
  const w = typeof window === "string" ? window.trim().toLowerCase() : "";
  if (w === "weekly" || w === "week") return 7 * 1440;
  let m = /^(\d+)\s*h(?:ours?)?$/.exec(w);
  if (m) return Number(m[1]) * 60;
  m = /^(\d+)\s*d(?:ays?)?$/.exec(w);
  if (m) return Number(m[1]) * 1440;
  m = /^(\d+)\s*m(?:in(?:utes?)?)?$/.exec(w);
  if (m) return Number(m[1]);
  const n = typeof name === "string" ? name : "";
  if (/\b(?:five|5)[- ]?hour\b/i.test(n)) return 300;
  if (/\b(?:weekly|7[- ]?day)\b/i.test(n)) return 7 * 1440;
  return undefined;
}

function agyJsonMessage(parsed: any): string | undefined {
  if (!parsed || typeof parsed !== "object") return undefined;
  const err = typeof parsed.error === "string" ? parsed.error.trim()
    : typeof parsed.error?.message === "string" ? parsed.error.message.trim() : "";
  if (err) return err;
  const resp = typeof parsed.response === "string" ? parsed.response.split(/\r?\n/).find((l: string) => l.trim())?.trim() : "";
  return resp || undefined;
}

function parseAgyJson(text: string): any {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try { return JSON.parse(trimmed); } catch {
    const start = trimmed.indexOf("{");
    if (start >= 0) {
      try { return JSON.parse(trimmed.slice(start)); } catch { return undefined; }
    }
    return undefined;
  }
}

/** Parses `agy usage --json` output into Entomatical's `Usage` shape with `% used` per model-group bucket. */
export function parseAntigravityUsage(text: string, at = Date.now()): Usage {
  const parsed = parseAgyJson(text);
  if (!parsed || typeof parsed !== "object") throw new Error("Antigravity did not return readable quota usage.");
  if (typeof parsed.status === "string" && parsed.status.toUpperCase() !== "SUCCESS") {
    throw new Error(agyJsonMessage(parsed) || "Antigravity did not report quota usage. Try signing in again.");
  }
  const groups = parsed.command?.data?.groups;
  const windows: UsageWindow[] = [];
  if (Array.isArray(groups)) {
    for (const g of groups) {
      const group = typeof g?.name === "string" && g.name.trim() ? g.name.trim() : undefined;
      const groupDescription = typeof g?.description === "string" && g.description.trim() ? g.description.trim() : undefined;
      const groupWindows: UsageWindow[] = [];
      for (const b of Array.isArray(g?.buckets) ? g.buckets : []) {
        const minutes = parseAgyWindowMinutes(b?.window, b?.name);
        const rem = b?.remaining_fraction;
        if (!minutes || !(minutes > 0) || typeof rem !== "number" || !Number.isFinite(rem) || rem < 0 || rem > 1) continue;
        // Guarantee pct === 100 ONLY when remaining_fraction <= 0 so nearly-empty quota never falsely triggers lockout.
        const pct = rem <= 0 ? 100 : rem >= 1 ? 0 : Math.min(99.9, Math.round((1 - rem) * 1000) / 10);
        const resetMs = typeof b?.reset_time === "string" ? Date.parse(b.reset_time) : NaN;
        const resets = Number.isFinite(resetMs) && resetMs > 0 ? Math.round(resetMs / 1000) : undefined;
        groupWindows.push({
          minutes,
          pct,
          ...(resets !== undefined ? { resets } : {}),
          ...(group ? { group } : {}),
          ...(groupDescription ? { groupDescription } : {}),
        });
      }
      groupWindows.sort((a, b) => a.minutes - b.minutes);
      windows.push(...groupWindows);
    }
  }
  if (!windows.length) throw new Error(agyJsonMessage(parsed) || "Antigravity did not report quota usage. Try signing in again.");
  return { at, source: "query", windows };
}

/** Queries `agy usage --json` without opening a session or model turn. */
export function queryAntigravityUsage(signal?: AbortSignal): Promise<Usage> {
  if (signal?.aborted) return Promise.reject(new Error("Usage refresh cancelled."));
  const { file, args, env, verbatim } = acpProgram("antigravity", ["usage", "--json"]);
  return new Promise<Usage>((resolve, reject) => {
    let settled = false;
    let child: ReturnType<typeof execFile> | undefined;
    const finish = (err?: Error, usage?: Usage) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      if (err) reject(err); else resolve(usage!);
    };
    const onAbort = () => {
      try { child?.kill(); } catch { /* already gone */ }
      finish(new Error("Usage refresh cancelled."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      child = execFile(file, args, { env, windowsVerbatimArguments: verbatim, timeout: 20_000, windowsHide: true, encoding: "utf8" }, (error, stdout, stderr) => {
        if (settled) return;
        if (error) {
          const parsed = typeof stdout === "string" ? parseAgyJson(stdout) : undefined;
          const jsonMsg = agyJsonMessage(parsed);
          const errLine = typeof stderr === "string" ? stderr.split(/\r?\n/).find((l) => l.trim())?.trim() : "";
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            finish(new Error("Could not start Antigravity to refresh usage. Check that agy is installed."));
          } else {
            finish(new Error(jsonMsg || errLine || "Could not refresh Antigravity usage. Check that Antigravity is installed and signed in."));
          }
          return;
        }
        try { finish(undefined, parseAntigravityUsage(typeof stdout === "string" ? stdout : "")); }
        catch (e) { finish(e instanceof Error ? e : new Error(String(e))); }
      });
      child.unref?.();
    } catch (e) {
      finish(e instanceof Error ? e : new Error(String(e)));
    }
  });
}

/**
 * Neither CLI writes its version into a session's files (checked 17 November 2026), so a session's harness stays unknown, with where it
 * was looked for. Grok 1.0.77: <GROK_HOME>/sessions/<cwd>/<id>/summary.json and prompt_context.json name the model, not the CLI build.
 * agy 1.5.10: conversations/<id>.db holds protobuf blobs, and its log names the version per CLI start, not per conversation.
 */
export const acpHarness = (provider: AcpProvider) => ({ unknown: provider === "grok"
  ? "grok: its session files (<GROK_HOME>/sessions/<cwd>/<session>/summary.json, prompt_context.json) record the model, not the CLI version"
  : "antigravity: its conversation store (~/.gemini/antigravity-cli/conversations/<session>.db) does not record the CLI version readably; its log records it per CLI start, not per conversation" });
