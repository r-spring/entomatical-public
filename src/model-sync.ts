// Sync models (the user, 22 November 2026): the board's "Sync models" button asks one provider which models it lists now and updates
// Entomatical's list for it. Every provider is asked through its own binary, as the account scan does: Codex `model/list`, Antigravity
// `agy models`, Grok `grok models`, and Claude Code its `initialize` answer (src/claude-models.ts, 28 November 2026; until then Claude
// was asked through the Anthropic API, which needed ANTHROPIC_API_KEY in the environment).
import * as vscode from "vscode";
import { discoverAntigravityModelsResult, antigravityListed, discoverGrokModels, grokListed } from "./acp";
import { claudeModelFolders, externalProviderAccounts } from "./accounts";
import { discoverClaudeModels, restoreClaudeListed } from "./claude-models";
import { codexModels, discoverCodexResult } from "./codex";
import { CLAUDE_MODEL_IDS, claudeListedModels, parseModel, setClaudeModelIds, type ModelProvider } from "./models";

const CLAUDE_KEY = "claudeModelIds";

export type SyncStatus = "fresh" | "empty" | "signed-out" | "partial" | "failed" | "no-profiles";
export interface SyncModelsReport {
  provider: ModelProvider;
  status: SyncStatus;
  fresh: string[];
  retained: string[];
  message: string;
  error?: string;
}

const cleanError = (error: unknown): string => {
  const text = (error instanceof Error ? error.message : String(error ?? "")).replace(/\s+/g, " ").trim();
  return text.length > 200 ? `${text.slice(0, 200)}…` : text || "refresh failed";
};

/** Applies the Claude ids a past sync kept, and the list the binary last gave (so a card on an exact id is known before it answers again). */
export function restoreClaudeModels(state: vscode.Memento) {
  const kept = state.get<Record<string, string>>(CLAUDE_KEY);
  if (kept) setClaudeModelIds(Object.values(kept));
  restoreClaudeListed(state);
}

