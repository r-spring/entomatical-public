/**
 * Provider panels (F131): a Grok or Antigravity card's conversation runs in a VS Code extension's own panel.
 * Antigravity: official extension (google.google-antigravity). Evidence: docs/evidence/parity-win-2026-11-27/F131.md.
 * Grok (29 November 2026: "Grok in the panel through a relay, with the prompt shown as a quoted line"; Linux and macOS):
 * pawelhuryn.grok-vscode-phuryn via wrapper/entomatical-grok.js; replaced the clipboard hand-over the user rejected.
 */
import { ANTIGRAVITY_FAMILIES, antigravityChoices, antigravityOrchestratorVariants, antigravityTakesEffort, isAntigravityOrchestrator, normalizeAgyOrchestrator, type AgyOrchestratorConfig } from "./acp";
import { newestOf } from "./models";
import { alive as pidAlive, sleep as pause } from "./sessions";
import { errMsg, readJson, tryOr } from "./util";
import { createHash, randomUUID } from "crypto";
import * as fs from "fs";
import * as net from "net";
import * as os from "os";
import * as path from "path";

export interface PanelHost {
  installed(id: string): boolean; activate(id: string): Promise<unknown>; exportsIfActive?(id: string): unknown;
  command(id: string, ...args: unknown[]): Promise<unknown>; fileUri(file: string): string; windowFolder?(): string | undefined;
  post(url: string, headers: Record<string, string>, body: string): Promise<{ status: number; text: string }>;
  webviewTab?(viewType: string): boolean; webviewTabActive?(viewType: string): boolean; tabColumn?(): number | undefined;
  moveTab?(viewType: string, column: number): Promise<void>; closeWebviewTab?(viewType: string): Promise<void>;
  boardSidebarVisible?(): boolean; commandTimeoutMs?: number; sleep?(ms: number): Promise<void>; platform?: NodeJS.Platform;
  antigravityNewTab?(): boolean; theme?(): "dark" | "light"; uiPlatform?(): "electron" | "web";
  hasConversationTab?(conversation: string): boolean;
  openConversationTab?(conversation: string, url: string, origin: string, opts?: { title?: string; cwd?: string; focus?: boolean; column?: number }): Promise<boolean>;
  closeConversationTab?(conversation: string): Promise<boolean>;
}

export interface PanelConversation {
  running: boolean; waiting?: boolean; folders: string[]; projectId?: string;
  created?: number; lastInput?: number; cancelled?: boolean; failed?: boolean;
}

export interface ProviderPanel {
  readonly extension: string; readonly name: string; readonly drives: boolean;
  start(cwd: string, prompt: string, title: string, repo: string, model?: string, effort?: string, agyOrchestrator?: AgyOrchestratorConfig): Promise<string | undefined>;
  open(conversation?: string, cwd?: string, title?: string): Promise<void>;
  send?(conversation: string, text: string, cwd?: string, model?: string, effort?: string, agyOrchestrator?: AgyOrchestratorConfig, title?: string): Promise<void>;
  stop?(conversation: string): Promise<void>; close?(conversation: string, cwd: string, timeoutMs: number): Promise<void>;
  archive?(conversation: string, opts?: { startedAt?: number }): Promise<void>;
  conversations?(): Promise<Map<string, PanelConversation>>;
  acceptAll?(conversation?: string, opts?: { background?: boolean }): Promise<boolean>;
  recoverStaleTab?(isDisposed?: () => boolean): Promise<boolean>;
  tabUrl?(conversation: string, cwd?: string): Promise<{ url: string; origin: string } | undefined>;
}

export interface PanelRecord { extension: string; name: string; conversation?: string; drives?: boolean }

export const ANTIGRAVITY_EXTENSION = "google.google-antigravity", ANTIGRAVITY_PANEL_NAME = "the Antigravity panel", ANTIGRAVITY_TAB = "jetski-web.editor", ANTIGRAVITY_DEDICATED_TAB = "entomatical.antigravityTab";
export const GROK_EXTENSION = "pawelhuryn.grok-vscode-phuryn";
export const GROK_RELAY = path.join(os.homedir(), ".entomatical", "entomatical-grok");
export const GROK_INNER = path.join(os.homedir(), ".entomatical", "grok-inner");
export const GROK_RELAY_DIR = path.join(os.homedir(), ".entomatical", "grok-relay");
const HUB_SERVICE = "exa.language_server_pb.LanguageServerService", EFFORT_RE = /-(low|medium|high|xhigh|max)$/;

/** Builds the authenticated Antigravity hub iframe URL for a dedicated per-task conversation tab (F220). */
export function antigravityTabUrl(port: number, conversation: string, opts: { bootstrapToken?: string; workspaceUri?: string; theme?: "dark" | "light"; platform?: "electron" | "web" } = {}): string {
  const url = new URL(`http://127.0.0.1:${port}/c/${encodeURIComponent(conversation)}`);
  url.searchParams.set("useWebSocket", "true");
  url.searchParams.set("hostTheme", opts.theme === "light" ? "light" : "dark");
  url.searchParams.set("enableMicrophone", "false");
  url.searchParams.set("platform", opts.platform === "web" ? "web" : "electron");
  if (opts.workspaceUri) url.searchParams.set("workspaceUri", opts.workspaceUri);
  if (opts.bootstrapToken) url.hash = new URLSearchParams({ t: opts.bootstrapToken }).toString();
  return url.toString();
}

