// Card 0e4342 (28 November 2026): a window that takes a board over (after a reload, or from a window that closed) recovers every card
// it can. A card whose recovery fails, or a status file that cannot be written, stays that one failure: the other cards, the inbox
// and another board in the same extension host go on. Throwaway repositories; no provider CLI runs.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { execFileSync } = require("node:child_process");
require("./safe-temp").assertSafeTemp();

// board.js imports "vscode", which exists only inside VS Code. This stand-in has just what a ticking Board touches.
class EventEmitter {
  listeners = [];
  event = (l) => (this.listeners.push(l), { dispose() {} });
  fire(e) { for (const l of this.listeners) l(e); }
  dispose() {}
}
const vscode = { EventEmitter, ThemeIcon: class {}, TabInputCustom: class {}, commands: { executeCommand: async () => undefined },
  workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
  window: { terminals: [], onDidCloseTerminal: () => ({ dispose() {} }), showWarningMessage: async () => undefined, showInformationMessage: async () => undefined } };
// The account folders are read at load: a throwaway home, so no test reads or writes the real ones (as test/board.test.js does).
const home = fs.mkdtempSync(path.join(os.tmpdir(), "entomatical-home-"));
process.env.HOME = process.env.USERPROFILE = home;
process.env.CODEX_HOME = path.join(home, ".codex");
process.env.ENTOMATICAL_USAGE_DIR = path.join(home, ".entomatical", "usage");
const load = Module._load;
Module._load = function (request, ...rest) { return request === "vscode" ? vscode : load.call(this, request, ...rest); };
const { Board } = require("../out/board.js");

const made = [], boards = [];
test.after(() => {
  for (const board of boards) board.dispose();
  for (const dir of [...made, home]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A repository whose board the window that owned it left behind: every card Running, each with a Stop that owner never applied
 * (the turn ended while no window held the board), and one request waiting in the inbox.
 */
function leftBehind(ids) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "entomatical-takeover-"));
  made.push(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: repo });
  const dir = path.join(repo, ".entomatical"), at = new Date(Date.now() - 60_000).toISOString();
  fs.mkdirSync(path.join(dir, "events"), { recursive: true });
  fs.mkdirSync(path.join(dir, "inbox", "done"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tasks.json"), JSON.stringify(ids.map((id) => (
    { id, title: `Card ${id}`, prompt: "p", status: "running", sessionId: `sess-${id}`, createdAt: at, updatedAt: at })), null, 2));
  for (const id of ids) fs.writeFileSync(path.join(dir, "events", `${id}.jsonl`), JSON.stringify({ t: Date.now() - 1000, hook_event_name: "Stop", session_id: `sess-${id}` }) + "\n");
  fs.writeFileSync(path.join(dir, "inbox", "waiting.json"), JSON.stringify({ v: 1, at: new Date().toISOString(), op: "note", by: ids[0], session: `sess-${ids[0]}`, text: "still here" }));
  fs.writeFileSync(path.join(dir, "owner.json"), JSON.stringify({ pid: 999999999, at: Date.now() - 600_000 })); // that window is gone
  return { repo, dir, tasksFile: path.join(dir, "tasks.json"), answer: path.join(dir, "inbox", "done", "waiting.json") };
}
/** The board as a newly started window has it: made, not yet ticking. */
function windowOn(repo) {
  const board = new Board(repo, path.join(repo, "hook.js"), undefined, false);
  boards.push(board);
  return board;
}
/** One tick as begin() and the 3 s timer run it (inside the board's guard), with no timer left running: the second tick is the test's. */
const tick = (board) => board.guard(() => board.tick());
/** Runs `work` with console.error collected in place of printed. */
function reported(work) {
  const lines = [], real = console.error;
  console.error = (...args) => lines.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "));
  try { work(); } finally { console.error = real; }
  return lines;
}
/** The takeover tick starts the inbox without waiting for it; its answer lands within a moment (the wait ends well before a second tick could). */
async function answered(file) {
  for (let i = 0; i < 40 && !fs.existsSync(file); i++) await sleep(25);
  return fs.existsSync(file);
}
const state = (board, id) => [board.get(id).status, board.get(id).interrupted];

test("a takeover goes on past a card it cannot recover: the other cards get their Review, the inbox is answered, another board is untouched", async () => {
  const ids = ["aaaaa1", "aaaaa2", "aaaaa3", "aaaaa4", "aaaaa5"], bad = "aaaaa2";
  const a = leftBehind(ids), b = leftBehind(["bbbbb1"]);
  const first = windowOn(a.repo), second = windowOn(b.repo);
  // The one save that would put card aaaaa2 in Review fails as a file another program holds open does on Windows: EPERM on the
  // rename, four times, which is every try writeFileAtomic makes. Every other save of either board goes through.
  const rename = fs.renameSync;
  let refused = 0;
  fs.renameSync = function (from, to, ...rest) {
    if (to === a.tasksFile && refused < 4 && JSON.parse(fs.readFileSync(from, "utf8")).find((card) => card.id === bad)?.status === "review") {
      refused++;
      throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: "EPERM" });
    }
    return rename.call(this, from, to, ...rest);
  };
  let errors;
  try { errors = reported(() => { tick(first); tick(second); }); } finally { fs.renameSync = rename; }
  assert.equal(refused, 4, "the save of the one card was refused");
  // Before: the tick ended at aaaaa2, the cards behind it stayed in Running, and the next tick's scan called their finished turns Interrupted.
  for (const id of ids.filter((x) => x !== bad)) assert.deepEqual(state(first, id), ["review", undefined], `${id}: its finished turn is a Review, not Interrupted`);
  // The card that failed says so on the board and can be resumed: its session is gone, so the same tick's scan finds it Interrupted.
  assert.deepEqual(state(first, bad), ["review", true]);
  assert.deepEqual(JSON.parse(fs.readFileSync(a.tasksFile, "utf8")).map((card) => card.status), ids.map(() => "review"), "and all of it is saved");
  assert.equal(await answered(a.answer), true, "the request waiting in the inbox is answered in the takeover tick");
  // The other board of this extension host took its own board over as if nothing had happened beside it.
  assert.deepEqual(state(second, "bbbbb1"), ["review", undefined]);
  assert.equal(second.isOwner(), true);
  assert.equal(await answered(b.answer), true);
  assert.equal(first.isOwner(), true);
  assert.doesNotThrow(() => first.add("next", "p"), "the board that had the failure takes new work");
  assert.ok(errors.some((line) => line.includes(`card ${bad}`) && line.includes("EPERM")), `the failure is reported with its card: ${errors.join(" | ")}`);
});

