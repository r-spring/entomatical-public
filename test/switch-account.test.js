// More → Switch account (and Start's ownership check), driven through the extension's real message handler with stand-ins for VS Code and the account modules.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const os = require("node:os");

// The real Board's tests below use a throwaway home folder. out/sessions.js fixes ~/.claude and ~/.claude-accounts when it is first
// loaded (the stand-in extension loads it through out/profiles.js), so it is loaded here, under that home, before anything else:
// no test in this file reads or writes the real account folders.
const realHome = fs.mkdtempSync(path.join(os.tmpdir(), "entomatical-switch-home-"));
test.after(() => fs.rmSync(realHome, { recursive: true, force: true }));
{
  const fakeHome = test.mock.method(os, "homedir", () => realHome);
  require("../out/sessions.js");
  fakeHome.mock.restore();
}

const HOME = path.resolve("/home-test");
const DIRS = { main: "", alternate: path.join(HOME, ".claude-accounts", "alternate"), organization: path.join(HOME, ".claude-accounts", "organization") };
// What this machine had on 28 October 2026: ~/.claude and alternate both logged into one email, organization another, plus Codex.
const ACCOUNTS = [
  { name: "personal@example.com (~/.claude)", configDir: DIRS.main },
  { name: "personal@example.com (alternate)", configDir: DIRS.alternate },
  { name: "team@example.com", configDir: DIRS.organization },
  { name: "Codex · team@example.com", configDir: "", provider: "codex" },
];
const ROWS = [
  { configDir: DIRS.main, loggedIn: true, email: "personal@example.com", plan: "max", usage: { fiveHour: 100, week: 49 } },
  { configDir: DIRS.alternate, loggedIn: true, email: "personal@example.com", plan: "max", usage: { fiveHour: 100, week: 50 } },
  { configDir: DIRS.organization, loggedIn: true, email: "team@example.com", plan: "max", usage: { fiveHour: 4, week: 25 } },
  { configDir: path.join(HOME, ".codex"), provider: "codex", loggedIn: true, email: "team@example.com", usage: { week: 20 } },
];

// listed: session ids the CLI lists as live (sessions/<pid>.json), which includes the board's own terminals. exits: a stopped session
// leaves that list once its process exits and the board rescans; false = it never does.
// owner: false is a window that does not hold the board, where the real switchAccount refuses (mustOwn). panelDeclined: false leaves
// the profile unanswered on "Open Entomatical tasks in the Claude Code panel?", so Start would ask it.
// tabs: editor tabs as { label, viewType } (a webview's viewType, as VS Code reports it); closed ones are logged in order with the runs.
// others: the board's other cards (their titles matter to which Claude tab is this card's).
// started: the live background sessions the card started (F41), as Board.backgroundToMove lists them. steps: what the board was
// asked to end, move, switch and run, in order. refusal: what Board.endAndMoveBackground throws when one of them does not end, and
// Board.endBackgroundToResume for the card's own. panel: the Claude panel is on (claudeCode.claudeProcessWrapper is this build's wrapper).
function fixture({ task, pick, answer, configDirOf, running = false, listed = [], exits = true, owner = true, panelDeclined = true, tabs = [], others = [], started = [], refusal, realBoard, panel = false }) {
  const log = { picks: undefined, pickOptions: undefined, warnings: [], errors: [], switched: [], ran: [], infos: [], stopped: 0, killed: 0, rescans: 0, order: [], dialogs: 0, steps: [] };
  class TabInputWebview { constructor(viewType) { this.viewType = viewType; } }
  const group = { tabs: tabs.map((t) => ({ label: t.label, input: new TabInputWebview(t.viewType) })) };
  const vscode = {
    workspace: { getConfiguration: () => ({ get: (key, fallback) => (panel && key === "claudeProcessWrapper" ? extension.exports.wrapperForTest : fallback) }) },
    TabInputWebview,
    window: {
      showQuickPick: async (items, options) => { log.picks = items; log.pickOptions = options; log.dialogs++; return pick && items.find(pick); },
      showOpenDialog: async () => { log.dialogs++; return undefined; },
      showInputBox: async () => { log.dialogs++; return undefined; },
      showWarningMessage: async (message, options, ...buttons) => { log.warnings.push({ message, detail: options?.detail, buttons }); return answer; },
      showErrorMessage: (m) => { log.errors.push(m); }, showInformationMessage: async (m) => { log.infos.push(m); },
      terminals: [],
      tabGroups: { all: [group], close: async (tab) => { group.tabs = group.tabs.filter((t) => t !== tab); log.order.push(["closed", tab.label]); return true; } },
    },
  };
  const stubs = {
    "./board": { Board: class {}, accounts: () => ACCOUNTS, paste: (t) => t },
    "./accounts": { accountRows: () => ROWS, rescan: async () => { log.rescans++; }, activeConfigDir: () => "" },
    "./sessions": { DEFAULT_DIR: path.join(HOME, ".claude"), sameFolder: (a, b) => path.resolve(a || path.join(HOME, ".claude")).toLowerCase() === path.resolve(b || path.join(HOME, ".claude")).toLowerCase() },
  };
  const filename = require.resolve("../out/extension.js");
  const extension = new Module(filename, module);
  extension.filename = filename;
  extension.require = (name) => (name === "vscode" ? vscode : name === "./profiles" ? require("../out/profiles.js") : name.startsWith("./") ? stubs[name] ?? {} : require(name));
  extension._compile(fs.readFileSync(filename, "utf8") + "\nmodule.exports.handleForTest = handle; module.exports.useStateForTest = (s) => { state = s; }; module.exports.wrapperForTest = WRAPPER;\n", filename);
  extension.exports.useStateForTest({ get: (key) => key === "panelDeclined" && panelDeclined });
  let live = running;
  const board = realBoard ?? {
    tasks: [task, ...others],
    accountList: () => ACCOUNTS,
    get: (id) => (id === task.id ? task : undefined),
    configDirOf: configDirOf ?? (() => { throw new Error(`Account ${task.account} is not available.`); }),
    own: () => (live ? [task.id] : []),
    live: () => (live ? [task.id] : []),
    refresh() {}, reconcile() {},
    waitingToStart: () => false,
    external: new Map(listed.map((id) => [id, { sessionId: id, pid: 1 }])),
    terminal: () => undefined,
    stop: () => { log.stopped++; live = false; },
    killSession: (t) => { log.killed++; board.external.delete(t.sessionId); return true; },
    ended: async () => { if (exits) board.external.delete(task.sessionId); return !live && !board.external.has(task.sessionId); },
    resetUnstarted: () => false,
    mustOwn: () => { if (!owner) throw new Error("Another VS Code window runs this repo's board."); },
    isOwner: () => owner,
    canSwitch: (t, name) => !!t.sessionId && ACCOUNTS.find((a) => a.name === name).provider !== t.provider, // the real one's refusals: see the real-Board test below
    switchAccount: (t, name) => { board.mustOwn(); log.switched.push(name); log.steps.push(["switched", name]); const other = ACCOUNTS.find((a) => a.name === name).provider !== t.provider; return t.sessionId && !other ? "resume" : "start"; },
    // F41, as the real Board answers: a session whose file says kind "bg" is a background session.
    background: (t) => { const s = t.sessionId ? board.external.get(t.sessionId) : undefined; return s?.kind === "bg" ? s : undefined; },
    backgroundToMove: () => started,
    endBackground: async (_owner, sessions) => {
      log.steps.push(["ended", sessions.map((s) => s.sessionId)]);
      if (exits) for (const s of sessions) board.external.delete(s.sessionId);
      return exits ? [] : sessions.map((session) => ({ session }));
    },
    endAndMoveBackground: async (_owner, sessions, name) => {
      if (sessions.length && refusal) throw new Error(refusal); // one did not end: nothing was moved
      if (sessions.length) log.steps.push(["ended and moved", sessions.map((s) => s.sessionId), name]);
      return [];
    },
    // Resume's step for a live, idle background session, as the real Board takes it: ended, or the reason it was not.
    endBackgroundToResume: async (t) => {
      const s = board.terminal(t) ? undefined : board.background(t);
      if (!s || s.status === "busy" || s.status === "waiting") return false;
      const [still] = await board.endBackground(t, [s]);
      if (still) throw new Error(refusal);
      return true;
    },
    update: (t, patch) => { Object.assign(t, patch); },
    canResumeInPanel: (t) => !!t.sessionId && !t.provider,
    openInPanel: async (t, _historyDir, prompt) => { log.steps.push(["panel", t.id, prompt]); },
    resume: async (t) => { log.ran.push(["resume", t.id]); log.order.push(["resume", t.id]); log.steps.push(["resume", t.id]); return { show() {} }; },
    continueTask: async (t, inPanel) => { if (inPanel) await inPanel(); else await board.resume(t, "Resume."); },
    start: async (t) => { log.ran.push(["start", t.id]); return { show() {} }; },
  };
  return { log, board, run: (type = "switchAccount", extra = {}) => extension.exports.handleForTest(board, { type, id: task.id, ...extra }) };
}

