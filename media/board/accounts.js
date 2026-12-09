// Entomatical board, accounts: the Accounts popover's content (sign-ins, usage meters, the default account), the usage button and
// the Inbox rail's usage block, redrawn each minute. Loaded after form.js.
const accountList = el("div");
let dailyUsageWrap, dailyUsageBody;
const openDailyTasks = new Set();
// The help line that stood beside the old Refresh button is now this button's tooltip.
const refreshAccounts = iconButton("Refresh usage", "refresh", () => send("accountRefresh"));
refreshAccounts.title = "Refresh sign-ins and usage. Usage also updates after sign-in.";
const addAccount = el("select", { ariaLabel: "Add account" },
  el("option", { value: "", textContent: "Add account" }),
  ...[["claude", "Claude"], ["codex", "Codex"], ["grok", "Grok"], ["antigravity", "Antigravity"]]
    .map(([value, textContent]) => el("option", { value, textContent, title: value === "antigravity" ? "Uses Antigravity's Google sign-in" : "" })));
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
const accountsTabs = el("div", { className: "ac-tabs", role: "tablist", ariaLabel: "Filter accounts by provider" });
const meterSettingsBtn = el("button", {
  type: "button",
  className: "lnk ac-cfg",
  textContent: "Meters",
  title: "Customize usage bar warning/critical thresholds and green/yellow/red colors",
  onclick: () => send("openSettings", { topic: "usageMeter" }),
});
const colorSettingsBtn = el("button", {
  type: "button",
  className: "lnk ac-cfg",
  textContent: "Colors",
  title: "Customize agent provider colors",
  onclick: () => send("openSettings", { topic: "agentColors" }),
});
const accountsBox = el("section", { className: "accounts" },
  el("header", {}, el("h3", { textContent: "Accounts" }), accountsAge, refreshAccounts, iconButton("Close", "x", () => toggleAccounts(false))),
  accountsTabs,
  accountList,
  dailyUsageWrap = el("details", { className: "daily-usage" }, el("summary", { textContent: "Daily usage" }), dailyUsageBody = el("div", { className: "daily-body" })),
  el("footer", {}, addAccount, meterSettingsBtn, colorSettingsBtn, el("span", { className: "sp" }), syncRow));
let switchingAccount;
const loginOpen = new Set();

// The Live Provider Strip (replaces the old single-account usage button + static agentLegend across looks) and the Inbox rail's
// usage block. Each provider pill carries its agent color on its dot/label and traffic-light stacked micro-bars for its best
// available signed-in account's reported windows. Clicking a pill opens Accounts filtered to that provider; the trailing chevron
// button (.usage-btn) opens All accounts.
const usageButton = el("button", {
  type: "button",
  className: "usage-btn up-all",
  ariaLabel: "Accounts and usage",
  title: "All accounts and usage",
  onclick: () => toggleAccounts(boardUi.accounts && !boardUi.accountsProvider ? false : true, ""),
}, icon("down"));
usageButton.setAttribute("aria-expanded", "false");
// The Task button leads the strip (the user, 8 December 2026): it left the view's title bar for this row. Inbox, Focus and Table have
// their own New task button, so only Lanes shows it.
const taskPill = el("button", { type: "button", className: "task-pill task-btn", title: "New task", ariaLabel: "New task", onclick: () => openComposer() },
  icon("plus"), el("span", { textContent: "Task" }));
taskPill.dataset.focusKey = "new";
const showTaskPill = () => !["inbox", "focus", "table"].includes(currentLook());
const usageStrip = el("div", { className: "usage-strip", role: "group", ariaLabel: "Model availability and usage" }, usageButton);
const allAccounts = el("button", { className: "lnk", textContent: "All accounts", onclick: () => toggleAccounts(true, "") });
allAccounts.dataset.focusKey = "all-accounts";
const usageRail = el("div", { className: "ib-usage" }, el("h3", { textContent: "Availability" }), allAccounts);

// Model efficiency (F93, F106) was removed on 26 November 2026: it showed which work each model was given, not how efficient it was
// (docs/reviews/2026-11-26-model-efficiency.md). The cards' token counts went on 4 December 2026.

