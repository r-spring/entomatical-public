/**
 * Pre-trusts a folder in each provider's own persisted configuration before opening a terminal (entomatical.terminal.autoTrustFolder).
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { AGY_CLI_STORE, agyStoreDir } from "./agyStore";
import { writeFileAtomic } from "./sessions";
import { tryOr } from "./util";

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const defaultTrustHome = (): string => process.env.ENTOMATICAL_TRUST_HOME || os.homedir();
const realPath = (p: string): string => tryOr(() => fs.realpathSync.native(p), path.resolve(p));

/** Strips trailing path separators while keeping filesystem roots (`/` or `C:\` / `C:/`). */
const trimTrailingSep = (p: string): string => /^[A-Za-z]:[\\/]+$/.test(p) ? p.slice(0, 3) : /^[\\/]+$/.test(p) ? p[0] : p.replace(/[\\/]+$/, "");
const uniquePaths = (cwd: string): string[] => { const a = trimTrailingSep(path.resolve(cwd)), b = trimTrailingSep(realPath(cwd)); return a === b ? [a] : [a, b]; };
const sameDir = (a: string, b: string, platform = process.platform): boolean => {
  const na = trimTrailingSep(path.resolve(a)), nb = trimTrailingSep(path.resolve(b));
  return platform === "win32" ? na.toLowerCase() === nb.toLowerCase() : na === nb;
};
function readTrustJson(file: string): Record<string, unknown> | undefined {
  try { const p: unknown = JSON.parse(fs.readFileSync(file, "utf8")); return isPlainObject(p) ? p : undefined; }
  catch (err) { return (err as NodeJS.ErrnoException).code === "ENOENT" ? {} : undefined; }
}
const saveTrustJson = (file: string, data: unknown, trailingNewline = false) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, JSON.stringify(data, null, 2) + (trailingNewline ? "\n" : ""));
};

/** Claude Code's state file: `~/.claude.json` for the default `~/.claude` account, `<configDir>/.claude.json` otherwise. */
export const claudeTrustFile = (configDir = "", home = defaultTrustHome(), platform = process.platform): string =>
  !configDir || sameDir(configDir, path.join(home, ".claude"), platform) ? path.join(home, ".claude.json") : path.join(configDir, ".claude.json");

const claudeTrustCache = new Map<string, { mtimeMs: number; size: number; trusted: Set<string> }>();

/** Records `hasTrustDialogAccepted: true` for one or more `cwds` in Claude Code's `.claude.json` in a single pass. */
export function trustClaudeFolders(cwds: readonly string[], configDir = "", opts?: { home?: string; platform?: NodeJS.Platform }): boolean {
  const valid = cwds.filter(Boolean);
  if (!valid.length) return false;
  const file = claudeTrustFile(configDir, opts?.home ?? defaultTrustHome(), opts?.platform ?? process.platform);
  const keys = [...new Set(valid.flatMap((cwd) => uniquePaths(cwd).map((p) => trimTrailingSep(p.replace(/\\/g, "/")))))];
  let st: fs.Stats | undefined;
  try { st = fs.statSync(file); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") return false; }
  const cached = st ? claudeTrustCache.get(file) : undefined;
  if (st && cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size && keys.every((k) => cached.trusted.has(k))) return false;
  const data = st ? readTrustJson(file) : {};
  if (!data || (data.projects !== undefined && !isPlainObject(data.projects))) return false;
  const projects: Record<string, unknown> = isPlainObject(data.projects) ? { ...data.projects } : {}, trusted = new Set<string>();
  for (const [k, v] of Object.entries(projects)) if (isPlainObject(v) && v.hasTrustDialogAccepted === true) trusted.add(k);
  let changed = false;
  for (const key of keys) {
    const existing = projects[key];
    if (isPlainObject(existing) && existing.hasTrustDialogAccepted === true) continue;
    projects[key] = isPlainObject(existing) ? { ...existing, hasTrustDialogAccepted: true } : { hasTrustDialogAccepted: true };
    trusted.add(key); changed = true;
  }
  if (!changed) { if (st) claudeTrustCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, trusted }); return false; }
  data.projects = projects; saveTrustJson(file, data);
  try { const after = fs.statSync(file); claudeTrustCache.set(file, { mtimeMs: after.mtimeMs, size: after.size, trusted }); } catch { claudeTrustCache.delete(file); }
  return true;
}

/** Records `hasTrustDialogAccepted: true` for `cwd` in Claude Code's `.claude.json`. */
export const trustClaudeFolder = (cwd: string, configDir = "", opts?: { home?: string; platform?: NodeJS.Platform }): boolean =>
  trustClaudeFolders([cwd], configDir, opts);

/** Grok's trusted-folders file under `GROK_HOME` (default `~/.grok`). */
export const grokTrustFile = (configDir = "", home = defaultTrustHome()): string =>
  path.join(configDir || path.join(home, ".grok"), "trusted_folders.toml");

const TOML_ESCAPES: Record<string, string> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\" };

