// Plan first's planner (F78; the user, 8 December 2026: "I don't want it to start a task … it will open a tab much like the refine
// does, and … it will show you everything it's doing, and it will create a plan"). One helper call per run, shown in its own helper
// tab (src/helper-tab.ts). The model follows one fixed method (docs/orchestrator/PLANNER.md), reads the project where its provider
// can (worker.ts read mode) and answers in one fixed shape. The board, not the model, builds the plan file from that answer, checks
// it as Run a plan… will (Board.checkPlan), asks once for a correction when it does not pass, and saves it in the main checkout's
// workflows/ folder, where Run a plan… lists it. No VS Code dependency, so tests drive every part.
import * as fs from "fs";
import * as path from "path";
import { textCall, textJob, viaProvider, type HelperOutput, type TextVia } from "./worker";
import { openReceipt } from "./helper-receipt";
import { git, noCommit } from "./plan";

/** The method's version, recorded in each planner receipt so stored runs can be grouped. Bump it with any change to PLANNER.md's wording. */
export const PLAN_PROMPT_VERSION = "plan-first-2026-12-08";
/** Most steps one answer may hold; the board's own card cap (entomatical.orchestrator.caps total) may be lower. */
export const PLAN_STEP_LIMIT = 40;
export const PLAN_CANCELLED = "Planning cancelled.";
export const PLAN_TIMEOUT = "Stopped after thirty minutes without a plan.";
export const PLAN_INTERRUPTED = "Planning was interrupted when the window closed. Press Plan again.";

export interface PlanQuestion { question: string; reason: string; suggested: string }
/** A planner's question with the user's answer; an answer left empty took the planner's suggestion. */
export interface PlanAnswered { question: string; answer: string }
export interface PlanAnswerStep { id: string; title: string; goal: string; files: string[]; avoid: string[]; checks: string[]; after: string[]; reply: string }
export interface PlanAnswer { kind: "plan" | "questions"; name: string; about: string; review: "checks" | "model"; steps: PlanAnswerStep[]; assumptions: string[]; questions: PlanQuestion[]; summary: string }
/** The planner's run as the card keeps it (Task.planHelp) and the board shows it. */
export interface PlanHelp {
  requestId: string; at: string; state: "running" | "written" | "questions" | "failed" | "cancelled";
  account?: string; model?: string; effort?: string;
  error?: string; questions?: PlanQuestion[]; answered?: PlanAnswered[];
  /** written: the plan file (also Task.planFile), its step count, and whether it was committed on main (or why not). */
  file?: string; steps?: number; committed?: string; uncommitted?: string;
  summary?: string; assumptions?: string[];
  /** A card setting the plan left out because the board's plan check refused it (model, effort, permission or account). */
  dropped?: string;
  /** The plan card its Run made: this card went to Done then. */
  ran?: string;
}

const words = (description: string) => ({ type: "string", description });
const list = (description: string) => ({ type: "array", description, items: { type: "string" } });
/** The answer's shape. Only the keywords every provider's structured output takes; lengths are in the descriptions and checked in code. */
export const PLAN_SCHEMA = { type: "object", additionalProperties: false,
  properties: {
    kind: { type: "string", enum: ["plan", "questions"], description: "plan: the steps are ready to run. questions: you cannot plan well until the user answers; steps stays empty." },
    name: words("The plan's name: one line of at most 60 characters. Empty for kind=questions."),
    about: words("One line of at most 300 characters: what is true when the whole plan is done. Empty for kind=questions."),
    review: { type: "string", enum: ["checks", "model"], description: "checks: every step names a check from CHECKS and the board accepts a step when its checks pass. model: a reviewer session reads each step's changes." },
    steps: { type: "array", maxItems: PLAN_STEP_LIMIT, description: "The steps, in the order a reader should meet them. Empty for kind=questions.", items: { type: "object", additionalProperties: false,
      properties: {
        id: words("Lowercase letters, digits and hyphens, at most 30 characters, unique in the plan."),
        title: words("One line of at most 80 characters."),
        goal: words("Everything the step's session needs, in plain text of at most 4000 characters. It knows nothing of this conversation and can ask nobody."),
        files: list("The files or folders this step works in, repository-relative. At most 20."),
        avoid: list("The files or folders this step must leave alone. At most 20."),
        checks: list("Check names from CHECKS that the board runs when the step finishes. Never a command, never an invented name."),
        after: list("The ids of the steps whose work this one builds on. Empty when it can start at once."),
        reply: words("What the step's last reply must contain, at most 500 characters. Empty for the default: the commit id, what changed, and anything left undone."),
      },
      required: ["id", "title", "goal", "files", "avoid", "checks", "after", "reply"] } },
    assumptions: list("Each choice you made where the task left one open, one sentence each. Empty when there are none."),
    questions: { type: "array", maxItems: 3, description: "Only kind=questions carries questions. Otherwise an empty list.", items: { type: "object", additionalProperties: false,
      properties: { question: words("One question the user can answer in a sentence."), reason: words("Why the plan depends on the answer."),
        suggested: words("The answer you would choose, which the user can accept as it stands.") },
      required: ["question", "reason", "suggested"] } },
    summary: words("Two to four plain sentences for the user: what the plan does, in what order, and what it leaves out. For kind=questions: why you need the answers."),
  },
  required: ["kind", "name", "about", "review", "steps", "assumptions", "questions", "summary"] };

