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
//   node ~/.entomatical/board.js features [<file>] [--json]   the features still to build, from docs/FEATURE-FILE.md of the checkout you are in, and what is wrong with the
//                               file's format by line (exit 1). The format: ~/.entomatical/FEATURE-FILE-GUIDE.md. The commit that builds a feature deletes its section
//   node ~/.entomatical/board.js add --title T --prompt-file F [--parent <id>] [--account A] [--model M] [--effort E]
//                               [--planner P --planner-effort E --executor X --executor-effort E]
//                               [--runtime claude|codex|grok|antigravity] [--permission bypass] [--rule-file F.json | --autoRule] [--after a,b] [--start auto|manual] [--json] [--may-open|--orchestrator] [--role judge|scribe|research] [--judge] [--watch id,id]
//                               Any card may add, on any runtime; a child's permission is never wider than its parent's, and the run's caps hold (entomatical.orchestrator.caps).
//                               governed run: [--profile REF] --assignment-file F.json {key, outcome, owns?, acceptance?, evidence?, returns?} [--delegate-file F.json {allowed?, defaultChild?, depth?}]
//   node ~/.entomatical/board.js new-task [--title T] --prompt-file F [--handoff F] [--attach a,b] [--plan-first] [--runtime claude|codex|grok|antigravity] [--account A] [--model M] [--effort E] [--permission P]
//                               the Add task form: a separate card that stands on its own (no title: the board names it; --handoff: Load handoff; --attach: Attach);
//                               permission no wider than the caller's; one card's new-task chain has at most caps.open unfinished
//   node ~/.entomatical/board.js run-plan <plan.json> [--setup F.json] [--preview]   Run a plan…, prepared as its setup screen is:
//                               1. read the plan file: its step ids, and the vars (v1) or inputs (v2) it declares; `accounts` and `models` list what may be named
//                               2. F.json, every field optional (left out keeps the file's value; null or "" removes an override): defaults {account, model, effort,
//                                  permission}; steps {"<step id>": {same four}}; vars {"<name>": "text"} or inputs {"<name>": "text" | ["item"]}; order [every step id
//                                  once]; dependencies {"<step id>": ["<step or card id>"]} (replaces its after); reviewer {account, model, effort}; judge "<model>";
//                                  scribe {model, documents, after}
//                               3. --preview: nothing runs; fix every error it prints and read what Run would make. 4. the same command without --preview runs it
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
//   node ~/.entomatical/board.js chat read [--n 20] [--since ID|ISO] [--for <id|self>] [--json]
//   node ~/.entomatical/board.js chat post [--to <parent-id[,id...]>] [--priority] --text-file F | --text T
//   node ~/.entomatical/board.js mcp                           stdio MCP tools board_send, board_receive, chat_post and chat_read for this card
//   node ~/.entomatical/board.js stop|start|resume|done|cancel|cancel-card|adopt <id>
//                               stop, start (= resume; starts a card that never ran), cancel (= cancel-card) and send work on ANY card on the board when you are told to;
//                               done and adopt only on cards you hold. A card you do not hold: its holder is told. Another card's subtask only by the cards above it,
//                               unless every one of them is cancelled or Done: then stop and cancel work on it too. Cancel also cancels the cards below it that are not running
//   node ~/.entomatical/board.js focus <id>                    the card's Focus button, on ANY card of the board (as the verbs below)
//   node ~/.entomatical/board.js rename <id> --title "<name>"  |  switch-account <id> [--account A]   the card menu's Rename and Switch account
//   node ~/.entomatical/board.js mark-done|reopen|finish|merge|delete-task|discard-worktree|write-handoff|generate-title|new-subtask|asana-task|obsidian-note <id>
//   node ~/.entomatical/board.js create-pull-request|pause-run|resume-run|stop-run|archive-run <id>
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
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const tryReadJson = (file, fallback) => { try { return readJson(file); } catch { return fallback; } };
function atomicWriteSync(dest, data, retries = 5, backoff = false) {
  const tmp = `${dest}.${process.pid}.${getCrypto().randomBytes(4).toString("hex")}.tmp`;
  let renamed = false;
  try {
    fs.writeFileSync(tmp, data);
    for (let attempt = 1; ; attempt++) {
      try { fs.renameSync(tmp, dest); renamed = true; break; } catch (e) {
        if (attempt >= retries || (e.code !== "EPERM" && e.code !== "EBUSY" && e.code !== "EACCES")) throw e;
        waitMs(backoff ? 25 * attempt : 25);
      }
    }
  } finally {
    if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ }
  }
}
function watchDir(dir, onChange, onError) {
  try { const w = fs.watch(dir, onChange); w.on("error", onError ?? (() => {})); return w; } catch { return undefined; }
}
function scanLines(fd, from, size, onLine) {
  const buf = Buffer.alloc(Math.min(64 * 1024, size - from));
  let pos = from, offset = from, carry = Buffer.alloc(0);
  while (pos < size) {
    const bytesRead = fs.readSync(fd, buf, 0, Math.min(buf.length, size - pos), pos);
    if (bytesRead <= 0) break;
    pos += bytesRead;
    let start = 0;
    for (let nl; (nl = buf.indexOf(10, start)) >= 0 && nl < bytesRead; start = nl + 1) {
      const part = buf.subarray(start, nl);
      const lineBuf = carry.length ? Buffer.concat([carry, part]) : part;
      offset += lineBuf.length + 1;
      carry = Buffer.alloc(0);
      if (lineBuf.length) onLine(lineBuf);
    }
    if (start < bytesRead) {
      const rem = Buffer.from(buf.subarray(start, bytesRead));
      carry = carry.length ? Buffer.concat([carry, rem]) : rem;
    }
  }
  return { offset, carry };
}
function usageKeyFor(configDir, provider, home) {
  const defaultDir = path.join(home, ".claude"), trimmed = (configDir || "").replace(/[\\/]+$/, "");
  const norm = (p) => { const r = path.resolve(p); return process.platform === "win32" ? r.toLowerCase() : r; };
  const resolved = norm(trimmed || defaultDir);
  const prov = (provider || (trimmed && path.basename(resolved) === ".codex" ? "codex" : "claude")).toLowerCase().replace(/[^a-z0-9_-]/g, "_");
  const label = prov === "claude" && (!trimmed || resolved === norm(defaultDir)) ? "main" : (path.basename(resolved).replace(/[^\w.@-]/g, "_") || "account");
  return `${prov}-${label}-${getCrypto().createHash("sha256").update(`${prov}:${resolved}`).digest("hex").slice(0, 12)}`;
}
function accountConfigDir(r, home) {
  if (typeof r.configDir === "string") return r.configDir;
  const name = String(r.name || "");
  if (r.runtime === "antigravity") return path.join(home, ".gemini", "antigravity-cli");
  if (r.runtime === "codex") {
    const folder = /^Codex · .+ \(([^)]+)\)$/.exec(name)?.[1];
    if (folder) return folder === "~/.codex" ? path.join(home, ".codex") : path.join(home, ".codex-accounts", folder);
    const sub = /^Codex · (.+)$/.exec(name)?.[1];
    if (!sub || sub === "~/.codex" || sub === "API key" || sub.includes("@")) return path.join(home, ".codex");
    return path.join(home, ".codex-accounts", sub);
  }
  if (r.runtime === "grok") {
    const sub = /^Grok · (.+)$/.exec(name)?.[1];
    return !sub || sub === "~/.grok" ? path.join(home, ".grok") : path.join(home, ".grok-accounts", sub);
  }
  const folder = /\(([^)]+)\)$/.exec(name)?.[1];
  if (folder) return folder === "~/.claude" ? "" : path.join(home, ".claude-accounts", folder);
  return undefined;
}
function formatFiveHourQuota(r, io, now) {
  let u = r.fiveHourQuota || (r.usage && typeof r.usage === "object" ? r.usage : undefined);
  if (!u) {
    const home = io.home ?? require("os").homedir();
    const usageDir = io.env?.ENTOMATICAL_USAGE_DIR || path.join(home, ".entomatical", "usage");
    const cfg = accountConfigDir(r, home);
    if (cfg === undefined) return "";
    const keys = [usageKeyFor(cfg, r.runtime === "claude" ? undefined : r.runtime, home)];
    if (r.runtime === "codex") keys.push(usageKeyFor(cfg, undefined, home));
    for (const k of keys) { u = tryReadJson(path.join(usageDir, `${k}.json`)); if (u) break; }
  }
  if (!u || typeof u !== "object") return "";
  const w300 = Array.isArray(u.windows) ? u.windows.find((w) => w && w.minutes === 300 && typeof w.pct === "number") : undefined;
  const pct = typeof u.percentUsed === "number" ? u.percentUsed : typeof u.fiveHour === "number" ? u.fiveHour : w300?.pct;
  if (typeof pct !== "number" || !Number.isFinite(pct)) return "";
  const readAt = typeof u.readAt === "string" ? u.readAt : (typeof u.at === "number" && Number.isFinite(u.at) ? new Date(u.at).toISOString() : "");
  const resetsAt = typeof u.resetsAt === "string" ? u.resetsAt
    : (typeof u.fiveHourResets === "number" && u.fiveHourResets > 0 ? new Date(u.fiveHourResets * 1000).toISOString()
      : typeof w300?.resets === "number" && w300.resets > 0 ? new Date(w300.resets * 1000).toISOString() : "");
  if (resetsAt && Date.parse(resetsAt) <= now) return "  5-hour reset passed, refresh Accounts";
  const meta = [readAt ? `read ${readAt}` : "", resetsAt ? `resets ${resetsAt}` : ""].filter(Boolean).join(", ");
  return `  5-hour ${pct}% used${meta ? ` (${meta})` : ""}`;
}
function capabilities(repo) {
  try { return readJson(path.join(repo, ".entomatical", "capabilities.json")); }
  catch { throw new Error("No capability snapshot. Open this repo with the updated Entomatical extension."); }
}
const freshCapabilities = (repo) => {
  const c = capabilities(repo), t = Date.parse(c.at);
  if (Date.now() - t > 30000 || !Number.isFinite(t)) throw new Error("Board snapshot is stale; open the owning window to refresh live state.");
  return c;
};
function findRepo(cwd, env = process.env) {
  const has = (d) => fs.existsSync(path.join(d, ".entomatical", "tasks.json"));
  if (env.ENTOMATICAL_REPO && has(env.ENTOMATICAL_REPO)) return path.resolve(env.ENTOMATICAL_REPO);
  for (let d = path.resolve(cwd), found; ; d = path.dirname(d)) {
    if (has(d)) found = d; // outermost checkout wins; stop at TEMP-ROOT marker
    if (path.dirname(d) === d || fs.existsSync(path.join(d, "ENTOMATICAL-TEMP-ROOT"))) return found;
  }
}
function readTasks(repo, allowMissing = true) {
  const file = path.join(repo, ".entomatical", "tasks.json");
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (e) { if (allowMissing && e.code === "ENOENT") return []; throw e; }
  let rows;
  try { rows = JSON.parse(text); } catch { /* avoid logging private card text */ }
  if (!Array.isArray(rows)) throw new Error(`Unreadable task list: ${file}`);
  return rows;
}
/** Only list/show consume this owner-written projection. Commands always resolve against real tasks. */
function readNativeCards(repo, tasks) {
  let cards;
  try { cards = readJson(path.join(repo, ".entomatical", "subagent-cards.json")); } catch (e) { if (e.code === "ENOENT") return []; throw e; }
  if (!Array.isArray(cards)) throw new Error("Unreadable subagent card index.");
  const owners = new Set(tasks.map(t => t.id));
  return cards.filter(t => t && t.nativeSubagent && owners.has(t.ownerCardId));
}
function listCards(repo) {
  const tasks = readTasks(repo);
  return tasks.concat(readNativeCards(repo, tasks).map(t => ({ ...t, openedBy: t.parentId })));
}
// Opening a conversation URI carries the Codex thread across to the editor, but not the first app-server's task env.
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
function summarizeEvents(repo, id, lastCount) {
  let fd;
  try { fd = fs.openSync(eventsFile(repo, id), "r"); } catch { return { prompts: 0, calls: 0, reply: undefined, last: [] }; }
  try {
    const size = fs.fstatSync(fd).size;
    if (size === 0) return { prompts: 0, calls: 0, reply: undefined, last: [] };
    let prompts = 0, calls = 0, reply, ringPos = 0, ringCount = 0;
    const ring = new Array(lastCount);
    const handleLine = (lineBuf) => {
      if (!lineBuf.length) return;
      let e; try { e = JSON.parse(lineBuf.toString("utf8")); } catch { return; }
      if (!e || typeof e !== "object" || e.agent_id !== undefined) return;
      const ev = e.hook_event_name;
      if (ev === "Stop" && typeof e.last_assistant_message === "string") reply = e.last_assistant_message.trim().slice(0, 600);
      if (ev === "UserPromptSubmit") prompts++;
      else if (ev === "PostToolUse") calls++;
      ring[ringPos] = { t: e.t, hook_event_name: ev, desc: e.desc, source: e.source, error: e.error, tool_name: e.tool_name,
        prompt: typeof e.prompt === "string" ? e.prompt.slice(0, 256) : undefined,
        last_assistant_message: typeof e.last_assistant_message === "string" ? e.last_assistant_message.slice(0, 256) : undefined };
      ringPos = (ringPos + 1) % lastCount;
      if (ringCount < lastCount) ringCount++;
    };
    const { carry } = scanLines(fd, 0, size, handleLine);
    if (carry.length) handleLine(carry);
    const last = [], firstIdx = ringCount < lastCount ? 0 : ringPos;
    for (let i = 0; i < ringCount; i++) last.push(ring[(firstIdx + i) % lastCount]);
    return { prompts, calls, reply, last };
  } finally { fs.closeSync(fd); }
}
function readTail(file, maxBytes = 32 * 1024) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size, len = Math.min(size, maxBytes), buf = Buffer.alloc(len);
    return buf.toString("utf8", 0, fs.readSync(fd, buf, 0, len, size - len));
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}
/** Every complete record of status.jsonl from byte `from` (bytes, not chars, because lines hold multi-byte glyphs). */
function readStatus(repo, from = 0, { latestOnly = false, file: prev } = {}) {
  const empty = (offset, file) => (latestOnly ? { records: [], byId: new Map(), offset, file } : { records: [], offset, file });
  let fd;
  try { fd = fs.openSync(statusFile(repo), "r"); } catch { return empty(0); }
  try {
    const st = fs.fstatSync(fd), size = st.size, file = `${st.ino}:${st.birthtimeMs}`;
    if (size < from || (prev && prev !== file)) from = 0;
    if (size === from) return empty(from, file);
    const records = [], byId = latestOnly ? new Map() : null;
    const { offset } = scanLines(fd, from, size, (lineBuf) => {
      try {
        const rec = JSON.parse(lineBuf.toString("utf8"));
        if (byId) { if (rec && typeof rec.id === "string") byId.set(rec.id, rec); } else records.push(rec);
      } catch { /* skip malformed line */ }
    });
    return byId ? { get records() { return [...byId.values()]; }, byId, offset, file } : { records, offset, file };
  } finally { fs.closeSync(fd); }
}
/** Coalesced wake primitive shared by waitFor, listen and request. */
function createWaker(sleep) {
  let poke = false, wakeResolve;
  return {
    reset() { poke = false; },
    trigger() { poke = true; if (wakeResolve) { const r = wakeResolve; wakeResolve = undefined; r(); } },
    wait(ms) {
      if (poke) return Promise.resolve();
      return new Promise((resolve) => {
        let settled = false, timer;
        const done = () => { if (settled) return; settled = true; if (timer) clearTimeout(timer); if (wakeResolve === done) wakeResolve = undefined; resolve(); };
        wakeResolve = done;
        if (sleep) Promise.resolve(sleep(ms)).then(done, done); else timer = setTimeout(done, ms);
      });
    },
  };
}
const latest = (records) => { const m = new Map(); for (const r of records) if (r && typeof r.id === "string") m.set(r.id, r); return m; };
const ago = (ms, now = Date.now()) => { const m = Math.max(0, Math.round((now - ms) / 60000)); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const label = (e) => {
  if (typeof e.desc === "string") return e.desc;
  const first = (s) => (typeof s === "string" ? s.trim().split("\n")[0].slice(0, 70) : "");
  return { UserPromptSubmit: `Prompt: ${first(e.prompt)}`, Stop: `Stop: ${first(e.last_assistant_message)}`, StopFailure: `StopFailure: ${e.error ?? "API error"}`,
    PermissionRequest: `Permission: ${e.tool_name ?? ""}`, SessionStart: `SessionStart${e.source ? ` (${e.source})` : ""}` }[e.hook_event_name] ?? String(e.hook_event_name ?? "event");
};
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
    if (arg === name) { if (i + 1 >= argv.length) throw new Error(`${name} requires a value.`); return argv[i + 1]; }
  }
  return undefined;
};
const csvOpt = (v) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const jsonOpt = (argv, k) => { const f = opt(argv, k); return f ? readJson(f) : undefined; };
const allOpt = (argv, k) => argv.flatMap((a, i) => a === k && argv[i + 1] ? [argv[i + 1]] : []);
const intOpt = (raw, msg, min = 1) => {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) throw new Error(msg);
  return n;
};
function filterFor(argv, env, tasks = []) {
  const ids = opt(argv, "--ids");
  if (ids) { const set = new Set(csvOpt(ids)); return (r) => set.has(r.id); }
  const me = env.ENTOMATICAL_TASK;
  if (flag(argv, "--mine")) {
    if (!me || !ID.test(me)) throw new Error("--mine needs ENTOMATICAL_TASK in this session's environment.");
    const descendants = new Set([me]);
    for (let grew = true; grew;) { grew = false; for (const t of tasks) if (descendants.has(t.openedBy) && !descendants.has(t.id)) { descendants.add(t.id); grew = true; } }
    return (r) => { if (descendants.has(r.openedBy)) descendants.add(r.id); return r.id !== me && (descendants.has(r.id) || r.watchedBy === me); };
  }
  return (r) => flag(argv, "--all") || r.id !== me;
}

