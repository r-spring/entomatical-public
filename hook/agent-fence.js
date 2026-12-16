// Claude Code PreToolUse hook for Bash and PowerShell inside ab-* sub-agents (F96, scoped sub-agents): no ab-* type pushes, and the read-only
// types (the ones with no Edit or Write tool) neither run a repo-changing git command nor write to .entomatical state or a .claude folder.
// The main session's calls carry no agent_type and pass untouched, as do other agent types and other tools, but for one rule that holds
// for every session and sub-agent: no `npm ci` where node_modules is the link to the main checkout's packages (see CLEAN_INSTALL).
// Prints nothing when the command may run; on any error it prints nothing and exits 0, so the command runs as asked.
// shortcut: whitespace words, not a shell parser (quotes other than a quoted -C or -c value, env prefixes, sudo, `2>` and `--git-dir x`
// are not understood), so it stops a role's mistakes, not an attacker; move to a real tokenizer if a fenced role is seen getting past it.
// PowerShell cmdlets (Remove-Item, Set-Content) are not word-matched either: in the PowerShell tool only the git rules hold.
const fs = require("fs");
const { readStdin, parseJsonSafe } = require("./common.js");
let _path;
const getPath = () => (_path ??= require("path"));
// 8 December 2026: ab-reviewer and ab-test-gate were deleted (no reviewer or test-gate agent; AGENTS.md rules 10 and 12).
const READ_ONLY = new Set(["ab-mapper", "ab-host-investigator"]);
// the user, 15 November 2026: a card's node_modules is a link to the main checkout's (linkModules, src/git.ts), and `npm ci` empties
// node_modules before it installs. On 14 November card ba055b followed a plan step's "First run `npm ci`" and deleted the packages of
// the main checkout and of every other card through the link. `npm install` deletes nothing first and is let through.
// shortcut: `npm --prefix <dir> ci` and a folder change the words do not show (a script, `git -C`) are not followed.
const CLEAN_INSTALL = new Set(["ci", "clean-install", "ic", "install-clean", "isntall-clean"]);
const MOVE = /^(?:cd|pushd|sl|chdir|Set-Location|Push-Location)\s+(?:-(?:Literal)?Path\s+)?(.+)$/i;
const PUSH = /^(?:pushd|Push-Location)(?:\s|$)/i;
const POP = /^(?:popd|Pop-Location)(?:\s|$)/i;
const NPM_ANY_RE = /npm/i;
const NPM_WORD_RE = /\bnpm(?:\.cmd)?\b/i;
const NPM_BIN_RE = /^npm(\.cmd)?$/i;
const GIT_BIN_RE = /^git(\.exe)?$/i;
const QUOTES_RE = /^(["'])(.*)\1$/;
const GIT_BASH_DRIVE_RE = /^\/([A-Za-z])(?:\/|$)/;
const SEP_RE = /&&|\|\||[;|\n]/;
const WS_RE = /\s+/;
const DOTDOT_RE = /(^|[\\/])\.\.([\\/]|$)/;
const SAFE_ENTO_SUB_RE = /\.entomatical[\\/](?:wt[\\/][A-Za-z0-9_-]+|tmp)[\\/]+(?![.]{1,2}(?:[\\/]|$))[^\\/]/;
const SHARED = "[agent fence] node_modules here is a link to the main checkout's packages, which every card shares: npm ci would delete them "
  + "for all of them. The packages are already installed, so skip this step and go on. Only if this branch changes package-lock.json: remove "
  + "the link itself first (Windows: cmd /c rmdir node_modules; Linux: rm node_modules), then run npm ci.";

/** True when the words are npm's clean install: the first word after "npm" that is not an option is ci or one of its aliases. */
const cleanInstall = (words) => {
  if (!NPM_BIN_RE.test(words[0] ?? "")) return false;
  for (let i = 1; i < words.length; i++) {
    if (!words[i].startsWith("-")) return CLEAN_INSTALL.has(words[i]);
  }
  return false;
};

/** The folder a cd or Set-Location segment moves to from dir, or dir when the segment is none. gitBash: read /c/… as c:/… (the Bash tool on Windows). */
function moved(dir, segment, gitBash = false) {
  const to = MOVE.exec(segment)?.[1].trim().replace(QUOTES_RE, "$2");
  if (!to) return dir;
  return getPath().resolve(dir, gitBash ? to.replace(GIT_BASH_DRIVE_RE, "$1:/") : to);
}

/** True when npm run in dir would work on a linked node_modules: npm's folder is the nearest one above with a node_modules or a package.json. */
function sharedModules(dir) {
  const path = getPath();
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    try { return fs.lstatSync(path.join(d, "node_modules")).isSymbolicLink(); } catch { /* none here */ }
    if (fs.existsSync(path.join(d, "package.json")) || path.dirname(d) === d) return false;
  }
}
// Not branch, tag, config or worktree: each has read forms (git branch --show-current, git tag -l, git config --get, git worktree list).
const REPO_CHANGING = new Set(["commit", "checkout", "switch", "merge", "stash", "reset", "rebase", "add", "rm", "mv", "cherry-pick", "clean",
  "restore", "pull", "revert", "apply", "am"]);
const WRITERS = new Set(["rm", "mv", "mkdir", "tee", "touch", "truncate"]);

/** The git verb of a segment's words: the first word after "git" that is not an option, skipping the value of -C and -c. */
function gitVerb(words) {
  if (!GIT_BIN_RE.test(cmdBaseName(words[0] ?? ""))) return undefined;
  for (let i = 1; i < words.length; i++) {
    const tok = stripOuterQuotes(words[i]);
    if (tok === "-C" || tok === "-c") {
      const w = words[++i] ?? "";
      const dq = w.indexOf('"'), sq = w.indexOf("'");
      const quote = dq >= 0 && (sq < 0 || dq < sq) ? '"' : sq >= 0 ? "'" : undefined;
      // A quoted value with a space ("/home/example/Dev Stuff/entomatical") spans words: skip to the word that closes the quote.
      if (quote && w.indexOf(quote, w.indexOf(quote) + 1) < 0) {
        const close = words.findIndex((t, j) => j > i && t.includes(quote));
        i = close < 0 ? words.length : close;
      }
    } else if (tok && !tok.startsWith("-")) return tok;
  }
  return undefined;
}

/** The words a segment writes to: cp's destination, every argument of another writing command, else the words from its first redirect on. */
function target(words) {
  if (words[0] === "cp") return words.slice(-1); // what cp copies from is a read
  const sedInPlace = words[0] === "sed" && words.some((w) => w.startsWith("-i") || w.startsWith("--in-place"));
  if (WRITERS.has(words[0]) || sedInPlace) return words.slice(1);
  const redirect = words.findIndex((w) => w.startsWith(">")); // ">", ">>" and an attached ">file"; what it redirects from is a read
  return redirect < 0 ? [] : words.slice(redirect);
}

/**
 * True when a target word names .entomatical state or a .claude folder. A path inside a worktree (.entomatical/wt/<id>/…) is not state,
 * nor one inside the workspace's temporary folders (.entomatical/tmp/…), where scratch copies now go (src/workspace.ts, 13 Nov 2026).
 */
const isState = (word) => {
  const clean = word.replace(/^["']+|["']+$/g, "");
  const norm = process.platform === "win32" ? clean.toLowerCase() : clean;
  return norm.includes(".claude") || (norm.includes(".entomatical") && (DOTDOT_RE.test(norm) || !SAFE_ENTO_SUB_RE.test(norm)));
};

const deny = (permissionDecisionReason) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason } });

