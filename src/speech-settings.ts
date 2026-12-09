import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { makeTemp } from "./workspace";
import { programPath } from "./program";
import { PROVIDERS, Provider, SpeechOptions, validateSpeech } from "./voice";
import { parakeetDetails, runParakeet, speechEnv } from "./parakeet";
import { BATCH_SPEECH_TIMEOUT_MS, setSpeechSignalTimeout } from "./speech-process";
import { hasWhisperHeader, hasParakeetHeader } from "./whisper-model";
const PREFIX = "entomatical.speech";
type SpeechProvider = Provider;
type SpeechSelection = Omit<SpeechOptions, "provider"> & { provider: SpeechProvider };
export const SPEECH_PROVIDERS = [
  { id: "local", label: "Local Whisper" }, { id: "parakeet", label: "Local Parakeet" },
  { id: "openai", label: "OpenAI" }, { id: "groq", label: "Groq" }, { id: "deepgram", label: "Deepgram" },
];
const valid = (p: unknown): p is SpeechProvider => SPEECH_PROVIDERS.some(v => v.id === p);
/** The stored provider. A retired or unknown value (such as the removed "claude") falls back to local Whisper; the stored setting is left untouched. */
const storedProvider = (config: vscode.WorkspaceConfiguration): SpeechProvider => { const p = config.get<string>("provider", "local"); return valid(p) ? p : "local"; };
const keyName = (p: Provider) => `speech.apiKey.${p}`;

const DISCOVER_CACHE_MS = 5_000;
const DISCOVER_CACHE_MAX = 16;
type DiscoverResult = { executable?: string; models: { label: string; path: string }[] };
const discoverCache = new Map<string, { at: number; mtimeMs: number; result: DiscoverResult }>();
const cloneDiscover = (r: DiscoverResult): DiscoverResult => ({ executable: r.executable, models: r.models.map(m => ({ ...m })) });

/** Bounded discovery, skipping symlinks and dependency/source-control trees. */
export function discoverWhisper(folder: string, engine: "local" | "parakeet" = "local"): DiscoverResult {
  if (!folder || !path.isAbsolute(folder)) return { models: [] };
  let mtimeMs: number;
  try {
    const stat = fs.statSync(folder);
    if (!stat.isDirectory()) return { models: [] };
    mtimeMs = stat.mtimeMs;
  } catch { return { models: [] }; }
  const cacheKey = `${engine}\0${folder}`;
  const now = Date.now();
  const cached = discoverCache.get(cacheKey);
  if (cached && now - cached.at < DISCOVER_CACHE_MS && cached.mtimeMs === mtimeMs) return cloneDiscover(cached.result);
  const files: string[] = [], queue = [{ dir: folder, depth: 0 }];
  let entries = 0;
  while (queue.length && entries < 5000) {
    const { dir, depth } = queue.shift()!;
    let children: fs.Dirent[];
    try { children = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const child of children) {
      if (++entries > 5000) break;
      const name = path.join(dir, child.name);
      if (child.isFile()) files.push(name);
      else if (child.isDirectory() && depth < 4 && !child.name.startsWith(".") && child.name !== "node_modules") queue.push({ dir: name, depth: depth + 1 });
    }
  }
  const targetName = `${engine === "parakeet" ? "parakeet" : "whisper"}-cli${process.platform === "win32" ? ".exe" : ""}`;
  const executable = files.filter(f => {
    const base = path.basename(f);
    return process.platform === "win32" ? base.toLowerCase() === targetName : base === targetName;
  }).sort((a, b) => a.length - b.length)[0];
  const models = files.filter(f => /^ggml-.+\.bin$/i.test(path.basename(f)) && (engine === "parakeet" ? hasParakeetHeader(f) : hasWhisperHeader(f))).map(f => ({
    label: path.basename(f).replace(/^ggml-/, "").replace(/\.bin$/i, ""), path: f,
  })).sort((a, b) => a.label.localeCompare(b.label) || a.path.localeCompare(b.path));
  const result: DiscoverResult = { executable, models };
  if (discoverCache.size >= DISCOVER_CACHE_MAX) discoverCache.delete(discoverCache.keys().next().value!);
  discoverCache.set(cacheKey, { at: now, mtimeMs, result });
  return cloneDiscover(result);
}

