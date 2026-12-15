import * as fs from "fs";
import * as path from "path";
import { git, noCommit } from "./plan";
import { tryOr } from "./util";
import { samePath } from "./workspace";

export interface Handoff { name: string; file: string; mtimeMs: number }
const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const dayOf = (h: Handoff) => /^(\d{4}-\d{2}-\d{2})/.exec(h.name)?.[1] ?? localDay(new Date(h.mtimeMs));

export function listHandoffs(dir: string): Handoff[] {
  const out: Handoff[] = [];
  for (const name of tryOr(() => fs.readdirSync(dir), [])) {
    if (!/\.md$/i.test(name) || name.toLowerCase() === "readme.md") continue;
    const file = path.join(dir, name);
    try { const st = fs.statSync(file); if (st.isFile()) out.push({ name, file, mtimeMs: st.mtimeMs }); } catch { /* removed meanwhile */ }
  }
  return out.sort((a, b) => dayOf(b).localeCompare(dayOf(a)) || b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
}

export interface ExtractedHandoff { prompt: string; extracted: boolean; links: string[] }

function extractHandoffLinks(text: string): string[] {
  const seen = new Set<string>(), out: string[] = [];
  const add = (raw: string) => {
    const cleaned = raw.trim().replace(/^<|>$/g, "").replace(/#.*$/, "").replace(/^\.\//, "");
    if (!cleaned || /^(?:https?:|mailto:|data:|file:|#)/i.test(raw.trim()) || seen.has(cleaned)) return;
    seen.add(cleaned); out.push(cleaned);
  };
  for (const m of text.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) add(m[1]);
  for (const m of text.matchAll(/`([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.[A-Za-z0-9]+)`/g)) add(m[1]);
  return out.slice(0, 20);
}

export function extractHandoffPrompt(file: string, text: string, repo?: string): ExtractedHandoff {
  const lines = String(text ?? "").split(/\r?\n/);
  let fence = false, headingLevel = 0, startLine = -1, endLine = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (/^\s*(?:```|~~~)/.test(raw)) { fence = !fence; continue; }
    if (fence) continue;
    const head = /^(#{1,6})\s+(.+?)\s*$/.exec(raw);
    if (!head) continue;
    const level = head[1].length;
    if (startLine < 0) { if ((level === 2 || level === 3) && /^handoff\s+prompt$/i.test(head[2].trim())) { headingLevel = level; startLine = i + 1; } }
    else if (level <= headingLevel) { endLine = i; break; }
  }
  if (startLine < 0) return { prompt: text, extracted: false, links: [] };
  let block = lines.slice(startLine, endLine);
  const trimBlank = () => { while (block.length && !block[0].trim()) block.shift(); while (block.length && !block[block.length - 1].trim()) block.pop(); };
  trimBlank();
  if (block.length >= 2 && /^\s*```/.test(block[0]) && /^\s*```\s*$/.test(block[block.length - 1])) { block = block.slice(1, -1); trimBlank(); }
  const body = block.join("\n").trim();
  if (!body) return { prompt: text, extracted: false, links: [] };
  const links = extractHandoffLinks(text), extraLinks = links.filter((p) => !body.includes(p));
  const display = (repo ? path.relative(repo, file) : file).replace(/\\/g, "/");
  return { prompt: [body, `Full handoff: ${display}`, ...(extraLinks.length ? [`Referenced files:\n${extraLinks.map((p) => `- ${p}`).join("\n")}`] : [])].join("\n\n"), extracted: true, links };
}

export const handoffPrompt = (file: string, text: string, repo?: string) => `<!-- handoff: ${file.replace(/\\/g, "/")} -->\n${extractHandoffPrompt(file, text, repo).prompt}`;
export const handoffDir = (repo: string) => path.join(repo, "docs", "handoffs");
export interface HandoffDraft { path: string; name: string; text: string; draft: string }
const MARKER = /^<!--\s*handoff:\s*(.+?)\s*-->$/;

export function detectHandoff(draft: string, read: (file: string) => string = (f) => fs.readFileSync(f, "utf8")): HandoffDraft | undefined {
  const first = /^(?:[^\S\n]*\n)*[^\S\n]*(\S[^\n]*)/.exec(draft), marker = first && MARKER.exec(first[1].trim());
  if (first && marker) {
    const end = draft.indexOf("\n", first.index + first[0].length), text = end < 0 ? "" : draft.slice(end + 1);
    return { path: marker[1], name: marker[1].split(/[\\/]/).pop() || marker[1], text, draft: handoffPrompt(marker[1], text) };
  }
  const file = draft.trim().replace(/^"(.+)"$/, "$1").replace(/^'(.+)'$/, "$1");
  if (!file || /[\r\n]/.test(file) || !/\.md$/i.test(file) || !path.isAbsolute(file)) return undefined;
  const inHandoffs = (target: string) => { const f = target.split(/[\\/]+/).slice(0, -1).map((s) => s.toLowerCase()); return f.some((s, i) => s === "docs" && f[i + 1] === "handoffs"); };
  const resolved = path.resolve(file);
  if (!inHandoffs(resolved)) return undefined;
  const text = tryOr(() => { const real = fs.realpathSync(resolved); return inHandoffs(real) && fs.statSync(real).isFile() ? read(real) : undefined; }, undefined);
  return text === undefined ? undefined : { path: resolved.replace(/\\/g, "/"), name: path.basename(resolved), text, draft: handoffPrompt(resolved, text) };
}

export function handoffOfPrompt(prompt: string): string | undefined {
  const first = /^\s*(\S[^\n]*)/.exec(prompt)?.[1].trim(), marker = first ? MARKER.exec(first) : null;
  return marker ? marker[1] : [...prompt.matchAll(/^[^\S\n]*Full handoff:[^\S\n]*(\S[^\n]*?)\s*$/gm)].at(-1)?.[1];
}

const stampOf = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const longDay = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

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
  const name = path.basename(abs), relOf = (f: string) => path.relative(repo, f).split(path.sep).join("/"), from = relOf(path.join(dir, name));
  const tracked = git(repo, ["--literal-pathspecs", "ls-files", "--error-unmatch", "--", from]).ok;
  const raw = fs.readFileSync(abs, "utf8"), bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "", text = bom ? raw.slice(1) : raw;
  const eol = text.includes("\r\n") ? "\r\n" : "\n", lines = text.split(/\r?\n/);
  const note = `**Archived ${longDay(now)} by Entomatical: card ${card.id} (${card.title.replace(/\s+/g, " ").trim()}), started from this handoff, is Done.**`;
  let bodyStart = 0;
  if (lines[0] === "---") { const close = lines.findIndex((l, idx) => idx > 0 && (l === "---" || l === "...")); if (close > 0) bodyStart = close + 1; }
  while (bodyStart < lines.length - 1 && lines[bodyStart].trim() === "") bodyStart++;
  const front = lines.slice(0, bodyStart), rest = lines.slice(bodyStart);
  const inserted = rest.length && /^#\s/.test(rest[0])
    ? [rest[0], "", note, ...(rest[1]?.trim() ? [""] : []), ...rest.slice(1)]
    : [note, ...(rest.length && (rest.length > 1 || rest[0] !== "") ? (rest[0]?.trim() === "" ? [] : [""]) : []), ...rest];
  const content = bom + [...front, ...inserted].join(eol), stamp = stampOf(now);
  let target: string | undefined;
  for (let n = 0; n <= 1000; n++) {
    const candidate = n === 0 ? path.join(archive, name) : path.join(archive, name.replace(/\.md$/i, (ext) => `-${stamp}${n === 1 ? "" : `-${n}`}${ext}`));
    try { fs.writeFileSync(candidate, content, { flag: "wx" }); target = candidate; break; }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") continue; try { fs.rmSync(candidate, { force: true }); } catch {} throw e; }
  }
  if (!target) throw new Error(`Could not find an unused archive path for ${name}.`);
  fs.unlinkSync(abs);
  const to = relOf(target), why = noCommit(repo);
  if (why) return { from, to, skipped: why };
  const paths = tracked ? [from, to] : [to], add = git(repo, ["--literal-pathspecs", "add", "-A", "--", ...paths]);
  if (!add.ok) return { from, to, skipped: `git add failed: ${add.out}` };
  if (git(repo, ["--literal-pathspecs", "diff", "--cached", "--quiet", "--", ...paths]).ok) return { from, to };
  const msg = `Archive handoff ${from} (card ${card.id})\n\nMoved to ${to} by Entomatical (F129) when the card started from it was Done, so Load handoff no longer lists it.`;
  const done = git(repo, ["--literal-pathspecs", "commit", "-q", "-m", msg, "--", ...paths]);
  if (!done.ok) return { from, to, skipped: `git commit failed: ${done.out}` };
  const sha = git(repo, ["rev-parse", "--short", "HEAD"]);
  return { from, to, committed: sha.ok ? sha.out : "?" };
}

export function writeHandoffPrompt(guide: string, folder: string, today = new Date()): string {
  const fwd = (p: string) => p.replace(/\\/g, "/");
  return [
    "Write a handoff doc for this card's work, so a fresh session with none of your context can pick it up.",
    `Follow the guide at ${fwd(guide)}: its sections, word budgets and template. Check each State claim against a tool result from this session; put the rest under done but unverified.`,
    `Save it as ${fwd(folder).replace(/\/?$/, "/")}${localDay(today)}-<short-kebab-name>.md: that folder is in the main checkout, not your worktree, and Load handoff lists it.`,
    "Do not start the work it describes. Reply with the doc's path.",
  ].join("\n\n");
}
