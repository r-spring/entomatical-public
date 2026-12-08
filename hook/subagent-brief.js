// Claude Code SubagentStart hook for ab-* sub-agents (F96, scoped sub-agents): briefs the sub-agent, before its first prompt, with live
// worktree facts (branch, HEAD, how far origin/main is ahead, this machine's parity todo features, today's evidence folder) and the
// standing rules, so a dispatch prompt holds only the task, the files and the acceptance test.
// Each fact is read in its own try: a failing command leaves "unknown" on that line only. Other agent types get nothing.
// Prints nothing when it has no brief; on any error it prints nothing and exits 0, so the sub-agent starts as it would without the hook.
const fs = require("fs");
let _path, _cp;
const getPath = () => (_path ??= require("path"));
const getCp = () => (_cp ??= require("child_process"));
const AB_SAFE_RE = /^ab-[a-z0-9-]+$/;
const FEATURE_ID_RE = /^F\d+$/;
const CONFLICT_RE = /^(<<<<<<<|>>>>>>>|\|\|\|\|\|\|\|) |^=======$/;
const FEATURE_HEADING_RE = /^## (F\d{2,3}) .+$/;
const SIDE_STATUS_RE = /^- (windows|linux):\s*(.*)$/;
const VALID_STATUS_RE = /^(done|todo|n\/a)\b/;
const DIGITS_RE = /^\d+$/;
const NL_RE = /\r?\n/;
const RULES = [
  "Change nothing outside the worktree; never write under ~/.entomatical, ~/.claude* or the repo's .entomatical/ state.",
  "Scratch files only in your temporary folder (TMP, TEMP or TMPDIR: the card's folder under the workspace's .entomatical/tmp); delete them before you reply.",
  "Never read token or credential files.",
  "Bound every grep: -m N or | head; no variable-length regex over a minified file.",
  "Reply in the format your agent definition names, within its line cap.",
];

/** Finding 15 guard: only brief ab-* sub-agents inside a repo with docs/parity/FEATURES.md and .claude/agents/<type>.md. */
function isEntomaticalAgent(cwd, type) {
  if (!AB_SAFE_RE.test(type)) return false;
  const path = getPath();
  return fs.existsSync(path.join(cwd, "docs", "parity", "FEATURES.md"))
    && fs.existsSync(path.join(cwd, ".claude", "agents", `${type}.md`));
}

/** The IDs whose side column starts with "todo", from the `node tools/parity.js --status` table. Throws when the header lacks side. */
function todoFeatures(statusTable, side) {
  const rows = statusTable.split("\n").map((line) => line.split("|").map((cell) => cell.trim()));
  const col = rows.find((cells) => cells[1] === "ID")?.indexOf(side) ?? -1;
  if (col < 2) throw new Error(`no ${side} column`);
  return rows.filter((cells) => FEATURE_ID_RE.test(cells[1]) && cells[col]?.startsWith("todo")).map((cells) => cells[1]);
}

/**
 * Fast in-process equivalent of `todoFeatures(node tools/parity.js --status, side)`: reads docs/parity/FEATURES.md directly (<1 ms)
 * without spawning a second Node process. Validates the same status/conflict invariants as tools/parity.js so a broken spec throws.
 */
function todoFromSpec(cwd, side) {
  if (side !== "windows" && side !== "linux") throw new Error(`no ${side} column`);
  const text = fs.readFileSync(getPath().join(cwd, "docs", "parity", "FEATURES.md"), "utf8");
  const lines = text.split(NL_RE);
  const seen = new Set();
  const todos = [];
  let cur = null;
  const finish = () => {
    if (!cur) return;
    if (!cur.windows || !cur.linux) throw new Error(`${cur.id} missing status`);
    if (cur[side].startsWith("todo")) todos.push(cur.id);
    cur = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (CONFLICT_RE.test(line)) throw new Error("merge conflict marker");
    if (line.startsWith("## ")) {
      finish();
      const h = FEATURE_HEADING_RE.exec(line);
      if (h) {
        if (seen.has(h[1])) throw new Error(`duplicate ${h[1]}`);
        seen.add(h[1]);
        cur = { id: h[1], windows: undefined, linux: undefined };
      }
      continue;
    }
    if (!cur) continue;
    const m = SIDE_STATUS_RE.exec(line);
    if (!m) continue;
    const status = m[2].trim();
    if (cur[m[1]] !== undefined || !VALID_STATUS_RE.test(status)) throw new Error(`invalid ${cur.id} ${m[1]} status`);
    cur[m[1]] = status;
  }
  finish();
  return todos;
}

/** fn's value, or "unknown" when it throws. */
const orUnknown = (fn) => { try { return fn(); } catch { return "unknown"; } };

function formatBranch(revOut, ahead) {
  const [headSha, mainSha, fullRef] = revOut.split(NL_RE);
  if (!headSha || !mainSha || !fullRef || !DIGITS_RE.test(ahead)) throw new Error("bad git output");
  const name = fullRef.startsWith("refs/heads/") ? fullRef.slice("refs/heads/".length) : "(detached)";
  return `${name} at ${headSha.slice(0, 8)}; origin/main ${mainSha.slice(0, 8)}, ${ahead} commit${ahead === "1" ? "" : "s"} ahead of you`;
}