/** Webview HTML for a dedicated Antigravity conversation tab (F220). */
export function antigravityTabHtml(iframeUrl: string, origin: string, state: { conversation: string; title?: string; cwd?: string }): string {
  const safeOrigin = new URL(origin).origin;
  const escapedUrl = iframeUrl.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const stateJson = JSON.stringify(state).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${safeOrigin} ${safeOrigin}/; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:var(--vscode-editor-background,#1e1e1e);}iframe{position:fixed;inset:0;width:100%;height:100%;border:0;}</style>
</head>
<body>
<iframe id="agy-frame" src="${escapedUrl}" allow="clipboard-read; clipboard-write" sandbox="allow-scripts allow-same-origin allow-popups allow-forms allow-popups-to-escape-sandbox allow-downloads"></iframe>
<script>(function(){try{if(typeof acquireVsCodeApi==='function')acquireVsCodeApi().setState(${stateJson});}catch(e){}})();</script>
</body>
</html>`;
}

/** A folder URI or path in one form, so the extension's two spellings and a path compare equal. */
export function normalFolder(folder: string, platform: NodeJS.Platform = process.platform): string {
  let s = folder.trim();
  if (/^file:\/\//i.test(s)) {
    let rest = tryOr(() => decodeURIComponent(s.replace(/^file:\/\//i, "")), s.replace(/^file:\/\//i, ""));
    if (/^localhost\//i.test(rest)) rest = rest.slice("localhost".length); else if (rest && !rest.startsWith("/")) rest = `//${rest}`;
    s = rest;
  }
  s = s.replace(/\\/g, "/").replace(/^\/([A-Za-z]:)/, "$1").replace(/\/+$/, "");
  return platform === "win32" ? s.toLowerCase() : s;
}

type AgyRawSummary = {
  status?: unknown; killed?: unknown; notFullyIdle?: unknown; hasActiveChildren?: unknown; hasRunningSubagents?: unknown;
  backgroundTaskCount?: unknown; waitingSteps?: unknown; createdTime?: unknown; lastUserInputTime?: unknown;
  latestExecutorTerminationReason?: unknown; workspaces?: unknown;
  trajectoryMetadata?: { workspaceUris?: unknown; projectId?: string; parentConversationId?: unknown; rootConversationId?: unknown };
};

const agySummaryWaiting = (s: AgyRawSummary): boolean => s.killed !== true && Array.isArray(s.waitingSteps) && s.waitingSteps.length > 0;
const agySummaryRunning = (s: AgyRawSummary): boolean =>
  s.killed !== true && (s.status !== "CASCADE_RUN_STATUS_IDLE" || s.notFullyIdle === true || s.hasActiveChildren === true ||
    s.hasRunningSubagents === true || (typeof s.backgroundTaskCount === "number" && s.backgroundTaskCount > 0) || agySummaryWaiting(s));

/** GetAllCascadeTrajectories' answer as conversations. */
export function antigravityConversations(answer: unknown, platform: NodeJS.Platform = process.platform): Map<string, PanelConversation> {
  const out = new Map<string, PanelConversation>(), all = (answer as { trajectorySummaries?: unknown })?.trajectorySummaries;
  if (!all || typeof all !== "object") return out;
  const time = (v: unknown) => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : undefined; };
  const parents = new Map<string, string>(), roots = new Map<string, string>(), activeChildren: string[] = [], waitingChildren: string[] = [];
  for (const [id, raw] of Object.entries(all as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object") continue;
    const s = raw as AgyRawSummary, meta = s.trajectoryMetadata;
    const listed = [...(Array.isArray(s.workspaces) ? s.workspaces.map((w) => (w as { workspaceFolderAbsoluteUri?: unknown })?.workspaceFolderAbsoluteUri) : []),
      ...(Array.isArray(meta?.workspaceUris) ? meta.workspaceUris : [])];
    const reason = typeof s.latestExecutorTerminationReason === "string" ? s.latestExecutorTerminationReason : "";
    const waiting = agySummaryWaiting(s), running = agySummaryRunning(s);
    const parent = typeof meta?.parentConversationId === "string" && meta.parentConversationId && meta.parentConversationId !== id ? meta.parentConversationId : undefined;
    const root = typeof meta?.rootConversationId === "string" && meta.rootConversationId && meta.rootConversationId !== id ? meta.rootConversationId : undefined;
    if (parent) parents.set(id, parent);
    if (root) roots.set(id, root);
    if (running && (parent || root)) activeChildren.push(id);
    if (waiting && (parent || root)) waitingChildren.push(id);
    out.set(id, {
      running, ...(waiting ? { waiting: true } : {}),
      folders: [...new Set(listed.filter((u): u is string => typeof u === "string" && !!u).map((u) => normalFolder(u, platform)))],
      projectId: meta?.projectId, created: time(s.createdTime), lastInput: time(s.lastUserInputTime),
      cancelled: reason.endsWith("_USER_CANCELED") || undefined, failed: reason.endsWith("_ERROR") || undefined,
    });
  }
  const propagate = (ids: string[], apply: (e: PanelConversation) => void) => {
    for (const childId of ids) {
      const rootEntry = roots.get(childId) ? out.get(roots.get(childId)!) : undefined;
      if (rootEntry) apply(rootEntry);
      const seen = new Set<string>([childId]);
      for (let cur = parents.get(childId); cur && !seen.has(cur); cur = parents.get(cur)) { seen.add(cur); const e = out.get(cur); if (e) apply(e); }
    }
  };
  propagate(activeChildren, (e) => { e.running = true; });
  propagate(waitingChildren, (e) => { e.waiting = true; e.running = true; });
  return out;
}