// A provider's own windows (Codex) are labelled by the length it reports, so a plan without a 5-hour limit never shows one.
// Codex Plus has 5-hour and weekly windows, Pro weekly only (OpenAI pricing and help pages, read 29 Oct 2026; see src/codex.ts).
const windowLabel = (m) => m === 300 ? "5-hour limit" : m === 7 * 1440 ? "Weekly limit" : m < 1440 ? `${m / 60}-hour limit` : `${m / 1440}-day limit`;
function accountWindows(u, plan) {
  if (u?.windows) return u.windows.map((w) => [w.minutes, { at: u.at, w: w.pct, wResets: w.resets }, "w", undefined, w.group, w.groupDescription]);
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
    : r.provider === "antigravity" ? (r.usage?.windows?.length ? accountWindows(r.usage, r.plan) : [])
    : accountWindows(r.usage, r.plan);
  return windows.map(([minutes, reading, key, model, group, groupDescription]) => {
    const short = group ? shortUsageGroup(group) : "";
    return {
      at: reading?.at,
      group,
      groupDescription,
      label: model ? `${model} weekly limit` : [group, windowLabel(minutes)].filter(Boolean).join(" · "),
      word: model || (minutes === 7 * 1440 ? "Weekly" : windowShort(minutes)),
      window: model ? `${model} weekly` : [short, windowShort(minutes)].filter(Boolean).join(" "),
      scoped: !!model,
      q: usageWindow(reading, key, now, state.hostTimezone, state.hostTimeOffsets),
    };
  });
}

// The short name the usage strip and rail give an account: the address before the @, else its folder or profile.
const accountShortName = (r) => (r.email || (r.provider === "antigravity" ? "Antigravity" : r.folder) || "").split("@")[0];

// Score and pick the best available signed-in account for each provider (lowest account-wide usage first, then lowest scoped usage,
// then priority order), so a maxed-out account or capped scoped model never hides fresh headroom elsewhere.
let lastStripRefs = null, lastStripMin = -1, lastStripVal = [];
function providerStripEntries() {
  const now = Date.now(), minute = Math.floor(now / 60_000);
  const limitsSig = typeof activeLimitsKey === "function" ? activeLimitsKey(now) : "";
  const refs = [state.accountRows, state.hostTimezone, state.hostTimeOffsets, limitsSig, usageWarnThreshold, usageCritThreshold];
  if (minute === lastStripMin && sameRefs(refs, lastStripRefs)) return lastStripVal;
  lastStripRefs = refs;
  lastStripMin = minute;
  const allRows = state.accountRows || [];
  lastStripVal = AGENT_PROVIDERS.map(([key, label]) => {
    const provRows = allRows.filter((r) => (r.provider || "claude") === key);
    const signed = provRows.filter((r) => r.loggedIn);
    if (!signed.length) {
      return { key, label, signedCount: 0, totalCount: provRows.length, bestName: "", bars: [], allBlocked: false, cappedText: "", tip: `${label} · Not signed in · Click to manage accounts` };
    }
    const scored = signed.map((r, idx) => {
      const readings = accountReadings(r, now);
      const acctLim = typeof accountRowLimit === "function" ? accountRowLimit(state, r, now) : undefined;
      const wideVals = readings.filter((x) => !x.scoped && x.q.value !== undefined).map((x) => x.q.value);
      const scopedVals = readings.filter((x) => x.scoped && x.q.value !== undefined).map((x) => x.q.value);
      const blocked = !!acctLim || wideVals.some((v) => v >= 100);
      const wideMax = wideVals.length ? Math.max(...wideVals) : -1;
      const scopedMax = scopedVals.length ? Math.max(...scopedVals) : -1;
      return { r, idx, readings, acctLim, blocked, wideMax, scopedMax };
    });
    scored.sort((a, b) => {
      if (a.blocked !== b.blocked) return a.blocked ? 1 : -1;
      const aw = a.wideMax >= 0 ? a.wideMax : 101;
      const bw = b.wideMax >= 0 ? b.wideMax : 101;
      if (aw !== bw) return aw - bw;
      const as = a.scopedMax >= 0 ? a.scopedMax : -1;
      const bs = b.scopedMax >= 0 ? b.scopedMax : -1;
      if (as !== bs) return as - bs;
      return a.idx - b.idx;
    });
    const best = scored[0];
    const allBlocked = scored.every((s) => s.blocked);
    const bestName = accountShortName(best.r);
    const bars = best.readings.map((x) => {
      const pct = x.q.value !== undefined ? Math.round(x.q.value) : undefined;
      return {
        word: x.word,
        label: x.label,
        window: x.window,
        scoped: x.scoped,
        pct,
        level: pct !== undefined ? usageLevel(pct) : "unknown",
        text: x.q.text,
        reset: x.q.reset && !/not reported/i.test(x.q.reset) ? x.q.reset : "",
      };
    });
    const hasNumeric = bars.some((b) => b.pct !== undefined);
    const cappedText = best.acctLim && typeof limitAccountRowText === "function" ? limitAccountRowText(best.acctLim, state, now) : "";
    const head = signed.length > 1 ? `${label} (${signed.length} accounts, best: ${bestName})` : bestName ? `${label} (${bestName})` : label;
    const detail = bars.length
      ? bars.map((b) => `${b.word}: ${b.pct !== undefined ? `${b.pct}%` : b.text}${b.reset ? ` (${b.reset})` : ""}`).join(" · ")
      : allBlocked
        ? (cappedText || "Rate-limited")
        : "Ready (no quota reported)";
    return { key, label, signedCount: signed.length, totalCount: provRows.length, bestName, bars, hasNumeric, allBlocked, cappedText, tip: `${head} · ${detail}` };
  });
  return lastStripVal;
}

