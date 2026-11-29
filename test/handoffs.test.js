// F101: the prompt row (Run a plan… and Load handoff above the prompt box), the handoff lister, and the insert message.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { listHandoffs, handoffDir, handoffPrompt, detectHandoff, handoffOfPrompt, archiveHandoffFile, writeHandoffPrompt } = require("../out/handoffs");
const cdp = require("./compile-webview-cdp");

test("A0 handoffPrompt: a marker line with the forward-slash path, a newline, then the doc's text unchanged", () => {
  const text = "# Next steps\r\n\r\n- keep `C:\\x` as is\n  trailing  \n";
  assert.equal(handoffPrompt("C:\\Users\\user\\Dev Stuff\\docs\\handoffs\\2026-11-12-next.md", text),
    "<!-- handoff: C:/Users/user/Dev Stuff/docs/handoffs/2026-11-12-next.md -->\n" + text);
  assert.equal(handoffPrompt("/home/example/repo/docs/handoffs/a.md", ""), "<!-- handoff: /home/example/repo/docs/handoffs/a.md -->\n");
});

test("A1 listHandoffs: the .md files in docs/handoffs/, newest first, without README.md", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ab-handoffs-"));
  try {
    const dir = handoffDir(repo);
    assert.deepEqual(listHandoffs(dir), [], "a missing folder lists nothing");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "README.md"), "# Handoff docs\n");
    fs.writeFileSync(path.join(dir, "older.md"), "old\n");
    fs.writeFileSync(path.join(dir, "notes.txt"), "not markdown\n");
    fs.mkdirSync(path.join(dir, "sub.md"));
    fs.writeFileSync(path.join(dir, "newer.md"), "new\n");
    const t = Date.now() / 1000;
    fs.utimesSync(path.join(dir, "older.md"), t - 100, t - 100);
    fs.utimesSync(path.join(dir, "newer.md"), t, t);
    const listed = listHandoffs(dir);
    assert.deepEqual(listed.map((h) => h.name), ["newer.md", "older.md"]);
    assert.equal(listed[0].file, path.join(dir, "newer.md"), "the absolute path");
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

