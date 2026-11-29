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
 * Grok has no official extension, so nothing is assumed about one (27 November 2026): the setting entomatical.grokExtension
 * names an extension's folder, and manifestPanel uses only what that extension's package.json declares. The board opens its view,
 * runs its "new session" command when it declares one, and hands the prompt over on the clipboard. It cannot type there or see a turn end.
 */
import * as fs from "fs";
import * as path from "path";

/** What an adapter needs from VS Code and the network; tests pass stand-ins. */
export interface PanelHost {
  /** Whether the extension is loaded in this window. */
  installed(id: string): boolean;
  /** Activates the extension and returns what it exports; undefined when it is not installed here. */
  activate(id: string): Promise<unknown>;
  command(id: string, ...args: unknown[]): Promise<unknown>;
  /** The URI VS Code makes for a folder (vscode.Uri.file(...).toString()). */
  fileUri(file: string): string;
  copy(text: string): Promise<void>;
  /** A notification; not awaited. */
  tell(message: string): void;
  /** A JSON POST to the extension's own local server. */
  post(url: string, headers: Record<string, string>, body: string): Promise<{ status: number; text: string }>;
  sleep?(ms: number): Promise<void>;
  platform?: NodeJS.Platform;
}

/** One conversation as the extension reports it. */
export interface PanelConversation {
  running: boolean;
  /** The folders it works in, normalized (normalFolder). */
  folders: string[];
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
  start(cwd: string, prompt: string, title: string): Promise<string | undefined>;
  /** Shows the conversation, or the extension's view when there is none to name. */
  open(conversation?: string): Promise<void>;
  send?(conversation: string, text: string): Promise<void>;
  stop?(conversation: string): Promise<void>;
  /** The conversations the extension can report on now, by id. One it does not list is unknown, not finished. */
  conversations?(): Promise<Map<string, PanelConversation>>;
}

/** What a card keeps about its panel conversation (Task.providerPanel). */
export interface PanelRecord { extension: string; name: string; conversation?: string; drives?: boolean }