test("a takeover whose status publish fails still gives the window the board; the cards, the inbox and later ticks go on", async () => {
  const a = leftBehind(["ccccc1"]);
  const board = windowOn(a.repo);
  // capabilities.json cannot be written (locked, or read-only): every status publish throws, at the takeover and on each tick after.
  board.publishCapabilities = () => { throw Object.assign(new Error("EPERM: operation not permitted, rename 'capabilities.json'"), { code: "EPERM" }); };
  const errors = reported(() => tick(board));
  // Before: the throw came before the window counted itself the owner, on every tick. It kept renewing owner.json, so no other window
  // could take the board, and never ran anything: no card moved, the inbox was never read, card terminals were refused.
  assert.equal(board.owned, true, "the window owns the board it claimed");
  assert.deepEqual(state(board, "ccccc1"), ["review", undefined], "the Stop that landed while no window held the board gives a Review");
  assert.equal(await answered(a.answer), true, "the inbox is answered in the takeover tick");
  assert.ok(errors.some((line) => line.includes("capabilities.json")), "the failure is reported");
  const again = reported(() => tick(board));
  assert.ok(again.some((line) => line.includes("capabilities.json")), "a later tick reports it again");
  assert.equal(board.owned, true);
  assert.deepEqual(state(board, "ccccc1"), ["review", undefined]);
});

test("a takeover's status publish that fails once is made again in full in the same tick, with no publish of changed cards in between", () => {
  const ids = ["eeeee1", "eeeee2", "eeeee3"];
  const a = leftBehind(ids);
  const board = windowOn(a.repo);
  const publish = board.publishStatus.bind(board), statusFile = path.join(a.dir, "status.jsonl");
  const full = []; // for each publish of every card: whether status.jsonl held anything by then
  board.publishStatus = (all, changed) => {
    if (all) {
      full.push(fs.existsSync(statusFile));
      if (full.length === 1) throw Object.assign(new Error("EBUSY: resource busy or locked, rename 'capabilities.json'"), { code: "EBUSY" });
    }
    return publish(all, changed);
  };
  const errors = reported(() => tick(board));
  // Between the two, each replayed card is saved, and a save publishes the cards that changed. With the full publish still owed that
  // would write every card not published yet as a status change (a governed run is told of each), so it waits.
  assert.deepEqual(full, [false, false], "the publish of every card ran again in that tick, and nothing was written before it");
  assert.deepEqual([...new Set(fs.readFileSync(statusFile, "utf8").trim().split("\n").map((line) => JSON.parse(line).id))].sort(), ids, "status.jsonl has every card");
  for (const id of ids) assert.deepEqual(state(board, id), ["review", undefined]);
  assert.equal(errors.filter((line) => line.includes("EBUSY")).length, 1, "reported once");
  full.length = 0;
  tick(board);
  assert.deepEqual(full, [], "the next tick publishes changed cards only, as always");
});

test("a board lost in the middle of a takeover ends that tick; the window does not go on as its owner", () => {
  const ids = ["ddddd1", "ddddd2", "ddddd3"];
  const a = leftBehind(ids);
  const board = windowOn(a.repo);
  // Another window wins the board while this one replays its first card (two windows taking over at the same moment), stood in for
  // by the parent process: the save is refused, and every card after it would be refused the same way.
  const replay = board.syncStatus.bind(board);
  let replays = 0;
  board.syncStatus = (id, again) => {
    replays++;
    if (id === ids[0]) fs.writeFileSync(path.join(a.dir, "owner.json"), JSON.stringify({ pid: process.ppid, at: Date.now() }));
    return replay(id, again);
  };
  const errors = reported(() => tick(board));
  assert.equal(replays, 1, "the cards behind it are not tried: each would read the whole list again to be refused");
  assert.equal(board.owned, false, "it stops counting itself the owner at once, not at its next tick");
  assert.ok(errors.some((line) => line.includes(`card ${ids[0]}`) && line.includes("Another VS Code window")), errors.join(" | "));
  assert.equal(JSON.parse(fs.readFileSync(path.join(a.dir, "owner.json"), "utf8")).pid, process.ppid, "the other window keeps the board");
  assert.deepEqual(JSON.parse(fs.readFileSync(a.tasksFile, "utf8")).map((card) => card.status), ids.map(() => "running"), "and nothing of this window's was saved over its list");
});
