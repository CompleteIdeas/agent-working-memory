// Copyright 2026 Robert Winter / Complete Ideas
// SPDX-License-Identifier: Apache-2.0
/**
 * Unified write pipeline — shared implementation of the three write-time
 * memory rules (R1/R2/R3) that distinguish AWM as a "memory" system
 * (selective retention) rather than "storage" (retrieve-all-then-dump):
 *
 *   R1 — Reinforce on duplicate. Repeat = stronger memory. When a new
 *        write shares the EXACT same concept as an existing engram,
 *        boost that engram's confidence + access count instead of
 *        creating a new near-duplicate. One strong engram beats N weak
 *        ones.
 *
 *   R2 — Pick the RIGHT match. Skip the match if it's already
 *        superseded, unhealthy (confidence < 0.3), or not in active
 *        stage. If the match is superseded, reinforce the SUPERSEDER
 *        instead (the "we fixed it, now we know better" chain).
 *
 *   R3 — Corrections override. When the write's eventType is `surprise`
 *        or `friction` AND the matched engram is the same concept, the
 *        new write SUPERSEDES the matched engram instead of reinforcing
 *        it. Fresh truth beats old habit.
 *
 * Critical implementation detail (lesson from LoCoMo 2026-05-12): the
 * match-vs-create pivot is **concept equality**, not raw novelty.
 * Thresholding on novelty alone collapses distinct facts that happen to
 * share template language (e.g. 419 conversation turns all prefixed
 * "[session_3] Caroline: ..." merged into 7 engrams, recall coverage
 * halved). Concept equality is the sharp signal: same concept means
 * the writer is restating the same topic.
 *
 * Disposition (active/staging/discard) is still set from evaluateSalience
 * for the CREATE path. REINFORCE writes never reach staging — they just
 * touch an existing engram. SUPERSEDE writes follow the disposition of
 * the new engram (typically active because corrections are high-salience).
 */

import { attachQuestions, type QuestionsOutcome } from './questions.js';
import type { IEngramStore as EngramStore } from '../storage/store.js';
import type { ConnectionEngine } from '../engine/connections.js';
import type { Engram, MemoryClass, MemoryType } from '../types/engram.js';
import { mergeBlockedByTrust, trustTier } from './trust.js';
import {
  evaluateSalience,
  computeNoveltyWithMatch,
  detectUserFeedback,
  type SalienceEventType,
  type SalienceResult,
  type NoveltyResult,
} from './salience.js';
import { embed } from './embeddings.js';
import { extractMetaTags } from './auto-tagger.js';
import { extractEntitiesFromTags, normalizeEntityKey, ALIASABLE_KEYS } from './entity-extract.js';
import { registerAlias } from '../engine/entity-about.js';
import { reportWrite } from './write-telemetry.js';
import { DEFAULT_AGENT_CONFIG } from '../types/agent.js';
import { buildRetrievalText } from './retrieval-text.js';
import { redactFields, type RedactFinding } from './redact.js';

/** Confidence floor below which a matched engram is treated as "decaying out". */
export const HEALTHY_CONFIDENCE_FLOOR = 0.3;

/**
 * Lowest novelty match score at which `correction: true` may supersede the
 * match without an id. matchScore is the stronger of BM25 and cosine
 * similarity (0–1). A paraphrased correction of one fact scores well above
 * this (the probe's flight correction: 0.95); two unrelated memories about
 * the same subject do not.
 */
const CORRECTION_MIN_MATCH = 0.6;

/** Confidence delta applied on reinforcement. Bounded by REINFORCE_CONFIDENCE_CEIL. */
export const REINFORCE_CONFIDENCE_DELTA = 0.05;
export const REINFORCE_CONFIDENCE_CEIL = 0.95;

/** Default disposition-confidence priors when the caller doesn't supply one. */
const CONFIDENCE_PRIORS: Record<string, number> = {
  decision: 0.65,
  friction: 0.60,
  causal: 0.60,
  surprise: 0.55,
  user_feedback: 0.70,
  observation: 0.45,
};

export type WriteAction = 'create' | 'reinforce' | 'supersede';