/** Syncs one provider's list and reports refresh status, fresh IDs, retained cache, and user-facing message separately (INT-02). */
export async function syncModelsReport(provider: ModelProvider, state: vscode.Memento): Promise<SyncModelsReport> {
  if (provider === "claude") {
    try {
      const listed = await discoverClaudeModels(claudeModelFolders(), state);
      const freshFamilies = new Set(listed.map((m) => parseModel("claude", m.id)?.family).filter((f): f is string => !!f));
      const ids = setClaudeModelIds(listed.map((m) => m.id));
      await state.update(CLAUDE_KEY, ids);
      const fresh = [
        ...Object.entries(ids).filter(([f]) => freshFamilies.has(f)).map(([f, id]) => `${f} → ${id}`),
        ...listed.filter((m) => !Object.values(ids).includes(m.id)).map((m) => m.id),
      ];
      const retained = Object.entries(ids).filter(([f]) => !freshFamilies.has(f)).map(([f, id]) => `${f} → ${id} (retained)`);
      const parts = [...fresh, ...retained];
      return {
        provider,
        status: fresh.length ? "fresh" : "empty",
        fresh,
        retained,
        message: parts.length ? `Entomatical: claude models synced. ${parts.join("; ")}` : "Entomatical: claude listed no models.",
      };
    } catch (e) {
      const error = cleanError(e);
      const retained = claudeListedModels().length
        ? claudeListedModels().map((m) => m.id)
        : Object.entries(CLAUDE_MODEL_IDS).map(([f, id]) => `${f} → ${id}`);
      return {
        provider,
        status: "failed",
        fresh: [],
        retained,
        error,
        message: `Entomatical: claude model refresh failed (${error}).${retained.length ? ` Keeping previous list: ${retained.join("; ")}` : ""}`,
      };
    }
  }
  if (provider === "codex") {
    const res = await discoverCodexResult();
    const fmt = (ms: { model: string; hidden?: boolean }[]) => ms.map((m) => (m.hidden ? `${m.model} (hidden)` : m.model));
    if (!res.ok) {
      const retained = fmt(codexModels());
      const error = cleanError(res.error);
      return {
        provider,
        status: "failed",
        fresh: [],
        retained,
        error,
        message: `Entomatical: codex model refresh failed (${error}).${retained.length ? ` Keeping previous list: ${retained.join("; ")}` : ""}`,
      };
    }
    if (!res.loggedIn) {
      return { provider, status: "signed-out", fresh: [], retained: [], message: "Entomatical: codex is signed out; no models were synced." };
    }
    const fresh = fmt(res.models);
    return {
      provider,
      status: fresh.length ? "fresh" : "empty",
      fresh,
      retained: [],
      message: fresh.length ? `Entomatical: codex models synced. ${fresh.join("; ")}` : "Entomatical: codex listed no models.",
    };
  }
  if (provider === "antigravity") {
    const res = await discoverAntigravityModelsResult();
    if (!res.ok) {
      const retained = antigravityListed();
      const error = cleanError(res.error);
      return {
        provider,
        status: "failed",
        fresh: [],
        retained,
        error,
        message: `Entomatical: antigravity model refresh failed (${error}).${retained.length ? ` Keeping previous list: ${retained.join("; ")}` : ""}`,
      };
    }
    return {
      provider,
      status: res.ids.length ? "fresh" : "empty",
      fresh: res.ids,
      retained: [],
      message: res.ids.length ? `Entomatical: antigravity models synced. ${res.ids.join("; ")}` : "Entomatical: antigravity listed no models.",
    };
  }
  const profiles = externalProviderAccounts().filter((a) => a.provider === "grok");
  if (!profiles.length) {
    return { provider, status: "no-profiles", fresh: [], retained: [], message: "Entomatical: no Grok profiles are configured to sync." };
  }
  const results = await Promise.all(profiles.map(async (a) => {
    const r = await discoverGrokModels(a.configDir);
    const kept = grokListed(a.configDir).ids;
    return { name: a.name, ok: r.ok, ids: r.ids, kept, error: r.error ? cleanError(r.error) : undefined };
  }));
  const fresh = results.filter((r) => r.ok).map((r) => `${r.name}: ${r.ids.join(", ") || "none"}`);
  const failed = results.filter((r) => !r.ok);
  const retained = failed.filter((r) => r.kept.length).map((r) => `${r.name}: ${r.kept.join(", ")} (retained)`);
  if (failed.length === results.length) {
    const detail = failed.map((r) => `${r.name}: ${r.error ?? "refresh failed"}`).join("; ");
    return {
      provider,
      status: "failed",
      fresh: [],
      retained,
      error: detail,
      message: `Entomatical: grok model refresh failed (${detail}).${retained.length ? ` Keeping previous list: ${retained.join("; ")}` : ""}`,
    };
  }
  if (failed.length > 0) {
    const failDetail = failed.map((r) => `${r.name}: refresh failed (${r.error ?? "error"})`).join("; ");
    return {
      provider,
      status: "partial",
      fresh,
      retained,
      error: failDetail,
      message: `Entomatical: grok models partially synced. Fresh: ${fresh.join("; ")}. Failed: ${failDetail}.${retained.length ? ` Retained: ${retained.join("; ")}` : ""}`,
    };
  }
  const anyIds = results.some((r) => r.ids.length > 0);
  return {
    provider,
    status: anyIds ? "fresh" : "empty",
    fresh,
    retained: [],
    message: `Entomatical: grok models synced. ${fresh.join("; ")}`,
  };
}

/** Syncs one provider's list and returns what it now lists; throws when refresh fails. */
export async function syncModels(provider: ModelProvider, state: vscode.Memento): Promise<string[]> {
  if (provider === "claude") {
    const listed = await discoverClaudeModels(claudeModelFolders(), state);
    const ids = setClaudeModelIds(listed.map((m) => m.id));
    await state.update(CLAUDE_KEY, ids);
    return [...Object.entries(ids).map(([f, id]) => `${f} → ${id}`), ...listed.filter((m) => !Object.values(ids).includes(m.id)).map((m) => m.id)];
  }
  const report = await syncModelsReport(provider, state);
  if (report.status === "failed") throw new Error(report.error || `${provider} model refresh failed.`);
  return report.fresh;
}
