/**
 * Pure, testable GitHub CLI (`gh`) wrapper for FR-21 (GitHub Issue & PR Link).
 *
 * Uses `child_process.execFile` with array arguments only (never shell interpolation) and resolves `gh`
 * via `programPath("gh")` so Windows never executes a rogue `gh.exe` inside a card worktree.
 * No VS Code imports, and every network/CLI function accepts an injectable `run` function for offline tests.
 */
import { execFile } from "node:child_process";
import { programPath } from "./program";

export const DEFAULT_GH_TIMEOUT_MS = 20_000;
export const DEFAULT_ISSUE_LIMIT = 30;
export const MAX_ISSUE_LIMIT = 100;
export const MAX_ISSUE_COMMENTS = 15;
export const DEFAULT_CONTEXT_MAX_CHARS = 12_000;
const MAX_BUFFER = 16 * 1024 * 1024;
const COMMENT_CAP = 1_200;

export type GithubErrorKind = "not-installed" | "not-authenticated" | "not-github-repo" | "timeout" | "unknown";

export interface GhRunOptions {
  cwd: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface GhRunResult {
  stdout: string;
  stderr: string;
}

export type GhRunner = (args: string[], opts: GhRunOptions) => Promise<GhRunResult>;

export interface GithubRepoInfo {
  nameWithOwner: string;
  url: string;
  defaultBranch: string;
}

export interface GithubDetectResult {
  repo?: GithubRepoInfo;
  error?: string;
  errorKind?: GithubErrorKind;
}

export interface GithubIssueSummary {
  number: number;
  title: string;
  url: string;
  state: string;
  labels: string[];
  updatedAt?: string;
}

export interface GithubIssueComment {
  author: string;
  body: string;
  createdAt?: string;
}

export interface GithubIssueDetail extends GithubIssueSummary {
  body: string;
  comments: GithubIssueComment[];
  totalComments?: number;
}

export interface GithubPrSummary {
  number: number;
  title: string;
  url: string;
  state: string;
  isDraft?: boolean;
  headRefName?: string;
  baseRefName?: string;
}

export interface ListGithubIssuesOptions {
  limit?: number;
  search?: string;
  state?: "open" | "closed" | "all";
}

export interface CreateGithubPrOptions {
  head: string;
  base?: string;
  title: string;
  body: string;
  draft?: boolean;
}

export interface CreatedGithubPr {
  url: string;
  number?: number;
}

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

/**
 * Classifies an error from `gh` (or an injected test runner) into a clear, human-readable category.
 */
export function classifyGhError(err: unknown): { kind: GithubErrorKind; message: string } {
  if (err instanceof GhCliError) return { kind: err.kind, message: err.message };
  const rec = (err && typeof err === "object" ? err : {}) as { code?: unknown; stderr?: unknown; stdout?: unknown; message?: unknown; killed?: unknown };
  const code = typeof rec.code === "string" || typeof rec.code === "number" ? rec.code : undefined;
  const stderr = typeof rec.stderr === "string" ? rec.stderr.trim() : "";
  const stdout = typeof rec.stdout === "string" ? rec.stdout.trim() : "";
  const rawMessage = err instanceof Error ? err.message : String(err ?? "");
  const combined = [stderr, rawMessage, stdout].filter(Boolean).join("\n");

  if (
    code === "ENOENT" ||
    /\bENOENT\b|not-on-PATH|not recognized as an internal or external command|command not found|no such file or directory/i.test(combined)
  ) {
    return {
      kind: "not-installed",
      message: "GitHub CLI (gh) is not installed or not on PATH.",
    };
  }

  if (
    code === "ETIMEDOUT" ||
    /\btimed out\b/i.test(combined)
  ) {
    return {
      kind: "timeout",
      message: "GitHub CLI (gh) timed out while contacting GitHub.",
    };
  }

  if (
    /not logged into|gh auth login|to get started with github cli|authentication failed|http 401|bad credentials|must authenticate|no oauth token/i.test(combined)
  ) {
    return {
      kind: "not-authenticated",
      message: "GitHub CLI (gh) is not signed in. Run `gh auth login` to authenticate.",
    };
  }

  if (
    /not a git repository|none of the git remotes|no git remotes found|could not determine base repository|could not resolve to a repository|failed to run git.*not a git repository/i.test(combined)
  ) {
    return {
      kind: "not-github-repo",
      message: "This folder is not connected to a GitHub repository.",
    };
  }

  const firstDetail = (stderr || rawMessage || stdout)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return {
    kind: "unknown",
    message: firstDetail ? `GitHub CLI error: ${firstDetail}` : "GitHub CLI (gh) failed.",
  };
}

function ghEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GH_PROMPT_DISABLED: "1",
    GIT_TERMINAL_PROMPT: "0",
    NO_COLOR: "1",
  };
}

