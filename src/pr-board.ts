/**
 * Stateful multi-host Pull Request board controller.
 * Extends `AsyncContextBoard` for generation-guarded refresh/reset/viewState lifecycle.
 */
import { AsyncContextBoard, sameOptPath } from "./async-context-board";
import { git } from "./git";
import {
  buildProposedPrBody,
  classifyCliError,
  createPr,
  DEFAULT_PR_CONTEXT_MAX_CHARS,
  DEFAULT_PR_LIMIT,
  detectPrRepo,
  fetchPrDetail,
  findPrForBranch,
  formatPrContext,
  inferHostFromPrUrl,
  inspectPrBranch,
  listPrs,
  mergePr,
  parsePrNumberFromUrl,
  PrProviderError,
  type CreatedPr,
  type CreatePrOptions,
  type ListPrsOptions,
  type MergedPrResult,
  type MergePrOptions,
  type PrCheckItem,
  type PrDetail,
  type PrErrorKind,
  type PrGitRunner,
  type PrHost,
  type PrHostSetting,
  type PrRepoInfo,
  type PrRunners,
  type PrSummary,
} from "./pr-provider";

export interface PrBoardOptions {
  runners?: PrRunners; onChange?: () => void; prLimit?: number; contextMaxChars?: number; hostOverride?: () => PrHostSetting;
}

/** Live PR snapshot attached to a card in the webview state. */
export interface CardPrStatus {
  host: PrHost; number: number; title: string; url: string; state: PrSummary["state"]; isDraft: boolean;
  author: string; headRefName: string; baseRefName: string; reviewDecision: PrSummary["reviewDecision"];
  checksState: PrSummary["checksState"]; checksSummary?: string; checks?: PrCheckItem[];
  mergeable: PrSummary["mergeable"]; commentCount?: number; updatedAt?: string; fetchedAt: string;
}

export interface PrViewState {
  available: boolean; repo?: PrRepoInfo; prs: PrSummary[];
  /** Keyed by PR number (string) for O(1) lookup by any card linked to that PR. */
  byNumber: Record<string, CardPrStatus>;
  error?: string; errorKind?: PrErrorKind; loading: boolean;
  stateFilter: "open" | "closed" | "merged" | "all"; search: string; refreshGen: number; cwd?: string;
}

export interface PrTaskInput {
  id?: string; title: string; prompt?: string; branch?: string; baseBranch?: string; worktree?: string; summary?: string;
  pullRequest?: string; pullRequestNumber?: number; pullRequestHost?: PrHost; pullRequestBranch?: string; pullRequestBase?: string;
  github?: { issueNumber?: number; issueUrl?: string; issueTitle?: string };
}
export interface PrCommit { sha: string; subject: string }
export interface PrPreview {
  ready: boolean; repo?: PrRepoInfo; head?: string; base?: string; baseChoices: string[];
  commits: PrCommit[]; commitCount: number; dirty?: boolean; pushed?: boolean; unpushedCount?: number;
  existingPr?: PrSummary; proposedTitle: string; proposedBody: string; warnings: string[];
  error?: string; errorKind?: PrErrorKind;
}

function toPrSummary(pr: PrSummary | PrDetail): PrSummary {
  const { body: _body, comments: _comments, totalComments: _totalComments, reviews: _reviews, checks: _checks, files: _files, ...summary } = pr as PrDetail;
  return summary;
}