function commonWhisperFolder(executable: string, model: string): string {
  if (!path.isAbsolute(executable) || !path.isAbsolute(model)) return "";
  let folder = path.dirname(executable);
  while (folder !== path.dirname(folder)) {
    const relative = path.relative(folder, model);
    if (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative)) return folder;
    folder = path.dirname(folder);
  }
  return "";
}

/** Carry user settings forward, without overwriting any setting in the unified edition. */
export async function migrateSpeechSettings() {
  let config = vscode.workspace.getConfiguration(PREFIX);
  const legacy = vscode.workspace.getConfiguration("entomaticalSpeech.speech");
  for (const name of ["provider", "whisperPath", "modelPath", "language", "model", "silenceSeconds"]) {
    const value = legacy.inspect(name)?.globalValue;
    if (config.inspect(name)?.globalValue === undefined && value !== undefined) await config.update(name, value, vscode.ConfigurationTarget.Global);
  }
  config = vscode.workspace.getConfiguration(PREFIX); // a snapshot: it does not see the paths just carried forward
  if (!config.get<string>("whisperFolder", "")) {
    const folder = commonWhisperFolder(config.get<string>("whisperPath", ""), config.get<string>("modelPath", ""));
    if (folder) await config.update("whisperFolder", folder, vscode.ConfigurationTarget.Global);
  }
}

const CLOUD_MODEL_OWNERS: ReadonlyArray<[keyof typeof PROVIDERS, RegExp]> = [
  ["openai", /^(?:gpt-(?:4o-)?(?:mini-)?transcribe|gpt-4o-transcribe-diarize|whisper-1)(?:$|-)/i],
  ["groq", /^(?:whisper-large-v3(?:-turbo)?|distil-whisper-large-v3-en)$/i],
  ["deepgram", /^(?:nova(?:-[123])?(?:-|$)|flux(?:-|$)|enhanced(?:-|$)|base(?:-|$)|whisper-cloud$)/i],
];

/**
 * Guard cloud `speech.model` against stale model names left over from another cloud provider:
 * if `configured` clearly belongs to a different cloud provider's model family, return `""` so the
 * selected provider uses its own default instead of failing with HTTP 400/404, while preserving the
 * user's stored setting on disk (AGENTS.md rule 8).
 */
export function cloudSpeechModel(provider: SpeechProvider, configured: string): string {
  const model = configured.trim();
  if (!model || !Object.hasOwn(PROVIDERS, provider)) return model;
  for (const [owner, pattern] of CLOUD_MODEL_OWNERS) {
    if (owner !== provider && pattern.test(model)) return "";
  }
  return model;
}

function localSelection(config: vscode.WorkspaceConfiguration, provider: string) {
  const parakeet = provider === "parakeet";
  const folder = config.get<string>(parakeet ? "parakeetFolder" : "whisperFolder", "")
    || (parakeet ? config.get<string>("whisperFolder", "") : "");
  const local = discoverWhisper(folder, parakeet ? "parakeet" : "local");
  const selected = config.get<string>(parakeet ? "parakeetModelPath" : "modelPath", "");
  // First Parakeet use can reuse the installation folder, never the Whisper model or executable.
  const modelPath = selected || (parakeet ? local.models[0]?.path ?? "" : "");
  // Explicit advanced executable override (whisperPath / parakeetPath) wins over auto-discovered local.executable.
  const configuredExecutable = config.get<string>(parakeet ? "parakeetPath" : "whisperPath", "").trim();
  const executable = configuredExecutable || local.executable;
  return { ...local, executable, folder, modelPath };
}

export function speechSnapshot() {
  const config = vscode.workspace.getConfiguration(PREFIX), provider = storedProvider(config);
  const local = localSelection(config, provider);
  return { provider, providers: SPEECH_PROVIDERS, ...local, ready: !!local.executable && local.models.length > 0 };
}


const CLOUD_MODEL_PATTERNS: Record<keyof typeof PROVIDERS, RegExp> = {
  openai: /^(?:gpt-(?:[0-9a-z.-]+-)?transcribe|whisper-1)$/i,
  groq: /^(?:whisper-large-v3(?:-turbo)?|distil-whisper-large-v3-en)$/i,
  deepgram: /^(?:nova(?:-\d[a-z0-9.-]*)?|enhanced|base|flux(?:-[a-z0-9.-]+)?)$/i,
};

/**
 * Resolves the cloud `speech.model` for `provider`: avoids passing a model name that belongs to another cloud provider
 * when the user switches providers without clearing the shared `entomatical.speech.model` setting.
 */
