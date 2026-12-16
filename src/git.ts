// Git operations for task worktrees. No VS Code imports.
import { execFileSync, spawn } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { StringDecoder } from "string_decoder";
import { killProcessTree, programPath } from "./program";
import { errMsg, tryOr } from "./util";

export interface GitOptions { timeoutMs?: number; signal?: AbortSignal }

const LOCAL_TIMEOUT_MS = 30_000, LONG_TIMEOUT_MS = 120_000, HOOK_TIMEOUT_MS = 600_000;
const LONG_SUBCOMMANDS = new Set(["fetch", "pull", "ls-remote", "clone", "worktree", "submodule"]);
const HOOK_SUBCOMMANDS = new Set(["commit", "merge", "push", "hook", "rebase", "cherry-pick", "am"]);
const MAX_CHANGES_DIFF = 4 * 1024 * 1024;
const READ_ONLY = new Set(["status", "diff", "log", "show", "rev-parse", "rev-list", "merge-base", "cat-file", "ls-files", "ls-tree",
  "for-each-ref", "show-ref", "describe", "diff-tree", "diff-index", "name-rev", "check-ignore", "check-ref-format", "var", "version",
  "blame", "grep", "cherry", "shortlog", "count-objects", "ls-remote"]);

function gitSubcommand(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-c" || a === "-C" || a === "--git-dir" || a === "--work-tree") { i++; continue; }
    if (!a.startsWith("-")) return a;
  }
  return undefined;
}

function defaultTimeout(args: string[]): number {
  const sub = gitSubcommand(args) ?? "";
  return HOOK_SUBCOMMANDS.has(sub) ? HOOK_TIMEOUT_MS : LONG_SUBCOMMANDS.has(sub) ? LONG_TIMEOUT_MS : LOCAL_TIMEOUT_MS;
}

const GIT_OVERRIDE_ENV = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"] as const;
export function sanitizedGitEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = { ...process.env };
  for (const key of GIT_OVERRIDE_ENV) delete base[key];
  return { ...base, ...env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
}
export async function hasBranch(repo: string, branch: string): Promise<boolean> {
  return !!branch && !branch.startsWith("-") && git(repo, ["show-ref", "--verify", "--quiet", "--", `refs/heads/${branch}`]).then(() => true, () => false);
}
export async function resolveGitDir(cwd: string): Promise<{ gitDir: string; commonDir: string } | undefined> {
  try {
    const dotGit = path.join(cwd, ".git"), st = await fs.promises.lstat(dotGit);
    if (st.isDirectory()) return { gitDir: dotGit, commonDir: dotGit };
    if (!st.isFile()) return undefined;
    const raw = (await fs.promises.readFile(dotGit, "utf8")).trim();
    if (!raw.startsWith("gitdir:")) return undefined;
    const gitDir = path.resolve(cwd, raw.slice(7).trim()), commonRaw = await fs.promises.readFile(path.join(gitDir, "commondir"), "utf8").catch(() => "");
    return { gitDir, commonDir: commonRaw.trim() ? path.resolve(gitDir, commonRaw.trim()) : gitDir };
  } catch { return undefined; }
}
export async function readHeadBranch(cwd: string): Promise<string> {
  const dirs = await resolveGitDir(cwd);
  if (dirs) {
    try {
      const head = (await fs.promises.readFile(path.join(dirs.gitDir, "HEAD"), "utf8")).trim();
      if (head.startsWith("ref:") && head.slice(4).trim().startsWith("refs/heads/")) return head.slice(4).trim().slice("refs/heads/".length);
      if (/^[0-9a-f]{40,64}$/i.test(head)) return "HEAD";
    } catch { /* fall back */ }
  }
  return git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
}
async function readRefFromCommon(commonDir: string, ref: string): Promise<string | undefined> {
  const loose = await fs.promises.readFile(path.join(commonDir, ref), "utf8").then((s) => s.trim(), () => "");
  if (/^[0-9a-f]{40,64}$/i.test(loose)) return loose;
  if (loose.startsWith("ref:")) return readRefFromCommon(commonDir, loose.slice(4).trim());
  const packed = await fs.promises.readFile(path.join(commonDir, "packed-refs"), "utf8").catch(() => ""), suffix = ` ${ref}`;
  for (const line of packed.split(/\r?\n/)) {
    if (!line || line[0] === "#" || line[0] === "^" || !line.endsWith(suffix)) continue;
    const sha = line.slice(0, line.length - suffix.length).trim();
    if (/^[0-9a-f]{40,64}$/i.test(sha)) return sha;
  }
  return undefined;
}
export async function readHeadSha(cwd: string): Promise<string> {
  const dirs = await resolveGitDir(cwd);
  if (dirs) {
    try {
      const head = (await fs.promises.readFile(path.join(dirs.gitDir, "HEAD"), "utf8")).trim();
      if (/^[0-9a-f]{40,64}$/i.test(head)) return head;
      if (head.startsWith("ref:")) { const sha = await readRefFromCommon(dirs.commonDir, head.slice(4).trim()); if (sha) return sha; }
    } catch { /* fall back */ }
  }
  return git(cwd, ["rev-parse", "HEAD"]);
}

