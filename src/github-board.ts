/**
 * Stateful GitHub board controller for FR-21 (GitHub Issue & PR Link).
 * Extends `AsyncContextBoard` for generation-guarded refresh/reset/viewState lifecycle.
 */
import { AsyncContextBoard } from "./async-context-board";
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
import { buildProposedPrBody, inspectPrBranch } from "./pr-provider";

export type GitRunner = (cwd: string, args: string[]) => Promise<string>;
export interface GithubBoardOptions {
  run?: GhRunner; gitRun?: GitRunner; onChange?: () => void; issueLimit?: number; contextMaxChars?: number;
}
export interface GithubViewState {
  available: boolean; repo?: GithubRepoInfo; issues: GithubIssueSummary[];
  error?: string; errorKind?: GithubErrorKind; loading: boolean; search: string; refreshGen: number; cwd?: string;
}
export interface GithubIssueContextResult { issue: GithubIssueDetail; context: string }
export interface GithubPrTaskInput {
  id?: string; title: string; prompt?: string; branch?: string; worktree?: string; summary?: string;
  github?: { issueNumber?: number; issueUrl?: string; issueTitle?: string };
}
export interface GithubPrCommit { sha: string; subject: string }
export interface GithubPrPreview {
  ready: boolean; repo?: GithubRepoInfo; head?: string; base?: string; commits: GithubPrCommit[]; commitCount: number;
  dirty?: boolean; pushed?: boolean; existingPr?: GithubPrSummary; proposedTitle: string; proposedBody: string;
  warnings: string[]; error?: string; errorKind?: GithubErrorKind;
}

export class GithubBoard extends AsyncContextBoard<GithubRepoInfo, GithubErrorKind> {
  private readonly run: GhRunner;
  private readonly gitRun: GitRunner;
  private readonly issueLimit: number;
  private readonly contextMaxChars: number;
  private issues: GithubIssueSummary[] = [];

  constructor(opts: GithubBoardOptions = {}) {
    super(opts.onChange);
    this.run = opts.run ?? runGh;
    this.gitRun = opts.gitRun ?? ((cwd, args) => git(cwd, args));
    this.issueLimit = opts.issueLimit ?? DEFAULT_ISSUE_LIMIT;
    this.contextMaxChars = opts.contextMaxChars ?? DEFAULT_CONTEXT_MAX_CHARS;
  }

  protected override clearItems(): void { this.issues = []; }

  /** Clean, serializable snapshot for the board webview. */
  viewState(): GithubViewState {
    return { ...this.baseViewState(), issues: this.issues.map((i) => ({ ...i, labels: [...i.labels] })) };
  }

  /** Refreshes GitHub repo detection and open issues for `cwd` (optionally filtered by `search`). */
  async refresh(cwd: string, search?: string): Promise<GithubViewState> {
    const { gen, targetCwd } = this.beginRefresh(cwd, search ?? "");
    if (!targetCwd) {
      this.clearRepoState();
      this.loading = false;
      this.onChange();
      return this.viewState();
    }
    this.loading = true;
    this.onChange();

    const detected = await detectGithubRepo(targetCwd, this.run);
    if (!this.isCurrent(gen)) return this.viewState();
    if (!detected.repo) {
      this.setErrorState(gen, false, undefined, detected.error, detected.errorKind);
      return this.viewState();
    }
    try {
      const issues = await listGithubIssues(targetCwd, { limit: this.issueLimit, search: this.search || undefined }, this.run);
      if (!this.isCurrent(gen)) return this.viewState();
      this.available = true;
      this.repo = detected.repo;
      this.issues = issues;
      this.error = undefined;
      this.errorKind = undefined;
      this.loading = false;
      this.onChange();
    } catch (err) {
      const c = classifyGhError(err);
      const avail = c.kind !== "not-installed" && c.kind !== "not-authenticated" && c.kind !== "not-github-repo";
      this.setErrorState(gen, avail, detected.repo, c.message, c.kind);
    }
    return this.viewState();
  }