export interface WriteInput {
  agentId: string;
  concept: string;
  content: string;
  /** Tags as the caller wants them stored (already assembled). */
  tags?: string[];
  memoryClass?: MemoryClass;
  memoryType?: MemoryType;
  eventType?: SalienceEventType;
  surprise?: number;
  decisionMade?: boolean;
  /**
   * Caller-declared purpose of the write: 'decision' | 'question' | 'todo' |
   * 'finding' | 'context'. Stored as an `intent=` tag by the callers, and read HERE
   * so a declared decision reaches the salience filter.
   *
   * It did not, before 2026-10-12: `intent` became a tag and nothing else, while the
   * redundant `decisionMade` boolean was the only wired path, so a caller following
   * the documented tagging discipline got no salience credit for saying this was a
   * decision. Measured over all 496 discarded writes in the live store
   * (`low-salience`, `work`+`personal`): those tagged `intent=decision` were later
   * recalled at **77.3% against a 38.1% base rate**, +41pp — the strongest
   * discriminator of any feature tested, discarded anyway.
   *
   * Mapped in the pipeline rather than at each call site so both write surfaces, and
   * any future one, inherit it; widening the content-based operational-verb list was
   * tested on the same population and rejected, because every candidate token scored
   * at the base rate.
   */
  intent?: string;
  causalDepth?: number;
  resolutionEffort?: number;
  /** Confidence override. When unset, defaults from disposition + eventType priors. */
  confidence?: number;
  /** Explicit supersession requested by caller (independent of correction-on-match). */
  supersedes?: string;
  /**
   * This write corrects an existing memory whose id the caller does not have
   * (2026-10-19). The closest active memory about the same thing — the same
   * concept, else the novelty match when it is close enough — is superseded,
   * the correction goes active at no less than that memory's confidence, and
   * the result says what was replaced (`correctionOf`). Never reinforce-merges.
   * With nothing close enough, the write is stored as new and `correctionOf`
   * is null. An explicit `supersedes` outranks this.
   */
  correction?: boolean;
  /**
   * `'session'` (0.20): a working note for this session. Stored active whatever
   * its salience, never reinforce-merged into a durable memory, class
   * ephemeral, expiring on `ttl`. The caller sets `writerSession`, `ttl` and
   * the `scope=session` tag; this flag only changes the pipeline's gates.
   */
  scope?: 'session';
  /** Time to live in ms for an active ephemeral note (0.20); staged rows get the staging TTL when unset. */
  ttl?: number;
  /** Workspace scope for cross-agent novelty (v0.5.4+ stores only). */
  workspace?: string | null;
  /** Set to false to skip the reinforce/supersede branching and always create. */
  enableReinforcement?: boolean;
  /** Optional story-time / sequence ordering (0.8 Cluster A). */
  sequence?: number;
  /** Typed cross-record links — stored alongside the engram (0.8 Cluster A). */
  references?: import('../types/engram.js').EngramReference[];
  /** Force embedding for structural-class writes. structural skips by default
   *  because it's deterministically retrieved; opt in if a caller wants
   *  cognitive recall over a structural engram. (0.8 Cluster A) */
  embed?: boolean;
  /** Provenance (D5, log-only): 'user-stated' | 'tool-output' | 'inference' | 'recipe'. */
  originClass?: string;
  /** Provenance (D5): session/conversation id performing the write. */
  writerSession?: string;
  /** Provenance (D5): cognition-recipe id+version when originClass is 'recipe'. */
  recipeId?: string;
  /** Temporal validity (D8): ISO bounds on when the FACT holds. */
  validFrom?: string;
  validTo?: string;
  /** 0.22: natural questions this memory answers (≤ 5), indexed for keyword search only. */
  questions?: string[];
  /** 0.22: the entity + attribute this memory states; a newer write to it supersedes the holder. */
  slot?: string;
  /** 0.22: false keeps a deliberate second fact in the same slot instead of superseding. */
  supersedesSlot?: boolean;
  /**
   * 0.22.3: other names for the entity this write is about ("Jenna", "Jenna Park"). They are
   * registered as aliases of the write's one person/contact/org/entity/event/horse/member tag,
   * or of `aliasFor` when the write carries several.
   */
  aliases?: string[];
  /** 0.22.3: the entity key the `aliases` belong to, when the write has more than one name tag. */
  aliasFor?: string;
}

export interface WriteResult {
  action: WriteAction;
  /** 0.22.3: what happened to the `aliases` offered with this write. */
  aliases?: { entity: string | null; registered: string[]; replaced: Array<{ alias: string; previous: string }>; error?: string };
  /** 0.22: what happened to the questions offered with this write. */
  questions?: QuestionsOutcome;
  /** 0.22: what the slot did — replaced its holder, kept this as history, or neither. */
  slot?: { slot: string; replaced: { id: string; concept: string } | null; keptAsHistoryOf: string | null };
  /**
   * For action='create' or 'supersede': the newly created engram.
   * For action='reinforce': the EXISTING engram that was reinforced
   * (its confidence and access_count have been bumped in place).
   */
  engram: Engram;
  /** Salience result — present for create/supersede; null for reinforce (no new salience evaluation). */
  salience: SalienceResult | null;
  /** Novelty + match info, useful for caller logging. */
  noveltyResult: NoveltyResult;
  /** Reinforcement detail — present only for action='reinforce'. */
  reinforce?: {
    previousConfidence: number;
    newConfidence: number;
    previousAccessCount: number;
  };
  /** Supersession detail — present only for action='supersede'. */
  supersedeOf?: { id: string };
  /**
   * What write-time redaction found in the input (S1): masked secrets, and personal
   * contact data that was only reported. Absent when nothing was found.
   */
  redaction?: RedactFinding[];
  /**
   * Set when the write asked `correction: true`: the memory it replaced, or
   * null when nothing close enough existed and the write was stored as new.
   */
  correctionOf?: { id: string; concept: string; matchScore: number } | null;
  /**
   * Set when a merge, supersede, revive or correction was refused because the
   * write is less trusted than the memory it matched (src/core/trust.ts). The
   * write was stored as its own engram instead.
   */
  trustBlocked?: { matchedId: string; writeTrust: number | null; matchedTrust: number | null };
}

export interface WritePipelineEngines {
  store: EngramStore;
  connectionEngine: ConnectionEngine;
}

/**
 * Run a write through the unified pipeline.
 *
 * Side effects (always):
 *   - Compute novelty + best match
 *   - Evaluate salience for audit
 *
 * Side effects (action-dependent):
 *   - REINFORCE: touchEngram + updateConfidence on the matched engram;
 *               no new engram is created.
 *   - SUPERSEDE: createEngram with supersedes=matched.id, then call
 *               supersedeEngram. Async embed + enqueue follow.
 *   - CREATE:   createEngram, async embed + enqueue. If salience says
 *               staging, updateStage to 'staging'.
 *
 * The caller is responsible for:
 *   - Tag assembly (callers know their own metadata format)
 *   - Temporal adjacency edges
 *   - Episode assignment
 *   - Auto-checkpoint tracking
 *   - Decision propagation
 *
 * Set process.env.AWM_WRITE_PIPELINE=off to revert to legacy create-only
 * behavior (the same write inputs but every write creates a new engram).
 */
