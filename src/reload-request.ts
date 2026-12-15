import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { tryOr } from "./util";

// F84 (the user, 4 November 2026): a session or a terminal can reload every VS Code window on the machine while the user is away.
const RELOAD_FILE = path.join(os.homedir(), ".entomatical", "reload-request.json");
const MAX_RELOAD_BYTES = 4096;

/** True when the file's request was made after this window started. */
export function wantsReload(text: string, startedAt: number): boolean {
  return tryOr(() => {
    const at = JSON.parse(text)?.at;
    return typeof at === "number" && at > startedAt && at <= Date.now() + 60_000;
  }, false);
}

/** Polls the request file (avoids inotify exhaustion and fs.watchFile's async baseline, linux, 6 November 2026) and calls reload once. */
export function watchReloadRequests(startedAt: number, reload: () => void, file = RELOAD_FILE, interval = 2000, staggerMs = 0): { dispose(): void } {
  let done = false, timer: ReturnType<typeof setInterval> | undefined, delayTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSig = "";
  const stop = () => {
    done = true;
    if (timer !== undefined) { clearInterval(timer); timer = undefined; }
    if (delayTimer !== undefined) { clearTimeout(delayTimer); delayTimer = undefined; }
  };
  const check = () => {
    if (done) return;
    let stat: fs.Stats;
    try { stat = fs.statSync(file); } catch { lastSig = ""; return; }
    const sig = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
    if (sig === lastSig) return;
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_RELOAD_BYTES) { lastSig = sig; return; }
    let text: string;
    try { text = fs.readFileSync(file, "utf8"); } catch { return; }
    lastSig = sig;
    if (!wantsReload(text, startedAt)) return;
    done = true;
    if (timer !== undefined) { clearInterval(timer); timer = undefined; }
    const delay = staggerMs > 0 ? Math.floor(Math.random() * staggerMs) : 0;
    if (delay > 0) {
      delayTimer = setTimeout(() => { delayTimer = undefined; reload(); }, delay);
      delayTimer.unref?.();
    } else reload();
  };
  check();
  if (done) return { dispose: stop };
  timer = setInterval(check, interval);
  timer.unref?.();
  return { dispose: stop };
}
