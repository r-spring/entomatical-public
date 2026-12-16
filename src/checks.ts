import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFile, execFileSync } from "child_process";
import type { Board, Task } from "./board";
import { checkRuleId, doneWhenConditions, isTop } from "./done-review";
import { runCards } from "./orchestrator";
import { alive, readJson, saveJson, startWorker, type Receipt } from "./jobs";
import { lruGet, lruSet } from "./sessions";
import { tempEnv, tempRoot } from "./workspace";
import { rerootBoardPath } from "./moved";
import { programPath } from "./program";
import { errMsg, tryOr } from "./util";

const KEEP_RUNS = 10, RETIRE_KILL_GRACE_MS = 5_000;
type CheckWorktreeState = { revision?: string; clean: boolean };
function worktreeState(worktree: string, branch?: string): CheckWorktreeState {
  try {
    const out = execFileSync(programPath("git"), ["status", "--porcelain=v2", "--branch", "--untracked-files=all", "--ignore-submodules=none"], {
      cwd: worktree, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"], timeout: 5000,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
    });
    let revision: string | undefined, head: string | undefined, dirty = false;
    for (const line of out.split(/\r?\n/)) {
      if (!line) continue;
      if (line.startsWith("# branch.oid ")) { const oid = line.slice(13).trim(); if (oid && oid !== "(initial)") revision = oid; }
      else if (line.startsWith("# branch.head ")) head = line.slice(14).trim();
      else if (!line.startsWith("# ")) dirty = true;
    }
    return { revision, clean: !!revision && !dirty && (!branch || (head !== "(detached)" && head === branch)) };
  } catch { return { clean: false }; }
}
const treeAt = (worktree: string, branch?: string) => { const s = worktreeState(worktree, branch); return s.clean ? s.revision : undefined; };

