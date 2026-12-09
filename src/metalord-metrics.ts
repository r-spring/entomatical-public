import type { MetaLordLogEntry } from "./metalord";

/** Summarize the entries shown in the Report. Older logs predate delivery acknowledgements. */
export function summarizeMetaLordLog(entries: readonly MetaLordLogEntry[], cards: readonly { id: string; status: string }[]) {
  let acknowledged = 0;
  let closingQuestionsAnswered = 0;
  let duplicatesSuppressed = 0;
  let ready = 0;
  let needsHuman = 0;
  let providerBlocked = 0;
  let councils = 0;
  let seatsRequested = 0;
  let allCouncilSizesKnown = true;
  const finished = new Set(entries.filter((entry) => entry.event === "finish-completed" ||
    (entry.kind === "action" && /^Finished card in \d+s\b/.test(entry.summary))).map((entry) => entry.cardId));
  let councilSeatsForFinishedCards: number | null = 0;
  const resumeLatencies: number[] = [];
  for (const entry of entries) {
    if (entry.event === "delivery-acknowledged") {
      acknowledged++;
      if (entry.question) {
        closingQuestionsAnswered++;
        const elapsed = Date.parse(entry.at) - Date.parse(entry.questionAt ?? "");
        if (Number.isFinite(elapsed) && elapsed >= 0) resumeLatencies.push(elapsed);
      }
    } else if (entry.event === "duplicate-suppressed") {
      duplicatesSuppressed++;
    }
    if (entry.kind === "park") {
      switch (entry.parkReason) {
        case "ready": ready++; break;
        case "needs-human": needsHuman++; break;
        case "provider-blocked": providerBlocked++; break;
      }
    }
    // A council whose seats all failed has kind "error" and still carries its council result.
    if (entry.kind === "elrond" || entry.elrond) {
      councils++;
      if (typeof entry.seatsRequested === "number" && Number.isInteger(entry.seatsRequested) && entry.seatsRequested > 0) {
        seatsRequested += entry.seatsRequested;
        if (finished.has(entry.cardId) && councilSeatsForFinishedCards !== null) councilSeatsForFinishedCards += entry.seatsRequested;
      } else {
        allCouncilSizesKnown = false;
        if (finished.has(entry.cardId)) councilSeatsForFinishedCards = null;
      }
    }
  }
  resumeLatencies.sort((a, b) => a - b);
  const mid = Math.floor(resumeLatencies.length / 2);
  const medianQuestionToResumeMs = !resumeLatencies.length ? null : resumeLatencies.length % 2
    ? resumeLatencies[mid] : (resumeLatencies[mid - 1] + resumeLatencies[mid]) / 2;
  return {
    entries: entries.length, closingQuestionsAnswered, acknowledged, duplicatesSuppressed,
    ready, needsHuman, providerBlocked, councils,
    finishedCards: finished.size,
    finishedCardsOpenNow: cards.filter((card) => finished.has(card.id) && card.status !== "done").length,
    councilSeatsForFinishedCards,
    councilSeatsRequested: allCouncilSizesKnown ? seatsRequested : null,
    medianQuestionToResumeMs,
  };
}
