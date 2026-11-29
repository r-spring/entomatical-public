// Sync models (the user, 22 November 2026): the board's "Sync models" button asks one provider which models it lists now and updates
// Entomatical's list for it. Every provider is asked through its own binary, as the account scan does: Codex `model/list`, Antigravity
// `agy models`, Grok `grok models`, and Claude Code its `initialize` answer (src/claude-models.ts, 28 November 2026; until then Claude
// was asked through the Anthropic API, which needed ANTHROPIC_API_KEY in the environment).
import * as vscode from "vscode";
import { discoverAntigravityModels, antigravityListed, discoverGrokModels } from "./acp";
import { claudeModelFolders, externalProviderAccounts } from "./accounts";
import { discoverClaudeModels, restoreClaudeListed } from "./claude-models";
import { codexModels, discoverCodex } from "./codex";
import { setClaudeModelIds, type ModelProvider } from "./models";

const CLAUDE_KEY = "claudeModelIds";

/** Applies the Claude ids a past sync kept, and the list the binary last gave (so a card on an exact id is known before it answers again). */
export function restoreClaudeModels(state: vscode.Memento) {
  const kept = state.get<Record<string, string>>(CLAUDE_KEY);
  if (kept) setClaudeModelIds(Object.values(kept));
  restoreClaudeListed(state);
}

/** Syncs one provider's list and returns what it now lists, for the message the user sees. */
export async function syncModels(provider: ModelProvider, state: vscode.Memento): Promise<string[]> {
  if (provider === "claude") {
    // Every model the binary lists goes to the menus; the newest listed id of each short name becomes the id that name runs, and is kept.
    const listed = await discoverClaudeModels(claudeModelFolders(), state);
    const ids = setClaudeModelIds(listed.map((m) => m.id));
    await state.update(CLAUDE_KEY, ids);
    return [...Object.entries(ids).map(([f, id]) => `${f} → ${id}`), ...listed.filter((m) => !Object.values(ids).includes(m.id)).map((m) => m.id)];
  }
  // Codex's hidden models are listed too, last and marked (the user, 28 November 2026: "list the hidden ones too").
  if (provider === "codex") { await discoverCodex(); return codexModels().map((m) => (m.hidden ? `${m.model} (hidden)` : m.model)); }
  if (provider === "antigravity") { await discoverAntigravityModels(); return antigravityListed(); }
  // Grok reads `grok models` at every start already; syncing shows what each profile lists now.
  const profiles = externalProviderAccounts().filter((a) => a.provider === "grok");
  const lists = await Promise.all(profiles.map(async (a) => `${a.name}: ${(await discoverGrokModels(a.configDir)).ids.join(", ") || "none"}`));
  return lists;
}
