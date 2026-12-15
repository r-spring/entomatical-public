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
import { lruGet, lruSet } from "./sessions";
import { readJson, tryOr } from "./util";

const CACHE_LIMIT = 512, SIGN_IN_CHUNK = 64 * 1024, SIGN_IN_OVERLAP = 256, SIGN_IN_MAX_SCAN = 4 << 20;
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const hasStr = (o: Record<string, any>, k: string) => typeof o[k] === "string" && o[k].length > 0;

/** Same folder on this OS (one rule for the extension: workspace.ts). */
export { samePath } from "./workspace";

// ---- Grok ----

/** Signed-in state and email of one Grok home. The token in auth.json is never returned or kept. */
export function grokSignIn(home: string): { signedIn: boolean; email?: string } {
  const j = readJson<unknown>(path.join(home, "auth.json"), null);
  if (!isObj(j)) return { signedIn: false };
  for (const entry of Object.values(j)) if (isObj(entry) && (hasStr(entry, "key") || hasStr(entry, "refresh_token"))) return { signedIn: true, email: hasStr(entry, "email") ? entry.email : undefined };
  return { signedIn: false };
}

// ---- Antigravity ----

export const AGY_DIR = path.join(os.homedir(), ".gemini", "antigravity-cli");
let sqliteModule: any;
/** node:sqlite ships with the Node inside VS Code 1.10x and VSCodium (Node 24.21 there on 6 November 2026); older hosts have none. */
export function sqlite(): any { return sqliteModule === undefined ? (sqliteModule = tryOr(() => require("node:sqlite"), null)) : sqliteModule; }

const signInLogs = new Map<string, { key: string; email: string | null }>();
function scanLogSignIn(file: string, size: number): string | null {
  const fd = fs.openSync(file, "r");
  try {
    const minStart = Math.max(0, size - SIGN_IN_MAX_SCAN), buf = Buffer.alloc(Math.min(SIGN_IN_CHUNK + SIGN_IN_OVERLAP, Math.max(1, size - minStart))), re = /applyAuthResult: email=([^\s,]+)/g;
    for (let end = size; end > minStart; ) {
      const start = Math.max(minStart, end - SIGN_IN_CHUNK), count = fs.readSync(fd, buf, 0, Math.min(buf.length, Math.min(size, end + SIGN_IN_OVERLAP) - start), start);
      const text = count > 0 ? buf.subarray(0, count).toString("utf8") : "";
      if (text.includes("applyAuthResult: email=")) {
        re.lastIndex = 0; let last: string | undefined;
        for (let m; (m = re.exec(text)); ) last = m[1];
        if (last) return last;
      }
      end = start;
    }
    return null;
  } finally { fs.closeSync(fd); }
}

/**
 * The email of agy's latest sign-in, from the newest of its logs that records one, and when that log was last written.
 * agy also logs "You are not logged into Antigravity." at startup in sessions that then sign in, so that line is not read as signed out.
 */
export function antigravitySignIn(dir = path.join(AGY_DIR, "log")): { email?: string; at?: number } {
  const files = tryOr(() => fs.readdirSync(dir).filter((n) => n.endsWith(".log")).flatMap((n) => {
    const file = path.join(dir, n);
    return tryOr(() => { const st = fs.statSync(file); return st.isFile() ? [{ file, at: st.mtimeMs, size: st.size }] : []; }, []);
  }), []);
  for (const f of files.sort((a, b) => b.at - a.at).slice(0, 40)) {
    const key = `${f.at}:${f.size}`, hit = lruGet(signInLogs, f.file);
    if (hit?.key === key) { if (hit.email !== null) return { email: hit.email, at: f.at }; continue; }
    let email: string | null;
    try { email = f.size > 0 ? scanLogSignIn(f.file, f.size) : null; } catch (e) { if ((e as NodeJS.ErrnoException)?.code === "ENOENT") signInLogs.delete(f.file); continue; }
    lruSet(signInLogs, f.file, { key, email }, CACHE_LIMIT);
    if (email !== null) return { email, at: f.at };
  }
  return {};
}
