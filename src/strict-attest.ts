// Post-start strict capability profile attestation over a Claude session's transcript (interactive attachments)
// or headless stream-json output (system/init). Reused by tools/strict-probe-check.js and Board.attestStrictCard.
// RT-10: an empty transcript or one with nothing reported is always inconclusive (a mismatch), never certified.
import * as fs from "fs";
import { errMsg } from "./util";

const IDENTIFIER = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const validId = (value: unknown): value is string => typeof value === "string" && IDENTIFIER.test(value);
const named = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

export interface ObservedCapabilities {
  sessionId: string | null;
  cliVersion: string | null;
  source: "interactive" | "headless-init" | "none";
  inconclusive: string | null;
  initialMcpServers: Set<string>;
  skills: Set<string>;
  mcpServers: Set<string>;
  mcpTools: Set<string>;
  failedMcp: Set<string>;
  pendingMcp: Set<string>;
  needsAuthMcp: Set<string>;
  agents: Set<string>;
  hooks: Set<string>;
}

export interface AttestationResult {
  ok: boolean;
  problems: string[];
  cliVersion?: string;
  source: ObservedCapabilities["source"];
  observed: ObservedCapabilities;
}

function names(a: Record<string, unknown>, field: string, { optional = false, server = false } = {}): string[] {
  if (optional && !(field in a)) return [];
  const values = a[field];
  if (!Array.isArray(values)) throw new Error("invalid " + String(a.type) + "." + field);
  return values.map((value) => {
    const name = server && value && typeof value === "object" ? (value as Record<string, unknown>).name : value;
    if (!named(name)) throw new Error("invalid entry in " + String(a.type) + "." + field);
    return name;
  });
}

function blankObserved(): ObservedCapabilities {
  return {
    sessionId: null,
    cliVersion: null,
    source: "none",
    inconclusive: null,
    initialMcpServers: new Set(),
    skills: new Set(),
    mcpServers: new Set(),
    mcpTools: new Set(),
    failedMcp: new Set(),
    pendingMcp: new Set(),
    needsAuthMcp: new Set(),
    agents: new Set(),
    hooks: new Set(),
  };
}

/**
 * Inspects a Claude transcript (.jsonl) or headless stream-json file.
 * Interactive transcripts require a valid root-to-first-reply chain with both an initial agent listing
 * and an explicit deferred-tool listing before the first reply.
 * Headless stream-json files require a system/init event carrying explicit tools and mcp_servers arrays.
 * Empty files or transcripts with nothing reported always return an inconclusive observation (RT-10).
 */
