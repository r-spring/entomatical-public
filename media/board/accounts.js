// Entomatical board, accounts: Accounts popover (sign-ins, usage meters, default account), live provider strip, and Inbox rail usage.
const accountList = el("div");
let dailyUsageWrap, dailyUsageBody;
const openDailyTasks = new Set();
const refreshAccounts = Object.assign(iconButton("Refresh usage", "refresh", () => send("accountRefresh")), {
  title: "Refresh sign-ins and usage. Usage also updates after sign-in.",
});
const addAccount = el("select", {
  ariaLabel: "Add account",
  onchange() {
    const provider = addAccount.value;
    addAccount.value = "";
    if (["claude", "codex", "grok", "antigravity"].includes(provider)) send("accountAdd", provider === "claude" ? {} : { provider });
  },
}, el("option", { value: "", textContent: "Add account" }), ...AGENT_PROVIDERS.map(([value, textContent]) =>
  el("option", { value, textContent, title: value === "antigravity" ? "Uses Antigravity's Google sign-in" : "" })));
let accountsChoice = savedDrafts.accountsOpen, accountsKnownOpen = true;
let accountsAge = el("span", { className: "age", hidden: true });
syncRow.querySelector("button")?.classList.add("b", "b-sec");
const accountsTabs = el("div", { className: "ac-tabs", ariaLabel: "Filter accounts by provider", attr: { role: "tablist" } });
const cfgBtn = (textContent, topic, title) => el("button", { type: "button", className: "lnk ac-cfg", textContent, title, onclick: () => send("openSettings", { topic }) });
const accountsBox = withFeatureSettings("accounts", el("section", { className: "accounts" },
  el("header", {}, el("h3", { textContent: "Accounts" }), accountsAge, refreshAccounts, iconButton("Close", "x", () => toggleAccounts(false))),
  accountsTabs, accountList,
  dailyUsageWrap = boardControl("dailyUsage", el("details", { className: "daily-usage" }, el("summary", { textContent: "Daily usage" }), dailyUsageBody = el("div", { className: "daily-body" }))),
  el("footer", {}, addAccount, cfgBtn("Meters", "usageMeter", "Customize usage bar warning/critical thresholds and green/yellow/red colors"),
    cfgBtn("Colors", "agentColors", "Customize agent provider colors"), el("span", { className: "sp" }), syncRow)), { keepDefaults: true });
let switchingAccount;
const loginOpen = new Set();

const usageButton = withFeatureSettings("usageSummary", el("button", {
  type: "button", className: "usage-btn up-all", ariaLabel: "Accounts and usage", title: "All accounts and usage",
  attr: { "aria-expanded": "false" }, onclick: () => toggleAccounts(boardUi.accounts && !boardUi.accountsProvider ? false : true, ""),
}, icon("down")));
const taskPill = withFeatureSettings("autoStart", el("button", {
  type: "button", className: "task-pill task-btn", title: "New task", ariaLabel: "New task", data: { focusKey: "new" }, onclick: () => openComposer(),
}, icon("plus"), el("span", { textContent: "Task" })));
const horizonButton = button("Long Horizon", () => requestHorizonCase(), "", "b-sec");
const showTaskPill = () => !["inbox", "focus", "table"].includes(currentLook());
const usageStrip = withFeatureSettings("usageSummary", el("div", { className: "usage-strip", ariaLabel: "Model availability and usage", attr: { role: "group" } }, usageButton));
const allAccounts = withFeatureSettings("accounts", el("button", { className: "lnk", textContent: "All accounts", data: { focusKey: "all-accounts" }, onclick: () => toggleAccounts(true, "") }));
const usageRail = withFeatureSettings("usageSummary", el("div", { className: "ib-usage" }, el("h3", { textContent: "Availability" }), allAccounts));

