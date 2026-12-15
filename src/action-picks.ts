// Right-click picks for helper buttons (F102, the user, 13 November 2026), kept per profile in globalState.
import { claudeModelOk, tryResolve, type ModelProvider } from "./models";
import type { CodexModel } from "./codex";

/** Actions: Refine draft, Review, Finish, Title (the user, 28 November 2026), Plan first. */
export const PICK_ACTIONS = ["refine", "review", "finish", "title", "plan"] as const;
export type ActionKey = (typeof PICK_ACTIONS)[number];
export interface ActionPick { account?: string; provider?: ModelProvider; model?: string; effort?: string; permission?: string }
export type ActionPicks = Partial<Record<ActionKey, ActionPick>>;
export const PICKS_KEY = "entomatical.actionPicks";
export const pickKey = (action: ActionKey) => `${PICKS_KEY}.${action}`;
export interface PickStore { get<T>(key: string): T | undefined; update?(key: string, value: unknown): PromiseLike<void> }

export function hasStoredPicks(store: PickStore | undefined): boolean {
  return !!store && (store.get(PICKS_KEY) !== undefined || PICK_ACTIONS.some((a) => store.get(pickKey(a)) !== undefined));
}

export function loadActionPicks(store: PickStore | undefined): ActionPicks {
  if (!store) return {};
  const out = readPicks(store.get(PICKS_KEY));
  for (const action of PICK_ACTIONS) {
    const stored = store.get<unknown>(pickKey(action));
    if (stored === undefined) continue;
    if (stored === null) { delete out[action]; continue; }
    try {
      const cleaned = cleanPick(action, stored);
      if (cleaned.pick) out[action] = cleaned.pick; else delete out[action];
    } catch { delete out[action]; }
  }
  return out;
}

export async function saveActionPick(store: PickStore | undefined, action: unknown, raw: unknown): Promise<ActionPicks> {
  const { action: key, pick } = cleanPick(action, raw);
  if (store?.update) await store.update(pickKey(key), pick ?? null);
  return loadActionPicks(store);
}

export const HELPER_EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max", "ultra"];
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const PROVIDERS: ModelProvider[] = ["claude", "codex", "grok", "antigravity"];
export const FINISH_PERMISSIONS: Record<string, string> = { edits: "acceptEdits", auto: "auto", bypass: "bypassPermissions" };
/** Provider-bound Finish resolver Bypass keys (the user, 28 November 2026: only runs when the user picked Bypass for Finish). */
export const FINISH_BYPASS: Record<Exclude<ModelProvider, "claude">, string> = { codex: "bypass-codex", grok: "bypass-grok", antigravity: "bypass-antigravity" };
const FINISH_KEYS = new Set([...Object.keys(FINISH_PERMISSIONS), ...Object.values(FINISH_BYPASS)]);
const PROVIDER_NAMES: Record<Exclude<ModelProvider, "claude">, string> = { codex: "Codex", grok: "Grok", antigravity: "Antigravity" };

export function finishRefusal(provider: Exclude<ModelProvider, "claude">, account: string): string {
  return `Finish did not resolve the conflict on ${account}: nothing can keep ${PROVIDER_NAMES[provider]}'s agent from pushing there. Pick Bypass permissions for Finish on this account to let it resolve the conflict, or pick Claude.`;
}

const word = (v: unknown) => (typeof v === "string" && v.trim() && v.trim().length <= 200 && !/[\x00-\x1f\x7f]/.test(v) ? v.trim() : undefined);

export function cleanPick(action: unknown, raw: unknown): { action: ActionKey; pick?: ActionPick } {
  if (!PICK_ACTIONS.includes(action as ActionKey)) throw new Error(`Unknown action ${String(action)}.`);
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const pick: ActionPick = {};
  if (word(r.account)) pick.account = word(r.account);
  const provider = PROVIDERS.includes(r.provider as ModelProvider) ? r.provider as ModelProvider : undefined;
  if (provider && (word(r.model) || word(r.effort))) {
    pick.provider = provider;
    if (word(r.model)) pick.model = word(r.model);
    if (word(r.effort)) pick.effort = word(r.effort);
  }
  if (action === "finish" && typeof r.permission === "string" && FINISH_KEYS.has(r.permission)) pick.permission = r.permission;
  return { action: action as ActionKey, pick: Object.keys(pick).length ? pick : undefined };
}

export function readPicks(stored: unknown): ActionPicks {
  const out: ActionPicks = {};
  if (!stored || typeof stored !== "object") return out;
  for (const [action, raw] of Object.entries(stored)) {
    try { const c = cleanPick(action, raw); if (c.pick) out[c.action] = c.pick; } catch { /* unknown action */ }
  }
  return out;
}