test("A1b listHandoffs (F129): newest by the date the name starts with, then by file time; an undated name counts its file time's day", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ab-handoffs-dated-"));
  try {
    const dir = handoffDir(repo);
    fs.mkdirSync(dir, { recursive: true });
    const day = (s) => new Date(`${s}T12:00:00`).getTime() / 1000; // local noon, so the local day is the one named
    const files = { // name: file time
      "2026-11-27-new.md": day("2026-11-20"), // git re-dated it to an older time: the name wins
      "2026-11-23-old.md": day("2026-11-26"), // re-dated newer by a sweep: still listed by its name's date
      "2026-11-25-b.md": day("2026-11-25") + 60, "2026-11-25-a.md": day("2026-11-25"), // same date: the newer file time first
      "2026-11-25-same.md": day("2026-11-25"), // same date and time: by name
      "notes.md": day("2026-11-24"), // undated: its file time's day
      "zz-undated.md": day("2026-11-28"), // undated and newest of all
    };
    for (const [name, t] of Object.entries(files)) { fs.writeFileSync(path.join(dir, name), `${name}\n`); fs.utimesSync(path.join(dir, name), t, t); }
    assert.deepEqual(listHandoffs(dir).map((h) => h.name),
      ["zz-undated.md", "2026-11-27-new.md", "2026-11-25-b.md", "2026-11-25-a.md", "2026-11-25-same.md", "notes.md", "2026-11-23-old.md"]);
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

test("A6 handoffOfPrompt (F129): the marker line Load handoff writes, or the last Full handoff line a refined prompt ends with", () => {
  const p = "c:/Users/me/Dev Stuff/docs/handoffs/2026-11-27-next.md";
  assert.equal(handoffOfPrompt(`\n${handoffPrompt(p, "# Handoff: next\n\nDone when (added by Entomatical)\nGoal: x")}`), p, "a marker prompt, with the board's Done when after it");
  const refined = `Goal: ship it.\n\nNext steps: 1. Re-check.\n\nFull handoff: ${p}\r\n\nDone when (added by Entomatical)\nGoal: ship it.`;
  assert.equal(handoffOfPrompt(refined), p, "a refined prompt: the Full handoff line, even with Done when appended");
  assert.equal(handoffOfPrompt(`Full handoff: /a/docs/handoffs/old.md\nmore\nFull handoff: ${p}`), p, "the last such line");
  assert.equal(handoffOfPrompt("Fix the flaky test.\nIt ends with `Full handoff: <path>` in prose."), undefined, "a line that only mentions it");
  assert.equal(handoffOfPrompt(`Please read:\n${handoffPrompt(p, "x")}`), undefined, "a marker after other text");
  assert.equal(handoffOfPrompt(""), undefined);
});

test("A7 archiveHandoffFile (F129): a doc directly in docs/handoffs moves to archive/ with a dated line and is committed on main; anything else is left alone", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ab-handoff-archive-"));
  const sh = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  try {
    sh("init", "-q", "-b", "main"); sh("config", "user.email", "t@t"); sh("config", "user.name", "t"); sh("config", "core.autocrlf", "false");
    const dir = handoffDir(repo), file = path.join(dir, "2026-11-27-next.md");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, "# Handoff: next\n\n2026-11-27 · status: not started\n\n## Goal\nShip it.\n");
    fs.writeFileSync(path.join(dir, "README.md"), "# Handoff docs\n");
    sh("add", "."); sh("commit", "-qm", "init");
    const card = { id: "ac713e", title: "Finish  the\nworkflow" }, now = new Date(2026, 10, 27, 15, 4, 5);
    // A marker path names the doc with forward slashes (and on Windows a lower-case drive letter).
    const marker = handoffOfPrompt(handoffPrompt(process.platform === "win32" ? file.replace(/^[A-Z]:/, (d) => d.toLowerCase()) : file, "# Handoff: next\n"));
    const r = archiveHandoffFile(repo, marker, card, now);
    assert.equal(r.to, "docs/handoffs/archive/2026-11-27-next.md");
    assert.match(r.committed, /^[0-9a-f]{7,}$/);
    assert.equal(fs.existsSync(file), false, "moved out of the folder Load handoff lists");
    assert.equal(fs.readFileSync(path.join(dir, "archive", "2026-11-27-next.md"), "utf8"),
      "# Handoff: next\n\n**Archived 27 November 2026 by Entomatical: card ac713e (Finish the workflow), started from this handoff, is Done.**\n\n2026-11-27 · status: not started\n\n## Goal\nShip it.\n");
    assert.deepEqual(listHandoffs(dir), [], "Load handoff no longer lists it");
    assert.equal(sh("status", "--porcelain"), "", "the move is committed");
    assert.match(sh("log", "-1", "--format=%s"), /^Archive handoff docs\/handoffs\/2026-11-27-next\.md \(card ac713e\)$/);
    assert.deepEqual(sh("show", "--name-only", "--no-renames", "--format=", "HEAD").split("\n").sort(), ["docs/handoffs/2026-11-27-next.md", "docs/handoffs/archive/2026-11-27-next.md"], "only the old and new paths");
    // Already moved (by hand, or by another card started from the same doc): nothing happens.
    const head = sh("rev-parse", "HEAD");
    assert.equal(archiveHandoffFile(repo, file, card, now), undefined);
    // Outside the folder: in archive/, in a sub-folder, elsewhere in the repo, README.md, a relative path.
    for (const p of [path.join(dir, "archive", "2026-11-27-next.md"), path.join(repo, "docs", "plans", "x.md"), path.join(dir, "README.md"), "docs/handoffs/2026-11-27-next.md"]) {
      if (p.endsWith("x.md")) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, "x\n"); }
      assert.equal(archiveHandoffFile(repo, p, card, now), undefined, p);
    }
    assert.equal(sh("rev-parse", "HEAD"), head, "nothing was committed for them");
    assert.ok(fs.existsSync(path.join(dir, "README.md")) && fs.existsSync(path.join(repo, "docs", "plans", "x.md")), "nothing was moved");
    // A name taken in archive/ gets a stamp; an untracked doc (CRLF, no title) is committed under its new path only.
    fs.writeFileSync(file, "Goal: again.\r\nShip.\r\n");
    const again = archiveHandoffFile(repo, file, card, now);
    assert.equal(again.to, `docs/handoffs/archive/2026-11-27-next-${now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)}.md`);
    assert.match(again.committed, /^[0-9a-f]{7,}$/);
    assert.equal(fs.readFileSync(path.join(repo, again.to), "utf8"), "**Archived 27 November 2026 by Entomatical: card ac713e (Finish the workflow), started from this handoff, is Done.**\r\n\r\nGoal: again.\r\nShip.\r\n");
    // Not on main: moved and left uncommitted, with why.
    sh("checkout", "-q", "-b", "side");
    fs.writeFileSync(path.join(dir, "2026-11-28-side.md"), "# Side\n");
    const side = archiveHandoffFile(repo, path.join(dir, "2026-11-28-side.md"), card, now);
    assert.deepEqual([side.to, side.committed, side.skipped], ["docs/handoffs/archive/2026-11-28-side.md", undefined, "the main checkout is on side, not main"]);
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

test("A8 writeHandoffPrompt (F129): Write handoff's follow-up names the guide and the main checkout's folder, with forward slashes", () => {
  const text = writeHandoffPrompt("C:\\Users\\me\\.entomatical\\HANDOFF-GUIDE.md", "C:\\Users\\me\\Dev Stuff\\repo\\docs\\handoffs", new Date(2026, 10, 27));
  assert.match(text, /Follow the guide at C:\/Users\/me\/\.entomatical\/HANDOFF-GUIDE\.md: /);
  assert.match(text, /Save it as C:\/Users\/me\/Dev Stuff\/repo\/docs\/handoffs\/2026-11-27-<short-kebab-name>\.md: that folder is in the main checkout/);
  assert.match(text, /Do not start the work it describes\./);
});

test("A2 webview: the prompt row holds Run a plan… and Load handoff, no title box, and insertPrompt fills the prompt without starting a task", { timeout: 60_000 }, async (t) => {
  if (!cdp.edgePath()) return t.skip("Microsoft Edge, Chrome or Chromium is unavailable");
  const url = require("node:url").pathToFileURL(path.resolve(__dirname, "compile-webview-harness.html")).href;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ab-handoff-view-"));
  let edge, page;
  try {
    edge = await cdp.launchEdge(url, scratch);
    const target = await cdp.waitFor(async () => (await cdp.listTargets(edge.port)).find((x) => x.type === "page" && x.url.toLowerCase() === url.toLowerCase()), "the harness page");
    page = await cdp.Cdp.connect(target.webSocketDebuggerUrl);
    await cdp.waitFor(() => page.evaluate("window.__ready === true"), "the board");
    const layout = await page.evaluate(`(() => { const p = document.querySelector('textarea[placeholder="Task prompt"]');
      const row = document.querySelector('.form .prompt-row'); const wrap = p.closest('.form > *');
      return { titleBox: !!document.querySelector('input[placeholder="Title (optional)"]'), buttons: row ? [...row.querySelectorAll('button')].map((b) => b.textContent) : null,
        above: !!row && row.nextElementSibling === wrap,
        elsewhere: [...document.querySelectorAll('button')].filter((b) => b.textContent === "Run a plan…" && !row.contains(b)).length }; })()`);
    assert.deepEqual(layout, { titleBox: false, buttons: ["Run a plan…", "Load handoff"], above: true, elsewhere: 0 });
    // Load handoff asks the host; it starts nothing itself.
    await page.evaluate(`window.__posted.length = 0; [...document.querySelectorAll('.prompt-row button')].find((b) => b.textContent === "Load handoff").click(); true`);
    assert.deepEqual(await page.evaluate("window.__posted"), [{ type: "loadHandoff" }]);
    const file = path.join(scratch, "docs", "handoffs", "2026-11-12-next.md");
    const insert = handoffPrompt(file, "# Next\n\nDo the thing.\n");
    await page.evaluate(`document.querySelector('textarea[placeholder="Task prompt"]').value = "old draft"; window.__posted.length = 0; window.__host({ insertPrompt: ${JSON.stringify(insert)} }); true`);
    const after = await page.evaluate(`(() => { const p = document.querySelector('textarea[placeholder="Task prompt"]');
      return { value: p.value, focused: document.activeElement === p, saved: window.__state && window.__state.prompt, posted: window.__posted }; })()`);
    assert.deepEqual(after, { value: insert, focused: true, saved: insert, posted: [] }, "the doc's text replaces the box and is saved; no create was posted");
    // A title that comes back with a refused create is not lost: the next Add task sends it.
    await page.evaluate(`window.__host({ failed: { type: "create", title: "Kept title", prompt: "Do it" } }); window.__posted.length = 0; addTask(); true`);
    const create = await page.evaluate(`window.__posted.find((m) => m.type === "create")`);
    assert.equal(create.title, "Kept title");
    assert.equal(create.prompt, "Do it");
  } finally {
    page?.close();
    if (edge) await edge.kill();
    try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* Edge may still hold a file */ }
  }
});

