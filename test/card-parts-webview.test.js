// F130 (27 November 2026): the token counts, the prompts and each collapsible of a card are drawn only when their
// entomatical.cards setting is on, and every setting is off by default. The settings and the lists that must agree with them are
// read from the files; the drawing is the real media/board.js in headless Edge (Windows) or Chrome (Linux).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cdp = require("./compile-webview-cdp");

const PARTS = ["tokenCounts", "prompts", "sessionDetails", "timeline", "runReport", "subagents", "review", "ruleComparison", "checkFailure", "blockedProfile", "planProfileReasons", "improveHeldBack"];
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
// The array literal a source file gives a name to; a miss fails here, by name, not as an empty list.
const listIn = (file, pattern) => { const m = read(file).match(pattern); assert.ok(m, `${file} no longer has ${pattern}`); return JSON.parse(m[1]); };

test("every card part has its own entomatical.cards setting, off by default; the host, the board and the test pages name the same parts", () => {
  const settings = Object.assign({}, ...require("../package.json").contributes.configuration.map((c) => c.properties));
  const keys = Object.keys(settings).filter((k) => k.startsWith("entomatical.cards."));
  assert.deepEqual(keys.map((k) => k.slice("entomatical.cards.".length)), PARTS, "package.json lists one setting per part, in this order");
  for (const k of keys) assert.deepEqual([settings[k].type, settings[k].default], ["boolean", false], `${k} is a boolean that is off by default`);
  assert.deepEqual(listIn("src/extension.ts", /const CARD_PARTS = (\[[^\]]+\]) as const;/), PARTS, "src/extension.ts CARD_PARTS");
  for (const page of ["test/compile-webview-harness.html", "test/terminal-webview-harness.html"])
    assert.deepEqual(listIn(page, /ALL_CARD_PARTS = Object\.fromEntries\((\[[^\]]+\])/), PARTS, page);
  const drawn = [...new Set([...read("media/board.js").matchAll(/\bshows\("(\w+)"\)/g)].map((m) => m[1]))];
  assert.deepEqual(drawn.sort(), [...PARTS].sort(), "media/board.js asks shows() about exactly these parts");
});

const now = new Date().toISOString();
const REASON = "Capability profile Docs only r1 is blocked on claude:terminal: skill docs is not installed.";
// One card that has something for every part a single card can carry.
const full = { id: "full", title: "Full card", prompt: "First prompt", status: "review", account: "acct", sessionId: "s1", createdAt: now, updatedAt: now,
  prompts: [{ text: "First prompt", reply: "First answer" }, { text: "Second prompt" }],
  subagents: [{ id: "a", type: "general-purpose", description: "Agent a", doing: "Reading", steps: 2, done: true }],
  timeline: [{ text: "12:00 Stop" }],
  efficiency: { prompts: 2, calls: 4, perPrompt: 2, meanContext: 900, endContext: 950, tail: 10 },
  measurement: { source: "ledger", complete: true, total: 999, tokens: { input: 1, cacheRead: 2, cacheWrite: 3, output: 4 } },
  orchestrator: { caps: {}, opened: 1 }, run: { children: [{ id: "kid", title: "Kid", status: "done", points: 1 }], open: 0, running: 0, needsYou: 0, done: 1, cancelled: 0, points: 1 },
  completion: { doneWhen: "Tests pass.", commands: ["npm test"], haiku: { model: "haiku", goal: "g", doneWhen: "d", commands: [] } },
  checks: { status: "error", run: "/x/run", error: "Acceptance check 1 failed: npm test exited with 1.", failure: { command: "npm test", exitCode: 1, lines: ["not ok 2 - subtracts"], tail: "the end" } },
  doneReview: { findings: [], other: [], explanation: "x", verdict: "not-done", prompt: "Fix the subtract test.", questions: [], file: "/x/r.md", model: "fable", effort: "medium", at: now, receipt: "r1" },
  reviewFindings: "1. Tests pass: Not met.",
  profile: { mode: "strict", snapshot: { id: "p1", name: "Docs only", revision: 1 } }, profileBlocked: REASON };
// A plan waiting for approval, with a profile that is blocked on its account (the fixture of governed-approval-webview.test.js).
const plan = { id: "plan", title: "Plan card", prompt: "p", status: "review", account: "acct", createdAt: now, updatedAt: now,
  orchestrator: { caps: {}, opened: 0 }, plan: { steps: 3, points: 12, caps: { open: 2, total: 4, depth: 2, pending: 2, watchers: 1, perWatcher: 2 } } };
const profiles = { errors: [], entries: [{ ref: "workspace:d0c5", scope: "workspace", name: "Docs only", revision: 1, blocked: { acct: REASON } }] };
// The summary each part's collapsible carries on the full card.
const SUMMARY = { prompts: "2 prompts · Second prompt", sessionDetails: "Session details", timeline: "Timeline", runReport: "Run report", subagents: "1 subagent",
  review: "Review: Not done", ruleComparison: "Previous completion-rule comparison", checkFailure: "What failed", blockedProfile: "Profile Docs only r1 · blocked" };

