# Changelog

## 0.22.7 (unreleased) — a pronoun no longer pulls recall toward the most-used memories; Ettin at full precision

- **A question with a pronoun is searched as asked.** Since 2026-03-24, a query containing it,
  that, this, they, there, he, she, his, her or their had the tags of the store's ten most-used
  memories appended (on a work store: "equihub sprint-status hive coordination"). Those words
  pulled search and the re-ranker toward the store's most popular memories, whatever was
  asked: one sprint-status memory took first place on 9 missed test questions. It fired on 35%
  of the decision questions and 28% of the natural-language ones. Removed.
- **The natural-language re-ranker runs at full precision.** New `AWM_RERANKER_DTYPE_NATURAL`,
  default `fp32`, for Ettin-17m only; MiniLM, which scores keyword lookups, stays at `q8`
  (`AWM_RERANKER_DTYPE`), because at fp32 it lost 2 identifier and 1 topic question. Costs
  about 56 ms per natural-language recall and a larger first download. `q8` restores 0.22.6.
  A calibrated abstention gate now records this precision and refits after a change.
- **Measured** on the real-store snapshot, end to end, first place / top 3:
  decisions 56.7% / 66.7% -> 62.5% / 74.2% (+7 / +9 of 120), natural-language questions
  48.5% / 67.0% -> 59.3% / 72.7% (+21 / +11 of 194). On a copy of the live store (offline
  re-scoring of the same candidate pools): decisions +6 / +5, natural language +11 / +11.
  Identifier and topic lookups unchanged. Method, the models that were tried and did not win
  (ColBERT late interaction, Ettin-32m, inference-free sparse, recency and popularity priors):
  `tests/realstore-eval/bakeoff/`.

## 0.22.6 (2026-12-07) — shorter guidance, a recent-memories list, daily backups from the MCP server, and a safe retract

- **Shorter agent guidance.** The block `awm setup` writes into CLAUDE.md / AGENTS.md / Cursor
  rules, and the plugin skill, goes from 33 KB to 5.3 KB. It keeps everyday use (restore,
  recall, write, keep it true) and says what AWM holds: decisions, rules, status and lessons,
  plus pointers to the files with the detail. The full text moves to
  `docs/agent-guide-reference.md`, now shipped in the package. Measured on 36 sessions
  recovering two real projects from stores cut to a past moment: the same scores within noise
  at 26-63% fewer tokens and about 17% lower cost per session.
- **`memory_restore` lists recent memories.** The newest decisions, rules and lessons, then
  status, as one-line pointers (date, title, id), plus the previous session's working notes.
  Ordered by date, not by ranking, in a 14-day window anchored on the newest memory. Pass
  `project` to limit it to one project (falls back to all when nothing is tagged with it);
  `AWM_RESTORE_DIGEST=0` turns it off. On the RosterKeep recovery it raised the briefing score
  from 7.3 to 10.3 of 11 and brought back all four rules in force in every run, where recall
  alone found 1.3 of 4: broad queries rank older memories first.
  Without `project`, the list takes the project from the working folder when the store ties
  that folder clearly to one project: the memories that mention the folder's name, or carry it
  as a tag, vote with their project tags, and the winner needs 5 votes and half of them (on a
  real store: `rowing-crm` -> RosterKeep, `AgentWorkingMemory` -> AWM, a parent folder
  holding many projects -> none). When no project is known it shows the three most recently
  active projects, at most 4 rules and 3 status lines each, so one busy project cannot crowd
  out another's rules.