  /** Explicitly loads a GitHub issue and formats its bounded markdown context block. */
  async fetchContext(cwd: string, issueNumber: number, maxChars?: number): Promise<GithubIssueContextResult> {
    const issue = await fetchGithubIssue(cwd, issueNumber, this.run);
    return { issue, context: formatGithubIssueContext(issue, maxChars ?? this.contextMaxChars) };
  }

  /** Read-only PR preview for a task branch. Never creates a PR and never pushes to a remote. */
  async previewPr(cwd: string, task: GithubPrTaskInput): Promise<GithubPrPreview> {
    const gitCwd = task.worktree?.trim() || cwd;
    const fallbackTitle = task.title?.trim() || "Pull request";
    const empty = (extra: Partial<GithubPrPreview>): GithubPrPreview => ({
      ready: false, commits: [], commitCount: 0, proposedTitle: fallbackTitle, proposedBody: buildProposedPrBody(task, []), warnings: [], ...extra,
    });

    const detected = await detectGithubRepo(cwd, this.run);
    if (!detected.repo) {
      return empty({ error: detected.error ?? "This folder is not connected to a GitHub repository.", errorKind: detected.errorKind });
    }
    const repo = detected.repo, base = repo.defaultBranch || "main";
    const branch = await inspectPrBranch({
      gitRun: this.gitRun, gitCwd, branch: task.branch, base, defaultBase: base, remote: "origin", baseRefs: [base, `origin/${base}`],
      dirtyMsg: "Worktree has uncommitted changes that will not be included in the pull request.",
      unpushedMsg: (h, count) => count === undefined ? `Branch '${h}' does not appear to be pushed to origin yet. Push it before creating the pull request.` : "",
    });
    if (branch.error) return empty({ repo, error: branch.error });
    const head = branch.head!;
    if (head === base) return empty({ repo, head, base, error: `Cannot open a pull request from the default branch (${base}) into itself.` });

    const proposedTitle = task.title?.trim() || branch.commits[0]?.subject || head;
    const proposedBody = buildProposedPrBody(task, branch.commits);
    let existingPr: GithubPrSummary | undefined;
    try {
      existingPr = await findGithubPrForBranch(cwd, head, this.run);
    } catch (err) {
      const c = classifyGhError(err);
      return {
        ready: false, repo, head, base, commits: branch.commits, commitCount: branch.commits.length,
        dirty: branch.dirty, pushed: branch.pushed, proposedTitle, proposedBody, warnings: branch.warnings, error: c.message, errorKind: c.kind,
      };
    }

    const hasOpenPr = existingPr?.state.toUpperCase() === "OPEN";
    if (existingPr) {
      branch.warnings.push(hasOpenPr
        ? `An open pull request (#${existingPr.number}) already exists for branch '${head}'.`
        : `A ${existingPr.state.toLowerCase()} pull request (#${existingPr.number}) previously existed for branch '${head}'.`);
    }
    return {
      ready: !hasOpenPr && branch.commits.length > 0, repo, head, base, commits: branch.commits, commitCount: branch.commits.length,
      dirty: branch.dirty, pushed: branch.pushed, ...(existingPr ? { existingPr } : {}), proposedTitle, proposedBody, warnings: branch.warnings,
    };
  }

  /** Explicit user-confirmed PR creation. Checks for an existing open PR first and never runs `git push`. */
  async createPr(cwd: string, opts: CreateGithubPrOptions): Promise<CreatedGithubPr> {
    const head = opts.head?.trim();
    if (!head) throw new GhCliError("A head branch is required to create a pull request.", "unknown");
    const existing = await findGithubPrForBranch(cwd, head, this.run);
    if (existing && existing.state.toUpperCase() === "OPEN") {
      throw new GhCliError(`An open pull request (#${existing.number}) already exists for branch '${head}': ${existing.url}`, "unknown");
    }
    return createGithubPr(cwd, opts, this.run);
  }
}