/** The Antigravity extension's panel, driven through its commands and its window's local server. */
export function antigravityPanel(host: PanelHost): ProviderPanel {
  const sleep = host.sleep ?? pause, platform = host.platform ?? process.platform, commandTimeoutMs = host.commandTimeoutMs ?? 10_000;
  let tabMove: Promise<boolean> | undefined, openSeq = 0, lastInteractiveConversation: string | undefined, lastInteractiveAt = 0, lastOpenedConversation: string | undefined, lastOpenedAt = 0;
  const named = (a: { port?: unknown; csrfToken?: unknown } | undefined): a is { port: number; csrfToken: string } =>
    !!a && typeof a.port === "number" && !!a.port && typeof a.csrfToken === "string";
  const readApi = (passive = false) =>
    (passive && host.exportsIfActive ? Promise.resolve(host.exportsIfActive(ANTIGRAVITY_EXTENSION)) : host.activate(ANTIGRAVITY_EXTENSION)) as Promise<{ port?: unknown; csrfToken?: unknown } | undefined>;
  const poll = async (check: () => boolean | Promise<boolean>, attempts: number, ms: number, sleepFirst = false): Promise<boolean> => {
    for (let i = 0; i < attempts; i++) { if (sleepFirst) await sleep(ms); if (await check()) return true; if (!sleepFirst) await sleep(ms); }
    return sleepFirst ? false : check();
  };

  const hub = async (method: string, body: object, patient = false, passive = false): Promise<unknown> => {
    let api = await readApi(passive);
    if (patient && !named(api)) await poll(async () => { api = await readApi(passive); return named(api); }, 20, 500, true);
    if (!named(api)) throw new Error("The Antigravity extension named no local server to ask (it may still be starting).");
    let target = api;
    const transient = (e: unknown) => { const c = (e as { code?: unknown })?.code, st = (e as { status?: unknown })?.status; return c === "ECONNREFUSED" || c === "ECONNRESET" || /did not answer/i.test(errMsg(e)) || (typeof st === "number" && st >= 502 && st <= 504); };
    const maxAttempts = patient ? 3 : 2;
    let r: { status: number; text: string } | undefined;
    for (let attempt = 1; ; attempt++) {
      try {
        r = await host.post(`http://127.0.0.1:${target.port}/${HUB_SERVICE}/${method}`, { "Content-Type": "application/json", "Connect-Protocol-Version": "1", "x-codeium-csrf-token": target.csrfToken }, JSON.stringify(body));
        if (r.status === 200 || attempt >= (patient ? maxAttempts : 1) || r.status < 502 || r.status > 504) break;
      } catch (e) { if (attempt >= maxAttempts || ((e as { code?: unknown })?.code !== "ECONNREFUSED" && (!patient || !transient(e)))) throw e; }
      await sleep(500 * attempt);
      const nextApi = await readApi(passive);
      if (named(nextApi)) target = nextApi;
    }
    if (r!.status !== 200) throw Object.assign(new Error(`Antigravity's server answered ${r!.status} to ${method}.`), { status: r!.status });
    try { return JSON.parse(r!.text || "{}"); } catch { throw new Error(`Antigravity's server answered ${method} with text that is not JSON.`); }
  };

  const conversations = async (passive = false) => antigravityConversations(await hub("GetAllCascadeTrajectories", {}, false, passive), platform);
  type ModelConfig = { modelId: string; modelOrAlias?: { model?: string } };

  const readModelConfigs = async (): Promise<ModelConfig[]> => {
    type Configs = { clientModelConfigs?: ModelConfig[] };
    let { clientModelConfigs = [] } = await hub("GetCascadeModelConfigData", {}, true) as Configs;
    for (let i = 0; !clientModelConfigs.length && i < 20; i++) { await sleep(500); ({ clientModelConfigs = [] } = await hub("GetCascadeModelConfigData", {}) as Configs); }
    return clientModelConfigs;
  };

  const resolveFromConfigs = (configs: ModelConfig[], model: string, effort?: string): string => {
    const ids = configs.map((c) => c.modelId).filter(Boolean), stripEffort = (s: string) => s.replace(EFFORT_RE, "");
    const pickVariant = (base: string) => { const want = `${base}-${effort || "high"}`; return ids.includes(want) || effort ? want : ids.find((c) => stripEffort(c) === base) ?? want; };
    let id = model;
    if (ANTIGRAVITY_FAMILIES.includes(model)) { const newest = newestOf("antigravity", model, ids); if (newest) id = pickVariant(stripEffort(newest)); }
    else if (effort && !EFFORT_RE.test(model) && ids.includes(`${model}-${effort}`)) id = `${model}-${effort}`;
    else if (effort && ids.includes(model) && !EFFORT_RE.test(model)) throw new Error(`The Antigravity panel does not offer ${model} at ${effort} effort.`);
    else if (!ids.includes(model) && (effort || antigravityTakesEffort(model) || ids.some((c) => stripEffort(c) === model))) id = pickVariant(model);
    const selected = configs.find((c) => c.modelId === id)?.modelOrAlias?.model;
    if (!selected) throw new Error(`The Antigravity panel does not offer ${model}${effort ? ` at ${effort} effort` : ""}.`);
    return selected;
  };

  const panelSelection = async (model: string, effort?: string, agyOrchestrator?: AgyOrchestratorConfig) => {
    const variants = isAntigravityOrchestrator(model) ? antigravityOrchestratorVariants(model, agyOrchestrator, true) : undefined, configs = await readModelConfigs();
    if (!variants) { const m = resolveFromConfigs(configs, model, effort); return { requestedModel: m, planModel: m }; }
    const planModel = resolveFromConfigs(configs, variants.plannerId ?? model);
    return {
      requestedModel: configs.some((c) => c.modelId === model && c.modelOrAlias?.model) ? resolveFromConfigs(configs, model) : planModel,
      planModel, executionModel: variants.executorId ? resolveFromConfigs(configs, variants.executorId) : undefined,
    };
  };

  const defaultModelSelection = async (model?: string, effort?: string, agyOrchestrator?: AgyOrchestratorConfig) => {
    if (model) return panelSelection(model, effort, agyOrchestrator);
    const configs = await readModelConfigs();
    const firstChoice = antigravityChoices()[0]?.[0];
    if (firstChoice) {
      try { const m = resolveFromConfigs(configs, firstChoice, effort); return { requestedModel: m, planModel: m }; } catch { /* fall back to first advertised config */ }
    }
    const fallback = configs.find((c) => c.modelOrAlias?.model)?.modelOrAlias?.model;
    return fallback ? { requestedModel: fallback, planModel: fallback } : undefined;
  };

  const useNewTab = () => !!host.antigravityNewTab?.() && !!host.openConversationTab;

  const mintTabUrl = async (conversation: string, cwd?: string): Promise<{ url: string; origin: string } | undefined> => {
    let api = await readApi(false);
    if (!named(api)) await poll(async () => { api = await readApi(false); return named(api); }, 20, 500, true);
    if (!named(api)) return undefined;
    const origin = `http://127.0.0.1:${api.port}`;
    try {
      const r = await host.post(`${origin}/auth/mint`, { "Content-Type": "application/json", "x-codeium-csrf-token": api.csrfToken }, JSON.stringify({ allowedOrigin: origin }));
      if (r.status !== 200) return undefined;
      const parsed = JSON.parse(r.text || "{}") as { bootstrapToken?: unknown };
      const bootstrapToken = typeof parsed.bootstrapToken === "string" && parsed.bootstrapToken ? parsed.bootstrapToken : undefined;
      if (!bootstrapToken) return undefined;
      return {
        url: antigravityTabUrl(api.port, conversation, {
          bootstrapToken,
          workspaceUri: cwd ? host.fileUri(cwd) : undefined,
          theme: host.theme?.() ?? "dark",
          platform: host.uiPlatform?.() ?? "electron",
        }),
        origin,
      };
    } catch { return undefined; }
  };

  const openDedicatedTab = async (conversation: string, opts: { title?: string; cwd?: string; focus?: boolean } = {}): Promise<boolean> => {
    if (!host.openConversationTab) return false;
    let opened = false;
    if (host.hasConversationTab?.(conversation)) {
      opened = await host.openConversationTab(conversation, "", "", { title: opts.title, cwd: opts.cwd, focus: opts.focus });
    } else {
      const minted = await mintTabUrl(conversation, opts.cwd);
      if (!minted) return false;
      opened = await host.openConversationTab(conversation, minted.url, minted.origin, { title: opts.title, cwd: opts.cwd, focus: opts.focus, column: host.tabColumn?.() });
    }
    if (opened) {
      lastOpenedConversation = conversation; lastOpenedAt = Date.now();
      if (opts.focus) { lastInteractiveConversation = conversation; lastInteractiveAt = Date.now(); }
    }
    return opened;
  };

  const projectFor = async (repo: string) => {
    type Project = { id: string; archived?: boolean; isWorkspaceOnly?: boolean; projectResources?: { resources?: { folderUri?: string; gitFolder?: { folderUri?: string } }[] } };
    const uri = host.fileUri(repo), folder = normalFolder(uri, platform);
    const find = async (): Promise<string | undefined> => {
      const { projectIds } = await hub("ListProjects", {}, true) as { projectIds?: string[] };
      if (!projectIds?.length) return undefined;
      const { projects, failedIds } = await hub("ReadProjects", { ids: projectIds }) as { projects?: Project[]; failedIds?: string[] };
      if (!projects || failedIds?.length) throw new Error("Antigravity could not read its projects.");
      const matches = projects.filter((p) => !p.archived && p.projectResources?.resources?.some((r) => normalFolder(r.folderUri ?? r.gitFolder?.folderUri ?? "", platform) === folder));
      const explicit = matches.filter((p) => !p.isWorkspaceOnly), candidates = explicit.length ? explicit : matches;
      if (candidates.length > 1) throw new Error(`Several Antigravity projects include ${repo}. The board cannot choose between them.`);
      return candidates[0]?.id;
    };
    const found = await find();
    if (found) return found;
    const create = async (name: string) => { const id = randomUUID(); await hub("CreateProject", { project: { id, name, isWorkspaceOnly: true, projectResources: { resources: [{ folderUri: uri }] } } }); return id; };
    const base = (platform === "win32" ? path.win32 : path.posix).basename(repo);
    try { return await create(base); } catch (e) {
      if ((e as { status?: number }).status !== 409) throw e;
      return (await find()) ?? create(`${base} ${createHash("sha256").update(folder).digest("hex").slice(0, 8)}`);
    }
  };

  const sendBox = async (sent: (all: Map<string, PanelConversation>) => boolean): Promise<boolean> => {
    for (let i = 0; i < 3; i++) {
      await host.command("antigravity.triggerSend");
      if (await poll(async () => { try { return sent(await conversations()); } catch { return false; } }, 12, 250, true)) return true;
    }
    return false;
  };

  const runCommand = async (id: string, args: unknown[], timeoutMs: number, label: string): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([host.command(id, ...args), new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`${label} did not respond in ${Math.round(timeoutMs / 1000)} s.`)), timeoutMs); timer.unref?.(); })]);
    } finally { clearTimeout(timer); }
  };

  /** The chat in an editor tab, as Claude's and Codex's conversations are, in every window (29 November 2026). */
  const tab = async (): Promise<boolean> => {
    if (!host.webviewTab || host.webviewTab(ANTIGRAVITY_TAB)) return false;
    if (tabMove) return tabMove;
    const run = (async () => {
      try {
        await host.activate(ANTIGRAVITY_EXTENSION);
        if (host.webviewTab!(ANTIGRAVITY_TAB)) return false;
        const column = host.tabColumn?.();
        await runCommand("antigravity.moveBetweenEditorAndSidebar", [], commandTimeoutMs, "Moving the Antigravity panel to an editor tab");
        if (!(await poll(() => host.webviewTab!(ANTIGRAVITY_TAB), 20, 25))) return false;
        if (column !== undefined) await host.moveTab?.(ANTIGRAVITY_TAB, column).catch(() => undefined);
        return true;
      } catch { return false; }
    })();
    tabMove = run;
    try { return await run; } finally { if (tabMove === run) tabMove = undefined; }
  };

  const recreateTab = async (): Promise<boolean> => {
    if (!host.closeWebviewTab || !host.webviewTab) return false;
    await host.closeWebviewTab(ANTIGRAVITY_TAB);
    await poll(() => !host.webviewTab!(ANTIGRAVITY_TAB), 20, 25);
    await sleep(60); return tab();
  };

  const openInPanel = async (conversation?: string, { focusAfter = false, supersede = false } = {}): Promise<void> => {
    const seq = ++openSeq, stale = () => supersede && seq !== openSeq;
    await host.activate(ANTIGRAVITY_EXTENSION); if (stale()) return;
    let freshTab = await tab(); if (stale()) return;
    const invoke = (ms: number) => runCommand(conversation ? "antigravity.openConversation" : "antigravity.toggleChatFocus", conversation ? [conversation] : ["focus"], ms, "The Antigravity panel");
    const hadTab = !!host.webviewTab?.(ANTIGRAVITY_TAB), wasSidebar = host.boardSidebarVisible?.() === true;
    let recovered = false;
    try { await invoke(freshTab ? commandTimeoutMs * 2 : commandTimeoutMs); }
    catch (err) {
      if (stale()) return;
      if (!hadTab || !host.closeWebviewTab) throw err;
      freshTab = await recreateTab(); recovered = true; if (stale()) return;
      await invoke(freshTab ? commandTimeoutMs * 2 : commandTimeoutMs);
    }
    if (stale()) return;
    if (!recovered && hadTab && host.closeWebviewTab) {
      const tabActive = host.webviewTabActive ? await poll(() => host.webviewTabActive!(ANTIGRAVITY_TAB), 15, 20) : true;
      if (stale()) return;
      if (!tabActive || (wasSidebar && host.boardSidebarVisible?.() === false)) {
        freshTab = await recreateTab(); if (stale()) return;
        await invoke(freshTab ? commandTimeoutMs * 2 : commandTimeoutMs); if (stale()) return;
      }
    }
    if (conversation && freshTab) { await sleep(250); if (stale()) return; await invoke(commandTimeoutMs); if (stale()) return; }
    if (conversation) { lastOpenedConversation = conversation; lastOpenedAt = Date.now(); }
    if (conversation && focusAfter) {
      lastInteractiveConversation = conversation; lastInteractiveAt = Date.now();
      void runCommand("antigravity.toggleChatFocus", ["focus"], commandTimeoutMs, "The Antigravity panel").catch(() => undefined);
    }
  };

  const sendCascadeMessage = (conversation: string, text: string, planModel: string, executionModel?: string) =>
    hub("SendUserCascadeMessage", { cascadeId: conversation, items: [{ text }], cascadeConfig: { plannerConfig: { planModel, ...(executionModel ? { planExecuteConfig: { executionModel } } : {}) } } });

  const sendDirect = async (conversation: string, text: string, planModel: string, executionModel?: string) => {
    await openInPanel(conversation);
    await sendCascadeMessage(conversation, text, planModel, executionModel);
  };

  const send = async (conversation: string, text: string, cwd?: string, model?: string, effort?: string, agyOrchestrator?: AgyOrchestratorConfig, title?: string) => {
    if (useNewTab()) {
      const s = await defaultModelSelection(model, effort, agyOrchestrator);
      if (s) {
        if (!(await openDedicatedTab(conversation, { title, cwd, focus: false }))) await openInPanel(conversation);
        await sendCascadeMessage(conversation, text, s.planModel, s.executionModel);
        return;
      }
    }
    const hasOrch = !!model && isAntigravityOrchestrator(model) && !!normalizeAgyOrchestrator(agyOrchestrator);
    if (platform === "linux" || hasOrch) { const s = await panelSelection(model || antigravityChoices()[0][0], effort, agyOrchestrator); return sendDirect(conversation, text, s.planModel, s.executionModel); }
    await openInPanel(conversation); await sleep(500);
    const was = (await conversations()).get(conversation)?.lastInput ?? 0;
    await host.command("antigravity.addContext", text); await sleep(500);
    if (!(await sendBox((all) => { const c = all.get(conversation); return !!c && (c.running || (c.lastInput ?? 0) > was); }))) {
      throw new Error("The message is in the Antigravity panel's box, but the panel did not send it. Press Enter there.");
    }
  };

  return {
    extension: ANTIGRAVITY_EXTENSION, name: ANTIGRAVITY_PANEL_NAME, drives: true, conversations: () => conversations(true),
    tabUrl: (conversation, cwd) => mintTabUrl(conversation, cwd),
    async recoverStaleTab(isDisposed = () => false) {
      const ok = () => openSeq === 0 && !isDisposed() && !!host.webviewTab?.(ANTIGRAVITY_TAB);
      if (!ok() || !host.installed(ANTIGRAVITY_EXTENSION) || !host.closeWebviewTab) return false;
      let api = await readApi(true);
      if (!named(api) && !(await poll(async () => { if (!ok()) return true; api = await readApi(true); return named(api); }, 60, 500, true))) return false;
      return named(api) && ok() ? recreateTab().catch(() => false) : false;
    },
    async start(cwd, prompt, title, repo, model, effort, agyOrchestrator) {
      const newTab = useNewTab();
      const pick = model || (platform === "linux" ? antigravityChoices()[0][0] : undefined);
      const selection = pick ? await panelSelection(pick, effort, agyOrchestrator) : (newTab ? await defaultModelSelection(undefined, effort, agyOrchestrator) : undefined);
      const projectId = await projectFor(repo), uri = host.fileUri(cwd);
      const { cascadeId } = await hub("StartCascade", { source: "CORTEX_TRAJECTORY_SOURCE_VSCODE", ...(selection ? { requestedModel: selection.requestedModel } : {}), projectEnvConfig: { projectId }, workspaceUris: [uri], overrideWorkspaceUris: [uri] }) as { cascadeId?: string };
      if (!cascadeId) throw new Error("Antigravity did not return a conversation ID.");
      const c = (await conversations()).get(cascadeId);
      if (!c || c.projectId !== projectId || !c.folders.includes(normalFolder(uri, platform))) throw new Error("Antigravity did not open the conversation in the selected project and task worktree.");
      if (selection?.executionModel) await hub("UpdateConversationAnnotations", { cascadeId, annotations: { planExecute: true }, mergeAnnotations: true }).catch(() => undefined);
      if (newTab && selection && await openDedicatedTab(cascadeId, { title, cwd, focus: true })) {
        await sendCascadeMessage(cascadeId, prompt, selection.planModel, selection.executionModel);
      } else if (selection) {
        await sendDirect(cascadeId, prompt, selection.planModel, selection.executionModel);
      } else {
        await send(cascadeId, prompt, cwd, model, effort, agyOrchestrator, title);
      }
      return cascadeId;
    },
    async open(conversation, cwd, title) {
      if (useNewTab()) {
        if (!conversation) { await host.activate(ANTIGRAVITY_EXTENSION); return; }
        if (await openDedicatedTab(conversation, { title, cwd, focus: true })) return;
      }
      await openInPanel(conversation, { focusAfter: true, supersede: true });
    },
    send,
    async stop(conversation) {
      try {
        const summaries = (await hub("GetAllCascadeTrajectories", {}) as { trajectorySummaries?: Record<string, AgyRawSummary> })?.trajectorySummaries;
        if (summaries && typeof summaries === "object") {
          const parents = new Map<string, string>();
          for (const [id, s] of Object.entries(summaries)) { const p = s?.trajectoryMetadata?.parentConversationId; if (typeof p === "string" && p && p !== id) parents.set(id, p); }
          const isDescendant = (id: string, root: unknown): boolean => {
            if (root === conversation) return true;
            const seen = new Set<string>([id]);
            for (let cur = parents.get(id); cur && !seen.has(cur); cur = parents.get(cur)) { if (cur === conversation) return true; seen.add(cur); }
            return false;
          };
          for (const [id, s] of Object.entries(summaries)) {
            if (id !== conversation && s && agySummaryRunning(s) && isDescendant(id, s.trajectoryMetadata?.rootConversationId)) await hub("CancelCascadeInvocation", { cascadeId: id }).catch(() => undefined);
          }
        }
      } catch { /* best effort; still cancel the main conversation below */ }
      await hub("CancelCascadeInvocation", { cascadeId: conversation });
    },
    async acceptAll(conversation?: string, opts?: { background?: boolean }): Promise<boolean> {
      if (!host.installed(ANTIGRAVITY_EXTENSION)) return false;
      if (opts?.background && conversation && lastInteractiveConversation && lastInteractiveConversation !== conversation && Date.now() - lastInteractiveAt < 15_000 && host.webviewTabActive?.(ANTIGRAVITY_TAB)) return false;
      await host.activate(ANTIGRAVITY_EXTENSION);
      if (conversation) { await openInPanel(conversation, { focusAfter: false, supersede: true }).catch(() => undefined); await sleep(250); }
      try { await runCommand("antigravity.acceptAllChanges", [], commandTimeoutMs, "Accepting Antigravity changes"); return true; } catch { return false; }
    },
    async archive(conversation: string, opts?: { startedAt?: number }): Promise<void> {
      if (!host.installed(ANTIGRAVITY_EXTENSION)) return;
      const seq = openSeq;
      try {
        await hub("UpdateConversationAnnotations", { cascadeId: conversation, annotations: { archived: true }, mergeAnnotations: true });
      } finally {
        if (lastInteractiveConversation === conversation) { lastInteractiveConversation = undefined; lastInteractiveAt = 0; }
        if (lastOpenedConversation === conversation) { lastOpenedConversation = undefined; lastOpenedAt = 0; }
        const closedDedicated = await host.closeConversationTab?.(conversation).catch(() => false);
        if (!closedDedicated && !useNewTab()) {
          const switchedDuringFinish = opts?.startedAt !== undefined && !!lastOpenedConversation && lastOpenedConversation !== conversation && lastOpenedAt > opts.startedAt;
          if (openSeq === seq && !switchedDuringFinish) await host.closeWebviewTab?.(ANTIGRAVITY_TAB).catch(() => undefined);
        }
      }
    },
  };
}

