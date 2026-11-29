// What has a folder open, and which of those Finish ends (src/holders.ts, tools/folder-holders.ps1). The scan itself is Windows only:
// on Linux a folder a process has open can be deleted, and scanHolders finds nothing there.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const h = require("../out/holders.js");

const windows = process.platform !== "win32" && "only Windows keeps a folder that a process has open";
const made = [];
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
const folder = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "ab-holders-")); made.push(d); return d; };
/** A program that has `cwd` as its working folder and, when asked, a file in it open. It has spoken once both are so. */
async function program(t, cwd, file) {
  const code = `${file ? `require("fs").openSync(${JSON.stringify(file)}, "w");` : ""} process.stdout.write("up"); setInterval(() => {}, 1000)`;
  const child = spawn(process.execPath, ["-e", code], { cwd, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  t.after(() => { child.kill(); });
  await once(child.stdout, "data");
  return child;
}
const held = (dir) => { try { fs.renameSync(dir, dir); return false; } catch { return true; } };

test("scanHolders lists the processes that have the folder open, by working folder or by a file in it, and none of a folder beside it", { skip: windows }, async (t) => {
  const root = folder(), dir = path.join(root, "t1"), beside = path.join(root, "t1-other");
  fs.mkdirSync(path.join(dir, "sub"), { recursive: true }); fs.mkdirSync(beside);
  assert.deepEqual((await h.scanHolders(dir)).holders, []); // nothing has it open
  const inside = await program(t, dir), deep = await program(t, root, path.join(dir, "sub", "log.txt")), other = await program(t, beside);
  assert.equal(held(dir), true);
  const scan = await h.scanHolders(dir);
  const found = new Map(scan.holders.map((x) => [x.pid, x]));
  assert.deepEqual([...found.keys()].sort(), [inside.pid, deep.pid].sort()); // not `other`: its folder only starts with the same name
  assert.deepEqual([found.get(inside.pid).paths, found.get(deep.pid).paths], [["."], [path.join("sub", "log.txt")]]);
  const one = found.get(inside.pid);
  assert.deepEqual([one.name.toLowerCase(), one.image.toLowerCase(), one.parent, one.window, one.runs], [path.basename(process.execPath).toLowerCase(), process.execPath.toLowerCase(), process.pid, false, false]);
  assert.match(one.created, /^\d{17,}$/);
  assert.ok(scan.ancestors.includes(process.ppid) && !scan.ancestors.includes(process.pid));
  assert.equal(h.spared(one, { pid: process.pid, ancestors: scan.ancestors }), undefined);
  assert.equal(other.exitCode, null);
});

test("scanHolders ends the processes it is given, waits until they are gone, and then finds the folder free; a process id that went to another process is left alone", { skip: windows }, async (t) => {
  const root = folder(), dir = path.join(root, "t1");
  fs.mkdirSync(dir);
  const first = await program(t, dir), second = await program(t, root, path.join(dir, "log.txt")), bystander = await program(t, root);
  const before = await h.scanHolders(dir);
  assert.equal(before.holders.length, 2);
  // The bystander's id with another process's start time: the id was reused, as far as the scan can tell, so nothing is ended for it.
  const stale = { ...before.holders[0], pid: bystander.pid };
  const gone = Promise.all([once(first, "exit"), once(second, "exit")]);
  const after = await h.scanHolders(dir, [...before.holders, stale]);
  assert.deepEqual([...after.ended].sort(), [first.pid, second.pid, bystander.pid].sort()); // the reused id counts as gone: its process is
  assert.deepEqual([after.failed, after.holders], [[], []]);
  await gone;
  assert.deepEqual([held(dir), bystander.exitCode], [false, null]);
  fs.rmSync(dir, { recursive: true });
  assert.equal(fs.existsSync(dir), false);
});

test("scanHolders never reads behind a folder that is a link", { skip: windows }, async (t) => {
  const root = folder(), real = path.join(root, "real"), link = path.join(root, "link");
  fs.mkdirSync(real);
  fs.symlinkSync(real, link, "junction");
  const child = await program(t, real);
  assert.deepEqual((await h.scanHolders(link, [], undefined, true)).holders, []);
  assert.deepEqual((await h.scanHolders(real)).holders.map((x) => x.pid), [child.pid]);
});

const holder = (o) => ({ pid: 500, parent: 400, name: "node.exe", image: "C:\\node\\node.exe", parentImage: "C:\\tools\\claude.exe", command: "node server.js", created: "1", window: false, runs: false, paths: ["."], ...o });
const self = { pid: 100, ancestors: [90, 80] };

test("spared: Finish ends a helper, and never the window it runs in, an app with a window, a part of such an app, or Codex's shared server", () => {
  assert.equal(h.spared(holder({}), self), undefined);
  assert.equal(h.spared(holder({ name: "python.exe", command: "python -m multidrive serve" }), self), undefined);
  for (const pid of [100, 90, 80]) assert.equal(h.spared(holder({ pid }), self), "the VS Code window this board runs in");
  assert.equal(h.spared(holder({ name: "explorer.exe", window: true }), self), "an app with a window");
  const code = "C:\\Programs\\Microsoft VS Code\\Code.exe";
  assert.equal(h.spared(holder({ name: "Code.exe", image: code, parentImage: code.toUpperCase(), command: `"${code}" --type=utility --utility-sub-type=node.mojom.NodeService` }), self), "part of an app with a window");
  // A language server VS Code runs as a plain program (no --type), and a tool whose own option is --type: both are ended.
  assert.equal(h.spared(holder({ name: "Code.exe", image: code, parentImage: code, command: `"${code}" tsserver.js --serverMode partialSemantic` }), self), undefined);
  assert.equal(h.spared(holder({ name: "rg.exe", image: "C:\\rg.exe", command: "rg --type=ts needle" }), self), undefined);
  const server = { name: "codex.exe", image: "C:\\codex\\codex.exe", command: "C:\\codex\\codex.exe app-server -c x=1" };
  assert.equal(h.spared(holder({ ...server, paths: ["src\\a.ts"] }), self), "Codex's server for this window's conversations");
  assert.equal(h.spared(holder({ ...server, paths: [".", "src\\a.ts"] }), self), undefined); // the folder is its working folder: the card's own
  assert.equal(h.spared(holder({ name: "codex.exe", command: "codex.exe -m gpt-x exec" }), self), undefined);
  // The board's own git (it reads each card's folder every few seconds) ends by itself; a git a session started is ended.
  const gitCmd = { name: "git.exe", image: "C:\\Git\\cmd\\git.exe", parentImage: "C:\\Programs\\Microsoft VS Code\\Code.exe", command: "git status --porcelain" };
  assert.equal(h.spared(holder({ ...gitCmd, parent: self.pid }), self), "a git command of the board's own");
  assert.equal(h.spared(holder({ ...gitCmd, parent: 400, parentImage: "C:\\tools\\claude.exe" }), self), undefined);
});

test("endedText and leftText name each process", () => {
  assert.equal(h.endedText([holder({})]), "Ended the process that still had its folder open: node.exe (process 500).");
  assert.equal(h.endedText([holder({}), holder({ pid: 501, name: "python.exe" })]), "Ended 2 processes that still had its folder open: node.exe (process 500), python.exe (process 501).");
  assert.equal(h.endedText(Array.from({ length: 8 }, (_, i) => holder({ pid: i + 1 }))).endsWith("node.exe (process 6) …."), true);
  assert.equal(h.leftText([{ holder: holder({ name: "explorer.exe", pid: 7 }), why: "an app with a window, which Finish does not end" }]),
    "the folder is still open in explorer.exe (process 7: an app with a window, which Finish does not end). Close it.");
  assert.equal(h.leftText([{ holder: holder({ pid: 7 }), why: "it would not end: Access is denied" }, { holder: holder({ pid: 8, name: "" }), why: "x" }]),
    "the folder is still open in node.exe (process 7: it would not end: Access is denied); a program (process 8: x). Close them.");
});