/**
 * Default `gh` CLI runner using `child_process.execFile` with array arguments only (no shell).
 */
export function runGh(args: string[], opts: GhRunOptions): Promise<GhRunResult> {
  const signal = opts.signal;
  if (signal?.aborted) return Promise.reject(new GhCliError("GitHub CLI command aborted.", "unknown"));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_GH_TIMEOUT_MS;
  const env = ghEnv();
  const exe = programPath("gh", env);

  return new Promise<GhRunResult>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (err?: Error, result?: GhRunResult) => {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = undefined; }
      signal?.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve(result!);
    };

    const child = execFile(
      exe,
      args,
      { cwd: opts.cwd, env, windowsHide: true, maxBuffer: MAX_BUFFER },
      (err, stdout, stderr) => {
        if (settled) return;
        const out = typeof stdout === "string" ? stdout : String(stdout ?? "");
        const errText = typeof stderr === "string" ? stderr : String(stderr ?? "");
        if (err) {
          const code = (err as NodeJS.ErrnoException).code;
          const classified = classifyGhError({ code, stderr: errText, stdout: out, message: err.message });
          settle(new GhCliError(classified.message, classified.kind, { code, stderr: errText, stdout: out }));
        } else {
          settle(undefined, { stdout: out, stderr: errText });
        }
      },
    );

    const abortChild = (message: string, kind: GithubErrorKind) => {
      if (settled) return;
      try { child.kill(); } catch { /* already exited */ }
      child.stdout?.destroy();
      child.stderr?.destroy();
      settle(new GhCliError(message, kind));
    };

    const onAbort = () => abortChild("GitHub CLI command aborted.", "unknown");
    signal?.addEventListener("abort", onAbort, { once: true });

    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      timer = setTimeout(() => {
        abortChild(`GitHub CLI (gh) timed out after ${Math.round(timeoutMs / 1000)}s.`, "timeout");
      }, timeoutMs);
      timer.unref?.();
    }

    if (signal?.aborted) onAbort();
  });
}

function parseJson(raw: string, context: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new GhCliError(`GitHub CLI returned invalid JSON for ${context}.`, "unknown");
  }
}

function normalizeLabels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const labels: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "string" && entry.trim()) labels.push(entry.trim());
    else if (entry && typeof entry === "object" && typeof (entry as { name?: unknown }).name === "string") {
      const name = (entry as { name: string }).name.trim();
      if (name) labels.push(name);
    }
  }
  return labels;
}

function normalizeAuthor(raw: unknown): string {
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (raw && typeof raw === "object") {
    const obj = raw as { login?: unknown; name?: unknown };
    if (typeof obj.login === "string" && obj.login.trim()) return obj.login.trim();
    if (typeof obj.name === "string" && obj.name.trim()) return obj.name.trim();
  }
  return "someone";
}

function normalizeIssueSummary(raw: any): GithubIssueSummary {
  const summary: GithubIssueSummary = {
    number: Number(raw?.number),
    title: String(raw?.title ?? ""),
    url: String(raw?.url ?? ""),
    state: String(raw?.state ?? ""),
    labels: normalizeLabels(raw?.labels),
  };
  if (typeof raw?.updatedAt === "string" && raw.updatedAt) summary.updatedAt = raw.updatedAt;
  return summary;
}

