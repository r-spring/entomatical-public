// F60 (28 November 2026, card 59eb1b): Finish's two helper calls on any of the four providers. finishRun's meaning of a pick,
// the commit message through textJob's `via`, and the Codex and ACP resolver runners (src/finish-resolvers.ts) against fakes only:
// test/fake-codex-resolver.js and test/fake-acp-resolver.js. No real CLI and no model is called.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const picks = require("../out/action-picks");
const r = require("../out/finish-resolvers");
const f = require("../out/finish");
const worker = require("../out/worker");
const { AcpSession } = require("../out/acp");

const FAKE_CODEX = path.join(__dirname, "fake-codex-resolver.js"), FAKE_ACP = path.join(__dirname, "fake-acp-resolver.js");
const made = [];
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = (name) => { const d = fs.mkdtempSync(path.join(require("./exec-tmpdir").execTmpdir(), `ab-${name}-`)); made.push(d); return d; };
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const readLog = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
/** A repo with a linked worktree on task/x, as a card's. */
function repoWithWorktree() {
  const root = tmp("res"), repo = path.join(root, "repo"), wt = path.join(root, "wt");
  sh(root, "init", "-q", "-b", "main", repo);
  for (const [k, v] of [["user.email", "t@t"], ["user.name", "t"]]) sh(repo, "config", k, v);
  fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
  sh(repo, "add", "."); sh(repo, "commit", "-qm", "init");
  sh(repo, "worktree", "add", "-q", "-b", "task/x", wt);
  return { root, repo, wt };
}

const CODEX = [{ model: "gpt-6-luna", efforts: ["low", "medium"] }, { model: "gpt-5.6-luna", efforts: ["low"] },
  { model: "gpt-6.1-sol", efforts: ["medium", "high"], defaultEffort: "medium", isDefault: true }, { model: "gpt-6-astra", efforts: ["high", "ultra"], defaultEffort: "high" }];
const ACCOUNTS = [{ name: "me@x" }, { name: "Codex · me@x", provider: "codex" }, { name: "grok-a", provider: "grok" }, { name: "agy", provider: "antigravity" }];

test("finishRun: no pick, a permission-only pick, a Claude pick and a Claude account are today's behaviour exactly", () => {
  const today = { messageModel: "haiku", messageEffort: undefined, model: undefined, effort: undefined, permission: "acceptEdits" };
  assert.deepEqual(picks.finishRun(undefined, { accounts: ACCOUNTS, codex: CODEX }), today);
  assert.deepEqual(picks.finishRun({ permission: "bypass" }, { accounts: ACCOUNTS }), { ...today, permission: "bypassPermissions" });
  assert.deepEqual(picks.finishRun({ provider: "claude", model: "opus", effort: "high" }, { accounts: ACCOUNTS }),
    { messageModel: "opus", messageEffort: "high", model: "opus", effort: "high", permission: "acceptEdits" });
  assert.deepEqual(picks.finishRun({ account: "me@x" }, { accounts: ACCOUNTS }), today, "a Claude account: the card's own, as before");
});

test("finishRun: a pick whose account is no longer signed in runs as today and says so", () => {
  const run = picks.finishRun({ account: "Codex · gone", provider: "codex", model: "sol", permission: "bypass" }, { accounts: ACCOUNTS, codex: CODEX });
  assert.deepEqual({ ...run, note: undefined }, { messageModel: "haiku", messageEffort: undefined, model: undefined, effort: undefined, permission: "bypassPermissions", note: undefined });
  assert.match(run.note, /names the account Codex · gone, which is no longer signed in, so Finish ran as with no pick/);
});

const refusal = (account, by) => `Finish did not resolve the conflict on ${account}: nothing can keep ${by}'s agent from pushing there. Pick Bypass permissions for Finish on this account to let it resolve the conflict, or pick Claude.`;

