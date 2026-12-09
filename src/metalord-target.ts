/** Recognize explicit goals and measured results. Ambiguous comparisons stay with the supervisor. */
type Goal = { metric: string; target: number; unit: string; ceiling: boolean };

const small = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const tens = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const digit = new Map([...small.map((s, i) => [s, i] as const), ...tens.map((s, i) => [s, (i + 2) * 10] as const)]);
const numberWord = "(?:" + [...digit.keys(), "hundred"].join("|") + ")";
const spoken = new RegExp("\\b" + numberWord + "(?:[ -]+(?:and[ -]+)?" + numberWord + ")*\\s+(?:percent|per cent)\\b", "g");

function normalize(text: string): string {
  return text.toLowerCase().replace(/<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/gi, "")
    .replace(/(?:^|\n)[ \t]*(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\1[ \t]*(?=\n|$)|$)/g, "\n")
    .replace(/^[ \t]*>.*$/gm, "").replace(/[*_]/g, "")
    .replace(spoken, words => {
      let value = 0;
      for (const w of words.split(/[ -]+/)) value = w === "hundred" ? value * 100 : value + (digit.get(w) ?? 0);
      return value + "%";
    }).replace(/(\d)\s*(?:percent|per cent)\b/g, "$1%");
}

const metric = "(?<metric>[a-z][a-z-]*(?: [a-z][a-z-]*){0,3})";
const amount = "(?<value>\\d+(?:\\.\\d+)?)(?<unit>%?)";
const bound = "(?:(?<bound>at least|at most|no more than|up to) )?";
const requirements = [
  new RegExp("^(?<verb>get|bring|raise|increase|reduce|lower|limit|keep) (?:the )?" + metric + " (?:to|at) " + bound + amount + "$"),
  new RegExp("^(?:the )?" + metric + " must (?:reach|be|hit) " + bound + amount + "$"),
  new RegExp("^(?<verb>reach|achieve|deliver|complete|produce|target) " + bound + amount + " " + metric + "$"),
];

function getGoals(instructions: readonly string[]): Map<string, Goal> {
  const goals = new Map<string, Goal>();
  for (const instruction of instructions) {
    for (let line of normalize(instruction).split(/[\n;]|(?<=[.!?])\s+/)) {
      line = line.trim().replace(/^(?:(?:actually|instead),? |please |i want you to )+/, "").replace(/[.!]+$/, "");
      const goal = requirements.map(pattern => pattern.exec(line)?.groups).find(Boolean);
      if (goal) {
        // "Get latency to 50" has no reliable direction. A new ambiguous definition supersedes the previous one.
        if (!goal.bound && /^(?:get|bring|keep|target)$/.test(goal.verb) && !/\bparity$/.test(goal.metric)) {
          goals.delete(goal.metric);
          continue;
        }
        goals.set(goal.metric, { metric: goal.metric, target: Number(goal.value), unit: goal.unit,
          ceiling: goal.bound ? /most|no more|up to/.test(goal.bound) : /reduce|lower|limit/.test(goal.verb || "") });
      } else if (/\b(?:waive|drop|skip|ignore|remove|no longer|instead of)\b/.test(line)) {
        for (const key of goals.keys()) if (line.includes(key)) goals.delete(key);
      }
    }
  }
  return goals;
}

function reportedValues(goal: Goal, result: string): number[] {
  const values: number[] = [];
  const name = goal.metric === "feature parity" ? "(?:feature )?parity" : goal.metric;
  const subject = "(?:the |current |overall )*" + name;
  const measured = "(\\d+(?:\\.\\d+)?)" + (goal.unit ? "\\s*%" : "(?![\\d.%])");
  const named = [
    new RegExp("^" + subject + "(?:\\s*[:=]\\s*| (?:is|stands at|reached|has reached|is at|is now at|is now|is currently|is currently at) )" + measured + "(?: so far| overall)?$"),
    new RegExp("^(?:(?:we |i )?(?:achieved|delivered|completed|produced|reached|measured|recorded) )?" + measured + " " + name + "(?:$|\\s+(?:achieved|delivered|completed|measured|so far|as of)\\b)"),
  ];
  const inherited = new RegExp("^(?:we are at|we're at|i am at|currently at|now at|now|it is now|we(?:'ve| have)? now (?:reached|achieved)) " + measured + "$");
  const sentences = normalize(result).split(/[\n;]|(?<=[.!?])\s+/).map(s => s.trim().replace(/^[-•]\s+/, "")).filter(Boolean);
  let previousNamed = false;
  for (const sentence of sentences) {
    let metricInClause = previousNamed;
    for (const clause of sentence.split(/,\s*|\s+but\s+/)) {
      if (clause.includes(goal.metric)) metricInClause = true;
      if (/\b(?:if|would|could|should|expected|forecast|projected|target|previously|formerly|was|were|from)\b/.test(clause)) continue;
      if (/\d.*\b(?:now|then|to)\b.*\d/.test(clause)) continue;
      const trimmed = clause.trim().replace(/[.!]+$/, "");
      const match = named.map(pattern => pattern.exec(trimmed)).find(Boolean)
        ?? ((metricInClause || sentences.length === 1 && !sentence.includes(",")) ? inherited.exec(trimmed) : null);
      if (match) values.push(Number(match[1]));
    }
    previousNamed = sentence.includes(goal.metric);
  }
  return values;
}

export function numericalOutcomeProblem(instructions: readonly string[], result: string): string | undefined {
  const goals = getGoals(instructions);
  if (goals.size !== 1) return;
  const goal = [...goals.values()][0];
  const reports = reportedValues(goal, result);
  if (!reports.length || new Set(reports).size !== 1) return;
  const actual = reports[0];
  if (goal.ceiling ? actual > goal.target : actual < goal.target)
    return "The worker reports " + actual + goal.unit + " for " + goal.metric + ". The requested " + (goal.ceiling ? "maximum" : "minimum") + " is " + goal.target + goal.unit + ". Continue the work or record a new user goal.";
}
