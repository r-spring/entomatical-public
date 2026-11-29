// The board's "refine" message handler in src/extension.ts, run end to end against fake modules (the same isolated loading as
// extension-create.test.js). The account lookup is the real Board.prototype.configDirOf; only the model call is replaced.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
// board.js imports "vscode"; load it once with a bare stand-in (configDirOf touches none of it), then restore the loader.
const load = Module._load;
Module._load = function (request, ...rest) { return request === "vscode" ? {} : load.call(this, request, ...rest); };
const { Board } = require("../out/board");
const doneReview = require("../out/done-review"); // imports Board as a type only; loaded here beside it
Module._load = load;
const textActions = require("../out/text-actions");

const CLAUDE = { name: "me@example.test", configDir: "/fake/claude-me" };
const CODEX = { name: "Codex · me@example.test", provider: "codex" };

const { helperTabStub } = require("./helper-tab-stub");

/** extra.modules replaces or adds modules; extra.board adds to the board (the F102 pick tests below). */
function fixture(generate, extra = {}) {
  const calls = [], messages = [], stub = helperTabStub(), tabs = stub.tabs;
  const forbid = () => { throw new Error("This test must not launch a process."); };
  const disposable = { dispose() {} };
  const vscode = {
    Uri: { joinPath: (base, ...parts) => ({ path: [base.path, ...parts].join("/") }) },
    workspace: { onDidChangeConfiguration: () => disposable, getConfiguration: () => ({ get: (key, fallback) => (extra.settings && key in extra.settings ? extra.settings[key] : fallback) }) },
    window: { showErrorMessage: forbid, showWarningMessage: forbid, showInformationMessage: forbid, withProgress: (options, run) => run({ report() {} }), ...extra.window },
    ProgressLocation: { Notification: 15 },
  };
  const modules = {
    vscode,
    child_process: { execFile: forbid, execFileSync: forbid, spawn: forbid },
    "./board": { accounts: () => [CLAUDE, CODEX] },
    "./accounts": { accountRows: () => [], activeConfigDir: () => "", onAccountsChanged: () => disposable },
    "./codex": { codexAccounts: () => [CODEX], codexBinary: () => "/fake/codex", codexTextPath: () => "/fake/codex", codexModels: () => [{ model: "gpt-a", efforts: ["medium"] }, { model: "gpt-6-astra", efforts: ["high", "max", "ultra"] }] },
    "./sessions": { DEFAULT_DIR: "/fake/home/.claude", otherAccountDirs: dir => [`other-than:${dir}`] },
    "./refine-context": { ...require("../out/refine-context"), refinementContext: (...a) => `context of ${a[0]}, ${a.length} args` },
    "./jobs": { projectInventory: () => undefined }, // no repository here: the advisory lint makes no existence checks
    "./prompt-lint": require("../out/prompt-lint"),
    "./text-actions": { helperPolicy: textActions.helperPolicy, generateText: async (...args) => {
      calls.push({ configDir: args[3], model: args[4], effort: args[7], codexPath: args[8], fallbacks: args[9], context: args[10], executor: args[12],
        ...(args[13] ? { draft: args[2], handoff: args[13] } : {}) });
      if (generate) return generate(...args);
      return { value: { kind: "unchanged", revision: "", questions: [], assumptions: [] }, model: args[4] };
    } },
    "./helper-tab": stub.module,
    "./action-picks": require("../out/action-picks"),
    "./handoffs": require("../out/handoffs"), // Refine draft's handoff detection (plan 70d079 step 4)
    ...extra.modules,
  };
  const filename = require.resolve("../out/extension.js");
  const extension = new Module(filename, module);
  extension.filename = filename;
  extension.require = name => {
    if (name in modules) return modules[name];
    if (name === "./obsidian-board") return { obsidianSnapshot: () => undefined, contextSource: () => "asana" };
    if (name === "./error-log") return require("../out/error-log.js"); // F103: the Review and Finish error log, in the board's folder
    if (name === "./cardTerminal") return require(path.join(path.dirname(filename), name));
    if (name === "./profiles") return require("../out/profiles.js"); // pure: capability profiles (phase 2)
    if (name.startsWith("./")) return {};
    return require(name);
  };
  extension._compile(fs.readFileSync(filename, "utf8") + "\nmodule.exports.BoardViewForTest = BoardView;\n", filename);
  // A board with only what refine touches; configDirOf is the production method over this account list.
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "refine-board-"));
  const board = { repo: "/fake/repo", tasks: [{ title: "Other work", status: "running" }], dir, get: () => undefined, onChange: () => disposable, accountList: () => [CLAUDE, CODEX], configDirOf: Board.prototype.configDirOf, ...extra.board };
  const view = new extension.exports.BoardViewForTest({ path: "/ext" }, board);
  function attach() {
    let receive; const disposers = [];
    view.resolveWebviewView({
      webview: { cspSource: "csp", asWebviewUri: uri => uri.path, postMessage: async m => { messages.push(m); },
        onDidReceiveMessage: cb => { receive = cb; return disposable; } },
      onDidDispose: cb => { disposers.push(cb); return disposable; },
    });
    return { send: m => receive(m), dispose: () => disposers.splice(0).forEach(d => d()) };
  }
  const first = attach();
  return { send: first.send, attach, calls, messages, tabs, dir, deactivate: () => extension.exports.deactivate(),
    close() { first.dispose(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test("disposing each board attachment releases the owner registered for its draft helpers", async (t) => {
  const f = fixture();
  t.after(() => f.close());
  for (let i = 0; i < 8; i++) {
    const board = f.attach();
    try {
      await board.send({ type: "refine", requestId: `r${i}`, draft: "Fix the bug", account: CLAUDE.name });
      const tab = f.tabs.at(-1);
      assert.equal(tab.key, `${tab.boardKey}:new:refine`);
      assert.equal(tab.events.at(-1)[0], "finish");
    } finally { board.dispose(); }
    assert.deepEqual(f.tabs.at(-1), { released: f.tabs.at(-2).boardKey });
  }
  assert.equal(new Set(f.tabs.filter(tab => tab.key).map(tab => tab.boardKey)).size, 8);
});

// Since 4 November 2026 (the user, Q2) Refine ignores the task's model and effort: the newest Astra at its highest effort on Codex, Fable at max on Claude.
test("Refine draft on a Codex account runs on Codex, on the newest Astra at its highest effort", async () => {
  const f = fixture();
  try {
    await f.send({ type: "refine", requestId: "r1", draft: "Fix the bug", account: CODEX.name, model: "gpt-a", effort: "medium" });
    const reply = f.messages.find(m => m.refinement)?.refinement;
    assert.equal(reply.error, undefined, reply.error);
    assert.equal(reply.kind, "unchanged");
    assert.deepEqual(f.calls.map(({ executor, ...c }) => c), [{ configDir: "", model: "gpt-6-astra", effort: "ultra", codexPath: "/fake/codex", fallbacks: [], context: "context of /fake/repo, 1 args" }]);
    assert.match(f.calls[0].executor, /^A new Codex CLI session \(gpt-a\)/, "Refine is told who receives the result");
  } finally { f.close(); }
});

test("UI-H04: a fresh view attributes an applied Refine revision using the finished host receipt", async (t) => {
  const revision = "Verify the fixture.", requestId = "saved-refine";
  let receipt;
  const first = fixture(async (dir, purpose) => {
    assert.equal(purpose, "refine");
    receipt = path.join(dir, "refine-receipt.json");
    fs.writeFileSync(receipt, JSON.stringify({ kind: "refine", receiptStatus: "done", outcome: "revision" }));
    return { value: { kind: "revision", revision, questions: [], assumptions: [] }, model: "fable", receipt };
  });
  t.after(first.close);
  await first.send({ type: "refine", requestId, id: "card", draft: "Check it.", account: CLAUDE.name });
  assert.equal(first.messages.find((m) => m.refinement).refinement.revision, revision);
  const dir = path.dirname(path.dirname(path.dirname(receipt)));
  const task = { id: "card", title: "Fixture", status: "running" };
  const restored = fixture(undefined, { board: { dir, get: () => task, async send() {} }, modules: { "./compile": require("../out/compile") } });
  t.after(restored.close);
  const send = { type: "send", id: task.id, text: revision, helpers: [{ requestId, kind: "refine", edited: false, receipt: "untrusted" }] };
  await restored.send(send);
  fs.writeFileSync(receipt, JSON.stringify({ kind: "refine", receiptStatus: "failed" }));
  await restored.send(send);
  const rows = fs.readFileSync(path.join(dir, "provenance.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(rows.map((r) => [r.source, r.helpers[0].receipt]), [["refine", path.relative(dir, receipt)], ["unknown", null]]);
});

test("Refine draft in handoff mode: a marker draft or a bare docs/handoffs path reaches generateText as a handoff, and the board and tab say so", async () => {
  const repo = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "ab-refine-handoff-"));
  const f = fixture((...args) => ({ value: { kind: "revision", revision: `Goal: x.\n\nFull handoff: ${args[13]?.path}`, questions: [], assumptions: [] }, model: "fable" }));
  try {
    const dir = path.join(repo, "docs", "handoffs"), file = path.join(dir, "next.md");
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, "# Next\nShip it.\n");
    const marker = `<!-- handoff: ${file.replace(/\\/g, "/")} -->\n# Next (edited)\n`;
    await f.send({ type: "refine", requestId: "h1", draft: marker, account: CLAUDE.name });
    await f.send({ type: "refine", requestId: "h2", draft: ` ${file} `, account: CLAUDE.name });
    await f.send({ type: "refine", requestId: "h3", draft: path.join(dir, "missing.md"), account: CLAUDE.name });
    const p = file.replace(/\\/g, "/");
    assert.deepEqual(f.calls.map((c) => c.handoff), [{ path: p, text: "# Next (edited)\n" }, { path: p, text: "# Next\nShip it.\n" }, undefined]);
    assert.equal(f.calls[1].draft, `<!-- handoff: ${p} -->\n# Next\nShip it.\n`, "a bare path is read and sent with its marker line");
    assert.deepEqual(f.messages.filter((m) => m.refinementMode).map((m) => m.refinementMode), [
      { requestId: "h1", target: "new", handoff: "next.md" }, { requestId: "h2", target: "new", handoff: "next.md" }], "no mode message for an ordinary draft");
    const replies = f.messages.filter((m) => m.refinement).map((m) => m.refinement);
    assert.deepEqual(replies.map((r) => [r.requestId, r.handoff, r.original]), [["h1", "next.md", marker], ["h2", "next.md", ` ${file} `], ["h3", undefined, path.join(dir, "missing.md")]],
      "the original is the box's text, so Apply's check still holds");
    const logged = (i) => f.tabs[i].events.filter((e) => e[0] === "output").map((e) => e[3]);
    assert.ok(logged(0).includes(`Handoff detected: writing a task prompt from next.md (${p}).`), "the Refine tab says so");
    assert.ok(!logged(2).some((l) => /Handoff/.test(l)), "not for an ordinary draft");
    assert.ok(f.tabs[0].events.find((e) => e[0] === "finish")[1].notes.includes(`Task prompt for a new session, from the handoff ${p}.`));
  } finally { f.close(); fs.rmSync(repo, { recursive: true, force: true }); }
});

test("Refine draft on a Claude account runs on Fable at max in that account's folder, with the other accounts as fallbacks", async () => {
  const f = fixture();
  try {
    await f.send({ type: "refine", requestId: "r2", draft: "Fix the bug", account: CLAUDE.name, model: "sonnet", effort: "high" });
    const reply = f.messages.find(m => m.refinement)?.refinement;
    assert.equal(reply.error, undefined, reply.error);
    assert.deepEqual(f.calls.map(({ executor, ...c }) => c), [{ configDir: CLAUDE.configDir, model: "fable", effort: "max", codexPath: undefined, fallbacks: [`other-than:${CLAUDE.configDir}`], context: "context of /fake/repo, 1 args" }]);
  } finally { f.close(); }
});

test("Refine draft opens its tab, streams the run into it, and still posts the result to the board's draft box", async () => {
  const f = fixture(async (...args) => {
    args[11].prompt("THE PACKET"); args[11].line("Claude sonnet started."); args[11].line("Let me think", "thinking"); args[11].line('{"kind"', "answer");
    return { value: { kind: "revision", revision: "Goal: x", questions: [], assumptions: ["A"] }, model: "claude-sonnet-5-5" };
  });
  try {
    await f.send({ type: "refine", requestId: "r3", draft: "Fix the bug", account: CLAUDE.name, model: "sonnet", effort: "high" });
    const tab = f.tabs[0];
    assert.equal(tab.key, "1:new:refine");
    assert.equal(tab.run.title, "Refine draft");
    assert.equal(tab.run.kind, "refine");
    assert.equal(tab.run.draft, "Fix the bug");
    assert.equal(tab.run.detail, `fable · max effort · ${CLAUDE.name}`);
    assert.deepEqual(tab.events.slice(0, 6), [["output", "", "log", "Model: maximum policy: Claude Fable at max effort."], ["output", "", "log", "Project context gathered (29 characters)."], ["prompt", "THE PACKET"],
      ["output", "", "log", "Claude sonnet started."], ["output", "", "thinking", "Let me think"], ["output", "", "answer", '{"kind"']]);
    assert.deepEqual(tab.events.at(-1), ["finish", { text: "Goal: x", notes: ["Assumption: A", "The result is also on the board under the new-task box: apply it, or answer the questions, there."] }, "claude-sonnet-5-5"]);
    const reply = f.messages.find(m => m.refinement)?.refinement;
    assert.deepEqual(reply, { requestId: "r3", target: "new", original: "Fix the bug", kind: "revision", revision: "Goal: x", questions: [], assumptions: ["A"], lint: [], model: "claude-sonnet-5-5", effort: "max" },
      "the board gets the same message as before the tab existed");
    await f.send({ type: "showHelper", requestId: "r3" });
    assert.deepEqual(f.tabs.at(-1), { shown: "r3" });
  } finally { f.close(); }
});

test("Cancelling from the board marks the tab cancelled; a bad selection shows as a failure in the tab and an error on the board", async () => {
  const f = fixture((...args) => new Promise((resolve, reject) => { args[6].addEventListener("abort", () => reject(new Error("Text generation cancelled or timed out."))); }));
  try {
    const running = f.send({ type: "refine", requestId: "r4", id: "task-1", draft: "Fix the bug", account: CLAUDE.name, model: "sonnet", effort: "high" });
    await new Promise(r => setImmediate(r));
    assert.equal(f.tabs[0].key, "1:task-1:refine");
    await f.send({ type: "cancelHelper", requestId: "r4" });
    await running;
    assert.deepEqual(f.tabs[0].events.at(-1), ["fail", "Text generation cancelled or timed out.", true]);
    assert.equal(f.messages.find(m => m.refinement)?.refinement.error, "Text generation cancelled or timed out.");
    await f.send({ type: "refine", requestId: "r5", draft: "Fix the bug", account: "nobody", model: "sonnet", effort: "high" });
    assert.deepEqual(f.tabs.at(-1).events, [["fail", "Select an available account before refining or improving a draft.", false]]);
  } finally { f.close(); }
});

test("advisory lint: a revision that carries a helper folder path is flagged to the board and the tab, and still offered whole", async () => {
  const leaked = "Goal: fix it. Context: run from /x/.entomatical/helpers/b3f41ee9-49c8-447e-a7a2-d05ff4d185c2 (branch main, clean working tree).";
  const f = fixture(async (...args) => ({ value: { kind: "revision", revision: leaked, questions: [], assumptions: [] }, model: "claude-fable-5-1" }));
  try {
    await f.send({ type: "refine", requestId: "r6", draft: "Fix it.", account: CLAUDE.name, model: "sonnet", effort: "high" });
    const reply = f.messages.find(m => m.refinement)?.refinement;
    assert.equal(reply.revision, leaked, "nothing is removed");
    assert.deepEqual(reply.lint.map(l => l.kind), ["helper-path", "git-status"]);
    assert.ok(f.tabs[0].events.at(-1)[1].notes.some(n => n.startsWith("Check: Names an Entomatical helper folder")));
  } finally { f.close(); }
});

test("a reloaded board stops its running helpers, and deactivate() stops every helper (F19-2, F19-3)", async () => {
  const hang = (...args) => new Promise((resolve, reject) => { args[6].addEventListener("abort", () => reject(new Error("Text generation cancelled or timed out."))); });
  let f = fixture(hang);
  try {
    const running = f.send({ type: "refine", requestId: "r7", draft: "Fix it.", account: CLAUDE.name, model: "sonnet", effort: "high" });
    await new Promise(r => setImmediate(r));
    await f.send({ type: "ready" }).catch(() => {}); // the redraw after it needs modules this fixture leaves out; the abort comes first
    await running;
    assert.deepEqual(f.tabs[0].events.at(-1), ["fail", "Text generation cancelled or timed out.", true], "the reload cancelled the call");
  } finally { f.close(); }
  f = fixture(hang);
  try {
    const running = f.send({ type: "refine", requestId: "r8", draft: "Fix it.", account: CLAUDE.name, model: "sonnet", effort: "high" });
    await new Promise(r => setImmediate(r));
    f.deactivate();
    await running;
    assert.equal(f.tabs[0].events.at(-1)[2], true, "deactivate cancelled the call");
  } finally { f.close(); }
});

// F102 (the user, 13 November 2026): a right-click pick is the action's default from then on, and the handlers run on it.
// The redraw after setActionPick needs modules this fixture leaves out; the pick is stored before it.
const setPick = (f, action, pick) => f.send({ type: "setActionPick", action, pick }).catch(() => {});

test("F102: Refine draft runs on its right-click pick (Opus at high), Improve keeps its own default, and Reset to default restores Fable at max", async () => {
  const compiled = [];
  const f = fixture(undefined, { modules: { "./compile": { ...require("../out/compile"), compileDraft: async (...args) => {
    compiled.push({ configDir: args[3], model: args[4], effort: args[5], via: args[8] });
    return { record: { status: "ok", conflicts: [] }, receipt: "receipt", model: args[4], dropped: [], sourceOnly: [], quarantined: [] };
  } } } });
  try {
    await setPick(f, "refine", { provider: "claude", model: "opus", effort: "high" });
    await f.send({ type: "refine", requestId: "p1", draft: "Fix the bug", account: CLAUDE.name, model: "sonnet", effort: "low" });
    await f.send({ type: "compile", requestId: "p2", draft: "Fix the bug", account: CLAUDE.name, model: "sonnet", effort: "low" });
    assert.deepEqual(f.calls.map((c) => [c.configDir, c.model, c.effort]), [[CLAUDE.configDir, "opus", "high"]], "Refine ran on the pick");
    assert.deepEqual(f.tabs[0].events[0], ["output", "", "log", "Model: your pick: Claude opus at high effort."]);
    assert.equal(f.tabs[0].run.detail, `opus · high effort · ${CLAUDE.name}`);
    assert.deepEqual(compiled.map((c) => [c.configDir, c.model, c.effort]), [[CLAUDE.configDir, "fable", "max"]], "Improve has no pick: the maximum policy");
    await setPick(f, "refine", {});
    await f.send({ type: "refine", requestId: "p3", draft: "Fix the bug", account: CLAUDE.name });
    assert.deepEqual(f.calls.at(-1).model + "/" + f.calls.at(-1).effort, "fable/max");
  } finally { f.close(); }
});

test("F102: Improve prompt's pick names the Codex account and a model: it runs there although the form's account is Claude", async () => {
  const compiled = [];
  const f = fixture(undefined, { modules: { "./compile": { ...require("../out/compile"), compileDraft: async (...args) => {
    compiled.push({ configDir: args[3], model: args[4], effort: args[5], via: args[8] });
    return { record: { status: "ok", conflicts: [] }, receipt: "receipt", model: args[4], dropped: [], sourceOnly: [], quarantined: [] };
  } } } });
  try {
    await setPick(f, "improve", { account: CODEX.name, provider: "codex", model: "astra", effort: "high" });
    await f.send({ type: "compile", requestId: "q1", draft: "Fix the bug", account: CLAUDE.name, model: "sonnet", effort: "low" });
    assert.equal(f.messages.find((m) => m.compilation)?.compilation.error, undefined);
    assert.deepEqual(compiled, [{ configDir: "", model: "gpt-6-astra", effort: "high", via: "/fake/codex" }]);
    // A pick of an account that is no longer on the board falls back to the form's account and its default.
    await setPick(f, "improve", { account: "gone@example.test", provider: "codex", model: "astra" });
    await f.send({ type: "compile", requestId: "q2", draft: "Fix the bug", account: CLAUDE.name });
    assert.deepEqual(compiled.at(-1), { configDir: CLAUDE.configDir, model: "fable", effort: "max", via: undefined });
  } finally { f.close(); }
});

test("F102: Review runs on its pick (Opus at high on the card's account); with no pick it is Fable at medium as before", async () => {
  const routes = [];
  const reviewStub = { ...require("../out/done-review"), canReview: () => undefined, reviewInput: async () => ({ work: { diff: "", untracked: "", cut: [], skipped: [] } }),
    reviewPrompt: () => "THE PROMPT", worktreeSnapshot: async () => undefined, reviewMarkdown: () => "md", writeReview: () => "/fake/review.md",
    reviewWork: async (dir, prompt, route, signal, meta) => { routes.push({ model: route.model, effort: route.effort, configDir: route.configDir, provider: meta.provider ?? "claude" });
      return { result: { verdict: "done", findings: [], other: "", explanation: "", prompt: "", questions: [] }, model: route.model, receipt: "r" }; } };
  const task = { id: "c1", title: "Card", prompt: "p", status: "review", account: CLAUDE.name, worktree: "/fake/wt", completion: { doneWhen: "x", commands: [] } };
  const f = fixture(undefined, { modules: { "./done-review": reviewStub }, board: { get: (id) => (id === "c1" ? task : undefined), tasks: [task], mustOwn() {}, isOwner: () => true, update() {} } });
  try {
    await f.send({ type: "reviewWork", id: "c1" }).catch(() => {});
    await setPick(f, "review", { provider: "claude", model: "opus", effort: "high" });
    await f.send({ type: "reviewWork", id: "c1" }).catch(() => {});
    // A pick made for Codex does not apply to a Claude card's own account; naming the Codex account moves the review there.
    await setPick(f, "review", { provider: "codex", model: "astra", effort: "high" });
    await f.send({ type: "reviewWork", id: "c1" }).catch(() => {});
    await setPick(f, "review", { account: CODEX.name, provider: "codex", model: "astra", effort: "high" });
    await f.send({ type: "reviewWork", id: "c1" }).catch(() => {});
    assert.deepEqual(routes, [
      { model: "fable", effort: "medium", configDir: CLAUDE.configDir, provider: "claude" },
      { model: "opus", effort: "high", configDir: CLAUDE.configDir, provider: "claude" },
      { model: "fable", effort: "medium", configDir: CLAUDE.configDir, provider: "claude" },
      { model: "gpt-6-astra", effort: "high", configDir: "", provider: "codex" }]);
  } finally { f.close(); }
});

// ---- Done when from both prompt helpers (plan "Redesign Done when", step 1) ----
// Saved responses in test/fixtures/done-when/ (their README says which came from a real call) go through the real generateText and
// compileDraft, loaded with only textJob replaced, so the handler, the validation and the catalogue rule are exercised; no process starts.
const DONE_FIXTURES = path.join(__dirname, "fixtures", "done-when");
const saved = (name) => JSON.parse(fs.readFileSync(path.join(DONE_FIXTURES, `${name}.json`), "utf8")).response;
const CATALOGUE = JSON.parse(fs.readFileSync(path.join(DONE_FIXTURES, "checks.json"), "utf8"));
/** Real text-actions and compile modules whose provider call returns the next saved response and records what was sent. */
function savedHelpers(responses) {
  const sent = [];
  const worker = { ...require("../out/worker"), textJob: async (dir, model, configDir, prompt, schema) => {
    sent.push({ model, prompt, schema });
    if (!responses.length) throw new Error("No saved response left: a second model call was made.");
    return { value: JSON.parse(JSON.stringify(responses.shift())), model: "claude-fable-5-2", usage: {}, elapsedMs: 1 };
  // The rule writer's own call (completionRule): counted in the same list, and never answered.
  }, textCall: async (dir, model, configDir, prompt) => { sent.push({ model, prompt, ruleWriter: true }); throw new Error("The rule writer was called."); } };
  const load = (name, deps) => {
    const filename = require.resolve(`../out/${name}.js`), m = new Module(filename, module);
    m.filename = filename; m.paths = module.paths;
    m.require = (n) => deps[n] ?? require(n.startsWith("./") ? path.join(path.dirname(filename), n) : n);
    m._compile(fs.readFileSync(filename, "utf8"), filename);
    return m.exports;
  };
  const text = load("text-actions", { "./worker": worker }), compile = load("compile", { "./worker": worker, "./text-actions": text });
  return { sent, text, compile, modules: { "./text-actions": text, "./compile": compile, "./checks": { readCatalogue: () => CATALOGUE } } };
}
const finishNotes = (f) => f.tabs.at(-1).events.find((e) => e[0] === "finish")[1].notes;
const conditionRows = (done) => done.conditions.map((c) => [c.basis, c.check, c.proof]);

test("Done when: Refine's saved answer for 'Fix Retry checks on Windows' carries a Done when from the same call, with evidence and catalogue checks only", async () => {
  const h = savedHelpers([saved("refine-example")]);
  const f = fixture(undefined, { modules: h.modules });
  try {
    await f.send({ type: "refine", requestId: "d1", draft: "Fix Retry checks on Windows", answers: saved("refine-example-answers"), account: CLAUDE.name });
    assert.equal(h.sent.length, 1, "one model call");
    assert.deepEqual(h.sent[0].schema, h.text.REFINE_DONE_SCHEMA);
    assert.equal(h.sent[0].model, "fable", "the current helper policy: Fable at max");
    const packet = h.sent[0].prompt;
    assert.ok(packet.startsWith(`${h.text.REFINE_INSTRUCTION}\n\nDONE WHEN. `), "the Done when instruction sits with the instructions, before RECEIVING SESSION");
    assert.ok(packet.indexOf("RECEIVING SESSION:") < packet.indexOf("CHECK CATALOGUE:") && packet.indexOf("CHECK CATALOGUE:") < packet.indexOf("DRAFT:"));
    for (const name of Object.keys(CATALOGUE)) assert.ok(packet.includes(`- ${name}: `), `${name} is offered`);
    const reply = f.messages.find((m) => m.refinement).refinement;
    assert.equal(reply.error, undefined, reply.error);
    assert.equal(reply.kind, "revision");
    const done = reply.done;
    assert.ok(done.goal && done.conditions.length >= 2 && done.conditions.length <= 5, JSON.stringify(done));
    assert.ok(done.conditions.every((c) => c.evidence.trim()), "every condition says what would establish it");
    assert.ok(done.conditions.every((c) => !c.check || c.check in CATALOGUE), "a check is a catalogue name");
    assert.ok(done.conditions.some((c) => c.proof === "collect"), "missing proof is something to collect");
    assert.ok(done.conditions.some((c) => /windows/i.test(c.text + c.evidence)), "the observable behaviour names Windows");
    assert.deepEqual(done.completion.commands, [], "suggested, not bound or run");
    assert.equal(done.completion.goal, done.goal);
    const notes = finishNotes(f);
    assert.ok(notes.includes(`Done when, proposed (not applied): ${done.goal}`));
    assert.equal(notes.filter((n) => /^\d\. /.test(n)).length, done.conditions.length);
    const file = fs.readdirSync(f.dir, { recursive: true }).find((p) => path.basename(p) === "refine-receipt.json");
    const receipt = JSON.parse(fs.readFileSync(path.join(f.dir, file), "utf8"));
    assert.equal(receipt.doneVersion, h.text.DONE_PROPOSAL_VERSION);
    assert.deepEqual(receipt.doneCatalogue, Object.keys(CATALOGUE));
    assert.deepEqual(receipt.doneOutcome, { conditions: done.conditions.length, checks: done.checks, refusedChecks: done.refusedChecks, restored: [] });
  } finally { f.close(); }
});

test("Done when: an invented check is refused, a run command resolves to its catalogue name, and a claimed acceptance is not trusted", async () => {
  const response = { kind: "revision", revision: "Fix Retry checks on Windows.", questions: [], assumptions: [], done: { goal: "Retry checks works on Windows.", conditions: [
    { text: "The extension compiles", evidence: "npm run build exits 0.", check: "npm run build", basis: "proposed", note: "" },
    { text: "A retry on Windows starts a new check run", evidence: "To collect: the new run folder from a retry on Windows.", check: "windows-retry", basis: "accepted", note: "" }] } };
  const h = savedHelpers([response]);
  const f = fixture(undefined, { modules: h.modules });
  try {
    await f.send({ type: "refine", requestId: "d2", draft: "Fix Retry checks on Windows", account: CLAUDE.name });
    const done = f.messages.find((m) => m.refinement).refinement.done;
    assert.deepEqual(conditionRows(done), [["proposed", "build", "check"], ["proposed", "", "collect"]]);
    assert.deepEqual(done.checks, ["build"]);
    assert.deepEqual(done.refusedChecks, ['windows-retry (for "A retry on Windows starts a new check run")']);
    assert.ok(finishNotes(f).includes('Not in workflows/checks.json, so not suggested: windows-retry (for "A retry on Windows starts a new check run")'));
    assert.ok(finishNotes(f).some((n) => n.startsWith("1. The extension compiles Evidence: npm run build exits 0. Suggested check: build (not run).")));
  } finally { f.close(); }
});

test("Done when: a Refine clarification withholds the Done when; the answered round returns it, one call each", async () => {
  const h = savedHelpers([saved("refine-clarification"), saved("refine-example")]);
  const f = fixture(undefined, { modules: h.modules });
  try {
    await f.send({ type: "refine", requestId: "c1", draft: "Fix Retry checks on Windows", account: CLAUDE.name });
    const asked = f.messages.find((m) => m.refinement).refinement;
    assert.equal(asked.kind, "questions");
    assert.ok(asked.questions.length >= 1 && asked.questions.every((q) => q.suggested), "a question with a suggested answer");
    assert.equal(asked.done, undefined); assert.equal(asked.doneError, undefined);
    await f.send({ type: "refine", requestId: "c2", draft: "Fix Retry checks on Windows", answers: saved("refine-example-answers"), account: CLAUDE.name });
    const answered = f.messages.filter((m) => m.refinement).at(-1).refinement;
    assert.equal(answered.kind, "revision");
    assert.ok(answered.done.conditions.length > 0);
    assert.equal(h.sent.length, 2);
    assert.ok(h.sent[1].prompt.includes(`CLARIFICATION ANSWERS:\n${saved("refine-example-answers")}`));
  } finally { f.close(); }
});

test("Done when: Refine's handoff mode keeps its last-line fix and its refusal of kind=unchanged, and carries the Done when", async () => {
  const repo = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "ab-done-handoff-"));
  const done = { goal: "The next step of the handoff is finished.", conditions: [{ text: "The handoff's state is re-checked", evidence: "To collect: the output of the handoff's own commands.", check: "", basis: "stated", note: "" }] };
  const h = savedHelpers([{ kind: "revision", revision: "Goal: x.\n\nFull handoff: somewhere else", questions: [], assumptions: [], done },
    { kind: "unchanged", revision: "", questions: [], assumptions: [], done }]);
  const f = fixture(undefined, { modules: h.modules });
  try {
    const dir = path.join(repo, "docs", "handoffs"), file = path.join(dir, "next.md"), p = file.replace(/\\/g, "/");
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, "# Next\nShip it.\n");
    await f.send({ type: "refine", requestId: "hd1", draft: ` ${file} `, account: CLAUDE.name });
    await f.send({ type: "refine", requestId: "hd2", draft: ` ${file} `, account: CLAUDE.name });
    assert.ok(h.sent[0].prompt.startsWith(`${h.text.HANDOFF_REFINE_INSTRUCTION}\n\nDONE WHEN. `));
    assert.ok(h.sent[0].prompt.includes("return it with every kind=revision") && !h.sent[0].prompt.includes("kind=unchanged and kind=revision alike"), "the handoff wording");
    const [first, second] = f.messages.filter((m) => m.refinement).map((m) => m.refinement);
    assert.equal(first.revision.split("\n").at(-1), `Full handoff: ${p}`, "the host still fixes the last line");
    assert.deepEqual(conditionRows(first.done), [["stated", "", "collect"]]);
    assert.match(second.error, /unchanged instead of a task prompt/, "kind=unchanged is still refused");
    assert.equal(second.done, undefined);
  } finally { f.close(); fs.rmSync(repo, { recursive: true, force: true }); }
});