/** The method when docs/orchestrator/PLANNER.md cannot be read: the same stages, shorter. */
export const PLAN_METHOD_FALLBACK = `You are the planner for one task on an Entomatical board. You write a plan; you do not do the task. Your answer becomes a plan file the user runs later: every step becomes its own card, worked by a separate session in its own git worktree, unattended.

{{reading}}

1. Read the project's rules and the code the task touches.
2. Ask at most three questions, each with a suggested answer, only when a wrong guess would waste the run (kind "questions", no steps). Otherwise decide and record each choice in assumptions.
3. Split the work into few, coherent steps a single session can finish alone. Steps that can run together must not edit the same files; use after only for real dependencies. No steps that plan, review, merge or push. At most {{maxSteps}} steps.
4. Write each goal for a reader who knows nothing of this conversation and can ask nobody: what to change and why, the exact paths and facts it needs, what to leave alone, and what done looks like.
5. Name checks only from CHECKS. Use review "checks" when every step has a fitting check, else "model".
6. Check coverage, order, ids and titles before you answer, then write the summary for the user.

CHECKS:
{{checks}}
{{context}}
ANSWERS:
{{answers}}

TASK:
{{task}}`;

const READS = "You can read this repository: your working folder is its main checkout. Read as much as you need to plan well, and only read. You cannot write files or change anything here, and you must not try: the plan file is written for you from your answer.";
const NO_READS = "You cannot read files in this call. Plan from PROJECT CONTEXT below and the task. Where a step needs a fact you could not check, tell that step to find it first, and say so in assumptions.";

/** The check catalogue as the method's CHECKS block. */
export function checksBlock(catalogue?: Record<string, { run?: string; what?: string }>): string {
  const names = Object.keys(catalogue ?? {});
  if (!names.length) return "(None: this project has no workflows/checks.json. Use review \"model\" and name no checks.)";
  return names.map((n) => `- ${n}: ${catalogue![n].run ?? "?"}${catalogue![n].what ? ` (${catalogue![n].what})` : ""}`).join("\n");
}

/**
 * The packet the planner is sent: the method with its blanks filled. One pass, so a brace in the task or the catalogue is never read
 * as a blank. task undefined: {{task}} stays, for the Add task form's preview, which fills it as the user types. reads false: an agent
 * that cannot read files gets the project summary instead (Grok, Antigravity).
 */
