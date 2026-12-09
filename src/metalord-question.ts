/** A possible request in the worker's final prose. The supervisor decides its scope and authority. */
export function closingQuestion(reply: string): string | undefined {
  // Provider citation blocks and standalone source links often follow the actual last sentence.
  const prose = reply.replace(/<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/gi, "")
    .replace(/(?:^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\1[ \t]*(?=\n|$)|$)/g, "\n")
    .replace(/(?:^|\n)[ \t]*(?:#{1,5}\s*)?(?:sources|references|links)\s*:?[ \t]*\n(?:[ \t]*(?:[-*]\s+)?(?:\[[^\n]+\]\([^\n]+\)|https?:\/\/\S+)[ \t]*\n?)+\s*$/i, "")
    .replace(/(?:\s*(?:\[[^\]\n]+\]\((?:<[^>]*>|[^)\n]+)\)|【[^】\n]+】|cite[^]+))+\s*$/u, "")
    .replace(/(?:^|\n)[ \t]*(?:sources|references|links)\s*:\s*$/i, "")
    .trim();
  if (!prose) return undefined;
  const paragraphs = prose.split(/\n\s*\n/);
  let lastParagraph = paragraphs.pop()!.trim();
  const example = /^(?:example|sample|quote|draft)(?:\s+\w+)?\s*:/i;
  if (/^(?:>|["“‘`])/.test(lastParagraph) || example.test(lastParagraph) || example.test(paragraphs.at(-1)?.trim() ?? "")) return undefined;
  // Numbered choices can follow a question. Keep their wording so a decision isn't mistaken for a yes/no offer.
  const option = /^\s*(?:[-*]|\(?[a-z0-9]{1,2}[.)])\s+/i;
  if (option.test(lastParagraph) && paragraphs.at(-1)?.trim().endsWith("?")) lastParagraph = paragraphs.pop() + "\n" + lastParagraph;
  const lines = lastParagraph.split(/\r?\n/);
  const firstOption = lines.findIndex((line, i) => i > 0 && option.test(line));
  const hasChoices = firstOption > 0 && lines.slice(firstOption).every(line => option.test(line));
  const end = (hasChoices ? lines.slice(0, firstOption) : lines).join(" ").trim();
  // A final bold question often starts immediately after a source link without a period.
  const sentences = end.split(/(?<=[.!?。！？])\s+|(?<=\))\s+(?=(?:\*\*|__)[A-Z])/u);
  const sentence = (sentences.at(-1) ?? "").replace(/^(?:\*\*|__)/, "").replace(/(?:\*\*|__)$/, "").trim();
  // A question mark by itself is weak evidence (code, rhetorical questions and quoted examples are common).
  const direct = /^(?:do you\b|would you\b|want me to\b|(?:should|shall|may|can|could) (?:I|we|you)\b|(?:can|must|should)\b.*\bor\b|which\b|(?:what|how|when|where|who)\s+(?:is|are|do|does|would|should|did|will|can|shall)\b|is (?:it|that|this)\b|are you\b|do I\b|any (?:preference|objections?)\b)/i;
  const shortOffer = /^(?:(?:proceed|continue|go ahead)(?: with (?:the|this|that|your|my|our)\s+[^?？]+)?|want (?:the |more |a few more )?(?:details|examples|next steps|breakdown)|want (?:a|the) (?:draft|summary|walkthrough))[?？]$/i;
  const helpfulOffer = /^would it (?:help|be (?:helpful|useful)) if (?:I|we)\s+\S/i;
  const offer = /^(?:if you(?:['’]d like| want| prefer)\b.{0,90},?\s+I (?:can|could|will)\b|I (?:can|could)\b.*\bif you(?:['’]d like| want| prefer)\b|let me know (?:if|whether) you(?:['’]d like| want) me to\b)/i;
  if (!((direct.test(sentence) || helpfulOffer.test(sentence) || shortOffer.test(sentence) || hasChoices) && /[?？]$/u.test(sentence)) && !offer.test(sentence)) return undefined;
  const request = hasChoices ? [sentence, ...lines.slice(firstOption)].join("\n") : sentence;
  return request.length > 2400 ? request.slice(0, 2400) + "… [request excerpt; read the full turn]" : request;
}

/** Stable across host reloads. Human messages keep first place in the shared inbox. */
export const CLOSING_QUESTION_NOTICE = "[Meta Lord Watch] Closing question";
/** A single letter or number is only a usable answer when this worker actually offered that choice. */
export function meaningfulContinuation(text: string, question?: string): boolean {
  const choice = text.trim();
  if (!/^(?:[a-z]|\d+)$/i.test(choice)) return /[\p{L}\p{N}].*[\p{L}\p{N}]/us.test(choice);
  if (!question) return false;
  const options = new Set<string>();
  for (const row of question.matchAll(/^\s*(?:[-*]\s+)?(?:\*\*)?\(?([a-z]|\d+)[.)]\s*(?:\*\*)?\s*\S/gim)) options.add(row[1].toLowerCase());
  for (const named of question.matchAll(/\b(?:option|choice)\s+([a-z]|\d+)\b/gi)) options.add(named[1].toLowerCase());
  for (const alternatives of question.matchAll(/\b(?:[a-z]|\d+)(?:\s*,\s*(?:[a-z]|\d+))*\s*(?:\/|,?\s*\bor\s+(?:option\s+)?)\s*(?:[a-z]|\d+)\b/gi)) {
    for (const name of alternatives[0].match(/\b(?:[a-z]|\d+)\b/gi) ?? []) options.add(name.toLowerCase());
  }
  return options.has(choice.toLowerCase());
}
export function watchPriority(key: string, text: string): number {
  if (key === "metalord-policy" || key.startsWith("message:")) return 2;
  return key.startsWith("metalord:") && text.startsWith(CLOSING_QUESTION_NOTICE) ? 1 : 0;
}