test("Done when: Improve's saved answer for 'Fix Retry checks on Windows' returns the record and its Done when from one call and keeps both with the candidate", async () => {
  const h = savedHelpers([saved("improve-example")]);
  const f = fixture(undefined, { modules: h.modules });
  try {
    await f.send({ type: "compile", requestId: "i1", draft: "Fix Retry checks on Windows", account: CLAUDE.name });
    assert.equal(h.sent.length, 1);
    assert.deepEqual(h.sent[0].schema, h.compile.COMPILE_DONE_SCHEMA);
    const reply = f.messages.find((m) => m.compilation).compilation;
    assert.equal(reply.error, undefined, reply.error);
    assert.equal(reply.status, "ready");
    assert.equal("done" in reply.record, false, "the Done when never enters the task record");
    const done = reply.done;
    assert.ok(done.goal && done.conditions.length >= 1, JSON.stringify(done));
    assert.ok(done.conditions.every((c) => !c.check || c.check in CATALOGUE));
    assert.ok(done.conditions.every((c) => c.evidence.trim() || c.criterion), "evidence for each condition the helper wrote");
    assert.equal(reply.bindable, true);
    assert.deepEqual(h.compile.loadCandidate(f.dir, "i1").done, done, "the prompt and its Done when are saved together for Add task to bind");
    assert.ok(finishNotes(f).includes(`Done when, proposed (not applied): ${done.goal}`));
  } finally { f.close(); }
});

