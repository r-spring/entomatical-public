import * as fs from "fs";
import * as path from "path";
import { runSpeechFile } from "./speech-process";
import { errMsg } from "./util";
import type { SpeechOptions } from "./voice";

export interface ParakeetControls { threads?: number; useGpu?: boolean; gpuDevice?: number; printSegments?: boolean; quiet?: boolean }

const SPEECH_ENV_EXACT = new Set([
  "PATH", "PATHEXT", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TZ", "TERM",
  "TMPDIR", "TMP", "TEMP",
  "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME",
  "DISPLAY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS",
  "PULSE_SERVER", "PULSE_COOKIE", "PULSE_LATENCY_MSEC", "PIPEWIRE_REMOTE", "PIPEWIRE_RUNTIME_DIR",
  "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH", "DYLD_FALLBACK_LIBRARY_PATH", "__CF_USER_TEXT_ENCODING",
  "SYSTEMROOT", "WINDIR", "COMSPEC", "OS", "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE", "PROCESSOR_IDENTIFIER", "PROCESSOR_LEVEL", "PROCESSOR_REVISION",
  "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA",
  "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "COMMONPROGRAMFILES", "COMMONPROGRAMFILES(X86)",
  "CUDA_PATH", "CUDA_VISIBLE_DEVICES", "HIP_VISIBLE_DEVICES", "ROCR_VISIBLE_DEVICES",
]);
const SPEECH_ENV_PREFIX = /^(?:LC_|ALSA_|GGML_|VK_|VULKAN_|OMP_|OPENBLAS_|PARAKEET_|WHISPER_|CUDA_PATH_)/i;
const SPEECH_ENV_SECRET = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|AUTH|CREDENTIAL|COOKIE)$/i;

/**
 * Isolated child environment for local speech executables (INT-16): preserves OS/runtime/library/audio/GPU variables
 * while excluding unrelated provider and board credentials.
 * Linux: prepends the executable's own folder to LD_LIBRARY_PATH, because a moved or renamed install keeps a stale RUNPATH.
 */
export function speechEnv(executable?: string, sourceEnv: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(sourceEnv)) {
    if (v !== undefined && (SPEECH_ENV_EXACT.has(k.toUpperCase()) || (SPEECH_ENV_PREFIX.test(k) && !SPEECH_ENV_SECRET.test(k)))) env[k] = v;
  }
  if (platform === "linux" && executable && path.isAbsolute(executable)) env.LD_LIBRARY_PATH = [path.dirname(executable), env.LD_LIBRARY_PATH].filter(Boolean).join(":");
  return env;
}
let lastDetails = "No Parakeet transcription has run in this window yet.";
let running = false;
export const parakeetDetails = () => lastDetails;

/** Only supported, typed switches; never accept a free-form shell or argument string. */
export function validateParakeetControls(options: SpeechOptions): void {
  const p = options.parakeet ?? {};
  if (p.threads !== undefined && (!Number.isSafeInteger(p.threads) || p.threads < 1)) throw new Error("Parakeet threads must be a positive integer.");
  if (p.gpuDevice !== undefined && (!Number.isSafeInteger(p.gpuDevice) || p.gpuDevice < 0)) throw new Error("Parakeet GPU device must be a nonnegative integer.");
  for (const name of ["useGpu", "printSegments", "quiet"] as const) if (p[name] !== undefined && typeof p[name] !== "boolean") throw new Error(`Invalid Parakeet ${name} setting.`);
}

export function parakeetArgs(options: SpeechOptions, files: string[], outputPrefix?: string): string[] {
  validateParakeetControls(options);
  const p = options.parakeet ?? {}, args = ["-m", options.modelPath!, "-t", String(p.threads ?? 4), "-dev", String(p.gpuDevice ?? 0)];
  if (p.useGpu === false) args.push("-ng");
  if (p.printSegments) args.push("-ps");
  if (p.quiet) args.push("-np");
  if (outputPrefix) {
    if (files.length !== 1 || !path.isAbsolute(outputPrefix)) throw new Error("Parakeet text export needs one input and an absolute output prefix.");
    args.push("-otxt", "-of", outputPrefix);
  }
  for (const file of files) {
    let isFile = false;
    if (path.isAbsolute(file)) try { isFile = fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true; } catch {}
    if (!isFile) throw new Error("Choose existing local audio files for Parakeet.");
    args.push("-f", file);
  }
  if (!files.length) throw new Error("Choose at least one audio file for Parakeet.");
  return args;
}

export async function runParakeet(options: SpeechOptions, files: string[], signal: AbortSignal, outputPrefix?: string) {
  const args = parakeetArgs(options, files, outputPrefix);
  signal.throwIfAborted();
  if (running) throw new Error("Parakeet is already transcribing. Stop or wait for the current recording first.");
  running = true;
  const started = Date.now();
  lastDetails = "Parakeet is transcribing…";
  let result: { stdout: string; stderr: string };
  try {
    result = await runSpeechFile(options.executable!, args, speechEnv(options.executable!), signal);
  } catch (e) {
    if (e && typeof e === "object" && "stderr" in e) {
      const f = e as { stderr?: string; stdout?: string };
      lastDetails = `Parakeet failed after ${Date.now() - started} ms.\n\n${f.stderr ?? ""}\n${f.stdout ?? ""}`;
    } else if (signal.aborted) {
      lastDetails = `Parakeet was cancelled after ${Date.now() - started} ms.`;
    } else {
      lastDetails = `Parakeet failed after ${Date.now() - started} ms.\n\n${errMsg(e)}`;
    }
    if (signal.aborted) throw e;
    throw new Error("Parakeet transcription failed. Check the model, audio and GPU settings, or open Parakeet details.");
  } finally { running = false; }
  lastDetails = `Parakeet completed in ${Date.now() - started} ms.\n\n${result.stderr}\nTranscript:\n${result.stdout}`;
  if (/^error:/mi.test(result.stderr)) throw new Error("Parakeet failed to process every selected file. Open Parakeet details for the result.");
  return result;
}
