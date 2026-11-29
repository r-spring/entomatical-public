// The real media/board.js and board.css in headless Edge/Chrome: Title: Haiku is a split button whose ▾ opens the shared F102 pick menu
// (Provider, Model, Effort) for that helper, on any provider (the user, 28 November 2026, card 59eb1b, F53; until then a private menu of
// Claude models). The Done When split button (F54) was removed on 28 November 2026 (plan "Redesign Done when", step 4): the form has
// none, sends none of its fields, and a draft saved with them still loads.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cdp = require("./compile-webview-cdp");

const CODEX = { accounts: ["cx"], models: [{ model: "gpt-6-luna", label: "Luna 6", efforts: ["low", "medium"] }, { model: "gpt-6.1-sol", label: "Sol 6.1", efforts: ["low", "high"] }],
  short: [{ name: "luna", id: "gpt-6-luna", label: "Luna" }, { name: "astra", id: "gpt-6-astra", label: "Astra" }] };
const GROK = { externalProviders: { g: "grok" }, acpCatalogs: { g: { at: "2026-11-28T10:00:00.000Z", models: [["grok-a", "Grok A"], ["grok-b", "Grok B"]], efforts: [["high", "High"]] } } };
const host = (extra = {}) => ({ tasks: [], live: [], own: [], accounts: ["acct", "cx", "g"], codex: CODEX, ...GROK, ...extra });
// What the claude binary lists (state.claudeModels): its four short names, then its other versions by exact id; 13 in all.
const CLAUDE_LISTED = [["opus", "Opus 5.5"], ["sonnet", "Sonnet 5"], ["haiku", "Haiku 4.5"], ["fable", "Fable 5.2"], ["claude-opus-5-0", "Opus 5"],
  ["claude-opus-4-8", "Opus 4.8"], ["claude-opus-4-6", "Opus 4.6"], ["claude-opus-4-1", "Opus 4.1"], ["claude-sonnet-4-6", "Sonnet 4.6"],
  ["claude-sonnet-4-5", "Sonnet 4.5"], ["claude-haiku-4-5-20251001", "Haiku 4.5 (20251001)"], ["claude-fable-5-1", "Fable 5.1"], ["claude-fable-5-0", "Fable 5"]];

