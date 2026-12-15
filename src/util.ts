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

/** Atomically writes `data` as JSON to `file`, creating parent directories as needed. */
export function writeJsonAtomic(file: string, data: unknown, indent?: number): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const body = indent !== undefined ? JSON.stringify(data, null, indent) : JSON.stringify(data);
  try {
    fs.writeFileSync(tmp, body, "utf8");
    fs.renameSync(tmp, file);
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

/** Incrementally reads complete JSONL lines from `file` starting at byte `offset`, returning the next byte offset. */
export function tailJsonl<T = unknown>(
  file: string,
  offset: number,
  onLine: (item: T) => void,
  throwOnMissing = false,
  opts?: { maxLineBytes?: number; lineFilter?: (line: string) => boolean },
): number {
  let fd: number | undefined;
  let start = offset;
  try {
    fd = fs.openSync(file, "r");
    const st = fs.fstatSync(fd);
    start = offset > st.size ? 0 : offset;
    if (st.size <= start) return start;
    const maxLine = opts?.maxLineBytes ?? 0;
    const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, Math.max(1, st.size - start)));
    let pos = start, lineStart = start, skipping = false, fragBytes = 0;
    let frags: Buffer[] = [];
    while (pos < st.size) {
      const n = fs.readSync(fd, chunk, 0, Math.min(chunk.length, st.size - pos), pos);
      if (n <= 0) break;
      const chunkStart = pos;
      pos += n;
      const slice = chunk.subarray(0, n);
      let s = 0;
      for (let nl = slice.indexOf(10); nl >= 0; nl = slice.indexOf(10, s)) {
        const piece = slice.subarray(s, nl);
        s = nl + 1;
        lineStart = chunkStart + s;
        if (skipping) { skipping = false; continue; }
        let rec: Buffer;
        if (frags.length) {
          frags.push(piece);
          rec = Buffer.concat(frags);
          frags = [];
          fragBytes = 0;
        } else {
          rec = piece;
        }
        if (maxLine > 0 && rec.length > maxLine) continue;
        const t = rec.toString("utf8").trim();
        if (!t || (opts?.lineFilter && !opts.lineFilter(t))) continue;
        try { onLine(JSON.parse(t) as T); } catch { /* skip malformed JSONL line */ }
      }
      if (s < n && !skipping) {
        const rem = slice.subarray(s);
        if (maxLine > 0 && fragBytes + rem.length > maxLine) {
          frags = [];
          fragBytes = 0;
          skipping = true;
        } else {
          frags.push(Buffer.from(rem));
          fragBytes += rem.length;
        }
      }
    }
    return skipping ? pos : lineStart;
  } catch (e) {
    if (throwOnMissing && (e as NodeJS.ErrnoException)?.code === "ENOENT") throw e;
    return (e as NodeJS.ErrnoException)?.code === "ENOENT" ? 0 : start;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