function providerPillEl(entry, rail = false) {
  const active = boardUi.accounts && boardUi.accountsProvider === entry.key;
  const cls = ["up-pill", rail ? "rail-pill" : "", active ? "selected" : "", !entry.signedCount ? "idle" : "", entry.allBlocked ? "blocked" : ""].filter(Boolean).join(" ");
  let indicator;
  if (!entry.signedCount) {
    indicator = el("span", { className: "up-idle" });
  } else if (entry.bars.length && (entry.hasNumeric || entry.allBlocked)) {
    const stack = el("span", { className: "up-bars" });
    stack.dataset.count = String(entry.bars.length);
    for (const b of entry.bars) {
      if (b.pct === undefined) {
        const empty = el("span", { className: "up-bar up-bar-empty" });
        empty.dataset.window = b.word;
        stack.append(empty);
      } else {
        const fill = el("i");
        fill.style.width = `${Math.min(100, Math.max(0, b.pct))}%`;
        if (b.pct === 0) fill.dataset.zero = "1";
        const bar = el("span", { className: `up-bar ${b.level}` }, fill);
        bar.dataset.window = b.word;
        bar.dataset.pct = String(b.pct);
        bar.setAttribute("role", "meter");
        bar.setAttribute("aria-label", `${b.label}: ${b.pct}%`);
        bar.setAttribute("aria-valuemin", "0");
        bar.setAttribute("aria-valuemax", "100");
        bar.setAttribute("aria-valuenow", String(b.pct));
        stack.append(bar);
      }
    }
    indicator = stack;
  } else if (entry.bars.length) {
    // Signed in and provider supports quota windows, but no reading has arrived yet.
    const stack = el("span", { className: "up-bars" });
    stack.dataset.count = String(entry.bars.length);
    for (const b of entry.bars) {
      const empty = el("span", { className: "up-bar up-bar-empty" });
      empty.dataset.window = b.word;
      stack.append(empty);
    }
    indicator = stack;
  } else if (entry.allBlocked) {
    indicator = el("span", { className: "up-cap", textContent: "capped" });
  } else {
    indicator = el("span", { className: "up-ready" });
  }
  const count = entry.signedCount > 1 ? el("span", { className: "up-count", textContent: `×${entry.signedCount}` }) : null;
  const btn = el("button", {
    type: "button",
    className: cls,
    title: entry.tip,
    ariaLabel: entry.tip,
    onclick: () => toggleAccounts(undefined, entry.key),
  }, el("span", { className: "up-dot" }), el("span", { className: "up-name", textContent: entry.label }), indicator, count);
  btn.dataset.provider = entry.key;
  btn.dataset.focusKey = `${rail ? "rail-up" : "up"}:${entry.key}`;
  btn.setAttribute("aria-expanded", String(active));
  return btn;
}