/** Reads `branch.<target>.remote`, `branch.<target>.merge`, and `remote.<r>.url` from `.git/config`. */
export async function readBranchUpstreamFast(repo: string, target: string): Promise<{ remote: string; merge: string; remoteHasUrl?: boolean } | undefined> {
  const dirs = await resolveGitDir(repo);
  if (!dirs) return undefined;
  const raw = await fs.promises.readFile(path.join(dirs.commonDir, "config"), "utf8").catch(() => undefined);
  if (raw === undefined || /^\s*\[include(?:if)?[\s\]]/im.test(raw)) return undefined;
  let section = "", subsection = "", remote = "", merge = "";
  const remoteUrls = new Set<string>();
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line[0] === "#" || line[0] === ";") continue;
    if (line[0] === "[") {
      const m = /^\[([^\s"\]]+)(?:\s+"((?:\\.|[^"\\])*)")?\s*\]/.exec(line);
      section = m ? m[1].toLowerCase() : "";
      subsection = m && m[2] !== undefined ? m[2].replace(/\\(.)/g, "$1") : "";
      continue;
    }
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    let val = line.slice(eq + 1).trim();
    // Git escapes backslashes even in unquoted Windows paths. Delegate the
    // full quoting and continuation grammar to git config for these values.
    if (section === "branch" && subsection === target && (key === "remote" || key === "merge")
        && /[\\"]/.test(val)) return undefined;
    val = val.startsWith('"') && val.endsWith('"') && val.length >= 2 ? val.slice(1, -1).replace(/\\(.)/g, "$1") : val.replace(/\s+[#;].*$/, "").trim();
    if (section === "branch" && subsection === target) {
      if (key === "remote") remote = val;
      else if (key === "merge") merge = val;
    } else if (section === "remote" && key === "url" && val) remoteUrls.add(subsection);
  }
  return { remote, merge, ...(remote ? { remoteHasUrl: remoteUrls.has(remote) } : {}) };
}

function runGit(cwd: string, args: string[], trim: boolean, env?: NodeJS.ProcessEnv, options?: GitOptions): Promise<string> {
  const signal = options?.signal;
  if (signal?.aborted) return Promise.reject(new Error("git command aborted"));
  const timeoutMs = options?.timeoutMs ?? defaultTimeout(args);
  return new Promise<string>((resolve, reject) => {
    let settled = false, abortMsg: string | undefined, timer: ReturnType<typeof setTimeout> | undefined, closeWait: ReturnType<typeof setTimeout> | undefined;
    const settle = (err?: Error, out?: string) => {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = undefined; }
      if (closeWait) { clearTimeout(closeWait); closeWait = undefined; }
      signal?.removeEventListener("abort", onAbort);
      if (err) reject(err); else resolve(out!);
    };
    const childEnv = sanitizedGitEnv(env), sub = gitSubcommand(args) ?? "";
    const changesWorktrees = sub === "worktree" ? !args.includes("list") : !READ_ONLY.has(sub);
    if (changesWorktrees) invalidateWorktrees(cwd);
    const detachedPosix = process.platform !== "win32", maxBuffer = 1 << 26;
    const child = spawn(programPath("git", childEnv), args, { cwd, windowsHide: true, detached: detachedPosix, stdio: ["ignore", "pipe", "pipe"], env: childEnv });
    const stdoutChunks: Buffer[] = [], stderrChunks: Buffer[] = [];
    let stdoutBytes = 0, stderrBytes = 0;
    const abortWith = (message: string) => {
      if (settled || abortMsg) return;
      abortMsg = message;
      const done = () => { if (changesWorktrees) invalidateWorktrees(cwd); settle(new Error(message)); };
      (closeWait = setTimeout(done, 2000)).unref?.();
      child.once("close", done);
      killProcessTree(child, detachedPosix, 1500, { killGroupWhenExited: true, winFallback: false });
      child.stdout?.destroy(); child.stderr?.destroy();
      if (child.exitCode !== null || child.signalCode !== null) done();
    };
    child.stdout.on("data", (buf: Buffer) => {
      if (settled || abortMsg) return;
      stdoutBytes += buf.length;
      if (stdoutBytes > maxBuffer) return abortWith("git stdout maxBuffer exceeded");
      stdoutChunks.push(buf);
    });
    child.stderr.on("data", (buf: Buffer) => {
      if (settled || abortMsg) return;
      stderrBytes += buf.length;
      if (stderrBytes > maxBuffer) return abortWith("git stderr maxBuffer exceeded");
      stderrChunks.push(buf);
    });
    child.on("error", (err) => {
      if (changesWorktrees) invalidateWorktrees(cwd);
      if (settled) return;
      settle(abortMsg ? new Error(abortMsg) : err);
    });
    child.on("close", (code, sig) => {
      if (changesWorktrees) invalidateWorktrees(cwd);
      if (settled) return;
      if (abortMsg) return settle(new Error(abortMsg));
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (code === 0 && !sig) settle(undefined, trim ? stdout.trim() : stdout);
      else settle(new Error(`${stdout}\n${stderr}`.trim() || (sig ? `git killed by ${sig}` : `git exited with ${code}`)));
    });
    const onAbort = () => abortWith("git command aborted");
    signal?.addEventListener("abort", onAbort, { once: true });
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) (timer = setTimeout(() => abortWith(`git ${sub || args[0] || ""} timed out after ${Math.round(timeoutMs / 1000)}s`.trim()), timeoutMs)).unref?.();
    if (signal?.aborted) onAbort();
  });
}
export const git = (cwd: string, args: string[], env?: NodeJS.ProcessEnv, options?: GitOptions) => runGit(cwd, args, true, env, options);
export const gitRaw = (cwd: string, args: string[], env?: NodeJS.ProcessEnv, options?: GitOptions) => runGit(cwd, args, false, env, options);

export interface WorktreeState { head: string; branch: string; clean: boolean; entries: { status: string; path: string }[] }

function nthSpace(s: string, count: number): number {
  let pos = -1;
  for (let i = 0; i < count; i++) if ((pos = s.indexOf(" ", pos + 1)) < 0) return -1;
  return pos;
}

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
      if (kind === "2") i++;
    }
  }
  return { head, branch, clean: entries.length === 0, entries };
}

export async function gitWorktreeState(cwd: string, options?: GitOptions & { untracked?: "normal" | "all" | "no"; ignoreSubmodules?: "none" | "untracked" | "dirty" | "all" }): Promise<WorktreeState> {
  const args = ["-c", "core.quotePath=false", "status", "--porcelain=v2", "--branch", "-z", `--untracked-files=${options?.untracked ?? "all"}`];
  if (options?.ignoreSubmodules) args.push(`--ignore-submodules=${options.ignoreSubmodules}`);
  return parsePorcelainV2Z(await gitRaw(cwd, args, undefined, options));
}

export function porcelainZ(raw: string): { status: string; path: string }[] {
  const entries: { status: string; path: string }[] = [], parts = raw.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry) continue;
    const status = entry.slice(0, 2);
    entries.push({ status, path: entry.slice(3) });
    if (status[0] === "R" || status[0] === "C" || status[1] === "R" || status[1] === "C") i++;
  }
  return entries;
}