const BYPASS_WRAPPERS = new Set(["env", "command", "sudo", "nohup", "time", "nice"]);
const BYPASS_FETCHERS = new Set(["curl", "curl.exe", "wget", "wget.exe", "irm", "invoke-restmethod", "iwr", "invoke-webrequest"]);
const BYPASS_SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "ash", "pwsh", "pwsh.exe", "powershell", "powershell.exe", "cmd", "cmd.exe", "iex", "invoke-expression"]);
const BYPASS_PS_REMOVE = new Set(["remove-item", "ri", "del", "erase", "rd", "rmdir"]);
const BYPASS_READ_CMDS = new Set(["cat", "head", "tail", "less", "more", "bat", "tac", "nl", "od", "xxd", "strings", "base64", "get-content", "gc", "type"]);
const BYPASS_SEARCH_CMDS = new Set(["grep", "rg", "sed", "awk"]);
const BYPASS_READ_VAL_FLAGS = new Set(["--bytes", "--lines", "-tail", "-totalcount", "-head", "-encoding", "-delimiter", "-readcount"]);
const BYPASS_READ_CMD_VAL_FLAGS = {
  head: new Set(["-n", "-c"]),
  tail: new Set(["-n", "-c"]),
  od: new Set(["-j", "-N", "-t", "-A", "-w"]),
  nl: new Set(["-b", "-h", "-f", "-i", "-l", "-n", "-s", "-v", "-w"]),
};
const BYPASS_SEARCH_VAL_FLAGS = new Set(["-e", "--regexp", "-f", "--file", "-m", "--max-count", "-A", "-B", "-C", "--after-context", "--before-context", "--context", "-g", "--glob", "-t", "--type"]);
const BYPASS_AWK_VAL_FLAGS = new Set(["-F", "-v"]);
const BYPASS_PUSH_VAL_FLAGS = new Set(["-o", "--push-option", "--receive-pack", "--exec", "--repo"]);

