/**
 * How a finished card ended (outcomeOf: the run record and tools/prompt-outcomes.js) and what a helper receipt measured
 * (helperReceiptCost: eval/compile-format/compare.js). The card's efficiency line (F77) and the call ledger it folded were removed
 * on 4 December 2026 with the rest of the token counting.
 */

/** Some legacy helpers have only a final usage record. Newer receipts contain every retry, including attempts with unknown usage. */
export function helperReceiptCost(receipt?: { attempts?: { usage?: unknown }[]; usage?: unknown }) {
  const attempts = receipt?.attempts?.length ? receipt.attempts : [receipt];
  let measured = 0, knownTokens = 0;
  for (const attempt of attempts) {
    const raw = attempt?.usage as { usage?: unknown } | undefined;
    const u = (raw?.usage ?? raw) as Record<string, unknown> | undefined;
    const counts = [u?.input_tokens, u?.output_tokens, u?.cache_creation_input_tokens ?? 0, u?.cache_read_input_tokens ?? 0];
    if (!counts.every((n): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0)) continue;
    measured++;
    knownTokens += counts.reduce((a, b) => a + b, 0);
  }
  return { attempts: attempts.length, measured, knownTokens };
}

/** How a finished card ended: its work landed and was checked, it was thrown away or its checks errored, or nobody checked it. */
export type Outcome = "passed" | "failed" | "unverified";
export interface OutcomeCard { status: string; ended?: boolean; discarded?: boolean; checks?: { status: string }; doneReview?: { verdict?: string } }

/**
 * A card's outcome, or undefined when it is not an attempt (not Done, or a found session that only closed). The order matters: a
 * discard is failed even when its checks passed, since its work never landed (F72).
 */
export function outcomeOf(card: OutcomeCard): Outcome | undefined {
  if (card.status !== "done" || card.ended) return undefined;
  if (card.discarded || card.checks?.status === "error") return "failed";
  if (card.checks?.status === "complete") return "passed";
  if (card.doneReview?.verdict === "done") return "passed";
  return "unverified";
}

// Model efficiency (F93 and F106), the board's table of Done cards by main model with tokens per passed task, and `ledger.js
// compare --board` were removed on 26 November 2026 (card a15151): the numbers showed which work each model was given, not how
// efficient it was (docs/reviews/2026-11-26-model-efficiency.md). outcomeOf stays for the run record and tools/prompt-outcomes.js.