/** Streams stdout of a git command up to `maxChars` characters, stopping the child early once exceeded. */
export function gitHead(cwd: string, args: string[], maxChars: number, env?: NodeJS.ProcessEnv, options?: GitOptions): Promise<{ text: string; truncated: boolean }> {
  const signal = options?.signal;
  if (signal?.aborted) return Promise.reject(new Error("git command aborted"));
  const timeoutMs = options?.timeoutMs ?? defaultTimeout(args), detachedPosix = process.platform !== "win32";
  return new Promise<{ text: string; truncated: boolean }>((resolve, reject) => {
    const childEnv = sanitizedGitEnv(env), child = spawn(programPath("git", childEnv), args, { cwd, windowsHide: true, detached: detachedPosix, stdio: ["ignore", "pipe", "pipe"], env: childEnv });
    const decoder = new StringDecoder("utf8"), chunks: string[] = [];
    let length = 0, stderr = "", settled = false, timer: ReturnType<typeof setTimeout> | undefined, exitTimer: ReturnType<typeof setTimeout> | undefined;
    const settle = (err?: Error, value?: { text: string; truncated: boolean }) => {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = undefined; }
      if (exitTimer) { clearTimeout(exitTimer); exitTimer = undefined; }
      signal?.removeEventListener("abort", onAbort);
      if (err) reject(err); else resolve(value!);
    };
    const stopChild = () => { killProcessTree(child, detachedPosix, 1500, { killGroupWhenExited: true, winFallback: false }); child.stdout?.destroy(); child.stderr?.destroy(); };
    const append = (str: string) => {
      if (!str || settled) return;
      if (length + str.length > maxChars) {
        if (length < maxChars) chunks.push(str.slice(0, maxChars - length));
        stopChild(); settle(undefined, { text: chunks.join(""), truncated: true }); return;
      }
      chunks.push(str); length += str.length;
    };
    child.stdout.on("data", (buf: Buffer) => append(decoder.write(buf)));
    child.stderr.on("data", (buf: Buffer) => { stderr = (stderr + buf.toString("utf8")).slice(-8192); });
    const onAbort = () => { if (!settled) { stopChild(); settle(new Error("git command aborted")); } };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      (timer = setTimeout(() => { if (!settled) { stopChild(); settle(new Error(`git ${gitSubcommand(args) ?? args[0] ?? ""} timed out after ${Math.round(timeoutMs / 1000)}s`.trim())); } }, timeoutMs)).unref?.();
    }
    child.on("error", (err) => settle(err));
    const finishWith = (code: number | null) => {
      if (settled) return;
      const tail = decoder.end();
      if (tail) append(tail);
      if (settled) return;
      if (code === 0) settle(undefined, { text: chunks.join(""), truncated: false });
      else settle(new Error(`${chunks.join("")}\n${stderr}`.trim() || `git exited with ${code}`));
    };
    child.on("exit", (code) => { if (!settled && !exitTimer) (exitTimer = setTimeout(() => { exitTimer = undefined; child.stdout?.destroy(); child.stderr?.destroy(); finishWith(code); }, 500)).unref?.(); });
    child.on("close", (code) => finishWith(code));
    if (signal?.aborted) onAbort();
  });
}

