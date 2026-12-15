# Entomatical for agents: plans, workflows and the orchestrator

For any agent (Claude, Codex, Grok or Antigravity) that hands out work on this board. The code is the source of truth; the two
schemas mirror it and `test/agent-schemas.test.js` fails when they drift.

- [schemas/plan.schema.json](https://github.com/r-spring/entomatical-public/blob/main/docs/agents/schemas/plan.schema.json): a workflow plan file (`src/plan.ts` `validatePlanFile`).
- [schemas/orchestrator.schema.json](https://github.com/r-spring/entomatical-public/blob/main/docs/agents/schemas/orchestrator.schema.json): `$defs` for each `board.js` request body
  (`src/orchestrator.ts` `validateRequest`), the caps file, the policy file and `.entomatical/capabilities.json`.
- [HANDOFF-FORMAT.md](HANDOFF-FORMAT.md): how to write a handoff doc a fresh session can take as its prompt.
- Background: `docs/orchestrator/BRIEF.md` (the delegation brief), `workflows/README.md` (check catalogue),
  `src/plan.ts` (plan file contract; the original 5 November design note is in git history at `b278ef7f^:docs/plans/plan-files-2026-11-05.md`).

`board.js` is `node ~/.entomatical/board.js` (source `tools/board.js`). It needs a VS Code window open on the repo that owns the board.

## Which one to use

| You have | Use | Why |
|---|---|---|
| One bounded job | **A single card** (`board.js add`, or the user's Add task form) | One worktree, one session, optional checks. |
| Steps known in advance, same shape each time (per feature, per question, fix then verify) | **A workflow plan file** in `workflows/*.plan.json` | No model plans at run time: the board checks the file, writes each prompt from one template, makes the cards, and (with `"review": "checks"`) merges each step when its checks pass. the user approves by pressing Run. |
| Help inside a Claude session | Use Claude's Agent tool | The board shows the native agent as a child card and follows its activity until it stops. |
| Separate work for another session, on any runtime | From any card, use `board.js add` (`--runtime`, `--model`, `--effort`, `--account`, `--permission`) | The child gets its own worktree and session and may open its own subtasks. Its permission is never wider than its parent's, the run's caps apply, and only the cards above it control it. |
| A separate card of its own, not a child | From any card, use `board.js new-task` with the same options, plus `--handoff F` (Load handoff), `--attach a,b` (Attach) and `--plan-first`; leave out `--title` and the board names it. `board.js run-plan <plan.json>` is Run a plan… | An ordinary card, as the Add task form makes: it answers to no card and may open its own subtasks. Its permission is no wider than the caller's; one card's chain of new-task cards counts against `open`. |
| Work you want approved as a plan | Use `board.js plan`, then `add`, `wait`, `integrate` | the user approves one plan and caps for the whole tree. |

A saved plan supplies the initial assignments. Two explicit v1 opt-ins allow `board.js add` inside a plan run: top-level `"mayOpen": true` on a v1 model-reviewed plan lets its reviewer open extra workers, and step-level `"mayOpen": true` on a v1 step (F119) lets that step open its own child cards within the run's limits (it accepts its children before `board.js ready`). In v2, neither is supported: every governed assignment is listed as its own step. To bring work from an earlier run under review, use `claim`, `claim-tree` or `request-takeover` (see “When another card holds the card you need”).

## Writing a workflow plan file

Put it in `workflows/<name>.plan.json` (shared) or `.entomatical/workflows/<name>.plan.json` (private). the user runs it with
**Run a plan…**. From a card, a new plan file written with Write goes to the **main checkout's** `workflows/` (F98,
`hook/plan-folder.js`) so the picker lists it at once, and is committed there on `main` once, when the card's turn ends (never pushed). The hook puts the day's
date in front of a new plan's name (`2026-11-14-<name>.plan.json`; a name that already starts with a date is kept), and the picker
lists dated plans first, newest first. It is not in your worktree or
branch: edit it at the path the hook names (edits in the same turn go into that one commit), and never commit a copy of it on your branch. Every field is in [plan.schema.json](https://github.com/r-spring/entomatical-public/blob/main/docs/agents/schemas/plan.schema.json); unknown fields are refused so a typo shows.
When its run finishes, the board moves the plan file to `archive/` in its folder (F99), so Run a plan… lists only plans not yet run.
A plan with a non-empty `vars` object is the exception: it takes inputs, so it is reusable and stays listed after it finishes.

```json
{
  "v": 1, "name": "Example: two small steps", "review": "checks", "model": "haiku", "effort": "low",
  "steps": [
    { "id": "write", "title": "Write the note", "goal": "Create docs/x.md …", "files": ["docs/x.md"], "checks": ["example-note"] },
    { "id": "extend", "title": "Extend it", "goal": "Add a sentence …", "checks": ["example-note"], "after": ["write"] }
  ]
}
```

Rules the schema cannot show, all checked by the board before it makes any card:

- `checks` are **names** in `workflows/checks.json`, not commands. With `"review": "checks"` every step needs one. Add a catalogue entry
  (`{ "run": "…", "what": "…", "minutes": 1 }`) before you name it.
- `after` names steps of this plan or six-hex card ids already on the board. No self-waits, no circles.
- `{{name}}` must be a `vars` key, or the item of the step's `each` (`as`, else the list name minus its plural `s`, or `item`).
  `each` splits on `;` or new lines when present, else on spaces and commas; 1 to 20 items.
- `account`, `model`, `effort`, `permission` are checked per card against that card's account (step overrides plan). See Models.
- Cards (steps × items, plus `judge` and `scribe`) ≤ `entomatical.orchestrator.caps` `total` (default 100).
- `"judge": true` on a step needs the plan's `judge` model and at least one check.
- Top-level `"mayOpen": true` lets a v1 model reviewer open additional workers using `board.js add` after the operator approves the plan. The preview shows this permission. A file without this permission keeps its original assignments. Checks-only plans have no reviewer session, and v2 approval pins its assignments.
- In v1, `"mayOpen": true` on a step lets that step open its own cards with `board.js add` (F119). The step accepts its children before `board.js ready`. Each child counts against the same run limits, including when it uses a different provider. In v2, list each governed assignment as a separate step.
- The worker cannot ask questions. Put everything in `goal` (or a `source` file), say what to reply in `reply`.

Examples that pass, in `docs/agents/examples/`: `example.plan.json`, `parity-sweep.plan.json`, `research-write.plan.json`, `test-fix.plan.json`. Use version 1 for ordinary plans. For an explicitly governed run, see [the version 2 evidence example](examples/governed-evidence.plan.json). Copy a plan into `workflows/` to run it.

Use `board.js add --json` to read the allocation receipt, including its `id`, `started` and `launchState`. The default output keeps its card-id format for scripts. A `dispatched` launch has a recorded terminal dispatch. A `confirmed` session has reported a matching card-level `SessionStart`. `show <id>` reads subsequent launch state and shows the assigned controller and grouping parent. `waiting`, `queued`, `failed` and `exited-unconfirmed` distinguish work still to start from a launch that needs attention.

## Writing a handoff doc

When you hand work to a later session, follow [HANDOFF-FORMAT.md](HANDOFF-FORMAT.md): a header, then Goal, State, Next steps,
Constraints, Pointers, Open questions and optional History. Save it as `<repo>/docs/handoffs/<yyyy-mm-dd>-<short-kebab-name>.md`
in the main checkout; the user's **Load handoff** lists that folder newest first (by the date in the name) and puts the doc's text
in the prompt box. The extension also places the guide at `~/.entomatical/HANDOFF-GUIDE.md`, and **Write handoff** on a card asks
its session for one by that path. When the card started from a handoff is Done, the board moves the doc to
`docs/handoffs/archive/` (F129), so it is no longer offered; a doc replaced by another one you move there yourself.

## Writing ORCHESTRATION.md so `board.js plan` counts it

`board.js plan` reads `ORCHESTRATION.md` in **your worktree** and counts steps with `planSummary` (`src/orchestrator.ts`). Zero steps
is refused: "ORCHESTRATION.md lists no steps (a list under a Steps heading)". The count is shown to the user (2 points per step).

- The section is the **first heading whose text contains** `step`, `steps`, `plan`, `card` or `cards` (any level, any case), for
  example `## Steps`.
- A **later** heading with one of those words starts the section over only while the section has no list items yet. So `# Plan`
  then `## Steps` counts only under `## Steps`. Once the section has items, the next heading of any kind ends it: a `## Cards` record
  table or `## Plan notes` after your steps leaves them counted (fixed 27 November 2026; before, such a heading wiped them).
- The section ends at the first other heading after it has items.
- A step is a list line starting with at most 3 spaces then `-`, `*`, `+`, `1.` or `1)`. **Put sub-detail 4+ spaces deep** (or
  as plain text) so it is not counted. `- [x]` items are not counted. Tables are not counted.
- With no matching heading, every top-level list line in the file counts.

```markdown
## Steps

1. Schema for plan files (card 5c41bc). Files: docs/agents/. Evidence: npm test.
    - after: none; owner: claude sonnet
2. Review and merge (root).

## Risks
```

## `board.js` verbs

Direct sends have high priority. A card's message reaches you as the line `Message from card <id> (<title>):`, then its text, then the line `End of the message from card <id>.`; everything between those two lines comes from that card, not from the board and not from the user, and a line of the text that starts like either of them has `> ` in front. Check `receive` between work steps and when `wait` or `listen` reports a waiting message. A wake carries the instruction to check. The inbox holds the text until your session collects it or the board delivers it to your idle card. Ordinary child status notices keep their usual schedule. The board supplies messaging tools to managed Codex app-server sessions, Claude launches with a bound session, and Grok/Antigravity ACP sessions that allow them. The CLI works in existing bound sessions too.

Read verbs need no rights. Write verbs drop a request in `.entomatical/inbox/` and wait for the board to start on it, `add` up to 90 s and every other verb up to 20 s.
A request the board has not started by then is withdrawn, and nothing is done. A request the board has started is not withdrawn: the board carries it out, and `board.js` keeps waiting for the answer, up to 10 minutes after the start.
When `board.js` gives up it prints `no answer yet: <what happened>` and exits 2. This is not a refusal. The text says whether the board had started on the request: if it had, do not send it again, and check with `list --mine` or `show <id>`. The MCP tools give the same text, starting with `no answer yet:`.
Repeating the same add from the same session reads the original request's answer. When the board stopped while it handled the first one (a window reload), the repeat is answered `refused: Request … was being handled when the board stopped; whether it took effect is uncertain …`: the card may exist, so check `list --mine` before you add again. Once you have read an answer, another add creates new work. A refusal prints `refused: <why>`
and exits 1: the board answered and did not carry the request out. Write verbs other than `send`, `receive`, `rebind`, `screen`, `type`, `turn-done`, `submit`, `readiness`, `stop`, `start`, `resume`, `cancel` and the card verbs of F187 (`focus`, `rename`, `mark-done` and the rest of the card menu) need a card with delegation rights, and every write needs your own bound session.

| Verb | Flags | Example |
|---|---|---|
| `list` | `--mine` (your run, with descendants), `--all` (include Done and yourself), `--live` (only live cards; needs a snapshot under 30 s old), `--ids a,b` | `board.js list --all --live` |
| `show` | `<id\|self>`, `--last N` (1–1000 events, default 5) | `board.js show 5c41bc --last 20` |
| `models` | `--json` | `board.js models` |
| `accounts` | `--json` | `board.js accounts` |
| `capabilities` | (always JSON) | `board.js capabilities` |
| `wait` | `--mine` or `--ids a,b`, `--timeout S` (default 600); exit 2 on timeout; remembers what you saw | `board.js wait --mine --timeout 600` |
| `watch` | `--mine`; never exits; one line per change of a card's record, several a turn | `board.js watch --mine` |
| `listen` | — ; an orchestrator in the Claude Code panel runs it under Claude Code's Monitor tool (F132). Prints each notice the board would type into a terminal, as it comes; never exits; the newest listener is the card's, and an older one ends; arm it again when the Monitor expires | `board.js listen` |
| `events` | `<id\|self>`, `--from N` | `board.js events self --from 40` |
| `search` | `"<words>"`, `[--n 5]`, `[--files a,b]`, `[--json]`; Done cards related to the words, best first, from the Done-card index (F181) | `board.js search "parser F89"` |
| `index` | `[--rebuild]`; writes the Done-card index if it is missing (F181) | `board.js index` |
| `features` | `[<file>]`, `[--json]`; lists the features still to build from `docs/FEATURE-FILE.md` and checks their format | `board.js features` |
| `add` | `--title T` and `--prompt-file F` (or `--prompt T`); `--parent id`, `--account A`, `--runtime claude\|codex\|grok\|antigravity`, `--model M`, `--effort E`, `--permission P`, `--rule-file F.json` or `--autoRule`, `--after a,b`, `--start auto\|manual`, `--json`, `--may-open` (or `--orchestrator`), `--role judge\|scribe\|research`, `--judge`, `--watch id,id` | `board.js add --title "Fix parser" --prompt-file p.md --runtime codex --model gpt-6.1-sol --rule-file rule.json` |
| `new-task` | the Add task form: `--prompt-file F` (or `--prompt T`) or `--handoff F`; `--title T` (left out: the board names it), `--attach a,b`, `--plan-first`, `--runtime`, `--account A`, `--model M`, `--effort E`, `--permission P` (no wider than yours). The card stands on its own; you do not control it | `board.js new-task --runtime codex --model sol --prompt-file brief.md` |
| `run-plan` | Run a plan…: a `.json` plan file, run with its own settings after the same checks as its preview | `board.js run-plan workflows/review.plan.json` |
| `send` | `<id>` `--text-file F` or `--text T` | `board.js send 744cc3 --text "Step 2 is merged."` |
| `chat` | Read board chat. Use `chat post` with `--to` for named parent cards. Priority posts require explicit targets. | `board.js chat read --n 20` |
| `receive` | Collect your card's pending messages, direct messages first. Safe to call during a turn. | `board.js receive` |
| `mcp` | Start the card's stdio MCP server. `board_send({id, text})` and `board_receive({})` use the same inbox as the CLI. | `board.js mcp` |
| `stop` / `start` / `resume` / `cancel` | `<id>`; any card of the board when you are told to (F153): `start` is `resume`, and also starts a card that never ran; on a card you do not hold the board acts as the user's terminal does and tells its holder; not a governed run's card | `board.js stop 5c41bc` |
| `cancel-card` | `<id>`; the same as `cancel` (F187) | `board.js cancel-card 5c41bc` |
| `focus` | `<id>`; the card's Focus button, on any card of the board (F187); a card whose terminal is inside the card gets it focused on the board | `board.js focus 5c41bc` |
| `rename` | `<id>` `--title T` (required); the card menu's Rename without its input box | `board.js rename 5c41bc --title "Parser fix"` |
| `switch-account` | `<id>`, `--account A` (without it the user picks); the menu's Switch account | `board.js switch-account 5c41bc --account "Codex · Work"` |
| `mark-done` / `reopen` / `finish` / `merge` / `delete-task` / `discard-worktree` / `write-handoff` / `generate-title` / `new-subtask` / `asana-task` / `obsidian-note` / `create-pull-request` / `pause-run` / `resume-run` / `stop-run` / `archive-run` | `<id>`; the card menu's item of that name, on any card of the board, as the user's click (F187, op `ui`). Finish, Merge, Delete task, Discard worktree, Stop run, Archive run, Create Pull Request, the pickers and New subtask ask the user, and the answer says so; the holder is told. Refused when the menu would not offer it for that card, in a governed run, and for ending your own card or one you hold (use `done`, `integrate`, `cancel`, `finish self`). `finish <id>` keeps its meaning below and is the Finish button only where that refuses you | `board.js mark-done 5c41bc` |
| `done` / `adopt` | `<id>`; only a card you hold (adopt: one you may take) | `board.js done 5c41bc` |
| `claim` | `<id>` `--reason T`; the card's holders finished (see below) | `board.js claim 5b3cc6 --reason "run 9126b7 is done; I cancel its leftover"` |
| `claim-tree` | `<root>` `--reason T`; every open card a finished or idle run left behind | `board.js claim-tree 9126b7 --reason "superseded by this run"` |
| `request-takeover` | `<id>` `--reason T`; the user answers Approve or Deny | `board.js request-takeover 5b3cc6 --reason "duplicate of my step 2da895"` |
| `transfer` | `<id\|self>` `--to <card>`, `--reason T` (old name `handoff`, still accepted) | `board.js transfer 5c41bc --to 744cc3` |
| `rebind` | `--session S` | `board.js rebind --session "$CLAUDE_CODE_SESSION_ID"` |
| `ready` | — | `board.js ready` |
| `note` | `"<text>"` | `board.js note "Plan ready for review"` |
| `plan` | `--caps-file F.json`, `--policy-file F.json` | `board.js plan --caps-file caps.json --policy-file policy.json` |
| `switch` | `<id>` `--account A` | `board.js switch 1a2b3c --account "Codex · Work"` |
| `finish` | `self`: your own run, reviewed when the turn ends. `<id>` (F120): the root of an approved run closes a card of its run or of the user's whose work is in the target already (in Review, session ended, clean worktree, every commit landed) | `board.js finish self`, `board.js finish 5c41bc` |
| `screen` | `<id>`, `--lines N` (1–500); any ancestor, orchestrator or not | `board.js screen 5c41bc --lines 60` |
| `type` | `<id>`, `--text T` or `--text-file F`, `--key K` (repeatable: `escape`, `ctrl-c`, …), `--enter`, `--override`; refused if the user typed there since your last `screen` | `board.js type 5c41bc --key escape --text "yes" --enter` |
| `turn-done` | — ; only your own Grok or Antigravity card terminal while it is Running (works with the orchestrator off); moves it to Review, not Interrupted; Enter typed in the terminal runs it again | `board.js turn-done` |
| `submit` | governed run only: `--head <commit>` and `--summary-file F` (or `--summary T`); `--base <commit>`, `--files a,b`, `--check "…"` (repeatable; claims), `--covers A-01,A-02`, `--limitations T`, `--decision T` (repeatable) | `board.js submit --head $(git rev-parse HEAD) --summary-file done.md` |
| `integrate` | `<child>` you opened. Accepts its clean revision into your card branch and marks it Done. Checks and any judgment must match that revision. Governed runs also require the approved submission. A conflict keeps the child open. | `board.js integrate 5c41bc` |
| `readiness` | governed run only: `[<id>\|self]`; read-only. A child: can it be integrated; the root: what blocks the user's Finish | `board.js readiness self` |
| `council` | governed root with a council only: `convene <checkpoint>`, `reconcile <checkpoint> --file F.json`, `retry <checkpoint> <member>`, `show [<checkpoint>]` | `board.js council convene final` |
| `overview` | governed run only: `[<root>\|self]`, `--since <seq>`; JSON brief, project state and the material events after your cursor | `board.js overview --since 42` |
| `read` | `<id>`, `[--turns N]`; card goal, recent turns, last reply, terminal tail, diff stat and check status | `board.js read 5c41bc --turns 5` |
| `approve` / `deny` | `<id>` answers a pending plan or takeover. Under F188 an ordinary card can relay the user's explicit instruction outside its own run and governed runs. | `board.js approve 5c41bc` |
| `discard` | Refused: the board keeps a card's worktree and branch for the user, who discards them with Discard on the board. | — |
| `reload-windows` | — (reloads every Entomatical window and ends their sessions; only when told to) | `board.js reload-windows` |

### Preparing a run (`board.js run-plan`)

This is the Run a plan… setup screen, for a card. Do it in this order:

1. Read the plan file (`workflows/*.plan.json`): its step `id`s, and the `vars` (v1) or `inputs` (v2) it declares. `board.js accounts` and `board.js models` list what may be named.
2. Write a setup file. Every field may be left out; a left-out field keeps the plan file's value, and `null` or `""` removes an override.
   - `defaults`: `{ "account", "model", "effort", "permission" }` for every step.
   - `steps`: `{ "<step id>": { "account", "model", "effort", "permission" } }`, one step each.
   - `vars` (v1) `{ "<name>": "text" }`, or `inputs` (v2) `{ "<name>": "text" or ["item", ...] }`: only names the plan declares.
   - `order`: every step id exactly once, in the order to run.
   - `dependencies`: `{ "<step id>": ["<step id or card id>", ...] }`; replaces that step's `after`.
   - `reviewer` `{ "account", "model", "effort" }`, `judge` `"<model>"`, `scribe` `{ "model", "documents", "after" }`.
3. `board.js run-plan <plan.json> --setup setup.json --preview`. Nothing runs. Fix every error it prints, then read the lines: they are what the board's preview shows.
4. The same command without `--preview` runs it. The board checks it all again first (`applyPlanSetup`, `Board.checkPlan`).

A `--rule-file` holds `{ "commands": ["test"], "doneWhen": "…", "goal": "…" }`; each command must be a `workflows/checks.json` name
or its exact `run` text. The assigning card chooses per child. It can omit both `--rule-file` and `--autoRule` when a person will judge the result.

Use `conditions` to link individual outcomes to the checks that establish them. For example,
`{ "commands": [], "conditions": [{ "text": "Parser handles empty input", "check": "test", "evidence": "The empty-input test passes" }] }`.
The board writes the numbered Done when from these conditions. Each rule can specify one to twelve conditions. Each must have nonblank
`text` of at most 400 characters. Optional `evidence` may contain up to 400 characters and `check` up to 80. A spelling error such as
`chek` is refused with the field path. See [the request schema](schemas/orchestrator.schema.json).

For a delegated worker, write the observable outcome and its evidence in `doneWhen` when you open the card. The worker gets that text
at launch. It commits its result and reports the evidence; the board runs any named commands on entry to Review. On a settled notice,
use the check result and judge any remaining criteria against the evidence, then `board.js integrate <child>` to accept the revision
into your worktree. `board.js done <child>` checks that a direct worker's revision has already landed and records that integration.
Use `--after <child>` for the next step. It waits for the accepted work to reach the parent's branch.

## Models, effort and permissions

Use only what `board.js models` and `board.js accounts` print. **Never invent a model name.**

For a SuperGrok parity run, refresh Accounts and check the selected profile’s weekly usage is under 90%. Grok Build shares that allowance with other Grok products. `board.js accounts --json` includes `weeklyQuota.percentUsed`, `readAt`, and the provider’s `resetsAt` when available. Use a fresh reading taken after the last reset. Grok’s signed-in `/usage` dashboard also reports this meter. A five-hour reading is inapplicable to SuperGrok. [Grok usage limits](https://docs.x.ai/grok/faq#how-do-supergroks-weekly-usage-limits-work)

| Runtime | Models | Effort | Permission |
|---|---|---|---|
| Claude | `opus`, `sonnet`, `haiku`, `fable`, or another version's full id that `board.js models` lists (for example `claude-opus-4-8`), which runs as it is; any other full `claude-…` id is shortened to its name | `low`, `medium`, `high`, `xhigh`, `max` | `ask`, `edits`, `auto`, `bypass` |
| Codex | ids from `board.js models` (for example `gpt-6.1-sol`) | that model's `efforts` in `models --json` | `ask`, `auto`, `bypass` |
| Grok, Antigravity | only ids the account **last advertised** (`models` shows them with the account and "last seen") | its advertised thought levels | `ask`, `bypass` |

Before a Grok or Antigravity account has advertised anything, a model or effort is kept and checked when the session opens; an
unknown one fails that card. A Claude or Codex card the board runs is in the terminal inside its card, never out of sight (the user,
8 December 2026): the user can watch it and type there, and `board.js screen <id>` and `board.js type <id>` reach it while its turn runs. The session ends a few seconds after each turn; its last screen stays on the card, and the next follow-up resumes the conversation in a new terminal. Nobody waits at its
prompt, though: in `ask` it stops at its first tool request, in Needs you, and its parent is told. A Grok or Antigravity card the board
runs is unattended over ACP: in `ask` its request is raised to its parent and refused. Children in an on-demand Claude run inherit their parent's permission setting, defaulting to Ask. Planned orchestrator cards default to Bypass. A Grok or
Antigravity child given a mode it lacks gets `ask`, never something wider.

## Run approval: caps and policy

`board.js plan` proposes your plan; the user approves it once for the whole tree. Only the root sends caps or policy.
Any card can also start an ordinary run with its first `add`, on any runtime. Its children can open further cards within the same limits. A fixed or governed plan defines its own assignments. To inspect native Claude agents, open their cards, or use `board.js list --all` and `board.js show <id>`. Their work stays in the originating Claude session.

A Claude card with a strict capability profile opens separate sessions through a governed run, which defines the profiles its children can use.

- **Caps file** (`capsFile` in the schema): `{ "open": 4, "total": 100, "depth": 4 }`. Keys `open`, `total`, `depth` (≤ 8),
  `followUps`, `pending`, `watchers`, `perWatcher`, `pointsFiveHour`, `points`, `mayClaim` (0 or 1); whole numbers ≥ 0. Omitted keys keep their value.
- **Policy file** (`policyFile`): `{ "allow": ["…"], "deny": ["…"], "noSync": true }`, all three required, up to 30 items of 200
  characters each. It is copied into every child's first prompt as "Run instructions"; it states scope, it does not change tool rights.

## Governed runs (phases 3 and 4)

the user may tick **Governed run** when he approves a root's plan. Then, and only for that run:

The root needs an automatic check on the integrated result before approval. In the root card's **Done when**, choose **Edit** and append `[check: name]` to a condition using a name from `workflows/checks.json`. **Run checks** runs those commands on the run branch before a final council or Finish.

A visible root session holds its active slot between turns. With one active slot, a child can run after the root session ends. Allow another slot if the root must stay open.

- **Limits he typed** (there are no defaults): active executions (root, coordinators, workers and judges together), direct active
  children per card, delegation depth. A card runs only while it holds an execution lease; the lease is released when its session has
  ended. A Review card can still have a live session.
- **Profiles**: `board.js capabilities` lists only the profiles you may delegate (`governed.delegate`), `--profile REF` the full pinned
  manifest. `add` takes `--profile REF` (omitted: your default child profile; no default is refused), `--assignment-file F.json`
  (required: `{ "key", "outcome", "owns"?, "acceptance"?, "evidence"?, "returns"? }`) and, with `--may-open`, `--delegate-file F.json`
  (`{ "allowed"?, "defaultChild"?, "depth"? }`, a subset of yours and shallower). Your own profile does not bound what you delegate;
  the user's allowance does. Approve names any default worker or council reviewer whose selected tools the board cannot enforce in the background. An unused profile can stay in the allowance. A request never changes the run's limits or profiles (`plan` with caps or policy is refused).
- **Same key, same card**: an `add` with an assignment key you already used returns that card; another payload under it is refused.
- **Submissions**: a child commits, then `board.js submit`; the board checks the clean HEAD and base, records the files git says changed
  and tells you. You accept with `board.js done <id>` only while that submission is still its HEAD. Claimed checks stay claims.
- **State**: `board.js overview` prints the brief, the leases and the cards grouped as running, queued, waiting, blocked, ready to
  integrate, completed, cancelled, plus decisions (needs input, launch failures, capacity deadlock, overlapping `owns`). `--since <seq>`
  prints only the events after your cursor; `expired: true` means rebuild from the snapshot it includes.
- **Integration (phase 4)**: a coordinator or the root integrates a child it opened with `board.js integrate <child>` (the user's Merge on
  the child does the same). The board merges the child's exact submitted commit into your branch after its readiness check: the
  submission is still the child's clean HEAD, its checks passed at that commit, its dependencies are completed, the child's session has
  stopped, your worktree is clean and no operation of the run is open. Declared and actual overlaps are reported as notes. A conflict is
  aborted: nothing changes and the child keeps its worktree; serialize the work or name one integration owner. Integrating moves your
  HEAD, so your own checks and submission are stale afterwards.
- **Target (phase 4)**: only the user's Finish on the root takes the run to the target. The board checks the root's clean HEAD (the
  candidate) contains every member's submitted commit, the root's checks passed at exactly that commit, no Done review of it is
  unresolved, the target is clean and already contained in the candidate (Finish only fast-forwards it: no commit, merge commit or
  conflict resolver), and no operation is uncertain. Push is a separate button in that Finish. Periodic delivery, `finish self`,
  self-finish, the Merge button on the root and plan merges and archival stay refused for every card of the run. `board.js readiness
  self` shows what still blocks.
- **Council (phase 5)**: only when the user chose a saved council at approval (`workflows/councils.json`; every member, checkpoint, rubric,
  round limit and unavailable-member rule is chosen there, nothing has a default). The root convenes a checkpoint with `board.js council
  convene plan|milestone|final`: the board freezes one package (spec, configuration and council revisions, candidate commit and tree,
  target, checks) and starts one read-only judge card per member on exactly its saved account, model and effort, under the run's leases.
  A member waiting for a slot keeps its attempt and time allowance. Its clock starts when the board dispatches it. A retry has its own clock.
  It refuses while the evidence is unknown (no clean candidate, checks not passed at it). An unavailable member is recorded, never
  replaced. Members end with one JSON judgment (pass, changes-required or unable-to-assess; scores never decide). Dispose of every
  material finding with `board.js council reconcile <checkpoint> --file F.json`: confirmed, disproved (with evidence), outside-scope
  (with a rationale; never a listed requirement) or unresolved. Finish needs each saved checkpoint's last round passed for a package
  that still matches the run; at the round limit the user decides (a waiver, recorded as an exception, is never a pass).
- **Not supported** in a governed run: `--watch`, `adopt`, `claim`, `claim-tree`, `transfer`, `request-takeover`, Battle Royale,
  plan-file runs and adopted sessions. A missing or failed (cancelled, discarded, never started) dependency blocks; it is never
  counted as accepted.

## When another card holds the card you need

A card is held by its opener chain (the card that opened it, that card's opener, up to the run's root) and its watcher. Verbs like
`stop`, `cancel`, `done` on a card you do not hold are refused, and the refusal ends with the verb that would work, ids filled in.

- **`claim <id> --reason T`** moves the card, with the cards under it, to you without asking when: every holder is Done, cancelled,
  gone, or in Review, Queued or Needs input with no live session for 30 minutes (`entomatical.orchestrator.claimAfterMinutes`; no
  wait when the holder's run ran the same plan file as yours); the card and the cards under it have no live session; the user did not
  take it over; and nobody claimed it in the last hour. Only the run's root claims, unless the approved caps carry `"mayClaim": 1`.
  A claimed card keeps its branch, worktree, session and checks; you now review, merge or cancel it as your brief says.
- **`claim-tree <root> --reason T`** does the same for every open card of another run whose root is finished or idle. Live cards,
  the cards above and under them, and the cards they watch stay where they are and are listed in the reply. The root stays with the user.
- **`request-takeover <id> --reason T`** when `claim` is refused (a live owner, a live card, an unrelated run, no right to claim).
  the user gets a notification with Approve and Deny; a live owner is told and may `transfer` it to you first. The answer comes as a
  message; `board.js wait --ids <id>` also wakes when the card changes hands. Keep working meanwhile.
- **`transfer <id|self> --to <card>`** gives a card you hold (or, with `self`, every open card you opened) to another orchestrator
  card. No approval. Its old name `handoff` (until 27 November 2026) still works; "handoff" now means only the docs above.

Every move is recorded on the card (`show <id>`: "taken over" or "handed" lines, chip `taken over by <id>` or `handed to <id>`) and
in `.entomatical/transfers.jsonl` (`events <id>` prints the card's records after its hook events). `discard` and `finish` never move.

## Common refusals

| Refusal | Do this |
|---|---|
| `Not an orchestrator` | Check your card’s role against the [write permissions for board.js verbs](#boardjs-verbs). Ask the user or the card’s assigned controller to perform a restricted operation. |
| `Not bound: …` | Run `board.js` inside the card's own session. After a takeover: `rebind --session <current id>`. |
| `Rate: at most one request per second` | board.js retries once; space your calls. |
| `Watched cards are not finished` | Accept each finished card or use `board.js transfer <id> --to <root> --reason "what remains"` to return unfinished work, then retry `ready`. |
| `Plan not approved` | Run `plan`, end your turn, wait for the user. |
| `Run paused…` | the user's Resume run continues it; open nothing meanwhile. |
| `open cap (N)` / `total cap` / `depth cap` | Finish or cancel cards first; a bigger cap needs a new `plan`. |
| `Account not signed in: …` | Use a label from `board.js accounts`. |
| `Unknown model …` / `Unknown effort …` / `Unknown permission …` | Pick from the list in the message (from `models`). |
| `Check not in workflows/checks.json: …` | Add the catalogue entry first, or name an existing one. |
| `after: no card …` | Use ids from `list`. |
| `add: this run follows a plan file…` | The plan file lists every step (unless the v1 plan enables top-level or step-level `"mayOpen": true`, F119); edit the file instead. |
| `Card … is controlled by … (…). You may board.js claim …` | Run the `claim` it names; the card is yours afterwards. |
| `Card … is controlled by … (…). Ask with board.js request-takeover …` | Run it, keep working, and wait for the answer as a message; or `send` the owner a message. |
| `Card … is the root of another run …` | Run the `claim-tree` it names, or `request-takeover`. |
| `Card … is not yours: no orchestrator opened it (the user's card)` | Outside a plan-file run, `adopt` it; otherwise `request-takeover`. |
| `adopt: this run follows a plan file…` | Use the `claim`, `claim-tree` or `request-takeover` the refusal names. |
| `adopt: card … is Done. This run's finish would merge and push its branch…` | Leave it. A Done card, or a card with a Done card under it, is not adopted; if its work is needed, ask the user. |
| `busy` / `Stop the card before cancelling it` | `stop` first. |
| `Never started successfully; use cancel, not done` | `cancel`. |
| `Acceptance checks have not passed` / `A passing judge verdict is required` | Read `show <id>`, `send` a fix, wait. |
| `Orchestrator must declare ready first` / `Descendants are not finished` | The child coordinator must finish its cards and run `ready`. |
| `ORCHESTRATION.md lists no steps…` | See the planSummary rules above. |
| `no answer yet: The board did not start on this request in <N> s. …` (exit 2) | Nothing was done and the request is withdrawn. Send it again later; if no window owns the board tell the user. |
| `no answer yet: The board started on this request over <N> s ago and has not answered. …` (exit 2) | Do not send it again: it may still be carried out. Run `list --mine` or `show <id>`; if no window owns the board tell the user. |
| `Request … is <N> s old, older than its sender waits; nothing was done. Send it again.` | Send it again. |
| `Request … was being handled when the board stopped; whether it took effect is uncertain …` | It may have been carried out. Run `list --mine` or `show <id>`; send a new request only if the work is not there. |
| Plan file: `Unknown field "x"…`, `… names no checks…`, `… is not a signed-in account`, `… "model" must be one of …` | Fix the file; the board lists every problem at once. |

## Governed plan files (v2)

Use `v: 2` with explicit `reusable`, worker `permission`, and `reviewer.permission`
when `review` is `model`. `execution` supplies the existing governed run's
`limits: {active, directChildren, depth}`, `allowed` profile references and
`defaultChild`. Choosing `provider-defaults` is explicit; strict profiles retain
their existing fail-closed provider-route checks. The reviewer uses the same
pinned default capability profile, with its separately chosen permission. The preview names each worker or reviewer that cannot start with the chosen profile.

Every step needs a `contract` with `reads`, `writes`, `artifacts`, `acceptance`
and `resources` arrays. Reads name existing repository files. Preview hashes their bytes. Run saves matching copies in the board's `plan-inputs` directory and gives each worker the location. Subsequent project edits leave the approved copies available, including binary and untracked files. For an older run, the board can recover missing bytes from the matching working file or original Git commit. If neither matches, the card names the file and the SHA-256 it needs. Writes are exact paths or directory prefixes, without globs.
Artifacts must be committed files within writes. A dependent step can read its
predecessor's artifacts through the accepted submission; do not list a future
output as an existing read input. Only the listed read inputs are pinned; these
lists do not restrict what the provider can read.

The preview approval binds the expanded cards, typed input values, check
definitions, source hashes and pinned governance. The first Run refuses changes since preview. Replaying
the same approval returns the same assignments, without dispatching again.
Set `deliveryChecks` to a nonempty list of catalogue check names, or select checks on the steps. In the second case the board runs the distinct step checks again on the integrated commit. The preview lists the final commands. Checks-reviewed plans run them after the last accepted integration. Model-reviewed plans can request them with `board.js ready`. Finish needs the passing receipt for the current, clean plan branch.
`inputs` replaces v1 `vars`: each definition has `type: "text" | "list"`, a
`required` boolean and an optional `default`. List defaults in JSON are string
arrays, and Run a plan setup edits list inputs one item per line; `each` preserves spaces and commas within their items. The `reusable`
flag is independent of whether the plan has inputs. V1 splitting stays unchanged.

An optional `contract.gate` names `action`, stable `target`, exact `candidate`
and existing `evidence` paths. **Approve scope** binds those values and the
evidence hashes to one step and one dispatch. This is an operator decision,
not device authentication or evidence of a hardware-key touch. A normal turn end leaves the attempt open for follow-up or **Record result**. The editor window that owns the board can continue the confirmed provider conversation with the same attempt, resource claims and approved action. A closed result, an unconfirmed launch, or an interrupted gated action whose outcome is unknown needs operator review before another dispatch.

Use resource names such as `named:router-wireless-window` only where serialization
is needed. The existing workflow store claims them exclusively across plans and
windows **of this repository**. Unknown or interrupted operations retain claims
until the owner records a result. This is not a distributed lock across repos or
machines.

Workers commit and `board.js submit`. The owner uses **Record result** to accept
an exact submitted commit and its artifact hashes, or records held, blocked,
failed, deferred, not-applicable or cancelled with the appropriate reason.
Blocked, deferred and not-applicable require a reason and never count as a pass.
Accepted results release dependents only after governed integration. A model
reviewer uses `board.js integrate`; a checks-reviewed plan asks the board to
integrate after acceptance. Finish remains the owner's explicit action.

Integration refuses changes outside writes, including intermediate or reverted
changes. Checks must pass at the clean submitted commit. Receipts retain artifact
hashes and commit identity after worktree cleanup; missing or stale evidence holds
dependencies. These are integration and provider permission controls, **not an
OS filesystem or network sandbox**. Keep live privileged operations out of an
unattended preparation plan. Preparing a report does not establish live device
acceptance. V2 uses governed review; the legacy standing `judge`/`scribe` plan
fields remain available in v1.
