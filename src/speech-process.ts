import { ChildProcess, execFile } from "child_process";
import { promisify } from "util";
import { programPath } from "./program";

export function trackSpeechChild(child: ChildProcess) {
  let settled = false, terminating = false, escalation: NodeJS.Timeout | undefined, exitGrace: NodeJS.Timeout | undefined;
  const closed = new Promise<void>(resolve => {
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(escalation);
      clearTimeout(exitGrace);
      resolve();
    };
    const onExit = () => {
      if (settled || exitGrace) return;
      clearTimeout(escalation);
      exitGrace = setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); finish(); }, 1500);
      exitGrace.unref?.();
    };
    child.once("close", finish);
    child.once("exit", onExit);
    if (child.exitCode !== null || child.signalCode !== null) onExit();
    child.on("error", () => { if (!child.pid) finish(); });
  });
  const running = () => !settled && child.pid && child.exitCode === null && child.signalCode === null;
  const terminate = () => {
    if (terminating || settled) return;
    terminating = true;
    const signal = () => {
      if (!running()) return;
      escalation = setTimeout(() => { if (running()) child.kill("SIGKILL"); }, 2000);
      escalation.unref?.();
      child.kill("SIGTERM");
    };
    if (child.pid) signal();
    else child.once("spawn", signal);
  };
  return { closed, terminate };
}

export const DEFAULT_SPEECH_TIMEOUT_MS = 120_000;
export const BATCH_SPEECH_TIMEOUT_MS = 10 * 60_000;
const signalTimeouts = new WeakMap<AbortSignal, number>();

export function setSpeechSignalTimeout(signal: AbortSignal, timeoutMs: number): void {
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) signalTimeouts.set(signal, timeoutMs);
}

export async function runSpeechFile(exe: string, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal, cwd?: string, timeoutMs?: number) {
  signal.throwIfAborted();
  const req = timeoutMs ?? signalTimeouts.get(signal) ?? DEFAULT_SPEECH_TIMEOUT_MS;
  const limitMs = Number.isFinite(req) && req > 0 ? req : DEFAULT_SPEECH_TIMEOUT_MS;
  const result = promisify(execFile)(programPath(exe, env), args, { env, cwd, windowsHide: true, encoding: "utf8", maxBuffer: 1024 * 1024 });
  const child = trackSpeechChild(result.child);
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; child.terminate(); }, limitMs);
  timeout.unref?.();
  signal.addEventListener("abort", child.terminate, { once: true });
  const timeoutError = () => new Error(`Local transcription timed out after ${limitMs >= 1000 ? `${Math.round(limitMs / 1000)} s` : `${limitMs} ms`}.`);
  try {
    const output = await result;
    signal.throwIfAborted();
    if (timedOut) throw timeoutError();
    return output;
  } catch (e) {
    if (timedOut && !signal.aborted) throw timeoutError();
    throw e;
  } finally {
    if (timeout) clearTimeout(timeout);
    signal.removeEventListener("abort", child.terminate);
    await child.closed;
  }
}