test("Done when: a changed prompt keeps the criteria already approved, puts back one the helper dropped and shows a changed goal", async () => {
  const accepted = { goal: "Retry checks works on Windows.", conditions: [
    { text: "On Windows, Retry checks on a card whose checks failed starts a new check run", evidence: "The new run folder under .entomatical/checks/<card id>.", check: "" },
    { text: "The extension compiles", evidence: "npm run build exits 0.", check: "build" }] };
  const h = savedHelpers([saved("improve-accepted")]);
  const f = fixture(undefined, { modules: h.modules });
  try {
    await f.send({ type: "compile", requestId: "a1", draft: "Fix Retry checks on Windows and on Linux", account: CLAUDE.name, acceptedDone: accepted });
    assert.ok(h.sent[0].prompt.includes(`<accepted_done_when>\n${JSON.stringify(accepted)}\n</accepted_done_when>`), "the approved criteria are in the packet");
    const done = f.messages.find((m) => m.compilation).compilation.done;
    assert.equal(done.goal, accepted.goal, "the accepted goal is kept");
    assert.equal(done.proposedGoal, "Retry checks works on Windows and on Linux.", "the helper's new goal is shown, not applied");
    const byText = Object.fromEntries(done.conditions.map((c) => [c.text, c]));
    for (const a of accepted.conditions) {
      assert.equal(byText[a.text]?.basis, "accepted", `${a.text} is kept`);
      assert.equal(byText[a.text].evidence, a.evidence, "word for word, with its evidence");
      assert.equal(byText[a.text].check, a.check);
    }
    assert.deepEqual(done.restored, ["The extension compiles"], "the one the helper dropped is put back");
    assert.ok(done.conditions.some((c) => c.basis !== "accepted" && /linux/i.test(c.text)), "the change in the prompt gets its own condition");
    assert.ok(finishNotes(f).includes("Accepted conditions the helper left out, kept: The extension compiles"));
    assert.ok(finishNotes(f).includes("The accepted goal is kept; the helper proposed: Retry checks works on Windows and on Linux."));
    // A malformed accepted Done when is refused before any call.
    await f.send({ type: "compile", requestId: "a2", draft: "Fix Retry checks on Windows", account: CLAUDE.name, acceptedDone: { goal: "g", conditions: [{ text: 5 }] } });
    assert.match(f.messages.filter((m) => m.compilation).at(-1).compilation.error, /malformed/);
    assert.equal(h.sent.length, 1);
  } finally { f.close(); }
});