export async function performWrite(
  engines: WritePipelineEngines,
  input: WriteInput,
): Promise<WriteResult> {
  // S1: redact BEFORE novelty matching, embedding and storage, so no stage ever sees the
  // credential. The store wrapper (storage/redacting-store.ts) repeats it as a guarantee
  // for paths that bypass this pipeline; redaction is idempotent, so this costs nothing.
  // seal: a secret in a memory is something AWM KNOWS — kept in the vault, a handle left here.
  const { fields, findings } = redactFields(input, ['concept', 'content', 'tags', 'questions'], { seal: true });
  const result = await performWriteRedacted(engines, fields);
  if (findings.length) result.redaction = findings;
  // 0.22: whichever path ran (create, reinforce, supersede), the questions land on the memory
  // that now holds the fact, merged with any it already had.
  if (fields.questions?.length && result.engram?.id) {
    try {
      result.questions = await attachQuestions(engines.store, result.engram.id, fields.questions, result.engram.questions);
    } catch { /* questions are an index aid; a failure must not fail the write */ }
  }
  // 0.22.3: a write merged into an existing memory used to leave its entity tags unindexed, so
  // "everything about Jenna" missed the merged fact. Index them onto the memory that now holds
  // it (same agent only; the merge path never crosses agents). Create/supersede index in the
  // create path already; INSERT OR IGNORE makes a repeat harmless.
  const entities = extractEntitiesFromTags(fields.tags ?? []);
  if (result.action === 'reinforce' && result.engram?.id && result.engram.agentId === input.agentId && entities.length > 0) {
    try { await engines.store.recordEntityMentions(result.engram.id, input.agentId, entities); } catch { /* index aid */ }
  }
  if (input.aliases?.length) {
    result.aliases = await attachAliases(engines.store, input.agentId, entities, input.aliases, input.aliasFor);
  }
  return result;
}

/** 0.22.3: register a write's `aliases` against its one name-like entity (or `aliasFor`). */
async function attachAliases(
  store: EngramStore, agentId: string, entities: string[], aliases: string[], aliasFor?: string,
): Promise<NonNullable<WriteResult['aliases']>> {
  let entity: string | null = null;
  if (aliasFor) {
    entity = normalizeEntityKey(aliasFor);
    if (!entity) return { entity: null, registered: [], replaced: [], error: `aliasFor "${aliasFor}" is not an entity key (use key:value, e.g. contact:events@harborhotel.example)` };
  } else {
    const named = entities.filter(e => ALIASABLE_KEYS.has(e.slice(0, e.indexOf(':'))));
    if (named.length !== 1) {
      return {
        entity: null, registered: [], replaced: [],
        error: named.length === 0
          ? 'aliases not registered: the write has no person=/contact=/org=/entity:/event=/horse=/member= tag for them to belong to'
          : `aliases not registered: the write names ${named.length} entities (${named.join(', ')}); pass alias_for (aliasFor over HTTP) to say which`,
      };
    }
    entity = named[0];
  }
  const registered: string[] = [];
  const replaced: Array<{ alias: string; previous: string }> = [];
  for (const a of aliases.slice(0, 20)) {
    try {
      const r = await registerAlias(store, agentId, a, entity);
      if (r.ok) { registered.push(r.alias); if (r.previous) replaced.push({ alias: r.alias, previous: r.previous }); }
    } catch { /* an alias is an index aid; never fail the write */ }
  }
  return { entity, registered, replaced };
}