let lastUsageStripSig = "", lastUsageRailSig = "";
function paintUsage() {
  const entries = providerStripEntries();
  const expanded = String(boardUi.accounts);
  if (usageButton.getAttribute("aria-expanded") !== expanded) usageButton.setAttribute("aria-expanded", expanded);
  const sig = entries.map((e) => `${e.key}\0${e.signedCount}\0${e.allBlocked ? 1 : 0}\0${e.cappedText}\0${e.bars.map((b) => `${b.word}:${b.pct ?? ""}:${b.level}`).join(",")}`).join("\x01");
  const fullSig = `${sig}|${boardUi.accounts ? 1 : 0}|${boardUi.accountsProvider || ""}|${showTaskPill() ? 1 : 0}`;
  if (fullSig !== lastUsageStripSig) {
    lastUsageStripSig = fullSig;
    const summaryParts = entries.filter((e) => e.signedCount > 0).map((e) => e.tip);
    usageButton.ariaLabel = summaryParts.length ? `Accounts and usage. ${summaryParts.join(". ")}` : "Accounts and usage";
    usageStrip.replaceChildren(showTaskPill() ? taskPill : "", ...entries.map((e) => providerPillEl(e, false)), usageButton);
  }
  if (fullSig !== lastUsageRailSig) {
    lastUsageRailSig = fullSig;
    usageRail.querySelectorAll(".up-pill").forEach((n) => n.remove());
    allAccounts.before(...entries.map((e) => providerPillEl(e, true)));
  }
}