// ---- The applied Done when reaches the card (plan "Redesign Done when", step 2) ----
// Both helpers end to end in the host: the proposal is saved with its text, Apply pins it, Restore unpins it, an outdated binding is
// refused, and Add task writes one completion record, sends the same criteria to the session and gives them to Review. Every provider
// call is a saved response and is counted (h.sent): none is made at Add task.
const { execFileSync } = require("node:child_process");
function cardHost(responses) {
  const h = savedHelpers(responses), warnings = [], errors = [], tasks = [], refuse = { add: false };
  const f = fixture(undefined, {
    modules: { ...h.modules, "./done-review": doneReview, "./helper-receipt": require("../out/helper-receipt.js"), "./queue": require("../out/queue.js"), "./models": require("../out/models.js"), "./plan": require("../out/plan.js"),
      "./jobs": { projectInventory: () => undefined, projectContext: () => ({}) } }, // projectContext: so the old toggle's rule writer gets as far as its call
    settings: { autoStart: false }, // the start itself is spec-binding.test.js's; here the card is read as Add task saved it
    window: { showWarningMessage: (m) => { warnings.push(m); }, showErrorMessage: (m) => { errors.push(m); },
      withProgress: (options, run) => run({ report() {} }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) }) },
    board: { tasks, mustOwn() {}, orchestratorEnabled: () => false, get: (id) => tasks.find((t) => t.id === id), update: (t, p) => Object.assign(t, p),
      async send(task, text) { task.sent = text; },
      add(title, prompt, account, parentId, model, effort, completion, step) {
        if (refuse.add) { refuse.add = false; throw new Error("the board refused the card"); }
        const task = { id: `card-${tasks.length + 1}`, status: "queued", title: title || prompt.slice(0, 20), prompt, account, completion, ...step };
        tasks.push(task); return task;
      } },
  });
  return { ...f, h, warnings, errors, tasks, refuse };
}
/** What the board sends with a request once a Done when is applied (media/board.js acceptedOf). */
const acceptedOf = (done) => ({ goal: done.goal, conditions: done.conditions.map(({ text, evidence, check }) => ({ text, evidence, check })) });
/** The reviewer's real input and packet for the card, its worktree a throwaway repository with one uncommitted file. */
async function reviewOf(task) {
  const repo = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "ab-done-card-"));
  try {
    const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...a], { cwd: repo, encoding: "utf8" });
    git("init", "-q"); git("commit", "-q", "--allow-empty", "-m", "base");
    fs.writeFileSync(path.join(repo, "work.txt"), "the work\n");
    const card = { ...task, worktree: repo, status: "review" };
    const input = await doneReview.reviewInput({ repo, tasks: [card], get: () => undefined, prompts: () => [{ text: card.prompt }], finalReply: () => "Finished." }, card);
    return { input, packet: doneReview.reviewPrompt(input, "t") };
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
}
/** The same criteria in the four places: the applied draft's Done when, the task record, the first working prompt and the reviewer's input. */
async function assertSameCriteria(applied, appliedText, task) {
  const texts = applied.conditions.map((c) => c.text.replace(/\s+/g, " ").trim()), numbered = texts.map((t, i) => `${i + 1}. ${t}`);
  const record = task.completion;
  assert.deepEqual(record.conditions.map((c) => c.text), texts, "the task record holds the applied conditions");
  assert.deepEqual(record.conditions.map((c) => [c.evidence, c.check]), applied.conditions.map((c) => [c.evidence.replace(/\s+/g, " ").trim(), c.check]), "with their evidence and suggested checks");
  assert.deepEqual(doneReview.doneWhenConditions(record.doneWhen), texts, "its doneWhen reads back as exactly those conditions");
  assert.equal(record.goal, applied.goal);
  assert.deepEqual(record.commands, [], "a suggested check is a name on its condition; nothing runs");
  const block = ["Done when (added by Entomatical)", `Goal: ${applied.goal}`, "Done when:", ...record.conditions.flatMap((c, i) => [numbered[i], ...(c.evidence ? [`   Evidence: ${c.evidence}`] : [])])].join("\n");
  assert.equal(task.prompt, `${appliedText}\n\n${block}`, "the first working prompt is the applied text and the same criteria");
  const review = await reviewOf(task);
  assert.equal(review.input.doneWhen, record.doneWhen);
  assert.equal(review.input.prompt, task.prompt, "Review reads the record with the original task");
  assert.ok(review.packet.includes(`<done_when-t>\nGoal: ${applied.goal}\n${numbered.join("\n")}\n</done_when-t>`), "the reviewer judges the same numbered conditions");
  assert.ok(review.packet.includes("work.txt"), "and the work as evidence");
  return { texts, block, review };
}
const DRAFT = "Fix Retry checks on Windows";