test("Switch account works when the card's account no longer resolves, and lists every other account including Codex", async () => {
  const task = { id: "f511b5", title: "Limited", account: "[alternate's Gmail]", sessionId: "s1", status: "review" };
  const f = fixture({ task, pick: (i) => i.label === "team@example.com" });
  await f.run();
  assert.equal(f.log.rescans, 1);
  assert.deepEqual(f.log.picks.map((i) => i.label), ACCOUNTS.map((a) => a.name)); // the unresolved account excludes nothing
  assert.match(f.log.picks.find((i) => i.label.startsWith("Codex")).description, /Codex · starts a new conversation/);
  assert.equal(f.log.picks.find((i) => i.label === "team@example.com").detail, "5-hour 4% · weekly 25%"); // a Max account whose reading has a 5-hour figure shows it (F57)
  assert.deepEqual(f.log.warnings, []); // same provider, not running: no confirmation needed
  assert.deepEqual(f.log.switched, ["team@example.com"]);
  assert.deepEqual(f.log.ran, [["resume", "f511b5"]]);
});

test("Switch account leaves out the card's own folder and warns where a folder shares its login and limit", async () => {
  const task = { id: "t2", title: "On main", account: "personal@example.com (~/.claude)", status: "queued" };
  const f = fixture({ task, configDirOf: () => DIRS.main, pick: (i) => i.label === "team@example.com" });
  await f.run();
  assert.deepEqual(f.log.picks.map((i) => i.label), ["personal@example.com (alternate)", "team@example.com", "Codex · team@example.com"]);
  assert.match(f.log.picks[0].description, /same login as this task's account, so the same limit/);
  assert.doesNotMatch(f.log.picks[1].description, /same login/);
  assert.deepEqual(f.log.ran, [["start", "t2"]]); // a queued task starts on the new account
});

test("Moving a started Claude task to Codex asks first, then starts a new session; declining changes nothing", async () => {
  const task = { id: "t3", title: "Started", account: "team@example.com", sessionId: "s3", status: "review" };
  const declined = fixture({ task, configDirOf: () => DIRS.organization, pick: (i) => i.label.startsWith("Codex"), answer: undefined });
  await declined.run();
  assert.equal(declined.log.warnings.length, 1);
  assert.deepEqual(declined.log.warnings[0].buttons, ["Start new session"]);
  assert.match(declined.log.warnings[0].detail, /Codex cannot continue this conversation, so a new Codex session starts in the same worktree/);
  assert.deepEqual(declined.log.switched, []);
  const accepted = fixture({ task, configDirOf: () => DIRS.organization, pick: (i) => i.label.startsWith("Codex"), answer: "Start new session" });
  await accepted.run();
  assert.deepEqual(accepted.log.switched, ["Codex · team@example.com"]);
  assert.deepEqual(accepted.log.ran, [["start", "t3"]]);
});

test("A running session is stopped after confirmation before it moves; a Codex card is offered only Claude accounts", async () => {
  const task = { id: "t4", title: "Running", account: "team@example.com", sessionId: "s4", status: "running" };
  const f = fixture({ task, running: true, configDirOf: () => DIRS.organization, pick: (i) => i.label === "personal@example.com (alternate)", answer: "Stop and switch" });
  await f.run();
  assert.deepEqual(f.log.warnings.map((w) => w.buttons), [["Stop and switch"]]);
  assert.equal(f.log.stopped, 1);
  assert.deepEqual(f.log.ran, [["resume", "t4"]]);
  const codexTask = { id: "t5", title: "Codex task", account: "Codex · team@example.com", provider: "codex", status: "queued" };
  const c = fixture({ task: codexTask, configDirOf: () => "", pick: () => false });
  await c.run();
  assert.deepEqual(c.log.picks.map((i) => i.label), ACCOUNTS.filter((a) => !a.provider).map((a) => a.name));
});

test("Stop and switch works on the board's own terminal, which the CLI also lists as a live session; one open elsewhere is refused", async () => {
  const task = { id: "t6", title: "Own terminal", account: "team@example.com", sessionId: "s6", status: "running" };
  const own = fixture({ task, running: true, listed: ["s6"], configDirOf: () => DIRS.organization, pick: (i) => i.label === "personal@example.com (alternate)", answer: "Stop and switch" });
  await own.run();
  assert.deepEqual(own.log.warnings.map((w) => w.buttons), [["Stop and switch"]]);
  assert.equal(own.log.stopped, 1);
  assert.deepEqual(own.log.switched, ["personal@example.com (alternate)"]);
  assert.deepEqual(own.log.ran, [["resume", "t6"]]);
  // A process that never exits: a clear error, and the account is not changed.
  const stuck = fixture({ task, running: true, listed: ["s6"], exits: false, configDirOf: () => DIRS.organization, pick: (i) => i.label === "personal@example.com (alternate)", answer: "Stop and switch" });
  await assert.rejects(stuck.run(), /did not end within 10 seconds/);
  assert.deepEqual(stuck.log.switched, []);
  // Listed but not the board's own (a Claude panel or another window): refused before any confirmation.
  const elsewhere = fixture({ task, listed: ["s6"], configDirOf: () => DIRS.organization, pick: (i) => i.label === "personal@example.com (alternate)", answer: "Stop and switch" });
  await assert.rejects(elsewhere.run(), /open in another window/);
  assert.deepEqual([elsewhere.log.warnings, elsewhere.log.stopped, elsewhere.log.switched], [[], 0, []]);
});

// the user, 30 October 2026: picking the account is enough. A session open in this window's Claude panel (its CLI is a descendant of this
// extension host) is ended by the board after "Stop and switch", and the task resumes on the new account, in the panel when it is on.
test("Switch account ends a session open in this window's Claude panel itself, then resumes the task on the new account", async () => {
  const task = { id: "t7", title: "In the panel", account: "team@example.com", sessionId: "s7", status: "review", panel: true };
  const f = fixture({ task, listed: ["s7"], configDirOf: () => DIRS.organization, pick: (i) => i.label === "personal@example.com (alternate)", answer: "Stop and switch" });
  f.board.external.set("s7", { sessionId: "s7", pid: process.pid }); // this process stands in for the panel's CLI: its ancestry includes the extension host
  await f.run();
  assert.deepEqual(f.log.warnings.map((w) => w.buttons), [["Stop and switch"]]);
  assert.match(f.log.warnings[0].detail, /Claude panel is ended first/);
  assert.deepEqual([f.log.killed, f.log.stopped], [1, 0]);
  assert.deepEqual(f.log.switched, ["personal@example.com (alternate)"]);
  assert.deepEqual(f.log.ran, [["resume", "t7"]]);
  // Declining leaves the session running and the account unchanged.
  const no = fixture({ task, listed: ["s7"], configDirOf: () => DIRS.organization, pick: (i) => i.label === "personal@example.com (alternate)", answer: undefined });
  no.board.external.set("s7", { sessionId: "s7", pid: process.pid });
  await no.run();
  assert.deepEqual([no.log.killed, no.log.switched, no.log.ran], [0, [], []]);
});

// Seen on Windows, 31 October 2026 (Claude Code 2.1.314): the extension keeps one tab per session, and opening a session whose tab is
// still there only reveals that tab. After "Stop and switch" the old tab stayed with "Claude Code process exited with code 1" and
// nothing resumed until a message was typed there. The board now closes that tab once its session has ended, so the resume opens a
// new tab, which resumes at once on the new account. Only a single Claude tab with the session's title is closed (Claude shortens
// titles over 25 characters to 24 and "…"); none is closed when it is ambiguous.
test("Switch account closes the ended panel session's own Claude tab before resuming, so a new tab resumes on the new account", async () => {
  const title = "Panel task with a rather long title";
  const task = { id: "t8", title, account: "team@example.com", sessionId: "s8", status: "review", panel: true };
  const claude = "mainThreadWebview-claudeVSCodePanel";
  const tabs = [{ label: "Panel task with a rather…", viewType: claude }, { label: "Another session", viewType: claude },
    { label: "Panel task with a rather…", viewType: "mainThreadWebview-markdown.preview" }];
  const f = fixture({ task, listed: ["s8"], configDirOf: () => DIRS.organization, pick: (i) => i.label === "personal@example.com (alternate)", answer: "Stop and switch", tabs });
  f.board.external.set("s8", { sessionId: "s8", pid: process.pid });
  await f.run();
  assert.equal(f.log.killed, 1);
  assert.deepEqual(f.log.order, [["closed", "Panel task with a rather…"], ["resume", "t8"]]);
  // Two Claude tabs that could be this session's: neither is closed, and the task still resumes.
  const twice = fixture({ task, listed: ["s8"], configDirOf: () => DIRS.organization, pick: (i) => i.label === "personal@example.com (alternate)", answer: "Stop and switch",
    tabs: [{ label: title.slice(0, 24) + "…", viewType: claude }, { label: title, viewType: claude }] });
  twice.board.external.set("s8", { sessionId: "s8", pid: process.pid });
  await twice.run();
  assert.deepEqual(twice.log.order, [["resume", "t8"]]);
  // A running terminal session has no Claude tab to close.
  const term = fixture({ task: { ...task, panel: undefined }, running: true, configDirOf: () => DIRS.organization, pick: (i) => i.label === "personal@example.com (alternate)", answer: "Stop and switch",
    tabs: [{ label: title, viewType: claude }] });
  await term.run();
  assert.deepEqual(term.log.order, [["resume", "t8"]]);
});

test("Switch account in a window that does not hold the board refuses before stopping anything", async () => {
  const task = { id: "t7", title: "Running elsewhere-owned", account: "team@example.com", sessionId: "s7", status: "running" };
  const f = fixture({ task, running: true, owner: false, configDirOf: () => DIRS.organization, pick: (i) => i.label === "personal@example.com (alternate)", answer: "Stop and switch" });
  await assert.rejects(f.run(), /Another VS Code window runs this repo's board/);
  // Before: "Stop and switch" ended the session, waited for it, and only then switchAccount refused.
  assert.deepEqual([f.log.stopped, f.log.switched, f.log.ran], [0, [], []]);
});

// F45, found on Windows on 31 October 2026: Start asked VS Code's panel question first and was refused only after, so Use panel in a
// window that does not own the board set that profile's claudeCode.claudeProcessWrapper and then started nothing.
test("Delete in a window that does not hold the board refuses before asking to confirm (F45)", async () => {
  const task = { id: "t9", title: "Delete elsewhere-owned", account: "team@example.com", status: "queued" };
  const f = fixture({ task, owner: false });
  await assert.rejects(f.run("delete"), /Another VS Code window runs this repo's board/);
  assert.deepEqual(f.log.warnings, []);
});

// F45 review, 4 November 2026: each of these asked a question, opened a dialog or ran a long Fable call before the refusal.
test("Merge, Discard, Add task with the Fable rule, Accept/close result and Approve scope in a window that does not hold the board refuse before any dialog", async () => {
  const task = { id: "t10", title: "Elsewhere-owned", account: "team@example.com", status: "review", branch: "task/t10", worktree: "/nowhere",
    workflow: { attempt: "a1", outcome: "pending", resources: [], scope: { operations: ["read"], sources: [], destinations: [], toolVersion: "1", bounds: "b" } } };
  for (const [type, extra] of [["merge"], ["discard"], ["create", { prompt: "p", autoRule: true }], ["closeStep"], ["approveScope"]]) {
    const f = fixture({ task, owner: false, answer: "Merge" });
    await assert.rejects(f.run(type, extra), /Another VS Code window runs this repo's board/, type); // before: a dialog first, or (create) a TypeError from the Fable call's stand-in
    assert.deepEqual([f.log.warnings, f.log.dialogs], [[], 0], type);
  }
});

test("Switch account offers a found Claude session only Claude accounts: it cannot change provider", async () => {
  const task = { id: "t11", title: "Found", account: "team@example.com", sessionId: "s11", status: "review", adopted: true };
  const f = fixture({ task, configDirOf: () => DIRS.organization, pick: () => false });
  await f.run();
  assert.deepEqual(f.log.picks.map((i) => i.label), ["personal@example.com (~/.claude)", "personal@example.com (alternate)"]); // before: Codex too, then refused after any Stop
});

test("Switch account closes a Claude tab only when its label fits this card's title and no other card's; otherwise it says to close it", async () => {
  const task = { id: "t12", title: "Fix the login page header", account: "team@example.com", sessionId: "s12", status: "review", panel: true };
  const claude = "mainThreadWebview-claudeVSCodePanel";
  const tabs = [{ label: "Fix the login page header", viewType: claude }];
  const base = { task, listed: ["s12"], configDirOf: () => DIRS.organization, pick: (i) => i.label === "personal@example.com (alternate)", answer: "Stop and switch", tabs };
  // A shortened label that also fits another card's title could be that card's session: closing it would end that session.
  const shared = fixture({ ...base, tabs: [{ label: "Fix the login page heade…", viewType: claude }], others: [{ id: "o1", title: "Fix the login page header colours", sessionId: "so1" }] });
  shared.board.external.set("s12", { sessionId: "s12", pid: process.pid });
  shared.board.external.set("so1", { sessionId: "so1", pid: process.pid }); // that card's session is live: the tab could be its
  await shared.run();
  assert.deepEqual(shared.log.order, [["resume", "t12"]]); // before: closed
  assert.match(shared.log.infos.join("\n"), /close the old Claude tab of "Fix the login page header" yourself/);
  // A panel card whose session already died: its lingering tab is closed too, so the resume opens a new tab.
  const dead = fixture({ ...base, listed: [] });
  await dead.run();
  assert.deepEqual(dead.log.order, [["closed", "Fix the login page header"], ["resume", "t12"]]); // before: left open
  assert.deepEqual(dead.log.infos, []);
  // Another card that fits the label but has no live session cannot own the tab: closing it ends nothing, so it is closed.
  const idle = fixture({ ...base, tabs: [{ label: "Fix the login page heade…", viewType: claude }], others: [{ id: "o2", title: "Fix the login page header colours" }] });
  idle.board.external.set("s12", { sessionId: "s12", pid: process.pid });
  await idle.run();
  assert.deepEqual(idle.log.order[0], ["closed", "Fix the login page heade…"]);
});

// The stand-in board above answers canSwitch itself, which is how a refusal after the Stop slipped through: this one is the real Board.
// The real Board in the throwaway home (top of the file) and a repository of its own. One stand-in for VS Code serves every call:
// out/board.js keeps the one it was first loaded with.
class EventEmitter { listeners = []; event = (l) => (this.listeners.push(l), { dispose() {} }); fire(e) { for (const l of this.listeners) l(e); } dispose() {} }
const boardVscode = { EventEmitter, ThemeIcon: class {}, window: { terminals: [], onDidCloseTerminal: () => ({ dispose() {} }), showWarningMessage: async () => undefined } };
async function withRealBoard(work) {
  const home = realHome;
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "entomatical-switch-repo-"));
  const env = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = process.env.USERPROFILE = home; // the real board reads account folders under the home folder
  boardVscode.window.terminals.length = 0;
  const load = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? boardVscode : load.call(this, request, ...rest); };
  let board;
  try {
    const { Board } = require("../out/board.js");
    board = new Board(repo, path.join(repo, "none", "hook.js"), path.join(repo, "hookdir"));
    await work({ board, repo, home, boardVscode });
  } finally {
    board?.dispose();
    Module._load = load;
    process.env.HOME = env.HOME; process.env.USERPROFILE = env.USERPROFILE;
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

test("Switch account against the real Board: a move it would refuse is refused before the confirmation, and the running session keeps running", async () => {
  await withRealBoard(async ({ board, repo, boardVscode }) => {
    const own = ACCOUNTS.find((a) => a.name === "team@example.com");
    board.accountList = () => ACCOUNTS;
    board.accountFolderList = () => [DIRS.organization];
    const task = board.add("Running here", "p", own.name);
    board.update(task, { sessionId: "s13", worktree: repo, status: "running" });
    let disposed = false;
    const term = { name: `En ${task.id}`, exitStatus: undefined, dispose: () => { disposed = true; term.exitStatus = { code: 0 }; } };
    boardVscode.window.terminals.push(term); // the board's own terminal: own() lists the task
    assert.deepEqual(board.own(), [task.id]);
    const f = fixture({ task, realBoard: board, pick: (i) => {
      if (i.label !== "personal@example.com (alternate)") return false;
      board.accountList = () => [own]; // account signed out after it was listed, before the switch
      return true;
    }, answer: "Stop and switch" });
    await assert.rejects(f.run(), /personal@example.com \(alternate\) is not signed in/);
    assert.deepEqual([f.log.warnings, disposed, task.account], [[], false, own.name]); // before: "Stop and switch" asked and the session stopped, then refused
  });
});

// ---- F41, 26 November 2026: a card's background sessions move with it ----
// A background session is a separate CLI under Claude Code's daemon (session file kind "bg"). It runs in the worktree of the card
// whose session started it, with that card's hooks file, on the account the card had then. Seen on Windows: card b7f3f9 was moved
// to another account, its three background sessions stayed on the old one at "You've hit your weekly limit", and Switch account on
// the found card of one answered "This session is open in another window. Close it there, then switch." No other window had it.

test("F41: Switch account on a card that started background sessions says how many will be stopped, then ends and moves them before the card", async () => {
  const to = "personal@example.com (alternate)";
  const task = { id: "t20", title: "Parent", account: "team@example.com", sessionId: "s20", status: "review" };
  const started = [{ sessionId: "bg1", pid: 1, kind: "bg" }, { sessionId: "bg2", pid: 1, kind: "bg" }];
  const f = fixture({ task, started, configDirOf: () => DIRS.organization, pick: (i) => i.label === to, answer: "Stop and switch" });
  await f.run();
  assert.deepEqual(f.log.warnings.map((w) => w.buttons), [["Stop and switch"]]); // before: an idle card moved with no question, and its background sessions stayed behind
  assert.match(f.log.warnings[0].detail, /^2 background sessions it started will be stopped and moved to the new account too\. Press Resume on a moved card to continue it\.$/);
  assert.deepEqual(f.log.steps, [["ended and moved", ["bg1", "bg2"], to], ["switched", to], ["resume", "t20"]]);
  // One session: singular. Declining stops and moves nothing.
  const no = fixture({ task, started: started.slice(0, 1), configDirOf: () => DIRS.organization, pick: (i) => i.label === to, answer: undefined });
  await no.run();
  assert.match(no.log.warnings[0].detail, /^1 background session it started will be stopped/);
  assert.deepEqual(no.log.steps, []);
  // A running card: its own session is stopped first, then its background sessions, then it moves.
  const busy = fixture({ task: { ...task, status: "running" }, running: true, started, configDirOf: () => DIRS.organization, pick: (i) => i.label === to, answer: "Stop and switch" });
  await busy.run();
  assert.match(busy.log.warnings[0].detail, /^Its running session is stopped first\. 2 background sessions it started will be stopped/);
  assert.deepEqual([busy.log.stopped, busy.log.steps], [1, [["ended and moved", ["bg1", "bg2"], to], ["switched", to], ["resume", "t20"]]]);
});

test("F41: Switch account on a found card that is a background session ends it itself and resumes it; a session in another window is still refused", async () => {
  const to = "personal@example.com (alternate)";
  const task = { id: "t21", title: "batch-review", account: "team@example.com", sessionId: "s21", status: "review", adopted: true };
  const base = { task, listed: ["s21"], configDirOf: () => DIRS.organization, pick: (i) => i.label === to, answer: "Stop and switch" };
  const bg = (f) => (f.board.external.set("s21", { sessionId: "s21", pid: 1, kind: "bg", jobId: "s21" }), f); // pid 1: no child of this window
  const f = bg(fixture(base));
  await f.run(); // before: "This session is open in another window. Close it there, then switch."
  assert.deepEqual(f.log.warnings.map((w) => [w.buttons, w.detail]), [[["Stop and switch"], "Its background session is stopped first, and the task resumes on the new account."]]);
  assert.deepEqual([f.log.killed, f.log.stopped], [0, 0]); // ended as a background session, not as a panel's or a terminal's
  assert.deepEqual(f.log.steps, [["ended", ["s21"]], ["switched", to], ["resume", "t21"]]);
  // Declined: it keeps running where it is.
  const no = bg(fixture({ ...base, answer: undefined }));
  await no.run();
  assert.deepEqual(no.log.steps, []);
  // It never ends: a clear error, and the account is not changed.
  const stuck = bg(fixture({ ...base, exits: false }));
  await assert.rejects(stuck.run(), /The session did not end within 10 seconds\. Stop it, then switch again\./);
  assert.deepEqual(stuck.log.switched, []);
  // Unchanged: a session that is not the board's own, not this window's and not a background session is refused with the same words.
  const elsewhere = fixture(base);
  elsewhere.board.external.set("s21", { sessionId: "s21", pid: 1, kind: "interactive" });
  await assert.rejects(elsewhere.run(), { message: "This session is open in another window. Close it there, then switch." });
  assert.deepEqual([elsewhere.log.warnings, elsewhere.log.steps], [[], []]);
});

/** A process that stays until it is ended: stands in for a background session's CLI. */
function sleeper(t) {
  const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => { try { child.kill(); } catch { /* already gone */ } });
  return child;
}
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const gone = async (pid) => { for (let i = 0; i < 50 && isAlive(pid); i++) await new Promise((r) => setTimeout(r, 100)); return !isAlive(pid); };
const jsonl = (...lines) => lines.map((l) => JSON.stringify(l) + "\n").join("");

/**
 * Two Claude account folders, a card on the first one whose session started background sessions bg1 (has a prompt, so a found
 * card) and bg2 (no prompt yet, so no card), and bg3 in the same worktree, which another session started.
 */
function backgroundFixture(t, { board, repo, home }, started = [1, 2]) {
  const { transcriptPath } = require("../out/sessions.js");
  const A = path.join(home, ".claude-accounts", `a-${path.basename(repo)}`), B = path.join(home, ".claude-accounts", `b-${path.basename(repo)}`);
  const accounts = [{ name: "a@example.test", configDir: A }, { name: "b@example.test", configDir: B }];
  board.accountList = () => accounts;
  board.accountFolderList = () => [A, B];
  const parent = board.add("Parent", "p", accounts[0].name);
  const id = (n) => `${n}0000000-0000-4000-8000-00000000000${n}`;
  board.update(parent, { sessionId: id(9), worktree: repo, status: "review" });
  const conversation = (session, ...lines) => {
    const file = transcriptPath(A, repo, session);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, jsonl(...lines));
  };
  conversation(id(9), { type: "user", message: { role: "user", content: "p" } });
  // The start a session file names. On Linux the process's real one, which liveSessions compares itself; elsewhere any digits do.
  const startOf = (pid) => {
    if (process.platform !== "linux") return String(pid * 1000 + 7);
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  };
  // What this OS reads as a process's start now: the file's own (still that process) unless a test says otherwise. `undefined`:
  // it cannot be read. A different number: the pid went to another process.
  const reads = new Map();
  board.processStart = async (pid) => (reads.has(pid) ? reads.get(pid) : startOf(pid));
  const live = (n, prompt) => {
    const child = sleeper(t);
    fs.mkdirSync(path.join(A, "sessions"), { recursive: true });
    fs.writeFileSync(path.join(A, "sessions", `${child.pid}.json`), JSON.stringify({ pid: child.pid, sessionId: id(n), cwd: repo, status: "idle", kind: "bg", jobId: id(n).slice(0, 8), agent: "general-purpose", procStart: startOf(child.pid) }));
    conversation(id(n), prompt ? { type: "user", message: { role: "user", content: prompt } } : { type: "summary", summary: "nothing asked yet" });
    return child;
  };
  const children = { bg1: live(1, "review batch b06"), bg2: live(2), bg3: live(3, "another card's work") };
  fs.mkdirSync(path.dirname(board.eventsFile(parent.id)), { recursive: true });
  fs.writeFileSync(board.eventsFile(parent.id), jsonl(...[id(9), ...started.map(id)].map((session_id) => ({ t: Date.now(), hook_event_name: "SessionStart", session_id }))));
  board.reconcile(parent); // one scan: the found cards appear
  const card = (n) => board.tasks.find((c) => c.sessionId === id(n));
  const stopped = [];
  // `claude stop <id>` as the daemon answers it: the session's process ends.
  board.stopBackground = async (s) => { stopped.push(s.jobId); Object.values(children).find((c) => c.pid === s.pid).kill(); return true; };
  return { A, B, accounts, parent, id, children, card, stopped, reads, startOf, at: (dir, n) => transcriptPath(dir, repo, id(n)) };
}

test("F41: the real Board ends the background sessions a card started, moves their conversations and found cards with it, and leaves another session's alone", async (t) => {
  await withRealBoard(async (real) => {
    const { board } = real;
    const x = backgroundFixture(t, real);
    assert.deepEqual([x.card(1)?.adopted, x.card(2), x.card(3)?.adopted], [true, undefined, true]); // bg2 has no prompt yet: no card
    const ran = [];
    board.continueTask = async (task) => { ran.push(task.id); };
    const f = fixture({ task: x.parent, realBoard: board, pick: (i) => i.label === "b@example.test", answer: "Stop and switch" });
    await f.run();
    assert.match(f.log.warnings[0].detail, /^2 background sessions it started will be stopped/); // bg3 is not this card's
    assert.deepEqual(x.stopped.sort(), [x.id(1).slice(0, 8), x.id(2).slice(0, 8)]);
    assert.deepEqual([isAlive(x.children.bg1.pid), isAlive(x.children.bg2.pid), isAlive(x.children.bg3.pid)], [false, false, true]);
    // The found card is on the new account with its conversation, stopped and waiting for Resume; the board did not start it again.
    const moved = x.card(1);
    assert.deepEqual([moved.account, moved.configDir, moved.transcript, moved.status, moved.interrupted], ["b@example.test", x.B, x.at(x.B, 1), "review", true]);
    assert.ok(fs.existsSync(x.at(x.B, 1)) && fs.existsSync(x.at(x.B, 2))); // bg2 has no card: its conversation still moved
    assert.equal(fs.existsSync(x.at(x.B, 3)), false);
    assert.notEqual(x.card(3).account, "b@example.test");
    // Then the card itself, as before.
    assert.deepEqual([x.parent.account, x.parent.configDir, fs.existsSync(x.at(x.B, 9)), ran], ["b@example.test", x.B, true, [x.parent.id]]);
    // Long after, with its process gone, the moved card is still in Review for Resume: not Done as a closed found session.
    moved.updatedAt = new Date(Date.now() - 60_000).toISOString();
    board.reconcile(moved);
    assert.deepEqual([moved.status, moved.interrupted, moved.ended], ["review", true, undefined]);
    // A second move, back to the first account: bg3 runs there already and is not this card's, so nothing is stopped.
    assert.deepEqual(board.backgroundToMove(x.parent, "a@example.test"), []);
  });
});

// Review of 91033820 (card 513679), finding 1. On Windows a session file left under a pid that went to another program still
// reads as live, and a daemon that crashed leaves exactly that while `claude stop` fails. Before: the board ended whatever had the pid.
test("F41: a failed `claude stop` ends a process by pid only while it is still that session's process", async (t) => {
  await withRealBoard(async (real) => {
    const { board } = real;
    const x = backgroundFixture(t, real);
    const b = "b@example.test", bg1 = x.children.bg1.pid, bg2 = x.children.bg2.pid;
    const sessions = board.backgroundToMove(x.parent, b);
    assert.deepEqual(sessions.map((s) => [s.sessionId, s.kind, s.jobId]).sort(), [1, 2].map((n) => [x.id(n), "bg", x.id(n).slice(0, 8)]));
    board.stopBackground = async () => false; // an older CLI, or a daemon that has gone
    // bg1's start cannot be read: neither ended nor passed over, and the refusal says so. bg2 is still its process: ended.
    x.reads.set(bg1, undefined);
    await assert.rejects(board.endAndMoveBackground(x.parent, sessions, b, 4000), // long enough for taskkill to end bg2 on Windows
      { message: `Background session "review batch b06" (${x.id(1).slice(0, 8)}) was not ended: Entomatical could not confirm that process ${bg1} is still that session. Nothing was moved. Stop it in Claude Code, then switch again.` });
    assert.deepEqual([isAlive(bg1), await gone(bg2)], [true, true]); // before: bg1 was ended by its pid alone
    assert.deepEqual([x.card(1).account, x.card(1).configDir, fs.existsSync(x.at(x.B, 1)), fs.existsSync(x.at(x.B, 2)), x.parent.account],
      [undefined, undefined, false, false, "a@example.test"]);
    // bg1's pid is another process's now (it started at another time): not ended, and its file is no session any more, so the move goes on.
    x.reads.set(bg1, String(Number(x.startOf(bg1)) + 5_000_000));
    const cards = await board.endAndMoveBackground(x.parent, board.backgroundToMove(x.parent, b), b, 600);
    assert.deepEqual([isAlive(bg1), board.external.has(x.id(1))], [true, false]);
    assert.deepEqual([cards.map((c) => c.id), x.card(1).account, x.card(1).status, x.card(1).interrupted, fs.existsSync(x.at(x.B, 1))], [[x.card(1).id], b, "review", true, true]);
  });
});

// Finding 2 (card 1695a5): nobody has measured `claude stop` from the extension host. If it exits 0 and the process stays, the
// switch must not be refused again in the very case it exists for.
test("F41: a `claude stop` that reports success and ends nothing: the process is ended by pid halfway through the wait, and the move goes on", async (t) => {
  await withRealBoard(async (real) => {
    const { board } = real;
    const x = backgroundFixture(t, real);
    board.stopBackground = async () => true; // says yes, ends nothing
    const at = Date.now();
    // 8 s: half for the daemon's stop, and taskkill on a busy Windows machine took 1.8 s of the rest. Before: "did not end within 8 seconds".
    const cards = await board.endAndMoveBackground(x.parent, board.backgroundToMove(x.parent, "b@example.test"), "b@example.test", 8000);
    assert.ok(Date.now() - at >= 3900, "the daemon's stop gets half the wait first");
    assert.deepEqual([await gone(x.children.bg1.pid), await gone(x.children.bg2.pid), isAlive(x.children.bg3.pid)], [true, true, true]);
    assert.deepEqual([cards.map((c) => c.id), x.card(1).account, fs.existsSync(x.at(x.B, 1)), fs.existsSync(x.at(x.B, 2))], [[x.card(1).id], "b@example.test", true, true]);
  });
});

// Finding 3 (card 513679): when one does not end, nothing moves, but the ones that did end are no longer live. Before: about 10 s
// later their found cards went to Done, a second Switch account no longer listed them, and their conversations stayed behind.
test("F41: when one background session does not end, nothing has been moved and the ones that did end stay in Review, where Switch account still moves each", async (t) => {
  await withRealBoard(async (real) => {
    const { board } = real;
    const x = backgroundFixture(t, real, [1, 2, 3]); // this card started all three
    const b = "b@example.test", bg1 = x.children.bg1.pid;
    x.reads.set(bg1, undefined); // bg1 cannot be ended: its start cannot be read
    board.stopBackground = async (s) => { if (s.pid !== bg1) Object.values(x.children).find((c) => c.pid === s.pid).kill(); return true; };
    const error = await board.endAndMoveBackground(x.parent, board.backgroundToMove(x.parent, b), b, 600).then(() => undefined, (e) => e);
    assert.ok(error, "refused");
    assert.deepEqual([isAlive(bg1), x.card(1).account, x.card(3).account, x.parent.account, fs.existsSync(x.at(x.B, 1)), fs.existsSync(x.at(x.B, 3))],
      [true, undefined, undefined, "a@example.test", false, false]); // nothing moved
    const ended = x.card(3);
    ended.updatedAt = new Date(Date.now() - 60_000).toISOString();
    board.reconcile(ended);
    assert.deepEqual([ended.status, ended.interrupted, ended.ended], ["review", true, undefined]); // before: Done, as a closed found session
    assert.equal(error.message, `Background session "review batch b06" (${x.id(1).slice(0, 8)}) was not ended: Entomatical could not confirm that process ${bg1} is still that session. Nothing was moved. Stop it in Claude Code, then switch again.`
      + ` The background session that did end ("another card's work") waits in Review on its account: Switch account on that card moves it.`);
    // Switch account on that card moves it, as the message says.
    assert.equal(board.switchAccount(ended, b), "resume");
    assert.deepEqual([ended.account, ended.configDir, fs.existsSync(x.at(x.B, 3))], [b, x.B, true]);
  });
});

test("F41: when a background session does not end, the error says the card's own session was stopped and that Resume continues it", async () => {
  const to = "personal@example.com (alternate)";
  const task = { id: "t22", title: "Parent", account: "team@example.com", sessionId: "s22", status: "running" };
  const started = [{ sessionId: "bg1", pid: 1, kind: "bg" }];
  const refusal = 'Background session "x" (bg1) did not end within 10 seconds. Nothing was moved. Stop it in Claude Code, then switch again.';
  const base = { started, refusal, configDirOf: () => DIRS.organization, pick: (i) => i.label === to, answer: "Stop and switch" };
  const busy = fixture({ ...base, task, running: true });
  await assert.rejects(busy.run(), { message: `${refusal} "Parent" itself was stopped and is still on team@example.com: press Resume to continue it there.` }); // before: the refusal alone
  assert.deepEqual([busy.log.stopped, busy.log.switched], [1, []]);
  // An idle card had no session to stop: the refusal alone.
  const idle = fixture({ ...base, task: { ...task, status: "review" } });
  await assert.rejects(idle.run(), { message: refusal });
  assert.deepEqual([idle.log.stopped, idle.log.switched], [0, []]);
});

test("F41: a found card whose background session was stopped for an account move stays in Review, interrupted; once its session runs again it is an ordinary found card", async () => {
  await withRealBoard(async ({ board, repo, home }) => {
    const A = path.join(home, ".claude-accounts", `a-${path.basename(repo)}`);
    board.accountList = () => [{ name: "a@example.test", configDir: A }];
    board.accountFolderList = () => [A];
    const card = board.add("Stopped background session", "p", "a@example.test");
    const sessionId = "40000000-0000-4000-8000-000000000004";
    board.update(card, { adopted: true, sessionId, worktree: repo, status: "review", interrupted: true, stoppedForMove: true }, undefined, true); // as moveBackground leaves it
    const long = () => { card.updatedAt = new Date(Date.now() - 60_000).toISOString(); board.reconcile(card); };
    long();
    assert.deepEqual([card.status, card.interrupted, card.ended], ["review", true, undefined]); // before: Done, as a found session that was closed
    // Resumed: its session is live again, so the card mirrors it like any found card.
    const file = path.join(A, "sessions", `${process.pid}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, sessionId, cwd: repo, status: "idle", kind: "interactive" }));
    long();
    assert.deepEqual([card.status, card.interrupted, card.stoppedForMove], ["review", undefined, undefined]);
    // Closed by its user after that: Done, as before.
    fs.rmSync(file);
    long();
    assert.deepEqual([card.status, card.ended], ["done", true]);
  });
});

// ---- F41, step 6 (card b14f9e, 26 November 2026): Resume on a background session's card ----
// Seen on Windows after Switch account was fixed: Resume on found card b22735, whose session was a live, idle background session,
// answered "This session is open in another window. Resume it there." with the Claude panel on, and "This session is still running
// elsewhere. Close it there first." in a terminal. No window held it.

test("F41: Resume on a found card whose session is a live, idle background session ends it, then continues it in a terminal, or in the panel when it is on", async () => {
  const task = () => ({ id: "t30", title: "batch-review", account: "team@example.com", sessionId: "s30", status: "review", adopted: true });
  const bg = (f, more = {}) => (f.board.external.set("s30", { sessionId: "s30", pid: 1, kind: "bg", jobId: "s30", status: "idle", ...more }), f); // pid 1: no child of this window
  const f = bg(fixture({ task: task(), listed: ["s30"] }));
  await f.run("resume");
  assert.deepEqual(f.log.steps, [["ended", ["s30"]], ["resume", "t30"]]); // before: not ended, and the real Board then refused the resume
  // The Claude panel is on: ended, then reopened there with the prompt. Before: "This session is open in another window. Resume it there."
  const inPanel = bg(fixture({ task: task(), listed: ["s30"], panel: true }));
  await inPanel.run("resume");
  assert.deepEqual([inPanel.log.steps, inPanel.log.killed], [[["ended", ["s30"]], ["panel", "t30", "Resume."]], 0]);
  // It does not end: the board's reason, and nothing is resumed.
  const refusal = 'Background session "batch-review" (s30) did not end within 10 seconds. Stop it in Claude Code, then press Resume again.';
  const stuck = bg(fixture({ task: task(), listed: ["s30"], panel: true, exits: false, refusal }));
  await assert.rejects(stuck.run("resume"), { message: refusal });
  assert.deepEqual(stuck.log.steps, [["ended", ["s30"]]]);
  // Working, or waiting for input: not ended. As before, the card follows the session and Open is tried (no window has it to show).
  for (const [status, card] of [["busy", "running"], ["waiting", "needs-input"]]) {
    const busy = bg(fixture({ task: task(), listed: ["s30"], panel: true }), { status });
    await busy.run("resume");
    assert.deepEqual([busy.log.steps, busy.board.get("t30").status, busy.log.infos], [[], card, ["Entomatical: this session is running in another VS Code window or outside VS Code."]]);
  }
  // Unchanged: a session in another window (not a background session) keeps the old refusal, and is not ended.
  const elsewhere = bg(fixture({ task: task(), listed: ["s30"], panel: true }), { kind: "interactive" });
  await assert.rejects(elsewhere.run("resume"), { message: "This session is open in another window. Resume it there." });
  assert.deepEqual([elsewhere.log.steps, elsewhere.log.killed], [[], 0]);
});

/** Board terminals for the real Board: each launch is recorded, and `onLaunch` stands in for what the started CLI does. */
function boardTerminals(t, onLaunch = () => {}) {
  const launched = [];
  boardVscode.window.createTerminal = (options) => {
    launched.push(options);
    onLaunch(options);
    return { name: options.name, creationOptions: options, exitStatus: undefined, show() {}, sendText() {}, dispose() {} };
  };
  t.after(() => { delete boardVscode.window.createTerminal; });
  return launched;
}

test("F41: the real Board ends an idle background session for Resume and resumes its conversation on the card's account; one that does not end is refused with the reason", async (t) => {
  await withRealBoard(async (real) => {
    const { board } = real;
    const x = backgroundFixture(t, real);
    const card = x.card(1), pid = x.children.bg1.pid, job = x.id(1).slice(0, 8);
    board.update(card, { account: "a@example.test" }); // a found card names the account its session runs on
    assert.equal(board.idleBackground(card), true); // so the card offers Resume in place of Open (test/background-resume-webview.test.js)
    let seen;
    const launched = boardTerminals(t, () => {
      seen = { alive: isAlive(pid), listed: board.external.has(card.sessionId), card: [card.status, card.interrupted, card.stoppedForMove] };
      // The resumed CLI's own hook: the turn "Resume." has started.
      fs.appendFileSync(board.eventsFile(card.id), jsonl({ t: Date.now(), hook_event_name: "UserPromptSubmit", session_id: card.sessionId }));
    });
    // It cannot be ended (its process start cannot be read, and `claude stop` fails): refused with the reason, and it keeps running.
    const stop = board.stopBackground;
    board.stopBackground = async () => false;
    x.reads.set(pid, undefined);
    await assert.rejects(board.endBackgroundToResume(card, 600), // Resume's own wait is 10 s
      { message: `Background session "review batch b06" (${job}) was not ended: Entomatical could not confirm that process ${pid} is still that session. Stop it in Claude Code, then press Resume again.` });
    assert.deepEqual([isAlive(pid), launched.length, card.stoppedForMove], [true, 0, undefined]);
    // It can: the daemon is asked, the session leaves the list, and only then the conversation is resumed in a board terminal.
    board.stopBackground = stop;
    x.reads.delete(pid);
    await fixture({ task: card, realBoard: board }).run("resume"); // before: "This session is still running elsewhere. Close it there first."
    assert.deepEqual(x.stopped, [job]);
    assert.deepEqual(seen, { alive: false, listed: false, card: ["review", true, true] }); // in Review, interrupted, until its session runs again: not Done as a closed found session
    assert.deepEqual([launched.length, launched[0].shellArgs.slice(0, 2), launched[0].shellArgs.slice(-2), launched[0].env.CLAUDE_CONFIG_DIR, launched[0].cwd],
      [1, ["--resume", x.id(1)], ["--", "Resume."], x.A, real.repo]);
    assert.equal(board.idleBackground(card), false); // ended: no background session of its own any more
    assert.deepEqual([isAlive(x.children.bg2.pid), isAlive(x.children.bg3.pid)], [true, true]); // the other background sessions are not this card's
  });
});

// Unchanged: a session a window or a terminal holds is not the board's to end.
test("F41: Resume on a found card whose live session is not a background session keeps the old refusal and ends nothing", async (t) => {
  await withRealBoard(async (real) => {
    const { board } = real;
    const x = backgroundFixture(t, real);
    const card = x.card(1), pid = x.children.bg1.pid;
    const file = path.join(x.A, "sessions", `${pid}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), kind: "interactive", jobId: undefined }));
    board.rescan();
    assert.equal(board.idleBackground(card), false); // its card keeps Open
    const launched = boardTerminals(t);
    await assert.rejects(fixture({ task: card, realBoard: board }).run("resume"), { message: "This session is still running elsewhere. Close it there first." });
    assert.deepEqual([isAlive(pid), x.stopped, launched.length], [true, [], 0]);
  });
});