function normalizePrSummary(raw: any): GithubPrSummary {
  const pr: GithubPrSummary = {
    number: Number(raw?.number),
    title: String(raw?.title ?? ""),
    url: String(raw?.url ?? ""),
    state: String(raw?.state ?? ""),
  };
  if (typeof raw?.isDraft === "boolean") pr.isDraft = raw.isDraft;
  if (typeof raw?.headRefName === "string" && raw.headRefName) pr.headRefName = raw.headRefName;
  if (typeof raw?.baseRefName === "string" && raw.baseRefName) pr.baseRefName = raw.baseRefName;
  return pr;
}

/**
 * Detects whether `cwd` belongs to a GitHub repository reachable through `gh`.
 * Never throws for expected unavailability states (`gh` missing, unauthenticated, non-GitHub repo);
 * instead returns `{ repo: undefined, error, errorKind }` with a clear human-readable message.
 */
export async function detectGithubRepo(cwd: string, run: GhRunner = runGh): Promise<GithubDetectResult> {
  if (!cwd?.trim()) {
    return { repo: undefined, error: "No repository folder is open.", errorKind: "not-github-repo" };
  }
  try {
    const { stdout } = await run(["repo", "view", "--json", "nameWithOwner,url,defaultBranchRef"], { cwd });
    const parsed = parseJson(stdout, "repo view") as any;
    const nameWithOwner = typeof parsed?.nameWithOwner === "string" ? parsed.nameWithOwner.trim() : "";
    const url = typeof parsed?.url === "string" ? parsed.url.trim() : "";
    const defaultBranch = typeof parsed?.defaultBranchRef === "string"
      ? parsed.defaultBranchRef.trim()
      : typeof parsed?.defaultBranchRef?.name === "string"
        ? parsed.defaultBranchRef.name.trim()
        : "";
    if (!nameWithOwner) {
      return { repo: undefined, error: "This folder is not connected to a GitHub repository.", errorKind: "not-github-repo" };
    }
    return { repo: { nameWithOwner, url, defaultBranch } };
  } catch (err) {
    const classified = classifyGhError(err);
    return { repo: undefined, error: classified.message, errorKind: classified.kind };
  }
}

/**
 * Lists GitHub issues in the current repository (default: open issues, up to 30).
 */
export async function listGithubIssues(
  cwd: string,
  opts?: ListGithubIssuesOptions,
  run: GhRunner = runGh,
): Promise<GithubIssueSummary[]> {
  const rawLimit = opts?.limit ?? DEFAULT_ISSUE_LIMIT;
  const limit = Math.max(1, Math.min(MAX_ISSUE_LIMIT, Math.floor(Number.isFinite(rawLimit) ? rawLimit : DEFAULT_ISSUE_LIMIT)));
  const state = opts?.state === "closed" || opts?.state === "all" ? opts.state : "open";
  const args = [
    "issue",
    "list",
    "--state",
    state,
    "--limit",
    String(limit),
    "--json",
    "number,title,url,state,labels,updatedAt",
  ];
  const search = opts?.search?.trim();
  if (search) args.push("--search", search);

  try {
    const { stdout } = await run(args, { cwd });
    const trimmed = stdout.trim();
    if (!trimmed) return [];
    const parsed = parseJson(trimmed, "issue list");
    if (!Array.isArray(parsed)) {
      throw new GhCliError("GitHub CLI returned an unexpected issue list format.", "unknown");
    }
    return parsed
      .filter((item) => item && Number.isFinite(Number((item as any).number)))
      .map(normalizeIssueSummary);
  } catch (err) {
    if (err instanceof GhCliError) throw err;
    const classified = classifyGhError(err);
    throw new GhCliError(classified.message, classified.kind);
  }
}

/**
 * Fetches full details (including body and bounded recent comments) for a single GitHub issue.
 */
