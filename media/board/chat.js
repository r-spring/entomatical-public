// Entomatical board, shared agent chat board drawer with parent-only priority injection.
const CB_TEXT_CAP = 8000, CB_MAX_TARGETS = 10;
let cbExtraTargets = [], cbLastListSig = "", cbLastOpen = false, cbLastParentSig = "";

function cbParentCards() {
  return (state.tasks || []).filter((t) => t && !t.parentId && !t.openedBy && !t.nativeSubagent && t.status !== "done" && !t.cancelled);
}
function cbMessages() {
  return Array.isArray(state.chat) ? state.chat : [];
}
function cbUnreadInfo(msgs) {
  if (!msgs.length) return { count: 0, priority: false };
  let start = 0;
  if (boardUi.chatSeenId) {
    const idx = msgs.findIndex((m) => m.id === boardUi.chatSeenId);
    if (idx >= 0) start = idx + 1;
  } else {
    const unread = msgs.filter((m) => m.from !== "user");
    return { count: unread.length, priority: unread.some((m) => m.priority) };
  }
  const tail = msgs.slice(start);
  return { count: tail.length, priority: tail.some((m) => m.priority) };
}

const cbBadge = el("span", { className: "cb-badge", hidden: true });
const cbTopBtn = el("button", {
  type: "button", className: "b b-ghost cb-btn", title: "Open agent chat board", ariaLabel: "Chat",
  onclick: () => cbToggleDrawer(),
}, icon("chat"), el("span", { textContent: "Chat" }), cbBadge);

const cbCount = el("span", { className: "cb-count" });
const cbCloseBtn = button("Close", () => cbCloseDrawer(), "", "b-ghost", "x");
const cbList = el("div", { className: "cb-list", data: { scroll: "cb-list" } });
const cbEmpty = el("div", { className: "cb-empty", textContent: "No chat messages yet." });
const cbTargetSelect = el("select", { className: "cb-select", ariaLabel: "Target card" });
const cbAddSelect = el("select", { className: "cb-select cb-add-select", ariaLabel: "Add target card", hidden: true });
const cbExtraWrap = el("div", { className: "cb-extra", hidden: true });
const cbPriorityBox = el("input", { type: "checkbox" });
const cbPriorityLabel = el("label", { className: "cb-pri-toggle" }, cbPriorityBox, el("span", { textContent: "Priority (inject)" }));
const cbHint = el("div", { className: "cb-hint", hidden: true });
const cbInput = el("textarea", { className: "cb-input", rows: 2, maxLength: CB_TEXT_CAP, placeholder: "Leave a message for agents..." });
const cbSendBtn = button("Send", () => cbSubmit(), "", "b-pri", "send");
const cbForm = el("form", {
  className: "cb-form",
  onsubmit: (e) => { e.preventDefault(); cbSubmit(); },
},
  el("div", { className: "cb-controls" }, cbTargetSelect, cbPriorityLabel),
  cbExtraWrap,
  cbHint,
  el("div", { className: "cb-compose-row" }, cbInput, cbSendBtn),
);

const cbDrawer = el("aside", { className: "cb-drawer", role: "dialog", ariaLabel: "Chat board", hidden: true },
  el("div", { className: "cb-head" },
    el("div", { className: "cb-head-left" }, el("strong", { textContent: "Chat board" }), cbCount),
    cbCloseBtn),
  cbList,
  cbForm);

function cbSelectedTargets() {
  const primary = cbTargetSelect.value;
  if (!primary) return [];
  const out = [primary];
  for (const id of cbExtraTargets) if (id && !out.includes(id)) out.push(id);
  return out;
}

