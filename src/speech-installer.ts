import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFile } from "child_process";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { promisify } from "util";
import * as vscode from "vscode";
import { clearDiscoverCache, discoverWhisper } from "./speech-settings";
import { hasParakeetHeader, hasWhisperHeader } from "./whisper-model";
import { programPath } from "./program";
import { errMsg } from "./util";

const PREFIX = "entomatical.speech";
const execFileAsync = promisify(execFile);

export type LocalSpeechEngine = "local" | "parakeet";

export interface SpeechModelOption {
  id: string;
  engine: LocalSpeechEngine;
  label: string;
  filename: string;
  sizeBytes: number;
  sizeLabel: string;
  url: string;
  detail: string;
  recommended?: boolean;
}

export interface RuntimeAssetSpec {
  assetName: string;
  fallbackTag: string;
  sizeLabel: string;
  hardwareLabel: string;
  matchPatterns: RegExp[];
}

export type SpeechSetupResult =
  | { status: "installed"; engine: LocalSpeechEngine; installDir: string; executable: string; modelPath: string }
  | { status: "cancelled" }
  | { status: "settings" }
  | { status: "existing-folder" }
  | { status: "api-key" }
  | { status: "unsupported" };

export interface SpeechSetupOptions {
  reason?: string;
  installDir?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  hasNvidiaGpu?: () => boolean;
  fetchFn?: typeof fetch;
  extractFn?: (archivePath: string, stagingDir: string, signal: AbortSignal) => Promise<void>;
  hasArecord?: () => boolean;
}

export const WHISPER_RELEASES_API = "https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=10";
export const FALLBACK_WHISPER_TAG = "b5907";
export const WHISPER_RELEASE_DOWNLOAD_BASE = "https://github.com/ggml-org/whisper.cpp/releases/download";

export const PARAKEET_MODELS: readonly SpeechModelOption[] = [
  {
    id: "parakeet-q8_0",
    engine: "parakeet",
    label: "Parakeet TDT 0.6B v3 — Q8_0 (Recommended)",
    filename: "ggml-parakeet-tdt-0.6b-v3-q8_0.bin",
    sizeBytes: 668_757_119,
    sizeLabel: "~638 MB",
    url: "https://huggingface.co/ggml-org/parakeet-GGUF/resolve/main/ggml-parakeet-tdt-0.6b-v3-q8_0.bin",
    detail: "Best balance of speed, size, and accuracy (25 languages, auto-punctuation).",
    recommended: true,
  },
  {
    id: "parakeet-q4_k",
    engine: "parakeet",
    label: "Parakeet TDT 0.6B v3 — Q4_K (Compact)",
    filename: "ggml-parakeet-tdt-0.6b-v3-q4_k.bin",
    sizeBytes: 415_611_879,
    sizeLabel: "~396 MB",
    url: "https://huggingface.co/ggml-org/parakeet-GGUF/resolve/main/ggml-parakeet-tdt-0.6b-v3-q4_k.bin",
    detail: "Smaller download and lower RAM/VRAM usage.",
  },
  {
    id: "parakeet-f16",
    engine: "parakeet",
    label: "Parakeet TDT 0.6B v3 — FP16 (Full quality)",
    filename: "ggml-parakeet-tdt-0.6b-v3-f16.bin",
    sizeBytes: 1_255_897_319,
    sizeLabel: "~1.2 GB",
    url: "https://huggingface.co/ggml-org/parakeet-GGUF/resolve/main/ggml-parakeet-tdt-0.6b-v3-f16.bin",
    detail: "Unquantized half-precision model.",
  },
];

