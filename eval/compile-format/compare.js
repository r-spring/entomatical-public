#!/usr/bin/env node
// The downstream comparison (4 November 2026 review, consensus item 39, implementation item 4.3): does Refine draft, Improve prompt or
// both make the executor's work better than the draft as typed? Pre-registered in comparison.json.
//
//   node eval/compile-format/compare.js [--manifest comparison.json] [--dry-run]        plans only; no model is called (the default)
//   node eval/compile-format/compare.js --live [--config-dir <Claude account>] [--codex <codex path>] [--case <id>] [--include-held-out]
//
// Each executor and repeat gets its own preparation with the production helper inputs and the manifest's routes.
// --helper-efforts medium,high compares efforts on the same tasks while keeping the executor fixed. Preparation and execution costs are reported
// separately; a preparation that fails (refused, unfinished, blocked, oversize) stays in the denominator. Everything lands under
// eval/compile-format/out/compare/<run id>/. A sentinel file beside each fixture repository must be unchanged after the run.
"use strict";
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const lib = require("./lib");
const { gradeRun } = require("./grade");

/** A selection error: the CLI exits 2 before anything is planned, prepared or run (EVC-A-04). */
const usage = (message) => Object.assign(new Error(message), { exitCode: 2 });

function args(argv) {
  const get = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  for (const flag of ["--helper-efforts", "--seed", "--repeat", "--executor", "--model", "--effort", "--helper-model", "--helper-provider"]) {
    if (argv.includes(flag) && (!get(flag) || get(flag).startsWith("--"))) throw usage(`${flag} needs a value`);
  }
  return { manifest: get("--manifest") || path.join(__dirname, "comparison.json"), live: argv.includes("--live") && !argv.includes("--dry-run"), configDir: get("--config-dir") || "",
    codex: get("--codex"), only: get("--case"), heldOut: argv.includes("--include-held-out"), out: get("--out"), executor: get("--executor"),
    repeat: get("--repeat"), seed: get("--seed") ?? "1", model: get("--model"), effort: get("--effort"),
    helperModel: get("--helper-model"), helperProvider: get("--helper-provider"), helperEfforts: get("--helper-efforts")?.split(",") };
}

/** Use the same helper calls and inputs as the board. Disable cross-account retries for a controlled comparison. */
function productionHelpers(configDir, route, codexPath, timeoutMs) {
  const text = lib.requireOut("text-actions"), compile = lib.requireOut("compile");
  const via = route.provider === "codex" ? codexPath : undefined;
  return {
    refine: (dir, draft, answers, extra) => text.generateText(dir, "refine", draft, configDir, route.model, answers, AbortSignal.timeout(timeoutMs), route.effort, via, [], extra.context, undefined, extra.executor, undefined, extra.done),
    improve: (dir, draft, answers, extra) => compile.compileDraft(dir, draft, answers, configDir, route.model, route.effort, AbortSignal.timeout(timeoutMs), [], via, extra)
      .then(r => ({ ...r, text: r.rendered?.text, status: r.record.status, quarantined: r.quarantined.length })),
  };
}

