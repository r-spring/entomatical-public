// Every model menu lists every model the claude binary lists (28 November 2026). Claude Code answers the control protocol's
// `initialize` request with its picker's list (src/claude-models.ts); models.ts turns it into the menus' choices and what a card stores.
// Fixture: the 14 rows Claude Code 2.1.332 answered on 28 November 2026. Fixtures only: no real CLI, no model call.
const test = require("node:test");
const assert = require("node:assert/strict");
const m = require("../out/models.js");
const { claudeModelSource, discoverClaudeModels } = require("../out/claude-models.js");

const ALL = ["low", "medium", "high", "xhigh", "max"], FOUR = ["low", "medium", "high", "max"];
const row = (value, resolvedModel, displayName, efforts) => ({ value, resolvedModel, displayName, ...(efforts ? { supportedEffortLevels: efforts } : {}) });
const ROWS = [
  row("default", "claude-opus-5-5", "Default (recommended)", ALL), row("opus", "claude-opus-5-5", "Opus 5.5", ALL),
  row("fable", "claude-fable-5-2", "Fable 5.2", ALL), row("sonnet", "claude-sonnet-5-5", "Sonnet 5.5", ALL), row("haiku", "claude-haiku-5-5", "Haiku 5.5", ALL),
  row("claude-fable-5-1", "claude-fable-5-1", "Fable 5.1", ALL), row("claude-haiku-4-5-20251001", "claude-haiku-4-5-20251001", "Haiku 4.5"),
  row("claude-sonnet-5", "claude-sonnet-5", "Sonnet 5", ALL), row("claude-opus-5", "claude-opus-5", "Opus 5", ALL), row("claude-fable-5", "claude-fable-5", "Fable 5", ALL),
  row("claude-opus-4-8", "claude-opus-4-8", "Opus 4.8", ALL), row("claude-opus-4-7", "claude-opus-4-7", "Opus 4.7", ALL),
  row("claude-opus-4-6", "claude-opus-4-6", "Opus 4.6", FOUR), row("claude-sonnet-4-6", "claude-sonnet-4-6", "Sonnet 4.6", FOUR),
];
const OLDER = ["claude-fable-5-1", "claude-haiku-4-5-20251001", "claude-sonnet-5", "claude-opus-5", "claude-fable-5", "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6", "claude-sonnet-4-6"];
const listed = (fn) => { m.setClaudeListed(m.parseClaudeModels(ROWS)); try { fn(); } finally { m.setClaudeListed([]); } };

test("parseClaudeModels: the 14 rows are 13 exact ids in Claude Code's order, no default entry, its own labels and efforts", () => {
  const models = m.parseClaudeModels(ROWS);
  assert.deepEqual(models.map((x) => x.id), ["claude-opus-5-5", "claude-fable-5-2", "claude-sonnet-5-5", "claude-haiku-5-5", ...OLDER]);
  assert.equal(models.length, 13);
  assert.ok(!models.some((x) => x.id === "default" || x.label.startsWith("Default")), "the default alias is no model of its own");
  assert.deepEqual(models.map((x) => x.label), ["Opus 5.5", "Fable 5.2", "Sonnet 5.5", "Haiku 5.5", "Fable 5.1", "Haiku 4.5", "Sonnet 5", "Opus 5", "Fable 5", "Opus 4.8", "Opus 4.7", "Opus 4.6", "Sonnet 4.6"]);
  assert.deepEqual(models.find((x) => x.id === "claude-haiku-4-5-20251001").efforts, [], "Haiku 4.5 lists no effort levels");
  assert.deepEqual(models.find((x) => x.id === "claude-opus-4-6").efforts, FOUR);
  assert.deepEqual(models.find((x) => x.id === "claude-opus-5-5").efforts, ALL);
  assert.deepEqual(m.parseClaudeModels(undefined), []);
  assert.deepEqual(m.parseClaudeModels([null, "x", { value: "default" }, { value: "opus" }]), [], "no exact id: nothing listed");
});