function showText(repo, id, now = Date.now(), lastCount = 5) {
  const tasks = readTasks(repo), task = tasks.find((t) => t.id === id);
  if (!task && id.startsWith("native-")) {
    const card = readNativeCards(repo, tasks).find(t => t.id === id);
    if (card) {
      const a = card.nativeSubagent;
      return [`${card.id}  ${card.status}  "${card.title}"`, `Claude subagent: ${a.type}  parent: ${card.parentId}  session card: ${card.ownerCardId}`,
        `updated: ${card.updatedAt}`, card.model && `model: ${card.model}`, card.effort && `effort: ${card.effort}`,
        a.known === false ? undefined : `steps: ${a.steps}`, a.doing && `last activity: ${a.doing}`].filter(Boolean).join("\n");
    }
  }
  if (!task) throw new Error(`No card ${id} on this board.`);
  let root = task;
  for (let depth = 0; root.openedBy && depth < 10; depth++) { const p = tasks.find((t) => t.id === root.openedBy); if (!p) break; root = p; }
  const { prompts, calls, reply, last } = summarizeEvents(repo, id, lastCount);
  const record = readStatus(repo, 0, { latestOnly: true }).byId.get(id), since = Date.parse(task.statusAt ?? task.updatedAt), out = [];
  let snapshot = {}; try { snapshot = capabilities(repo); } catch { /* older owner */ }
  const zone = snapshot.hostTimezone;
  const time = (at) => {
    const d = new Date(at), offset = snapshot.hostTimeOffsets?.findLast(([from]) => from <= d.getTime())?.[1];
    if (typeof offset === "number") d.setTime(d.getTime() + offset * 1000);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: typeof offset === "number" ? "UTC" : zone });
  };
  out.push(`${task.id}  ${task.cancelled ? "cancelled" : task.status}  since ${time(since)} (${ago(since, now)})  "${task.title}"`,
    `time: ${new Date(since).toISOString()}${zone ? ` (${zone})` : " (owner timezone unavailable)"}`,
    `runtime: ${task.provider || "claude"}  session: ${task.sessionId || "not started"}  parent: ${task.openedBy || "none"}  root: ${task.orchestrator?.root || root.id}  permission: ${task.permission === "bypass" ? "Bypass permissions" : task.permission || "account default"}`,
    `assigned controller: ${task.takenOver ? (task.controller ? "external session" : "operator") : task.watchedBy || task.openedBy || "operator"}  grouping parent: ${task.parentId || "none"}`,
    `launch state: ${record?.launchState ?? "not recorded"}`);
  if (task.controller) out.push(`controller: ${task.controller.mode} ${task.controller.sessionId}, last request ${task.controller.at}`);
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
    const c = task.checks, st = { complete: "passed", error: "failed", running: "running" }[c?.status] ?? "pending (not run yet)";
    let line = `checks: ${st} (${commands.join(" · ")})`;
    if (c?.status === "error" && c.run) {
      try {
        const n = fs.readdirSync(c.run).filter((f) => CHECK_JSON_RE.test(f)).map((f) => readJson(path.join(c.run, f))).find((j) => j.exitCode !== 0);
        const i = n ? commands.indexOf(n.command) : -1;
        if (i >= 0) line += `\n  ${n.command} (exit ${n.exitCode}):\n  ` + readTail(path.join(c.run, `check-${i}.log`)).trim().split("\n").slice(-6).join("\n  ");
      } catch { /* no log */ }
      if (c.error) line += `\n  ${c.error}`;
    }
    out.push(line);
  } else out.push("checks: none");
  const moved = task.transfers?.at(-1), bound = task.controller?.sessionId ?? task.orchestrator?.session, waiting = record?.chips?.find((x) => x.startsWith("notices waiting"));
  const chips = [
    task.status === "needs-input" && "needs input",
    task.interrupted && task.status === "review" && !task.cancelled && "interrupted",
    task.headless && "headless", task.takenOver && "taken over",
    moved && moved.to === task.openedBy && `${moved.op === "takeover" ? "taken over by" : "handed to"} ${moved.to}`,
    task.takeoverAsk && `takeover asked by ${task.takeoverAsk.by}`, task.deliveryReady && "delivery ready", task.cancelled && "cancelled",
    task.paused && (task.paused === "budget" ? "paused (budget reached)" : "paused"),
    task.finishAsked && task.status !== "done" && "asked to finish (the board reviews the run)",
    task.waitsForReset && `waits for reset ${time(task.waitsForReset.at)}`,
    task.openedBy && `opened by ${task.openedBy}`,
    task.orchestrator && `orchestrator (${task.orchestrator.opened ?? 0} of ${task.orchestrator.caps?.total ?? "?"} opened)`,
    task.plan && !task.approved && "plan ready", task.approved && "plan approved",
    bound && `rebound to ${bound.slice(0, 8)}`, waiting,
  ].filter(Boolean);
  out.push(`chips: ${chips.join(", ") || "none"}`);
  const isAcp = task.provider === "grok" || task.provider === "antigravity", finished = (task.usageRuns ?? []).filter(r => r.endedAt);
  const movement = (key, minutes, lbl) => {
    const meter = u => u?.windows ? u.windows.find(w => w.minutes === minutes) : { pct: u?.[key], resets: u?.[key + "Resets"] };
    let points = 0;
    for (const run of finished) {
      const a = meter(run.start), b = meter(run.end);
      if (!Number.isFinite(a?.pct) || !Number.isFinite(b?.pct) || b.pct < a.pct || (typeof a.resets === "number" && a.resets * 1000 <= run.end.at)) return `${lbl} unknown`;
      points += b.pct - a.pct;
    }
    return `+${Math.round(points * 10) / 10} pp ${lbl}`;
  };
  out.push(`cost: ${prompts} prompt${prompts === 1 ? "" : "s"} · ${calls} tool call${calls === 1 ? "" : "s"}` + (isAcp ? " · Provider usage unavailable" : finished.length ? ` · account moved ${movement("week", 10080, "weekly")}, ${movement("fiveHour", 300, "5-hour")}` : ""));
  const agyOrch = task.agyOrchestrator ? ["planner", "plannerEffort", "executor", "executorEffort"].map(k => task.agyOrchestrator[k] && `${k}=${task.agyOrchestrator[k]}`).filter(Boolean).join(" ") : "";
  out.push(`branch: ${task.branch ?? "none"}  worktree: ${task.worktree ?? "none"}${task.account ? `  account: ${task.account}` : ""}${task.model ? `  model: ${task.model}` : ""}${agyOrch ? `  orchestrator: ${agyOrch}` : ""}`);
  if (last.length) out.push("events:", ...last.map((e) => `  ${time(e.t)} ${label(e)}`));
  return out.join("\n");
}
function listLines(repo, keep, all, tasks = listCards(repo)) {
  const records = readStatus(repo, 0, { latestOnly: true }).byId, lines = [];
  for (const t of tasks) {
    if (!all && t.status === "done") continue;
    if (t.nativeSubagent) { if (keep(t)) lines.push(`${t.id}  ${t.status.padEnd(11)}  "${t.title}"  (Claude subagent of ${t.parentId})`); continue; }
    const r = records.get(t.id);
    if (!keep(r ?? { id: t.id, openedBy: t.openedBy ?? null, watchedBy: t.watchedBy ?? t.openedBy ?? null })) continue;
    lines.push(r?.line ?? `${t.id}  ${t.status.padEnd(11)} ${ago(Date.parse(t.updatedAt)).padStart(8)}  "${t.title}"  (no status line yet: the board writes one once a window owns this repo)`);
  }
  return lines;
}
/** A card's waits share observed states, so completion between separate CLI calls cannot disappear into the next baseline. */
async function waitFor(repo, keep, timeoutMs, once, write, sleep, observationFile, priority) {
  const waiting = priority?.();
  if (waiting) { write(waiting.hint + "\n"); return 0; }
  const initial = readStatus(repo, 0, { latestOnly: true });
  let { offset, file } = initial;
  const settled = (r) => SETTLED_STATUSES.has(r.status);
  const stateKey = (r) => JSON.stringify([r.status, r.checks, r.chips?.filter((c) => WAIT_CHIP_RE.test(c)), settled(r) ? [r.last, r.since] : null, r.status === "needs-input" ? r.asks : null]);
  const observed = observationFile ? tryReadJson(observationFile, {}) : null;
  const states = new Map(observationFile ? Object.entries(observed && typeof observed === "object" ? observed : {}) : [...initial.byId].map(([id, r]) => [id, stateKey(r)]));
  let dirty = false, lastPrune = Date.now();
  const pruneStates = (recentIds) => {
    if (states.size <= 64) return;
    const tasks = readTasks(repo);
    if (Array.isArray(tasks) && tasks.length > 0) {
      const live = new Set(tasks.map((t) => t?.id).filter(Boolean).concat(recentIds || []));
      for (const id of [...states.keys()]) if (!live.has(id)) { states.delete(id); dirty = true; }
    }
    while (states.size > 1000) { const oldest = states.keys().next().value; if (oldest === undefined) break; states.delete(oldest); dirty = true; }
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
    try { atomicWriteSync(observationFile, JSON.stringify(Object.fromEntries(states))); dirty = false; } catch { /* retry next poll */ }
  };
  pruneStates([...initial.byId.keys()]);
  if (observationFile) {
    const unseen = changedSinceSeen([...initial.byId.values()], true);
    for (const r of unseen) write(`${r.line ?? JSON.stringify(r)}\n`);
    saveObserved();
    if (unseen.length && once) return 0;
  }
  const waker = createWaker(sleep);
  const watcher = watchDir(path.join(repo, ".entomatical"), (_e, f) => { if (f === "status.jsonl" || (priority && f === "notifications.json")) waker.trigger(); });
  const end = Date.now() + timeoutMs;
  try {
    for (;;) {
      waker.reset();
      const mail = priority?.();
      if (mail) { write(mail.hint + "\n"); return 0; }
      const { records, offset: next, file: now } = readStatus(repo, offset, { file });
      const changed = changedSinceSeen(records);
      offset = next; file = now;
      if (states.size > 64 && Date.now() - lastPrune >= 60_000) pruneStates(records.map((r) => r.id));
      if (changed.length) { for (const r of changed) write(`${r.line ?? JSON.stringify(r)}\n`); saveObserved(); if (once) return 0; }
      saveObserved();
      if (once && Date.now() >= end) return 2;
      await waker.wait(once ? Math.min(WAIT_POLL_MS, Math.max(1, end - Date.now())) : WAIT_POLL_MS);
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
  "discard-worktree": "discard", "delete-task": "delete", "pause-run": "pauseRun", "resume-run": "resumeRun", "stop-run": "stopRun", "archive-run": "archiveRun" };
const ID_VERBS = new Set(["send", "stop", "start", "resume", "done", "cancel", "cancel-card", "adopt", "discard", "switch", "claim", "claim-tree", "request-takeover", "approve", "deny", "integrate", "readiness", "read", ...Object.keys(UI_VERBS)]);
const COUNCIL_ACTIONS = new Set(["convene", "reconcile", "retry", "show"]);
const READ_VERBS = new Set(["list", "show", "wait", "watch", "listen", "mcp", "events", "models", "accounts", "capabilities", "overview", "search", "index", "features", "chat"]);
const WRITE_VERBS = new Set(["add", "new-task", "run-plan", "send", "receive", "stop", "start", "resume", "done", "cancel", "adopt", "rebind", "ready", "note", "plan", "discard", "switch", "finish", "screen", "type",
  "claim", "claim-tree", "request-takeover", "transfer", "handoff", "turn-done", "submit", "integrate", "readiness", "council", "read", "approve", "deny",
  "cancel-card", "focus", "rename", "generate-title", "write-handoff", "switch-account", "asana-task", "obsidian-note", "new-subtask", "mark-done", "reopen",
  "create-pull-request", "merge", "discard-worktree", "delete-task", "pause-run", "resume-run", "stop-run", "archive-run"]);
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
  const mail = tryReadJson(path.join(dir, "priority.json"));
  if (mail && mail.session === (typeof session === "function" ? session() : session) && typeof mail.key === "string" && typeof mail.hint === "string") return mail;
}
const LISTEN_FRESH_MS = 10_000, LISTEN_BEAT_MS = 4_000, NOTICE_FILE = /^\d{15}-\d{4}\.txt$/;
async function listen(repo, env, write, sleep, stop = () => false) {
  const delay = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const me = env.ENTOMATICAL_TASK;
  if (!me || !ID.test(me)) throw new Error("listen prints the notices of this session's own card, and there is no ENTOMATICAL_TASK here.");
  const dir = path.join(repo, ".entomatical", "notices", me), mark = path.join(dir, "listening.json"), started = Date.now();
  fs.mkdirSync(dir, { recursive: true });
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
  const marked = () => tryReadJson(mark), another = (m) => !!m && m.pid !== process.pid && alive(m.pid);
  const names = () => { try { return fs.readdirSync(dir); } catch { return []; } };
  let lastBeat = 0;
  const beat = async () => {
    const tmp = `${mark}.${process.pid}.${getCrypto().randomBytes(4).toString("hex")}.tmp`, at = Date.now();
    let renamed = false;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ session: sessionOf(env) || null, pid: process.pid, started, at }));
      for (let attempt = 1; ; attempt++) {
        try { fs.renameSync(tmp, mark); renamed = true; lastBeat = at; return; } catch (e) {
          if (attempt >= 3 || (e.code !== "EPERM" && e.code !== "EBUSY" && e.code !== "EACCES")) throw e;
          await delay(50 * attempt);
        }
      }
    } catch { /* retry next poll */ } finally { if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } }
  };
  const before = marked();
  await beat();
  if (another(before) && Date.now() - before.at < LISTEN_FRESH_MS) await delay(WAIT_POLL_MS + 500);
  for (const f of names().filter((n) => n.endsWith(".txt.printing"))) try { fs.renameSync(path.join(dir, f), path.join(dir, f.slice(0, -9))); } catch { /* taken back */ }
  const waker = createWaker(sleep), watcher = watchDir(dir, (_e, f) => { if (f === "priority.json" || (f && NOTICE_FILE.test(f))) waker.trigger(); });
  let lastPriority;
  try {
    for (;;) {
      const now = marked();
      if (another(now) && now.started > started) return 0;
      if (Date.now() - lastBeat >= LISTEN_BEAT_MS) await beat();
      waker.reset();
      const mail = priorityMail(dir, sessionOf(env));
      if (mail && mail.key !== lastPriority) await write(mail.hint + "\n");
      lastPriority = mail?.key;
      for (const f of names().filter((n) => NOTICE_FILE.test(n)).sort()) {
        const file = path.join(dir, f), taken = `${file}.printing`;
        let text;
        try { fs.renameSync(file, taken); text = fs.readFileSync(taken, "utf8"); } catch { continue; }
        try { await write(`${text.trimEnd()}\n`); } catch (e) { try { fs.renameSync(taken, file); } catch { /* taken back */ } throw e; }
        fs.rmSync(taken, { force: true });
      }
      if (stop()) return 0;
      await waker.wait(WAIT_POLL_MS);
    }
  } finally { watcher?.close(); }
}

