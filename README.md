# AgentWorkingMemory (AWM)

**Your AI agent forgets. AWM gives it a memory that finds the right fact, knows which version
is current, and says when it doesn't know. It runs entirely on your machine, and one command
teaches it a whole project.**

Every session with an AI assistant starts blank, and every long one decays: the context window
fills, compaction summarises the detail away, and by the time you come back to a job its facts
are gone. So the agent re-derives everything. It reads files again, re-runs searches and asks you
again, and on a large project it confidently rebuilds something that was already decided
against. That is where your time and your tokens go.

AWM fixes that at the source. The agent's context is **drawn fresh from memory at every turn**:
a recall primed on each prompt and after every compaction, which returns the two or three
memories that matter and **nothing** when nothing fits. On a real 30,000-memory work store it
puts the right memory first for **96%** of topic questions and **95%** of identifier lookups. A
corrected fact replaces the old one instead of competing with it. And with **`/awm-learn`** the
agent reads an entire repo, manuscript or docs folder into memory, so recall is useful on day
one, not day ten. One local process, one SQLite file, no cloud, no API keys, no telemetry, and
every number above is published with how to check it.

## Why use it

| | | Evidence |
|---|---|---|
| **One thread, any number of topics** | Context comes from memory each turn, so a single long-running agent can switch topics, lose detail to compaction, and get it back | Early: in a measured multi-task run, compaction **+ AWM** was fully right **4 of 5** times — above the full-history ceiling (3/5) and every memory-less arm. AWM's own share is not yet isolated; [what would settle it](docs/claims.md) |
| **Knows what's current** | A corrected fact supersedes the old one, and recall serves the new version — the old one surfaces only with a warning | Measured: plain keyword search over a raw store returns a **superseded** memory first **8–15%** of the time; AWM's lifecycle is why it doesn't |
| **Knows what it doesn't know** | A gate calibrated on the store itself withholds answers it doesn't have, and flags the ones it isn't sure of | Measured, one store: withholds **50 of 73** never-stored facts and **1 of 718** correct answers on keyword-shaped questions; on natural-language questions it withholds **3 of 103** correct answers once memories carry questions, but still answers most questions whose fact was deleted (opt-in, [details](docs/abstention.md)) |
| **Learns a project in one command** | `/awm-learn` reads a repo or folder into memory, map first, then every part, and resumes where it stopped. Refresh re-learns only what changed | One run, measured: a 374-file production API learned by 5 agents in **about 10 minutes**, **344 memories**, **17 of 20** newcomer questions answered correctly in the top 3. Re-learned from scratch with the 0.22.3 skill: **22 of 30** fresh questions answered against 20, with the right answer first 19 times against 15, within judge noise. Its token estimate now runs 1.37× low, not 2.5× ([details](docs/awm-learn.md)) |
| **Selective, not a sponge** | It keeps what is worth keeping and returns the two or three memories that matter, not the top-K of everything | By design; the salience filter and its audit are in [`docs/cognitive-model.md`](docs/cognitive-model.md) |
| **Less digging, fewer tokens** | The agent recalls where the answer is instead of searching for it again | One controlled test, four real support tickets with and without AWM: **half the lookups** (49 vs 100), **26% fewer output tokens**, and **2×** the facts the answer needed — n = 4, directional ([claims §5](docs/claims.md)) |
| **Costs the same at any scale** | A scoped recall costs about the same whether the store holds a hundred memories or thirty thousand | Measured as flat; the size is disputed — published as ~630 tokens, the harness measures ~1,510. Either way against ~1.3M to carry the store ([claims §3](docs/claims.md)) |
| **Lets a cheap model punch up** | A small model with the right memory beats a frontier model without it on domain work | One experiment: **14/15 vs 7/15** on a 15-task workload, at ~1/40th the cost — n = 15, not reproducible ([claims §4](docs/claims.md)) |
| **Keeps secrets out — or keeps them safely** | Credentials are masked before anything is stored; with the vault on, AWM *keeps* them sealed and can use one in a command without ever saying it | Measured: 0 of 40 sealed values left anywhere in a migrated real store ([redaction](docs/redaction.md), [vault](docs/vault.md)) |
| **Yours, on your machine** | No cloud, no account, no API keys, no telemetry | One process, one SQLite file |

```bash
npm install -g agent-working-memory && awm setup --global
```

Restart Claude Code. 22 tools appear. No cloud, no API keys, nothing leaves your machine.

<p align="center">
  <a href="https://github.com/CompleteIdeas/agent-working-memory/blob/master/docs/for-decision-makers.md"><b>Deciding whether to adopt it? →</b></a> &nbsp;·&nbsp;
  <a href="https://github.com/CompleteIdeas/agent-working-memory/blob/master/docs/walkthrough.md"><b>Want the mechanism walked through? →</b></a> &nbsp;·&nbsp;
  <a href="https://completeideas.github.io/agent-working-memory/"><b>Docs site →</b></a> &nbsp;·&nbsp;
  <a href="https://github.com/CompleteIdeas/agent-working-memory/blob/master/llms.txt"><b>Are you an LLM? Read llms.txt →</b></a>
