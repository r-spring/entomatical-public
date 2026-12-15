// Model names (plan fix 11, the user, 6 November 2026): a short name means the newest version on its provider.
// Claude is the exception since 17 November 2026: its short names map to CLAUDE_MODEL_IDS, and a full id passes as it is (the user).
import { tryOr } from "./util";

export type ModelProvider = "claude" | "codex" | "grok" | "antigravity";

/** Claude's short names, the ones the board's lists show and a card stores (`task.model`). */
export const CLAUDE_FAMILIES = ["opus", "sonnet", "haiku", "fable"];
/** The full id each short name is handed to Claude Code as (the user, 17 November 2026: "We can use shortcuts in our list, but we don't want to use aliases at the coding level"). */
export const CLAUDE_MODEL_IDS: Record<string, string> = { opus: "claude-opus-5-5", sonnet: "claude-sonnet-5-5", haiku: "claude-haiku-5-5", fable: "claude-fable-5-2" };

/** Claude's full ids from a model sync (src/model-sync.ts): the newest listed id of each family replaces its line above. */
export function setClaudeModelIds(listed: readonly string[]) {
  for (const f of CLAUDE_FAMILIES) { const n = newestOf("claude", f, listed.map(undated)); if (n) CLAUDE_MODEL_IDS[f] = n.startsWith("claude-") ? n : `claude-${n}`; }
  return { ...CLAUDE_MODEL_IDS };
}
/** The id Claude Code is handed for a Claude model name. */
export function claudeModelId(model: string): string;
export function claudeModelId(model: string | undefined): string | undefined;
export function claudeModelId(model: string | undefined) { return model && Object.prototype.hasOwnProperty.call(CLAUDE_MODEL_IDS, model) ? CLAUDE_MODEL_IDS[model] : model; }

export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
/** Every model the claude binary lists (the user, 28 November 2026: every feature lists every model each provider's binary lists). */
export interface ClaudeModel { id: string; label: string; efforts: string[] }
let claudeListed: ClaudeModel[] = [];
const undated = (id: string) => id.replace(/-\d{8}$/, "");

export function parseClaudeModels(raw: unknown): ClaudeModel[] {
  const out: ClaudeModel[] = [], rows = (Array.isArray(raw) ? raw : []).filter((r): r is Record<string, unknown> => !!r && typeof r === "object");
  for (const r of [...rows.filter((x) => x.value !== "default"), ...rows.filter((x) => x.value === "default")]) {
    const id = (typeof r.resolvedModel === "string" ? r.resolvedModel : typeof r.value === "string" ? r.value : "").trim().toLowerCase();
    if (!isExactModel("claude", id) || out.some((m) => m.id === id)) continue;
    const efforts = Array.isArray(r.supportedEffortLevels) ? r.supportedEffortLevels.filter((e): e is string => typeof e === "string" && !!e) : [];
    out.push({ id, label: r.value !== "default" && typeof r.displayName === "string" && r.displayName.trim() ? r.displayName.trim() : modelLabel("claude", id), efforts });
  }
  return out;
}
export function setClaudeListed(models: ClaudeModel[]) { claudeListed = models; }
export const claudeListedModels = (): readonly ClaudeModel[] => claudeListed;

export function claudeChoices(): { value: string; id: string; label: string; efforts: string[] }[] {
  const current = CLAUDE_FAMILIES.map((f) => CLAUDE_MODEL_IDS[f]);
  return [
    ...CLAUDE_FAMILIES.map((f, i) => ({ value: f, id: current[i], label: modelLabel("claude", current[i]), efforts: claudeListed.find((m) => undated(m.id) === undated(current[i]))?.efforts ?? CLAUDE_EFFORTS })),
    ...claudeListed.filter((m) => !current.some((c) => undated(c) === undated(m.id))).map((m) => ({ value: m.id, ...m })),
  ];
}
export const claudeModelOk = (name: string | undefined): boolean => !!name && (CLAUDE_FAMILIES.includes(name) || claudeListed.some((m) => m.id === name));

export function claudeLabel(name: string): string {
  const id = CLAUDE_FAMILIES.map((f) => CLAUDE_MODEL_IDS[f]).find((c, i) => name === CLAUDE_FAMILIES[i] || name === c);
  return id ? modelLabel("claude", id) : claudeListed.find((m) => m.id === name)?.label ?? modelLabel("claude", claudeModelId(name));
}