/** One line to a carried session's socket and the relay's one-line answer. */
function relayCommand(sock: string, command: object): Promise<void> {
  return new Promise((resolve, reject) => {
    const c = net.connect(sock); let buf = "", done = false;
    const end = (e?: Error) => { if (done) return; done = true; c.destroy(); if (e) reject(e); else resolve(); };
    c.setEncoding("utf8");
    c.setTimeout(5000, () => end(new Error("The Grok relay did not answer in 5 s.")));
    c.on("connect", () => c.write(JSON.stringify(command) + "\n"));
    c.on("data", (d: string) => {
      buf += d; const i = buf.indexOf("\n");
      if (i < 0) return;
      const a = tryOr(() => JSON.parse(buf.slice(0, i)) as { ok?: unknown; error?: unknown }, null);
      if (!a) return end(new Error("The Grok relay answered with text that is not JSON."));
      end(a.ok === true ? undefined : new Error(typeof a.error === "string" ? a.error : "The Grok relay refused the command."));
    });
    c.on("error", (e: NodeJS.ErrnoException) => end(e.code === "ENOENT" || e.code === "ECONNREFUSED" ? new Error("This Grok session is not open in this window; open it in the Grok panel first.") : e));
    c.on("close", () => end(new Error("The Grok relay closed the connection without an answer.")));
  });
}

