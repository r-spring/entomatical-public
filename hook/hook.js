// Claude Code and Codex hook: append the event from stdin as one JSON line to the file in argv[2].
// Codex sends the same JSON shape (hook_event_name, session_id, transcript_path = its rollout file, prompt, last_assistant_message).
// Codex sessions pass the file in ENTOMATICAL_EVENTS instead, so their hook command (and Codex's approval of it) is the same for every task.
// Only small fields are kept; tool results can be megabytes and the board rereads this file.
// desc (F70, 4 November 2026): one short line per tool call for the card's live line, "Edit src/board.ts", "Bash npm test",
// "Grep foo": the tool name and the first 80 characters of its main argument, with a path under cwd made relative. The tool's full
// input is never copied.
// asks (F79): at Stop, whether the reply ends by asking something (asks() below), as one boolean. hash (F80): at PostToolUse, the
// first 8 hex characters of sha1(tool_name + tool_input), so the board can see the same call repeated without storing the input.
// agent (F96, 8 November 2026): for an Agent result, the sub-agent's id, type, model, tokens, tool calls, time, status and reply length;
// the reply itself is never copied. A background dispatch (every one seen in interactive cards on Claude Code 2.1.319; a headless card's
// ran in the foreground on Windows) has no tokens yet at its result, so
// its id, status, tokens, tool calls and time go on the UserPromptSubmit line of the notification that reports its end (9 November 2026).
// stop_hook_active (17 November 2026): Claude Code sets it true on a Stop that follows a Stop-hook block, so a hook-forced turn shows
// in the card's events; false is kept as sent. The block reason is not in the Stop input and is not recorded.
// background (28 November 2026): at Stop, the background tasks the turn leaves running (background_tasks in the Stop input of Claude Code
// 2.1.332): each one's id and type, never its command or description; with them scratchpad_dir, beside which the CLI writes each task's
// output file. The board keeps the card in Running while one of them still works (card a9f62a: its tests ran for 8 minutes after the Stop).
const fs = require("fs");
const path = require("path");
const { waitMs, readStdin, readJsonSafe, parseJsonSafe, writeAtomic } = (() => {
  try { return require("./common.js"); } catch {
    let waitBuf, seq = 0;
    const waitMs = (ms) => Atomics.wait((waitBuf ??= new Int32Array(new SharedArrayBuffer(4))), 0, 0, ms);
    const readStdin = (cb) => {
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
        cb(""); return;
      }
      cb(Buffer.concat(chunks).toString("utf8"));
    };
    const parseJsonSafe = (text, fallback = {}, allowArray = false) => {
      try { const v = JSON.parse(text); return v && typeof v === "object" && (allowArray || !Array.isArray(v)) ? v : fallback; } catch { return fallback; }
    };
    const retryFile = (fn) => {
      for (let a = 1; ; a++) {
        try { return fn(); }
        catch (e) { if (a >= 5 || (e.code !== "EPERM" && e.code !== "EBUSY" && e.code !== "EACCES")) throw e; waitMs(25 * a); }
      }
    };
    const readJsonSafe = (file, fallback = undefined) => {
      try { const v = JSON.parse(retryFile(() => fs.readFileSync(file, "utf8"))); return v && typeof v === "object" ? v : fallback; } catch { return fallback; }
    };
    const writeAtomic = (file, text, dir) => {
      const tmp = `${file}.${process.pid}.${++seq}.tmp`;
      let renamed = false;
      try {
        try { fs.writeFileSync(tmp, text); } catch (e) { if (!dir || e.code !== "ENOENT") throw e; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(tmp, text); }
        retryFile(() => { fs.renameSync(tmp, file); renamed = true; });
      } finally { if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch {} }
    };
    return { waitMs, readStdin, readJsonSafe, parseJsonSafe, writeAtomic };
  }
})();
let _crypto, _os;
const getCrypto = () => (_crypto ??= require("crypto"));
const getOs = () => (_os ??= require("os"));
const KEEP = ["hook_event_name", "session_id", "cwd", "transcript_path", "prompt", "source", "notification_type", "tool_name", "last_assistant_message", "agent_id", "agent_type", "agent_transcript_path", "model", "effort", "effort_level", "error", "stop_hook_active"];
const MAX_PROMPT = 32 * 1024;
const MAX_NOTIFICATION_PROMPT = 512;
const MAX_REPLY = 32 * 1024;
const BACKSLASH_RE = /\\/g;
const TRAILING_SLASH_RE = /\/$/;
const BG_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TASK_ID_RE = /<task-id>([A-Za-z0-9_-]{1,64})<\/task-id>/;
const STATUS_RE = /<status>([a-z_]{1,32})<\/status>/;
const CGROUP_RE = /^0::(\/[^\n]*)$/m;
const OOM_KILL_RE = /^oom_kill[ \t]+(\d+)$/m;
const DIGITS_RE = /^\d+$/;
const SESSION_ID_RE = /^[a-zA-Z0-9-]{1,80}$/;
const TURN_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const CARD_ID_RE = /^[a-f0-9]{6}$/i;
const clipText = (text, max, keepTail = false) => {
  if (typeof text !== "string" || text.length <= max) return text;
  if (!keepTail) return `${text.slice(0, max)}…`;
  const half = Math.floor(max / 2);
  return `${text.slice(0, half)}\n…[truncated]\n${text.slice(-half)}`;
};
const CODEX_TURN_HOOKS = new Set(["UserPromptSubmit", "PermissionRequest", "PostToolUse", "Stop", "Interrupt", "SubagentStart", "SubagentStop"]);
const describe = (event) => {
  const input = event.tool_input;
  if (typeof event.tool_name !== "string" || !input || typeof input !== "object") return undefined;
  const rawArg = input.file_path ?? input.notebook_path ?? input.command ?? input.pattern ?? input.url ?? input.query ?? input.description ?? input.skill ?? input.question ?? input.questions?.[0]?.question ?? input.prompt ?? "";
  let arg = String(rawArg);
  const nl = arg.indexOf("\n");
  if (nl >= 0) arg = arg.slice(0, nl);
  if (typeof event.cwd === "string" && event.cwd) {
    const cwd = event.cwd.replace(BACKSLASH_RE, "/").replace(TRAILING_SLASH_RE, "");
    const q = arg.replace(BACKSLASH_RE, "/");
    if (cwd && q.length > cwd.length && q.charCodeAt(cwd.length) === 47 && q.slice(0, cwd.length).toLowerCase() === cwd.toLowerCase()) {
      arg = q.slice(cwd.length + 1);
    }
  }
  const text = `${event.tool_name} ${arg}`.trim();
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
};
/** fields without its undefined ones, or undefined when none is left. */
const present = (fields) => {
  const kept = {};
  let any = false;
  for (const k in fields) {
    const v = fields[k];
    if (v !== undefined) { kept[k] = v; any = true; }
  }
  return any ? kept : undefined;
};
/** An Agent result's figures (F96): each field only when its source is there and of the expected type, so no prompt or reply text gets in. */
const agentSummary = (event) => {
  const input = event.tool_input && typeof event.tool_input === "object" ? event.tool_input : {};
  const r = event.tool_response && typeof event.tool_response === "object" ? event.tool_response : {};
  const chars = typeof r.content === "string" ? r.content.length
    : Array.isArray(r.content) ? r.content.reduce((n, b) => n + (typeof b?.text === "string" ? b.text.length : 0), 0) : undefined;
  const str = (v) => (typeof v === "string" ? v : undefined), num = (v) => (Number.isFinite(v) ? v : undefined);
  return present({ id: str(r.agentId), type: str(input.subagent_type), model: str(r.resolvedModel), tokens: num(r.totalTokens),
    calls: num(r.totalToolUseCount), ms: num(r.totalDurationMs), status: str(r.status), chars });
};
/** The background tasks a Stop lists as left running: id and type of each (at most 50), or undefined when it lists none. */
const background = (event) => {
  if (!Array.isArray(event.background_tasks) || !event.background_tasks.length) return undefined;
  const left = [];
  for (const b of event.background_tasks) {
    if (left.length >= 50) break;
    if (b && typeof b === "object" && typeof b.id === "string" && BG_ID_RE.test(b.id)) {
      left.push(present({ id: b.id, type: typeof b.type === "string" ? b.type.slice(0, 32) : undefined }));
    }
  }
  return left.length ? left : undefined;
};
// How a completed sub-agent's notification ends (Claude Code 2.1.319; the only two endings among 166 seen on linux by 9 November 2026,
// the <worktree> element for an agent run in a worktree of its own).
const USAGE_END = /<\/result>\n<usage><subagent_tokens>(\d{1,12})<\/subagent_tokens><tool_uses>(\d{1,9})<\/tool_uses><duration_ms>(\d{1,12})<\/duration_ms><\/usage>\n(?:<worktree>[^\n]{0,2000}<\/worktree>\n)?<\/task-notification>\s{0,4}$/;
/**
 * A background sub-agent's figures from the <task-notification> prompt that reports its end (F96, 9 November 2026; format of Claude
 * Code 2.1.319): <task-id> (the agent_id of its SubagentStart line) and <status> before <summary>Agent "…", the reply in <result>, then
 * <usage><subagent_tokens>…</subagent_tokens><tool_uses>…</tool_uses><duration_ms>…</duration_ms></usage> at the very end. The summary
 * holds the dispatcher's description and the result the sub-agent's reply, so the id and status are read only before the summary and
 * the usage only where it ends the prompt (USAGE_END): a reply cut short or a description cannot plant figures. A prompt holding a
 * second notification gets nothing rather than one agent's id with another's usage, as does a background command's, a monitor's or a
 * workflow's. A failed agent has no usage: its id and status only.
 */