test("finishRun: a Codex account runs the message there, the newest Luna at low; its resolver only with Codex's own Bypass key", () => {
  const other = picks.finishRun({ account: "Codex · me@x" }, { accounts: ACCOUNTS, codex: CODEX, task: { provider: undefined, model: "opus" } });
  assert.deepEqual(other, { messageModel: "gpt-6-luna", messageEffort: "low", model: "gpt-6.1-sol", effort: "medium", permission: "default", refusal: refusal("Codex · me@x", "Codex"), provider: "codex", account: "Codex · me@x" });
  const own = picks.finishRun({ account: "Codex · me@x", permission: "bypass-codex" }, { accounts: ACCOUNTS, codex: CODEX, task: { provider: "codex", account: "Codex · me@x", model: "astra", effort: "ultra" } });
  assert.deepEqual(own, { messageModel: "gpt-6-luna", messageEffort: "low", model: "gpt-6-astra", effort: "ultra", permission: "bypass", provider: "codex", account: "Codex · me@x" },
    "the card's own model and effort, with no resume and no refusal");
  const pickedModel = picks.finishRun({ account: "Codex · me@x", provider: "codex", model: "sol", effort: "high", permission: "bypass-codex" }, { accounts: ACCOUNTS, codex: CODEX });
  assert.deepEqual([pickedModel.messageModel, pickedModel.messageEffort, pickedModel.model, pickedModel.effort, pickedModel.permission, pickedModel.note], ["gpt-6.1-sol", "high", "gpt-6.1-sol", "high", "bypass", undefined]);
  const claudeModel = picks.finishRun({ account: "Codex · me@x", provider: "claude", model: "opus", permission: "edits" }, { accounts: ACCOUNTS, codex: CODEX });
  assert.deepEqual([claudeModel.messageModel, claudeModel.model, claudeModel.permission, !!claudeModel.refusal], ["gpt-6-luna", "gpt-6.1-sol", "default", true], "a Claude model and mode do not apply on Codex");
  const noLuna = picks.finishRun({ account: "Codex · me@x" }, { accounts: ACCOUNTS, codex: CODEX.filter((m) => !/luna/.test(m.model)) });
  assert.equal(noLuna.messageModel, "", "no Luna listed: the message falls back to the card's title");
});

test("finishRun: a picked Codex model the CLI no longer lists runs the defaults and says so; a short name or a hidden id is not reported", () => {
  const gone = picks.finishRun({ account: "Codex · me@x", provider: "codex", model: "gpt-4-old", permission: "bypass-codex" }, { accounts: ACCOUNTS, codex: CODEX });
  assert.deepEqual([gone.messageModel, gone.model], ["gpt-6-luna", "gpt-6.1-sol"]);
  assert.equal(gone.note, "Finish's pick names the Codex model gpt-4-old, which Codex no longer lists, so its default was used instead (gpt-6-luna for the commit message, gpt-6.1-sol for the conflict resolver).");
  const hidden = [...CODEX, { model: "gpt-7-nova", efforts: ["high"], hidden: true }];
  for (const model of ["astra", "gpt-7-nova"]) assert.equal(picks.finishRun({ account: "Codex · me@x", provider: "codex", model }, { accounts: ACCOUNTS, codex: hidden }).note, undefined, model);
});

test("finishRun: a Grok or Antigravity account runs the agent's own model unless one was picked for it; its resolver only with its own Bypass key", () => {
  const grok = picks.finishRun({ account: "grok-a" }, { accounts: ACCOUNTS, task: { provider: "grok", account: "grok-a" } });
  assert.deepEqual(grok, { messageModel: "", messageEffort: undefined, model: undefined, effort: undefined, permission: "default", refusal: refusal("grok-a", "Grok"), provider: "grok", account: "grok-a" });
  const picked = picks.finishRun({ account: "grok-a", provider: "grok", model: "fake-model-b", effort: "fake-high", permission: "bypass-grok" }, { accounts: ACCOUNTS });
  assert.deepEqual(picked, { messageModel: "fake-model-b", messageEffort: "fake-high", model: "fake-model-b", effort: "fake-high", permission: "bypass", provider: "grok", account: "grok-a" });
  const agy = picks.finishRun({ account: "agy", provider: "grok", model: "fake-model-b", permission: "auto" }, { accounts: ACCOUNTS, task: { provider: "grok", account: "grok-a" } });
  assert.deepEqual([agy.provider, agy.model, agy.permission, agy.refusal], ["antigravity", undefined, "default", refusal("agy", "Antigravity")], "another provider's model and a Claude mode do not apply");
  assert.equal(picks.finishRun({ account: "agy", permission: "bypass-antigravity" }, { accounts: ACCOUNTS }).refusal, undefined);
});

