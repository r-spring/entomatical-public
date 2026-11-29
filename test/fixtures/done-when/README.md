# Done when fixtures

Saved helper responses for the Done when that Refine draft and Improve prompt propose in their own call (plan "Redesign Done when", step 1). `test/extension-refine.test.js` feeds them through the real `generateText` and `compileDraft`, replacing only the provider call.

Each file's `source` field says how its `response` was made:

- **Real call:** the provider's structured output from a real call on 27 November 2026 (Claude Fable 5.2 at max effort, the current helper policy), copied from the helper folder's `text.result.json`.
- **Authored:** written by hand to exercise a safeguard the real calls did not reach.

`checks.json` is a copy of `workflows/checks.json` as it was for those calls, so the tests do not change when the catalogue does.