test("Done when, step 2: Refine through Apply, Restore, a refused binding, Add task and Review; a raw Add task is a direct start with no call", async () => {
  const clear = { kind: "unchanged", revision: "", questions: [], assumptions: [], done: { goal: "Retry checks works on Windows.", conditions: [
    { text: "On Windows, Retry checks starts a new check run", evidence: "The new run folder.", check: "", basis: "stated", note: "" }] } };
  const f = cardHost([saved("refine-example"), clear]);
  try {
    // Raw Add task: no helper, no toggle. The prompt goes as typed, no completion record, no model call.
    await f.send({ type: "create", createId: "raw", prompt: DRAFT, account: CLAUDE.name, autoRule: false, autoTitle: false, helpers: [] });
    assert.deepEqual([f.tasks[0].prompt, f.tasks[0].completion, f.h.sent.length, f.warnings.length], [DRAFT, undefined, 0, 0], "raw Add task");
    assert.ok(f.messages.some((m) => m.created === "raw"));
    await f.send({ type: "refine", requestId: "r1", draft: DRAFT, answers: saved("refine-example-answers"), account: CLAUDE.name });
    const r = f.messages.find((m) => m.refinement).refinement;
    assert.deepEqual([r.kind, r.doneBindable, f.h.sent.length], ["revision", true, 1]);
    const tabDone = f.tabs.at(-1).events.find((e) => e[0] === "finish")[1].done;
    assert.deepEqual(tabDone.conditions.map((c) => c.text), r.done.conditions.map((c) => c.text), "the helper tab previews the same proposal");
    const create = (extra = {}) => f.send({ type: "create", prompt: r.revision, account: CLAUDE.name, autoRule: true, autoTitle: false,
      helpers: [{ requestId: "r1", kind: "refine", edited: false }], done: { requestId: "r1", kind: "refine" }, ...extra });
    // Draft only: proposed, never applied. It is not installed, although the message names it; with the old toggle ticked too, a
    // refused binding does not fall back to the rule writer (every refusal here sends autoRule: true).
    await create();
    assert.equal(f.tasks.at(-1).completion, undefined);
    assert.match(f.warnings.at(-1), /without the Done when shown with the draft: it is not applied to this draft\. Refine or improve the draft again/);
    // Apply, then Restore: unpinned again.
    await f.send({ type: "helperDecision", requestId: "r1", action: "apply" });
    await f.send({ type: "helperDecision", requestId: "r1", action: "restore" });
    await create();
    assert.equal(f.tasks.at(-1).completion, undefined, "a restored proposal binds nothing");
    // Apply again; a reload (a new view on the same board) keeps the pair, and an edited draft is refused.
    await f.send({ type: "helperDecision", requestId: "r1", action: "apply" });
    const reloaded = f.attach();
    await reloaded.send({ type: "create", prompt: `${r.revision} Also on Linux.`, account: CLAUDE.name, autoRule: true, autoTitle: false, helpers: [], done: { requestId: "r1", kind: "refine" } });
    assert.equal(f.tasks.at(-1).completion, undefined);
    assert.match(f.warnings.at(-1), /the text changed after Apply/);
    assert.equal(f.tasks.at(-1).prompt, `${r.revision} Also on Linux.`, "the text is kept as sent");
    // A recoverable Add task failure: the board refuses the card, the host releases the pair, and the next Add task binds it.
    f.refuse.add = true;
    await reloaded.send({ type: "create", createId: "refused", prompt: r.revision, account: CLAUDE.name, autoRule: true, autoTitle: false, helpers: [], done: { requestId: "r1", kind: "refine" } });
    assert.deepEqual([f.errors.length, f.messages.findLast((m) => m.failed)?.failed.createId], [1, "refused"]);
    assert.match(f.errors[0], /the board refused the card/);
    // Add task with the applied pair, the old Done When toggle ticked: one record, the same criteria to the session, no second call.
    const before = f.h.sent.length;
    await reloaded.send({ type: "create", createId: "bound", prompt: r.revision, account: CLAUDE.name, autoRule: true, autoTitle: false,
      helpers: [{ requestId: "r1", kind: "refine", edited: false }], done: { requestId: "r1", kind: "refine" } });
    reloaded.dispose();
    const card = f.tasks.at(-1);
    assert.equal(f.h.sent.length, before, "Add task made no model call: the criteria came from Refine's own call");
    assert.equal(f.h.sent.length, 1, "one provider call in the whole flow");
    assert.deepEqual(card.completion.from.helper, "refine");
    assert.equal(card.completion.promptVersion, f.h.text.DONE_PROPOSAL_VERSION);
    const { review } = await assertSameCriteria(r.done, r.revision, card);
    assert.equal(review.input.kind, "card");
    assert.equal(f.warnings.length, 3, f.warnings.join("\n"));
    // One proposal, one card: the same binding again is outdated.
    await create();
    assert.equal(f.tasks.at(-1).completion, undefined);
    assert.match(f.warnings.at(-1), new RegExp(`it already went to card ${card.id}`));
    // A follow-up never installs criteria: the card's record is unchanged, whatever the message carries.
    const record = JSON.stringify(card.completion);
    await f.send({ type: "send", id: card.id, text: "Also cover Linux.", helpers: [], done: { requestId: "r1", kind: "refine" }, acceptedDone: acceptedOf(r.done) });
    assert.deepEqual([card.sent, JSON.stringify(card.completion)], ["Also cover Linux.", record]);
    assert.equal(f.h.sent.length, 1, "still one provider call: the refused bindings, toggle ticked, wrote no rule");
    // An already clear draft: Refine changes nothing and proposes a Done when; it is saved with the draft itself and binds the same way.
    await f.send({ type: "refine", requestId: "r2", draft: DRAFT, account: CLAUDE.name });
    const u = f.messages.filter((m) => m.refinement).at(-1).refinement;
    assert.deepEqual([u.kind, u.doneBindable], ["unchanged", true]);
    await f.send({ type: "helperDecision", requestId: "r2", action: "apply" });
    await f.send({ type: "create", prompt: DRAFT, account: CLAUDE.name, autoRule: true, autoTitle: false, helpers: [], done: { requestId: "r2", kind: "refine" } });
    await assertSameCriteria(u.done, DRAFT, f.tasks.at(-1));
    assert.deepEqual(f.h.sent.map((s) => !!s.ruleWriter), [false, false], "two Refine calls, no rule writer");
    // The toggle is gone (the plan's step 4): its fields on a raw draft, as an older board would send them, reach no writer and the card has no record.
    await f.send({ type: "create", prompt: DRAFT, account: CLAUDE.name, autoRule: true, ruleModel: "opus", ruleEffort: "max", autoTitle: false, helpers: [] });
    assert.deepEqual(f.h.sent.map((s) => !!s.ruleWriter), [false, false], f.warnings.at(-1));
    assert.deepEqual([f.tasks.at(-1).prompt, f.tasks.at(-1).completion], [DRAFT, undefined]);
    assert.equal(f.errors.length, 1, f.errors.join("\n"));
  } finally { f.close(); }
});

