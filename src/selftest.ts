import * as vscode from "vscode";
import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { Board, HookEvent, Status, accounts, isCardTerminal, paste, terminalName } from "./board";
import { antigravityModelOk } from "./acp";
import { approveCodex, codexAccounts, codexArgs, codexBinary, codexCommand, codexModels, codexWsl, pendingApprovals } from "./codex";
import { git } from "./git";
import { programPath } from "./program";
import { sleep } from "./sessions";
import { TEMP_MARKER } from "./workspace";
import { errMsg, readJson, tryOr } from "./util";

const real = fs.realpathSync.native, triggerLifetimeMs = 15 * 60_000, commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const isFile = (p: string) => fs.lstatSync(p, { throwIfNoEntry: false })?.isFile() === true;
const isDir = (p: string) => fs.lstatSync(p, { throwIfNoEntry: false })?.isDirectory() === true;
const makeLog = (out: string) => (step: string, data: object = {}) => fs.appendFileSync(out, JSON.stringify({ step, at: new Date().toISOString(), ...data }) + "\n");
const logError = (log: (s: string, d?: object) => void, e: unknown) => tryOr(() => log("error", { message: e instanceof Error ? e.stack : String(e) }), undefined);
const execOut = (file: string, args: string[], opts: Record<string, unknown> = {}) =>
  new Promise<string>((resolve, reject) => execFile(file, args, { encoding: "utf8", maxBuffer: 1 << 26, timeout: 60_000, ...opts }, (err, out) => (err ? reject(err) : resolve(String(out)))));