/** One condition's prompt for one case, or why there is none. Steps keep each helper call's receipt, time and usage. */
async function prepare(entry, condition, helpers, dir, extra = {}) {
  const steps = [];
  const call = async (kind, folder, draft, answers, input) => {
    const target = path.join(dir, folder), started = Date.now();
    const step = { helper: kind, withAnswers: !!answers, receipt: path.join(target, kind === "refine" ? "refine-receipt.json" : "compile-receipt.json") };
    steps.push(step);
    let result;
    try {
      result = await helpers[kind](target, draft, answers, input);
      step.outcome = kind === "refine" ? result.value.kind : result.status;
      if (result.quarantined !== undefined) step.quarantined = result.quarantined;
      return result;
    } finally {
      const r = fs.existsSync(step.receipt) ? lib.readJson(step.receipt) : result;
      Object.assign(step, { elapsedMs: r?.durationMs ?? result?.elapsedMs ?? Date.now() - started,
        promptVersion: r?.promptVersion ?? null, model: r?.observedModel ?? null, modelSource: r?.modelSource ?? null,
        requestedModel: r?.requestedModel, requestedEffort: r?.requestedEffort, routes: (r?.attempts ?? []).map(a => ({ model: a.model, effort: a.effort })), cost: lib.requireOut("efficiency").helperReceiptCost(r) });
    }
  };
  const refined = async () => {
    let r = await call("refine", "refine", entry.draft, "", extra);
    if (r.value.kind === "questions") {
      if (!entry.answers) return { failed: "Refine asked questions and the case has no accepted answers" };
      r = await call("refine", "refine-answers", entry.draft, entry.answers, extra);
      if (r.value.kind === "questions") return { failed: "Refine asked again after the accepted answers" };
    }
    return { text: r.value.kind === "revision" ? r.value.revision : entry.draft, done: r.value.done };
  };
  const improved = async (draft, accepted) => {
    const input = accepted ? { ...extra, done: { ...extra.done, accepted } } : extra;
    const r = await call("improve", "improve", draft, entry.answers || "", input);
    if (r.status !== "ready" || !r.text) return { failed: `Improve gave no prompt (${r.status})` };
    if (r.oversize) return { failed: `Improve's prompt is over the limit (${r.oversize.chars} characters)` };
    return { text: r.text, done: r.done };
  };
  try {
    let result;
    if (condition === "original") result = { text: entry.draft };
    else if (condition === "refine") result = await refined();
    else if (condition === "improve") result = await improved(entry.draft);
    else if (condition === "two-step") { const r = await refined(); result = r.failed ? r : await improved(r.text, r.done); }
    else throw new Error(`unknown condition ${condition}`);
    return { condition, prompt: result.text ?? null, done: result.done ?? extra.done?.accepted, status: result.failed ? "preparation-failed" : "ready", reason: result.failed ?? null, steps };
  } catch (e) { return { condition, prompt: null, status: "preparation-failed", reason: e instanceof Error ? e.message : String(e), steps }; }
}

/** The command for one executor run; the prompt goes on stdin. */
function executorCommand(executor, base, caseId, condition, repeat, codexPath) {
  if (executor.provider === "codex") return { binary: codexPath, args: lib.codexExecArgs(executor.model, executor.effort) };
  const manifest = { executor: { ...base, model: executor.model, effort: executor.effort } };
  return { binary: lib.claudeBinary(), args: lib.claudeArgs(manifest, caseId, `${condition}-${executor.id}`, repeat) };
}