export const ANTIGRAVITY_EXTENSION = "google.google-antigravity";
const HUB_SERVICE = "exa.language_server_pb.LanguageServerService";
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A folder URI or path in one form, so the extension's two spellings (file:///c:/… and file:///c%3A/…) and a path compare equal. */
export function normalFolder(folder: string, platform: NodeJS.Platform = process.platform): string {
  let s = folder.trim();
  if (/^file:\/\//i.test(s)) { try { s = decodeURIComponent(s.replace(/^file:\/\//i, "")); } catch { s = s.replace(/^file:\/\//i, ""); } }
  s = s.replace(/\\/g, "/").replace(/^\/([A-Za-z]:)/, "$1").replace(/\/+$/, "");
  return platform === "win32" ? s.toLowerCase() : s;
}

/** GetAllCascadeTrajectories' answer as conversations. Anything that is not plainly idle counts as running (see the file comment). */
export function antigravityConversations(answer: unknown, platform: NodeJS.Platform = process.platform): Map<string, PanelConversation> {
  const out = new Map<string, PanelConversation>();
  const all = (answer as { trajectorySummaries?: unknown })?.trajectorySummaries;
  if (!all || typeof all !== "object") return out;
  const time = (v: unknown) => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : undefined; };
  for (const [id, raw] of Object.entries(all as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object") continue;
    const s = raw as { status?: unknown; createdTime?: unknown; lastUserInputTime?: unknown; latestExecutorTerminationReason?: unknown;
      workspaces?: unknown; trajectoryMetadata?: { workspaceUris?: unknown } };
    const listed = [...(Array.isArray(s.workspaces) ? s.workspaces.map((w) => (w as { workspaceFolderAbsoluteUri?: unknown })?.workspaceFolderAbsoluteUri) : []),
      ...(Array.isArray(s.trajectoryMetadata?.workspaceUris) ? s.trajectoryMetadata.workspaceUris : [])];
    const reason = typeof s.latestExecutorTerminationReason === "string" ? s.latestExecutorTerminationReason : "";
    out.set(id, { running: s.status !== "CASCADE_RUN_STATUS_IDLE",
      folders: [...new Set(listed.filter((u): u is string => typeof u === "string" && !!u).map((u) => normalFolder(u, platform)))],
      created: time(s.createdTime), lastInput: time(s.lastUserInputTime),
      cancelled: reason.endsWith("_USER_CANCELED") || undefined, failed: reason.endsWith("_ERROR") || undefined });
  }
  return out;
}

/** The Antigravity extension's panel, driven through its commands and its window's local server. */
export function antigravityPanel(host: PanelHost): ProviderPanel {
  const sleep = host.sleep ?? pause, platform = host.platform ?? process.platform;
  /** patient: a start waits up to 10 s for the server of a window that has just opened; the board's regular question does not. */
  const hub = async (method: string, body: object, patient = false): Promise<unknown> => {
    const named = (a: { port?: unknown; csrfToken?: unknown } | undefined): a is { port: number; csrfToken: string } => !!a && typeof a.port === "number" && !!a.port && typeof a.csrfToken === "string";
    let api = await host.activate(ANTIGRAVITY_EXTENSION) as { port?: unknown; csrfToken?: unknown } | undefined;
    for (let i = 0; patient && !named(api) && i < 20; i++) { await sleep(500); api = await host.activate(ANTIGRAVITY_EXTENSION) as typeof api; }
    if (!named(api))
      throw new Error("The Antigravity extension named no local server to ask (it may still be starting).");
    const r = await host.post(`http://127.0.0.1:${api.port}/${HUB_SERVICE}/${method}`,
      { "Content-Type": "application/json", "Connect-Protocol-Version": "1", "x-codeium-csrf-token": api.csrfToken }, JSON.stringify(body));
    if (r.status !== 200) throw new Error(`Antigravity's server answered ${r.status} to ${method}.`);
    try { return JSON.parse(r.text || "{}"); } catch { throw new Error(`Antigravity's server answered ${method} with text that is not JSON.`); }
  };
  const conversations = async (patient = false) => antigravityConversations(await hub("GetAllCascadeTrajectories", {}, patient), platform);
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
  return {
    extension: ANTIGRAVITY_EXTENSION, name: "the Antigravity panel", drives: true, conversations: () => conversations(),
    async start(cwd, prompt) {
      const folder = normalFolder(cwd, platform), since = Date.now();
      await host.command("antigravity.toggleChatFocus"); // the view exists and is ready: startNewConversation gives up after 2 s otherwise
      const before = new Set((await conversations(true)).keys());
      await host.command("antigravity.startNewConversation", host.fileUri(cwd));
      await sleep(500);
      await host.command("antigravity.addContext", prompt);
      await sleep(500);
      let id: string | undefined;
      const mine = (all: Map<string, PanelConversation>) => {
        // Not one that was there before, and not an older one of this folder the server has only now read.
        id = [...all].filter(([key, c]) => !before.has(key) && c.folders.includes(folder) && (c.created ?? since) >= since - 10_000)
          .sort((a, b) => (a[1].created ?? 0) - (b[1].created ?? 0))[0]?.[0];
        return !!id;
      };
      if (!(await sendBox(mine)) || !id)
        throw new Error("The Antigravity panel was given this card's prompt, but no conversation for its worktree appeared in 9 s. Look at the Antigravity panel: it may be asking you to sign in, or the prompt may still be in its box.");
      return id;
    },
    async open(conversation) {
      if (conversation) await host.command("antigravity.openConversation", conversation);
      else await host.command("antigravity.toggleChatFocus");
    },
    async send(conversation, text) {
      await host.command("antigravity.openConversation", conversation); // loads it too: a reloaded window's server has not read it yet
      await sleep(500);
      const was = (await conversations()).get(conversation)?.lastInput ?? 0;
      await host.command("antigravity.addContext", text);
      await sleep(500);
      // Sent: its turn runs. The summary's last input time moves only later (seen 27 November 2026: unchanged for 9 s after a follow-up
      // that was sent at once), so it is the second sign, not the first. A follow-up to a turn still running is queued by the panel.
      if (!(await sendBox((all) => { const c = all.get(conversation); return !!c && (c.running || (c.lastInput ?? 0) > was); })))
        throw new Error("The follow-up is in the Antigravity panel's box, but the panel did not send it. Press Enter there.");
    },
    async stop(conversation) { await hub("CancelCascadeInvocation", { cascadeId: conversation }); },
  };
}

/** What a manifest says of an extension the board knows nothing else about. */
export interface ManifestFacts { id: string; name: string; view?: string; newSession?: string }

/** A command that starts a new chat, by its declared id: …newSession, …newChat, …startNewConversation. Never one that makes a worktree. */
const NEW_SESSION = /(?:^|\.)(?:start)?new(?:session|chat|conversation|thread)$/i;

/**
 * Reads `<folder>/package.json` (or the file itself) of the extension a setting names. Returns why it cannot be used as a string.
 * The name shown is the manifest's displayName up to its first ":", "(", "|" or dash; a %key% is looked up in package.nls.json.
 */
export function readManifest(location: string): ManifestFacts | string {
  const file = /package\.json$/i.test(location) ? location : path.join(location, "package.json");
  let json: { name?: unknown; publisher?: unknown; displayName?: unknown; contributes?: { views?: unknown; commands?: unknown } };
  try { json = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return `${file} could not be read (${e instanceof Error ? e.message : String(e)})`; }
  if (typeof json.name !== "string" || typeof json.publisher !== "string" || !json.name || !json.publisher) return `${file} names no publisher and name, so it is not a VS Code extension's manifest`;
  let shown = typeof json.displayName === "string" ? json.displayName : json.name;
  const key = /^%(.+)%$/.exec(shown)?.[1];
  if (key) { try { const nls = JSON.parse(fs.readFileSync(path.join(path.dirname(file), "package.nls.json"), "utf8")); shown = typeof nls[key] === "string" ? nls[key] : json.name; } catch { shown = json.name; } }
  shown = shown.split(/[:(|\u2013\u2014]| - /)[0].trim().slice(0, 40) || json.name;
  const views = Object.values(json.contributes?.views && typeof json.contributes.views === "object" ? json.contributes.views as Record<string, unknown> : {})
    .flatMap((list) => Array.isArray(list) ? list as { id?: unknown; type?: unknown }[] : []).filter((v) => typeof v?.id === "string" && !!v.id);
  const view = (views.find((v) => v.type === "webview") ?? views[0])?.id as string | undefined;
  const commands = (Array.isArray(json.contributes?.commands) ? json.contributes.commands as { command?: unknown }[] : []).map((c) => c?.command).filter((c): c is string => typeof c === "string");
  return { id: `${json.publisher}.${json.name}`, name: shown, view, newSession: commands.find((c) => NEW_SESSION.test(c)) };
}

/** The line a hand-over prompt starts with: the extension's session may run in the window's folder, not the card's. */
export const panelFolderNote = (cwd: string) => `Work only in this folder, a git worktree of this repository on its own branch:\n${cwd}`;

/**
 * An extension known only by its manifest (entomatical.grokExtension). Start shows its view, runs its new-session command when it
 * declares one, and leaves the prompt on the clipboard for the user to paste. Returns why the extension cannot be used as a string.
 */
export function manifestPanel(location: string, host: PanelHost): ProviderPanel | string {
  const facts = readManifest(location);
  if (typeof facts === "string") return facts;
  if (!host.installed(facts.id)) return `${facts.id} (${location}) is not installed and enabled in this window`;
  if (!facts.view) return `${facts.id} declares no view to open`;
  const show = async () => { await host.activate(facts.id); await host.command(`${facts.view}.focus`); };
  return {
    extension: facts.id, name: facts.name, drives: false,
    async start(cwd, prompt, title) {
      await show();
      if (facts.newSession) await host.command(facts.newSession);
      await host.copy(`${panelFolderNote(cwd)}\n\n${prompt}`);
      host.tell(`Entomatical: the prompt of "${title}" is on the clipboard. Paste it into ${facts.name} and send it. The board cannot see that session: press Stop on the card when its turn has ended.`);
      return undefined;
    },
    open: show,
  };
}
