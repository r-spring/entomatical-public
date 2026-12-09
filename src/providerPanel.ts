/**
 * Provider panels (F131): a Grok or Antigravity card's conversation runs in a VS Code extension's own panel, not in the card's terminal.
 *
 * Antigravity has an official extension (google.google-antigravity), so the board drives it. What follows was read from extension
 * 1.13.0 and run against it with agy 1.5.18 on Windows, 27 November 2026 (an isolated VS Code 1.148.0 with a scratch repository):
 *   - `antigravity.toggleChatFocus` shows the chat and returns once its view is ready (3 s the first time).
 *   - `antigravity.startNewConversation(<folder URI>)` opens a new conversation whose workspace is that folder: the agent answered
 *     with the worktree's path, and a file its shell command wrote landed in the worktree, not in the window's folder.
 *   - `antigravity.addContext(<text>)` puts text in the box and `antigravity.triggerSend` sends it.
 *   - `antigravity.openConversation(<id>)` shows a conversation again.
 *   - The extension's exports are `{ csrfToken, port }` of the `agy --hub` server it runs for the window. The extension itself posts
 *     JSON to http://127.0.0.1:<port>/exa.language_server_pb.LanguageServerService/<Method> with the header x-codeium-csrf-token
 *     (GetAuthStatus). GetAllCascadeTrajectories answers `{ trajectorySummaries: { <id>: { status, createdTime, lastUserInputTime,
 *     workspaces: [{ workspaceFolderAbsoluteUri }], trajectoryMetadata: { workspaceUris }, latestExecutorTerminationReason } } }` for the
 *     conversations that hub has loaded (one started there is listed at once; after a window reload it is not, until it is opened), with
 *     status CASCADE_RUN_STATUS_RUNNING during a turn and CASCADE_RUN_STATUS_IDLE after it. CancelCascadeInvocation `{ cascadeId }`
 *     ended a running turn (IDLE, EXECUTOR_TERMINATION_REASON_USER_CANCELED).
 *   - antigravityPanel below, compiled, was then run in that window: start returned the new conversation's id in 2.2 s, the turn's
 *     end read as not running, a follow-up was sent in 1.4 s, and stop left the turn cancelled.
 * None of this is a documented interface: every call is checked, and a changed answer reads as "unknown", never as "finished".
 * Evidence: docs/evidence/parity-win-2026-11-27/F131.md.
 *
 * Grok (29 November 2026: "Grok in the panel through a relay, with the prompt shown as a quoted line"; Linux and macOS): the
 * extension pawelhuryn.grok-vscode-phuryn ("AFK Pilot") runs the CLI its setting grok.cliPath names. What follows was read from its
 * 4.15.9 source and run against it with Grok CLI 1.0.92 in a throwaway proof on Linux, 29 November 2026:
 *   - It runs `<cli> --version`, and per panel session one `<cli> agent [--reasoning-effort e] stdio` in the window's folder, which it
 *     talks newline-delimited ACP JSON-RPC to: `initialize`, then `session/new {cwd, mcpServers}` (or `session/load`), then its own
 *     `_x.ai/...` requests. `grok.open` shows the view; `grok.newSession` starts a new session, and with it a new process.
 *   - The first time Grok Build is connected it starts one short-lived process in a `grok-cred-probe-…` folder as a credential probe.
 *   - A relay in the CLI's seat (wrapper/entomatical-grok.js) that rewrote that `session/new`'s cwd to the card's worktree, ran grok
 *     there, and after the session existed and the extension had been quiet for 2.5 s sent its own `session/prompt`: Grok worked in the
 *     worktree and its reply appeared live in the panel. The extension draws no bubble for a live `user_message_chunk`, so the relay
 *     shows the prompt as a quoted `agent_message_chunk` first.
 *   - On a fresh profile the view first shows "Connect an agent"; until Grok Build is picked there, `grok.newSession` starts nothing.
 * So grokPanel leaves the card's start in GROK_RELAY_DIR/pending.json for the process the panel starts next in this window's folder,
 * and reads the state file and socket the relay keeps for each session it carries. It replaced the clipboard hand-over the user rejected
 * the same day.
 */
import { ANTIGRAVITY_FAMILIES, antigravityChoices, antigravityOrchestratorVariants, antigravityTakesEffort, isAntigravityOrchestrator, normalizeAgyOrchestrator, type AgyOrchestratorConfig } from "./acp";
import { newestOf } from "./models";
import { alive as pidAlive, sleep as pause } from "./sessions";
import { createHash, randomUUID } from "crypto";
import * as fs from "fs";
import * as net from "net";
import * as os from "os";
import * as path from "path";

/** What an adapter needs from VS Code and the network; tests pass stand-ins. */
export interface PanelHost {
  /** Whether the extension is loaded in this window. */
  installed(id: string): boolean;
  /** Activates the extension and returns what it exports; undefined when it is not installed here. */
  activate(id: string): Promise<unknown>;
  /** Returns the extension's exports only if it is already active (never triggers activation); used by passive background polling. */
  exportsIfActive?(id: string): unknown;
  command(id: string, ...args: unknown[]): Promise<unknown>;
  /** The URI VS Code makes for a folder (vscode.Uri.file(...).toString()). */
  fileUri(file: string): string;
  /** The window's (first) folder, which the Grok extension starts its CLI in. */
  windowFolder?(): string | undefined;
  /** A JSON POST to the extension's own local server. */
  post(url: string, headers: Record<string, string>, body: string): Promise<{ status: number; text: string }>;
  /** Whether this window has an editor tab of that webview type open. Absent: the host cannot tell, and the chat stays where it is. */
  webviewTab?(viewType: string): boolean;
  /** Whether an editor tab of that webview type is the active tab of the active editor group. */
  webviewTabActive?(viewType: string): boolean;
  /** Closes every open editor tab of that webview type (used to recover a dead or sidebar-detached tab). */
  closeWebviewTab?(viewType: string): Promise<void>;
  /** Whether the board's own sidebar view is currently visible (used to detect Antigravity hijacking the sidebar). */
  boardSidebarVisible?(): boolean;
  /** Timeout for Antigravity UI commands before attempting recovery or failing; defaults to 10 s. */
  commandTimeoutMs?: number;
  sleep?(ms: number): Promise<void>;
  platform?: NodeJS.Platform;
}

