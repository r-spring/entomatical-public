const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

// Exercise the real card action without starting providers or touching any live board.
function fixture({ panel = false, terminal = false } = {}) {
  const calls = [], asked = [], task = { id: "task", title: "Task", sessionId: "thread", status: "review", interrupted: true, worktree: "/wt" };
  const vscode = {
    TabInputWebview: class {},
    workspace: { getConfiguration: () => ({ get: (key) => key === "claudeProcessWrapper" && panel
      ? path.join(os.homedir(), ".entomatical", process.platform === "win32" ? "entomatical-claude.exe" : "entomatical-claude") : undefined }) },
    window: { tabGroups: { all: [], close: async () => {} } },
  };
  const filename = require.resolve("../out/extension.js"), extension = new Module(filename, module);
  extension.filename = filename;
  extension.require = (name) => name === "vscode" ? vscode : name === "./sessions" ? { DEFAULT_DIR: "/history" } : name === "./profiles" ? require("../out/profiles.js") : name === "./orchestrator" ? require("../out/orchestrator.js") : name.startsWith("./") ? {} : require(name);
  extension._compile(fs.readFileSync(filename, "utf8") + '\nmodule.exports.action = handle; module.exports.pending = resuming;\n', filename);
  const term = { show: () => calls.push("focus-terminal") };
  const board = {
    tasks: [task], external: new Map(), get: () => task,
    mustOwn() {}, refresh() {}, reconcile() {}, resetUnstarted: () => false,
    terminal: () => terminal ? term : undefined, canResumeInPanel: () => true,
    live: () => terminal ? [task.id] : [],
    waitingToStart: () => false,
    endBackgroundToResume: async () => { asked.push("end-background"); return false; }, // F41: asked on every Resume since 26 November 2026; no background session here
    boardCli: "/home/.entomatical/board.js", orchestratorInPanel: (t) => !!t.orchestrator?.panel, panelChoice: (t) => !!t.orchestrator, // F132
    update(t, patch) { Object.assign(t, patch); },
    openInCodex: async () => calls.push("focus-editor"),
    openInPanel: async (...args) => calls.push(["panel", ...args.slice(1)]),
    continueTask: async (_task, openPanel) => { calls.push("continue"); if (openPanel) await openPanel(); },
  };
  return { board, task, calls, asked, pending: extension.exports.pending, resume: (extra = {}) => extension.exports.action(board, { type: "resume", id: task.id, ...extra }) };
}

test("Resume reconciles a stale card and only focuses a session already working or awaiting input", async () => {
  for (const status of ["running", "needs-input"]) {
    const f = fixture({ terminal: true });
    f.board.reconcile = () => Object.assign(f.task, { status, interrupted: undefined });
    await f.resume();
    assert.deepEqual(f.calls, ["focus-terminal"]);
    assert.equal(f.pending.size, 0);
  }
});

test("Resume prevents duplicate dispatch, keeps pending until acknowledgement, and unlocks after rejection", async () => {
  const f = fixture();
  let finish;
  f.board.continueTask = () => { f.calls.push("continue"); return new Promise((resolve) => { finish = resolve; }); };
  const first = f.resume();
  await f.resume();
  assert.deepEqual(f.calls, ["continue"]);
  assert.equal(f.pending.has(f.task.id), true);
  finish(); await first;
  assert.equal(f.pending.size, 0);
  f.board.continueTask = async () => { throw new Error("not accepted"); };
  await assert.rejects(f.resume(), /not accepted/);
  assert.equal(f.pending.size, 0);
  assert.equal(f.task.interrupted, true, "failed dispatch never claims the card resumed");
});

test("Resume only focuses a terminal waiting for setup, so it cannot type into a menu", async () => {
  const f = fixture({ terminal: true });
  f.board.waitingToStart = () => true;
  await f.resume();
  assert.deepEqual(f.calls, ["focus-terminal"]);
});

test("Claude panel Resume supplies the continuation to the native editor open command", async () => {
  const f = fixture({ panel: true });
  await f.resume();
  assert.deepEqual(f.calls, ["continue", ["panel", process.env.CLAUDE_CONFIG_DIR || "/history", "Resume."]]);
});

test("F132: Resume reopens an orchestrator chosen for the panel in the panel and tells it to listen again; chosen for a terminal, or with no choice, it resumes as before", async () => {
  const { panelListenNote } = require("../out/orchestrator.js");
  const f = fixture({ panel: true });
  f.task.orchestrator = { caps: {}, opened: 0 };
  const moved = [];
  f.board.setOrchestratorPanel = (t, on) => { moved.push(on); if (on) t.orchestrator.panel = true; else delete t.orchestrator.panel; };
  // No choice sent, on an orchestrator that is not in the panel: a terminal, as before F132 (no panel is opened).
  await f.resume();
  assert.deepEqual([moved, f.calls], [[], ["continue"]]);
  // Panel, picked beside Resume: the board records it first, then the conversation reopens in the panel with the note.
  f.calls.length = 0;
  await f.resume({ openIn: "panel" });
  assert.deepEqual(moved, [true]);
  assert.deepEqual(f.calls, ["continue", ["panel", process.env.CLAUDE_CONFIG_DIR || "/history", `Resume. ${panelListenNote("/home/.entomatical/board.js")}`]]);
  // No choice sent now: the card stays in the panel.
  f.calls.length = 0;
  await f.resume();
  assert.deepEqual([moved, f.calls.length, f.calls[1]?.[0]], [[true], 2, "panel"]);
  // Terminal: recorded, and no panel is opened.
  f.calls.length = 0;
  await f.resume({ openIn: "terminal" });
  assert.deepEqual([moved, f.calls], [[true, false], ["continue"]]);
  // The panel is off: a card chosen for the panel is not put in a terminal instead. Resume says what to do, before it ends or
  // changes anything; so does a pick of Panel on a card that is in a terminal.
  const refusal = /opens in the Claude Code panel, and the panel is off\. Turn it on \(Entomatical: Open Tasks in Claude Code Panel\), or choose Terminal beside Resume\./;
  const off = fixture({ panel: false });
  off.task.orchestrator = { caps: {}, opened: 0, panel: true };
  off.board.setOrchestratorPanel = () => { throw new Error("the card must not change"); };
  await assert.rejects(off.resume(), refusal);
  off.task.orchestrator = { caps: {}, opened: 0 };
  await assert.rejects(off.resume({ openIn: "panel" }), refusal);
  assert.deepEqual([off.calls, off.asked], [[], []]);
  // A card that has no choice (Codex, headless, one a run opened) is refused a pick, and nothing is ended for it.
  const fixed = fixture({ panel: true });
  fixed.task.orchestrator = { caps: {}, opened: 0 };
  fixed.board.panelChoice = () => false;
  await assert.rejects(fixed.resume({ openIn: "panel" }), /Only an orchestrator you added on a Claude account can move between the panel and a terminal\./);
  assert.deepEqual([fixed.calls, fixed.asked], [[], []]);
});