export const WHISPER_MODELS: readonly SpeechModelOption[] = [
  {
    id: "whisper-base-en",
    engine: "local",
    label: "Whisper Base English (Recommended for CPU)",
    filename: "ggml-base.en.bin",
    sizeBytes: 147_964_211,
    sizeLabel: "~141 MB",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin",
    detail: "Fast download and responsive English dictation on CPU or GPU.",
    recommended: true,
  },
  {
    id: "whisper-small-en",
    engine: "local",
    label: "Whisper Small English",
    filename: "ggml-small.en.bin",
    sizeBytes: 487_614_201,
    sizeLabel: "~465 MB",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin",
    detail: "Higher English accuracy with moderate resource usage.",
  },
  {
    id: "whisper-large-v3-turbo-q5_0",
    engine: "local",
    label: "Whisper Large v3 Turbo — Q5_0 (Multilingual)",
    filename: "ggml-large-v3-turbo-q5_0.bin",
    sizeBytes: 574_041_195,
    sizeLabel: "~547 MB",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
    detail: "Quantized multilingual model with strong accuracy.",
  },
  {
    id: "whisper-large-v3-turbo",
    engine: "local",
    label: "Whisper Large v3 Turbo (Best accuracy)",
    filename: "ggml-large-v3-turbo.bin",
    sizeBytes: 1_624_555_275,
    sizeLabel: "~1.5 GB",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin",
    detail: "Highest accuracy multilingual Whisper model; best with a GPU.",
  },
  {
    id: "whisper-tiny-en",
    engine: "local",
    label: "Whisper Tiny English (Smallest)",
    filename: "ggml-tiny.en.bin",
    sizeBytes: 77_704_715,
    sizeLabel: "~74 MB",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin",
    detail: "Smallest download, fastest on older hardware.",
  },
];

export function defaultSpeechInstallDir(): string {
  return path.join(os.homedir(), ".entomatical-speech", "whisper");
}

export function detectNvidiaGpu(platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32") return false;
  const sysRoot = process.env.SystemRoot || "C:\\Windows";
  return fs.existsSync(path.join(sysRoot, "System32", "nvcuda.dll"));
}

export function selectRuntimeAsset(platform: NodeJS.Platform, arch: string, useCuda: boolean): RuntimeAssetSpec | undefined {
  if (platform === "win32") {
    if (arch === "x64") {
      if (useCuda) {
        return {
          assetName: "whisper-bin-win-cuda-12.4.0-x64.zip",
          fallbackTag: FALLBACK_WHISPER_TAG,
          sizeLabel: "~702 MB",
          hardwareLabel: "Windows x64 (NVIDIA CUDA 12.4)",
          matchPatterns: [
            /^whisper-bin-win-cuda-12\.\d+(?:\.\d+)?-x64\.zip$/i,
            /^whisper-cublas-12\.\d+(?:\.\d+)?-bin-x64\.zip$/i,
          ],
        };
      }
      return {
        assetName: "whisper-bin-x64.zip",
        fallbackTag: FALLBACK_WHISPER_TAG,
        sizeLabel: "~9 MB",
        hardwareLabel: "Windows x64 (CPU)",
        matchPatterns: [/^whisper-bin-x64\.zip$/i],
      };
    }
    if (arch === "arm64") {
      return {
        assetName: "whisper-bin-win-cpu-arm64.zip",
        fallbackTag: FALLBACK_WHISPER_TAG,
        sizeLabel: "~4 MB",
        hardwareLabel: "Windows ARM64 (CPU)",
        matchPatterns: [/^whisper-bin-win-cpu-arm64\.zip$/i],
      };
    }
    if (arch === "ia32") {
      return {
        assetName: "whisper-bin-Win32.zip",
        fallbackTag: FALLBACK_WHISPER_TAG,
        sizeLabel: "~6 MB",
        hardwareLabel: "Windows x86 (CPU)",
        matchPatterns: [/^whisper-bin-Win32\.zip$/i],
      };
    }
  }
  if (platform === "linux") {
    if (arch === "x64") {
      return {
        assetName: "whisper-bin-ubuntu-x64.tar.gz",
        fallbackTag: FALLBACK_WHISPER_TAG,
        sizeLabel: "~10 MB",
        hardwareLabel: "Linux x64 (CPU)",
        matchPatterns: [/^whisper-bin-ubuntu-x64\.tar\.gz$/i],
      };
    }
    if (arch === "arm64") {
      return {
        assetName: "whisper-bin-ubuntu-arm64.tar.gz",
        fallbackTag: FALLBACK_WHISPER_TAG,
        sizeLabel: "~4 MB",
        hardwareLabel: "Linux ARM64 (CPU)",
        matchPatterns: [/^whisper-bin-ubuntu-arm64\.tar\.gz$/i],
      };
    }
  }
  return undefined;
}

