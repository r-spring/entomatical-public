const CARD_MARKER_LINE = /^(?:\*\*|__)?\[CARD:(READY|NEEDS_YOU|BLOCKED)\](?:\*\*|__)?$/i;

export type CardMarkerKind = "ready" | "needs-you";
export interface CardMarker { kind: CardMarkerKind; signal: string; }

export const CARD_COMPLETION_MARKER_NOTE =
  "Final reply last line: [CARD:READY] when fully done (no open offers/decisions), or [CARD:NEEDS_YOU] if waiting.";

/**
 * Explicit standalone completion marker on the final non-empty line of a reply:
 * `[CARD:READY]` (work complete, ready for Meta Lord Finish) or `[CARD:NEEDS_YOU]` / `[CARD:BLOCKED]`.
 * Inspected before stripping code fences so fenced examples cannot trigger a false positive.
 */
export function cardCompletionMarker(reply: string): CardMarker | undefined {
  const raw = reply.replace(/<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/gi, "").trimEnd();
  if (!raw) return undefined;
  const lines = raw.split(/\r?\n/);
  let end = lines.length - 1;
  while (end >= 0 && !lines[end].trim()) end--;
  if (end < 0) return undefined;
  const last = lines[end].trim();
  if (QUOTE_LEAD.test(last)) return undefined;
  let prev = end - 1;
  while (prev >= 0 && !lines[prev].trim()) prev--;
  if (prev >= 0 && EXAMPLE_LEAD.test(lines[prev].trim())) return undefined;
  const m = CARD_MARKER_LINE.exec(last);
  if (!m) return undefined;
  const tag = m[1].toUpperCase();
  return { kind: tag === "READY" ? "ready" : "needs-you", signal: `[CARD:${tag}]` };
}

/** Removes a trailing standalone `[CARD:...]` marker line so prose classifiers inspect the preceding sentence. */
export function stripCardMarker(reply: string): string {
  if (!cardCompletionMarker(reply)) return reply;
  const lines = reply.replace(/<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/gi, "").trimEnd().split(/\r?\n/);
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  if (lines.length && CARD_MARKER_LINE.test(lines.at(-1)!.trim())) lines.pop();
  return lines.join("\n").trimEnd();
}

function stripReplyProse(reply: string): string {
  return stripCardMarker(reply).replace(/<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/gi, "")
    .replace(/(?:^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\1[ \t]*(?=\n|$)|$)/g, "\n")
    .replace(/(?:^|\n)[ \t]*(?:#{1,5}\s*)?(?:sources|references|links)\s*:?[ \t]*\n(?:[ \t]*(?:[-*]\s+)?(?:\[[^\n]+\]\([^\n]+\)|https?:\/\/\S+)[ \t]*\n?)+\s*$/i, "")
    .replace(/(?:\s*(?:\[[^\]\n]+\]\((?:<[^>]*>|[^)\n]+)\)|【[^】\n]+】|cite[^]+))+\s*$/u, "")
    .replace(/(?:^|\n)[ \t]*(?:sources|references|links)\s*:\s*$/i, "")
    .trim();
}