function toCardPrStatus(pr: PrSummary | PrDetail, existing?: CardPrStatus): CardPrStatus {
  const detailChecks = "checks" in pr && Array.isArray(pr.checks) ? pr.checks : existing?.checks;
  const commentCount = pr.commentCount ?? existing?.commentCount;
  return {
    host: pr.host, number: pr.number, title: pr.title, url: pr.url, state: pr.state, isDraft: pr.isDraft,
    author: pr.author, headRefName: pr.headRefName, baseRefName: pr.baseRefName,
    reviewDecision: pr.reviewDecision, checksState: pr.checksState, mergeable: pr.mergeable,
    ...(pr.checksSummary ? { checksSummary: pr.checksSummary } : {}),
    ...(detailChecks?.length ? { checks: detailChecks } : {}),
    ...(commentCount !== undefined ? { commentCount } : {}),
    ...(pr.updatedAt ? { updatedAt: pr.updatedAt } : {}),
    fetchedAt: new Date().toISOString(),
  };
}

export class PrBoard extends AsyncContextBoard<PrRepoInfo, PrErrorKind> {
  private readonly runners: PrRunners;
  private readonly gitRun: PrGitRunner;
  private readonly prLimit: number;
  private readonly contextMaxChars: number;
  private readonly hostOverride: () => PrHostSetting;
  private prs: PrSummary[] = [];
  private byNumber = new Map<number, CardPrStatus>();
  private stateFilter: "open" | "closed" | "merged" | "all" = "open";

  constructor(opts: PrBoardOptions = {}) {
    super(opts.onChange);
    this.runners = opts.runners ?? {};
    this.gitRun = opts.runners?.git ?? ((cwd, args) => git(cwd, args));
    this.prLimit = opts.prLimit ?? DEFAULT_PR_LIMIT;
    this.contextMaxChars = opts.contextMaxChars ?? DEFAULT_PR_CONTEXT_MAX_CHARS;
    this.hostOverride = opts.hostOverride ?? (() => "auto");
  }

  protected override clearItems(): void { this.prs = []; }
  protected override clearRepoState(): void { super.clearRepoState(); this.byNumber.clear(); }
  protected override onResetExtra(): void { this.stateFilter = "open"; }

  private cachedRepo(cwd: string): PrRepoInfo | undefined {
    return this.repo && sameOptPath(this.cwd, cwd) ? this.repo : undefined;
  }

  private recordStatus(pr: PrSummary | PrDetail): CardPrStatus {
    const status = toCardPrStatus(pr, this.byNumber.get(pr.number));
    this.byNumber.set(pr.number, status);
    const idx = this.prs.findIndex((p) => p.number === pr.number);
    if (idx >= 0) this.prs[idx] = { ...this.prs[idx], ...toPrSummary(pr) };
    return status;
  }

  viewState(): PrViewState {
    const byNumber: Record<string, CardPrStatus> = {};
    for (const [num, s] of this.byNumber.entries()) {
      byNumber[String(num)] = { ...s, ...(s.checks ? { checks: s.checks.map((c) => ({ ...c })) } : {}) };
    }
    return { ...this.baseViewState(), prs: this.prs.map((p) => ({ ...p })), byNumber, stateFilter: this.stateFilter };
  }

  /** Lightweight host detection without fetching the PR list yet (used at board startup to decide whether PR controls show). */
  async detectOnly(cwd: string): Promise<PrRepoInfo | undefined> {
    if (!cwd?.trim()) return undefined;
    if (this.loading && sameOptPath(this.cwd, cwd.trim())) return this.repo;
    const { gen, targetCwd } = this.beginRefresh(cwd);
    const detected = await detectPrRepo(targetCwd, this.hostOverride(), this.runners);
    if (!this.isCurrent(gen)) return this.repo;
    this.available = !!detected.repo;
    this.repo = detected.repo;
    this.error = detected.repo ? undefined : detected.error;
    this.errorKind = detected.repo ? undefined : detected.errorKind;
    this.loading = false;
    this.onChange();
    return this.repo;
  }