</p>

---

## What it does, measured

Measured against a frozen copy of a **real work store — 29,853 engrams, 11,262 of them
retrievable**, which is the honest denominator for a retrieval score. Not synthetic data, and
not a corpus we can publish: it is a real store with real colleagues and real decisions in it,
so it is gitignored and so is everything derived from it.

What you *can* run: **`npm run bench:public:build && npm run bench:public`** scores the same runner through the same
ground-truth derivation against a synthetic corpus you rebuild yourself. It verifies the method,
not the figures — a synthetic corpus scores lower. Current numbers, stamped with the commit that
produced them, are in [`docs/benchmarks-current.md`](docs/benchmarks-current.md); every claim
below, what produced it, and **who can reproduce it** is in [`docs/claims.md`](docs/claims.md),
including the ones we think are weakest.

| | |
|---|---|
| **Finds the right memory** | In the top five for **98.7%** of identifier queries and **98.7%** of topic queries — and **first** for **95.0%** and **96.2%**. A recall returns three by default, so the top-five figure is what the agent gets; the first-result figure is what the ranker is held to. **Baselines on the same questions:** plain keyword search (BM25) puts the right memory first for 95.7% / 91.6% — ahead of AWM on identifier lookups, behind it on topic questions. These fixtures are keyword-friendly by construction. **On natural-language questions** (194, phrased the way a person asks) AWM puts the right memory first for **48.5%**, ahead of fused BM25 + vector search (45.4%) and plain BM25 (42.8%) on the same questions — and **53.1%** once memories carry the questions they answer (new in 0.22). Over the raw store, with superseded and retracted memories still in it, BM25 falls to 87.7% / 79.8% on the keyword fixtures and returns an outdated memory first 8–15% of the time; AWM's lifecycle is what it adds there |
| **Stays silent when it should** | With the opt-in calibrated gate (`AWM_ABSTAIN_GATE=calibrated`), withholds **50 of 73** questions about facts never stored, while withholding **1 of 718** correct answers to keyword-shaped questions. Natural-language questions get their own model once a quarter of the store's memories carry questions: it withholds **3 of 103** correct natural answers (was 21 of 88 in 0.21), at the price of answering 88 of 97 natural questions whose fact was deleted. The gate learns its noise floor from the store itself; [how it works and what it costs](docs/abstention.md). Off (the default), AWM answers almost every question with its nearest match. |
| **Costs the same at any scale** | Scoped recall stays flat as the store grows — published as **~630 tokens**, measured by the harness at ~1,510 ([claims §3](docs/claims.md) explains the gap). Carrying the store instead: ~1.3M tokens |
| **Keeps secrets out** | On by default: credentials are masked before store, index, embedding or log. A read-only scan of the real store found them in ~70 memories written before this existed — exactly what it now stops. With the opt-in vault, a migration of a copy of that store sealed 40 distinct values and left **0** anywhere in the file, with recall unchanged (same first result for 8 of 8 test questions) |
| **Lets a cheap model punch up** | Small model + AWM beat a frontier model on a 15-task domain workload: **14/15 vs 7/15**, at ~1/40th the cost |

Two independently built fixtures agree within a point. A warm recall takes under half a second
on the 30k-memory store (p50 287–304 ms, [benchmarks](docs/benchmarks-current.md)); smaller stores
are faster. Those figures are for memories written the way
[`docs/writing-memories.md`](docs/writing-memories.md) says to — the rules hold for any model
that writes to the store, and the write is where recall quality is decided.

<details>
<summary>Two more, from real work rather than fixtures</summary>

**Halves the digging, and spends fewer tokens doing it.** Same agent, same model, same tools,
four real support tickets, with and without memory:

| | with AWM | without | |
|---|---|---|---|
| File and database lookups | 49 | 100 | −51% |
| Database queries | 47 | 79 | −41% |
| Output tokens | 73.7k | 99.0k | −26% |
| Facts the real answer needed, found (of 28, listed before the run) | 16 | 7 | 57% vs 25% |

On one ticket the memoryless arm exhausted its budget and answered nothing. Leaving that ticket
out, memory still meant 40% fewer lookups, 20% fewer database queries, 16% fewer output tokens
and 22 points more of the facts found. Four tickets is a small sample — directional, not a rate
([claims §5](docs/claims.md)).

**Holds decisions for months.** On a six-month application project, recorded decisions were
recalled a median of 30 days after being written — some after 167. 41% of the technical
identifiers the agent used had entered the conversation *only* through a recall.
</details>

