/**
 * Grok and Antigravity sign-in identity (F93), read only from files each CLI writes for itself, and the node:sqlite loader acpSessions.ts
 * uses. Their token counts were removed on 4 December 2026 with the rest of the token counting.
 *
 * Grok (CLI 1.0.70): <GROK_HOME>/auth.json holds the signed-in email.
 * Antigravity (agy 1.5.2): the signed-in email is agy's "applyAuthResult: email=" log line; the token itself is in the OS keyring.
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const CACHE_LIMIT = 512;
function lruGet<K, V>(map: Map<K, V>, key: K): V | undefined {
  const v = map.get(key);
  if (v !== undefined) { map.delete(key); map.set(key, v); }
  return v;
}
function lruSet<K, V>(map: Map<K, V>, key: K, value: V, limit = CACHE_LIMIT): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value!);
}

const object = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);

/** Same folder on this OS: Windows paths compare without case and with either slash. */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => { const r = path.resolve(p).replace(/[\\/]+$/, ""); return process.platform === "win32" ? r.replace(/\//g, "\\").toLowerCase() : r; };
  return norm(a) === norm(b);
}

// ---- Grok ----

/** Signed-in state and email of one Grok home. The token in auth.json is never returned or kept. */
export function grokSignIn(home: string): { signedIn: boolean; email?: string } {
  let j: unknown;
  try { j = JSON.parse(fs.readFileSync(path.join(home, "auth.json"), "utf8")); } catch { return { signedIn: false }; }
  if (!object(j)) return { signedIn: false };
  for (const entry of Object.values(j)) {
    if (!object(entry)) continue;
    const has = (k: string) => typeof entry[k] === "string" && entry[k].length > 0;
    if (has("key") || has("refresh_token")) return { signedIn: true, email: has("email") ? entry.email : undefined };
  }
  return { signedIn: false };
}

// ---- Antigravity ----

export const AGY_DIR = path.join(os.homedir(), ".gemini", "antigravity-cli");

let sqliteModule: any;
/** node:sqlite ships with the Node inside VS Code 1.10x and VSCodium (Node 24.21 there on 6 November 2026); older hosts have none. */
export function sqlite(): any {
  if (sqliteModule === undefined) { try { sqliteModule = require("node:sqlite"); } catch { sqliteModule = null; } }
  return sqliteModule;
}
const signInLogs = new Map<string, { key: string; email: string | null }>();
const SIGN_IN_CHUNK = 64 * 1024;
const SIGN_IN_OVERLAP = 256;
const SIGN_IN_MAX_SCAN = 4 << 20;

function scanLogSignIn(file: string, size: number): string | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const minStart = Math.max(0, size - SIGN_IN_MAX_SCAN);
    const buf = Buffer.alloc(Math.min(SIGN_IN_CHUNK + SIGN_IN_OVERLAP, Math.max(1, size - minStart)));
    const re = /applyAuthResult: email=([^\s,]+)/g;
    for (let end = size; end > minStart; ) {
      const start = Math.max(minStart, end - SIGN_IN_CHUNK);
      const readEnd = Math.min(size, end + SIGN_IN_OVERLAP);
      const count = fs.readSync(fd, buf, 0, Math.min(buf.length, readEnd - start), start);
      if (count > 0) {
        const text = buf.subarray(0, count).toString("utf8");
        if (text.includes("applyAuthResult: email=")) {
          re.lastIndex = 0;
          let last: string | undefined;
          for (let m; (m = re.exec(text)); ) last = m[1];
          if (last) return last;
        }
      }
      end = start;
    }
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * The email of agy's latest sign-in, from the newest of its logs that records one, and when that log was last written.
 * agy also logs "You are not logged into Antigravity." at startup in sessions that then sign in, so that line is not read as signed out.
 */
export function antigravitySignIn(dir = path.join(AGY_DIR, "log")): { email?: string; at?: number } {
  let files: { file: string; at: number; size: number }[] = [];
  try {
    files = fs.readdirSync(dir).filter((n) => n.endsWith(".log")).flatMap((n) => {
      try { const st = fs.statSync(path.join(dir, n)); return st.isFile() ? [{ file: path.join(dir, n), at: st.mtimeMs, size: st.size }] : []; } catch { return []; }
    });
  } catch { return {}; }
  for (const f of files.sort((a, b) => b.at - a.at).slice(0, 40)) {
    const key = `${f.at}:${f.size}`;
    const hit = lruGet(signInLogs, f.file);
    if (hit?.key === key) {
      if (hit.email !== null) return { email: hit.email, at: f.at };
      continue;
    }
    let email: string | null;
    try {
      email = f.size > 0 ? scanLogSignIn(f.file, f.size) : null;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") signInLogs.delete(f.file);
      continue;
    }
    lruSet(signInLogs, f.file, { key, email });
    if (email !== null) return { email, at: f.at };
  }
  return {};
}