test("webview: Title opens the shared pick menu for every provider, sends each pick, names it on the label and carries an old drafts pick over once; the Done When toggle is gone", { timeout: 90_000 }, async (t) => {
  if (!cdp.edgePath()) { t.skip("Microsoft Edge, Chrome or Chromium is not available on this machine; the webview check was not run."); return; }
  const url = require("node:url").pathToFileURL(path.resolve(__dirname, "compile-webview-harness.html")).href;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ab-split-webview-"));
  let edge, page;
  try {
    try { edge = await cdp.launchEdge(url, scratch); } catch (e) { t.skip(`The browser could not be launched: ${e.message}`); return; }
    const target = await cdp.waitFor(async () => (await cdp.listTargets(edge.port)).find((x) => x.type === "page" && x.url.toLowerCase() === url.toLowerCase()), "the harness page");
    page = await cdp.Cdp.connect(target.webSocketDebuggerUrl);
    await cdp.waitFor(() => page.evaluate("window.__ready === true"), "board.js to finish loading in the harness");
    const ev = (js) => page.evaluate(js);
    // A draft saved by a build that still had the Done When toggle: its two keys are read past, and the rest of the draft comes back.
    await ev(`sessionStorage.setItem("entomatical-harness-state", JSON.stringify({ prompt: "A draft from before.", autoTitle: true, autoRule: true, rulePick: { model: "opus", effort: "max" } })); true`);
    await page.send("Page.reload", {});
    await cdp.waitFor(() => page.evaluate("window.__ready === true && document.querySelector('textarea[placeholder=\"Task prompt\"]')?.value === 'A draft from before.'"), "the saved draft after a reload");
    await ev(`window.__host(${JSON.stringify(host())}); true`);
    assert.deepEqual(await ev(`[document.getElementById("autoRule"), document.querySelectorAll(".split-arrow[aria-label$='Done when']").length, [...document.querySelectorAll("label.toggle")].some((l) => /Done When/.test(l.textContent))]`),
      [null, 0, false], "no Done When toggle, menu or label on the form");
    assert.deepEqual(await ev(`window.__posted.filter((m) => m.type === "setActionPick")`), [], "an old rulePick is not carried over");
    await ev("window.__posted.length = 0; true");

    const read = (id) => ev(`(() => { const box = document.getElementById(${JSON.stringify(id)}), wrap = box.closest('.split'), arrow = wrap.querySelector('.split-arrow');
      return { text: box.closest('.toggle').textContent.trim(), tip: box.closest('.toggle').title, checked: box.checked, popup: arrow.getAttribute('aria-haspopup'),
        label: arrow.getAttribute('aria-label'), arrow: arrow.textContent, disabled: arrow.disabled, focused: document.activeElement === arrow, ownMenu: !!wrap.querySelector('[role=menu]') }; })()`);
    const menu = () => ev(`(() => { const m = document.querySelector(".action-menu"), r = m.getBoundingClientRect(), vw = document.documentElement.clientWidth;
      return { open: !m.hidden, label: m.getAttribute("aria-label"), inside: r.left >= 0 && r.right <= vw,
        groups: [...m.querySelectorAll("[role=group]")].map((g) => [g.getAttribute("aria-label"), [...g.querySelectorAll("button")].map((b) => b.textContent)]),
        picked: [...m.querySelectorAll("[aria-checked=true]")].map((b) => b.textContent) }; })()`);
    const arrow = (id) => ev(`document.getElementById(${JSON.stringify(id)}).closest('.split').querySelector('.split-arrow').click(); true`);
    const pick = (label) => ev(`[...document.querySelectorAll(".action-menu button")].find((b) => b.textContent === ${JSON.stringify(label)}).click(); true`);
    const sent = () => ev(`window.__posted.filter((m) => m.type === "setActionPick")`);
    const account = (name) => ev(`(() => { const a = document.querySelector('select[aria-label="Account for new task"]'); a.value = ${JSON.stringify(name)}; a.dispatchEvent(new Event('change')); return a.value; })()`);
    const outside = () => ev("document.body.click(); true");

    // Defaults: the label is exactly as before; ▾ is a menu button named for its helper, and the private menu is gone.
    let title = await read("autoTitle");
    assert.equal(title.text, "Title: Haiku");
    assert.deepEqual([title.arrow, title.popup, title.label, title.ownMenu], ["▾", "menu", "Provider, model and effort for Title", false]);
    assert.match(title.tip, / Right-click to pick another provider, model or effort\.$/);

    // A click on the toggle part switches it and opens nothing.
    await ev(`document.getElementById('autoTitle').closest('.toggle').click(); true`);
    assert.deepEqual([(await read("autoTitle")).checked, (await menu()).open], [false, false]);
    await ev(`document.getElementById('autoTitle').closest('.toggle').click(); true`);

    // ▾ opens the shared menu: every signed-in account, Claude's models and efforts, nothing picked.
    await arrow("autoTitle");
    let m = await menu();
    assert.deepEqual([m.open, m.label, m.inside], [true, "Provider, model and effort for Title", true]);
    assert.deepEqual(m.groups.slice(0, 3), [["Provider", ["Selected account", "acct", "cx", "g"]], ["Model", ["Default", "Opus", "Sonnet", "Haiku", "Fable"]],
      ["Effort", ["Default", "low", "medium", "high", "xhigh", "max"]]]);
    assert.deepEqual(m.picked, ["Selected account", "Default", "Default"]);
    // Opus, then high: each is sent as the Title pick, applies at once, and the label and mouse-over name it.
    await pick("Opus");
    assert.equal((await read("autoTitle")).text, "Title: Opus");
    await pick("high");
    assert.deepEqual(await sent(), [{ type: "setActionPick", action: "title", pick: { provider: "claude", model: "opus" } },
      { type: "setActionPick", action: "title", pick: { provider: "claude", model: "opus", effort: "high" } }]);
    title = await read("autoTitle");
    assert.equal(title.text, "Title: Opus·high");
    assert.match(title.tip, / Your pick: Opus · high effort\. Right-click to change it\.$/);
    // Esc closes it and puts the focus back on ▾.
    await ev(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
    assert.deepEqual([(await menu()).open, (await read("autoTitle")).focused], [false, true]);

    // A click outside closes an open menu.
    await arrow("autoTitle");
    assert.equal((await menu()).open, true);
    await outside();
    assert.equal((await menu()).open, false);

    // Add task no longer sends a title or rule model; the drafts no longer keep one.
    await ev(`(() => { const p = document.querySelector('textarea[placeholder="Task prompt"]'); p.value = 'Do the work.'; p.dispatchEvent(new Event('input'));
      [...document.querySelectorAll('button')].find((b) => b.textContent === 'Add task').click(); return true; })()`);
    const created = (await ev("window.__posted")).filter((x) => x.type === "create").at(-1);
    assert.equal(created.prompt, "Do the work.");
    // Raw Add task: the message has no Done When toggle field and names no applied Done when; the saved state drops the old keys.
    assert.deepEqual(["titleModel", "titleEffort", "autoRule", "ruleModel", "ruleEffort", "done"].filter((k) => k in created), []);
    assert.deepEqual(await ev("[window.__state.titlePick ?? null, 'autoRule' in window.__state, 'rulePick' in window.__state]"), [null, false, false]);

    // A Codex account: nothing is greyed. The Claude Title pick is not for Codex, so the label is the default again.
    await account("cx");
    title = await read("autoTitle");
    assert.deepEqual([title.disabled, title.text], [false, "Title: Haiku"]);
    // The Title menu on the Codex account lists every Codex model by its label and their efforts; a pick is sent and named.
    await arrow("autoTitle");
    m = await menu();
    assert.deepEqual(m.groups.slice(1, 3), [["Model", ["Default", "Luna 6", "Sol 6.1"]], ["Effort", ["Default", "low", "medium", "high"]]]);
    await pick("Sol 6.1"); await pick("high");
    assert.deepEqual((await sent()).at(-1), { type: "setActionPick", action: "title", pick: { provider: "codex", model: "gpt-6.1-sol", effort: "high" } });
    assert.equal((await read("autoTitle")).text, "Title: Sol 6.1·high");
    // An effort alone on Codex names its default, Luna.
    await pick("Default");
    await pick("medium");
    assert.equal((await read("autoTitle")).text, "Title: Luna·medium");
    await outside();

    // A Grok account picked under Provider: its advertised models; the pick is sent with the account and named.
    await account("acct");
    await arrow("autoTitle");
    await pick("g");
    assert.deepEqual((await sent()).at(-1), { type: "setActionPick", action: "title", pick: { account: "g" } }, "the Codex model does not carry over");
    m = await menu();
    assert.deepEqual(m.groups.slice(1, 3), [["Model", ["Default", "Grok A", "Grok B"]], ["Effort", ["Default", "High"]]]);
    await pick("Grok B");
    assert.deepEqual((await sent()).at(-1), { type: "setActionPick", action: "title", pick: { account: "g", provider: "grok", model: "grok-b" } });
    title = await read("autoTitle");
    assert.equal(title.text, "Title: Grok B");
    assert.match(title.tip, / Your pick: g · Grok B\. Right-click to change it\.$/);
    await pick("Reset to default");
    assert.deepEqual([(await sent()).at(-1).pick, (await read("autoTitle")).text], [{}, "Title: Haiku"]);
    await outside();

    // Every model the claude binary lists (13), older ones by exact id; a model's own effort levels.
    await ev(`window.__host(${JSON.stringify(host({ claudeModels: CLAUDE_LISTED, claudeListed: true, claudeEfforts: { "claude-haiku-4-5-20251001": [] } }))}); true`);
    assert.equal((await read("autoTitle")).text, "Title: Haiku 4.5", "the label names the version");
    await arrow("autoTitle");
    assert.deepEqual((await menu()).groups[1][1], ["Default", ...CLAUDE_LISTED.map(([, n]) => n)]);
    await pick("Opus 4.8"); await pick("high");
    assert.deepEqual((await sent()).at(-1), { type: "setActionPick", action: "title", pick: { provider: "claude", model: "claude-opus-4-8", effort: "high" } });
    assert.equal((await read("autoTitle")).text, "Title: Opus 4.8·high");
    await pick("Haiku 4.5 (20251001)");
    assert.deepEqual([(await menu()).groups[2][1], (await read("autoTitle")).text], [["Default"], "Title: Haiku 4.5 (20251001)"], "a model with no effort levels is named alone");
    await outside();

    // Auto-start off: Title is greyed, ▾ too, with the reason on both parts and no pick hint; a right-click opens nothing.
    await ev(`window.__host(${JSON.stringify(host({ autoStart: false }))}); true`);
    const off = await ev(`(() => { const l = document.getElementById("autoTitle").closest(".toggle"), a = l.parentElement.querySelector(".split-arrow");
      l.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); return [document.getElementById("autoTitle").disabled, a.disabled, a.title, l.title, !document.querySelector(".action-menu").hidden]; })()`);
    const reason = "Auto-start is off (entomatical.autoStart), so an untitled task is not named automatically. Type a title, or use Generate title with Haiku from the card's menu.";
    assert.deepEqual(off, [true, true, reason, reason, false]);
    await ev(`window.__host(${JSON.stringify(host())}); true`);
    assert.equal((await read("autoTitle")).disabled, false);

    // A right-click opens the same menu at the pointer, and is kept from VS Code's own menu.
    for (const [id, label] of [["autoTitle", "Title"]]) {
      const cancelled = await ev(`(() => { const b = document.getElementById(${JSON.stringify(id)}).closest(".toggle"), r = b.getBoundingClientRect();
        return !b.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 4, clientY: r.bottom })); })()`);
      m = await menu();
      assert.deepEqual([cancelled, m.open, m.label], [true, true, `Provider, model and effort for ${label}`], id);
      await outside();
    }

    // A 283 px side bar, short enough to have a vertical scroll bar: the menu, open, stays inside the panel and the board does not
    // scroll sideways (a max-width of 100vw counted the scroll bar and did).
    await page.send("Emulation.setDeviceMetricsOverride", { width: 283, height: 400, deviceScaleFactor: 1, mobile: false });
    await cdp.waitFor(() => page.evaluate("innerWidth === 283"), "the page at 283 px");
    for (const id of ["autoTitle"]) {
      await arrow(id);
      const seen = await ev(`(() => { const vw = document.documentElement.clientWidth, r = document.querySelector(".action-menu").getBoundingClientRect();
        return { vw, scrollWidth: document.documentElement.scrollWidth, left: r.left, right: r.right }; })()`);
      assert.equal((await menu()).open, true, `${id}: the menu is open`);
      assert.ok(seen.left >= 0 && seen.right <= seen.vw, `${id}: the menu sits inside the panel: ${seen.left}-${seen.right} of ${seen.vw}`);
      assert.ok(seen.scrollWidth <= seen.vw, `${id}: no sideways scroll: ${seen.scrollWidth} in ${seen.vw}`);
      await outside();
    }
    await page.send("Emulation.clearDeviceMetricsOverride", {});

    // The one-time carry-over: drafts saved before this change hold Opus at high for titles and an old Done When pick. On the host's
    // first state (no Title pick held) the Title one becomes the Claude Title pick, once; the old rulePick is read past, not sent.
    await ev(`(() => { const s = JSON.parse(sessionStorage.getItem("entomatical-harness-state") || "{}");
      sessionStorage.setItem("entomatical-harness-state", JSON.stringify({ ...s, titlePick: { model: "opus", effort: "high" }, rulePick: { model: "fable", effort: "high" } })); window.__ready = false; location.reload(); return true; })()`);
    await cdp.waitFor(() => page.evaluate("window.__ready === true"), "board.js to load again");
    assert.deepEqual(await sent(), [{ type: "setActionPick", action: "title", pick: { provider: "claude", model: "opus", effort: "high" } }]);
    assert.equal((await read("autoTitle")).text, "Title: Opus·high");
    await ev(`window.__host(${JSON.stringify(host())}); true`); // a later state without it (the host had not saved it yet): not sent again
    assert.equal((await sent()).length, 1);
    assert.deepEqual(await ev("[window.__state.titlePick ?? null, 'rulePick' in window.__state]"), [null, false], "the drafts no longer keep it");
    // A host that already holds a Title pick: nothing is carried over.
    await ev(`(() => { const s = JSON.parse(sessionStorage.getItem("entomatical-harness-state") || "{}");
      sessionStorage.setItem("entomatical-harness-state", JSON.stringify({ ...s, titlePick: { model: "opus", effort: "high" } }));
      window.__ready = false; location.replace(location.href.split("?")[0] + "?held"); return true; })()`);
    await cdp.waitFor(() => page.evaluate("window.__ready === true"), "board.js to load a third time");
    await ev(`window.__host(${JSON.stringify(host({ actionPicks: { title: { provider: "codex", model: "gpt-6.1-sol" } } }))}); true`);
    assert.deepEqual(await sent(), []);
  } finally {
    page?.close();
    if (edge) await edge.kill();
    try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* a temp folder */ }
  }
});