export type GrokRelayState = { pid?: unknown; cwd?: unknown; running?: unknown; waiting?: unknown; cancelled?: unknown; failed?: unknown; launch?: unknown; updated?: unknown };
const alive = (pid: unknown) => typeof pid === "number" && pidAlive(pid);
const RELAY_STATE_CACHE_LIMIT = 256, DEAD_STATE_GRACE_MS = 5_000;
const relayStateCache = new Map<string, { stamp: string; state?: GrokRelayState }>(), launchQueues = new Map<string, Promise<void>>();

function relayStateLive(pid: unknown, state: GrokRelayState, fileMtimeMs: number, id: string, nameSet: Set<string>, now: number, procStartCache: Map<number, number>): boolean {
  if (!alive(pid)) return false;
  if (process.platform === "linux" && typeof pid === "number") {
    let ctimeMs = procStartCache.get(pid);
    if (ctimeMs === undefined) {
      try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8"), ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
        const btime = Number(/^btime (\d+)$/m.exec(fs.readFileSync("/proc/stat", "utf8"))?.[1]);
        ctimeMs = btime * 1000 + ticks * 10;
        if (!Number.isFinite(ctimeMs)) throw new Error("unreadable start time");
        if (procStartCache.size >= RELAY_STATE_CACHE_LIMIT) procStartCache.clear();
        procStartCache.set(pid, ctimeMs);
      } catch { /* unreadable proc entry; fall through */ }
    }
    if (ctimeMs !== undefined && ctimeMs > fileMtimeMs + 2_000) return false;
  }
  return !(typeof state.updated === "string" && now - fileMtimeMs > DEAD_STATE_GRACE_MS && !nameSet.has(`${id}.sock`));
}

