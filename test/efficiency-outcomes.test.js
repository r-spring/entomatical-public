// A finished card's outcome (plan f56b1d step 1): outcomeOf, which the run record and tools/prompt-outcomes.js use. Fake cards only.
// Model efficiency's outcome fields (modelEfficiency, F93 and F106) were removed on 26 November 2026, and their tests with them.
const test = require("node:test");
const assert = require("node:assert/strict");
const { outcomeOf } = require("../out/efficiency.js");

test("outcomeOf: each rule, in order", () => {
  assert.equal(outcomeOf({ status: "review" }), undefined);
  assert.equal(outcomeOf({ status: "review", checks: { status: "complete" } }), undefined);
  assert.equal(outcomeOf({ status: "done", ended: true, checks: { status: "complete" } }), undefined);
  assert.equal(outcomeOf({ status: "done", ended: true, discarded: true }), undefined);
  assert.equal(outcomeOf({ status: "done", discarded: true }), "failed");
  assert.equal(outcomeOf({ status: "done", discarded: true, checks: { status: "complete" } }), "failed"); // discard beats passed checks
  assert.equal(outcomeOf({ status: "done", discarded: true, doneReview: { verdict: "done" } }), "failed");
  assert.equal(outcomeOf({ status: "done", checks: { status: "error" } }), "failed");
  assert.equal(outcomeOf({ status: "done", checks: { status: "error" }, doneReview: { verdict: "done" } }), "failed"); // errored checks beat the review
  assert.equal(outcomeOf({ status: "done", checks: { status: "complete" } }), "passed");
  assert.equal(outcomeOf({ status: "done", checks: { status: "running" }, doneReview: { verdict: "done" } }), "passed");
  assert.equal(outcomeOf({ status: "done", doneReview: { verdict: "done" } }), "passed");
  assert.equal(outcomeOf({ status: "done", doneReview: { verdict: "not done" } }), "unverified");
  assert.equal(outcomeOf({ status: "done", checks: { status: "running" } }), "unverified");
  assert.equal(outcomeOf({ status: "done" }), "unverified");
});

test("modelEfficiency is gone with the board's Model efficiency", () => {
  assert.equal(require("../out/efficiency.js").modelEfficiency, undefined);
});