const notifiedAgent = (prompt) => {
  if (typeof prompt !== "string" || !prompt.startsWith("<task-notification>") || prompt.includes("<task-notification>", 1)) return undefined;
  const at = prompt.indexOf("<summary>");
  if (at < 0 || at > 2000 || !prompt.startsWith('<summary>Agent "', at)) return undefined;
  const head = prompt.slice(0, at);
  const id = TASK_ID_RE.exec(head)?.[1];
  if (!id) return undefined;
  const usage = USAGE_END.exec(prompt.slice(-2600));
  return present({ id, status: STATUS_RE.exec(head)?.[1],
    tokens: usage ? Number(usage[1]) : undefined, calls: usage ? Number(usage[2]) : undefined, ms: usage ? Number(usage[3]) : undefined });
};
/**
 * Whether a reply ends by asking the user something (F79). No model: true when the text, with fenced code blocks left out, ends with a
 * question mark once trailing whitespace and closing markdown are ignored, or when its last 600 characters hold an option list (two
 * numbered or lettered lines at least) together with a question. A "?" inside code, or a question mid-text in a statement, is not one.
 */
const CARD_MARKER_LINE_RE = /^(?:\*\*|__)?\[CARD:(READY|NEEDS_YOU|BLOCKED)\](?:\*\*|__)?$/i;
const EXAMPLE_LEAD_RE = /^(?:example|sample|quote|draft)(?:\s+\w+)?\s*:/i;
function asks(text) {
  if (typeof text !== "string") return false;
  const raw = text.replace(/<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/gi, "").trimEnd();
  if (raw) {
    const rawLines = raw.split(/\r?\n/);
    let end = rawLines.length - 1;
    while (end >= 0 && !rawLines[end].trim()) end--;
    if (end >= 0) {
      const lastLine = rawLines[end].trim();
      let prev = end - 1;
      while (prev >= 0 && !rawLines[prev].trim()) prev--;
      const m = !(prev >= 0 && EXAMPLE_LEAD_RE.test(rawLines[prev].trim())) ? CARD_MARKER_LINE_RE.exec(lastLine) : null;
      if (m) return m[1].toUpperCase() !== "READY";
    }
  }
  // Fenced blocks go first, an unclosed last one too: a regex or a ternary ending in "?" is not a question to the user.
  const prose = text.replace(/(^|\n)[ \t]*(```|~~~)[\s\S]*?(\n[ \t]*\2[^\n]*|$)/g, "$1");
  // O(N) backward scan avoids backtracking on long trailing punctuation/whitespace runs.
  const TRAIL = /[\s*_~`)\]"'”’»>]/;
  let i = prose.length;
  while (i > 0 && TRAIL.test(prose[i - 1])) i--;
  if (i > 0 && (prose[i - 1] === "?" || prose[i - 1] === "？")) return true;
  // Keep the classifier self-contained: the panel installer embeds this function in its standalone sidecar.
  // A line of a numbered or lettered option list: "1. ", "2) ", "(3) ", "a. ", "B) ", "(c) ", also bold ("**1.**") or after a bullet.
  const OPTION = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?(?:\(?\d{1,2}\)|\d{1,2}[.)]|\(?[A-Za-z]\)|[A-Za-z][.)])(?:\*\*|__)?\s+\S/;
  // A sentence that ends in a question mark (also full-width), before whitespace, closing markdown or the end.
  const QUESTION = /[?？](?=[\s*_~`)\]"'”’»]*(?:\s|$))/;
  const tail = prose.slice(-600);
  const options = tail.split("\n").filter((l) => OPTION.test(l)).length;
  return options >= 2 && QUESTION.test(tail);
}
const hash = (event) => getCrypto().createHash("sha1").update(`${event.tool_name}\u0000${JSON.stringify(event.tool_input ?? null)}`).digest("hex").slice(0, 8);

/** The Linux scope's name, cumulative OOM kills and finite memory limit. */
function scopeMemory(env) {
  if (process.platform !== "linux") return undefined;
  try {
    const cgroup = CGROUP_RE.exec(fs.readFileSync(env.ENTOMATICAL_CGROUP_FILE || "/proc/self/cgroup", "utf8"))?.[1];
    if (!cgroup) return undefined;
    const dir = path.join(env.ENTOMATICAL_CGROUP_ROOT || "/sys/fs/cgroup", cgroup);
    const events = fs.readFileSync(path.join(dir, "memory.events"), "utf8");
    const kills = Number(OOM_KILL_RE.exec(events)?.[1]);
    if (!Number.isSafeInteger(kills) || kills <= 0) return undefined;
    const max = fs.readFileSync(path.join(dir, "memory.max"), "utf8").trim();
    // Audit of 4 December 2026, finding 17: a group with no limit ("max") is not a memory scope, so its kills are not reported.
    if (!DIGITS_RE.test(max)) return undefined;
    return { oom_scope: path.basename(cgroup), oom_kills: kills, memory_max: max };
  } catch { return undefined; }
}

/**
 * F153, F187: what a card may do to the other cards of its board, with the board CLI's full path (the session's shell does not
 * expand ~). The verbs read as the labels on a card and in its menu (the user, 8 December 2026).
 */
const boardControl = (id, home = getOs().homedir(), codex = false) => {
  const cli = `node "${path.join(home, ".entomatical", "board.js").replace(BACKSLASH_RE, "/")}"`;
  return [`Entomatical board: you are card ${id}. When the user or another card tells you to do something to other cards, do it with the board's CLI. Its verbs read as the labels on a card and in its menu, and they work on any card of this board:`,
    `- ${cli} list --all  (every card's id, title and state; the user names cards by title)`,
    `- ${cli} focus|start|stop|resume|cancel-card <id>`,
    `- ${cli} rename <id> --title "..."  |  mark-done, reopen, finish, merge, delete-task, discard-worktree, write-handoff, generate-title, switch-account, new-subtask, create-pull-request, pause-run, resume-run, stop-run, archive-run <id>`,
    `- ${cli} send <id> --text "..."  (an instruction to that card: it reads it now, or when it next starts)`,
    `- ${cli} chat read [--n 20]  |  chat post [--to <parent-id[,id...]>] [--priority] --text "..."  (shared chat board; --priority injects into specific parent card(s) only, never subtasks)`,
    `- ${cli} approve|deny <id>  (a plan or a takeover request that waits on the user: only when the user himself tells you, never your own run's)`,
    `- Subcards: ${cli} add --title "..." --prompt "..." (or --prompt-file F) [--runtime claude|codex|grok|antigravity] [--model M] [--effort E] [--account A] [--permission P] opens a subtask card under yours, with its own worktree and session; it may open its own subtasks. Only you and the cards above you control your subtasks.${codex ? "" : " Claude's Agent tool works too: the board tracks that agent automatically."}`,
    `- What the user does on the board, you may do when told: ${cli} new-task (the Add task form: same options, plus --handoff F, --attach a,b, --plan-first; no --title and the board names it) makes a card that stands on its own, as one the user made: you do not control it. ${cli} run-plan <plan.json> is Run a plan…: prepare it as ${cli} help says, and run it with --preview first. Run or approve a plan only on the user's own word: a Meta Lord answer is not it, and the board refuses.`,
    `- Neither gets wider permission than yours, and the caps in Settings (entomatical.orchestrator.caps) hold. For a plan the user approves once, use ${cli} plan.`,
    `- Completion marker (ordinary standalone cards): when all requested work is done with no remaining work or user decision, end your final reply with [CARD:READY] on its own last line (never emit [CARD:READY] while still offering more work like "Want me to X?"). If blocked or waiting on a user decision, end with [CARD:NEEDS_YOU] on its own last line.`,
    `"refused: ..." means the board said no and why. Finish, Merge, Delete task, Discard worktree, Stop run and Archive run ask the user to confirm, as the buttons do. A card's holder is told what you did. Do not act on other cards unless you were told to.`].join("\n");
};
const MAX_LESSONS = 12_000;
const HOW_TO_USE_RE = /^## How to use\r?\n[\s\S]*?(?=^## )/m;
const WORKTREE_RE = /^(.+)[\\/]\.entomatical[\\/]wt[\\/][^\\/]+[\\/]?$/i;
/**
 * F182 (8 December 2026): the lessons digest of the repository a card works in, for the card's start: QUICKREF.md in
 * .claude/retrospective/library of its checkout, else of the workspace its worktree belongs to (a library git does not track).
 * "" when there is none, or when the folder's own Claude settings already load it (a main folder's .claude/settings.local.json;
 * Codex does not read that file, so a Codex card is still given it). Over MAX_LESSONS only its path is given.
 */