let lastAccountsAgeVal = -1;
// The header's "Updated N min ago" follows the newest reading of any row; paintAges keeps it current between redraws.
function paintAccountsAge(newest) {
  if (newest === lastAccountsAgeVal) return;
  lastAccountsAgeVal = newest;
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
function meterRows(readings) {
  const out = [];
  let lastGroup;
  for (const item of readings) {
    if (item.group && item.group !== lastGroup) {
      lastGroup = item.group;
      out.push(el("p", { className: "ac-g", textContent: item.group, title: item.groupDescription || item.group }));
    }
    out.push(meterRow(item));
  }
  return out;
}

function claudeModelChips(r, rowLimit, now) {
  if (r.provider || !r.loggedIn || rowLimit) return null;
  const folderShort = r.folder === "main (~/.claude)" ? "~/.claude" : r.folder;
  const candidates = [r.email && `${r.email} (${folderShort})`, r.email, r.folder].filter(Boolean);
  const scopedByFam = new Map();
  for (const s of r.usage?.scoped || []) {
    const fam = String(s.name || "").trim().toLowerCase().split(/\s+/)[0];
    if (fam && fam !== "model") scopedByFam.set(fam, s);
  }
  const hasScopedOrLimit = scopedByFam.size > 0 || candidates.some((name) => {
    const models = state.limits?.[name]?.models;
    return models && Object.values(models).some((m) => m && typeof m.until === "number" && m.until > now);
  });
  if (!hasScopedOrLimit) return null;
  const families = [["fable", "Fable"], ["opus", "Opus"], ["sonnet", "Sonnet"], ["haiku", "Haiku"]];
  const chips = families.map(([fam, label]) => {
    let lim;
    for (const name of candidates) {
      lim = typeof modelLimit === "function" ? modelLimit(state, name, fam, label, now) : undefined;
      if (lim) break;
    }
    const scoped = scopedByFam.get(fam);
    const scopedQ = scoped ? usageWindow({ at: scoped.at, w: scoped.pct, wResets: scoped.resets }, "w", now, state.hostTimezone, state.hostTimeOffsets) : null;
    const capped = !!lim || scopedQ?.tone === "limited";
    if (capped) {
      const resetShort = lim?.untilKnown && typeof limitTime === "function"
        ? limitTime(lim.until, state, now)
        : scopedQ?.reset && !/not reported|passed/i.test(scopedQ.reset)
          ? scopedQ.reset.replace(/^Resets\s+/i, "")
          : "";
      const tip = lim && typeof limitModelOptionText === "function"
        ? limitModelOptionText(label, lim, state, now)
        : `${label}: 100% limited${resetShort ? ` until ${resetShort}` : ""}`;
      return el("span", { className: "ac-mod capped", title: tip },
        el("span", { className: "ac-mod-n", textContent: label }),
        ...(resetShort ? [" ", el("small", { textContent: resetShort })] : []));
    }
    return el("span", { className: "ac-mod ok", title: `${label} is available on this account` }, label);
  });
  return el("div", { className: "ac-models" }, ...chips);
}

// The row's last line keeps Manage login beside the final reset and the reading's age, without a separate controls row.
const accountStatus = (text, tip, login) => el("div", { className: "account-status" }, el("span", { textContent: text, title: tip }), login);

function accountRow(r, rows, now) {
  const id = `${r.provider || "claude"}:${r.configDir}`;
  const rowLimit = typeof accountRowLimit === "function" ? accountRowLimit(state, r, now) : undefined;
  const limitedLine = rowLimit && typeof limitAccountRowText === "function" ? limitAccountRowText(rowLimit, state, now) : "";
  // Every row button (Use in IDE and the Manage login ones) is the board's 28 px secondary button, not board.css's 24 px default.
  const act = (label, type, title) => {
    const b = dress(button(label, () => send(type, { configDir: r.configDir, provider: r.provider }), title), "b-sec");
    b.dataset.focusKey = `${id}:${type}`;
    return b;
  };
  const readings = accountReadings(r, now);
  const lastReset = [...readings].reverse().find((x) => x.q.reset && !/not reported/i.test(x.q.reset))?.q.reset ?? readings.at(-1)?.q.reset;
  if (r.provider === "grok" || r.provider === "antigravity") {
    const grok = r.provider === "grok", name = grok ? "Grok" : "Antigravity";
    // F93: the email from the CLI's own sign-in record (Grok's auth.json, agy's log).
    const signed = r.loggedIn ? (r.email || "Signed in") : "Not signed in";
    const where = grok ? `Profile ${r.folder}` : `Google sign-in${r.seenAt ? ` · from Antigravity's log written ${stamp(r.seenAt)}` : ""}`;
    const reported = readings.length && (r.weeklyQuota || r.usage) ? `Reported ${stamp(r.weeklyQuota ? r.weeklyQuota.readAt : r.usage.at)}` : "";
    const login = manageLogin(id, act(r.loggedIn ? "Sign in again" : "Sign in", "accountLogin"), act(`Open ${name}`, "accountOpen"),
      !grok || r.removable ? act(grok ? "Remove" : "Hide", "accountRemove", grok ? "Move this profile and its history to the trash" : "Hide this row without changing the Google sign-in") : null);
    const statusParts = [where, lastReset, reported,
      !grok && r.loggedIn && !readings.length && !r.usageRefreshing && !r.usageError ? "Usage not available yet. Select Refresh usage to request it." : ""].filter(Boolean);
    const row = el("div", { className: "account" },
      accountHead(r, name, signed, "", accountOrder(r, rows, id)),
      ...meterRows(readings),
      limitedLine ? el("p", { className: "ac-x warn", textContent: limitedLine }) : null,
      r.usageRefreshing ? el("p", { className: "ac-x", role: "status", textContent: "Refreshing usage…" }) : null,
      r.usageError ? el("p", { className: "ac-x warn", role: "status", textContent: r.usageError }) : null,
      accountStatus(statusParts.join(" · "), grok ? "Usage shared across Grok products, including Build." : "", login));
    row.dataset.provider = r.provider;
    return row;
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
  const accountName = r.loggedIn ? r.email || r.folder : "Not signed in";
  let choice = null;
  if (!codex && r.active) {
    choice = el("span", { className: "badge", textContent: "Default",
      title: "IDE default applies to new Claude chats in all VS Code windows. Existing sessions keep their accounts. Codex accounts are picked per task." });
  } else if (!codex) {
    const useTip = rowLimit && typeof limitOptionText === "function"
      ? limitOptionText(accountName, rowLimit, state, now)
      : "Choose the default for new Claude chats and board tasks";
    choice = act(switchingAccount === r.configDir ? "Switching…" : "Use in IDE", "accountUse", useTip);
    choice.disabled = switchingAccount !== undefined || !r.loggedIn || !!r.expected || !!rowLimit;
    choice.onclick = () => { if (choice.disabled) return; switchingAccount = r.configDir; renderAccounts(); send("accountUse", { configDir: r.configDir }); };
  }
  const plan = r.loggedIn && r.plan ? ` · ${r.plan}` : "";
  // ⚙ opens the account's settings on the web. The browser shows whichever account it is signed into, so the tooltip names this one.
  const site = codex ? "chatgpt.com" : "claude.ai";
  const settings = r.loggedIn ? act("⚙", "accountSettings", `Open settings on ${site}${r.email ? ` for ${r.email}` : ""}. Your browser shows the account it is signed into.`) : null;
  if (settings) { settings.ariaLabel = `Account settings on ${site}`; settings.classList.add("b-ico"); }
  const login = manageLogin(id, settings, act(r.loggedIn ? "Sign in again" : "Sign in", "accountLogin"), r.loggedIn ? act("Log out", "accountLogout") : null,
    r.configDir && !r.provider && !r.active ? act("Remove", "accountRemove", "Move this account folder to the trash") : null);
  const row = el("div", { className: "account" + (r.active ? " active" : "") },
    accountHead(r, codex ? "Codex" : "Claude", accountName, plan, choice, accountOrder(r, rows, id)),
    ...meterRows(readings),
    claudeModelChips(r, rowLimit, now),
    limitedLine ? el("p", { className: "ac-x warn", textContent: limitedLine }) : null,
    r.usageRefreshing ? el("p", { className: "ac-x", role: "status", textContent: "Refreshing usage…" }) : null,
    r.usageError ? el("p", { className: "ac-x", role: "status", textContent: r.usageError }) : null,
    notes.length ? el("p", { className: "ac-x", textContent: notes.join(" · ") }) : null,
    accountStatus(u ? [lastReset, age].filter(Boolean).join(" · ") : "Usage not available yet. Select Refresh usage to request it.", tip, login));
  row.dataset.provider = codex ? "codex" : "claude";
  return row;
}

// FR-20: non-blocking headroom hint and next known future reset timestamp for a named account.
function findAccountRowByName(name) {
  const rows = state.accountRows || [];
  const target = (name || state.activeAccount || "").trim();
  if (!target) return rows.find((r) => r.active) || rows[0];
  const low = target.toLowerCase();
  return rows.find((r) => {
    const id = (r.email || r.folder || "").toLowerCase();
    const fold = (r.folder || "").toLowerCase();
    const folderShort = fold === "main (~/.claude)" ? "~/.claude" : fold === "default (~/.grok)" ? "~/.grok" : fold;
    return fold === low || id === low || accountShortName(r).toLowerCase() === low
      || (r.provider === "codex" && (low === "codex · " + (r.email ? r.email.toLowerCase() : "api key") || low === "codex · " + id || low === "codex (" + fold + ")"))
      || (r.provider === "grok" && (low === "grok · " + folderShort || low === "grok · " + fold || low === "grok · " + id))
      || (r.provider === "antigravity" && (low === "antigravity" || low === "antigravity · shared" || low === "antigravity · " + id))
      || (!r.provider && ((low === "~/.claude" && !r.configDir) || (!!r.email && low === `${r.email.toLowerCase()} (${folderShort})`)));
  });
}
function accountHeadroomFor(accountName) {
  const row = findAccountRowByName(accountName);
  if (!row) return null;
  const now = Date.now();
  const list = accountReadings(row, now);
  let max = null, nextResetAt = null;
  for (const item of list) {
    if (item.q.value !== undefined && (!max || item.q.value > max.q.value)) max = item;
  }
  const u = row.usage;
  const resetCandidates = [];
  if (u?.windows) {
    for (const w of u.windows) if (typeof w.resets === "number" && w.resets * 1000 > now) resetCandidates.push(w.resets * 1000);
  } else if (u) {
    if (typeof u.fiveHourResets === "number" && u.fiveHourResets * 1000 > now) resetCandidates.push(u.fiveHourResets * 1000);
    if (typeof u.weekResets === "number" && u.weekResets * 1000 > now) resetCandidates.push(u.weekResets * 1000);
    for (const s of u.scoped || []) if (typeof s.resets === "number" && s.resets * 1000 > now) resetCandidates.push(s.resets * 1000);
  } else if (row.weeklyQuota?.resetsAt) {
    const ms = Date.parse(row.weeklyQuota.resetsAt);
    if (Number.isFinite(ms) && ms > now) resetCandidates.push(ms);
  }
  if (resetCandidates.length) nextResetAt = Math.min(...resetCandidates);
  if (!max) return { account: accountName || accountShortName(row), text: "Usage unknown", high: false, nextResetAt };
  const pct = Math.round(max.q.value);
  const rem = Math.max(0, 100 - pct);
  const parts = [`${max.window} ${pct}% (${rem}% left)`];
  if (max.q.reset && !/not reported/i.test(max.q.reset)) parts.push(max.q.reset);
  return { account: accountName || accountShortName(row), text: parts.join(" · "), high: pct >= 80, nextResetAt };
}

// FR-19: daily account/task cost rollup with task drill-down inside the Accounts popover.
function formatDailyWindows(windows) {
  if (!windows?.length) return "?";
  return windows.map((w) => {
    const pts = typeof w.points === "number" ? `+${Math.round(w.points * 10) / 10} pts` : "?";
    const notes = [];
    if (w.resetCount > 0) notes.push("reset");
    if (w.unknownCount > 0) notes.push(`${w.unknownCount} unknown`);
    return `${pts} ${w.name}${notes.length ? ` (${notes.join(", ")})` : ""}`;
  }).join(" · ");
}
function renderDailyUsage() {
  if (!dailyUsageBody) return;
  const rollup = state.dailyUsage;
  const days = rollup?.days || [];
  if (!days.length) {
    dailyUsageBody.replaceChildren(el("p", { className: "ac-x", textContent: "No daily usage readings recorded yet." }));
    return;
  }
  const nodes = [el("p", { className: "ac-x", textContent: "Account points moved while tasks ran; concurrent sessions share windows." })];
  for (const d of days) {
    const accNodes = d.accounts.map((a) => {
      const tags = [];
      if (a.concurrent) tags.push(el("span", { className: "chip warn", textContent: "concurrent" }));
      if (a.crossedMidnight) tags.push(el("span", { className: "chip", textContent: "crossed midnight" }));
      if (a.unknownRuns > 0) tags.push(el("span", { className: "chip", textContent: `${a.unknownRuns} unknown` }));
      const dailyKey = `${d.day}\0${a.account}`;
      const taskItems = a.tasks.map((t) => {
        const openBtn = el("button", { type: "button", className: "lnk daily-task-link", textContent: t.title, onclick: () => openCard(t.id) });
        openBtn.dataset.focusKey = `daily-task:${dailyKey}:${t.id}`;
        const metaParts = [formatDailyWindows(t.windows)];
        if (t.concurrent) metaParts.push("concurrent");
        if (t.crossedMidnight) metaParts.push("crossed midnight");
        if (t.unknownRuns > 0) metaParts.push(`${t.unknownRuns} unknown`);
        return el("li", { className: "daily-task" }, openBtn, el("span", { className: "ac-x", textContent: metaParts.join(" · ") }));
      });
      const taskCount = a.tasks.length === 1 ? "1 task" : `${a.tasks.length} tasks`;
      const summary = el("summary", { textContent: taskCount });
      summary.dataset.focusKey = `daily-tasks:${dailyKey}`;
      const details = el("details", { className: "daily-tasks" }, summary, el("ul", {}, ...taskItems));
      if (openDailyTasks.has(dailyKey)) details.open = true;
      details.ontoggle = () => { if (details.open) openDailyTasks.add(dailyKey); else openDailyTasks.delete(dailyKey); };
      return el("div", { className: "daily-acc" },
        el("div", { className: "daily-acc-h" }, el("strong", { textContent: a.account }), ...tags),
        el("div", { className: "ac-x", textContent: formatDailyWindows(a.windows) }),
        details);
    });
    nodes.push(el("div", { className: "daily-day" }, el("div", { className: "daily-day-h", textContent: d.day }), ...accNodes));
  }
  dailyUsageBody.replaceChildren(...nodes);
}

function renderAccountTabs(rows) {
  const filter = boardUi.accountsProvider || "";
  const present = new Set(rows.map((r) => r.provider || "claude"));
  const showTabs = present.size > 1 || !!filter;
  accountsTabs.hidden = !showTabs;
  if (!showTabs) return;
  const items = [["", "All"], ...AGENT_PROVIDERS.filter(([k]) => present.has(k) || filter === k)];
  accountsTabs.replaceChildren(...items.map(([key, label]) => {
    const on = filter === key;
    const b = el("button", {
      type: "button",
      className: on ? "ac-tab on" : "ac-tab",
      textContent: label,
      onclick: () => setUi({ accountsProvider: key }),
    });
    if (key) b.dataset.provider = key;
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", String(on));
    b.dataset.focusKey = `ac-tab:${key || "all"}`;
    return b;
  }));
}

let lastAccountListKey = "", lastAccountListMin = -1, accountListDirty = false, lastAcctFastRefs = null;
function renderAccounts(fromTimer = false) {
  if (fromTimer && copyOnSelect?.holding()) { renderHeld = true; return; }
  const now = Date.now(), minute = Math.floor(now / 60_000);
  const limitsSig = typeof activeLimitsKey === "function" ? activeLimitsKey(now) : "";
  const filter = boardUi.accountsProvider || "";
  const fastRefs = [state.accountRows, state.dailyUsage, state.hostTimezone, state.hostTimeOffsets, switchingAccount, loginOpen.size, boardUi.accounts, filter, minute, limitsSig, usageWarnThreshold, usageCritThreshold];
  if (!fromTimer && !accountListDirty && sameRefs(fastRefs, lastAcctFastRefs)) return;
  const rows = state.accountRows || [];
  const refreshing = rows.some((r) => r.usageRefreshing);
  refreshAccounts.disabled = refreshing;
  refreshAccounts.ariaLabel = refreshing ? "Refreshing…" : "Refresh usage";
  refreshAccounts.querySelector(".ic")?.classList.toggle("spin", refreshing);
  paintAccountsAge(Math.max(0, ...rows.flatMap((r) => accountReadings(r, now).map((x) => x.at)).filter(Number.isFinite)));
  const listKey = typeof stateHash === "function"
    ? stateHash([rows, state.dailyUsage, state.hostTimezone, state.hostTimeOffsets, switchingAccount, [...loginOpen], filter, limitsSig, usageWarnThreshold, usageCritThreshold])
    : "";
  // While the popover is shut its rows wait; they are rebuilt when it opens if anything, or the minute, changed meanwhile.
  if (!boardUi.accounts) {
    if (fromTimer || minute !== lastAccountListMin || !listKey || listKey !== lastAccountListKey) accountListDirty = true;
    lastAcctFastRefs = fastRefs;
    return;
  } else if (!fromTimer && listKey && listKey === lastAccountListKey && minute === lastAccountListMin && !accountListDirty) {
    lastAcctFastRefs = fastRefs;
    return;
  }
  const focused = accountsBox.contains(document.activeElement) ? document.activeElement : undefined;
  const focusKey = focused?.dataset.focusKey;
  lastAccountListKey = listKey;
  lastAccountListMin = minute;
  accountListDirty = false;
  lastAcctFastRefs = fastRefs;
  renderAccountTabs(rows);
  const visible = filter ? rows.filter((r) => (r.provider || "claude") === filter) : rows;
  if (visible.length) {
    accountList.replaceChildren(...visible.map((r) => accountRow(r, rows, now)));
  } else {
    const label = filter ? (AGENT_PROVIDERS.find(([k]) => k === filter)?.[1] || filter) : "";
    accountList.replaceChildren(el("p", {
      className: "ac-empty muted",
      textContent: label
        ? `No ${label} accounts signed in yet. Use Add account below to connect one.`
        : "No accounts signed in yet. Use Add account below to connect one.",
    }));
  }
  renderDailyUsage();
  if (focusKey !== undefined) [...accountsBox.querySelectorAll("[data-focus-key]")].find((e) => e.dataset.focusKey === focusKey)?.focus({ preventScroll: true });
}
// The board posts only when a task or session changes, so an idle board would show "just now" forever. Redraw each minute,
// and re-enable expired usage limits automatically with no host message.
let lastTickLimitsSig = "";
const tickAccountsIdle = () => {
  if (document.hidden) return;
  const sig = typeof activeLimitsKey === "function" ? activeLimitsKey() : "";
  if (sig !== lastTickLimitsSig) {
    lastTickLimitsSig = sig;
    if (typeof render === "function") { render(); return; }
  }
  renderAccounts(true); paintUsage(); syncChoices();
};
setInterval(tickAccountsIdle, 60_000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) tickAccountsIdle(); });