const windowLabel = (m) => m === 300 ? "5-hour limit" : m === 7 * 1440 ? "Weekly limit" : m < 1440 ? `${m / 60}-hour limit` : `${m / 1440}-day limit`;
function accountWindows(u, plan) {
  if (u?.windows) return u.windows.map((w) => [w.minutes, { at: u.at, w: w.pct, wResets: w.resets }, "w", undefined, w.group, w.groupDescription]);
  const windows = [];
  if (fiveHourShown(plan, u)) windows.push([300, u, "fiveHour"]);
  windows.push([7 * 1440, u, "week"]);
  for (const s of u?.scoped || []) windows.push([7 * 1440, { at: s.at, w: s.pct, wResets: s.resets }, "w", s.name]);
  return windows;
}
function grokWeeklyReading(row) {
  const q = row.weeklyQuota;
  return q && { at: Date.parse(q.readAt), week: q.percentUsed, weekResets: Date.parse(q.resetsAt) / 1000 };
}
function accountReadings(r, now) {
  const windows = r.provider === "grok" ? (r.loggedIn ? [[7 * 1440, grokWeeklyReading(r), "week"]] : [])
    : r.provider === "antigravity" ? (r.usage?.windows?.length ? accountWindows(r.usage, r.plan) : [])
    : accountWindows(r.usage, r.plan);
  return windows.map(([minutes, reading, key, model, group, groupDescription]) => {
    const short = group ? shortUsageGroup(group) : "";
    const etaKey = model ? undefined : (r.usage?.windows ? [short, windowShort(minutes)].filter(Boolean).join(" ") : key === "fiveHour" ? "5-hour" : key === "week" ? "weekly" : undefined);
    return {
      at: reading?.at, group, groupDescription, scoped: !!model,
      label: model ? `${model} weekly limit` : [group, windowLabel(minutes)].filter(Boolean).join(" · "),
      word: model || (minutes === 7 * 1440 ? "Weekly" : windowShort(minutes)),
      window: model ? `${model} weekly` : [short, windowShort(minutes)].filter(Boolean).join(" "),
      burnEta: etaKey && r.burnEtas ? r.burnEtas[etaKey] : undefined,
      q: usageWindow(reading, key, now, state.hostTimezone, state.hostTimeOffsets),
    };
  });
}
const accountShortName = (r) => (r.email || (r.provider === "antigravity" ? "Antigravity" : r.folder) || "").split("@")[0];

let lastStripRefs = null, lastStripMin = -1, lastStripVal = [];
function providerStripEntries() {
  const now = Date.now(), minute = Math.floor(now / 60_000);
  const limitsSig = typeof activeLimitsKey === "function" ? activeLimitsKey(now) : "";
  const refs = [state.accountRows, state.hostTimezone, state.hostTimeOffsets, limitsSig, usageWarnThreshold, usageCritThreshold];
  if (minute === lastStripMin && sameRefs(refs, lastStripRefs)) return lastStripVal;
  lastStripRefs = refs; lastStripMin = minute;
  const allRows = state.accountRows || [];
  lastStripVal = AGENT_PROVIDERS.map(([key, label]) => {
    const provRows = allRows.filter((r) => (r.provider || "claude") === key), signed = provRows.filter((r) => r.loggedIn);
    if (!signed.length) return { key, label, signedCount: 0, totalCount: provRows.length, bestName: "", bars: [], allBlocked: false, cappedText: "", tip: `${label} · Not signed in · Click to manage accounts` };
    const scored = signed.map((r, idx) => {
      const readings = accountReadings(r, now);
      const acctLim = typeof accountRowLimit === "function" ? accountRowLimit(state, r, now) : undefined;
      const wideVals = readings.filter((x) => !x.scoped && x.q.value !== undefined).map((x) => x.q.value);
      const scopedVals = readings.filter((x) => x.scoped && x.q.value !== undefined).map((x) => x.q.value);
      return { r, idx, readings, acctLim, blocked: !!acctLim || wideVals.some((v) => v >= 100), wideMax: wideVals.length ? Math.max(...wideVals) : -1, scopedMax: scopedVals.length ? Math.max(...scopedVals) : -1 };
    }).sort((a, b) => (a.blocked !== b.blocked ? (a.blocked ? 1 : -1)
      : (a.wideMax >= 0 ? a.wideMax : 101) - (b.wideMax >= 0 ? b.wideMax : 101)
      || (a.scopedMax >= 0 ? a.scopedMax : -1) - (b.scopedMax >= 0 ? b.scopedMax : -1)
      || a.idx - b.idx));
    const best = scored[0], allBlocked = scored.every((s) => s.blocked), bestName = accountShortName(best.r);
    const bars = best.readings.map((x) => {
      const pct = x.q.value !== undefined ? Math.round(x.q.value) : undefined;
      return { word: x.word, label: x.label, window: x.window, scoped: x.scoped, pct, level: pct !== undefined ? usageLevel(pct) : "unknown", text: x.q.text, reset: x.q.reset && !/not reported/i.test(x.q.reset) ? x.q.reset : "" };
    });
    const hasNumeric = bars.some((b) => b.pct !== undefined);
    const cappedText = best.acctLim && typeof limitAccountRowText === "function" ? limitAccountRowText(best.acctLim, state, now) : "";
    const head = signed.length > 1 ? `${label} (${signed.length} accounts, best: ${bestName})` : bestName ? `${label} (${bestName})` : label;
    const detail = bars.length ? bars.map((b) => `${b.word}: ${b.pct !== undefined ? `${b.pct}%` : b.text}${b.reset ? ` (${b.reset})` : ""}`).join(" · ")
      : allBlocked ? (cappedText || "Rate-limited") : "Ready (no quota reported)";
    return { key, label, signedCount: signed.length, totalCount: provRows.length, bestName, bars, hasNumeric, allBlocked, cappedText, tip: `${head} · ${detail}` };
  });
  return lastStripVal;
}

