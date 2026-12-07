// Where Entomatical may run and where its files go (the user, 13 November 2026): worktrees and temporary folders live inside the active
// workspace, never in the system temp folder or at a drive root. Entomatical runs only in a window with a saved workspace file, a folder
// open, and that folder a git repository's top folder. Everything it makes goes under <folder>/.entomatical: worktrees in wt/, temporary
// folders in tmp/. Plain Node (no vscode import), so tests, tools/board.js and test/run.js use the same rules.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/** A file in <folder>/.entomatical/tmp marking it as the top of Entomatical's temporary folders. Upward searches stop there. */
export const TEMP_MARKER = "ENTOMATICAL-TEMP-ROOT";

/**
 * A card id safe to put in a path (audit of 3 December 2026, finding 2): letters, digits, "_" and "-", so "../.." never names a folder
 * outside the board. Ids are six hex digits on the board, "t1" in tests, "speech-..." for imported speech cards. Not CARD_ID of
 * plan.ts, which is the six hex digits a plan file may name.
 */
export const SAFE_CARD_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** A row of tasks.json or of an archived run that may be taken as a card: an object whose id matches SAFE_CARD_ID. */
export const isCardRow = (row: unknown): boolean =>
  !!row && typeof row === "object" && !Array.isArray(row) && typeof (row as { id?: unknown }).id === "string" && SAFE_CARD_ID.test((row as { id: string }).id);

export interface WorkspaceCheck {
  /** The board's folder: the workspace's first folder, when every requirement is met. */
  repo?: string;
  /** What is missing, in the order to fix it. Empty when repo is set. */
  missing: string[];
}

/**
 * Whether HEAD in a real git repository on disk resolves to a commit (fast FS check for loose/packed refs; falls back to git for reftable).
 * Returns true when `.git` is absent (synthetic unit-test fixtures that mock `toplevel`).
 */
export function repoHasCommit(folder: string): boolean {
  const dotGit = path.join(folder, ".git");
  let st: fs.Stats;
  try { st = fs.lstatSync(dotGit); } catch { return true; }
  let gitDir: string;
  if (st.isDirectory()) {
    gitDir = dotGit;
  } else if (st.isFile()) {
    try {
      const m = /^gitdir:\s*(.+)$/mi.exec(fs.readFileSync(dotGit, "utf8"));
      if (!m) return true;
      gitDir = path.resolve(folder, m[1].trim());
    } catch { return true; }
  } else {
    return true;
  }
  let commonDir = gitDir;
  try {
    const common = fs.readFileSync(path.join(gitDir, "commondir"), "utf8").trim();
    if (common) commonDir = path.resolve(gitDir, common);
  } catch { /* normal repo */ }
  let head: string;
  try { head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim(); } catch { return true; }
  if (/^[0-9a-f]{40,64}$/i.test(head)) return true; // detached HEAD commit
  if (!head.startsWith("ref:")) return true;
  const ref = head.slice(4).trim();
  if (!ref) return false;
  if (fs.existsSync(path.join(gitDir, ...ref.split("/"))) || fs.existsSync(path.join(commonDir, ...ref.split("/")))) return true;
  try {
    const packed = fs.readFileSync(path.join(commonDir, "packed-refs"), "utf8");
    for (const line of packed.split(/\r?\n/)) {
      if (!line || line.startsWith("#") || line.startsWith("^")) continue;
      const space = line.indexOf(" ");
      if (space > 0 && line.slice(space + 1).trim() === ref) return true;
    }
  } catch { /* no packed-refs */ }
  if (fs.existsSync(path.join(commonDir, "reftable"))) {
    try {
      const { execFileSync } = require("child_process") as typeof import("child_process");
      let gitBin = "git";
      try { gitBin = (require("./program") as typeof import("./program")).programPath("git"); } catch { /* standalone workspace.js copy */ }
      execFileSync(gitBin, ["rev-parse", "--verify", "HEAD^{commit}"], { cwd: folder, stdio: "ignore", windowsHide: true, timeout: 5_000 });
      return true;
    } catch { return false; }
  }
  return false;
}

/**
 * workspaceFile: the window's workspace file (vscode.workspace.workspaceFile), scheme "untitled" before it is saved.
 * folders: the workspace's folders. toplevel: git's top folder for a folder, undefined outside git.
 * hasCommit: whether the repository has at least one commit (Dec 3 L4; defaults to `git rev-parse --verify HEAD`).
 */
