// Delivers a card's work to the main checkout without finishing the card (the user, 15 November 2026: every third turn, and at the
// end). No VS Code imports, so test/deliver.test.js runs it against throwaway repos. Built from Finish's steps in finish.ts.
import * as fs from "fs";
import * as path from "path";
import { git, gitRaw } from "./git";
import { MergeConflict, assertTaskCheckout, checkedOut, commitStaged, fallbackMessage, gitOperationUnderWay, integrate, landedIn, overlapWith, planFinish, stagedFiles, submoduleCommitError, unpushedSubmodules, unstagePaths, untrackedSecretFiles } from "./finish";

export type Delivery =
  | { delivered: string; committed: number; files: number; skipped?: string[] }
  | { nothing: true; skipped?: string[] }
  | { refused: string; files?: string[]; skipped?: string[] };

/**
 * A checkout's identity: its real path, lower-cased on Windows, where one folder is spelled both c:\… and C:\… . A folder that is gone
 * is named by its resolved path. The board records it with each delivery (deliverNow), and the tests count deliveries by it:
 * deliveries are one at a time per checkout, and two boards on two checkouts deliver at the same time (19 November 2026, M-05).
 */
export function checkoutId(dir: string): string {
  let real = path.resolve(dir);
  try { real = fs.realpathSync.native(real); } catch { /* gone: the resolved path names it */ }
  return process.platform === "win32" ? real.toLowerCase() : real;
}

const lines = (text: string) => (text ? text.split("\n") : []);
const nulList = (raw: string) => raw.split("\0").filter(Boolean);
const first = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n").filter((l) => l.trim()).slice(0, 4).join(" ");

/**
 * Commits what is uncommitted in the card's worktree, merges the main checkout's current branch into the task branch there (local
 * branch only), then fast-forwards the main checkout to the task branch. Never pushes, fetches, removes the worktree or branch, or
 * stashes, resets, commits or discards anything in the main checkout. An expected refusal is returned, not thrown.
 * Git-ignored files are not delivered: git add -A leaves them out. Secret-like files (secretLike) are never committed; they stay
 * uncommitted in the worktree and are listed as skipped, as Finish never commits them either.
 * The commit made here stays on the task branch whatever happens later, so a refusal after it loses nothing.
 */
export async function deliver(repo: string, worktree: string, branch: string, title: string, turn?: number): Promise<Delivery> {
  if (!checkedOut(worktree)) return { refused: "The card's worktree folder is gone or is not a git checkout, so there is nothing to deliver." };
  // Both read-only, so at once; the main checkout's operation is still answered first, and a plan's failure is a refusal after it.
  const planning = planFinish(repo, worktree, branch);
  planning.catch(() => undefined);
  if (await gitOperationUnderWay(repo, true)) {
    return { refused: "The main checkout has a merge, rebase, cherry-pick or revert under way; finish or abort it there first." };
  }
  let plan;
  try {
    plan = { ...(await planning), remote: undefined, remoteBranch: undefined }; // local target only
    await assertTaskCheckout(worktree, branch, false);
  }
  catch (e) { return { refused: first(e) }; } // the main checkout is not on a branch, or the branch is gone
  const unpushedSubs = await unpushedSubmodules(worktree, repo);
  if (unpushedSubs.length) return { refused: submoduleCommitError(unpushedSubs, "Delivery") };

  let committed = 0, skipped: string[] = [];
  if (plan.dirty.length) {
    let added = false;
    const preStaged = new Set(await stagedFiles(worktree));
    try {
      // stageAll refuses secrets outright; Deliver commits the rest and leaves them out.
      const unmerged = nulList(await gitRaw(worktree, ["diff", "--no-ext-diff", "--no-textconv", "--name-only", "--diff-filter=U", "-z"]));
      if (unmerged.length) throw new Error(`The worktree has unresolved merge conflicts in ${unmerged.join(", ")}.`);
      // Dec 3 F7: never stage or reset a worktree with a git operation (e.g. MERGE_HEAD) already under way.
      if (await gitOperationUnderWay(worktree, true)) {
        throw new Error("A Git operation (merge, rebase, cherry-pick or revert) is in progress in the worktree; finish or abort it first.");
      }
      added = true;
      await git(worktree, ["add", "-A"]);
      const firstStaged = await stagedFiles(worktree);
      skipped = await untrackedSecretFiles(worktree, firstStaged);
      if (skipped.length) await unstagePaths(worktree, skipped);
      // Nothing unstaged: the list just read is still what is staged, so it is not read again.
      const staged = skipped.length ? await stagedFiles(worktree) : firstStaged;
      // A skipped file still staged would be committed while the board says it was left out.
      const stillSecret = skipped.length ? await untrackedSecretFiles(worktree, staged) : [];
      if (stillSecret.length) throw new Error(`Could not unstage ${stillSecret.join(", ")}, so nothing was delivered.`);
      committed = staged.length;
      if (committed) {
        await assertTaskCheckout(worktree, branch, false);
        await commitStaged(worktree, fallbackMessage(title) + (turn === undefined ? "" : ` (turn ${turn})`));
      }
    } catch (e) {
      if (added) {
        const nowStaged = await stagedFiles(worktree).catch(() => [] as string[]);
        await unstagePaths(worktree, nowStaged.filter((f) => !preStaged.has(f))).catch(() => undefined);
      }
      return { refused: first(e), ...(skipped.length ? { skipped } : {}) };
    }
  }
  const also = skipped.length ? { skipped } : {};

  if (!committed && await landedIn(repo, branch, plan)) return { nothing: true, ...also };
  try { await integrate(worktree, branch, plan); }
  catch (e) {
    if (e instanceof MergeConflict) return { refused: `Merging ${plan.target} into ${branch} conflicts, so nothing was delivered; resolve it in the worktree.`, files: e.files, ...also };
    return { refused: first(e), ...also };
  }

  try {
    const { overlap } = await overlapWith(repo, "", branch, plan.target);
    if (overlap.length) return { refused: `The main checkout has uncommitted changes to files this card changed, so nothing was delivered.`, files: overlap, ...also };
    const before = await git(repo, ["rev-parse", "HEAD"]);
    try {
      await assertTaskCheckout(worktree, branch, false);
      if (await git(repo, ["symbolic-ref", "--quiet", "HEAD"]) !== `refs/heads/${plan.target}`)
        return { refused: `The main checkout moved off ${plan.target}.`, ...also };
      await git(repo, ["merge", "--ff-only", "--no-overwrite-ignore", "-q", branch]);
    }
    catch (e) { return { refused: `Git would not fast-forward the main checkout: ${first(e)}`, ...also }; }
    const [changed, delivered] = await Promise.all([git(repo, ["diff", "--no-ext-diff", "--no-textconv", "--name-only", before, "HEAD"]), git(repo, ["rev-parse", "--short", "HEAD"])]);
    return { delivered, committed, files: lines(changed).length, ...also };
  } catch (e) {
    return { refused: first(e), ...also };
  }
}

/**
 * Whether a card's work is delivered now, and the turn count it keeps (the user, 15 November 2026). `every` is
 * entomatical.deliver.everyTurns (0: never; only Finish delivers). "turn": the card's main session finished a turn; "review": it reached
 * Review some other way. Delivering resets the count whatever the result.
 */
export function deliveryDue(every: number, turns: number, event: "turn" | "review"): { deliver: boolean; turns: number } {
  if (!(every > 0)) return { deliver: false, turns: 0 };
  const n = turns + (event === "turn" ? 1 : 0);
  return event === "review" || n >= every ? { deliver: true, turns: 0 } : { deliver: false, turns: n };
}