// The refusals a live background session still meets (a follow-up, a prompt the board sends, Open in the panel, Rename) said
// "close it there" or "another window". They now say what the session is and what works; every other session keeps the old words.
test("F41: the refusals for a live background session say what it is and what works; every other session keeps the old words", async (t) => {
  await withRealBoard(async (real) => {
    const { board } = real;
    const x = backgroundFixture(t, real);
    const card = x.card(1), pid = x.children.bg1.pid, job = x.id(1).slice(0, 8);
    const launched = boardTerminals(t);
    const file = path.join(x.A, "sessions", `${pid}.json`), written = JSON.parse(fs.readFileSync(file, "utf8"));
    const as = (patch) => { fs.writeFileSync(file, JSON.stringify({ ...written, ...patch })); board.rescan(); };
    // Each refusal in src/board.ts a Claude card can reach: a resume in a terminal, Open in the panel, a hidden (headless) follow-up.
    const each = async (message) => {
      await assert.rejects(board.resume(card, "A follow-up."), { message });
      await assert.rejects(board.openInPanel(card), { message });
      assert.throws(() => board.launchHeadless(card, true, "A follow-up."), { message });
    };
    await each(`This is a Claude Code background session (${job}). Resume or Switch account on the board stops it and continues it here.`); // before: "This session is still running elsewhere. Close it there first."
    // Working or waiting for input: Resume does not end that one, so only Switch account is named.
    as({ status: "busy" });
    await each(`This is a Claude Code background session (${job}) that is working. Switch account on the board stops it and continues it here.`);
    as({ status: "waiting" });
    await each(`This is a Claude Code background session (${job}) that is waiting for input. Switch account on the board stops it and continues it here.`);
    // A session a window or a terminal holds: the old words exactly.
    as({ kind: "interactive", jobId: undefined });
    await each("This session is still running elsewhere. Close it there first.");
    assert.deepEqual([launched.length, isAlive(pid), x.stopped], [0, true, []]); // nothing was started or ended
  });
  // Rename, in the extension: the same sentence, and when Rename works.
  const task = { id: "t31", title: "batch-review", account: "team@example.com", sessionId: "s31", status: "review", adopted: true };
  const sentence = "This is a Claude Code background session (s31). Resume or Switch account on the board stops it and continues it here.";
  const f = fixture({ task, listed: ["s31"] });
  f.board.external.set("s31", { sessionId: "s31", pid: 1, kind: "bg", jobId: "s31", status: "idle" });
  f.board.backgroundRefusal = (card) => (f.board.background(card) ? sentence : undefined);
  await assert.rejects(f.run("rename"), { message: `${sentence} Then rename it.` }); // before: "This session runs in another window. Rename it there; …"
  f.board.external.set("s31", { sessionId: "s31", pid: 1, kind: "interactive" });
  await assert.rejects(f.run("rename"), { message: "This session runs in another window. Rename it there; Entomatical will pick up its new name." });
  assert.equal(f.log.dialogs, 0);
});