/** Every carried session's state file whose relay is alive, by session id. */
export function grokRelayStates(dir = GROK_RELAY_DIR): Map<string, GrokRelayState> {
  const out = new Map<string, GrokRelayState>();
  let names: string[];
  try { names = fs.readdirSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return out; throw e; }
  const pruneDir = (keep?: Set<string>) => { for (const k of [...relayStateCache.keys()]) if (path.dirname(k) === dir && (!keep || !keep.has(path.basename(k)))) relayStateCache.delete(k); };
  const candidates = names.filter((n) => n.endsWith(".json") && n !== "pending.json" && !n.startsWith("taken-") && !n.startsWith("failed-"));
  if (!candidates.length) { pruneDir(); return out; }
  const nameSet = new Set(names), now = Date.now(), procStartCache = new Map<number, number>();
  pruneDir(nameSet);
  for (const name of candidates) {
    const file = path.join(dir, name);
    let st: fs.Stats;
    try { st = fs.statSync(file); } catch { relayStateCache.delete(file); continue; }
    const stamp = `${st.ino}:${st.mtimeMs}:${st.size}`;
    let cached = relayStateCache.get(file);
    if (cached && cached.stamp === stamp) { relayStateCache.delete(file); relayStateCache.set(file, cached); }
    else {
      const s = readJson<GrokRelayState | undefined>(file, undefined);
      if (!s || typeof s !== "object") { relayStateCache.delete(file); continue; }
      cached = { stamp, state: s }; relayStateCache.delete(file); relayStateCache.set(file, cached);
      while (relayStateCache.size > RELAY_STATE_CACHE_LIMIT) relayStateCache.delete(relayStateCache.keys().next().value!);
    }
    const s = cached.state, id = name.slice(0, -5);
    if (!s) continue;
    if (relayStateLive(s.pid, s, st.mtimeMs, id, nameSet, now, procStartCache)) out.set(id, s);
    else if (now - st.mtimeMs > DEAD_STATE_GRACE_MS) {
      tryOr(() => fs.rmSync(file, { force: true }), undefined);
      if (!alive(s.pid) && nameSet.has(`${id}.sock`)) tryOr(() => fs.rmSync(path.join(dir, `${id}.sock`), { force: true }), undefined);
      relayStateCache.delete(file);
    }
  }
  return out;
}

