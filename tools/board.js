#!/usr/bin/env node
// Entomatical's board command for sessions (spec docs/agents/README.md, 4.1 to 4.3; F69 to F71).
// The extension places this file at ~/.entomatical/board.js, so briefs can name it on both machines; the source is tools/board.js.
// It reads the board's own files under <repo>/.entomatical and never a transcript. Node built-ins only: the placed copy has no
// node_modules. The repo is ENTOMATICAL_REPO (every task session has it), else the outermost folder above cwd with .entomatical/tasks.json.
//
//   node ~/.entomatical/board.js list [--mine] [--all] [--live]  status lines; --mine includes descendants, --live requires a current owner snapshot
//   node ~/.entomatical/board.js show <id|self> [--last 20]    status, identity, permissions, checks and recent events
//   node ~/.entomatical/board.js models|accounts|capabilities [--json]   valid labels and implemented runtime features
//   node ~/.entomatical/board.js wait [--mine | --ids a,b] [--timeout 600]   prints unseen settled states or changes since this card last waited; exit 2 on timeout
//   node ~/.entomatical/board.js watch [--mine]               streams one status line per change, never exits (a card changes many times a turn: for Claude Code's Monitor tool use listen)
//   node ~/.entomatical/board.js listen                        orchestrator in the Claude Code panel: run it under Claude Code's Monitor tool. Prints each notice the board
//                               would type into a terminal ("Child settled: ...", messages, plan approval), as it comes; never exits. Arm it again when the Monitor expires
//   node ~/.entomatical/board.js events <id|self> [--from n]  raw event lines
//   node ~/.entomatical/board.js search "<words>" [--n 5] [--files a,b] [--json]   Done cards related to the words, best first: what each was asked, the files it changed,
//                               its last commit and how it ended. Read from the Done-card index (no model); ids such as F89 or FR-06 and shared files count most
//   node ~/.entomatical/board.js index [--rebuild]             write the Done-card index if it is missing (--rebuild: again from the cards, their events and git)
//   node ~/.entomatical/board.js add --title T --prompt-file F [--parent <id>] [--account A] [--model M] [--effort E]
//                               [--planner P --planner-effort E --executor X --executor-effort E]
//                               [--runtime claude|codex|grok|antigravity] [--permission bypass] [--rule-file F.json | --autoRule] [--after a,b] [--start auto|manual] [--json] [--may-open|--orchestrator] [--role judge|scribe|research] [--judge] [--watch id,id]
//                               governed run: [--profile REF] --assignment-file F.json {key, outcome, owns?, acceptance?, evidence?, returns?} [--delegate-file F.json {allowed?, defaultChild?, depth?}]
//   node ~/.entomatical/board.js submit --head <commit> --summary-file F [--base <commit>] [--files a,b] [--check "<claimed check>"] [--covers A-01,A-02] [--limitations T] [--decision T]
//                               governed child: hand off a clean committed revision to the card that opened you
//   node ~/.entomatical/board.js integrate <child>            accept the clean revision of a child you opened into your own card branch; governed runs require the validated submission
//   node ~/.entomatical/board.js readiness [<id>|self]        governed run: what the board's readiness check says now (a child: integrate; the root: Finish), with reasons
//   node ~/.entomatical/board.js overview [<root>|self] [--since <seq>]   governed run: compact brief, project state and events after seq (expired: true = rebuild from the snapshot)
//   node ~/.entomatical/board.js council convene plan|milestone|final   governed root: the user's saved council reviews one fixed package read-only (members on exactly the saved accounts)
//   node ~/.entomatical/board.js council reconcile <checkpoint> --file F.json   governed root: [{finding: "<member>/<id>", disposition: confirmed|disproved|outside-scope|unresolved, evidence?, rationale?}]
//   node ~/.entomatical/board.js council retry <checkpoint> <member>  |  council show [<checkpoint>]   governed root: one more attempt for an invalid or late member; the full record
//   node ~/.entomatical/board.js capabilities --profile REF   governed run: the full pinned manifest of one profile you may delegate
//   Models: Claude opus, sonnet, haiku, fable each run the fixed full id in src/models.ts CLAUDE_MODEL_IDS; another version the claude binary lists runs by its full id (`models` lists them), and any other Claude full id runs its family's current one. For Codex sol, terra, luna, astra; Grok grok, build; and Antigravity's from models, a short name always runs the newest version of that model, and a full id of any version runs the newest too. `models` lists each name with the id it runs now (--effort: Codex efforts, or the agent's thought levels).
//   node ~/.entomatical/board.js send <id> --text-file F | --text T
//   node ~/.entomatical/board.js mcp                           stdio MCP tools board_send and board_receive for this card
//   node ~/.entomatical/board.js stop|start|resume|done|cancel|cancel-card|adopt <id>
//                               stop, start (= resume; starts a card that never ran), cancel (= cancel-card) and send work on ANY card on the board when you are told to;
//                               done and adopt only on cards you hold. A card you do not hold: its holder is told
//   node ~/.entomatical/board.js focus <id>                    the card's Focus button, on ANY card of the board (as the verbs below)
//   node ~/.entomatical/board.js rename <id> --title "<name>"  |  switch-account <id> [--account A]   the card menu's Rename and Switch account
//   node ~/.entomatical/board.js mark-done|reopen|finish|merge|delete-task|discard-worktree|write-handoff|generate-title|new-subtask|asana-task|obsidian-note <id>
//   node ~/.entomatical/board.js create-pull-request|pause-run|resume-run|stop-run|archive-run|allow-delegation <id>
//                               the card menu's items, as the user's click: Finish, Merge, Delete task, Discard worktree, Stop run, Archive run,
//                               Create Pull Request, New subtask and the pickers ask the user; the holder is told. Refused when the menu would
//                               not offer it, in a governed run, and for ending your own card or one you hold (done, integrate, cancel, finish self)
//   node ~/.entomatical/board.js claim <id> --reason "<text>"   take control of a card whose holders have finished (owner done, cancelled or idle 30 min, the card not live)
//   node ~/.entomatical/board.js claim-tree <root> --reason "<text>"   claim every open card a finished or idle run left behind; live cards stay and are listed
//   node ~/.entomatical/board.js request-takeover <id> --reason "<text>"   ask the user (Approve or Deny) when claim is refused; a live owner may hand it over first
//   node ~/.entomatical/board.js approve|deny <id>     answer a plan or a takeover request that waits on the user, when the user tells you to; never your own run's
//   node ~/.entomatical/board.js transfer <id|self> --to <card> [--reason "<text>"]   give a card you control (self: every open card you opened) to another orchestrator (old name: handoff)
//   node ~/.entomatical/board.js rebind --session <current-session-id>   explicitly bind a detached controller (a session that is not the card's own waits for the user to Allow it on the board)
//   node ~/.entomatical/board.js receive                       consume messages for this card (also works in detached sessions)
//   node ~/.entomatical/board.js ready                         declare this orchestrator's delivery ready for final checks
//   node ~/.entomatical/board.js discard <id>                  unavailable to agents; ask the user to review and discard manually
//   node ~/.entomatical/board.js switch <id> --account A       move a stopped card to another signed-in account (Switch account), then resume it
//   node ~/.entomatical/board.js finish self                   when the whole run is delivered: the board reviews it after this turn; on Done it merges, pushes and cleans up
//   node ~/.entomatical/board.js finish <id>                   root of an approved run: close a card of your run or of the user's whose work is in the target already (worktree removed, Done; never merges or pushes);
//                               where that is refused to you (not an orchestrator, or a card another run holds), it is the card's Finish button
//   node ~/.entomatical/board.js turn-done                     Grok or Antigravity card terminal: your turn ended; your card moves to Review (run it last, every turn)
//   node ~/.entomatical/board.js note "<text>"                 a notification for the user, with Open
//   node ~/.entomatical/board.js plan [--caps-file F.json] [--policy-file F.json]  root proposes one approval for the whole tree
//   node ~/.entomatical/board.js screen <id> [--lines 60]       what a descendant card's terminal shows (Card terminal, Grok, Antigravity)
//   node ~/.entomatical/board.js type <id> [--text T | --text-file F] [--key escape] [--key ctrl-c] [--enter] [--override]
//                               type into a descendant card's terminal: keys first, then text, then Enter. Refused if the user typed
//                               there since your last screen; read it, then decide (--override types over him anyway)
//   node ~/.entomatical/board.js reload-windows                reload every VS Code window running Entomatical (ends their sessions)
// Write verbs carry the current runtime session id; a different controller must explicitly rebind, and the user must allow a rebind from a session that is not the card's own.
// the user's own terminal (no ENTOMATICAL_TASK; F95, src/operator.ts): with ENTOMATICAL_OPERATOR_TOKEN, or --operator to read
// ~/.entomatical/operator-token, stop|resume|done|cancel|send|transfer|approve|deny act as the card's buttons do (handoff: transfer's old name). The request carries an
// HMAC of the token, never the token. Kept out of the help text on purpose: it is not for agents.
// Write verbs drop a request in <repo>/.entomatical/inbox/<nonce>.json and wait for inbox/done/<nonce>.json (spec 4.1): `add` up to 90 s,
// every other verb up to 20 s. A client that gives up removes its request, so nothing it no longer waits for starts later. A request
// the board has started on (inbox/started/<nonce>) is never removed: the client waits for it up to 10 minutes. No answer prints
// "no answer yet:" and exits 2; "refused:" and exit 1 mean the board answered with a refusal.
"use strict";
const fs = require("fs");
const path = require("path");
let _crypto, _waitBuf;
const getCrypto = () => (_crypto ??= require("crypto"));
const waitMs = (ms) => Atomics.wait((_waitBuf ??= new Int32Array(new SharedArrayBuffer(4))), 0, 0, ms);

const WAIT_POLL_MS = 2000;
const ID = /^[0-9a-f]{6}$/;
const CHECK_JSON_RE = /^check-\d+\.json$/;
const WAIT_CHIP_RE = /interrupted|input|cancelled|ready|taken over|handed to|takeover/;
const ACK_RE = /^\d+\.ack$/;
const NUM_RE = /^\d+$/;
const SLOT_RE = /^(\d+)(?:\.ack)?$/;
const NONCE_RE = /^[a-z0-9]+-[0-9a-f]{8}$/;
const SETTLED_STATUSES = new Set(["review", "needs-input", "done"]);
const PROTOCOL_VERSION = 3;
function capabilities(repo) {
  try { return JSON.parse(fs.readFileSync(path.join(repo, ".entomatical", "capabilities.json"), "utf8")); }
  catch { throw new Error("No capability snapshot. Open this repo with the updated Entomatical extension."); }
}
const freshCapabilities = (repo) => {
  const c = capabilities(repo);
  if (Date.now() - Date.parse(c.at) > 30000 || !Number.isFinite(Date.parse(c.at))) throw new Error("Board snapshot is stale; open the owning window to refresh live state.");
  return c;
};

function findRepo(cwd, env = process.env) {
  const has = (d) => fs.existsSync(path.join(d, ".entomatical", "tasks.json"));
  if (env.ENTOMATICAL_REPO && has(env.ENTOMATICAL_REPO)) return path.resolve(env.ENTOMATICAL_REPO);
  let found;
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    if (has(d)) found = d; // keep going: a worktree under <repo>/.entomatical/wt/<id> may carry a board of its own; the outermost is the repo's
    // The workspace's .entomatical/tmp (src/workspace.ts): a test board made there is never mistaken for the real one above it.
    if (path.dirname(d) === d || fs.existsSync(path.join(d, "ENTOMATICAL-TEMP-ROOT"))) return found;
  }
}
const readTasks = (repo) => { try { return JSON.parse(fs.readFileSync(path.join(repo, ".entomatical", "tasks.json"), "utf8")); } catch { return []; } };
// Opening a conversation URI carries the Codex thread across to the editor, but not the first app-server's task env.
// The owner rechecks an inferred card against the caller's thread before consuming its mail.
function messagingCardId(repo, env) {
  if (env.ENTOMATICAL_TASK !== undefined || !env.CODEX_THREAD_ID) return env.ENTOMATICAL_TASK ?? null;
  if (env.ENTOMATICAL_RUNTIME ? env.ENTOMATICAL_RUNTIME !== "codex" : env.CLAUDE_CODE_SESSION_ID) return null;
  const tasks = readTasks(repo);
  const matches = Array.isArray(tasks) ? tasks.filter((t) => t?.sessionId === env.CODEX_THREAD_ID) : [];
  if (matches.length > 1) throw new Error("Ambiguous editor thread on this board.");
  const [card] = matches;
  if (card?.provider !== "codex" || card.codexEditor !== true || typeof card.id !== "string" || !ID.test(card.id)) return null;
  if (tasks.some((t) => t !== card && t?.id === card.id)) throw new Error("Ambiguous card id on this board.");
  return card.status === "done" || card.cancelled ? null : card.id;
}
const statusFile = (repo) => path.join(repo, ".entomatical", "status.jsonl");
const eventsFile = (repo, id) => path.join(repo, ".entomatical", "events", `${id}.jsonl`);
/**
 * Streams an events JSONL file in 64 KB chunks to extract everything `show` needs in O(lastCount) memory:
 * prompt count, tool call count, the last Stop reply (trimmed to 600 chars), and the last `lastCount` top-level events.
 */
