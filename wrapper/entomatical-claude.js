#!/usr/bin/env node
// Entomatical panel wrapper for the Claude Code extension (user setting claudeCode.claudeProcessWrapper), on Linux and Windows.
// The extension runs: entomatical-claude <path to claude> <cli args...>
// On Linux this file is the wrapper. On Windows the setting names entomatical-claude.exe (wrapper/launcher.cs), which starts
// this file with node, because Windows cannot start a .js file as a program.
//
// Every call passes straight through, except a chat session (stream-json) that Entomatical asked for:
// Entomatical writes <repo>/.entomatical/launch/pending.txt just before it opens a new Claude panel, and
// <repo>/.entomatical/launch/<session id>.txt for later resumes. Each file starts with three lines: the task's worktree, its
// account config folder (empty = ~/.claude) and its hooks settings file (which also carries the task's model and effort).
// That session runs in the worktree, with CLAUDE_CONFIG_DIR set (or cleared for the main account) and
// --settings <hooks file> added. pending.txt adds the first-prompt file and the session name (--name). With a first prompt and
// no name, the panel is told the title Claude generates, so its tab shows it (transcriptTitle below).
// A sixth line can set the Linux scope's memory limit for either kind of start.
// pending.txt is taken only when its seventh line names the one-time key the board made for it in ~/.entomatical/launch-keys
// (launchKey below); the key is deleted with the claim. A window that still runs a build from before 4 December 2026 writes no
// key, so its panel starts are not taken until that window is reloaded.
// An eighth line "account" (either kind of start) says the card has an account: ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN and
// CLAUDE_CODE_OAUTH_TOKEN are then removed from the session's environment, so it runs on that account's own sign-in.
// It never reads or touches login data.
//
// The wrapper that claudeCode.claudeProcessWrapper named before Entomatical took the setting (for example a memory-cap
// launcher) is kept: its path is in ~/.entomatical/inner-wrapper, and claude is started through it.
// Ending claude with the wrapper: on Windows the launcher's kill-on-close job does it. Elsewhere claude runs in its own
// process group; a signal that ends the wrapper, or VSCodium closing its end of stdout, is passed to that group (SIGKILL 3 s
// later, and again when claude ends, for a tool child that ignored it), and claude also ends when its stdin closes.
// shortcut: a child that starts its own process group outlives a SIGKILLed wrapper; kill the group or cgroup by hand if
// that ever matters.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
let _crypto, _StringDecoder, _waitBuf, _tmpSeq = 0;
const getCrypto = () => (_crypto ??= require("crypto"));
const waitMs = (ms) => Atomics.wait((_waitBuf ??= new Int32Array(new SharedArrayBuffer(4))), 0, 0, ms);

const WIN = process.platform === "win32";
const LINE_CAP = 1 << 20; // longest stdout line scanned for usage readings
const SESSION_ID = /^[0-9a-fA-F-]{8,64}$/;
const LAUNCH_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const NL_RE = /\r?\n/;
const MEM_LIMIT_RE = /^[1-9][0-9]*[MG]$/;
const JSON_EXT_RE = /\.json$/;
const TRAILING_SEP_RE = /[\\/]+$/;
const SAFE_KEY_RE = /[^A-Za-z0-9_.@-]/g;
const ACCOUNT_CRED_KEYS = new Set(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]);
const OPERATOR_CRED_KEY = "ENTOMATICAL_OPERATOR_TOKEN";
const SENSITIVE_ARG_FLAG = /^--?(?:.*(?:token|secret|key|passw(?:or)?d|auth|credential|cookie).*)$/i;
const SENSITIVE_ARG_KV = /^(--?[A-Za-z0-9_.-]*(?:token|secret|key|passw(?:or)?d|auth|credential|cookie)[A-Za-z0-9_.-]*=)(.*)$/i;
const SENSITIVE_ARG_VALUE = /\b(?:Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}|\b(?:sk-[A-Za-z0-9_-]{8,}|xai-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[abprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b|(?<![A-Za-z0-9_/:])(?:[12]\/\d{6,}(?:\/\d{6,})?:[A-Za-z0-9_-]{16,}|0\/[0-9a-f]{32})\b/gi;
// Non-chat CLI subcommands/flags that never carry stream-json traffic: pass straight through with stdio: "inherit".
const PASSTHROUGH_ARGS = new Set(["--version", "-v", "--help", "-h", "auth", "login", "logout", "doctor", "mcp", "config", "update", "install", "setup-token", "plugin"]);

function isSymlink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function redactArgs(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    const kv = SENSITIVE_ARG_KV.exec(a);
    if (kv) {
      out.push(`${kv[1]}[redacted]`);
    } else if (SENSITIVE_ARG_FLAG.test(a) && i + 1 < args.length && !String(args[i + 1]).startsWith("-")) {
      out.push(a, "[redacted]");
      i++;
    } else {
      out.push(a
        .replace(/\b(https?:\/\/)([^\s/@:]+:[^\s/@]+)@/gi, "$1[redacted]@")
        .replace(SENSITIVE_ARG_VALUE, "[redacted]"));
    }
  }
  return out;
}

function stripOperatorToken(env) {
  for (const k of Object.keys(env)) if (k.toUpperCase() === OPERATOR_CRED_KEY) delete env[k];
}

function safePromptFile(dir, candidate) {
  if (!candidate) return undefined;
  let realDir, resolved, st, realFile;
  try {
    realDir = fs.realpathSync(dir);
    resolved = path.resolve(dir, candidate);
    st = retry(() => fs.lstatSync(resolved));
  } catch {
    return undefined;
  }
  if (!st.isFile() || st.isSymbolicLink()) return undefined;
  try {
    realFile = fs.realpathSync(resolved);
  } catch {
    return undefined;
  }
  const rel = path.relative(WIN ? realDir.toLowerCase() : realDir, WIN ? realFile.toLowerCase() : realFile);
  if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || rel.startsWith("../") || path.isAbsolute(rel)) return undefined;
  return resolved;
}

