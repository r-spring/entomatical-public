import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFile, execFileSync } from "child_process";
import type { Board, Task } from "./board";
import { checkRuleId, doneWhenConditions, isTop } from "./done-review";
import { runCards } from "./orchestrator";
import { alive, readJson, saveJson, startWorker, type Receipt } from "./jobs";
import { tempEnv, tempRoot } from "./workspace";
import { rerootBoardPath } from "./moved";
import { programPath } from "./program";

/** How many run folders a card keeps under .entomatical/checks/<id>. */
const KEEP_RUNS = 10;
/** Grace window before escalating a retiring Linux check worker from SIGTERM to SIGKILL. */
const RETIRE_KILL_GRACE_MS = 5_000;
/** Single git invocation returning HEAD oid and whether the worktree is clean (and on `branch` when specified). */
function worktreeState(worktree: string, branch?: string): { revision?: string; clean: boolean } {
  try {
    const out = execFileSync(programPath("git"), ["status", "--porcelain=v2", "--branch", "--untracked-files=all", "--ignore-submodules=none"], {
      cwd: worktree, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"], timeout: 5000,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
    });
    let revision: string | undefined, head: string | undefined, dirty = false;
    for (const line of out.split(/\r?\n/)) {
      if (!line) continue;
      if (line.startsWith("# branch.oid ")) {
        const oid = line.slice("# branch.oid ".length).trim();
        if (oid && oid !== "(initial)") revision = oid;
      } else if (line.startsWith("# branch.head ")) {
        head = line.slice("# branch.head ".length).trim();
      } else if (!line.startsWith("# ")) {
        dirty = true;
      }
    }
    const onBranch = !branch || (head !== "(detached)" && head === branch);
    return { revision, clean: !!revision && !dirty && onBranch };
  } catch { return { clean: false }; }
}

/** Phase 4: the worktree's HEAD when nothing is uncommitted or untracked, else undefined (the checks then cover no single revision). */
function treeAt(worktree: string, branch?: string): string | undefined {
  const state = worktreeState(worktree, branch);
  return state.clean ? state.revision : undefined;
}

