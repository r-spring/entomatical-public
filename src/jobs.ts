import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { spawn, execFileSync } from "child_process";
import { writeFileAtomic } from "./sessions";
import { programPath } from "./program";

export interface Receipt {
  status: "running" | "complete" | "error";
  pid?: number; heartbeat?: number; error?: string;
  checksPassed?: boolean;
  commands?: string[];
  bootTime?: number;
  failure?: CheckFailure;
  revision?: string;
  ruleId?: string;
  phase?: "task" | "delivery";
  at?: string;
}

/** The acceptance check that failed: its command and exit code, the log lines that name the failure, the end of its output, its log. */
export interface CheckFailure { command: string; exitCode: number | null; lines: string[]; tail: string; log: string }

export const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, "utf8"));
export const saveJson = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, JSON.stringify(value, null, 2), true);
};

/**
 * The repository's tracked files, cached for 30 seconds per repository and bounded by a 10-second timeout: every Refine and
 * Review used to run git ls-files synchronously on the extension host (F59-8 in session 3482f4's review). Throws when git cannot list.
 */
const TRACKED_TTL_MS = 30_000, TRACKED_MAX_ENTRIES = 8;
const tracked = new Map<string, { at: number; files?: string[]; error?: Error; timer: ReturnType<typeof setTimeout> }>();
function deleteTracked(repo: string) {
  const prev = tracked.get(repo);
  if (prev) { clearTimeout(prev.timer); tracked.delete(repo); }
}
function setTracked(repo: string, entry: { at: number; files?: string[]; error?: Error }) {
  const now = Date.now();
  for (const [k, v] of tracked) if (now - v.at >= TRACKED_TTL_MS) deleteTracked(k);
  deleteTracked(repo);
  while (tracked.size >= TRACKED_MAX_ENTRIES) {
    const oldest = tracked.keys().next().value;
    if (oldest === undefined) break;
    deleteTracked(oldest);
  }
  const timer = setTimeout(() => {
    const cur = tracked.get(repo);
    if (cur?.timer === timer) tracked.delete(repo);
  }, TRACKED_TTL_MS);
  timer.unref?.();
  tracked.set(repo, { ...entry, timer });
}
function trackedFiles(repo: string): string[] {
  const hit = tracked.get(repo);
  // A failure is cached for the same 30 seconds, so a folder git cannot list does not run it on every call (item 5, second review).
  if (hit && Date.now() - hit.at < TRACKED_TTL_MS) {
    tracked.delete(repo); tracked.set(repo, hit);
    if (hit.error) throw hit.error;
    return hit.files!;
  }
  if (hit) deleteTracked(repo);
  try {
    const files = execFileSync(programPath("git"), ["ls-files", "-z"], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024, windowsHide: true, timeout: 10_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" } })
      .split("\0").filter(Boolean);
    setTracked(repo, { at: Date.now(), files });
    return files;
  } catch (e) { const error = e instanceof Error ? e : new Error(String(e)); setTracked(repo, { at: Date.now(), error }); throw error; }
}
/** Tracked files and package.json script names, for the advisory prompt lint (src/prompt-lint.ts). Undefined when git cannot list. */
export function projectInventory(repo: string): { files: string[]; scripts: string[] } | undefined {
  try {
    let scripts: string[] = [];
    try { scripts = Object.keys(readJson<any>(path.join(repo, "package.json")).scripts || {}); } catch { /* not every project uses Node */ }
    return { files: trackedFiles(repo), scripts };
  } catch { return undefined; }
}

export function projectContext(repo: string) {
  const context: Record<string, unknown> = {};
  try {
    const files = trackedFiles(repo);
    const extensions: Record<string, number> = {};
    for (const file of files) { const ext = path.extname(file) || "[no extension]"; extensions[ext] = (extensions[ext] || 0) + 1; }
    context.trackedFiles = files.length; context.fileTypes = extensions;
    context.rootEntries = files.filter(f => !f.includes("/")).slice(0, 80);
  } catch { context.repositoryInventory = "unavailable"; }
  try {
    const pkg = readJson<any>(path.join(repo, "package.json"));
    context.package = { name: pkg.name, scripts: pkg.scripts, dependencies: Object.keys(pkg.dependencies || {}), devDependencies: Object.keys(pkg.devDependencies || {}) };
  } catch { /* not every project uses Node */ }
  return context;
}

/** Runs a job file (acceptance checks) in a detached worker that writes receipt.json beside it. */
export function startWorker(input: string, env: Record<string, string> = {}) {
  const dir = path.dirname(input);
  // Parent and child write different files: a fast completion cannot be overwritten by its launch record.
  const child = spawn(process.execPath, [path.join(__dirname, "worker.js"), input], {
    cwd: dir, detached: true, stdio: "ignore", windowsHide: true,
    env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: "1" }, // env: the card's temporary folder in the workspace (workspace.ts)
  });
  saveJson(path.join(dir, "launch.json"), { status: "running", pid: child.pid, heartbeat: Date.now(), bootTime: Date.now() - os.uptime() * 1000 });
  child.once("error", e => saveJson(path.join(dir, "receipt.json"), { status: "error", error: e.message }));
  child.unref();
}

