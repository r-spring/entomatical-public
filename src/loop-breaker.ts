import type { HookEvent } from "./board";

/**
 * Opt-in loop circuit breaker (F185): returns a hit when `threshold >= 2` and the trailing run of identical
 * main-session `PostToolUse` / `PostToolUseFailure` calls (by `e.hash`, since the latest `UserPromptSubmit`, `agent_id === undefined`)
 * reaches `n >= threshold`. Returns `undefined` when `threshold <= 0` (or `< 2`).
 */
export function repeatStopCheck(events: readonly HookEvent[], threshold: number): { tool: string; n: number; desc?: string } | undefined {
  if (!Number.isFinite(threshold) || threshold < 2) return undefined;
  let hash: string | undefined;
  let tool = "";
  let desc: string | undefined;
  let n = 0;
  for (const e of events) {
    if (e.agent_id !== undefined) continue;
    if (e.hook_event_name === "UserPromptSubmit") {
      hash = undefined;
      tool = "";
      desc = undefined;
      n = 0;
      continue;
    }
    if ((e.hook_event_name !== "PostToolUse" && e.hook_event_name !== "PostToolUseFailure") || typeof e.hash !== "string" || !e.hash) continue;
    if (e.hash === hash) {
      n++;
      if (typeof e.desc === "string" && e.desc) desc = e.desc;
    } else {
      hash = e.hash;
      tool = typeof e.tool_name === "string" && e.tool_name ? e.tool_name : "tool";
      desc = typeof e.desc === "string" && e.desc ? e.desc : undefined;
      n = 1;
    }
  }
  return n >= threshold ? { tool, n, ...(desc !== undefined ? { desc } : {}) } : undefined;
}
