import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import type { Board, Task } from "./board";
import type { findCodexWsl } from "./codex";
import type { ModelProvider } from "./models";
import type { ActionKey, ActionPick, ActionPicks } from "./action-picks";
import type { WhenFull } from "./error-log";
import type { PanelHost, ProviderPanel } from "./providerPanel";

import type { AsanaSelection } from "./asana-board";
import type { Authorization, EffectConfirmation, FixFinish, Readiness, VaultQuestion } from "./finish";
import type { HeadlessActivity } from "./headless-activity";
import type { HelperTabs } from "./helper-tab";
import type { FoundPlan } from "./plan";
import type { PlanAnswered, PlanHelp } from "./plan-helper";
import type { Provider } from "./profiles";
import type { Voice } from "./voice";
import type { TextVia } from "./worker";
import * as util from "./util";

/** Memoized lazy loader for cold/on-demand modules; guards against unit tests that stub `./*` as `{}`. */
const lazy = <T>(load: () => T): (() => T) => util.lazy ? util.lazy(load) : (() => { let mod: T | undefined; return () => (mod ??= load()); })();
const errMsg = (e: unknown): string => util.errMsg ? util.errMsg(e) : (e instanceof Error ? e.message : String(e));
const tryOr = <T>(fn: () => T, fallback: T): T => util.tryOr ? util.tryOr(fn, fallback) : (() => { try { return fn(); } catch { return fallback; } })();
const readJson = <T>(file: string, fallback: T): T => util.readJson ? util.readJson(file, fallback) : tryOr(() => JSON.parse(fs.readFileSync(file, "utf8")) as T, fallback);
const cfg = (section = "entomatical", scope?: vscode.ConfigurationScope) => vscode.workspace?.getConfiguration(section, scope);
const wsScope = () => vscode.workspace?.workspaceFolders?.[0]?.uri;
const regCmd = (id: string, fn: (...args: any[]) => unknown): vscode.Disposable => vscode.commands.registerCommand(id, fn);
const deferStartup = (mode: vscode.ExtensionMode | undefined) => mode === vscode.ExtensionMode.Production || mode === vscode.ExtensionMode.Development;

const sessionTabsMod = lazy(() => require("./session-tabs") as typeof import("./session-tabs"));
const selftestMod = lazy(() => require("./selftest") as typeof import("./selftest"));
const voiceMod = lazy(() => require("./voice") as typeof import("./voice"));
const speechSettingsMod = lazy(() => require("./speech-settings") as typeof import("./speech-settings"));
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
const cardLayoutMod = lazy(() => require("./card-layout") as typeof import("./card-layout"));
const boardThemeMod = lazy(() => require("./board-theme") as typeof import("./board-theme"));
const helperReceiptMod = lazy(() => require("./helper-receipt") as typeof import("./helper-receipt"));
const asanaBoardMod = lazy(() => require("./asana-board") as typeof import("./asana-board"));
const obsidianBoardMod = lazy(() => require("./obsidian-board") as typeof import("./obsidian-board"));
const githubBoardMod = lazy(() => require("./github-board") as typeof import("./github-board"));
const prProviderMod = lazy(() => require("./pr-provider") as typeof import("./pr-provider"));
const prBoardMod = lazy(() => require("./pr-board") as typeof import("./pr-board"));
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
const longHorizonMod = lazy(() => require("./long-horizon") as typeof import("./long-horizon"));
const longHorizonEnabled = () => cfg().get<boolean>("experimental.longHorizon", false) === true;
function recordLongHorizonOutcome(board: Board, task: Task, resolution: import("./long-horizon").LongHorizonResolution) {
  if (!task.longHorizon || !longHorizonEnabled()) return;
  void longHorizonMod().writeLongHorizonOutcome(task, board.repo, resolution).catch(() => undefined);
}

const boardMod = lazy(() => require("./board") as typeof import("./board"));
const cardTerminalMod = lazy(() => require("./cardTerminal") as typeof import("./cardTerminal"));
const gitMod = lazy(() => require("./git") as typeof import("./git"));
const accountsMod = lazy(() => require("./accounts") as typeof import("./accounts"));
const codexMod = lazy(() => require("./codex") as typeof import("./codex"));
const codexRelayMod = lazy(() => require("./codexRelay") as typeof import("./codexRelay"));
const sessionsMod = lazy(() => require("./sessions") as typeof import("./sessions"));
const workspaceMod = lazy(() => require("./workspace") as typeof import("./workspace"));
const queueMod = lazy(() => require("./queue") as typeof import("./queue"));
import { focusGuard } from "./focus-guard";
const focusProtected = () => focusGuard?.isProtected?.() === true;
const deferWhenFocused = (key: string, fn: () => unknown) =>
  focusGuard?.runOrDefer ? focusGuard.runOrDefer(key, fn) : (void Promise.resolve().then(fn), true);
const waitFocusClear = () => focusGuard?.waitUntilUnprotected?.() ?? Promise.resolve();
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
let cachedBoardAssets: { root: string; css: string; scripts: string[] } | undefined;
let boardAssetsCacheable = true;
function readBoardAssets(mediaRoot: string | undefined, styles: readonly string[], scripts: readonly string[]): { css: string; scripts: string[] } | undefined {
  if (!mediaRoot) return undefined;
  if (boardAssetsCacheable && cachedBoardAssets?.root === mediaRoot) return cachedBoardAssets;
  try {
    const css = styles.map((f) => fs.readFileSync(path.join(mediaRoot, ...f.split("/")), "utf8").replace(/<\/style/gi, "<\\/style")).join("\n");
    const js = scripts.map((f) => fs.readFileSync(path.join(mediaRoot, ...f.split("/")), "utf8").replace(/<\/script/gi, "<\\/script"));
    const bundle = { root: mediaRoot, css, scripts: js };
    if (boardAssetsCacheable) cachedBoardAssets = bundle;
    return bundle;
  } catch { return undefined; }
}

async function showTakeoverRequest(board: Board, task: Task, by: Task) {
  if (!task.takeoverAsk || task.takeoverAsk.by !== by.id) return;
  const id = task.id, shown = { ...task.takeoverAsk };
  const pick = await vscode.window.showWarningMessage(`Entomatical: "${by.title}" (${shown.by}) asks to take over "${task.title}" (${id}): ${shown.reason}`, "Approve", "Deny", "Open");
  try {
    if (pick === "Approve") void vscode.window.showInformationMessage(`Entomatical: ${board.approveTakeover(id, shown)}`);
    else if (pick === "Deny") board.denyTakeover(id, shown);
    else if (pick === "Open") await handle(board, { type: "open", id });
  } catch (e) { void vscode.window.showErrorMessage(`Entomatical: ${errMsg(e)}`); }
}

/** Why the last codexPanelStarter call returned nothing; Board.codexPanelMissReason reads it for the error log (F144). */
let codexPanelMiss: string | undefined;
/** localBridge: true when Entomatical's own bridge owns the start command, which then only works through the relay (F37). */
export function codexPanelStarter(hook: string, localBridge: () => boolean = () => false, tabColumn: (automatic: boolean) => number | undefined = () => undefined): Board["startCodexPanel"] {
  return async (task, prompt, launchToken, env, policy, messaging, preserveFocus = false) => {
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
    const gitSha = await gitMod().readHeadSha(task.worktree!);
    const reveal = task.launchIn === "panel" && !preserveFocus;
    const viewColumn = tabColumn(!reveal); // F196
    // Keep attachments and linked context in the first turn. Never truncate a long objective mid-instruction.
    const objective = task.goalMode && task.provider === "codex"
      ? [task.prompt.trim(), task.completion?.doneWhen?.trim()].filter(Boolean).join("\n\n") : "";
    return vscode.commands.executeCommand(start, {
      ...(objective ? { objective: objective.length <= 4000 ? objective : "Complete the entire task in the first user message, respecting all its constraints and completion criteria." } : {}),
      taskId: task.id, launchToken, cwd: codexMod().toCodexPath(task.worktree!), prompt, gitSha, model: task.model, effort: task.effort,
      title: task.title, named: task.named, reveal, ...(viewColumn !== undefined ? { viewColumn } : {}), ...policy,
      env: { ...env, ENTOMATICAL_EVENTS: codexMod().toCodexPath(env.ENTOMATICAL_EVENTS), ENTOMATICAL_REPO: codexMod().toCodexPath(env.ENTOMATICAL_REPO) },
      hooks: codexMod().hookConfig(hook), ...(messaging ? { messaging } : {}),
    });
  };
}

const report = (p: Promise<unknown>) => p.catch((e) => vscode.window.showErrorMessage(`Entomatical: ${errMsg(e)}`));

const CLAUDE_EXTENSION = "anthropic.claude-code";
let activeBoardView: BoardView | undefined;
const matchingWebviewTabs = (viewType: string) => (vscode.window.tabGroups?.all ?? []).flatMap((group) =>
  group.tabs.filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith(viewType)).map((tab) => ({ group, tab })));
const providerTabColumn = (provider: import("./session-tabs").TabProvider, automatic = false): number | undefined =>
  sessionTabsMod().tabColumn(vscode.window.tabGroups?.all, readSetting(`openTabs.${provider}`), automatic || focusProtected());

const antigravityTabs = new Map<string, vscode.WebviewPanel>();
const antigravityTabTitle = (title?: string) => (title ? `Antigravity · ${title}` : "Antigravity");
const antigravityTabIcon = () => tryOr(() => {
  const ext = vscode.extensions.getExtension(providerPanelMod().ANTIGRAVITY_EXTENSION);
  return ext ? vscode.Uri.joinPath(ext.extensionUri, "img", "logo.svg") : undefined;
}, undefined);
function attachAntigravityTab(conversation: string, panel: vscode.WebviewPanel) {
  antigravityTabs.set(conversation, panel);
  panel.onDidDispose(() => { if (antigravityTabs.get(conversation) === panel) antigravityTabs.delete(conversation); });
}
function openAntigravityTab(conversation: string, url: string, origin: string, opts?: { title?: string; cwd?: string; focus?: boolean; column?: number }): boolean {
  const existing = antigravityTabs.get(conversation);
  if (existing) {
    if (opts?.title && existing.title === "Antigravity") existing.title = antigravityTabTitle(opts.title);
    existing.reveal(undefined, opts?.focus === false);
    return true;
  }
  if (!url || !origin) return false;
  const viewColumn = opts?.column ?? providerTabColumn("antigravity") ?? vscode.ViewColumn.Active;
  const panel = vscode.window.createWebviewPanel(
    providerPanelMod().ANTIGRAVITY_DEDICATED_TAB,
    antigravityTabTitle(opts?.title),
    { viewColumn, preserveFocus: opts?.focus === false },
    { enableScripts: true, retainContextWhenHidden: true },
  );
  const icon = antigravityTabIcon();
  if (icon) panel.iconPath = icon;
  panel.webview.html = providerPanelMod().antigravityTabHtml(url, origin, {
    conversation,
    ...(opts?.title ? { title: opts.title } : {}),
    ...(opts?.cwd ? { cwd: opts.cwd } : {}),
  });
  attachAntigravityTab(conversation, panel);
  return true;
}
function closeAntigravityTab(conversation: string): boolean {
  const panel = antigravityTabs.get(conversation);
  if (!panel) return false;
  antigravityTabs.delete(conversation);
  panel.dispose();
  return true;
}
const antigravityTabSerializer: vscode.WebviewPanelSerializer = {
  async deserializeWebviewPanel(panel: vscode.WebviewPanel, state: unknown) {
    const saved = state && typeof state === "object" ? state as { conversation?: unknown; title?: unknown; cwd?: unknown } : undefined;
    const conversation = typeof saved?.conversation === "string" && saved.conversation ? saved.conversation : undefined;
    if (!conversation) { panel.dispose(); return; }
    const existing = antigravityTabs.get(conversation);
    if (existing && existing !== panel) { panel.dispose(); existing.reveal(); return; }
    const title = typeof saved?.title === "string" && saved.title ? saved.title : undefined;
    const cwd = typeof saved?.cwd === "string" && saved.cwd ? saved.cwd : undefined;
    panel.webview.options = { enableScripts: true };
    panel.title = antigravityTabTitle(title);
    const icon = antigravityTabIcon();
    if (icon) panel.iconPath = icon;
    attachAntigravityTab(conversation, panel);
    const minted = await providerPanels().antigravity?.tabUrl?.(conversation, cwd).catch(() => undefined);
    if (antigravityTabs.get(conversation) !== panel) return;
    if (!minted) { panel.dispose(); return; }
    panel.webview.html = providerPanelMod().antigravityTabHtml(minted.url, minted.origin, {
      conversation,
      ...(title ? { title } : {}),
      ...(cwd ? { cwd } : {}),
    });
  },
};

const panelHost: PanelHost = {
  installed: (id) => tryOr(() => !!vscode.extensions.getExtension(id), false),
  activate: async (id) => { const e = vscode.extensions.getExtension(id); return e ? (e.isActive ? e.exports : await e.activate()) : undefined; },
  exportsIfActive: (id) => tryOr(() => { const e = vscode.extensions.getExtension(id); return e?.isActive ? e.exports : undefined; }, undefined),
  command: (id, ...args) => Promise.resolve(vscode.commands.executeCommand(id, ...args)),
  fileUri: (file) => vscode.Uri.file(file).toString(),
  windowFolder: () => { const f = vscode.workspace.workspaceFolders?.[0]; return f?.uri.scheme === "file" ? f.uri.fsPath : undefined; },
  webviewTab: (viewType) => matchingWebviewTabs(viewType).length > 0,
  webviewTabActive: (viewType) => matchingWebviewTabs(viewType).some(({ group, tab }) => group.isActive && tab.isActive),
  closeWebviewTab: async (viewType) => {
    const tabs = matchingWebviewTabs(viewType).map(({ tab }) => tab);
    if (tabs.length) await vscode.window.tabGroups?.close(tabs, true);
  },
  tabColumn: () => providerTabColumn("antigravity"),
  moveTab: async (viewType, column) => {
    const at = matchingWebviewTabs(viewType)[0];
    if (!at || at.group.viewColumn === column || !at.group.isActive || !at.tab.isActive) return;
    await vscode.commands.executeCommand("moveActiveEditor", { by: "group", ...(column > 0 ? { to: "position", value: column } : { to: "right" }) });
  },
  boardSidebarVisible: () => activeBoardView?.sidebarVisible() ?? false,
  antigravityNewTab: () => readSetting("openTabs.antigravityNewTab") !== false,
  theme: () => (vscode.window.activeColorTheme?.kind === vscode.ColorThemeKind.Light || vscode.window.activeColorTheme?.kind === vscode.ColorThemeKind.HighContrastLight ? "light" : "dark"),
  uiPlatform: () => (vscode.env.uiKind === vscode.UIKind.Web ? "web" : "electron"),
  hasConversationTab: (conversation) => antigravityTabs.has(conversation),
  openConversationTab: async (conversation, url, origin, opts) => openAntigravityTab(conversation, url, origin, opts),
  closeConversationTab: async (conversation) => closeAntigravityTab(conversation),
  post: (url, headers, body) => new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error, res?: { status: number; text: string }) => { if (!settled) { settled = true; err ? reject(err) : resolve(res!); } };
    const req = httpMod().request(url, { method: "POST", agent: false, timeout: 5000, headers: { ...headers, "Content-Length": Buffer.byteLength(body) } }, (res) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on("data", (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
        if ((bytes += buf.length) > (16 << 20)) { res.destroy(); req.destroy(); finish(new Error("Antigravity's server response exceeded 16 MiB.")); return; }
        chunks.push(buf);
      });
      res.on("end", () => finish(undefined, { status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      res.on("aborted", () => finish(new Error("Antigravity's server closed the response stream.")));
      res.on("error", (err) => finish(err instanceof Error ? err : new Error(String(err))));
    });
    req.on("timeout", () => req.destroy(new Error("Antigravity's server did not answer in 5 s.")));
    req.on("error", (err) => finish(err instanceof Error ? err : new Error(String(err))));
    req.end(body);
  }),
};

type Panels = { key: string; antigravity?: ProviderPanel; grok?: ProviderPanel };
let panels: Panels | undefined, panelsDirty = true;
function invalidateProviderPanels() { panelsDirty = true; }
const installedGrok = () => vscode.extensions.all?.find((e) => e.id.toLowerCase() === providerPanelMod().GROK_EXTENSION)?.id;
function providerPanels(): Panels {
  if (!panelsDirty && panels) return panels;
  return tryOr(() => {
    const antigravity = !!vscode.extensions.getExtension(providerPanelMod().ANTIGRAVITY_EXTENSION);
    const grok = !WIN && grokRelayIsOn() ? installedGrok() : undefined;
    const key = `${grok ?? ""}|${antigravity}|${vscode.extensions.all?.length ?? 0}`;
    panelsDirty = false;
    return panels?.key === key ? panels : (panels = { key, antigravity: antigravity ? providerPanelMod().antigravityPanel(panelHost) : undefined, grok: grok ? providerPanelMod().grokPanel(panelHost, grok) : undefined });
  }, (panelsDirty = false, { key: "" }));
}
const providerPanelStarts = (provider: "grok" | "antigravity"): boolean => !!providerPanels()[provider];

let readOnlyDocsRegistered = false, readOnlyDocsContext: vscode.ExtensionContext | undefined;
function ensureReadOnlyDocs() {
  if (readOnlyDocsRegistered) return;
  readOnlyDocsRegistered = true;
  const sub = readonlyDocsMod().registerReadOnlyDocs?.();
  if (sub && readOnlyDocsContext) readOnlyDocsContext.subscriptions.push(sub);
}

const SPEECH_LAZY_COMMANDS = [
  "entomatical.parakeetTools", "entomatical.parakeetSettings", "entomatical.parakeetDetails", "entomatical.parakeetHelp", "entomatical.parakeetFiles",
  "entomatical.setupLocalSpeech", "entomatical.configureLocalSpeech", "entomatical.chooseWhisperModel", "entomatical.speechSettings", "entomatical.openSettings",
  "entomatical.setSpeechApiKey", "entomatical.clearSpeechApiKey",
] as const;
const SETTINGS_CMD_QUERY: Record<string, string> = { "entomatical.openSettings": "", "entomatical.speechSettings": " speech", "entomatical.parakeetSettings": " parakeet" };

function registerLazySpeechCommands(context: vscode.ExtensionContext) {
  if (!vscode.commands?.registerCommand) { speechSettingsMod().registerSpeechSettings?.(context); return; }
  let loaded = false;
  const proxies: vscode.Disposable[] = [];
  const loadReal = () => { if (!loaded) { loaded = true; proxies.splice(0).forEach((p) => p.dispose()); speechSettingsMod().registerSpeechSettings?.(context); } };
  for (const id of SPEECH_LAZY_COMMANDS) {
    const sub = regCmd(id, async (...args: unknown[]) => {
      if (id in SETTINGS_CMD_QUERY) return vscode.commands.executeCommand("workbench.action.openSettings", `@ext:${context.extension?.id ?? "entomatical"}${SETTINGS_CMD_QUERY[id]}`);
      loadReal();
      return vscode.commands.executeCommand(id, ...args);
    });
    proxies.push(sub); context.subscriptions.push(sub);
  }
}

let asanaRegistered = false, obsidianRegistered = false;
let activateAsanaStore: () => void = () => undefined, activateObsidianStore: () => void = () => undefined;
let githubBoard: import("./github-board").GithubBoard | undefined, githubRefreshAt = 0;
let prBoard: import("./pr-board").PrBoard | undefined, prLinkedRefreshAt = 0;
const GITHUB_REFRESH_MS = 5 * 60_000, PR_LINKED_REFRESH_MS = 2 * 60_000;
const prHostSetting = (repo?: string): import("./pr-provider").PrHostSetting => {
  const raw = cfg("entomatical", repo ? vscode.Uri.file(repo) : wsScope()).get<string>("pr.host", "auto");
  return raw === "github" || raw === "gitlab" || raw === "azure" || raw === "bitbucket" ? raw : "auto";
};
function ensurePrBoard(onChange?: () => void, repo?: string) {
  if (!prBoard) { const mod = prBoardMod(); if (typeof mod?.PrBoard === "function") prBoard = new mod.PrBoard({ onChange, hostOverride: () => prHostSetting(repo) }); }
  return prBoard;
}
async function refreshPrBoard(repo: string | undefined, opts?: { state?: "open" | "closed" | "merged" | "all"; search?: string }) {
  if (repo) await ensurePrBoard(undefined, repo)?.refresh(repo, opts);
}
async function refreshLinkedPrs(board: Board | undefined, force = false) {
  if (!board?.repo) return;
  const pb = ensurePrBoard(undefined, board.repo), linked = pb ? board.tasks.filter((t) => !!t.pullRequest || !!t.pullRequestNumber) : [];
  if (!pb || !linked.length) return;
  prLinkedRefreshAt = Date.now();
  await pb.refreshLinkedCards(board.repo, linked, force);
}
const NO_REPO_WARN = "Entomatical: open a folder with a git repository first.";
function registerPrBoard(context: vscode.ExtensionContext, board: Board | undefined, boardView: BoardView, onChange: () => void, isVisible: () => boolean) {
  prLinkedRefreshAt = 0;
  let timer: ReturnType<typeof setInterval> | undefined, detectTimer: ReturnType<typeof setTimeout> | undefined;
  if (board) {
    ensurePrBoard(onChange, board.repo);
    timer = setInterval(() => { if (isVisible() && Date.now() - prLinkedRefreshAt >= PR_LINKED_REFRESH_MS) void refreshLinkedPrs(board, false); }, PR_LINKED_REFRESH_MS);
    timer.unref?.();
    const runDetect = () => {
      if (!prBoard) return;
      void prBoard.detectOnly(board.repo).then(() => { if (isVisible()) void refreshLinkedPrs(board, false); }).catch(() => undefined);
    };
    if (deferStartup(context.extensionMode)) {
      detectTimer = setTimeout(() => { detectTimer = undefined; runDetect(); }, 800);
      detectTimer.unref?.();
    } else runDetect();
  }
  context.subscriptions.push(
    { dispose: () => { if (timer !== undefined) clearInterval(timer); if (detectTimer !== undefined) clearTimeout(detectTimer); prBoard?.reset(); prBoard = undefined; prLinkedRefreshAt = 0; } },
    ...(vscode.workspace.onDidChangeConfiguration ? [vscode.workspace.onDidChangeConfiguration((e) => {
      if (board && e.affectsConfiguration("entomatical.pr.host")) { prBoard?.reset(); void prBoard?.detectOnly(board.repo); }
    })] : []),
    regCmd("entomatical.openPrs", () => { boardView.boardAction("pullRequests"); if (board) void refreshPrBoard(board.repo); }),
    regCmd("entomatical.openPrsInTab", () => { boardView.boardAction("pullRequests", true); if (board) void refreshPrBoard(board.repo); }),
    regCmd("entomatical.prRefresh", () =>
      board ? report(Promise.all([refreshPrBoard(board.repo), refreshLinkedPrs(board, true)]).then(() => undefined)) : void vscode.window.showWarningMessage(NO_REPO_WARN)),
  );
}
let activeContextSource: () => string = () => cfg("entomatical", wsScope()).get<string>("contextSource", "asana");
const githubContextActive = () => (activeContextSource() ?? "asana") === "github";

function ensureGithubBoard(onChange?: () => void) {
  if (!githubBoard) { const mod = githubBoardMod(); if (typeof mod?.GithubBoard === "function") githubBoard = new mod.GithubBoard({ onChange }); }
  return githubBoard;
}
async function refreshGithub(repo: string | undefined) {
  const gb = repo ? ensureGithubBoard() : undefined;
  if (!gb || !repo) return;
  githubRefreshAt = Date.now();
  await gb.refresh(repo);
}
function refreshGithubIfStale(repo: string | undefined) {
  if (repo && githubContextActive() && (!githubRefreshAt || Date.now() - githubRefreshAt >= GITHUB_REFRESH_MS)) void refreshGithub(repo);
}
function registerGithub(context: vscode.ExtensionContext, board: Board | undefined, onChange: () => void, isVisible: () => boolean) {
  githubRefreshAt = 0;
  if (board) ensureGithubBoard(onChange);
  const timer = board ? setInterval(() => { if (isVisible() && githubContextActive()) void refreshGithub(board.repo); }, GITHUB_REFRESH_MS) : undefined;
  timer?.unref?.();
  context.subscriptions.push(
    { dispose: () => { if (timer !== undefined) clearInterval(timer); githubBoard?.reset(); githubBoard = undefined; githubRefreshAt = 0; } },
    ...(vscode.workspace.onDidChangeConfiguration ? [vscode.workspace.onDidChangeConfiguration((e) => {
      if (board && e.affectsConfiguration("entomatical.contextSource")) { if (githubContextActive()) void refreshGithub(board.repo); else onChange(); }
    })] : []),
    regCmd("entomatical.githubRefresh", () => board ? report(refreshGithub(board.repo)) : void vscode.window.showWarningMessage(NO_REPO_WARN)),
    regCmd("entomatical.githubCreatePr", (data?: { taskId?: string }) => report(runGithubCreatePrCommand(board, data?.taskId))),
  );
  if (board && isVisible() && githubContextActive()) void refreshGithub(board.repo);
}

function registerLazyContextStores(context: vscode.ExtensionContext, board: Board | undefined, onChange: () => void, isVisible: () => boolean) {
  const settings = cfg("entomatical", wsScope()), src = settings.get<string>("contextSource", "asana") ?? "asana";
  const hasAsanaProject = !!(settings.get<string>("asana.project", "") ?? "").trim();
  const hasObsidianFolder = !!(settings.get<string>("obsidian.folder", "") ?? "").trim();
  const baseBeforeStart = board?.beforeStart;
  let asanaHook: Board["beforeStart"] | undefined, obsidianHook: Board["beforeStart"] | undefined;
  const captureBeforeStart = (register: () => void): Board["beforeStart"] | undefined => {
    if (!board) { register(); return undefined; }
    const saved = board.beforeStart, noop: Board["beforeStart"] = async () => {};
    board.beforeStart = noop;
    try { register(); return board.beforeStart !== noop ? board.beforeStart : undefined; } finally { board.beforeStart = saved; }
  };
  const asanaProxies: vscode.Disposable[] = [], obsidianProxies: vscode.Disposable[] = [];
  const activateAsana = () => {
    asanaProxies.splice(0).forEach((p) => p.dispose());
    if (!asanaRegistered) { asanaRegistered = true; asanaHook = captureBeforeStart(() => asanaBoardMod().registerAsana?.(context, board, onChange, isVisible)) ?? asanaHook; }
  };
  const activateObsidian = () => {
    obsidianProxies.splice(0).forEach((p) => p.dispose());
    if (!obsidianRegistered) { obsidianRegistered = true; obsidianHook = captureBeforeStart(() => obsidianBoardMod().registerObsidian?.(context, board, onChange, isVisible)) ?? obsidianHook; }
  };
  activateAsanaStore = activateAsana; activateObsidianStore = activateObsidian;
  const wireProxies = (ids: string[], proxies: vscode.Disposable[], act: () => void) => {
    for (const id of ids) {
      const sub = regCmd(id, async (...args: unknown[]) => { act(); return vscode.commands.executeCommand(id, ...args); });
      proxies.push(sub); context.subscriptions.push(sub);
    }
  };
  if (board && ((src !== "obsidian" && src !== "github" && src !== "none" && hasAsanaProject) || board.tasks.some((t) => !!t.asana?.gid))) activateAsana();
  else wireProxies(["entomatical.asanaToken", "entomatical.asanaProject", "entomatical.asanaRefresh"], asanaProxies, activateAsana);
  if (board && ((src === "obsidian" && hasObsidianFolder) || board.tasks.some((t) => !!t.obsidian))) activateObsidian();
  else wireProxies(["entomatical.contextSource", "entomatical.obsidianFolder", "entomatical.obsidianRefresh"], obsidianProxies, activateObsidian);
  if (board) {
    board.beforeStart = async (task) => {
      if (task.asana?.gid && !asanaRegistered) activateAsana();
      if (task.obsidian && !obsidianRegistered) activateObsidian();
      await baseBeforeStart?.(task); await asanaHook?.(task); await obsidianHook?.(task);
    };
  }
  if (board && (!asanaRegistered || !obsidianRegistered) && vscode.workspace.onDidChangeConfiguration) {
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
      if (!asanaRegistered && (e.affectsConfiguration("entomatical.asana") || e.affectsConfiguration("entomatical.contextSource"))
        && (cfg("entomatical", wsScope()).get<string>("asana.project", "") ?? "").trim()) activateAsana();
      if (!obsidianRegistered && (e.affectsConfiguration("entomatical.obsidian") || e.affectsConfiguration("entomatical.contextSource"))
        && cfg("entomatical", wsScope()).get<string>("contextSource", "asana") === "obsidian") activateObsidian();
    }));
  }
}

const parseSemver = (v: unknown): [number, number, number] | undefined => {
  const m = typeof v === "string" ? /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim()) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
};
const compareSemver = (a: [number, number, number], b: [number, number, number]): number => a[0] !== b[0] ? a[0] - b[0] : a[1] !== b[1] ? a[1] - b[1] : a[2] - b[2];
export function newerInstalledVersion(loadedVersion: string, extensionPath: string, extensionId: string): string | undefined {
  const loaded = parseSemver(loadedVersion);
  if (!loaded || !extensionPath) return undefined;
  let best: [number, number, number] | undefined, bestStr: string | undefined;
  const checkPkg = (dir: string) => {
    const raw = readJson<{ version?: unknown } | undefined>(path.join(dir, "package.json"), undefined);
    const parsed = parseSemver(raw?.version);
    if (parsed && compareSemver(parsed, loaded) > 0 && (!best || compareSemver(parsed, best) > 0)) { best = parsed; bestStr = String(raw!.version).trim(); }
  };
  checkPkg(extensionPath);
  const prefix = extensionId ? `${extensionId.toLowerCase()}-` : "", parent = path.dirname(extensionPath);
  if (prefix && parent && parent !== extensionPath) {
    try {
      for (const ent of fs.readdirSync(parent, { withFileTypes: true })) if (ent.isDirectory() && ent.name.toLowerCase().startsWith(prefix)) checkPkg(path.join(parent, ent.name));
    } catch { /* */ }
  }
  return bestStr;
}

interface PlacedStamp { version: string; extPath: string; mtime: number; boardPlaced?: boolean }
async function currentPlacementStamp(extensionPath: string, version: string, boardPlaced?: boolean): Promise<PlacedStamp> {
  const mtime = await fs.promises.stat(path.join(extensionPath, "package.json")).then((s) => s.mtimeMs, () => 0);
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
  try { await fs.promises.mkdir(path.dirname(PLACED_STAMP_FILE), { recursive: true }); await fs.promises.writeFile(PLACED_STAMP_FILE, JSON.stringify(stamp)); } catch { /* */ }
}

export async function activate(context: vscode.ExtensionContext) {
  readOnlyDocsContext = context; readOnlyDocsRegistered = false;
  asanaRegistered = false; obsidianRegistered = false;
  activateAsanaStore = () => undefined; activateObsidianStore = () => undefined;
  githubBoard = undefined; githubRefreshAt = 0; prBoard = undefined; prLinkedRefreshAt = 0; panelsDirty = true;
  personalProfiles = context.globalStorageUri ? path.join(context.globalStorageUri.fsPath, PROFILE_FILE) : "";
  speechSecrets = context.secrets; extensionRoot = context.extensionPath;
  boardAssetsCacheable = context.extensionMode !== vscode.ExtensionMode.Development;
  if (!boardAssetsCacheable) cachedBoardAssets = undefined;
  loadedExtVersion = typeof context.extension?.packageJSON?.version === "string" ? context.extension.packageJSON.version : "";
  loadedExtId = context.extension?.id ?? "r-spring.entomatical";
  if (!context.globalState?.get<boolean>(SPEECH_MIGRATED_KEY)) {
    try { await speechSettingsMod().migrateSpeechSettings?.(); await context.globalState?.update(SPEECH_MIGRATED_KEY, true); }
    catch (e) { void vscode.window.showWarningMessage(`Entomatical: old speech settings were not carried forward: ${errMsg(e)}`); }
  }
  registerLazySpeechCommands(context);
  const unmoved = workspaceMod().unmovedDataFolder([os.homedir(), ...(vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === "file").slice(0, 1).map((f) => f.uri.fsPath)]);
  if (unmoved) return void vscode.window.showErrorMessage(`Entomatical: ${unmoved} still has its old name, so the board does not start (it would be empty). Rename the old data folder to .entomatical, then reload the window.`);
  if (WIN) recorder = path.join(context.extensionPath, "wrapper", "entomatical-rec.exe");
  dictationContextActive = true;
  context.subscriptions.push(regCmd("entomatical.cancelDictation", () => endDictation()), regCmd("entomatical.dictateTerminal", () => report(dictateTerminal())),
    { dispose: () => { endDictation(); dictationContextActive = false; } });
  try { await enableTerminalDictationShortcut(context.globalState); }
  catch (e) { void vscode.window.showWarningMessage(`Entomatical: F8 speech shortcut could not be enabled: ${errMsg(e)}`); }
  const placeFiles = placesFiles(context.extensionMode);
  ownRelay = path.join(context.extensionPath, "wrapper", WIN ? "entomatical-codex.exe" : "entomatical-codex.js");
  ownGrokRelay = path.join(context.extensionPath, "wrapper", "entomatical-grok.js");
  const codexPath = cfg().get<string>("codexPath", "").trim(), cliExecutable = cfg("chatgpt").get<string | null>("cliExecutable")?.trim();
  const configured = isRelay(cliExecutable) ? relayInner() : cliExecutable;
  const codex = codexMod().codexChoice(codexPath, configured, !!cfg("chatgpt").get<boolean>("runCodexInWindowsSubsystemForLinux"));
  const nodeProbe = probeNodeOnPath();
  const [wslFound, repo] = await Promise.all([codex.via === "wsl" ? Promise.resolve(codexMod().findCodexWsl()) : Promise.resolve(undefined), repoRootAsync()]);
  if (codex.via === "wsl") { if (wslFound) codexMod().useCodexWsl(wslFound.distro, wslFound.home); else waitForCodexWsl(context); }
  else if (codex.file) codexMod().setCodexBinary(codex.file);
  if (codex.via !== "wsl" || codexMod().codexWsl()) void noteCodexVersion(codex.via, !isRelay(cliExecutable) && !(configured && fs.existsSync(configured))).catch((e) => console.error("Entomatical: Codex version", errMsg(e)));
  const onConfig = (fn: (e: vscode.ConfigurationChangeEvent) => void) => {
    if (vscode.workspace.onDidChangeConfiguration) context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(fn));
  };
  onConfig((e) => {
    if (!["entomatical.codexPath", "chatgpt.cliExecutable", "chatgpt.runCodexInWindowsSubsystemForLinux"].some((k) => e.affectsConfiguration(k))) return;
    if (settingRelay && relayIsOn()) { clearSettingRelay(); return; }
    void Promise.resolve(vscode.window.showInformationMessage("Entomatical: the Codex setting changes which Codex runs once the window reloads.", "Reload Window"))
      .then((pick) => { if (pick) void vscode.commands.executeCommand("workbench.action.reloadWindow"); });
  });
  if (vscode.window.onDidChangeTextEditorSelection) context.subscriptions.push(vscode.window.onDidChangeTextEditorSelection((e) => { if (e.kind === vscode.TextEditorSelectionChangeKind.Keyboard) focusGuard?.noteEditorTyping?.(); }));
  if (vscode.workspace.onDidChangeTextDocument) context.subscriptions.push(vscode.workspace.onDidChangeTextDocument((e) => {
    if (e.contentChanges.length > 0 && e.document === vscode.window.activeTextEditor?.document && e.document.uri.scheme !== "output") focusGuard?.noteEditorTyping?.();
  }));
  if (placeFiles) context.subscriptions.push(reloadRequestMod().watchReloadRequests(Date.now(), () => { deferWhenFocused("reload-window", () => void vscode.commands.executeCommand("workbench.action.reloadWindow")); }, undefined, undefined, 1500));
  if (repo) context.subscriptions.push(sessionsMod().whileMachineOwner(15 * 60_000, () => report(accountsMod().rescan(true, true))));
  workspaceSetupMod().initWorkspaceSetup?.(context.globalState);
  context.subscriptions.push(regCmd("entomatical.setUpWorkspace", (opts?: import("./workspace-setup").SetUpOptions) => report(workspaceSetupMod().setUpWorkspace(opts))));
  if (!repo) workspaceSetupMod().offerSetup(setupMissing, context.globalState);

  state = context.globalState; workspaceMemo = context.workspaceState;
  const loadedPicks = typeof actionPicksMod().loadActionPicks === "function" ? actionPicksMod().loadActionPicks(state) : actionPicksMod().readPicks?.(state.get(actionPicksMod().PICKS_KEY));
  actionPicks = loadedPicks && typeof loadedPicks === "object" ? loadedPicks : {};
  devWrapper = placeFiles ? undefined : path.join(context.extensionPath, "wrapper", WIN ? "entomatical-claude.exe" : "entomatical-claude.js");
  context.subscriptions.push(regCmd("entomatical.usePanel", () => report(panelCommand())), regCmd("entomatical.restorePanelSettings", () => report(restorePanelSettings())));
  void nodeProbe.then(() => warnNoNode(!!repo)).catch(() => undefined);
  accountsMod().initAccounts(context.globalState); modelSyncMod().restoreClaudeModels(context.globalState);
  context.subscriptions.push({ dispose: () => accountsMod().disposeAccounts?.() });

  const board = repo ? new (boardMod().Board)(repo, path.join(context.extensionPath, "hook", "hook.js"), placeFiles ? undefined : path.join(repo, ".entomatical", "hook-dev"), false) : undefined;
  if (board) {
    context.subscriptions.push(headlessActivity = new (headlessActivityMod().HeadlessActivity)(board));
    board.strictProbe = context.extensionMode === vscode.ExtensionMode.Development && cfg().get<boolean>("dev.strictProbe", false) === true;
    context.subscriptions.push(board, { dispose: () => disposeBoardLifecycle(board) });
    windowBoards.add(board);
  }

  if (placeFiles) {
    const extVersion = String(context.extension?.packageJSON?.version ?? "");
    const requiredTargets = [...wrapperFiles().map(([, target]) => target), ...(board ? [codexMod().CODEX_HOOK, path.join(os.homedir(), ".entomatical", "board.js"), board.briefPath, board.watcherPath, board.handoffGuidePath] : [])];
    void (async () => {
      const stamp = await currentPlacementStamp(context.extensionPath, extVersion), existing = await readMatchingStamp(stamp, requiredTargets, !!board);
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
      if (LINUX) { warnMemoryWithoutWrapper(); await refreshRelayMemory(); }
      await nodeProbe;
      await turnOnRelay();
      if (!WIN) await turnOnGrokRelay();
      const wrapper = cfg("claudeCode").get<string>("claudeProcessWrapper")?.trim();
      if (wrapper && isRetiredWrapper(wrapper) && nodeOnPath()) await setPanel();
    })().catch((e) => console.error("Entomatical: file placement", errMsg(e)));
    if (LINUX) onConfig((e) => { if (e.affectsConfiguration("entomatical.memory")) report(refreshRelayMemory()); });
  } else {
    const wrapper = cfg("claudeCode").get<string>("claudeProcessWrapper")?.trim();
    if (wrapper && isRetiredWrapper(wrapper)) void nodeProbe.then(() => { if (nodeOnPath()) report(setPanel()); });
  }

  if (board) {
    const baseAccounts = board.accountList;
    let localBridge = false;
    if (vscode.extensions.getExtension("openai.chatgpt")) {
      try {
        const relay = codexRelayMod().relay;
        const threads = () => board.tasks.filter(t => t.codexEditor && t.provider === "codex" && t.sessionId && t.codexPanelBridge && (t.codexGoal || t.goalMode) && t.status !== "done" && !t.cancelled).map(t => t.sessionId!);
        require(path.join(context.extensionPath, "tools", "codex-panel-bridge.cjs"))(vscode, relay, context.subscriptions, { threads, changed: board.codexGoalChanged.bind(board) });
        localBridge = true;
        if (relayIsOn() && threads().length) void relay.connect(10_000).catch(() => false);
      } catch (e) { console.log(`Entomatical: the Codex panel bridge was not loaded: ${errMsg(e)}`); }
    }
    Object.assign(board, {
      accountList: () => { const list = [...baseAccounts(), ...accountsMod().externalProviderAccounts()]; return typeof sessionsMod().orderAccounts === "function" ? sessionsMod().orderAccounts(list) : list; },
      continueInWindow: (task: Task, account?: string) => continueInWindow(board, task, account),
      queryUsageForLimit: (provider: string, configDir: string) => {
        if (provider === "codex") void accountsMod().refreshAccountUsage(configDir || codexMod().CODEX_DIR);
        else if (provider === "claude") void accountsMod().refreshAccountUsage(configDir);
        else if (provider === "grok") void accountsMod().refreshAccountUsage(configDir || path.join(os.homedir(), ".grok"));
        else if (provider === "antigravity") void accountsMod().refreshAccountUsage(providerUsageMod().AGY_DIR);
      },
      antigravityLoginId: accountsMod().antigravityLoginId,
      ideConfigDir: () => accountsMod().activeConfigDir() || sessionsMod().DEFAULT_DIR,
      panelHistoryDir,
      ...(!placeFiles ? { boardCli: path.join(context.extensionPath, "tools", "board.js") } : {}),
      codexEditor: () => !!vscode.extensions.getExtension("openai.chatgpt"),
      providerPanel: (provider: "grok" | "antigravity") => providerPanels()[provider],
      providerPanelStart: providerPanelStarts,
      panelHook: placeFiles ? codexMod().CODEX_HOOK : board.hookScript,
      startCodexPanel: codexPanelStarter(placeFiles ? codexMod().CODEX_HOOK : board.hookScript, () => localBridge, (automatic) => board.tabColumn("codex", automatic)),
      tabColumn: providerTabColumn, shouldPreserveFocus: focusProtected, runWhenUnprotected: deferWhenFocused, waitUntilUnprotected: waitFocusClear,
      codexRelay: relayIsOn, codexPanelMissReason: () => codexPanelMiss,
      ...(LINUX ? { memoryLimit: configuredMemoryLimit } : {}),
      panelControlsAvailable: () => localBridge && relayIsOn(),
      ...(localBridge ? { controlCodexPanel: async (request: { threadId: string; [k: string]: unknown }) => {
        await vscode.extensions.getExtension("openai.chatgpt")?.activate();
        if (!await codexRelayMod().relay.connect(3000)) throw new Error("The Codex panel relay is disconnected. Open Codex in this window and retry.");
        await vscode.commands.executeCommand("entomatical.codexPanelControlV1", { ...request, viewColumn: board.codexColumn(request.threadId, true) });
      } } : {}),
      stopCodexPanel: async (threadId: string) => { await vscode.commands.executeCommand("entomatical.codexPanelStop", threadId); },
      cancelCodexPanelStart: async (token: string) => { await vscode.commands.executeCommand("entomatical.codexPanelCancelStart", token); },
      archiveCodexPanel: async (threadId: string) => {
        if (!localBridge || !relayIsOn()) return false;
        if (!await codexRelayMod().relay.connect(2000)) return false;
        await vscode.commands.executeCommand("entomatical.codexPanelArchive", threadId);
        return true;
      },
      nameCodexPanel: async (threadId: string, name: string) => {
        if (!localBridge || !relayIsOn()) return false;
        if (!await codexRelayMod().relay.connect(2000)) return false;
        await vscode.commands.executeCommand("entomatical.codexPanelName", threadId, name);
        return true;
      },
      closeClaudeTab: async (task: Task) => { await closeClaudeTab(board, task); },
      autoTrustFolder: () => cfg().get<boolean>("terminal.autoTrustFolder", true),
      deliverEveryTurns: () => count(cfg().get<number>("deliver.everyTurns", 3), 3),
      bypassGuardrail: () => cfg().get<boolean>("terminal.bypassGuardrail", true),
      repeatStopAfter: () => count(cfg().get<number>("cards.repeatStopAfter", 10), 10),
      autoAccountFailover: () => cfg().get<boolean>("accounts.autoFailover", true) !== false,
      retentionDoneDays: () => count(cfg().get<number>("retention.doneDays", 90), 90),
      vaultOf: () => readUserVaultsSetting(),
      pullRequestFirst: () => cfg("entomatical", vscode.Uri.file(board.repo)).get<boolean>("finish.pullRequest", false) === true,
      prHostOverride: () => prHostSetting(board.repo),
      capsOf: () => orchestratorMod().capsFrom(cfg().get("orchestrator.caps")),
      maxRunning,
      maxRunningIncludeSubtasks,
      ruleWriter: (prompt: string, account?: string) => prepareRule(board, prompt, account ?? "", true),
      planIsLive: (id: string) => plans.has(id),
      metaLordAllowed: metaLordExperimental(),
      metaLordDeliverClosed: (task: Task, prompt: string, beforeSend?: () => void) => askCard(board, task, prompt, beforeSend),
      metaLordFinishCard: async (task: Task, confirm: Parameters<Board["complete"]>[1], step: (text: string) => void, options?: { landedOnly?: boolean }) => {
        enterFinishing(board, task.id);
        try {
          const notes = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `Entomatical: Meta Lord finishing "${task.title}"` },
            (progress) => board.complete(task, confirm, (text) => { progress.report({ message: text }); step(text); },
              async (t) => { await closeClaudeTab(board, t); }, undefined, { pick: currentActionPicks().finish, stopsWork: false, ...(options?.landedOnly ? { landedOnly: true } : {}) }),
          );
          const latest = board.get(task.id) ?? task;
          if (notes) {
            if (latest.status === "done") recordLongHorizonOutcome(board, latest, "finished");
            if (notes.length) void vscode.window.showWarningMessage(`Entomatical: Meta Lord finished "${latest.title}". ${notes.join(" ")}`);
            else void vscode.window.showInformationMessage(`Entomatical: Meta Lord finished "${latest.title}".`);
          }
          return notes;
        } finally { leaveFinishing(board, task.id); }
      },
    });
    if (!placeFiles) {
      board.briefPath = path.join(board.dir, "hook-dev", "BRIEF.md");
      planMod().placeOrchestratorBrief(path.join(context.extensionPath, "docs"), board.briefPath);
      board.watcherPath = path.join(context.extensionPath, "docs", "orchestrator", "WATCHER.md");
      board.handoffGuidePath = path.join(context.extensionPath, "docs", "agents", "HANDOFF-FORMAT.md");
    }
    onConfig((e) => { if (e.affectsConfiguration("grok.cliPath")) { invalidateProviderPanels(); board.refresh(); } });
    context.subscriptions.push(vscode.extensions.onDidChange?.(() => { invalidateProviderPanels(); board.refresh(); }) ?? { dispose() {} });
    const codexPanelCmds: Record<string, (...args: any[]) => unknown> = {
      "entomatical.codexPanelCanControl": (token: string, threadId: string, turnId?: string) => board.canControlCodexPanel(token, threadId, turnId),
      "entomatical.codexPanelActivity": (e: Parameters<Board["codexPanelActivity"]>[0]) => board.codexPanelActivity(e),
      "entomatical.codexPanelPrepared": (e: { taskId: string; launchToken: string; threadId: string; transcript?: string }) => board.prepareCodexPanel(e.taskId, e.launchToken, e.threadId, e.transcript),
      "entomatical.codexPanelCanStart": (e: { taskId: string; launchToken: string; threadId: string }) => board.canStartCodexPanel(e.taskId, e.launchToken, e.threadId),
      "entomatical.codexPanelEvent": (e: Parameters<Board["codexPanelEvent"]>[0]) => board.codexPanelEvent(e),
    };
    for (const [id, fn] of Object.entries(codexPanelCmds)) context.subscriptions.push(regCmd(id, fn));
    const applyLimits = () => {
      const c = cfg(), slots = c.get<number>("workflow.localBudget", 3), minutes = c.get<number>("orchestrator.claimAfterMinutes", 30);
      const graceMs = typeof minutes === "number" ? minutes * 60_000 : NaN;
      board.localBudget = Number.isSafeInteger(slots) && slots >= 0 ? slots : 3;
      board.claimGraceMs = Number.isFinite(graceMs) && graceMs >= 0 ? graceMs : 30 * 60_000;
    };
    applyLimits();
    onConfig((e) => {
      if (["entomatical.workflow.localBudget", "entomatical.orchestrator.claimAfterMinutes", "entomatical.maxRunning", "entomatical.maxRunning.includeSubtasks"].some((k) => e.affectsConfiguration(k))) { applyLimits(); board.refresh(); }
      if (e.affectsConfiguration("entomatical.metaLord.experimental")) {
        board.metaLordAllowed = metaLordExperimental();
        if (board.metaLordAllowed) void board.bootMetaLordOnStartup().catch((err) => console.error("Entomatical: Meta Lord", err));
      }
    });
    // F95 item 5: the per-machine operator token the user's terminal signs with (~/.entomatical/operator-token, mode 600).
    try { operatorMod().ensureOperatorToken(board.operatorTokenFile); } catch (e) { console.error("Entomatical: operator token", e); }
    context.subscriptions.push(board.onRun(async ({ kind, master, task, text, by, failed }) => {
      if (kind === "takeoverAsked" && task && by) return showTakeoverRequest(board, task, by);
      if (kind === "finishRetry") {
        if (board.isOwner() && !disposedBoards.has(board)) scheduleBoardTimer(board, () => {
          const now = board.get(master.id);
          if (!disposedBoards.has(board) && now?.finishFix?.asked && !board.completing.has(now.id)) void report(handle(board, { type: "finish", id: now.id, retry: true }));
        }, 0);
        return;
      }
      if (kind === "needsYou" && failed) return finishFailed(board, master.id, text ?? "", "auto");
      if (kind === "finishReady") {
        if (board.isOwner() && !disposedBoards.has(board)) scheduleBoardTimer(board, () => {
          if (!disposedBoards.has(board)) void autoFinishMod().autoFinish(board, master, { closeTab: async (t) => { await closeClaudeTab(board, t); } }).catch((e) => console.error("Entomatical: self-finish", errMsg(e)));
        }, 0);
        return;
      }
      const message = kind === "started" ? `Run "${master.title}" started` : kind === "needsYou" ? `Run "${master.title}": ${task?.title ?? "a card"} needs you${text ? `: ${text}` : ""}`
        : kind === "finished" ? `Run "${master.title}" finished${text ? ` · ${text}` : ""}` : kind === "budget" ? `Run "${master.title}" paused: budget reached (${text ?? ""})`
        : `Run "${task?.title ?? master.title}": ${text ?? ""}`;
      const show = kind === "needsYou" || kind === "note" || kind === "budget" ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
      const pick = await Promise.resolve(show(`Entomatical: ${message}`, kind === "finished" ? "Open report" : "Open")).catch(() => undefined);
      if (pick === "Open report") await report(handle(board, { type: "report", id: master.id }));
      else if (pick === "Open") await report(handle(board, { type: "open", id: (task ?? master).id }));
    }));
    try { board.announceTakeoverAsks(); } catch (e) { console.error("Entomatical: takeover requests", errMsg(e)); }
    scheduleBoardTimer(board, () => { if (!disposedBoards.has(board)) void board.bootMetaLordOnStartup?.().catch((e) => console.error("Entomatical: Meta Lord startup", e)); }, 2500);
    board.checks.onResult = (task, passed, error) => {
      if (passed) return void vscode.window.showInformationMessage(`Entomatical: "${task.title}" passed its acceptance checks.`);
      void Promise.resolve(vscode.window.showWarningMessage(`Entomatical: "${task.title}": ${error}`, ...(task.checks?.failure ? ["Fix it"] : []), "Retry checks")).then(async (choice) => {
        const now = board.get(task.id);
        try {
          if (choice === "Retry checks" && now) board.checks.retry(now);
          if (choice === "Fix it" && now) await sendOrPaste(board, now, board.fixPrompt(now));
        } catch (e) { void vscode.window.showErrorMessage(`Entomatical: ${errMsg(e)}`); }
      });
    };
    let heldTimer: NodeJS.Timeout | undefined, pendingTitleTimer: NodeJS.Timeout | undefined;
    const scheduleStartHeld = () => {
      if (!disposedBoards.has(board) && !heldTimer) heldTimer = scheduleBoardTimer(board, () => { heldTimer = undefined; void startHeld(board).catch((e) => console.error("Entomatical: startHeld", errMsg(e))); }, 0);
    };
    const schedulePendingTitles = () => {
      if (!disposedBoards.has(board) && !pendingTitleTimer) pendingTitleTimer = scheduleBoardTimer(board, () => { pendingTitleTimer = undefined; drainPendingTitles(board); }, 0);
    };
    context.subscriptions.push(
      board.onChange(scheduleStartHeld), ...(focusGuard?.onDidRelease ? [focusGuard.onDidRelease(scheduleStartHeld)] : []),
      { dispose: () => { if (heldTimer) { clearTimeout(heldTimer); heldTimer = undefined; } if (pendingTitleTimer) { clearTimeout(pendingTitleTimer); pendingTitleTimer = undefined; } } },
      board.onChange(schedulePendingTitles),
      board.onStatus(({ task, to }) => { if (task.pendingTitle && !isTitleBusy({ status: to })) schedulePendingTitles(); }),
      board.onChange(() => { if (!disposedBoards.has(board)) warmAncestry(board); }),
      board.onStatus(async ({ task, from, to, quiet, error }) => {
        if (task.pendingHandoff && to === "review") {
          const statusAtMs = Date.parse(task.statusAt ?? task.updatedAt ?? "");
          if (!Number.isFinite(statusAtMs) || statusAtMs >= task.pendingHandoff.requestedAt - 2000) {
            if (!quiet && !error && !task.interrupted) { void completePendingHandoffOnReview(board, task).catch((e) => void vscode.window.showErrorMessage(`Entomatical: ${errMsg(e)}`)); return; }
            const cur = board.get(task.id);
            if (cur?.pendingHandoff) board.update(cur, { pendingHandoff: undefined });
          }
        }
        if (quiet || (task.openedBy && !cfg().get<boolean>("orchestrator.childNotifications", false)) || (task.finishAsked && to === "needs-input") || error === boardMod().LIMIT_NOTE) return;
        const note = sessionsMod().transitionNote(from, to, task.adopted, error);
        if (!note || !cfg().get<boolean>("notifications", true)) return;
        const show = note === "input" || error ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
        const pick = await show(`Entomatical: "${task.title}" ${note === "input" ? "needs your input" : error?.startsWith("Fable limit") ? error.replace("Fable limit reached", "reached its Fable limit") : error ? `stopped on an API error (${error})` : task.asks ? "asked you something" : "finished"}`, "Open");
        if (pick === "Open") await report(handle(board, { type: "open", id: task.id }));
      }),
    );
  }
  startErrorLog(context, board);
  const boardView = new BoardView(context.extensionUri, board);
  activeBoardView = boardView;
  context.subscriptions.push(boardView);
  if (typeof localTimeMod().warmHostClock === "function") localTimeMod().warmHostClock(() => boardView.repost());
  if (board) {
    Object.assign(board, {
      sessionsInEditor: () => boardView.hasTab(),
      uiAction: (m: Parameters<typeof runUiAction>[2]) => runUiAction(board, boardView, m),
      createTask: async (m: Record<string, unknown>) => String(await handleMessage(board, m)),
      runPlanFile: (file: string, setup?: Record<string, unknown>, preview?: boolean) => runPlanForCard(board, file, setup, preview),
      uiMenu: () => {
        const source = obsidianRegistered ? obsidianBoardMod().contextSource() : activeContextSource();
        return { asana: asanaRegistered && !!asanaBoardMod().asanaSnapshot(), obsidian: obsidianRegistered && !!obsidianBoardMod().obsidianSnapshot() && source === "obsidian",
          github: !!prBoard?.viewState?.()?.available || !!githubBoard?.viewState?.()?.available || source === "github" };
      },
    });
  }
  if (board?.repo) {
    const workflowsDir = path.join(board.repo, "workflows");
    const watch = (pattern: vscode.GlobPattern, fn: () => void) => {
      const w = vscode.workspace.createFileSystemWatcher(pattern);
      context.subscriptions.push(w, w.onDidCreate(fn), w.onDidChange(fn), w.onDidDelete(fn));
    };
    if (fs.existsSync(workflowsDir)) {
      boardView.markCouncilsWatched();
      watch(new vscode.RelativePattern(vscode.Uri.file(workflowsDir), `{${PROFILE_FILE},${COUNCIL_FILE}}`), () => {
        boardView.invalidateProfiles(); boardView.invalidateCouncils(); boardView.bumpCatalog(); boardView.repost();
      });
    }
    if (personalProfiles && fs.existsSync(personalProfiles)) {
      watch(new vscode.RelativePattern(vscode.Uri.file(path.dirname(personalProfiles)), path.basename(personalProfiles)), () => {
        boardView.invalidateProfiles(); boardView.bumpCatalog(); boardView.repost();
      });
    }
  }
  const onStoreChange = () => { boardView.bumpCatalog(); boardView.repost(); };
  registerLazyContextStores(context, board, onStoreChange, () => boardView.isVisible());
  registerGithub(context, board, onStoreChange, () => boardView.isVisible());
  registerPrBoard(context, board, boardView, onStoreChange, () => boardView.isVisible());
  for (const type of ["resume", "rename", "generateTitle", "viewTranscript", "reviewDiff", "subtask", "writeHandoff", "handoffContinue", "switchAccount", "asana", "obsidian", "done", "reopen", "finish", "merge", "discard", "delete", "pauseRun", "resumeRun", "stopRun", "archiveRun"]) {
    context.subscriptions.push(regCmd(`entomatical.task.${type}`, (data: { taskId?: string; webview?: string } | undefined) => {
      if (!data?.taskId || !board?.get(data.taskId)) return;
      if (type === "subtask" || type === "resume") boardView.cardAction(type, data.taskId, data.webview);
      else void report(handle(board, { type, id: data.taskId }));
    }));
  }
  const boardCmds: Record<string, (...args: any[]) => unknown> = {
    "entomatical.uploadVault": () => (board ? report(uploadToVault(board)) : void vscode.window.showWarningMessage(NO_REPO_WARN)),
    "entomatical.openBoardTab": () => boardView.openTab(),
    "entomatical.focusBoard": () => boardView.focusBoard(),
    "entomatical.metaLordSettings": () => vscode.commands.executeCommand("workbench.action.openSettings", "entomatical.metaLord"),
    "entomatical.chooseTheme": () => report(chooseTheme(context.extension?.id ?? "r-spring.entomatical")),
    "entomatical.featureSettings": (data?: { entomaticalFeatureSettings?: string }) =>
      vscode.commands.executeCommand("workbench.action.openSettings", featureSettingsQuery(data?.entomaticalFeatureSettings, context.extension?.id ?? "entomatical")),
    "entomatical.restoreBoardVisibility": () => report(restoreBoardVisibility()),
    "entomatical.editPromptTemplates": () => boardView.boardAction("editPromptTemplates"),
    "entomatical.editBoardThemes": () => boardView.boardAction("editBoardThemes"),
    "entomatical.newTask": () => boardView.boardAction("newTask"),
    "entomatical.searchCards": () => boardView.boardAction("search"),
    "entomatical.newTaskInTab": () => boardView.boardAction("newTask", true),
    "entomatical.searchCardsInTab": () => boardView.boardAction("search", true),
    "entomatical.switchAccount": () => report(accountsMod().pickAccount()),
    "entomatical.login": () => report(accountsMod().addAccount()),
    "entomatical.loginCodex": () => report(accountsMod().codexLogIn()),
  };
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("entomatical.board", boardView, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewPanelSerializer(BoardView.tabType, boardView),
    vscode.window.registerWebviewPanelSerializer(providerPanelMod().ANTIGRAVITY_DEDICATED_TAB, antigravityTabSerializer),
    ...Object.entries(boardCmds).map(([id, fn]) => regCmd(id, fn)),
  );
  const accountStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 20);
  accountStatus.command = "entomatical.switchAccount";
  const showAccount = () => {
    const row = accountsMod().accountRows().find((r) => r.active);
    accountStatus.text = `$(account) Claude default: ${row?.email || "Select account"}`;
    accountStatus.tooltip = "Claude IDE default for new chats. Click to choose the account; existing sessions keep theirs.";
    accountStatus.show();
  };
  context.subscriptions.push(...[accountStatus, accountsMod().onAccountsChanged?.(() => { boardView.bumpCatalog(); board?.refresh(); showAccount(); })].filter(Boolean) as vscode.Disposable[]);
  onConfig((e) => { if (e.affectsConfiguration("claudeCode.environmentVariables")) { showAccount(); board?.refresh(); } });
  showAccount();

  if (board) {
    const startBoard = () => {
      if (disposedBoards.has(board)) return;
      board.enableWorktreePool = true; board.begin();
      if (board.tasks.some(t => t.held)) void startHeld(board).catch((e) => console.error("Entomatical: startHeld", errMsg(e)));
      drainPendingTitles(board);
      try {
        const waiting = board.isOwner?.() ? board.vaultWaiting() : [];
        if (waiting.length) void Promise.resolve(vscode.window.showWarningMessage(waiting.length === 1 ? `Entomatical: "${waiting[0].title}": ${finishMod().vaultStatus(waiting[0].vault!)}`
          : `Entomatical: ${waiting.length} cards are merged here and not uploaded to the vault yet.`, UPLOAD_TO_VAULT)).then((pick) => (pick ? report(uploadToVault(board)) : undefined));
      } catch (e) { console.error("Entomatical: vault uploads", errMsg(e)); }
      try {
        const kept = board.isOwner?.() ? board.cleanupWaiting() : [];
        if (kept.length) void vscode.window.showWarningMessage(kept.length === 1 ? `Entomatical: "${kept[0].title}": ${finishMod().cleanupStatus(kept[0].cleanup!, kept[0].worktree!)}`
          : `Entomatical: ${kept.length} cards are merged with their worktrees kept (${kept.map((t) => `"${t.title}"`).join(", ")}). Press Finish on each to retry its cleanup.`);
      } catch (e) { console.error("Entomatical: kept worktrees", errMsg(e)); }
    };
    if (deferStartup(context.extensionMode)) scheduleBoardTimer(board, startBoard, 250);
    else startBoard();
  }
  if (deferStartup(context.extensionMode)) {
    let recoveryDisposed = false;
    const recoveryTimer = setTimeout(() => { if (!recoveryDisposed) void providerPanels().antigravity?.recoverStaleTab?.(() => recoveryDisposed).catch(() => undefined); }, 100);
    recoveryTimer.unref?.();
    context.subscriptions.push({ dispose: () => { recoveryDisposed = true; clearTimeout(recoveryTimer); } });
  }
  void startupMod().quietStartup(!!board, vscode, focusProtected);
  const mode = context.extensionMode;
  if (board && mode !== undefined && (mode === vscode.ExtensionMode.Development || mode === vscode.ExtensionMode.Test)) {
    const st = selftestMod();
    void report(st.runSelfTests(board, { selftest: st.selfTest, "selftest-panel": st.panelTest, "selftest-provider-panel": st.providerPanelTest, "selftest-codex": st.codexSelfTest, "selftest-finish": st.finishTest }));
  }
}

let setupMissing: string[] = [];
function findGitToplevelSync(folder: string): string | undefined {
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE) return undefined;
  let dir = path.resolve(folder);
  while (true) {
    const dotGit = path.join(dir, ".git");
    try {
      const st = fs.lstatSync(dotGit);
      if (st.isDirectory()) {
        if (fs.existsSync(path.join(dotGit, "HEAD"))) return dir;
      } else if (st.isFile()) {
        const text = fs.readFileSync(dotGit, "utf8");
        if (/^gitdir:\s*.+$/m.test(text)) return dir;
      }
    } catch { /* not here */ }
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

async function repoRootAsync(): Promise<string | undefined> {
  const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === "file").map((f) => f.uri.fsPath);
  const gitRoots = new Map<string, string | undefined>();
  const needGit: string[] = [];
  for (const folder of folders) {
    const fast = findGitToplevelSync(folder);
    if (fast) gitRoots.set(folder, fast);
    else needGit.push(folder);
  }
  if (needGit.length) {
    await Promise.all(needGit.map((folder) => new Promise<void>((resolve) => {
      try {
        const child = cpMod().execFile(programMod().programPath("git"), ["rev-parse", "--show-toplevel"], { cwd: folder, encoding: "utf8", windowsHide: true, timeout: 5_000 }, (err, stdout) => {
          if (!err && typeof stdout === "string" && stdout.trim()) gitRoots.set(folder, path.resolve(stdout.trim()));
          resolve();
        });
        child?.unref?.();
      } catch {
        try {
          const out = cpMod().execFileSync(programMod().programPath("git"), ["rev-parse", "--show-toplevel"], { cwd: folder, encoding: "utf8", windowsHide: true, timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
          if (out) gitRoots.set(folder, path.resolve(out));
        } catch { /* */ }
        resolve();
      }
    })));
  }
  const check = workspaceMod().checkWorkspace(vscode.workspace.workspaceFile, folders, (folder) => gitRoots.get(folder));
  setupMissing = check.missing; workspaceMod().setWorkspaceRepo(check.repo);
  return check.repo;
}

let errorChannel: vscode.OutputChannel | undefined, errorBoardDir: string | undefined;
function showErrorLog() { if (errorChannel) errorChannel.show(true); else void openErrorLog(); }
async function openErrorLog() {
  const file = errorBoardDir ? errorLogMod().logFile(errorBoardDir) : undefined;
  if (!file || !fs.existsSync(file)) {
    void vscode.window.showInformationMessage(errorLogMod().logSettings().enabled ? "Entomatical: no Start, Review or Finish has failed on this board yet, so there is no error log."
      : "Entomatical: error logging is off (Settings: Entomatical › Logging › Enabled), so there is no error log. Failures still show in the Entomatical Output channel.");
    return;
  }
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(file)), { preview: true });
}
function readTailLines(file: string, count: number, maxBytes = 128 * 1024): string[] {
  let fd: number | undefined;
  try {
    const stat = fs.statSync(file);
    if (stat.size <= 0) return [];
    const len = Math.min(stat.size, maxBytes), offset = stat.size - len, buf = Buffer.alloc(len);
    fd = fs.openSync(file, "r");
    let read = 0;
    while (read < len) { const n = fs.readSync(fd, buf, read, len - read, offset + read); if (n <= 0) break; read += n; }
    let text = buf.subarray(0, read).toString("utf8");
    if (offset > 0) { const nl = text.indexOf("\n"); text = nl >= 0 ? text.slice(nl + 1) : ""; }
    return text.split("\n").filter(Boolean).slice(-count);
  } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
}

function applyLogSettings() {
  try {
    const c = cfg("entomatical.errorLog"), mb = c.get<number>("maxSizeMB", 2);
    errorLogMod().setLogSettings?.({ enabled: c.get<boolean>("enabled", true), folder: c.get<string>("folder", ""), maxBytes: typeof mb === "number" ? mb * 1024 * 1024 : undefined,
      whenFull: c.get<WhenFull>("whenFull", "trim"), rotatedFiles: c.get<number>("rotatedFiles", 3) });
  } catch (e) { console.error("Entomatical: logging settings", errMsg(e)); }
}

function startErrorLog(context: vscode.ExtensionContext, board: Board | undefined) {
  errorBoardDir = board?.dir;
  applyLogSettings();
  context.subscriptions.push(regCmd("entomatical.openErrorLog", () => openErrorLog()));
  try { context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("entomatical.errorLog")) applyLogSettings(); })); } catch { /* stub host */ }
  try {
    errorChannel = vscode.window.createOutputChannel("Entomatical");
    context.subscriptions.push(errorChannel, { dispose: () => { errorLogMod().setSink(undefined); errorChannel = undefined; } });
  } catch (e) { console.error("Entomatical: Output channel", errMsg(e)); }
  if (!board) return;
  if (errorChannel) errorLogMod().setSink((line) => errorChannel?.appendLine(line));
  const loadEarlier = () => {
    try {
      const file = errorLogMod().logFile(board.dir);
      const earlier = readTailLines(file, 20);
      if (earlier.length) errorChannel?.appendLine(`Last ${earlier.length} entries of ${file}:`);
      for (const line of earlier) tryOr(() => errorChannel?.appendLine(errorLogMod().summary(JSON.parse(line))), undefined);
    } catch (e) { console.error("Entomatical: error log", errMsg(e)); }
    try { errorLogMod().logInterrupted(board.dir); } catch (e) { console.error("Entomatical: interrupted runs", errMsg(e)); }
  };
  if (deferStartup(context.extensionMode)) {
    let disposed = false;
    const timer = setTimeout(() => { if (!disposed && errorBoardDir === board.dir) loadEarlier(); }, 50);
    timer.unref?.();
    context.subscriptions.push({ dispose: () => { disposed = true; clearTimeout(timer); } });
  } else loadEarlier();
}

// One board, shown in the sidebar view and/or its own editor tab (the user, 3 Nov 2026). Each webview gets its own post loop and helpers.
/**
 * Every helper call still running, on any board, with the card whose box it works on ("new": the new-task form): deactivate() stops
 * them (F19-2 in session 3482f4's review).
 */
const allHelpers = new Set<AbortController>();
async function runTimedHelper<T>(
  opts: { timeoutMs: number; timeoutReason?: string; progress?: { title: string; cancellable?: boolean }; onController?: (c: AbortController) => void },
  fn: (signal: AbortSignal, isTimedOut: () => boolean, reportProgress?: (msg: string) => void) => Promise<T>,
): Promise<T> {
  const run = async (token?: vscode.CancellationToken, progress?: vscode.Progress<{ message?: string }>) => {
    const controller = new AbortController();
    opts.onController?.(controller);
    allHelpers.add(controller);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(opts.timeoutReason); }, opts.timeoutMs);
    timer.unref?.();
    const cancel = token?.onCancellationRequested(() => controller.abort());
    try {
      return await fn(controller.signal, () => timedOut, progress ? (message) => progress.report({ message }) : undefined);
    } finally {
      clearTimeout(timer);
      cancel?.dispose();
      allHelpers.delete(controller);
    }
  };
  return opts.progress
    ? vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: opts.progress.title, cancellable: opts.progress.cancellable ?? true }, (p, tok) => run(tok, p))
    : run();
}
const prNumOf = (task: Pick<Task, "pullRequest" | "pullRequestNumber"> | undefined): number | undefined =>
  task?.pullRequestNumber ?? (task?.pullRequest ? prProviderMod().parsePrNumberFromUrl(task.pullRequest) : undefined);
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
  if (plans.size) {
    const reason = planHelperMod().PLAN_INTERRUPTED;
    for (const c of plans.values()) c.abort(reason);
    plans.clear();
  }
  clearSettingRelay();
  codexRelayMod().relay?.dispose?.();
  tryOr(() => {
    const cachedAgy = require.cache[require.resolve("./agyTerminal")]?.exports as { disposeAgyTerminals?: () => void } | undefined;
    cachedAgy?.disposeAgyTerminals?.();
  }, undefined);
  helperTabs?.dispose?.();
  helperTabs = undefined; helperTabsUri = undefined;
  antigravityTabs.clear();
  panels = undefined; panelsDirty = true; headlessActivity = undefined;
  githubBoard?.reset(); githubBoard = undefined; githubRefreshAt = 0;
  prBoard?.reset(); prBoard = undefined; prLinkedRefreshAt = 0;
  plannerMethodText = undefined; plannerPreviews.clear(); helpersPrunedAt.clear();
  ancestry.clear(); ancestryTried.clear();
  const boards = [...windowBoards];
  for (const b of boards) disposeBoardLifecycle(b);
  return Promise.allSettled([...boards.map((b) => b.shutdown?.()), Promise.resolve(endDictation())]).then(() => {
    (require.cache[require.resolve("./sessions")]?.exports as typeof import("./sessions") | undefined)?.clearSessionCaches();
  });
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
  /** The board's key in the focus guard, which tracks whether this webview is visible. */
  focusKey?: number;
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

type BoardSettingsAction = "metaLordSettings" | "editPromptTemplates" | "editBoardThemes";

class BoardView implements vscode.WebviewViewProvider, vscode.WebviewPanelSerializer, vscode.Disposable {
  static readonly tabType = "entomatical.boardTab";
  private boards = 0; // numbers each board webview, so the sidebar's and the tab's new-task boxes get separate refine tabs
  private view?: vscode.WebviewView;
  private panel?: vscode.WebviewPanel;
  private readonly readyWebviews = new WeakSet<vscode.Webview>();
  private pendingSettings?: { target: vscode.Webview | "sidebar"; action: "newTask" | "search" | "pullRequests" | "focus" | BoardSettingsAction };
  private posts = new Set<WebviewClient>();
  private disposed = false;
  private readonly changeSub?: vscode.Disposable;
  private sharedTimer?: ReturnType<typeof setInterval>;
  private sharedSubs: (vscode.Disposable | undefined)[] = [];
  private readonly attachments = new Set<() => void>();
  private watchedCouncils = false;
  private cachedProfiles?: { accountsKey: string; at: number; value: ReturnType<typeof profileView> };
  private cachedCouncils?: { at: number; value: ReturnType<typeof councilView> };
  private cachedInstructionWarnings?: { repo: string; at: number; value: ReturnType<ReturnType<typeof mcpHealthMod>["checkInstructionFileSizes"]> };
  private cachedNewerVersion?: { at: number; value?: string };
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
  /** F200: focus the active board tab or sidebar view and move keyboard focus onto the board. */
  focusBoard() {
    this.boardAction("focus", !!this.panel && (!this.view?.visible || this.panel.active));
  }
  boardAction(type: "newTask" | "search" | "pullRequests" | "focus" | BoardSettingsAction, inTab = false) {
    const tab = inTab || !this.view?.visible || (type === "editBoardThemes" && this.panel?.active) ? this.panel : undefined;
    const target = tab ?? this.view;
    // Every action waits for the webview's ready: one posted earlier reaches no listener (New task from the Command Palette on a fresh window).
    if (!target) {
      this.pendingSettings = { target: "sidebar", action: type };
      void vscode.commands.executeCommand("entomatical.board.focus");
      return;
    }
    if (type === "search" && this.search?.webview === target.webview) { this.search.box.hide(); return; } // a second press ends the search
    if (tab) tab.reveal(); else this.view?.show?.(false);
    if (!this.readyWebviews.has(target.webview)) {
      this.pendingSettings = { target: target.webview, action: type };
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
    this.setSearchFilterButton(box);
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
  private setSearchFilterButton(box: vscode.InputBox) {
    box.buttons = readSetting("boardVisibility.filters") === false ? [] : [{ iconPath: new vscode.ThemeIcon("filter"), tooltip: "Filters" }];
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

  private sendMetaPatch(updates: Record<string, unknown>, markMissed: (c: WebviewClient) => void, onVisible?: (c: WebviewClient) => void) {
    if (this.disposed || !this.posts.size) return;
    const visible: WebviewClient[] = [];
    for (const c of this.posts) if (c.visible()) visible.push(c); else markMissed(c);
    if (!visible.length) return;
    if (visible.some((c) => c.lastSentRev === 0)) { this.refresh.now(); return; }
    const entries = Object.entries(updates).filter(([, v]) => v !== undefined).map(([k, v]) => [k, v, JSON.stringify(v)] as const);
    for (const c of visible) {
      onVisible?.(c);
      const changed: Record<string, unknown> = {};
      for (const [k, v, j] of entries) if (c.lastSentMeta.get(k) !== j) changed[k] = v;
      if (!Object.keys(changed).length) continue;
      const baseRev = c.lastSentRev, rev = ++this.stateRev;
      c.lastSentRev = rev;
      for (const [k, , j] of entries) c.lastSentMeta.set(k, j);
      c.send({ type: "statePatch", rev, baseRev, upsert: [], remove: [], ...changed });
    }
  }

  private repostAccounts() {
    this.sendMetaPatch({
      accountRows: accountsMod().accountRows(), ...localTimeMod().hostClock(), activeAccount: claudeDefaultName(),
      ...(this.board ? { defaultModels: this.board.defaultModels?.() ?? {}, limits: this.board.limitsState?.() ?? {} } : {}),
    }, (c) => { c.missedAccounts = true; }, (c) => { c.missedAccounts = false; });
  }

  private extractStateMeta(message: Record<string, unknown>, rawTasks: Record<string, unknown>[]) {
    const order = rawTasks.map((t) => String(t.id)), revMap = new Map<string, number>(), metaJson = new Map<string, string>();
    for (const t of rawTasks) revMap.set(String(t.id), typeof t._rev === "number" ? t._rev : 0);
    for (const k of Object.keys(message)) if (k !== "tasks" && k !== "rev" && k !== "type" && message[k] !== undefined) metaJson.set(k, JSON.stringify(message[k]));
    return { order, revMap, metaJson };
  }

  private sendFullTo(client: WebviewClient) {
    if (this.disposed) return;
    const message = (this.board?.pass?.(() => this.boardMessage()) ?? this.boardMessage()) as Record<string, unknown>;
    const rawTasks = Array.isArray(message.tasks) ? message.tasks as Record<string, unknown>[] : undefined;
    if (!rawTasks || message.type !== "state") { client.send(message); return; }
    const { order, revMap, metaJson } = this.extractStateMeta(message, rawTasks);
    const rev = ++this.stateRev;
    Object.assign(client, { missedFull: false, missedAccounts: false, lastSentRev: rev, lastSentOrder: order, lastSentCardRevs: revMap, lastSentMeta: metaJson });
    client.send({ ...message, rev });
  }

  private broadcastState(message: Record<string, unknown>) {
    const visibleClients: WebviewClient[] = [];
    for (const c of this.posts) { if (!c.visible()) c.missedFull = true; else { c.missedFull = false; c.missedAccounts = false; visibleClients.push(c); } }
    if (!visibleClients.length) return;
    const rawTasks = Array.isArray(message.tasks) ? message.tasks as Record<string, unknown>[] : undefined;
    if (!rawTasks || message.type !== "state") { for (const c of visibleClients) c.send(message); return; }
    const { order, revMap, metaJson } = this.extractStateMeta(message, rawTasks);
    let sharedFullRev: number | undefined, sharedFullMsg: Record<string, unknown> | undefined;
    const getSharedFull = () => (sharedFullMsg ? { rev: sharedFullRev!, msg: sharedFullMsg } : { rev: (sharedFullRev = ++this.stateRev), msg: (sharedFullMsg = { ...message, rev: sharedFullRev }) });
    for (const client of visibleClients) {
      if (client.lastSentRev === 0) {
        const { rev, msg } = getSharedFull();
        Object.assign(client, { lastSentRev: rev, lastSentOrder: order, lastSentCardRevs: new Map(revMap), lastSentMeta: new Map(metaJson) });
        client.send(msg); continue;
      }
      const upsert = rawTasks.filter((t) => client.lastSentCardRevs.get(String(t.id)) !== (typeof t._rev === "number" ? t._rev : 0));
      const remove = [...client.lastSentCardRevs.keys()].filter((id) => !revMap.has(id));
      const patchOrderOk = orderMatchesPatch(client.lastSentOrder, order, revMap, client.lastSentCardRevs);
      const changedMeta: Record<string, unknown> = {};
      let metaChanged = false, metaDeleted = false;
      for (const [key, json] of metaJson) if (client.lastSentMeta.get(key) !== json) { changedMeta[key] = message[key]; metaChanged = true; }
      for (const key of client.lastSentMeta.keys()) if (!metaJson.has(key)) { metaDeleted = true; break; }
      if (!upsert.length && !remove.length && patchOrderOk && !metaChanged && !metaDeleted) continue;
      const baseRev = client.lastSentRev;
      client.lastSentOrder = order; client.lastSentCardRevs = new Map(revMap); client.lastSentMeta = new Map(metaJson);
      if (!metaDeleted && (!remove.length || upsert.length + remove.length <= Math.max(4, rawTasks.length * 0.6))) {
        const rev = ++this.stateRev; client.lastSentRev = rev;
        client.send({ type: "statePatch", rev, baseRev, upsert, remove, ...(patchOrderOk ? {} : { order }), ...changedMeta });
      } else {
        const { rev, msg } = getSharedFull(); client.lastSentRev = rev; client.send(msg);
      }
    }
  }

  private onClientVisible(client: WebviewClient) {
    if (this.disposed || !client.visible()) return;
    if (client.missedFull) this.refresh.now();
    else { this.refresh.shown(); if (client.missedAccounts) this.repostAccounts(); }
    client.resyncTerminals?.();
    if (asanaRegistered) asanaBoardMod().refreshAsanaIfStale?.();
    if (obsidianRegistered) obsidianBoardMod().refreshObsidianIfStale?.();
    refreshGithubIfStale(this.board?.repo);
  }

  private readonly refresh = coalesce(() => {
    this.broadcastState((this.board?.pass?.(() => this.boardMessage()) ?? this.boardMessage()) as Record<string, unknown>);
  }, 80, () => [...this.posts].some((p) => p.visible()));
  private readonly doneDtoCache = new Map<string, { key: string; dto: Record<string, unknown> }>();
  private readonly hydratedDoneIds = new Set<string>();
  hydrateCard(id: string) {
    if (!id || this.hydratedDoneIds.has(id)) return false;
    this.hydratedDoneIds.add(id);
    this.doneDtoCache.delete(id);
    return true;
  }
  repost() { if (!this.disposed) this.refresh.request(); }
  repostNow() { if (!this.disposed) this.refresh.now(); }
  constructor(private readonly extensionUri: vscode.Uri, private readonly board: Board | undefined) {
    helperTabsUri = extensionUri;
    this.changeSub = board?.onChange(() => { this.planReadyCache.clear(); this.repost(); });
  }

  private repostLook() { this.sendMetaPatch({ look: boardLook() }, (c) => { c.missedFull = true; }); }
  private startShared() {
    if (this.disposed || this.sharedTimer !== undefined) return;
    const tick = () => this.repost();
    this.sharedTimer = setInterval(() => this.repostAccounts(), 15_000);
    this.sharedTimer.unref?.();
    this.sharedSubs = [
      accountsMod().onAccountsChanged?.(() => { this.invalidateProfiles(); this.bumpCatalog(); tick(); }),
      vscode.workspace.onDidChangeConfiguration?.((e) => {
        if (e.affectsConfiguration("claudeCode.environmentVariables")) { this.invalidateProfiles(); this.bumpCatalog(); tick(); return; }
        let needsFull = e.affectsConfiguration(`entomatical.${PROMPT_TEMPLATES_SETTING}`)
          || ["autoStart", "cards", "agentColors", "usageMeter", "deliver.everyTurns", "metaLord"].some((k) => e.affectsConfiguration(`entomatical.${k}`))
          || !!appearanceMod().APPEARANCE_SECTIONS?.some((s) => e.affectsConfiguration(s));
        if (e.affectsConfiguration("entomatical.experimental.longHorizon")) needsFull = true;
        if (e.affectsConfiguration("entomatical.boardVisibility")) { if (this.search) this.setSearchFilterButton(this.search.box); needsFull = true; }
        if (e.affectsConfiguration("entomatical.theme")) { this.repostLook(); if (!needsFull) return; }
        if (needsFull) tick();
      }),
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
    this.disposed = true; this.refresh.dispose(); this.changeSub?.dispose?.();
    for (const cleanup of [...this.attachments]) cleanup();
    this.attachments.clear(); this.stopShared(); this.posts.clear();
    this.cachedProfiles = undefined; this.cachedCouncils = undefined; this.cachedDailyUsage = undefined;
    this.planReadyCache.clear(); this.cardRevState.clear(); this.doneDtoCache.clear(); this.hydratedDoneIds.clear();
    this.view = undefined; this.panel = undefined;
    if (activeBoardView === this) activeBoardView = undefined;
  }

  private attachWebviewHost(
    webview: vscode.Webview,
    host: { readonly visible: boolean; onDidDispose: vscode.Event<void> },
    subscribe?: (cb: () => void) => vscode.Disposable | undefined,
    extra?: vscode.Disposable,
  ) {
    let clientRef: WebviewClient | undefined;
    const visSub = subscribe?.(() => {
      if (clientRef?.focusKey !== undefined) focusGuard?.setWebview?.(clientRef.focusKey, { visible: host.visible });
      if (host.visible && clientRef) this.onClientVisible(clientRef);
    });
    clientRef = this.attach(webview, host, [visSub, extra]);
  }
  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view; view.title = vscode.workspace.name || "Board";
    this.attachWebviewHost(view.webview, view, (cb) => view.onDidChangeVisibility?.(cb),
      view.onDidDispose(() => { if (this.view === view) this.view = undefined; }));
  }
  openTab() {
    if (this.panel) return this.panel.reveal();
    this.adopt(vscode.window.createWebviewPanel(BoardView.tabType, "Entomatical", { viewColumn: vscode.ViewColumn.One, preserveFocus: false }, { retainContextWhenHidden: true }));
  }
  async deserializeWebviewPanel(panel: vscode.WebviewPanel) { if (this.panel) return panel.dispose(); this.adopt(panel); }
  private adopt(panel: vscode.WebviewPanel) {
    this.panel = panel; panel.iconPath = vscode.Uri.joinPath(this.extensionUri, "media", "icon.svg");
    this.attachWebviewHost(panel.webview, panel, (cb) => panel.onDidChangeViewState?.(cb),
      panel.onDidDispose(() => { if (this.panel === panel) this.panel = undefined; }));
  }

  private profilesFor(board: Board, accountsKey: string) {
    const now = Date.now();
    if (this.cachedProfiles && this.cachedProfiles.accountsKey === accountsKey && now - this.cachedProfiles.at < 2_000) return this.cachedProfiles.value;
    return (this.cachedProfiles = { accountsKey, at: now, value: profileView(board) }).value;
  }
  private councilsFor(board: Board) {
    const now = Date.now();
    if (this.cachedCouncils && (this.watchedCouncils || now - this.cachedCouncils.at < 2_000)) return this.cachedCouncils.value;
    return (this.cachedCouncils = { at: now, value: councilView(board) }).value;
  }
  private newerVersionFor(): string | undefined {
    if (!loadedExtVersion || !extensionRoot) return undefined;
    const now = Date.now();
    if (this.cachedNewerVersion && now - this.cachedNewerVersion.at < 30_000) return this.cachedNewerVersion.value;
    return (this.cachedNewerVersion = { at: now, value: newerInstalledVersion(loadedExtVersion, extensionRoot, loadedExtId) }).value;
  }
  private instructionWarningsFor(board: Board) {
    const now = Date.now();
    if (this.cachedInstructionWarnings && this.cachedInstructionWarnings.repo === board.repo && now - this.cachedInstructionWarnings.at < 2_000) return this.cachedInstructionWarnings.value;
    const fn = mcpHealthMod()?.checkInstructionFileSizes;
    return (this.cachedInstructionWarnings = { repo: board.repo, at: now, value: typeof fn === "function" ? fn(board.repo) : [] }).value;
  }

  private dailyUsageFor(tasks: readonly Task[]) {
    const parts: string[] = [];
    for (const t of tasks) {
      const runs = t.usageRuns;
      if (!runs?.length) continue;
      let ended = 0, lastStart = 0, lastEnd = 0, lastEndAt = 0;
      for (const r of runs) {
        if (!r) continue;
        if (typeof r.startedAt === "number" && r.startedAt > lastStart) lastStart = r.startedAt;
        if (typeof r.endedAt === "number" && Number.isFinite(r.endedAt)) { ended++; if (r.endedAt > lastEnd) lastEnd = r.endedAt; }
        if (typeof r.end?.at === "number" && r.end.at > lastEndAt) lastEndAt = r.end.at;
      }
      if (ended) parts.push(`${t.id}\0${t.title}\0${t.account ?? ""}\0${t.provider ?? ""}\0${runs.length}\0${ended}\0${lastStart}\0${lastEnd}\0${lastEndAt}`);
    }
    const sig = parts.join("\n");
    if (this.cachedDailyUsage?.sig === sig) return this.cachedDailyUsage.value;
    return (this.cachedDailyUsage = { sig, value: usageHistoryMod().dailyUsageRollup?.(tasks as Task[]) }).value;
  }

  private boardMessage() {
    const board = this.board, parts = cardParts();
    const { prompts: showPrompts, timeline: showTimeline, subagents: showSubagents, runReport: showRunReport, checkFailure: showCheckFailure } = parts;
    const partsKey = Object.keys(parts).join(",");
    const boardCardRevFn = (board as unknown as { cardRev?: (id: string) => number } | undefined)?.cardRev;
    const partialReplyFn = (board as unknown as { partialReplyOf?: (t: Task) => { replyStatus?: string; reply?: string } | undefined } | undefined)?.partialReplyOf;
    let owner: boolean | undefined;
    const liveIds = new Set<string>();
    const layoutHeights = (workspaceMemo?.get<{ heights?: Record<string, number> }>(CARD_LAYOUT_KEY))?.heights;
    const prByNumber = prBoard?.viewState?.()?.byNumber;
    const cards = board ? board.tasks.flatMap((t) => {
      liveIds.add(t.id);
      const bRev = typeof boardCardRevFn === "function" ? boardCardRevFn.call(board, t.id) : undefined;
      const doneCacheable = t.status === "done" && !t.cleanupPending && !t.retiringChecks?.length && !t.orchestrator && !resuming.has(t.id) && bRev !== undefined && !t.worktree;
      const deferDone = t.status === "done" && !resuming.has(t.id) && bRev !== undefined && !this.hydratedDoneIds.has(t.id) && !layoutHeights?.[t.id];
      const prNum = prNumOf(t), prStatus = prNum ? prByNumber?.[String(prNum)] : undefined, planReady = t.planFile ? this.planReadyFor(board, t) : undefined;
      const controllerTitle = (t.watchedBy || t.openedBy) ? board.get?.((t.watchedBy || t.openedBy)!)?.title : undefined;
      const profileBlocked = t.profile ? board.profileProblem?.(t) : undefined;
      const doneKey = doneCacheable ? `${deferDone ? "S" : "F"}\0${bRev}\0${partsKey}\0${controllerTitle ?? ""}\0${profileBlocked ?? ""}\0${planReady ? "1" : ""}\0${prStatus ? JSON.stringify(prStatus) : ""}` : "";
      if (doneCacheable) { const hit = this.doneDtoCache.get(t.id); if (hit?.key === doneKey) return [hit.dto]; }
      const slimChecks = t.checks ? (showCheckFailure || !t.checks.failure ? t.checks : { ...t.checks, failure: { lines: [], tail: "" } }) : undefined;
      const runModel = deferDone ? (t.sentModel || t.model) : board.modelOf?.(t);
      const sessionModel = t.acpOptions?.find((o) => o.category === "model")?.currentValue || t.sentModel || runModel || t.model;
      const baseDto: Record<string, unknown> = {
        ...t, takenOver: undefined, prompt: !deferDone && showPrompts ? t.prompt : "", usageRuns: undefined, boardPrompts: undefined,
        plan: t.plan && !t.approved ? t.plan : undefined, completion: t.completion?.commands?.length ? { commands: t.completion.commands } : undefined,
        checks: slimChecks, checkReceipt: t.checks?.run ? checksMod().summarizeCheckRun(t) : undefined, doneReview: undefined, doneReviewRun: undefined, spec: undefined,
        profileBlocked, governed: undefined, cost: t.usageRuns?.length ? usageHistoryMod().taskCost?.(t.usageRuns) : undefined,
        controllerTitle, runModel, sessionModelLabel: sessionModel ? modelsMod().modelLabel(t.provider ?? "claude", sessionModel) : undefined,
        reviewable: false, memoryOom: LINUX ? t.memoryOom : undefined, vaultStatus: t.vault ? finishMod().vaultStatus?.(t.vault) : undefined, planReady, prStatus,
      };
      if (deferDone) {
        const dto: Record<string, unknown> = Object.assign(baseDto, {
          summaryOnly: true, governedView: t.governed ? board.governedViewOf?.(t) : undefined,
          reply: typeof board.cachedLastReply === "function" ? board.cachedLastReply(t) : undefined, run: t.orchestrator || t.planRun ? board.runSummaryOf?.(t) : undefined,
        });
        const sigExtra = JSON.stringify(["S", partsKey, dto.planReady, dto.reply, dto.vaultStatus, dto.run, dto.governedView, dto.profileBlocked, dto.controllerTitle, dto.runModel, dto.sessionModelLabel, dto.cost, dto.checkReceipt, dto.prStatus]);
        dto._rev = this.revForCard(t.id, bRev, dto, sigExtra);
        if (doneCacheable) this.doneDtoCache.set(t.id, { key: doneKey, dto }); else this.doneDtoCache.delete(t.id);
        return [dto];
      }
      let prompts: ReturnType<Board["prompts"]> | undefined, partialReply: string | undefined, replyStatus: string | undefined;
      if (showPrompts) prompts = typeof board.prompts === "function" ? board.prompts(t) : [];
      else if (typeof partialReplyFn === "function") {
        const p = partialReplyFn.call(board, t);
        if (p?.replyStatus === "partial") { partialReply = p.reply; replyStatus = "partial"; }
      } else if (t.status !== "done" && typeof board.prompts === "function") {
        const last = board.prompts(t).at(-1);
        if (last?.replyStatus === "partial") { partialReply = last.reply; replyStatus = "partial"; }
      }
      const isFinishing = finishing.has(t.id) || board.completing?.get(t.id) === "Finish" || (t.status !== "done" && !t.cancelled && !!t.finishFix && !t.finishFix.settled);
      const agents = board.subagentsOf?.(t);
      // Reuse this draw's observations for the live line and native child cards.
      const lastEventAt = board.lastEventAt?.(t, agents);
      const dto: Record<string, unknown> = Object.assign(baseDto, {
        governedView: board.governedViewOf?.(t),
        ...(showPrompts ? { prompts } : {}), ...(partialReply !== undefined ? { partialReply, replyStatus } : {}), ...(showSubagents && agents ? { subagents: agents } : {}),
        reply: board.lastReply?.(t), waiting: board.waitingToStart?.(t) || undefined, readiness: board.readinessOf?.(t), queueWait: queueWait(board, t),
        doing: board.doingOf?.(t), liveHeartbeat: board.liveHeartbeatOf?.(t, agents, lastEventAt), ...(showTimeline && board.timelineOf ? { timeline: board.timelineOf(t) } : {}),
        activity: board.activitySummaryOf?.(t), run: board.runSummaryOf?.(t), repeating: board.repeatingOf?.(t), lastEventAt,
        resuming: resuming.has(t.id), finishing: isFinishing || undefined,
        ...(showRunReport && t.orchestrator && board.finalReply ? { finalReply: board.finalReply(t) } : {}),
        notInMain: board.notInMainOf?.(t), countsWork: board.countsWork?.(t) || undefined, delivers: board.deliverable?.(t) || undefined,
        idleBackground: board.idleBackground?.(t) || undefined,
        codexPanelControls: board.panelControlsCard?.(t) && (owner ??= board.isOwner?.() ?? false) || undefined,
        codexEditorTurn: board.editorTurnOnly?.(t) && (owner ??= board.isOwner?.() ?? false) || undefined,
        mcpHealth: board.mcpHealthOf?.(t),
      });
      const sigExtra = bRev !== undefined ? JSON.stringify([
        partsKey, dto.resuming, dto.finishing, dto.planReady, dto.codexPanelControls, dto.codexEditorTurn, dto.doing, dto.liveHeartbeat, dto.lastEventAt,
        dto.partialReply, dto.replyStatus, dto.reply, dto.prompts, dto.subagents, dto.timeline, dto.finalReply, dto.activity, dto.vaultStatus, dto.run,
        dto.governedView, dto.profileBlocked, dto.waiting, dto.readiness, dto.queueWait, dto.controllerTitle, dto.repeating, dto.runModel, dto.sessionModelLabel,
        dto.notInMain, dto.countsWork, dto.delivers, dto.idleBackground, dto.cost, dto.mcpHealth, dto.checkReceipt, dto.prStatus,
      ]) : "";
      dto._rev = this.revForCard(t.id, bRev, dto, sigExtra);
      const children = board.nativeSubagentCardsOf?.(t, agents) ?? [];
      if (doneCacheable && !children.length) this.doneDtoCache.set(t.id, { key: doneKey, dto }); else this.doneDtoCache.delete(t.id);
      return [dto, ...children.map((child) => { liveIds.add(child.id); return { ...child, _rev: this.revForCard(child.id, undefined, child, "") }; })];
    }) : [];
    for (const id of [...this.cardRevState.keys()]) if (!liveIds.has(id)) this.cardRevState.delete(id);
    for (const id of [...this.doneDtoCache.keys()]) if (!liveIds.has(id)) this.doneDtoCache.delete(id);

    const asana = asanaRegistered ? asanaBoardMod().asanaSnapshot() : undefined;
    const obsidian = obsidianRegistered ? obsidianBoardMod().obsidianSnapshot() : undefined;
    const githubRaw = githubBoard?.viewState?.(), prRaw = prBoard?.viewState?.();
    const boardAccounts = board?.accountList ? board.accountList() : [];
    const accountsKey = boardAccounts.map((a) => `${a.name}\0${a.provider ?? ""}\0${a.configDir ?? ""}`).join("\n");
    const pPanels = board ? providerPanels() : undefined;
    const cModels = board ? (codexMod().codexModels?.() ?? []) : [], cChoices = board ? (modelsMod().claudeChoices?.() ?? []) : [];
    const profiles = board ? this.profilesFor(board, accountsKey) : undefined, councils = board ? this.councilsFor(board) : undefined;
    const archived = board?.archivedRuns?.(), grokModels = board ? (board.grokModelIds?.() ?? {}) : undefined, grokEfforts = board ? (board.grokEfforts?.() ?? {}) : undefined;
    const agyModels = board && typeof acpMod().antigravityChoices === "function" ? acpMod().antigravityChoices() : undefined;
    const agyListed = board && typeof acpMod().antigravityListed === "function" ? acpMod().antigravityListed() : undefined;
    const agyEfforts = board && typeof acpMod().antigravityGrouped === "function" ? Object.fromEntries(acpMod().antigravityGrouped().map((m) => [m.id, m.efforts])) : undefined;
    const agyOrchestrator = board && typeof acpMod().antigravityOrchestratorOptions === "function" ? acpMod().antigravityOrchestratorOptions() : undefined;

    const catalogSig = JSON.stringify([
      board?.repo ?? "", asana?.project, asana?.generation, asana?.error, obsidian?.folder, obsidian?.notes.length, obsidian?.error,
      githubRaw?.refreshGen, githubRaw?.loading, githubRaw?.error, githubRaw?.issues.length,
      prRaw?.refreshGen, prRaw?.loading, prRaw?.error, prRaw?.prs.length, prRaw?.stateFilter, prRaw?.search, prRaw ? Object.keys(prRaw.byNumber).length : 0,
      cModels.length, cChoices.length, archived?.length, archived?.[0]?.key, profiles ? profiles.entries.length : -1, councils ? councils.entries.length : -1,
      agyListed?.join(",") ?? "", grokModels ? Object.keys(grokModels).length : 0,
    ]);
    if (catalogSig !== this.lastCatalogSig) { this.lastCatalogSig = catalogSig; this.catalogRev++; }

    const themes = boardThemes(), activeTheme = themes.themes.find((row) => row.id === themes.active)?.theme, newerVersion = this.newerVersionFor();
    return {
      type: "state", catalogRev: this.catalogRev, focusSync: true, ...(newerVersion ? { newerVersion } : {}),
      accountRows: accountsMod().accountRows?.() ?? [], ...localTimeMod().hostClock?.(),
      autoStart: cfg().get<boolean>("autoStart", true), cards: parts, boardVisibility: boardVisibility(),
      longHorizon: longHorizonEnabled(),
      promptTemplates: boardPromptTemplates(), look: boardLook(), cardOrder: cardLayoutMod().cardOrder(readSetting),
      cardLayout: workspaceMemo?.get(CARD_LAYOUT_KEY), metaLordLook: metaLordLook(), ...resolveBoardTheme(activeTheme?.properties),
      usageMeter: usageMeterSettings(), lastUsed: cfg().get<boolean>("newTask.rememberLastUsed", true) ? workspaceMemo?.get(LAST_USED_KEY) : undefined,
      activeAccount: claudeDefaultName(), dictation: WIN || LINUX ? "Dictate into this box using the selected speech provider" : false,
      contextSource: obsidianRegistered ? obsidianBoardMod().contextSource() : activeContextSource(),
      asana: asana && { project: asana.project, generation: asana.generation, projectName: asana.projectName, error: asana.error, truncated: asana.truncated, tasks: asana.tasks.map((t) => ({ gid: t.gid, name: t.name })) },
      obsidian: obsidian && { folderName: path.basename(obsidian.folder) || obsidian.folder, notes: obsidian.notes, truncated: obsidian.truncated, error: obsidian.error },
      github: githubRaw && { available: githubRaw.available, ...(githubRaw.repo ? { repo: { nameWithOwner: githubRaw.repo.nameWithOwner, url: githubRaw.repo.url, defaultBranch: githubRaw.repo.defaultBranch } } : {}),
        issues: githubRaw.issues.map((i) => ({ number: i.number, title: i.title, url: i.url })), ...(githubRaw.error ? { error: githubRaw.error } : {}), ...(githubRaw.errorKind ? { errorKind: githubRaw.errorKind } : {}), loading: githubRaw.loading },
      pr: prRaw && { available: prRaw.available, ...(prRaw.repo ? { repo: { host: prRaw.repo.host, nameWithOwner: prRaw.repo.nameWithOwner, url: prRaw.repo.url, defaultBranch: prRaw.repo.defaultBranch, remote: prRaw.repo.remote } } : {}),
        prs: prRaw.prs, byNumber: prRaw.byNumber, ...(prRaw.error ? { error: prRaw.error } : {}), ...(prRaw.errorKind ? { errorKind: prRaw.errorKind } : {}),
        loading: prRaw.loading, stateFilter: prRaw.stateFilter, search: prRaw.search },
      ...(board ? {
        tasks: cards, dailyUsage: this.dailyUsageFor(board.tasks), deliverEveryTurns: board.deliverEveryTurns(), archived,
        planningPrompt: plannerPrompt(board), live: board.live(), own: board.own(), firstTurn: board.firstTurn(), panelFirstTurn: board.panelFirstTurn(),
        accounts: boardAccounts.map((a) => a.name), profiles, councils, instructionWarnings: this.instructionWarningsFor(board),
        externalProviders: Object.fromEntries(accountsMod().externalProviderAccounts().map((a) => [a.name, a.provider])),
        providerPanels: Object.fromEntries((["grok", "antigravity"] as const).filter((p) => !!pPanels?.[p]).map((p) => [p, pPanels![p]!.name])),
        nativePanels: { claude: !!vscode.extensions?.getExtension?.(CLAUDE_EXTENSION), codex: !!board.codexEditor?.() && !(typeof codexMod().codexWsl === "function" && codexMod().codexWsl()) },
        acpCatalogs: acpCatalogsOf(board),
        codex: { accounts: codexMod().codexAccounts().map((a) => a.name), models: cModels.map((m) => ({ ...m, label: modelsMod().modelLabel("codex", m.model) })),
          short: modelsMod().shortNames("codex", cModels.filter((m) => !m.hidden).map((m) => m.model)).map((n) => ({ ...n, label: modelsMod().modelLabel("codex", n.id) })) },
        claudeModels: cChoices.map((c) => [c.value, c.label]), claudeEfforts: Object.fromEntries(cChoices.map((c) => [c.value, c.efforts])),
        claudeListed: modelsMod().claudeListedModels().length > 0, claudeIds: Object.fromEntries(cChoices.map((c) => [c.id, c.value])),
        grokModels, grokEfforts, defaultModels: board.defaultModels?.() ?? {}, limits: board.limitsState?.() ?? {},
        antigravityModels: agyModels, antigravityEfforts: agyEfforts, antigravityListed: agyListed, antigravityOrchestrator: agyOrchestrator,
        helperModels: helperModels(), actionPicks: currentActionPicks(),
        chat: board.chatMessages?.(100) ?? [],
        metaLord: !metaLordExperimental() ? undefined : (() => {
          const mc = board.metaLordConfig(), cardCoverage: Record<string, string> = {};
          const finishAsks: { cardId: string; cardTitle: string; turn: string; question?: string; reason: string; at: string }[] = [];
          let watchedCount = 0;
          for (const t of board.tasks) {
            if (t.cancelled || t.status === "done") continue;
            if (t.metaLordMuted) { cardCoverage[t.id] = "muted"; continue; }
            if (mc.enabled && !mc.paused) watchedCount++;
            if (t.metaLordDelivery && ["queued", "sending", "sent"].includes(t.metaLordDelivery.state)) cardCoverage[t.id] = "awaiting-delivery";
            else if (t.metaLordDelivery?.state === "failed") cardCoverage[t.id] = "delivery-failed";
            else if (t.metaLordState?.outcome) cardCoverage[t.id] = t.metaLordState.outcome;
            if (mc.enabled && t.status === "review" && t.metaLordState?.finishAsk && !(t.merged && !t.worktree)
              && !board.completing.has(t.id) && !board.isMetaLordFinishing?.(t.id)) {
              const a = t.metaLordState.finishAsk;
              finishAsks.push({ cardId: t.id, cardTitle: t.title, turn: a.turn, ...(a.question ? { question: a.question } : {}), reason: a.reason, at: a.at });
            }
          }
          finishAsks.sort((a, b) => b.at.localeCompare(a.at));
          return { config: mc, watchedCount, cardCoverage, finishAsks, log: board.metaLordLog(30) };
        })(),
      } : { tasks: [], live: [], own: [], accounts: [], codex: { accounts: [], models: [] }, setup: true,
        error: `Entomatical needs a saved workspace with a git repository folder. ${setupMissing.join(" ")} Set up does it and reopens the window.` }),
    };
  }

  private attach(webview: vscode.Webview, host: { onDidDispose: vscode.Event<void>; readonly visible: boolean }, extraSubs: (vscode.Disposable | undefined)[] = []): WebviewClient {
    const helpers = new Map<string, AbortController>(), receipts = new Map<string, HelperReceipt>();
    const rememberReceipt = (requestId: string, receipt: HelperReceipt) => {
      receipts.delete(requestId); receipts.set(requestId, receipt);
      while (receipts.size > 100) { const oldest = receipts.keys().next().value; if (oldest === undefined) break; receipts.delete(oldest); }
    };
    const boardKey = ++this.boards;
    const media = vscode.Uri.joinPath(this.extensionUri, "media");
    const xterm = vscode.Uri.joinPath(this.extensionUri, "node_modules", "@xterm", "xterm");
    const fitAddon = vscode.Uri.joinPath(this.extensionUri, "node_modules", "@xterm", "addon-fit");
    webview.options = { enableScripts: true, localResourceRoots: [media, xterm, fitAddon] };
    // Nonce CSP pattern from salam/claudine src/providers/KanbanViewProvider.ts (commit c6cbb01d, MIT).
    const nonce = cryptoMod().randomBytes(16).toString("hex");
    const uri = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(media, ...f.split("/")));
    const xtermJs = webview.asWebviewUri(vscode.Uri.joinPath(xterm, "lib", "xterm.js"));
    const xtermFit = webview.asWebviewUri(vscode.Uri.joinPath(fitAddon, "lib", "addon-fit.js"));
    const xtermCss = webview.asWebviewUri(vscode.Uri.joinPath(xterm, "css", "xterm.css"));
    const own = boardFiles();
    const scriptList = ["card-terminal.js", "usage.js", "copy-select.js", "plan-graph.js", "plan-presets.js", "plan-setup.js", ...own.scripts];
    const styleList = [...own.styles, "plan-setup.css"];
    const inlined = readBoardAssets(media?.fsPath, styleList, scriptList);
    const scriptTags = inlined
      ? inlined.scripts.map((src) => `<script nonce="${nonce}">${src}</script>`).join("")
      : scriptList.map((f) => `<script nonce="${nonce}" src="${uri(f)}"></script>`).join("");
    const styleTags = inlined
      ? `<style nonce="${nonce}">${inlined.css}</style>`
      : styleList.map((f) => `<link rel="stylesheet" href="${uri(f)}">`).join("");
    webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${cardTerminalMod().BOARD_CSP(webview.cspSource, nonce)}">${styleTags}</head><body data-xterm-js="${xtermJs}" data-xterm-fit="${xtermFit}" data-xterm-css="${xtermCss}">${scriptTags}</body></html>`;

    const board = this.board, post = () => this.refresh.now();
    const terminals = (board as unknown as { cardTerminals?: {
      onData: (listener: (event: { id: string; generation: string; data: string }) => void) => vscode.Disposable;
      onState: (listener: (event: { id: string; retired?: boolean }) => void) => vscode.Disposable;
      attach: (id: string) => object | undefined; input: (id: string, generation: string, data: string, user?: boolean) => void;
      resize: (id: string, generation: string, cols: number, rows: number) => void;
    } } | undefined)?.cardTerminals;

    const share: WebviewClient = {
      send: (message: object) => void webview.postMessage(message), visible: () => host.visible !== false,
      missedFull: false, missedAccounts: false, terminalDirty: new Set<string>(),
      lastSentRev: 0, lastSentOrder: [], lastSentCardRevs: new Map(), lastSentMeta: new Map(), focusKey: boardKey,
      resyncTerminals: () => {
        if (!terminals || !share.terminalDirty.size) return;
        for (const id of [...share.terminalDirty]) {
          share.terminalDirty.delete(id);
          if (!board?.get(id)) continue;
          try { void webview.postMessage({ type: "terminalState", ...(terminals.attach(id) ?? { id, state: "unavailable" }) }); } catch { /* */ }
        }
      },
    };
    this.posts.add(share);
    if (this.posts.size === 1) this.startShared();
    focusGuard?.setWebview?.(boardKey, { visible: host.visible !== false });

    const subs: (vscode.Disposable | undefined)[] = [
      ...extraSubs,
      terminals?.onData((event) => { if (!share.visible()) share.terminalDirty.add(event.id); else void webview.postMessage({ type: "terminalData", ...event }); }),
      terminals?.onState((event) => { if (!share.visible()) { if (!event.retired) share.terminalDirty.add(event.id); } else void webview.postMessage({ type: "terminalState", ...event }); }),
      board?.onCardFocus?.((event) => void webview.postMessage({ type: "terminalFocus", ...event })),
    ];
    let cleaned = false;
    const abortHelpers = () => { for (const c of helpers.values()) { c.abort(); allHelpers.delete(c); } helpers.clear(); };
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true; focusGuard?.removeWebview?.(boardKey); this.attachments.delete(cleanup); this.posts.delete(share);
      share.terminalDirty.clear(); if (this.posts.size === 0) this.stopShared(); helperTabs?.releaseBoard(boardKey);
      abortHelpers(); receipts.clear(); subs.splice(0).forEach((s) => s?.dispose?.());
      endDictation(webview);
      if (this.search?.webview === webview) this.search.box.hide();
    };
    this.attachments.add(cleanup); subs.push(host.onDidDispose(cleanup));
    let selectedPlan: SelectedPlan | undefined, selectionId = "", startingPlan = false;
    let preview: { revision: number; draft: string; fingerprint: string; approval?: import("./plan-contract").PlanApproval } | undefined;
    let partialPlan: { sourceHash: string; ids: string[] } | undefined;
    const showErr = (e: unknown, prefix = "Entomatical: ") => void vscode.window.showErrorMessage(`${prefix}${errMsg(e)}`);
    const resetShareRev = () => { share.lastSentRev = 0; share.lastSentCardRevs.clear(); share.lastSentOrder = []; share.lastSentMeta.clear(); };
    const sendSaved = (requestId: string | undefined, kind: "local" | "queue", ok: boolean) => { if (requestId) void webview.postMessage({ type: "longHorizonSaved", requestId, kind, ok }); };
    const handlePrCardAction = async (m: Record<string, unknown>, run: (task: Task, pb: NonNullable<ReturnType<typeof ensurePrBoard>>, num: number) => Promise<void>) => {
      if (!board || typeof m.id !== "string") return;
      const task = board.get(m.id), pb = ensurePrBoard(undefined, board.repo), num = prNumOf(task);
      if (pb && task && num) await run(task, pb, num);
    };
    const earlyHandlers: Record<string, (m: Record<string, unknown>) => unknown> = {
      focusState: (m) => focusGuard?.setWebview?.(boardKey, { visible: host.visible !== false, composeOpen: m.composeOpen === true, typing: m.typing === true, promptFocused: m.promptFocused === true, dictating: m.dictating === true, hasFocus: m.hasFocus === true }),
      copyText: (m) => tryOr(() => copyTextMod().copyText(m.text), undefined),
      setUpWorkspace: (m) => {
        const ws = workspaceSetupMod();
        const opts = typeof m.visibility === "string" || typeof m.repoSystem === "string"
          ? { ...(typeof m.visibility === "string" ? { visibility: ws.normalizeRepoVisibility(m.visibility) } : {}), ...(typeof m.repoSystem === "string" ? { repoSystem: ws.normalizeRepoSystem(m.repoSystem) } : {}), remoteUrl: ws.sanitizeRemoteUrl(m.remoteUrl) }
          : undefined;
        return void vscode.commands.executeCommand("entomatical.setUpWorkspace", opts);
      },
      cardLayout: async (m) => { if (!board) return; await workspaceMemo?.update(CARD_LAYOUT_KEY, cardLayoutMod().changeCardLayout(workspaceMemo.get(CARD_LAYOUT_KEY), m.change, (id) => this.cardRevState.has(id))); this.repost(); },
      chooseTheme: () => void vscode.commands.executeCommand("entomatical.chooseTheme"),
      reloadWindow: () => void vscode.commands.executeCommand("workbench.action.reloadWindow"),
      searchCards: (m) => this.openSearch(webview, m),
      searchState: (m) => this.syncSearch(webview, m),
      searchClose: () => { if (this.search?.webview === webview) this.search.box.hide(); },
      openSettings: (m) => {
        if (typeof m.feature === "string") void vscode.commands.executeCommand("entomatical.featureSettings", { entomaticalFeatureSettings: m.feature });
        else if (typeof m.topic === "string" && /^[\w.-]+$/.test(m.topic)) void vscode.commands.executeCommand("workbench.action.openSettings", `entomatical.${m.topic}`);
        else void vscode.commands.executeCommand("entomatical.openSettings");
      },
      requestFullState: () => { resetShareRev(); this.sendFullTo(share); },
      loadHandoff: async () => {
        if (!board) return;
        let file: string | undefined;
        try { file = await pickHandoff(board.repo); } catch (e) { showErr(e, "Load handoff failed: "); return; }
        if (!file) return;
        try { void webview.postMessage({ insertPrompt: handoffsMod().handoffPrompt(file, fs.readFileSync(file, "utf8"), board.repo) }); }
        catch (e) { showErr(e, `Load handoff could not read ${file}: `); }
      },
      changePromptTemplate: async (m) => {
        try { const id = await savePromptTemplate(m); post(); void webview.postMessage({ promptTemplateResult: { id } }); }
        catch (e) { void webview.postMessage({ promptTemplateResult: { error: errMsg(e) } }); }
      },
      boardTheme: async (m) => {
        try { const result = await handleBoardTheme(m); if (m.action === "save" || m.action === "restore") post(); void webview.postMessage({ boardThemeResult: { request: m.request, action: m.action, ...result } }); }
        catch (e) { void webview.postMessage({ boardThemeResult: { request: m.request, action: m.action, error: errMsg(e) } }); }
      },
      promptButton: async (m) => {
        const pb = promptButtonsMod(), kind = pb.promptKind(m.kind), chosen = () => boardPromptTemplates().find((entry) => entry.id === m.kind && entry.enabled);
        let template = chosen();
        if (!board || !template) return;
        const draft = typeof m.draft === "string" ? m.draft : "", previous = typeof m.previous === "string" ? m.previous : draft;
        const subjObj = m.subject as { text?: unknown } | undefined;
        const subjectFromBox: import("./prompt-buttons").Subject | undefined = subjObj && typeof subjObj.text === "string" ? subjObj as import("./prompt-buttons").Subject : draft.trim() ? { text: draft.trim() } : undefined;
        const selection = { templateId: template.id, requestId: m.requestId, previous };
        if (!kind) {
          void webview.postMessage({ builtPrompt: { ...selection, name: template.name, personal: true, subject: subjectFromBox,
            first: template.prompt.split(/\r\n?|\n/).find((l) => l.trim()), text: pb.fillPromptTemplate(template.prompt, subjectFromBox?.text ?? ""), parts: [] } });
          return;
        }
        try {
          const ctx = { repo: board.repo, dir: board.dir, tasks: board.tasks, cli: path.join(os.homedir(), ".entomatical", "board.js") };
          const subject = subjectFromBox ?? await pickPromptSubject(kind, template.name, pb.subjectChoices(ctx, kind));
          template = chosen();
          if (!subject?.text.trim() || !template) return;
          const started = Date.now(), built = pb.buildPrompt(ctx, kind, subject, template);
          const check = cfg().get<boolean>("prompts.checkLeads", true) ? pb.leadCheck(ctx, kind, subject) : undefined;
          if (check) {
            const sure = built.parts.filter((p) => !p.guess), token = cryptoMod().randomUUID();
            void webview.postMessage({ builtPrompt: { ...built, ...selection, parts: sure, text: pb.promptText(built.instruction, sure), ms: Date.now() - started, checking: { token, by: pb.leadCheckModel().name } } });
            void checkPromptLeads(board, webview, token, check, built.parts.filter((p) => p.guess), m.account);
          } else void webview.postMessage({ builtPrompt: { ...built, ...selection, ms: Date.now() - started } });
        } catch (e) { showErr(e, `Entomatical: could not write the ${kind} prompt: `); }
      },
      attach: (m) => earlyHandlers.attachData(m),
      attachData: async (m) => {
        if (!board || typeof m.target !== "string") return;
        try {
          const att = attachmentsMod();
          const { files, notes } = m.type === "attach"
            ? { files: ((await vscode.window.showOpenDialog({ canSelectMany: true, canSelectFiles: true, canSelectFolders: false, openLabel: "Attach", title: "Attach files to the prompt", defaultUri: vscode.Uri.file(board.repo) })) ?? []).map((u) => u.fsPath), notes: [] as string[] }
            : att.saveAttachments(board.dir, m.files, m.tooLarge);
          if (notes.length) void vscode.window.showWarningMessage(`Entomatical: ${notes.join(" ")}`);
          if (files.length) {
            const targetId = m.target === "new" ? "" : m.target.replace(/^(?:follow[-_]?up|card|task):/i, "");
            const rawText = att.attachmentText(files);
            const attachedText = (targetId ? board.get(targetId) : undefined)?.provider === "codex" ? att.translateAttachmentText(rawText, (p) => codexMod().toCodexPath(p)) : rawText;
            void webview.postMessage({ attached: { target: m.target, text: attachedText } });
          }
        } catch (e) { showErr(e, "Entomatical: could not attach: "); }
      },
      terminalAttach: (m) => earlyHandlers.terminalInput(m),
      terminalResize: (m) => earlyHandlers.terminalInput(m),
      terminalInput: (m) => {
        if (!terminals || typeof m.id !== "string" || !board?.get(m.id)) return;
        try {
          if (m.type === "terminalAttach") { share.terminalDirty.delete(m.id); void webview.postMessage({ type: "terminalState", ...(terminals.attach(m.id) ?? { id: m.id, state: "unavailable" }) }); }
          else if (typeof m.generation === "string") {
            if (m.type === "terminalInput" && typeof m.data === "string") terminals.input(m.id, m.generation, m.data, m.user !== false); // user: false = xterm's own reply to a terminal query, not the user (F89)
            else if (m.type === "terminalResize" && typeof m.cols === "number" && typeof m.rows === "number" && Number.isInteger(m.cols) && Number.isInteger(m.rows)) terminals.resize(m.id, m.generation, m.cols, m.rows);
          }
        } catch (e) {
          if (m.type === "terminalAttach") void webview.postMessage({ type: "terminalState", id: m.id, state: "unavailable", error: errMsg(e) });
          else showErr(e, "Entomatical terminal: ");
        }
      },
      syncModels: async (m) => {
        const provider = m.provider as ModelProvider;
        if (!["claude", "codex", "grok", "antigravity"].includes(provider)) return;
        try {
          const rep = await modelSyncMod().syncModelsReport(provider, state);
          (rep.status === "failed" ? vscode.window.showErrorMessage : rep.status === "partial" || rep.status === "signed-out" || rep.status === "no-profiles" ? vscode.window.showWarningMessage : vscode.window.showInformationMessage)(rep.message);
        } catch (e) { showErr(e); }
        this.bumpCatalog(); board?.refresh(); post();
      },
      dictate: async (m) => { if (board) await dictateDirect(board, webview, m).catch((e) => showErr(e)); },
      dictateCancel: () => { if (dictation?.owner === webview) void endDictation(); },
      hydrateCard: (m) => { if (typeof m.id === "string" && this.hydrateCard(m.id)) post(); },
      ready: (m) => {
        if (typeof m.sel === "string" && m.sel) this.hydrateCard(m.sel);
        this.readyWebviews.add(webview);
        const pending = this.pendingSettings;
        if (pending && (pending.target === webview || (pending.target === "sidebar" && this.view?.webview === webview))) { this.pendingSettings = undefined; void webview.postMessage({ boardAction: pending.action }); }
        focusGuard?.setWebview?.(boardKey, { visible: host.visible !== false, composeOpen: m.composeOpen === true });
        abortHelpers();
        if (this.search?.webview === webview) void webview.postMessage({ boardSearch: { query: this.search.box.value } });
        resetShareRev();
        if (m.planSetupOpen === true) void vscode.window.showInformationMessage(readSetting("boardVisibility.runPlan") === false
          ? "Plan setup closed on reload. Restore Run a plan… in Customize board to choose the plan again."
          : "Plan setup closed on reload. Use “Run a plan…” to choose the plan again.");
        post();
      },
      contextSource: async (m) => {
        try {
          if (m.source === "asana") await vscode.commands.executeCommand("entomatical.asanaProject");
          else if (m.source === "obsidian") await vscode.commands.executeCommand("entomatical.obsidianFolder");
          else if (m.source === "github" || m.source === "none") { await cfg("entomatical", wsScope()).update("contextSource", m.source, vscode.ConfigurationTarget.Workspace); if (m.source === "github" && board) void refreshGithub(board.repo); }
          else await vscode.commands.executeCommand("entomatical.contextSource");
        } catch (e) { showErr(e); }
        post();
      },
      githubRefresh: async () => { if (board) await refreshGithub(board.repo).catch((e) => showErr(e)); post(); },
      openExternalUrl: (m) => { const u = safeHttpUrl(m.url, true); if (u) void vscode.env.openExternal(vscode.Uri.parse(u)); },
      prRefresh: async (m) => {
        if (board) {
          const stateOpt = m.state === "closed" || m.state === "merged" || m.state === "all" ? m.state : m.state === "open" ? "open" : undefined;
          await refreshPrBoard(board.repo, { ...(stateOpt ? { state: stateOpt } : {}), ...(typeof m.search === "string" ? { search: m.search } : {}) }).catch((e) => showErr(e));
          if (m.includeCards === true) void refreshLinkedPrs(board, true);
        }
        post();
      },
      prRefreshCard: async (m) => { await handlePrCardAction(m, async (_t, pb, num) => { await pb.refreshPrStatus(board!.repo, num).catch((e) => showErr(e)); }); post(); },
      prPreview: async (m) => {
        if (!board || typeof m.id !== "string") return;
        const task = board.get(m.id), pb = ensurePrBoard(undefined, board.repo);
        if (!pb || !task) return;
        const reqField = m.request !== undefined ? { request: m.request } : {};
        try {
          const base = typeof m.base === "string" && m.base.trim() ? m.base.trim() : undefined;
          void webview.postMessage({ prPreview: { taskId: task.id, ...reqField, preview: await pb.previewPr(board.repo, prTaskInput(board, task), { base }) } });
        } catch (e) { void webview.postMessage({ prPreview: { taskId: task.id, ...reqField, error: errMsg(e) } }); }
      },
      prSubmitCreate: async (m) => {
        if (board && typeof m.id === "string") {
          const task = board.get(m.id), pb = ensurePrBoard(undefined, board.repo);
          if (pb && task) {
            try {
              const title = typeof m.title === "string" ? m.title.trim() : "", body = typeof m.body === "string" ? m.body : "";
              const base = typeof m.base === "string" && m.base.trim() ? m.base.trim() : undefined, draft = m.draft === true, push = m.push === true;
              const head = (typeof m.head === "string" && m.head.trim()) || task.branch || "", remote = pb.viewState().repo?.remote || task.pullRequestRemote || "origin";
              const created = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Entomatical: ${push ? "pushing branch and " : ""}creating PR for "${task.title}"` },
                () => pb.createPr(board.repo, { head, base, title, body, draft, push, gitCwd: task.worktree || board.repo, remote }));
              await finishCreatedPr(board, board.get(task.id), task.title, created, { title, head, remote, ...(base ? { base } : {}) }, (prNum) => {
                if (prNum) void pb.refreshPrStatus(board.repo, prNum).catch(() => undefined);
                void webview.postMessage({ prCreated: { taskId: task.id, url: created.url, number: prNum, host: created.host } });
              });
            } catch (e) {
              const msg = errMsg(e);
              void webview.postMessage({ prCreateError: { taskId: task.id, error: msg } });
              void vscode.window.showErrorMessage(`Entomatical: ${msg}`);
            }
          }
        }
        post();
      },
      prPush: async (m) => { if (board && typeof m.id === "string") { const t = board.get(m.id); if (t) await report(pushCardToPr(board, t)); } post(); },
      prPullComments: async (m) => handlePrCardAction(m, async (task, pb, num) => {
        try {
          const { context } = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Entomatical: loading PR #${num} comments` }, () => pb.fetchContext(board!.repo, num, "comments"));
          void webview.postMessage({ prCommentsLoaded: { taskId: task.id, number: num, text: context } });
        } catch (e) { showErr(e); }
      }),
      prSendComments: async (m) => {
        if (board && typeof m.id === "string" && typeof m.text === "string" && m.text.trim()) {
          const task = board.get(m.id);
          if (task) {
            try { await askCard(board, task, m.text.trim()); void webview.postMessage({ prCommentsSent: { taskId: task.id } }); }
            catch (e) { const msg = errMsg(e); void webview.postMessage({ prCommentsError: { taskId: task.id, error: msg } }); void vscode.window.showErrorMessage(`Entomatical: could not send PR comments to "${task.title}": ${msg}`); }
          }
        }
        post();
      },
      prMerge: async (m) => { if (board && typeof m.id === "string") { const t = board.get(m.id); if (t) await report(mergeCardPrFlow(board, t)); } post(); },
      prCreateCard: async (m) => {
        if (board && typeof m.number === "number" && Number.isInteger(m.number) && m.number > 0) {
          try { const createdId = await createCardFromPrFlow(board, m.number, m.mode === "review" ? "review" : "work"); if (createdId) void webview.postMessage({ prCardCreated: { taskId: createdId, number: m.number } }); }
          catch (e) { showErr(e); }
        }
        post();
      },
      setActionPick: async (m) => {
        try {
          const ap = actionPicksMod();
          if (state && typeof state.update === "function") actionPicks = await ap.saveActionPick(state, m.action, m.pick);
          else { const { action, pick } = ap.cleanPick(m.action, m.pick); const next = { ...actionPicks }; if (pick) next[action] = pick; else delete next[action]; actionPicks = next; }
        } catch (e) { showErr(e); }
        post();
      },
      cancelHelper: (m) => helpers.get(String(m.requestId))?.abort(),
      showHelper: (m) => { if (typeof m.requestId === "string") helperTabs?.show(m.requestId); },
      helperDecision: (m) => {
        try { const file = typeof m.requestId === "string" ? receipts.get(m.requestId)?.file : undefined; if (file && (m.action === "apply" || m.action === "keep" || m.action === "restore")) helperReceiptMod().recordDecision(file, m.action); }
        catch (e) { console.error("Entomatical: helperDecision", errMsg(e)); }
      },
      showDiff: async (m) => {
        if (typeof m.before !== "string" || typeof m.after !== "string") return;
        try {
          ensureReadOnlyDocs();
          const { readOnlyUri } = readonlyDocsMod();
          await vscode.commands.executeCommand("vscode.diff", readOnlyUri("your draft.md", m.before), readOnlyUri("proposal.md", m.after), typeof m.title === "string" ? m.title : "Your draft ↔ proposal", { preview: true });
        } catch (e) { showErr(e); }
      },
      refine: async (m) => {
        if (!board || typeof m.requestId !== "string" || helpers.has(m.requestId)) return;
        const reqId = m.requestId, target = "new";
        let tab: ReturnType<HelperTabs["start"]> | undefined, abortedByUser = false;
        try {
          await runTimedHelper({ timeoutMs: 600_000, onController: (c) => helpers.set(reqId, c) }, async (signal, isTimedOut) => {
            const { policy, error } = resolveHelperPolicy(board, "refine", m.account);
            const detail = !policy ? String(m.account ?? "") : isAcpProvider(policy.provider) ? `Uses the agent's default model · ${policy.account}` : `${policy.model} · ${policy.effort} effort · ${policy.account}`;
            const ctrl = helpers.get(reqId)!;
            tab = tabs().start(`${boardKey}:new:refine`, { requestId: reqId, kind: "refine", target, detail, cancel: () => ctrl.abort(),
              title: helperTabMod().helperTitle("refine"), draft: typeof m.draft === "string" ? m.draft : "", answers: typeof m.answers === "string" ? m.answers : "" }, boardKey);
            try {
              if (!policy) throw error;
              const { model, effort } = policy;
              tab.line(`Model: ${policy.source}.`);
              const { configDir, via, fallback } = helperRoute(board, policy.account, policy.provider);
              const context = refineContextMod().refinementContext(board.repo);
              tab.line(`Project context gathered (${context.length} characters).`);
              const boxText = typeof m.draft === "string" ? m.draft : "", handoff = handoffsMod().detectHandoff(boxText);
              if (handoff) { tab.line(`Handoff detected: writing a task prompt from ${handoff.name} (${handoff.path}).`); void webview.postMessage({ refinementMode: { requestId: reqId, target, handoff: handoff.name } }); }
              const inventory = await jobsMod().projectInventoryAsync(board.repo), draftText = handoff ? handoff.draft : boxText;
              const lintMod = promptLintMod(), instructionLint = lintMod.lintInstructionFiles(board.repo);
              for (const f of [...lintMod.lintText(handoff ? handoff.text : draftText, inventory), ...instructionLint]) tab.line(`Check the draft: ${f.message} (${f.text})`);
              pruneHelpers(board.dir);
              const dir = refineDir(board.dir, reqId);
              fs.mkdirSync(path.dirname(dir), { recursive: true }); fs.mkdirSync(dir);
              const result = await textActionsMod().generateText(dir, "refine", draftText, configDir, model,
                typeof m.answers === "string" ? m.answers : "", signal, effort, via, fallback, context, tab,
                executorLine(board, m), handoff ? { path: handoff.path, text: handoff.text } : undefined);
              if (result.note) { useFallbackAccount(result.configDir ?? "", configDir, result.note); tab.line(result.note); }
              if (result.receipt) rememberReceipt(reqId, { kind: "refine", file: result.receipt });
              const lint = result.value.kind === "revision" ? [...lintMod.lintProposal(handoff ? handoff.text : draftText, result.value.revision, inventory), ...instructionLint] : instructionLint;
              const ht = helperTabMod(), view = ht.refineView(result.value), used = ht.usageNote(result.usage);
              tab.finish({ ...view, notes: [...(handoff ? [`Task prompt for a new session, from the handoff ${handoff.path}.`] : []), ...lint.map((f) => `Check: ${f.message} (${f.text})`), ...view.notes, ...(used ? [used] : [])] }, result.model);
              void webview.postMessage({ refinement: { requestId: reqId, target, original: m.draft, ...result.value, lint, model: result.model, effort, ...(handoff ? { handoff: handoff.name } : {}) } });
            } catch (e) { abortedByUser = signal.aborted && !isTimedOut(); if (isTimedOut()) throw new Error("Stopped after ten minutes without an answer."); throw e; }
          });
        } catch (e) { const message = errMsg(e); tab?.fail(message, abortedByUser); void webview.postMessage({ refinement: { requestId: reqId, target, error: message } }); }
        finally { helpers.delete(reqId); }
      },
      longHorizonResume: async (m) => { if (longHorizonEnabled()) await vscode.env.clipboard.writeText(longHorizonMod().horizonResumeCommand(m.live === true)); },
      longHorizonLocal: async (m) => {
        const requestId = typeof m.requestId === "string" ? m.requestId : undefined;
        if (!longHorizonEnabled()) return sendSaved(requestId, "local", false);
        try {
          await longHorizonMod().saveHorizonCheck(m.kind, m.values, m.preview, requestId);
          sendSaved(requestId, "local", true);
          void vscode.window.showInformationMessage("Long Horizon check saved. Preview the research queue to compare results. No worker started.");
        } catch { sendSaved(requestId, "local", false); void vscode.window.showErrorMessage("Could not save the local check. Check the numbers and inbox permissions."); }
      },
      longHorizon: async (m) => {
        const requestId = typeof m.requestId === "string" ? m.requestId : undefined;
        if (!longHorizonEnabled() || typeof m.prompt !== "string" || !m.prompt.trim() || !requestId) return;
        try { void webview.postMessage({ type: "longHorizonPreview", requestId, ...(await longHorizonMod().longHorizonPlan(m.prompt, m.selection as Record<string, unknown> | undefined)) }); }
        catch { void webview.postMessage({ type: "longHorizonPreview", requestId, invalidClass: true }); void vscode.window.showErrorMessage("Long Horizon class unavailable. Reopen the preview."); }
      },
      longHorizonQueue: async (m) => {
        const requestId = typeof m.requestId === "string" ? m.requestId : undefined;
        if (!longHorizonEnabled() || typeof m.prompt !== "string" || !m.prompt.trim() || !requestId || typeof m.question !== "string" || !m.question.trim() || m.question.length > 600) return sendSaved(requestId, "queue", false);
        try {
          await longHorizonMod().queueLongHorizon(m.prompt, m.question.trim(), m.selection as Record<string, unknown> | undefined, requestId);
          sendSaved(requestId, "queue", true);
          void vscode.window.showInformationMessage("Long Horizon question queued locally. No worker started.");
        } catch { sendSaved(requestId, "queue", false); void vscode.window.showErrorMessage("Could not queue the research question. Check access to the LongHoriZen inbox and try again."); }
      },
    };
    const presetMsg = async (m: Record<string, unknown>) => {
      if (!selectedPlan || m.selectionId !== selectionId) return;
      const stored = state.get<unknown>("planSetupPresets", []);
      const presets: PlanPreset[] = Array.isArray(stored)
        ? stored.filter((p): p is PlanPreset => !!p && typeof p === "object" && !Array.isArray(p) && typeof (p as PlanPreset).id === "string" && typeof (p as PlanPreset).name === "string").map((p) => ({ ...p })) : [];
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
    };
    const planHandlers: Record<string, (m: Record<string, unknown>) => unknown> = {
      cancelPlan: () => { selectedPlan = undefined; selectionId = ""; preview = undefined; },
      runPlan: async (m) => {
        const picked = await selectPlan(board, m);
        if (picked) { selectedPlan = picked; selectionId = cryptoMod().randomUUID(); preview = undefined; void webview.postMessage({ selectedPlan: { selectionId, label: picked.label, file: picked.file.rel, raw: picked.raw } }); }
      },
      getPlanPresets: presetMsg, savePlanPreset: presetMsg, renamePlanPreset: presetMsg, deletePlanPreset: presetMsg,
      savePlanAs: async (m) => {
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
      },
      previewSelectedPlan: (m) => {
        if (!board || !selectedPlan || m.selectionId !== selectionId || !Number.isSafeInteger(m.revision)) return;
        const revision = m.revision as number, checked = previewSelectedPlan(board, selectedPlan, m.draft);
        preview = "errors" in checked ? undefined : { revision, draft: JSON.stringify(m.draft), fingerprint: checked.fingerprint, approval: checked.approval };
        void webview.postMessage({
          planValidation: {
            selectionId, revision,
            ...("errors" in checked ? { errors: checked.errors } : {
              errors: [], plan: checked.plan, cards: checked.cards, catalogue: checked.catalogue, judgePermission: checked.judgePermission,
              ...(checked.approval ? { approval: { id: checked.approval.id, hash: checked.approval.hash, sources: Object.keys(checked.approval.manifest?.sources ?? {}),
                target: checked.approval.manifest?.governance?.target, execution: checked.plan.execution, reusable: checked.plan.reusable, lines: planMod().planPreview(checked.plan, checked.cards, checked.catalogue) } } : {}),
            }),
          },
        });
      },
      startSelectedPlan: async (m) => {
        if (startingPlan) return;
        startingPlan = true;
        try {
          if (!board || !selectedPlan) throw new Error("Choose a plan again before running it.");
          if (partialPlan?.sourceHash === selectedPlan.hash && partialPlan.ids.some((id) => board.get(id))) throw new Error(`A previous start created cards ${partialPlan.ids.join(", ")}. Inspect that run before trying again.`);
          if (m.selectionId !== selectionId || !preview || m.revision !== preview.revision || JSON.stringify(m.draft) !== preview.draft) throw new Error("The plan settings changed. Review the updated preview before running.");
          const isV2 = (selectedPlan.raw as { v?: unknown } | null)?.v === 2;
          if (isV2 && (!preview.approval || m.approvalId !== preview.approval.id || m.manifestHash !== preview.approval.hash)) { preview = undefined; throw new Error("The approved effective manifest does not match the current preview. Review the updated preview before running."); }
          const checked = previewSelectedPlan(board, selectedPlan, m.draft);
          if ("errors" in checked) throw new Error((checked.errors ?? []).join("\n"));
          if (checked.fingerprint !== preview.fingerprint || (isV2 && (!checked.approval || checked.approval.hash !== preview.approval?.hash))) { preview = undefined; throw new Error("The plan, accounts, checks or board state changed. Review the updated preview before running."); }
          const picked = selectedPlan, approval = isV2 ? preview.approval : undefined, before = new Set(board.tasks.map((t) => t.id));
          try {
            const { card, steps, reused } = await board.runPlan(checked.raw, picked.file.file, checked.vars, approval, { sourceHash: picked.hash, configHash: checked.configHash });
            selectedPlan = undefined; preview = undefined;
            void webview.postMessage({ planStarted: true });
            const planner = picked.card ? board.get(picked.card) : undefined;
            if (planner?.planHelp && planner.status === "queued" && !planner.sessionId) {
              try { board.update(planner, { status: "done", planHelp: { ...planner.planHelp, ran: card.id } }); } catch (e) { console.error("Entomatical: the planning card stays in Queued", errMsg(e)); }
            }
            void vscode.window.showInformationMessage(reused ? `Entomatical: using existing plan card ${card.id} (${card.title}).` : `Entomatical: "${card.title}" made ${steps.length} step card${steps.length === 1 ? "" : "s"}; ${steps.filter((t) => !!t.sessionId).length} started.`);
          } catch (e) {
            const created = board.tasks.filter((t) => !before.has(t.id)), root = created.find((t) => t.planRun?.sourceHash === picked.hash && t.planRun.configHash === checked.configHash);
            if (root?.planRun?.setupState === "prepared") throw new Error(`Plan ${root.id} kept its assignments. ${root.launchError ?? String(e)}`);
            const ids = root ? created.filter((t) => t.id === root.id || t.openedBy === root.id).map((t) => t.id) : [];
            if (ids.length) { partialPlan = { sourceHash: picked.hash, ids }; throw new Error(`Start did not finish; cards ${ids.join(", ")} were created. Inspect them before retrying. ${errMsg(e)}`); }
            throw e;
          }
        } finally { startingPlan = false; void webview.postMessage({ planReady: true }); }
      },
    };
    subs.push(webview.onDidReceiveMessage(async (m) => {
      const type = String(m.type ?? "");
      if (startingPlan && (type === "cancelPlan" || type === "runPlan" || type === "loadHandoff")) return;
      if (type in earlyHandlers) { await earlyHandlers[type](m); return; }
      try {
        if (type in planHandlers) { await planHandlers[type](m); return; }
        let createdNotified = false;
        const onCreated = type === "create" && m.createId ? (id: string) => { createdNotified = true; void webview.postMessage({ created: m.createId, task: id }); post(); } : undefined;
        const outcome = await handle(board, m, board ? (id) => recordProvenance(board, m, id, receipts) : undefined, false, boardKey, onCreated);
        if (type === "create" && m.createId && !createdNotified) {
          if (!outcome) throw new Error("The board is unavailable.");
          void webview.postMessage({ created: m.createId, task: outcome });
        }
        if (type === "accountUse") void webview.postMessage({ accountActionComplete: true });
      } catch (e) {
        void webview.postMessage({ failed: m, ...(e instanceof CreateContextError ? { createContextIssue: e.field } : {}) });
        showErr(e);
      }
      if (!READ_ONLY_WEBVIEW_MESSAGES.has(type)) post();
      if (type === "finish") void webview.postMessage({ finishActionComplete: m.id });
    }));
    return share;
  }
}

/** Read-only webview actions that do not mutate board state and should never trigger a full boardMessage() rebuild. */
const READ_ONLY_WEBVIEW_MESSAGES = new Set([
  "open", "changes", "report", "editPlan", "openCheckLog", "openReview", "openPullRequest", "viewTranscript",
  "showErrorLog", "accountSettings", "exportRun", "archivedReport", "openSettings",
  "chooseTheme", "editPromptTemplates", "editBoardThemes",
]);

const maxRunning = () => count(cfg().get<number>("maxRunning", 0), 0);
const maxRunningIncludeSubtasks = () => cfg().get<boolean>("maxRunning.includeSubtasks", false) === true;
const count = (v: unknown, fallback: number) => Number.isSafeInteger(v) && (v as number) >= 0 ? v as number : fallback;
function queueWait(board: Board, t: import("./board").Task) {
  if (t.status !== "queued" || t.sessionId) return undefined;
  if (t.held && t.launchError) return t.startRetryAt ? "Waiting to retry the launch" : "Use Start to retry the launch";
  return t.held || t.openedBy || t.dependsOn?.length ? board.startWait(t) : undefined;
}
const dispatching = new WeakSet<Board>(), pendingDispatch = new WeakSet<Board>(), disposedBoards = new WeakSet<Board>();
const retryTimers = new WeakMap<Board, NodeJS.Timeout>(), boardTimers = new WeakMap<Board, Set<NodeJS.Timeout>>();

function scheduleBoardTimer(board: Board, fn: () => void, ms = 0): NodeJS.Timeout | undefined {
  if (disposedBoards.has(board)) return undefined;
  let set = boardTimers.get(board);
  if (!set) boardTimers.set(board, set = new Set());
  const timer = setTimeout(() => { set!.delete(timer); if (!disposedBoards.has(board)) fn(); }, ms);
  timer.unref?.(); set.add(timer);
  return timer;
}

function disposeBoardLifecycle(board: Board) {
  disposedBoards.add(board); pendingDispatch.delete(board);
  const retry = retryTimers.get(board);
  if (retry) { clearTimeout(retry); retryTimers.delete(board); }
  const set = boardTimers.get(board);
  if (set) { for (const t of set) clearTimeout(t); set.clear(); boardTimers.delete(board); }
  windowBoards.delete(board);
}

async function startHeld(board: Board) {
  if (disposedBoards.has(board)) return;
  if (dispatching.has(board)) { pendingDispatch.add(board); return; }
  if (!board.isOwner()) return;
  dispatching.add(board);
  let nextRetry = Infinity;
  try {
    do {
      pendingDispatch.delete(board);
      const existingRetry = retryTimers.get(board);
      if (existingRetry) { clearTimeout(existingRetry); retryTimers.delete(board); }
      nextRetry = Infinity;
      for (const t of queueMod().toStart(board.tasks, 0)) {
        if (disposedBoards.has(board) || !board.isOwner()) break;
        const task = board.get(t.id);
        if (!task || (focusProtected() && !isSilentCardStart(board, task))) continue;
        const r = await board.dispatchHeld(task, () => handle(board, { type: "start", id: task.id, automatic: true }, undefined, true));
        if (r.state === "retry") nextRetry = Math.min(nextRetry, r.at);
        if (r.state === "failed") void vscode.window.showErrorMessage(`Entomatical: "${task.title}" could not start: ${r.error}`);
        if (r.state === "result-error") void vscode.window.showErrorMessage(`Entomatical: ${r.error}`);
      }
    } while (pendingDispatch.has(board) && !disposedBoards.has(board) && board.isOwner());
  } catch (e) { console.error("Entomatical: startHeld", errMsg(e)); }
  finally {
    dispatching.delete(board); pendingDispatch.delete(board);
    if (!disposedBoards.has(board) && Number.isFinite(nextRetry)) {
      const timer = setTimeout(() => { retryTimers.delete(board); if (!disposedBoards.has(board)) void startHeld(board).catch((e) => console.error("Entomatical: startHeld", errMsg(e))); }, Math.max(0, nextRetry - Date.now()));
      timer.unref(); retryTimers.set(board, timer);
    }
  }
}

function isSilentCardStart(board: Board, task: Task): boolean {
  if (task.provider === "grok" || task.provider === "antigravity") {
    if (board.startsInProviderPanel?.(task)) return false;
    if (task.provider === "antigravity" && !task.cardTerminal && !task.orchestrator && !task.openedBy && !task.workflow && !task.battle) return false;
    if (task.provider === "grok" && task.launchIn === "terminal" && !task.cardTerminal && !task.cardTerminalStarted &&
      !task.providerPanel && !task.sessionId && !task.headless && !task.orchestrator && !task.openedBy && !task.workflow && !task.battle) return false;
    return true;
  }
  return !!task.cardTerminal;
}

interface NewCard {
  title: string; prompt: string; account: string; parentId: string; model: string; effort: string; completion: import("./board").Task["completion"];
  step: Parameters<Board["add"]>[7] & object; name?: boolean; asana?: AsanaSelection; obsidian?: string; githubContext?: string; start?: "auto" | "manual";
}
let personalProfiles = "";
const profileFiles = (board: Board) => ({ workspace: path.join(board.repo, "workflows", PROFILE_FILE), ...(personalProfiles ? { personal: personalProfiles } : {}) });
type ProfileViewResult = { errors: string[]; entries: { ref: string; scope: string; name: string; revision: number; blocked: Record<string, string>; lists: Record<string, string[]> }[] } | undefined;
const profileViewCache = new WeakMap<Board, { key: string; value: ProfileViewResult }>();
function invalidateProfileViewCache(board?: Board) { if (board) profileViewCache.delete(board); }
const statStamp = (file: string) => tryOr(() => { const st = fs.statSync(file); return `${st.size}:${st.mtimeMs}:${st.ctimeMs}`; }, "missing");
function profileViewKey(board: Board, files: Record<string, string>): string {
  const parts: string[] = [
    personalProfiles, String(!!board.strictProbe), Object.keys(board.strictRoutes ?? {}).sort().join(","),
    ...Object.entries(files).map(([k, f]) => `${k}=${f}:${statStamp(f)}`),
    ...[[".mcp.json"], [".claude", "settings.json"], [".claude", "settings.local.json"], [".codex", "config.toml"], [".grok", "config.toml"]]
      .map((segs) => statStamp(path.join(board.repo, ...segs))),
  ];
  const home = os.homedir();
  for (const a of board.accountList()) {
    const p = a.provider ?? "claude", dir = a.configDir ?? "";
    parts.push(`acct:${a.name}\0${p}\0${dir}`);
    if (p === "claude") {
      const base = dir || path.join(home, ".claude");
      parts.push(statStamp(path.join(base, "settings.json")), statStamp(dir ? path.join(base, ".claude.json") : path.join(home, ".claude.json")),
        statStamp(path.join(base, "plugins", "installed_plugins.json")), statStamp(path.join(base, "skills")));
    } else if (p === "grok") parts.push(statStamp(path.join(dir || path.join(home, ".grok"), "config.toml")));
    else if (p === "codex") parts.push(statStamp(path.join(dir || codexMod().CODEX_DIR || process.env.CODEX_HOME || path.join(home, ".codex"), "config.toml")));
    else if (p === "antigravity") parts.push(statStamp(path.join(home, ".gemini", "config", "config.json")), statStamp(path.join(home, ".gemini", "config", "mcp_config.json")));
  }
  return parts.join("|");
}
function profileView(board: Board): ProfileViewResult {
  if (!board.repo) return undefined;
  const files = profileFiles(board), key = profileViewKey(board, files), hit = profileViewCache.get(board);
  if (hit?.key === key) return hit.value;
  if (!Object.values(files).some((f) => fs.existsSync(f))) { profileViewCache.set(board, { key, value: undefined }); return undefined; }
  const prof = profilesMod(), { entries, errors } = prof.catalog(files);
  const value: ProfileViewResult = { errors, entries: entries.filter((e) => !e.archived).map((e) => {
    let pinned: ReturnType<typeof prof.pin> | undefined, error = "";
    try { pinned = prof.pin(files, e.ref); } catch (x) { error = errMsg(x); }
    const blocked: Record<string, string> = {}, lists: Record<string, string[]> = {};
    for (const a of board.accountList()) {
      const c = error ? { text: error } : board.profileCheck({ id: "preview", title: "", prompt: "", status: "queued", account: a.name, provider: a.provider, configDir: a.configDir ?? "", profile: pinned } as import("./board").Task);
      blocked[a.name] = c ? (c.reasons ? [...c.reasons.map((r) => r.text), ...(c.notes ?? []).map((n) => n.text)].join("; ") + "." : c.text) : "";
      const full = [...(c?.reasons ?? []).filter((r) => r.items).map((r) => `${r.code === "inventory-unknown" ? "Cannot see" : "Would also inherit"}: ${r.items!.join(", ")}.`), ...(c?.notes ?? []).map((n) => `${n.text}.`)];
      if (full.length) lists[a.name] = full;
    }
    return { ref: e.ref, scope: e.scope, name: e.name, revision: e.revision, blocked, lists };
  }) };
  profileViewCache.set(board, { key, value });
  return value;
}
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
async function addCard(board: Board, c: NewCard, recordPrompt?: (id: string) => void, onCreated?: (id: string) => void, beforePrepare?: () => Promise<{ context?: string; meta?: Task["github"] }>) {
  const autoStart = c.start === "manual" ? false : cfg().get<boolean>("autoStart", true), planning = !!c.step.planFirst;
  const resolvedAcct = c.account ? board.accountList?.().find((a) => a.name === c.account) : board.resolveAccount?.(undefined, c.model);
  const step = !planning && autoStart && c.name && !resolvedAcct?.provider && !c.step.claudeTitle ? { ...c.step, claudeTitle: true } : c.step;
  const added = board.add(c.title, c.prompt, c.account, c.parentId, c.model, c.effort, c.completion, ...(Object.keys(step).length ? [step] : []));
  recordPrompt?.(added.id);
  const prep = () => (async () => {
    let target = added, card = c;
    if (beforePrepare) {
      const gh = await beforePrepare();
      if (disposedBoards.has(board) || (typeof board.isOwner === "function" && !board.isOwner())) return;
      const live = board.get(added.id);
      if (!live || live.createdAt !== added.createdAt) return;
      if (gh.meta) board.update(live, { github: gh.meta });
      target = live; card = { ...c, step, githubContext: gh.context };
    }
    await prepareAddedCard(board, target, card, autoStart, !!onCreated);
  })().catch((e) => { void vscode.window.showWarningMessage(`Entomatical: card ${added.id} was added but setup did not finish. ${errMsg(e)}`); });
  if (onCreated) { onCreated(added.id); void prep(); return added.id; }
  await prep();
  return added.id;
}

async function prepareAddedCard(board: Board, added: import("./board").Task, c: NewCard, autoStart = c.start === "manual" ? false : vscode.workspace.getConfiguration("entomatical").get<boolean>("autoStart", true), fromUserSubmit = false) {
  // A failed start leaves the card queued with its Start button; throwing would put the text back and invite a duplicate.
  const canContinue = () => !disposedBoards.has(board) && (typeof board.isOwner !== "function" || board.isOwner());
  const currentCard = () => {
    if (!canContinue()) return undefined;
    const cur = board.get(added.id);
    return cur && cur.createdAt === added.createdAt ? cur : undefined;
  };
  const canAutoStart = (cur: Task | undefined): cur is Task =>
    !!cur && cur.status === "queued" && !cur.sessionId && !cur.providerPanel && !cur.cardTerminalStarted && !cur.cancelled && !board.isStarting?.(cur.id);
  const initial = currentCard();
  if (!initial) return;
  const namingTask = { ...initial };
  if (c.githubContext) board.update(initial, { prompt: `${c.githubContext}\n\n${initial.prompt}` });
  // A blocked capability profile: no naming call, no Asana or Obsidian link, no start. The card waits in Queued with its reason.
  const blocked = board.profileProblem?.(initial);
  if (blocked) { void vscode.window.showWarningMessage(`Entomatical: the card was added but not started. ${blocked}`); return; }
  // A Claude task is named by Claude Code itself after its first reply (the user, 3 December 2026, card ca0778): no helper call, and the
  // card follows that title (discover() in board.ts). The other providers do not name their sessions, so a helper names theirs.
  // Their helper runs while the card starts (4 December 2026: the start waited 2 to 6 s for it). The title goes on the card when it
  // comes; Codex puts it on its thread when a turn ends (Board.nameThread). A copy, so the GitHub context above is not what gets named.
  // Plan first (F78, redesigned 8 December 2026): the card is added and never started here, whatever Auto start says. No session of
  // its own will name it, so the Title helper does, on any provider.
  const planning = !!initial.planFirst;
  let deferred = false;
  if (!planning && autoStart && c.name && !initial.provider && !initial.claudeTitle) board.update(initial, { claudeTitle: true });
  const naming = c.name && (planning || (autoStart && initial.provider)) ? autoTitle(board, namingTask, currentActionPicks().title) : undefined;
  // The Asana box (asana-board.ts): after the title, so a new Asana task gets the card's name; before the start, so its context goes in.
  if (c.asana) await naming; // a new Asana task still gets the card's name
  if (c.asana) {
    const liveForAsana = currentCard();
    if (!liveForAsana) return;
    activateAsanaStore();
    await asanaBoardMod().linkAsana(board, liveForAsana, c.asana).catch((e) => vscode.window.showWarningMessage(`Entomatical: the card was added without an Asana task. ${errMsg(e)}`));
  }
  if (c.obsidian) {
    const liveForObsidian = currentCard();
    if (!liveForObsidian) return;
    activateObsidianStore();
    await obsidianBoardMod().linkObsidian(board, liveForObsidian, c.obsidian).catch((e) => vscode.window.showWarningMessage(`Entomatical: the card was added without an Obsidian note. ${errMsg(e)}`));
  }
  if (planning) {
    // The planner writes a plan file for the task in its own tab (planCard); its outcome goes on the card, which then offers Run this
    // plan now. Not awaited: it runs for minutes, and the form was cleared on send.
    const current = currentCard();
    if (current && !current.cancelled) void planCard(board, current).catch((e) => vscode.window.showWarningMessage(`Entomatical: the card was added but its planner did not start. ${errMsg(e)}`));
  }
  // The running limit (F82 / D4): the card waits in Queued and the board starts it when it may (startHeld).
  else if (autoStart) {
    const current = currentCard();
    if (canAutoStart(current)) {
      if (queueMod().waitReason(current, board.tasks, maxRunning(), undefined, maxRunningIncludeSubtasks())) board.update(current, { held: true });
      else {
        const startAdded = () => {
          const live = currentCard();
          if (!canAutoStart(live)) return;
          if (queueMod().waitReason(live, board.tasks, maxRunning(), undefined, maxRunningIncludeSubtasks())) { board.update(live, { held: true }); return; }
          return handle(board, { type: "start", id: live.id, automatic: true }).catch((e) => vscode.window.showErrorMessage(`Entomatical: ${errMsg(e)}`));
        };
        // A task the user just submitted from the composer starts right away (no 2 s typing-grace stall); only background/CLI creates defer behind focusProtected().
        if (!fromUserSubmit && focusProtected() && !isSilentCardStart(board, current)) {
          deferred = true;
          deferWhenFocused(`start:${current.id}`, startAdded);
        } else {
          await handle(board, { type: "start", id: current.id, automatic: true }).catch((e) => vscode.window.showErrorMessage(`Entomatical: ${errMsg(e)}`));
        }
      }
    }
  }
  // A start deferred for focus waits for the composer, which closes only once this returns: do not hold it for the name (up to 45 s).
  if (!deferred && !fromUserSubmit) await naming;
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
// Settings contributes the feature IDs. Board snapshots only need to send the ones the user hid.
const BOARD_VISIBILITY_PREFIX = "entomatical.boardVisibility.";
const boardVisibilityKeys = lazy((): string[] => {
  const { contributes } = require("../package.json") as { contributes: { configuration: { properties?: Record<string, unknown> }[] } };
  return contributes.configuration.flatMap((group) => Object.keys(group.properties ?? {}))
    .filter((key) => key.startsWith(BOARD_VISIBILITY_PREFIX))
    .map((key) => key.slice("entomatical.".length));
});
function boardVisibility(): Record<string, false> {
  const config = vscode.workspace.getConfiguration("entomatical");
  return Object.fromEntries(boardVisibilityKeys().filter((key) => config.get(key) === false)
    .map((key) => [key.slice("boardVisibility.".length), false as const]));
}
async function restoreBoardVisibility(): Promise<void> {
  const config = vscode.workspace.getConfiguration("entomatical", wsScope());
  for (const key of boardVisibilityKeys()) {
    const ins = config.inspect(key);
    if (ins?.globalValue !== undefined) await config.update(key, undefined, vscode.ConfigurationTarget.Global);
    if (ins?.workspaceValue !== undefined) await config.update(key, undefined, vscode.ConfigurationTarget.Workspace);
    if (ins?.workspaceFolderValue !== undefined) await config.update(key, undefined, vscode.ConfigurationTarget.WorkspaceFolder);
  }
}

// F198: right-click context menu Settings destination per board feature. Each entry opens Settings filtered directly to the
// feature's on/off toggle and related settings (`setting`: exact ID or prefix; `query`: extension-scoped search).
const FEATURE_SETTINGS: Record<string, { setting?: string; query?: string }> = {
  dictate: { query: "speech" },
  attach: { setting: "entomatical.boardVisibility.attach" },
  runPlan: { setting: "entomatical.boardVisibility.runPlan" },
  loadHandoff: { setting: "entomatical.boardVisibility.loadHandoff" },
  promptButtons: { query: "prompt template" },
  autoTitle: { setting: "entomatical.boardVisibility.autoTitle" },
  planFirst: { setting: "entomatical.boardVisibility.planFirst" },
  goalMode: { setting: "entomatical.boardVisibility.goalMode" },
  cardTerminal: { query: "cardTerminal" },
  refineDraft: { setting: "entomatical.boardVisibility.refineDraft" },
  contextLinks: { query: "context source" },
  newTask: { setting: "entomatical.newTask.rememberLastUsed" },
  autoStart: { setting: "entomatical.autoStart" },
  bypass: { query: "bypass" },
  openTabs: { setting: "entomatical.openTabs" },
  agentKey: { query: "agent key" },
  providerBadges: { query: "agent badge" },
  usageSummary: { query: "usage meter" },
  dailyUsage: { setting: "entomatical.boardVisibility.dailyUsage" },
  accounts: { query: "usage" },
  theme: { query: "board theme" },
  filters: { query: "filter" },
  statusColors: { setting: "entomatical.statusColors" },
  metaLord: { setting: "entomatical.metaLord" },
  order: { setting: "entomatical.cards.order" },
  "order.queued": { setting: "entomatical.cards.order.queued" },
  "order.running": { setting: "entomatical.cards.order.running" },
  "order.review": { setting: "entomatical.cards.order.review" },
  "order.needs-input": { setting: "entomatical.cards.order.needsYou" },
  "order.done": { setting: "entomatical.cards.order.done" },
  drawerWidth: { setting: "entomatical.appearance.drawerWidth" },
  layout: { setting: "entomatical.appearance" },
  tileSize: { setting: "entomatical.appearance.tileTitleLines" },
  pinCards: { query: "pin mark" },
  ages: { setting: "entomatical.appearance.show.ages" },
  createPr: { query: "pull request" },
  handoffContinue: { setting: "entomatical.boardVisibility.handoffContinue" },
  scheduleReset: { setting: "entomatical.boardVisibility.scheduleReset" },
  finish: { setting: "entomatical.finish" },
  prompts: { query: "Prompts section" },
  activity: { query: "activity strip" },
  reviewEvidence: { setting: "entomatical.boardVisibility.reviewEvidence" },
  cardUsage: { setting: "entomatical.boardVisibility.cardUsage" },
  subagents: { setting: "entomatical.cards.subagents" },
  sessionDetails: { setting: "entomatical.cards.sessionDetails" },
  timeline: { setting: "entomatical.cards.timeline" },
  runReport: { setting: "entomatical.cards.runReport" },
  checkFailure: { setting: "entomatical.cards.checkFailure" },
  blockedProfile: { setting: "entomatical.cards.blockedProfile" },
  planProfileReasons: { setting: "entomatical.cards.planProfileReasons" },
  orchestrator: { setting: "entomatical.orchestrator" },
  delivery: { setting: "entomatical.deliver.everyTurns" },
  vault: { setting: "entomatical.finish.vaults" },
  quiet: { setting: "entomatical.cards.quiet" },
  stale: { setting: "entomatical.cards.staleAfterMinutes" },
  repeatStop: { setting: "entomatical.cards.repeatStopAfter" },
  errorLog: { setting: "entomatical.errorLog" },
  cards: { setting: "entomatical.cards" },
  composer: { setting: "entomatical.appearance.composerWidth" },
  board: {},
};

export function featureSettingsQuery(feature: string | undefined, extensionId = "entomatical"): string {
  const ext = `@ext:${extensionId || "entomatical"}`;
  if (!feature || typeof feature !== "string") return ext;
  const entry = FEATURE_SETTINGS[feature];
  if (entry?.setting) return entry.setting;
  if (entry?.query) return `${ext} ${entry.query}`;
  return ext;
}
const PROMPT_TEMPLATES_SETTING = "prompts.templates";
function boardPromptTemplates() {
  return promptButtonsMod().promptTemplates(readSetting(PROMPT_TEMPLATES_SETTING));
}
let promptTemplateWrite = Promise.resolve();
function savePromptTemplate(change: Record<string, unknown>): Promise<string | undefined> {
  const write = promptTemplateWrite.then(async () => {
    const config = cfg();
    const { templates, id } = promptButtonsMod().changePromptTemplates(config.get(PROMPT_TEMPLATES_SETTING), change, () => cryptoMod().randomUUID());
    await config.update(PROMPT_TEMPLATES_SETTING, templates, vscode.ConfigurationTarget.Global);
    return id;
  });
  promptTemplateWrite = write.then(() => {}, () => {});
  return write;
}

const boardThemes = () => boardThemeMod().readBoardThemes(readSetting(boardThemeMod().THEME_SETTING));
const resolveBoardTheme = (properties?: import("./board-theme").BoardTheme["properties"]) =>
  boardThemeMod().resolveBoardTheme(readSetting, colorThemeKind(), properties, agentColors);

let boardThemeWrite = Promise.resolve();
async function handleBoardTheme(message: Record<string, unknown>) {
  const themes = boardThemeMod();
  switch (message.action) {
    case "open": return { library: boardThemes(), version: themes.THEME_VERSION, controls: themes.THEME_CONTROLS, colorTokens: themes.THEME_COLOR_TOKENS, nameLimit: themes.THEME_NAME_LIMIT, seed: themes.currentThemeSeed(readSetting, colorThemeKind()) };
    case "preview": return { preview: resolveBoardTheme(message.legacy === true ? undefined : themes.validateThemeProperties(message.properties)) };
    case "save":
    case "restore": {
      const write = boardThemeWrite.then(async () => {
        const library = themes.changeBoardTheme(boardThemes(), message.action, message.id, message.theme, () => cryptoMod().randomUUID());
        await cfg().update(themes.THEME_SETTING, library, vscode.ConfigurationTarget.Global);
        return library;
      });
      boardThemeWrite = write.then(() => {}, () => {});
      return { library: await write };
    }
    case "import": {
      const [uri] = await vscode.window.showOpenDialog({ title: "Import theme", canSelectMany: false, filters: { "JSON theme": ["json"] } }) ?? [];
      if (!uri) return {};
      const tooLarge = "Theme files must be 64 KiB or smaller.";
      if ((await vscode.workspace.fs.stat(uri)).size > themes.THEME_FILE_LIMIT) throw new Error(tooLarge);
      const bytes = await vscode.workspace.fs.readFile(uri);
      if (bytes.length > themes.THEME_FILE_LIMIT) throw new Error(tooLarge);
      let json: unknown;
      try { json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
      catch (e) { throw new Error(`Invalid theme JSON: ${errMsg(e)}`); }
      return { imported: themes.validateBoardTheme(json) };
    }
    case "export": {
      const theme = themes.validateBoardTheme(message.theme), stem = theme.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "board", folder = wsScope();
      const uri = await vscode.window.showSaveDialog({ title: "Export theme", filters: { "JSON theme": ["json"] }, defaultUri: folder ? vscode.Uri.joinPath(folder, `${stem}.entomatical-theme.json`) : undefined });
      if (!uri) return {};
      await vscode.workspace.fs.writeFile(uri, Buffer.from(`${JSON.stringify(theme, null, 2)}\n`, "utf8"));
      return { exported: true };
    }
    default: throw new Error("Unknown theme action.");
  }
}

const BOARD_LOOK_INFO: ReadonlyArray<{ id: string; label: string; detail: string }> = [
  { id: "lanes", label: "Lanes", detail: "A column per status with short cards; a card opens in a drawer." },
  { id: "inbox", label: "Inbox", detail: "One list grouped by status, with the open card beside it." },
  { id: "focus", label: "Focus", detail: "The card that waits on you fills the board; the rest is a short list." },
  { id: "table", label: "Table", detail: "One row per card, sorted by status; a row opens in place." },
];
const boardLook = () => { const l = cfg().get<string>("theme", "lanes"); return BOARD_LOOK_INFO.some((x) => x.id === l) ? l : "lanes"; };
const META_LORD_LOOKS = ["crown", "drawer", "dock"] as const;
const metaLordExperimental = (): boolean => cfg().get<boolean>("metaLord.experimental", false) === true;
const metaLordLook = () => { const l = cfg().get<string>("metaLord.look", "crown"); return (META_LORD_LOOKS as readonly string[]).includes(l) ? l : "crown"; };

const AGENT_COLOR_DEFAULTS = { claude: "#d97757", codex: "#4fa8ff", grok: "#3fa95a", antigravity: "#b392f0" } as const;
type AgentColorKey = keyof typeof AGENT_COLOR_DEFAULTS;
const readScopedText = (c: vscode.WorkspaceConfiguration, key: string): string => {
  const ins = c.inspect?.<string>(key), val = ins ? (ins.workspaceFolderValue ?? ins.workspaceValue ?? ins.globalValue) : c.get<string>(key, "");
  return typeof val === "string" ? val.trim() : "";
};
function agentColors(): Partial<Record<AgentColorKey, string>> {
  const c = cfg(), out: Partial<Record<AgentColorKey, string>> = {};
  for (const key of Object.keys(AGENT_COLOR_DEFAULTS) as AgentColorKey[]) {
    const ins = c.inspect?.<string>(`agentColors.${key}`);
    const val = ins ? (ins.workspaceFolderValue ?? ins.workspaceValue ?? ins.globalValue) : c.get<string>(`agentColors.${key}`, "");
    const raw = typeof val === "string" ? val.trim() : "";
    if (raw && (ins || raw.toLowerCase() !== AGENT_COLOR_DEFAULTS[key])) out[key] = raw;
  }
  return out;
}
const USAGE_METER_DEFAULTS = { warningThreshold: 75, criticalThreshold: 85 } as const;
function usageMeterSettings(): { warningThreshold: number; criticalThreshold: number; okColor?: string; warningColor?: string; criticalColor?: string } {
  const c = cfg(), rawWarn = c.get<number>("usageMeter.warningThreshold", USAGE_METER_DEFAULTS.warningThreshold);
  const rawCrit = c.get<number>("usageMeter.criticalThreshold", USAGE_METER_DEFAULTS.criticalThreshold);
  const warningThreshold = typeof rawWarn === "number" && Number.isFinite(rawWarn) ? Math.max(1, Math.min(99, Math.round(rawWarn))) : USAGE_METER_DEFAULTS.warningThreshold;
  const criticalThreshold = typeof rawCrit === "number" && Number.isFinite(rawCrit) ? Math.max(warningThreshold, Math.min(100, Math.round(rawCrit))) : Math.max(warningThreshold, USAGE_METER_DEFAULTS.criticalThreshold);
  const okColor = readScopedText(c, "usageMeter.okColor") || undefined, warningColor = readScopedText(c, "usageMeter.warningColor") || undefined, criticalColor = readScopedText(c, "usageMeter.criticalColor") || undefined;
  return { warningThreshold, criticalThreshold, ...(okColor ? { okColor } : {}), ...(warningColor ? { warningColor } : {}), ...(criticalColor ? { criticalColor } : {}) };
}
const readSetting = (key: string): unknown => cfg().get(key);
function colorThemeKind(): "dark" | "light" | "hc" {
  const kind = vscode.window.activeColorTheme?.kind, K = vscode.ColorThemeKind ?? { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 };
  return kind === K.HighContrast || kind === K.HighContrastLight ? "hc" : kind === K.Light ? "light" : "dark";
}
async function updateSetting(key: string, value: unknown): Promise<void> {
  const c = cfg("entomatical", wsScope()), ins = c.inspect(key);
  const target = ins?.workspaceFolderValue !== undefined ? vscode.ConfigurationTarget.WorkspaceFolder
    : ins?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace
    : vscode.ConfigurationTarget.Global;
  await c.update(key, value, target);
}
async function chooseTheme(extensionId: string): Promise<void> {
  const ap = appearanceMod(), c = cfg(), current = boardLook(), presetId = c.get<string>("appearance.colorPreset", "theme");
  const preset = ap.COLOR_PRESETS.find((p) => p.id === presetId) ?? ap.COLOR_PRESETS[0];
  const density = c.get<string>("appearance.density", "comfortable"), scale = c.get<number>("appearance.scale", 100);
  const openSettings = (query: string) => vscode.commands.executeCommand("workbench.action.openSettings", `@ext:${extensionId} ${query}`);
  const sep = (label: string) => ({ label, kind: vscode.QuickPickItemKind?.Separator ?? -1 }) as vscode.QuickPickItem;
  type Item = vscode.QuickPickItem & { run?: () => Thenable<unknown> | Promise<unknown> | undefined };
  const items: Item[] = [
    sep("Layout"),
    ...BOARD_LOOK_INFO.map((l): Item => ({ label: l.label, description: l.id === current ? "current" : undefined, detail: l.detail, run: () => (l.id === current ? undefined : updateSetting("theme", l.id)) })),
    sep("Appearance"),
    { label: "$(edit) Edit board themes", detail: "Preview and save a named theme", run: () => vscode.commands.executeCommand("entomatical.editBoardThemes") },
    { label: "$(symbol-color) Color preset", description: preset.label, detail: "Status and agent colors all at once", run: () => pickOne("appearance.colorPreset", "Color preset", ap.COLOR_PRESETS.map((p) => ({ id: p.id, label: p.label, detail: p.detail })), presetId) },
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
async function pickOne<T extends string | number>(key: string, title: string, choices: Array<{ id: T; label: string; detail?: string }>, current: T): Promise<void> {
  const pick = await vscode.window.showQuickPick(choices.map((c) => ({ ...c, description: c.id === current ? "current" : undefined })), { title });
  if (pick && pick.id !== current) await updateSetting(key, pick.id);
}
async function resetAppearance(): Promise<void> {
  const c = cfg(), set = appearanceMod().APPEARANCE_KEYS.filter((k) => { const ins = c.inspect(k); return ins && (ins.globalValue !== undefined || ins.workspaceValue !== undefined); });
  if (!set.length) { void vscode.window.showInformationMessage("Every appearance setting is already at its default."); return; }
  if (await vscode.window.showWarningMessage(`Reset ${set.length} appearance setting${set.length === 1 ? "" : "s"} to the default?`, { modal: true, detail: set.map((k) => `entomatical.${k}`).join("\n") }, "Reset") !== "Reset") return;
  for (const key of set) {
    const ins = c.inspect(key);
    if (ins?.globalValue !== undefined) await c.update(key, undefined, vscode.ConfigurationTarget.Global);
    if (ins?.workspaceValue !== undefined) await c.update(key, undefined, vscode.ConfigurationTarget.Workspace);
  }
}

/**
 * F144: a Start that throws is logged in the board's error log, whichever route it took (Claude's panel, a provider's
 * panel, a card terminal, a headless start). Board.start and Board.startManaged log their own failures with the step they reached;
 * those are marked logged and not logged twice.
 */
async function handle(board: Board | undefined, m: Record<string, unknown>, recordPrompt?: (id: string) => void, queuedStart = false, from?: number, onCreated?: (id: string) => void) {
  try { return await handleMessage(board, m, recordPrompt, queuedStart, from, onCreated); }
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

const textStr = (v: unknown) => (typeof v === "string" ? v : "");

function handleAccountMessage(m: Record<string, unknown>): { matched: boolean; result?: unknown } {
  const type = m.type;
  if (typeof type !== "string" || !type.startsWith("account")) return { matched: false };
  const a = accountsMod(), dir = m.configDir;
  if (type === "accountMove") return { matched: true, result: a.moveAccountRow(m.provider, dir, m.by === -1 ? -1 : 1) };
  if (m.provider !== undefined && !["codex", "grok", "antigravity"].includes(String(m.provider))) throw new Error("Unknown account provider.");
  const key = (m.provider as string) ?? "claude";
  const table: Record<string, Record<string, () => unknown>> = {
    grok: { accountAdd: () => a.addGrokAccount(), accountLogin: () => a.grokLogIn(dir), accountOpen: () => a.openGrok(dir), accountLogout: () => a.grokLogOut(dir), accountRemove: () => a.removeGrokAccount(dir) },
    antigravity: { accountAdd: () => a.addAntigravityAccount(), accountLogin: () => a.antigravityLogIn(), accountOpen: () => a.openAntigravity(), accountLogout: () => a.antigravityLogOut(), accountRemove: () => a.hideAntigravityAccount() },
    codex: {
      accountUse: () => { throw new Error("The IDE default is a Claude Code setting; Codex accounts are picked per task."); },
      accountLogin: () => a.codexLogIn(dir), accountLogout: () => a.codexLogOut(dir), accountRemove: () => a.removeCodexAccount(dir),
      accountSettings: () => void vscode.env.openExternal(vscode.Uri.parse("https://chatgpt.com/#settings")), accountAdd: () => a.addCodexAccount(), accountRefresh: () => a.rescan(true),
    },
    claude: {
      accountUse: () => a.useAccount(dir), accountLogin: () => a.logIn(dir), accountLogout: () => a.logOut(dir), accountRemove: () => a.removeAccount(dir),
      accountSettings: () => void vscode.env.openExternal(vscode.Uri.parse("https://claude.ai/settings/usage")), accountAdd: () => a.addAccount(), accountRefresh: () => a.rescan(true),
    },
  };
  const fn = table[key]?.[type];
  if (fn) return { matched: true, result: fn() };
  if (key === "grok") throw new Error("Unsupported Grok account action.");
  if (key === "antigravity") throw new Error("Unsupported Antigravity account action.");
  return { matched: false };
}

async function handleCreateMessage(board: Board, m: Record<string, unknown>, recordPrompt?: (id: string) => void, onCreated?: (id: string) => void) {
  if (!textStr(m.prompt).trim()) throw new Error("A task needs a prompt.");
  const runCreate = async () => {
    board.mustOwn();
    const account = textStr(m.account), parentId = textStr(m.parentId), profileRef = textStr(m.profile);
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
        throw new CreateContextError("profile", `Choose a capability profile for the draft. ${errMsg(e)}`);
      }
    };
    const prompt = textStr(m.prompt), completion = undefined, profile = readContext(), chosenModel = textStr(m.model) || undefined;
    const chosenAccount = account || board.resolveAccount?.(undefined, chosenModel)?.name || "";
    const limitWhy = chosenAccount ? board.limitRefusal?.(chosenAccount, chosenModel) : undefined;
    if (limitWhy) throw new Error(limitWhy);
    const launchIn = m.cardTerminal !== true && (m.launchIn === "panel" || m.launchIn === "terminal") ? m.launchIn : undefined;
    const agyOrchestrator = acpMod().normalizeAgyOrchestrator?.(m.agyOrchestrator);
    const longHorizon = longHorizonEnabled() && m.longHorizon
      ? longHorizonMod().parseLongHorizonAttachment(m.longHorizon, prompt) : undefined;
    const step = {
      ...(profile ? { profile } : {}), ...(textStr(m.permission) ? { permission: textStr(m.permission) } : {}),
      ...(agyOrchestrator ? { agyOrchestrator } : {}), ...(m.goalMode === true ? { goalMode: true } : {}),
      ...(m.planFirst === true ? { planFirst: true } : {}), ...(m.cardTerminal === true ? { cardTerminal: true } : {}), ...(launchIn ? { launchIn } : {}),
      ...(longHorizon ? { longHorizon } : {}),
    };
    const choice = textStr(m.asana), asana = choice ? { choice, project: textStr(m.asanaProject), generation: typeof m.asanaGeneration === "number" ? m.asanaGeneration : 0 } : undefined;
    const rawGithubIssue = typeof m.githubIssue === "number" ? m.githubIssue : typeof m.githubIssue === "string" && /^\d+$/.test(m.githubIssue.trim()) ? Number(m.githubIssue.trim()) : undefined;
    const githubIssueNum = rawGithubIssue && Number.isInteger(rawGithubIssue) && rawGithubIssue > 0 ? rawGithubIssue : undefined;
    const fetchGithubIssue = async (num: number): Promise<{ context?: string; meta?: Task["github"] }> => {
      const gb = ensureGithubBoard();
      if (!gb) return {};
      try {
        const fetched = await gb.fetchContext(board.repo, num);
        return { context: fetched.context, meta: { issueNumber: fetched.issue.number, issueUrl: fetched.issue.url, issueTitle: fetched.issue.title } };
      } catch (e) {
        void vscode.window.showWarningMessage(`Entomatical: the card was added without GitHub issue #${num} context. ${errMsg(e)}`);
        return {};
      }
    };
    const { context: githubContext, meta: githubMeta } = githubIssueNum && !onCreated ? await fetchGithubIssue(githubIssueNum) : {};
    const stepWithGithub = githubMeta ? { ...step, github: githubMeta } : step;
    const used = (m.lastUsed ?? {}) as Record<string, unknown>, usedAgyOrch = acpMod().normalizeAgyOrchestrator?.(used.agyOrchestrator);
    const persistLastUsed = !m.byCard ? () => workspaceMemo?.update(LAST_USED_KEY, { account, model: textStr(used.model), effort: textStr(used.effort), permission: textStr(used.permission), ...(usedAgyOrch ? { agyOrchestrator: usedAgyOrch } : {}) }) : undefined;
    const autoName = m.autoTitle !== false && !textStr(m.title).trim();
    const startMode: "auto" | "manual" | undefined = m.start === "manual" ? "manual" : m.start === "auto" ? "auto" : undefined;
    const added = await addCard(board,
      { title: textStr(m.title), prompt, account, parentId, model: textStr(m.model), effort: textStr(m.effort), completion, name: autoName, asana, obsidian: textStr(m.obsidian), ...(startMode ? { start: startMode } : {}), step: stepWithGithub, githubContext },
      recordPrompt, onCreated, githubIssueNum && onCreated ? () => fetchGithubIssue(githubIssueNum) : undefined);
    if (persistLastUsed) {
      if (onCreated) void Promise.resolve(persistLastUsed()).catch(() => undefined);
      else await persistLastUsed();
    }
    return added;
  };
  return board.pass ? board.pass(runCreate) : runCreate();
}

const NON_TASK_HANDLERS: Record<string, (board: Board, m: Record<string, unknown>, recordPrompt?: (id: string) => void, onCreated?: (id: string) => void) => unknown> = {
  create: (board, m, recordPrompt, onCreated) => handleCreateMessage(board, m, recordPrompt, onCreated),
  restoreRun: (board, m) => {
    const { count: n, gaps, reconciled } = board.restoreRun(textStr(m.key));
    const gapText = gaps.length ? ` Evidence gaps (${gaps.length}): ${gaps.slice(0, 3).join("; ")}${gaps.length > 3 ? " …" : ""}` : "";
    if (reconciled) vscode.window.showWarningMessage(`Entomatical: this run's cards are on the board already (an archive or restore was cut off); the archive file moved to restored/ and nothing was restored twice.${gapText}`);
    else (gaps.length ? vscode.window.showWarningMessage : vscode.window.showInformationMessage)(`Entomatical: ${n} card${n === 1 ? "" : "s"} restored to Done.${gapText}`);
  },
  exportRun: async (board, m) => {
    const content = JSON.stringify(board.exportRun(textStr(m.key), "archive"), null, 2);
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content, language: "json" }), { preview: true });
  },
  archivedReport: async (board, m) => {
    const key = textStr(m.key), r = board.archivedRun(key);
    const measures = () => { try { return runRecordMod().measuresText(board.exportRun(key, "archive").measures); } catch (e) { return [`Measurements unavailable: ${errMsg(e)}`]; } };
    const rows = (r.summary?.children ?? []).map((c) => `| ${c.title} | ${c.id} | ${c.status} | ${pointsLabel(c.points)} |`);
    const content = [`# Run report: ${r.title} (${r.master}), archived ${r.archivedAt}`, "", `Plan: ${r.plan}`, "", "## Final reply", "", r.finalReply ?? "(none)", "",
      "## Cards", "", "| Card | Id | Status | Cost |", "|---|---|---|---|", ...rows, "", "## Measurements and evidence", "", ...measures(), "",
      `Archive file: ${path.join(board.archiveDir, `${key}.json`)}`, ""].join("\n");
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content, language: "markdown" }), { preview: true });
  },
  metaLordToggle: (board, m) => board.toggleMetaLord(!!m.enabled),
  metaLordPause: (board, m) => board.setMetaLordPaused(!!m.paused),
  chatPost: (board, m) => {
    board.mustOwn();
    const targets = Array.isArray(m.targets) ? m.targets.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : [];
    board.postChat({ from: "user", fromTitle: "You", targets, priority: !!m.priority, text: textStr(m.text) });
  },
  openReview: async (board, m) => {
    const task = board.get(m.id);
    if (!task) throw new Error("The selected card is no longer available.");
    const kind = m.kind === undefined ? (task.selfFinish?.report ? "report" : "findings") : m.kind;
    if (kind !== "report" && kind !== "findings") throw new Error("Unknown review document.");
    const file = kind === "report" ? task.selfFinish?.report : task.doneReview?.file;
    if (!file) throw new Error(kind === "report" ? "This card has no saved Finish report." : "This card has no saved review findings.");
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(resolveReviewDocumentPath(board.dir, file))), { preview: true });
  },
};

type TaskCtx = {
  board: Board; task: Task; m: Record<string, unknown>;
  recordPrompt?: (id: string) => void; queuedStart: boolean;
  asked?: string; withAsked: (detail?: string) => string | undefined;
};

async function confirmTaskLimit(board: Board, task: Task): Promise<"proceed" | "done"> {
  const limit = board.taskLimit?.(task);
  if (!limit) return "proceed";
  const modelLabelText = limit.model ? (!task.provider ? modelsMod().claudeLabel(task.model || limit.model) : task.model || limit.model) : undefined;
  const pick = await vscode.window.showWarningMessage(limitsMod().formatStartPrompt(task.account ?? "This account", limit, modelLabelText), { modal: true }, "Start anyway", "Switch account");
  if (pick === "Switch account") { await handle(board, { type: "switchAccount", id: task.id }); return "done"; }
  return pick === "Start anyway" ? "proceed" : "done";
}

async function promptValidatedRename(board: Board, task: Task, promptText: string, given: string | undefined, errTitle: string): Promise<{ current: Task; title: string } | undefined> {
  const { id, createdAt, openedBy, provider, account, configDir, sessionId, boardSessionId, title: previous } = task;
  if (given !== undefined && (!given.trim() || /[\r\n\x00-\x1f]/.test(given))) throw new Error(errTitle);
  const title = given ?? await vscode.window.showInputBox({
    prompt: promptText, value: previous,
    validateInput: (v) => (!v.trim() || /[\r\n\x00-\x1f]/.test(v) ? errTitle : undefined),
  });
  if (title === undefined) return undefined;
  if (!board.isOwner()) throw new Error("Rename this session from the window that owns its board.");
  const current = board.get(id);
  if (!current || current.createdAt !== createdAt) throw new Error("The selected card was removed or replaced while Rename was open.");
  if (current.openedBy !== openedBy || current.provider !== provider || current.account !== account || current.configDir !== configDir ||
      current.sessionId !== sessionId || current.boardSessionId !== boardSessionId) {
    throw new Error("The card's owner, account or session changed. Open Rename again.");
  }
  if (current.title !== previous) throw new Error("The title changed while Rename was open. Your newer title was preserved.");
  return { current, title: title.trim() };
}

async function handleRename({ board, task, m }: TaskCtx) {
  if (!board.isOwner()) throw new Error("Rename this session from the window that owns its board.");
  const given = typeof m.title === "string" && m.title.trim() ? m.title.trim() : undefined;
  if (task.provider === "codex" || isAcpProvider(task.provider)) {
    const res = await promptValidatedRename(board, task, "Rename card", given, "Enter a name on one line");
    if (!res) return;
    board.update(res.current, { title: res.title, named: true, pendingTitle: undefined });
    if (task.provider === "codex" && await board.nameThread(res.current)) {
      const reopened = await board.reopenInCodex(res.current).catch(() => false);
      vscode.window.showInformationMessage(`Entomatical: Codex's thread is named “${res.current.title}”${reopened ? ", and its tab was reopened with that title" : ""}.`);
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
    const res = await promptValidatedRename(board, task, "Rename session", given, "Enter a session name on one line");
    if (!res) return;
    if (terminal) {
      if (terminal.exitStatus !== undefined) throw new Error("The session terminal closed while Rename was open.");
      if (res.current.status === "running" || res.current.status === "needs-input") throw new Error("Wait until this session is idle before renaming it.");
      if (res.current.pendingTitle) board.update(res.current, { pendingTitle: undefined });
      terminal.sendText(boardMod().paste(`/rename ${res.title}`), false);
    } else board.update(res.current, { title: res.title, named: true, pendingTitle: undefined });
    return;
  }
  if (found && !chain.includes(process.pid)) {
    const background = board.backgroundRefusal?.(task);
    throw new Error(background ? `${background} Then rename it.` : "This session runs in another window. Rename it there; Entomatical will pick up its new name.");
  }
  if (given) throw new Error(`Card ${task.id} runs in Claude Code's panel, whose own Rename box takes the name; board.js cannot fill it in. Ask the user to rename it there.`);
  if (!found) await board.openInPanel(task, panelHistoryDir());
  const runCmd = boardMod().claudeCommand ?? ((cmd: string, ...args: unknown[]) => vscode.commands.executeCommand(cmd, ...args));
  await runCmd("claude-vscode.primaryEditor.open", task.sessionId);
  await runCmd("claude-vscode.renameSessionTab");
}

async function handleStart({ board, task, m, recordPrompt, queuedStart }: TaskCtx) {
  if (task.status === "done") throw new Error("This task has already finished.");
  board.mustOwn();
  if (!queuedStart && task.status === "review" && !task.cancelled
      && (task.cardTerminalStarted || task.providerPanel || (task.sessionId && !["grok", "antigravity"].includes(String(task.provider))))
      && (task.metaLordReopenedAt || (task.merged && !task.worktree))) {
    await handle(board, { type: "resume", id: task.id, openIn: m.launchIn }, recordPrompt);
    return;
  }
  if (!queuedStart && await confirmTaskLimit(board, task) === "done") return;
  if (!task.goalMode && (m.launchIn === "panel" || m.launchIn === "terminal") && !task.headless && !task.orchestrator && !task.openedBy && !task.workflow && !task.cardTerminal && !task.sessionId && !task.providerPanel && !task.cardTerminalStarted) {
    if (task.launchIn !== m.launchIn) board.update(task, { launchIn: m.launchIn });
  }
  profileFirst(board, task);
  if (!queuedStart && task.held) {
    if (task.openedBy || task.orchestrator) { const wait = board.startWait(task); if (wait) throw new Error(wait); }
    else board.update(task, { held: undefined, launchError: undefined, startRetryAt: undefined });
  }
  plans.get(task.id)?.abort(planHelperMod().PLAN_CANCELLED);
  const keepFocus = (queuedStart || m.automatic === true) && focusProtected();
  if (["grok", "antigravity"].includes(String(task.provider)) && !(task.headless || task.unattended || task.openedBy || task.orchestrator)) {
    if (task.providerPanel) throw new Error("Use Focus to open this card's provider panel.");
    if ((task as typeof task & { cardTerminalStarted?: boolean }).cardTerminalStarted) throw new Error("This card already has a terminal. Use Resume.");
    if (task.sessionId) throw new Error("This task has already started.");
    if (board.startsInProviderPanel?.(task)) { await board.startInProviderPanel(task); return; }
    if (task.launchIn === "panel") throw new Error("The provider's panel is unavailable in this window. Select Terminal beside Start.");
    await board.startCardTerminal(task, false, undefined, undefined, keepFocus);
    return;
  }
  if (task.headless || task.unattended || task.openedBy || task.planRun?.review === "model" || (task.orchestrator && task.provider && !task.cardTerminal)) { await board.startManaged(task); return; }
  const wantsPanel = task.provider !== "codex" && !task.cardTerminal && !!task.orchestrator && board.orchestratorInPanel(task);
  if (task.provider !== "codex" && task.launchIn !== "terminal" && !task.cardTerminal && (!task.orchestrator || wantsPanel) && !(task.workflow && workflowMod().interactive(task.workflow)) && await usePanel()) {
    await board.startInPanel(task);
  } else {
    if (task.provider !== "codex" && task.launchIn === "panel") throw new Error("Claude Code's panel is unavailable in this window. Select Terminal beside Start.");
    if (wantsPanel) board.setOrchestratorPanel(task, false);
    (await board.start(task, keepFocus))?.show(keepFocus ? true : task.launchIn !== "terminal");
  }
}

async function handleOpen({ board, task, m }: TaskCtx) {
  const quiet = m.quiet === true, timer = clickTimer("Focus", task, m.sentAt);
  if (quiet && !task.worktree && !task.adopted) { timer.done(); return; }
  try {
    if (task.providerPanel && !task.cardTerminalStarted) { await board.openProviderPanel(task); timer.mark("opened its provider panel"); }
    else if (task.headless && !task.takenOver && task.sessionId) { await headlessActivity!.open(task); timer.mark("opened its activity"); }
    else {
      const term = (task.cliEditorTab && board.cliTabs.get(task.id)) || board.terminal(task);
      if (term) { term.show(); timer.mark("showed its terminal"); }
      else if (task.codexEditor) { await board.openInCodex(task); timer.mark("opened it in Codex"); }
      else {
        const found = task.sessionId ? board.external.get(task.sessionId) : undefined;
        if (found) await openFound(found, task.sessionId!, timer);
        else if (wrapperIsOn() && board.canResumeInPanel(task) && (!task.orchestrator || board.orchestratorInPanel(task))) { await board.openInPanel(task, panelHistoryDir()); timer.mark("opened it in the panel"); }
        else if (!quiet) vscode.window.showInformationMessage("Entomatical: no live session for this task. Use Resume.");
      }
    }
    timer.done();
  } catch (e) { timer.done("failed"); if (!quiet) throw e; }
}

async function handleResume({ board, task, m }: TaskCtx) {
  if (!task.sessionId && task.provider === "codex") {
    const wait = board.governedWait?.(task) ?? (task.held ? board.startWait(task) : undefined);
    if (wait) throw new Error(wait);
  }
  if (await confirmTaskLimit(board, task) === "done") return;
  profileFirst(board, task);
  if (task.provider === "grok" || task.provider === "antigravity") {
    if (!task.cardTerminalStarted) {
      if (!task.providerPanel) throw new Error("This card has no terminal to resume.");
      await board.openProviderPanel(task);
      return;
    }
    board.mustOwn();
    await board.startCardTerminal(task, true, undefined, undefined, m.automatic === true && focusProtected());
  } else {
    await resumeTask(board, task, m.openIn === "panel" || m.openIn === "terminal" ? m.openIn : undefined, m.automatic === true && focusProtected());
  }
}

async function handleHandoffContinue({ board, task }: TaskCtx) {
  board.mustOwn();
  if (task.status === "done") throw new Error("This card is Done: its session has ended, so it has nothing to hand off.");
  if (task.pendingHandoff || completingHandoff.has(task.id)) throw new Error("A handoff is already in progress on this card.");
  profileFirst(board, task);
  const scan = accountsMod().rescan();
  scan.catch(() => undefined);
  type HandoffPick = SwitchPick & { mode: "fresh" | "switch" };
  const buildPicks = (): HandoffPick[] => [
    { label: "Fresh session (same account)", description: task.account || "current account", detail: "Write a handoff doc, then start a fresh session in this worktree on the same account", mode: "fresh" },
    ...buildSwitchAccountPicks(board, task, { includeLimited: false }).map((p) => ({ ...p, mode: "switch" as const })),
  ];
  let picks = buildPicks();
  if (picks.length <= 1) { await scan; picks = buildPicks(); }
  const pick = await vscode.window.showQuickPick(picks, { title: `Handoff & switch "${task.title}"`, placeHolder: "Pick a fresh session or another account to continue on" });
  if (!pick) return;
  if (pick.mode === "switch" && pick.account) { await scan; board.canSwitch(task, pick.account.name); board.backgroundToMove(task, pick.account.name); }
  board.mustOwn();
  const current = board.get(task.id);
  if (!current) return;
  const { running, background, panelHere } = await cardSessionPlacement(board, current);
  const isLive = running || panelHere || !!background || board.live().includes(current.id);
  const isResumable = !isLive && (!!(current.headless && current.sessionId) || !!(current.providerPanel && !current.cardTerminalStarted && board.panelTakesFollowUp?.(current)) || (!current.provider && !!current.sessionId && board.everReady(current)) || !!current.cardTerminalStarted);
  if (!isLive) {
    const dir = handoffsMod().handoffDir(board.repo), reply = board.finalReply?.(current) ?? board.lastReply?.(current);
    const recentSince = Math.max(Date.parse(current.createdAt || "") || 0, (Date.parse(current.statusAt ?? current.updatedAt ?? "") || Date.now()) - 300_000);
    const recentHandoff = handoffContinueMod().findWrittenHandoff(dir, recentSince, reply);
    if (recentHandoff) { board.startPendingHandoff(current, pick.mode, pick.account?.name); await completePendingHandoffAndStart(board, current, recentHandoff); return; }
    if (isResumable) {
      const choice = await vscode.window.showInformationMessage(`Entomatical: "${current.title}" is stopped. Ask its session to write a handoff doc first, or continue now without waiting?`, { modal: true }, "Ask session to write handoff", "Continue now without waiting");
      if (choice === "Continue now without waiting") { board.startPendingHandoff(current, pick.mode, pick.account?.name); await completePendingHandoffAndStart(board, current, undefined); return; }
      if (choice !== "Ask session to write handoff") return;
    } else { board.startPendingHandoff(current, pick.mode, pick.account?.name); await completePendingHandoffAndStart(board, current, undefined); return; }
  }
  board.startPendingHandoff(current, pick.mode, pick.account?.name);
  try {
    if (await sendOrPaste(board, current, board.writeHandoffText(), "the handoff request") === "sent") {
      void vscode.window.showInformationMessage(`Entomatical: asked "${current.title}" to write a handoff doc; it will continue ${pick.mode === "switch" ? `on ${pick.account!.name}` : "in a fresh session"} once it finishes.`);
    }
  } catch (e) {
    const failed = board.get(current.id);
    if (failed?.pendingHandoff) board.update(failed, { pendingHandoff: undefined });
    throw e;
  }
}

async function handleSwitchAccount({ board, task, m, withAsked }: TaskCtx) {
  board.mustOwn(); profileFirst(board, task);
  const scan = accountsMod().rescan(); scan.catch(() => undefined);
  const switchPicks = () => buildSwitchAccountPicks(board, task, { includeLimited: true });
  let picks = switchPicks();
  if (!picks.length) { await scan; picks = switchPicks(); }
  if (!picks.length) throw new Error("No other signed-in account. Add or sign in an account under Accounts first.");
  const named = typeof m.account === "string" && m.account.trim() ? m.account.trim().toLowerCase() : undefined;
  const pick = named ? picks.find((p) => p.account?.name.toLowerCase() === named) : await vscode.window.showQuickPick(picks, { title: `Move "${task.title}" to another account`, placeHolder: task.sessionId ? "Pick the account to continue on" : "Pick the account to start on" });
  if (named && !pick) throw new Error(`switch-account: ${m.account} is not another signed-in account for this card. Valid accounts: ${picks.flatMap((p) => p.account ? [p.account.name] : []).join(", ")}`);
  if (!pick?.account) return;
  if (named && pick.limit) throw new Error(limitsMod().formatRefusalFor(pick.account.name, pick.limit, pick.limit.model ?? undefined));
  if (pick.limit) {
    const modelLabelText = pick.limit.model ? (!pick.account.provider ? modelsMod().claudeLabel(task.model || pick.limit.model) : task.model || pick.limit.model) : undefined;
    void vscode.window.showWarningMessage(`Entomatical: ${limitsMod().formatRefusalFor(pick.account.name, pick.limit, modelLabelText)}`);
    return;
  }
  await scan;
  const fresh = board.canSwitch(task, pick.account.name);
  const { running, background, panelHere } = await cardSessionPlacement(board, task);
  const started = board.backgroundToMove(task, pick.account.name), other = (pick.account.provider ?? "") !== (task.provider ?? "");
  if (running || panelHere || background || started.length || fresh) {
    const to = pick.account.provider ? ({ codex: "Codex", grok: "Grok", antigravity: "Antigravity" } as Record<string, string>)[pick.account.provider] : "Claude";
    const detail = [running && "Its running session is stopped first.", panelHere && "Its session in the Claude panel is ended first, and the task reopens there on the new account.",
      background && "Its background session is stopped first, and the task resumes on the new account.",
      started.length && `${started.length} background session${started.length === 1 ? "" : "s"} it started will be stopped and moved to the new account too. Press Resume on a moved card to continue it.`,
      fresh && `${other ? `${to} cannot continue this conversation` : "This account cannot continue the saved conversation"}, so a new ${to} session starts in the same worktree with the task's prompt. The work so far stays in the worktree, and the new session is told to check it first.`,
      other && `The model and effort go back to ${to}'s defaults unless ${to} offers the same ones.`].filter(Boolean).join(" ");
    const button = fresh ? "Start new session" : "Stop and switch";
    if (await vscode.window.showWarningMessage(`Move "${task.title}" to ${pick.label}?`, { modal: true, detail: withAsked(detail) }, button) !== button) return;
  }
  board.mustOwn();
  await stopCardSessionForMove(board, task, pick.account.name, started);
  await handle(board, { type: board.switchAccount(task, pick.account.name), id: task.id });
}

async function handleMerge({ board, task, asked, withAsked }: TaskCtx) {
  board.mustOwn();
  if (task.governedBy && !task.governed) {
    const fin = finishMod(), r = await board.readiness(task, "integrate"), blocking = r.reasons.filter((x) => !x.ack), acks = r.reasons.filter((x) => x.ack);
    if (blocking.length) throw new Error(fin.readinessText({ ...r, reasons: blocking }));
    const confirmed = fin.confirmationFor(r);
    if (acks.length && await vscode.window.showWarningMessage("Acknowledge before Integrate?", { modal: true, detail: withAsked(acks.map((x) => `- ${x.text}`).join("\n")) }, "Acknowledge") !== "Acknowledge") return;
    if (await vscode.window.showWarningMessage(`Integrate "${task.title}" into ${r.destination!.branch} (its run branch, not ${await gitMod().git(board.repo, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "the target")})?`,
      { modal: true, detail: [...(asked ? [asked] : []), `Run ${r.run}, card ${r.card}. Submitted ${r.candidate}, merged into ${r.destination!.card}'s ${r.destination!.branch} at ${r.destination!.head}; then its worktree is removed.`, ...r.notes.map((n) => `Note: ${n}.`)].join("\n") }, "Integrate") === "Integrate")
      await board.finish(task, "merge", confirmed);
    return;
  }
  const target = await gitMod().git(board.repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const message = `Merge "${task.title}" (${task.branch}) into ${target}, then remove its worktree?`
    + (await board.parentCommits(task) ? ` This includes its parent's commits that are not in ${target} yet.` : "")
    + (task.asana ? ` A comment with the last reply (up to 3,000 characters) will be posted to the Asana task "${task.asana.name}".` : "")
    + (task.obsidian ? ` The last reply (up to 3,000 characters) will be appended to the Obsidian note "${task.obsidian.note}".` : "");
  if (await vscode.window.showWarningMessage(message, { modal: true, detail: withAsked() }, "Merge") === "Merge") {
    const branch = task.branch, reply = board.finalReply(task);
    await board.finish(task, "merge");
    recordLongHorizonOutcome(board, board.get(task.id) ?? task, "merged");
    if (task.asana) { activateAsanaStore(); await asanaBoardMod().commentOnFinish(task, branch, reply); }
    if (task.obsidian) { activateObsidianStore(); await obsidianBoardMod().appendOnFinish(task, branch, reply); }
  }
}

async function handleFinish({ board, task, m, withAsked }: TaskCtx) {
  const fin = finishMod(), retry = m.retry === true && !!task.finishFix?.asked, timer = clickTimer("Finish", task, m.sentAt), branch = task.branch;
  let reply: string | undefined;
  const readReply = () => { if (reply === undefined && (task.asana || task.obsidian)) reply = board.finalReply(task); };
  enterFinishing(board, task.id);
  try {
    const notes = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Entomatical: finishing "${task.title}"` }, (progress) =>
      board.complete(task, async (plan, related, state) => {
        timer.mark("checked the task");
        const tell = related.filter((t) => !state.waiting.includes(t)), reported = [
          task.asana ? `Add a comment with the session's last reply to the Asana task "${task.asana.name}".` : "",
          task.obsidian ? `Append up to 3,000 characters of the session's last reply to the Obsidian note "${task.obsidian.note}".` : "",
        ];
        const work = state.stops?.length ? `Stop this task's work under way (${state.stops.join("; ")})` : "";
        const grokClose = task.provider === "grok" && task.providerPanel?.conversation && !task.cardTerminalStarted;
        const stop = grokClose ? `${work ? work + ". " : ""}Close this card's Grok session if it is open and wait for its process to end.`
          : work ? (!state.open ? `${work}.` : state.asking ? `${work}, close its session, which is waiting on a prompt (the prompt goes unanswered), and wait for its process to end.` : `${work}, close its session and wait for its process to end.`)
          : !state.open ? "" : state.asking ? "Close this task's session, which is waiting on a prompt (the prompt goes unanswered), and wait for its process to end." : "Close this task's session tab and wait for its process to end.";
        let steps: string[];
        if (!plan) steps = [stop, `Its branch ${task.branch} no longer exists, so there is nothing to merge.`, "Delete what is left of its worktree folder and move the card to Done.", ...reported];
        else if (state.cleanupOnly) steps = [stop, `Its work is already ${fin.landedWhere(state.cleanupOnly)}. Nothing is committed, merged, pushed or uploaded again.`,
          `Last time its worktree was kept because ${state.cleanupOnly.why}`,
          "Wait for what the card still runs there to end, and check that the folder holds nothing written since. If something still uses it, or it holds new files or commits, it is kept as it is and Finish says why.",
          `Delete the worktree and branch ${task.branch}, and move the card to Done.`, ...reported];
        else {
          const files = plan.dirty.map(fin.statusPath), remote = plan.remote && `${plan.remote}/${plan.remoteBranch}`, landed = state.landed, vault = plan.vault, noHelper = vault && fin.vaultHelperMissing(vault);
          steps = [stop,
            state.restore ? `Its worktree folder is gone, so check ${task.branch} out there again (uncommitted work in the folder went with it; the branch's commits are kept).` : "",
            files.length ? `Commit ${files.length} uncommitted file${files.length === 1 ? "" : "s"} (${files.slice(0, 8).join(", ")}${files.length > 8 ? ", …" : ""}), with a message built from the task and changes.` : "",
            landed ? `Nothing to merge: ${remote || plan.target} already has every commit on ${task.branch}.` : "",
            landed && remote && plan.commits.length ? `Update ${plan.target} here from ${remote}.` : "",
            landed ? "" : `Merge ${remote ? `the latest ${remote}` : plan.target} into ${task.branch}, in its worktree. A conflict is resolved by Claude without a tab, continuing this task's conversation.`,
            landed ? "" : remote ? `Push to ${remote} (remote first), then update ${plan.target} here from it.`
              : vault ? `Merge ${task.branch} into ${plan.target} here. No git remote is fetched or pushed: this repo's Finish destination is ${vault.name}.` : `Merge ${task.branch} into ${plan.target} (no remote is set for ${plan.target}).`,
            !landed && plan.overlap.length ? `${plan.target} here has uncommitted changes to ${plan.overlap.join(", ")}, which this task also changes; ${remote ? "if git cannot update it, Finish tells you and leaves them alone." : "commit or stash them first, or the merge stops."}` : "",
            tell.length ? `Tell ${tell.map((t) => `"${t.title}"`).join(", ")} that this task is going away.` : "",
            state.waiting.length ? `${state.waiting.map((t) => `"${t.title}"`).join(", ")} ${state.waiting.length === 1 ? "is" : "are"} waiting on a prompt, so ${state.waiting.length === 1 ? "it is" : "they are"} not told.` : "",
            `Delete the worktree and branch ${task.branch}, and move the card to Done.`,
            !vault ? "" : noHelper ? `Upload ${plan.target} to ${vault.name}: not now, because ${noHelper}. ${plan.target} stays merged here with the upload pending.`
              : `Upload ${plan.target} to ${vault.name} by running ${vault.display} in a terminal. It asks for your PIN and a touch.`,
            ...reported];
        }
        const lines = [...steps.filter(Boolean).map((s, i) => `${i + 1}. ${s}`), "", "Each step runs only if the earlier ones succeed. If one fails, Finish stops, tells you why and keeps the worktree."
          + (plan?.remote && !state.cleanupOnly ? ` If ${plan.remote} does not accept it, this task's session is asked whether to fix the cause.` : "")
          + (plan?.vault && !state.cleanupOnly ? ` The upload is the exception: if it does not finish (a timeout, a refusal, a closed terminal), ${plan.target} stays merged here, the card says the upload is pending, and "Entomatical: Upload to Vault" tries it again.` : "")];
        timer.done("then its dialog came up");
        if (retry) { readReply(); return true; }
        if ((await vscode.window.showWarningMessage(`Finish "${task.title}"?`, { modal: true, detail: withAsked(lines.join("\n")) }, "Finish")) !== "Finish") return false;
        readReply();
        return plan?.vault && !state.cleanupOnly ? { upload: true } : true;
      }, (text) => { if (text === "Checking the task") timer.mark("got ready to check"); progress.report({ message: text }); },
      async (t) => { await closeClaudeTab(board, t); }, undefined, { pick: currentActionPicks().finish, ...(task.governed ? { authorize: governedAuthorization } : {}) }));
    timer.done("with no dialog");
    const latest = board.get(task.id) ?? task;
    if (notes) {
      if (latest.status === "done") recordLongHorizonOutcome(board, latest, "finished");
      if (latest.asana || latest.obsidian) reply ??= board.finalReply(latest);
      if (latest.asana) { activateAsanaStore(); await asanaBoardMod().commentOnFinish(latest, branch, reply); }
      if (latest.obsidian) { activateObsidianStore(); await obsidianBoardMod().appendOnFinish(latest, branch, reply); }
      const vault = latest.vault;
      if (vault && vault.state !== "uploaded") void Promise.resolve(vscode.window.showWarningMessage(`Entomatical: "${latest.title}" is finished. ${notes.join(" ")}`, UPLOAD_TO_VAULT))
        .then((pick) => (pick ? uploadToVault(board, board.get(task.id) ?? latest) : undefined)).then(undefined, (e) => vscode.window.showErrorMessage(`Entomatical: ${errMsg(e)}`));
      else if (notes.length) void vscode.window.showWarningMessage(`Entomatical: "${latest.title}" is finished. ${notes.join(" ")}`);
      if (vault?.state === "uploaded") void vscode.window.showInformationMessage(`Entomatical: "${latest.title}" is finished. ${fin.vaultStatus(vault)}`);
    }
  } catch (e) {
    timer.done("stopped before its dialog");
    // the user, 4 December 2026: every Finish that stops offers Close, Show Output and Try fixing it.
    const shown = finishFailed(board, task.id, e, retry ? "retry" : "button");
    if (!retry) await shown;
  } finally { leaveFinishing(board, task.id); }
}

async function handleReviewDiff({ board, task }: TaskCtx) {
  board.mustOwn();
  if (task.status !== "review" || !task.worktree || !task.branch) throw new Error("Review diff with… is only available on a Review card with a branch diff.");
  const { diff, untracked } = await board.changes(task);
  if (!diff.trim() && !untracked.length) { void vscode.window.showInformationMessage("Entomatical: this card has no branch diff to review yet."); return; }
  type ReviewDiffPick = vscode.QuickPickItem & { account: string; model?: string };
  const picks: ReviewDiffPick[] = [], catalogs = acpCatalogsOf(board);
  for (const a of board.accountList()) {
    if (a.provider === "codex") {
      const models = codexMod().codexModels().filter((m) => !m.hidden);
      if (models.length) for (const m of models) picks.push({ label: modelsMod().modelLabel("codex", m.model), description: a.name, detail: "codex", account: a.name, model: m.model });
      else picks.push({ label: "Default model", description: a.name, detail: "codex", account: a.name });
    } else if (a.provider === "grok" || a.provider === "antigravity") {
      const models = catalogs[a.name]?.models ?? [];
      if (models.length) for (const [id, name] of models) picks.push({ label: name || id, description: a.name, detail: a.provider, account: a.name, model: id });
      else picks.push({ label: "Default model", description: a.name, detail: a.provider, account: a.name });
    } else for (const c of modelsMod().claudeChoices()) picks.push({ label: c.label, description: a.name, detail: "claude", account: a.name, model: c.value });
  }
  if (!picks.length) throw new Error("No accounts or models are available to run a diff review.");
  const pick = await vscode.window.showQuickPick(picks, { title: `Review diff for "${task.title}"`, placeHolder: "Choose account and model for a fresh read-only diff review" });
  if (!pick) return;
  const base = await gitMod().git(board.repo, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => undefined);
  await handle(board, { type: "start", id: board.createDiffReviewCard(task, { account: pick.account, model: pick.model, diff, untracked, base }).id });
}

const TASK_HANDLERS: Record<string, (ctx: TaskCtx) => unknown> = {
  pauseGoal: ({ board, task, m }) => board.setGoalPaused(task, textStr(m.threadId), true),
  resumeGoal: ({ board, task, m }) => board.setGoalPaused(task, textStr(m.threadId), false),
  closeStep: async ({ board, task }) => {
    const s = task.workflow;
    if (!s?.attempt) throw new Error("This step has not run, so there is no result to close.");
    board.mustOwn();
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
    const limitations = await vscode.window.showInputBox({ title: `Notes for "${task.title}" (optional)`, value: "", prompt: "Anything still missing or not checked. Leave it empty and press Enter if there is nothing.", placeHolder: "For example: not tested on Linux" });
    if (limitations === undefined) return;
    const r = board.closeStep(task, pick.label as import("./workflow").RunReceipt["outcome"], limitations);
    vscode.window.showInformationMessage(`Entomatical: recorded "${task.title}" as ${r.outcome}. The record is .entomatical/workflow/receipts/${r.attempt}.json in the repository.`);
  },
  approveScope: async ({ board, task }) => {
    const scope = task.workflow?.scope;
    if (!scope) throw new Error("This step has no scope to approve.");
    board.mustOwn();
    const detail = [`Operations: ${scope.operations.join(", ")}`, `Sources: ${scope.sources.join(", ") || "none"}`, `Destinations: ${scope.destinations.join(", ") || "none"}`,
      `Tool version: ${scope.toolVersion}`, `Bounds: ${scope.bounds}`, scope.expires ? `Expires: ${scope.expires}` : "",
      scope.binding ? `Manifest: ${scope.binding.manifest}\nEvidence: ${JSON.stringify(scope.binding.evidence)}\nOne dispatch. This approval does not authenticate to a device or prove a hardware-key touch.` : "One dispatch (one touch); a failed attempt is not retried."].filter(Boolean).join("\n");
    if (await vscode.window.showWarningMessage(`Approve this exact scope for "${task.title}"?`, { modal: true, detail }, "Approve") === "Approve") board.approveScope(task);
  },
  viewTranscript: async ({ board, task }) => {
    ensureReadOnlyDocs();
    return readonlyDocsMod().showReadOnly(`transcript-${task.id}-${(task.title || "card").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "card"}.md`, board.transcriptViewOf(task).text);
  },
  reviewDiff: handleReviewDiff,
  generateTitle: async ({ board, task }) => {
    if (!board.isOwner()) throw new Error("Generate this title in the window that owns the board.");
    if (activeTitleRuns(board).has(task.id)) return void vscode.window.showInformationMessage(`Entomatical: already generating a title for "${task.title}".`);
    if (isTitleBusy(task)) {
      const already = !!task.pendingTitle;
      if (!already) board.update(task, { pendingTitle: { requestedAt: Date.now() } });
      notifyPendingTitle(board, task, already ? "is already queued" : undefined);
      return;
    }
    await generateAndApplyTitle(board, task);
  },
  checksRetry: ({ board, task }) => board.checks.retry(task),
  scheduleReset: ({ board, task, m }) => {
    board.mustOwn();
    const acctName = task.account || claudeDefaultName() || "", acct = acctName ? board.accountList().find((a) => a.name === acctName) : undefined;
    const rows = accountsMod().accountRows();
    const row = acct ? matchAccountRow(rows, acct) : rows.find((r) => (r.email || r.folder) === acctName || r.folder === acctName
      || (r.provider === "grok" && (acctName === `Grok · ${r.folder}` || acctName === `Grok · ${r.email || r.folder}`))
      || (r.provider === "antigravity" && (acctName === "Antigravity" || acctName === "Antigravity · Shared" || acctName === `Antigravity · ${r.email || r.folder}`))
      || (r.provider === "codex" && (acctName === r.folder || acctName === `Codex (${r.folder})` || acctName === `Codex · ${r.email ?? "API key"}` || acctName === `Codex · ${r.email ?? "API key"} (${r.folder})`)));
    const at = typeof m.at === "number" && Number.isFinite(m.at) && m.at > Date.now() ? m.at : (row ? usageHistoryMod().resetHeadroomAdvice({ account: acctName, usage: row.usage, weeklyQuota: row.weeklyQuota }) : undefined)?.nextResetAt;
    if (!at) throw new Error(`No upcoming reset time is known for ${acctName || "this account"}. Refresh usage or use Start directly.`);
    board.scheduleAfterReset(task, at, acctName);
  },
  cancelScheduleReset: ({ board, task }) => board.cancelScheduledStart(task),
  checksFix: ({ board, task }) => sendOrPaste(board, task, board.fixPrompt(task)),
  openCheckLog: async ({ board, task, m }) => {
    const i = Number(m.index), run = task.checks?.run;
    if (!run || !Number.isInteger(i) || i < 0 || path.dirname(run) !== path.join(board.dir, "checks", task.id)) throw new Error("This card has no check log to open.");
    const file = path.join(run, `check-${i}.log`);
    if (!fs.existsSync(file)) throw new Error("That check wrote no log.");
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(file)), { preview: true });
  },
  writeHandoff: async ({ board, task }) => {
    board.mustOwn();
    if (task.status === "done") throw new Error("This card is Done: its session has ended, so it has nothing to hand off.");
    if (await sendOrPaste(board, task, board.writeHandoffText(), "the handoff request") === "sent")
      void vscode.window.showInformationMessage(`Entomatical: asked "${task.title}" to write a handoff doc in ${handoffsMod().handoffDir(board.repo)}.`);
  },
  showErrorLog: () => showErrorLog(), rename: handleRename, start: handleStart, open: handleOpen, resume: handleResume,
  handoffContinue: handleHandoffContinue, switchAccount: handleSwitchAccount, merge: handleMerge, finish: handleFinish,
  setAcpOption: ({ board, task, m }) => (board as unknown as { selectAcpOption: (task: Task, id: string, value: string) => void }).selectAcpOption(task, textStr(m.optionId), textStr(m.value)),
  stop: ({ board, task }) => board.userStop(task, { backgroundRelease: true }),
  profileDefaults: async ({ board, task }) => {
    board.mustOwn();
    const preview = board.inheritedBy(task), { items, unknown } = preview, pick = "Run with Provider defaults instead";
    const detail = ["The card drops its strict profile and inherits what the account is set up with:",
      ...(items.length ? items.map((x) => `- ${x}`) : ["- nothing Entomatical can list"]), ...(unknown.length ? [`Not listed: ${unknown.join(", ")}.`] : [])].join("\n");
    if (await vscode.window.showWarningMessage(`Run "${task.title}" with Provider defaults?`, { modal: true, detail }, pick) === pick) board.useProviderDefaults(task, preview);
  },
  changes: async ({ board, task }) => {
    const { diff, untracked } = await board.changes(task), note = untracked.length ? `# Untracked files (not in the diff): ${untracked.join(", ")}\n\n` : "";
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content: note + (diff || "No tracked changes yet."), language: "diff" }), { preview: true });
  },
  asana: async ({ board, task }) => { activateAsanaStore(); await asanaBoardMod().pickAsanaLink(board, task); },
  obsidian: async ({ board, task }) => { activateObsidianStore(); await obsidianBoardMod().pickObsidianLink(board, task); },
  createPr: ({ board, task, asked }) => createGithubPrFlow(board, task, asked),
  openPullRequest: ({ task }) => { const u = safeHttpUrl(task.pullRequest); if (u) void vscode.env.openExternal(vscode.Uri.parse(u)); },
  discard: async ({ board, task, withAsked }) => {
    board.mustOwn();
    if (await vscode.window.showWarningMessage(`Throw away "${task.title}": its worktree and branch, including any uncommitted work?`, { modal: true, detail: withAsked() }, "Discard") === "Discard") {
      await board.finish(task, "discard");
      recordLongHorizonOutcome(board, board.get(task.id) ?? task, "discarded");
    }
  },
  done: ({ board, task }) => {
    if (task.planRun?.review === "checks" && !board.everReady(task)) throw new Error("This plan card runs no session: the board checks its steps and merges them here. Press Finish when every step is Done.");
    if ((task.openedBy || task.orchestrator) && !task.cancelled && !board.everReady(task)) throw new Error("This card never started. Cancel it to preserve it without completion credit.");
    plans.get(task.id)?.abort(planHelperMod().PLAN_CANCELLED);
    board.update(task, { status: "done" });
    recordLongHorizonOutcome(board, board.get(task.id) ?? task, "done");
  },
  planCard: ({ board, task, m }) => planCard(board, task, { answers: task.planHelp?.state === "questions" ? planAnswers(m.answers, task.planHelp.questions) : [] }),
  cancelPlanning: ({ board, task }) => {
    const live = plans.get(task.id);
    if (live) live.abort(planHelperMod().PLAN_CANCELLED);
    else if (task.planHelp?.state === "running") board.update(task, { planHelp: { ...task.planHelp, state: "cancelled", error: planHelperMod().PLAN_CANCELLED } });
  },
  cancel: ({ board, task }) => {
    if (board.live().includes(task.id)) throw new Error("Stop the card before cancelling it.");
    plans.get(task.id)?.abort(planHelperMod().PLAN_CANCELLED);
    board.checks.stop(task);
    board.update(task, { cancelled: true, held: undefined, status: "review" }, undefined, true);
    recordLongHorizonOutcome(board, board.get(task.id) ?? task, "cancelled");
    board.dependentsCancelled(task);
  },
  previewPlanLimits: ({ board, task, m }) => board.previewPlanLimits(task, m.preview, m.caps),
  approvePlan: async ({ board, task, m }) => {
    if (m.caps !== undefined) throw new Error("Review the updated limits before approving the plan.");
    const govern = m.governed == null ? undefined : () => board.govern(task, m.governed, (id) => profilesMod().pin(profileFiles(board), id), (ref) => councilMod().pinCouncil(councilFile(board), ref, (id) => profilesMod().pin(profileFiles(board), id)));
    await board.approvePlan(task, { preview: m.preview, pressureWatchers: m.pressureWatchers === true, govern });
  },
  editPlan: async ({ board, task }) => { await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(board.planFile(task))), { preview: false }); },
  report: async ({ board, task }) => { await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content: reportText(board, task), language: "markdown" }), { preview: true }); },
  council: ({ board, task }) => councilAction(board, task),
  pauseRun: ({ board, task }) => board.pauseRun(task),
  resumeRun: ({ board, task }) => board.resumeRun(task),
  stopRun: async ({ board, task, withAsked }) => {
    const n = board.liveRun(task).length;
    if (!n) return void vscode.window.showInformationMessage(`Entomatical: nothing in "${task.title}" is running.`);
    if (await vscode.window.showWarningMessage(`Stop ${n} session${n === 1 ? "" : "s"} in "${task.title}"? Worktrees and branches are kept.`, { modal: true, detail: withAsked() }, "Stop run") === "Stop run") board.stopRun(task);
  },
  archiveRun: async ({ board, task, withAsked }) => {
    board.mustOwn();
    const n = 1 + (board.runSummaryOf(task)?.children.length ?? 0);
    if (await vscode.window.showWarningMessage(`Archive "${task.title}"? ${n} cards leave the board; nothing is deleted.`, { modal: true,
      detail: withAsked("Its cards move to .entomatical/archive with the run's report. Archived runs at the foot of the Done column can restore them.") }, "Archive run") === "Archive run") await board.archiveRun(task);
  },
  reopen: ({ board, task }) => { if (board.reopenTask) board.reopenTask(task); else board.update(task, { status: "review", discarded: undefined }); },
  metaLordMuteCard: ({ board, task, m }) => board.setCardMetaLordMuted(task, !!m.muted),
  metaLordResetCard: ({ board, task }) => board.resetCardMetaLord(task),
  metaLordFinishAsk: ({ board, task, m }) => board.respondMetaLordFinishAsk(task, m.accept === true, typeof m.turn === "string" ? m.turn : undefined),
  delete: async ({ board, task, withAsked }) => {
    board.mustOwn();
    const subtasks = board.descendantsOf
      ? board.descendantsOf(task.id)
      : board.tasks.filter((t) => t.parentId === task.id || t.openedBy === task.id);
    const liveIds = new Set(board.live?.() ?? []);
    const isCardLive = (t: Task) => liveIds.has(t.id) || t.checks?.status === "running" || plans.has(t.id);
    const closeTab = async (t: Task) => { if (board.external) await closeClaudeTab(board, t); };
    if (subtasks.length) {
      const tree = [...subtasks, task];
      const n = subtasks.length, subLabel = `${n} subtask${n === 1 ? "" : "s"}`;
      const liveCount = tree.filter(isCardLive).length;
      const withWorktree = tree.filter((t) => !!t.branch && !t.adopted);
      const wtCount = withWorktree.length;
      const dirtyCount = (await Promise.all(withWorktree.map((t) => board.hasUncommitted(t).catch(() => false)))).filter(Boolean).length;
      const delAll = wtCount ? "Delete all and worktrees" : "Delete card and subtasks";
      const keepAll = "Delete cards, keep worktrees";
      const choices = wtCount ? [delAll, keepAll] : [delAll];
      const what = [
        liveCount ? `immediately kill ${liveCount} running ${liveCount === 1 ? "session" : "sessions"}` : "stop any active processes",
        `delete this card and ${subLabel}`,
        wtCount ? `delete ${wtCount} ${wtCount === 1 ? "worktree and branch" : "worktrees and branches"}` : "",
      ].filter(Boolean);
      const parts = [
        wtCount
          ? `"${delAll}" will ${what.slice(0, -1).join(", ")}, and ${what[what.length - 1]}.`
          : `This will ${what.join(" and ")}.`,
        ...(wtCount ? [`"${keepAll}" still stops all processes and removes the cards, but leaves their worktrees and branches on disk.`] : []),
        ...(dirtyCount ? [`${dirtyCount} ${dirtyCount === 1 ? "worktree has" : "worktrees have"} uncommitted or untracked changes that "${delAll}" will throw away.`] : []),
      ];
      const ok = await vscode.window.showWarningMessage(`Delete "${task.title}" and its ${subLabel}?`, { modal: true, detail: withAsked(parts.join("\n\n")) }, ...choices);
      if (!ok) return;
      const discardWorktree = wtCount > 0 && ok === delAll;
      const abortPlans = (cards: Task[]) => { for (const t of cards) plans.get(t.id)?.abort(planHelperMod().PLAN_CANCELLED); };
      if (board.removeAsync) {
        const runDelete = () => board.removeAsync(task, { includeSubtasks: true, discardWorktree, closeTab, onBeforeKill: abortPlans });
        if (vscode.window.withProgress) {
          await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `Entomatical: deleting "${task.title}" and ${subLabel}…` },
            runDelete,
          );
        } else {
          await runDelete();
        }
      } else {
        abortPlans(tree);
        for (const t of tree) {
          board.assertRemovable(t);
          if (discardWorktree && t.branch && !t.adopted) await board.finish(t, "discard");
          board.remove(t);
        }
      }
      return;
    }
    const keep = task.branch ? "Delete card, keep worktree" : "Delete", choices = task.branch ? [keep, "Delete card and worktree"] : [keep];
    const detail = [
      isCardLive(task) && "Its running process will be killed.",
      task.branch && await board.hasUncommitted(task) && `Its worktree has uncommitted or untracked changes. "Delete card and worktree" throws them away; "Delete card, keep worktree" leaves them in ${task.worktree}.`,
    ].filter(Boolean).join("\n\n") || undefined;
    const ok = await vscode.window.showWarningMessage(`Delete "${task.title}" from the board?`, { modal: true, detail: withAsked(detail) }, ...choices);
    if (!ok) return;
    plans.get(task.id)?.abort(planHelperMod().PLAN_CANCELLED);
    if (ok === "Delete card and worktree") {
      if (board.removeAsync) await board.removeAsync(task, { discardWorktree: true, closeTab });
      else { board.assertRemovable(task); await board.finish(task, "discard"); board.remove(task); }
    } else if (board.removeAsync) await board.removeAsync(task, { closeTab });
    else board.remove(task);
  },
};

async function handleMessage(board: Board | undefined, m: Record<string, unknown>, recordPrompt?: (id: string) => void, queuedStart = false, _from?: number, onCreated?: (id: string) => void) {
  const acct = handleAccountMessage(m);
  if (acct.matched) return acct.result;
  if (!board) return;
  const type = textStr(m.type);
  if (type in NON_TASK_HANDLERS) return NON_TASK_HANDLERS[type](board, m, recordPrompt, onCreated);
  const task = board.get(m.id);
  if (!task || !(type in TASK_HANDLERS)) return;
  const askedBy = m.askedBy && typeof m.askedBy === "object" ? m.askedBy as { id?: unknown; title?: unknown } : undefined;
  const asked = askedBy ? `Asked by card ${textStr(askedBy.id)} (${textStr(askedBy.title)}).` : undefined;
  const withAsked = (detail?: string) => (asked ? (detail ? `${asked}\n${detail}` : asked) : detail);
  return TASK_HANDLERS[type]({ board, task, m, recordPrompt, queuedStart, asked, withAsked });
}

/**
 * F187 (the user, 8 December 2026): a card's `board.js <verb> <id>` runs the target card's Focus button or menu item as handle() runs
 * his click. An action that asks him (a confirmation, a picker, the subtask composer) is started and answered at once, because the
 * CLI waits 20 s at most; its dialog says which card asked. Every other action is awaited and answers with the handler's own words.
 */
async function runUiAction(board: Board, view: BoardView, m: { type: import("./orchestrator").UiAction; id: string; title?: string; account?: string; askedBy: { id: string; title: string } }): Promise<{ ok: true; note: string } | { error: string }> {
  const o = orchestratorMod(), task = board.get(m.id);
  if (!task) return { error: `No card ${m.id}` };
  const label = o.UI_LABELS[m.type], on = `${label} on ${task.id} (${task.title})`;
  const msg: Record<string, unknown> = { type: m.type, id: task.id, askedBy: m.askedBy, ...(m.title !== undefined ? { title: m.title } : {}), ...(m.account !== undefined ? { account: m.account } : {}) };
  if (m.type === "open") {
    if (!task.cliEditorTab && !task.vscodeTerminal && (task.cardTerminal || (isAcpProvider(task.provider) && task.cardTerminalStarted))) {
      view.showBoard(); board.focusCardTerminal(task.id);
      return { ok: true, note: `${on}: its terminal on the board has the focus.` };
    }
    msg.quiet = true;
  }
  if (o.uiAsksUser(m.type, m.account)) {
    const confirm = ["finish", "merge", "discard", "delete", "stopRun", "archiveRun", "createPr"].includes(m.type);
    if (!confirm) void vscode.window.showInformationMessage(`Entomatical: asked by card ${m.askedBy.id} (${m.askedBy.title}): ${on}.`);
    if (m.type === "subtask") view.cardAction("subtask", task.id);
    else void report(handle(board, msg));
    return { ok: true, note: `Asked the user to ${confirm ? "confirm" : m.type === "subtask" ? "fill in" : "choose"}: ${on}.` };
  }
  try { await handle(board, msg); return { ok: true, note: `${on}: done.` }; }
  catch (e) { return { error: errMsg(e) }; }
}

const requirePrBoard = (repo: string) => {
  const pb = ensurePrBoard(undefined, repo);
  if (!pb) throw new Error("PR integration is not available.");
  return pb;
};

async function pushCardToPr(board: Board, task: Task): Promise<void> {
  if (!task.worktree || !task.branch) throw new Error("This card has no active worktree to push.");
  const pb = requirePrBoard(board.repo), remote = task.pullRequestRemote || pb.viewState().repo?.remote || "origin", targetBranch = task.pullRequestBranch || task.branch;
  const dirty = (await gitMod().git(task.worktree, ["status", "--porcelain"]).catch(() => "")).trim();
  if (dirty && await vscode.window.showWarningMessage(`Push committed changes on "${task.branch}" to ${remote}/${targetBranch}?`, { modal: true, detail: "This worktree has uncommitted changes that will not be pushed." }, "Push committed changes") !== "Push committed changes") return;
  const { headSha } = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Entomatical: pushing ${task.branch} to ${remote}/${targetBranch}` }, () => pb.pushBranch(task.worktree!, targetBranch, remote, { fromHead: true }));
  board.update(task, { pullRequestHead: headSha, pullRequestRemote: remote, pullRequestBranch: targetBranch });
  const prNum = prNumOf(task);
  if (prNum) void pb.refreshPrStatus(board.repo, prNum).catch(() => undefined);
  void vscode.window.showInformationMessage(`Entomatical: pushed ${headSha.slice(0, 7)} to ${remote}/${targetBranch}.`);
}

async function mergeCardPrFlow(board: Board, task: Task): Promise<void> {
  const prNum = prNumOf(task);
  if (!prNum) throw new Error("This card has no linked pull request number to merge.");
  const pb = requirePrBoard(board.repo), pp = prProviderMod();
  const detail = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Entomatical: checking PR #${prNum} before merge` }, () => pb.fetchDetail(board.repo, prNum));
  if (detail.state !== "OPEN") { void vscode.window.showInformationMessage(`Entomatical: PR #${prNum} is already ${detail.state.toLowerCase()}.`); return; }
  const prefix = pp.prDisplayPrefix(detail.host), short = pp.prShortTerm(detail.host);
  const methodPick = await vscode.window.showQuickPick([
    { label: "Squash and merge", method: "squash" as const, description: "Combine commits into one commit on base" },
    { label: "Create a merge commit", method: "merge" as const, description: "Keep all commits with a merge commit" },
    { label: "Rebase and merge", method: "rebase" as const, description: "Replay commits onto base" },
  ], { title: `Merge ${short} ${prefix}${prNum}: ${detail.title}`, placeHolder: "Choose merge strategy" });
  if (!methodPick) return;
  const lines = [`${pp.prTerm(detail.host)}: ${prefix}${detail.number} ${detail.title}`, `Branch: ${detail.headRefName} → ${detail.baseRefName}`, `Strategy: ${methodPick.label}`,
    detail.isDraft ? "Warning: this PR is marked as a Draft." : "", detail.reviewDecision ? `Review: ${detail.reviewDecision}` : "",
    detail.checksSummary ? `Checks: ${detail.checksSummary}` : "", detail.checksState === "FAILURE" ? "Warning: one or more checks are failing." : "",
    detail.mergeable === "CONFLICTING" ? "Warning: PR reports merge conflicts." : ""].filter(Boolean).join("\n");
  const confirm = await vscode.window.showWarningMessage(`Merge ${short} ${prefix}${detail.number}?`, { modal: true, detail: lines }, "Merge and delete branch", "Merge (keep branch)");
  if (confirm !== "Merge and delete branch" && confirm !== "Merge (keep branch)") return;
  const res = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Entomatical: merging PR #${prNum}` }, () => pb.mergePr(board.repo, prNum, { method: methodPick.method, deleteBranch: confirm === "Merge and delete branch" }));
  void vscode.window.showInformationMessage(`Entomatical: ${res.message}`);
}

async function createCardFromPrFlow(board: Board, number: number, mode: "review" | "work"): Promise<string | undefined> {
  const pb = requirePrBoard(board.repo), pp = prProviderMod();
  const { pr, context } = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Entomatical: loading PR #${number}` }, () => pb.fetchContext(board.repo, number, mode));
  const title = `${mode === "review" ? "Review " : ""}${pp.prShortTerm(pr.host)} ${pp.prDisplayPrefix(pr.host)}${pr.number}: ${pr.title}`.slice(0, 120);
  const lastUsed = workspaceMemo?.get<{ account?: string; model?: string; effort?: string }>(LAST_USED_KEY);
  return addCard(board, {
    title, prompt: context, account: lastUsed?.account || claudeDefaultName() || "", parentId: "",
    model: lastUsed?.model || "", effort: lastUsed?.effort || "", completion: undefined, name: false,
    step: { pullRequest: pr.url, pullRequestNumber: pr.number, pullRequestHost: pr.host, pullRequestTitle: pr.title, pullRequestMode: mode,
      pullRequestBranch: pr.headRefName || undefined, pullRequestRemote: pb.viewState().repo?.remote || "origin", pullRequestBase: pr.baseRefName || undefined, baseBranch: pr.baseRefName || undefined },
  });
}

const safeHttpUrl = (u: unknown, trim = false): string | undefined => { const s = typeof u === "string" ? (trim ? u.trim() : u) : ""; return /^https?:\/\//i.test(s) ? s : undefined; };
const prTaskInput = (board: Board, task: Task) => ({
  id: task.id, title: task.title, prompt: task.prompt, branch: task.branch, baseBranch: task.baseBranch,
  worktree: task.worktree, summary: board.finalReply?.(task), pullRequestBase: task.pullRequestBase, github: task.github,
});
async function finishCreatedPr(board: Board, target: Task | undefined, taskTitle: string, created: Awaited<ReturnType<import("./pr-board").PrBoard["createPr"]>>,
  meta: { title: string; head?: string; remote: string; base?: string }, beforeToast?: (prNum: number | undefined) => void): Promise<void> {
  const pp = prProviderMod(), prNum = created.number ?? pp.parsePrNumberFromUrl(created.url);
  if (target) board.update(target, { pullRequest: created.url, ...(prNum ? { pullRequestNumber: prNum } : {}), pullRequestHost: created.host, pullRequestTitle: meta.title, pullRequestBranch: meta.head, pullRequestRemote: meta.remote, ...("base" in meta ? { pullRequestBase: meta.base } : {}), ...(created.headSha ? { pullRequestHead: created.headSha } : {}) });
  beforeToast?.(prNum);
  const label = prNum ? `${pp.prTerm(created.host)} ${pp.prDisplayPrefix(created.host)}${prNum}` : pp.prTerm(created.host), safeUrl = safeHttpUrl(created.url);
  if (await vscode.window.showInformationMessage(`Entomatical: ${label} created for "${taskTitle}".`, ...(safeUrl ? ["Open PR"] : [])) === "Open PR" && safeUrl) void vscode.env.openExternal(vscode.Uri.parse(safeUrl));
}

async function createGithubPrFlow(board: Board, task: Task, askedBy?: string): Promise<void> {
  if (!task.branch || task.discarded || task.adopted) throw new Error("This card has no branch eligible for a pull request.");
  const pb = requirePrBoard(board.repo), pp = prProviderMod();
  const preview = await pb.previewPr(board.repo, prTaskInput(board, task));
  if (preview.error) throw new Error(preview.error);
  if (preview.existingPr?.state === "OPEN") {
    const ex = preview.existingPr, safeUrl = safeHttpUrl(ex.url);
    board.update(task, { pullRequest: ex.url, pullRequestNumber: ex.number, pullRequestHost: ex.host, pullRequestTitle: ex.title, pullRequestBranch: preview.head, pullRequestRemote: preview.repo?.remote || "origin", pullRequestBase: ex.baseRefName || preview.base });
    const pick = await vscode.window.showInformationMessage(`Entomatical: ${pp.prTerm(ex.host)} ${pp.prDisplayPrefix(ex.host)}${ex.number} already exists for branch '${preview.head}'.`, ...(safeUrl ? ["Open PR"] : []), ...(task.worktree ? ["Push new commits"] : []));
    if (pick === "Push new commits") await pushCardToPr(board, task); else if (pick === "Open PR" && safeUrl) void vscode.env.openExternal(vscode.Uri.parse(safeUrl));
    return;
  }
  if (preview.commitCount === 0) { void vscode.window.showWarningMessage(`Entomatical: Cannot create a pull request for '${preview.head}': no commits ahead of '${preview.base}'. Commit your changes first.`); return; }
  const commitLines = preview.commits.slice(0, 5).map((c) => `- ${c.sha} ${c.subject || "(no subject)"}`);
  if (preview.commitCount > 5) commitLines.push(`… and ${preview.commitCount - 5} more`);
  const needsPush = preview.pushed === false || (preview.unpushedCount ?? 0) > 0;
  const detail = [askedBy ?? "", preview.repo?.nameWithOwner ? `Repository: ${preview.repo.nameWithOwner} (${pp.prHostLabel(preview.repo.host)})` : "",
    `Branch: ${preview.head} → ${preview.base}`, `Commits: ${preview.commitCount}`, ...commitLines, `Title: ${preview.proposedTitle}`, ...preview.warnings.map((w) => `Warning: ${w}`)].filter(Boolean).join("\n");
  const priLabel = needsPush ? "Push & Create PR" : "Create PR", draftLabel = needsPush ? "Push & Create Draft PR" : "Create Draft PR";
  const pick = await vscode.window.showWarningMessage(`Create pull request for "${task.title}"?`, { modal: true, detail }, priLabel, draftLabel);
  if (pick !== priLabel && pick !== draftLabel) return;
  const remote = preview.repo?.remote || task.pullRequestRemote || "origin";
  const created = await pb.createPr(board.repo, { head: preview.head!, base: preview.base, title: preview.proposedTitle, body: preview.proposedBody, draft: pick === draftLabel, push: needsPush, gitCwd: task.worktree || board.repo, remote });
  await finishCreatedPr(board, task, task.title, created, { title: preview.proposedTitle, head: preview.head, remote, base: preview.base });
}

async function runGithubCreatePrCommand(board: Board | undefined, taskId?: string): Promise<void> {
  if (!board) { void vscode.window.showWarningMessage(NO_REPO_WARN); return; }
  if (taskId) { const t = board.get(taskId); if (!t) throw new Error("The selected card is no longer available."); await createGithubPrFlow(board, t); return; }
  const eligible = board.tasks.filter((t) => (t.status === "review" || t.status === "done") && !!t.branch && !t.discarded && !t.adopted);
  if (!eligible.length) { void vscode.window.showInformationMessage("Entomatical: no Review or Done card with a branch is available to create a pull request."); return; }
  const task = eligible.length === 1 ? eligible[0] : (await vscode.window.showQuickPick(eligible.map((t) => ({ label: t.title, description: `${t.branch} (${t.status})`, task: t })), { title: "Create Pull Request", placeHolder: "Pick a Review or Done card to create a pull request for" }))?.task;
  if (task) await createGithubPrFlow(board, task);
}

let extensionRoot = "", loadedExtVersion = "", loadedExtId = "", plannerMethodText: string | undefined;
function plannerMethod(): string {
  return plannerMethodText ??= tryOr(() => fs.readFileSync(path.join(extensionRoot, "docs", "orchestrator", "PLANNER.md"), "utf8"), planHelperMod().PLAN_METHOD_FALLBACK);
}
const plannerPreviews = new Map<string, { key: string; text: string }>();
function plannerPrompt(board: Board | undefined): string {
  return tryOr(() => {
    if (!board) return "";
    const total = (board.capsOf?.() ?? { total: 100 }).total;
    const stamp = tryOr(() => { const s = fs.statSync(path.join(board.repo, "workflows", "checks.json")); return `${s.mtimeMs}:${s.size}`; }, "none");
    const key = `${stamp}|${total}`, hit = plannerPreviews.get(board.repo);
    if (hit?.key === key) return hit.text;
    const text = planHelperMod().planPrompt(plannerMethod(), { catalogue: checksMod().catalogueOrNone(board.repo), maxSteps: total });
    plannerPreviews.set(board.repo, { key, text });
    return text;
  }, "");
}

const plans = new Map<string, AbortController>();
function planAnswers(raw: unknown, asked: PlanHelp["questions"] = []): PlanAnswered[] {
  return Array.isArray(raw) ? asked.slice(0, 3).map((q, i) => ({ question: q.question, answer: (typeof raw[i] === "string" ? (raw[i] as string).trim().slice(0, 4000) : "") || "(no answer: decide it yourself and record the choice as an assumption)" })) : [];
}
async function planCard(board: Board, task: Task, opts: { answers?: PlanAnswered[] } = {}): Promise<void> {
  const ph = planHelperMod();
  board.mustOwn();
  if (plans.has(task.id)) throw new Error("A planner is already running for this card.");
  if (task.sessionId || task.status !== "queued") throw new Error("Plan first works on a card that has not started.");
  if (task.orchestrator || task.openedBy || task.planRun || task.workflow) throw new Error("Plan first is for a task you add yourself.");
  let controller!: AbortController, tab: ReturnType<HelperTabs["start"]> | undefined;
  const requestId = cryptoMod().randomUUID(), at = new Date().toISOString();
  const answered = [...(task.planHelp?.answered ?? []), ...(opts.answers ?? [])], previous = task.planFile;
  const log = errorLogMod().startRun(board.dir, "plan", { id: task.id, title: task.title }, { provider: task.provider ?? "claude", account: task.account }, "Choosing the planner");
  const keep = (fields: Partial<PlanHelp>) => {
    const now = board.get(task.id);
    if (now?.planHelp?.requestId === requestId) board.update(now, { planHelp: { ...now.planHelp, ...fields } });
    return now;
  };
  try {
    await runTimedHelper({ timeoutMs: 1_800_000, timeoutReason: ph.PLAN_TIMEOUT, onController: (c) => { controller = c; plans.set(task.id, c); } }, async (signal) => {
      board.update(task, { planHelp: { requestId, at, state: "running", ...(answered.length ? { answered } : {}) } });
      const { policy, error } = resolveHelperPolicy(board, "plan", task.account);
      const acp = !!policy && isAcpProvider(policy.provider);
      tab = tabs().start(`${task.id}:plan`, { requestId, kind: "plan", target: task.id, title: helperTabMod().helperTitle("plan", task.title), draft: task.prompt,
        answers: answered.map((a) => `Q: ${a.question}\nA: ${a.answer}`).join("\n\n"), cancel: () => controller.abort(ph.PLAN_CANCELLED),
        detail: !policy ? String(task.account ?? "") : acp ? `${policy.model || "Uses the agent's default model"} · ${policy.account}` : `${policy.model} · ${policy.effort} effort · ${policy.account}` });
      if (!policy) throw error;
      tab.line(`Model: ${policy.source}.`);
      keep({ account: policy.account, model: policy.model || undefined, effort: policy.effort || undefined });
      log.set({ provider: policy.provider ?? "claude", account: policy.account, model: policy.model || "(the agent's default)", effort: policy.effort || "(default)" });
      const route = { ...helperRoute(board, policy.account, policy.provider), model: policy.model, effort: policy.effort || undefined };
      const catalogue = checksMod().readCatalogue(board.repo), context = acp ? refineContextMod().refinementContext(board.repo) : "", dir = helperRunDir(board.dir);
      log.stage("Calling the planner"); log.set({ receipt: path.join(dir, "plan-receipt.json") });
      const result = await ph.planTask({ dir, repo: board.repo, task: task.prompt, method: plannerMethod(), catalogue, maxSteps: board.capsOf().total, context, answered, route,
        settings: { account: task.account, model: task.model, effort: task.effort, permission: task.permission },
        check: (raw) => { const v = board.checkPlan(raw, undefined, catalogue); return "errors" in v ? v.errors : []; },
        save: (plan) => ph.savePlanFile(board.repo, plan, task.id), signal, progress: tab });
      log.set({ receipt: result.receipt });
      if (result.note) { useFallbackAccount(result.configDir ?? "", route.configDir, result.note); tab.line(result.note); }
      const used = helperTabMod().usageNote(result.usage), view = ph.planView(result);
      tab.finish({ ...view, notes: [...view.notes, ...(used ? [used] : [])] }, result.model);
      const base = { model: result.model, summary: result.summary, assumptions: result.assumptions, error: undefined };
      if (result.kind === "questions") {
        keep({ ...base, state: "questions", questions: result.questions });
        void vscode.window.showWarningMessage(`Entomatical: the planner has ${result.questions.length === 1 ? "a question" : "questions"} about "${task.title}". Answer on its card.`);
      } else {
        const now = board.get(task.id);
        if (now?.planHelp?.requestId === requestId) {
          board.update(now, { planFile: result.saved.rel, planHelp: { ...now.planHelp, ...base, state: "written", questions: undefined, file: result.saved.rel, steps: result.steps,
            committed: result.saved.committed, uncommitted: result.saved.uncommitted, dropped: result.dropped } });
          if (previous && previous !== result.saved.rel) try { planMod().archivePlanFile(board.repo, previous, task.id); } catch { /* */ }
        }
        void vscode.window.showInformationMessage(`Entomatical: the plan for "${task.title}" is ready (${result.steps} step${result.steps === 1 ? "" : "s"}). Its card has Run this plan now.`);
      }
      log.end();
    });
  } catch (e) {
    const reason = controller.signal.reason, error = controller.signal.aborted && typeof reason === "string" ? reason : errMsg(e);
    tab?.fail(error, reason === ph.PLAN_CANCELLED);
    try { keep({ state: reason === ph.PLAN_CANCELLED ? "cancelled" : "failed", error }); } catch { /* takeover */ }
    const outcome = !controller.signal.aborted ? undefined : reason === ph.PLAN_CANCELLED ? "cancelled" : reason === ph.PLAN_INTERRUPTED ? "interrupted" : reason === ph.PLAN_TIMEOUT ? "timeout" : undefined;
    log.failed(e, { message: error, ...(outcome ? { outcome } : {}) });
    if (reason !== ph.PLAN_CANCELLED && reason !== ph.PLAN_INTERRUPTED) void vscode.window.showErrorMessage(`Entomatical: planning "${task.title}" failed. ${error}`);
  } finally { plans.delete(task.id); }
}

const pointsLabel = (points?: number | null) => typeof points === "number" ? `${points} pp` : "unknown";
function reportText(board: Board, master: import("./board").Task): string {
  const run = board.runSummaryOf(master);
  const rows = (run?.children ?? []).map((c) => `| ${c.title} | ${c.id} | ${c.status}${c.interrupted ? " (interrupted)" : ""}${c.takenOver ? " (taken over)" : ""} | ${pointsLabel(c.points)} |`);
  return [`# Run report: ${master.title} (${master.id})`, "", `Plan: ${board.planFile(master)}`, "", "## Final reply", "", board.finalReply(master) ?? "(none yet)", "",
    "## Cards", "", "| Card | Id | Status | Cost |", "|---|---|---|---|", ...rows, "", `Total: ${run?.done ?? 0} done of ${run?.children.length ?? 0}, ${pointsLabel(run?.points)}.`, ""].join("\n");
}

/** the user, 28 Oct 2026: a call answered by a fallback account after a usage limit makes that account the default, so later calls start there. */
function useFallbackAccount(configDir: string, from: string, note?: string) {
  if (sessionsMod().sameFolder(configDir, from) || sessionsMod().sameFolder(configDir, accountsMod().activeConfigDir())) {
    if (note) void vscode.window.showInformationMessage(`Entomatical: ${note}`);
    return;
  }
  const name = (dir: string) => (dir ? path.basename(dir) : "~/.claude");
  void accountsMod().useAccount(configDir).then(() => vscode.window.showInformationMessage(`Entomatical: ${name(from)} hit a usage limit; ${name(configDir)} is now the default account.`),
    (e) => vscode.window.showWarningMessage(`Entomatical: ${name(configDir)} answered after a usage limit but could not become the default account. ${errMsg(e)}`));
}

const isAcpProvider = (provider: unknown) => provider === "grok" || provider === "antigravity";
function acpAccountOf(board: Board | undefined, name: unknown) {
  const a = board?.accountList?.().find((x) => x.name === name && isAcpProvider(x.provider));
  return a ? { name: a.name, provider: a.provider as "grok" | "antigravity", configDir: a.configDir ?? "", via: { acp: a.provider as "grok" | "antigravity" } } : undefined;
}
const acpLabel = (provider: "grok" | "antigravity") => (provider === "grok" ? "Grok" : "Antigravity");
function helperRoute(board: Board, account: string | undefined, provider: string | undefined): { configDir: string; via?: TextVia; fallback: string[] } {
  const acp = acpAccountOf(board, account);
  if (acp) return { configDir: acp.configDir, via: acp.via, fallback: [] };
  if (provider === "codex") return { configDir: board.accountList().find((a) => a.provider === "codex" && a.name === account)?.configDir ?? "", via: codexMod().codexTextPath(), fallback: [] };
  const configDir = board.configDirOf({ account, provider } as Task);
  return { configDir, fallback: sessionsMod().otherAccountDirs(configDir) };
}
const acpHelperAccounts = (board: Board | undefined) => (board?.accountList?.() ?? []).filter((a) => isAcpProvider(a.provider)).map((a) => ({ name: a.name, provider: a.provider as "grok" | "antigravity" }));
function resolveHelperPolicy(board: Board, action: "refine" | "plan", account: unknown): { policy: ReturnType<ReturnType<typeof textActionsMod>["helperPolicy"]>; error?: undefined } | { policy?: undefined; error: unknown } {
  try {
    return { policy: textActionsMod().helperPolicy(pickedAccount(board, action, account), boardMod().accounts().map((a) => a.name),
      { accounts: codexMod().codexAccounts().map((a) => a.name), models: codexMod().codexModels() }, acpHelperAccounts(board), currentActionPicks()[action]) };
  } catch (error) { return { error }; }
}
const claudeDefaultName = (): string | undefined => boardMod().accounts?.()?.find((a) => !a.provider && (sessionsMod().sameFolder?.(a.configDir ?? "", accountsMod().activeConfigDir?.() ?? "") ?? false))?.name;
function acpCatalogsOf(board: Board) {
  const out: Record<string, { at: string; models: [string, string][]; efforts: [string, string][]; ask: string | null }> = {};
  for (const a of board.accountList()) {
    if (!isAcpProvider(a.provider)) continue;
    const seen = board.acpCatalog(a);
    if (!seen) continue;
    const pairs = (category: string): [string, string][] => seen.options.find((o) => o.category === category)?.values.map((v): [string, string] => [v.value, v.name]) ?? [];
    out[a.name] = { at: seen.at, models: pairs("model"), efforts: pairs("thought_level"), ask: board.acpAskMode(a) ?? null };
  }
  return out;
}
function helperModels(): { claude: string; codex?: string } {
  const out: { claude: string; codex?: string } = { claude: `${helperName("fable")} · max effort` };
  const codex = codexMod().codexAccounts()[0];
  if (codex) try { const p = textActionsMod().helperPolicy(codex.name, [], { accounts: [codex.name], models: codexMod().codexModels() }); out.codex = `${modelsMod().modelLabel("codex", p.model)} · ${p.effort} effort`; } catch { /* */ }
  return out;
}
function executorLine(board: Board, m: Record<string, unknown>): string {
  const acp = board.accountList?.().find((a) => a.name === m.account && isAcpProvider(a.provider));
  const provider = acp?.provider ?? (codexMod().codexAccounts().some((a) => a.name === m.account) ? "codex" : "claude");
  return refineContextMod().newExecutorLine(provider, typeof m.model === "string" ? m.model : undefined);
}

const helperName = (model: string) => modelsMod().claudeLabel(model);
type HelperKindOf = "claude" | "codex" | "grok" | "antigravity";
const helperKindOf = (provider: unknown): HelperKindOf => (provider === "codex" || provider === "grok" || provider === "antigravity" ? provider : "claude");
const RULE_DEFAULT = { model: "fable", effort: "high" };

async function prepareRule(board: Board, prompt: string, account: string, commands: boolean) {
  const pick = RULE_DEFAULT, acp = acpAccountOf(board, account), chosen = boardMod().accounts().find((a) => a.name === account);
  const configDir = acp ? acp.configDir : chosen && !chosen.provider ? board.configDirOf({ account } as import("./board").Task) : accountsMod().activeConfigDir();
  const fallback = acp ? [] : sessionsMod().otherAccountDirs(configDir), dir = helperRunDir(board.dir), name = helperName(pick.model);
  const writer = acp ? `the agent's default model on ${acp.name}` : `${name} at ${pick.effort} effort`;
  return runTimedHelper({ timeoutMs: 30_000, progress: { title: `Entomatical: Done when, ${writer}`, cancellable: true } }, async (signal, isTimedOut, reportProgress) => {
    try {
      const ta = textActionsMod(), chk = checksMod(), context = await jobsMod().projectContextAsync(board.repo);
      const r = await ta.completionRule(path.join(dir, "rule"), prompt, context, { configDir, fallbackConfigDirs: fallback, ...(acp ? { via: acp.via } : pick) }, signal,
        (step) => reportProgress?.(step), commands, commands ? chk.readCatalogue(board.repo) : undefined);
      const last = r.answered.at(-1);
      if (last) useFallbackAccount(last.configDir, configDir, last.note);
      void vscode.window.showInformationMessage(acp ? `Entomatical: ${acpLabel(acp.provider)} wrote when the task is done on ${acp.name}.` : `Entomatical: ${name} wrote when the task is done at ${pick.effort} effort.`);
      if (commands && r.dropped.length) void vscode.window.showWarningMessage(`Entomatical: these check commands could change files or reach the network, so they were left out: ${r.dropped.join(" · ")}`);
      const { kept, refused } = chk.limitToCatalogue(r.rule.commands, chk.readCatalogue(board.repo));
      if (commands && refused.length) void vscode.window.showWarningMessage(`Entomatical: these checks are not in workflows/checks.json, so they were left out: ${refused.join(" · ")}`);
      const rule = { ...r.rule, commands: kept };
      return { prompt: ta.withRule(prompt, rule), completion: { commands: rule.commands, doneWhen: rule.doneWhen, goal: rule.goal, writer: r.writer, effort: r.effort, ...(r.rule.promptVersion ? { promptVersion: r.rule.promptVersion } : {}) } };
    } catch (e) {
      const why = !signal.aborted ? errMsg(e) : isTimedOut() ? "Writing it took more than 30 s." : "Writing it was cancelled.";
      void vscode.window.showWarningMessage(`Entomatical: the task starts without a Done when. ${why}`);
      return { prompt, completion: undefined };
    }
  });
}

function titleRun(board: Board, task: Pick<import("./board").Task, "account" | "provider">, pick?: ActionPick) {
  const named = pick?.account ? board.accountList?.().find((a) => a.name === pick.account) : undefined;
  const account = named ? named.name : task.account, acp = acpAccountOf(board, account);
  const kind: HelperKindOf = acp ? acp.provider : helperKindOf(named ? named.provider : task.provider);
  const run = actionPicksMod().applyPick(kind, pick, () => kind === "claude" ? { model: "haiku", effort: "low" } : kind === "codex" ? { model: lunaModel(), effort: "low" } : { model: "", effort: "" }, codexMod().codexModels());
  const route = helperRoute(board, account, kind === "claude" ? undefined : kind);
  const namer = acp ? (run.model ? `${acp.name} (${run.model})` : acp.name) : kind === "codex" ? (run.picked ? modelsMod().modelLabel("codex", run.model) : "Luna") : helperName(run.model);
  return { kind, account, route, model: run.model, effort: run.effort, namer, says: run.effort && (kind === "claude" || run.picked) ? `${namer} at ${run.effort} effort` : namer };
}

async function autoTitle(board: Board, task: import("./board").Task, pick?: ActionPick) {
  const title = await titleFor(board, task, pick), current = board.get(task.id);
  if (title !== undefined && current && !current.named) {
    board.update(current, { title, named: true });
    if (current.provider === "codex") void board.syncCodexTitle?.(current);
  }
}

async function titleFor(board: Board, task: import("./board").Task, pick?: ActionPick): Promise<string | undefined> {
  let run: ReturnType<typeof titleRun> | undefined, failed: unknown;
  try { run = titleRun(board, task, pick); } catch (e) { failed = e; }
  const namer = run?.namer ?? "Luna", status = vscode.window.setStatusBarMessage?.(`Entomatical: naming the task with ${run?.says ?? namer}…`);
  try {
    return await runTimedHelper({ timeoutMs: 45_000 }, async (signal) => {
      if (!run) throw failed;
      const { configDir, via, fallback } = run.route;
      const result = await textActionsMod().generateText(helperRunDir(board.dir), "title", task.prompt.slice(0, 5000), configDir, run.model, "", signal, run.effort || undefined, via, fallback);
      if (result.note) useFallbackAccount(result.configDir ?? "", configDir, result.note);
      return result.value.title;
    });
  } catch (e) {
    vscode.window.showWarningMessage(`Entomatical: the task starts under its prompt's first line; ${namer} did not name it. ${errMsg(e)}`);
    return undefined;
  } finally { status?.dispose(); }
}

function lunaModel(): string {
  const found = modelsMod().tryResolve("codex", "luna", codexMod().codexModels().filter((m) => !m.hidden).map((m) => m.model));
  if (!found) throw new Error("The signed-in Codex CLI did not advertise a Luna model.");
  return found;
}

const generatingTitles = new WeakMap<Board, Set<string>>();
const activeTitleRuns = (board: Board): Set<string> => { let s = generatingTitles.get(board); if (!s) generatingTitles.set(board, s = new Set()); return s; };
const isTitleBusy = (task: Pick<Task, "status">): boolean => task.status === "running" || task.status === "needs-input";

function notifyPendingTitle(board: Board, task: Task, stateText?: string): void {
  const why = stateText ?? (task.status === "running" ? "is running" : "is waiting for input");
  void Promise.resolve(vscode.window.showInformationMessage(`Entomatical: "${task.title}" ${why}. It will rename as soon as it becomes idle.`, "Cancel")).then((choice) => {
    if (choice !== "Cancel") return;
    const cur = board.get(task.id);
    if (cur?.pendingTitle) board.update(cur, { pendingTitle: undefined });
  });
}

function drainPendingTitles(board: Board): void {
  if (disposedBoards.has(board) || (typeof board.isOwner === "function" && !board.isOwner())) return;
  const active = activeTitleRuns(board);
  for (const task of board.tasks) if (task.pendingTitle && !isTitleBusy(task) && !active.has(task.id)) void report(generateAndApplyTitle(board, task));
}

async function generateAndApplyTitle(board: Board, task: Task): Promise<void> {
  const active = activeTitleRuns(board);
  if (active.has(task.id) || disposedBoards.has(board)) return;
  active.add(task.id);
  let title: string | undefined, previous = task.title, reopenHint = false;
  try {
    if (!board.isOwner()) throw new Error("Generate this title in the window that owns the board.");
    const currentStart = board.get(task.id);
    if (!currentStart || isTitleBusy(currentStart)) return;
    if (currentStart.pendingTitle) board.update(currentStart, { pendingTitle: undefined });
    previous = currentStart.title;
    const acp = acpAccountOf(board, currentStart.account), titlePick = currentActionPicks().title;
    const run = titlePick ? titleRun(board, currentStart, titlePick) : undefined;
    const configDir = run ? run.route.configDir : acp ? acp.configDir : currentStart.provider ? accountsMod().activeConfigDir() : board.configDirOf(currentStart);
    const progressTitle = run ? (run.kind === "grok" || run.kind === "antigravity" ? `Entomatical: generating title on ${run.says}` : `Entomatical: generating title with ${run.says}`)
      : acp ? `Entomatical: generating title on ${acp.name}` : "Entomatical: generating title with Haiku";
    const result = await runTimedHelper({ timeoutMs: 120_000, progress: { title: progressTitle, cancellable: true } }, (signal) =>
      textActionsMod().generateText(helperRunDir(board.dir), "title", `${currentStart.prompt.slice(0, 5000)}\nLatest activity: ${(board.lastReply(currentStart) || "").slice(0, 800)}`, configDir, run ? run.model : acp ? "" : "haiku", "", signal, run ? run.effort || undefined : undefined,
        run ? run.route.via : acp?.via, run ? run.route.fallback : acp ? [] : sessionsMod().otherAccountDirs(configDir)));
    if (result.note) useFallbackAccount(result.configDir ?? "", configDir, result.note);
    const current = board.get(task.id);
    if (!current || current.title !== previous) throw new Error("The title changed while generation ran. Your newer title was preserved.");
    if (current.sessionId && !current.provider && isTitleBusy(current)) {
      board.update(current, { pendingTitle: { requestedAt: Date.now() } });
      notifyPendingTitle(board, current, "became busy again");
      return;
    }
    const generated = result.value.title;
    if (!generated) throw new Error("No title was returned.");
    title = generated;
    await applyGeneratedTitle(board, current, generated);
    reopenHint = !current.provider && (!!current.panel || !!current.adopted);
  } finally { active.delete(task.id); }
  if (title !== undefined) {
    const savedTitle = title, prevTitle = previous;
    void Promise.resolve(vscode.window.showInformationMessage(`Entomatical: title saved as “${savedTitle}”.${reopenHint ? " Reopen the Claude tab if needed." : ""}`, "Undo")).then(async (undo) => {
      const forUndo = undo === "Undo" ? board.get(task.id) : undefined;
      if (forUndo && forUndo.title === savedTitle) await report(applyGeneratedTitle(board, forUndo, prevTitle));
    });
  }
}

async function applyGeneratedTitle(board: Board, task: import("./board").Task, title: string) {
  if (!board.isOwner()) throw new Error("Board ownership changed; the generated title was not applied.");
  if (!task.sessionId || task.provider === "codex" || task.provider === "grok" || task.provider === "antigravity") {
    board.update(task, { title, named: true });
    if (task.provider === "codex" && typeof board.syncCodexTitle === "function") await board.syncCodexTitle(task);
    else await board.nameThread(task);
    return;
  }
  if (isTitleBusy(task)) throw new Error("The session became busy; retry the title when it is idle.");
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

const WIN = process.platform === "win32", LINUX = process.platform === "linux";
const WRAPPER = path.join(os.homedir(), ".entomatical", WIN ? "entomatical-claude.exe" : "entomatical-claude");
const wrapperFiles = (): [string, string][] => [
  ["relay-core.js", path.join(path.dirname(WRAPPER), "relay-core.js")],
  ...(WIN
    ? [["entomatical-claude.js", path.join(path.dirname(WRAPPER), "entomatical-claude.js")], ["entomatical-claude.exe", WRAPPER],
      ["entomatical-codex.js", path.join(path.dirname(WRAPPER), "entomatical-codex.js")], ["entomatical-claude.exe", codexRelayMod().RELAY]] as [string, string][]
    : [["entomatical-claude.js", WRAPPER], ["entomatical-codex.js", codexRelayMod().RELAY], ["entomatical-grok.js", providerPanelMod().GROK_RELAY]] as [string, string][]),
];
const INNER = path.join(path.dirname(WRAPPER), "inner-wrapper");
let state: vscode.Memento;
let workspaceMemo: vscode.Memento | undefined;
const LAST_USED_KEY = "newTaskLastUsed", CARD_LAYOUT_KEY = "cardLayout";
let actionPicks: ActionPicks = {};
function currentActionPicks(): ActionPicks {
  const ap = actionPicksMod();
  if (typeof ap.hasStoredPicks === "function" && ap.hasStoredPicks(state)) actionPicks = ap.loadActionPicks(state);
  return actionPicks;
}
function pickedAccount(board: Board | undefined, action: ActionKey, own: unknown): unknown {
  const named = currentActionPicks()[action]?.account;
  return named && (board?.accountList?.() ?? []).some((a) => a.name === named) ? named : own;
}

let devWrapper: string | undefined;
function sameFile(a: string, b: string) {
  const norm = (p: string) => { const r = tryOr(() => fs.realpathSync.native(p), path.resolve(p)); return WIN ? r.toLowerCase() : r; };
  return norm(a) === norm(b);
}
let ownRelay: string | undefined;
let settingRelay = false;
let settingRelayTimer: ReturnType<typeof setTimeout> | undefined;
function clearSettingRelay() {
  settingRelay = false;
  if (settingRelayTimer !== undefined) { clearTimeout(settingRelayTimer); settingRelayTimer = undefined; }
}
async function writeInnerAtomic(filePath: string, data: string): Promise<void> {
  const tmp = `${filePath}.${process.pid}.${cryptoMod().randomBytes(4).toString("hex")}.tmp`;
  let renamed = false;
  try {
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(tmp, data);
    for (let attempt = 1; ; attempt++) {
      try { await fs.promises.rename(tmp, filePath); renamed = true; return; }
      catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (attempt >= 4 || (code !== "EPERM" && code !== "EBUSY")) throw err;
        await new Promise<void>((r) => { const t = setTimeout(r, 50 * attempt); t.unref?.(); });
      }
    }
  } finally { if (!renamed) try { await fs.promises.rm(tmp, { force: true }); } catch { /* */ } }
}
const inspectGlobal = <T>(c: vscode.WorkspaceConfiguration | undefined, key: string): T | undefined =>
  typeof c?.inspect === "function" ? c.inspect<T>(key)?.globalValue : c?.get<T>(key);
const overrideSource = (c: vscode.WorkspaceConfiguration, key: string) => {
  const seen = typeof c.inspect === "function" ? c.inspect<string>(key) : undefined;
  return seen?.workspaceFolderValue !== undefined ? "a folder setting (.vscode/settings.json of this window's folder)"
    : seen?.workspaceValue !== undefined ? "a workspace setting (this window's workspace or .vscode/settings.json)" : "a setting Entomatical cannot see";
};
const firstLine = (file: string): string => tryOr(() => fs.readFileSync(file, "utf8").split(/\r?\n/)[0].trim(), "");
const isFile = (f: string) => tryOr(() => fs.statSync(f).isFile(), false);
const isRelay = (f: string | null | undefined) => !!f && (path.resolve(f) === codexRelayMod().RELAY || sameFile(f, codexRelayMod().RELAY) || (!!ownRelay && sameFile(f, ownRelay)));
const relayIsOn = () => isRelay(cfg("chatgpt")?.get<string | null>("cliExecutable")?.trim());
const relayInner = (): string | undefined => { const f = firstLine(codexRelayMod().CODEX_INNER); return f && isFile(f) ? f : undefined; };

function configuredMemoryLimit(provider: Provider): string | undefined {
  if (!LINUX) return undefined;
  const setting = inspectGlobal<Partial<Record<Provider, unknown>>>(cfg(), "memory");
  const meminfo = setting?.[provider] === "auto" ? tryOr(() => fs.readFileSync("/proc/meminfo", "utf8"), "") : "";
  return memoryMod().memoryLimit(setting, provider, meminfo);
}

const MEMORY_WARNED_KEY = "memoryWithoutWrapperWarned";
function warnMemoryWithoutWrapper() {
  const setting = inspectGlobal<Record<string, unknown>>(cfg(), "memory"), inner = innerOf(WRAPPER);
  if (!Object.values(setting ?? {}).some(Boolean) || state.get(MEMORY_WARNED_KEY)) return;
  if (inner && fs.existsSync(inner) && !path.basename(inner).startsWith("entomatical-claude")) return;
  void state.update(MEMORY_WARNED_KEY, true);
  void vscode.window.showWarningMessage("Entomatical: entomatical.memory sets no memory limit on this machine. Entomatical only hands the value, as CLAUDE_SCOPE_MEM_MAX, to a process wrapper of your own (the one recorded in ~/.entomatical/inner-wrapper), and none is recorded.");
}

function relayInnerContents(inner: string, provider: "codex" | "grok" = "codex"): string {
  const limit = configuredMemoryLimit(provider);
  return limit ? `${inner}\nmem=${limit}\n` : inner + "\n";
}

async function refreshRelayMemory() {
  for (const [file, provider] of [[codexRelayMod().CODEX_INNER, "codex"], [providerPanelMod().GROK_INNER, "grok"]] as const) {
    let before: string;
    try { before = fs.readFileSync(file, "utf8"); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; throw e; }
    const after = relayInnerContents(before.split(/\r?\n/, 1)[0], provider);
    if (after !== before) {
      const atomic = sessionsMod().writeFileAtomic;
      if (typeof atomic === "function") atomic(file, after); else await writeInnerAtomic(file, after);
    }
  }
}

async function turnOnRelay() {
  if (settingsOff() || !nodeOnPath()) return;
  const chatgpt = cfg("chatgpt")!, extension = vscode.extensions.getExtension("openai.chatgpt");
  if (chatgpt.get<boolean>("runCodexInWindowsSubsystemForLinux") || !extension || !fs.existsSync(codexRelayMod().RELAY) || relayIsOn()) return;
  const before = inspectGlobal<string | null>(chatgpt, "cliExecutable")?.trim();
  if (before && isFile(before) && !isRelay(before)) await writeInnerAtomic(codexRelayMod().CODEX_INNER, relayInnerContents(before));
  else if (!relayInner()) {
    const found = codexMod().installedBinary(), inner = path.isAbsolute(found) ? found : codexMod().bundledCodex(extension.extensionPath);
    if (!inner) return;
    await writeInnerAtomic(codexRelayMod().CODEX_INNER, relayInnerContents(inner));
  }
  await recordEarlier(chatgpt, "cliExecutable", CODEX_EARLIER_KEY, isRelay);
  clearSettingRelay(); settingRelay = true;
  try { await chatgpt.update("cliExecutable", codexRelayMod().RELAY, vscode.ConfigurationTarget.Global); }
  catch (e) { clearSettingRelay(); throw e; }
  if (!relayIsOn()) {
    clearSettingRelay();
    void vscode.window.showWarningMessage(`Entomatical: this window's profile sets chatgpt.cliExecutable itself (${cfg("chatgpt")?.get<string | null>("cliExecutable") ?? "null"}), which hides the Codex relay. Remove that line from this profile's settings (Preferences: Open User Settings (JSON)) and reload the window.`);
    return;
  }
  settingRelayTimer = setTimeout(() => { settingRelay = false; settingRelayTimer = undefined; }, 500);
  settingRelayTimer.unref?.();
  const pick = await vscode.window.showInformationMessage(`Entomatical: chatgpt.cliExecutable now names the Codex relay (${codexRelayMod().RELAY}), so Codex cards open in Codex's own panel. It runs ${relayInner() ?? "the codex on PATH"}. Reload the window for the Codex extension to start it.`, "Reload Window");
  if (pick) await vscode.commands.executeCommand("workbench.action.reloadWindow");
}
let ownGrokRelay: string | undefined;
const isGrokRelay = (f: string | null | undefined) => !!f && (path.resolve(f) === providerPanelMod().GROK_RELAY || sameFile(f, providerPanelMod().GROK_RELAY) || (!!ownGrokRelay && sameFile(f, ownGrokRelay)));
const grokRelayIsOn = () => isGrokRelay(cfg("grok")?.get<string>("cliPath")?.trim());
function grokFound(): string | undefined {
  for (const f of [path.join(os.homedir(), ".grok", "bin"), ...(process.env.PATH ?? "").split(path.delimiter).filter((d) => path.isAbsolute(d))].map((d) => path.join(d, "grok"))) {
    try { if (isFile(f) && !isGrokRelay(f)) { fs.accessSync(f, fs.constants.X_OK); return f; } } catch { /* */ }
  }
  return undefined;
}
async function turnOnGrokRelay() {
  if (settingsOff() || !nodeOnPath()) return;
  const grok = cfg("grok")!;
  if (!installedGrok() || !fs.existsSync(providerPanelMod().GROK_RELAY) || grokRelayIsOn()) return;
  const before = inspectGlobal<string>(grok, "cliPath")?.trim();
  if (before && isFile(before) && !isGrokRelay(before)) await writeInnerAtomic(providerPanelMod().GROK_INNER, relayInnerContents(before, "grok"));
  else if (!fs.existsSync(providerPanelMod().GROK_INNER)) { const found = grokFound(); if (found) await writeInnerAtomic(providerPanelMod().GROK_INNER, relayInnerContents(found, "grok")); }
  await recordEarlier(grok, "cliPath", GROK_EARLIER_KEY, isGrokRelay);
  await grok.update("cliPath", providerPanelMod().GROK_RELAY, vscode.ConfigurationTarget.Global);
  invalidateProviderPanels();
  if (!grokRelayIsOn()) {
    const now = cfg("grok")!;
    void vscode.window.showWarningMessage(`Entomatical: grok.cliPath was set to the Grok relay (${providerPanelMod().GROK_RELAY}), but this window still reads it as ${JSON.stringify(now.get<string>("cliPath") ?? "")}, so the Grok panel is unavailable here. That value probably comes from ${overrideSource(now, "cliPath")}.`);
    return;
  }
  const inner = firstLine(providerPanelMod().GROK_INNER) || undefined;
  const pick = await vscode.window.showInformationMessage(`Entomatical: grok.cliPath now names the Grok relay (${providerPanelMod().GROK_RELAY}). Reload the window to enable the Panel choice for Grok tasks. It runs ${inner ?? "the grok on PATH"}.`, "Reload Window");
  if (pick) await vscode.commands.executeCommand("workbench.action.reloadWindow");
}
const isDevWrapper = (w: string | undefined) => !!w && !!devWrapper && sameFile(w, devWrapper);
const wrapperIsOn = () => { const w = cfg("claudeCode")?.get<string>("claudeProcessWrapper")?.trim(); return !!w && (isOwnWrapper(w) || isDevWrapper(w)); };
const isRetiredWrapper = (w: string) => path.basename(w).startsWith("entomatical-claude") && !isOwnWrapper(w) && !isDevWrapper(w);
const innerOf = (wrapper: string): string => tryOr(() => fs.readFileSync(path.join(path.dirname(wrapper), "inner-wrapper"), "utf8").trim(), "");
const panelHistoryDir = () => (wrapperIsOn() ? process.env.CLAUDE_CONFIG_DIR || sessionsMod().DEFAULT_DIR : accountsMod().activeConfigDir() || sessionsMod().DEFAULT_DIR);
const placesFiles = (mode: vscode.ExtensionMode) => mode === vscode.ExtensionMode.Production || process.env.ENTOMATICAL_PLACE_FILES === "1";

function swapWrapper(bundled: string, target: string, old: string, f: Pick<typeof fs, "copyFileSync" | "renameSync" | "rmSync" | "existsSync"> = fs) {
  const fresh = `${target}.new-${process.pid}-${cryptoMod().randomBytes(4).toString("hex")}.new`;
  let moved = false, swapped = false;
  try {
    f.copyFileSync(bundled, fresh);
    if (f.existsSync(target)) { f.renameSync(target, old); moved = true; }
    f.renameSync(fresh, target); swapped = true;
  } catch (e) {
    if (moved) try { f.renameSync(old, target); } catch { /* */ }
    throw e;
  } finally { if (!swapped) try { f.rmSync(fresh, { force: true }); } catch { /* */ } }
}

function placeWrapper(extensionPath: string): boolean {
  try {
    const dir = path.dirname(WRAPPER), now = Date.now();
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(dir).filter((f) => /^(entomatical-(claude|codex)|relay-core)\.(old-|.*\.new$)/.test(f))) {
      const full = path.join(dir, f);
      try { if (f.endsWith(".new") && now - fs.statSync(full).mtimeMs < 10_000) continue; fs.rmSync(full); } catch { /* */ }
    }
    for (const [name, target] of wrapperFiles()) {
      const bundled = path.join(extensionPath, "wrapper", name);
      if (!fs.existsSync(bundled)) continue;
      const same = fs.existsSync(target) && fs.readFileSync(target).equals(fs.readFileSync(bundled));
      if (WIN) {
        if (same) continue;
        const ext = path.extname(target);
        swapWrapper(bundled, target, path.join(dir, `${path.basename(target, ext)}.old-${Date.now()}-${process.pid}-${cryptoMod().randomBytes(4).toString("hex")}${ext}`));
      } else if (same) fs.chmodSync(target, 0o755);
      else {
        const tmp = `${target}.${process.pid}.${cryptoMod().randomBytes(4).toString("hex")}.tmp`;
        try { fs.copyFileSync(bundled, tmp); fs.chmodSync(tmp, 0o755); fs.renameSync(tmp, target); }
        finally { fs.rmSync(tmp, { force: true }); }
      }
    }
    return true;
  } catch (e) {
    void vscode.window.showWarningMessage(`Entomatical: could not update the panel wrapper in ${path.dirname(WRAPPER)} (${errMsg(e)}). Panel sessions use the copy already there.`);
    return false;
  }
}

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
        try { found = await codexMod().findCodexWslLater(); } catch (e) { console.error("Entomatical: WSL check", errMsg(e)); continue; }
        if (!found || stopped) continue;
        if (await Promise.resolve(vscode.window.showInformationMessage(`Entomatical: WSL (${found.distro}) answers again. Reload the window to run Codex tasks there.`, "Reload Window")).catch(() => undefined))
          void vscode.commands.executeCommand("workbench.action.reloadWindow");
        return;
      }
    } catch (e) { console.error("Entomatical: waitForCodexWsl", errMsg(e)); }
  })();
}

export async function noteCodexVersion(via: string, unset: boolean) {
  try {
    const run = codexMod().codexCommand(["--version"]), ours = await codexMod().codexVersion(run.file, run.args);
    console.log(`Entomatical: Codex runs ${codexMod().codexTextPath()} (${via}), ${ours ?? "which gave no version"}`);
    if (!unset || !ours || codexMod().codexWsl()) return;
    const bundled = codexMod().bundledCodex(vscode.extensions.getExtension("openai.chatgpt")?.extensionPath), theirs = bundled && (await codexMod().codexVersion(bundled));
    if (!theirs || theirs === ours) return;
    const set = "Set chatgpt.cliExecutable";
    if (await vscode.window.showWarningMessage(`Entomatical: Codex tasks run ${ours} (${run.file}), but the Codex extension runs its bundled ${theirs}. Set chatgpt.cliExecutable to ${run.file} so both run the same Codex.`, set) !== set) return;
    try { await cfg("chatgpt")!.update("cliExecutable", run.file, vscode.ConfigurationTarget.Global); }
    catch (e) { void vscode.window.showErrorMessage(`Entomatical: chatgpt.cliExecutable was not set: ${errMsg(e)}`); }
  } catch (e) { console.error("Entomatical: Codex version", errMsg(e)); }
}

const resuming = new Set<string>(), finishing = new Map<string, number>();
function enterFinishing(board: Board, id: string) { finishing.set(id, (finishing.get(id) ?? 0) + 1); board.refresh(); }
function leaveFinishing(board: Board, id: string) {
  const next = (finishing.get(id) ?? 1) - 1;
  if (next > 0) finishing.set(id, next); else finishing.delete(id);
  board.refresh();
}
async function resumeTask(board: Board, task: Task, openIn?: "panel" | "terminal", preserveFocus = false): Promise<"pending" | "opened" | "start" | "continued"> {
  if (resuming.has(task.id)) return "pending";
  board.mustOwn();
  resuming.add(task.id);
  if (activeBoardView?.repostNow) activeBoardView.repostNow();
  else board.refresh();
  try {
    board.reconcile(task);
    if (board.resetUnstarted(task)) { await handle(board, { type: "start", id: task.id, ...(preserveFocus ? { automatic: true } : {}) }); return "start"; }
    let found = task.sessionId ? board.external.get(task.sessionId) : undefined;
    const busy = found?.status === "busy", waiting = found?.status === "waiting";
    if (busy || waiting || board.waitingToStart(task) || (task.status === "needs-input" || task.status === "running") && board.live().includes(task.id)) {
      if (busy || waiting) board.update(task, { status: waiting ? "needs-input" : "running", interrupted: undefined });
      if (!preserveFocus) await handle(board, { type: "open", id: task.id });
      return "opened";
    }
    const chosen = !!task.orchestrator && board.orchestratorInPanel(task);
    const here = chosen || (!!task.orchestrator && !!found && !board.terminal(task) && !task.cardTerminal);
    const moves = !!openIn && !!task.orchestrator && here !== (openIn === "panel");
    if (moves && !board.panelChoice(task)) throw new Error("Only an orchestrator you added on a Claude account can move between the panel and a terminal.");
    if (moves && board.terminal(task)) throw new Error("This card's session is still open in its terminal. Stop it, then Resume in the panel.");
    if (!!task.orchestrator && (openIn ? openIn === "panel" : chosen) && !wrapperIsOn() && !board.terminal(task))
      throw new Error("This orchestrator opens in the Claude Code panel, and the panel is off. Turn it on (Entomatical: Open Tasks in Claude Code Panel), or choose Terminal beside Resume.");
    if (await board.endBackgroundToResume(task)) found = undefined;
    if (task.headless || task.openedBy || task.watchedBy) board.update(task, { ...(task.headless ? { headless: undefined } : {}), ...(task.openedBy || task.watchedBy ? { humanIntervened: true } : {}) });
    const endFound = async () => {
      if (!found) return;
      if (!(await ancestors(found)).includes(process.pid)) throw new Error("This session is open in another window. Resume it there.");
      board.killSession(task);
      if (!await board.ended(task)) throw new Error("The idle session did not close. Open it to check before resuming.");
      found = undefined;
    };
    if (moves) { await endFound(); if (openIn === "terminal") await closeClaudeTab(board, task); board.setOrchestratorPanel(task, openIn === "panel"); }
    const inPanel = !!task.orchestrator && board.orchestratorInPanel(task);
    const panel = task.launchIn !== "terminal" && !board.terminal(task) && !task.cardTerminal && !(task.orchestrator && !inPanel && !found) && wrapperIsOn() && board.canResumeInPanel(task) ? async () => {
      await endFound();
      if (await closeClaudeTab(board, task) > 1) throw new Error("More than one Claude tab matches this card. Close its old tab, then Resume.");
      await board.openInPanel(task, panelHistoryDir(), task.orchestrator ? `Resume. ${orchestratorMod().panelListenNote(board.boardCli)}` : "Resume.");
    } : undefined;
    await board.continueTask(task, panel, preserveFocus);
    return "continued";
  } finally { resuming.delete(task.id); board.refresh(); }
}

/**
 * Board.continueInWindow (the user, 4 December 2026): a card that hit a limit outside a board terminal carries on without being asked.
 */
async function continueInWindow(board: Board, task: Task, account?: string): Promise<void> {
  if (focusProtected()) await waitFocusClear();
  if (disposedBoards.has(board) || board.get(task.id) !== task || task.cancelled || task.status === "done") return;
  const live = task.sessionId ? board.external.get(task.sessionId) : undefined;
  if (live) {
    if (!live.pid || !(await ancestors(live)).includes(process.pid)) throw new Error("its session is not in a board terminal or a Claude panel of this window");
    board.killSession(task);
    if (!await board.ended(task)) throw new Error("its session did not end within 10 seconds");
  }
  if ((task.panel || live) && await closeClaudeTab(board, task) > 1) throw new Error("more than one Claude tab matches it; close its old tab");
  board.mustOwn();
  await handle(board, { type: account ? board.switchAccount(task, account) : "resume", id: task.id, automatic: true });
}

function matchAccountRow(rows: ReturnType<ReturnType<typeof accountsMod>["accountRows"]>, acct: { configDir?: string; provider?: string }) {
  return rows.find((r) => (r.provider ?? "") === (acct.provider ?? "") && (acct.provider === "antigravity"
    || (acct.provider === "codex" ? (acct.configDir ? sessionsMod().sameFolder(r.configDir ?? "", acct.configDir) : !r.removable) : sessionsMod().sameFolder(r.configDir ?? "", acct.configDir ?? ""))));
}
type SwitchPick = vscode.QuickPickItem & { account?: import("./board").Account; limit?: import("./limits").LimitInfo };
function buildSwitchAccountPicks(board: Board, task: Task, opts: { includeLimited: boolean }): SwitchPick[] {
  const here = task.provider ? undefined : tryOr(() => board.configDirOf(task), undefined);
  const rows = accountsMod().accountRows();
  const hereEmail = (here !== undefined ? matchAccountRow(rows, { configDir: here })?.email : undefined) ?? task.account?.replace(/^Codex\s*[·:]\s*/i, "").replace(/ \(.*\)$/, "").toLowerCase();
  const available: SwitchPick[] = [], limitedPicks: SwitchPick[] = [];
  for (const a of board.accountList().filter((a) => (!task.adopted || (!task.provider && !a.provider)) && a.name !== task.account && (a.provider || task.provider || here === undefined || !sessionsMod().sameFolder(a.configDir ?? "", here)))) {
    const row = matchAccountRow(rows, a), other = (a.provider ?? "") !== (task.provider ?? ""), limit = board.limitOfAccount?.(a, !other ? task.model : undefined);
    if (limit && !opts.includeLimited) continue;
    const providerDesc = a.provider ? ({ codex: "Codex", grok: "Grok", antigravity: "Antigravity" } as Record<string, string>)[a.provider] : `Claude · ${a.configDir ? path.basename(a.configDir) : "~/.claude"}`;
    const item: SwitchPick = {
      label: limit ? `$(circle-slash) ${a.name}` : a.name, detail: usageLine(row?.usage, undefined, row?.plan), account: a, ...(limit ? { limit } : {}),
      description: [limit && limitsMod().formatQuickPickLimit(limit), providerDesc, row?.plan, !other && (!a.provider || a.provider === "codex") && row?.email && row.email === hereEmail && "same login as this task's account, so the same limit", (other || !!a.provider) && task.sessionId && "starts a new conversation"].filter(Boolean).join(" · "),
    };
    (limit ? limitedPicks : available).push(item);
  }
  return opts.includeLimited && limitedPicks.length ? [...available, { label: "At a usage limit", kind: vscode.QuickPickItemKind?.Separator ?? -1 }, ...limitedPicks] : available;
}

async function cardSessionPlacement(board: Board, task: Task) {
  const running = board.own().includes(task.id), external = !running && task.sessionId ? board.external.get(task.sessionId) : undefined;
  const background = !running ? board.background(task) : undefined, panelHere = !background && !!external?.pid && (await ancestors(external)).includes(process.pid);
  if (external && !panelHere && !background) throw new Error("This session is open in another window. Close it there, then switch.");
  return { running, background, panelHere };
}

async function stopCardSessionForMove(board: Board, task: Task, targetAccount?: string, precomputedStarted?: import("./sessions").LiveSession[]): Promise<void> {
  const { running, background, panelHere } = await cardSessionPlacement(board, task);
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

const completingHandoff = new Set<string>();
async function completePendingHandoffAndStart(board: Board, task: Task, found?: { file: string; text: string }): Promise<void> {
  if (completingHandoff.has(task.id) || disposedBoards.has(board)) return;
  completingHandoff.add(task.id);
  try {
    board.mustOwn();
    const current = board.get(task.id);
    if (!current?.pendingHandoff) return;
    await stopCardSessionForMove(board, current, current.pendingHandoff.mode === "switch" ? current.pendingHandoff.targetAccount : undefined);
    const latest = board.get(task.id);
    if (!latest?.pendingHandoff) return;
    await handle(board, { type: board.completeHandoffContinue(latest, found), id: latest.id });
  } finally { completingHandoff.delete(task.id); }
}

async function completePendingHandoffOnReview(board: Board, task: Task): Promise<void> {
  if (disposedBoards.has(board) || completingHandoff.has(task.id)) return;
  const current = board.get(task.id), pending = current?.pendingHandoff;
  if (!current || !pending || current.status !== "review" || current.interrupted || current.cancelled) return;
  const statusAtMs = Date.parse(current.statusAt ?? current.updatedAt ?? "");
  if (Number.isFinite(statusAtMs) && statusAtMs < pending.requestedAt - 2000) return;
  const found = handoffContinueMod().findWrittenHandoff(handoffsMod().handoffDir(board.repo), pending.requestedAt, board.finalReply?.(current) ?? board.lastReply?.(current));
  await completePendingHandoffAndStart(board, current, found);
}

async function pasteLiveCardTerminal(board: Board, task: Task, text: string, beforeSend?: () => void): Promise<boolean> {
  const ct = board.cardTerminals;
  const ready = () => !!ct?.has?.(task.id) && !!ct.takesInput?.(task.id);
  if (!ready()) return false;
  const clean = text.replace(/\u001b/g, "");
  beforeSend?.();
  ct.write(task.id, clean.includes("\n") ? `\u001b[200~${clean}\u001b[201~` : clean);
  await new Promise((r) => setTimeout(r, 200));
  beforeSend?.();
  if (!ready()) return false;
  ct.write(task.id, "\r");
  board.update(task, { status: "running", interrupted: undefined, repeatStop: undefined });
  return true;
}

async function sendOrPaste(board: Board, task: Task, prompt: string, what = "the fix prompt"): Promise<"sent" | "copied"> {
  const outgoing = task.provider === "codex" ? attachmentsMod().translateAttachmentText(prompt, (p) => codexMod().toCodexPath(p)) : prompt;
  if (await board.sendPrompt(task, outgoing) !== "paste") return "sent";
  if (isAcpProvider(task.provider) && task.cardTerminalStarted) {
    if (!board.live?.().includes(task.id)) {
      await board.startCardTerminal(task, true, outgoing);
      return "sent";
    }
    if (await pasteLiveCardTerminal(board, task, outgoing)) return "sent";
  }
  await vscode.env.clipboard.writeText(outgoing);
  if (task.sessionId && wrapperIsOn() && board.canResumeInPanel(task) && task.panel) await board.openInPanel(task, panelHistoryDir());
  else if (task.codexEditor && task.sessionId) await board.resume(task);
  else if (task.providerPanel && !task.cardTerminalStarted) await board.openProviderPanel(task).catch(() => undefined);
  void vscode.window.showInformationMessage(`Entomatical: ${what} for "${task.title}" is on the clipboard. Paste it into its session.`);
  return "copied";
}

const SHOW_OUTPUT = "Show Output", TRY_FIXING = "Try fixing it";
/**
 * the user, 4 December 2026: anytime an error interferes with finishing a card, log verbosely and offer Close, Show Output or Try fixing it.
 */
async function finishFailed(board: Board, id: string, error: unknown, how: "button" | "retry" | "auto"): Promise<void> {
  try {
    const close: vscode.MessageItem = { title: "Close", isCloseAffordance: true }, said = errMsg(error), title = board.get(id)?.title ?? id;
    const message = how === "auto" ? `Entomatical: "${title}" did not finish by itself. ${said}`
      : how === "retry" ? `Entomatical: Finish of "${title}", run again at its request, did not complete. ${said}` : `Entomatical: ${said}`;
    const pick = await vscode.window.showErrorMessage(message, { modal: how === "button" }, close, { title: SHOW_OUTPUT }, { title: TRY_FIXING });
    if (pick?.title === SHOW_OUTPUT) return showErrorLog();
    if (pick?.title !== TRY_FIXING) return;
    const task = board.get(id);
    if (!task || task.status === "done") return void vscode.window.showInformationMessage(`Entomatical: "${title}" is ${task ? "finished already" : "no longer on the board"}, so there is nothing to fix.`);
    if (!task.worktree) throw new Error(`"${task.title}" has no worktree, so its session has nothing to fix there.`);
    const finish: FixFinish = how === "auto" ? "auto" : task.governed || task.governedBy ? "user" : "retry";
    const prompt = finishMod().finishFixPrompt({ title: task.title, id: task.id, branch: task.branch ?? "", error, log: errorLogMod().logFile(board.dir), logged: errorLogMod().logSettings().enabled, cli: board.boardCli, finish });
    board.startFinishFix(task, finish);
    try { await askCard(board, board.get(id) ?? task, prompt); }
    catch (sent) {
      const now = board.get(id);
      if (now) board.endFinishFix(now);
      await vscode.env.clipboard.writeText(prompt);
      throw new Error(`"${task.title}": its session could not be sent the error (${errMsg(sent)}). The prompt for it is on the clipboard.`);
    }
    void vscode.window.showInformationMessage(`Entomatical: "${task.title}" was sent the error. ${finish === "user" ? "When it says the cause is fixed, press Finish again." : "It fixes the cause and finishes itself; if it cannot, it says why in its session."}`);
  } catch (e) { void vscode.window.showErrorMessage(`Entomatical: ${errMsg(e)}`); }
}

async function askCard(board: Board, task: Task, prompt: string, beforeSend?: () => void): Promise<void> {
  board.mustOwn(); beforeSend?.();
  if (task.providerPanel && !task.cardTerminalStarted) { await board.sendToProviderPanel(task, prompt, beforeSend); return; }
  const acp = isAcpProvider(task.provider);
  const managed = (typeof board.isManaged === "function" ? board.isManaged(task) : !!(task.headless || task.unattended || task.openedBy || task.watchedBy || task.orchestrator || task.planRun)) && !task.takenOver;
  if (board.panelControlsCard?.(task) || board.terminal(task)) { await board.send(task, prompt, true, undefined, beforeSend); return; }
  if (!task.sessionId && !(acp && task.cardTerminalStarted)) throw new Error("it has no session");
  if (managed && (task.headless || task.unattended || task.openedBy || task.planRun?.review === "model" || acp)) {
    await board.followUpManaged(task, prompt, true, beforeSend);
    return;
  }
  if (acp && task.cardTerminalStarted) {
    if (board.live?.().includes(task.id) && await pasteLiveCardTerminal(board, task, prompt, beforeSend)) return;
    if (!board.live?.().includes(task.id)) { await board.startCardTerminal(task, true, prompt, beforeSend); return; }
    throw new Error("its terminal is busy or cannot take input");
  }
  if (acp) { await board.followUpManaged(task, prompt, true, beforeSend); return; }
  if (task.panel && !task.cardTerminal && wrapperIsOn() && board.canResumeInPanel(task)) {
    const found = board.external.get(task.sessionId!);
    if (found) {
      if (found.status === "busy" || found.status === "waiting") throw new Error("its session is busy in its Claude tab");
      if (!(await ancestors(found)).includes(process.pid)) throw new Error("its session is open in another window");
      beforeSend?.(); board.killSession(task);
      if (!await board.ended(task)) throw new Error("its idle session did not close");
    }
    beforeSend?.();
    if (await closeClaudeTab(board, task) > 1) throw new Error("more than one Claude tab matches this card");
    await board.openInPanel(task, panelHistoryDir(), prompt, beforeSend);
    return;
  }
  (await board.resume(task, prompt, beforeSend))?.show(false);
}

const isOwnWrapper = (wrapper: string) => path.resolve(wrapper) === WRAPPER || sameFile(wrapper, WRAPPER);

async function setPanel() {
  if (wrapperIsOn()) return;
  if (!nodeOnPath()) throw new Error(noNode());
  if (!fs.existsSync(WRAPPER)) throw new Error(`The panel wrapper is missing at ${WRAPPER}. Only an installed Entomatical places it; in an Extension Development Host set ENTOMATICAL_PLACE_FILES=1.`);
  const config = cfg("claudeCode")!, trimmed = inspectGlobal<string>(config, "claudeProcessWrapper")?.trim() ?? "";
  if (!trimmed || !isOwnWrapper(trimmed)) {
    let earlier = trimmed;
    for (let i = 0; earlier && isRetiredWrapper(earlier) && i < 8; i++) earlier = innerOf(earlier);
    if (earlier && isOwnWrapper(earlier)) earlier = "";
    if (earlier) await writeInnerAtomic(INNER, earlier);
    await state?.update(CLAUDE_EARLIER_KEY, earlier || null);
  }
  await config.update("claudeProcessWrapper", WRAPPER, vscode.ConfigurationTarget.Global);
}

async function usePanel(): Promise<boolean> {
  if (!nodeOnPath()) return false;
  if (wrapperIsOn()) return true;
  if (settingsOff() || devWrapper || !panelHost.installed(CLAUDE_EXTENSION) || !fs.existsSync(WRAPPER)) return false;
  await setPanel();
  if (!wrapperIsOn()) {
    const now = cfg("claudeCode")!;
    void vscode.window.showWarningMessage(`Entomatical: claudeCode.claudeProcessWrapper was set to Entomatical's wrapper (${WRAPPER}), but this window still reads it as ${JSON.stringify(now.get<string>("claudeProcessWrapper") ?? "")}, so Claude tasks stay in a terminal. That value probably comes from ${overrideSource(now, "claudeProcessWrapper")}.`);
    return false;
  }
  void vscode.window.showInformationMessage("Entomatical: Claude tasks open in the Claude Code panel. This set claudeCode.claudeProcessWrapper in your user settings to Entomatical's small wrapper (on Linux a wrapper already set there keeps running, inside it): it runs board tasks in their worktree and account, and every other Claude session passes through unchanged.");
  return true;
}

let nodeOnPath = () => !nodeTooOld(programMod().findProgram?.("node"));
const NO_NODE = "Node.js is not on PATH, so the Claude Code setting claudeCode.claudeProcessWrapper was left alone: Entomatical's wrapper needs node. Install Node.js, then run this command again.";
let nodeAsked: { file: string; why: string } | undefined;
function parseNodeVersionWhy(file: string, version: string): string {
  const major = Number(/^v(\d+)\./.exec(version.trim())?.[1]);
  return !major ? `The version of the Node.js on PATH (${file}) could not be read` : major < 18 ? `Node.js ${version.trim()} is on PATH` : "";
}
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
      resolve(tryOr(() => cpMod().execFileSync(file, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).trim(), ""));
    }
  });
  nodeAsked = { file, why: parseNodeVersionWhy(file, version) };
  return nodeAsked.why;
}
function nodeTooOld(file: string | undefined): string {
  if (!file) { nodeAsked = undefined; return "Node.js is not on PATH"; }
  if (nodeAsked?.file !== file) {
    const version = tryOr(() => cpMod().execFileSync(file, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).trim(), "");
    nodeAsked = { file, why: parseNodeVersionWhy(file, version) };
  }
  return nodeAsked.why;
}
const noNode = () => nodeAsked?.why ? `${nodeAsked.why}, so the Claude Code, Codex and Grok settings were left alone: Entomatical's wrapper, relays and hooks need Node.js 18 or newer. Install it, then run this command again.` : NO_NODE;
const SETTINGS_OFF_KEY = "panelSettingsOff", CLAUDE_EARLIER_KEY = "earlierClaudeProcessWrapper", CODEX_EARLIER_KEY = "earlierCodexCliExecutable", GROK_EARLIER_KEY = "earlierGrokCliPath";
const settingsOff = () => !!state?.get<boolean>(SETTINGS_OFF_KEY);

async function recordEarlier(config: vscode.WorkspaceConfiguration, key: string, recordKey: string, own: (f: string) => boolean) {
  const value = config.inspect<string | null>(key)?.globalValue;
  if (typeof value === "string" && own(value.trim())) return;
  await state?.update(recordKey, typeof value === "string" ? value : null);
}

function ownSettings(): string[] {
  const global = (section: string, key: string) => { const v = cfg(section)?.inspect?.<string | null>(key)?.globalValue; return typeof v === "string" ? v.trim() : ""; };
  const checks: [string, string, (v: string) => boolean][] = [
    ["claudeCode", "claudeProcessWrapper", isOwnWrapper],
    ["chatgpt", "cliExecutable", isRelay],
    ["grok", "cliPath", isGrokRelay],
  ];
  return checks.filter(([s, k, own]) => { const v = global(s, k); return !!v && own(v); }).map(([s, k]) => `${s}.${k}`);
}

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
    .then((pick) => (pick === button ? vscode.commands.executeCommand("entomatical.restorePanelSettings") : undefined)).catch(() => undefined);
}

async function panelCommand() {
  if (!nodeOnPath()) throw new Error(noNode());
  await state.update(SETTINGS_OFF_KEY, undefined);
  await setPanel();
  if (!devWrapper) await Promise.all([turnOnRelay(), ...(WIN ? [] : [turnOnGrokRelay()])]);
}

async function restoreRelay(section: string, key: string, own: (f: string) => boolean, recordKey: string, innerFile: string): Promise<string> {
  const name = `${section}.${key}`, config = cfg(section)!, value = config.inspect<string | null>(key)?.globalValue;
  if (typeof value !== "string" || !value.trim()) return `${name}: not set, nothing to do.`;
  if (!own(value.trim())) return `${name}: names ${value}, not Entomatical's relay; left alone.`;
  const recorded = state.get<string | null>(recordKey);
  if (recorded !== undefined) {
    const gone = !!recorded && path.isAbsolute(recorded) && !fs.existsSync(recorded);
    await config.update(key, recorded && !gone ? recorded : undefined, vscode.ConfigurationTarget.Global);
    return gone ? `${name}: removed (its earlier value ${recorded} is no longer there).` : recorded ? `${name}: set back to ${recorded}.` : `${name}: removed (it was not set before).`;
  }
  await config.update(key, undefined, vscode.ConfigurationTarget.Global);
  const ran = firstLine(innerFile);
  return `${name}: removed (its earlier value was not recorded).${ran ? ` The relay was running ${ran}; set it to that by hand if you need it.` : ""}`;
}

async function restorePanelSettings() {
  await state.update(SETTINGS_OFF_KEY, true);
  const lines: string[] = [], claude = cfg("claudeCode")!, wrapper = claude.inspect<string>("claudeProcessWrapper")?.globalValue;
  if (typeof wrapper !== "string" || !wrapper.trim()) lines.push("claudeCode.claudeProcessWrapper: not set, nothing to do.");
  else if (!isOwnWrapper(wrapper.trim())) lines.push(`claudeCode.claudeProcessWrapper: names ${wrapper}, not Entomatical's wrapper; left alone.`);
  else {
    const recorded = state.get<string | null>(CLAUDE_EARLIER_KEY);
    const inner = recorded !== undefined ? (recorded ?? "") : tryOr(() => fs.readFileSync(INNER, "utf8").trim(), "");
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

async function closeClaudeTab(board: Board, task: Task): Promise<number> {
  const fits = (label: string, title: string) => label === title || (label.endsWith("…") && label.length > 1 && title.startsWith(label.slice(0, -1)));
  const tabs = (vscode.window.tabGroups?.all ?? []).flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputWebview && t.input.viewType.includes("claudeVSCodePanel")
    && fits(t.label, task.title) && !board.tasks.some((o) => o.id !== task.id && !!o.sessionId && board.external.has(o.sessionId) && fits(t.label, o.title)));
  if (tabs.length === 1) await vscode.window.tabGroups?.close(tabs[0]);
  return tabs.length;
}

/**
 * Each session process's ancestors, by its pid and start time (the session file's procStart). the user, 3 December 2026: Focus took
 * seconds, because on Windows every click listed every process through PowerShell (0.5 to 2 s). A process's parents do not change
 * while it runs, so a chain is read once, and warmAncestry reads it as soon as the session appears.
 */
const MAX_ANCESTRY = 256, PID_FALLBACK_TTL_MS = 30_000, ANCESTRY_RETRY_MS = 15_000;
const ancestry = new Map<string, { chain: number[]; expiresAt?: number }>(), ancestryTried = new Map<string, number>();
const ancestryKey = (s: { pid: number; procStart?: string }) => (s.procStart ? `${s.pid}:${s.procStart}` : `pid:${s.pid}`);
function getAncestry(key: string): number[] | undefined {
  const entry = ancestry.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt !== undefined && Date.now() > entry.expiresAt) { ancestry.delete(key); return undefined; }
  ancestry.delete(key); ancestry.set(key, entry);
  return entry.chain;
}
function rememberAncestry(key: string, chain: number[], temporary = false) {
  ancestry.delete(key);
  ancestry.set(key, temporary ? { chain, expiresAt: Date.now() + PID_FALLBACK_TTL_MS } : { chain });
  while (ancestry.size > MAX_ANCESTRY) {
    const oldest = ancestry.keys().next().value;
    if (oldest === undefined) break;
    ancestry.delete(oldest); ancestryTried.delete(oldest);
  }
}
function chainOf(pid: number, parentOf: (pid: number) => number): number[] {
  const chain = [pid];
  while (chain.length < 8) { const next = parentOf(chain[chain.length - 1]); if (!next || chain.includes(next)) break; chain.push(next); }
  return chain;
}
let parentsInFlight: Promise<(pid: number) => number> | undefined;
function readParentsCoalesced(): Promise<(pid: number) => number> {
  if (parentsInFlight) return parentsInFlight;
  const run = (WIN ? windowsParents() : darwinParents()).finally(() => { if (parentsInFlight === run) parentsInFlight = undefined; });
  return (parentsInFlight = run);
}
async function ancestors(session: { pid: number; procStart?: string }): Promise<number[]> {
  const key = ancestryKey(session), known = getAncestry(key);
  if (known) return known;
  const chain = chainOf(session.pid, WIN || process.platform === "darwin" ? await readParentsCoalesced() : procParent);
  if (chain.length > 1) rememberAncestry(key, chain, !session.procStart);
  return chain;
}
function warmAncestry(board: Board) {
  if (!board.external.size && !ancestry.size && !ancestryTried.size) return;
  const live = new Map<string, { pid: number; hasStart: boolean }>();
  for (const s of board.external.values()) live.set(ancestryKey(s), { pid: s.pid, hasStart: !!s.procStart });
  for (const key of [...ancestry.keys()]) if (!live.has(key)) ancestry.delete(key);
  for (const key of [...ancestryTried.keys()]) if (!live.has(key)) ancestryTried.delete(key);
  if (!WIN || parentsInFlight || !live.size) return;
  const now = Date.now(), todo: [string, number, boolean][] = [];
  for (const [key, info] of live) {
    if (getAncestry(key) || ((ancestryTried.get(key) ?? 0) && now - ancestryTried.get(key)! < ANCESTRY_RETRY_MS)) continue;
    todo.push([key, info.pid, info.hasStart]);
  }
  if (!todo.length) return;
  for (const [key] of todo) ancestryTried.set(key, now);
  void readParentsCoalesced().then((parentOf) => {
    for (const [key, pid, hasStart] of todo) {
      const chain = chainOf(pid, parentOf);
      if (chain.length > 1) { rememberAncestry(key, chain, !hasStart); ancestryTried.delete(key); }
    }
  });
}

function parseParentMap(out: string): (pid: number) => number {
  const parent = new Map<number, number>();
  for (const l of out.trim().split(/\r?\n/)) {
    const [p, pp] = l.trim().split(/\s+/).map(Number);
    if (Number.isInteger(p) && Number.isInteger(pp)) parent.set(p, pp);
  }
  return (p) => parent.get(p) ?? 0;
}
async function readParentProcessMap(label: string, cmd: string, args: string[], opts: Record<string, unknown>): Promise<(pid: number) => number> {
  try {
    const { stdout } = await utilMod().promisify(cpMod().execFile)(cmd, args, opts) as { stdout: string };
    return parseParentMap(stdout);
  } catch (e) { console.warn(`Entomatical: ${label} failed:`, errMsg(e)); return () => 0; }
}
const windowsParents = () => readParentProcessMap("windowsParents", programMod().programPath?.("powershell.exe") ?? "powershell.exe",
  ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from('Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }', "utf16le").toString("base64")],
  { encoding: "utf8", maxBuffer: 1 << 24, timeout: 15_000, windowsHide: true });
const darwinParents = () => readParentProcessMap("darwinParents", "ps", ["-axo", "pid=,ppid="], { encoding: "utf8", maxBuffer: 1 << 24, timeout: 15_000 });
function procParent(pid: number): number {
  return tryOr(() => {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8"), end = stat.lastIndexOf(")");
    return end < 0 ? 0 : Number(stat.slice(end + 2).split(" ")[1]) || 0;
  }, 0);
}

async function openFound(session: { pid: number; procStart?: string }, sessionId: string, timer?: ClickTimer) {
  const cached = !!getAncestry(ancestryKey(session)), chain = await ancestors(session);
  timer?.mark(cached ? "found its window (remembered)" : "found its window (process list)");
  if (chain.includes(process.pid)) {
    await boardMod().openClaudeTab(providerTabColumn("claude"), sessionId).catch((e) => vscode.window.showErrorMessage(`Entomatical: ${errMsg(e)}`));
    return timer?.mark("Claude Code opened its tab");
  }
  const terms = vscode.window.terminals;
  if (terms.length) {
    const pids = await Promise.all(terms.map((t) => Promise.resolve(t.processId).catch(() => undefined)));
    for (let i = 0; i < terms.length; i++) if (pids[i] && chain.includes(pids[i]!)) return terms[i].show();
  }
  vscode.window.showInformationMessage("Entomatical: this session is running in another VS Code window or outside VS Code.");
}

/**
 * the user, 3 December 2026: timing trace for Focus and Finish clicks.
 */
type ClickTimer = { mark: (step: string) => void; done: (outcome?: string) => void };
function clickTimer(action: string, task: Task, sentAt: unknown): ClickTimer {
  const start = Date.now(), steps: string[] = [];
  if (typeof sentAt === "number" && sentAt <= start && start - sentAt < 600_000) steps.push(`waited ${start - sentAt} ms for the extension`);
  let last = start, ended = false;
  return {
    mark: (step) => { const now = Date.now(); steps.push(`${step} in ${now - last} ms`); last = now; },
    done: (outcome) => {
      if (ended) return; ended = true;
      errorChannel?.appendLine(`[${new Date().toISOString()}] TIMING ${action} "${task.title}" (${task.id}): ${[...steps, `${Date.now() - start} ms in all${outcome ? `, ${outcome}` : ""}`].join("; ")}`);
    },
  };
}

let speechSecrets: vscode.SecretStorage;
type DictationOwner = vscode.Webview | vscode.Terminal;
type Dictation = { owner: DictationOwner; voice?: Voice; post?: (state: string | false) => void; stopping?: boolean; cancelled?: boolean };
let dictation: Dictation | undefined, dictationContextActive = false, recorder = "arecord";
function setDictatingContext(active: boolean) {
  if (dictationContextActive) void Promise.resolve(vscode.commands?.executeCommand?.("setContext", "entomatical.dictating", active)).catch(() => undefined);
}
async function dictateDirect(_board: Board, webview: vscode.Webview, _m: Record<string, unknown>) {
  return dictateTo(webview, (s) => { void webview.postMessage({ dictated: s }); }, (st) => { void webview.postMessage({ dictating: st }); }, (live) => { void webview.postMessage({ dictatedLive: live }); });
}
const SKIP_SHELL_ADDED_KEY = "dictateTerminalSkipShellAdded";
async function enableTerminalDictationShortcut(memo?: vscode.Memento) {
  const config = cfg("terminal.integrated")!;
  if (config.get<boolean>("sendKeybindingsToShell", false)) throw new Error("Turn off terminal.integrated.sendKeybindingsToShell to use F8 dictation.");
  if (memo?.get<boolean>(SKIP_SHELL_ADDED_KEY)) return;
  const command = "entomatical.dictateTerminal", own = config.inspect<string[]>("commandsToSkipShell")?.globalValue ?? [];
  if (!own.includes(command) && !own.includes(`-${command}`)) await config.update("commandsToSkipShell", [...own, command], vscode.ConfigurationTarget.Global);
  await memo?.update(SKIP_SHELL_ADDED_KEY, true);
}
async function dictateTerminal() {
  if (dictation) return stopDictation(dictation);
  const terminal = vscode.window.activeTerminal;
  if (!terminal || terminal.exitStatus) throw new Error("Focus a running terminal before starting dictation.");
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 21);
  status.command = "entomatical.dictateTerminal"; status.tooltip = "Uses Entomatical Speech Settings. F8 stops recording and inserts the transcript without sending it.";
  const closed = vscode.window.onDidCloseTerminal((t) => { if (t === terminal) endDictation(terminal); });
  try {
    await dictateTo(terminal, (sentence) => {
      if (!vscode.window.terminals.includes(terminal) || terminal.exitStatus) return;
      const text = sentence.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
      if (text.trim()) terminal.sendText(boardMod().paste(` ${text}`).slice(0, -1), false);
    }, (st) => {
      if (!st) { status.hide(); return; }
      status.text = st === "starting" ? "$(mic) Starting microphone…" : st === "recording" ? "$(mic-filled) Recording speech — F8 to stop" : "$(loading~spin) Finishing dictation…";
      status.show();
    });
  } finally { closed.dispose(); status.dispose(); }
}
function stopDictation(d: Dictation) {
  if (d.cancelled || d.stopping) return;
  if (!d.voice) { endDictation(); return; }
  d.stopping = true; d.post?.("stopping"); return d.voice.stop();
}
async function dictateTo(owner: DictationOwner, text: (sentence: string) => void, post: (state: string | false) => void, partial?: (soFar: string) => void) {
  if (dictation) return stopDictation(dictation);
  const d: Dictation = dictation = { owner }, active = () => dictation === d && !d.cancelled;
  focusGuard?.setDictating?.(true);
  try {
    const ss = speechSettingsMod();
    if ("postMessage" in owner) {
      const problem = await ss.speechSetupProblem(speechSecrets);
      if (!active()) return;
      if (problem) {
        if (dictation === d) { dictation = undefined; setDictatingContext(false); focusGuard?.setDictating?.(false); }
        await vscode.commands.executeCommand("entomatical.setupLocalSpeech", problem);
        return;
      }
    }
    d.post = post; setDictatingContext(true); post("starting");
    const options = await ss.speechOptions(speechSecrets);
    if (!active()) return;
    const events = { text: (s: string) => { if (active()) text(s); }, partial: partial && ((s: string) => { if (active()) partial(s); }),
      recording: () => { if (active()) post("recording"); }, transcribing: () => { if (active()) { d.stopping = true; post("stopping"); } },
      error: (message: string) => { if (active()) void vscode.window.showErrorMessage(`Entomatical: ${message}`); } };
    const v = voiceMod();
    const useStream = options.provider === "local" && (!options.executable || !v.streamSibling || fs.existsSync(v.streamSibling(options.executable)));
    d.voice = useStream ? v.dictateStream(options, events, recorder) : v.dictate(options, events, recorder);
    await d.voice.closed;
  } catch (error) { if (active()) throw error; }
  finally { if (dictation === d) { dictation = undefined; setDictatingContext(false); focusGuard?.setDictating?.(false); if (!d.cancelled) d.post?.(false); } }
}
function endDictation(disposedOwner?: DictationOwner) {
  const d = dictation;
  if (!d || (disposedOwner && d.owner !== disposedOwner)) return;
  if (d.cancelled) return d.voice?.closed.catch(() => undefined);
  d.cancelled = true; setDictatingContext(false); focusGuard?.setDictating?.(false);
  if (d.voice) d.voice.cancel(); else dictation = undefined;
  if (!disposedOwner) d.post?.(false);
  return d.voice?.closed.catch(() => undefined);
}

type SelectedPlan = { label: string; file: FoundPlan; raw: unknown; hash: string; card?: string };
type PlanPreset = { id: string; name: string; settings: Record<string, unknown> };
function presetName(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 100 || /[\x00-\x1f\x7f]/.test(value)) throw new Error("A preset name must be one line of up to 100 characters.");
  return value.trim();
}
function cleanPlanPreset(value: unknown): Record<string, unknown> {
  const object = (v: unknown): Record<string, unknown> => { if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Invalid personal preset."); return v as Record<string, unknown>; };
  const root = object(value), result: Record<string, unknown> = {}, fields = ["account", "model", "effort", "permission"];
  const pick = (v: unknown, allowed: string[]) => {
    const clean: Record<string, string> = {};
    for (const [k, x] of Object.entries(object(v))) {
      if (!allowed.includes(k) || typeof x !== "string" || !x.trim() || x.length > 200 || /[\x00-\x1f\x7f]/.test(x)) throw new Error("A preset has an unsupported setting.");
      clean[k] = x;
    }
    return clean;
  };
  for (const [k, v] of Object.entries(root)) {
    if (fields.includes(k)) Object.assign(result, pick({ [k]: v }, fields));
    else if (k === "reviewer") result[k] = pick(v, ["account", "model", "effort"]);
    else if (k === "scribe") result[k] = pick(v, ["model"]);
    else if (k === "judge") result[k] = pick({ judge: v }, ["judge"]).judge;
    else if (k === "steps") {
      const entries = Object.entries(object(v));
      if (entries.length > 600 || entries.some(([id]) => !/^[a-z0-9][a-z0-9-]{0,29}$/.test(id))) throw new Error("Invalid preset step names.");
      result[k] = Object.fromEntries(entries.map(([id, settings]) => [id, pick(settings, fields)]));
    } else throw new Error("A preset may contain only execution settings.");
  }
  return result;
}
const planHash = (file: string) => cryptoMod().createHash("sha256").update(fs.readFileSync(file)).digest("hex");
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
    if (!board.orchestratorEnabled()) return { errors: ["This board cannot run plans."] };
    const minimumOpen = Number(!!checked.plan.judge) + Number(!!checked.plan.scribe) + 1;
    if (caps.open < minimumOpen) return { errors: [`This plan needs at least ${minimumOpen} open slots for its standing roles and a worker.`] };
    const catalogue = checksMod().readCatalogue(board.repo);
    const approval = checked.plan.v === 2 ? board.previewPlan(applied.raw, pick.file.file, applied.vars, (id) => profilesMod().pin(profileFiles(board), id)) : undefined;
    const configHash = cryptoMod().createHash("sha256").update(JSON.stringify({ raw: applied.raw, vars: applied.vars })).digest("hex");
    const planKeys = new Set(checked.cards.map((c) => c.key)), dependencies = new Set(checked.cards.flatMap((c) => c.after.filter((id) => !planKeys.has(id))));
    const fingerprint = cryptoMod().createHash("sha256").update(JSON.stringify({ source: pick.hash, configHash, approvalHash: approval?.hash, catalogue, caps, maxRunning: maxRunning(),
      accounts: board.accountList().map((a) => ({ name: a.name, provider: a.provider })), models: codexMod().codexModels(), acp: acpCatalogsOf(board), claude: modelsMod().claudeChoices().map((c) => c.value),
      cards: board.tasks.filter((t) => dependencies.has(t.id)).map((t) => ({ id: t.id, status: t.status, cancelled: t.cancelled })) })).digest("hex");
    return { ...applied, ...checked, catalogue, approval, fingerprint, configHash };
  } catch (e) { return { errors: [errMsg(e)] }; }
}
async function runPlanForCard(board: Board, file: string, setup: Record<string, unknown> = {}, previewOnly = false): Promise<{ id?: string; steps: number; reused?: boolean; preview?: string[] }> {
  board.mustOwn();
  if (!/\.json$/i.test(file) || !fs.existsSync(file)) throw new Error(`run-plan: no plan file ${file}`);
  const described = planMod().describePlanFile(board.repo, file, true), hash = planHash(file);
  const checked = previewSelectedPlan(board, { label: described.name ?? path.basename(file), file: described, raw: planMod().loadPlanFile(file), hash }, setup);
  if ("errors" in checked) throw new Error((checked.errors ?? []).join("\n"));
  if (previewOnly) return { steps: checked.cards.length, preview: planMod().planPreview(checked.plan, checked.cards, checked.catalogue) };
  const { card, steps, reused } = await board.runPlan(checked.raw, file, checked.vars, checked.approval, { sourceHash: hash, configHash: checked.configHash });
  return { id: card.id, steps: steps.length, reused: !!reused };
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
  } catch (e) { throw new Error(`${pick.file.rel} is ${errMsg(e)}`); }
}

/** Run a plan…'s picker (F72; the user, 8 November 2026). */
async function pickPlanFile(repo: string): Promise<{ label: string; file: FoundPlan } | undefined> {
  const pm = planMod();
  type Item = vscode.QuickPickItem & { file?: FoundPlan; browse?: true };
  const row = (f: FoundPlan): Item => ({ label: f.name ?? path.basename(f.file), description: f.error ? `cannot be used: ${f.error}` : f.about, detail: `${f.rel}${f.shared ? "" : " (private to this machine)"}`, file: f });
  const listed = pm.findPlanFiles(repo).map(row), browse: Item = { label: "$(folder-opened) Choose a plan file…", description: "a .json file anywhere on this computer", alwaysShow: true, browse: true };
  const typedPath = (value: string): string | undefined => {
    let v = value.trim().replace(/^["']|["']$/g, "");
    if (!/\.json$/i.test(v)) return undefined;
    if (v === "~" || v.startsWith("~/") || v.startsWith("~\\")) v = path.join(os.homedir(), v.slice(1));
    return tryOr(() => { const f = path.resolve(repo, v); return fs.statSync(f).isFile() ? f : undefined; }, undefined);
  };
  const qp = vscode.window.createQuickPick<Item>();
  qp.title = "Run a plan"; qp.matchOnDescription = true; qp.matchOnDetail = true;
  qp.placeholder = listed.length ? "Pick a plan, or type the path of a .json plan file. Nothing starts until you press Run in the preview."
    : "No plan files in workflows/ yet. Type the path of a .json plan file, or choose one.";
  const fill = () => {
    const file = typedPath(qp.value);
    const typed: Item[] = file && !listed.some((i) => i.file && path.resolve(i.file.file) === file) ? [{ ...row(pm.describePlanFile(repo, file)), alwaysShow: true }] : [];
    qp.items = [...typed, ...listed, { label: "", kind: vscode.QuickPickItemKind.Separator }, browse];
  };
  fill();
  const chosen = await new Promise<Item | undefined>((resolve) => {
    qp.onDidChangeValue(fill); qp.onDidAccept(() => { const it = qp.selectedItems[0]; if (it) { resolve(it); qp.hide(); } }); qp.onDidHide(() => resolve(undefined)); qp.show();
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

async function pickHandoff(repo: string): Promise<string | undefined> {
  const hm = handoffsMod(), dir = hm.handoffDir(repo), listed = hm.listHandoffs(dir);
  const browse = async () => (await vscode.window.showOpenDialog({ title: "Load handoff: choose a handoff doc", canSelectMany: false, openLabel: "Load this handoff",
    filters: { Markdown: ["md"] }, defaultUri: vscode.Uri.file(fs.existsSync(dir) ? dir : repo) }))?.[0]?.fsPath;
  if (!listed.length) return (await vscode.window.showInformationMessage(`No handoff docs in ${dir}.`, "Choose a file…")) === "Choose a file…" ? browse() : undefined;
  type Item = vscode.QuickPickItem & { file?: string };
  const items: Item[] = [...listed.map((h) => ({ label: h.name, description: new Date(h.mtimeMs).toLocaleString(), detail: h.file, file: h.file })),
    { label: "", kind: vscode.QuickPickItemKind.Separator }, { label: "$(folder-opened) Choose a file…", alwaysShow: true }];
  const chosen = await vscode.window.showQuickPick(items, { title: "Load handoff", placeHolder: "Pick a handoff doc; its text goes into the prompt box. Nothing starts." });
  return chosen ? (chosen.file ?? browse()) : undefined;
}

let promptLeadCheck: AbortController | undefined;
async function checkPromptLeads(board: Board, webview: vscode.Webview, token: string, check: import("./prompt-buttons").LeadCheck, unchecked: import("./prompt-buttons").PromptPart[], account: unknown) {
  promptLeadCheck?.abort();
  let controller!: AbortController;
  const started = Date.now(), by = promptButtonsMod().leadCheckModel();
  const answer = (parts: import("./prompt-buttons").PromptPart[], failed?: string) => void webview.postMessage({ promptChecked: { token, parts, by: by.name, ms: Date.now() - started, ...(failed ? { failed } : {}) } });
  try {
    const parts = await runTimedHelper({ timeoutMs: 20_000, onController: (c) => { controller = promptLeadCheck = c; } }, async (signal) => {
      const chosen = boardMod().accounts().find((a) => a.name === account);
      const configDir = chosen && !chosen.provider ? board.configDirOf({ account } as import("./board").Task) : accountsMod().activeConfigDir();
      return check.settle((await workerMod().textCall(helperRunDir(board.dir), by.model, configDir, check.packet, check.schema, signal, by.effort, undefined, sessionsMod().otherAccountDirs(configDir))).value);
    });
    answer(parts);
  } catch (e) {
    if (promptLeadCheck === controller) answer(unchecked, controller.signal.aborted ? "no answer in 20 s" : errMsg(e));
  } finally { if (promptLeadCheck === controller) promptLeadCheck = undefined; }
}

function pickPromptSubject(kind: import("./prompt-buttons").PromptKind, name: string, choices: import("./prompt-buttons").SubjectChoice[]): Promise<import("./prompt-buttons").Subject | undefined> {
  type Item = vscode.QuickPickItem & { subject?: import("./prompt-buttons").Subject };
  const QUESTIONS = { review: "which work?", compact: "which code or subsystem?" };
  const items: Item[] = [];
  let group = "";
  for (const c of choices) {
    if (c.group !== group) items.push({ label: (group = c.group), kind: vscode.QuickPickItemKind.Separator });
    items.push({ label: c.label, description: c.description, detail: c.detail, subject: c.subject });
  }
  return new Promise((resolve) => {
    const qp = vscode.window.createQuickPick<Item>();
    qp.title = `${name}: ${QUESTIONS[kind]}`; qp.items = items; qp.matchOnDescription = true; qp.matchOnDetail = true;
    qp.placeholder = choices.length ? "Pick one, or type it in your own words and press Enter. The prompt goes into the box; nothing starts." : "Nothing to pick from in this workspace yet. Type it in your own words and press Enter.";
    let done = false;
    const end = (subject?: import("./prompt-buttons").Subject) => { if (!done) { done = true; resolve(subject); qp.dispose(); } };
    qp.onDidAccept(() => end(qp.selectedItems[0]?.subject ?? (qp.value.trim() ? { text: qp.value.trim() } : undefined)));
    qp.onDidHide(() => end()); qp.show();
  });
}

export function readUserVaultsSetting(): unknown { return cfg()?.inspect("finish.vaults")?.globalValue; }

function resolveRealPath(target: string, depth = 0): string {
  if (depth > 40) throw new Error("Review document path contains too many symbolic links.");
  const abs = path.resolve(target);
  try { return fs.realpathSync(abs); }
  catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e;
    try { return resolveRealPath(path.resolve(path.dirname(abs), fs.readlinkSync(abs)), depth + 1); } catch { /* broken symlink */ }
    const parent = path.dirname(abs);
    return parent === abs ? abs : path.join(resolveRealPath(parent, depth + 1), path.basename(abs));
  }
}

export function resolveReviewDocumentPath(boardDir: string | undefined, file: string): string {
  if (!boardDir) throw new Error("Review document cannot be opened: board directory is unavailable.");
  const rootReal = resolveRealPath(boardDir), targetReal = resolveRealPath(path.resolve(boardDir, file));
  const rel = path.relative(WIN ? rootReal.toLowerCase() : rootReal, WIN ? targetReal.toLowerCase() : targetReal);
  if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) throw new Error("Refused to open a review document outside the board directory.");
  return targetReal;
}