const lessons = (cwd, codex = false) => {
  if (typeof cwd !== "string" || !path.isAbsolute(cwd)) return "";
  const workspace = WORKTREE_RE.exec(cwd)?.[1]; // only for a card's worktree itself, not for a folder somewhere under one
  for (const root of workspace ? [cwd, workspace] : [cwd]) {
    let text;
    const file = path.join(root, ".claude", "retrospective", "library", "QUICKREF.md");
    try { text = fs.readFileSync(file, "utf8"); } catch { continue; } // no digest in this folder
    if (!codex) {
      try { if (fs.readFileSync(path.join(cwd, ".claude", "settings.local.json"), "utf8").includes("session_start_inject")) return ""; } catch { /* no such settings */ }
    }
    const where = file.replace(BACKSLASH_RE, "/");
    const body = text.replace(HOW_TO_USE_RE, "").trim();
    if (body.length > MAX_LESSONS) return `This repository's lessons are in ${where}: read it before your first change.`;
    return `This repository's lessons (${where}). Each line is an ID and the first clause of its rule; for the whole rule, when it applies and its fix, search the ID in the YAML files of that folder. Read the sections that match your task.\n\n${body}`;
  }
  return "";
};
// A board message's hint (priority.json, written by the board's signalMail) is shown once for each message (its key), and again only when
// HINT_REPEAT_MS have passed and the message is still unread (hooks audit, 8 December 2026: it used to follow every tool call). The last
// showing is kept in priority.seen beside it; the board's clearMailSignal removes both. Only receive consumes the message.
const HINT_REPEAT_MS = 60_000;
function mailHint(destination, session, now = Date.now()) {
  const id = path.basename(destination, ".jsonl");
  const eventsDir = path.dirname(destination);
  if (!CARD_ID_RE.test(id) || path.basename(eventsDir) !== "events") return undefined;
  const dir = path.join(eventsDir, "..", "notices", id);
  const mail = readJsonSafe(path.join(dir, "priority.json"));
  if (!mail || mail.session !== session || typeof mail.hint !== "string") return undefined;
  const seenFile = path.join(dir, "priority.seen");
  const seen = readJsonSafe(seenFile);
  if (seen && seen.key === mail.key && seen.session === session && Number.isFinite(seen.t) && now - seen.t >= 0 && now - seen.t < HINT_REPEAT_MS) return undefined;
  try { writeAtomic(seenFile, JSON.stringify({ key: mail.key, session, t: now })); } catch { /* shown again next time */ }
  return mail.hint;
}
/** a and b, two hook outputs, as one: one additionalContext joined, the other fields kept. */
function merged(a, b) {
  if (!a || !b) return a || b;
  const ctx = [a.hookSpecificOutput?.additionalContext, b.hookSpecificOutput?.additionalContext].filter(Boolean).join("\n\n");
  const out = { ...a, ...b, hookSpecificOutput: { ...a.hookSpecificOutput, ...b.hookSpecificOutput } };
  if (ctx) out.hookSpecificOutput.additionalContext = ctx;
  return out;
}
const PLAN_TOOLS = new Set(["Write", "Edit", "MultiEdit"]);
const JSON_SUB_RE = /\.json/i;
/**
 * F98's PostToolUse and Stop steps (hook/plan-folder.js settle and finish) for a Claude card, with the pending list beside its settings
 * file: <board>/events/<card>.jsonl gives <board>/hooks/<card>.plan-pending. plan-folder.js is loaded only when there is work for it.
 * Returns its output, or undefined; never throws.
 */