  /** Refreshes detected PR repo and PR list (optionally filtered by state/search). */
  async refresh(cwd: string, opts?: { state?: ListPrsOptions["state"]; search?: string }): Promise<PrViewState> {
    if (opts?.state) this.stateFilter = opts.state;
    const { gen, targetCwd } = this.beginRefresh(cwd, opts?.search);
    if (!targetCwd) { this.loading = false; this.onChange(); return this.viewState(); }
    this.loading = true;
    this.onChange();

    const override = this.hostOverride();
    const detected = await detectPrRepo(targetCwd, override, this.runners);
    if (!this.isCurrent(gen)) return this.viewState();
    if (!detected.repo) {
      this.setErrorState(gen, false, undefined, detected.error, detected.errorKind);
      return this.viewState();
    }
    try {
      const prs = await listPrs(targetCwd, { state: this.stateFilter, limit: this.prLimit, search: this.search || undefined, hostOverride: override }, this.runners, detected.repo);
      if (!this.isCurrent(gen)) return this.viewState();
      this.available = true;
      this.repo = detected.repo;
      this.prs = prs;
      for (const pr of prs) this.byNumber.set(pr.number, toCardPrStatus(pr, this.byNumber.get(pr.number)));
      this.error = undefined;
      this.errorKind = undefined;
      this.loading = false;
      this.onChange();
    } catch (err) {
      const c = classifyCliError(detected.repo.host, err, detected.repo.host);
      const avail = c.kind !== "not-installed" && c.kind !== "not-authenticated" && c.kind !== "not-supported-repo";
      this.setErrorState(gen, avail, detected.repo, c.message, c.kind);
    }
    return this.viewState();
  }

  /** Refreshes full live status (including checks and review state) for one PR number and updates the cache. */
  async refreshPrStatus(cwd: string, number: number): Promise<CardPrStatus> {
    const gen = this.refreshGen;
    const detail = await fetchPrDetail(cwd, number, this.hostOverride(), this.runners, this.cachedRepo(cwd));
    if (!this.isCurrent(gen)) return toCardPrStatus(detail);
    const status = this.recordStatus(detail);
    this.onChange();
    return status;
  }

  /** Refreshes live statuses for a set of cards that have linked PRs (bounded concurrency, skips already merged unless forced). */
  async refreshLinkedCards(cwd: string, tasks: PrTaskInput[], force = false): Promise<void> {
    if (!cwd?.trim()) return;
    const gen = this.refreshGen;
    const sameCwd = sameOptPath(this.cwd, cwd);
    const numbers = new Set<number>();
    for (const t of tasks) {
      const n = t.pullRequestNumber ?? (t.pullRequest ? parsePrNumberFromUrl(t.pullRequest) : undefined);
      if (!n) continue;
      const cached = sameCwd ? this.byNumber.get(n) : undefined;
      if (!force && cached && (cached.state === "MERGED" || cached.state === "CLOSED")) continue;
      numbers.add(n);
    }
    if (!numbers.size) return;

    const override = this.hostOverride();
    let repo = this.cachedRepo(cwd);
    if (!repo) {
      const detected = await detectPrRepo(cwd, override, this.runners);
      if (!this.isCurrent(gen) || !detected.repo) return;
      if (!sameOptPath(this.cwd, cwd)) this.clearRepoState();
      this.available = true;
      this.repo = detected.repo;
      this.cwd = cwd;
      repo = detected.repo;
    }

    let changed = false;
    for (const n of [...numbers].slice(0, 12)) {
      if (!this.isCurrent(gen)) return;
      try {
        const detail = await fetchPrDetail(cwd, n, override, this.runners, repo);
        if (!this.isCurrent(gen)) return;
        this.recordStatus(detail);
        changed = true;
      } catch {
        if (!this.isCurrent(gen)) return;
      }
    }
    if (changed && this.isCurrent(gen)) this.onChange();
  }

  async fetchDetail(cwd: string, number: number): Promise<PrDetail> {
    const gen = this.refreshGen;
    const detail = await fetchPrDetail(cwd, number, this.hostOverride(), this.runners, this.cachedRepo(cwd));
    if (this.isCurrent(gen) && (!this.cwd || sameOptPath(this.cwd, cwd))) {
      this.recordStatus(detail);
      this.onChange();
    }
    return detail;
  }

