// EVC-A-04: every compile-format entry point (run.js, compare.js, replay.js) refuses an empty selection or an unknown case with exit 2,
// before it writes, plans or replays anything; a known case still passes. Dry runs only, on disposable fixtures: no model is called.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const dir = path.join(__dirname, "..", "eval", "compile-format");
const cli = (script, ...args) => spawnSync(process.execPath, [path.join(dir, script), ...args], { encoding: "utf8", timeout: 60000 });
const refused = (r, message) => {
  assert.equal(r.status, 2, `${message}: exit 2 (stderr: ${r.stderr})`);
  assert.equal(r.stdout, "", `${message}: no plan, score or replay output`);
};

test("run.js refuses an empty or unknown selection with exit 2 and writes nothing", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ab-cf-select-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = path.join(root, "out");
  for (const args of [["--cases", ""], ["--cases", ",,"], ["--cases"], ["--formats", ""], ["--cases", "nope"], ["--formats", "nope"], ["--case", "nope"]]) {
    refused(cli("run.js", "--dry-run", "--out", out, ...args), args.join(" "));
    assert.equal(fs.existsSync(out), false, `${args.join(" ")}: nothing written`);
  }
  const ok = cli("run.js", "--dry-run", "--out", out, "--cases", "d09-package-scripts", "--formats", "xml");
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /1 planned receipt\(s\) written .*1 runs = 1 cases x 1 conditions/);
});

test("compare.js refuses an unknown, empty or held-out-only selection with exit 2, before any discovery or preparation", async (t) => {
  refused(cli("compare.js", "--case", "nope"), "unknown case");
  refused(cli("compare.js", "--case", ""), "empty case");
  refused(cli("compare.js", "--case", "h01-feature-flag"), "held-out case without --include-held-out");
  const ok = cli("compare.js", "--case", "d09-package-scripts");
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual([JSON.parse(ok.stdout).cases, JSON.parse(ok.stdout).executorRuns], [["d09-package-scripts"], 8]);
  const held = JSON.parse(cli("compare.js", "--case", "h01-feature-flag", "--include-held-out").stdout);
  assert.deepEqual(held.cases, ["h01-feature-flag"]);

  const lib = require("../eval/compile-format/lib");
  const compare = require("../eval/compile-format/compare");
  const discover = t.mock.method(lib.requireOut("codex"), "discoverCodex", async () => {});
  const prepare = t.mock.fn(), spawn = t.mock.fn();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "ab-cf-select-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  await assert.rejects(compare.main(["--live", "--case", "nope", "--out", out], { helpers: { refine: prepare, improve: prepare }, spawn }), (e) => e.exitCode === 2);
  assert.deepEqual([discover.mock.callCount(), prepare.mock.callCount(), spawn.mock.callCount(), fs.readdirSync(out)], [0, 0, 0, []]);
});

test("replay.js refuses an unknown, empty or held-out-only selection with exit 2 and replays nothing", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ab-cf-select-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manifest = path.join(root, "manifest.json");
  fs.writeFileSync(manifest, JSON.stringify({ roots: {}, cases: [
    { id: "authored", kind: "refine", draft: "Run npm test.", split: "regression" },
    { id: "held", kind: "refine", draft: "A held-out case.", split: "held-out" }] }));
  const replay = (...args) => cli("replay.js", "--manifest", manifest, "--dry-run", ...args);
  refused(replay("--case", "nope"), "unknown case");
  refused(replay("--case", ""), "empty case");
  refused(replay("--case", "held"), "held-out case without --include-held-out");
  const ok = replay("--case", "authored");
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout).rows.map((r) => [r.case, r.status]), [["authored", "dry-run"]]);
  assert.deepEqual(JSON.parse(replay("--case", "held", "--include-held-out").stdout).rows.map((r) => r.case), ["held"]);
});
