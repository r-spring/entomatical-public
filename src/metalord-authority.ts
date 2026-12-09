/** Explicit reservations in the card instructions restrict what a supervisor may answer on the user's behalf. */
const reservedActions = [
  { name: "send", words: "send(?:ing)?|forward(?:ing)?", preparation: "unsent|draft(?:ing)?" },
  { name: "purchase", words: "buy(?:ing)?|purchas(?:e|ing)|pay(?:ing)?", preparation: "unpaid|quot(?:e|es)|pric(?:e|es)" },
  { name: "publish", words: "publish(?:ing)?|deploy(?:ing)?|push(?:ing)?|releas(?:e|ing)", preparation: "unpublished|local|draft" },
  { name: "delete", words: "delet(?:e|ing)|remov(?:e|ing)", preparation: "intact|untouched|list" },
];

const person = "(?:me|my|I|the user(?:['’]s)?)";
const permission = "(?:yes|approval|permission|confirmation|go[- ]ahead|sign[- ]off|okay|OK)";
const reserve = new RegExp(`\\b(?:wait for (?:my|the user['’]s) ${permission}|(?:ask|check with|get (?:approval|permission) from) ${person} (?:first|before)|(?:without|until|only (?:with|after)|requires?) (?:my|the user['’]s) ${permission}|(?:until|unless|after|once) (?:I|the user) (?:approve[s]?|confirm[s]?|say[s]? yes|give[s]? (?:the |my )?(?:go[- ]ahead|approval)))\\b`, "i");
const assent = /^(?:y$|yes\b|yep\b|yeah\b|approved\b|go ahead\b|(?:go|continue)[.!]?\s*$|proceed\b|do (?:it|that)\b|you have (?:my |the )?(?:go-ahead|permission)\b)/i;
const clauses = (text: string) => text.split(/[.!?;\n]+|\bbut\b/i).map(part => part.trim()).filter(Boolean);

/** This gate needs an explicit reservation and a matching proposed action. Other closing questions use the ordinary scope decision. */
export function reservedActionRefusal(instructions: string[], question: string | undefined, message: string, workerReply = ""): string | undefined {
  const restrictions = instructions.flatMap(clauses);
  const reply = clauses(message);
  const selected = /^(?:[a-z]|\d+)$/i.test(message.trim()) && question
    ? question.split(/\r?\n/).find(line => line.match(/^\s*(?:[-*]\s+)?(?:\*\*)?\(?([a-z]|\d+)[.)]/i)?.[1].toLowerCase() === message.trim().toLowerCase()) : undefined;
  // The mail preview sometimes encloses the entire agreement in a fenced block. Require both its heading and its closing send question.
  const mailPreview = /\bwaiting for your yes or no\b/i.test(workerReply)
    && /\b(?:send|forward) (?:this|it)[^?\n]*\?\s*answer yes or no[.\s=`]*$/i.test(workerReply.trim());
  for (const action of reservedActions) {
    const word = new RegExp(`\\b(?:${action.words})\\b`, "i");
    const negative = new RegExp(`\\b(?:do not|don't|don’t|never|avoid|without|hold off (?:on )?)\\s*(?:actually |yet )?(?:${action.words})\\b`, "i");
    const preview = action.name === "send" && mailPreview;
    if (!preview && !restrictions.some(part => word.test(part) && (reserve.test(part) || negative.test(part)))) continue;
    // Preparation and withholding language can mention the reserved verb. They do not instruct the worker to perform it.
    const explicit = new RegExp(`(?:^|[,—:]\\s*|\\b(?:then|and|please|may|can|should|go ahead and)\\s+)(?:${action.words})\\b`, "i");
    const preparing = new RegExp(`\\b(?:${action.preparation})\\b`, "i");
    const authorizes = reply.some(part => !negative.test(part) && !reserve.test(part) && explicit.test(part)
      && !/^(?:prepare|draft|plan|explain|research|estimate|identify|list|verify|document)\b.*\b(?:how|what|whether|prior|before)\b/i.test(part));
    // "Can I draft it before sending?" offers preparation. An unqualified yes to "Shall I draft AND send?" covers both.
    const preparesFirst = /\b(?:prepare|draft|research|check|list|review)\b.*\b(?:before|without|prior to)\b/i;
    const answersYes = (preview || (!!question && word.test(question) && !preparesFirst.test(question))) && assent.test(message.trim())
      && !reply.some(part => negative.test(part) || reserve.test(part) || preparing.test(part));
    if (authorizes || answersYes || (selected && word.test(selected) && !negative.test(selected) && !preparesFirst.test(selected)))
      return `the user reserved the ${action.name} action. Continue its preparation or ask the user to answer on the card.`;
  }
  return undefined;
}

/** A monitor's paraphrase cannot vouch for the user's authorization. A separately recorded, verbatim quotation is attributable. */
export function attributedApprovalRefusal(text: string, recordedQuote: (quote: string) => boolean): string | undefined {
  const quote = /^the user wrote:\s*[“"]([\s\S]+?)[”"]\s*$/i.exec(text.trim());
  if (quote && recordedQuote(quote[1])) return undefined;
  const claim = /\b(?:the user\s+(?:(?:has|already|explicitly|previously)\s+)*(?:approved|authori[sz]ed|said yes|gave (?:his |the )?(?:approval|permission|go-ahead))\b|(?:approved|authori[sz]ed)\s+by\s+the user\b)/i;
  const assertion = clauses(text).some(part => {
    const found = claim.exec(part);
    return found && !/\b(?:if|whether|until|unless)\b[^,]*$/i.test(part.slice(0, found.index));
  });
  if (/^the user wrote:/i.test(text.trim()) || assertion) return 'Send the outcome as Meta Lord. To relay a user authorization, use only the user wrote: “exact instruction” from the card’s recorded user messages.';
  return undefined;
}