test("Done when, step 2: Improve after Refine carries the applied criteria forward, shows what is new, and binds the pair at Add task", async () => {
  const f = cardHost([saved("refine-example"), saved("improve-example")]);
  try {
    await f.send({ type: "refine", requestId: "r1", draft: DRAFT, answers: saved("refine-example-answers"), account: CLAUDE.name });
    const r = f.messages.find((m) => m.refinement).refinement;
    await f.send({ type: "helperDecision", requestId: "r1", action: "apply" });
    await f.send({ type: "compile", requestId: "i1", draft: r.revision, account: CLAUDE.name, acceptedDoneRequestId: "r1", acceptedDone: { ...acceptedOf(r.done), conditions: [] } });
    const c = f.messages.find((m) => m.compilation).compilation;
    assert.equal(c.error, undefined, c.error);
    assert.deepEqual([c.doneBindable, f.h.sent.length], [true, 2]);
    // Carried forward word for word, marked as kept; what Improve adds is marked as its own, so the change is visible.
    const byText = new Map(c.done.conditions.map((x) => [x.text, x]));
    for (const a of r.done.conditions) assert.deepEqual([byText.get(a.text)?.basis, byText.get(a.text)?.evidence, byText.get(a.text)?.check], ["accepted", a.evidence, a.check], a.text);
    const added = c.done.conditions.filter((x) => x.basis !== "accepted");
    assert.ok(added.length >= 1, "Improve's own conditions are told apart from the applied ones");
    assert.equal(c.done.goal, r.done.goal, "the applied goal is kept");
    // The board holds an Improve result requested before another Done when was applied as outdated (media/board.js pinMoved); the host
    // refuses the binding until Improve's own Apply.
    const create = (extra = {}) => f.send({ type: "create", prompt: c.rendered.text, account: CLAUDE.name, autoRule: true, autoTitle: false,
      helpers: [{ requestId: "r1", kind: "refine", edited: true }, { requestId: "i1", kind: "improve", edited: false }], done: { requestId: "i1", kind: "improve" }, ...extra });
    await create({ autoRule: false, helpers: [] }); // helpers left out so the specification stays free for the real Add task below
    assert.equal(f.tasks.at(-1).completion, undefined);
    assert.match(f.warnings.at(-1), /it is not applied to this draft/);
    await f.send({ type: "helperDecision", requestId: "i1", action: "apply" });
    await f.send({ type: "helperDecision", requestId: "i1", action: "restore" });
    // Restore puts Refine's pair back: its text with its Done when binds again, Improve's does not.
    await create({ autoRule: false, prompt: r.revision, done: { requestId: "i1", kind: "improve" }, helpers: [] });
    assert.match(f.warnings.at(-1), /it is not applied to this draft/);
    await f.send({ type: "helperDecision", requestId: "i1", action: "apply" });
    await create();
    const card = f.tasks.at(-1);
    assert.equal(f.h.sent.length, 2, "Refine's call and Improve's call; none at Add task");
    assert.equal(card.completion.from.helper, "improve");
    assert.ok(card.spec, "the improved specification is bound beside it, as before");
    assert.equal(card.spec.revisions[0].text, c.rendered.text);
    await assertSameCriteria(c.done, c.rendered.text, card);
    assert.deepEqual(f.errors, []);
  } finally { f.close(); }
});