function unescapeTomlBasic(body: string): string | undefined {
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== "\\") { out += ch; continue; }
    const next = body[++i];
    if (next === undefined) return undefined;
    if (TOML_ESCAPES[next]) { out += TOML_ESCAPES[next]; continue; }
    if (next === "u" || next === "U") {
      const len = next === "u" ? 4 : 8, hex = body.slice(i + 1, i + 1 + len);
      if (!new RegExp(`^[0-9a-fA-F]{${len}}$`).test(hex)) return undefined;
      const cp = parseInt(hex, 16);
      if (cp > 0x10ffff) return undefined;
      out += next === "u" ? String.fromCharCode(cp) : String.fromCodePoint(cp); i += len; continue;
    }
    return undefined;
  }
  return out;
}

function parseGrokFolderHeader(line: string): string | undefined {
  const t = line.trim();
  if (!t.startsWith("[")) return undefined;
  const lit = /^\[\s*folders\s*\.\s*'([^'\r\n]*)'\s*\](?:\s*#.*)?$/.exec(t);
  if (lit) return lit[1];
  const basic = /^\[\s*folders\s*\.\s*"((?:[^"\\\r\n]|\\.)*)"\s*\](?:\s*#.*)?$/.exec(t);
  return basic ? unescapeTomlBasic(basic[1]) : /^\[\s*folders\s*\.\s*([A-Za-z0-9_-]+)\s*\](?:\s*#.*)?$/.exec(t)?.[1];
}

const formatTomlKey = (key: string): string => !key.includes("'") && !/[\x00-\x1f\x7f]/.test(key) ? `'${key}'` : JSON.stringify(key);

/** Records `[folders.'<canonical cwd>']` with `trusted = true` in Grok's `trusted_folders.toml`. */
export function trustGrokFolder(cwd: string, configDir = "", opts?: { home?: string; nowSec?: number }): boolean {
  if (!cwd) return false;
  const nowSec = Math.floor(opts?.nowSec ?? Date.now() / 1000), file = grokTrustFile(configDir, opts?.home ?? defaultTrustHome()), target = trimTrailingSep(realPath(cwd));
  let raw = "";
  try { raw = fs.readFileSync(file, "utf8"); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") return false; }
  const eol = raw.includes("\r\n") ? "\r\n" : "\n", lines = raw ? raw.split(/\r?\n/) : [];
  let sectionStart = -1, sectionEnd = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim().startsWith("[")) continue;
    if (sectionStart >= 0) { sectionEnd = i; break; }
    const header = parseGrokFolderHeader(lines[i]);
    if (header !== undefined && sameDir(header, target)) sectionStart = i;
  }
  let updated: string;
  if (sectionStart >= 0) {
    let trustedIdx = -1, decidedIdx = -1, alreadyTrusted = false;
    for (let i = sectionStart + 1; i < sectionEnd; i++) {
      const m = /^\s*([A-Za-z0-9_-]+)\s*=\s*([^#\r\n]*)/.exec(lines[i]);
      if (!m) continue;
      if (m[1] === "trusted") { trustedIdx = i; alreadyTrusted = m[2].trim() === "true"; } else if (m[1] === "decided_at") decidedIdx = i;
    }
    if (alreadyTrusted) return false;
    if (trustedIdx >= 0) lines[trustedIdx] = "trusted = true"; else lines.splice(sectionStart + 1, 0, "trusted = true");
    if (decidedIdx >= 0) lines[trustedIdx >= 0 ? decidedIdx : decidedIdx + 1] = `decided_at = ${nowSec}`;
    else lines.splice(trustedIdx >= 0 ? trustedIdx + 1 : sectionStart + 2, 0, `decided_at = ${nowSec}`);
    updated = lines.join(eol);
  } else {
    const entry = `[folders.${formatTomlKey(target)}]${eol}trusted = true${eol}decided_at = ${nowSec}${eol}`;
    updated = raw.trim() ? `${raw.replace(/(?:\r?\n)+$/, "")}${eol}${eol}${entry}` : entry;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true }); writeFileAtomic(file, updated);
  return true;
}

/** Antigravity's settings file for a store (`antigravity-cli` or `antigravity`). */
export const antigravityTrustFile = (store = AGY_CLI_STORE, home = defaultTrustHome()): string => path.join(agyStoreDir(store, home), "settings.json");

/** Adds `cwd` (and its canonical realpath when different) to `trustedWorkspaces` in Antigravity's `settings.json`. */
export function trustAntigravityFolder(cwd: string, store = AGY_CLI_STORE, opts?: { home?: string }): boolean {
  if (!cwd) return false;
  const file = antigravityTrustFile(store, opts?.home ?? defaultTrustHome()), data = readTrustJson(file);
  if (!data || (data.trustedWorkspaces !== undefined && !Array.isArray(data.trustedWorkspaces))) return false;
  const list: unknown[] = Array.isArray(data.trustedWorkspaces) ? [...data.trustedWorkspaces] : [];
  let changed = false;
  for (const dir of uniquePaths(cwd)) if (!list.includes(dir)) { list.push(dir); changed = true; }
  if (!changed) return false;
  data.trustedWorkspaces = list; saveTrustJson(file, data, true);
  return true;
}
