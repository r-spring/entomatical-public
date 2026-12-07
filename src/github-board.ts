/**
 * Stateful GitHub board controller for FR-21 (GitHub Issue & PR Link).
 *
 * Modeled on `src/asana-board.ts` and `src/obsidian-board.ts`:
 * - Monotonic `refreshGen` guards async `gh` calls so stale responses (success or failure)
 *   never overwrite newer refreshes or leak cross-repo data.
 * - No VS Code imports so unit tests run directly with injected `run` and `gitRun` runners,
 *   while Wave 2 wires `GithubBoard` cleanly into `src/extension.ts`.
 */
import * as path from "node:path";
import { git } from "./git";
import {
  classifyGhError,
  createGithubPr,
  DEFAULT_CONTEXT_MAX_CHARS,
  DEFAULT_ISSUE_LIMIT,
  detectGithubRepo,
  fetchGithubIssue,
  findGithubPrForBranch,
  formatGithubIssueContext,
  GhCliError,
  listGithubIssues,
  runGh,
  type CreatedGithubPr,
  type CreateGithubPrOptions,
  type GhRunner,
  type GithubErrorKind,
  type GithubIssueDetail,
  type GithubIssueSummary,
  type GithubPrSummary,
  type GithubRepoInfo,
} from "./github";

export type GitRunner = (cwd: string, args: string[]) => Promise<string>;

export interface GithubBoardOptions {
  run?: GhRunner;
  gitRun?: GitRunner;
  onChange?: () => void;
  issueLimit?: number;
  contextMaxChars?: number;
}

/** Serializable snapshot sent to the board webview. */
export interface GithubViewState {
  available: boolean;
  repo?: GithubRepoInfo;
  issues: GithubIssueSummary[];
  error?: string;
  errorKind?: GithubErrorKind;
  loading: boolean;
  search: string;
  refreshGen: number;
  cwd?: string;
}

export interface GithubIssueContextResult {
  issue: GithubIssueDetail;
  context: string;
}

export interface GithubPrTaskInput {
  id?: string;
  title: string;
  prompt?: string;
  branch?: string;
  worktree?: string;
  summary?: string;
  github?: {
    issueNumber?: number;
    issueUrl?: string;
    issueTitle?: string;
  };
}

export interface GithubPrCommit {
  sha: string;
  subject: string;
}

export interface GithubPrPreview {
  ready: boolean;
  repo?: GithubRepoInfo;
  head?: string;
  base?: string;
  commits: GithubPrCommit[];
  commitCount: number;
  dirty?: boolean;
  pushed?: boolean;
  existingPr?: GithubPrSummary;
  proposedTitle: string;
  proposedBody: string;
  warnings: string[];
  error?: string;
  errorKind?: GithubErrorKind;
}

const PR_COMMIT_LIMIT = 25;
const PR_PROMPT_EXCERPT_CAP = 1_200;

function samePath(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return a === b;
  const resolvedA = path.resolve(a);
  const resolvedB = path.resolve(b);
  return process.platform === "win32"
    ? resolvedA.toLowerCase() === resolvedB.toLowerCase()
    : resolvedA === resolvedB;
}

function parseCommitLog(raw: string): GithubPrCommit[] {
  const commits: GithubPrCommit[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const tab = trimmed.indexOf("\t");
    if (tab > 0) {
      commits.push({ sha: trimmed.slice(0, tab).trim(), subject: trimmed.slice(tab + 1).trim() });
    } else {
      const space = trimmed.indexOf(" ");
      if (space > 0) commits.push({ sha: trimmed.slice(0, space).trim(), subject: trimmed.slice(space + 1).trim() });
      else commits.push({ sha: trimmed, subject: "" });
    }
  }
  return commits;
}

function buildProposedPrBody(task: GithubPrTaskInput, commits: GithubPrCommit[]): string {
  const sections: string[] = [];

  const summary = task.summary?.trim();
  const prompt = task.prompt?.trim();
  if (summary) {
    sections.push(`## Summary\n\n${summary}`);
  } else if (prompt) {
    const excerpt = prompt.length > PR_PROMPT_EXCERPT_CAP
      ? `${prompt.slice(0, PR_PROMPT_EXCERPT_CAP).trimEnd()}…`
      : prompt;
    sections.push(`## Summary\n\n${excerpt}`);
  }

  if (task.github?.issueNumber && Number.isInteger(task.github.issueNumber) && task.github.issueNumber > 0) {
    sections.push(`Refs #${task.github.issueNumber}`);
  }

  if (commits.length > 0) {
    const lines = commits.map((c) => `- \`${c.sha}\` ${c.subject || "(no subject)"}`);
    sections.push(`## Commits\n\n${lines.join("\n")}`);
  }

  return sections.join("\n\n").trim();
}

export class GithubBoard {
  private readonly run: GhRunner;
  private readonly gitRun: GitRunner;
  private readonly onChange: () => void;
  private readonly issueLimit: number;
  private readonly contextMaxChars: number;

