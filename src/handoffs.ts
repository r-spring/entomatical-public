// Load handoff (F101): the handoff docs in <main checkout>/docs/handoffs/, newest first. Pure (no VS Code) so node tests can call it.
// F129: a handoff archives itself when the card started from it is Done, and Write handoff asks a card's session to write one.
import * as fs from "fs";
import * as path from "path";
import { git, noCommit } from "./plan";
import { samePath } from "./workspace";

export interface Handoff { name: string; file: string; mtimeMs: number }

const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** The day a doc is listed under: the yyyy-mm-dd its file name starts with (what the writer meant), else the local day of its file time. */
const dayOf = (h: Handoff) => /^(\d{4}-\d{2}-\d{2})/.exec(h.name)?.[1] ?? localDay(new Date(h.mtimeMs));

/**
 * The *.md files directly in `dir`, newest first; README.md is the folder's own note and is left out. A missing folder lists nothing.
 * Newest by the date in the file name, then by file time, then by name: git re-dates every file it rewrites, so file time alone put an
 * old doc first after a sweep (review 2026-11-27, gap 3).
 */
export function listHandoffs(dir: string): Handoff[] {
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out: Handoff[] = [];
  for (const name of names) {
    if (!/\.md$/i.test(name) || name.toLowerCase() === "readme.md") continue;
    const file = path.join(dir, name);
    try { const st = fs.statSync(file); if (st.isFile()) out.push({ name, file, mtimeMs: st.mtimeMs }); } catch { /* removed meanwhile */ }
  }
  return out.sort((a, b) => dayOf(b).localeCompare(dayOf(a)) || b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
}

/** What Load handoff puts in the prompt box: a marker line naming the doc (absolute path, forward slashes), a newline, then the doc's text unchanged.
 *  A later step detects the marker line, so keep its form exactly: `<!-- handoff: <path> -->`. */
export function handoffPrompt(file: string, text: string): string {
  return `<!-- handoff: ${file.replace(/\\/g, "/")} -->\n${text}`;
}

/** The handoff folder of a main checkout. */
export const handoffDir = (repo: string) => path.join(repo, "docs", "handoffs");

/** A draft Refine draft treats as a handoff (plan 70d079 step 4). path: the doc's absolute path, forward slashes; text: the handoff's text
 *  without the marker line; draft: the marker line and that text, as the receipt stores it; name: the doc's file name. */
export interface HandoffDraft { path: string; name: string; text: string; draft: string }
const MARKER = /^<!--\s*handoff:\s*(.+?)\s*-->$/;

/**
 * Whether a Refine draft is a handoff, checked in the host before the helper runs. (a) The first non-blank line is the marker Load handoff
 * writes (handoffPrompt): the rest of the box is the handoff, as the user may have edited it. (b) The whole trimmed draft is one absolute
 * path (quotes allowed) to an existing .md file inside a folder named docs/handoffs: the doc is read and used with a marker line. Anything
 * else, or a path whose file is missing or unreadable, is not a handoff (undefined), and Refine runs as before. Pure apart from reading files.
 */
export function detectHandoff(draft: string, read: (file: string) => string = (f) => fs.readFileSync(f, "utf8")): HandoffDraft | undefined {
  const first = /^(?:[^\S\n]*\n)*[^\S\n]*(\S[^\n]*)/.exec(draft);
  const marker = first && MARKER.exec(first[1].trim());
  if (first && marker) {
    const end = draft.indexOf("\n", first.index + first[0].length);
    const text = end < 0 ? "" : draft.slice(end + 1);
    return { path: marker[1], name: marker[1].split(/[\\/]/).pop() || marker[1], text, draft: handoffPrompt(marker[1], text) };
  }
  const file = draft.trim().replace(/^"(.+)"$/, "$1").replace(/^'(.+)'$/, "$1");
  if (!file || /[\r\n]/.test(file) || !/\.md$/i.test(file) || !path.isAbsolute(file)) return undefined;
  const inHandoffs = (target: string) => {
    const folders = target.split(/[\\/]+/).slice(0, -1).map((s) => s.toLowerCase());
    return folders.some((s, i) => s === "docs" && folders[i + 1] === "handoffs");
  };
  const resolved = path.resolve(file);
  if (!inHandoffs(resolved)) return undefined;
  let text: string;
  try {
    const real = fs.realpathSync(resolved);
    if (!inHandoffs(real) || !fs.statSync(real).isFile()) return undefined;
    text = read(real);
  } catch { return undefined; }
  const draftText = handoffPrompt(resolved, text);
  return { path: resolved.replace(/\\/g, "/"), name: path.basename(resolved), text, draft: draftText };
}

/**
 * The handoff doc a card was started from (F129), as its prompt names it: the marker line Load handoff writes, as the first non-blank
 * line (nothing strips it when the prompt is sent), or else the last line `Full handoff: <path>`, which a handoff-mode Refine ends with
 * (text-actions.ts validHandoffRefinement; the board may append its Done when after it). Undefined for any other prompt.
 */
export function handoffOfPrompt(prompt: string): string | undefined {
  const first = /^\s*(\S[^\n]*)/.exec(prompt)?.[1].trim();
  const marker = first ? MARKER.exec(first) : null;
  if (marker) return marker[1];
  return [...prompt.matchAll(/^[^\S\n]*Full handoff:[^\S\n]*(\S[^\n]*?)\s*$/gm)].at(-1)?.[1];
}

const stampOf = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const longDay = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

/**
 * F129 (review 2026-11-27, gap 1): the card started from a handoff is Done, so the doc leaves Load handoff. Only a file directly in
 * `<repo>/docs/handoffs/` moves, to `archive/` there (a taken name gets `-YYYYMMDD-HHMMSS`), with one dated line under its title; the
 * doc is never deleted. The move is committed on main in the main checkout (those paths only, never pushed) under the guards Run a
 * plan…'s archive uses (plan.ts noCommit, F99); otherwise it is moved and left uncommitted, with why. Undefined when the path is outside
 * that folder, is README.md, or is gone (archived already, by hand or by another card).
 */
export function archiveHandoffFile(repo: string, file: string, card: { id: string; title: string }, now = new Date()): { from: string; to: string; committed?: string; skipped?: string } | undefined {
  if (!path.isAbsolute(file)) return undefined;
  const abs = path.resolve(file), dir = handoffDir(repo);
  if (!samePath(path.dirname(abs), dir) || !/\.md$/i.test(abs) || path.basename(abs).toLowerCase() === "readme.md") return undefined;
  try {
    if (!fs.lstatSync(abs).isFile()) return undefined;
    const realRepo = fs.realpathSync(repo), realDir = fs.realpathSync(dir);
    if (!samePath(realDir, path.join(realRepo, "docs", "handoffs")) || !samePath(fs.realpathSync(abs), path.join(realDir, path.basename(abs)))) return undefined;
  } catch { return undefined; }
  const archive = path.join(dir, "archive");
  fs.mkdirSync(archive, { recursive: true });
  if (!fs.lstatSync(archive).isDirectory()) return undefined;
  const name = path.basename(abs);
  const relOf = (f: string) => path.relative(repo, f).split(path.sep).join("/");
  const from = relOf(path.join(dir, name));
  // A doc never committed is untracked: only a tracked old path goes into the commit's pathspec, or git refuses it.
  const tracked = git(repo, ["--literal-pathspecs", "ls-files", "--error-unmatch", "--", from]).ok;
  const raw = fs.readFileSync(abs, "utf8");
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = bom ? raw.slice(1) : raw;
  const eol = text.includes("\r\n") ? "\r\n" : "\n", lines = text.split(/\r?\n/);
  const note = `**Archived ${longDay(now)} by Entomatical: card ${card.id} (${card.title.replace(/\s+/g, " ").trim()}), started from this handoff, is Done.**`;
  let bodyStart = 0;
  if (lines[0] === "---") {
    const close = lines.findIndex((l, idx) => idx > 0 && (l === "---" || l === "..."));
    if (close > 0) bodyStart = close + 1;
  }
  const front = lines.slice(0, bodyStart), rest = lines.slice(bodyStart);
  const inserted = rest.length && /^#\s/.test(rest[0])
    ? [rest[0], "", note, ...(rest[1]?.trim() ? [""] : []), ...rest.slice(1)]
    : [note, ...(rest.length && (rest.length > 1 || rest[0] !== "") ? (rest[0]?.trim() === "" ? [] : [""]) : []), ...rest];
  const content = bom + [...front, ...inserted].join(eol);
  const stamp = stampOf(now);
  let target: string | undefined;
  for (let n = 0; n <= 1000; n++) {
    const candidate = n === 0
      ? path.join(archive, name)
      : path.join(archive, name.replace(/\.md$/i, (ext) => `-${stamp}${n === 1 ? "" : `-${n}`}${ext}`));
    try {
      fs.writeFileSync(candidate, content, { flag: "wx" });
      target = candidate;
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
      try { fs.rmSync(candidate, { force: true }); } catch { /* best effort */ }
      throw e;
    }
  }
  if (!target) throw new Error(`Could not find an unused archive path for ${name}.`);
  fs.unlinkSync(abs);
  const to = relOf(target);
  const why = noCommit(repo);
  if (why) return { from, to, skipped: why };
  const paths = tracked ? [from, to] : [to];
  const add = git(repo, ["--literal-pathspecs", "add", "-A", "--", ...paths]);
  if (!add.ok) return { from, to, skipped: `git add failed: ${add.out}` };
  if (git(repo, ["--literal-pathspecs", "diff", "--cached", "--quiet", "--", ...paths]).ok) return { from, to };
  const msg = `Archive handoff ${from} (card ${card.id})\n\nMoved to ${to} by Entomatical (F129) when the card started from it was Done, so Load handoff no longer lists it.`;
  const done = git(repo, ["--literal-pathspecs", "commit", "-q", "-m", msg, "--", ...paths]);
  if (!done.ok) return { from, to, skipped: `git commit failed: ${done.out}` };
  const sha = git(repo, ["rev-parse", "--short", "HEAD"]);
  return { from, to, committed: sha.ok ? sha.out : "?" };
}

/**
 * Write handoff (F129, review 2026-11-27 gap 2): the one follow-up the card action sends. It names the guide placed at
 * ~/.entomatical/HANDOFF-GUIDE.md and the main checkout's handoff folder, both absolute with forward slashes, so a card in any
 * repository can write a doc Load handoff lists.
 */
export function writeHandoffPrompt(guide: string, folder: string, today = new Date()): string {
  const fwd = (p: string) => p.replace(/\\/g, "/");
  return [
    "Write a handoff doc for this card's work, so a fresh session with none of your context can pick it up.",
    `Follow the guide at ${fwd(guide)}: its sections, word budgets and template. Check each State claim against a tool result from this session; put the rest under done but unverified.`,
    `Save it as ${fwd(folder).replace(/\/?$/, "/")}${localDay(today)}-<short-kebab-name>.md: that folder is in the main checkout, not your worktree, and Load handoff lists it.`,
    "Do not start the work it describes. Reply with the doc's path.",
  ].join("\n\n");
}
