// Right-click picks for the buttons that call a helper model (F102, the user, 13 November 2026): "Any button that does an action that uses
// an agent should be right-clickable into a menu where you can pick a different default provider/model/effort/permissions." Each pick is
// the new default for that action, kept per profile in VS Code's globalState (src/extension.ts) and shown on the board. A pick with nothing
// in it is today's behaviour exactly. Shared and OS-independent.
import { claudeModelOk, tryResolve, type ModelProvider } from "./models";
import type { CodexModel } from "./codex";

/** The actions a pick belongs to: Refine draft, a card's Review, a card's Finish, the add-task form's Title toggle (the user,
 *  28 November 2026, card 59eb1b: all four providers, not Claude only) and its Plan first toggle (the planner, 8 December 2026). The
 *  Done When toggle was removed from the form on 28 November (plan "Redesign Done when"): a Done when comes from Refine draft. A pick
 *  kept under the removed Improve prompt's "improve" key is dropped unread (readPicks skips an action this build does not know). */
export const PICK_ACTIONS = ["refine", "review", "finish", "title", "plan"] as const;
export type ActionKey = (typeof PICK_ACTIONS)[number];
/**
 * account: run on this signed-in account instead of the action's own (the form's account, or the card's). provider: the provider the
 * model and effort were picked for; they apply only while the account that runs the action is on that provider, else its defaults do.
 * permission: Finish's conflict resolver only, a Claude key (FINISH_PERMISSIONS) or another provider's own Bypass key (FINISH_BYPASS);
 * the other helpers run without tools.
 */
export interface ActionPick { account?: string; provider?: ModelProvider; model?: string; effort?: string; permission?: string }
export type ActionPicks = Partial<Record<ActionKey, ActionPick>>;
/** The legacy globalState key; individual actions are stored under pickKey(action) so concurrent windows never overwrite each other (UI-H11). */
export const PICKS_KEY = "entomatical.actionPicks";
export const pickKey = (action: ActionKey) => `${PICKS_KEY}.${action}`;
export interface PickStore { get<T>(key: string): T | undefined; update?(key: string, value: unknown): PromiseLike<void> }

export function hasStoredPicks(store: PickStore | undefined): boolean {
  if (!store) return false;
  if (store.get(PICKS_KEY) !== undefined) return true;
  return PICK_ACTIONS.some((action) => store.get(pickKey(action)) !== undefined);
}

/** Reads per-action keys over the legacy shared map so concurrent windows merge cleanly and per-action resets stay cleared. */
export function loadActionPicks(store: PickStore | undefined): ActionPicks {
  if (!store) return {};
  const out = readPicks(store.get(PICKS_KEY));
  for (const action of PICK_ACTIONS) {
    const stored = store.get<unknown>(pickKey(action));
    if (stored === undefined) continue;
    if (stored === null) { delete out[action]; continue; }
    try {
      const cleaned = cleanPick(action, stored);
      if (cleaned.pick) out[action] = cleaned.pick;
      else delete out[action];
    } catch { delete out[action]; }
  }
  return out;
}

/** Validates and persists a single action's pick to its own key before returning the updated merged map. */
export async function saveActionPick(store: PickStore | undefined, action: unknown, raw: unknown): Promise<ActionPicks> {
  const { action: key, pick } = cleanPick(action, raw);
  if (store?.update) await store.update(pickKey(key), pick ?? null);
  return loadActionPicks(store);
}
/** Ordered low to high, for "the highest effort a Codex model lists". */
export const HELPER_EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max", "ultra"];
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const PROVIDERS: ModelProvider[] = ["claude", "codex", "grok", "antigravity"];
/** Finish's conflict resolver (finish.ts headlessClaude) runs `claude -p`, where nobody can answer an ask: so no Ask here. Default: acceptEdits.
 *  Claude's set, by the key a pick holds. Claude's resolver is blocked from `git push` and `git switch` in code in every mode (finish.ts HELPER_DENIED). */
export const FINISH_PERMISSIONS: Record<string, string> = { edits: "acceptEdits", auto: "auto", bypass: "bypassPermissions" };
/**
 * The one resolver permission of each other provider, by its own key (the user, 28 November 2026, card 59eb1b: "go ahead with that plan").
 * Nothing in code can keep a Codex, Grok or Antigravity resolver from running `git push` (a probe on codex-cli 0.172.0 showed its
 * network-off workspace-write sandbox also refuses the merge itself), so there the resolver runs only when the user picked Bypass for Finish
 * on that provider; a key is bound to its provider, so a Claude `bypass` never reads as another provider's.
 */