function cbSyncFormState() {
  const parents = cbParentCards();
  const parentIds = new Set(parents.map((t) => t.id));
  cbExtraTargets = cbExtraTargets.filter((id) => parentIds.has(id));
  const sig = `${cbPriorityBox.checked ? 1 : 0}|${parents.map((t) => `${t.id}:${t.title}`).join("\0")}`;
  if (sig !== cbLastParentSig) {
    cbLastParentSig = sig;
    const prev = cbTargetSelect.value;
    const opts = [
      el("option", { value: "", textContent: "All (board)", disabled: cbPriorityBox.checked }),
      ...parents.map((t) => el("option", { value: t.id, textContent: t.title })),
    ];
    cbTargetSelect.replaceChildren(...opts);
    if (prev && parentIds.has(prev)) cbTargetSelect.value = prev;
    else if (!cbPriorityBox.checked) cbTargetSelect.value = "";
    else cbTargetSelect.value = parents[0]?.id || "";
  }
  const primary = cbTargetSelect.value;
  if (primary) {
    cbExtraTargets = cbExtraTargets.filter((id) => id !== primary);
    if (cbExtraTargets.length >= CB_MAX_TARGETS) cbExtraTargets = cbExtraTargets.slice(0, CB_MAX_TARGETS - 1);
  }
  const remaining = parents.filter((t) => t.id !== primary && !cbExtraTargets.includes(t.id));
  const canAddMore = cbSelectedTargets().length < CB_MAX_TARGETS;
  const showExtra = !!primary && (cbExtraTargets.length > 0 || (remaining.length > 0 && canAddMore));
  cbExtraWrap.hidden = !showExtra;
  if (showExtra) {
    const byId = new Map(parents.map((t) => [t.id, t.title]));
    const chips = cbExtraTargets.map((id) => el("span", { className: "cb-target-chip" },
      el("span", { textContent: byId.get(id) || id }),
      el("button", {
        type: "button", className: "cb-chip-x", ariaLabel: `Remove ${byId.get(id) || id}`, textContent: "×",
        onclick: () => { cbExtraTargets = cbExtraTargets.filter((x) => x !== id); cbSyncFormState(); },
      })));
    cbAddSelect.hidden = !remaining.length || !canAddMore;
    if (remaining.length && canAddMore) {
      cbAddSelect.replaceChildren(
        el("option", { value: "", textContent: "+ Add target" }),
        ...remaining.map((t) => el("option", { value: t.id, textContent: t.title })),
      );
      cbAddSelect.value = "";
    }
    cbExtraWrap.replaceChildren(...chips, cbAddSelect);
  }
  const trimmedLen = cbInput.value.trim().length, tooLong = trimmedLen > CB_TEXT_CAP;
  const priMissing = cbPriorityBox.checked && !cbSelectedTargets().length;
  cbHint.hidden = !priMissing && !tooLong;
  setText(cbHint, priMissing ? (parents.length ? "Choose a parent card for a priority message." : "No open parent cards available for priority injection.")
    : tooLong ? `Message exceeds the ${CB_TEXT_CAP}-character limit.` : "");
  cbSendBtn.disabled = priMissing || tooLong || !trimmedLen;
}

cbTargetSelect.addEventListener("change", () => cbSyncFormState());
cbAddSelect.addEventListener("change", () => {
  const id = cbAddSelect.value;
  if (id && !cbExtraTargets.includes(id) && cbSelectedTargets().length < CB_MAX_TARGETS) cbExtraTargets.push(id);
  cbAddSelect.value = "";
  cbSyncFormState();
});
cbPriorityBox.addEventListener("change", () => {
  if (cbPriorityBox.checked && !cbTargetSelect.value) {
    const parents = cbParentCards();
    if (boardUi.sel && parents.some((t) => t.id === boardUi.sel)) cbTargetSelect.value = boardUi.sel;
  }
  cbLastParentSig = "";
  cbSyncFormState();
});
cbInput.addEventListener("input", () => cbSyncFormState());
cbInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    cbSubmit();
  }
});

function cbSubmit() {
  const text = cbInput.value.trim();
  const targets = cbSelectedTargets();
  const priority = cbPriorityBox.checked;
  if (!text || text.length > CB_TEXT_CAP || targets.length > CB_MAX_TARGETS || (priority && !targets.length)) return;
  send("chatPost", { text, targets, priority });
  cbInput.value = "";
  cbExtraTargets = [];
  cbSyncFormState();
  cbInput.focus();
}
function cbRestoreFailed(m) {
  if (!m || cbInput.value.trim()) return;
  if (typeof m.text === "string") cbInput.value = m.text;
  cbPriorityBox.checked = !!m.priority;
  const targets = Array.isArray(m.targets) ? m.targets.filter((x) => typeof x === "string" && x) : [];
  cbLastParentSig = "";
  cbSyncFormState();
  if (targets.length) {
    const parents = new Set(cbParentCards().map((t) => t.id));
    const valid = targets.filter((id) => parents.has(id)).slice(0, CB_MAX_TARGETS);
    if (valid.length) { cbTargetSelect.value = valid[0]; cbExtraTargets = valid.slice(1); }
    else cbExtraTargets = [];
  } else if (!m.priority) {
    cbTargetSelect.value = "";
    cbExtraTargets = [];
  }
  cbSyncFormState();
  if (boardUi.chatOpen && !cbDrawer.hidden) cbInput.focus();
}