export function checkWorkspace(
  workspaceFile: { scheme: string; fsPath: string } | undefined,
  folders: string[],
  toplevel: (dir: string) => string | undefined,
  hasCommit: (dir: string) => boolean = repoHasCommit,
): WorkspaceCheck {
  const missing: string[] = [];
  if (workspaceFile?.scheme !== "file") missing.push("Save this window as a workspace: File → Save Workspace As… (a .code-workspace file).");
  const folder = folders[0];
  if (!folder) missing.push("Add the project folder: File → Add Folder to Workspace….");
  else {
    const top = toplevel(folder);
    if (!top) missing.push(`Make ${folder} a git repository: run git init in it.`);
    else if (!samePath(top, folder, process.platform, true)) missing.push(`Open the repository's top folder (${top}), not ${folder}: worktrees and temporary folders go inside the open folder.`);
    else if (!hasCommit(folder)) missing.push("Make an initial commit before starting a task.");
  }
  return missing.length ? { missing } : { repo: path.resolve(folder!), missing };
}

/**
 * Two paths name the same folder: resolved, a trailing separator ignored, and on Windows either slash and any case (NTFS ignores case;
 * the Claude CLI writes C:/x/y keys, older ones C:\x\y). `platform` other than this machine's compares as that OS would (fixtures).
 * `real`: links followed first (realpath), and case ignored on macOS too, whose default file system ignores it. The one copy of this
 * rule (audit of 4 December 2026, finding 19: five had drifted apart).
 */
export function samePath(a: string, b: string, platform: string = process.platform, real = false): boolean {
  const win = platform === "win32";
  const norm = (p: string) => {
    let r: string;
    if (real && platform === process.platform) { try { r = fs.realpathSync.native(p); } catch { r = path.resolve(p); } }
    else r = win ? path.win32.resolve(p) : path.posix.resolve(p);
    if (win) return r.replace(/\//g, "\\").replace(/(?<=[^:\\])\\+$/, "").toLowerCase();
    r = r.replace(/(?<=.)\/+$/, "");
    return real && platform !== "linux" ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
}

/** <repo>/.entomatical/tmp, made with its marker when missing. */
export function tempRoot(repo: string): string {
  const root = path.join(repo, ".entomatical", "tmp");
  const marker = path.join(root, TEMP_MARKER);
  if (!fs.existsSync(marker)) {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(marker, "Entomatical's temporary folders for this workspace. Searches for a git repository or a board stop here.\n");
  }
  return root;
}

/** The data folder's name before 18 November 2026, in two parts so tools/rename-identifiers.js has nothing to rename here. */
const OLD_DATA = "." + ["agent", "board"].join("");
/**
 * The first old data folder in `dirs` (the home folder, the workspace folder) with no .entomatical beside it: nobody has renamed it
 * yet, and a board started now would be empty. Undefined when there is none.
 */
export function unmovedDataFolder(dirs: string[]): string | undefined {
  return dirs.map((d) => path.join(d, OLD_DATA)).find((old) => fs.existsSync(old) && !fs.existsSync(path.join(path.dirname(old), ".entomatical")));
}

/** True when dir holds the temporary-folder marker: an upward search for a repository or a board stops at it. */
export const isTempRoot = (dir: string) => fs.existsSync(path.join(dir, TEMP_MARKER));

let home: string | undefined;
/** The active board's folder, for temporary folders made outside a Board (speech). */
export const setWorkspaceRepo = (repo: string | undefined) => void (home = repo);
export const workspaceRepo = () => home;

/** A new folder for one job: under the workspace's .entomatical/tmp, or the system temp folder only when no board is open. */
export function makeTemp(prefix: string, repo = home): string {
  const base = repo ? path.join(tempRoot(repo), prefix.replace(/-$/, "")) : os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, prefix.endsWith("-") ? prefix : `${prefix}-`));
}

/** Environment for a process working under the workspace's temp root: its temp folder, and git kept from climbing into the repository. */
export function tempEnv(dir: string, root: string): Record<string, string> {
  return { TMP: dir, TEMP: dir, TMPDIR: dir, GIT_CEILING_DIRECTORIES: root };
}