function providerPillEl(entry, rail = false) {
  const active = boardUi.accounts && boardUi.accountsProvider === entry.key;
  const cls = ["up-pill", rail && "rail-pill", active && "selected", !entry.signedCount && "idle", entry.allBlocked && "blocked"].filter(Boolean).join(" ");
  let indicator;
  if (!entry.signedCount) indicator = el("span", { className: "up-idle" });
  else if (entry.bars.length) {
    const showNumeric = entry.hasNumeric || entry.allBlocked;
    indicator = el("span", { className: "up-bars", data: { count: String(entry.bars.length) } },
      ...entry.bars.map((b) => showNumeric && b.pct !== undefined
        ? makeMeter(`up-bar ${b.level}`, b.pct, `${b.label}: ${b.pct}%`, { window: b.word, pct: String(b.pct) })
        : el("span", { className: "up-bar up-bar-empty", data: { window: b.word } })));
  } else {
    indicator = entry.allBlocked ? el("span", { className: "up-cap", textContent: "capped" }) : el("span", { className: "up-ready" });
  }
  return withFeatureSettings("usageSummary", el("button", {
    type: "button", className: cls, title: entry.tip, ariaLabel: entry.tip,
    data: { provider: entry.key, focusKey: `${rail ? "rail-up" : "up"}:${entry.key}` }, attr: { "aria-expanded": String(active) },
    onclick: () => toggleAccounts(undefined, entry.key),
  }, el("span", { className: "up-dot" }), el("span", { className: "up-name", textContent: entry.label }),
    indicator, entry.signedCount > 1 ? el("span", { className: "up-count", textContent: `×${entry.signedCount}` }) : null));
}

let lastUsageStripSig = "", lastUsageRailSig = "";
function paintUsage() {
  const showSummary = boardControlVisible("usageSummary");
  horizonButton.hidden = state.longHorizon !== true;
  if (state.longHorizon !== true) {
    document.querySelector("dialog.horizon-case[open]")?.close();
    if (typeof clearHorizonAttachment === "function") clearHorizonAttachment();
  }
  horizonButton.disabled = !!selectedPlan;
  horizonComposer.hidden = !state.longHorizon || !!selectedPlan;
  horizonComposer.disabled = !promptBox.value.trim();
  const entries = showSummary ? providerStripEntries() : [];
  usageRail.firstElementChild.hidden = !showSummary;
  setAttr(usageButton, "aria-expanded", String(boardUi.accounts));
  const sig = entries.map((e) => `${e.key}\0${e.signedCount}\0${e.allBlocked ? 1 : 0}\0${e.cappedText}\0${e.bars.map((b) => `${b.word}:${b.pct ?? ""}:${b.level}`).join(",")}`).join("\x01");
  const fullSig = `${sig}|${boardUi.accounts ? 1 : 0}|${boardUi.accountsProvider || ""}|${showTaskPill() ? 1 : 0}|${state.longHorizon === true}`;
  if (fullSig !== lastUsageStripSig) {
    lastUsageStripSig = fullSig;
    const summaryParts = entries.filter((e) => e.signedCount > 0).map((e) => e.tip);
    usageButton.ariaLabel = summaryParts.length ? `Accounts and usage. ${summaryParts.join(". ")}` : "Accounts and usage";
    usageStrip.replaceChildren(showTaskPill() ? taskPill : "", ...(state.longHorizon === true ? [horizonButton] : []), ...entries.map((e) => providerPillEl(e, false)), usageButton);
  }
  if (fullSig !== lastUsageRailSig) {
    lastUsageRailSig = fullSig;
    usageRail.querySelectorAll(".up-pill").forEach((n) => n.remove());
    allAccounts.before(...entries.map((e) => providerPillEl(e, true)));
  }
}

