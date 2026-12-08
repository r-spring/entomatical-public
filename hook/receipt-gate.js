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
let _fs, _path;
const getFs = () => (_fs ??= require("fs"));
const getPath = () => (_path ??= require("path"));

/** Finding 15 guard: only gate ab-* sub-agents inside a repo that defines docs/parity/FEATURES.md and .claude/agents/<type>.md. */
function isEntomaticalAgent(cwd, type) {
  const fs = getFs(), path = getPath();
  return fs.existsSync(path.join(cwd, "docs", "parity", "FEATURES.md"))
    && fs.existsSync(path.join(cwd, ".claude", "agents", `${type}.md`));
}

/** The SubagentStop output that sends an ab-* sub-agent back to fix its reply, or undefined to let it stop. */
function gate(event) {
  const type = event?.agent_type;
  // Fast O(1) exit for non-ab-* agents; hasOwn so prototype keys such as "constructor" never match.
  if (typeof type !== "string" || !type.startsWith("ab-") || !Object.hasOwn(FORMATS, type) || event.stop_hook_active === true) return undefined;
  const message = event.last_assistant_message;
  if (typeof message !== "string" || message === "") return undefined;
  if (!isEntomaticalAgent(event.cwd || process.cwd(), type)) return undefined;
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
  const fs = getFs();
  const runData = (data) => {
    try {
      if (!data || !data.includes("ab-")) return;
      const out = gate(JSON.parse(data) ?? {});
      if (out) process.stdout.write(JSON.stringify(out));
    } catch { /* fail open: the sub-agent stops with the reply it gave */ }
  };
  const chunks = [], buf = Buffer.allocUnsafe(8192);
  try {
    for (;;) {
      let n = 0;
      try { n = fs.readSync(0, buf, 0, buf.length, null); } catch (e) { if (e && e.code === "EOF") break; throw e; }
      if (n === 0) break;
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
  } catch (e) {
    if (e && e.code === "EAGAIN") {
      process.stdin.on("error", () => {}).on("data", (c) => chunks.push(typeof c === "string" ? Buffer.from(c) : c))
        .on("end", () => runData(Buffer.concat(chunks).toString("utf8")));
    }
    return;
  }
  runData(Buffer.concat(chunks).toString("utf8"));
}
module.exports = { FORMATS, gate };
