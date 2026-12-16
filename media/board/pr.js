// Entomatical board, Pull Requests UI: multi-host PR list, editable Create PR modal, review comments dialog, and live card PR status.
const PR_HOST_NAMES = { gitlab: "GitLab", azure: "Azure DevOps", bitbucket: "Bitbucket", github: "GitHub" };
const prHostName = (host) => PR_HOST_NAMES[host] || "Git";
const prPrefixOf = (host) => host === "gitlab" ? "!" : "#";
const prShortOf = (host) => host === "gitlab" ? "MR" : "PR";
function prNumberOf(t) {
  if (Number.isInteger(t?.pullRequestNumber) && t.pullRequestNumber > 0) return t.pullRequestNumber;
  const m = /\/(?:pull|-\/merge_requests|pullrequest|pull-requests)\/(\d+)(?:[/?#]|$)/i.exec(t?.pullRequest || "");
  return m ? Number(m[1]) : undefined;
}
function prHostOf(t) {
  if (t?.prStatus?.host) return t.prStatus.host;
  if (t?.pullRequestHost) return t.pullRequestHost;
  const u = t?.pullRequest || "";
  if (/\/-\/merge_requests\/\d+/i.test(u)) return "gitlab";
  if (/dev\.azure\.com|visualstudio\.com|\/pullrequest\/\d+/i.test(u)) return "azure";
  if (/bitbucket\.org|\/pull-requests\/\d+/i.test(u)) return "bitbucket";
  return state.pr?.repo?.host || "github";
}
function prSummaryChipsFrom(pr) {
  if (!pr) return [];
  const prefix = prPrefixOf(pr.host), short = prShortOf(pr.host);
  const st = pr.state === "MERGED" ? "Merged" : pr.state === "CLOSED" ? "Closed" : pr.isDraft ? "Draft" : "Open";
  const chips = [chipEl(`${short} ${prefix}${pr.number} · ${st}`, pr.state === "MERGED" ? "pr-merged" : "", `${prHostName(pr.host)} ${short} ${prefix}${pr.number}: ${pr.title || st}`)];
  if (pr.state === "OPEN") {
    if (pr.reviewDecision === "APPROVED") chips.push(chipEl("Approved", "pr-ok"));
    else if (pr.reviewDecision === "CHANGES_REQUESTED") chips.push(chipEl("Changes requested", "warn"));
    else if (pr.reviewDecision === "REVIEW_REQUIRED") chips.push(chipEl("Review needed"));
    if (pr.checksState === "SUCCESS") chips.push(chipEl("Checks passed", "pr-ok", pr.checksSummary || "Checks passed"));
    else if (pr.checksState === "FAILURE") chips.push(chipEl("Checks failing", "err", pr.checksSummary || "Checks failing"));
    else if (pr.checksState === "PENDING") chips.push(chipEl("Checks running", "warn", pr.checksSummary || "Checks running"));
    if (pr.mergeable === "CONFLICTING") chips.push(chipEl("Merge conflicts", "err"));
  }
  return chips;
}
function prStatusChips(t) {
  const num = prNumberOf(t);
  if (!num && !t.pullRequest) return [];
  const live = t.prStatus || (num ? state.pr?.byNumber?.[String(num)] : undefined);
  if (live) return prSummaryChipsFrom(live);
  const host = prHostOf(t), label = num ? `${prShortOf(host)} ${prPrefixOf(host)}${num}` : prShortOf(host);
  return [chipEl(label, "", t.pullRequestTitle || t.pullRequest || label)];
}
function prCardSection(t) {
  const num = prNumberOf(t);
  if (!num && !t.pullRequest) return null;
  const live = t.prStatus || (num ? state.pr?.byNumber?.[String(num)] : undefined), host = live?.host || prHostOf(t);
  const prefix = prPrefixOf(host), short = prShortOf(host), url = live?.url || t.pullRequest || "";
  const head = live?.headRefName || t.pullRequestBranch || t.branch || "", base = live?.baseRefName || t.pullRequestBase || "", isOpen = !live || live.state === "OPEN";
  const metaParts = [prHostName(host), head && base ? `${head} → ${base}` : head, live?.author && `by ${live.author}`,
    typeof live?.commentCount === "number" && `${live.commentCount} comment${live.commentCount === 1 ? "" : "s"}`,
    live?.checksSummary && `Checks: ${live.checksSummary}`, live?.fetchedAt && `updated ${shortAge(live.fetchedAt)} ago`].filter(Boolean);
  const checksNode = live?.checks?.length ? el("details", {}, el("summary", { textContent: `Checks (${live.checks.length})` }),
    el("ul", { className: "pr-checks-list" }, ...live.checks.map((c) => {
      const cls = c.status === "SUCCESS" ? "pr-check-ok" : c.status === "FAILURE" ? "pr-check-fail" : c.status === "PENDING" ? "pr-check-pend" : "muted";
      const mark = c.status === "SUCCESS" ? "✓" : c.status === "FAILURE" ? "✗" : c.status === "PENDING" ? "…" : "·";
      const label = `${mark} ${c.name}${c.detail ? ` (${c.detail})` : ""}`;
      return el("li", { className: cls }, c.url && /^https?:\/\//i.test(c.url) ? el("button", { type: "button", className: "lnk", textContent: label, onclick: () => send("openExternalUrl", { url: c.url }) }) : el("span", { textContent: label }));
    }))) : null;
  const acts = [
    url && /^https?:\/\//i.test(url) && button(`Open ${short}`, () => send("openPullRequest", { id: t.id }), "Open this pull request in your browser", "b-sec"),
    num && button("Refresh PR", () => send("prRefreshCard", { id: t.id }), "Refresh live PR status, checks, and review state", "b-sec"),
    isOpen && t.worktree && t.branch && button("Push to PR", () => send("prPush", { id: t.id }), "Push new commits from this card's branch to the pull request", "b-sec"),
    num && t.status !== "done" && button("Pull comments", () => send("prPullComments", { id: t.id }), "Load the latest PR review comments and failing checks to send to this card", "b-sec"),
    num && isOpen && button("Merge PR", () => send("prMerge", { id: t.id }), "Merge this pull request on the remote host after choosing merge strategy and confirming", "b-sec"),
  ].filter(Boolean);
  return el("div", { className: "pr-card-box" },
    el("div", { className: "pr-card-head" }, el("strong", { textContent: num ? `${short} ${prefix}${num}: ${live?.title || t.pullRequestTitle || t.title}` : (live?.title || t.pullRequestTitle || t.title) }), ...(live ? prSummaryChipsFrom(live) : prStatusChips(t))),
    el("div", { className: "pr-card-meta", textContent: metaParts.join(" · ") }), checksNode, acts.length ? el("div", { className: "row" }, ...acts) : null);
}

const prListStateSelect = choose("PR state", [["open", "Open"], ["all", "All"], ["merged", "Merged"], ["closed", "Closed"]]);
const prListSearchInput = el("input", { type: "search", placeholder: "Filter by title, branch, or #", ariaLabel: "Filter pull requests" });
const prListRefreshBtn = button("Refresh", () => requestPrListRefresh(), "Refresh pull requests from the remote host", "b-sec");
const prListRepoBadge = el("span", { className: "chip" });
const prListStatus = el("div", { className: "pr-status", role: "status" });
const prListError = el("div", { className: "pr-err", role: "alert", hidden: true });
const prListItems = el("div", { className: "pr-list" });
const prListDialog = hdrDialog("pr-dialog", "Pull Requests", null,
  el("div", { className: "pr-toolbar" }, prListStateSelect, prListSearchInput, prListRefreshBtn), prListStatus, prListError, prListItems);
prListDialog.querySelector("header h3").after(prListRepoBadge);

let prListSearchTimer, lastPrStateFilter;
const requestPrListRefresh = () => send("prRefresh", { state: prListStateSelect.value, search: prListSearchInput.value.trim(), includeCards: true });
prListStateSelect.onchange = requestPrListRefresh;
prListSearchInput.oninput = () => { clearTimeout(prListSearchTimer); prListSearchTimer = setTimeout(syncPrListDialog, 120); };
prListSearchInput.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); clearTimeout(prListSearchTimer); requestPrListRefresh(); } };
function openPrListDialog() {
  shutActionMenu(false); lastPrStateFilter = undefined; openDialog(prListDialog); syncPrListDialog();
  if (!state.pr?.loading) requestPrListRefresh();
  prListSearchInput.focus(); reportFocusState();
}
function syncPrListDialog() {
  if (!prListDialog.open) return;
  const p = state.pr;
  prListRepoBadge.hidden = !p?.repo;
  if (p?.repo) prListRepoBadge.textContent = `${prHostName(p.repo.host)} · ${p.repo.nameWithOwner}`;
  prListRefreshBtn.disabled = !!p?.loading;
  if (p?.stateFilter && p.stateFilter !== lastPrStateFilter) { lastPrStateFilter = p.stateFilter; prListStateSelect.value = p.stateFilter; }
  prListError.textContent = p?.error || ""; prListError.hidden = !p?.error;
  const q = prListSearchInput.value.trim().toLowerCase(), numQ = q.replace(/^[#!]+/, ""), all = p?.prs || [];
  const filtered = q ? all.filter((i) => (numQ && String(i.number) === numQ) || [i.title, i.headRefName, i.author].some((s) => (s || "").toLowerCase().includes(q))) : all;
  prListStatus.textContent = p?.loading ? "Loading pull requests…"
    : !p?.available && !p?.error ? "No PR remote detected for this repository. Configure a GitHub, GitLab, Azure DevOps, or Bitbucket remote (or set entomatical.pr.host)."
    : `${filtered.length} ${filtered.length === 1 ? "pull request" : "pull requests"}`;
  const cardByPr = new Map();
  for (const t of state.tasks || []) { const n = prNumberOf(t); if (n && !cardByPr.has(n)) cardByPr.set(n, t); }
  if (!filtered.length) { prListItems.replaceChildren(el("div", { className: "muted", textContent: p?.loading ? "" : "No pull requests match." })); return; }
  prListItems.replaceChildren(...filtered.map((pr) => {
    const prefix = prPrefixOf(pr.host), short = prShortOf(pr.host), linked = cardByPr.get(pr.number);
    const meta = [`${pr.headRefName || "?"} → ${pr.baseRefName || "?"}`, pr.author && `by ${pr.author}`, pr.updatedAt && `${shortAge(pr.updatedAt)} ago`, typeof pr.commentCount === "number" && `${pr.commentCount} comment${pr.commentCount === 1 ? "" : "s"}`].filter(Boolean).join(" · ");
    return el("div", { className: "pr-item" },
      el("div", { className: "pr-item-head" }, el("span", { className: "pr-item-num", textContent: `${prefix}${pr.number}` }), el("span", { className: "pr-item-title", textContent: pr.title || "(untitled)" })),
      el("div", { className: "chips" }, ...prSummaryChipsFrom(pr)),
      el("div", { className: "pr-item-meta", textContent: meta }),
      el("div", { className: "pr-item-acts" },
        button(`Work on ${short}`, () => send("prCreateCard", { number: pr.number, mode: "work" }), "Create a card checked out on this PR branch with PR description, review comments, and failing checks", "b-pri"),
        button(`Review ${short}`, () => send("prCreateCard", { number: pr.number, mode: "review" }), "Create a card checked out on this PR branch with PR description and comments for a read-only review", "b-sec"),
        linked ? button("Open card", () => { prListDialog.close(); openCard(linked.id, { focus: true }); }, `Open linked card: ${linked.title}`, "b-sec") : null,
        pr.url && /^https?:\/\//i.test(pr.url) ? button("Open in browser", () => send("openExternalUrl", { url: pr.url }), "", "b-ghost") : null));
  }));
}

const prCreateRepoInfo = el("div", { className: "pr-status" });
const prCreateBaseSelect = el("select", { id: "pr-create-base", ariaLabel: "Base branch" });
const prCreateTitleInput = el("input", { id: "pr-create-title", type: "text", placeholder: "Pull request title" });
const prCreateBodyInput = el("textarea", { id: "pr-create-body", rows: 8, placeholder: "Pull request description" });
const prCreateDraftBox = el("input", { id: "pr-create-draft", type: "checkbox" });
const prCreatePushBox = el("input", { id: "pr-create-push", type: "checkbox" });
const prCreatePushLabel = el("span", { textContent: "Push branch to remote" });
const prCreateWarnings = el("div", {}), prCreateCommits = el("ul", { className: "pr-commits", hidden: true });
const prCreateExisting = el("div", { className: "row", hidden: true }), prCreateError = el("div", { className: "pr-err", role: "alert", hidden: true });
const prCreateSubmitBtn = el("button", { className: "b b-pri", type: "submit", textContent: "Create PR" });
const prCreateCancelBtn = Object.assign(button("Cancel", () => prCreateDialog.close(), "", "b-sec"), { type: "button" });
const prCreateFields = el("fieldset", { className: "pr-fields" },
  field("Target base branch", prCreateBaseSelect), field("Title", prCreateTitleInput), field("Description", prCreateBodyInput),
  el("div", { className: "pr-toggles" }, el("label", { className: "toggle" }, prCreatePushBox, prCreatePushLabel), el("label", { className: "toggle" }, prCreateDraftBox, "Draft")),
  prCreateWarnings, prCreateCommits, prCreateExisting);
const prCreateDialog = hdrDialog("pr-dialog", "Create Pull Request", null, prCreateRepoInfo,
  el("form", { onsubmit: (e) => { e.preventDefault(); submitPrCreate(); } }, prCreateFields, prCreateError, el("div", { className: "row" }, prCreateSubmitBtn, prCreateCancelBtn)));

let prCreateTaskId = null, prCreatePreview = null, prCreateSubmitting = false, prPreviewSeq = 0;
prCreateDialog.addEventListener("close", () => { prPreviewSeq++; prCreateSubmitting = false; });
function syncPrCreateButtonLabel() {
  const push = prCreatePushBox.checked, draft = prCreateDraftBox.checked, short = prShortOf(prCreatePreview?.repo?.host);
  prCreateSubmitBtn.textContent = prCreateSubmitting ? (push ? `Pushing & creating ${short}…` : `Creating ${short}…`)
    : push ? (draft ? `Push & Create Draft ${short}` : `Push & Create ${short}`) : (draft ? `Create Draft ${short}` : `Create ${short}`);
}
prCreateDraftBox.onchange = prCreatePushBox.onchange = syncPrCreateButtonLabel;
prCreateBaseSelect.onchange = () => {
  if (!prCreateTaskId || prCreateSubmitting) return;
  prCreateSubmitBtn.disabled = true;
  prCreateRepoInfo.textContent = "Updating preview for base branch…";
  send("prPreview", { id: prCreateTaskId, base: prCreateBaseSelect.value, request: ++prPreviewSeq });
};
function openPrCreateDialog(taskId) {
  shutActionMenu(false); prCreateTaskId = taskId; prCreatePreview = null; prCreateSubmitting = false;
  prCreateFields.disabled = prCreateSubmitBtn.disabled = prCreateError.hidden = prCreateExisting.hidden = prCreateCommits.hidden = true;
  prCreateWarnings.replaceChildren(); prCreateRepoInfo.textContent = "Loading PR preview…";
  syncPrCreateButtonLabel();
  openDialog(prCreateDialog); send("prPreview", { id: taskId, request: ++prPreviewSeq }); reportFocusState();
}
function applyPrPreview(msg) {
  if (!prCreateDialog.open || msg.taskId !== prCreateTaskId) return;
  if (msg.request !== undefined && msg.request !== prPreviewSeq) return;
  prCreateSubmitting = false;
  if (msg.error || msg.preview?.error) {
    prCreateFields.disabled = !prCreatePreview; prCreateSubmitBtn.disabled = true; prCreateRepoInfo.textContent = "";
    prCreateError.textContent = msg.error || msg.preview.error; prCreateError.hidden = false; return;
  }
  const p = msg.preview, firstLoad = !prCreatePreview;
  prCreatePreview = p; prCreateError.hidden = true; prCreateFields.disabled = false;
  const hostLabel = prHostName(p.repo?.host), short = prShortOf(p.repo?.host);
  prCreateRepoInfo.textContent = `${hostLabel} · ${p.repo?.nameWithOwner || ""} · ${p.head} → ${p.base} (${p.commitCount} commit${p.commitCount === 1 ? "" : "s"})`;
  const choices = p.baseChoices?.length ? p.baseChoices : [p.base || "main"];
  fillSelect(prCreateBaseSelect, choices.map((b) => [b, b]));
  prCreateBaseSelect.value = p.base || choices[0];
  if (firstLoad) { prCreateTitleInput.value = p.proposedTitle || ""; prCreateBodyInput.value = p.proposedBody || ""; prCreateDraftBox.checked = false; }
  prCreatePushBox.checked = p.pushed === false || (p.unpushedCount ?? 0) > 0;
  prCreatePushLabel.textContent = p.pushed === false ? `Push new branch to ${p.repo?.remote || "origin"}`
    : p.unpushedCount > 0 ? `Push ${p.unpushedCount} unpushed commit${p.unpushedCount === 1 ? "" : "s"} to ${p.repo?.remote || "origin"}`
    : `Push branch to ${p.repo?.remote || "origin"} (already up to date)`;
  prCreateWarnings.replaceChildren(...(p.warnings || []).map((w) => el("div", { className: "pr-warn", textContent: w })));
  prCreateCommits.hidden = !p.commits?.length;
  if (p.commits?.length) prCreateCommits.replaceChildren(...p.commits.slice(0, 8).map((c) => el("li", {}, el("code", { textContent: c.sha }), ` ${c.subject || "(no subject)"}`)), ...(p.commits.length > 8 ? [el("li", { textContent: `… and ${p.commits.length - 8} more` })] : []));
  const hasOpen = p.existingPr?.state === "OPEN";
  prCreateExisting.hidden = !hasOpen;
  if (hasOpen) prCreateExisting.replaceChildren(
    ...(p.existingPr.url && /^https?:\/\//i.test(p.existingPr.url) ? [Object.assign(button(`Open ${short} ${prPrefixOf(p.existingPr.host)}${p.existingPr.number}`, () => send("openExternalUrl", { url: p.existingPr.url }), "", "b-sec"), { type: "button" })] : []),
    Object.assign(button("Push new commits", () => { send("prPush", { id: prCreateTaskId }); prCreateDialog.close(); }, "", "b-pri"), { type: "button" }));
  prCreateSubmitBtn.disabled = !!hasOpen || p.commitCount === 0;
  syncPrCreateButtonLabel();
  if (firstLoad) prCreateTitleInput.focus();
}
function submitPrCreate() {
  if (!prCreateDialog.open || prCreateSubmitBtn.disabled || !prCreateTaskId || !prCreatePreview || prCreateSubmitting) return;
  const title = prCreateTitleInput.value.trim();
  if (!title) { prCreateError.textContent = "Enter a pull request title."; prCreateError.hidden = false; prCreateTitleInput.focus(); return; }
  prCreateSubmitting = prCreateFields.disabled = prCreateSubmitBtn.disabled = prCreateError.hidden = true;
  syncPrCreateButtonLabel();
  send("prSubmitCreate", { id: prCreateTaskId, head: prCreatePreview.head, base: prCreateBaseSelect.value || prCreatePreview.base, title, body: prCreateBodyInput.value, draft: prCreateDraftBox.checked, push: prCreatePushBox.checked });
}
function applyPrCreated(msg) { if (msg.taskId === prCreateTaskId) { prCreateSubmitting = false; if (prCreateDialog.open) prCreateDialog.close(); } }
function applyPrCreateError(msg) {
  if (msg.taskId !== prCreateTaskId) return;
  prCreateSubmitting = prCreateFields.disabled = prCreateSubmitBtn.disabled = prCreateError.hidden = false;
  prCreateError.textContent = msg.error || "Could not create pull request.";
  syncPrCreateButtonLabel();
}

const prCommentsText = el("textarea", { rows: 12, ariaLabel: "PR review comments to send" });
const prCommentsError = el("div", { className: "pr-err", role: "alert", hidden: true });
const prCommentsSendBtn = button("Send to card", () => submitPrComments(), "Send these review comments as a follow-up prompt to this card's session", "b-pri");
const prCommentsDialog = hdrDialog("pr-dialog", "PR Review Comments", null,
  el("div", { className: "pr-status", textContent: "Review or edit before sending to this card's session." }),
  prCommentsText, prCommentsError,
  el("div", { className: "row" }, prCommentsSendBtn,
    button("Copy", () => navigator.clipboard?.writeText?.(prCommentsText.value).catch(() => undefined), "Copy comments to clipboard", "b-sec"),
    button("Close", () => prCommentsDialog.close(), "", "b-sec")));
let prCommentsTaskId = null;
function applyPrCommentsLoaded(msg) {
  prCommentsTaskId = msg.taskId; prCommentsText.value = msg.text || ""; prCommentsError.hidden = true; prCommentsSendBtn.disabled = false;
  openDialog(prCommentsDialog); prCommentsText.focus(); reportFocusState();
}
function submitPrComments() {
  if (!prCommentsTaskId || !prCommentsText.value.trim()) return;
  prCommentsSendBtn.disabled = prCommentsError.hidden = true;
  send("prSendComments", { id: prCommentsTaskId, text: prCommentsText.value });
}
function applyPrCommentsSent(msg) { if (msg.taskId === prCommentsTaskId) { prCommentsSendBtn.disabled = false; if (prCommentsDialog.open) prCommentsDialog.close(); } }
function applyPrCommentsError(msg) {
  if (msg.taskId !== prCommentsTaskId) return;
  prCommentsSendBtn.disabled = prCommentsError.hidden = false;
  prCommentsError.textContent = msg.error || "Could not send comments.";
}
const prAnyDialogOpen = () => prListDialog.open || prCreateDialog.open || prCommentsDialog.open;