const EXAMPLE_LEAD = /^(?:example|sample|quote|draft)(?:\s+\w+)?\s*:/i;
const QUOTE_LEAD = /^(?:>|["“‘`])/;

/** A possible request in the worker's final prose. The supervisor decides its scope and authority. */
export function closingQuestion(reply: string): string | undefined {
  const prose = stripReplyProse(reply);
  if (!prose) return undefined;
  const paragraphs = prose.split(/\n\s*\n/);
  let lastParagraph = paragraphs.pop()!.trim();
  if (QUOTE_LEAD.test(lastParagraph) || EXAMPLE_LEAD.test(lastParagraph) || EXAMPLE_LEAD.test(paragraphs.at(-1)?.trim() ?? "")) return undefined;
  const option = /^\s*(?:[-*]|\(?[a-z0-9]{1,2}[.)])\s+/i;
  if (option.test(lastParagraph) && paragraphs.at(-1)?.trim().endsWith("?")) lastParagraph = paragraphs.pop() + "\n" + lastParagraph;
  const lines = lastParagraph.split(/\r?\n/), firstOption = lines.findIndex((line, i) => i > 0 && option.test(line));
  const hasChoices = firstOption > 0 && lines.slice(firstOption).every(line => option.test(line));
  const end = (hasChoices ? lines.slice(0, firstOption) : lines).join(" ").trim();
  const sentences = end.split(/(?<=[.!?。！？])\s+|(?<=\))\s+(?=(?:\*\*|__)[A-Z])/u);
  const sentence = (sentences.at(-1) ?? "").replace(/^(?:\*\*|__)/, "").replace(/(?:\*\*|__)$/, "").trim();
  const direct = /^(?:do you\b|would you\b|want me to\b|(?:should|shall|may|can|could) (?:I|we|you)\b|(?:can|must|should)\b.*\bor\b|which\b|(?:what|how|when|where|who)\s+(?:is|are|do|does|would|should|did|will|can|shall)\b|is (?:it|that|this)\b|are you\b|do I\b|any (?:preference|objections?)\b)/i;
  const shortOffer = /^(?:(?:proceed|continue|go ahead)(?: with (?:the|this|that|your|my|our)\s+[^?？]+)?|want (?:the |more |a few more )?(?:details|examples|next steps|breakdown)|want (?:a|the) (?:draft|summary|walkthrough))[?？]$/i;
  const helpfulOffer = /^would it (?:help|be (?:helpful|useful)) if (?:I|we)\s+\S/i;
  const offer = /^(?:if you(?:['’]d like| want| prefer)\b.{0,90},?\s+I (?:can|could|will)\b|I (?:can|could)\b.*\bif you(?:['’]d like| want| prefer)\b|let me know (?:if|whether) you(?:['’]d like| want) me to\b)/i;
  if (!((direct.test(sentence) || helpfulOffer.test(sentence) || shortOffer.test(sentence) || hasChoices) && /[?？]$/u.test(sentence)) && !offer.test(sentence)) return undefined;
  const request = hasChoices ? [sentence, ...lines.slice(firstOption)].join("\n") : sentence;
  return request.length > 2400 ? request.slice(0, 2400) + "… [request excerpt; read the full turn]" : request;
}

const AGY_FINISH_TAIL = /(?:^|(?<=[\n.!?。！？])[ \t]*)(next steps?\s*[:—–-]\s*push(?:\s+([^?？!;\n]{1,80}?))?\s+to\s+origin\/(?:main|master)\s*[?？]\s+want\s+(?:the\s+|more\s+|any\s+|full\s+)?details?(?:\s+([^?？]{1,160}))?[?？])$/i;
const AGY_FINISH_REF_HOLD = /\b(?:or|force|delete|remove|reset|revert|publish|release|deploy|install)\b/i;
const AGY_FINISH_TAIL_HOLD = /\bor\s+(?:should|shall|would|want|do|ready|can)\b/i;
const DETAIL_NOUN = "(?:details?|breakdown|walkthrough|summary|explanation|rundown|deep[- ]dive|overview|full\\s+list|diff)";
const DETAIL_NOUN_OFFER = new RegExp(`^((?:(?:do\\s+you\\s+|did\\s+you\\s+)?want|would\\s+you\\s+(?:like|want)|need)\\s+(?:(?:the|more|any|full|a|an)\\s+)?${DETAIL_NOUN}(?:\\s+(?:on|of|about|for)\\s+([^?？!;\\n]{1,160}))?[?？])$`, "i");
const DETAIL_ANY_Q = /^(any\s+(?:other\s+)?questions?(?:\s+(?:on|about|for)\s+([^?？!;\n]{1,160}))?[?？])$/i;
const DETAIL_LET_ME_KNOW = new RegExp(`^(let\\s+me\\s+know\\s+(?:if|whether)\\s+you(?:['’]d\\s+like|\\s+want|\\s+need)\\s+(?:(?:the|more|any|full|a|an)\\s+)?${DETAIL_NOUN}(?:\\s+(?:on|of|about|for)\\s+([^?？!;\\n]{1,160}))?[.!]?)$`, "i");
const DETAIL_VERB_OFFER = new RegExp(`^((?:(?:do\\s+you\\s+|did\\s+you\\s+)?want\\s+me\\s+to|would\\s+you\\s+(?:like|want)\\s+me\\s+to|(?:should|shall|can|could)\\s+i)\\s+(?:explain|walk(?:\\s+you)?\\s+through|break\\s+down|elaborate\\s+on|expand\\s+on|summarize|list|show(?:\\s+you)?\\s+(?:(?:the|more|full|a)\\s+)?${DETAIL_NOUN})(?:\\s+([^?？!;\\n]{1,160}))?[?？])$`, "i");
const DETAIL_TAIL_HOLD = /\bor\s+(?:should|shall|would|want|do|ready|can|may|let|cut|publish|release|deploy|push|merge|commit|start|run|fix|edit|write|update|create|implement|revert|reset|delete|remove|install|proceed|continue|keep|leave|open|send|post|apply|wire)\b|\b(?:and|then)\s+(?:should|shall|would|want|ready|can)\b/i;
const DETAIL_VERB_TAIL_HOLD = /\b(?:and|then|before|after)\s+(?:also\s+)?(?:cut|publish|release|deploy|push|merge|commit|start|run|fix|edit|write|update|create|add|change|implement|refactor|revert|reset|delete|remove|install|proceed|continue|open|send|post|file|submit|apply|wire|test|build)\b|\b(?:into|to)\s+(?:a\s+file|disk|obsidian|asana|github|email)\b|\bin\s+\S+\.(?:md|txt|json|ya?ml|ts|js)\b/i;
const AGY_LANDED_REF_CODE = /^(?:[0-9a-f]{7,40}|(?:origin\/)?(?:main|master|task\/[a-z0-9._-]+))$/i;
const AGY_LANDED_PUSHED = /\bpushed\b[^.\n?!;]{0,80}\borigin\/(?:main|master)\b(?![^.\n?!;]*[?？])|\borigin\/(?:main|master)\b[^.\n?!;]{0,40}\b(?:updated|pushed)\b(?![^.\n?!;]*[?？])/i;
const AGY_LANDED_DELIVERED = /\b(?:committed|merged|fast-forward(?:ed)?)\b/i;
const DETAIL_BODY_HOLD = /\b(?:unpushed|(?:not|never|did\s+not|didn['’]t|could\s+not|couldn['’]t|unable\s+to|failed\s+to|without|before|left|leave|hold(?:ing)?|held|waiting\s+to|ready\s+to|want\s+me\s+to|shall\s+i|should\s+i)\s+(?:yet\s+)?push(?:ed|ing)?|if\s+you(?:['’]d)?\s+(?:want|like|prefer)[^.\n]{0,40}\bpushed|(?:could\s+not|couldn['’]t|unable\s+to|failed\s+to|did\s+not|didn['’]t|not\s+(?:yet\s+)?|never)\s+(?:fast-forward(?:ed|ing)?|commit(?:ted|ting)?|merg(?:e|ed|ing)|finish(?:ed|ing)?)|(?:not\s+yet\s+committed|uncommitted\s+(?:changes|files)|merge\s+conflict|tests?\s+fail(?:ed|ing)|build\s+fail(?:ed|ing)|blocked\s+(?:by|on))\b)/i;
const DETAIL_BODY_GATE = /^(?:confirm\b|reply\b|choose\b|pick\b|next(?:\s+step)?\s*:|blocked\s*:|action\s+(?:needed|required)\s*:|decisions?\s*:|waiting\s+(?:for|on)\s+you\b|what\s+you\s+(?:must|need\s+to)\s+do\s*:)/i;

export type AgyFinishSignalKind = "push-ready" | "already-landed";
export interface AgyFinishMatch { kind: AgyFinishSignalKind; signal: string; }
export interface DetailEndState { signal: string; claimsLanded: boolean; }

const cleanLine = (line: string) => line.replace(/^[ \t]*[-*][ \t]+/, "").replace(/\*\*|__|`/g, "").replace(/[ \t]+/g, " ").trim();
const cleanParagraph = (s: string) => s.split(/\r?\n/).map(cleanLine).filter(Boolean).join("\n");

function matchDetailOffer(raw: string): string | undefined {
  if (!raw.trim() || raw.includes("\n")) return undefined;
  const line = cleanLine(raw);
  for (const re of [DETAIL_NOUN_OFFER, DETAIL_ANY_Q, DETAIL_LET_ME_KNOW]) {
    const m = re.exec(line);
    if (m) return m[2] && DETAIL_TAIL_HOLD.test(m[2]) ? undefined : m[1].replace(/\s+/g, " ").trim();
  }
  const vm = DETAIL_VERB_OFFER.exec(line);
  if (vm) return vm[2] && (DETAIL_TAIL_HOLD.test(vm[2]) || DETAIL_VERB_TAIL_HOLD.test(vm[2])) ? undefined : vm[1].replace(/\s+/g, " ").trim();
  return undefined;
}

/** True when a closing question only offers optional read-only detail/explanation, not remaining work or a decision. */
export function isDetailOnlyQuestion(question: string | undefined): boolean {
  return !!question && !!matchDetailOffer(question);
}

/**
 * Provider-agnostic end-state detector (Gate 1 + Gate 2):
 * - Gate 1: closing sentence is a read-only detail/explanation offer with no action clause.
 * - Gate 2: reply body above it has no open questions, blocker/action headers, or hold/failure cues.
 * Board pairs this with Gate 3 (git worktree + branchBase/landed ground truth).
 */
export function detailOnlyEndState(reply: string): DetailEndState | undefined {
  const prose = stripReplyProse(reply);
  if (!prose) return undefined;
  return matchDetailEndStateParagraphs(prose.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean));
}

function matchDetailEndStateParagraphs(paragraphs: readonly string[]): DetailEndState | undefined {
  if (!paragraphs.length) return undefined;
  const last = paragraphs.at(-1)!;
  if (QUOTE_LEAD.test(last) || EXAMPLE_LEAD.test(last) || EXAMPLE_LEAD.test(paragraphs.at(-2)?.trim() ?? "")) return undefined;
  let detailRaw = cleanParagraph(last), bodyParts = paragraphs.slice(0, -1);
  if (detailRaw.includes("\n")) {
    const rawLines = last.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const tailLine = rawLines.at(-1) ?? "";
    if (rawLines.length < 2 || QUOTE_LEAD.test(tailLine) || EXAMPLE_LEAD.test(tailLine) || EXAMPLE_LEAD.test(rawLines.at(-2) ?? "")) return undefined;
    detailRaw = cleanLine(tailLine);
    bodyParts = [...bodyParts, rawLines.slice(0, -1).join("\n")];
  }
  let signal = matchDetailOffer(detailRaw);
  if (!signal) {
    const sentences = detailRaw.split(/(?<=[.!?。！？])\s+/u).map((s) => s.trim()).filter(Boolean);
    if (sentences.length < 2) return undefined;
    signal = matchDetailOffer(sentences.at(-1)!);
    if (!signal) return undefined;
    bodyParts = [...bodyParts, sentences.slice(0, -1).join(" ")];
  }
  if (!bodyParts.length) return undefined;
  const cleanBody = bodyParts.join("\n\n")
    .split(/\r?\n/)
    .filter((line) => !/^[ \t]*>/.test(line))
    .map((line) => line
      .replace(/`([^`\n]+)`/g, (_, inner: string) => (AGY_LANDED_REF_CODE.test(inner.trim()) ? inner.trim() : " "))
      .replace(/["“][^"”\n]{0,240}["”]/g, " ")
      .replace(/\*\*|__/g, "")
      .replace(/^[ \t]*[-*][ \t]+/, "")
      .replace(/[ \t]+/g, " ")
      .trim())
    .filter(Boolean);
  if (!cleanBody.length) return undefined;
  if (cleanBody.some((line) => DETAIL_BODY_GATE.test(line) || /[?？](?:\s|$)/u.test(line))) return undefined;
  const bodyText = cleanBody.join("\n");
  if (DETAIL_BODY_HOLD.test(bodyText)) return undefined;
  const claimsLanded = AGY_LANDED_PUSHED.test(bodyText) && AGY_LANDED_DELIVERED.test(bodyText);
  return { signal, claimsLanded };
}

function agyLandedFinishMatch(paragraphs: readonly string[]): AgyFinishMatch | undefined {
  const m = matchDetailEndStateParagraphs(paragraphs);
  return m?.claimsLanded ? { kind: "already-landed", signal: m.signal } : undefined;
}

/**
 * Antigravity completion sign-off for Meta Lord auto-Finish:
 * - "push-ready": ends with `Next step: Push <ref> to origin/main? Want the detail ...?`
 * - "already-landed": body reports already pushed to `origin/main` (+ committed/merged/fast-forwarded)
 *   and closes solely with a detail-only `Want the detail ...?` offer (Board verifies git state before Finish).
 */
export function agyFinishMatch(reply: string): AgyFinishMatch | undefined {
  const prose = stripReplyProse(reply);
  if (!prose) return undefined;
  const paragraphs = prose.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const last = paragraphs.at(-1);
  if (!last) return undefined;
  if (QUOTE_LEAD.test(last) || EXAMPLE_LEAD.test(last) || EXAMPLE_LEAD.test(paragraphs.at(-2)?.trim() ?? "")) return undefined;
  let candidate = cleanParagraph(last);
  if (/^want\s+(?:the\s+|more\s+|any\s+|full\s+)?details?\b/i.test(candidate) && paragraphs.length > 1) {
    const prev = paragraphs.at(-2)!;
    if (!QUOTE_LEAD.test(prev) && !EXAMPLE_LEAD.test(prev) && !EXAMPLE_LEAD.test(paragraphs.at(-3)?.trim() ?? "")) {
      candidate = `${cleanParagraph(prev)}\n${candidate}`;
    }
  }
  const m = AGY_FINISH_TAIL.exec(candidate);
  if (m) {
    if (m[2] && AGY_FINISH_REF_HOLD.test(m[2])) return undefined;
    if (m[3] && AGY_FINISH_TAIL_HOLD.test(m[3])) return undefined;
    return { kind: "push-ready", signal: m[1].replace(/\s+/g, " ").trim() };
  }
  return agyLandedFinishMatch(paragraphs);
}

/**
 * Antigravity completion sign-off ("Next step: Push <ref> to origin/main? Want the detail ...?"
 * or already-pushed delivery summary ending with a detail-only "Want the detail ...?").
 */
export function agyFinishSignal(reply: string): string | undefined {
  return agyFinishMatch(reply)?.signal;
}

export const CLOSING_QUESTION_NOTICE = "[Meta Lord Watch] Closing question";
export function meaningfulContinuation(text: string, question?: string): boolean {
  const choice = text.trim();
  if (!/^(?:[a-z]|\d+)$/i.test(choice)) return /[\p{L}\p{N}].*[\p{L}\p{N}]/us.test(choice);
  if (!question) return false;
  const options = new Set<string>();
  for (const row of question.matchAll(/^\s*(?:[-*]\s+)?(?:\*\*)?\(?([a-z]|\d+)[.)]\s*(?:\*\*)?\s*\S/gim)) options.add(row[1].toLowerCase());
  for (const named of question.matchAll(/\b(?:option|choice)\s+([a-z]|\d+)\b/gi)) options.add(named[1].toLowerCase());
  for (const alt of question.matchAll(/\b(?:[a-z]|\d+)(?:\s*,\s*(?:[a-z]|\d+))*\s*(?:\/|,?\s*\bor\s+(?:option\s+)?)\s*(?:[a-z]|\d+)\b/gi)) {
    for (const name of alt[0].match(/\b(?:[a-z]|\d+)\b/gi) ?? []) options.add(name.toLowerCase());
  }
  return options.has(choice.toLowerCase());
}
export const watchPriority = (key: string, text: string) =>
  key === "metalord-policy" || key.startsWith("message:") ? 2 : key.startsWith("metalord:") && text.startsWith(CLOSING_QUESTION_NOTICE) ? 1 : 0;