let lastAccountsAgeVal = -1;
function paintAccountsAge(newest) {
  if (newest === lastAccountsAgeVal) return;
  lastAccountsAgeVal = newest;
  const age = newest ? ageSpan(new Date(newest).toISOString(), "full") : el("span", { className: "age", hidden: true });
  accountsAge.replaceWith(age); accountsAge = age;
}
function accountOrder(r, rows, id) {
  const peers = rows.filter((o) => (o.provider || "claude") === (r.provider || "claude")), place = peers.indexOf(r);
  if (peers.length < 2) return null;
  const arrow = (ariaLabel, iconName, by, title) => Object.assign(iconButton(ariaLabel, iconName, () => send("accountMove", { configDir: r.configDir, provider: r.provider, by })),
    { disabled: place + by < 0 || place + by >= peers.length, title });
  const up = arrow("Move account up", "up", -1, "Move up: tried earlier when a card hits a usage limit");
  up.classList.add("account-move"); up.dataset.focusKey = `${id}:-1`;
  const down = arrow("Move account down", "down", 1, "Move down: tried later when a card hits a usage limit");
  down.classList.add("account-move"); down.dataset.focusKey = `${id}:1`;
  return el("span", { className: "account-order" }, up, down);
}
function manageLogin(id, ...actions) {
  return withToggle(el("details", { className: "account-login" },
    el("summary", { textContent: "Manage login", data: { focusKey: `${id}:manage` } }),
    el("div", { className: "row" }, ...actions)), loginOpen, id);
}
function accountHead(r, provider, name, plan, ...rest) {
  const after = rest.filter(Boolean);
  return el("div", { className: "ac-h" },
    el("span", { className: "pb", title: provider, textContent: provider[0] }),
    el("div", { className: "ac-n" }, el("b", { textContent: name, title: name }),
      el("span", {}, el("span", { className: `provider ${r.provider || "claude"}`, textContent: provider }), plan)),
    after.length ? el("span", { className: "ac-a" }, ...after) : null);
}
function formatBurnEta(ms, tz, now = Date.now()) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= now) return "";
  try { return `runs out ~${new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, ...(tz ? { timeZone: tz } : {}) }).format(new Date(ms))}`; }
  catch { return `runs out ~${new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms))}`; }
}
function meterRow({ label, word, q, burnEta }) {
  const eta = q.value !== undefined && q.value >= 20 && q.value < 100 ? formatBurnEta(burnEta, state.hostTimezone) : "";
  const title = [`${label}: ${q.text}`, eta, q.reset].filter(Boolean).join(" · ");
  const name = el("span", { textContent: word });
  if (q.value === undefined) return withFeatureSettings("usageSummary", el("div", { className: "ac-m", title }, name, el("span", { className: "ac-x", textContent: q.text })));
  const pct = Math.round(q.value);
  return withFeatureSettings("usageSummary", el("div", { className: `ac-m ${usageLevel(pct)}`, title }, name, meterBar(pct, `${label}: ${q.text}`), el("b", { textContent: `${pct}%` }), eta ? el("span", { className: "ac-eta", textContent: eta }) : null));
}
function meterRows(readings) {
  const out = [];
  let lastGroup;
  for (const item of readings) {
    if (item.group && item.group !== lastGroup) { lastGroup = item.group; out.push(el("p", { className: "ac-g", textContent: item.group, title: item.groupDescription || item.group })); }
    out.push(meterRow(item));
  }
  return out;
}
function claudeModelChips(r, rowLimit, now) {
  if (r.provider || !r.loggedIn || rowLimit) return null;
  const folderShort = r.folder === "main (~/.claude)" ? "~/.claude" : r.folder;
  const candidates = [r.email && `${r.email} (${folderShort})`, r.email, r.folder].filter(Boolean), scopedByFam = new Map();
  for (const s of r.usage?.scoped || []) {
    const fam = String(s.name || "").trim().toLowerCase().split(/\s+/)[0];
    if (fam && fam !== "model") scopedByFam.set(fam, s);
  }
  const hasAny = scopedByFam.size > 0 || candidates.some((name) => Object.values(state.limits?.[name]?.models || {}).some((m) => m && typeof m.until === "number" && m.until > now));
  if (!hasAny) return null;
  return el("div", { className: "ac-models" }, ...[["fable", "Fable"], ["opus", "Opus"], ["sonnet", "Sonnet"], ["haiku", "Haiku"]].map(([fam, label]) => {
    let lim;
    for (const name of candidates) { lim = typeof modelLimit === "function" ? modelLimit(state, name, fam, label, now) : undefined; if (lim) break; }
    const scoped = scopedByFam.get(fam);
    const scopedQ = scoped ? usageWindow({ at: scoped.at, w: scoped.pct, wResets: scoped.resets }, "w", now, state.hostTimezone, state.hostTimeOffsets) : null;
    if (!lim && scopedQ?.tone !== "limited") return el("span", { className: "ac-mod ok", title: `${label} is available on this account` }, label);
    const resetShort = lim?.untilKnown && typeof limitTime === "function" ? limitTime(lim.until, state, now)
      : scopedQ?.reset && !/not reported|passed/i.test(scopedQ.reset) ? scopedQ.reset.replace(/^Resets\s+/i, "") : "";
    const tip = lim && typeof limitModelOptionText === "function" ? limitModelOptionText(label, lim, state, now) : `${label}: 100% limited${resetShort ? ` until ${resetShort}` : ""}`;
    return el("span", { className: "ac-mod capped", title: tip }, el("span", { className: "ac-mod-n", textContent: label }), ...(resetShort ? [" ", el("small", { textContent: resetShort })] : []));
  }));
}
const accountStatus = (text, tip, login) => el("div", { className: "account-status" }, el("span", { textContent: text, title: tip }), login);