const waitUntil = async (ok: () => unknown, ms: number, interval = 1000) => {
  for (const end = Date.now() + ms; Date.now() < end && !ok(); ) await sleep(interval);
  return !!ok();
};
async function finishOrigin(cwd: string, origin: string): Promise<string> {
  if (!isDir(origin) || real(origin) !== origin) throw new Error("Finish self-test requires its sibling origin.git");
  const url = await git(cwd, ["config", "--get", "remote.origin.url"]);
  if (!path.isAbsolute(url) || real(url) !== origin || await git(cwd, ["remote", "get-url", "--all", "origin"]) !== url
    || await git(cwd, ["remote", "get-url", "--push", "--all", "origin"]) !== url) {
    throw new Error("Finish self-test requires exactly one local fetch and push destination");
  }
  const [gitDir, commonDir, bare, main] = (await git(origin, ["rev-parse", "--path-format=absolute", "--absolute-git-dir", "--git-common-dir", "--is-bare-repository", "refs/heads/main^{commit}"])).split(/\r?\n/);
  if (bare !== "true" || real(gitDir) !== origin || real(commonDir) !== origin || !commitId.test(main)) {
    throw new Error("Finish self-test requires a standalone bare origin with main");
  }
  return url;
}
async function requireFinishFixture(repo: string, origin: string): Promise<string> {
  if (await git(repo, ["symbolic-ref", "HEAD"]) !== "refs/heads/main" || await git(repo, ["config", "--get", "branch.main.remote"]) !== "origin"
    || await git(repo, ["config", "--get", "branch.main.merge"]) !== "refs/heads/main") {
    throw new Error("Finish self-test requires main tracking origin/main");
  }
  return finishOrigin(repo, origin);
}
type SelfTests = {
  selftest: (board: Board) => Promise<void>; "selftest-panel": (board: Board) => Promise<void>;
  "selftest-provider-panel": (board: Board) => Promise<void>; "selftest-codex": (board: Board) => Promise<void>;
  "selftest-finish": (board: Board, origin: string, account: string) => Promise<void>;
};
export async function runSelfTests(board: Board, tests: SelfTests): Promise<void> {
  let repo: string, origin: string, head: string;
  try {
    const { workspaceFile, workspaceFolders } = vscode.workspace;
    if (workspaceFile?.scheme !== "file" || workspaceFolders?.length !== 1 || workspaceFolders[0].uri.scheme !== "file") return;
    repo = real(board.repo);
    const fixture = path.dirname(repo), workspace = path.join(fixture, "fixture.code-workspace");
    const data = path.join(repo, ".entomatical"), dotGit = path.join(repo, ".git");
    if (repo !== path.join(fixture, "repo") || real(workspaceFolders[0].uri.fsPath) !== repo || !isFile(workspace) || real(workspaceFile.fsPath) !== workspace
      || !isFile(path.join(path.dirname(fixture), TEMP_MARKER)) || !isDir(board.dir) || real(board.dir) !== data || !isDir(dotGit)) return;
    if (!Object.keys(tests).some((name) => isFile(path.join(data, name)))) return;
    const [top, gitDir, commonDir, sha] = (await git(repo, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-common-dir", "HEAD"])).split(/\r?\n/);
    if (real(top) !== repo || real(gitDir) !== dotGit || real(commonDir) !== dotGit || !commitId.test(sha)) return;
    head = sha; origin = path.join(fixture, "origin.git");
  } catch { return; }
  for (const name of Object.keys(tests) as (keyof SelfTests)[]) {
    const trigger = path.join(board.dir, name);
    let account = "";
    try {
      if (!isFile(trigger)) continue;
      const text = fs.readFileSync(trigger, "utf8"), marker = JSON.parse(text), age = Date.now() - marker?.armedAt;
      if (marker?.test !== name || marker.repo !== repo || marker.head !== head || !Number.isSafeInteger(marker.armedAt) || age < 0 || age > triggerLifetimeMs) continue;
      if (name === "selftest-finish") {
        if (marker.account !== undefined && typeof marker.account !== "string") continue;
        account = marker.account?.trim() ?? "";
        await requireFinishFixture(repo, origin);
        if (!isFile(trigger) || fs.readFileSync(trigger, "utf8") !== text) continue;
      }
      fs.unlinkSync(trigger);
    } catch { continue; }
    if (name === "selftest-finish") await tests[name](board, origin, account);
    else await tests[name](board);
  }
}
interface Proc { ProcessId: number; ParentProcessId: number; Name: string }
async function processes(): Promise<Proc[]> {
  if (process.platform === "win32") {
    const ps = "$ErrorActionPreference = 'SilentlyContinue'; @(Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = [string]$_.Name } }) | ConvertTo-Json -Compress -Depth 2";
    const list = JSON.parse(await execOut(programPath("powershell.exe"), ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")], { windowsHide: true }));
    if (!Array.isArray(list) || !list.length) throw new Error("PowerShell listed no processes.");
    return list.map((p: any) => ({ ProcessId: Number(p.pid), ParentProcessId: Number(p.ppid), Name: String(p.name ?? "") }));
  }
  if (process.platform === "darwin" || !fs.existsSync("/proc")) {
    const procs: Proc[] = [];
    for (const line of (await execOut("ps", ["-axo", "pid=,ppid=,args="])).split(/\r?\n/)) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      if (m) procs.push({ ProcessId: Number(m[1]), ParentProcessId: Number(m[2]), Name: path.basename(m[3].trim().split(/\s+/)[0] ?? "") });
    }
    if (!procs.length) throw new Error("ps listed no processes.");
    return procs;
  }
  const out: Proc[] = [], entries = (await fs.promises.readdir("/proc")).filter((n) => /^\d+$/.test(n));
  const one = async (entry: string): Promise<Proc | undefined> => {
    try {
      const stat = await fs.promises.readFile(`/proc/${entry}/stat`, "utf8"), fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      return { ProcessId: Number(entry), ParentProcessId: Number(fields[1]) || 0, Name: stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")")) };
    } catch { return undefined; }
  };
  for (let i = 0; i < entries.length; i += 64) for (const p of await Promise.all(entries.slice(i, i + 64).map(one))) if (p) out.push(p);
  if (!out.length) throw new Error("/proc listed no processes.");
  return out;
}
function tree(all: Proc[], root: number): Proc[] {
  const out = all.filter((p) => p.ProcessId === root), seen = new Set(out.map((p) => p.ProcessId));
  for (let i = 0; i < out.length; i++) for (const p of all) if (p.ParentProcessId === out[i].ProcessId && !seen.has(p.ProcessId)) { seen.add(p.ProcessId); out.push(p); }
  return out;
}
function lastAssistant(stop: HookEvent | undefined): string | undefined {
  if (typeof stop?.last_assistant_message === "string") return stop.last_assistant_message;
  if (typeof stop?.transcript_path !== "string") return undefined;
  const lines = fs.readFileSync(stop.transcript_path, "utf8").trim().split("\n").filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    const e = JSON.parse(lines[i]), text = e.type === "assistant" && e.message?.content?.find?.((c: { type: string }) => c.type === "text")?.text;
    if (text) return text;
  }
  return undefined;
}

