// Entomatical board, accounts: the Accounts popover's content (sign-ins, usage meters, the default account), the usage button and
// the Inbox rail's usage block, redrawn each minute. Loaded after form.js.
const accountList = el("div");
// The help line that stood beside the old Refresh button is now this button's tooltip.
const refreshAccounts = iconButton("Refresh usage", "refresh", () => send("accountRefresh"));
refreshAccounts.title = "Refresh sign-ins and usage. Usage also updates after sign-in.";
const addAccount = el("select", { ariaLabel: "Add account" },
  el("option", { value: "", textContent: "Add account" }),
  ...[["claude", "Claude"], ["codex", "Codex"], ["grok", "Grok"], ["antigravity", "Antigravity"]]
    .map(([value, textContent]) => el("option", { value, textContent, title: value === "antigravity" ? "Uses Antigravity's shared Google sign-in" : "" })));
addAccount.onchange = () => {
  const provider = addAccount.value;
  addAccount.value = "";
  if (["claude", "codex", "grok", "antigravity"].includes(provider)) send("accountAdd", provider === "claude" ? {} : { provider });
};
// Accounts open only from the usage button now; the rule that opened them while nothing ran (F50) is retired. Both stay declared,
// and the drafts still save accountsChoice as accountsOpen, so older saved drafts keep their shape; nothing reads them.
let accountsChoice = savedDrafts.accountsOpen;
let accountsKnownOpen = true;
let accountsAge = el("span", { className: "age", hidden: true }); // replaced on each redraw by paintAccountsAge
// Sync models (form.js) sits in this footer, so it takes the footer's button look beside Add account.
syncRow.querySelector("button")?.classList.add("b", "b-sec");
const accountsBox = el("section", { className: "accounts" },
  el("header", {}, el("h3", { textContent: "Accounts" }), accountsAge, refreshAccounts, iconButton("Close", "x", () => toggleAccounts(false))),
  accountList,
  el("footer", {}, addAccount, el("span", { className: "sp" }), syncRow));
let switchingAccount;
const loginOpen = new Set();

// The usage button (the looks' top bars) and the Inbox rail's usage block: the fullest windows of the signed-in accounts. Both are
// built once, moved by the looks, and repainted in place by paintUsage.
const usageButton = el("button", { className: "usage-btn", ariaLabel: "Accounts and usage", onclick: () => toggleAccounts() },
  ...usageButtonParts([], "wide"), icon("down"));
usageButton.setAttribute("aria-expanded", "false");
const allAccounts = el("button", { className: "lnk", textContent: "All accounts", onclick: () => toggleAccounts(true) });
const usageRail = el("div", { className: "ib-usage" }, el("h3", { textContent: "Usage" }), allAccounts);

// Model efficiency (F93, F106) was removed on 26 November 2026: it showed which work each model was given, not how efficient it was
// (docs/reviews/2026-11-26-model-efficiency.md). The cards' token counts went on 4 December 2026.

// A provider's own windows (Codex) are labelled by the length it reports, so a plan without a 5-hour limit never shows one.
// Codex Plus has 5-hour and weekly windows, Pro weekly only (OpenAI pricing and help pages, read 29 Oct 2026; see src/codex.ts).
const windowLabel = (m) => m === 300 ? "5-hour limit" : m === 7 * 1440 ? "Weekly limit" : m < 1440 ? `${m / 60}-hour limit` : `${m / 1440}-day limit`;
function accountWindows(u, plan) {
  if (u?.windows) return u.windows.map((w) => [w.minutes, { at: u.at, w: w.pct, wResets: w.resets }, "w"]);
  const windows = [];
  if (fiveHourShown(plan, u)) windows.push([300, u, "fiveHour"]);
  windows.push([7 * 1440, u, "week"]);
  // Per-model weekly limits (Fable): the fourth item is the model's name; each has its own reading time.
  for (const s of u?.scoped || []) windows.push([7 * 1440, { at: s.at, w: s.pct, wResets: s.resets }, "w", s.name]);
  return windows;
}