async function performWriteRedacted(
  engines: WritePipelineEngines,
  input: WriteInput,
): Promise<WriteResult> {
  const { store, connectionEngine } = engines;

  // 0.22 slots: a write naming a slot replaces the slot's current holder for the same agent and
  // memory class — supersession without the agent knowing the old memory's id. Guards
  // (docs/plan-0.22-write-time-memory-2026-10-31.md §4.3): scoped by agent + class; only a newer
  // fact replaces (valid_from when either side has one, else write time), so a late retry is kept
  // as history, never as the current value; and a slot write never takes the concept-equality
  // merge below — the slot is the identity, not the closest-content match.
  let slotHistoryOf: string | null = null;
  let slotOutcome: WriteResult['slot'];
  const slot = input.slot?.trim().toLowerCase() || undefined;
  if (slot) {
    input = { ...input, slot };
    const memoryClass = input.memoryClass ?? 'working';
    const holder = await store.getSlotHolder(input.agentId, memoryClass, slot);
    if (holder && !input.supersedes && input.supersedesSlot !== false) {
      const incoming = Date.parse(input.validFrom ?? new Date().toISOString());
      const current = Date.parse(holder.validFrom ?? new Date(holder.createdAt).toISOString());
      if (Number.isFinite(incoming) && Number.isFinite(current) && incoming < current) {
        slotHistoryOf = holder.id;
        slotOutcome = { slot, replaced: null, keptAsHistoryOf: holder.id };
      } else {
        input = { ...input, supersedes: holder.id };
        slotOutcome = { slot, replaced: { id: holder.id, concept: holder.concept }, keptAsHistoryOf: null };
      }
    } else {
      slotOutcome = { slot, replaced: null, keptAsHistoryOf: null };
    }
  }

  // An explicit `supersedes` argument outranks every novelty signal: the caller has
  // NAMED the engram this write replaces. Gating reinforcement off it routes the write
  // to createNewEngram, which is the only path that honors meta.supersedesId (see the
  // supersession side-effects below). Without this gate the argument was silently
  // discarded by every branch in the block below — R1 (healthy match reinforced),
  // R2 (the superseder reinforced instead), R1b (an archived match revived), and R3,
  // which supersedes `matched.id` rather than the id the caller actually asked for.
  const enableReinforcement = input.enableReinforcement !== false
    && process.env.AWM_WRITE_PIPELINE !== 'off'
    && !input.supersedes
    // A correction must never reinforce-merge: merging is exactly how a changed
    // value ended up inside the stale memory with a "--- reinforced ---" marker.
    && !input.correction
    // A session note must never merge into a durable memory: that is how working
    // chatter would end up inside a canonical fact.
    && input.scope !== 'session'
    // A slot write is identified by its slot, never merged by concept (0.22).
    && !input.slot;

  // Profiling: AWM_PROFILE_WRITE=1 logs ms-per-phase to stderr (v0.8.2).
  // Off by default; zero cost when unset.
  const profile = process.env.AWM_PROFILE_WRITE === '1';
  // Timings are collected unconditionally since D1 (2026-07-30): a handful of
  // performance.now() calls are free, and the always-on slow-write telemetry
  // (write-telemetry.ts) needs them to explain stalls in production.
  const startTotal = performance.now();
  let tNovelty = 0, tCreate = 0, tEmbed = 0;

  // Pre-embed once (v0.8.5): the embedding is needed for cosine-based novelty
  // and is also the embedding we'll store on the engram. Computing it once
  // here costs ~50-100ms but saves the post-write async embed pass (which
  // used to run after createEngram). Net cost is the same; we just pay it
  // synchronously up front in exchange for a backend-agnostic novelty signal.
  //
  // If embed fails (model not loaded, hardware issue), we silently fall back
  // to BM25-only novelty and write without an embedding (the async embed
  // hook below will retry).
  // Disable via AWM_NOVELTY_EMBED=0 to keep writes ultra-fast at the cost
  // of cross-backend novelty consistency.
  const tStartEmbed = performance.now();
  let prewriteEmbedding: number[] | null = null;
  if (process.env.AWM_NOVELTY_EMBED !== '0') {
    try {
      prewriteEmbedding = await embed(buildRetrievalText(input.concept, input.content, input.tags));
    } catch { /* fall through — async embed will retry later */ }
  }
  tEmbed = performance.now() - tStartEmbed;

  const tStartNovelty = performance.now();
  const noveltyResult = await computeNoveltyWithMatch(
    store, input.agentId, input.concept, input.content,
    input.workspace ?? null,
    prewriteEmbedding,
  );
  tNovelty = performance.now() - tStartNovelty;

  // Effective event type — auto-promote user-feedback content.
  const effectiveEventType: SalienceEventType =
    input.eventType ?? (detectUserFeedback(input.content) ? 'user_feedback' : 'observation');

  // Effective memory class — auto-canonical for user-feedback and verified findings.
  let effectiveMemoryClass: MemoryClass | undefined = input.memoryClass;
  if (!effectiveMemoryClass && effectiveEventType === 'user_feedback') {
    effectiveMemoryClass = 'canonical';
  }

  const salience = evaluateSalience({
    content: input.content,
    eventType: effectiveEventType,
    surprise: input.surprise,
    decisionMade: input.decisionMade || input.intent === 'decision',
    causalDepth: input.causalDepth,
    resolutionEffort: input.resolutionEffort,
    novelty: noveltyResult.novelty,
    memoryClass: effectiveMemoryClass,
    userStated: input.originClass === 'user-stated',
  });

  // -- Reinforce / Supersede branching --
  const tStartCreate = performance.now();
  let busyHit = false;
  let result: WriteResult | null = null;
  let trustBlocked: WriteResult['trustBlocked'];
  try {
  if (enableReinforcement && noveltyResult.matchedEngramId) {
    const matched = await store.getEngram(noveltyResult.matchedEngramId);
    // Agent-scope guard: NEVER reinforce/supersede an engram that belongs to a DIFFERENT agent. A
    // workspace/hive recall can surface another agent's same-concept engram as the match; mutating it
    // (merge content, re-embed, bump confidence, or supersede) would corrupt that agent's memory. A
    // cross-agent match falls through to createNewEngram so this agent gets its own copy.
    // Trust guard (2026-10-19, src/core/trust.ts): a less-trusted write never merges into,
    // supersedes or revives a more-trusted memory. It falls through to its own engram.
    if (matched && matched.agentId === input.agentId && mergeBlockedByTrust(input.tags, matched.tags)) {
      trustBlocked = { matchedId: matched.id, writeTrust: trustTier(input.tags), matchedTrust: trustTier(matched.tags) };
    }
    if (matched && matched.agentId === input.agentId && !trustBlocked) {
      const newConcept = (input.concept ?? '').toLowerCase().trim();
      const matchedConcept = (matched.concept ?? '').toLowerCase().trim();
      const sameConcept = newConcept === matchedConcept && newConcept.length > 0;

      if (sameConcept) {
        const isCorrectionSignal = effectiveEventType === 'surprise'
          || effectiveEventType === 'friction';

        if (isCorrectionSignal) {
          // R3 — supersede the matched engram with the new write.
          // Force `active` disposition (v0.8.5): the user explicitly flagged
          // this write as a correction (eventType=surprise/friction). Without
          // this override, cosine-based novelty (which correctly recognizes
          // the correction's semantic similarity to the engram it's
          // correcting) would push salience low and the correction would
          // land in 'staging'. That broke the R2 superseder-reinforce chain
          // for later writes (the chain requires stage='active'). The user's
          // explicit correction intent must win over the duplicate-detection
          // signal. R3 corrections always go active.
          const correctionSalience: SalienceResult = {
            ...salience,
            disposition: 'active' as const,
            reasonCodes: [...salience.reasonCodes, 'correction:override-active'],
          };
          result = await createNewEngram(engines, input, correctionSalience, noveltyResult, {
            effectiveEventType,
            effectiveMemoryClass,
            supersedesId: matched.id,
          }, prewriteEmbedding);
        } else {
          // R2 — health check on the matched engram
          const isHealthy = matched.stage === 'active'
            && matched.confidence >= HEALTHY_CONFIDENCE_FLOOR
            && matched.supersededBy == null;

          if (isHealthy) {
            // R1 — reinforce (and merge new content into matched engram, v0.8.5)
            result = await reinforceMatched(store, matched, noveltyResult, salience, input.content, input.concept);
          } else if (matched.supersededBy) {
            // Unhealthy match but it was superseded — try to reinforce the superseder
            const superseder = await store.getEngram(matched.supersededBy);
            if (superseder && superseder.stage === 'active'
                && superseder.confidence >= HEALTHY_CONFIDENCE_FLOOR
                && superseder.supersededBy == null) {
              result = await reinforceMatched(store, superseder, noveltyResult, salience, input.content, input.concept);
            }
          } else if (matched.stage === 'archived' && matched.supersededBy == null && !matched.retracted) {
            // R1b (2026-09-22 fix, evidence in tests/core/reinforcement-floor-bug.test.ts
            // and real production data from the /freshdesk-support hourly sweep "family of
            // stubs" incident): a same-concept match that consolidation's Phase 6.5
            // redundancy-prune archived (it archives a "loser" near-duplicate WITHOUT
            // merging its confidence into a survivor — see engine/consolidation.ts) is
            // still the same fact being restated. A fresh matching write is exactly the
            // "repeat" signal R1 exists to act on. Without this branch an archived match
            // is a permanent dead end: isHealthy above requires stage==='active', so it can
            // never be reinforced again, and it isn't superseded either — every later
            // matching write fell through to create() forever, producing an
            // ever-growing, never-consolidating family of near-duplicate archived stubs
            // that still rank in recall (archived != excluded from search) and crowd out
            // the genuinely current one. REVIVE it: reinforce as usual, then flip it back
            // to active so it behaves like any other reinforced engram going forward.
            result = await reinforceMatched(store, matched, noveltyResult, salience, input.content, input.concept);
            await store.updateStage(matched.id, 'active');
            result.engram.stage = 'active';
          }
        }
      }
    }
  }

  // -- Correction by intent, not by id (2026-10-19) --
  // The MWA evaluation probe wrote "now departs 8:40" as an ordinary observation
  // under a new concept: novelty 0.10, so it was stored at confidence 0.25 and
  // ranked BELOW the stale "10:15". The writer knew it was a correction; it did
  // not know the old id, and the only in-band way to say so (eventType surprise
  // on the SAME concept, R3 above) is undocumented and needs the exact concept.
  // `correction: true` names the intent. The target is the novelty match — the
  // closest memory in content — when it is close enough to be the same fact;
  // a superseded match is followed to its superseder. Below the floor nothing
  // is replaced and the caller is told, because superseding a stranger would
  // retire a true fact.
  let correctionOf: WriteResult['correctionOf'];
  if (!result && input.correction && !input.supersedes) {
    correctionOf = null;
    let target: Engram | null = noveltyResult.matchedEngramId
      ? await store.getEngram(noveltyResult.matchedEngramId)
      : null;
    if (target?.supersededBy) target = await store.getEngram(target.supersededBy);
    const closeEnough = noveltyResult.matchScore >= CORRECTION_MIN_MATCH;
    if (target && closeEnough && target.agentId === input.agentId && mergeBlockedByTrust(input.tags, target.tags)) {
      trustBlocked = { matchedId: target.id, writeTrust: trustTier(input.tags), matchedTrust: trustTier(target.tags) };
    }
    if (target && closeEnough && target.agentId === input.agentId && !trustBlocked
        && !target.retracted && target.stage !== 'archived' && !target.supersededBy) {
      const correctionSalience: SalienceResult = {
        ...salience,
        disposition: 'active' as const,
        reasonCodes: [...salience.reasonCodes, 'correction:override-active'],
      };
      result = await createNewEngram(engines, input, correctionSalience, noveltyResult, {
        effectiveEventType,
        effectiveMemoryClass,
        supersedesId: target.id,
        // The replacement must not stand weaker than what it replaces. A floor, not
        // an override: before 2026-10-24 this was passed as input.confidence, which
        // also pre-empted the write-kind prior, so a decision-kind correction of a
        // 0.45 observation landed at 0.45 instead of its own 0.65.
        confidenceFloor: target.confidence,
      }, prewriteEmbedding);
      correctionOf = { id: target.id, concept: target.concept, matchScore: noveltyResult.matchScore };
    }
  }

  // -- Default: create new engram (if no reinforce/supersede branch fired) --
  if (!result) {
    // An explicit `supersedes` names the target, but naming it does not make the
    // write trustworthy: an untrusted write must not retire a trusted memory by id.
    let supersedeConfidenceFloor: number | undefined;
    if (input.supersedes) {
      const named = await store.getEngram(input.supersedes);
      if (named && mergeBlockedByTrust(input.tags, named.tags)) {
        trustBlocked = { matchedId: named.id, writeTrust: trustTier(input.tags), matchedTrust: trustTier(named.tags) };
        input = { ...input, supersedes: undefined };
      } else if (named) {
        // The replacement must not stand weaker than what it replaces — the same
        // floor `correction: true` applies (above). Without it a supersede written
        // as an observation was born at the 0.45 prior while the decision-kind
        // memory it retired had held 0.65, so the corrected fact ranked below
        // where the stale one had been, and sat under the 0.6 line Phase 6.5
        // redundancy pruning treats as disposable (MWA experience pilot,
        // 2026-10-23: 17 of 273 merged memories archived minutes after birth).
        supersedeConfidenceFloor = named.confidence;
      }
    }
    // A correction of a near-duplicate has low novelty BY CONSTRUCTION: the replacement
    // says almost what the engram it replaces said. Left on its own salience it lands at
    // `discard` (confidence 0.25, tagged `low-salience`, below HEALTHY_CONFIDENCE_FLOOR)
    // or at `staging` — while the supersession side-effect fires regardless. The old
    // engram would be retired and its replacement too weak to stand in for it, so the
    // fact leaves recall altogether: strictly worse than dropping the argument. R3 above
    // already forces `active` for precisely this reason; an explicit `supersedes` is the
    // same correction intent, stated by the caller instead of inferred from eventType.
    const supersedeSalience: SalienceResult = input.supersedes
      ? {
          ...salience,
          disposition: 'active' as const,
          reasonCodes: [...salience.reasonCodes, 'supersede:override-active'],
        }
      : input.scope === 'session'
        // Session scope (0.20): a working note is kept regardless of salience.
        // The gate scores novelty against the whole store, which is exactly
        // why a session's own notes ("the port is 4100", "step 3 done") came
        // back as discard and trained the agent to stop writing them. They
        // are ephemeral, carry the session id, and expire on their TTL.
        ? {
            ...salience,
            disposition: 'active' as const,
            reasonCodes: [...salience.reasonCodes, 'scope:session'],
          }
        : salience;
    result = await createNewEngram(engines, input, supersedeSalience, noveltyResult, {
      effectiveEventType,
      effectiveMemoryClass,
      supersedesId: input.supersedes,
      confidenceFloor: supersedeConfidenceFloor,
    }, prewriteEmbedding);
  }
  // A correction always reports what it did, including "nothing" (null).
  if (input.correction && !input.supersedes && result) result.correctionOf = correctionOf ?? null;
  if (trustBlocked && result) {
    result.trustBlocked = trustBlocked;
    if (result.salience) result.salience = { ...result.salience, reasonCodes: [...result.salience.reasonCodes, 'trust:no-merge'] };
  }
  } catch (e) {
    const es = `${(e as { code?: unknown })?.code ?? ''} ${(e as Error)?.message ?? ''}`;
    busyHit = /busy/i.test(es);
    reportWrite({
      totalMs: performance.now() - startTotal,
      embedMs: tEmbed,
      noveltyMs: tNovelty,
      persistMs: performance.now() - tStartCreate,
      action: 'error',
      agentId: input.agentId,
      busyHit,
    });
    throw e;
  }
  tCreate = performance.now() - tStartCreate;

  const total = performance.now() - startTotal;
  reportWrite({
    totalMs: total,
    embedMs: tEmbed,
    noveltyMs: tNovelty,
    persistMs: tCreate,
    action: result.action,
    agentId: input.agentId,
    busyHit,
  });

  if (profile) {
    // Single-line stderr log; cheap to grep, easy to disable.
    // Format: [write] action=create novelty=42.1ms create=18.3ms total=60.4ms agent=x id=y
    // eslint-disable-next-line no-console
    console.error(
      `[awm-write] action=${result.action} embed=${tEmbed.toFixed(1)}ms novelty=${tNovelty.toFixed(1)}ms create=${tCreate.toFixed(1)}ms total=${total.toFixed(1)}ms agent=${input.agentId} id=${result.engram.id}`,
    );
  }

  // 0.22 slots: a write the trust check stopped from retiring the holder must not become the
  // holder by being newest — it is kept as history, like an older fact.
  if (slotOutcome?.replaced && result.trustBlocked?.matchedId === slotOutcome.replaced.id) {
    slotHistoryOf = slotOutcome.replaced.id;
    slotOutcome = { slot: slotOutcome.slot, replaced: null, keptAsHistoryOf: slotOutcome.replaced.id };
  }
  // An older fact for a slot is kept, but as history of the current holder.
  if (slotHistoryOf && result.engram?.id && result.engram.id !== slotHistoryOf) {
    try { await store.supersedeEngram(result.engram.id, slotHistoryOf); } catch { /* history link is best-effort */ }
  }
  if (slotOutcome) result.slot = slotOutcome;
  return result;
}

