// Claude Code SubagentStop hook for ab-* sub-agents (F96, scoped sub-agents): when a reply breaks the format its agent definition names
// (first line starts with the prefix, at most the line cap, counted after leading and trailing blank lines are dropped), it answers
// decision "block" and Claude Code sends the reason to the sub-agent as its next instruction.
// It never blocks a sub-agent that is already continuing because of a stop hook (stop_hook_active), a missing or empty reply, or any
// other agent type. Prints nothing when the reply passes; on any error it prints nothing and exits 0, so the sub-agent stops as asked.
// The prefixes and caps mirror the "Reply:" line of each .claude/agents/ab-*.md body.
const FORMATS = {
  "ab-host-investigator": { prefix: "VERDICT: ", lines: 40 },
  "ab-fixer": { prefix: "RESULT: ", lines: 25 },
  "ab-parity-checker": { prefix: "RESULT: ", lines: 40 },
  "ab-mapper": { prefix: "RESULT: ", lines: 40 },
};
let _common;
const getCommon = () => (_common ??= require("./common.js"));

/** The SubagentStop output that sends an ab-* sub-agent back to fix its reply, or undefined to let it stop. */
function gate(event) {
  const type = event?.agent_type;
  // Fast O(1) exit for non-ab-* agents; hasOwn so prototype keys such as "constructor" never match.
  if (typeof type !== "string" || !type.startsWith("ab-") || !Object.hasOwn(FORMATS, type) || event.stop_hook_active === true) return undefined;
  const message = event.last_assistant_message;
  if (typeof message !== "string" || message === "") return undefined;
  if (!getCommon().isEntomaticalAgent(event.cwd || process.cwd(), type)) return undefined;
  const all = message.split("\n");
  const first = all.findIndex((line) => line.trim() !== "");
  if (first < 0) return undefined; // a reply of blank lines only counts as empty
  const last = all.findLastIndex((line) => line.trim() !== "");
  const count = last - first + 1;
  const { prefix, lines: cap } = FORMATS[type];
  if (all[first].startsWith(prefix) && count <= cap) return undefined;
  return {
    decision: "block",
    reason: `Reply format for ${type}: first line starts with "${prefix}", at most ${cap} lines. Send the reply again in that form and nothing else.`,
  };
}

if (require.main === module) {
  const { readStdin, parseJsonSafe } = getCommon();
  readStdin((data) => {
    try {
      if (!data || !data.includes("ab-")) return;
      const out = gate(parseJsonSafe(data));
      if (out) process.stdout.write(JSON.stringify(out));
    } catch { /* fail open: the sub-agent stops with the reply it gave */ }
  });
}
module.exports = { FORMATS, gate };