export async function resolveRuntimeDownload(
  spec: RuntimeAssetSpec,
  signal: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<{ url: string; assetName: string; tag: string }> {
  const fallback = {
    url: `${WHISPER_RELEASE_DOWNLOAD_BASE}/${spec.fallbackTag}/${spec.assetName}`,
    assetName: spec.assetName,
    tag: spec.fallbackTag,
  };
  try {
    const res = await fetchFn(WHISPER_RELEASES_API, {
      headers: { "User-Agent": "entomatical", Accept: "application/vnd.github+json" },
      signal,
    });
    if (!res.ok) return fallback;
    const releases = (await res.json()) as Array<{
      draft?: boolean;
      tag_name?: string;
      assets?: Array<{ name?: string; browser_download_url?: string }>;
    }>;
    if (!Array.isArray(releases)) return fallback;
    for (const rel of releases) {
      if (rel?.draft || !Array.isArray(rel.assets) || !rel.assets.length) continue;
      for (const pattern of spec.matchPatterns) {
        const asset = rel.assets.find((a) => typeof a?.name === "string" && pattern.test(a.name) && typeof a?.browser_download_url === "string");
        if (asset?.browser_download_url && asset.name) {
          const parsed = new URL(asset.browser_download_url);
          if (parsed.protocol === "https:") {
            return { url: asset.browser_download_url, assetName: asset.name, tag: rel.tag_name || spec.fallbackTag };
          }
        }
      }
    }
  } catch (e) {
    if (signal.aborted) throw e;
  }
  return fallback;
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
}

export async function downloadFile(
  url: string,
  destPath: string,
  signal: AbortSignal,
  onProgress?: (downloadedBytes: number, totalBytes: number | undefined) => void,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  signal.throwIfAborted();
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") throw new Error(`Refusing non-HTTPS download URL: ${url}`);
  await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
  const partPath = `${destPath}.part-${crypto.randomBytes(6).toString("hex")}`;
  try {
    const res = await fetchFn(url, {
      headers: { "User-Agent": "entomatical" },
      redirect: "follow",
      signal,
    });
    if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}) for ${path.basename(destPath)}.`);
    if (res.url && new URL(res.url).protocol !== "https:") {
      throw new Error(`Refusing non-HTTPS redirect for ${path.basename(destPath)}.`);
    }
    if (!res.body) throw new Error(`Download returned an empty response for ${path.basename(destPath)}.`);
    const lenHeader = res.headers.get("content-length");
    const totalBytes = lenHeader && /^\d+$/.test(lenHeader) ? Number(lenHeader) : undefined;
    let downloaded = 0;
    let lastReport = 0;
    const bodyStream = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
    bodyStream.on("data", (chunk: Buffer) => {
      downloaded += chunk.length;
      const now = Date.now();
      if (onProgress && (now - lastReport >= 200 || (totalBytes && downloaded >= totalBytes))) {
        lastReport = now;
        onProgress(downloaded, totalBytes);
      }
    });
    const out = fs.createWriteStream(partPath, { mode: 0o600 });
    await pipeline(bodyStream, out, { signal });
    signal.throwIfAborted();
    if (totalBytes !== undefined && totalBytes > 0 && downloaded !== totalBytes) {
      throw new Error(`Incomplete download for ${path.basename(destPath)} (${downloaded} of ${totalBytes} bytes).`);
    }
    await fs.promises.rename(partPath, destPath);
  } catch (e) {
    await fs.promises.rm(partPath, { force: true }).catch(() => {});
    throw e;
  }
}

function assertNoEscapingSymlinks(rootDir: string): void {
  const realRoot = fs.realpathSync(rootDir);
  const queue = [realRoot];
  while (queue.length) {
    const dir = queue.shift()!;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const target = fs.realpathSync(full);
        const rel = path.relative(realRoot, target);
        if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
          throw new Error("Extracted archive contained a link outside its destination folder.");
        }
      } else if (entry.isDirectory()) {
        queue.push(full);
      }
    }
  }
}

export async function extractArchive(archivePath: string, stagingDir: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await fs.promises.mkdir(stagingDir, { recursive: true });
  const lower = archivePath.toLowerCase();
  if (lower.endsWith(".zip")) {
    try {
      await execFileAsync(programPath("tar"), ["-xf", archivePath, "-C", stagingDir], { windowsHide: true, signal, maxBuffer: 4 * 1024 * 1024 });
    } catch (e: unknown) {
      if (signal.aborted) throw e;
      if (process.platform !== "win32") throw e;
      await execFileAsync(
        programPath("powershell.exe"),
        ["-NoProfile", "-NonInteractive", "-Command", "Expand-Archive -LiteralPath $env:ENTOMATICAL_ARCHIVE -DestinationPath $env:ENTOMATICAL_DEST -Force"],
        {
          env: { ...process.env, ENTOMATICAL_ARCHIVE: archivePath, ENTOMATICAL_DEST: stagingDir },
          windowsHide: true,
          signal,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
    }
    assertNoEscapingSymlinks(stagingDir);
    return;
  }
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
    await execFileAsync(programPath("tar"), ["-xzf", archivePath, "-C", stagingDir], { windowsHide: true, signal, maxBuffer: 4 * 1024 * 1024 });
    assertNoEscapingSymlinks(stagingDir);
    return;
  }
  throw new Error(`Unsupported archive format: ${path.basename(archivePath)}`);
}

async function ensureUnixExecutable(dir: string): Promise<void> {
  if (process.platform === "win32") return;
  const targets = new Set(["whisper-cli", "whisper-stream", "parakeet-cli"]);
  const queue = [{ dir, depth: 0 }];
  while (queue.length) {
    const { dir: cur, depth } = queue.shift()!;
    const entries = await fs.promises.readdir(cur, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isFile() && targets.has(entry.name)) {
        await fs.promises.chmod(full, 0o755).catch(() => {});
      } else if (entry.isDirectory() && depth < 4) {
        queue.push({ dir: full, depth: depth + 1 });
      }
    }
  }
}

async function replaceBinFolder(installDir: string, stagingDir: string): Promise<void> {
  const binDir = path.join(installDir, "bin");
  const backupDir = path.join(installDir, `bin.old-${crypto.randomBytes(4).toString("hex")}`);
  const hadBin = fs.existsSync(binDir);
  if (hadBin) await fs.promises.rename(binDir, backupDir);
  try {
    await fs.promises.rename(stagingDir, binDir);
    if (hadBin) await fs.promises.rm(backupDir, { recursive: true, force: true }).catch(() => {});
  } catch (e) {
    if (hadBin && !fs.existsSync(binDir) && fs.existsSync(backupDir)) {
      await fs.promises.rename(backupDir, binDir).catch(() => {});
    }
    throw e;
  }
}

function modelHeaderValid(engine: LocalSpeechEngine, file: string): boolean {
  return engine === "parakeet" ? hasParakeetHeader(file) : hasWhisperHeader(file);
}

function hasCommandOnPath(name: string): boolean {
  const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    if (fs.existsSync(path.join(dir, name))) return true;
  }
  return false;
}

let activeSetup: Promise<SpeechSetupResult> | undefined;

export function runSpeechSetup(options: SpeechSetupOptions = {}): Promise<SpeechSetupResult> {
  if (activeSetup) {
    void vscode.window.showInformationMessage("Entomatical: local speech setup is already in progress.");
    return activeSetup;
  }
  const run = runSpeechSetupInner(options).finally(() => {
    if (activeSetup === run) activeSetup = undefined;
  });
  activeSetup = run;
  return run;
}

async function runSpeechSetupInner(options: SpeechSetupOptions): Promise<SpeechSetupResult> {
  const config = vscode.workspace.getConfiguration(PREFIX);
  const currentProvider = config.get<string>("provider", "local");
  const isCloud = currentProvider === "openai" || currentProvider === "groq" || currentProvider === "deepgram";
  const installDir = options.installDir ?? defaultSpeechInstallDir();
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const fetchFn = options.fetchFn ?? fetch;
  const extractFn = options.extractFn ?? extractArchive;
  const hasNvidiaGpu = options.hasNvidiaGpu ?? (() => detectNvidiaGpu(platform));

  type EnginePick = vscode.QuickPickItem & { action: "parakeet" | "local" | "existing" | "settings" | "api-key" | "cancel" };
  const engineItems: EnginePick[] = [
    ...(isCloud ? [{
      label: `$(key) Set ${currentProvider} API Key`,
      description: "Cloud provider currently selected",
      detail: `Store your ${currentProvider} speech API key in VS Code SecretStorage.`,
      action: "api-key" as const,
    }] : []),
    {
      label: "$(sparkle) Local Parakeet (Recommended)",
      description: "parakeet-cli + Parakeet TDT 0.6B v3",
      detail: "Fast, accurate, 25 languages, auto-punctuation. Runs 100% locally (~396 MB–1.2 GB).",
      action: "parakeet",
    },
    {
      label: "$(mic) Local Whisper",
      description: "whisper.cpp",
      detail: "OpenAI Whisper models from Tiny (74 MB) to Large v3 Turbo (1.5 GB). Runs 100% locally.",
      action: "local",
    },
    {
      label: "$(folder-opened) Use an existing local folder…",
      description: "No download",
      detail: "Point Entomatical at a folder that already has whisper-cli or parakeet-cli and models.",
      action: "existing",
    },
    {
      label: "$(gear) Open Speech Settings (Cloud APIs / Advanced)",
      description: "OpenAI, Groq, Deepgram, or manual paths",
      detail: "Open VS Code Speech Settings without installing anything.",
      action: "settings",
    },
    {
      label: "$(close) Cancel",
      detail: "Exit without installing or changing any settings.",
      action: "cancel",
    },
  ];

  const engineChoice = await vscode.window.showQuickPick(engineItems, {
    title: "Set up dictation — Choose a speech engine",
    placeHolder: options.reason
      ? `${options.reason} Choose a local model to install, or cancel.`
      : "Choose a local speech engine to install, or press Escape to cancel.",
    ignoreFocusOut: true,
  });

  if (!engineChoice || engineChoice.action === "cancel") return { status: "cancelled" };
  if (engineChoice.action === "settings") {
    await vscode.commands.executeCommand("entomatical.speechSettings");
    return { status: "settings" };
  }
  if (engineChoice.action === "api-key") {
    await vscode.commands.executeCommand("entomatical.setSpeechApiKey");
    return { status: "api-key" };
  }
  if (engineChoice.action === "existing") {
    const which = await vscode.window.showQuickPick([
      { label: "Local Parakeet", engine: "parakeet" as const },
      { label: "Local Whisper", engine: "local" as const },
      { label: "$(close) Cancel", engine: "cancel" as const },
    ], { title: "Choose existing local speech engine", ignoreFocusOut: true });
    if (!which || which.engine === "cancel") return { status: "cancelled" };
    await vscode.commands.executeCommand("entomatical.configureLocalSpeech", which.engine);
    return { status: "existing-folder" };
  }

  const engine: LocalSpeechEngine = engineChoice.action;
  const engineName = engine === "parakeet" ? "Local Parakeet" : "Local Whisper";
  clearDiscoverCache(installDir);
  const existing = discoverWhisper(installDir, engine);
  const hasRuntime = Boolean(existing.executable);

  // Step 2: Choose model
  const models = engine === "parakeet" ? PARAKEET_MODELS : WHISPER_MODELS;
  const modelsDir = path.join(installDir, "models");
  type ModelPick = vscode.QuickPickItem & { model?: SpeechModelOption };
  const modelItems: ModelPick[] = [
    ...models.map((m) => {
      const localPath = path.join(modelsDir, m.filename);
      const alreadyDownloaded = fs.existsSync(localPath) && modelHeaderValid(engine, localPath);
      return {
        label: m.label,
        description: alreadyDownloaded ? `${m.sizeLabel} · Already downloaded` : m.sizeLabel,
        detail: m.detail,
        model: m,
      };
    }),
    { label: "$(close) Cancel", detail: "Exit without installing or changing any settings." },
  ];

  const modelChoice = await vscode.window.showQuickPick(modelItems, {
    title: `Install ${engineName} — Choose a model`,
    placeHolder: `Select a ${engine === "parakeet" ? "Parakeet" : "Whisper"} model (Escape to cancel)`,
    ignoreFocusOut: true,
  });
  if (!modelChoice?.model) return { status: "cancelled" };
  const selectedModel = modelChoice.model;
  const modelFile = path.join(modelsDir, selectedModel.filename);
  const modelAlreadyValid = fs.existsSync(modelFile) && modelHeaderValid(engine, modelFile);

  // Step 2b: Choose hardware acceleration on Windows x64 when runtime needs download and NVIDIA GPU is present
  let runtimeSpec: RuntimeAssetSpec | undefined;
  if (!hasRuntime) {
    let useCuda = false;
    if (platform === "win32" && arch === "x64" && hasNvidiaGpu()) {
      const hwChoice = await vscode.window.showQuickPick([
        {
          label: "$(zap) NVIDIA GPU — CUDA 12.4 (Recommended)",
          description: "~702 MB download",
          detail: "NVIDIA driver detected. Uses your GPU for fast local transcription.",
          cuda: true,
        },
        {
          label: "$(cpu) CPU only (Lightweight)",
          description: "~9 MB download",
          detail: "Small download; runs on CPU without CUDA libraries.",
          cuda: false,
        },
        {
          label: "$(close) Cancel",
          detail: "Exit without installing or changing any settings.",
          cuda: undefined,
        },
      ], {
        title: `Install ${engineName} — Hardware acceleration`,
        placeHolder: "Choose CUDA GPU or CPU runtime (Escape to cancel)",
        ignoreFocusOut: true,
      });
      if (!hwChoice || hwChoice.cuda === undefined) return { status: "cancelled" };
      useCuda = hwChoice.cuda;
    }

    runtimeSpec = selectRuntimeAsset(platform, arch, useCuda);
    if (!runtimeSpec) {
      const fallbackPick = await vscode.window.showWarningMessage(
        `Entomatical does not have prebuilt ${engineName} binaries for ${platform}/${arch}.`,
        "Use Existing Folder…",
        "Open Speech Settings",
      );
      if (fallbackPick === "Use Existing Folder…") {
        await vscode.commands.executeCommand("entomatical.configureLocalSpeech", engine);
        return { status: "existing-folder" };
      }
      if (fallbackPick === "Open Speech Settings") {
        await vscode.commands.executeCommand("entomatical.speechSettings");
        return { status: "settings" };
      }
      return { status: "unsupported" };
    }
  }

  // Step 3: Explicit user consent before any download, disk write, or settings change
  const needsDownload = !hasRuntime || !modelAlreadyValid;
  const confirmLabel = needsDownload ? "Install" : "Configure";
  const planLines: string[] = [
    `Engine: ${engineName}`,
    `Model: ${selectedModel.label}`,
    `Install folder: ${installDir}`,
    "",
  ];
  if (hasRuntime) {
    planLines.push(`• Runtime: Already installed (${path.basename(existing.executable!)})`);
  } else if (runtimeSpec) {
    planLines.push(`• Download runtime (${runtimeSpec.hardwareLabel}, ${runtimeSpec.sizeLabel}) from github.com/ggml-org/whisper.cpp`);
  }
  if (modelAlreadyValid) {
    planLines.push(`• Model: Already downloaded (${selectedModel.filename})`);
  } else {
    const host = new URL(selectedModel.url).hostname;
    planLines.push(`• Download model (${selectedModel.sizeLabel}) from ${host}`);
  }
  planLines.push(`• Save Entomatical speech settings to use ${engineName}`);
  planLines.push("");
  planLines.push(needsDownload
    ? "Nothing will be downloaded unless you click Install. You can cancel during the download."
    : "No downloads are needed. Click Configure to update your speech settings.");

  const consent = await vscode.window.showInformationMessage(
    needsDownload
      ? `Install ${engineName} for dictation?`
      : `Use existing ${engineName} files for dictation?`,
    { modal: true, detail: planLines.join("\n") },
    confirmLabel,
    "No",
  );
  if (consent !== confirmLabel) return { status: "cancelled" };

  // Step 4: Automated install with cancellable progress notification
  let installedExe = existing.executable;
  try {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Installing ${engineName}`, cancellable: true },
      async (progress, token) => {
        const controller = new AbortController();
        const cancelSub = token.onCancellationRequested(() => controller.abort());
        let stagingDir: string | undefined;
        let archivePath: string | undefined;
        try {
          if (!hasRuntime && runtimeSpec) {
            progress.report({ message: "Finding latest whisper.cpp release…" });
            const resolved = await resolveRuntimeDownload(runtimeSpec, controller.signal, fetchFn);
            await fs.promises.mkdir(installDir, { recursive: true });
            archivePath = path.join(installDir, `download-${crypto.randomBytes(4).toString("hex")}-${resolved.assetName}`);
            await downloadFile(
              resolved.url,
              archivePath,
              controller.signal,
              (done, total) => {
                const pct = total ? ` (${Math.min(100, Math.round((done / total) * 100))}%)` : "";
                progress.report({ message: `Downloading runtime ${resolved.tag}: ${formatMb(done)}${total ? ` / ${formatMb(total)}` : ""}${pct}` });
              },
              fetchFn,
            );
            progress.report({ message: "Extracting runtime files…" });
            stagingDir = path.join(installDir, `bin.staging-${crypto.randomBytes(4).toString("hex")}`);
            await extractFn(archivePath, stagingDir, controller.signal);
            await ensureUnixExecutable(stagingDir);
            await replaceBinFolder(installDir, stagingDir);
            stagingDir = undefined;
            await fs.promises.rm(archivePath, { force: true }).catch(() => {});
            archivePath = undefined;
          }

          if (!modelAlreadyValid) {
            progress.report({ message: `Downloading ${selectedModel.filename}…` });
            await downloadFile(
              selectedModel.url,
              modelFile,
              controller.signal,
              (done, total) => {
                const denom = total ?? selectedModel.sizeBytes;
                const pct = denom ? ` (${Math.min(100, Math.round((done / denom) * 100))}%)` : "";
                progress.report({ message: `Downloading model: ${formatMb(done)} / ${formatMb(denom)}${pct}` });
              },
              fetchFn,
            );
            if (!modelHeaderValid(engine, modelFile)) {
              await fs.promises.rm(modelFile, { force: true }).catch(() => {});
              throw new Error(`The downloaded ${engineName} model file was invalid or corrupted. Please try again.`);
            }
          }

          progress.report({ message: "Verifying installation and saving settings…" });
          clearDiscoverCache(installDir);
          const verified = discoverWhisper(installDir, engine);
          if (!verified.executable) {
            throw new Error(`Could not find ${engine === "parakeet" ? "parakeet-cli" : "whisper-cli"} after extracting the runtime.`);
          }
          if (!verified.models.some((m) => m.path === modelFile)) {
            throw new Error(`Could not verify ${selectedModel.filename} in ${installDir}.`);
          }
          installedExe = verified.executable;

          const latestConfig = vscode.workspace.getConfiguration(PREFIX);
          if (engine === "parakeet") {
            await latestConfig.update("parakeetFolder", installDir, vscode.ConfigurationTarget.Global);
            await latestConfig.update("parakeetPath", installedExe, vscode.ConfigurationTarget.Global);
            await latestConfig.update("parakeetModelPath", modelFile, vscode.ConfigurationTarget.Global);
            await latestConfig.update("provider", "parakeet", vscode.ConfigurationTarget.Global);
          } else {
            await latestConfig.update("whisperFolder", installDir, vscode.ConfigurationTarget.Global);
            await latestConfig.update("whisperPath", installedExe, vscode.ConfigurationTarget.Global);
            await latestConfig.update("modelPath", modelFile, vscode.ConfigurationTarget.Global);
            await latestConfig.update("provider", "local", vscode.ConfigurationTarget.Global);
          }
        } finally {
          cancelSub.dispose();
          if (archivePath) await fs.promises.rm(archivePath, { force: true }).catch(() => {});
          if (stagingDir) await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
        }
      },
    );
  } catch (e) {
    const code = e && typeof e === "object" && "code" in e ? (e as { code?: string }).code : undefined;
    if ((e instanceof Error && (e.name === "AbortError" || /abort/i.test(e.message))) || code === "ABORT_ERR") {
      void vscode.window.showInformationMessage(`Entomatical: ${engineName} installation cancelled.`);
      return { status: "cancelled" };
    }
    void vscode.window.showErrorMessage(`Entomatical: ${engineName} installation failed. ${errMsg(e)}`);
    throw e;
  }

  const arecordMissing = platform === "linux" && !(options.hasArecord ?? (() => hasCommandOnPath("arecord")))();
  const readyNote = arecordMissing
    ? `Entomatical: ${engineName} is installed and configured. Install alsa-utils (arecord) on Linux before clicking Dictate.`
    : `Entomatical: ${engineName} is installed and ready. Click Dictate to start speaking.`;
  void vscode.window.showInformationMessage(readyNote);

  return {
    status: "installed",
    engine,
    installDir,
    executable: installedExe!,
    modelPath: modelFile,
  };
}