const stripOuterQuotes = (w) => w.replace(/^["']+|["']+$/g, "").trim();
const cmdBaseName = (w) => stripOuterQuotes(w).split(/[\\/]/).pop().toLowerCase();

/** Quote-aware split of command into pipe/sequence segments with whitespace words. */
function splitBypassSegments(command) {
  const segs = [];
  let words = [], word = "", raw = "", quote = null, pipeFromPrev = false;
  const flushWord = () => { if (word) { words.push(word); word = ""; } };
  const flushSeg = (nextPipe) => {
    flushWord();
    if (words.length || raw.trim()) segs.push({ pipeFromPrev, words, raw: raw.trim() });
    words = []; raw = ""; pipeFromPrev = nextPipe;
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i], next = command[i + 1] ?? "";
    if (quote) {
      word += ch; raw += ch;
      if (ch === quote) quote = null;
      else if (quote === '"' && ch === "\\" && (next === '"' || next === "\\") && !(next === '"' && command[i - 1] === ":")) {
        word += next; raw += next; i++;
      }
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; word += ch; raw += ch; continue; }
    if (ch === "\r" && next === "\n") { flushSeg(false); i++; continue; }
    if (ch === ";" || ch === "\n") { flushSeg(false); continue; }
    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) { flushSeg(false); i++; continue; }
    if (ch === "|") { flushSeg(true); continue; }
    if (ch === " " || ch === "\t") { flushWord(); raw += ch; continue; }
    word += ch; raw += ch;
  }
  flushSeg(false);
  return segs;
}

/** Skip shell command wrappers (`sudo`, `env`, `FOO=1`, etc.) to reach the executed command and its args. */
function unwrapPrefix(words) {
  let i = 0;
  while (i < words.length) {
    const clean = stripOuterQuotes(words[i]);
    if (!clean) { i++; continue; }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(clean)) { i++; continue; }
    const base = cmdBaseName(clean);
    if (BYPASS_WRAPPERS.has(base)) {
      i++;
      while (i < words.length && words[i].startsWith("-")) {
        const f = words[i++];
        if ((f === "-u" || f === "-g" || f === "-C") && i < words.length) i++;
      }
      continue;
    }
    break;
  }
  return words.slice(i);
}

