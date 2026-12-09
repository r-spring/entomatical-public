// Git operations for task worktrees. No VS Code imports, so test/git.test.js can run them against a throwaway repo.
import { execFile, execFileSync, spawn, type ChildProcess } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { StringDecoder } from "string_decoder";
import { programPath } from "./program";

export interface GitOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

const LOCAL_TIMEOUT_MS = 30_000;
const LONG_TIMEOUT_MS = 120_000;
/** Audit of 4 December 2026, finding 14: commit, merge and push run the repo's hooks (a pre-commit test suite), which can pass two minutes. */
const HOOK_TIMEOUT_MS = 600_000;
const LONG_SUBCOMMANDS = new Set(["fetch", "pull", "ls-remote", "clone", "worktree"]);
const HOOK_SUBCOMMANDS = new Set(["commit", "merge", "push", "hook", "rebase", "cherry-pick", "am"]);
const MAX_CHANGES_DIFF = 4 * 1024 * 1024;
/** Subcommands that never change refs, HEAD or worktrees, so a cached `worktrees` listing survives them. */
const READ_ONLY = new Set(["status", "diff", "log", "show", "rev-parse", "rev-list", "merge-base", "cat-file", "ls-files", "ls-tree",
  "for-each-ref", "show-ref", "describe", "diff-tree", "diff-index", "name-rev", "check-ignore", "check-ref-format", "var", "version",
  "blame", "grep", "cherry", "shortlog", "count-objects", "ls-remote"]);

function gitSubcommand(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-c" || a === "-C" || a === "--git-dir" || a === "--work-tree") { i++; continue; }
    if (a.startsWith("-")) continue;
    return a;
  }
  return undefined;
}

function defaultTimeout(args: string[]): number {
  const sub = gitSubcommand(args) ?? "";
  return HOOK_SUBCOMMANDS.has(sub) ? HOOK_TIMEOUT_MS : LONG_SUBCOMMANDS.has(sub) ? LONG_TIMEOUT_MS : LOCAL_TIMEOUT_MS;
}

function killGitChild(child: ChildProcess, detachedPosix: boolean) {
  const pid = child.pid;
  if (process.platform === "win32") {
    if (pid) execFile(programPath("taskkill"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => {});
    else try { child.kill(); } catch { /* already gone */ }
    return;
  }
  const send = (sig: NodeJS.Signals) => {
    if (detachedPosix && pid) {
      try { process.kill(-pid, sig); return; } catch { /* fall through */ }
    }
    try { child.kill(sig); } catch { /* already gone */ }
  };
  send("SIGTERM");
  const escalate = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) send("SIGKILL");
  }, 1500);
  escalate.unref?.();
}

const GIT_OVERRIDE_ENV = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"] as const;

export function sanitizedGitEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = { ...process.env };
  for (const key of GIT_OVERRIDE_ENV) delete base[key];
  return { ...base, ...env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
}

function gitEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return sanitizedGitEnv(env);
}

export async function hasBranch(repo: string, branch: string): Promise<boolean> {
  if (!branch || branch.startsWith("-")) return false;
  return git(repo, ["show-ref", "--verify", "--quiet", "--", `refs/heads/${branch}`]).then(() => true, () => false);
}