export const FINISH_BYPASS: Record<Exclude<ModelProvider, "claude">, string> = { codex: "bypass-codex", grok: "bypass-grok", antigravity: "bypass-antigravity" };
const FINISH_KEYS = new Set([...Object.keys(FINISH_PERMISSIONS), ...Object.values(FINISH_BYPASS)]);
const PROVIDER_NAMES: Record<Exclude<ModelProvider, "claude">, string> = { codex: "Codex", grok: "Grok", antigravity: "Antigravity" };
/** Why Finish's resolver does not run on a Codex, Grok or Antigravity account without that provider's own Bypass pick. */
export function finishRefusal(provider: Exclude<ModelProvider, "claude">, account: string): string {
  return `Finish did not resolve the conflict on ${account}: nothing can keep ${PROVIDER_NAMES[provider]}'s agent from pushing there. Pick Bypass permissions for Finish on this account to let it resolve the conflict, or pick Claude.`;
}

const word = (v: unknown) => (typeof v === "string" && v.trim() && v.trim().length <= 200 && !/[\x00-\x1f\x7f]/.test(v) ? v.trim() : undefined);

/** A pick as the webview sent it, checked field by field; undefined when nothing is left (Reset to default). Throws on an unknown action. */
export function cleanPick(action: unknown, raw: unknown): { action: ActionKey; pick?: ActionPick } {
  if (!PICK_ACTIONS.includes(action as ActionKey)) throw new Error(`Unknown action ${String(action)}.`);
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const pick: ActionPick = {};
  // Finish too (28 November 2026, card 59eb1b): an account, model and effort of any provider; finishRun decides what applies.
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

/** The picks kept in globalState, each one checked again; anything unreadable is dropped. */
export function readPicks(stored: unknown): ActionPicks {
  const out: ActionPicks = {};
  if (!stored || typeof stored !== "object") return out;
  for (const [action, raw] of Object.entries(stored)) {
    try { const c = cleanPick(action, raw); if (c.pick) out[c.action] = c.pick; } catch { /* an action this build does not know */ }
  }
  return out;
}

/**
 * The model and effort an action runs on: the pick's where it was made for this provider and names something the provider takes, else
 * base's. base is a thunk because a Codex default can throw (no Astra listed); a pick that names a listed model does not need it.
 * Claude: a short name or any exact id the claude binary lists (models.ts claudeChoices), and low to max. Codex: a short name or id the CLI lists, and an effort that model lists (else the default's
 * effort when listed, else its highest). Grok, Antigravity: what the account advertised; the board has no fixed list of them.
 */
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
    try { b = base(); } catch { /* no default: the pick must name a model */ }
    // A hidden model (28 November 2026) runs when picked by its exact id; a short name never reaches one.
    const model = (pick.model && tryResolve("codex", pick.model, codex.filter((m) => !m.hidden).map((m) => m.model), codex.filter((m) => m.hidden).map((m) => m.model))) || b?.model;
    if (!model) return fallback(); // throws base's own error
    const efforts = codex.find((m) => m.model === model)?.efforts ?? [];
    const effort = pick.effort && efforts.includes(pick.effort) ? pick.effort : b && efforts.includes(b.effort) ? b.effort
      : [...efforts].sort((x, y) => HELPER_EFFORT_ORDER.indexOf(x) - HELPER_EFFORT_ORDER.indexOf(y)).at(-1);
    if (!effort) return fallback();
    return { model, effort, picked: model !== b?.model || effort !== b?.effort };
  }
  const b = base();
  const model = pick.model || b.model, effort = pick.effort || b.effort;
  return { model, effort, picked: model !== b.model || effort !== b.effort };
}