  private available = false;
  private repo: GithubRepoInfo | undefined;
  private issues: GithubIssueSummary[] = [];
  private error: string | undefined;
  private errorKind: GithubErrorKind | undefined;
  private loading = false;
  private search = "";
  private refreshGen = 0;
  private cwd: string | undefined;

  constructor(opts: GithubBoardOptions = {}) {
    this.run = opts.run ?? runGh;
    this.gitRun = opts.gitRun ?? ((cwd, args) => git(cwd, args));
    this.onChange = opts.onChange ?? (() => undefined);
    this.issueLimit = opts.issueLimit ?? DEFAULT_ISSUE_LIMIT;
    this.contextMaxChars = opts.contextMaxChars ?? DEFAULT_CONTEXT_MAX_CHARS;
  }

  /** Clean, serializable snapshot for the board webview. */
  viewState(): GithubViewState {
    return {
      available: this.available,
      ...(this.repo ? { repo: { ...this.repo } } : {}),
      issues: this.issues.map((issue) => ({ ...issue, labels: [...issue.labels] })),
      ...(this.error ? { error: this.error } : {}),
      ...(this.errorKind ? { errorKind: this.errorKind } : {}),
      loading: this.loading,
      search: this.search,
      refreshGen: this.refreshGen,
      ...(this.cwd ? { cwd: this.cwd } : {}),
    };
  }

  /** Resets board state and invalidates any in-flight refresh. */
  reset(): void {
    this.refreshGen++;
    this.available = false;
    this.repo = undefined;
    this.issues = [];
    this.error = undefined;
    this.errorKind = undefined;
    this.loading = false;
    this.search = "";
    this.cwd = undefined;
    this.onChange();
  }

  /**
   * Refreshes GitHub repo detection and open issues for `cwd` (optionally filtered by `search`).
   * Guarded by `refreshGen`: any slower or older refresh is silently discarded on completion.
   */
  async refresh(cwd: string, search?: string): Promise<GithubViewState> {
    const targetCwd = cwd?.trim() ?? "";
    const query = search?.trim() ?? "";
    const gen = ++this.refreshGen;
    const switchedRepo = !samePath(this.cwd, targetCwd || undefined);

    this.cwd = targetCwd || undefined;
    this.search = query;

    if (switchedRepo) {
      this.available = false;
      this.repo = undefined;
      this.issues = [];
      this.error = undefined;
      this.errorKind = undefined;
    }

    if (!targetCwd) {
      this.available = false;
      this.repo = undefined;
      this.issues = [];
      this.error = undefined;
      this.errorKind = undefined;
      this.loading = false;
      this.onChange();
      return this.viewState();
    }

    this.loading = true;
    this.onChange();

    const detected = await detectGithubRepo(targetCwd, this.run);
    if (gen !== this.refreshGen) return this.viewState();

    if (!detected.repo) {
      this.available = false;
      this.repo = undefined;
      this.issues = [];
      this.error = detected.error;
      this.errorKind = detected.errorKind;
      this.loading = false;
      this.onChange();
      return this.viewState();
    }

    try {
      const issues = await listGithubIssues(
        targetCwd,
        { limit: this.issueLimit, search: query || undefined },
        this.run,
      );
      if (gen !== this.refreshGen) return this.viewState();
      this.available = true;
      this.repo = detected.repo;
      this.issues = issues;
      this.error = undefined;
      this.errorKind = undefined;
      this.loading = false;
      this.onChange();
      return this.viewState();
    } catch (err) {
      if (gen !== this.refreshGen) return this.viewState();
      const classified = classifyGhError(err);
      this.available = classified.kind !== "not-installed" && classified.kind !== "not-authenticated" && classified.kind !== "not-github-repo";
      this.repo = this.available ? detected.repo : undefined;
      this.issues = [];
      this.error = classified.message;
      this.errorKind = classified.kind;
      this.loading = false;
      this.onChange();
      return this.viewState();
    }
  }

  /**
   * Explicitly loads a GitHub issue and formats its bounded markdown context block.
   */
  async fetchContext(cwd: string, issueNumber: number, maxChars?: number): Promise<GithubIssueContextResult> {
    const issue = await fetchGithubIssue(cwd, issueNumber, this.run);
    const context = formatGithubIssueContext(issue, maxChars ?? this.contextMaxChars);
    return { issue, context };
  }