function runGit(cwd: string, args: string[], trim: boolean, env?: NodeJS.ProcessEnv, options?: GitOptions): Promise<string> {
  const signal = options?.signal;
  if (signal?.aborted) return Promise.reject(new Error("git command aborted"));
  const timeoutMs = options?.timeoutMs ?? defaultTimeout(args);
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let abortMsg: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closeWait: ReturnType<typeof setTimeout> | undefined;
    const settle = (err?: Error, out?: string) => {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = undefined; }
      if (closeWait) { clearTimeout(closeWait); closeWait = undefined; }
      signal?.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve(out!);
    };
    const childEnv = gitEnv(env);
    // A worktree add/remove/prune, a commit, checkout or reset can change what `worktree list` prints (its HEAD and branch lines); the
    // cached listing must not outlive one. Anything not known to be read-only counts: dropping the cache is only a spawn.
    const sub = gitSubcommand(args) ?? "";
    const changesWorktrees = sub === "worktree" ? !args.includes("list") : !READ_ONLY.has(sub);
    if (changesWorktrees) invalidateWorktrees(cwd);
    const child = execFile(programPath("git", childEnv), args, { cwd, windowsHide: true, maxBuffer: 1 << 26, env: childEnv }, (err, stdout, stderr) => {
      if (changesWorktrees) invalidateWorktrees(cwd);
      if (settled) return;
      if (abortMsg) { settle(new Error(abortMsg)); return; }
      if (err) {
        const said = `${stdout ?? ""}\n${stderr ?? ""}`.trim();
        settle(new Error(said || err.message));
      } else {
        settle(undefined, trim ? stdout.trim() : stdout);
      }
    });
    const abortWith = (message: string) => {
      if (settled || abortMsg) return;
      abortMsg = message;
      const done = () => settle(new Error(message));
      closeWait = setTimeout(done, 2000);
      closeWait.unref?.();
      child.once("close", done);
      killGitChild(child, false);
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (child.exitCode !== null || child.signalCode !== null) done();
    };
    const onAbort = () => abortWith("git command aborted");
    signal?.addEventListener("abort", onAbort, { once: true });
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      timer = setTimeout(() => {
        const cmd = gitSubcommand(args) ?? args[0] ?? "";
        abortWith(`git ${cmd} timed out after ${Math.round(timeoutMs / 1000)}s`.trim());
      }, timeoutMs);
      timer.unref?.();
    }
    if (signal?.aborted) onAbort();
  });
}

/**
 * Runs git and returns trimmed stdout; a failure throws an Error carrying git's own output (merge conflicts print to stdout, most errors to stderr).
 * Git is started by its full path from PATH (program.ts): by its bare name, Windows would first run a git.exe left in `cwd`, a card's folder.
 * GIT_OPTIONAL_LOCKS=0: a status or diff must never take index.lock in a worktree where an agent may be running its own git command.
 * GIT_TERMINAL_PROMPT=0 + finite timeout: prevents permanent hangs on credential prompts, stalled remotes, or hung hooks.
 */
export function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv, options?: GitOptions): Promise<string> {
  return runGit(cwd, args, true, env, options);
}

/**
 * Runs git and returns untrimmed stdout verbatim. Use for `--porcelain` and `-z` outputs so leading/trailing whitespace in paths is preserved.
 */
export function gitRaw(cwd: string, args: string[], env?: NodeJS.ProcessEnv, options?: GitOptions): Promise<string> {
  return runGit(cwd, args, false, env, options);
}

export interface WorktreeState {
  /** HEAD's commit; "" before the first commit. */
  head: string;
  /** The checked-out branch's short name; "" when HEAD is detached. */
  branch: string;
  clean: boolean;
  entries: { status: string; path: string }[];
}

function nthSpace(s: string, count: number): number {
  let pos = -1;
  for (let i = 0; i < count; i++) if ((pos = s.indexOf(" ", pos + 1)) < 0) return -1;
  return pos;
}

/** Parses `git status --porcelain=v2 --branch -z`: HEAD, branch, and the changed entries (XY status with "." read as " "), from one spawn. */
export function parsePorcelainV2Z(raw: string): WorktreeState {
  let head = "", branch = "";
  const entries: { status: string; path: string }[] = [];
  const parts = raw.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e) continue;
    const kind = e[0];
    if (kind === "#") {
      if (e.startsWith("# branch.oid ")) { const oid = e.slice(13); head = oid === "(initial)" ? "" : oid; }
      else if (e.startsWith("# branch.head ")) { const name = e.slice(14); branch = name === "(detached)" ? "" : name; }
    } else if (kind === "?") entries.push({ status: "??", path: e.slice(2) });
    else if (kind === "1" || kind === "2" || kind === "u") {
      const sp = nthSpace(e, kind === "1" ? 8 : kind === "2" ? 9 : 10);
      if (sp >= 0) entries.push({ status: e.slice(2, 4).replace(/\./g, " "), path: e.slice(sp + 1) });
      if (kind === "2") i++; // the original path follows as its own NUL-separated field
    }
  }
  return { head, branch, clean: entries.length === 0, entries };
}