// <tmp>/entomatical-wrapper.log: one line per decision, to diagnose launches. Past 1 MB it becomes .log.1 and a new one starts.
function log(line) {
  const file = path.join(os.tmpdir(), "entomatical-wrapper.log");
  const rotated = `${file}.1`;
  if (isSymlink(file) || isSymlink(rotated)) return;
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink()) return;
    if (st.size > 1 << 20) fs.renameSync(file, rotated);
  } catch {
    // no log yet
  }
  try {
    if (isSymlink(file)) return;
    fs.appendFileSync(file, `${new Date().toISOString()} [${process.pid}] ${line}\n`, { mode: 0o600 }); // it names folders and args
  } catch {
    // unwritable: launches still go ahead
  }
}

/** fn(), retried for up to half a second while Windows antivirus holds a just-written file (EPERM, EBUSY). */
function retry(fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (e) {
      if (attempt >= 10 || (e.code !== "EPERM" && e.code !== "EBUSY" && e.code !== "EACCES")) throw e;
      waitMs(50);
    }
  }
}

function resumeId(args) {
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--resume=")) return args[i].slice("--resume=".length);
    if (args[i] === "--resume" && i + 1 < args.length) return args[i + 1];
  }
  return undefined;
}

function findLaunchDir(from) {
  for (let d = path.resolve(from); ; d = path.dirname(d)) {
    const launch = path.join(d, ".entomatical", "launch");
    try {
      if (fs.statSync(launch).isDirectory()) return launch;
    } catch {
      // not here
    }
    // The workspace's .entomatical/tmp (src/workspace.ts) is the top of its temporary folders: never the real board's launch folder.
    if (path.dirname(d) === d || fs.existsSync(path.join(d, "ENTOMATICAL-TEMP-ROOT"))) return undefined;
  }
}

/**
 * Audit of 4 December 2026, finding 2 (plus residual): a repository can commit .entomatical/launch/pending.txt, a resume file
 * (<session>.txt), or a strict-profile file (<card>.strict.json). The board makes a key file in ~/.entomatical/launch-keys, outside
 * every repository, and names it in the launch file (line 7 for .txt, `key` for .strict.json).
 * Returns that key file when `name` is a plain file name of a regular file there and its recorded kind/digest (when present) matches.
 */
