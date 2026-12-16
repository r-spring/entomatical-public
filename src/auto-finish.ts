// Self-finishing orchestrator runner: closes live children, commits settled work, merges branches, checks, pushes, cleans up, and writes a report.
import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { leftoverFiles, type Board, type Task } from "./board";
import { AUTO_ROUNDS, checkRuleId, type DoneReview } from "./done-review";
import { assertTaskCheckout, checkedOut, commitStaged, fallbackMessage, isUrlRemote, mergeInProgress, planFinish, remoteSha, stageAll, statusPath, submoduleCommitError, unpushedSubmodules, vaultStatus, type FinishPlan } from "./finish";
import { discardWorktree, git, gitRaw, mergeTask } from "./git";
import { sleep } from "./sessions";
import { appendEntry, errorTrace, outcomeOf, wasLogged, type Level, type Outcome as LogOutcome } from "./error-log";
import { readJson, saveJson, type Receipt } from "./jobs";
import { catalogueOrNone, checkCommand, checkLimitsMs } from "./checks";
import { runCards, targetEffectRefusal } from "./orchestrator";
import { runChecks } from "./worker";
import { focusGuard } from "./focus-guard";
import { errMsg } from "./util";

export { AUTO_ROUNDS };
export interface AutoFinishDeps {
  review?: (task: Task, opts: { auto: true }) => Promise<DoneReview>;
  closeTab: (t: Task) => Promise<void>;
  limits?: { closeMs: number; pollMs: number; resolveMs: number };
  helpers?: { message?: (diff: string) => Promise<string>; resolve?: (request: string) => Promise<{ code: number | null; output: string }>; beforePush?: (cwd: string) => Promise<void> | void };
  expectedBranch?: string;
}
async function resolveExpectedBranch(repo: string, master: Task, deps: AutoFinishDeps): Promise<string | undefined> {
  const extra = master as Task & { finishBase?: string; defaultBranch?: string };
  const explicit = deps.expectedBranch ?? master.baseBranch ?? master.governed?.target?.ref ?? extra.finishBase ?? extra.defaultBranch;
  if (explicit) return explicit;
  const configured = await git(repo, ["config", "--get", "entomatical.targetBranch"]).catch(() => "");
  if (configured) return configured;
  const remoteHead = await git(repo, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]).catch(() => "");
  return remoteHead.includes("/") ? remoteHead.slice(remoteHead.indexOf("/") + 1) : undefined;
}
const activeAuto = new WeakMap<Board, Set<string>>(), pending = new WeakMap<Board, Set<string>>();
const setFor = (map: WeakMap<Board, Set<string>>, board: Board) => map.get(board) ?? map.set(board, new Set()).get(board)!;
const list = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join("\n") : "None.");
function orderChildrenForMerge(cards: Task[]): Task[] {
  const byId = new Map(cards.map((t) => [t.id, t])), visited = new Set<string>(), visiting = new Set<string>(), out: Task[] = [];
  const visit = (t: Task) => {
    if (visited.has(t.id) || visiting.has(t.id)) return;
    visiting.add(t.id);
    for (const dep of t.dependsOn ?? []) { const target = byId.get(dep); if (target) visit(target); }
    for (const child of cards) if (child.openedBy === t.id) visit(child);
    visiting.delete(t.id); visited.add(t.id); out.push(t);
  };
  for (const c of cards) visit(c);
  return out;
}
async function commitWorktreeIfDirty(worktree: string, branch: string, label: string, title: string, step: (s: string) => void, deps: AutoFinishDeps): Promise<void> {
  await assertTaskCheckout(worktree, branch);
  const [uncommitted, merging] = await Promise.all([git(worktree, ["status", "--porcelain", "--untracked-files=all"]), mergeInProgress(worktree)]);
  if (!uncommitted && !merging) return;
  step(label);
  await assertTaskCheckout(worktree, branch);
  const { files, diff } = await stageAll(worktree, true);
  if (!files.length && !merging) {
    const left = (await gitRaw(worktree, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none", "-z"])).split("\0").filter(Boolean).map(statusPath);
    throw new Error(`Nothing could be committed: what changed is inside ${left.join(", ")}. If that is a submodule, commit the change inside it and push it first, then Finish again.`);
  }
  const message = await (deps.helpers?.message ?? (async () => fallbackMessage(title)))(diff);
  await assertTaskCheckout(worktree, branch);
  await commitStaged(worktree, message);
}
type Outcome = "finished" | "sent-back" | "asked" | "stopped";
export async function autoFinish(board: Board, master: Task, deps: AutoFinishDeps, _reviewed?: DoneReview): Promise<Outcome> {
  if (activeAuto.get(board)?.has(master.id)) { setFor(pending, board).add(master.id); return "stopped"; }
  if (board.completing.has(master.id)) return "stopped";
  const active = setFor(activeAuto, board);
  active.add(master.id);
  let result: Outcome, hasNext = false;
  try { result = await finishOnce(board, master, deps); }
  finally {
    active.delete(master.id);
    if (active.size === 0) activeAuto.delete(board);
    const set = pending.get(board);
    if (set?.has(master.id)) { hasNext = true; set.delete(master.id); if (set.size === 0) pending.delete(board); }
  }
  return !hasNext || result === "finished" || result === "sent-back" ? result : autoFinish(board, master, deps);
}

async function finishOnce(board: Board, master: Task, deps: AutoFinishDeps): Promise<Outcome> {
  const running = () => master.status === "running", busy = () => running() || board.busyWith(master).length > 0;
  if (running() || master.checks?.status === "running") return "stopped";
  board.completing.set(master.id, "Finish");
  board.refresh?.();
  const heldChildren: string[] = [];
  const leave = () => { board.update(master, { selfFinish: undefined }); return "stopped" as const; };
  let landed = false;
  const limits = deps.limits ?? { closeMs: 60_000, pollMs: 1000, resolveMs: 900_000 };
  const step = (text: string) => board.update(master, { selfFinish: { step: text } });
  const started = Date.now();
  const log = (level: Level, outcome: LogOutcome, message: string, stage = master.selfFinish?.step ?? "Starting", detail?: string) => appendEntry(board.dir, {
    level, action: "finish", outcome, stage: `Automatic finish: ${stage}`, card: { id: master.id, title: master.title },
    provider: master.provider ?? "claude", account: master.account, durationMs: Date.now() - started, message, detail,
  });
  const sendBack = async (prompt: string, counter: "autoRounds" | "mergeRetries", patch: Partial<Task> = {}) => {
    const forget = board.recordBoardPrompt(master, prompt);
    try {
      if (!master.headless && !master.controller && !master.orchestrator?.session && board.terminal(master)) await board.send(master, prompt, true, "automatic-submit");
      else await board.followUpManaged(master, prompt);
    } catch (error) { forget(); throw error; }
    board.update(master, { [counter]: (master[counter] ?? 0) + 1, finishAsked: undefined, selfFinish: undefined, ...patch });
    return "sent-back" as const;
  };
  try {
    if (!master.orchestrator || master.orchestrator.root) throw new Error("Only a run's master card finishes by itself.");
    if (master.planRun) throw new Error("A plan's own reviewer judges this card.");
    if (master.paused) throw new Error(master.paused === "budget" ? "Run paused: points budget reached; Resume run continues it." : "Run paused");
    { const why = targetEffectRefusal(master, board.tasks, "Self-finish"); if (why) throw new Error(why); }
    if (!master.worktree || !master.branch) throw new Error("This card has no worktree of its own.");
    const worktree = master.worktree, branch = master.branch, run = runCards(master.id, board.tasks);
    const blocking = run.filter((t) => !t.cancelled && t.status !== "done" && t.status !== "review");
    if (blocking.length) {
      throw new Error(`${blocking.map((t) => `"${t.title}" (${t.status})`).join(", ")} ${blocking.length === 1 ? "is" : "are"} not ready to finish (must be in Review, Done, or cancelled).`);
    }
    for (const c of run) {
      const by = board.completing.get(c.id);
      if (by) throw new Error(`${by} is active on "${c.title}". Wait for it before finishing the run.`);
      board.completing.set(c.id, "Finish");
      heldChildren.push(c.id);
    }
    if (heldChildren.length) board.refresh?.();

    await assertTaskCheckout(worktree, branch);
    const expectedBranch = await resolveExpectedBranch(board.repo, master, deps);
    if (expectedBranch) await planFinish(board.repo, worktree, branch, undefined, expectedBranch);
    step("Closing the run's sessions");
    for (const t of board.liveRun(master).filter((t) => t.id !== master.id)) {
      board.stop(t);
      for (const start = Date.now(); board.live().includes(t.id); await sleep(limits.pollMs)) {
        if (Date.now() - start > limits.closeMs) throw new Error(`"${t.title}" is still running after ${Math.round(limits.closeMs / 1000)} seconds.`);
      }
      await deps.closeTab(t).catch(() => undefined);
    }
    await board.deliveryIdle();

    const settledChildren = orderChildrenForMerge(run.filter((t) => !t.cancelled && (t.status === "review" || t.status === "done")));
    for (const child of settledChildren) {
      if (!child.worktree || !child.branch || !fs.existsSync(child.worktree) || !checkedOut(child.worktree)) continue;
      if (busy()) return leave();
      await commitWorktreeIfDirty(child.worktree, child.branch, `Committing ${child.title}`, child.title, step, deps);
    }
    if (busy()) return leave();
    await commitWorktreeIfDirty(worktree, branch, "Committing the orchestrator's work", master.title, step, deps);

    for (const child of settledChildren.filter((t) => !!t.branch)) {
      const reason = await childCheckoutProblem(child, board.repo);
      if (reason) throw new Error(`Cannot finish "${child.title}" (${child.id}): ${reason}`);
      if (!(await board.unmergedWork(child, branch))) continue;
      step(`Merging ${child.title}`);
      await assertTaskCheckout(worktree, branch, false);
      try { await mergeTask(worktree, child.branch!); }
      catch (e) {
        const message = errMsg(e);
        if (!message.startsWith("Merge failed") || !message.includes("\nThe repo is unchanged") || (master.mergeRetries ?? 0) >= AUTO_ROUNDS) throw e;
        const said = message.split("\nThe repo is unchanged")[0].replace(/^Merge failed: /, "").replace(/\s+/g, " ").trim().replace(/\.$/, "");
        return await sendBack(`Merging ${child.title} (${child.branch}) into your branch failed: ${said}. Merge it, resolve the conflict, commit, then call board.js finish self again.`, "mergeRetries");
      }
    }

    const runDir = (ts: number) => path.join(board.dir, "checks", master.id, String(ts));
    const commands = master.completion?.commands ?? [], runDirSafe = () => { let ts = Date.now(); while (fs.existsSync(runDir(ts))) ts++; return runDir(ts); };
    if (commands.length) {
      await assertTaskCheckout(worktree, branch);
      const mergedHead = await git(worktree, ["rev-parse", "HEAD"]);
      const dirtyNow = !!(await git(worktree, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"]));
      if (master.checks?.status === "complete" && (master.checks.revision !== mergedHead || !master.checks.clean || dirtyNow)) {
        step("Running acceptance checks after merge");
        const dir = runDirSafe(), at = new Date().toISOString();
        const ruleId = checkRuleId(master.prompt, master.completion, runCards(master.id, board.tasks).map((t) => ({ id: t.id, prompt: t.prompt, doneWhen: t.completion?.doneWhen })));
        const catalogue = catalogueOrNone(board.repo), conditions = master.completion?.conditions?.filter((c) => c.check?.trim()).map((c) => ({ text: c.text, check: c.check.trim(), command: checkCommand(c.check, catalogue) }));
        const job = path.join(dir, "job.json");
        saveJson(job, { commands, cwd: worktree, revision: mergedHead, phase: "delivery", at, clean: !dirtyNow, ruleId, limitsMs: checkLimitsMs(commands, catalogue), ...(conditions?.length ? { conditions } : {}) });
        await runChecks(job);
        const r = readJson<Receipt>(path.join(dir, "receipt.json")), passed = r.status === "complete" && r.checksPassed === true;
        const cleanAfter = passed && !dirtyNow && await git(worktree, ["rev-parse", "HEAD"]) === mergedHead && !(await git(worktree, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"]));
        const checkError = passed ? undefined : (r.error || "The acceptance checks did not pass.").replace(/^Error: /, "");
        board.update(master, { checks: { status: passed ? "complete" : "error", run: dir, revision: mergedHead, phase: "delivery", at, clean: cleanAfter, ...(checkError ? { error: checkError } : {}), ...(!passed && r.failure ? { failure: r.failure } : {}) } });
        if (!passed) throw new Error(checkError);
        if (busy()) return leave();
      }
    }
    const head = await git(board.repo, ["rev-parse", "HEAD"]);
    const cards = await Promise.all(run.map(async (t) => ({
      t, column: t.cancelled ? `${t.status}, cancelled` : t.status,
      commits: t.branch ? await git(board.repo, ["merge-base", head, t.branch]).then((base) => git(board.repo, ["log", "--oneline", `${base}..${t.branch}`])).catch(() => "") : "",
    })));
    const reply = board.finalReply(master), beforePush = async (cwd: string) => {
      await deps.helpers?.beforePush?.(cwd);
      if (!commands.length) return;
      const job = path.join(runDirSafe(), "job.json");
      saveJson(job, { commands, cwd, phase: "delivery", at: new Date().toISOString(), limitsMs: checkLimitsMs(commands, catalogueOrNone(board.repo)) });
      await runChecks(job);
      const r = readJson<Receipt>(path.join(path.dirname(job), "receipt.json"));
      if (r.status !== "complete" || r.checksPassed !== true) throw new Error((r.error || "The acceptance checks did not pass.").replace(/^Error: /, ""));
      if (busy()) throw new Error("It started working while its acceptance checks ran, so nothing was pushed. Its next finish runs them again.");
    };
    let plan: FinishPlan | undefined;
    if (busy()) return leave();
    const expectedTarget = expectedBranch ?? master.baseBranch ?? master.governed?.target?.ref;
    const prevPrHead = master.pullRequestHead;
    const notes = (await board.completeHeld(master, async (p) => {
      if (expectedBranch && p && p.target !== expectedBranch) {
        throw new Error(`The main checkout is on ${p.target}, not the expected target branch ${expectedBranch}. Switch the main checkout back to ${expectedBranch} before finishing.`);
      }
      plan = p; return true;
    }, step, deps.closeTab, limits, { ...deps.helpers, beforePush, ...(expectedTarget ? { expectedTarget } : {}) })) || [];
    landed = true;
    step("Cleaning up");
    const finished = plan as FinishPlan | undefined;
    const prFinished = !!(master.pullRequest && master.pullRequestHead && (!master.merged || master.pullRequestHead !== prevPrHead));
    const prRemote = master.pullRequestRemote ?? finished?.remote, prBranch = master.pullRequestBranch ?? branch;
    const displayRef = prFinished ? (prRemote ? `${prRemote}/${prBranch}` : prBranch)
      : finished ? (finished.remote ? `${finished.remote}/${finished.remoteBranch}` : finished.target) : "HEAD";
    const urlRemote = !prFinished && !!finished?.remote && await isUrlRemote(board.repo, finished.remote);
    const ref = prFinished ? master.pullRequestHead!
      : !finished ? "HEAD" : !finished.remote ? finished.target
      : urlRemote ? ((await remoteSha(board.repo, finished.remote, finished.remoteBranch!).catch(() => null)) ?? finished.target)
        : (await git(board.repo, ["rev-parse", "--verify", "-q", `refs/remotes/${finished.remote}/${finished.remoteBranch}`]).catch(() => "")
          ? `refs/remotes/${finished.remote}/${finished.remoteBranch}`
          : (await git(board.repo, ["rev-parse", "--verify", "-q", "FETCH_HEAD"]).catch(() => "")) ? "FETCH_HEAD" : finished.target);
    const cleaned = [`The worktree and branch of "${master.title}" (Finish).`], left: string[] = [];
    const withRepoLock = <T>(fn: () => Promise<T>) => ((board as { runRepoMutation?: (run: () => Promise<T>) => Promise<T> }).runRepoMutation?.(fn) ?? fn());
    let cleanupError: string | undefined;
    try {
      for (const t of run) {
        const why = await board.unmergedWork(t, ref) || await childCheckoutProblem(t, board.repo);
        if (why) { left.push(`"${t.title}" (${t.id}): ${why}. Its column, worktree ${t.worktree ?? "(none)"}, branch ${t.branch ?? "(none)"} and temporary files are kept.`); continue; }
        if (t.worktree && t.branch) {
          try { await board.freeFolder(t); } catch (e) { left.push(`"${t.title}" (${t.id}): ${errMsg(e)} Its worktree was kept.`); continue; }
          const changed = await board.unmergedWork(t, ref) || await childCheckoutProblem(t, board.repo);
          if (changed) { left.push(`"${t.title}" (${t.id}): ${changed}. Its worktree was kept.`); continue; }
          const keepBranch = !!(t.pullRequest || t.pullRequestMode || t.pullRequestBranch) && !/^(?:task\/|pr\/\d+-)/.test(t.branch!);
          try { await withRepoLock(() => discardWorktree(board.repo, t.worktree!, t.branch!, !!t.legacySpeechId, keepBranch ? { keepBranch: true } : undefined)); } catch (e) {
            const code = (e as NodeJS.ErrnoException)?.code;
            if (code !== "EPERM" && code !== "EBUSY" && code !== "ENOTEMPTY" && code !== "EACCES" && !/used by worktree/i.test(errMsg(e))) throw e;
            left.push(`"${t.title}" (${t.id}): ${errMsg(e)} Its worktree was kept.`); continue;
          }
          cleaned.push(keepBranch ? `The worktree of "${t.title}" (kept branch ${t.branch}).` : `The worktree and branch ${t.branch} of "${t.title}".`);
        }
        removeTemp(board, t.id);
        board.update(t, { ...(t.cancelled ? {} : { status: "done" as const, ...(prFinished ? {} : { merged: true }) }), ...(t.worktree && t.branch ? { worktree: undefined, branch: undefined } : {}) });
      }
      removeTemp(board, master.id);
      cleaned.push("The temporary files of those cards and the master: hooks, launch, wait and checks. Events, stream and metrics are kept for the board's history and cost.");
    } catch (e) {
      cleanupError = `Cleaning up stopped: ${errMsg(e)} Anything not listed under Cleaned up is still on disk.`;
      notes.push(cleanupError);
    }
    step("Writing the report");
    const sha = prFinished ? master.pullRequestHead! : finished ? await git(board.repo, ["rev-parse", ref]).catch(() => "") : "";
    const vault = finished?.vault ? master.vault : undefined, waits = !!vault && vault.state !== "uploaded";
    const pushed = prFinished ? `${displayRef} at ${sha} (pull request: ${master.pullRequest})`
      : !finished ? "Nothing was pushed: its branch was already gone."
      : `${displayRef} at ${sha}${finished.vault ? ` (merged here; nothing is pushed in a repo with a vault${waits ? `, and the upload to ${vault!.destination.name} is pending: see Notes` : ""})` : finished.remote ? "" : " (no remote is set, so it was merged locally)"}`;
    const file = path.join(board.dir, "reports", `${master.id}.md`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, [`# ${master.title} (${master.id}): finished by itself`, `## What the run did\n\n${reply?.trim() || "No final reply."}`,
      `## Cards\n\n${cards.map((c) => `### ${c.t.title} (${c.t.id})\n\nColumn: ${c.column}\nCommits:\n${c.commits || "none"}`).join("\n\n") || "None."}`,
      `## Pushed\n\n${pushed}`, `## Cleaned up\n\n${list(cleaned)}`, `## Left behind\n\n${list(left)}`, `## Notes\n\n${list(notes)}`].join("\n\n") + "\n");
    board.update(master, { selfFinish: { report: file, ...(cleanupError ? { error: cleanupError } : {}) }, finishAsked: undefined });
    if (cleanupError) board.runEvents.fire({ kind: "needsYou", master, task: master, text: cleanupError });
    if (waits) board.runEvents.fire({ kind: "needsYou", master, task: master, text: vaultStatus(vault!) });
    const show = () => Promise.resolve(vscode.workspace?.openTextDocument?.(vscode.Uri.file(file)))
      .then((doc) => (doc ? vscode.window?.showTextDocument?.(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true, preserveFocus: true }) : undefined));
    void Promise.resolve(vscode.window.showInformationMessage(`Entomatical: "${master.title}" finished by itself${sha ? `: ${sha.slice(0, 7)} is on ${displayRef}` : ""}${prFinished ? ` (${master.pullRequest})` : ""}${waits ? `; the upload to ${vault!.destination.name} is pending` : ""}.`, "Open report"))
      .then((pick) => (pick ? show() : undefined)).catch(() => undefined);
    if (focusGuard?.isProtected?.()) focusGuard.runOrDefer(`report:${master.id}`, () => void Promise.resolve(show()).catch(() => undefined));
    else await Promise.resolve(show()).catch(() => undefined);
    return "finished";
  } catch (e) {
    const error = errMsg(e);
    if (!wasLogged(e)) log("error", outcomeOf(e), error, undefined, errorTrace(e, [`Card ${master.id} "${master.title}": worktree ${master.worktree ?? "(none)"}, branch ${master.branch ?? "(none)"}.`]));
    if (master.finishFix) board.endFinishFix?.(master);
    board.update(master, { ...(landed || busy() ? {} : { status: "needs-input" as const }), ...(landed ? { finishAsked: undefined } : {}), selfFinish: { step: master.selfFinish?.step, error } });
    board.runEvents.fire({ kind: "needsYou", master, task: master, text: error, ...(landed ? {} : { failed: true }) });
    return landed ? "finished" : "stopped";
  } finally {
    for (const id of heldChildren) board.completing.delete(id);
    board.completing.delete(master.id); board.refresh?.();
  }
}
async function childCheckoutProblem(task: Task, repo?: string): Promise<string | undefined> {
  if (!task.worktree || !task.branch || !fs.existsSync(task.worktree)) return;
  try {
    if (!checkedOut(task.worktree)) { const files = leftoverFiles(task.worktree); return files.length ? `its leftover folder holds files: ${files.join(", ")}` : undefined; }
    await assertTaskCheckout(task.worktree, task.branch, false);
    const subs = await unpushedSubmodules(task.worktree, repo);
    return subs.length ? submoduleCommitError(subs, "Finish") : undefined;
  } catch (e) { return errMsg(e); }
}
function removeTemp(board: Board, id: string) {
  const launch = path.join(board.dir, "launch"), names = fs.existsSync(launch) ? fs.readdirSync(launch).filter((n) => n.startsWith(`${id}.`)).map((n) => path.join(launch, n)) : [];
  for (const f of [path.join(board.dir, "hooks", `${id}.json`), path.join(board.dir, "wait", `${id}.json`), path.join(board.dir, "wait", id), path.join(board.dir, "checks", id), ...names]) fs.rmSync(f, { recursive: true, force: true });
}