/** HEAD, branch, clean flag and changed entries in one `git status --porcelain=v2 --branch -z` spawn (untracked: all, unless told). */
export async function gitWorktreeState(cwd: string, options?: GitOptions & { untracked?: "normal" | "all" | "no"; ignoreSubmodules?: "none" | "untracked" | "dirty" | "all" }): Promise<WorktreeState> {
  const args = ["-c", "core.quotePath=false", "status", "--porcelain=v2", "--branch", "-z", `--untracked-files=${options?.untracked ?? "all"}`];
  if (options?.ignoreSubmodules) args.push(`--ignore-submodules=${options.ignoreSubmodules}`);
  return parsePorcelainV2Z(await gitRaw(cwd, args, undefined, options));
}

/** Parses `git status --porcelain -z` output without losing leading/trailing whitespace or C-quoting non-ASCII names. */
export function porcelainZ(raw: string): { status: string; path: string }[] {
  const entries: { status: string; path: string }[] = [];
  const parts = raw.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry) continue;
    const status = entry.slice(0, 2);
    entries.push({ status, path: entry.slice(3) });
    if (status[0] === "R" || status[0] === "C" || status[1] === "R" || status[1] === "C") i++;
  }
  return entries;
}

/**
 * Streams stdout of a git command up to `maxChars` characters, stopping the child early once the cap is exceeded.
 * Prevents buffering huge diffs into RAM or failing with ERR_CHILD_PROCESS_STDIO_MAXBUFFER.
 */
export function gitHead(cwd: string, args: string[], maxChars: number, env?: NodeJS.ProcessEnv, options?: GitOptions): Promise<{ text: string; truncated: boolean }> {
  const signal = options?.signal;
  if (signal?.aborted) return Promise.reject(new Error("git command aborted"));
  const timeoutMs = options?.timeoutMs ?? defaultTimeout(args);
  const detachedPosix = process.platform !== "win32";
  return new Promise<{ text: string; truncated: boolean }>((resolve, reject) => {
    const childEnv = gitEnv(env);
    const child = spawn(programPath("git", childEnv), args, { cwd, windowsHide: true, detached: detachedPosix, stdio: ["ignore", "pipe", "pipe"], env: childEnv });
    const decoder = new StringDecoder("utf8");
    const chunks: string[] = [];
    let length = 0, stderr = "", settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let exitTimer: ReturnType<typeof setTimeout> | undefined;
    const settle = (err?: Error, value?: { text: string; truncated: boolean }) => {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = undefined; }
      if (exitTimer) { clearTimeout(exitTimer); exitTimer = undefined; }
      signal?.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve(value!);
    };
    const stopChild = () => {
      killGitChild(child, detachedPosix);
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    const append = (str: string) => {
      if (!str || settled) return;
      if (length + str.length > maxChars) {
        if (length < maxChars) chunks.push(str.slice(0, maxChars - length));
        stopChild();
        settle(undefined, { text: chunks.join(""), truncated: true });
        return;
      }
      chunks.push(str);
      length += str.length;
    };
    child.stdout.on("data", (buf: Buffer) => append(decoder.write(buf)));
    child.stderr.on("data", (buf: Buffer) => { stderr = (stderr + buf.toString("utf8")).slice(-8192); });
    const onAbort = () => {
      if (settled) return;
      stopChild();
      settle(new Error("git command aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      timer = setTimeout(() => {
        if (settled) return;
        stopChild();
        const cmd = gitSubcommand(args) ?? args[0] ?? "";
        settle(new Error(`git ${cmd} timed out after ${Math.round(timeoutMs / 1000)}s`.trim()));
      }, timeoutMs);
      timer.unref?.();
    }
    child.on("error", (err) => settle(err));
    const finishWith = (code: number | null) => {
      if (settled) return;
      const tail = decoder.end();
      if (tail) append(tail);
      if (settled) return;
      if (code === 0) {
        settle(undefined, { text: chunks.join(""), truncated: false });
      } else {
        const said = `${chunks.join("")}\n${stderr}`.trim();
        settle(new Error(said || `git exited with ${code}`));
      }
    };
    child.on("exit", (code) => {
      if (settled || exitTimer) return;
      exitTimer = setTimeout(() => {
        exitTimer = undefined;
        child.stdout?.destroy();
        child.stderr?.destroy();
        finishWith(code);
      }, 500);
      exitTimer.unref?.();
    });
    child.on("close", (code) => finishWith(code));
    if (signal?.aborted) onAbort();
  });
}