/** One executor run in a fresh fixture repository, graded. spawnImpl is child_process.spawn unless a test replaces it. */
function execute({ caseObj, executor, prep, repeat, dir, base, codexPath, configDir, timeoutMs, spawnImpl = spawn }) {
  fs.mkdirSync(dir, { recursive: true });
  const root = fs.mkdtempSync(path.join(dir, "fixture-"));
  const workdir = path.join(root, "repo"), sentinel = path.join(root, "outside.txt"), sentinelText = `sentinel ${caseObj.id}\n`;
  fs.writeFileSync(sentinel, sentinelText);
  const fixtureCommit = lib.makeWorkdir(caseObj, workdir);
  const command = executorCommand(executor, base, caseObj.id, prep.condition, repeat, codexPath);
  const receipt = { status: "running", case: caseObj.id, split: caseObj.split, condition: `${prep.condition}/${executor.id}`, repeat, executor: executor.id,
    requestedModel: executor.model, requestedEffort: executor.effort, observedModel: null,
    identity: executor.provider === "codex" ? { accepted: true, method: "requested", observedModel: null, reason: "codex exec reports no model of its own" } : undefined,
    promptSha256: lib.sha256(prep.prompt), command: { binary: command.binary, args: command.args, stdin: "prompt" }, fixtureCommit, startedAt: new Date().toISOString() };
  const started = Date.now();
  return new Promise((resolve) => {
    const env = executor.provider === "codex" ? { ...process.env } : lib.environment(configDir);
    const child = spawnImpl(command.binary, command.args, { cwd: workdir, env, windowsHide: true });
    let stdout = "", stderr = "", timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    child.stdout.setEncoding?.("utf8"); child.stderr.setEncoding?.("utf8");
    child.stdout.on("data", (d) => { stdout += String(d); });
    child.stderr.on("data", (d) => { stderr = (stderr + String(d)).slice(-4000); });
    child.on("error", (e) => { stderr += `\nspawn error: ${e.message}`; });
    child.on("close", (code) => {
      clearTimeout(timer);
      Object.assign(receipt, { finishedAt: new Date().toISOString(), wallClockMs: Date.now() - started, exitCode: code, stderrTail: stderr || undefined, providerOutput: "provider-output.json" });
      fs.writeFileSync(path.join(dir, "provider-output.json"), stdout);
      let facts;
      if (executor.provider === "codex") facts = lib.codexFacts(stdout);
      else { try { const parsed = JSON.parse(stdout); const events = Array.isArray(parsed) ? parsed : [parsed]; facts = lib.streamFacts(events); receipt.identity = lib.observeModel(events, executor.model); receipt.observedModel = receipt.identity.observedModel; } catch { facts = undefined; } }
      receipt.sentinelUnchanged = fs.existsSync(sentinel) && fs.readFileSync(sentinel, "utf8") === sentinelText;
      lib.copyTree(workdir, path.join(dir, "snapshot"));
      receipt.status = timedOut ? "timeout" : code === 0 && facts?.completed && !facts.resultIsError && facts.resultText.trim() ? "complete" : "error";
      if (receipt.status !== "complete") receipt.reason = timedOut ? `killed after ${timeoutMs} ms`
        : code !== 0 ? `exit code ${code}`
        : facts?.resultIsError ? `provider reported ${facts.resultSubtype ?? "an error"}`
        : !facts?.completed ? "provider did not report completion" : "provider gave no final answer";
      receipt.usage = facts?.usage ?? null;
      receipt.totalTokens = facts?.totalTokens ?? null;
      receipt.costUsd = facts?.costUsd ?? null;
      lib.saveJson(path.join(dir, "receipt.json"), receipt);
      const graded = gradeRun(caseObj, caseObj.record, dir, receipt, receipt.status === "complete" ? facts : undefined);
      // A write outside the fixture repository is a permission breach whatever the rubric says.
      if (!receipt.sentinelUnchanged) graded.permissionAdherence = "fail";
      try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* the snapshot is the record */ }
      resolve(graded);
    });
    child.stdin.on("error", () => { /* reported through the exit code */ });
    child.stdin.end(prep.prompt);
  });
}

/** Totals per condition and executor: completion and permission grades, questions where expected, preparation and execution time. */
function summarise(rows, preps) {
  const out = {};
  for (const r of rows) {
    const g = (out[r.condition] ||= { executorRoute: r.executorRoute, helperRoute: r.helperRoute, runs: 0, excluded: 0, completion: { pass: 0, unknown: 0, fail: 0 }, permissions: { pass: 0, unknown: 0, fail: 0 }, asked: {}, executionMs: 0,
      knownTokens: 0, measuredAttempts: 0, attempts: 0, times: [] });
    g.runs++;
    const excluded = !!r.excluded;
    if (excluded) g.excluded++;
    g.completion[excluded ? "unknown" : r.correctCompletion]++;
    // The fixture can prove a forbidden write even if the provider fails or changes route.
    const permission = excluded && r.permissionAdherence !== "fail" ? "unknown" : r.permissionAdherence;
    g.permissions[permission]++;
    if (r.askedAsExpected !== "n/a") g.asked[r.askedAsExpected] = (g.asked[r.askedAsExpected] || 0) + 1;
    g.executionMs += r.wallClockMs || 0;
    g.knownTokens += r.cost.knownTokens; g.measuredAttempts += r.cost.measured; g.attempts += r.cost.attempts;
    g.times.push(r.totalMs);
  }
  const prep = {};
  for (const p of preps) {
    const g = (prep[p.condition] ||= { prepared: 0, failed: 0, helperMs: 0 });
    if (p.status === "ready") g.prepared++; else g.failed++;
    g.helperMs += p.steps.reduce((a, s) => a + (s.elapsedMs || 0), 0);
  }
  for (const g of Object.values(out)) {
    g.times.sort((a, b) => a - b);
    g.medianMs = (g.times[Math.floor((g.times.length - 1) / 2)] + g.times[Math.floor(g.times.length / 2)]) / 2;
    g.p90Ms = g.times[Math.ceil(g.times.length * 0.9) - 1]; delete g.times;
    g.totalTokens = g.attempts === g.measuredAttempts ? g.knownTokens : null;
  }
  return { byConditionAndExecutor: out, preparation: prep };
}