export async function changes(repo: string, worktree: string, branch: string): Promise<{ diff: string; untracked: string[] }> {
  const [{ text, truncated }, status] = await Promise.all([
    git(repo, ["merge-base", "HEAD", branch]).then((base) => gitHead(worktree, ["-c", "core.quotePath=false", "diff", "--no-ext-diff", "--no-textconv", base], MAX_CHANGES_DIFF)),
    gitRaw(worktree, ["-c", "core.quotePath=false", "status", "--porcelain", "--untracked-files=all", "-z"]),
  ]);
  const diff = truncated ? `${text.trimEnd()}\n\n# [diff truncated at ${MAX_CHANGES_DIFF.toLocaleString("en")} characters]\n` : text.trim();
  return { diff, untracked: porcelainZ(status).filter((e) => e.status === "??").map((e) => e.path) };
}

export async function isClean(cwd: string): Promise<boolean> {
  return (await gitRaw(cwd, ["status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none"])) === "";
}

export async function sharedCommits(repo: string, branch: string, other: string): Promise<number> {
  const base = await git(repo, ["merge-base", branch, other]).catch(() => "");
  return base ? Number(await git(repo, ["rev-list", "--count", `HEAD..${base}`])) : 0;
}

export async function mergeTask(repo: string, branch: string, beforeMerge?: () => void): Promise<void> {
  if (await gitRaw(repo, ["status", "--porcelain", "--untracked-files=no"])) throw new Error("The repo has uncommitted changes. Commit or stash them, then merge.");
  if (await git(repo, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).then(() => true, () => false)) {
    throw new Error("A merge is already in progress in the main checkout. Finish or abort it, then merge.");
  }
  const branchTip = await git(repo, ["rev-parse", "--verify", `${branch}^{commit}`]);
  if (branch.startsWith("-")) throw new Error(`Invalid merge target ${JSON.stringify(branch)}.`);
  beforeMerge?.();
  try { await git(repo, ["merge", "--no-overwrite-ignore", "--no-ff", "--no-edit", "--", branch]); }
  catch (e) {
    const said = errMsg(e).split("\n").slice(0, 6).join("\n");
    let abortErr: string | undefined;
    const mergeHead = await git(repo, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).catch(() => "");
    if (mergeHead) {
      if (mergeHead !== branchTip) abortErr = "another merge is already in progress";
      else try { await git(repo, ["merge", "--abort"]); } catch (ae) { abortErr = errMsg(ae).split("\n").slice(0, 4).join("\n"); }
    } else {
      const leftover = await gitRaw(repo, ["status", "--porcelain", "--untracked-files=no"]).catch(() => null);
      if (leftover !== "") abortErr = leftover === null ? "could not verify repository cleanliness" : "merge left uncommitted changes in the repo without MERGE_HEAD";
    }
    if (abortErr) throw new Error(`Merge failed: ${said}\nCould not abort the merge (${abortErr}); inspect the repo before continuing.`);
    throw new Error(`Merge failed: ${said}\nThe repo is unchanged; resolve it in a terminal or ask Claude.`);
  }
}