// Refine draft's handoff mode (plan 70d079 step 4): the host's detection, before the helper runs.
test("A3 detectHandoff: the marker line Load handoff writes, after blank lines; the rest of the box is the handoff as edited; no file is read", () => {
  const read = () => { throw new Error("the marker case reads no file"); };
  const h = detectHandoff("\n  \r\n<!-- handoff: C:/Users/user/Dev Stuff/docs/handoffs/2026-11-12-next.md -->\r\n# Goal\nDo X (edited)\n", read);
  assert.deepEqual(h, { path: "C:/Users/user/Dev Stuff/docs/handoffs/2026-11-12-next.md", name: "2026-11-12-next.md", text: "# Goal\nDo X (edited)\n",
    draft: "<!-- handoff: C:/Users/user/Dev Stuff/docs/handoffs/2026-11-12-next.md -->\n# Goal\nDo X (edited)\n" });
  const loaded = handoffPrompt("/home/example/repo/docs/handoffs/a.md", "# A\n");
  assert.deepEqual(detectHandoff(loaded, read), { path: "/home/example/repo/docs/handoffs/a.md", name: "a.md", text: "# A\n", draft: loaded }, "what Load handoff writes round-trips");
  assert.equal(detectHandoff("<!-- handoff: /x/docs/handoffs/a.md -->", read).text, "", "a marker alone is a handoff with empty text (generateText refuses it)");
});

