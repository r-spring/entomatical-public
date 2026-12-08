// Pure, cached readers for Claude transcript MCP health and repo instruction-file size warnings (F183).
// No VS Code imports so host code and Node unit tests can call every function directly.
import * as fs from "fs";
import * as path from "path";
import { seen } from "./strict-attest";

export interface McpHealth {
  failed: string[];
  needsAuth: string[];
  pending: string[];
}

export interface InstructionSizeWarning {
  file: string;
  bytes: number;
  limitBytes: number;
  message: string;
}

export const DEFAULT_INSTRUCTION_WARN_BYTES = 24 * 1024;
const INSTRUCTION_FILES = ["CLAUDE.md", "AGENTS.md"] as const;
const MCP_HEALTH_CACHE_LIMIT = 256;

const mcpHealthCache = new Map<string, { mtimeMs: number; size: number; value: McpHealth | undefined }>();

function cacheMcpHealth(transcriptPath: string, mtimeMs: number, size: number, value: McpHealth | undefined): McpHealth | undefined {
  mcpHealthCache.delete(transcriptPath);
  mcpHealthCache.set(transcriptPath, { mtimeMs, size, value });
  while (mcpHealthCache.size > MCP_HEALTH_CACHE_LIMIT) {
    const oldest = mcpHealthCache.keys().next().value;
    if (oldest !== undefined) mcpHealthCache.delete(oldest);
    else break;
  }
  return value;
}

/**
 * Inspects a Claude transcript (.jsonl) or headless stream-json file for failed or needs-auth MCP servers,
 * reusing strict-attest's `seen()` parser and caching by `(mtimeMs, size)`.
 * Empty, missing, inconclusive, or healthy transcripts return `undefined` silently.
 */
export function inspectMcpHealth(transcriptPath?: string): McpHealth | undefined {
  if (!transcriptPath) return undefined;
  let st: fs.Stats;
  try {
    st = fs.statSync(transcriptPath);
  } catch {
    mcpHealthCache.delete(transcriptPath);
    return undefined;
  }
  const hit = mcpHealthCache.get(transcriptPath);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    mcpHealthCache.delete(transcriptPath);
    mcpHealthCache.set(transcriptPath, hit);
    return hit.value;
  }
  if (!st.isFile() || st.size <= 0) {
    return cacheMcpHealth(transcriptPath, st.mtimeMs, st.size, undefined);
  }
  const obs = seen(transcriptPath);
  if (obs.inconclusive !== null || obs.source === "none") {
    return cacheMcpHealth(transcriptPath, st.mtimeMs, st.size, undefined);
  }
  if (obs.failedMcp.size === 0 && obs.needsAuthMcp.size === 0) {
    return cacheMcpHealth(transcriptPath, st.mtimeMs, st.size, undefined);
  }
  return cacheMcpHealth(transcriptPath, st.mtimeMs, st.size, {
    failed: [...obs.failedMcp].sort(),
    needsAuth: [...obs.needsAuthMcp].sort(),
    pending: [...obs.pendingMcp].sort(),
  });
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return `${kb % 1 === 0 ? kb.toFixed(0) : kb.toFixed(1)} KB`;
}

/**
 * Checks root `CLAUDE.md` and `AGENTS.md` in `repo` and warns when either exceeds `warnBytes` (default 24 KB),
 * where agent harnesses begin silently truncating or dropping instructions.
 */
export function checkInstructionFileSizes(repo: string, warnBytes = DEFAULT_INSTRUCTION_WARN_BYTES): InstructionSizeWarning[] {
  if (!repo) return [];
  const out: InstructionSizeWarning[] = [];
  for (const file of INSTRUCTION_FILES) {
    let st: fs.Stats;
    try {
      st = fs.statSync(path.join(repo, file));
    } catch {
      continue;
    }
    if (st.isFile() && st.size > warnBytes) {
      out.push({
        file,
        bytes: st.size,
        limitBytes: warnBytes,
        message: `${file} is ${formatSize(st.size)} (exceeds ${formatSize(warnBytes)} warning limit); large instruction files risk silent truncation.`,
      });
    }
  }
  return out;
}
