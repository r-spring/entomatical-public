/**
 * Multi-host Pull Request / Merge Request provider (GitHub, GitLab, Azure DevOps, Bitbucket).
 *
 * - Pure Node/TypeScript with zero VS Code imports; all CLI, git, and HTTP calls are injectable for offline tests.
 * - Uses `child_process.execFile` with array arguments only (never shell interpolation) and resolves binaries via `programPath`.
 * - Redacts any embedded URL credentials before returning repository URLs.
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { git } from "./git";
import { findProgram, programCommand } from "./program";
import { errMsg } from "./util";

export type PrHost = "github" | "gitlab" | "azure" | "bitbucket";
export type PrHostSetting = "auto" | PrHost;
export type PrState = "OPEN" | "CLOSED" | "MERGED";
export type PrReviewDecision = "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | "";
export type PrChecksState = "SUCCESS" | "FAILURE" | "PENDING" | "NONE";
export type PrMergeable = "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
export type PrMergeMethod = "merge" | "squash" | "rebase";
export type PrErrorKind = "not-installed" | "not-authenticated" | "not-supported-repo" | "timeout" | "unknown";

export const DEFAULT_PR_TIMEOUT_MS = 25_000;
export const DEFAULT_PR_LIMIT = 30;
export const MAX_PR_LIMIT = 100;
export const MAX_PR_COMMENTS = 25;
export const DEFAULT_PR_CONTEXT_MAX_CHARS = 12_000;
const MAX_BUFFER = 16 * 1024 * 1024;
const COMMENT_CAP = 1_200;

export interface PrCliOptions { cwd: string; timeoutMs?: number; signal?: AbortSignal; input?: string }
export interface PrCliResult { stdout: string; stderr: string }
export type PrCliRunner = (cmd: string, args: string[], opts: PrCliOptions) => Promise<PrCliResult>;
export type PrGitRunner = (cwd: string, args: string[]) => Promise<string>;
export type PrHttpRunner = (
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number },
) => Promise<{ status: number; ok: boolean; text: string }>;
export interface PrRunners { cli?: PrCliRunner; git?: PrGitRunner; http?: PrHttpRunner; env?: NodeJS.ProcessEnv }

export interface PrRepoInfo {
  host: PrHost; nameWithOwner: string; url: string; defaultBranch: string; remote: string;
  hostname?: string; org?: string; project?: string; repoName?: string;
}
export interface PrDetectResult { repo?: PrRepoInfo; error?: string; errorKind?: PrErrorKind }
export interface PrCheckItem { name: string; status: "SUCCESS" | "FAILURE" | "PENDING" | "NEUTRAL"; url?: string; detail?: string }
export interface PrReviewItem { author: string; state: string; body: string; submittedAt?: string }
export interface PrCommentItem { author: string; body: string; createdAt?: string; path?: string; line?: number; resolved?: boolean }
export interface PrSummary {
  host: PrHost; number: number; title: string; url: string; state: PrState; isDraft: boolean;
  author: string; headRefName: string; baseRefName: string; updatedAt?: string;
  reviewDecision: PrReviewDecision; checksState: PrChecksState; checksSummary?: string;
  mergeable: PrMergeable; commentCount?: number; isCrossRepo?: boolean;
}
export interface PrDetail extends PrSummary {
  body: string; comments: PrCommentItem[]; totalComments?: number; reviews: PrReviewItem[]; checks: PrCheckItem[]; files: string[];
}
export interface ListPrsOptions { state?: "open" | "closed" | "merged" | "all"; limit?: number; search?: string; hostOverride?: PrHostSetting }
export interface CreatePrOptions { head: string; base?: string; title: string; body: string; draft?: boolean; hostOverride?: PrHostSetting }
export interface CreatedPr { host: PrHost; url: string; number?: number }
export interface MergePrOptions { method?: PrMergeMethod; deleteBranch?: boolean; hostOverride?: PrHostSetting }
export interface MergedPrResult { merged: boolean; message: string }

export class PrProviderError extends Error {
  readonly kind: PrErrorKind;
  readonly host?: PrHost;
  readonly code?: string | number;
  readonly stderr?: string;

  constructor(message: string, kind: PrErrorKind, extra?: { host?: PrHost; code?: string | number; stderr?: string }) {
    super(message);
    this.name = "PrProviderError";
    this.kind = kind;
    this.host = extra?.host;
    this.code = extra?.code;
    this.stderr = extra?.stderr;
  }
}

const HOST_META: Record<PrHost, {
  cmd: string; label: string; cliLabel: string; authHint: string;
  prefix: string; term: string; shortTerm: string; urlRe: RegExp; ref?: (n: number) => string;
}> = {
  github: {
    cmd: "gh", label: "GitHub", cliLabel: "GitHub CLI (gh)", authHint: "Run `gh auth login`.",
    prefix: "#", term: "Pull Request", shortTerm: "PR", urlRe: /\/pull\/(\d+)(?:[/?#]|$)/i, ref: (n) => `refs/pull/${n}/head`,
  },
  gitlab: {
    cmd: "glab", label: "GitLab", cliLabel: "GitLab CLI (glab)", authHint: "Run `glab auth login`.",
    prefix: "!", term: "Merge Request", shortTerm: "MR", urlRe: /\/-\/merge_requests\/(\d+)(?:[/?#]|$)/i, ref: (n) => `refs/merge-requests/${n}/head`,
  },
  azure: {
    cmd: "az", label: "Azure DevOps", cliLabel: "Azure CLI (az)", authHint: "Run `az login` (and `az extension add --name azure-devops`).",
    prefix: "#", term: "Pull Request", shortTerm: "PR", urlRe: /\/pullrequest\/(\d+)(?:[/?#]|$)/i, ref: (n) => `refs/pull/${n}/merge`,
  },
  bitbucket: {
    cmd: "bitbucket", label: "Bitbucket", cliLabel: "Bitbucket", authHint: "Sign in via git credentials or set BITBUCKET_TOKEN.",
    prefix: "#", term: "Pull Request", shortTerm: "PR", urlRe: /\/pull-requests\/(\d+)(?:[/?#]|$)/i,
  },
};

export const prDisplayPrefix = (host?: PrHost): string => (host ? HOST_META[host].prefix : "#");
export const prTerm = (host?: PrHost): string => (host ? HOST_META[host].term : "Pull Request");
export const prShortTerm = (host?: PrHost): string => (host ? HOST_META[host].shortTerm : "PR");
export const prHostLabel = (host?: PrHost): string => (host ? HOST_META[host].label : "Git");

/** Extracts a PR/MR number from GitHub, GitLab, Azure DevOps, or Bitbucket URLs. */
export function parsePrNumberFromUrl(url: string): number | undefined {
  for (const h of ["github", "gitlab", "azure", "bitbucket"] as const) {
    const m = HOST_META[h].urlRe.exec(url);
    if (m) {
      const n = Number(m[1]);
      return Number.isInteger(n) && n > 0 ? n : undefined;
    }
  }
  return undefined;
}

/** Guesses PR host from a PR URL. */
export function inferHostFromPrUrl(url: string): PrHost | undefined {
  if (!url) return undefined;
  if (/\/-\/merge_requests\/\d+/i.test(url)) return "gitlab";
  if (/dev\.azure\.com|visualstudio\.com|\/pullrequest\/\d+/i.test(url)) return "azure";
  if (/bitbucket\.org|\/pull-requests\/\d+/i.test(url)) return "bitbucket";
  if (/github\.com|\/pull\/\d+/i.test(url)) return "github";
  return undefined;
}

/** Strips any userinfo credentials from an HTTP(S) URL. */
export function stripUrlCredentials(raw: string): string {
  try {
    const u = new URL(raw);
    if (u.username || u.password) { u.username = ""; u.password = ""; return u.toString(); }
    return raw;
  } catch {
    return raw.replace(/(https?:\/\/)[^/@\s]+@/i, "$1");
  }
}