/** True when a delete target is filesystem root, a bare drive root, a home directory, or a bare wildcard. */
function isCatastrophicDeleteTarget(arg) {
  const clean = stripOuterQuotes(arg);
  if (!clean) return false;
  if (/^[/\\]+(?:\*)?$/.test(clean)) return true; // / or /* or \
  if (/^[A-Za-z]:(?:[/\\]+\*?)?$/.test(clean) || /^\/[A-Za-z](?:\/\*?)?$/.test(clean)) return true; // C:, C:\, C:\*, /c/
  if (/^(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%|\$env:USERPROFILE|\$env:HOME)(?:[/\\]+\*?)?$/i.test(clean)) return true;
  if (/^(?:\.[/\\])?\*(?:\.\*)?$/.test(clean)) return true; // *, ./*, .\*
  return false;
}

/** True when a shell read target is an unambiguous secret file (never .env.example or normal source files). */
function isSecretReadPath(arg) {
  const clean = stripOuterQuotes(arg);
  if (!clean || clean.endsWith("/") || clean.endsWith("\\")) return false;
  const norm = clean.replace(/\\/g, "/");
  const base = norm.split("/").pop() ?? "";
  if (/^\.env(?:\.(?:local|prod(?:uction)?|dev(?:elopment)?|staging|secrets?))?$/i.test(base)) return true;
  if (/(?:^|\/)\.ssh\/id_[^/]+$/i.test(norm) && !/\.pub$/i.test(norm)) return true;
  if (/(?:^|\/)\.claude\/\.credentials(?:\.json)?$/i.test(norm)) return true;
  if (/(?:^|\/)\.aws\/credentials$/i.test(norm)) return true;
  return false;
}

/**
 * Pure bypass-mode guardrail (F185): returns a plain `[bypass guardrail]` reason when `command` is one of four
 * unambiguous catastrophic/irreversible classes (catastrophic recursive delete, force-push, pipe-to-shell, or shell
 * read of secret files), or `undefined` to allow it.
 */