function launchKey(name, kind, payload) {
  if (typeof name !== "string" || !LAUNCH_KEY_RE.test(name)) return undefined;
  const file = path.join(os.homedir(), ".entomatical", "launch-keys", name);
  try {
    if (!fs.lstatSync(file).isFile()) return undefined;
    const raw = fs.readFileSync(file, "utf8").trim();
    if (!raw) return file; // legacy/test empty key file (still outside every repository)
    if (kind === "pending") return raw === "pending" ? file : undefined;
    if (kind === "resume" || kind === "strict") {
      if (typeof payload !== "string") return undefined;
      const expected = `${kind}:${getCrypto().createHash("sha256").update(payload, "utf8").digest("hex")}`;
      return raw === expected ? file : undefined;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** Applies a launch file if one matches (changes run.cwd, run.env, args); returns the task's first prompt for a new session. */
function apply(args, run) {
  if (!args.some((a) => a === "stream-json" || a.startsWith("--input-format"))) return undefined; // not a chat session
  // Claude Code's config-cache probe (its spawnConfigProbe sets CLAUDE_CODE_CONFIG_PROBE=1) is a stream-json session that ends
  // within seconds. Seen on Windows, 31 October 2026 (extension 2.1.314): "Use panel" at a first Start made it run, it took
  // pending.txt, and the task's own panel opened a blank chat. It is never a board task, so it takes no launch file.
  if (run.env.CLAUDE_CODE_CONFIG_PROBE) return void log("config probe: no launch file");
  const dir = findLaunchDir(run.cwd);
  if (!dir) return undefined;
  sweepStaleStrictMcp(dir);

  let launch;
  let claimed = false;
  const resume = resumeId(args);
  if (resume !== undefined) {
    const file = path.join(dir, `${resume}.txt`);
    if (SESSION_ID.test(resume) && fs.existsSync(file)) {
      let text;
      try {
        text = retry(() => fs.readFileSync(file, "utf8"));
      } catch {
        text = undefined;
      }
      if (text !== undefined && launchKey(text.split(NL_RE)[6], "resume", text)) launch = file;
      else if (text !== undefined) log(`${resume}.txt names no launch key of this machine's board on its line 7: left alone`);
    }
  } else {
    // A new chat or test run started inside a task worktree (<repo>/.entomatical/wt/<id>) walks up to the main repo's launch
    // folder; that pending.txt is another card's start (reproduced 4 November 2026: it took that card's prompt and name).
    const inside = path.relative(path.dirname(dir), path.resolve(run.cwd));
    if (inside !== ".." && !inside.startsWith(".." + path.sep) && !inside.startsWith("../") && !path.isAbsolute(inside)) return void log(`cwd ${run.cwd} is inside ${path.dirname(dir)}: no launch file for a new session`);
    const pending = path.join(dir, "pending.txt");
    let fresh = false;
    try {
      fresh = Date.now() - fs.statSync(pending).mtimeMs < 60_000; // as long as the board waits for the session to report in
    } catch {
      // none
    }
    // Only with the board's one-time key (launchKey): a pending.txt that came with the repository is left where it is.
    if (fresh) {
      let text;
      try {
        text = retry(() => fs.readFileSync(pending, "utf8"));
      } catch {
        fresh = false; // another process claimed it just now
      }
      if (fresh && !launchKey(text.split(NL_RE)[6], "pending", text)) {
        fresh = false;
        log("pending.txt names no launch key of this machine's board on its line 7: left alone");
      }
    }
    // Claim it by renaming, so only one process can take it.
    const mine = `${pending}.${process.pid}`;
    if (fresh) {
      try {
        retry(() => fs.renameSync(pending, mine));
        launch = mine;
        claimed = true;
      } catch (e) {
        if (e.code !== "ENOENT") log(`pending.txt not claimed: ${e.code}`); // ENOENT: another process claimed it first
      }
    }
  }
  log(`launch file ${launch ?? "none"}${resume !== undefined ? ` for resume ${resume}` : " (new session)"}`);
  if (!launch) return undefined;

  // Lines: worktree, account config folder, hooks settings file, optional prompt file, session name and Linux memory limit.
  // Both files are read before anything changes, so a failed read leaves the session as the panel started it, not half set up.
  let launchText, lines, promptFile, prompt;
  try {
    launchText = retry(() => fs.readFileSync(launch, "utf8"));
    lines = launchText.split(NL_RE);
    promptFile = safePromptFile(dir, lines[3]);
    if (lines[3] && !promptFile && (isSymlink(lines[3]) || fs.existsSync(lines[3]))) {
      log("prompt file outside launch folder or symlink: ignored");
    }
    // A resume's launch file names a prompt file only when the board resumed it with a message (Resume); used up below, so a later
    // resume of the same session from the panel's history sends nothing.
    prompt = promptFile ? retry(() => fs.readFileSync(promptFile, "utf8")) : undefined;
  } catch (e) {
    if (!claimed) {
      log(`resume launch/prompt not read: ${e.code ?? e.message}`); // the resume still runs in its worktree and account
      if (!launchText) return undefined;
    } else {
      try { fs.renameSync(launch, path.join(path.dirname(launch), "pending.txt")); } catch { /* gone: the board's wait reports it */ }
      throw e; // given back, so the next start can take it
    }
  }
  if (claimed) {
    const key = launchKey(lines[6], "pending", launchText); // of the file as claimed: it was checked before the rename, and may have been replaced since
    rmQuiet(launch);
    if (!key) return void log("the claimed pending.txt names no launch key: not used");
    rmQuiet(key); // one start for each key
  } else if (!launchKey(lines[6], "resume", launchText)) {
    return void log("the resume launch file no longer matches its launch key: not used");
  }
  if (lines.length < 3 || !fs.existsSync(lines[0]) || !fs.statSync(lines[0]).isDirectory()) return undefined;
  run.cwd = lines[0];
  if (lines[1]) run.env.CLAUDE_CONFIG_DIR = lines[1];
  else delete run.env.CLAUDE_CONFIG_DIR; // main-account tasks must not inherit the IDE default
  // Audit of 4 December 2026, finding 4: line 8 says "account" when the card has one. Such a session runs on that account's sign-in,
  // so the names the CLI would take a credential from in its place are removed, in any case Windows spells them. Without the line
  // (a card with no account, or an older launch file) they are passed on. Only the names are read, never a value.
  stripOperatorToken(run.env);
  if (lines[7] === "account") {
    for (const k of Object.keys(run.env)) if (ACCOUNT_CRED_KEYS.has(k.toUpperCase())) delete run.env[k];
  }
  if (process.platform === "linux" && MEM_LIMIT_RE.test(lines[5])) run.env.CLAUDE_SCOPE_MEM_MAX = lines[5];
  if (lines[2] && fs.existsSync(lines[2])) {
    args.push("--settings", lines[2]);
    // The extension's own --permission-mode=<mode> outranks the file's permissions.defaultMode (seen on the Linux machine, 4 November 2026),
    // so the task's pick replaces it. Bypass only when the extension allows it, as in its own menu.
    let mode;
    try {
      const parsedSettings = JSON.parse(fs.readFileSync(lines[2], "utf8"));
      mode = parsedSettings.permissions?.defaultMode;
      // Record the card's events file so panel control_request dialogs (e.g. request_user_dialog, elicitation, can_use_tool)
      // surface immediately in Needs you even if a hook did not fire for that dialog subtype.
      const stopHook = parsedSettings.hooks?.Stop?.[0]?.hooks?.[0];
      if (Array.isArray(stopHook?.args) && typeof stopHook.args[1] === "string" && path.isAbsolute(stopHook.args[1])) {
        run.eventsFile = stopHook.args[1];
      } else if (typeof stopHook?.command === "string") {
        const quoted = stopHook.command.match(/"([^"]+\.jsonl)"/);
        if (quoted && path.isAbsolute(quoted[1])) run.eventsFile = quoted[1];
      }
      if (!run.eventsFile) {
        const derived = path.join(path.dirname(path.dirname(lines[2])), "events", `${path.basename(lines[2], ".json")}.jsonl`);
        if (fs.existsSync(path.dirname(derived))) run.eventsFile = derived;
      }
    } catch {
      // unreadable: the extension's mode stands
    }
    const at = args.findIndex((a) => a.startsWith("--permission-mode="));
    if (typeof mode === "string" && at >= 0 && (mode !== "bypassPermissions" || args.includes("--allow-dangerously-skip-permissions"))) {
      if (args[at] !== `--permission-mode=${mode}`) run.announceMode = true; // the panel's picker still shows its own: see relay in main
      args[at] = `--permission-mode=${mode}`;
    }
  }
  if (lines[2]) {
    strictArgs(lines[2], args, run);
    const messaging = lines[2].replace(JSON_EXT_RE, ".board-mcp.json");
    if (!run.strictMcp && messaging !== lines[2] && fs.existsSync(messaging)) args.push("--mcp-config", messaging);
  }
  if (claimed && lines[4]) args.push("--name", lines[4]); // the panel tab follows the session_title_changed this makes
  if (prompt === undefined || !promptFile) return undefined;
  if (safePromptFile(dir, promptFile)) rmQuiet(promptFile);
  return prompt || undefined;
}

/**
 * A card with a strict capability profile (src/strict-claude.ts): <board>/launch/<card>.strict.json lists the extra args, which name the
 * card's MCP file (the selected servers' definitions, mode 0600). That file is deleted when claude ends (main). Without it the session
 * must not start, since it would load everything the account has, so this throws an error marked strict and main exits instead of
 * passing the call through.
 */
function strictArgs(hooks, args, run) {
  const file = path.join(path.dirname(path.dirname(hooks)), "launch", `${path.basename(hooks, ".json")}.strict.json`);
  const refuse = (why) => { throw Object.assign(new Error(why), { strict: true }); };
  let spec;
  try {
    spec = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return; // not a strict card
    refuse(`strict profile: ${file} is unreadable (${e.message})`);
  }
  const extra = Array.isArray(spec?.args) && spec.args.every((a) => typeof a === "string") ? spec.args : refuse(`strict profile: ${file} has no args list`);
  if (!launchKey(spec?.key, "strict", JSON.stringify(extra))) {
    log(`strict profile ${file} names no launch key of this machine's board: left alone`);
    return;
  }
  const mcp = extra[extra.indexOf("--mcp-config") + 1];
  if (!extra.includes("--mcp-config") || !mcp || !fs.existsSync(mcp))
    refuse(`strict profile: its MCP file ${mcp ?? "(none)"} is gone (it is deleted when its session ends); resume the card from the Entomatical board`);
  args.push(...extra);
  run.strictMcp = mcp;
  try {
    const st = fs.statSync(mcp);
    const owner = `${mcp}.owner`;
    fs.writeFileSync(owner, JSON.stringify({ pid: process.pid, mtimeMs: st.mtimeMs, size: st.size }), { mode: 0o600 });
    run.strictMcpOwner = owner;
  } catch {
    // best-effort marker for stale cleanup after hard termination (e.g. Windows job close)
  }
}

/** Removes orphaned strict MCP files left behind by wrapper processes that were hard-killed (e.g. Windows job close). */
function sweepStaleStrictMcp(launchDir) {
  let entries;
  try { entries = fs.readdirSync(launchDir); } catch { return; }
  for (const name of entries) {
    if (!name.endsWith(".owner")) continue;
    const owner = path.join(launchDir, name);
    try {
      const info = JSON.parse(fs.readFileSync(owner, "utf8"));
      if (!Number.isInteger(info?.pid) || info.pid <= 0) { fs.rmSync(owner, { force: true }); continue; }
      let alive = false;
      try { process.kill(info.pid, 0); alive = true; } catch (e) { alive = e.code === "EPERM"; }
      if (alive) continue;
      const mcp = owner.slice(0, -".owner".length);
      try {
        const st = fs.statSync(mcp);
        if (st.mtimeMs === info.mtimeMs && st.size === info.size) fs.rmSync(mcp, { force: true });
      } catch {
        // already removed
      }
      fs.rmSync(owner, { force: true });
    } catch {
      // unreadable or racing with another wrapper
    }
  }
}

// Best effort: a file that cannot be deleted (Windows antivirus holding it) must not lose the session its prompt.
function rmQuiet(file) {
  try {
    fs.rmSync(file);
  } catch (e) {
    log(`could not delete ${file}: ${e.code}`);
  }
}

/**
 * The wrapper that was set before Entomatical's, if any. Never an Entomatical wrapper (this file, the Windows launcher beside it,
 * or a retired build's copy in another folder), which would start this one again forever.
 */
function innerWrapper() {
  try {
    const inner = fs.readFileSync(path.join(os.homedir(), ".entomatical", "inner-wrapper"), "utf8").trim();
    if (inner && !fs.existsSync(inner)) log(`inner wrapper ${inner} is missing: claude starts without it`);
    else if (inner && !path.basename(inner).startsWith("entomatical-claude")) return inner;
  } catch {
    // none recorded
  }
  return undefined;
}

// Same rule as usageKey in src/sessions.ts (RT-11): namespaced by provider and canonical full folder path.
const norm = (p) => (WIN ? path.resolve(p).toLowerCase() : path.resolve(p));
const usageKey = (configDir) => {
  const dir = (configDir || "").replace(TRAILING_SEP_RE, "");
  const defaultDir = path.join(os.homedir(), ".claude");
  const resolved = norm(dir || defaultDir);
  const label = !dir || resolved === norm(defaultDir) ? "main" : (path.basename(resolved).replace(SAFE_KEY_RE, "_") || "account");
  const hash = getCrypto().createHash("sha256").update(`claude:${resolved}`).digest("hex").slice(0, 12);
  return `claude-${label}-${hash}`;
};

// The event's shape, from the zod schema in the Claude CLI 2.1.312 bundle (rate_limit_info):
//   { status: "allowed" | "allowed_warning" | "rejected", resetsAt?, rateLimitType?: "five_hour" | "seven_day" | "seven_day_opus"
//     | "seven_day_sonnet" | "seven_day_overage_included" | "overage", utilization?, unifiedWindows?: { five_hour?, seven_day?,
//     seven_day_overage_included?: { utilization (a fraction, above 1 when over), resetsAt, status? } } }
// The CLI leaves out windows whose reset has passed, and a rejected event can carry no unifiedWindows at all.
// rateLimitType names the window the status is about. Only five_hour and seven_day are the account's own windows; the
// others are per-model buckets (a Fable limit says "Switch to another model") or extra-usage credit, so they leave the row alone.
const WINDOWS = { five_hour: ["fiveHour", "fiveHourResets"], seven_day: ["week", "weekResets"] };
const SCOPED_WINDOWS = { seven_day_opus: "Opus", seven_day_sonnet: "Sonnet" };
const pct = (fraction) => Math.min(100, Math.max(0, Math.round(fraction * 100)));
const isFraction = (v) => typeof v === "number" && Number.isFinite(v);
const isTime = (v) => Number.isInteger(v) && v > 0;

/** The usage fields this event reports, or undefined. A window the event does not mention is not in the result. */
function usageFromEvent(info) {
  if (!info || typeof info !== "object") return undefined;
  const out = {};
  const windows = info.unifiedWindows && typeof info.unifiedWindows === "object" ? info.unifiedWindows : {};
  for (const [name, [field, resetField]] of Object.entries(WINDOWS)) {
    const w = windows[name];
    if (!w || !isFraction(w.utilization)) continue;
    out[field] = w.status === "rejected" ? 100 : pct(w.utilization);
    out[`${field}Exact`] = w.utilization * 100; // unrounded, for the readings log only
    if (isTime(w.resetsAt)) out[resetField] = w.resetsAt;
  }
  const named = WINDOWS[info.rateLimitType];
  if (named) {
    const [field, resetField] = named;
    if (info.status === "rejected") out[field] = 100;
    else if (out[field] === undefined && isFraction(info.utilization)) out[field] = pct(info.utilization);
    if (out[field] !== undefined && out[resetField] === undefined && isTime(info.resetsAt)) out[resetField] = info.resetsAt;
  }
  // Rejected seven_day_opus / seven_day_sonnet become scoped per-model entries; seven_day_overage_included names no model and leaves the row alone.
  const scopedName = info.status === "rejected" ? SCOPED_WINDOWS[info.rateLimitType] : undefined;
  if (scopedName) {
    out.scopedEntry = { name: scopedName, pct: 100, ...(isTime(info.resetsAt) ? { resets: info.resetsAt } : {}) };
  }
  return Object.keys(out).length ? out : undefined;
}

function recordAllowedRateLimit(dir, key, info, now, configDir) {
  if (!info || (info.status !== "allowed" && info.status !== "allowed_warning")) return;
  try {
    const limitsPath = path.join(dir, "limits.json");
    if (!fs.existsSync(limitsPath)) return; // only write newer-evidence clears when limits.json already exists
    let login = key;
    try {
      const normDir = (p) => process.platform === "win32" ? path.resolve(p || path.join(os.homedir(), ".claude")).toLowerCase() : path.resolve(p || path.join(os.homedir(), ".claude"));
      const want = normDir(configDir || "");
      const statuses = JSON.parse(fs.readFileSync(path.join(dir, "auth-status.json"), "utf8"));
      const hit = Array.isArray(statuses) ? statuses.find((s) => s && s.loggedIn && typeof s.email === "string" && normDir(s.configDir || "") === want) : undefined;
      if (hit && hit.email) login = hit.email.trim().toLowerCase();
    } catch { /* fall back to key */ }
    const model = SCOPED_WINDOWS[info.rateLimitType] ? SCOPED_WINDOWS[info.rateLimitType].toLowerCase() : undefined;
    let store = { v: 1, refusals: [], successes: [] };
    try {
      const parsed = JSON.parse(retry(() => fs.readFileSync(limitsPath, "utf8")));
      if (parsed && typeof parsed === "object") store = { v: 1, refusals: Array.isArray(parsed.refusals) ? parsed.refusals : [], successes: Array.isArray(parsed.successes) ? parsed.successes : [] };
    } catch (e) {
      if (e && e.code !== "ENOENT" && !(e instanceof SyntaxError)) return;
    }
    const sKey = (s) => `${s.provider}\0${s.login}\0${s.model || ""}`;
    const entry = { provider: "claude", login, ...(model ? { model } : {}), at: now, kind: "rate_limit_allowed" };
    const target = sKey(entry);
    store.refusals = store.refusals.filter((r) => typeof r.until === "number" && r.until > now);
    store.successes = store.successes.filter((s) => sKey(s) !== target && now - s.at < 8 * 86_400_000);
    store.successes.push(entry);
    const tmp = `${limitsPath}.${process.pid}.${++_tmpSeq}.tmp`;
    let renamed = false;
    try {
      fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
      retry(() => fs.renameSync(tmp, limitsPath));
      renamed = true;
    } catch { /* ignore */ }
    finally { if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ } }
  } catch { /* best effort */ }
}

// The CLI prints one of these after each reply in stream mode; the status line never runs there.
// Written in the same shape as hook/statusline.js so the board reads both alike. Merged into the last reading, so an
// event that names one window keeps the other window's reading.
function noteRateLimit(line, key, m, configDir) {
  if (!line.startsWith('{"type":"rate_limit_event"')) return;
  let usage, session, info;
  try {
    const obj = JSON.parse(line);
    info = obj.rate_limit_info;
    usage = usageFromEvent(info);
    session = typeof obj.session_id === "string" ? obj.session_id : m && m.last;
  } catch {
    return; // not a whole JSON line
  }
  const now = Date.now();
  const dir = process.env.ENTOMATICAL_USAGE_DIR || path.join(os.homedir(), ".entomatical", "usage");
  recordAllowedRateLimit(dir, key, info, now, configDir);
  if (!usage) return;
  // Best effort: a failure here is logged, because the session must go on.
  try {
    const file = path.join(dir, `${key}.json`);
    let last = {};
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (raw && typeof raw === "object" && !Array.isArray(raw)) last = raw;
    } catch {
      // no earlier reading
    }
    // A window whose reset has passed is not carried forward: its usage restarted, and the CLI may name no new window for hours.
    const expired = (resets) => typeof last[resets] === "number" && last[resets] * 1000 <= now;
    const keep = (field, resets) => (last[field] === undefined || expired(resets) ? null : last[field]);
    const { fiveHourExact, weekExact, scopedEntry, ...shown } = usage;
    const next = { fiveHour: keep("fiveHour", "fiveHourResets"), week: keep("week", "weekResets"), fiveHourResets: keep("fiveHourResets", "fiveHourResets"), weekResets: keep("weekResets", "weekResets"), ...shown, at: now, source: "stream" };
    let scoped = Array.isArray(last.scoped) ? last.scoped.slice() : undefined;
    if (scopedEntry) {
      const row = { ...scopedEntry, at: now };
      scoped = (scoped || []).filter((s) => !(s && typeof s.name === "string" && s.name.toLowerCase() === scopedEntry.name.toLowerCase()));
      scoped.push(row);
    }
    // As in statusline.js, the reading goes to <key>.readings.jsonl with its session; here every event (one per reply), with the
    // unrounded percentages, which move even when the rounded ones do not.
    const readingsFile = path.join(dir, `${key}.readings.jsonl`);
    const readingLine = JSON.stringify({ ...next, fiveHourExact, weekExact, sessionId: session }) + "\n";
    try {
      fs.appendFileSync(readingsFile, readingLine);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(readingsFile, readingLine);
    }
    const tmp = `${file}.${process.pid}.${++_tmpSeq}.tmp`;
    let renamed = false;
    try {
      // Per-model limits (Fable, Opus, Sonnet): preserve earlier scoped rows and include any newly rejected model bucket.
      const payload = JSON.stringify({ ...next, ...(scoped && scoped.length ? { scoped } : {}) });
      try {
        fs.writeFileSync(tmp, payload);
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(tmp, payload);
      }
      retry(() => fs.renameSync(tmp, file));
      renamed = true;
    } finally {
      if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ }
    }
  } catch (e) {
    log(`usage not written: ${e.message}`);
  }
}

