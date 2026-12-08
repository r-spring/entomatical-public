// Attach (F127): a file reaches a session as its path in the prompt text. Pure (no VS Code) so node tests can call it.
import * as fs from "fs";
import * as path from "path";

/** The largest pasted file the board saves (ATTACH_MAX in media/board.js). A larger one is picked with the paperclip, which copies nothing. */
export const ATTACH_MAX_BYTES = 20 * 1024 * 1024;
/** A saved copy older than this is removed when the next one is saved. */
const KEEP_MS = 30 * 24 * 3600_000;

/** Where pasted files are saved: in the board folder of the main checkout, which git ignores and every card's session may read. */
const attachmentDir = (boardDir: string) => path.join(boardDir, "attachments");

/** A name that is safe to write: the last path part only, without the characters Windows refuses, at most 80 characters with its extension kept. */
function safeName(name: unknown): string {
  const base = (typeof name === "string" ? name : "").split(/[\\/]/).pop()!.replace(/[<>:"|?*\u0000-\u001f]/g, "_").replace(/^[. ]+|[. ]+$/g, "");
  if (!base) return "file";
  const ext = path.extname(base).slice(0, 16);
  return base.length <= 80 ? base : base.slice(0, 80 - ext.length) + ext;
}

/** Removes the saved copies older than 30 days. Only files directly in the attachments folder, which holds nothing else. */
function prune(dir: string, now: number) {
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const name of names) {
    const file = path.join(dir, name);
    try { const st = fs.statSync(file); if (st.isFile() && now - st.mtimeMs > KEEP_MS) fs.unlinkSync(file); } catch { /* in use, or removed meanwhile */ }
  }
}

/**
 * Saves pasted files under <boardDir>/attachments as "<date>_<time>-<name>". `files` is what the board webview read from the clipboard:
 * a name and the bytes as base64 each; `tooLarge` names the ones it did not read. Returns the saved paths, and one note for each file
 * that was not saved. A write that fails (a full disk) throws.
 */
export function saveAttachments(boardDir: string, files: unknown, tooLarge: unknown = [], now = new Date()): { files: string[]; notes: string[] } {
  const saved: string[] = [], notes: string[] = [];
  const over = (name: string) => `${name} is over ${ATTACH_MAX_BYTES / 1048576} MB: pick it with the paperclip instead, which uses the file where it is.`;
  for (const name of Array.isArray(tooLarge) ? tooLarge : []) notes.push(over(safeName(name)));
  const list = Array.isArray(files) ? files as { name?: unknown; data?: unknown }[] : [];
  if (!list.length) return { files: saved, notes };
  const dir = attachmentDir(boardDir);
  fs.mkdirSync(dir, { recursive: true });
  prune(dir, now.getTime());
  const two = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}_${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  const maxBase64 = Math.ceil(ATTACH_MAX_BYTES / 3) * 4 + 4;
  for (const f of list) {
    const name = safeName(f?.name);
    if (typeof f?.data === "string" && f.data.length > maxBase64) { notes.push(over(name)); continue; }
    const bytes = typeof f?.data === "string" ? Buffer.from(f.data, "base64") : Buffer.alloc(0);
    if (!bytes.length) { notes.push(`${name} is empty or could not be read.`); continue; }
    if (bytes.length > ATTACH_MAX_BYTES) { notes.push(over(name)); continue; }
    for (let n = 1; ; n++) {
      const file = path.join(dir, n === 1 ? `${stamp}-${name}` : `${stamp}-${n}-${name}`);
      try {
        fs.writeFileSync(file, bytes, { flag: "wx" });
        saved.push(file);
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw e;
      }
    }
  }
  return { files: saved, notes };
}

const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i;
/** A line attachmentText wrote, alone on its line; group 1 is the path. An untitled card's title passes over it (untitledTitle in board.ts). */
export const ATTACHED_LINE = /^\[attached (?:image|file): (.+)\]$/;
/**
 * What goes in the prompt box: one line per file, its absolute path between brackets so a path with spaces stays whole. An image is
 * named as one, so the session looks at it instead of reading it as text.
 */
export function attachmentText(files: string[]): string {
  return files.map((f) => `[attached ${IMAGE.test(f) ? "image" : "file"}: ${f}]`).join("\n");
}

/**
 * Rewrites the path in each standalone `[attached image|file: ...]` line using `toPath`.
 * Unmappable paths (where `toPath` throws) and non-attachment lines are left intact.
 */
export function translateAttachmentText(text: string, toPath: (p: string) => string): string {
  return text.split(/(\r?\n)/).map((part, i) => {
    if (i % 2 === 1) return part;
    const m = ATTACHED_LINE.exec(part);
    if (!m) return part;
    try {
      const mapped = toPath(m[1]);
      if (typeof mapped !== "string" || !mapped) return part;
      return `${part.slice(0, part.length - m[1].length - 1)}${mapped}]`;
    } catch {
      return part;
    }
  }).join("");
}