const PENDING_ADD_ACK_TTL_MS = 5 * 60_000, PENDING_ADD_MAX_DIRS = 32;
function prunePendingAdds(rootDir, keepKey) {
  let keys; try { keys = fs.readdirSync(rootDir); } catch { return; }
  const now = Date.now(), ackedDirs = [];
  for (const k of keys) {
    if (k === keepKey) continue;
    const d = path.join(rootDir, k);
    let files; try { files = fs.readdirSync(d); } catch { continue; }
    const acks = new Set(files.filter((f) => ACK_RE.test(f)).map((f) => f.slice(0, -4)));
    let newestAck = 0, hasUnacked = false;
    for (const f of files) {
      if (NUM_RE.test(f)) {
        if (acks.has(f)) {
          try {
            const mt = fs.statSync(path.join(d, `${f}.ack`)).mtimeMs;
            if (mt > newestAck) newestAck = mt;
            if (now - mt >= PENDING_ADD_ACK_TTL_MS) { fs.rmSync(path.join(d, f), { force: true }); fs.rmSync(path.join(d, `${f}.ack`), { force: true }); }
          } catch { /* racing */ }
        } else hasUnacked = true;
      } else if (!ACK_RE.test(f)) {
        try { if (now - fs.statSync(path.join(d, f)).mtimeMs >= PENDING_ADD_ACK_TTL_MS) fs.rmSync(path.join(d, f), { force: true }); } catch { /* gone */ }
      }
    }
    try { const left = fs.readdirSync(d); if (!left.length) fs.rmdirSync(d); else if (!hasUnacked) ackedDirs.push({ d, newestAck }); } catch { /* racing */ }
  }
  if (ackedDirs.length > PENDING_ADD_MAX_DIRS) {
    ackedDirs.sort((a, b) => a.newestAck - b.newestAck);
    for (const entry of ackedDirs.slice(0, ackedDirs.length - PENDING_ADD_MAX_DIRS)) try { fs.rmSync(entry.d, { recursive: true, force: true }); } catch { /* racing */ }
  }
}

/** How long a request the board has started on is waited for, counted from the board's mark (finding 6 of the audit of 4 December 2026). */
const STARTED_WAIT_MS = 600_000;

