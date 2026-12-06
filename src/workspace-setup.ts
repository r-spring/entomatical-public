// F126 Set up this workspace (25 November 2026): "it should all do that as soon as I open up a workspace". A window that fails
// checkWorkspace (workspace.ts) gets one click that does what the user did by hand: a .code-workspace file in the folder, a git
// repository with a first commit (a card's worktree needs one), a private GitHub repository as origin, then the workspace opens in this
// window, which restarts Entomatical with its board. The rule itself is unchanged: this only satisfies it.
import * as fs from "fs";
import * as path from "path";
import { execFile } from "child_process";
import * as vscode from "vscode";
import { programPath } from "./program";

type Run = (cmd: string, args: string[], cwd: string) => Promise<string>;

const run: Run = (cmd, args, cwd) => new Promise((resolve, reject) => {
  execFile(programPath(cmd), args, { cwd, encoding: "utf8", windowsHide: true, timeout: 120_000 }, (e, stdout, stderr) => {
    if (e) reject(new Error(`${cmd} ${args[0]}: ${(stderr || e.message).trim().split("\n").slice(-3).join(" ")}`));
    else resolve(stdout.trim());
  });
});
const ok = (cmd: string, args: string[], cwd: string) => run(cmd, args, cwd).then(() => true, () => false);

/** The folder's workspace file: the one named after the folder, else the only one there, else a new `<folder name>.code-workspace`. */
export function workspaceFileFor(folder: string): { file: string; exists: boolean } {
  const own = path.join(folder, `${path.basename(folder)}.code-workspace`);
  if (fs.existsSync(own)) return { file: own, exists: true };
  const found = fs.readdirSync(folder).filter((n) => n.endsWith(".code-workspace"));
  return found.length === 1 ? { file: path.join(folder, found[0]), exists: true } : { file: own, exists: false };
}

/** A GitHub repository name from a folder name: letters, digits, `.`, `-`, `_`; anything else becomes `-`. */
export const githubName = (folder: string) => path.basename(folder).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "workspace";

/** Runs the setup; returns the notes for its closing message. Throws on a step the board cannot start without. */
async function setUp(folder: string, progress: (step: string) => void): Promise<{ file: string; notes: string[] }> {
  const notes: string[] = [];
  let top = await run("git", ["rev-parse", "--show-toplevel"], folder).then(path.resolve, () => undefined);
  if (top) folder = top; // a subfolder: the board needs the repository's top folder
  const ws = workspaceFileFor(folder);
  if (!ws.exists) {
    progress("Writing the workspace file");
    fs.writeFileSync(ws.file, JSON.stringify({ folders: [{ path: "." }], settings: {} }, null, "\t") + "\n");
    notes.push(`made ${path.basename(ws.file)}`);
  }
  if (!top) {
    progress("Making a git repository");
    await run("git", ["init", "-b", "main"], folder);
    top = folder;
    notes.push("made a git repository");
  }
  if (!(await ok("git", ["rev-parse", "--verify", "HEAD"], folder))) {
    // Only the workspace file goes in the first commit: the folder's other files are the user's to add, and none of them is pushed unseen.
    progress("Making the first commit");
    const wsName = path.basename(ws.file);
    const spec = `:(literal)${wsName}`;
    await run("git", ["add", "-f", "--", spec], folder);
    await run("git", ["commit", "-m", `Add ${wsName}`, "--only", "--", spec], folder);
    notes.push("committed the workspace file (your other files are not committed)");
  }
  if (!(await run("git", ["remote"], folder)).split(/\r?\n/).includes("origin")) {
    progress("Making a private GitHub repository");
    if (!(await ok("gh", ["auth", "status"], folder))) notes.push("no GitHub repository: the GitHub CLI (gh) is missing or not signed in; run gh auth login, then Set up again");
    else {
      const name = githubName(folder);
      try {
        await run("gh", ["repo", "create", name, "--private", "--source", folder, "--remote", "origin", "--push"], folder);
        const url = await run("git", ["remote", "get-url", "origin"], folder).catch(() => name);
        notes.push(`made the private GitHub repository ${url.replace(/\.git$/, "")} and pushed main`);
      } catch (e) { notes.push(`no GitHub repository (${(e as Error).message})`); }
    }
  }
  return { file: ws.file, notes };
}

let settingUp = false;

/** "Entomatical: Set Up This Workspace": the board's Set up button and the notification at a window that cannot run the board. */
export async function setUpWorkspace(): Promise<void> {
  if (settingUp) return;
  settingUp = true;
  try {
    const open = (vscode.workspace.workspaceFolders ?? []).find((f) => f.uri.scheme === "file")?.uri.fsPath;
    const folder = open ?? (await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, title: "Entomatical: the project folder to set up", openLabel: "Set up" }))?.[0]?.fsPath;
    if (!folder) return;
    const done = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Entomatical: setting up" },
      (p) => setUp(folder, (message) => p.report({ message })));
    const current = vscode.workspace.workspaceFile?.scheme === "file" ? vscode.workspace.workspaceFile.fsPath : undefined;
    const summaryText = done.notes.length ? done.notes.join("; ") : "nothing was missing";
    const hasWarning = done.notes.some((n) => n.startsWith("no GitHub repository"));
    if (hasWarning) {
      const pick = await vscode.window.showWarningMessage(`Entomatical: ${summaryText}. Reopen the window to start the board.`, "Reopen Window");
      if (pick !== "Reopen Window") return;
    } else {
      void vscode.window.showInformationMessage(`Entomatical: ${summaryText}. The window reopens with the board.`);
    }
    const norm = (p: string) => (process.platform === "linux" ? path.resolve(p) : path.resolve(p).toLowerCase());
    if (current && norm(current) === norm(done.file)) await vscode.commands.executeCommand("workbench.action.reloadWindow");
    else await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(done.file), { forceReuseWindow: true });
  } finally {
    settingUp = false;
  }
}

/** At activation of a window with a folder but no board: one notification offering the setup. */
export function offerSetup(missing: string[]): void {
  if (!missing.length || !(vscode.workspace.workspaceFolders ?? []).some((f) => f.uri.scheme === "file")) return;
  void vscode.window.showInformationMessage("Entomatical: this window is not set up for the board. Set up makes the workspace file, a git repository and a private GitHub repository, then reopens the window.", "Set up")
    .then((pick) => { if (pick) void setUpWorkspace().catch((e) => vscode.window.showErrorMessage(`Entomatical setup: ${e instanceof Error ? e.message : String(e)}`)); });
}