test("finishRun: a permission is bound to its provider: a Claude Bypass, or another provider's, never lets a resolver run", () => {
  // A stored Claude pick of Bypass, then the account changed to Codex, Grok or Antigravity (the host keeps whatever it was sent).
  for (const [account, by] of [["Codex · me@x", "Codex"], ["grok-a", "Grok"], ["agy", "Antigravity"]]) {
    const run = picks.finishRun({ permission: "bypass", account }, { accounts: ACCOUNTS, codex: CODEX });
    assert.deepEqual([run.permission, run.refusal], ["default", refusal(account, by)], account);
  }
  assert.equal(picks.finishRun({ account: "grok-a", permission: "bypass-codex" }, { accounts: ACCOUNTS }).refusal, refusal("grok-a", "Grok"), "Codex's key on a Grok account");
  assert.equal(picks.finishRun({ account: "Codex · me@x", permission: "bypass-grok" }, { accounts: ACCOUNTS, codex: CODEX }).refusal, refusal("Codex · me@x", "Codex"));
  // On Claude, another provider's key is no Claude mode: acceptEdits, also when the picked account has signed out.
  assert.equal(picks.finishRun({ permission: "bypass-codex" }, { accounts: ACCOUNTS }).permission, "acceptEdits");
  assert.equal(picks.finishRun({ account: "Codex · gone", permission: "bypass-codex" }, { accounts: ACCOUNTS }).permission, "acceptEdits");
  // And the stored pick survives cleanPick as sent: finishRun, not cleanPick, decides what applies.
  assert.deepEqual(picks.cleanPick("finish", { permission: "bypass", account: "grok-a" }).pick, { account: "grok-a", permission: "bypass" });
});