export function planPrompt(method: string, input: { task?: string; catalogue?: Record<string, { run?: string; what?: string }>; maxSteps: number; answered?: PlanAnswered[]; context?: string; reads?: boolean }): string {
  const reads = input.reads !== false;
  const answers = input.answered?.length ? input.answered.map((a) => `Q: ${a.question.trim()}\nA: ${a.answer.trim()}`).join("\n\n") : "None yet.";
  const values: Record<string, string> = {
    reading: reads ? READS : NO_READS,
    maxSteps: String(Math.max(1, Math.min(PLAN_STEP_LIMIT, input.maxSteps))),
    checks: checksBlock(input.catalogue),
    context: reads || !input.context?.trim() ? "" : `\nPROJECT CONTEXT:\n${input.context.trim()}\n`,
    answers,
    task: input.task === undefined ? "{{task}}" : input.task.trim(),
  };
  return method.replace(/\{\{(reading|maxSteps|checks|context|answers|task)\}\}/g, (_, k: string) => values[k]).trim();
}

const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
/** The answer's own shape, before the board checks the plan it makes. Throws one message that lists every problem. */
export function validPlanAnswer(value: any, input: { answered?: boolean } = {}): PlanAnswer {
  const problems: string[] = [];
  const isText = (v: unknown, cap: number) => typeof v === "string" && v.length <= cap && !CONTROL.test(v);
  const isList = (v: unknown, n: number, cap: number) => Array.isArray(v) && v.length <= n && v.every((x) => isText(x, cap));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The planner returned no answer object.");
  if (value.kind !== "plan" && value.kind !== "questions") problems.push('"kind" must be "plan" or "questions".');
  if (!isText(value.name, 200) || !isText(value.about, 1000) || !isText(value.summary, 4000)) problems.push("name, about and summary must be plain text.");
  if (value.review !== "checks" && value.review !== "model") problems.push('"review" must be "checks" or "model".');
  if (!isList(value.assumptions, 20, 2000)) problems.push("assumptions must be a list of at most 20 sentences.");
  const questions = Array.isArray(value.questions) ? value.questions : undefined;
  if (!questions || questions.length > 3 || !questions.every((q: any) => q && typeof q === "object" && isText(q.question, 1000) && q.question.trim() && isText(q.reason, 2000) && isText(q.suggested, 1000)))
    problems.push("questions must be a list of at most three { question, reason, suggested } objects.");
  const steps = Array.isArray(value.steps) ? value.steps : undefined;
  if (!steps || steps.length > PLAN_STEP_LIMIT || !steps.every((s: any) => s && typeof s === "object" && [s.id, s.title, s.reply].every((t) => isText(t, 2000)) && isText(s.goal, 20000)
    && [s.files, s.avoid, s.checks, s.after].every((l) => isList(l, 50, 400))))
    problems.push(`steps must be a list of at most ${PLAN_STEP_LIMIT} steps, each with id, title, goal, files, avoid, checks, after and reply.`);
  if (problems.length) throw new Error(problems.join(" "));
  if (value.kind === "questions") {
    if (input.answered) throw new Error("The user has already answered your questions. Return kind=plan: plan with those answers and record what is still open as assumptions.");
    if (!questions.length) throw new Error("kind=questions needs at least one question.");
    if (steps.length) throw new Error("kind=questions carries no steps. Either ask, or plan.");
  } else {
    if (questions.length) throw new Error("kind=plan carries no questions. Either ask (kind=questions, no steps), or decide and record the choice in assumptions.");
    if (!steps.length) throw new Error("kind=plan needs at least one step.");
    if (!String(value.summary).trim()) throw new Error("kind=plan needs a summary for the user.");
  }
  return value as PlanAnswer;
}

/** The card's own settings a plan's steps inherit: what the task would have run on. */
export interface PlanSettings { account?: string; model?: string; effort?: string; permission?: string }
/** The plan file for an answer: version 1, the planner's steps, and the given settings as the plan's own (each step runs on them). */
export function planFileOf(answer: PlanAnswer, settings: PlanSettings = {}): Record<string, unknown> {
  const names = (l: string[]) => [...new Set(l.map((s) => s.trim()).filter(Boolean))];
  const some = (key: string, l: string[]) => (names(l).length ? { [key]: names(l) } : {});
  return {
    v: 1, name: answer.name.trim(), ...(answer.about.trim() ? { about: answer.about.trim() } : {}), review: answer.review,
    ...(settings.account ? { account: settings.account } : {}), ...(settings.model ? { model: settings.model } : {}),
    ...(settings.effort ? { effort: settings.effort } : {}), ...(settings.permission ? { permission: settings.permission } : {}),
    steps: answer.steps.map((s) => ({ id: s.id.trim(), title: s.title.trim(), goal: s.goal.trim(), ...some("files", s.files), ...some("avoid", s.avoid),
      ...some("checks", s.checks), ...some("after", s.after), ...(s.reply.trim() ? { reply: s.reply.trim() } : {}) })),
  };
}