function grokWeeklyReading(row) {
  const q = row.weeklyQuota;
  return q && { at: Date.parse(q.readAt), week: q.percentUsed, weekResets: Date.parse(q.resetsAt) / 1000 };
}

// Every usage window a row shows, read once for the row, the header's age and topUsage. label: the full name (tooltips);
// word: the short name beside the meter; window: the lower-case phrase of the usage button and rail.
function accountReadings(r, now) {
  const windows = r.provider === "grok" ? (r.loggedIn ? [[7 * 1440, grokWeeklyReading(r), "week"]] : [])
    : r.provider === "antigravity" ? [] // Antigravity reports no usage
    : accountWindows(r.usage, r.plan);
  return windows.map(([minutes, reading, key, model]) => ({
    at: reading?.at,
    label: model ? `${model} weekly limit` : windowLabel(minutes),
    word: model || (minutes === 7 * 1440 ? "Weekly" : windowShort(minutes)),
    window: model ? `${model} weekly` : windowShort(minutes),
    q: usageWindow(reading, key, now, state.hostTimezone, state.hostTimeOffsets),
  }));
}

// The short name the usage button and rail give an account: the address before the @, else its folder or profile.
const accountShortName = (r) => (r.email || r.folder || "").split("@")[0];
const usageSentence = (a) => `${a.name} is at ${a.pct}% of its ${a.window} limit.`;

// Each signed-in account with a reading, by its fullest window, fullest first.
function topUsage() {
  const now = Date.now();
  return (state.accountRows || []).filter((r) => r.loggedIn).flatMap((r) => {
    const read = accountReadings(r, now).filter((x) => x.q.value !== undefined);
    if (!read.length) return [];
    const top = read.reduce((a, b) => (b.q.value > a.q.value ? b : a));
    const pct = Math.round(top.q.value);
    return [{ name: accountShortName(r), pct, window: top.window, level: usageLevel(pct) }];
  }).sort((a, b) => b.pct - a.pct);
}

// form "narrow": the fullest account's percentage. "wide": the two fullest with their meters, then how many more. "compact": the
// wide form's first meter alone, for a wide board whose row cannot hold the wide form (fitUsage).
function usageButtonParts(top, form) {
  if (!top.length) return [el("span", { className: "u", textContent: "Accounts" })];
  if (form === "narrow") return [el("span", { className: `u ${top[0].level}` }, "Usage", el("b", { textContent: `${top[0].pct}%` }))];
  const compact = form === "compact", more = compact ? 0 : top.length - 2;
  return [...top.slice(0, compact ? 1 : 2).map((a) => el("span", { className: `u ${a.level}` }, el("span", { className: "u-n", textContent: a.name, title: a.name }),
    meterBar(a.pct, usageSentence(a)), el("b", { textContent: `${a.pct}%` }), compact ? null : el("span", { className: "u-w", textContent: a.window }))),
  ...(more > 0 ? [el("span", { className: "u-more", textContent: `+${more}` })] : [])];
}

// On a wide board the button shows the wide form while its row holds it on one line, else the compact form (in the Table look's
// toolbar below about 1200 px). It is measured after the look has drawn the row (a frame later) and again when the board resizes.
let usageCompact = false, usageFitFrame = 0;
const usageForm = () => (currentMode() === "narrow" ? "narrow" : usageCompact ? "compact" : "wide");
function usageRowFits() {
  const row = usageButton.parentElement;
  if (row.scrollWidth > row.clientWidth + 1) return false;
  // One line: every drawn item's box overlaps every other's band (an empty spacer, 0 high, says nothing).
  const boxes = [...row.children].map((n) => n.getBoundingClientRect()).filter((b) => b.height > 0);
  return Math.max(...boxes.map((b) => b.top)) < Math.min(...boxes.map((b) => b.bottom));
}
function fitUsage() {
  usageFitFrame = 0;
  // A hidden board (or a button no look shows) cannot be measured: it keeps its form until the next paint.
  if (currentMode() === "narrow" || !usageButton.parentElement || !usageButton.getClientRects().length) return;
  const top = topUsage(), was = usageCompact;
  const paint = (compact) => { usageCompact = compact; usageButton.replaceChildren(...usageButtonParts(top, usageForm()), icon("down")); };
  if (usageCompact) paint(false);
  if (!usageRowFits()) paint(true);
  if (usageCompact !== was) placeAccounts(); // the row's height changed, so an open popover moves to the button again
}
const fitUsageSoon = () => { usageFitFrame ||= requestAnimationFrame(fitUsage); };
window.addEventListener("resize", fitUsageSoon);

