/**
 * Pre-trusts a folder in each provider's own persisted configuration before opening a terminal, so the CLI starts
 * straight into the session without stopping on a folder-trust screen (entomatical.terminal.autoTrustFolder).
 *
 * Provider storage (checked on Windows and Linux):
 *   - Claude Code: `~/.claude.json` (default account) or `<CLAUDE_CONFIG_DIR>/.claude.json` -> `projects[fwdPath].hasTrustDialogAccepted = true`
 *   - Grok: `<GROK_HOME>/trusted_folders.toml` -> `[folders.'<realPath>']` with `trusted = true` and `decided_at = <unix sec>`
 *   - Antigravity (agy): `~/.gemini/<store>/settings.json` (`antigravity-cli` or `antigravity`) -> `trustedWorkspaces: [...]`
 *   - Codex: handled through Codex's own `config/batchWrite` in `codex.ts` (`projects."<root>".trust_level = "trusted"`).
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { AGY_CLI_STORE, agyStoreDir } from "./agyStore";
import { writeFileAtomic } from "./sessions";

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

const defaultTrustHome = (): string => process.env.ENTOMATICAL_TRUST_HOME || os.homedir();

const realPath = (p: string): string => {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
};

/** Strips trailing path separators while keeping filesystem roots (`/` or `C:\` / `C:/`). */
const trimTrailingSep = (p: string): string => {
  if (/^[A-Za-z]:[\\/]+$/.test(p)) return p.slice(0, 3);
  if (/^[\\/]+$/.test(p)) return p[0];
  return p.replace(/[\\/]+$/, "");
};

const uniquePaths = (cwd: string): string[] => {
  const a = trimTrailingSep(path.resolve(cwd));
  const b = trimTrailingSep(realPath(cwd));
  return a === b ? [a] : [a, b];
};

const sameDir = (a: string, b: string, platform = process.platform): boolean => {
  const na = trimTrailingSep(path.resolve(a));
  const nb = trimTrailingSep(path.resolve(b));
  return platform === "win32" ? na.toLowerCase() === nb.toLowerCase() : na === nb;
};

/** Claude Code's state file: `~/.claude.json` for the default `~/.claude` account, `<configDir>/.claude.json` otherwise. */
export function claudeTrustFile(configDir = "", home = defaultTrustHome(), platform = process.platform): string {
  if (!configDir || sameDir(configDir, path.join(home, ".claude"), platform)) return path.join(home, ".claude.json");
  return path.join(configDir, ".claude.json");
}

/**
 * Records `hasTrustDialogAccepted: true` for `cwd` in Claude Code's `.claude.json` (preserving all other keys).
 * Returns true if the file was updated, false if already trusted or unreadable/malformed.
 */
export function trustClaudeFolder(cwd: string, configDir = "", opts?: { home?: string; platform?: NodeJS.Platform }): boolean {
  if (!cwd) return false;
  const home = opts?.home ?? defaultTrustHome();
  const platform = opts?.platform ?? process.platform;
  const file = claudeTrustFile(configDir, home, platform);
  const keys = [...new Set(uniquePaths(cwd).map((p) => trimTrailingSep(p.replace(/\\/g, "/"))))];

  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!isPlainObject(parsed)) return false;
    data = parsed;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") return false;
  }

  if (data.projects !== undefined && !isPlainObject(data.projects)) return false;
  const projects: Record<string, unknown> = isPlainObject(data.projects) ? { ...data.projects } : {};
  let changed = false;
  for (const key of keys) {
    const existing = projects[key];
    if (isPlainObject(existing) && existing.hasTrustDialogAccepted === true) continue;
    projects[key] = isPlainObject(existing) ? { ...existing, hasTrustDialogAccepted: true } : { hasTrustDialogAccepted: true };
    changed = true;
  }
  if (!changed) return false;

  data.projects = projects;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, JSON.stringify(data, null, 2));
  return true;
}

/** Grok's trusted-folders file under `GROK_HOME` (default `~/.grok`). */
export function grokTrustFile(configDir = "", home = defaultTrustHome()): string {
  return path.join(configDir || path.join(home, ".grok"), "trusted_folders.toml");
}

/** Unescapes a TOML basic string (`"..."`) body. Returns undefined on malformed escape sequences. */
function unescapeTomlBasic(body: string): string | undefined {
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== "\\") { out += ch; continue; }
    const next = body[++i];
    if (next === undefined) return undefined;
    switch (next) {
      case "b": out += "\b"; break;
      case "t": out += "\t"; break;
      case "n": out += "\n"; break;
      case "f": out += "\f"; break;
      case "r": out += "\r"; break;
      case '"': out += '"'; break;
      case "\\": out += "\\"; break;
      case "u": {
        const hex = body.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) return undefined;
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
        break;
      }
      case "U": {
        const hex = body.slice(i + 1, i + 9);
        if (!/^[0-9a-fA-F]{8}$/.test(hex)) return undefined;
        const cp = parseInt(hex, 16);
        if (cp > 0x10ffff) return undefined;
        out += String.fromCodePoint(cp);
        i += 8;
        break;
      }
      default: return undefined;
    }
  }
  return out;
}