function summarizeEvents(repo, id, lastCount) {
  let fd;
  try { fd = fs.openSync(eventsFile(repo, id), "r"); } catch { return { prompts: 0, calls: 0, reply: undefined, last: [] }; }
  try {
    const size = fs.fstatSync(fd).size;
    if (size === 0) return { prompts: 0, calls: 0, reply: undefined, last: [] };
    const CHUNK = 64 * 1024;
    const buf = Buffer.alloc(Math.min(CHUNK, size));
    let pos = 0, carry = Buffer.alloc(0);
    let prompts = 0, calls = 0, reply;
    const ring = new Array(lastCount);
    let ringPos = 0, ringCount = 0;
    const handleLine = (lineBuf) => {
      if (!lineBuf.length) return;
      let e;
      try { e = JSON.parse(lineBuf.toString("utf8")); } catch { return; }
      if (!e || typeof e !== "object") return;
      const ev = e.hook_event_name;
      if (e.agent_id !== undefined) return;
      if (ev === "Stop" && typeof e.last_assistant_message === "string") reply = e.last_assistant_message.trim().slice(0, 600);
      if (ev === "UserPromptSubmit") prompts++;
      else if (ev === "PostToolUse") calls++;
      ring[ringPos] = {
        t: e.t,
        hook_event_name: ev,
        desc: e.desc,
        source: e.source,
        error: e.error,
        tool_name: e.tool_name,
        prompt: typeof e.prompt === "string" ? e.prompt.slice(0, 256) : undefined,
        last_assistant_message: typeof e.last_assistant_message === "string" ? e.last_assistant_message.slice(0, 256) : undefined,
      };
      ringPos = (ringPos + 1) % lastCount;
      if (ringCount < lastCount) ringCount++;
    };
    while (pos < size) {
      const want = Math.min(buf.length, size - pos);
      const bytesRead = fs.readSync(fd, buf, 0, want, pos);
      if (bytesRead <= 0) break;
      pos += bytesRead;
      let start = 0;
      for (let nl; (nl = buf.indexOf(10, start)) >= 0 && nl < bytesRead; start = nl + 1) {
        const part = buf.subarray(start, nl);
        const lineBuf = carry.length ? Buffer.concat([carry, part]) : part;
        carry = Buffer.alloc(0);
        handleLine(lineBuf);
      }
      if (start < bytesRead) {
        const rem = Buffer.from(buf.subarray(start, bytesRead));
        carry = carry.length ? Buffer.concat([carry, rem]) : rem;
      }
    }
    if (carry.length) handleLine(carry);
    const last = [];
    const firstIdx = ringCount < lastCount ? 0 : ringPos;
    for (let i = 0; i < ringCount; i++) last.push(ring[(firstIdx + i) % lastCount]);
    return { prompts, calls, reply, last };
  } finally { fs.closeSync(fd); }
}
/** Reads the last `maxBytes` of a log file so `show` never loads megabytes just for the trailing 6 lines. */
function readTail(file, maxBytes = 32 * 1024) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, maxBytes);
    const buf = Buffer.alloc(len);
    const n = fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString("utf8", 0, n);
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}
/**
 * Every complete record of status.jsonl from byte `from`, with the byte offset after the last complete line (an append in progress
 * is read next time). Bytes, not characters: the lines hold "·" and "…", so a character slice drifted off the file (seen live on
 * 4 November 2026: a master's `wait` missed its child's settle). The file is truncated when a window takes the board over.
 */
function readStatus(repo, from = 0, { latestOnly = false } = {}) {
  const empty = (offset) => (latestOnly ? { records: [], byId: new Map(), offset } : { records: [], offset });
  let fd;
  try { fd = fs.openSync(statusFile(repo), "r"); } catch { return empty(0); }
  try {
    const size = fs.fstatSync(fd).size;
    if (size < from) from = 0;
    if (size === from) return empty(from);
    const CHUNK = 64 * 1024;
    const buf = Buffer.alloc(Math.min(CHUNK, size - from));
    const records = [];
    const byId = latestOnly ? new Map() : null;
    let pos = from;
    let offset = from;
    let carry = Buffer.alloc(0);
    while (pos < size) {
      const want = Math.min(buf.length, size - pos);
      const bytesRead = fs.readSync(fd, buf, 0, want, pos);
      if (bytesRead <= 0) break; // truncated mid-read
      pos += bytesRead;
      let start = 0;
      for (let nl; (nl = buf.indexOf(10, start)) >= 0 && nl < bytesRead; start = nl + 1) {
        const part = buf.subarray(start, nl);
        const lineBuf = carry.length ? Buffer.concat([carry, part]) : part;
        offset += lineBuf.length + 1;
        carry = Buffer.alloc(0);
        if (lineBuf.length) {
          try {
            const rec = JSON.parse(lineBuf.toString("utf8"));
            if (byId) { if (rec && typeof rec.id === "string") byId.set(rec.id, rec); }
            else records.push(rec);
          } catch { /* skip malformed line */ }
        }
      }
      if (start < bytesRead) {
        const rem = Buffer.from(buf.subarray(start, bytesRead));
        carry = carry.length ? Buffer.concat([carry, rem]) : rem;
      }
    }
    if (byId) return { get records() { return [...byId.values()]; }, byId, offset };
    return { records, offset };
  } finally { fs.closeSync(fd); }
}
/** Coalesced wake primitive shared by waitFor, listen and request: fs.watch triggers immediate wakeup with a timer/sleep fallback. */
function createWaker(sleep) {
  let poke = false, wakeResolve;
  return {
    reset() { poke = false; },
    trigger() {
      poke = true;
      if (wakeResolve) { const r = wakeResolve; wakeResolve = undefined; r(); }
    },
    wait(ms) {
      if (poke) return Promise.resolve();
      return new Promise((resolve) => {
        let settled = false, timer;
        const done = () => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (wakeResolve === done) wakeResolve = undefined;
          resolve();
        };
        wakeResolve = done;
        if (sleep) Promise.resolve(sleep(ms)).then(done, done);
        else timer = setTimeout(done, ms);
      });
    },
  };
}
/** The latest record per card. */
const latest = (records) => { const m = new Map(); for (const r of records) if (r && typeof r.id === "string") m.set(r.id, r); return m; };
const ago = (ms, now = Date.now()) => { const m = Math.max(0, Math.round((now - ms) / 60000)); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const label = (e) => { if (typeof e.desc === "string") return e.desc; const first = (s) => (typeof s === "string" ? s.trim().split("\n")[0].slice(0, 70) : "");
  switch (e.hook_event_name) { case "UserPromptSubmit": return `Prompt: ${first(e.prompt)}`; case "Stop": return `Stop: ${first(e.last_assistant_message)}`; case "StopFailure": return `StopFailure: ${e.error ?? "API error"}`;
    case "PermissionRequest": return `Permission: ${e.tool_name ?? ""}`; case "SessionStart": return `SessionStart${e.source ? ` (${e.source})` : ""}`; default: return String(e.hook_event_name ?? "event"); } };

function resolveId(arg, env) {
  const id = arg === "self" || arg === undefined ? env.ENTOMATICAL_TASK : arg;
  if (!id || !ID.test(id)) throw new Error(arg === "self" || arg === undefined ? "No ENTOMATICAL_TASK in this session's environment; give the card id." : `Not a card id: ${arg}`);
  return id;
}
const flag = (argv, name) => argv.includes(name);
const opt = (argv, name) => {
  const prefix = `${name}=`;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") break;
    if (arg.startsWith(prefix)) return arg.slice(prefix.length);
    if (arg === name) {
      if (i + 1 >= argv.length || argv[i + 1].startsWith("--")) throw new Error(`${name} requires a value.`);
      return argv[i + 1];
    }
  }
  return undefined;
};

/** Which cards a list, wait or watch covers: --mine (opened by this task), --ids a,b, or every card but this one (--all includes it). */
function filterFor(argv, env, tasks = []) {
  const ids = opt(argv, "--ids");
  if (ids) { const set = new Set(ids.split(",").map((s) => s.trim()).filter(Boolean)); return (r) => set.has(r.id); }
  if (flag(argv, "--mine")) {
    const me = env.ENTOMATICAL_TASK;
    if (!me || !ID.test(me)) throw new Error("--mine needs ENTOMATICAL_TASK in this session's environment.");
    const descendants = new Set([me]);
    for (let grew = true; grew;) { grew = false; for (const t of tasks) if (descendants.has(t.openedBy) && !descendants.has(t.id)) { descendants.add(t.id); grew = true; } }
    return (r) => {
      if (descendants.has(r.openedBy)) descendants.add(r.id);
      return r.id !== me && (descendants.has(r.id) || r.watchedBy === me);
    };
  }
  const me = env.ENTOMATICAL_TASK;
  return (r) => flag(argv, "--all") || r.id !== me;
}

function showText(repo, id, now = Date.now(), lastCount = 5) {
  const tasks = readTasks(repo), task = tasks.find((t) => t.id === id);
  if (!task) throw new Error(`No card ${id} on this board.`);
  let root = task;
  for (let depth = 0; root.openedBy && depth < 10; depth++) {
    const parent = tasks.find((t) => t.id === root.openedBy);
    if (!parent) break;
    root = parent;
  }
  const { prompts, calls, reply, last } = summarizeEvents(repo, id, lastCount);
  const record = readStatus(repo, 0, { latestOnly: true }).byId.get(id);
  const since = Date.parse(task.statusAt ?? task.updatedAt);
  const out = [];
  let snapshot = {}; try { snapshot = capabilities(repo); } catch { /* older owner: preserve ISO below */ }
  const zone = snapshot.hostTimezone;
  // This CLI is also placed as a standalone file. Interpret the same offset pairs as the webview.
  const time = (at) => {
    const date = new Date(at);
    const offset = snapshot.hostTimeOffsets?.findLast(([from]) => from <= date.getTime())?.[1];
    const timeZone = typeof offset === "number" ? "UTC" : zone;
    if (typeof offset === "number") date.setTime(date.getTime() + offset * 1000);
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone });
  };
  out.push(`${task.id}  ${task.cancelled ? "cancelled" : task.status}  since ${time(since)} (${ago(since, now)})  "${task.title}"`);
  out.push(`time: ${new Date(since).toISOString()}${zone ? ` (${zone})` : " (owner timezone unavailable)"}`);
  out.push(`runtime: ${task.provider || "claude"}  session: ${task.sessionId || "not started"}  parent: ${task.openedBy || "none"}  root: ${task.orchestrator?.root || root.id}  permission: ${task.permission === "bypass" ? "Bypass permissions" : task.permission || "account default"}`);
  const assigned = task.takenOver ? (task.controller ? "external session" : "operator") : task.watchedBy || task.openedBy || "operator";
  out.push(`assigned controller: ${assigned}  grouping parent: ${task.parentId || "none"}`);
  out.push(`launch state: ${record?.launchState ?? "not recorded"}`);
  if (task.controller) out.push(`controller: ${task.controller.mode} ${task.controller.sessionId}, last request ${task.controller.at}`);
  // F95: who controls it now and how it got there; the full record is in .entomatical/transfers.jsonl (`events <id>` prints it).
  for (const r of (task.transfers ?? []).slice(-3)) out.push(`${r.op === "takeover" ? "taken over" : "handed"}: ${r.from ?? "none"} -> ${r.to} by ${r.by} (${r.via}${r.approvedBy ? `, approved by ${r.approvedBy}` : ""}) at ${r.at}${r.reason ? `: ${r.reason}` : ""}`);
  if (task.takeoverAsk) out.push(`takeover asked: by ${task.takeoverAsk.by} at ${task.takeoverAsk.at}: ${task.takeoverAsk.reason} (the user decides)`);
  if (task.runPolicy) out.push(`run policy: ${JSON.stringify(task.runPolicy)}`);
  if (task.stepHold) out.push(`hold: ${task.stepHold}`);
  if (task.startRetryAt) out.push(`start retry eligible: ${new Date(task.startRetryAt).toISOString()}`);
  if (task.launchError) out.push(`launch failed: ${task.launchError}`);
  if (record?.doing) out.push(`doing: ${record.doing}`);
  if (reply) out.push(`last reply: ${reply.split("\n").slice(0, 8).join("\n            ")}`);
  const commands = task.completion?.commands ?? [];
  if (commands.length) {
    const c = task.checks;
    let line = `checks: ${c?.status === "complete" ? "passed" : c?.status === "error" ? "failed" : c?.status === "running" ? "running" : "pending (not run yet)"} (${commands.join(" · ")})`;
    if (c?.status === "error" && c.run) {
      // The failing command's last lines, from the run folder the board keeps.
      try {
        const n = fs.readdirSync(c.run).filter((f) => CHECK_JSON_RE.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(c.run, f), "utf8"))).find((j) => j.exitCode !== 0);
        const i = n ? commands.indexOf(n.command) : -1;
        if (i >= 0) { const tail = readTail(path.join(c.run, `check-${i}.log`)).trim().split("\n").slice(-6); line += `\n  ${n.command} (exit ${n.exitCode}):\n  ` + tail.join("\n  "); }
      } catch { /* no log */ }
      if (c.error) line += `\n  ${c.error}`;
    }
    out.push(line);
  } else out.push("checks: none");
  const chips = [];
  if (task.status === "needs-input") chips.push("needs input");
  if (task.interrupted && task.status === "review" && !task.cancelled) chips.push("interrupted");
  if (task.headless) chips.push("headless");
  if (task.takenOver) chips.push("taken over");
  const moved = task.transfers?.at(-1);
  if (moved && moved.to === task.openedBy) chips.push(`${moved.op === "takeover" ? "taken over by" : "handed to"} ${moved.to}`); // transfer, or handoff before 27 November 2026
  if (task.takeoverAsk) chips.push(`takeover asked by ${task.takeoverAsk.by}`);
  if (task.deliveryReady) chips.push("delivery ready");
  if (task.cancelled) chips.push("cancelled");
  if (task.paused) chips.push(task.paused === "budget" ? "paused (budget reached)" : "paused");
  if (task.finishAsked && task.status !== "done") chips.push("asked to finish (the board reviews the run)");
  if (task.waitsForReset) chips.push(`waits for reset ${time(task.waitsForReset.at)}`);
  if (task.openedBy) chips.push(`opened by ${task.openedBy}`);
  if (task.orchestrator) chips.push(`orchestrator (${task.orchestrator.opened ?? 0} of ${task.orchestrator.caps?.total ?? "?"} opened)`);
  if (task.plan && !task.approved) chips.push("plan ready");
  if (task.approved) chips.push("plan approved");
  const bound = task.controller?.sessionId ?? task.orchestrator?.session;
  if (bound) chips.push(`rebound to ${bound.slice(0, 8)}`);
  const waiting = record?.chips?.find((x) => x.startsWith("notices waiting"));
  if (waiting) chips.push(waiting);
  out.push(`chips: ${chips.join(", ") || "none"}`);
  // Cost: prompts from the events and the points the account moved during its runs.
  const isAcp = task.provider === "grok" || task.provider === "antigravity";
  const finished = (task.usageRuns ?? []).filter(r => r.endedAt);
  const movement = (key, minutes, label) => {
    const meter = u => u?.windows ? u.windows.find(w => w.minutes === minutes) : { pct: u?.[key], resets: u?.[key + "Resets"] };
    let points = 0;
    for (const run of finished) {
      const a = meter(run.start), b = meter(run.end);
      if (!Number.isFinite(a?.pct) || !Number.isFinite(b?.pct) || b.pct < a.pct ||
        (typeof a.resets === "number" && a.resets * 1000 <= run.end.at)) return `${label} unknown`;
      points += b.pct - a.pct;
    }
    return `+${Math.round(points * 10) / 10} pp ${label}`;
  };
  out.push(`cost: ${prompts} prompt${prompts === 1 ? "" : "s"} · ${calls} tool call${calls === 1 ? "" : "s"}` + (isAcp ? " · Provider usage unavailable" : finished.length ? ` · account moved ${movement("week", 10080, "weekly")}, ${movement("fiveHour", 300, "5-hour")}` : ""));
  const agyOrch = task.agyOrchestrator ? [task.agyOrchestrator.planner && `planner=${task.agyOrchestrator.planner}`, task.agyOrchestrator.plannerEffort && `plannerEffort=${task.agyOrchestrator.plannerEffort}`, task.agyOrchestrator.executor && `executor=${task.agyOrchestrator.executor}`, task.agyOrchestrator.executorEffort && `executorEffort=${task.agyOrchestrator.executorEffort}`].filter(Boolean).join(" ") : "";
  out.push(`branch: ${task.branch ?? "none"}  worktree: ${task.worktree ?? "none"}${task.account ? `  account: ${task.account}` : ""}${task.model ? `  model: ${task.model}` : ""}${agyOrch ? `  orchestrator: ${agyOrch}` : ""}`);
  if (last.length) out.push("events:", ...last.map((e) => `  ${time(e.t)} ${label(e)}`));
  return out.join("\n");
}

