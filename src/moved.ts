// F118: a board's saved paths after its workspace folder was renamed or moved.
//
// tasks.json keeps a few absolute paths into the board's own folder (<repo>/.entomatical): a card's worktree, its check run and
// that run's failure log, and its review's file and receipt. Rename or move the workspace folder and they still name the old one.
// On 17 November 2026, after the workspace folder took the name "Entomatical" on disk, 54 cards pointed at the old folder: Finish made that
// folder again to check a branch out, then refused to delete "a worktree of another repo". The board corrects these paths
// whenever it reads or writes its list (src/board.ts), so nothing has to be edited by hand.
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

/**
 * `saved`, moved into `boardDir` when it lies in the board folder of another place; otherwise `saved` itself, unchanged to the
 * byte (so a path that is right already, in any letter case Windows accepts, is never counted as corrected).
 *
 * The board folder is found by its name as a whole path segment (".entomatical-speech" is another folder). A board can sit inside
 * another board's folder (a test repository under .entomatical/tmp, a worktree's own board), so the segment that counts is the one
 * as deep as this board's: the second such segment for a board that is itself inside one.
 *
 * `earlier`: names the board folder had before, for a board folder that was itself renamed; a path under one of them moves too.
 */
export function rerootBoardPath(saved: string, boardDir: string, earlier: string[] = []): string {
  if (typeof saved !== "string" || !path.isAbsolute(saved)) return saved;
  const home = segments(path.resolve(boardDir)), names = [home[home.length - 1], ...earlier];
  const board = (s: string) => names.some((n) => same(s, n));
  const depth = home.filter(board).length;
  const parts = segments(path.resolve(saved));
  let at = -1;
  for (let i = 0, seen = 0; i < parts.length; i++) if (board(parts[i]) && ++seen === depth) { at = i; break; }
  if (at < 0 || at === parts.length - 1) return saved; // in no board folder, or a board folder itself
  if (at + 1 === home.length && home.every((s, i) => same(s, parts[i]))) return saved; // this board's already
  return path.join(path.resolve(boardDir), ...parts.slice(at + 1));
}

/** The card fields that hold a path into the board's folder (plus adopted root worktrees, CORE-STATE-04). `ranIn` is never modified: Grok and Antigravity file their usage under the folder as it was named then. */
interface Movable { adopted?: boolean; repoRoot?: string; ranIn?: string; worktree?: string; checks?: { run?: string; failure?: { log?: string } }; doneReview?: { file?: string; receipt?: string }; selfFinish?: { report?: string } }

/** Extracts the previous repository root segments from a board-folder path that still points at an older folder. */
function oldRepoSegmentsFrom(saved: unknown, home: string[], names: string[], depth: number): string[] | undefined {
  if (typeof saved !== "string" || !path.isAbsolute(saved)) return undefined;
  const isBoard = (s: string) => names.some((n) => same(s, n));
  const parts = segments(path.resolve(saved));
  let at = -1;
  for (let i = 0, seen = 0; i < parts.length; i++) if (isBoard(parts[i]) && ++seen === depth) { at = i; break; }
  if (at <= 0) return undefined;
  if (at + 1 === home.length && home.every((s, i) => same(s, parts[i]))) return undefined;
  return parts.slice(0, at);
}

/**
 * Corrects saved paths in place for every card; returns the number of paths it changed (0 on a second pass).
 * Also relocates adopted cards whose `worktree` was the previous repository root (or a subfolder of it), detecting the old root
 * from `previousRoot`, a saved `repoRoot` field, or existing `.entomatical/` paths on the board (235c64 CORE-STATE-04).
 */
export function rerootTasks(tasks: Movable[], boardDir: string, earlier: string[] = [], previousRoot?: string): number {
  const resolvedBoard = path.resolve(boardDir);
  const currentRepo = path.dirname(resolvedBoard);
  const currentRepoSegs = trimSegments(currentRepo);
  const home = segments(resolvedBoard);
  const names = [home[home.length - 1], ...earlier];
  const depth = home.filter((s) => names.some((n) => same(s, n))).length;

  const oldRoots: string[][] = [];
  const addOldRoot = (segs: string[] | undefined) => {
    if (!segs || !segs.length || sameSegs(segs, currentRepoSegs)) return;
    if (!oldRoots.some((r) => sameSegs(r, segs))) oldRoots.push(segs);
  };
  if (typeof previousRoot === "string" && path.isAbsolute(previousRoot)) addOldRoot(trimSegments(previousRoot));
  for (const t of tasks) {
    if (!t || typeof t !== "object") continue;
    if (typeof t.repoRoot === "string" && path.isAbsolute(t.repoRoot)) addOldRoot(trimSegments(t.repoRoot));
    for (const candidate of [t.worktree, t.ranIn, t.checks?.run, t.checks?.failure?.log, t.doneReview?.file, t.doneReview?.receipt, t.selfFinish?.report]) {
      addOldRoot(oldRepoSegmentsFrom(candidate, home, names, depth));
    }
  }
  oldRoots.sort((a, b) => b.length - a.length);

  let changed = 0;
  const fix = <T, K extends keyof T>(holder: T | undefined, key: K): boolean => {
    const was = holder?.[key];
    if (!holder || typeof was !== "string") return false;
    const now = rerootBoardPath(was, boardDir, earlier);
    if (now !== was) { (holder[key] as unknown as string) = now; changed++; return true; }
    return false;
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