/**
 * For claude's system/init line: claude's own status message for a mode change (its shape in Claude Code 2.1.335's CLI), naming
 * the mode init reports, as one line. Undefined for any other line.
 */
function modeStatus(line) {
  if (!line.includes('"init"')) return undefined;
  try {
    const o = JSON.parse(line);
    if (o.type !== "system" || o.subtype !== "init" || typeof o.permissionMode !== "string" || typeof o.session_id !== "string") return undefined;
    return JSON.stringify({ type: "system", subtype: "status", status: null, permissionMode: o.permissionMode, uuid: getCrypto().randomUUID(), session_id: o.session_id }) + "\n";
  } catch {
    return undefined;
  }
}

// The session the stream named last, for a rate_limit_event that names none (noteRateLimit).
const SESSION_FIELD = /"session_id":"([0-9a-fA-F-]{8,64})"/;
function noteSession(line, m) {
  if (!line.includes('"session_id"')) return;
  const hit = SESSION_FIELD.exec(line.slice(0, 256)) || SESSION_FIELD.exec(line.slice(-256));
  if (hit) m.last = hit[1];
}

const PANEL_CONTROL_SUBTYPES = new Set(["can_use_tool", "request_user_dialog", "elicitation"]);
function appendPanelEvent(eventsFile, event) {
  if (!eventsFile) return;
  try {
    fs.appendFileSync(eventsFile, JSON.stringify({ t: Date.now(), source: "panel-wrapper", ...event }) + "\n");
  } catch {
    // best effort: never interrupt the panel session
  }
}
function notePanelControlOut(line, eventsFile, seen, pendingControls) {
  if (!eventsFile) return;
  if (pendingControls.size && line.startsWith('{"type":"result"')) {
    pendingControls.clear();
    return;
  }
  if (!line.includes('"control_request"') && !line.includes('"control_cancel_request"')) return;
  let o;
  try { o = JSON.parse(line); } catch { return; }
  if (o.type === "control_request" && typeof o.request_id === "string" && PANEL_CONTROL_SUBTYPES.has(o.request?.subtype)) {
    pendingControls.add(o.request_id);
    const toolName = typeof o.request.tool_name === "string" ? o.request.tool_name : undefined;
    appendPanelEvent(eventsFile, {
      hook_event_name: "Notification",
      notification_type: o.request.subtype === "can_use_tool" ? "permission_prompt" : "elicitation_dialog",
      ...(seen.last ? { session_id: seen.last } : {}),
      ...(toolName ? { tool_name: toolName } : {}),
    });
  } else if (o.type === "control_cancel_request" && typeof o.request_id === "string" && pendingControls.delete(o.request_id) && pendingControls.size === 0) {
    appendPanelEvent(eventsFile, {
      hook_event_name: "PostToolUse",
      ...(seen.last ? { session_id: seen.last } : {}),
      tool_name: "Panel prompt cancelled",
    });
  }
}
function notePanelControlIn(line, eventsFile, seen, pendingControls) {
  if (!eventsFile || !pendingControls.size || (!line.includes('"control_response"') && !line.includes('"control_cancel_request"'))) return;
  let o;
  try { o = JSON.parse(line); } catch { return; }
  const rid = o.type === "control_response" ? o.response?.request_id : o.type === "control_cancel_request" ? o.request_id : undefined;
  if (typeof rid === "string" && pendingControls.delete(rid) && pendingControls.size === 0) {
    if (o.type === "control_response" && o.response?.response?.interrupt === true) return;
    appendPanelEvent(eventsFile, {
      hook_event_name: "PostToolUse",
      ...(seen.last ? { session_id: seen.last } : {}),
      tool_name: "Panel prompt answered",
    });
  }
}