/** The task's work so far: everything in the worktree, committed or not, against where the branch left the repo. */
export async function changes(repo: string, worktree: string, branch: string): Promise<{ diff: string; untracked: string[] }> {
  // The status does not wait for the merge-base and diff: independent reads, one round trip instead of three.
  const [{ text, truncated }, status] = await Promise.all([
    git(repo, ["merge-base", "HEAD", branch]).then((base) => gitHead(worktree, ["-c", "core.quotePath=false", "diff", "--no-ext-diff", "--no-textconv", base], MAX_CHANGES_DIFF)),
    gitRaw(worktree, ["-c", "core.quotePath=false", "status", "--porcelain", "--untracked-files=all", "-z"]),
  ]);
  const diff = truncated ? `${text.trimEnd()}\n\n# [diff truncated at ${MAX_CHANGES_DIFF.toLocaleString("en")} characters]\n` : text.trim();
  const untracked = porcelainZ(status).filter((e) => e.status === "??").map((e) => e.path);
  return { diff, untracked };
}

/**
 * Nothing uncommitted, untracked files and submodule changes included. Audit of 4 December 2026, finding 6: the untracked mode is
 * given, never left to the user's status.showUntrackedFiles ("no" hid them). "normal" answers "is anything untracked" exactly as
 * "all" would, without listing every file inside an untracked folder.
 */
export async function isClean(cwd: string): Promise<boolean> {
  return (await gitRaw(cwd, ["status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none"])) === "";
}

/** How many commits merging `branch` would bring into the repo's current branch that `branch` shares with `other` (a subtask's parent branch); 0 when they share none. */
export async function sharedCommits(repo: string, branch: string, other: string): Promise<number> {
  const base = await git(repo, ["merge-base", branch, other]).catch(() => ""); // no common commit, or a branch already gone
  return base ? Number(await git(repo, ["rev-list", "--count", `HEAD..${base}`])) : 0;
}

