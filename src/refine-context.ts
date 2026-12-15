import * as fs from "fs";
import * as path from "path";
import { projectContext } from "./jobs";

export const CONTEXT_LIMIT = 6000;
const NOTE_FILES = ["AGENTS.md", "CLAUDE.md", "README.md"];
const NOTE_CHARS = 1500;

export function newExecutorLine(provider: string, model?: string): string {
  const label = model ? ` (${model})` : "";
  if (provider === "codex") return `A new Codex CLI session${label} working in its own git worktree of the user's repository. Its first turn runs unattended and cannot ask the user anything until it ends, so a must-ask matter means finishing the unaffected work and ending the turn with the question.`;
  if (provider === "grok" || provider === "antigravity") return `A new ${provider === "grok" ? "Grok" : "Antigravity"} CLI session${label} working in its own git worktree of the user's repository. It can ask the user while it works in its terminal; an orchestrated or plan worker runs unattended and cannot.`;
  return `A new Claude Code session${label} working in its own git worktree of the user's repository. It can ask the user while it works.`;
}

function opening(file: string, repo: string): string {
  let fd: number | undefined;
  try {
    const real = fs.realpathSync.native(file), root = fs.realpathSync.native(repo);
    if (!real.startsWith(root + path.sep) || !fs.statSync(real).isFile()) return "";
    fd = fs.openSync(real, "r");
    const b = Buffer.alloc(8192);
    return b.subarray(0, fs.readSync(fd, b, 0, b.length, 0)).toString("utf8").trim();
  } catch { return ""; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

export function refinementContext(repo: string): string {
  const notes: string[] = [];
  for (const file of NOTE_FILES) {
    if (file === "CLAUDE.md" && notes.length) continue;
    const text = opening(path.join(repo, file), repo);
    if (text) notes.push(`${file} (opening):\n${text.slice(0, NOTE_CHARS)}${text.length > NOTE_CHARS ? "\n[truncated]" : ""}`);
  }
  const rest = notes.join("\n\n"), head = `Repository: ${path.basename(repo)}\n`;
  const room = Math.max(0, CONTEXT_LIMIT - head.length - rest.length - 2);
  const { package: pkg, ...files } = projectContext(repo) as Record<string, any>;
  const inventory = JSON.stringify({ ...(pkg ? { package: { name: pkg.name, scripts: pkg.scripts } } : {}), ...files,
    ...(pkg ? { dependencies: pkg.dependencies, devDependencies: pkg.devDependencies } : {}) });
  const cut = inventory.length > room ? inventory.lastIndexOf(",", room - 12) : -1;
  return [head + (inventory.length > room ? `${inventory.slice(0, Math.max(0, cut))}\n[truncated]` : inventory), rest].filter(Boolean).join("\n\n").slice(0, CONTEXT_LIMIT);
}