/** Parses a git remote URL into structured PR host metadata (HTTPS, SSH, and ssh://). */
export function parsePrRemoteUrl(
  remoteUrl: string,
  hostOverride: PrHostSetting = "auto",
  remote = "origin",
): PrRepoInfo | undefined {
  const trimmed = remoteUrl?.trim();
  if (!trimmed) return undefined;
  let hostname = "", pathPart = "";
  const scp = /^(?:[^@\s/]+@)?([A-Za-z0-9.-]+):(.+)$/.exec(trimmed);
  if (scp && !/^[A-Za-z]+:\/\//.test(trimmed) && !/^[A-Za-z]:[\\/]/.test(trimmed)) {
    hostname = scp[1].toLowerCase();
    pathPart = scp[2];
  } else {
    try {
      const u = new URL(trimmed);
      hostname = u.hostname.toLowerCase();
      pathPart = u.pathname.replace(/^\/+/, "");
    } catch {
      return undefined;
    }
  }
  pathPart = pathPart.replace(/\.git$/i, "").replace(/\/+$/, "");
  if (!hostname || !pathPart) return undefined;

  if (hostOverride === "azure" || hostname === "dev.azure.com" || hostname === "ssh.dev.azure.com" || hostname.endsWith(".visualstudio.com")) {
    let org = "", project = "", repoName = "";
    const v3 = /^v3\/([^/]+)\/([^/]+)\/([^/]+)$/i.exec(pathPart);
    const devHttps = /^([^/]+)\/([^/]+)\/_git\/([^/]+)$/i.exec(pathPart);
    const vsShort = /^(?:DefaultCollection\/)?_git\/([^/]+)$/i.exec(pathPart);
    const vsHttps = /^(?:DefaultCollection\/)?([^/]+)\/_git\/([^/]+)$/i.exec(pathPart);
    const devShort = /^([^/]+)\/_git\/([^/]+)$/i.exec(pathPart);
    if (v3) [, org, project, repoName] = v3;
    else if (devHttps) [, org, project, repoName] = devHttps;
    else if (vsShort && hostname.endsWith(".visualstudio.com")) { org = hostname.replace(/\.visualstudio\.com$/i, ""); project = vsShort[1]; repoName = vsShort[1]; }
    else if (vsHttps && hostname.endsWith(".visualstudio.com")) { org = hostname.replace(/\.visualstudio\.com$/i, ""); [, project, repoName] = vsHttps; }
    else if (devShort) { org = devShort[1]; project = devShort[2]; repoName = devShort[2]; }
    else {
      const segs = pathPart.split("/").filter(Boolean);
      if (segs.length >= 2) [org, project, repoName] = [segs[0], segs[segs.length - 2], segs[segs.length - 1]];
    }
    if (!org || !project || !repoName) return undefined;
    const dec = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
    const o = dec(org), p = dec(project), r = dec(repoName);
    return {
      host: "azure", hostname: "dev.azure.com", org: o, project: p, repoName: r,
      nameWithOwner: `${o}/${p}/${r}`,
      url: `https://dev.azure.com/${encodeURIComponent(o)}/${encodeURIComponent(p)}/_git/${encodeURIComponent(r)}`,
      defaultBranch: "main", remote,
    };
  }

  const host: PrHost | undefined = hostOverride !== "auto" ? hostOverride
    : /(?:^|\.)github\./i.test(hostname) ? "github"
    : /(?:^|\.)gitlab\./i.test(hostname) ? "gitlab"
    : hostname === "bitbucket.org" || hostname.endsWith(".bitbucket.org") ? "bitbucket"
    : undefined;
  if (!host) return undefined;

  const parts = pathPart.split("/").filter(Boolean);
  if (parts.length < 2) return undefined;
  const repoName = parts[parts.length - 1], org = parts.slice(0, -1).join("/"), nameWithOwner = `${org}/${repoName}`;
  const cleanHost = hostname === "ssh.github.com" ? "github.com" : hostname;
  return {
    host, hostname: cleanHost, org, repoName, nameWithOwner,
    url: stripUrlCredentials(`https://${cleanHost}/${nameWithOwner}`),
    defaultBranch: "main", remote,
  };
}

function resolvePrCliCommand(cmd: string, args: string[], env: NodeJS.ProcessEnv): { file: string; args: string[]; verbatim?: true } {
  if (process.platform === "win32" && cmd.toLowerCase() === "az") {
    const azFile = findProgram(cmd, env, "win32", true);
    if (azFile && /\.(bat|cmd)$/i.test(azFile)) {
      const azPython = path.win32.resolve(path.win32.dirname(azFile), "..", "python.exe");
      if (fs.existsSync(azPython)) return { file: azPython, args: ["-IBm", "azure.cli", ...args] };
    }
  }
  return programCommand(cmd, args, env);
}

/** Default safe CLI runner using `execFile` with array arguments (never shell). */
export function runPrCli(cmd: string, args: string[], opts: PrCliOptions, baseEnv?: NodeJS.ProcessEnv): Promise<PrCliResult> {
  const signal = opts.signal;
  if (signal?.aborted) return Promise.reject(new PrProviderError(`${cmd} command aborted.`, "unknown"));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_PR_TIMEOUT_MS;
  const env: NodeJS.ProcessEnv = { ...(baseEnv ?? process.env), GH_PROMPT_DISABLED: "1", GLAB_NO_PROMPT: "1", GIT_TERMINAL_PROMPT: "0", NO_COLOR: "1" };
  let resolved: { file: string; args: string[]; verbatim?: true };
  try { resolved = resolvePrCliCommand(cmd, args, env); }
  catch (err) {
    const c = classifyCliError(cmd, err);
    return Promise.reject(new PrProviderError(c.message, c.kind));
  }

  return new Promise<PrCliResult>((resolve, reject) => {
    let settled = false, timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (err?: Error, res?: PrCliResult) => {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = undefined; }
      signal?.removeEventListener("abort", onAbort);
      err ? reject(err) : resolve(res!);
    };
    const child = execFile(resolved.file, resolved.args, { cwd: opts.cwd, env, windowsHide: true, maxBuffer: MAX_BUFFER, ...(resolved.verbatim ? { windowsVerbatimArguments: true } : {}) }, (err, stdout, stderr) => {
      if (settled) return;
      const out = typeof stdout === "string" ? stdout : String(stdout ?? "");
      const errText = typeof stderr === "string" ? stderr : String(stderr ?? "");
      if (err) {
        const code = (err as NodeJS.ErrnoException).code;
        const c = classifyCliError(cmd, { code, stderr: errText, stdout: out, message: err.message });
        settle(new PrProviderError(c.message, c.kind, { code, stderr: errText }));
      } else {
        settle(undefined, { stdout: out, stderr: errText });
      }
    });
    if (opts.input !== undefined && child.stdin) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(opts.input);
    }
    const abortChild = (message: string, kind: PrErrorKind) => {
      if (settled) return;
      try { child.kill(); } catch { /* exited */ }
      child.stdout?.destroy();
      child.stderr?.destroy();
      settle(new PrProviderError(message, kind));
    };
    const onAbort = () => abortChild(`${cmd} command aborted.`, "unknown");
    signal?.addEventListener("abort", onAbort, { once: true });
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      timer = setTimeout(() => abortChild(`${cmd} timed out after ${Math.round(timeoutMs / 1000)}s.`, "timeout"), timeoutMs);
      timer.unref?.();
    }
    if (signal?.aborted) onAbort();
  });
}

