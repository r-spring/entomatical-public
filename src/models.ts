// Model names (plan fix 11, the user, 6 November 2026): a short name means the newest version of that model on its provider, today and
// after every release, and a full id of any version of a family runs the newest version too. Shared and OS-independent: the lists
// come from each provider (Codex model/list, `agy models`, an ACP account's advertised catalog), never from a fixed list here.
// Claude is the exception since 17 November 2026: its short names map to the fixed full ids in CLAUDE_MODEL_IDS below, and a Claude full id passes as it is (the user).
// Since 28 November 2026 Claude's list comes from its binary too (claudeChoices): the four short names, then every other model it lists.
// Since 17 November 2026 only exact ids reach a CLI or an ACP session (isExactModel and exactModel at the end of this file).
export type ModelProvider = "claude" | "codex" | "grok" | "antigravity";

/** Claude's short names, the ones the board's lists show and a card stores (`task.model`). */
export const CLAUDE_FAMILIES = ["opus", "sonnet", "haiku", "fable"];
/**
 * The full id each short name is handed to Claude Code as (the user, 17 November 2026: "We can use shortcuts in our list, but we don't
 * want to use aliases at the coding level, or at the CLI level if we can help it. We want to be specific."). Every Claude launch path
 * maps through claudeModelId at the point of use: a card's settings file `model` (terminal, panel and headless sessions all pass it
 * with --settings), the helper calls' --model (worker.ts) and Finish's resolver (finish.ts headlessClaude). Stored cards keep the short
 * name. It also keeps plan mode on Haiku: Claude Code 2.1.326 plans on Sonnet for the alias `haiku`, not for the full id (F99,
 * docs/evidence/parity-win-2026-11-16/F99-plan-model.md, runs a, b and f).
 * To move to a newer model, change its one line here.
 */
export const CLAUDE_MODEL_IDS: Record<string, string> = {
  opus: "claude-opus-5-5",
  sonnet: "claude-sonnet-5-5",
  haiku: "claude-haiku-5-5",
  fable: "claude-fable-5-2",
};
/** Claude's full ids from a model sync (src/model-sync.ts): the newest listed id of each family replaces its line above; unlisted families keep theirs. */
export function setClaudeModelIds(listed: readonly string[]) {
  for (const family of CLAUDE_FAMILIES) {
    const newest = newestOf("claude", family, listed.map((id) => id.replace(/-\d{8}$/, ""))); // the API's dated ids (…-20251001) name the same model
    if (newest) CLAUDE_MODEL_IDS[family] = newest.startsWith("claude-") ? newest : `claude-${newest}`;
  }
  return { ...CLAUDE_MODEL_IDS };
}
/** The id Claude Code is handed for a Claude model name: the full id for a short name, any other name (a full id already) as it is. */
export function claudeModelId(model: string): string;
export function claudeModelId(model: string | undefined): string | undefined;
export function claudeModelId(model: string | undefined) { return model && Object.prototype.hasOwnProperty.call(CLAUDE_MODEL_IDS, model) ? CLAUDE_MODEL_IDS[model] : model; }

/** Claude Code's effort levels, for a model the binary has not listed its own for. */
export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
/**
 * Every model the claude binary lists (the user, 28 November 2026: every feature lists every model each provider's binary lists). Claude
 * Code answers the control protocol's `initialize` request with its model picker's list (src/claude-models.ts asks it; no model is
 * called): the short names with the id each resolves to, and the older versions by their full id. id: the exact id; label: Claude
 * Code's own name for it ("Opus 4.8"); efforts: the levels it lists for that model (none for Haiku 4.5). Empty until the binary answered.
 */