/** Writes the request and waits for the owner window's answer. With none, the result has `noAnswer` and says whether the board had `started`. */
async function request(repo, body, env, timeoutMs = 20_000, sleep, token, startedMs = STARTED_WAIT_MS) {
  const crypto = getCrypto(), inbox = path.join(repo, ".entomatical", "inbox"), doneDir = path.join(inbox, "done");
  fs.mkdirSync(doneDir, { recursive: true });
  let nonce = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
  const session = sessionOf(env);
  const hostProtocol = Number(tryReadJson(path.join(repo, ".entomatical", "capabilities.json"))?.protocolVersion) || 0;
  let req = { v: 1, by: env.ENTOMATICAL_TASK ?? null, session: session || null, at: new Date().toISOString(), ...(hostProtocol >= 3 && !token ? { protocol: PROTOCOL_VERSION } : {}), ...body };
  if (token) { req = { v: 1, by: "operator", session: null, at: new Date().toISOString(), ...body }; req = { ...req, mac: operatorMac(token, nonce, req) }; }
  let pending, pendingDir, pendingGen;
  if (body.op === "add" && !token) {
    const key = crypto.createHash("sha256").update(JSON.stringify([req.by, req.session, body])).digest("hex");
    const pendingRoot = path.join(inbox, "pending-adds"), dir = pendingDir = path.join(pendingRoot, key);
    fs.mkdirSync(dir, { recursive: true });
    prunePendingAdds(pendingRoot, key);
    pendingGen = fs.readdirSync(dir).reduce((n, f) => ACK_RE.test(f) ? Math.max(n, parseInt(f, 10) + 1) : n, 0);
    const slot = path.join(dir, String(pendingGen)), fresh = path.join(dir, nonce);
    pending = slot + ".ack";
    fs.writeFileSync(fresh, JSON.stringify({ nonce, at: req.at, protocol: req.protocol }), { flag: "wx", mode: 0o600 });
    try { fs.linkSync(fresh, slot); } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const prior = readJson(slot);
      if (!NONCE_RE.test(prior.nonce) || !Number.isFinite(Date.parse(prior.at)))
        throw new Error("The unfinished add has an unreadable request record. Check board.js list --mine before retrying.");
      nonce = prior.nonce;
      const priorAtMs = Date.parse(prior.at);
      const at = !fs.existsSync(path.join(doneDir, `${prior.nonce}.json`)) && (!Number.isFinite(priorAtMs) || Date.now() - priorAtMs + timeoutMs >= 110_000) ? new Date().toISOString() : prior.at;
      req = { v: 1, by: req.by, session: req.session, at, ...(prior.protocol ? { protocol: prior.protocol } : {}), ...body };
    } finally { fs.rmSync(fresh, { force: true }); }
  }
  const file = path.join(inbox, `${nonce}.json`), doneName = `${nonce}.json`, done = path.join(doneDir, doneName), waker = createWaker(sleep);
  const watcher = watchDir(doneDir, (_e, f) => { if (!f || f === doneName) waker.trigger(); });
  try {
    if (!fs.existsSync(done)) atomicWriteSync(file, JSON.stringify(req, null, 2));
    const read = () => {
      if (!fs.existsSync(done)) return undefined;
      const answer = tryReadJson(done);
      if (!answer) return undefined;
      if (pending) {
        fs.closeSync(fs.openSync(pending, "a", 0o600));
        try { for (const f of fs.readdirSync(pendingDir)) { const m = SLOT_RE.exec(f); if (m && parseInt(m[1], 10) < pendingGen) fs.rmSync(path.join(pendingDir, f), { force: true }); } } catch { /* best effort */ }
      }
      return answer;
    };
    const started = path.join(inbox, "started", nonce), begin = Date.now();
    let marked = false, withdrawn = false, pollMs = 20;
    for (;;) {
      waker.reset();
      const answer = read();
      if (answer) return answer;
      let markedAt; try { markedAt = fs.statSync(started, { throwIfNoEntry: false })?.mtimeMs; } catch { /* being removed */ }
      marked = markedAt !== undefined;
      const now = Date.now();
      if (marked) { if (now - markedAt >= startedMs) break; }
      else { if (withdrawn) break; if (now - begin >= timeoutMs) { fs.rmSync(file, { force: true }); withdrawn = true; } }
      const nextWait = marked || withdrawn ? pollMs : Math.min(pollMs, Math.max(1, timeoutMs - (now - begin)));
      pollMs = Math.min(200, Math.round(pollMs * 1.5));
      await waker.wait(nextWait);
    }
    const late = read();
    if (late) return late;
    const seconds = (ms) => Math.round(ms / 1000);
    return marked
      ? { noAnswer: true, started: true, error: `The board started on this request over ${seconds(startedMs)} s ago and has not answered. The request is not withdrawn and may still be carried out: do not send it again, check with board.js list --mine (or show <id>). If no VS Code window owns this repo's board, tell the user.` }
      : { noAnswer: true, started: false, error: `The board did not start on this request in ${seconds(timeoutMs)} s. The request is withdrawn and nothing was done. The board may be busy with another request, or no VS Code window owns this repo's board. Send it again later.` };
  } finally { watcher?.close(); }
}
const pickOpts = (argv, map) => {
  const out = {};
  for (const [f, k] of Object.entries(map)) { const v = opt(argv, f); if (v) out[k] = v; }
  return out;
};
async function writeVerb(argv, repo, env, timeoutMs, home) {
  const verb = argv[0], token = operatorToken(argv, env, home);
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
      const prompt = readArgText(argv, "--prompt-file", "--prompt"), title = opt(argv, "--title");
      if (!title || !prompt) throw new Error("add needs --title and --prompt-file (or --prompt).");
      const watch = csvOpt(opt(argv, "--watch")), assignment = jsonOpt(argv, "--assignment-file"), delegate = jsonOpt(argv, "--delegate-file");
      body = { op: "add", title, prompt, parent: opt(argv, "--parent") ?? env.ENTOMATICAL_TASK ?? null, account: opt(argv, "--account") ?? null, model: opt(argv, "--model") ?? null, effort: opt(argv, "--effort") ?? null,
        ...pickOpts(argv, { "--planner": "planner", "--planner-effort": "plannerEffort", "--executor": "executor", "--executor-effort": "executorEffort", "--role": "role", "--runtime": "runtime", "--permission": "permission", "--profile": "profile" }),
        completion: jsonOpt(argv, "--rule-file") ?? null, autoRule: flag(argv, "--autoRule") || flag(argv, "--auto-rule"), after: csvOpt(opt(argv, "--after")),
        start: opt(argv, "--start") ?? "auto", mayOpen: flag(argv, "--may-open") || flag(argv, "--orchestrator"),
        ...(flag(argv, "--judge") ? { judge: true } : {}), ...(watch.length ? { watch } : {}),
        ...(assignment !== undefined ? { assignment } : {}), ...(delegate !== undefined ? { delegate } : {}) };
      break;
    }
    case "new-task": {
      const prompt = readArgText(argv, "--prompt-file", "--prompt"), handoff = opt(argv, "--handoff"), attach = csvOpt(opt(argv, "--attach"));
      if (!prompt && !handoff) throw new Error("new-task needs --prompt-file (or --prompt), or --handoff F.");
      body = { op: "new-task", ...(prompt ? { prompt } : {}), account: opt(argv, "--account") ?? null, model: opt(argv, "--model") ?? null, effort: opt(argv, "--effort") ?? null,
        start: opt(argv, "--start") ?? "auto", ...pickOpts(argv, { "--title": "title", "--runtime": "runtime", "--permission": "permission" }),
        ...(flag(argv, "--plan-first") ? { planFirst: true } : {}), ...(handoff ? { handoff: path.resolve(handoff) } : {}), ...(attach.length ? { attach: attach.map((f) => path.resolve(f)) } : {}) };
      break;
    }
    case "run-plan": {
      if (!argv[1]) throw new Error("run-plan needs a plan file (a .json path).");
      const setup = jsonOpt(argv, "--setup");
      body = { op: "run-plan", file: path.resolve(argv[1]), ...(setup !== undefined ? { setup } : {}), ...(flag(argv, "--preview") ? { preview: true } : {}) };
      break;
    }
    case "submit": {
      const head = opt(argv, "--head"), summary = readArgText(argv, "--summary-file", "--summary");
      if (!head || !summary) throw new Error("submit needs --head <commit> and --summary-file F (or --summary T).");
      const files = csvOpt(opt(argv, "--files")), claimedChecks = allOpt(argv, "--check"), covers = csvOpt(opt(argv, "--covers")), decisions = allOpt(argv, "--decision");
      body = { op: "submit", head, summary, ...pickOpts(argv, { "--base": "base", "--limitations": "limitations" }),
        ...(files.length ? { files } : {}), ...(claimedChecks.length ? { claimedChecks } : {}), ...(covers.length ? { covers } : {}), ...(decisions.length ? { decisions } : {}) };
      break;
    }
    case "send": { const text = readArgText(argv.slice(2), "--text-file", "--text"); if (!text) throw new Error("send needs --text-file (or --text)."); body = { op: "send", id, text }; break; }
    case "start": body = { op: "resume", id }; break;
    case "cancel-card": body = { op: "cancel", id }; break;
    case "stop": case "resume": case "done": case "cancel": case "adopt": case "discard": case "integrate": case "readiness": body = { op: verb, id }; break;
    case "screen": {
      const lines = intOpt(opt(argv, "--lines"), "--lines must be a positive integer");
      body = { op: "screen", id: resolveId(argv[1], env), ...(lines !== undefined ? { lines } : {}) };
      break;
    }
    case "type": {
      const text = readArgText(argv.slice(2), "--text-file", "--text"), keys = allOpt(argv, "--key");
      body = { op: "type", id: resolveId(argv[1], env), ...(text ? { text } : {}), ...(keys.length ? { keys } : {}), ...(flag(argv, "--enter") ? { enter: true } : {}), ...(flag(argv, "--override") ? { override: true } : {}) };
      break;
    }
    case "switch": { const account = opt(argv, "--account"); if (!account) throw new Error("switch needs --account."); body = { op: "switch", id, account }; break; }
    case "finish": {
      if (!argv[1] || argv[1].startsWith("--")) throw new Error("finish needs `self` (the board reviews and finishes your own card's run) or the id of a card whose work has landed.");
      body = argv[1] === "self" ? { op: "finish", self: true } : { op: "finish", id: resolveId(argv[1], env) };
      break;
    }
    case "ready": case "receive": body = { op: verb }; break;
    case "council": {
      const action = argv[1], cp = argv[2];
      if (!COUNCIL_ACTIONS.has(action)) throw new Error("council needs convene, reconcile, retry or show.");
      if (action !== "show" && !cp) throw new Error(`council ${action} needs a checkpoint (plan, milestone or final).`);
      if (action === "retry" && !argv[3]) throw new Error("council retry needs the member's key.");
      if (action === "reconcile" && !opt(argv, "--file")) throw new Error("council reconcile needs --file F.json (a list of dispositions).");
      body = { op: "council", action, ...(cp ? { checkpoint: cp } : {}), ...(action === "retry" ? { member: argv[3] } : {}), ...(action === "reconcile" ? { dispositions: jsonOpt(argv, "--file") } : {}) };
      break;
    }
    case "turn-done": if (argv[1] !== undefined && argv[1] !== "self") throw new Error("turn-done takes no card: it reports your own card's turn."); body = { op: verb }; break;
    case "rebind": body = { op: verb, ...pickOpts(argv, { "--session": "session" }) }; break;
    case "note": { const text = argv.slice(1).filter((a) => !a.startsWith("--")).join(" ").trim(); if (!text) throw new Error("note needs a text."); body = { op: "note", text }; break; }
    case "plan": { const caps = jsonOpt(argv, "--caps-file"), policy = jsonOpt(argv, "--policy-file"); body = { op: "plan", ...(caps !== undefined ? { caps } : {}), ...(policy !== undefined ? { policy } : {}) }; break; }
    case "read": {
      const turns = intOpt(opt(argv, "--turns"), "--turns must be a positive integer");
      body = { op: "read", id, ...(turns !== undefined ? { turns } : {}) };
      break;
    }
    default: {
      const action = Object.prototype.hasOwnProperty.call(UI_VERBS, verb) ? UI_VERBS[verb] : undefined;
      if (!action) throw new Error(`Unknown verb ${verb}.`);
      const title = opt(argv, "--title"), account = opt(argv, "--account");
      if (action === "rename" && (!title || !title.trim())) throw new Error('rename needs --title "<new name>".');
      body = { op: "ui", id, action, ...(action === "rename" ? { title } : {}), ...(action === "switchAccount" && account ? { account } : {}) };
    }
  }
  return submitRequest(repo, body, env, timeoutMs, token);
}
async function submitRequest(repo, body, env, timeoutMs, token) {
  if (!token && (body.op === "send" || body.op === "receive" || body.op === "chat-post") && env.ENTOMATICAL_TASK === undefined) {
    body.by = messagingCardId(repo, env);
    if (body.by) body.inferredEditor = true;
  }
  timeoutMs ??= body.op === "add" || body.op === "new-task" || body.op === "run-plan" ? 90_000 : 20_000;
  let result = await request(repo, body, env, timeoutMs, undefined, token);
  for (let n = 0; n < 3 && result.error === "Rate: at most one request per second"; n++) {
    await new Promise((resolve) => setTimeout(resolve, 1000 + Math.random() * 500));
    result = await request(repo, body, env, timeoutMs, undefined, token);
  }
  return result;
}
/** Card-scoped MCP over stdio. */
async function messagingServer(repo, io) {
  const env = io.env, me = messagingCardId(repo, env), launch = env.ENTOMATICAL_MCP_LAUNCH;
  if (!ID.test(me ?? "") || !(launch || sessionOf(env))) throw new Error("Board messaging tools need a bound card session.");
  const tasksFile = path.join(repo, ".entomatical", "tasks.json");
  let cachedTasksMtime = -1, cachedTasksSize = -1, cachedTasks = [];
  const readTasksCached = () => {
    try {
      const st = fs.statSync(tasksFile);
      if (st.mtimeMs !== cachedTasksMtime || st.size !== cachedTasksSize) { cachedTasks = readJson(tasksFile); cachedTasksMtime = st.mtimeMs; cachedTasksSize = st.size; }
      return cachedTasks;
    } catch { return []; }
  };
  const session = () => {
    if (!launch) return env.ENTOMATICAL_SESSION || sessionOf(env);
    const task = readTasksCached().find(t => t.id === me);
    if (task?.provider === "codex" && task.codexMessaging?.launch === launch && task.codexMessaging.threadId === task.sessionId
      && !task.cancelled && task.status !== "done" && !task.controller && !task.orchestrator?.session && !task.council && task.profile?.mode !== "strict") return task.sessionId;
  };
  const dir = path.join(repo, ".entomatical", "notices", me), lines = require("node:readline").createInterface({ input: io.input ?? process.stdin, crlfDelay: Infinity });
  const send = msg => { try { io.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n"); } catch { lines.close(); } };
  const onStdoutError = () => lines.close();
  if (!io.input) process.stdout.on("error", onStdoutError);
  const schema = properties => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
  const tools = [
    { name: "board_send", description: "Send a high-priority message to a board card on any provider.", inputSchema: schema({ id: { type: "string", pattern: ID.source }, text: { type: "string", minLength: 1, maxLength: 24000 } }) },
    { name: "board_receive", description: "Read this card's inbox during work. Direct messages come first.", inputSchema: schema({}) },
    { name: "chat_read", description: "Read shared board chat messages.", inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 100 }, since: { type: "string", minLength: 1, maxLength: 100 } }, required: [], additionalProperties: false } },
    { name: "chat_post", description: "Post a message to the board chat. Priority posts inject into specific parent card(s) only, never subtasks.", inputSchema: { type: "object", properties: { text: { type: "string", minLength: 1, maxLength: 8000 }, to: { type: "array", items: { type: "string", pattern: ID.source }, minItems: 1, maxItems: 10 }, priority: { type: "boolean" } }, required: ["text"], additionalProperties: false } },
  ];
  let initialized = false, ready = false, lastKey, logPriority = true, watcher, wake, closed = false;
  const scheduleWake = () => { clearTimeout(wake); if (!closed) (wake = setTimeout(() => { checkPriority(); scheduleWake(); }, watcher ? 15_000 : 5_000)).unref(); };
  const watchNotices = () => {
    if (!watcher) watcher = watchDir(dir, (_e, f) => { if (!f || f === "priority.json") checkPriority(); }, () => { try { watcher?.close(); } catch {} watcher = undefined; scheduleWake(); });
  };
  const checkPriority = () => {
    if (!ready || !logPriority) return;
    watchNotices();
    const raw = tryReadJson(path.join(dir, "priority.json"));
    if (!raw || typeof raw.key !== "string" || typeof raw.hint !== "string") { lastKey = undefined; return; }
    if (raw.key === lastKey) return;
    const bound = session();
    if (bound && raw.session === bound) { lastKey = raw.key; send({ method: "notifications/message", params: { level: "warning", logger: "entomatical", data: raw.hint } }); }
  };
  watchNotices();
  scheduleWake();
  const MAX_INFLIGHT = 16, inflight = new Set();
  try {
    for await (const line of lines) {
      let msg;
      try { msg = JSON.parse(line); } catch { send({ id: null, error: { code: -32700, message: "Invalid JSON" } }); continue; }
      const id = msg?.id, method = msg?.method, params = msg?.params, error = (code, message) => send({ id: id ?? null, error: { code, message } });
      if (msg?.jsonrpc !== "2.0" || typeof method !== "string") { error(-32600, "Invalid request"); continue; }
      if (id === undefined) { if (method === "notifications/initialized" && initialized) { ready = true; checkPriority(); } continue; }
      if (method === "initialize") { initialized = true; send({ id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {}, logging: {} }, serverInfo: { name: "entomatical-board", version: "1" } } }); }
      else if (method === "ping") send({ id, result: {} });
      else if (!ready) error(-32600, "Initialize the messaging session first");
      else if (method === "tools/list") send({ id, result: { tools } });
      else if (method === "logging/setLevel") {
        const lvl = LOG_LEVELS.get(params?.level);
        if (lvl === undefined) { error(-32602, "Invalid log level"); continue; }
        logPriority = lvl <= 3; send({ id, result: {} }); if (logPriority) checkPriority();
      } else if (method === "tools/call") {
        const args = params?.arguments ?? {};
        if (typeof args !== "object" || Array.isArray(args)) { error(-32602, "Invalid tool arguments"); continue; }
        const name = params?.name, keys = Object.keys(args);
        let valid = false;
        if (name === "board_send") valid = keys.length === 2 && typeof args.id === "string" && ID.test(args.id) && typeof args.text === "string" && !!args.text.trim() && args.text.length <= 24000;
        else if (name === "board_receive") valid = keys.length === 0;
        else if (name === "chat_read") valid = keys.every(k => k === "limit" || k === "since") && (args.limit === undefined || (Number.isInteger(args.limit) && args.limit >= 1 && args.limit <= 100)) && (args.since === undefined || (typeof args.since === "string" && !!args.since.trim() && args.since.length <= 100));
        else if (name === "chat_post") {
          const toOk = args.to === undefined || (Array.isArray(args.to) && args.to.length >= 1 && args.to.length <= 10 && args.to.every(x => typeof x === "string" && ID.test(x)));
          const prioOk = args.priority === undefined || typeof args.priority === "boolean";
          valid = keys.every(k => k === "text" || k === "to" || k === "priority") && typeof args.text === "string" && !!args.text.trim() && args.text.length <= 8000 && toOk && prioOk && !(args.priority === true && !args.to?.length);
        }
        if (!valid) { error(-32602, "Unknown tool or invalid arguments"); continue; }
        if (inflight.size >= MAX_INFLIGHT) { send({ id, result: { isError: true, content: [{ type: "text", text: "Too many concurrent board requests in flight." }] } }); continue; }
        const run = (async () => {
          try {
            const bound = session();
            if (!bound) throw new Error("This messaging server is no longer bound to the card's session.");
            if (name === "chat_read") {
              const msgs = readChatLog(repo, { limit: args.limit ?? 30, since: args.since });
              send({ id, result: { isError: false, content: [{ type: "text", text: JSON.stringify(msgs) }] } });
              return;
            }
            const body = name === "board_send" ? { op: "send", id: args.id, text: args.text }
              : name === "board_receive" ? { op: "receive" }
              : { op: "chat-post", text: args.text.trim(), ...(args.to?.length ? { targets: [...new Set(args.to)] } : {}), ...(args.priority ? { priority: true } : {}) };
            const caller = env.ENTOMATICAL_TASK ? { ...env, CLAUDE_CODE_SESSION_ID: undefined, CODEX_THREAD_ID: undefined, ENTOMATICAL_SESSION: bound } : env;
            const reply = await submitRequest(repo, body, caller, io.timeoutMs);
            const okText = name === "board_receive" ? JSON.stringify(reply.messages ?? []) : reply.note;
            send({ id, result: { isError: !!(reply.error || reply.noAnswer || reply.uncertain), content: [{ type: "text", text: reply.noAnswer ? `no answer yet: ${reply.error}` : reply.uncertain ? `uncertain: ${reply.error ?? "whether the request took effect is uncertain"}` : reply.error ?? okText }] } });
          } catch (e) { send({ id, result: { isError: true, content: [{ type: "text", text: e.message }] } }); }
        })();
        inflight.add(run); void run.finally(() => inflight.delete(run));
      } else error(-32601, "Unknown method");
    }
  } finally {
    closed = true; clearTimeout(wake); try { watcher?.close(); } catch { /* closing */ }
    lines.close(); await Promise.allSettled([...inflight]);
    if (!io.input) process.stdout.off("error", onStdoutError);
  }
  return 0;
}