export async function runPrHttp(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number },
): Promise<{ status: number; ok: boolean; text: string }> {
  const controller = new AbortController();
  const timeoutMs = init.timeoutMs ?? DEFAULT_PR_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetch(url, { method: init.method ?? "GET", headers: init.headers, body: init.body, signal: controller.signal });
    return { status: res.status, ok: res.ok, text: await res.text() };
  } catch (e) {
    if (controller.signal.aborted) throw new PrProviderError(`Request timed out after ${Math.round(timeoutMs / 1000)}s.`, "timeout");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export function classifyCliError(cmd: string, err: unknown, host?: PrHost): { kind: PrErrorKind; message: string } {
  if (err instanceof PrProviderError) return { kind: err.kind, message: err.message };
  const rec = (err && typeof err === "object" ? err : {}) as { code?: unknown; stderr?: unknown; stdout?: unknown; message?: unknown };
  const code = typeof rec.code === "string" || typeof rec.code === "number" ? rec.code : undefined;
  const stderr = typeof rec.stderr === "string" ? rec.stderr.trim() : "";
  const stdout = typeof rec.stdout === "string" ? rec.stdout.trim() : "";
  const rawMessage = err instanceof Error ? err.message : String(err ?? "");
  const combined = [stderr, rawMessage, stdout].filter(Boolean).join("\n");
  const meta = (Object.values(HOST_META).find((m) => m.cmd === cmd) ?? (host ? HOST_META[host] : undefined));
  const label = meta?.cliLabel ?? cmd;
  const authHint = meta?.authHint ?? HOST_META.bitbucket.authHint;

  if (code === "ENOENT" || /\bENOENT\b|not-on-PATH|not recognized as an internal or external command|command not found|no such file or directory/i.test(combined)) {
    return { kind: "not-installed", message: `${label} is not installed or not on PATH.` };
  }
  if (code === "ETIMEDOUT" || /\btimed out\b/i.test(combined)) {
    return { kind: "timeout", message: `${label} timed out.` };
  }
  if (/not logged into|gh auth login|glab auth login|az login|to get started with github cli|authentication failed|http 401|401 unauthorized|bad credentials|must authenticate|no oauth token|no token provided|please run 'az login'|invalid_token/i.test(combined)) {
    return { kind: "not-authenticated", message: `${label} is not signed in. ${authHint}` };
  }
  if (/azure-devops.*not installed|az extension add.*azure-devops/i.test(combined)) {
    return { kind: "not-installed", message: "Azure CLI `azure-devops` extension is not installed. Run `az extension add --name azure-devops`." };
  }
  if (/not a git repository|none of the git remotes|no git remotes found|could not determine base repository|could not resolve to a repository|failed to run git.*not a git repository/i.test(combined)) {
    return { kind: "not-supported-repo", message: "This folder is not connected to a supported Git remote." };
  }
  const first = (stderr || rawMessage || stdout).split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  return { kind: "unknown", message: first ? `${label}: ${first}` : `${label} failed.` };
}

export function parseJsonSafe(raw: string, context: string, host?: PrHost): any {
  try { return JSON.parse(raw); }
  catch { throw new PrProviderError(`${prHostLabel(host)} returned invalid JSON for ${context}.`, "unknown", { host }); }
}

export function truncateText(text: string, limit: number): string {
  if (limit <= 0) return "";
  if (text.length <= limit) return text;
  const suffix = "… (truncated)";
  return limit <= suffix.length ? text.slice(0, limit) : `${text.slice(0, limit - suffix.length).trimEnd()}${suffix}`;
}

export function pickAuthor(raw: unknown): string {
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    for (const k of ["login", "username", "displayName", "display_name", "nickname", "name", "uniqueName"]) {
      if (typeof o[k] === "string" && (o[k] as string).trim()) return (o[k] as string).trim();
    }
  }
  return "someone";
}

export function extractUrlFromLines(stdout: string, preferredRe: RegExp): string {
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).reverse();
  return lines.find((l) => preferredRe.test(l)) ?? lines.find((l) => /^https?:\/\/\S+$/i.test(l)) ?? "";
}

/** Packs candidate lines newest-first within `available`, returning them oldest-first with heading. */
export function fitNewestLines(lines: string[], available: number, headingFor: (omitted: number) => string): string {
  if (!lines.length || available <= 32) return "";
  const kept: string[] = [];
  let used = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i], heading = headingFor(i);
    if (heading.length + used + 1 + line.length <= available) {
      kept.push(line);
      used += 1 + line.length;
    } else if (!kept.length) {
      const space = available - heading.length - 1;
      if (space > 20) kept.push(truncateText(line, space));
      break;
    } else break;
  }
  if (!kept.length) return "";
  return [headingFor(lines.length - kept.length), ...kept.reverse()].join("\n");
}

const str = (v: unknown, fallback = "") => (typeof v === "string" && v.trim() ? v.trim() : fallback);
const clampLimit = (raw?: number) => Math.max(1, Math.min(MAX_PR_LIMIT, Math.floor(Number.isFinite(raw ?? DEFAULT_PR_LIMIT) ? (raw ?? DEFAULT_PR_LIMIT) : DEFAULT_PR_LIMIT)));
const pickBranchPr = (prs: PrSummary[], branch?: string) => {
  const list = branch ? prs.filter((p) => p.headRefName === branch) : prs;
  return list.find((p) => p.state === "OPEN") ?? list[0];
};
const filterSearch = (prs: PrSummary[], search?: string) => {
  const q = search?.trim().toLowerCase();
  return q ? prs.filter((p) => p.title.toLowerCase().includes(q) || p.headRefName.toLowerCase().includes(q) || String(p.number) === q) : prs;
};

function summarizeChecks(checks: PrCheckItem[]): { checksState: PrChecksState; checksSummary?: string } {
  if (!checks.length) return { checksState: "NONE" };
  let failed = 0, pending = 0, passed = 0;
  for (const c of checks) {
    if (c.status === "FAILURE") failed++;
    else if (c.status === "PENDING") pending++;
    else if (c.status === "SUCCESS") passed++;
  }
  if (failed > 0) return { checksState: "FAILURE", checksSummary: `${failed} failed, ${passed}/${checks.length} passed` };
  if (pending > 0) return { checksState: "PENDING", checksSummary: `${pending} running, ${passed}/${checks.length} passed` };
  return { checksState: "SUCCESS", checksSummary: `${passed}/${checks.length} passed` };
}

// ---------------------------------------------------------------------------
// Host adapters
// ---------------------------------------------------------------------------

interface HostCtx { cwd: string; repo: PrRepoInfo; cli: PrCliRunner; http: PrHttpRunner; env?: NodeJS.ProcessEnv }

interface HostAdapter {
  detectRepo(ctx: HostCtx): Promise<PrRepoInfo>;
  listPrs(ctx: HostCtx, opts: ListPrsOptions): Promise<PrSummary[]>;
  getDetail(ctx: HostCtx, number: number): Promise<PrDetail>;
  findForBranch(ctx: HostCtx, branch: string): Promise<PrSummary | undefined>;
  createPr(ctx: HostCtx, opts: CreatePrOptions): Promise<CreatedPr>;
  mergePr(ctx: HostCtx, number: number, opts: MergePrOptions): Promise<MergedPrResult>;
}

const GH_LIST_FIELDS = "number,title,url,state,isDraft,author,headRefName,baseRefName,updatedAt,reviewDecision,statusCheckRollup,mergeable,isCrossRepository";
const GH_VIEW_FIELDS = `${GH_LIST_FIELDS},body,comments,reviews,files`;

function normGhCheck(raw: any): PrCheckItem {
  const status = String(raw?.status ?? raw?.state ?? "").toUpperCase();
  const conc = String(raw?.conclusion ?? "").toUpperCase();
  const url = typeof raw?.detailsUrl === "string" ? raw.detailsUrl : typeof raw?.targetUrl === "string" ? raw.targetUrl : undefined;
  const norm: PrCheckItem["status"] =
    conc === "SUCCESS" || status === "SUCCESS" ? "SUCCESS"
    : ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(conc) || status === "FAILURE" || status === "ERROR" ? "FAILURE"
    : ["SKIPPED", "NEUTRAL", "STALE"].includes(conc) ? "NEUTRAL" : "PENDING";
  return { name: String(raw?.name ?? raw?.context ?? raw?.workflowName ?? "check"), status: norm, ...(url ? { url } : {}), ...(conc || status ? { detail: (conc || status).toLowerCase() } : {}) };
}

function normGhPr(raw: any): PrSummary {
  const { checksState, checksSummary } = summarizeChecks(Array.isArray(raw?.statusCheckRollup) ? raw.statusCheckRollup.map(normGhCheck) : []);
  const s = String(raw?.state ?? "OPEN").toUpperCase();
  const d = String(raw?.reviewDecision ?? "").toUpperCase();
  const m = String(raw?.mergeable ?? "").toUpperCase();
  const commentCount = Array.isArray(raw?.comments) ? raw.comments.length : typeof raw?.comments?.totalCount === "number" ? raw.comments.totalCount : undefined;
  return {
    host: "github", number: Number(raw?.number), title: String(raw?.title ?? ""), url: String(raw?.url ?? ""),
    state: s === "MERGED" ? "MERGED" : s === "CLOSED" ? "CLOSED" : "OPEN", isDraft: Boolean(raw?.isDraft),
    author: pickAuthor(raw?.author), headRefName: String(raw?.headRefName ?? ""), baseRefName: String(raw?.baseRefName ?? ""),
    ...(typeof raw?.updatedAt === "string" && raw.updatedAt ? { updatedAt: raw.updatedAt } : {}),
    reviewDecision: d === "APPROVED" || d === "CHANGES_REQUESTED" || d === "REVIEW_REQUIRED" ? d : "",
    checksState, ...(checksSummary ? { checksSummary } : {}),
    mergeable: m === "MERGEABLE" ? "MERGEABLE" : m === "CONFLICTING" ? "CONFLICTING" : "UNKNOWN",
    ...(commentCount !== undefined ? { commentCount } : {}),
    ...(typeof raw?.isCrossRepository === "boolean" ? { isCrossRepo: raw.isCrossRepository } : {}),
  };
}