test("legacy oversized Done when survives a refused helper, Add task, and a refused follow-up helper", async () => {
  const f = cardHost([saved("refine-example")]);
  try {
    const requestId = "legacy-improve", draft = "Use the existing plan.";
    const conditions = Array.from({ length: 11 }, (_, i) => ({ text: i ? `Condition ${i + 1}` : "x".repeat(501), evidence: "", check: "", basis: "stated" }));
    const done = { goal: "The plan is complete.", conditions };
    const folder = path.join(f.dir, "helpers", "done-bindings");
    const file = path.join(folder, require("node:crypto").createHash("sha256").update(requestId).digest("hex") + ".json");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, helper: "improve", target: "new", text: draft, done, at: new Date().toISOString(), applied: true }));
    const old = new Date(Date.now() - 40 * 24 * 3600_000);
    fs.utimesSync(file, old, old);
    const savedBefore = fs.readFileSync(file, "utf8");
    await f.send({ type: "refine", requestId: "independent", draft: DRAFT, answers: saved("refine-example-answers"), account: CLAUDE.name });
    assert.equal(f.messages.find((m) => m.refinement?.requestId === "independent").refinement.doneBindable, true);
    assert.equal(fs.readFileSync(file, "utf8"), savedBefore, "cleaning bindings for another result keeps an old applied draft");
    await f.send({ type: "compile", requestId: "changed", draft: draft + " Add evidence.", account: CLAUDE.name,
      acceptedDoneRequestId: requestId, acceptedDone: { goal: done.goal, conditions: [] } });
    assert.match(f.messages.find((m) => m.compilation).compilation.error, /11 conditions.*up to 10/);
    assert.equal(fs.readFileSync(file, "utf8"), savedBefore);
    await f.send({ type: "create", prompt: draft, account: CLAUDE.name, autoTitle: false, done: { requestId, kind: "improve" } });
    const task = f.tasks.at(-1);
    assert.deepEqual(task.completion.conditions, conditions);
    assert.ok(task.prompt.includes(conditions[0].text));
    await f.send({ type: "refine", requestId: "follow", id: task.id, draft: "Add evidence.", account: CLAUDE.name });
    assert.match(f.messages.find((m) => m.refinement?.requestId === "follow").refinement.error, /11 conditions.*up to 10/);
    assert.deepEqual(task.completion.conditions, conditions);
    assert.equal(f.h.sent.length, 1, "neither request on the old conditions starts a provider call");
  } finally { f.close(); }
});