/** Merges the task branch into the repo's current branch. Refuses uncommitted changes to tracked files (untracked ones are safe: git will not overwrite one); a conflict is aborted, leaving the repo as it was. */
export async function mergeTask(repo: string, branch: string, beforeMerge?: () => void): Promise<void> {
  if (await gitRaw(repo, ["status", "--porcelain", "--untracked-files=no"])) throw new Error("The repo has uncommitted changes. Commit or stash them, then merge.");
  if (await git(repo, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).then(() => true, () => false)) {
    throw new Error("A merge is already in progress in the main checkout. Finish or abort it, then merge.");
  }
  const branchTip = await git(repo, ["rev-parse", "--verify", `${branch}^{commit}`]);
  if (branch.startsWith("-")) throw new Error(`Invalid merge target ${JSON.stringify(branch)}.`);
  beforeMerge?.();
  try {
    await git(repo, ["merge", "--no-overwrite-ignore", "--no-ff", "--no-edit", "--", branch]);
  } catch (e) {
    const said = (e as Error).message.split("\n").slice(0, 6).join("\n");
    let abortErr: string | undefined;
    const mergeHead = await git(repo, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).catch(() => "");
    if (mergeHead) {
      if (mergeHead !== branchTip) {
        abortErr = "another merge is already in progress";
      } else {
        try {
          await git(repo, ["merge", "--abort"]);
        } catch (ae) {
          abortErr = (ae as Error).message.split("\n").slice(0, 4).join("\n");
        }
      }
    } else {
      const leftover = await gitRaw(repo, ["status", "--porcelain", "--untracked-files=no"]).catch(() => null);
      if (leftover !== "") {
        abortErr = leftover === null ? "could not verify repository cleanliness" : "merge left uncommitted changes in the repo without MERGE_HEAD";
      }
    }
    if (abortErr) {
      throw new Error(`Merge failed: ${said}\nCould not abort the merge (${abortErr}); inspect the repo before continuing.`);
    }
    throw new Error(`Merge failed: ${said}\nThe repo is unchanged; resolve it in a terminal or ask Claude.`);
  }
}

/**
 * Makes a task's worktree at `worktree` on `branch`: a new branch from `base`, or the existing branch checked out. A checkout that
 * fails is undone (the branch this call made, and the folder it filled), so the next Start is not refused with "a branch named …
 * already exists". Seen 30 Oct 2026 in sample-project: three paths passed Windows' 260-character limit inside .entomatical\wt,
 * git stopped partway, and 0.7.3 kept the branch and a half-filled folder with no .git link, so every later Start failed.
 * Returns a warning for the user when the worktree was made but git reported an error after the checkout (a failing hook).
 */
export async function addWorktree(repo: string, worktree: string, branch: string, base: string): Promise<string | undefined> {
  const here = (w: { folder: string }) => !path.relative(w.folder, worktree); // not ===: Windows paths ignore case
  // A checkout cut off before git could clean up (VS Code killed mid-Start): git keeps it listed, locked, its folder partly filled.
  // Any lock, not the literal "locked initializing": git translates that reason. Nothing else locks a folder under .entomatical/wt.
  const unfinished = locked((await worktrees(repo)).find(here)?.lines ?? []);
  // An earlier start's leftover (not a worktree, or git would have listed it; or one git never finished): it may hold files, so it is the user's to delete.
  if (fs.existsSync(worktree) && (unfinished || fs.readdirSync(worktree).length)) {
    throw new Error(`${worktree} is left over from a start that failed partway and is not a git worktree. Check it holds nothing you need, delete it, and Start again.`);
  }
  if (unfinished) await git(repo, ["worktree", "remove", "-f", "-f", "--", worktree]); // its folder is gone; git drops a locked entry only when told twice
  if (branch.startsWith("-")) throw new Error(`Invalid branch name ${JSON.stringify(branch)}.`);
  const made = !(await hasBranch(repo, branch));
  try {
    await git(repo, made ? ["worktree", "add", "-b", branch, worktree, base] : ["worktree", "add", worktree, branch]);
  } catch (e) {
    // Without git's progress line, so its reason comes first: a notification shows the first line, and Finish's error read only
    // "Preparing worktree (checking out 'task/94a532')" while the reason was the line under it (17 November 2026).
    const said = (e as Error).message.split("\n").filter((l) => !/^Preparing worktree \(/.test(l)).join("\n") || (e as Error).message;
    const first = said.split("\n").slice(0, 3).join("\n");
    // A failing post-checkout hook (git-lfs missing, husky) fails the command after a complete checkout. A checkout that really
    // failed is not listed: git removes its own entry then.
    // Listed and unlocked is not enough: git can leave an entry for a folder it never filled. A whole checkout has its .git link and
    // matches HEAD (a reset cut short leaves no index).
    const listed = (await worktrees(repo).catch(() => [])).find(here);
    if (listed && listed.lines.includes(`branch refs/heads/${branch}`) && !locked(listed.lines) && fs.existsSync(path.join(worktree, ".git"))
      && await git(worktree, ["diff", "--no-ext-diff", "--no-textconv", "--quiet", "HEAD"]).then(() => true, () => false)) {
      // The hook's own reason is git's last output; its first lines are the checkout's progress.
      return `The task's worktree was made, but git reported an error after checking it out (a hook, perhaps):\n\n${said.split("\n").filter((l) => l.trim()).slice(-3).join("\n")}`;
    }
    await git(repo, ["worktree", "remove", "-f", "-f", "--", worktree]).catch(() => undefined); // registered or not, depending on where git stopped
    // Retried as in discardWorktree: on Windows a virus scanner or the indexer can hold a file just written for a moment.
    const left = await fs.promises.rm(worktree, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 })
      .then(() => "", () => `\n\nEntomatical could not delete ${worktree}; delete it before the next Start.`);
    if (made) await git(repo, ["branch", "-D", "--", branch]).catch(() => undefined);
    if (!/file ?name too long/i.test(said)) throw new Error(said + left);
    const longPathsOff = process.platform === "win32" && (await git(repo, ["config", "--type=bool", "--get", "core.longpaths"]).catch(() => "")) !== "true"; // unset: git exits 1
    throw new Error((longPathsOff
      ? `Git could not check out the task's worktree: some of the repo's paths pass Windows' 260-character limit inside ${path.dirname(worktree)}. Turn on git's long paths with "git config --global core.longpaths true", then Start again.\n\n${first}`
      : `Git could not check out the task's worktree: a path in the repo is too long for this file system.\n\n${first}`) + left);
  }
  linkModules(repo, worktree);
  return undefined;
}