export async function panelTest(board: Board) {
  const log = makeLog(path.join(board.dir, "selftest-panel-result.jsonl"));
  await sleep(20_000);
  const pick = (e: HookEvent | undefined) => e && { source: e.source, cwd: e.cwd, transcript: e.transcript_path };
  log("begin");
  try {
    await vscode.commands.executeCommand("entomatical.usePanel");
    log("wrapper", { setting: vscode.workspace.getConfiguration("claudeCode").get("claudeProcessWrapper") });
    const signedIn = await signedInClaude();
    for (const account of [signedIn.find((a) => a.configDir), signedIn.find((a) => !a.configDir)]) {
      if (!account) continue;
      const task = board.add(`panel ${account.name}`, "Reply with just the word KIWI.", account.name);
      const alive = () => !!task.sessionId && board.external.has(task.sessionId);
      await board.startInPanel(task);
      const started = board.events(task.id).find((e) => e.hook_event_name === "SessionStart");
      const replied = await board.waitForEvent(task.id, "Stop", 0, 120_000);
      log("start-in-panel", { account: account.name, inWorktree: started?.cwd === task.worktree, promptSent: !!replied, answer: replied?.last_assistant_message, ...pick(started) });
      const closedAt = Date.now();
      await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
      log("close-panel", { ended: await waitUntil(() => !alive(), 60_000), seconds: Math.round((Date.now() - closedAt) / 1000) });
      const n = board.events(task.id).length;
      await board.openInPanel(task);
      const resumed = await board.waitForEvent(task.id, "SessionStart", n, 60_000);
      log("open-resumes", { account: account.name, sameSession: resumed?.session_id === task.sessionId, inWorktree: resumed?.cwd === task.worktree, ...pick(resumed) });
      await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
      await waitUntil(() => !alive(), 60_000);
    }
    const ids = new Set(board.external.keys());
    await vscode.commands.executeCommand("claude-vscode.editor.open");
    await sleep(10_000);
    const plain = [...board.external.values()].find((s) => !ids.has(s.sessionId));
    log("plain-panel", { started: !!plain, cwd: plain?.cwd, account: plain?.account ?? "~/.claude" });
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  } catch (e) { logError(log, e); }
  log("end");
}
const PANEL_TEST_TITLE = "provider panel";
export async function providerPanelTest(board: Board) {
  const log = makeLog(path.join(board.dir, "selftest-provider-panel-result.jsonl"));
  await sleep(20_000);
  log("begin");
  try {
    const account = board.accountList().find((a) => a.provider === "antigravity");
    if (!account) throw new Error("No Antigravity account on the board: connect it under Accounts first.");
    const marker = "panel-check.txt";
    await waitUntil(() => antigravityModelOk("gemini-4-neon-low"), 30_000);
    const model = antigravityModelOk("gemini-4-neon-low") ? "gemini-4-neon-low" : undefined;
    const task = board.add(PANEL_TEST_TITLE, `Run exactly this shell command once, without changing directory first, then reply with just the word DONE:\n\nnode -e "require('fs').writeFileSync('${marker}', process.cwd())"`, account.name, undefined, model);
    log("card", { model: task.model ?? null, effort: task.effort ?? null });
    const now = () => board.get(task.id) ?? task;
    const state = () => ({ status: now().status, interrupted: now().interrupted ?? false, live: board.live().includes(task.id), own: board.own().includes(task.id) });
    log("default", { extension: board.providerPanel("antigravity")?.extension, startsInPanel: board.startsInProviderPanel(task), route: board.routeOf(task, "panel").mode });
    const started = Date.now();
    await board.startInProviderPanel(task);
    log("start", { seconds: Math.round((Date.now() - started) / 1000), record: now().providerPanel, worktree: now().worktree, sessionId: now().sessionId ?? null, ...state() });
    const ended = await waitUntil(() => now().status === "review", 180_000), inWorktree = path.join(now().worktree ?? "", marker);
    log("turn-ended", { ended, seconds: Math.round((Date.now() - started) / 1000), ...state(), fileInWorktree: fs.existsSync(inWorktree) ? fs.readFileSync(inWorktree, "utf8") : null, fileInMain: fs.existsSync(path.join(board.repo, marker)) });
    const followed = Date.now();
    await board.sendToProviderPanel(now(), "Do not use any tool. Reply with just the word KIWI.");
    log("follow-up", { seconds: Math.round((Date.now() - followed) / 1000), takes: board.panelTakesFollowUp(now()), ...state() });
    log("follow-up-ended", { ended: await waitUntil(() => now().status === "review", 120_000), seconds: Math.round((Date.now() - followed) / 1000), ...state() });
    await board.sendToProviderPanel(now(), `Run exactly this shell command and wait for it to finish:\n\nnode -e "setTimeout(() => {}, 120000)"`);
    await sleep(10_000); log("before-stop", state());
    board.stop(now()); log("stop", state());
    await sleep(12_000); log("after-stop", state());
    await board.openProviderPanel(now());
    log("open", { ok: true }); log("conversation", { id: now().providerPanel?.conversation ?? null });
    const card = board.add("provider terminal", "Reply with just the word PLUM.", account.name, undefined, task.model);
    const at = () => board.get(card.id) ?? card, term = () => board.terminal(at());
    const args = () => {
      const file = (term()?.creationOptions as vscode.TerminalOptions | undefined)?.env?.ENTOMATICAL_AGY_LAUNCH;
      const run = file ? readJson<{ args?: string[] } | undefined>(file, undefined) : undefined;
      return run?.args ? run.args.map((a) => a.replace(/^(--prompt-interactive|--log-file)=[\s\S]*$/, "$1=…")) : null;
    };
    const ends = async () => { board.stop(at()); return waitUntil(() => !board.live().includes(card.id), 20_000); };
    await board.startCardTerminal(at());
    const first = args();
    await sleep(12_000); term()?.sendText("\r", false);
    const learned = await waitUntil(() => !!at().agyTerminal?.conversation, 30_000), turned = await waitUntil(() => at().status === "review", 120_000);
    const ran = at().agyTerminal?.conversation ?? null;
    log("terminal-card", { args: first, learned, turned, conversation: ran, status: at().status, ended: await ends() });
    board.update(at(), { agyTerminal: undefined });
    await board.startCardTerminal(at(), true);
    log("legacy-resume", { args: args(), same: !!ran && at().agyTerminal?.conversation === ran, status: at().status });
    await sleep(12_000);
    const plum = path.join(at().worktree!, "plum.txt");
    term()?.sendText("Do not read any file. Run exactly one shell command that writes the fruit word you replied with earlier in this conversation to the file plum.txt in the current directory. Then reply with just the word DONE.", false);
    await sleep(1500); term()?.sendText("\r", false);
    const wrote = await waitUntil(() => fs.existsSync(plum), 150_000);
    await sleep(5000);
    log("legacy-resume-turn", { wrote, plum: wrote ? fs.readFileSync(plum, "utf8").trim() : null, ended: await ends() });
    log("terminal-conversation", { id: ran });
  } catch (e) { logError(log, e); }
  log("end");
}