/** Lines for `list`: the latest status line per card from status.jsonl, else a plain line built from tasks.json (no owner yet). */
function listLines(repo, keep, all, tasks = readTasks(repo)) {
  const records = readStatus(repo, 0, { latestOnly: true }).byId;
  const lines = [];
  for (const t of tasks) {
    if (!all && t.status === "done") continue;
    const r = records.get(t.id);
    const fake = { id: t.id, openedBy: t.openedBy ?? null, watchedBy: t.watchedBy ?? t.openedBy ?? null };
    if (!keep(r ?? fake)) continue;
    lines.push(r?.line ?? `${t.id}  ${t.status.padEnd(11)} ${ago(Date.parse(t.updatedAt)).padStart(8)}  "${t.title}"  (no status line yet: the board writes one once a window owns this repo)`);
  }
  return lines;
}

/** A card's waits share observed states, so completion between separate CLI calls cannot disappear into the next baseline. */
async function waitFor(repo, keep, timeoutMs, once, write, sleep, observationFile, priority) {
  const waiting = priority?.();
  if (waiting) { write(waiting.hint + "\n"); return 0; }
  const initial = readStatus(repo, 0, { latestOnly: true });
  let { offset } = initial;
  const settled = (r) => SETTLED_STATUSES.has(r.status);
  const stateKey = (r) => JSON.stringify([r.status, r.checks, r.chips?.filter((c) => WAIT_CHIP_RE.test(c)), settled(r) ? [r.last, r.since] : null, r.status === "needs-input" ? r.asks : null]);
  let observed = {};
  if (observationFile) try { observed = JSON.parse(fs.readFileSync(observationFile, "utf8")); } catch { /* first wait or damaged cursor: report settled cards again */ }
  const states = new Map(observationFile ? Object.entries(observed && typeof observed === "object" ? observed : {}) : [...initial.byId].map(([id, r]) => [id, stateKey(r)]));
  let dirty = false;
  let lastPrune = Date.now();
  const pruneStates = (recentIds) => {
    if (states.size <= 64) return;
    const tasks = readTasks(repo);
    if (Array.isArray(tasks) && tasks.length > 0) {
      const live = new Set(tasks.map((t) => t?.id).filter(Boolean));
      if (recentIds) for (const id of recentIds) live.add(id);
      for (const id of [...states.keys()]) {
        if (!live.has(id)) { states.delete(id); dirty = true; }
      }
    }
    while (states.size > 1000) {
      const oldest = states.keys().next().value;
      if (oldest === undefined) break;
      states.delete(oldest);
      dirty = true;
    }
    lastPrune = Date.now();
  };
  const changedSinceSeen = (records, first = false) => records.filter((r) => {
    if (!keep(r)) return false;
    const previous = states.get(r.id), key = stateKey(r);
    states.set(r.id, key);
    if (previous !== key) dirty = true;
    return !once || (previous !== key && (!first || previous !== undefined || settled(r)));
  });
  const saveObserved = () => {
    if (!observationFile || !dirty) return;
    fs.mkdirSync(path.dirname(observationFile), { recursive: true });
    const tmp = `${observationFile}.${process.pid}.${Date.now().toString(36)}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(states)));
      for (let attempt = 1; ; attempt++) {
        try { fs.renameSync(tmp, observationFile); break; } catch (e) {
          if (attempt >= 5 || (e.code !== "EPERM" && e.code !== "EBUSY")) throw e;
          waitMs(25);
        }
      }
      dirty = false;
    } catch {
      try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ }
    }
  };
  pruneStates(initial.byId.keys());
  if (observationFile) {
    const unseen = changedSinceSeen([...initial.byId.values()], true);
    for (const r of unseen) write(`${r.line ?? JSON.stringify(r)}\n`);
    saveObserved();
    if (unseen.length && once) return 0;
  }
  let seenAt = offset;
  const dir = path.join(repo, ".entomatical");
  const waker = createWaker(sleep);
  let watcher;
  try { watcher = fs.watch(dir, (_e, f) => { if (f === "status.jsonl" || priority && f === "notifications.json") waker.trigger(); }); watcher.on("error", () => {}); } catch { /* the poll still runs */ }
  const end = Date.now() + timeoutMs;
  try {
    for (;;) {
      waker.reset();
      const mail = priority?.();
      if (mail) { write(mail.hint + "\n"); return 0; }
      const { records, offset: next } = readStatus(repo, offset);
      if (next < seenAt) { offset = 0; } // truncated by a new owner: its first lines are the whole board, not changes
      const changed = changedSinceSeen(records);
      offset = next; seenAt = next;
      if (states.size > 64 && Date.now() - lastPrune >= 60_000) pruneStates(records.map((r) => r.id));
      if (changed.length) { for (const r of changed) write(`${r.line ?? JSON.stringify(r)}\n`); saveObserved(); if (once) return 0; }
      saveObserved();
      if (once && Date.now() >= end) return 2;
      const waitMs = once ? Math.min(WAIT_POLL_MS, Math.max(1, end - Date.now())) : WAIT_POLL_MS;
      await waker.wait(waitMs);
    }
  } finally { watcher?.close(); }
}

// ---- write verbs: the inbox (spec 4.1, 5.3) ----
function readArgText(argv, fileFlag, textFlag) {
  const file = opt(argv, fileFlag);
  if (file) return fs.readFileSync(file, "utf8");
  const text = textFlag && opt(argv, textFlag);
  return typeof text === "string" ? text : undefined;
}
/** The operator's signature (src/operator.ts operatorMac): HMAC-SHA256 of the nonce and the request without `mac`. */
const operatorMac = (token, nonce, req) => getCrypto().createHmac("sha256", token).update(`${nonce}\n${JSON.stringify(req)}`).digest("hex");
const OPERATOR_VERBS = ["stop", "start", "resume", "done", "cancel", "send", "transfer", "handoff", "approve", "deny"];
const OPERATOR_VERB_SET = new Set(OPERATOR_VERBS);
/**
 * F187 (the user, 8 December 2026): verbs that read as a card's Focus button and menu items, for any card of the board. Each is the
 * `ui` op with the message type the extension's handle() takes for that control (src/orchestrator.ts UI_VERBS is the other way round).
 */
const UI_VERBS = { focus: "open", rename: "rename", "generate-title": "generateTitle", "write-handoff": "writeHandoff", "switch-account": "switchAccount",
  "asana-task": "asana", "obsidian-note": "obsidian", "new-subtask": "subtask", "mark-done": "done", reopen: "reopen", "create-pull-request": "createPr", merge: "merge",
  "discard-worktree": "discard", "delete-task": "delete", "pause-run": "pauseRun", "resume-run": "resumeRun", "stop-run": "stopRun", "archive-run": "archiveRun", "allow-delegation": "makeOrchestrator" };
const ID_VERBS = new Set(["send", "stop", "start", "resume", "done", "cancel", "cancel-card", "adopt", "discard", "switch", "claim", "claim-tree", "request-takeover", "approve", "deny", "integrate", "readiness", "read", "elrond", "park", ...Object.keys(UI_VERBS)]);
const COUNCIL_ACTIONS = new Set(["convene", "reconcile", "retry", "show"]);
const READ_VERBS = new Set(["list", "show", "wait", "watch", "listen", "mcp", "events", "models", "accounts", "capabilities", "overview", "search", "index"]);
const WRITE_VERBS = new Set(["add", "send", "receive", "stop", "start", "resume", "done", "cancel", "adopt", "rebind", "ready", "note", "plan", "discard", "switch", "finish", "screen", "type",
  "claim", "claim-tree", "request-takeover", "transfer", "handoff", "turn-done", "submit", "integrate", "readiness", "council", "read", "elrond", "park", "approve", "deny",
  "cancel-card", "focus", "rename", "generate-title", "write-handoff", "switch-account", "asana-task", "obsidian-note", "new-subtask", "mark-done", "reopen",
  "create-pull-request", "merge", "discard-worktree", "delete-task", "pause-run", "resume-run", "stop-run", "archive-run", "allow-delegation"]);
const LOG_LEVELS = new Map([["debug", 0], ["info", 1], ["notice", 2], ["warning", 3], ["error", 4], ["critical", 5], ["alert", 6], ["emergency", 7]]);
/**
 * F95: the verb `transfer` was `handoff` until 27 November 2026; both are accepted. The request says "transfer" to a host that lists it
 * in capabilities.json, and "handoff" to an older one, which knows no other name.
 */
function transferOp(repo) {
  try { return capabilities(repo).capabilities?.controls?.includes("transfer") ? "transfer" : "handoff"; } catch { return "transfer"; }
}
/** the user's own terminal (F95 item 5): the token, or undefined for a card's session. A card's session never signs as the operator. */
function operatorToken(argv, env, home) {
  if (env.ENTOMATICAL_TASK !== undefined || env.ENTOMATICAL_RUNTIME || env.ENTOMATICAL_SESSION || env.CODEX_THREAD_ID || env.CLAUDE_CODE_SESSION_ID) {
    if (flag(argv, "--operator")) throw new Error("--operator is for the user's own terminal.");
    return undefined;
  }
  if (env.ENTOMATICAL_OPERATOR_TOKEN) return env.ENTOMATICAL_OPERATOR_TOKEN.trim();
  if (!flag(argv, "--operator")) return undefined;
  try { return fs.readFileSync(path.join(home ?? require("os").homedir(), ".entomatical", "operator-token"), "utf8").trim(); }
  catch { throw new Error("No operator token at ~/.entomatical/operator-token. A window running this Entomatical version makes it."); }
}
/** The runtime session this command runs in: what a write verb is bound by, and what `listen` marks itself with. */
const sessionOf = (env) => env.ENTOMATICAL_RUNTIME === "claude" ? env.CLAUDE_CODE_SESSION_ID || env.ENTOMATICAL_SESSION
  : env.ENTOMATICAL_RUNTIME === "codex" ? env.CODEX_THREAD_ID || env.ENTOMATICAL_SESSION
  : ["grok", "antigravity"].includes(env.ENTOMATICAL_RUNTIME) ? env.ENTOMATICAL_SESSION
  : env.CODEX_THREAD_ID || env.CLAUDE_CODE_SESSION_ID || env.ENTOMATICAL_SESSION;

function priorityMail(dir, session) {
  if (!session) return;
  try {
    const mail = JSON.parse(fs.readFileSync(path.join(dir, "priority.json"), "utf8"));
    if (mail.session === (typeof session === "function" ? session() : session) && typeof mail.key === "string" && typeof mail.hint === "string") return mail;
  } catch { /* no pending steer for this session */ }
}

/**
 * F132: this card's notices, for a session the board cannot type into (an orchestrator in the Claude Code panel). The session runs it
 * under Claude Code's Monitor tool, where every printed line is an event that wakes it. Each poll it says "listening" in
 * <repo>/.entomatical/notices/<card>/listening.json; while that is fresh the board leaves each notice it would have typed into a
 * terminal as a file beside it (src/board.ts deliver), and this prints the file and deletes it. A file is renamed before it is
 * printed and deleted only once the text has left this process, so the board never takes back one that was printed; when the
 * write fails (nobody reads this listener any more) the file goes back and the listener ends. One a killed listener held is printed
 * by the next. The newest listener is the card's: an older one may be printing into a Monitor that has gone, so it ends when it
 * sees the newer mark. Never exits otherwise; `stop` is for the tests.
 * Measured on card f69592 (27 November 2026): Monitor delivers one notice of several lines as one event, without its blank lines.
 */
const LISTEN_FRESH_MS = 10_000;
const LISTEN_BEAT_MS = 4_000;
const NOTICE_FILE = /^\d{15}-\d{4}\.txt$/;
async function listen(repo, env, write, sleep, stop = () => false) {
  const delay = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const me = env.ENTOMATICAL_TASK;
  if (!me || !ID.test(me)) throw new Error("listen prints the notices of this session's own card, and there is no ENTOMATICAL_TASK here.");
  const dir = path.join(repo, ".entomatical", "notices", me), mark = path.join(dir, "listening.json"), started = Date.now();
  fs.mkdirSync(dir, { recursive: true });
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
  const marked = () => { try { return JSON.parse(fs.readFileSync(mark, "utf8")); } catch { return undefined; } }; // none yet, or being written
  const another = (m) => !!m && m.pid !== process.pid && alive(m.pid);
  let lastBeat = 0;
  // Written aside and renamed in, as saveObserved does: the board reading it halfway took it for no listener and took a notice back.
  const beat = async () => {
    const tmp = `${mark}.${process.pid}.${getCrypto().randomBytes(4).toString("hex")}.tmp`;
    const at = Date.now();
    let renamed = false;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ session: sessionOf(env) || null, pid: process.pid, started, at }));
      for (let attempt = 1; ; attempt++) { // as writeFileAtomic (src/sessions.ts): Windows refuses the rename while the board has the file open
        try { fs.renameSync(tmp, mark); renamed = true; lastBeat = at; return; } catch (e) {
          if (attempt >= 3 || (e.code !== "EPERM" && e.code !== "EBUSY" && e.code !== "EACCES")) throw e;
          await delay(50 * attempt);
        }
      }
    } catch { /* the board is reading it: the next poll writes it */ }
    finally { if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch { /* the next beat overwrites it */ } }
  };
  const names = () => { try { return fs.readdirSync(dir); } catch { return []; } };
  const before = marked();
  await beat();
  // An older listener that still runs may be printing a notice right now: it gets one poll to finish and to see this mark.
  if (another(before) && Date.now() - before.at < LISTEN_FRESH_MS) await delay(WAIT_POLL_MS + 500);
  // What a killed listener had taken but perhaps not printed is printed again, in its place.
  for (const f of names().filter((n) => n.endsWith(".txt.printing"))) try { fs.renameSync(path.join(dir, f), path.join(dir, f.slice(0, -9))); } catch { /* the board took it back to the inbox */ }
  const waker = createWaker(sleep);
  let watcher, lastPriority;
  try { watcher = fs.watch(dir, (_e, f) => { if (f === "priority.json" || f && NOTICE_FILE.test(f)) waker.trigger(); }); watcher.on("error", () => {}); } catch { /* the poll still runs */ }
  try {
    for (;;) {
      const now = marked();
      if (another(now) && now.started > started) return 0; // a newer listener is the card's now
      if (Date.now() - lastBeat >= LISTEN_BEAT_MS) await beat();
      waker.reset();
      const mail = priorityMail(dir, sessionOf(env));
      if (mail && mail.key !== lastPriority) await write(mail.hint + "\n");
      lastPriority = mail?.key;
      for (const f of names().filter((n) => NOTICE_FILE.test(n)).sort()) {
        const file = path.join(dir, f), taken = `${file}.printing`;
        let text;
        try { fs.renameSync(file, taken); text = fs.readFileSync(taken, "utf8"); } catch { continue; } // the board took it back first
        try { await write(`${text.trimEnd()}\n`); }
        catch (e) { try { fs.renameSync(taken, file); } catch { /* the board has it */ } throw e; } // nobody reads this listener: the notice stays for the next one, or goes back to the inbox
        fs.rmSync(taken, { force: true });
      }
      if (stop()) return 0;
      await waker.wait(WAIT_POLL_MS);
    }
  } finally { watcher?.close(); }
}

const PENDING_ADD_ACK_TTL_MS = 5 * 60_000;
const PENDING_ADD_MAX_DIRS = 32;
function prunePendingAdds(rootDir, keepKey) {
  let keys;
  try { keys = fs.readdirSync(rootDir); } catch { return; }
  const now = Date.now();
  const ackedDirs = [];
  for (const k of keys) {
    if (k === keepKey) continue;
    const d = path.join(rootDir, k);
    let files;
    try { files = fs.readdirSync(d); } catch { continue; }
    const acks = new Set(files.filter((f) => ACK_RE.test(f)).map((f) => f.slice(0, -4)));
    let newestAck = 0;
    let hasUnacked = false;
    for (const f of files) {
      if (NUM_RE.test(f)) {
        if (acks.has(f)) {
          try {
            const mt = fs.statSync(path.join(d, `${f}.ack`)).mtimeMs;
            if (mt > newestAck) newestAck = mt;
            if (now - mt >= PENDING_ADD_ACK_TTL_MS) {
              fs.rmSync(path.join(d, f), { force: true });
              fs.rmSync(path.join(d, `${f}.ack`), { force: true });
            }
          } catch { /* racing */ }
        } else {
          hasUnacked = true;
        }
      } else if (!ACK_RE.test(f)) {
        try {
          if (now - fs.statSync(path.join(d, f)).mtimeMs >= PENDING_ADD_ACK_TTL_MS) fs.rmSync(path.join(d, f), { force: true });
        } catch { /* gone */ }
      }
    }
    try {
      const left = fs.readdirSync(d);
      if (!left.length) fs.rmdirSync(d);
      else if (!hasUnacked) ackedDirs.push({ d, newestAck });
    } catch { /* racing or non-empty */ }
  }
  if (ackedDirs.length > PENDING_ADD_MAX_DIRS) {
    ackedDirs.sort((a, b) => a.newestAck - b.newestAck);
    for (const entry of ackedDirs.slice(0, ackedDirs.length - PENDING_ADD_MAX_DIRS)) {
      try { fs.rmSync(entry.d, { recursive: true, force: true }); } catch { /* racing */ }
    }
  }
}

/** How long a request the board has started on is waited for, counted from the board's mark (finding 6 of the audit of 4 December 2026). */
const STARTED_WAIT_MS = 600_000;

/** Writes the request and waits for the owner window's answer. With none, the result has `noAnswer` and says whether the board had `started`. */
async function request(repo, body, env, timeoutMs = 20_000, sleep, token, startedMs = STARTED_WAIT_MS) {
  const crypto = getCrypto();
  const inbox = path.join(repo, ".entomatical", "inbox");
  const doneDir = path.join(inbox, "done");
  fs.mkdirSync(doneDir, { recursive: true });
  let nonce = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
  const session = sessionOf(env);
  // Phase 3: a host that speaks protocol 3 gets it named, so a governed run can refuse older clients; an older host never sees the field.
  let hostProtocol = 0; try { hostProtocol = Number(JSON.parse(fs.readFileSync(path.join(repo, ".entomatical", "capabilities.json"), "utf8")).protocolVersion) || 0; } catch { /* none yet */ }
  let req = { v: 1, by: env.ENTOMATICAL_TASK ?? null, session: session || null, at: new Date().toISOString(), ...(hostProtocol >= 3 && !token ? { protocol: PROTOCOL_VERSION } : {}), ...body };
  if (token) { req = { v: 1, by: "operator", session: null, at: new Date().toISOString(), ...body }; req = { ...req, mac: operatorMac(token, nonce, req) }; }
  // An add can outlive its sender. Keep the same journal nonce and envelope until that caller reads its answer.
  let pending, pendingDir, pendingGen;
  if (body.op === "add" && !token) {
    const key = crypto.createHash("sha256").update(JSON.stringify([req.by, req.session, body])).digest("hex");
    const pendingRoot = path.join(inbox, "pending-adds");
    const dir = path.join(pendingRoot, key);
    pendingDir = dir;
    fs.mkdirSync(dir, { recursive: true });
    prunePendingAdds(pendingRoot, key);
    // One slot per acknowledged repetition. Concurrent retries share an immutable nonce and can acknowledge only their own slot.
    const generation = fs.readdirSync(dir).reduce((n, file) => ACK_RE.test(file) ? Math.max(n, parseInt(file, 10) + 1) : n, 0);
    pendingGen = generation;
    const slot = path.join(dir, String(generation)), fresh = path.join(dir, nonce);
    pending = slot + ".ack";
    fs.writeFileSync(fresh, JSON.stringify({ nonce, at: req.at, protocol: req.protocol }), { flag: "wx", mode: 0o600 });
    try { fs.linkSync(fresh, slot); }
    catch (e) {
      if (e.code !== "EEXIST") throw e;
      const prior = JSON.parse(fs.readFileSync(slot, "utf8"));
      if (!NONCE_RE.test(prior.nonce) || !Number.isFinite(Date.parse(prior.at)))
        throw new Error("The unfinished add has an unreadable request record. Check board.js list --mine before retrying.");
      nonce = prior.nonce;
      const priorDone = path.join(doneDir, `${prior.nonce}.json`);
      // Refresh `at` if the prior attempt timed out past (or would wait past) the board's 2-minute staleness cutoff and has no done receipt.
      // Keeping `prior.nonce` still lets the board's request journal reject duplicates if it was already handled.
      const priorAtMs = Date.parse(prior.at);
      const at = !fs.existsSync(priorDone) && (!Number.isFinite(priorAtMs) || Date.now() - priorAtMs + timeoutMs >= 110_000) ? new Date().toISOString() : prior.at;
      req = { v: 1, by: req.by, session: req.session, at, ...(prior.protocol ? { protocol: prior.protocol } : {}), ...body };
    } finally { fs.rmSync(fresh, { force: true }); }
  }
  const file = path.join(inbox, `${nonce}.json`), tmp = `${file}.${crypto.randomUUID()}.tmp`;
  const doneName = `${nonce}.json`;
  const done = path.join(doneDir, doneName);
  const waker = createWaker(sleep);
  let watcher;
  try { watcher = fs.watch(doneDir, (_e, f) => { if (!f || f === doneName) waker.trigger(); }); watcher.on("error", () => {}); } catch { /* the poll still runs */ }
  try {
    if (!fs.existsSync(done)) {
      try {
        fs.writeFileSync(tmp, JSON.stringify(req, null, 2));
        for (let attempt = 1; ; attempt++) {
          try { fs.renameSync(tmp, file); break; } catch (e) {
            if (attempt >= 5 || (e.code !== "EPERM" && e.code !== "EBUSY")) throw e;
            waitMs(25);
          }
        }
      } catch (e) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ }
        throw e;
      }
    }
    const read = () => {
      if (!fs.existsSync(done)) return undefined;
      let answer;
      try { answer = JSON.parse(fs.readFileSync(done, "utf8")); } catch { return undefined; } // mid-write: read again
      if (pending) {
        fs.closeSync(fs.openSync(pending, "a", 0o600));
        // Clean up earlier acknowledged slots in this key directory (other key dirs were already pruned above).
        try {
          for (const f of fs.readdirSync(pendingDir)) {
            const m = SLOT_RE.exec(f);
            if (m && parseInt(m[1], 10) < pendingGen) fs.rmSync(path.join(pendingDir, f), { force: true });
          }
        } catch { /* best effort */ }
      }
      return answer;
    };
    // Audit of 4 December 2026, finding 6. The board writes inbox/started/<nonce> when it starts on a request and removes it with the
    // answer (src/board.ts processInbox). While that mark is there the request is being carried out: this waits on, until the mark is
    // startedMs old (a dead board must not hold a caller for ever), and never deletes the request. With no mark the short limit holds
    // and the request is withdrawn: deleted first, then one more look, because the board writes its mark before it checks that the
    // request is still there. So "withdrawn" is said only of a request the board did not carry out.
    const started = path.join(inbox, "started", nonce), begin = Date.now();
    let marked = false, withdrawn = false, pollMs = 20;
    for (;;) {
      waker.reset();
      const answer = read();
      if (answer) return answer;
      let markedAt;
      try { markedAt = fs.statSync(started, { throwIfNoEntry: false })?.mtimeMs; } catch { /* being removed */ }
      marked = markedAt !== undefined;
      const now = Date.now();
      if (marked) {
        if (now - markedAt >= startedMs) break;
      } else {
        if (withdrawn) break;
        if (now - begin >= timeoutMs) {
          fs.rmSync(file, { force: true }); withdrawn = true; // nobody waits for it now: not started later (the board's 2-minute limit covers a killed client)
        }
      }
      const nextWait = marked || withdrawn ? pollMs : Math.min(pollMs, Math.max(1, timeoutMs - (now - begin)));
      pollMs = Math.min(200, Math.round(pollMs * 1.5));
      await waker.wait(nextWait);
    }
    const late = read(); // written between the last two looks
    if (late) return late;
    const seconds = (ms) => Math.round(ms / 1000);
    return marked
      ? { noAnswer: true, started: true, error: `The board started on this request over ${seconds(startedMs)} s ago and has not answered. The request is not withdrawn and may still be carried out: do not send it again, check with board.js list --mine (or show <id>). If no VS Code window owns this repo's board, tell the user.` }
      : { noAnswer: true, started: false, error: `The board did not start on this request in ${seconds(timeoutMs)} s. The request is withdrawn and nothing was done. The board may be busy with another request, or no VS Code window owns this repo's board. Send it again later.` };
  } finally { watcher?.close(); }
}
async function writeVerb(argv, repo, env, timeoutMs, home) {
  const verb = argv[0];
  const token = operatorToken(argv, env, home);
  if (token && !OPERATOR_VERB_SET.has(verb)) throw new Error(`From the user's terminal: ${OPERATOR_VERBS.filter((v) => v !== "handoff").join(", ")}. ${verb} needs a card's session (ENTOMATICAL_TASK).`);
  if (!token && (verb === "approve" || verb === "deny") && !env.ENTOMATICAL_TASK) throw new Error(`${verb} answers a takeover request and is the user's: use Approve or Deny on the notification.`);
  const id = ID_VERBS.has(verb) ? resolveId(argv[1], env) : undefined;
  let body;
  switch (verb) {
    case "claim": case "claim-tree": case "request-takeover": {
      const reason = opt(argv, "--reason");
      if (!reason || !reason.trim()) throw new Error(`${verb} needs --reason "<why>"; it goes in the audit record${verb === "request-takeover" ? " and to the user" : ""}.`);
      body = { op: verb, id, reason }; break;
    }
    case "transfer": case "handoff": {
      const to = opt(argv, "--to"), reason = opt(argv, "--reason");
      if (!to || !ID.test(to)) throw new Error(`${verb} needs --to <card id>.`);
      if (token && argv[1] === "self") throw new Error(`${verb} self is a card's own; from the user's terminal name the card.`);
      body = { op: transferOp(repo), ...(argv[1] === "self" ? { self: true } : { id: resolveId(argv[1], env) }), to, ...(reason ? { reason } : {}) };
      break;
    }
    case "approve": case "deny": body = { op: verb, id }; break;
    case "add": {
      const prompt = readArgText(argv, "--prompt-file", "--prompt");
      const title = opt(argv, "--title");
      if (!title || !prompt) throw new Error("add needs --title and --prompt-file (or --prompt).");
      const rule = opt(argv, "--rule-file");
      body = { op: "add", title, prompt, parent: opt(argv, "--parent") ?? env.ENTOMATICAL_TASK ?? null, account: opt(argv, "--account") ?? null, model: opt(argv, "--model") ?? null, effort: opt(argv, "--effort") ?? null,
        ...(opt(argv, "--planner") ? { planner: opt(argv, "--planner") } : {}),
        ...(opt(argv, "--planner-effort") ? { plannerEffort: opt(argv, "--planner-effort") } : {}),
        ...(opt(argv, "--executor") ? { executor: opt(argv, "--executor") } : {}),
        ...(opt(argv, "--executor-effort") ? { executorEffort: opt(argv, "--executor-effort") } : {}),
        completion: rule ? JSON.parse(fs.readFileSync(rule, "utf8")) : null, autoRule: flag(argv, "--autoRule") || flag(argv, "--auto-rule"), after: (opt(argv, "--after") ?? "").split(",").map((s) => s.trim()).filter(Boolean),
        start: opt(argv, "--start") ?? "auto", mayOpen: flag(argv, "--may-open") || flag(argv, "--orchestrator"),
        ...(opt(argv, "--role") ? { role: opt(argv, "--role") } : {}), ...(flag(argv, "--judge") ? { judge: true } : {}), ...(opt(argv, "--watch") ? { watch: opt(argv, "--watch").split(",").map((s) => s.trim()).filter(Boolean) } : {}),
        ...(opt(argv, "--runtime") ? { runtime: opt(argv, "--runtime") } : {}), ...(opt(argv, "--permission") ? { permission: opt(argv, "--permission") } : {}),
        ...(opt(argv, "--profile") ? { profile: opt(argv, "--profile") } : {}),
        ...(opt(argv, "--assignment-file") ? { assignment: JSON.parse(fs.readFileSync(opt(argv, "--assignment-file"), "utf8")) } : {}),
        ...(opt(argv, "--delegate-file") ? { delegate: JSON.parse(fs.readFileSync(opt(argv, "--delegate-file"), "utf8")) } : {}),
        ...(flag(argv, "--clear-deferred-tests") ? { clearDeferredTests: true } : {}) };
      break;
    }
    case "submit": {
      const head = opt(argv, "--head"), summary = readArgText(argv, "--summary-file", "--summary");
      if (!head || !summary) throw new Error("submit needs --head <commit> and --summary-file F (or --summary T).");
      const csv = (k) => (opt(argv, k) ?? "").split(",").map((x) => x.trim()).filter(Boolean);
      const all = (k) => argv.flatMap((a, i) => a === k && argv[i + 1] ? [argv[i + 1]] : []);
      body = { op: "submit", head, summary, ...(opt(argv, "--base") ? { base: opt(argv, "--base") } : {}), ...(csv("--files").length ? { files: csv("--files") } : {}),
        ...(all("--check").length ? { claimedChecks: all("--check") } : {}), ...(csv("--covers").length ? { covers: csv("--covers") } : {}),
        ...(opt(argv, "--limitations") ? { limitations: opt(argv, "--limitations") } : {}), ...(all("--decision").length ? { decisions: all("--decision") } : {}) };
      break;
    }
    case "send": { const text = readArgText(argv.slice(2), "--text-file", "--text"); if (!text) throw new Error("send needs --text-file (or --text)."); body = { op: "send", id, text }; break; }
    case "start": body = { op: "resume", id }; break; // F153: start is resume's other name
    case "cancel-card": body = { op: "cancel", id }; break; // F187: the name the card's menu would give cancel
    case "stop": case "resume": case "done": case "cancel": case "adopt": case "discard": case "integrate": case "readiness": body = { op: verb, id }; break;
    case "screen": {
      const raw = opt(argv, "--lines"), lines = raw !== undefined ? Number(raw) : undefined;
      if (lines !== undefined && (!Number.isInteger(lines) || lines < 1)) throw new Error("--lines must be a positive integer");
      body = { op: "screen", id: resolveId(argv[1], env), ...(lines !== undefined ? { lines } : {}) };
      break;
    }
    case "type": {
      const text = readArgText(argv.slice(2), "--text-file", "--text");
      const keys = argv.flatMap((a, i) => a === "--key" && argv[i + 1] ? [argv[i + 1]] : []);
      body = { op: "type", id: resolveId(argv[1], env), ...(text ? { text } : {}), ...(keys.length ? { keys } : {}), ...(flag(argv, "--enter") ? { enter: true } : {}), ...(flag(argv, "--override") ? { override: true } : {}) };
      break;
    }
    case "switch": { const account = opt(argv, "--account"); if (!account) throw new Error("switch needs --account."); body = { op: "switch", id, account }; break; }
    case "finish": {
      if (!argv[1] || argv[1].startsWith("--")) throw new Error("finish needs `self` (the board reviews and finishes your own card's run) or the id of a card whose work has landed.");
      const testsSkipped = opt(argv, "--tests-skipped");
      body = argv[1] === "self" ? { op: "finish", self: true } : { op: "finish", id: resolveId(argv[1], env), ...(testsSkipped ? { testsSkipped } : {}) };
      break;
    }
    case "ready": body = { op: verb }; break;
    case "receive": body = { op: verb }; break;
    case "council": {
      const action = argv[1], cp = argv[2];
      if (!COUNCIL_ACTIONS.has(action)) throw new Error("council needs convene, reconcile, retry or show.");
      if (action !== "show" && !cp) throw new Error(`council ${action} needs a checkpoint (plan, milestone or final).`);
      if (action === "retry" && !argv[3]) throw new Error("council retry needs the member's key.");
      if (action === "reconcile" && !opt(argv, "--file")) throw new Error("council reconcile needs --file F.json (a list of dispositions).");
      body = { op: "council", action, ...(cp ? { checkpoint: cp } : {}), ...(action === "retry" ? { member: argv[3] } : {}), ...(action === "reconcile" ? { dispositions: JSON.parse(fs.readFileSync(opt(argv, "--file"), "utf8")) } : {}) };
      break;
    }
    case "turn-done": if (argv[1] !== undefined && argv[1] !== "self") throw new Error("turn-done takes no card: it reports your own card's turn."); body = { op: verb }; break;
    case "rebind": body = { op: verb, ...(opt(argv, "--session") ? { session: opt(argv, "--session") } : {}) }; break;
    case "note": { const text = argv.slice(1).filter((a) => !a.startsWith("--")).join(" ").trim(); if (!text) throw new Error("note needs a text."); body = { op: "note", text }; break; }
    case "plan": body = { op: "plan", ...(opt(argv, "--caps-file") ? { caps: JSON.parse(fs.readFileSync(opt(argv, "--caps-file"), "utf8")) } : {}), ...(opt(argv, "--policy-file") ? { policy: JSON.parse(fs.readFileSync(opt(argv, "--policy-file"), "utf8")) } : {}) }; break;
    case "read": {
      const raw = opt(argv, "--turns"), turns = raw !== undefined ? Number(raw) : undefined;
      if (turns !== undefined && (!Number.isInteger(turns) || turns < 1)) throw new Error("--turns must be a positive integer");
      body = { op: "read", id, ...(turns !== undefined ? { turns } : {}) };
      break;
    }
    case "elrond": {
      const question = readArgText(argv.slice(2), "--question-file", "--question");
      if (!question || !question.trim()) throw new Error("elrond needs --question (or --question-file).");
      const draft = readArgText(argv.slice(2), "--draft-file", "--draft");
      body = { op: "elrond", id, question, ...(draft ? { draft } : {}) };
      break;
    }
    case "park": {
      const note = readArgText(argv.slice(2), "--note-file", "--note");
      const parkReason = opt(argv, "--reason");
      const testsSkipped = opt(argv, "--tests-skipped");
      body = { op: "park", id, ...(note ? { note } : {}), ...(parkReason ? { parkReason } : {}), ...(testsSkipped ? { testsSkipped } : {}) };
      break;
    }
    default: {
      // F187: a card's Focus button or menu item. Rename needs the new name; switch-account without --account asks the user to pick.
      const action = Object.prototype.hasOwnProperty.call(UI_VERBS, verb) ? UI_VERBS[verb] : undefined;
      if (!action) throw new Error(`Unknown verb ${verb}.`);
      const title = opt(argv, "--title"), account = opt(argv, "--account");
      if (action === "rename" && (!title || !title.trim())) throw new Error('rename needs --title "<new name>".');
      body = { op: "ui", id, action, ...(action === "rename" ? { title } : {}), ...(action === "switchAccount" && account ? { account } : {}) };
    }
  }
  if (["done", "park", "finish"].includes(verb) && body.id) {
    const evidence = readArgText(argv.slice(2), "--evidence-file", "--evidence");
    if (evidence) body.outcomeEvidence = evidence;
  }
  return submitRequest(repo, body, env, timeoutMs ?? (verb === "elrond" ? 120_000 : undefined), token);
}