/**
 * Reinforce-merge upper bound on content length (chars). When an engram's
 * merged content would exceed this, we drop the OLDEST reinforced segment(s)
 * to make room for the new one. Recency wins because later reinforces
 * usually elaborate on the topic with more specific keywords. Configurable
 * via `AWM_REINFORCE_MAX_CONTENT_LEN`.
 *
 * Default lowered to 1500 chars (~375 tokens) in v0.8.5 follow-up after
 * test:tokens showed 4000-char cap produced 3.5× baseline AWM context size
 * on concept-collision corpora (e.g. concept="${task} conversation"). 1500
 * is large enough to hold ~3–4 reinforced segments without blowing token
 * budget on recall.
 */
const REINFORCE_MAX_CONTENT_LEN = Number(process.env.AWM_REINFORCE_MAX_CONTENT_LEN ?? 1500);
const REINFORCE_SEPARATOR = '\n\n--- reinforced ---\n';

/**
 * Merge new content into an existing engram on reinforce (v0.8.5).
 *
 * Prior behavior: reinforce-on-duplicate kept ONLY the first write's
 * content. Subsequent same-concept writes bumped confidence + accessCount
 * but their content was discarded. When the new content carried valuable
 * keyword detail (later writes elaborating on the topic), that information
 * was lost — confirmed via scripts/trace-recall-divergence.ts on
 * test:tokens, where multi-turn auth-assistant content (HS256, refresh
 * tokens, 15 min, 7 day) consolidated into the FIRST auth-assistant turn's
 * content (just "I'll set up JWT auth with jsonwebtoken...") losing all
 * keyword info.
 *
 * Behavior: append the new content with a separator, unless it's already a
 * substring of the existing content (true repeat — no info gain). When the
 * projected length exceeds REINFORCE_MAX_CONTENT_LEN, drop the OLDEST
 * reinforced segment(s) until it fits. The first segment (original write)
 * is also evictable if subsequent reinforces have replaced it with more
 * specific content.
 *
 * Returns `{ merged, appended }` so callers can skip the re-embed + DB
 * update when nothing changed.
 */
