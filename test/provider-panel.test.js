// F131: the panel adapters (src/providerPanel.ts) against a stand-in host. The Antigravity answers have the shape the extension's
// local server gave on 27 November 2026 (docs/evidence/parity-win-2026-11-27/F131.md); the real extension is not run here.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { antigravityConversations, antigravityPanel, manifestPanel, normalFolder, panelFolderNote, readManifest } = require("../out/providerPanel");

const WORKTREE = "c:\\work\\repo\\.entomatical\\wt\\a1b2c3";
const iso = (ms) => new Date(ms).toISOString();
/** One conversation as GetAllCascadeTrajectories lists it: the folder in both of the server's spellings. */
const summary = (folder, { running = false, created = Date.now(), input = created, reason } = {}) => ({
  status: running ? "CASCADE_RUN_STATUS_RUNNING" : "CASCADE_RUN_STATUS_IDLE", createdTime: iso(created), lastUserInputTime: iso(input),
  workspaces: [{ workspaceFolderAbsoluteUri: `file:///${folder}` }], trajectoryMetadata: { workspaceUris: [`file:///${folder.replace(":", "%3A")}`] },
  ...(reason ? { latestExecutorTerminationReason: reason } : {}) });

/** A host whose server answers with `all` (changed by onCommand as the panel would change it). */
function fakeHost({ all = {}, onCommand, api = { port: 4100, csrfToken: "tok" }, status = 200, installed = true } = {}) {
  const calls = [], posts = [], told = [], copied = [];
  const host = {
    platform: "win32",
    installed: () => installed,
    activate: async () => api,
    command: async (id, ...args) => { calls.push([id, ...args]); onCommand?.(id, args, all); },
    fileUri: (file) => `file:///${file.replace(/\\/g, "/").replace(":", "%3A")}`,
    copy: async (text) => { copied.push(text); },
    tell: (message) => { told.push(message); },
    post: async (url, headers, body) => { posts.push({ url, headers, body }); return { status, text: JSON.stringify({ trajectorySummaries: all }) }; },
    sleep: async () => undefined,
  };
  return { host, calls, posts, told, copied, all };
}
const sends = (calls) => calls.filter(([id]) => id === "antigravity.triggerSend").length;

test("a folder compares equal as a path and in both of the server's URI spellings", () => {
  const want = "c:/work/repo/.entomatical/wt/a1b2c3";
  assert.equal(normalFolder(WORKTREE, "win32"), want);
  assert.equal(normalFolder("file:///c:/work/repo/.entomatical/wt/a1b2c3", "win32"), want);
  assert.equal(normalFolder("file:///c%3A/Work/repo/.entomatical/wt/a1b2c3/", "win32"), want);
  assert.equal(normalFolder("file:///home/dev/My%20Repo/wt/a1", "linux"), "/home/dev/My Repo/wt/a1");
});

test("the server's list is read as conversations; anything not plainly idle counts as running", () => {
  const all = antigravityConversations({ trajectorySummaries: {
    idle: summary("c:/w/a"), busy: summary("c:/w/a", { running: true }),
    stopped: summary("c:/w/b", { reason: "EXECUTOR_TERMINATION_REASON_USER_CANCELED" }),
    failed: summary("c:/w/b", { reason: "EXECUTOR_TERMINATION_REASON_ERROR" }),
    renamed: { ...summary("c:/w/c"), status: "CASCADE_RUN_STATUS_SOMETHING_NEW" }, junk: 7 } }, "win32");
  assert.deepEqual([...all.keys()], ["idle", "busy", "stopped", "failed", "renamed"]);
  assert.deepEqual([all.get("idle").running, all.get("busy").running, all.get("renamed").running], [false, true, true]);
  assert.deepEqual(all.get("idle").folders, ["c:/w/a"], "both spellings are one folder");
  assert.deepEqual([all.get("stopped").cancelled, all.get("failed").failed, all.get("idle").cancelled], [true, true, undefined]);
  assert.equal(antigravityConversations({}).size, 0);
  assert.equal(antigravityConversations("no").size, 0);
});

test("Antigravity start: a new conversation in the worktree, the prompt sent, and its id found", async () => {
  const folder = "c:/work/repo/.entomatical/wt/a1b2c3";
  const f = fakeHost({ all: { old: summary(folder, { created: Date.now() - 3_600_000 }) }, onCommand: (id, _args, all) => {
    if (id !== "antigravity.triggerSend") return;
    all.fresh = summary(folder, { running: true });
    all.elsewhere = summary("c:/work/other", { running: true });
    all.loadedLate = summary(folder, { created: Date.now() - 7_200_000 }); // an older one of this folder, read only now
  } });
  const panel = antigravityPanel(f.host);
  assert.deepEqual([panel.extension, panel.drives], ["google.google-antigravity", true]);
  assert.equal(await panel.start(WORKTREE, "Do the task.", "Title"), "fresh");
  assert.deepEqual(f.calls, [["antigravity.toggleChatFocus"], ["antigravity.startNewConversation", "file:///c%3A/work/repo/.entomatical/wt/a1b2c3"],
    ["antigravity.addContext", "Do the task."], ["antigravity.triggerSend"]]);
  const post = f.posts[0];
  assert.equal(post.url, "http://127.0.0.1:4100/exa.language_server_pb.LanguageServerService/GetAllCascadeTrajectories");
  assert.equal(post.headers["x-codeium-csrf-token"], "tok");
});