test("claudeChoices: the four short names before the binary answers; then the four on their current ids, then the nine older ids", () => {
  const four = m.CLAUDE_FAMILIES.map((f) => ({ value: f, id: m.CLAUDE_MODEL_IDS[f], label: m.modelLabel("claude", m.CLAUDE_MODEL_IDS[f]), efforts: m.CLAUDE_EFFORTS }));
  assert.deepEqual(m.claudeChoices(), four);
  assert.deepEqual(m.claudeChoices().map((c) => c.label), ["Opus 5.5", "Sonnet 5.5", "Haiku 5.5", "Fable 5.2"]);
  assert.equal(m.claudeModelOk("claude-opus-4-8"), false, "an older id is not a choice before the binary lists it");
  listed(() => {
    const choices = m.claudeChoices();
    assert.deepEqual(choices.slice(0, 4).map((c) => [c.value, c.id]), m.CLAUDE_FAMILIES.map((f) => [f, m.CLAUDE_MODEL_IDS[f]]));
    assert.deepEqual(choices.slice(4).map((c) => [c.value, c.id]), OLDER.map((id) => [id, id]));
    assert.equal(choices.length, 13);
    assert.equal(choices.find((c) => c.value === "claude-haiku-4-5-20251001").label, "Haiku 4.5");
    assert.deepEqual(choices.find((c) => c.value === "claude-haiku-4-5-20251001").efforts, []);
    assert.equal(m.claudeModelOk("claude-opus-4-8"), true);
    assert.equal(m.claudeModelOk("claude-opus-5-4"), false, "an id the binary does not list");
    assert.equal(m.claudeLabel("claude-opus-4-8"), "Opus 4.8");
    assert.equal(m.claudeLabel("fable"), "Fable 5.2");
  });
  assert.deepEqual(m.claudeChoices(), four, "reset: the four again");
});

test("claudeName: a current id is its family, a listed older id stays, a dated spelling becomes the listed one, an unlisted id its family", () => {
  assert.equal(m.claudeName("claude-opus-4-8"), "opus", "unlisted: the family");
  listed(() => {
    assert.equal(m.claudeName("claude-opus-5-5"), "opus");
    assert.equal(m.claudeName("claude-fable-5-2"), "fable");
    assert.equal(m.claudeName("claude-opus-4-8"), "claude-opus-4-8");
    assert.equal(m.claudeName("claude-haiku-4-5"), "claude-haiku-4-5-20251001", "the undated id names the listed dated one");
    assert.equal(m.claudeName("claude-opus-5-4"), "opus");
    assert.equal(m.claudeName("sonnet"), "sonnet");
    assert.equal(m.claudeName("gpt-6.1-sol"), "gpt-6.1-sol", "not a Claude id: as it is");
    assert.equal(m.resolveModel("claude", "claude-opus-4-8", []), "claude-opus-4-8", "a listed exact id runs as it is");
    assert.equal(m.resolveModel("claude", "claude-opus-5-4", []), "claude-opus-5-5", "an unlisted one runs its family's current id");
  });
  assert.equal(m.modelLabel("claude", "claude-haiku-4-5-20251001"), "Haiku 4.5", "the release date is not part of the version");
});

test("discoverClaudeModels asks the folders in turn and keeps the first answer; when all fail it throws and the earlier list stays", async () => {
  const ask = claudeModelSource.ask, asked = [];
  try {
    claudeModelSource.ask = async (dir) => { asked.push(dir); if (dir === "a") throw new Error("a failed"); return m.parseClaudeModels(ROWS); };
    const got = await discoverClaudeModels(["a", "b", "c"]);
    assert.deepEqual(asked, ["a", "b"], "stops at the first folder that answers");
    assert.equal(got.length, 13);
    assert.deepEqual(m.claudeListedModels(), got);
    asked.length = 0;
    claudeModelSource.ask = async (dir) => { asked.push(dir); throw new Error(`${dir} failed`); };
    await assert.rejects(discoverClaudeModels(["x", "y"]), /y failed/, "the last folder's error");
    assert.deepEqual(asked, ["x", "y"]);
    assert.deepEqual(m.claudeListedModels(), got, "a failed ask keeps the earlier list");
    await assert.rejects(discoverClaudeModels([]), /No Claude account folder to ask/);
  } finally { claudeModelSource.ask = ask; m.setClaudeListed([]); }
});
