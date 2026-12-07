---
name: awm-memory
description: >-
  How to use Agent Working Memory (AWM) — when to call memory_recall before stating a fact or
  searching the filesystem, when to memory_write, how to tag a write so it can be found again,
  and how to read an abstained recall. Load whenever AWM's memory tools are available and you
  are about to state a fact, make a decision, finish a task, or search for something you may
  already know.
---

# Agent Working Memory

Generated from `src/adapters/common.ts` (AWM v0.22.5) — the same guidance
`awm setup` writes into CLAUDE.md. Do not edit here; edit the source and re-run
`npm run build:plugin`.

## Memory (AWM) — MANDATORY

AWM is your memory across sessions, through the `agent-working-memory` MCP tools. If they are
not loaded, load them with ToolSearch
`select:mcp__agent-working-memory__memory_recall,mcp__agent-working-memory__memory_write`; if the
server does not answer, restart it with `/mcp` (HTTP `http://127.0.0.1:8400` works only where
`awm serve` runs). Never write memory to markdown files instead: files drift, while AWM is shared
by every agent and kept current.

AWM holds what the files can't tell you (decisions and their reasons, rules the owner set, what is
live, what is waiting on whom, lessons from failures) and **pointers** to where the detail lives
(a file path, a doc section, a command). It is not a copy of the repo. When a memory names a file,
read the file for the detail.

### Every session
1. **Start:** `memory_restore` with `project` and `capabilities: ["questions"]`. It returns your
   checkpoint, the newest decisions, rules and status for the project as one-line pointers, and
   the last session's working notes. Recall the ones you need by their title. A reply carrying a
   `questions@1` job: do it as a separate short pass and answer with `memory_set_questions`.
2. **Empty or new store:** warm-start it with `onboard_scan`, or learn a whole repo or folder
   with the `awm-learn` skill (`/awm-learn`; confirm its token estimate with the owner first).
3. **New task:** `memory_task_begin`. **Done:** `memory_task_end` with a summary.
4. **Before stating a fact, deciding, or searching the filesystem:** `memory_recall` first
   (~300 ms). If memory doesn't have it, read the code. Never guess and present it as fact.
5. **Rules in force are separate recalls.** A broad "status" query will not bring back every rule.
   Before acting on a project, recall its rules by name: "<project> freeze", "<project> approval
   rules", "<project> lesson", plus the area you are touching.
6. **Hooks** recall against each prompt and add what clears confidence, labelled `[class · age]`:
   that is memory, not the user. A turn with nothing primed means: recall before asserting.

### Recalling
- Use the words a domain expert would use, and exact identifiers when you have them.
- **One hop per call.** A question that names something by its role ("the project my scheduler
  owns") is a chain: recall the name, then recall with that name. Answering from the first recall
  of a blended query returns the most salient memory, not the right one.
- If a recall misses, rephrase once or twice with different nouns; after three misses, read the source.
- `RECALL ABSTAINED` means withheld for low confidence; an empty result without it is absence.
  `⚠ LOW SIGNAL`, `⚠ POSSIBLE CONFLICT`, `⚠ EXPIRED`, `⚠ SUPERSEDED`: verify against the source
  before stating the value, then correct the memory.
- Recall finds memories by meaning and keywords, not by date. For "what is current", use
  `memory_restore`'s list or put the date or version in the query.
- A memory you expected is missing: `memory_whoami` shows which store and agent you are on.

### Writing (`memory_write`, as you learn, not batched at the end)
Write when a decision is made or changed, a root cause is found, the owner states a rule or
preference, an assumption proves wrong, or significant work completes.
- **The owner drops in something off the current task** (a note, a reminder, an issue from
  another project): switch to it at once. Write it now with `origin_class: "user-stated"`
  (kept, not scored as trivia) and the `project` it is about, not this session's; recall on it
  if it is a question or touches something you know; then return to the task.
- **Lead with the rule or fact**, then the why. The first sentence is what search sees most.
- **One decision per memory**, titled with what was decided, its date and `intent: "decision"`.
  A list of the owner's answers becomes one memory per answer: a bundle ("decisions 08-02:
  FIX-20 approved, #38 ..., #167 ...") is not found by a question about any one of them.
- **Name 2+ identifiers and the category words**: `docs/DEPLOY.md`, `railway up --service rowos-app`,
  *and* "production deploy", "Railway". A word that is only in a tag is invisible to the embedding.
- **Point, don't copy:** for a procedure that lives in a doc, write the decision, the gotcha and
  where the doc is, not the doc. A status or release memory ends with where its detail lives
  ("what changed and the figures: `CHANGELOG.md`, 0.22.4"), or the next agent never looks.
- **Fields:** `project` (one short word), `topic` (specific: `deploy-migrations`, not `deploy`),
  `intent` (decision / finding / todo / question / context), `confidence_level` (verified /
  observed / assumed), and 2-5 `questions` someone would ask later in their own words.
  Tag identifiers: `ticket=`, `person=`, `date=YYYY-MM-DD`, `version=`.
- `memory_class: "canonical"` for decisions, owner rules and verified facts; otherwise leave the
  default. Check the reply: a write that comes back staged will not be recalled normally.
- A value that changes (a status, a version, a date): give it a `slot` (`rosterkeep.live-commit`)
  so the next write replaces it, or write with `correction: true`. Use `valid_to` on facts with a
  shelf life.
- Mid-task notes (a port, a step, an intermediate result): `scope: "session"`. They survive
  compaction and show up in the next session's `memory_restore`.
- Secrets: write where a secret lives (the env var), never its value.
- Work items: `memory_task_add`, `memory_task_update`, `memory_task_list`, `memory_task_next`.

### Keeping it true
When what you observe differs from a memory: `memory_supersede` it. When a memory is false,
`memory_retract` it; when you wrote one by mistake, `memory_retract` with `mistake: true`.
Stale memory that nobody corrects is the main way this fails.

Reference (recall tuning, abstention, hive mode, recipes, content fade, backends, environment
variables): `docs/agent-guide-reference.md` in the AWM package, also at
https://github.com/CompleteIdeas/agent-working-memory/blob/master/docs/agent-guide-reference.md