/** What Finish's two helper calls run on. provider and account are set only off Claude; note: why a pick's account or model was not used. */
export interface FinishRun {
  messageModel: string; messageEffort?: string; model?: string; effort?: string;
  /** Claude's permission mode; off Claude "bypass" (its own Bypass pick) or "default" (the resolver does not run). */
  permission: string;
  provider?: Exclude<ModelProvider, "claude">; account?: string;
  /** Off Claude without that provider's own Bypass pick: why the resolver does not run (finishRefusal). The commit message still runs there. */
  refusal?: string; note?: string;
}
/** What finishRun reads beside the pick: the signed-in accounts, the card, and the models the Codex CLI lists. */
export interface FinishContext {
  accounts?: { name: string; provider?: string }[];
  task?: { provider?: string; account?: string; model?: string; effort?: string };
  codex?: CodexModel[];
}

/**
 * Finish's two helper calls with a pick (the user, 28 November 2026, card 59eb1b: any of the four providers). No pick, a permission-only
 * pick, a Claude pick or a Claude account: today's behaviour, the commit message on Haiku at the CLI's default effort unless picked and the
 * resolver on the task's session model and effort unless picked, acceptEdits unless picked. A pick whose account is a signed-in Codex,
 * Grok or Antigravity account: both calls run there, on the pick's model and effort when they were picked for that provider, else its
 * defaults (message: the newest Luna at low on Codex, the agent's own on Grok and Antigravity; resolver: the card's own Codex model when
 * the card runs on that account, else Codex's default model, and on Grok and Antigravity the agent's current model), the resolver always
 * in a new thread or session. The resolver runs there only with exactly that provider's own Bypass key (FINISH_BYPASS); else `refusal`
 * says why, and the commit message still runs there. A pick whose account is no longer signed in runs as today and says so in `note`,
 * as does a picked Codex model the CLI no longer lists. A Codex message with no Luna listed leaves messageModel empty: the card's title is used.
 */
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
  // Bound to its provider: only that provider's own key lets its resolver run (a Claude `bypass` or another provider's never does).
  const bypass = pick?.permission === FINISH_BYPASS[provider];
  const gate: Pick<FinishRun, "permission" | "refusal"> = bypass ? { permission: "bypass" } : { permission: "default", refusal: finishRefusal(provider, account!.name) };
  const codex = ctx.codex ?? [];
  if (provider === "codex") {
    const shown = codex.filter((m) => !m.hidden).map((m) => m.model), hiddenIds = codex.filter((m) => m.hidden).map((m) => m.model);
    let message: { model: string; effort: string } = { model: "", effort: "" };
    try { const m = applyPick("codex", pick, () => { const luna = tryResolve("codex", "luna", shown); if (!luna) throw new Error("no Luna"); return { model: luna, effort: "low" }; }, codex); message = m; }
    catch { /* no Luna listed and none picked: the message falls back to the card's title */ }
    let resolver: { model?: string; effort?: string } = {};
    try {
      resolver = applyPick("codex", pick, () => {
        const model = own && ctx.task?.model ? tryResolve("codex", ctx.task.model, shown, hiddenIds) ?? ctx.task.model : codexDefault(codex);
        if (!model) throw new Error("no default");
        const listed = codex.find((m) => m.model === model);
        return { model, effort: (own && ctx.task?.effort) || listed?.defaultEffort || "" };
      }, codex);
    } catch { /* Codex lists no default: the thread runs Codex's own */ }
    const run: FinishRun = { messageModel: message.model, messageEffort: message.effort || undefined, model: resolver.model || undefined, effort: resolver.effort || undefined,
      ...gate, provider, account: account!.name };
    // A picked model the CLI no longer lists (by the same lookup applyPick uses): the defaults ran, and the run log says so.
    if (pick?.provider === "codex" && pick.model && !tryResolve("codex", pick.model, shown, hiddenIds))
      run.note = `Finish's pick names the Codex model ${pick.model}, which Codex no longer lists, so its default was used instead (${message.model || "the card's title"} for the commit message, ${resolver.model || "Codex's own"} for the conflict resolver).`;
    return run;
  }
  const m = applyPick(provider, pick, () => ({ model: "", effort: "" }));
  return { messageModel: m.model, messageEffort: m.effort || undefined, model: m.model || undefined, effort: m.effort || undefined, ...gate, provider, account: account!.name };
}
/** The id Codex runs when none is named, as its model/list marks it (codex.ts codexDefaultModel, without loading the CLI module). */
const codexDefault = (models: CodexModel[]) => models.find((m) => m.isDefault && !m.hidden)?.model;
