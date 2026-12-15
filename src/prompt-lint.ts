/**
 * Advisory, deterministic checks on a draft and on a helper's proposal (4 November 2026 review, consensus items 25, 35, 45; item 3.4).
 * Zero tokens: nothing here calls a model or runs a command from the text. Findings are shown for the user to judge; nothing is
 * deleted or blocked, and none of them establishes that meaning was kept (that needs replay and review).
 *
 * The tracked-file inventory and package scripts stay host-side (projectContext in jobs.ts); only the findings are shown.
 */
import { checkInstructionFileSizes } from "./mcp-health";

export type LintKind = "not-tracked" | "not-script" | "helper-path" | "git-status" | "expansion" | "instruction-size";
export interface LintFinding { kind: LintKind; text: string; message: string }
/** What the repository holds: tracked files (git ls-files) and package.json script names. Absent: no existence checks are made. */
export interface Inventory { files: string[]; scripts: string[] }

/**
 * Whether a slash-joined candidate is a path rather than alternatives in prose (4 November 2026 review, item 24). "accounts/Claude",
 * "folders/Codex" and "F41/F32" were reported as dropped paths (0ebb27e8). A candidate is a path when it has a drive letter or a leading
 * ./ ../ or /, three or more parts, a trailing slash, or a dotted last part; a bare two-part pair is a path only when both parts are
 * lowercase words (src/worker), never when either is capitalised or an id like F41.
 */
export function isPathLike(candidate: string): boolean {
  const c = candidate.replace(/[.,;:!?)\]]+$/, "");
  if (/^(?:[A-Za-z]:[\\/]|\.{1,2}[\\/]|[\\/])/.test(c) || /[\\/]$/.test(c)) return true;
  const parts = c.split(/[\\/]/).filter(Boolean);
  if (parts.length >= 3) return true;
  if (parts.length < 2) return false;
  if (/\.[A-Za-z0-9]{1,8}$/.test(parts[parts.length - 1])) return true;
  const word = (p: string) => /^[a-z][a-z0-9_-]*$/.test(p);
  return parts.every(word);
}

const Q = "`";
// Where an absolute path starts.
const START =
  String.raw`(?:(?<![A-Za-z0-9])[A-Za-z]:[\\/]` + // a drive: c:/ or C:\, not inside a word
  String.raw`|~[\\/]` + // the home folder: ~/ or ~\
  String.raw`|(?<![\w./\\-])[\\/](?=[^\s\\/"'${Q},;:<>|*?]+[\\/]))`; // a root slash (not after a word, as in src/__tests__/) then a folder and a slash
// An absolute path (drive, ~/ or a root slash then a folder): whole when quoted. Bare, it may hold spaces but not a quote, a line
// break or , ; : < > | * ?; it ends after its first 1-8 character file extension, an optional :line[:col] or #Lline[-Lline], and
// any . : ! ? ) ] when white space, a quote, , ; ) ] or the end follows; with no such extension it ends at the next white space.
// /compact, and/or and URLs are not absolute paths. Known limits: a POSIX path whose first folder holds a space is cut there, and a
// bare path with no extension (a folder, Makefile, .gitignore) swallows a relative path later on its line.
const ABS_PATH = new RegExp(
  `"${START}[^"\\r\\n]*"|'${START}[^'\\r\\n]*'|${Q}${START}[^${Q}\\r\\n]*${Q}` +
  `|${START}(?:[^\\r\\n"'${Q},;:<>|*?]*?\\.[A-Za-z0-9]{1,8}(?::\\d+(?::\\d+)?|#L\\d+(?:-L?\\d+)?)?[.:!?)\\]]*(?=[\\s"'${Q},;)\\]]|$)|[^\\s"'${Q},;<>|*?]*)`,
  "g");
// A helper folder: an absolute path whose folders may hold spaces, or any non-blank run, ending in .entomatical/helpers/<id>.
const HELPER = new RegExp(
  `${START}(?:[^\\s\\\\/"'${Q}:]+(?: [^\\s\\\\/"'${Q}:]+)*[\\\\/])*?\\.entomatical[\\\\/]helpers[\\\\/][0-9a-f-]{8,}[^\\s${Q}'"]*` +
  `|(?<![^\\s${Q}'"])[^\\s${Q}'"]*\\.entomatical[\\\\/]helpers[\\\\/][0-9a-f-]{8,}[^\\s${Q}'"]*`,
  "gi");