export function claudeName(model: string): string {
  const id = model.trim().toLowerCase(), family = /^claude-(opus|sonnet|haiku|fable)(?:-[\d-]+)?$/.exec(id)?.[1];
  if (!family) return model;
  const listed = claudeListed.find((m) => m.id === id) ?? claudeListed.find((m) => undated(m.id) === undated(id));
  return listed && undated(listed.id) !== undated(CLAUDE_MODEL_IDS[family]) ? listed.id : family;
}

export const readClaudeModels = (kept: unknown): ClaudeModel[] =>
  (Array.isArray(kept) ? kept : []).filter((m): m is ClaudeModel => !!m && typeof m.id === "string" && isExactModel("claude", m.id) && typeof m.label === "string" && Array.isArray(m.efforts) && m.efforts.every((e: unknown) => typeof e === "string"));

const EFFORT_SUFFIX = /-(low|medium|high|xhigh|max)$/, nums = (text: string | undefined, sep: string | RegExp = ".") => (text ? text.split(sep).map(Number) : []);

/** The family (its short name) and version of a model id or short name on a provider, or undefined. */
export function parseModel(provider: string, name: string): { family: string; version: number[] } | undefined {
  const s = name.trim().toLowerCase();
  let m: RegExpExecArray | null;
  if (provider === "claude") return (m = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:-(\d+(?:-\d+)*))?$/.exec(s)) ? { family: m[1], version: nums(m[2], "-") } : (m = /^claude-([a-z]+)-(\d+(?:-\d+)*)$/.exec(s)) ? { family: m[1], version: nums(m[2], "-") } : undefined;
  if (provider === "codex") return (m = /^gpt-(\d+(?:\.\d+)*)-([a-z]+)$/.exec(s)) ? { family: m[2], version: nums(m[1]) } : /^[a-z]+$/.test(s) && s !== "gpt" ? { family: s, version: [] } : undefined;
  if (provider === "grok") return (m = /^grok-(\d+(?:\.\d+)*)(?:-([a-z]+)(?:-[a-z0-9.-]+)?)?$/.exec(s)) ? { family: m[2] ?? "grok", version: nums(m[1]) } : /^[a-z]+$/.test(s) ? { family: s, version: [] } : undefined;
  if (provider === "antigravity") {
    const base = s.replace(EFFORT_SUFFIX, "");
    if ((m = /^claude-(opus|sonnet|haiku|fable)-(\d+(?:-\d+)*)$/.exec(base))) return { family: m[1], version: nums(m[2], "-") };
    if ((m = /^gemini-(\d+(?:\.\d+)*)-([a-z]+)$/.exec(base))) return { family: m[2], version: nums(m[1]) };
    if ((m = /^gpt-oss-(\d+)b$/.exec(base))) return { family: "gpt-oss", version: [Number(m[1])] };
    return /^(?:[a-z]+|gpt-oss)$/.test(base) ? { family: base, version: [] } : undefined;
  }
  return undefined;
}

/** Versions compare as numbers, part by part (6.1 > 6 > 5.6), never as text. */
export function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? -1) - (b[i] ?? -1); if (d) return d; }
  return 0;
}

const EFFORT_RANK: Record<string, number> = { low: 0, medium: 1, xhigh: 2, max: 3, high: 4 };
const effortRank = (id: string) => { const m = EFFORT_SUFFIX.exec(id); return m ? EFFORT_RANK[m[1]] : 5; };
const pickNewer = (prev: { id: string; version: number[] } | undefined, id: string, version: number[]) => {
  const d = prev ? compareVersions(version, prev.version) : 1;
  return d > 0 || (d === 0 && effortRank(id) > effortRank(prev!.id)) ? { id, version } : prev!;
};

/** The newest offered id of a family, or undefined. */
export function newestOf(provider: string, family: string, offered: readonly string[]): string | undefined {
  let best: { id: string; version: number[] } | undefined;
  for (const id of offered) { const p = parseModel(provider, id); if (p && p.family === family && p.version.length && isExactModel(provider, id)) best = pickNewer(best, id, p.version); }
  return best?.id;
}

