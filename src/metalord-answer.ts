import { isDetailOnlyQuestion } from "./metalord-question";

export type IdleHold = "plan" | "remove" | "outside" | "install" | "spend" | "detail";
export type IdleDecision = { answer: string } | { leave: string; hold?: IdleHold };

const OFFERS: RegExp[] = [
  /^(?:would you like|do you want|did you want|would you want|want)\s+(?:me|us)\s+to\s+(.+)$/i,
  /^(?:shall|should|can|could|may)\s+(?:i|we)\s+(.+)$/i,
  /^if you(?:['’]d like| want| prefer),?\s+(?:i|we)\s+(?:can|could|will)\s+(.+)$/i,
  /^(?:i|we)\s+(?:can|could)\s+(.+?),?\s+if you(?:['’]d like| want| prefer)(?:\s+me(?:\s+to)?)?$/i,
  /^let me know (?:if|whether) you(?:['’]d like| want) me to\s+(.+)$/i,
  /^((?:proceed|continue|go ahead)(?:\s+with\s+.+)?)$/i,
];

const HOLDS: [RegExp, string, IdleHold][] = [
  // the user, 15 December 2026: "Meta Lord can not tell cards to proceed with running plans" (it said yes to "Want me to start that 7-step
  // account ledger plan now?", and the card ran it). The board also refuses run-plan from such a turn: metaLordTurnRefusal below.
  [/\b(?:run-plan|(?:run|start|launch|kick|begin|execut|approv|proceed|go ahead|resum|continu)\w*\b.*?\b(?:plans?|workflows?)\b)/i, "it starts a plan, which only you can approve", "plan"],
  [/\b(?:delet\w*|remov\w*|eras(?:e|es|ed|ing)\b|wip(?:e|es|ed|ing)\b|purg\w*|destroy\w*|drop(?:s|ped|ping)?\b|discard\w*|truncat\w*|overwrit\w*|prun\w*|reset\w*|revert\w*|roll ?back\w*|rewrit\w*\s+(?:the\s+)?(?:git\s+)?history|force\w*|kill\w*|terminat\w*|cancel\w*|close[sd]?\b|archiv\w*|rm\b|clean ?up\w*)/i, "it removes or undoes something", "remove"],
  [/\b(?:send(?:s|ing)?\b(?!\s+(?:you|me)\b)|sent\b|post(?:s|ed|ing)?\b|publish\w*|deploy\w*|release(?!\s+notes)\w*|push\w*|merg\w*|upload\w*|submit\w*|invit\w*|forward\w*|announc\w*|pull requests?\b|PRs?\b|(?:file|open|raise|create)\s+(?:(?:an?|new|the)\s+)*issues?\b|comment\w*\s+on\b|(?<!\b(?:the|an?|this|that|your|my)\s)email (?:it|them|him|her|the|this|that|to)\b)/i, "it sends, publishes or merges outside this card", "outside"],
  [/\b(?:re|un)?install(?:s|ed|ing)?\b/i, "it installs or uninstalls software", "install"],
  [/\b(?:pay(?:s|ing|ment\w*)?\b|paid\b|purchas\w*|buy\w*|spend\w*|charg(?:e|es|ed|ing)\b|subscrib\w*|sign(?:s|ed|ing)? ?up\b|log(?:s|ged|ging)? ?in(?:to)?\b|sign(?:s|ed|ing)? ?in(?:to)?\b|password\w*|credential\w*|api keys?\b)/i, "it spends money or uses an account", "spend"],
];

const VAGUE = /\b(?:anything|something|whichever|either)\b|\bany (?:of|other)\b|\bor\b/i;

export function decideIdleAnswer(question: string | undefined): IdleDecision {
  if (!question?.trim()) return { leave: "its reply does not end with a question" };
  if (question.includes("\n")) return { leave: "it asks you to choose between options" };
  if (isDetailOnlyQuestion(question)) return { leave: "it only offers optional detail, not more work", hold: "detail" };
  const sentence = question.trim().replace(/^(?:\*\*|__)/, "").replace(/[?？.!]+$/u, "").trim().replace(/(?:\*\*|__)$/, "").replace(/[?？.!]+$/u, "").trim();
  const offered = OFFERS.map((re) => re.exec(sentence)).find(Boolean);
  if (!offered) return { leave: "it is not a simple offer to do something" };
  const action = (offered[1] ?? "").trim();
  if (VAGUE.test(action)) return { leave: "it does not offer one specific action" };
  for (const [word, why, hold] of HOLDS) {
    const hit = word.exec(sentence);
    if (hit) return { leave: `${why} ("${hit[0]}")`, hold };
  }
  return { answer: answerFor(action) };
}

export function answerFor(action: string): string {
  const plain = /^(?:proceed|continue|go ahead)$/i.test(action) ? ""
    : action.replace(/\s+/g, " ").trim().replace(/^(?:Proceed|Continue|Go)\b/, (w) => w.toLowerCase());
  if (!plain || plain.length > 160 || /\b(?:i|me|my|mine|myself)\b/i.test(plain)) return "Yes, please go ahead.";
  const turned = plain.replace(/\byourself\b/gi, "myself").replace(/\byours\b/gi, "mine").replace(/\byour\b/gi, "my")
    .replace(/\b(send|give|show|tell|email|ping|remind|walk|let|ask|help|update|brief|bring|get|find|pass|for|to|with|from|about|by)\s+you\b/gi, "$1 me");
  return /\byou\b|\byou['’]/i.test(turned) ? "Yes, please go ahead." : `Yes, please ${turned}.`;
}

export const META_LORD_PROMPT_MARK = "From Meta Lord (workspace supervisor).";

export function answersInARow(prompts: readonly string[]): number {
  let n = 0;
  for (let i = prompts.length - 1; i >= 0 && prompts[i].includes(META_LORD_PROMPT_MARK); i--) n++;
  return n;
}

/**
 * Only the user starts or approves a plan (the user, 15 December 2026). A card whose current turn began with a Meta Lord answer may not run
 * one (board.js run-plan without --preview) or approve one, however its question was worded. `prompts` are the card's, oldest first.
 */
export function metaLordTurnRefusal(op: string, prompts: readonly string[]): string | undefined {
  if (!answersInARow(prompts)) return undefined;
  return `${op}: this turn began with Meta Lord's answer, not the user's. Only the user starts or approves a plan: ask the user, and do it when the user says so (board.js run-plan --preview still works).`;
}