// A relative file reference: a path with an extension, optionally ./ or ../. Absolute paths are removed first (ABS_PATH); bare words and URLs are left alone.
const FILE_REF = /(?<![\w./:@-])(?:\.{1,2}\/)?(?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]{1,8}(?![\w/])/g;
const SCRIPT_REF = /\b(?:npm|pnpm|yarn)\s+(?:run\s+)?([a-z][\w:-]*)/g;
const BUILTIN = new Set(["install", "i", "ci", "add", "remove", "uninstall", "update", "publish", "exec", "init", "link", "pack", "audit", "outdated", "start", "test", "dlx", "x"]);

/** Findings on any text going to a helper or a session: references to missing files or scripts, and context that leaks from helper runs. */
export function lintText(text: string, inventory?: Inventory): LintFinding[] {
  const out: LintFinding[] = [], seen = new Set<string>();
  const add = (kind: LintKind, t: string, message: string) => { const k = `${kind}:${t}`; if (!seen.has(k)) { seen.add(k); out.push({ kind, text: t, message }); } };
  if (/\.entomatical[\\/]helpers[\\/]/i.test(text)) for (const m of text.matchAll(HELPER))
    add("helper-path", m[0], "Names an Entomatical helper folder, likely copied from a helper run. Keep it only if the task is about that folder.");
  for (const m of text.matchAll(/\b(?:on |at )?branch [\w./-]+,? (?:with )?(?:a )?clean (?:working )?tree\b|\bclean working tree\b|\bworking tree (?:is )?clean\b/gi))
    add("git-status", m[0], "Reads like a git status line, possibly from a helper's own folder rather than from you.");
  if (!inventory) return out;
  const tracked = new Set(inventory.files.map((f) => f.replace(/\\/g, "/")));
  let byBase: Map<string, string[]> | undefined;
  const suffixMatch = (ref: string) => {
    if (!byBase) {
      byBase = new Map();
      for (const f of tracked) {
        const slash = f.lastIndexOf("/");
        if (slash < 0) continue;
        const base = f.slice(slash + 1);
        (byBase.get(base) ?? byBase.set(base, []).get(base)!).push(f);
      }
    }
    return byBase.get(ref.slice(ref.lastIndexOf("/") + 1))?.some((f) => f.endsWith(`/${ref}`)) ?? false;
  };
  for (const m of text.replace(ABS_PATH, " ").matchAll(FILE_REF)) {
    const ref = m[0].replace(/^\.\//, "").replace(/\\/g, "/");
    if (isPathLike(m[0]) && !ref.startsWith("../") && !tracked.has(ref) && !suffixMatch(ref))
      add("not-tracked", m[0], "Not found in tracked files. Fine if the task creates it.");
  }
  const scripts = new Set(inventory.scripts);
  for (const m of text.matchAll(SCRIPT_REF)) {
    const name = m[1], explicitRun = /\srun\s/.test(m[0]);
    if (!explicitRun && BUILTIN.has(name)) { if (name === "test" && !scripts.has("test")) add("not-script", m[0], "Not a declared package script."); continue; }
    if (!scripts.has(name)) add("not-script", m[0], "Not a declared package script.");
  }
  return out;
}

/** Findings on a proposal: lintText on it, and how much longer it is than the draft. */
export function lintProposal(draft: string, proposal: string, inventory?: Inventory): LintFinding[] {
  const out = lintText(proposal, inventory);
  if (draft.trim() && proposal.length > 1500 && proposal.length >= 3 * draft.length)
    out.push({ kind: "expansion", text: `${draft.length} → ${proposal.length} characters`, message: `The proposal is ${(proposal.length / draft.length).toFixed(1)} times as long as the draft.` });
  return out;
}

/** Advisory size warnings for root CLAUDE.md and AGENTS.md instruction files exceeding warnBytes (default 24 KB). */
export function lintInstructionFiles(repo: string, warnBytes?: number): LintFinding[] {
  return checkInstructionFileSizes(repo, warnBytes).map((w) => ({ kind: "instruction-size", text: w.file, message: w.message }));
}
