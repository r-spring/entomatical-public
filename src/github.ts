/**
 * Pure, testable GitHub CLI (`gh`) wrapper for FR-21 (GitHub Issue & PR Link).
 * Delegates CLI execution, error classification, JSON parsing, URL parsing, and text bounding to `src/pr-provider.ts`.
 */
import {
  classifyCliError,
  extractUrlFromLines,
  fitNewestLines,
  parseJsonSafe,
  parsePrNumberFromUrl,
  pickAuthor,
  PrProviderError,
  runPrCli,
  truncateText,
} from "./pr-provider";

export const DEFAULT_GH_TIMEOUT_MS = 20_000;
export const DEFAULT_ISSUE_LIMIT = 30;
export const MAX_ISSUE_LIMIT = 100;
export const MAX_ISSUE_COMMENTS = 15;
export const DEFAULT_CONTEXT_MAX_CHARS = 12_000;
const COMMENT_CAP = 1_200;

export type GithubErrorKind = "not-installed" | "not-authenticated" | "not-github-repo" | "timeout" | "unknown";
export interface GhRunOptions { cwd: string; timeoutMs?: number; signal?: AbortSignal }
export interface GhRunResult { stdout: string; stderr: string }
export type GhRunner = (args: string[], opts: GhRunOptions) => Promise<GhRunResult>;

export interface GithubRepoInfo { nameWithOwner: string; url: string; defaultBranch: string }
export interface GithubDetectResult { repo?: GithubRepoInfo; error?: string; errorKind?: GithubErrorKind }
export interface GithubIssueSummary { number: number; title: string; url: string; state: string; labels: string[]; updatedAt?: string }
export interface GithubIssueComment { author: string; body: string; createdAt?: string }
export interface GithubIssueDetail extends GithubIssueSummary { body: string; comments: GithubIssueComment[]; totalComments?: number }
export interface GithubPrSummary { number: number; title: string; url: string; state: string; isDraft?: boolean; headRefName?: string; baseRefName?: string }
export interface ListGithubIssuesOptions { limit?: number; search?: string; state?: "open" | "closed" | "all" }
export interface CreateGithubPrOptions { head: string; base?: string; title: string; body: string; draft?: boolean }
export interface CreatedGithubPr { url: string; number?: number }

export class GhCliError extends Error {
  readonly kind: GithubErrorKind;
  readonly code?: string | number;
  readonly stderr?: string;
  readonly stdout?: string;

  constructor(message: string, kind: GithubErrorKind, extra?: { code?: string | number; stderr?: string; stdout?: string }) {
    super(message);
    this.name = "GhCliError";
    this.kind = kind;
    this.code = extra?.code;
    this.stderr = extra?.stderr;
    this.stdout = extra?.stdout;
  }
}

export { parsePrNumberFromUrl };

/** Classifies an error from `gh` (or an injected test runner) into a clear, human-readable category. */
export function classifyGhError(err: unknown): { kind: GithubErrorKind; message: string } {
  if (err instanceof GhCliError) return { kind: err.kind, message: err.message };
  const c = classifyCliError("gh", err, "github");
  if (c.kind === "not-supported-repo") return { kind: "not-github-repo", message: "This folder is not connected to a GitHub repository." };
  if (c.kind === "timeout") return { kind: "timeout", message: "GitHub CLI (gh) timed out while contacting GitHub." };
  if (c.kind === "not-authenticated") return { kind: "not-authenticated", message: "GitHub CLI (gh) is not signed in. Run `gh auth login` to authenticate." };
  if (c.kind === "not-installed") return { kind: "not-installed", message: c.message };
  return { kind: "unknown", message: c.message.startsWith("GitHub CLI (gh): ") ? `GitHub CLI error: ${c.message.slice(17)}` : c.message };
}

function toGhError(err: unknown): GhCliError {
  if (err instanceof GhCliError) return err;
  if (err instanceof PrProviderError && err.kind === "timeout") {
    return new GhCliError(err.message.replace(/^gh /, "GitHub CLI (gh) "), "timeout", { code: err.code, stderr: err.stderr });
  }
  const c = classifyGhError(err);
  const extra = err instanceof PrProviderError ? { code: err.code, stderr: err.stderr } : undefined;
  return new GhCliError(c.message, c.kind, extra);
}

async function wrapGh<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); }
  catch (err) { throw toGhError(err); }
}

function parseGhJson(raw: string, context: string): any {
  try { return parseJsonSafe(raw, context, "github"); }
  catch { throw new GhCliError(`GitHub CLI returned invalid JSON for ${context}.`, "unknown"); }
}