function mergeReinforcedContent(existing: string, addition: string): { merged: string; appended: boolean } {
  const trimmed = (addition ?? '').trim();
  if (!trimmed) return { merged: existing, appended: false };
  // Already-covered: new content is a substring of existing — true repeat.
  if (existing.includes(trimmed)) return { merged: existing, appended: false };

  // Split into segments on the separator so we can drop oldest on overflow.
  const segments = existing.split(REINFORCE_SEPARATOR);
  segments.push(trimmed);
  let projected = segments.join(REINFORCE_SEPARATOR);

  // Drop oldest segments until the projected content fits the cap. Always
  // keep the new content (segments[last]) — if even the new addition alone
  // exceeds the cap, we keep it anyway since recency drives value.
  while (projected.length > REINFORCE_MAX_CONTENT_LEN && segments.length > 1) {
    segments.shift();
    projected = segments.join(REINFORCE_SEPARATOR);
  }
  return { merged: projected, appended: true };
}

async function reinforceMatched(
  store: EngramStore,
  matched: Engram,
  noveltyResult: NoveltyResult,
  salience: SalienceResult,
  /** The new write's content, so we can merge it into the matched engram (v0.8.5). */
  newContent: string = '',
  /** The new write's concept, used for re-embed text when content changes. */
  newConceptHint: string = '',
): Promise<WriteResult> {
  const previousConfidence = matched.confidence;
  const previousAccessCount = matched.accessCount;
  const newConfidence = Math.min(
    REINFORCE_CONFIDENCE_CEIL,
    previousConfidence + REINFORCE_CONFIDENCE_DELTA,
  );
  await store.updateConfidence(matched.id, newConfidence);
  await store.touchEngram(matched.id);

  // v0.8.5: merge new content into existing engram so reinforce-on-duplicate
  // doesn't throw away later writes' information. Re-embed the merged
  // content so semantic recall reflects the accumulated knowledge.
  let mergedContent = matched.content;
  if (newContent && process.env.AWM_REINFORCE_MERGE_CONTENT !== '0') {
    const result = mergeReinforcedContent(matched.content, newContent);
    if (result.appended) {
      mergedContent = result.merged;
      try {
        await store.updateContent(matched.id, mergedContent);
        // Re-embed the merged content so cosine recall surfaces the new
        // info. Use concept + merged-content; embedding model truncates
        // beyond 512 tokens but the topic anchor (early content) drives
        // the vector for retrieval purposes.
        const conceptForEmbed = newConceptHint || matched.concept;
        // The reinforced engram's OWN tags — `input` is not in scope here, and
        // the stored tags are the right vocabulary for the stored memory anyway.
        const newVec = await embed(buildRetrievalText(conceptForEmbed, mergedContent, matched.tags));
        await store.updateEmbedding(matched.id, newVec);
      } catch { /* merge is best-effort — confidence bump already landed */ }
    }
  }

  // Return the engram with the updated values reflected (the DB write
  // happened above; the in-memory object is one snapshot behind).
  const refreshed: Engram = {
    ...matched,
    content: mergedContent,
    confidence: newConfidence,
    accessCount: previousAccessCount + 1,
    lastAccessed: new Date(),
  };

  return {
    action: 'reinforce',
    engram: refreshed,
    salience: null,
    noveltyResult,
    reinforce: { previousConfidence, newConfidence, previousAccessCount },
  };
}