/** One conversation as the extension reports it. */
export interface PanelConversation {
  running: boolean;
  /** Paused waiting for the user to answer a question or approve an action. */
  waiting?: boolean;
  /** The folders it works in, normalized (normalFolder). */
  folders: string[];
  projectId?: string;
  created?: number;
  lastInput?: number;
  /** Its last turn was cancelled, or ended with an error. */
  cancelled?: boolean;
  failed?: boolean;
}

export interface ProviderPanel {
  /** The extension's id, publisher.name. */
  readonly extension: string;
  /** How messages and the card name it: "the Antigravity panel", or the extension's own name. */
  readonly name: string;
  /** False: the board only opens the extension and hands the prompt over; it cannot type there, stop a turn or see one end. */
  readonly drives: boolean;
  /** Starts a new conversation for the card in `cwd` with `prompt`. Resolves to the conversation's id when the extension has one. */
  start(cwd: string, prompt: string, title: string, repo: string, model?: string, effort?: string, agyOrchestrator?: AgyOrchestratorConfig): Promise<string | undefined>;
  /** Shows the conversation, or the extension's view when there is none to name. `cwd`: the card's worktree, where the conversation runs. */
  open(conversation?: string, cwd?: string): Promise<void>;
  send?(conversation: string, text: string, cwd?: string, model?: string, effort?: string, agyOrchestrator?: AgyOrchestratorConfig): Promise<void>;
  stop?(conversation: string): Promise<void>;
  /** Release the process holding this card's worktree after Finish is confirmed. */
  close?(conversation: string, cwd: string, timeoutMs: number): Promise<void>;
  /** The conversations the extension can report on now, by id. One it does not list is unknown, not finished. */
  conversations?(): Promise<Map<string, PanelConversation>>;
  /** Auto-accept pending diffs in the provider panel (e.g. Antigravity acceptAllChanges). */
  acceptAll?(conversation?: string, opts?: { background?: boolean }): Promise<boolean>;
  /** Recovers an orphaned editor tab left open across a window reload or extension host restart once the provider's server is ready. */
  recoverStaleTab?(isDisposed?: () => boolean): Promise<boolean>;
}

/** What a card keeps about its panel conversation (Task.providerPanel). */
export interface PanelRecord { extension: string; name: string; conversation?: string; drives?: boolean }

export const ANTIGRAVITY_EXTENSION = "google.google-antigravity";
/** What the board calls that extension's panel (PanelRecord.name). */
export const ANTIGRAVITY_PANEL_NAME = "the Antigravity panel";
/** The webview type of the editor tab the Antigravity extension moves its chat into (read from 1.13.0). */
export const ANTIGRAVITY_TAB = "jetski-web.editor";
/** The Grok extension's id in lower case (its manifest says PawelHuryn.grok-vscode-phuryn). */
export const GROK_EXTENSION = "pawelhuryn.grok-vscode-phuryn";
/** Where installed windows place the Grok relay; grok.cliPath names this path while the relay is on. */
export const GROK_RELAY = path.join(os.homedir(), ".entomatical", "entomatical-grok");
/** The real grok the relay starts: this file's first line (and `mem=<size>` on the second). */
export const GROK_INNER = path.join(os.homedir(), ".entomatical", "grok-inner");
/** The relay's pending start, and each carried session's <id>.json and <id>.sock. */
export const GROK_RELAY_DIR = path.join(os.homedir(), ".entomatical", "grok-relay");
const HUB_SERVICE = "exa.language_server_pb.LanguageServerService";