test("Antigravity start sends again when the first send found the box empty, and says so when no conversation appears", async () => {
  let pressed = 0;
  const late = fakeHost({ onCommand: (id, _args, all) => { if (id === "antigravity.triggerSend" && ++pressed === 2) all.fresh = summary("c:/work/repo/.entomatical/wt/a1b2c3", { running: true }); } });
  assert.equal(await antigravityPanel(late.host).start(WORKTREE, "p", "t"), "fresh");
  assert.equal(sends(late.calls), 2);
  const never = fakeHost();
  await assert.rejects(antigravityPanel(never.host).start(WORKTREE, "p", "t"), /no conversation for its worktree appeared/);
  assert.equal(sends(never.calls), 3);
});

test("Antigravity follow-up: sent is read from the running turn, since the list's last input time moves only later", async () => {
  const at = Date.now() - 60_000;
  const f = fakeHost({ all: { c1: summary("c:/w/a", { created: at, input: at }) }, onCommand: (id, _args, all) => {
    if (id === "antigravity.triggerSend") all.c1 = summary("c:/w/a", { running: true, created: at, input: at }); // the turn runs; the input time is unchanged
  } });
  await antigravityPanel(f.host).send("c1", "And then this.");
  assert.deepEqual(f.calls, [["antigravity.openConversation", "c1"], ["antigravity.addContext", "And then this."], ["antigravity.triggerSend"]]);
  const stuck = fakeHost({ all: { c1: summary("c:/w/a", { created: at, input: at }) } });
  await assert.rejects(antigravityPanel(stuck.host).send("c1", "x"), /did not send it/);
  assert.equal(sends(stuck.calls), 3);
});

test("Antigravity stop cancels the conversation's turn; open shows it, or the chat when there is none", async () => {
  const f = fakeHost();
  const panel = antigravityPanel(f.host);
  await panel.stop("c1");
  assert.match(f.posts.at(-1).url, /\/CancelCascadeInvocation$/);
  assert.deepEqual(JSON.parse(f.posts.at(-1).body), { cascadeId: "c1" });
  await panel.open("c1");
  await panel.open();
  assert.deepEqual(f.calls, [["antigravity.openConversation", "c1"], ["antigravity.toggleChatFocus"]]);
});

test("an answer the adapter cannot use is an error, never an empty list", async () => {
  await assert.rejects(antigravityPanel(fakeHost({ status: 501 }).host).conversations(), /answered 501/);
  await assert.rejects(antigravityPanel(fakeHost({ api: { csrfToken: "tok" } }).host).conversations(), /named no local server/);
  await assert.rejects(antigravityPanel(fakeHost({ api: null }).host).conversations(), /named no local server/); // the extension is not installed
});

/** A folder with a manifest like a chat extension's. */
function extensionFolder(manifest, nls) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pp-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(manifest));
  if (nls) fs.writeFileSync(path.join(dir, "package.nls.json"), JSON.stringify(nls));
  return dir;
}
const CHAT = { name: "chat-x", publisher: "Acme", displayName: "%title%", contributes: {
  views: { side: [{ id: "x.tree" }, { id: "x.chat", type: "webview" }] },
  commands: [{ command: "x.newWorktreeSession" }, { command: "x.open" }, { command: "x.newSession" }] } };

test("a manifest gives the id, a short name, the view to open and the new-session command, and nothing else is assumed", () => {
  const dir = extensionFolder(CHAT, { title: "Pilot: six agents in one window" });
  try {
    const facts = { id: "Acme.chat-x", name: "Pilot", view: "x.chat", newSession: "x.newSession" };
    assert.deepEqual(readManifest(dir), facts);
    assert.deepEqual(readManifest(path.join(dir, "package.json")), facts, "the file itself may be named");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const plain = extensionFolder({ name: "tool", publisher: "acme", contributes: { views: { side: [{ id: "t.list" }] }, commands: [{ command: "t.start" }] } });
  try { assert.deepEqual(readManifest(plain), { id: "acme.tool", name: "tool", view: "t.list", newSession: undefined }); }
  finally { fs.rmSync(plain, { recursive: true, force: true }); }
  assert.match(readManifest(path.join(os.tmpdir(), "pp-no-such-folder")), /could not be read/);
});

test("an extension known only by its manifest: the view opens, the prompt is on the clipboard with the worktree named, and the board drives nothing", async () => {
  const dir = extensionFolder(CHAT, { title: "Pilot: six agents in one window" });
  try {
    assert.match(manifestPanel(dir, fakeHost({ installed: false }).host), /Acme\.chat-x .* is not installed and enabled in this window/);
    const f = fakeHost();
    const panel = manifestPanel(dir, f.host);
    assert.deepEqual([panel.extension, panel.name, panel.drives, panel.send, panel.stop, panel.conversations], ["Acme.chat-x", "Pilot", false, undefined, undefined, undefined]);
    assert.equal(await panel.start(WORKTREE, "Do the task.", "My card"), undefined);
    assert.deepEqual(f.calls, [["x.chat.focus"], ["x.newSession"]]);
    assert.deepEqual(f.copied, [`${panelFolderNote(WORKTREE)}\n\nDo the task.`]);
    assert.match(f.told[0], /"My card" is on the clipboard\. Paste it into Pilot/);
    await panel.open();
    assert.deepEqual(f.calls.at(-1), ["x.chat.focus"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const viewless = extensionFolder({ name: "bare", publisher: "acme" });
  try { assert.match(manifestPanel(viewless, fakeHost().host), /declares no view to open/); }
  finally { fs.rmSync(viewless, { recursive: true, force: true }); }
});
