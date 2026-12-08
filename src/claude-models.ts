// Which models the claude binary lists (28 November 2026: every feature lists every model each provider's binary lists).
// Claude Code has no `models` command, but it answers the control protocol's `initialize` request with its model picker's list: the
// short names with the id each resolves to, and the older versions by their full id, each with its effort levels (Claude Code
// 2.1.332, 28 November 2026: 14 entries, the same for each of three signed-in accounts). It is the request the usage query already
// starts with (src/usage.ts): no prompt is sent and no model is called. Shared and OS-independent; no VS Code dependency.
import { execFile, spawn } from "child_process";
import { createInterface } from "readline";
import * as os from "os";
import { claudeBinary, claudeCommand } from "./worker";
import { programPath } from "./program";
import { claudeListedModels, parseClaudeModels, readClaudeModels, setClaudeListed, type ClaudeModel } from "./models";

/** One account folder's answer ("" is ~/.claude). Rejects when Claude Code does not start, does not answer in time or lists nothing. */
export function askClaudeModels(configDir: string, timeoutMs = 30_000): Promise<ClaudeModel[]> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    // The account folder's own sign-in, as the usage query: never an inherited session, API key or token.
    const strip = new Set(["CLAUDE_CONFIG_DIR", "CLAUDECODE", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]);
    for (const key of Object.keys(env)) if (strip.has(key.toUpperCase())) delete env[key];
    if (configDir) env.CLAUDE_CONFIG_DIR = configDir;
    const run = claudeCommand(claudeBinary(), ["--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--safe-mode", "--no-session-persistence"], env);
    const child = spawn(run.file, run.args, { cwd: os.homedir(), env, windowsHide: true, ...(run.verbatim ? { windowsVerbatimArguments: true } : {}) });
    const reader = createInterface({ input: child.stdout });
    let done = false;
    const finish = (error?: Error, models?: ClaudeModel[]) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reader.close();
      try { child.stdin.destroy(); } catch { /* closed */ }
      try { child.stdout.destroy(); } catch { /* closed */ }
      try { child.stderr.destroy(); } catch { /* closed */ }
      if (process.platform === "win32" && typeof execFile === "function" && child.pid && child.exitCode === null && child.signalCode === null) {
        execFile(programPath("taskkill"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, (err) => {
          if (err && child.exitCode === null && child.signalCode === null) try { child.kill(); } catch { /* already gone */ }
        });
      } else {
        try { child.kill(); } catch { /* already gone */ }
      }
      if (error) reject(error); else resolve(models!);
    };
    const timer = setTimeout(() => finish(new Error("Claude Code did not list its models in time.")), timeoutMs);
    timer.unref?.();
    child.on("error", () => finish(new Error("Could not start Claude Code to list its models. Check that Claude Code is installed.")));
    child.on("exit", () => finish(new Error("Claude Code closed before listing its models.")));
    child.stdin.on("error", () => finish(new Error("Claude Code could not receive the request for its models.")));
    child.stdout.on("error", () => finish(new Error("Claude Code closed before listing its models.")));
    child.stderr.on("error", () => { /* drained */ });
    child.stderr.resume();
    reader.on("line", (line) => {
      if (done) return;
      let message;
      try { message = JSON.parse(line); } catch { return; }
      const response = message?.response;
      if (message?.type !== "control_response" || response?.request_id !== "initialize") return;
      if (response.subtype !== "success") return finish(new Error("Claude Code refused the request for its models."));
      const models = parseClaudeModels(response.response?.models);
      if (models.length) finish(undefined, models); else finish(new Error("This Claude Code version lists no models in its initialize answer."));
    });
    try {
      if (child.stdin.destroyed || !child.stdin.writable) throw new Error("stdin closed");
      child.stdin.write(JSON.stringify({ type: "control_request", request_id: "initialize", request: { subtype: "initialize" } }) + "\n");
    } catch {
      finish(new Error("Claude Code could not receive the request for its models."));
    }
  });
}

/** How the list is asked for; tests put a stand-in here. */
export const claudeModelSource = { ask: askClaudeModels };

/** Where the last list is kept across restarts (VS Code's globalState): a card on an exact id must be known before the binary answers again. */
export const CLAUDE_LIST_KEY = "claudeListedModels";
export const CLAUDE_LIST_AT_KEY = "claudeListedModelsAt";
export const CLAUDE_MODELS_TTL_MS = 6 * 60 * 60 * 1000;
export interface KeptState { get<T>(key: string): T | undefined; update(key: string, value: unknown): PromiseLike<void> }
let lastDiscoveredAt = 0;

/** Applies the list a past answer kept, so the menus and every check have it from activation on. */
export function restoreClaudeListed(state: KeptState) {
  const kept = readClaudeModels(state.get(CLAUDE_LIST_KEY));
  if (kept.length) setClaudeListed(kept);
  const at = state.get<number>(CLAUDE_LIST_AT_KEY);
  if (typeof at === "number" && Number.isFinite(at) && at > 0) lastDiscoveredAt = at;
}

/** True when a non-empty Claude model list was discovered within the 6h TTL. */
export function claudeModelsFresh(now = Date.now()): boolean {
  return claudeListedModels().length > 0 && lastDiscoveredAt > 0 && now - lastDiscoveredAt < CLAUDE_MODELS_TTL_MS;
}

/** Records models piggybacked on a `queryUsage()` initialize response. Returns true if the listed models changed. */
export function acceptClaudeModelsFromInit(rawModels: unknown, state?: KeptState): boolean {
  const models = parseClaudeModels(rawModels);
  if (!models.length) return false;
  const before = JSON.stringify(claudeListedModels());
  setClaudeListed(models);
  lastDiscoveredAt = Date.now();
  if (state) {
    void Promise.resolve(state.update(CLAUDE_LIST_KEY, models)).catch(() => undefined);
    void Promise.resolve(state.update(CLAUDE_LIST_AT_KEY, lastDiscoveredAt)).catch(() => undefined);
  }
  return JSON.stringify(models) !== before;
}

let asking: Promise<ClaudeModel[]> | undefined;
/**
 * Asks the account folders in turn until one lists its models, keeps that list for the menus (models.ts claudeChoices) and, with
 * state, across restarts. A failed or slow answer keeps the last list. Returns what was listed, or throws the last folder's error
 * when none answered. One ask at a time: a second call while one runs gets the same answer.
 */
export function discoverClaudeModels(configDirs: readonly string[], state?: KeptState): Promise<ClaudeModel[]> {
  return asking ??= (async () => {
    let last: unknown = new Error("No Claude account folder to ask.");
    for (const dir of configDirs) {
      try {
        const models = await claudeModelSource.ask(dir);
        setClaudeListed(models);
        lastDiscoveredAt = Date.now();
        await state?.update(CLAUDE_LIST_KEY, models);
        await state?.update(CLAUDE_LIST_AT_KEY, lastDiscoveredAt);
        return models;
      } catch (e) { last = e; }
    }
    throw last;
  })().finally(() => { asking = undefined; });
}