export async function finishTest(board: Board, origin: string, wanted: string) {
  const signedIn = await signedInClaude();
  const account = (wanted ? signedIn.find((a) => path.basename(a.configDir || "").toLowerCase() === wanted.toLowerCase()) : signedIn[0])?.name;
  if (!account) throw new Error(wanted ? `Finish self-test account folder is unavailable: ${wanted}` : "Finish self-test requires a signed-in account");
  const log = makeLog(path.join(board.dir, "selftest-finish-result.jsonl"));
  const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "(missing)");
  log("begin", { account });
  let trustTimer: ReturnType<typeof setTimeout> | undefined, term: vscode.Terminal | undefined;
  try {
    const task = board.add("finish selftest", "Append a new last line containing exactly TASK-LINE to a.txt. Do not commit. Then reply DONE.", account);
    const opened = vscode.window.onDidOpenTerminal((t) => {
      if (!t.name.includes(task.id)) return;
      opened.dispose();
      trustTimer = setTimeout(() => {
        trustTimer = undefined;
        if (!board.events(task.id).some((e) => e.hook_event_name === "SessionStart")) t.sendText("\u001b[A\r", false);
      }, 15_000);
      trustTimer.unref?.();
    });
    term = await board.start(task).finally(() => { opened.dispose(); if (trustTimer !== undefined) { clearTimeout(trustTimer); trustTimer = undefined; } });
    if (!term) throw new Error("the task session did not start in a terminal");
    const stop = await board.waitForEvent(task.id, "Stop", 0, 300_000);
    log("task-edited", { stopped: !!stop, aTxt: read(path.join(task.worktree!, "a.txt")) });
    if (!stop) throw new Error(`the task session did not finish its turn: ${board.events(task.id).map((e) => `${e.hook_event_name}${e.tool_name ? `(${e.tool_name})` : ""}`).join(", ")}`);

    const url = await requireFinishFixture(board.repo, origin), other = path.join(board.dir, "selftest-other-clone");
    fs.rmSync(other, { recursive: true, force: true });
    await git(board.dir, ["clone", "-q", "-b", "main", "--", url, other]);
    fs.appendFileSync(path.join(other, "a.txt"), "REMOTE-LINE\n");
    await git(other, ["-c", "user.name=selftest", "-c", "user.email=selftest@example.invalid", "commit", "-qam", "Remote edit"]);
    await finishOrigin(other, origin);
    await git(other, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
    log("remote-edited", { originA: await git(other, ["show", "HEAD:a.txt"]) });

    const steps: string[] = [];
    let notes: false | string[] = false;
    try {
      await requireFinishFixture(board.repo, origin);
      await finishOrigin(task.worktree!, origin);
      notes = await board.complete(task, async (p, related) => {
        log("plan", { plan: { ...p, related: related.map((t) => t.id) } });
        return p?.target === "main" && p.remote === "origin" && p.remoteBranch === "main";
      }, (s) => { steps.push(s); log("step", { step: s }); }, undefined, undefined,
      { stopsWork: false, beforePush: async (worktree) => { await requireFinishFixture(board.repo, origin); await finishOrigin(worktree, origin); } });
      log("finished", { ok: notes !== false, notes });
    } catch (e) { log("finished", { ok: false, error: errMsg(e) }); }
    log("result", {
      steps, terminalClosed: !board.terminal(task), cardStatus: task.status, worktreeExists: !!task.worktree && fs.existsSync(task.worktree),
      originA: await git(board.repo, ["show", "origin/main:a.txt"]).catch((e) => `(${e.message})`), mainA: read(path.join(board.repo, "a.txt")),
      mainIsOrigin: (await git(board.repo, ["rev-parse", "HEAD"])) === (await git(board.repo, ["rev-parse", "origin/main"]).catch(() => "")),
      mainLog: await git(board.repo, ["log", "--oneline", "-6"]), mainStatus: await git(board.repo, ["status", "--porcelain"]),
    });
    tryOr(() => fs.rmSync(other, { recursive: true, force: true }), undefined);
  } catch (e) { logError(log, e); }
  finally {
    if (trustTimer !== undefined) clearTimeout(trustTimer);
    if (term && !term.exitStatus) tryOr(() => term!.dispose?.(), undefined);
  }
  tryOr(() => log("end"), undefined);
  await vscode.commands.executeCommand("workbench.action.closeWindow");
}
async function signedInClaude() {
  const end = Date.now() + 60_000;
  for (;;) {
    const signedIn = accounts().filter((a) => !a.provider);
    if (signedIn.length) return signedIn;
    if (Date.now() >= end) throw new Error("This check requires a signed-in Claude account.");
    await sleep(1000);
  }
}