function bypassHazard(command) {
  if (typeof command !== "string" || !command.trim()) return undefined;
  const segs = splitBypassSegments(command);
  let prevBase = "";
  for (const seg of segs) {
    const words = unwrapPrefix(seg.words);
    if (!words.length) { prevBase = ""; continue; }
    const base = cmdBaseName(words[0]);

    // 1. Pipe-to-shell remote execution (curl/wget/irm ... | sh/bash/iex, or process-substitution/iex wrappers).
    if (seg.pipeFromPrev && BYPASS_FETCHERS.has(prevBase) && BYPASS_SHELLS.has(base)) {
      return `[bypass guardrail] Blocked remote pipe-to-shell execution (${prevBase} | ${base}).`;
    }
    if (BYPASS_SHELLS.has(base) && (
      /<\(\s*(?:curl|wget)\b/i.test(seg.raw)
      || ((base === "iex" || base === "invoke-expression") && /\(\s*(?:irm|iwr|invoke-restmethod|invoke-webrequest)\b/i.test(seg.raw))
    )) {
      return `[bypass guardrail] Blocked remote execution (${base}).`;
    }

    // 2. Recursive delete on root, bare drive, home, or bare wildcard.
    const isRm = base === "rm" || base === "rm.exe";
    const isPsRemove = BYPASS_PS_REMOVE.has(base);
    const isCmdRemove = base === "rd" || base === "rmdir" || base === "del" || base === "erase";
    if (isRm || isPsRemove) {
      let recursive = false, afterOpts = false;
      const targets = [];
      for (let i = 1; i < words.length; i++) {
        const w = words[i], clean = stripOuterQuotes(w);
        if (!afterOpts && clean === "--") { afterOpts = true; continue; }
        if (!afterOpts && (clean.startsWith("-") || (isCmdRemove && /^\/[a-z]$/i.test(clean)))) {
          if (isRm && (/^-[A-Za-z]*[rR][A-Za-z]*$/.test(clean) || /^--recursive$/i.test(clean) || /^-Recurse$/i.test(clean))) recursive = true;
          if (isPsRemove && (/^-Recurse$/i.test(clean) || /^-r$/i.test(clean) || (isCmdRemove && /^\/s$/i.test(clean)))) recursive = true;
          const pathVal = /^-(?:Literal)?Path:(.+)$/i.exec(clean)?.[1];
          if (pathVal) targets.push(pathVal);
          continue;
        }
        targets.push(w);
      }
      if (recursive) {
        const bad = targets.find(isCatastrophicDeleteTarget);
        if (bad) return `[bypass guardrail] Blocked recursive delete targeting ${stripOuterQuotes(bad)}.`;
      }
    }

    // 3. Force-push (`git push --force`, `git push -f`, `git push --force-with-lease`).
    if (gitVerb(words) === "push") {
      const pushAt = words.findIndex((w, i) => i > 0 && stripOuterQuotes(w) === "push");
      for (let i = pushAt + 1; i < words.length; i++) {
        const w = stripOuterQuotes(words[i]);
        if (w === "--") break;
        if (BYPASS_PUSH_VAL_FLAGS.has(w)) { i++; continue; }
        if (w === "--force" || w === "--force-with-lease" || w.startsWith("--force-with-lease=") || /^-[A-Za-z0-9]*f[A-Za-z0-9]*$/.test(w)) {
          return `[bypass guardrail] Blocked force-push (${w}); push without force or ask the user.`;
        }
      }
    }

    // 4. Reading/dumping secret files via shell (or `< secretFile` input redirection).
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (w === "<" && i + 1 < words.length && isSecretReadPath(words[i + 1])) {
        return `[bypass guardrail] Blocked reading secret file (${stripOuterQuotes(words[i + 1])}).`;
      }
      if (w.startsWith("<") && w.length > 1 && !w.startsWith("<<") && isSecretReadPath(w.slice(1))) {
        return `[bypass guardrail] Blocked reading secret file (${stripOuterQuotes(w.slice(1))}).`;
      }
    }
    if (BYPASS_READ_CMDS.has(base)) {
      let afterOpts = false;
      for (let i = 1; i < words.length; i++) {
        const w = words[i], clean = stripOuterQuotes(w);
        if (!afterOpts && clean === "--") { afterOpts = true; continue; }
        if (!afterOpts && clean.startsWith("-")) {
          const pathVal = /^-(?:Literal)?Path:(.+)$/i.exec(clean)?.[1];
          if (pathVal && isSecretReadPath(pathVal)) return `[bypass guardrail] Blocked reading secret file (${pathVal}).`;
          const lower = clean.toLowerCase();
          if (BYPASS_READ_VAL_FLAGS.has(lower) || BYPASS_READ_CMD_VAL_FLAGS[base]?.has(clean)) i++;
          continue;
        }
        if (clean.startsWith(">") || clean.startsWith("2>") || clean === "<") { if (clean === ">" || clean === ">>" || clean === "<") i++; continue; }
        if (isSecretReadPath(w)) return `[bypass guardrail] Blocked reading secret file (${clean}).`;
      }
    } else if (BYPASS_SEARCH_CMDS.has(base)) {
      let afterOpts = false, sawExpr = false, skippedPattern = false;
      for (let i = 1; i < words.length; i++) {
        const w = words[i], clean = stripOuterQuotes(w);
        if (!afterOpts && clean === "--") { afterOpts = true; continue; }
        if (!afterOpts && clean.startsWith("-")) {
          if (clean === "-e" || clean === "--regexp" || clean === "-f" || clean === "--file") {
            sawExpr = true;
            if ((clean === "-f" || clean === "--file") && i + 1 < words.length && isSecretReadPath(words[i + 1])) {
              return `[bypass guardrail] Blocked reading secret file (${stripOuterQuotes(words[i + 1])}).`;
            }
          } else if (clean.startsWith("--regexp=") || clean.startsWith("--file=") || /^-[ef].+/.test(clean)) {
            sawExpr = true;
            const fileArg = clean.startsWith("--file=") ? clean.slice(7) : clean.startsWith("-f") ? clean.slice(2) : "";
            if (fileArg && isSecretReadPath(fileArg)) {
              return `[bypass guardrail] Blocked reading secret file (${stripOuterQuotes(fileArg)}).`;
            }
          }
          if (BYPASS_SEARCH_VAL_FLAGS.has(clean) || (base === "awk" && BYPASS_AWK_VAL_FLAGS.has(clean))) i++;
          continue;
        }
        if (clean.startsWith(">") || clean.startsWith("2>") || clean === "<") { if (clean === ">" || clean === ">>" || clean === "<") i++; continue; }
        if (!sawExpr && !skippedPattern) { skippedPattern = true; continue; }
        if (isSecretReadPath(w)) return `[bypass guardrail] Blocked reading secret file (${clean}).`;
      }
    }

    prevBase = base;
  }
  return undefined;
}

/**
 * The PreToolUse output that denies a Bash or PowerShell command, or undefined to let it run: `npm ci` on linked packages in any session,
 * bypass guardrails when ENTOMATICAL_BYPASS_GUARD=1, and the ab-* rules in an ab-* sub-agent. linked is sharedModules, passed in for tests.
 */
function fence(event, linked = sharedModules) {
  const tool = event?.tool_name;
  const command = event?.tool_input?.command;
  if ((tool !== "Bash" && tool !== "PowerShell") || typeof command !== "string") return undefined;
  if (process.env.ENTOMATICAL_BYPASS_GUARD === "1") {
    const hazard = bypassHazard(command);
    if (hazard) return deny(hazard);
  }
  const type = event.agent_type;
  const ab = typeof type === "string" && type.startsWith("ab-");
  if (!ab && !NPM_WORD_RE.test(command)) return undefined;
  let dir = typeof event.cwd === "string" ? event.cwd : "";
  const dirStack = [];
  const gitBash = tool === "Bash" && process.platform === "win32";
  const segments = command.split(SEP_RE);
  for (let s = 0; s < segments.length; s++) {
    const trimmed = segments[s].trim();
    if (!trimmed) continue;
    const words = trimmed.split(WS_RE);
    if (dir) {
      if (POP.test(trimmed)) { if (dirStack.length) dir = dirStack.pop(); }
      else if (PUSH.test(trimmed)) { dirStack.push(dir); dir = moved(dir, trimmed, gitBash); }
      else dir = moved(dir, trimmed, gitBash);
    }
    if (dir && cleanInstall(words) && linked(dir)) return deny(SHARED);
    if (!ab) continue;
    const verb = gitVerb(words);
    if (verb === "push") return deny(`[agent fence] ${type} never pushes; commit and report the commit.`);
    if (!READ_ONLY.has(type)) continue;
    if (REPO_CHANGING.has(verb)) return deny(`[agent fence] ${type} is read-only: no repo-changing git command (${verb}).`);
    if (target(words).some(isState)) return deny(`[agent fence] ${type} is read-only: no writes to .entomatical state or .claude folders.`);
  }
  return undefined;
}

if (require.main === module) {
  readStdin((data) => {
    try {
      const bypassGuard = process.env.ENTOMATICAL_BYPASS_GUARD === "1";
      if (!data || (!bypassGuard && !data.includes("ab-") && !NPM_ANY_RE.test(data))) return;
      if (!data.includes('"Bash"') && !data.includes('"PowerShell"')) return;
      const out = fence(parseJsonSafe(data));
      if (out) process.stdout.write(JSON.stringify(out));
    } catch { /* fail open: the command runs as asked */ }
  });
}
module.exports = { READ_ONLY, bypassHazard, fence, moved, sharedModules };