export async function fetchGithubIssue(
  cwd: string,
  number: number,
  run: GhRunner = runGh,
): Promise<GithubIssueDetail> {
  if (!Number.isInteger(number) || number <= 0) {
    throw new GhCliError("Invalid GitHub issue number.", "unknown");
  }
  const args = [
    "issue",
    "view",
    String(number),
    "--json",
    "number,title,body,url,state,labels,comments",
  ];
  try {
    const { stdout } = await run(args, { cwd });
    const parsed = parseJson(stdout, `issue #${number}`) as any;
    if (!parsed || typeof parsed !== "object" || !Number.isFinite(Number(parsed.number))) {
      throw new GhCliError(`GitHub issue #${number} could not be parsed.`, "unknown");
    }
    const rawComments: any[] = Array.isArray(parsed.comments) ? parsed.comments : [];
    const recentComments: GithubIssueComment[] = rawComments.slice(-MAX_ISSUE_COMMENTS).map((c) => {
      const comment: GithubIssueComment = {
        author: normalizeAuthor(c?.author),
        body: String(c?.body ?? "").trim(),
      };
      if (typeof c?.createdAt === "string" && c.createdAt) comment.createdAt = c.createdAt;
      return comment;
    });
    return {
      ...normalizeIssueSummary(parsed),
      body: String(parsed.body ?? ""),
      comments: recentComments,
      totalComments: rawComments.length,
    };
  } catch (err) {
    if (err instanceof GhCliError) throw err;
    const classified = classifyGhError(err);
    throw new GhCliError(classified.message, classified.kind);
  }
}

function truncateText(text: string, limit: number): string {
  if (limit <= 0) return "";
  if (text.length <= limit) return text;
  const suffix = "… (truncated)";
  if (limit <= suffix.length) return text.slice(0, limit);
  return `${text.slice(0, limit - suffix.length).trimEnd()}${suffix}`;
}

/**
 * Pure formatter that converts a fetched GitHub issue into a clean, strictly bounded markdown context block.
 */
export function formatGithubIssueContext(detail: GithubIssueDetail, maxChars = DEFAULT_CONTEXT_MAX_CHARS): string {
  const budget = Math.max(0, Math.floor(Number.isFinite(maxChars) ? maxChars : DEFAULT_CONTEXT_MAX_CHARS));
  if (budget === 0) return "";

  const title = detail.title.replace(/[\r\n]+/g, " ").trim();
  const headerLines = [
    `GitHub issue context (added by Entomatical from linked issue #${detail.number})`,
    `Issue: #${detail.number}${title ? ` ${title}` : ""}${detail.url ? ` (${detail.url})` : ""}`,
  ];
  if (detail.state) headerLines.push(`State: ${detail.state}`);
  if (detail.labels.length) headerLines.push(`Labels: ${detail.labels.join(", ")}`);

  const header = headerLines.join("\n");
  if (header.length >= budget) return truncateText(header, budget);

  const bodyRaw = detail.body.trim();
  const comments = detail.comments ?? [];
  const totalComments = Math.max(comments.length, detail.totalComments ?? comments.length);

  // Reserve room for comments when present; give the description the full remaining budget when none exist.
  const descPrefix = "\nDescription:\n";
  const remainingAfterHeader = budget - header.length - descPrefix.length;
  if (remainingAfterHeader <= 0) return truncateText(header, budget);

  const commentBudget = comments.length > 0 ? Math.min(Math.floor(remainingAfterHeader * 0.4), 4_000) : 0;
  const bodyBudget = Math.max(0, remainingAfterHeader - commentBudget);
  const formattedBody = bodyRaw ? truncateText(bodyRaw, bodyBudget) : "(none)";

  let result = `${header}${descPrefix}${formattedBody}`;

  if (comments.length > 0) {
    const shownLines: string[] = [];
    const olderFromFetch = Math.max(0, totalComments - comments.length);

    // Format comments from newest to oldest within the remaining character budget, then display oldest-first.
    const availableForSection = budget - result.length;
    if (availableForSection > 32) {
      const candidateLines = comments.map((c) => {
        const date = c.createdAt ? c.createdAt.slice(0, 10) : "";
        const meta = date ? `${c.author}, ${date}` : c.author;
        const text = truncateText(c.body.replace(/\r\n/g, "\n").trim() || "(empty)", COMMENT_CAP);
        return `- ${meta}: ${text}`;
      });

      let used = 0;
      const keptNewestFirst: string[] = [];
      for (let i = candidateLines.length - 1; i >= 0; i--) {
        const line = candidateLines[i];
        const omittedCount = olderFromFetch + i;
        const sectionHeading = `\n\nRecent comments, oldest first${omittedCount ? ` (${omittedCount} older not shown)` : ""}:`;
        const needed = sectionHeading.length + used + 1 + line.length;
        if (needed <= availableForSection) {
          keptNewestFirst.push(line);
          used += 1 + line.length;
        } else if (keptNewestFirst.length === 0) {
          // Fit at least a truncated copy of the newest comment if there is room.
          const spaceForLine = availableForSection - sectionHeading.length - 1;
          if (spaceForLine > 20) {
            keptNewestFirst.push(truncateText(line, spaceForLine));
          }
          break;
        } else {
          break;
        }
      }

      if (keptNewestFirst.length > 0) {
        const totalOmitted = olderFromFetch + (candidateLines.length - keptNewestFirst.length);
        const sectionHeading = `\n\nRecent comments, oldest first${totalOmitted ? ` (${totalOmitted} older not shown)` : ""}:`;
        shownLines.push(sectionHeading, ...keptNewestFirst.reverse());
        result += shownLines.join("\n");
      }
    }
  }

  return result.length > budget ? truncateText(result, budget) : result;
}