// Finding 2 of the live check (26 November 2026): a found card has no model of its own, so a Haiku background session the board
// moved or resumed continued on the account's default model.
test("F41: a found card with no model is resumed on the model its saved conversation last used, when it is one of the board's", async (t) => {
  await withRealBoard(async (real) => {
    const { board } = real;
    const x = backgroundFixture(t, real);
    const { claudeModelId } = require("../out/models.js");
    const card = x.card(1), parent = x.parent;
    const said = (n, model) => fs.appendFileSync(x.at(x.A, n), jsonl({ type: "assistant", message: { role: "assistant", model, content: [{ type: "text", text: "ok" }] } }));
    // What a launch of the card hands Claude Code: the model in its settings file (terminal, panel and hidden launches all read it).
    const handed = (task) => { board.writeHooks(task); return JSON.parse(fs.readFileSync(board.hooksFile(task.id), "utf8")).model; };
    assert.equal(handed(card), undefined); // nothing answered yet: the account's default, as before
    said(1, "claude-opus-5-5");
    said(1, "claude-haiku-4-5-20251001");
    assert.deepEqual([handed(card), card.model], [claudeModelId("haiku"), undefined]); // before: undefined, so the account's default model. The family's current id, as for any card; not saved on the card
    said(1, "claude-fable-5-2");
    assert.equal(handed(card), claudeModelId("fable")); // read again at each launch: a model picked later in the session is kept
    said(1, "some-other-model");
    assert.equal(handed(card), undefined); // not one the board can name: as before
    // Unchanged: a card with a model of its own, and a board card without one (its model is the account's default by choice).
    said(1, "claude-haiku-5-5");
    card.model = "sonnet";
    assert.equal(handed(card), claudeModelId("sonnet"));
    said(9, "claude-haiku-5-5");
    assert.deepEqual([parent.adopted, handed(parent)], [undefined, undefined]);
  });
});

test("Start in a window that does not hold the board refuses before asking about the Claude Code panel", async () => {
  const task = { id: "t8", title: "Queued elsewhere-owned", account: "team@example.com", status: "queued" };
  const f = fixture({ task, owner: false, panelDeclined: false });
  await assert.rejects(f.run("start"), /Another VS Code window runs this repo's board/);
  assert.deepEqual([f.log.infos, f.log.ran], [[], []]);
});