export function cloudModelFor(provider: SpeechProvider, configured: string): string {
  if (provider === "local" || provider === "parakeet") return "";
  const trimmed = configured.trim();
  if (!trimmed) return "";
  if (CLOUD_MODEL_PATTERNS[provider].test(trimmed)) return trimmed;
  for (const [other, pattern] of Object.entries(CLOUD_MODEL_PATTERNS) as Array<[keyof typeof PROVIDERS, RegExp]>) {
    if (other !== provider && pattern.test(trimmed)) return PROVIDERS[provider].model;
  }
  return trimmed;
}

async function buildSpeechOptions(config: vscode.WorkspaceConfiguration, secrets: vscode.SecretStorage, provider: SpeechProvider, prefound?: ReturnType<typeof localSelection>): Promise<SpeechSelection> {
  if (!valid(provider)) throw new Error("Choose a speech provider in Speech Settings.");
  const isLocal = provider === "local" || provider === "parakeet";
  const local = isLocal ? (prefound ?? localSelection(config, provider)) : { executable: "", folder: "", modelPath: "", models: [] };
  if (isLocal && local.folder && !local.models.some(m => m.path === local.modelPath)) throw new Error(`Choose a ${provider === "parakeet" ? "Parakeet" : "Whisper"} model in Speech settings.`);
  return { provider, executable: local.executable, modelPath: local.modelPath,
    language: config.get<string>("language", "en"), model: isLocal ? "" : cloudModelFor(provider, config.get<string>("model", "")),
    silenceSeconds: config.get<number>("silenceSeconds", 4),
    parakeet: provider === "parakeet" ? {
      threads: config.get<number>("parakeetThreads", 4), useGpu: config.get<boolean>("parakeetUseGpu", true),
      gpuDevice: config.get<number>("parakeetGpuDevice", 0), printSegments: config.get<boolean>("parakeetPrintSegments", false),
      quiet: config.get<boolean>("parakeetQuiet", false),
    } : undefined,
    apiKey: isLocal ? undefined : await secrets.get(keyName(provider)) };
}

export async function speechOptions(secrets: vscode.SecretStorage, selectedProvider?: SpeechProvider): Promise<SpeechSelection> {
  const config = vscode.workspace.getConfiguration(PREFIX), provider = selectedProvider ?? storedProvider(config);
  return buildSpeechOptions(config, secrets, provider);
}

/**
 * Why dictation cannot start on the saved speech settings, saying what to set, or undefined when it can. The board's Mic then opens
 * Speech settings (26 November 2026). The same checks dictation itself makes (speechOptions, validateSpeech), before any microphone.
 */
export async function speechSetupProblem(secrets: vscode.SecretStorage): Promise<string | undefined> {
  const config = vscode.workspace.getConfiguration(PREFIX), provider = storedProvider(config);
  const found = provider === "local" || provider === "parakeet" ? localSelection(config, provider) : undefined;
  if (found && !found.folder && !found.executable) return `Choose the ${provider === "parakeet" ? "Parakeet" : "Whisper"} folder, or a cloud provider.`;
  try { validateSpeech(await buildSpeechOptions(config, secrets, provider, found)); return undefined; }
  catch (e) { return e instanceof Error ? e.message : String(e); }
}

/** The engine a folder or model command sets up: the one a Settings link names, else the selected provider's. */
const engineOf = (config: vscode.WorkspaceConfiguration, engine?: unknown): "local" | "parakeet" =>
  engine === "parakeet" || engine === "local" ? engine : storedProvider(config) === "parakeet" ? "parakeet" : "local";

export async function setWhisperModel(model: unknown, engine?: "local" | "parakeet") {
  const config = vscode.workspace.getConfiguration(PREFIX);
  const parakeet = engineOf(config, engine) === "parakeet";
  const choices = localSelection(config, parakeet ? "parakeet" : "local").models;
  if (typeof model !== "string" || !choices.some(m => m.path === model)) throw new Error("That model is not in the selected engine's folder.");
  await config.update(parakeet ? "parakeetModelPath" : "modelPath", model, vscode.ConfigurationTarget.Global);
}