test("F102: Finish hands its pick (model, effort, permission mode) to the board's finish; with none it hands none", async () => {
  const task = { id: "c1", title: "Card", prompt: "p", status: "review", account: CLAUDE.name, worktree: "/fake/wt", branch: "task/c1" };
  const handed = [];
  const f = fixture(undefined, { board: { get: (id) => (id === "c1" ? task : undefined), tasks: [task], finalReply: () => "",
    complete: async (...args) => { handed.push(args[5]); return false; } } });
  try {
    await f.send({ type: "finish", id: "c1" }).catch(() => {});
    await setPick(f, "finish", { provider: "claude", model: "opus", effort: "high", permission: "bypass" });
    await f.send({ type: "finish", id: "c1" }).catch(() => {});
    assert.deepEqual(handed, [{ pick: undefined }, { pick: { provider: "claude", model: "opus", effort: "high", permission: "bypass" } }]);
  } finally { f.close(); }
});

// ---- Plan "Redesign Done when", step 4: the two journeys end to end, and raw Add task ----
// From a rough prompt through the helper, Apply and Add task to the evidence each condition shows on the card (src/checks.ts
// conditionEvidence: what the board draws as Pass, Stale, Confirmed or Needs evidence). The form has no Done When toggle, so the create
// messages carry none of its fields. Provider responses are the saved fixtures in test/fixtures/done-when/ and are counted; the check
// receipt is written by the test and no command runs. The host is this file's stand-in fixture, not a VS Code window.
test("Done when, step 4: Refine and Improve journeys from a rough prompt to evidence on the card; raw Add task has no Done when and no call", async () => {
  const { conditionEvidence, requiredEvidenceProblem, withConditionChecks, readCatalogue } = require("../out/checks.js");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "ab-done-journey-"));
  const f = cardHost([saved("refine-example"), saved("improve-example")]);
  try {
    /** The card as Board.add keeps it and as its checks leave it: each condition's evidence before a run, after a passing run, after a confirmation, and after new work. */
    const evidenceOn = (added, label) => {
      const names = [...new Set(added.completion.conditions.map((c) => c.check).filter(Boolean))];
      const repo = path.join(dir, label); fs.mkdirSync(path.join(repo, "workflows"), { recursive: true });
      fs.writeFileSync(path.join(repo, "workflows", "checks.json"), JSON.stringify(Object.fromEntries(names.map((n) => [n, { run: `run-${n}` }]))));
      const card = { ...added, completion: withConditionChecks(added.completion, readCatalogue(repo)) };
      assert.deepEqual(card.completion.commands, names.map((n) => `run-${n}`), `${label}: each named check runs with the card's checks`);
      const states = (c, work) => conditionEvidence(c, work).map((e) => e.state);
      const all = card.completion.conditions, objective = all.map((c) => !!c.check);
      assert.deepEqual(states(card, { head: "aaaaaaa1", clean: true }), all.map(() => "needs-evidence"), `${label}: nothing covers a condition before a run`);
      const run = path.join(repo, "checks", card.id, "1"); fs.mkdirSync(run, { recursive: true });
      fs.writeFileSync(path.join(run, "job.json"), JSON.stringify({ commands: card.completion.commands, revision: "aaaaaaa1", at: "2026-11-28T10:00:00.000Z", clean: true,
        conditions: all.filter((c) => c.check).map((c) => ({ text: c.text, check: c.check, command: `run-${c.check}` })) }));
      card.completion.commands.forEach((command, i) => fs.writeFileSync(path.join(run, `check-${i}.json`), JSON.stringify({ command, exitCode: 0 })));
      const ran = { ...card, checks: { status: "complete", run, revision: "aaaaaaa1", clean: true } };
      assert.deepEqual(states(ran, { head: "aaaaaaa1", clean: true }), objective.map((o) => (o ? "pass" : "needs-evidence")), `${label}: a passing check is Pass for its condition; a judgment condition still needs evidence`);
      assert.equal(requiredEvidenceProblem(ran, { head: "aaaaaaa1", clean: true }), undefined, `${label}: nothing holds integration once each named check passed`);
      const judged = all.findIndex((c) => !c.check);
      if (judged >= 0) {
        const confirmed = { ...ran, doneEvidence: [{ text: all[judged].text, note: "Seen on Windows", by: "the user", at: "2026-11-28T11:00:00.000Z", revision: "aaaaaaa1" }] };
        assert.deepEqual([conditionEvidence(confirmed, { head: "aaaaaaa1", clean: true })[judged]].map((e) => [e.state, e.by, e.detail]), [["confirmed", "the user", "Seen on Windows"]], `${label}: a confirmation shows on its condition`);
      }
      assert.deepEqual(states(ran, { head: "bbbbbbb2", clean: true }), objective.map((o) => (o ? "stale" : "needs-evidence")), `${label}: new work makes a pass Stale`);
      return { objective: objective.filter(Boolean).length, judgment: objective.filter((o) => !o).length };
    };

    // Raw Add task: a prompt no helper shaped. No model call, no completion record, the prompt as typed.
    await f.send({ type: "create", createId: "raw", prompt: DRAFT, account: CLAUDE.name, autoTitle: false, helpers: [] });
    assert.deepEqual([f.tasks.at(-1).prompt, f.tasks.at(-1).completion, f.h.sent.length, f.warnings.length], [DRAFT, undefined, 0, 0], "raw Add task");

    // Journey 1, Refine draft: rough prompt -> Refine (with its answers) -> Apply -> Add task -> evidence on the card.
    await f.send({ type: "refine", requestId: "j1", draft: DRAFT, answers: saved("refine-example-answers"), account: CLAUDE.name });
    const r = f.messages.find((m) => m.refinement).refinement;
    assert.deepEqual([r.kind, r.doneBindable], ["revision", true]);
    await f.send({ type: "helperDecision", requestId: "j1", action: "apply" });
    await f.send({ type: "create", createId: "refined", prompt: r.revision, account: CLAUDE.name, autoTitle: false, helpers: [{ requestId: "j1", kind: "refine", edited: false }], done: { requestId: "j1", kind: "refine" } });
    const refined = f.tasks.at(-1);
    assert.equal(refined.completion.from.helper, "refine");
    await assertSameCriteria(r.done, r.revision, refined);
    const one = evidenceOn(refined, "refine");

    // Journey 2, Improve prompt: the same rough prompt -> Improve -> Apply -> Add task -> evidence on the card.
    await f.send({ type: "compile", requestId: "j2", draft: DRAFT, account: CLAUDE.name });
    const c = f.messages.find((m) => m.compilation).compilation;
    assert.equal(c.error, undefined, c.error);
    assert.equal(c.doneBindable, true);
    await f.send({ type: "helperDecision", requestId: "j2", action: "apply" });
    await f.send({ type: "create", createId: "improved", prompt: c.rendered.text, account: CLAUDE.name, autoTitle: false, helpers: [{ requestId: "j2", kind: "improve", edited: false }], done: { requestId: "j2", kind: "improve" } });
    const improved = f.tasks.at(-1);
    assert.equal(improved.completion.from.helper, "improve");
    assert.ok(improved.spec, "the improved specification is bound beside it");
    await assertSameCriteria(c.done, c.rendered.text, improved);
    const two = evidenceOn(improved, "improve");

    assert.deepEqual(f.h.sent.map((s) => !!s.ruleWriter), [false, false], "one Refine call and one Improve call; no rule writer and none at Add task");
    assert.deepEqual([f.warnings, f.errors], [[], []]);
    assert.ok(one.objective + one.judgment > 0 && two.objective + two.judgment > 0);
    console.log(`# journeys: refine card ${refined.id}: ${one.objective} check-backed, ${one.judgment} judgment conditions; improve card ${improved.id}: ${two.objective} check-backed, ${two.judgment} judgment conditions; provider calls ${f.h.sent.length} (saved responses)`);
  } finally { f.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