---

## Is this for you?

The honest version, because the overhead is real and it does not pay back for everyone.

| If you are… | What you actually get | It pays back when |
|---|---|---|
| **Running one long agent thread across many topics** | Context re-drawn from memory each turn, so switching jobs and compaction cost little and the agent comes back to where it was | Your sessions run for hours or days and cover more than one project |
| **A solo developer on one long-lived project** | The agent stops re-asking what you already told it, and stops re-proposing approaches you rejected | The project outgrows the context window — roughly, when you start saying "I have explained this before" |
| **A team sharing conventions** | One pool where a decision written by anyone is recalled by everyone, with corrections superseding rather than accumulating | More than one person is steering agents at the same codebase |
| **Running support or operations agents** | Ticket-scoped recall by real identifiers, so the second agent to touch a ticket knows what the first one did | Work arrives as a queue that several sessions or people share |
| **Building multi-agent pipelines** | A shared substrate with per-agent scoping, so specialists cooperate without sharing one context window | You have specialised agents that need the same facts |
| **Cost-constrained** | A small local model with good recall beats a frontier model without it on domain work | Your workload is narrow and repetitive rather than novel each time |
| **Somewhere cloud memory is not allowed** | One SQLite file on the machine. No account, no telemetry, no egress | Compliance makes hosted memory a non-starter |

**Skip it if:** your tasks are short and one-off with nothing worth reusing; you want a hosted
service someone else operates; you need memory synced across machines out of the box; or you were
hoping to replace your code, tickets and docs as the source of truth. AWM is a fast path back to
what was already decided — recall first, verify against the source when it matters, supersede when
reality differs.

It is also **not** a chatbot, a generic vector database, or a RAG pipeline over your files.

---

## Get started

```bash
npm install -g agent-working-memory
awm setup --global          # MCP config, CLAUDE.md guidance, hooks
```

Or install it as a Claude Code plugin instead, which wires the same things without a setup
step. The npm package carries the plugin, so this needs no GitHub access:

```bash
awm plugin                  # prints the two lines to paste, with the path on your machine
```

Both share one store at `~/.awm/memory.db`, so it is a preference, not a fork — the
trade-offs are in [`docs/plugin.md`](docs/plugin.md). Install the npm package either way.

Requires **Node.js 22+**. Restart Claude Code.

**What to expect.** The first conversation takes minutes rather than seconds while the ONNX
models download — **~175 MB** once, into a local cache (134 MB embedder + 23 MB keyword reranker + 17 MB
natural-language reranker; nothing is bundled in the package, and the 377 MB query expander downloads only if you turn expansion on). After that the agent has 22 memory tools, and the hooks save state on compaction
and session end without you doing anything. For the first day or two recall will be thin — it only
knows what has been written. That is the normal shape of it, not a fault.

**Starting on an existing project?** Ask the agent to learn it: type `/awm-learn` in Claude Code.
It prices the run, asks what to leave out, and reads the project into memory; run it again later to
refresh what changed ([how it works](docs/awm-learn.md)). Or warm-start the store from its docs
without an agent:

```bash
awm onboard ./docs --repo . --project <name>    # review the pack, then
awm import <pack> --db <path> --dedupe
```