export interface ClaudeModel { id: string; label: string; efforts: string[] }
let claudeListed: ClaudeModel[] = [];
const undated = (id: string) => id.replace(/-\d{8}$/, ""); // claude-haiku-4-5-20251001 names the same model as claude-haiku-4-5
/** The `models` of Claude Code's `initialize` answer as exact ids, one entry per id, in its order. Its `default` alias is no model of its own. */
export function parseClaudeModels(raw: unknown): ClaudeModel[] {
  const out: ClaudeModel[] = [];
  const rows = (Array.isArray(raw) ? raw : []).filter((r) => r && typeof r === "object") as Record<string, unknown>[];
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
/**
 * What every Claude model menu lists, each as a card stores it (value). The four short names come first, each on the id it runs now
 * (CLAUDE_MODEL_IDS), so a card on one of them keeps following its name; every other model the binary lists follows by its exact id,
 * which is stored and run as picked. Before the binary has answered: the four.
 */
export function claudeChoices(): { value: string; id: string; label: string; efforts: string[] }[] {
  // Dates are left out of the comparison: a sync keeps a short name's id undated (setClaudeModelIds) while the binary may list it dated.
  const current = CLAUDE_FAMILIES.map((f) => CLAUDE_MODEL_IDS[f]), isCurrent = (id: string) => current.some((c) => undated(c) === undated(id));
  return [...CLAUDE_FAMILIES.map((f, i) => ({ value: f, id: current[i], label: modelLabel("claude", current[i]), efforts: claudeListed.find((m) => undated(m.id) === undated(current[i]))?.efforts ?? CLAUDE_EFFORTS })),
    ...claudeListed.filter((m) => !isCurrent(m.id)).map((m) => ({ value: m.id, ...m }))];
}
/** Whether a name is one a Claude card or helper may run on: one of the four short names, or an exact id the binary lists. */
export const claudeModelOk = (name: string | undefined): boolean => !!name && (CLAUDE_FAMILIES.includes(name) || claudeListed.some((m) => m.id === name));
/** "Fable 5.2", "Opus 4.8": a Claude name or id as the menus show it. */
export function claudeLabel(name: string): string {
  for (const f of CLAUDE_FAMILIES) {
    const id = CLAUDE_MODEL_IDS[f];
    if (name === f || name === id) return modelLabel("claude", id);
  }
  const listed = claudeListed.find((m) => m.id === name);
  return listed ? listed.label : modelLabel("claude", claudeModelId(name));
}
/**
 * What a Claude card stores for a model name. An exact id the binary lists that is not the one its family's short name runs now stays
 * as it is (claude-opus-4-8: listed, so a pick is that model; a dated or undated spelling of it becomes the listed one). Any other id
 * of a family becomes the family's short name, which runs its current id (fix 11). Other names pass as they are.
 */
export function claudeName(model: string): string {
  const id = model.trim().toLowerCase(), family = /^claude-(opus|sonnet|haiku|fable)(?:-[\d-]+)?$/.exec(id)?.[1];
  if (!family) return model;
  const listed = claudeListed.find((m) => m.id === id) ?? claudeListed.find((m) => undated(m.id) === undated(id));
  return listed && undated(listed.id) !== undated(CLAUDE_MODEL_IDS[family]) ? listed.id : family;
}
/** A kept list (globalState) as ClaudeModel rows; anything else in it is dropped. */
export function readClaudeModels(kept: unknown): ClaudeModel[] {
  return (Array.isArray(kept) ? kept : []).filter((m): m is ClaudeModel => !!m && typeof m.id === "string" && isExactModel("claude", m.id) && typeof m.label === "string"
    && Array.isArray(m.efforts) && m.efforts.every((e: unknown) => typeof e === "string"));
}
/** Antigravity's effort is its own choice (--effort); `agy models` lists one id per effort, e.g. claude-opus-5-5-high, gemini-4-neon-xhigh. */
const EFFORT_SUFFIX = /-(low|medium|high|xhigh|max)$/;
const nums = (text: string | undefined, sep: string | RegExp = ".") => (text ? text.split(sep).map(Number) : []);

/**
 * The family (its short name) and version of a model id or short name on a provider, or undefined for a name of no known shape
 * (Codex's hidden gpt-reserve and codex-auto-review, for one). A short name has an empty version.
 */
export function parseModel(provider: string, name: string): { family: string; version: number[] } | undefined {
  const s = name.trim().toLowerCase();
  let m: RegExpExecArray | null;
  if (provider === "claude") {
    if ((m = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:-(\d+(?:-\d+)*))?$/.exec(s))) return { family: m[1], version: nums(m[2], "-") };
    // A full id of a family this build has no short name for, should the binary list one: exact as it stands, never a short name.
    return (m = /^claude-([a-z]+)-(\d+(?:-\d+)*)$/.exec(s)) ? { family: m[1], version: nums(m[2], "-") } : undefined;
  }
  if (provider === "codex") {
    if ((m = /^gpt-(\d+(?:\.\d+)*)-([a-z]+)$/.exec(s))) return { family: m[2], version: nums(m[1]) };
    return /^[a-z]+$/.test(s) && s !== "gpt" ? { family: s, version: [] } : undefined;
  }
  if (provider === "grok") {
    if ((m = /^grok-(\d+(?:\.\d+)*)(?:-([a-z]+)(?:-[a-z0-9.-]+)?)?$/.exec(s))) return { family: m[2] ?? "grok", version: nums(m[1]) };
    return /^[a-z]+$/.test(s) ? { family: s, version: [] } : undefined;
  }
  if (provider === "antigravity") {
    const base = s.replace(EFFORT_SUFFIX, "");
    if ((m = /^claude-(opus|sonnet|haiku|fable)-(\d+(?:-\d+)*)$/.exec(base))) return { family: m[1], version: nums(m[2], "-") };
    if ((m = /^gemini-(\d+(?:\.\d+)*)-([a-z]+)$/.exec(base))) return { family: m[2], version: nums(m[1]) };
    if ((m = /^gpt-oss-(\d+)b$/.exec(base))) return { family: "gpt-oss", version: [Number(m[1])] };
    return /^(?:[a-z]+|gpt-oss)$/.test(base) ? { family: base, version: [] } : undefined;
  }
  return undefined;
}

/** Versions compare as numbers, part by part (6.1 > 6 > 5.6), never as text: localeCompare orders "." against "-" by locale. */
export function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? -1) - (b[i] ?? -1);
    if (d) return d;
  }
  return 0;
}

