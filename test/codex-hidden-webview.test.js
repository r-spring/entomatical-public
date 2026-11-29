// Codex's hidden models on the board (28 November 2026: "list the hidden ones too"; F123): the new-task model menu and the
// right-click picks (F102) list them after the visible ones, each marked " · hidden". Fixture ids only; no CLI runs.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cdp = require("./compile-webview-cdp");

test("Codex's hidden models are listed last in the Codex model menus, each marked hidden", { timeout: 60_000 }, async (t) => {
  if (!cdp.edgePath()) return t.skip("Microsoft Edge, Chrome or Chromium is unavailable");
  const url = require("node:url").pathToFileURL(path.resolve(__dirname, "compile-webview-harness.html")).href;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ab-codex-hidden-"));
  let edge, page;
  try {
    edge = await cdp.launchEdge(url, scratch);
    const target = await cdp.waitFor(async () => (await cdp.listTargets(edge.port)).find((x) => x.type === "page" && x.url.toLowerCase() === url.toLowerCase()), "the harness page");
    page = await cdp.Cdp.connect(target.webSocketDebuggerUrl);
    await cdp.waitFor(() => page.evaluate("window.__ready === true"), "the board");
    // As the host sends it (src/extension.ts): discovery puts the hidden rows last; short names name visible ids only.
    const codex = { accounts: ["Codex · t@t"], models: [
      { model: "gpt-6.2-sol", label: "Sol 6.2", efforts: ["low", "high"], isDefault: true },
      { model: "gpt-6.2-astra", label: "Astra 6.2", efforts: ["medium", "ultra"] },
      { model: "gpt-9-sol", label: "Sol 9", efforts: ["low", "max"], hidden: true },
      { model: "gpt-reserve", label: "gpt-reserve", efforts: ["low", "medium", "high", "xhigh", "max"], hidden: true }],
      short: [{ name: "sol", id: "gpt-6.2-sol", label: "Sol 6.2" }, { name: "astra", id: "gpt-6.2-astra", label: "Astra 6.2" }] };
    const state = { tasks: [], live: [], own: [], accounts: ["Codex · t@t"], activeAccount: "Codex · t@t", codex, defaultModels: { "Codex · t@t": "Sol 6.2" } };
    await page.evaluate(`window.__host(${JSON.stringify(state)}); true`);
    await page.evaluate(`(() => { const a = document.querySelector('[aria-label="Account for new task"]'); a.value = "Codex · t@t"; a.dispatchEvent(new Event('change')); })()`);
    const options = (label) => page.evaluate(`[...document.querySelector('select[aria-label="${label}"]').options].map(o => [o.value, o.textContent])`);
    assert.deepEqual(await options("Model for new task"), [["", "Default: Sol 6.2"], ["gpt-6.2-sol", "Sol 6.2 (gpt-6.2-sol)"], ["gpt-6.2-astra", "Astra 6.2 (gpt-6.2-astra)"],
      ["gpt-9-sol", "Sol 9 (gpt-9-sol) · hidden"], ["gpt-reserve", "gpt-reserve · hidden"]]);
    // A hidden model picked on the form: its own effort levels.
    await page.evaluate(`(() => { const m = document.querySelector('select[aria-label="Model for new task"]'); m.value = "gpt-reserve"; m.dispatchEvent(new Event('change')); })()`);
    assert.deepEqual((await options("Effort for new task")).map(([v]) => v), ["", "low", "medium", "high", "xhigh", "max"]);
    // The right-click picks (F102) list the same, the hidden ones last and marked.
    assert.deepEqual(await page.evaluate(`pickModels("codex", "Codex · t@t")`),
      [["gpt-6.2-sol", "Sol 6.2"], ["gpt-6.2-astra", "Astra 6.2"], ["gpt-9-sol", "Sol 9 · hidden"], ["gpt-reserve", "gpt-reserve · hidden"]]);
  } finally {
    page?.close();
    if (edge) await edge.kill();
    try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* browser may still hold the directory */ }
  }
});
