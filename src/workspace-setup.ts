// F126 Set up this workspace: creates .code-workspace, search.exclude, git init/first commit, and optional remote/P2P setup.
import * as fs from "fs";
import * as path from "path";
import { execFile } from "child_process";
import * as vscode from "vscode";
import { programPath } from "./program";
import { errMsg, tryOr } from "./util";

export type Run = (cmd: string, args: string[], cwd: string) => Promise<string>;
export type SetupMemento = Pick<vscode.Memento, "get" | "update">;

export type RepoVisibility = "local" | "private" | "public";
export const REPO_VISIBILITIES: readonly RepoVisibility[] = ["local", "private", "public"];
export type RepoHost = "github" | "gitlab" | "forgejo" | "bitbucket" | "radicle";
export type RepoSystem = "local" | RepoHost;
export const REPO_SYSTEMS: readonly RepoSystem[] = ["local", "github", "gitlab", "forgejo", "bitbucket", "radicle"];
export interface SetUpOptions { visibility?: RepoVisibility; repoSystem?: RepoSystem; remoteUrl?: string }

export const SETUP_DISMISSED_KEY = "entomatical.setup.dismissedFolders";

export function normalizeRepoVisibility(value: unknown): RepoVisibility {
  return typeof value === "string" && (REPO_VISIBILITIES as readonly string[]).includes(value) ? (value as RepoVisibility) : "local";
}
export function normalizeRepoSystem(value: unknown): RepoSystem {
  return typeof value === "string" && (REPO_SYSTEMS as readonly string[]).includes(value) ? (value as RepoSystem) : "local";
}
export function sanitizeRemoteUrl(value: unknown): string | undefined {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return !trimmed || /[\x00-\x1f\x7f]/.test(trimmed) || trimmed.startsWith("-") ? undefined : trimmed;
}
const run: Run = (cmd, args, cwd) => new Promise((resolve, reject) => {
  execFile(programPath(cmd), args, { cwd, encoding: "utf8", windowsHide: true, timeout: 120_000 }, (e, stdout, stderr) =>
    e ? reject(new Error(`${cmd} ${args[0]}: ${(stderr || e.message).trim().split("\n").slice(-3).join(" ")}`)) : resolve(stdout.trim()));
});
const execOk = (exec: Run, cmd: string, args: string[], cwd: string) => exec(cmd, args, cwd).then(() => true, () => false);
export function normalizeSetupFolder(folder: string): string {
  let resolved = path.resolve(folder);
  resolved = process.platform === "win32" ? resolved.replace(/\//g, "\\").replace(/(?<=[^:\\])\\+$/, "").toLowerCase() : resolved.replace(/(?<=.)\/+$/, "");
  return process.platform === "darwin" ? resolved.toLowerCase() : resolved;
}
export function ensureSearchExclude(folder: string): boolean {
  const vscodeDir = path.join(folder, ".vscode"), settingsFile = path.join(vscodeDir, "settings.json");
  let data: Record<string, unknown> = {};
  if (fs.existsSync(settingsFile)) {
    const parsed = tryOr<unknown>(() => JSON.parse(fs.readFileSync(settingsFile, "utf8").replace(/^\uFEFF/, "")), null);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    data = parsed as Record<string, unknown>;
  }
  const existing = data["search.exclude"];
  if (existing !== undefined && (typeof existing !== "object" || existing === null || Array.isArray(existing))) return false;
  const exclude = { ...(existing as Record<string, unknown> | undefined) };
  if (exclude["**/.entomatical"] === true) return false;
  exclude["**/.entomatical"] = true; data["search.exclude"] = exclude;
  fs.mkdirSync(vscodeDir, { recursive: true });
  fs.writeFileSync(settingsFile, JSON.stringify(data, null, "\t") + "\n");
  return true;
}
function workspaceFileFor(folder: string): { file: string; exists: boolean } {
  const own = path.join(folder, `${path.basename(folder)}.code-workspace`);
  if (fs.existsSync(own)) return { file: own, exists: true };
  const found = fs.readdirSync(folder).filter((n) => n.endsWith(".code-workspace"));
  return found.length === 1 ? { file: path.join(folder, found[0]), exists: true } : { file: own, exists: false };
}

const realPath = (p: string) => tryOr(() => fs.realpathSync.native(p), path.resolve(p));
const normPath = (p: string) => (process.platform === "linux" ? realPath(p) : realPath(p).toLowerCase());
const repoName = (folder: string) => path.basename(folder).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "workspace";

const SETUP_VIS_PICKS: readonly { visibility: RepoVisibility; label: string; description: string; detail: string }[] = [
  { visibility: "local", label: "Local", description: "Default · Local only", detail: "Local git repository only. Stay local or add any remote later." },
  { visibility: "private", label: "Private", description: "Remote / P2P", detail: "Private remote repository or peer-to-peer Radicle repository." },
  { visibility: "public", label: "Public", description: "Remote / P2P", detail: "Public remote repository or peer-to-peer Radicle repository." },
];

const SETUP_HOST_PICKS: readonly { system: RepoHost; label: string; description: string; detail: string }[] = [
  { system: "github", label: "GitHub", description: "gh CLI or remote URL", detail: "GitHub repository via gh CLI, or connect a GitHub remote URL." },
  { system: "gitlab", label: "GitLab", description: "glab CLI or remote URL", detail: "GitLab repository via glab CLI, or connect a GitLab remote URL." },
  { system: "forgejo", label: "Forgejo", description: "Codeberg / Gitea / remote URL", detail: "Connect a Forgejo, Codeberg, or Gitea remote URL to origin." },
  { system: "bitbucket", label: "Bitbucket", description: "Remote URL", detail: "Connect a Bitbucket remote URL to origin." },
  { system: "radicle", label: "Radicle", description: "Peer-to-peer (rad CLI)", detail: "Peer-to-peer Radicle repository via rad CLI alongside local Git." },
];

const URL_FORGE_LABELS: Record<"forgejo" | "bitbucket", { label: string; hint: string }> = {
  forgejo: { label: "Forgejo", hint: "Forgejo or Codeberg" },
  bitbucket: { label: "Bitbucket", hint: "Bitbucket" },
};

function resolveSetupChoice(options?: SetUpOptions): { visibility: RepoVisibility; repoSystem: RepoSystem; remoteUrl?: string } {
  const rawSys = normalizeRepoSystem(options?.repoSystem);
  const visibility: RepoVisibility = options?.visibility !== undefined
    ? normalizeRepoVisibility(options.visibility)
    : rawSys === "local" ? "local" : "private";
  return { visibility, repoSystem: visibility === "local" ? "local" : rawSys, remoteUrl: sanitizeRemoteUrl(options?.remoteUrl) };
}

export async function setUp(folder: string, progress: (step: string) => void, exec: Run = run, options?: SetUpOptions): Promise<{ file: string; notes: string[] }> {
  const { visibility, repoSystem, remoteUrl } = resolveSetupChoice(options);
  const visWord = visibility === "public" ? "public" : "private", visFlag = `--${visWord}`, notes: string[] = [];
  let top = await exec("git", ["rev-parse", "--show-toplevel"], folder).then(path.resolve, () => undefined);
  if (top && normPath(top) !== normPath(folder)) {
    if (await exec("git", ["ls-files", "--", "."], folder).then((out) => out.trim() !== "", () => true)) folder = top;
    else { notes.push(`set up ${path.basename(folder)} as its own repository: ${path.basename(top)} tracks none of its files`); top = undefined; }
  }
  const ws = workspaceFileFor(folder);
  if (!ws.exists) { progress("Writing the workspace file"); fs.writeFileSync(ws.file, JSON.stringify({ folders: [{ path: "." }], settings: {} }, null, "\t") + "\n"); notes.push(`made ${path.basename(ws.file)}`); }
  if (ensureSearchExclude(folder)) notes.push("excluded .entomatical from VS Code search");
  let createdRepo = false;
  if (!top) { progress("Making a git repository"); await exec("git", ["init", "-b", "main"], folder); top = folder; createdRepo = true; notes.push("made a local git repository"); }
  if (!(await execOk(exec, "git", ["rev-parse", "--verify", "HEAD"], folder))) {
    progress("Making the first commit");
    const wsName = path.basename(ws.file), spec = `:(literal)${wsName}`;
    await exec("git", ["add", "-f", "--", spec], folder);
    await exec("git", ["commit", "-m", `Add ${wsName}`, "--only", "--", spec], folder);
    notes.push("committed the workspace file (your other files are not committed)");
  }
  const hasRemote = async (name: string) => (await exec("git", ["remote"], folder)).split(/\r?\n/).includes(name);
  const addRemoteOrigin = async (label: string, url: string) => {
    if (await hasRemote("origin")) { notes.push("kept existing origin remote"); return; }
    progress(`Connecting ${label} remote`);
    await exec("git", ["remote", "add", "--", "origin", url], folder);
    if (!createdRepo) { notes.push(`added ${label} remote origin (existing repository was not pushed automatically)`); return; }
    try { await exec("git", ["push", "-u", "origin", "main"], folder); notes.push(`connected ${label} remote origin and pushed main`); }
    catch (e) { notes.push(`added ${label} remote origin (push failed: ${errMsg(e)})`); }
  };
  if (repoSystem === "github" || repoSystem === "gitlab") {
    const isGitHub = repoSystem === "github", label = isGitHub ? "GitHub" : "GitLab", cli = isGitHub ? "gh" : "glab";
    if (remoteUrl) await addRemoteOrigin(label, remoteUrl);
    else if (!(await hasRemote("origin"))) {
      if (!createdRepo) notes.push(`kept the existing local git repository without creating a ${label} remote`);
      else {
        progress(`Making a ${visWord} ${label} repository`);
        if (!(await execOk(exec, cli, ["auth", "status"], folder))) notes.push(`no ${label} repository: the ${label} CLI (${cli}) is missing or not signed in; run ${cli} auth login or enter a ${label} remote URL`);
        else {
          const name = repoName(folder);
          try {
            let pushed = isGitHub;
            if (isGitHub) await exec("gh", ["repo", "create", name, visFlag, "--source", folder, "--remote", "origin", "--push"], folder);
            else {
              await exec("glab", ["repo", "create", name, visFlag, "--defaultBranch", "main"], folder);
              if (await hasRemote("origin")) { await exec("git", ["push", "-u", "origin", "main"], folder); pushed = true; }
            }
            const url = await exec("git", ["remote", "get-url", "origin"], folder).catch(() => name);
            notes.push(`made the ${visWord} ${label} repository ${url.replace(/\.git$/, "")}${pushed ? " and pushed main" : ""}`);
          } catch (e) { notes.push(`no ${label} repository (${errMsg(e)})`); }
        }
      }
    }
  } else if (repoSystem === "forgejo" || repoSystem === "bitbucket") {
    const meta = URL_FORGE_LABELS[repoSystem];
    if (remoteUrl) await addRemoteOrigin(meta.label, remoteUrl);
    else if (!(await hasRemote("origin"))) notes.push(`no ${meta.label} remote added: enter a ${meta.hint} remote URL in Set up, or run git remote add origin <url> later`);
  } else if (repoSystem === "radicle") {
    progress("Initializing Radicle repository");
    if (!(await execOk(exec, "rad", ["self"], folder))) notes.push("no Radicle repository: the Radicle CLI (rad) is missing or not initialized; run rad auth, then rad init in this folder");
    else if (await hasRemote("rad")) notes.push("kept existing Radicle repository");
    else if (!createdRepo) notes.push("kept the existing local git repository without initializing a Radicle repository");
    else {
      try { await exec("rad", ["init", "--name", repoName(folder), "--description", "", "--default-branch", "main", visFlag, "--no-confirm"], folder); notes.push(`initialized ${visWord} Radicle repository`); }
      catch (e) { notes.push(`no Radicle repository (${errMsg(e)})`); }
    }
  }
  return { file: ws.file, notes };
}
let settingUp = false;
export async function setUpWorkspace(options?: SetUpOptions): Promise<void> {
  if (settingUp) return;
  settingUp = true;
  try {
    const open = (vscode.workspace.workspaceFolders ?? []).find((f) => f.uri.scheme === "file")?.uri.fsPath;
    const folder = open ?? (await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, title: "Entomatical: the project folder to set up", openLabel: "Set up" }))?.[0]?.fsPath;
    if (!folder) return;
    let chosen: { visibility: RepoVisibility; repoSystem: RepoSystem; remoteUrl?: string };
    if (options?.visibility || options?.repoSystem) chosen = resolveSetupChoice(options);
    else {
      const pickedVis = await vscode.window.showQuickPick(SETUP_VIS_PICKS, { title: "Entomatical: choose repository visibility", placeHolder: "Local works on its own; Private or Public configures a remote or P2P host" });
      if (!pickedVis) return;
      if (pickedVis.visibility === "local") chosen = { visibility: "local", repoSystem: "local" };
      else {
        const pickedHost = await vscode.window.showQuickPick(SETUP_HOST_PICKS, { title: "Entomatical: choose host or network", placeHolder: `Choose where to host this ${pickedVis.visibility} repository` });
        if (!pickedHost) return;
        let remoteUrl: string | undefined;
        if (pickedHost.system === "github" || pickedHost.system === "gitlab") {
          const isGitHub = pickedHost.system === "github", label = isGitHub ? "GitHub" : "GitLab", cli = isGitHub ? "gh" : "glab";
          const rawUrl = await vscode.window.showInputBox({
            title: `Entomatical: ${label} remote URL (optional)`,
            prompt: `Enter an existing ${label} remote URL to add as origin, or press Enter to create a ${pickedVis.visibility} repository with ${cli}`,
            placeHolder: isGitHub ? "https://github.com/user/repo.git (leave empty to use gh)" : "https://gitlab.com/user/repo.git (leave empty to use glab)",
            ignoreFocusOut: true,
          });
          if (rawUrl === undefined) return;
          remoteUrl = sanitizeRemoteUrl(rawUrl);
        } else if (pickedHost.system === "forgejo" || pickedHost.system === "bitbucket") {
          const meta = URL_FORGE_LABELS[pickedHost.system];
          const rawUrl = await vscode.window.showInputBox({
            title: `Entomatical: ${meta.label} remote URL (optional)`, prompt: `Enter a ${meta.hint} remote URL to add as origin, or press Enter to set up local Git only`,
            placeHolder: pickedHost.system === "forgejo" ? "https://codeberg.org/user/repo.git" : "https://bitbucket.org/workspace/repo.git", ignoreFocusOut: true,
          });
          if (rawUrl === undefined) return;
          remoteUrl = sanitizeRemoteUrl(rawUrl);
        }
        chosen = { visibility: pickedVis.visibility, repoSystem: pickedHost.system, remoteUrl };
      }
    }
    const done = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Entomatical: setting up" },
      (p) => setUp(folder, (message) => p.report({ message }), run, chosen));
    const current = vscode.workspace.workspaceFile?.scheme === "file" ? vscode.workspace.workspaceFile.fsPath : undefined;
    const summaryText = done.notes.length ? done.notes.join("; ") : "nothing was missing";
    if (done.notes.some((n) => n.startsWith("no ") || n.includes("push failed:"))) {
      if (await vscode.window.showWarningMessage(`Entomatical: ${summaryText}. Reopen the window to start the board.`, "Reopen Window") !== "Reopen Window") return;
    } else void vscode.window.showInformationMessage(`Entomatical: ${summaryText}. The window reopens with the board.`);
    if (current && normPath(current) === normPath(done.file)) await vscode.commands.executeCommand("workbench.action.reloadWindow");
    else await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(done.file), { forceReuseWindow: true });
  } finally { settingUp = false; }
}
let setupState: SetupMemento | undefined;
const dismissedFallback = new Set<string>();
export function initWorkspaceSetup(state: SetupMemento | undefined): void { setupState = state; }
const readDismissed = (store: SetupMemento | undefined) => { const raw = store?.get<unknown>(SETUP_DISMISSED_KEY); return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : []; };
export function offerSetup(missing: string[], state?: SetupMemento): void {
  const firstFolder = (vscode.workspace.workspaceFolders ?? []).find((f) => f.uri.scheme === "file")?.uri.fsPath;
  if (!missing.length || !firstFolder) return;
  const folderKey = normalizeSetupFolder(firstFolder), store = state ?? setupState;
  if (dismissedFallback.has(folderKey) || readDismissed(store).includes(folderKey)) return;
  void vscode.window.showInformationMessage("Entomatical: this window is not set up for the board. Set up makes the workspace file (and a local git repository if needed), then reopens the window.", "Set up", "Don't ask again")
    .then(async (pick) => {
      if (pick === "Don't ask again") {
        dismissedFallback.add(folderKey);
        if (store) { const cur = readDismissed(store); if (!cur.includes(folderKey)) await store.update(SETUP_DISMISSED_KEY, [...cur, folderKey]); }
        return;
      }
      if (pick === "Set up") void setUpWorkspace().catch((e) => vscode.window.showErrorMessage(`Entomatical setup: ${errMsg(e)}`));
    });
}
