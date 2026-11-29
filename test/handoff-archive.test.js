// F129: a handoff doc archives itself when the card started from it is Done (src/board.ts archiveHandoff, src/handoffs.ts
// archiveHandoffFile), and Write handoff sends one follow-up naming the guide and the folder (src/extension.ts handle "writeHandoff").
// A real Board with the VS Code stand-in of test/takeover.test.js; the extension's handler with the stand-ins of test/compile-webview.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { execFileSync } = require("node:child_process");

class EventEmitter {
  listeners = [];
  event = (l) => (this.listeners.push(l), { dispose() {} });
  fire(e) { for (const l of this.listeners) l(e); }
  dispose() {}
}
const infos = [];
const vscode = { EventEmitter, ThemeIcon: class {}, TabInputCustom: class { constructor(uri) { this.uri = uri; } }, ViewColumn: { Beside: -2 }, ProgressLocation: { Notification: 1 },
  commands: { executeCommand: async () => {} },
  Uri: { from: (parts) => ({ ...parts, toString: () => `${parts.scheme}://${parts.authority}${parts.path}` }), file: (p) => ({ fsPath: p }), joinPath: (base, ...parts) => ({ fsPath: path.join(base.fsPath, ...parts) }) },
  env: { clipboard: { writeText: async () => { throw new Error("this test sends; it never pastes"); } } },
  workspace: { openTextDocument: async (o) => ({ content: o?.content }), getConfiguration: () => ({ get: (_k, d) => d }), onDidChangeConfiguration: () => ({ dispose() {} }) },
  window: { terminals: [], onDidCloseTerminal: () => ({ dispose() {} }), showWarningMessage: async () => undefined, showErrorMessage: async () => undefined,
    showInformationMessage: async (m) => { infos.push(m); }, showTextDocument: async () => undefined, createTerminal: () => { throw new Error("no terminal in this test"); } } };
const home = fs.mkdtempSync(path.join(os.tmpdir(), "entomatical-handoff-home-"));
process.env.HOME = process.env.USERPROFILE = home;
process.env.ENTOMATICAL_USAGE_DIR = path.join(home, "usage");
const load = Module._load;
Module._load = function (request, ...rest) { return request === "vscode" ? vscode : load.call(this, request, ...rest); };
const { Board } = require("../out/board.js");
const { handoffPrompt } = require("../out/handoffs.js");

const made = [], boards = [];
test.after(() => { for (const b of boards) b.dispose(); for (const d of made) fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true }); });

function fixture() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "entomatical-handoff-"));
  made.push(repo);
  const sh = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  sh("init", "-q", "-b", "main"); sh("config", "user.email", "t@t"); sh("config", "user.name", "t"); sh("config", "core.autocrlf", "false");
  const dir = path.join(repo, "docs", "handoffs");
  fs.mkdirSync(dir, { recursive: true });
  for (const n of ["2026-11-25-marker.md", "2026-11-26-refined.md", "2026-11-27-discarded.md"]) fs.writeFileSync(path.join(dir, n), `# Handoff: ${n}\n\n## Goal\nShip it.\n`);
  fs.mkdirSync(path.join(repo, "docs", "plans")); fs.writeFileSync(path.join(repo, "docs", "plans", "elsewhere.md"), "# Not a handoff\n");
  sh("add", "."); sh("commit", "-qm", "init");
  const board = new Board(repo, path.join(repo, "hook.js"), undefined, false);
  boards.push(board);
  board.accountList = () => [{ name: "acct", configDir: path.join(home, "acct") }];
  board.accountFolderList = () => [path.join(home, "acct")];
  board.tick();
  return { repo, dir, board, sh };
}
const events = (board, id) => { try { return fs.readFileSync(board.eventsFile(id), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.hook_event_name === "HandoffArchive").map((e) => e.desc); } catch { return []; } };