function paintUsage() {
  const top = topUsage();
  usageButton.setAttribute("aria-expanded", String(boardUi.accounts));
  usageButton.ariaLabel = top.length ? `Accounts and usage. ${usageSentence(top[0])}` : "Accounts and usage";
  usageButton.replaceChildren(...usageButtonParts(top, usageForm()), icon("down"));
  fitUsageSoon();
  // The rows go and come back before the link, so a focused "All accounts" keeps its focus.
  usageRail.querySelectorAll(".ur").forEach((n) => n.remove());
  allAccounts.before(...top.slice(0, 3).map((a) => el("div", { className: `ur ${a.level}` },
    // The name alone shortens with an ellipsis, so a long name never pushes the window word out of view.
    el("span", { className: "ur-l" }, el("span", { className: "ur-n", textContent: a.name }), " ", el("small", { textContent: a.window })),
    meterBar(a.pct, usageSentence(a)), el("b", { textContent: `${a.pct}%` }))));
}

// The header's "Updated N min ago" follows the newest reading of any row; paintAges keeps it current between redraws.
function paintAccountsAge(newest) {
  const age = newest ? ageSpan(new Date(newest).toISOString(), "full") : el("span", { className: "age", hidden: true });
  accountsAge.replaceWith(age);
  accountsAge = age;
}

// ↑ ↓ (the user, 4 December 2026): each provider's accounts are a priority list. A Claude card at a 5-hour or weekly limit moves to
// the first account in this order that has room, and the new-task menu lists them in it. Shown when the provider has two or more.
function accountOrder(r, rows, id) {
  const peers = rows.filter((o) => (o.provider || "claude") === (r.provider || "claude")), place = peers.indexOf(r);
  if (peers.length < 2) return null;
  const arrow = (ariaLabel, iconName, by, title) => {
    const b = iconButton(ariaLabel, iconName, () => send("accountMove", { configDir: r.configDir, provider: r.provider, by }));
    b.classList.add("account-move");
    b.title = title;
    b.disabled = place + by < 0 || place + by >= peers.length;
    b.dataset.focusKey = `${id}:${by}`;
    return b;
  };
  return el("span", { className: "account-order" },
    arrow("Move account up", "up", -1, "Move up: tried earlier when a card hits a usage limit"),
    arrow("Move account down", "down", 1, "Move down: tried later when a card hits a usage limit"));
}

function manageLogin(id, ...actions) {
  const summary = el("summary", { textContent: "Manage login" });
  summary.dataset.focusKey = `${id}:manage`;
  const login = el("details", { className: "account-login", open: loginOpen.has(id) }, summary, el("div", { className: "row" }, ...actions));
  login.ontoggle = () => { if (login.open) loginOpen.add(id); else loginOpen.delete(id); };
  return login;
}

// The provider's initial, the account's name over its provider (in the provider's colour, F25) and plan, then whatever follows,
// kept together in .ac-a so the badge or use button and the arrows wrap under the name as one piece.
function accountHead(r, provider, name, plan, ...rest) {
  const after = rest.filter(Boolean);
  return el("div", { className: "ac-h" },
    el("span", { className: "pb", title: provider, textContent: provider[0] }),
    el("div", { className: "ac-n" }, el("b", { textContent: name, title: name }),
      el("span", {}, el("span", { className: `provider ${r.provider || "claude"}`, textContent: provider }), plan)),
    after.length ? el("span", { className: "ac-a" }, ...after) : null);
}

