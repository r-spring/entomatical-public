// F184: One-click handoff & continue fresh / switch provider. Pure (no VS Code) so node tests can call it.
import * as fs from "fs";
import * as path from "path";
import { listHandoffs } from "./handoffs";
import { samePath } from "./workspace";

export type HandoffContinueMode = "fresh" | "switch";

/** Safe cap under Windows' 32,767-char Codex command line limit after run/linked context is added. */
export const CONTINUATION_PROMPT_CAP = 20_000;

export const HANDOFF_CONTINUE_INSTRUCTIONS =
  "Continue this task in the existing worktree from the handoff above; check git status and do not redo completed work.";

/**
 * Builds the first prompt for a fresh or switched session continuing from a written handoff doc.
 * Preserves the `<!-- handoff: <path> -->` marker on line 1 (so F129 archiving detects it) and
 * keeps the continuation instructions intact while capping total length safely.
 */
export function handoffContinuationPrompt(
  originalPrompt: string,
  handoffFile: string,
  handoffText: string,
  mode: HandoffContinueMode,
): string {
  const fwd = handoffFile.replace(/\\/g, "/").trim();
  const marker = fwd ? `<!-- handoff: ${fwd} -->` : "";
  const modeLine = mode === "switch"
    ? "This task switched to another account or provider and continues here in a fresh session."
    : "This task continues here in a fresh session on the same account.";
  const footer = `${modeLine} ${HANDOFF_CONTINUE_INSTRUCTIONS}`;

  const origClean = originalPrompt.replace(/^\s*<!--\s*handoff:\s*.+?\s*-->\s*/i, "").trim();
  const fixedLen = (marker ? marker.length + 2 : 0) + footer.length;
  const origBudget = origClean ? Math.min(1200, Math.max(0, Math.floor((CONTINUATION_PROMPT_CAP - fixedLen) * 0.15))) : 0;
  let origBlock = "";
  if (origBudget > 40 && origClean.length > 0) {
    const prefix = "Original task:\n";
    const maxText = origBudget - prefix.length;
    if (maxText > 20) {
      const sliced = origClean.length > maxText ? `${origClean.slice(0, maxText - 1).trimEnd()}…` : origClean;
      origBlock = `${prefix}${sliced}`;
    }
  }

  let body = handoffText.trim();
  const overhead = fixedLen + (origBlock ? origBlock.length + 2 : 0) + (body ? 2 : 0);
  const handoffBudget = Math.max(0, CONTINUATION_PROMPT_CAP - overhead);
  if (body.length > handoffBudget) {
    const note = fwd ? `\n\n[Truncated to fit prompt limit; full handoff at ${fwd}]` : "\n\n[Truncated to fit prompt limit]";
    if (handoffBudget > note.length + 20) {
      body = body.slice(0, handoffBudget - note.length).trimEnd() + note;
    } else {
      body = body.slice(0, handoffBudget);
    }
  }

  return [marker, body, footer, origBlock].filter(Boolean).join("\n\n");
}

function readHandoffCandidate(candidate: string, resolvedDir: string): { file: string; text: string } | undefined {
  const trimmed = candidate.trim().replace(/^file:\/\/\/?/i, (m) => {
    const rest = candidate.trim().slice(m.length);
    return /^[A-Za-z]:/.test(rest) ? "" : "/";
  });
  let abs: string;
  if (path.isAbsolute(trimmed)) {
    abs = path.resolve(trimmed);
  } else {
    const norm = trimmed.replace(/\\/g, "/").replace(/^\.\//, "");
    const tail = "docs/handoffs/";
    const idx = norm.toLowerCase().lastIndexOf(tail);
    if (idx < 0) return undefined;
    const relName = norm.slice(idx + tail.length);
    if (!relName || relName.includes("/")) return undefined;
    abs = path.resolve(resolvedDir, relName);
  }
  if (!samePath(path.dirname(abs), resolvedDir) || path.basename(abs).toLowerCase() === "readme.md") return undefined;
  try {
    if (!fs.statSync(abs).isFile()) return undefined;
    return { file: abs, text: fs.readFileSync(abs, "utf8") };
  } catch {
    return undefined;
  }
}

/**
 * Finds the handoff doc written by a card: first checks if `replyText` mentions a `.md` file path
 * inside `handoffDir`, otherwise falls back to `listHandoffs(handoffDir)` for the newest `.md`
 * file with `mtimeMs >= sinceMs - 2000`.
 */
export function findWrittenHandoff(
  handoffDir: string,
  sinceMs: number,
  replyText?: string,
): { file: string; text: string } | undefined {
  const resolvedDir = path.resolve(handoffDir);
  if (replyText) {
    const candidates: string[] = [];
    const normReply = replyText.replace(/\\/g, "/");
    const normDir = resolvedDir.replace(/\\/g, "/").replace(/\/+$/, "");
    const escapedDir = normDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const dirPattern = new RegExp(`${escapedDir}/[^\\r\\n\`"'<>()\\[\\]]+?\\.md`, process.platform === "win32" ? "gi" : "g");
    for (const m of normReply.matchAll(dirPattern)) candidates.push(m[0]);
    for (const m of replyText.matchAll(/[`"']([^`"'\r\n]+?\.md)[`"']/gi)) candidates.push(m[1]);
    for (const m of replyText.matchAll(/(?:^|[\s`"'(<\[]|file:\/\/\/?)([^\r\n\s`"'<>()[\]]+?\.md)(?=$|[\s`"',;:.)>\]])/gi)) candidates.push(m[1]);
    for (let i = candidates.length - 1; i >= 0; i--) {
      const hit = readHandoffCandidate(candidates[i], resolvedDir);
      if (hit) return hit;
    }
  }
  const recent = listHandoffs(resolvedDir)
    .filter((h) => h.mtimeMs >= sinceMs - 2000)
    .sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  for (const h of recent) {
    try {
      return { file: h.file, text: fs.readFileSync(h.file, "utf8") };
    } catch { /* removed meanwhile */ }
  }
  return undefined;
}