test("B1 Done archives the handoff a card was started from: a marker prompt and a refined prompt; an already moved doc, a path outside the folder and a Discard leave things alone", () => {
  const { repo, dir, board, sh } = fixture();
  const fwd = (p) => p.replace(/\\/g, "/");
  // A marker prompt (Load handoff, then Send), with the board's Done when after it.
  const marker = board.add("From a handoff", `${handoffPrompt(path.join(dir, "2026-11-25-marker.md"), "# Handoff\n\n## Goal\nShip it.\n")}\nDone when (added by Entomatical)\nGoal: ship it.`);
  board.update(marker, { status: "running" });
  assert.ok(fs.existsSync(path.join(dir, "2026-11-25-marker.md")), "nothing moves before Done");
  board.update(marker, { status: "done" });
  assert.ok(!fs.existsSync(path.join(dir, "2026-11-25-marker.md")) && fs.existsSync(path.join(dir, "archive", "2026-11-25-marker.md")));
  assert.match(fs.readFileSync(path.join(dir, "archive", "2026-11-25-marker.md"), "utf8"), new RegExp(`^# Handoff: 2026-11-25-marker\\.md\\n\\n\\*\\*Archived \\d+ \\w+ \\d{4} by Entomatical: card ${marker.id} \\(From a handoff\\), started from this handoff, is Done\\.\\*\\*\\n`));
  const [line] = events(board, marker.id);
  assert.match(line, /^Handoff archived to docs\/handoffs\/archive\/2026-11-25-marker\.md \(committed [0-9a-f]{7,}, not pushed\)$/);
  assert.match(sh("log", "-1", "--format=%s"), new RegExp(`^Archive handoff docs/handoffs/2026-11-25-marker\\.md \\(card ${marker.id}\\)$`));
  // A refined prompt (Refine draft's handoff mode ends with Full handoff: <path>), then the board's Done when.
  const refined = board.add("Refined", `Goal: ship it.\n\nNext steps: 1. Re-check State.\n\nFull handoff: ${fwd(path.join(dir, "2026-11-26-refined.md"))}\n\nDone when (added by Entomatical)\nGoal: ship it.`);
  board.update(refined, { status: "done" });
  assert.ok(fs.existsSync(path.join(dir, "archive", "2026-11-26-refined.md")) && !fs.existsSync(path.join(dir, "2026-11-26-refined.md")));
  assert.equal(events(board, refined.id).length, 1);
  // Already moved: a second card from the same doc is Done; nothing is moved or committed, and nothing is said.
  const head = sh("rev-parse", "HEAD");
  const second = board.add("Same handoff again", handoffPrompt(path.join(dir, "2026-11-25-marker.md"), "# Handoff\n"));
  board.update(second, { status: "done" });
  assert.deepEqual(events(board, second.id), []);
  // A path outside docs/handoffs/ (a marker naming another folder) is never moved.
  const outside = board.add("Elsewhere", handoffPrompt(path.join(repo, "docs", "plans", "elsewhere.md"), "# Not a handoff\n"));
  board.update(outside, { status: "done" });
  assert.ok(fs.existsSync(path.join(repo, "docs", "plans", "elsewhere.md")) && !fs.existsSync(path.join(repo, "docs", "plans", "archive")));
  assert.deepEqual(events(board, outside.id), []);
  // Discarded work is not finished work: its handoff stays in Load handoff.
  const discarded = board.add("Discarded", handoffPrompt(path.join(dir, "2026-11-27-discarded.md"), "# Handoff\n"));
  board.update(discarded, { status: "done", discarded: true });
  assert.ok(fs.existsSync(path.join(dir, "2026-11-27-discarded.md")));
  assert.equal(sh("rev-parse", "HEAD"), head, "no commit for the last three");
});

test("B2 Write handoff: the card's one follow-up names ~/.entomatical/HANDOFF-GUIDE.md and the main checkout's docs/handoffs/; runContext names both too", async () => {
  const { repo, board } = fixture();
  const filename = require.resolve("../out/extension.js");
  const extension = new Module(filename, module);
  extension.filename = filename;
  const forbid = () => { throw new Error("This test must not launch a process."); };
  extension.require = (name) => {
    if (name === "vscode") return vscode;
    if (name === "child_process") return { execFile: forbid, execFileSync: forbid, spawn: forbid };
    if (name === "./handoffs") return require("../out/handoffs.js");
    if (name === "./models") return require("../out/models.js");
    if (name.startsWith("./")) return {};
    return require(name);
  };
  extension._compile(fs.readFileSync(filename, "utf8") + "\nmodule.exports.handle = handle;\n", filename);
  const card = board.add("Working card", "Do the work.");
  board.update(card, { status: "review", sessionId: "s-1" });
  const sent = [];
  board.sendPrompt = async (t, p) => { sent.push([t.id, p]); return "sent"; };
  await extension.exports.handle(board, { type: "writeHandoff", id: card.id });
  assert.equal(sent.length, 1, "one follow-up");
  const [id, text] = sent[0];
  const guide = path.join(home, ".entomatical", "HANDOFF-GUIDE.md").replace(/\\/g, "/"), folder = path.join(repo, "docs", "handoffs").replace(/\\/g, "/");
  assert.equal(id, card.id);
  assert.ok(text.includes(`Follow the guide at ${guide}:`), text);
  assert.ok(text.includes(`Save it as ${folder}/`), text);
  assert.match(infos.at(-1), /^Entomatical: asked "Working card" to write a handoff doc in /);
  // A Done card is refused, and nothing is sent.
  board.update(card, { status: "done" });
  await assert.rejects(extension.exports.handle(board, { type: "writeHandoff", id: card.id }), /This card is Done/);
  assert.equal(sent.length, 1);
  // Orchestrators and the cards they open learn the same two paths from runContext (on the identity line).
  const root = board.add("Root", "Run.", "acct", undefined, "haiku", "low", undefined, { orchestrator: { caps: { open: 4, total: 600, depth: 4 }, opened: 0 } });
  const identity = board.promptFor(root).split("\n")[0];
  assert.ok(identity.startsWith(`Your Entomatical card is ${root.id} `), identity);
  assert.ok(identity.endsWith(` When asked for a handoff doc, write it by ${guide} into ${folder}/.`), identity);
});