export interface AddWorktreeOptions { branchExists?: boolean; worktreesList?: WorktreeList }

export async function addWorktree(repo: string, worktree: string, branch: string, base: string, opts?: AddWorktreeOptions): Promise<string | undefined> {
  const target = worktreePath(worktree), here = (w: { folder: string }) => !path.relative(worktreePath(w.folder), target);
  const list = opts?.worktreesList ?? await worktrees(repo);
  const unfinished = locked(list.find(here)?.lines ?? []);
  if (fs.existsSync(worktree) && (unfinished || fs.readdirSync(worktree).length)) {
    throw new Error(`${worktree} is left over from a start that failed partway and is not a git worktree. Check it holds nothing you need, delete it, and Start again.`);
  }
  if (unfinished) await git(repo, ["worktree", "remove", "-f", "-f", "--", worktree]);
  if (branch.startsWith("-")) throw new Error(`Invalid branch name ${JSON.stringify(branch)}.`);
  const made = opts?.branchExists !== undefined ? !opts.branchExists : !(await hasBranch(repo, branch));
  try {
    await git(repo, made ? ["worktree", "add", "-b", branch, worktree, base] : ["worktree", "add", worktree, branch]);
  } catch (e) {
    const msg = errMsg(e);
    const said = msg.split("\n").filter((l) => !/^Preparing worktree \(/.test(l)).join("\n") || msg;
    const first = said.split("\n").slice(0, 3).join("\n");
    const listed = (await worktrees(repo).catch(() => [])).find(here);
    if (listed && listed.lines.includes(`branch refs/heads/${branch}`) && !locked(listed.lines) && fs.existsSync(path.join(worktree, ".git"))
      && await git(worktree, ["diff", "--no-ext-diff", "--no-textconv", "--quiet", "HEAD"]).then(() => true, () => false)) {
      return `The task's worktree was made, but git reported an error after checking it out (a hook, perhaps):\n\n${said.split("\n").filter((l) => l.trim()).slice(-3).join("\n")}`;
    }
    await git(repo, ["worktree", "remove", "-f", "-f", "--", worktree]).catch(() => undefined);
    const left = await fs.promises.rm(worktree, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 })
      .then(() => "", () => `\n\nEntomatical could not delete ${worktree}; delete it before the next Start.`);
    if (made) await git(repo, ["branch", "-D", "--", branch]).catch(() => undefined);
    if (!/file ?name too long/i.test(said)) throw new Error(said + left);
    const longPathsOff = process.platform === "win32" && (await git(repo, ["config", "--type=bool", "--get", "core.longpaths"]).catch(() => "")) !== "true";
    throw new Error((longPathsOff
      ? `Git could not check out the task's worktree: some of the repo's paths pass Windows' 260-character limit inside ${path.dirname(worktree)}. Turn on git's long paths with "git config --global core.longpaths true", then Start again.\n\n${first}`
      : `Git could not check out the task's worktree: a path in the repo is too long for this file system.\n\n${first}`) + left);
  }
  await linkModulesAsync(repo, worktree);
  return undefined;
}