function accountRow(r, rows, now) {
  const prov = r.provider || "claude", id = `${prov}:${r.configDir}`;
  const rowLimit = typeof accountRowLimit === "function" ? accountRowLimit(state, r, now) : undefined;
  const limitedLine = rowLimit && typeof limitAccountRowText === "function" ? limitAccountRowText(rowLimit, state, now) : "";
  const act = (label, type, title) => {
    const b = button(label, () => send(type, { configDir: r.configDir, provider: r.provider }), title, "b-sec");
    b.dataset.focusKey = `${id}:${type}`;
    return b;
  };
  const readings = accountReadings(r, now);
  const lastReset = [...readings].reverse().find((x) => x.q.reset && !/not reported/i.test(x.q.reset))?.q.reset ?? readings.at(-1)?.q.reset;
  let headName, signed, plan = "", choice = null, chips = null, notes = [], statusText, statusTip = "", login;
  if (prov === "grok" || prov === "antigravity") {
    const grok = prov === "grok";
    headName = grok ? "Grok" : "Antigravity";
    signed = r.loggedIn ? (r.email || "Signed in") : "Not signed in";
    const where = grok ? `Profile ${r.folder}` : `Google sign-in${r.seenAt ? ` · from Antigravity's log written ${stamp(r.seenAt)}` : ""}`;
    const reported = readings.length && (r.weeklyQuota || r.usage) ? `Reported ${stamp(r.weeklyQuota ? r.weeklyQuota.readAt : r.usage.at)}` : "";
    login = manageLogin(id, act(r.loggedIn ? "Sign in again" : "Sign in", "accountLogin"), act(`Open ${headName}`, "accountOpen"),
      r.loggedIn ? act("Log out", "accountLogout") : null,
      !grok || r.removable ? act("Remove", "accountRemove", grok ? "Sign out, then move this profile and its history to the trash" : "Sign Antigravity out and remove this row") : null);
    statusText = [where, lastReset, reported, !grok && r.loggedIn && !readings.length && !r.usageRefreshing && !r.usageError ? "Usage not available yet. Select Refresh usage to request it." : ""].filter(Boolean).join(" · ");
    if (grok) statusTip = "Usage shared across Grok products, including Build.";
  } else {
    const codex = prov === "codex", u = r.usage, mins = u ? Math.max(0, Math.floor((Date.now() - u.at) / 60000)) : 0;
    headName = codex ? "Codex" : "Claude";
    signed = r.loggedIn ? r.email || r.folder : "Not signed in";
    plan = r.loggedIn && r.plan ? ` · ${r.plan}` : "";
    const age = u ? `reported ${mins < 1 ? "just now" : mins < 60 ? `${mins} min ago` : `${Math.floor(mins / 60)} h ago`}${mins >= 15 ? " · stale reading" : ""}` : "";
    statusTip = u ? `${stamp(u.at)}. ${codex ? "Codex usage updates on Refresh usage and when the board opens." : "Updates when Claude reports usage."}` : "";
    notes = [(!r.loggedIn || (codex && r.removable)) && `Folder: ${r.folder}`, r.expected && `Meant for ${r.expected}. Sign in again to fix.`, r.sameAs && `Same login as folder ${r.sameAs}; these folders share a quota.`].filter(Boolean);
    if (!codex && r.active) choice = el("span", { className: "badge", textContent: "Default", title: "IDE default applies to new Claude chats in all VS Code windows. Existing sessions keep their accounts. Codex accounts are picked per task." });
    else if (!codex) {
      const useTip = rowLimit && typeof limitOptionText === "function" ? limitOptionText(signed, rowLimit, state, now) : "Choose the default for new Claude chats and board tasks";
      choice = act(switchingAccount === r.configDir ? "Switching…" : "Use in IDE", "accountUse", useTip);
      choice.disabled = switchingAccount !== undefined || !r.loggedIn || !!r.expected || !!rowLimit;
      choice.onclick = () => { if (!choice.disabled) { switchingAccount = r.configDir; renderAccounts(); send("accountUse", { configDir: r.configDir }); } };
    }
    const site = codex ? "chatgpt.com" : "claude.ai";
    const settings = r.loggedIn ? Object.assign(act("⚙", "accountSettings", `Open settings on ${site}${r.email ? ` for ${r.email}` : ""}. Your browser shows the account it is signed into.`), { ariaLabel: `Account settings on ${site}` }) : null;
    if (settings) settings.classList.add("b-ico");
    login = manageLogin(id, settings, act(r.loggedIn ? "Sign in again" : "Sign in", "accountLogin"), r.loggedIn ? act("Log out", "accountLogout") : null,
      codex ? act("Remove", "accountRemove", r.removable ? "Sign out, then move this Codex home and its history to the trash" : "Sign Codex out and remove this row")
        : r.configDir && !r.provider && !r.active ? act("Remove", "accountRemove", "Sign out, then move this account folder to the trash") : null);
    chips = claudeModelChips(r, rowLimit, now);
    statusText = u ? [lastReset, age].filter(Boolean).join(" · ") : "Usage not available yet. Select Refresh usage to request it.";
  }
  return el("div", { className: `account${r.active ? " active" : ""}`, data: { provider: prov } },
    accountHead(r, headName, signed, plan, choice, accountOrder(r, rows, id)),
    ...meterRows(readings), chips,
    limitedLine ? el("p", { className: "ac-x warn", textContent: limitedLine }) : null,
    r.usageRefreshing ? el("p", { className: "ac-x", role: "status", textContent: "Refreshing usage…" }) : null,
    r.usageError ? el("p", { className: "ac-x warn", role: "status", textContent: r.usageError }) : null,
    notes.length ? el("p", { className: "ac-x", textContent: notes.join(" · ") }) : null,
    accountStatus(statusText, statusTip, login));
}

