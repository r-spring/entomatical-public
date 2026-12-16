import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";

/** Formats any thrown value into a concise error message. */
export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Runs `fn`, returning `fallback` if it throws. */
export function tryOr<T>(fn: () => T, fallback: T): T {
  try { return fn(); } catch { return fallback; }
}

/** Reads and parses JSON from `file`, returning `fallback` on missing or invalid files. */
export function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; } catch { return fallback; }
}

const renameSleepBuf = new Int32Array(new SharedArrayBuffer(4));

/** Renames `tmp` over `file`, retrying briefly on transient Windows antivirus locks (`EPERM`/`EBUSY`/`EACCES`). */
export function renameSyncRetry(tmp: string, file: string): void {
  for (let attempt = 1; ; attempt++) {
    try { fs.renameSync(tmp, file); return; } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 4 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw err;
      Atomics.wait(renameSleepBuf, 0, 0, 50 * attempt);
    }
  }
}

/** Atomically writes `data` as JSON to `file`, creating parent directories as needed. */
export function writeJsonAtomic(file: string, data: unknown, indent?: number): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const body = indent !== undefined ? JSON.stringify(data, null, indent) : JSON.stringify(data);
  try {
    fs.writeFileSync(tmp, body, "utf8");
    renameSyncRetry(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best-effort cleanup */ }
    throw e;
  }
}

/** Memoized lazy loader for cold/on-demand modules. */
export function lazy<T>(load: () => T): () => T {
  let mod: T | undefined;
  return () => (mod ??= load());
}

/** Canonical JSON with UTF-16 sorted object keys, omitting `undefined` properties. */
export const canonicalJson = (v: unknown): string => Array.isArray(v) ? `[${v.map(canonicalJson).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(",")}}`
  : JSON.stringify(v);

/** Stat-stamped bounded cache for validated JSON stores (skips files <100 ms old to avoid stale same-tick edits). */
export function createStatJsonCache<T>(parse: (raw: string, file: string) => T, empty: () => T, max = 32) {
  const cache = new Map<string, { stamp: string; value: T }>();
  return {
    read(file: string): T {
      let stamp: string | undefined, cacheable = false;
      try {
        const st = fs.statSync(file, { bigint: true });
        stamp = `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
        cacheable = Math.abs(Date.now() - Number(st.mtimeNs / 1_000_000n)) >= 100;
        const hit = cache.get(file);
        if (hit && hit.stamp === stamp && cacheable) return structuredClone(hit.value);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") { cache.delete(file); return empty(); }
      }
      let raw: string;
      try { raw = fs.readFileSync(file, "utf8"); } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") { cache.delete(file); return empty(); }
        throw e;
      }
      const parsed = parse(raw, file);
      if (stamp && cacheable) {
        if (cache.size >= max) cache.delete(cache.keys().next().value!);
        cache.set(file, { stamp, value: structuredClone(parsed) });
      }
      return parsed;
    },
    delete(file: string): void { cache.delete(file); },
  };
}

/** Computes a SHA-256 hex digest from an open file descriptor in 1 MiB chunks. */
export function sha256Fd(fd: number): string {
  const hash = crypto.createHash("sha256"), buf = Buffer.allocUnsafe(1024 * 1024);
  for (let n = fs.readSync(fd, buf, 0, buf.length, null); n > 0; n = fs.readSync(fd, buf, 0, buf.length, null)) hash.update(n === buf.length ? buf : buf.subarray(0, n));
  return hash.digest("hex");
}

/** Computes a file's SHA-256 hex digest in 1 MiB chunks. */
export function sha256File(file: string): string {
  const fd = fs.openSync(file, "r");
  try { return sha256Fd(fd); } finally { fs.closeSync(fd); }
}
