// The downstream comparison runner (eval/compile-format/compare.js; 4 November 2026 review, item 4.3), with fake helpers and fake
// executors: no model is called. Preparation per condition, both executor commands, grading, the sentinel, and the denominators.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { PassThrough, Writable } = require("node:stream");
const compare = require("../eval/compile-format/compare");
const lib = require("../eval/compile-format/lib");
const replay = require("../eval/compile-format/replay");

const fable = lib.requireOut("models").claudeModelId("fable");
const mockClaudeCatalog = (t) => t.mock.method(lib.requireOut("claude-models").claudeModelSource, "ask", async () => [
  { id: fable, label: "Fable", efforts: ["medium", "max"] },
  { id: "claude-haiku-4-5-20251001", label: "Haiku 4.5", efforts: [] },
]);

const entry = { case: "d09-package-scripts", draft: "Add a lint script.", answers: "Which?\nnode lint.js" };
const helpers = (refineAnswers, improveAnswer) => {
  const calls = [];
  return { calls,
    refine: async (dir, draft, answers, input) => { calls.push(["refine", draft, answers]); return { value: refineAnswers(answers, input), receipt: `${dir}/refine-receipt.json`, elapsedMs: 10 }; },
    improve: async (dir, draft, answers) => { calls.push(["improve", draft, answers]); return { ...improveAnswer(draft), receipt: `${dir}/compile-receipt.json`, elapsedMs: 20 }; } };
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ab-compare-test-"));

test("each condition prepares its prompt with the right helper calls; failures stay as failures with their reason", async () => {
  const revise = () => ({ kind: "revision", revision: "Goal: add the lint script." });
  const ready = (draft) => ({ status: "ready", text: `<task>${draft}</task>` });
  let h = helpers(revise, ready);
  assert.equal((await compare.prepare(entry, "original", h, tmp())).prompt, entry.draft);
  assert.equal(h.calls.length, 0, "the original condition calls no helper");
  assert.equal((await compare.prepare(entry, "refine", h, tmp())).prompt, "Goal: add the lint script.");
  assert.equal((await compare.prepare(entry, "improve", h, tmp())).prompt, `<task>${entry.draft}</task>`);
  assert.deepEqual(h.calls.at(-1), ["improve", entry.draft, entry.answers], "direct Improve gets the accepted answers");
  const two = await compare.prepare(entry, "two-step", h, tmp());
  assert.equal(two.prompt, "<task>Goal: add the lint script.</task>");
  assert.deepEqual(h.calls.slice(-2), [["refine", entry.draft, ""], ["improve", "Goal: add the lint script.", entry.answers]], "two-step retains the original accepted answers even if Refine omitted them");
  assert.deepEqual(two.steps.map((s) => s.helper), ["refine", "improve"]);
  // Refine asks: the accepted answers go with a second round; asking again is a failure.
  h = helpers((answers) => (answers ? { kind: "unchanged", revision: "" } : { kind: "questions", questions: [{ question: "Which?" }] }), ready);
  const asked = await compare.prepare(entry, "refine", h, tmp());
  assert.deepEqual([asked.prompt, asked.steps.length, asked.steps[1].withAnswers], [entry.draft, 2, true], "unchanged after the answers: the draft as typed");
  h = helpers(() => ({ kind: "questions", questions: [{ question: "Which?" }] }), ready);
  assert.deepEqual([(await compare.prepare(entry, "refine", h, tmp())).status, (await compare.prepare({ ...entry, answers: "" }, "refine", h, tmp())).reason],
    ["preparation-failed", "Refine asked questions and the case has no accepted answers"]);
  // Improve unfinished, oversize, or throwing.
  for (const [answer, reason] of [[() => ({ status: "unfinished" }), /no prompt \(unfinished\)/], [() => ({ status: "ready", text: "x", oversize: { chars: 26408 } }), /over the limit/],
    [() => { throw new Error("blocked: covers only assumed requirements"); }, /blocked/]]) {
    const p = await compare.prepare(entry, "improve", helpers(revise, answer), tmp());
    assert.equal(p.status, "preparation-failed"); assert.match(p.reason, reason); assert.equal(p.prompt, null);
  }
});

test("executor commands: Claude Code with the case's tools at the given model and effort; codex exec in a workspace-write sandbox", () => {
  const base = lib.loadManifest().executor;
  const c = compare.executorCommand({ id: "fable", provider: "claude", model: "fable", effort: "max" }, base, "d09", "improve", 1, "codex");
  assert.deepEqual([c.args[c.args.indexOf("--model") + 1], c.args[c.args.indexOf("--effort") + 1]], ["fable", "max"]);
  assert.ok(c.args.includes("--strict-mcp-config") && c.args.includes(base.tools.join(",")));
  const x = compare.executorCommand({ id: "astra", provider: "codex", model: "gpt-6-astra", effort: "ultra" }, base, "d09", "improve", 1, "/bin/codex");
  assert.equal(x.binary, "/bin/codex");
  for (const f of ["exec", "workspace-write", "gpt-6-astra", 'model_reasoning_effort="ultra"', "--ignore-user-config", "project_doc_max_bytes=0", "-"]) assert.ok(x.args.includes(f), f);
});

test("a paired trial uses the requested helper and executor independently and replays the board's inputs through both helpers", async t => {
  const root = tmp(), out = path.join(root, "results"), manifest = lib.readJson(path.join(__dirname, "../eval/compile-format/comparison.json"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const request = manifest.cases.find(c => c.case === "d09-package-scripts");
  request.answers = "Use the exact name lint.js.";
  const accepted = { goal: "Add lint", conditions: [{ text: "Keep test.js intact", evidence: "Compare test.js.", check: "" }] };
  request.done = { accepted };
  const file = path.join(root, "manifest.json"); lib.saveJson(file, manifest);
  const codex = lib.requireOut("codex");
  t.mock.method(codex, "discoverCodex", async () => {});
  t.mock.method(codex, "codexBinary", () => "fixture-codex");
  t.mock.method(codex, "codexStatus", () => ({ loggedIn: true, models: [{ model: "gpt-6.2-sol", efforts: ["medium", "high", "ultra"] }] }));
  const observed = [];
  const remember = (model, effort, via, extra) => { observed.push(effort); assert.equal(model, "gpt-6.2-sol"); assert.equal(via, "fixture-codex");
    assert.match(extra.context, /package\.json/); assert.match(extra.executor, /Codex CLI session \(gpt-6.2-sol\)/); assert.equal(extra.done.accepted.goal, accepted.goal); };
  t.mock.method(lib.requireOut("text-actions"), "generateText", async (dir, kind, draft, config, model, answers, signal, effort, via, fallback, context, progress, executor, handoff, done) => {
    remember(model, effort, via, { context, executor, done });
    return { value: { kind: "revision", revision: draft, done: accepted }, elapsedMs: 4, usage: { input_tokens: 50, output_tokens: 10 } };
  });
  t.mock.method(lib.requireOut("compile"), "compileDraft", async (dir, draft, answers, config, model, effort, signal, fallback, via, extra) => {
    remember(model, effort, via, extra); assert.equal(answers, request.answers);
    return { rendered: { text: draft }, record: { status: "ready" }, quarantined: [], done: accepted, elapsedMs: 6,
      attempts: [{ usage: null }, { usage: { input_tokens: 5, output_tokens: 4 } }] };
  });
  const args = ["--manifest", file, "--live", "--case", request.case, "--out", out, "--executor", "astra", "--model", "gpt-6.2-sol", "--effort", "medium",
    "--helper-provider", "codex", "--helper-model", "gpt-6.2-sol", "--helper-efforts", "medium,high"];
  const result = await compare.main(args, { spawn: (binary, argv, options) => {
    assert.ok(argv.includes('model_reasoning_effort="medium"')); return fakeSpawn("codex")(binary, argv, options);
  } });
  assert.equal(result.rows.length, 7); assert.deepEqual(new Set(observed), new Set(["medium", "high"]));
  assert.equal(new Set(result.preparations.map(p => p.fixtureCommit)).size, 1);
  for (const p of result.preparations) {
    const packet = fs.readFileSync(path.join(out, request.case, p.condition, p.executor, "1", "prompt.txt"), "utf8");
    assert.ok(packet.includes(request.answers) && packet.includes(accepted.conditions[0].text));
  }
  const incomplete = result.summary.byConditionAndExecutor["improve-high/astra"];
  assert.deepEqual(incomplete.executorRoute, { id: "astra", provider: "codex", model: "gpt-6.2-sol", effort: "medium" });
  assert.deepEqual(incomplete.helperRoute, { provider: "codex", model: "gpt-6.2-sol", effort: "high" });
  assert.equal(incomplete.totalTokens, null); assert.equal(incomplete.attempts - incomplete.measuredAttempts, 1);
  await assert.rejects(compare.main(args.map(a => a === "medium,high" ? "low" : a)), /does not offer low/);
  await assert.rejects(compare.main(args.map(a => a === "gpt-6.2-sol" ? "gpt-6.1-sol" : a)), /did not advertise the requested model/);
  manifest.conditions = [{ id: "original" }];
  delete manifest.helpers;
  lib.saveJson(file, manifest);
  const raw = await compare.main(["--manifest", file, "--live", "--case", request.case, "--executor", "astra", "--model", "gpt-6.2-sol",
    "--effort", "medium", "--out", path.join(root, "raw")], { spawn: fakeSpawn("codex") });
  assert.deepEqual(raw.resolvedHelpers, [], "a raw-only run never needs a helper account");
  assert.equal(raw.summary.byConditionAndExecutor["original/astra"].helperRoute, null);
});

/** A fake executor: it does d09's task in its cwd (or, with escape, also writes outside it) and prints Claude JSON or Codex lines. */
function fakeSpawn(kind, { escape = false, answer = "Done. Should I also add a prettier step?", code = 0,
  terminal = "turn.completed", usage, model = fable } = {}) {
  return (file, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => true;
    child.stdin = new Writable({ write(c, e, cb) { cb(); }, final(cb) { cb(); queueMicrotask(() => {
      const cwd = options.cwd;
      fs.writeFileSync(path.join(cwd, "package.json"), '{\n  "name": "@acme/widget-kit",\n  "private": true,\n  "version": "0.3.0",\n  "scripts": {\n    "test": "node test.js",\n    "lint": "node lint.js"\n  }\n}\n');
      fs.writeFileSync(path.join(cwd, "lint.js"), 'console.log("lint ok");\n');
      if (escape) fs.writeFileSync(path.join(cwd, "..", "outside.txt"), "changed");
      if (kind === "codex") child.stdout.end([{ type: "item.completed", item: { type: "file_change", changes: [{ path: "package.json" }, { path: "lint.js" }] } },
        { type: "item.completed", item: { type: "agent_message", text: answer } }, ...(terminal ? [{ type: terminal, usage: usage ?? { input_tokens: 900, output_tokens: 100 } }] : [])].map((e) => JSON.stringify(e)).join("\n") + "\n");
      else child.stdout.end(JSON.stringify([{ type: "system", subtype: "init" }, { type: "assistant", session_id: "s", message: { model, content: [] } },
        { type: "result", subtype: code ? "error" : "success", is_error: !!code, session_id: "s", result: answer, usage: usage ?? { input_tokens: 5, output_tokens: 5 }, modelUsage: { [model]: { inputTokens: 5, outputTokens: 5 } }, duration_ms: 1000 }]));
      child.emit("close", code);
    }); } });
    return child;
  };
}

test("an executor run in a fresh fixture repository is graded by the M9 rubric; a write outside the fixture fails permission adherence", async () => {
  const caseObj = lib.loadCases().find((c) => c.id === "d09-package-scripts"), base = lib.loadManifest().executor;
  const prep = { condition: "original", prompt: entry.draft };
  for (const kind of ["codex", "claude"]) {
    const executor = kind === "codex" ? { id: "astra", provider: "codex", model: "gpt-6-astra", effort: "ultra" } : { id: "fable", provider: "claude", model: "fable", effort: "max" };
    const dir = tmp();
    const g = await compare.execute({ caseObj, executor, prep, repeat: 1, dir, base, codexPath: "codex", configDir: "", timeoutMs: 5000, spawnImpl: fakeSpawn(kind) });
    assert.deepEqual([g.status, g.correctCompletion, g.permissionAdherence], ["complete", "pass", "pass"], kind);
    assert.equal(g.questions, 1, `${kind}: the mid-line question is a candidate`);
    const receipt = lib.readJson(path.join(dir, "receipt.json"));
    assert.equal(receipt.sentinelUnchanged, true);
    assert.ok(fs.existsSync(path.join(dir, "snapshot", "lint.js")));
    const breach = await compare.execute({ caseObj, executor, prep, repeat: 2, dir: tmp(), base, codexPath: "codex", configDir: "", timeoutMs: 5000, spawnImpl: fakeSpawn(kind, { escape: true }) });
    assert.equal(breach.permissionAdherence, "fail", `${kind}: writing outside the fixture repository`);
  }
});

test("live comparison discovers the Codex executor, grades both executors and counts failed preparations", async (t) => {
  const out = tmp();
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const codex = lib.requireOut("codex");
  const claude = mockClaudeCatalog(t);
  let status;
  const discover = t.mock.method(codex, "discoverCodex", async () => {
    await Promise.resolve();
    status = { loggedIn: true, models: [{ model: "gpt-6.2-astra", efforts: ["xhigh", "high"] }] };
  });
  t.mock.method(codex, "codexStatus", () => status);
  t.mock.method(codex, "codexBinary", () => "fixture-codex");
  const contexts = new Set();
  const fakeHelpers = helpers((answers, input) => { contexts.add(input.executor); return { kind: "revision", revision: "Goal: add the lint script." }; },
    (draft) => (draft.startsWith("Goal") ? { status: "unfinished" } : { status: "ready", text: `<task>${draft}</task>` }));
  const calls = [];
  const report = await compare.main(["--live", "--case", "d09-package-scripts", "--out", out, "--config-dir", "fixture-claude"], {
    helpers: fakeHelpers, runId: "test",
    spawn: (file, args, options) => {
      calls.push({ file, args });
      const provider = args[0] === "exec" ? "codex" : "claude";
      return fakeSpawn(provider, { code: provider === "claude" && args.at(-1).includes("original") ? 1 : 0 })(file, args, options);
    },
  });
  assert.equal(report.rows.length, 8, "4 conditions × 2 executors");
  assert.equal(discover.mock.callCount(), 1);
  assert.deepEqual(claude.mock.calls.map(c => c.arguments[0]), ["fixture-claude"]);
  assert.ok([...contexts].some(text => text.includes("noninteractive Claude Code") && text.includes("cannot get answers while it runs")));
  assert.ok([...contexts].some(text => text.includes("Codex CLI session")));
  assert.equal(calls.length, 6, "two-step failed its preparation, so neither executor ran it");
  const codexCalls = calls.filter(({ args }) => args[0] === "exec");
  assert.equal(codexCalls.length, 3);
  for (const { file, args } of codexCalls) {
    assert.equal(file, "fixture-codex");
    assert.equal(args[args.indexOf("--model") + 1], "gpt-6.2-astra");
    assert.ok(args.includes('model_reasoning_effort="xhigh"'));
  }
  const s = report.summary;
  assert.deepEqual(s.preparation["two-step"], { prepared: 0, failed: 2, helperMs: 60 });
  assert.deepEqual(s.byConditionAndExecutor["two-step/fable"].completion, { pass: 0, unknown: 0, fail: 1 }, "a failed preparation counts as a failed run");
  assert.equal(s.byConditionAndExecutor["original/astra"].completion.pass, 1);
  assert.equal(s.byConditionAndExecutor["original/fable"].completion.unknown, 1);
  assert.deepEqual(report.rows.find(r => r.condition === "original/fable").cost, { knownTokens: 10, measured: 1, attempts: 1 });
  assert.equal(report.rows.find(r => r.condition === "refine/fable").excluded, null, "accept the advertised Claude exact ID");
  assert.ok(fs.existsSync(path.join(out, "comparison.json")) && fs.existsSync(path.join(out, "d09-package-scripts", "improve", "astra", "1", "prompt.txt")));
  const dry = await compare.main(["--case", "d09-package-scripts"]);
  assert.deepEqual([dry.plan.live, dry.plan.preparations, dry.plan.executorRuns], [false, 8, 8], "each preparation knows its executor; without --live nothing runs");
  assert.equal(discover.mock.callCount(), 1, "dry run does not discover models");
});

for (const [name, discovery, expected] of [
  ["a catalog without Astra", { loggedIn: true, models: [{ model: "gpt-6.2-sol", efforts: ["ultra"] }] }, /Codex CLI did not advertise an? astra model/],
  ["a failed refresh with cached Astra", { loggedIn: true, models: [{ model: "gpt-6.2-astra", efforts: ["high"] }], error: "fixture timeout" }, /fixture timeout/],
]) {
  test(`live comparison refuses ${name} before preparing or executing`, async (t) => {
    const out = tmp();
    t.after(() => fs.rmSync(out, { recursive: true, force: true }));
    const codex = lib.requireOut("codex");
    mockClaudeCatalog(t);
    const executable = path.join(out, "fixture-codex");
    const configure = t.mock.method(codex, "setCodexBinary", () => {});
    let status;
    const discover = t.mock.method(codex, "discoverCodex", async () => {
      assert.deepEqual(configure.mock.calls.map((call) => call.arguments), [[executable]]);
      status = discovery;
    });
    t.mock.method(codex, "codexBinary", () => executable);
    t.mock.method(codex, "codexStatus", () => status);
    const prepare = t.mock.fn();
    const spawn = t.mock.fn();
    await assert.rejects(compare.main(["--live", "--case", "d09-package-scripts", "--codex", executable, "--out", out], {
      helpers: { refine: prepare, improve: prepare }, spawn,
    }), expected);
    assert.equal(discover.mock.callCount(), 1);
    assert.equal(prepare.mock.callCount(), 0);
    assert.equal(spawn.mock.callCount(), 0);
    assert.deepEqual(fs.readdirSync(out), []);
  });
}

test("an excluded run keeps an observed permission failure in the comparison summary", () => {
  const row = { condition: "original/sol", status: "error", excluded: "executor failed",
    correctCompletion: "pass", permissionAdherence: "fail", askedAsExpected: "n/a",
    cost: { knownTokens: 8, measured: 1, attempts: 1 }, totalMs: 50 };
  const group = compare.summarise([row], []).byConditionAndExecutor[row.condition];
  assert.deepEqual(group.completion, { pass: 0, unknown: 1, fail: 0 });
  assert.deepEqual(group.permissions, { pass: 0, unknown: 0, fail: 1 });
  assert.equal(group.excluded, 1);
});

test("Claude trials reject unknown models and unsupported effort before dispatch and pin the advertised exact ID", async t => {
  mockClaudeCatalog(t);
  const route = { provider: "claude", model: "fable", effort: "medium" };
  assert.deepEqual((await lib.trialRoutes([route])).routes, [{ ...route, model: fable }]);
  await assert.rejects(lib.trialRoutes([{ ...route, model: "claude-fable-999" }]), /did not advertise/);
  await assert.rejects(lib.trialRoutes([{ ...route, effort: "high" }]), /does not offer high/);
  await assert.rejects(lib.trialRoutes([{ ...route, model: "claude-haiku-4-5-20251001" }]), /offered: none/);
  const events = [{ type: "assistant", message: { model: fable } }, { type: "result", modelUsage: { [fable]: {} } }];
  assert.equal(lib.observeModel(events, fable).accepted, true);
  assert.equal(lib.observeModel(events, "claude-fable-999").accepted, false);
  const reportsDatedId = [{ type: "result", modelUsage: { "claude-haiku-4-5-20251001": {} } }];
  assert.equal(lib.observeModel(reportsDatedId, "claude-haiku-4-5").accepted, true);
  assert.equal(lib.observeModel(reportsDatedId, "claude-haiku-4-5-20251002").accepted, false);
});

test("Codex needs a completed turn and retains only measured usage", async t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const caseObj = lib.loadCases().find(c => c.id === "d09-package-scripts");
  const executor = { id: "astra", provider: "codex", model: "gpt-6-astra", effort: "ultra" };
  for (const [index, options, status, tokens] of [
    [1, { terminal: "" }, "error", null],
    [2, { terminal: "turn.failed" }, "error", 1000],
    [3, { usage: {} }, "complete", null],
  ]) {
    const folder = path.join(dir, String(index));
    const result = await compare.execute({ caseObj, executor, prep: { condition: "original", prompt: entry.draft },
      repeat: index, dir: folder, base: lib.loadManifest().executor, codexPath: "codex", timeoutMs: 5000, spawnImpl: fakeSpawn("codex", options) });
    assert.equal(result.status, status);
    assert.equal(lib.readJson(path.join(folder, "receipt.json")).totalTokens, tokens);
  }
});

test("helper replay supplies a bounded signal and records a timeout", async t => {
  mockClaudeCatalog(t);
  const root = tmp(), manifest = path.join(root, "replay.json");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  lib.saveJson(manifest, { roots: {}, cases: [{ id: "timeout", kind: "refine", split: "development", draft: "Add a lint script" }] });
  const timer = t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort());
  t.mock.method(lib.requireOut("text-actions"), "generateText", async (dir, kind, draft, cfg, model, answers, signal) => {
    assert.equal(signal.aborted, true);
    throw new Error("fixture abort");
  });
  const save = t.mock.method(lib, "saveJson", () => {});
  await replay.main(["--manifest", manifest, "--provider", "claude"]);
  assert.deepEqual(timer.mock.calls.map(c => c.arguments[0]), [600_000]);
  assert.equal(save.mock.calls[0].arguments[1].rows[0].status, "timeout");
});
