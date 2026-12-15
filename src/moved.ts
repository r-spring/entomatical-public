// F118: corrects saved board-folder paths after a workspace folder is renamed or moved.
import * as path from "path";

const win = () => process.platform === "win32";
const segments = (p: string) => {
  const parts = p.split(win() ? /[\\/]+/ : /\/+/);
  while (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
  return parts;
};
const trimSegments = (p: string) => segments(path.resolve(p)).filter((s, i) => i === 0 || s !== "");
const same = (a: string, b: string) => (win() ? a.toLowerCase() === b.toLowerCase() : a === b);
const sameSegs = (a: string[], b: string[]) => a.length === b.length && a.every((s, i) => same(s, b[i]));
const startsWithSegs = (p: string[], prefix: string[]) => p.length >= prefix.length && prefix.every((s, i) => same(s, p[i]));

function findForeignBoardSegment(saved: unknown, home: string[], names: string[], depth: number): { parts: string[]; at: number } | undefined {
  if (typeof saved !== "string" || !path.isAbsolute(saved)) return undefined;
  const isBoard = (s: string) => names.some((n) => same(s, n));
  const parts = segments(path.resolve(saved));
  let at = -1;
  for (let i = 0, seen = 0; i < parts.length; i++) if (isBoard(parts[i]) && ++seen === depth) { at = i; break; }
  if (at < 0 || (at + 1 === home.length && home.every((s, i) => same(s, parts[i])))) return undefined;
  return { parts, at };
}

/** Moves `saved` into `boardDir` when it lies in another board folder; returns `saved` byte-unchanged otherwise. */
export function rerootBoardPath(saved: string, boardDir: string, earlier: string[] = []): string {
  const home = segments(path.resolve(boardDir)), names = [home[home.length - 1], ...earlier];
  const depth = home.filter((s) => names.some((n) => same(s, n))).length;
  const hit = findForeignBoardSegment(saved, home, names, depth);
  if (!hit || hit.at === hit.parts.length - 1) return saved;
  return path.join(path.resolve(boardDir), ...hit.parts.slice(hit.at + 1));
}

/** Card fields holding board-folder paths (plus adopted root worktrees). `ranIn` is never modified. */
interface Movable { adopted?: boolean; repoRoot?: string; ranIn?: string; worktree?: string; checks?: { run?: string; failure?: { log?: string } }; doneReview?: { file?: string; receipt?: string }; selfFinish?: { report?: string } }

/** Corrects saved paths in place for every card and relocates adopted worktrees; returns changed path count. */
export function rerootTasks(tasks: Movable[], boardDir: string, earlier: string[] = [], previousRoot?: string): number {
  const resolvedBoard = path.resolve(boardDir), currentRepo = path.dirname(resolvedBoard), currentRepoSegs = trimSegments(currentRepo);
  const home = segments(resolvedBoard), names = [home[home.length - 1], ...earlier];
  const depth = home.filter((s) => names.some((n) => same(s, n))).length;

  const oldRoots: string[][] = [];
  const addOldRoot = (segs: string[] | undefined) => {
    if (segs?.length && !sameSegs(segs, currentRepoSegs) && !oldRoots.some((r) => sameSegs(r, segs))) oldRoots.push(segs);
  };
  if (typeof previousRoot === "string" && path.isAbsolute(previousRoot)) addOldRoot(trimSegments(previousRoot));
  for (const t of tasks) {
    if (!t || typeof t !== "object") continue;
    if (typeof t.repoRoot === "string" && path.isAbsolute(t.repoRoot)) addOldRoot(trimSegments(t.repoRoot));
    for (const c of [t.worktree, t.ranIn, t.checks?.run, t.checks?.failure?.log, t.doneReview?.file, t.doneReview?.receipt, t.selfFinish?.report]) {
      const hit = findForeignBoardSegment(c, home, names, depth);
      if (hit && hit.at > 0) addOldRoot(hit.parts.slice(0, hit.at));
    }
  }
  oldRoots.sort((a, b) => b.length - a.length);

  let changed = 0;
  const fix = <T, K extends keyof T>(holder: T | undefined, key: K): boolean => {
    const was = holder?.[key];
    if (!holder || typeof was !== "string") return false;
    const now = rerootBoardPath(was, boardDir, earlier);
    if (now === was) return false;
    (holder[key] as unknown as string) = now;
    changed++;
    return true;
  };
  for (const t of tasks) {
    if (!t || typeof t !== "object") continue;
    const movedWorktree = fix(t, "worktree");
    if (!movedWorktree && t.adopted && typeof t.worktree === "string" && path.isAbsolute(t.worktree) && oldRoots.length) {
      const wtSegs = trimSegments(t.worktree);
      const matched = oldRoots.find((r) => startsWithSegs(wtSegs, r));
      if (matched && (!startsWithSegs(wtSegs, currentRepoSegs) || currentRepoSegs.length < matched.length)) {
        const rest = wtSegs.slice(matched.length);
        const relocated = rest.length ? path.join(currentRepo, ...rest) : currentRepo;
        if (relocated !== t.worktree) { t.worktree = relocated; changed++; }
      }
    }
    if (typeof t.repoRoot === "string" && path.isAbsolute(t.repoRoot) && !sameSegs(trimSegments(t.repoRoot), currentRepoSegs)) {
      t.repoRoot = currentRepo;
      changed++;
    }
    fix(t.checks, "run");
    fix(t.checks?.failure, "log");
    fix(t.doneReview, "file");
    fix(t.doneReview, "receipt");
    fix(t.selfFinish, "report");
  }
  return changed;
}
