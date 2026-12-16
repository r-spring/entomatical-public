// Which models the claude binary lists (28 November 2026: every feature lists every model each provider's binary lists).
// Claude Code answers the control protocol's `initialize` request with its model picker's list (src/usage.ts); no prompt is sent.
import { claudeBinary } from "./worker";
import { claudeListedModels, parseClaudeModels, readClaudeModels, setClaudeListed, type ClaudeModel } from "./models";
import { claudeControlSession } from "./usage";

/** One account folder's answer ("" is ~/.claude). Rejects when Claude Code does not start, does not answer in time or lists nothing. */
export function askClaudeModels(configDir: string, timeoutMs = 30_000): Promise<ClaudeModel[]> {
  return claudeControlSession({
    configDir, binary: claudeBinary(), timeoutMs, acceptIds: ["initialize"],
    errors: {
      timeout: "Claude Code did not list its models in time.",
      start: "Could not start Claude Code to list its models. Check that Claude Code is installed.",
      exit: "Claude Code closed before listing its models.",
      write: "Claude Code could not receive the request for its models.",
      refused: "Claude Code refused the request for its models.",
    },
    onResponse(_id, response, { resolve, reject }) {
      const models = parseClaudeModels(response?.models);
      if (models.length) resolve(models);
      else reject(new Error("This Claude Code version lists no models in its initialize answer."));
    },
  });
}

/** How the list is asked for; tests put a stand-in here. */
export const claudeModelSource = { ask: askClaudeModels }, CLAUDE_LIST_KEY = "claudeListedModels", CLAUDE_LIST_AT_KEY = "claudeListedModelsAt", CLAUDE_MODELS_TTL_MS = 6 * 60 * 60 * 1000;
export interface KeptState { get<T>(key: string): T | undefined; update(key: string, value: unknown): PromiseLike<void> }
let lastDiscoveredAt = 0, asking: Promise<ClaudeModel[]> | undefined;

/** Applies the list a past answer kept, so the menus and every check have it from activation on. */
export function restoreClaudeListed(state: KeptState) {
  const kept = readClaudeModels(state.get(CLAUDE_LIST_KEY)), at = state.get<number>(CLAUDE_LIST_AT_KEY);
  if (kept.length) setClaudeListed(kept);
  if (typeof at === "number" && Number.isFinite(at) && at > 0) lastDiscoveredAt = at;
}

/** True when a non-empty Claude model list was discovered within the 6h TTL. */
export const claudeModelsFresh = (now = Date.now()): boolean => claudeListedModels().length > 0 && lastDiscoveredAt > 0 && now - lastDiscoveredAt < CLAUDE_MODELS_TTL_MS;

/** Records models piggybacked on a `queryUsage()` initialize response. Returns true if the listed models changed. */
export function acceptClaudeModelsFromInit(rawModels: unknown, state?: KeptState): boolean {
  const models = parseClaudeModels(rawModels);
  if (!models.length) return false;
  const before = JSON.stringify(claudeListedModels());
  setClaudeListed(models); lastDiscoveredAt = Date.now();
  if (state) { void Promise.resolve(state.update(CLAUDE_LIST_KEY, models)).catch(() => undefined); void Promise.resolve(state.update(CLAUDE_LIST_AT_KEY, lastDiscoveredAt)).catch(() => undefined); }
  return JSON.stringify(models) !== before;
}

/** Asks the account folders in turn until one lists its models, keeps that list for menus and across restarts. */
export function discoverClaudeModels(configDirs: readonly string[], state?: KeptState): Promise<ClaudeModel[]> {
  return asking ??= (async () => {
    let last: unknown = new Error("No Claude account folder to ask.");
    for (const dir of configDirs) {
      try {
        const models = await claudeModelSource.ask(dir);
        setClaudeListed(models); lastDiscoveredAt = Date.now();
        await state?.update(CLAUDE_LIST_KEY, models); await state?.update(CLAUDE_LIST_AT_KEY, lastDiscoveredAt);
        return models;
      } catch (e) { last = e; }
    }
    throw last;
  })().finally(() => { asking = undefined; });
}