function findAccountRowByName(name) {
  const rows = state.accountRows || [], target = (name || state.activeAccount || "").trim();
  if (!target) return rows.find((r) => r.active) || rows[0];
  const low = target.toLowerCase();
  return rows.find((r) => {
    const id = (r.email || r.folder || "").toLowerCase(), fold = (r.folder || "").toLowerCase();
    const folderShort = fold === "main (~/.claude)" ? "~/.claude" : fold === "default (~/.grok)" ? "~/.grok" : fold;
    return fold === low || id === low || accountShortName(r).toLowerCase() === low
      || (r.provider === "codex" && (r.removable ? low === `codex · ${r.email ? r.email.toLowerCase() : "api key"} (${fold})` : low === `codex · ${r.email ? r.email.toLowerCase() : "api key"}` || low === `codex · ${id}` || low === `codex (${fold})`))
      || (r.provider === "grok" && (low === `grok · ${folderShort}` || low === `grok · ${fold}` || low === `grok · ${id}`))
      || (r.provider === "antigravity" && (low === "antigravity" || low === "antigravity · shared" || low === `antigravity · ${id}`))
      || (!r.provider && ((low === "~/.claude" && !r.configDir) || (!!r.email && low === `${r.email.toLowerCase()} (${folderShort})`)));
  });
}
function accountHeadroomFor(accountName) {
  const row = findAccountRowByName(accountName);
  if (!row) return null;
  const now = Date.now(), list = accountReadings(row, now), resetCandidates = [];
  let max = null;
  for (const item of list) if (item.q.value !== undefined && (!max || item.q.value > max.q.value)) max = item;
  const u = row.usage;
  if (u?.windows) { for (const w of u.windows) if (typeof w.resets === "number" && w.resets * 1000 > now) resetCandidates.push(w.resets * 1000); }
  else if (u) {
    for (const r of [u.fiveHourResets, u.weekResets, ...(u.scoped || []).map((s) => s.resets)]) if (typeof r === "number" && r * 1000 > now) resetCandidates.push(r * 1000);
  } else if (row.weeklyQuota?.resetsAt) {
    const ms = Date.parse(row.weeklyQuota.resetsAt); if (Number.isFinite(ms) && ms > now) resetCandidates.push(ms);
  }
  const nextResetAt = resetCandidates.length ? Math.min(...resetCandidates) : null;
  if (!max) return { account: accountName || accountShortName(row), text: "Usage unknown", high: false, nextResetAt };
  const pct = Math.round(max.q.value), parts = [`${max.window} ${pct}% (${Math.max(0, 100 - pct)}% left)`];
  if (max.q.reset && !/not reported/i.test(max.q.reset)) parts.push(max.q.reset);
  return { account: accountName || accountShortName(row), text: parts.join(" · "), high: pct >= 80, nextResetAt };
}

