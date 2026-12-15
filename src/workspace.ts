// Workspace layout and temporary-root rules. Plain Node (no vscode import), shared with tools/board.js and test/run.js.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export const TEMP_MARKER = "ENTOMATICAL-TEMP-ROOT";
export const SAFE_CARD_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const isCardRow = (row: unknown): boolean =>
  !!row && typeof row === "object" && !Array.isArray(row) && typeof (row as { id?: unknown }).id === "string" && SAFE_CARD_ID.test((row as { id: string }).id);

export interface WorkspaceCheck { repo?: string; missing: string[] }

/** Whether HEAD resolves to a commit without spawning git unless reftable is used. */
export function repoHasCommit(folder: string): boolean {
  const dotGit = path.join(folder, ".git");
  let st: fs.Stats;
  try { st = fs.lstatSync(dotGit); } catch { return true; }
  let gitDir: string;
  if (st.isDirectory()) gitDir = dotGit;
  else if (st.isFile()) {
    try {
      const m = /^gitdir:\s*(.+)$/mi.exec(fs.readFileSync(dotGit, "utf8"));
      if (!m) return true;
      gitDir = path.resolve(folder, m[1].trim());
    } catch { return true; }
  } else return true;
  let commonDir = gitDir;
  try { const c = fs.readFileSync(path.join(gitDir, "commondir"), "utf8").trim(); if (c) commonDir = path.resolve(gitDir, c); } catch { /* normal repo */ }
  let head: string;
  try { head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim(); } catch { return true; }
  if (/^[0-9a-f]{40,64}$/i.test(head) || !head.startsWith("ref:")) return true;
  const ref = head.slice(4).trim();
  if (!ref) return false;
  if (fs.existsSync(path.join(gitDir, ...ref.split("/"))) || fs.existsSync(path.join(commonDir, ...ref.split("/")))) return true;
  try {
    for (const line of fs.readFileSync(path.join(commonDir, "packed-refs"), "utf8").split(/\r?\n/)) {
      if (!line || line[0] === "#" || line[0] === "^") continue;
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

/** Compares paths using OS-appropriate separator/case rules and optional realpath resolution. */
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
  const root = path.join(repo, ".entomatical", "tmp"), marker = path.join(root, TEMP_MARKER);
  if (!fs.existsSync(marker)) {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(marker, "Entomatical's temporary folders for this workspace. Searches for a git repository or a board stop here.\n");
  }
  return root;
}

const OLD_DATA = "." + ["agent", "board"].join("");
export function unmovedDataFolder(dirs: string[]): string | undefined {
  return dirs.map((d) => path.join(d, OLD_DATA)).find((old) => fs.existsSync(old) && !fs.existsSync(path.join(path.dirname(old), ".entomatical")));
}

export const isTempRoot = (dir: string) => fs.existsSync(path.join(dir, TEMP_MARKER));

let home: string | undefined;
export const setWorkspaceRepo = (repo: string | undefined) => void (home = repo);
export const workspaceRepo = () => home;

export function makeTemp(prefix: string, repo = home): string {
  const base = repo ? path.join(tempRoot(repo), prefix.replace(/-$/, "")) : os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, prefix.endsWith("-") ? prefix : `${prefix}-`));
}

export function tempEnv(dir: string, root: string): Record<string, string> {
  return { TMP: dir, TEMP: dir, TMPDIR: dir, GIT_CEILING_DIRECTORIES: root };
}