export async function warmSpareWorktree(repo: string, sparePath: string, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  if (fs.existsSync(path.join(sparePath, ".git"))) { await linkModulesAsync(repo, sparePath).catch(() => false); return true; }
  const cleanup = async (abort?: AbortSignal) => {
    await git(repo, ["worktree", "remove", "-f", "-f", "--", sparePath], undefined, abort ? { signal: abort } : undefined).catch(() => undefined);
    await fs.promises.rm(sparePath, { recursive: true, force: true }).catch(() => undefined);
  };
  try {
    await fs.promises.mkdir(path.dirname(sparePath), { recursive: true });
    if (fs.existsSync(sparePath)) await cleanup(signal);
    if (signal?.aborted) return false;
    await git(repo, ["worktree", "add", "--detach", sparePath, "HEAD"], undefined, { signal });
    await linkModulesAsync(repo, sparePath).catch(() => false);
    return true;
  } catch { await cleanup(); return false; }
}
export async function claimSpareWorktree(repo: string, sparePath: string, worktree: string, branch: string): Promise<boolean> {
  if (branch.startsWith("-") || !fs.existsSync(path.join(sparePath, ".git")) || fs.existsSync(worktree)) return false;
  let moved = false, branchCreated = false;
  try {
    const [repoSha, spareSha] = await Promise.all([readHeadSha(repo), readHeadSha(sparePath)]);
    if (!repoSha || !spareSha) return false;
    await git(repo, ["worktree", "move", sparePath, worktree]); moved = true;
    await git(worktree, repoSha === spareSha ? ["checkout", "-q", "-b", branch] : ["checkout", "-q", "-f", "-b", branch, repoSha]);
    branchCreated = true;
    await linkModulesAsync(repo, worktree).catch(() => false);
    return true;
  } catch {
    if (moved) {
      await git(repo, ["worktree", "remove", "-f", "-f", "--", worktree]).catch(() => undefined);
      await fs.promises.rm(worktree, { recursive: true, force: true }).catch(() => undefined);
      if (branchCreated) await git(repo, ["branch", "-D", "--", branch]).catch(() => undefined);
    }
    return false;
  }
}
export async function linkModulesAsync(repo: string, worktree: string): Promise<boolean> {
  const target = path.resolve(repo, "node_modules"), link = path.join(worktree, "node_modules");
  try {
    await Promise.all([fs.promises.access(path.join(worktree, "package.json")), fs.promises.access(path.join(target, ".package-lock.json"))]);
    const existing = await fs.promises.lstat(link).catch((err: NodeJS.ErrnoException) => { if (err.code !== "ENOENT") throw err; return undefined; });
    if (existing) {
      if (!existing.isSymbolicLink()) return false;
      try { await fs.promises.stat(link); return false; } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
      await fs.promises.unlink(link);
    }
    const dirs = await resolveGitDir(worktree);
    const exclude = dirs ? path.join(dirs.commonDir, "info", "exclude") : path.resolve(worktree, await git(worktree, ["rev-parse", "--git-path", "info/exclude"]));
    const listed = await fs.promises.readFile(exclude, "utf8").catch((err: NodeJS.ErrnoException) => { if (err.code !== "ENOENT") throw err; return ""; });
    if (!/^\/?node_modules\r?$/m.test(listed)) {
      await fs.promises.mkdir(path.dirname(exclude), { recursive: true });
      await fs.promises.appendFile(exclude, `${listed && !listed.endsWith("\n") ? "\n" : ""}/node_modules\n`);
    }
    await fs.promises.symlink(target, link, process.platform === "win32" ? "junction" : "dir");
    return true;
  } catch { return false; }
}
export function linkModules(repo: string, worktree: string): boolean {
  const target = path.join(path.resolve(repo), "node_modules"), link = path.join(worktree, "node_modules");
  try {
    if (!fs.existsSync(path.join(worktree, "package.json")) || !fs.existsSync(path.join(target, ".package-lock.json")) || fs.existsSync(link)) return false;
    try { if (fs.lstatSync(link)) try { fs.unlinkSync(link); } catch { fs.rmdirSync(link); } } catch { /* absent */ }
    const childEnv = sanitizedGitEnv(), exclude = excludeFile(worktree)
      ?? path.resolve(worktree, execFileSync(programPath("git", childEnv), ["rev-parse", "--git-path", "info/exclude"], { cwd: worktree, windowsHide: true, encoding: "utf8", env: childEnv, timeout: LOCAL_TIMEOUT_MS }).trim());
    const listed = fs.existsSync(exclude) ? fs.readFileSync(exclude, "utf8") : "";
    if (!/^\/?node_modules\r?$/m.test(listed)) { fs.mkdirSync(path.dirname(exclude), { recursive: true }); fs.appendFileSync(exclude, `${listed && !listed.endsWith("\n") ? "\n" : ""}/node_modules\n`); }
    fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
    return true;
  } catch { return false; }
}
function excludeFile(worktree: string): string | undefined {
  return tryOr(() => {
    const dotGit = path.join(worktree, ".git");
    if (fs.statSync(dotGit).isDirectory()) return path.join(dotGit, "info", "exclude");
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotGit, "utf8"));
    if (!m) return undefined;
    const gitDir = path.resolve(worktree, m[1]);
    return path.join(tryOr(() => path.resolve(gitDir, fs.readFileSync(path.join(gitDir, "commondir"), "utf8").trim()), gitDir), "info", "exclude");
  }, undefined);
}
export function unlinkModules(worktree: string): void { tryOr(() => { const l = path.join(worktree, "node_modules"); if (fs.lstatSync(l).isSymbolicLink()) fs.unlinkSync(l); }, undefined); }