test("webview: a card draws no token counts, prompts or collapsibles by default, and each setting brings back its own part", { timeout: 120_000 }, async (t) => {
  if (!cdp.edgePath()) { t.skip("Microsoft Edge, Chrome or Chromium is not available on this machine; the webview check was not run."); return; }
  const url = require("node:url").pathToFileURL(path.resolve(__dirname, "compile-webview-harness.html")).href;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ab-card-parts-webview-"));
  let edge, page;
  try {
    try { edge = await cdp.launchEdge(url, scratch); } catch (e) { t.skip(`The browser could not be launched: ${e.message}`); return; }
    const target = await cdp.waitFor(async () => (await cdp.listTargets(edge.port)).find((x) => x.type === "page" && x.url.toLowerCase() === url.toLowerCase()), "the harness page");
    page = await cdp.Cdp.connect(target.webSocketDebuggerUrl);
    await cdp.waitFor(() => page.evaluate("window.__ready === true"), "board.js to finish loading in the harness");
    // cards: what the extension sends (src/extension.ts cardParts): only the parts whose setting is on. undefined: the test page's all-on stand-in.
    const draw = (cards) => page.evaluate(`window.__host(${JSON.stringify({ tasks: [full, plan], live: [], own: [], accounts: ["acct"], profiles, ...(cards ? { cards } : {}) })}); true`);
    const summaries = (id) => page.evaluate(`[...document.querySelectorAll('[data-task="${id}"] details > summary')].map((s) => s.textContent)`);
    const text = (id) => page.evaluate(`document.querySelector('[data-task="${id}"]').textContent`);
    const TOKENS = /tokens|cache read|ctx \d/;

    // Every setting off, as installed.
    await draw({});
    await cdp.waitFor(() => page.evaluate(`!!document.querySelector('[data-task="full"]') && !!document.querySelector('[data-task="plan"]')`), "both cards");
    assert.deepEqual([await summaries("full"), await summaries("plan")], [[], []], "no collapsible on either card");
    const off = await text("full");
    assert.doesNotMatch(off, TOKENS, "no token counts");
    assert.ok(!off.includes("Second prompt") && !off.includes("First answer"), "no prompts");
    // What a card needs to be acted on stays: the failure's line and its buttons, the review's buttons, the run's report, the blocked chip.
    const kept = await page.evaluate(`(() => { const c = document.querySelector('[data-task="full"]'); const chip = [...c.querySelectorAll(".chip")].find((x) => x.textContent.endsWith("blocked"));
      return { buttons: [...c.querySelectorAll("button")].map((b) => b.textContent).filter((b) => ["Open report", "Fix it", "Retry checks", "Accept prompt", "Open findings"].includes(b)),
        error: c.querySelector(".completion .error")?.textContent, chip: chip && [chip.tagName, chip.textContent, chip.title] }; })()`);
    assert.deepEqual(kept, { buttons: ["Open report", "Fix it", "Retry checks", "Accept prompt", "Open findings"], error: "Acceptance check 1 failed: npm test exited with 1.",
      chip: ["SPAN", "Profile Docs only r1 · blocked", REASON] });
    const blockedBox = `[...document.querySelectorAll('[data-task="plan"] fieldset.governed label.toggle')].find((l) => l.textContent.endsWith("blocked"))`;
    assert.equal(await page.evaluate(`${blockedBox}.title`), REASON, "a blocked profile's reason is the mouse-over of its box");

    // One setting on at a time: that part's collapsible and no other.
    for (const [part, summary] of Object.entries(SUMMARY)) {
      await draw({ [part]: true });
      assert.deepEqual(await summaries("full"), [summary], `only ${part} is drawn`);
      assert.doesNotMatch(await text("full"), TOKENS, `${part} brings no token counts`);
    }
    await draw({ planProfileReasons: true });
    assert.deepEqual([await summaries("full"), await summaries("plan")], [[], ["Why Docs only (workspace) r1 is blocked on acct"]]);
    assert.notEqual(await page.evaluate(`${blockedBox}.title`), REASON, "with the collapsible drawn the box keeps its own mouse-over");

    // Token counts alone sit straight on the card; with Session details on they sit inside it, with the Timeline and the Run report.
    await draw({ tokenCounts: true });
    assert.deepEqual(await summaries("full"), []);
    const counts = await text("full");
    assert.ok(counts.includes("999 tokens · complete session") && counts.includes("Input 1 · cache read 2 · cache write 3 · output 4") && counts.includes("2 prompts · 4 calls · 2/prompt · ctx 900 mean, 950 end · tail 10%"), counts);
    await draw({ tokenCounts: true, sessionDetails: true, timeline: true, runReport: true });
    assert.deepEqual(await summaries("full"), ["Session details", "Timeline", "Run report"]);
    assert.deepEqual(await page.evaluate(`(() => { const d = document.querySelector('[data-task="full"] > details'); return [!!d.querySelector(".measurement"), !!d.querySelector(".efficiency"), !!d.querySelector("details.timeline"), !!d.querySelector("details.report button")]; })()`),
      [true, true, true, true], "inside Session details");

    // The test page's stand-in for the suites written before the settings: a state without `cards` draws every part.
    await draw();
    assert.deepEqual(await summaries("full"), ["Profile Docs only r1 · blocked", "Session details", "Timeline", "Run report", "2 prompts · Second prompt", "1 subagent", "Previous completion-rule comparison", "What failed", "Review: Not done"]);
  } finally {
    page?.close();
    if (edge) await edge.kill();
    try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* a temp folder */ }
  }
});