export function registerSpeechSettings(context: vscode.ExtensionContext) {
  const openSettings = (topic: string) => vscode.commands.executeCommand("workbench.action.openSettings", `@ext:${context.extension.id} ${topic}`);
  const open = () => openSettings("speech");
  const choose = () => vscode.window.showQuickPick(Object.keys(PROVIDERS), { title: "Choose the speech provider whose API key to manage" });
  const showText = async (content: string) => vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: "plaintext", content }), { preview: false });
  const parakeetOptions = async () => {
    const selected = await speechOptions(context.secrets, "parakeet");
    const options = { ...selected, provider: "parakeet" as const };
    validateSpeech(options); return options;
  };
  context.subscriptions.push(
    vscode.commands.registerCommand("entomatical.parakeetTools", async () => {
      const selected = await vscode.window.showQuickPick([
        { label: "Parakeet settings", description: "Threads, GPU, device, segments and quiet output", command: "entomatical.parakeetSettings" },
        { label: "Transcribe audio files", description: "Open transcripts or save text files", command: "entomatical.parakeetFiles" },
        { label: "Last transcription details", description: "Timing, segments and token details when enabled", command: "entomatical.parakeetDetails" },
        { label: "Installed CLI help", description: "All switches supported by this executable", command: "entomatical.parakeetHelp" },
      ], { title: "Parakeet tools" });
      if (selected) await vscode.commands.executeCommand(selected.command);
    }),
    vscode.commands.registerCommand("entomatical.parakeetSettings", () => openSettings("parakeet")),
    vscode.commands.registerCommand("entomatical.parakeetDetails", () => showText(parakeetDetails())),
    vscode.commands.registerCommand("entomatical.parakeetHelp", async () => {
      const options = localSelection(vscode.workspace.getConfiguration(PREFIX), "parakeet");
      if (!options.executable || !path.isAbsolute(options.executable) || !/^parakeet-cli(?:\.exe)?$/i.test(path.basename(options.executable))) throw new Error("Choose a Parakeet folder containing parakeet-cli.");
      const { execFile } = await import("child_process"), { promisify } = await import("util");
      try { const result = await promisify(execFile)(programPath(options.executable!), ["--help"], { env: speechEnv(options.executable!), timeout: 10000, maxBuffer: 1024 * 1024, windowsHide: true }); await showText(result.stderr + result.stdout); }
      catch { throw new Error("Parakeet help could not start. Check the configured executable."); }
    }),
    vscode.commands.registerCommand("entomatical.parakeetFiles", async () => {
      const options = await parakeetOptions();
      const files = await vscode.window.showOpenDialog({ title: "Transcribe audio with Parakeet", canSelectMany: true, canSelectFiles: true, canSelectFolders: false, filters: { Audio: ["wav", "flac", "mp3", "ogg"] } });
      if (!files?.length) return;
      const mode = await vscode.window.showQuickPick(["Open transcripts in the editor", "Save text files to a folder"], { title: "Parakeet output" });
      if (!mode) return;
      const target = mode === "Save text files to a folder" ? (await vscode.window.showOpenDialog({ title: "Save Parakeet transcripts here", canSelectFolders: true, canSelectFiles: false, canSelectMany: false }))?.[0] : undefined;
      if (mode === "Save text files to a folder" && !target) return;
      // Resolve every destination before executing; never let the CLI overwrite existing user files.
      const outputs = files.map(f => target ? path.join(target.fsPath, path.parse(f.fsPath).name + ".txt") : undefined);
      if (target && (new Set(outputs).size !== outputs.length || outputs.some(f => fs.existsSync(f!)))) throw new Error("A transcript filename already exists or two inputs have the same name. Choose another output folder.");
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Parakeet transcription", cancellable: true }, async (progress, token) => {
        const controller = new AbortController(), subscription = token.onCancellationRequested(() => controller.abort());
        try {
          if (!target) {
            setSpeechSignalTimeout(controller.signal, Math.min(30 * 60_000, Math.max(BATCH_SPEECH_TIMEOUT_MS, files.length * 180_000)));
            const result = await runParakeet(options, files.map(f => f.fsPath), controller.signal);
            await showText(result.stdout);
          } else {
            setSpeechSignalTimeout(controller.signal, BATCH_SPEECH_TIMEOUT_MS);
            for (let i = 0; i < files.length; i++) {
              controller.signal.throwIfAborted();
              progress.report({ message: `${i + 1} of ${files.length}` });
              // Produce temporary output, then atomically create the chosen destination without overwrite.
              const output = outputs[i]!, dir = makeTemp("parakeet-"); // the workspace's .entomatical/tmp/parakeet (workspace.ts)
              try {
                const prefix = path.join(dir, "transcript");
                await runParakeet(options, [files[i].fsPath], controller.signal, prefix);
                const text = await fs.promises.readFile(prefix + ".txt");
                controller.signal.throwIfAborted();
                await fs.promises.writeFile(output, text, { flag: "wx", mode: 0o600 });
              } finally { await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {}); }
            }
            void vscode.window.showInformationMessage(`Saved ${files.length} Parakeet transcript(s).`);
          }
        } catch (e) { if (!controller.signal.aborted) throw e; }
        finally { subscription.dispose(); }
      });
    }),
    // engine: "local" or "parakeet" from a Speech settings link (package.json); the palette passes none.
    vscode.commands.registerCommand("entomatical.configureLocalSpeech", async (engine?: unknown) => {
      const config = vscode.workspace.getConfiguration(PREFIX);
      const parakeet = engineOf(config, engine) === "parakeet", name = parakeet ? "Parakeet" : "Whisper";
      const chosen = await vscode.window.showOpenDialog({ title: `Choose the ${name} folder (containing its programs and models)`, canSelectMany: false, canSelectFiles: false, canSelectFolders: true });
      if (!chosen?.[0]) return;
      const folder = chosen[0].fsPath, engineKey = parakeet ? "parakeet" : "local";
      discoverCache.delete(`${engineKey}\0${folder}`);
      const local = discoverWhisper(folder, engineKey);
      if (!local.executable || !local.models.length) throw new Error(`This folder needs ${name.toLowerCase()}-cli and at least one compatible ${name} GGML model, in it or its subfolders.`);
      const key = parakeet ? "parakeetModelPath" : "modelPath", previous = config.get<string>(key, "");
      await config.update(parakeet ? "parakeetFolder" : "whisperFolder", folder, vscode.ConfigurationTarget.Global);
      await config.update(parakeet ? "parakeetPath" : "whisperPath", local.executable, vscode.ConfigurationTarget.Global);
      await config.update(key, local.models.some(m => m.path === previous) ? previous : local.models[0].path, vscode.ConfigurationTarget.Global);
      await config.update("provider", parakeet ? "parakeet" : "local", vscode.ConfigurationTarget.Global);
    }),
    vscode.commands.registerCommand("entomatical.chooseWhisperModel", async (engine?: unknown) => {
      const config = vscode.workspace.getConfiguration(PREFIX), chosen = engineOf(config, engine);
      discoverCache.clear();
      const items = localSelection(config, chosen).models.map(m => ({ label: m.label, description: m.path, path: m.path }));
      if (!items.length) { await vscode.commands.executeCommand("entomatical.configureLocalSpeech", chosen); return; }
      const selected = await vscode.window.showQuickPick(items, { title: chosen === "parakeet" ? "Parakeet model" : "Whisper model" });
      if (selected) await setWhisperModel(selected.path, chosen);
    }),
    vscode.commands.registerCommand("entomatical.speechSettings", open),
    // The gear in the board's title bar (26 November 2026): every Entomatical setting, Speech among them, in VS Code's Settings editor.
    vscode.commands.registerCommand("entomatical.openSettings", () => vscode.commands.executeCommand("workbench.action.openSettings", `@ext:${context.extension.id}`)),
    vscode.commands.registerCommand("entomatical.setSpeechApiKey", async () => {
      const provider = await choose(); if (!provider || !Object.hasOwn(PROVIDERS, provider)) return;
      const key = await vscode.window.showInputBox({ title: `Speech API key — ${provider}`, password: true, ignoreFocusOut: true,
        prompt: "Stored in VS Code SecretStorage for this provider; never in settings.json or the board.",
        validateInput: value => value.trim() && !/[\r\n]/.test(value) ? undefined : "Enter one API key on one line." });
      if (key === undefined) return;
      await context.secrets.store(keyName(provider as Provider), key.trim());
      void vscode.window.showInformationMessage(`Speech API key saved for ${provider}.`);
    }),
    vscode.commands.registerCommand("entomatical.clearSpeechApiKey", async () => {
      const provider = await choose(); if (!provider || !Object.hasOwn(PROVIDERS, provider)) return;
      await context.secrets.delete(keyName(provider as Provider));
      void vscode.window.showInformationMessage(`Speech API key removed for ${provider}.`);
    }),
  );
}