/** Default `gh` CLI runner using `child_process.execFile` with array arguments only (no shell). */
export function runGh(args: string[], opts: GhRunOptions): Promise<GhRunResult> {
  return wrapGh(() => runPrCli("gh", args, { ...opts, timeoutMs: opts.timeoutMs ?? DEFAULT_GH_TIMEOUT_MS }));
}

function normalizeIssueSummary(raw: any): GithubIssueSummary {
  const labels = Array.isArray(raw?.labels)
    ? raw.labels.map((e: any) => (typeof e === "string" ? e : typeof e?.name === "string" ? e.name : "").trim()).filter(Boolean)
    : [];
  return {
    number: Number(raw?.number), title: String(raw?.title ?? ""), url: String(raw?.url ?? ""), state: String(raw?.state ?? ""), labels,
    ...(typeof raw?.updatedAt === "string" && raw.updatedAt ? { updatedAt: raw.updatedAt } : {}),
  };
}

function normalizePrSummary(raw: any): GithubPrSummary {
  return {
    number: Number(raw?.number), title: String(raw?.title ?? ""), url: String(raw?.url ?? ""), state: String(raw?.state ?? ""),
    ...(typeof raw?.isDraft === "boolean" ? { isDraft: raw.isDraft } : {}),
    ...(typeof raw?.headRefName === "string" && raw.headRefName ? { headRefName: raw.headRefName } : {}),
    ...(typeof raw?.baseRefName === "string" && raw.baseRefName ? { baseRefName: raw.baseRefName } : {}),
  };
}

/** Detects whether `cwd` belongs to a GitHub repository reachable through `gh`. */
export async function detectGithubRepo(cwd: string, run: GhRunner = runGh): Promise<GithubDetectResult> {
  if (!cwd?.trim()) return { repo: undefined, error: "No repository folder is open.", errorKind: "not-github-repo" };
  try {
    const { stdout } = await run(["repo", "view", "--json", "nameWithOwner,url,defaultBranchRef"], { cwd });
    const parsed = parseGhJson(stdout, "repo view");
    const nameWithOwner = typeof parsed?.nameWithOwner === "string" ? parsed.nameWithOwner.trim() : "";
    const url = typeof parsed?.url === "string" ? parsed.url.trim() : "";
    const defaultBranch = typeof parsed?.defaultBranchRef === "string"
      ? parsed.defaultBranchRef.trim()
      : typeof parsed?.defaultBranchRef?.name === "string" ? parsed.defaultBranchRef.name.trim() : "";
    if (!nameWithOwner) return { repo: undefined, error: "This folder is not connected to a GitHub repository.", errorKind: "not-github-repo" };
    return { repo: { nameWithOwner, url, defaultBranch } };
  } catch (err) {
    const c = classifyGhError(err);
    return { repo: undefined, error: c.message, errorKind: c.kind };
  }
}

/** Lists GitHub issues in the current repository (default: open issues, up to 30). */
export async function listGithubIssues(cwd: string, opts?: ListGithubIssuesOptions, run: GhRunner = runGh): Promise<GithubIssueSummary[]> {
  const rawLimit = opts?.limit ?? DEFAULT_ISSUE_LIMIT;
  const limit = Math.max(1, Math.min(MAX_ISSUE_LIMIT, Math.floor(Number.isFinite(rawLimit) ? rawLimit : DEFAULT_ISSUE_LIMIT)));
  const state = opts?.state === "closed" || opts?.state === "all" ? opts.state : "open";
  const args = ["issue", "list", "--state", state, "--limit", String(limit), "--json", "number,title,url,state,labels,updatedAt"];
  if (opts?.search?.trim()) args.push("--search", opts.search.trim());
  return wrapGh(async () => {
    const { stdout } = await run(args, { cwd });
    const trimmed = stdout.trim();
    if (!trimmed) return [];
    const parsed = parseGhJson(trimmed, "issue list");
    if (!Array.isArray(parsed)) throw new GhCliError("GitHub CLI returned an unexpected issue list format.", "unknown");
    return parsed.filter((item) => item && Number.isFinite(Number(item.number))).map(normalizeIssueSummary);
  });
}

/** Fetches full details (including body and bounded recent comments) for a single GitHub issue. */
export async function fetchGithubIssue(cwd: string, number: number, run: GhRunner = runGh): Promise<GithubIssueDetail> {
  if (!Number.isInteger(number) || number <= 0) throw new GhCliError("Invalid GitHub issue number.", "unknown");
  return wrapGh(async () => {
    const { stdout } = await run(["issue", "view", String(number), "--json", "number,title,body,url,state,labels,comments"], { cwd });
    const parsed = parseGhJson(stdout, `issue #${number}`);
    if (!parsed || typeof parsed !== "object" || !Number.isFinite(Number(parsed.number))) {
      throw new GhCliError(`GitHub issue #${number} could not be parsed.`, "unknown");
    }
    const rawComments: any[] = Array.isArray(parsed.comments) ? parsed.comments : [];
    const comments: GithubIssueComment[] = rawComments.slice(-MAX_ISSUE_COMMENTS).map((c) => ({
      author: pickAuthor(c?.author), body: String(c?.body ?? "").trim(),
      ...(typeof c?.createdAt === "string" && c.createdAt ? { createdAt: c.createdAt } : {}),
    }));
    return { ...normalizeIssueSummary(parsed), body: String(parsed.body ?? ""), comments, totalComments: rawComments.length };
  });
}