  /**
   * Read-only PR preview for a task branch: checks repo, branch, commits ahead of base,
   * dirty state, local remote-tracking status, and existing PR, then proposes a title and body.
   * Never creates a PR and never pushes to a remote.
   */
  async previewPr(cwd: string, task: GithubPrTaskInput): Promise<GithubPrPreview> {
    const gitCwd = task.worktree?.trim() || cwd;
    const warnings: string[] = [];
    const fallbackTitle = task.title?.trim() || "Pull request";

    const detected = await detectGithubRepo(cwd, this.run);
    if (!detected.repo) {
      return {
        ready: false,
        commits: [],
        commitCount: 0,
        proposedTitle: fallbackTitle,
        proposedBody: buildProposedPrBody(task, []),
        warnings,
        error: detected.error ?? "This folder is not connected to a GitHub repository.",
        errorKind: detected.errorKind,
      };
    }

    const repo = detected.repo;
    let head = task.branch?.trim() ?? "";
    if (!head) {
      try {
        head = (await this.gitRun(gitCwd, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
      } catch (err) {
        return {
          ready: false,
          repo,
          commits: [],
          commitCount: 0,
          proposedTitle: fallbackTitle,
          proposedBody: buildProposedPrBody(task, []),
          warnings,
          error: `Could not determine the current git branch: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    if (!head || head === "HEAD") {
      return {
        ready: false,
        repo,
        commits: [],
        commitCount: 0,
        proposedTitle: fallbackTitle,
        proposedBody: buildProposedPrBody(task, []),
        warnings,
        error: "No branch is checked out for this task (HEAD is detached).",
      };
    }

    const base = repo.defaultBranch || "main";
    if (head === base) {
      return {
        ready: false,
        repo,
        head,
        base,
        commits: [],
        commitCount: 0,
        proposedTitle: fallbackTitle,
        proposedBody: buildProposedPrBody(task, []),
        warnings,
        error: `Cannot open a pull request from the default branch (${base}) into itself.`,
      };
    }

    let commits: GithubPrCommit[] = [];
    let logRead = false;
    for (const baseRef of [base, `origin/${base}`]) {
      try {
        const rawLog = await this.gitRun(gitCwd, [
          "log",
          "--no-merges",
          "--format=%h%x09%s",
          "-n",
          String(PR_COMMIT_LIMIT),
          `${baseRef}..${head}`,
        ]);
        commits = parseCommitLog(rawLog);
        logRead = true;
        break;
      } catch {
        // Try fallback base ref if the local base branch ref is absent.
      }
    }
    if (!logRead) {
      warnings.push(`Could not list commits between '${base}' and '${head}'.`);
    } else if (commits.length === 0) {
      warnings.push(`No commits found on '${head}' ahead of '${base}'.`);
    }

    let dirty: boolean | undefined;
    try {
      const status = (await this.gitRun(gitCwd, ["status", "--porcelain"])).trim();
      dirty = status.length > 0;
      if (dirty) {
        warnings.push("Worktree has uncommitted changes that will not be included in the pull request.");
      }
    } catch {
      // Best-effort check.
    }

    let pushed = false;
    try {
      const upstream = (await this.gitRun(gitCwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", `${head}@{upstream}`])).trim();
      pushed = upstream.length > 0;
    } catch {
      try {
        await this.gitRun(gitCwd, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${head}`]);
        pushed = true;
      } catch {
        pushed = false;
      }
    }
    if (!pushed) {
      warnings.push(`Branch '${head}' does not appear to be pushed to origin yet. Push it before creating the pull request.`);
    }

    let existingPr: GithubPrSummary | undefined;
    try {
      existingPr = await findGithubPrForBranch(cwd, head, this.run);
    } catch (err) {
      const classified = classifyGhError(err);
      return {
        ready: false,
        repo,
        head,
        base,
        commits,
        commitCount: commits.length,
        dirty,
        pushed,
        proposedTitle: task.title?.trim() || commits[0]?.subject || head,
        proposedBody: buildProposedPrBody(task, commits),
        warnings,
        error: classified.message,
        errorKind: classified.kind,
      };
    }

    let hasOpenPr = false;
    if (existingPr) {
      if (existingPr.state.toUpperCase() === "OPEN") {
        hasOpenPr = true;
        warnings.push(`An open pull request (#${existingPr.number}) already exists for branch '${head}'.`);
      } else {
        warnings.push(`A ${existingPr.state.toLowerCase()} pull request (#${existingPr.number}) previously existed for branch '${head}'.`);
      }
    }

    const proposedTitle = task.title?.trim() || commits[0]?.subject || head;
    const proposedBody = buildProposedPrBody(task, commits);
    const ready = !hasOpenPr && commits.length > 0;

    return {
      ready,
      repo,
      head,
      base,
      commits,
      commitCount: commits.length,
      dirty,
      pushed,
      ...(existingPr ? { existingPr } : {}),
      proposedTitle,
      proposedBody,
      warnings,
    };
  }

  /**
   * Explicit user-confirmed PR creation. Checks for an existing open PR first to avoid duplicates
   * and never runs `git push` implicitly.
   */
  async createPr(cwd: string, opts: CreateGithubPrOptions): Promise<CreatedGithubPr> {
    const head = opts.head?.trim();
    if (!head) throw new GhCliError("A head branch is required to create a pull request.", "unknown");

    const existing = await findGithubPrForBranch(cwd, head, this.run);
    if (existing && existing.state.toUpperCase() === "OPEN") {
      throw new GhCliError(
        `An open pull request (#${existing.number}) already exists for branch '${head}': ${existing.url}`,
        "unknown",
      );
    }

    return createGithubPr(cwd, opts, this.run);
  }
}