/** The Grok extension's panel, driven through the Grok relay (wrapper/entomatical-grok.js). */
export function grokPanel(host: PanelHost, extension = GROK_EXTENSION, dir = GROK_RELAY_DIR): ProviderPanel {
  const sleep = host.sleep ?? pause, platform = host.platform ?? process.platform, states = () => grokRelayStates(dir);
  const conversations = async () => {
    const out = new Map<string, PanelConversation>();
    for (const [id, s] of states()) {
      out.set(id, { running: s.running === true, ...(s.waiting === true ? { waiting: true } : {}), folders: typeof s.cwd === "string" ? [normalFolder(s.cwd, platform)] : [], cancelled: s.cancelled === true || undefined, failed: s.failed === true || undefined });
    }
    return out;
  };
  const sock = (conversation: string) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(conversation)) throw new Error("This Grok session is not open in this window; open it in the Grok panel first.");
    return path.join(dir, `${conversation}.sock`);
  };
  const launch = async (fields: { cwd: string; prompt?: string; resume?: string }, again: string): Promise<string> => {
    const queueKey = path.resolve(dir), prev = launchQueues.get(queueKey) ?? Promise.resolve();
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; }), tail = prev.then(() => gate);
    launchQueues.set(queueKey, tail); await prev;
    try {
      const from = host.windowFolder?.();
      if (!from) throw new Error("The Grok panel starts its sessions in this window's folder, and this window has none open.");
      await host.activate(extension); await host.command("grok.open");
      const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`, pending = path.join(dir, "pending.json"), failed = path.join(dir, `failed-${id}.json`), tmp = `${pending}.${process.pid}.${id}.tmp`;
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try {
        fs.writeFileSync(tmp, JSON.stringify({ from, ...fields, id }), { mode: 0o600 });
        for (let attempt = 1; ; attempt++) {
          try { fs.renameSync(tmp, pending); break; }
          catch (err) { const c = (err as NodeJS.ErrnoException).code; if (attempt >= 4 || (c !== "EPERM" && c !== "EBUSY")) throw err; await sleep(50 * attempt); }
        }
      } catch (err) { tryOr(() => fs.rmSync(tmp, { force: true }), undefined); throw err; }
      const unclaim = () => tryOr(() => { if (JSON.parse(fs.readFileSync(pending, "utf8")).id === id) fs.rmSync(pending); }, undefined);
      try {
        await host.command("grok.newSession");
        for (let i = 0; i < 120; i++) {
          for (const [conversation, s] of states()) if (s.launch === id) return conversation;
          const why = readJson<{ error?: { message?: unknown } } | undefined>(failed, undefined)?.error;
          if (why !== undefined) { fs.rmSync(failed, { force: true }); throw new Error(`Grok could not load this card's conversation${typeof why?.message === "string" && why.message ? ` (${why.message})` : ""}.`); }
          await sleep(250);
        }
      } catch (e) { unclaim(); throw e; }
      unclaim();
      throw new Error(`The Grok panel started no session for this card in 30 s. Open the Grok panel and connect Grok Build once (its first-run screen), then ${again}.`);
    } finally { release(); if (launchQueues.get(queueKey) === tail) launchQueues.delete(queueKey); }
  };
  const ensureOpen = async (conversation: string, cwd: string) => { if (!states().has(conversation)) await launch({ cwd, resume: conversation }, "try again"); };
  return {
    extension, name: "the Grok panel", drives: true, conversations,
    start: (cwd, prompt) => launch({ cwd, prompt }, "press Start again"),
    async open(conversation, cwd) { if (conversation && cwd) await ensureOpen(conversation, cwd); await host.command("grok.open"); },
    async send(conversation, text, cwd) { if (cwd) await ensureOpen(conversation, cwd); await relayCommand(sock(conversation), { op: "prompt", text }); },
    async close(conversation, cwd, timeoutMs) {
      const state = states().get(conversation);
      if (!state || typeof state.cwd !== "string" || normalFolder(state.cwd, platform) !== normalFolder(cwd, platform)) return;
      try { await relayCommand(sock(conversation), { op: "close", cwd: state.cwd, launch: state.launch }); }
      catch (error) {
        if (!states().has(conversation)) return;
        if (error instanceof Error && error.message === 'unknown command "close"') throw new Error("This Grok session uses an older relay. Close the session in the Grok panel, then press Finish again.");
        throw error;
      }
      const deadline = Date.now() + timeoutMs;
      while (states().get(conversation)?.pid === state.pid) {
        if (Date.now() >= deadline) throw new Error("The Grok process still has this card open. Close its session in the Grok panel and retry Finish.");
        await sleep(100);
      }
    },
    async stop(conversation) { if (states().has(conversation)) await relayCommand(sock(conversation), { op: "cancel" }); },
  };
}