/** Linux: whether pid is this run's worker, whose command line names the run's job.json (jobs.ts startWorker). */
function runsJob(pid: number, run: string, strict: boolean): boolean {
  try { return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").includes(path.join(run, "job.json")); }
  catch (error) {
    if (strict && !["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    return false;
  }
}

/**
 * Windows: the command line of pid, read once; undefined when it cannot be read (PowerShell failed or timed out) and "" when no such
 * process is left. Audit of 4 December 2026, finding 16: the program's name, which tasklist gave, is VS Code's own for every worker
 * and for every other VS Code process, so a reused pid passed that test.
 */
function windowsCommandLine(pid: number, cb: (line: string | undefined) => void): void {
  const ps = Buffer.from(`(Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}").CommandLine`, "utf16le").toString("base64");
  execFile(programPath("powershell.exe"), ["-NoProfile", "-NonInteractive", "-EncodedCommand", ps], { encoding: "utf8", windowsHide: true, timeout: 15_000 },
    (err, stdout) => cb(err ? undefined : stdout));
}

/** The run's receipt (or its launch record before the worker wrote one), and whether its worker still runs. */
function worker(run: string, strict = false, launchedIn = run): { receipt?: Receipt; live: boolean } {
  let receipt: Receipt | undefined;
  for (const name of ["receipt.json", "launch.json"]) {
    try { receipt = readJson<Receipt>(path.join(run, name)); break; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  // Linux names the process itself: a stalled worker (suspend, a busy disk) is still found, and a reused pid never is.
  if (process.platform === "linux") return { receipt, live: receipt?.status === "running" && !!receipt.pid && runsJob(receipt.pid, launchedIn, strict) };
  const sameBoot = !receipt?.bootTime || Math.abs(receipt.bootTime - (Date.now() - os.uptime() * 1000)) < 120_000;
  // The worker writes its heartbeat every 5 s: an older one means a dead worker whose pid another process now has.
  const beating = Date.now() - (receipt?.heartbeat ?? 0) < 60_000;
  return { receipt, live: receipt?.status === "running" && !!receipt.pid && alive(receipt.pid) && sameBoot && beating };
}

/**
 * The check catalogue (spec 13.3 item 11, F76; 4 November 2026): `<repo>/workflows/checks.json` names the project's deterministic
 * checks once, `{ "<name>": { "run": "npm test", "what": "unit tests and parity", "minutes": 4 } }`. When the file exists, a
 * completion rule and an orchestrator's `add` may only name commands from it; a command not in it is refused as a check.
 * Without the file ordinary cards keep their existing unrestricted behaviour. Orchestrator planning creates an empty catalogue;
 * an empty catalogue intentionally permits no checks until the project adds entries. Invalid catalogues never disable limits.
 */
export interface CatalogueEntry { run: string; what?: string; minutes?: number }
export type Catalogue = Record<string, CatalogueEntry>;
export const CATALOGUE_PATH = path.join("workflows", "checks.json");
/** The catalogue, or undefined only when absent. A malformed or unreadable file is an actionable configuration error. */
export function readCatalogue(repo: string): Catalogue | undefined {
  const file = path.join(repo, CATALOGUE_PATH);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`Cannot read ${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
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
  } catch (e) { throw new Error(`Invalid ${file}: ${e instanceof Error ? e.message : String(e)}`); }
}
/** Set up the plan's check catalogue without replacing any existing project policy. */
export function ensureCatalogue(repo: string): Catalogue {
  const existing = readCatalogue(repo);
  if (existing) return existing;
  const file = path.join(repo, CATALOGUE_PATH);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try { fs.writeFileSync(file, "{}\n", { flag: "wx" }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  return readCatalogue(repo)!;
}
const squashSpace = (s: string) => s.trim().replace(/\s+/g, " ");
/** A command's catalogue name, by its `run` text or its name; undefined when the catalogue lacks it. The command is normalised once. */
export const inCatalogue = (command: string, catalogue: Catalogue) => {
  const c = squashSpace(command);
  return Object.keys(catalogue).find((name) => squashSpace(catalogue[name].run) === c || squashSpace(name) === c);
};
/**
 * Audit, 10 November 2026: an auto-finish check is killed after its catalogue `minutes` times CHECK_TIME_FACTOR; no `minutes` counts
 * as the default.
 * BUG-14 (19 November 2026): `minutes` is the estimate of one run with nothing ahead of it: the slowest run measured on a supported
 * machine plus a quarter, rounded up to a whole minute. The limit covers the whole command, and a command can wait before it works:
 * `npm test` queues behind every full run of the workspace (test/full-test-lock.js). So the factor is the queue's share: at 3, a
 * check may wait for two full runs ahead of it and still finish its own.
 */
export const CHECK_TIME_FACTOR = 3, DEFAULT_CHECK_MINUTES = 10;
/** No command's limit is longer than a day, whatever its catalogue entry says. */
export const MAX_CHECK_LIMIT_MS = 24 * 60 * 60_000;
/**
 * One command's time limit in ms from its catalogue `minutes`: always a whole number from 1 to MAX_CHECK_LIMIT_MS, never "none".
 * The worker sets no timer for a limit that is missing, 0 or null (worker.ts runChecks). JSON reads `1e999` as Infinity and writes
 * Infinity back as null, a tiny product would round to 0, and Node runs a timer longer than 2^31-1 ms after 1 ms. So `minutes` that
 * is not a positive finite number counts as the default, and the product is rounded, at least 1 and capped.
 */
export const checkLimitMs = (minutes: unknown) => {
  const estimate = typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_CHECK_MINUTES;
  return Math.min(MAX_CHECK_LIMIT_MS, Math.max(1, Math.round(estimate * CHECK_TIME_FACTOR * 60_000)));
};
/** Each command's time limit in ms, for runChecks' job: one for every command, in the catalogue or not. */
export const checkLimitsMs = (commands: string[], catalogue: Catalogue | undefined) =>
  commands.map((c) => checkLimitMs(catalogue?.[inCatalogue(c, catalogue) ?? ""]?.minutes));
/** Splits commands into the ones the catalogue allows (as their `run` text) and the ones it refuses. No catalogue: fail closed (everything is refused). */
export function limitToCatalogue(commands: string[], catalogue: Catalogue | undefined): { kept: string[]; refused: string[] } {
  if (!catalogue) return { kept: [], refused: [...commands] };
  const kept: string[] = [], refused: string[] = [];
  for (const c of commands) { const name = inCatalogue(c, catalogue); if (name) kept.push(catalogue[name].run); else refused.push(c); }
  return { kept, refused };
}
/** The catalogue, or undefined when it is absent or cannot be read: for display and binding, never to widen what a check may run. */
export function catalogueOrNone(repo: string): Catalogue | undefined {
  try { return readCatalogue(repo); } catch { return undefined; }
}
/** A condition's check name as the command the runner runs (its catalogue `run`), or undefined when the catalogue lacks the name. */
export const checkCommand = (name: string, catalogue: Catalogue | undefined) => {
  const found = name.trim() && catalogue ? inCatalogue(name, catalogue) : undefined;
  return found ? catalogue![found].run : undefined;
};

/**
 * Plan "Redesign Done when", step 3: a Done when condition's check (a catalogue name chosen with the applied draft) runs with the card's
 * other acceptance checks, through the same runner and receipts. This adds each named check's command to completion.commands once.
 * The same record comes back when nothing resolves (no catalogue, or no condition names a check): nothing new runs.
 */
export function withConditionChecks(completion: Task["completion"], catalogue: Catalogue | undefined): Task["completion"] {
  if (!completion?.conditions?.length) return completion;
  const add = completion.conditions.map((c) => checkCommand(c.check ?? "", catalogue)).filter((x): x is string => !!x && !completion.commands.includes(x));
  return add.length ? { ...completion, commands: [...completion.commands, ...new Set(add)] } : completion;
}

/** The worktree a result is compared with: its HEAD and whether it has uncommitted or untracked changes (undefined: not read yet). */
export interface WorkState { head?: string; clean?: boolean }
/**
 * What one Done when condition has as evidence, and who or what gave it (`by`). Objective conditions name a check: pass and fail come
 * from that command's result in the card's latest check run (`log` is its index, for check-<log>.log); stale when the run was on another
 * revision, the tree changed, or the condition itself changed since. Other conditions have the user's confirmation or the last Review's
 * finding, each only while its text and revision still apply. `objective` is the check's own state, which alone can release integration.
 */
export type EvidenceState = "pass" | "fail" | "stale" | "running" | "needs-evidence" | "confirmed" | "met" | "not-met";
export interface ConditionEvidence { index: number; text: string; check?: string; state: EvidenceState; by: string; detail: string; objective?: EvidenceState; /** The check's own reason, when another source decided state. */ need?: string; /** The run had uncommitted changes: shown, never a release. */ unclean?: boolean; log?: number; revision?: string; at?: string }
/** the user's confirmation of a condition (the board's Confirm or Attach): the evidence he recorded, on the revision he saw. */
export interface DoneConfirmation { text: string; note: string; by: "the user"; at: string; revision?: string }
interface CheckJob { commands: string[]; revision?: string; at?: string; clean?: boolean; conditions?: { text: string; check: string; command?: string }[] }
type CommandResult = { exitCode: number | null; timedOut?: boolean } | undefined;
export interface CheckCommandReceipt { command: string; exitCode: number | null; timedOut?: boolean; passed: boolean }
export interface CheckReceiptSummary { revision?: string; clean?: boolean; commands: CheckCommandReceipt[] }

const short = (rev?: string) => rev ? rev.slice(0, 7) : "an unrecorded revision";
const RUN_CACHE_MAX = 200;
/** Finished runs never change: their job and per-command results are read once (LRU-bounded; transient read failures are never cached). */
const runCache = new Map<string, { job?: CheckJob; results: CommandResult[] }>();
function readRun(run: string, finished: boolean, complete = false): { job?: CheckJob; results: CommandResult[] } {
  const hit = finished ? runCache.get(run) : undefined;
  if (hit) {
    runCache.delete(run);
    runCache.set(run, hit);
    return hit;
  }
  let transientError = false;
  const read = <T>(name: string): T | undefined => {
    try { return readJson<T>(path.join(run, name)); }
    catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") transientError = true;
      return undefined;
    }
  };
  const job = read<CheckJob>("job.json");
  const results = Array.isArray(job?.commands) ? job!.commands.map((_, i) => read<{ exitCode: number | null; timedOut?: boolean }>(`check-${i}.json`)) : [];
  const out = { job, results };
  const missingOnComplete = complete && results.some((r) => r === undefined);
  if (finished && job && !transientError && !missingOnComplete) {
    while (runCache.size >= RUN_CACHE_MAX) {
      const oldest = runCache.keys().next().value;
      if (oldest === undefined) break;
      runCache.delete(oldest);
    }
    runCache.set(run, out);
  }
  return out;
}

/** Summarizes the executed commands, outcomes and tested revision from a card's latest check run. */
export function summarizeCheckRun(task: Task): CheckReceiptSummary | undefined {
  const k = task.checks;
  if (!k?.run) return undefined;
  const { job, results } = readRun(k.run, k.status !== "running", k.status === "complete");
  if (!job || !Array.isArray(job.commands)) return undefined;
  const commands: CheckCommandReceipt[] = [];
  for (let i = 0; i < job.commands.length; i++) {
    const r = results[i];
    if (!r) continue;
    commands.push({
      command: job.commands[i],
      exitCode: r.exitCode ?? null,
      ...(r.timedOut ? { timedOut: true } : {}),
      passed: r.exitCode === 0 && !r.timedOut,
    });
  }
  const revision = job.revision ?? k.revision;
  const clean = job.clean ?? k.clean;
  return {
    ...(revision !== undefined ? { revision } : {}),
    ...(clean !== undefined ? { clean } : {}),
    commands,
  };
}

/** The card's conditions: the applied record's, else its Done when split as Review splits it (older cards). */
function conditionsOf(task: Task) {
  const c = task.completion;
  if (!c) return [];
  return c.conditions?.length ? c.conditions : doneWhenConditions(c.doneWhen).map((text) => ({ text, evidence: "", check: "", basis: "" }));
}

/** One check-bound condition's evidence from the latest run (see ConditionEvidence). */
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
  const i = job.commands.indexOf(entry.command), r = i < 0 ? undefined : results[i];
  const named = `${by} (${entry.command})`;
  if (!r) return { check, state: "needs-evidence", by: named, detail: k.status === "error" ? `Check ${check} did not run: an earlier check failed or the run stopped.` : `Check ${check} has no result in the last run.` };
  const passed = r.exitCode === 0 && !r.timedOut;
  const base = { check, by: named, log: i, revision: job.revision, at: job.at };
  // A failed run is never recorded clean on the card (sync), so only a passed run reads the card's flag; any run reads its start's.
  const dirtyRun = job.clean === false || (k.status === "complete" && k.clean === false);
  const why = job.revision && work.head && job.revision !== work.head ? `It ran on ${short(job.revision)}; the work is now at ${short(work.head)}.`
    : !dirtyRun && work.clean === false ? "The worktree has changed since (uncommitted changes)."
    : dirtyRun && work.clean === true ? "It ran on uncommitted changes that are gone now."
    : !job.revision ? "The run recorded no revision." : "";
  const result = passed ? "passed" : r.timedOut ? "timed out" : `exited with ${r.exitCode}`;
  if (why) return { ...base, state: "stale", detail: `Check ${check} ${result} on ${short(job.revision)}, which no longer applies. ${why} Retry checks.` };
  // On uncommitted work the result is shown, but it proves no commit: it never releases integration (requiredEvidenceProblem).
  if (dirtyRun) return { ...base, state: passed ? "pass" : "fail", unclean: true, detail: `Check ${check} ${result} on uncommitted work at ${short(job.revision)}. Commit the work and Retry checks to prove a revision.` };
  return { ...base, state: passed ? "pass" : "fail", detail: `Check ${check} ${result} on ${short(job.revision)}.` };
}

/** Each condition's evidence, in order (see ConditionEvidence). A card with no Done when has none: prompt-only Review is unchanged. */
export function conditionEvidence(task: Task, work: WorkState): ConditionEvidence[] {
  const review = task.doneReview;
  return conditionsOf(task).map((c, index) => {
    const text = c.text, check = c.check?.trim();
    const objective = check ? checkEvidence(task, text, check, work) : undefined;
    if (objective && (objective.state === "pass" || objective.state === "fail" || objective.state === "running")) return { index, text, ...objective, objective: objective.state };
    // the user's confirmation and the last Review's finding: the newer of the two that still applies.
    const mine = task.doneEvidence?.find((x) => x.text === text);
    const finding = review?.findings.find((f) => f.conditionIndex === index + 1 && f.condition === text);
    const confirmed: ConditionEvidence | undefined = mine && { index, text, check, objective: objective?.state, need: objective?.detail, at: mine.at, revision: mine.revision, by: "the user", detail: mine.note,
      state: mine.revision && work.head && mine.revision !== work.head ? "stale" : "confirmed" };
    if (confirmed?.state === "stale") confirmed.detail = `the user confirmed it on ${short(mine!.revision)}; the work is now at ${short(work.head)}. Evidence then: ${mine!.note}`;
    const reviewed: ConditionEvidence | undefined = finding && { index, text, check, objective: objective?.state, need: objective?.detail, at: review!.at, by: `Review (${review!.model})`, detail: finding.evidence,
      state: review!.workedAfter ? "stale" : finding.status === "met" ? "met" : finding.status === "not-met" ? "not-met" : "needs-evidence" };
    if (reviewed?.state === "stale") reviewed.detail = `The session worked after this review. It said: ${finding!.evidence}`;
    const live = [confirmed, reviewed].filter((x): x is ConditionEvidence => !!x).sort((a, b) => (a.state === "stale" ? 1 : 0) - (b.state === "stale" ? 1 : 0) || (b.at ?? "").localeCompare(a.at ?? ""));
    if (live[0] && live[0].state !== "stale") return live[0];
    if (objective) return { index, text, ...objective, objective: objective.state };
    return live[0] ?? { index, text, state: "needs-evidence", by: "", detail: "No evidence yet: run Review, or confirm it with the evidence." };
  });
}

/**
 * The integration gate for a card whose Done when names checks (plan "Redesign Done when", step 3): every check-bound condition needs its
 * check passed on the current, clean revision, with the condition as it was when the check ran. Failed, missing and stale evidence each
 * refuse. Judgment conditions keep their existing gates (Review, the standing judge). the user's own confirmation never releases this.
 */
export function requiredEvidenceProblem(task: Task, work: WorkState): string | undefined {
  const label: Record<string, string> = { fail: "Fail", stale: "Stale", running: "running", "needs-evidence": "Needs evidence" };
  const open = conditionEvidence(task, work).filter((e) => e.check && (e.objective !== "pass" || e.unclean));
  if (!open.length) return;
  return `Done when evidence is not current: ${open.map((e) => `${e.index + 1}. ${e.text}: ${e.unclean ? "Not on a commit" : label[e.objective ?? "needs-evidence"] ?? e.objective} (${e.need ?? e.detail})`).join(" ")}`;
}

/**
 * A task's acceptance checks. They run in its worktree each time its work comes to Review, in a detached worker, and the card shows
 * the latest result.
 */
export class TaskChecks {
  /**
   * Called once per finished run: whether every command passed, or why not. The extension says so, with Retry checks on a failure.
   * Until it is set (the board's first tick runs before the extension wires it), finished runs wait, so none goes unannounced.
   */
  onResult?: (task: Task, passed: boolean, error?: string) => void;
  private stoppingPids = new Set<number>();
  private retireSignalled = new Map<number, number>();
  constructor(private board: Board) {}
  /** Whether this task has checks to run. */
  owns(task: Task) {
    return !!task.completion?.commands.length;
  }
  /** Board-run plan delivery evidence. A ready request or explicit retry can start a missing run. */
  deliveryProblem(task: Task, startMissing = false): string | undefined {
    const commands = task.planRun?.deliveryCommands;
    if (!commands) return;
    if (!commands.length || JSON.stringify(commands) !== JSON.stringify(task.completion?.commands))
      return "The delivery rule differs from the commands approved for this plan.";
    const revision = task.worktree && task.branch && treeAt(task.worktree, task.branch);
    if (!revision) return "Delivery checks require a clean checkout of the plan branch. Commit the repair before running ready.";
    const c = task.checks;
    if (c?.status === "running") return "Delivery checks are running. See board.js show self, then retry ready.";
    if (c?.status === "complete" && c.clean && c.revision === revision && c.phase === "delivery" && c.at &&
        path.dirname(c.run) === path.join(this.board.dir, "checks", task.id)) {
      try {
        const receipt = readJson<Receipt>(path.join(c.run, "receipt.json"));
        if (receipt.status === "complete" && receipt.checksPassed === true && receipt.revision === revision &&
            receipt.phase === c.phase && receipt.at === c.at && receipt.ruleId === checkRuleId(task.prompt, task.completion, []) &&
            JSON.stringify(receipt.commands) === JSON.stringify(commands)) return;
      } catch { /* Missing or unreadable receipts cannot release delivery. */ }
    }
    const reason = c?.status === "error" && c.revision === revision ? c.error || "Delivery checks failed." : "No current passing delivery receipt.";
    if (!startMissing) return reason;
    this.start(task, true);
    return `${reason} Started delivery checks on ${revision}. See board.js show self, then retry ready.`;
  }
  /** Pin the checked commit before a Finish or Merge target effect. */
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
  /** Runs the checks now (work came to Review, or Retry checks), ending the card's earlier run if it still goes: one run per worktree. */
  start(task: Task, planDelivery = false) {
    if (task.planRun?.deliveryCommands && !planDelivery) return; // the reviewer settling in Review must not launch a second suite
    if (!this.owns(task) || (task.orchestrator && !task.deliveryReady && !planDelivery)) return;
    this.board.mustOwn();
    // Never the main checkout: Finish, Merge and Discard clear the worktree, and Reopen or an old Retry toast can come after.
    if (!task.worktree || !fs.existsSync(task.worktree))
      return this.board.recordChecks(task, { status: "error", run: "", error: "This task's worktree is gone, so its checks cannot run." });
    this.stop(task);
    const run = path.join(this.board.dir, "checks", task.id, String(Date.now()));
    // Recorded first: a start that throws must not leave an older "passed" that releases Start after cards.
    const state = worktreeState(task.worktree);
    const context = { revision: state.revision, phase: task.orchestrator ? "delivery" as const : "task" as const, at: new Date().toISOString(), clean: state.clean };
    this.board.recordChecks(task, { status: "running", run, ...context });
    try {
      const children = isTop(task) ? runCards(task.id, this.board.tasks).map(t => ({ id: t.id, prompt: t.prompt, doneWhen: t.completion?.doneWhen })) : [];
      // Step 3: which command answers each check-bound condition, as the condition read when this run started (ConditionEvidence).
      // Also each command's time limit, as auto-finish sets it: a hung check must end, not stay "running" for ever.
      // An unreadable catalogue gives every command the default limit here rather than blocking Review's checks.
      const approval = task.planRun?.approval ?? (task.governedBy ? this.board.get(task.governedBy)?.planRun?.approval : undefined);
      const catalogue = approval?.manifest.checks ?? catalogueOrNone(this.board.repo);
      const conditions = task.completion!.conditions?.filter((c) => c.check?.trim()).map((c) => ({ text: c.text, check: c.check.trim(), command: checkCommand(c.check, catalogue) }));
      saveJson(path.join(run, "job.json"), { commands: task.completion!.commands, cwd: task.worktree, ruleId: checkRuleId(task.prompt, task.completion, children), limitsMs: checkLimitsMs(task.completion!.commands, catalogue), ...context, ...(conditions?.length ? { conditions } : {}) });
      startWorker(path.join(run, "job.json"), tempEnv(this.board.cardTemp(task), tempRoot(this.board.repo)));
    } catch (e) {
      this.board.recordChecks(task, { status: "error", run, ...context, error: `Acceptance checks could not start: ${e instanceof Error ? e.message : e}` });
      throw e;
    }
    this.prune(task.id);
  }
  /** Ends the card's run that is still going, with the commands it started (a process group on Linux, the process tree on Windows). */
  stop(task: Task) {
    const current = this.runningWorker(task);
    if (current) this.stopWorker(current.pid, current.run);
  }

  /** Capture which worker a transition will displace, without signalling it before the card commit. */
  runningWorker(task: Task) {
    if (task.checks?.status !== "running" || !task.checks.run) return;
    const { live, receipt } = worker(task.checks.run, true);
    return live && receipt?.pid ? { run: task.checks.run, pid: receipt.pid } : undefined;
  }

  /** A crash or temporary receipt read error after the commit leaves the exact old worker on the card for the next owner. */
  retire(task: Task, prune = true) {
    if (!task.retiringChecks?.length) return;
    const remaining = task.retiringChecks.filter(({ run, pid }) => {
      // The worker's command line retains the original job path when its workspace is renamed.
      const local = rerootBoardPath(run, this.board.dir);
      if (path.dirname(local) !== path.join(this.board.dir, "checks", task.id)) {
        this.retireSignalled.delete(pid);
        this.stoppingPids.delete(pid);
        return false;
      }
      const current = worker(local, true, run);
      if (!current.live || current.receipt?.pid !== pid) {
        this.retireSignalled.delete(pid);
        this.stoppingPids.delete(pid);
        return false;
      }
      this.stopWorker(pid, run);
      return true; // signalling is asynchronous; the owner checks the same job on its next poll
    });
    if (prune && remaining.length !== task.retiringChecks.length)
      this.board.recordRetiringChecks(task, remaining);
  }

  /** Windows: reads a process's command line; tests replace it. */
  commandLine = windowsCommandLine;

  /** run: the run folder the worker was started for, as its command line names it (jobs.ts startWorker). */
  private stopWorker(pid: number, run: string) {
    // Windows (finding 16 of the 4 December 2026 audit): the rule Linux has in runsJob. taskkill runs only when the process's command
    // line names this run's job.json. One that cannot be read ends nothing: the run then ends by its heartbeat, as a dead worker's does.
    if (process.platform === "win32") {
      if (this.stoppingPids.has(pid)) return;
      this.stoppingPids.add(pid);
      this.commandLine(pid, (line) => {
        if (!line?.includes(path.join(run, "job.json"))) { this.stoppingPids.delete(pid); return; }
        execFile(programPath("taskkill"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 5000 }, () => {
          this.stoppingPids.delete(pid);
        });
      });
      return;
    }
    const now = Date.now();
    const first = this.retireSignalled.get(pid);
    if (first === undefined) {
      for (const [k, at] of this.retireSignalled) if (now - at > 300_000) this.retireSignalled.delete(k);
      this.retireSignalled.set(pid, now);
    }
    const signal: NodeJS.Signals = first !== undefined && now - first >= RETIRE_KILL_GRACE_MS ? "SIGKILL" : "SIGTERM";
    try { process.kill(-pid, signal); } catch { /* already gone */ }
  }
  /** Keeps the newest run folders of a card. Best effort: a folder still in use on Windows goes next time. */
  private prune(id: string) {
    const dir = path.join(this.board.dir, "checks", id);
    for (const name of fs.readdirSync(dir).filter((n) => /^\d+$/.test(n)).sort((a, b) => Number(b) - Number(a)).slice(KEEP_RUNS))
      try { fs.rmSync(path.join(dir, name), { recursive: true, force: true }); } catch { /* in use */ }
  }
  /**
   * Copies finished runs onto their cards. A worker that died mid-run is not run again by itself: its commands may have changed things.
   * wokeAt (audit of 4 December 2026, finding 14): when the board's tick last saw that the PC had slept. On Windows a worker counts as
   * dead once its heartbeat is a minute old by the clock, and after a sleep every heartbeat is. For 15 s after the wake (three
   * heartbeats) a run with no final receipt is left as it is, so a worker that still runs is not recorded as interrupted.
   */
  sync(wokeAt = 0) {
    const transient = new Set(["EBUSY", "EPERM", "EAGAIN", "EACCES", "EIO", "EMFILE", "ENFILE"]);
    for (const task of this.board.tasks) {
      try { this.retire(task); } catch { /* retry next tick without aborting other cards */ }
      if (!this.onResult) continue;
      const c = task.checks;
      if (c?.status !== "running") continue;
      try {
        const observed = worker(c.run);
        if (observed.live) continue;
        let receipt = observed.receipt;
        if (!receipt || receipt.status === "running") {
          // The worker may have written its final receipt and exited between the first read and the liveness check.
          const file = path.join(c.run, "receipt.json");
          if (fs.existsSync(file)) {
            try {
              const latest = readJson<Receipt>(file);
              if (latest.status === "complete" || latest.status === "error") receipt = latest;
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
            }
          }
        }
        if ((!receipt || receipt.status === "running") && Date.now() - wokeAt < 15_000) continue; // just woke: its heartbeat may only be late
        const passed = receipt?.status === "complete" && receipt.checksPassed === true;
        const error = passed ? undefined : receipt?.status === "error" ? (receipt.error || "no reason given").replace(/^Error: /, "") : "Acceptance checks were interrupted. Retry checks when ready.";
        // Phase 4: a pass covers its revision only if the tree stayed clean at that HEAD for the whole run.
        const clean = passed && !!c.clean && !!task.worktree && treeAt(task.worktree) === c.revision;
        this.board.recordChecks(task, { ...c, status: passed ? "complete" : "error", error, ...(c.clean !== undefined ? { clean } : {}), ...(!passed && receipt?.failure ? { failure: receipt.failure } : {}) });
        this.onResult(task, passed, error);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        if (code && transient.has(code)) continue; // transient file lock / I/O error: retry next tick
        const error = `Acceptance check receipt could not be read (${e instanceof Error ? e.message : String(e)}). Retry checks when ready.`;
        try {
          this.board.recordChecks(task, { ...c, status: "error", error, ...(c.clean !== undefined ? { clean: false } : {}) });
          this.onResult(task, false, error);
        } catch { /* isolate failure to this card */ }
      }
    }
  }
}