export async function selfTest(board: Board) {
  const log = makeLog(path.join(board.dir, "selftest-result.jsonl"));
  const prompt = "Line one: reply with the word KIWI.\nLine two: also include the word LIME.";
  const notes: string[] = [];
  const sub = board.onStatus((e) => notes.push(`${e.from}>${e.to}`));
  let trustTimer: ReturnType<typeof setTimeout> | undefined, slowTimer: ReturnType<typeof setTimeout> | undefined;
  let term: vscode.Terminal | undefined, term2: vscode.Terminal | undefined, term3: vscode.Terminal | undefined;
  try {
    const [account] = await signedInClaude(), task = board.add("selftest", prompt, account);
    const names = (from: number) => board.events(task.id).slice(from).map((e) => e.hook_event_name);
    log("begin", { task: task.id });
    await vscode.commands.executeCommand("entomatical.board.focus");
    trustTimer = setTimeout(() => {
      trustTimer = undefined;
      if (board.events(task.id).length) return;
      log("trust-prompt-answered");
      vscode.window.terminals.find((t) => isCardTerminal(t.name, task))?.sendText("\u001b[A\r", false);
    }, 15_000);
    trustTimer.unref?.();
    slowTimer = setTimeout(() => { slowTimer = undefined; board.events(task.id).length || log("not-ready-after-60s", { worktree: task.worktree }); }, 60_000);
    slowTimer.unref?.();
    term = (await board.start(task))!;
    if (trustTimer !== undefined) { clearTimeout(trustTimer); trustTimer = undefined; }
    if (slowTimer !== undefined) { clearTimeout(slowTimer); slowTimer = undefined; }
    const submit = await board.waitForEvent(task.id, "UserPromptSubmit", 0, 30_000);
    log("first-prompt", { worktree: task.worktree, arrived: submit?.prompt, exact: submit?.prompt === prompt });
    const stop1 = await board.waitForEvent(task.id, "Stop", 0, 120_000);
    log("first-answer", { status: task.status, answer: lastAssistant(stop1), events: names(0), transitions: notes });

    let n = board.events(task.id).length;
    await board.send(task, "Write a 250-word story about a fox. Do not use any tools.");
    await board.waitForEvent(task.id, "UserPromptSubmit", n, 30_000);
    await sleep(3000);
    const busy = task.status, followUp = "Do not use tools.\nThen reply with only the word MANGO.";
    await board.send(task, followUp);
    let stop2: HookEvent | undefined;
    for (const end = Date.now() + 180_000; Date.now() < end; await sleep(1000)) {
      const ev = board.events(task.id).slice(n), submitted = ev.findIndex((e) => e.hook_event_name === "UserPromptSubmit" && e.prompt === followUp);
      if (submitted < 0) continue;
      stop2 = ev.slice(submitted + 1).find((e) => e.hook_event_name === "Stop" && /^MANGO[.!]?$/i.test(lastAssistant(e)?.trim() ?? ""));
      if (stop2) break;
    }
    log("busy-follow-up", {
      statusWhenSent: busy,
      prompts: board.events(task.id).slice(n).filter((e) => e.hook_event_name === "UserPromptSubmit").map((e) => e.prompt),
      events: names(n), answer: lastAssistant(stop2),
    });

    const pid = (await term.processId)!, before = tree(await processes(), pid);
    term.dispose(); term = undefined;
    await sleep(5000);
    const after = await processes();
    const alive = before.filter((p) => after.some((a) => a.ProcessId === p.ProcessId && a.Name === p.Name));
    log("stop", { pid, before: before.map((p) => `${p.ProcessId} ${p.Name}`), alive: alive.map((p) => `${p.ProcessId} ${p.Name}`) });

    n = board.events(task.id).length;
    term2 = (await board.resume(task))!;
    const started = await board.waitForEvent(task.id, "SessionStart", n, 60_000);
    log("resume-start", { ok: !!started, source: started?.source, sameSession: started?.session_id === task.sessionId, exit: term2.exitStatus });
    if (!started) throw new Error("resume did not start");
    await sleep(1500);
    await board.send(task, "Which words did you reply with in your very first answer? Reply with just those words.");
    log("resume-answer", { answer: lastAssistant(await board.waitForEvent(task.id, "Stop", n, 120_000)) });
    term2.dispose(); term2 = undefined;

    const dir = path.join(board.dir, "selftest-statusline");
    fs.mkdirSync(dir, { recursive: true });
    const statusFile = path.join(dir, "status.jsonl").replace(/\\/g, "/"), settings = path.join(dir, "settings.json");
    fs.writeFileSync(settings, JSON.stringify({ statusLine: { type: "command", command: `node "${board.hookScript.replace(/\\/g, "/")}" "${statusFile}"` } }));
    term3 = vscode.window.createTerminal({ name: "AB selftest statusline", shellPath: programPath("claude"), shellArgs: ["--settings", settings], cwd: task.worktree });
    await sleep(20_000);
    term3.sendText(paste("Reply with the word OK."), false);
    await sleep(30_000);
    term3.dispose(); term3 = undefined;
    const lines = fs.existsSync(statusFile) ? fs.readFileSync(statusFile, "utf8").trim().split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)) : [];
    const withLimits = lines.filter((l) => l.rate_limits);
    log("statusline", { calls: lines.length, withRateLimits: withLimits.length, rateLimits: withLimits.at(-1)?.rate_limits, keys: Object.keys(lines.at(-1) ?? {}) });
  } catch (e) { logError(log, e); }
  finally {
    if (trustTimer !== undefined) clearTimeout(trustTimer);
    if (slowTimer !== undefined) clearTimeout(slowTimer);
    for (const t of [term, term2, term3]) tryOr(() => t?.dispose?.(), undefined);
    sub.dispose();
  }
  tryOr(() => log("end"), undefined);
  await vscode.commands.executeCommand("workbench.action.closeWindow");
}
export function approvalPrompt(platform: NodeJS.Platform = process.platform): string {
  return platform !== "win32"
    ? "Run the shell command `touch approval-selftest.txt` in the current folder. The sandbox is read-only, so request approval to run it outside the sandbox. Then reply DONE."
    : "Run the shell command `New-Item -ItemType File approval-selftest.txt` in the current folder. The sandbox is read-only, so request approval to run it outside the sandbox. Then reply DONE.";
}
export async function answerApproval(term: Pick<vscode.Terminal, "sendText">, platform: NodeJS.Platform = process.platform) {
  if (platform === "win32") await sleep(2000);
  term.sendText("y", false);
}
function codexTerminal(name: string, cwd: string, events: string, args: string[]): vscode.Terminal {
  const run = codexCommand(args, cwd, { ...process.env, ENTOMATICAL_EVENTS: events });
  const term = vscode.window.createTerminal({ name, shellPath: run.file, shellArgs: run.args, cwd,
    env: { ENTOMATICAL_EVENTS: run.env.ENTOMATICAL_EVENTS, ...(run.env.WSLENV !== undefined ? { WSLENV: run.env.WSLENV } : {}) } });
  term.show(true);
  return term;
}
export async function codexSelfTest(board: Board) {
  const log = makeLog(path.join(board.dir, "selftest-codex-result.jsonl")), notes: string[] = [];
  const sub = board.onStatus((e) => notes.push(`${e.task.id}:${e.from}>${e.to}`)), editorMode = board.codexEditor;
  board.codexEditor = () => false;
  let term: vscode.Terminal | undefined, gateTerm: vscode.Terminal | undefined, resumed: vscode.Terminal | undefined, found: vscode.Terminal | undefined;
  try {
    await waitUntil(() => codexAccounts().length, 60_000, 500);
    const account = codexAccounts()[0]?.name;
    if (!account) throw new Error("no signed-in Codex account");
    const model = codexModels().find((m) => m.model.includes("luna")) ?? codexModels()[0];
    if (!model) throw new Error("the signed-in Codex CLI lists no models, so the self-test has no exact model id to run");
    const effort = model?.efforts.includes("low") ? "low" : undefined;
    log("begin", { binary: codexBinary(), wsl: codexWsl()?.distro, account, model: model?.model, effort });
    const task = board.add("codex selftest", "Reply with the single word KIWI.", account, undefined, model?.model, effort);
    const statusAt = (s: Status) => waitUntil(() => task.status === s, 120_000, 500);
    await board.ensureWorktree(task);
    const pending = await pendingApprovals(task.worktree!);
    await approveCodex(pending);
    const after = await pendingApprovals(task.worktree!);
    log("hook-approval", { approved: pending.hooks.length, folder: pending.folder, folderUnknown: pending.folderUnknown, stillPending: after.hooks.length, folderStillUntrusted: !!after.folder });
    term = (await board.start(task))!;
    const started = await board.waitForEvent(task.id, "SessionStart", 0, 60_000), done1 = await statusAt("review");
    log("first-turn", { started: !!started, sessionIsThread: task.sessionId === started?.session_id, review: done1, reply: board.lastReply(task),
      prompts: board.prompts(task), transcript: board.transcriptOf(task), events: board.events(task.id).map((e) => e.hook_event_name) });
    const gate = board.add("codex approval selftest", approvalPrompt(codexWsl() ? "linux" : process.platform), account, undefined, model?.model, effort);
    await board.ensureWorktree(gate);
    gateTerm = codexTerminal(terminalName(gate), gate.worktree!, board.eventsFile(gate.id), ["-s", "read-only", ...codexArgs({ model: model?.model, effort, prompt: gate.prompt })]);
    const waiting = await waitUntil(() => gate.status === "needs-input", 120_000, 500);
    let refused = false;
    try { board.send(gate, "this must be refused"); } catch { refused = true; }
    log("approval", { needsInput: waiting, followUpRefused: refused, events: board.events(gate.id).map((e) => e.hook_event_name) });
    if (waiting) await answerApproval(gateTerm);
    log("approved", { review: await waitUntil(() => gate.status === "review", 120_000, 500), fileMade: fs.existsSync(path.join(gate.worktree!, "approval-selftest.txt")), reply: board.lastReply(gate) });
    gateTerm.dispose(); gateTerm = undefined;
    board.send(task, "Run the shell command `sleep 60` and then reply DONE.");
    await waitUntil(() => board.events(task.id).some((e) => e.hook_event_name === "PostToolUse" || e.hook_event_name === "PermissionRequest") || task.status === "running", 60_000, 500);
    await sleep(4000);
    const before = task.status;
    term.sendText("\u001b", false);
    log("interrupt", { statusBefore: before, interruptHook: await waitUntil(() => board.events(task.id).some((e) => e.hook_event_name === "Interrupt"), 30_000, 500), status: task.status });
    board.send(task, "Use your spawn_agent tool to start one sub-agent whose task is to reply with the single word OK, wait for its answer, then reply DONE.");
    await sleep(2000); await statusAt("review");
    const agents = board.subagentsOf(task);
    log("subagent", { count: agents.length, agents: agents.map((a) => ({ type: a.type, done: a.done, model: a.model, lifecycle: a.lifecycle })) });
    const thread = task.sessionId;
    term.dispose(); term = undefined;
    await sleep(3000);
    const n = board.events(task.id).length;
    resumed = await board.resume(task); resumed?.show(true);
    await sleep(8000);
    board.send(task, "Which single word did you reply with in your very first answer? Reply with just that word.");
    const back = await board.waitForEvent(task.id, "SessionStart", n, 120_000);
    log("resume-start", { ok: !!back, source: back?.source, sameThread: back?.session_id === thread, exit: resumed?.exitStatus, events: board.events(task.id).slice(n).map((e) => e.hook_event_name) });
    const stop = await board.waitForEvent(task.id, "Stop", n, 120_000);
    log("resume", { sameThread: stop?.session_id === thread, answer: stop?.last_assistant_message });
    board.terminal(task)?.dispose(); resumed?.dispose(); resumed = undefined;
    found = codexTerminal("selftest codex found", task.worktree!, path.join(board.dir, "selftest-found.jsonl"), codexArgs({ model: model?.model, effort, prompt: "Reply with the single word PLUM." }));
    const earlier = new Set(board.tasks.map((t) => t.id)), card = () => board.tasks.find((t) => t.adopted && t.provider === "codex" && !earlier.has(t.id));
    const adopted = await waitUntil(card, 90_000, 500);
    log("found", { adopted, card: card() && { status: card()!.status, prompt: card()!.prompt, worktree: card()!.worktree, account: card()!.account } });
    found.dispose(); found = undefined;
    log("found-closed", { done: await waitUntil(() => card()?.status === "done", 40_000, 500), ended: card()?.ended });
  } catch (e) { logError(log, e); }
  finally {
    for (const t of [term, gateTerm, resumed, found]) tryOr(() => t?.dispose?.(), undefined);
    board.codexEditor = editorMode; sub.dispose();
  }
  tryOr(() => log("transitions", { notes }), undefined); tryOr(() => log("end"), undefined);
  await vscode.commands.executeCommand("workbench.action.closeWindow");
}
