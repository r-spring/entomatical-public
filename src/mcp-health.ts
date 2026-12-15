import * as fs from "fs";
import * as path from "path";
import { seen } from "./strict-attest";
import { tryOr } from "./util";

export interface McpHealth { failed: string[]; needsAuth: string[]; pending: string[] }
export interface InstructionSizeWarning { file: string; bytes: number; limitBytes: number; message: string }

export const DEFAULT_INSTRUCTION_WARN_BYTES = 24 * 1024;
const INSTRUCTION_FILES = ["CLAUDE.md", "AGENTS.md"] as const;
const MCP_HEALTH_CACHE_LIMIT = 1024;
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

export function inspectMcpHealth(transcriptPath?: string): McpHealth | undefined {
  if (!transcriptPath) return undefined;
  const st = tryOr(() => fs.statSync(transcriptPath), undefined);
  if (!st) { mcpHealthCache.delete(transcriptPath); return undefined; }
  const hit = mcpHealthCache.get(transcriptPath);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    mcpHealthCache.delete(transcriptPath);
    mcpHealthCache.set(transcriptPath, hit);
    return hit.value;
  }
  if (!st.isFile() || st.size <= 0) return cacheMcpHealth(transcriptPath, st.mtimeMs, st.size, undefined);
  const obs = seen(transcriptPath);
  if (obs.inconclusive !== null || obs.source === "none" || (obs.failedMcp.size === 0 && obs.needsAuthMcp.size === 0)) {
    return cacheMcpHealth(transcriptPath, st.mtimeMs, st.size, undefined);
  }
  return cacheMcpHealth(transcriptPath, st.mtimeMs, st.size, {
    failed: [...obs.failedMcp].sort(),
    needsAuth: [...obs.needsAuthMcp].sort(),
    pending: [...obs.pendingMcp].sort(),
  });
}

const formatSize = (bytes: number) => bytes < 1024 ? `${bytes} B` : `${(bytes / 1024) % 1 === 0 ? (bytes / 1024).toFixed(0) : (bytes / 1024).toFixed(1)} KB`;

export function checkInstructionFileSizes(repo: string, warnBytes = DEFAULT_INSTRUCTION_WARN_BYTES): InstructionSizeWarning[] {
  if (!repo) return [];
  const out: InstructionSizeWarning[] = [];
  for (const file of INSTRUCTION_FILES) {
    const st = tryOr(() => fs.statSync(path.join(repo, file)), undefined);
    if (st?.isFile() && st.size > warnBytes) {
      out.push({
        file, bytes: st.size, limitBytes: warnBytes,
        message: `${file} is ${formatSize(st.size)} (exceeds ${formatSize(warnBytes)} warning limit); large instruction files risk silent truncation.`,
      });
    }
  }
  return out;
}