/**
 * The plan file the board accepts for an answer, or the problems the planner must fix. The card's settings are the board's to get
 * right, not the planner's: when the plan check refuses one (a model the account no longer lists), the plan is tried with the
 * account alone, then with no settings, and `dropped` says what was left out and why.
 */
export function acceptedPlan(answer: PlanAnswer, settings: PlanSettings, check: (raw: unknown) => string[]): { plan: Record<string, unknown>; dropped?: string } | { errors: string[] } {
  const full = planFileOf(answer, settings), firstErrors = check(full);
  if (!firstErrors.length) return { plan: full };
  const tries: [PlanSettings, string][] = [];
  if (settings.model || settings.effort || settings.permission) tries.push([{ account: settings.account }, "model, effort and permission"]);
  if (settings.account) tries.push([{}, "account, model, effort and permission"]);
  let errors = firstErrors;
  for (const [s, what] of tries) {
    const plan = planFileOf(answer, s);
    errors = check(plan);
    if (!errors.length) return { plan, dropped: `The plan leaves out the card's ${what}, which the plan check refused: ${firstErrors[0]}` };
  }
  return { errors };
}

/** A plan's name as a file name: lowercase words joined by hyphens, at most 40 characters; "plan" when nothing is left. */
export const planSlug = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "plan";
export const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export interface SavedPlan { rel: string; committed?: string; uncommitted?: string }
/**
 * Saves a plan as <repo>/workflows/<YYYY-MM-DD>-<name>.plan.json, never over a file that is there (-2, -3 … on a clash), and commits
 * that one path on main in the main checkout, as hook/plan-folder.js does for a plan a session writes (F98): Run a plan… lists it at
 * once, and every machine has it after a pull. Never pushed. When the main checkout cannot take a commit the file stays uncommitted
 * and `uncommitted` says why.
 */