// ---- Phase 3: governed runs (src/orchestrator.ts governedRootOf, allowanceOf; the host writes .entomatical/governed/<root>.json) ----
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
function governedCtx(repo, env) {
  const tasks = readTasks(repo), me = tasks.find((t) => t.id === env.ENTOMATICAL_TASK), root = me && governedRoot(tasks, me.id);
  return { root, allowance: root && (me.governed ? me.governed.delegation : me.delegation) };
}
function profileCatalog(repo, env) {
  const { root, allowance } = governedCtx(repo, env);
  if (!root) return {};
  const summary = (ref) => { const s = root.governed.profiles[ref]; return !s ? { ref, missing: true } : s.mode === "provider-defaults" ? { ref, name: "Provider defaults", providers: "all", items: "inherited" }
    : { ref, name: s.snapshot.name, description: s.snapshot.description, providers: Object.keys(s.snapshot.variants), items: Object.fromEntries(Object.entries(s.snapshot.variants).map(([p, v]) => [p, v.items.length])) }; };
  return { governed: { root: root.id, limits: root.governed.limits, ...(allowance ? { delegate: allowance.allowed.map(summary), defaultChild: allowance.defaultChild ?? null, depth: allowance.depth } : { delegate: [], note: "a worker opens no cards" }) } };
}
function profileManifest(repo, env, ref) {
  const { root, allowance } = governedCtx(repo, env);
  if (!root) throw new Error("capabilities --profile: this card is not in a governed run.");
  const hit = allowance && allowance.allowed.find((a) => a === ref || a.split("@")[0] === ref);
  if (!hit) throw new Error(`capabilities --profile: ${ref} is not one you may delegate.`);
  return { ref: hit, profile: root.governed.profiles[hit] };
}
function overview(repo, argv, io) {
  const tasks = readTasks(repo), arg = argv[1] && !argv[1].startsWith("--") ? argv[1] : "self";
  const id = arg === "self" ? io.env.ENTOMATICAL_TASK : arg, root = id && governedRoot(tasks, id);
  if (!root) throw new Error(`overview: ${id || "this session"} is not in a governed run.`);
  let snap; try { snap = readJson(path.join(repo, ".entomatical", "governed", `${root.id}.json`)); } catch { throw new Error("overview: no snapshot yet; open the owning window."); }
  const sinceArg = opt(argv, "--since");
  if (sinceArg === undefined) { io.write(JSON.stringify({ ...snap, cursor: snap.overview.seq }, null, 2) + "\n"); return 0; }
  const since = intOpt(sinceArg, "--since must be a whole number (the cursor of your last overview)", 0);
  let events = []; try { events = fs.readFileSync(path.join(repo, ".entomatical", "governed", `${root.id}.events.jsonl`), "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); } catch { /* none yet */ }
  const first = events.length ? events[0].seq : snap.overview.seq + 1;
  if (since < first - 1) { io.write(JSON.stringify({ expired: true, note: "events before your cursor were compacted; rebuild from this snapshot", ...snap, cursor: snap.overview.seq }, null, 2) + "\n"); return 0; }
  const delta = events.filter((e) => e.seq > since);
  io.write(JSON.stringify({ cursor: delta.length ? delta.at(-1).seq : since, events: delta, ...(delta.length ? { overview: snap.overview } : {}) }, null, 2) + "\n");
  return 0;
}
function reloadWindows(io) {
  const file = path.join(io.home ?? require("os").homedir(), ".entomatical", "reload-request.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ at: Date.now(), by: io.env.ENTOMATICAL_TASK || "terminal" }) + "\n");
  io.write("Asked every Entomatical window to reload (each one does within about 2 s). Sessions in those windows end; resume them afterwards.\n");
  return 0;
}
// ---- F181: Done-card index & search ----
const INDEX_CAPS = { title: 200, prompt: 4000, last: 1500, files: 80, ids: 40 };
const indexFile = (dir) => path.join(dir, "index", "cards.jsonl");
const backfillFile = (dir) => path.join(dir, "index", "backfill.jsonl");
const backfillReady = (dir) => fs.existsSync(backfillFile(dir));
const STOP_WORDS = new Set(("a about after again all also am an and any are as at be because been before being both but by can could did do does done each "
  + "few for from get had has have he her here him his how i if in into is it its just kind let like make maybe me more most much my need no not now of "
  + "off ok okay on once only or other our out over own please same she should so some still such than that the their them then there these they thing "
  + "things this those to too uh um under until up us use very want was we were what when where which while who why will with would yeah yes you your").split(" "));
function stem(w) {
  if (/^\d+$/.test(w)) return w;
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 4 && /(?:[sxz]|ch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  return w.length > 4 && w.endsWith("e") ? w.slice(0, -1) : w;
}
function wordPairs(text) {
  const out = [];
  for (const raw of String(text || "").match(/[A-Za-z0-9]+/g) || []) {
    const parts = raw.split(/(?<=[a-z0-9])(?=[A-Z])/);
    for (const p of parts.length > 1 ? [raw, ...parts] : parts) { const w = p.toLowerCase(); if (w.length > 1 && !STOP_WORDS.has(w)) out.push([stem(w), w]); }
  }
  return out;
}
const indexWords = (text) => wordPairs(text).map((p) => p[0]);
const refsIn = (text) => [...new Set(String(text || "").match(/\b[A-Z]{1,5}-?\d{1,4}\b/g) || [])];
const clipText = (s, n) => { s = typeof s === "string" ? s : ""; return s.length > n ? `${s.slice(0, n)}…` : s; };
const EDIT_EVENT_RE = /"tool_name":\s*"(?:Edit|Write|MultiEdit|NotebookEdit|apply_patch|edit_file|write_file)"/;
function eventFacts(file) {
  let text; try { text = fs.readFileSync(file, "utf8"); } catch { return {}; }
  const parse = (l) => { try { return JSON.parse(l); } catch { return undefined; } }, lines = text.split("\n"), files = new Set();
  let start, last;
  for (const l of lines) {
    if (start === undefined && l) { const t = parse(l)?.t; if (typeof t === "number") start = t; }
    if (!EDIT_EVENT_RE.test(l)) continue;
    const e = parse(l), m = typeof e?.desc === "string" ? /^[A-Za-z0-9_.-]+\s+(.+)$/.exec(e.desc.trim()) : null;
    if (!m || m[1].endsWith("…")) continue;
    let p = m[1].trim().replace(/\\/g, "/");
    const cwd = typeof e.cwd === "string" ? e.cwd.replace(/\\/g, "/").replace(/\/+$/, "") : "";
    if (cwd && p.toLowerCase().startsWith(`${cwd.toLowerCase()}/`)) p = p.slice(cwd.length + 1);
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
function cardRow(task, facts = {}) {
  const last = typeof facts.last === "string" ? facts.last.trim() : "";
  return {
    id: task.id, title: clipText(task.title, INDEX_CAPS.title), prompt: clipText(task.prompt, INDEX_CAPS.prompt),
    outcome: task.discarded ? "discarded" : task.merged ? "merged" : "done",
    doneAt: facts.doneAt || task.statusAt || task.updatedAt || new Date().toISOString(),
    ...(task.provider ? { provider: task.provider } : {}), ...(facts.commit ? { commit: facts.commit } : {}),
    files: [...new Set(facts.files || [])].slice(0, INDEX_CAPS.files),
    ids: refsIn(`${task.title}\n${task.prompt}\n${last}`).slice(0, INDEX_CAPS.ids),
    ...(last ? { last: clipText(last, INDEX_CAPS.last) } : {}), ...(facts.src ? { src: facts.src } : {}),
  };
}
function readIndexLines(file) {
  let text; try { text = fs.readFileSync(file, "utf8"); } catch (error) { if (error.code === "ENOENT") return undefined; throw error; }
  const rows = new Map();
  for (const l of text.split("\n")) {
    if (!l) continue;
    try {
      const r = JSON.parse(l);
      if (typeof r?.id !== "string" || !Array.isArray(r.files)) continue;
      if (r.ids === undefined) r.ids = refsIn([r.title, r.prompt, r.last].filter(Boolean).join("\n"));
      if (!Array.isArray(r.ids)) continue;
      rows.delete(r.id); rows.set(r.id, r);
    } catch { /* torn line */ }
  }
  return rows;
}
function readIndex(dir) {
  const rebuilt = readIndexLines(backfillFile(dir)), rows = rebuilt ?? new Map();
  for (const [id, row] of readIndexLines(indexFile(dir)) || []) {
    if (rebuilt && row.src === "backfill") continue;
    rows.delete(id); rows.set(id, row);
  }
  return rebuilt ? [...rows.values()].sort((a, b) => String(a.doneAt).localeCompare(String(b.doneAt))) : [...rows.values()];
}
function indexCard(dir, task, rec = {}) {
  const facts = eventFacts(rec.events || path.join(dir, "events", `${task.id}.jsonl`));
  const row = cardRow(task, { commit: rec.commit, files: rec.files ?? facts.files, last: facts.last || rec.last, doneAt: new Date().toISOString() });
  fs.mkdirSync(path.dirname(indexFile(dir)), { recursive: true });
  fs.appendFileSync(indexFile(dir), `\n${JSON.stringify(row)}\n`);
  return row;
}
function searchCards(rows, query, opts = {}) {
  const n = opts.n ?? 5, near = opts.near ?? 0.5, K1 = 1.2, B = opts.lengthWeight ?? 0.75, REF_WEIGHT = 4, FILE_WEIGHT = 2, TITLE_WEIGHT = 1;
  const written = new Map(), asked = wordPairs(query), after = new Map();
  for (const [s, w] of asked) if (!written.has(s)) written.set(s, w);
  for (let i = 1; i < asked.length; i++) { const a = asked[i - 1][0], s = asked[i][0]; if (a !== s) after.set(a, (after.get(a) || new Set()).add(s)); }
  const docs = rows.filter((r) => r && typeof r.id === "string" && r.id !== opts.exclude).map((row) => {
    const tf = new Map(), pairs = new Set(); let len = 0;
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
  const count = (has) => docs.reduce((c, d) => c + (has(d) ? 1 : 0), 0), idf = (df) => Math.log(1 + (N - df + 0.5) / (df + 0.5));
  const together = new Map();
  for (const [a, next] of after) for (const s of next) { const k = `${a} ${s}`; together.set(k, idf(count((d) => d.pairs.has(k)))); }
  const words = [...written.keys()].map((w) => { const df = count((d) => d.tf.has(w)); return { w, df, idf: idf(df) }; }).filter((x) => x.df);
  const refs = refsIn(query).map((r) => ({ r, idf: idf(count((d) => d.refs.has(r))) }));
  const named = new Set(String(query || "").toLowerCase().match(/\b[0-9a-f]{6}\b/g) || []);
  const files = [...new Set(opts.files || [])].map((f) => ({ f, idf: idf(count((d) => d.files.has(f))) }));
  const hits = [];
  for (const d of docs) {
    let score = 0, said = 0;
    const matched = [], sharedRefs = [], sharedFiles = [];
    for (const x of words) {
      const tf = d.tf.get(x.w);
      if (!tf) continue;
      score += x.idf * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * d.len / avg)) + (d.title.has(x.w) ? TITLE_WEIGHT * x.idf : 0);
      matched.push(written.get(x.w)); said += x.idf;
    }
    for (const [k, rare] of together) if (d.pairs.has(k)) score += rare;
    const wordScore = score;
    for (const x of refs) if (d.refs.has(x.r)) { score += REF_WEIGHT * x.idf; sharedRefs.push(x.r); }
    const byName = named.has(d.row.id);
    if (byName) { score += REF_WEIGHT * idf(1); sharedRefs.push(d.row.id); }
    for (const x of files) if (d.files.has(x.f)) { score += FILE_WEIGHT * x.idf; sharedFiles.push(x.f); }
    if (score > 0) hits.push({ row: d.row, score, wordScore, said, byName, words: matched, ids: sharedRefs, files: sharedFiles });
  }
  const best = hits.reduce((m, h) => Math.max(m, h.wordScore), 0), need = Math.min(2, written.size), enough = Math.min(2, idf(1)), floor = (opts.floor || 0) * idf(1);
  return hits
    .filter((h) => h.ids.length || h.files.length || (h.said >= enough && h.words.length >= need && h.wordScore >= near * best && h.wordScore >= floor))
    .sort((a, b) => b.byName - a.byName || b.score - a.score || String(b.row.doneAt).localeCompare(String(a.row.doneAt)))
    .slice(0, n)
    .map(({ wordScore, said, byName, ...h }) => ({ ...h, score: Math.round(h.score * 100) / 100 }));
}
async function rebuildIndex(repo, dir, opts = {}) {
  const { execFile } = require("child_process");
  const git = (args) => new Promise((resolve, reject) => execFile("git", ["-C", repo, ...args], { maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (e, out) => e ? reject(e) : resolve(String(out))));
  const tasks = opts.tasks ?? readTasks(repo, !backfillReady(dir) && !fs.existsSync(indexFile(dir)));
  const done = tasks.filter((t) => t && typeof t.id === "string" && t.status === "done" && !(t.adopted && t.ended));
  const counts = { cards: 0, fromEvents: 0, fromGit: 0, noFiles: 0, kept: 0 }, rows = new Map();
  for (const r of readIndex(dir)) if (r.src !== "backfill") { rows.set(r.id, r); counts.kept++; }
  const needScan = done.filter((t) => !rows.has(t.id)), merges = new Map();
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
  const out = [...rows.values()].filter((r) => r.src === "backfill").sort((a, b) => String(a.doneAt).localeCompare(String(b.doneAt)));
  fs.mkdirSync(path.dirname(indexFile(dir)), { recursive: true });
  atomicWriteSync(backfillFile(dir), out.map((r) => `${JSON.stringify(r)}\n`).join(""), 5, true);
  fs.closeSync(fs.openSync(indexFile(dir), "a"));
  const current = readIndex(dir);
  counts.cards = current.length; counts.kept = current.filter((r) => r.src !== "backfill").length;
  return counts;
}
const rebuiltText = (c) => `Indexed ${c.cards} Done cards: ${c.fromEvents} with files from their events, ${c.fromGit} with files from git, ${c.noFiles} with no files found${c.kept ? `, ${c.kept} lines written at Done kept as they were` : ""}.`;
function handoffRows(repo) {
  const dir = path.join(repo, "docs", "handoffs");
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const entry of entries.filter((e) => e.isFile() && /\.md$/i.test(e.name)).slice(0, 200)) {
    const full = path.join(dir, entry.name);
    let st, text; try { st = fs.statSync(full); if (st.size > 256 * 1024) continue; text = fs.readFileSync(full, "utf8"); } catch { continue; }
    const rel = `docs/handoffs/${entry.name}`, stemName = entry.name.replace(/\.md$/i, ""), lines = text.split(/\r?\n/);
    let fence = false, title = "", promptStart = -1, promptLevel = 0, promptEnd = lines.length;
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      if (/^\s*(?:```|~~~)/.test(raw)) { fence = !fence; continue; }
      if (fence) continue;
      const head = /^(#{1,6})\s+(.+?)\s*$/.exec(raw);
      if (!head) continue;
      const level = head[1].length;
      if (!title && level === 1) title = head[2].trim();
      if (promptStart < 0 && (level === 2 || level === 3) && /^handoff\s+prompt$/i.test(head[2].trim())) { promptLevel = level; promptStart = i + 1; }
      else if (promptStart >= 0 && promptEnd === lines.length && level <= promptLevel) promptEnd = i;
    }
    let promptText = "";
    if (promptStart >= 0) {
      let block = lines.slice(promptStart, promptEnd);
      while (block.length && !block[0].trim()) block.shift();
      while (block.length && !block[block.length - 1].trim()) block.pop();
      if (block.length >= 2 && /^\s*```/.test(block[0]) && /^\s*```\s*$/.test(block[block.length - 1])) block = block.slice(1, -1);
      promptText = block.join("\n").trim();
    }
    const files = [rel], seen = new Set([rel]);
    const pushPath = (raw) => {
      const c = String(raw || "").trim().replace(/^<|>$/g, "").replace(/#.*$/, "").replace(/^\.\//, "");
      if (!c || /^(?:https?:|mailto:|data:|file:|#)/i.test(raw) || seen.has(c)) return;
      seen.add(c); files.push(c);
    };
    for (const m of text.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) pushPath(m[1]);
    for (const m of text.matchAll(/`([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.[A-Za-z0-9]+)`/g)) pushPath(m[1]);
    const summaryLine = lines.find((l) => l.trim() && !l.trim().startsWith("#") && !l.trim().startsWith("<!--") && !/^\s*(?:```|~~~)/.test(l)) || "";
    const dateMatch = /^(\d{4}-\d{2}-\d{2})/.exec(entry.name);
    out.push({ id: `handoff:${stemName}`, title: clipText(title || stemName.replace(/[-_]+/g, " "), INDEX_CAPS.title),
      prompt: clipText(promptText || text, INDEX_CAPS.prompt), outcome: "handoff", doneAt: dateMatch ? `${dateMatch[1]}T00:00:00.000Z` : st.mtime.toISOString(),
      files: files.slice(0, INDEX_CAPS.files), ids: refsIn(`${title}\n${text}`).slice(0, INDEX_CAPS.ids),
      ...(summaryLine ? { last: clipText(summaryLine.trim(), 600) } : {}), kind: "handoff", path: rel });
  }
  return out;
}
function hitText(h, i) {
  const r = h.row, more = r.files.length > 6 ? ` (+${r.files.length - 6} more)` : "";
  const why = [...h.ids, ...h.files.map((f) => `shares ${f}`), ...h.words].slice(0, 8).join(", ");
  const head = r.kind === "handoff" ? `(handoff ${r.path || r.id}, ${String(r.doneAt).slice(0, 10)})` : `(card ${r.id}, ${r.outcome} ${String(r.doneAt).slice(0, 10)})`;
  return [
    `${i + 1}. "${r.title}" ${head}${why ? `  matched: ${why}` : ""}`,
    ...(r.files.length ? [`   ${r.kind === "handoff" ? "files" : "changed"}: ${r.files.slice(0, 6).join(", ")}${more}`] : []),
    ...(r.kind !== "handoff" && r.commit ? [`   commit: ${r.commit.slice(0, 10)}  (its own commits: git log --first-parent --no-merges -15 ${r.commit.slice(0, 10)})`] : []),
    ...(r.last ? [`   ${r.kind === "handoff" ? "summary" : "ended"}: ${clipText(r.last.replace(/\s+/g, " "), 240)}`] : []),
  ].join("\n");
}
// ---- F198: feature file ----
const FEATURE_FILES = ["docs/FEATURE-FILE.md", "FEATURE-FILE.md"], FEATURE_PHASES = ["Now", "Next", "Later"];
const FEATURE_FIELDS = ["id", "result", "why", "asked", "scope", "leave out", "start at", "needs", "size", "questions", "done when"];
const FEATURE_SIZES = ["one card", "several cards"], FEATURE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const findFeatureFile = (dir) => FEATURE_FILES.find((f) => fs.existsSync(path.join(dir, f)));
function parseFeatureFile(text) {
  const sections = [], problems = [];
  const say = (line, message, section) => { problems.push({ line, message }); section?.problems.push(message); };
  let phase, cur, key, fenced = false;
  String(text).replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, "")).split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    if (/^\s*```/.test(raw)) { fenced = !fenced; return; }
    if (fenced) return;
    const head = /^(#{1,6})\s+(.+?)\s*$/.exec(raw);
    if (head) {
      cur = key = undefined;
      if (head[1] === "##") { phase = FEATURE_PHASES.find((p) => p === head[2]); if (!phase) say(line, `"${head[2]}" is not a phase. The phases are ${FEATURE_PHASES.join(", ")}.`); }
      else if (head[1] === "###") { sections.push(cur = { name: head[2], phase: phase ?? "", line, fields: {}, body: [], problems: [] }); if (!phase) say(line, `"${cur.name}" stands under no phase (${FEATURE_PHASES.join(", ")}).`, cur); }
      return;
    }
    if (!cur || !raw.trim()) return;
    cur.body.push(raw.trimEnd());
    const field = /^- ([A-Za-z][A-Za-z ]*):(?:\s+(.*))?$/.exec(raw), item = /^\s+[-*] (.+)$/.exec(raw);
    if (field) {
      key = field[1].toLowerCase();
      if (!FEATURE_FIELDS.includes(key)) { say(line, `"${cur.name}" has a field the format does not have: "${field[1]}".`, cur); key = undefined; return; }
      if (cur.fields[key]) say(line, `"${cur.name}" has "${key}" twice.`, cur);
      cur.fields[key] = field[2]?.trim() ? [field[2].trim()] : [];
    } else if (key && item) cur.fields[key].push(item[1].trim());
    else if (key && /^\s/.test(raw)) { const items = cur.fields[key]; if (items.length) items[items.length - 1] += ` ${raw.trim()}`; else items.push(raw.trim()); }
    else if (!item) say(line, `"${cur.name}" has text outside its fields.`, cur);
  });
  const ids = new Set(sections.map((s) => s.fields.id?.[0]).filter(Boolean)), seen = new Set();
  const features = sections.map((s) => {
    const one = (k) => (s.fields[k] ?? []).join(" "), list = (k) => (s.fields[k] ?? []).filter((x) => !/^none\.?$/i.test(x));
    const bad = (message) => say(s.line, `"${s.name}" ${message}`, s), missing = FEATURE_FIELDS.filter((k) => !one(k));
    if (missing.length) bad(`is missing: ${missing.join(", ")}.`);
    const id = one("id"), needs = list("needs").flatMap((x) => x.split(",")).map((x) => x.trim()).filter(Boolean);
    if (id && !FEATURE_ID.test(id)) bad(`has the id "${id}". Use small letters, digits and hyphens.`);
    if (id && seen.has(id)) bad(`has the id "${id}", which another feature has.`);
    seen.add(id);
    for (const n of needs) if (n === id || !ids.has(n)) bad(`needs "${n}", ${n === id ? "which is itself" : "which is not in this file. Take it out if that is built, or correct the id"}.`);
    if (one("asked") && !/\b\d{4}\b/.test(one("asked"))) bad("does not say in \"asked\" who asked for it and on which date.");
    if (one("size") && !FEATURE_SIZES.includes(one("size"))) bad(`has the size "${one("size")}". Use ${FEATURE_SIZES.join(" or ")}.`);
    if (one("done when") && list("done when").length < 2) bad("needs at least two checks under \"done when\".");
    return { id, name: s.name, phase: s.phase, line: s.line, result: one("result"), why: one("why"), asked: one("asked"), scope: list("scope"), leaveOut: list("leave out"),
      startAt: one("start at"), needs: needs.filter((n) => n !== id && ids.has(n)), size: one("size"), questions: list("questions"), doneWhen: list("done when"),
      text: s.body.join("\n"), problems: s.problems };
  });
  return { features, problems: problems.sort((a, b) => a.line - b.line) };
}
function featureState(f, features) {
  if (f.problems.length) return "incomplete";
  if (f.questions.length) return f.questions.length === 1 ? "1 question to answer" : `${f.questions.length} questions to answer`;
  if (f.needs.length) return `after ${f.needs.map((n) => `"${features.find((x) => x.id === n)?.name ?? n}"`).join(" and ")}`;
  return "ready";
}
function featuresVerb(argv, io) {
  let file = argv[1] && !argv[1].startsWith("--") ? path.resolve(io.cwd, argv[1]) : undefined;
  for (let dir = path.resolve(io.cwd); !file; dir = path.dirname(dir)) {
    const found = findFeatureFile(dir);
    if (found) file = path.join(dir, found);
    else if (fs.existsSync(path.join(dir, ".git")) || path.dirname(dir) === dir) break;
  }
  if (!file || !fs.existsSync(file)) { io.write(`No feature file${file ? ` at ${file}` : ` in this checkout (${FEATURE_FILES[0]})`}. The format: ~/.entomatical/FEATURE-FILE-GUIDE.md\n`); return 1; }
  const { features, problems } = parseFeatureFile(fs.readFileSync(file, "utf8"));
  if (flag(argv, "--json")) { io.write(`${JSON.stringify({ file, features, problems }, null, 2)}\n`); return problems.length ? 1 : 0; }
  const lines = [file];
  for (const phase of [...FEATURE_PHASES, ""]) {
    const rows = features.filter((f) => f.phase === phase);
    if (rows.length) lines.push("", phase || "Under no phase", ...rows.map((f) => `  ${f.id || "(no id)"}  ${f.name}  [${featureState(f, features)}]`));
  }
  if (!features.length) lines.push("", "No features are waiting to be built.");
  lines.push("", problems.length ? `${problems.length} to fix:` : "The format is right.", ...problems.map((p) => `  line ${p.line}: ${p.message}`));
  io.write(`${lines.join("\n")}\n`);
  return problems.length ? 1 : 0;
}
const DUP_STOPWORDS = new Set("about after before board build card cards change check checks create doing done each edit entomatical extension feature file files finish from have into investigate issue just keep list make more need needs next only open plan prompt really review running session should show some start stop task tasks test tests that their them then there these they this through update using want when where which while with work working workspace write".split(" "));
function duplicateSignals(text) {
  const s = String(text || ""), ids = new Set(), paths = new Set(), words = new Set();
  for (const m of s.matchAll(/\b(?:F\d{2,4}|FR-\d+|BUG-\d+|GAP-\d+|M-\d+|ISSUE-\d+)\b/gi)) ids.add(m[0].toUpperCase());
  for (const m of s.matchAll(/(?:`|\bid:\s*)([a-z0-9]+(?:-[a-z0-9]+)+)(?:`|\b)/g)) ids.add(m[1].toLowerCase());
  for (const m of s.matchAll(/(?:^|[\s(`"'[])((?:docs|src|media|workflows|tools|hook|test)\/[A-Za-z0-9._/-]+\.[A-Za-z0-9]+|[A-Za-z0-9._-]+\.plan\.json)/g)) paths.add(m[1].replace(/\\/g, "/").toLowerCase());
  for (const m of (s.split(/\r?\n/, 1)[0] || "").toLowerCase().matchAll(/\b[a-z0-9][a-z0-9_-]{3,}\b/g)) if (!DUP_STOPWORDS.has(m[0])) words.add(m[0]);
  return { ids, paths, words };
}
function readChatLog(repo, opts = {}) {
  const file = path.join(repo, ".entomatical", "chat.jsonl");
  let raw;
  try { raw = fs.readFileSync(file, "utf8"); } catch (e) { if (e.code === "ENOENT") return []; throw e; }
  let list = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const m = JSON.parse(line);
      const toOk = m?.to === "all" || (Array.isArray(m?.to) && m.to.length > 0 && m.to.every((x) => typeof x === "string" && x.length > 0));
      if (m && typeof m.id === "string" && typeof m.at === "string" && typeof m.from === "string" && typeof m.text === "string" && toOk) {
        list.push({ ...m, fromTitle: typeof m.fromTitle === "string" && m.fromTitle ? m.fromTitle : m.from, priority: !!m.priority });
      }
    } catch { /* skip malformed line */ }
  }
  if (opts.since) {
    const idx = list.findIndex((m) => m.id === opts.since);
    if (idx >= 0) list = list.slice(idx + 1);
    else {
      const ts = Date.parse(opts.since);
      if (Number.isFinite(ts)) list = list.filter((m) => Date.parse(m.at) > ts);
    }
  }
  if (opts.targetId) {
    const id = opts.targetId;
    list = list.filter((m) => m.to === "all" || m.from === id || (Array.isArray(m.to) && m.to.includes(id)));
  }
  const limit = Math.min(Math.max(1, opts.limit ?? 100), 200);
  return list.slice(-limit);
}
function findDuplicateCards(tasks, draft, opts = {}) {
  const d = duplicateSignals([draft?.title, draft?.prompt, draft?.handoff].filter(Boolean).join("\n"));
  if (!d.ids.size && !d.paths.size && d.words.size < 3) return [];
  const hits = [];
  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (!t || t.status === "done" || t.cancelled || t.discarded || t.nativeSubagent || (opts.excludeId && t.id === opts.excludeId)) continue;
    const c = duplicateSignals([t.title, String(t.prompt || "").split(/\r?\n/, 1)[0], t.planFile].filter(Boolean).join("\n"));
    const reasons = []; let score = 0;
    const sharedIds = [...d.ids].filter((x) => c.ids.has(x));
    if (sharedIds.length) { reasons.push(sharedIds.slice(0, 3).join(", ")); score += 10 * sharedIds.length; }
    const sharedPaths = [...d.paths].filter((x) => c.paths.has(x));
    if (sharedPaths.length) { reasons.push(sharedPaths.slice(0, 2).join(", ")); score += 8 * sharedPaths.length; }
    const sharedWords = [...d.words].filter((x) => c.words.has(x)), minLen = Math.min(d.words.size, c.words.size);
    if (sharedWords.length >= 3 && minLen > 0 && sharedWords.length / minLen >= 0.5) { reasons.push(`terms: ${sharedWords.slice(0, 4).join(", ")}`); score += sharedWords.length; }
    if (score > 0) hits.push({ id: t.id, title: t.title || "(untitled)", status: t.status, score, reasons });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 3);
}
async function main(argv, io = { cwd: process.cwd(), env: process.env, write: (s) => process.stdout.write(s), written: (s) => new Promise((done, fail) => process.stdout.write(s, (e) => (e ? fail(e) : done()))) }) {
  const verb = argv[0];
  if (verb === "reload-windows") return reloadWindows(io);
  if (!verb || flag(argv, "--help") || !(READ_VERBS.has(verb) || WRITE_VERBS.has(verb) || OPERATOR_VERB_SET.has(verb))) {
    io.write(fs.readFileSync(__filename, "utf8").split("\n").filter((l) => l.startsWith("//   ")).map((l) => l.slice(5)).join("\n") + "\n");
    return !verb || flag(argv, "--help") ? 0 : 1;
  }
  if (verb === "features") return featuresVerb(argv, io);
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
        const q = r.weeklyQuota, quota = verb !== "accounts" || !q ? "" : Date.parse(q.resetsAt) <= now
          ? "  weekly reset passed, refresh Accounts" : `  weekly ${q.percentUsed}% used (read ${q.readAt}${q.resetsAt ? `, resets ${q.resetsAt}` : ""})`;
        const fiveHour = verb === "accounts" ? formatFiveHourQuota(r, io, now) : "";
        return `${r.runtime}  ${r.id || r.name}${r.newest ? ` → ${r.newest}` : ""}${r.hidden ? "  (hidden)" : ""}${r.aliases?.length ? `  aliases: ${r.aliases.join(", ")}` : ""}${r.lastSeen ? `  ${r.account}, last seen ${r.lastSeen}` : ""}${quota}${fiveHour}`;
      }).join("\n") + "\n");
      return 0;
    }
    case "list": {
      const tasks = listCards(repo), keep = filterFor(argv, io.env, tasks), live = flag(argv, "--live") ? new Set(freshCapabilities(repo).live) : null;
      const lines = listLines(repo, (r) => keep(r) && (!live || live.has(r.id) || (r.nativeSubagent && r.status === "running" && live.has(r.ownerCardId))), flag(argv, "--all"), tasks);
      io.write(lines.length ? lines.join("\n") + "\n" : "No cards.\n"); return 0;
    }
    case "show": {
      const n = intOpt(opt(argv, "--last") ?? 5, "--last must be between 1 and 1000");
      if (n > 1000) throw new Error("--last must be between 1 and 1000");
      const id = argv[1]?.startsWith("native-") ? argv[1] : resolveId(argv[1], io.env);
      io.write(showText(repo, id, now, n) + "\n"); return 0;
    }
    case "events": {
      const id = resolveId(argv[1], io.env), from = intOpt(opt(argv, "--from") ?? 0, "--from must be a non-negative integer", 0);
      let text = "", moves = "";
      try { text = fs.readFileSync(eventsFile(repo, id), "utf8"); } catch { /* none */ }
      try { moves = fs.readFileSync(path.join(repo, ".entomatical", "transfers.jsonl"), "utf8"); } catch { /* none */ }
      const transfers = moves ? moves.split("\n").filter((l) => { if (!l.includes(id)) return false; try { return JSON.parse(l).id === id; } catch { return false; } }) : [];
      const lines = [...text.split("\n").filter(Boolean), ...transfers].slice(from);
      io.write(lines.length ? lines.join("\n") + "\n" : "No events.\n"); return 0;
    }
    case "wait": {
      const me = io.env.ENTOMATICAL_TASK, rawTimeout = opt(argv, "--timeout"), sec = rawTimeout !== undefined ? Number(rawTimeout) : 600;
      if (!Number.isFinite(sec) || sec < 0) throw new Error("--timeout must be a non-negative number");
      return waitFor(repo, filterFor(argv, io.env, flag(argv, "--mine") ? readTasks(repo) : []), sec * 1000, true, io.write, undefined,
        ID.test(me || "") ? path.join(repo, ".entomatical", "wait", `${me}.json`) : undefined,
        ID.test(me || "") ? () => priorityMail(path.join(repo, ".entomatical", "notices", me), sessionOf(io.env)) : undefined);
    }
    case "index": case "search": {
      const dir = path.join(repo, ".entomatical"), ready = backfillReady(dir);
      if (verb === "index" || !ready) {
        if (verb === "index" && !flag(argv, "--rebuild") && ready) { io.write(`The index is there: ${readIndex(dir).length} cards in ${path.dirname(indexFile(dir))}. --rebuild writes it again.\n`); return 0; }
        try {
          const text = rebuiltText(await rebuildIndex(repo, dir));
          if (verb === "index") { io.write(`${text}\n`); return 0; }
          process.stderr.write(`Indexed the board's historical Done cards before searching. ${text}\n`);
        } catch (error) {
          if (verb !== "search" || !fs.existsSync(indexFile(dir))) throw error;
          process.stderr.write(`Historical refresh failed. Searching the saved index. ${error.message}\n`);
        }
      }
      const VALUE_FLAGS = new Set(["--n", "--files"]), query = argv.slice(1).filter((a, i, all) => !a.startsWith("--") && !VALUE_FLAGS.has(all[i - 1])).join(" ").trim();
      const n = intOpt(opt(argv, "--n") ?? 5, "--n must be between 1 and 50");
      if (n > 50) throw new Error("--n must be between 1 and 50");
      if (!query && !opt(argv, "--files")) throw new Error('search needs words: search "card terminal loses focus"');
      const hits = searchCards([...readIndex(dir), ...handoffRows(repo)], query, { n, files: csvOpt(opt(argv, "--files")).map((f) => f.replace(/\\/g, "/")) });
      if (flag(argv, "--json")) io.write(`${JSON.stringify(hits, null, 2)}\n`);
      else io.write(hits.length ? `${hits.map(hitText).join("\n")}\n` : `No related Done cards for: ${query}\n`);
      return 0;
    }
    case "watch": return waitFor(repo, filterFor(argv, io.env, flag(argv, "--mine") ? readTasks(repo) : []), Infinity, false, io.write);
    case "listen": if (io.written) process.stdout.on("error", () => {}); return listen(repo, io.env, io.written ?? io.write);
    case "chat": {
      const sub = argv[1];
      if (sub === "read") {
        const limit = intOpt(opt(argv, "--n") ?? 20, "--n must be between 1 and 200");
        if (limit > 200) throw new Error("--n must be between 1 and 200");
        const forArg = opt(argv, "--for"), targetId = forArg ? resolveId(forArg, io.env) : undefined;
        const msgs = readChatLog(repo, { limit, since: opt(argv, "--since"), targetId });
        if (flag(argv, "--json")) io.write(JSON.stringify(msgs, null, 2) + "\n");
        else if (!msgs.length) io.write("No chat messages.\n");
        else {
          io.write(msgs.map((m) => {
            const toLabel = m.to === "all" ? "all" : m.to.map((id) => m.toTitles?.[id] ? `${m.toTitles[id]} (${id})` : id).join(", ");
            return `[${m.at.slice(0, 19)}] ${m.fromTitle} (${m.from}) -> ${toLabel}${m.priority ? " [PRIORITY]" : ""}: ${m.text}`;
          }).join("\n") + "\n");
        }
        return 0;
      }
      if (sub === "post") {
        const text = readArgText(argv.slice(2), "--text-file", "--text");
        if (!text || !text.trim()) throw new Error("chat post needs --text-file (or --text).");
        const rawTo = opt(argv, "--to"), targets = [];
        if (rawTo && rawTo !== "all") {
          for (const part of csvOpt(rawTo)) {
            if (!ID.test(part)) throw new Error(`Not a card id: ${part}`);
            if (!targets.includes(part)) targets.push(part);
          }
        }
        const priority = flag(argv, "--priority");
        if (priority && !targets.length) throw new Error("chat post --priority requires --to <parent-card-id[,id...]> (never all).");
        const token = operatorToken(argv, io.env, io.home);
        if (token) throw new Error(`From the user's terminal: ${OPERATOR_VERBS.filter((v) => v !== "handoff").join(", ")}. chat post needs a card's session (ENTOMATICAL_TASK).`);
        const result = await submitRequest(repo, { op: "chat-post", text: text.trim(), ...(targets.length ? { targets } : {}), ...(priority ? { priority: true } : {}) }, io.env, io.timeoutMs);
        if (result.noAnswer) { io.write(`no answer yet: ${result.error}\n`); return 2; }
        if (result.uncertain) { io.write(`uncertain: ${result.error ?? "whether the request took effect is uncertain"}\n`); return 2; }
        if (result.error) { io.write(`refused: ${result.error}\n`); return 1; }
        io.write(`${result.id ? result.id : "ok"}${result.note ? `  ${result.note}` : ""}\n`);
        return 0;
      }
      throw new Error("chat needs `read` or `post`.");
    }
    default: {
      let dupHits = [];
      if (verb === "add" || verb === "new-task") {
        try { dupHits = findDuplicateCards(readTasks(repo), { title: opt(argv, "--title") || "", prompt: readArgText(argv, "--prompt-file", "--prompt") || "", handoff: opt(argv, "--handoff") || "" }); } catch { /* advisory */ }
      }
      const result = await writeVerb(argv, repo, io.env, io.timeoutMs, io.home);
      if (dupHits.length && !result.error) {
        const errOut = io.err ?? ((s) => process.stderr.write(s));
        for (const h of dupHits) errOut(`Warning: overlaps active card ${h.id} ("${h.title}", ${h.status}) on ${h.reasons.join("; ")}.\n`);
      }
      if (verb === "add" && flag(argv, "--json")) { io.write(JSON.stringify(result) + "\n"); return result.noAnswer || result.uncertain ? 2 : result.error || result.launchError ? 1 : 0; }
      if (result.noAnswer) { io.write(`no answer yet: ${result.error}\n`); return 2; }
      if (result.uncertain) { io.write(`uncertain: ${result.error ?? "whether the request took effect is uncertain"}\n`); return 2; }
      if (result.error) { io.write(`refused: ${result.error}\n`); return 1; }
      if (verb === "screen") { io.write(`${result.text ?? ""}\n-- ${result.live ? "live" : "ended"}, ${result.cols}x${result.rows}; the user last typed here: ${result.userInputAt ?? "never"}\n`); return 0; }
      if (verb === "receive") { io.write(JSON.stringify(result.messages || [], null, 2) + "\n"); return 0; }
      if (verb === "readiness") { io.write(JSON.stringify(result.readiness, null, 2) + "\n"); return 0; }
      if (verb === "council") { io.write(JSON.stringify(result.council ?? result, null, 2) + "\n"); return 0; }
      if (verb === "read") { io.write((result.text ?? JSON.stringify(result.packet ?? result, null, 2)) + "\n"); return 0; }
      io.write(`${result.id ? result.id : "ok"}${result.note ? `  ${result.note}` : ""}\n`); return result.launchError ? 1 : 0;
    }
  }
}
module.exports = { findRepo, readStatus, latest, listLines, showText, waitFor, listen, request, main,
  indexFile, backfillReady, indexWords, refsIn, eventFacts, cardRow, readIndex, indexCard, searchCards, rebuildIndex, handoffRows,
  findFeatureFile, parseFeatureFile, featureState, findDuplicateCards };
if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { process.stderr.write(`${e.message}\n`); process.exitCode = 1; });