const EFFORT_RANK: Record<string, number> = { low: 0, medium: 1, high: 2, xhigh: 3, max: 4 };
const effortRank = (id: string) => { const m = EFFORT_SUFFIX.exec(id); return m ? EFFORT_RANK[m[1]] : 5; };

/** The newest offered id of a family, or undefined. Among ids of one version (Antigravity's per-effort ids) the plain id wins, then high. */
export function newestOf(provider: string, family: string, offered: readonly string[]): string | undefined {
  let best: { id: string; version: number[] } | undefined;
  for (const id of offered) {
    const p = parseModel(provider, id);
    if (!p || p.family !== family || !p.version.length || !isExactModel(provider, id)) continue; // a *-latest or *-preview id is never picked
    const d = best ? compareVersions(p.version, best.version) : 1;
    if (d > 0 || (d === 0 && effortRank(id) > effortRank(best!.id))) best = { id, version: p.version };
  }
  return best?.id;
}

/** The short names a provider offers now, each with the id it runs, in the order the provider lists them. */
export function shortNames(provider: string, offered: readonly string[]): { name: string; id: string }[] {
  if (provider === "claude") return CLAUDE_FAMILIES.map((name) => ({ name, id: name }));
  const order: string[] = [];
  const best = new Map<string, { id: string; version: number[] }>();
  for (const id of offered) {
    const p = parseModel(provider, id);
    if (!p) continue;
    if (!best.has(p.family) && !order.includes(p.family)) order.push(p.family);
    if (!p.version.length || !isExactModel(provider, id)) continue;
    const prev = best.get(p.family);
    const d = prev ? compareVersions(p.version, prev.version) : 1;
    if (d > 0 || (d === 0 && effortRank(id) > effortRank(prev!.id))) best.set(p.family, { id, version: p.version });
  }
  const out: { name: string; id: string }[] = [];
  for (const name of order) {
    const pick = best.get(name);
    if (pick) out.push({ name, id: pick.id });
  }
  return out;
}

/**
 * What a card stores: a full id of a known family becomes its short name (gpt-5.6-sol is "sol"); anything else stays as given. An
 * Antigravity id that carries its effort (gemini-3.8-flash-low) stays as it is: that effort is part of the choice.
 */
export function modelName(provider: string, name: string): string {
  const p = parseModel(provider, name);
  return p?.version.length && !(provider === "antigravity" && EFFORT_SUFFIX.test(name.trim().toLowerCase())) ? p.family : name;
}

/** "Fable 5.2", "Astra 6.2": a versioned id's name and version, for a menu (the user, 23 November 2026: no bare short names); any other name as it is. */
export function modelLabel(provider: string, id: string): string {
  const p = parseModel(provider, id);
  // A release date in a Claude id (claude-haiku-4-5-20251001) is not part of the version.
  return p?.version.length ? `${familyLabel(p.family)} ${p.version.filter((n) => n < 1e7).join(".")}` : id;
}

/** "Sol", "Opus", "GPT-OSS": a short name for a menu. */
export const familyLabel = (family: string) => (family === "gpt-oss" ? "GPT-OSS" : family.charAt(0).toUpperCase() + family.slice(1));

/**
 * The id to launch for a name. Claude returns an exact id its binary lists as it is, and otherwise the full id of the name's family
 * (CLAUDE_MODEL_IDS), as a card's add() stores it (claudeName). The others return the newest offered id of the name's family; an id the
 * provider offers that has no known shape is returned as it is. Throws on a name nothing offered matches. A caller that launches checks
 * the result with exactModel.
 * hidden: ids the provider lists but hides (Codex's, CodexModel.hidden; the user, 28 November 2026: "list the hidden ones too"). One is
 * returned only when `name` is that exact id; a short name or any other id never resolves to one, whether or not `offered` holds it.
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
  // An Antigravity id that carries its effort runs the newest version with that same effort (gemini-3.7-flash-low → gemini-3.8-flash-low).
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
export function tryResolve(provider: string, name: string | undefined, offered: readonly string[], hidden: readonly string[] = []): string | undefined {
  if (!name) return undefined;
  try { return resolveModel(provider, name, offered, hidden); } catch { return undefined; }
}

/** Names a provider resolves itself: never sent as a model (the user, 17 November 2026), including moving ids such as grok-4-latest or gemini-flash-preview. */
const ALIASES = /^(default|auto|latest|best|recommended)$|(^|-)(latest|preview)$/i;
/**
 * Whether a model id is exact (the user, 17 November 2026: "All models from all providers must be called by their exact model names so
 * there is never a mixup for any reason."): a versioned id of a known family (claude-opus-5-5, gpt-6.2-sol, grok-4.7,
 * gemini-4-argon), or a provider's own id of no known shape (gpt-reserve, gemini-pro-orchestrator). Not exact: no name, a short name
 * (opus, sol, grok, argon), an alias such as default or auto, or an id that moves (one ending in latest or preview). Claude needs the claude-<family>-<version> form.
 */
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