export function seen(file: string): ObservedCapabilities {
  const out = blankObserved();
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    out.inconclusive = `transcript unreadable: ${(error as NodeJS.ErrnoException)?.code ?? errMsg(error)}`;
    return out;
  }
  const lines = raw.split("\n");
  let nonEmpty = 0;
  let parent: string | null = null, prompt = false, reply = false, initialAgents = false, initialTools = false;
  let headlessInit = false;
  const ids = new Set<string>();

  const declare = (name: string, isInitial: boolean) => {
    out.mcpServers.add(name);
    if (isInitial) out.initialMcpServers.add(name);
  };

  const recordMcpTool = (toolName: string, isInitial: boolean) => {
    if (!toolName.startsWith("mcp__")) return;
    const [, server, ...tool] = toolName.split("__");
    if (!named(server) || !named(tool.join("__"))) throw new Error("malformed MCP tool name");
    out.mcpTools.add(toolName);
    declare(server, isInitial);
  };

  const recordHeadlessCapabilities = (o: Record<string, unknown>, isInitial: boolean) => {
    if ("tools" in o) {
      if (!Array.isArray(o.tools)) throw new Error("invalid headless.tools");
      for (const t of o.tools) {
        if (!named(t)) throw new Error("invalid entry in system/init.tools");
        recordMcpTool(t, isInitial);
      }
    }
    if ("mcp_servers" in o) {
      if (!Array.isArray(o.mcp_servers)) throw new Error("invalid headless.mcp_servers");
      for (const entry of o.mcp_servers) {
        if (typeof entry === "string") {
          if (!named(entry)) throw new Error("invalid entry in system/init.mcp_servers");
          declare(entry, isInitial);
          continue;
        }
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("invalid entry in system/init.mcp_servers");
        const srv = entry as Record<string, unknown>;
        if (!named(srv.name)) throw new Error("invalid entry in system/init.mcp_servers");
        const status = typeof srv.status === "string" ? srv.status : "connected";
        if (status === "connected") declare(srv.name, isInitial);
        else if (status === "pending") out.pendingMcp.add(srv.name);
        else if (status === "needs-auth" || status === "needs_auth") out.needsAuthMcp.add(srv.name);
        else out.failedMcp.add(srv.name);
      }
    }
    if ("skills" in o) {
      if (!Array.isArray(o.skills)) throw new Error("invalid system/init.skills");
      for (const s of o.skills) {
        const name = s && typeof s === "object" ? (s as Record<string, unknown>).name : s;
        if (!named(name)) throw new Error("invalid entry in system/init.skills");
        out.skills.add(name);
      }
    }
    if ("agents" in o) {
      if (!Array.isArray(o.agents)) throw new Error("invalid system/init.agents");
      for (const a of o.agents) {
        const name = a && typeof a === "object" ? (a as Record<string, unknown>).name : a;
        if (!named(name)) throw new Error("invalid entry in system/init.agents");
        out.agents.add(name);
      }
    }
    if ("hooks" in o) {
      if (!Array.isArray(o.hooks)) throw new Error("invalid system/init.hooks");
      for (const h of o.hooks) {
        if (typeof h === "string" && named(h)) out.hooks.add(h);
        else if (h && typeof h === "object" && named((h as Record<string, unknown>).command)) {
          const ho = h as Record<string, unknown>;
          out.hooks.add(`${named(ho.hookEvent) ? ho.hookEvent : named(ho.hookName) ? ho.hookName : "hook"}: ${ho.command}`);
        } else throw new Error("invalid entry in system/init.hooks");
      }
    }
    if (o.type === "system" && (o.subtype === "hook_started" || o.subtype === "hook_response")) {
      const cmd = named(o.command) ? o.command : named(o.hook_name) ? o.hook_name : "";
      const ev = named(o.hook_event) ? o.hook_event : named(o.hook_name) ? o.hook_name : "hook";
      if (cmd) out.hooks.add(`${ev}: ${cmd}`);
    }
  };

  let lineNumber = 0;
  try {
    for (const line of lines) {
      lineNumber++;
      if (!line.trim()) continue;
      nonEmpty++;
      const o = JSON.parse(line) as Record<string, unknown>;
      if (!o || typeof o !== "object" || Array.isArray(o) || !named(o.type)) throw new Error("unrecognized transcript record");
      if (["event_msg", "response_item", "session_meta", "turn_context"].includes(o.type) && "payload" in o)
        throw new Error("foreign transcript record");
      if (named(o.version) && !out.cliVersion) out.cliVersion = o.version;
      if (named(o.claude_code_version) && !out.cliVersion) out.cliVersion = o.claude_code_version;

      // Headless stream-json path: starts with or includes a system/init event carrying explicit tools and mcp_servers.
      if (o.type === "system" && o.subtype === "init" && !("parentUuid" in o)) {
        if (!validId(o.session_id)) throw new Error("invalid system/init session_id");
        if (out.sessionId && out.sessionId !== o.session_id) throw new Error("invalid or mixed session IDs");
        out.sessionId = o.session_id;
        if (!Array.isArray(o.tools) || !Array.isArray(o.mcp_servers)) throw new Error("system/init missing tools or mcp_servers listing");
        recordHeadlessCapabilities(o, true);
        headlessInit = true;
        out.source = "headless-init";
        continue;
      }

      // Subsequent lines in a headless stream-json file (assistant, user, result, rate_limit_event, system),
      // and system hook events (SessionStart hook output) that stream-json emits before system/init.
      if ((headlessInit || o.type === "system") && !("parentUuid" in o)) {
        if ("session_id" in o && o.session_id !== undefined) {
          if (!validId(o.session_id) || (out.sessionId && o.session_id !== out.sessionId)) throw new Error("invalid or mixed session IDs");
          out.sessionId = o.session_id;
        }
        recordHeadlessCapabilities(o, false);
        continue;
      }

      if ("sessionId" in o) {
        if (!validId(o.sessionId) || (out.sessionId && o.sessionId !== out.sessionId)) throw new Error("invalid or mixed session IDs");
        out.sessionId = o.sessionId;
      }
      if (!["attachment", "user", "assistant", "system"].includes(o.type) && !("parentUuid" in o)) {
        // Claude Code keeps adding metadata record types (session-owner, api-request-route, atis-latch, ...), so any
        // unchained type is skipped unless it carries turn content.
        if ("attachment" in o || "message" in o || "session_id" in o) throw new Error("unrecognized transcript envelope");
        continue; // Auxiliary metadata such as file-history-snapshot does not advance the message chain.
      }
      if (!validId(o.sessionId) || !validId(o.uuid) || o.isSidechain !== false ||
          o.parentUuid !== parent || ids.has(o.uuid)) throw new Error("incomplete or ambiguous main-session chain");
      if ((!reply && (o.isCompactSummary || o.logicalParentUuid || o.subtype === "compact_boundary")) ||
          ("attachment" in o && o.type !== "attachment")) throw new Error("ambiguous transcript boundary or attachment");
      ids.add(o.uuid);
      parent = o.uuid;
      if (o.type === "user" || o.type === "assistant") {
        const msg = o.message as Record<string, unknown> | undefined;
        if (msg?.role !== o.type || !(Array.isArray(msg.content) || (o.type === "user" && named(msg.content)))) {
          throw new Error("invalid turn record");
        }
        if (o.type === "user") {
          if (!reply && o.isMeta) throw new Error("missing initial user turn");
          if (prompt && !reply) throw new Error("ambiguous first turn");
          prompt = true;
        } else {
          if (!prompt) throw new Error("missing first prompt");
          reply = true;
        }
        continue;
      }
      if (o.type !== "attachment") continue;
      const a = o.attachment as Record<string, unknown> | undefined;
      if (!a || typeof a !== "object" || Array.isArray(a) || !named(a.type)) throw new Error("malformed attachment");
      switch (a.type) {
        case "deferred_tools_delta":
          for (const name of [...names(a, "addedNames"), ...names(a, "readdedNames", { optional: true })]) {
            recordMcpTool(name, !reply);
          }
          for (const [field, target] of [
            ["failedMcpServers", out.failedMcp],
            ["pendingMcpServers", out.pendingMcp],
            ["needsAuthMcpServers", out.needsAuthMcp],
          ] as const) {
            for (const name of names(a, field, { optional: true, server: true })) target.add(name);
          }
          if (!reply) initialTools = true;
          break;
        case "mcp_instructions_delta":
          for (const name of names(a, "addedNames")) declare(name, !reply);
          break;
        case "agent_listing_delta":
          for (const name of names(a, "addedTypes")) out.agents.add(name);
          if (!reply && a.isInitial === true) initialAgents = true;
          break;
        case "skill_listing": {
          const listed = names(a, "names");
          if ("skillCount" in a && a.skillCount !== listed.length) throw new Error("inconsistent skill count");
          for (const name of listed) out.skills.add(name);
          break;
        }
        case "hook_success":
        case "hook_blocking_error":
        case "hook_non_blocking_error": {
          const eventName = named(a.hookEvent) ? a.hookEvent : named(a.hookName) ? a.hookName : "";
          if (!named(a.command) || !eventName) throw new Error("malformed hook attachment");
          out.hooks.add(`${eventName}: ${a.command}`);
          break;
        }
      }
    }
    if (nonEmpty === 0) {
      out.inconclusive = "empty transcript (RT-10: nothing reported)";
    } else if (headlessInit) {
      out.source = "headless-init";
    } else if (!reply || !initialTools || !initialAgents) {
      out.inconclusive = "missing first turn or initial capability listing";
    } else {
      out.source = "interactive";
    }
  } catch (error) {
    out.inconclusive = "line " + lineNumber + ": " + (error instanceof SyntaxError ? "invalid JSON" : errMsg(error));
  }
  return out;
}