function formatDailyWindows(windows) {
  if (!windows?.length) return "?";
  return windows.map((w) => {
    const pts = typeof w.points === "number" ? `+${Math.round(w.points * 10) / 10} pts` : "?";
    const notes = [w.resetCount > 0 && "reset", w.unknownCount > 0 && `${w.unknownCount} unknown`].filter(Boolean);
    return `${pts} ${w.name}${notes.length ? ` (${notes.join(", ")})` : ""}`;
  }).join(" · ");
}
function renderDailyUsage() {
  if (!dailyUsageBody) return;
  const days = state.dailyUsage?.days || [];
  if (!days.length) { dailyUsageBody.replaceChildren(el("p", { className: "ac-x", textContent: "No daily usage readings recorded yet." })); return; }
  dailyUsageBody.replaceChildren(
    el("p", { className: "ac-x", textContent: "Account points moved while tasks ran; concurrent sessions share windows." }),
    ...days.map((d) => el("div", { className: "daily-day" }, el("div", { className: "daily-day-h", textContent: d.day }), ...d.accounts.map((a) => {
      const dailyKey = `${d.day}\0${a.account}`;
      return el("div", { className: "daily-acc" },
        el("div", { className: "daily-acc-h" }, el("strong", { textContent: a.account }),
          a.concurrent ? chipEl({ textContent: "concurrent" }, "warn") : null,
          a.crossedMidnight ? chipEl({ textContent: "crossed midnight" }) : null,
          a.unknownRuns > 0 ? chipEl({ textContent: `${a.unknownRuns} unknown` }) : null),
        el("div", { className: "ac-x", textContent: formatDailyWindows(a.windows) }),
        withToggle(el("details", { className: "daily-tasks" },
          el("summary", { textContent: a.tasks.length === 1 ? "1 task" : `${a.tasks.length} tasks`, data: { focusKey: `daily-tasks:${dailyKey}` } }),
          el("ul", {}, ...a.tasks.map((t) => el("li", { className: "daily-task" },
            el("button", { type: "button", className: "lnk daily-task-link", textContent: t.title, data: { focusKey: `daily-task:${dailyKey}:${t.id}` }, onclick: () => openCard(t.id) }),
            el("span", { className: "ac-x", textContent: [formatDailyWindows(t.windows), t.concurrent && "concurrent", t.crossedMidnight && "crossed midnight", t.unknownRuns > 0 && `${t.unknownRuns} unknown`].filter(Boolean).join(" · ") }))))),
          openDailyTasks, dailyKey));
    }))));
}
function renderAccountTabs(rows) {
  const filter = boardUi.accountsProvider || "", present = new Set(rows.map((r) => r.provider || "claude"));
  const showTabs = present.size > 1 || !!filter;
  accountsTabs.hidden = !showTabs;
  if (!showTabs) return;
  const items = [["", "All"], ...AGENT_PROVIDERS.filter(([k]) => present.has(k) || filter === k)];
  accountsTabs.replaceChildren(...items.map(([key, label]) => el("button", {
    type: "button", className: filter === key ? "ac-tab on" : "ac-tab", textContent: label,
    data: { ...(key ? { provider: key } : {}), focusKey: `ac-tab:${key || "all"}` },
    attr: { role: "tab", "aria-selected": String(filter === key) },
    onclick: () => setUi({ accountsProvider: key }),
  })));
}