function planStep(event, env, destination) {
  try {
    const evName = event.hook_event_name;
    const eventsDir = path.dirname(destination);
    if (path.basename(eventsDir) !== "events") return undefined;
    const pending = path.join(eventsDir, "..", "hooks", `${path.basename(destination, ".jsonl")}.plan-pending`);
    const edit = evName === "PostToolUse" && PLAN_TOOLS.has(event.tool_name) && typeof event.tool_input?.file_path === "string" && JSON_SUB_RE.test(event.tool_input.file_path);
    if (!edit && !(evName === "Stop" && fs.existsSync(pending))) return undefined;
    // Windows: Node looks for "git" in the working folder first, here the card's folder; with this set it looks in PATH only (src/program.ts).
    process.env.NoDefaultCurrentDirectoryInExePath = "1";
    const plan = require("./plan-folder.js");
    return edit ? plan.settle(event, env, plan.commitPlan, pending) : plan.finish(event, env, pending);
  } catch { return undefined; }
}
const appendLine = (file, text) => {
  let madeDir = false;
  for (let attempt = 1; ; attempt++) {
    try {
      fs.appendFileSync(file, text);
      return;
    } catch (e) {
      if (e.code === "ENOENT" && !madeDir) {
        madeDir = true;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        attempt--;
        continue;
      }
      if (attempt >= 5 || (e.code !== "EPERM" && e.code !== "EBUSY")) throw e;
      waitMs(25);
    }
  }
};
const append = (event, env = process.env, print = (text) => process.stdout.write(text), destArg = process.argv[2], subagentContinues = false) => {
  // The editor's shared app-server cannot give each hook process a different environment. Entomatical registers only its own
  // panel threads beside this script; all other sessions still have no destination and are ignored.
  let destination;
  if (!destArg && typeof event.session_id === "string" && SESSION_ID_RE.test(event.session_id)) {
    const route = readJsonSafe(path.join(path.dirname(process.argv[1]), "panel-sessions", `${event.session_id}.json`));
    if (route) {
      let ok = true;
      // A route is reserved before the prepared card is committed. An independent
      // hook must see that commit before it can append to the card's journal.
      if (route.board) {
        const cards = readJsonSafe(route.board);
        if (!Array.isArray(cards)) ok = false;
        else {
          const card = cards.find((row) => row.id === route.taskId);
          if (!card?.codexPanelBridge || card.sessionId !== event.session_id) return;
          if (route.reused && event.hook_event_name === "Stop" &&
              (!event.turn_id || event.turn_id !== card.codexEditorPolicy?.turnId)) return;
        }
      }
      if (ok && typeof route.events === "string" && path.isAbsolute(route.events)) destination = route.events;
    }
  }
  // Claude's hook takes an output argument. Codex uses its runtime environment or a registered panel route.
  const codex = !destArg && (env.ENTOMATICAL_RUNTIME === "codex" || (!env.ENTOMATICAL_RUNTIME && !!destination));
  destination ||= destArg || env.ENTOMATICAL_EVENTS;
  if (!destination) return; // a Codex session Entomatical did not start
  const evName = event.hook_event_name;
  const mem = (process.platform === "linux" && (evName === "Stop" || evName === "StopFailure" || env.ENTOMATICAL_CGROUP_FILE)) ? scopeMemory(env) : undefined;
  const line = mem ? { t: Date.now(), ...mem } : { t: Date.now() };
  if (subagentContinues) line.subagent_continues = true;
  if (env.ENTOMATICAL_TERMINAL_LAUNCH) line.terminal_launch_id = env.ENTOMATICAL_TERMINAL_LAUNCH;
  for (let i = 0; i < KEEP.length; i++) {
    const k = KEEP[i];
    if (event[k] !== undefined) line[k] = event[k];
  }
  if (typeof line.prompt === "string") {
    const cap = line.prompt.startsWith("<task-notification>") ? MAX_NOTIFICATION_PROMPT : MAX_PROMPT;
    line.prompt = clipText(line.prompt, cap);
  }
  if (typeof line.last_assistant_message === "string") {
    line.last_assistant_message = clipText(line.last_assistant_message, MAX_REPLY, true);
  }
  if (codex && CODEX_TURN_HOOKS.has(evName)
    && typeof event.turn_id === "string" && TURN_ID_RE.test(event.turn_id)) line.turn_id = event.turn_id;
  const desc = describe(event);
  if (desc) line.desc = desc;
  if (evName === "Stop") {
    if (typeof event.last_assistant_message === "string") line.asks = asks(event.last_assistant_message);
    const left = background(event);
    if (left) { line.background = left; const dir = event.scratchpad_dir; if (typeof dir === "string" && dir.length < 1024 && path.isAbsolute(dir)) line.scratchpad_dir = dir; }
  } else if (evName === "PostToolUse" || evName === "PostToolUseFailure") {
    if (typeof event.tool_name === "string") {
      line.hash = hash(event);
      if (evName === "PostToolUse" && event.tool_name === "TodoWrite" && Array.isArray(event.tool_input?.todos)) {
        const todos = event.tool_input.todos.slice(0, 20)
          .filter((item) => item && typeof item === "object" && typeof item.content === "string" && item.content.trim())
          .map((item) => ({ content: clipText(item.content.trim(), 120), status: typeof item.status === "string" ? item.status.slice(0, 24) : "unknown" }));
        if (todos.length) line.todos = todos;
      } else if (evName === "PostToolUse" && event.tool_name === "Agent") {
        const a = agentSummary(event);
        if (a) line.agent = a;
      }
    }
  } else if (evName === "UserPromptSubmit") {
    const a = notifiedAgent(event.prompt);
    if (a) line.agent = a;
  }
  appendLine(destination, JSON.stringify(line) + "\n");
  // F153 (the user, 4 December 2026): every card's session hears at its start (and after a compaction) that it may act on any card.
  if (evName === "SessionStart" && !line.agent_id) {
    const id = path.basename(destination, ".jsonl");
    if (CARD_ID_RE.test(id) && path.basename(path.dirname(destination)) === "events") {
      // F182: with it, the lessons of the repository the card works in.
      let learned = "";
      try { learned = lessons(event.cwd, codex); } catch { /* the card starts without them */ }
      print(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: [boardControl(id, undefined, codex), learned].filter(Boolean).join("\n\n") } }));
    }
  } else if (evName === "PostToolUse" || evName === "Stop") {
    // One JSON object on stdout: the board-message hint and the plan-file note of one PostToolUse are merged.
    let out;
    if (evName === "PostToolUse" && !line.agent_id && line.session_id) {
      const hint = mailHint(destination, line.session_id);
      if (hint) out = { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: hint } };
    }
    // F98 (hooks audit, 8 December 2026): a Claude card's plan-file step runs in this process, not in a second one (argv[2] only; the
    // Codex copy of this script has no plan-folder.js beside it). A failure there never stops the event line, already written.
    if (destArg && !codex) out = merged(out, planStep(event, env, destination));
    if (out) print(JSON.stringify(out));
  }
};
if (require.main === module) {
  readStdin(async (data) => {
    const event = parseJsonSafe(data);
    let decision;
    const scopedAgent = process.argv[3] === "--subagents" && typeof event.agent_type === "string" && event.agent_type.startsWith("ab-");
    if (scopedAgent && event.hook_event_name === "SubagentStop") {
      try { decision = require("./receipt-gate.js").gate(event); } catch { /* a missing gate lets the agent stop */ }
    }
    try { append(event, process.env, undefined, process.argv[2], decision?.decision === "block"); } catch { /* an unavailable ledger must not suppress the sub-agent hook */ }
    // Older settings start a separate brief or receipt process. Only a command that requests both duties handles both.
    if (!scopedAgent) return;
    try {
      if (event.hook_event_name === "SubagentStart") {
        // The brief runs git. On Windows resolve it from PATH rather than from the sub-agent's working directory.
        process.env.NoDefaultCurrentDirectoryInExePath = "1";
        const additionalContext = await require("./subagent-brief.js").briefAsync(event);
        if (additionalContext) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext } }));
      } else if (decision) process.stdout.write(JSON.stringify(decision));
    } catch { /* keep the standalone hooks' fail-open behavior */ }
  });
}
module.exports = { asks, hash, describe, agentSummary, notifiedAgent, background, append, boardControl, lessons, mailHint, merged, planStep, HINT_REPEAT_MS };