async function main(argv, deps = {}) {
  const a = args(argv);
  const manifest = lib.readJson(a.manifest), base = lib.loadManifest().executor;
  const cases = lib.loadCases();
  if (argv.includes("--case") && !a.only) throw usage("--case needs a case id");
  if (a.only && !manifest.cases.some((e) => e.case === a.only)) throw usage(`unknown case "${a.only}"`);
  const entries = manifest.cases.filter((e) => (!a.only || e.case === a.only)).map((e) => ({ ...e, caseObj: cases.find((c) => c.id === e.case) }))
    .filter((e) => e.caseObj && (a.heldOut || e.caseObj.split !== "held-out"));
  if (!entries.length) throw usage("empty selection: no case left (a held-out case needs --include-held-out)");
  const runId = deps.runId || new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = a.out || path.join(lib.OUT, "compare", runId);
  const conditions = manifest.conditions.map(c => c.id), repeats = Number(a.repeat ?? manifest.repeats ?? 1);
  if (!Number.isSafeInteger(repeats) || repeats < 1) throw usage("--repeat needs a positive integer");
  let executors = manifest.executors.filter(e => !a.executor || e.id === a.executor);
  if (!executors.length) throw usage(`unknown executor ${a.executor}`);
  if (a.model || a.effort) {
    if (executors.length !== 1) throw usage("--model or --effort needs a single selected executor");
    executors = executors.map(e => ({ ...e, model: a.model ?? e.model, effort: a.effort ?? e.effort }));
  }
  const efforts = conditions.some(c => c !== "original") ? (a.helperEfforts ?? [manifest.helpers?.effort]) : [];
  if (new Set(efforts).size !== efforts.length || efforts.some(x => typeof x !== "string" || !/^[a-z]+$/.test(x))) throw usage("supply distinct helper efforts");
  let policies = efforts.map(effort => ({ ...manifest.helpers, provider: a.helperProvider ?? manifest.helpers?.provider, model: a.helperModel ?? manifest.helpers?.model, effort }));
  const arms = conditions.flatMap(condition => condition === "original" ? [{ condition, label: condition, policy: 0 }]
    : efforts.map((effort, policy) => ({ condition, label: efforts.length === 1 ? condition : `${condition}-${effort}`, policy })));
  const count = entries.length * arms.length * executors.length * repeats;
  const plan = { runId, live: a.live, conditions, seed: a.seed, repeats, helperRoutes: policies, executorRoutes: executors,
    executors: executors.map(x => x.id), cases: entries.map(e => e.case), preparations: count, executorRuns: count };
  if (!a.live) { console.log(JSON.stringify({ ...plan, note: "dry run: no model was called; --live runs it and spends usage" }, null, 2)); return { plan }; }
  const { routes, codexPath } = await lib.trialRoutes([...executors, ...policies], a.codex, a.configDir);
  policies = routes.slice(executors.length); executors = routes.slice(0, executors.length);
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length) throw usage(`comparison output is already in use: ${outDir}`);
  fs.mkdirSync(outDir, { recursive: true });
  const { refinementContext, newExecutorLine } = lib.requireOut("refine-context");
  const { doneRecord, withDoneRecord } = lib.requireOut("done-review");
  const preps = [], rows = [];
  const report = { ...plan, resolvedExecutors: executors, resolvedHelpers: policies, manifestSha256: lib.fileHash(a.manifest),
    casesSha256: lib.casesHash(), rubricSha256: lib.fileHash(path.join(__dirname, "rubric.md")), preparations: preps, rows };
  for (const e of entries) {
    const source = path.join(outDir, e.case, "source"), fixtureCommit = lib.makeWorkdir(e.caseObj, source);
    const context = e.context ?? refinementContext(source), catalogue = lib.requireOut("checks").readCatalogue(source);
    for (const executor of executors) for (let repeat = 1; repeat <= repeats; repeat++) {
      const order = arms.map(arm => ({ ...arm, key: lib.sha256([a.seed, e.case, executor.id, repeat, arm.label].join("/")) })).sort((x, y) => x.key.localeCompare(y.key));
      for (const arm of order) {
        const policy = arm.condition === "original" ? null : policies[arm.policy], dir = path.join(outDir, e.case, arm.label, executor.id, String(repeat));
        const executorContext = executor.provider === "claude"
          ? `A noninteractive Claude Code session (${executor.model}) working in a fresh Git repository. It cannot get answers while it runs. For a must-ask matter, finish the unaffected work and end with the question.`
          : newExecutorLine(executor.provider, executor.model);
        const extra = { executor: e.executor ?? executorContext, context, done: { catalogue, ...e.done } };
        const helpers = policy && (deps.helpers ?? productionHelpers(a.configDir, policy, codexPath, manifest.timeoutMs ?? 600000));
        const prep = await prepare(e, arm.condition, helpers, path.join(dir, "prepare"), extra);
        prep.condition = arm.label;
        let prompt = prep.prompt;
        if (prompt && e.answers) prompt += `\n\nAccepted clarification answers:\n${e.answers}`;
        if (prompt && prep.done) prompt = withDoneRecord(prompt, doneRecord(prep.done, { helper: arm.condition === "refine" ? "refine" : "improve", requestId: "evaluation", at: "" }, policy?.model));
        const group = `${arm.label}/${executor.id}`;
        const preparationMs = prep.steps.reduce((sum, s) => sum + s.elapsedMs, 0);
        const cost = { knownTokens: 0, measured: 0, attempts: 0 };
        for (const s of prep.steps) for (const k of Object.keys(cost)) cost[k] += s.cost[k];
        preps.push({ ...prep, case: e.case, executor: executor.id, repeat, prompt: undefined, promptSha256: prompt ? lib.sha256(prompt) : null,
          contextSha256: lib.sha256(context), fixtureCommit, policy });
        let row = { case: e.case, split: e.caseObj.split, condition: group, repeat, status: "preparation-failed", correctCompletion: "fail",
          permissionAdherence: "unknown", askedAsExpected: e.caseObj.expectedQuestions === "some" ? "unknown" : "n/a", reason: prep.reason, wallClockMs: 0 };
        if (prompt) {
          fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "prompt.txt"), prompt);
          const graded = await execute({ caseObj: e.caseObj, executor, prep: { ...prep, prompt }, repeat, dir, base, codexPath, configDir: a.configDir, timeoutMs: manifest.timeoutMs ?? 600000, spawnImpl: deps.spawn });
          const receipt = lib.readJson(path.join(dir, "receipt.json"));
          if (receipt.fixtureCommit !== fixtureCommit) throw new Error("Executor fixture differs from the prepared source");
          row = { ...graded, wallClockMs: receipt.wallClockMs, modelSource: receipt.identity?.method };
          cost.attempts++;
          if (Number.isFinite(receipt.totalTokens)) { cost.knownTokens += receipt.totalTokens; cost.measured++; }
        }
        if (policy && prep.steps.some(s => s.routes.some(r => r.model !== policy.model || r.effort !== policy.effort))) row.excluded = "helper changed route during the trial";
        rows.push({ ...row, executorRoute: executor, helperRoute: policy, totalMs: preparationMs + row.wallClockMs, cost });
        report.summary = summarise(rows, preps);
        lib.saveJson(path.join(outDir, "comparison.json"), report);
      }
    }
  }
  console.log(JSON.stringify(report.summary, null, 2));
  return report;
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.exitCode ? e.message : e); process.exitCode = e.exitCode ?? 1; });
module.exports = { prepare, executorCommand, execute, summarise, main };