let lastAccountListKey = "", lastAccountListMin = -1, accountListDirty = false, lastAcctFastRefs = null;
function renderAccounts(fromTimer = false) {
  if (fromTimer && copyOnSelect?.holding()) { renderHeld = true; return; }
  const now = Date.now(), minute = Math.floor(now / 60_000);
  const limitsSig = typeof activeLimitsKey === "function" ? activeLimitsKey(now) : "";
  const filter = boardUi.accountsProvider || "";
  const fastRefs = [state.accountRows, state.dailyUsage, state.hostTimezone, state.hostTimeOffsets, switchingAccount, loginOpen.size, boardUi.accounts, filter, minute, limitsSig, usageWarnThreshold, usageCritThreshold];
  if (!fromTimer && (!boardUi.accounts || !accountListDirty) && sameRefs(fastRefs, lastAcctFastRefs)) return;
  const rows = state.accountRows || [], refreshing = rows.some((r) => r.usageRefreshing);
  refreshAccounts.disabled = refreshing;
  refreshAccounts.ariaLabel = refreshing ? "Refreshing…" : "Refresh usage";
  refreshAccounts.querySelector(".ic")?.classList.toggle("spin", refreshing);
  paintAccountsAge(Math.max(0, ...rows.flatMap((r) => accountReadings(r, now).map((x) => x.at)).filter(Number.isFinite)));
  if (!boardUi.accounts) { accountListDirty = true; lastAcctFastRefs = fastRefs; return; }
  const listKey = stateHash([rows, state.dailyUsage, state.hostTimezone, state.hostTimeOffsets, switchingAccount, [...loginOpen], filter, limitsSig, usageWarnThreshold, usageCritThreshold]);
  if (!fromTimer && listKey === lastAccountListKey && minute === lastAccountListMin && !accountListDirty) { lastAcctFastRefs = fastRefs; return; }
  const focused = accountsBox.contains(document.activeElement) ? document.activeElement : undefined, focusKey = focused?.dataset.focusKey;
  lastAccountListKey = listKey; lastAccountListMin = minute; accountListDirty = false; lastAcctFastRefs = fastRefs;
  renderAccountTabs(rows);
  const visible = filter ? rows.filter((r) => (r.provider || "claude") === filter) : rows;
  if (visible.length) accountList.replaceChildren(...visible.map((r) => accountRow(r, rows, now)));
  else {
    const label = filter ? (AGENT_PROVIDERS.find(([k]) => k === filter)?.[1] || filter) : "";
    accountList.replaceChildren(el("p", { className: "ac-empty muted", textContent: label ? `No ${label} accounts signed in yet. Use Add account below to connect one.` : "No accounts signed in yet. Use Add account below to connect one." }));
  }
  renderDailyUsage();
  if (focusKey !== undefined) [...accountsBox.querySelectorAll("[data-focus-key]")].find((e) => e.dataset.focusKey === focusKey)?.focus({ preventScroll: true });
}
let lastTickLimitsSig = "";
const tickAccountsIdle = () => {
  if (document.hidden) return;
  const sig = typeof activeLimitsKey === "function" ? activeLimitsKey() : "";
  if (sig !== lastTickLimitsSig) {
    lastTickLimitsSig = sig;
    if (typeof syncPlanChoices === "function") syncPlanChoices();
    if (typeof render === "function") { render(); return; }
  }
  renderAccounts(true); paintUsage(); syncChoices();
};
setInterval(tickAccountsIdle, 60_000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) tickAccountsIdle(); });