/** Pure formatter that converts a fetched GitHub issue into a clean, strictly bounded markdown context block. */
export function formatGithubIssueContext(detail: GithubIssueDetail, maxChars = DEFAULT_CONTEXT_MAX_CHARS): string {
  const budget = Math.max(0, Math.floor(Number.isFinite(maxChars) ? maxChars : DEFAULT_CONTEXT_MAX_CHARS));
  if (budget === 0) return "";
  const title = detail.title.replace(/[\r\n]+/g, " ").trim();
  const header = [
    `GitHub issue context (added by Entomatical from linked issue #${detail.number})`,
    `Issue: #${detail.number}${title ? ` ${title}` : ""}${detail.url ? ` (${detail.url})` : ""}`,
    ...(detail.state ? [`State: ${detail.state}`] : []),
    ...(detail.labels.length ? [`Labels: ${detail.labels.join(", ")}`] : []),
  ].join("\n");
  if (header.length >= budget) return truncateText(header, budget);

  const bodyRaw = detail.body.trim(), comments = detail.comments ?? [], descPrefix = "\nDescription:\n";
  const remaining = budget - header.length - descPrefix.length;
  if (remaining <= 0) return truncateText(header, budget);

  const commentBudget = comments.length ? Math.min(Math.floor(remaining * 0.4), 4_000) : 0;
  let result = `${header}${descPrefix}${bodyRaw ? truncateText(bodyRaw, Math.max(0, remaining - commentBudget)) : "(none)"}`;

  if (comments.length) {
    const olderFromFetch = Math.max(0, Math.max(comments.length, detail.totalComments ?? comments.length) - comments.length);
    const lines = comments.map((c) => {
      const meta = c.createdAt ? `${c.author}, ${c.createdAt.slice(0, 10)}` : c.author;
      return `- ${meta}: ${truncateText(c.body.replace(/\r\n/g, "\n").trim() || "(empty)", COMMENT_CAP)}`;
    });
    result += fitNewestLines(lines, budget - result.length, (omitted) => {
      const total = olderFromFetch + omitted;
      return `\n\nRecent comments, oldest first${total ? ` (${total} older not shown)` : ""}:`;
    });
  }
  return result.length > budget ? truncateText(result, budget) : result;
}

/** Finds an existing pull request for `branch` (preferring an OPEN PR if multiple exist). */
export async function findGithubPrForBranch(cwd: string, branch: string, run: GhRunner = runGh): Promise<GithubPrSummary | undefined> {
  const head = branch?.trim();
  if (!head) return undefined;
  return wrapGh(async () => {
    const { stdout } = await run(["pr", "list", "--head", head, "--state", "all", "--limit", "5", "--json", "number,title,url,state,isDraft,headRefName,baseRefName"], { cwd });
    const trimmed = stdout.trim();
    if (!trimmed) return undefined;
    const parsed = parseGhJson(trimmed, "pr list");
    if (!Array.isArray(parsed) || !parsed.length) return undefined;
    const prs = parsed.filter((item) => item && Number.isFinite(Number(item.number))).map(normalizePrSummary);
    return prs.find((pr) => pr.state.toUpperCase() === "OPEN") ?? prs[0];
  });
}

/** Creates a pull request using `gh pr create` with array arguments only (never shell interpolation). */
export async function createGithubPr(cwd: string, opts: CreateGithubPrOptions, run: GhRunner = runGh): Promise<CreatedGithubPr> {
  const head = opts.head?.trim(), title = opts.title?.trim(), base = opts.base?.trim();
  if (!head) throw new GhCliError("A head branch is required to create a pull request.", "unknown");
  if (!title) throw new GhCliError("A title is required to create a pull request.", "unknown");
  const args = ["pr", "create", "--head", head, "--title", title, "--body", opts.body ?? "", ...(base ? ["--base", base] : []), ...(opts.draft ? ["--draft"] : [])];
  return wrapGh(async () => {
    const { stdout } = await run(args, { cwd });
    const url = extractUrlFromLines(stdout, /^https?:\/\/\S+\/pull\/\d+/i);
    const number = parsePrNumberFromUrl(url);
    return number !== undefined ? { url, number } : { url };
  });
}
