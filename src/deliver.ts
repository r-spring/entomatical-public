// Delivers a card's work to the main checkout without finishing the card. No VS Code imports.
import * as fs from "fs";
import * as path from "path";
import { git, gitRaw } from "./git";
import { MergeConflict, assertTaskCheckout, checkedOut, commitStaged, fallbackMessage, gitOperationUnderWay, integrate, landedIn, overlapWith, planFinish, stagedFiles, submoduleCommitError, unpushedSubmodules, unstagePaths, untrackedSecretFiles } from "./finish";
import { errMsg, tryOr } from "./util";

export type Delivery =
  | { delivered: string; committed: number; files: number; skipped?: string[] }
  | { nothing: true; skipped?: string[] }
  | { refused: string; files?: string[]; skipped?: string[] };

/** A checkout's canonical identity: realpath if present, lower-cased on Windows. */
export function checkoutId(dir: string): string {
  const real = tryOr(() => fs.realpathSync.native(path.resolve(dir)), path.resolve(dir));
  return process.platform === "win32" ? real.toLowerCase() : real;
}

const lines = (text: string) => (text ? text.split("\n") : []);
const nulList = (raw: string) => raw.split("\0").filter(Boolean);
const first = (e: unknown) => errMsg(e).split("\n").filter((l) => l.trim()).slice(0, 4).join(" ");

/** Commits uncommitted worktree edits, merges the target branch into the task branch, then fast-forwards the main checkout. */
export async function deliver(repo: string, worktree: string, branch: string, title: string, turn?: number): Promise<Delivery> {
  if (!checkedOut(worktree)) return { refused: "The card's worktree folder is gone or is not a git checkout, so there is nothing to deliver." };
  const planning = planFinish(repo, worktree, branch);
  planning.catch(() => undefined);
  if (await gitOperationUnderWay(repo, true)) {
    return { refused: "The main checkout has a merge, rebase, cherry-pick or revert under way; finish or abort it there first." };
  }
  let plan;
  try {
    plan = { ...(await planning), remote: undefined, remoteBranch: undefined };
    await assertTaskCheckout(worktree, branch, false);
  } catch (e) { return { refused: first(e) }; }
  const unpushedSubs = await unpushedSubmodules(worktree, repo);
  if (unpushedSubs.length) return { refused: submoduleCommitError(unpushedSubs, "Delivery") };

  let committed = 0, skipped: string[] = [];
  if (plan.dirty.length) {
    let added = false;
    const preStaged = new Set(await stagedFiles(worktree));
    try {
      const unmerged = nulList(await gitRaw(worktree, ["diff", "--no-ext-diff", "--no-textconv", "--name-only", "--diff-filter=U", "-z"]));
      if (unmerged.length) throw new Error(`The worktree has unresolved merge conflicts in ${unmerged.join(", ")}.`);
      if (await gitOperationUnderWay(worktree, true)) {
        throw new Error("A Git operation (merge, rebase, cherry-pick or revert) is in progress in the worktree; finish or abort it first.");
      }
      added = true;
      await git(worktree, ["add", "-A"]);
      const firstStaged = await stagedFiles(worktree);
      skipped = await untrackedSecretFiles(worktree, firstStaged);
      if (skipped.length) await unstagePaths(worktree, skipped);
      const staged = skipped.length ? await stagedFiles(worktree) : firstStaged;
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
      if (await git(repo, ["symbolic-ref", "--quiet", "HEAD"]) !== `refs/heads/${plan.target}`) {
        return { refused: `The main checkout moved off ${plan.target}.`, ...also };
      }
      await git(repo, ["merge", "--ff-only", "--no-overwrite-ignore", "-q", branch]);
    } catch (e) { return { refused: `Git would not fast-forward the main checkout: ${first(e)}`, ...also }; }
    const [changed, delivered] = await Promise.all([git(repo, ["diff", "--no-ext-diff", "--no-textconv", "--name-only", before, "HEAD"]), git(repo, ["rev-parse", "--short", "HEAD"])]);
    return { delivered, committed, files: lines(changed).length, ...also };
  } catch (e) { return { refused: first(e), ...also }; }
}

/** Whether a card's work is due for delivery, and the updated turn counter. */
export function deliveryDue(every: number, turns: number, event: "turn" | "review"): { deliver: boolean; turns: number } {
  if (!(every > 0)) return { deliver: false, turns: 0 };
  const n = turns + (event === "turn" ? 1 : 0);
  return event === "review" || n >= every ? { deliver: true, turns: 0 } : { deliver: false, turns: n };
}