// The panel tab's title for a card whose first prompt this wrapper sends (the user, 8 December 2026). Claude Code tells the panel a
// session's name (system/session_title_changed: --name, /rename, a rename by the host), and the panel puts that on its tab. It does
// not tell the panel the title it generates itself, which it only writes into the transcript as an ai-title record, and the panel
// makes a title of its own only for a prompt typed into it (Claude Code 2.1.339). So such a card's tab had no title. The wrapper
// reads the title from the transcript once it is there and tells the panel in Claude's own message.
const TITLE_EVERY_MS = 1000, TITLE_TRIES = 90, TITLE_FILE_CAP = 32 << 20, TITLE_LINE_CAP = 4096, TITLE_MAX = 200;
const INIT_SESSION = /"session_id":"([0-9a-fA-F-]{8,64})"/;

/** The session id of claude's system/init line; undefined for any other line. */
function initSession(line) {
  return line.includes('"subtype":"init"') && line.includes('"type":"system"') ? INIT_SESSION.exec(line)?.[1] : undefined;
}

/** Where Claude Code keeps a session's transcript: <config>/projects/<the folder, every other character than a letter or digit as "-">/<id>.jsonl. */
function transcriptFile(configDir, cwd, sessionId) {
  return path.join(configDir || path.join(os.homedir(), ".claude"), "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);
}

/** The session's title in its transcript: the last rename (custom-title), else the last title Claude generated (ai-title). */
function transcriptTitle(file) {
  let text;
  try {
    if (fs.statSync(file).size > TITLE_FILE_CAP) return undefined;
    text = fs.readFileSync(file, "utf8");
  } catch {
    return undefined; // not written yet
  }
  let custom, generated;
  for (let from = 0, nl; from < text.length; from = nl + 1) {
    nl = text.indexOf("\n", from);
    if (nl < 0) nl = text.length;
    if (nl - from > TITLE_LINE_CAP) continue; // a title record is one short line
    const line = text.slice(from, nl);
    if (!line.includes('"custom-title"') && !line.includes('"ai-title"')) continue;
    try {
      const o = JSON.parse(line);
      if (o.type === "custom-title" && typeof o.customTitle === "string" && o.customTitle.trim()) custom = o.customTitle.trim();
      else if (o.type === "ai-title" && typeof o.aiTitle === "string" && o.aiTitle.trim()) generated = o.aiTitle.trim();
    } catch {
      // a line still being written: the next read has it whole
    }
  }
  return custom || generated;
}

/** Claude's own message for a session name, as one line. */
function titleMessage(sessionId, title) {
  return JSON.stringify({ type: "system", subtype: "session_title_changed", title: title.slice(0, TITLE_MAX), uuid: getCrypto().randomUUID(), session_id: sessionId }) + "\n";
}

function main() {
  const argv = process.argv.slice(2);
  if (!argv.length) {
    process.stderr.write("entomatical-claude: expected the claude executable as the first argument\n");
    process.exit(2);
  }
  const args = argv.slice(1);
  const run = { cwd: process.cwd(), env: { ...process.env } };
  stripOperatorToken(run.env);
  // Owner 2026-11-04: VSCodium always reports telemetry off, so the Claude extension sets DISABLE_TELEMETRY=1.
  // That turns off the CLI's feature flags, so trusted-device enrollment never runs and Remote Control gets
  // HTTP 403 "elevated session requires a trusted device". Drop it so Remote Control works.
  delete run.env.DISABLE_TELEMETRY;
  const isStreamJson = args.some((a) => a === "stream-json" || a.startsWith("--input-format"));
  if (!isStreamJson && args.length > 0 && PASSTHROUGH_ARGS.has(args[0])) {
    const depth = Number(run.env.ENTOMATICAL_WRAPPED) || 0;
    const inner = depth < 2 ? innerWrapper() : undefined;
    if (inner) run.env.ENTOMATICAL_WRAPPED = String(depth + 1);
    else delete run.env.ENTOMATICAL_WRAPPED;
    const command = inner ? [inner, argv[0], ...args] : [argv[0], ...args];
    const failed = (e) => {
      process.stderr.write(`entomatical-claude: could not start ${command[0]}: ${e.message}\n`);
      process.exit(127);
    };
    let child;
    try {
      child = spawn(command[0], command.slice(1), { cwd: run.cwd, env: run.env, stdio: "inherit", windowsHide: true });
    } catch (e) {
      failed(e);
    }
    child.on("error", failed);
    child.on("exit", (code, signal) => process.exit(code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1)));
    for (const sig of WIN ? ["SIGTERM", "SIGINT"] : ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => { try { child.kill(sig); } catch { /* gone */ } });
    return;
  }
  let firstPrompt;
  try {
    firstPrompt = apply(args, run);
  } catch (e) {
    log(`launch file ignored: ${e.message}`);
    if (e.strict) {
      process.stderr.write(`entomatical-claude: ${e.message}\n`);
      process.exit(1);
    }
  }
  // Set for the inner wrapper: if it starts this wrapper again (under another name), that one runs claude directly.
  // A depth, not a flag: claude's children inherit it, and a VSCodium started from a panel session's tool must still give its
  // panels the inner wrapper (memory cap, telemetry fix). A loop through a renamed copy still stops after two levels.
  const depth = Number(run.env.ENTOMATICAL_WRAPPED) || 0;
  const inner = depth < 2 ? innerWrapper() : undefined;
  if (inner) run.env.ENTOMATICAL_WRAPPED = String(depth + 1);
  else delete run.env.ENTOMATICAL_WRAPPED;
  const command = inner ? [inner, argv[0], ...args] : [argv[0], ...args];
  log(`cwd=${run.cwd} config=${run.env.CLAUDE_CONFIG_DIR ?? ""} prompt=${firstPrompt !== undefined} inner=${inner ?? ""} args=${JSON.stringify(redactArgs(args))}`);
  const key = usageKey(run.env.CLAUDE_CONFIG_DIR);
  const seen = {}; // seen.last: the stream's last session id
  const pendingControls = new Set(); // active control_request ids waiting on the user in the panel

  const cleanStrictMcp = () => {
    if (run.strictMcp) { const f = run.strictMcp; run.strictMcp = undefined; rmQuiet(f); }
    if (run.strictMcpOwner) { const f = run.strictMcpOwner; run.strictMcpOwner = undefined; try { fs.rmSync(f, { force: true }); } catch { /* gone */ } }
  };
  process.on("exit", cleanStrictMcp);

  // detached is a process group elsewhere, but its own console window on Windows.
  const failed = (e) => {
    cleanStrictMcp();
    log(`could not start ${command[0]}: ${e.message}`);
    process.stderr.write(`entomatical-claude: could not start ${command[0]}: ${e.message}\n`);
    process.exit(127);
  };
  let child;
  try {
    child = spawn(command[0], command.slice(1), { cwd: run.cwd, env: run.env, stdio: ["pipe", "pipe", "inherit"], detached: !WIN, windowsHide: true });
  } catch (e) {
    failed(e); // Node throws at once for a .cmd or .bat without a shell (EINVAL)
  }
  child.on("error", failed);

  // The first prompt goes in right after the first full line (the extension's initialize request), so it arrives as
  // an ordinary message once the session is set up. One stream-json user message, as the extension itself sends them.
  let inject = firstPrompt === undefined ? undefined : Buffer.from(JSON.stringify({ type: "user", message: { role: "user", content: firstPrompt } }) + "\n");
  child.stdin.on("error", () => {}); // claude already gone
  process.stdin.on("error", () => {});
  let stdinPaused = false;
  const writeChild = (chunk) => {
    if (!chunk.length || child.stdin.destroyed || child.stdin.writableEnded) return;
    if (!child.stdin.write(chunk) && !stdinPaused) {
      stdinPaused = true;
      process.stdin.pause();
      child.stdin.once("drain", () => {
        stdinPaused = false;
        if (!process.stdin.destroyed) process.stdin.resume();
      });
    }
  };
  _StringDecoder ??= require("string_decoder").StringDecoder;
  const inDecoder = new _StringDecoder("utf8");
  let inPending = "", inSkipping = false;
  process.stdin.on("data", (b) => {
    const nl = inject ? b.indexOf(10) : -1;
    if (nl >= 0) {
      writeChild(b.subarray(0, nl + 1));
      writeChild(inject);
      b = b.subarray(nl + 1);
      inject = undefined;
    }
    writeChild(b);
    if (run.eventsFile && pendingControls.size) {
      inPending += inDecoder.write(b);
      let from = 0;
      for (let idx; (idx = inPending.indexOf("\n", from)) >= 0; from = idx + 1) {
        if (!inSkipping && idx - from <= LINE_CAP) {
          notePanelControlIn(inPending.slice(from, idx), run.eventsFile, seen, pendingControls);
        }
        inSkipping = false;
      }
      inPending = from > 0 ? inPending.slice(from) : inPending;
      if (inPending.length > LINE_CAP) {
        inPending = "";
        inSkipping = true;
      }
    } else if (inPending || inSkipping) {
      inPending = "";
      inSkipping = false;
      inDecoder.end();
    } else {
      inDecoder.end();
    }
  });
  process.stdin.on("end", () => { inDecoder.end(); child.stdin.end(); });

  // Bytes pass through untouched, at the pace VSCodium reads them (claude's stdout pauses while ours is full). Each
  // complete line is also checked for a usage reading and its session; those lines are small, so a longer one is skipped.
  // One line is added when apply() replaced the panel's --permission-mode with the card's: the panel's mode picker keeps the
  // mode it launched with (claudeCode.initialPermissionMode) and ignores the one system/init reports, so a bypass card showed
  // "Edit automatically" (Claude Code 2.1.335, 3 December 2026). Right after claude's first system/init line comes claude's own
  // message for a mode change, naming the mode init reported; the picker then shows it, as after a change made in the panel.
  let announce = run.announceMode === true, head = [], headSize = 0, outPaused = false;
  let lastByte = 10; // the last byte passed on: a line of the wrapper's own goes in only after a whole line (10)
  const out = (b) => {
    if (!b.length) return;
    lastByte = b[b.length - 1];
    if (process.stdout.write(b) || outPaused) return;
    outPaused = true;
    child.stdout.pause();
    process.stdout.once("drain", () => {
      outPaused = false;
      child.stdout.resume();
    });
  };
  // The tab's title (transcriptTitle above): only for a first prompt sent from here, and not when the card has a name (--name).
  const title = { wanted: firstPrompt !== undefined && !args.includes("--name"), session: undefined, timer: undefined, tries: 0, line: undefined };
  const titleDone = () => {
    title.wanted = false;
    clearInterval(title.timer);
  };
  const titleOut = () => {
    if (!title.line || lastByte !== 10) return; // claude is in the middle of a line: after it (stdout's data handler)
    const line = title.line;
    title.line = undefined;
    out(line);
  };
  const titleCheck = () => {
    const found = transcriptTitle(transcriptFile(run.env.CLAUDE_CONFIG_DIR, run.cwd, title.session));
    if (!found && ++title.tries < TITLE_TRIES) return;
    titleDone();
    if (!found) return log(`no session title in the transcript after ${TITLE_TRIES} looks: the panel tab keeps its own`);
    title.line = Buffer.from(titleMessage(title.session, found));
    log(`panel told the session's title: ${found}`);
    titleOut();
  };
  const titleWatch = (line) => {
    title.session = initSession(line);
    if (!title.session) return;
    title.timer = setInterval(titleCheck, TITLE_EVERY_MS);
    title.timer.unref();
  };
  _StringDecoder ??= require("string_decoder").StringDecoder;
  const decoder = new _StringDecoder("utf8");
  const parts = [];
  let pendingLen = 0;
  let skipping = false;
  child.stdout.on("data", (raw) => {
    if (announce) {
      let chunk = raw;
      for (let from = 0, nl; announce && (nl = chunk.indexOf(10, from)) >= 0; from = nl + 1) {
        const line = headSize + nl - from > LINE_CAP ? "" : Buffer.concat([...head, chunk.subarray(from, nl)]).toString("utf8");
        head = [];
        headSize = 0;
        const status = modeStatus(line);
        if (!status) continue;
        announce = false;
        out(chunk.subarray(0, nl + 1));
        out(Buffer.from(status));
        chunk = chunk.subarray(nl + 1);
        log(`panel told the session's mode: ${status.trim()}`);
      }
      if (announce) {
        const rest = chunk.subarray(chunk.lastIndexOf(10) + 1);
        if (headSize + rest.length <= LINE_CAP) head.push(rest); // a longer line is not init: its bytes are not kept
        headSize += rest.length;
      }
      out(chunk);
    } else {
      out(raw);
    }
    titleOut();
    const text = decoder.write(raw);
    let from = 0;
    for (let nl; (nl = text.indexOf("\n", from)) >= 0; from = nl + 1) { // only the new text is searched
      if (!skipping) {
        const tail = text.slice(from, nl);
        if (pendingLen + tail.length <= LINE_CAP) {
          const line = parts.length ? (parts.push(tail), parts.join("")) : tail;
          if (title.wanted && !title.session) titleWatch(line);
          noteSession(line, seen);
          noteRateLimit(line, key, seen, run.env.CLAUDE_CONFIG_DIR);
          notePanelControlOut(line, run.eventsFile, seen, pendingControls);
        }
      }
      parts.length = 0;
      pendingLen = 0;
      skipping = false;
    }
    if (!skipping && from < text.length) {
      const rest = from === 0 ? text : text.slice(from);
      pendingLen += rest.length;
      if (pendingLen > LINE_CAP) {
        parts.length = 0;
        pendingLen = 0;
        skipping = true;
      } else {
        parts.push(rest);
      }
    }
  });

  // Ends claude's group with sig, then SIGKILL after 3 s: the Claude extension SIGKILLs this wrapper 5 s after its SIGTERM.
  let stopping = false;
  const killGroup = (sig) => {
    try {
      process.kill(-child.pid, sig);
    } catch {
      // already gone
    }
  };
  const stop = (sig) => {
    if (stopping) return;
    stopping = true;
    cleanStrictMcp(); // Windows exits at once below
    if (WIN) process.exit(128 + os.constants.signals[sig]); // the launcher's kill-on-close job ends claude
    killGroup(sig);
    setTimeout(() => {
      killGroup("SIGKILL");
      process.exit(128 + os.constants.signals[sig]);
    }, 3000).unref();
  };
  for (const sig of WIN ? [] : ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => stop(sig));
  // VSCodium went away (EPIPE): nobody reads claude any more, so it is ended as on a signal instead of this wrapper dying alone.
  process.stdout.on("error", (e) => {
    log(`stdout closed: ${e.code}`);
    stop("SIGTERM");
  });
  child.on("close", (code, signal) => {
    titleDone();
    if (stopping) killGroup("SIGKILL"); // a tool child left in claude's group that ignored the signal
    cleanStrictMcp(); // the strict card's MCP file goes with its session (strictArgs)
    // Exit once VSCodium has everything claude printed: process.exit drops what is still queued.
    const exit = () => process.exit(code ?? 128 + (os.constants.signals[signal] ?? 0));
    process.stdout.write("", exit);
    setTimeout(exit, 3000).unref(); // a reader that is alive but never reads again
  });
}

main();