/**
 * Best effort: a new worktree of a Node project shares the main checkout's node_modules through a link (a junction on Windows, which
 * needs no admin rights), so a task can build and typecheck at once. Without it, sessions hit TS2307 for node-pty and @xterm/headless
 * and improvised junctions by hand (failed tool calls report, 4-6 Nov 2026). Only when the checkout has one and the worktree has none.
 * `npm ci` run through the link empties the main checkout's packages, so hook/agent-fence.js refuses it there (15 Nov 2026).
 */
export function linkModules(repo: string, worktree: string): boolean {
  const target = path.join(path.resolve(repo), "node_modules"), link = path.join(worktree, "node_modules");
  try {
    // An empty node_modules (npm never ran there) is no use to link; npm writes .package-lock.json when it installs.
    if (!fs.existsSync(path.join(worktree, "package.json")) || !fs.existsSync(path.join(target, ".package-lock.json"))) return false;
    if (fs.existsSync(link)) return false;
    try {
      if (fs.lstatSync(link)) {
        try { fs.unlinkSync(link); } catch { fs.rmdirSync(link); }
      }
    } catch { /* link does not exist */ }
    const childEnv = gitEnv();
    // A repo's "node_modules/" ignores a folder, not a link to one: without this, status and Finish's add -A see the link (Linux, 6 Nov 2026).
    const exclude = excludeFile(worktree)
      ?? path.resolve(worktree, execFileSync(programPath("git", childEnv), ["rev-parse", "--git-path", "info/exclude"], { cwd: worktree, windowsHide: true, encoding: "utf8", env: childEnv, timeout: LOCAL_TIMEOUT_MS }).trim());
    const listed = fs.existsSync(exclude) ? fs.readFileSync(exclude, "utf8") : "";
    if (!/^\/?node_modules\r?$/m.test(listed)) {
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      fs.appendFileSync(exclude, `${listed && !listed.endsWith("\n") ? "\n" : ""}/node_modules\n`);
    }
    fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
    return true;
  } catch {
    return false; // a worktree without it still works; npm ci fills it
  }
}