function formatBrief(cwd, branch, todo, side) {
  // shortcut: the folder date is the host's local date from Node's clock, so near midnight it may name yesterday's or today's folder.
  const now = new Date();
  // Windows evidence folders have always been parity-win-<date> (docs/evidence/parity-win-*); the parity column is still "windows".
  const folder = `docs/evidence/parity-${side === "windows" ? "win" : side}-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}/`;
  const evidence = orUnknown(() => `${folder} ${fs.existsSync(getPath().join(cwd, folder)) ? "(exists)" : "(absent)"}`);
  return [
    `Worktree: ${cwd}`,
    `Branch: ${branch}`,
    `Machine: ${side}; parity todo here: ${todo}`,
    `Evidence folder today: ${evidence}`,
    "",
    "Rules:",
    ...RULES.map((rule) => `- ${rule}`),
  ].join("\n");
}

/** The brief for an ab-* sub-agent, or undefined for any other type. run(file, args) returns a command's trimmed stdout in event.cwd or throws. */
function brief(event, run, side = process.platform === "win32" ? "windows" : "linux") {
  const type = event?.agent_type;
  if (typeof type !== "string" || !type.startsWith("ab-")) return undefined;
  const cwd = event.cwd || process.cwd(); // where run executes when the event names no cwd
  if (run) {
    // Finding 15 guard for real directories; synthetic unit-test cwds that do not exist on disk still run with injected mocks.
    if (fs.existsSync(cwd) && !isEntomaticalAgent(cwd, type)) return undefined;
    const branch = orUnknown(() => {
      const name = run("git", ["branch", "--show-current"]) || "(detached)";
      const head = run("git", ["rev-parse", "--short", "HEAD"]);
      const main = run("git", ["rev-parse", "--short", "origin/main"]);
      const ahead = run("git", ["rev-list", "--count", "HEAD..origin/main"]);
      return `${name} at ${head}; origin/main ${main}, ${ahead} commit${ahead === "1" ? "" : "s"} ahead of you`;
    });
    const todo = orUnknown(() => todoFeatures(run("node", ["tools/parity.js", "--status"]), side).join(", ") || "none");
    return formatBrief(cwd, branch, todo, side);
  }
  if (!isEntomaticalAgent(cwd, type)) return undefined;
  const exec = (args) => getCp().execFileSync("git", args, { cwd, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
  const branch = orUnknown(() => formatBranch(
    exec(["rev-parse", "HEAD", "origin/main", "--symbolic-full-name", "HEAD"]),
    exec(["rev-list", "--count", "HEAD..origin/main"]),
  ));
  const todo = orUnknown(() => todoFromSpec(cwd, side).join(", ") || "none");
  return formatBrief(cwd, branch, todo, side);
}

/** Async fast path for CLI: runs the 2 git queries in parallel and parses docs/parity/FEATURES.md in-process. */
async function briefAsync(event, side = process.platform === "win32" ? "windows" : "linux") {
  const type = event?.agent_type;
  if (typeof type !== "string" || !type.startsWith("ab-")) return undefined;
  const cwd = event.cwd || process.cwd();
  if (!isEntomaticalAgent(cwd, type)) return undefined;
  const todo = orUnknown(() => todoFromSpec(cwd, side).join(", ") || "none");
  const { execFile } = getCp();
  const exec = (args) => new Promise((resolve, reject) => {
    execFile("git", args, { cwd, encoding: "utf8", timeout: 5000, windowsHide: true }, (err, stdout) => {
      if (err) reject(err); else resolve(stdout.trim());
    });
  });
  let branch = "unknown";
  try {
    const [revOut, ahead] = await Promise.all([
      exec(["rev-parse", "HEAD", "origin/main", "--symbolic-full-name", "HEAD"]),
      exec(["rev-list", "--count", "HEAD..origin/main"]),
    ]);
    branch = formatBranch(revOut, ahead);
  } catch { /* branch stays unknown */ }
  return formatBrief(cwd, branch, todo, side);
}

function readStdin(cb) {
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
        .on("end", () => cb(Buffer.concat(chunks).toString("utf8")));
      return;
    }
    cb("");
    return;
  }
  cb(Buffer.concat(chunks).toString("utf8"));
}

if (require.main === module) {
  // Windows: Node looks for a program named without a folder ("git", "node") in the working folder first, here the sub-agent's
  // folder, so a git.exe left there would run. With this variable in the starting process it looks in PATH only (src/program.ts).
  process.env.NoDefaultCurrentDirectoryInExePath = "1";
  readStdin(async (data) => {
    try {
      if (!data || !data.includes("ab-")) return;
      const event = JSON.parse(data) ?? {};
      const additionalContext = await briefAsync(event, process.platform === "win32" ? "windows" : "linux");
      if (additionalContext) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext } }));
    } catch { /* fail open: the sub-agent starts without a brief */ }
  });
}
module.exports = { brief, briefAsync, todoFeatures, todoFromSpec, RULES };