async function submitRequest(repo, body, env, timeoutMs, token) {
  if (!token && (body.op === "send" || body.op === "receive") && env.ENTOMATICAL_TASK === undefined) {
    body.by = messagingCardId(repo, env);
    if (body.by) body.inferredEditor = true;
  }
  // The host explicitly rejected a rate-limited request before acting, so it is safe to retry (up to 3 times, 1 to 1.5 s apart with
  // jitter, so parallel callers do not collide again). Never retry a timeout or a launch error, which may already have allocated a card.
  timeoutMs ??= body.op === "add" ? 90_000 : 20_000; // add waits for pre-flight, the rule writer and the launch
  let result = await request(repo, body, env, timeoutMs, undefined, token);
  for (let n = 0; n < 3 && result.error === "Rate: at most one request per second"; n++) {
    await new Promise((resolve) => setTimeout(resolve, 1000 + Math.random() * 500));
    result = await request(repo, body, env, timeoutMs, undefined, token);
  }
  return result;
}

/** Card-scoped MCP over stdio. Both tools use the CLI's owner-validated, journaled request path. */
async function messagingServer(repo, io) {
  const env = io.env, me = messagingCardId(repo, env), launch = env.ENTOMATICAL_MCP_LAUNCH;
  if (!ID.test(me ?? "") || !(launch || sessionOf(env))) throw new Error("Board messaging tools need a bound card session.");
  const tasksFile = path.join(repo, ".entomatical", "tasks.json");
  let cachedTasksMtime = -1, cachedTasksSize = -1, cachedTasks = [];
  const readTasksCached = () => {
    try {
      const st = fs.statSync(tasksFile);
      if (st.mtimeMs !== cachedTasksMtime || st.size !== cachedTasksSize) {
        cachedTasks = JSON.parse(fs.readFileSync(tasksFile, "utf8"));
        cachedTasksMtime = st.mtimeMs;
        cachedTasksSize = st.size;
      }
      return cachedTasks;
    } catch { return []; }
  };
  const session = () => {
    if (!launch) return env.ENTOMATICAL_SESSION || sessionOf(env);
    const task = readTasksCached().find(t => t.id === me);
    if (task?.provider === "codex" && task.codexMessaging?.launch === launch && task.codexMessaging.threadId === task.sessionId
      && !task.cancelled && task.status !== "done" && !task.controller && !task.orchestrator?.session && !task.council && task.profile?.mode !== "strict") return task.sessionId;
  };
  const dir = path.join(repo, ".entomatical", "notices", me);
  const lines = require("node:readline").createInterface({ input: io.input ?? process.stdin, crlfDelay: Infinity });
  const send = msg => {
    try { io.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n"); }
    catch { lines.close(); }
  };
  const onStdoutError = () => lines.close();
  if (!io.input) process.stdout.on("error", onStdoutError);
  const schema = properties => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
  const tools = [
    { name: "board_send", description: "Send a high-priority message to a board card on any provider.", inputSchema: schema({ id: { type: "string", pattern: ID.source }, text: { type: "string", minLength: 1, maxLength: 24000 } }) },
    { name: "board_receive", description: "Read this card's inbox during work. Direct messages come first.", inputSchema: schema({}) },
  ];
  let initialized = false, ready = false, lastKey, logPriority = true;
  let watcher;
  const watchNotices = () => {
    if (watcher) return;
    try {
      watcher = fs.watch(dir, (_e, f) => { if (!f || f === "priority.json") checkPriority(); });
      watcher.on("error", () => { try { watcher?.close(); } catch {} watcher = undefined; });
    } catch { /* dir may not exist yet; fallback interval retries */ }
  };
  const checkPriority = () => {
    if (!ready || !logPriority) return;
    watchNotices();
    let raw;
    try { raw = JSON.parse(fs.readFileSync(path.join(dir, "priority.json"), "utf8")); }
    catch { lastKey = undefined; return; }
    if (!raw || typeof raw.key !== "string" || typeof raw.hint !== "string") { lastKey = undefined; return; }
    if (raw.key === lastKey) return; // already notified: avoid re-reading tasks.json
    const bound = session();
    if (bound && raw.session === bound) {
      lastKey = raw.key;
      send({ method: "notifications/message", params: { level: "warning", logger: "entomatical", data: raw.hint } });
    }
  };
  watchNotices();
  let wake, closed = false;
  const scheduleWake = () => {
    if (closed) return;
    wake = setTimeout(() => { checkPriority(); scheduleWake(); }, watcher ? 15_000 : 5_000);
    wake.unref();
  };
  scheduleWake();
  const MAX_INFLIGHT = 16;
  const inflight = new Set();
  try {
    for await (const line of lines) {
      let msg;
      try { msg = JSON.parse(line); } catch { send({ id: null, error: { code: -32700, message: "Invalid JSON" } }); continue; }
      const id = msg?.id, method = msg?.method, params = msg?.params;
      const error = (code, message) => send({ id: id ?? null, error: { code, message } });
      if (msg?.jsonrpc !== "2.0" || typeof method !== "string") { error(-32600, "Invalid request"); continue; }
      if (id === undefined) { if (method === "notifications/initialized" && initialized) { ready = true; checkPriority(); } continue; }
      if (method === "initialize") {
        initialized = true;
        send({ id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {}, logging: {} }, serverInfo: { name: "entomatical-board", version: "1" } } });
      } else if (method === "ping") send({ id, result: {} });
      else if (!ready) error(-32600, "Initialize the messaging session first");
      else if (method === "tools/list") send({ id, result: { tools } });
      else if (method === "logging/setLevel") {
        const lvl = LOG_LEVELS.get(params?.level);
        if (lvl === undefined) { error(-32602, "Invalid log level"); continue; }
        logPriority = lvl <= 3;
        send({ id, result: {} });
        if (logPriority) checkPriority();
      } else if (method === "tools/call") {
        const args = params?.arguments ?? {};
        if (typeof args !== "object" || Array.isArray(args)) { error(-32602, "Invalid tool arguments"); continue; }
        const keys = Object.keys(args);
        const sending = params?.name === "board_send";
        if (sending ? keys.length !== 2 || typeof args.id !== "string" || !ID.test(args.id) || typeof args.text !== "string" || !args.text.trim() || args.text.length > 24000
          : params?.name !== "board_receive" || keys.length) { error(-32602, "Unknown tool or invalid arguments"); continue; }
        if (inflight.size >= MAX_INFLIGHT) {
          send({ id, result: { isError: true, content: [{ type: "text", text: "Too many concurrent board requests in flight." }] } });
          continue;
        }
        const run = (async () => {
          try {
            const body = sending ? { op: "send", id: args.id, text: args.text } : { op: "receive" };
            const bound = session();
            if (!bound) throw new Error("This messaging server is no longer bound to the card's session.");
            const caller = env.ENTOMATICAL_TASK ? { ...env, CLAUDE_CODE_SESSION_ID: undefined, CODEX_THREAD_ID: undefined, ENTOMATICAL_SESSION: bound } : env;
            const reply = await submitRequest(repo, body, caller, io.timeoutMs);
            send({ id, result: { isError: !!(reply.error || reply.noAnswer || reply.uncertain), content: [{ type: "text", text: reply.noAnswer ? `no answer yet: ${reply.error}` : reply.uncertain ? `uncertain: ${reply.error ?? "whether the request took effect is uncertain"}` : reply.error ?? (sending ? reply.note : JSON.stringify(reply.messages ?? [])) }] } });
          } catch (e) { send({ id, result: { isError: true, content: [{ type: "text", text: e.message }] } }); }
        })();
        inflight.add(run);
        void run.finally(() => inflight.delete(run));
      } else error(-32601, "Unknown method");
    }
  } finally {
    closed = true;
    clearTimeout(wake);
    try { watcher?.close(); } catch { /* closing */ }
    lines.close();
    await Promise.allSettled([...inflight]);
    if (!io.input) process.stdout.off("error", onStdoutError);
  }
  return 0;
}