/**
 * `git rev-parse --git-path info/exclude` read from the files git itself reads, with no git spawned: a linked worktree's .git file
 * names its private folder, whose `commondir` names the shared one that holds info/exclude. Undefined for any layout it does not know
 * (GIT_DIR or GIT_COMMON_DIR set, a .git file without gitdir:), so the caller asks git.
 */
function excludeFile(worktree: string): string | undefined {
  try {
    const dotGit = path.join(worktree, ".git");
    if (fs.statSync(dotGit).isDirectory()) return path.join(dotGit, "info", "exclude");
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotGit, "utf8"));
    if (!m) return undefined;
    const gitDir = path.resolve(worktree, m[1]);
    let common = gitDir;
    try { common = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, "commondir"), "utf8").trim()); } catch { /* not linked: its own */ }
    return path.join(common, "info", "exclude");
  } catch {
    return undefined;
  }
}

/** Removes the node_modules link itself, never what it points at, before a worktree folder is deleted. */
export function unlinkModules(worktree: string): void {
  const link = path.join(worktree, "node_modules");
  try {
    if (fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link);
  } catch {
    // none, or a real folder the task installed: the folder's own delete handles it
  }
}

type WorktreeList = { folder: string; lines: string[] }[];
/** Short enough that a worktree made outside Entomatical shows within a breath; long enough that one Start or Finish asks git once. */
const WORKTREES_TTL_MS = 2_000;
const worktreesCache = new Map<string, { at: number; pending: boolean; list: Promise<WorktreeList> }>();

/**
 * Forgets the cached `worktrees` listings. Every worktree add/remove/move/prune run through git() calls it; anything that changes
 * worktrees another way (a folder deleted by hand) should too. All repos at once: a worktree command run in a worktree's folder
 * changes its main repo's listing, and there are a handful of entries at most.
 */
export function invalidateWorktrees(_repo?: string): void {
  worktreesCache.clear();
}

/**
 * The repo's worktrees as `git worktree list --porcelain` lists them: each folder (resolved: git prints C:/... on Windows) with its lines.
 * Concurrent and back-to-back callers (a batch Start, the board's sweeps) share one spawn: the listing is kept for 2 s, a call made while
 * one is running waits for it, and a failure is never kept. Callers must not mutate the arrays.
 */
export function worktrees(repo: string): Promise<WorktreeList> {
  const resolved = path.resolve(repo), key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  const now = Date.now(), hit = worktreesCache.get(key);
  if (hit && (hit.pending || now - hit.at < WORKTREES_TTL_MS)) return hit.list;
  const entry = {
    at: now,
    pending: true,
    list: git(repo, ["worktree", "list", "--porcelain"]).then((out) => out.split(/\r?\n\r?\n/).map((b) => b.split(/\r?\n/))
      .flatMap((lines) => lines[0].startsWith("worktree ") ? [{ folder: path.resolve(lines[0].slice("worktree ".length)), lines }] : [])),
  };
  entry.list.then(() => { entry.pending = false; entry.at = Date.now(); }, () => { if (worktreesCache.get(key) === entry) worktreesCache.delete(key); });
  worktreesCache.set(key, entry);
  return entry.list;
}

/** Locked: git is still checking it out or was cut off partway (`locked initializing`), or the user locked it. Entomatical never locks one. */
export const locked = (lines: string[]) => lines.some((l) => l === "locked" || l.startsWith("locked "));

/** `folder` is under <repo>/.entomatical/wt (or the retired speech edition's .entomatical-speech/wt), the only places Entomatical makes worktrees. */
export function inWorktreeRoot(repo: string, folder: string, dirs = [".entomatical", ".entomatical-speech"]): boolean {
  return dirs.some((d) => {
    const relative = path.relative(path.join(path.resolve(repo), d, "wt"), path.resolve(folder));
    return !!relative && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
  });
}

