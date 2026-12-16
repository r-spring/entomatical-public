// Attach (F127): a file reaches a session as its path in the prompt text. Pure (no VS Code) so node tests can call it.
import * as fs from "fs";
import * as path from "path";
import { tryOr } from "./util";

export const ATTACH_MAX_BYTES = 20 * 1024 * 1024;
const KEEP_MS = 30 * 24 * 3600_000;
const attachmentDir = (boardDir: string) => path.join(boardDir, "attachments");

function safeName(name: unknown): string {
  const base = (typeof name === "string" ? name : "").split(/[\\/]/).pop()!.replace(/[<>:"|?*\u0000-\u001f]/g, "_").replace(/^[. ]+|[. ]+$/g, "");
  if (!base) return "file";
  const ext = path.extname(base).slice(0, 16);
  const trimmed = (base.length <= 80 ? base : base.slice(0, 80 - ext.length).replace(/[. ]+$/, "") + ext).replace(/[. ]+$/, "");
  return trimmed || "file";
}

function prune(dir: string, now: number) {
  for (const name of tryOr(() => fs.readdirSync(dir), [])) {
    const file = path.join(dir, name);
    try { const st = fs.statSync(file); if (st.isFile() && now - st.mtimeMs > KEEP_MS) fs.unlinkSync(file); } catch { /* in use, or removed meanwhile */ }
  }
}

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
      try { fs.writeFileSync(file, bytes, { flag: "wx" }); saved.push(file); break; }
      catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") continue; throw e; }
    }
  }
  return { files: saved, notes };
}

const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i;
export const ATTACHED_LINE = /^\[attached (?:image|file): (.+)\]$/;
export const attachmentText = (files: string[]) => files.map((f) => `[attached ${IMAGE.test(f) ? "image" : "file"}: ${f}]`).join("\n");

export function translateAttachmentText(text: string, toPath: (p: string) => string): string {
  return text.split(/(\r?\n)/).map((part, i) => {
    if (i % 2 === 1) return part;
    const m = ATTACHED_LINE.exec(part);
    const mapped = m ? tryOr(() => toPath(m[1]), "") : "";
    return m && typeof mapped === "string" && mapped ? `${part.slice(0, part.length - m[1].length - 1)}${mapped}]` : part;
  }).join("");
}