// ---- Phase 3: governed runs (src/orchestrator.ts governedRootOf, allowanceOf; the host writes .entomatical/governed/<root>.json) ----
/** The governed root of a card in tasks.json, as the host finds it: its own config, its marker, or up its opener and parent chain. */
function governedRoot(tasks, id) {
  const seen = new Set();
  for (let t = tasks.find((x) => x.id === id), i = 0; t && i < 25 && !seen.has(t.id); i++) {
    seen.add(t.id);
    if (t.governed) return t;
    if (t.governedBy) return tasks.find((x) => x.id === t.governedBy && x.governed);
    const up = t.openedBy ?? t.parentId;
    t = up ? tasks.find((x) => x.id === up) : undefined;
  }
  return undefined;
}
/** The caller's compact profile catalog: only what this card may delegate (the root's or its own narrowed allowance), with a summary each. */
function profileCatalog(repo, env) {
  const tasks = readTasks(repo), me = tasks.find((t) => t.id === env.ENTOMATICAL_TASK), root = me && governedRoot(tasks, me.id);
  if (!root) return {};
  const allowance = me.governed ? me.governed.delegation : me.delegation;
  const summary = (ref) => { const s = root.governed.profiles[ref]; return !s ? { ref, missing: true } : s.mode === "provider-defaults" ? { ref, name: "Provider defaults", providers: "all", items: "inherited" }
    : { ref, name: s.snapshot.name, description: s.snapshot.description, providers: Object.keys(s.snapshot.variants), items: Object.fromEntries(Object.entries(s.snapshot.variants).map(([p, v]) => [p, v.items.length])) }; };
  return { governed: { root: root.id, limits: root.governed.limits, ...(allowance ? { delegate: allowance.allowed.map(summary), defaultChild: allowance.defaultChild ?? null, depth: allowance.depth } : { delegate: [], note: "a worker opens no cards" }) } };
}
/** One pinned profile's full manifest, only when the caller may delegate it. */
function profileManifest(repo, env, ref) {
  const tasks = readTasks(repo), me = tasks.find((t) => t.id === env.ENTOMATICAL_TASK), root = me && governedRoot(tasks, me.id);
  if (!root) throw new Error("capabilities --profile: this card is not in a governed run.");
  const allowance = me.governed ? me.governed.delegation : me.delegation;
  const hit = allowance && allowance.allowed.find((a) => a === ref || a.split("@")[0] === ref);
  if (!hit) throw new Error(`capabilities --profile: ${ref} is not one you may delegate.`);
  return { ref: hit, profile: root.governed.profiles[hit] };
}
/** The governed run's brief and overview (host snapshot) and the material events after `--since`; a compacted cursor reads expired. */
function overview(repo, argv, io) {
  const tasks = readTasks(repo), arg = argv[1] && !argv[1].startsWith("--") ? argv[1] : "self";
  const id = arg === "self" ? io.env.ENTOMATICAL_TASK : arg;
  const root = id && governedRoot(tasks, id);
  if (!root) throw new Error(`overview: ${id || "this session"} is not in a governed run.`);
  let snap; try { snap = JSON.parse(fs.readFileSync(path.join(repo, ".entomatical", "governed", `${root.id}.json`), "utf8")); } catch { throw new Error("overview: no snapshot yet; open the owning window."); }
  const sinceArg = opt(argv, "--since");
  if (sinceArg === undefined) { io.write(JSON.stringify({ ...snap, cursor: snap.overview.seq }, null, 2) + "\n"); return 0; }
  const since = Number(sinceArg);
  if (!Number.isInteger(since) || since < 0) throw new Error("--since must be a whole number (the cursor of your last overview)");
  let events = []; try { events = fs.readFileSync(path.join(repo, ".entomatical", "governed", `${root.id}.events.jsonl`), "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); } catch { /* none yet */ }
  const first = events.length ? events[0].seq : snap.overview.seq + 1;
  if (since < first - 1) { io.write(JSON.stringify({ expired: true, note: "events before your cursor were compacted; rebuild from this snapshot", ...snap, cursor: snap.overview.seq }, null, 2) + "\n"); return 0; }
  const delta = events.filter((e) => e.seq > since);
  io.write(JSON.stringify({ cursor: delta.length ? delta.at(-1).seq : since, events: delta, ...(delta.length ? { overview: snap.overview } : {}) }, null, 2) + "\n");
  return 0;
}

/** F84: every installed Entomatical window polls this file and reloads when the request is newer than its own start (src/reload-request.ts). */
function reloadWindows(io) {
  const file = path.join(io.home ?? require("os").homedir(), ".entomatical", "reload-request.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ at: Date.now(), by: io.env.ENTOMATICAL_TASK || "terminal" }) + "\n");
  io.write("Asked every Entomatical window to reload (each one does within about 2 s). Sessions in those windows end; resume them afterwards.\n");
  return 0;
}

// ---- F181: the Done-card index (<board folder>/index/cards.jsonl) and `search` (8 December 2026) ----
// One JSON line for each card that reached Done: what it was asked, the files it changed, the ids it names (F89, FR-06), a commit of
// its own line and how its session ended. No model writes any of it. The board appends a line when a card is Done (src/board.ts
// indexDone) and requires this file to do it, so the placed CLI (one file, no node_modules) and the board rank cards the same way.
// A card that is Done twice has two lines; the later one is the card's.
const INDEX_CAPS = { title: 200, prompt: 4000, last: 1500, files: 80, ids: 40 };
const indexFile = (dir) => path.join(dir, "index", "cards.jsonl");
const STOP_WORDS = new Set(("a about after again all also am an and any are as at be because been before being both but by can could did do does done each "
  + "few for from get had has have he her here him his how i if in into is it its just kind let like make maybe me more most much my need no not now of "
  + "off ok okay on once only or other our out over own please same she should so some still such than that the their them then there these they thing "
  + "things this those to too uh um under until up us use very want was we were what when where which while who why will with would yeah yes you your").split(" "));
/** A light stem, the same on both sides of a match: fixes and fixed meet fix, resuming and resumed meet resume. */
function stem(w) {
  if (/^\d+$/.test(w)) return w;
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 4 && /(?:[sxz]|ch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  return w.length > 4 && w.endsWith("e") ? w.slice(0, -1) : w;
}
/** Each word of a text as [the stem it is matched by, the word as written in lower case], filler left out. cardTerminal.ts gives cardterminal, card, terminal and ts. */
function wordPairs(text) {
  const out = [];
  for (const raw of String(text || "").match(/[A-Za-z0-9]+/g) || []) {
    const parts = raw.split(/(?<=[a-z0-9])(?=[A-Z])/);
    for (const p of parts.length > 1 ? [raw, ...parts] : parts) {
      const w = p.toLowerCase();
      if (w.length > 1 && !STOP_WORDS.has(w)) out.push([stem(w), w]);
    }
  }
  return out;
}
/** The words a text is matched by: lower case, stemmed, no filler. */
const indexWords = (text) => wordPairs(text).map((p) => p[0]);
/** Ids a text names the way a backlog or a register does: F89, FR-06, BUG-01, UI-019. */
const refsIn = (text) => [...new Set(String(text || "").match(/\b[A-Z]{1,5}-?\d{1,4}\b/g) || [])];
const clipText = (s, n) => { s = typeof s === "string" ? s : ""; return s.length > n ? `${s.slice(0, n)}…` : s; };

const EDIT_EVENT_RE = /"tool_name":\s*"(?:Edit|Write|MultiEdit|NotebookEdit|apply_patch|edit_file|write_file)"/;
/**
 * What a card's own event file says: when its session began (ms), the files its edits named (repo-relative) and its last answer.
 * Only the lines that can hold one of these are parsed: an event file runs to megabytes.
 */
function eventFacts(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch { return {}; }
  const parse = (l) => { try { return JSON.parse(l); } catch { return undefined; } };
  const lines = text.split("\n"), files = new Set();
  let start, last;
  for (const l of lines) {
    if (start === undefined && l) { const t = parse(l)?.t; if (typeof t === "number") start = t; }
    if (!EDIT_EVENT_RE.test(l)) continue;
    const e = parse(l), m = typeof e?.desc === "string" ? /^[A-Za-z0-9_.-]+\s+(.+)$/.exec(e.desc.trim()) : null;
    if (!m || m[1].endsWith("…")) continue; // a description cut short names no whole path
    let p = m[1].trim().replace(/\\/g, "/");
    const cwd = typeof e.cwd === "string" ? e.cwd.replace(/\\/g, "/").replace(/\/+$/, "") : "";
    if (cwd && p.toLowerCase().startsWith(`${cwd.toLowerCase()}/`)) p = p.slice(cwd.length + 1);
    // Not a path in the repository: absolute or outside it, a patch header ("*** Begin Patch"), a shell line, or the board's own folders.
    if (!p || p.length > 260 || /^(?:[A-Za-z]:|\/|~|-|\.\.\/)/.test(p) || /[*<>|"]/.test(p) || p.includes(" && ") || /^\.(?:entomatical|scratch)\//.test(p)) continue;
    files.add(p);
  }
  for (let i = lines.length - 1; i >= 0 && last === undefined; i--) {
    if (!lines[i].includes('"Stop"') || !lines[i].includes("last_assistant_message")) continue;
    const e = parse(lines[i]);
    if (e?.hook_event_name === "Stop" && typeof e.last_assistant_message === "string" && e.last_assistant_message.trim()) last = e.last_assistant_message.trim();
  }
  return { ...(start !== undefined ? { start } : {}), files: [...files], ...(last ? { last } : {}) };
}

/** A card's index line. facts: files, commit, last, doneAt, src ("backfill" when rebuilt from old cards, where files and commit are a best reading). */
function cardRow(task, facts = {}) {
  const last = typeof facts.last === "string" ? facts.last.trim() : "";
  return {
    id: task.id, title: clipText(task.title, INDEX_CAPS.title), prompt: clipText(task.prompt, INDEX_CAPS.prompt),
    outcome: task.discarded ? "discarded" : task.merged ? "merged" : "done",
    doneAt: facts.doneAt || task.statusAt || task.updatedAt || new Date().toISOString(),
    ...(task.provider ? { provider: task.provider } : {}),
    ...(facts.commit ? { commit: facts.commit } : {}),
    files: [...new Set(facts.files || [])].slice(0, INDEX_CAPS.files),
    ids: refsIn(`${task.title}\n${task.prompt}\n${last}`).slice(0, INDEX_CAPS.ids),
    ...(last ? { last: clipText(last, INDEX_CAPS.last) } : {}),
    ...(facts.src ? { src: facts.src } : {}),
  };
}
/** Every card's latest line, oldest first. A missing index or a damaged line reads as no line. */
function readIndex(dir) {
  let text;
  try { text = fs.readFileSync(indexFile(dir), "utf8"); } catch { return []; }
  const rows = new Map();
  for (const l of text.split("\n")) {
    if (!l) continue;
    try { const r = JSON.parse(l); if (r && typeof r.id === "string") { rows.delete(r.id); rows.set(r.id, r); } } catch { /* a line cut off by a crash */ }
  }
  return [...rows.values()];
}
/**
 * The board's call when a card is Done. rec: the commit and files git.ts read from the card's branch before deleting it (exact), the
 * card's events file, and its last answer when the events hold none. Without a branch record the files are the ones its edits named.
 */
function indexCard(dir, task, rec = {}) {
  const facts = eventFacts(rec.events || path.join(dir, "events", `${task.id}.jsonl`));
  const row = cardRow(task, { commit: rec.commit, files: rec.files?.length ? rec.files : facts.files, last: facts.last || rec.last, doneAt: new Date().toISOString() });
  fs.mkdirSync(path.dirname(indexFile(dir)), { recursive: true });
  fs.appendFileSync(indexFile(dir), `${JSON.stringify(row)}\n`);
  return row;
}

/**
 * Done cards related to a query, best first. Words are ranked as BM25 does (a word few cards hold counts for more; the title counts
 * three times and file paths twice), and an id both name (F89), the card's own id in the query ("plan card d45d47") or a file both
 * changed (opts.files) counts for more than any word.
 * A card is kept only for such an id or file, or two matched words that say enough between them and a word score of at least
 * opts.near (half) of the best one: plain words alone match a tenth of a board (36 of 322 cards for "terminal resume focus" on
 * 8 December 2026). opts.floor also leaves out a word match worth less than that many of the board's rarest words.
 *
 * Measured on 8 December 2026 against this repository's Done cards (217 that changed files and have a related card): each was asked
 * for by its own first sentences, itself left out, and a pick counted as right when the two changed the same uncommon file, name
 * the same uncommon id or name each other. As first written, 47.1% of the picks were right (a random card: 6.6%) and the first
 * pick 54.8%; asked for by a card's title and whole prompt, as Review does, 43.4% and 48.4%. Three changes took that to 51.8% and
 * 58.5%, and to 51.8% and 60.8%: a card's file paths no longer count towards its length (a card that changed many files was held
 * back for it), a card the query names by its id is a match and comes first, and two words that stand together in both count
 * again by how rare the pair is. No gain, so not done: a fuller stemmer, the subjects of a card's commits as text, newer cards
 * first, other weights for the title, files and last answer, a cap on a long query's words, more filler words, and a second hop
 * over the files the best matches changed. The picks a floor of 2 removes were right 15 to 22% of the time, those it keeps 51 to 56%.
 */
function searchCards(rows, query, opts = {}) {
  // opts.lengthWeight: how much a long text is held back (BM25's b). Cards differ in length by what was said; a register's sections by how much was recorded.
  const n = opts.n ?? 5, near = opts.near ?? 0.5, K1 = 1.2, B = opts.lengthWeight ?? 0.75, REF_WEIGHT = 4, FILE_WEIGHT = 2, TITLE_WEIGHT = 1;
  const written = new Map(); // a matched word is reported as the query wrote it, not as its stem
  const asked = wordPairs(query);
  for (const [s, w] of asked) if (!written.has(s)) written.set(s, w);
  const after = new Map(); // each word of the query, with the words the query writes right after it
  for (let i = 1; i < asked.length; i++) { const a = asked[i - 1][0], s = asked[i][0]; if (a !== s) after.set(a, (after.get(a) || new Set()).add(s)); }
  const docs = rows.filter((r) => r && typeof r.id === "string" && r.id !== opts.exclude).map((row) => {
    const tf = new Map(), pairs = new Set(); let len = 0;
    // lengthy: the text counts towards the card's length (file paths do not). subject: the card's own words, title and prompt,
    // where two words the query writes side by side are looked for (the last answer reports on the work; it is not the subject).
    const add = (text, weight, lengthy, subject) => {
      const ws = indexWords(text);
      ws.forEach((w, i) => { tf.set(w, (tf.get(w) || 0) + weight); if (lengthy) len += weight; if (subject && i && after.get(ws[i - 1])?.has(w)) pairs.add(`${ws[i - 1]} ${w}`); });
      return ws;
    };
    const title = add(row.title, 3, true, true);
    add((row.files || []).join(" "), 2, false, false); add(row.prompt, 1, true, true); add(row.last, 1, true, false);
    return { row, tf, len, pairs, title: new Set(title), refs: new Set(row.ids || []), files: new Set(row.files || []) };
  });
  const N = docs.length;
  if (!N) return [];
  const avg = docs.reduce((s, d) => s + d.len, 0) / N || 1;
  const count = (has) => docs.reduce((c, d) => c + (has(d) ? 1 : 0), 0);
  const idf = (df) => Math.log(1 + (N - df + 0.5) / (df + 0.5));
  const together = new Map(); // each pair of words the query writes side by side, with how rare that pair is among the cards
  for (const [a, next] of after) for (const s of next) { const k = `${a} ${s}`; together.set(k, idf(count((d) => d.pairs.has(k)))); }
  const words = [...written.keys()].map((w) => { const df = count((d) => d.tf.has(w)); return { w, df, idf: idf(df) }; }).filter((x) => x.df);
  const refs = refsIn(query).map((r) => ({ r, idf: idf(count((d) => d.refs.has(r))) }));
  const named = new Set(String(query || "").toLowerCase().match(/\b[0-9a-f]{6}\b/g) || []); // a card's id, as the board writes it
  const files = [...new Set(opts.files || [])].map((f) => ({ f, idf: idf(count((d) => d.files.has(f))) }));
  const hits = [];
  for (const d of docs) {
    let score = 0, said = 0;
    const matched = [], sharedRefs = [], sharedFiles = [];
    for (const x of words) {
      const tf = d.tf.get(x.w);
      if (!tf) continue;
      // BM25 levels off as a word repeats, so the title's three counts alone add little: a word of the title also counts once outright.
      score += x.idf * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * d.len / avg)) + (d.title.has(x.w) ? TITLE_WEIGHT * x.idf : 0);
      matched.push(written.get(x.w)); said += x.idf;
    }
    // "card terminal" together says more than card here and terminal there. A pair every plan step repeats ("plan card") is common, and counts for little.
    for (const [k, rare] of together) if (d.pairs.has(k)) score += rare;
    const wordScore = score;
    for (const x of refs) if (d.refs.has(x.r)) { score += REF_WEIGHT * x.idf; sharedRefs.push(x.r); }
    const byName = named.has(d.row.id);
    if (byName) { score += REF_WEIGHT * idf(1); sharedRefs.push(d.row.id); }
    for (const x of files) if (d.files.has(x.f)) { score += FILE_WEIGHT * x.idf; sharedFiles.push(x.f); }
    if (score > 0) hits.push({ row: d.row, score, wordScore, said, byName, words: matched, ids: sharedRefs, files: sharedFiles });
  }
  // What the matched words must say between them: as much as one word a single card holds, and on a large board no more than two
  // words that a third of the cards hold. "card" and "board" together say far less. A query of two words or more needs two of them.
  const best = hits.reduce((m, h) => Math.max(m, h.wordScore), 0), need = Math.min(2, written.size), enough = Math.min(2, idf(1)), floor = (opts.floor || 0) * idf(1);
  return hits
    .filter((h) => h.ids.length || h.files.length || (h.said >= enough && h.words.length >= need && h.wordScore >= near * best && h.wordScore >= floor))
    // A card the query names is no guess: it comes before every card found by words (on long queries, the first pick was right 59% of the time so, 52% by score).
    .sort((a, b) => b.byName - a.byName || b.score - a.score || String(b.row.doneAt).localeCompare(String(a.row.doneAt)))
    .slice(0, n)
    .map(({ wordScore, said, byName, ...h }) => ({ ...h, score: Math.round(h.score * 100) / 100 }));
}

/**
 * Writes the index again from every Done card on the board: its title and prompt, the files its edits named in its events, and its
 * last answer. A card whose events name no file (Codex, Grok, Antigravity) gets the files of its own commits from git where the
 * history still shows them: the newest "Merge … into task/<id>" is a commit of that card's line, and the first parents of its card
 * side that its target side does not hold, merges left out, are the card's own commits up to that merge (a card that never merged
 * its target leaves no such commit). A line the board wrote at Done is exact and is kept as it is.
 * opts.pause: awaited after each card, so the extension host is not held (the board's first start in a workspace).
 */
async function rebuildIndex(repo, dir, opts = {}) {
  const { execFile } = require("child_process");
  const git = (args) => new Promise((resolve) => execFile("git", ["-C", repo, ...args], { maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (e, out) => resolve(e ? "" : String(out))));
  const done = (opts.tasks || readTasks(repo)).filter((t) => t && typeof t.id === "string" && t.status === "done" && !(t.adopted && t.ended));
  const counts = { cards: 0, fromEvents: 0, fromGit: 0, noFiles: 0, kept: 0 };
  const rows = new Map();
  for (const r of readIndex(dir)) if (r.src !== "backfill") { rows.set(r.id, r); counts.kept++; }
  const needScan = done.filter((t) => !rows.has(t.id));
  const merges = new Map();
  if (needScan.length) for (const line of (await git(["log", "--merges", "--format=%H%x09%s", "HEAD"])).split("\n")) {
    const m = /^([0-9a-f]{40})\t.*\binto task\/([A-Za-z0-9_-]+)\s*$/.exec(line.trim());
    if (m && !merges.has(m[2])) merges.set(m[2], m[1]);
  }
  for (const task of needScan) {
    const facts = eventFacts(path.join(dir, "events", `${task.id}.jsonl`)), commit = merges.get(task.id);
    let files = facts.files || [];
    if (files.length) counts.fromEvents++;
    else if (commit) {
      files = [...new Set((await git(["-c", "core.quotePath=false", "log", "--first-parent", "--no-merges", "--no-renames", "--format=", "--name-only", `${commit}^1`, `^${commit}^2`])).split(/\r?\n/).filter(Boolean))];
      if (files.length) counts.fromGit++;
    }
    if (!files.length) counts.noFiles++;
    rows.set(task.id, cardRow(task, { commit, files, last: facts.last, doneAt: task.statusAt || task.updatedAt, src: "backfill" }));
    if (opts.pause) await opts.pause();
  }
  const out = [...rows.values()].sort((a, b) => String(a.doneAt).localeCompare(String(b.doneAt)));
  counts.cards = out.length;
  fs.mkdirSync(path.dirname(indexFile(dir)), { recursive: true });
  const tmp = `${indexFile(dir)}.${process.pid}.${getCrypto().randomBytes(4).toString("hex")}.tmp`;
  let renamed = false;
  try {
    fs.writeFileSync(tmp, out.map((r) => `${JSON.stringify(r)}\n`).join(""));
    for (let attempt = 1; ; attempt++) {
      try { fs.renameSync(tmp, indexFile(dir)); renamed = true; break; } catch (e) {
        if (attempt >= 5 || (e.code !== "EPERM" && e.code !== "EBUSY" && e.code !== "EACCES")) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * attempt);
      }
    }
  } finally {
    if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
  }
  return counts;
}
const rebuiltText = (c) => `Indexed ${c.cards} Done cards: ${c.fromEvents} with files from their events, ${c.fromGit} with files from git, ${c.noFiles} with no files found${c.kept ? `, ${c.kept} lines written at Done kept as they were` : ""}.`;
/** One search hit as the lines a session reads. */
function hitText(h, i) {
  const r = h.row, more = r.files.length > 6 ? ` (+${r.files.length - 6} more)` : "";
  const why = [...h.ids, ...h.files.map((f) => `shares ${f}`), ...h.words].slice(0, 8).join(", ");
  return [`${i + 1}. "${r.title}" (card ${r.id}, ${r.outcome} ${String(r.doneAt).slice(0, 10)})${why ? `  matched: ${why}` : ""}`,
    ...(r.files.length ? [`   changed: ${r.files.slice(0, 6).join(", ")}${more}`] : []),
    ...(r.commit ? [`   commit: ${r.commit.slice(0, 10)}  (its own commits: git log --first-parent --no-merges -15 ${r.commit.slice(0, 10)})`] : []),
    ...(r.last ? [`   ended: ${clipText(r.last.replace(/\s+/g, " "), 240)}`] : [])].join("\n");
}

async function main(argv, io = { cwd: process.cwd(), env: process.env, write: (s) => process.stdout.write(s), written: (s) => new Promise((done, fail) => process.stdout.write(s, (e) => (e ? fail(e) : done()))) }) {
  const verb = argv[0];
  if (verb === "reload-windows") return reloadWindows(io);
  if (!verb || flag(argv, "--help") || !(READ_VERBS.has(verb) || WRITE_VERBS.has(verb) || OPERATOR_VERB_SET.has(verb))) {
    io.write(fs.readFileSync(__filename, "utf8").split("\n").filter((l) => l.startsWith("//   ")).map((l) => l.slice(5)).join("\n") + "\n");
    return !verb || flag(argv, "--help") ? 0 : 1;
  }
  const repo = findRepo(io.cwd, io.env);
  if (!repo) throw new Error("No Entomatical here: set ENTOMATICAL_REPO or run inside a repo with .entomatical/tasks.json.");
  const now = Date.now();
  switch (verb) {
    case "mcp": return messagingServer(repo, io);
    case "overview": return overview(repo, argv, io);
    case "models": case "accounts": case "capabilities": {
      const c = capabilities(repo), rows = c[verb];
      if (verb === "capabilities" && opt(argv, "--profile")) { io.write(JSON.stringify(profileManifest(repo, io.env, opt(argv, "--profile")), null, 2) + "\n"); return 0; }
      if (verb === "capabilities") { io.write(JSON.stringify({ ...c, cliProtocolVersion: PROTOCOL_VERSION, ...profileCatalog(repo, io.env) }, null, 2) + "\n"); return 0; }
      if (flag(argv, "--json")) io.write(JSON.stringify({ ...c, cliProtocolVersion: PROTOCOL_VERSION }, null, 2) + "\n");
      else io.write((rows || []).map((r) => {
        const q = r.weeklyQuota;
        const quota = verb !== "accounts" || !q ? "" : Date.parse(q.resetsAt) <= now
          ? "  weekly reset passed, refresh Accounts" : `  weekly ${q.percentUsed}% used (read ${q.readAt}${q.resetsAt ? `, resets ${q.resetsAt}` : ""})`;
        return `${r.runtime}  ${r.id || r.name}${r.newest ? ` → ${r.newest}` : ""}${r.hidden ? "  (hidden)" : ""}${r.aliases?.length ? `  aliases: ${r.aliases.join(", ")}` : ""}${r.lastSeen ? `  ${r.account}, last seen ${r.lastSeen}` : ""}${quota}`;
      }).join("\n") + "\n");
      return 0;
    }
    case "list": {
      const tasks = readTasks(repo);
      const keep = filterFor(argv, io.env, tasks), live = flag(argv, "--live") ? new Set(freshCapabilities(repo).live) : null;
      const lines = listLines(repo, (r) => keep(r) && (!live || live.has(r.id)), flag(argv, "--all"), tasks); io.write(lines.length ? lines.join("\n") + "\n" : "No cards.\n"); return 0;
    }
    case "show": {
      const n = Number(opt(argv, "--last") ?? 5); if (!Number.isInteger(n) || n < 1 || n > 1000) throw new Error("--last must be between 1 and 1000");
      io.write(showText(repo, resolveId(argv[1], io.env), now, n) + "\n"); return 0;
    }
    case "events": {
      const id = resolveId(argv[1], io.env), rawFrom = opt(argv, "--from");
      const from = rawFrom !== undefined ? Number(rawFrom) : 0;
      if (!Number.isInteger(from) || from < 0) throw new Error("--from must be a non-negative integer");
      let text = ""; try { text = fs.readFileSync(eventsFile(repo, id), "utf8"); } catch { /* none */ }
      // F95: the card's transfer records follow its hook events (their own file; status.jsonl is rewritten by a new owner window).
      let moves = ""; try { moves = fs.readFileSync(path.join(repo, ".entomatical", "transfers.jsonl"), "utf8"); } catch { /* none */ }
      const transfers = moves ? moves.split("\n").filter((l) => { if (!l.includes(id)) return false; try { return JSON.parse(l).id === id; } catch { return false; } }) : [];
      const lines = [...text.split("\n").filter(Boolean), ...transfers].slice(from);
      io.write(lines.length ? lines.join("\n") + "\n" : "No events.\n"); return 0;
    }
    case "wait": {
      const me = io.env.ENTOMATICAL_TASK;
      const tasks = flag(argv, "--mine") ? readTasks(repo) : [];
      const rawTimeout = opt(argv, "--timeout");
      const sec = rawTimeout !== undefined ? Number(rawTimeout) : 600;
      if (!Number.isFinite(sec) || sec < 0) throw new Error("--timeout must be a non-negative number");
      return waitFor(repo, filterFor(argv, io.env, tasks), sec * 1000, true, io.write, undefined,
        ID.test(me || "") ? path.join(repo, ".entomatical", "wait", `${me}.json`) : undefined,
        ID.test(me || "") ? () => priorityMail(path.join(repo, ".entomatical", "notices", me), sessionOf(io.env)) : undefined);
    }
    case "index": case "search": {
      const dir = path.join(repo, ".entomatical");
      if (verb === "index" || !fs.existsSync(indexFile(dir))) {
        if (verb === "index" && !flag(argv, "--rebuild") && fs.existsSync(indexFile(dir))) { io.write(`The index is there: ${readIndex(dir).length} cards in ${indexFile(dir)}. --rebuild writes it again.\n`); return 0; }
        const text = rebuiltText(await rebuildIndex(repo, dir));
        if (verb === "index") { io.write(`${text}\n`); return 0; }
        process.stderr.write(`No card index yet, so it was written first. ${text}\n`);
      }
      const VALUE_FLAGS = new Set(["--n", "--files"]);
      const query = argv.slice(1).filter((a, i, all) => !a.startsWith("--") && !VALUE_FLAGS.has(all[i - 1])).join(" ").trim();
      const n = Number(opt(argv, "--n") ?? 5);
      if (!query && !opt(argv, "--files")) throw new Error('search needs words: search "card terminal loses focus"');
      if (!Number.isInteger(n) || n < 1 || n > 50) throw new Error("--n must be between 1 and 50");
      const hits = searchCards(readIndex(dir), query, { n, files: (opt(argv, "--files") || "").split(",").map((f) => f.trim().replace(/\\/g, "/")).filter(Boolean) });
      if (flag(argv, "--json")) io.write(`${JSON.stringify(hits, null, 2)}\n`);
      else io.write(hits.length ? `${hits.map(hitText).join("\n")}\n` : `No related Done cards for: ${query}\n`);
      return 0;
    }
    case "watch": return waitFor(repo, filterFor(argv, io.env, flag(argv, "--mine") ? readTasks(repo) : []), Infinity, false, io.write);
    case "listen":
      // `written` resolves once the text has left this process and rejects when it could not: a closed pipe is then that failed write,
      // which puts the notice back, and not an uncaught error on the stream.
      if (io.written) process.stdout.on("error", () => {});
      return listen(repo, io.env, io.written ?? io.write);
    default: {
      const result = await writeVerb(argv, repo, io.env, io.timeoutMs, io.home);
      if (verb === "add" && flag(argv, "--json")) { io.write(JSON.stringify(result) + "\n"); return result.noAnswer || result.uncertain ? 2 : result.error || result.launchError ? 1 : 0; }
      // No answer or uncertain outcome is not a refusal (finding 6 of the audit of 4 December 2026): exit 2, never fall through to refused (exit 1).
      if (result.noAnswer) { io.write(`no answer yet: ${result.error}\n`); return 2; }
      if (result.uncertain) { io.write(`uncertain: ${result.error ?? "whether the request took effect is uncertain"}\n`); return 2; }
      if (result.error) { io.write(`refused: ${result.error}\n`); return 1; }
      if (verb === "screen") { io.write(`${result.text ?? ""}\n-- ${result.live ? "live" : "ended"}, ${result.cols}x${result.rows}; the user last typed here: ${result.userInputAt ?? "never"}\n`); return 0; }
      if (verb === "receive") { io.write(JSON.stringify(result.messages || [], null, 2) + "\n"); return 0; }
      if (verb === "readiness") { io.write(JSON.stringify(result.readiness, null, 2) + "\n"); return 0; }
      if (verb === "council") { io.write(JSON.stringify(result.council ?? result, null, 2) + "\n"); return 0; }
      if (verb === "read") { io.write((result.text ?? JSON.stringify(result.packet ?? result, null, 2)) + "\n"); return 0; }
      if (verb === "elrond") {
        const council = result.elrond;
        if (!council) { io.write(JSON.stringify(result, null, 2) + "\n"); return 0; }
        // Seats vote on a verdict. Their individual proposed worker instructions belong in the board report.
        const split = {};
        for (const vote of council.votes || []) split[vote.verdict] = (split[vote.verdict] || 0) + 1;
        io.write(JSON.stringify({ decision: council.decision, summary: council.summary, votes: split,
          failedSeats: council.failedSeats, evidence: "See the Council decision details in Metalord's Report." }, null, 2) + "\n");
        return 0;
      }
      io.write(`${result.id ? result.id : "ok"}${result.note ? `  ${result.note}` : ""}\n`); return result.launchError ? 1 : 0;
    }
  }
}

module.exports = { findRepo, readStatus, latest, listLines, showText, waitFor, listen, request, main,
  indexFile, indexWords, refsIn, eventFacts, cardRow, readIndex, indexCard, searchCards, rebuildIndex };
if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { process.stderr.write(`${e.message}\n`); process.exitCode = 1; });