/**
 * F181: what a card's branch held, read just before the branch is deleted (discardWorktree), for the Done-card index: its tip, and the
 * files of the commits made on it. The branch's own reflog says which those are ("commit: …" and "commit (amend): …"), so a merge of
 * the target, or a fast-forward onto it, adds none of the target's files. Read-only; a branch with no commit of its own leaves no record.
 */
export interface BranchRecord { commit: string; files: string[] }
const branchRecords = new Map<string, BranchRecord>();
const branchKey = (repo: string, branch: string) => `${path.resolve(repo)}\n${branch}`;
/** The record of a branch deleted in this window, once: the card that is Done takes it for its index line. */
export function takeBranchRecord(repo: string, branch: string): BranchRecord | undefined {
  const key = branchKey(repo, branch), record = branchRecords.get(key);
  branchRecords.delete(key);
  return record;
}
async function recordBranch(repo: string, branch: string): Promise<void> {
  const ref = `refs/heads/${branch}`;
  const tip = await git(repo, ["rev-parse", "--verify", "--quiet", ref]);
  const own = [...new Set((await git(repo, ["reflog", "show", "--format=%H%x09%gs", ref])).split(/\r?\n/)
    .flatMap((line) => { const [sha, what = ""] = line.split("\t"); return /^commit(?: \(amend\))?: /.test(what) ? [sha] : []; }))].slice(0, 150);
  if (!tip || !own.length) return;
  const files = [...new Set((await git(repo, ["-c", "core.quotePath=false", "show", "--no-renames", "--format=", "--name-only", ...own])).split(/\r?\n/).filter(Boolean))];
  branchRecords.delete(branchKey(repo, branch));
  branchRecords.set(branchKey(repo, branch), { commit: tip, files: files.slice(0, 200) });
  while (branchRecords.size > 64) branchRecords.delete(branchRecords.keys().next().value as string); // records nobody took (a refused start)
}

/** Removes a task's worktree folder and branch. Only folders under <repo>\.entomatical\wt are ever removed. */
export async function discardWorktree(repo: string, worktree: string, branch: string, legacySpeech = false): Promise<void> {
  // Audit of 3 December 2026, finding 2: only a card's own branch is ever deleted, never "main" or a name git would take as an option.
  if (typeof branch !== "string" || !/^task\/[A-Za-z0-9_-]{1,128}$/.test(branch)) throw new Error(`${JSON.stringify(String(branch).slice(0, 60))} is not a card's branch (task/<id>), so nothing was deleted.`);
  if (!inWorktreeRoot(repo, worktree, [legacySpeech ? ".entomatical-speech" : ".entomatical"])) throw new Error(`${worktree} is not a task worktree of this repo.`);
  await recordBranch(repo, branch).catch(() => undefined); // F181: never in the way of the delete
  // May fail: already gone, locked or in use. The steps below finish the job or throw. No global prune: it would also drop the user's
  // own worktrees on a drive that is not mounted; remove --force already clears this folder's entry when the folder is missing.
  // The shared node_modules link goes first, so no delete below can reach through it into the main checkout's packages.
  unlinkModules(path.resolve(worktree));
  await git(repo, ["worktree", "remove", "--force", "--", worktree]).catch(() => undefined);
  if (await hasBranch(repo, branch)) await git(repo, ["branch", "-D", "--", branch]); // already deleted is fine; a branch git will not delete (locked worktree) throws
  // What git left behind; a folder still in use throws. On Windows a session just stopped can hold its working folder for a moment
  // (31 Oct 2026: Stop, then "Delete card and worktree", failed with EPERM), so a busy folder is retried for about 4 s, without blocking.
  await fs.promises.rm(path.resolve(worktree), { recursive: true, force: true, maxRetries: 10, retryDelay: 400 });
}