export function savePlanFile(repo: string, plan: Record<string, unknown>, card: string, day = localDay()): SavedPlan {
  const dir = path.join(repo, "workflows");
  fs.mkdirSync(dir, { recursive: true });
  const base = `${day}-${planSlug(String(plan.name ?? ""))}`, text = JSON.stringify(plan, null, 2) + "\n";
  let name = "";
  for (let n = 1; ; n++) {
    name = `${base}${n > 1 ? `-${n}` : ""}.plan.json`;
    try { fs.writeFileSync(path.join(dir, name), text, { flag: "wx" }); break; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST" || n >= 50) throw e; }
  }
  const rel = `workflows/${name}`;
  const why = noCommit(repo);
  if (why) return { rel, uncommitted: why };
  const add = git(repo, ["add", "--", rel]);
  if (!add.ok) return { rel, uncommitted: `git add failed: ${add.out}` };
  const message = `Plan file ${rel} (card ${card})\n\nWritten by Entomatical's Plan first planner (F78) and committed so Run a plan… lists it on every machine after a pull.`;
  const done = git(repo, ["commit", "-q", "-m", message, "--", rel]);
  if (!done.ok) return { rel, uncommitted: `git commit failed: ${done.out}` };
  const sha = git(repo, ["rev-parse", "--short", "HEAD"]);
  return { rel, committed: sha.ok ? sha.out : "?" };
}

export interface PlanRunInput {
  /** A new, empty helper folder for this run: the receipt, the schema and the provider output go here. */
  dir: string;
  /** The main checkout: what the planner reads (read mode). */
  repo: string;
  task: string; method: string;
  catalogue?: Record<string, { run?: string; what?: string }>;
  maxSteps: number;
  /** The project summary for an agent that cannot read files. */
  context?: string;
  answered?: PlanAnswered[];
  route: { configDir: string; via?: TextVia; fallback: string[]; model: string; effort?: string };
  settings: PlanSettings;
  /** Board.checkPlan's errors for a plan file; empty when it passes. */
  check: (raw: unknown) => string[];
  /** Saves the accepted plan (savePlanFile). Called once, and only for a plan the check passed. */
  save: (plan: Record<string, unknown>) => SavedPlan;
  signal: AbortSignal;
  progress?: { prompt?: (text: string) => void; line?: HelperOutput };
}
export type PlanRunResult = { summary: string; assumptions: string[]; model: string; usage: unknown; note?: string; configDir?: string; receipt: string }
  & ({ kind: "questions"; questions: PlanQuestion[] } | { kind: "plan"; plan: Record<string, unknown>; steps: number; saved: SavedPlan; dropped?: string });

/**
 * One planning run: the call, the answer's check, one correction when the board refuses it, and the save. Throws with the reason when
 * no usable plan came of it. A receipt is written before the first provider process starts, as for Refine draft.
 */
export async function planTask(input: PlanRunInput): Promise<PlanRunResult> {
  if (!input.task.trim()) throw new Error("This card has no task text to plan.");
  const provider = viaProvider(input.route.via), reads = provider === "claude" || provider === "codex";
  const answered = input.answered ?? [];
  const prompt = planPrompt(input.method, { task: input.task, catalogue: input.catalogue, maxSteps: input.maxSteps, answered, context: input.context, reads });
  input.progress?.prompt?.(prompt);
  const { configDir, via, fallback, model, effort } = input.route;
  const receipt = openReceipt(path.join(input.dir, "plan-receipt.json"), { kind: "plan", promptVersion: PLAN_PROMPT_VERSION, input: prompt, task: input.task, answered,
    readMode: reads ? input.repo : null, schemaFile: "text.schema.json", provider, requestedModel: model, requestedEffort: effort || (reads ? "medium" : "") });
  const options = reads ? { read: input.repo } : {};
  try {
    if (!reads) input.progress?.line?.(`${provider === "grok" ? "Grok" : "Antigravity"} plans without reading the project: it is sent a project summary instead.`);
    let result = await textJob(input.dir, model, configDir, prompt, PLAN_SCHEMA, input.signal, effort, via, fallback, input.progress?.line, options);
    const record = () => receipt.set({ observedModel: result.model, usage: result.usage, elapsedMs: result.elapsedMs, attempts: result.attempts ?? [],
      callDurationMs: result.durationMs ?? null, recoveredSavedOutput: !!result.recoveredSavedOutput });
    record();
    /** The answer, and for a plan the file the board accepts; or why the planner must answer again. */
    const settle = (value: unknown): { answer: PlanAnswer; plan?: Record<string, unknown>; dropped?: string } | { errors: string[] } => {
      let answer: PlanAnswer;
      try { answer = validPlanAnswer(value, { answered: answered.length > 0 }); }
      catch (e) { return { errors: [e instanceof Error ? e.message : String(e)] }; }
      if (answer.kind === "questions") return { answer };
      const accepted = acceptedPlan(answer, input.settings, input.check);
      return "errors" in accepted ? accepted : { answer, ...accepted };
    };
    let settled = settle(result.value);
    if ("errors" in settled) {
      if (input.signal.aborted) throw new Error(settled.errors.join(" "));
      const first = settled.errors;
      const repair = `The board refused your previous answer:\n${first.map((e) => `- ${e}`).join("\n")}\n\nReturn one corrected answer for the same task in the same shape. Keep what was right; fix only what the board refused. Your previous answer:\n${JSON.stringify(result.value).slice(0, 60000)}`;
      receipt.set({ invalidFirstAnswer: first, repairInstruction: repair });
      input.progress?.line?.(`The board refused the plan (${first.length === 1 ? first[0] : `${first.length} problems`}). Asking once for a correction.`);
      const route = result.attempts?.findLast((a) => a.outcome === "answered");
      const earlier = result;
      try {
        const next = await textCall(path.join(input.dir, "retry"), route?.model ?? model, result.configDir ?? configDir, `${prompt}\n\n${repair}`, PLAN_SCHEMA, input.signal,
          route?.effort ?? effort, via, [], input.progress?.line, options);
        result = { ...next, attempts: [...(earlier.attempts ?? []), ...(next.attempts ?? [])].map((a, i) => ({ ...a, n: i + 1 })), elapsedMs: earlier.elapsedMs + next.elapsedMs,
          durationMs: (earlier.durationMs ?? earlier.elapsedMs) + (next.durationMs ?? next.elapsedMs), note: [earlier.note, next.note].filter(Boolean).join(" ") || undefined };
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        throw Object.assign(err, { attempts: [...(earlier.attempts ?? []), ...((err as { attempts?: typeof earlier.attempts }).attempts ?? [])].map((a, i) => ({ ...a, n: i + 1 })) });
      }
      record();
      settled = settle(result.value);
      if ("errors" in settled) {
        receipt.set({ invalidSecondAnswer: settled.errors });
        throw new Error(`The planner could not return a usable plan after one correction. ${settled.errors.join(" ")}`);
      }
    }
    const { answer } = settled;
    const common = { summary: answer.summary.trim(), assumptions: answer.assumptions.map((a) => a.trim()).filter(Boolean), model: result.model, usage: result.usage,
      note: result.note, configDir: result.configDir, receipt: receipt.file };
    if (answer.kind === "questions" || !settled.plan) {
      receipt.done({ outcome: "questions", questions: answer.questions.length });
      return { ...common, kind: "questions", questions: answer.questions.map((q) => ({ question: q.question.trim(), reason: q.reason.trim(), suggested: q.suggested.trim() })) };
    }
    if (input.signal.aborted) throw new Error(PLAN_CANCELLED); // a cancel that landed with the answer writes no file
    const saved = input.save(settled.plan);
    receipt.done({ outcome: "plan", steps: answer.steps.length, file: saved.rel, committed: saved.committed ?? null, uncommitted: saved.uncommitted ?? null, dropped: settled.dropped ?? null });
    return { ...common, kind: "plan", plan: settled.plan, steps: answer.steps.length, saved, ...(settled.dropped ? { dropped: settled.dropped } : {}) };
  } catch (e) { receipt.failed(e, input.signal.aborted); throw e; }
}

/** What the planner's tab shows as its result (helper-tab.ts ResultView): the plan as the user will run it, or its questions. */
export function planView(result: PlanRunResult): { text: string; notes: string[] } {
  const assumptions = result.assumptions.map((a) => `Assumption: ${a}`);
  if (result.kind === "questions") {
    return { text: result.questions.map((q) => [q.question, `Why: ${q.reason}`, q.suggested ? `Suggested answer: ${q.suggested}` : ""].filter(Boolean).join("\n")).join("\n\n"),
      notes: [...(result.summary ? [result.summary] : []), ...assumptions, "Answer on the card: its Plan section has a box for each question. No plan file was written yet."] };
  }
  const plan = result.plan as { name?: string; about?: string; review?: string; steps?: { id: string; title: string; goal: string; checks?: string[]; after?: string[]; files?: string[] }[] };
  const steps = (plan.steps ?? []).map((s, i) => [`${i + 1}. ${s.title} (${s.id})${s.after?.length ? `, after ${s.after.join(", ")}` : ""}${s.checks?.length ? `, checks: ${s.checks.join(", ")}` : ""}`,
    ...(s.files?.length ? [`   Works in: ${s.files.join(", ")}`] : []), ...s.goal.split("\n").map((l) => `   ${l}`)].join("\n"));
  const where = result.saved.committed ? `Saved to ${result.saved.rel} and committed on main (${result.saved.committed}, not pushed).`
    : `Saved to ${result.saved.rel}. Not committed: ${result.saved.uncommitted}.`;
  return { text: [`${plan.name ?? "Plan"}${plan.about ? `\n${plan.about}` : ""}`, result.summary, `Steps (accepted by ${plan.review === "checks" ? "their checks" : "a reviewer model"}):`, ...steps].join("\n\n"),
    notes: [...assumptions, ...(result.dropped ? [result.dropped] : []), where, "Run a plan… lists it now, and the card has Run this plan now."] };
}