/** A folder URI or path in one form, so the extension's two spellings (file:///c:/… and file:///c%3A/…) and a path compare equal. */
export function normalFolder(folder: string, platform: NodeJS.Platform = process.platform): string {
  let s = folder.trim();
  if (/^file:\/\//i.test(s)) {
    let rest = s.replace(/^file:\/\//i, "");
    try { rest = decodeURIComponent(rest); } catch { /* keep raw */ }
    if (/^localhost\//i.test(rest)) rest = rest.slice("localhost".length);
    else if (rest && !rest.startsWith("/")) rest = `//${rest}`;
    s = rest;
  }
  s = s.replace(/\\/g, "/").replace(/^\/([A-Za-z]:)/, "$1").replace(/\/+$/, "");
  return platform === "win32" ? s.toLowerCase() : s;
}

type AgyRawSummary = {
  status?: unknown; killed?: unknown; notFullyIdle?: unknown; hasActiveChildren?: unknown; hasRunningSubagents?: unknown; backgroundTaskCount?: unknown;
  waitingSteps?: unknown;
  createdTime?: unknown; lastUserInputTime?: unknown; latestExecutorTerminationReason?: unknown;
  workspaces?: unknown;
  trajectoryMetadata?: { workspaceUris?: unknown; projectId?: string; parentConversationId?: unknown; rootConversationId?: unknown };
};

/** Whether an Antigravity trajectory summary has at least one step paused waiting for user input or approval. */
const agySummaryWaiting = (s: AgyRawSummary): boolean =>
  s.killed !== true && Array.isArray(s.waitingSteps) && s.waitingSteps.length > 0;

/** Whether an Antigravity trajectory summary itself reports active work (own turn, subagents, swarm children, or background tasks). */
const agySummaryRunning = (s: AgyRawSummary): boolean =>
  s.killed !== true && (
    s.status !== "CASCADE_RUN_STATUS_IDLE"
    || s.notFullyIdle === true
    || s.hasActiveChildren === true
    || s.hasRunningSubagents === true
    || (typeof s.backgroundTaskCount === "number" && s.backgroundTaskCount > 0)
    || agySummaryWaiting(s)
  );

/** GetAllCascadeTrajectories' answer as conversations. Anything not plainly idle, or with a running descendant (subagent/swarm), counts as running. */
export function antigravityConversations(answer: unknown, platform: NodeJS.Platform = process.platform): Map<string, PanelConversation> {
  const out = new Map<string, PanelConversation>();
  const all = (answer as { trajectorySummaries?: unknown })?.trajectorySummaries;
  if (!all || typeof all !== "object") return out;
  const time = (v: unknown) => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : undefined; };
  const parents = new Map<string, string>(), roots = new Map<string, string>();
  const activeChildren: string[] = [];
  const waitingChildren: string[] = [];
  for (const [id, raw] of Object.entries(all as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object") continue;
    const s = raw as AgyRawSummary;
    const listed = [...(Array.isArray(s.workspaces) ? s.workspaces.map((w) => (w as { workspaceFolderAbsoluteUri?: unknown })?.workspaceFolderAbsoluteUri) : []),
      ...(Array.isArray(s.trajectoryMetadata?.workspaceUris) ? s.trajectoryMetadata.workspaceUris : [])];
    const reason = typeof s.latestExecutorTerminationReason === "string" ? s.latestExecutorTerminationReason : "";
    const waiting = agySummaryWaiting(s);
    const running = agySummaryRunning(s);
    const parent = typeof s.trajectoryMetadata?.parentConversationId === "string" && s.trajectoryMetadata.parentConversationId && s.trajectoryMetadata.parentConversationId !== id
      ? s.trajectoryMetadata.parentConversationId : undefined;
    const root = typeof s.trajectoryMetadata?.rootConversationId === "string" && s.trajectoryMetadata.rootConversationId && s.trajectoryMetadata.rootConversationId !== id
      ? s.trajectoryMetadata.rootConversationId : undefined;
    if (parent) parents.set(id, parent);
    if (root) roots.set(id, root);
    if (running && (parent || root)) activeChildren.push(id);
    if (waiting && (parent || root)) waitingChildren.push(id);
    out.set(id, { running, ...(waiting ? { waiting: true } : {}),
      folders: [...new Set(listed.filter((u): u is string => typeof u === "string" && !!u).map((u) => normalFolder(u, platform)))],
      projectId: s.trajectoryMetadata?.projectId, created: time(s.createdTime), lastInput: time(s.lastUserInputTime),
      cancelled: reason.endsWith("_USER_CANCELED") || undefined, failed: reason.endsWith("_ERROR") || undefined });
  }
  for (const childId of activeChildren) {
    const root = roots.get(childId);
    if (root) { const entry = out.get(root); if (entry) entry.running = true; }
    const seen = new Set<string>([childId]);
    for (let cur = parents.get(childId); cur && !seen.has(cur); cur = parents.get(cur)) {
      seen.add(cur);
      const entry = out.get(cur);
      if (entry) entry.running = true;
    }
  }
  for (const childId of waitingChildren) {
    const root = roots.get(childId);
    if (root) { const entry = out.get(root); if (entry) { entry.waiting = true; entry.running = true; } }
    const seen = new Set<string>([childId]);
    for (let cur = parents.get(childId); cur && !seen.has(cur); cur = parents.get(cur)) {
      seen.add(cur);
      const entry = out.get(cur);
      if (entry) { entry.waiting = true; entry.running = true; }
    }
  }
  return out;
}

/** The Antigravity extension's panel, driven through its commands and its window's local server. */
export function antigravityPanel(host: PanelHost): ProviderPanel {
  const sleep = host.sleep ?? pause, platform = host.platform ?? process.platform;
  const named = (a: { port?: unknown; csrfToken?: unknown } | undefined): a is { port: number; csrfToken: string } => !!a && typeof a.port === "number" && !!a.port && typeof a.csrfToken === "string";
  /** patient: a start waits up to 10 s for the server of a window that has just opened; passive: background polling does not force activation. */
  const hub = async (method: string, body: object, patient = false, passive = false): Promise<unknown> => {
    const readApi = () => (passive && host.exportsIfActive ? Promise.resolve(host.exportsIfActive(ANTIGRAVITY_EXTENSION)) : host.activate(ANTIGRAVITY_EXTENSION)) as Promise<{ port?: unknown; csrfToken?: unknown } | undefined>;
    let api = await readApi();
    for (let i = 0; patient && !named(api) && i < 20; i++) { await sleep(500); api = await readApi(); }
    if (!named(api))
      throw new Error("The Antigravity extension named no local server to ask (it may still be starting).");
    let target: { port: number; csrfToken: string } = api;
    const transient = (e: unknown) => {
      const msg = e instanceof Error ? e.message : String(e);
      const code = (e as { code?: unknown } | undefined)?.code;
      const status = (e as { status?: unknown } | undefined)?.status;
      return code === "ECONNREFUSED" || code === "ECONNRESET" || /did not answer/i.test(msg) || (typeof status === "number" && status >= 502 && status <= 504);
    };
    const maxAttempts = patient ? 3 : 2;
    let r: { status: number; text: string } | undefined;
    for (let attempt = 1; ; attempt++) {
      try {
        r = await host.post(`http://127.0.0.1:${target.port}/${HUB_SERVICE}/${method}`,
          { "Content-Type": "application/json", "Connect-Protocol-Version": "1", "x-codeium-csrf-token": target.csrfToken }, JSON.stringify(body));
        if (r.status === 200 || attempt >= (patient ? maxAttempts : 1) || r.status < 502 || r.status > 504) break;
      } catch (e) {
        const isRefused = (e as { code?: unknown } | undefined)?.code === "ECONNREFUSED";
        if (attempt >= maxAttempts || (!isRefused && (!patient || !transient(e)))) throw e;
      }
      await sleep(500 * attempt);
      const nextApi = await readApi();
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
    // A server that has just started answers with no models until it has read the sign-in (seen 5 December 2026: none at once,
    // twenty 1 s later). An empty list is "not yet", so it is asked again for 10 s before a model is called not offered.
    for (let i = 0; !clientModelConfigs.length && i < 20; i++) { await sleep(500); ({ clientModelConfigs = [] } = await hub("GetCascadeModelConfigData", {}) as Configs); }
    return clientModelConfigs;
  };
  const resolveFromConfigs = (clientModelConfigs: ModelConfig[], model: string, effort?: string): string => {
    const ids = clientModelConfigs.map(c => c.modelId).filter(Boolean);
    // Older cards store a family and a separate effort; current cards store a base id + effort or an exact picker ID.
    let id = model;
    const stripEffort = (s: string) => s.replace(/-(low|medium|high|xhigh|max)$/, "");
    const hasEffortSuffix = (s: string) => /-(low|medium|high|xhigh|max)$/.test(s);
    const pickVariant = (base: string) => {
      const want = effort ? `${base}-${effort}` : `${base}-high`;
      return ids.includes(want) ? want : effort ? want : ids.find(c => stripEffort(c) === base) ?? want;
    };
    if (ANTIGRAVITY_FAMILIES.includes(model)) {
      const newest = newestOf("antigravity", model, ids);
      if (newest) id = pickVariant(stripEffort(newest));
    } else if (effort && !hasEffortSuffix(model) && ids.includes(`${model}-${effort}`)) {
      id = `${model}-${effort}`;
    } else if (effort && ids.includes(model) && !hasEffortSuffix(model)) {
      throw new Error(`The Antigravity panel does not offer ${model} at ${effort} effort.`);
    } else if (!ids.includes(model) && (effort || antigravityTakesEffort(model) || ids.some(c => stripEffort(c) === model))) {
      id = pickVariant(model);
    }
    const selected = clientModelConfigs.find(c => c.modelId === id)?.modelOrAlias?.model;
    if (!selected) throw new Error(`The Antigravity panel does not offer ${model}${effort ? ` at ${effort} effort` : ""}.`);
    return selected;
  };
  const panelSelection = async (model: string, effort?: string, agyOrchestrator?: AgyOrchestratorConfig): Promise<{ requestedModel: string; planModel: string; executionModel?: string }> => {
    const variants = isAntigravityOrchestrator(model) ? antigravityOrchestratorVariants(model, agyOrchestrator, true) : undefined;
    const configs = await readModelConfigs();
    if (!variants) {
      const m = resolveFromConfigs(configs, model, effort);
      return { requestedModel: m, planModel: m };
    }
    const planModel = variants.plannerId ? resolveFromConfigs(configs, variants.plannerId) : resolveFromConfigs(configs, model);
    const executionModel = variants.executorId ? resolveFromConfigs(configs, variants.executorId) : undefined;
    const requestedModel = configs.some(c => c.modelId === model && c.modelOrAlias?.model) ? resolveFromConfigs(configs, model) : planModel;
    return { requestedModel, planModel, executionModel };
  };
  // Match by repository URI. Different checkouts can have the same project name.
  const projectFor = async (repo: string) => {
    type Project = { id: string; archived?: boolean; isWorkspaceOnly?: boolean;
      projectResources?: { resources?: { folderUri?: string; gitFolder?: { folderUri?: string } }[] } };
    const uri = host.fileUri(repo), folder = normalFolder(uri, platform);
    const find = async (): Promise<string | undefined> => {
      const { projectIds } = await hub("ListProjects", {}, true) as { projectIds?: string[] };
      if (!projectIds?.length) return undefined;
      const { projects, failedIds } = await hub("ReadProjects", { ids: projectIds }) as { projects?: Project[]; failedIds?: string[] };
      if (!projects || failedIds?.length) throw new Error("Antigravity could not read its projects.");
      const matches = projects.filter(p => !p.archived && p.projectResources?.resources?.some(r =>
        normalFolder(r.folderUri ?? r.gitFolder?.folderUri ?? "", platform) === folder));
      const explicitProjects = matches.filter(p => !p.isWorkspaceOnly);
      const candidates = explicitProjects.length ? explicitProjects : matches;
      if (candidates.length > 1) throw new Error(`Several Antigravity projects include ${repo}. The board cannot choose between them.`);
      return candidates[0]?.id;
    };
    const found = await find();
    if (found) return found;
    const create = async (name: string) => {
      const id = randomUUID();
      await hub("CreateProject", { project: { id, name, isWorkspaceOnly: true, projectResources: { resources: [{ folderUri: uri }] } } });
      return id;
    };
    const base = (platform === "win32" ? path.win32 : path.posix).basename(repo);
    try { return await create(base); } catch (e) {
      // F131 (4 December 2026): the server answers 409 when a project of that name exists, as one from another repository whose
      // folder has the same name. Take this folder's own project if one appeared meanwhile; otherwise a name unique to the path.
      if ((e as { status?: number }).status !== 409) throw e;
      const again = await find();
      if (again) return again;
      return create(`${base} ${createHash("sha256").update(folder).digest("hex").slice(0, 8)}`);
    }
  };
  /** Sends what is in the box, and again while `sent` does not see it: triggerSend right after addContext can find the box still empty. */
  const sendBox = async (sent: (all: Map<string, PanelConversation>) => boolean): Promise<boolean> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      await host.command("antigravity.triggerSend");
      for (let i = 0; i < 12; i++) {
        await sleep(250);
        try { if (sent(await conversations())) return true; } catch { /* the next poll asks again */ }
      }
    }
    return false;
  };
  const commandTimeoutMs = host.commandTimeoutMs ?? 10_000;
  let tabMove: Promise<boolean> | undefined;
  let openSeq = 0;
  let lastInteractiveConversation: string | undefined;
  let lastInteractiveAt = 0;
  const runCommand = async (id: string, args: unknown[], timeoutMs: number, label: string): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        host.command(id, ...args),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${label} did not respond in ${Math.round(timeoutMs / 1000)} s.`)), timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
  /**
   * The chat in an editor tab, as Claude's and Codex's conversations are, in every window (29 November 2026). The extension
   * has one chat per window and its own command to move it between the side bar and a tab; the command is not in its manifest (read
   * from 1.13.0 and 1.14.0) and moves it back when the tab is open, so concurrent callers share one move and it runs only while there
   * is no tab. Returns true when a fresh editor tab was created. A build without the command keeps the side bar.
   */
  const tab = async (): Promise<boolean> => {
    if (!host.webviewTab || host.webviewTab(ANTIGRAVITY_TAB)) return false;
    if (tabMove) return tabMove;
    const run = (async () => {
      try {
        await host.activate(ANTIGRAVITY_EXTENSION); // its commands exist only once it is active
        if (host.webviewTab!(ANTIGRAVITY_TAB)) return false; // appeared while activating
        await runCommand("antigravity.moveBetweenEditorAndSidebar", [], commandTimeoutMs, "Moving the Antigravity panel to an editor tab");
        for (let i = 0; !host.webviewTab!(ANTIGRAVITY_TAB) && i < 10; i++) await sleep(50);
        return host.webviewTab!(ANTIGRAVITY_TAB);
      } catch {
        return false; // no such command, or move failed: the side bar view, as before
      }
    })();
    tabMove = run;
    try { return await run; } finally { if (tabMove === run) tabMove = undefined; }
  };
  const waitTabActive = async (): Promise<boolean> => {
    if (!host.webviewTabActive) return true;
    for (let i = 0; i < 6; i++) {
      if (host.webviewTabActive(ANTIGRAVITY_TAB)) return true;
      await sleep(50);
    }
    return host.webviewTabActive(ANTIGRAVITY_TAB);
  };
  const recreateTab = async (): Promise<boolean> => {
    if (!host.closeWebviewTab || !host.webviewTab) return false;
    await host.closeWebviewTab(ANTIGRAVITY_TAB);
    // Let Antigravity's editorPanel.onDidDispose reset its isSidebarVisible flag before toggling back to an editor tab.
    for (let i = 0; host.webviewTab(ANTIGRAVITY_TAB) && i < 10; i++) await sleep(50);
    await sleep(100);
    return tab();
  };
  /**
   * Brings the Antigravity editor tab forward and opens `conversation` (or focuses the chat when omitted). Recovers once from a
   * wedged or sidebar-hijacked editor tab by closing and recreating it, re-asserts `openConversation` on a freshly created tab whose
   * startup route can otherwise overwrite the target, and (on interactive Focus) calls `toggleChatFocus("focus")` afterwards because
   * Antigravity's own `openConversation` focuses the input before navigating.
   */
  const openInPanel = async (conversation?: string, { focusAfter = false, supersede = false } = {}): Promise<void> => {
    const seq = ++openSeq;
    const stale = () => supersede && seq !== openSeq;
    await host.activate(ANTIGRAVITY_EXTENSION);
    if (stale()) return;
    let freshTab = await tab();
    if (stale()) return;

    const invoke = (timeoutMs: number) => conversation
      ? runCommand("antigravity.openConversation", [conversation], timeoutMs, "The Antigravity panel")
      : runCommand("antigravity.toggleChatFocus", ["focus"], timeoutMs, "The Antigravity panel");

    const hadTab = !!host.webviewTab?.(ANTIGRAVITY_TAB);
    const wasSidebar = host.boardSidebarVisible?.() === true;
    let recovered = false;

    try {
      await invoke(freshTab ? commandTimeoutMs * 2 : commandTimeoutMs);
    } catch (err) {
      if (stale()) return;
      if (!hadTab || !host.closeWebviewTab) throw err;
      freshTab = await recreateTab();
      recovered = true;
      if (stale()) return;
      await invoke(freshTab ? commandTimeoutMs * 2 : commandTimeoutMs);
    }
    if (stale()) return;

    // A zombie editor tab (left open after Antigravity's sidebar view took over as the main instance) stays inactive or causes
    // Antigravity to hijack the board's sidebar instead of revealing the editor tab. Close and recreate it once.
    if (!recovered && hadTab && host.closeWebviewTab) {
      const tabActive = await waitTabActive();
      const stoleSidebar = wasSidebar && host.boardSidebarVisible?.() === false;
      if (stale()) return;
      if (!tabActive || stoleSidebar) {
        freshTab = await recreateTab();
        if (stale()) return;
        await invoke(freshTab ? commandTimeoutMs * 2 : commandTimeoutMs);
        if (stale()) return;
      }
    }

    if (conversation && freshTab) {
      await sleep(250);
      if (stale()) return;
      await invoke(commandTimeoutMs);
      if (stale()) return;
    }

    if (conversation && focusAfter) {
      lastInteractiveConversation = conversation;
      lastInteractiveAt = Date.now();
      await runCommand("antigravity.toggleChatFocus", ["focus"], commandTimeoutMs, "The Antigravity panel").catch(() => undefined);
    }
  };
  const sendDirect = async (conversation: string, text: string, planModel: string, executionModel?: string) => {
    await openInPanel(conversation);
    await hub("SendUserCascadeMessage", { cascadeId: conversation, items: [{ text }],
      cascadeConfig: { plannerConfig: { planModel, ...(executionModel ? { planExecuteConfig: { executionModel } } : {}) } } });
  };
  const send = async (conversation: string, text: string, _cwd?: string, model?: string, effort?: string, agyOrchestrator?: AgyOrchestratorConfig) => {
    const hasOrch = !!model && isAntigravityOrchestrator(model) && !!normalizeAgyOrchestrator(agyOrchestrator);
    if (platform === "linux" || hasOrch) {
      const sel = await panelSelection(model || antigravityChoices()[0][0], effort, agyOrchestrator);
      return sendDirect(conversation, text, sel.planModel, sel.executionModel);
    }
    await openInPanel(conversation); // loads it too: a reloaded window's server has not read it yet
    await sleep(500);
    const was = (await conversations()).get(conversation)?.lastInput ?? 0;
    await host.command("antigravity.addContext", text);
    await sleep(500);
    // Sent: its turn runs. The summary's last input time moves only later (seen 27 November 2026: unchanged for 9 s after a follow-up
    // that was sent at once), so it is the second sign, not the first. A follow-up to a turn still running is queued by the panel.
    if (!(await sendBox((all) => { const c = all.get(conversation); return !!c && (c.running || (c.lastInput ?? 0) > was); })))
      throw new Error("The message is in the Antigravity panel's box, but the panel did not send it. Press Enter there.");
  };
  return {
    extension: ANTIGRAVITY_EXTENSION, name: ANTIGRAVITY_PANEL_NAME, drives: true, conversations: () => conversations(true),
    async recoverStaleTab(isDisposed = () => false) {
      if (openSeq !== 0 || isDisposed() || !host.installed(ANTIGRAVITY_EXTENSION) || !host.webviewTab?.(ANTIGRAVITY_TAB) || !host.closeWebviewTab) return false;
      const readApi = () => (host.exportsIfActive ? Promise.resolve(host.exportsIfActive(ANTIGRAVITY_EXTENSION)) : host.activate(ANTIGRAVITY_EXTENSION)) as Promise<{ port?: unknown; csrfToken?: unknown } | undefined>;
      let api = await readApi();
      for (let i = 0; !named(api) && i < 60; i++) {
        await sleep(500);
        if (openSeq !== 0 || isDisposed() || !host.webviewTab(ANTIGRAVITY_TAB)) return false;
        api = await readApi();
      }
      if (!named(api) || openSeq !== 0 || isDisposed() || !host.webviewTab(ANTIGRAVITY_TAB)) return false;
      try { return await recreateTab(); } catch { return false; }
    },
    async start(cwd, prompt, _title, repo, model, effort, agyOrchestrator) {
      // Older cards can lack a saved model. On Linux the hub requires one, so use the board menu's default.
      const pick = model || (platform === "linux" ? antigravityChoices()[0][0] : undefined);
      const selection = pick ? await panelSelection(pick, effort, agyOrchestrator) : undefined;
      const projectId = await projectFor(repo), uri = host.fileUri(cwd);
      // The panel's startNewConversation command accepts only one folder and makes that folder its project.
      const { cascadeId } = await hub("StartCascade", { source: "CORTEX_TRAJECTORY_SOURCE_VSCODE",
        ...(selection ? { requestedModel: selection.requestedModel } : {}), projectEnvConfig: { projectId }, workspaceUris: [uri], overrideWorkspaceUris: [uri] }) as { cascadeId?: string };
      if (!cascadeId) throw new Error("Antigravity did not return a conversation ID.");
      const conversation = (await conversations()).get(cascadeId);
      if (!conversation || conversation.projectId !== projectId || !conversation.folders.includes(normalFolder(uri, platform)))
        throw new Error("Antigravity did not open the conversation in the selected project and task worktree.");
      if (selection?.executionModel) {
        await hub("UpdateConversationAnnotations", { cascadeId, annotations: { planExecute: true }, mergeAnnotations: true }).catch(() => undefined);
      }
      if (selection) await sendDirect(cascadeId, prompt, selection.planModel, selection.executionModel);
      else await send(cascadeId, prompt);
      return cascadeId;
    },
    async open(conversation) {
      await openInPanel(conversation, { focusAfter: true, supersede: true });
    },
    send,
    async stop(conversation) {
      // Cancel any running child/swarm trajectories of this conversation as well, so Stop ends the whole swarm.
      try {
        const answer = await hub("GetAllCascadeTrajectories", {}) as { trajectorySummaries?: Record<string, AgyRawSummary> };
        const summaries = answer?.trajectorySummaries;
        if (summaries && typeof summaries === "object") {
          const parents = new Map<string, string>();
          for (const [id, s] of Object.entries(summaries)) {
            const p = s?.trajectoryMetadata?.parentConversationId;
            if (typeof p === "string" && p && p !== id) parents.set(id, p);
          }
          const isDescendant = (id: string, root: unknown): boolean => {
            if (root === conversation) return true;
            const seen = new Set<string>([id]);
            for (let cur = parents.get(id); cur && !seen.has(cur); cur = parents.get(cur)) {
              if (cur === conversation) return true;
              seen.add(cur);
            }
            return false;
          };
          for (const [id, s] of Object.entries(summaries)) {
            if (id === conversation || !s || !agySummaryRunning(s)) continue;
            if (isDescendant(id, s.trajectoryMetadata?.rootConversationId)) {
              await hub("CancelCascadeInvocation", { cascadeId: id }).catch(() => undefined);
            }
          }
        }
      } catch { /* best effort; still cancel the main conversation below */ }
      await hub("CancelCascadeInvocation", { cascadeId: conversation });
    },
    async acceptAll(conversation?: string, opts?: { background?: boolean }): Promise<boolean> {
      if (!host.installed(ANTIGRAVITY_EXTENSION)) return false;
      if (
        opts?.background &&
        conversation &&
        lastInteractiveConversation &&
        lastInteractiveConversation !== conversation &&
        Date.now() - lastInteractiveAt < 15_000 &&
        host.webviewTabActive?.(ANTIGRAVITY_TAB)
      ) {
        return false;
      }
      await host.activate(ANTIGRAVITY_EXTENSION);
      if (conversation) {
        await openInPanel(conversation, { focusAfter: false, supersede: true }).catch(() => undefined);
        await sleep(250);
      }
      try {
        await runCommand("antigravity.acceptAllChanges", [], commandTimeoutMs, "Accepting Antigravity changes");
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** One line to a carried session's socket and the relay's one-line answer. */
function relayCommand(sock: string, command: object): Promise<void> {
  return new Promise((resolve, reject) => {
    const c = net.connect(sock);
    let buf = "", done = false;
    const end = (e?: Error) => { if (done) return; done = true; c.destroy(); if (e) reject(e); else resolve(); };
    c.setEncoding("utf8");
    c.setTimeout(5000, () => end(new Error("The Grok relay did not answer in 5 s.")));
    c.on("connect", () => c.write(JSON.stringify(command) + "\n"));
    c.on("data", (d: string) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i < 0) return;
      let a: { ok?: unknown; error?: unknown };
      try { a = JSON.parse(buf.slice(0, i)); } catch { return end(new Error("The Grok relay answered with text that is not JSON.")); }
      end(a?.ok === true ? undefined : new Error(typeof a?.error === "string" ? a.error : "The Grok relay refused the command."));
    });
    c.on("error", (e: NodeJS.ErrnoException) => end(e.code === "ENOENT" || e.code === "ECONNREFUSED"
      ? new Error("This Grok session is not open in this window; open it in the Grok panel first.") : e));
    c.on("close", () => end(new Error("The Grok relay closed the connection without an answer.")));
  });
}

/** One carried session's state file, as the Grok relay writes it (wrapper/entomatical-grok.js). */
export type GrokRelayState = { pid?: unknown; cwd?: unknown; running?: unknown; waiting?: unknown; cancelled?: unknown; failed?: unknown; launch?: unknown; updated?: unknown };
const alive = (pid: unknown) => typeof pid === "number" && pidAlive(pid);
const RELAY_STATE_CACHE_LIMIT = 256;
const DEAD_STATE_GRACE_MS = 5_000;
const relayStateCache = new Map<string, { stamp: string; state?: GrokRelayState }>();
const launchQueues = new Map<string, Promise<void>>();

function relayStateLive(pid: unknown, state: GrokRelayState, fileMtimeMs: number, id: string, nameSet: Set<string>, now: number, procStartCache: Map<number, number>): boolean {
  if (!alive(pid)) return false;
  if (process.platform === "linux" && typeof pid === "number") {
    // Detect PID reuse: a process that started well after the state file was written cannot be the relay that wrote it.
    let ctimeMs = procStartCache.get(pid);
    if (ctimeMs === undefined) {
      try {
        ctimeMs = fs.statSync(`/proc/${pid}`).ctimeMs;
        if (procStartCache.size >= RELAY_STATE_CACHE_LIMIT) procStartCache.clear();
        procStartCache.set(pid, ctimeMs);
      } catch { /* unreadable proc entry; fall through */ }
    }
    if (ctimeMs !== undefined && ctimeMs > fileMtimeMs + 2_000) return false;
  }
  // A real relay writes `updated` and listens on `<id>.sock` immediately in carry(); missing socket past grace means the relay is gone.
  if (typeof state.updated === "string" && now - fileMtimeMs > DEAD_STATE_GRACE_MS && !nameSet.has(`${id}.sock`)) return false;
  return true;
}

/** Every carried session's state file whose relay is alive, by session id. A missing folder: no relay has carried a session yet. */
export function grokRelayStates(dir = GROK_RELAY_DIR): Map<string, GrokRelayState> {
  const out = new Map<string, GrokRelayState>();
  let names: string[];
  try { names = fs.readdirSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return out; throw e; }
  if (!names.length) {
    if (relayStateCache.size) {
      for (const key of [...relayStateCache.keys()]) {
        if (path.dirname(key) === dir) relayStateCache.delete(key);
      }
    }
    return out;
  }
  let candidates: string[] | undefined;
  for (const name of names) {
    if (!name.endsWith(".json") || name === "pending.json" || name.startsWith("taken-") || name.startsWith("failed-")) continue;
    (candidates ??= []).push(name);
  }
  if (!candidates) {
    if (relayStateCache.size) {
      for (const key of [...relayStateCache.keys()]) {
        if (path.dirname(key) === dir) relayStateCache.delete(key);
      }
    }
    return out;
  }
  const nameSet = new Set(names);
  const now = Date.now();
  const procStartCache = new Map<number, number>();
  if (relayStateCache.size) {
    for (const key of [...relayStateCache.keys()]) {
      if (path.dirname(key) === dir && !nameSet.has(path.basename(key))) relayStateCache.delete(key);
    }
  }
  for (const name of candidates) {
    const file = path.join(dir, name);
    let st: fs.Stats;
    try { st = fs.statSync(file); } catch { relayStateCache.delete(file); continue; }
    const stamp = `${st.ino}:${st.mtimeMs}:${st.size}`;
    let cached = relayStateCache.get(file);
    if (cached && cached.stamp === stamp) {
      relayStateCache.delete(file);
      relayStateCache.set(file, cached);
    } else {
      let s: GrokRelayState | undefined;
      try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
        if (parsed && typeof parsed === "object") s = parsed as GrokRelayState;
      } catch { /* gone, or mid-rename */ }
      if (!s) {
        relayStateCache.delete(file);
        continue;
      }
      cached = { stamp, state: s };
      if (relayStateCache.has(file)) relayStateCache.delete(file);
      relayStateCache.set(file, cached);
      while (relayStateCache.size > RELAY_STATE_CACHE_LIMIT) relayStateCache.delete(relayStateCache.keys().next().value!);
    }
    const s = cached.state;
    const id = name.slice(0, -5);
    if (!s) continue;
    if (relayStateLive(s.pid, s, st.mtimeMs, id, nameSet, now, procStartCache)) {
      out.set(id, s);
    } else if (now - st.mtimeMs > DEAD_STATE_GRACE_MS) {
      try { fs.rmSync(file, { force: true }); } catch { /* best effort */ }
      if (!alive(s.pid) && nameSet.has(`${id}.sock`)) {
        try { fs.rmSync(path.join(dir, `${id}.sock`), { force: true }); } catch { /* best effort */ }
      }
      relayStateCache.delete(file);
    }
  }
  return out;
}

/** The Grok extension's panel, driven through the Grok relay (wrapper/entomatical-grok.js; see the file comment). */
export function grokPanel(host: PanelHost, extension = GROK_EXTENSION, dir = GROK_RELAY_DIR): ProviderPanel {
  const sleep = host.sleep ?? pause, platform = host.platform ?? process.platform;
  const states = () => grokRelayStates(dir);
  const conversations = async () => {
    const out = new Map<string, PanelConversation>();
    for (const [id, s] of states()) out.set(id, { running: s.running === true, ...(s.waiting === true ? { waiting: true } : {}),
      folders: typeof s.cwd === "string" ? [normalFolder(s.cwd, platform)] : [],
      cancelled: s.cancelled === true || undefined, failed: s.failed === true || undefined });
    return out;
  };
  const sock = (conversation: string) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(conversation)) throw new Error("This Grok session is not open in this window; open it in the Grok panel first.");
    return path.join(dir, `${conversation}.sock`);
  };
  /**
   * Leaves a start in pending.json for the process the panel starts next in this window's folder (a prompt for a new session, or
   * `resume` to load a card's conversation), runs grok.newSession, and resolves to the session whose state names this start.
   */
  const launch = async (fields: { cwd: string; prompt?: string; resume?: string }, again: string): Promise<string> => {
    const queueKey = path.resolve(dir);
    const prev = launchQueues.get(queueKey) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const tail = prev.then(() => gate);
    launchQueues.set(queueKey, tail);
    await prev;
    try {
      const from = host.windowFolder?.();
      if (!from) throw new Error("The Grok panel starts its sessions in this window's folder, and this window has none open.");
      await host.activate(extension);
      await host.command("grok.open");
      const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`, pending = path.join(dir, "pending.json");
      const failed = path.join(dir, `failed-${id}.json`);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${pending}.${process.pid}.${id}.tmp`;
      try {
        fs.writeFileSync(tmp, JSON.stringify({ from, ...fields, id }), { mode: 0o600 });
        for (let attempt = 1; ; attempt++) {
          try {
            fs.renameSync(tmp, pending);
            break;
          } catch (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (attempt >= 4 || (code !== "EPERM" && code !== "EBUSY")) throw err;
            await sleep(50 * attempt);
          }
        }
      } catch (err) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* preserve original error */ }
        throw err;
      }
      // Only our own start: a relay may have taken it, and another start may have replaced it.
      const unclaim = () => { try { if (JSON.parse(fs.readFileSync(pending, "utf8")).id === id) fs.rmSync(pending); } catch { /* taken, or gone */ } };
      try {
        await host.command("grok.newSession");
        for (let i = 0; i < 120; i++) { // 30 s
          for (const [conversation, s] of states()) if (s.launch === id) return conversation;
          let why: unknown;
          try { why = JSON.parse(fs.readFileSync(failed, "utf8"))?.error; } catch { why = undefined; }
          if (why !== undefined) {
            fs.rmSync(failed, { force: true });
            const message = (why as { message?: unknown })?.message;
            throw new Error(`Grok could not load this card's conversation${typeof message === "string" && message ? ` (${message})` : ""}.`);
          }
          await sleep(250);
        }
      } catch (e) { unclaim(); throw e; }
      unclaim();
      throw new Error(`The Grok panel started no session for this card in 30 s. Open the Grok panel and connect Grok Build once (its first-run screen), then ${again}.`);
    } finally {
      release();
      if (launchQueues.get(queueKey) === tail) launchQueues.delete(queueKey);
    }
  };
  /** A card's conversation that no live relay carries (the window was reloaded) is loaded into a new panel session first. */
  const ensureOpen = async (conversation: string, cwd: string) => {
    if (!states().has(conversation)) await launch({ cwd, resume: conversation }, "try again");
  };
  return {
    extension, name: "the Grok panel", drives: true, conversations,
    async start(cwd, prompt) { return launch({ cwd, prompt }, "press Start again"); },
    async open(conversation, cwd) {
      if (conversation && cwd) await ensureOpen(conversation, cwd);
      await host.command("grok.open");
    },
    async send(conversation, text, cwd) {
      if (cwd) await ensureOpen(conversation, cwd);
      await relayCommand(sock(conversation), { op: "prompt", text });
    },
    async close(conversation, cwd, timeoutMs) {
      const state = states().get(conversation);
      if (!state || typeof state.cwd !== "string" || normalFolder(state.cwd, platform) !== normalFolder(cwd, platform)) return;
      try {
        await relayCommand(sock(conversation), { op: "close", cwd: state.cwd, launch: state.launch });
      } catch (error) {
        if (!states().has(conversation)) return; // the panel closed it during Finish
        if (error instanceof Error && error.message === 'unknown command "close"')
          throw new Error("This Grok session uses an older relay. Close the session in the Grok panel, then press Finish again.");
        throw error;
      }
      const deadline = Date.now() + timeoutMs;
      while (states().get(conversation)?.pid === state.pid) {
        if (Date.now() >= deadline) throw new Error("The Grok process still has this card open. Close its session in the Grok panel and retry Finish.");
        await sleep(100);
      }
    },
    // A conversation no relay carries has no turn to stop (Stop and Finish then read it as not running).
    async stop(conversation) { if (states().has(conversation)) await relayCommand(sock(conversation), { op: "cancel" }); },
  };
}