- **Older rules still in force, and open items.** For a project-scoped list, `memory_restore`
  adds the rules older than the 14-day window that a burst of new decisions would push out
  (titles that state a rule first, then the owner's own words, then the newest; at most 8), and
  the open to-dos and questions of the last 45 days not shown elsewhere (at most 6). Measured on
  the 2026-12-06 instruction A/B: with the short guidance, briefings missed area rules such as
  staging data and secret rotation (RosterKeep 7.46 vs 8.25 of 11); these are the memories the
  two lists bring back.
- **The MCP server backs up the store.** Until now only `awm serve` took backups, so a store used
  only through `awm mcp` (the usual Claude Code setup) had none: the live 26,000-memory store had
  gone without one. `awm mcp` now takes a verified daily copy (`VACUUM INTO` on a worker thread,
  `quick_check` on the copy) into `backups/`, keeps the newest 5 and leaves every other file
  there alone; several sessions on one store share it through a lock. On the live store: 7.1 s
  per copy, the server's own thread stalled at most 68 ms. The old SQLite page-by-page backup
  restarts on every concurrent write and never finished on a busy store. `awm serve`'s prune now
  removes only its own `memory-YYYY-MM-DDT…` files, and restore picks the newest backup by time.
  `AWM_BACKUP_INTERVAL_HOURS` (24, `0` = off) and `AWM_BACKUP_KEEP` (5).
- **The prime hook skips repeats** (hooks 0.22.6; re-run `awm setup` to install). A loop sends the
  same prompt every tick, and priming it again re-injected memories still in context: on
  2026-12-06, 52% of prime tokens went to prompts repeated 20+ times. A prompt the session
  already primed in the last two hours is skipped, and background-task notifications are not
  primed at all.
- **Retract fixes** (a real incident: retracting a note that had superseded a memory with 160
  edges left that memory superseded and lowered confidence on 87 memories):
  - retracting a memory now makes the memory it superseded current again, unless something
    else has superseded it since;
  - the 20-memory cap counts every memory penalised, breadth-first, each once (it counted
    only the memories it recursed into, so a hub passed the penalty to all its neighbours);
  - the penalty no longer travels along supersession (`causal`) or `temporal` edges;
  - `memory_retract` and `POST /memory/retract` take `mistake: true` for a memory written by
    mistake: it is removed and nothing else is penalised.
- **What the person tells you is kept.** A note dropped in mid-task ("Jerry prefers a text",
  "the coaches meeting moved to Thursday") has none of the signals the write gate rewards: on a
  real store six such notes scored 0.07-0.08 and were kept at confidence 0.27, tagged
  `low-salience`, to fade if nobody asked. `origin_class: "user-stated"`, which was only
  logged, now gives a working memory a 0.5 salience floor: active, confidence 0.45, not
  canonical. The same six notes came back first when asked in plain words. The guidance tells
  the agent to switch to such a note at once, write it under the project it is about (not
  the session's) and return to the task.
- **AWM now records which recalls were used (ranking unchanged by default).** Each return of a
  memory raises its rank and confidence, used or not: on the live store "AgentSynapse
  architecture overhaul v2" had been returned 1,565 times and used 0 times. A new `use_count`
  counts recalls that were used (explicit feedback, or implicit credit that names the memory).
  An existing SQLite store gets the column once, in one transaction at first start (485 ms on a
  26,074-memory store): returns from before its usage tracking began are kept, later returns
  count only when credited. **Ranking still reads every return by default.** On a copy of the
  2026-12-07 live store, ranking by use made no measurable difference (recent decisions 45.0%
  first either way, top 3 59.2% -> 60.0%; natural-language 42.8% -> 42.3% first; the frozen
  snapshot unchanged), so it waits for weeks of clean usage data. `AWM_RANK_COUNT=used` turns it
  on: ranking reads `use_count`, and a return no longer raises confidence.
- **Implicit credit names the memory.** A bare year, a month or day name, or the memory's own
  project name no longer counts as evidence of use: a third of the live store's credits
  (13,174 of 39,084) rested on such words, 328 of them on "2026" plus "EquiHub".
- **Guidance: one decision per memory.** On the recent-decisions fixture, memories bundling
  several decisions came first 1 time in 6, single decisions 56 times in 84.
- **Redaction:** a UUID written right after a credential word in prose ("account token
  6c3e…") is masked. Railway tokens are UUIDs with no prefix, and only the `NAME=value` form
  was caught.

## 0.22.5 (2026-11-16) — documentation reviewed against the code

A full review of every page against `src/` and the 0.22.4 measurements; each finding was
checked in the code before it was fixed. No change to how recall ranks.

- **Agent guidance** (the block `awm setup` writes into CLAUDE.md / AGENTS.md, and the plugin
  skill): removed `mode: "exploratory"` (`memory_recall` has no such parameter, so it did
  nothing); the HTTP fallback is described as available only where `awm serve` runs; topic is
  a ranking signal, not a filter; questions lift natural-language first place 48.5% -> 53.1%;
  the three retrieval settings are code defaults; the experimental Postgres backend is named.
- **Plugin hooks match `awm setup`:** Stop runs `awm-used.cjs` (implicit feedback, 0.20)
  instead of an echo, and the database-change reminder fires after PowerShell as well as Bash.
- **22 tools everywhere:** the Desktop bundle description, the marketplace entry and
  `awm plugin` said 19.
- **`memory_recall`'s `limit` description** gave the cross-encoder pool as max(limit*4, 40);
  it is max(limit*4, 32).
- **`RECALL_FLAGS`** gains 30 settings that change what recall returns (model choices, floors,
  shortlist, sub-knobs, gate settings), so a benchmark run that sets one says so.
- **Dockerfile:** models cache on the `/data` volume (`HF_HOME=/data/models`), so a recreated
  container does not download them again.
- **Docs:** quick start (doctor check, first write and recall, log at `~/.awm/awm.log`),
  `llms.txt` (q8 is the default reranker precision, current latency, the writing features),
  `reference.md` (all 32 HTTP routes, 66 more environment variables, salience weights, write
  response codes, the recall pipeline table), architecture and feature pages, claims and
  benchmarks (provenance at 0.22.4), setup and operations pages (containers need `AWM_BIND`
  and `AWM_API_KEY` to be reachable; paths; `awm export`), README and the docs index.
- **Known, not fixed in this release:** `awm serve`'s integrity restore copies the newest
  backup, which is the copy of the database taken at that same startup; and the default model
  cache sits inside the installed package, so an `npm i -g` upgrade most likely downloads the models
  again (read from the code, not measured) (`AWM_CACHE_DIR=~/.awm/models` avoids it).

## 0.22.4 (2026-11-15) — first place goes to the right memory more often; published numbers corrected

- **A sure cross-encoder now decides first place.** Since 0.21.1 the final order has blended the
  cross-encoder with the fused BM25 + vector rank. The cross-encoder's sigmoid scores saturate
  near 1, so the blend's small slice of first-stage rank (5% on keyword queries) could outvote it
  even when it was clearly sure: 0.99 against 0.95 looks like a 0.04 gap but is a logit gap of
  1.7. First place is now chosen by a rule (`src/core/blend-rule.ts`); places 2+ keep the
  blend's order, which ranks them better than the cross-encoder alone:
  - the cross-encoder is sure (top-two logit margin ≥ 1 keyword, ≥ 1.5 natural) → its #1;
  - otherwise, on a keyword query, the #1 of the same blend with the vector rank counting a
    quarter, unless both BM25 and vector rank the candidate in their top two (on near-template
    corpora the blend's wrong first places were mostly the vector channel's #1: 72 of 107);
  - otherwise the blend's #1, as before.
- **Measured, same pools, 0.22.3 → 0.22.4 (success@1):** identifier 93.8 → **95.4** (all 1,316
  queries; the 300-probe bench page: 93.3 → 95.0), topic 96.0 → **96.2**, natural-language 47.9 → **48.5** (52.6 → **53.1**
  with questions), public synthetic benchmark 38.8 → **52.8** (seed 99: 35.3 → **47.5**), long
  memories 72.9 → **77.1**; the temporal suite equal or up. No suite's success@1, @3 or @5
  dropped. The offline study that chose the rule is `tests/realstore-eval/blend-study.ts`
  (rules fitted on half the questions, checked on the other half).
- **The opt-in gate's decisions are unchanged.** It reads its features from the blend's order,
  the one its thresholds were fitted on, and calibration labels a probe correct by that same
  memory (`gateTopId` on the first result). Scoring the new first place instead had shifted its
  thresholds and its decisions (never-stored withheld 50 → 49). Re-measured against the v0.22.3
  tag on both snapshots: identical thresholds and identical answer / low / withhold counts on
  every population; it now withholds 1 of 718 correct keyword answers (1 of 712 before) and 3
  of 103 correct natural ones (2 of 102).
- **Settings:** `AWM_BLEND_SURE=off` restores 0.22.3 exactly. `AWM_BLEND_SURE_KEYWORD` (1),
  `AWM_BLEND_SURE_NATURAL` (1.5), `AWM_BLEND_VEC_KEYWORD` (0.25) and `AWM_BLEND_AGREE_RANK` (1)
  tune it. All are in `RECALL_FLAGS`, so a benchmark arm names them, as are the entity-alias
  flags from 0.22.3, which had been left out.
- **Published numbers corrected.** A full benchmark re-run on 0.22.3 found three figures that do
  not reproduce:
  - the gate withholds **50 of 73** never-stored facts, not 58 (66 in the 0.21.0 notes); the
    same at the v0.22.0 tag, so it was never reproducible as published;
  - on natural-language questions with the questions index it withholds **2 of 102** correct
    answers, not 10 of 97, and answers 88 of 97 questions whose fact was deleted;
  - the public benchmark had fallen from 56.3% to 38.8% first and long memories from 87.5% to
    72.9%, both with the 0.21.1 blend, which is what this release fixes. With the 2026-10-08
    configuration the public corpus still scores 56.5%, so the instrument is sound.
- **New:** `onBlendInputs` on the activation query (test hook) and `BLEND_DUMP=<file>` in the
  real-store, long-memory and temporal runners record what the final blend saw, for offline
  study.

## 0.22.3 (2026-11-13) — awm-learn surveys before it reads; everything about a name

- **`awm-learn` starts with a survey.** `ledger.mjs survey <path>` works out, in about a second and
  without a model, what kind of corpus this is and what each file is:
  - a **role**: source, test, migration, decision record, requirement, minutes, policy, plan,
    changelog, reference, guide or chapter;
  - an **authority** score;
  - **dates** from git and from the document itself;
  - the line numbers of **decision markers**: why-comments, TODO/HACK, ticket ids, and
    "Decision:", "Action:" and "Status:" lines.

  PDFs and Word files count as documents to read. Likely-sensitive material (a `medical/` or
  `backups/` folder, an export) is held back unless `--allow-sensitive`. Status flags are taken
  only from where authors state them, never from code that mentions them.
- **The plan uses it.** Units are ranked by what records decisions, with superseded, archived
  and draft material last. `--order chronological` learns dated minutes and decisions oldest
  first. `next` hands each unit out with its role, authority, date, marker lines and recent
  commit subjects (merges excluded).
- **The cost estimate counts overhead.** About 9.5k tokens a unit, calibrated on the first full
  run, which used 2.5 times the old estimate. `done --tokens N` records the real cost, and
  `status` compares it to the estimate.
- **The skill reads each role with its own playbook,** reconciles with the whole project's
  memories before writing, ranks conflicting sources by the owner's word, then authority, then
  date, folds tests into their module, pairs the words on screen with the code's words in the
  glossary, and gives workers their own areas. Its self-test now scores "answered" (any correct
  memory in the top 3) as well as "target found". Re-scored this way, the first run answered 17
  of 20, not 12.
- **Three rules from re-learning the same repo.** The new skill learned the pilot repo again, three
  times, each time on a copy of the store with the first run's memories set aside:
  - **Every memory title starts with the product's name.** The first re-run's titles mostly left
    it out, and with the name in the question it answered 14 of 30 fresh questions, against the
    first run's 24.
  - **Only this run's memories count as coverage.** Older notes are not.
  - **Each memory states one fact,** in about 500–1,000 characters. When told to reconcile, the
    second re-run grew one memory per area instead (median 1,181 characters).

  The third re-run matches the first run and puts the right answer first more often. On 30
  fresh questions written from the code, the third re-run answered 22 without the product's
  name and 24 with it. The first run answered 20 and 24. The right answer came first 19 times
  without the name, against 15. Its token estimate ran 1.37× low, against 2.5×. The gaps are
  within judge noise (about ±2). [Details](docs/awm-learn.md).
- **Fix: a memory could supersede itself and vanish.** A write close to an existing memory is
  merged into it and returns that memory's id. A supersede from the old id to that id then marked
  the memory superseded by itself, which hid it from recall. Each storage backend
  (`supersedeEngram`) now ignores it. `POST /memory/supersede` returns 409, `memory_supersede`
  says nothing was superseded, and a batch write skips its `supersedes` link.
- **Fix: slices of a large file are named after the section they start in.** The name used to
  come from the first heading inside the slice. Slice unit ids change, so a ledger made before
  0.22.3 re-learns those slices once on its next refresh.
- **`memory_about`: every memory about one person, organisation or thing, oldest first.**
  `memory_recall` returns the few memories that best match a question's wording, so the ninth
  memory about someone never shows. `memory_about` (MCP) and `GET /memory/about` (HTTP) return
  all of them from the entity index, ordered by `valid_from` when set, else write time:
  - a name resolves by exact key (`person:jenna park`), then the agent's alias, then the exact
    value after `key:` ("jenna park"); otherwise close names come back as candidates;
  - a name that could mean two entities (two Jennas) comes back as candidates, never merged;
  - superseded memories are shown as history; retracted, staged and evicted ones are left out;
  - `limit` keeps the newest, and the reply says how many older ones were left out.

  `contact=` joins the indexed keys, for the people an agent's user deals with, apart from
  `person=`.
- **`memory_alias`: other names for an entity.** Add, move, list and remove "Jenna", "Jenna Park"
  → `contact:events@harborhotel.example`; also `POST`/`DELETE /memory/alias` and
  `GET /memory/aliases`, and `memory_write` takes `aliases` (with `alias_for` when the write
  names more than one entity). Aliases are now **per agent**: the D9 table keyed them globally,
  so one agent's "jenna" redirected another's lookup. Existing rows become shared aliases
  (agent `''`); the migration is idempotent on SQLite, PGlite and Postgres. Tool count 20 → 22.
- **Lowercase names in ordinary questions, opt-in.** `AWM_ENTITY_ALIAS_MATCH=1` matches
  lowercase 1–3 word phrases ("the gala", "jenna") exactly against aliases and name-like entity
  values (longest name wins, so "jenna liu" does not also pull in whoever "jenna" is) and feeds
  them to the existing guaranteed-audition path. **Alone it changed nothing** on the new eval:
  the cross-encoder reads only the passage, so it cannot connect "jenna" to a memory that says
  "the events manager". `AWM_ENTITY_ALIAS_PASSAGE=1` adds the matched name to that memory's
  rerank passage (`[about jenna]`), with no score boost. Measured on `tests/entity-eval`
  (68 synthetic memories, 56 questions): questions that name only the entity, success@5
  68.8 → 100 and success@1 31.3 → 68.8; specific questions success@1 87.5 → 92.5; 0 of 52
  matched entities wrong; a look-alike sender never matched. `npm run bench`: identifier,
  category and temporal accuracy unchanged, but the flags fired on only 25 of 1,316 and 2 of
  450 probes (the snapshot has no aliases). **Both stay off by default** until a real workload
  (MWA's mailboxes) confirms the gain.
- **Fix: a write merged into an existing memory lost its entity tags,** so the entity index
  missed the merged fact. They are now indexed onto the memory that holds it.
- **Fix: PGlite entity-index calls could run before the store finished opening.**
- Tests: `tests/skills/awm-learn-ledger.test.ts` (8), `tests/core/supersede-self.test.ts` (2),
  `tests/entity-about.test.ts` (22), `tests/entity-index-recall.test.ts` (+3); eval
  `tests/entity-eval/runner.ts`.

## 0.22.2 (2026-11-04) — setup installs awm-learn and tells the agent when to use it

- **`awm setup` installs the `awm-learn` skill** into `~/.claude/skills/awm-learn/` (a project
  setup: `.claude/skills/`), copied from the copy the plugin ships. Before this only plugin
  users had it. A re-run upgrades a copy setup wrote and leaves alone one you edited: a
  `.awm-skill.json` record of what it wrote tells the two apart. `--no-instructions` skips it.
- **The installed guidance names the skill.** Lifecycle step 1 now says to use `/awm-learn`
  to learn a whole repo or folder (a new project, or one whose recall keeps missing), to
  confirm its token estimate with the owner first, and to run it again to refresh what
  changed. **Re-run `awm setup --global`** to get both.
- **Docs.** New page, [`docs/awm-learn.md`](docs/awm-learn.md): what the skill does, the first measured run
  (374 files, about 10 minutes, 344 memories, 12 of 20 self-test questions in the top 3, tokens
  2.5 times the estimate) and its limits. The README opening, the docs site, the decision-maker
  brief, the FAQ, the how-to, the quickstart, the plugin guide and `llms.txt` all cover it. The
  README and the plugin guide said 19 memory tools in three places; the server has 20.

## 0.22.1 (2026-11-04) — query expansion off everywhere, and a smaller first download

- **Query expansion is off on every path.** The engine default was already off, but MCP
  `memory_recall` defaulted `use_expansion` to `true`, and `memory_task_begin`, the restore path
  and the HTTP context route forced it on, so the published benchmarks did not measure what MCP
  callers got. Measured 2026-11-02 on the three realstore suites (store with questions, k=3),
  expansion on vs off: top-1 identical (natural-language 52.6%, topic 96.0%, identifier 93.8%,
  n = 194 / 450 / 1,316), and the topic suite ran 268 s vs 168 s, about 220 ms more per short
  query. On a sample of 120 topic queries flan-t5-small returned the query itself, plus a full
  stop, every time. `AWM_DEFAULT_EXPANSION=1` or a per-call `use_expansion: true` turns it back on.
- **The expander no longer downloads or loads unless expansion is on.** A fresh install now
  fetches ~175 MB (134 MB embedder + 23 MB MiniLM + 17 MB Ettin, both int8) instead of ~550 MB,
  and each process holds one model fewer. The docs also claimed ~600 MB with a 92 MB fp32
  MiniLM; the int8 file has been the default since 0.19. Corrected throughout.
- **Larger expanders tried quantized, none adopted:** flan-t5-small q8 (95 MB) produced
  unrelated text ("architecture pull-based beats" → "a symphony"); flan-t5-base q8 (275 MB)
  echoed the query, 357 ms; LaMini-Flan-T5-248M q8 (275 MB) wrote sentences about the query,
  480 ms. The queries are project jargon that a general model has no synonyms for.
  `AWM_EXPANDER_MODEL` and `AWM_EXPANDER_DTYPE` are new, for measurement.
- **Larger quantized rerankers measured, defaults unchanged.** Natural-language top-1 on the store
  with questions (n = 194): Ettin-17m 52.6% at ~340 ms p50, Ettin-32m 54.1% at ~730 ms, Ettin-68m
  58.2% at ~1.6-1.9 s; re-ranking only 16 candidates with 68m gives 53.1% at ~1.1 s. Topic stays
  96.0% with every one. MiniLM-L-12 (keyword) scored 93.8% on identifiers, one query below L-6, and
  ran slower. Ettin-68m is available today with `AWM_RERANKER_MODEL_NATURAL=cross-encoder/ettin-reranker-68m-v1`.
- **Fix:** with expansion on, the expanded query replaced the search string and dropped the
  alias terms added just before it (`src/engine/activation.ts`).
- **New skill: `awm-learn`.** Point it at a repo or folder (code, a manuscript, a docs tree, a
  data folder) and it learns the whole thing into memory, resumably. It plans the work with a
  model-free ledger (`skills/awm-learn/scripts/ledger.mjs`). The ledger lists the files through
  `git ls-files`, skips dependencies, build output, binaries and secrets, and groups the files
  into units. It reads the most important units in full and skims the rest within a token
  budget, prices the run before reading anything, and lets several agents claim units in
  parallel. `refresh` re-hashes the files and queues only what changed. The skill writes map
  memories first, then 0-8 memories per unit, each with natural questions, then cross-cutting
  flows. It tests its own recall and interviews the owner only on what the files can't answer.
  It ships in the Claude Code plugin; the plugin build now copies hand-written skills from
  `skills/`. First full run (a 374-file API, 97 units, 5 parallel agents, about 10 minutes):
  344 memories, 12 of 20 newcomer questions answered in the top 3. It used about 2.5 times the
  planned tokens, so treat the estimate as a floor. The run added slicing of very large files
  at their section headings, grouping of flat folders by file-name family, and a lock so
  parallel agents can't overwrite the ledger.
  Planning takes about a second: the AWM repo plans as 493 files in 146 units, about 713k tokens
  at the default depth (1.48M to read everything); NovelForge as 416 files in 114 units.
  The ledger lives outside the target, in `~/.awm/learn/<project>/`.

## 0.22.0 (2026-11-01) — memories carry the questions they answer, and natural questions get their own re-ranker

### Behaviour changes — read before upgrading

- **A second cross-encoder downloads on first use.** Natural-language questions are now re-ranked
  by Ettin-17m (`cross-encoder/ettin-reranker-17m-v1`, Apache-2.0, a 17 MB int8 file picked for the
  CPU: `model_quint8_avx2` on x64, `model_qint8_arm64` on ARM); keyword lookups keep MiniLM.
  `AWM_RERANKER_MODEL_NATURAL=off` goes back to one model for every query.
- **Recall order changes for natural-language questions** (keyword lookups too, slightly — see
  the table). Recall time is unchanged: about 300 ms at the median for both, measured back to back.
- **Recalibrate the opt-in gate** (`awm calibrate`) if `AWM_ABSTAIN_GATE=calibrated` is set. A gate
  model now records the re-rankers it was fitted on and stands aside (reported once per agent)
  when they differ, so a 0.21 model is not used until it is refitted.
- **SQLite stores rebuild their keyword index once** on first open (a new column for questions and
  a second index; nothing is lost — the rebuild reads the memories table). Postgres and PGlite
  gain the column and a `fts_q` index, backfilled once.
- **Re-run `awm setup --global`** (and refresh the plugin) for the new guidance: write
  `questions` and `slot`, and declare `capabilities: ["questions"]` on `memory_restore`.
- **Nothing is required of agents.** A store without questions recalls as before, plus the new
  re-ranker. Questions help only once memories have them — written with the memory, or backfilled
  through the hand-off below.

### Questions a memory answers

`memory_write` (MCP and HTTP) takes `questions`: up to five natural questions the memory answers,
the way someone would ask later without remembering its wording, file names or IDs. They are
trimmed, de-duplicated, capped at five, redacted like content, and merged onto whichever memory
ends up holding the fact (create, reinforce or supersede). The reply says how many were indexed.

They are indexed **for keyword search only**, and only natural-language questions search them —
measured on the real-store snapshot with questions written for every memory:

| | identifier: first / top 5 / MRR | topic: first / top 5 / MRR | natural-language: first |
|---|---|---|---|
| 0.21.1 | 93.3 / 98.7 / 95.8 | 96.0 / 98.7 / 97.3 | 45.4 |
| questions, one shared index | 92.3 / 98.3 / 95.2 | 95.8 / 98.7 / 97.1 | 50.0 |
| **questions, a second index only natural questions search** | **93.3 / 98.7 / 95.8** | **96.0 / 98.7 / 97.3** | **50.0** |

Questions are never embedded (in the vector they cost topic questions 9.6 points) and never shown
to the cross-encoder. With questions on at least half the candidate pool, a natural question
blends the cross-encoder at 0.5 instead of 0.85 (`AWM_BLEND_QUESTIONS`). Full measurement:
`docs/abstention-signals-2026-10-30.md` §9–11.

**Who writes them.** The installed guidance asks agents for 2–5 questions per write. For memories
that have none, a host with its own model can do the work (below). AWM itself calls no hosted
model. An embedded generator was measured and not built: Qwen2.5-0.5B's questions lifted
natural-language recall by 1.0 point where Claude Haiku's lifted it by 6.2.

### The capability hand-off: the host's model backfills questions

A host declares `capabilities: ["questions"]` on `memory_restore`. From then on, the
`memory_restore` and `memory_task_end` replies carry a `questions@1` job: up to five of the
agent's own current memories with no questions, most recently used first. The host answers with
the new **`memory_set_questions`** tool (20 MCP tools now); the same clean-up and redaction apply,
and the reply reports coverage. Hosts that embed AWM as a library use the same pieces directly:
`getEngramsMissingQuestions(agentId, limit, { excludeTags })`, `questionCoverage(agentId,
{ excludeTags })`, `attachQuestions()` (which redacts on any store) and `renderQuestionJob()`.
MWA is the first such host (opt-in `MWA_QUESTIONS=on`).

### Natural-language questions get their own re-ranker

Ettin-17m scores natural-shaped queries (`src/core/query-shape.ts`); MiniLM still scores keyword
lookups. Ettin's scores saturate near 1, so its **rank** in the pool is blended with the fused
BM25 + vector order, at 0.7 (`AWM_BLEND_NATURAL_RANK`). Measured as a normal install (only the
files the model's repository ships), k=3:

| | natural-language: first | topic: first | identifier: first |
|---|---|---|---|
| store with no questions, MiniLM only (0.21.1) | 45.4 | 96.0 | 93.3 |
| store with no questions, **Ettin for natural questions** | **47.9** | 96.0 | 93.3 |
| questions on every memory, MiniLM only | 50.0 | 96.0 | 93.3 |
| questions on every memory, **Ettin for natural questions** | **52.6** | 96.0 | 93.3 |

No identifier or topic query in these fixtures is natural-shaped, so Ettin never scores them
(an earlier note of 93.8% identifier compared the full 1,316-query set with the 300-query sample).
The published benchmark (no questions in its
store) is unchanged: 93.3% / 96.0% first. Identifier recall p50 was 384 ms with Ettin on and off
in a back-to-back run; the published benchmark run measured 438 / 375 ms (identifier / topic).

A natural model that fails to load falls back to MiniLM, reported once. The model daemon loads
both.

**Correction.** 0.21.1 said Ettin-17m was "about 3× slower on CPU even quantized". Measured back to
back on the same machine it is not slower (about 300 ms recall median either way); the earlier
gap was machine load.

### Slots: a newer value replaces the old one without its id

`memory_write` takes `slot`, an entity and attribute such as `"rosterkeep.deploy-command"`. A
later write to the same slot (same agent and memory class) supersedes the current holder through
the existing supersede path, trust check included. An older fact (earlier `valid_from`) is kept as
history, never as the current value, so a late retry cannot roll a value back; a slot write never
merges into a memory by concept; `supersedes_slot: false` keeps a deliberate second fact. HTTP
takes the same fields. Slot inference is not in this release.

### The calibrated gate: a model per query shape

The opt-in gate (`AWM_ABSTAIN_GATE=calibrated`) now fits a separate model for natural-language
questions, practising on the questions stored with memories, when at least a quarter of the
agent's memories have them. On natural-language questions it withholds **10 of 97** correct
answers instead of 21 of 88 (24%), at the cost of withholding 23 instead of 60 of 97 deleted facts
— Robert's choice: lose fewer answers. Keyword behaviour is unchanged (1 of 712 correct withheld,
58 of 73 never-stored). An eight-signal feature set was measured and is not the default
(`AWM_GATE_FEATURES=2`). Ledger: `docs/abstention-signals-2026-10-30.md` §14.

### Measured, not built

- **An answer-check model as a gate signal.** Reading a QA model's no-answer score lifted the
  natural-language deleted-fact ceiling from 0.827 to 0.840 (MiniLM, 86 ms) and 0.845 (DeBERTa-v3-base,
  about 655 ms) against a 0.88 bar. The limit is documented in `docs/abstention.md`.
- **Profiles that trade speed for accuracy.** Nothing slower passed; the Ettin re-ranker became
  the default instead.

### Also

- `npm run bench` publishes the **stale top-1 rate** — recalls whose first result is a superseded
  or retracted memory: 0 of 300 identifier and 0 of 450 topic queries, against 8.3% / 14.7% for
  plain BM25 and 14.3% / 32.4% for plain vector search over the same store.
- A recent-decisions fixture (120 decisions, `tests/realstore-eval/decisions-eval.ts`) now guards
  any change to decay or recency: 52.5% first; neither recency nor questions moved it.

## 0.21.1 (2026-10-31) — recall ranks natural questions as well as plain search, and every published number rises

### Behaviour changes — read before upgrading

- **Recall order changes.** The candidates reaching the cross-encoder, and how its score is
  combined, are new (below). Measured better on every fixture; a recall can still return a
  different first result than 0.21.0. `AWM_PRESELECT=composite`, `AWM_RERANK_POOL=40` with
  `AWM_TOPN_MIN=0`, and `AWM_BLEND=off` restore each piece.
- **Recall is slower at the median:** about 12–21% depending on the measurement (32
  cross-encoder pairs instead of 24).
- **Recalibrate the opt-in gate.** It reads cross-encoder scores, and their distribution moved:
  run `awm calibrate` after upgrading if `AWM_ABSTAIN_GATE=calibrated` is set.
- **Consolidation no longer rewrites the same pattern synthesis each cycle.** Existing duplicates
  stay until they fade; nothing is deleted.
- **A reranker that fails to load is reported** once on stderr, and an `AWM_RERANKER_MODEL`
  without a quantized file now loads at fp32 instead of failing silently.

### Recall: a fused shortlist, a 32-candidate pool that is real, and a blended final order

Measured on the frozen real store at k=3 (`npm run bench`, `docs/benchmarks-current.md`;
natural-language from `tests/realstore-eval/stage-diagnose.ts`):

| | identifier (300): first / top 5 / MRR | topic (450): first / top 5 / MRR | natural-language (194): first |
|---|---|---|---|
| 0.21.0 | 92.7 / 97.3 / 94.9 | 92.7 / 96.9 / 94.6 | 41.2 |
| this release | **93.3 / 98.7 / 95.8** | **96.0 / 98.7 / 97.3** | **45.4** |

Three changes in `src/engine/activation.ts`, each measured separately
(`tests/realstore-eval/stage-diagnose.ts`, `blend-offline.ts`):

- **The shortlist is never shorter than the rerank pool, and the pool is now
  max(k×4, 32).** At k=3 the cut before the graph walk was 3×8 = 24, so the documented
  40-candidate cross-encoder pool was really 24. On natural-language questions the right
  memory died there in 41 of 194. Measured at 24 / 32 / 40 candidates: natural-language
  44.3 / 45.4 / 45.9, topic 95.3 / 95.8 / 95.8, identifier 93.2 / 93.3 / 93.4. 32 it is.
- **The shortlist is chosen by reciprocal-rank fusion** of the BM25, vector and composite
  ranks, not the composite alone. With 32 candidates, the right memory reaches the
  cross-encoder in 87% of natural-language questions (was 71%).
- **The final order blends the cross-encoder with the fused rank** (a convex combination, times
  the stale penalty). The cross-encoder used to decide alone, and on natural-language questions
  it picked worse than plain fusion (42% vs 45%).
- **The blend weight is routed by the query's shape** (`src/core/query-shape.ts`): a natural
  question blends at 0.85, a keyword lookup at 0.95. With one weight of 0.85 the published
  identifier sample dipped to 91.7% — 15 exact lookups lost first place to a near-duplicate the
  fused rank lifted, 12 gained — while keyword lookups rank best when the cross-encoder decides
  almost alone. Routed, every published number rises.

**It costs recall time:** the cross-encoder scores 32 pairs instead of 24. Interleaved per query,
a recall took about 21% longer than 0.21.0 at the median (40 candidates cost 44%); the benchmark's
own medians rose from 330 / 328 ms to 387 / 366 ms (identifier / topic).

`AWM_PRESELECT=composite`, `AWM_RERANK_POOL`, `AWM_TOPN_MIN`, `AWM_BLEND=<weight>|off` (the
natural-question weight) and `AWM_BLEND_KEYWORD=<weight>` restore or tune each one.
The calibrated gate reads reranker scores and should be recalibrated (`awm calibrate`).

**What this does and doesn't say.** On natural-language questions AWM now ties plain
BM25+vector fusion over the same current memories (45.4%) rather than trailing it; it does not
beat it. On identifier lookups plain BM25 still leads (95.7% vs 93.3%); on topic questions AWM now
leads it (96.0% vs 91.6%). AWM's lead over a plain vector database comes from knowing what is current: over the
raw store, with superseded memories still in it, BM25 scores 35.6% and fusion 32.5% on the
same questions.

Also, for `AWM_RERANKER_MODEL`:
- a reranker that fails to load is reported once on stderr instead of silently leaving recall
  unranked, and one that scores every pair as a failure now raises instead of returning zeros;
- a model with no quantized ONNX file loads at fp32 instead of failing;
- cross-encoders whose ONNX is only the backbone (the Ettin rerankers) get their
  sentence-transformers scoring head (`src/core/st-head.ts`). Ettin-17m is better on
  natural-language questions (up to 51.0% with a rank-based blend) but about 3× slower on CPU
  even quantized, and its saturated scores need a rank blend this release does not ship, so it
  stays an experiment, not a default.

Tried and not adopted: the bge query instruction (no gain once the reranker runs),
the reranker reading each memory's prefix (NL 39.2%), EmbeddingGemma-300m as the embedder (NL
+3.6 dense-only but identifier −2.6 and topic −4.7, and 30 minutes to embed 8,673 memories on CPU), keyword
rewrites of questions by a small LLM (34.5–37.6%), and natural-shaped calibration probes for
the gate (it stopped withholding never-stored facts: 0 of 73).

### Correction: the calibrated gate does withhold correct answers

0.21.0 said the opt-in calibrated gate (`AWM_ABSTAIN_GATE=calibrated`) withheld **0 of 694**
correct answers. `tests/realstore-eval/gate-eval.ts` judged correctness from the gated recall,
so a withheld answer could never be counted as correct, and the figure was 0 by construction.
It now judges correctness from an ungated recall. Re-measured: **1 of 695** on the keyword-shaped
fixtures, and **18 of 80** (22%) on a new natural-language fixture of 194 questions. The gate's
calibration probes are keyword-shaped, so naturally phrased questions score below the floor it
learns. Never-stored facts are still withheld at the same rate (65 of 73, plus 1 empty). Every
doc carrying the old figure is corrected.

### The calibrated gate under the new ranking

Re-measured with `tests/realstore-eval/gate-eval.ts` after recalibrating on the 0.21.1 ranking:

| | 0.21.0 ranking | 0.21.1 ranking |
|---|---|---|
| keyword: right memory first | 695 / 750 | 706 / 750 |
| keyword: correct answers withheld | 1 | 2 |
| never-stored withheld | 65 / 73 (+1 empty) | 65 / 73 (+1 empty) |
| keyword deleted-fact withheld | 92 / 200 | 98 / 200 |
| natural-language: right memory first | 80 / 194 | 88 / 194 |
| natural-language: correct answers withheld | 18 / 80 | 21 / 88 |
| natural-language deleted-fact withheld | 69 / 97 | 60 / 97 |

The natural-language weakness is unchanged: the gate is calibrated on keyword-shaped probes and has
never seen a natural question with an answer. `docs/abstention-signals-2026-10-30.md` measures why
and what would fix it; the fix (calibration on questions stored with each memory) is planned for
0.22 (`docs/plan-0.22-write-time-memory-2026-10-31.md`).

### Consolidation wrote the same pattern synthesis every cycle

Type B pattern synthesis's only guard was "no cluster member is a synthesis", and the same clusters
re-formed each cycle without it: the 2026-08-24 snapshot held 18,368 pattern rows of 147 distinct
concepts (a live store: 347 rows, 103 distinct, still growing). A pattern whose concept is already
held by an active pattern is now skipped (`tests/engine/pattern-synth-dedup.test.ts`). The copies'
centroid embeddings took vector #1 on 119 of 194 natural-language questions, yet cost no top-3
placement end to end — the cross-encoder sends them away — so this is store hygiene, not a ranking
fix.

### The model daemon refused a world-writable run dir only in theory

`startModelDaemon` tightened its run directory to 0700 *before* checking it, so the "writable
by other users" refusal could never fire for a directory the user owns. A run dir that was
already world-writable — where another user could have planted a symlink before AWM tightened
it — was accepted, and the daemon's auth token and log are written there. It is now refused
before anything is changed. Group-writable is still tightened rather than refused: umask 002
makes 0775 the norm on user-private-group distros. Windows is unaffected (the run dir sits in
the user profile, whose ACL excludes other users). Found because the Linux suite ran green for
the first time: the test had been correct all along and was skipped on Windows.

### The Linux suite passes

`npm run test:linux`: 96 files, 1,139 tests. The tree-kill test reads `/proc` on Linux
instead of needing `ps`, which slim containers do not ship.

### Baselines are part of `npm run bench`

Random, BM25, dense and RRF run on the same probes as AWM, on the retrievable pool and on the
whole store (counting stale top answers), and `docs/benchmarks-current.md` publishes them
under "Baselines on the same questions". No figure about ranking can now be generated
without its baseline beside it.

## 0.21.0 (2026-10-29) — AWM knows what it doesn't know, keeps secrets without telling them, and corrects its abstention claim

### Calibrated abstention (`AWM_ABSTAIN_GATE=calibrated`, opt-in)

Docs: `docs/abstention.md`.

**A correction comes first.** "90.0% correct abstention" was measured with a strict gate that
drops first-result accuracy to 38% / 57%, on 10 probes. It was published next to 92.7% accuracy,
and the two were never true together. With the shipped default, AWM withheld 0 of 10. The old
`require_confidence` gate judges score *shape*, and could not separate absent from answerable at
any threshold (0.30 silences ~88% of absent facts and 293 of 695 correct answers).

**The new gate:**
- **Signal:** the cross-encoder score of the top result (AUC 0.998 against absent vocabulary,
  0.905 against familiar vocabulary with the answer deleted), with vector similarity and the
  #1–#2 margin.
- **Self-calibrated per agent, with no labels:** a logistic model is fitted on about 300 synthetic
  queries the store generates from itself (answerable, familiar nonsense, random), run as internal
  recalls that leave no trace.
- **Three bands:**
  - answer;
  - ⚠ low signal (answered, flagged);
  - withhold (reported as `RECALL ABSTAINED`, never a silent empty result).
- **Refit and override:** refitted after consolidation when the model is stale; `awm calibrate`
  fits it now; `require_confidence: 0` opens it.

**Measured** with the shipped code on the real 29,853-memory snapshot
(`tests/realstore-eval/gate-eval.ts`):
- withholds 66 of 73 never-stored facts (was ~0);
- withholds 0 of 694 correct answers, and flags 4;
- on 200 familiar-vocabulary absent questions: withholds 92, flags 30.

`tests/core/abstention-gate.test.ts` (12) pins the math, the model file and the recall contract.

### Baselines

`tests/realstore-eval/baselines.ts` runs random, BM25, dense and RRF over the same questions.
- **On the retrievable pool,** plain BM25 puts the right memory first for 95.7% / 91.6%, against
  AWM's 92.7% / 92.7%. These fixtures are keyword-friendly by construction.
- **Over the raw store,** BM25 falls to 87.7% / 79.8% and returns a superseded memory first 8–15%
  of the time.

The README now states these baselines.


### The vault: knowing without telling (`AWM_VAULT=on`)

Docs: `docs/vault.md`. Opt-in; off, S1's mask-and-forget is unchanged.
- A secret in memory text is **sealed**, not destroyed: AES-256-GCM in a separate `vault.db`,
  with the key in the OS credential store (`@napi-rs/keyring`, an optional dependency; a key
  file fallback where none exists). The memory keeps a handle, `[VAULT:type …last4 #id]`, so
  recall still knows the secret exists and what it is for. The same value sealed twice is one
  item.
- **Known secrets:** once sealed, a value is replaced by its handle wherever it appears again,
  with or without a label, on every write, log line and checkpoint.
- **`awm vault`:** `list`, `run <id> --env NAME -- <cmd>` (into allowed commands only, value
  scrubbed from output, chaining never allowed), `allow`/`disallow`, `reveal` (interactive
  terminal only), `forget`, `status`, `migrate [--apply]`. There is no MCP tool that returns a
  value. `memory_recall` tells the agent how to use a handle when one is in its results.
- **`migrate`** seals an existing store in two passes. The second sweeps every text column of
  every table and `awm.log`. It then optimizes FTS and vacuums. Rehearsed on a copy of a
  19,071-memory store:
  - 63 memories sealed (40 values), and 439 more rows found by the second pass;
  - 0 of 40 values left anywhere in the file's bytes;
  - recall unchanged (same #1 for 8/8 questions, top-5 39/40).
- **Tests:** `tests/core/vault.test.ts` (12) reads both files back.

### Write-time redaction

Item S1 of `docs/decision-gap-closure-2026-10-10.md`: secrets are masked before anything is
stored, indexed, embedded or logged. Policy, rules and measurements: `docs/redaction.md`.

### What is masked, and where

- **Secret tier (masked by default):** provider keys with a known shape (Anthropic, OpenAI,
  Stripe secret/restricted/webhook, GitHub, AWS access key ids, Google API, Slack, Resend, npm),
  PEM private keys, JWTs, the password inside a connection URL, `Bearer` tokens, and labelled
  values (`password=`, `API_KEY:`, `"client_secret": "…"`, a markdown-table `| Password | … |`,
  `` password `…` ``). A mask keeps the rule name and, for long keys, the last four
  characters: `[REDACTED:stripe_key …0dWz]`. Labelled values keep their label, so the memory
  stays findable.
- **PII tier:** US SSNs and payment cards (Luhn-checked, issuer prefix, consistent grouping;
  the networks' public test numbers excepted) are masked. Email addresses and phone numbers
  are **reported, not masked** by default — in a personal or team store the contact is often
  the point of the memory. Names are not detected.
- **Every surface:** `performWrite` redacts concept, content and tags before novelty
  matching and embedding, and returns what it found (`WriteResult.redaction`), which
  `memory_write` and the HTTP write routes now report. Underneath that, `openStore()` wraps
  every backend (SQLite, PGlite, Postgres) in `storage/redacting-store.ts`, so the nine store
  methods that persist free text — engrams, content merges, tags, both checkpoint kinds, the
  recall-query and feedback logs, the auto-checkpoint, episode labels — are masked whichever
  path called them. `awm.log` lines are masked. The HTTP batch route embeds redacted text.
- **Switches:** `AWM_REDACT=mask|report|off` (secret tier, SSN, card; default `mask`) and
  `AWM_REDACT_PII=report|mask|off` (email, phone; default `report`).

### Measured

- Labelled fixture (`tests/core/redact-fixture.ts`): 32 positives, 47 hard negatives, every
  rule covered; per-rule false positives and false negatives fail CI. 0 / 0 at release.
- The live store (19,071 engrams), scanned read-only with `scripts/redact-scan.ts`: the
  rules find real credentials in ~70 memories (Stripe, webhook, npm, Resend, Anthropic and
  Railway tokens; database passwords; admin headers). Two review rounds of masked samples
  removed six false-positive shapes (floats and id lists read as cards, a code expression,
  file paths in table cells, `<placeholder>` values, a blank assignment swallowing the next
  one, user==password local defaults) and two misses (markdown-table passwords; a backticked
  value after a label). Each is now a fixture case.
- End to end (`tests/core/redact-store.test.ts`) reads the SQLite file and WAL back and finds
  no credential after a write, a direct `createEngram`, a content merge, a recall-query log or
  a checkpoint, nor in `awm.log`. With `AWM_REDACT=off` all six checks fail, as they should.

### Not done here

Memories written before this release are untouched: a backfill rewrites thousands of rows
and is its own decision (the plan's risk table). `scripts/redact-scan.ts` reports what a
backfill would change, read-only.

## 0.20.1 (2026-10-24) — consolidation stops archiving distinct facts as duplicates; a supersede inherits what it replaces

Four items from the MWA experience-pilot diagnostic (2026-10-24; AWM memories ae6c3c64, d0bf9f3f).

### `embedding_model` is stamped whenever a vector is written

The SQLite `INSERT` had no `embedding_model` column at all, and every `updateEmbedding()`
caller except consolidation's re-embed omitted the model id, so every fresh write in every
consumer landed NULL (the MWA pilot stores: NULL on all 924 rows). The cosine thresholds above
are calibrated per model, so a store must be able to say which model produced its vectors. All
three stores now default the column to the current model (`getModelId()`) when a vector is
written and none is named; `EngramCreate.embeddingModel` lets an import carry the exporting
model through, and `awm import` does. Test: `tests/storage/embedding-model-stamp.test.ts`.

### Redundancy pruning (Phase 6.5) — threshold, grace period, class guard

A `consolidate()` run straight after a batch write archived 25 distinct observation-kind
memories (exactly the per-cycle cap) as duplicates of neighbours at 0.77–0.92 cosine — among
them the only memory holding a calibration's measured numbers. `REDUNDANCY_THRESHOLD` was
0.75, calibrated for MiniLM-L6, while the store embeds with bge-small-en-v1.5, whose scale is
compressed upward: on a 622-engram store, UNRELATED active pairs score p50 0.566 / p90 0.652 /
p99 0.757; same-fact pairs (one engram superseding another, n=298) p10 0.789 / p50 0.889 /
p75 0.924; verbatim repeats 0.96+. The pass also had no age guard (Phase 6 refuses to judge
anything younger than `FORGET_GRACE_DAYS`; this phase did not) and no class guard.
- Threshold 0.90 (env `AWM_REDUNDANCY_THRESHOLD`): near-verbatim repeats only; paraphrases
  of the same fact are the writer's `supersede` decision, not the sleep cycle's.
- Candidates must be older than `FORGET_GRACE_DAYS` (7).
- `canonical` and `structural` engrams are never pruned as redundant.
- Tests: `tests/engine/redundancy-prune-guards.test.ts` (embeddings supplied directly, no model).

### Explicit `supersedes` floors confidence at the replaced memory's

`correction: true` already did this; `supersedes: <id>` did not, so a merge written as an
observation (prior 0.45) retired a decision-kind memory (0.65) and ranked below where the stale
one had been — and sat under the 0.6 line Phase 6.5 treats as disposable. Both paths now pass
a `confidenceFloor` into `createNewEngram`, applied AFTER caller/prior resolution; the old
correction path passed it as `input.confidence`, which also pre-empted the write-kind prior
(a decision-kind correction of a 0.45 observation landed at 0.45). Tests:
`tests/core/supersede-confidence-floor.test.ts`.

### Confidence gate — measured, made tunable, default unchanged

The composite score is multiplied by the engram's confidence, and confidence is mostly a
write-kind PRIOR (decision 0.65, observation 0.45), so a principle outscores a number-bearing
fact of equal relevance by 1.44x. `AWM_CONFIDENCE_GATE_K` now sets the gate to
`1 - k(1 - confidence)`; k=1 (default) is the old behaviour, k=0 removes confidence from
ranking. Measured on the pilot stores (18 questions, AWM's own order): k=0.5 moved as many
questions out of the primed twelve as in (+2/−2 framed, +3/−1 bare on one store; neutral on
the other); the public benchmark (400 probes) was identical to the digit at k=1, 0.5 and 0.
Attractor memories did not move with k. Not an improvement on evidence, so the default stays.

## 0.20.0 (2026-10-20) — the learning loop runs on what the agent does, and a session can keep its own notes

The two engineering items from the 2026-10-20 end-to-end evaluation. **Existing installs
must re-run `awm setup --global`** (or update the plugin) to get the new Stop hook; nothing
else changes for them.

### Implicit feedback

Measured on the live store: **12 `retrieval_feedback` rows against 23,653 recalls** (4,018 in
the preceding week). Agents do not rate recalls, however the guidance asks, so every
adaptive mechanism downstream of `memory_feedback` — confidence updates, validation-gated
Hebbian strengthening, "AWM learns which recalls were worth their tokens" — ran on nothing.
Now a recalled memory is credited when its substance shows up in what the agent does next:
a `memory_write` carrying the same identifiers, a `memory_supersede` of that memory, a task
summary, or the assistant's reply and tool calls in the turn that followed. The last comes
from a new Stop hook (`awm-used.cjs`, which also prints the reminder the Stop hook always
printed) posting the transcript path to the sidecar's `/hooks/used`; the sidecar reads the
turn back to the previous user message. The matcher (`src/core/implicit-feedback.ts`)
credits a memory when its id appears or when two of its *distinctive* tokens do —
identifiers, paths, tag values, proper nouns — never common words, and once per
(recall, memory). Each credit writes a feedback row joined to the recall (`implicit:<source>`
with the evidence), bumps confidence at half the explicit rate, and resolves the pending
Hebbian pairs. Positives only: "not useful" from absence of evidence would weaken good
memories whenever the agent was interrupted. `AWM_HOOKS_VERSION` is 0.20.0.

### Session scope

Working notes were demoted by a novelty gate tuned for durable facts, recall had no idea
which session was asking, and one checkpoint slot per agent let parallel sessions
overwrite each other (a `memory_restore` on 2026-10-18 returned another session's state).
- `memory_write(..., scope: "session")`: stored active whatever its salience, never
  reinforce-merged into a durable memory, class ephemeral, tagged `scope=session` and
  `sid=<session>`, expiring after `AWM_SESSION_TTL_DAYS` (7); the staging sweep archives
  expired notes rather than deleting them.
- Every write now carries `writer_session` — the MCP process's session id, which adopts
  Claude Code's own session id from the first hook that carries one (`AWM_SESSION_ID` pins it).
- `memory_recall(..., scope: "session")` filters to this session's memories; `session_first:
  true` puts them ahead of older ones within the returned window with membership and scores
  unchanged, so no benchmark moves. The prime hook uses `session_first` by default.
- `memory_checkpoint` and the PreCompact/SessionEnd hook also save under the session's key
  (`session_checkpoints`), and `memory_restore` prefers that over the agent-level slot.

## 0.19.0 (2026-10-20) — the q8 reranker, the cold start goes away, and the hooks stop paying for repeats

From the 2026-10-19 speed and memory review: a warm recall was 612 ms at p50 on a loaded
machine and 474 ms of it was the cross-encoder; everything else together was 138 ms, and
there was no leak. One change below has an accuracy price and was taken on purpose; the
rest cost nothing.

### The cross-encoder runs at q8 by default

`AWM_RERANKER_DTYPE` now defaults to `q8`. In an interleaved in-process comparison on the
private snapshot, q8's rerank p50 was 378–492 ms against 684–1,051 ms for fp32 at the same
batch size, a 35–45% cut of the stage that is four-fifths of a recall; the 2026-10-08 sweep
put it at −29–34% of total recall for 0.0 pp on identifier queries and −0.9 pp on topic
queries, with success@5 and abstention unchanged. Robert accepted that trade on 2026-10-19.
`AWM_RERANKER_DTYPE=fp32` restores the 0.18 ranker. `npm run bench` at q8, in-process:
identifier s@1 **92.7%** (fp32: 93.0), s@5 97.3% (97.0), MRR 94.9% (94.9); topic s@1
**92.7%** (92.2), s@5 96.9% (96.9), MRR 94.6% (94.4); abstention 90.0% on both; temporal
no-cue 95.0% (94.1). The −0.9 pp did not reproduce; the trade is a wash on accuracy. The
benchmark page and the pages that quote it now carry the q8 numbers; dated reports keep
their fp32 figures as the record of what they measured. The q8 ONNX file is 23 MB
against fp32's 91 MB, so a fresh install's first-run fetch shrinks (nothing bundles the
models in either case).

Rerank batch size was measured in the same comparison at 4, 8 and 16 and made no
consistent difference, so it stays at 8. One property changes at q8 and is worth knowing:
a pair's score depends slightly on the other pairs in its batch (dynamic quantisation
scales activations per batch) — measured max 0.00105 over 80 pairs, top-1 never changed,
the order of near-zero tail scores reshuffled. fp32 is exact to 1e-5. Results are still
reproducible for a given query and store; the chunking test asserts exactness at fp32 and
a 5e-3 bound at q8.

### The shared model daemon is on by default for the servers

`awm mcp` and `awm serve` now set `AWM_MODEL_DAEMON=1` unless the environment says
otherwise (`0` disables). Measured in 0.18: results byte-identical to in-process; four
sessions 4,825 MB → 1,730 MB; and the first recall of every session after the first drops
from about 4 s (three models loading into a fresh process) to the warm ~0.6 s. The library
default stays off, so tests and embedded callers do not spawn daemons.

### The prime hook caches its answer for a minute

Every prompt paid a full recall, synchronously, before Claude Code saw it. Consecutive
prompts often repeat or extend the same question, and priming is advisory context nobody
asked for, so the sidecar now serves the last injection again for the same shaped question
(same agent, same thresholds) within `AWM_PRIME_CACHE_MS` (default 60 s; `0` disables). A
hit is logged as `cached`.

### SQLite page cache and mmap

The store ran on SQLite's 2 MB default page cache against a ~270 MB file. `cache_size` is
now 64 MB and `mmap_size` 256 MB (`AWM_SQLITE_CACHE_MB` / `AWM_SQLITE_MMAP_MB`; `0` restores
the default), with `temp_store = MEMORY`. No effect on results.

### The `memory_recall` tool text had the rerank pool wrong

It said `min(limit*8, 40)`, 24 at k=3; the code is `max(limit*4, 40)`, and the median of 24
comes from the pool filter. Corrected.

## 0.18.1 (2026-10-19) — conflict marks for bare months; two ranking changes measured and rejected

Both found by MWA within hours of moving to the 0.18 defaults, with a repro.

### Two versions of one fact come back newest first

Three same-topic facts written in October, December and March ("the book club chose a
fantasy novel / science fiction / a mystery") score within a few hundredths of each other
for "what did the book club most recently choose", and with `AWM_RERANK2` on the newest came
**last**: the second stage sorts by reranker score alone, and the cross-encoder judges
relevance to the query and nothing else.

The first fix tried was a score epsilon — within `AWM_RERANK2_TIE_EPS` the blended score,
which carries decay, decides. **Measured at 0.03: identifier s@1 93.0% → 78.7%, topic 92.2%
→ 84.4%.** The cross-encoder's scores saturate near 1.0 for the top candidates, so
hundredths separate most top-2 pairs and are informative there, and the blend is the wrong
judge (it loses to the cross-encoder 77% of the time on disagreements). The epsilon now
defaults to **0** and exists only for experiments.

The second attempt moved the newest of a marked pair ahead of the older ones inside the
engine. **Measured: identifier s@1 93.0% → 74.7% with s@5 unchanged at 97.0%** — on a real
store the detector also marks related memories that differ in a ticket id or a date, and
those are a cue to check the source, not a verdict on rank. So AWM does not reorder on
marks at all; ranking is unchanged from 0.18.0. The helper (`newestFirstAmongConflicts` in
`src/core/conflicts.ts`) is kept for harnesses whose policy is "newer beats older": MWA
already reads `conflictsWith`, and the reply footer names the newest.

### "In October" is a date

`valueSlots` read `Nov 14`, `14 Nov` and `2026-01-15` as dates but not a bare month, so the
book-club triple above carried no `⚠ POSSIBLE CONFLICT`. A bare month after a preposition
("in October", "by March", "since November") is now a date at month grain, and a comparison
involving one is made at month grain on both sides, so "by Nov 13" and "in November" agree
while "in October" and "in March" do not. Full names and a preposition are required: an
unanchored match took the modal verb "may" and every passing "March" as a date
(`src/core/conflicts.ts`).

## 0.18.0 (2026-10-19) — stale memories lose, conflicts are said, corrections and trust are honoured; model memory stays bounded

### A superseded memory can no longer outrank its successor under `AWM_RERANK2`, and `valid_to` now expires

Found 2026-10-19 by a probe in the MWA evaluation of an architecture brief: with
`AWM_RERANK2=1` — which `awm setup`, the plugin and the Desktop bundle all turn on — a
superseded memory came back at rank 1 above its replacement. Phase 8c cut the blended
score to 0.15, but Phase 9b (rerank2) re-sorted the window by the raw cross-encoder
score, which never carried that penalty. `tests/core/supersession.test.ts` ran with the
reranker off, so CI could not see it. The live store had 177 superseded memories still
active. Phase 8c now records the factor on `phaseScores.stalePenalty`, and rerank2's
sort key is `rerankerScore × stalePenalty`, so stale rows lose the window exactly as
they lose the blend. The soundness guards are unchanged, and the window's membership
and scores are unchanged, so abstention is unaffected (`src/core/rerank2.ts`).

`valid_to` / `valid_from` were display-only: nothing but the two formatters read them,
and both printed `[valid until …]` on a memory whose date had passed. The live store
was serving 482 expired memories as current (97 active, 385 archived). A new
`src/core/validity.ts` is the one place that decides a memory's temporal state; Phase
8c gives expired and not-yet-valid memories the same 0.15 penalty as superseded ones
(honouring `asOf`, so a frozen-clock benchmark stays frozen), the MCP recall line says
`⚠ EXPIRED <date>` or `[not yet valid — from <date>]`, and the prime hook does the same
tersely. A date-only `valid_to` holds through that whole day. The prime hook also now
marks a superseded memory (`· superseded by <id>`); it had dropped the marker the MCP
format carries, so pushed context could present history as current with no sign. The
agent guidance written by `awm setup` says what expiry now does; `docs/claims.md`
no longer says the ranker never considers staged or superseded rows (it down-ranks
superseded ones and the BM25 channel has no stage filter).

### Every recall line carries its written date; two versions of one fact are marked; confidence is printed on every reply

The same probe put "departs 10:15" and "now departs 8:40" on the page as two undated
lines, the stale one first, with nothing to say they were two versions of one fact. In
the MWA BL-40 assessment, "newer facts lose to older sources" cost four checks. Three
changes, all over the returned set only, so the cost is a few string comparisons a recall:

- `[written YYYY-MM-DD]` after the id on every MCP recall line (the prime hook already
  printed an age; the MCP format printed nothing).
- A conflict detector (`src/core/conflicts.ts`): two returned memories that are about the
  same thing (embedding cosine ≥ 0.80, or word overlap when an embedding is missing) and
  carry a differing value of the same kind — a time, a date, a money amount, a bare number
  or a status word — each get `⚠ POSSIBLE CONFLICT with <id> on a <kind> (this one is
  newer|older; confirm against the source before stating a value)`, the reply gets one
  footer naming the newest, and `ActivationResult.conflictsWith` carries the marks for
  harnesses. Pairs where one supersedes the other, or either is stale, are left to those
  marks. It is phrased as a question because it cannot tell a correction from two facts
  that share a template ("flight out 8:40" / "flight back 10:15"); on the labelled pairs
  in `tests/core/conflicts.test.ts` those twins are the only false positives, and the
  test prints the precision and recall so a change to the heuristics shows its cost there.
- `[confidence: 0.641]` on every reply. It was printed only on abstention, so a caller
  could not tell a clear winner from a toss-up.

### `memory_write` takes `correction: true` — supersede by intent, without the old id

The probe's correction ("now departs 8:40") was written as an ordinary observation under a
new concept: novelty 0.10, so it was stored at confidence 0.25 and ranked below the stale
"10:15". The writer knew it was a correction; it did not know the id, and the only
in-band way to say so (`event_type: surprise` on the SAME concept) was undocumented and
needs the exact concept. `correction: true` names the intent: the closest active memory
in content (the novelty match, when its score is ≥ 0.6; a superseded match is followed to
its superseder; never another agent's) is superseded, the correction goes active at no
less than that memory's confidence, and the reply says what it replaced. Below the floor
nothing is replaced and the reply says so, because superseding a stranger would retire a
true fact. A correction never reinforce-merges — merging is how a changed value ended up
inside the stale memory behind a "--- reinforced ---" marker. The HTTP write route takes
the same field. The setup guidance tells agents to use it when a value changes, and what
the `⚠ POSSIBLE CONFLICT` / `⚠ EXPIRED` / `⚠ SUPERSEDED` marks ask of them.

### Recall says when the memories are about the subject but none holds the value asked for

The best-supported account of why models invent (Ferrando et al., ICLR 2025; Lindsey et
al. 2025) is recognition without the fact: the model knows the entity, so its "can't
answer" default switches off, and the missing attribute gets made up. A memory layer
cannot reach the model's internals, but it can stop handing it that exact shape of
context: three memories plainly about Sam's Denver flight, none with a departure time.
AWM's abstention gate does not fire there, by design — a near-miss usually has a clear
winner. Now, when the question asks for a kind of value (a time, a date, an amount, a
count, a status; "when" takes either a time or a date) and no returned memory holds one,
the reply ends with one line: "none of them holds a time … do not state one from memory —
read the source." It never changes ranking and says nothing when the question names no
kind (`src/core/asked-value.ts`).

### The three measured recall wins are code defaults, not config strings

`AWM_RERANK2=1`, `AWM_RERANK_WINDOW=query` and `AWM_RERANK_TAGS=1` were measured wins
(+9.7pp, long-memory 25% → 87.5%, +7.4pp) that stayed opt-in env flags, injected into
every config `awm setup` wrote. A config that did not carry the three strings ran
degraded: `Personal-Projects\.mcp.json` never had them, so that agent's recall ran
`Recall config: default` for 47 days (2026-08-24 to 2026-10-10) without anyone noticing,
because degraded recall looks exactly like working recall; and after the 2026-10-15
wipe of `~/.claude`, every rebuilt config had to remember them again. The code now does
the measured-good thing when nothing is set; `AWM_RERANK2=0`, `AWM_RERANK_WINDOW=prefix`
and `AWM_RERANK_TAGS=0` are the escape hatches, like the other diagnostics knobs. `awm
setup` still writes the three (explicit is fine), `npm run bench` still sets them (the
published numbers were measured with them on, so nothing moves), and the recall-config
label still lists only flags that are set, so `default` now names this configuration.
Ordered deliberately after the rerank2 supersede fix above: on by default with that hole
open would have spread it to every consumer.

### A less-trusted write no longer merges into, supersedes or revives a more-trusted memory

Found by MWA BL-17 (2026-10-14/15) with probes: the pipeline merged a write into an
existing memory on concept equality and the merged engram kept the old engram's tags, so
a poisoned skill merged into a clean one came back trusted and primeable; an R3
"correction" (`event_type: surprise`) from untrusted text retired a trusted memory; an
archived trusted fact was revived with poisoned text merged in. MWA worked around it in
its own wrapper; every other client writing mixed-trust content was exposed. AWM adds no
trust model: `src/core/trust.ts` reads the `trust=<tier>` tag MWA's memory spine already
writes and refuses the dangerous direction — reinforce-merge, R1b revive, R3, `correction:
true` and a named `supersedes` all fall through to a new engram with the write's own tags
when the write is explicitly untrusted, or carries a lower tier than the memory it
matched. The result reports `trustBlocked` and the reason code `trust:no-merge`, so the
conflict mark can then say the two disagree. Untagged writes and memories behave as before.

### The MCP process no longer grows to 2–4 GB

Six Claude Code sessions were holding 13.2 GB of AWM processes (2026-10-16), each
0.8–3.5 GB, with the JS heap flat at ~85 MB. The growth is onnxruntime-node's CPU memory
arena: it keeps the largest tensor a model has ever run, for the life of the process.
Attention is `batch x heads x seq x seq`, so the high-water mark was set by the biggest
padded batch. The prime hook recalls with the whole prompt, pastes included. Rerank then
pairs it with 24–40 passages, all padded to 512 tokens, which makes one attention tensor
of ~500 MB. A `/memory/write-batch` or a consolidation backfill embedded 32+ long texts
in one pass.

- **`AWM_RERANK_BATCH` (default 8):** the cross-encoder scores passages in chunks.
- **`AWM_EMBED_BATCH` (default 8):** the embedder runs in chunks, for every
  `embedBatch` caller.
- **`AWM_RERANK_QUERY_TOKENS` (default 128):** a longer query reaches the cross-encoder
  as its first and last 64 tokens.

`0` disables any of them. Measured on a backup of the live store (120 recalls shaped like
the prime hook's, `limit` 8, two thirds of them carrying a ~600-token paste, then one
40-memory batch embed):

| | after the recalls | after the batch embed, then idle |
|---|---|---|
| before (all three `0`) | 2,840 MB | 3,964 MB |
| after (defaults) | 873 MB | 1,173 MB |

Chunking changes no result. Pair scores and vectors match an unchunked pass to 1e-5
(`tests/core/onnx-shape-caps.test.ts`). On 100 real-store fixture queries, the shipped
recall gives the same rank and the same top result on all 100.

### Long queries were unrankable — the query cap fixes the cross-encoder half of that

transformers.js truncates a too-long `(query, passage)` pair by cutting tokens off the
**end**, which is the passage. A query of ~510 tokens left every passage zero tokens, so
every memory got the same score: the cross-encoder was scoring the query alone. Measured
on the same 100 fixture queries wrapped in ~600 tokens of log, notes or code:

| question placement | success@1 before | with the 128-token cap | queries better / worse |
|---|---|---|---|
| question before the paste | 3% | 49% | 46 / 1 |
| question after the paste | 7% | 26% | 21 / 0 |
| short query (unchanged) | 93% | 93% | 0 / 0 |

A 256-token cap was measured and rejected: equal before the paste (46%) and 0% after it.

The cap fixes the cross-encoder half. The rest of the fix is where the query is formed,
in the prime hook (next section).

### The prime hook recalls with the prompt's question, not its paste

`/hooks/prime` recalled against the whole prompt. A prompt that carries a log, code, a
diff or a background-task report is mostly paste, so BM25, the embedding and the
cross-encoder all read the paste. `shapePrimeQuery` (`src/hooks/prime-query.ts`) now
forms the query, on the prime path only. A prompt of up to `AWM_PRIME_QUERY_CHARS`
(default 400) is used as typed; a longer one:

- **drops machine output:**
  - fenced code, logs, stack frames, code, SQL, JSON, YAML, CSV, tables and diffs;
  - compiler output, markup and column layouts;
  - task-notification ids and boilerplate.
- **keeps up to two error lines** in a reserved share of the budget.
- **puts the likeliest question first.**
- **cuts the rest** to its head and tail.

Order matters because the cross-encoder judges relevance from the **start** of the query.
The same question and memory scored 0.996 with the question in front of 300 characters of
notes and 0.007 behind them, and every other memory scored ~0 as well. So the query leads
with:

1. a task's `<summary>`;
2. then any line that asks something;
3. then an end block of the prompt that reads as a typed request. It must be mostly
   prose, not a heading, a line ending in `:`, a sign-off or a signature.

Measured on 100 real-store fixture queries wrapped in ~600 tokens of paste, success@1.
Each paste set was written after the previous one's fixes, so each row before the last
had been tuned against by the time of the final run. The **blind** row is the honest
number: written last, measured once, never tuned.

| paste set | question before: whole prompt → shaped | question after: whole prompt → shaped |
|---|---|---|
| log, prose notes, code (with the 128-token cap) | 49% → 90% | 26% → 90% |
| unseen: Java, Terraform, chat, README, Docker | 54% → 78% | 20% → 78% |
| **blind: pytest, SQL migration, Slack, .NET, JSON lines** | **60% → 81%** | **16% → 68%** |
| short query, no paste | 93% → 93% | — |

Recall p50 on the blind set fell from 1.6–1.7 s to 0.86 s (p90 4.2–4.8 s → ~1.0 s).
Short prompts are untouched, byte for byte.

**Known gap:** pytest output with the question after it (5/20 on the blind set). Its banner
and progress lines read as prose. Set `AWM_PRIME_QUERY_CHARS=0` to recall with the whole
prompt again.

### One shared model process for every session (opt-in: `AWM_MODEL_DAEMON=1`)

The shape caps bound each process at about 1.2 GB, but every AWM process still loads its
own copy of the three models. Six Claude Code sessions are six copies. With
`AWM_MODEL_DAEMON=1`, the first AWM process that needs a model starts one per-user model
daemon, and every AWM process sends embed, rerank and expand to it over a named pipe
(Windows) or a unix socket in `~/.awm/run`. Store, engine and recall stay in each process.

Measured on a backup of the live store: four processes, each running 60 prime-shaped
recalls (two thirds with a ~600-token paste) and one 40-memory batch embed, all at once.

| | each AWM process | model daemon | total | recall p50 | wall time |
|---|---|---|---|---|---|
| in-process (today) | ~1,205 MB | — | 4,825 MB | 14.8 s | 12.3 min |
| `AWM_MODEL_DAEMON=1` | ~160 MB | 1,091 MB | 1,730 MB | 13.9 s | 11.6 min |

The two modes ran back to back with nothing else on the machine. The daemon runs one
inference at a time, and that costs no speed: four processes running their own models
compete for the same cores anyway. The p50 is high in both rows because all four recall
continuously: this is a stress test, not a typical session.

- **Never mixes vectors.** The daemon is keyed by a fingerprint of the config the model
  modules actually captured, plus the AWM version, the package root, the size and mtime
  of the inference modules and the transformers and onnxruntime versions. A rebuild or an
  `npm update` is a new daemon; a session started before it keeps running in-process
  until it restarts, instead of reaching a daemon running other code. Two versions or two
  configs get two daemons, and the handshake checks the fingerprint again. A spawned
  daemon is given the client's captured config, so a `.env` applied after import cannot
  make it run a different model.
- **Results are identical** to in-process: vectors, rerank scores and expansions,
  including the chunked and query-capped paths.
- **Authentication is mutual,** by HMAC over two nonces with a token in the run dir, and
  the token never crosses the pipe. A process that takes the pipe name first is refused
  and is sent nothing.
- **Sessions take turns.** Interactive requests run ahead of the consolidation backfill.
  An embed runs one chunk at a time, so one session's 100-memory write-batch does not
  hold up another session's recall.
- **A busy daemon is not a failure.** A request can wait in the queue for up to 10 min,
  including between the chunks of an embed. Each step that has started must finish
  within 2 min. A daemon wedged on a step that never settles exits at that same limit,
  and the next AWM process starts a fresh one.
- **An outage costs memory, never recall.** If the daemon cannot be reached, cannot
  start, or stops making progress, inference runs in-process, bounded by the same caps,
  and the daemon is probed again in the background (60 s, doubling to 15 min).
  `memory_whoami` and `GET /health` show the mode, the daemon pid and each fallback
  with its reason.
- **Starts once and stops by itself.** Six processes starting at once start one daemon,
  through a lockfile election. It exits 5 min after its last client leaves
  (`AWM_MODEL_DAEMON_IDLE_MS`).
- **Outlives the session that started it.** When a Claude Code session closes and its
  MCP server does not exit on stdin close, Claude Code kills the server's whole process
  tree, and a daemon spawned as the server's child died with it (Claude Code 2.1.302,
  Windows). The daemon is now started through a launcher that exits once the daemon
  listens, so the daemon is nobody's child. Soaked with real `claude -p` sessions: three
  at once shared one daemon at about 200–240 MB each, it survived them closing, a second
  wave reached the same daemon, and it exited on its idle lease afterwards.

It is off by default until it has run on real day-to-day sessions for a while; check
`memory_whoami` there.

### Also in 0.18.0 (PR #7): the lifecycle was archiving the memories it was supposed to protect

Seven correctness fixes from `docs/plan-gaps-and-procedural-memory-2026-10-12.md`, all measured
against the live store rather than argued from the code.

### Canonical was fade-protected and nothing else (A-9)

`FADE_PROTECTED_CLASSES` was consulted by the fade phase and by **nothing in the archive phase**,
which measured disuse as `accessCount === 0`. That reading is wrong for exactly the class it hurts:
**a decision, rule or requirement nobody has needed yet has zero recalls by construction.** Measured
on the live store (`work`+`personal`, retracted=0): **4,360 canonical engrams archived against 2,058
active, 2,891 of the archived never recalled once** — two thirds taken by the two branches no
strength factor reaches. Of 1,758 archived `procedural` engrams, 1,160 were zero-access.

Fade-protected classes now get a one-year archive floor (`AWM_PROTECTED_ARCHIVE_DAYS`, default 365)
on all three branches of the disuse archive (Phase 6), and are never deleted. A superseded engram
gets no floor: its successor is the source of truth, so it leaves the active pool on the ordinary
clock. Two other paths still archive any class, deliberately: redundancy pruning (Phase 6.5)
archives the weaker of two near-duplicates, whose content survives in the other; and capacity
eviction runs only when the store is over its configured size. A **floor, not an exemption**: a blanket skip would
break the module's own "rehearsal never makes immortal" invariant and hold 3,928 more engrams in a
5,314-engram active pool, a 74% increase in what every recall scores against. Restoring the
already-archived ones is deliberately NOT in this change — it owes a latency measurement first, and
432 of them are superseded.

Found while writing the test: Phase 6 archives and then re-reads the archived set in the same pass,
so a zero-access, edgeless engram past `FORGET_DELETE_DAYS` was created, archived and **permanently
deleted without any cycle in between**. Defensible for a scratch note; it was not for a canonical
decision, which is why the delete guard is an exemption rather than a clock.

On 2026-10-12 no canonical engram in the live store met every delete condition: deletion also
requires zero associations, and the 449 archived canonical engrams past the 90-day threshold were
held by their edge count alone. That held for five days. **Re-measured on 2026-10-17** with one
consolidation pass on two copies of the live store, the old code permanently deleted **7 archived
canonical engrams** (never recalled, one edge or none: five verified fix records and two
shipped-feature records), and this code kept all seven. Phase 4 prunes edges, and an engram that
loses its last one becomes eligible.

### A declared `intent: 'decision'` reaches the salience filter (A-6)

`intent` became an `intent=` tag and was read by nothing, while the redundant `decision_made`
boolean was the only wired path — so a caller following the documented tagging discipline got no
salience credit for saying a write recorded a decision. Measured over all 496 discarded writes in
the live store, against a 38.1% base rate of later being recalled:

| feature | recalled later | n | lift |
|---|---|---|---|
| `intent=decision` | **77.3%** | 22 | **+41.0pp** |
| `confidence_level=verified` | 40.2% | 306 | +5.5pp |
| `person=` tag present | 40.8% | 120 | +3.6pp |
| content ≥ 500 chars | 35.0% | 408 | −17.2pp |
| concept ≥ 60 chars | 29.9% | 364 | −30.7pp |

The mapping lives in `write-pipeline.ts` so both write surfaces inherit it. **The originally planned
fix was tested and rejected:** widening the operational-verb list that gates the 0.45
verified-finding floor would have rescued nothing reliably — of 177 discards failing only the verb
gate while already carrying 2+ identifiers, every candidate token (`Verified` 33:97, `Run` 16:48,
`Fixed` 11:27, `Sent` 10:13) scored at or below the base rate. Caller-declared intent discriminates;
inferred content features did not.

### The rest

- **`stage_changed_at` on engrams (A-4).** The table recorded creation, last access and retraction,
  and never when a lifecycle decision was taken — so fade regret and archive regret were not
  computable after the fact for a store that is 60.7% archived. Written in `updateStage`, the single
  chokepoint all six consolidation transitions pass through. Nullable, no backfill: null means never
  transitioned, so readers fall back to `created_at`.
- **`[faded]` in the recall header (A-5).** The marker was written into the content, so it was
  invisible under `granularity: 'compact'`/`'auto'` (a 200-char query-aware window rarely includes
  the tail) and easy to miss at the end of a full body. Fade retains 7.1% of answer-bearing
  identifiers while leaving findability intact, which is the worst possible shape: the result ranks,
  reads as an answer, and no longer contains one.
- **`deleteEngram` clears dependent rows (A-8).** `associations` cascaded; `retrieval_feedback`,
  `entity_mentions` and `staging_events` carry a bare `engram_id` with no FK and were stranded on
  every delete — 571 and 3 orphans respectively in the live store, present in the pre-purge backup
  too. Atomic on all three backends: a transaction on SQLite, one data-modifying statement on
  PGlite and Postgres. `activation_events` is deliberately untouched: its
  `engram_ids` records a recall that really happened.
- **A harness cannot open the live store (A-3).** Store creation refuses when the process looks like
  a test or bench run (`VITEST`, or `AWM_BENCH=1`, which a bench or eval script sets for itself) and the path is the live store,
  `~/.awm/memory.db` or `~/.awm/memory-pglite`, however it is spelled (case and `\\?\` on Windows,
  junctions and symlinks). Not `NODE_ENV=test`: a shell exporting it would stop the MCP server
  Claude Code starts from it;
  `GET /health` reports `store.live` and `npm run bench` refuses such a server. Escape hatch:
  `AWM_ALLOW_LIVE_STORE=1`. Placed where a store is opened, not where a path is resolved —
  computing a string is harmless, opening the file is what writes.
- **Nine stranded memories (A-7).** Eight real EquiHub memories sat in UUID fallback agent spaces,
  invisible to `work` recall; they are re-pointed at `work`. The ninth, concept `test probe`, was
  left where it is — moving a test artifact into `work` is not a fix.

Tests: the full suite passes, with a test for each fix. Benchmarks were NOT regenerated: these changes touch the write
path, consolidation and delete, while the suites measure retrieval against a frozen snapshot and
perform no writes and no consolidation.

## 0.17.0 (2026-10-11) — the package was shipping 22 real first names, and `supersedes` was being thrown away

> **Re-run `awm setup`.** The installed agent guidance changed: it previously told every
> agent that naming specific people auto-promotes a memory to `canonical`, which is no
> longer true by default. The engine change applies when a new session starts, as always,
> but the guidance on disk only changes when you run setup.
>
> **If you relied on the built-in feedback-name list, this release turns it off.** The
> migration is one env var — see the first section below.

### `AWM_FEEDBACK_NAMES` now ships empty — BREAKING for anyone who relied on the built-in list

`src/core/salience.ts` defaulted `AWM_FEEDBACK_NAMES` to **22 real first names**: one
deployment's staff list, published in every npm tarball since the feature landed, because
`src/` is in `package.json` `files`. That is other people's data in a general-purpose
library, so the default is now `''`.

0.12's D4 entry below promised this flip "at 1.0, with installer seeding." It is brought
forward because the exposure is live, and it was the decision of record from the beginning
(`docs/archive/eval-decisions-2026-07-30.md:37`) — D4 shipped only the configurability half.

**What changes for you:** with no names configured, `detectUserFeedback()` returns `false`
for everything, so content like "<name> said X" no longer auto-promotes to `canonical`. An
explicit `memory_class: 'canonical'` on the write is unaffected and always was the reliable
way to pin a stakeholder decision. To keep the old behavior, set `AWM_FEEDBACK_NAMES` in
your **MCP server's `env` block** — not a `.env` file, since the `.env` loaders in `cli.ts`
and `mcp.ts` resolve against `process.cwd()`, which an MCP server does not control.

The disabled state is now a checked condition rather than a side effect: an empty name list
compiles to `^()\s+(said|…)`, whose empty group matches the empty string, so the pattern
would otherwise degrade to "starts with a feedback verb" and depend on the `.trim()` one
line below it for correctness. `userFeedbackDetectionEnabled()` is exported and tested.

### `supersedes` is no longer discarded when reinforce-on-duplicate fires

`memory_write`'s `supersedes` argument was read in exactly one place — the fallthrough
`createNewEngram` call in `src/core/write-pipeline.ts`. A correction restates the fact it
corrects, so it matches on concept and routed to a reinforcement branch instead: R1
reinforced the healthy match, R2 reinforced the superseder, R1b revived an archived match,
and R3 superseded `matched.id` rather than the id the caller named. The write reported
`action: 'reinforce'` and succeeded; the engram the caller asked to retire stayed live and
recallable, with the correction merged into it.

Reinforcement is now gated off an explicit `supersedes`, which routes the write to the only
path that honors the argument.

Second half of the fix, and it is load-bearing: a correction of a near-duplicate has low
novelty **by construction**, so on its own salience it lands at `discard` — confidence
0.25, tagged `low-salience`, below `HEALTHY_CONFIDENCE_FLOOR` — or at `staging`, while the
supersession side-effect fires regardless of disposition. Routing alone would have retired
the old engram into a replacement too weak to be reinforced again, dropping the fact out of
recall completely: worse than discarding the argument. An explicit `supersedes` therefore
forces `active`, as R3 already did for `eventType: surprise|friction`. Both halves are
proven to fail independently in `tests/core/supersedes-dropped-on-reinforce.test.ts`.

## 0.16.1 (2026-10-10) — the reranker was passing a tokenizer option that never existed

> **Nothing to re-download, and no `awm setup` re-run.** transformers 4.x keeps the same
> model cache layout, so an existing install reuses the weights it already has — verified:
> this release's benchmark ran on transformers 4.3.1 against cache files still carrying
> their original 2026-08-23 mtimes. Nothing under `src/adapters/` changed either, so a
> fresh `awm setup --global` installs the same hooks, env and guidance as 0.16.0. The
> engine change below applies when a new session starts, as always.
>
> **Coming from 0.15.x, you do still need to re-run `awm setup`** — for 0.16.0's corrected
> guidance, not for anything here. 0.16.0 is fourteen hours old, so that is most upgraders.

### `return_tensors: 'pt'` was never a transformers.js option

`src/core/reranker.ts` passed `return_tensors: 'pt'` to the cross-encoder tokenizer, in both
the batch path and the per-passage fallback. That is the PyTorch *Python* spelling.
transformers.js reads `return_tensor` — singular, boolean — so the key was silently ignored
and the library default applied, which is `return_tensor: true`: exactly what the code
intended. **No ranking behavior changes.** It is now spelled correctly and stated
explicitly, so a future change of library default cannot move it silently.

It had been dead since **0.5.2** (commit `1ccbf95`, 2026-03-21), and 0.7.14 copied it into a
second call site. Nothing caught it in six months because an unknown tokenizer option is not
an error — transformers 4.x turning it into a type error is the only reason it surfaced. Same
shape as the clear-winner rerank skip removed in 0.16.0: a branch that had never fired, found
by measuring rather than by reading.

### Dependencies: the published tree now carries no advisories

| | 0.16.0 | 0.16.1 |
|---|---|---|
| `@huggingface/transformers` | `^3.8.1` | **`^4.3.1`** |
| `@modelcontextprotocol/sdk` | `^1.27.1` | **`^1.32.1`** |
| `fastify` | `^5.8.2` | **`^5.12.5`** |
| `npm audit --omit=dev`, installed from npm | **7 (4 moderate, 3 high)** | **0** |

Measured the way a user receives it, not from this repository's lockfile — which is never
published, so an `npm audit` run *here* says nothing about what an install resolves. Installing
`agent-working-memory@0.16.0` into an empty directory reported 7 advisories, all reached through
`onnxruntime-node` → `global-agent` → `roarr`; the same procedure against this release's packed
tarball reports none. transformers 4.3.1 brings `onnxruntime-node` 1.30.0.

The open task behind this recorded "22 vulnerabilities (3 critical, 10 high)". That was the
**dev** tree, which no installer receives. The number that reached users was 7, max severity
high, and no critical — worth stating because the overstatement was in the alarming direction.

**`@electric-sql/pglite` is now pinned to `0.5.6` exactly**, because
`@electric-sql/pglite-pgvector@0.0.7` carries an *exact* peer dependency on it. Under `^0.5.6`
the lockfile resolved 0.5.8 while a clean user install resolved 0.5.6 — so this repository had
been developing and testing against a PGlite that nobody receives, and `npm ci` refused the
tree outright (`lock file's @electric-sql/pglite@0.5.8 does not satisfy
@electric-sql/pglite@0.5.6`). That is why the Linux suite could not run on the first attempt:
it starts with `npm ci` in the container. Found by running a release gate that had been
reported as unavailable rather than as failing. The matched forward bump
(pglite 0.5.8 + pgvector 0.0.9) is a separate change with its own PGlite testing to do.

It costs install size: `onnxruntime-node` 208 → 288 MB and `onnxruntime-web` 91 → 141 MB,
against `@huggingface/transformers` itself shrinking 47 → 13 MB. `docs/desktop.md` carries the
re-measured table, and the conclusion it supports — that an `.mcpb` vendoring all of this would
have to be three per-platform bundles — only gets firmer.

### The numbers did not move; the benchmark page now sits inside the release it describes

Re-measured on 4.3.1 at `2375582`: identifier **93.0%** success@1 / **97.0%** success@5 / 94.9%
MRR / 90.0% abstention, topic **92.2%** / **96.9%** / 94.4% / 90.0%. Every accuracy figure is
identical to the 0.15.9 run on transformers 3.8.1, and the delivered-token spend reproduced to
the token (455,486 and 713,745). Two transformers majors, same answers — which is the best
evidence yet that these figures are a property of the code and not of one run.

Latency is a fresh draw each run rather than a property of the code, and it moved: identifier
p50 467 → 500 ms, p90 589 → 665 ms; topic p50 479 → 474 ms, p90 583 → 570 ms.
`docs/known-limitations.md` and `docs/pipeline-walkthrough.html` carry the new figures.

`docs/claims.md` §7 has tracked the gap between the published numbers and the published code
through three states in two days — behind, ahead, and now level. This release makes it level:
`git diff 2375582..v0.16.1 -- src/` returns one file, `src/core/reranker.ts`, and every line of
it is a comment — the provenance correction described above. No non-comment source change
separates the measurement from the tag. What remains is structural and still open: the page
records a version and a commit but cannot say whether that commit is *released*, which is the
one absent field behind all three rewrites.

## 0.16.0 (2026-10-09) — two recall defaults were never measured; both were costing something

> **Upgrade note — `npm update` alone does not deliver the guidance fixes.** The
> engine changes below apply as soon as a new session starts, because a running
> MCP connection keeps the code it loaded at spawn time. The corrected *agent
> guidance* does not: the `SKILL.md` and `CLAUDE.md` text lives on your machine
> and is written by `awm setup`. Until you re-run it, your agents keep reading a
> copy that tells them the reranker never sees tags, that `awm setup` installs
> three hooks, and that the prime hook abstains at 0.25 — all three false. Re-run
> `awm setup` (or `awm setup --global`), then start a new session. A plugin
> marketplace installed from a local directory never refreshes on its own.

### The clear-winner rerank skip is gone

Decided by measurement rather than by reading the code, and reproducible:
`npm run profile:recall -- --n 300 --skip-pool off` at commit `d7417c4`.
It moves **no published number**, because the branch never fired on any store
this repository benchmarks.

**Removed: the reranker skip on clear-winner queries (0.7.10–0.15.9).**
Its gate needed `rerankPool.length <= max(limit*2, 20)` = 20 against a pool of
24 at the shipped k=3, so it fired on 0 of 870 queries in the first profile,
0 of 300 on the identifier suite and 0 of 200 on the public corpus. The bound
was in step when written — 0.7.13 had cut the pool to `max(limit*2, 15)` — and
0.9.0 widened the pool for recall without revisiting it. Forced on, it cost
success@1 92.7% → 91.7%, success@5 96.7% → 96.3% and MRR 94.6% → 93.9% to save
at most 13.6ms of a 528ms recall, and a per-query diff moved exactly the 10
queries it fired on: 3 lost rank-1 and 1 lost the gold out of the top 5. Where
it did fire — a new install, with fewer than ~20 candidates clearing
`minScore` — it also left every pool item at `rerankerScore = 0`, which the
phase-8 agreement gate, the thin-margin penalty and the `abstentionThreshold`
path all read as if the stage had run. The cross-encoder is now unconditional.
`AWM_DISABLE_RERANK_SKIP` is accepted and ignored; no config breaks.

### Rocchio pseudo-relevance feedback is now opt-in (`AWM_FEEDBACK_BM25=1`)

Phase 3.5 ran a third BM25 pass on **100%** of queries, costing 6.7–7.0% of every
warm recall (35–41ms, plus a `getAssociationsFor` per newly discovered candidate
on 71–79% of them). Nothing had ever measured what it bought. Across three suites
and 950 queries, arrow reading ON → OFF:

| Suite | s@1 | s@5 | MRR | correct silence |
|---|---|---|---|---|
| identifier n=300 | 92.7 → **93.0** | 96.7 → **97.0** | 94.6 → **94.9** | 90.0 → 90.0 |
| topic n=450 | 92.0 → **92.2** | 96.7 → **96.9** | 94.2 → **94.4** | 90.0 → 90.0 |
| public n=200 | 56.0 → 56.0 | 61.5 → 61.5 | 58.7 → 58.7 | 100 → 100 |

Read as **unmoved**: one query on each private suite, and on the topic suite one
gold moves up while another moves down. Three gold ranks move in 950 queries,
two of them the wrong way, which is what a pass that can only *add* candidates
does when its additions displace rather than deliver.

The decisive row is the public corpus, the only suite with real recall headroom
at s@5 61.5%. There the pass is **inert per query, not merely equal in
aggregate**: 0 of 200 queries differ in gold rank, top-1 identity or top-1
score. An ON-vs-ON diff of two separate runs is also 0 (so the harness is
deterministic and the comparison means something), and a flag-off-vs-new-default
diff is 0 (so the flipped default is the same thing as the flag).

A fourth suite agrees more strongly than any of the three, and it only showed up
once `npm run bench` was regenerated: the temporal fixture (101 probes, k=10,
identical probes across both runs) takes its no-cue baseline from **90.1% to
94.1%** s@1 with the pass off. Four of five cue phrasings improve and none
regress, while the oracle ceiling holds at 96.0%, so the headroom a working date
filter would buy narrows from 5.9pp to 2.0pp. +4.0pp of 101 probes is four
queries, so read the magnitude cautiously; what is informative is that five
independent phrasings of the same probes all moved one way or not at all.

**Packaging and documentation, same release.**

- `llms.txt` and `AGENTS.md` now ship in the npm package. They were
  GitHub-and-docs-site only, so an agent inspecting
  `node_modules/agent-working-memory/` found `README.md` and nothing else —
  the one file written to be read whole by a model was the one file it could not
  reach.
- **The documented first-run model download was wrong everywhere: it is ~600 MB,
  not ~135 MB.** Every published size tracked the model's parameter count — which
  for two of the three also matches their int8 file, since int8 runs about a byte
  per parameter — rather than the fp32 weights AWM actually loads:
  bge-small is 134 MB, ms-marco 92 MB, flan-t5-small 377 MB. Verified against the
  Hugging Face hub file listing. Nothing is bundled in the package, so every
  install pays this once. Anyone sizing a disk, a container image or a CI cache
  needs the real number. `AWM_RERANKER_DTYPE=q8` reduces the reranker's share of
  it to ~24 MB, by loading a 23 MB ONNX file in place of the 91 MB one.
- `llms.txt` had also told agents the embedding model was "bundled and run
  locally". It is downloaded on first use.
- **`AWM_RERANKER_DTYPE=q8` is now a documented operating mode rather than a
  tuning footnote.** `docs/deployment.md` carries the two modes side by side —
  quality-first (the unchanged `fp32` default) and latency-first — with the
  triggers for choosing the second, the warning that it **changes ranking
  outcomes** rather than being a free speedup, the fact that it needs a process
  restart because the dtype is read once at module import and the model is then
  cached, where to set it so `awm setup` preserves it, and how to confirm from
  stderr that it took effect. `docs/reference.md` had carried no row for the
  variable at all. The default is unchanged — what changed is that the choice is
  documented and its cost is stated where someone will hit it.
- The release gate's benchmark-spread check no longer hardcodes the headline
  figures. Hardcoded, it would have gone silent and passed for the wrong reason
  the moment the docs moved — the failure `docs/RELEASE.md` records as "a version
  number inside a test". It now derives them from `docs/benchmarks-current.md` on
  **both sides of the release**: the working tree for the new values,
  `git show HEAD:` for the old. For a figure that moved it names the docs still
  carrying the OLD one, which is the propagation list you actually need.

  Deriving only the *current* figures — the first attempt — inverts the check,
  because it runs **after** `npm run bench` has rewritten that page, so the stale
  docs are precisely the ones that no longer match. Measured: with figures nudged
  and the docs untouched, the current-only version named two files and both were
  coincidences, while seven genuinely stale docs went unnamed. Columns are now
  located by name rather than position (a reordered column previously filed MRR
  as the abstention rate), and the check warns instead of going quiet when it can
  read only part of the table.

**This moves published figures**, unlike the skip removal above:
`docs/benchmarks-current.md`, `docs/claims.md`, `docs/for-decision-makers.md`,
`docs/recall-latency.md` and `README.md` are re-baselined to 93.0% / 92.2% /
97.0% in the same release. The 2026-10-08 lever tables in `docs/recall-latency.md`
are kept as measured and labeled as the old default. That also left **the q8
dtype comparison sitting on a superseded baseline**, so it was re-run the same
day (`c1145b0`): the topic cost fell from −0.9pp to **−0.2pp, one query in 450**,
q8 proved deterministic, `q4` proved dominated, and the "the quantized model
would have to be bundled first" prerequisite proved false — nothing is bundled,
so q8 *shrinks* the existing lazy fetch — a 23 MB ONNX file instead of the 91 MB one. `AWM_RERANKER_DTYPE`
also joined `RECALL_FLAGS`, without which both arms of that sweep printed the
same `arm=` label. The default stays `fp32`; flipping it is a product decision.

Scope the result to this implementation, not to pseudo-relevance feedback as a
technique: the five expansion terms are the first novel tokens in *document
order*, not the top five by weight, and come mostly from the top-1 result. A
weighted term selection is a different experiment and might well pay.


## 0.15.9 (2026-09-22) — an archived duplicate could never be reinforced again

Phase 6.5 (redundancy-prune) archives a "loser" near-duplicate during consolidation to keep
recall clean, but never merges its confidence into the survivor. Reinforcement's R2 health
check required `stage === 'active'`, so once a matching engram was archived — no matter how
high its confidence — it could never be reinforced again, and it wasn't superseded either.
Every later write of the same fact fell through to `create()` instead, so the family kept
growing rather than converging into one strengthened memory.

Found via a real incident: an hourly recurring memory ("Freshdesk sweep — hourly re-run")
split into 7 near-duplicate engrams over two weeks, 5 of them archived at confidence
0.29–0.85, none reinforceable and none superseded — recall kept surfacing a two-week-stale
one instead of the true latest.

- A same-concept match that is `archived` (not superseded, not retracted) is now revived on
  reinforcement instead of treated as a dead end: it reinforces as usual, then its stage
  flips back to `active`.
- New test: `tests/core/reinforcement-floor-bug.test.ts` reproduces both the archived-match
  dead end (now fixed) and a separate, non-bug finding — writing the same recurring fact
  under different concept wording forks a permanent new lineage by design (R1's match pivot
  is exact concept equality on purpose; see the file header for why).

## 0.15.8 (2026-09-16) — `--force` existed in the code, but nothing could reach it

`upsertAwmSection` has accepted a `force` option since generated markers were introduced,
and it was unit-tested. Nothing ever passed it. There was no CLI flag, and not one adapter
set it — so the option was dead code, and the refusal message it belonged to told users to
"re-run with force", which was impossible.

The effect on anyone whose instruction file predates the markers is an unbreakable loop:
every `awm setup` writes another timestamped backup and refuses to touch the section, and
the advice for getting out of it cannot be followed. Measured on a real install
(2026-09-16): **four byte-identical backups in 35 minutes.**

- **`awm setup --force`** now replaces a legacy unmarked section, wrapping the result in
  generated markers so later runs update in place instead of backing up. Content outside
  the section is preserved as always. Default remains off — an unmarked section cannot be
  told apart from the user's own notes, and replacing one measured 169 of 381 lines lost
  on a real file.
- Threaded through every adapter, not just claude-code: codex (`AGENTS.md`), cursor
  (`.cursorrules`) and http (`AWM-INSTRUCTIONS.md`) had the same dead option.
- The refusal message now says `--force`, naming a flag that exists.

**Without `--force` you can still fix it by hand:** move anything you want to keep ABOVE
the `## Memory (AWM)` heading, delete the section, and re-run setup — it appends a properly
marked block. Or wrap the existing section in
`<!-- AWM:GENERATED:BEGIN -->` / `<!-- AWM:GENERATED:END -->` yourself.

The unit test on the option was passing the whole time; it tested the function, not the
wiring. The new test drives the adapter and was confirmed to fail with the wiring removed.

## 0.15.7 (2026-09-16) — the docs still taught the store location 0.15.6 exists to prevent

0.15.6 moved the default store out of the installed package because `npm install -g` deletes
anything inside it. The code was fixed. **The documentation was not**, and a reader following
it landed in exactly the configuration the release was written to stop.

Found while onboarding a second user onto AWM: `awm --help` still advertised
`--db-path <path>    Database path (default: <awm>/data/memory.db)`, and the two pages a new
install is most likely to be set up from both handed out an `AWM_DB_PATH` pointing inside the
package. A code fix and a doc that contradicts it is not a fix — whichever one the user reads
is the one that decides where their memories live.

- **`src/cli.ts`** — `--help` now states the real default, `~/.awm/memory.db`.
- **`docs/quickstart.md`, `docs/team-setup-guide.md`** — the `.mcp.json` examples set
  `AWM_DB_PATH` to `C:/Users/you/.awm/memory.db` instead of
  `C:/path/to/agent-working-memory/data/memory.db`. The setup guide's file table also listed
  `data/memory.db` as the database and told readers to delete it to start fresh.
- **`docs/user-guide.md`** — the MCP config example was a source-checkout invocation
  (`npx tsx src/mcp.ts`) with a relative `memory.db` and `AWM_AGENT_ID: "claude-code"`, which
  is not a valid pool. It now shows what `awm setup` actually writes, and says why the store
  must live outside the package and that only `work` and `personal` are valid pools.
- **`docs/troubleshooting.md`, `docs/faq.md`** — told users their `command` *must* be `npx`
  with `tsx src/mcp.ts`. That is the dev invocation; an installed package runs
  `node <path>/dist/mcp.js`. Both forms are now given, labelled.

No engine change. Nothing to re-run beyond the upgrade itself — but if you configured AWM by
following any of those pages, check `awm doctor` and confirm `Store location` is not inside
`node_modules`.

## 0.15.6 (2026-09-16) — DATA LOSS FIX: the default store lived inside the npm package

**Upgrade to this release before running `npm install -g agent-working-memory@latest` again.**

`awm setup` defaulted the database to `<packageRoot>/data/memory.db` — inside the installed
package. `npm install -g` renames that directory aside and deletes it, so an upgrade took
every memory with it, and `npm uninstall -g` did the same without a word.

Found because a user's upgrade failed with `EBUSY: resource busy or locked` on
`...
pm
ode_modulesgent-working-memory\data\memory.db`. **That failure was the lucky
outcome** — a running AWM process held the file open and npm aborted. With Claude Code closed
it would have succeeded, and the store would have been gone with no error at all.

- **The default is now `~/.awm/memory.db`**, which is what the plugin and Desktop launchers
  already used. Until now the same product had two different defaults depending on how it was
  installed, and only one of them was safe.
- **Re-running `awm setup` rescues an existing store.** Preserving the user's `AWM_DB_PATH` is
  normally the whole point of re-running setup, but not when the preserved value is a
  data-loss bug. Setup now detects a store inside the package, COPIES it (with any `-wal` and
  `-shm` sidecars) to `~/.awm/memory.db`, points the config there, and prints a loud notice.
  The original is left untouched, so the rescue itself cannot destroy anything.
- **`awm doctor` fails on it**, for people who upgrade without re-running setup — the ones most
  at risk.

If you are already affected, copy the file out before your next npm upgrade:

```powershell
mkdir ~/.awm -Force
copy "$env:APPDATA
pm
ode_modulesgent-working-memory\data\memory.db" ~/.awm/memory.db
awm setup --global --db-path ~/.awm/memory.db
```


## 0.15.5 (2026-09-16) — the README had no upgrade instructions

Spotted on the published npm page, which is the only place most people will ever read this.
There was an install path and no upgrade path at all.

`npm install -g agent-working-memory@latest` updates the engine, not the wiring, and the
second step differs by how it was installed: re-run `awm setup --global` for the CLI,
`/plugin marketplace update` + `/plugin install` for the plugin, rebuild the bundle for
Desktop. Then restart, because a running MCP connection keeps the code it loaded at spawn.
`memory_whoami` reports what is really running and cannot be fooled by a stale cache.

The plugin line is the one that bites: a marketplace installed from a local directory does
not refresh itself, and the npm route registers exactly that. Skipping it leaves new engine
code with old hooks — which half-works, and is confusing for it.

`check:release` also stops demanding a Linux run for a release that cannot behave
differently. When there is no stamp for the current version it now looks at the newest one
and carries it forward if `src/` has not moved since, naming the version and commit it is
relying on. A gate that wants a six-minute container run to approve a README edit is a gate
people learn to skip, and this release is exactly that case.


## 0.15.4 (2026-09-15) — provenance tag renamed `surface=` to `client=`

Caught during live verification, before the tag reached more than one row.

`memory_whoami` already reports a `surface` field, and it means the TRANSPORT — `mcp` or
`http`. The new provenance tag used the same word for the CLIENT APPLICATION, so AWM would
print "Surface: mcp" while tagging the same write `surface=claude-code`. Two concepts, one
word, both correct in their own terms, and an hour lost by whoever hits it in six months.

Transport is how the request arrived; client is which application it arrived from. The tag
is now `client=claude-code` / `client=claude-desktop` / `client=cursor`, set from
`AWM_CLIENT`. `whoami`'s `surface` is untouched.

One row in the live store carries the old `surface=claude-code` — the verification write that
exposed the collision. Left as it is: rewriting history to hide the evidence of a good catch
would be the wrong instinct.

Worth noting for anyone querying these tags: neither word is unique to the feature. The store
already held a hand-written `surface=` tag from a 0.14.6 memory and a `client=` tag from a
July note where "client" meant a customer. `client=` is still the better key — it does not
collide with a field `whoami` prints — but a query on it should not assume every hit is
machine-written provenance.


## 0.15.3 (2026-09-14) — the plugin now installs from npm, with no GitHub access

Most AWM users are on Windows and will never clone the repository, so
`/plugin marketplace add CompleteIdeas/agent-working-memory` was the wrong default for them:
it needs GitHub, and it was the only path offered.

The npm package now ships the marketplace. `plugin/` and `.claude-plugin/` are in `files[]`
— 80 KB — so `npm install -g agent-working-memory` puts a complete, installable plugin on
disk. Nothing has to be fetched.

- **`awm plugin`** prints the two lines to paste, with the resolved path for that machine.
  It exists because the path is OS- and install-specific — on Windows typically
  `%APPDATA%
pm
ode_modulesgent-working-memory` — and nobody should be asked to type
  that from memory. It also says plainly when the plugin is missing from the install, and
  which command fixes it.
- The clean-room container test gained eight assertions covering exactly this: that a global
  npm install contains the marketplace, the plugin manifest, the hooks, the skill and the
  launcher; that the marketplace's `source` resolves relative to the package root; and that
  the path `awm plugin` prints really is a marketplace directory. 33 assertions, all passing.

The GitHub route still works and is documented as the alternative for anyone tracking the
repository rather than the release.


## 0.15.2 (2026-09-14) — a new store at an explicit path could silently become PGlite

Found by the new cross-surface end-to-end test, which is the whole argument for having one.

`detectBackendFromDisk()` inferred the backend from `AWM_DB_PATH` only when that path already
existed. For a **new** store it fell through to the conventional defaults in the current
working directory — so running from a checkout that happens to contain a `memory-pglite/`
directory turned `AWM_DB_PATH=/tmp/new-store.db` into a PGlite **directory** at that path.

That is worse than an odd file layout. PGlite is single-process: two surfaces pointed at
"one shared store" would have had the second refuse to start, which is exactly the promise
the Desktop extension is built on. An explicit path now defaults to SQLite and stops, rather
than consulting files that have nothing to do with the path it was given. `AWM_STORE_BACKEND`
still selects PGlite deliberately, and an existing directory is still detected as PGlite.

- **`tests/plugin/cross-surface-e2e.test.ts`** — unzips the real packed `.mcpb`, expands the
  manifest the way Desktop does, writes a memory through the Desktop launcher, then recalls
  it through the Claude Code plugin launcher from the same SQLite file, and checks the
  `client=` tags. It repacks the artifact on every run after the first version of it caught
  a `.mcpb` built twenty minutes before a manifest change.
- Three regression tests in `tests/storage/factory.test.ts` for the backend rule.
- Two existing tests were racing `kill()` with `rmSync` and failed with EBUSY once the fix
  made them create a real SQLite file rather than a directory. They now wait for the process
  to exit before deleting its store — never race a killed process.

Suite 786.


## 0.15.1 (2026-09-14) — the plugin's hooks.json was malformed, so the whole plugin refused to load

A plugin hooks file wraps its event names under a top-level `"hooks"` key, exactly as
`settings.json` does. The generator emitted the event names at the top level instead, and
Claude Code rejected the plugin with "couldn't be loaded".

The symptom was misleading: the MCP server and the `awm-memory` skill both came up fine, so
the 19 tools were there and only the hooks were missing — which reads as a partial failure
rather than a malformed file.

`tests/plugin/plugin-install.test.ts` did not catch it because it asserted the shape I had
assumed rather than the documented one: it read `Object.keys(hooks)` and found the event
names, which is exactly what the broken file contained. A test written from the same wrong
belief as the code cannot fail. It now asserts the wrapper explicitly, against the spec.


## 0.15.0 (2026-09-13) — install it as a Claude Code plugin

`awm setup --global` writes an MCP entry, four hook scripts, and a section appended to your
CLAUDE.md. All of that can be one versioned artifact instead, which removes the setup step
that the previous release was entirely about drifting out of date.

```
/plugin marketplace add CompleteIdeas/agent-working-memory
/plugin install awm@agent-working-memory
```

- **`plugin/` is generated, never hand-written.** `npm run build:plugin` emits it from the
  same modules the installer uses — `HOOK_SCRIPTS` and `AWM_HOOKS_VERSION`,
  `DB_MUTATION_HOOK_SCRIPT`, `AWM_INSTRUCTION_CONTENT`, `RECOMMENDED_ENV`. Maintaining it by
  hand would have made the plugin a *third* copy of the hook wiring, going stale on the same
  schedule as the second one did. `check:release` runs the generator with `--check` and
  **blocks** when the committed output differs.
- **It never edits `settings.json` or your `CLAUDE.md`.** Claude Code owns the wiring and AWM
  only declares it, so the plugin cannot repeat the 0.14.6 rehearsal bug where the hook
  ownership check matched too broadly and deleted two hand-written hooks it had never
  installed. The guidance ships as the `awm-memory` skill instead of being appended to a file
  you own.
- **The store is shared, deliberately.** `bin/awm-mcp-launcher.cjs` defaults `AWM_DB_PATH` to
  `~/.awm/memory.db` — the same file `awm setup --global` writes. A plugin that opened its own
  database would look like it worked while showing you an empty memory. It also resolves the
  server across five locations (explicit override, an AWM checkout, local `node_modules`, the
  global npm root, then `npx` last, because a cold `npx` rebuilds `better-sqlite3` and is
  indistinguishable from a hang).
- **`tests/plugin/plugin-install.test.ts`** walks the install path the way Claude Code does:
  resolves the marketplace entry, expands `${CLAUDE_PLUGIN_ROOT}`, checks every referenced
  file exists and parses, asserts the shipped hooks are byte-identical to `HOOK_SCRIPTS`, then
  starts the MCP server over stdio and requires all 19 tools back. Against a scratch database,
  because the launcher's whole job is to default to the real one.
- New: `docs/plugin.md`, `npm run build:plugin`, `.claude-plugin/marketplace.json`.
  `src/plugin/awm-mcp-launcher.cjs` is a real source file rather than a string inside the
  generator — it is real code, and four layers of backslash escaping inside a template literal
  produced three broken builds before it was moved out.


## 0.14.6 (2026-09-11) — `awm setup` catches up with the system it installs

Everything 0.14.2–0.14.5 changed about how AWM is invoked lived in hand-edited files on one
machine. A fresh `awm setup --global` still produced 0.14.1-era wiring: inline curl checkpoint
hooks with the port fixed at 8401 (falling back to 8402) and the bearer secret baked into
settings.json, **no prime hook at all**, guidance that never mentioned `recall_id`, and an MCP
entry rewritten wholesale on every run — which on a real config would have dropped the three
hand-set rerank flags and repointed the database at the package default.

- **Hooks are shipped scripts, not inline curl.** `awm setup` writes `awm-find-sidecar.cjs`,
  `awm-checkpoint.cjs` and `awm-prime.cjs` to `~/.claude/hooks/`. The finder resolves the
  session's agent from the MCP config governing its cwd (nearest `.mcp.json` walking up, then
  `~/.mcp.json`, `~/.claude.json`, then the record setup leaves in `awm-hooks.json`), probes
  the port range and picks the sidecar whose `/health` reports that agent — newest version
  first. The secret is read from the same config at run time, so a regenerated secret no
  longer silently 401s. Every script fails open: no output, exit 0.
- **Prime hook installed by default.** `UserPromptSubmit → awm-prime.cjs → POST /hooks/prime`
  injects the sidecar's finished text as `additionalContext`, or nothing. `--no-prime` skips
  it; an empty `~/.claude/hooks/awm-prime.disabled` turns it off without uninstalling.
- **Checkpoint hooks forward the whole payload**, so the sidecar can parse `transcript_path`
  for the current task and active files instead of writing a stub.
- **`PRIME_DEFAULTS.minConfidence` 0.25 → 0.10.** Measured 2026-09-11 on the live store: 0.25
  silenced two specific prompts with one clear winner (top score 0.26 / 0.38) and passed a vague
  one at 0.92; the gate is on distribution shape, not relevance. Primed lines now carry
  `[class · age]` so the volatility rubric is mechanical.
- **Re-running setup upgrades instead of resetting.** Precedence for every owned value is
  explicit flag → the existing entry → default; every other env key the user has is carried
  over. `AWM_RERANK2=1 AWM_RERANK_WINDOW=query AWM_RERANK_TAGS=1` are written on a fresh install
  (a value already present wins). Global default agent id is `work` (was `claude`), matching
  what the server derives when the key is absent — one shared `deriveAgentFromDir` in
  `core/agent-id.ts` now serves the server, the installer and the hooks' mirror.
- **settings.json is merged, not overwritten**: AWM-owned groups on Stop / PreCompact /
  SessionEnd / UserPromptSubmit / PostToolUse are replaced; the user's own hooks on those
  events survive. `--hook-port-range` added.
- **`awm doctor` probes the range**: lists live sidecars (`port=agent@version pid`), warns when
  none serves the configured agent, flags pre-0.14.6 inline-curl hooks, a missing or disabled
  prime hook, and missing recommended env.
- **Generated CLAUDE.md guidance** now tells the agent to pass `recall_id` to `memory_feedback`,
  explains `RECALL ABSTAINED` vs genuine absence, documents the hooks and the port range, and
  drops stale `0.8.x`/`0.11.x`/`0.12.x` labels. Hand-maintained sections are still left alone.
- `AWM_SETUP_HOME` overrides the home directory for `awm setup` / `awm doctor`, so an upgrade
  can be rehearsed against a scratch tree.
- New tests: `tests/adapters/hook-scripts.test.ts` (12 — real child processes against fake
  sidecars) and `tests/adapters/claude-code-setup.test.ts` (11).
- **`npm run check:release`** (`scripts/check-release.mjs`, wired into `prepublishOnly`) and
  **`docs/RELEASE.md`**. Every release so far needed a follow-up commit for something
  forgotten; the check blocks on version strings that disagree, on doc-asserted counts that
  no longer match the code, and reports the blast radius of the headline benchmark figures.
  It warns when engine code moved and `src/adapters/` did not — the exact shape of this
  release's bug. Its first run caught two stale version strings in this very README.
- **`npm run test:docker`** validates the release the way a new user receives it: packs the
  real tarball, installs it globally into an empty `node:22-bookworm-slim`, and asserts 24
  things no test on a configured developer machine can reach — `awm setup` writing hooks and
  guidance from nothing, two servers both preferring 8401 where the second **walks to 8402**,
  each shipped hook routing to the sidecar for its own agent, the prime off-switch, and
  `awm doctor` seeing both. It needs no session restart, so it is also the only way to check
  a release from a machine whose own MCP processes are running an older build.
- **`npm run test:linux`** compiles from source inside Linux and runs the whole suite there:
  **65 files, 760 tests, all passing**, matching the Windows baseline. Windows resolves a
  wrong-cased import happily, so `forceConsistentCasingInFileNames` was enforced by nothing
  until a case-sensitive filesystem ran it. The capability had existed before: images
  `awm-linux-test:0.13.1`…`:v0133`, built 2026-08-23 over a copy of `src/` and `tests/` at
  0.13.3, carry `CMD ["npm","run","test:run"]` — images built to do precisely this. But the
  Dockerfile behind them was never committed and there is no CI, so the check quietly
  stopped happening and nothing reported the gap. Both modes are one script
  (`scripts/docker-release-test.sh release|linux|all`) so the Windows path handling cannot
  drift between them.

## 0.14.5 (2026-09-11) — the eval queried as the wrong agent; the real identifier baseline is 92.7%

With the clock pinned (0.14.4) the identifier fixture read 68.0% s@1, and the per-query trace
showed 88 of 96 non-top-1s never appeared in the top-3 at all. A k=50 stage probe found they
never appeared in the top-50 either, and `AWM_DISABLE_POOL_FILTER=1` did not surface them. A
single-query A/B that printed the gold's owner found the cause in one column: **every one was
`agent=personal`**. `tests/realstore-eval/runner.ts` had hardcoded `agentId: 'work'` on every
`activate()` call while the fixture has carried a per-item `agent` field since it was built
(983 work / 333 personal of 1,316). Personal golds were removed by agent isolation before any
scoring ran — **0 of 78 retrievable by construction** — and the benchmark was scoring a product
feature as a ranking failure.

- **Runners query as the gold's own agent** (`it.agent ?? 'work'`): `runner.ts`,
  `temporal-runner.ts`, `miss-stage-probe.ts`, `one-miss-filter-ab.ts`. Adversarial probes
  still query as `work` (absent-fact queries, agent-agnostic). `Item.agent?: string` added.
- **`fixture-category.json` and `fixture-temporal.json` annotated** with each gold's
  `agent_id` from the snapshot (category 318 work / 132 personal; temporal 67 / 34). Probe
  sets are byte-for-byte unchanged; backups kept as `*.bak-20260911`.
- **Corrected identifier baseline, pinned clock + agent-aware, seeded 300, k=3:**
  **s@1 92.7% (278/300), s@5 96.7%, MRR 94.6%**, adversarial silent 90.0%, p50 528 ms,
  **NET +519 tok/recall** (was +71 — 74 recalls that had been paying the ~2,106-token
  code-reading fallback now return the answer). By agent: work 204/222 = 91.9%, personal
  74/78 = 94.9%.
- **The 10 remaining work-scoped misses are real ranking misses**, not fixture ambiguity —
  only 1 of 10 winners is a near-duplicate or contains the identifier (jaccard 0.07–0.29).
  5 are absent from the top-50 (pool stage), 2 are in-pool at ranks 4 and 6 with the
  identifier absent from the rerank passage. That is the actual remaining work.
- Category and temporal fixtures re-measured agent-aware; see `docs/benchmarks.md`.

Every published cross-fixture number before 0.14.5 understated retrieval by the share of
personal golds in its fixture (identifier 25%, category 29%, temporal 34%). Nothing in the
engine changed in this release; the instrument did.

## 0.14.4 (2026-09-11) — the benchmark was ageing: decay clock is now pinnable, and the eval pins it

The identifier-fixture benchmark read **70.0% success@1** one evening and **67.0%** the next
afternoon on a byte-identical snapshot with identical code. The exact earlier commit, checked
out fresh and run on the later day, also read 67.0% — so the code was innocent. Five same-day
runs agreed to the query, so it was not noise.

**Root cause:** ACT-R decay scored every engram by `(Date.now() − createdAt)`. `asOf` had
pinned the temporal *parser* for evals, but decay still read the wall clock, so a "frozen"
snapshot got one day older every day and its scores drifted with it — most on memories under
30 days old, where `log(age)` moves fastest. `docs/benchmarks.md` had attributed the drift to
cross-encoder floating-point nondeterminism; that note is corrected in place.

- **`ActivationQuery.now?: number`** — decay clock override. Defaults to `Date.now()`, so
  production recall still ages normally. Both decay sites in `activate()` read it.
- **`tests/realstore-eval/runner.ts` pins `now` and `asOf` to the snapshot's own newest
  `created_at`**, prints `clock pinned to <ts>`, and accepts `REALSTORE_NOW=<ISO|ms>` to test
  ageing deliberately. Runs now reproduce across days.
- **Per-query trace** written every run (`REALSTORE_TRACE`, default
  `tests/realstore-eval/trace-<snapshot>-<unix>.jsonl`, one line per query:
  `{i, query, goldId, rank, top, topScore}`), so the next unexplained aggregate gap gets
  diffed query by query instead of re-derived from scratch.
- New `tests/decay-clock.test.ts` (3). Full suite green.

**Consequence for every published number:** cross-day comparisons in `benchmarks.md`
(including the 0.13.x category wins and the 10-day regression check) were comparing scores
taken on different days. Within-day A/B arms remain valid — they share a clock. The
pinned-clock baseline recorded below is the new identifier-fixture reference; 70.0 and
67.0 are both retired as artifacts of the hour they ran.

Also in this release, measured with the clock pinned within-day (see `docs/benchmarks.md`):
- `AWM_ENTITY_INDEX_FETCH=1` (D11) changes **0 of 300** answers even on a snapshot backfilled
  from 3% to 74% entity coverage with 73% of gold reachable; +30–55 ms. Stays parked.
- The graph channel touches 85% of top-3 results and changes **0 of 120** of them; the
  cross-encoder ordering is never overturned. 77% of edges are ~0.01-weight `bridge` edges on
  17,605 `pattern:` synthesis nodes, 100% of which have never been recalled.
- New tools: `tests/realstore-eval/backfill-entities.ts` (idempotent entity-index backfill
  from existing tags) and `tests/realstore-eval/graph-contribution-probe.ts`.

## 0.14.3 (2026-09-11) — feedback joins to the recall that produced it; memory_stats reports outcomes

A telemetry review against the live store found that AWM instrumented what it *did* and
not what it *changed*. The one outcome signal — `retrieval_feedback` — had
`activation_event_id = NULL` in **872 of 872 rows**: the engine generated the event id
and dropped it, and the MCP `memory_feedback` path hardcoded `null` (the HTTP route already
accepted an id). Feedback could never be traced to the recall it judged, which made
12,736 activation events a log rather than a training set.

- **`memory_recall` ends with `[recall_id: <uuid>]`** — the activation event this recall
  logged. Every `ActivationResult` also carries `activationEventId` (same value across the
  set, like `confidence`), and the engine exposes `lastActivationEventId`.
- **`memory_feedback` accepts `recall_id`**; omitted, it defaults to the engine's most
  recent activation — the common "recall, use, feedback" turn needs no extra plumbing.
  Verified end to end on an isolated store: both the explicit and the default path produce
  rows that JOIN to `activation_events`.
- **`memory_stats` reports outcome numbers instead of activity counters.** "Edge utility"
  (share of Hebbian edges ever activated) was monotone — it could only rise — and read as
  health when it was not. Replaced with `Write:recall (30d)`, `Never recalled` share, and
  `Recall→use (7d)` (useful share of *linked* feedback; unlinked legacy rows are excluded
  on purpose). Each can move in both directions.
- **Latency as p50 / p90, never a mean.** `activation_events.latency_ms` mixes warm recalls
  with cold model loads and stalls — live store: mean 20 s, median 1.6 s, max 38 min. New
  `getActivationStats` fields `p50LatencyMs` / `p90LatencyMs` on all three backends;
  `avgLatencyMs` is kept for callers but no longer printed.
- New store method `getLinkedFeedbackStats(agentId, windowHours)` (sqlite, pglite,
  postgres) and `EvalEngine.computeUsage()`. New `tests/feedback-join.test.ts` (3).

Not in the package, but done alongside in the user's hooks: the Stop hook
`awm-learn-intents.cjs` was retired. It re-scanned the whole transcript on every Stop
and wrote 177,110 rows in seven days with exactly one `used=true` — a structurally
useless heuristic (does the engram UUID recur in later text). Its replacement is the
identifier-transfer test measured in the 2026-09-10/11 evaluation, to be run once per
session at Stop and to write rows that carry `recall_id`.

## 0.14.2 (2026-09-11) — one sidecar per process: the hook port walks upward instead of giving up

Every Claude Code session spawns its own MCP process, and every one of them asked for
exactly port 8401 for its hook sidecar. On `EADDRINUSE` the sidecar logged "hooks
disabled" and stopped — so with N concurrent sessions only the first had working hooks,
and `memory_whoami` still reported `hookSidecar=8401` in all of them as if it were bound.

Observed 2026-09-11 on a machine with five live sessions: **four had no sidecar at all.**
The one that held 8401 belonged to the *personal* pool, so work-session checkpoints
(PreCompact / SessionEnd) were being posted into the personal agent's process, and a
UserPromptSubmit prime hook pointed at 8401 would have injected personal-store recalls
into work sessions. This is the desktop (multi-session, shared SQLite) shape only; the
docker deployments — one AWM per app, own port — were never affected.

- **Sidecar binds the first free port in `[AWM_HOOK_PORT, +AWM_HOOK_PORT_RANGE)`**
  (default 8401, range 10). A busy preferred port is no longer fatal; the whole range
  busy still fails soft with hooks disabled and never takes the MCP server down.
  `startSidecar` now returns `{ close, boundPort }`.
- **`GET /health` reports `port`, `pid`, `version`** alongside `agentId`, so a hook
  that probes the range can pick the sidecar for *its* agent and prefer the newest build.
- **`memory_whoami` reports the port actually bound** — or `not bound (… hooks disabled)`
  — instead of echoing the environment variable. `buildWhoami` takes an optional
  `boundHookPort`; HTTP-surface callers are unchanged.
- New `tests/sidecar-port-range.test.ts` (5 tests): preferred-free, walk-on-busy, two
  same-agent sidecars on two ports, range-exhausted fails soft, `portRange: 1` preserves
  the old behaviour. Full suite passes.

Verified live with three real `dist/mcp.js` processes (work, work, personal) all
preferring 8401: bound 8401 / 8402 / 8403, `/health` correct on each, a range-probing
checkpoint hook from a work cwd landed in the work log and not the personal one, and a
prime hook injected 5 work memories in ~2.2 s with the personal sidecar live alongside.

Hook-side companion (not part of the package; lives in the user's `~/.claude/hooks`):
a shared `awm-find-sidecar.cjs` probes the range in parallel (~10 ms) and matches on
`/health.agentId` derived from cwd. `awm-prime.cjs` and `awm-checkpoint.cjs` now use it,
and a resolved sidecar *replaces* the fixed fallback list rather than preceding it —
falling through to 8401 after a miss is exactly how the cross-pool leak happened.
Two calibration fixes rode along in `awm-prime.cjs`: `requireConfidence` 0.25 → 0.10
(0.25 abstained on both specific test prompts — a ticket number, a named decision —
while passing a vague one; see 0.14.1 for why) and the hard timeout 2 s → 4 s (warm
`/memory/activate` with rerank measures 1.4–1.8 s, so 2 s lost the race half the time).

## 0.14.1 (2026-09-01) — an empty recall no longer claims the memories are absent

`activate()` returned a bare `[]` when the confidence gate fired, and the MCP layer
rendered it as **"No relevant memories found."** That asserts absence — something the
system cannot know when it withheld matches it had.

Observed in real use: a caller passed `require_confidence: 0.25`, read the empty result as
"the memories are missing", and reported a retrieval failure. The memories existed and
scored **0.268 and 0.295** — comfortably above the `min_score` of 0.05 that governs
individual relevance. Nothing in the output could have corrected that reading.

The confusion is structural, not careless. `min_score` and `require_confidence` are both
thresholds, both default to 0.05, and both sit in the same numeric range — but one is
per-result relevance and the other is the **shape of the whole score distribution**. A
result that passes the first can be withheld by the second, and the naming gives no hint.

- **Abstention is now reported as abstention.** `ActivationQuery.onAbstain` receives an
  `AbstentionInfo` — reason, candidate count, top score, confidence, threshold — instead
  of the caller getting an empty array with no explanation.
- **The MCP reply says `RECALL ABSTAINED — this is NOT "no memories exist"`**, reports how
  many were withheld and the best score, names the distinction from `min_score`, and gives
  the exact remedy (`require_confidence: 0`). A genuinely empty store still says
  "No relevant memories found."
- **`require_confidence` docs now state it is not `min_score`.**

Additive: callers that do not wire `onAbstain` are unaffected. Covered by
`tests/engine/abstention-reporting.test.ts` (4 tests), including one asserting an empty
store does *not* report abstention — if it did, the signal would mean nothing.

Documentation alone would not have fixed this: the guidance already warned that an empty
result may be abstention. The output has to carry it, because that is what a caller reads.

## 0.14.0 (2026-08-28) — retrieval quality, and two behaviour changes

Consolidates everything since **0.13.1**, the last version published to npm. The
individual 0.13.2–0.13.10 entries below remain as the detailed record.

A minor rather than a patch because of what changed, not how long it took: the span
carries two behaviour changes, and `0.13.1 → 0.13.10` would have read as nine bugfixes.

### Behaviour changes — read these two

- **Default recall limit is now 3, was 5.** Measured on 400 real-store probes with the
  rerank flags enabled: k=3 is the only token-**positive** setting (**+115 tok/recall**
  against **−680** at k=5) and is **41% faster** at p50, because `limit` sizes the
  cross-encoder rerank pool. It costs ~0.5pp success@1 — about 3 queries in 400. Pass
  `limit` explicitly, or `mode: 'exploratory'`, when you want breadth.
- **`awm setup` no longer rewrites an instruction file it did not mark.** It previously
  replaced everything between `## Memory (AWM)` and the next heading, which on a real
  `CLAUDE.md` measured **169 of 381 lines (44%) of hand-written operational notes**. It
  now writes generated content between explicit markers and replaces only that range; an
  unmarked legacy section is **backed up and left untouched** unless `force` is passed.

### Retrieval quality

Enable together — `AWM_RERANK2=1 AWM_RERANK_WINDOW=query AWM_RERANK_TAGS=1`. Combined on
450 real-store probes: **success@1 56.4% → 63.8%**, s@5 66.2 → 68.4, MRR 60.6 → 66.0,
with adversarial abstention held at **90.0%**.

- **Second-stage rerank** (`AWM_RERANK2`) — +9.7pp success@1, no added inference.
- **Query-aware rerank window** (`AWM_RERANK_WINDOW=query`) — long-memory success@1
  **25% → 87.5%**. A prefix was the wrong 400 characters.
- **Tags into the rerank passage** (`AWM_RERANK_TAGS`) — +7.4pp. 66.2% of topical tag
  terms never appear in the memory body, invisible to two of three retrieval channels.

Three alternative approaches were tested against the same bars and **rejected**:
re-embedding with tags (+0.3pp), mined dialect aliases (−0.2pp), a larger 768d embedder
(+0.7pp alone, −1.1pp combined).

### Correctness

- **Embedding dimension mismatches are detected** instead of silently scoring 0 on the
  vector channel. A half-migrated corpus previously degraded recall with no error
  anywhere. Surfaced in `GET /health` and `memory_whoami`.
- **`memory_whoami` reports the effective recall configuration**, so "what am I actually
  running" is answerable. This caught a real deployment failure the day it shipped.
- Deterministic "most recent" lookups; `HF_HOME`/`AWM_CACHE_DIR` honoured; PGlite 0.5.6
  fixes the native-Windows MCP crash.

### Guidance shipped to callers

- **Name the category as well as the specifics**, and **tags are not a substitute for
  body text** — the previous advice was producing memories that were maximally specific
  and categorically unreachable.
- **Chain recalls, one hop per call.** AWM is active memory; it answers the query you
  send and does not traverse a chain for you.

### Evaluation

- **LoCoMo retired**, replaced by `tests/realstore-eval` — a frozen snapshot of a real
  11,294-engram store with ground truth by unique-identifier hold-out, where correct
  abstention scores positively.
- **Gauntlet, both arms complete at k=10:** baseline 74.0% vs **81.0%** with the flags
  (+7.0pp, Fisher p=0.31 — not significant, but directionally matching the fixture
  result). All 10 probes flip between identical runs, which is the current ceiling on
  what the suite can resolve.
- `AWM_SPREAD` (D11) **parked permanently** — the best-guarded arm fixed 0 queries.

## 0.13.10 (2026-08-27) — `awm setup` would have deleted your own notes

`upsertAwmSection` replaced everything between `## Memory (AWM)` and the next `## `
heading. Content *above and below* the section survived; content *inside* it did not, and
no backup was taken.

Measured against a real `~/.claude/CLAUDE.md` on the author's machine: the AWM section held
**381 non-blank lines, of which 169 (44%) were not in the shipped template** — and the
section ran to EOF, so it was effectively the whole file. What `awm setup` would have
silently deleted:

- the HTTP API is unreliable as a bare background process (died within the hour, no
  graceful-shutdown line; NSSM/Scheduled Task still not done)
- **a running MCP connection does not hot-reload** — 0 of 51 real recalls in one session
  ever picked up a same-day code change
- call `memory_whoami` before reasoning about AWM's own state
- only `work` and `personal` are valid workspaces — there is no "equihub" workspace

Every one an operational finding that cost real debugging to establish, and none of them
recoverable from the template.

**Generated markers.** New writes wrap the template in
`<!-- AWM:GENERATED:BEGIN … -->` / `<!-- AWM:GENERATED:END -->`. Only the marked range is
replaced on upgrade, so notes written inside the section but outside the markers survive.
The marker text says so in the file, addressed to whoever opens it.

**Legacy sections refuse by default.** An unmarked section cannot be told apart from
hand-written content, so it is **not replaced**: a timestamped `.awm-backup-<ts>` is
written and the caller is told to move anything worth keeping above the heading, then
re-run with `force`. Losing a measured finding costs far more than re-running a command.

Covered by `tests/adapters/upsert-instructions.test.ts` (7 tests), including a case
asserting the hand-written findings survive the refusal. Suite now 722.

## 0.13.9 (2026-08-26) — tell the caller to chain recalls, because that is the caller's job

The gauntlet's `multihop` probe has never passed at any k, and it has been read all along
as an AWM retrieval gap. It is not. Step counts from the k=10 run settle it:

| rep | agent steps | answer | result |
|---|---|---|---|
| 0 | **5** | `falcon` | pass |
| 1 | **1** | `magpie` | fail |
| 2 | **1** | `magpie` | fail |

The probe chains *scheduler → Sarah Chen → owns Cygnus → codename Falcon*, with the three
facts seeded in separate tasks so no single memory holds the answer. When the agent walked
the chain it resolved correctly; when it took one step it answered `magpie` — the most
salient project's codename — from a single blended query. **Every link was retrievable.
The agent stopped asking.** `skill-apply` shows the same signature, failing at 0 steps by
using a project's name where the rule needed its codename.

AWM is *active memory*: it answers the query you send and does not traverse a chain on
your behalf, by design — "a memory space for an LLM, not one containing an LLM". Nothing
in the shipped guidance said so.

- **New `### Chain recalls — one hop per call` section** in the installed instruction
  template: how to recognise a chain (an entity named by *role* rather than identity, or a
  rule operating on an attribute not yet looked up), how to walk it one hop at a time, and
  the specific failure mode of answering from the first recall.

Same shape as 0.13.6: the defect was in what the caller was told to do, so it is fixed in
the guidance rather than compensated for in the ranker.

Existing installs keep their current template — re-run `awm setup` to regenerate.

## 0.13.8 (2026-08-26) — the default recall limit was costing more than it returned

Default `limit` on `memory_recall` drops **5 → 3**, along with the two push-style
auto-recalls (`memory_restore`, `memory_task_begin`).

Measured on 400 real-store probes with all three 0.13.x rerank flags enabled — the
configuration the original token-economics run never recorded:

| k | s@1 | s@5 | effective answer rate | NET tok/recall | p50 |
|---|---|---|---|---|---|
| **3** | 70.0% | 73.0% | 72.5% | **+115** | **511ms** |
| 5 | 70.5% | 73.8% | 73.3% | −680 | 865ms |
| 7 | 69.3% | 72.8% | 72.3% | −1381 | 905ms |

**k=3 is the only token-positive setting.** Against k=5 it costs 0.5pp success@1 and
0.8pp effective answer rate — about 3 queries in 400, inside noise — and buys 795
tok/recall plus a 41% latency reduction. Adversarial abstention held at 90.0% and
sufficiency at 99.3% in every arm, so neither selectivity nor answer-carrying degraded.

The latency gain is mechanical: `limit` sizes the rerank pool through
`topN = sorted.slice(0, limit * topNMult)`, and cross-encoder rerank is ~90% of warm
recall latency.

**What this does not measure.** Sufficiency asks whether the answer was *delivered*, not
whether the 4th and 5th results helped an agent orient. Callers wanting breadth pass
`limit` explicitly or use `mode: 'exploratory'` — only the default moved.

Also fixed: the real-store runner reported `SUFFICIENCY 0.0%` on the category fixture,
whose queries are absent from the gold body by construction, and then derived token
economics from that zero. It now reports "n/a for this fixture" and suppresses the
economics rather than printing a confident, meaningless number.

## 0.13.7 (2026-08-26) — a half-migrated corpus was silently scoring zero

`cosineSimilarity` returns 0 when two vectors differ in length. The maths is right and the
guard was correct — but it was **silent**, across 7 call sites including the recall scoring
loop (`activation.ts:651`) and vector search (`sqlite.ts:809`).

The failure that hides: change `AWM_EMBED_MODEL` without re-embedding, or interrupt a
migration, and every un-migrated memory scores exactly 0.0 on the vector channel. Recall
still answers — BM25 is unaffected — so nothing errors, nothing logs, and quality quietly
collapses for part of the store. The only symptom is "results got worse".

Same failure shape that read as "bge-base is catastrophic" during the retrievability
campaign, when the real cause was a re-embed killed at 4,109/8,703. The **eval** scripts
got a completeness assertion at the time; production had nothing.

- **Mismatches are counted and warned once per process** — once, not once per call: the
  recall loop would flood stderr, and a per-call warning is one nobody reads.
- **Still returns 0, still never throws.** It runs over every candidate on every recall, so
  throwing would escalate degraded quality into an outage.
- **An empty vector does not count** — a legitimate not-yet-embedded state; counting it
  would make the signal permanently noisy and therefore useless.
- **Surfaced in `GET /health` (`embeddingIntegrity`) and `memory_whoami`** — the same pair
  that caught the 0.13.5 deployment failure. Both stay silent when healthy, because a line
  that always reads "0 mismatches" trains people to skip it.

Covered by `tests/core/embedding-integrity.test.ts` (6 tests). Suite now **715 passing**.

## 0.13.6 (2026-08-24) — the writing guidance was causing the problem it warned about

A memory reading "private plan memory peaked 88%, scale P1v3 -> P2v3" could not be recalled by the
words its own author used to ask for it — verified: **not in the top 40 candidates** for "azure app
service plan capacity increase internal application". Its body contains no "azure", no "capacity",
no "App Service Plan". Only `topic=azure`, as a tag.

The shipped guidance produced that. "Pick the most specific topic. Not `auth` —
`auth-magic-link-rate-limit`" pushes *away* from category words, and combined with "include 2+
retrievable identifiers" it reliably yields memories that are maximally specific and categorically
anonymous.

- **Name the CATEGORY as well as the specifics.** Specifics make a memory precise; category words
  make it *reachable*. Write the system/product/domain nouns next to the identifiers. The guidance
  now says explicitly that this cuts against "most specific topic", which governs the `topic` TAG
  and is not licence to omit the category from the body.
- **Tags are NOT a substitute for body text.** Only BM25 indexes tags; the embedding
  (`write-pipeline.ts`) and the cross-encoder rerank passage (`activation.ts`) are both built from
  `concept + content`. A word that exists only as a tag is invisible to two of three retrieval
  channels — including the one that decides final ordering since 0.13.4.

Scale of the problem on a real 11,294-engram store: of 7,791 memories carrying topical tags,
**94.3% are missing at least one of their own topical terms from the body**, and **66.2% of those
terms never appear in the text at all**.

## 0.13.5 (2026-08-24) — `memory_whoami` reports the effective recall configuration

Version alone does not answer "what am I actually running". A current build can have the
behaviour-changing recall flags unset, or set to something unintended. `GET /health` gained this in
0.13.4, but HTTP is off by default, so an MCP-only session had no way to see it.

- **`Recall config:` line**, driven by the same `RECALL_FLAGS` source of truth as `/health` and the
  eval tracer — so a new flag appears in all three automatically, with no third place to keep in
  sync.

```
Mode: standalone · Surface: mcp · Version: 0.13.5
Recall config: rerank2=1,rerank_window=query
```

This caught a real deployment failure the day it shipped: a submodule bump reported the new version
while the flags had silently not reached the process, because a project-level `.mcp.json` was
overriding the config being edited. On version alone that looks like success.

## 0.13.4 (2026-08-24) — second-stage rerank, and the reranker could only see 400 characters

Two independent findings, which must ship together.

- **Phase 9b — "rerank the rerank" (`AWM_RERANK2`).** Final order was a blend with `rerankWeight`
  capped at 0.7, so `composite` (decay, Hebbian, salience) always kept ≥30% of the vote. Measured
  on 616 LoCoMo probes: the blend disagrees with the cross-encoder about rank 1 on **38.6%** of
  queries, and where the disagreement is decidable **the cross-encoder is right 77% of the time**
  (61 vs 18). Re-sorting the returned window by `rerankerScore` alone is worth **+9.7pp success@1**
  (paired McNemar, p<0.001), and costs no additional inference — the scores already existed and
  were being partly discarded.

  Placed after the agreement gate, after `computeRecallConfidence` and after the `requireConfidence`
  check, so it cannot influence abstention. That predicted 0 broken / 0 fixed on adversarial;
  **measured 0 and 0.**

- **Query-aware rerank window (`AWM_RERANK_WINDOW=query`).** Passages were truncated to the first
  400 characters. That truncation is necessary — cross-encoders pad to the longest passage in a
  batch, and rerank is already ~90% of warm recall latency — but a PREFIX is the wrong 400 chars.
  On a real store, canonical memories are median 1,965 chars and 98.7% exceed 400, so the reranker
  could not see **78.8%** of their vocabulary, and **99.9%** of long canonical memories carry
  identifiers only past char 400.

  Spending the same budget on the window densest in query terms takes long-memory success@1 from
  **25% to 87.5%**. Cost: zero added tokens (same budget, same padding), 0.574 ms CPU per
  40-candidate pool — 0.07% of the rerank step.

**They must be enabled together.** `AWM_RERANK2` alone regresses long-memory recall — s@5 91.7% →
25.0% — because `composite` carries BM25 over *full* content and was compensating for the
reranker's 400-char blindness. Making the blind reranker authoritative removes that cover.

Also: `GET /health` now self-reports the effective recall configuration, so a benchmark can assert
it measured the system it configured.

## 0.13.3 (2026-08-23) — token-aware recall

AWM's benchmark has always shown a 9.8:1 aggregate token win over file retrieval, but that number
hides the shape of it: AWM needs far fewer calls, while each call costs MORE — 4,514 tokens against
2,106. Per-call cost was the exposed flank and callers had no way to bound it. This release makes
recall token-aware in both directions: bounded on request, and always accounted for.

- **`memory_recall` gains `max_tokens`.** `limit` is a COUNT and is token-blind — five results may
  cost 400 tokens or 4,000. `max_tokens` bounds the whole reply. Results are packed by
  value-per-token (a greedy knapsack heuristic) with one deliberate exception: the top-scored
  result gets first refusal, because pure density packing will drop the single most relevant memory
  for the crime of being long. Selection is by density; output stays in score order. Omitting
  `max_tokens` preserves the old behaviour exactly.
- **Every recall now reports its own cost** — `[awm: ~412 tok · 3/8 results · budget 500 · ~900 tok
  withheld]`. Roughly 20 tokens to say what a call spent, which is what makes per-call cost visible
  outside an offline benchmark. A budget too small for even the best match now says so, rather than
  looking like "no memories found" — a different fact, and one that would send the caller off to
  read code AWM could have answered.
- **New `POST /hooks/prime`** — ready-to-inject context for a Claude Code `UserPromptSubmit` hook,
  so recall stops depending on the agent remembering to ask for it (AWM's own documented #1 failure
  mode). It runs on every prompt, so its defaults are deliberately timid: it abstains below 0.25
  confidence, hard-caps at 600 tokens using the same packer as `memory_recall`, and returns an
  empty injection rather than an error on any failure — a hook that errors on every prompt is worse
  than no hook. See `docs/integrations/claude-code-prime-hook.md`.
- **Measured** (8 seeded memories, identical query, Windows and Linux): budgets of 1000/600/400/250/150
  produced 681/504/337/179/100 tokens at 8/6/4/2/1 results, with the top-scored result retained in 5
  of 6 squeezes. Priming injected 161 tokens on an on-topic prompt and stayed silent on an off-topic
  one.
- **Three defects were caught by the end-to-end evals that the unit tests did not**, all of the same
  shape — components correct in isolation, assembled behaviour wrong: the accounting footer was
  itself unbudgeted (600/250/80 came back as 601/256/95); after fixing that, a zero effective budget
  fell through the "unbudgeted" guard and returned the FULL result set on the tightest budgets; and
  the first token-cap test passed while injecting nothing at all, because a diffuse prompt tripped
  abstention and an empty string fits any cap. The evals now fail loudly on the last one.


## 0.13.2 (2026-08-23) — deterministic "most recent" lookups (cross-platform correctness)

Found by running the full suite inside a Linux container for the first time. One test failed on
Linux that passes on Windows, and the underlying defect turned out to affect two functions
across all three storage backends — six sites in total, only one of which any test covered.

- **Root cause:** `created_at` is millisecond-resolution, and both `findActiveMatchByConcept()`
  and `getLatestEngram()` ended their queries with `ORDER BY created_at DESC LIMIT 1` and **no
  secondary sort key**. Two engrams written in the same millisecond therefore TIE, and which row
  came back was left to the engine. Windows' coarser timer resolution happened to separate
  back-to-back writes, which is why this was invisible there; on Linux they land in the same
  millisecond and the result is arbitrary.
- **Why it matters beyond the failing test:** `findActiveMatchByConcept()` is the write path's
  "does this concept already exist?" check (`src/api/routes.ts:151`, `:470`) — a wrong answer
  means **supersede/reinforce can target the wrong engram**. `getLatestEngram()` builds
  **temporal adjacency edges**, so a nondeterministic "latest" wires up **wrong associative
  links** in the graph. Neither had a test covering the tie.
- **Fix:** added a deterministic tiebreak at all six sites. SQLite uses `rowid DESC` — monotonic
  with insert order, so it is both deterministic *and* chronologically correct. PGlite and
  Postgres use `id DESC`: deterministic, though not chronological, because Postgres has no
  stable insert-order column (`ctid` moves on update/vacuum). The asymmetry is documented inline.
- **Test note:** the regression test creates its two engrams back-to-back with no delay, so they
  genuinely tie. Its old comment claimed "Slight delay via a second creation to differentiate
  createdAt" — there was no delay, which is exactly why it caught this. The comment now says so,
  with a warning not to "fix" it by adding a sleep.
- **Verified:** Linux container 51/51 test files passing (was 50/51) and the MCP stdio smoke test
  fully green; Windows re-run of the affected files still passing, so no regression.


## 0.13.1 (2026-08-23) — `HF_HOME`/`AWM_CACHE_DIR` actually work now

Follow-up finding from the 0.13.0 Docker side-by-side comparison: the flan-t5 query-expander
model was re-downloading on every fresh container instead of hitting a warm cache, even in a
container with a volume mounted specifically for that purpose. Traced past the Docker test
artifact to the real root cause, which turned out to be a production defect, not a test
artifact.

- **Root cause:** `@huggingface/transformers` (the ONNX runtime AWM uses for its three local
  models) has no environment-variable support for its cache directory — only a code-set
  `env.cacheDir`, which AWM never set. Left unset, it defaults to a path inside
  `@huggingface/transformers`'s own `node_modules` install directory
  (`DEFAULT_CACHE_DIR` in `node_modules/@huggingface/transformers/src/env.js`), which is wiped
  by every `npm install`/`npm ci` — i.e. every Docker rebuild and every global AWM upgrade,
  in any deployment, re-downloads all three models (~124MB combined) from scratch.
- **`docs/deployment.md` has instructed `HF_HOME=/data/models` for Railway/Fly/Render/systemd
  persistence since it was written.** That variable was a silent no-op the entire time —
  nothing in AWM ever read it. Any real deployment that followed AWM's own documented advice
  was still re-downloading models on every cold start. This is fixed with zero config changes
  required on the deploying side; existing `HF_HOME` settings now simply start working.
- **Fix:** new `src/core/model-cache.ts`, `ensureModelCacheDir()`, called once before the first
  model load in each of the three loading modules (`embeddings.ts`, `reranker.ts`,
  `query-expander.ts`). Precedence: `AWM_CACHE_DIR` (AWM-specific override, previously
  referenced in `docs/architecture.md` but also never actually implemented) > `HF_HOME`
  (standard Hugging Face convention) > `<package-root>/data/models` (new default — previously
  the effective default was ephemeral too, just less visibly so, since it lived inside
  `node_modules`).
- **Verified three ways**, not just a passing typecheck: (1) full test suite, 610/610 passing,
  no regressions — this only changes *where* models land, not model behavior; (2) a live MCP
  boot with `HF_HOME` set to a scratch directory exactly as `docs/deployment.md` instructs,
  confirming all three models' ONNX/config/tokenizer files land under that directory and the
  old `node_modules/@huggingface/transformers/.cache` path stays empty; (3) read the actual
  `@huggingface/transformers` source (`src/env.js`, `src/utils/hub.js`) to confirm `env.cacheDir`
  is the only consumed setting and a plain path string is all `FileCache` expects — no special
  formatting needed.
- Docs: `docs/architecture.md`'s ML Models section corrected (previously claimed
  `~/.cache/huggingface/`, which was never actually true); `docs/deployment.md`'s existing
  `HF_HOME` guidance required no content change — it was already correct advice that the code
  just wasn't honoring — added a one-line note confirming it's live as of this version.

## 0.13.0 (2026-08-22) — PGlite bumped to 0.5.6, fixing the native-Windows crash

`@electric-sql/pglite` upgraded from the long-pinned `0.4.6` to `^0.5.6`, plus a new
dependency `@electric-sql/pglite-pgvector@^0.0.7`. Minor bump, not a patch: real
dependency change, a real bug fix, and a required import-path change for anyone
who imported `@electric-sql/pglite/vector` directly (unlikely outside AWM itself,
but noted).

- **Fixes the PGlite MCP crash on native Windows** (`RuntimeError: Aborted()` from
  the WASM module during init, surfacing as MCP `-32000: Connection closed` —
  previously the only known fix was "switch back to SQLite"). Confirmed two ways:
  (1) direct repro on the exact machine/Node version that originally hit it — clean
  boot, full JSON-RPC write/recall roundtrip, zero crash; (2) a controlled Docker
  side-by-side (old-pglite / new-pglite / SQLite reference) showing **zero
  functional regression** — all four eval-harness scores bit-identical across all
  three backends (Recall@5 0.980, associative 1.000, dedup-F1 0.966, temporal-ρ
  0.932), full vitest 601/610 in both PGlite versions with the *same* 9 pre-existing
  environment-flaky tests (ML model loading in a fresh container, unrelated to
  PGlite), PGlite-specific subset 38/38 in both. Full comparison data on file.
- **Required fix, not optional:** upstream PGlite `0.5.0` moved `pgvector` out of
  the core package into its own `@electric-sql/pglite-pgvector` package — the old
  `@electric-sql/pglite/vector` subpath export no longer exists. `src/storage/pglite.ts`
  and `src/cli/migrate.ts` updated to import from the new package. Same
  `extensions: { vector }` usage pattern at the call site — nothing else changes.
- **Upstream context:** PGlite `0.5.0` also upgraded its embedded engine to real
  **Postgres 18.3** — the actual parity-relevant milestone, and the reason this was
  worth chasing down rather than leaving the version pinned indefinitely.
- **Separately surfaced, not fixed here:** the `flan-t5` query-expander model failed
  to load in ephemeral Docker containers during testing — root-caused to the model
  cache path not matching where Node's HuggingFace client actually caches to in a
  container. Backend-independent (reproduced identically regardless of PGlite
  version), so it didn't block this release, but it's a real gap for anyone
  deploying AWM in Docker/Railway. Tracked for a follow-up.

610/610 tests pass (native), typecheck clean, full rebuild verified before tagging.

## 0.12.3 (2026-08-22) — documentation reconciliation: the installer template, tool counts, and a readability pass

No code/behavior change outside one content string (`AWM_INSTRUCTION_CONTENT`, the
template every `awm setup` writes into a fresh install). Everything else is docs.
Prompted by an audit that found the docs had drifted six releases behind the code —
some claims dated back to v0.7.x/v0.8.5 while the build was at v0.12.2.

- **The installed CLAUDE.md/AGENTS.md template was missing 0.12.0 features
  entirely** (`src/adapters/common.ts`, shared by all four adapters: Claude Code,
  Codex, Cursor, HTTP): the entity inverted index (D9/D11) was never mentioned, so
  a new install never learned identifier tags feed an exact-match index or that
  `AWM_ENTITY_INDEX_FETCH` exists; `valid_from`/`valid_to` temporal expiry was never
  taught anywhere. Two features were also miscategorized — `memory_whoami` filed as
  a "diagnostic env var" under a "Recall pipeline (0.7.x)" heading (it's an MCP tool
  from 0.12.0, not an env var) and `AWM_SLOW_WRITE_MS` under the same wrong heading
  (it's write-pipeline telemetry, not recall). Both fixed.
- **The real tool count is 19, not 16/17** — `onboard_scan` and `onboard_questions`
  (warm-start tools) were missing from every count across every doc, including one
  the author caught only after running `tests/mcp-smoke.ts` directly and getting a
  different number than what a source grep had produced. Fixed everywhere: 17 core
  memory tools + 2 onboarding tools = 19. `README.md` had disagreed with *itself*
  (16 in one section, 14 in its own architecture diagram) before this pass.
- **`README.md`'s changelog dump trimmed from ~320 lines to a current-release
  summary + a pointer to `CHANGELOG.md`.** Nothing lost — full history was always in
  CHANGELOG.md — but a reader landing on the README to evaluate the project had to
  scroll past nine versions of patch notes before reaching Integrations/Project
  Status/License. The "## What's New (Unreleased — 2026-07-30 wave)" section was
  also mislabeled: that work shipped as 0.12.0 three weeks ago.
- **A real functional bug**: `team-setup-guide.md` (and README's own Quick Start)
  said "Node.js 20+", while `quickstart.md` and `user-guide.md` correctly said
  Node 22+ is required (Node 20 hit EOL 2026-04-30, AWM 0.8.6+ requires 22). A
  reader following the team guide specifically could have installed the wrong
  runtime. Fixed in both places.
- **`architecture.md`'s PGlite roadmap** named 0.9.x/1.0 version targets that are
  now three-plus releases overdue (SQLite is still the default; the actual plan
  shipped a networked Postgres backend directly in 0.10.0 instead). Annotated as
  historical rather than left as a live-looking schedule, since the real plan
  wasn't reconstructable without guessing.
- **Smaller accuracy fixes**: `user-guide.md` had a hardcoded `"version":"0.7.16"`
  in an example response and claimed `47 tests`/`test:mcp # 7 tests` — vitest is
  now 610 tests; `test:mcp` was independently re-verified by running it (7 checks,
  confirming that number and correcting a wrong "5" this same pass had introduced
  before the tool-count investigation caught the real 19). Missing environment
  variables added to README's table (`AWM_SLOW_WRITE_MS`, `AWM_ENTITY_INDEX_FETCH`,
  `AWM_ENTITY_INDEX_CAP`). Stale benchmark numbers (last re-run 2026-06-17 on the
  0.9-staged line) annotated rather than silently implied current — re-measuring
  them was out of scope for a docs pass.
- **Readability**: added an `onboarding-vocabulary.md` pointer to README's dense
  differentiator table (product-overview.md and user-guide.md already had one;
  README, the most-read entry point, didn't) and a "Named things" row calling out
  the entity index as a concrete differentiator vs. plain vector stores.

No test asserted the exact shape of any changed content; 610/610 pass after a clean
rebuild, confirmed before and after this entry was written.

## 0.12.2 (2026-08-21) — eager warm at MCP startup + sidecar warm recall for hooks

Both changes come from a measured latency decomposition on a live 29,750-engram store
(cold ~3.0s = slim-cache warm 0.9s + three model loads ~1.8s; warm recall 897ms, ~90% of
which is cross-encoder compute over the 40-candidate pool).

- **`mcp.ts` now eager-warms at startup** (fire-and-forget: three ML models + SQLite slim
  cache), mirroring what `index.ts` has done since 0.7.14. Previously every MCP session paid
  the full ~3s cold cost on its *first recall* — the "first recall is slow, so recall gets
  avoided" failure mode. The cost now overlaps session startup. Escape hatch:
  `AWM_NO_EAGER_WARM=1`.
- **Hook sidecar: `POST /memory/activate`** — warm recall for Claude Code hooks. The sidecar
  runs in the same process as the activation engine and its loaded models, so a
  UserPromptSubmit hook gets ~0.8s warm recall with **no standing server**; the process
  lifecycle is owned by the session that spawned it. Bearer-auth gated; returns a trimmed
  subset of the HTTP API's response shape (no embeddings/phase scores). `SidecarDeps.activate`
  is optional, so older callers are unaffected. New `tests/sidecar-activate.test.ts` (6 tests,
  first sidecar coverage).
- **Model-load log lines moved to stderr** (`embeddings.ts`, `reranker.ts`,
  `query-expander.ts`): they previously wrote to stdout, which inside the stdio MCP server is
  the JSON-RPC channel. Pre-existing lazily-triggered behavior; eager warm made fixing it
  mandatory. Verified: 0 bytes on stdout at startup.
- 610/610 tests; live end-to-end verified (fresh `dist/mcp.js` on the live store: eager warm
  fires stderr-only, sidecar route answers warm in ~0.8s, auth 401 without token, confidence
  abstention passes through as empty results).

## 0.12.1 (2026-08-21) — recall results carry engram ids

- **`memory_recall` result lines now include `[id: <engram-id>]`**, right after the score.
  Previously the id existed on every result internally (and was logged to `activation_events`),
  but the MCP text response never surfaced it — so a recalled-but-not-yet-written memory could
  not be fed into `memory_feedback` or `memory_supersede` without a separate lookup. Those two
  tools' parameter descriptions already claimed the id comes "from memory_recall results";
  0.12.1 makes that true. `memory_supersede`'s `old_engram_id` description also now says so
  explicitly.
- Formatting logic extracted from an inline closure in `mcp.ts` into `core/format-recall.ts`
  (`formatRecallResultLine`), so it is unit-testable without booting the MCP server. New
  `tests/format-recall.test.ts` (5 tests). No behavior change beyond the id.
- 604/604 tests, MCP smoke test verified end-to-end against a live server.

## 0.12.0 (2026-07-30) — eval-driven hardening: telemetry, security defaults, memory spine, cognition recipes, entity index

The D1–D16 design-proposal implementation waves (see `docs/archive/design-proposals-2026-07-30.md`),
grounded in a full-stack eval and accepted end-to-end on the memory gauntlet
(`docs/archive/gauntlet-baseline-2026-07-30.md`: 74%±5pp memory-dependent vs 0% no-memory control).
All changes additive; 599/599 tests.

### Added (D1/D3 — 2026-07-30 Wave 1)
- **Write-path telemetry (D1):** always-on slow-write attribution — any write over `AWM_SLOW_WRITE_MS` (default 250ms, `0` disables) logs one stderr line with embed/novelty/persist phase times, event-loop lag, in-process consolidation state, SQLITE_BUSY flag, and embed-model cold-load ms. Consolidation cycles >5s log their duration. New module `src/core/write-telemetry.ts`; loop-lag monitor started in both `mcp.ts` and `index.ts`.
- **Instance identity (D3):** `memory_whoami` MCP tool + `GET /whoami` HTTP route — agent id, workspace, mode (standalone/hive), backend, store path, code provenance, ports, and sibling agent spaces in the same store (new `listAgentIds()` on all three backends).

### Changed (D4 — config-over-code + truth-in-docs, 2026-07-30)
- **Salience feedback detection is configurable:** `AWM_FEEDBACK_NAMES` / `AWM_FEEDBACK_VERBS` (comma lists) replace the hardcoded staff-name regex. Built-in default preserves existing installs; 1.0 will flip the default to empty with installer seeding.
- **`AWM_DISABLE_POOL_FILTER=1` is now implemented** (documented since 0.7.x, unread since the 0.8.x native-vector refactor): scores ALL active candidates — no vector top-K cut, no similarity floor.
- **Honest pipeline header:** `activation.ts` now documents phases as shipped, with default-OFF phases (spread/graph walk, query bridge) marked.
- Narrative sweep: "Removed in 2.0" → actual version; MCP tool list corrected to 19 incl. `memory_whoami`; adapter template documents `AWM_SLOW_WRITE_MS` and `whoami`.

### Added (Wave 2: D5/D8/D12/D15 — 2026-07-30)
- **Memory spine — provenance (D5, log-only):** every engram can carry `origin_class` (`user-stated | tool-output | inference | recipe`), `writer_session`, and `recipe_id`. Recorded on write across all three backends (idempotent migrations); never used in ranking until an eval proves benefit (D6).
- **Temporal validity + conflict surfacing (D8):** `valid_from`/`valid_to` bi-temporal fields; MCP recall now shows `[valid until …]` and flags superseded memories that still rank with "⚠ SUPERSEDED by <id>" instead of silently down-ranking them.
- **Discard audit (D12):** low-salience discards keep their reason codes in the write response with an actionable advisory ("retry with memory_class: 'canonical' if this must survive"); `discardRegret` metric implemented — low-salience engrams later accessed (the filter demoted something the agent needed).
- **Consolidation visibility (D15):** `GET /health` reports `consolidation.schedulerDisabled` / `cycleRunning` / active-cycle age — finishing the long-unwired May "DMN endpoint" (P2).

### Added (Wave 3: D14/D9 — 2026-07-30)
- **Cognition Recipe Contract (D14):** AWM stays a memory space for an LLM, not containing one. New `src/recipes/` ships versioned recipes (prompt + strict output contract) the HOST agent runs as a separate focused pass: `skill-derivation@1` (procedural distillation, ported from memory-working-agent #14) and `friction-lesson@1` (Reflexion-style failure lessons). `memory_task_end` responses append the recipe invitations with gates; `memory_write` validates recipe-attributed write-backs (`origin_class: 'recipe'` + `recipe_id`) — unknown recipes and malformed shapes are rejected with the contract echoed, well-formed ones get standardized tags (`topic=skill`/`skill=<slug>`, `topic=friction`/`about=<slug>`) and `canonical` class. Adapter template documents the flow.
- **Entity inverted index (D9, write-time only):** new `entity_mentions` + `entity_aliases` tables on all three backends. Entities are extracted ONLY from structured sources (prefix tags like `person=`, `ticket=`, `event=`; auto-tagger `entity:` tags) — normalized `key:value`, no free-text guessing. Populated best-effort on every write; `getEngramIdsByEntity()` with alias resolution. Retrieval ranking is intentionally unchanged until D11 re-tests graph features against the index. No backfill of pre-existing engrams yet (planned alongside D11).

### Added (D11 — entity-index retrieval + spread guards, 2026-07-30)
- **Entity-index candidate injection (`AWM_ENTITY_INDEX_FETCH=1`, default-off pending eval):** query-named entities (proper nouns, bare numeric ids) resolve through the D9 inverted index — including `entity_aliases`, so an alias query reaches facts no lexical/vector channel can ("Starbox" → `horse:thunder`). Injected candidates get NO score boost but a guaranteed cross-encoder audition (exempt from topN cut, minScore floor, rerank-pool slice, and the rerank-skip heuristic); the index also vouches for weak in-pool candidates it confirms. Bounded by `AWM_ENTITY_INDEX_CAP` (12). New `searchEntities()` on all three backends (mentions ∪ aliases).
- **SYNAPSE-style lateral inhibition in spreading activation (`AWM_SPREAD_INHIBIT`, default 0=off):** divisive normalization within each iteration — competing receivers suppress each other, the published fix for the displacing-gold regression that parked `AWM_SPREAD`. Staged for the tracer-judged re-test.
- Gauntlet acceptance (MWA memory suite, k=3): 74%±5pp memory-dependent with the highest floor and tightest CI of six measured configs; entity index live-populated (215–311 mentions/store) via write-time D9 extraction.

### Changed (D2 — security defaults, 2026-07-30)
- **HTTP server binds `127.0.0.1` by default** (was `0.0.0.0`). Widen with `AWM_BIND`. **BREAKING for remote consumers:** widening beyond loopback without `AWM_API_KEY` now refuses to start (fail-closed); override on trusted networks with `AWM_ALLOW_INSECURE=1`.
- **Coordination session tokens:** `AWM_COORD_REQUIRE_TOKENS=1` closes the omit-the-header bypass (absent token → 403). Default remains backward-compatible with a startup notice; the network perimeter is the bind + API-key gate.
- Removed `.env.bak` from the repo.

## 0.11.0 (2026-07-03) — `awm onboard`: warm-start a cold store from docs + repo

The cold-start problem: a fresh store knows nothing, so recall returns nothing until enough
interactions accumulate. Onboarding derives a seed set of memories up front so an agent is
useful on a project from the first turn. Includes the 0.10.1 version-reporting fix (below),
which was never separately published to npm.

- **`awm onboard <docs> [--repo <path>] [--project <name>] [--purpose "…"]`** — scans docs
  (Markdown, one atomic memory per heading section) + the repo (package.json stack, layout)
  into **recall-shaped** memories (concept/content/tags), not raw chunks. Emits an
  `awm import`-compatible pack (JSON) + a human review file (Markdown): the review file is the
  edit/approve surface, then `awm import --dedupe` loads it. Seed facts are `canonical` (they
  bypass the salience filter, which would otherwise drop low-novelty seed). Model-free +
  deterministic (content-hashed ids → idempotent re-runs), no API keys.
- **Agent-driven interactive tier (no AWM→LLM calls).** The host agent (Codex, Claude Code,
  MWA) drives the interview using two new MCP tools — `onboard_scan` (deterministic docs+repo
  scan → candidate memories to refine) and `onboard_questions` (the interview, anchored on
  "what is the goal of this memory system?"). The agent refines, confirms with the user, then
  saves via `memory_write`. Works air-gapped/locked-down (local models, local MCP).
- **The onboarding skill is a memory.** `awm setup` seeds a canonical "onboard a new project"
  skill (idempotent) so the agent can *recall its own how-to*. A cold-store nudge in
  `memory_restore` prompts the agent to warm-start when the store has <3 memories.
- **npm README links fixed.** Added the `repository`/`homepage`/`bugs` fields (npm needs
  `repository` to resolve README links) and rewrote all in-README doc links to **absolute**
  GitHub / GitHub Pages URLs, so they resolve on npmjs.com (relative links were breaking there).

## 0.10.1 (2026-07-03) — version reporting reads package.json (no more stale literals) + README refresh

Patch: no functional/API change, no recall-behavior change. Fixes version-reporting drift and
documents 0.10.0's Postgres backend in the README.

- **Reported version is now the truth.** Hand-maintained version strings had drifted — a 0.10.0
  build announced itself as `0.8.5` (startup banner), `0.8.8` (`/health` + MCP server), and `0.9.2`
  (`awm export` payload). New `src/version.ts` reads `version` from `package.json` at runtime;
  `index.ts`, `api/routes.ts` (`/health`), `mcp.ts` (MCP server, both paths), and `cli.ts` (export
  envelope) now use it, so the reported number can never diverge from the build again.
- **README refresh.** Adds a "What's New in v0.10.0" section (Postgres backend, backend-agnostic
  import/export, merge/import data-integrity fixes, cross-agent contamination guard) and documents
  `AWM_STORE_BACKEND=postgres` + `AWM_DATABASE_URL`.

## 0.10.0 (2026-07-02) — networked Postgres backend + backend-agnostic import/export + data-movement/write-pipeline fixes

First public 0.10.0 (npm was at 0.9.1). Correctness/stability fixes surfaced by a deep audit
(see MWA `docs/gap-analysis-2026-07.md`), on top of the Postgres/import-export groundwork below.

- **`awm merge` no longer silently drops data** — the hand-rolled merge used a truncated schema that
  omitted `embedding`, `memory_class`/`memory_type`, task/supersession columns and never populated the
  FTS index (killing both vector AND BM25 recall for merged rows). Rewritten to initialize the target
  through `EngramStore` (authoritative schema + FTS triggers) and route every source engram through
  `createEngram` (+ stage/retracted restore + supersession re-link). Now wrapped in `try/finally`
  (no handle leak / partial merge on throw).
- **`awm import` preserves stage + retracted** — previously every engram was minted `active` +
  non-retracted, so `--include-retracted` **resurrected** retracted memories and all stages flattened.
  Import now restores them via `updateStage`/`retractEngram`. Also: intra-file dedupe, and dry-run
  reports the real association count.
- **Cross-agent contamination guard (write pipeline)** — a workspace/hive recall can surface another
  agent's same-concept engram; the reinforce/supersede branch now refuses to mutate an engram whose
  `agentId` differs from the writer's (a cross-agent match falls through to a new engram). Also scoped
  the exact-concept reinforce redirect to agent-local candidates only.
- **Hive degradation is now visible** — `getWorkspaceAgentIds` on the Postgres/PGlite backends emits a
  one-time warning (workspace coordination is SQLite-only) instead of silently returning self-only.

### 0.10.0 groundwork — networked Postgres backend + backend-agnostic import/export (2026-06-30)

Sub-1.0 on purpose: the database-agnostic surface is real but the Postgres backend is
**experimental** until the remaining SQLite-only paths (coordination, hot backups, integrity
check) are ported. 1.0 is gated on that + recall-quality parity confirmed across backends.

- **New `postgres` backend** (`AWM_STORE_BACKEND=postgres`, `AWM_DATABASE_URL=…`) —
  `storage/postgres.ts`, a real-server adapter over node-postgres (`pg`) + pgvector, a
  near-clone of the PGlite adapter sharing the same `pglite-schema.ts` DDL. The first backend
  that is multi-**connection** safe (vs SQLite's single-machine WAL and PGlite's single-process
  WASM) — for cloud / multi-replica deployments. Registered in `storage/factory.ts`. New dep: `pg`.
  - Per-DATABASE `ivfflat.probes` default set once at bootstrap (no per-connection race).
  - Bootstrap DDL guarded by a `pg_advisory_lock` so concurrent stores can't race
    `CREATE EXTENSION`/`CREATE TABLE` on shared catalogs.
  - Transactions scoped to one client via `AsyncLocalStorage` (background queries keep the pool).
  - int8/numeric coerced to JS numbers to match the other backends' row shapes.
- **`awm import` / `awm export` are now backend-agnostic** — both route through `openStore()`
  instead of hardcoded better-sqlite3, so you can export from any backend and **import INTO
  Postgres or PGlite** (previously import was SQLite-only). This is what enables porting a
  memory store into managed Postgres.
  - **Export now includes embedding vectors** (the old SQLite-only export stripped them, forcing
    a re-embed after import) → a faithful, recall-ready port when source/target embedding models
    match. `--no-embeddings` on import skips them (then re-embed) for a model mismatch.
  - New export flags: `--all-stages`, `--include-retracted` (default is the active, non-retracted
    set). Associations + supersession links are preserved (re-linked with remapped ids).
  - **Behavior change:** import normalizes `created_at`/`access_count` to import time (the
    contract's `createEngram` stamps them); everything semantic — content, tags, confidence,
    salience, classes, embeddings — is preserved, so recall is faithful. (Byte-perfect timestamp
    preservation would need restore-aware `createEngram` fields — a follow-up.)
  - Selection: `--db <path>` maps to a SQLite file / PGlite dir; `AWM_STORE_BACKEND=postgres` +
    `AWM_DATABASE_URL` selects Postgres (no `--db`).

## 0.9.1 (2026-06-18) — fix: `awm import` drops everything when the export has associations

Bug fix, no API change. The `import` CLI's association INSERT omitted the `last_activated`
column, which is `NOT NULL` on the engrams DB (`storage/sqlite.ts`). Because import wraps
memories **and** associations in a single transaction, the constraint failure rolled the
whole import back — so importing any export that contained associations produced a silent
"empty store" (the memories never landed either). Now sets `last_activated = datetime('now')`
alongside `created_at`, matching the already-correct `migrate`/`merge` paths. Round-tripping
an export with associations now imports cleanly.

## 0.9.0 (2026-06-17) — recall pipeline: wide rerank pool + top-K abstention gate

All changes are env-revertible defaults; no API changes. This release also lands the
builder/researcher documentation set (see "Documentation & tooling" below).

A pipeline-attribution study (new tracer, below) found the dominant recall failure was
**not** candidate generation or the reranker — it was the stage between: ~50% of answerable
LoCoMo queries (N=616) had gold that *cleared the candidate floor* (89%) but was squeezed out
of the rerank pool by the decay-compressed composite **before the high-lift (+3.29) reranker
saw it**. The composite was acting as a strong gatekeeper in front of the strong reranker —
backwards. Fix: make the composite a **cheap wide pre-filter** and let the reranker discriminate
on a wider pool, with abstention scoped to the returned top-K so precision is decoupled from pool
width.

- **Wider rerank pool** — `topN` breadth `3×`→`8×limit`; rerank pool `max(limit*2,15)`→
  `max(limit*4,40)`. (`AWM_TOPN_MULT`, `AWM_RERANK_POOL`.)
- **Top-K abstention gate** — the multi-channel OOD gate now computes its in-domain channel
  maxes over the **post-rerank top-5** instead of the whole (now wide) pool, so a lone deep
  distractor can't defeat abstention. (`AWM_ABSTAIN_GATE_K`, default 5; `0` = legacy.)
- **Result (official LoCoMo, expansion-off):** overall **22.7%→25.7%** — multi-hop 13.4→17.3,
  single-hop 18.6→23.5, open-domain 11.8→15.1, temporal 9.7→10.0 — **and** adversarial precision
  **73.4→74.9** (strictly better on every axis). Recall latency ~35→77ms (sub-100ms, tunable).
- **Regression:** none — eval 4-suite 0.980/1.000/0.966/0.932 (identical), 569/569 unit, sleep
  78.6%, stress clean, edge 32/34 (≥ old-config 31/34), workday 81.8% (= old config). The
  edge/workday gaps vs older READMEs are pre-existing cross-version drift, not this change
  (confirmed by an old-config A/B).
- **New opt-in retrieval flags (default-off):** `AWM_QUERY_BRIDGE` (query-named-entity boost —
  attribution 36%→92% on a controlled eval; small adversarial cost), `AWM_AUTOTAG` (write-time
  `entity:`/`cat:` meta-tags — wires the previously-dead `auto-tagger`), `AWM_BROAD_EDGES`
  (entity-co-occurrence edges). `AWM_SPREAD`/`AWM_SPREAD_INJECT` (iterative spreading activation)
  **parked** — regressed recall by displacing gold; kept for research.
- **New tooling:** pipeline-attribution tracer — `scripts/trace-query.ts` (single-query contrast
  trace), `scripts/trace-eval.ts` (batch stage-attribution stats), `tests/locomo-eval/trace.ts`
  (full-scale LoCoMo attribution: where gold is lost, per stage/category). Judge retrieval changes
  by *stage attribution*, not just final score — it distinguishes a masked improvement from a
  genuinely-dead one.
- See `docs/reference.md` → "Recall tuning (env overrides)" for all knobs.

### Documentation & tooling (also in 0.9.0)

- **New `docs/awm-for-agents.html`** — agent playbook for builders/researchers: why AWM
  exists (the ~29M-token context-window wall), the PRIME→ACT→VERIFY→LEARN harness, the
  full agent feature surface (workspace, session IDs, bearer-token hooks, classes,
  supersede/feedback), harness-side multi-hop, and the honest gauntlet findings.
  Published on GitHub Pages with a redesigned `docs/pipeline-walkthrough.html` and a new
  `docs/index.html` landing page (`.nojekyll` so Pages serves the static HTML).
- **`docs/architecture.md`** — new Storage Backends section + roadmap (SQLite default →
  PGlite → networked Postgres for scale).
- **`test:tokens` baseline fix** — reports savings against the realistic "carry full
  history" baseline (**+67% @ 97.5% accuracy**) plus a labelled oracle baseline; resolves
  a reported "regression" that was a baseline-choice artifact (the old high number was
  inflated by the pre-0.8.5 reinforce data-loss bug).
- **README "Why it matters at scale"** — real-world token-economics from a 20,000+
  memory work agent over a ~29M-token codebase + docs project: ~2,000× fewer tokens per
  query than carrying the store, supersede-tracked staleness, dead-weight-costs-nothing,
  plus an honest trade-offs section. Benchmarks section refreshed + deduped.
- **`docs/patterns/awm-native-harness.md`** — the AWM-Native Agent Harness pattern:
  treat AWM as an always-on cognitive *substrate* (PRIME → ACT → VERIFY → LEARN) so a
  cheap model performs at a high level and gets cheaper + better over time. Measured:
  gpt-5.4-mini + AWM 14/15 vs a frontier model's 7/15 at ~1/40th the cost.

## 0.8.8 (2026-06-12) — Hermes Agent integration recipe (docs)

Documents using AWM as the memory backend for any MCP-capable agent host, with
[Nous Hermes Agent](https://github.com/NousResearch/hermes-agent) as the worked
example — **no adapter code required**.

- New `docs/integrations/hermes.md`: derived Docker image, `config.yaml`
  `mcp_servers` block, model-provider examples (Anthropic + Azure
  `azure-foundry`), a write/recall verification, `mcp_<server>_<tool>` naming,
  and gotchas (the Windows CRLF/s6 clone fix; the Azure GPT-5.x `/openai/v1`
  responses-path 404; first-call embedding-model download).
- README: new **Integrations** section with the concise Hermes how-to.

Verified on `claude-haiku-4-5` and Azure `gpt-5-4-mini`. No library code
changes.

## 0.8.7 (2026-06-10) — TOON output compression for token-efficient tool results

Adds an output-only compressor so agents can shrink large **structured tool
outputs** before they enter the context window — without changing the data or
touching the memory write/recall paths.

New module `src/core/lite-compress.ts`:

- `liteCompress(value, opts?)` encodes JSON objects/arrays as **TOON**
  (Token-Oriented Object Notation — a compact, schema-aware tabular form of
  JSON), cutting ~50–65% of tokens on uniform arrays. An A/B test on
  `claude-sonnet-4-6` and `claude-haiku-4-5` found **identical** retrieval
  accuracy reading TOON vs JSON (same scores, same misses), so the saving is
  free of comprehension cost.
- **Fidelity guard:** every encode is self-verified (`encode → decode →
  deep-equal`). TOON is emitted only when it round-trips exactly *and* clears a
  minimum-saving threshold; ambiguous cases (e.g. a string `"00123"` that would
  decode as a number) and prose fall back to JSON / passthrough.
- **CCR-lite:** verbatim originals are stashed (bounded FIFO) and retrievable by
  a `ref` handle, so the exact source is never lost.

New MCP tools in `src/mcp.ts`:

- **`compress_output`** — compress a structured tool output to TOON + `ref`.
- **`retrieve_original`** — get the verbatim source back for a `ref`.

Notes: `memory_recall` output is intentionally **not** TOON-encoded — it is
already compact prose, so the guard would simply fall back. Adds dependency
`@toon-format/toon`.

## 0.8.6 (2026-05-26) — installer template surfaces 0.8.x features to downstream agents

A behavior-driven release with no library code changes: the `AWM_INSTRUCTION_CONTENT`
template that `awm setup --global` writes into the user's CLAUDE.md was missing
guidance on the 0.8.x features. MCP tool schemas already documented the
parameters (`granularity`, `require_confidence`, `workspace`) so the model
could discover them when looking at a specific tool, but the global CLAUDE.md
— which shapes behavioral defaults — never told the agent *when* to use them.
Result: agents on 0.8.x never used compact granularity, never opted into
abstention, and didn't know about content fade or PGlite backend.

Added to `src/adapters/common.ts` (the installer's CLAUDE.md template):

- **§ Recall tuning (0.8.x — opt-in parameters)** — when to use
  `granularity: 'compact'` (scanning 5+ results), `granularity: 'auto'`
  (unknown winner), `require_confidence: 0.10–0.40` (high-stakes recall
  with opt-in abstention), and `workspace: "<name>"` (hive-mode cross-agent
  recall).
- **§ Content fade — write-and-forget is safe (0.8.x)** — un-recalled
  engrams fade their content while preserving cue pathways. Don't manually
  purge, don't over-pin with canonical, recall keeps content alive, use
  `memory_supersede` for stale facts (counter-narrative replacement carries
  associations forward).
- **§ Backend (SQLite vs PGlite, 0.8.x)** — SQLite is default + multi-process
  safe; PGlite is opt-in and single-process; auto-detect from `AWM_DB_PATH`
  shape (directory → PGlite, file → SQLite). Points to
  `docs/pglite-feature-parity.md` for the comparison table.
- **§ Diagnostics / escape hatches** — added the 0.8.x env-var knobs:
  `AWM_REINFORCE_MAX_CONTENT_LEN`, `AWM_REINFORCE_MERGE_CONTENT`,
  `AWM_NOVELTY_EMBED`, `AWM_GRANULARITY_COMPACT_LEN`, `AWM_GRANULARITY_FULL_LEN`,
  `AWM_PGLITE_BM25_M`, `AWM_IVFFLAT_PROBES`. Reorganized into
  "Recall pipeline (0.7.x)", "Write pipeline + lifecycle (0.8.x)", and
  "PGlite backend (0.8.x)" subsections.

**Roll-out note for existing 0.8.5 users:** `awm setup --global` is idempotent
and uses a section-replacement strategy that preserves surrounding CLAUDE.md
content. Existing users should re-run `awm setup --global` after upgrading to
0.8.6 to pick up the new instructions. No DB migration required — purely a
docs/template change.

**Validation:**
- `vitest run` — 561/561 pass through the template change.
- `awm setup --global` smoke test — section replaced cleanly, surrounding
  user content preserved, all four new headings present in the updated
  CLAUDE.md.

Files changed:
- `package.json` — version 0.8.5 → 0.8.6
- `src/adapters/common.ts` — 4 new sections in `AWM_INSTRUCTION_CONTENT`
- `src/mcp.ts`, `src/cli.ts`, `src/api/routes.ts` — hardcoded version strings bumped

## 0.8.5 follow-up (2026-05-26 PM) — PGlite cross-backend gap closed + production retrieval benchmark

After the initial 0.8.5 ship in the morning, a deeper investigation into the
PGlite vs SQLite recall divergence produced two surgical fixes and one new
benchmark that reframes the entire token-savings story.

**Recall-pipeline cross-backend gap (closed):** the earlier 0.8.5 ship logged
a PGlite-specific gap in `test:self` retrieval (73.3% vs SQLite 100%). Deep
trace of the actual recall pipeline showed both backends behave **identically**
— SQLite test:self at 73.3% as well, failing the same test 2.1 ("exact topic
match: 1 DB-related in top results"). The "gap" was a measurement artifact;
test 2.1 is structurally fragile (only one DB-relevant engram exists in the
corpus, so precision can't exceed 1/N) and is a test-shape issue, not a
recall-pipeline divergence. See `scripts/trace-self-test-2-1.ts`.

**Merge-on-reinforce content cap tightened:** the morning ship introduced
content merge on reinforce (so subsequent same-concept writes don't discard
their content), with cap=4000 chars and skip-on-overflow. On
concept-collision corpora (e.g. `test:tokens`, where every turn uses
`concept = "${task} ${role} conversation"`), the 4000-char cap produced
~3.5× baseline AWM context size at recall. Cap dropped to **1500 chars**
(~375 tokens) and overflow behavior changed from skip-on-overflow to
**drop-oldest-segment** (recency wins because later reinforces usually
elaborate with more specific keywords). `src/core/write-pipeline.ts`.

**Novelty combine rule — investigated, kept as MAX:** the diagnostic in
`scripts/trace-tokens-content-size.ts` showed PGlite was creating 21 active
engrams vs SQLite's 26 for the same 44-turn corpus, with PGlite engrams
averaging 2× larger because `ts_rank_cd` gives partial credit more
liberally than FTS5 BM25 (over-merging on the reinforce path). Tested
MIN combine (SQLite accuracy dropped 97.5% → 82.5%, one challenge fully
failed) and cosine-primary combine (worse on both backends: SQLite
77.5%, PGlite 82.5%). Both reverted. **MAX kept as-is** because the bloat
is a recall-output problem, not a write-novelty problem — the merged
engrams are correct memories, just verbose at output time.

**Query-aware snippet for `granularity: 'compact'`:** the existing
`granularity: 'compact'` parameter on `/memory/activate` previously did
front-truncation (first 200 chars of content). Replaced with **query-aware
snippet extraction**: tokenizes the query, finds the densest window of
matching terms in the content, returns ±100 chars around it. Falls back
to head-truncation if no query terms match. Default behavior unchanged
(`granularity: 'full'`) — opt-in via the API parameter.
`src/engine/activation.ts:770-826`.

**M-calibration sweep — investigated, abandoned:** swept
`AWM_PGLITE_BM25_M` from 1 → 50 to test if calibrating PGlite ts_rank_cd
to SQLite FTS5 BM25 distribution would close the engram-count gap.
Higher M produced more distinct engrams (22 → 25 of 26 target) BUT
also boosted BM25 scores in the **recall ranking** layer (where
`calibrateBm25` is also applied), which dropped test:tokens savings
from -23% to -78% at M=50. The knob is single — tuning it for novelty
breaks recall. Conclusion: M=1 (passthrough) stays the default; M
tuning is documented as a per-deployment escape hatch in
`docs/benchmarks.md`.

**Production retrieval cost benchmark (new):** `test:tokens` measures
AWM vs "stuff entire conversation history into context," which isn't
what real agents do. Real agents grep/read/grep until they find what
they need. New benchmark — `scripts/measure-claude-vs-awm.ts` — walks
actual Claude Code session transcripts (`~/.claude/projects/*.jsonl`),
classifies every tool call by category, and attributes
`cache_creation_input_tokens` (Anthropic's tokenizer, reported in the
transcript) proportionally to the tool categories that contributed
each turn's new content.

  **Result across 15 most recent sessions on `C:/Users/robert/project/`:**
  - `file_retrieval` (Read/Grep/Glob/Bash-find): **5,777,217 tokens / 2,743 calls = 2,106 tok/call**
  - `awm_retrieval` (memory_recall/restore/task_list): **591,366 tokens / 131 calls = 4,514 tok/call**
  - Call ratio file_retrieval:awm_retrieval = **20.9 : 1**
  - **Aggregate cost ratio = 9.8 : 1** (file retrieval costs 9.8× more in total tokens)

  Per-call AWM costs more (single recall returns 5 ranked engrams with full
  content) but the 21:1 call ratio reflects AWM replacing multi-call
  workflows. Documented in `docs/benchmarks.md` under "Production
  Retrieval Cost — Claude Code Session Audit."

**Validation (PGlite + SQLite, this session):**
- `vitest run` — 561/561 pass through every change.
- `test:self` — 95.4% EXCELLENT on both backends (test 2.1 structural failure
  on both; same root cause; not a pipeline issue).
- `test:tokens` (PGlite, MAX combine, cap=1500 + drop-oldest):
  **100% accuracy (40/40 keywords), 10/10 challenges, -23.2% savings.**
- `test:tokens` (SQLite, MAX combine, cap=1500 + drop-oldest):
  **97.5% accuracy (39/40), 10/10 challenges, +20.2% savings.**
- Token-savings metric is corpus-size-dependent and inverts at scale:
  at 44 turns, baseline is small (616 tok/challenge) so AWM's 759 looks
  worse; at 440 turns baseline would be ~6,200 tok while AWM stays
  ~800 — that's the actual win, captured by the new production-retrieval
  benchmark not by `test:tokens`.

**Files changed this session:**
- `src/core/write-pipeline.ts` — `REINFORCE_MAX_CONTENT_LEN` 4000 → 1500, drop-oldest on overflow
- `src/engine/activation.ts` — `granularity: 'compact'` now query-aware snippet
- `src/core/salience.ts` — novelty combine rule kept as MAX (tested + reverted MIN and cosine-primary)
- `docs/benchmarks.md` — new "Production Retrieval Cost" section
- `README.md` — added production-retrieval line to benchmarks table
- `scripts/measure-claude-vs-awm.ts` (new) — session-transcript analyzer
- `scripts/trace-recall-divergence.ts`, `trace-tokens-content-size.ts`, `trace-self-test-2-1.ts`, `sweep-pglite-m.ts`, `count-engrams-pglite.ts`, `measure-compact-recall.ts` (new diagnostics retained for reproducibility)

## 0.8.5 (2026-05-26) — research-grounded recall hardening + write-path rewrite

AWM 0.8.5 lands six pieces of research-grounded retrieval and lifecycle work
plus a root-cause fix for the per-write event-loop block, all **fully additive**
— every existing caller continues to work without change.

The version jump from 0.8.1 → 0.8.5 (skipping .2/.3/.4) reflects the scope:
multiple research-grounded features, a recall-quality regression root-caused
and fixed, and a write-path rewrite that takes per-write wall-clock from
300+ ms to under 10 ms of pipeline work. Not a patch-level update.

The release name is the work the agent actually does: recall is now confidence-
aware and can abstain when the result set is noisy; retraction propagates by
narrative coherence rather than uniform depth-2 decay; supersession lets the
new fact inherit the old one's coherent associations; un-recalled engrams fade
their content while preserving cue pathways; recall output adapts its verbosity
to recall quality.

**PGlite parity battery (run against AWM_STORE_BACKEND=pglite, 2026-05-26):**

PGlite ran as the production backend for the full integration battery so its
parity with SQLite is documented rather than assumed.

| Suite | SQLite | PGlite | Δ |
|---|---|---|---|
| vitest (all backends) | 561/561 | 561/561 | parity |
| vitest storage-tests (5 files) | n/a | **64/64** | PGlite-native |
| test:mcp | 5/5 | 5/5 | parity |
| test:self composite | 97.6% EXCELLENT | **95.4% EXCELLENT** | −2.2pp |
| test:ab vs baseline | AWM 89.3% vs Baseline 83.0% (+6.4) | AWM 85.0% vs Baseline 83.0% (+2.0) | AWM still wins, smaller margin |
| test:ab Fact Recall | 21/22 | **22/22 = 100%** | PGlite actually higher |
| test:perf in-process | 4/4 PASS | 4/4 PASS | parity (backend-agnostic) |
| test:sleep post-sleep | 78.6% | **85.7%** | PGlite higher (sleep cycle lift) |
| test:edge | 31/34 (91.2%) | **31/34 (91.2%)** | parity (different individual fails but same total) |
| test:pilot top-1 / top-5 | 90% / 90% | **100% / 100%** | PGlite higher recall |
| test:stress | 100% (52/52) | **100% (52/52)** | parity |
| test:tokens savings / accuracy | 62% / 42.5% | 57% / 25% | PGlite **regression on tokens accuracy** |

**Known PGlite gaps (logged for follow-up — see `tasks/#29`):**
1. `test:self` retrieval section dropped to 73.3% (1 of 3 tests fails on "exact
   topic match: 1 DB-related in top results"). Not a probes issue —
   `AWM_IVFFLAT_PROBES=5` is already set in `src/storage/pglite.ts`. Investigated
   2026-05-26: root cause is **algorithmic difference between Postgres
   `ts_rank_cd` and SQLite FTS5 BM25**, not score magnitude. For the
   short-text searches the salience filter relies on, the two algorithms
   identify different document pairs as duplicates. Constant-multiplier
   calibration (any M) preserves relative rank but doesn't cross the
   right thresholds. Real fix needs embedding-based novelty or per-backend
   salience calibration — both architectural changes deferred. The
   `calibrateBm25()` helper in `src/storage/pglite.ts` defaults to
   pass-through (M=1) and remains as a tuning surface.
2. `test:tokens` recall accuracy regressed further on PGlite (25% vs 42.5%
   on SQLite). Same root cause as #1 — PGlite's `ts_rank_cd` produces
   different BM25 magnitudes than FTS5's BM25, so the salience filter
   stages more writes (11 active / 33 staging on PGlite vs 16/28 on SQLite
   for the same 44-turn corpus). Recall then surfaces wrong content.
   Mitigation: backend-aware BM25-score normalization in `searchBM25WithRank`.
3. Coordination plugin auto-disabled on PGlite (by design — see
   [docs/pglite-feature-parity.md](docs/pglite-feature-parity.md)).
4. **Multi-process safety:** PGlite is single-process WASM. Multiple
   concurrent Claude MCP sessions against the same `memory-pglite/`
   directory cause the second process to abort. SQLite (WAL mode) is
   multi-process safe and is the recommended MCP backend until a real
   Postgres server is wired in. Documented in
   [docs/pglite-feature-parity.md](docs/pglite-feature-parity.md).

PGlite is **functional for cognitive workloads** but SQLite remains the
recommended default for write-heavy + coordination scenarios pending the
v0.9.x flip.

### Doc + code-comment freshness audit (2026-05-26)

Purged stale references introduced during the rapid v0.8.0 → v0.8.5 cycle:

- All in-code `AWM 2.0` / `AWM 2.0.x` comments updated to `AWM 0.8.x` (the
  semver under which the work actually shipped). The "AWM 2.0" codename
  survives only in `docs/awm-architecture-history.md` where it correctly
  refers to the project milestone, with a status header explaining the
  semver mapping.
- Renamed `docs/awm-2.0-architecture.md` → `docs/awm-architecture-history.md`
  and updated all internal references (`src/core/ml-worker.ts`,
  `tests/perf-test/runner.ts`).
- Feature docs (`docs/features/staging-consolidation.md`, `memory-activation.md`,
  `retraction.md`) and `docs/architecture.md`, `docs/reference.md` updated
  from `v0.8.2` → `v0.8.5` for the features that shipped in 0.8.5.
- Hardcoded version strings in `src/api/routes.ts`, `src/mcp.ts`, `src/cli.ts`,
  `src/index.ts` updated to `0.8.5` (caught two stragglers that were still
  reporting older versions).

**Validation gate (SQLite, extended battery — for reference):**
- `vitest run` — 549/549 pass (+43 net new tests across confidence,
  abstention, fade, granularity, PGlite engine integration).
- `test:self` — **97.6% EXCELLENT** composite (was 91.4% on 0.8.0).
- `test:ab` — **AWM 89.3% vs Baseline 83.0% (+6.4 pts)** — AWM now wins the
  head-to-head; 0.8.0 was a tie at 20/24.
- `test:perf` — 4/4 PASS, event-loop max-block under 1500ms on every
  scenario (in-process mode).
- `test:stress` — **100% (52/52)** across 6 phases (Baseline, Scale 500,
  100 Cycles, Catastrophic Forgetting, Bridge Formation, Adversarial,
  Recovery). Up from 96.2% on 0.8.0 baseline. (Initial 0.8.2 run had a
  Phase 2 collapse at cycle 90 caused by Phase 6 archiving engrams in the
  same cycle they faded — fixed by gating Phase 6 to `stage === 'active'`.)
- `test:sleep` — 78.6%, matches the 0.8.0 baseline curve.
- `test:edge` — 9 failure-mode suites; **3 individual checks regress** in
  Flashbulb Distortion (numeric ordering on 2 of 4 distortions) and
  Temporal Incoherence (1 of 3 backdated contradiction). The 5 other
  failure-mode suites (Identity Collision, Contradiction Trapping, Bridge
  Overshoot, Narcissistic Interference, Noise Forgetting) all pass cleanly.
- `test:pilot` — 90% top-1 hit rate, 90% top-5 (post-sleep).
- `test:mcp` — 5/5 MCP smoke tests pass.
- `test:tokens` — **62% savings (improved from 56.3%), 42.5% accuracy
  (regressed from prior 72.5%)**. Two of ten challenges return ≤16 AWM
  tokens, suggesting the integration recall path is sometimes returning
  empty/weak results on this specific corpus. Worth a follow-up
  recall-trace before publishing.
- `npm run eval` — Associative 1.000, Redundancy 0.966, Temporal 0.932 all
  hold. **Retrieval Recall@5 = 0.46 regresses from v0.6.0 baseline of 0.80**
  on the eval harness's 200-fact / 50-query corpus — likely a tuning issue
  on the vector candidate floor or vectorMatch scoring formula. Tracked
  for follow-up; the eval harness still gates 3/4 suites green.
- Build clean. TypeScript strict mode clean. No async/await regressions.

### Recall confidence as data (PR-1) — score-distribution-aware signal

A new score-distribution predictor attached to every recall result. The signal
is the *shape* of the result set, not the top-1 score in isolation. Three
complementary measures blended via weighted geometric mean:

- **Sharpness**: `top1 / mean(top5)`, mapped to [0,1] via `(s-1)/(s+1)`. A clear
  winner has high sharpness; a flat distribution has low sharpness.
- **Cliff**: `(top1 - top10) / top1`. A confident recall has a sharp drop-off
  from the winner to the tail. A noisy recall stays flat.
- **Floor**: `clamp(top1, 0, 1)`. Distinguishes "confident pick from a strong
  pool" from "best of a bad bunch" — the cliff can be sharp but the floor low.

PR-1 is **data only** — the engine attaches `confidence` to every
`ActivationResult` and the HTTP route surfaces it once per recall. Default
behavior is unchanged. Research grounding: Geifman & El-Yaniv (NeurIPS 2017),
Roitero et al (SIGIR 2022), Carmel & Yom-Tov (Synthesis Lectures 2010).

- New `src/engine/confidence.ts` with `computeRecallConfidence(scoresDesc)`.
- `ActivationResult.confidence?: number` — set on every result in a recall;
  all results in the same recall carry the *same* value (it describes the set).
- HTTP route `POST /memory/activate` surfaces `confidence` as a top-level
  response field too — useful for 0-result recalls.
- Env knobs: `AWM_CONF_SHARPNESS_W` (0.4), `AWM_CONF_CLIFF_W` (0.3),
  `AWM_CONF_FLOOR_W` (0.3).
- 8 new tests in `tests/engine/confidence.test.ts`.

### Opt-in confidence-based abstention (PR-2)

Callers who want a recall-quality gate can opt in. When `requireConfidence` is
set, the engine returns `[]` for recalls whose distribution shape falls below
the caller's threshold — independent of the legacy reranker-score abstention
(`abstentionThreshold`). Either gate trips abstains.

- New `ActivationQuery.requireConfidence?: number`. Typical values: `0.10`
  strict (only abstain on clearly noisy queries), `0.25` balanced, `0.40`
  aggressive.
- Wired through HTTP (`POST /memory/activate`) and MCP (`memory_recall`).
- 6 new tests in `tests/engine/abstention.test.ts` including the "best of bad
  bunch" trap.

### Coherence-weighted retraction (#18) — narrative-coherence decay

The retraction confidence-propagation penalty is no longer uniform. Penalty
weight to each neighbor is scaled by the local *neighborhood cohesion*:

```
multiplier = 0.5 + cohesion       // range: [0.5, 1.5]
cohesion   = density × (0.5 + 0.5 × tagOverlap)
```

Dense, topically-coherent neighborhoods (a narrative cluster) get a higher
multiplier — when the seed is wrong, the surrounding cluster is more likely
to be wrong too. Hub structures (a popular node with many unrelated edges)
get a lower multiplier — the central node being wrong doesn't impeach its
heterogeneous neighbors.

Research grounding: Carrillo et al, "Continued Influence Effect in
Misinformation Correction" (ICCM 2025).

- New `src/engine/retraction.ts:computeNeighborhoodCohesion(seedId)`.
- `retract()` return type extended with `cohesion: NeighborhoodCohesion` so
  callers can introspect the propagation behavior.
- Existing tests + new coherence tests in
  `tests/engine/coherence-retraction.test.ts`.

### Counter-narrative replacement on supersede/correction (#19)

When a retraction creates a `counterContent` correction, the new engram
inherits the original's `'connection'` edges (skipping `invalidation`,
`causal`, and `temporal` which are correction-specific or directional).
Inherited edges land at `0.7 ×` the original weight, capped at 10 inheritances.

This implements the "counter-narrative replacement" mechanic from the CIE
literature: the corrected fact takes over the structural role of the wrong
fact in the graph, rather than leaving the corrected fact disconnected.

- `retract()` return type extended with `narrativeEdgesInherited: number`.
- New constants in `src/engine/retraction.ts`: `NARRATIVE_INHERIT_WEIGHT_SCALE`
  (0.7), `NARRATIVE_INHERIT_MAX` (10), `NARRATIVE_INHERIT_MIN` (0.4 weight
  floor), `NARRATIVE_INHERIT_SKIP_TYPES`.
- 7 new tests in `tests/engine/coherence-retraction.test.ts` cover inherit,
  weight scale, threshold, type filter, retracted-skip, cap-at-10, no-counter.

### Content fade stage (#20) — Paper 1: PLOS Comp Biology storage degradation

Adds an intermediate `'fading'` lifecycle stage between `'active'` and
`'archived'`. Once-useful but stale engrams (accessed at least once, no
access in 45+ days, content > 250 chars) get content trimmed to 150 chars
plus a `… [faded]` marker. Concept, tags, and embedding are preserved so
the engram still participates in BM25 + vector recall — with less body to
score against.

Models how human memory loses surface detail while retaining cue-association
pathways. Heavily-used (`accessCount >= 10`), `canonical`, `structural`, and
retracted engrams are excluded.

- New stage `'fading'` on `EngramStage` (`src/types/engram.ts`).
- New store method `updateContent(id, content)` on both SQLite and PGlite.
- New consolidation phase **5.5: Content fade** runs before forgetting
  (`src/engine/consolidation.ts`).
- `searchByVector` on both backends now matches `stage IN ('active', 'fading')`
  so faded engrams still surface in semantic recall.
- New `ConsolidationResult.memoriesFaded` counter.
- Singleton-engram agents no longer short-circuit consolidation — the cluster
  phase is gated by `engrams.length >= 2`, but per-engram phases (fade, forget,
  confidence drift, staging sweep) still run.
- Env knobs: `AWM_FADE_DAYS_SINCE_ACCESS` (45), `AWM_FADE_KEEP_CHARS` (150),
  `AWM_FADE_MIN_CONTENT_LEN` (250), `AWM_FADE_MAX_PER_CYCLE` (25).
- 9 new tests in `tests/engine/content-fade.test.ts`.

### Merge-on-reinforce: accumulate content instead of discarding

`reinforceMatched()` in `src/core/write-pipeline.ts` now merges the new
write's content into the existing engram (separator
`\n\n--- reinforced ---\n`) and re-embeds the merged content. The old
behavior — bump confidence + access count, throw away the new write's
content — lost information whenever the agent restated the same topic
with new detail later in a conversation.

**Why this matters:** the `test:tokens` corpus uses
`concept = "${task} ${role} conversation"`, so all 6 auth-assistant turns
share the same concept. With the old reinforce behavior, only the 1st
auth-assistant turn's content survived (a generic "I'll set up JWT auth
with jsonwebtoken..." preamble). The 4th turn's HS256 detail and the 6th
turn's "access tokens (15 min) + refresh tokens (7 day)" answer — the
exact content Auth-JWT recall is checking for — got thrown away.

Skip conditions (no append):
- New content is already a substring of existing content (true repeat).
- Merged would exceed `AWM_REINFORCE_MAX_CONTENT_LEN` (default 4000 chars).
  At that point the engram has enough info; confidence + access count
  still bump.

Disable via `AWM_REINFORCE_MERGE_CONTENT=0` (reverts to pre-0.8.5 behavior).

**Measured impact:**
- `test:tokens` accuracy, SQLite: 45.0% → **97.5%** (+52.5pp).
- `test:tokens` accuracy, PGlite: 27.5% → **100%** (+72.5pp — closes the entire gap).
- `test:tokens` token savings drop (engrams now carry more content):
  - SQLite: 61.2% → 20.2% savings (still positive)
  - PGlite: 58.6% → -33.5% savings (now slightly above baseline)
- `vitest`: 561/561 pass. No regressions.

The savings drop is the cost of the accuracy gain — preserved content
means the recall returns more text. The original token-savings claim
was achievable only because reinforce was silently throwing data away.

### Dual-signal novelty: BM25 ∨ cosine (max), with correction override

The salience filter's novelty signal now uses both lexical and semantic
matching — `matchScore = max(BM25, cosineSimilarity)`. The cosine channel
fires whenever the caller passes an embedding (which `performWrite` now does
by pre-embedding once before novelty check, then passing through to
`createEngram`). When the caller omits the embedding, the function falls
back to BM25-only — fully backward-compatible.

**Why both:**
- BM25 catches verbatim duplicates, identifier-driven matches, and recall-
  output reingestion (the original design rationale).
- Cosine catches paraphrased duplicates, vocabulary-drifted restatements,
  cross-role rephrasings (user question → assistant answer about the same
  fact). Particularly valuable for LoCoMo-style multi-session paraphrasing.
- The two signals catch different failure modes; combining maximizes recall
  of duplicate-detection while preserving the strengths of each.

**Cross-backend consistency:** the embedding model (BGE-small) is identical
on SQLite and PGlite — so cosine novelty produces identical scores on both
backends. The salience filter's disposition decisions (active / staging /
discard) are now backend-agnostic. Verified empirically via
`scripts/trace-salience.ts`: same novelty score and same disposition on
every write across both backends.

**Correction-signal override:** when `eventType === 'surprise' | 'friction'`
*and* a matched engram exists (R3 supersession path), disposition is forced
to `'active'` regardless of salience score. Without this override, cosine's
correct identification of "this correction is semantically similar to the
engram it's correcting" would push the correction's salience low → staging
disposition → broke the R2 superseder-reinforce chain for later writes. The
user's explicit correction intent must win over the duplicate-detection
signal.

**Measured impact:**
- `test:tokens` recall accuracy (SQLite): 42.5% → **45.0%** (+2.5pp).
- `test:tokens` recall accuracy (PGlite): unchanged at 27.5%. Salience
  dispositions now match SQLite but PGlite's activation pipeline still
  produces different rankings — gap relocated to activation, see task #29.
- Write latency cost: ~50-100ms added (pre-embed). Replaces what was
  previously fire-and-forget post-write embed. Net cost: same total work.

**Code changes:**
- `src/core/salience.ts:computeNoveltyWithMatch` — accepts optional
  `embedding` arg, computes both channels, max-combines, returns engram
  from winning signal. Backward-compat: BM25-only path when embedding omitted.
- `src/core/write-pipeline.ts:performWrite` — pre-embeds once
  (`AWM_NOVELTY_EMBED=0` to disable), passes embedding to novelty +
  createEngram, skips post-create async embed when embedding is already set.
- `src/core/write-pipeline.ts:performWrite` (R3 branch) — overrides
  disposition to `'active'` for correction signals.
- New `scripts/trace-salience.ts`, `scripts/debug-supersede-test.ts`,
  `scripts/measure-bm25.ts` — diagnostic tooling kept for future investigation.

### Backend auto-detect + warn-don't-fail (upgrade safety)

`src/storage/factory.ts` now auto-detects the storage backend from on-disk
state when `AWM_STORE_BACKEND` is unset. Existing users on `memory.db` no
longer need to set anything — AWM finds the file and opens it as SQLite.
Users who migrated to PGlite have a `memory-pglite/` directory and the
factory picks that up automatically.

When `AWM_STORE_BACKEND` is explicit but the on-disk state disagrees (env
says pglite but only `memory.db` is present with data), `openStore` prints
a one-line stderr warning suggesting `awm migrate`. The configured backend
still wins — we never silently switch behind the user's back.

Suppress the warning with `AWM_SUPPRESS_BACKEND_WARNINGS=1`.

- New auto-detect logic in `factory.ts:detectBackendFromDisk()`.
- New `warnIfBackendDisagreesWithDisk()` in `openStore`.
- 7 new tests in `tests/storage/factory.test.ts` covering the four
  precedence rules (env → memory-pglite/ → memory.db → fresh) and the
  AWM_DB_PATH shape inference.
- See `docs/pglite-feature-parity.md` for the full SQLite ↔ PGlite parity
  audit (7 SQLite-only code paths, all gracefully gated; effort estimates
  for porting each to PGlite; roadmap from 0.8.x → 1.0).

### Connection-discovery moved to consolidation cycle (write-path rewrite)

Per-write connection discovery has been removed. Each `memory_write`
previously enqueued a background `findConnections()` call — a full
activation cycle (embed + BM25 + vector + cross-encoder rerank) per write,
~200-500 ms of event-loop blocking queued ahead of the next request. Under
load this manifested as writes appearing to hang for seconds.

The work now batches into the existing sleep-cycle consolidation as
**Phase 0** of `ConsolidationEngine.consolidate()`. Discovery runs on the
cron/quiescence-gated schedule already established for consolidation, so
there's no per-write cost and no idle work when AWM sits unused.

**Cold-start exception:** when the agent has fewer than
`AWM_CONNECTION_COLD_START_THRESHOLD` (default 10) active engrams, callers
can opt into inline drain via `enqueueAndMaybeFlush()` so the first few
writes still produce a useful association graph before the next
consolidation cycle fires. Once the pool grows past the threshold, all
discovery defers to consolidation.

**Measured impact:** in-pipeline write work dropped from prior measurements
of 300+ ms to **2-6 ms** with `AWM_PROFILE_WRITE=1` instrumentation:

```
[awm-write] action=create novelty=1.5ms create=1.4ms total=2.9ms agent=x id=y
[awm-write] action=create novelty=1.2ms create=0.8ms total=2.1ms agent=x id=y
```

- Modified `src/engine/connections.ts` — `enqueue()` no longer auto-triggers;
  added `enqueueAndMaybeFlush()` for cold-start; `processQueue()` exposed
  publicly with reentry guard.
- Modified `src/engine/consolidation.ts` — `ConsolidationEngine` constructor
  now takes optional `connectionEngine?`; Phase 0 drains the queue at the
  start of every consolidation pass.
- Modified `src/core/write-pipeline.ts` — uses `enqueueAndMaybeFlush()`;
  `AWM_PROFILE_WRITE=1` env-gated stderr timing log.
- Modified `src/mcp.ts`, `src/index.ts` — pass `connectionEngine` into the
  ConsolidationEngine constructor.
- Removed `src/storage/pglite.ts:transaction()` — known-deadlocking wrapper
  (callback ignored the `tx` argument); unused; moved `transaction` to the
  SqliteSpecificMethods set in `store.ts` since SQLite still has the sync
  version for back-compat.
- New `tests/engine/connections-defer.test.ts` — 5 tests covering enqueue
  no-trigger, cold-start drain, post-threshold defer, consolidation drain,
  reentry safety.
- Env knobs: `AWM_CONNECTION_COLD_START_THRESHOLD` (10),
  `AWM_PROFILE_WRITE` (off by default).

### Recall@5 root-cause fix — entity-bridge clone inversion

A previously-undiagnosed Recall@5 regression on the eval harness's 200-fact
/ 50-query corpus turned out to be the Entity-Bridge boost (Phase 3.7 in
the activation pipeline). The boost rewards candidates that share entity
tags with the top text-match anchors but **excludes** the anchors
themselves. In a corpus with many near-clones per concept (eval has 10
clones per concept; production-style structured data is often similar),
the genuine top-1 is one of the anchors and gets no boost, while the 8-9
other clones each get +0.30-0.40 from sharing the same tags. Net: the
non-anchor clones overtake the genuine match. Only 1 of N clones is the
ground truth → Recall@5 collapses to ~1/N.

**Fix:** proportional gating. The bridge boost magnitude now scales with
the textMatch gap between candidate and anchor:

```
gapRatio = (anchorTextMatch - candidateTextMatch) / anchorTextMatch  // clamped [0, 1]
bridgeBoost = sharedEntities × 0.15 × gapRatio  // capped at 0.4
```

- Candidates near the anchor's textMatch (clones — the inversion case) →
  near-zero boost.
- Candidates far below the anchor (genuine lateral relevance: different
  content, shared entities) → full boost.

Preserves the original "she said X → boost candidates connected to X"
intent while preventing the clone-inversion failure mode.

- Modified `src/engine/activation.ts` — Phase 3.7 gate.
- Env override `AWM_DISABLE_ENTITY_BRIDGE=1` to skip the phase entirely
  (last-resort escape hatch if the proportional gate doesn't fit some
  future corpus shape).
- Eval Retrieval Recall@5: **0.46 → 0.980** post-fix.
- Secondary fix in `src/storage/{sqlite,pglite}.ts`: BM25 sanitize regex
  changed from `.replace(/[^\w\s]/g, '')` to `.replace(/[^\w\s]/g, ' ')`.
  Old behavior turned `PROJ-1000` → `PROJ1000` (joined) which couldn't
  match FTS5's separator-split index tokens. New behavior splits to
  `PROJ 1000` matching the index. Worked in isolation but the
  entity-bridge bug was the dominant factor.

### Adaptive output granularity (#21) — Paper 3: Brill 2018 ACT-R cognitive teaming

Recall responses now adapt their output verbosity to recall quality, trading depth
for breadth based on how confident the engine is in a clear winner. Same engrams,
less to read when the agent should be scanning a diverse set.

- New `granularity?: 'full' | 'compact' | 'auto'` on `ActivationQuery`.
  - `'full'` (default): no change, existing callers unaffected.
  - `'compact'`: every result carries a `summary` field truncated to
    `AWM_GRANULARITY_COMPACT_LEN` chars (default 200).
  - `'auto'`: confidence-adaptive. When `recall confidence ≥ AWM_GRANULARITY_AUTO_THRESHOLD`
    (default 0.4), the top result gets a `AWM_GRANULARITY_FULL_LEN`-char summary
    (default 1000) and lower-ranked results get compact summaries. When confidence
    is lower, all results get compact summaries.
- New optional `summary?: string` on `ActivationResult` — engine-computed,
  confidence-aware. The engram body itself is never modified.
- HTTP route `POST /memory/activate` accepts `granularity` (forwarded to the engine).
- MCP `memory_recall` tool accepts `granularity` and surfaces `summary` to text-rendered
  results when set.
- 8 new tests in `tests/engine/granularity.test.ts`.

## 0.8.1 (2026-05-22) — control-layer for worker outputs

AWM 0.8.1 adds three production primitives to the coordination layer to reduce
the 11.5% failure-with-no-retry rate (81/703 assignments lost). All changes are
**fully additive**: 0.5.x, 0.7.x, and 0.8.0 clients continue to work without
modification.

### What's new

- **FailureMode taxonomy** (`src/coordination/failure-modes.ts`) — seven-category
  enum (`agent_stale`, `timeout`, `output_invalid`, `test_fail`, `lint_fail`,
  `merge_conflict`, `unknown`) with a `classifyFailure(result)` classifier and a
  `MUTATION_HINTS` map of corrective guidance injected into retried task descriptions.

- **Mutation-hint retry in `cleanupStale`** — orphaned assignments now retry up to
  3 times before being permanently failed. Each retry appends a mode-specific hint
  block to the task description so the next worker has corrective context. New helper
  `retryOrFailAssignment()` is also callable from the voluntary-fail endpoint.

- **`POST /assignment/:id/fail`** — workers can voluntarily fail an assignment
  (with a result string and optional mode override) to trigger the same retry logic
  without waiting to go stale.

- **Per-worker CircuitBreaker** (`src/coordination/circuit-breaker.ts`) — tracks
  consecutive failures per worker in the new `coord_circuit_state` table. Opens at 5
  consecutive failures; auto-transitions to `half_open` after 30 s; resets to `closed`
  on any successful completion. Both `/next` and `/channel/push` refuse to dispatch to
  open-circuit workers (HTTP 423).

### Schema changes (additive)

- `coord_assignments` — two new columns: `attempt_count INTEGER DEFAULT 0`,
  `last_failure_mode TEXT NULL`. Added via `try/catch` ALTER TABLE migration.
- `coord_circuit_state` — new table (CREATE IF NOT EXISTS).

## 0.8.0 (2026-05-17) — substrate primitives for long-form structured memory

AWM 0.8 introduces five new HTTP endpoints, three query operators, a fourth
`memory_class` value, and two optional engram columns — all of which enable
substrate-grade structured memory for long-running creative and technical
projects. Every change is **fully additive**: 0.5.x and 0.7.x clients
continue to work without modification.

The work was developed against [NovelForge](https://github.com/CompleteIdeas/novelforge),
a novel-writing platform whose 36,000-word "Drawdown" test bed proved out
the substrate pattern — chapter summaries, narrative promises, emotional
state per character, and motif phases tracked across 18 chapters with no
LLM-side drift. The substrate primitives generalize beyond fiction to any
long-running structured project (codebase state, design docs, ops incidents).

**Full eval-suite validation (2026-05-17):**
- `test:run` — 384/384 unit tests pass (43 new for 0.8 across clusters)
- `test:self` — 91.4% composite, EXCELLENT grade
- `test:stress` — 52/52 across 6 phases (100%)
- `test:ab` — AWM 20/24 = Baseline 20/24 (matches; beats baseline on architecture)
- `test:pilot` — matches March-25 baseline exactly
- `test:sleep` — healthy consolidation curve (71.4% → 78.6%)
- Zero regressions across every comparable benchmark.

### What's new

**Four new HTTP endpoints** consolidate substrate-style reductions that
previously had to be done client-side:

  - `POST /memory/latest-by-tag` — for each distinct value of a tag key,
    return the most-recent active engram. Single SQL `GROUP BY` instead of
    list-all + Python reduce. Used for "latest emotional state per
    character", "latest motif phase per motif", "latest commit per branch".

  - `POST /memory/top-by` — filter by tag-set operators, sort by numeric
    value extracted from a tag prefix, return top N. Used for "top 40
    active promises by weight excluding advancements", "highest-severity
    open bugs", etc.

  - `POST /memory/resolve` — compute effective state of an engram from
    referenced events. Returns `active | resolved | subverted | abandoned
    | superseded` plus the resolving event chain. Used for "did this
    requirement get addressed?", "is this promise still open?".

  - `GET /memory/sequence/:agentId/next` — race-free atomic increment via
    `BEGIN IMMEDIATE`. Used for story-time / chronology assignment.

**One extended endpoint:**

  - `POST /memory/supersede` Form B — new alternative shape that performs
    a single atomic `{matchConcept, newEngram}` write-and-supersede in one
    SQL transaction. Form A (by engram IDs) unchanged. Distinct from R3
    corrections-override: Form B fires on different-concept supersession
    by reference, R3 on same-concept self-correction.

**Three query operator extensions** on `POST /memory/search`:

  - `tagsAll: string[]` — explicit AND (alias for legacy `tags`)
  - `tagsAny: string[]` — OR (at least one)
  - `tagsNone: string[]` — NOT (exclude all)
  - Composition: `result = tagsAll ∧ (tagsAny[0] ∨ ...) ∧ ¬(tagsNone[0] ∨ ...)`.
    Empty arrays skip the clause.
  - New `sortBy: "createdAt" | "sequence" | "salience" | "confidence" |
    "lastAccessed"` with `sortOrder: "asc" | "desc"`. Default behavior
    preserved when `sortBy` is unspecified (`lastAccessed DESC`).

**New `memory_class: "structural"`** — system-written event-log records:
  - Salience floor 0.7 like `canonical` (bypass filter, never staged)
  - **Excluded from cognitive `/activate` by default** (opt in via
    `includeStructural: true`); excluded from temporal-adjacency graph;
    no embedding by default (opt in via `embed: true` on write)
  - For high-volume deterministic substrate where cognitive retrieval is
    noise rather than signal — e.g. one engram per chapter per character
    per motif. The salience bypass keeps every record; the cognitive
    exclusion keeps `/activate` clean for canonical authoritative facts.

**Two new optional engram columns:**

  - `sequence INTEGER NULL` — story-time / chronology field, separate
    from `createdAt`. Indexed via partial index (only non-NULL rows).
    NULL by default; existing engrams unaffected.
  - `references_json TEXT NULL` — typed cross-record links
    (`advances | resolves | subverts | abandons | extends | supersedes`),
    stored as JSON. Wired through `POST /memory/write` body's
    `references: Array<{ type, matchEngramId?, matchConcept?, matchTags? }>`.
    AWM resolves `matchConcept → matchEngramId` at write time when
    possible, giving a stable link that survives concept renames.

**New `EngramStore` methods** for embedded users:

  - `findActiveMatchByConcept(agentId, concept, requiredTags?)` —
    case-insensitive trimmed concept match, excludes superseded /
    retracted / non-active.
  - `transaction<T>(fn)` — wrap arbitrary multi-write logic atomically.
  - `getLatestByTag(opts)`, `getTopBy(opts)`, `resolveEffectiveState(id)`,
    `allocateNextSequence(agentId)` — backing the new HTTP endpoints.

### Migration notes

- All schema additions are `ALTER TABLE ... ADD COLUMN ... NULL` —
  non-destructive. Existing engrams continue to load with `sequence:
  NULL` and `references: null`.
- The new `structural` enum is opt-in. Existing `canonical`, `working`,
  `ephemeral` writes are unchanged.
- New endpoints are NEW paths; existing endpoints' bodies grew with
  optional fields only.
- NPM consumers of 0.7.x upgrade with `npm install agent-working-memory@0.8.0`
  without code changes.

### 0.8 Cluster C — materialized-view + atomic-counter endpoints

Four new HTTP endpoints that consolidate substrate-style reductions
previously done client-side. Fully additive — no existing endpoint changes.

- **`POST /memory/latest-by-tag`** — for each distinct value of `tagKey`
  (e.g. `"character="`), return the most recent active engram. Optional
  `scopeTagsAll` narrowing, `sortBy: "createdAt" | "sequence"`, `limit`.
  With `sortBy: "sequence"`, engrams without a sequence are excluded.

  Replaces NovelForge's `_gather_latest_emotional_states` /
  `_gather_latest_motif_phases` Python reductions (1 call instead of
  list-all + reduce).

- **`POST /memory/top-by`** — filter by `filterTagsAll` /
  `filterTagsAny` / `filterTagsNone`, sort by numeric value extracted from
  a tag prefix (`sortField: "weight="`), return top N. NaN values sort last.

  Replaces NovelForge's `_gather_active_promises` (1 call instead of
  list-all + filter + sort + slice).

- **`POST /memory/resolve`** — compute the effective state of an engram
  from referenced events. Returns
  `{ engram, effectiveState, resolvingEvents }`. States:
  - `superseded` if `supersededBy` is set
  - `resolved` / `subverted` / `abandoned` if a reference with that
    relation type points at this engram (latest by `createdAt` wins)
  - `active` otherwise

  Two targeting modes: `targetEngramId` or `matchConcept` (+ optional
  `matchTags`). Same concept-match semantics as Form B's
  `findActiveMatchByConcept`. Replaces NovelForge's Option-C client-side
  cross-reference filter.

- **`GET /memory/sequence/:agentId/next`** — race-free next-sequence
  allocator. Returns `{ agentId, next }`. Caller writes the engram with
  the returned value. Atomic via `BEGIN IMMEDIATE` transaction; concurrent
  callers serialize without conflict.

- **New `EngramStore` methods:** `getLatestByTag`, `getTopBy`,
  `resolveEffectiveState`, `allocateNextSequence`, plus a private
  `extractTagValue` helper for tag-prefix→value extraction.

- 15 new tests in `tests/core/cluster-c-endpoints.test.ts`. Full suite:
  384/384 passing (was 369 in Cluster D).

### 0.8 Cluster D — supersede Form B + references[] on /memory/write

Atomic single-call write-and-supersede by concept match, plus typed
cross-record links on the standard write path. Fully additive — Form A
(by engram IDs) unchanged.

- **`POST /memory/supersede` Form B** — atomic alternative form:
  ```json
  {
    "agentId": "string",
    "matchConcept": "string",
    "matchTags": ["topic=promise"],
    "newEngram": {
      "concept": "string", "content": "string",
      "tags": [...], "memory_class": "structural"
    },
    "reason": "..."
  }
  ```
  Single SQL transaction: find most recent active match by case-insensitive
  trimmed concept equality (+ optional tag intersection), write new engram
  via `performWrite`, link via causal association + 20% confidence decay
  on the old + `supersedeEngram`. If no match found: write new engram
  anyway, return `{ superseded: null }`. Returns `{ newEngram, superseded,
  supersededBy, reason }`.

- **Form A vs Form B detection** by field presence: `oldEngramId`+`newEngramId`
  → Form A; `agentId`+`matchConcept`+`newEngram` → Form B; both → 400.

- **`references[]` body field on `/memory/write` and `/memory/write-batch`**
  — `Array<{ type, matchEngramId?, matchConcept?, matchTags? }>` with relation
  types `advances | resolves | subverts | abandons | extends | supersedes`.
  When `matchConcept` is given without `matchEngramId`, AWM resolves it to
  the most recent active engram at write time and stores both — gives a
  stable link that survives concept renames. No match found → stores just
  `matchConcept`, preserving the writer's intent.

- **Distinct from 0.7.17 R3** (corrections override on surprise/friction +
  same-concept). R3 fires on same-concept self-correction; Form B fires on
  different-concept supersession by reference. Both supported.

- **`EngramStore.transaction<T>(fn)`** helper exposed for callers needing
  multi-write atomicity (used by Form B route handler).

- **`EngramStore.findActiveMatchByConcept(agentId, concept, requiredTags?)`**
  new helper — case-insensitive trimmed concept match, excludes superseded
  + retracted + non-active stage. Used by Form B and reference resolution.

- 7 new tests in `tests/core/supersede-form-b.test.ts`. Full suite:
  369/369 passing (was 362 in Cluster B).

### 0.8 Cluster B — set-theoretic tag operators + sortBy on /memory/search

Extends `/memory/search` and `store.search()` with composable tag set
operators and explicit sort control. Fully additive — existing callers
using `tags: string[]` continue to work unchanged.

- **`tagsAll: string[]`** — explicit AND. Alias for legacy `tags`. If both
  are passed, both apply (intersection of intersections).

- **`tagsAny: string[]`** — OR. Engram must have at least one of these tags.

- **`tagsNone: string[]`** — NOT. Engram must have none of these tags.

- Composition: `result = tagsAll ∧ (tagsAny[0] ∨ ...) ∧ ¬(tagsNone[0] ∨ ...)`.
  Empty arrays skip the clause (vacuous truth).

- **`sortBy: 'createdAt' | 'sequence' | 'salience' | 'confidence' | 'lastAccessed'`**
  with **`sortOrder: 'asc' | 'desc'`**. Default behavior preserved
  (`lastAccessed DESC` when sortBy is unspecified).

- `sortBy: "sequence"` puts NULL last regardless of direction so engrams
  without a story-time value don't shuffle into the middle.

- 14 new tests in `tests/storage/search-operators.test.ts`. Full suite:
  362/362 passing (was 348 in Cluster A).

### 0.8 Cluster A — schema + structural memory_class

Foundation work for the 0.8 substrate primitives spec
(`docs/0.8-substrate-primitives-spec.md`). Fully additive — no breaking
changes for 0.7.x callers.

- **New `memory_class: "structural"`** — system-written event-log records.
  Behaves like `canonical` for salience (0.7 floor, always active) but is
  **excluded from cognitive `/activate` by default**, **skips temporal-
  adjacency edges**, **skips episode assignment**, and **skips default
  embedding** (opt in with `embed: true`). Reason code `class:structural`.

- **`sequence INTEGER NULL` column on `engrams`** — optional story-time /
  chronology ordering. Partial index `idx_engrams_agent_sequence` keeps
  cost low. Surfaced through `/memory/write` body `sequence?: number`.
  Used by Cluster B `sortBy: "sequence"` and Cluster C `/memory/latest-by-tag`.

- **`references_json TEXT NULL` column on `engrams`** — schema slot for
  typed cross-record links. `EngramReference[]` type with relations
  `advances | resolves | subverts | abandons | extends | supersedes`.
  Wired through `performWrite` and `createEngram`; HTTP body surface comes
  in Cluster D.

- **`performWrite` accepts `sequence`, `references`, `embed` parameters**
  — caller controls story-time, typed links, and embedding opt-in.

- Migrations are additive `ALTER TABLE ADD COLUMN` with NULL defaults.
  Existing engrams untouched. Auto-migrate runs on `EngramStore`
  construction.

- 7 new tests in `tests/core/structural-class.test.ts`. Full suite: 348/348
  passing (was 341/341 in 0.7.17).


## 0.7.17 (2026-05-12) — unified write pipeline

Introduces a shared write-time pipeline that implements three rules
distinguishing AWM as a "memory" system (selective retention) rather than
"storage" (retrieve-all). Both the HTTP `POST /memory/write` route and the
MCP `memory_write` tool now delegate to the same implementation.

### The three rules

  - **R1 — Reinforce on duplicate.** Repeat = stronger memory. When a new
    write shares the EXACT same concept as an existing engram, boost that
    engram's confidence (+0.05, capped at 0.95) and increment its
    access_count instead of creating a near-duplicate.

  - **R2 — Pick the RIGHT match.** Skip the matched engram if it's
    already superseded, in non-active stage, or has unhealthy confidence
    (<0.3). If it was superseded, reinforce the *superseder* instead so
    corrections strengthen over time rather than the original wrong fact.

  - **R3 — Corrections override.** When the write has `eventType` in
    `['surprise', 'friction']` AND matches the same concept as an existing
    engram, the new write supersedes the matched engram (rather than
    reinforcing it). Fresh truth beats old habit.

### Critical implementation detail

The match-vs-create pivot is **concept equality**, not raw novelty.
A draft of this change used `novelty < 0.65` and collapsed 419
conversation turns into 7 engrams during LoCoMo testing because turn
content all shares session/speaker prefix language ("[session_3] Caroline:
...") and BM25 over-matched. Recall coverage dropped 0.342 → 0.168.
Switching the gate to case-insensitive concept equality restored coverage
to 0.342 with zero false reinforces, while still firing correctly for
agent-summary writes that legitimately repeat the same concept (schema
discoveries, correction writes, working-query patterns).

### MCP bug fixed in passing

The MCP path previously had a partial reinforce-on-duplicate
implementation gated on `matchScore > 0.85`, but `matchScore` is the
raw BM25 score (typically ~0.0001 in this implementation, not normalized
to 0..1). That gate was unreachable — the reinforce branch never fired
in practice. The unified pipeline replaces it with a working
concept-equality gate that respects all three rules.

### Public API additions

  - `core/write-pipeline.ts` exports `performWrite(engines, input)` for
    downstream embedded users. Engines `{ store, connectionEngine }` and
    `WriteInput` (agentId, concept, content, tags, eventType, etc.).
    Returns `WriteResult` with `action: 'create' | 'reinforce' | 'supersede'`,
    the resulting engram, salience result (null for reinforce), novelty
    info, and reinforce/supersede metadata.

  - HTTP `POST /memory/write` response now includes an `action` field
    matching the three action values. Action `'reinforce'` returns HTTP
    200 (not 201) with `stored: false` and reinforcement detail.

### Environment knobs

  - `AWM_WRITE_PIPELINE=off` — disable reinforce/supersede branching at
    the pipeline level. Reverts to always-create behavior. One-knob
    revert for regression isolation.

### Tests

  - `tests/core/write-pipeline.test.ts` covers all four branches:
    create / reinforce / supersede / chain-walk-to-superseder, plus the
    flag-off revert and the user_feedback auto-canonical path. 7 tests
    green. Full regression suite (331 tests) still passes.

### Fix: `memory_class` HTTP route regression

`POST /memory/write` lost the `memory_class` field from its body schema
during the 0.7.x refactor, even though `core/salience.ts` and
`core/write-pipeline.ts` (line 77) still expect and honor it. HTTP callers
passing `memory_class: 'canonical'` were silently downgraded to the
default `working` class — losing the salience-floor bypass that canonical
memories rely on. The MCP path and the storage layer were unaffected.

Restored the field in the route's body type and pass it through to
`performWrite()` as `memoryClass`. NovelForge, the first known
high-volume HTTP caller writing structured substrate engrams, depends on
this for its ~270 canonical writes per 18-chapter book.

## 0.7.16 (2026-05-10) — doc release

### Instruction content updates (no retriever change)

`AWM_INSTRUCTION_CONTENT` (the system prompt installed by `awm setup --global`)
gets two new sections aimed at agents that consume AWM:

1. **Writing for recall** — explicit guidance that a memory's recall quality
   is determined at write time. Lead with the rule/fact, pick the most specific
   topic, include 2+ retrievable identifiers (file paths, function names, IDs),
   write in the vocabulary of the future query, reserve canonical for stable
   invariants, include the why for feedback memories.
2. **Recall strategy** — formalizes the multi-query reformulation behavior
   observed in practice. When one query returns nothing, agents should
   reformulate (synonyms, more specific nouns, exact identifiers). Recall is
   ~300ms — two-three reformulations cost less than one filesystem search.
   Cap at three reformulations to prevent loops.

These document the writer + reader behaviors AWM was always designed around
but were previously implicit. Encoding them in the system prompt materially
improves recall quality without any retriever change.

### What was tried and reverted

This release originally included two mode-aware retriever changes (wider
candidate pool for exploratory queries, relaxed agreement gate). LoCoMo
benchmarking showed these regressed adversarial precision 86.8% → 78.7%
without meaningful open-domain gain (26.2% → 23.1% overall). Both changes
reverted in this release; retriever is identical to 0.7.15.

The decision: AWM's existing speed/precision profile (~300ms recall, 86.8%
adversarial) is the right corner for the cheap-LLM force-multiplier use case.
Chasing benchmark recall at the cost of precision is the wrong optimization
target — single-query benchmarks like LoCoMo don't measure what AWM actually
does in production (multi-query reader strategy + writer cooperation).

### Tests

All 334 tests pass.

## 0.7.15 (2026-05-08)

### Documentation refresh — full coverage of 0.7.6→0.7.14 perf work

Documentation-only release that ships the updated CLAUDE.md install template
to every install via `awm setup --global`. No functional code change.

### What changed

**`src/adapters/common.ts` — `AWM_INSTRUCTION_CONTENT`** — the diagnostics /
escape-hatches section now lists all four perf-related env-vars instead of
just `AWM_DISABLE_POOL_FILTER`:

- `AWM_DISABLE_POOL_FILTER` (0.7.7+)
- `AWM_DISABLE_SLIM_CACHE` (0.7.10+)
- `AWM_DISABLE_RERANK_SKIP` (0.7.10+)
- `AWM_DISABLE_EXPANSION_CACHE` (0.7.11+)

Also adds context: agents see "in production, leave these all unset; use only
when diagnosing a suspected recall-quality regression."

**`docs/troubleshooting.md`** — "Very slow activation queries" rewritten for
the 0.7.14 reality (floor ~300ms, typical 400-700ms warm). Adds a section
clarifying that `memory_stats` reports a 24h rolling avg that lags upgrades.

**`docs/quickstart.md`** — "first conversation will be slower" reworded to
distinguish the one-time model download (~30s, once per machine) from the
~3s cold-start cost paid on the first recall after each process start.

**`docs/user-guide.md`** — example `/health` response updated from `v0.3.0`
to current 0.7.x output.

**`docs/claude-code-setup.md`** — `Avg recall latency` example updated from
180ms to 400ms warm + ~3s cold.

### Upgrade path for existing installs

```bash
npm install -g agent-working-memory@latest
awm setup --global   # rewrites CLAUDE.md with the updated env-var doc
# restart Claude Code
```

### Tests

All 334 tests pass.

## 0.7.14 (2026-05-08)

### Recall Latency Round 8 — Batched cross-encoder + passage truncation + eager cache warm

Three fixes that drop the recall floor to **~300ms** — a 37× speedup vs the
0.7.4 baseline of 11s.

### Fix 1: Batched cross-encoder inference (`src/core/reranker.ts`)

Previously the reranker tokenized + ran the model **once per passage**,
serializing 15-30 inference calls. Now all query-passage pairs go through
one tokenizer call + one model forward pass.

**Direct measurement (15 passages × 50 chars):** 27ms vs 210ms (~7× faster).

Falls back to the per-passage loop if the batch path errors (e.g. model
doesn't support batched text_pair).

### Fix 2: Truncate passages before rerank (`src/engine/activation.ts`)

Previously passed full `engram.content` (some 5000+ chars) to the reranker.
The cross-encoder has a 512-token max and pads to the longest passage in
the batch, so full content meant everything padded to ~512 tokens.

Truncating each passage to `concept + content[:400]` drops tokenization +
inference cost 3-4× on long memory pools. The first 400 chars + concept
carry the core relevance signal — full content was wasted on the reranker.

### Fix 3: Eager slim-cache populate at startup (`src/index.ts`)

Previously the first user recall after process start paid a ~600ms one-time
cost to populate the slim cache. Now the AWM coordinator warms the cache
in `setImmediate` after model preload — invisible to users.

Added `EngramStore.warmSlimCache()` (public) and `getSlimCacheStats()` for
diagnostics.

### End-to-end measurement

| Query | 0.7.13 | 0.7.14 | Δ |
|---|---|---|---|
| "USEF results submission Staff Services" | 756ms | 411ms | -46% |
| "Education LMS architecture programs certifications" | 842ms | 336ms | -60% |
| "short query" | 339ms | 304ms | -10% |
| "Stripe webhook handler..." | 691ms | 595ms | -14% |
| "sprint current work completed findings pending" | 781ms | 646ms | -17% |

**Cumulative since 0.7.4 baseline:** 11s → ~300-650ms (~25-37× faster).

### Recall quality preserved

A/B test (8 diverse queries):
- 8/8 top-1 results identical
- 4.50/5 top-5 overlap (was 4.63 in 0.7.13)
- 9.38/10 top-10 overlap (was 9.50)

Slight top-5/10 reordering is from passage truncation reordering some
candidates. Top-1 is rock solid.

### Tests

All 334 tests pass.

## 0.7.13 (2026-05-08)

### Recall Latency Round 7 — Reranker pool size reduction

After 0.7.12, phase-breakdown showed the cross-encoder reranker was 210-265ms
(60-70% of recall floor). Cross-encoder cost scales linearly with passage
count, and the previous pool of `max(limit*3, 30)` reranked 30 candidates
even when the user only wanted top-5 or top-10.

### Fix: tighter rerank pool

**`src/engine/activation.ts`** — pool size reduced from `max(limit*3, 30)` to
`max(limit*2, 15)`. For typical agent queries with `limit=5` or `limit=10`,
that's 15-20 candidates instead of 30. Halves the cross-encoder cost.

The smaller pool also means more queries hit the rerank-skip "smallPool"
condition (small + cleanWinner), saving the full 210ms when triggered.

### Recall quality preserved

A/B test (8 diverse queries):
- 8/8 top-1 results identical
- 4.63/5 top-5 overlap (unchanged from 0.7.12)
- 9.50/10 top-10 overlap (unchanged)

When the user requests top-5 or top-10, reranking the 21st-30th candidates
is wasted work — those candidates won't appear in the result anyway.

### Measured impact

Avg savings: ~50-100ms per recall (varies by query type).

| Query | 0.7.12 | 0.7.13 |
|---|---|---|
| short query | 393ms | 339ms |
| Stripe webhook | 691ms | 691ms |
| Education LMS | 774ms | 842ms (noise) |

### Tests

All 334 tests pass.

## 0.7.12 (2026-05-08)

### Recall Latency Round 6 — Aggregate stats instead of full association objects

After 0.7.11, phase-breakdown showed `getAssociationsForBatch` over ~300 survivors
took 222ms (25% of recall floor). The scoring loop only reads `count` and
`sumWeight` from the associations — never any other field. Materializing
thousands of full Association objects is wasted work.

### Fix: `getAssociationStatsForBatch`

**`src/storage/sqlite.ts`** — new method that returns scalar stats per engram:

```typescript
getAssociationStatsForBatch(engramIds: string[]):
  Map<string, { count: number; sumWeight: number }>
```

Single SQL aggregate via `GROUP BY` over a `UNION ALL` of from + to endpoints.
Same semantics as the prior bucketed approach (each association contributes to
both endpoints' stats), 10× cheaper.

**`src/engine/activation.ts`** — Phase 3b uses stats instead of full assocs:

```typescript
const stats = assocStats.get(engram.id) ?? { count: 0, sumWeight: 0 };
const rawHebbian = stats.count > 0 ? stats.sumWeight / stats.count : 0;
const centralityBoost = stats.count > 0 ? Math.min(0.1, 0.03 * Math.log1p(stats.sumWeight)) : 0;
```

Graph walk still needs full associations, but it operates on top-N (~30
candidates) — its on-demand `getAssociationsFor` lookups total ~5ms.

### End-to-end measurement

Floor dropped to ~400ms (short query); median ~750ms.

| Query | 0.7.11 | 0.7.12 | Δ |
|---|---|---|---|
| "USEF results submission Staff Services" | 1352ms | 785ms | -42% |
| "Education LMS architecture programs certifications" | 1437ms | 774ms | -46% |
| "short query" | 976ms | 393ms | -60% |
| "Stripe webhook handler..." | 1362ms | 691ms | -49% |
| "sprint current work completed findings pending" | 1967ms | 836ms | -57% |

**Cumulative since 0.7.4 baseline:** 11-23s → ~400-850ms (~25× faster median).

### Recall quality preserved

A/B test (8 diverse queries):
- **8/8 top-1 results identical**
- 4.50/5 top-5 overlap (vs 4.63 in 0.7.11 — within noise)
- 9.50/10 top-10 overlap (vs 9.63 in 0.7.11)

Identical hebbian/centrality scoring (same formulas, same data, just
aggregated in SQL instead of JS). Top-K differences come from rerank-skip /
expansion-skip interactions, not the assoc-stats change.

### Tests

All 334 tests pass.

## 0.7.11 (2026-05-08)

### Recall Latency Round 5 — Query expansion skip + LRU cache

After 0.7.10, query expansion (flan-t5-small) was 164ms per call (18% of recall
floor). Two-pronged fix in `src/core/query-expander.ts`:

1. **Skip heuristic** — long or specific queries (>50 chars OR ≥5 distinct
   meaningful tokens) skip the expander entirely. Already-narrow queries
   gain little from synonym expansion; flan-t5's general-vocabulary terms
   add noise more than recall.

2. **LRU expansion cache** — `Map<normalized_query, expanded_query>` with
   500-entry capacity. Cache hit ≈ 0ms vs 164ms cold. Map insertion-order
   gives free LRU semantics (re-set on hit moves to most-recent).

Disable both via `AWM_DISABLE_EXPANSION_CACHE=1`.

### Measured impact

- ~30% of typical queries hit the skip heuristic (long/specific) → -164ms each
- Repeated queries (same agent re-recalls same topic) hit cache → -164ms each
- Average savings: -100 to -150ms per recall

### Recall quality preserved

A/B test (8 diverse queries):
- **8/8 top-1 results identical**
- 4.63/5 top-5 overlap, 9.63/10 top-10 overlap

The slight top-10 dip vs 0.7.10 (9.75 → 9.63) is within noise — the queries
that skip expansion still find the same canonical results via BM25 and cosine.

### Tests

All 334 tests pass. Build clean.

## 0.7.10 (2026-05-08)

### Recall Latency Round 4 — In-memory slim cache + reranker skip

After 0.7.9, phase-breakdown showed the slim fetch was still 310ms cold per
recall (Buffer→Float32Array conversion of 10K embeddings on every call) and
the cross-encoder reranker was 354ms (40% of recall floor). Two more fixes.

### Fix 1: In-memory slim cache (`src/storage/sqlite.ts`)

**`EngramStore.slimCache`** — `Map<engramId, SlimCacheEntry>` populated lazily
on first `getEngramsByAgentSlim()` call. Subsequent calls iterate the Map
in-process, skipping SQL + Buffer conversion entirely.

**Cache invariants:**
- Lazy-populated on first slim fetch (one ~300-700ms cost at startup)
- Updated on every mutation: `createEngram`, `updateStage`, `updateEmbedding`,
  `retractEngram`, `deleteEngram`. Cache hooks live in the same methods that
  run the SQL.
- ~22 bytes overhead per entry plus the 1.5KB embedding → ~15MB at 10K engrams,
  ~150MB at 100K. Acceptable for a long-running AWM coordinator.
- Disable via `AWM_DISABLE_SLIM_CACHE=1` for A/B testing.

**Measured:** slim fetch 306ms → **5ms** with warm cache (~60× faster).
Two-pass total (slim + hydrate-200): 314ms → **29ms** (~11× faster).

### Fix 2: Reranker skip on clear winners (`src/engine/activation.ts`)

The cross-encoder is most useful when BM25 returns ambiguous matches. When
BM25 already has a clear winner, the cross-encoder rarely changes the top
result and burns ~300ms.

**Skip heuristic (conservative):**
- top-1 textMatch ≥ 0.8 (high BM25 + jaccard agreement), AND
- top-1 score is ≥ 1.5× top-2 score (clear separation), AND
- rerankPool size ≤ `max(limit*2, 20)` (small pool — reranker has less to do)

When all three conditions hit, skip the reranker. Otherwise it still runs.
Disable the heuristic via `AWM_DISABLE_RERANK_SKIP=1`.

### Recall quality preserved

A/B test on 8 representative queries:
- **8/8 top-1 results identical** (was 8/8 in 0.7.9)
- **avg 4.63/5 top-5 overlap** (was 4.75/5)
- **avg 9.75/10 top-10 overlap** (unchanged)

The slight top-5 reordering reflects cases where the cross-encoder would have
reordered candidates that are all relevant. Top-1 stability is what matters
for cognitive recall, and that's preserved.

### Cumulative recall latency (0.7.4 → 0.7.10)

| Version | Floor | Median |
|---|---|---|
| 0.7.4 (baseline) | 11s | 18s |
| 0.7.6 (BM25 CTE) | 1.8s | 2.5s |
| 0.7.7 (pool reduction) | 0.9s | 1.6s |
| 0.7.9 (two-pass fetch) | 0.9s | 1.4s |
| 0.7.10 (slim cache + rerank skip) | **0.7s** | **0.9s** |

**Total: 11s → 0.9s, ~12-15× faster.** Recall is now sub-second on a 10K-engram
corpus. Cold start for the cache is one ~600ms penalty per AWM coordinator
process; all subsequent recalls hit the cache.

### Tests

All 334 tests pass. Build clean. Slim cache invariants are exercised by the
existing engram CRUD test suite (createEngram, updateStage, etc. all flow
through the cache hooks).

## 0.7.9 (2026-05-08)

### Recall Latency Round 3 — Two-pass fetch (slim → hydrate survivors)

**Why:** After 0.7.7's pool reduction, phase-breakdown showed `getEngramsByAgent`
fetching all 10K active engrams was the new bottleneck (440ms = 40% of recall).
Most of that cost was row materialization of `content`, `tags`, and JSON columns
the pre-filter doesn't read. The pre-filter only needs `(id, concept, embedding)`.

### Fix: two-pass fetch

**`src/storage/sqlite.ts`** — three new methods:

- `getEngramsByAgentSlim(agentId, stage, includeRetracted)` — returns
  `{id, concept, embedding}` only. Avoids materializing content/tags/JSON for
  rows that will be filtered out.
- `getEngramsByAgentsSlim(agentIds, ...)` — multi-agent variant for workspace
  recall.
- `getEngramsByIds(ids[])` — chunked IN-clause hydration of full rows by ID.
  Used to load the full Engram only for survivors that pass the pool filter.

**`src/engine/activation.ts`** — Phase 3 refactored to:
1. **Pass 1 (slim):** fetch all active engrams as slim rows, run cosine similarity
   and pool filter on this minimal payload.
2. **Pass 2 (hydrate):** fetch full Engram rows only for survivor IDs (typically
   100-300, vs the 10K full rows fetched before).

The pool filter logic itself is unchanged — same survival criteria, same
`AWM_DISABLE_POOL_FILTER=1` escape hatch. Only the fetch strategy changed.

### End-to-end measurement

| Query | 0.7.7 | 0.7.9 | Δ |
|---|---|---|---|
| "USEF results submission Staff Services" | 1640ms | 1222ms | -25% |
| "Education LMS architecture programs certifications" | 2160ms | 1502ms | -30% |
| "short query" | 1413ms | 1017ms | -28% |
| "Stripe webhook handler transfer.paid Connect destination charges" | 1791ms | 1144ms | -36% |
| "sprint current work completed findings pending" | 1688ms | 1599ms | -5% |

**Cumulative since 0.7.4 baseline:** 11-23s → ~1.0-1.6s (~10-20× faster).

Recall floor for cheap queries is now ~1.0s.

### Recall quality preserved (and slightly improved)

A/B test on 8 representative queries:
- **8/8 top-1 results identical**
- **avg 4.75/5 top-5 overlap** (was 4.50)
- **avg 9.75/10 top-10 overlap** (was 9.38)

The slight improvement vs 0.7.7 is likely from more deterministic candidate
ordering through the explicit ID-set + hydrate pipeline.

### Tests

All 334 tests pass.

## 0.7.8 (2026-05-08)

### Documentation + install template — settings & rules for the new behaviors

This release ships only documentation/install changes — no functional code change.
A version bump is needed so `awm setup --global` reaches existing installs with
the updated CLAUDE.md template that teaches agents about the 0.7.5/0.7.6/0.7.7
behaviors.

### `AWM_INSTRUCTION_CONTENT` extended (the template `awm setup` writes to CLAUDE.md)

**`src/adapters/common.ts`** — added three sections to the agent instructions:

- **Memory classes** — `canonical | working | ephemeral`, when to use each, and the
  hive-multi-agent rule that cross-agent writes must use `canonical`.
- **Salience auto-promotion** — explains the two patterns the salience filter
  auto-promotes (`detectUserFeedback` for stakeholder quotes, `detectVerifiedFinding`
  for operational records with action-verb + concrete IDs). Defense in depth — agents
  shouldn't rely on it for important writes.
- **Diagnostics / escape hatches** — `AWM_DISABLE_POOL_FILTER=1` documented as an
  A/B testing hatch if a recall regression is suspected.

Also added a "before stating any fact, recall first" guidance and a note that recall
is fast (~1s) so agents shouldn't ration recalls.

### Env var table extended

**`README.md`** — added `AWM_COORDINATION`, `AWM_DISABLE_POOL_FILTER`, `AWM_WORKSPACE`
to the environment variables table.

### Troubleshooting guide

**`docs/troubleshooting.md`** — added "very slow recall on 0.7.7+" and "recall returning
slightly different top-K than before 0.7.7" entries with the disable hatch.

### Hive agent rules (in this repo only — not shipped via npm)

`.claude/agents/coordinator.md`, `dev-lead.md`, `worker.md` — added auto-promotion
backstop note and the latency claim update so hive agents know:
1. Always set `memory_class: canonical` explicitly for shared writes
2. The auto-promote patterns are a backstop, not the primary mechanism
3. Recall is now ~1s (so don't avoid it for perceived cost)

### Upgrade path

For existing installs:
```
npm install -g agent-working-memory@latest
awm setup --global   # rewrites CLAUDE.md with the new instructions
```
Restart Claude Code to pick up the new CLAUDE.md.

## 0.7.7 (2026-05-08)

### Recall Latency Round 2 — 2.5s → 1.0s end-to-end (~50% on top of 0.7.6)

**Why:** Phase-breakdown spike (`spike/phase-breakdown.ts`) showed that after the
0.7.6 BM25 fix, the new dominant cost was `getAssociationsForBatch` over all
~10K candidates: **1518ms / 2226ms total = 68% of recall latency**. Most of those
candidates had zero text relevance and would score below the relevance gate
(`textMatch > 0.1`) anyway — so fetching their associations and tokenizing their
full content was wasted work.

### Pool reduction — pre-filter before deep scoring

**`src/engine/activation.ts`** — added a cheap pre-filter pass before the
batch-association fetch. Candidates survive into deep scoring only if they have:

1. **BM25 hit** (`bm25Score > 0`), OR
2. **Cosine z-score above the gate** (would produce non-zero vectorMatch), OR
3. **Concept-token overlap** with the query (cheap — concept is short)

Anything else gets dropped before the expensive phase. From ~10K candidates
down to typically 100-300 survivors. Graph walk preserves correctness because
it only boosts neighbors whose own `textMatch >= 0.05` — and any candidate
meeting that floor would also pass this filter.

### End-to-end measurement

| Query | 0.7.6 | 0.7.7 | Δ |
|---|---|---|---|
| "USEF results submission Staff Services" | 2683ms | **1143ms** | -57% |
| "Education LMS architecture programs certifications" | 2801ms | **1554ms** | -45% |
| "short query" | 2494ms | **884ms** | -65% |
| "Stripe webhook handler transfer.paid Connect destination charges" | 2642ms | **1146ms** | -57% |
| "sprint current work completed findings pending" | 2685ms | **1225ms** | -54% |

**Cumulative since 0.7.4 baseline:** 11-23s → 0.9-1.6s (~10-15× faster).

### Recall quality preserved

A/B test (`spike/recall-quality.ts`) on 8 representative queries:
- **8/8 top-1 results identical**
- **avg 4.50/5 top-5 overlap** (90%)
- **avg 9.38/10 top-10 overlap** (94%)

The few reorderings happen at the bottom of top-K and swap between memories
that are all relevant — typically a re-rank, not a recall miss.

### Escape hatch

Set `AWM_DISABLE_POOL_FILTER=1` to revert to the pre-0.7.7 path. For A/B
testing or if a regression appears in production. Same recall semantics,
just slower.

### Tests

All 334 tests pass. New `spike/phase-breakdown.ts` and `spike/recall-quality.ts`
captured for future regression diagnosis.

## 0.7.6 (2026-05-08)

### Recall Latency — 11-23s → 2.5s end-to-end

**Why:** 24h telemetry showed activate() floor of 11-23s with p95 of 257s. Initial
hypothesis was vector-search cost (cosine over 17K vectors). Measurement spike
revealed the actual culprits:

1. **BM25 JOIN materialized too early.** SQLite's planner ran FTS5 MATCH, then
   joined ALL matching rows with engrams (including 1.5KB embedding blobs per
   row), then sorted by rank, then applied LIMIT. With wide OR queries on a
   17K-engram corpus, that's thousands of materializations before the LIMIT fires.
   - Pure SQL test (better-sqlite3 12.6.2, SQLite 3.51.2):
     - Original query: **3682ms** for `"USEF" OR "results" OR "submission" OR "Staff" OR "Services"`
     - CTE-prefilter rewrite: **6.5ms** (567× faster)
   - Same SQLite, same data — pure plan rewrite.
   - Equivalence verified: top-30 results identical, ranks identical.
2. **N+1 association lookups.** `getAssociationsFor` called once per candidate
   (10K+ calls per recall) accumulated 1300ms of per-call overhead.

### Fix 1: CTE-prefilter BM25

**`src/storage/sqlite.ts`** — `searchBM25WithRank` and `searchBM25WithRankMultiAgent`
now use a Common Table Expression to force FTS5 LIMIT before the engrams JOIN:

```sql
WITH top_fts AS (
  SELECT rowid, rank FROM engrams_fts WHERE engrams_fts MATCH ? ORDER BY rank LIMIT ?
)
SELECT e.*, top_fts.rank FROM top_fts
JOIN engrams e ON e.rowid = top_fts.rowid
WHERE e.agent_id = ? AND e.retracted = 0
ORDER BY top_fts.rank LIMIT ?
```

The inner LIMIT (5× outer LIMIT, min 50) over-fetches to give headroom for the
agent + retracted filter applied after the CTE.

### Fix 2: Batch association lookup

**`src/storage/sqlite.ts`** — added `getAssociationsForBatch(engramIds[])` which
chunks IDs into IN-clause queries (400 per chunk to stay under SQLite's
SQLITE_LIMIT_VARIABLE_NUMBER) and returns a Map keyed by engram id.

**`src/engine/activation.ts`** — Phase 3b scoring loop now batch-fetches
associations once per recall instead of per-candidate.

### End-to-end measurement

`activate()` benchmarked on production memory.db (17K engrams, 133K associations):

| Query | Before | After | Δ |
|---|---|---|---|
| "USEF results submission Staff Services" | ~5400ms | 2683ms | -50% |
| "Education LMS architecture programs certifications" | ~3100ms | 2801ms | -10% |
| "short query" | ~2400ms | 2494ms | flat |
| Wide-OR floor (telemetry) | 11000-23000ms | 2500-2800ms | **~5× faster** |

The remaining ~2.5s is dominated by query expansion (flan-t5-small) and the
per-candidate scoring loop over 10K candidates. Pool reduction (filter to
relevant subset before deep scoring) is a follow-up — it's a behavioral change
and needs its own evaluation.

### Tests

All 334 existing tests pass. Equivalence test verifies top-30 BM25 results are
identical between old and new queries (same IDs, same ranks).

### Investigation artifacts

`spike/` directory contains the measurement scripts used to localize the
bottleneck:
- `recall-phases.ts` — phase-instrumented activate()
- `bm25-only.ts` — better-sqlite3 vs SQL plan isolation
- `bm25-equivalence.ts` — top-K equivalence check
- `activate-e2e.ts` — end-to-end production-path timing

## 0.7.5 (2026-05-07)

### Salience Filter — Auto-Promote Verified Operational Records

**Why:** 24h telemetry review surfaced a salience filter gap: verified operational
records (batch summaries, completion reconciliations, incident triages) were
being discarded at 0.14 because they share terminology with prior session
memories — BM25 novelty couldn't distinguish "useful new operational record"
from "duplicate observation." Specific case: a 6-event USEF results submission
summary 2026-05-07 was discarded at salience 0.14 despite naming concrete event
IDs and dates that future-recall would care about. The procedural memory
written 90 seconds later (same topic, "how to" framing) scored 0.70.

### New: `detectVerifiedFinding(content)` auto-promoter

**`src/core/salience.ts`** — pattern detector parallel to `detectUserFeedback()`.

Pattern requires BOTH:
1. An action-verb header — Submitted, Finalized, Completed, Reconciled, Triaged,
   Posted, Resolved, Stamped, Pushed, Deployed, Migrated, Imported, Exported,
   Backfilled.
2. At least 2 concrete identifiers — absolute dates (YYYY-MM-DD) OR contextual
   numeric IDs (event/ticket/comp/usef/usea/class/case/order/payment + digits).

**Behavior on match:**
- Bumps `eventType` from 'observation' to 'decision' (typeBonus +0.15)
- Applies salience floor of 0.45 (active disposition)
- Tags with reasonCode `auto:verified_finding`
- Does NOT promote to canonical — operational records are verified, not source-of-truth

**Distinction vs `detectUserFeedback`:**
- User feedback (e.g., "Robert said X") → canonical, salience floor 0.7
- Verified finding (e.g., "Submitted 6 events 2026-05-07 — IDs 18969, 18971...") → working, salience floor 0.45

### Tests

**`tests/core/salience.test.ts`** — 7 new test cases covering pattern matching
(USEF batch, Freshdesk triage), pattern rejection (no verb, no IDs, empty input),
end-to-end disposition (low-novelty operational record → active not discard),
and confirms ordinary observations still discard.

23 salience tests pass; full core suite (56 tests) green.

### Known issue: recall latency

Same telemetry review found activate() floor of 11-23s (warm) with outliers
extending to 11+ minutes. Outliers correlate with multiple MCP server startups
in rapid succession (5 startups in 13s on 2026-05-08 02:10 UTC). Root cause:
SQLite WAL contention when concurrent Claude Code sessions all spawn MCP
channel-server instances and hammer memory.db simultaneously. Not addressed
in this release — needs a launcher-side fix to debounce MCP startups.

## 0.7.4 (2026-05-06)

### Channel Push — Telemetry + Role-Based Addressing + Stale Cleanup

**Why:** Production sessions reported "agents alive but not seeing each other for work."
Cyber-investigation revealed three concrete failures:
1. Channel push delivery had no observability — no way to measure failure rates.
2. Workers can't notify the coordinator after a coordinator restart because the
   coordinator's UUID changes (cleanSlate marks all agents dead, fresh agentId
   on next checkin) — workers had no way to address "the coordinator" abstractly.
3. `cleanupStale` existed but was only invoked manually; zombie agents
   accumulated between coordinator sessions until /stale/cleanup was hit.

### New: `GET /telemetry/channels` + Prometheus counters

**`src/coordination/routes.ts`** — process-scoped counters around channel push:

| Counter | What it tracks |
|---|---|
| `attempts` | Every call to `deliverToChannel` |
| `delivered` | Fetch returned 2xx |
| `failed_http` | Fetch returned non-2xx (worker reachable, rejected) |
| `failed_unreachable` | Fetch threw (timeout, ECONNREFUSED) — session marked disconnected |
| `no_session` | Push intent existed but no connected session for that agent |
| `fallback_mailbox` | Live delivery failed, message queued to coord_mailbox |
| `session_disconnects` | Sessions marked 'disconnected' after delivery failure |

JSON endpoint `GET /telemetry/channels` returns counters + `delivery_rate` + per-agent
`push_count`/`last_push_at`/`status`. Prometheus scrape `GET /metrics` exposes:
`coord_channel_push_attempts_total`, `..._delivered_total`,
`..._failed_total{reason="http|unreachable"}`, `..._no_session_total`,
`..._fallback_mailbox_total`, `..._session_disconnects_total`.

Counters reset on coordinator restart (process-scoped) — intended for short-window
observability. Persistent counters require a `coord_metrics` table, deferred until
we know which series are worth keeping.

### New: Role-based addressing on `POST /channel/push`

**`src/coordination/schemas.ts` + `src/coordination/routes.ts`** — `channelPushSchema`
now accepts either `{agentId, message}` (existing) OR `{role, workspace, message}`
(new). Server resolves role+workspace via:

```sql
SELECT id FROM coord_agents
WHERE role = ? AND workspace = ? AND status != 'dead'
ORDER BY last_seen DESC LIMIT 1
```

This lets workers notify the coordinator without hardcoding its UUID. Use case:
worker pushes `COMPLETED <assignment_id>: result` to `role:"coordinator"` after
finishing a task — coordinator wakes immediately and chains the next assignment.

Returns 404 with descriptive error if no alive agent matches role+workspace:
```
{"error":"No alive agent found for role='coordinator' workspace='WORK'"}
```

Returns 400 (Zod) if neither `agentId` nor `role+workspace` provided.

### New: `cleanupStale` runs on a 5-minute schedule

**`src/coordination/index.ts`** — `cleanupStale(db, 600)` now fires every
5 minutes via setInterval. 600s threshold is forgiving for long edits (workers
should pulse every 60s during active work; 10 min silence means genuinely dead).
Logs `[stale-cleanup] auto-cleaned N stale agent(s), M resource(s) released`
when cleanup happens.

Without this, only an explicit `POST /stale/cleanup?seconds=N` call (made by the
coordinator agent on startup) ever fires cleanupStale, leaving zombie agents
accumulating between coordinator sessions.

### New: `user_feedback` salience event type + auto-detect

**`src/core/salience.ts`** — direct user-stated content was getting
discarded by the BM25 novelty floor when it shared terminology with prior
memories ("LMS", "ECP", project terms). A pivotal user UX decision was lost
this way.

**Fix** — two-part:

1. New `SalienceEventType` value `'user_feedback'` with bonus 0.3 (highest of
   any event type — outranks decision/causal/friction).

2. Auto-detect at the top of `evaluateSalience`:
   ```typescript
   const USER_FEEDBACK_PATTERN =
     /^(Robert|Katherine|Catherine|Nancy|Brandy|Brandi|Hannah|Marilyn|Kaylee|
        Pete|Abby|Tom|Wendy|Sita|Nick|Rob|Joan|Jennifer|Cindy|Jason|Alex|Molly)
       \s+(said|verbatim|feedback|asked|wants|prefers|requested|directed|
            decided|confirmed|clarified|chose|specified|explained)\b/i;
   ```
   When content matches, eventType is forced to `'user_feedback'` and
   memoryClass to `'canonical'` (which provides salience floor 0.7).

Reason code `auto:user_feedback` surfaces when the auto-promote fires.

Pattern is intentionally conservative — anchored to start of content, requires
both name and a feedback verb, word boundary on the verb. "Roberta said good
morning" doesn't match (different name); "...as Robert said earlier..." doesn't
match (not at start).

Tunable: extend the staff name list as new staff join.

## 0.7.3 (2026-05-05)

### Salience Filter — Production Tuning

**Bug:** In a populated DB (>10K engrams), the novelty calculation pinned at the
0.10 floor for almost every write. Root cause was the linear curve
`novelty = max(0.10, 1 - topScore)` combined with BM25's `|rank|/(1+|rank|)`
normalization, which puts even loosely-related matches at topScore ≥ 0.9.
Result: most worker writes scored salience ~0.17 (below the 0.4 active threshold,
above the 0.2 staging threshold), bunched 86% of all engrams at salience 0.5
across the database, and made the salience signal effectively dead.

**Fix** (`src/core/salience.ts`):
- Quadratic dampening on the novelty curve: `novelty = max(0.05, 1 - topScore²)`.
  Mid-range matches now produce mid-range novelty instead of collapsing to floor.
- Concept-match penalty reduced from 0.4 to 0.3 and **scoped to last 30 days**.
  Re-using a concept name for a different topic months later is no longer punished.
- Floor lowered from 0.10 → 0.05 so true duplicates can clearly score below the
  staging threshold (0.2) and discriminate.
- Same fix applied to `computeNoveltyWithMatch` for consistency.

Curve comparison (topScore → new novelty):
- 0.30 → 0.91 (different topic — strong signal)
- 0.60 → 0.64 (loosely related — partial credit)
- 0.80 → 0.36 (related but distinct)
- 0.95 → 0.10 (near-duplicate — still suppressed)

### Maintenance Scripts (new)

- **`scripts/prune-backups.cjs`** — keeps all backups from last 24h plus the most
  recent N older snapshots (configurable via `AWM_BACKUP_KEEP`, default 6).
  Manual snapshots (`memory-pre-*`, `memory-safety-*`) are preserved for human
  curation. Supports `--dry-run`. Run hourly via cron / Task Scheduler.
- **`scripts/evict-stale.cjs`** — drops working-class engrams that meet ALL of:
  salience < 0.30, access_count < 2, last_accessed older than 90 days, not the
  head of a supersession chain, agent not in protected list (default
  `claude-code`). Uses cascading delete: associations first, then engrams, then
  FTS rebuild. Supports `--dry-run`. Run weekly or monthly.
- **`scripts/cleanup-2026-05-05.cjs`** — one-shot pruner used to reset the prod
  DB on 2026-05-05 (38,446 engrams + 197,255 associations removed; 424 → 122 MB
  after `VACUUM INTO`). Kept as a reference template for future bulk cleanups.

### Tests

- **6 new regression tests** for the novelty curve in `tests/core/salience.test.ts`
  (`Novelty curve (production-tuned)`) covering: empty DB, near-dupe suppression,
  mid-range novelty preservation, recent vs old concept-match penalty.
- All 321 existing tests still pass.

### Operational notes

- Old backups deleted (kept latest 1) — freed ~2 GB.
- `lme_*` LongMemEval and `bench_*` benchmark agent leftovers were pruned along
  with low-salience non-claude-code memories. Going forward, evals should write
  to a separate test DB to avoid polluting prod.
- The salience filter fix takes effect after `npm run build && restart`.

## 0.7.1 (2026-04-13)

### Agent-Provided Metadata Tags
- **`memory_write` accepts structured metadata** — `project`, `topic`, `source`, `confidence_level`, `session_id`, `intent` parameters on both MCP and HTTP API.
- **Stored as prefixed searchable tags** — `proj=EquiHub`, `topic=database-migration`, `sid=abc123`, `src=debugging`, `conf=verified`, `intent=decision`. Indexed in FTS5 for BM25 recall boost.
- **Session ID tags** proven to improve recall 3x on LongMemEval (20% → 50-62%) by enabling AWM's entity-bridge boost to associate memories from the same conversation.
- **Batch write supports sessionId** at batch level or per-memory.

### Dual Synthesis (Consolidation Phase 2.5)
- **Session synthesis (Type A)** — groups memories by shared metadata tags (`sid=`, `proj=`, `topic=`), creates keyword-extracted summaries. Helps perfect recall by providing topical anchors.
- **Pattern synthesis (Type B)** — uses vector-similarity clusters that span multiple sessions/projects. Discovers cross-domain patterns for novel recall. Lower confidence (0.4) — these are speculative connections.
- Synthesis memories tagged `synth=true` + `synth-type=session|pattern`. Linked to sources via causal/bridge edges.
- Recursive synthesis prevention — existing syntheses excluded from clustering.
- Capped at 5 syntheses per consolidation cycle.

### Bulk Write & Supersession
- **`POST /memory/write-batch`** — batch ingestion with synchronous embedding and inline supersession.
- **`POST /memory/supersede`** — HTTP endpoint for marking outdated memories (was MCP-only).
- **Superseded engrams filtered from BM25 and retrieval** — `superseded_by IS NULL` on search queries.

### Retrieval Improvements
- **BM25 hyphen preservation** — entity names like "Salem-Keizer" no longer stripped of hyphens.
- **`bm25Only` mode** on ActivationQuery — skip embedding for fast text-only retrieval in bulk scenarios.
- **Auto-tagger module** created (`core/auto-tagger.ts`) with 13 categories + entity extraction. Disabled by default — generic tags dilute BM25 signal. Preserved for future use with smarter context models.

### Benchmarks
- **LongMemEval baseline established** — 40-50% with gpt-4o-mini (session tags + synthesis). Adapter at `LongMemEval/awm_benchmark.py`.
- **MemoryAgentBench CR** — 21% exact match on FactConsolidation. Adapter built.
- **Internal eval maintained** — 4/4 suites pass (Recall@5=0.800, Associative=1.000, Redundancy=0.966, Temporal=0.932).
- **Stress test improved** — 96.2% (up from 94.2%), catastrophic forgetting 100% (was 80%).

## 0.7.0 (2026-04-12)

### Workspace-Scoped Recall
- **`workspace` parameter on `memory_recall`** — search across all agents in a workspace for hive memory sharing. Omit for agent-scoped recall (standalone mode). Set `AWM_WORKSPACE` env var for automatic workspace scoping on all recalls.
- **Workspace-aware BM25 and retrieval** — `searchBM25WithRankMultiAgent()` and `getEngramsByAgents()` for multi-agent corpus search.
- **`getWorkspaceAgentIds()`** — resolves all live agents in a workspace via coordination tables. Falls back to single-agent if coordination is disabled.
- Also added to HTTP API (`POST /memory/activate`) and internal `memory_restore` / `memory_task_begin` recalls.

### Validation-Gated Hebbian Learning (Kairos-Inspired)
- **Edges no longer strengthen on co-retrieval alone.** Co-activated pairs are held in a `ValidationGatedBuffer` until `memory_feedback` is called.
- **Positive feedback → strengthen** associations between co-retrieved memories (signal=1.0).
- **Negative feedback → slight weakening** (signal=-0.3).
- **No feedback within 60 seconds → discard** (neutral — no strengthening or weakening).
- This structurally prevents hub toxicity from noisy co-retrieval (e.g., "Task completed" memories that co-activate with everything but add no value).
- `memory_feedback` response now reports how many associations were strengthened/weakened.

### Multi-Graph Traversal (MAGMA-Inspired)
- **Graph walk decomposed into four orthogonal sub-graphs** instead of one beam search over all edge types:
  - **Semantic** (connection + hebbian edges, weight 0.40) — standard weight-based walk
  - **Temporal** (temporal edges, weight 0.20) — recency-weighted connections
  - **Causal** (causal edges, weight 0.25) — 2x boost (high-value reasoning chains)
  - **Entity** (bridge edges, weight 0.15) — cross-topic entity connections
- Each sub-graph runs an independent beam search with proportional beam width.
- Boosts are **fused** across sub-graphs and capped at 0.25 total per engram.
- Inspired by MAGMA (Jiang et al., Jan 2026) which demonstrated 45.5% accuracy gains from multi-graph decomposition.

### Power-Law Edge Decay (DASH Model)
- **Replaced exponential decay** (`weight × 0.5^(t/halfLife)`) with **power-law decay** (`weight × (1 + t/scale)^(-0.8)`).
- Power law retains associations longer: at 30 days, retains ~32% vs exponential's ~6%. At 90 days: ~20% vs ~0.02%.
- Matches empirical forgetting research (Averell & Heathcote, 2011) and prevents premature loss of valuable old associations.

## 0.6.1 (2026-04-12)

### Memory Integrity
- **Embedding version tracking** — New `embedding_model` column on engrams table. Every embedding now records which model generated it, preventing silent drift when the embedding model is changed. `updateEmbedding()` accepts optional `modelId` parameter.
- **Batch embedding backfill** — Consolidation Phase 1 now uses `embedBatch()` (batch size 32) instead of single-item loop. 10x faster for large backfill operations. Logs progress: "Backfilled N/M embeddings (model: X)".
- **`getModelId()` export** — New function in `core/embeddings.ts` returns the current embedding model ID for version tracking.
- **Deeper retraction propagation** — `propagateConfidenceReduction` now traverses depth 2 (was 1) with 50% penalty decay per hop. Capped at 20 total affected nodes to prevent graph-wide cascades. Uses `visited` set for cycle safety.

### Retrieval Reliability
- **Query expansion timeout** — 5-second timeout on flan-t5-small expansion model. Falls back to original query on timeout. Timer properly cleaned up on the happy path.
- **Reranker timeout** — 10-second timeout on ms-marco cross-encoder reranker. Falls back to composite scores on timeout. Timer properly cleaned up.

### Coordination
- **Channel push delivery** — POST /assign now delivers assignments directly to worker channel HTTP endpoints (not just recording in DB). Falls back to mailbox queue if live delivery fails.
- **Mailbox queue** — Persistent message queue for workers that survive disconnects. Delivered on next /next poll. Messages queued when live push fails.
- **Channel auto-registration** — `channelUrl` parameter on /checkin and /next auto-registers channel sessions.
- **Cross-UUID assignment migration** — /next and GET /assignment resolve assignments across alternate UUIDs for the same agent name.
- **Channel liveness probe** — Periodic 60s health check marks unreachable channel sessions as disconnected. Manual POST /channel/probe endpoint.
- **POST /channel/push** — Now tries live delivery first, falls back to mailbox. Returns `{ delivered, queued }` status.
- **RESUME clears global commands** — RESUME for a workspace now also clears global (workspace=NULL) commands that would otherwise persist forever.
- **Stale threshold** — Agent alive threshold increased from 120s to 300s to accommodate longer task execution.

### Added
- **POST /decisions** — Explicit decision creation endpoint (previously only via memory_write hook).
- **POST /reassign** — Move assignments between workers or return to pending.
- **GET /assignments** — Paginated listing with status/workspace/agent_id filters and total count.
- **DELETE /command/:id** — Clear individual commands by ID.
- **GET /metrics** — Prometheus exposition format metrics (agents, assignments, locks, findings, events, uptime).
- **GET /timeline** — Unified activity feed combining events and decisions.
- **GET /agent/:id** — Individual agent details with active assignment and locks.
- **DELETE /agent/:id** — Kill an agent and fail its assignments.
- **GET /health/deep** — DB integrity and agent health check.
- **PATCH /finding/:id** — Update finding status/severity/suggestion.
- **Context field** — `context` TEXT column on `coord_assignments` for structured task references (files, decisions, acceptance criteria).
- **Engram bridge** — POST /assign with valid context JSON auto-creates canonical engrams for cross-agent recall.
- **Request logging** — All requests logged with method, URL, status code, and response time. Noisy polling endpoints suppressed at 2xx.
- **Rate limiting** — 60 requests/minute per agent (sliding window). /health exempt.
- **Workspace isolation** — GET /decisions now filters by workspace.
- **API docs** — `docs/coordination-api.md` with all 38 endpoints.
- **Tests** — context-bridge (4), concurrency (3), assignments (11), error-handling (18), reassign/command tests.

### Fixed
- **started_at on direct assign** — POST /assign now sets `started_at` when agentId is provided, fixing avg_completion_seconds.
- **Stats null handling** — COALESCE on decisions.last_hour, Math.round on avg_completion_seconds.
- **Multi-assign guard** — POST /assign rejects if agent already has active assignment (409).
- **cleanSlate order** — Fixed initialization ordering in coordination startup.
- **Unbounded queries** — LIMIT 200 added to GET /status, /workers, /locks.
- **Assignment list status enum** — Expanded to include `pending` and `assigned` (was missing from query schema).
- **Legacy test file** — Removed empty coordination.test.ts that caused vitest "no suite found" failure.

### Security
- **Rate limiting** — Per-agent 60 req/min sliding window prevents runaway polling.
- **Query limits** — All list endpoints capped at LIMIT 200.
- **Assignment status validation** — State transition validation on PATCH (e.g., cannot go from completed to in_progress).

## 0.6.0 (2026-03-25)

### New Features
- **Memory taxonomy** — `episodic` | `semantic` | `procedural` | `unclassified` classification on all engrams. Auto-classified on write based on content heuristics. Optional `memory_type` filter on `memory_recall`.
- **Query-adaptive retrieval** — `targeted` | `exploratory` | `balanced` | `auto` pipeline modes. Targeted queries boost BM25 and narrow beam search; exploratory queries boost vector signals and widen graph walk.
- **Decision propagation** — `coord_decisions` table + `GET /decisions` endpoint. When `decision_made=true` on `memory_write`, automatically broadcasts to coordination layer for cross-agent discovery. `memory_restore` shows peer decisions from last 30 minutes.
- **Completion verification gates** — Workers must provide a result summary (min 20 chars) containing an action word (commit, build, test, verified, etc.) or commit SHA when marking assignments completed. Optional `commit_sha` field stored on assignment. `GET /assignment/:id` endpoint for verification.
- **Task priority & dependencies** — `priority` (0-10) and `blocked_by` fields on `coord_assignments`. Higher priority tasks dispatched first.
- **Eval harness** — `npm run eval` runs 4 benchmark suites: Retrieval (Recall@5), Associative (multi-hop success@10), Redundancy (dedup F1), Temporal (Spearman correlation). Includes ablation mode (`--no-graph-walk`, `--bm25-only`, etc.).

### Fixes
- **Engram ID in write response** — `memory_write` now returns the engram ID (`ID: <uuid>`) so downstream tools (feedback, retract, supersede) can reference the written memory. Fixes MCP smoke test failures.
- **Retrieval pipeline tuning** — Softened z-score gate (1.0 → 0.5) for homogeneous corpora. Blended BM25+vector scoring replaces max(). Rocchio feedback uses consistent gate.
- **Consolidation threshold** — Lowered redundancy cosine threshold from 0.85 to 0.75 to catch MiniLM paraphrases (which score 0.75-0.88). Dedup F1: 0.078 → 0.966.

### Improvements
- **Worker registration dedup** — Checkin and `/next` reuse dead agent UUIDs instead of creating new ones.
- **Consolidation recall fix** — Redundancy pruning now transfers associations and merges tags from pruned memory to survivor. Post-consolidation retrieval improves by 30% (0.650 → 0.950).
- **SQLite DB hardening** — `busy_timeout=5000`, `synchronous=NORMAL` pragmas. Integrity check on startup with auto-restore from backups. Hot backup every 10 min (keeps last 6). WAL checkpoint on shutdown.
- **Dead agent cleanup** — `purgeDeadAgents()` removes agents dead >24h. Runs on the heartbeat prune interval.
- **Confidence boost on retrieval** — Frequently accessed memories gain confidence over time.

### Infrastructure
- **Docker Compose** updated to run AWM on port 8400 with `AWM_COORDINATION=true` (replaces legacy coordinator on 8410).
- **Architecture evaluation** — Comprehensive competitive analysis at `docs/architecture-evaluation.md`.

## 0.5.7 (2026-03-25)

- **`POST /next` endpoint** — combined checkin + command check + assignment poll in one call. Agents identify by `(name, workspace)` instead of tracking UUIDs. Eliminates the most common agent polling failure (forgetting `agentId` across tool calls).
- **Name+workspace fallback on `GET /assignment`** — when `agentId` query param is missing, accepts `?name=X&workspace=Y` and resolves the agent internally. Backward-compatible with existing UUID-based polling.
- **`nextSchema`** added to coordination schemas.

## 0.5.2 (2026-03-20)

- **Fix: Multi-port hook fallback** — `awm setup --global` now installs PreCompact and SessionEnd hooks that try the primary port then fall back to the alternate port. Fixes silent checkpoint failures when using separate memory pools (work on 8401, personal on 8402) with global hooks.
- **Agent ID fallback** — MCP server checks `WORKER_NAME` env var as fallback for `AWM_AGENT_ID`, improving multi-agent hive compatibility.

## 0.5.1 (2026-03-18)

- **Fix: Task-end hub toxicity** — `memory_task_end` no longer falls back to generic "Task completed" concept. Unknown/auto-checkpoint tasks now use the first 60 chars of the summary as concept. Salience floor (0.7) only applies to named tasks, not unknown ones.
- **Fix: Novelty penalty for duplicate concepts** — `computeNovelty` now detects exact concept string matches in existing memories and applies a 0.4 novelty penalty. Prevents hub formation from repeated identical concepts.
- **Fix: Relative edge protection in consolidation** — Phase 6 forgetting now uses 25th-percentile edge count as protection threshold instead of absolute 3. With dense graphs (avg 12 edges/node), the old absolute threshold protected everything.
- **Cycle-based archiving** — Memories with 0 accesses after 5 consolidation cycles are archived regardless of age. Tracks `consolidation_cycle_count` in `conscious_state` table. Handles young/small pools where time-based thresholds are too generous.
- **DB migration** — Auto-adds `consolidation_cycle_count` column to existing databases on startup.
- **Agent ID fallback** — MCP server now checks `WORKER_NAME` env var as fallback for `AWM_AGENT_ID`.
- New docs: `claude-code-setup.md` (standalone setup guide), `telemetry-recommendations.md`

## 0.5.0 (2026-03-12)

- **Supersession mechanism** — replace outdated memories without deleting them. New `memory_supersede` MCP tool, `supersedes` param on `memory_write` and `memory_task_end`, bidirectional `superseded_by`/`supersedes` columns on engrams. Superseded memories are down-ranked 85% in recall but remain searchable for history.
- **Memory classes** — `canonical` | `working` | `ephemeral`. Canonical memories bypass staging (minimum salience 0.7, always active). Ephemeral memories tagged for faster decay. New `memory_class` param on `memory_write`.
- **Enhanced task_end hygiene** — `memory_task_end` accepts optional `supersedes[]` to auto-mark old memories as superseded during task completion.
- **Stable CI config** — `vitest.config.ts` with `pool: 'forks'` and `maxWorkers: 1` to prevent ONNX/thread crashes on Windows.
- **Supersession tests** — 9 new tests covering down-ranking, bidirectional links, memory class behavior, and storage persistence.
- Total MCP tools: 12 (was 11)

## 0.4.3 (2026-03-11)

- **Fix:** Novelty scoring thresholds now match 0..1 normalized BM25 scores (was comparing against unreachable 25/15/8/3)
- **Fix:** Embedding deserialization respects Node Buffer byteOffset/byteLength (prevents silent similarity corruption)
- **Fix:** Homeostasis phase normalizes outgoing edges only, tracks processed edges to prevent double-scaling
- **Fix:** `/memory/write` validates required fields, returns 400 instead of 500 on malformed requests
- SPDX license headers on all source files
- Added docs: architecture, cognitive model, benchmarks
- Added examples: Claude Code configs, task ledger pattern
- Community files: NOTICE, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY, CHANGELOG

## 0.4.2 (2026-03-11)

- Restructured README — quick start first, tighter claims, before/after example
- Memory invocation strategy with specific trigger policies
- Compact tool responses (single-line, less visual noise)
- `/stats` endpoint on hook sidecar (daily activity counts)
- 15-minute silent auto-checkpoint timer in sidecar
- Stop hook now nudges recall and task switching
- Faster SessionEnd hook timeout (2s) to avoid cancellation
- CLI setup now installs all 3 hooks (Stop, PreCompact, SessionEnd)
- License changed from MIT to Apache 2.0

## 0.4.1 (2026-03-11)

- Compact tool responses
- `/stats` endpoint
- Recall nudge in Stop hook

## 0.4.0 (2026-03-10)

- Hook sidecar — lightweight HTTP server for Claude Code hooks
- Novelty-based salience scoring (BM25 duplicate check before write)
- Activity logging (`data/awm.log`)
- Task bracket tools (`memory_task_begin`, `memory_task_end`)
- `memory_recall` accepts `query` parameter (alias for `context`)
- Consolidation on graceful exit (SessionEnd hook)
- Consolidation fallback on restore (if graceful exit missed)
- Incognito mode (`AWM_INCOGNITO=1` — registers zero tools)
- Memory pool isolation (per-folder `AWM_AGENT_ID`)
- CLI installs hooks in `~/.claude/settings.json`

## 0.3.2 (2026-03-09)

- Global setup writes `~/.claude/CLAUDE.md` with AWM workflow instructions

## 0.3.1 (2026-03-09)

- `--global` flag for CLI setup

## 0.3.0 (2026-03-08)

- Checkpointing system (save/restore execution state)
- Consolidation scheduler (idle/volume/time/adaptive triggers)
- CLI onboarding (`awm setup`)
- HTTP auth (`AWM_API_KEY`)
- Task management tools (add, update, list, next)
- 11 MCP tools
- 8 eval suites