async function createNewEngram(
  engines: WritePipelineEngines,
  input: WriteInput,
  salience: SalienceResult,
  noveltyResult: NoveltyResult,
  meta: {
    effectiveEventType: SalienceEventType;
    effectiveMemoryClass: MemoryClass | undefined;
    supersedesId: string | undefined;
    /** The replacement must not stand weaker than what it replaces: the superseded
     *  engram's confidence, applied AFTER the caller/prior resolution below so a
     *  decision-kind correction of an observation still gets the decision prior. */
    confidenceFloor?: number;
  },
  /** Pre-computed embedding from performWrite (v0.8.5). If non-null, used
   *  directly + skips the post-create async embed pass. */
  prewriteEmbedding: number[] | null = null,
): Promise<WriteResult> {
  const { store, connectionEngine } = engines;

  const isLowSalience = salience.disposition === 'discard';

  // Confidence: caller wins, then disposition-aware prior, then fall back
  // to eventType prior.
  const confidence = Math.max(
    input.confidence
      ?? (isLowSalience
        ? 0.25
        : salience.disposition === 'staging'
          ? 0.40
          : CONFIDENCE_PRIORS[meta.effectiveEventType] ?? 0.45),
    meta.confidenceFloor ?? 0,
  );

  const tags = [...(input.tags ?? [])];
  if (isLowSalience && !tags.includes('low-salience')) tags.push('low-salience');

  // Which CLIENT wrote this: `client=claude-code`, `client=claude-desktop`, `client=cursor`.
  //
  // Deliberately not called `surface`: memory_whoami already reports a `surface` field
  // meaning the TRANSPORT (mcp | http), and one word for two concepts is how you lose an
  // hour six months from now. Transport is how the request arrived; client is which
  // application it arrived from.
  // AWM_CLIENT is set by the thing that launches the server (the Claude Code plugin, the
  // Desktop extension, `awm setup`), never by the caller, so it records where a memory came
  // from rather than what the writer claims.
  //
  // Captured by default rather than behind a flag, because provenance is one-way: a tag can
  // be ignored or stripped later, but the origin of a memory written without one is gone for
  // good. An explicit `client=` in the caller's tags always wins.
  const client = (process.env.AWM_CLIENT ?? '').trim();
  if (client && !tags.some(t => t.toLowerCase().startsWith('client='))) {
    tags.push(`client=${client}`);
  }

  // Auto-tag meta-tags (default-OFF, AWM_AUTOTAG=1). extractMetaTags emits
  // `entity:<ProperNoun>` and `cat:<category>` tags from concept+content. These
  // are indexed in FTS5 (→ BM25 recall boost on entity/category terms) AND feed
  // the Phase 3.7 entity-bridge boost, which is otherwise STARVED: that boost
  // explicitly skips session/speaker/turn tags, so without `entity:` tags it has
  // nothing to bridge on (inert on LoCoMo and underfed in real use). Gated +
  // additive so existing callers' tags are untouched when off.
  if (process.env.AWM_AUTOTAG === '1') {
    const existing = new Set(tags.map(t => t.toLowerCase()));
    for (const mt of extractMetaTags(input.concept, input.content)) {
      if (!existing.has(mt.toLowerCase())) { tags.push(mt); existing.add(mt.toLowerCase()); }
    }
  }

  const engram = await store.createEngram({
    agentId: input.agentId,
    concept: input.concept,
    content: input.content,
    tags,
    salience: salience.score,
    confidence,
    salienceFeatures: salience.features,
    reasonCodes: salience.reasonCodes,
    memoryClass: meta.effectiveMemoryClass,
    memoryType: input.memoryType,
    ttl: input.ttl ?? (salience.disposition === 'staging' ? DEFAULT_AGENT_CONFIG.stagingTtlMs : undefined),
    supersedes: meta.supersedesId,
    sequence: input.sequence,
    references: input.references,
    originClass: input.originClass,
    writerSession: input.writerSession,
    recipeId: input.recipeId,
    validFrom: input.validFrom,
    validTo: input.validTo,
    slot: input.slot,
    embedding: prewriteEmbedding && prewriteEmbedding.length > 0
      ? prewriteEmbedding
      : undefined,
  });

  if (salience.disposition === 'staging') {
    await store.updateStage(engram.id, 'staging');
  }

  // Entity inverted index (D9): index structured entities from tags at write
  // time. Best-effort — retrieval does not depend on it yet (D11).
  try {
    const entities = extractEntitiesFromTags(tags);
    if (entities.length > 0) await store.recordEntityMentions(engram.id, input.agentId, entities);
  } catch { /* non-fatal */ }

  // Supersession side-effects: mark the old engram, add causal edge.
  if (meta.supersedesId) {
    try {
      const oldEngram = await store.getEngram(meta.supersedesId);
      if (oldEngram) {
        await store.supersedeEngram(meta.supersedesId, engram.id);
        await store.upsertAssociation(engram.id, oldEngram.id, 0.8, 'causal', 0.9);
      }
    } catch { /* supersession is best-effort */ }
  }

  // Connection discovery — only for non-staged writes (active or low-salience).
  // Structural engrams skip connection discovery: they're event-log records,
  // not observations the agent needs to think about (0.8 Cluster A).
  //
  // v0.8.2: enqueueAndMaybeFlush queues for the next consolidation cycle
  // (cheap, no event-loop blocking). For cold-start agents (fewer than
  // AWM_CONNECTION_COLD_START_THRESHOLD active engrams, default 10), the
  // queue drains inline as a background task so the first few writes still
  // build a useful association graph before the next consolidation fires.
  const isStructural = meta.effectiveMemoryClass === 'structural';
  if ((salience.disposition === 'active' || isLowSalience) && !isStructural) {
    try { connectionEngine.enqueueAndMaybeFlush(engram.id, input.agentId); } catch { /* non-fatal */ }
  }

  // Async embed — never blocks the response, failure non-fatal.
  // Structural engrams skip embedding by default (deterministic retrieval only).
  // Caller can override by passing `embed: true` on the write input.
  //
  // v0.8.5: skip the async embed entirely when performWrite already
  // pre-computed the embedding for cosine-based novelty. The embedding
  // was passed to createEngram above; no re-embed needed.
  const alreadyEmbedded = prewriteEmbedding != null && prewriteEmbedding.length > 0;
  const shouldEmbed = (!isStructural || input.embed === true) && !alreadyEmbedded;
  if (shouldEmbed) {
    embed(buildRetrievalText(input.concept, input.content, input.tags))
      .then(async vec => {
        try { await store.updateEmbedding(engram.id, vec); } catch { /* engram may be evicted */ }
      })
      .catch(() => { /* embed failure tolerated */ });
  }

  const action: WriteAction = meta.supersedesId ? 'supersede' : 'create';
  return {
    action,
    engram,
    salience,
    noveltyResult,
    supersedeOf: meta.supersedesId ? { id: meta.supersedesId } : undefined,
  };
}