type WorktreeList = { folder: string; lines: string[] }[];
const WORKTREES_TTL_MS = 2_000;
const worktreesCache = new Map<string, { at: number; pending: boolean; list: Promise<WorktreeList> }>();

export function invalidateWorktrees(_repo?: string): void { worktreesCache.clear(); }

export function worktrees(repo: string): Promise<WorktreeList> {
  const resolved = path.resolve(repo), key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  const now = Date.now(), hit = worktreesCache.get(key);
  if (hit && (hit.pending || now - hit.at < WORKTREES_TTL_MS)) return hit.list;
  const entry = {
    at: now, pending: true,
    list: git(repo, ["worktree", "list", "--porcelain"]).then((out) => out.split(/\r?\n\r?\n/).map((b) => b.split(/\r?\n/))
      .flatMap((lines) => lines[0].startsWith("worktree ") ? [{ folder: path.resolve(lines[0].slice("worktree ".length)), lines }] : [])),
  };
  entry.list.then(() => { entry.pending = false; entry.at = Date.now(); }, () => { if (worktreesCache.get(key) === entry) worktreesCache.delete(key); });
  worktreesCache.set(key, entry);
  return entry.list;
}

export const locked = (lines: string[]) => lines.some((l) => l === "locked" || l.startsWith("locked "));