  async fetchContext(cwd: string, number: number, mode: "review" | "work" | "comments", maxChars?: number): Promise<{ pr: PrDetail; context: string }> {
    const pr = await this.fetchDetail(cwd, number);
    return { pr, context: formatPrContext(pr, mode, maxChars ?? this.contextMaxChars) };
  }

  /** Read-only preview for creating a PR from a card branch. */
  async previewPr(cwd: string, task: PrTaskInput, opts?: { base?: string }): Promise<PrPreview> {
    const gitCwd = task.worktree?.trim() || cwd;
    const fallbackTitle = task.title?.trim() || "Pull request";
    const empty = (extra: Partial<PrPreview>): PrPreview => ({
      ready: false, baseChoices: [], commits: [], commitCount: 0, proposedTitle: fallbackTitle, proposedBody: buildProposedPrBody(task, []), warnings: [], ...extra,
    });

    const detected = await detectPrRepo(cwd, this.hostOverride(), this.runners);
    if (!detected.repo) {
      return empty({ error: detected.error ?? "This folder is not connected to a supported Git remote.", errorKind: detected.errorKind });
    }
    const repo = detected.repo, defaultBase = repo.defaultBranch || "main";
    const base = opts?.base?.trim() || task.pullRequestBase?.trim() || task.baseBranch?.trim() || defaultBase;
    const branch = await inspectPrBranch({
      gitRun: this.gitRun, gitCwd, branch: task.branch, base, defaultBase, remote: repo.remote,
      baseRefs: [`${repo.remote}/${base}`, base], collectBaseChoices: true,
      dirtyMsg: "Worktree has uncommitted changes that will not be included in the PR.",
      unpushedMsg: (h, count) => count === undefined
        ? `Branch '${h}' is not on ${repo.remote} yet — leave "Push branch" checked to push it before creating the PR.`
        : `${count} local commit${count === 1 ? "" : "s"} not pushed to ${repo.remote}/${h} yet.`,
    });
    if (branch.error) return empty({ repo, baseChoices: branch.baseChoices, error: branch.error });
    const head = branch.head!;
    if (head === base) return empty({ repo, head, base, baseChoices: branch.baseChoices, error: `Cannot open a pull request from '${base}' into itself.` });

    const proposedTitle = task.title?.trim() || branch.commits[0]?.subject || head;
    const proposedBody = buildProposedPrBody(task, branch.commits);
    let existingPr: PrSummary | undefined;
    try {
      existingPr = await findPrForBranch(cwd, head, this.hostOverride(), this.runners, repo);
      if (existingPr) this.byNumber.set(existingPr.number, toCardPrStatus(existingPr, this.byNumber.get(existingPr.number)));
    } catch (err) {
      const c = classifyCliError(repo.host, err, repo.host);
      return {
        ready: false, repo, head, base, baseChoices: branch.baseChoices, commits: branch.commits, commitCount: branch.commits.length,
        dirty: branch.dirty, pushed: branch.pushed, unpushedCount: branch.unpushedCount, proposedTitle, proposedBody, warnings: branch.warnings,
        error: c.message, errorKind: c.kind,
      };
    }

    const hasOpenPr = existingPr?.state === "OPEN";
    if (existingPr) {
      branch.warnings.push(hasOpenPr
        ? `An open PR (#${existingPr.number}) already exists for branch '${head}'.`
        : `A ${existingPr.state.toLowerCase()} PR (#${existingPr.number}) previously existed for branch '${head}'.`);
    }
    return {
      ready: !hasOpenPr && branch.commits.length > 0, repo, head, base, baseChoices: branch.baseChoices,
      commits: branch.commits, commitCount: branch.commits.length, dirty: branch.dirty, pushed: branch.pushed, unpushedCount: branch.unpushedCount,
      ...(existingPr ? { existingPr } : {}), proposedTitle, proposedBody, warnings: branch.warnings,
    };
  }