/**
 * Finds an existing pull request for `branch` (preferring an OPEN PR if multiple exist).
 */
export async function findGithubPrForBranch(
  cwd: string,
  branch: string,
  run: GhRunner = runGh,
): Promise<GithubPrSummary | undefined> {
  const head = branch?.trim();
  if (!head) return undefined;
  const args = [
    "pr",
    "list",
    "--head",
    head,
    "--state",
    "all",
    "--limit",
    "5",
    "--json",
    "number,title,url,state,isDraft,headRefName,baseRefName",
  ];
  try {
    const { stdout } = await run(args, { cwd });
    const trimmed = stdout.trim();
    if (!trimmed) return undefined;
    const parsed = parseJson(trimmed, "pr list");
    if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
    const prs = parsed
      .filter((item) => item && Number.isFinite(Number((item as any).number)))
      .map(normalizePrSummary);
    if (!prs.length) return undefined;
    return prs.find((pr) => pr.state.toUpperCase() === "OPEN") ?? prs[0];
  } catch (err) {
    if (err instanceof GhCliError) throw err;
    const classified = classifyGhError(err);
    throw new GhCliError(classified.message, classified.kind);
  }
}

/**
 * Extracts a GitHub PR number from its URL (e.g. `https://github.com/owner/repo/pull/42`).
 */
export function parsePrNumberFromUrl(url: string): number | undefined {
  const match = url.match(/\/pull\/(\d+)(?:[/?#]|$)/);
  if (!match) return undefined;
  const num = Number(match[1]);
  return Number.isInteger(num) && num > 0 ? num : undefined;
}

/**
 * Creates a pull request using `gh pr create` with array arguments only (never shell interpolation).
 * Does NOT push the branch implicitly; pushing remains a separate user-authorized action.
 */
export async function createGithubPr(
  cwd: string,
  opts: CreateGithubPrOptions,
  run: GhRunner = runGh,
): Promise<CreatedGithubPr> {
  const head = opts.head?.trim();
  const title = opts.title?.trim();
  const base = opts.base?.trim();
  const body = opts.body ?? "";

  if (!head) throw new GhCliError("A head branch is required to create a pull request.", "unknown");
  if (!title) throw new GhCliError("A title is required to create a pull request.", "unknown");

  const args = ["pr", "create", "--head", head, "--title", title, "--body", body];
  if (base) args.push("--base", base);
  if (opts.draft) args.push("--draft");

  try {
    const { stdout } = await run(args, { cwd });
    const lines = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const prUrlMatch = [...lines].reverse().find((line) => /^https?:\/\/\S+\/pull\/\d+/i.test(line));
    const anyUrlMatch = [...lines].reverse().find((line) => /^https?:\/\/\S+$/i.test(line));
    const url = prUrlMatch ?? anyUrlMatch ?? lines[lines.length - 1] ?? "";
    const number = parsePrNumberFromUrl(url);
    return number !== undefined ? { url, number } : { url };
  } catch (err) {
    if (err instanceof GhCliError) throw err;
    const classified = classifyGhError(err);
    throw new GhCliError(classified.message, classified.kind);
  }
}
