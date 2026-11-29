// Actual board DOM: the approval budget and local clock reach the host unchanged.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cdp = require("./compile-webview-cdp");

test("orchestrator approval edits root limits and displays bypass, cancellation and local time", { timeout: 60000 }, async (t) => {
  if (!cdp.edgePath()) return t.skip("A browser is required for the board DOM check");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ab-orch-ui-"));
  const url = require("node:url").pathToFileURL(path.resolve(__dirname, "compile-webview-harness.html")).href;
  let edge, page;
  try {
    edge = await cdp.launchEdge(url, scratch);
    const target = await cdp.waitFor(async () => (await cdp.listTargets(edge.port)).find((p) => p.type === "page" && p.url.toLowerCase() === url.toLowerCase()), "board test page");
    page = await cdp.Cdp.connect(target.webSocketDebuggerUrl);
    await cdp.waitFor(() => page.evaluate("window.__ready === true"), "board load");
    const now = "2026-11-05T01:00:00Z";
    const task = { id: "aaaaaa", title: "Run", prompt: "Work", status: "needs-input", createdAt: now, updatedAt: now,
      permission: "bypass", deliveryReady: true, orchestrator: { caps: { open: 4, total: 600, depth: 4, pending: 3, watchers: 3, perWatcher: 4 }, opened: 1 },
      measurement: { source: "unknown", at: now, context: { usedPercent: 20, at: now } },
      plan: { steps: 276, points: 552, preview: "submitted-preview", text: "## Steps\n- Ship the changes." }, run: { open: 0, done: 0, cancelled: 1, children: [] } };
    task.plan.caps = { ...task.orchestrator.caps, followUps: 3 };
    await page.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
    const state = { tasks: [task], live: [], own: [], accounts: [] };
    for (const [board, hour] of [[state, 1], [{ ...state, hostTimezone: "Etc/GMT-3" }, 4]]) {
      await page.evaluate(`window.__host(${JSON.stringify(board)}); true`);
      const seen = await page.evaluate(`({
        meta: document.querySelector('.meta').textContent,
        text: document.querySelector('.card').textContent,
        measurements: [...document.querySelectorAll('.card p')].map(p => p.textContent)
      })`);
      assert.match(seen.meta, /Bypass permissions/);
      assert.match(seen.meta, new RegExp(`started 0?${hour}:00\\b`, 'i'));
      assert.match(seen.text, /0 done · 1 cancelled/);
      assert.match(seen.text, /delivery ready/);
      for (const label of ['Measured', 'Context window 20% full']) {
        const measurement = seen.measurements.find(text => text.startsWith(label));
        assert.ok(measurement, label);
        assert.match(measurement, new RegExp(`\\b0?${hour}:00:00\\b`));
      }
    }
    await page.evaluate(`(() => {
      for (const [label, value] of [["Total cards", "800"], ["Notices before a watcher", "2"]]) {
        const input = document.querySelector('[aria-label="' + label + '"]'); input.value = value; input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      document.querySelector('input[aria-label="Allow automatic pressure watchers"]').click();
      [...document.querySelectorAll('button')].find(b => b.textContent === "Preview limits").click();
    })()`);
    assert.deepEqual(await page.evaluate(`window.__posted.filter(m => ["previewPlanLimits", "approvePlan"].includes(m.type))`),
      [{ type: "previewPlanLimits", id: "aaaaaa", preview: "submitted-preview", caps: { total: 800, pending: 2 } }]);
    const updated = { ...task, plan: { ...task.plan, preview: "reviewed-limits", limitsFrom: "submitted-preview", caps: { ...task.plan.caps, total: 800, pending: 2 } } };
    await page.evaluate(`window.__host(${JSON.stringify({ ...state, tasks: [updated] })}); true`);
    const approve = await cdp.waitFor(() => page.evaluate(`[...document.querySelectorAll('button')].some(b => b.textContent === "Approve" && !b.disabled)`), "the new limits are ready for approval");
    assert.ok(approve);
    await page.evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent === "Approve").click(); true`);
    assert.deepEqual(await page.evaluate(`window.__posted.filter(m => m.type === "approvePlan")`),
      [{ type: "approvePlan", id: "aaaaaa", preview: "reviewed-limits", pressureWatchers: true }]);
  } finally {
    page?.close();
    if (edge) await edge.kill();
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
});

// F132 (27 November 2026): Panel or Terminal for an orchestrator card, on Add task beside Allow delegation and on Resume.
test("F132: Panel or Terminal is offered beside Allow delegation on a Claude account and beside Resume on an orchestrator's card", { timeout: 60000 }, async (t) => {
  if (!cdp.edgePath()) return t.skip("A browser is required for the board DOM check");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ab-orch-open-in-"));
  const url = require("node:url").pathToFileURL(path.resolve(__dirname, "compile-webview-harness.html")).href;
  let edge, page;
  try {
    edge = await cdp.launchEdge(url, scratch);
    const target = await cdp.waitFor(async () => (await cdp.listTargets(edge.port)).find((p) => p.type === "page" && p.url.toLowerCase() === url.toLowerCase()), "board test page");
    page = await cdp.Cdp.connect(target.webSocketDebuggerUrl);
    await cdp.waitFor(() => page.evaluate("window.__ready === true"), "board load");
    const now = "2026-11-27T20:00:00Z";
    const caps = { open: 4, total: 600, depth: 4 };
    const card = (id, extra = {}) => ({ id, title: `Card ${id}`, prompt: "Work", status: "review", sessionId: `session-${id}`, worktree: `C:\\wt\\${id}`, createdAt: now, updatedAt: now, ...extra });
    const tasks = [
      card("aaaaaa", { orchestrator: { caps, opened: 0 }, cardTerminal: true }), // an orchestrator in its card terminal
      card("bbbbbb", { orchestrator: { caps, opened: 0, panel: true } }), // one the user chose the panel for
      card("cccccc"), // not an orchestrator
      card("dddddd", { orchestrator: { caps, opened: 0, root: "aaaaaa" }, headless: true, openedBy: "aaaaaa" }), // one a run opened
      card("eeeeee", { orchestrator: { caps, opened: 0 }, provider: "codex" }), // a Codex orchestrator: no panel
      card("ffffff", { orchestrator: { caps, opened: 0 }, panel: true, interrupted: true }), // Allow delegation on a card that is live in the panel (F117)
    ];
    const state = { tasks, live: ["ffffff"], own: [], accounts: ["Claude", "Grok · work"], activeAccount: "Claude", externalProviders: { "Grok · work": "grok" } };
    await page.evaluate(`window.__host(${JSON.stringify(state)}); true`);

    // Add task: hidden until Allow delegation is ticked on a Claude account; Terminal first.
    const openIn = () => page.evaluate(`(() => { const s = document.querySelector('select[aria-label="Where the new task opens"]'); return { hidden: s.hidden, value: s.value, options: [...s.options].map((o) => o.textContent), afterDelegation: s.previousElementSibling?.textContent }; })()`);
    const tick = (on) => page.evaluate(`(() => { const o = document.getElementById('orchestrator'); o.checked = ${on}; o.dispatchEvent(new Event('change')); return true; })()`);
    const account = (name) => page.evaluate(`(() => { const a = document.querySelector('[aria-label="Account for new task"]'); a.value = ${JSON.stringify(name)}; a.dispatchEvent(new Event('change')); return true; })()`);
    const add = (prompt, pick) => page.evaluate(`(() => {
      if (${JSON.stringify(pick ?? null)}) { const s = document.querySelector('select[aria-label="Where the new task opens"]'); s.value = ${JSON.stringify(pick ?? "")}; s.dispatchEvent(new Event('change')); }
      const box = document.querySelector('textarea[data-draft-target="new"]'); box.value = ${JSON.stringify(prompt)}; box.dispatchEvent(new Event('input'));
      window.__posted.length = 0;
      [...document.querySelectorAll('button')].find((b) => b.textContent === 'Add task').click();
      const m = window.__posted.find((x) => x.type === 'create');
      return m && { mayOpen: m.mayOpen, openIn: m.openIn, account: m.account };
    })()`);
    assert.deepEqual(await openIn(), { hidden: true, value: "terminal", options: ["Terminal", "Panel"], afterDelegation: "Allow delegation" }, "beside Allow delegation, hidden while that is off");
    assert.deepEqual(await add("A plain task"), { mayOpen: false, openIn: "terminal", account: "Claude" });
    await tick(true);
    assert.deepEqual([(await openIn()).hidden, (await openIn()).value], [false, "terminal"], "Terminal is the default");
    await account("Grok · work");
    assert.equal((await openIn()).hidden, true, "the panel is Claude's: no choice on a Grok account");
    assert.deepEqual(await add("Run it on Grok"), { mayOpen: true, openIn: "terminal", account: "Grok · work" });
    await account("Claude"); await tick(true);
    assert.deepEqual(await add("Run it in the panel", "panel"), { mayOpen: true, openIn: "panel", account: "Claude" });
    // Never remembered: Add task unticks Allow delegation and the choice is Terminal again.
    assert.deepEqual([(await openIn()).hidden, (await openIn()).value], [true, "terminal"]);
    await tick(true);
    assert.deepEqual(await add("Run it in a terminal"), { mayOpen: true, openIn: "terminal", account: "Claude" });

    // Resume: the choice is on an orchestrator the user runs himself on a Claude account, and starts on where the card is.
    const where = (id) => page.evaluate(`(() => { const s = document.querySelector('[data-task="${id}"] select[aria-label="Where the card resumes"]');
      return { value: s ? s.value : null, afterResume: s ? s.previousElementSibling?.textContent : null, options: s ? [...s.options].map((o) => o.textContent) : null }; })()`);
    assert.deepEqual(await where("aaaaaa"), { value: "terminal", afterResume: "Resume", options: ["Terminal", "Panel"] });
    assert.deepEqual(await where("bbbbbb"), { value: "panel", afterResume: "Resume", options: ["Terminal", "Panel"] });
    assert.equal((await where("ffffff")).value, "panel", "a card whose session is live in the panel resumes there, and the choice says so");
    assert.equal(await page.evaluate(`[...document.querySelectorAll('[data-task="cccccc"] button')].some((b) => b.textContent === 'Resume')`), true, "a plain card has Resume");
    for (const id of ["cccccc", "dddddd", "eeeeee"]) assert.deepEqual(await where(id), { value: null, afterResume: null, options: null }, `${id} has no choice`);
    const pick = (id, value) => page.evaluate(`(() => { const s = document.querySelector('[data-task="${id}"] select[aria-label="Where the card resumes"]'); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change')); return true; })()`);
    const resume = (id) => page.evaluate(`(() => { window.__posted.length = 0; [...document.querySelectorAll('[data-task="${id}"] button')].find((b) => b.textContent === 'Resume').click(); return window.__posted.filter((m) => m.type === 'resume'); })()`);
    // Resume sends a pick only when one was made: a card left alone resumes as it always has.
    assert.deepEqual(await resume("aaaaaa"), [{ type: "resume", id: "aaaaaa" }]);
    assert.deepEqual(await resume("bbbbbb"), [{ type: "resume", id: "bbbbbb" }]);
    assert.deepEqual(await resume("cccccc"), [{ type: "resume", id: "cccccc" }], "a card with no choice sends none");
    // A pick survives a redraw of the board, Resume sends it once, and the choice is back on where the card is.
    await pick("aaaaaa", "panel");
    await page.evaluate(`window.__host(${JSON.stringify({ ...state, tasks: tasks.map((x) => x.id === "cccccc" ? { ...x, title: "Renamed" } : x) })}); true`);
    assert.equal((await where("aaaaaa")).value, "panel");
    assert.deepEqual(await resume("aaaaaa"), [{ type: "resume", id: "aaaaaa", openIn: "panel" }]);
    assert.deepEqual(await resume("aaaaaa"), [{ type: "resume", id: "aaaaaa" }]);
    await pick("bbbbbb", "terminal");
    assert.deepEqual(await resume("bbbbbb"), [{ type: "resume", id: "bbbbbb", openIn: "terminal" }]);
    await pick("ffffff", "terminal");
    assert.deepEqual(await resume("ffffff"), [{ type: "resume", id: "ffffff", openIn: "terminal" }]);
  } finally {
    page?.close();
    if (edge) await edge.kill();
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
});