export function applyPick(provider: ModelProvider, pick: ActionPick | undefined, base: () => { model: string; effort: string }, codex: CodexModel[] = []):
  { model: string; effort: string; picked: boolean } {
  const fallback = () => ({ ...base(), picked: false });
  if (!pick || pick.provider !== provider || (!pick.model && !pick.effort)) return fallback();
  if (provider === "claude") {
    const b = base();
    const model = pick.model && claudeModelOk(pick.model) ? pick.model : b.model;
    const effort = pick.effort && CLAUDE_EFFORTS.includes(pick.effort) ? pick.effort : b.effort;
    return { model, effort, picked: model !== b.model || effort !== b.effort };
  }
  if (provider === "codex") {
    let b: { model: string; effort: string } | undefined;
    try { b = base(); } catch { /* no default */ }
    const model = (pick.model && tryResolve("codex", pick.model, codex.filter((m) => !m.hidden).map((m) => m.model), codex.filter((m) => m.hidden).map((m) => m.model))) || b?.model;
    if (!model) return fallback();
    const efforts = codex.find((m) => m.model === model)?.efforts ?? [];
    const effort = pick.effort && efforts.includes(pick.effort) ? pick.effort : b && efforts.includes(b.effort) ? b.effort
      : [...efforts].sort((x, y) => HELPER_EFFORT_ORDER.indexOf(x) - HELPER_EFFORT_ORDER.indexOf(y)).at(-1);
    if (!effort) return fallback();
    return { model, effort, picked: model !== b?.model || effort !== b?.effort };
  }
  const b = base(), model = pick.model || b.model, effort = pick.effort || b.effort;
  return { model, effort, picked: model !== b.model || effort !== b.effort };
}

export interface FinishRun {
  messageModel: string; messageEffort?: string; model?: string; effort?: string; permission: string;
  provider?: Exclude<ModelProvider, "claude">; account?: string; refusal?: string; note?: string;
}
export interface FinishContext {
  accounts?: { name: string; provider?: string }[];
  task?: { provider?: string; account?: string; model?: string; effort?: string };
  codex?: CodexModel[];
}

/** Finish's two helper calls with a pick (the user, 28 November 2026). */
export function finishRun(pick: ActionPick | undefined, ctx: FinishContext = {}): FinishRun {
  const account = pick?.account ? ctx.accounts?.find((a) => a.name === pick.account) : undefined;
  const provider = account?.provider === "codex" || account?.provider === "grok" || account?.provider === "antigravity" ? account.provider : undefined;
  if (!provider) {
    const claude = pick?.provider === "claude";
    const model = claude && pick?.model && claudeModelOk(pick.model) ? pick.model : undefined;
    const effort = claude && pick?.effort && CLAUDE_EFFORTS.includes(pick.effort) ? pick.effort : undefined;
    const run: FinishRun = { messageModel: model ?? "haiku", messageEffort: effort, model, effort, permission: FINISH_PERMISSIONS[pick?.permission ?? ""] ?? "acceptEdits" };
    if (pick?.account && !account) run.note = `Finish's pick names the account ${pick.account}, which is no longer signed in, so Finish ran as with no pick.`;
    return run;
  }
  const own = ctx.task?.provider === provider && (!ctx.task.account || ctx.task.account === account!.name);
  const bypass = pick?.permission === FINISH_BYPASS[provider];
  const gate: Pick<FinishRun, "permission" | "refusal"> = bypass ? { permission: "bypass" } : { permission: "default", refusal: finishRefusal(provider, account!.name) };
  const codex = ctx.codex ?? [];
  if (provider === "codex") {
    const shown = codex.filter((m) => !m.hidden).map((m) => m.model), hiddenIds = codex.filter((m) => m.hidden).map((m) => m.model);
    let message = { model: "", effort: "" };
    try { message = applyPick("codex", pick, () => { const luna = tryResolve("codex", "luna", shown); if (!luna) throw new Error("no Luna"); return { model: luna, effort: "low" }; }, codex); }
    catch { /* fallback to title */ }
    let resolver: { model?: string; effort?: string } = {};
    try {
      resolver = applyPick("codex", pick, () => {
        const model = own && ctx.task?.model ? tryResolve("codex", ctx.task.model, shown, hiddenIds) ?? ctx.task.model : codexDefault(codex);
        if (!model) throw new Error("no default");
        return { model, effort: (own && ctx.task?.effort) || codex.find((m) => m.model === model)?.defaultEffort || "" };
      }, codex);
    } catch { /* fallback to Codex's own */ }
    const run: FinishRun = { messageModel: message.model, messageEffort: message.effort || undefined, model: resolver.model || undefined, effort: resolver.effort || undefined,
      ...gate, provider, account: account!.name };
    if (pick?.provider === "codex" && pick.model && !tryResolve("codex", pick.model, shown, hiddenIds))
      run.note = `Finish's pick names the Codex model ${pick.model}, which Codex no longer lists, so its default was used instead (${message.model || "the card's title"} for the commit message, ${resolver.model || "Codex's own"} for the conflict resolver).`;
    return run;
  }
  const m = applyPick(provider, pick, () => ({ model: "", effort: "" }));
  return { messageModel: m.model, messageEffort: m.effort || undefined, model: m.model || undefined, effort: m.effort || undefined, ...gate, provider, account: account!.name };
}

const codexDefault = (models: CodexModel[]) => models.find((m) => m.isDefault && !m.hidden)?.model;