const PLUGIN_HOOK = /[\\/]\.claude[^\\/]*[\\/](?:[^\\/]+[\\/])?plugins[\\/]|[\\/]plugins[\\/]cache[\\/]|CLAUDE_PLUGIN_ROOT/i;
const normHookPath = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const isPluginHook = (h: string, configDir?: string): boolean => {
  if (PLUGIN_HOOK.test(h)) return true;
  if (!configDir) return false;
  const dir = normHookPath(configDir);
  return !!dir && normHookPath(h).includes(`${dir}/plugins/`);
};

/**
 * Compares observed capabilities against the strict profile's allowed MCP server IDs.
 * Returns a list of problems; an empty list means the transcript attested cleanly.
 * RT-10: any missing/empty/inconclusive observation always produces an INCONCLUSIVE failure.
 */
export function judge(s: Partial<ObservedCapabilities> | null | undefined, allow: string[], configDir?: string): string[] {
  if (!s || !validId(s.sessionId) || s.inconclusive !== null || s.source === "none") {
    return ["INCONCLUSIVE: " + (s?.inconclusive || "missing session evidence")];
  }
  const bad: string[] = [];
  for (const n of s.skills ?? []) bad.push("skill " + n);
  for (const n of s.mcpServers ?? []) if (!allow.includes(n)) bad.push("MCP server " + n);
  for (const [status, servers] of [
    ["failed", s.failedMcp ?? []],
    ["pending", s.pendingMcp ?? []],
    ["needs-auth", s.needsAuthMcp ?? []],
  ] as const) {
    for (const n of servers) bad.push(`${status} MCP server ${n}`);
  }
  for (const n of s.agents ?? []) if (n.includes(":")) bad.push("plugin agent " + n);
  for (const h of s.hooks ?? []) if (isPluginHook(h, configDir)) bad.push("plugin hook " + h);
  const initial = s.initialMcpServers instanceof Set ? s.initialMcpServers : new Set<string>(s.initialMcpServers ?? []);
  for (const n of allow) if (!initial.has(n)) bad.push(`selected MCP server ${n} is missing from the initial listing`);
  return bad;
}

/** Runs post-start attestation on a transcript file against the strict manifest's allowed MCP servers. */
export function attestTranscript(file: string, allow: string[], configDir?: string): AttestationResult {
  const observed = seen(file);
  const problems = judge(observed, allow, configDir);
  return {
    ok: problems.length === 0 && observed.inconclusive === null && observed.source !== "none",
    problems,
    ...(observed.cliVersion ? { cliVersion: observed.cliVersion } : {}),
    source: observed.source,
    observed,
  };
}