/** A process is running (EPERM: it is, under another user). The one check, in sessions.ts; kept here for older importers. */
export { alive } from "./sessions";

const lockSleepBuf = new Int32Array(new SharedArrayBuffer(4));

/** Runs fn while holding `<file>.lock` (created exclusively), so a read, change and write of file by two windows cannot interleave. */
export function withLock<T>(file: string, fn: () => T): T {
  const lock = `${file}.lock`, reap = `${lock}.reap`;
  const token = `${process.pid}:${crypto.randomBytes(6).toString("hex")}\n`;
  const start = Date.now(), hardUntil = start + 25_000;
  let stallUntil = start + 5_000, lastStamp = "";
  for (;;) {
    try { fs.writeFileSync(lock, token, { flag: "wx" }); break; } catch (e) {
      // Windows answers EPERM or EBUSY, not EEXIST, while the holder is deleting or releasing the lock: the name stays taken until the
      // delete completes (18 November 2026: "three processes saving at once" failed there). It is held, so wait like any other.
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && !(process.platform === "win32" && (code === "EPERM" || code === "EBUSY"))) throw e;
    }
    let st: fs.BigIntStats;
    try { st = fs.statSync(lock, { bigint: true }); }
    catch {
      // Gone meanwhile: reset stall deadline and take the lock immediately without sleeping.
      stallUntil = Math.min(hardUntil, Date.now() + 5_000);
      continue;
    }
    const stamp = `${st.dev}:${st.ino}:${st.mtimeNs}:${st.ctimeNs}`;
    if (stamp !== lastStamp) {
      lastStamp = stamp;
      stallUntil = Math.min(hardUntil, Date.now() + 5_000);
    }
    // shortcut: a lock older than 10 s is taken as left by a crashed window (a save takes milliseconds); reap under a separate lock.
    const now = Date.now(), mtimeMs = Number(st.mtimeNs / 1_000_000n);
    if (now - mtimeMs > 10_000) {
      let reaping = false;
      try { fs.writeFileSync(reap, token, { flag: "wx" }); reaping = true; }
      catch {
        try {
          const rst = fs.statSync(reap, { bigint: true });
          if (Date.now() - Number(rst.mtimeNs / 1_000_000n) > 10_000) fs.rmSync(reap, { force: true });
        } catch { /* gone */ }
      }
      if (reaping) {
        try {
          const st2 = fs.statSync(lock, { bigint: true });
          if (Date.now() - Number(st2.mtimeNs / 1_000_000n) > 10_000) {
            fs.rmSync(lock, { force: true });
            lastStamp = "";
            stallUntil = Math.min(hardUntil, Date.now() + 5_000);
            continue;
          }
        } catch { /* gone meanwhile */ }
        finally { try { fs.rmSync(reap, { force: true }); } catch { /* ignore */ } }
      }
    }
    if (now > stallUntil || now > hardUntil) throw new Error(`${file} is being saved by another window; try again.`);
    // Short jittered backoff avoids lock starvation when multiple processes save back-to-back under load.
    Atomics.wait(lockSleepBuf, 0, 0, 2 + Math.floor(Math.random() * 6));
  }
  try { return fn(); } finally {
    for (let i = 0; i < 5; i++) {
      try {
        if (fs.readFileSync(lock, "utf8") === token) fs.rmSync(lock, { force: true, maxRetries: 5, retryDelay: 20 });
        break;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ENOENT") break;
        if (process.platform === "win32" && (code === "EBUSY" || code === "EPERM") && i < 4) Atomics.wait(lockSleepBuf, 0, 0, 10);
        else break;
      }
    }
  }
}
