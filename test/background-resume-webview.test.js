// The real media/board.js in headless Edge/Chrome: a card whose session is a live, idle Claude Code background session shows
// Resume in place of Focus (F41). Live check, 26 November 2026 (card 562927): such a card showed Open, Review and More, so the
// Resume that ends the session and continues it on the board could not be pressed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cdp = require("./compile-webview-cdp");

const now = new Date().toISOString();
const found = (id, more) => ({ id, title: `Card ${id}`, prompt: "p", status: "review", adopted: true, sessionId: `s-${id}`, worktree: `/wt/${id}`, createdAt: now, updatedAt: now, ...more });
const editor = { adopted: false, provider: "codex", codexEditor: true };
const cards = [
  found("idle", { idleBackground: true }), // the host says so (Board.idleBackground)
  found("busy", { status: "running" }), // a background session at work, or any other live found session: no flag
  found("going", { idleBackground: true, resuming: true }), // Resume was pressed: the session is being ended
  found("panel", { provider: "antigravity", providerPanel: { name: "Antigravity", drives: true } }),
  found("editor", editor),
  found("live-editor", editor),
  found("resuming-editor", { ...editor, interrupted: true, resuming: true }),
  found("starting", { ...editor, status: "running" }),
  found("terminal", { adopted: false, provider: "codex" }),
];

test("webview: Focus and Resume are adjacent on a Codex editor in Review and send distinct actions", { timeout: 60_000 }, async (t) => {
  if (!cdp.edgePath()) { t.skip("Microsoft Edge, Chrome or Chromium is not available on this machine; the webview check was not run."); return; }
  const url = require("node:url").pathToFileURL(path.resolve(__dirname, "compile-webview-harness.html")).href;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ab-background-resume-webview-"));
  let edge, page;
  try {
    try { edge = await cdp.launchEdge(url, scratch); } catch (e) { t.skip(`The browser could not be launched: ${e.message}`); return; }
    const target = await cdp.waitFor(async () => (await cdp.listTargets(edge.port)).find((x) => x.type === "page" && x.url.toLowerCase() === url.toLowerCase()), "the harness page");
    page = await cdp.Cdp.connect(target.webSocketDebuggerUrl);
    await cdp.waitFor(() => page.evaluate("window.__ready === true"), "board.js to finish loading in the harness");
    await page.evaluate(`window.__host(${JSON.stringify({ tasks: cards, live: ["idle", "busy", "going", "live-editor", "starting"], own: ["starting"], firstTurn: ["starting"], accounts: ["acct"] })}); true`);
    const buttons = (id) => `[...document.querySelectorAll('.card[data-task="${id}"] button')].map((b) => b.textContent + (b.disabled ? " (off)" : "")).filter((x) => ["Focus", "Resume", "Resuming… (off)", "Stop"].includes(x))`;
    await cdp.waitFor(() => page.evaluate(`document.querySelectorAll('.card[data-task]').length === ${cards.length}`), "the fixture cards");
    assert.deepEqual(await page.evaluate(`[${cards.map((c) => buttons(c.id)).join(",")}]`), [
      ["Resume"], ["Focus"], ["Resuming… (off)"], ["Focus"],
      ["Focus", "Resume"], ["Focus", "Resume"], ["Focus", "Resuming… (off)"], ["Stop"], ["Resume"],
    ]);
    for (const id of ["editor", "live-editor"]) {
      assert.equal(await page.evaluate(`[...document.querySelectorAll('.card[data-task="${id}"] button')].find(b => b.textContent === "Focus").nextElementSibling.textContent`), "Resume");
    }
    const click = (id, label) => page.evaluate(`[...document.querySelectorAll('.card[data-task="${id}"] button')].find((b) => b.textContent === "${label}").click(); true`);
    await page.evaluate("window.__posted.length = 0");
    await click("busy", "Focus");
    await click("panel", "Focus");
    await click("idle", "Resume");
    await click("editor", "Focus");
    await click("editor", "Resume");
    assert.deepEqual(await page.evaluate("window.__posted"), [
      { type: "open", id: "busy" }, { type: "open", id: "panel" }, { type: "resume", id: "idle" },
      { type: "open", id: "editor" }, { type: "resume", id: "editor" },
    ]);
  } finally {
    page?.close();
    if (edge) await edge.kill();
    try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* a temp folder */ }
  }
});
