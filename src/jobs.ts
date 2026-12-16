import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { spawn, execFile, execFileSync } from "child_process";
import { writeFileAtomic } from "./sessions";
import { programPath } from "./program";
import { tryOr } from "./util";

export interface Receipt {
  status: "running" | "complete" | "error"; pid?: number; heartbeat?: number; error?: string; checksPassed?: boolean;
  commands?: string[]; bootTime?: number; failure?: CheckFailure; revision?: string; ruleId?: string; phase?: "task" | "delivery"; at?: string;
}

/** The acceptance check that failed: its command and exit code, the log lines that name the failure, the end of its output, its log. */
export interface CheckFailure { command: string; exitCode: number | null; lines: string[]; tail: string; log: string }

export const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, "utf8"));
export const saveJson = (file: string, value: unknown) => { fs.mkdirSync(path.dirname(file), { recursive: true }); writeFileAtomic(file, JSON.stringify(value, null, 2), true); };

/**
 * The repository's tracked files, cached for 30 seconds per repository and bounded by a 10-second timeout: every Refine and
 * Review used to run git ls-files synchronously on the extension host (F59-8 in session 3482f4's review). Throws when git cannot list.
 */
const TRACKED_TTL_MS = 30_000, TRACKED_MAX_ENTRIES = 8;
const tracked = new Map<string, { at: number; files?: string[]; error?: Error; timer: ReturnType<typeof setTimeout> }>();
const trackedInFlight = new Map<string, Promise<string[]>>();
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
const LS_FILES_OPTS = { encoding: "utf8" as const, maxBuffer: 16 * 1024 * 1024, windowsHide: true, timeout: 10_000 };
const lsFilesOpts = (cwd: string) => ({ ...LS_FILES_OPTS, cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" } });
function cachedTracked(repo: string): { files?: string[]; error?: Error } | undefined {
  const hit = tracked.get(repo);
  if (!hit || Date.now() - hit.at >= TRACKED_TTL_MS) { if (hit) deleteTracked(repo); return undefined; }
  tracked.delete(repo); tracked.set(repo, hit);
  return hit;
}
function trackedFiles(repo: string): string[] {
  const hit = cachedTracked(repo);
  if (hit) { if (hit.error) throw hit.error; return hit.files!; }
  try {
    const files = execFileSync(programPath("git"), ["ls-files", "-z"], { ...lsFilesOpts(repo), stdio: ["ignore", "pipe", "pipe"] }).split("\0").filter(Boolean);
    setTracked(repo, { at: Date.now(), files });
    return files;
  } catch (e) { const error = e instanceof Error ? e : new Error(String(e)); setTracked(repo, { at: Date.now(), error }); throw error; }
}
/** Non-blocking async `git ls-files -z` sharing the 30-second cache and deduplicating concurrent in-flight probes. */
function trackedFilesAsync(repo: string): Promise<string[]> {
  const hit = cachedTracked(repo);
  if (hit) return hit.error ? Promise.reject(hit.error) : Promise.resolve(hit.files!);
  const existing = trackedInFlight.get(repo);
  if (existing) return existing;
  const p = new Promise<string[]>((resolve, reject) => {
    execFile(programPath("git"), ["ls-files", "-z"], lsFilesOpts(repo), (err, stdout) => {
      if (err) { const error = err instanceof Error ? err : new Error(String(err)); setTracked(repo, { at: Date.now(), error }); reject(error); }
      else { const files = stdout.split("\0").filter(Boolean); setTracked(repo, { at: Date.now(), files }); resolve(files); }
    });
  }).finally(() => trackedInFlight.delete(repo));
  trackedInFlight.set(repo, p);
  return p;
}
const readScripts = (raw: string) => tryOr(() => Object.keys(JSON.parse(raw).scripts || {}), [] as string[]);
export async function projectInventoryAsync(repo: string): Promise<{ files: string[]; scripts: string[] } | undefined> {
  try {
    const [files, pkgRaw] = await Promise.all([trackedFilesAsync(repo), fs.promises.readFile(path.join(repo, "package.json"), "utf8").catch(() => "")]);
    return { files, scripts: pkgRaw ? readScripts(pkgRaw) : [] };
  } catch { return undefined; }
}
function buildProjectContext(files: string[] | undefined, pkg: any): Record<string, unknown> {
  const context: Record<string, unknown> = {};
  if (files) {
    const extensions: Record<string, number> = {};
    for (const file of files) { const ext = path.extname(file) || "[no extension]"; extensions[ext] = (extensions[ext] || 0) + 1; }
    Object.assign(context, { trackedFiles: files.length, fileTypes: extensions, rootEntries: files.filter(f => !f.includes("/")).slice(0, 80) });
  } else context.repositoryInventory = "unavailable";
  if (pkg) context.package = { name: pkg.name, scripts: pkg.scripts, dependencies: Object.keys(pkg.dependencies || {}), devDependencies: Object.keys(pkg.devDependencies || {}) };
  return context;
}
export const projectContext = (repo: string) => buildProjectContext(tryOr(() => trackedFiles(repo), undefined), tryOr(() => readJson<any>(path.join(repo, "package.json")), undefined));
export async function projectContextAsync(repo: string): Promise<Record<string, unknown>> {
  const [files, pkgRaw] = await Promise.all([trackedFilesAsync(repo).catch(() => undefined), fs.promises.readFile(path.join(repo, "package.json"), "utf8").catch(() => "")]);
  return buildProjectContext(files, pkgRaw ? tryOr(() => JSON.parse(pkgRaw), undefined) : undefined);
}

export function startWorker(input: string, env: Record<string, string> = {}) {
  const dir = path.dirname(input);
  const child = spawn(process.execPath, [path.join(__dirname, "worker.js"), input], {
    cwd: dir, detached: true, stdio: "ignore", windowsHide: true, env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: "1" },
  });
  saveJson(path.join(dir, "launch.json"), { status: "running", pid: child.pid, heartbeat: Date.now(), bootTime: Date.now() - os.uptime() * 1000 });
  child.once("error", e => saveJson(path.join(dir, "receipt.json"), { status: "error", error: e.message }));
  child.unref();
}

export { alive } from "./sessions";

const lockSleepBuf = new Int32Array(new SharedArrayBuffer(4));

export function withLock<T>(file: string, fn: () => T): T {
  const lock = `${file}.lock`, reap = `${lock}.reap`, token = `${process.pid}:${crypto.randomBytes(6).toString("hex")}\n`;
  const start = Date.now(), hardUntil = start + 45_000;
  let stallUntil = start + 5_000, lastStamp = "";
  for (;;) {
    let writeCode: string | undefined;
    try { fs.writeFileSync(lock, token, { flag: "wx" }); break; } catch (e) {
      writeCode = (e as NodeJS.ErrnoException).code;
      if (writeCode !== "EEXIST" && !(process.platform === "win32" && (writeCode === "EPERM" || writeCode === "EBUSY"))) throw e;
    }
    let st: fs.BigIntStats;
    try { st = fs.statSync(lock, { bigint: true }); }
    catch {
      const now = Date.now();
      if (writeCode === "EEXIST") stallUntil = Math.min(hardUntil, now + 5_000);
      if (now > stallUntil || now > hardUntil) throw new Error(`${file} is being saved by another window; try again.`);
      Atomics.wait(lockSleepBuf, 0, 0, 2 + Math.floor(Math.random() * 6));
      continue;
    }
    const stamp = `${st.dev}:${st.ino}:${st.mtimeNs}:${st.ctimeNs}`;
    if (stamp !== lastStamp) { lastStamp = stamp; stallUntil = Math.min(hardUntil, Date.now() + 5_000); }
    const now = Date.now();
    if (now - Number(st.mtimeNs / 1_000_000n) > 10_000) {
      let reaping = false;
      try { fs.writeFileSync(reap, token, { flag: "wx" }); reaping = true; }
      catch { try { const rst = fs.statSync(reap, { bigint: true }); if (Date.now() - Number(rst.mtimeNs / 1_000_000n) > 10_000) fs.rmSync(reap, { force: true }); } catch {} }
      if (reaping) {
        try {
          const st2 = fs.statSync(lock, { bigint: true });
          if (Date.now() - Number(st2.mtimeNs / 1_000_000n) > 10_000) { fs.rmSync(lock, { force: true }); lastStamp = ""; stallUntil = Math.min(hardUntil, Date.now() + 5_000); continue; }
        } catch {} finally { try { fs.rmSync(reap, { force: true }); } catch {} }
      }
    }
    if (now > stallUntil || now > hardUntil) throw new Error(`${file} is being saved by another window; try again.`);
    Atomics.wait(lockSleepBuf, 0, 0, 2 + Math.floor(Math.random() * 6));
  }
  try { return fn(); } finally {
    for (let i = 0; i < 5; i++) {
      try { if (fs.readFileSync(lock, "utf8") === token) fs.rmSync(lock, { force: true, maxRetries: 5, retryDelay: 20 }); break; }
      catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && process.platform === "win32" && (code === "EBUSY" || code === "EPERM") && i < 4) Atomics.wait(lockSleepBuf, 0, 0, 10);
        else break;
      }
    }
  }
}
