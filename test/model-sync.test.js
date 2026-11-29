// Sync models (22 November 2026): a Claude sync takes the newest listed id of each family; dated API ids drop their date.
const test = require("node:test");
const assert = require("node:assert/strict");
const m = require("../out/models.js");

test("setClaudeModelIds keeps the newest listed id per family and leaves unlisted families alone", () => {
  const before = { ...m.CLAUDE_MODEL_IDS };
  try {
    const ids = m.setClaudeModelIds(["claude-opus-5-5", "claude-opus-5-6", "claude-sonnet-5-6-20261101", "gpt-4"]);
    assert.equal(ids.opus, "claude-opus-5-6");
    assert.equal(ids.sonnet, "claude-sonnet-5-6");
    assert.equal(ids.haiku, before.haiku);
    assert.equal(m.claudeModelId("opus"), "claude-opus-5-6");
  } finally { Object.assign(m.CLAUDE_MODEL_IDS, before); }
});

// Since 28 November 2026 a Claude sync asks the claude binary (src/claude-models.ts), never the Anthropic API.
test("a Claude sync lists every model the binary lists: each short name on its newest id, then the other ids, and keeps the ids", async () => {
  const Module = require("node:module"), load = Module._load;
  Module._load = function (request, ...rest) {
    return request === "vscode" ? {} : request === "./accounts" ? { claudeModelFolders: () => ["", "/other"], externalProviderAccounts: () => [] } : load.call(this, request, ...rest);
  };
  const { syncModels } = require("../out/model-sync.js");
  Module._load = load;
  const { claudeModelSource } = require("../out/claude-models.js");
  const before = { ...m.CLAUDE_MODEL_IDS }, ask = claudeModelSource.ask, asked = [], saved = {};
  const model = (id, label) => ({ id, label, efforts: ["low", "high"] });
  claudeModelSource.ask = async (dir) => { asked.push(dir); return [model("claude-opus-5-5", "Opus 5.5"), model("claude-fable-5-2", "Fable 5.2"), model("claude-opus-4-8", "Opus 4.8")]; };
  try {
    const lines = await syncModels("claude", { update: async (key, value) => { saved[key] = value; } });
    assert.deepEqual(asked, [""], "the IDE's own folder answered first");
    assert.deepEqual(lines, ["opus → claude-opus-5-5", "sonnet → claude-sonnet-5-5", "haiku → claude-haiku-5-5", "fable → claude-fable-5-2", "claude-opus-4-8"]);
    assert.equal(saved.claudeModelIds.opus, "claude-opus-5-5");
    assert.deepEqual(m.claudeListedModels().map((x) => x.id), ["claude-opus-5-5", "claude-fable-5-2", "claude-opus-4-8"]);
    claudeModelSource.ask = async (dir) => { throw new Error(`${dir || "~/.claude"} did not answer`); };
    await assert.rejects(syncModels("claude", { update: async () => assert.fail("nothing is kept") }), /\/other did not answer/);
  } finally { claudeModelSource.ask = ask; m.setClaudeListed([]); Object.assign(m.CLAUDE_MODEL_IDS, before); }
});