/** The short names a provider offers now, each with the id it runs, in the order the provider lists them. */
export function shortNames(provider: string, offered: readonly string[]): { name: string; id: string }[] {
  if (provider === "claude") return CLAUDE_FAMILIES.map((name) => ({ name, id: name }));
  const order: string[] = [], best = new Map<string, { id: string; version: number[] }>();
  for (const id of offered) {
    const p = parseModel(provider, id);
    if (!p) continue;
    if (!best.has(p.family) && !order.includes(p.family)) order.push(p.family);
    if (p.version.length && isExactModel(provider, id)) best.set(p.family, pickNewer(best.get(p.family), id, p.version));
  }
  return order.flatMap((name) => { const pick = best.get(name); return pick ? [{ name, id: pick.id }] : []; });
}

export function modelName(provider: string, name: string): string {
  const p = parseModel(provider, name);
  return p?.version.length && !(provider === "antigravity" && EFFORT_SUFFIX.test(name.trim().toLowerCase())) ? p.family : name;
}

/** "Fable 5.2", "Astra 6.2": a versioned id's name and version, for a menu (the user, 23 November 2026: no bare short names); any other name as it is. */
export const modelLabel = (provider: string, id: string): string => { const p = parseModel(provider, id); return p?.version.length ? `${familyLabel(p.family)} ${p.version.filter((n) => n < 1e7).join(".")}` : id; };
/** "Sol", "Opus", "GPT-OSS": a short name for a menu. */
export const familyLabel = (family: string) => (family === "gpt-oss" ? "GPT-OSS" : family.charAt(0).toUpperCase() + family.slice(1));

/**
 * The id to launch for a name. hidden: ids the provider lists but hides (Codex's, CodexModel.hidden; the user, 28 November 2026: "list the hidden ones too").
 */
export function resolveModel(provider: string, name: string, offered: readonly string[], hidden: readonly string[] = []): string {
  if (hidden.includes(name) && isExactModel(provider, name)) return name;
  if (hidden.length) offered = offered.filter((o) => !hidden.includes(o));
  const p = parseModel(provider, name);
  if (provider === "claude") {
    const s = name.trim().toLowerCase();
    if (p) return claudeModelId(claudeName(s.startsWith("claude-") ? s : `claude-${s}`));
    throw new Error(`Unknown model ${name}. Valid: ${CLAUDE_FAMILIES.join(", ")}, or a full id of one of them.`);
  }
  // An exact id the provider lists runs as it is (the user, 23 November 2026: the menus list every model, so a pick is that model).
  if (offered.includes(name) && isExactModel(provider, name)) return name;
  const effort = provider === "antigravity" ? EFFORT_SUFFIX.exec(name.trim().toLowerCase())?.[1] : undefined;
  const id = p && newestOf(provider, p.family, effort ? offered.filter((o) => EFFORT_SUFFIX.exec(o)?.[1] === effort) : offered);
  if (id) return id;
  if (offered.includes(name)) return name;
  const valid = shortNames(provider, offered).map((n) => n.name);
  throw new Error(`Unknown model ${name}. Valid: ${valid.length ? `${valid.join(", ")}, or a full id of one of them` : "none listed yet"}.`);
}

/** resolveModel without the throw, for display. */
export const tryResolve = (provider: string, name: string | undefined, offered: readonly string[], hidden: readonly string[] = []): string | undefined =>
  name ? tryOr(() => resolveModel(provider, name, offered, hidden), undefined) : undefined;

/** Names a provider resolves itself: never sent as a model (the user, 17 November 2026), including moving ids such as grok-4-latest or gemini-flash-preview. */
const ALIASES = /^(default|auto|latest|best|recommended)$|(^|-)(latest|preview)$/i;
/** Whether a model id is exact (the user, 17 November 2026: "All models from all providers must be called by their exact model names so there is never a mixup for any reason."). */
export function isExactModel(provider: string, id: string | undefined): boolean {
  const s = id?.trim();
  if (!s || ALIASES.test(s)) return false;
  const p = parseModel(provider, s);
  if (provider === "claude") return !!p?.version.length && /^claude-/i.test(s);
  return p ? p.version.length > 0 : /[-\d]/.test(s);
}
const PROVIDER_LABELS: Record<string, string> = { claude: "Claude Code", codex: "Codex", grok: "Grok", antigravity: "Antigravity" };
/** The id as it is when it is exact (isExactModel); otherwise a plain refusal that names the model that would have been sent. */
export function exactModel(provider: string, id: string | undefined): string {
  if (isExactModel(provider, id)) return id!.trim();
  throw new Error(`${PROVIDER_LABELS[provider] ?? provider} would be handed ${id?.trim() ? `"${id.trim()}"` : "no model"}, not an exact model id, so nothing was started. Entomatical names every model by its exact id.`);
}