function normGlabPipe(raw: any): { checksState: PrChecksState; checksSummary?: string; checks: PrCheckItem[] } {
  const pipe = raw?.head_pipeline ?? raw?.pipeline;
  if (!pipe) return { checksState: "NONE", checks: [] };
  const s = String(pipe.status ?? "").toLowerCase();
  const status: PrCheckItem["status"] = s === "success" ? "SUCCESS"
    : ["failed", "canceled", "cancelled"].includes(s) ? "FAILURE"
    : ["running", "pending", "created", "preparing", "waiting_for_resource"].includes(s) ? "PENDING" : "NEUTRAL";
  const checksState: PrChecksState = status === "NEUTRAL" ? "NONE" : status;
  return { checksState, checksSummary: `Pipeline ${s || "unknown"}`, checks: [{ name: `Pipeline #${pipe.id ?? ""}`.trim(), status, ...(typeof pipe.web_url === "string" ? { url: pipe.web_url } : {}), detail: s }] };
}

function normGlabMr(raw: any): PrSummary {
  const s = String(raw?.state ?? "opened").toLowerCase();
  const ms = String(raw?.detailed_merge_status ?? raw?.merge_status ?? "").toLowerCase();
  const { checksState, checksSummary } = normGlabPipe(raw);
  return {
    host: "gitlab", number: Number(raw?.iid ?? raw?.number), title: String(raw?.title ?? ""), url: String(raw?.web_url ?? raw?.url ?? ""),
    state: s === "merged" ? "MERGED" : s === "closed" ? "CLOSED" : "OPEN",
    isDraft: Boolean(raw?.draft || raw?.work_in_progress || /^(draft|wip):/i.test(String(raw?.title ?? ""))),
    author: pickAuthor(raw?.author), headRefName: String(raw?.source_branch ?? ""), baseRefName: String(raw?.target_branch ?? ""),
    ...(typeof raw?.updated_at === "string" ? { updatedAt: raw.updated_at } : {}),
    reviewDecision: raw?.approved ? "APPROVED" : ms === "not_approved" ? "REVIEW_REQUIRED" : "",
    checksState, ...(checksSummary ? { checksSummary } : {}),
    mergeable: raw?.has_conflicts || ms.includes("conflict") ? "CONFLICTING" : ms === "mergeable" || ms === "can_be_merged" ? "MERGEABLE" : "UNKNOWN",
    ...(typeof raw?.user_notes_count === "number" ? { commentCount: raw.user_notes_count } : {}),
  };
}

const azOrgArgs = (repo: PrRepoInfo) => ["--org", `https://dev.azure.com/${encodeURIComponent(repo.org!)}`, "--output", "json"];
const azProjectArgs = (repo: PrRepoInfo) => [...azOrgArgs(repo), "--project", repo.project!];