function cbOpenCardLink(id) {
  cbCloseDrawer();
  openCard(id, { focus: true });
}

function cbRenderMessages(msgs, jumpToBottom) {
  const sig = JSON.stringify(msgs.map((m) => [m.id, m.at, m.from, m.to, m.priority, m.text]));
  if (sig === cbLastListSig) {
    if (jumpToBottom) cbList.scrollTop = cbList.scrollHeight;
    return;
  }
  const nearBottom = cbList.scrollHeight - cbList.clientHeight - cbList.scrollTop < 48;
  cbLastListSig = sig;
  setText(cbCount, msgs.length ? `${msgs.length}` : "");
  if (!msgs.length) {
    cbList.replaceChildren(cbEmpty);
    return;
  }
  const nodes = msgs.map((m) => {
    const sender = m.from === "user"
      ? el("span", { className: "cb-from", textContent: "You" })
      : el("button", { type: "button", className: "cb-link", title: "Open card", onclick: () => cbOpenCardLink(m.from) }, m.fromTitle || m.from);
    const targets = m.to === "all"
      ? [el("span", { className: "cb-to-all", textContent: "All" })]
      : m.to.flatMap((id, idx) => [
        idx ? ", " : null,
        el("button", { type: "button", className: "cb-link", title: "Open target card", onclick: () => cbOpenCardLink(id) }, m.toTitles?.[id] || id),
      ].filter((x) => x !== null));
    return el("article", { className: m.priority ? "cb-msg pri" : "cb-msg" },
      el("div", { className: "cb-msg-head" },
        sender,
        el("span", { className: "cb-arrow", textContent: "→" }),
        ...targets,
        m.priority ? el("span", { className: "cb-pri-pill", textContent: "Priority" }) : null,
        el("span", { className: "cb-time", textContent: m.at ? stamp(m.at) : "" })),
      el("div", { className: "cb-text", textContent: m.text }));
  });
  cbList.replaceChildren(...nodes);
  if (jumpToBottom || nearBottom) cbList.scrollTop = cbList.scrollHeight;
}

function cbOpenDrawer() {
  const msgs = cbMessages();
  const lastId = msgs.at(-1)?.id || boardUi.chatSeenId;
  setUi({ chatOpen: true, ...(lastId ? { chatSeenId: lastId } : {}) });
  requestAnimationFrame(() => { if (!cbDrawer.hidden) cbInput.focus(); });
}
function cbCloseDrawer() {
  if (!boardUi.chatOpen) return;
  setUi({ chatOpen: false });
  if (isShown(cbTopBtn)) cbTopBtn.focus();
}
function cbToggleDrawer() {
  if (boardUi.chatOpen) cbCloseDrawer();
  else cbOpenDrawer();
}

const chatBoardTopControl = () => cbTopBtn;
const mountChatBoardOverlays = (root) => { if (cbDrawer.parentNode !== root) root.append(cbDrawer); };
function chatBoardPopup() {
  return boardUi.chatOpen && !cbDrawer.hidden ? { el: cbDrawer, close: cbCloseDrawer } : null;
}

function syncChatBoard() {
  const msgs = cbMessages();
  const open = !!boardUi.chatOpen;
  if (open && msgs.length) {
    const lastId = msgs[msgs.length - 1].id;
    if (boardUi.chatSeenId !== lastId) { boardUi.chatSeenId = lastId; saveBoardUi(); }
  }
  const unread = open ? { count: 0, priority: false } : cbUnreadInfo(msgs);
  cbBadge.hidden = unread.count === 0;
  cbBadge.classList.toggle("pri", unread.priority);
  setText(cbBadge, unread.count > 99 ? "99+" : unread.count ? String(unread.count) : "");
  cbTopBtn.setAttribute("aria-expanded", String(open));
  cbDrawer.hidden = !open;
  if (open) {
    cbRenderMessages(msgs, !cbLastOpen);
    cbSyncFormState();
  }
  cbLastOpen = open;
}