// One window: short name, meter and percentage, coloured by usageLevel; the full label, reading and reset are in the tooltip.
// A window with no figure ("Not reported", "Awaiting update") says so in the meter's place.
function meterRow({ label, word, q }) {
  const title = [`${label}: ${q.text}`, q.reset].filter(Boolean).join(" · ");
  const name = el("span", { textContent: word });
  if (q.value === undefined) return el("div", { className: "ac-m", title }, name, el("span", { className: "ac-x", textContent: q.text }));
  const pct = Math.round(q.value);
  return el("div", { className: `ac-m ${usageLevel(pct)}`, title }, name, meterBar(pct, `${label}: ${q.text}`), el("b", { textContent: `${pct}%` }));
}

// The row's last line keeps Manage login beside the final reset and the reading's age, without a separate controls row.
const accountStatus = (text, tip, login) => el("div", { className: "account-status" }, el("span", { textContent: text, title: tip }), login);

function accountRow(r, rows, now) {
  const id = `${r.provider || "claude"}:${r.configDir}`;
  // Every row button (Use in IDE and the Manage login ones) is the board's 28 px secondary button, not board.css's 24 px default.
  const act = (label, type, title) => {
    const b = dress(button(label, () => send(type, { configDir: r.configDir, provider: r.provider }), title), "b-sec");
    b.dataset.focusKey = `${id}:${type}`;
    return b;
  };
  const readings = accountReadings(r, now);
  const lastReset = readings.at(-1)?.q.reset;
  if (r.provider === "grok" || r.provider === "antigravity") {
    const grok = r.provider === "grok", name = grok ? "Grok" : "Antigravity";
    // F93: the email from the CLI's own sign-in record (Grok's auth.json, agy's log).
    const signed = r.loggedIn ? (r.email || "Signed in") : "Not signed in";
    const where = grok ? `Profile ${r.folder}` : `Shared Google sign-in${r.seenAt ? ` · from Antigravity's log written ${stamp(r.seenAt)}` : ""}`;
    const reported = readings.length && r.weeklyQuota ? `Reported ${stamp(r.weeklyQuota.readAt)}` : "";
    const login = manageLogin(id, act(r.loggedIn ? "Sign in again" : "Sign in", "accountLogin"), act(`Open ${name}`, "accountOpen"),
      !grok || r.removable ? act(grok ? "Remove" : "Hide", "accountRemove", grok ? "Move this profile and its history to the trash" : "Hide this row without changing the Google sign-in") : null);
    return el("div", { className: "account" },
      accountHead(r, name, signed, "", accountOrder(r, rows, id)),
      ...readings.map(meterRow),
      grok && r.usageError ? el("p", { className: "ac-x warn", textContent: r.usageError }) : null,
      accountStatus([where, lastReset, reported].filter(Boolean).join(" · "), grok ? "Usage shared across Grok products, including Build." : "", login));
  }
  const codex = r.provider === "codex";
  const u = r.usage;
  const mins = u ? Math.max(0, Math.floor((Date.now() - u.at) / 60000)) : 0;
  // One line under the meters: the last window's reset, then how old the reading is. How it updates moves to the tooltip.
  const age = u ? `reported ${mins < 1 ? "just now" : mins < 60 ? `${mins} min ago` : `${Math.floor(mins / 60)} h ago`}${mins >= 15 ? " · stale reading" : ""}` : "";
  const tip = u ? `${stamp(u.at)}. ${codex ? "Codex usage updates on Refresh usage and when the board opens." : "Updates when Claude reports usage."}` : "";
  const notes = [
    !r.loggedIn && `Folder: ${r.folder}`,
    r.expected && `Meant for ${r.expected}. Sign in again to fix.`,
    r.sameAs && `Same login as folder ${r.sameAs}; these folders share a quota.`,
  ].filter(Boolean);
  // The default for new Claude chats is a badge (its tooltip says what that means); the other Claude rows offer to become it.
  // Codex accounts are picked per task, so their rows have neither.
  let choice = null;
  if (!codex && r.active) {
    choice = el("span", { className: "badge", textContent: "Default",
      title: "IDE default applies to new Claude chats in all VS Code windows. Existing sessions keep their accounts. Codex accounts are picked per task." });
  } else if (!codex) {
    choice = act(switchingAccount === r.configDir ? "Switching…" : "Use in IDE", "accountUse", "Choose the default for new Claude chats and board tasks");
    choice.disabled = switchingAccount !== undefined || !r.loggedIn || !!r.expected;
    choice.onclick = () => { switchingAccount = r.configDir; renderAccounts(); send("accountUse", { configDir: r.configDir }); };
  }
  const plan = r.loggedIn && r.plan ? ` · ${r.plan}` : "";
  const accountName = r.loggedIn ? r.email || r.folder : "Not signed in";
  // ⚙ opens the account's settings on the web. The browser shows whichever account it is signed into, so the tooltip names this one.
  const site = codex ? "chatgpt.com" : "claude.ai";
  const settings = r.loggedIn ? act("⚙", "accountSettings", `Open settings on ${site}${r.email ? ` for ${r.email}` : ""}. Your browser shows the account it is signed into.`) : null;
  if (settings) { settings.ariaLabel = `Account settings on ${site}`; settings.classList.add("b-ico"); }
  const login = manageLogin(id, settings, act(r.loggedIn ? "Sign in again" : "Sign in", "accountLogin"), r.loggedIn ? act("Log out", "accountLogout") : null,
    r.configDir && !r.provider && !r.active ? act("Remove", "accountRemove", "Move this account folder to the trash") : null);
  return el("div", { className: "account" + (r.active ? " active" : "") },
    accountHead(r, codex ? "Codex" : "Claude", accountName, plan, choice, accountOrder(r, rows, id)),
    ...readings.map(meterRow),
    r.usageRefreshing ? el("p", { className: "ac-x", role: "status", textContent: "Refreshing usage…" }) : null,
    r.usageError ? el("p", { className: "ac-x", role: "status", textContent: r.usageError }) : null,
    notes.length ? el("p", { className: "ac-x", textContent: notes.join(" · ") }) : null,
    accountStatus(u ? [lastReset, age].filter(Boolean).join(" · ") : "Usage not available yet. Select Refresh usage to request it.", tip, login));
}