test("the commit message runs through textJob's via: the Codex CLI or the ACP agent, on the picked model; no Luna keeps the title", async () => {
  const was = worker.textJob, calls = [], notes = [];
  worker.textJob = async (...args) => { calls.push(args); return { value: { message: "Merge the fix" } }; };
  try {
    const signal = new AbortController().signal;
    assert.equal(await f.writeCommitMessage("d", "", "Title", "p", "diff", signal, "gpt-6-luna", "low", undefined, "/bin/codex"), "Merge the fix");
    assert.equal(await f.writeCommitMessage("d", "/g", "Title", "p", "diff", signal, "fake-model-b", undefined, undefined, { acp: "grok" }), "Merge the fix");
    assert.deepEqual(calls.map((c) => [c[1], c[2], c[6], c[7]]), [["gpt-6-luna", "", "low", "/bin/codex"], ["fake-model-b", "/g", undefined, { acp: "grok" }]]);
    assert.equal(await f.writeCommitMessage("d", "", "Title", "p", "diff", signal, "", "low", (why) => notes.push(why), "/bin/codex"), f.fallbackMessage("Title"));
    assert.match(notes[0], /Codex lists no Luna model/);
    assert.equal(calls.length, 2, "no call without a model");
    // "codex", as the board passes it: the configured Codex (codexTextPath), looked up inside the call, so one that cannot run keeps the title.
    const codexMod = require("../out/codex"), path0 = codexMod.codexTextPath;
    try {
      codexMod.codexTextPath = () => "wsl:Fake";
      assert.equal(await f.writeCommitMessage("d", "", "Title", "p", "diff", signal, "gpt-6-luna", "low", undefined, "codex"), "Merge the fix");
      assert.equal(calls.at(-1)[7], "wsl:Fake");
      codexMod.codexTextPath = () => { throw new Error("WSL is not answering"); };
      assert.equal(await f.writeCommitMessage("d", "", "Title", "p", "diff", signal, "gpt-6-luna", "low", (why) => notes.push(why), "codex"), f.fallbackMessage("Title"));
      assert.match(notes.at(-1), /failed, so the card's title is used: WSL is not answering/);
    } finally { codexMod.codexTextPath = path0; }
    notes.length = 1;
    worker.textJob = async () => { throw new Error("codex is signed out"); };
    assert.equal(await f.writeCommitMessage("d", "", "Title", "p", "diff", signal, "gpt-6-luna", "low", (why) => notes.push(why), "/bin/codex"), f.fallbackMessage("Title"));
    assert.match(notes[1], /failed, so the card's title is used: codex is signed out/);
  } finally { worker.textJob = was; }
});

/** codexResolver on the fake; returns its result, the fake's log and the kills. */
async function codex(opts, env = {}) {
  const dir = tmp("cx"), log = path.join(dir, "log.jsonl"), killed = [];
  let child;
  const start = (args, o) => (child = spawn(process.execPath, [FAKE_CODEX, ...args], { cwd: o.cwd, env: { ...o.env, FAKE_RESOLVER_LOG: log, ...env } }));
  const kill = (c) => { killed.push(c.pid); c.kill(); };
  let result, error;
  try { result = await r.codexResolver({ prompt: "Resolve it.", signal: new AbortController().signal, toPath: (p) => p, start, kill, ...opts }); }
  catch (e) { error = e; }
  if (child) await new Promise((res) => (child.exitCode !== null || child.signalCode !== null ? res() : child.once("exit", res)));
  return { result, error, log: readLog(log), killed, child };
}

test("Codex resolver: always a new thread in the worktree, danger-full-access with approval never; awaits completion and returns its exit and last text", async () => {
  const { wt } = repoWithWorktree();
  const seen = [];
  const { result, log, killed } = await codex({ worktree: wt, model: "gpt-6.1-sol", effort: "high", threadId: "card-thread", onThread: (id) => seen.push(id) });
  assert.deepEqual(result, { code: 0, output: "Resolved the conflict.", by: "Codex" }, "another thread's message is ignored");
  const start = log.find((l) => l.method === "thread/start"), turn = log.find((l) => l.method === "turn/start");
  assert.equal(log.some((l) => l.method === "thread/resume"), false, "the card's thread is never continued, even if one is passed");
  assert.deepEqual([start.params.cwd, start.params.model, start.params.sandbox, start.params.approvalPolicy], [wt, "gpt-6.1-sol", "danger-full-access", "never"]);
  assert.deepEqual([turn.params.threadId, turn.params.model, turn.params.effort, turn.params.approvalPolicy, turn.params.sandboxPolicy],
    ["fake-new-thread", "gpt-6.1-sol", "high", "never", { type: "dangerFullAccess" }]);
  assert.deepEqual(seen, ["fake-new-thread"], "the new thread is reported for dismissal");
  assert.equal(killed.length, 1, "the process is ended once the turn completed");
});

test("Codex resolver: a failed turn is code 1 with its text; the process is killed", async () => {
  const { wt } = repoWithWorktree();
  const { result, killed } = await codex({ worktree: wt }, { FAKE_RESOLVER_STATUS: "failed" });
  assert.equal(result.code, 1);
  assert.match(result.output, /Resolved the conflict\.\nCodex's turn ended failed\./);
  assert.equal(killed.length, 1);
});

test("Codex resolver: the time limit stops it cleanly, killing the process; a signal already aborted starts nothing", async () => {
  const { wt } = repoWithWorktree();
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 300);
  const { error, killed, child } = await codex({ worktree: wt, signal: ac.signal }, { FAKE_RESOLVER_HANG: "1" });
  assert.match(error.message, /cancelled or ran past its time limit, so it was stopped/);
  assert.equal(killed.length, 1);
  assert.ok(child.exitCode !== null || child.signalCode !== null, "the fake exited");
  const gone = new AbortController(); gone.abort();
  const early = await codex({ worktree: wt, signal: gone.signal });
  assert.match(early.error.message, /cancelled or timed out before it started/);
  assert.equal(early.child, undefined, "no process was started");
  assert.equal(r.codexResolverPolicy, undefined, "no sandboxed (Auto) policy is left");
  assert.equal(r.forbiddenGit, undefined, "no command matching is left");
});

/** acpResolver on the fake ACP agent. */
async function acp(opts, env = {}) {
  const dir = tmp("acp"), log = path.join(dir, "log.jsonl"), killed = [];
  let started = 0;
  const start = (provider, cwd, home, onUpdate, onPermission, e) => {
    started++;
    return new AcpSession(spawn(process.execPath, [FAKE_ACP], { cwd, env: { ...e, FAKE_ACP_LOG: log, ...env } }), onUpdate, onPermission);
  };
  let result, error;
  try { result = await r.acpResolver({ provider: "grok", account: "grok-a", worktree: dir, prompt: "Resolve it.", signal: new AbortController().signal, start, kill: (c) => { killed.push(c.pid); c.kill(); }, ...opts }); }
  catch (e) { error = e; }
  return { result, error, log: readLog(log), killed, started };
}
const REQUESTS = JSON.stringify([
  { title: "Run shell", kind: "execute", rawInput: { command: "git push origin main" } },
  { title: "Run shell", kind: "execute", rawInput: { argv: ["git", "-C", "C:\\Dev Stuff\\wt", "push"] } },
  { title: "Run shell", kind: "execute", rawInput: { command: "powershell -Command \"git -C . push\"" } },
  { title: "Run shell", kind: "execute", rawInput: { command: "cmd /c git switch main" } },
  { title: "Run shell", kind: "execute", rawInput: { command: "sh -c 'git switch -c side'" } },
  { title: "Run shell", kind: "execute", rawInput: { command: "git merge --no-edit abc123" } },
  { title: "Edit a.txt", kind: "edit", rawInput: { path: "a.txt" } },
  { title: "Run shell", kind: "execute" },
]);

test("ACP resolver: always a new session, on the picked model and effort, in the most permissive advertised mode, every request allowed once", async () => {
  const seen = [];
  // A card session id passed anyway (an older caller) is never resumed: the runner takes none.
  const { result, log, killed, started } = await acp({ model: "fake-model-b", effort: "fake-high", sessionId: "card-session", onSession: (id) => seen.push(id) },
    { FAKE_ACP_MODES: "default,accept-edits,yolo", FAKE_ACP_REQUESTS: REQUESTS });
  assert.equal(log.some((l) => l.method === "session/resume" || l.method === "session/load"), false, "the card's session is never continued");
  assert.equal(log.filter((l) => l.method === "session/new").length, 1);
  assert.deepEqual(seen, ["fake-new-session"], "the new session is reported for dismissal");
  const set = log.filter((l) => l.method === "session/set_config_option").map((l) => [l.params.configId, l.params.value]);
  assert.deepEqual(set, [["agent_model", "fake-model-b"], ["reasoning", "fake-high"], ["agent_mode", "yolo"]]);
  const outcomes = log.filter((l) => l.asked).map((l) => l.outcome.optionId);
  assert.deepEqual(outcomes, ["yes", "yes", "yes", "yes", "yes", "yes", "yes", "yes"], "allow once, never allow always");
  assert.deepEqual([result.code, result.output, result.by], [0, "Done.", "Grok"]);
  assert.deepEqual([started, killed.length], [1, 1], "one process, ended once the turn ended");
  const agy = await acp({ provider: "antigravity", account: "agy" }, { FAKE_ACP_REQUESTS: REQUESTS });
  assert.deepEqual([agy.result.code, agy.result.by], [0, "Antigravity"], "no mode advertised: it runs in the agent's own mode, approving each request");
  assert.deepEqual(agy.log.filter((l) => l.method === "session/set_config_option").map((l) => l.params.value), ["fake-model-a"], "the agent's current model, by its exact id");
});

test("ACP resolver: the time limit stops it and ends the process; a signal already aborted starts nothing", async () => {
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 300);
  const hung = await acp({ signal: ac.signal }, { FAKE_ACP_MODES: "yolo", FAKE_ACP_HANG: "1" });
  assert.match(hung.error.message, /The Grok resolver was cancelled or ran past its time limit/);
  assert.equal(hung.killed.length, 1);
  const gone = new AbortController(); gone.abort();
  const early = await acp({ signal: gone.signal });
  assert.match(early.error.message, /The Grok resolver was cancelled or timed out before it started/);
  assert.equal(early.started, 0, "no process was started");
  const failed = await acp({ model: "no-such-model" }, { FAKE_ACP_MODES: "yolo" });
  assert.ok(failed.error, "an unadvertised model is refused");
  assert.equal(failed.killed.length, 1, "and the process is ended");
  assert.equal(failed.log.some((l) => l.method === "session/prompt"), false);
  assert.equal(r.noGuardedMode, undefined, "no guarded mode is left");
});

test("after a non-Claude resolver the worktree must still be on the task's branch", async () => {
  const { wt } = repoWithWorktree();
  await r.checkResolverBranch(wt, "task/x", "Codex");
  sh(wt, "switch", "-q", "-c", "elsewhere");
  await assert.rejects(r.checkResolverBranch(wt, "task/x", "Codex"), /^Error: The Codex resolver left the worktree off task\/x \(elsewhere\), so Finish stopped\. Return the worktree to task\/x, then press Finish again\.$/);
});