test("A4 detectHandoff: a bare absolute path to an existing .md in docs/handoffs is read; anything else is an ordinary draft", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ab-detect-"));
  try {
    const dir = handoffDir(repo), file = path.join(dir, "next.md"), text = "# Next\r\n\r\nDo the thing.\n";
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, text);
    const want = { path: file.replace(/\\/g, "/"), name: "next.md", text, draft: handoffPrompt(file, text) };
    assert.deepEqual(detectHandoff(`  ${file}\n`), want, "the bare path, with surrounding spaces");
    assert.deepEqual(detectHandoff(`"${file}"`), want, "a quoted path (Copy as path)");
    // Missing file, wrong folder, relative path, a path with more text, a plain draft, a marker that is not the first non-blank line.
    assert.equal(detectHandoff(path.join(dir, "missing.md")), undefined, "a missing file is an ordinary draft");
    fs.mkdirSync(path.join(repo, "docs", "plans"), { recursive: true });
    const elsewhere = path.join(repo, "docs", "plans", "next.md"); fs.writeFileSync(elsewhere, text);
    assert.equal(detectHandoff(elsewhere), undefined, "outside docs/handoffs");
    assert.equal(detectHandoff(path.join("docs", "handoffs", "next.md")), undefined, "a relative path");
    assert.equal(detectHandoff(`${file}\nand refine it`), undefined, "a path with more text");
    fs.mkdirSync(path.join(dir, "folder.md"));
    assert.equal(detectHandoff(path.join(dir, "folder.md")), undefined, "a folder named .md");
    assert.equal(detectHandoff("Fix the flaky test in test/voice.test.js."), undefined, "a plain draft");
    assert.equal(detectHandoff(`Please read this:\n${handoffPrompt(file, text)}`), undefined, "the marker after other text");
    assert.equal(detectHandoff(""), undefined);
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

test("A5 webview: Refine draft says when the host found a handoff, while it runs and with the result", { timeout: 60_000 }, async (t) => {
  if (!cdp.edgePath()) return t.skip("Microsoft Edge, Chrome or Chromium is unavailable");
  const url = require("node:url").pathToFileURL(path.resolve(__dirname, "compile-webview-harness.html")).href;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ab-handoff-refine-"));
  let edge, page;
  try {
    edge = await cdp.launchEdge(url, scratch);
    const target = await cdp.waitFor(async () => (await cdp.listTargets(edge.port)).find((x) => x.type === "page" && x.url.toLowerCase() === url.toLowerCase()), "the harness page");
    page = await cdp.Cdp.connect(target.webSocketDebuggerUrl);
    await cdp.waitFor(() => page.evaluate("window.__ready === true"), "the board");
    const text = () => page.evaluate(`document.querySelector('[data-refine-target="new"]').textContent`);
    await page.evaluate(`refinements.set("new", { requestId: "r1", original: "<!-- handoff: /x/docs/handoffs/next.md -->\\n# Next", pending: true }); refreshRefinement("new"); true`);
    assert.doesNotMatch(await text(), /Handoff detected/, "nothing is said before the host decides");
    await page.evaluate(`window.__host({ refinementMode: { requestId: "other", target: "new", handoff: "wrong.md" } }); true`);
    assert.doesNotMatch(await text(), /Handoff detected/, "another request's mode is ignored");
    await page.evaluate(`window.__host({ refinementMode: { requestId: "r1", target: "new", handoff: "next.md" } }); true`);
    assert.match(await text(), /Handoff detected: writing a task prompt from next\.md\./);
    await page.evaluate(`window.__host({ refinement: { requestId: "r1", target: "new", kind: "revision", revision: "Goal: do it.\\n\\nFull handoff: /x/docs/handoffs/next.md", questions: [], assumptions: [], model: "m", handoff: "next.md" } }); true`);
    const done = await text();
    assert.match(done, /Handoff mode: a task prompt for a new session, written from next\.md\. Apply replaces the handoff in the box\./);
    assert.doesNotMatch(done, /Handoff detected/);
  } finally {
    page?.close();
    if (edge) await edge.kill();
    try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* Edge may still hold a file */ }
  }
});