/** Parses a `[folders.<key>]` TOML table header line and returns the decoded folder key, or undefined. */
function parseGrokFolderHeader(line: string): string | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("[")) return undefined;
  let m = /^\[\s*folders\s*\.\s*'([^'\r\n]*)'\s*\](?:\s*#.*)?$/.exec(trimmed);
  if (m) return m[1];
  m = /^\[\s*folders\s*\.\s*"((?:[^"\\\r\n]|\\.)*)"\s*\](?:\s*#.*)?$/.exec(trimmed);
  if (m) return unescapeTomlBasic(m[1]);
  m = /^\[\s*folders\s*\.\s*([A-Za-z0-9_-]+)\s*\](?:\s*#.*)?$/.exec(trimmed);
  if (m) return m[1];
  return undefined;
}

const formatTomlKey = (key: string): string =>
  !key.includes("'") && !/[\x00-\x1f\x7f]/.test(key) ? `'${key}'` : JSON.stringify(key);

/**
 * Records `[folders.'<canonical cwd>']` with `trusted = true` in Grok's `trusted_folders.toml`.
 * Updates an existing section in place without creating duplicate TOML headers.
 * Returns true if the file was updated, false if already trusted.
 */
export function trustGrokFolder(cwd: string, configDir = "", opts?: { home?: string; nowSec?: number }): boolean {
  if (!cwd) return false;
  const home = opts?.home ?? defaultTrustHome();
  const nowSec = Math.floor(opts?.nowSec ?? Date.now() / 1000);
  const file = grokTrustFile(configDir, home);
  const target = trimTrailingSep(realPath(cwd));

  let raw = "";
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") return false;
  }

  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw ? raw.split(/\r?\n/) : [];
  let sectionStart = -1;
  let sectionEnd = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith("[")) continue;
    if (sectionStart >= 0) { sectionEnd = i; break; }
    const header = parseGrokFolderHeader(lines[i]);
    if (header !== undefined && sameDir(header, target)) sectionStart = i;
  }

  let updated: string;
  if (sectionStart >= 0) {
    let trustedIdx = -1;
    let decidedIdx = -1;
    let alreadyTrusted = false;
    for (let i = sectionStart + 1; i < sectionEnd; i++) {
      const m = /^\s*([A-Za-z0-9_-]+)\s*=\s*([^#\r\n]*)/.exec(lines[i]);
      if (!m) continue;
      if (m[1] === "trusted") {
        trustedIdx = i;
        alreadyTrusted = m[2].trim() === "true";
      } else if (m[1] === "decided_at") {
        decidedIdx = i;
      }
    }
    if (alreadyTrusted) return false;
    if (trustedIdx >= 0) lines[trustedIdx] = "trusted = true";
    else lines.splice(sectionStart + 1, 0, "trusted = true");
    if (decidedIdx >= 0) {
      lines[trustedIdx >= 0 ? decidedIdx : decidedIdx + 1] = `decided_at = ${nowSec}`;
    } else {
      const insertAt = trustedIdx >= 0 ? trustedIdx + 1 : sectionStart + 2;
      lines.splice(insertAt, 0, `decided_at = ${nowSec}`);
    }
    updated = lines.join(eol);
  } else {
    const entry = `[folders.${formatTomlKey(target)}]${eol}trusted = true${eol}decided_at = ${nowSec}${eol}`;
    if (!raw.trim()) updated = entry;
    else updated = `${raw.replace(/(?:\r?\n)+$/, "")}${eol}${eol}${entry}`;
  }

  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, updated);
  return true;
}

/** Antigravity's settings file for a store (`antigravity-cli` or `antigravity`). */
export function antigravityTrustFile(store = AGY_CLI_STORE, home = defaultTrustHome()): string {
  return path.join(agyStoreDir(store, home), "settings.json");
}

/**
 * Adds `cwd` (and its canonical realpath when different) to `trustedWorkspaces` in Antigravity's `settings.json`.
 * Preserves all existing keys. Returns true if the file was updated, false if already trusted or malformed.
 */
export function trustAntigravityFolder(cwd: string, store = AGY_CLI_STORE, opts?: { home?: string }): boolean {
  if (!cwd) return false;
  const home = opts?.home ?? defaultTrustHome();
  const file = antigravityTrustFile(store, home);
  const candidates = uniquePaths(cwd);

  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!isPlainObject(parsed)) return false;
    data = parsed;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") return false;
  }

  if (data.trustedWorkspaces !== undefined && !Array.isArray(data.trustedWorkspaces)) return false;
  const list: unknown[] = Array.isArray(data.trustedWorkspaces) ? [...data.trustedWorkspaces] : [];
  let changed = false;
  for (const dir of candidates) {
    if (list.includes(dir)) continue;
    list.push(dir);
    changed = true;
  }
  if (!changed) return false;

  data.trustedWorkspaces = list;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, JSON.stringify(data, null, 2) + "\n");
  return true;
}
