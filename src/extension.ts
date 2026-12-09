import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import type { Board, Task } from "./board";
import type { findCodexWsl } from "./codex";
import type { ModelProvider } from "./models";
import type { ActionKey, ActionPick, ActionPicks } from "./action-picks";
import type { RunLog, WhenFull } from "./error-log";
import type { PanelHost, ProviderPanel } from "./providerPanel";

import type { AsanaSelection } from "./asana-board";
import type { DoneReview } from "./done-review";
import type { Authorization, EffectConfirmation, FixFinish, Readiness, VaultQuestion } from "./finish";
import type { HeadlessActivity } from "./headless-activity";
import type { HelperKind, HelperTabs } from "./helper-tab";
import type { FoundPlan } from "./plan";
import type { PlanAnswered, PlanHelp } from "./plan-helper";
import type { Provider } from "./profiles";
import type { DoneInput, DoneProposal } from "./text-actions";
import type { Voice } from "./voice";
import type { TextVia } from "./worker";

/** Memoized lazy loader for cold/on-demand modules so cold startup skips parsing unused code. */
function lazy<T>(load: () => T): () => T {
  let mod: T | undefined;
  return () => (mod ??= load());
}

const selftestMod = lazy(() => require("./selftest") as typeof import("./selftest"));
const voiceMod = lazy(() => require("./voice") as typeof import("./voice"));
const speechSettingsMod = lazy(() => require("./speech-settings") as typeof import("./speech-settings"));
const doneReviewMod = lazy(() => require("./done-review") as typeof import("./done-review"));
const finishMod = lazy(() => require("./finish") as typeof import("./finish"));
const autoFinishMod = lazy(() => require("./auto-finish") as typeof import("./auto-finish"));
const councilMod = lazy(() => require("./council") as typeof import("./council"));
const planMod = lazy(() => require("./plan") as typeof import("./plan"));
const planHelperMod = lazy(() => require("./plan-helper") as typeof import("./plan-helper"));
const planSetupMod = lazy(() => require("./plan-setup") as typeof import("./plan-setup"));
const textActionsMod = lazy(() => require("./text-actions") as typeof import("./text-actions"));
const workerMod = lazy(() => require("./worker") as typeof import("./worker"));
const promptLintMod = lazy(() => require("./prompt-lint") as typeof import("./prompt-lint"));
const mcpHealthMod = lazy(() => require("./mcp-health") as typeof import("./mcp-health"));
const refineContextMod = lazy(() => require("./refine-context") as typeof import("./refine-context"));
const helperTabMod = lazy(() => require("./helper-tab") as typeof import("./helper-tab"));
const appearanceMod = lazy(() => require("./appearance") as typeof import("./appearance"));
const helperReceiptMod = lazy(() => require("./helper-receipt") as typeof import("./helper-receipt"));
const asanaBoardMod = lazy(() => require("./asana-board") as typeof import("./asana-board"));
const obsidianBoardMod = lazy(() => require("./obsidian-board") as typeof import("./obsidian-board"));
const githubBoardMod = lazy(() => require("./github-board") as typeof import("./github-board"));
const workspaceSetupMod = lazy(() => require("./workspace-setup") as typeof import("./workspace-setup"));
const readonlyDocsMod = lazy(() => require("./readonly-docs") as typeof import("./readonly-docs"));
const jobsMod = lazy(() => require("./jobs") as typeof import("./jobs"));
const handoffsMod = lazy(() => require("./handoffs") as typeof import("./handoffs"));
const handoffContinueMod = lazy(() => require("./handoff-continue") as typeof import("./handoff-continue"));
const promptButtonsMod = lazy(() => require("./prompt-buttons") as typeof import("./prompt-buttons"));
const attachmentsMod = lazy(() => require("./attachments") as typeof import("./attachments"));
const runRecordMod = lazy(() => require("./run-record") as typeof import("./run-record"));
const checksMod = lazy(() => require("./checks") as typeof import("./checks"));
const workflowMod = lazy(() => require("./workflow") as typeof import("./workflow"));
const copyTextMod = lazy(() => require("./copy-text") as typeof import("./copy-text"));
const profilesMod = lazy(() => require("./profiles") as typeof import("./profiles"));
const memoryMod = lazy(() => require("./memory") as typeof import("./memory"));
const modelSyncMod = lazy(() => require("./model-sync") as typeof import("./model-sync"));
const reloadRequestMod = lazy(() => require("./reload-request") as typeof import("./reload-request"));
const startupMod = lazy(() => require("./startup") as typeof import("./startup"));
const headlessActivityMod = lazy(() => require("./headless-activity") as typeof import("./headless-activity"));
const operatorMod = lazy(() => require("./operator") as typeof import("./operator"));
const usageHistoryMod = lazy(() => require("./usage-history") as typeof import("./usage-history"));
const orchestratorMod = lazy(() => require("./orchestrator") as typeof import("./orchestrator"));

const boardMod = lazy(() => require("./board") as typeof import("./board"));
const cardTerminalMod = lazy(() => require("./cardTerminal") as typeof import("./cardTerminal"));
const gitMod = lazy(() => require("./git") as typeof import("./git"));
const accountsMod = lazy(() => require("./accounts") as typeof import("./accounts"));
const codexMod = lazy(() => require("./codex") as typeof import("./codex"));
const codexRelayMod = lazy(() => require("./codexRelay") as typeof import("./codexRelay"));
const sessionsMod = lazy(() => require("./sessions") as typeof import("./sessions"));
const workspaceMod = lazy(() => require("./workspace") as typeof import("./workspace"));
const queueMod = lazy(() => require("./queue") as typeof import("./queue"));
const localTimeMod = lazy(() => require("./local-time") as typeof import("./local-time"));
const modelsMod = lazy(() => require("./models") as typeof import("./models"));
const actionPicksMod = lazy(() => require("./action-picks") as typeof import("./action-picks"));
const acpMod = lazy(() => require("./acp") as typeof import("./acp"));
const errorLogMod = lazy(() => require("./error-log") as typeof import("./error-log"));
const httpMod = lazy(() => require("http") as typeof import("http"));
const cryptoMod = lazy(() => require("crypto") as typeof import("crypto"));
const cpMod = lazy(() => require("child_process") as typeof import("child_process"));
const utilMod = lazy(() => require("util") as typeof import("util"));
const providerPanelMod = lazy(() => require("./providerPanel") as typeof import("./providerPanel"));
const providerUsageMod = lazy(() => require("./providerUsage") as typeof import("./providerUsage"));
const programMod = lazy(() => require("./program") as typeof import("./program"));
const limitsMod = lazy(() => require("./limits") as typeof import("./limits"));

const PROFILE_FILE = "capability-profiles.json";
const COUNCIL_FILE = "councils.json";
const SPEECH_MIGRATED_KEY = "speechSettingsMigrated";
const PLACED_STAMP_FILE = path.join(os.homedir(), ".entomatical", ".placed-stamp.json");
// The board's own quota rules (media/usage.js, shipped in the package), so the Switch account list reads a reset or old reading the same way.
const usageLineMod = lazy(() => require(path.join(__dirname, "..", "media", "usage.js")) as { usageLine: (usage: unknown, now?: number, plan?: string) => string });
const usageLine = (usage: unknown, now?: number, plan?: string) => usageLineMod().usageLine(usage, now, plan);
/** The board page's own stylesheets and scripts, in load order, relative to media/ (media/board/manifest.js; the test pages read it too).
 *  Read when a board webview is built, so a module that only loads this file does not need it. */
const boardFiles = lazy(() => require(path.join(__dirname, "..", "media", "board", "manifest.js")) as { styles: string[]; scripts: string[] });

async function showTakeoverRequest(board: Board, task: Task, by: Task) {
  if (!task.takeoverAsk || task.takeoverAsk.by !== by.id) return;
  const id = task.id, shown = { ...task.takeoverAsk };
  const pick = await vscode.window.showWarningMessage(`Entomatical: "${by.title}" (${shown.by}) asks to take over "${task.title}" (${id}): ${shown.reason}`, "Approve", "Deny", "Open");
  try {
    if (pick === "Approve") void vscode.window.showInformationMessage(`Entomatical: ${board.approveTakeover(id, shown)}`);
    else if (pick === "Deny") board.denyTakeover(id, shown);
    else if (pick === "Open") await handle(board, { type: "open", id });
  } catch (e) { void vscode.window.showErrorMessage(`Entomatical: ${e instanceof Error ? e.message : e}`); }
}

/** Why the last codexPanelStarter call returned nothing; Board.codexPanelMissReason reads it for the error log (F144). */
let codexPanelMiss: string | undefined;
/** localBridge: true when Entomatical's own bridge owns the start command, which then only works through the relay (F37). */
export function codexPanelStarter(hook: string, localBridge: () => boolean = () => false): Board["startCodexPanel"] {
  return async (task, prompt, launchToken, env, policy, messaging) => {
    codexPanelMiss = undefined;
    const miss = (why: string) => { codexPanelMiss = why; return undefined; };
    const codexExtension = vscode.extensions.getExtension("openai.chatgpt");
    if (!codexExtension) return miss("the Codex extension (openai.chatgpt) is not installed");
    await codexExtension.activate();
    // relay not connected yet, or off so our bridge cannot reach Codex
    if (relayIsOn() ? !(await codexRelayMod().relay.connect(10_000)) : localBridge()) {
      return miss(relayIsOn() ? "Entomatical could not connect to the Codex relay in 10 s" : "chatgpt.cliExecutable does not name Entomatical's Codex relay");
    }
    // The loaded sidecar must enforce the sandbox and retain the launch token after turn/start acknowledgement.
    const start = "entomatical.codexPanelStartWithTokenStopV1";
    if (!(await vscode.commands.getCommands(true)).includes(start)) return miss(`Entomatical's Codex panel bridge is not loaded (no ${start} command)`);
    const gitSha = await gitMod().git(task.worktree!, ["rev-parse", "HEAD"]);
    return vscode.commands.executeCommand(start, {
      taskId: task.id, launchToken, cwd: codexMod().toCodexPath(task.worktree!), prompt, gitSha, model: task.model, effort: task.effort,
      title: task.title, named: task.named, reveal: task.launchIn === "panel", ...policy,
      env: { ...env, ENTOMATICAL_EVENTS: codexMod().toCodexPath(env.ENTOMATICAL_EVENTS), ENTOMATICAL_REPO: codexMod().toCodexPath(env.ENTOMATICAL_REPO) },
      hooks: codexMod().hookConfig(hook), ...(messaging ? { messaging } : {}),
    });
  };
}

const report = (p: Promise<unknown>) => p.catch((e) => vscode.window.showErrorMessage(`Entomatical: ${e instanceof Error ? e.message : String(e)}`));

// ---- Provider panels (F131, providerPanel.ts): the extension a Grok or Antigravity card's conversation opens in. ----

/** The Claude Code extension, whose panel Claude cards open in by default. */
const CLAUDE_EXTENSION = "anthropic.claude-code";
let activeBoardView: BoardView | undefined;
// The tab API prefixes a webview's type ("mainThreadWebview-<type>"), hence endsWith.
const matchingWebviewTabs = (viewType: string) => (vscode.window.tabGroups?.all ?? []).flatMap((group) =>
  group.tabs.filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith(viewType)).map((tab) => ({ group, tab })));

/** What the panel adapters need from VS Code. The POST goes to the Antigravity extension's own server on this machine, nowhere else. */
const panelHost: PanelHost = {
  installed: (id) => { try { return !!vscode.extensions.getExtension(id); } catch { return false; } }, // a host without the extensions API has none
  activate: async (id) => { const e = vscode.extensions.getExtension(id); return e ? (e.isActive ? e.exports : await e.activate()) : undefined; },
  exportsIfActive: (id) => { try { const e = vscode.extensions.getExtension(id); return e?.isActive ? e.exports : undefined; } catch { return undefined; } },
  command: (id, ...args) => Promise.resolve(vscode.commands.executeCommand(id, ...args)),
  fileUri: (file) => vscode.Uri.file(file).toString(),
  windowFolder: () => { const f = vscode.workspace.workspaceFolders?.[0]; return f?.uri.scheme === "file" ? f.uri.fsPath : undefined; },
  webviewTab: (viewType) => matchingWebviewTabs(viewType).length > 0,
  webviewTabActive: (viewType) => matchingWebviewTabs(viewType).some(({ group, tab }) => group.isActive && tab.isActive),
  closeWebviewTab: async (viewType) => {
    const tabs = matchingWebviewTabs(viewType).map(({ tab }) => tab);
    if (tabs.length) await vscode.window.tabGroups?.close(tabs, true);
  },
  boardSidebarVisible: () => activeBoardView?.sidebarVisible() ?? false,
  post: (url, headers, body) => new Promise((resolve, reject) => {
    const MAX_PANEL_BYTES = 16 << 20;
    let settled = false;
    const finish = (err?: Error, res?: { status: number; text: string }) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(res!);
    };
    const request = httpMod().request(url, { method: "POST", agent: false, timeout: 5000, headers: { ...headers, "Content-Length": Buffer.byteLength(body) } }, (res) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on("data", (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
        bytes += buf.length;
        if (bytes > MAX_PANEL_BYTES) {
          res.destroy();
          request.destroy();
          finish(new Error("Antigravity's server response exceeded 16 MiB."));
          return;
        }
        chunks.push(buf);
      });
      res.on("end", () => finish(undefined, { status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      res.on("aborted", () => finish(new Error("Antigravity's server closed the response stream.")));
      res.on("error", (err) => finish(err instanceof Error ? err : new Error(String(err))));
    });
    request.on("timeout", () => request.destroy(new Error("Antigravity's server did not answer in 5 s.")));
    request.on("error", (err) => finish(err instanceof Error ? err : new Error(String(err))));
    request.end(body);
  }),
};

type Panels = { key: string; antigravity?: ProviderPanel; grok?: ProviderPanel };
let panels: Panels | undefined;
let panelsDirty = true;
function invalidateProviderPanels() { panelsDirty = true; }
/** The installed Grok extension's id as VS Code spells it, when it is installed here. */
const installedGrok = () => vscode.extensions.all?.find((e) => e.id.toLowerCase() === providerPanelMod().GROK_EXTENSION)?.id;
/**
 * The panels this window has: Antigravity's when its extension is installed; Grok's when the Grok extension is installed, not on
 * Windows, and grok.cliPath names the Grok relay (turnOnGrokRelay). Cached until config or installed extensions change.
 */
function providerPanels(): Panels {
  if (!panelsDirty && panels) return panels;
  try {
    const antigravity = !!vscode.extensions.getExtension(providerPanelMod().ANTIGRAVITY_EXTENSION);
    const grok = !WIN && grokRelayIsOn() ? installedGrok() : undefined;
    const key = `${grok ?? ""}|${antigravity}|${vscode.extensions.all?.length ?? 0}`;
    panelsDirty = false;
    if (panels?.key === key) return panels;
    return panels = { key, antigravity: antigravity ? providerPanelMod().antigravityPanel(panelHost) : undefined, grok: grok ? providerPanelMod().grokPanel(panelHost, grok) : undefined };
  } catch { panelsDirty = false; return { key: "" }; } // a host without the extensions API (a test's stand-in): no panels
}
/** Whether Start opens a provider's ordinary cards in its panel: whenever this window has it. */
function providerPanelStarts(provider: "grok" | "antigravity"): boolean {
  return !!providerPanels()[provider];
}

let readOnlyDocsRegistered = false;
let readOnlyDocsContext: vscode.ExtensionContext | undefined;
function ensureReadOnlyDocs() {
  if (readOnlyDocsRegistered) return;
  readOnlyDocsRegistered = true;
  const sub = readonlyDocsMod().registerReadOnlyDocs?.();
  if (sub && readOnlyDocsContext) readOnlyDocsContext.subscriptions.push(sub);
}

const SPEECH_LAZY_COMMANDS = [
  "entomatical.parakeetTools",
  "entomatical.parakeetSettings",
  "entomatical.parakeetDetails",
  "entomatical.parakeetHelp",
  "entomatical.parakeetFiles",
  "entomatical.configureLocalSpeech",
  "entomatical.chooseWhisperModel",
  "entomatical.speechSettings",
  "entomatical.openSettings",
  "entomatical.setSpeechApiKey",
  "entomatical.clearSpeechApiKey",
] as const;

function registerLazySpeechCommands(context: vscode.ExtensionContext) {
  if (!vscode.commands?.registerCommand) {
    speechSettingsMod().registerSpeechSettings?.(context);
    return;
  }
  let loaded = false;
  const proxies: vscode.Disposable[] = [];
  const loadReal = () => {
    if (loaded) return;
    loaded = true;
    for (const p of proxies.splice(0)) p.dispose();
    speechSettingsMod().registerSpeechSettings?.(context);
  };
  for (const id of SPEECH_LAZY_COMMANDS) {
    const sub = vscode.commands.registerCommand(id, async (...args: unknown[]) => {
      if (id === "entomatical.openSettings") {
        return vscode.commands.executeCommand("workbench.action.openSettings", `@ext:${context.extension?.id ?? "entomatical"}`);
      }
      if (id === "entomatical.speechSettings") {
        return vscode.commands.executeCommand("workbench.action.openSettings", `@ext:${context.extension?.id ?? "entomatical"} speech`);
      }
      if (id === "entomatical.parakeetSettings") {
        return vscode.commands.executeCommand("workbench.action.openSettings", `@ext:${context.extension?.id ?? "entomatical"} parakeet`);
      }
      loadReal();
      return vscode.commands.executeCommand(id, ...args);
    });
    proxies.push(sub);
    context.subscriptions.push(sub);
  }
}

let asanaRegistered = false;
let obsidianRegistered = false;
let activateAsanaStore: () => void = () => undefined;
let activateObsidianStore: () => void = () => undefined;
let githubBoard: import("./github-board").GithubBoard | undefined;
let githubRefreshAt = 0;
const GITHUB_REFRESH_MS = 5 * 60_000;
let activeContextSource: () => string = () =>
  vscode.workspace.getConfiguration("entomatical", vscode.workspace.workspaceFolders?.[0]?.uri).get<string>("contextSource", "asana");
const githubContextActive = () => (activeContextSource() ?? "asana") === "github";

function ensureGithubBoard(onChange?: () => void): import("./github-board").GithubBoard | undefined {
  if (!githubBoard) {
    const mod = githubBoardMod();
    if (typeof mod?.GithubBoard === "function") {
      githubBoard = new mod.GithubBoard({ onChange });
    }
  }
  return githubBoard;
}

async function refreshGithub(repo: string | undefined): Promise<void> {
  if (!repo) return;
  const gb = ensureGithubBoard();
  if (!gb) return;
  githubRefreshAt = Date.now();
  await gb.refresh(repo);
}

function refreshGithubIfStale(repo: string | undefined): void {
  if (!repo || !githubContextActive()) return;
  if (!githubRefreshAt || Date.now() - githubRefreshAt >= GITHUB_REFRESH_MS) {
    void refreshGithub(repo);
  }
}

function registerGithub(context: vscode.ExtensionContext, board: Board | undefined, onChange: () => void, isVisible: () => boolean) {
  githubRefreshAt = 0;
  if (board) ensureGithubBoard(onChange);
  let timer: ReturnType<typeof setInterval> | undefined;
  if (board) {
    timer = setInterval(() => { if (isVisible() && githubContextActive()) void refreshGithub(board.repo); }, GITHUB_REFRESH_MS);
    timer.unref?.();
  }
  context.subscriptions.push(
    { dispose: () => { if (timer !== undefined) clearInterval(timer); githubBoard?.reset(); githubBoard = undefined; githubRefreshAt = 0; } },
    ...(vscode.workspace.onDidChangeConfiguration ? [vscode.workspace.onDidChangeConfiguration((e) => {
      if (!board) return;
      if (e.affectsConfiguration("entomatical.contextSource")) {
        if (githubContextActive()) void refreshGithub(board.repo);
        else onChange();
      }
    })] : []),
    vscode.commands.registerCommand("entomatical.githubRefresh", () =>
      board ? report(refreshGithub(board.repo)) : void vscode.window.showWarningMessage("Entomatical: open a folder with a git repository first.")),
    vscode.commands.registerCommand("entomatical.githubCreatePr", (data?: { taskId?: string }) =>
      report(runGithubCreatePrCommand(board, data?.taskId))),
  );
  if (board && isVisible() && githubContextActive()) void refreshGithub(board.repo);
}

function ensureAsanaRegistered(context: vscode.ExtensionContext, board: Board | undefined, onChange: () => void, isVisible: () => boolean) {
  if (asanaRegistered) return;
  asanaRegistered = true;
  asanaBoardMod().registerAsana?.(context, board, onChange, isVisible);
}

function ensureObsidianRegistered(context: vscode.ExtensionContext, board: Board | undefined, onChange: () => void, isVisible: () => boolean) {
  if (obsidianRegistered) return;
  obsidianRegistered = true;
  obsidianBoardMod().registerObsidian?.(context, board, onChange, isVisible);
}

function registerLazyContextStores(context: vscode.ExtensionContext, board: Board | undefined, onChange: () => void, isVisible: () => boolean) {
  const settings = vscode.workspace.getConfiguration("entomatical", vscode.workspace.workspaceFolders?.[0]?.uri);
  const src = settings.get<string>("contextSource", "asana") ?? "asana";
  const hasAsanaProject = !!(settings.get<string>("asana.project", "") ?? "").trim();
  const hasObsidianFolder = !!(settings.get<string>("obsidian.folder", "") ?? "").trim();
  const hasAsanaCard = !!board?.tasks.some((t) => !!t.asana?.gid);
  const hasObsidianCard = !!board?.tasks.some((t) => !!t.obsidian);

  let baseBeforeStart = board?.beforeStart;
  let asanaHook: Board["beforeStart"] | undefined;
  let obsidianHook: Board["beforeStart"] | undefined;
  const captureBeforeStart = (register: () => void): Board["beforeStart"] | undefined => {
    if (!board) { register(); return undefined; }
    const saved = board.beforeStart;
    const noop: Board["beforeStart"] = async () => {};
    board.beforeStart = noop;
    try {
      register();
      return board.beforeStart !== noop ? board.beforeStart : undefined;
    } finally {
      board.beforeStart = saved;
    }
  };
  const asanaProxies: vscode.Disposable[] = [];
  const obsidianProxies: vscode.Disposable[] = [];
  const activateAsana = () => {
    for (const p of asanaProxies.splice(0)) p.dispose();
    if (!asanaRegistered) {
      const hook = captureBeforeStart(() => ensureAsanaRegistered(context, board, onChange, isVisible));
      if (hook) asanaHook = hook;
    }
  };
  const activateObsidian = () => {
    for (const p of obsidianProxies.splice(0)) p.dispose();
    if (!obsidianRegistered) {
      const hook = captureBeforeStart(() => ensureObsidianRegistered(context, board, onChange, isVisible));
      if (hook) obsidianHook = hook;
    }
  };
  activateAsanaStore = activateAsana;
  activateObsidianStore = activateObsidian;

  if (board && ((src !== "obsidian" && src !== "github" && src !== "none" && hasAsanaProject) || hasAsanaCard)) {
    activateAsana();
  } else {
    for (const id of ["entomatical.asanaToken", "entomatical.asanaProject", "entomatical.asanaRefresh"]) {
      const sub = vscode.commands.registerCommand(id, async (...args: unknown[]) => {
        activateAsana();
        return vscode.commands.executeCommand(id, ...args);
      });
      asanaProxies.push(sub);
      context.subscriptions.push(sub);
    }
  }

  if (board && ((src === "obsidian" && hasObsidianFolder) || hasObsidianCard)) {
    activateObsidian();
  } else {
    for (const id of ["entomatical.contextSource", "entomatical.obsidianFolder", "entomatical.obsidianRefresh"]) {
      const sub = vscode.commands.registerCommand(id, async (...args: unknown[]) => {
        activateObsidian();
        return vscode.commands.executeCommand(id, ...args);
      });
      obsidianProxies.push(sub);
      context.subscriptions.push(sub);
    }
  }

  if (board) {
    board.beforeStart = async (task) => {
      if (task.asana?.gid && !asanaRegistered) activateAsana();
      if (task.obsidian && !obsidianRegistered) activateObsidian();
      await baseBeforeStart?.(task);
      await asanaHook?.(task);
      await obsidianHook?.(task);
    };
  }
  if (board && (!asanaRegistered || !obsidianRegistered) && vscode.workspace.onDidChangeConfiguration) {
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
      if (!asanaRegistered && (e.affectsConfiguration("entomatical.asana") || e.affectsConfiguration("entomatical.contextSource"))) {
        const s = vscode.workspace.getConfiguration("entomatical", vscode.workspace.workspaceFolders?.[0]?.uri);
        if ((s.get<string>("asana.project", "") ?? "").trim()) activateAsana();
      }
      if (!obsidianRegistered && (e.affectsConfiguration("entomatical.obsidian") || e.affectsConfiguration("entomatical.contextSource"))) {
        const s = vscode.workspace.getConfiguration("entomatical", vscode.workspace.workspaceFolders?.[0]?.uri);
        if (s.get<string>("contextSource", "asana") === "obsidian") activateObsidian();
      }
    }));
  }
}

interface PlacedStamp { version: string; extPath: string; mtime: number; boardPlaced?: boolean }
async function currentPlacementStamp(extensionPath: string, version: string, boardPlaced?: boolean): Promise<PlacedStamp> {
  let mtime = 0;
  try { mtime = (await fs.promises.stat(path.join(extensionPath, "package.json"))).mtimeMs; } catch { /* ignore */ }
  return { version, extPath: extensionPath, mtime, ...(boardPlaced !== undefined ? { boardPlaced } : {}) };
}
async function readMatchingStamp(stamp: PlacedStamp, requiredTargets: string[], requireBoard = false): Promise<{ matched: boolean; boardPlaced?: boolean }> {
  try {
    const raw = JSON.parse(await fs.promises.readFile(PLACED_STAMP_FILE, "utf8")) as Partial<PlacedStamp>;
    if (raw.version !== stamp.version || raw.extPath !== stamp.extPath || raw.mtime !== stamp.mtime) return { matched: false };
    if (requireBoard && raw.boardPlaced !== true) return { matched: false, boardPlaced: raw.boardPlaced };
    await Promise.all(requiredTargets.map((f) => fs.promises.access(f)));
    return { matched: true, boardPlaced: raw.boardPlaced };
  } catch { return { matched: false }; }
}
async function writePlacementStamp(stamp: PlacedStamp): Promise<void> {
  try {
    await fs.promises.mkdir(path.dirname(PLACED_STAMP_FILE), { recursive: true });
    await fs.promises.writeFile(PLACED_STAMP_FILE, JSON.stringify(stamp));
  } catch { /* best effort */ }
}

export async function activate(context: vscode.ExtensionContext) {
  readOnlyDocsContext = context;
  readOnlyDocsRegistered = false;
  asanaRegistered = false;
  obsidianRegistered = false;
  activateAsanaStore = () => undefined;
  activateObsidianStore = () => undefined;
  githubBoard = undefined;
  githubRefreshAt = 0;
  panelsDirty = true;
  personalProfiles = context.globalStorageUri ? path.join(context.globalStorageUri.fsPath, PROFILE_FILE) : ""; // test hosts may omit it
  speechSecrets = context.secrets;
  extensionRoot = context.extensionPath;
  // Memoize one-time speech settings migration in globalState so startup skips loading speech-settings after first run.
  if (!context.globalState?.get<boolean>(SPEECH_MIGRATED_KEY)) {
    try {
      await speechSettingsMod().migrateSpeechSettings?.();
      await context.globalState?.update(SPEECH_MIGRATED_KEY, true);
    } catch (e) {
      void vscode.window.showWarningMessage(`Entomatical: old speech settings were not carried forward: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  registerLazySpeechCommands(context);
  // Before anything writes ~/.entomatical (the usage-check owner file) or opens the board: a folder still under the old name means the cutover has not run.
  const unmoved = workspaceMod().unmovedDataFolder([os.homedir(), ...(vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === "file").slice(0, 1).map((f) => f.uri.fsPath)]);
  if (unmoved) return void vscode.window.showErrorMessage(`Entomatical: ${unmoved} still has its old name, so the board does not start (it would be empty). Rename the old data folder to .entomatical, then reload the window.`);
  if (WIN) recorder = path.join(context.extensionPath, "wrapper", "entomatical-rec.exe");
  dictationContextActive = true;
  context.subscriptions.push(vscode.commands.registerCommand("entomatical.cancelDictation", () => endDictation()));
  context.subscriptions.push(vscode.commands.registerCommand("entomatical.dictateTerminal", () => report(dictateTerminal())), { dispose: () => { endDictation(); dictationContextActive = false; } });
  try { await enableTerminalDictationShortcut(context.globalState); }
  catch (e) { void vscode.window.showWarningMessage(`Entomatical: F8 speech shortcut could not be enabled: ${e instanceof Error ? e.message : String(e)}`); }
  const placeFiles = placesFiles(context.extensionMode);
  ownRelay = path.join(context.extensionPath, "wrapper", WIN ? "entomatical-codex.exe" : "entomatical-codex.js");
  ownGrokRelay = path.join(context.extensionPath, "wrapper", "entomatical-grok.js");
  // Codex tasks, sign-in and usage reads run entomatical.codexPath, else the binary chatgpt.cliExecutable names (so both extensions
  // share one CLI), else the installed `codex` on PATH (codexChoice in codex.ts). Never the Codex extension's bundled copy, which updates rarely.
  const codexPath = vscode.workspace.getConfiguration("entomatical").get<string>("codexPath", "").trim();
  const cliExecutable = vscode.workspace.getConfiguration("chatgpt").get<string | null>("cliExecutable")?.trim();
  // Entomatical's own Codex runs (terminals, usage, background turns) never go through the relay: they run the codex it starts.
  const configured = isRelay(cliExecutable) ? relayInner() : cliExecutable;
  const codex = codexMod().codexChoice(codexPath, configured, !!vscode.workspace.getConfiguration("chatgpt").get<boolean>("runCodexInWindowsSubsystemForLinux"));
  // Run startup probes in parallel without blocking the extension host thread.
  const [wslFound, repo] = await Promise.all([
    codex.via === "wsl" ? Promise.resolve(codexMod().findCodexWsl()) : Promise.resolve(undefined),
    repoRootAsync(),
    probeNodeOnPath(),
  ]);
  if (codex.via === "wsl") {
    if (wslFound) codexMod().useCodexWsl(wslFound.distro, wslFound.home);
    else waitForCodexWsl(context); // never Windows Codex instead (8 November 2026): that cannot see WSL's sessions
  } else if (codex.file) codexMod().setCodexBinary(codex.file);
  // An unset or missing cliExecutable: the Codex extension runs its own copy (entomatical.codexPath does not change what it runs). The relay runs ours.
  if (codex.via !== "wsl" || codexMod().codexWsl()) void noteCodexVersion(codex.via, !isRelay(cliExecutable) && !(configured && fs.existsSync(configured))).catch((e) => console.error("Entomatical: Codex version", e instanceof Error ? e.message : e));
  if (vscode.workspace.onDidChangeConfiguration) context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (!["entomatical.codexPath", "chatgpt.cliExecutable", "chatgpt.runCodexInWindowsSubsystemForLinux"].some((k) => e.affectsConfiguration(k))) return;
    if (settingRelay && relayIsOn()) { clearSettingRelay(); return; } // turnOnRelay has its own message
    // The Codex binary is chosen once, above.
    void Promise.resolve(vscode.window.showInformationMessage("Entomatical: the Codex setting changes which Codex runs once the window reloads.", "Reload Window"))
      .then((pick) => { if (pick) void vscode.commands.executeCommand("workbench.action.reloadWindow"); });
  }));
  // F84: `board.js reload-windows` reloads every installed window; dev hosts (no placeFiles) ignore it, so a check is not cut off.
  // Stagger multi-window reloads (0-1.5 s) so every window's Antigravity hub and board startup do not contend simultaneously.
  if (placeFiles) context.subscriptions.push(reloadRequestMod().watchReloadRequests(Date.now(), () => void vscode.commands.executeCommand("workbench.action.reloadWindow"), undefined, undefined, 1500));
  // Claude's stream names the 5-hour limit only now and then, so one window with a board on the machine asks every account's CLI every
  // 15 minutes (no tokens used). A window that stops claiming the owner file is replaced once its claim is 90 s old.
  if (repo) context.subscriptions.push(sessionsMod().whileMachineOwner(15 * 60_000, () => report(accountsMod().rescan(true, true))));
  workspaceSetupMod().initWorkspaceSetup?.(context.globalState);
  context.subscriptions.push(vscode.commands.registerCommand("entomatical.setUpWorkspace", (opts?: import("./workspace-setup").SetUpOptions) =>
    report(workspaceSetupMod().setUpWorkspace(opts))));
  if (!repo) workspaceSetupMod().offerSetup(setupMissing, context.globalState); // F126: one click instead of setting it up by hand and reloading

  // Initialize state, wrappers, accounts, and cached models BEFORE starting the board or registering BoardView,
  // so held-card recovery and early board renders never see uninitialized devWrapper/actionPicks/accounts/models.
  state = context.globalState;
  workspaceMemo = context.workspaceState;
  const loadedPicks = typeof actionPicksMod().loadActionPicks === "function"
    ? actionPicksMod().loadActionPicks(state)
    : actionPicksMod().readPicks?.(state.get(actionPicksMod().PICKS_KEY));
  actionPicks = loadedPicks && typeof loadedPicks === "object" ? loadedPicks : {};
  devWrapper = placeFiles ? undefined : path.join(context.extensionPath, "wrapper", WIN ? "entomatical-claude.exe" : "entomatical-claude.js");
  context.subscriptions.push(vscode.commands.registerCommand("entomatical.usePanel", () => report(panelCommand())));
  context.subscriptions.push(vscode.commands.registerCommand("entomatical.restorePanelSettings", () => report(restorePanelSettings())));
  warnNoNode(!!repo);

  accountsMod().initAccounts(context.globalState);
  modelSyncMod().restoreClaudeModels(context.globalState);
  context.subscriptions.push({ dispose: () => accountsMod().disposeAccounts?.() });

  const board = repo ? new (boardMod().Board)(repo, path.join(context.extensionPath, "hook", "hook.js"), placeFiles ? undefined : path.join(repo, ".entomatical", "hook-dev"), false) : undefined; // dev hosts keep their hooks in the scratch repo
  if (board) context.subscriptions.push(headlessActivity = new (headlessActivityMod().HeadlessActivity)(board));
  // Strict-route probe (strict-claude.ts): development hosts only, read at activation (reload the window after changing it).
  if (board) board.strictProbe = context.extensionMode === vscode.ExtensionMode.Development && vscode.workspace.getConfiguration("entomatical").get<boolean>("dev.strictProbe", false) === true;
  if (board) context.subscriptions.push(board, { dispose: () => disposeBoardLifecycle(board) });
  if (board) windowBoards.add(board);

  // Place machine-wide files asynchronously and skip binary/doc reads when .placed-stamp.json matches.
  if (placeFiles) {
    const extVersion = String(context.extension?.packageJSON?.version ?? "");
    const requiredTargets = [
      ...wrapperFiles().map(([, target]) => target),
      ...(board ? [codexMod().CODEX_HOOK, path.join(os.homedir(), ".entomatical", "board.js"), board.briefPath, board.watcherPath, board.handoffGuidePath] : []),
    ];
    void (async () => {
      const stamp = await currentPlacementStamp(context.extensionPath, extVersion);
      const existing = await readMatchingStamp(stamp, requiredTargets, !!board);
      if (!existing.matched) {
        const placedOk = placeWrapper(context.extensionPath);
        if (board) {
          codexMod().placeCodexHook(path.join(context.extensionPath, "hook", "hook.js"));
          codexMod().placeCodexHook(path.join(context.extensionPath, "tools", "board.js"), path.join(os.homedir(), ".entomatical", "board.js"));
          planMod().placeOrchestratorBrief(path.join(context.extensionPath, "docs"), board.briefPath);
          codexMod().placeCodexHook(path.join(context.extensionPath, "docs", "orchestrator", "WATCHER.md"), board.watcherPath);
          codexMod().placeCodexHook(path.join(context.extensionPath, "docs", "agents", "HANDOFF-FORMAT.md"), board.handoffGuidePath);
        }
        if (placedOk) await writePlacementStamp({ ...stamp, boardPlaced: !!board || existing.boardPlaced === true });
      }
      if (LINUX) {
        warnMemoryWithoutWrapper();
        await refreshRelayMemory();
      }
      await turnOnRelay();
      if (!WIN) await turnOnGrokRelay();
      const wrapper = vscode.workspace.getConfiguration("claudeCode").get<string>("claudeProcessWrapper")?.trim();
      if (wrapper && isRetiredWrapper(wrapper) && nodeOnPath()) await setPanel();
    })().catch((e) => console.error("Entomatical: file placement", e instanceof Error ? e.message : e));
    if (LINUX && vscode.workspace.onDidChangeConfiguration) {
      context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("entomatical.memory")) report(refreshRelayMemory());
      }));
    }
  } else {
    const wrapper = vscode.workspace.getConfiguration("claudeCode").get<string>("claudeProcessWrapper")?.trim();
    if (wrapper && isRetiredWrapper(wrapper) && nodeOnPath()) report(setPanel());
  }

  if (board) {
    const baseAccounts = board.accountList;
    Object.assign(board, { accountList: () => {
      const list = [...baseAccounts(), ...accountsMod().externalProviderAccounts()];
      return typeof sessionsMod().orderAccounts === "function" ? sessionsMod().orderAccounts(list) : list;
    } });
    // A card that hit a limit in a Claude panel of this window carries on there by itself (Board.continueAfterLimit, 4 December 2026).
    board.continueInWindow = (task, account) => continueInWindow(board, task, account);
    // D6: a refusal with no known reset asks that account's usage once (Claude, Codex, and Antigravity queries use no tokens; throttled in limits.ts).
    board.queryUsageForLimit = (provider, configDir) => {
      if (provider === "codex") void accountsMod().refreshAccountUsage(codexMod().CODEX_DIR);
      else if (provider === "claude") void accountsMod().refreshAccountUsage(configDir);
      else if (provider === "antigravity") void accountsMod().refreshAccountUsage(providerUsageMod().AGY_DIR);
    };
    board.antigravityLoginId = accountsMod().antigravityLoginId;
    board.ideConfigDir = () => accountsMod().activeConfigDir() || sessionsMod().DEFAULT_DIR;
    board.panelHistoryDir = panelHistoryDir;
    if (!placeFiles) board.boardCli = path.join(context.extensionPath, "tools", "board.js"); // a dev host never replaces the placed copy (F87)
    // Codex's editor needs the Codex extension; without it, Codex tasks stay in a terminal.
    board.codexEditor = () => !!vscode.extensions.getExtension("openai.chatgpt");
    // F131: an ordinary Antigravity card opens in the Antigravity extension's panel while that extension is installed, and a Grok card
    // in the Grok extension's panel while grok.cliPath names the Grok relay; without one, each keeps its card terminal.
    board.providerPanel = (provider) => providerPanels()[provider];
    board.providerPanelStart = providerPanelStarts;
    context.subscriptions.push(
      ...(vscode.workspace.onDidChangeConfiguration ? [vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("grok.cliPath")) { invalidateProviderPanels(); board.refresh(); } })] : []),
      // ?.: a test's stand-in for vscode.extensions has getExtension only.
      vscode.extensions.onDidChange?.(() => { invalidateProviderPanels(); board.refresh(); }) ?? { dispose() { /* nothing to listen to */ } });
    board.panelHook = placeFiles ? codexMod().CODEX_HOOK : board.hookScript;
    let localBridge = false;
    board.startCodexPanel = codexPanelStarter(board.panelHook, () => localBridge);
    board.codexRelay = relayIsOn;
    board.codexPanelMissReason = () => codexPanelMiss;
    if (LINUX) board.memoryLimit = configuredMemoryLimit;
    // F37: gate codex-panel-bridge.cjs on openai.chatgpt being installed so non-Codex windows skip loading it.
    if (vscode.extensions.getExtension("openai.chatgpt")) {
      try { require(path.join(context.extensionPath, "tools", "codex-panel-bridge.cjs"))(vscode, codexRelayMod().relay, context.subscriptions); localBridge = true; }
      catch (e) { console.log(`Entomatical: the Codex panel bridge was not loaded: ${e instanceof Error ? e.message : e}`); }
    }
    board.panelControlsAvailable = () => localBridge && relayIsOn();
    if (localBridge) board.controlCodexPanel = async request => {
      await vscode.extensions.getExtension("openai.chatgpt")?.activate();
      if (!await codexRelayMod().relay.connect(3000)) throw new Error("The Codex panel relay is disconnected. Open Codex in this window and retry.");
      await vscode.commands.executeCommand("entomatical.codexPanelControlV1", request);
    };
    board.stopCodexPanel = async (threadId) => { await vscode.commands.executeCommand("entomatical.codexPanelStop", threadId); };
    board.cancelCodexPanelStart = async (token) => { await vscode.commands.executeCommand("entomatical.codexPanelCancelStart", token); };
    context.subscriptions.push(
      vscode.commands.registerCommand("entomatical.codexPanelCanControl", (token: string, threadId: string, turnId?: string) => board.canControlCodexPanel(token, threadId, turnId)),
      vscode.commands.registerCommand("entomatical.codexPanelActivity", (e: Parameters<Board["codexPanelActivity"]>[0]) => board.codexPanelActivity(e)),
      vscode.commands.registerCommand("entomatical.codexPanelPrepared", (e: { taskId: string; launchToken: string; threadId: string; transcript?: string }) =>
        board.prepareCodexPanel(e.taskId, e.launchToken, e.threadId, e.transcript)),
      vscode.commands.registerCommand("entomatical.codexPanelCanStart", (e: { taskId: string; launchToken: string; threadId: string }) =>
        board.canStartCodexPanel(e.taskId, e.launchToken, e.threadId)),
      vscode.commands.registerCommand("entomatical.codexPanelEvent", (e: { taskId: string; threadId: string; method: string; status?: unknown }) =>
        board.codexPanelEvent(e)),
    );
    // The orchestrator (F69 to F76): its settings, the brief at a fixed path, the run's notifications, and what the inbox needs from here.
    board.orchestratorEnabled = () => vscode.workspace.getConfiguration("entomatical").get<boolean>("orchestrator.enabled", true);
    board.autoTrustFolder = () => vscode.workspace.getConfiguration("entomatical").get<boolean>("terminal.autoTrustFolder", true);
    board.deliverEveryTurns = () => count(vscode.workspace.getConfiguration("entomatical").get<number>("deliver.everyTurns", 3), 3);
    board.bypassGuardrail = () => vscode.workspace.getConfiguration("entomatical").get<boolean>("terminal.bypassGuardrail", true);
    board.repeatStopAfter = () => count(vscode.workspace.getConfiguration("entomatical").get<number>("cards.repeatStopAfter", 10), 10);
    // FR2: the vault helpers, from the user's own user settings only. A value a workspace or folder sets (a file in a repo) is not read:
    // it names a program Finish runs.
    board.vaultOf = () => readUserVaultsSetting();
    // F191: a repo's workspace settings may turn it on; it runs nothing but gh.
    board.pullRequestFirst = () => vscode.workspace.getConfiguration("entomatical", vscode.Uri.file(board.repo)).get<boolean>("finish.pullRequest", false) === true;
    board.capsOf = () => orchestratorMod().capsFrom(vscode.workspace.getConfiguration("entomatical").get("orchestrator.caps"));
    if (!placeFiles) {
      board.briefPath = path.join(board.dir, "hook-dev", "BRIEF.md");
      planMod().placeOrchestratorBrief(path.join(context.extensionPath, "docs"), board.briefPath);
      board.watcherPath = path.join(context.extensionPath, "docs", "orchestrator", "WATCHER.md");
      board.handoffGuidePath = path.join(context.extensionPath, "docs", "agents", "HANDOFF-FORMAT.md");
    }
    board.maxRunning = maxRunning;
    board.ruleWriter = (prompt, account) => prepareRule(board, prompt, account ?? "", true);
    board.reviewIsLive = id => reviews.has(id);
    board.planIsLive = id => plans.has(id);
    const applyLimits = () => {
      const config = vscode.workspace.getConfiguration("entomatical");
      const slots = config.get<number>("workflow.localBudget", 3);
      const minutes = config.get<number>("orchestrator.claimAfterMinutes", 30);
      const graceMs = typeof minutes === "number" ? minutes * 60_000 : NaN;
      board.localBudget = Number.isSafeInteger(slots) && slots >= 0 ? slots : 3;
      board.claimGraceMs = Number.isFinite(graceMs) && graceMs >= 0 ? graceMs : 30 * 60_000;
    };
    applyLimits();
    if (vscode.workspace.onDidChangeConfiguration) {
      context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("entomatical.workflow.localBudget") || e.affectsConfiguration("entomatical.orchestrator.claimAfterMinutes") || e.affectsConfiguration("entomatical.maxRunning")) {
          applyLimits();
          board.refresh();
        }
      }));
    }
    // F95 item 5: the per-machine operator token the user's terminal signs with (~/.entomatical/operator-token, mode 600).
    try { operatorMod().ensureOperatorToken(board.operatorTokenFile); } catch (e) { console.error("Entomatical: operator token", e); }
    board.metaLordDeliverClosed = (task, prompt, beforeSend) => askCard(board, task, prompt, beforeSend);
    board.metaLordFinishRunner = async (task, onProgress, confirm) => {
      const branch = task.branch, reply = board.finalReply(task);
      const reportStep = (text: string) => {
        onProgress(text);
        const liveTask = board.get(task.id);
        if (liveTask && liveTask.status !== "done") board.update(liveTask, { selfFinish: { step: text } });
      };
      try {
        const notes = await board.complete(
          task,
          confirm,
          reportStep,
          async (t) => { await closeClaudeTab(board, t); },
          undefined,
          { pick: currentActionPicks().finish, stopsWork: false },
        );
        if (notes === false) throw new Error("Finish was cancelled.");
        const latest = board.get(task.id) ?? task;
        if (latest.asana) { activateAsanaStore(); await asanaBoardMod().commentOnFinish(latest, branch, reply); }
        if (latest.obsidian) { activateObsidianStore(); await obsidianBoardMod().appendOnFinish(latest, branch, reply); }
        return notes;
      } finally {
        const still = board.get(task.id);
        if (still?.selfFinish) board.update(still, { selfFinish: undefined });
      }
    };
    if (board.metaLordEvents?.event) context.subscriptions.push(board.metaLordEvents.event(async (ev) => {
      try {
        if (ev.kind === "e2eSuggested") {
          const pick = await vscode.window.showInformationMessage(
            `Entomatical Meta Lord: ${ev.count} cards have outstanding verification. The batch is ready for review.`,
            "Review verification gaps",
            "Clear verification gaps",
            "Dismiss",
          );
          if (pick === "Review verification gaps") await startMetaLordE2eCard(board, ev.entries);
          else if (pick === "Clear verification gaps") board.clearMetaLordDeferredTests(ev.entries);
        } else if (ev.kind === "finishFailedNeedsHuman") {
          const pick = await vscode.window.showErrorMessage(
            `Entomatical Meta Lord: Finish of "${ev.title}" needs you — ${ev.error}`,
            "Open card",
            SHOW_OUTPUT,
          );
          if (pick === "Open card") await report(handle(board, { type: "open", id: ev.taskId }));
          else if (pick === SHOW_OUTPUT) showErrorLog();
        }
      } catch (e) {
        void vscode.window.showErrorMessage(`Entomatical: ${e instanceof Error ? e.message : String(e)}`);
      }
    }));
    context.subscriptions.push(board.onRun(async ({ kind, master, task, text, by, review, failed }) => {
      // F95 item 3: a card asks to take another over; Approve moves it to the asker, Deny tells the asker no.
      if (kind === "takeoverAsked" && task && by) return showTakeoverRequest(board, task, by);
      // "Try fixing it" (4 December 2026): the card fixed what stopped the user's Finish and asked to finish; the owner runs his Finish again.
      if (kind === "finishRetry") {
        if (board.isOwner() && !disposedBoards.has(board)) scheduleBoardTimer(board, () => {
          const now = board.get(master.id); // once: a second Stop before this Finish starts finds it held or the grant gone
          if (!disposedBoards.has(board) && now?.finishFix?.asked && !board.completing.has(now.id)) void report(handle(board, { type: "finish", id: now.id, retry: true }));
        }, 0);
        return;
      }
      // An automatic finish that stopped with an error: Close, Show Output or Try fixing it, as for the user's Finish.
      if (kind === "needsYou" && failed) return finishFailed(board, master.id, text ?? "", "auto");
      // `finish self`: the owner finishes the whole run (including settled child cards) by itself; autoFinish notifies when it ends or waits.
      if (kind === "finishReady") {
        if (board.isOwner() && !disposedBoards.has(board)) scheduleBoardTimer(board, () => {
          if (disposedBoards.has(board)) return;
          void autoFinishMod().autoFinish(board, master, { closeTab: async (t) => { await closeClaudeTab(board, t); } })
            .catch((e) => console.error("Entomatical: self-finish", e instanceof Error ? e.message : e));
        }, 0);
        return;
      }
      // One notification per run event that matters (13.2 item 7); children's own toasts are off unless childNotifications is on.
      const message = kind === "started" ? `Run "${master.title}" started` : kind === "needsYou" ? `Run "${master.title}": ${task?.title ?? "a card"} needs you${text ? `: ${text}` : ""}`
        : kind === "finished" ? `Run "${master.title}" finished${text ? ` · ${text}` : ""}` : kind === "budget" ? `Run "${master.title}" paused: budget reached (${text ?? ""})`
        : `Run "${task?.title ?? master.title}": ${text ?? ""}`;
      const show = kind === "needsYou" || kind === "note" || kind === "budget" ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
      const pick = await Promise.resolve(show(`Entomatical: ${message}`, kind === "finished" ? "Open report" : "Open")).catch(() => undefined);
      if (pick === "Open report") await report(handle(board, { type: "report", id: master.id }));
      else if (pick === "Open") await report(handle(board, { type: "open", id: (task ?? master).id }));
    }));
    // F95: a takeover request still waiting from before this window opened gets its Approve and Deny again (the old notification is gone).
    try { board.announceTakeoverAsks(); } catch (e) { console.error("Entomatical: takeover requests", e instanceof Error ? e.message : e); }
    scheduleBoardTimer(board, () => {
      if (!disposedBoards.has(board)) void board.bootMetaLordOnStartup?.().catch((e) => console.error("Entomatical: Meta Lord startup", e));
    }, 2500);
    board.checks.onResult = (task, passed, error) => {
      if (passed) return void vscode.window.showInformationMessage(`Entomatical: "${task.title}" passed its acceptance checks.`);
      const fix = task.checks?.failure ? ["Fix it"] : [];
      void Promise.resolve(vscode.window.showWarningMessage(`Entomatical: "${task.title}": ${error}`, ...fix, "Retry checks")).then(async (choice) => {
        // The card as it is now: the toast can outlive a Finish, Merge, Discard or Delete, and the task object it was given.
        const now = board.get(task.id);
        try {
          if (choice === "Retry checks" && now) board.checks.retry(now);
          if (choice === "Fix it" && now) await sendOrPaste(board, now, board.fixPrompt(now));
        } catch (e) { void vscode.window.showErrorMessage(`Entomatical: ${e instanceof Error ? e.message : e}`); }
      });
    };
    // Any board change (a status, a check result, a card removed) may let a held card start.
    let heldTimer: NodeJS.Timeout | undefined;
    const scheduleStartHeld = () => {
      if (disposedBoards.has(board) || heldTimer) return;
      heldTimer = scheduleBoardTimer(board, () => {
        heldTimer = undefined;
        void startHeld(board).catch((e) => console.error("Entomatical: startHeld", e instanceof Error ? e.message : e));
      }, 0);
    };
    context.subscriptions.push(board.onChange(scheduleStartHeld), { dispose: () => { if (heldTimer) { clearTimeout(heldTimer); heldTimer = undefined; } } });
    // Focus finds a live session's window without listing every process on the click (3 December 2026).
    context.subscriptions.push(board.onChange(() => { if (!disposedBoards.has(board)) warmAncestry(board); }));
    context.subscriptions.push(
      board.onStatus(async ({ task, from, to, quiet, error }) => {
        if (task.pendingHandoff && to === "review") {
          const statusAtMs = Date.parse(task.statusAt ?? task.updatedAt ?? "");
          if (!Number.isFinite(statusAtMs) || statusAtMs >= task.pendingHandoff.requestedAt - 2000) {
            if (!quiet && !error && !task.interrupted) {
              void completePendingHandoffOnReview(board, task).catch((e) => {
                void vscode.window.showErrorMessage(`Entomatical: ${e instanceof Error ? e.message : e}`);
              });
              return;
            }
            // Interrupted or API error ended the Write handoff turn: clear pendingHandoff so the card does not stay stuck handing off.
            const cur = board.get(task.id);
            if (cur?.pendingHandoff) board.update(cur, { pendingHandoff: undefined });
          }
        }
        if (quiet) return; // the scan found the process gone (stopped, killed, VS Code closed) or the turn interrupted at the terminal: not "finished"
        if (task.openedBy && !vscode.workspace.getConfiguration("entomatical").get<boolean>("orchestrator.childNotifications", false)) return; // the run notifies instead (13.2 item 7)
        if (task.finishAsked && to === "needs-input") return; // the self-finish's own needsYou (or the checks' Fix it toast) says it; a second "needs your input" did too (5 November 2026)
        if (error === boardMod().LIMIT_NOTE) return; // the board's move to the next account sends its own notification (Board.limitFallback)
        const note = sessionsMod().transitionNote(from, to, task.adopted, error);
        if (!note || !vscode.workspace.getConfiguration("entomatical").get<boolean>("notifications", true)) return;
        const show = note === "input" || error ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
        const pick = await show(`Entomatical: "${task.title}" ${note === "input" ? "needs your input" : error?.startsWith("Fable limit") ? error.replace("Fable limit reached", "reached its Fable limit") : error ? `stopped on an API error (${error})` : task.asks ? "asked you something" : "finished"}`, "Open");
        if (pick === "Open") await report(handle(board, { type: "open", id: task.id }));
      }),
    );
  }
  context.subscriptions.push(vscode.commands.registerCommand("entomatical.uploadVault", () =>
    board ? report(uploadToVault(board)) : void vscode.window.showWarningMessage("Entomatical: open a folder with a git repository first.")));
  startErrorLog(context, board); // F103
  const boardView = new BoardView(context.extensionUri, board);
  activeBoardView = boardView;
  context.subscriptions.push(boardView);
  if (typeof localTimeMod().warmHostClock === "function") localTimeMod().warmHostClock(() => boardView.repost());
  if (board) board.sessionsInEditor = () => boardView.hasTab();
  if (board) {
    // F187: a card's board.js verbs (focus, rename, mark-done, finish, ...) run its Focus button and menu items as the user's click does.
    board.uiAction = (m) => runUiAction(board, boardView, m);
    board.uiMenu = () => {
      const source = obsidianRegistered ? obsidianBoardMod().contextSource() : activeContextSource();
      return { asana: asanaRegistered && !!asanaBoardMod().asanaSnapshot(), obsidian: obsidianRegistered && !!obsidianBoardMod().obsidianSnapshot() && source === "obsidian",
        github: !!githubBoard?.viewState?.()?.available || source === "github" };
    };
  }
  // Replace 3 eager FileSystemWatchers on non-existent files with at most 1 watcher when workflows/ exists (saves Linux inotify instances).
  if (board?.repo) {
    const workflowsDir = path.join(board.repo, "workflows");
    if (fs.existsSync(workflowsDir)) {
      boardView.markProfilesWatched();
      boardView.markCouncilsWatched();
      const onWorkflowJson = () => { boardView.invalidateProfiles(); boardView.invalidateCouncils(); boardView.bumpCatalog(); boardView.repost(); };
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(workflowsDir), `{${PROFILE_FILE},${COUNCIL_FILE}}`));
      context.subscriptions.push(w, w.onDidCreate(onWorkflowJson), w.onDidChange(onWorkflowJson), w.onDidDelete(onWorkflowJson));
    }
    if (personalProfiles && fs.existsSync(personalProfiles)) {
      const onPersonal = () => { boardView.invalidateProfiles(); boardView.bumpCatalog(); boardView.repost(); };
      const pw = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(path.dirname(personalProfiles)), path.basename(personalProfiles)));
      context.subscriptions.push(pw, pw.onDidCreate(onPersonal), pw.onDidChange(onPersonal), pw.onDidDelete(onPersonal));
    }
  }
  registerLazyContextStores(context, board, () => { boardView.bumpCatalog(); boardView.repost(); }, () => boardView.isVisible());
  registerGithub(context, board, () => { boardView.bumpCatalog(); boardView.repost(); }, () => boardView.isVisible());
  for (const type of ["rename", "generateTitle", "subtask", "writeHandoff", "handoffContinue", "switchAccount", "asana", "obsidian", "done", "reopen", "finish", "merge", "discard", "delete", "pauseRun", "resumeRun", "stopRun", "archiveRun", "makeOrchestrator"]) {
    context.subscriptions.push(vscode.commands.registerCommand(`entomatical.task.${type}`, (data: { taskId?: string; webview?: string } | undefined) => {
      if (!data?.taskId || !board?.get(data.taskId)) return;
      if (type === "subtask") boardView.cardAction(type, data.taskId, data.webview);
      else void report(handle(board, { type, id: data.taskId }));
    }));
  }
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("entomatical.board", boardView, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewPanelSerializer(BoardView.tabType, boardView),
    vscode.commands.registerCommand("entomatical.openBoardTab", () => boardView.openTab()),
    vscode.commands.registerCommand("entomatical.metaLordSettings", () => boardView.boardAction("metaLordSettings")),
    vscode.commands.registerCommand("entomatical.chooseTheme", () => report(chooseTheme(context.extension?.id ?? "r-spring.entomatical"))),
    vscode.commands.registerCommand("entomatical.newTask", () => boardView.boardAction("newTask")),
    vscode.commands.registerCommand("entomatical.searchCards", () => boardView.boardAction("search")),
    vscode.commands.registerCommand("entomatical.newTaskInTab", () => boardView.boardAction("newTask", true)),
    vscode.commands.registerCommand("entomatical.searchCardsInTab", () => boardView.boardAction("search", true)),
  );

  const accountsSub = accountsMod().onAccountsChanged?.(() => { boardView.bumpCatalog(); board?.refresh(); });
  if (accountsSub) context.subscriptions.push(accountsSub);
  const accountStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 20);
  accountStatus.command = "entomatical.switchAccount";
  const showAccount = () => {
    const row = accountsMod().accountRows().find((r) => r.active);
    accountStatus.text = `$(account) Claude: ${row?.email || "Select account"}`;
    accountStatus.tooltip = "Claude IDE default for new chats. Click to choose the account; existing sessions keep theirs.";
    accountStatus.show();
  };
  context.subscriptions.push(...[
    accountStatus,
    accountsMod().onAccountsChanged?.(showAccount),
    vscode.workspace.onDidChangeConfiguration?.((e) => {
      if (e.affectsConfiguration("claudeCode.environmentVariables")) { showAccount(); board?.refresh(); }
    }),
    vscode.commands.registerCommand("entomatical.switchAccount", () => report(accountsMod().pickAccount())),
  ].filter(Boolean) as vscode.Disposable[]);
  showAccount();

  if (board) {
    const startBoard = () => {
      if (disposedBoards.has(board)) return;
      board.begin();
      if (board.tasks.some(t => t.held)) void startHeld(board).catch((e) => console.error("Entomatical: startHeld", e instanceof Error ? e.message : e)); // recover queued launches and saved retry deadlines after owner initialization
      // FR2: merged work the vault does not have is said again in the window that owns the board (the notice from its Finish is gone
      // after a reload; an upload the old window was running reads "not known" by now, from the board's first tick).
      try {
        const waiting = board.isOwner() ? board.vaultWaiting() : [];
        if (waiting.length) void Promise.resolve(vscode.window.showWarningMessage(waiting.length === 1 ? `Entomatical: "${waiting[0].title}": ${finishMod().vaultStatus(waiting[0].vault!)}`
          : `Entomatical: ${waiting.length} cards are merged here and not uploaded to the vault yet.`, UPLOAD_TO_VAULT)).then((pick) => (pick ? report(uploadToVault(board)) : undefined));
      } catch (e) { console.error("Entomatical: vault uploads", e instanceof Error ? e.message : e); }
      // M-02: work that landed while its worktree was kept (something was still writing there) is said again too: the message from
      // its Finish is gone after a reload, and Finish on the card is what retries the cleanup.
      try {
        const kept = board.isOwner() ? board.cleanupWaiting() : [];
        if (kept.length) void vscode.window.showWarningMessage(kept.length === 1 ? `Entomatical: "${kept[0].title}": ${finishMod().cleanupStatus(kept[0].cleanup!, kept[0].worktree!)}`
          : `Entomatical: ${kept.length} cards are merged with their worktrees kept (${kept.map((t) => `"${t.title}"`).join(", ")}). Press Finish on each to retry its cleanup.`);
      } catch (e) { console.error("Entomatical: kept worktrees", e instanceof Error ? e.message : e); }
    };
    // Defer the first synchronous board tick out of activate() in live windows so sibling extensions (e.g. Antigravity)
    // can spawn their local server immediately instead of waiting behind Entomatical's startup scan.
    if (context.extensionMode === vscode.ExtensionMode.Production || context.extensionMode === vscode.ExtensionMode.Development) {
      scheduleBoardTimer(board, startBoard, 50);
    } else {
      startBoard();
    }
  }

  // Recover any orphaned Antigravity editor tab (jetski-web.editor) left behind across a window reload or extension host
  // restart: Antigravity does not serialize that panel, so an open tab stays bound to the dead pre-reload port unless recreated.
  if (context.extensionMode === vscode.ExtensionMode.Production || context.extensionMode === vscode.ExtensionMode.Development) {
    let recoveryDisposed = false;
    const recoveryTimer = setTimeout(() => {
      if (recoveryDisposed) return;
      void providerPanels().antigravity?.recoverStaleTab?.(() => recoveryDisposed).catch(() => undefined);
    }, 100);
    recoveryTimer.unref?.();
    context.subscriptions.push({ dispose: () => { recoveryDisposed = true; clearTimeout(recoveryTimer); } });
  }

  context.subscriptions.push(vscode.commands.registerCommand("entomatical.login", () => report(accountsMod().addAccount())),
    vscode.commands.registerCommand("entomatical.loginCodex", () => report(accountsMod().codexLogIn())));

  void startupMod().quietStartup(!!board);

  const mode = context.extensionMode;
  if (board && mode !== undefined && (mode === vscode.ExtensionMode.Development || mode === vscode.ExtensionMode.Test)) {
    const st = selftestMod();
    void report(st.runSelfTests(board, { selftest: st.selfTest, "selftest-panel": st.panelTest, "selftest-provider-panel": st.providerPanelTest, "selftest-codex": st.codexSelfTest, "selftest-finish": st.finishTest }));
  }
}

/** What the window still needs before the board runs (workspace.ts checkWorkspace); empty once it has a board. */
let setupMissing: string[] = [];
/** The board's folder: the saved workspace's first folder, a git repository's top folder (workspace.ts). Async to avoid blocking activation. */
async function repoRootAsync(): Promise<string | undefined> {
  const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === "file").map((f) => f.uri.fsPath);
  const gitRoots = new Map<string, string | undefined>();
  await Promise.all(folders.map((folder) => new Promise<void>((resolve) => {
    try {
      const child = cpMod().execFile(programMod().programPath("git"), ["rev-parse", "--show-toplevel"], { cwd: folder, encoding: "utf8", windowsHide: true, timeout: 5_000 }, (err, stdout) => {
        if (!err && typeof stdout === "string" && stdout.trim()) gitRoots.set(folder, path.resolve(stdout.trim()));
        resolve();
      });
      child?.unref?.();
    } catch {
      // Test stubs may forbid async execFile while stubbing execFileSync for git rev-parse.
      try {
        const out = cpMod().execFileSync(programMod().programPath("git"), ["rev-parse", "--show-toplevel"], { cwd: folder, encoding: "utf8", windowsHide: true, timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
        if (out) gitRoots.set(folder, path.resolve(out));
      } catch { /* not a git repo */ }
      resolve();
    }
  })));
  const check = workspaceMod().checkWorkspace(vscode.workspace.workspaceFile, folders, (folder) => gitRoots.get(folder));
  setupMissing = check.missing;
  workspaceMod().setWorkspaceRepo(check.repo);
  return check.repo;
}

/**
 * F103: the "Entomatical" Output channel, where each Start (F144), Review or Finish that did not complete gets a line (src/error-log.ts setSink), and
 * the board whose errors.jsonl "Entomatical: Open error log" opens. Made in activate(); a host without the API (tests) has none.
 */
let errorChannel: vscode.OutputChannel | undefined, errorBoardDir: string | undefined;
function showErrorLog() {
  if (errorChannel) errorChannel.show(true);
  else void openErrorLog();
}
async function openErrorLog() {
  const file = errorBoardDir ? errorLogMod().logFile(errorBoardDir) : undefined;
  if (!file || !fs.existsSync(file)) {
    void vscode.window.showInformationMessage(errorLogMod().logSettings().enabled ? "Entomatical: no Start, Review or Finish has failed on this board yet, so there is no error log."
      : "Entomatical: error logging is off (Settings: Entomatical › Logging › Enabled), so there is no error log. Failures still show in the Entomatical Output channel.");
    return;
  }
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(file)), { preview: true });
}
/** Reads up to the last `count` non-empty lines from the tail of `file`, avoiding loading multi-MB logs into RAM at activation. */
function readTailLines(file: string, count: number, maxBytes = 128 * 1024): string[] {
  let fd: number | undefined;
  try {
    const stat = fs.statSync(file);
    if (stat.size <= 0) return [];
    const len = Math.min(stat.size, maxBytes);
    const offset = stat.size - len;
    const buf = Buffer.alloc(len);
    fd = fs.openSync(file, "r");
    let read = 0;
    while (read < len) {
      const n = fs.readSync(fd, buf, read, len - read, offset + read);
      if (n <= 0) break;
      read += n;
    }
    let text = buf.subarray(0, read).toString("utf8");
    if (offset > 0) {
      const nl = text.indexOf("\n");
      text = nl >= 0 ? text.slice(nl + 1) : "";
    }
    return text.split("\n").filter(Boolean).slice(-count);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ }
  }
}

/** The Output channel, with the log's last lines (a reload empties it) and the runs a reload cut off (logInterrupted). */
/** F144: Entomatical › Logging, read at activation and whenever it changes. */
function applyLogSettings() {
  try {
    const c = vscode.workspace.getConfiguration("entomatical.errorLog");
    const mb = c.get<number>("maxSizeMB", 2);
    errorLogMod().setLogSettings?.({ enabled: c.get<boolean>("enabled", true), folder: c.get<string>("folder", ""), maxBytes: typeof mb === "number" ? mb * 1024 * 1024 : undefined,
      whenFull: c.get<WhenFull>("whenFull", "trim"), rotatedFiles: c.get<number>("rotatedFiles", 3) });
  } catch (e) { console.error("Entomatical: logging settings", e instanceof Error ? e.message : e); } // a test's stand-in has no settings
}

function startErrorLog(context: vscode.ExtensionContext, board: Board | undefined) {
  errorBoardDir = board?.dir;
  applyLogSettings();
  context.subscriptions.push(vscode.commands.registerCommand("entomatical.openErrorLog", () => openErrorLog()));
  try {
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("entomatical.errorLog")) applyLogSettings(); }));
  } catch { /* a test's stand-in has no configuration events */ }
  try {
    errorChannel = vscode.window.createOutputChannel("Entomatical");
    context.subscriptions.push(errorChannel, { dispose: () => { errorLogMod().setSink(undefined); errorChannel = undefined; } });
  } catch (e) { console.error("Entomatical: Output channel", e instanceof Error ? e.message : e); }
  if (!board) return;
  try {
    const file = errorLogMod().logFile(board.dir);
    const earlier = readTailLines(file, 20);
    if (earlier.length) errorChannel?.appendLine(`Last ${earlier.length} entries of ${file}:`);
    for (const line of earlier) { try { errorChannel?.appendLine(errorLogMod().summary(JSON.parse(line))); } catch { /* a cut line */ } }
  } catch (e) { console.error("Entomatical: error log", e instanceof Error ? e.message : e); }
  if (errorChannel) errorLogMod().setSink((line) => errorChannel?.appendLine(line));
  try { errorLogMod().logInterrupted(board.dir); } catch (e) { console.error("Entomatical: interrupted runs", e instanceof Error ? e.message : e); }
}

// One board, shown in the sidebar view and/or its own editor tab (the user, 3 Nov 2026). Each webview gets its own post loop and helpers.
/**
 * Every helper call still running, on any board, with the card whose box it works on ("new": the new-task form): deactivate() stops
 * them (F19-2 in session 3482f4's review).
 */
const allHelpers = new Set<AbortController>();
/**
 * Phase 4: the user's Finish of a governed root. Shows the readiness the board computed; anything blocking stops here. Drift and uncertain
 * operations need his acknowledgment first. Push is its own button, never implied by Merge. Returns his authorization, or false.
 */
async function governedAuthorization(r: Readiness): Promise<(Authorization & { confirmed: EffectConfirmation }) | false> {
  const fin = finishMod();
  const blocking = r.reasons.filter((x) => x.code !== "authorization" && !x.ack);
  if (blocking.length) { await vscode.window.showErrorMessage(`Entomatical: ${fin.readinessText({ ...r, reasons: blocking })}`, { modal: true }); return false; }
  const acks = r.reasons.filter((x) => x.ack);
  const local = fin.confirmationFor(r), publish = fin.confirmationFor(r, true);
  if (acks.length && await vscode.window.showWarningMessage("Acknowledge before Finish?", { modal: true, detail: acks.map((x) => `- ${x.text}`).join("\n") }, "Acknowledge") !== "Acknowledge") return false;
  const t = r.target!, merge = `Merge into ${t.ref}`, push = t.remote && t.remoteSha !== undefined ? `Merge and push to ${t.remote}` : undefined;
  // FR2: a repo with a vault is never pushed. Its upload is its own button, as push is, and the destination and its command are shown.
  const upload = t.vault ? `Merge and upload to ${t.vault.name}` : undefined;
  const detail = [`Candidate ${r.candidate} (the run branch, clean, with every member integrated and its checks passed at exactly this commit).`,
    `${t.ref} is at ${t.sha} and is fast-forwarded to the candidate; no commit, merge commit or conflict resolution is made.`,
    t.vault ? `This repo's Finish destination is ${t.vault.name}: no git remote is fetched or pushed. It is uploaded only if you choose "${upload}", by running ${t.vault.display} in a terminal, which asks for your PIN and a touch. If that does not finish, ${t.ref} stays merged here and the upload stays pending.` :
      push ? `${t.remote} is at ${t.remoteSha ?? "no existing branch"} (push destination ID ${t.pushIdentity}). It is pushed only if you choose "${push}".` :
      t.remote ? `Push to ${t.remote} is unavailable.` : `${t.ref} has no remote; nothing is pushed.`, ...r.notes.map((n) => `Note: ${n}.`)].join("\n");
  const pick = await vscode.window.showWarningMessage(`Finish governed run "${r.card}"?`, { modal: true, detail }, ...[merge, push, upload].filter((x): x is string => !!x));
  if (!pick || (pick !== merge && pick !== push && pick !== upload)) return false;
  // The upload is not a push: its confirmation is the local merge's, and the vault that was shown is checked again before the effect.
  return { by: "user", at: new Date().toISOString(), merge: true, push: !!push && pick === push, upload: !!upload && pick === upload, confirmed: pick === push ? publish : local, acks: acks.map((x) => x.ack!) };
}

const UPLOAD_TO_VAULT = "Upload to Vault";
/**
 * FR2: Upload to Vault (the command, and the button on a pending upload's notice). For work that is merged here and that the repo's
 * vault does not have: the user picks the card (`task` names it), sees the destination and the command it runs, and approves. The
 * helper then runs in a terminal of its own. What only he can settle is asked first (a setting that changed, a branch that moved, a
 * last upload nobody saw end). Nothing is merged here, and nothing is uploaded on a No.
 */
async function uploadToVault(board: Board, task?: Task): Promise<void> {
  const fin = finishMod();
  board.mustOwn(); // before the questions
  const waiting = board.vaultWaiting();
  if (!waiting.length) { void vscode.window.showInformationMessage("Entomatical: no merged work is waiting for a vault upload."); return; }
  const card = task && waiting.includes(task) ? task : waiting.length === 1 ? waiting[0]
    : (await vscode.window.showQuickPick(waiting.map((t) => ({ label: t.title, description: t.id, detail: fin.vaultStatus(t.vault!), task: t })), { placeHolder: "Upload which card's merged work to the vault?" }))?.task;
  const v = card?.vault;
  if (!card || !v) return;
  const dest = board.vaultDestination(); // a setting that cannot be used is the error shown
  if (!dest) throw new Error(`This repo has no vault set any more (entomatical.finish.vaults), so "${card.title}" cannot be uploaded. ${fin.vaultStatus(v)}`);
  const missing = fin.vaultHelperMissing(dest);
  const detail = [`"${card.title}" is merged into ${v.branch} at ${v.sha.slice(0, 7)}.`, `It is uploaded to ${dest.name} by running: ${dest.display}`,
    missing ? `That cannot run now: ${missing}.` : "The helper opens in a terminal and asks for your PIN and a touch. If it does not finish, the merge stays and the upload stays pending."];
  if ((await vscode.window.showWarningMessage(`Upload ${v.branch} to ${dest.name}?`, { modal: true, detail: detail.join("\n") }, "Upload")) !== "Upload") return;
  const ask = async (q: VaultQuestion) => { const t = fin.vaultQuestionText(q); return (await vscode.window.showWarningMessage(t.title, { modal: true, detail: t.detail }, t.yes)) === t.yes; };
  const record = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Entomatical: vault upload of "${card.title}"` }, (progress) =>
    board.uploadVault(card, { approve: true, confirm: ask, step: (text) => progress.report({ message: text }) }));
  const text = `Entomatical: "${card.title}": ${fin.vaultStatus(record)}`;
  if (record.state === "uploaded") void vscode.window.showInformationMessage(text);
  else if ((await vscode.window.showWarningMessage(text, UPLOAD_TO_VAULT)) === UPLOAD_TO_VAULT) await uploadToVault(board, card);
}

export function deactivate() {
  for (const c of allHelpers.keys()) c.abort();
  allHelpers.clear();
  if (reviews.size) {
    const reason = doneReviewMod().REVIEW_INTERRUPTED;
    for (const c of reviews.values()) c.abort(reason);
    reviews.clear();
  }
  if (plans.size) {
    // Each planner's card says it was interrupted and offers Plan again (planCard's own catch writes it).
    const reason = planHelperMod().PLAN_INTERRUPTED;
    for (const c of plans.values()) c.abort(reason);
    plans.clear();
  }
  clearSettingRelay();
  codexRelayMod().relay?.dispose?.();
  // Dispose any tracked agyTerminal watchers/timers without eagerly loading agyTerminal if never used.
  try {
    const agyResolved = require.resolve("./agyTerminal");
    const cachedAgy = require.cache[agyResolved]?.exports as { disposeAgyTerminals?: () => void } | undefined;
    cachedAgy?.disposeAgyTerminals?.();
  } catch { /* agyTerminal never loaded */ }
  helperTabs?.dispose?.();
  helperTabs = undefined;
  helperTabsUri = undefined;
  panels = undefined;
  panelsDirty = true;
  headlessActivity = undefined;
  githubBoard?.reset();
  githubBoard = undefined;
  githubRefreshAt = 0;
  plannerMethodText = undefined;
  plannerPreviews.clear();
  helpersPrunedAt.clear();
  ancestry.clear();
  ancestryTried.clear();
  const boards = [...windowBoards];
  for (const b of boards) disposeBoardLifecycle(b);
  return Promise.allSettled([...boards.map((b) => b.shutdown?.()), Promise.resolve(endDictation())]).then(() => undefined);
}
// Refine draft and Review (F97) each show in their own editor tab (src/helper-tab.ts). Made on first use;
// the board view sets the extension's folder it needs.
let helperTabs: HelperTabs | undefined, helperTabsUri: vscode.Uri | undefined;
let headlessActivity: HeadlessActivity | undefined;
const tabs = () => (helperTabs ??= new (helperTabMod().HelperTabs)(helperTabsUri!, ensureReadOnlyDocs));

type HelperReceipt = { kind: "refine"; file: string };

// Refine has no saved candidate. Key its run folder by request so another view can recover the finished receipt.
const refineDir = (boardDir: string, requestId: string) =>
  path.join(boardDir, "helpers", "refine-" + cryptoMod().createHash("sha256").update(requestId).digest("hex"));

const PROVENANCE_CAP = 2 * 1024 * 1024;
const HELPER_PRUNE_INTERVAL_MS = 3600_000;
const HELPER_MAX_AGE_MS = 30 * 24 * 3600_000;
const HELPER_MIN_PRUNE_AGE_MS = 24 * 3600_000;
const HELPER_MAX_DIRS = 200;
const HELPER_RUN_DIR = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|refine-[0-9a-f]{64})$/i;
const helpersPrunedAt = new Map<string, number>();

/** Periodically prunes old per-call `helpers/<uuid>` and `helpers/refine-*` run folders asynchronously without touching `done-bindings`. */
function pruneHelpers(boardDir: string) {
  const now = Date.now();
  if (now - (helpersPrunedAt.get(boardDir) ?? 0) < HELPER_PRUNE_INTERVAL_MS) return;
  helpersPrunedAt.set(boardDir, now);
  void pruneHelpersAsync(boardDir, now);
}
async function pruneHelpersAsync(boardDir: string, now: number) {
  const root = path.join(boardDir, "helpers");
  await fs.promises.rm(path.join(root, "improve-candidates"), { recursive: true, force: true }).catch(() => undefined); // Improve prompt's store, removed 8 Dec 2026
  let entries: fs.Dirent[];
  try { entries = await fs.promises.readdir(root, { withFileTypes: true }); } catch { return; }
  const kept: { full: string; mtimeMs: number }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !HELPER_RUN_DIR.test(entry.name)) continue;
    const full = path.join(root, entry.name);
    try {
      const mtimeMs = (await fs.promises.stat(full)).mtimeMs;
      if (now - mtimeMs > HELPER_MAX_AGE_MS) await fs.promises.rm(full, { recursive: true, force: true });
      else kept.push({ full, mtimeMs });
    } catch { /* in use or gone */ }
  }
  if (kept.length > HELPER_MAX_DIRS) {
    kept.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const item of kept.slice(0, kept.length - HELPER_MAX_DIRS)) {
      if (now - item.mtimeMs < HELPER_MIN_PRUNE_AGE_MS) continue; // never remove an active or recent run
      try { await fs.promises.rm(item.full, { recursive: true, force: true }); } catch { /* in use or gone */ }
    }
  }
}

/** Allocates a per-call helper run folder and triggers periodic pruning of stale helper folders. */
function helperRunDir(boardDir: string, name = cryptoMod().randomUUID()): string {
  pruneHelpers(boardDir);
  return path.join(boardDir, "helpers", name);
}

/** Record the form text before launch templates. Only the host can supply a helper receipt. */
function recordProvenance(board: Board, m: Record<string, unknown>, task: string, receipts: Map<string, HelperReceipt>) {
  const text = m.prompt;
  if (typeof text !== "string" || !text.trim()) return;
  const helpers = (Array.isArray(m.helpers) ? m.helpers : []).map((h) => {
    const known = receipts.get(h?.requestId);
    if (known && known.kind === h.kind) return { kind: known.kind, edited: h.edited === true, receipt: path.relative(board.dir, known.file) };
    if (!known && h?.kind === "refine" && typeof h.requestId === "string") {
      const file = path.join(refineDir(board.dir, h.requestId), "refine-receipt.json");
      try {
        const entry = JSON.parse(fs.readFileSync(file, "utf8"));
        if (entry.kind === "refine" && entry.receiptStatus === "done" && entry.outcome === "revision")
          return { kind: "refine", edited: h.edited === true, receipt: path.relative(board.dir, file) };
      } catch { /* an older or unavailable receipt has no verifiable request link */ }
    }
    return { kind: "unknown", edited: null, receipt: null };
  });
  const line = { at: new Date().toISOString(), event: "create", task,
    promptSha256: cryptoMod().createHash("sha256").update(text).digest("hex"), chars: text.length, source: helpers.length ? helpers.at(-1)!.kind : "raw", helpers };
  const file = path.join(board.dir, "provenance.jsonl");
  const payload = JSON.stringify(line) + "\n";
  try {
    let size = 0;
    try { size = fs.statSync(file).size; } catch { /* no file yet */ }
    if (size > 0 && size + Buffer.byteLength(payload) > PROVENANCE_CAP) {
      const tmp = `${file}.${process.pid}.${cryptoMod().randomBytes(4).toString("hex")}.tmp`;
      let renamed = false;
      try {
        const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean), kept: string[] = [];
        for (let i = lines.length - 1, used = 0; i >= 0; i--) {
          const n = Buffer.byteLength(lines[i]) + 1;
          if (used + n > PROVENANCE_CAP / 2) break;
          kept.push(lines[i]); used += n;
        }
        kept.reverse();
        fs.writeFileSync(tmp, kept.length ? kept.join("\n") + "\n" : "");
        fs.renameSync(tmp, file);
        renamed = true;
      } catch { /* keep appending even if rotation fails under handle contention */ }
      finally { if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch { /* */ } }
    }
    fs.appendFileSync(file, payload);
  } catch { /* provenance is evidence, never a blocker */ }
}

/**
 * Runs `build` for a burst of requests at most once per `gapMs`: a request after a quiet spell builds at once, the rest of the burst
 * waits for one build at the end of the gap. While `visible()` is false a build is only noted as missed, and `shown()` runs it then.
 * `now()` builds at once, for a webview that asked (a click, a reload): it stands in for a build that was waiting.
 * The board's build reads every card's transcripts on the extension host's one thread, which Claude Code's speech-to-text shares
 * (11 November 2026: the host froze 1 to 15 s at a time, 11 to 30 times in half an hour per window, and the mic started late).
 */
function coalesce(build: () => void, gapMs: number, visible: () => boolean) {
  let last = -Infinity, timer: ReturnType<typeof setTimeout> | undefined, missed = false, building = false, disposed = false;
  const cancel = () => {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    missed = false;
  };
  const run = (asked = false) => {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    if (disposed) return;
    if (!asked && !visible()) { missed = true; return; }
    missed = false; last = Date.now(); building = true;
    try { build(); } catch (e) { console.error("Entomatical: board refresh failed", e); } finally { building = false; }
  };
  const request = () => {
    if (disposed || timer !== undefined) return; // a build already waits: it shows this change too
    const wait = last + gapMs - Date.now();
    if (wait <= 0 && !building) run(); else { timer = setTimeout(run, Math.max(wait, 0)); timer.unref?.(); }
  };
  const dispose = () => { disposed = true; cancel(); };
  return { request, now: () => run(true), shown: () => { if (!disposed && missed) request(); }, cancel, dispose };
}

interface WebviewClient {
  send: (message: object) => void;
  visible: () => boolean;
  missedFull: boolean;
  missedAccounts: boolean;
  terminalDirty: Set<string>;
  lastSentRev: number;
  lastSentOrder: string[];
  lastSentCardRevs: Map<string, number>;
  lastSentMeta: Map<string, string>;
  resyncTerminals?: () => void;
}

/** True when `nextOrder` equals `prevOrder` minus removed ids plus newly added ids appended at the end. */
function orderMatchesPatch(
  prevOrder: readonly string[],
  nextOrder: readonly string[],
  currentRevMap: ReadonlyMap<string, number>,
  prevRevMap: ReadonlyMap<string, number>,
): boolean {
  let idx = 0;
  for (let i = 0; i < prevOrder.length; i++) {
    const id = prevOrder[i];
    if (!currentRevMap.has(id)) continue;
    if (nextOrder[idx] !== id) return false;
    idx++;
  }
  for (; idx < nextOrder.length; idx++) {
    if (prevRevMap.has(nextOrder[idx])) return false;
  }
  return true;
}

class BoardView implements vscode.WebviewViewProvider, vscode.WebviewPanelSerializer, vscode.Disposable {
  static readonly tabType = "entomatical.boardTab";
  private boards = 0; // numbers each board webview, so the sidebar's and the tab's new-task boxes get separate refine tabs
  private view?: vscode.WebviewView;
  private panel?: vscode.WebviewPanel;
  private readonly readyWebviews = new WeakSet<vscode.Webview>();
  private pendingSettings?: vscode.Webview | "sidebar";
  private posts = new Set<WebviewClient>();
  private disposed = false;
  private readonly changeSub?: vscode.Disposable;
  private sharedTimer?: ReturnType<typeof setInterval>;
  private sharedSubs: (vscode.Disposable | undefined)[] = [];
  private readonly attachments = new Set<() => void>();
  private watchedProfiles = false;
  private watchedCouncils = false;
  private cachedProfiles?: { accountsKey: string; at: number; value: ReturnType<typeof profileView> };
  private cachedCouncils?: { at: number; value: ReturnType<typeof councilView> };
  private cachedInstructionWarnings?: { repo: string; at: number; value: ReturnType<ReturnType<typeof mcpHealthMod>["checkInstructionFileSizes"]> };
  private cachedDailyUsage?: { sig: string; value: ReturnType<ReturnType<typeof usageHistoryMod>["dailyUsageRollup"]> };
  private readonly planReadyCache = new Map<string, { at: number; ready: boolean }>();
  private catalogRev = 0;
  private lastCatalogSig = "";
  private stateRev = 0;
  private nextCardRev = 1;
  private readonly cardRevState = new Map<string, { sig: string; rev: number }>();

  // `source`: the `webview` field VS Code adds to webview/context args (the view id or panel type the menu opened in).
  // Without it: the tab when focused, else the sidebar.
  cardAction(type: string, id: string, source?: string) {
    const tab = source ? source === BoardView.tabType : this.panel?.active;
    void (tab && this.panel ? this.panel.webview : this.view?.webview ?? this.panel?.webview)?.postMessage({ cardAction: { type, id } });
  }
  // New task and Search cards on a title bar (Lanes has no row of them on the board). `inTab`: the board tab's title bar. Otherwise
  // the board view's title bar or the Command Palette: the view, or the tab while the view is not showing. Focus goes to the
  // board first, so that what is typed next reaches the composer.
  /** F187: bring the board up (the view, or the tab while the view is not showing), for a card's `board.js focus` of an in-card terminal. */
  showBoard() {
    const tab = !this.view?.visible ? this.panel : undefined;
    if (tab) tab.reveal(); else if (this.view) this.view.show?.(false); else void vscode.commands.executeCommand("entomatical.board.focus");
  }
  boardAction(type: "newTask" | "search" | "metaLordSettings", inTab = false) {
    const tab = inTab || !this.view?.visible ? this.panel : undefined;
    const target = tab ?? this.view;
    if (!target) {
      if (type === "metaLordSettings") this.pendingSettings = "sidebar";
      void vscode.commands.executeCommand("entomatical.board.focus");
      return;
    }
    if (type === "search" && this.search?.webview === target.webview) { this.search.box.hide(); return; } // a second press ends the search
    if (tab) tab.reveal(); else this.view?.show?.(false);
    if (type === "metaLordSettings" && !this.readyWebviews.has(target.webview)) {
      this.pendingSettings = target.webview;
      return;
    }
    void target.webview.postMessage({ boardAction: type });
  }

  // Lanes's search box (F156). A title bar takes buttons only, so Search cards opens VS Code's own input box at the top of the
  // window: the one text box the host can show up there. The board answers the press with what it holds (searchCards); the box sends
  // every change back (boardSearch) and stays open while cards are used. Closing it (Escape, or another quick input) clears the search
  // and the filters, so the board is filtered only while the box says so.
  private search?: { webview: vscode.Webview; box: vscode.InputBox };
  private openSearch(webview: vscode.Webview, m: { query?: unknown; filters?: unknown }) {
    const box = vscode.window.createInputBox();
    const query = typeof m.query === "string" ? m.query : "";
    box.title = "Search cards";
    box.placeholder = "Title, session label, id, account, model, provider or status";
    box.value = query;
    box.valueSelection = [0, query.length];
    box.ignoreFocusOut = true;
    box.buttons = [{ iconPath: new vscode.ThemeIcon("filter"), tooltip: "Filters" }];
    const search = { webview, box };
    this.search = search; // showing this box hides an earlier one, whose onDidHide ends that board's search
    this.syncSearch(webview, m);
    const post = (message: object) => { try { void webview.postMessage(message); } catch { /* the board was closed */ } };
    box.onDidChangeValue((value) => post({ boardSearch: { query: value } }));
    box.onDidTriggerButton(() => post({ boardAction: "filters" }));
    // Enter: on to the cards. The box stays, since it is what says the board is filtered.
    box.onDidAccept(() => { if (this.panel?.webview === webview) this.panel.reveal(); else this.view?.show?.(false); });
    box.onDidHide(() => {
      if (this.search === search) this.search = undefined;
      if (this.search?.webview !== webview) post({ boardSearch: { open: false } });
      box.dispose();
    });
    box.show();
    post({ boardSearch: { query } }); // the board filters from here on
  }
  private syncSearch(webview: vscode.Webview, m: { query?: unknown; filters?: unknown }) {
    const s = this.search;
    if (s?.webview !== webview) return;
    const filters = typeof m.filters === "number" && m.filters > 0 ? Math.floor(m.filters) : 0;
    s.box.prompt = filters
      ? `${filters} ${filters === 1 ? "filter is" : "filters are"} on. Escape clears the search and the filters.`
      : "Escape clears the search.";
    if (typeof m.query === "string" && m.query !== s.box.value) s.box.value = m.query;
  }
  hasTab() { return !!this.panel; }
  sidebarVisible() { return !!this.view?.visible; }
  isVisible() { return [...this.posts].some((p) => p.visible()); }
  bumpCatalog() { this.catalogRev++; this.lastCatalogSig = ""; }
  markProfilesWatched() { this.watchedProfiles = true; }
  markCouncilsWatched() { this.watchedCouncils = true; }
  invalidateProfiles() { this.cachedProfiles = undefined; invalidateProfileViewCache(this.board); }
  invalidateCouncils() { this.cachedCouncils = undefined; }

  private planReadyFor(board: Board, t: Task): boolean | undefined {
    if (!t.planFile) return undefined;
    const fast = (board as unknown as { planReadyOf?: (task: Task) => boolean }).planReadyOf;
    if (typeof fast === "function") return fast.call(board, t) || undefined;
    const full = path.join(board.repo, t.planFile);
    const now = Date.now();
    const hit = this.planReadyCache.get(full);
    if (hit && now - hit.at < 5_000) return hit.ready || undefined;
    const ready = fs.existsSync(full);
    if (this.planReadyCache.size > 256) this.planReadyCache.clear();
    this.planReadyCache.set(full, { at: now, ready });
    return ready || undefined;
  }

  private revForCard(id: string, boardCardRev: number | undefined, card: Record<string, unknown>, sigExtra: string): number {
    const sig = boardCardRev !== undefined ? `${boardCardRev}|${sigExtra}` : JSON.stringify(card);
    const prev = this.cardRevState.get(id);
    if (prev && prev.sig === sig) return prev.rev;
    const rev = this.nextCardRev++;
    this.cardRevState.set(id, { sig, rev });
    return rev;
  }

  /** Lightweight 15 s usage update: skips card projection and sends incremental statePatch only when values changed. */
  private repostAccounts() {
    if (this.disposed || !this.posts.size) return;
    const visibleClients: WebviewClient[] = [];
    for (const client of this.posts) {
      if (!client.visible()) {
        client.missedAccounts = true;
        continue;
      }
      client.missedAccounts = false;
      visibleClients.push(client);
    }
    if (!visibleClients.length) return;
    if (visibleClients.some((c) => c.lastSentRev === 0)) {
      this.refresh.now();
      return;
    }
    const updates: Record<string, unknown> = {
      accountRows: accountsMod().accountRows(),
      ...localTimeMod().hostClock(),
      activeAccount: claudeDefaultName(),
      ...(this.board ? { defaultModels: this.board.defaultModels?.() ?? {}, limits: this.board.limitsState?.() ?? {} } : {}),
    };
    const updateEntries: [string, unknown, string][] = [];
    for (const key of Object.keys(updates)) {
      const val = updates[key];
      if (val === undefined) continue;
      updateEntries.push([key, val, JSON.stringify(val)]);
    }
    for (const client of visibleClients) {
      const changed: Record<string, unknown> = {};
      let anyChanged = false;
      for (const [key, val, json] of updateEntries) {
        if (client.lastSentMeta.get(key) !== json) {
          changed[key] = val;
          anyChanged = true;
        }
      }
      if (!anyChanged) continue;
      const baseRev = client.lastSentRev;
      const rev = ++this.stateRev;
      client.lastSentRev = rev;
      for (const [key, , json] of updateEntries) client.lastSentMeta.set(key, json);
      client.send({
        type: "statePatch",
        rev,
        baseRev,
        upsert: [],
        remove: [],
        ...changed,
      });
    }
  }

  /** Builds a fresh full state message and pushes it directly to one client (used for requestFullState). */
  private sendFullTo(client: WebviewClient) {
    if (this.disposed) return;
    const message = (this.board?.pass?.(() => this.boardMessage()) ?? this.boardMessage()) as Record<string, unknown>;
    const rawTasks = Array.isArray(message.tasks) ? message.tasks as Record<string, unknown>[] : undefined;
    if (!rawTasks || message.type !== "state") {
      client.send(message);
      return;
    }
    const order = rawTasks.map((t) => String(t.id));
    const currentRevMap = new Map<string, number>();
    for (const t of rawTasks) currentRevMap.set(String(t.id), typeof t._rev === "number" ? t._rev : 0);
    const metaJson = new Map<string, string>();
    for (const key of Object.keys(message)) {
      if (key === "tasks" || key === "rev" || key === "type") continue;
      const val = message[key];
      if (val !== undefined) metaJson.set(key, JSON.stringify(val));
    }
    const rev = ++this.stateRev;
    client.missedFull = false;
    client.missedAccounts = false;
    client.lastSentRev = rev;
    client.lastSentOrder = order;
    client.lastSentCardRevs = currentRevMap;
    client.lastSentMeta = metaJson;
    client.send({ ...message, rev });
  }

  /** Delivers a built board snapshot using per-webview visibility gating, no-op skipping, and <40% incremental statePatch diffs. */
  private broadcastState(message: Record<string, unknown>) {
    const visibleClients: WebviewClient[] = [];
    for (const client of this.posts) {
      if (!client.visible()) {
        client.missedFull = true;
        continue;
      }
      client.missedFull = false;
      client.missedAccounts = false;
      visibleClients.push(client);
    }
    if (!visibleClients.length) return;

    // Preserve compatibility with tests that override BoardView.prototype.boardMessage = () => ({ tasks: [] }).
    const rawTasks = Array.isArray(message.tasks) ? message.tasks as Record<string, unknown>[] : undefined;
    if (!rawTasks || message.type !== "state") {
      for (const client of visibleClients) client.send(message);
      return;
    }

    const order = rawTasks.map((t) => String(t.id));
    const currentRevMap = new Map<string, number>();
    for (const t of rawTasks) currentRevMap.set(String(t.id), typeof t._rev === "number" ? t._rev : 0);

    const metaJson = new Map<string, string>();
    for (const key of Object.keys(message)) {
      if (key === "tasks" || key === "rev" || key === "type") continue;
      const val = message[key];
      if (val !== undefined) metaJson.set(key, JSON.stringify(val));
    }

    let sharedFullRev: number | undefined;
    let sharedFullMsg: Record<string, unknown> | undefined;
    const getSharedFull = (): { rev: number; msg: Record<string, unknown> } => {
      if (sharedFullMsg === undefined) {
        sharedFullRev = ++this.stateRev;
        sharedFullMsg = { ...message, rev: sharedFullRev };
      }
      return { rev: sharedFullRev!, msg: sharedFullMsg };
    };

    for (const client of visibleClients) {
      if (client.lastSentRev === 0) {
        const { rev, msg } = getSharedFull();
        client.lastSentRev = rev;
        client.lastSentOrder = order;
        client.lastSentCardRevs = new Map(currentRevMap);
        client.lastSentMeta = new Map(metaJson);
        client.send(msg);
        continue;
      }

      const upsert: Record<string, unknown>[] = [];
      for (const t of rawTasks) {
        const id = String(t.id);
        const rev = typeof t._rev === "number" ? t._rev : 0;
        if (client.lastSentCardRevs.get(id) !== rev) upsert.push(t);
      }
      const remove: string[] = [];
      for (const id of client.lastSentCardRevs.keys()) {
        if (!currentRevMap.has(id)) remove.push(id);
      }
      const patchOrderOk = orderMatchesPatch(client.lastSentOrder, order, currentRevMap, client.lastSentCardRevs);

      const changedMeta: Record<string, unknown> = {};
      let metaChanged = false;
      let metaDeleted = false;
      for (const [key, json] of metaJson) {
        if (client.lastSentMeta.get(key) !== json) {
          changedMeta[key] = message[key];
          metaChanged = true;
        }
      }
      for (const key of client.lastSentMeta.keys()) {
        if (!metaJson.has(key)) { metaDeleted = true; break; }
      }

      // Skip postMessage completely when nothing changed.
      if (!upsert.length && !remove.length && patchOrderOk && !metaChanged && !metaDeleted) continue;

      const baseRev = client.lastSentRev;
      client.lastSentOrder = order;
      client.lastSentCardRevs = new Map(currentRevMap);
      client.lastSentMeta = new Map(metaJson);

      if (!metaDeleted && patchOrderOk && rawTasks.length > 0 && (upsert.length + remove.length) < rawTasks.length * 0.4) {
        const rev = ++this.stateRev;
        client.lastSentRev = rev;
        client.send({
          type: "statePatch",
          rev,
          baseRev,
          upsert,
          remove,
          ...changedMeta,
        });
      } else {
        const { rev, msg } = getSharedFull();
        client.lastSentRev = rev;
        client.send(msg);
      }
    }
  }

  private onClientVisible(client: WebviewClient) {
    if (this.disposed || !client.visible()) return;
    if (client.missedFull) {
      this.refresh.now();
    } else {
      this.refresh.shown();
      if (client.missedAccounts) this.repostAccounts();
    }
    client.resyncTerminals?.();
    if (asanaRegistered) asanaBoardMod().refreshAsanaIfStale?.();
    if (obsidianRegistered) obsidianBoardMod().refreshObsidianIfStale?.();
    refreshGithubIfStale(this.board?.repo);
  }

  // Board changes and setting changes ask for a rebuild: a burst gets at most one per 500 ms, none while no
  // board webview is visible, and one when a board webview shows again. A webview's own message (a click, a reload) builds at once.
  // board.pass: one read pass for the whole build (sessions.ts readPass). ?.: the tests' stand-in boards have none.
  private readonly refresh = coalesce(() => {
    const message = (this.board?.pass?.(() => this.boardMessage()) ?? this.boardMessage()) as Record<string, unknown>;
    this.broadcastState(message);
  }, 500, () => [...this.posts].some((p) => p.visible()));
  repost() { if (!this.disposed) this.refresh.request(); }
  constructor(private readonly extensionUri: vscode.Uri, private readonly board: Board | undefined) {
    helperTabsUri = extensionUri;
    this.changeSub = board?.onChange(() => { this.planReadyCache.clear(); this.repost(); }); // one subscription, not one per webview: the sidebar and the tab share each rebuild
  }

  private startShared() {
    if (this.disposed || this.sharedTimer !== undefined) return;
    const tick = () => this.repost();
    // 15s usage timer uses the lightweight accounts channel instead of projecting all cards.
    this.sharedTimer = setInterval(() => this.repostAccounts(), 15_000);
    this.sharedTimer.unref?.();
    this.sharedSubs = [
      accountsMod().onAccountsChanged?.(() => { this.invalidateProfiles(); this.bumpCatalog(); tick(); }),
      vscode.workspace.onDidChangeConfiguration?.((e) => {
        if (e.affectsConfiguration("claudeCode.environmentVariables")) { this.invalidateProfiles(); this.bumpCatalog(); tick(); return; }
        if (e.affectsConfiguration("entomatical.autoStart") || e.affectsConfiguration("entomatical.cards") || e.affectsConfiguration("entomatical.theme") || e.affectsConfiguration("entomatical.agentColors") || e.affectsConfiguration("entomatical.usageMeter")
          || e.affectsConfiguration("entomatical.orchestrator.enabled") || e.affectsConfiguration("entomatical.deliver.everyTurns")
          || e.affectsConfiguration("entomatical.metaLord")
          || appearanceMod().APPEARANCE_SECTIONS?.some((s) => e.affectsConfiguration(s))) tick();
      }),
      // F178: a colour preset has a dark and a light palette, and steps aside in high contrast.
      vscode.window.onDidChangeActiveColorTheme?.(() => tick()),
    ];
  }

  private stopShared() {
    if (this.sharedTimer !== undefined) { clearInterval(this.sharedTimer); this.sharedTimer = undefined; }
    for (const s of this.sharedSubs) s?.dispose?.();
    this.sharedSubs = [];
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.refresh.dispose();
    this.changeSub?.dispose?.();
    for (const cleanup of [...this.attachments]) cleanup();
    this.attachments.clear();
    this.stopShared();
    this.posts.clear();
    this.cachedProfiles = undefined;
    this.cachedCouncils = undefined;
    this.cachedDailyUsage = undefined;
    this.planReadyCache.clear();
    this.cardRevState.clear();
    this.view = undefined;
    this.panel = undefined;
    if (activeBoardView === this) activeBoardView = undefined;
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    const disposeSub = view.onDidDispose(() => { if (this.view === view) this.view = undefined; });
    view.title = vscode.workspace.name || "Board";
    let clientRef: WebviewClient | undefined;
    const visSub = view.onDidChangeVisibility?.(() => { if (view.visible && clientRef) this.onClientVisible(clientRef); }); // ?.: the tests' stub views have no event
    clientRef = this.attach(view.webview, view, [visSub, disposeSub]);
  }

  openTab() {
    if (this.panel) return this.panel.reveal();
    const panel = vscode.window.createWebviewPanel(BoardView.tabType, "Entomatical", { viewColumn: vscode.ViewColumn.One, preserveFocus: false },
      { retainContextWhenHidden: true });
    this.adopt(panel);
  }

  async deserializeWebviewPanel(panel: vscode.WebviewPanel) {
    if (this.panel) return panel.dispose(); // only one board tab
    this.adopt(panel);
  }

  private adopt(panel: vscode.WebviewPanel) {
    this.panel = panel;
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, "media", "icon.svg");
    const disposeSub = panel.onDidDispose(() => { if (this.panel === panel) this.panel = undefined; });
    let clientRef: WebviewClient | undefined;
    const visSub = panel.onDidChangeViewState?.(() => { if (panel.visible && clientRef) this.onClientVisible(clientRef); });
    clientRef = this.attach(panel.webview, panel, [visSub, disposeSub]);
  }

  private profilesFor(board: Board, accountsKey: string) {
    const now = Date.now();
    if (this.cachedProfiles && this.cachedProfiles.accountsKey === accountsKey && now - this.cachedProfiles.at < 2_000) {
      return this.cachedProfiles.value;
    }
    const value = profileView(board);
    this.cachedProfiles = { accountsKey, at: now, value };
    return value;
  }

  private councilsFor(board: Board) {
    const now = Date.now();
    if (this.cachedCouncils && (this.watchedCouncils || now - this.cachedCouncils.at < 2_000)) {
      return this.cachedCouncils.value;
    }
    const value = councilView(board);
    this.cachedCouncils = { at: now, value };
    return value;
  }

  private instructionWarningsFor(board: Board) {
    const now = Date.now();
    if (this.cachedInstructionWarnings && this.cachedInstructionWarnings.repo === board.repo && now - this.cachedInstructionWarnings.at < 2_000) {
      return this.cachedInstructionWarnings.value;
    }
    const fn = mcpHealthMod()?.checkInstructionFileSizes;
    const value = typeof fn === "function" ? fn(board.repo) : [];
    this.cachedInstructionWarnings = { repo: board.repo, at: now, value };
    return value;
  }

  private dailyUsageFor(tasks: readonly Task[]) {
    const parts: string[] = [];
    for (const t of tasks) {
      const runs = t.usageRuns;
      if (!runs?.length) continue;
      let ended = 0;
      let lastStart = 0;
      let lastEnd = 0;
      let lastEndAt = 0;
      for (const r of runs) {
        if (!r) continue;
        if (typeof r.startedAt === "number" && r.startedAt > lastStart) lastStart = r.startedAt;
        if (typeof r.endedAt === "number" && Number.isFinite(r.endedAt)) {
          ended++;
          if (r.endedAt > lastEnd) lastEnd = r.endedAt;
        }
        if (typeof r.end?.at === "number" && r.end.at > lastEndAt) lastEndAt = r.end.at;
      }
      if (!ended) continue;
      parts.push(`${t.id}\0${t.title}\0${t.account ?? ""}\0${t.provider ?? ""}\0${runs.length}\0${ended}\0${lastStart}\0${lastEnd}\0${lastEndAt}`);
    }
    const sig = parts.join("\n");
    if (this.cachedDailyUsage && this.cachedDailyUsage.sig === sig) return this.cachedDailyUsage.value;
    const value = usageHistoryMod().dailyUsageRollup?.(tasks as Task[]);
    this.cachedDailyUsage = { sig, value };
    return value;
  }

  /** The board webview's message. Gates disabled cardParts(), strips internal fields, and stamps catalogRev + per-card _rev. */
  private boardMessage() {
    const board = this.board;
    const parts = cardParts();
    const showPrompts = !!parts.prompts;
    const showTimeline = !!parts.timeline;
    const showSubagents = !!parts.subagents;
    const showRunReport = !!parts.runReport;
    const showReview = !!parts.review;
    const showCheckFailure = !!parts.checkFailure;
    const showRuleComparison = !!parts.ruleComparison;
    const partsKey = Object.keys(parts).join(",");
    const boardCardRevFn = (board as unknown as { cardRev?: (id: string) => number } | undefined)?.cardRev;
    const partialReplyFn = (board as unknown as { partialReplyOf?: (t: Task) => { replyStatus?: string; reply?: string } | undefined } | undefined)?.partialReplyOf;
    let owner: boolean | undefined; // asked once, and only when a card could be reviewed: isOwner writes owner.json
    const liveIds = new Set<string>();
    const cards = board ? board.tasks.map((t) => {
      liveIds.add(t.id);
      const runModel = board.modelOf?.(t);
      const sessionModel = t.acpOptions?.find((option) => option.category === "model")?.currentValue || t.sentModel || runModel || t.model;

      let prompts: ReturnType<Board["prompts"]> | undefined;
      let partialReply: string | undefined;
      let replyStatus: string | undefined;
      if (showPrompts) {
        prompts = typeof board.prompts === "function" ? board.prompts(t) : [];
      } else if (typeof partialReplyFn === "function") {
        const p = partialReplyFn.call(board, t);
        if (p?.replyStatus === "partial") { partialReply = p.reply; replyStatus = "partial"; }
      } else if (t.status !== "done" && typeof board.prompts === "function") {
        const ps = board.prompts(t);
        const last = ps.length ? ps[ps.length - 1] : undefined;
        if (last?.replyStatus === "partial") { partialReply = last.reply; replyStatus = "partial"; }
      }

      const slimCompletion = t.completion?.commands?.length
        ? { commands: t.completion.commands }
        : undefined;

      const slimChecks = t.checks
        ? (showCheckFailure || !t.checks.failure ? t.checks : { ...t.checks, failure: { lines: [], tail: "" } })
        : undefined;
      const checkReceipt = t.checks?.run ? checksMod().summarizeCheckRun(t) : undefined;

      const slimPlan = t.plan && !t.approved ? t.plan : undefined;
      const doing = board.doingOf?.(t);
      const activity = board.activitySummaryOf?.(t);
      const lastEventAt = board.lastEventAt?.(t);
      const isResuming = resuming.has(t.id);
      const planReady = this.planReadyFor(board, t);
      const codexPanelControls = board.panelControlsCard?.(t) && (owner ??= board.isOwner?.() ?? false) || undefined;
      const codexEditorTurn = board.editorTurnOnly?.(t) && (owner ??= board.isOwner?.() ?? false) || undefined;
      const reply = board.lastReply?.(t);
      const cost = t.usageRuns?.length ? usageHistoryMod().taskCost?.(t.usageRuns) : undefined;
      const vaultStatus = t.vault ? finishMod().vaultStatus?.(t.vault) : undefined;

      const dto: Record<string, unknown> = {
        ...t,
        takenOver: undefined,
        prompt: showPrompts ? t.prompt : "",
        usageRuns: undefined,
        boardPrompts: undefined,
        plan: slimPlan,
        completion: slimCompletion,
        checks: slimChecks,
        checkReceipt,
        doneReview: undefined,
        doneReviewRun: undefined,
        spec: undefined, // an old card's Improve specification is not sent
        profileBlocked: t.profile ? board.profileProblem?.(t) : undefined,
        governed: undefined,
        governedView: board.governedViewOf?.(t),
        ...(showPrompts ? { prompts } : {}),
        ...(partialReply !== undefined ? { partialReply, replyStatus } : {}),
        ...(showSubagents && board.subagentsOf ? { subagents: board.subagentsOf(t) } : {}),
        reply,
        cost,
        waiting: board.waitingToStart?.(t) || undefined,
        readiness: board.readinessOf?.(t),
        queueWait: queueWait(board, t),
        doing,
        ...(showTimeline && board.timelineOf ? { timeline: board.timelineOf(t) } : {}),
        activity,
        run: board.runSummaryOf?.(t),
        controllerTitle: (t.watchedBy || t.openedBy) ? board.get?.((t.watchedBy || t.openedBy)!)?.title : undefined,
        repeating: board.repeatingOf?.(t),
        lastEventAt,
        resuming: isResuming,
        runModel,
        sessionModelLabel: sessionModel ? modelsMod().modelLabel(t.provider ?? "claude", sessionModel) : undefined,
        reviewable: false,
        ...(showRunReport && t.orchestrator && board.finalReply ? { finalReply: board.finalReply(t) } : {}),
        notInMain: board.notInMainOf?.(t),
        countsWork: board.countsWork?.(t) || undefined,
        delivers: board.deliverable?.(t) || undefined,
        idleBackground: board.idleBackground?.(t) || undefined,
        memoryOom: LINUX ? t.memoryOom : undefined,
        vaultStatus,
        codexPanelControls,
        codexEditorTurn,
        planReady,
        mcpHealth: board.mcpHealthOf?.(t),
      };

      const bRev = typeof boardCardRevFn === "function" ? boardCardRevFn.call(board, t.id) : undefined;
      const sigExtra = bRev !== undefined ? JSON.stringify({
        partsKey, resuming: dto.resuming, planReady: dto.planReady, codexPanelControls: dto.codexPanelControls,
        codexEditorTurn: dto.codexEditorTurn, doing: dto.doing, lastEventAt: dto.lastEventAt, partialReply: dto.partialReply,
        replyStatus: dto.replyStatus, reply: dto.reply, prompts: dto.prompts, subagents: dto.subagents,
        timeline: dto.timeline, finalReply: dto.finalReply, activity: dto.activity, vaultStatus: dto.vaultStatus,
        run: dto.run, governedView: dto.governedView, profileBlocked: dto.profileBlocked, waiting: dto.waiting,
        readiness: dto.readiness, queueWait: dto.queueWait, controllerTitle: dto.controllerTitle,
        repeating: dto.repeating, runModel: dto.runModel, sessionModelLabel: dto.sessionModelLabel,
        notInMain: dto.notInMain, countsWork: dto.countsWork, delivers: dto.delivers,
        idleBackground: dto.idleBackground, cost: dto.cost, mcpHealth: dto.mcpHealth, checkReceipt: dto.checkReceipt,
      }) : "";
      dto._rev = this.revForCard(t.id, bRev, dto, sigExtra);
      return dto;
    }) : [];
    for (const id of [...this.cardRevState.keys()]) if (!liveIds.has(id)) this.cardRevState.delete(id);

    const asana = asanaRegistered ? asanaBoardMod().asanaSnapshot() : undefined;
    const obsidian = obsidianRegistered ? obsidianBoardMod().obsidianSnapshot() : undefined;
    const githubRaw = githubBoard?.viewState?.();
    const boardAccounts = board?.accountList ? board.accountList() : [];
    const accountsKey = boardAccounts.map((a) => `${a.name}\0${a.provider ?? ""}\0${a.configDir ?? ""}`).join("\n");
    const pPanels = board ? providerPanels() : undefined;
    const cModels = board ? (codexMod().codexModels?.() ?? []) : [];
    const cChoices = board ? (modelsMod().claudeChoices?.() ?? []) : [];
    const profiles = board ? this.profilesFor(board, accountsKey) : undefined;
    const councils = board ? this.councilsFor(board) : undefined;
    const archived = board?.archivedRuns?.();
    const grokModels = board ? (board.grokModelIds?.() ?? {}) : undefined;
    const grokEfforts = board ? (board.grokEfforts?.() ?? {}) : undefined;
    const agyModels = board && typeof acpMod().antigravityChoices === "function" ? acpMod().antigravityChoices() : undefined;
    const agyListed = board && typeof acpMod().antigravityListed === "function" ? acpMod().antigravityListed() : undefined;
    const agyEfforts = board && typeof acpMod().antigravityGrouped === "function"
      ? Object.fromEntries(acpMod().antigravityGrouped().map((m) => [m.id, m.efforts]))
      : undefined;
    const agyOrchestrator = board && typeof acpMod().antigravityOrchestratorOptions === "function"
      ? acpMod().antigravityOrchestratorOptions()
      : undefined;
    const asanaOut = asana && { project: asana.project, generation: asana.generation, projectName: asana.projectName, error: asana.error, truncated: asana.truncated,
      tasks: asana.tasks.map((t) => ({ gid: t.gid, name: t.name })) };
    const obsidianOut = obsidian && { folderName: path.basename(obsidian.folder) || obsidian.folder,
      notes: obsidian.notes, truncated: obsidian.truncated, error: obsidian.error };
    const githubOut = githubRaw && {
      available: githubRaw.available,
      ...(githubRaw.repo ? { repo: { nameWithOwner: githubRaw.repo.nameWithOwner, url: githubRaw.repo.url, defaultBranch: githubRaw.repo.defaultBranch } } : {}),
      issues: githubRaw.issues.map((i) => ({ number: i.number, title: i.title, url: i.url })),
      ...(githubRaw.error ? { error: githubRaw.error } : {}),
      ...(githubRaw.errorKind ? { errorKind: githubRaw.errorKind } : {}),
      loading: githubRaw.loading,
    };

    const catalogSig = JSON.stringify([
      board?.repo ?? "",
      asana?.project, asana?.generation, asana?.error,
      obsidian?.folder, obsidian?.notes.length, obsidian?.error,
      githubRaw?.refreshGen, githubRaw?.loading, githubRaw?.error, githubRaw?.issues.length,
      cModels.length, cChoices.length,
      archived?.length, archived?.[0]?.key,
      profiles ? profiles.entries.length : -1,
      councils ? councils.entries.length : -1,
      agyListed?.join(",") ?? "",
      grokModels ? Object.keys(grokModels).length : 0,
    ]);
    if (catalogSig !== this.lastCatalogSig) {
      this.lastCatalogSig = catalogSig;
      this.catalogRev++;
    }

    return {
      type: "state",
      catalogRev: this.catalogRev,
      accountRows: accountsMod().accountRows?.() ?? [],
      ...localTimeMod().hostClock?.(),
      autoStart: vscode.workspace.getConfiguration("entomatical").get<boolean>("autoStart", true), // off: the Haiku title tickbox has nothing to do
      cards: parts, // F130: which optional parts each card draws
      look: boardLook(), // entomatical.theme: how the board lays out its cards
      metaLordLook: metaLordLook(), // entomatical.metaLord.look: crown | drawer | dock
      // entomatical.agentColors.*: custom provider colours (empty keys use board.css defaults, or the colour preset's, F178)
      agentColors: { ...(appearanceMod().presetAgentColors?.(readSetting, colorThemeKind()) ?? {}), ...agentColors() },
      usageMeter: usageMeterSettings(), // entomatical.usageMeter.*: traffic-light thresholds (75/85) and optional bar colours
      appearance: appearanceMod().resolveAppearance?.(readSetting, colorThemeKind()), // F178: entomatical.appearance.* and the colour groups
      // F140: the new-task menus start on these; with entomatical.newTask.rememberLastUsed off, on the defaults.
      lastUsed: vscode.workspace.getConfiguration("entomatical").get<boolean>("newTask.rememberLastUsed", true) ? workspaceMemo?.get(LAST_USED_KEY) : undefined,
      activeAccount: claudeDefaultName(),
      dictation: WIN || LINUX ? "Dictate into this box using the selected speech provider" : false,
      contextSource: obsidianRegistered ? obsidianBoardMod().contextSource() : activeContextSource(),
      asana: asanaOut,
      obsidian: obsidianOut,
      github: githubOut,
      ...(board
        ? {
            tasks: cards,
            dailyUsage: this.dailyUsageFor(board.tasks),
            orchestratorEnabled: board.orchestratorEnabled(),
            deliverEveryTurns: board.deliverEveryTurns(), // the card's "Not in main folder yet" mouse-over counts down to it
            archived, // the Done footer's Archived runs (F75)
            planningPrompt: plannerPrompt(board), // Plan first's preview (F99); the webview fills {{task}} as the user types
            live: board.live(),
            own: board.own(),
            firstTurn: board.firstTurn(), // Codex first turns in the background expose Stop.
            panelFirstTurn: board.panelFirstTurn(),
            accounts: boardAccounts.map((a) => a.name),
            profiles, // phase 2: absent until a profile file exists
            councils, // phase 5: absent until workflows/councils.json exists
            instructionWarnings: this.instructionWarningsFor(board),
            externalProviders: Object.fromEntries(accountsMod().externalProviderAccounts().map((a) => [a.name, a.provider])),
            // F131: the providers whose ordinary cards open in an extension panel in this window, each with that panel's name; the
            // form then leaves Card terminal free for them.
            providerPanels: Object.fromEntries((["grok", "antigravity"] as const).filter((p) => !!pPanels?.[p]).map((p) => [p, pPanels![p]!.name])),
            nativePanels: { claude: !!vscode.extensions?.getExtension?.(CLAUDE_EXTENSION), codex: !!board.codexEditor?.() && !(typeof codexMod().codexWsl === "function" && codexMod().codexWsl()) },
            // What each Grok or Antigravity account's agent last advertised: the board has no fixed list of their models. Absent until a session of it opened.
            acpCatalogs: acpCatalogsOf(board),
            // A Codex account's model and effort menus list what the CLI offers it.
            codex: { accounts: codexMod().codexAccounts().map((a) => a.name), models: cModels.map((m) => ({ ...m, label: modelsMod().modelLabel("codex", m.model) })),
              short: modelsMod().shortNames("codex", cModels.filter((m) => !m.hidden).map((m) => m.model)).map((n) => ({ ...n, label: modelsMod().modelLabel("codex", n.id) })) },
            claudeModels: cChoices.map((c) => [c.value, c.label]),
            claudeEfforts: Object.fromEntries(cChoices.map((c) => [c.value, c.efforts])),
            claudeListed: modelsMod().claudeListedModels().length > 0, // kept for webview test fixtures
            claudeIds: Object.fromEntries(cChoices.map((c) => [c.id, c.value])),
            grokModels,
            grokEfforts,
            defaultModels: board.defaultModels?.() ?? {},
            // Canonical usage limits (account-wide and per-model across all providers, FR-26).
            limits: board.limitsState?.() ?? {},
            antigravityModels: agyModels,
            antigravityEfforts: agyEfforts,
            antigravityListed: agyListed,
            antigravityOrchestrator: agyOrchestrator,
            helperModels: helperModels(),
            // F102: each helper button's right-click pick; an action left out runs on its defaults.
            actionPicks: currentActionPicks(),
            metaLord: (() => {
              const cfg = board.metaLordConfig();
              const card = board.metaLordCard();
              const liveIds = new Set(board.live());
              const cardCoverage: Record<string, string> = {};
              const runParents = new Set(board.tasks.map((t) => t.openedBy).filter(Boolean));
              const log = board.metaLordLog(30);
              const account = board.resolveAccount?.(cfg.account, cfg.model, cfg.provider);
              const nextSupervisor = {
                provider: account ? account.provider ?? "claude" : cfg.provider,
                account: account?.name ?? cfg.account,
                model: cfg.model,
                effort: cfg.effort,
                accountAvailable: !!account,
              };
              const sessionEvents = card?.sessionId ? board.events?.(card.id) ?? [] : [];
              const reportedModel = sessionEvents.findLast((ev) => ev.session_id === card?.sessionId && !ev.agent_id
                && typeof ev.model === "string")?.model;
              const effortEvent = sessionEvents.findLast((ev) => ev.session_id === card?.sessionId && !ev.agent_id
                && (typeof ev.effort === "string" || typeof ev.effort_level === "string"));
              const model = card?.acpOptions?.find((option) => option.category === "model")?.currentValue
                || (typeof reportedModel === "string" ? reportedModel : undefined) || card?.sentModel;
              const effort = card?.acpOptions?.find((option) => option.category === "thought_level")?.currentValue
                || effortEvent?.effort || effortEvent?.effort_level;
              const supervisor = card && {
                provider: card.provider ?? "claude", account: card.account, model, effort: typeof effort === "string" ? effort : undefined,
                cardModel: board.modelOf?.(card) ?? card.model, cardEffort: card.effort, hasSession: !!card.sessionId,
                fallback: log.find((e) => e.cardId === card.id && e.summary.startsWith("Switched Meta Lord brain from ")
                  && card.account && e.summary.endsWith(` to ${card.account} (usage limit)`))?.summary,
              };
              let watchedCount = 0;
              for (const t of board.tasks) {
                if (t.metaLord || t.cancelled || t.status === "done") continue;
                let reason: string | undefined;
                if (t.metaLordMuted) reason = "muted";
                else if (t.metaLordUserStopped || t.repeatStop) reason = "stopped";
                else if (!cfg.includeGoverned && (orchestratorMod().governedRootOf(t, board.tasks)
                  || (runParents.has(t.id) && orchestratorMod().governedBelow(t, board.tasks)))) reason = "governed";
                else if (board.completing.has(t.id)) reason = "completing";
                else if (t.metaLordReopenedAt && t.status === "review") reason = "reopened";
                else if (t.merged && !t.worktree) reason = "landed";
                else if (t.metaLordState?.parkedKey) reason = t.metaLordState.parkReason ?? "parked";
                else if (t.metaLordDelivery?.state === "failed") reason = "delivery-failed";
                else if (t.metaLordRetry?.exhausted && cfg.maxRoundsPerCard > 0) reason = "retry-limit";
                else if (t.metaLordDelivery && ["queued", "sending", "sent"].includes(t.metaLordDelivery.state)) reason = "awaiting-delivery";
                else if (t.waitsForReset && t.waitsForReset.at > Date.now()) reason = "usage-reset";
                else if (t.dependsOn?.some((id) => {
                  const dependency = board.get(id);
                  return !dependency || dependency.status !== "done" || dependency.cancelled || dependency.discarded;
                })) reason = "dependency";
                else if (t.status === "needs-input") reason = "provider-prompt";
                else if (t.status === "queued") reason = "unstarted";
                if (reason) cardCoverage[t.id] = reason;
                else if (cfg.enabled && !cfg.paused) watchedCount++;
              }
              const dt = board.metaLordDeferredTests();
              return {
                config: cfg,
                cardId: card?.id ?? null,
                cardStatus: card?.status ?? null,
                live: !!(card && liveIds.has(card.id)),
                online: !!(card && !card.launchError && !card.cancelled && (liveIds.has(card.id) || ((card.status === "review" || card.status === "queued") && !card.repeatStop))),
                starting: !!(card && board.isStarting(card.id)),
                supervisor,
                nextSupervisor,
                councilRouteUnavailable: (require("./metalord") as typeof import("./metalord")).councilRouteUnavailable,
                workspaceName: board.repo ? path.basename(board.repo) : undefined,
                brainLimit: !!(card && board.taskLimit?.(card)),
                watchedCount,
                cardCoverage,
                log,
                metrics: (require("./metalord-metrics") as typeof import("./metalord-metrics")).summarizeMetaLordLog(log, board.tasks),
                deferredTests: { count: dt.entries.length, threshold: cfg.deferredTestThreshold, entries: dt.entries },
                activeFinishes: [...board.completing.entries()].map(([id, verb]) => ({ id, title: board.get(id)?.title ?? id, verb })),
              };
            })(),
          }
        : { tasks: [], live: [], own: [], accounts: [], codex: { accounts: [], models: [] }, setup: true, error: `Entomatical needs a saved workspace with a git repository folder. ${setupMissing.join(" ")} Set up does it and reopens the window.` }),
    };
  }

  private attach(webview: vscode.Webview, host: { onDidDispose: vscode.Event<void>; readonly visible: boolean }, extraSubs: (vscode.Disposable | undefined)[] = []): WebviewClient {
    const helpers = new Map<string, AbortController>();
    const receipts = new Map<string, HelperReceipt>(); // requestId -> its receipt, for Apply/Keep/Restore and provenance
    const RECEIPTS_CAP = 100;
    const rememberReceipt = (requestId: string, receipt: HelperReceipt) => {
      receipts.delete(requestId);
      receipts.set(requestId, receipt);
      while (receipts.size > RECEIPTS_CAP) {
        const oldest = receipts.keys().next().value;
        if (oldest === undefined) break;
        receipts.delete(oldest);
      }
    };
    const boardKey = ++this.boards;
    const media = vscode.Uri.joinPath(this.extensionUri, "media");
    const xterm = vscode.Uri.joinPath(this.extensionUri, "node_modules", "@xterm", "xterm");
    const fitAddon = vscode.Uri.joinPath(this.extensionUri, "node_modules", "@xterm", "addon-fit");
    webview.options = { enableScripts: true, localResourceRoots: [media, xterm, fitAddon] };
    // Nonce CSP pattern from salam/claudine src/providers/KanbanViewProvider.ts (commit c6cbb01d, MIT).
    const nonce = cryptoMod().randomBytes(16).toString("hex");
    const uri = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(media, ...f.split("/")));
    const own = boardFiles();
    // BOARD_CSP lets style attributes through for the card terminals' colours (cardTerminal.ts).
    // The board's own styles sit where board.css alone sat, before plan-setup.css; its own scripts come last, in the manifest's order.
    webview.html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${cardTerminalMod().BOARD_CSP(webview.cspSource, nonce)}">
<link rel="stylesheet" href="${webview.asWebviewUri(vscode.Uri.joinPath(xterm, "css", "xterm.css"))}">
${own.styles.map((f) => `<link rel="stylesheet" href="${uri(f)}">`).join("")}<link rel="stylesheet" href="${uri("plan-setup.css")}"></head>
<body><script nonce="${nonce}" src="${webview.asWebviewUri(vscode.Uri.joinPath(xterm, "lib", "xterm.js"))}"></script><script nonce="${nonce}" src="${webview.asWebviewUri(vscode.Uri.joinPath(fitAddon, "lib", "addon-fit.js"))}"></script><script nonce="${nonce}" src="${uri("card-terminal.js")}"></script><script nonce="${nonce}" src="${uri("usage.js")}"></script><script nonce="${nonce}" src="${uri("copy-select.js")}"></script><script nonce="${nonce}" src="${uri("plan-graph.js")}"></script><script nonce="${nonce}" src="${uri("plan-presets.js")}"></script><script nonce="${nonce}" src="${uri("plan-setup.js")}"></script>${own.scripts.map((f) => `<script nonce="${nonce}" src="${uri(f)}"></script>`).join("")}</body></html>`;

    const board = this.board;
    // The build reads each card's transcripts on the extension host's thread: the timer and VS Code's events go through repost's
    // coalescing; post, after this webview's own message, builds at once and sends to every visible board webview.
    const post = () => this.refresh.now();
    const terminals = (board as unknown as { cardTerminals?: {
      onData: (listener: (event: { id: string; generation: string; data: string }) => void) => vscode.Disposable;
      onState: (listener: (event: { id: string; retired?: boolean }) => void) => vscode.Disposable;
      attach: (id: string) => object | undefined;
      input: (id: string, generation: string, data: string, user?: boolean) => void;
      resize: (id: string, generation: string, cols: number, rows: number) => void;
    } } | undefined)?.cardTerminals;

    const share: WebviewClient = {
      send: (message: object) => void webview.postMessage(message),
      visible: () => host.visible !== false, // unset only in the tests' stubs
      missedFull: false,
      missedAccounts: false,
      terminalDirty: new Set<string>(),
      lastSentRev: 0,
      lastSentOrder: [],
      lastSentCardRevs: new Map<string, number>(),
      lastSentMeta: new Map<string, string>(),
      resyncTerminals: () => {
        if (!terminals || !share.terminalDirty.size) return;
        for (const id of [...share.terminalDirty]) {
          share.terminalDirty.delete(id);
          if (!board?.get(id)) continue;
          try {
            const snap = terminals.attach(id);
            void webview.postMessage({ type: "terminalState", ...(snap ?? { id, state: "unavailable" }) });
          } catch { /* board ownership or terminal ended */ }
        }
      },
    };
    this.posts.add(share);
    if (this.posts.size === 1) this.startShared();

    const subs: (vscode.Disposable | undefined)[] = [
      ...extraSubs,
      terminals?.onData((event) => {
        if (!share.visible()) {
          share.terminalDirty.add(event.id);
          return;
        }
        void webview.postMessage({ type: "terminalData", ...event });
      }),
      terminals?.onState((event) => {
        if (!share.visible()) {
          if (!event.retired) share.terminalDirty.add(event.id);
          return;
        }
        void webview.postMessage({ type: "terminalState", ...event });
      }),
      board?.onCardFocus?.((event) => void webview.postMessage({ type: "terminalFocus", ...event })),
    ];
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      this.attachments.delete(cleanup);
      this.posts.delete(share);
      share.terminalDirty.clear();
      if (this.posts.size === 0) this.stopShared();
      helperTabs?.releaseBoard(boardKey);
      for (const controller of helpers.values()) { controller.abort(); allHelpers.delete(controller); }
      helpers.clear();
      receipts.clear();
      for (const s of subs) s?.dispose?.();
      subs.length = 0;
      endDictation(webview);
      if (this.search?.webview === webview) this.search.box.hide(); // its board is gone
    };
    this.attachments.add(cleanup);
    subs.push(host.onDidDispose(cleanup));
    let selectedPlan: SelectedPlan | undefined;
    let selectionId = "";
    let preview: { revision: number; draft: string; fingerprint: string; approval?: import("./plan-contract").PlanApproval } | undefined;
    let partialPlan: { sourceHash: string; ids: string[] } | undefined;
    let startingPlan = false;
    subs.push(webview.onDidReceiveMessage(async (m) => {
      if (m.type === "copyText") { try { copyTextMod().copyText(m.text); } catch { /* */ } return; } // F142 copy on select
      if (startingPlan && (m.type === "cancelPlan" || m.type === "runPlan" || m.type === "loadHandoff")) return;
      if (m.type === "setUpWorkspace") {
        const ws = workspaceSetupMod();
        const opts = typeof m.visibility === "string" || typeof m.repoSystem === "string"
          ? {
              ...(typeof m.visibility === "string" ? { visibility: ws.normalizeRepoVisibility(m.visibility) } : {}),
              ...(typeof m.repoSystem === "string" ? { repoSystem: ws.normalizeRepoSystem(m.repoSystem) } : {}),
              remoteUrl: ws.sanitizeRemoteUrl(m.remoteUrl),
            }
          : undefined;
        return void vscode.commands.executeCommand("entomatical.setUpWorkspace", opts); // F126
      }
      if (m.type === "chooseTheme") { void vscode.commands.executeCommand("entomatical.chooseTheme"); return; } // the board's Theme button
      // Lanes's search box, VS Code's own (openSearch): the board's answer to Search cards, what the board changed, and its Escape.
      if (m.type === "searchCards") { this.openSearch(webview, m); return; }
      if (m.type === "searchState") { this.syncSearch(webview, m); return; }
      if (m.type === "searchClose") { if (this.search?.webview === webview) this.search.box.hide(); return; }
      if (m.type === "openSettings") {
        if (typeof m.topic === "string" && /^[\w.-]+$/.test(m.topic)) void vscode.commands.executeCommand("workbench.action.openSettings", `entomatical.${m.topic}`);
        else void vscode.commands.executeCommand("entomatical.openSettings");
        return;
      } // the board's Settings button
      if (m.type === "requestFullState") {
        share.lastSentRev = 0;
        share.lastSentCardRevs.clear();
        share.lastSentOrder = [];
        share.lastSentMeta.clear();
        this.sendFullTo(share);
        return;
      }
      if (m.type === "loadHandoff") {
        // Load handoff (F101): pick a handoff doc and put its text, under a marker line naming it, in the prompt box. It starts nothing.
        if (!board) return;
        let file: string | undefined;
        try { file = await pickHandoff(board.repo); }
        catch (e) { void vscode.window.showErrorMessage(`Load handoff failed: ${e instanceof Error ? e.message : String(e)}`); return; }
        if (!file) return;
        let text: string;
        try { text = fs.readFileSync(file, "utf8"); }
        catch (e) { void vscode.window.showErrorMessage(`Load handoff could not read ${file}: ${(e as Error).message}`); return; }
        void webview.postMessage({ insertPrompt: handoffsMod().handoffPrompt(file, text) });
        return;
      }
      if (m.type === "promptButton") {
        // F180: Fix, Build, Review or Investigate. The box's words, or a pick from this workspace when it is empty, become a full prompt
        // with the context the board can read without a model (src/prompt-buttons.ts). It lands in the box; nothing starts.
        // What was only found by matching words is held back until one small model call has said which of it bears on the request
        // (checkPromptLeads); with entomatical.prompts.checkLeads off it goes in at once, unchecked.
        const pb = promptButtonsMod(), kind = pb.promptKind(m.kind);
        if (!board || !kind) return;
        try {
          const ctx = { repo: board.repo, dir: board.dir, tasks: board.tasks, cli: path.join(os.homedir(), ".entomatical", "board.js") };
          const draft = typeof m.draft === "string" ? m.draft : "";
          let subject: import("./prompt-buttons").Subject | undefined = m.subject && typeof m.subject.text === "string" ? m.subject : draft.trim() ? { text: draft.trim() } : undefined;
          subject ??= await pickPromptSubject(kind, pb.subjectChoices(ctx, kind));
          if (!subject?.text.trim()) return;
          const started = Date.now(), built = pb.buildPrompt(ctx, kind, subject), previous = typeof m.previous === "string" ? m.previous : draft;
          const check = vscode.workspace.getConfiguration("entomatical").get<boolean>("prompts.checkLeads", true) ? pb.leadCheck(ctx, kind, subject) : undefined;
          if (check) {
            const sure = built.parts.filter((p) => !p.guess), token = cryptoMod().randomUUID();
            void webview.postMessage({ builtPrompt: { ...built, parts: sure, text: pb.promptText(built.instruction, sure), ms: Date.now() - started, previous, checking: { token, by: pb.leadCheckModel().name } } });
            void checkPromptLeads(board, webview, token, check, built.parts.filter((p) => p.guess), m.account);
          } else void webview.postMessage({ builtPrompt: { ...built, ms: Date.now() - started, previous } });
        } catch (e) { void vscode.window.showErrorMessage(`Entomatical: could not write the ${kind} prompt: ${e instanceof Error ? e.message : String(e)}`); }
        return;
      }
      if (m.type === "attach" || m.type === "attachData") {
        if (!board || typeof m.target !== "string") return;
        try {
          let files: string[], notes: string[] = [];
          const att = attachmentsMod();
          if (m.type === "attach") {
            const picked = await vscode.window.showOpenDialog({ canSelectMany: true, canSelectFiles: true, canSelectFolders: false, openLabel: "Attach", title: "Attach files to the prompt", defaultUri: vscode.Uri.file(board.repo) });
            files = (picked ?? []).map((u) => u.fsPath);
          } else ({ files, notes } = att.saveAttachments(board.dir, m.files, m.tooLarge));
          if (notes.length) void vscode.window.showWarningMessage(`Entomatical: ${notes.join(" ")}`);
          if (files.length) {
            const targetId = m.target === "new" ? "" : m.target.replace(/^(?:follow[-_]?up|card|task):/i, "");
            const targetTask = targetId ? board.get(targetId) : undefined;
            const rawText = att.attachmentText(files);
            const attachedText = targetTask?.provider === "codex"
              ? att.translateAttachmentText(rawText, (p) => codexMod().toCodexPath(p))
              : rawText;
            void webview.postMessage({ attached: { target: m.target, text: attachedText } });
          }
        } catch (e) { void vscode.window.showErrorMessage(`Entomatical: could not attach: ${e instanceof Error ? e.message : String(e)}`); }
        return;
      }
      if (m.type === "terminalAttach" || m.type === "terminalInput" || m.type === "terminalResize") {
        if (!terminals || typeof m.id !== "string" || !board?.get(m.id)) return;
        try {
          if (m.type === "terminalAttach") {
            share.terminalDirty.delete(m.id);
            void webview.postMessage({ type: "terminalState", ...(terminals.attach(m.id) ?? { id: m.id, state: "unavailable" }) });
          } else if (typeof m.generation === "string") {
            if (m.type === "terminalInput" && typeof m.data === "string") terminals.input(m.id, m.generation, m.data, m.user !== false); // user: false = xterm's own reply to a terminal query, not the user (F89)
            else if (m.type === "terminalResize" && Number.isInteger(m.cols) && Number.isInteger(m.rows)) terminals.resize(m.id, m.generation, m.cols, m.rows);
          }
        } catch (e) {
          const error = e instanceof Error ? e.message : String(e);
          if (m.type === "terminalAttach") void webview.postMessage({ type: "terminalState", id: m.id, state: "unavailable", error });
          else void vscode.window.showErrorMessage(`Entomatical terminal: ${error}`);
        }
        return;
      }
      if (m.type === "syncModels") {
        const provider = m.provider as ModelProvider;
        if (!["claude", "codex", "grok", "antigravity"].includes(provider)) return;
        try {
          const report = await modelSyncMod().syncModelsReport(provider, state);
          if (report.status === "failed") void vscode.window.showErrorMessage(report.message);
          else if (report.status === "partial" || report.status === "signed-out" || report.status === "no-profiles") void vscode.window.showWarningMessage(report.message);
          else void vscode.window.showInformationMessage(report.message);
        } catch (e) { void vscode.window.showErrorMessage(`Entomatical: ${e instanceof Error ? e.message : String(e)}`); }
        this.bumpCatalog();
        board?.refresh(); post(); return;
      }
      if (m.type === "dictate") {
        if (board) await dictateDirect(board, webview, m).catch((e) => vscode.window.showErrorMessage(`Entomatical: ${e instanceof Error ? e.message : String(e)}`));
        return;
      }
      // Add task took the box while this board's Mic ran: that dictation ends with no more text (media/board.js submitTask).
      if (m.type === "dictateCancel") { if (dictation?.owner === webview) void endDictation(); return; }
      if (m.type === "ready") {
        this.readyWebviews.add(webview);
        if (this.pendingSettings === webview || (this.pendingSettings === "sidebar" && this.view?.webview === webview)) {
          this.pendingSettings = undefined;
          void webview.postMessage({ boardAction: "metaLordSettings" });
        }
        // A reloaded webview has marked its running helpers interrupted, so their calls are stopped too (F19-3 in session 3482f4's review).
        for (const controller of helpers.values()) { controller.abort(); allHelpers.delete(controller); }
        helpers.clear();
        if (this.search?.webview === webview) void webview.postMessage({ boardSearch: { query: this.search.box.value } }); // the search box outlived the reload
        share.lastSentRev = 0;
        share.lastSentCardRevs.clear();
        share.lastSentOrder = [];
        share.lastSentMeta.clear();
        if (m.planSetupOpen === true) void vscode.window.showInformationMessage("Plan setup closed on reload. Use “Run a plan…” to choose the plan again.");
        return post();
      }
      if (m.type === "contextSource") {
        try {
          if (m.source === "asana") await vscode.commands.executeCommand("entomatical.asanaProject");
          else if (m.source === "obsidian") await vscode.commands.executeCommand("entomatical.obsidianFolder");
          else if (m.source === "github") {
            await vscode.workspace.getConfiguration("entomatical", vscode.workspace.workspaceFolders?.[0]?.uri).update("contextSource", "github", vscode.ConfigurationTarget.Workspace);
            if (board) void refreshGithub(board.repo);
          }
          else if (m.source === "none") await vscode.workspace.getConfiguration("entomatical", vscode.workspace.workspaceFolders?.[0]?.uri).update("contextSource", "none", vscode.ConfigurationTarget.Workspace);
          else await vscode.commands.executeCommand("entomatical.contextSource");
        }
        catch (e) { void vscode.window.showErrorMessage(`Entomatical: ${e instanceof Error ? e.message : String(e)}`); }
        return post();
      }
      if (m.type === "githubRefresh") {
        if (board) await refreshGithub(board.repo).catch((e) => vscode.window.showErrorMessage(`Entomatical: ${e instanceof Error ? e.message : String(e)}`));
        return post();
      }
      if (m.type === "setActionPick") {
        // F102 / UI-H11: each action persists to its own key so concurrent windows never erase each other, and state updates only after write succeeds.
        try {
          const ap = actionPicksMod();
          if (state && typeof state.update === "function") actionPicks = await ap.saveActionPick(state, m.action, m.pick);
          else {
            const { action, pick } = ap.cleanPick(m.action, m.pick);
            const next = { ...actionPicks };
            if (pick) next[action] = pick; else delete next[action];
            actionPicks = next;
          }
        } catch (e) { void vscode.window.showErrorMessage(`Entomatical: ${e instanceof Error ? e.message : String(e)}`); }
        return post();
      }
      if (m.type === "cancelHelper") { helpers.get(m.requestId)?.abort(); return; }
      if (m.type === "showHelper") { if (typeof m.requestId === "string") helperTabs?.show(m.requestId); return; }
      if (m.type === "helperDecision") {
        // Apply pins the proposal's Done when with its prompt, Restore and Remove Done when unpin it: only a pinned one can reach a card.
        try {
          if (board && typeof m.requestId === "string" && (m.action === "apply" || m.action === "restore" || m.action === "unpin")) markDoneBinding(board.dir, m.requestId, { applied: m.action === "apply" });
          const file = typeof m.requestId === "string" ? receipts.get(m.requestId)?.file : undefined;
          if (file && (m.action === "apply" || m.action === "keep" || m.action === "restore")) helperReceiptMod().recordDecision(file, m.action);
        } catch (e) { console.error("Entomatical: helperDecision", e instanceof Error ? e.message : e); }
        return;
      }
      if (m.type === "showDiff") {
        // VS Code's own diff editor, from two read-only untitled documents (item 2.5).
        if (typeof m.before !== "string" || typeof m.after !== "string") return;
        // Read-only documents, so closing the diff asks nothing (item 10 of session 3482f4's second review).
        try {
          ensureReadOnlyDocs();
          const { readOnlyUri } = readonlyDocsMod();
          await vscode.commands.executeCommand("vscode.diff", readOnlyUri("your draft.md", m.before), readOnlyUri("proposal.md", m.after),
            typeof m.title === "string" ? m.title : "Your draft ↔ proposal", { preview: true });
        } catch (e) { void vscode.window.showErrorMessage(`Entomatical: ${e instanceof Error ? e.message : String(e)}`); }
        return;
      }
      // the user, 4 Nov 2026: Refine draft runs visibly, in its own editor tab beside the board, which
      // stays usable meanwhile. The tab streams each model's thinking and answer. Results still go back to the board's draft box below.
      const helperTab = (kind: HelperKind, controller: AbortController, detail: string) => {
        const target = typeof m.id === "string" && m.id ? m.id : "new";
        return tabs().start(`${boardKey}:${target}:${kind}`, {
          requestId: m.requestId, kind, target, detail, cancel: () => controller.abort(),
          title: helperTabMod().helperTitle(kind, board?.tasks.find((t) => t.id === target)?.title),
          draft: typeof m.draft === "string" ? m.draft : "", answers: typeof m.answers === "string" ? m.answers : "" }, boardKey);
      };
      const policyFor = (claudeNames: string[], action: "refine") => { try {
        return textActionsMod().helperPolicy(pickedAccount(board, action, m.account), claudeNames, { accounts: codexMod().codexAccounts().map(a => a.name), models: codexMod().codexModels() }, acpHelperAccounts(board), currentActionPicks()[action]); }
        catch (e) { return { error: e instanceof Error ? e.message : String(e) }; } };
      const detailOf = (p: ReturnType<typeof policyFor>) => ("error" in p ? String(m.account ?? "") : isAcpProvider(p.provider) ? `Uses the agent's default model · ${p.account}` : `${p.model} · ${p.effort} effort · ${p.account}`);
      if (m.type === "refine") {
        if (!board || typeof m.requestId !== "string" || helpers.has(m.requestId)) return;
        const controller = new AbortController(); helpers.set(m.requestId, controller); allHelpers.add(controller);
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 600_000);
        timer.unref?.();
        const target = "new";
        let tab: ReturnType<typeof helperTab> | undefined;
        try {
          const policy = policyFor(boardMod().accounts().map(a => a.name), "refine");
          tab = helperTab("refine", controller, detailOf(policy));
          if ("error" in policy) throw new Error(policy.error);
          const { model, effort } = policy;
          tab.line(`Model: ${policy.source}.`);
          const { configDir, via, fallback } = helperRoute(board, policy.account, policy.provider);
          const context = refineContextMod().refinementContext(board.repo);
          tab.line(`Project context gathered (${context.length} characters).`);
          const boxText = typeof m.draft === "string" ? m.draft : "", handoff = handoffsMod().detectHandoff(boxText);
          if (handoff) {
            tab.line(`Handoff detected: writing a task prompt from ${handoff.name} (${handoff.path}).`);
            void webview.postMessage({ refinementMode: { requestId: m.requestId, target, handoff: handoff.name } });
          }
          const inventory = jobsMod().projectInventory(board.repo), draftText = handoff ? handoff.draft : boxText;
          const lintMod = promptLintMod();
          const instructionLint = lintMod.lintInstructionFiles(board.repo);
          for (const f of [...lintMod.lintText(handoff ? handoff.text : draftText, inventory), ...instructionLint]) tab.line(`Check the draft: ${f.message} (${f.text})`);
          pruneHelpers(board.dir);
          const dir = refineDir(board.dir, m.requestId);
          fs.mkdirSync(path.dirname(dir), { recursive: true });
          fs.mkdirSync(dir); // a repeated request cannot overwrite an earlier run
          const result = await textActionsMod().generateText(dir, "refine", draftText, configDir, model,
            typeof m.answers === "string" ? m.answers : "", controller.signal, effort, via, fallback, context, tab,
            executorLine(board, m), handoff ? { path: handoff.path, text: handoff.text } : undefined);
          if (result.note) { useFallbackAccount(result.configDir ?? "", configDir, result.note); tab.line(result.note); }
          if (result.receipt) rememberReceipt(m.requestId, { kind: "refine", file: result.receipt });
          const lint = result.value.kind === "revision" ? [...lintMod.lintProposal(handoff ? handoff.text : draftText, result.value.revision, inventory), ...instructionLint] : instructionLint;
          const ht = helperTabMod();
          const view = ht.refineView(result.value);
          const used = ht.usageNote(result.usage);
          tab.finish({ ...view, notes: [...(handoff ? [`Task prompt for a new session, from the handoff ${handoff.path}.`] : []), ...lint.map((f) => `Check: ${f.message} (${f.text})`), ...view.notes,
            ...(used ? [used] : [])] }, result.model);
          void webview.postMessage({ refinement: { requestId: m.requestId, target, original: m.draft, ...result.value, lint, model: result.model, effort, ...(handoff ? { handoff: handoff.name } : {}) } });
        } catch (e) {
          const message = timedOut ? "Stopped after ten minutes without an answer." : e instanceof Error ? e.message : String(e);
          tab?.fail(message, controller.signal.aborted && !timedOut);
          void webview.postMessage({ refinement: { requestId: m.requestId, target, error: message } });
        }
        finally { clearTimeout(timer); helpers.delete(m.requestId); allHelpers.delete(controller); }
        return;
      }
      try {
        if (m.type === "cancelPlan") { selectedPlan = undefined; selectionId = ""; preview = undefined; return; }
        if (m.type === "runPlan") {
          const picked = await selectPlan(board, m);
          if (picked) { selectedPlan = picked; selectionId = cryptoMod().randomUUID(); preview = undefined; void webview.postMessage({ selectedPlan: { selectionId, label: picked.label, file: picked.file.rel, raw: picked.raw } }); }
          return;
        }
        if (m.type === "getPlanPresets" || m.type === "savePlanPreset" || m.type === "renamePlanPreset" || m.type === "deletePlanPreset") {
          if (!selectedPlan || m.selectionId !== selectionId) return;
          const stored = state.get<unknown>("planSetupPresets", []);
          const presets: PlanPreset[] = Array.isArray(stored)
            ? stored.filter((p): p is PlanPreset => !!p && typeof p === "object" && !Array.isArray(p) && typeof (p as PlanPreset).id === "string" && typeof (p as PlanPreset).name === "string").map((p) => ({ ...p }))
            : [];
          if (m.type === "savePlanPreset") {
            const name = presetName(m.name);
            if (presets.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw new Error("A personal preset already has that name.");
            if (presets.length >= 50) throw new Error("At most 50 personal presets can be saved.");
            presets.push({ id: cryptoMod().randomUUID(), name, settings: cleanPlanPreset(m.settings) });
          } else if (m.type === "renamePlanPreset") {
            const entry = presets.find((p) => p.id === m.id), name = presetName(m.name);
            if (!entry) throw new Error("That preset no longer exists.");
            if (presets.some((p) => p.id !== entry.id && p.name.toLowerCase() === name.toLowerCase())) throw new Error("A personal preset already has that name.");
            entry.name = name;
          } else if (m.type === "deletePlanPreset") {
            const index = presets.findIndex((p) => p.id === m.id);
            if (index < 0) throw new Error("That preset no longer exists.");
            presets.splice(index, 1);
          }
          if (m.type !== "getPlanPresets") await state.update("planSetupPresets", presets);
          void webview.postMessage({ planPresets: { selectionId, presets } });
          return;
        }
        if (m.type === "savePlanAs") {
          if (!board || !selectedPlan || m.selectionId !== selectionId) return;
          const picked = selectedPlan, chosenId = selectionId;
          board.mustOwn();
          if (planHash(picked.file.file) !== picked.hash) throw new Error("The original plan changed. Choose it again before saving.");
          const graph = planSetupMod().applyPlanSetup(picked.raw, { order: m.order, dependencies: m.dependencies });
          if ("errors" in graph) throw new Error(graph.errors.join("\n"));
          const checked = board.checkPlan(graph.raw, graph.vars);
          if ("errors" in checked) throw new Error(checked.errors.join("\n"));
          const uri = await vscode.window.showSaveDialog({ title: "Save as new plan", saveLabel: "Save new plan", defaultUri: vscode.Uri.file(path.join(board.repo, "workflows", "new.plan.json")), filters: { "Plan files": ["json"] } });
          if (!uri) return;
          board.mustOwn();
          if (selectedPlan !== picked || selectionId !== chosenId) throw new Error("The selected plan changed while the save dialog was open. Save it again.");
          if (planHash(picked.file.file) !== picked.hash) throw new Error("The original plan changed. Choose it again before saving.");
          const rechecked = board.checkPlan(graph.raw, graph.vars);
          if ("errors" in rechecked) throw new Error(rechecked.errors.join("\n"));
          if (!/\.json$/i.test(uri.fsPath)) throw new Error("A plan file must end in .json.");
          fs.writeFileSync(uri.fsPath, JSON.stringify(graph.raw, null, 2) + "\n", { flag: "wx" });
          void vscode.window.showInformationMessage(`Entomatical: saved new plan ${uri.fsPath}.`);
          return;
        }
        if (m.type === "previewSelectedPlan") {
          if (!board || !selectedPlan || m.selectionId !== selectionId || !Number.isSafeInteger(m.revision)) return;
          const revision = m.revision as number;
          const checked = previewSelectedPlan(board, selectedPlan, m.draft);
          preview = "errors" in checked ? undefined : { revision, draft: JSON.stringify(m.draft), fingerprint: checked.fingerprint, approval: checked.approval };
          void webview.postMessage({
            planValidation: {
              selectionId, revision,
              ...("errors" in checked
                ? { errors: checked.errors }
                : {
                  errors: [], plan: checked.plan, cards: checked.cards, catalogue: checked.catalogue, judgePermission: checked.judgePermission,
                  ...(checked.approval ? {
                    approval: {
                      id: checked.approval.id,
                      hash: checked.approval.hash,
                      sources: Object.keys(checked.approval.manifest?.sources ?? {}),
                      target: checked.approval.manifest?.governance?.target,
                      execution: checked.plan.execution,
                      reusable: checked.plan.reusable,
                      lines: planMod().planPreview(checked.plan, checked.cards, checked.catalogue),
                    },
                  } : {}),
                }),
            },
          });
          return;
        }
        if (m.type === "startSelectedPlan") {
          if (startingPlan) return;
          startingPlan = true;
          try {
            if (!board || !selectedPlan) throw new Error("Choose a plan again before running it.");
            if (partialPlan?.sourceHash === selectedPlan.hash && partialPlan.ids.some((id) => board.get(id))) throw new Error(`A previous start created cards ${partialPlan.ids.join(", ")}. Inspect that run before trying again.`);
            if (m.selectionId !== selectionId || !preview || m.revision !== preview.revision || JSON.stringify(m.draft) !== preview.draft) throw new Error("The plan settings changed. Review the updated preview before running.");
            const isV2 = (selectedPlan.raw as { v?: unknown } | null)?.v === 2;
            if (isV2 && (!preview.approval || m.approvalId !== preview.approval.id || m.manifestHash !== preview.approval.hash)) {
              preview = undefined;
              throw new Error("The approved effective manifest does not match the current preview. Review the updated preview before running.");
            }
            const checked = previewSelectedPlan(board, selectedPlan, m.draft);
            if ("errors" in checked) throw new Error((checked.errors ?? []).join("\n"));
            if (checked.fingerprint !== preview.fingerprint || (isV2 && (!checked.approval || checked.approval.hash !== preview.approval?.hash))) {
              preview = undefined;
              throw new Error("The plan, accounts, checks or board state changed. Review the updated preview before running.");
            }
            const picked = selectedPlan;
            const approval = isV2 ? preview.approval : undefined;
            const before = new Set(board.tasks.map((t) => t.id));
            try {
              const { card, steps, reused } = await board.runPlan(checked.raw, picked.file.file, checked.vars, approval, { sourceHash: picked.hash, configHash: checked.configHash });
              selectedPlan = undefined; preview = undefined;
              void webview.postMessage({ planStarted: true });
              // Plan first (F78): the card that planned this run has done its part. It goes to Done and names the run's card, unless
              // it was started as a task of its own meanwhile.
              const planner = picked.card ? board.get(picked.card) : undefined;
              if (planner?.planHelp && planner.status === "queued" && !planner.sessionId) {
                try { board.update(planner, { status: "done", planHelp: { ...planner.planHelp, ran: card.id } }); }
                catch (e) { console.error("Entomatical: the planning card stays in Queued", e instanceof Error ? e.message : e); }
              }
              void vscode.window.showInformationMessage(reused ? `Entomatical: using existing plan card ${card.id} (${card.title}).` : `Entomatical: "${card.title}" made ${steps.length} step card${steps.length === 1 ? "" : "s"}; ${steps.filter((t) => !!t.sessionId).length} started.`);
            } catch (e) {
              const created = board.tasks.filter((t) => !before.has(t.id));
              const root = created.find((t) => t.planRun?.sourceHash === picked.hash && t.planRun.configHash === checked.configHash);
              if (root?.planRun?.setupState === "prepared") throw new Error(`Plan ${root.id} kept its assignments. ${root.launchError ?? String(e)}`);
              const ids = root ? created.filter((t) => t.id === root.id || t.openedBy === root.id).map((t) => t.id) : [];
              if (ids.length) { partialPlan = { sourceHash: picked.hash, ids }; throw new Error(`Start did not finish; cards ${ids.join(", ")} were created. Inspect them before retrying. ${e instanceof Error ? e.message : String(e)}`); }
              throw e;
            }
          } finally { startingPlan = false; void webview.postMessage({ planReady: true }); }
        } else {
          const outcome = await handle(board, m, board ? (id) => recordProvenance(board, m, id, receipts) : undefined, false, boardKey);
          if (m.type === "metaLordConfig") {
            if (!board) throw new Error("The board is unavailable.");
            void webview.postMessage({ type: "metaLordConfigSaved", requestId: m.requestId, config: board.metaLordConfig() });
          }
          if (m.type === "create" && m.createId) {
            if (!outcome) throw new Error("The board is unavailable.");
            void webview.postMessage({ created: m.createId, task: outcome });
          }
        }
        if (m.type === "accountUse") void webview.postMessage({ accountActionComplete: true });
      } catch (e) {
        if (m.type === "metaLordConfig") {
          void webview.postMessage({ type: "metaLordConfigSaved", requestId: m.requestId, config: board?.metaLordConfig(), error: e instanceof Error ? e.message : String(e) });
        }
        void webview.postMessage({ failed: m, ...(e instanceof CreateContextError ? { createContextIssue: e.field } : {}) });
        vscode.window.showErrorMessage(`Entomatical: ${e instanceof Error ? e.message : String(e)}`);
      }
      post();
    }));
    return share;
  }
}

/** entomatical.maxRunning: how many cards may be in Running before held cards wait (0: no limit). Manual Start ignores it. */
const maxRunning = () => count(vscode.workspace.getConfiguration("entomatical").get<number>("maxRunning", 0), 0);
/** A count setting as typed by hand in settings.json ("x", -1, 2.5): the default unless it is a whole number of 0 or more. */
const count = (v: unknown, fallback: number) => Number.isSafeInteger(v) && (v as number) >= 0 ? v as number : fallback;
/** What a queued, unstarted ordinary card waits for (queue.ts), for its card. */
function queueWait(board: Board, t: import("./board").Task) {
  if (t.status !== "queued" || t.sessionId) return undefined;
  if (t.held && t.launchError) return t.startRetryAt ? "Waiting to retry the launch" : "Use Start to retry the launch";
  return t.held || t.openedBy || t.dependsOn?.length ? board.startWait(t) : undefined;
}
const dispatching = new WeakSet<Board>();
const pendingDispatch = new WeakSet<Board>();
const disposedBoards = new WeakSet<Board>();
const retryTimers = new WeakMap<Board, NodeJS.Timeout>();
const boardTimers = new WeakMap<Board, Set<NodeJS.Timeout>>();

function scheduleBoardTimer(board: Board, fn: () => void, ms = 0): NodeJS.Timeout | undefined {
  if (disposedBoards.has(board)) return undefined;
  let set = boardTimers.get(board);
  if (!set) { set = new Set(); boardTimers.set(board, set); }
  const timer = setTimeout(() => {
    set!.delete(timer);
    if (disposedBoards.has(board)) return;
    fn();
  }, ms);
  timer.unref?.();
  set.add(timer);
  return timer;
}

function disposeBoardLifecycle(board: Board) {
  disposedBoards.add(board);
  pendingDispatch.delete(board);
  const retry = retryTimers.get(board);
  if (retry) { clearTimeout(retry); retryTimers.delete(board); }
  const set = boardTimers.get(board);
  if (set) {
    for (const t of set) clearTimeout(t);
    set.clear();
    boardTimers.delete(board);
  }
  windowBoards.delete(board);
}

/** A held launch stays queued across eligibility changes. One retry is allowed for an unstarted card; another failure needs Start. */
async function startHeld(board: Board) {
  if (disposedBoards.has(board)) return;
  if (dispatching.has(board)) {
    pendingDispatch.add(board);
    return;
  }
  if (!board.isOwner()) return;
  dispatching.add(board);
  let nextRetry = Infinity;
  try {
    do {
      pendingDispatch.delete(board);
      const existingRetry = retryTimers.get(board);
      if (existingRetry) { clearTimeout(existingRetry); retryTimers.delete(board); }
      nextRetry = Infinity;
      // Check the live limits after each start. Reserving global slots for a plan step that is itself held
      // by its run's capacity would otherwise prevent an unrelated ready card from being considered.
      for (const t of queueMod().toStart(board.tasks, 0)) {
        if (disposedBoards.has(board) || !board.isOwner()) break;
        const task = board.get(t.id);
        if (!task) continue;
        const r = await board.dispatchHeld(task, () => handle(board, { type: "start", id: task.id }, undefined, true));
        if (r.state === "retry") nextRetry = Math.min(nextRetry, r.at);
        if (r.state === "failed") void vscode.window.showErrorMessage(`Entomatical: "${task.title}" could not start: ${r.error}`);
        if (r.state === "result-error") void vscode.window.showErrorMessage(`Entomatical: ${r.error}`);
      }
    } while (pendingDispatch.has(board) && !disposedBoards.has(board) && board.isOwner());
  } catch (e) {
    console.error("Entomatical: startHeld", e instanceof Error ? e.message : e);
  } finally {
    dispatching.delete(board);
    pendingDispatch.delete(board);
    if (!disposedBoards.has(board) && Number.isFinite(nextRetry)) {
      const timer = setTimeout(() => {
        retryTimers.delete(board);
        if (!disposedBoards.has(board)) void startHeld(board).catch((e) => console.error("Entomatical: startHeld", e instanceof Error ? e.message : e));
      }, Math.max(0, nextRetry - Date.now()));
      timer.unref();
      retryTimers.set(board, timer);
    }
  }
}

/** One card for the add-task form, as `create` makes it: add, name, Plan first's prompt, Asana and Obsidian, then the start. */
interface NewCard {
  title: string; prompt: string; account: string; parentId: string; model: string; effort: string; completion: import("./board").Task["completion"];
  step: Parameters<Board["add"]>[7] & object;
  /** Name the untitled card before it starts, on the Title pick (F53, F102) or its defaults. */
  name?: boolean;
  asana?: AsanaSelection; obsidian?: string;
  githubContext?: string;
}
/** Personal capability profiles live in the extension's global storage; workspace ones in workflows/ (master plan section 7). */
let personalProfiles = "";
const profileFiles = (board: Board) => ({ workspace: path.join(board.repo, "workflows", PROFILE_FILE), ...(personalProfiles ? { personal: personalProfiles } : {}) });
type ProfileViewResult = { errors: string[]; entries: { ref: string; scope: string; name: string; revision: number; blocked: Record<string, string>; lists: Record<string, string[]> }[] } | undefined;
const profileViewCache = new WeakMap<Board, { key: string; value: ProfileViewResult }>();
function invalidateProfileViewCache(board?: Board) { if (board) profileViewCache.delete(board); }
function statStamp(file: string): string {
  try {
    const st = fs.statSync(file);
    return `${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch { return "missing"; }
}
function profileViewKey(board: Board, files: Record<string, string>): string {
  const parts: string[] = [
    personalProfiles,
    String(!!board.strictProbe),
    Object.keys(board.strictRoutes ?? {}).sort().join(","),
    ...Object.entries(files).map(([k, f]) => `${k}=${f}:${statStamp(f)}`),
    statStamp(path.join(board.repo, ".mcp.json")),
    statStamp(path.join(board.repo, ".claude", "settings.json")),
    statStamp(path.join(board.repo, ".claude", "settings.local.json")),
    statStamp(path.join(board.repo, ".codex", "config.toml")),
    statStamp(path.join(board.repo, ".grok", "config.toml")),
  ];
  const home = os.homedir();
  for (const a of board.accountList()) {
    const p = a.provider ?? "claude";
    const dir = a.configDir ?? "";
    parts.push(`acct:${a.name}\0${p}\0${dir}`);
    if (p === "claude") {
      const base = dir || path.join(home, ".claude");
      parts.push(statStamp(path.join(base, "settings.json")));
      parts.push(statStamp(dir ? path.join(base, ".claude.json") : path.join(home, ".claude.json")));
      parts.push(statStamp(path.join(base, "plugins", "installed_plugins.json")));
      parts.push(statStamp(path.join(base, "skills")));
    } else if (p === "grok") {
      parts.push(statStamp(path.join(dir || path.join(home, ".grok"), "config.toml")));
    } else if (p === "codex") {
      parts.push(statStamp(path.join(process.env.CODEX_HOME || path.join(home, ".codex"), "config.toml")));
    } else if (p === "antigravity") {
      parts.push(statStamp(path.join(home, ".gemini", "config", "config.json")));
      parts.push(statStamp(path.join(home, ".gemini", "config", "mcp_config.json")));
    }
  }
  return parts.join("|");
}
/** The form's profile choices, each with why it is blocked on each account (Board.profileProblem). Undefined while no profile file exists. */
function profileView(board: Board): ProfileViewResult {
  if (!board.repo) return undefined; // stand-in boards in handler tests
  const files = profileFiles(board);
  const key = profileViewKey(board, files);
  const hit = profileViewCache.get(board);
  if (hit && hit.key === key) return hit.value;
  if (!Object.values(files).some((f) => fs.existsSync(f))) {
    profileViewCache.set(board, { key, value: undefined });
    return undefined;
  }
  const prof = profilesMod();
  const { entries, errors } = prof.catalog(files);
  const value: ProfileViewResult = { errors, entries: entries.filter((e) => !e.archived).map((e) => {
    let pinned: ReturnType<typeof prof.pin> | undefined, error = "";
    try { pinned = prof.pin(files, e.ref); } catch (x) { error = x instanceof Error ? x.message : String(x); }
    // Per account: the form's line (the reasons, each long list cut to a few names) and the whole lists behind it (F110 finding F2).
    const blocked: Record<string, string> = {}, lists: Record<string, string[]> = {};
    for (const a of board.accountList()) {
      const c = error ? { text: error } : board.profileCheck({ id: "preview", title: "", prompt: "", status: "queued", account: a.name, provider: a.provider,
        configDir: a.configDir ?? "", profile: pinned } as import("./board").Task);
      const reasonLine = c ? (c.reasons ? [...c.reasons.map((r) => r.text), ...(c.notes ?? []).map((n) => n.text)].join("; ") + "." : c.text) : "";
      blocked[a.name] = reasonLine;
      const full = [...(c?.reasons ?? []).filter((r) => r.items).map((r) => `${r.code === "inventory-unknown" ? "Cannot see" : "Would also inherit"}: ${r.items!.join(", ")}.`),
        ...(c?.notes ?? []).map((n) => `${n.text}.`)];
      if (full.length) lists[a.name] = full;
    }
    return { ref: e.ref, scope: e.scope, name: e.name, revision: e.revision, blocked, lists };
  }) };
  profileViewCache.set(board, { key, value });
  return value;
}
/** Phase 5: the saved councils for the approval row (workspace file only), or undefined while none is saved. */
const councilFile = (board: Board) => path.join(board.repo, "workflows", COUNCIL_FILE);
function councilView(board: Board) {
  if (!board.repo || !fs.existsSync(councilFile(board))) return undefined;
  const c = councilMod().councilCatalog(councilFile(board));
  return { error: c.error, entries: c.entries.filter((e) => !e.archived && !e.altered).map((e) => ({ ref: e.ref, name: e.name, revision: e.revision, members: e.members })) };
}
/**
 * Phase 5: the user's council actions on a governed root: convene a saved checkpoint, read the full record, or (only after the round limit)
 * waive as an exception with his reason. A waiver is recorded as an exception, never as a council pass.
 */
async function councilAction(board: Board, task: import("./board").Task) {
  const run = task.governed?.council;
  if (!run) throw new Error("This run has no council: one is chosen when the governed run is approved.");
  const view = board.councilView(task, false) as { checkpoints: { checkpoint: string; state: string; decisionRequired: boolean }[] };
  const items = [...view.checkpoints.map((c) => ({ label: `Convene ${c.checkpoint}`, description: c.state, act: "convene", cp: c.checkpoint })),
    { label: "Show the council record", description: "every round, judgment, disposition and member usage", act: "show", cp: "" },
    ...view.checkpoints.filter((c) => c.decisionRequired).map((c) => ({ label: `Waive ${c.checkpoint} as an exception`, description: "round limit reached; recorded as a waiver, never a council pass", act: "waive", cp: c.checkpoint }))];
  const pick = await vscode.window.showQuickPick(items, { title: `Council: ${run.snapshot.name} r${run.snapshot.revision}` });
  if (!pick) return;
  if (pick.act === "show") { await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content: JSON.stringify(board.councilView(task, true), null, 2), language: "json" }), { preview: true }); return; }
  if (pick.act === "convene") { const r = await board.convene(task, pick.cp); void vscode.window.showInformationMessage(`Entomatical: council ${pick.cp} ${r.duplicate ? "is already reviewing this package" : `round ${r.round} convened`} (package ${String(r.package).slice(0, 12)}).`); return; }
  const reason = await vscode.window.showInputBox({ title: `Waive council ${pick.cp} (exception, not a pass)`, prompt: "Your reason, kept in the run's record", validateInput: (v) => v.trim() ? undefined : "A waiver needs a reason" });
  if (!reason) return;
  const ok = await vscode.window.showWarningMessage(`Waive council ${pick.cp}?`, { modal: true, detail: "The council did not pass this package. Finish may go ahead for this exact package only; the record says waived by you, not passed." }, "Waive");
  if (ok === "Waive") board.councilWaive(task, pick.cp, reason);
}
/** Refuses a card whose pinned capability profile cannot run on its route (Board.profileProblem), before any effect. */
function profileFirst(board: Board, task: import("./board").Task) {
  const blocked = board.profileProblem?.(task); // ?.: the stand-in boards of older handler tests lack it; Board always has it
  if (blocked) throw new Error(blocked);
}
/** Adds the card and starts it as the form does. Throws only when the board refuses the card; a failed start leaves it queued. */
async function addCard(board: Board, c: NewCard, recordPrompt?: (id: string) => void) {
  const added = board.add(c.title, c.prompt, c.account, c.parentId, c.model, c.effort, c.completion, ...(Object.keys(c.step).length ? [c.step] : []));
  recordPrompt?.(added.id);
  await prepareAddedCard(board, added, c).catch((e) => {
    void vscode.window.showWarningMessage(`Entomatical: card ${added.id} was added but setup did not finish. ${e instanceof Error ? e.message : String(e)}`);
  });
  return added.id;
}

async function prepareAddedCard(board: Board, added: import("./board").Task, c: NewCard) {
  // A failed start leaves the card queued with its Start button; throwing would put the text back and invite a duplicate.
  const namingTask = { ...added };
  if (c.githubContext) board.update(added, { prompt: `${c.githubContext}\n\n${added.prompt}` });
  const autoStart = vscode.workspace.getConfiguration("entomatical").get<boolean>("autoStart", true);
  // A blocked capability profile: no naming call, no Asana or Obsidian link, no start. The card waits in Queued with its reason.
  const blocked = board.profileProblem?.(added);
  if (blocked) { void vscode.window.showWarningMessage(`Entomatical: the card was added but not started. ${blocked}`); return; }
  // A Claude task is named by Claude Code itself after its first reply (the user, 3 December 2026, card ca0778): no helper call, and the
  // card follows that title (discover() in board.ts). The other providers do not name their sessions, so a helper names theirs.
  // Their helper runs while the card starts (4 December 2026: the start waited 2 to 6 s for it). The title goes on the card when it
  // comes; Codex puts it on its thread when a turn ends (Board.nameThread). A copy, so the GitHub context above is not what gets named.
  // Plan first (F78, redesigned 8 December 2026): the card is added and never started here, whatever Auto start says. No session of
  // its own will name it, so the Title helper does, on any provider.
  const planning = !!added.planFirst;
  if (!planning && autoStart && c.name && !added.provider) board.update(added, { claudeTitle: true });
  const naming = c.name && (planning || (autoStart && added.provider)) ? autoTitle(board, namingTask, currentActionPicks().title) : undefined;
  // The Asana box (asana-board.ts): after the title, so a new Asana task gets the card's name; before the start, so its context goes in.
  if (c.asana) await naming; // a new Asana task still gets the card's name
  if (c.asana) { activateAsanaStore(); await asanaBoardMod().linkAsana(board, added, c.asana).catch((e) => vscode.window.showWarningMessage(`Entomatical: the card was added without an Asana task. ${e instanceof Error ? e.message : String(e)}`)); }
  if (c.obsidian) { activateObsidianStore(); await obsidianBoardMod().linkObsidian(board, added, c.obsidian).catch((e) => vscode.window.showWarningMessage(`Entomatical: the card was added without an Obsidian note. ${e instanceof Error ? e.message : String(e)}`)); }
  if (planning) {
    // The planner writes a plan file for the task in its own tab (planCard); its outcome goes on the card, which then offers Run this
    // plan now. Not awaited: it runs for minutes, and the form was cleared on send.
    void planCard(board, board.get(added.id) ?? added).catch((e) => vscode.window.showWarningMessage(`Entomatical: the card was added but its planner did not start. ${e instanceof Error ? e.message : String(e)}`));
  }
  // The running limit (F82): the card waits in Queued and the board starts it when it may (startHeld).
  else if (autoStart && queueMod().waitReason(added, board.tasks, maxRunning())) board.update(added, { held: true });
  else if (autoStart) {
    await handle(board, { type: "start", id: added.id }).catch((e) => vscode.window.showErrorMessage(`Entomatical: ${e instanceof Error ? e.message : String(e)}`));
  }
  await naming; // the form was cleared on send, so this holds up nothing on screen
}

class CreateContextError extends Error {
  constructor(readonly field: "parent" | "account" | "profile", message: string) { super(message); }
}

/** Every board of this window (one today), disposed on deactivate(). */
const windowBoards = new Set<Board>();
/** F130 (27 November 2026): the parts of a card that are drawn only when their entomatical.cards setting is on: the prompts
 *  and each collapsible. Every one is on by default since the board shows them only in the open card; media/board.js draws a
 *  part only when it is named here. */
const CARD_PARTS = ["prompts", "sessionDetails", "timeline", "runReport", "subagents", "review", "ruleComparison", "checkFailure", "blockedProfile", "planProfileReasons"] as const;
function cardParts(): Record<string, boolean> {
  const c = vscode.workspace.getConfiguration("entomatical");
  return Object.fromEntries(CARD_PARTS.filter((part) => c.get<boolean>(`cards.${part}`, true) === true).map((part) => [part, true]));
}
/** The looks the board can draw (entomatical.theme); the webview has the same list. */
const BOARD_LOOK_INFO: ReadonlyArray<{ id: string; label: string; detail: string }> = [
  { id: "lanes", label: "Lanes", detail: "A column per status with short cards; a card opens in a drawer." },
  { id: "inbox", label: "Inbox", detail: "One list grouped by status, with the open card beside it." },
  { id: "focus", label: "Focus", detail: "The card that waits on you fills the board; the rest is a short list." },
  { id: "table", label: "Table", detail: "One row per card, sorted by status; a row opens in place." },
];
const BOARD_LOOKS = BOARD_LOOK_INFO.map((l) => l.id);
/** The board's look: the entomatical.theme setting when it names one of BOARD_LOOKS, else Lanes. */
function boardLook() {
  const look = vscode.workspace.getConfiguration("entomatical").get<string>("theme", "lanes");
  return BOARD_LOOKS.includes(look) ? look : "lanes";
}
const META_LORD_LOOKS = ["crown", "drawer", "dock"] as const;
/** How Meta Lord appears on the board (entomatical.metaLord.look): crown (default), drawer, or dock. */
function metaLordLook() {
  const look = vscode.workspace.getConfiguration("entomatical").get<string>("metaLord.look", "crown");
  return (META_LORD_LOOKS as readonly string[]).includes(look) ? look : "crown";
}
/** Default agent colours (board.css dark theme): Claude orange, Codex blue, Grok green, Antigravity purple. */
const AGENT_COLOR_DEFAULTS = { claude: "#d97757", codex: "#4fa8ff", grok: "#3fa95a", antigravity: "#b392f0" } as const;
type AgentColorKey = keyof typeof AGENT_COLOR_DEFAULTS;
/** Custom agent colours from entomatical.agentColors.*: only user-set values override board.css, so light themes keep their darker defaults until customized. */
function agentColors(): Partial<Record<AgentColorKey, string>> {
  const c = vscode.workspace.getConfiguration("entomatical");
  const out: Partial<Record<AgentColorKey, string>> = {};
  for (const key of Object.keys(AGENT_COLOR_DEFAULTS) as AgentColorKey[]) {
    const ins = c.inspect?.<string>(`agentColors.${key}`);
    const val = ins ? (ins.workspaceFolderValue ?? ins.workspaceValue ?? ins.globalValue) : c.get<string>(`agentColors.${key}`, "");
    const raw = typeof val === "string" ? val.trim() : "";
    if (raw && (ins || raw.toLowerCase() !== AGENT_COLOR_DEFAULTS[key])) out[key] = raw;
  }
  return out;
}
const USAGE_METER_DEFAULTS = { warningThreshold: 75, criticalThreshold: 85 } as const;
/** Traffic-light thresholds and optional custom bar colours from entomatical.usageMeter.*. */
function usageMeterSettings(): { warningThreshold: number; criticalThreshold: number; okColor?: string; warningColor?: string; criticalColor?: string } {
  const c = vscode.workspace.getConfiguration("entomatical");
  const rawWarn = c.get<number>("usageMeter.warningThreshold", USAGE_METER_DEFAULTS.warningThreshold);
  const rawCrit = c.get<number>("usageMeter.criticalThreshold", USAGE_METER_DEFAULTS.criticalThreshold);
  const warningThreshold = typeof rawWarn === "number" && Number.isFinite(rawWarn)
    ? Math.max(1, Math.min(99, Math.round(rawWarn)))
    : USAGE_METER_DEFAULTS.warningThreshold;
  const criticalThreshold = typeof rawCrit === "number" && Number.isFinite(rawCrit)
    ? Math.max(warningThreshold, Math.min(100, Math.round(rawCrit)))
    : Math.max(warningThreshold, USAGE_METER_DEFAULTS.criticalThreshold);
  const readColor = (key: "okColor" | "warningColor" | "criticalColor"): string | undefined => {
    const ins = c.inspect?.<string>(`usageMeter.${key}`);
    const val = ins ? (ins.workspaceFolderValue ?? ins.workspaceValue ?? ins.globalValue) : c.get<string>(`usageMeter.${key}`, "");
    const raw = typeof val === "string" ? val.trim() : "";
    return raw || undefined;
  };
  const okColor = readColor("okColor"), warningColor = readColor("warningColor"), criticalColor = readColor("criticalColor");
  return {
    warningThreshold,
    criticalThreshold,
    ...(okColor ? { okColor } : {}),
    ...(warningColor ? { warningColor } : {}),
    ...(criticalColor ? { criticalColor } : {}),
  };
}
/** F178: reads one entomatical.* setting for src/appearance.ts. */
const readSetting = (key: string): unknown => vscode.workspace.getConfiguration("entomatical").get(key);
/** F178: the active colour theme's kind, for the colour presets (a dark and a light palette; none in high contrast). */
function colorThemeKind(): "dark" | "light" | "hc" {
  const kind = vscode.window.activeColorTheme?.kind;
  const K = vscode.ColorThemeKind ?? { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 };
  if (kind === K.HighContrast || kind === K.HighContrastLight) return "hc";
  return kind === K.Light ? "light" : "dark";
}
/** Writes one entomatical.* setting where it is set now: the workspace when set there, else the user settings. */
async function updateSetting(key: string, value: unknown): Promise<void> {
  const cfg = vscode.workspace.getConfiguration("entomatical");
  const ins = cfg.inspect(key);
  const target = ins?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
  await cfg.update(key, value, target);
}
/**
 * F155, F178: the board's Theme button and Entomatical: Choose Theme. The four layouts come first, as before; under them the
 * appearance: colour preset, density and size pick in place, and the rest opens Settings or resets every appearance setting.
 * Updates the workspace value when set there, else user.
 */
async function chooseTheme(extensionId: string): Promise<void> {
  const ap = appearanceMod();
  const cfg = vscode.workspace.getConfiguration("entomatical");
  const current = boardLook();
  const presetId = cfg.get<string>("appearance.colorPreset", "theme");
  const preset = ap.COLOR_PRESETS.find((p) => p.id === presetId) ?? ap.COLOR_PRESETS[0];
  const density = cfg.get<string>("appearance.density", "comfortable");
  const scale = cfg.get<number>("appearance.scale", 100);
  const openSettings = (query: string) => vscode.commands.executeCommand("workbench.action.openSettings", `@ext:${extensionId} ${query}`);
  const sep = (label: string) => ({ label, kind: vscode.QuickPickItemKind?.Separator ?? -1 }) as vscode.QuickPickItem;
  type Item = vscode.QuickPickItem & { run?: () => Thenable<unknown> | Promise<unknown> | undefined };
  const items: Item[] = [
    sep("Layout"),
    ...BOARD_LOOK_INFO.map((l): Item => ({ label: l.label, description: l.id === current ? "current" : undefined, detail: l.detail,
      run: () => (l.id === current ? undefined : updateSetting("theme", l.id)) })),
    sep("Appearance"),
    { label: "$(symbol-color) Color preset", description: preset.label, detail: "Status and agent colors all at once", run: () => pickOne("appearance.colorPreset", "Color preset",
      ap.COLOR_PRESETS.map((p) => ({ id: p.id, label: p.label, detail: p.detail })), presetId) },
    { label: "$(list-flat) Density", description: density, detail: "How much room cards and rows take", run: () => pickOne("appearance.density", "Density", [
      { id: "compact", label: "Compact", detail: "Tighter cards and rows, so more fit" },
      { id: "comfortable", label: "Comfortable", detail: "The default" },
      { id: "spacious", label: "Spacious", detail: "More room around cards, rows and buttons" }], density) },
    { label: "$(zoom-in) Size", description: `${scale}%`, detail: "The board's text and controls, larger or smaller", run: () => pickOne("appearance.scale", "Size",
      [80, 90, 100, 110, 125, 150, 175, 200].map((n) => ({ id: n, label: `${n}%`, detail: n === 100 ? "The default" : undefined })), scale) },
    { label: "$(paintcan) Customize colors…", detail: "Status, agent, board, activity and usage bar colors, in Settings", run: () => openSettings("color") },
    { label: "$(settings-gear) All appearance settings…", detail: "Layout widths, card shape, what is shown, size, fonts and motion", run: () => openSettings("appearance") },
    { label: "$(terminal) Card terminal settings…", detail: "Font, size, line height, cursor, scrollback and height of the terminal in an open card", run: () => openSettings("cardTerminal") },
    { label: "$(discard) Reset appearance", detail: "Every appearance and color setting back to its default; the layout stays", run: () => resetAppearance() },
  ];
  const pick = await vscode.window.showQuickPick(items, { title: "Board theme and appearance", placeHolder: "Pick a layout, or change how the board looks" });
  await pick?.run?.();
}
/** One choice for one setting, the current one marked. */
async function pickOne<T extends string | number>(key: string, title: string, choices: Array<{ id: T; label: string; detail?: string }>, current: T): Promise<void> {
  const pick = await vscode.window.showQuickPick(choices.map((c) => ({ ...c, description: c.id === current ? "current" : undefined })), { title });
  if (pick && pick.id !== current) await updateSetting(key, pick.id);
}
/** F178: clears every appearance and colour setting (user and workspace values) after one confirmation. */
async function resetAppearance(): Promise<void> {
  const cfg = vscode.workspace.getConfiguration("entomatical");
  const set = appearanceMod().APPEARANCE_KEYS.filter((key) => {
    const ins = cfg.inspect(key);
    return ins && (ins.globalValue !== undefined || ins.workspaceValue !== undefined);
  });
  if (!set.length) { void vscode.window.showInformationMessage("Every appearance setting is already at its default."); return; }
  const yes = "Reset";
  const answer = await vscode.window.showWarningMessage(`Reset ${set.length} appearance setting${set.length === 1 ? "" : "s"} to the default?`,
    { modal: true, detail: set.map((k) => `entomatical.${k}`).join("\n") }, yes);
  if (answer !== yes) return;
  for (const key of set) {
    const ins = cfg.inspect(key);
    if (ins?.globalValue !== undefined) await cfg.update(key, undefined, vscode.ConfigurationTarget.Global);
    if (ins?.workspaceValue !== undefined) await cfg.update(key, undefined, vscode.ConfigurationTarget.Workspace);
  }
}

/**
 * F144: a Start that throws is logged in the board's error log, whichever route it took (Claude's panel, a provider's
 * panel, a card terminal, a headless start). Board.start and Board.startManaged log their own failures with the step they reached;
 * those are marked logged and not logged twice.
 */
async function handle(board: Board | undefined, m: Record<string, unknown>, recordPrompt?: (id: string) => void, queuedStart = false, from?: number) {
  try { return await handleMessage(board, m, recordPrompt, queuedStart, from); }
  catch (e) {
    if (board && m.type === "start" && !errorLogMod().wasLogged?.(e)) {
      try {
        const task = typeof m.id === "string" ? board.get(m.id) : undefined;
        errorLogMod().startRun?.(board.dir, "start", { id: task?.id ?? String(m.id ?? ""), title: task?.title ?? "" },
          { provider: task?.provider ?? "claude", account: task?.account, model: task?.model, effort: task?.effort, permission: task?.permission },
          `Starting${queuedStart ? " from the queue" : ""}`)?.failed(e);
      } catch { /* the log never blocks the error the user sees */ }
    }
    throw e;
  }
}

async function handleMessage(board: Board | undefined, m: Record<string, unknown>, recordPrompt?: (id: string) => void, queuedStart = false, from?: number) {
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  // The Accounts section's arrows (the user, 4 December 2026): the list is a priority list within each provider. The board, the new-task
  // menu and the limit moves read the new order at once.
  if (m.type === "accountMove") return accountsMod().moveAccountRow(m.provider, m.configDir, m.by === -1 ? -1 : 1);
  if (typeof m.type === "string" && m.type.startsWith("account") && m.provider === "grok") {
    switch (m.type) {
      case "accountAdd": return accountsMod().addGrokAccount();
      case "accountLogin": return accountsMod().grokLogIn(m.configDir);
      case "accountOpen": return accountsMod().openGrok(m.configDir);
      case "accountRemove": return accountsMod().removeGrokAccount(m.configDir);
      default: throw new Error("Unsupported Grok account action.");
    }
  }
  if (typeof m.type === "string" && m.type.startsWith("account") && m.provider === "antigravity") {
    switch (m.type) {
      case "accountAdd": return accountsMod().addAntigravityAccount();
      case "accountLogin": return accountsMod().antigravityLogIn();
      case "accountOpen": return accountsMod().openAntigravity();
      case "accountRemove": return accountsMod().hideAntigravityAccount();
      default: throw new Error("Unsupported Antigravity account action.");
    }
  }
  if (typeof m.type === "string" && m.type.startsWith("account") && m.provider !== undefined && m.provider !== "codex") throw new Error("Unknown account provider.");
  const codex = m.provider === "codex";
  switch (m.type) {
    case "accountUse":
      if (codex) throw new Error("The IDE default is a Claude Code setting; Codex accounts are picked per task.");
      return accountsMod().useAccount(m.configDir);
    case "accountLogin":
      return codex ? accountsMod().codexLogIn() : accountsMod().logIn(m.configDir);
    case "accountLogout":
      return codex ? accountsMod().codexLogOut() : accountsMod().logOut(m.configDir);
    case "accountRemove":
      return accountsMod().removeAccount(m.configDir);
    case "accountSettings": // the settings pages the CLIs and their extensions link to; the browser shows whichever account it is signed into
      return void vscode.env.openExternal(vscode.Uri.parse(codex ? "https://chatgpt.com/#settings" : "https://claude.ai/settings/usage"));
    case "accountAdd": // Codex has one account, ~/.codex: adding it is signing it in
      return codex ? accountsMod().codexLogIn() : accountsMod().addAccount();
    case "accountRefresh":
      return accountsMod().rescan(true);
  }
  if (!board) return;
  if (m.type === "create") {
    if (!text(m.prompt).trim()) throw new Error("A task needs a prompt.");
    board.mustOwn();
    const account = text(m.account), parentId = text(m.parentId), profileRef = text(m.profile);
    const boundContext = typeof m.createId === "string" || m.profileRevision !== undefined;
    const readContext = () => {
      if (boundContext && parentId && !board.get(parentId)) throw new CreateContextError("parent", "The selected parent is unavailable. Choose a parent or use no parent.");
      if (boundContext && account && !board.accountList().some((a) => a.name === account)) throw new CreateContextError("account", "The selected account is unavailable. Choose an account for the draft.");
      try {
        const profile = profileRef === "provider-defaults" ? { mode: "provider-defaults" as const } : profileRef ? profilesMod().pin(profileFiles(board), profileRef) : undefined;
        if (m.profileRevision !== undefined && (profile?.mode !== "strict" || profile.snapshot.revision !== m.profileRevision)) throw new Error("The profile revision changed.");
        return profile;
      } catch (e) {
        if (!boundContext) throw e;
        throw new CreateContextError("profile", `Choose a capability profile for the draft. ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    // The Title pick is an F102 pick (actionPicks.title; the user, 28 November 2026): the form sends no model for it.
    // A Done when applied with the draft is the card's one completion record. No model writes one at Add task (the Done When toggle
    // was removed on 28 November 2026, plan "Redesign Done when" step 4; a message that still carries its fields is read without them):
    // a draft no helper shaped, or one whose binding is refused, goes as written.
    // Done When & Review are deprecated: drafts go as written (or as shaped by Refine).
    const prompt = text(m.prompt), completion = undefined;
    // Pin the displayed profile revision before any card is added.
    const profile = readContext();
    // FR-26 item 10: refuse adding a task on an account or model currently at its usage limit.
    const chosenModel = text(m.model) || undefined;
    const chosenAccount = account || board.resolveAccount?.(undefined, chosenModel)?.name || "";
    const limitWhy = chosenAccount ? board.limitRefusal?.(chosenAccount, chosenModel) : undefined;
    if (limitWhy) throw new Error(limitWhy);
    // The Orchestrator tickbox (F69, F71): the card gets the brief first in its message and may open cards of its own. A Claude or
    // Codex one runs in its card terminal, where the user sees it and the board types its notices (the user, 18 November 2026); Board.add
    // gives it that terminal and keeps a Grok or Antigravity one headless.
    const orchestrator = (m.mayOpen ?? m.orchestrator) === true && board.orchestratorEnabled();
    // F132 (the user, 27 November 2026): Panel or Terminal beside Allow delegation. Panel is for a Claude account (Board.add drops it
    // elsewhere): the card has no card terminal and starts in the Claude Code panel, where its first message tells it how to hear the
    // board's notices (Board.startInPanel).
    const inPanel = orchestrator && m.openIn === "panel";
    const launchIn = !orchestrator && m.cardTerminal !== true && (m.launchIn === "panel" || m.launchIn === "terminal") ? m.launchIn : undefined;
    const agyOrchestrator = acpMod().normalizeAgyOrchestrator?.(m.agyOrchestrator);
    // Plan first (F78): the card is added and not started; a planner helper writes a plan file for it (prepareAddedCard). Any
    // provider; add() drops it for an orchestrator or a card a run opened.
    const step = { ...(orchestrator ? { reviewPromptText: text(m.prompt) } : {}), ...(profile ? { profile } : {}), ...(text(m.permission) ? { permission: text(m.permission) } : orchestrator ? { permission: "bypass" } : {}), ...(orchestrator ? { orchestrator: { caps: board.capsOf(), opened: 0, ...(inPanel ? { panel: true as const } : {}) } } : {}),
      ...(agyOrchestrator ? { agyOrchestrator } : {}),
      ...(m.planFirst === true ? { planFirst: true } : {}), ...(m.cardTerminal === true && !orchestrator ? { cardTerminal: true } : {}), ...(launchIn ? { launchIn } : {}) };
    // the user, 30 October 2026: an untitled task is named before it starts (Haiku, or Luna for Codex, at low effort), so the session
    // carries the title from its first message (--name, or the Codex thread's name). A failed naming keeps the prompt's first line.
    // The Haiku title tickbox beside Add task (the user, 29 October; ticked by default) turns it off.
    const choice = text(m.asana);
    const asana = choice ? { choice, project: text(m.asanaProject), generation: typeof m.asanaGeneration === "number" ? m.asanaGeneration : 0 } : undefined;
    const rawGithubIssue = typeof m.githubIssue === "number" ? m.githubIssue : typeof m.githubIssue === "string" && /^\d+$/.test(m.githubIssue.trim()) ? Number(m.githubIssue.trim()) : undefined;
    const githubIssueNum = rawGithubIssue && Number.isInteger(rawGithubIssue) && rawGithubIssue > 0 ? rawGithubIssue : undefined;
    let githubContext: string | undefined;
    let githubMeta: Task["github"] | undefined;
    if (githubIssueNum) {
      const gb = ensureGithubBoard();
      if (gb) {
        try {
          const fetched = await gb.fetchContext(board.repo, githubIssueNum);
          githubContext = fetched.context;
          githubMeta = { issueNumber: fetched.issue.number, issueUrl: fetched.issue.url, issueTitle: fetched.issue.title };
        } catch (e) {
          void vscode.window.showWarningMessage(`Entomatical: the card was added without GitHub issue #${githubIssueNum} context. ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
    const stepWithGithub = githubMeta ? { ...step, github: githubMeta } : step;
    const orchPrompt = githubContext ? `${githubContext}\n\n${prompt}` : prompt;
    const added = await addCard(board, { title: text(m.title), prompt: orchestrator ? orchestratorMod().masterPrompt(readBrief(board.briefPath), orchPrompt) : prompt, account, parentId,
      model: text(m.model), effort: text(m.effort), completion, step: stepWithGithub, name: m.autoTitle !== false && !text(m.title).trim(), asana, obsidian: text(m.obsidian),
      ...(orchestrator ? {} : { githubContext }) }, recordPrompt);
    // F140: kept even with the setting off, so switching it on starts on the last Add task. The form sends its picks, not what a
    // fixed menu showed (Plan first on Codex), so the next form starts as this one was set.
    const used = (m.lastUsed ?? {}) as Record<string, unknown>;
    const usedAgyOrch = acpMod().normalizeAgyOrchestrator?.(used.agyOrchestrator);
    await workspaceMemo?.update(LAST_USED_KEY, { account, model: text(used.model), effort: text(used.effort), permission: text(used.permission), ...(usedAgyOrch ? { agyOrchestrator: usedAgyOrch } : {}) });
    return added;
  }
  // Archived runs (F75): by archive key, not by card, since their cards are off the board.
  if (m.type === "restoreRun") {
    const { count: n, gaps, reconciled } = board.restoreRun(text(m.key));
    const gapText = gaps.length ? ` Evidence gaps (${gaps.length}): ${gaps.slice(0, 3).join("; ")}${gaps.length > 3 ? " …" : ""}` : "";
    if (reconciled) vscode.window.showWarningMessage(`Entomatical: this run's cards are on the board already (an archive or restore was cut off); the archive file moved to restored/ and nothing was restored twice.${gapText}`);
    else (gaps.length ? vscode.window.showWarningMessage : vscode.window.showInformationMessage)(`Entomatical: ${n} card${n === 1 ? "" : "s"} restored to Done.${gapText}`);
    return;
  }
  // Phase 6: the run's export (identities, manifest, measurements, redacted cards) as a JSON document to inspect or save.
  if (m.type === "exportRun") {
    const content = JSON.stringify(board.exportRun(text(m.key), "archive"), null, 2);
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content, language: "json" }), { preview: true });
    return;
  }
  if (m.type === "archivedReport") {
    const r = board.archivedRun(text(m.key));
    // An archive the export cannot read (no master card in it) still opens its report, with the measurements said to be unavailable.
    const measures = (key: string) => { try { return runRecordMod().measuresText(board.exportRun(key, "archive").measures); } catch (e) { return [`Measurements unavailable: ${e instanceof Error ? e.message : String(e)}`]; } };
    const rows = (r.summary?.children ?? []).map((c) => `| ${c.title} | ${c.id} | ${c.status} | ${pointsLabel(c.points)} |`);
    const content = [`# Run report: ${r.title} (${r.master}), archived ${r.archivedAt}`, "", `Plan: ${r.plan}`, "", "## Final reply", "", r.finalReply ?? "(none)", "",
      "## Cards", "", "| Card | Id | Status | Cost |", "|---|---|---|---|", ...rows, "", "## Measurements and evidence", "", ...measures(text(m.key)), "",
      `Archive file: ${path.join(board.archiveDir, `${text(m.key)}.json`)}`, ""].join("\n");
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content, language: "markdown" }), { preview: true });
    return;
  }
  if (m.type === "metaLordToggle") {
    await board.toggleMetaLord(!!m.enabled);
    return;
  }
  if (m.type === "metaLordPause") {
    await board.setMetaLordPaused(!!m.paused);
    return;
  }
  if (m.type === "metaLordConfig") {
    await board.applyMetaLordSettings((m.patch && typeof m.patch === "object" ? m.patch : {}) as Partial<import("./metalord").MetaLordConfig>);
    return;
  }
  if (m.type === "metaLordSend") {
    await board.sendToMetaLord(text(m.text), m.typed === true);
    return;
  }
  if (m.type === "metaLordFocus") {
    const ml = board.metaLordCard();
    if (ml) await handle(board, { type: "open", id: ml.id }, recordPrompt, queuedStart, from);
    return;
  }
  if (m.type === "metaLordRestart") {
    await board.restartMetaLordBrain();
    return;
  }
  if (m.type === "metaLordStartE2e") {
    await startMetaLordE2eCard(board, board.metaLordDeferredTests().entries, recordPrompt);
    return;
  }
  if (m.type === "metaLordClearDeferredTests") {
    board.clearMetaLordDeferredTests();
    return;
  }
  const task = board.get(m.id);
  if (m.type === "openReview") {
    if (!task) throw new Error("The selected card is no longer available.");
    // Older webviews sent only the card id and preferred its Finish report.
    const kind = m.kind === undefined ? (task.selfFinish?.report ? "report" : "findings") : m.kind;
    if (kind !== "report" && kind !== "findings") throw new Error("Unknown review document.");
    const file = kind === "report" ? task.selfFinish?.report : task.doneReview?.file;
    if (!file) throw new Error(kind === "report" ? "This card has no saved Finish report." : "This card has no saved review findings.");
    const safeFile = resolveReviewDocumentPath(board.dir, file);
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(safeFile)), { preview: true });
    return;
  }
  if (!task) return;
  // F187: a card's board.js verb (runUiAction): every dialog it brings up says first which card asked.
  const askedBy = m.askedBy && typeof m.askedBy === "object" ? m.askedBy as { id?: unknown; title?: unknown } : undefined;
  const asked = askedBy ? `Asked by card ${text(askedBy.id)} (${text(askedBy.title)}).` : undefined;
  const withAsked = (detail?: string) => (asked ? (detail ? `${asked}\n${detail}` : asked) : detail);
  switch (m.type) {
    case "closeStep": {
      const s = task.workflow;
      if (!s?.attempt) throw new Error("This step has not run, so there is no result to close.");
      board.mustOwn(); // before the pickers
      // Plain words (the user, 5 November 2026: "a box that's empty that I don't know what to put in").
      const checks = s.checks?.length ? ` This also confirms: ${s.checks.join("; ")}.` : "";
      const pick = await vscode.window.showQuickPick([
        { label: "accepted", description: `It worked. The steps waiting for it can start.${checks}` },
        { label: "held", description: "Keep it as it is, but do not count it yet. The steps waiting for it keep waiting." },
        { label: "blocked", description: "A prerequisite is missing. Record what is needed; dependents keep waiting." },
        { label: "deferred", description: "The work is postponed. Record why; it does not count as accepted." },
        { label: "not-applicable", description: "Record why this work does not apply. This decision is not a passing result." },
        { label: "failed", description: "It did not work. It is kept, and not run again." },
        { label: "cancelled", description: "It was called off." }], { title: `Record the result of "${task.title}" (attempt ${s.attempt})`, placeHolder: "How did this step go?" });
      if (!pick) return;
      const limitations = await vscode.window.showInputBox({ title: `Notes for "${task.title}" (optional)`, value: "",
        prompt: "Anything still missing or not checked. Leave it empty and press Enter if there is nothing.", placeHolder: "For example: not tested on Linux" });
      if (limitations === undefined) return;
      const r = board.closeStep(task, pick.label as import("./workflow").RunReceipt["outcome"], limitations);
      vscode.window.showInformationMessage(`Entomatical: recorded "${task.title}" as ${r.outcome}. The record is .entomatical/workflow/receipts/${r.attempt}.json in the repository.`);
      return;
    }
    case "approveScope": {
      const scope = task.workflow?.scope;
      if (!scope) throw new Error("This step has no scope to approve.");
      board.mustOwn(); // before the question
      const detail = [`Operations: ${scope.operations.join(", ")}`, `Sources: ${scope.sources.join(", ") || "none"}`, `Destinations: ${scope.destinations.join(", ") || "none"}`,
        `Tool version: ${scope.toolVersion}`, `Bounds: ${scope.bounds}`, scope.expires ? `Expires: ${scope.expires}` : "", scope.binding ? `Manifest: ${scope.binding.manifest}\nEvidence: ${JSON.stringify(scope.binding.evidence)}\nOne dispatch. This approval does not authenticate to a device or prove a hardware-key touch.` : "One dispatch (one touch); a failed attempt is not retried."].filter(Boolean).join("\n");
      const ok = await vscode.window.showWarningMessage(`Approve this exact scope for "${task.title}"?`, { modal: true, detail }, "Approve");
      if (ok === "Approve") board.approveScope(task);
      return;
    }
    case "generateTitle": {
      if (!board.isOwner()) throw new Error("Generate this title in the window that owns the board.");
      if (task.status === "running" || task.status === "needs-input") throw new Error("Wait until the session is idle before generating its title.");
      const previous = task.title;
      const dir = helperRunDir(board.dir);
      // With no Title pick, exactly as before: Haiku is a Claude model, so a Codex task's title is written with the Claude IDE default
      // account, at the CLI's own effort; a Grok or Antigravity task's title on its own account with the agent's default model (run
      // 0db6d1). With a Title pick (F53; the user, 28 November 2026, card 59eb1b: all four providers): its account, model and effort (titleRun).
      const acp = acpAccountOf(board, task.account);
      const titlePick = currentActionPicks().title;
      const run = titlePick ? titleRun(board, task, titlePick) : undefined;
      const configDir = run ? run.route.configDir : acp ? acp.configDir : task.provider ? accountsMod().activeConfigDir() : board.configDirOf(task);
      const progressTitle = run ? (run.kind === "grok" || run.kind === "antigravity" ? `Entomatical: generating title on ${run.says}` : `Entomatical: generating title with ${run.says}`)
        : acp ? `Entomatical: generating title on ${acp.name}` : "Entomatical: generating title with Haiku";
      const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: progressTitle, cancellable: true }, async (_progress, token) => {
        const controller = new AbortController(); allHelpers.add(controller);
        const cancel = token.onCancellationRequested(() => controller.abort());
        const timer = setTimeout(() => controller.abort(), 120_000);
        timer.unref?.();
        try { return await textActionsMod().generateText(dir, "title", `${task.prompt.slice(0, 5000)}\nLatest activity: ${(board.lastReply(task) || "").slice(0, 800)}`, configDir, run ? run.model : acp ? "" : "haiku", "", controller.signal, run ? run.effort || undefined : undefined,
          run ? run.route.via : acp?.via, run ? run.route.fallback : acp ? [] : sessionsMod().otherAccountDirs(configDir)); }
        finally { clearTimeout(timer); cancel.dispose(); allHelpers.delete(controller); }
      });
      if (result.note) useFallbackAccount(result.configDir ?? "", configDir, result.note);
      const current = board.get(task.id);
      if (!current || current.title !== previous) throw new Error("The title changed while generation ran. Your newer title was preserved.");
      const title = result.value.title;
      await applyGeneratedTitle(board, current, title);
      const undo = await vscode.window.showInformationMessage(`Entomatical: title saved as “${title}”.${!current.provider && (current.panel || current.adopted) ? " Reopen the Claude tab if needed." : ""}`, "Undo");
      const forUndo = undo === "Undo" ? board.get(task.id) : undefined;
      if (forUndo && forUndo.title === title) await applyGeneratedTitle(board, forUndo, previous);
      break;
    }
    case "checksRetry":
      board.checks.retry(task);
      break;
    case "scheduleReset": {
      board.mustOwn();
      const rows = accountsMod().accountRows();
      const acctName = task.account || claudeDefaultName() || "";
      const acct = acctName ? board.accountList().find((a) => a.name === acctName) : undefined;
      const row = rows.find((r) => acct
        ? (r.provider ?? "") === (acct.provider ?? "")
          && (acct.provider === "codex" || acct.provider === "antigravity" || sessionsMod().sameFolder(r.configDir ?? "", acct.configDir ?? ""))
        : ((r.email || r.folder) === acctName || r.folder === acctName
          || (r.provider === "grok" && (acctName === `Grok · ${r.folder}` || acctName === `Grok · ${r.email || r.folder}`))
          || (r.provider === "antigravity" && (acctName === "Antigravity" || acctName === "Antigravity · Shared" || acctName === `Antigravity · ${r.email || r.folder}`))
          || (r.provider === "codex" && (acctName === r.folder || acctName === `Codex (${r.folder})` || acctName === `Codex · ${r.email ?? "API key"}`))));
      const advice = row ? usageHistoryMod().resetHeadroomAdvice({ account: acctName, usage: row.usage, weeklyQuota: row.weeklyQuota }) : undefined;
      const at = typeof m.at === "number" && Number.isFinite(m.at) && m.at > Date.now() ? m.at : advice?.nextResetAt;
      if (!at) throw new Error(`No upcoming reset time is known for ${acctName || "this account"}. Refresh usage or use Start directly.`);
      board.scheduleAfterReset(task, at, acctName);
      break;
    }
    case "cancelScheduleReset":
      board.cancelScheduledStart(task);
      break;
    case "checksFix":
      await sendOrPaste(board, task, board.fixPrompt(task));
      break;
    case "openCheckLog": {
      // The host builds the path: the card's latest run folder under .entomatical/checks/<id>, and the command's index there.
      const i = Number(m.index), run = task.checks?.run;
      if (!run || !Number.isInteger(i) || i < 0 || path.dirname(run) !== path.join(board.dir, "checks", task.id)) throw new Error("This card has no check log to open.");
      const file = path.join(run, `check-${i}.log`);
      if (!fs.existsSync(file)) throw new Error("That check wrote no log.");
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(file)), { preview: true });
      break;
    }
    case "writeHandoff":
      // F129: one follow-up asking the session for a handoff doc by the placed guide, in the main checkout's docs/handoffs/.
      board.mustOwn();
      if (task.status === "done") throw new Error("This card is Done: its session has ended, so it has nothing to hand off.");
      if (await sendOrPaste(board, task, board.writeHandoffText(), "the handoff request") === "sent")
        void vscode.window.showInformationMessage(`Entomatical: asked "${task.title}" to write a handoff doc in ${handoffsMod().handoffDir(board.repo)}.`);
      break;
    // Deprecated Done When & Review actions: harmless no-ops for older webview messages.
    case "editDoneWhen":
    case "confirmCondition":
    case "attachEvidence":
    case "clearConfirmation":
    case "reviewWork":
    case "cancelReview":
    case "dismissReview":
    case "setAutoReview":
    case "acceptReview":
      break;
    // F103: the failure notice's Show log opens the Output channel with the error log's lines.
    case "showErrorLog":
      showErrorLog();
      break;
    case "rename": {
      if (!board.isOwner()) throw new Error("Rename this session from the window that owns its board.");
      // F187: board.js rename <id> --title gives the name, so no input box comes up.
      const given = typeof m.title === "string" && m.title.trim() ? m.title.trim() : undefined;
      if (task.provider === "codex" || isAcpProvider(task.provider)) {
        // A reload can replace the object, and a provider switch can edit it in place while the dialog is open.
        const { id, createdAt, openedBy, provider, account, configDir, sessionId, boardSessionId, title: previous } = task;
        const title = given ?? await vscode.window.showInputBox({ prompt: "Rename card", value: previous,
          validateInput: (value) => !value.trim() || /[\r\n\x00-\x1f]/.test(value) ? "Enter a name on one line" : undefined });
        if (title === undefined) return;
        if (!board.isOwner()) throw new Error("Rename this session from the window that owns its board.");
        const current = board.get(id);
        if (!current || current.createdAt !== createdAt) throw new Error("The selected card was removed or replaced while Rename was open.");
        if (current.openedBy !== openedBy || current.provider !== provider || current.account !== account || current.configDir !== configDir ||
            current.sessionId !== sessionId || current.boardSessionId !== boardSessionId) {
          throw new Error("The card's owner, account or session changed. Open Rename again.");
        }
        if (current.title !== previous) throw new Error("The title changed while Rename was open. Your newer title was preserved.");
        board.update(current, { title: title.trim(), named: true });
        if (provider === "codex" && await board.nameThread(current)) {
          const reopened = await board.reopenInCodex(current).catch(() => false);
          vscode.window.showInformationMessage(`Entomatical: Codex's thread is named “${current.title}”${reopened ? ", and its tab was reopened with that title" : ""}.`);
        }
        return;
      }
      const found = task.sessionId ? board.external.get(task.sessionId) : undefined;
      const chain = found ? await ancestors(found) : [];
      let terminal = board.terminal(task);
      if (!terminal && found) {
        for (const candidate of vscode.window.terminals) {
          const pid = await candidate.processId;
          if (pid && chain.includes(pid)) { terminal = candidate; break; }
        }
      }
      if (!task.sessionId || terminal) {
        if (terminal && (task.status === "running" || task.status === "needs-input")) throw new Error("Wait until this session is idle before renaming it.");
        const { id, createdAt, openedBy, provider, account, configDir, sessionId, boardSessionId, title: previous } = task;
        const title = given ?? await vscode.window.showInputBox({ prompt: "Rename session", value: previous,
          validateInput: (value) => !value.trim() || /[\r\n\x00-\x1f]/.test(value) ? "Enter a session name on one line" : undefined });
        if (title === undefined) return;
        if (!board.isOwner()) throw new Error("Rename this session from the window that owns its board.");
        const current = board.get(id);
        if (!current || current.createdAt !== createdAt) throw new Error("The selected card was removed or replaced while Rename was open.");
        if (current.openedBy !== openedBy || current.provider !== provider || current.account !== account || current.configDir !== configDir ||
            current.sessionId !== sessionId || current.boardSessionId !== boardSessionId) {
          throw new Error("The card's owner, account or session changed. Open Rename again.");
        }
        if (current.title !== previous) throw new Error("The title changed while Rename was open. Your newer title was preserved.");
        if (terminal) {
          if (terminal.exitStatus !== undefined) throw new Error("The session terminal closed while Rename was open.");
          if (current.status === "running" || current.status === "needs-input") throw new Error("Wait until this session is idle before renaming it.");
          terminal.sendText(boardMod().paste(`/rename ${title.trim()}`), false);
        } else board.update(current, { title: title.trim(), named: true });
        return;
      }
      if (found && !chain.includes(process.pid)) {
        // F41: a background session is in no window. Once Resume or Switch account has continued it on the board, Rename works.
        const background = board.backgroundRefusal?.(task); // ?.: the stand-in boards of older handler tests lack it; Board always has it
        throw new Error(background ? `${background} Then rename it.` : "This session runs in another window. Rename it there; Entomatical will pick up its new name.");
      }
      // F187: Claude Code's panel takes the new name only in its own Rename box, which no command fills in.
      if (given) throw new Error(`Card ${task.id} runs in Claude Code's panel, whose own Rename box takes the name; board.js cannot fill it in. Ask the user to rename it there.`);
      if (!found) await board.openInPanel(task, panelHistoryDir());
      const runCmd = boardMod().claudeCommand ?? ((cmd: string, ...args: unknown[]) => vscode.commands.executeCommand(cmd, ...args));
      await runCmd("claude-vscode.primaryEditor.open", task.sessionId);
      await runCmd("claude-vscode.renameSessionTab");
      return;
    }
    case "start":
      if (task.status === "done") throw new Error("This task has already finished.");
      board.mustOwn(); // first: in another window Use panel would set this profile's claudeProcessWrapper, then Start would refuse
      // Old cards and already-rendered Start buttons can still request a launch after Reopen.
      // Use the saved conversation's normal Resume path, including its provider and account checks.
      if (!queuedStart && task.status === "review" && !task.cancelled
          && (task.cardTerminalStarted || task.providerPanel || (task.sessionId && !["grok", "antigravity"].includes(String(task.provider))))
          && (task.metaLordReopenedAt || (task.merged && !task.worktree))) {
        await handle(board, { type: "resume", id: task.id, openIn: m.launchIn }, recordPrompt);
        break;
      }
      if (!queuedStart) {
        const limit = board.taskLimit?.(task);
        if (limit) {
          const modelLabelText = limit.model ? (!task.provider ? modelsMod().claudeLabel(task.model || limit.model) : task.model || limit.model) : undefined;
          const pick = await vscode.window.showWarningMessage(
            limitsMod().formatStartPrompt(task.account ?? "This account", limit, modelLabelText),
            { modal: true },
            "Start anyway",
            "Switch account",
          );
          if (pick === "Switch account") { await handle(board, { type: "switchAccount", id: task.id }); break; }
          if (pick !== "Start anyway") break;
        }
      }
      if ((m.launchIn === "panel" || m.launchIn === "terminal") && !task.headless && !task.orchestrator && !task.openedBy && !task.workflow && !task.cardTerminal && !task.sessionId && !task.providerPanel && !task.cardTerminalStarted) {
        if (task.launchIn !== m.launchIn) board.update(task, { launchIn: m.launchIn });
      }
      profileFirst(board, task); // before Use panel can write claudeProcessWrapper, naming, or anything else
      if (!queuedStart && task.held) {
        if (task.openedBy || task.orchestrator) {
          const wait = board.startWait(task);
          if (wait) throw new Error(wait);
        } else board.update(task, { held: undefined, launchError: undefined, startRetryAt: undefined }); // ordinary manual Start may override its queue
      }
      plans.get(task.id)?.abort(planHelperMod().PLAN_CANCELLED); // Plan first (F78): Start on a planning card runs the task itself, so its planner ends
      // Only an ordinary card opens the provider's own terminal or panel; a headless, orchestrator or worker card runs unattended below (runHeadlessAcp).
      if (["grok", "antigravity"].includes(String(task.provider)) && !(task.headless || task.orchestrator)) {
        if (task.providerPanel) throw new Error("Use Focus to open this card's provider panel.");
        if ((task as typeof task & { cardTerminalStarted?: boolean }).cardTerminalStarted) throw new Error("This card already has a terminal. Use Resume.");
        if (task.sessionId) throw new Error("This task has already started.");
        // F131: Start opens an ordinary card in its provider's extension panel where that is this window's default.
        // ?.: the stand-in boards of older handler tests lack it; Board always has it.
        if (board.startsInProviderPanel?.(task)) { await board.startInProviderPanel(task); break; }
        if (task.launchIn === "panel") throw new Error("The provider's panel is unavailable in this window. Select Terminal beside Start.");
        await board.startCardTerminal(task);
        break;
      }
      // An orchestrator with a card terminal (Claude or Codex, 18 November 2026) starts in it below. A card the board runs by itself (a
      // run's child, a plan's model-reviewed root, a Codex orchestrator saved without one) starts as the board starts it: Grok and
      // Antigravity headless, Claude and Codex in their card terminal (the user, 8 December 2026).
      if (task.headless || task.openedBy || task.planRun?.review === "model" || (task.orchestrator && task.provider && !task.cardTerminal)) { await board.startManaged(task); break; }
      // Codex runs in a terminal only; so does a step that asks the owner to authenticate (never the panel's unattended first turn), and
      // an orchestrator: the board can type its notices into a terminal, never into the panel (Board.canDeliver). One the user chose the
      // panel for (F132) starts there and hears its notices through board.js listen. Where there is no panel to use (usePanel: Use
      // Terminal Instead, no Claude Code extension) it is a terminal orchestrator after all: it gets its card terminal back before it
      // starts, so the card says where it is.
      const wantsPanel = task.provider !== "codex" && !task.cardTerminal && !!task.orchestrator && board.orchestratorInPanel(task); // a card with a card terminal is not asked
      if (task.provider !== "codex" && task.launchIn !== "terminal" && !task.cardTerminal && (!task.orchestrator || wantsPanel) && !(task.workflow && workflowMod().interactive(task.workflow)) && await usePanel()) await board.startInPanel(task);
      else {
        if (task.provider !== "codex" && task.launchIn === "panel") throw new Error("Claude Code's panel is unavailable in this window. Select Terminal beside Start.");
        if (wantsPanel) board.setOrchestratorPanel(task, false);
        (await board.start(task))?.show(task.launchIn !== "terminal"); // a Codex task in editor mode has no terminal
      }
      break;
    case "open": {
      const quiet = m.quiet === true;
      const timer = clickTimer("Focus", task, m.sentAt);
      if (quiet && !task.worktree && !task.adopted) { timer.done(); break; }
      const term = (task.cliEditorTab && board.cliTabs.get(task.id)) || board.terminal(task);
      const found = task.sessionId ? board.external.get(task.sessionId) : undefined;
      try {
        if (task.providerPanel && !task.cardTerminalStarted) { await board.openProviderPanel(task); timer.mark("opened its provider panel"); } // F131: its conversation in the extension's panel
        else if (task.headless && !task.takenOver && task.sessionId) { await headlessActivity!.open(task); timer.mark("opened its activity"); }
        else if (term) { term.show(); timer.mark("showed its terminal"); }
        else if (task.codexEditor) { await board.openInCodex(task); timer.mark("opened it in Codex"); }
        else if (found) await openFound(found, task.sessionId!, timer);
        else if (wrapperIsOn() && board.canResumeInPanel(task) && (!task.orchestrator || board.orchestratorInPanel(task))) { await board.openInPanel(task, panelHistoryDir()); timer.mark("opened it in the panel"); } // an orchestrator's session belongs in a terminal (Resume), unless the user chose the panel for it (F132)
        else if (!quiet) vscode.window.showInformationMessage("Entomatical: no live session for this task. Use Resume.");
        timer.done();
      } catch (e) { timer.done("failed"); if (!quiet) throw e; }
      break;
    }
    case "setAcpOption":
      (board as unknown as { selectAcpOption: (task: import("./board").Task, id: string, value: string) => void }).selectAcpOption(task, text(m.optionId), text(m.value));
      break;
    case "stop":
      // Audit of 4 December 2026, finding 15: a turn only Codex's editor holds has nothing to end; this click says it is over.
      // F37: with the Codex panel relay on, a crash-cut turn the panel no longer has is treated the same way (Board.userStop).
      await board.userStop(task);
      break;
    case "handBack":
      break;
    case "resume": {
      const resumeLimit = board.taskLimit?.(task);
      if (resumeLimit) {
        const modelLabelText = resumeLimit.model ? (!task.provider ? modelsMod().claudeLabel(task.model || resumeLimit.model) : task.model || resumeLimit.model) : undefined;
        const pick = await vscode.window.showWarningMessage(
          limitsMod().formatStartPrompt(task.account ?? "This account", resumeLimit, modelLabelText),
          { modal: true },
          "Start anyway",
          "Switch account",
        );
        if (pick === "Switch account") { await handle(board, { type: "switchAccount", id: task.id }); break; }
        if (pick !== "Start anyway") break;
      }
      profileFirst(board, task); // before a headless card is converted to a taken-over one
      // An in-card terminal that was interrupted (Stop, exit, window reload) continues in a new terminal on the same card and worktree;
      // an Antigravity one opens the same conversation again (Board.startCardTerminal).
      if (task.provider === "grok" || task.provider === "antigravity") {
        if (!task.cardTerminalStarted) {
          // A card in its provider's panel resumes there: its conversation is opened, never replaced.
          if (!task.providerPanel) throw new Error("This card has no terminal to resume.");
          await board.openProviderPanel(task);
          break;
        }
        board.mustOwn();
        await board.startCardTerminal(task, true);
      } else if (await resumeTask(board, task, m.openIn === "panel" || m.openIn === "terminal" ? m.openIn : undefined) !== "continued") break; // F132: the pick beside Resume
      break;
    }
    case "profileDefaults": {
      // O5: show exactly what the card would inherit, then record the user's explicit choice on the card. Nothing is started here.
      board.mustOwn();
      const preview = board.inheritedBy(task), { items, unknown } = preview, pick = "Run with Provider defaults instead";
      const detail = [
        "The card drops its strict profile and inherits what the account is set up with:",
        ...(items.length ? items.map((x) => `- ${x}`) : ["- nothing Entomatical can list"]),
        ...(unknown.length ? [`Not listed: ${unknown.join(", ")}.`] : []),
      ].join("\n");
      if (await vscode.window.showWarningMessage(`Run "${task.title}" with Provider defaults?`, { modal: true, detail }, pick) === pick) board.useProviderDefaults(task, preview);
      break;
    }
    case "handoffContinue": {
      board.mustOwn();
      if (task.status === "done") throw new Error("This card is Done: its session has ended, so it has nothing to hand off.");
      if (task.pendingHandoff || completingHandoff.has(task.id)) throw new Error("A handoff is already in progress on this card.");
      profileFirst(board, task);
      const scan = accountsMod().rescan();
      scan.catch(() => undefined);
      type HandoffPick = SwitchPick & { mode: "fresh" | "switch" };
      const buildPicks = (): HandoffPick[] => [
        {
          label: "Fresh session (same account)",
          description: task.account || "current account",
          detail: "Write a handoff doc, then start a fresh session in this worktree on the same account",
          mode: "fresh",
        },
        ...buildSwitchAccountPicks(board, task, { includeLimited: false }).map((p) => ({ ...p, mode: "switch" as const })),
      ];
      let picks = buildPicks();
      if (picks.length <= 1) { await scan; picks = buildPicks(); }
      const pick = await vscode.window.showQuickPick(picks, {
        title: `Handoff & switch "${task.title}"`,
        placeHolder: "Pick a fresh session or another account to continue on",
      });
      if (!pick) break;
      if (pick.mode === "switch" && pick.account) {
        await scan;
        board.canSwitch(task, pick.account.name);
        board.backgroundToMove(task, pick.account.name);
      }
      board.mustOwn();
      const current = board.get(task.id);
      if (!current) break;
      const running = board.own().includes(current.id);
      const ext = !running && current.sessionId ? board.external.get(current.sessionId) : undefined;
      const background = !running ? board.background(current) : undefined;
      const panelHere = !background && !!ext?.pid && (await ancestors(ext)).includes(process.pid);
      if (ext && !panelHere && !background) throw new Error("This session is open in another window. Close it there, then switch.");
      const isLive = running || panelHere || !!background || board.live().includes(current.id);
      const isResumable = !isLive && (
        !!(current.headless && current.sessionId)
        || !!(current.providerPanel && !current.cardTerminalStarted && board.panelTakesFollowUp?.(current))
        || (!current.provider && !!current.sessionId && board.everReady(current))
        || !!current.cardTerminalStarted
      );
      if (!isLive) {
        const dir = handoffsMod().handoffDir(board.repo);
        const reply = board.finalReply?.(current) ?? board.lastReply?.(current);
        const recentSince = Math.max(Date.parse(current.createdAt || "") || 0, (Date.parse(current.statusAt ?? current.updatedAt ?? "") || Date.now()) - 300_000);
        const recentHandoff = handoffContinueMod().findWrittenHandoff(dir, recentSince, reply);
        if (recentHandoff) {
          board.startPendingHandoff(current, pick.mode, pick.account?.name);
          await completePendingHandoffAndStart(board, current, recentHandoff);
          break;
        }
        if (isResumable) {
          const choice = await vscode.window.showInformationMessage(
            `Entomatical: "${current.title}" is stopped. Ask its session to write a handoff doc first, or continue now without waiting?`,
            { modal: true },
            "Ask session to write handoff",
            "Continue now without waiting",
          );
          if (choice === "Continue now without waiting") {
            board.startPendingHandoff(current, pick.mode, pick.account?.name);
            await completePendingHandoffAndStart(board, current, undefined);
            break;
          }
          if (choice !== "Ask session to write handoff") break;
        } else {
          board.startPendingHandoff(current, pick.mode, pick.account?.name);
          await completePendingHandoffAndStart(board, current, undefined);
          break;
        }
      }
      board.startPendingHandoff(current, pick.mode, pick.account?.name);
      try {
        const sent = await sendOrPaste(board, current, board.writeHandoffText(), "the handoff request");
        if (sent === "sent") {
          const targetLabel = pick.mode === "switch" ? `on ${pick.account!.name}` : "in a fresh session";
          void vscode.window.showInformationMessage(`Entomatical: asked "${current.title}" to write a handoff doc; it will continue ${targetLabel} once it finishes.`);
        }
      } catch (e) {
        const failed = board.get(current.id);
        if (failed?.pendingHandoff) board.update(failed, { pendingHandoff: undefined });
        throw e;
      }
      break;
    }
    case "switchAccount": {
      // When the task's account has reached its limit: move it to another signed-in account (Claude, Codex, Grok or Antigravity), then start or resume it there.
      board.mustOwn(); // first: in another window "Stop and switch" would end the session, then switchAccount would refuse
      profileFirst(board, task); // nothing is stopped; Board.switchAccount checks the target account too
      // A folder may have been logged into another login since the board last asked. The picker opens at once from the accounts known
      // now (the user, 4 December 2026: waiting for these checks, one CLI per account, held it back for seconds); the pick is checked
      // against them before anything is stopped or moved (canSwitch below).
      const scan = accountsMod().rescan();
      scan.catch(() => undefined); // a cancelled picker does not wait for it; a failed check is reported after a pick, as before
      const switchPicks = () => buildSwitchAccountPicks(board, task, { includeLimited: true });
      let picks = switchPicks();
      if (!picks.length) { await scan; picks = switchPicks(); } // nothing known yet (just after a reload): only then wait for the checks
      if (!picks.length) throw new Error("No other signed-in account. Add or sign in an account under Accounts first.");
      // F187: board.js switch-account <id> --account A names the account, so the pick does not come up; the dialogs after it stay.
      const named = typeof m.account === "string" && m.account.trim() ? m.account.trim().toLowerCase() : undefined;
      const pick = named ? picks.find((p) => p.account?.name.toLowerCase() === named) : await vscode.window.showQuickPick(picks, { title: `Move "${task.title}" to another account`,
        placeHolder: task.sessionId ? "Pick the account to continue on" : "Pick the account to start on" });
      if (named && !pick) throw new Error(`switch-account: ${m.account} is not another signed-in account for this card. Valid accounts: ${picks.flatMap((p) => p.account ? [p.account.name] : []).join(", ")}`);
      if (!pick || !pick.account) break;
      if (named && pick.limit) throw new Error(limitsMod().formatRefusalFor(pick.account.name, pick.limit, pick.limit.model ?? undefined));
      if (pick.limit) {
        const modelLabelText = pick.limit.model ? (!pick.account.provider ? modelsMod().claudeLabel(task.model || pick.limit.model) : task.model || pick.limit.model) : undefined;
        void vscode.window.showWarningMessage(`Entomatical: ${limitsMod().formatRefusalFor(pick.account.name, pick.limit, modelLabelText)}`);
        break;
      }
      await scan;
      // Every refusal of switchAccount, before the confirmation and before a session is stopped. fresh: a new session in the same worktree.
      const fresh = board.canSwitch(task, pick.account.name);
      const running = board.own().includes(task.id);
      // The CLI lists the board's own terminals in `external` too, so only a session the board did not start is "elsewhere". A Claude
      // panel of this window is a child of this extension host: the board ends it itself and resumes the task on the new account
      // (the user, 30 October 2026); another window's session is still refused. A background session (Claude Code's daemon hosts it,
      // no window does) is ended by the board too, and so are the background sessions this card started, which move with it
      // (F41, the user, 26 November 2026).
      const live = !running && task.sessionId ? board.external.get(task.sessionId) : undefined;
      const background = !running ? board.background(task) : undefined;
      const panelHere = !background && !!live?.pid && (await ancestors(live)).includes(process.pid);
      if (live && !panelHere && !background) throw new Error("This session is open in another window. Close it there, then switch.");
      const started = board.backgroundToMove(task, pick.account.name); // its refusals too, before the confirmation
      const other = (pick.account.provider ?? "") !== (task.provider ?? "");
      if (running || panelHere || background || started.length || fresh) {
        const to = pick.account.provider ? ({ codex: "Codex", grok: "Grok", antigravity: "Antigravity" } as Record<string, string>)[pick.account.provider] : "Claude";
        const detail = [running && "Its running session is stopped first.", panelHere && "Its session in the Claude panel is ended first, and the task reopens there on the new account.",
          background && "Its background session is stopped first, and the task resumes on the new account.",
          started.length && `${started.length} background session${started.length === 1 ? "" : "s"} it started will be stopped and moved to the new account too. Press Resume on a moved card to continue it.`,
          fresh && `${other ? `${to} cannot continue this conversation` : "This account cannot continue the saved conversation"}, so a new ${to} session starts in the same worktree with the task's prompt. The work so far stays in the worktree, and the new session is told to check it first.`,
          other && `The model and effort go back to ${to}'s defaults unless ${to} offers the same ones.`].filter(Boolean).join(" ");
        const button = fresh ? "Start new session" : "Stop and switch";
        const ok = await vscode.window.showWarningMessage(`Move "${task.title}" to ${pick.label}?`, { modal: true, detail: withAsked(detail) }, button);
        if (ok !== button) break;
      }
      board.mustOwn(); // again: the window may have lost the board while the pickers were open
      await stopCardSessionForMove(board, task, pick.account.name, started);
      const next = board.switchAccount(task, pick.account.name);
      await handle(board, { type: next, id: task.id });
      break;
    }
    case "changes": {
      const { diff, untracked } = await board.changes(task);
      const note = untracked.length ? `# Untracked files (not in the diff): ${untracked.join(", ")}\n\n` : "";
      const doc = await vscode.workspace.openTextDocument({ content: note + (diff || "No tracked changes yet."), language: "diff" });
      await vscode.window.showTextDocument(doc, { preview: true });
      break;
    }
    case "merge": {
      board.mustOwn(); // before the question
      // Phase 4: a governed child's Merge integrates its exact submission into its opener's branch (the run branch), never the target.
      if (task.governedBy && !task.governed) { // every governed child carries governedBy from creation (phase 3)
        const fin = finishMod();
        const r = await board.readiness(task, "integrate");
        const blocking = r.reasons.filter((x) => !x.ack), acks = r.reasons.filter((x) => x.ack);
        if (blocking.length) throw new Error(fin.readinessText({ ...r, reasons: blocking }));
        const confirmed = fin.confirmationFor(r);
        // An uncertain earlier integration into the same branch: the user checks it and acknowledges, or nothing more is integrated there.
        if (acks.length && await vscode.window.showWarningMessage("Acknowledge before Integrate?", { modal: true, detail: withAsked(acks.map((x) => `- ${x.text}`).join("\n")) }, "Acknowledge") !== "Acknowledge") break;
        const ok = await vscode.window.showWarningMessage(`Integrate "${task.title}" into ${r.destination!.branch} (its run branch, not ${await gitMod().git(board.repo, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "the target")})?`,
          { modal: true, detail: [...(asked ? [asked] : []), `Run ${r.run}, card ${r.card}. Submitted ${r.candidate}, merged into ${r.destination!.card}'s ${r.destination!.branch} at ${r.destination!.head}; then its worktree is removed.`, ...r.notes.map((n) => `Note: ${n}.`)].join("\n") }, "Integrate");
        if (ok === "Integrate") await board.finish(task, "merge", confirmed);
        break;
      }
      const target = await gitMod().git(board.repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
      const message = `Merge "${task.title}" (${task.branch}) into ${target}, then remove its worktree?`
        + (await board.parentCommits(task) ? ` This includes its parent's commits that are not in ${target} yet.` : "")
        + (task.asana ? ` A comment with the last reply (up to 3,000 characters) will be posted to the Asana task "${task.asana.name}".` : "")
        + (task.obsidian ? ` The last reply (up to 3,000 characters) will be appended to the Obsidian note "${task.obsidian.note}".` : "");
      const ok = await vscode.window.showWarningMessage(message, { modal: true, detail: withAsked() }, "Merge");
      if (ok === "Merge") {
        const branch = task.branch, reply = board.finalReply(task);
        await board.finish(task, "merge");
        if (task.asana) { activateAsanaStore(); await asanaBoardMod().commentOnFinish(task, branch, reply); }
        if (task.obsidian) { activateObsidianStore(); await obsidianBoardMod().appendOnFinish(task, branch, reply); }
      }
      break;
    }
    case "asana":
      activateAsanaStore();
      await asanaBoardMod().pickAsanaLink(board, task);
      break;
    case "obsidian":
      activateObsidianStore();
      await obsidianBoardMod().pickObsidianLink(board, task);
      break;
    case "createPr":
      await createGithubPrFlow(board, task, asked);
      break;
    case "openPullRequest": // F191: the pull request Finish opened, as F176's "Open PR" opens one
      if (task.pullRequest && /^https?:\/\//i.test(task.pullRequest)) void vscode.env.openExternal(vscode.Uri.parse(task.pullRequest));
      break;
    case "finish": {
      const fin = finishMod();
      // "Try fixing it" (the user, 4 December 2026): the card fixed what stopped his Finish and asked to finish (finishRetry). His Finish
      // runs again without its dialog, which he confirmed before it stopped; the grant ends as it starts (Board.completeHeld).
      const retry = m.retry === true && !!task.finishFix?.asked;
      const timer = clickTimer("Finish", task, m.sentAt); // its line ends where the dialog comes up
      const branch = task.branch, reply = board.finalReply(task); // read before Finish clears the worktree
      timer.mark("read its last reply");
      try {
        const notes = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Entomatical: finishing "${task.title}"` }, (progress) =>
          board.complete(task, async (plan, related, state) => {
            timer.mark("checked the task");
            const tell = related.filter((t) => !state.waiting.includes(t));
            const reported = [
              task.asana ? `Add a comment with the session's last reply to the Asana task "${task.asana.name}".` : "",
              task.obsidian ? `Append up to 3,000 characters of the session's last reply to the Obsidian note "${task.obsidian.note}".` : "",
            ];
            const work = state.stops?.length ? `Stop this task's work under way (${state.stops.join("; ")})` : "";
            const grokClose = task.provider === "grok" && task.providerPanel?.conversation && !task.cardTerminalStarted;
            const stop = grokClose ? `${work ? work + ". " : ""}Close this card's Grok session if it is open and wait for its process to end.`
              : work ? (!state.open ? `${work}.` : state.asking ? `${work}, close its session, which is waiting on a prompt (the prompt goes unanswered), and wait for its process to end.`
              : `${work}, close its session and wait for its process to end.`)
              : !state.open ? "" : state.asking ? "Close this task's session, which is waiting on a prompt (the prompt goes unanswered), and wait for its process to end."
              : "Close this task's session tab and wait for its process to end.";
            let steps: string[];
            if (!plan) steps = [stop, `Its branch ${task.branch} no longer exists, so there is nothing to merge.`, "Delete what is left of its worktree folder and move the card to Done.", ...reported];
            else if (state.cleanupOnly) steps = [stop,
              `Its work is already ${fin.landedWhere(state.cleanupOnly)}. Nothing is committed, merged, pushed or uploaded again.`,
              `Last time its worktree was kept because ${state.cleanupOnly.why}`,
              `Wait for what the card still runs there to end, and check that the folder holds nothing written since. If something still uses it, or it holds new files or commits, it is kept as it is and Finish says why.`,
              `Delete the worktree and branch ${task.branch}, and move the card to Done.`, ...reported];
            else {
              const files = plan.dirty.map(fin.statusPath);
              const remote = plan.remote && `${plan.remote}/${plan.remoteBranch}`;
              const landed = state.landed;
              const vault = plan.vault, noHelper = vault && fin.vaultHelperMissing(vault);
              steps = [
                stop,
                state.restore ? `Its worktree folder is gone, so check ${task.branch} out there again (uncommitted work in the folder went with it; the branch's commits are kept).` : "",
                files.length ? `Commit ${files.length} uncommitted file${files.length === 1 ? "" : "s"} (${files.slice(0, 8).join(", ")}${files.length > 8 ? ", …" : ""}), with a message Claude Haiku writes from the changes.` : "",
                landed ? `Nothing to merge: ${remote || plan.target} already has every commit on ${task.branch}.` : "",
                landed && remote && plan.commits.length ? `Update ${plan.target} here from ${remote}.` : "",
                landed ? "" : remote ? `Merge the latest ${remote} into ${task.branch}, in its worktree. A conflict is resolved by Claude without a tab, continuing this task's conversation.`
                  : `Merge ${plan.target} into ${task.branch}, in its worktree. A conflict is resolved by Claude without a tab, continuing this task's conversation.`,
                landed ? "" : remote ? `Push to ${remote} (remote first), then update ${plan.target} here from it.`
                  : vault ? `Merge ${task.branch} into ${plan.target} here. No git remote is fetched or pushed: this repo's Finish destination is ${vault.name}.`
                  : `Merge ${task.branch} into ${plan.target} (no remote is set for ${plan.target}).`,
                !landed && remote && plan.overlap.length ? `${plan.target} here has uncommitted changes to ${plan.overlap.join(", ")}, which this task also changes; if git cannot update it, Finish tells you and leaves them alone.` : "",
                !landed && !remote && plan.overlap.length ? `${plan.target} here has uncommitted changes to ${plan.overlap.join(", ")}, which this task also changes; commit or stash them first, or the merge stops.` : "",
                tell.length ? `Tell ${tell.map((t) => `"${t.title}"`).join(", ")} that this task is going away.` : "",
                state.waiting.length ? `${state.waiting.map((t) => `"${t.title}"`).join(", ")} ${state.waiting.length === 1 ? "is" : "are"} waiting on a prompt, so ${state.waiting.length === 1 ? "it is" : "they are"} not told.` : "",
                `Delete the worktree and branch ${task.branch}, and move the card to Done.`,
                !vault ? "" : noHelper ? `Upload ${plan.target} to ${vault.name}: not now, because ${noHelper}. ${plan.target} stays merged here with the upload pending.`
                  : `Upload ${plan.target} to ${vault.name} by running ${vault.display} in a terminal. It asks for your PIN and a touch.`,
                ...reported,
              ];
            }
            const lines = [...steps.filter(Boolean).map((s, i) => `${i + 1}. ${s}`), "", "Each step runs only if the earlier ones succeed. If one fails, Finish stops, tells you why and keeps the worktree."
              // A cleanup-only Finish reaches no remote and starts no upload (M-02), so neither sentence is shown, and nothing is approved.
              + (plan?.remote && !state.cleanupOnly ? ` If ${plan.remote} does not accept it, this task's session is asked whether to fix the cause.` : "")
              + (plan?.vault && !state.cleanupOnly ? ` The upload is the exception: if it does not finish (a timeout, a refusal, a closed terminal), ${plan.target} stays merged here, the card says the upload is pending, and "Entomatical: Upload to Vault" tries it again.` : "")];
            const yes = "Finish";
            const title = `Finish "${task.title}"?`;
            timer.done("then its dialog came up");
            if (retry) return true; // no upload without his PIN at hand: a vault repo's upload stays pending, as Finish's notes say
            if ((await vscode.window.showWarningMessage(title, { modal: true, detail: withAsked(lines.join("\n")) }, yes)) !== yes) return false;
            return plan?.vault && !state.cleanupOnly ? { upload: true } : true; // FR2: the vault and its command were among the steps he just read
          }, (text) => { if (text === "Checking the task") timer.mark("got ready to check"); progress.report({ message: text }); },
          async (t) => { await closeClaudeTab(board, t); }, undefined, { pick: currentActionPicks().finish, ...(task.governed ? { authorize: governedAuthorization } : {}) }));
        timer.done("with no dialog"); // a governed run's Finish
        const latest = board.get(task.id) ?? task;
        if (notes) {
          if (latest.asana) { activateAsanaStore(); await asanaBoardMod().commentOnFinish(latest, branch, reply); }
          if (latest.obsidian) { activateObsidianStore(); await obsidianBoardMod().appendOnFinish(latest, branch, reply); }
        }
        // FR2: a vault repo's Finish says where the work is: uploaded, or merged here with the upload pending (its note), which Upload to Vault tries again.
        const vault = notes ? latest.vault : undefined;
        if (notes && vault && vault.state !== "uploaded") void Promise.resolve(vscode.window.showWarningMessage(`Entomatical: "${latest.title}" is finished. ${notes.join(" ")}`, UPLOAD_TO_VAULT))
          .then((pick) => (pick ? uploadToVault(board, board.get(task.id) ?? latest) : undefined)).then(undefined, (e) => vscode.window.showErrorMessage(`Entomatical: ${e instanceof Error ? e.message : String(e)}`));
        else if (notes && notes.length) void vscode.window.showWarningMessage(`Entomatical: "${latest.title}" is finished. ${notes.join(" ")}`);
        if (notes && vault?.state === "uploaded") void vscode.window.showInformationMessage(`Entomatical: "${latest.title}" is finished. ${fin.vaultStatus(vault)}`);
      } catch (e) {
        timer.done("stopped before its dialog"); // nothing once the dialog came up
        // the user, 4 December 2026: every Finish that stops offers Close, Show Output and Try fixing it, the remote's refusal (11 November:
        // its session was asked at once) and a conflict the resolver left (29 November) included. Modal, so a stopped Finish he started
        // cannot be missed; a retry the card asked for (no click of his) gets a notification that waits for him instead.
        const shown = finishFailed(board, task.id, e, retry ? "retry" : "button");
        if (!retry) await shown;
      }
      break;
    }
    case "discard": {
      board.mustOwn(); // before the question
      const ok = await vscode.window.showWarningMessage(`Throw away "${task.title}": its worktree and branch, including any uncommitted work?`, { modal: true, detail: withAsked() }, "Discard");
      if (ok === "Discard") await board.finish(task, "discard");
      break;
    }
    case "done":
      // A checks-reviewed plan card runs no session by design: Finish merges its steps; "never started" misled (Windows, 5 November 2026).
      if (task.planRun?.review === "checks" && !board.everReady(task)) throw new Error("This plan card runs no session: the board checks its steps and merges them here. Press Finish when every step is Done.");
      // A cancelled card may go to Done: it keeps `cancelled`, so it still earns no completion credit (25 November 2026).
      if ((task.openedBy || task.orchestrator) && !task.cancelled && !board.everReady(task)) throw new Error("This card never started. Cancel it to preserve it without completion credit.");
      plans.get(task.id)?.abort(planHelperMod().PLAN_CANCELLED);
      board.update(task, { status: "done" });
      break;
    // Plan first (F78): Plan again, or Plan with these answers (an empty answer takes the planner's suggestion). A refusal throws here;
    // after that every outcome is on the card and in the planner's own tab.
    case "planCard":
      await planCard(board, task, { answers: task.planHelp?.state === "questions" ? planAnswers(m.answers, task.planHelp.questions) : [] });
      break;
    case "cancelPlanning": {
      const live = plans.get(task.id);
      if (live) live.abort(planHelperMod().PLAN_CANCELLED);
      // No planner of this window holds it (the window that ran it closed, and the board has not marked it yet): the card says so now.
      else if (task.planHelp?.state === "running") board.update(task, { planHelp: { ...task.planHelp, state: "cancelled", error: planHelperMod().PLAN_CANCELLED } });
      break;
    }
    case "cancel":
      if (board.live().includes(task.id)) throw new Error("Stop the card before cancelling it.");
      plans.get(task.id)?.abort(planHelperMod().PLAN_CANCELLED);
      board.checks.stop(task);
      board.update(task, { cancelled: true, held: undefined, status: "review" }, undefined, true);
      board.dependentsCancelled(task); // F82: the opener of a card waiting on this one is told it cannot start, as with board.js cancel
      break;
    case "previewPlanLimits":
      board.previewPlanLimits(task, m.preview, m.caps);
      break;
    case "approvePlan": {
      if (m.caps !== undefined) throw new Error("Review the updated limits before approving the plan.");
      // Phase 3: a governed run is the user's choice in this row; its limits have no defaults (O2) and its profiles are pinned now.
      const govern = m.governed == null ? undefined : () => board.govern(task, m.governed, (id) => profilesMod().pin(profileFiles(board), id), (ref) => councilMod().pinCouncil(councilFile(board), ref, (id) => profilesMod().pin(profileFiles(board), id)));
      await board.approvePlan(task, { preview: m.preview, pressureWatchers: m.pressureWatchers === true, govern });
      break;
    }
    case "editPlan":
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(board.planFile(task))), { preview: false });
      break;
    case "report": {
      const doc = await vscode.workspace.openTextDocument({ content: reportText(board, task), language: "markdown" });
      await vscode.window.showTextDocument(doc, { preview: true });
      break;
    }
    case "council":
      await councilAction(board, task);
      break;
    case "makeOrchestrator": {
      // F117: the board sends the brief; a session it cannot wake (a panel) reads it with board.js receive, so the user is told to say so.
      const sent = board.makeOrchestrator(task);
      vscode.window.showInformationMessage(`Entomatical: "${task.title}" can delegate after you approve its plan. ${sent ? "The board sent its session the instructions." : "The instructions are queued. A panel session can read them with node ~/.entomatical/board.js receive."}`);
      break;
    }
    case "pauseRun":
      board.pauseRun(task);
      break;
    case "resumeRun":
      board.resumeRun(task);
      break;
    case "stopRun": {
      const n = board.liveRun(task).length;
      if (!n) { vscode.window.showInformationMessage(`Entomatical: nothing in "${task.title}" is running.`); break; }
      const ok = await vscode.window.showWarningMessage(`Stop ${n} session${n === 1 ? "" : "s"} in "${task.title}"? Worktrees and branches are kept.`, { modal: true, detail: withAsked() }, "Stop run");
      if (ok === "Stop run") board.stopRun(task);
      break;
    }
    case "archiveRun": {
      // F75: one dialog, then the board checks every card for unmerged work and refuses with the list (nothing moves then).
      board.mustOwn(); // before the question
      const n = 1 + (board.runSummaryOf(task)?.children.length ?? 0);
      const ok = await vscode.window.showWarningMessage(`Archive "${task.title}"? ${n} cards leave the board; nothing is deleted.`, { modal: true,
        detail: withAsked("Its cards move to .entomatical/archive with the run's report. Archived runs at the foot of the Done column can restore them.") }, "Archive run");
      if (ok === "Archive run") await board.archiveRun(task);
      break;
    }
    case "reopen":
      if (board.reopenTask) board.reopenTask(task);
      else board.update(task, { status: "review", discarded: undefined });
      break;
    case "metaLordMuteCard":
      board.setCardMetaLordMuted(task, !!m.muted);
      break;
    case "metaLordResetCard":
      board.resetCardMetaLord(task);
      break;
    case "delete": {
      board.mustOwn(); // before the question, as Start and Switch account do (F45): a window that does not own the board changes nothing
      if (board.tasks.some((t) => t.parentId === task.id)) throw new Error("Delete its subtasks first."); // before the modal: remove() would say so only after the discard
      const keep = task.branch ? "Delete card, keep worktree" : "Delete";
      const choices = task.branch ? [keep, "Delete card and worktree"] : [keep];
      const detail = [task.branch && await board.hasUncommitted(task) && `Its worktree has uncommitted or untracked changes. "Delete card and worktree" throws them away; "Delete card, keep worktree" leaves them in ${task.worktree}.`].filter(Boolean).join("\n\n") || undefined;
      const ok = await vscode.window.showWarningMessage(`Delete "${task.title}" from the board?`, { modal: true, detail: withAsked(detail) }, ...choices);
      if (!ok) break;
      plans.get(task.id)?.abort(planHelperMod().PLAN_CANCELLED); // its planner (Plan first) ends with the card; a plan file already written stays listed
      if (ok === "Delete card and worktree") {
        if (board.removeAsync) await board.removeAsync(task, { discardWorktree: true });
        else { board.assertRemovable(task); await board.finish(task, "discard"); board.remove(task); }
      } else if (board.removeAsync) await board.removeAsync(task);
      else board.remove(task);
      break;
    }
  }
}

/**
 * F187 (the user, 8 December 2026): a card's `board.js <verb> <id>` runs the target card's Focus button or menu item as handle() runs
 * his click. An action that asks him (a confirmation, a picker, the subtask composer) is started and answered at once, because the
 * CLI waits 20 s at most; its dialog says which card asked. Every other action is awaited and answers with the handler's own words.
 */
async function runUiAction(board: Board, view: BoardView, m: { type: import("./orchestrator").UiAction; id: string; title?: string; account?: string; askedBy: { id: string; title: string } }): Promise<{ ok: true; note: string } | { error: string }> {
  const o = orchestratorMod();
  const task = board.get(m.id);
  if (!task) return { error: `No card ${m.id}` };
  const label = o.UI_LABELS[m.type], on = `${label} on ${task.id} (${task.title})`;
  const msg: Record<string, unknown> = { type: m.type, id: task.id, askedBy: m.askedBy, ...(m.title !== undefined ? { title: m.title } : {}), ...(m.account !== undefined ? { account: m.account } : {}) };
  if (m.type === "open") {
    // A card whose terminal is inside the card: its Focus button runs only in the webview, so the host's terminalFocus opens it there.
    if (!task.cliEditorTab && !task.vscodeTerminal && (task.cardTerminal || (isAcpProvider(task.provider) && task.cardTerminalStarted))) {
      view.showBoard();
      board.focusCardTerminal(task.id);
      return { ok: true, note: `${on}: its terminal on the board has the focus.` };
    }
    msg.quiet = true;
  }
  if (o.uiAsksUser(m.type, m.account)) {
    const confirm = ["finish", "merge", "discard", "delete", "stopRun", "archiveRun", "createPr"].includes(m.type);
    // A picker or the composer has no detail line, so a notification says which card asked.
    if (!confirm) void vscode.window.showInformationMessage(`Entomatical: asked by card ${m.askedBy.id} (${m.askedBy.title}): ${on}.`);
    if (m.type === "subtask") view.cardAction("subtask", task.id);
    else void report(handle(board, msg));
    return { ok: true, note: `Asked the user to ${confirm ? "confirm" : m.type === "subtask" ? "fill in" : "choose"}: ${on}.` };
  }
  try { await handle(board, msg); return { ok: true, note: `${on}: done.` }; }
  catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
}

async function createGithubPrFlow(board: Board, task: Task, askedBy?: string): Promise<void> {
  if (!task.branch || task.discarded || task.adopted) {
    throw new Error("This card has no branch eligible for a pull request.");
  }
  const gb = ensureGithubBoard();
  if (!gb) throw new Error("GitHub integration is not available.");
  const preview = await gb.previewPr(board.repo, {
    id: task.id,
    title: task.title,
    prompt: task.prompt,
    branch: task.branch,
    worktree: task.worktree,
    summary: board.finalReply?.(task),
    github: task.github,
  });
  if (preview.error) throw new Error(preview.error);
  if (preview.existingPr && preview.existingPr.state.toUpperCase() === "OPEN") {
    const safeUrl = preview.existingPr.url && /^https?:\/\//i.test(preview.existingPr.url) ? preview.existingPr.url : undefined;
    const pick = await vscode.window.showInformationMessage(
      `Entomatical: Pull request #${preview.existingPr.number} already exists for branch '${preview.head}'.`,
      ...(safeUrl ? ["Open PR"] : []),
    );
    if (pick === "Open PR" && safeUrl) {
      void vscode.env.openExternal(vscode.Uri.parse(safeUrl));
    }
    return;
  }
  if (preview.commitCount === 0) {
    void vscode.window.showWarningMessage(
      `Entomatical: Cannot create a pull request for '${preview.head}': no commits ahead of '${preview.base}'. Commit your changes first.`,
    );
    return;
  }
  if (preview.pushed === false) {
    void vscode.window.showWarningMessage(
      `Entomatical: Branch '${preview.head}' is not pushed to origin yet. Push the branch first (git push -u origin ${preview.head}), then try Create PR again.`,
    );
    return;
  }
  const commitLines = preview.commits.slice(0, 5).map((c) => `- ${c.sha} ${c.subject || "(no subject)"}`);
  if (preview.commitCount > 5) commitLines.push(`… and ${preview.commitCount - 5} more`);
  const detail = [
    askedBy ?? "", // F187: the card that asked for it
    preview.repo?.nameWithOwner ? `Repository: ${preview.repo.nameWithOwner}` : "",
    `Branch: ${preview.head} → ${preview.base}`,
    `Commits: ${preview.commitCount}`,
    ...commitLines,
    `Title: ${preview.proposedTitle}`,
    ...preview.warnings.map((w) => `Warning: ${w}`),
  ].filter(Boolean).join("\n");
  const pick = await vscode.window.showWarningMessage(
    `Create pull request for "${task.title}"?`,
    { modal: true, detail },
    "Create PR",
    "Create Draft PR",
  );
  if (pick !== "Create PR" && pick !== "Create Draft PR") return;
  const created = await gb.createPr(board.repo, {
    head: preview.head!,
    base: preview.base,
    title: preview.proposedTitle,
    body: preview.proposedBody,
    draft: pick === "Create Draft PR",
  });
  const label = created.number ? `Pull request #${created.number}` : "Pull request";
  const safeCreatedUrl = created.url && /^https?:\/\//i.test(created.url) ? created.url : undefined;
  const openPick = await vscode.window.showInformationMessage(
    `Entomatical: ${label} created for "${task.title}".`,
    ...(safeCreatedUrl ? ["Open PR"] : []),
  );
  if (openPick === "Open PR" && safeCreatedUrl) {
    void vscode.env.openExternal(vscode.Uri.parse(safeCreatedUrl));
  }
}

async function runGithubCreatePrCommand(board: Board | undefined, taskId?: string): Promise<void> {
  if (!board) {
    void vscode.window.showWarningMessage("Entomatical: open a folder with a git repository first.");
    return;
  }
  if (taskId) {
    const task = board.get(taskId);
    if (!task) throw new Error("The selected card is no longer available.");
    await createGithubPrFlow(board, task);
    return;
  }
  const eligible = board.tasks.filter((t) => (t.status === "review" || t.status === "done") && !!t.branch && !t.discarded && !t.adopted);
  if (!eligible.length) {
    void vscode.window.showInformationMessage("Entomatical: no Review or Done card with a branch is available to create a pull request.");
    return;
  }
  const task = eligible.length === 1
    ? eligible[0]
    : (await vscode.window.showQuickPick(
        eligible.map((t) => ({ label: t.title, description: `${t.branch} (${t.status})`, task: t })),
        { title: "Create Pull Request", placeHolder: "Pick a Review or Done card to create a pull request for" },
      ))?.task;
  if (!task) return;
  await createGithubPrFlow(board, task);
}

/** The installed extension's folder (activate): Plan first's method is read from its docs/orchestrator/PLANNER.md. */
let extensionRoot = "";
/**
 * Plan first's method (F78, redesigned 8 December 2026): docs/orchestrator/PLANNER.md, read once, or its built-in short form when the
 * file cannot be read. One text for every provider: the planner is a helper call now, not a session's first turn.
 */
let plannerMethodText: string | undefined;
function plannerMethod(): string {
  if (plannerMethodText === undefined) {
    try { plannerMethodText = fs.readFileSync(path.join(extensionRoot, "docs", "orchestrator", "PLANNER.md"), "utf8"); }
    catch { plannerMethodText = planHelperMod().PLAN_METHOD_FALLBACK; }
  }
  return plannerMethodText;
}
/**
 * The planning prompt for the Add task form's preview (F99): the method with this repo's check names and step cap filled in, and
 * {{task}} left for the form, which fills it as the user types (media/board/form.js). Kept until workflows/checks.json or the cap
 * changes. The planner's own tab shows the exact packet of each run, with the answers and a non-reading agent's project summary.
 */
const plannerPreviews = new Map<string, { key: string; text: string }>();
function plannerPrompt(board: Board | undefined): string {
  try { // never throw while the board's state is built
    if (!board) return "";
    const total = (board.capsOf?.() ?? { total: 600 }).total;
    let stamp = "none";
    try { const s = fs.statSync(path.join(board.repo, "workflows", "checks.json")); stamp = `${s.mtimeMs}:${s.size}`; } catch { /* no catalogue */ }
    const key = `${stamp}|${total}`, hit = plannerPreviews.get(board.repo);
    if (hit?.key === key) return hit.text;
    const text = planHelperMod().planPrompt(plannerMethod(), { catalogue: checksMod().catalogueOrNone(board.repo), maxSteps: total });
    plannerPreviews.set(board.repo, { key, text });
    return text;
  } catch { return ""; }
}

/** Each running planner's call, by card id (Plan first, F78). An abort's reason is the text the card shows. */
const plans = new Map<string, AbortController>();
/**
 * The planner's questions with the user's answers, as the card's boxes held them: at most three. A box starts on the planner's
 * suggested answer, as Refine draft's do, so an answer is sent as shown and an emptied box means the planner decides.
 */
function planAnswers(raw: unknown, asked: PlanHelp["questions"] = []): PlanAnswered[] {
  if (!Array.isArray(raw)) return [];
  return asked.slice(0, 3).map((q, i) => {
    const typed = typeof raw[i] === "string" ? (raw[i] as string).trim().slice(0, 4000) : "";
    return { question: q.question, answer: typed || "(no answer: decide it yourself and record the choice as an assumption)" };
  });
}
/**
 * Plan first (F78; the user, 8 December 2026): "I don't want it to start a task … it will open a tab much like the refine does … it
 * will show you everything it's doing, and it will create a plan". A planner helper writes a plan file for a card that was added and
 * not started. It runs in its own helper tab, which shows what it was sent, each file it reads, its thinking and its answer. The
 * card keeps the run (planHelp): the plan it wrote (planFile then gives the card Run this plan now), its questions (answered on the
 * card, which runs the planner again with them), or why it failed. A refusal before anything started throws; after that every
 * outcome is on the card.
 */
async function planCard(board: Board, task: Task, opts: { answers?: PlanAnswered[] } = {}): Promise<void> {
  const ph = planHelperMod();
  board.mustOwn();
  if (plans.has(task.id)) throw new Error("A planner is already running for this card.");
  if (task.sessionId || task.status !== "queued") throw new Error("Plan first works on a card that has not started.");
  if (task.orchestrator || task.openedBy || task.planRun || task.workflow) throw new Error("Plan first is for a task you add yourself.");
  const controller = new AbortController();
  plans.set(task.id, controller); allHelpers.add(controller);
  const requestId = cryptoMod().randomUUID(), at = new Date().toISOString();
  // Answers add up over the rounds: the planner is sent every question it asked, with its answer.
  const answered = [...(task.planHelp?.answered ?? []), ...(opts.answers ?? [])];
  const previous = task.planFile;
  const log = errorLogMod().startRun(board.dir, "plan", { id: task.id, title: task.title }, { provider: task.provider ?? "claude", account: task.account }, "Choosing the planner");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tab: ReturnType<HelperTabs["start"]> | undefined;
  /** The run's record on the card, while the card is still there and this run is still its newest. */
  const keep = (fields: Partial<PlanHelp>) => {
    const now = board.get(task.id);
    if (now?.planHelp?.requestId === requestId) board.update(now, { planHelp: { ...now.planHelp, ...fields } });
    return now;
  };
  try {
    board.update(task, { planHelp: { requestId, at, state: "running", ...(answered.length ? { answered } : {}) } });
    // F102: the Plan first pick may name another signed-in account, and a model and effort for its provider. Unset: the maximum policy.
    let policy: ReturnType<ReturnType<typeof textActionsMod>["helperPolicy"]> | undefined, refused: unknown;
    try {
      policy = textActionsMod().helperPolicy(pickedAccount(board, "plan", task.account), boardMod().accounts().map((a) => a.name),
        { accounts: codexMod().codexAccounts().map((a) => a.name), models: codexMod().codexModels() }, acpHelperAccounts(board), currentActionPicks().plan);
    } catch (e) { refused = e; }
    const acp = !!policy && isAcpProvider(policy.provider);
    tab = tabs().start(`${task.id}:plan`, { requestId, kind: "plan", target: task.id, title: helperTabMod().helperTitle("plan", task.title), draft: task.prompt,
      answers: answered.map((a) => `Q: ${a.question}\nA: ${a.answer}`).join("\n\n"), cancel: () => controller.abort(ph.PLAN_CANCELLED),
      detail: !policy ? String(task.account ?? "") : acp ? `${policy.model || "Uses the agent's default model"} · ${policy.account}` : `${policy.model} · ${policy.effort} effort · ${policy.account}` });
    if (!policy) throw refused;
    tab.line(`Model: ${policy.source}.`);
    keep({ account: policy.account, model: policy.model || undefined, effort: policy.effort || undefined });
    log.set({ provider: policy.provider ?? "claude", account: policy.account, model: policy.model || "(the agent's default)", effort: policy.effort || "(default)" });
    const route = { ...helperRoute(board, policy.account, policy.provider), model: policy.model, effort: policy.effort || undefined };
    const catalogue = checksMod().readCatalogue(board.repo); // a malformed checks.json fails the run with its own message
    const context = acp ? refineContextMod().refinementContext(board.repo) : "";
    const dir = helperRunDir(board.dir);
    log.stage("Calling the planner");
    log.set({ receipt: path.join(dir, "plan-receipt.json") });
    timer = setTimeout(() => controller.abort(ph.PLAN_TIMEOUT), 1_800_000);
    timer.unref?.();
    const result = await ph.planTask({ dir, repo: board.repo, task: task.prompt, method: plannerMethod(), catalogue, maxSteps: board.capsOf().total, context, answered, route,
      settings: { account: task.account, model: task.model, effort: task.effort, permission: task.permission },
      check: (raw) => { const v = board.checkPlan(raw, undefined, catalogue); return "errors" in v ? v.errors : []; },
      save: (plan) => ph.savePlanFile(board.repo, plan, task.id),
      signal: controller.signal, progress: tab });
    log.set({ receipt: result.receipt });
    if (result.note) { useFallbackAccount(result.configDir ?? "", route.configDir, result.note); tab.line(result.note); }
    const used = helperTabMod().usageNote(result.usage), view = ph.planView(result);
    tab.finish({ ...view, notes: [...view.notes, ...(used ? [used] : [])] }, result.model);
    const base = { model: result.model, summary: result.summary, assumptions: result.assumptions, error: undefined };
    if (result.kind === "questions") {
      keep({ ...base, state: "questions", questions: result.questions });
      void vscode.window.showWarningMessage(`Entomatical: the planner has ${result.questions.length === 1 ? "a question" : "questions"} about "${task.title}". Answer on its card.`);
    } else {
      const now = board.get(task.id); // the card as it is now: it may have been deleted meanwhile, and then the file is simply listed
      if (now?.planHelp?.requestId === requestId) {
        board.update(now, { planFile: result.saved.rel, planHelp: { ...now.planHelp, ...base, state: "written", questions: undefined, file: result.saved.rel, steps: result.steps,
          committed: result.saved.committed, uncommitted: result.saved.uncommitted, dropped: result.dropped } });
        // Plan again: the plan this card wrote before leaves Run a plan… (archive/ beside it), so the list holds one plan per card.
        if (previous && previous !== result.saved.rel) try { planMod().archivePlanFile(board.repo, previous, task.id); } catch { /* it stays listed */ }
      }
      void vscode.window.showInformationMessage(`Entomatical: the plan for "${task.title}" is ready (${result.steps} step${result.steps === 1 ? "" : "s"}). Its card has Run this plan now.`);
    }
    log.end();
  } catch (e) {
    const reason = controller.signal.reason;
    const error = controller.signal.aborted && typeof reason === "string" ? reason : e instanceof Error ? e.message : String(e);
    tab?.fail(error, reason === ph.PLAN_CANCELLED);
    try { keep({ state: reason === ph.PLAN_CANCELLED ? "cancelled" : "failed", error }); } catch { /* the board went to another window: its takeover marks the run */ }
    const outcome = !controller.signal.aborted ? undefined : reason === ph.PLAN_CANCELLED ? "cancelled" : reason === ph.PLAN_INTERRUPTED ? "interrupted" : reason === ph.PLAN_TIMEOUT ? "timeout" : undefined;
    log.failed(e, { message: error, ...(outcome ? { outcome } : {}) });
    if (reason !== ph.PLAN_CANCELLED && reason !== ph.PLAN_INTERRUPTED) void vscode.window.showErrorMessage(`Entomatical: planning "${task.title}" failed. ${error}`);
  } finally { if (timer !== undefined) clearTimeout(timer); plans.delete(task.id); allHelpers.delete(controller); }
}
/** The orchestrator brief's text (docs/orchestrator/BRIEF.md, placed under ~/.entomatical), or a one-line stand-in when it is missing. */
function readBrief(file: string): string {
  try { return fs.readFileSync(file, "utf8"); } catch { return `(The brief at ${file} could not be read. Use node ~/.entomatical/board.js --help for the verbs, plan first, and wait for approval.)`; }
}

const pointsLabel = (points?: number | null) => typeof points === "number" ? `${points} pp` : "unknown";

/** The run report (13.2 item 8): the master's final reply, each child's outcome and cost, and where the plan is. */
function reportText(board: Board, master: import("./board").Task): string {
  const run = board.runSummaryOf(master);
  const rows = (run?.children ?? []).map((c) => `| ${c.title} | ${c.id} | ${c.status}${c.interrupted ? " (interrupted)" : ""}${c.takenOver ? " (taken over)" : ""} | ${pointsLabel(c.points)} |`);
  return [`# Run report: ${master.title} (${master.id})`, "", `Plan: ${board.planFile(master)}`, "", "## Final reply", "", board.finalReply(master) ?? "(none yet)", "",
    "## Cards", "", "| Card | Id | Status | Cost |", "|---|---|---|---|", ...rows, "", `Total: ${run?.done ?? 0} done of ${run?.children.length ?? 0}, ${pointsLabel(run?.points)}.`, ""].join("\n");
}

/** the user, 28 Oct 2026: a call answered by a fallback account after a usage limit makes that account the default, so later calls start there. */
function useFallbackAccount(configDir: string, from: string, note?: string) {
  // The asked-for account answered (no fallback happened), or the answerer is already the default (another member or call switched it).
  // A panel row shows its own note, so only calls pass one.
  if (sessionsMod().sameFolder(configDir, from) || sessionsMod().sameFolder(configDir, accountsMod().activeConfigDir())) {
    if (note) void vscode.window.showInformationMessage(`Entomatical: ${note}`);
    return;
  }
  const name = (dir: string) => (dir ? path.basename(dir) : "~/.claude"); // the worker's note names accounts the same way
  void accountsMod().useAccount(configDir).then(() => vscode.window.showInformationMessage(`Entomatical: ${name(from)} hit a usage limit; ${name(configDir)} is now the default account.`),
    (e) => vscode.window.showWarningMessage(`Entomatical: ${name(configDir)} answered after a usage limit but could not become the default account. ${e instanceof Error ? e.message : e}`));
}

const isAcpProvider = (provider: unknown) => provider === "grok" || provider === "antigravity";

/**
 * A Grok or Antigravity account by name, for a helper call on that same account (orchestrator run 0db6d1): its provider, and its
 * folder (the Grok profile's GROK_HOME; "" for Antigravity's shared sign-in). Helpers there use the agent's default model.
 */
function acpAccountOf(board: Board | undefined, name: unknown) {
  const a = board?.accountList?.().find((x) => x.name === name && isAcpProvider(x.provider));
  return a ? { name: a.name, provider: a.provider as "grok" | "antigravity", configDir: a.configDir ?? "", via: { acp: a.provider as "grok" | "antigravity" } } : undefined;
}
const acpLabel = (provider: "grok" | "antigravity") => (provider === "grok" ? "Grok" : "Antigravity");
/** Where a helper call goes: the account's own ACP agent, the Codex CLI, or Claude (with its other accounts as usage-limit fallbacks). */
function helperRoute(board: Board, account: string | undefined, provider: string | undefined): { configDir: string; via?: TextVia; fallback: string[] } {
  const acp = acpAccountOf(board, account);
  if (acp) return { configDir: acp.configDir, via: acp.via, fallback: [] };
  const configDir = board.configDirOf({ account, provider } as Task);
  return provider === "codex" ? { configDir, via: codexMod().codexTextPath(), fallback: [] } : { configDir, fallback: sessionsMod().otherAccountDirs(configDir) };
}
/** The Grok and Antigravity accounts, for helperPolicy. */
const acpHelperAccounts = (board: Board | undefined) =>
  (board?.accountList?.() ?? []).filter((a) => isAcpProvider(a.provider)).map((a) => ({ name: a.name, provider: a.provider as "grok" | "antigravity" }));

/** The Claude IDE default account's name: the board's default for new Claude chats. */
function claudeDefaultName(): string | undefined {
  return boardMod().accounts?.()?.find((a) => !a.provider && (sessionsMod().sameFolder?.(a.configDir ?? "", accountsMod().activeConfigDir?.() ?? "") ?? false))?.name;
}

/** Each Grok or Antigravity account's last advertised model and effort choices, as [id, label] pairs, for the new-task form's menus. */
function acpCatalogsOf(board: Board) {
  const out: Record<string, { at: string; models: [string, string][]; efforts: [string, string][]; ask: string | null }> = {};
  for (const a of board.accountList()) {
    if (!isAcpProvider(a.provider)) continue;
    const seen = board.acpCatalog(a);
    if (!seen) continue;
    const pairs = (category: string): [string, string][] => seen.options.find((o) => o.category === category)?.values.map((v): [string, string] => [v.value, v.name]) ?? [];
    // ask: the advertised mode an unattended Ask card runs in, or null when the account advertises none (Ask is refused there).
    // models: every model it advertised, for the task and plan menus and for the helper picks (Review, Refine) alike (28 November 2026).
    out[a.name] = { at: seen.at, models: pairs("model"), efforts: pairs("thought_level"), ask: board.acpAskMode(a) ?? null };
  }
  return out;
}

/** The helpers' fixed model per provider, for the board's selection line. Codex is undefined when no Codex account or Astra model is known. */
function helperModels(): { claude: string; codex?: string } {
  const out: { claude: string; codex?: string } = { claude: `${helperName("fable")} · max effort` };
  const codex = codexMod().codexAccounts()[0];
  if (codex) { try { const p = textActionsMod().helperPolicy(codex.name, [], { accounts: [codex.name], models: codexMod().codexModels() }); out.codex = `${modelsMod().modelLabel("codex", p.model)} · ${p.effort} effort`; } catch { /* no Astra listed */ } }
  return out;
}

/**
 * Who will read the draft once Add task starts it. A Codex first turn runs unattended and cannot ask mid-turn.
 */
function executorLine(board: Board, m: Record<string, unknown>): string {
  const acp = board.accountList?.().find((a) => a.name === m.account && isAcpProvider(a.provider));
  const provider = acp?.provider ?? (codexMod().codexAccounts().some((a) => a.name === m.account) ? "codex" : "claude");
  return refineContextMod().newExecutorLine(provider, typeof m.model === "string" ? m.model : undefined);
}

/**
 * What Refine draft proposes a Done when from, in their own call (plan "Redesign Done when", step 1): the repository's
 * check catalogue and the Done when already accepted for the draft. Older views send the conditions inline.
 */
function doneInputOf(board: Board, m: Record<string, unknown>): DoneInput {
  let accepted = m.acceptedDone as DoneInput["accepted"];
  if (typeof m.acceptedDoneRequestId === "string") {
    const binding = loadDoneBinding(board.dir, m.acceptedDoneRequestId);
    if (!binding || binding.target !== "new" || !binding.applied || binding.usedBy !== undefined)
      throw new Error("The applied Done when could not be loaded. Restore its draft or remove it explicitly before asking for a replacement.");
    accepted = binding.done;
  }
  try { return { catalogue: checksMod().readCatalogue(board.repo), accepted }; }
  catch (e) { return { catalogueError: `workflows/checks.json could not be read (${e instanceof Error ? e.message : String(e)}), so name no check`, accepted }; }
}
/** The proposed Done when as result notes in the helper tab: each condition with its evidence, and a suggested check or what to collect. */
function doneNotes(done: DoneProposal | undefined, error?: string): string[] {
  if (!done) return error ? [`No Done when was proposed: ${error}`] : [];
  return [`Done when, proposed (not applied): ${done.goal}`,
    ...done.conditions.map((c, i) => `${i + 1}. ${c.text} Evidence: ${(c.evidence || "not stated").replace(/[.\s]+$/, "")}. ${c.check ? `Suggested check: ${c.check} (not run).` : "Evidence still to collect."}`
      + `${c.basis === "proposed" ? "" : ` (${c.basis})`}${c.note ? ` Note: ${c.note}` : ""}`),
    ...(done.proposedGoal ? [`The accepted goal is kept; the helper proposed: ${done.proposedGoal}`] : []),
    ...(done.restored.length ? [`Accepted conditions the helper left out, kept: ${done.restored.join(" · ")}`] : []),
    ...(done.refusedChecks.length ? [`Not in workflows/checks.json, so not suggested: ${done.refusedChecks.join(" · ")}`] : [])];
}

/** The same proposal for the helper tab's list (helper-tab.ts ResultView.done); nothing when the call proposed none. */
function donePreview(done: DoneProposal | undefined, error?: string) {
  if (!done) return {};
  return { done: { goal: done.goal, conditions: done.conditions.map(({ text, evidence, check, basis, note }) => ({ text, evidence, check, basis, note })), lines: doneNotes(done, error).slice(0, done.conditions.length + 1),
    where: "Apply on the board pins this Done when with the prompt; Add task then saves it on the card and sends it to the session." } };
}

/**
 * A helper's proposed Done when with the exact text it was written for (plan "Redesign Done when", step 2). The host keeps it under the
 * request id, so the criteria that reach a card are the host's own copy and never the webview's: the board
 * sends only the request id of the Done when it shows as applied. applied: the user's Apply (cleared by Restore and Remove Done when);
 * usedBy: the card it went to ("" while that card is being added), since one proposal binds one Add task.
 */
interface DoneBinding { version: 1; helper: "refine"; target: string; text: string; done: DoneProposal; model: string; at: string; applied?: boolean; usedBy?: string; usedAt?: string }
const doneBindingFile = (boardDir: string, requestId: string) => path.join(boardDir, "helpers", "done-bindings", `${cryptoMod().createHash("sha256").update(requestId).digest("hex")}.json`);
function loadDoneBinding(boardDir: string, requestId: unknown): DoneBinding | undefined {
  if (typeof requestId !== "string" || !requestId) return undefined;
  try { return JSON.parse(fs.readFileSync(doneBindingFile(boardDir, requestId), "utf8")); } catch { return undefined; }
}
async function pruneDoneBindingsAsync(dir: string, keepFile: string, now: number) {
  let names: string[];
  try { names = await fs.promises.readdir(dir); } catch { return; }
  for (const f of names) {
    if (!f.endsWith(".json")) continue;
    const candidate = path.join(dir, f);
    if (candidate === keepFile) continue;
    try {
      const age = now - (await fs.promises.stat(candidate)).mtimeMs;
      if (age <= 30 * 24 * 3600_000) continue;
      if (age > 90 * 24 * 3600_000) { await fs.promises.rm(candidate, { force: true }); continue; }
      const binding = JSON.parse(await fs.promises.readFile(candidate, "utf8")) as DoneBinding;
      if (!binding.applied || binding.usedBy !== undefined) await fs.promises.rm(candidate, { force: true });
    } catch { /* in use, unreadable or gone */ }
  }
}
/** Save the proposal and asynchronously prune old bindings that no applied draft can use. */
function keepDoneBinding(boardDir: string, requestId: string, b: Pick<DoneBinding, "helper" | "target" | "text" | "done" | "model">, say: (text: string) => void): boolean {
  try {
    const file = doneBindingFile(boardDir, requestId), dir = path.dirname(file), now = Date.now();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, ...b, at: new Date().toISOString() } satisfies DoneBinding));
    void pruneDoneBindingsAsync(dir, file, now);
    return true;
  } catch (e) { say(`The proposed Done when could not be saved: ${e instanceof Error ? e.message : String(e)}. Run the helper again to apply it with the draft.`); return false; }
}
/** applied: Apply, Restore or Remove Done when. usedBy: the card ("" while it is added); undefined releases it after a failed add. */
function markDoneBinding(boardDir: string, requestId: string, patch: { applied: boolean } | { usedBy: string | undefined }) {
  const b = loadDoneBinding(boardDir, requestId);
  if (!b) return;
  const { usedBy: _was, usedAt: _at, ...rest } = b;
  const next: DoneBinding = "applied" in patch ? { ...b, applied: patch.applied } : patch.usedBy === undefined ? rest : { ...rest, usedBy: patch.usedBy, usedAt: new Date().toISOString() };
  try { fs.writeFileSync(doneBindingFile(boardDir, requestId), JSON.stringify(next)); } catch { /* the next Add task finds it as it was */ }
}
/**
 * The completion record for a new card whose draft has an applied Done when (m.done.requestId, set by the board's Apply), with the first
 * working prompt that carries the same criteria. Undefined for a raw draft: Add task is then the direct start it always was. An outdated
 * binding is refused, never installed: one that is missing, was proposed for another box (a follow-up's), was not applied or was restored,
 * already went to a card, or whose text is no longer the text sent. Then the text goes as written and a warning asks for a refreshed
 * proposal. No model is called here, and none after a refusal (namesDone): the criteria were written in the helper's own call.
 */
const namesDone = (m: Record<string, unknown>) => { const id = (m.done as { requestId?: unknown } | undefined)?.requestId; return typeof id === "string" && id ? id : undefined; };
function boundDone(board: Board, m: Record<string, unknown>, sent: string, what = "the card was") {
  const requestId = namesDone(m);
  if (!requestId) return undefined;
  const b = loadDoneBinding(board.dir, requestId);
  let why = !b || b.version !== 1 ? "its saved proposal is missing" : b.target !== "new" ? "it was proposed for another box" : !b.applied ? "it is not applied to this draft"
    : b.usedBy !== undefined ? `it already went to ${b.usedBy ? `card ${b.usedBy}` : "a card being added"}` : b.text !== sent ? "the text changed after Apply" : "";
  if (b && !why) try {
    const dr = doneReviewMod();
    const completion = dr.doneRecord(b.done, { helper: b.helper, requestId, at: b.at }, b.model);
    return { requestId, completion, prompt: dr.withDoneRecord(sent, completion) };
  } catch (e) { why = e instanceof Error ? e.message : String(e); }
  void vscode.window.showWarningMessage(`Entomatical: ${what} added with the text as written, without the Done when shown with the draft: ${why}. Refine the draft again for a refreshed Done when.`);
  return undefined;
}

/** "Fable 5.2", "Opus 4.8": the helper's model with the version it runs now. */
function helperName(model: string) { return modelsMod().claudeLabel(model); }
type HelperKindOf = "claude" | "codex" | "grok" | "antigravity";
const helperKindOf = (provider: unknown): HelperKindOf => (provider === "codex" || provider === "grok" || provider === "antigravity" ? provider : "claude");
/** The rule writer's model and effort. */
const RULE_DEFAULT = { model: "fable", effort: "high" };

/**
 * Before a card that an orchestrator opens with `board.js add --autoRule` exists (board.ruleWriter), Fable at high effort writes its
 * completion rule (text-actions.ts completionRule). A rule that cannot be written leaves the task without one and says why. The new-task
 * form no longer calls this (28 November 2026): its Done when comes from Refine draft (boundDone).
 */
async function prepareRule(board: Board, prompt: string, account: string, commands: boolean) {
  const pick = RULE_DEFAULT;
  // Fable is a Claude model: a Codex task's rule is written on the Claude IDE default account, as Generate title does. A Grok or
  // Antigravity task's rule is written on its own account with the agent's default model (run 0db6d1), whatever was picked.
  const acp = acpAccountOf(board, account);
  const chosen = boardMod().accounts().find((a) => a.name === account);
  const configDir = acp ? acp.configDir : chosen && !chosen.provider ? board.configDirOf({ account } as import("./board").Task) : accountsMod().activeConfigDir();
  const fallback = acp ? [] : sessionsMod().otherAccountDirs(configDir), dir = helperRunDir(board.dir);
  const name = helperName(pick.model);
  const writer = acp ? `the agent's default model on ${acp.name}` : `${name} at ${pick.effort} effort`;
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, cancellable: true, title: `Entomatical: Done when, ${writer}` }, async (progress, token) => {
    const controller = new AbortController(), cancel = token.onCancellationRequested(() => controller.abort());
    allHelpers.add(controller);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 30_000); // the board.js add waiting on it gives up after 90 s
    timer.unref?.();
    try {
      const ta = textActionsMod();
      const chk = checksMod();
      const r = await ta.completionRule(path.join(dir, "rule"), prompt, jobsMod().projectContext(board.repo), { configDir, fallbackConfigDirs: fallback, ...(acp ? { via: acp.via } : pick) }, controller.signal,
        (step) => progress.report({ message: step }), commands, commands ? chk.readCatalogue(board.repo) : undefined);
      const last = r.answered.at(-1); // a call another account answered after a usage limit
      if (last) useFallbackAccount(last.configDir, configDir, last.note);
      void vscode.window.showInformationMessage(acp ? `Entomatical: ${acpLabel(acp.provider)} wrote when the task is done on ${acp.name}.` : `Entomatical: ${name} wrote when the task is done at ${pick.effort} effort.`);
      if (commands && r.dropped.length) void vscode.window.showWarningMessage(`Entomatical: these check commands could change files or reach the network, so they were left out: ${r.dropped.join(" · ")}`);
      // The check catalogue (F76): with workflows/checks.json in the repo, only its commands may be checks.
      const { kept, refused } = chk.limitToCatalogue(r.rule.commands, chk.readCatalogue(board.repo));
      if (commands && refused.length) void vscode.window.showWarningMessage(`Entomatical: these checks are not in workflows/checks.json, so they were left out: ${refused.join(" · ")}`);
      const rule = { ...r.rule, commands: kept };
      const completion: import("./board").Task["completion"] = { commands: rule.commands, doneWhen: rule.doneWhen, goal: rule.goal, writer: r.writer, effort: r.effort, ...(r.rule.promptVersion ? { promptVersion: r.rule.promptVersion } : {}) };
      return { prompt: ta.withRule(prompt, rule), completion };
    } catch (e) {
      const why = !controller.signal.aborted ? (e instanceof Error ? e.message : String(e)) : timedOut ? "Writing it took more than 30 s." : "Writing it was cancelled.";
      void vscode.window.showWarningMessage(`Entomatical: the task starts without a Done when. ${why}`);
      return { prompt, completion: undefined };
    } finally { clearTimeout(timer); cancel.dispose(); allHelpers.delete(controller); }
  });
}

/**
 * Fable's second look once the work reached Review (after its checks, or at once when it has none): was Haiku's rule good enough next to
 * Opus's, given the actual work? The verdict lands in the card's completion-rule panel. Only tasks whose rule Haiku and Opus both wrote.
 */
async function reviewRule(board: Board, task: import("./board").Task, checks: string) {
  const c = task.completion;
  if (!c?.haiku || !c.opus || !task.worktree) return;
  const at = new Date().toISOString();
  const save = (review: NonNullable<typeof c.review>) => { const now = board.get(task.id); if (now?.completion) board.update(now, { completion: { ...now.completion, review } }); };
  const controller = new AbortController();
  allHelpers.add(controller);
  const timer = setTimeout(() => controller.abort(), 180_000);
  timer.unref?.();
  try {
    const acp = acpAccountOf(board, task.account);
    const configDir = acp ? acp.configDir : task.provider ? accountsMod().activeConfigDir() : board.configDirOf(task);
    const r = await textActionsMod().reviewRules(helperRunDir(board.dir), { prompt: task.prompt, haiku: c.haiku, opus: c.opus, pick: c.judgment?.pick, checks, work: await workSummary(board, task) },
      acp ? { configDir, fallbackConfigDirs: [], via: acp.via } : { configDir, fallbackConfigDirs: sessionsMod().otherAccountDirs(configDir) }, controller.signal);
    if (r.note) useFallbackAccount(r.configDir ?? "", configDir, r.note);
    save({ haikuGoodEnough: r.haikuGoodEnough, verdict: r.verdict, model: r.model, at, checks });
  } catch (e) {
    try { save({ error: e instanceof Error ? e.message : String(e), at, checks }); } catch { /* board may be disposed */ }
  } finally {
    clearTimeout(timer);
    allHelpers.delete(controller);
  }
}

/** Each running review's call, by card id. An abort's reason is the text the card shows. */
const reviews = new Map<string, AbortController>();
/** Cards whose Accept prompt is being sent. */
const accepting = new Set<string>();
const REVIEW_CANCELLED = "Review cancelled.";
const REVIEW_TIMEOUT = "Stopped after fifteen minutes without an answer.";
/** A Review refused before it starts (another window owns the board, canReview's reasons): an error log line (F103), then the error to throw. */
function refuseReview(board: Board, task: Task, e: unknown): unknown {
  errorLogMod().startRun(board.dir, "review", { id: task.id, title: task.title }, { provider: task.provider ?? "claude", account: task.account }, "Checking the card").failed(e, { outcome: "refused" });
  return e;
}

const AUTO_REVIEW_VERDICT: Record<DoneReview["verdict"], string> = { done: "Done", "not-done": "Not done", unsure: "Unsure" };
/** GAP-01: runs one automatic Review for an ordinary card entering Review and surfaces its verdict via chip + notice (never Finish). */
function triggerAutoReview(board: Board, task: Task) {
  if (disposedBoards.has(board) || !board.doneReviewer) return;
  return doneReviewMod().maybeAutoReview(board, task, {
    review: (t, o) => board.doneReviewer!(t, o),
    notify: (t, review) => {
      if (disposedBoards.has(board)) return;
      const word = AUTO_REVIEW_VERDICT[review.verdict];
      const show = review.verdict === "done" ? vscode.window.showInformationMessage : vscode.window.showWarningMessage;
      void Promise.resolve(show(`Entomatical: Review of "${t.title}": ${word}.`, "Open findings", "Open"))
        .then((pick) => {
          if (pick === "Open findings") return report(handle(board, { type: "openReview", id: t.id, kind: "findings" }));
          if (pick === "Open") return report(handle(board, { type: "open", id: t.id }));
          return undefined;
        }).catch(() => undefined);
    },
  }).catch((e) => console.error("Entomatical: auto-review", e instanceof Error ? e.message : e));
}

/**
 * Review (F97): the reviewer reads the card's work against its Done when, on the card's account (src/done-review.ts). The card shows the
 * run while it goes (doneReviewRun), then keeps the newest verdict (doneReview) with its MD file and receipt; a failed or cancelled run
 * keeps the last verdict and shows its error. The input is gathered first, so a card whose worktree is gone changes nothing. A manual
 * Review shows in its own helper tab and resets the automatic rounds; auto (an orchestrator's finish) has no tab.
 */
async function runDoneReview(board: Board, task: Task, opts: { auto: boolean; answers?: string }): Promise<DoneReview> {
  // F103: every way a review ends without a verdict is a line in the board's errors.jsonl, with the stage it reached.
  const log = errorLogMod().startRun(board.dir, "review", { id: task.id, title: task.title }, { provider: task.provider ?? "claude", account: task.account },
    `${opts.auto ? "Automatic review: c" : "C"}hoosing the reviewer`);
  try { const review = await reviewSteps(board, task, opts, log); log.end(); return review; }
  catch (e) { if (!errorLogMod().wasLogged?.(e)) log.failed(e); throw e; }
}
async function reviewSteps(board: Board, task: Task, opts: { auto: boolean; answers?: string }, log: RunLog): Promise<DoneReview> {
  const stage = (name: string) => log.stage(`${opts.auto ? "Automatic review: " : ""}${name}`);
  // F102: the Review button's right-click pick may name another signed-in account, and a model and effort for its provider.
  const account = pickedAccount(board, "review", task.account) as string | undefined;
  const provider = account === task.account ? task.provider : board.accountList().find((a) => a.name === account)?.provider as Task["provider"];
  log.set({ provider: provider ?? "claude", account });
  // A Grok or Antigravity card runs on its own account: never on the Claude default helperRoute would fall back to.
  if (isAcpProvider(provider) && !acpAccountOf(board, account)) throw new Error(`This card's ${acpLabel(provider as "grok" | "antigravity")} account is not set up, so it cannot be reviewed.`);
  const dr = doneReviewMod();
  const { model, effort } = dr.reviewerModel(provider, codexMod().codexModels(), currentActionPicks().review);
  log.set({ model: model || "(the agent's default)", effort: effort || "(default)" });
  if (reviews.has(task.id)) throw new Error("A review of this card is already running.");
  const controller = new AbortController();
  reviews.set(task.id, controller);
  const requestId = cryptoMod().randomUUID(), at = new Date().toISOString();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tab: ReturnType<HelperTabs["start"]> | undefined;
  try {
    stage("Gathering the work");
    const snapshot = task.worktree && dr.isTop(task) ? await dr.worktreeSnapshot(task.worktree).catch(() => undefined) : undefined;
    if (controller.signal.aborted) throw new Error(typeof controller.signal.reason === "string" ? controller.signal.reason : REVIEW_CANCELLED);
    const input = await dr.reviewInput(board, task, opts.answers);
    if (controller.signal.aborted) throw new Error(typeof controller.signal.reason === "string" ? controller.signal.reason : REVIEW_CANCELLED);
    timer = setTimeout(() => controller.abort(REVIEW_TIMEOUT), 900_000);
    timer.unref?.();
    const current = board.get(task.id) ?? task;
    board.update(current, { doneReviewRun: { requestId, at, model, effort }, ...(opts.auto ? {} : { autoRounds: 0, mergeRetries: 0 }),
      ...(!opts.auto && current.selfFinish?.error === dr.FINISH_REVIEW_INTERRUPTED ? { selfFinish: undefined } : {}) });
    const prompt = dr.reviewPrompt(input), route = { model, effort, ...helperRoute(board, account, provider) };
    if (!opts.auto) {
      tab = tabs().start(`${task.id}:work`, { requestId, kind: "work", target: task.id, title: helperTabMod().helperTitle("work", task.title), draft: "", answers: opts.answers ?? "",
        detail: [model ? `${model} · ${effort} effort` : "Uses the agent's default model", account].filter(Boolean).join(" · "), cancel: () => controller.abort(REVIEW_CANCELLED) });
      tab.prompt(prompt);
    }
    const helperDir = helperRunDir(board.dir);
    stage("Calling the reviewer");
    log.set({ receipt: path.join(helperDir, "review-receipt.json") });
    const r = await dr.reviewWork(helperDir, prompt, route, controller.signal, { input, provider }, tab?.line);
    stage("Writing the review");
    log.set({ receipt: r.receipt });
    if (r.note) { useFallbackAccount(r.configDir ?? "", route.configDir, r.note); tab?.line(r.note); }
    const markdown = dr.reviewMarkdown(task, r.result, { model: r.model, effort, at, input });
    const review: DoneReview = { ...r.result, file: dr.writeReview(board.dir, task.id, at, markdown), model: r.model, effort, at, receipt: r.receipt, ...(snapshot ? { snapshot } : {}) };
    const now = board.get(task.id); // the card as it is now: it may have been reloaded or deleted meanwhile
    if (now) {
      if (now.doneReview?.receipt) helperReceiptMod().recordDecision(now.doneReview.receipt, "superseded");
      board.update(now, { doneReview: review, doneReviewRun: undefined });
    }
    tab?.finish({ text: markdown, notes: [] }, r.model);
    return review;
  } catch (e) {
    const reason = controller.signal.reason;
    const error = controller.signal.aborted && typeof reason === "string" ? reason : e instanceof Error ? e.message : String(e);
    tab?.fail(error, reason === REVIEW_CANCELLED);
    const now = board.get(task.id);
    if (now?.doneReviewRun?.requestId === requestId) board.update(now, { doneReviewRun: { ...now.doneReviewRun, error } });
    // Logged with the runner's own error (its exit code and stderr), not the card's text alone; a cancel is an info line.
    const outcome = !controller.signal.aborted ? undefined : reason === REVIEW_CANCELLED ? "cancelled" : reason === dr.REVIEW_INTERRUPTED ? "interrupted" : reason === REVIEW_TIMEOUT ? "timeout" : undefined;
    log.failed(e, { message: error, ...(outcome ? { outcome } : {}) });
    throw Object.assign(new Error(error), { logged: true });
  } finally { if (timer !== undefined) clearTimeout(timer); reviews.delete(task.id); }
}

async function workSummary(board: Board, task: import("./board").Task) {
  try {
    const dr = doneReviewMod();
    const { base, own } = await dr.cardWork(board, task);
    const work = await dr.gatherWork(task.worktree!, base, task.prompt, { diff: 24_000, untracked: 4_000 }, own);
    return [work.summary, "(CUT: files too large to show here.)", `Diff:\n${work.diff || "none"}`, ...(work.untracked ? [`New files:\n${work.untracked}`] : [])].join("\n\n");
  } catch (e) {
    return `(the work could not be read: ${e instanceof Error ? e.message : e})`;
  }
}

/**
 * Where and on what a title is written (F53; the user, 28 November 2026, card 59eb1b: all four providers): the Title pick's account while
 * it is on the board, else the task's own; the pick's model and effort where they were picked for that account's provider (applyPick),
 * else Haiku at low on Claude, the newest Luna at low on Codex, the agent's default on Grok or Antigravity (run 0db6d1). The call goes
 * through helperRoute. Throws when Codex lists no Luna and nothing it lists was picked.
 */
function titleRun(board: Board, task: Pick<import("./board").Task, "account" | "provider">, pick?: ActionPick) {
  const named = pick?.account ? board.accountList?.().find((a) => a.name === pick.account) : undefined;
  const account = named ? named.name : task.account;
  const acp = acpAccountOf(board, account);
  const kind: HelperKindOf = acp ? acp.provider : helperKindOf(named ? named.provider : task.provider);
  const run = actionPicksMod().applyPick(kind, pick, () => kind === "claude" ? { model: "haiku", effort: "low" } : kind === "codex" ? { model: lunaModel(), effort: "low" } : { model: "", effort: "" }, codexMod().codexModels());
  const route = helperRoute(board, account, kind === "claude" ? undefined : kind);
  const namer = acp ? (run.model ? `${acp.name} (${run.model})` : acp.name) : kind === "codex" ? (run.picked ? modelsMod().modelLabel("codex", run.model) : "Luna") : helperName(run.model);
  // The effort is named for Claude, as before, and for a Codex or agent pick.
  const says = run.effort && (kind === "claude" || run.picked) ? `${namer} at ${run.effort} effort` : namer;
  return { kind, account, route, model: run.model, effort: run.effort, namer, says };
}

/**
 * Names a new untitled Codex, Grok or Antigravity task while it starts, on the Title pick or its defaults (titleRun). The board keeps the prompt's first line
 * as the title when the helper fails or takes longer than 45 s; the task starts either way.
 */
async function autoTitle(board: Board, task: import("./board").Task, pick?: ActionPick) {
  const title = await titleFor(board, task, pick);
  const current = board.get(task.id);
  if (title !== undefined && current && !current.named) board.update(current, { title, named: true }); // a Rename meanwhile wins
}

/** The title a helper writes for a task's prompt (titleRun), or undefined after a warning when it fails. */
async function titleFor(board: Board, task: import("./board").Task, pick?: ActionPick): Promise<string | undefined> {
  let run: ReturnType<typeof titleRun> | undefined, failed: unknown;
  try { run = titleRun(board, task, pick); } catch (e) { failed = e; }
  const namer = run?.namer ?? "Luna"; // only Codex's default (the newest Luna) can be missing
  const status = vscode.window.setStatusBarMessage?.(`Entomatical: naming the task with ${run?.says ?? namer}…`);
  const controller = new AbortController();
  allHelpers.add(controller);
  const timer = setTimeout(() => controller.abort(), 45_000);
  timer.unref?.();
  try {
    if (!run) throw failed;
    const dir = helperRunDir(board.dir);
    const { configDir, via, fallback } = run.route;
    const result = await textActionsMod().generateText(dir, "title", task.prompt.slice(0, 5000), configDir, run.model, "", controller.signal, run.effort || undefined, via, fallback);
    if (result.note) useFallbackAccount(result.configDir ?? "", configDir, result.note);
    return result.value.title;
  } catch (e) {
    vscode.window.showWarningMessage(`Entomatical: the task starts under its prompt's first line; ${namer} did not name it. ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  } finally { clearTimeout(timer); allHelpers.delete(controller); status?.dispose(); }
}

/** The newest Luna model the signed-in Codex CLI offers (gpt-6-luna over gpt-5.6-luna on 30 October 2026), versions compared as numbers (fix 11). */
function lunaModel(): string {
  const found = modelsMod().tryResolve("codex", "luna", codexMod().codexModels().filter((m) => !m.hidden).map((m) => m.model)); // never a hidden model
  if (!found) throw new Error("The signed-in Codex CLI did not advertise a Luna model.");
  return found;
}

async function applyGeneratedTitle(board: Board, task: import("./board").Task, title: string) {
  if (!board.isOwner()) throw new Error("Board ownership changed; the generated title was not applied.");
  // A Grok or Antigravity session has no Claude saved session or /rename: only the board title changes.
  if (!task.sessionId || task.provider === "codex" || task.provider === "grok" || task.provider === "antigravity") { board.update(task, { title, named: true }); await board.nameThread(task); return; }
  if (task.status === "running" || task.status === "needs-input") throw new Error("The session became busy; retry the title when it is idle.");
  const terminal = board.terminal(task);
  if (terminal) terminal.sendText(boardMod().paste(`/rename ${title}`), false);
  else await textActionsMod().renameSavedSession(task.worktree && fs.existsSync(task.worktree) ? task.worktree : board.repo, board.configDirOf(task), task.sessionId, title);
  const file = board.transcriptOf(task);
  for (let i = 0; i < 30; i++) {
    if (file && sessionsMod().sessionTitle(file) === title) { board.update(task, { title, named: true }); return; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("The native title change was not confirmed. The board title was left unchanged; use manual Rename.");
}

const WIN = process.platform === "win32";
const LINUX = process.platform === "linux";
// The panel wrapper (wrapper/entomatical-claude.js; on Windows started by the wrapper/launcher.cs .exe beside it) lives at a fixed path so the Claude Code setting survives Entomatical updates.
const WRAPPER = path.join(os.homedir(), ".entomatical", WIN ? "entomatical-claude.exe" : "entomatical-claude");
// [bundled file in wrapper/, where it goes]. The Windows launcher starts the .js beside itself.
const wrapperFiles = (): [string, string][] => WIN
  ? [["entomatical-claude.js", path.join(path.dirname(WRAPPER), "entomatical-claude.js")], ["entomatical-claude.exe", WRAPPER],
    ["entomatical-codex.js", path.join(path.dirname(WRAPPER), "entomatical-codex.js")], ["entomatical-claude.exe", codexRelayMod().RELAY]]
  : [["entomatical-claude.js", WRAPPER], ["entomatical-codex.js", codexRelayMod().RELAY], ["entomatical-grok.js", providerPanelMod().GROK_RELAY]];
// The claudeProcessWrapper value from before Entomatical's, which entomatical-claude.js starts claude through.
const INNER = path.join(path.dirname(WRAPPER), "inner-wrapper");
let state: vscode.Memento;
/** F140: the account, model, effort and permission of the last Add task in this workspace (LAST_USED_KEY). */
let workspaceMemo: vscode.Memento | undefined;
const LAST_USED_KEY = "newTaskLastUsed";
/** The right-click picks of the buttons that call a helper model (F102, src/action-picks.ts), kept per profile in globalState. */
let actionPicks: ActionPicks = {};
/** Effective helper defaults from the shared profile store when present, keeping direct in-memory assignments in unit tests. */
function currentActionPicks(): ActionPicks {
  const ap = actionPicksMod();
  if (typeof ap.hasStoredPicks === "function" && ap.hasStoredPicks(state)) actionPicks = ap.loadActionPicks(state);
  return actionPicks;
}
/** The account an action's pick names while it is still on the board; else the action's own account (the form's, or the card's). */
function pickedAccount(board: Board | undefined, action: ActionKey, own: unknown): unknown {
  const named = currentActionPicks()[action]?.account;
  return named && (board?.accountList?.() ?? []).some((a) => a.name === named) ? named : own;
}

/**
 * In an Extension Development Host that does not place files: this build's own bundled wrapper (<extension>/wrapper). Set by hand as
 * claudeProcessWrapper in the dev host's profile, it is used as it is, so a check runs the worktree's wrapper; Entomatical never sets it
 * itself, so a dev host on the real profile still leaves the user's setting on ~/.entomatical. Before 5 November 2026 it was taken
 * for a retired build's wrapper and replaced by the installed one (run d60bfd, F58/F81). On Linux set it through an extensionless
 * symlink: the Claude extension runs a wrapper named *.js with node, claude first (2.1.318, 6 November 2026, F78 evidence).
 */
let devWrapper: string | undefined;
/**
 * Whether two paths name the same file. On Windows in any case: VS Code hands the extension its path with a lower-case drive
 * letter (c:\Users\…) while a setting typed by hand says C:\, and fs.realpathSync keeps the case it was given (seen 5 November
 * 2026 in a dev host: the worktree wrapper was still taken for a retired one). realpathSync.native gives the file's own case.
 */
function sameFile(a: string, b: string) {
  const norm = (p: string) => { let r: string; try { r = fs.realpathSync.native(p); } catch { r = path.resolve(p); } return WIN ? r.toLowerCase() : r; };
  return norm(a) === norm(b);
}
/** This build's relay, which a dev host's chatgpt.cliExecutable may name by hand. */
let ownRelay: string | undefined;
/** Set while turnOnRelay changes chatgpt.cliExecutable, so the reload notice for setting changes stays quiet. */
let settingRelay = false;
let settingRelayTimer: ReturnType<typeof setTimeout> | undefined;
function clearSettingRelay() {
  settingRelay = false;
  if (settingRelayTimer !== undefined) { clearTimeout(settingRelayTimer); settingRelayTimer = undefined; }
}
/** Writes a small wrapper/relay pointer file atomically across Windows and Linux, with async backoff on Windows handle contention. */
async function writeInnerAtomic(filePath: string, data: string): Promise<void> {
  const tmp = `${filePath}.${process.pid}.${cryptoMod().randomBytes(4).toString("hex")}.tmp`;
  let renamed = false;
  try {
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(tmp, data);
    for (let attempt = 1; ; attempt++) {
      try {
        await fs.promises.rename(tmp, filePath);
        renamed = true;
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (attempt >= 4 || (code !== "EPERM" && code !== "EBUSY")) throw err;
        await new Promise<void>((r) => { const t = setTimeout(r, 50 * attempt); t.unref?.(); });
      }
    }
  } finally {
    if (!renamed) try { await fs.promises.rm(tmp, { force: true }); } catch { /* */ }
  }
}
const isRelay = (f: string | null | undefined) => !!f && (path.resolve(f) === codexRelayMod().RELAY || sameFile(f, codexRelayMod().RELAY) || (!!ownRelay && sameFile(f, ownRelay)));
/** True when chatgpt.cliExecutable names the Codex relay (F37), so Codex's panel and the board share one app-server. */
const relayIsOn = () => isRelay(vscode.workspace?.getConfiguration("chatgpt").get<string | null>("cliExecutable")?.trim()); // ?.: a test's stand-in may have no workspace
const isFile = (f: string) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
/** The codex CODEX_INNER names, when that is a file. */
function relayInner(): string | undefined {
  try { const f = fs.readFileSync(codexRelayMod().CODEX_INNER, "utf8").split(/\r?\n/)[0].trim(); return f && isFile(f) ? f : undefined; } catch { return undefined; }
}

function configuredMemoryLimit(provider: Provider): string | undefined {
  if (!LINUX) return undefined;
  const cfg = vscode.workspace.getConfiguration("entomatical");
  // Finding 10: global relay memory limits must come only from User settings, never a workspace's .vscode/settings.json.
  const setting = typeof cfg.inspect === "function"
    ? cfg.inspect<Partial<Record<Provider, unknown>>>("memory")?.globalValue
    : cfg.get<Partial<Record<Provider, unknown>>>("memory");
  let meminfo = "";
  if (setting?.[provider] === "auto") {
    try { meminfo = fs.readFileSync("/proc/meminfo", "utf8"); } catch { /* leave the wrapper's default */ }
  }
  return memoryMod().memoryLimit(setting, provider, meminfo);
}

const MEMORY_WARNED_KEY = "memoryWithoutWrapperWarned";
/**
 * Audit of 4 December 2026, finding 17: entomatical.memory is only handed on, as CLAUDE_SCOPE_MEM_MAX, to a process wrapper of the
 * user's own (inner-wrapper), which sets the limit. With a value set and no such wrapper recorded, say once per machine that no limit applies.
 */
function warnMemoryWithoutWrapper() {
  const cfg = vscode.workspace.getConfiguration("entomatical");
  const setting = typeof cfg.inspect === "function"
    ? cfg.inspect<Record<string, unknown>>("memory")?.globalValue
    : cfg.get<Record<string, unknown>>("memory");
  const inner = innerOf(WRAPPER);
  if (!Object.values(setting ?? {}).some(Boolean) || state.get(MEMORY_WARNED_KEY)) return;
  if (inner && fs.existsSync(inner) && !path.basename(inner).startsWith("entomatical-claude")) return;
  void state.update(MEMORY_WARNED_KEY, true);
  void vscode.window.showWarningMessage("Entomatical: entomatical.memory sets no memory limit on this machine. Entomatical only hands the value, as CLAUDE_SCOPE_MEM_MAX, to a process wrapper of your own (the one recorded in ~/.entomatical/inner-wrapper), and none is recorded.");
}

function relayInnerContents(inner: string, provider: "codex" | "grok" = "codex"): string {
  const limit = configuredMemoryLimit(provider);
  return limit ? `${inner}\nmem=${limit}\n` : inner + "\n";
}

/** Keeps the `mem=` line of each relay's inner file (Codex's and Grok's) at entomatical.memory's entry for its provider. */
async function refreshRelayMemory() {
  for (const [file, provider] of [[codexRelayMod().CODEX_INNER, "codex"], [providerPanelMod().GROK_INNER, "grok"]] as const) {
    let before: string;
    try { before = fs.readFileSync(file, "utf8"); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw e;
    }
    const after = relayInnerContents(before.split(/\r?\n/, 1)[0], provider);
    if (after !== before) {
      const atomic = sessionsMod().writeFileAtomic;
      if (typeof atomic === "function") atomic(file, after);
      else await writeInnerAtomic(file, after);
    }
  }
}

/**
 * F37 (29 November 2026): points chatgpt.cliExecutable at the placed relay, so Codex cards open in Codex's own panel in every
 * permission mode. CODEX_INNER keeps the codex the setting named before, else (only when it has none yet) the codex on PATH.
 */
async function turnOnRelay() {
  if (settingsOff() || !nodeOnPath()) return;
  const chatgpt = vscode.workspace.getConfiguration("chatgpt");
  const extension = vscode.extensions.getExtension("openai.chatgpt");
  if (chatgpt.get<boolean>("runCodexInWindowsSubsystemForLinux") || !extension || !fs.existsSync(codexRelayMod().RELAY) || relayIsOn()) return;
  const before = chatgpt.get<string | null>("cliExecutable")?.trim();
  if (before && isFile(before) && !isRelay(before)) await writeInnerAtomic(codexRelayMod().CODEX_INNER, relayInnerContents(before));
  else if (!relayInner()) {
    const found = codexMod().installedBinary();
    const inner = path.isAbsolute(found) ? found : codexMod().bundledCodex(extension.extensionPath);
    if (!inner) return;
    await writeInnerAtomic(codexRelayMod().CODEX_INNER, relayInnerContents(inner));
  }
  await recordEarlier(chatgpt, "cliExecutable", CODEX_EARLIER_KEY, isRelay);
  clearSettingRelay();
  settingRelay = true;
  try { await chatgpt.update("cliExecutable", codexRelayMod().RELAY, vscode.ConfigurationTarget.Global); }
  catch (e) { clearSettingRelay(); throw e; }
  if (!relayIsOn()) {
    // chatgpt.cliExecutable is application-scoped: Global writes the default profile, and a profile that sets the key itself still wins here.
    clearSettingRelay();
    void vscode.window.showWarningMessage(`Entomatical: this window's profile sets chatgpt.cliExecutable itself (${vscode.workspace.getConfiguration("chatgpt").get<string | null>("cliExecutable") ?? "null"}), which hides the Codex relay. Remove that line from this profile's settings (Preferences: Open User Settings (JSON)) and reload the window.`);
    return;
  }
  // If another window concurrently wrote RELAY first, onDidChangeConfiguration may not fire here: ensure settingRelay never sticks true.
  settingRelayTimer = setTimeout(() => { settingRelay = false; settingRelayTimer = undefined; }, 500);
  settingRelayTimer.unref?.();
  const inner = relayInner();
  const pick = await vscode.window.showInformationMessage(`Entomatical: chatgpt.cliExecutable now names the Codex relay (${codexRelayMod().RELAY}), so Codex cards open in Codex's own panel. It runs ${inner ?? "the codex on PATH"}. Reload the window for the Codex extension to start it.`, "Reload Window");
  if (pick) await vscode.commands.executeCommand("workbench.action.reloadWindow");
}
/** This build's own wrapper/entomatical-grok.js, which a dev host's grok.cliPath may name by hand. */
let ownGrokRelay: string | undefined;
const isGrokRelay = (f: string | null | undefined) => !!f && (path.resolve(f) === providerPanelMod().GROK_RELAY || sameFile(f, providerPanelMod().GROK_RELAY) || (!!ownGrokRelay && sameFile(f, ownGrokRelay)));
/** True when grok.cliPath names the Grok relay (F131), so Grok cards open in the Grok extension's panel. */
const grokRelayIsOn = () => isGrokRelay(vscode.workspace?.getConfiguration("grok").get<string>("cliPath")?.trim()); // ?.: a test's stand-in may have no workspace
/** What the Grok extension runs with grok.cliPath empty: ~/.grok/bin/grok, else the first grok on PATH; never a relay. */
function grokFound(): string | undefined {
  const dirs = [path.join(os.homedir(), ".grok", "bin"), ...(process.env.PATH ?? "").split(path.delimiter).filter((d) => path.isAbsolute(d))];
  for (const f of dirs.map((d) => path.join(d, "grok"))) {
    try { if (isFile(f) && !isGrokRelay(f)) { fs.accessSync(f, fs.constants.X_OK); return f; } } catch { /* not runnable */ }
  }
  return undefined;
}
/**
 * F131 (29 November 2026): points grok.cliPath at the placed Grok relay, so Grok cards open in the Grok extension's panel. GROK_INNER
 * keeps the grok the setting named before, else (only when it has none yet) grokFound's. Entomatical's own Grok runs (card terminals,
 * headless ACP, sign-in, usage: acpCommand in acp.ts, providerBinary in accounts.ts) never read grok.cliPath, so they keep the real grok.
 * The extension keeps the CLI it found until the window reloads (sidebar.js locateProvider caches it), so the message offers Reload Window.
 */
async function turnOnGrokRelay() {
  if (settingsOff() || !nodeOnPath()) return;
  const grok = vscode.workspace.getConfiguration("grok");
  if (!installedGrok() || !fs.existsSync(providerPanelMod().GROK_RELAY) || grokRelayIsOn()) return;
  // Finding 10: read only the user's global grok.cliPath so a workspace setting cannot poison ~/.entomatical/grok-inner.
  const before = (typeof grok.inspect === "function" ? grok.inspect<string>("cliPath")?.globalValue : grok.get<string>("cliPath"))?.trim();
  if (before && isFile(before) && !isGrokRelay(before)) await writeInnerAtomic(providerPanelMod().GROK_INNER, relayInnerContents(before, "grok"));
  else if (!fs.existsSync(providerPanelMod().GROK_INNER)) { const found = grokFound(); if (found) await writeInnerAtomic(providerPanelMod().GROK_INNER, relayInnerContents(found, "grok")); }
  await recordEarlier(grok, "cliPath", GROK_EARLIER_KEY, isGrokRelay);
  await grok.update("cliPath", providerPanelMod().GROK_RELAY, vscode.ConfigurationTarget.Global);
  invalidateProviderPanels();
  if (!grokRelayIsOn()) {
    // A workspace or folder value outranks the Global one just written.
    const now = vscode.workspace.getConfiguration("grok"), seen = now.inspect<string>("cliPath");
    const from = seen?.workspaceFolderValue !== undefined ? "a folder setting (.vscode/settings.json of this window's folder)"
      : seen?.workspaceValue !== undefined ? "a workspace setting (this window's workspace or .vscode/settings.json)" : "a setting Entomatical cannot see";
    void vscode.window.showWarningMessage(`Entomatical: grok.cliPath was set to the Grok relay (${providerPanelMod().GROK_RELAY}), but this window still reads it as ${JSON.stringify(now.get<string>("cliPath") ?? "")}, so the Grok panel is unavailable here. That value probably comes from ${from}.`);
    return;
  }
  let inner: string | undefined;
  try { inner = fs.readFileSync(providerPanelMod().GROK_INNER, "utf8").split(/\r?\n/)[0].trim() || undefined; } catch { inner = undefined; }
  const pick = await vscode.window.showInformationMessage(`Entomatical: grok.cliPath now names the Grok relay (${providerPanelMod().GROK_RELAY}). Reload the window to enable the Panel choice for Grok tasks. It runs ${inner ?? "the grok on PATH"}.`, "Reload Window");
  if (pick) await vscode.commands.executeCommand("workbench.action.reloadWindow");
}
const isDevWrapper = (w: string | undefined) => !!w && !!devWrapper && sameFile(w, devWrapper);
/** True when this build's wrapper is the claudeProcessWrapper setting. */
const wrapperIsOn = () => {
  const w = vscode.workspace.getConfiguration("claudeCode").get<string>("claudeProcessWrapper")?.trim();
  return !!w && (isOwnWrapper(w) || isDevWrapper(w));
};
/**
 * A retired Entomatical build's wrapper: named like ours, in another folder (the speech edition retired on 2 November 2026 left one in
 * ~/.entomatical-speech). Never started, since it would start ours again forever; setPanel replaces it with ours.
 */
const isRetiredWrapper = (w: string) => path.basename(w).startsWith("entomatical-claude") && !isOwnWrapper(w) && !isDevWrapper(w);
/** What the inner-wrapper file beside a wrapper names, or "" when there is none. */
function innerOf(wrapper: string): string {
  try {
    return fs.readFileSync(path.join(path.dirname(wrapper), "inner-wrapper"), "utf8").trim();
  } catch {
    return "";
  }
}
// Claude Code 2.1.312 follows the folder its sign-in check reports only when no process wrapper is set. With ours its session list reads
// its own process environment, not the claudeCode.environmentVariables setting, so a session missing there opens as a blank new chat.
const panelHistoryDir = () => (wrapperIsOn() ? process.env.CLAUDE_CONFIG_DIR || sessionsMod().DEFAULT_DIR : accountsMod().activeConfigDir() || sessionsMod().DEFAULT_DIR);

/**
 * Whether this build replaces the machine-wide files in ~/.entomatical (panel wrapper, hook scripts, codex-hook.js). An Extension
 * Development Host isolates only its --user-data-dir, so it would overwrite the installed build's copies; ENTOMATICAL_PLACE_FILES=1 lets it.
 */
const placesFiles = (mode: vscode.ExtensionMode) => mode === vscode.ExtensionMode.Production || process.env.ENTOMATICAL_PLACE_FILES === "1";

/**
 * Copies each bundled wrapper file into place when it differs. Elsewhere through a temp file renamed over the old copy, so a panel
 * starting meanwhile finds one or the other. On Windows a running .exe can't be overwritten but can be renamed, so the new one is
 * copied beside it and swapped in (swapWrapper); leftovers are deleted once no panel uses them. A failure is one warning: activation goes on with the old copy.
 */
/**
 * Windows: copies to `<target>.new` first, then moves the old copy to `old` and the new one into place, so a failed copy or rename
 * never leaves no wrapper (audit, 10 November 2026). A failure throws after putting the old copy back and removing the `.new`.
 */
function swapWrapper(bundled: string, target: string, old: string, f: Pick<typeof fs, "copyFileSync" | "renameSync" | "rmSync" | "existsSync"> = fs) {
  const fresh = `${target}.new-${process.pid}-${cryptoMod().randomBytes(4).toString("hex")}.new`;
  let moved = false, swapped = false;
  try {
    f.copyFileSync(bundled, fresh);
    if (f.existsSync(target)) {
      f.renameSync(target, old);
      moved = true;
    }
    f.renameSync(fresh, target);
    swapped = true;
  } catch (e) {
    if (moved) {
      try { f.renameSync(old, target); } catch { /* rollback best effort; preserve original error */ }
    }
    throw e;
  } finally {
    if (!swapped) {
      try { f.rmSync(fresh, { force: true }); } catch { /* */ }
    }
  }
}

function placeWrapper(extensionPath: string): boolean {
  try {
    const dir = path.dirname(WRAPPER);
    fs.mkdirSync(dir, { recursive: true });
    const now = Date.now();
    for (const f of fs.readdirSync(dir).filter((f) => /^entomatical-(claude|codex)\.(old-|.*\.new$)/.test(f))) {
      const full = path.join(dir, f);
      try {
        if (f.endsWith(".new") && now - fs.statSync(full).mtimeMs < 10_000) continue; // may belong to a concurrently starting window
        fs.rmSync(full);
      } catch {
        // still running or in use
      }
    }
    for (const [name, target] of wrapperFiles()) {
      const bundled = path.join(extensionPath, "wrapper", name);
      if (!fs.existsSync(bundled)) continue;
      const same = fs.existsSync(target) && fs.readFileSync(target).equals(fs.readFileSync(bundled));
      if (WIN) {
        if (same) continue;
        const ext = path.extname(target);
        swapWrapper(bundled, target, path.join(dir, `${path.basename(target, ext)}.old-${Date.now()}-${process.pid}-${cryptoMod().randomBytes(4).toString("hex")}${ext}`));
      } else if (same) fs.chmodSync(target, 0o755); // a copy that lost its execute bit
      else {
        const tmp = `${target}.${process.pid}.${cryptoMod().randomBytes(4).toString("hex")}.tmp`;
        try {
          fs.copyFileSync(bundled, tmp);
          fs.chmodSync(tmp, 0o755); // the .vsix does not keep the execute bit
          fs.renameSync(tmp, target);
        } finally {
          fs.rmSync(tmp, { force: true });
        }
      }
    }
    return true;
  } catch (e) {
    void vscode.window.showWarningMessage(`Entomatical: could not update the panel wrapper in ${path.dirname(WRAPPER)} (${e instanceof Error ? e.message : e}). Panel sessions use the copy already there.`);
    return false;
  }
}

/**
 * WSL mode is on, but WSL did not answer at activation. Codex starts fail with WSL_NOT_ANSWERING (codex.ts) while this checks WSL
 * every 30 seconds without blocking the window. Once WSL answers, the window must reload: the board read Codex's home at activation.
 */
function waitForCodexWsl(context: vscode.ExtensionContext) {
  codexMod().awaitCodexWsl();
  let stopped = false, wake = () => {};
  context.subscriptions.push({ dispose: () => { stopped = true; wake(); } });
  void Promise.resolve(vscode.window.showErrorMessage(`Entomatical: ${codexMod().WSL_NOT_ANSWERING}`, "Check Now")).then((pick) => { if (pick) wake(); });
  void (async () => {
    try {
      while (!stopped) {
        await new Promise<void>((ok) => { const t = setTimeout(ok, 30_000); t.unref?.(); wake = () => { clearTimeout(t); ok(); }; });
        if (stopped) return;
        let found: Awaited<ReturnType<typeof findCodexWsl>> | undefined;
        try { found = await codexMod().findCodexWslLater(); }
        catch (e) { console.error("Entomatical: WSL check", e instanceof Error ? e.message : e); continue; }
        if (!found || stopped) continue;
        const pick = await Promise.resolve(vscode.window.showInformationMessage(`Entomatical: WSL (${found.distro}) answers again. Reload the window to run Codex tasks there.`, "Reload Window")).catch(() => undefined);
        if (pick) void vscode.commands.executeCommand("workbench.action.reloadWindow");
        return;
      }
    } catch (e) { console.error("Entomatical: waitForCodexWsl", e instanceof Error ? e.message : e); }
  })();
}

/**
 * Logs the Codex Entomatical runs and its version, and warns when chatgpt.cliExecutable is unset (so the Codex extension runs its bundled
 * copy) and that copy's version differs: two CLI versions then share ~/.codex. Runs after activation, never holding it up.
 * The warning's button writes that setting for the user (it is an application setting, so never a workspace's); the settings
 * listener in activate() then offers Reload Window.
 */
export async function noteCodexVersion(via: string, unset: boolean) {
  try {
    const run = codexMod().codexCommand(["--version"]);
    const ours = await codexMod().codexVersion(run.file, run.args);
    console.log(`Entomatical: Codex runs ${codexMod().codexTextPath()} (${via}), ${ours ?? "which gave no version"}`);
    if (!unset || !ours || codexMod().codexWsl()) return; // in WSL the Codex extension runs WSL's codex too, not its bundled one
    const bundled = codexMod().bundledCodex(vscode.extensions.getExtension("openai.chatgpt")?.extensionPath);
    const theirs = bundled && (await codexMod().codexVersion(bundled));
    if (!theirs || theirs === ours) return;
    const set = "Set chatgpt.cliExecutable";
    const pick = await vscode.window.showWarningMessage(`Entomatical: Codex tasks run ${ours} (${run.file}), but the Codex extension runs its bundled ${theirs}. Set chatgpt.cliExecutable to ${run.file} so both run the same Codex.`, set);
    if (pick !== set) return;
    try { await vscode.workspace.getConfiguration("chatgpt").update("cliExecutable", run.file, vscode.ConfigurationTarget.Global); }
    catch (e) { void vscode.window.showErrorMessage(`Entomatical: chatgpt.cliExecutable was not set: ${e instanceof Error ? e.message : e}`); }
  } catch (e) { console.error("Entomatical: Codex version", e instanceof Error ? e.message : e); }
}


/** Keep repeated clicks from dispatching a second continuation while the first is being acknowledged. */
const resuming = new Set<string>();
async function resumeTask(board: Board, task: Task, openIn?: "panel" | "terminal"): Promise<"pending" | "opened" | "start" | "continued"> {
  if (resuming.has(task.id)) return "pending";
  board.mustOwn();
  resuming.add(task.id); board.refresh();
  try {
    board.reconcile(task);
    if (board.resetUnstarted(task)) {
      await handle(board, { type: "start", id: task.id }); // Start owns the first turn's launch receipt.
      return "start";
    }
    let found = task.sessionId ? board.external.get(task.sessionId) : undefined;
    const busy = found?.status === "busy", waiting = found?.status === "waiting";
    if (busy || waiting || board.waitingToStart(task) || task.status === "needs-input" || task.status === "running" && board.live().includes(task.id)) {
      if (busy || waiting) board.update(task, { status: waiting ? "needs-input" : "running", interrupted: undefined });
      await handle(board, { type: "open", id: task.id });
      return "opened";
    }
    // F41 (the user, 26 November 2026): a live, idle background session is held by no window (Claude Code's daemon hosts it), so
    // "Resume it there" named a window that does not exist. The board ends it, as Switch account does, and continues its
    // conversation below as for a found session that has ended: in a board terminal, or in the panel when it is on. One that
    // does not end throws the reason. A session in another window or terminal is not ended: it keeps the refusals below.
    // F132: Panel or Terminal, picked beside Resume on an orchestrator's card; with no pick the card stays where it is. A card that
    // goes to the panel while the panel is off is refused here, before a session is ended or the card is changed.
    // Where it resumes with no pick: the panel when the user chose it, or when its session is live there now (F117).
    const chosen = !!task.orchestrator && board.orchestratorInPanel(task);
    const here = chosen || (!!task.orchestrator && !!found && !board.terminal(task) && !task.cardTerminal);
    const moves = !!openIn && !!task.orchestrator && here !== (openIn === "panel");
    if (moves && !board.panelChoice(task)) throw new Error("Only an orchestrator you added on a Claude account can move between the panel and a terminal.");
    if (moves && board.terminal(task)) throw new Error("This card's session is still open in its terminal. Stop it, then Resume in the panel.");
    if (!!task.orchestrator && (openIn ? openIn === "panel" : chosen) && !wrapperIsOn() && !board.terminal(task))
      throw new Error("This orchestrator opens in the Claude Code panel, and the panel is off. Turn it on (Entomatical: Open Tasks in Claude Code Panel), or choose Terminal beside Resume.");
    if (await board.endBackgroundToResume(task)) found = undefined;
    // Never mark takenOver: orchestrators keep control of their cards even when the user steps in.
    // A run's Claude or Codex card is no longer headless (the user, 8 December 2026), but his Resume on it is his stepping in all the same.
    if (task.headless || task.openedBy || task.watchedBy) board.update(task, { ...(task.headless ? { headless: undefined } : {}), ...(task.openedBy || task.watchedBy ? { humanIntervened: true } : {}) });
    // Claude ignores initialPrompt on an already-open tab, and one conversation must not run twice. End only this window's idle session.
    const endFound = async () => {
      if (!found) return;
      if (!(await ancestors(found)).includes(process.pid)) throw new Error("This session is open in another window. Resume it there.");
      board.killSession(task);
      if (!await board.ended(task)) throw new Error("The idle session did not close. Open it to check before resuming.");
      found = undefined;
    };
    if (moves) {
      await endFound(); // before the card changes: a refusal leaves it as it was
      if (openIn === "terminal") await closeClaudeTab(board, task);
      board.setOrchestratorPanel(task, openIn === "panel");
    }
    // An orchestrator resumes in a board terminal, where the board can type its notices (Board.canDeliver); the panel takes none. One
    // whose session is live in the panel now (Make orchestrator on a panel card, F117) stays there, and so does one the user chose the
    // panel for (F132): its Resume prompt says how to hear the notices again, since the listener ended with the old session.
    const inPanel = !!task.orchestrator && board.orchestratorInPanel(task);
    const panel = task.launchIn !== "terminal" && !board.terminal(task) && !task.cardTerminal && !(task.orchestrator && !inPanel && !found) && wrapperIsOn() && board.canResumeInPanel(task) ? async () => {
      await endFound();
      const tabs = await closeClaudeTab(board, task);
      if (tabs > 1) throw new Error("More than one Claude tab matches this card. Close its old tab, then Resume.");
      await board.openInPanel(task, panelHistoryDir(), task.orchestrator ? `Resume. ${orchestratorMod().panelListenNote(board.boardCli)}` : "Resume.");
    } : undefined;
    await board.continueTask(task, panel);
    return "continued";
  } finally {
    resuming.delete(task.id); board.refresh();
  }
}

/**
 * Board.continueInWindow (the user, 4 December 2026): a card that hit a limit outside a board terminal carries on without being asked.
 * Its session, in a Claude panel of this window, is ended and its tab closed; on `account` it then moves as Switch account moves it
 * (without the picker and the question), and Resume continues it, in the panel when the panel is on. The launch reads the card's
 * settings file again, so a Fable-limited account runs Opus with the card's effort and permission.
 */
async function continueInWindow(board: Board, task: Task, account?: string): Promise<void> {
  const live = task.sessionId ? board.external.get(task.sessionId) : undefined;
  if (live) {
    if (!live.pid || !(await ancestors(live)).includes(process.pid)) throw new Error("its session is not in a board terminal or a Claude panel of this window");
    board.killSession(task);
    if (!await board.ended(task)) throw new Error("its session did not end within 10 seconds");
  }
  if (task.panel || live) {
    const tabs = await closeClaudeTab(board, task);
    if (tabs > 1) throw new Error("more than one Claude tab matches it; close its old tab");
  }
  board.mustOwn();
  const next = account ? board.switchAccount(task, account) : "resume";
  await handle(board, { type: next, id: task.id });
}

type SwitchPick = vscode.QuickPickItem & { account?: import("./board").Account; limit?: import("./limits").LimitInfo };

function buildSwitchAccountPicks(board: Board, task: Task, opts: { includeLimited: boolean }): SwitchPick[] {
  let here: string | undefined;
  try { here = task.provider ? undefined : board.configDirOf(task); } catch { here = undefined; }
  const rows = accountsMod().accountRows();
  const rowOf = (a: { configDir?: string; provider?: string }) => rows.find((r) =>
    (r.provider ?? "") === (a.provider ?? "") && (a.provider === "codex" || a.provider === "antigravity" || sessionsMod().sameFolder(r.configDir, a.configDir ?? "")));
  const hereEmail = (here !== undefined ? rowOf({ configDir: here })?.email : undefined) ?? task.account?.replace(/ \(.*\)$/, "").toLowerCase();
  const available: SwitchPick[] = [];
  const limitedPicks: SwitchPick[] = [];
  for (const a of board.accountList().filter((a) => (!task.adopted || (a.provider ?? "") === (task.provider ?? ""))
    && a.name !== task.account && (a.provider || task.provider || here === undefined || !sessionsMod().sameFolder(a.configDir ?? "", here)))) {
    const row = rowOf(a), u = row?.usage;
    const other = (a.provider ?? "") !== (task.provider ?? "");
    const limit = board.limitOfAccount?.(a, !other ? task.model : undefined);
    if (limit && !opts.includeLimited) continue;
    const providerDesc = a.provider ? ({ codex: "Codex", grok: "Grok", antigravity: "Antigravity" } as Record<string, string>)[a.provider] : `Claude · ${a.configDir ? path.basename(a.configDir) : "~/.claude"}`;
    const baseDesc = [
      limit && limitsMod().formatQuickPickLimit(limit),
      providerDesc,
      row?.plan,
      !a.provider && !task.provider && row?.email && row.email === hereEmail && "same login as this task's account, so the same limit",
      other && task.sessionId && "starts a new conversation",
    ].filter(Boolean).join(" · ");
    const item: SwitchPick = {
      label: limit ? `$(circle-slash) ${a.name}` : a.name,
      description: baseDesc,
      detail: usageLine(u, undefined, row?.plan),
      account: a,
      ...(limit ? { limit } : {}),
    };
    if (limit) limitedPicks.push(item);
    else available.push(item);
  }
  return opts.includeLimited && limitedPicks.length
    ? [...available, { label: "At a usage limit", kind: vscode.QuickPickItemKind?.Separator ?? -1 }, ...limitedPicks]
    : available;
}

async function stopCardSessionForMove(
  board: Board,
  task: Task,
  targetAccount?: string,
  precomputedStarted?: import("./sessions").LiveSession[],
): Promise<void> {
  const running = board.own().includes(task.id);
  const live = !running && task.sessionId ? board.external.get(task.sessionId) : undefined;
  const background = !running ? board.background(task) : undefined;
  const panelHere = !background && !!live?.pid && (await ancestors(live)).includes(process.pid);
  if (live && !panelHere && !background) throw new Error("This session is open in another window. Close it there, then switch.");
  const started = precomputedStarted ?? (targetAccount ? board.backgroundToMove(task, targetAccount) : []);
  if (running || panelHere) {
    if (running) await board.stop(task); else board.killSession(task);
    if (!await board.ended(task)) throw new Error("The session did not end within 10 seconds. Stop it, then switch again.");
  }
  if (background) {
    const [still] = await board.endBackground(task, [background]);
    if (still) throw new Error(still.unread ? `${board.backgroundLeft(still)} Stop it in Claude Code, then switch again.` : "The session did not end within 10 seconds. Stop it, then switch again.");
  }
  if (targetAccount) {
    try { await board.endAndMoveBackground(task, started, targetAccount); } catch (e) {
      if (!(running || panelHere) || !(e instanceof Error)) throw e;
      throw new Error(`${e.message} "${task.title}" itself was stopped and is still on ${task.account ?? "its account"}: press Resume to continue it there.`);
    }
  }
  if (panelHere || (task.panel && !running)) {
    const tabs = await closeClaudeTab(board, task);
    if (tabs > 1 || (tabs === 0 && panelHere)) void vscode.window.showInformationMessage(`Entomatical: close the old Claude tab of "${task.title}" yourself; Entomatical could not tell which tab was its. Then press Resume on the card to continue on the new account.`);
  }
}

/** Single-fire guard preventing duplicate F184 handoff completions when Review transitions race. */
const completingHandoff = new Set<string>();

async function completePendingHandoffAndStart(
  board: Board,
  task: Task,
  found?: { file: string; text: string },
): Promise<void> {
  if (completingHandoff.has(task.id) || disposedBoards.has(board)) return;
  completingHandoff.add(task.id);
  try {
    board.mustOwn();
    const current = board.get(task.id);
    if (!current?.pendingHandoff) return;
    await stopCardSessionForMove(
      board,
      current,
      current.pendingHandoff.mode === "switch" ? current.pendingHandoff.targetAccount : undefined,
    );
    const latest = board.get(task.id);
    if (!latest?.pendingHandoff) return;
    const next = board.completeHandoffContinue(latest, found);
    await handle(board, { type: next, id: latest.id });
  } finally {
    completingHandoff.delete(task.id);
  }
}

async function completePendingHandoffOnReview(board: Board, task: Task): Promise<void> {
  if (disposedBoards.has(board) || completingHandoff.has(task.id)) return;
  const current = board.get(task.id);
  const pending = current?.pendingHandoff;
  if (!current || !pending || current.status !== "review" || current.interrupted || current.cancelled) return;
  const statusAtMs = Date.parse(current.statusAt ?? current.updatedAt ?? "");
  if (Number.isFinite(statusAtMs) && statusAtMs < pending.requestedAt - 2000) return;
  const dir = handoffsMod().handoffDir(board.repo);
  const reply = board.finalReply?.(current) ?? board.lastReply?.(current);
  const found = handoffContinueMod().findWrittenHandoff(dir, pending.requestedAt, reply);
  await completePendingHandoffAndStart(board, current, found);
}

/**
 * Fix it (F06) and Accept prompt (F97): the prompt goes to the task's session (Board.sendPrompt). One the board cannot type into gets it
 * on the clipboard, and is opened.
 */
async function sendOrPaste(board: Board, task: Task, prompt: string, what = "the fix prompt"): Promise<"sent" | "copied"> {
  const outgoing = task.provider === "codex"
    ? attachmentsMod().translateAttachmentText(prompt, (p) => codexMod().toCodexPath(p))
    : prompt;
  if (await board.sendPrompt(task, outgoing) !== "paste") return "sent";
  await vscode.env.clipboard.writeText(outgoing);
  if (task.sessionId && wrapperIsOn() && board.canResumeInPanel(task) && task.panel) await board.openInPanel(task, panelHistoryDir());
  else if (task.codexEditor && task.sessionId) await board.resume(task);
  else if (task.providerPanel && !task.cardTerminalStarted) await board.openProviderPanel(task).catch(() => undefined); // F131: the extension panel the board cannot type into
  void vscode.window.showInformationMessage(`Entomatical: ${what} for "${task.title}" is on the clipboard. Paste it into its session.`);
  return "copied";
}

async function startMetaLordE2eCard(board: Board, entries: import("./metalord").DeferredTestEntry[], recordPrompt?: (id: string) => void): Promise<void> {
  board.mustOwn();
  const current = new Map(board.metaLordDeferredTests().entries.map((e) => [e.cardId, e]));
  const gaps = entries.filter((e) => current.get(e.cardId)?.at === e.at && current.get(e.cardId)?.reason === e.reason);
  if (!gaps.length) return;
  const cfg = board.metaLordConfig();
  const acct = board.resolveAccount(cfg.account, cfg.model, cfg.provider);
  const prompt = [
    "Review the following outstanding verification requests against each card's task, existing evidence and project rules.",
    ...gaps.map((e) => `- Card ${e.cardId} ("${e.cardTitle}"): ${e.reason}`),
    "",
    "Run only the smallest authorized check needed for each remaining gap. Report what was resolved and what still needs attention.",
  ].join("\n");
  const added = board.add(
    "Review verification gaps",
    prompt,
    acct?.name,
    undefined,
    cfg.model,
    cfg.effort,
    undefined,
  );
  // The durable card now owns this snapshot, even if starting its session must be retried.
  board.clearMetaLordDeferredTests(gaps);
  recordPrompt?.(added.id);
  await handle(board, { type: "start", id: added.id });
}

const SHOW_OUTPUT = "Show Output", TRY_FIXING = "Try fixing it";
/**
 * the user, 4 December 2026: "Anytime there is any kind of error that interferes with finishing a card it must be logged verbosely and
 * the user must be given the choices Close, Show Output or Try fixing it." The error is in the log already, with its detail
 * (Board.completeHeld, autoFinish: errorTrace). Close does nothing; Show Output opens the Entomatical Output channel, as Show log did
 * (F103); Try fixing it gives the card what it needs to fix the cause and finish (Board.startFinishFix), then sends its own session
 * finishFixPrompt. how: button, the user's own Finish (a modal dialog); retry, his Finish run again at the card's request, and auto, a
 * run's automatic finish (a notification for both: nobody clicked anything just now). Never throws.
 */
async function finishFailed(board: Board, id: string, error: unknown, how: "button" | "retry" | "auto"): Promise<void> {
  try {
    const close: vscode.MessageItem = { title: "Close", isCloseAffordance: true };
    const said = error instanceof Error ? error.message : String(error), title = board.get(id)?.title ?? id;
    const message = how === "auto" ? `Entomatical: "${title}" did not finish by itself. ${said}`
      : how === "retry" ? `Entomatical: Finish of "${title}", run again at its request, did not complete. ${said}` : `Entomatical: ${said}`;
    const pick = await vscode.window.showErrorMessage(message, { modal: how === "button" }, close, { title: SHOW_OUTPUT }, { title: TRY_FIXING });
    if (pick?.title === SHOW_OUTPUT) return showErrorLog();
    if (pick?.title !== TRY_FIXING) return;
    const task = board.get(id);
    if (!task || task.status === "done") return void vscode.window.showInformationMessage(`Entomatical: "${title}" is ${task ? "finished already" : "no longer on the board"}, so there is nothing to fix.`);
    if (!task.worktree) throw new Error(`"${task.title}" has no worktree, so its session has nothing to fix there.`);
    // A governed run's card cannot finish itself: the user presses Finish once the cause is fixed.
    const finish: FixFinish = how === "auto" ? "auto" : task.governed || task.governedBy ? "user" : "retry";
    const prompt = finishMod().finishFixPrompt({ title: task.title, id: task.id, branch: task.branch ?? "", error, log: errorLogMod().logFile(board.dir), logged: errorLogMod().logSettings().enabled,
      cli: board.boardCli, finish });
    board.startFinishFix(task, finish);
    try { await askCard(board, board.get(id) ?? task, prompt); }
    catch (sent) {
      const now = board.get(id);
      if (now) board.endFinishFix(now);
      await vscode.env.clipboard.writeText(prompt);
      throw new Error(`"${task.title}": its session could not be sent the error (${sent instanceof Error ? sent.message : String(sent)}). The prompt for it is on the clipboard.`);
    }
    void vscode.window.showInformationMessage(`Entomatical: "${task.title}" was sent the error. ${finish === "user" ? "When it says the cause is fixed, press Finish again."
      : "It fixes the cause and finishes itself; if it cannot, it says why in its session."}`);
  } catch (e) {
    void vscode.window.showErrorMessage(`Entomatical: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * A prompt Entomatical wrote goes into the card's own session, which Finish closed (F60, the remote refused). Grok, Antigravity and
 * hidden cards get a headless follow-up; a live terminal gets it typed; a Claude panel card is reopened in the panel, the wrapper
 * sending the prompt; every other card (Claude or Codex terminal, card terminal, Codex's editor) is resumed with it. Throws when
 * it cannot be sent.
 */
async function askCard(board: Board, task: Task, prompt: string, beforeSend?: () => void): Promise<void> {
  board.mustOwn();
  beforeSend?.();
  if (task.providerPanel && !task.cardTerminalStarted) { await board.sendToProviderPanel(task, prompt, beforeSend); return; } // F131: throws for a panel the board cannot type into
  if (!task.sessionId) throw new Error("it has no session");
  // A card the board runs (the user, 8 December 2026: in its card terminal, typed there or resumed there) takes it as the board's own follow-up.
  if (task.provider === "grok" || task.provider === "antigravity" || ((task.headless || task.openedBy || task.planRun?.review === "model") && !task.takenOver)) { await board.followUpManaged(task, prompt, true, beforeSend); return; }
  if (board.terminal(task)) { await board.send(task, prompt, true, undefined, beforeSend); return; }
  if (task.panel && !task.cardTerminal && wrapperIsOn() && board.canResumeInPanel(task)) {
    // An idle session still open in its tab ignores a new initialPrompt, and one conversation must not run twice: end it first, as Resume does.
    const found = board.external.get(task.sessionId);
    if (found) {
      if (found.status === "busy" || found.status === "waiting") throw new Error("its session is busy in its Claude tab");
      if (!(await ancestors(found)).includes(process.pid)) throw new Error("its session is open in another window");
      beforeSend?.();
      board.killSession(task);
      if (!await board.ended(task)) throw new Error("its idle session did not close");
    }
    beforeSend?.();
    if (await closeClaudeTab(board, task) > 1) throw new Error("more than one Claude tab matches this card");
    await board.openInPanel(task, panelHistoryDir(), prompt, beforeSend);
    return;
  }
  (await board.resume(task, prompt, beforeSend))?.show(false);
}

/** True when a wrapper path is Entomatical's own (which, started through itself, would loop forever). */
function isOwnWrapper(wrapper: string) {
  return path.resolve(wrapper) === WRAPPER || sameFile(wrapper, WRAPPER);
}

/**
 * Turns the panel wrapper on. A wrapper set before it (e.g. a memory-cap launcher) is kept in the chain.
 * claudeProcessWrapper is a per-profile setting, but INNER is one file for the whole machine, so it is only ever set to a real
 * wrapper: a profile with none set must not clear the one another profile's sessions rely on.
 */
async function setPanel() {
  if (wrapperIsOn()) return; // already ours, or the dev host's own wrapper
  if (!nodeOnPath()) throw new Error(noNode());
  if (!fs.existsSync(WRAPPER)) throw new Error(`The panel wrapper is missing at ${WRAPPER}. Only an installed Entomatical places it; in an Extension Development Host set ENTOMATICAL_PLACE_FILES=1.`);
  const config = vscode.workspace.getConfiguration("claudeCode");
  const current = typeof config.inspect === "function"
    ? config.inspect<string>("claudeProcessWrapper")?.globalValue
    : config.get<string>("claudeProcessWrapper");
  const trimmed = current?.trim() ?? "";
  if (!trimmed || !isOwnWrapper(trimmed)) {
    let earlier = trimmed;
    // A retired build's wrapper is dropped; what it kept inside it is what this profile had before any Entomatical.
    for (let i = 0; earlier && isRetiredWrapper(earlier) && i < 8; i++) earlier = innerOf(earlier);
    if (earlier && isOwnWrapper(earlier)) earlier = "";
    if (earlier) await writeInnerAtomic(INNER, earlier);
    // What this profile had, for entomatical.restorePanelSettings: INNER is one file for every profile, so it cannot say.
    await state?.update(CLAUDE_EARLIER_KEY, earlier || null);
  }
  await config.update("claudeProcessWrapper", WRAPPER, vscode.ConfigurationTarget.Global);
}

/**
 * True when Claude tasks open in a Claude Code panel. F131 (the user, 27 November 2026): the panel is the default wherever the Claude
 * Code extension is installed, so the first Start turns it on and says what it set; it asked "Open Entomatical tasks in the Claude
 * Code panel?" before. Card terminal on the form keeps a card in its terminal (the user, 29 November 2026). The terminal, without asking, where there
 * is no panel to use: no Claude Code extension, no placed wrapper, or a development host that places no files (its wrapper is set by
 * hand, see devWrapper, so a check never changes that profile's setting by itself).
 */
async function usePanel(): Promise<boolean> {
  if (!nodeOnPath()) return false; // the wrapper could not start: the card keeps its terminal
  if (wrapperIsOn()) return true;
  if (settingsOff() || devWrapper || !panelHost.installed(CLAUDE_EXTENSION) || !fs.existsSync(WRAPPER)) return false;
  await setPanel();
  if (!wrapperIsOn()) {
    // A workspace or folder setting outranks the Global one just written.
    const now = vscode.workspace.getConfiguration("claudeCode"), seen = typeof now.inspect === "function" ? now.inspect<string>("claudeProcessWrapper") : undefined;
    const from = seen?.workspaceFolderValue !== undefined ? "a folder setting (.vscode/settings.json of this window's folder)"
      : seen?.workspaceValue !== undefined ? "a workspace setting (this window's workspace or .vscode/settings.json)" : "a setting Entomatical cannot see";
    void vscode.window.showWarningMessage(`Entomatical: claudeCode.claudeProcessWrapper was set to Entomatical's wrapper (${WRAPPER}), but this window still reads it as ${JSON.stringify(now.get<string>("claudeProcessWrapper") ?? "")}, so Claude tasks stay in a terminal. That value probably comes from ${from}.`);
    return false;
  }
  void vscode.window.showInformationMessage("Entomatical: Claude tasks open in the Claude Code panel. This set claudeCode.claudeProcessWrapper in your user settings to Entomatical's small wrapper (on Linux a wrapper already set there keeps running, inside it): it runs board tasks in their worktree and account, and every other Claude session passes through unchanged.");
  return true;
}

// Audit of 3 December 2026, finding 4: the Claude wrapper and the Codex and Grok relays in ~/.entomatical run with node from PATH
// (the Windows launcher looks for node.exe there, the others start with "#!/usr/bin/env node"). Without node, Entomatical leaves the
// three settings of the other extensions alone, and entomatical.restorePanelSettings writes back what they held before.
/** True when node is on PATH and is 18 or newer. A variable, so a test can make node missing. */
let nodeOnPath = () => !nodeTooOld(programMod().findProgram?.("node"));
const NO_NODE = "Node.js is not on PATH, so the Claude Code setting claudeCode.claudeProcessWrapper was left alone: Entomatical's wrapper needs node. Install Node.js, then run this command again.";
// Audit of 4 December 2026, finding 5: hook/hook.js and tools/board.js need Node.js 18 (the wrapper and the relays 14). An older node
// cannot even load them, so they cannot say so themselves: the node on PATH is asked its version here, once per window.
/** The node on PATH that was asked, and why it cannot run Entomatical's files ("" when it can). */
let nodeAsked: { file: string; why: string } | undefined;
function parseNodeVersionWhy(file: string, version: string): string {
  const major = Number(/^v(\d+)\./.exec(version.trim())?.[1]);
  return !major ? `The version of the Node.js on PATH (${file}) could not be read` : major < 18 ? `Node.js ${version.trim()} is on PATH` : "";
}
/** Async startup probe so activation never blocks on `execFileSync(node, ["--version"])`. */
async function probeNodeOnPath(): Promise<string> {
  const file = programMod().findProgram?.("node");
  if (!file) { nodeAsked = undefined; return "Node.js is not on PATH"; }
  if (nodeAsked?.file === file) return nodeAsked.why;
  const version = await new Promise<string>((resolve) => {
    try {
      const child = cpMod().execFile(file, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 10_000 }, (err, stdout) => {
        resolve(!err && typeof stdout === "string" ? stdout : "");
      });
      child?.unref?.();
    } catch {
      // Test stubs may forbid async execFile while stubbing execFileSync for node --version.
      try {
        resolve(cpMod().execFileSync(file, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).trim());
      } catch { resolve(""); }
    }
  });
  nodeAsked = { file, why: parseNodeVersionWhy(file, version) };
  return nodeAsked.why;
}
/** "" when the node at `file` can run them, else why not: it is missing, "Node.js v16.20.2 is on PATH", or its version could not be read. */
function nodeTooOld(file: string | undefined): string {
  if (!file) { nodeAsked = undefined; return "Node.js is not on PATH"; }
  if (nodeAsked?.file !== file) {
    let version = "";
    try { version = cpMod().execFileSync(file, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
    catch { /* counts as not usable */ }
    nodeAsked = { file, why: parseNodeVersionWhy(file, version) };
  }
  return nodeAsked.why;
}
/** What the command says when nodeOnPath is false. */
const noNode = () => nodeAsked?.why ? `${nodeAsked.why}, so the Claude Code, Codex and Grok settings were left alone: Entomatical's wrapper, relays and hooks need Node.js 18 or newer. Install it, then run this command again.` : NO_NODE;
/** Set by entomatical.restorePanelSettings: Entomatical then sets none of the three settings until entomatical.usePanel clears it. */
const SETTINGS_OFF_KEY = "panelSettingsOff";
/** What each setting held in this profile just before Entomatical took it (null: unset). Kept from this build on. */
const CLAUDE_EARLIER_KEY = "earlierClaudeProcessWrapper";
const CODEX_EARLIER_KEY = "earlierCodexCliExecutable";
const GROK_EARLIER_KEY = "earlierGrokCliPath";
const settingsOff = () => !!state?.get<boolean>(SETTINGS_OFF_KEY);

/** Keeps a setting's user-level value from before the relay, never the relay itself. */
async function recordEarlier(config: vscode.WorkspaceConfiguration, key: string, recordKey: string, own: (f: string) => boolean) {
  const value = config.inspect<string | null>(key)?.globalValue;
  if (typeof value === "string" && own(value.trim())) return;
  await state?.update(recordKey, typeof value === "string" ? value : null);
}

/** The three settings whose user-level value names Entomatical's wrapper or relay. */
function ownSettings(): string[] {
  const global = (section: string, key: string) => {
    const v = vscode.workspace.getConfiguration(section)?.inspect?.<string | null>(key)?.globalValue;
    return typeof v === "string" ? v.trim() : "";
  };
  const own: string[] = [];
  const claude = global("claudeCode", "claudeProcessWrapper"), codex = global("chatgpt", "cliExecutable"), grok = global("grok", "cliPath");
  if (claude && isOwnWrapper(claude)) own.push("claudeCode.claudeProcessWrapper");
  if (codex && isRelay(codex)) own.push("chatgpt.cliExecutable");
  if (grok && isGrokRelay(grok)) own.push("grok.cliPath");
  return own;
}

/**
 * At activation: one warning when node is missing and a setting still names Entomatical's wrapper or relay. A node older than 18,
 * or one whose version could not be read, is also said in a window with a board, where cards need it. Writes nothing.
 */
function warnNoNode(board: boolean) {
  if (nodeOnPath()) return;
  const own = ownSettings(), old = nodeAsked?.why;
  if (!own.length) {
    if (old && board) void vscode.window.showWarningMessage(`Entomatical: ${old}, so the Claude Code, Codex and Grok settings were left alone: Entomatical's wrapper, relays and hooks need Node.js 18 or newer, and cards cannot report to the board without it. Install it and reload the window.`);
    return;
  }
  const button = "Put Settings Back";
  const text = old ? `Entomatical: ${old}, and ${own.join(", ")} in your user settings point at Entomatical's wrapper or relay, which with its hooks needs Node.js 18 or newer. Install it and reload, or put the settings back.`
    : `Entomatical: Node.js is not on PATH, so the Claude Code, Codex or Grok panel cannot start: ${own.join(", ")} in your user settings point at Entomatical's wrapper or relay, which needs node. Install Node.js and reload, or put the settings back.`;
  void Promise.resolve(vscode.window.showWarningMessage(text, button))
    .then((pick) => (pick === button ? vscode.commands.executeCommand("entomatical.restorePanelSettings") : undefined))
    .catch(() => undefined);
}

/** entomatical.usePanel: clears the off flag and turns the Claude wrapper and the relays on again. */
async function panelCommand() {
  if (!nodeOnPath()) throw new Error(noNode());
  await state.update(SETTINGS_OFF_KEY, undefined);
  await setPanel();
  // The relays as at activation: only a build that places its files turns them on (a development host has devWrapper), and
  // side by side, since each waits for the answer to its own message.
  if (devWrapper) return;
  await Promise.all([turnOnRelay(), ...(WIN ? [] : [turnOnGrokRelay()])]);
}

/** The first line of a relay's inner file, or "". */
function firstLine(file: string): string {
  try { return fs.readFileSync(file, "utf8").split(/\r?\n/)[0].trim(); } catch { return ""; }
}

/** Puts one relay setting back: its recorded earlier value, else removed. Returns the line for the closing message. */
async function restoreRelay(section: string, key: string, own: (f: string) => boolean, recordKey: string, innerFile: string): Promise<string> {
  const name = `${section}.${key}`, config = vscode.workspace.getConfiguration(section);
  const value = config.inspect<string | null>(key)?.globalValue;
  if (typeof value !== "string" || !value.trim()) return `${name}: not set, nothing to do.`;
  if (!own(value.trim())) return `${name}: names ${value}, not Entomatical's relay; left alone.`;
  const recorded = state.get<string | null>(recordKey);
  if (recorded !== undefined) {
    // A full path that is gone would leave the panel as broken as the relay without node: remove the setting and say so.
    const gone = !!recorded && path.isAbsolute(recorded) && !fs.existsSync(recorded);
    await config.update(key, recorded && !gone ? recorded : undefined, vscode.ConfigurationTarget.Global);
    return gone ? `${name}: removed (its earlier value ${recorded} is no longer there).`
      : recorded ? `${name}: set back to ${recorded}.` : `${name}: removed (it was not set before).`;
  }
  await config.update(key, undefined, vscode.ConfigurationTarget.Global);
  const ran = firstLine(innerFile);
  return `${name}: removed (its earlier value was not recorded).${ran ? ` The relay was running ${ran}; set it to that by hand if you need it.` : ""}`;
}

/** entomatical.restorePanelSettings: writes back what the three settings held before Entomatical, and keeps them that way. */
async function restorePanelSettings() {
  await state.update(SETTINGS_OFF_KEY, true); // first: the next activation must not take them again
  const lines: string[] = [];
  const claude = vscode.workspace.getConfiguration("claudeCode");
  const wrapper = claude.inspect<string>("claudeProcessWrapper")?.globalValue;
  if (typeof wrapper !== "string" || !wrapper.trim()) lines.push("claudeCode.claudeProcessWrapper: not set, nothing to do.");
  else if (!isOwnWrapper(wrapper.trim())) lines.push(`claudeCode.claudeProcessWrapper: names ${wrapper}, not Entomatical's wrapper; left alone.`);
  else {
    // What this profile had: recorded by setPanel from this build on. An older build left only INNER, the wrapper that has been
    // running inside Entomatical's for every profile.
    const recorded = state.get<string | null>(CLAUDE_EARLIER_KEY);
    let inner = recorded ?? "";
    if (recorded === undefined) try { inner = fs.readFileSync(INNER, "utf8").trim(); } catch { /* none recorded */ }
    if (inner && fs.existsSync(inner) && !isOwnWrapper(inner)) {
      await claude.update("claudeProcessWrapper", inner, vscode.ConfigurationTarget.Global);
      lines.push(`claudeCode.claudeProcessWrapper: set back to ${inner}.`);
    } else {
      await claude.update("claudeProcessWrapper", undefined, vscode.ConfigurationTarget.Global);
      lines.push(`claudeCode.claudeProcessWrapper: removed (${inner ? `its earlier wrapper ${inner} is no longer there` : "no earlier wrapper"}).`);
    }
  }
  lines.push(await restoreRelay("chatgpt", "cliExecutable", isRelay, CODEX_EARLIER_KEY, codexRelayMod().CODEX_INNER));
  lines.push(await restoreRelay("grok", "cliPath", isGrokRelay, GROK_EARLIER_KEY, providerPanelMod().GROK_INNER));
  invalidateProviderPanels();
  void vscode.window.showInformationMessage(`Entomatical: settings put back. Entomatical sets them again only after Entomatical: Open Tasks in Claude Code Panel.\n${lines.join("\n")}`);
  return lines;
}

/**
 * Closes the Claude Code editor tab of a session that has just been ended. Claude Code keeps one tab per session and, asked to open
 * that session again, only reveals the tab: after Switch account ended a panel session, its tab stayed with "Claude Code process exited
 * with code 1" and nothing resumed until a message was typed there (seen on Windows, 31 October 2026, extension 2.1.314). With the tab
 * closed, the resume opens a new tab, which resumes at once on the new account. Closing a tab ends its session, so only a tab that
 * can be this card's alone goes: the tab API has no link from the board's `claude-vscode.editor.open` to the tab it made, so the tab is
 * found by its title, which Claude Code shortens past 25 characters to 24 and "…", and a label that would also fit another card's title
 * is left alone. Nothing is closed unless exactly one tab matches. Returns how many matched.
 */
async function closeClaudeTab(board: Board, task: Task): Promise<number> {
  const fits = (label: string, title: string) => label === title || (label.endsWith("…") && label.length > 1 && title.startsWith(label.slice(0, -1)));
  const tabs = (vscode.window.tabGroups?.all ?? []).flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputWebview && t.input.viewType.includes("claudeVSCodePanel")
    // Only another card with a live session can own that tab: closing one whose session is gone ends nothing (titles often share 24 characters).
    && fits(t.label, task.title) && !board.tasks.some((o) => o.id !== task.id && !!o.sessionId && board.external.has(o.sessionId) && fits(t.label, o.title)));
  if (tabs.length === 1) await vscode.window.tabGroups?.close(tabs[0]);
  return tabs.length;
}

/**
 * Each session process's ancestors, by its pid and start time (the session file's procStart). the user, 3 December 2026: Focus took
 * seconds, because on Windows every click listed every process through PowerShell (0.5 to 2 s). A process's parents do not change
 * while it runs, so a chain is read once, and warmAncestry reads it as soon as the session appears.
 */
const MAX_ANCESTRY = 256;
const ancestry = new Map<string, number[]>();
const ancestryKey = (s: { pid: number; procStart?: string }) => (s.procStart ? `${s.pid}:${s.procStart}` : undefined);
function rememberAncestry(key: string, chain: number[]) {
  ancestry.delete(key);
  ancestry.set(key, chain);
  while (ancestry.size > MAX_ANCESTRY) {
    const oldest = ancestry.keys().next().value;
    if (oldest === undefined) break;
    ancestry.delete(oldest);
    ancestryTried.delete(oldest);
  }
}
function chainOf(pid: number, parentOf: (pid: number) => number): number[] {
  const chain = [pid];
  while (chain.length < 8) {
    const next = parentOf(chain[chain.length - 1]);
    if (!next || chain.includes(next)) break;
    chain.push(next);
  }
  return chain;
}
/** The session's pid and its ancestors, nearest first. */
async function ancestors(session: { pid: number; procStart?: string }): Promise<number[]> {
  const key = ancestryKey(session), known = key && ancestry.get(key);
  if (known) { rememberAncestry(key, known); return known; }
  const chain = chainOf(session.pid, WIN ? await windowsParents() : process.platform === "darwin" ? await darwinParents() : procParent);
  if (key && chain.length > 1) rememberAncestry(key, chain); // a chain of one is a failed read: asked again next time
  return chain;
}
/**
 * Prunes gone sessions on all platforms (preventing unbounded ancestry growth on macOS/Linux) and on Windows warms new live
 * sessions' parent chains in one PowerShell call away from any click.
 */
const ancestryTried = new Set<string>();
let ancestryWarming = false;
function warmAncestry(board: Board) {
  if (!board.external.size && !ancestry.size && !ancestryTried.size) return;
  const live = new Map<string, number>();
  for (const s of board.external.values()) {
    const key = ancestryKey(s);
    if (key) live.set(key, s.pid);
  }
  for (const key of [...ancestry.keys()]) if (!live.has(key)) ancestry.delete(key);
  for (const key of [...ancestryTried]) if (!live.has(key)) ancestryTried.delete(key);
  if (!WIN || ancestryWarming || !live.size) return;
  const todo: [string, number][] = [];
  for (const [key, pid] of live) if (!ancestry.has(key) && !ancestryTried.has(key)) todo.push([key, pid]);
  if (!todo.length) return;
  ancestryWarming = true;
  for (const [key] of todo) ancestryTried.add(key);
  void windowsParents().then((parentOf) => {
    for (const [key, pid] of todo) { const chain = chainOf(pid, parentOf); if (chain.length > 1) rememberAncestry(key, chain); }
  }).finally(() => { ancestryWarming = false; });
}

async function windowsParents(): Promise<(pid: number) => number> {
  try {
    const ps = Buffer.from('Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }', "utf16le").toString("base64");
    const { stdout: out } = await utilMod().promisify(cpMod().execFile)(programMod().programPath?.("powershell.exe") ?? "powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", ps], { encoding: "utf8", maxBuffer: 1 << 24, timeout: 15_000, windowsHide: true });
    const parent = new Map<number, number>();
    for (const l of out.trim().split(/\r?\n/)) {
      const [p, pp] = l.trim().split(/\s+/).map(Number);
      if (Number.isInteger(p) && Number.isInteger(pp)) parent.set(p, pp);
    }
    return (p) => parent.get(p) ?? 0;
  } catch (e) {
    console.warn("Entomatical: windowsParents failed:", e instanceof Error ? e.message : e);
    return () => 0;
  }
}

async function darwinParents(): Promise<(pid: number) => number> {
  try {
    const { stdout: out } = await utilMod().promisify(cpMod().execFile)("ps", ["-axo", "pid=,ppid="], { encoding: "utf8", maxBuffer: 1 << 24, timeout: 15_000 });
    const parent = new Map<number, number>();
    for (const l of out.trim().split(/\r?\n/)) {
      const [p, pp] = l.trim().split(/\s+/).map(Number);
      if (Number.isInteger(p) && Number.isInteger(pp)) parent.set(p, pp);
    }
    return (p) => parent.get(p) ?? 0;
  } catch (e) {
    console.warn("Entomatical: darwinParents failed:", e instanceof Error ? e.message : e);
    return () => 0;
  }
}

/** Parent pid from /proc/<pid>/stat: the second field after the command name, which is in parentheses and may hold spaces. 0 if unknown. */
function procParent(pid: number): number {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const end = stat.lastIndexOf(")");
    if (end < 0) return 0;
    return Number(stat.slice(end + 2).split(" ")[1]) || 0;
  } catch {
    return 0;
  }
}

/** Brings a found session forward: its VS Code terminal, or its Claude Code panel when that panel lives in this window. */
async function openFound(session: { pid: number; procStart?: string }, sessionId: string, timer?: ClickTimer) {
  const cached = !!ancestryKey(session) && ancestry.has(ancestryKey(session)!);
  const chain = await ancestors(session);
  timer?.mark(cached ? "found its window (remembered)" : "found its window (process list)");
  for (const t of vscode.window.terminals) {
    const p = await t.processId;
    if (p && chain.includes(p)) return t.show();
  }
  // A panel session is a child of this window's extension host. Opening one from another window would start a second copy.
  if (chain.includes(process.pid)) {
    await boardMod().claudeCommand("claude-vscode.editor.open", sessionId).catch((e) => vscode.window.showErrorMessage(`Entomatical: ${(e as Error).message}`));
    return timer?.mark("Claude Code opened its tab");
  }
  vscode.window.showInformationMessage("Entomatical: this session is running in another VS Code window or outside VS Code.");
}

/**
 * the user, 3 December 2026: Focus and Finish took 5 to 10 seconds. Each click on them writes one line to the Entomatical Output channel:
 * how long the click waited before the extension took it (the board sends the time of the click), each step, and the whole.
 */
type ClickTimer = { mark: (step: string) => void; done: (outcome?: string) => void };
function clickTimer(action: string, task: Task, sentAt: unknown): ClickTimer {
  const start = Date.now(), steps: string[] = [];
  if (typeof sentAt === "number" && sentAt <= start && start - sentAt < 600_000) steps.push(`waited ${start - sentAt} ms for the extension`);
  let last = start, ended = false;
  return {
    mark: (step) => { const now = Date.now(); steps.push(`${step} in ${now - last} ms`); last = now; },
    done: (outcome) => {
      if (ended) return;
      ended = true;
      errorChannel?.appendLine(`[${new Date().toISOString()}] TIMING ${action} "${task.title}" (${task.id}): ${[...steps, `${Date.now() - start} ms in all${outcome ? `, ${outcome}` : ""}`].join("; ")}`);
    },
  };
}

// The provider is explicit; failures never switch services or accounts silently.
let speechSecrets: vscode.SecretStorage;
type DictationOwner = vscode.Webview | vscode.Terminal;
type Dictation = { owner: DictationOwner; voice?: Voice; post?: (state: string | false) => void; stopping?: boolean; cancelled?: boolean };
let dictation: Dictation | undefined;
let dictationContextActive = false;
function setDictatingContext(active: boolean) {
  if (!dictationContextActive) return;
  void Promise.resolve(vscode.commands?.executeCommand?.("setContext", "entomatical.dictating", active)).catch(() => undefined);
}
let recorder = "arecord";
async function dictateDirect(board: Board, webview: vscode.Webview, m: Record<string, unknown>) {
  return dictateTo(webview, sentence => { void webview.postMessage({ dictated: sentence }); }, state => { void webview.postMessage({ dictating: state }); },
    soFar => { void webview.postMessage({ dictatedLive: soFar }); });
}

/** Set in globalState once F8's entry is in the user's commandsToSkipShell (or the user's list already decided it). */
const SKIP_SHELL_ADDED_KEY = "dictateTerminalSkipShellAdded";
// Audit of 4 December 2026, finding 11: the entry is added to the user's own list once only, never to a workspace's list in force, so
// a user who takes it out or writes -entomatical.dictateTerminal keeps that.
async function enableTerminalDictationShortcut(memo?: vscode.Memento) {
  const config = vscode.workspace.getConfiguration("terminal.integrated");
  if (config.get<boolean>("sendKeybindingsToShell", false)) throw new Error("Turn off terminal.integrated.sendKeybindingsToShell to use F8 dictation.");
  if (memo?.get<boolean>(SKIP_SHELL_ADDED_KEY)) return;
  const command = "entomatical.dictateTerminal", own = config.inspect<string[]>("commandsToSkipShell")?.globalValue ?? [];
  if (!own.includes(command) && !own.includes(`-${command}`))
    await config.update("commandsToSkipShell", [...own, command], vscode.ConfigurationTarget.Global);
  await memo?.update(SKIP_SHELL_ADDED_KEY, true);
}

async function dictateTerminal() {
  // F8 stops the original recording even if focus has moved to another terminal.
  if (dictation) return stopDictation(dictation);
  const terminal = vscode.window.activeTerminal;
  if (!terminal || terminal.exitStatus) throw new Error("Focus a running terminal before starting dictation.");
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 21);
  status.command = "entomatical.dictateTerminal";
  status.tooltip = "Uses Entomatical Speech Settings. F8 stops recording and inserts the transcript without sending it.";
  const closed = vscode.window.onDidCloseTerminal(t => { if (t === terminal) endDictation(terminal); });
  try {
    await dictateTo(terminal, sentence => {
      if (!vscode.window.terminals.includes(terminal) || terminal.exitStatus) return;
      // Keep provider output as a paste, never terminal control sequences or an Enter key.
      const text = sentence.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
      if (text.trim()) terminal.sendText(boardMod().paste(` ${text}`).slice(0, -1), false);
    }, state => {
      if (!state) { status.hide(); return; }
      status.text = state === "starting" ? "$(mic) Starting microphone…" : state === "recording" ? "$(mic-filled) Recording speech — F8 to stop" : "$(loading~spin) Finishing dictation…";
      status.show();
    });
  } finally { closed.dispose(); status.dispose(); }
}

function stopDictation(d: Dictation) {
  if (d.cancelled || d.stopping) return;
  if (!d.voice) { endDictation(); return; }
  d.stopping = true; d.post?.("stopping"); return d.voice.stop();
}

/** `partial` (the board's boxes only) gets Parakeet's live text; a terminal cannot replace what was pasted, so it gets the final text alone. */
async function dictateTo(owner: DictationOwner, text: (sentence: string) => void, post: (state: string | false) => void, partial?: (soFar: string) => void) {
  if (dictation) return stopDictation(dictation);
  // Closing this surface must cancel even the first settings lookup.
  const d: Dictation = dictation = { owner };
  const active = () => dictation === d && !d.cancelled;
  try {
    const ss = speechSettingsMod();
    if ("postMessage" in owner) {
      const problem = await ss.speechSetupProblem(speechSecrets);
      if (!active()) return;
      if (problem) {
        void vscode.window.showWarningMessage(`Entomatical: speech is not set up. ${problem}`);
        await vscode.commands.executeCommand("entomatical.speechSettings");
        return;
      }
    }
    d.post = post; // Only clear the indicator once this request has shown it.
    setDictatingContext(true);
    post("starting");
    const options = await ss.speechOptions(speechSecrets);
    if (!active()) return;
    const events = { text: (sentence: string) => { if (active()) text(sentence); },
      partial: partial && ((soFar: string) => { if (active()) partial(soFar); }),
      recording: () => { if (active()) post("recording"); },
      transcribing: () => { if (active()) { d.stopping = true; post("stopping"); } },
      error: (message: string) => { if (active()) void vscode.window.showErrorMessage(`Entomatical: ${message}`); } };
    const v = voiceMod();
    d.voice = options.provider === "local" ? v.dictateStream(options, events, recorder) : v.dictate(options, events, recorder);
    await d.voice.closed;
  } catch (error) {
    if (active()) throw error;
  } finally {
    if (dictation === d) { dictation = undefined; setDictatingContext(false); if (!d.cancelled) d.post?.(false); }
  }
}

function endDictation(disposedOwner?: DictationOwner) {
  const d = dictation;
  if (!d || (disposedOwner && d.owner !== disposedOwner)) return;
  if (d.cancelled) return d.voice?.closed.catch(() => undefined);
  d.cancelled = true;
  setDictatingContext(false);
  if (d.voice) d.voice.cancel(); // Keep the microphone reserved until voice.closed.
  else dictation = undefined; // Still loading settings. No recording to release.
  if (!disposedOwner) d.post?.(false);
  return d.voice?.closed.catch(() => undefined);
}

/** `card`: the card whose Run this plan now chose the file (its own plan file), when one did. */
type SelectedPlan = { label: string; file: FoundPlan; raw: unknown; hash: string; card?: string };
type PlanPreset = { id: string; name: string; settings: Record<string, unknown> };
function presetName(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 100 || /[\x00-\x1f\x7f]/.test(value)) throw new Error("A preset name must be one line of up to 100 characters.");
  return value.trim();
}
/** Personal presets are settings only; reject arbitrary fields, variables and credentials. */
function cleanPlanPreset(value: unknown): Record<string, unknown> {
  const object = (v: unknown): Record<string, unknown> => {
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Invalid personal preset.");
    return v as Record<string, unknown>;
  };
  const root = object(value), result: Record<string, unknown> = {};
  const fields = ["account", "model", "effort", "permission"];
  const pick = (v: unknown, allowed: string[]) => {
    const o = object(v), clean: Record<string, string> = {};
    for (const [k, x] of Object.entries(o)) {
      if (!allowed.includes(k) || typeof x !== "string" || !x.trim() || x.length > 200 || /[\x00-\x1f\x7f]/.test(x)) throw new Error("A preset has an unsupported setting.");
      clean[k] = x;
    }
    return clean;
  };
  for (const [k, v] of Object.entries(root)) {
    if (fields.includes(k)) Object.assign(result, pick({ [k]: v }, fields));
    else if (k === "reviewer") result[k] = pick(v, ["account", "model", "effort"]);
    else if (k === "scribe") result[k] = pick(v, ["model"]);
    else if (k === "judge") { const o = pick({ judge: v }, ["judge"]); result[k] = o.judge; }
    else if (k === "steps") {
      const steps = object(v), entries = Object.entries(steps);
      if (entries.length > 600 || entries.some(([id]) => !/^[a-z0-9][a-z0-9-]{0,29}$/.test(id))) throw new Error("Invalid preset step names.");
      result[k] = Object.fromEntries(entries.map(([id, settings]) => [id, pick(settings, fields)]));
    } else throw new Error("A preset may contain only execution settings.");
  }
  return result;
}
const planHash = (file: string) => cryptoMod().createHash("sha256").update(fs.readFileSync(file)).digest("hex");
/** Prepare the same validated run for both the visible preview and the final start. */
function previewSelectedPlan(board: Board, pick: SelectedPlan, draft: unknown) {
  try {
    board.mustOwn();
    if (planHash(pick.file.file) !== pick.hash) return { errors: ["The plan file changed. Choose it again before running."] };
    const incomplete = board.tasks.find((t) => t.planRun?.sourceHash === pick.hash && t.planRun.setupState === "creating" && !t.cancelled && t.status !== "done" && (!t.planRun.file || t.planRun.file === pick.file.rel));
    if (incomplete) return { errors: [`An earlier start left plan card ${incomplete.id} incomplete. Inspect it before starting this plan again.`] };
    const applied = planSetupMod().applyPlanSetup(pick.raw, draft);
    if ("errors" in applied) return applied;
    const checked = board.checkPlan(applied.raw, applied.vars);
    if ("errors" in checked) return checked;
    const caps = board.capsOf();
    if (!board.orchestratorEnabled()) return { errors: ["Enable card delegation in Entomatical settings to run a plan."] };
    const minimumOpen = Number(!!checked.plan.judge) + Number(!!checked.plan.scribe) + 1;
    if (caps.open < minimumOpen) return { errors: [`This plan needs at least ${minimumOpen} open slots for its standing roles and a worker.`] };
    const catalogue = checksMod().readCatalogue(board.repo);
    const approval = checked.plan.v === 2
      ? board.previewPlan(applied.raw, pick.file.file, applied.vars, (id) => profilesMod().pin(profileFiles(board), id))
      : undefined;
    const configHash = cryptoMod().createHash("sha256").update(JSON.stringify({ raw: applied.raw, vars: applied.vars })).digest("hex");
    const planKeys = new Set(checked.cards.map((c) => c.key));
    const dependencies = new Set(checked.cards.flatMap((c) => c.after.filter((id) => !planKeys.has(id))));
    const fingerprint = cryptoMod().createHash("sha256").update(JSON.stringify({ source: pick.hash, configHash, approvalHash: approval?.hash, catalogue, caps, maxRunning: maxRunning(),
      accounts: board.accountList().map((a) => ({ name: a.name, provider: a.provider })), models: codexMod().codexModels(), acp: acpCatalogsOf(board), claude: modelsMod().claudeChoices().map((c) => c.value),
      cards: board.tasks.filter((t) => dependencies.has(t.id)).map((t) => ({ id: t.id, status: t.status, cancelled: t.cancelled })) })).digest("hex");
    return { ...applied, ...checked, catalogue, approval, fingerprint, configHash };
  } catch (e) { return { errors: [e instanceof Error ? e.message : String(e)] }; }
}
async function selectPlan(board: Board | undefined, m: Record<string, unknown>): Promise<SelectedPlan | undefined> {
  if (!board) return;
  board.mustOwn();
  let pick: { label: string; file: FoundPlan } | undefined;
  if (m.id !== undefined) {
    const rel = board.get(typeof m.id === "string" ? m.id : "")?.planFile;
    if (!rel || !fs.existsSync(path.join(board.repo, rel))) throw new Error("This card has no plan file to run: it was not recorded, or it was archived or deleted.");
    const file = planMod().describePlanFile(board.repo, path.join(board.repo, rel), true);
    pick = { label: file.name ?? path.basename(file.file), file };
  } else pick = await pickPlanFile(board.repo);
  if (!pick) return;
  try {
    const hash = planHash(pick.file.file), raw = planMod().loadPlanFile(pick.file.file);
    if (hash !== planHash(pick.file.file)) throw new Error("changed while being read; choose it again");
    return { ...pick, raw, hash, ...(typeof m.id === "string" ? { card: m.id } : {}) };
  } catch (e) { throw new Error(`${pick.file.rel} is ${e instanceof Error ? e.message : String(e)}`); }
}

/**
 * Run a plan…'s picker (F72; the user, 8 November 2026: "my json that I want to select is not there and I can't input a path to a json
 * either"). Lists every plan file in workflows/ and .entomatical/workflows/, and also takes a typed path to a .json file anywhere
 * (absolute, or relative to the repo) or "Choose a plan file…", a file dialog.
 */
async function pickPlanFile(repo: string): Promise<{ label: string; file: FoundPlan } | undefined> {
  const pm = planMod();
  type Item = vscode.QuickPickItem & { file?: FoundPlan; browse?: true };
  const row = (f: FoundPlan): Item => ({ label: f.name ?? path.basename(f.file), description: f.error ? `cannot be used: ${f.error}` : f.about,
    detail: `${f.rel}${f.shared ? "" : " (private to this machine)"}`, file: f });
  const listed = pm.findPlanFiles(repo).map(row);
  const browse: Item = { label: "$(folder-opened) Choose a plan file…", description: "a .json file anywhere on this computer", alwaysShow: true, browse: true };
  const typedPath = (value: string): string | undefined => {
    let v = value.trim().replace(/^["']|["']$/g, "");
    if (!/\.json$/i.test(v)) return undefined;
    if (v === "~" || v.startsWith("~/") || v.startsWith("~\\")) v = path.join(os.homedir(), v.slice(1));
    const file = path.resolve(repo, v);
    try { return fs.statSync(file).isFile() ? file : undefined; } catch { return undefined; }
  };
  const qp = vscode.window.createQuickPick<Item>();
  qp.title = "Run a plan";
  qp.placeholder = listed.length ? "Pick a plan, or type the path of a .json plan file. Nothing starts until you press Run in the preview."
    : "No plan files in workflows/ yet. Type the path of a .json plan file, or choose one.";
  qp.matchOnDescription = true; qp.matchOnDetail = true;
  const fill = () => {
    const file = typedPath(qp.value);
    const typed: Item[] = file && !listed.some((i) => i.file && path.resolve(i.file.file) === file) ? [{ ...row(pm.describePlanFile(repo, file)), alwaysShow: true }] : [];
    qp.items = [...typed, ...listed, { label: "", kind: vscode.QuickPickItemKind.Separator }, browse];
  };
  fill();
  const chosen = await new Promise<Item | undefined>((resolve) => {
    qp.onDidChangeValue(fill);
    qp.onDidAccept(() => { const it = qp.selectedItems[0]; if (it) { resolve(it); qp.hide(); } });
    qp.onDidHide(() => resolve(undefined));
    qp.show();
  });
  qp.dispose();
  if (!chosen) return undefined;
  if (chosen.file) return { label: chosen.label, file: chosen.file };
  const workflows = path.join(repo, "workflows");
  const uris = await vscode.window.showOpenDialog({ title: "Run a plan: choose a plan file", canSelectMany: false, openLabel: "Use this plan",
    filters: { "Plan files": ["json"] }, defaultUri: vscode.Uri.file(fs.existsSync(workflows) ? workflows : repo) });
  if (!uris?.[0]) return undefined;
  const f = pm.describePlanFile(repo, uris[0].fsPath);
  return { label: f.name ?? path.basename(f.file), file: f };
}

/** Load handoff's picker (F101): the *.md files in <main checkout>/docs/handoffs/, newest first; an empty or missing folder offers a file dialog. */
async function pickHandoff(repo: string): Promise<string | undefined> {
  const hm = handoffsMod();
  const dir = hm.handoffDir(repo);
  const listed = hm.listHandoffs(dir);
  const browse = async () => {
    const uris = await vscode.window.showOpenDialog({ title: "Load handoff: choose a handoff doc", canSelectMany: false, openLabel: "Load this handoff",
      filters: { "Markdown": ["md"] }, defaultUri: vscode.Uri.file(fs.existsSync(dir) ? dir : repo) });
    return uris?.[0]?.fsPath;
  };
  if (!listed.length) {
    const choose = "Choose a file…";
    const answer = await vscode.window.showInformationMessage(`No handoff docs in ${dir}.`, choose);
    return answer === choose ? browse() : undefined;
  }
  type Item = vscode.QuickPickItem & { file?: string };
  const items: Item[] = [...listed.map((h) => ({ label: h.name, description: new Date(h.mtimeMs).toLocaleString(), detail: h.file, file: h.file })),
    { label: "", kind: vscode.QuickPickItemKind.Separator }, { label: "$(folder-opened) Choose a file…", alwaysShow: true }];
  const chosen = await vscode.window.showQuickPick(items, { title: "Load handoff", placeHolder: "Pick a handoff doc; its text goes into the prompt box. Nothing starts." });
  if (!chosen) return undefined;
  return chosen.file ?? browse();
}

/**
 * F180: which of the leads the words found stay in a prompt button's prompt. One tool-free call (src/prompt-buttons.ts leadCheck has
 * the model and why) on the composer's Claude account, or the IDE's when another provider is selected, with the other Claude accounts
 * behind it at a usage limit. The answer goes to the board, which adds the kept parts if its box still holds that prompt. No answer
 * in 20 s, or a failed call: the word matches go instead, and the board says they are unchecked. A newer press ends an older check.
 */
let promptLeadCheck: AbortController | undefined;
async function checkPromptLeads(board: Board, webview: vscode.Webview, token: string, check: import("./prompt-buttons").LeadCheck, unchecked: import("./prompt-buttons").PromptPart[], account: unknown) {
  promptLeadCheck?.abort();
  const controller = promptLeadCheck = new AbortController(), started = Date.now(), by = promptButtonsMod().leadCheckModel();
  allHelpers.add(controller);
  const timer = setTimeout(() => controller.abort(), 20_000);
  timer.unref?.();
  const answer = (parts: import("./prompt-buttons").PromptPart[], failed?: string) => void webview.postMessage({ promptChecked: { token, parts, by: by.name, ms: Date.now() - started, ...(failed ? { failed } : {}) } });
  try {
    const chosen = boardMod().accounts().find((a) => a.name === account);
    const configDir = chosen && !chosen.provider ? board.configDirOf({ account } as import("./board").Task) : accountsMod().activeConfigDir();
    const result = await workerMod().textCall(helperRunDir(board.dir), by.model, configDir, check.packet, check.schema, controller.signal, by.effort, undefined, sessionsMod().otherAccountDirs(configDir));
    answer(check.settle(result.value));
  } catch (e) {
    if (promptLeadCheck === controller) answer(unchecked, controller.signal.aborted ? "no answer in 20 s" : e instanceof Error ? e.message : String(e));
  } finally {
    clearTimeout(timer); allHelpers.delete(controller);
    if (promptLeadCheck === controller) promptLeadCheck = undefined;
  }
}

/**
 * F180: a prompt button pressed with an empty prompt box. The workspace supplies the subject: a recent error (Fix), an open backlog
 * row (Build), a card in Review or a recent Done card (Review), an error or a Done card (Investigate). Words typed here that pick
 * nothing are the subject themselves, so the list never stands in the way of saying it in one's own words.
 */
function pickPromptSubject(kind: import("./prompt-buttons").PromptKind, choices: import("./prompt-buttons").SubjectChoice[]): Promise<import("./prompt-buttons").Subject | undefined> {
  type Item = vscode.QuickPickItem & { subject?: import("./prompt-buttons").Subject };
  const NAMES = { fix: "Fix: what is broken?", build: "Build: what should be built?", review: "Review: which work?", investigate: "Investigate: what do you want to know?" };
  const items: Item[] = [];
  let group = "";
  for (const c of choices) {
    if (c.group !== group) items.push({ label: (group = c.group), kind: vscode.QuickPickItemKind.Separator });
    items.push({ label: c.label, description: c.description, detail: c.detail, subject: c.subject });
  }
  return new Promise((resolve) => {
    const qp = vscode.window.createQuickPick<Item>();
    qp.title = NAMES[kind];
    qp.placeholder = choices.length ? "Pick one, or type it in your own words and press Enter. The prompt goes into the box; nothing starts." : "Nothing to pick from in this workspace yet. Type it in your own words and press Enter.";
    qp.items = items; qp.matchOnDescription = true; qp.matchOnDetail = true;
    let done = false;
    const end = (subject?: import("./prompt-buttons").Subject) => { if (done) return; done = true; resolve(subject); qp.dispose(); };
    qp.onDidAccept(() => end(qp.selectedItems[0]?.subject ?? (qp.value.trim() ? { text: qp.value.trim() } : undefined)));
    qp.onDidHide(() => end());
    qp.show();
  });
}

/** Reads `entomatical.finish.vaults` from user (global) settings only, ignoring workspace and folder overrides. */
export function readUserVaultsSetting(): unknown {
  return vscode.workspace.getConfiguration("entomatical").inspect("finish.vaults")?.globalValue;
}

/** Resolves a path with symlink following, falling back to resolving existing ancestors when the leaf is absent. */
function resolveRealPath(target: string, depth = 0): string {
  if (depth > 40) throw new Error("Review document path contains too many symbolic links.");
  const abs = path.resolve(target);
  try { return fs.realpathSync(abs); }
  catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e;
    try {
      const link = fs.readlinkSync(abs);
      return resolveRealPath(path.resolve(path.dirname(abs), link), depth + 1);
    } catch { /* not a broken symlink; resolve the parent directory */ }
    const parent = path.dirname(abs);
    if (parent === abs) return abs;
    return path.join(resolveRealPath(parent, depth + 1), path.basename(abs));
  }
}

/** Refuses any review document path that resolves outside `boardDir` (including traversal and symlink escapes). */
export function resolveReviewDocumentPath(boardDir: string | undefined, file: string): string {
  if (!boardDir) throw new Error("Review document cannot be opened: board directory is unavailable.");
  const rootReal = resolveRealPath(boardDir);
  const targetReal = resolveRealPath(path.resolve(boardDir, file));
  const rel = path.relative(WIN ? rootReal.toLowerCase() : rootReal, WIN ? targetReal.toLowerCase() : targetReal);
  if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
    throw new Error("Refused to open a review document outside the board directory.");
  }
  return targetReal;
}