let lastAccountListKey = "", lastAccountListMin = -1, accountListDirty = false;
function renderAccounts(fromTimer = false) {
  if (fromTimer && copyOnSelect?.holding()) { renderHeld = true; return; }
  const rows = state.accountRows || [];
  const refreshing = rows.some((r) => r.usageRefreshing);
  refreshAccounts.disabled = refreshing;
  refreshAccounts.ariaLabel = refreshing ? "Refreshing…" : "Refresh usage";
  refreshAccounts.querySelector(".ic")?.classList.toggle("spin", refreshing);
  const now = Date.now();
  paintAccountsAge(Math.max(0, ...rows.flatMap((r) => accountReadings(r, now).map((x) => x.at)).filter(Number.isFinite)));
  const minute = Math.floor(now / 60_000);
  const listKey = typeof stateHash === "function"
    ? stateHash([rows, state.hostTimezone, state.hostTimeOffsets, switchingAccount, [...loginOpen]])
    : "";
  // While the popover is shut its rows wait; they are rebuilt when it opens if anything, or the minute, changed meanwhile.
  if (!boardUi.accounts) {
    if (fromTimer || (listKey && listKey === lastAccountListKey)) {
      if (minute !== lastAccountListMin) accountListDirty = true;
      return;
    }
  } else if (!fromTimer && listKey && listKey === lastAccountListKey && minute === lastAccountListMin && !accountListDirty) {
    return;
  }
  const focused = accountList.contains(document.activeElement) ? document.activeElement : undefined;
  const focusKey = focused?.dataset.focusKey;
  lastAccountListKey = listKey;
  lastAccountListMin = minute;
  accountListDirty = false;
  accountList.replaceChildren(...rows.map((r) => accountRow(r, rows, now)));
  if (focusKey !== undefined) [...accountList.querySelectorAll("[data-focus-key]")].find((e) => e.dataset.focusKey === focusKey)?.focus({ preventScroll: true });
}
// The board posts only when a task or session changes, so an idle board would show "just now" forever. Redraw each minute.
setInterval(() => { renderAccounts(true); paintUsage(); }, 60_000);