  /** Pushes a card branch to the remote (used for auto-push on PR create or pushing follow-up commits). */
  async pushBranch(gitCwd: string, branch: string, remote = "origin", opts?: { fromHead?: boolean }): Promise<{ headSha: string }> {
    const cleanBranch = branch.trim();
    if (!cleanBranch) throw new PrProviderError("No branch to push.", "unknown");
    let useHead = opts?.fromHead === true;
    if (!useHead) {
      const currentHead = await this.gitRun(gitCwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]).then((s) => s.trim(), () => "");
      useHead = currentHead === cleanBranch;
    }
    if (useHead) {
      await this.gitRun(gitCwd, ["push", "-u", "--", remote, `HEAD:refs/heads/${cleanBranch}`]);
      return { headSha: (await this.gitRun(gitCwd, ["rev-parse", "HEAD"])).trim() };
    }
    const sha = (await this.gitRun(gitCwd, ["rev-parse", "--verify", `refs/heads/${cleanBranch}`])).trim();
    await this.gitRun(gitCwd, ["push", "--", remote, `refs/heads/${cleanBranch}:refs/heads/${cleanBranch}`]);
    return { headSha: sha };
  }

  /** Explicit user-confirmed PR creation. Optionally pushes the branch first when `push` is true. */
  async createPr(cwd: string, opts: CreatePrOptions & { push?: boolean; gitCwd?: string; remote?: string }): Promise<CreatedPr & { headSha?: string }> {
    const head = opts.head?.trim();
    if (!head) throw new PrProviderError("A head branch is required to create a pull request.", "unknown");
    const repo = this.cachedRepo(cwd) ?? (await detectPrRepo(cwd, this.hostOverride(), this.runners)).repo;
    let headSha: string | undefined;
    if (opts.push) headSha = (await this.pushBranch(opts.gitCwd || cwd, head, opts.remote || repo?.remote || "origin")).headSha;

    const existing = await findPrForBranch(cwd, head, this.hostOverride(), this.runners, repo);
    if (existing && existing.state === "OPEN") {
      throw new PrProviderError(`An open pull request (#${existing.number}) already exists for branch '${head}': ${existing.url}`, "unknown", { host: existing.host });
    }

    const created = await createPr(cwd, { ...opts, hostOverride: this.hostOverride() }, this.runners, repo);
    const prNumber = created.number ?? parsePrNumberFromUrl(created.url);
    if (prNumber) {
      this.byNumber.set(prNumber, {
        host: created.host ?? repo?.host ?? inferHostFromPrUrl(created.url) ?? "github",
        number: prNumber, title: opts.title.trim(), url: created.url, state: "OPEN", isDraft: Boolean(opts.draft),
        author: "you", headRefName: head, baseRefName: opts.base?.trim() || repo?.defaultBranch || "main",
        reviewDecision: "", checksState: "NONE", mergeable: "UNKNOWN", fetchedAt: new Date().toISOString(),
      });
      this.onChange();
    }
    return { ...created, ...(headSha ? { headSha } : {}) };
  }

  /** Explicit user-confirmed PR merge. Updates cached PR status to MERGED on success. */
  async mergePr(cwd: string, number: number, opts: MergePrOptions = {}): Promise<MergedPrResult> {
    const res = await mergePr(cwd, number, { ...opts, hostOverride: this.hostOverride() }, this.runners, this.cachedRepo(cwd));
    const cached = this.byNumber.get(number);
    if (cached) this.byNumber.set(number, { ...cached, state: "MERGED", isDraft: false, fetchedAt: new Date().toISOString() });
    this.prs = this.prs.map((p) => (p.number === number ? { ...p, state: "MERGED", isDraft: false } : p));
    this.onChange();
    return res;
  }
}