**The three retrieval improvements are on by default** (code defaults since 0.18): the
cross-encoder re-orders the shortlist; its 400-character window is placed on the densest
query-term region rather than the prefix (**25% → 87.5%** on long memories when it shipped;
**77.1%** with today's final order, [why](docs/claims.md)); and tags are fed into the rerank
passage (**+7.4pp**). `AWM_RERANK2=0`, `AWM_RERANK_WINDOW=prefix` and `AWM_RERANK_TAGS=0` turn
them off for experiments. `memory_whoami` prints the active fingerprint.

**Check it worked:** `awm doctor claude-code` reports the live sidecars, which agent each serves,
and whether anything needs a re-run of setup.

| Next | |
|---|---|
| Install, first write, first recall | [`docs/quickstart.md`](docs/quickstart.md) |
| Separate pools per project, incognito mode, hooks | [`docs/claude-code-setup.md`](docs/claude-code-setup.md) |
| As a Claude Code plugin | [`docs/plugin.md`](docs/plugin.md) |
| In Claude Desktop | [`docs/desktop.md`](docs/desktop.md) |
| Teams and multi-agent | [`docs/team-setup-guide.md`](docs/team-setup-guide.md) |
| Custom agents over HTTP | [`docs/reference.md`](docs/reference.md) |

---

## Upgrading

```bash
npm install -g agent-working-memory@latest
```

**That alone is not enough** — it updates the engine, not the wiring. Do the second step for
however you installed it:

| Installed as | Second step |
|---|---|
| CLI (`awm setup`) | `awm setup --global` again. It upgrades in place: your database, agent id, ports and any env you set are all preserved |
| Claude Code plugin | `/plugin marketplace update agent-working-memory` then `/plugin install awm@agent-working-memory` |
| Claude Desktop | Rebuild the `.mcpb` and re-install it |

Then **restart Claude Code** (or Desktop). A running MCP connection keeps the code it loaded
at spawn time, so nothing changes until a fresh session starts. If you turned on the opt-in
gate (`AWM_ABSTAIN_GATE=calibrated`), run `awm calibrate` after upgrading; the next
consolidation would refit it anyway, but until then it judges with the old fit.

**A plugin marketplace installed from a local directory does not refresh itself.** Measured:
a GitHub-sourced marketplace on one machine refreshed on a schedule, while a directory-sourced
one had not moved in 167 days. Since the npm route registers a directory marketplace, the
`/plugin marketplace update` line above is required, not optional — skip it and you get new
engine code with old hooks, which half-works and is confusing for it.

```
memory_whoami
```

reports the version, store and agent the running process **actually** has. It is the fastest
way to confirm an upgrade landed, and the only one that cannot be fooled by a stale cache.

Your memories are not touched by any of this. Every release so far has been backward
compatible, and the store is the same SQLite file before and after.

---

## What's new — v0.22.7

| | |
|---|---|
| **0.22.7** | **Better recall for questions asked in plain words.** A question containing "it", "that", "this" or "they" no longer has the store's most-used memories' tags added to it, which pulled recall toward the most popular memories whatever was asked. The natural-language re-ranker (Ettin-17m) now runs at full precision (`AWM_RERANKER_DTYPE_NATURAL`, default `fp32`; keyword lookups keep MiniLM at `q8`). On the real-store snapshot: decisions found first **56.7% → 62.5%**, natural-language questions **48.5% → 59.3%**; identifier and topic lookups held; recall speed unchanged within noise. Chosen in a bake-off against ColBERT, Ettin-32m and sparse models (`tests/realstore-eval/bakeoff/`). [CHANGELOG](CHANGELOG.md) |
| **0.22.6** | **Shorter guidance, and `memory_restore` brings back what matters.** The guidance `awm setup` installs goes from 33 KB to 5.3 KB (full text in `docs/agent-guide-reference.md`), at 17-19% lower cost per session; lookups and instruction-following held, while briefings lost about 0.8 of 11 points on area rules, which the new older-rules list targets. `memory_restore` now lists the newest decisions, rules and status as one-line pointers, plus older rules still in force, open to-dos and questions, and the last session's notes; it infers the project from the working folder. On a real project recovery the briefing score rose 7.3 → **10.3 of 11**. **The MCP server now backs up the store** daily (a verified `VACUUM INTO` copy, newest 5 kept): before this, a store used only through `awm mcp` had no backups. The prime hook skips a prompt it already primed this session (half of prime tokens went to loop repeats). Retract fixes; what the person tells you is kept (`origin_class: "user-stated"`). AWM now records which recalls were used; ranking by use stays off until it measures better (`AWM_RANK_COUNT=used`). **Re-run `awm setup --global`** for the new guidance and hooks. [CHANGELOG](CHANGELOG.md) |
| **0.22.5** | **Documentation reviewed end to end against the code.** The guidance `awm setup` installs no longer tells agents to pass a `mode` that `memory_recall` does not have, or to fall back to an HTTP port a standard install does not run; topic is described as a ranking signal, not a filter. The quick start gains an `awm doctor` check, a first write-and-recall test and the right log path (`~/.awm/awm.log`). The plugin's hooks now match `awm setup` (implicit feedback on Stop, the shell reminder on PowerShell too), and every surface says 22 tools. `reference.md` covers all 32 HTTP routes and 66 more settings; container instructions set `AWM_BIND`. No ranking change. **Plugin users: `/plugin marketplace update agent-working-memory`.** [CHANGELOG](CHANGELOG.md) |
| **0.22.4** | **First place goes to the right memory more often, and three published numbers are corrected.** The final order blends the cross-encoder with first-stage rank, and that small slice of rank could outvote a cross-encoder that was clearly sure (its scores crowd near 1, so 0.99 against 0.95 looked like a tie). Now, when the cross-encoder is sure, its #1 goes first, and keyword queries lean less on the vector channel for first place; places 2+ are unchanged. First place, same questions: identifier 93.8% → **95.4%** (95.0% on the 300-probe benchmark page), topic 96.0% → **96.2%**, natural-language 47.9% → **48.5%** (53.1% with questions), public synthetic benchmark 38.8% → **52.8%**, long memories 72.9% → **77.1%**; no suite's top 1, 3 or 5 dropped. The opt-in gate's decisions are unchanged. `AWM_BLEND_SURE=off` restores 0.22.3. **Corrections:** the gate withholds **50 of 73** never-stored facts (58 was published, and never reproduced); on natural-language questions with questions it withholds **3 of 103** correct answers (10 of 97 was published) but answers 88 of 97 whose fact was deleted. [CHANGELOG](CHANGELOG.md) |
| **0.22.3** | **Everything about a name.** New `memory_about` returns every memory about one person, organisation or thing, oldest first (recall returns only the few best matches, so the ninth memory about someone never showed); a name that could mean two people comes back as both, never merged. New `memory_alias` records other names ("Jenna", "Jenna Park" → `contact:events@harborhotel.example`), now kept per agent. Opt-in `AWM_ENTITY_ALIAS_MATCH` + `AWM_ENTITY_ALIAS_PASSAGE` let ordinary questions reach those memories from lowercase names: on a new synthetic eval, questions that name only the person went 68.8% → **100%** in the top 5; the real-store benchmark is unchanged; off by default until a real workload confirms it. **`awm-learn` now surveys a folder before reading it** (each file's role, authority, dates and decision lines). Fixes: a memory could supersede itself and vanish; a merged write lost its entity tags. 22 tools. [CHANGELOG](CHANGELOG.md) |
| **0.22.2** | **`awm setup` installs `awm-learn`, and the agent knows when to use it.** The skill that learns a whole repo or folder into memory used to reach plugin users only; setup now installs it into `~/.claude/skills/` too, upgrading its own copy on each run and leaving an edited one alone. The installed guidance tells the agent to reach for `/awm-learn` on a new project or when recall keeps missing. New page: [docs/awm-learn.md](docs/awm-learn.md). **Re-run `awm setup --global`.** [CHANGELOG](CHANGELOG.md) |
| **0.22.1** | **Query expansion is off on every path, and the first download is smaller.** MCP recall, task begin, restore and the HTTP context route had been forcing expansion on while every benchmark ran with it off. Measured on the three real-store suites, first place is identical either way, and expansion cost about 220 ms per short query, so it is off everywhere and its model is no longer downloaded (`AWM_DEFAULT_EXPANSION=1` turns it back on). **New skill: `awm-learn`** learns a whole repo or folder into memory with a resumable ledger; its first full run, on a 374-file API, wrote 344 memories. [CHANGELOG](CHANGELOG.md) |
| **0.22.0** | **Memories carry the questions they answer, and natural-language questions get their own re-ranker.** `memory_write` takes up to 5 `questions` — how someone would ask later, in their own words. They are indexed for keyword search only, in a second index that only natural-language recall reads: on the real-store snapshot with questions, natural-language first place rose 45.4% → **50.0%** with identifier and topic unchanged. Natural questions are now re-ranked by **Ettin-17m** (Apache-2.0, a 17 MB int8 download on first use), blended by rank: **52.6%** with questions, **47.9%** on a store that has none yet; recall time unchanged. A host with its own model can backfill questions (`capabilities: ["questions"]` on `memory_restore`, then the new `memory_set_questions` tool) — AWM calls no hosted model. A `slot` (`"club.fall-fee"`) makes a newer value replace the old one without its id. The opt-in gate fits a natural-question model: correct natural answers withheld 24% → 10%. **Re-run `awm setup --global`**, and `awm calibrate` if the gate is on. [CHANGELOG](CHANGELOG.md) |
| **0.21.1** | **Ranking: every published number rises, and natural-language questions catch up with plain search.** The 40-candidate cross-encoder pool was really 24 (an earlier cut held it), and the cross-encoder decided the final order alone. Now 32 candidates chosen by fused BM25 + vector + composite rank, and a final order blending the cross-encoder with that fused rank, weighted by the query's shape. Identifier 92.7% → **93.3%** first, topic 92.7% → **96.0%**, natural-language 41.2% → **45.4%** (tying fused BM25 + vector search). Recall is 12–21% slower at the median. Also: consolidation stopped rewriting the same pattern summary every cycle (18,368 rows of 147 patterns in the test snapshot); a reranker that fails to load is reported instead of silently leaving recall unranked; the opt-in gate's figures corrected and re-measured — it still withholds 21 of 88 correct natural-language answers. **Recalibrate the opt-in gate after upgrading** (`awm calibrate`). [CHANGELOG](CHANGELOG.md) |
| **0.21.0** | **Knows what it doesn't know** (opt-in, `AWM_ABSTAIN_GATE=calibrated`): a gate fitted per agent on queries the store generates from itself withholds answers the store doesn't hold — **66 of 73** never-stored facts — and **1 of 695** correct answers; uncertain recalls are answered with a ⚠ low-signal flag. `awm calibrate` fits it now; consolidation refits it. **A correction comes with it:** the old "90.0% correct abstention" was measured on a strict non-default gate and 10 probes, and was never true alongside the 92.7% accuracy figure — with the shipped default AWM withheld 0 of 10. **Secrets:** credentials are masked before store, index, embedding or log (on by default, `AWM_REDACT`), and with the opt-in vault (`AWM_VAULT=on`) AWM keeps them sealed in the OS credential store and can use one in a command without ever saying it (`awm vault`). **Baselines** now sit next to the accuracy figures: plain BM25 scores within a few points on these keyword-friendly fixtures, and AWM's measurable edge is knowing what is current. [abstention](docs/abstention.md) · [vault](docs/vault.md) · [redaction](docs/redaction.md) |
| **0.20.1** | Consolidation stopped archiving distinct facts as duplicates: the redundancy-prune threshold (0.75, calibrated for MiniLM-L6) was below where UNRELATED bge-small pairs sit (p99 0.757), so a sleep cycle straight after a batch write archived 25 minute-old memories as duplicates. Now **0.90** (`AWM_REDUNDANCY_THRESHOLD`), only after the 7-day grace period, never canonical or structural. A `supersedes` write inherits the replaced memory's confidence floor, `embedding_model` is stamped on every vector written (it was NULL everywhere), and `AWM_CONFIDENCE_GATE_K` makes the confidence multiplier tunable — measured, default unchanged. |
| **0.20.0** | The learning loop now runs on what the agent does: a recalled memory is credited when its identifiers show up in a later write, a supersede of it, a task summary, or the turn's reply and tool calls (a new Stop hook posts the transcript to the sidecar). Before this the live store had **12 feedback rows against 23,653 recalls**. And a session can keep its own notes: `memory_write(scope: "session")` is kept whatever its salience and never merged into durable memory; `memory_recall(scope: "session")` / `session_first`; checkpoints are saved per session so parallel sessions stop overwriting each other. **Re-run `awm setup --global`** once to get the new Stop hook. Recall p50 on a quiet machine at the q8 default: **256 ms** identifier, **258 ms** topic. |
| **0.19.0** | From the speed and memory review: a warm recall was 612 ms and 474 ms of it was the cross-encoder. The **q8 reranker is the default** — rerank 35–45% faster in an interleaved in-process comparison, and on the full suites identifier 92.7% / topic 92.7% first-result (fp32: 93.0 / 92.2), top-5 and abstention unchanged. The **shared model daemon is on by default** for `awm mcp` and `awm serve`, ending the ~4 s cold first recall. The **prime hook caches** its answer for the same question for a minute instead of recalling on every prompt. SQLite gets a 64 MB page cache and mmap. The bench and profile scripts now measure in-process. |
| **0.18.1** | Two defects MWA found within hours of the 0.18 defaults. A bare month after a preposition ("in October") now counts as a date for the conflict detector, so three versions of one fact are marked with newer/older. Two attempts to make the engine put the newest first were **measured and rejected**: a reranker-score epsilon cost identifier s@1 93.0% → 78.7%, and reordering on conflict marks cost 93.0% → 74.7% with s@5 unchanged. Marks are a cue to check the source, not a verdict on rank; `newestFirstAmongConflicts` is exported for harnesses whose policy is "newer beats older". Ranking is unchanged from 0.18.0. |
| **0.18.0** | A superseded memory could **outrank its successor** whenever `AWM_RERANK2=1` — the setting `awm setup` writes everywhere — because the second-stage re-sort ignored the supersession penalty; fixed, with the test run reranker-on. `valid_to` now actually expires (it was display-only; the live store served 482 expired memories as current). Every recall line carries its **written date**, two versions of one fact are **marked as a possible conflict** with the newer one named, recall **confidence** is printed on every reply, and when the question asks for a time, date, amount, count or status that no returned memory holds, the reply says so instead of leaving the gap. `memory_write` takes **`correction: true`** to supersede by intent without the old id. The three measured rerank wins are **code defaults** (`=0` / `=prefix` to disable). A less-trusted write (`trust=` tag) **never merges into or retires a more-trusted memory**. Also: the model-memory fixes (ONNX arena bound, optional shared model daemon), the prime hook recalls with the prompt's question rather than its paste, and seven lifecycle fixes (PR #7). |
| **0.17.0** | `AWM_FEEDBACK_NAMES` shipped a **list of 22 real first names** as its built-in default — one deployment's staff list, published in every npm tarball because `src/` is in `files`. It now ships empty, which turns user-feedback auto-promotion off until an operator configures it; **breaking if you relied on the built-in list**, and the migration is one env var. Separately, `memory_write`'s `supersedes` argument was silently discarded whenever reinforce-on-duplicate fired — which is every correction, since a correction restates what it corrects and therefore matches on concept. The engram you asked to retire stayed live, with your correction merged into it. Re-run `awm setup` for the corrected guidance |
| **0.16.1** | A tokenizer option the reranker had been passing since 0.5.2 turned out never to have existed in transformers.js — silently ignored for six months, and the library default was what the code wanted anyway, so no ranking behavior changes. Found by a dependency sweep that also clears every advisory in the published tree: an install of 0.16.0 audits at 7 (3 high), this one at **0**. Accuracy reproduced identically across two transformers majors, token spend to the token |
| **0.16.0** | Two recall defaults changed, each after being measured for the first time. A pseudo-relevance feedback pass that ran on **every** query is now opt-in — it cost 7% of every recall and bought nothing measurable across 950 probes. A reranker shortcut that had never once fired on any store benchmarked here is deleted; forced on, it cost success@1 93.0% → 91.7%. Identifier recall is now **93.0%** success@1 / **97.0%** success@5. Re-run `awm setup` for the corrected agent guidance |
| **0.15.9** | A memory that consolidation archived as a near-duplicate — even at high confidence — could never be reinforced again, so the same recurring fact kept spawning new copies instead of strengthening one. An archived match is now revived on reinforcement |
| **0.15.6–8** | **Data-loss fix.** The default store used to sit inside the installed npm package, where `npm install -g` deletes it on upgrade. It is now `~/.awm/memory.db`; re-running `awm setup` copies an affected store to safety and `awm doctor` fails on it. 0.15.7 corrects the docs that still taught the old location |
| **0.15.x** | Runs as a **Claude Code plugin** and a **Claude Desktop extension**, both sharing one store with the CLI. Installs from npm with no GitHub access — `awm plugin` prints the two lines to paste. Every write now records which client produced it (`client=claude-code`) |
| **0.14.6** | `awm setup` caught up with four releases of engine changes it had silently fallen behind. Added the release checks that now block on that kind of drift |
| **0.14.5** | Benchmark instrument corrected: the eval had been querying as the wrong agent, so a product feature scored as a ranking failure. The real identifier baseline is **92.7%**, not 68% |
| **0.14.2** | Each session's sidecar binds the first free port instead of giving up, so several projects can run at once |
| **0.14.1** | An empty recall says `RECALL ABSTAINED` with the withheld count, rather than claiming the memory is absent |

Full history, including every benchmark figure that was corrected and why:
[CHANGELOG.md](CHANGELOG.md).

---

## Why it works when a vector store doesn't

Most "memory for AI" stores everything and retrieves by similarity. AWM makes the opposite bet:
**a memory is only useful if it is selective.**

**It refuses most of what it sees.** Every write is scored for importance before storage — is it
new, is it a decision or a root cause, does it name its subject? About a third of what the agent
offers is kept at full confidence. The rest never competes, so recall stays sharp as the store
grows.

**It forgets gracefully.** Memories that keep getting used stay strong; ones nobody touches fade
from ranking without being deleted. The model is borrowed from cognitive science (ACT-R), and it
means no one curates the store.

**It tells you when it doesn't know.** When the top candidates are only marginally better than the
tenth, AWM returns nothing and says how many it withheld. A confident wrong memory is more
expensive than an admitted gap — the benchmark scores the silence as a win.

**It knows what changed.** When a fact is corrected, the old memory is marked superseded and
carries a visible warning if it ever surfaces. A notes file has two paragraphs that read with equal
confidence; AWM knows which one won. One project has 108 such supersessions — an agent resuming it
gets one current state, not five.

**It stays local and per-person.** One SQLite file, three small ONNX models. Work and personal
memories are separate pools; several sessions share a pool safely.

<details>
<summary>Against a typical RAG / vector store, feature by feature</summary>

| | Typical vector store | AWM |
|---|---|---|
| Storage | Everything | Salience-filtered: active / staging / low-confidence fallback |
| Retrieval | Cosine similarity | Keyword + vector candidates → liveness scoring → cross-encoder rerank → abstention gate |
| Forgetting | Manual cleanup | ACT-R decay; reinforced knowledge persists |
| Correction | Delete and re-insert | Supersede with a visible pointer; retract with confidence propagation to neighbours |
| Duplicates | Stored again | Reinforce the existing memory instead |
| Wrong answers | Best of a bad set | Returns nothing, says why |
| Named things | Vocabulary-dependent | Entity index on tickets, people, tables, files |
| Feedback | None | Useful / not-useful adjusts confidence and rank |
| Multi-agent | Per-instance | Shared store, per-agent scoping, opt-in shared workspace |
</details>

---

## How it works, in one paragraph

A write is scored for salience — novelty against the existing store, event type, whether it names
identifiers — and lands active, staged, or low-confidence. A recall casts a wide net with keyword
and vector search, scores each candidate for relevance and liveness, lets linked memories vote,
hands the shortlist to a cross-encoder that actually reads the text, then checks whether the score
distribution justifies answering at all. A maintenance pass on session end clusters, decays unused
links, and archives what has gone cold. Corrections supersede rather than overwrite.

The whole thing, one memory followed end to end with every threshold sourced:
[`docs/walkthrough.md`](docs/walkthrough.md). The mental model an engineer needs to predict its
behaviour — proposers, deciders, and when it stays silent:
[`How AWM decides what to say`](https://completeideas.github.io/agent-working-memory/pipeline-walkthrough.html).
The theory and its citations: [`docs/cognitive-model.md`](docs/cognitive-model.md).

---

## Honest limits

- No help on small one-off tasks — the overhead pays back when knowledge is reused or the project
  outgrows the context window.
- Recall is bounded by what was written. A memory that never names its subject cannot be found by
  it. The writing guidance exists for this reason.
- The association graph, as of this release, rarely changes a final answer; the reranker does.
- On the benchmark's keyword-style questions, **plain BM25 ranks about as well as AWM** — the
  fixtures are keyword-friendly by construction. AWM's measured edge is knowing what is current
  and knowing what it doesn't know, not raw ranking.
- The abstention gate is measured on one real store only, and on natural-language questions it
  still answers most questions whose fact was deleted. Redaction is shape-based: a credential with no
  recognisable shape and no label gets through.
- The headline thread model rests on early evidence (4/5 vs 3/5 in one multi-task run) with AWM's
  own share not yet isolated — [claims §9](docs/claims.md).
- It is 0.x. Benchmark figures have been corrected more than once, in both directions, after the
  *instrument* or the published run turned out to be wrong; every correction is documented in place rather than revised away.

Everything else, with evidence and workarounds: [`docs/known-limitations.md`](docs/known-limitations.md).

---

## Reference

The README points outward; it does not duplicate. Everything below is the authoritative source.

| | |
|---|---|
| **All 22 MCP tools**, every HTTP endpoint with schemas (32), every environment variable with its measured effect | [`docs/reference.md`](docs/reference.md) |
| Architecture, pipelines, schema, backends (SQLite · PGlite · Postgres) | [`docs/architecture.md`](docs/architecture.md) · [`docs/pglite-feature-parity.md`](docs/pglite-feature-parity.md) |
| Current benchmark numbers, generated and stamped | [`docs/benchmarks-current.md`](docs/benchmarks-current.md) |
| What each eval suite measures, and the measurement caveats | [`docs/benchmarks.md`](docs/benchmarks.md) |
| Building an agent on AWM as a substrate (PRIME → ACT → VERIFY → LEARN) | [`docs/patterns/awm-native-harness.md`](docs/patterns/awm-native-harness.md) · [agent playbook](https://completeideas.github.io/agent-working-memory/awm-for-agents.html) |
| Running it as a service; backup, restore, migration | [`docs/deployment.md`](docs/deployment.md) |
| **Writing memories any model can recall** — the rules behind the retrieval figures, harness-neutral, with a block to paste into an agent's instructions | [`docs/writing-memories.md`](docs/writing-memories.md) |
| Behaviour as the store grows | [`docs/using-awm-at-scale.md`](docs/using-awm-at-scale.md) |
| The vocabulary — engram, salience, activation, Hebbian, staging | [`docs/onboarding-vocabulary.md`](docs/onboarding-vocabulary.md) |
| **Knowing what it doesn't know** — the calibrated abstention gate, how it is fitted, what it costs | [`docs/abstention.md`](docs/abstention.md) |
| **Secrets** — write-time redaction, and the vault that keeps them sealed and usable | [`docs/redaction.md`](docs/redaction.md) · [`docs/vault.md`](docs/vault.md) |
| Every published claim, what produced it, who can reproduce it, and where it is weakest | [`docs/claims.md`](docs/claims.md) |
| When something is wrong | [`docs/troubleshooting.md`](docs/troubleshooting.md) |
| Full index | [`docs/README.md`](docs/README.md) |

**Stack:** TypeScript · SQLite + FTS5 (or PGlite / Postgres) · Fastify · `@modelcontextprotocol/sdk` ·
local ONNX via `@huggingface/transformers` — bge-small-en-v1.5 embeddings, ms-marco-MiniLM cross-encoder
(keyword queries), Ettin-17m cross-encoder (natural-language questions); flan-t5-small expansion opt-in. Node 22+.

```bash
npx vitest run          # 1281 tests
npm run bench           # benchmark suites
npm run build:plugin    # regenerate the Claude Code plugin from src/
npm run test:docker     # clean-room install of the packed tarball
npm run test:linux      # build + full suite on Linux
```

---

## Status

Active development, v0.22.7. Core retrieval, consolidation, MCP integration, hooks, task
management, and the HTTP API are stable and in daily production use. PGlite backend stable;
networked Postgres experimental.

Release notes, and every benchmark correction recorded against the release that made it:
[CHANGELOG.md](CHANGELOG.md).

**License:** Apache 2.0 — [LICENSE](LICENSE) · [NOTICE](NOTICE)