function normAzPr(raw: any, repo: PrRepoInfo): PrSummary {
  const number = Number(raw?.pullRequestId ?? raw?.number);
  const s = String(raw?.status ?? "active").toLowerCase();
  const ms = String(raw?.mergeStatus ?? "").toLowerCase();
  const revs: any[] = Array.isArray(raw?.reviewers) ? raw.reviewers : [];
  return {
    host: "azure", number, title: String(raw?.title ?? ""), url: `${repo.url}/pullrequest/${number}`,
    state: s === "completed" ? "MERGED" : s === "abandoned" ? "CLOSED" : "OPEN", isDraft: Boolean(raw?.isDraft),
    author: pickAuthor(raw?.createdBy),
    headRefName: String(raw?.sourceRefName ?? "").replace(/^refs\/heads\//, ""),
    baseRefName: String(raw?.targetRefName ?? "").replace(/^refs\/heads\//, ""),
    ...(typeof raw?.creationDate === "string" ? { updatedAt: raw.creationDate } : {}),
    reviewDecision: revs.some((r) => Number(r?.vote) <= -5) ? "CHANGES_REQUESTED" : revs.some((r) => Number(r?.vote) >= 5) ? "APPROVED" : revs.length ? "REVIEW_REQUIRED" : "",
    checksState: "NONE", mergeable: ms === "conflicts" ? "CONFLICTING" : ms === "succeeded" ? "MERGEABLE" : "UNKNOWN",
  };
}

function normBbPr(raw: any): PrSummary {
  const s = String(raw?.state ?? "OPEN").toUpperCase();
  const parts: any[] = Array.isArray(raw?.participants) ? raw.participants : [];
  return {
    host: "bitbucket", number: Number(raw?.id), title: String(raw?.title ?? ""), url: String(raw?.links?.html?.href ?? ""),
    state: s === "MERGED" ? "MERGED" : s === "DECLINED" || s === "SUPERSEDED" ? "CLOSED" : "OPEN",
    isDraft: Boolean(raw?.draft), author: pickAuthor(raw?.author),
    headRefName: String(raw?.source?.branch?.name ?? ""), baseRefName: String(raw?.destination?.branch?.name ?? ""),
    ...(typeof raw?.updated_on === "string" ? { updatedAt: raw.updated_on } : {}),
    reviewDecision: parts.some((p) => String(p?.state).toLowerCase() === "changes_requested") ? "CHANGES_REQUESTED" : parts.some((p) => p?.approved) ? "APPROVED" : "",
    checksState: "NONE", mergeable: "UNKNOWN",
    ...(typeof raw?.comment_count === "number" ? { commentCount: raw.comment_count } : {}),
  };
}

const basicAuthHeader = (user: string, pass: string): Record<string, string> => ({
  Authorization: `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}`,
});

const createdPrResult = (host: PrHost, url: string, number?: number): CreatedPr =>
  number !== undefined ? { host, url, number } : { host, url };

async function bbAuth(ctx: HostCtx): Promise<Record<string, string>> {
  const e = ctx.env ?? process.env;
  if (e.BITBUCKET_TOKEN) return { Authorization: `Bearer ${e.BITBUCKET_TOKEN}` };
  if (e.BITBUCKET_USERNAME && e.BITBUCKET_APP_PASSWORD) return basicAuthHeader(e.BITBUCKET_USERNAME, e.BITBUCKET_APP_PASSWORD);
  try {
    const res = await ctx.cli("git", ["credential", "fill"], { cwd: ctx.cwd, timeoutMs: 5_000, input: `protocol=https\nhost=${ctx.repo.hostname || "bitbucket.org"}\n\n` });
    let u = "", p = "";
    for (const l of res.stdout.split(/\r?\n/)) {
      if (l.startsWith("username=")) u = l.slice(9);
      else if (l.startsWith("password=")) p = l.slice(9);
    }
    if (u && p) return basicAuthHeader(u, p);
  } catch { /* unauthenticated */ }
  return {};
}

async function bbFetch(ctx: HostCtx, apiPath: string, init?: { method?: string; body?: unknown }): Promise<any> {
  const auth = await bbAuth(ctx);
  const url = `https://api.bitbucket.org/2.0/repositories/${encodeURIComponent(ctx.repo.org!)}/${encodeURIComponent(ctx.repo.repoName!)}${apiPath}`;
  const headers: Record<string, string> = { Accept: "application/json", ...auth };
  const body = init?.body !== undefined ? (headers["Content-Type"] = "application/json", JSON.stringify(init.body)) : undefined;
  const res = await ctx.http(url, { method: init?.method ?? "GET", headers, body });
  if (res.status === 401 || res.status === 403) {
    throw new PrProviderError("Bitbucket is not signed in. Authenticate git for bitbucket.org or set BITBUCKET_TOKEN.", "not-authenticated", { host: "bitbucket" });
  }
  if (!res.ok) throw new PrProviderError(`Bitbucket API error (HTTP ${res.status}): ${res.text.slice(0, 200)}`, "unknown", { host: "bitbucket" });
  return res.text.trim() ? parseJsonSafe(res.text, apiPath || "repository", "bitbucket") : {};
}

const cliJson = async (ctx: HostCtx, host: PrHost, args: string[], context: string, fallback = ""): Promise<any> => {
  const { stdout } = await ctx.cli(HOST_META[host].cmd, args, { cwd: ctx.cwd });
  return parseJsonSafe(stdout.trim() || fallback, context, host);
};

const ADAPTERS: Record<PrHost, HostAdapter> = {
  github: {
    async detectRepo(ctx) {
      const p = await cliJson(ctx, "github", ["repo", "view", "--json", "nameWithOwner,url,defaultBranchRef"], "repo view");
      const def = typeof p?.defaultBranchRef === "string" ? p.defaultBranchRef.trim() : str(p?.defaultBranchRef?.name, ctx.repo.defaultBranch);
      return { ...ctx.repo, nameWithOwner: str(p?.nameWithOwner, ctx.repo.nameWithOwner), url: p?.url ? stripUrlCredentials(str(p.url, ctx.repo.url)) : ctx.repo.url, defaultBranch: def || ctx.repo.defaultBranch };
    },
    async listPrs(ctx, opts) {
      const state = opts.state === "closed" || opts.state === "merged" || opts.state === "all" ? opts.state : "open";
      const args = ["pr", "list", "--state", state, "--limit", String(clampLimit(opts.limit)), "--json", GH_LIST_FIELDS];
      if (opts.search?.trim()) args.push("--search", opts.search.trim());
      const p = await cliJson(ctx, "github", args, "pr list", "[]");
      return Array.isArray(p) ? p.filter((x) => x && Number.isFinite(Number(x.number))).map(normGhPr) : [];
    },
    async getDetail(ctx, number) {
      const raw = await cliJson(ctx, "github", ["pr", "view", String(number), "--json", GH_VIEW_FIELDS], `pr #${number}`);
      const summary = normGhPr(raw);
      const checks: PrCheckItem[] = Array.isArray(raw?.statusCheckRollup) ? raw.statusCheckRollup.map(normGhCheck) : [];
      const rawComments: any[] = Array.isArray(raw?.comments) ? raw.comments : [];
      const baseCommentsCount = summary.commentCount ?? 0;
      const comments: PrCommentItem[] = rawComments.slice(-MAX_PR_COMMENTS).map((c: any) => ({
        author: pickAuthor(c?.author), body: String(c?.body ?? "").trim(), ...(typeof c?.createdAt === "string" ? { createdAt: c.createdAt } : {}),
      }));
      let inlineTotal = 0;
      if (ctx.repo.nameWithOwner?.includes("/")) {
        try {
          const apiArgs = [
            "api",
            ...(ctx.repo.hostname && ctx.repo.hostname !== "github.com" ? ["--hostname", ctx.repo.hostname] : []),
            `repos/${ctx.repo.nameWithOwner}/pulls/${number}/comments?sort=created&direction=desc&per_page=${MAX_PR_COMMENTS}`,
          ];
          const inline = await cliJson(ctx, "github", apiArgs, "pr review comments", "[]");
          if (Array.isArray(inline)) {
            for (const c of inline) {
              const body = String(c?.body ?? "").trim();
              if (!body) continue;
              inlineTotal++;
              comments.push({
                author: pickAuthor(c?.user), body, ...(typeof c?.created_at === "string" ? { createdAt: c.created_at } : {}),
                ...(typeof c?.path === "string" ? { path: c.path } : {}),
                ...(Number.isInteger(c?.line ?? c?.original_line) ? { line: Number(c.line ?? c.original_line) } : {}),
              });
            }
          }
        } catch { /* best-effort */ }
      }
      comments.sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
      const totalComments = baseCommentsCount + inlineTotal;
      return {
        ...summary, commentCount: totalComments, body: String(raw?.body ?? ""), comments: comments.slice(-MAX_PR_COMMENTS), totalComments,
        reviews: Array.isArray(raw?.reviews) ? raw.reviews.map((r: any) => ({ author: pickAuthor(r?.author), state: String(r?.state ?? ""), body: String(r?.body ?? "").trim(), ...(typeof r?.submittedAt === "string" ? { submittedAt: r.submittedAt } : {}) })) : [],
        checks, files: Array.isArray(raw?.files) ? raw.files.map((f: any) => String(f?.path ?? f ?? "")).filter(Boolean) : [],
      };
    },
    async findForBranch(ctx, branch) {
      const p = await cliJson(ctx, "github", ["pr", "list", "--head", branch, "--state", "all", "--limit", "5", "--json", GH_LIST_FIELDS], "pr list", "[]");
      return Array.isArray(p) && p.length ? pickBranchPr(p.filter((x) => x && Number.isFinite(Number(x.number))).map(normGhPr)) : undefined;
    },
    async createPr(ctx, opts) {
      const args = ["pr", "create", "--head", opts.head, "--title", opts.title, "--body", opts.body ?? "", ...(opts.base ? ["--base", opts.base] : []), ...(opts.draft ? ["--draft"] : [])];
      const { stdout } = await ctx.cli("gh", args, { cwd: ctx.cwd });
      const url = extractUrlFromLines(stdout, /^https?:\/\/\S+\/pull\/\d+/i);
      return createdPrResult("github", url, parsePrNumberFromUrl(url));
    },
    async mergePr(ctx, number, opts) {
      const flag = opts.method === "squash" ? "--squash" : opts.method === "rebase" ? "--rebase" : "--merge";
      await ctx.cli("gh", ["pr", "merge", String(number), flag, ...(opts.deleteBranch ? ["--delete-branch"] : [])], { cwd: ctx.cwd });
      return { merged: true, message: `Merged pull request #${number}.` };
    },
  },

  gitlab: {
    async detectRepo(ctx) {
      const p = await cliJson(ctx, "gitlab", ["repo", "view", "-F", "json"], "repo view");
      return { ...ctx.repo, nameWithOwner: str(p?.path_with_namespace, ctx.repo.nameWithOwner), url: p?.web_url ? stripUrlCredentials(str(p.web_url, ctx.repo.url)) : ctx.repo.url, defaultBranch: str(p?.default_branch, ctx.repo.defaultBranch) };
    },
    async listPrs(ctx, opts) {
      const args = ["mr", "list", "-F", "json", "--per-page", String(clampLimit(opts.limit)),
        ...(opts.state === "closed" ? ["--closed"] : opts.state === "merged" ? ["--merged"] : opts.state === "all" ? ["--all"] : []),
        ...(opts.search?.trim() ? ["--search", opts.search.trim()] : [])];
      const p = await cliJson(ctx, "gitlab", args, "mr list", "[]");
      return Array.isArray(p) ? p.filter((x) => x && Number.isFinite(Number(x.iid ?? x.number))).map(normGlabMr) : [];
    },
    async getDetail(ctx, number) {
      const raw = await cliJson(ctx, "gitlab", ["mr", "view", String(number), "--comments", "-F", "json"], `mr !${number}`);
      const rawNotes: any[] = Array.isArray(raw?.Notes) ? raw.Notes : Array.isArray(raw?.notes) ? raw.notes : [];
      const userNotes = rawNotes.filter((n) => !n?.system && String(n?.body ?? "").trim());
      const comments: PrCommentItem[] = userNotes.slice(-MAX_PR_COMMENTS).map((n) => ({
        author: pickAuthor(n?.author), body: String(n?.body ?? "").trim(),
        ...(typeof n?.created_at === "string" ? { createdAt: n.created_at } : {}),
        ...(typeof n?.position?.new_path === "string" ? { path: n.position.new_path } : {}),
        ...(Number.isInteger(n?.position?.new_line) ? { line: Number(n.position.new_line) } : {}),
        ...(typeof n?.resolved === "boolean" ? { resolved: n.resolved } : {}),
      }));
      const totalComments = typeof raw?.user_notes_count === "number" ? Math.max(raw.user_notes_count, userNotes.length) : userNotes.length;
      return {
        ...normGlabMr(raw), commentCount: totalComments, body: String(raw?.description ?? ""), comments, totalComments, reviews: [],
        checks: normGlabPipe(raw).checks, files: Array.isArray(raw?.changes) ? raw.changes.map((c: any) => String(c?.new_path ?? c?.old_path ?? "")).filter(Boolean) : [],
      };
    },
    async findForBranch(ctx, branch) {
      const p = await cliJson(ctx, "gitlab", ["mr", "list", "--source-branch", branch, "--all", "-F", "json", "--per-page", "5"], "mr list", "[]");
      return Array.isArray(p) && p.length ? pickBranchPr(p.filter((x) => x && Number.isFinite(Number(x.iid ?? x.number))).map(normGlabMr)) : undefined;
    },
    async createPr(ctx, opts) {
      const args = ["mr", "create", "--source-branch", opts.head, "--title", opts.title, "--description", opts.body ?? "", "--no-editor", "--yes",
        ...(opts.base ? ["--target-branch", opts.base] : []), ...(opts.draft ? ["--draft"] : [])];
      const { stdout } = await ctx.cli("glab", args, { cwd: ctx.cwd });
      const url = extractUrlFromLines(stdout, /^https?:\/\/\S+\/-\/merge_requests\/\d+/i);
      return createdPrResult("gitlab", url, parsePrNumberFromUrl(url));
    },
    async mergePr(ctx, number, opts) {
      const args = ["mr", "merge", String(number), "--yes",
        ...(opts.method === "squash" ? ["--squash"] : opts.method === "rebase" ? ["--rebase"] : []),
        ...(opts.deleteBranch ? ["--remove-source-branch"] : [])];
      await ctx.cli("glab", args, { cwd: ctx.cwd });
      return { merged: true, message: `Merged merge request !${number}.` };
    },
  },

  azure: {
    async detectRepo(ctx) {
      const p = await cliJson(ctx, "azure", ["repos", "show", "--repository", ctx.repo.repoName!, ...azProjectArgs(ctx.repo)], "repos show");
      const def = typeof p?.defaultBranch === "string" ? p.defaultBranch.replace(/^refs\/heads\//, "") : "";
      return { ...ctx.repo, url: p?.webUrl ? stripUrlCredentials(str(p.webUrl, ctx.repo.url)) : ctx.repo.url, defaultBranch: def || ctx.repo.defaultBranch };
    },
    async listPrs(ctx, opts) {
      const status = opts.state === "closed" ? "abandoned" : opts.state === "merged" ? "completed" : opts.state === "all" ? "all" : "active";
      const p = await cliJson(ctx, "azure", ["repos", "pr", "list", "--repository", ctx.repo.repoName!, "--status", status, "--top", String(clampLimit(opts.limit)), ...azProjectArgs(ctx.repo)], "pr list", "[]");
      const prs = Array.isArray(p) ? p.filter((x) => x && Number.isFinite(Number(x.pullRequestId))).map((x) => normAzPr(x, ctx.repo)) : [];
      return filterSearch(prs, opts.search);
    },
    async getDetail(ctx, number) {
      const raw = await cliJson(ctx, "azure", ["repos", "pr", "show", "--id", String(number), ...azOrgArgs(ctx.repo)], `pr #${number}`);
      const checks: PrCheckItem[] = [];
      try {
        const list = await cliJson(ctx, "azure", ["repos", "pr", "policy", "list", "--id", String(number), ...azOrgArgs(ctx.repo)], "pr policy list", "[]");
        if (Array.isArray(list)) {
          for (const p of list) {
            const s = String(p?.status ?? "").toLowerCase();
            checks.push({ name: String(p?.configuration?.type?.displayName ?? "Policy"), status: s === "approved" ? "SUCCESS" : s === "rejected" || s === "broken" ? "FAILURE" : "PENDING", detail: s });
          }
        }
      } catch { /* best-effort */ }
      const { checksState, checksSummary } = summarizeChecks(checks);
      const reviews: PrReviewItem[] = Array.isArray(raw?.reviewers) ? raw.reviewers.map((r: any) => ({
        author: pickAuthor(r), state: Number(r?.vote) >= 5 ? "APPROVED" : Number(r?.vote) <= -5 ? "CHANGES_REQUESTED" : "COMMENTED", body: "",
      })) : [];
      return { ...normAzPr(raw, ctx.repo), checksState, ...(checksSummary ? { checksSummary } : {}), body: String(raw?.description ?? ""), comments: [], totalComments: 0, reviews, checks, files: [] };
    },
    async findForBranch(ctx, branch) {
      const p = await cliJson(ctx, "azure", ["repos", "pr", "list", "--repository", ctx.repo.repoName!, "--source-branch", branch, "--status", "all", "--top", "5", ...azProjectArgs(ctx.repo)], "pr list", "[]");
      return Array.isArray(p) && p.length ? pickBranchPr(p.map((x) => normAzPr(x, ctx.repo))) : undefined;
    },
    async createPr(ctx, opts) {
      const args = ["repos", "pr", "create", "--repository", ctx.repo.repoName!, "--source-branch", opts.head, "--title", opts.title, "--description", opts.body ?? "", ...azProjectArgs(ctx.repo),
        ...(opts.base ? ["--target-branch", opts.base] : []), ...(opts.draft ? ["--draft", "true"] : [])];
      const raw = await cliJson(ctx, "azure", args, "pr create");
      const n = Number(raw?.pullRequestId), valid = Number.isInteger(n) && n > 0 ? n : undefined;
      return createdPrResult("azure", valid ? `${ctx.repo.url}/pullrequest/${valid}` : ctx.repo.url, valid);
    },
    async mergePr(ctx, number, opts) {
      await ctx.cli("az", ["repos", "pr", "update", "--id", String(number), "--status", "completed", ...azOrgArgs(ctx.repo),
        ...(opts.method === "squash" ? ["--squash", "true"] : []), ...(opts.deleteBranch ? ["--delete-source-branch", "true"] : [])], { cwd: ctx.cwd });
      return { merged: true, message: `Completed pull request #${number}.` };
    },
  },

  bitbucket: {
    async detectRepo(ctx) {
      const p = await bbFetch(ctx, "");
      return {
        ...ctx.repo,
        defaultBranch: typeof p?.mainbranch?.name === "string" ? p.mainbranch.name : ctx.repo.defaultBranch,
        url: typeof p?.links?.html?.href === "string" ? stripUrlCredentials(p.links.html.href) : ctx.repo.url,
      };
    },
    async listPrs(ctx, opts) {
      const qs = new URLSearchParams({ pagelen: String(Math.min(50, clampLimit(opts.limit))) });
      const states = opts.state === "closed" ? ["DECLINED"] : opts.state === "merged" ? ["MERGED"] : opts.state === "all" ? ["OPEN", "MERGED", "DECLINED"] : ["OPEN"];
      for (const s of states) qs.append("state", s);
      const data = await bbFetch(ctx, `/pullrequests?${qs.toString()}`);
      const vals: any[] = Array.isArray(data?.values) ? data.values : [];
      return filterSearch(vals.filter((v) => v && Number.isFinite(Number(v.id))).map(normBbPr), opts.search);
    },
    async getDetail(ctx, number) {
      const raw = await bbFetch(ctx, `/pullrequests/${number}`);
      const checks: PrCheckItem[] = [];
      try {
        const st = await bbFetch(ctx, `/pullrequests/${number}/statuses?pagelen=30`);
        for (const s of (Array.isArray(st?.values) ? st.values : [])) {
          const code = String(s?.state ?? "").toUpperCase();
          checks.push({
            name: String(s?.name ?? s?.key ?? "Build"),
            status: code === "SUCCESSFUL" ? "SUCCESS" : code === "FAILED" || code === "STOPPED" ? "FAILURE" : "PENDING",
            ...(typeof s?.url === "string" ? { url: s.url } : {}), detail: code.toLowerCase(),
          });
        }
      } catch { /* best-effort */ }
      const { checksState, checksSummary } = summarizeChecks(checks);
      const comments: PrCommentItem[] = [];
      try {
        const cm = await bbFetch(ctx, `/pullrequests/${number}/comments?pagelen=${MAX_PR_COMMENTS}`);
        for (const c of (Array.isArray(cm?.values) ? cm.values : [])) {
          const body = !c?.deleted ? String(c?.content?.raw ?? "").trim() : "";
          if (!body) continue;
          comments.push({
            author: pickAuthor(c?.user), body, ...(typeof c?.created_on === "string" ? { createdAt: c.created_on } : {}),
            ...(typeof c?.inline?.path === "string" ? { path: c.inline.path } : {}),
            ...(Number.isInteger(c?.inline?.to) ? { line: Number(c.inline.to) } : {}),
          });
        }
      } catch { /* best-effort */ }
      return { ...normBbPr(raw), checksState, ...(checksSummary ? { checksSummary } : {}), body: String(raw?.description ?? ""), comments, totalComments: comments.length, reviews: [], checks, files: [] };
    },
    async findForBranch(ctx, branch) {
      return pickBranchPr(await ADAPTERS.bitbucket.listPrs(ctx, { state: "all", limit: 50 }), branch);
    },
    async createPr(ctx, opts) {
      const body = { title: opts.title, description: opts.body ?? "", source: { branch: { name: opts.head } }, ...(opts.base ? { destination: { branch: { name: opts.base } } } : {}), ...(opts.draft ? { draft: true } : {}) };
      const raw = await bbFetch(ctx, "/pullrequests", { method: "POST", body });
      const n = Number(raw?.id), url = String(raw?.links?.html?.href ?? "");
      return createdPrResult("bitbucket", url, Number.isInteger(n) && n > 0 ? n : undefined);
    },
    async mergePr(ctx, number, opts) {
      const merge_strategy = opts.method === "squash" ? "squash" : opts.method === "rebase" ? "fast_forward" : "merge_commit";
      await bbFetch(ctx, `/pullrequests/${number}/merge`, { method: "POST", body: { merge_strategy, close_source_branch: Boolean(opts.deleteBranch) } });
      return { merged: true, message: `Merged pull request #${number}.` };
    },
  },
};

// ---------------------------------------------------------------------------
// Public unified operations
// ---------------------------------------------------------------------------

function makeCtx(cwd: string, repo: PrRepoInfo, runners: PrRunners): HostCtx {
  return {
    cwd, repo, env: runners.env,
    cli: runners.cli ?? ((cmd, args, o) => runPrCli(cmd, args, o, runners.env)),
    http: runners.http ?? runPrHttp,
  };
}

/** Detects the PR host and repository info for `cwd`. Never throws on expected unavailability. */
export async function detectPrRepo(cwd: string, hostOverride: PrHostSetting = "auto", runners: PrRunners = {}): Promise<PrDetectResult> {
  if (!cwd?.trim()) return { repo: undefined, error: "No repository folder is open.", errorKind: "not-supported-repo" };
  const gitRun = runners.git ?? ((dir, args) => git(dir, args));
  let remote = "origin", url = "";
  try { url = (await gitRun(cwd, ["remote", "get-url", "origin"])).trim(); }
  catch {
    try {
      const remotes = (await gitRun(cwd, ["remote"])).split(/\r?\n/).map((r) => r.trim()).filter(Boolean);
      if (remotes.length) { remote = remotes[0]; url = (await gitRun(cwd, ["remote", "get-url", remote])).trim(); }
    } catch {
      return { error: "This folder is not connected to a Git remote.", errorKind: "not-supported-repo" };
    }
  }
  if (!url) return { error: "This folder has no Git remote configured.", errorKind: "not-supported-repo" };
  const parsed = parsePrRemoteUrl(url, hostOverride, remote);
  if (!parsed) return { error: "Remote host is not recognized for PRs. Set `entomatical.pr.host` for self-hosted GitHub/GitLab.", errorKind: "not-supported-repo" };
  try {
    const sym = (await gitRun(cwd, ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`])).trim();
    if (sym.startsWith(`${remote}/`) && sym.length > remote.length + 1) parsed.defaultBranch = sym.slice(remote.length + 1);
  } catch { /* fallback */ }

  const ctx = makeCtx(cwd, parsed, runners);
  try { return { repo: await ADAPTERS[parsed.host].detectRepo(ctx) }; }
  catch (err) {
    const c = classifyCliError(HOST_META[parsed.host].cmd, err, parsed.host);
    return { repo: undefined, error: c.message, errorKind: c.kind };
  }
}

async function runHostOp<T>(
  cwd: string,
  hostOverride: PrHostSetting | undefined,
  runners: PrRunners,
  knownRepo: PrRepoInfo | undefined,
  fn: (adapter: HostAdapter, ctx: HostCtx) => Promise<T>,
): Promise<T> {
  let repo = knownRepo;
  if (!repo) {
    const d = await detectPrRepo(cwd, hostOverride ?? "auto", runners);
    if (!d.repo) throw new PrProviderError(d.error ?? "No supported PR host detected.", d.errorKind ?? "not-supported-repo");
    repo = d.repo;
  }
  try {
    return await fn(ADAPTERS[repo.host], makeCtx(cwd, repo, runners));
  } catch (err) {
    if (err instanceof PrProviderError) throw err;
    const c = classifyCliError(HOST_META[repo.host].cmd, err, repo.host);
    throw new PrProviderError(c.message, c.kind, { host: repo.host });
  }
}

export const listPrs = (cwd: string, opts: ListPrsOptions = {}, runners: PrRunners = {}, knownRepo?: PrRepoInfo) =>
  runHostOp(cwd, opts.hostOverride, runners, knownRepo, (a, ctx) => a.listPrs(ctx, opts));

export const fetchPrDetail = (cwd: string, number: number, hostOverride: PrHostSetting = "auto", runners: PrRunners = {}, knownRepo?: PrRepoInfo) => {
  if (!Number.isInteger(number) || number <= 0) return Promise.reject(new PrProviderError("Invalid pull request number.", "unknown"));
  return runHostOp(cwd, hostOverride, runners, knownRepo, (a, ctx) => a.getDetail(ctx, number));
};

export const findPrForBranch = (cwd: string, branch: string, hostOverride: PrHostSetting = "auto", runners: PrRunners = {}, knownRepo?: PrRepoInfo) => {
  const head = branch?.trim();
  return head ? runHostOp(cwd, hostOverride, runners, knownRepo, (a, ctx) => a.findForBranch(ctx, head)) : Promise.resolve(undefined);
};

export const createPr = (cwd: string, opts: CreatePrOptions, runners: PrRunners = {}, knownRepo?: PrRepoInfo) => {
  const head = opts.head?.trim(), title = opts.title?.trim();
  if (!head) return Promise.reject(new PrProviderError("A head branch is required to create a pull request.", "unknown"));
  if (!title) return Promise.reject(new PrProviderError("A title is required to create a pull request.", "unknown"));
  return runHostOp(cwd, opts.hostOverride, runners, knownRepo, (a, ctx) => a.createPr(ctx, { ...opts, head, title, base: opts.base?.trim() || undefined }));
};

export const mergePr = (cwd: string, number: number, opts: MergePrOptions = {}, runners: PrRunners = {}, knownRepo?: PrRepoInfo) => {
  if (!Number.isInteger(number) || number <= 0) return Promise.reject(new PrProviderError("Invalid pull request number.", "unknown"));
  return runHostOp(cwd, opts.hostOverride, runners, knownRepo, (a, ctx) => a.mergePr(ctx, number, opts));
};

/** Formats a fetched PR/MR detail into a strictly bounded markdown prompt/context block. */
export function formatPrContext(detail: PrDetail, mode: "review" | "work" | "comments", maxChars = DEFAULT_PR_CONTEXT_MAX_CHARS): string {
  const budget = Math.max(0, Math.floor(Number.isFinite(maxChars) ? maxChars : DEFAULT_PR_CONTEXT_MAX_CHARS));
  if (budget === 0) return "";
  const prefix = prDisplayPrefix(detail.host), label = `${prShortTerm(detail.host)} ${prefix}${detail.number}`;
  const title = detail.title.replace(/[\r\n]+/g, " ").trim();
  const intro = mode === "review"
    ? `Review ${label}: ${title}\n\nInspect the changes on branch \`${detail.headRefName}\` against \`${detail.baseRefName}\` (read-only). Report bugs, regressions, edge cases, and missing tests with file paths and line numbers.`
    : mode === "work"
      ? `Work on ${label}: ${title}\n\nYou are checked out on the PR branch \`${detail.headRefName}\` (targeting \`${detail.baseRefName}\`). Address any open review comments and failing checks below, commit your changes on this branch, and summarize what you changed.`
      : `Latest review feedback from ${label} (${title}):`;

  const metaLines = [
    `${prTerm(detail.host)}: ${prefix}${detail.number}${title ? ` ${title}` : ""}${detail.url ? ` (${detail.url})` : ""}`,
    `Host: ${prHostLabel(detail.host)} · Author: ${detail.author} · Branch: ${detail.headRefName} → ${detail.baseRefName}`,
    `State: ${detail.isDraft ? "DRAFT" : detail.state}${detail.reviewDecision ? ` · Review: ${detail.reviewDecision}` : ""}${detail.checksSummary ? ` · Checks: ${detail.checksSummary}` : ""}`,
    ...(detail.mergeable === "CONFLICTING" ? ["Mergeable: CONFLICTING (has merge conflicts with base branch)"] : []),
  ];
  const parts: string[] = [intro, "", metaLines.join("\n")];
  const failing = detail.checks.filter((c) => c.status === "FAILURE");
  if (failing.length) parts.push("", "Failing checks:", ...failing.map((c) => `- ${c.name}${c.detail ? ` (${c.detail})` : ""}${c.url ? ` ${c.url}` : ""}`));
  if (mode !== "comments" && detail.files.length) {
    const shown = detail.files.slice(0, 40), more = detail.files.length > shown.length ? `\n (+${detail.files.length - shown.length} more)` : "";
    parts.push("", `Changed files (${detail.files.length}):`, shown.map((f) => `- ${f}`).join("\n") + more);
  }
  const headBlock = parts.join("\n");
  if (headBlock.length >= budget) return truncateText(headBlock, budget);

  let result = headBlock;
  if (mode !== "comments") {
    const bodyRaw = detail.body.trim(), descHeader = "\n\nDescription:\n", remaining = budget - result.length - descHeader.length;
    if (remaining > 40) {
      const reserve = detail.comments.length || detail.reviews.some((r) => r.body) ? Math.min(Math.floor(remaining * 0.5), 5_000) : 0;
      result += `${descHeader}${bodyRaw ? truncateText(bodyRaw, Math.max(80, remaining - reserve)) : "(none)"}`;
    }
  }
  const feedback = [
    ...detail.reviews.filter((r) => r.body).map((r) => `- [Review ${r.state}] ${r.author}${r.submittedAt ? `, ${r.submittedAt.slice(0, 10)}` : ""}: ${truncateText(r.body.replace(/\r\n/g, "\n"), COMMENT_CAP)}`),
    ...detail.comments.map((c) => `- ${c.author}${c.createdAt ? `, ${c.createdAt.slice(0, 10)}` : ""}${c.path ? ` (${c.path}${c.line ? `:${c.line}` : ""}${c.resolved ? ", resolved" : ""})` : ""}: ${truncateText(c.body.replace(/\r\n/g, "\n"), COMMENT_CAP)}`),
  ];
  if (feedback.length) {
    result += fitNewestLines(feedback, budget - result.length, (omitted) => `\n\nReview comments${omitted ? ` (${omitted} older not shown)` : ""}:`);
  } else if (mode === "comments") {
    result += "\n\nNo review comments found on this PR yet.";
  }
  return result.length > budget ? truncateText(result, budget) : result;
}

/** Returns the remote refspec for fetching a PR head (supports fork PRs as well as same-repo branches). */
export function prFetchRefCandidates(host: PrHost, number: number, headRefName?: string): string[] {
  const refs: string[] = [];
  if (headRefName?.trim()) refs.push(`refs/heads/${headRefName.trim()}`);
  const ref = HOST_META[host]?.ref?.(number);
  if (ref) refs.push(ref);
  return refs;
}

// ---------------------------------------------------------------------------
// Shared PR preview helpers (used by PrBoard & GithubBoard)
// ---------------------------------------------------------------------------

export interface SharedPrCommit { sha: string; subject: string }
export interface SharedBranchGitState {
  head?: string; commits: SharedPrCommit[]; dirty?: boolean; pushed: boolean;
  unpushedCount?: number; baseChoices: string[]; warnings: string[]; error?: string;
}

export function parseCommitLog(raw: string): SharedPrCommit[] {
  const commits: SharedPrCommit[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    const sep = t.indexOf("\t") > 0 ? t.indexOf("\t") : t.indexOf(" ");
    commits.push(sep > 0 ? { sha: t.slice(0, sep).trim(), subject: t.slice(sep + 1).trim() } : { sha: t, subject: "" });
  }
  return commits;
}

export function buildProposedPrBody(
  task: { summary?: string; prompt?: string; github?: { issueNumber?: number } },
  commits: SharedPrCommit[],
): string {
  const sections: string[] = [];
  const summary = task.summary?.trim(), prompt = task.prompt?.trim();
  if (summary) sections.push(`## Summary\n\n${summary}`);
  else if (prompt) sections.push(`## Summary\n\n${prompt.length > 1_200 ? `${prompt.slice(0, 1_200).trimEnd()}…` : prompt}`);
  if (task.github?.issueNumber && Number.isInteger(task.github.issueNumber) && task.github.issueNumber > 0) {
    sections.push(`Refs #${task.github.issueNumber}`);
  }
  if (commits.length) sections.push(`## Commits\n\n${commits.map((c) => `- \`${c.sha}\` ${c.subject || "(no subject)"}`).join("\n")}`);
  return sections.join("\n\n").trim();
}

export async function inspectPrBranch(opts: {
  gitRun: PrGitRunner; gitCwd: string; branch?: string; base: string; defaultBase: string;
  remote: string; baseRefs: string[]; collectBaseChoices?: boolean;
  dirtyMsg: string; unpushedMsg: (head: string, count?: number) => string;
}): Promise<SharedBranchGitState> {
  const warnings: string[] = [];
  let head = opts.branch?.trim() ?? "";
  if (!head) {
    try { head = (await opts.gitRun(opts.gitCwd, ["rev-parse", "--abbrev-ref", "HEAD"])).trim(); }
    catch (err) { return { commits: [], pushed: false, baseChoices: [opts.defaultBase], warnings, error: `Could not determine the current git branch: ${errMsg(err)}` }; }
  }
  if (!head || head === "HEAD") {
    return { commits: [], pushed: false, baseChoices: [opts.defaultBase], warnings, error: "No branch is checked out for this task (HEAD is detached)." };
  }

  const baseSet = new Set<string>([opts.base, opts.defaultBase]);
  if (opts.collectBaseChoices) {
    try {
      const raw = await opts.gitRun(opts.gitCwd, ["for-each-ref", "--format=%(refname:short)", `refs/remotes/${opts.remote}`]);
      const prefix = `${opts.remote}/`;
      for (const line of raw.split(/\r?\n/)) {
        const ref = line.trim();
        if (!ref || ref === `${prefix}HEAD` || !ref.startsWith(prefix)) continue;
        const name = ref.slice(prefix.length);
        if (name && name !== head && !name.startsWith("task/")) baseSet.add(name);
        if (baseSet.size >= 25) break;
      }
    } catch { /* fallback */ }
  }
  const baseChoices = [...baseSet];
  if (head === opts.base) return { head, commits: [], pushed: false, baseChoices, warnings };

  let commits: SharedPrCommit[] = [], logRead = false;
  for (const ref of opts.baseRefs) {
    try {
      commits = parseCommitLog(await opts.gitRun(opts.gitCwd, ["log", "--no-merges", "--format=%h%x09%s", "-n", "25", `${ref}..${head}`]));
      logRead = true;
      break;
    } catch { /* try next */ }
  }
  if (!logRead) warnings.push(`Could not list commits between '${opts.base}' and '${head}'.`);
  else if (!commits.length) warnings.push(`No commits found on '${head}' ahead of '${opts.base}'.`);

  let dirty: boolean | undefined;
  try {
    dirty = (await opts.gitRun(opts.gitCwd, ["status", "--porcelain"])).trim().length > 0;
    if (dirty) warnings.push(opts.dirtyMsg);
  } catch { /* best-effort */ }

  let pushed = false, remoteRef = "", unpushedCount: number | undefined;
  try {
    remoteRef = (await opts.gitRun(opts.gitCwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", `${head}@{upstream}`])).trim();
    pushed = remoteRef.length > 0;
  } catch {
    try {
      await opts.gitRun(opts.gitCwd, ["show-ref", "--verify", "--quiet", `refs/remotes/${opts.remote}/${head}`]);
      remoteRef = `${opts.remote}/${head}`;
      pushed = true;
    } catch { pushed = false; }
  }
  if (pushed && remoteRef) {
    try {
      const n = Number((await opts.gitRun(opts.gitCwd, ["rev-list", "--count", `${remoteRef}..${head}`])).trim());
      if (Number.isFinite(n) && n >= 0) unpushedCount = n;
    } catch { /* best-effort */ }
  } else {
    unpushedCount = commits.length;
  }
  if (!pushed || (unpushedCount && unpushedCount > 0)) {
    const msg = opts.unpushedMsg(head, pushed ? unpushedCount : undefined);
    if (msg) warnings.push(msg);
  }
  return { head, commits, dirty, pushed, unpushedCount, baseChoices, warnings };
}
