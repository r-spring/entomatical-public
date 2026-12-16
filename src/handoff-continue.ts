// F184: One-click handoff & continue fresh / switch provider. Pure (no VS Code) so node tests can call it.
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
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
export function handoffContinuationPrompt(originalPrompt: string, handoffFile: string, handoffText: string, mode: HandoffContinueMode): string {
  const fwd = handoffFile.replace(/\\/g, "/").trim(), marker = fwd ? `<!-- handoff: ${fwd} -->` : "";
  const modeLine = mode === "switch" ? "This task switched to another account or provider and continues here in a fresh session." : "This task continues here in a fresh session on the same account.";
  const footer = `${modeLine} ${HANDOFF_CONTINUE_INSTRUCTIONS}`, origClean = originalPrompt.replace(/^\s*<!--\s*handoff:\s*.+?\s*-->\s*/i, "").trim();
  const fixedLen = (marker ? marker.length + 2 : 0) + footer.length;
  const origBudget = origClean ? Math.min(1200, Math.max(0, Math.floor((CONTINUATION_PROMPT_CAP - fixedLen) * 0.15))) : 0;
  let origBlock = "";
  if (origBudget > 40 && origClean.length > 0) {
    const prefix = "Original task:\n", maxText = origBudget - prefix.length;
    if (maxText > 20) origBlock = `${prefix}${origClean.length > maxText ? `${origClean.slice(0, maxText - 1).trimEnd()}…` : origClean}`;
  }
  let body = handoffText.trim();
  const handoffBudget = Math.max(0, CONTINUATION_PROMPT_CAP - fixedLen - (origBlock ? origBlock.length + 2 : 0) - (body ? 2 : 0));
  if (body.length > handoffBudget) {
    const note = fwd ? `\n\n[Truncated to fit prompt limit; full handoff at ${fwd}]` : "\n\n[Truncated to fit prompt limit]";
    body = handoffBudget > note.length + 20 ? body.slice(0, handoffBudget - note.length).trimEnd() + note : body.slice(0, handoffBudget);
  }
  return [marker, body, footer, origBlock].filter(Boolean).join("\n\n");
}

function readHandoffCandidate(candidate: string, resolvedDir: string, sinceMs: number): { file: string; text: string } | undefined {
  let trimmed = candidate.trim();
  if (/^file:\/\//i.test(trimmed)) {
    try {
      trimmed = fileURLToPath(trimmed);
    } catch {
      const rawPath = trimmed.replace(/^file:\/\/\/?/i, "");
      let decoded = rawPath;
      try { decoded = decodeURIComponent(rawPath); } catch {}
      trimmed = /^[A-Za-z]:/.test(decoded) ? decoded : `/${decoded.replace(/^\/+/, "")}`;
    }
  }
  let abs: string;
  if (path.isAbsolute(trimmed)) abs = path.resolve(trimmed);
  else {
    const norm = trimmed.replace(/\\/g, "/").replace(/^\.\//, ""), tail = "docs/handoffs/", idx = norm.toLowerCase().lastIndexOf(tail);
    if (idx < 0) return undefined;
    const relName = norm.slice(idx + tail.length);
    if (!relName || relName.includes("/")) return undefined;
    abs = path.resolve(resolvedDir, relName);
  }
  if (!samePath(path.dirname(abs), resolvedDir) || path.basename(abs).toLowerCase() === "readme.md") return undefined;
  try {
    const st = fs.statSync(abs);
    return !st.isFile() || st.mtimeMs < sinceMs - 2000 ? undefined : { file: abs, text: fs.readFileSync(abs, "utf8") };
  } catch { return undefined; }
}

export function findWrittenHandoff(handoffDir: string, sinceMs: number, replyText?: string): { file: string; text: string } | undefined {
  const resolvedDir = path.resolve(handoffDir);
  if (replyText) {
    const candidates: string[] = [], normDir = resolvedDir.replace(/\\/g, "/").replace(/\/+$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const m of replyText.replace(/\\/g, "/").matchAll(new RegExp(`${normDir}/[^\\r\\n\`"'<>()\\[\\]]+?\\.md`, process.platform === "win32" ? "gi" : "g"))) candidates.push(m[0]);
    for (const m of replyText.matchAll(/[`"']([^`"'\r\n]+?\.md)[`"']/gi)) candidates.push(m[1]);
    for (const m of replyText.matchAll(/(?:^|[\s`"'(<\[]|(?=file:\/\/))([^\r\n\s`"'<>()[\]]+?\.md)(?=$|[\s`"',;:.)>\]])/gi)) candidates.push(m[1]);
    for (let i = candidates.length - 1; i >= 0; i--) { const hit = readHandoffCandidate(candidates[i], resolvedDir, sinceMs); if (hit) return hit; }
  }
  for (const h of listHandoffs(resolvedDir).filter((h) => h.mtimeMs >= sinceMs - 2000).sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name))) {
    try { return { file: h.file, text: fs.readFileSync(h.file, "utf8") }; } catch {}
  }
  return undefined;
}