function runsJob(pid: number, run: string, strict: boolean): boolean {
  try { return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").includes(path.join(run, "job.json")); }
  catch (e) { if (strict && !["ENOENT", "ESRCH"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e; return false; }
}

function windowsCommandLine(pid: number, cb: (line: string | undefined) => void): void {
  const ps = Buffer.from(`(Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}").CommandLine`, "utf16le").toString("base64");
  execFile(programPath("powershell.exe"), ["-NoProfile", "-NonInteractive", "-EncodedCommand", ps], { encoding: "utf8", windowsHide: true, timeout: 15_000 }, (err, stdout) => cb(err ? undefined : stdout));
}

function worker(run: string, strict = false, launchedIn = run): { receipt?: Receipt; live: boolean } {
  let receipt: Receipt | undefined;
  for (const name of ["receipt.json", "launch.json"]) {
    try { receipt = readJson<Receipt>(path.join(run, name)); break; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  }
  if (process.platform === "linux") return { receipt, live: receipt?.status === "running" && !!receipt.pid && runsJob(receipt.pid, launchedIn, strict) };
  const sameBoot = !receipt?.bootTime || Math.abs(receipt.bootTime - (Date.now() - os.uptime() * 1000)) < 120_000;
  return { receipt, live: receipt?.status === "running" && !!receipt.pid && alive(receipt.pid) && sameBoot && Date.now() - (receipt?.heartbeat ?? 0) < 60_000 };
}

export interface CatalogueEntry { run: string; what?: string; minutes?: number }
export type Catalogue = Record<string, CatalogueEntry>;
export const CATALOGUE_PATH = path.join("workflows", "checks.json");
export function readCatalogue(repo: string): Catalogue | undefined {
  const file = path.join(repo, CATALOGUE_PATH);
  let text: string;
  try { text = fs.readFileSync(file, "utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw new Error(`Cannot read ${file}: ${errMsg(e)}`); }
  try {
    const raw = JSON.parse(text);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("expected an object of named checks");
    const out: Catalogue = {};
    for (const [name, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!name.trim() || !v || typeof v !== "object" || Array.isArray(v) || typeof (v as CatalogueEntry).run !== "string" || !(v as CatalogueEntry).run.trim())
        throw new Error(`check ${JSON.stringify(name)} needs a nonempty run command`);
      out[name] = v as CatalogueEntry;
    }
    return out;
  } catch (e) { throw new Error(`Invalid ${file}: ${errMsg(e)}`); }
}
export function ensureCatalogue(repo: string): Catalogue {
  const existing = readCatalogue(repo);
  if (existing) return existing;
  const file = path.join(repo, CATALOGUE_PATH);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try { fs.writeFileSync(file, "{}\n", { flag: "wx" }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  return readCatalogue(repo)!;
}
const squashSpace = (s: string) => s.trim().replace(/\s+/g, " ");
export const inCatalogue = (command: string, catalogue: Catalogue) => {
  const c = squashSpace(command);
  return Object.keys(catalogue).find((name) => squashSpace(catalogue[name].run) === c || squashSpace(name) === c);
};
export const CHECK_TIME_FACTOR = 3, DEFAULT_CHECK_MINUTES = 10, MAX_CHECK_LIMIT_MS = 24 * 60 * 60_000;
export const checkLimitMs = (minutes: unknown) => {
  const estimate = typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_CHECK_MINUTES;
  return Math.min(MAX_CHECK_LIMIT_MS, Math.max(1, Math.round(estimate * CHECK_TIME_FACTOR * 60_000)));
};
export const checkLimitsMs = (commands: string[], catalogue: Catalogue | undefined) => commands.map((c) => checkLimitMs(catalogue?.[inCatalogue(c, catalogue) ?? ""]?.minutes));
export function limitToCatalogue(commands: string[], catalogue: Catalogue | undefined): { kept: string[]; refused: string[] } {
  if (!catalogue) return { kept: [], refused: [...commands] };
  const kept: string[] = [], refused: string[] = [];
  for (const c of commands) { const name = inCatalogue(c, catalogue); if (name) kept.push(catalogue[name].run); else refused.push(c); }
  return { kept, refused };
}
export const catalogueOrNone = (repo: string): Catalogue | undefined => tryOr(() => readCatalogue(repo), undefined);
export const checkCommand = (name: string, catalogue: Catalogue | undefined) => { const found = name.trim() && catalogue ? inCatalogue(name, catalogue) : undefined; return found ? catalogue![found].run : undefined; };
export function withConditionChecks(completion: Task["completion"], catalogue: Catalogue | undefined): Task["completion"] {
  if (!completion?.conditions?.length) return completion;
  const add = completion.conditions.map((c) => checkCommand(c.check ?? "", catalogue)).filter((x): x is string => !!x && !completion.commands.includes(x));
  return add.length ? { ...completion, commands: [...completion.commands, ...new Set(add)] } : completion;
}

export interface WorkState { head?: string; clean?: boolean }
export type EvidenceState = "pass" | "fail" | "stale" | "running" | "needs-evidence" | "confirmed" | "met" | "not-met";
export interface ConditionEvidence { index: number; text: string; check?: string; state: EvidenceState; by: string; detail: string; objective?: EvidenceState; need?: string; unclean?: boolean; log?: number; revision?: string; at?: string }
export interface DoneConfirmation { text: string; note: string; by: "the user"; at: string; revision?: string }
interface CheckJob { commands: string[]; revision?: string; at?: string; clean?: boolean; conditions?: { text: string; check: string; command?: string }[] }
type CommandResult = { exitCode: number | null; timedOut?: boolean } | undefined;
export interface CheckCommandReceipt { command: string; exitCode: number | null; timedOut?: boolean; passed: boolean }
export interface CheckReceiptSummary { revision?: string; clean?: boolean; commands: CheckCommandReceipt[] }

const short = (rev?: string) => rev ? rev.slice(0, 7) : "an unrecorded revision";
const RUN_CACHE_MAX = 200;
const runCache = new Map<string, { job?: CheckJob; results: CommandResult[] }>();
function readRun(run: string, finished: boolean, complete = false): { job?: CheckJob; results: CommandResult[] } {
  const hit = finished ? lruGet(runCache, run) : undefined;
  if (hit) return hit;
  let transientError = false;
  const read = <T>(name: string): T | undefined => {
    try { return readJson<T>(path.join(run, name)); }
    catch (e) { if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") transientError = true; return undefined; }
  };
  const job = read<CheckJob>("job.json");
  const results = Array.isArray(job?.commands) ? job!.commands.map((_, i) => read<{ exitCode: number | null; timedOut?: boolean }>(`check-${i}.json`)) : [];
  const out = { job, results };
  if (finished && job && !transientError && !(complete && results.some((r) => r === undefined))) {
    lruSet(runCache, run, out, RUN_CACHE_MAX);
  }
  return out;
}

export function summarizeCheckRun(task: Task): CheckReceiptSummary | undefined {
  const k = task.checks;
  if (!k?.run) return undefined;
  const { job, results } = readRun(k.run, k.status !== "running", k.status === "complete");
  if (!job || !Array.isArray(job.commands)) return undefined;
  const commands = job.commands.flatMap((command, i): CheckCommandReceipt[] => {
    const r = results[i];
    return r ? [{ command, exitCode: r.exitCode ?? null, ...(r.timedOut ? { timedOut: true } : {}), passed: r.exitCode === 0 && !r.timedOut }] : [];
  });
  const revision = job.revision ?? k.revision, clean = job.clean ?? k.clean;
  return { ...(revision !== undefined ? { revision } : {}), ...(clean !== undefined ? { clean } : {}), commands };
}

function conditionsOf(task: Task) {
  const c = task.completion;
  return !c ? [] : c.conditions?.length ? c.conditions : doneWhenConditions(c.doneWhen).map((text) => ({ text, evidence: "", check: "", basis: "" }));
}

function checkEvidence(task: Task, text: string, check: string, work: WorkState): Omit<ConditionEvidence, "index" | "text"> {
  const k = task.checks, by = `check ${check}`;
  if (!k?.run) return { check, state: "needs-evidence", by, detail: task.completion?.commands.length ? `Check ${check} has not run yet: it runs when the work comes to Review.` : `Check ${check} is not set to run: it is not in workflows/checks.json.` };
  if (k.status === "running") return { check, state: "running", by, detail: `Check ${check} is running.` };
  const { job, results } = readRun(k.run, true, k.status === "complete");
  if (!job) return { check, state: "needs-evidence", by, detail: `The last check run has no readable record. Retry checks.` };
  const entry = job.conditions?.find((x) => x.text === text && x.check === check);
  if (!entry) {
    const moved = job.conditions?.some((x) => x.check === check);
    return { check, state: moved ? "stale" : "needs-evidence", by, detail: moved ? `The condition changed after check ${check} ran. Retry checks.` : `The last check run did not include check ${check}. Retry checks.` };
  }
  if (!entry.command) return { check, state: "needs-evidence", by, detail: `Check ${check} is not in workflows/checks.json, so nothing ran for it.` };
  const i = job.commands.indexOf(entry.command), r = i < 0 ? undefined : results[i], named = `${by} (${entry.command})`;
  if (!r) return { check, state: "needs-evidence", by: named, detail: k.status === "error" ? `Check ${check} did not run: an earlier check failed or the run stopped.` : `Check ${check} has no result in the last run.` };
  const passed = r.exitCode === 0 && !r.timedOut, base = { check, by: named, log: i, revision: job.revision, at: job.at };
  const dirtyRun = job.clean === false || (k.status === "complete" && k.clean === false);
  const why = job.revision && work.head && job.revision !== work.head ? `It ran on ${short(job.revision)}; the work is now at ${short(work.head)}.`
    : !dirtyRun && work.clean === false ? "The worktree has changed since (uncommitted changes)."
    : dirtyRun && work.clean === true ? "It ran on uncommitted changes that are gone now." : !job.revision ? "The run recorded no revision." : "";
  const result = passed ? "passed" : r.timedOut ? "timed out" : `exited with ${r.exitCode}`;
  if (why) return { ...base, state: "stale", detail: `Check ${check} ${result} on ${short(job.revision)}, which no longer applies. ${why} Retry checks.` };
  if (dirtyRun) return { ...base, state: passed ? "pass" : "fail", unclean: true, detail: `Check ${check} ${result} on uncommitted work at ${short(job.revision)}. Commit the work and Retry checks to prove a revision.` };
  return { ...base, state: passed ? "pass" : "fail", detail: `Check ${check} ${result} on ${short(job.revision)}.` };
}

export function conditionEvidence(task: Task, work: WorkState): ConditionEvidence[] {
  const review = task.doneReview;
  return conditionsOf(task).map((c, index) => {
    const text = c.text, check = c.check?.trim(), objective = check ? checkEvidence(task, text, check, work) : undefined;
    if (objective && (objective.state === "pass" || objective.state === "fail" || objective.state === "running")) return { index, text, ...objective, objective: objective.state };
    const mine = task.doneEvidence?.find((x) => x.text === text), finding = review?.findings.find((f) => f.conditionIndex === index + 1 && f.condition === text);
    const confirmed: ConditionEvidence | undefined = mine && { index, text, check, objective: objective?.state, need: objective?.detail, at: mine.at, revision: mine.revision, by: "the user",
      detail: mine.revision && work.head && mine.revision !== work.head ? `the user confirmed it on ${short(mine.revision)}; the work is now at ${short(work.head)}. Evidence then: ${mine.note}` : mine.note,
      state: mine.revision && work.head && mine.revision !== work.head ? "stale" : "confirmed" };
    const reviewed: ConditionEvidence | undefined = finding && { index, text, check, objective: objective?.state, need: objective?.detail, at: review!.at, by: `Review (${review!.model})`,
      detail: review!.workedAfter ? `The session worked after this review. It said: ${finding.evidence}` : finding.evidence,
      state: review!.workedAfter ? "stale" : finding.status === "met" ? "met" : finding.status === "not-met" ? "not-met" : "needs-evidence" };
    const live = [confirmed, reviewed].filter((x): x is ConditionEvidence => !!x).sort((a, b) => (a.state === "stale" ? 1 : 0) - (b.state === "stale" ? 1 : 0) || (b.at ?? "").localeCompare(a.at ?? ""));
    if (live[0] && live[0].state !== "stale") return live[0];
    if (objective) return { index, text, ...objective, objective: objective.state };
    return live[0] ?? { index, text, state: "needs-evidence", by: "", detail: "No evidence yet: run Review, or confirm it with the evidence." };
  });
}

export function requiredEvidenceProblem(task: Task, work: WorkState): string | undefined {
  const label: Record<string, string> = { fail: "Fail", stale: "Stale", running: "running", "needs-evidence": "Needs evidence" };
  const open = conditionEvidence(task, work).filter((e) => e.check && (e.objective !== "pass" || e.unclean));
  if (!open.length) return;
  return `Done when evidence is not current: ${open.map((e) => `${e.index + 1}. ${e.text}: ${e.unclean ? "Not on a commit" : label[e.objective ?? "needs-evidence"] ?? e.objective} (${e.need ?? e.detail})`).join(" ")}`;
}

export class TaskChecks {
  onResult?: (task: Task, passed: boolean, error?: string) => void;
  private stoppingPids = new Set<number>();
  private retireSignalled = new Map<number, number>();
  private disposed = false;
  constructor(private board: Board) {}
  dispose() { this.disposed = true; this.onResult = undefined; this.stoppingPids.clear(); this.retireSignalled.clear(); }
  owns(task: Task) { return !!task.completion?.commands.length; }
  deliveryProblem(task: Task, startMissing = false): string | undefined {
    const commands = task.planRun?.deliveryCommands;
    if (!commands) return;
    if (!commands.length || JSON.stringify(commands) !== JSON.stringify(task.completion?.commands)) return "The delivery rule differs from the commands approved for this plan.";
    const state = task.worktree && task.branch ? worktreeState(task.worktree, task.branch) : undefined, revision = state?.clean && state.revision;
    if (!revision) return "Delivery checks require a clean checkout of the plan branch. Commit the repair before running ready.";
    const c = task.checks;
    if (c?.status === "running") return "Delivery checks are running. See board.js show self, then retry ready.";
    if (c?.status === "complete" && c.clean && c.revision === revision && c.phase === "delivery" && c.at && path.dirname(c.run) === path.join(this.board.dir, "checks", task.id)) {
      try {
        const r = readJson<Receipt>(path.join(c.run, "receipt.json"));
        if (r.status === "complete" && r.checksPassed === true && r.revision === revision && r.phase === c.phase && r.at === c.at
          && r.ruleId === checkRuleId(task.prompt, task.completion, []) && JSON.stringify(r.commands) === JSON.stringify(commands)) return;
      } catch {}
    }
    const reason = c?.status === "error" && c.revision === revision ? c.error || "Delivery checks failed." : "No current passing delivery receipt.";
    if (!startMissing) return reason;
    this.start(task, true, state);
    return `${reason} Started delivery checks on ${revision}. See board.js show self, then retry ready.`;
  }
  deliveryRevision(task: Task): string | undefined {
    if (!task.planRun?.deliveryCommands) return;
    const problem = this.deliveryProblem(task);
    if (problem) throw new Error(`${problem} Run board.js ready on the plan card to verify its current commit.`);
    return task.checks!.revision;
  }
  retry(task: Task) {
    if ((task.governed || task.planRun?.deliveryCommands) && (task.paused || task.cancelled || task.status === "done")) throw new Error("Delivery checks require an active run.");
    if (!task.planRun?.deliveryCommands) return this.start(task, !!task.governed);
    const problem = this.deliveryProblem(task, true);
    if (problem && task.checks?.status !== "running") throw new Error(problem);
  }
  start(task: Task, planDelivery = false, knownState?: CheckWorktreeState) {
    if (this.disposed || (task.planRun?.deliveryCommands && !planDelivery) || !this.owns(task) || (task.orchestrator && !task.deliveryReady && !planDelivery)) return;
    this.board.mustOwn();
    if (!task.worktree || !fs.existsSync(task.worktree)) return this.board.recordChecks(task, { status: "error", run: "", error: "This task's worktree is gone, so its checks cannot run." });
    const retiring = process.platform === "linux" ? this.runningWorker(task) : undefined;
    this.stop(task);
    if (retiring && !task.retiringChecks?.some((r) => r.run === retiring.run && r.pid === retiring.pid)) {
      this.board.recordRetiringChecks(task, [...(task.retiringChecks ?? []), retiring]);
    }
    const checksBase = path.join(this.board.dir, "checks", task.id);
    let ts = Date.now();
    while (fs.existsSync(path.join(checksBase, String(ts)))) ts++;
    const run = path.join(checksBase, String(ts)), state = knownState ?? worktreeState(task.worktree);
    const context = { revision: state.revision, phase: task.orchestrator ? "delivery" as const : "task" as const, at: new Date().toISOString(), clean: state.clean };
    this.board.recordChecks(task, { status: "running", run, ...context });
    try {
      const children = isTop(task) ? runCards(task.id, this.board.tasks).map(t => ({ id: t.id, prompt: t.prompt, doneWhen: t.completion?.doneWhen })) : [];
      const approval = task.planRun?.approval ?? (task.governedBy ? this.board.get(task.governedBy)?.planRun?.approval : undefined);
      const catalogue = approval?.manifest.checks ?? catalogueOrNone(this.board.repo);
      const conditions = task.completion!.conditions?.filter((c) => c.check?.trim()).map((c) => ({ text: c.text, check: c.check.trim(), command: checkCommand(c.check, catalogue) }));
      saveJson(path.join(run, "job.json"), { commands: task.completion!.commands, cwd: task.worktree, ruleId: checkRuleId(task.prompt, task.completion, children), limitsMs: checkLimitsMs(task.completion!.commands, catalogue), ...context, ...(conditions?.length ? { conditions } : {}) });
      startWorker(path.join(run, "job.json"), tempEnv(this.board.cardTemp(task), tempRoot(this.board.repo)));
    } catch (e) {
      this.board.recordChecks(task, { status: "error", run, ...context, error: `Acceptance checks could not start: ${errMsg(e)}` });
      throw e;
    }
    this.prune(task.id);
  }
  stop(task: Task) { const current = this.runningWorker(task); if (current) this.stopWorker(current.pid, current.run); }
  runningWorker(task: Task) {
    if (task.checks?.status !== "running" || !task.checks.run) return;
    const { live, receipt } = worker(task.checks.run, true);
    return live && receipt?.pid ? { run: task.checks.run, pid: receipt.pid } : undefined;
  }
  retire(task: Task, prune = true) {
    if (!task.retiringChecks?.length) return;
    const remaining = task.retiringChecks.filter(({ run, pid }) => {
      const local = rerootBoardPath(run, this.board.dir);
      const current = path.dirname(local) === path.join(this.board.dir, "checks", task.id) ? worker(local, true, run) : undefined;
      if (!current?.live || current.receipt?.pid !== pid) { this.retireSignalled.delete(pid); this.stoppingPids.delete(pid); return false; }
      this.stopWorker(pid, run);
      return true;
    });
    if (prune && remaining.length !== task.retiringChecks.length) this.board.recordRetiringChecks(task, remaining);
  }
  commandLine = windowsCommandLine;
  private stopWorker(pid: number, run: string) {
    if (this.disposed) return;
    if (process.platform === "win32") {
      if (this.stoppingPids.has(pid)) return;
      this.stoppingPids.add(pid);
      this.commandLine(pid, (line) => {
        if (this.disposed || !line?.includes(path.join(run, "job.json"))) { this.stoppingPids.delete(pid); return; }
        execFile(programPath("taskkill"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 5000 }, () => { this.stoppingPids.delete(pid); });
      });
      return;
    }
    const now = Date.now(), first = this.retireSignalled.get(pid);
    if (first === undefined) {
      for (const [k, at] of this.retireSignalled) if (now - at > 300_000) this.retireSignalled.delete(k);
      this.retireSignalled.set(pid, now);
    }
    try { process.kill(-pid, first !== undefined && now - first >= RETIRE_KILL_GRACE_MS ? "SIGKILL" : "SIGTERM"); } catch {}
  }
  private prune(id: string) {
    const dir = path.join(this.board.dir, "checks", id), trash = path.join(path.dirname(dir), ".pruned-" + path.basename(dir));
    try {
      const stale = fs.readdirSync(dir).filter(n => /^\d+$/.test(n)).sort((a, b) => Number(b) - Number(a)).slice(KEEP_RUNS);
      if (stale.length) fs.mkdirSync(trash, { recursive: true });
      if (!fs.lstatSync(trash).isDirectory()) return;
      for (const name of stale) try { fs.renameSync(path.join(dir, name), path.join(trash, name)); } catch {}
      void fs.promises.rm(trash, { recursive: true, force: true }).catch(() => undefined);
    } catch {}
  }
  sync(wokeAt = 0) {
    if (this.disposed) return;
    const transient = new Set(["EBUSY", "EPERM", "EAGAIN", "EACCES", "EIO", "EMFILE", "ENFILE"]);
    for (const task of this.board.tasks) {
      try { this.retire(task); } catch {}
      const c = task.checks;
      if (!this.onResult || c?.status !== "running") continue;
      try {
        const observed = worker(c.run);
        if (observed.live) continue;
        let receipt = observed.receipt;
        if (!receipt || receipt.status === "running") {
          const file = path.join(c.run, "receipt.json");
          if (fs.existsSync(file)) try { const latest = readJson<Receipt>(file); if (latest.status === "complete" || latest.status === "error") receipt = latest; }
          catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
        }
        if ((!receipt || receipt.status === "running") && Date.now() - wokeAt < 15_000) continue;
        const passed = receipt?.status === "complete" && receipt.checksPassed === true;
        const error = passed ? undefined : receipt?.status === "error" ? (receipt.error || "no reason given").replace(/^Error: /, "") : "Acceptance checks were interrupted. Retry checks when ready.";
        const clean = passed && !!c.clean && !!task.worktree && treeAt(task.worktree) === c.revision;
        this.board.recordChecks(task, { ...c, status: passed ? "complete" : "error", error, ...(c.clean !== undefined ? { clean } : {}), ...(!passed && receipt?.failure ? { failure: receipt.failure } : {}) });
        this.onResult(task, passed, error);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        if (code && transient.has(code)) continue;
        const error = `Acceptance check receipt could not be read (${errMsg(e)}). Retry checks when ready.`;
        try { this.board.recordChecks(task, { ...c, status: "error", error, ...(c.clean !== undefined ? { clean: false } : {}) }); this.onResult(task, false, error); } catch {}
      }
    }
  }
}