export function worktreePath(folder: string): string {
  const full = path.resolve(folder);
  if (process.platform !== "win32") return full;
  const alias = /^.*~\d+(?:\.[^\\]+)?(?=\\|$)/i.exec(full);
  return alias ? tryOr(() => fs.realpathSync.native(alias[0]) + full.slice(alias[0].length), full) : full;
}

export function inWorktreeRoot(repo: string, folder: string, dirs = [".entomatical", ".entomatical-speech"]): boolean {
  const inside = (root: string, candidate: string) => dirs.some((d) => {
    const relative = path.relative(path.join(root, d, "wt"), candidate);
    return !!relative && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
  });
  const repoResolved = path.resolve(repo), folderResolved = path.resolve(folder);
  if (inside(repoResolved, folderResolved)) return true;
  const repoExpanded = worktreePath(repo), folderExpanded = worktreePath(folder);
  return (repoExpanded !== repoResolved || folderExpanded !== folderResolved) && inside(repoExpanded, folderExpanded);
}

export interface BranchRecord { commit: string; files: string[] }
const branchRecords = new Map<string, BranchRecord>();
const branchKey = (repo: string, branch: string) => `${path.resolve(repo)}\n${branch}`;

export function takeBranchRecord(repo: string, branch: string): BranchRecord | undefined {
  const key = branchKey(repo, branch), record = branchRecords.get(key);
  branchRecords.delete(key);
  return record;
}

async function recordBranch(repo: string, branch: string): Promise<void> {
  const ref = `refs/heads/${branch}`, tip = await git(repo, ["rev-parse", "--verify", "--quiet", ref]);
  const own = [...new Set((await git(repo, ["reflog", "show", "--format=%H%x09%gs", ref])).split(/\r?\n/)
    .flatMap((line) => { const [sha, what = ""] = line.split("\t"); return /^commit(?: \(amend\))?: /.test(what) ? [sha] : []; }))].slice(0, 150);
  if (!tip || !own.length) return;
  const files = [...new Set((await git(repo, ["-c", "core.quotePath=false", "show", "--no-renames", "--format=", "--name-only", ...own])).split(/\r?\n/).filter(Boolean))];
  branchRecords.delete(branchKey(repo, branch));
  branchRecords.set(branchKey(repo, branch), { commit: tip, files: files.slice(0, 200) });
  while (branchRecords.size > 64) branchRecords.delete(branchRecords.keys().next().value as string);
}

const CARD_BRANCH = /^(?:task\/[A-Za-z0-9_-]{1,128}|pr\/\d+-[A-Za-z0-9_-]{1,128})$/;

export async function discardWorktree(repo: string, worktree: string, branch: string, legacySpeech = false, opts?: { keepBranch?: boolean }): Promise<void> {
  const keepBranch = !!opts?.keepBranch;
  if (!keepBranch && (typeof branch !== "string" || !CARD_BRANCH.test(branch))) {
    throw new Error(`${JSON.stringify(String(branch).slice(0, 60))} is not a card's branch (task/<id>), so nothing was deleted.`);
  }
  if (!inWorktreeRoot(repo, worktree, [legacySpeech ? ".entomatical-speech" : ".entomatical"])) throw new Error(`${worktree} is not a task worktree of this repo.`);
  if (typeof branch === "string" && branch && !branch.startsWith("-")) await recordBranch(repo, branch).catch(() => undefined);
  unlinkModules(path.resolve(worktree));
  await git(repo, ["worktree", "remove", "-f", "-f", "--", worktree]).catch(() => undefined);
  if (!keepBranch && await hasBranch(repo, branch)) await git(repo, ["branch", "-D", "--", branch]);
  await fs.promises.rm(path.resolve(worktree), { recursive: true, force: true, maxRetries: 10, retryDelay: 400 });
}
