// Copyright 2026 Robert Winter / Complete Ideas
// SPDX-License-Identifier: Apache-2.0
/**
 * Activation Pipeline — the core retrieval engine.
 *
 * Cognitive retrieval pipeline — phases as shipped (D4 honesty pass 2026-07-30;
 * default-OFF phases are marked, since operators tune from this header):
 *   -1. Coreference expansion (conditional: query contains pronouns)
 *   0. Query expansion (flan-t5-small; caller-gated, OFF on every path since
 *      0.22.1 — MCP memory_recall no longer defaults use_expansion to true.
 *      AWM_DEFAULT_EXPANSION=1 or a per-call use_expansion: true turns it on.)
 *   1. Vector embedding (bge-small 384d)
 *   2. Parallel retrieval (dual FTS5/BM25 + native vector top-K; only natural-language
 *      queries also search the stored-questions index — withQuestions, 0.22)
 *   3a. Candidate fetch — and entity-index candidate injection splices in HERE,
 *       before any scoring (DEFAULT OFF; AWM_ENTITY_INDEX_FETCH=1 — D11
 *       2026-07-30: D9 inverted-index lookup of query-named entities; injected
 *       candidates get no boost but a guaranteed rerank audition)
 *   3b. Per-candidate scoring (BM25, Jaccard, cosine floor, ACT-R decay,
 *       Hebbian boost, confidence gate — all computed TOGETHER here, not as
 *       separate later passes)
 *   3.5 Rocchio pseudo-relevance feedback (DEFAULT OFF since 2026-10-09;
 *       AWM_FEEDBACK_BM25=1 — measured at 7% of a recall for nothing, see phase 3.5)
 *   3.7 Entity-bridge boost (default ON. AWM_DISABLE_ENTITY_BRIDGE disables it —
 *       the check is for PRESENCE, not value, so =0 disables it too; unset to
 *       re-enable.)
 *   3.75 Query-conditioned entity bridge (DEFAULT OFF; AWM_QUERY_BRIDGE=1)
 *   4/5 Graph walk. A plain beam walk over Hebbian + temporal edges is the
 *       DEFAULT; the iterative SPREADING-activation variant is the opt-in
 *       (AWM_SPREAD=1 — parked after displacing-gold regressions, see D11)
 *   6. Shortlist by reciprocal-rank fusion of BM25, vector and composite ranks
 *      (0.21.1), cut at max(limit*AWM_TOPN_MULT, pool); filter into the rerank
 *      pool, max(limit*4, 32) (AWM_RERANK_POOL)
 *   7. Cross-encoder rerank, routed by query shape (src/core/query-shape.ts):
 *      ms-marco-MiniLM for keyword queries, Ettin-17m for natural-language
 *      questions; every pooled candidate (the 0.7.10 clear-winner skip was
 *      removed 2026-10-09, see phase 7a)
 *   8. Multi-channel OOD detection + agreement gate (returns nothing when < 2 of 3
 *      channels agree AND the best raw cosine is under the floor; the stricter
 *      soft/legacy abstention only when the caller passes abstentionThreshold);
 *      8c: superseded or out-of-validity memories x0.15
 *   9. Final sort, granularity, confidence attach
 *   9b. Final order. Default ON in code since 0.18 (AWM_RERANK2=0 disables).
 *       With every candidate reranked: the 0.21.1 blend of cross-encoder and
 *       fused BM25+vector rank (weight by query shape), then the 0.22.4
 *       first-place rule (src/core/blend-rule.ts; AWM_BLEND_SURE=off restores
 *       0.22.3). Otherwise rerank2's re-sort of the top window by
 *       rerankerScore x stalePenalty (src/core/rerank2.ts). The opt-in
 *       calibrated gate (AWM_ABSTAIN_GATE=calibrated) then reads the BLEND's
 *       order (gateOrder), not the first-place rule's.
 *
 *   Phase numbers are the ones used in the code below, so they can be grepped.
 *   Corrected 2026-10-09: the entity-index injection was listed as a second
 *   "3.5" (colliding with Rocchio) and placed after 3.7 though it runs inside
 *   3a; 9b was missing entirely.
 *
 * Logs activation events for eval metrics.
 */

import { classify, gateEnabled, loadModel, type GateFeatures, type SignalReport } from './abstention-gate.js';
import { randomUUID } from 'node:crypto';
import { baseLevelActivation, softplus } from '../core/decay.js';
import { rankingCount } from '../core/use-count.js';
import { strengthenAssociation, CoActivationBuffer, ValidationGatedBuffer } from '../core/hebbian.js';
import { embed, cosineSimilarity } from '../core/embeddings.js';
import { rerank, naturalRerankerActive } from '../core/reranker.js';
import { expandQuery } from '../core/query-expander.js';
import { startRecallProfile } from '../core/recall-telemetry.js';
import { computeRecallConfidence } from './confidence.js';
import type {
  Engram, ActivationResult, ActivationQuery, Association, PhaseScores, QueryMode,
} from '../types/index.js';
import type { IEngramStore as EngramStore } from '../storage/store.js';
import { reorderByReranker, rerank2Enabled, rerank2WindowSize } from '../core/rerank2.js';
import { isNaturalQuery } from '../core/query-shape.js';
import { validityState } from '../core/validity.js';
import { detectConflicts } from '../core/conflicts.js';
import { matchUses, type RecallRecord } from '../core/implicit-feedback.js';
import { DEFAULT_AGENT_CONFIG } from '../types/agent.js';

/** How many recent recalls implicit feedback remembers per process. */
const RECENT_RECALLS_MAX = 24;
/** Implicit credit is a weaker signal than an explicit rating: half the confidence boost. */
const IMPLICIT_FEEDBACK_FACTOR = 0.5;

/**
 * How hard an engram's confidence gates its composite score. The composite is
 * multiplied by `1 - k * (1 - confidence)`: k=1 is the raw confidence (the
 * behaviour before 0.20.1), k=0 removes confidence from the ranking entirely.
 *
 * Why it is compressible at all: write-time confidence is a PRIOR set by the write
 * kind (decision 0.65, observation 0.45 — write-pipeline CONFIDENCE_PRIORS), not an
 * earned quality signal, and most memories keep that prior for life. At k=1 a
 * decision-kind memory outscores an observation of identical relevance by 0.65/0.45
 * = 1.44x, so the memory that holds a measured number loses to the principle that
 * cites it. Measured on the MWA experience-pilot store (580 memories, 18 questions),
 * see docs/ and the 0.20.1 changelog. Env: AWM_CONFIDENCE_GATE_K.
 */
const CONFIDENCE_GATE_K = (() => {
  const v = Number(process.env.AWM_CONFIDENCE_GATE_K ?? NaN);
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
})();
export function confidenceGateFor(confidence: number): number {
  return 1 - CONFIDENCE_GATE_K * (1 - confidence);
}
import { buildRerankPassage, rerankTruncation, rerankWindowMode } from '../core/rerank-window.js';
import { parseTemporal, temporalEnabled, temporalBoost, type TemporalMatch } from '../core/temporal-query.js';
import { aliasTermsFor } from '../core/alias-map.js';
import { entityQueryGrams, selectEntityHitTerms } from '../core/entity-extract.js';
import { crossEncoderSure, keywordVectorWeight } from '../core/blend-rule.js';

// ─── Query-adaptive pipeline parameters ───────────────────────────

interface AdaptiveParams {
  mode: 'targeted' | 'exploratory' | 'balanced';
  textWeight: number;       // Weight for text match in composite (default 0.6)
  temporalWeight: number;   // Weight for temporal signals (default 0.4)
  decayExponentBase: number;// Base ACT-R decay exponent (default 0.5)
  zScoreGate: number;       // Z-score threshold for vector match (default 0.5)
  beamWidth: number;        // Graph walk beam width (default 15)
  hopPenalty: number;       // Graph walk hop penalty (default 0.3)
}

const ADAPTIVE_PRESETS: Record<'targeted' | 'exploratory' | 'balanced', AdaptiveParams> = {
  targeted: {
    mode: 'targeted',
    textWeight: 0.75,       // Heavy BM25/keyword emphasis
    temporalWeight: 0.25,
    decayExponentBase: 0.6, // Stronger decay — recent exact matches matter more
    zScoreGate: 0.8,        // Strict vector gate — only strong semantic matches
    beamWidth: 3,           // Narrow beam — don't wander
    hopPenalty: 0.2,        // Steeper hop penalty
  },
  exploratory: {
    mode: 'exploratory',
    textWeight: 0.4,        // Lower BM25 weight
    temporalWeight: 0.6,    // Lean on temporal/associative signals
    decayExponentBase: 0.3, // Weaker decay — surface older memories
    zScoreGate: 0.3,        // Relaxed vector gate — cast wider net
    beamWidth: 20,          // Wide beam — explore associations
    hopPenalty: 0.4,        // Gentler hop penalty
  },
  balanced: {
    mode: 'balanced',
    textWeight: 0.6,
    temporalWeight: 0.4,
    decayExponentBase: 0.5,
    zScoreGate: 0.5,
    beamWidth: 15,
    hopPenalty: 0.3,
  },
};

/**
 * Classify a query as targeted, exploratory, or balanced.
 *
 * Targeted signals: identifiers (PROJ-123, camelCase, snake_case, UUIDs),
 * short queries (< 8 words), quoted strings, file paths.
 *
 * Exploratory signals: question words, long queries (> 15 words),
 * vague modifiers ("general", "overview", "about", "related to").
 */
function classifyQuery(context: string): 'targeted' | 'exploratory' | 'balanced' {
  const words = context.split(/\s+/).filter(w => w.length > 0);
  const wordCount = words.length;
  const lower = context.toLowerCase();

  let targetedScore = 0;
  let exploratoryScore = 0;

  // Identifier patterns
  if (/[A-Z]+-\d+/.test(context)) targetedScore += 2;          // PROJ-123
  if (/[a-z][A-Z]/.test(context)) targetedScore += 1;          // camelCase
  if (/\w+_\w+/.test(context)) targetedScore += 1;             // snake_case
  if (/[0-9a-f]{8}-[0-9a-f]{4}/.test(lower)) targetedScore += 2; // UUID fragment
  if (/["']/.test(context)) targetedScore += 1;                 // Quoted strings
  if (/[\/\\]/.test(context)) targetedScore += 1;               // File paths
  if (/\.\w{1,4}$/.test(context.trim())) targetedScore += 1;   // File extensions

  // Short queries are usually targeted
  if (wordCount <= 5) targetedScore += 2;
  else if (wordCount <= 8) targetedScore += 1;

  // Question words / exploratory modifiers
  if (/^(what|how|why|when|where|who|which|can|does|is|are)\b/i.test(context)) exploratoryScore += 1;
  if (/\b(overview|general|about|related|similar|like|broad|concept|idea|approach|strategy)\b/i.test(lower)) exploratoryScore += 1;
  if (/\b(any|all|everything|anything)\b/i.test(lower)) exploratoryScore += 1;

  // Long queries are usually exploratory
  if (wordCount > 15) exploratoryScore += 2;
  else if (wordCount > 10) exploratoryScore += 1;

  const diff = targetedScore - exploratoryScore;
  if (diff >= 2) return 'targeted';
  if (diff <= -2) return 'exploratory';
  return 'balanced';
}

function resolveAdaptiveParams(query: ActivationQuery): AdaptiveParams {
  const mode = query.mode ?? 'auto';
  if (mode !== 'auto') return ADAPTIVE_PRESETS[mode];
  const classified = classifyQuery(query.context);
  return ADAPTIVE_PRESETS[classified];
}

/**
 * Common English stopwords — filtered from similarity calculations.
 * These words carry no semantic signal for memory retrieval.
 */
const STOPWORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had',
  'her', 'was', 'one', 'our', 'out', 'has', 'have', 'been', 'from', 'that',
  'this', 'with', 'they', 'will', 'each', 'make', 'like', 'then', 'than',
  'them', 'some', 'what', 'when', 'where', 'which', 'who', 'how', 'use',
  'into', 'does', 'also', 'just', 'more', 'over', 'such', 'only', 'very',
  'about', 'after', 'being', 'between', 'could', 'during', 'before',
  'should', 'would', 'their', 'there', 'these', 'those', 'through',
  'because', 'using', 'other',
]);

function tokenize(text: string): Set<string> {
  return new Set(
    text.toLowerCase()
      .split(/\s+/)
      .filter(w => w.length > 2 && !STOPWORDS.has(w))
  );
}

/**
 * Jaccard similarity between two word sets: |intersection| / |union|
 */
function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const w of a) {
    if (b.has(w)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

let rerankFailureReported = false;

export class ActivationEngine {
  private store: EngramStore;
  private coActivationBuffer: CoActivationBuffer;
  readonly validationGate: ValidationGatedBuffer;

  constructor(store: EngramStore) {
    this.store = store;
    this.coActivationBuffer = new CoActivationBuffer(50);
    this.validationGate = new ValidationGatedBuffer();
  }

  /**
   * Activate — retrieve the most cognitively relevant engrams for a context.
   */
  async activate(query: ActivationQuery): Promise<ActivationResult[]> {
    const startTime = performance.now();
    const prof = startRecallProfile();
    const limit = query.limit ?? 10;
    const minScore = query.minScore ?? 0.01; // Default: filter out zero-relevance results
    const useReranker = query.useReranker ?? true;
    // Default OFF (rerank-only): query expansion ~doubles recall latency (it inflates the rerank
    // candidate pool) for no measured accuracy gain — validated no-regression on LoCoMo
    // (overall 22.8→22.7, adversarial 73.5→73.4), the 4-suite eval (identical), and the MWA
    // gauntlet. Callers can still opt in per-query (useExpansion:true); AWM_DEFAULT_EXPANSION=1
    // restores expansion-by-default globally as an escape hatch.
    const useExpansion = query.useExpansion ?? process.env.AWM_DEFAULT_EXPANSION === '1';
    const abstentionThreshold = query.abstentionThreshold ?? 0;
    const requireConfidence = query.requireConfidence ?? 0;
    const adaptive = resolveAdaptiveParams(query);

    // Resolve workspace scope: if workspace is set, search across all agents in that workspace
    prof.begin('agents');
    const agentIds = query.workspace
      ? await this.store.getWorkspaceAgentIds(query.agentId, query.workspace)
      : [query.agentId];
    prof.end('agents');
    const isWorkspaceScoped = agentIds.length > 1;

    // ── Phase -2: temporal expression ──
    // Nothing downstream parses dates, so "from last Thursday" was being spent
    // as ordinary BM25 tokens: diluting the subject terms and matching `date=`
    // tags corpus-wide. Measured on the real store, adding a temporal cue COST
    // 3-8pp of success@1 — the most selective thing the user said was a
    // penalty. Stripping it recovers that; the window then PREFERS (never
    // filters) candidates from the implied period. Oracle ceiling is +36.6pp.
    let queryContext = query.context;
    let temporal: TemporalMatch | null = null;
    if (temporalEnabled()) {
      temporal = parseTemporal(query.context, query.asOf ?? Date.now());
      // Strict no-op when nothing matched, and never strip the query to nothing.
      if (temporal && temporal.stripped.trim().length >= 3) {
        queryContext = temporal.stripped;
      } else if (temporal) {
        temporal = null;
      }
    }
    const pronounPattern = /\b(she|he|they|her|his|him|their|it|that|this|there)\b/i;
    if (pronounPattern.test(queryContext)) {
      prof.begin('pronounEntities');
      try {
        // Bounded in SQL. This used to load EVERY active engram to pick five
        // tag words — 280ms median on 2.1% of real prompts. See
        // EngramStore.getTopAccessedTags and docs/recall-latency.md.
        const recentEntities = (await this.store.getTopAccessedTags(agentIds, 10, 'active'))
          .flat()
          .filter(t => t.length >= 3 && !/^(session-|low-|D\d)/.test(t))
          .filter((v, i, a) => a.indexOf(v) === i)
          .slice(0, 5);
        if (recentEntities.length > 0) {
          queryContext = `${queryContext} ${recentEntities.join(' ')}`;
        }
      } catch { /* non-fatal */ }
    }

    prof.end('pronounEntities');
    // Phase 0: Query expansion — add related terms to improve BM25 recall
    let searchContext = queryContext;

    // Project-dialect aliases. Added to the BM25 SEARCH STRING ONLY — never to
    // `queryTokens`, which drives textMatch scoring below. That scope IS
    // guardrail 4 ("require at least one original query term"): a candidate
    // matching only alias terms arrives with near-zero textMatch and is dropped
    // by the existing minScore gate, while one that also matches an original
    // term scores normally. Aliases buy REACH; original terms still decide
    // RELEVANCE, so a hub alias cannot drag an irrelevant memory to the top.
    const aliasAdded = aliasTermsFor(queryContext);
    if (aliasAdded.length > 0) searchContext = `${searchContext} ${aliasAdded.join(' ')}`;
    prof.begin('expansion');
    if (useExpansion) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // Expand the query, then put the alias terms back: assigning the expansion straight to
        // searchContext dropped them (fixed 0.22.1).
        const expanded = await Promise.race([
          expandQuery(queryContext),
          new Promise<string>((_, reject) => { timer = setTimeout(() => reject(new Error('expansion timeout')), 5000); }),
        ]);
        searchContext = aliasAdded.length > 0 ? `${expanded} ${aliasAdded.join(' ')}` : expanded;
      } catch {
        // Expansion unavailable or timed out — use original query
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    prof.end('expansion');
    // Phase 1: Embed query for vector similarity (uses coref-expanded context)
    let queryEmbedding: number[] | null = null;
    prof.begin('embed');
    try {
      queryEmbedding = await embed(queryContext);
    } catch {
      // Embedding unavailable — fall back to text-only matching
    }
    prof.end('embed');

    // Phase 2: Parallel retrieval — dual BM25 + all active engrams
    // Two-pass BM25: (1) keyword-stripped query for precision, (2) expanded query for recall.
    // Uses queryContext, not query.context: temporal words must not reach BM25.
    prof.begin('bm25');
    const keywordQuery = Array.from(tokenize(queryContext)).join(' ');
    // 0.22: questions stored with memories serve natural phrasing; a keyword-shaped lookup
    // searches without them (src/storage/sqlite.ts Bm25SearchOptions).
    const naturalQuery = isNaturalQuery(query.context ?? '');
    const bm25Opts = { withQuestions: naturalQuery };
    const bm25Keyword = keywordQuery.length > 2
      ? await this.store.searchBM25WithRankMultiAgent(agentIds, keywordQuery, limit * 3, bm25Opts)
      : [];
    const bm25Expanded = await this.store.searchBM25WithRankMultiAgent(agentIds, searchContext, limit * 3, bm25Opts);
    prof.end('bm25');

    // Merge: take the best BM25 score per engram from either pass
    const bm25ScoreMap = new Map<string, number>();
    const bm25EngramMap = new Map<string, any>();
    // excludeIds: calibration's held-out probes recall as if these memories were never stored.
    const excluded = query.excludeIds?.length ? new Set(query.excludeIds) : null;
    for (const r of [...bm25Keyword, ...bm25Expanded]) {
      if (excluded?.has(r.engram.id)) continue;
      const existing = bm25ScoreMap.get(r.engram.id) ?? 0;
      if (r.bm25Score > existing) {
        bm25ScoreMap.set(r.engram.id, r.bm25Score);
        bm25EngramMap.set(r.engram.id, r.engram);
      }
    }
    const bm25Ranked = Array.from(bm25EngramMap.entries()).map(([id, engram]) => ({
      engram, bm25Score: bm25ScoreMap.get(id) ?? 0,
    }));

    // Phase 3 — Two-pass fetch (0.7.9+):
    //   Pass 1: slim fetch (id, concept, embedding only) for ALL active engrams.
    //           Used for cosine sim + adaptive z-score stats + cheap pool filter.
    //   Pass 2: full fetch ONLY on the survivors that pass the filter.
    //
    // AWM 0.8.x — Native vector search refactor (2026-05-25): the prior slim
    // fetch path materialized ALL active engrams (id + concept + embedding)
    // for in-process cosine + z-score gating. On PGlite that meant parsing
    // 11K embedding vectors per recall (~200-500ms). Replaced with native
    // vector search: PGlite uses pgvector + ivfflat (O(log N)); SQLite uses
    // its slim cache + JS cosine (same as before but encapsulated). Z-score
    // normalization is replaced with a mode-adaptive raw-cosine floor —
    // simpler, faster, model-tuned for BGE-small embeddings.
    // D4 (2026-07-30): AWM_DISABLE_POOL_FILTER=1 was documented since 0.7.x but
    // never implemented after the 0.8.x native-vector refactor absorbed the
    // pool pre-filter. Honor its documented semantics: score ALL active
    // candidates (no top-K cut, no similarity floor).
    const POOL_FILTER_DISABLED = process.env.AWM_DISABLE_POOL_FILTER === '1';
    const VECTOR_TOP_K = POOL_FILTER_DISABLED ? Number.MAX_SAFE_INTEGER : Math.max(50, limit * 5);

    // Tokenize query once (used by scoring)
    const queryTokens = tokenize(queryContext);

    // Phase 3a: native vector search across agents — top-K by cosine.
    // Apply a candidate floor — BGE-small unit-norm vectors typically cluster
    // around 0.30-0.40 even for unrelated text, so we need a floor that
    // distinguishes "related" from "noise" without throwing out genuine
    // related-but-not-identical matches.
    //
    // Tuning: targeted=0.40, exploratory=0.30. Earlier 0.55/0.45 floors were
    // too aggressive — they dropped Recall@5 on the 200-fact eval corpus
    // from 0.80 → 0.46 (verified 2026-05-26). BGE-small cosines for genuine
    // related matches commonly land 0.42-0.55, so a 0.55 floor cut them
    // entirely. The vectorMatch scoring floor (0.50 targeted / 0.35 exploratory)
    // still suppresses low-confidence matches in the final score.
    // Env override: AWM_SIM_CANDIDATE_FLOOR_TARGETED, AWM_SIM_CANDIDATE_FLOOR_EXPLORATORY.
    const SIM_CANDIDATE_FLOOR = POOL_FILTER_DISABLED ? -1 : (adaptive.zScoreGate > 0.5
      ? Number(process.env.AWM_SIM_CANDIDATE_FLOOR_TARGETED ?? 0.40)
      : Number(process.env.AWM_SIM_CANDIDATE_FLOOR_EXPLORATORY ?? 0.30));
    const rawCosineSims = new Map<string, number>();
    const vectorHits: Engram[] = [];
    if (queryEmbedding) {
      for (const aid of agentIds) {
        try {
          prof.begin('vector');
          const hits = await this.store.searchByVector(aid, queryEmbedding, VECTOR_TOP_K);
          prof.end('vector');
          for (const h of hits) {
            // pgvector cosine distance: 0 = identical, 2 = opposite.
            // For unit-norm BGE vectors, distance ≈ 1 - cosineSimilarity.
            const sim = 1 - h.distance;
            // pgvector returns sorted ASC by distance (DESC by sim) — break once
            // we drop below the candidate floor; all subsequent hits will too.
            if (sim < SIM_CANDIDATE_FLOOR) break;
            if (excluded?.has(h.engram.id)) continue;
            if (!rawCosineSims.has(h.engram.id)) {
              rawCosineSims.set(h.engram.id, sim);
              vectorHits.push(h.engram);
            }
          }
        } catch {
          // Vector search unavailable — fall back to BM25-only ranking
        }
      }
    }

    // Survivors = BM25 candidates ∪ vector candidates.
    // The slim-fetch jaccard-fallback path is dropped: in practice it surfaced
    // <1% of candidates that BM25 + vector missed, and on PGlite cost more
    // than the candidates were worth. Concept jaccard signal still contributes
    // via textMatch in scoring.
    const survivorIds = new Set<string>();
    for (const r of bm25Ranked) survivorIds.add(r.engram.id);
    for (const e of vectorHits) survivorIds.add(e.id);

    // Hydrate full engrams. BM25 and vector hits arrive pre-hydrated; nothing
    // else needs fetching in the normal path.
    const candidateMap = new Map<string, Engram>();
    for (const r of bm25Ranked) candidateMap.set(r.engram.id, r.engram);
    for (const e of vectorHits) candidateMap.set(e.id, e);
    let candidates = Array.from(candidateMap.values());

    // Filter by memory type if specified
    if (query.memoryType) {
      candidates = candidates.filter(e => e.memoryType === query.memoryType);
    }

    // ── ENTITY-AWARE CANDIDATE FETCH (2026-06, fixes the buried 2-hop / sparse-cue gap) ──
    // A query like "codename for my main project" strongly recalls "main project = Atlas" but the
    // ANSWER ("Atlas codename = Magpie") is a different-vocabulary attribute fact that falls out
    // of the candidate pool — and rerank can't rescue what isn't in the pool. AWM doesn't form
    // entity-co-occurrence edges, so graph-walk can't bridge it either. Fix: from the strongest
    // seeds, pull the proper-noun ENTITIES that aren't already in the query, run ONE cheap local
    // BM25 pass on them, and add the hits to the candidate pool. RECALL-ONLY: these only become
    // candidates the reranker can consider — the final top-K stays rerank-gated, so this never
    // surfaces facts you don't need (preserves AWM's precision-first design). Fast (one BM25
    // call), local (no network/LLM), capped. DEFAULT-OFF (opt-in AWM_ENTITY_FETCH=1): verified
    // recall-only pool-injection is INSUFFICIENT at scale — the buried fact enters the pool but
    // still ranks below distractors against the vocab-mismatched original query, and a ranking
    // boost would trade precision (against AWM's precision-first design). The design-aligned fix
    // is HARNESS-side multi-hop decomposition (LLM chains sequential single-hop recalls). Kept
    // opt-in for future spreading-activation experiments.
    if (process.env.AWM_ENTITY_FETCH === '1' && candidates.length > 0) {
      const ENT_SEEDS = Number(process.env.AWM_ENTITY_FETCH_SEEDS ?? 5);
      const ENT_CAP = Number(process.env.AWM_ENTITY_FETCH_CAP ?? 30);
      const STOPCAPS = new Set(['my', 'the', 'a', 'an', 'i', 'we', 'you', 'he', 'she', 'it', 'they', 'this', 'that', 'what', 'when', 'where', 'who', 'why', 'how', 'is', 'are', 'was', 'were', 'do', 'does', 'project', 'account', 'codename', 'name', 'team', 'main', 'internal']);
      const seeds = candidates
        .map(e => ({ e, s: Math.max(bm25ScoreMap.get(e.id) ?? 0, rawCosineSims.get(e.id) ?? 0) }))
        .sort((a, b) => b.s - a.s).slice(0, ENT_SEEDS);
      const ents = new Set<string>();
      for (const { e } of seeds) {
        for (const match of `${e.concept} ${e.content}`.matchAll(/\b[A-Z][A-Za-z]{2,}\b/g)) {
          const w = match[0]; const lw = w.toLowerCase();
          if (!queryTokens.has(lw) && !STOPCAPS.has(lw)) ents.add(w);
        }
      }
      if (ents.size > 0) {
        try {
          prof.begin('entityBridge');
          const entHits = await this.store.searchBM25WithRankMultiAgent(agentIds, Array.from(ents).slice(0, 8).join(' '), ENT_CAP);
          prof.end('entityBridge');
          let added = 0;
          for (const h of entHits) {
            if (added >= ENT_CAP) break;
            const n = h.engram;
            if (candidateMap.has(n.id)) continue;
            if (n.stage !== 'active' || (n as any).retracted || n.supersededBy) continue;
            if (query.memoryType && n.memoryType !== query.memoryType) continue;
            candidateMap.set(n.id, n);
            bm25ScoreMap.set(n.id, Math.max(bm25ScoreMap.get(n.id) ?? 0, h.bm25Score)); // scoring sees it
            added++;
          }
          if (added > 0) candidates = Array.from(candidateMap.values());
        } catch { /* best-effort: entity fetch never breaks recall */ }
      }
    }

    // ── D11 (2026-07-30): ENTITY-INDEX CANDIDATE INJECTION (default-OFF, AWM_ENTITY_INDEX_FETCH=1) ──
    // The D9 inverted index resolves query-NAMED entities ("Avery", "ticket 10002") to every
    // engram indexed under them — deterministic exact lookup, immune to embedding/BM25 vocabulary
    // mismatch. Injected candidates get NO score boost; instead they are GUARANTEED a rerank
    // audition (exempt from the topN cut, the minScore pool filter and the rerank-pool slice)
    // and the cross-encoder alone decides whether they surface. The fourth exemption, from the
    // clear-winner rerank skip, went away with that branch on 2026-10-09 — the reranker is now
    // unconditional, so an injected candidate is always auditioned.
    // This is the guarded successor to AWM_ENTITY_FETCH above, whose failure mode was measured:
    // injected gold entered the pool but was cut before the reranker ever scored it. Bounded
    // (AWM_ENTITY_INDEX_CAP, default 12) so the audition costs at most one extra rerank batch.
    const injectedIds = new Set<string>();
    // AWM_ENTITY_ALIAS_PASSAGE (with AWM_ENTITY_ALIAS_MATCH): the question phrase that named each
    // memory's entity, appended to that memory's rerank passage. The cross-encoder reads only the
    // passage, so without it "jenna" cannot connect to a memory that says "the events manager".
    const nameTermsById = new Map<string, string[]>();
    const entityIndexFetch = process.env.AWM_ENTITY_INDEX_FETCH === '1';
    // 0.22.3 (AWM_ENTITY_ALIAS_MATCH=1, default OFF): lowercase names. The capitalised-word path
    // below never produces a term for "the gala", "the hotel" or "jenna", which is why the
    // 2026-10-03 NovelForge measurement saw no change with the index on. This path takes
    // lowercase 1-3 word n-grams from the question and matches them EXACTLY against the
    // agent's aliases and indexed entity values, then feeds the entities into the same
    // guaranteed-audition path (no score boost, same cap). Exact, not substring: "park"
    // must not reach "jenna park", "park street" and "parking".
    const entityAliasMatch = process.env.AWM_ENTITY_ALIAS_MATCH === '1';
    if (entityIndexFetch || entityAliasMatch) {
      try {
        const IDX_CAP = Number(process.env.AWM_ENTITY_INDEX_CAP ?? 12);
        const exactEntities: string[] = [];
        let exactTerms = new Map<string, string[]>();
        if (entityAliasMatch) {
          prof.begin('entityAliasMatch');
          const grams = entityQueryGrams(query.context);
          const hits = grams.length > 0 ? await this.store.matchEntityTerms(grams, agentIds) : [];
          prof.end('entityAliasMatch');
          // Name-like keys only for bare values, longest name wins (see selectEntityHits).
          exactTerms = selectEntityHitTerms(hits);
          exactEntities.push(...exactTerms.keys());
        }
        const IDX_QSTOP = new Set(['what', 'who', 'when', 'where', 'why', 'how', 'which', 'whose',
          'the', 'this', 'that', 'and', 'but', 'for', 'did', 'does', 'is', 'are', 'was', 'were',
          'tell', 'about', 'they', 'them', 'write', 'reply', 'list', 'please', 'remember', 'confirm']);
        const terms = new Set<string>();
        if (entityIndexFetch) {
          for (const m of query.context.matchAll(/\b[A-Z][A-Za-z]{2,}\b/g)) {
            const w = m[0].toLowerCase();
            if (!IDX_QSTOP.has(w)) terms.add(w);
          }
          for (const m of query.context.matchAll(/\b\d{4,}\b/g)) terms.add(m[0]); // bare ids: tickets, members, events
        }
        // The exact lowercase matches go first, as one group; the substring path follows.
        const entityGroups: Array<() => Promise<string[]>> = [];
        if (exactEntities.length > 0) entityGroups.push(async () => exactEntities);
        for (const term of Array.from(terms).slice(0, 4)) {
          entityGroups.push(async () => {
            prof.begin('entitySearch');
            const found = await this.store.searchEntities(term, 6, agentIds);
            prof.end('entitySearch');
            return found;
          });
        }
        let added = 0;
        for (const group of entityGroups) {
          if (added >= IDX_CAP) break;
          const entities = await group();
          for (const entity of entities) {
            if (added >= IDX_CAP) break;
            for (const agentId of agentIds) {
              if (added >= IDX_CAP) break;
              for (const id of await this.store.getEngramIdsByEntity(entity, agentId)) {
                if (added >= IDX_CAP) break;
                if (injectedIds.has(id)) continue;
                // Already a candidate via BM25/vector? Still VOUCH for it: a weak in-pool
                // candidate the index confirms would otherwise die at the minScore/topN
                // cuts unguarded. The audition guarantee is about the index match, not
                // about how the candidate entered the pool.
                const inPool = candidateMap.get(id);
                const named = exactTerms.get(entity);
                if (inPool) {
                  if (inPool.stage === 'active' && !(inPool as any).retracted && !inPool.supersededBy) {
                    injectedIds.add(id); added++;
                    if (named && !nameTermsById.has(id)) nameTermsById.set(id, named);
                  }
                  continue;
                }
                prof.begin('entityFetch');
                const n = await this.store.getEngram(id);
                prof.end('entityFetch');
                if (!n || n.stage !== 'active' || (n as any).retracted || n.supersededBy) continue;
                if (query.memoryType && n.memoryType !== query.memoryType) continue;
                candidateMap.set(id, n);
                injectedIds.add(id);
                added++;
                if (named && !nameTermsById.has(id)) nameTermsById.set(id, named);
              }
            }
          }
        }
        if (added > 0) candidates = Array.from(candidateMap.values());
      } catch { /* index injection never breaks recall */ }
    }

    if (candidates.length === 0) return [];

    // Phase 3b: Score each candidate with per-phase breakdown
    // Candidates are already filtered (the slim-pool filter ran before hydration).
    //
    // Optimization (0.7.12+): the scoring loop only reads `count` and `sumWeight`
    // from associations. Use a SQL aggregate (GROUP BY) to fetch scalar stats
    // instead of materializing thousands of Association objects. Phase-breakdown
    // (post-0.7.10) showed this saves ~200ms (222ms → ~20ms).
    //
    // Graph walk still needs full Association objects, but it operates on the
    // top-N (~30 candidates) — its on-demand `getAssociationsFor` lookups are
    // cheap (<5ms total).
    prof.note('candidates', candidates.length);
    prof.begin('assocStats');
    const assocStats = await this.store.getAssociationStatsForBatch(candidates.map(e => e.id));
    prof.end('assocStats');
    // 0.14.4: decay clock is overridable (query.now) so evals against a frozen
    // snapshot are reproducible across days. See ActivationQuery.now.
    const nowMs = query.now ?? Date.now();
    prof.begin('scoring');
    const scored = candidates.map(engram => {
      const ageDays = (nowMs - engram.createdAt.getTime()) / (1000 * 60 * 60 * 24);
      const stats = assocStats.get(engram.id) ?? { count: 0, sumWeight: 0 };

      // --- Text relevance (keyword signals) ---

      // Signal 1: BM25 continuous score (0-1, from FTS5 rank)
      const bm25Score = bm25ScoreMap.get(engram.id) ?? 0;

      // Signal 2: Jaccard similarity with stopword filtering
      const conceptTokens = tokenize(engram.concept);
      const contentTokens = tokenize(engram.content);
      const conceptJaccard = jaccard(queryTokens, conceptTokens);
      const contentJaccard = jaccard(queryTokens, contentTokens);
      const jaccardScore = 0.6 * conceptJaccard + 0.4 * contentJaccard;

      // Signal 3: Concept exact match bonus (up to 0.3)
      const conceptOverlap = conceptTokens.size > 0
        ? [...conceptTokens].filter(w => queryTokens.has(w)).length / conceptTokens.size
        : 0;
      const conceptBonus = conceptOverlap * 0.3;

      const keywordMatch = Math.min(Math.max(bm25Score, jaccardScore) + conceptBonus, 1.0);

      // --- Vector similarity (semantic signal) ---
      // AWM 0.8.x: model-tuned raw-cosine floor in place of z-score normalization.
      // For BGE-small unit-norm vectors: unrelated ~0.3, related 0.5-0.7, near-duplicate 0.85+.
      // Floor adapts to query mode: targeted=0.50 (stricter), exploratory=0.35 (looser).
      let vectorMatch = 0;
      const rawSim = rawCosineSims.get(engram.id);
      if (rawSim !== undefined && rawSim > 0) {
        const SIM_FLOOR = adaptive.zScoreGate > 0.5
        ? Number(process.env.AWM_SIM_FLOOR_TARGETED ?? 0.50)
        : Number(process.env.AWM_SIM_FLOOR_EXPLORATORY ?? 0.35);
        if (rawSim > SIM_FLOOR) {
          // Map [SIM_FLOOR, 1.0] → [0, 1] linearly with cap at 1.0.
          vectorMatch = Math.min(1, (rawSim - SIM_FLOOR) / (0.95 - SIM_FLOOR));
        }
      }

      // Combined text match: weighted blend of keyword and vector signals.
      // BM25 is better at lexical discrimination; vector is better at semantic matching.
      // When both are non-zero, blend favors the stronger signal with a boost.
      const textMatch = keywordMatch > 0 && vectorMatch > 0
        ? 0.5 * Math.max(keywordMatch, vectorMatch) + 0.3 * Math.min(keywordMatch, vectorMatch) + 0.2 * (keywordMatch * vectorMatch)
        : Math.max(keywordMatch, vectorMatch);

      // --- Temporal signals ---

      // ACT-R decay — confidence + replay modulated (synaptic tagging)
      // High-confidence memories decay slower. Heavily-accessed memories also resist decay.
      // Base exponent adapts to query mode: targeted (0.6) decays harder, exploratory (0.3) preserves older memories.
      const confMod = 0.2 * Math.max(0, (engram.confidence - 0.5) / 0.5);
      const rankCount = rankingCount(engram);   // returns by default; recalls that were used with AWM_RANK_COUNT=used (0.22.6)
      const replayMod = Math.min(0.1, 0.05 * Math.log1p(rankCount));
      const decayExponent = Math.max(0.2, adaptive.decayExponentBase - confMod - replayMod);
      const decayScore = baseLevelActivation(rankCount, ageDays, decayExponent);

      // Hebbian boost from associations — capped to prevent popular memories
      // from dominating regardless of query relevance
      const rawHebbian = stats.count > 0 ? stats.sumWeight / stats.count : 0;
      const hebbianBoost = Math.min(rawHebbian, 0.5);

      // Centrality signal — well-connected memories (high weighted degree)
      // get a small boost. This makes consolidation edges matter for retrieval.
      // Log-scaled to prevent hub domination: 10 edges ≈ 0.05 boost, 50 ≈ 0.08
      const centralityBoost = stats.count > 0
        ? Math.min(0.1, 0.03 * Math.log1p(stats.sumWeight))
        : 0;

      // Confidence gate — multiplicative quality signal, compressed by
      // CONFIDENCE_GATE_K (see confidenceGateFor): at k=1 it is the raw confidence.
      const confidenceGate = confidenceGateFor(engram.confidence);

      // Feedback bonus — memories confirmed useful via explicit feedback get a
      // direct additive boost. Models how a senior dev "just knows" certain things
      // are important. Confidence > 0.6 means at least 2+ positive feedbacks.
      // Scales: conf 0.6→0.03, 0.7→0.06, 0.8→0.09, 1.0→0.15
      const feedbackBonus = engram.confidence > 0.55
        ? Math.min(0.15, 0.3 * Math.max(0, engram.confidence - 0.5))
        : 0;

      // --- Composite score: relevance-gated additive ---
      // Text/temporal weights adapt to query mode: targeted (0.75/0.25), exploratory (0.4/0.6).
      const temporalNorm = Math.min(softplus(decayScore + hebbianBoost), 3.0) / 3.0;
      const relevanceGate = textMatch > 0.1 ? textMatch : 0.0; // Proportional gate
      let composite = (adaptive.textWeight * textMatch + adaptive.temporalWeight * temporalNorm * relevanceGate + centralityBoost * relevanceGate + feedbackBonus * relevanceGate) * confidenceGate;
      // In-window preference — applied in the MAIN scoring pass, which is what
      // decides the topN cut. (An earlier version of this sat in the Rocchio
      // feedback re-search branch and therefore did nothing: it only ever saw
      // candidates that path newly discovered. Same trap as D11's boost-vs-
      // inject finding — a boost can only reorder what is already a candidate.)
      // Additive and scaled by textMatch, so a temporally-plausible memory
      // rises while a subject-irrelevant one cannot be dragged in on date
      // alone; out-of-window memories stay reachable on subject strength.
      if (temporal) {
        const createdMs = engram.createdAt.getTime();
        if (createdMs >= temporal.from && createdMs < temporal.to) {
          composite += temporalBoost() * Math.max(textMatch, 0.15);
        }
      }

      const phaseScores: PhaseScores = {
        textMatch,
        vectorMatch,
        decayScore,
        hebbianBoost,
        graphBoost: 0, // Filled in phase 5
        confidenceGate,
        composite,
        rerankerScore: 0, // Filled in phase 7
      };

      // associations: empty in 0.7.12+ — graph walk lazy-fetches per engram on demand
      return { engram, score: composite, phaseScores, associations: [] as Association[] };
    });
    prof.end('scoring');

    // Phase 3.5: Rocchio pseudo-relevance feedback — expand query with top result terms
    // then re-search BM25 to find candidates that keyword search missed.
    //
    // DEFAULT OFF since 2026-10-09. `AWM_FEEDBACK_BM25=1` restores it.
    //
    // It ran on 100% of queries and cost 6.7-7.0% of every warm recall (35-41ms
    // mean, plus a getAssociationsFor per newly discovered candidate on 71-79%
    // of them). What it bought had never been measured. Across three suites and
    // 950 queries it is (arrow reads ON -> OFF):
    //
    //   identifier n=300   s@1 92.7 -> 93.0   s@5 96.7 -> 97.0   silence 90.0 -> 90.0
    //   topic      n=450   s@1 92.0 -> 92.2   s@5 96.7 -> 96.9   silence 90.0 -> 90.0
    //   public     n=200   s@1 56.0 -> 56.0   s@5 61.5 -> 61.5   silence  100 ->  100
    //
    // Three gold ranks move in 950 queries, and two of the three move in the
    // wrong direction for the pass — which is the shape you would expect, since
    // it can only ADD candidates and an added candidate can only displace. The
    // public corpus is the decisive row: it is the only suite with real recall
    // headroom (s@5 61.5%), and there the pass is INERT per query, not merely
    // equal in aggregate — 0 of 200 queries differ in gold rank, top-1 identity
    // or top-1 score, against an ON-vs-ON determinism check that is also 0.
    //
    // Scope that to THIS implementation before concluding anything about the
    // technique: the expansion terms are the first five novel tokens in DOCUMENT
    // ORDER (a Set populated by iterating the top-3 contents), not the top five
    // by weight, and they come mostly from the top-1 result. A weighted term
    // selection is a different experiment and might well pay.
    const preSorted = scored.sort((a, b) => b.score - a.score);
    const feedbackEnabled = process.env.AWM_FEEDBACK_BM25 === '1';
    const topForFeedback = feedbackEnabled
      ? preSorted.slice(0, 3).filter(r => r.phaseScores.textMatch > 0.1)
      : [];
    if (topForFeedback.length > 0) {
      const feedbackTerms = new Set<string>();
      for (const item of topForFeedback) {
        const tokens = tokenize(item.engram.content);
        for (const t of tokens) {
          if (!queryTokens.has(t) && t.length >= 4) feedbackTerms.add(t);
        }
      }
      // Take top 5 feedback terms and re-search
      const extraTerms = Array.from(feedbackTerms).slice(0, 5).join(' ');
      if (extraTerms) {
        prof.begin('feedbackBM25');
        const feedbackBM25 = await this.store.searchBM25WithRankMultiAgent(agentIds, `${searchContext} ${extraTerms}`, limit * 2);
        prof.end('feedbackBM25');
        for (const r of feedbackBM25) {
          if (!candidateMap.has(r.engram.id)) {
            candidateMap.set(r.engram.id, r.engram);
            // Score the new candidate
            const engram = r.engram;
            const ageDays = (nowMs - engram.createdAt.getTime()) / (1000 * 60 * 60 * 24);
            prof.begin('feedbackAssoc');
            const associations = await this.store.getAssociationsFor(engram.id);
            prof.end('feedbackAssoc');
            const cTokens = tokenize(engram.concept);
            const ctTokens = tokenize(engram.content);
            const cJac = jaccard(queryTokens, cTokens);
            const ctJac = jaccard(queryTokens, ctTokens);
            const jSc = 0.6 * cJac + 0.4 * ctJac;
            const cOvlp = cTokens.size > 0 ? [...cTokens].filter(w => queryTokens.has(w)).length / cTokens.size : 0;
            const km = Math.min(Math.max(r.bm25Score, jSc) + cOvlp * 0.3, 1.0);
            let vm = 0;
            const rs = rawCosineSims.get(engram.id) ?? (queryEmbedding && engram.embedding ? cosineSimilarity(queryEmbedding, engram.embedding) : 0);
            if (rs > 0) {
              const SIM_FLOOR = adaptive.zScoreGate > 0.5
        ? Number(process.env.AWM_SIM_FLOOR_TARGETED ?? 0.50)
        : Number(process.env.AWM_SIM_FLOOR_EXPLORATORY ?? 0.35);
              if (rs > SIM_FLOOR) vm = Math.min(1, (rs - SIM_FLOOR) / (0.95 - SIM_FLOOR));
            }
            const tm = km > 0 && vm > 0
              ? 0.5 * Math.max(km, vm) + 0.3 * Math.min(km, vm) + 0.2 * (km * vm)
              : Math.max(km, vm);
            const ds = baseLevelActivation(rankingCount(engram), ageDays);
            const rh = associations.length > 0 ? Math.min(associations.reduce((s, a) => s + a.weight, 0) / associations.length, 0.5) : 0;
            const tn = Math.min(softplus(ds + rh), 3.0) / 3.0;
            const rg = tm > 0.1 ? tm : 0.0;
            let comp = (adaptive.textWeight * tm + adaptive.temporalWeight * tn * rg) * confidenceGateFor(engram.confidence);
            // Same in-window preference as the main pass, for candidates this
            // feedback re-search discovers.
            if (temporal) {
              const cms = engram.createdAt.getTime();
              if (cms >= temporal.from && cms < temporal.to) comp += temporalBoost() * Math.max(tm, 0.15);
            }
            scored.push({ engram, score: comp, phaseScores: { textMatch: tm, vectorMatch: vm, decayScore: ds, hebbianBoost: rh, graphBoost: 0, confidenceGate: engram.confidence, composite: comp, rerankerScore: 0 }, associations });
          }
        }
      }
    }

    // Phase 3.7: Entity-Bridge boost — boost scored candidates that share entity tags
    // with the most query-relevant result. The original intent: surface candidates
    // that DON'T match the query text directly but share entities with the top
    // text-match anchor ("she said something" → bridge to entities of the recent
    // speaker named "she"). This is LATERAL relevance, not direct relevance.
    //
    // 2026-05-26: Added textMatch gate. Without it, when many engrams share entity
    // tags AND have similar text matches (e.g., 10 near-clones of the same concept),
    // the bridge boost would push the 8 non-anchor clones above the 2 anchors —
    // an inversion of the genuine top match. The eval Retrieval suite caught this
    // (Recall@5 0.80 → 0.46). Gate: only boost candidates whose textMatch is
    // meaningfully below the anchor's. They actually need the lateral boost.
    // Env override: AWM_DISABLE_ENTITY_BRIDGE=1 to skip this phase entirely.
    if (!process.env.AWM_DISABLE_ENTITY_BRIDGE)
    {
      // Find the result with the highest textMatch (most query-relevant, not just highest score)
      // Gate: only bridge when anchor has meaningful text relevance (> 0.15)
      // Adaptive: scale bridge boost inversely with candidate pool size to prevent
      // over-boosting in large memory pools where many items share entity tags
      const sortedByTextMatch = scored
        .filter(r => r.phaseScores.textMatch > 0.15)
        .sort((a, b) => b.phaseScores.textMatch - a.phaseScores.textMatch);

      // Bridge from top 2 text-matched results (IDF handles weighting)
      const bridgeAnchors = sortedByTextMatch.slice(0, 2);

      if (bridgeAnchors.length > 0) {
        const entityTags = new Set<string>();
        const anchorIds = new Set(bridgeAnchors.map(r => r.engram.id));

        for (const item of bridgeAnchors) {
          for (const tag of item.engram.tags) {
            const t = tag.toLowerCase();
            // Skip non-entity tags: turn IDs, session tags, dialogue IDs, generic speaker labels
            if (/^t\d+$/.test(t) || t.startsWith('session-') || t.startsWith('dia_') || t.length < 3) continue;
            if (/^speaker\d*$/.test(t)) continue; // Generic speaker labels are too broad
            // Auto-tagger `cat:` category tags are too broad to bridge on (they'd link
            // every "cat:work" memory laterally); they stay for BM25 recall only. The
            // precise `entity:` proper-noun tags are kept as bridges.
            if (t.startsWith('cat:')) continue;
            entityTags.add(t);
          }
        }

        // Document frequency filter: remove tags appearing in >30% of items (too common)
        // This prevents speaker names in 2-person conversations from being used as bridges
        if (entityTags.size > 0 && scored.length > 10) {
          const tagFreqs = new Map<string, number>();
          for (const item of scored) {
            const seen = new Set<string>();
            for (const tag of item.engram.tags) {
              const t = tag.toLowerCase();
              if (entityTags.has(t) && !seen.has(t)) {
                seen.add(t);
                tagFreqs.set(t, (tagFreqs.get(t) ?? 0) + 1);
              }
            }
          }
          const maxFreq = scored.length * 0.30;
          for (const [tag, freq] of tagFreqs) {
            if (freq > maxFreq) entityTags.delete(tag);
          }
        }

        if (entityTags.size > 0) {
          // Anchor's textMatch sets the scale. Bridge boost magnitude is
          // proportional to the gap between anchor and candidate textMatch:
          //   - candidate near anchor (a near-clone of the anchor) → small gap → near-zero boost
          //   - candidate far below anchor (genuine lateral relevance) → large gap → full boost
          // Without this scaling, dense same-concept corpora flip the genuine
          // top-1 below its 8-9 near-clones (eval Recall@5 0.80 → 0.46 verified
          // 2026-05-26). The scaling keeps the lateral-relevance behavior
          // (which is what helps the AB test) without inverting the genuine
          // text-match winner.
          const anchorTextMax = bridgeAnchors[0].phaseScores.textMatch;

          for (const item of scored) {
            if (anchorIds.has(item.engram.id)) continue;

            const engramTags = new Set(item.engram.tags.map((t: string) => t.toLowerCase()));
            let sharedEntities = 0;
            for (const et of entityTags) {
              if (engramTags.has(et)) sharedEntities++;
            }

            if (sharedEntities > 0) {
              // Gap scaling: 1.0 when candidateText << anchorText, 0 when equal.
              // Clamped to [0, 1]. Anchors with textMatch ≤ 0 fall back to flat boost.
              const gapScale = anchorTextMax > 0
                ? Math.max(0, Math.min(1, (anchorTextMax - item.phaseScores.textMatch) / anchorTextMax))
                : 1;
              const bridgeBoost = Math.min(sharedEntities * 0.15, 0.4) * gapScale;
              if (bridgeBoost > 0) {
                item.score += bridgeBoost;
                item.phaseScores.composite += bridgeBoost;
                item.phaseScores.graphBoost += bridgeBoost;
              }
            }
          }
        }
      }
    }

    // Phase 3.75: Query-conditioned entity bridge (default-OFF, AWM_QUERY_BRIDGE=1).
    //
    // The anchor-based bridge above (Phase 3.7) is query-BLIND: it bridges from the
    // top text-match result's tags and a document-frequency filter DELETES common
    // tags (e.g. a speaker present in >30% of turns). That is exactly backwards for
    // attribution / entity-named queries: if the user asks "what does Caroline think
    // about the trip" or "who said the trip moved to Saturday", the speaker/entity the
    // query NAMES is the single most valuable bridge — its corpus frequency is
    // irrelevant. This phase extracts proper-noun entities from the QUERY and boosts
    // candidates whose tags match them, regardless of frequency, gated by topical
    // relevance (textMatch floor) so it surfaces "Caroline's turns ABOUT the trip"
    // rather than every Caroline turn. Boost folds into composite → survives rerank.
    // Recall-only re-ranking of in-pool candidates (no injection) → low precision risk.
    if (process.env.AWM_QUERY_BRIDGE === '1') {
      const QSTOP = new Set(['what', 'who', 'when', 'where', 'why', 'how', 'which', 'whose', 'whom',
        'the', 'this', 'that', 'these', 'those', 'and', 'but', 'for', 'did', 'does', 'is', 'are',
        'was', 'were', 'how', 'tell', 'about', 'they', 'them']);
      const qEnts = new Set<string>();
      for (const m of query.context.matchAll(/\b[A-Z][a-zA-Z]{2,}\b/g)) {
        const w = m[0].toLowerCase();
        if (!QSTOP.has(w)) qEnts.add(w);
      }
      if (qEnts.size > 0) {
        const QC_WEIGHT = Number(process.env.AWM_QUERY_BRIDGE_WEIGHT ?? 0.4);
        const QC_CAP = Number(process.env.AWM_QUERY_BRIDGE_CAP ?? 0.4);
        const QC_FLOOR = Number(process.env.AWM_QUERY_BRIDGE_FLOOR ?? 0.1);
        for (const item of scored) {
          if (item.phaseScores.textMatch < QC_FLOOR) continue; // only re-rank topically-relevant candidates
          let matches = 0;
          for (const tag of item.engram.tags) {
            const t = tag.toLowerCase();
            const val = t.startsWith('entity:') ? t.slice(7) : t;
            // match whole-tag or any word of a multi-word entity ("marcus lee" ← "Marcus")
            if (qEnts.has(val) || val.split(/\s+/).some(w => qEnts.has(w))) { matches++; }
          }
          if (matches > 0) {
            // Relevance-modulated: scale by the candidate's topical relevance so
            // "named-entity AND on-topic" wins big while "named-entity but off-topic
            // chatter" (a common speaker tag on an irrelevant turn) gets almost
            // nothing. Without this, a broad speaker tag floods the top with the
            // person's unrelated turns (verified 2026-06-16 _query-bridge-verify).
            const boost = Math.min(matches * QC_WEIGHT * item.phaseScores.textMatch, QC_CAP);
            item.score += boost;
            item.phaseScores.composite += boost;
            item.phaseScores.graphBoost += boost;
          }
        }
      }
    }

    // Phase 4+5: Graph walk — boost engrams connected to high-scoring ones
    // Only walk from engrams that had text relevance (composite > 0 pre-walk)
    if (excluded) for (let i = scored.length - 1; i >= 0; i--) if (excluded.has(scored[i]!.engram.id)) scored.splice(i, 1);
    const sorted = scored.sort((a, b) => b.score - a.score);
    // Candidate breadth carried into graph-walk + rerank. Default 8×limit (was 3×).
    // WHY 8× (2026-06-16): the pipeline-attribution trace showed ~50% of answerable LoCoMo
    // queries had gold that CLEARED the floor (89%) but was squeezed out HERE by the
    // decay-compressed composite before the (high-lift, +3.29) reranker saw it — the
    // dominant loss. Widening this + the rerank pool (below) lifted official LoCoMo
    // 22.7→25.1 (every recall category up), 4-suite unchanged, recall 35→77ms; small
    // adversarial cost 73.4→71.0 (a fixed step, recoverable on the abstention gate).
    // Tunable via AWM_TOPN_MULT.
    //
    // Floor (0.21.1): never shorter than the rerank pool. At the shipped k=3 the cut was 3×8 =
    // 24, so the documented max(limit*4, 40) cross-encoder pool was really 24, and on the
    // natural-language fixture the gold died here before the cross-encoder in 41 of 194
    // questions (tests/realstore-eval/stage-diagnose.ts). AWM_TOPN_MIN overrides the floor.
    const topNMult = Number(process.env.AWM_TOPN_MULT ?? 8);
    const topNFloor = Number(process.env.AWM_TOPN_MIN ?? process.env.AWM_RERANK_POOL ?? Math.max(limit * 4, 32));
    const topNSize = Math.max(limit * topNMult, topNFloor);
    // Shortlist by reciprocal-rank fusion (0.21.1): the BM25 rank, the vector rank and the
    // composite rank, instead of the composite alone. The composite is a poor shortlister for
    // natural phrasing — vector search put the gold first for 67 of 194 natural-language
    // questions, the composite for 19. Scores are untouched; only which candidates survive the
    // cut changes. With the floor above: gold reaches the cross-encoder 71% -> 90% (NL),
    // identifier top-1 91.6 -> 93.7. AWM_PRESELECT=composite restores the old cut.
    let preselect = sorted;
    if (process.env.AWM_PRESELECT !== 'composite') {
      const RRF_K = 60;
      const rankOf = (ids: string[]) => new Map(ids.map((id, i) => [id, i]));
      const bRank = rankOf(bm25Ranked.map(r => r.engram.id));
      const vRank = rankOf([...rawCosineSims.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id));
      const rrf = new Map<string, number>();
      sorted.forEach((r, i) => {
        const id = r.engram.id;
        let s = 1 / (RRF_K + i);
        const b = bRank.get(id); if (b !== undefined) s += 1 / (RRF_K + b);
        const v = vRank.get(id); if (v !== undefined) s += 1 / (RRF_K + v);
        rrf.set(id, s);
      });
      preselect = [...sorted].sort((a, b) => rrf.get(b.engram.id)! - rrf.get(a.engram.id)!);
    }
    const topN = preselect.slice(0, topNSize);
    // D11 guard 1/4: injected entity-index candidates ride into the graph/rerank stages even
    // when their (boost-free) composite fell below the topN cut.
    if (injectedIds.size > 0) {
      for (const item of preselect.slice(topNSize)) {
        if (injectedIds.has(item.engram.id)) topN.push(item);
      }
    }
    prof.begin('graph');
    if (process.env.AWM_SPREAD === '1' && query.spread !== false) {
      await this.spreadActivation(topN);
    } else {
      await this.graphWalk(topN, 2, adaptive.hopPenalty, adaptive.beamWidth);
    }
    prof.end('graph');

    // Phase 6: Initial filter and sort for re-ranking pool
    // (D11 guard 2/4: injected entity-index candidates are exempt from the minScore floor.)
    const pool = topN
      .filter(r => r.score >= minScore || injectedIds.has(r.engram.id))
      .sort((a, b) => b.score - a.score);

    // Phase 7: Cross-encoder re-ranking — scores (query, passage) pairs directly
    // Widens the pool to find relevant results that keyword matching missed.
    // How many candidates reach the cross-encoder. Default max(limit*4, 40) — widened
    // from max(limit*2, 15) on 2026-06-16. WHY: the reranker rarely loses gold (0.5%) and
    // lifts it +3.29, but the weak composite was only passing it ~35% of retrievable gold;
    // feeding it more recovered the dominant lost@pool/scoring bucket. Validated knee on
    // recall × precision × latency (pool 40 ≈ 25.1% LoCoMo / 71.0% adv / 77ms; pool 60 adds
    // only +0.6pp for +33ms). The composite is now a CHEAP WIDE PRE-FILTER, not the ranker —
    // the reranker does discrimination on a wide pool. Tunable via AWM_RERANK_POOL.
    //
    // 0.21.1: max(limit*4, 32). The 40 above was never what ran at k=3 — the topN cut held
    // the pool to 24 — so the floor now makes it real, and 32 is where it pays: with the
    // fused shortlist and the blend, realstore top-1 at 24 / 32 / 40 candidates was
    // NL 44.3 / 45.4 / 45.9, topic 95.3 / 95.8 / 95.8, identifier 93.2 / 93.3 / 93.4, and 32
    // costs ~17% less recall time than 40 (interleaved, tests/realstore-eval/latency-ab.ts).
    const rerankPoolSize = Number(process.env.AWM_RERANK_POOL ?? Math.max(limit * 4, 32));
    const rerankPool = pool.slice(0, rerankPoolSize);
    // D11 guard 3/4: injected entity-index candidates always reach the cross-encoder.
    if (injectedIds.size > 0) {
      for (const item of pool.slice(rerankPoolSize)) {
        if (injectedIds.has(item.engram.id)) rerankPool.push(item);
      }
    }
    // Session scope (0.20): "what did I learn in this session" is a filter on
    // writer_session, applied to the full-engram pool before the reranker.
    if (query.sessionScope === 'only' && query.sessionId) {
      const sid = query.sessionId;
      const own = rerankPool.filter(item => item.engram.writerSession === sid);
      rerankPool.splice(0, rerankPool.length, ...own);
      if (rerankPool.length === 0) return [];
    }

    // Phase 7a: every candidate in the pool is judged by the cross-encoder.
    //
    // There used to be a skip here (0.7.10): when the composite already had a
    // "clean winner" — top-1 textMatch >= 0.8 AND top-1 >= 1.5x top-2 — and the
    // pool was small, the cross-encoder was skipped to save its ~400ms.
    //
    // It is gone, measured 2026-10-09 (`npm run profile:recall` at d7417c4,
    // which carries `--skip-pool off` for exactly this):
    //
    //   - It never fired at any store size this repository benchmarks: 0/300
    //     identifier, 0/200 public, 0/870 in the earlier profile. Its bound was
    //     max(limit*2, 20) = 20 against a pool of 24 at the shipped k=3. The
    //     bound was in step when written — 0.7.13 had cut the pool to
    //     max(limit*2, 15) — and 0.9.0 widened the pool to max(limit*4, 40) for
    //     recall without revisiting it.
    //
    //   - Forced on, it cost success@1 92.7% -> 91.7%, success@5 96.7% -> 96.3%,
    //     MRR 94.6% -> 93.9% on the identifier suite, to save at most 13.6ms of a
    //     528ms recall — under this machine's run-to-run drift. A per-query diff
    //     moved exactly the 10 queries it fired on: 3 of those 10 lost rank-1 and
    //     one lost the gold out of the top 5 altogether. Its premise, that the
    //     cross-encoder rarely changes the top result on a clean winner, does not
    //     hold on the queries it selected for itself.
    //
    //   - Where it DID fire — a store with under ~20 candidates clearing
    //     minScore, which is to say a new install — it left every pool item at
    //     rerankerScore = 0, and phase 8 reads that in three places with no idea
    //     the stage was skipped: the reranker agreement channel dies; `margin` is
    //     0 so the thin-margin branch ALWAYS fires (x0.4 on every score, which
    //     drops `floor` in computeRecallConfidence and so depresses confidence on
    //     exactly the clearest queries); and a caller passing abstentionThreshold
    //     needs 3 of 3 channels, so it abstains.
    //
    // That last hazard outlives the skip on the two paths where the reranker
    // still does not run: `useReranker: false` (exposed as the MCP
    // `use_reranker` parameter) and the catch below. Separate defect, needs its
    // own measurement — AWM task 2026-10-09.
    prof.note('rerankPool', rerankPool.length);
    query.onStages?.({
      bm25: bm25Ranked.map(r => r.engram.id),
      vector: vectorHits.map(e => e.id),
      scored: sorted.map(r => r.engram.id),
      topN: topN.map(r => r.engram.id),
      pool: pool.map(r => r.engram.id),
      rerankPool: rerankPool.map(r => r.engram.id),
    });
    if (useReranker && rerankPool.length > 0) {
      try {
        // Passage selection for the cross-encoder. Truncation exists for a real
        // reason: cross-encoders pad to the longest passage in the batch, so one
        // 5,000-char memory in a 40-item pool drags everything to ~512 tokens and
        // costs 3-4x — and the reranker is 83% of warm recall latency (measured,
        // `npm run profile:recall`; this comment claimed ~90% until it was).
        //
        // But a PREFIX is the wrong budget to spend. On the live store, canonical
        // memories are median 1,965 chars and 98.7% exceed 400, so the reranker
        // cannot see 78.8% of their vocabulary; 99.9% of them carry identifiers
        // only past char 400. tests/longmem-eval shows the consequence: moving an
        // answer from char 150 to char 700 takes success@1 from 100% to 0%, with
        // the gold's cross-encoder score collapsing 0.986 -> 0.000 while its BM25
        // score barely moves — retrievable, but not rankable.
        //
        // AWM_RERANK_WINDOW=query spends the SAME budget on the window that
        // actually contains the query terms. Cost is unchanged. See
        // src/core/rerank-window.ts.
        prof.begin('passages');
        const rrBudget = rerankTruncation();
        const rrMode = rerankWindowMode();
        const aliasPassage = process.env.AWM_ENTITY_ALIAS_PASSAGE === '1';
        const passages = rerankPool.map(r => {
          const p = buildRerankPassage(r.engram.concept, r.engram.content, queryContext, rrBudget, rrMode, r.engram.tags);
          const named = aliasPassage ? nameTermsById.get(r.engram.id) : undefined;
          return named ? `${p} [about ${named.join(', ')}]` : p;
        });
        prof.end('passages');
        prof.note('passageChars', passages.reduce((s, p) => s + p.length, 0));
        prof.note('passageMaxChars', passages.reduce((m, p) => Math.max(m, p.length), 0));
        let rerankTimer: ReturnType<typeof setTimeout> | undefined;
        prof.begin('rerank');
        const rerankResults = await Promise.race([
          rerank(queryContext, passages, { natural: naturalQuery }),
          new Promise<never>((_, reject) => { rerankTimer = setTimeout(() => reject(new Error('reranker timeout')), 10000); }),
        ]).finally(() => { if (rerankTimer) clearTimeout(rerankTimer); });
        prof.end('rerank');

        // Adaptive reranker blend (Codex recommendation):
        // When BM25/text signals are strong, trust them more; when weak, lean on reranker.
        const bm25Max = Math.max(...rerankPool.map(r => r.phaseScores.textMatch));
        const rerankWeight = Math.min(0.7, Math.max(0.3, 0.3 + 0.4 * (1 - bm25Max)));
        const compositeWeight = 1 - rerankWeight;

        for (const rr of rerankResults) {
          const item = rerankPool[rr.index];
          item.phaseScores.rerankerScore = rr.score;
          item.score = compositeWeight * item.phaseScores.composite + rerankWeight * rr.score;
        }
      } catch (err) {
        // Re-ranker unavailable — keep original scores. Said once, loudly: a reranker that
        // fails to load degrades every recall while looking exactly like a working one (an
        // AWM_RERANKER_MODEL without a quantized ONNX file did this silently, 2026-10-30).
        if (!rerankFailureReported) {
          rerankFailureReported = true;
          console.error(`[awm] reranker unavailable, recall is running without it: ${(err as Error)?.message ?? err}`);
        }
      }
    }
    query.onRerankScores?.(rerankPool.map(r => ({
      id: r.engram.id, rr: r.phaseScores.rerankerScore, composite: r.phaseScores.composite,
      text: r.phaseScores.textMatch, vec: rawCosineSims.get(r.engram.id) ?? 0,
    })));

    // Phase 8: Multi-channel OOD detection + agreement gate
    // Requires at least 2 of 3 retrieval channels to agree the query is in-domain.
    if (rerankPool.length >= 3) {
      // Abstention gate scope (2026-06-16): the in-domain channel maxes used to be taken
      // over the ENTIRE rerankPool. Once that pool was widened for recall (pool 40), a lone
      // high-scoring distractor inflated the maxes and defeated abstention on adversarial
      // queries (adversarial 73.4→71.0). Fix: judge in-domain on the post-rerank TOP-K —
      // the items we'd actually return — so pool width (recall) is decoupled from the
      // abstention decision (precision). AWM_ABSTAIN_GATE_K controls K (0 = legacy
      // whole-pool behavior). Answerable queries are unaffected: the gold is in the top-K
      // and supplies the in-domain signal; only borderline distractors deep in a wide pool
      // stop counting.
      // Default 5 (2026-06-16): judge in-domain on the post-rerank top-5. With the widened
      // rerank pool, basing it on the whole pool (legacy AWM_ABSTAIN_GATE_K=0) let a lone
      // deep distractor defeat abstention; top-5 restored adversarial 71.0→74.9 (ABOVE the
      // pre-widening 73.4) at ZERO recall cost (answerable categories unchanged) — the
      // precision half of the two-dial pool-widening win.
      const gateK = Number(process.env.AWM_ABSTAIN_GATE_K ?? 5);
      const gatePool = gateK > 0
        ? [...rerankPool].sort((a, b) => b.score - a.score).slice(0, gateK)
        : rerankPool;

      const topBM25 = Math.max(...gatePool.map(r => bm25ScoreMap.get(r.engram.id) ?? 0));
      const topVector = queryEmbedding
        ? Math.max(...gatePool.map(r => r.phaseScores.vectorMatch))
        : 0;
      const topReranker = Math.max(...gatePool.map(r => r.phaseScores.rerankerScore));

      const bm25Ok = topBM25 > 0.3;
      const vectorOk = topVector > 0.05;
      const rerankerOk = topReranker > 0.25;
      const channelsAgreeing = (bm25Ok ? 1 : 0) + (vectorOk ? 1 : 0) + (rerankerOk ? 1 : 0);

      const rerankerScores = gatePool
        .map(r => r.phaseScores.rerankerScore)
        .sort((a, b) => b - a);
      const margin = rerankerScores.length >= 2
        ? rerankerScores[0] - rerankerScores[1]
        : rerankerScores[0];

      const cosineSimValues = Array.from(rawCosineSims.values());
      const maxRawCosine = queryEmbedding && cosineSimValues.length > 0
        ? Math.max(...cosineSimValues)
        : 1.0;

      // Required-channels for hard abstention:
      //   abstention-explicit (caller passed abstentionThreshold > 0): 3 of 3
      //   default: 2 of 3 — precision-first
      const requiredChannels = abstentionThreshold > 0 ? 3 : 2;

      // Hard abstention: fewer than required channels agree AND semantic match weak.
      // After the 2.0.x vector refactor we no longer compute z-score; threshold
      // on raw cosine against the mode floor (targeted=0.50, exploratory=0.35).
      const semanticFloor = adaptive.zScoreGate > 0.5 ? 0.50 : 0.35;
      if (channelsAgreeing < requiredChannels && maxRawCosine < semanticFloor) {
        prof.finish({ results: 0, abstained: 'channels' });
        return [];
      }

      // Soft penalty: only 1 channel agrees or margin is thin
      if (channelsAgreeing < 2 || margin < 0.05) {
        if (abstentionThreshold > 0) {
          prof.finish({ results: 0, abstained: 'soft' });
          return [];
        }
        for (const item of rerankPool) {
          item.score *= 0.4;
        }
      }
    }

    // Legacy abstention gate (when explicitly requested)
    if (abstentionThreshold > 0 && rerankPool.length >= 3) {
      const topRerankerScores = rerankPool
        .map(r => r.phaseScores.rerankerScore)
        .sort((a, b) => b - a)
        .slice(0, 5);
      const maxScore = topRerankerScores[0];
      const meanScore = topRerankerScores.reduce((s, v) => s + v, 0) / topRerankerScores.length;
      const variance = topRerankerScores.reduce((s, v) => s + (v - meanScore) ** 2, 0) / topRerankerScores.length;

      if (maxScore < abstentionThreshold || (maxScore < 0.5 && variance < 0.01)) {
        prof.finish({ results: 0, abstained: 'legacy' });
        return [];
      }
    }

    // Phase 8c: Stale penalty — superseded memories, and (since 2026-10-19)
    // memories outside their valid_from/valid_to window, are deprioritized.
    // They aren't wrong (that's retraction), just outdated or not yet true.
    // The factor is also recorded on phaseScores so Phase 9b's re-sort by
    // reranker score honours it — without that, rerank2 put a superseded
    // memory above its successor (see src/core/rerank2.ts).
    const validityNow = query.asOf ?? Date.now();
    for (const item of rerankPool) {
      if (item.engram.supersededBy || validityState(item.engram, validityNow) !== 'current') {
        item.score *= 0.15; // Severe down-rank — the current version should dominate
        item.phaseScores.stalePenalty = 0.15;
      }
    }

    // Phase 9: Final sort, limit, explain, attach confidence
    const finalRanked = rerankPool.sort((a, b) => b.score - a.score);
    const topScoresForConfidence = finalRanked.slice(0, 10).map(r => r.score);
    const { confidence } = computeRecallConfidence(topScoresForConfidence);

    // Opt-in confidence-based abstention. When the caller sets
    // `requireConfidence`, we return [] if the score-distribution shape
    // indicates a low-quality recall (noisy or best-of-bad-bunch).
    // Independent of the channel-agreement abstention earlier — that path
    // requires the reranker; this one uses just the final composite scores.
    if (requireConfidence > 0 && confidence < requireConfidence) {
      // Tell the caller results were WITHHELD, not that none exist. A bare [] here
      // has been read as absence for memories scoring 0.268-0.295 — well above the
      // 0.05 minScore that governs individual relevance. The caller cannot infer
      // that from an empty array, so it has to be reported.
      query.onAbstain?.({
        reason: 'confidence',
        candidates: finalRanked.length,
        topScore: finalRanked[0]?.score ?? 0,
        confidence,
        threshold: requireConfidence,
      });
      prof.finish({ results: 0, abstained: 'confidence' });
      return [];
    }

    // Confidence-adaptive output granularity (Paper 3: cognitive teaming).
    // 'full'    → no summary (default, current behavior).
    // 'compact' → every result gets a short summary (COMPACT_LEN chars).
    // 'auto'    → if confidence ≥ AUTO_THRESHOLD: top result gets a full-length
    //             summary, lower-ranked results get compact summaries. If
    //             confidence is lower, all results get compact summaries.
    const granularity = query.granularity ?? 'full';
    const COMPACT_LEN = Number(process.env.AWM_GRANULARITY_COMPACT_LEN ?? 200);
    const FULL_LEN = Number(process.env.AWM_GRANULARITY_FULL_LEN ?? 1000);
    const AUTO_THRESHOLD = Number(process.env.AWM_GRANULARITY_AUTO_THRESHOLD ?? 0.4);

    // Snippet token list — reuse the activation queryTokens (Set<string>),
    // filtered to ≥2 chars to drop noise. queryTokens was tokenized at line
    // 273 via tokenize() with stopword stripping already applied.
    const snippetTokens = Array.from(queryTokens).filter(t => t.length >= 2);

    // Find the densest window of `len` chars in `content` that contains the
    // most query-token matches. Falls back to head if no tokens match.
    const summaryFor = (content: string, len: number): string => {
      if (content.length <= len) return content;
      if (snippetTokens.length === 0) return content.slice(0, len).trimEnd() + '…';

      const lower = content.toLowerCase();
      // Each hit carries a WEIGHT, not a flat 1.
      //
      // Counting every hit equally makes the window land wherever the common
      // concept words cluster. A real query is concept words plus a rare
      // identifier ("... division mock d.requires_horse"); in a long memory the
      // concept words recur throughout while the identifier appears once, so
      // the densest-by-count window reliably misses the answer. Measured on the
      // real store: compact@200 delivered the answer only 20.9% of the time.
      //
      // AWM_SNIPPET_WEIGHT=rarity weights a hit by 1/(occurrences of that token
      // in THIS document), so one occurrence of a rare term outweighs many of a
      // common one. Doc-local: no corpus statistics, no extra queries, no
      // latency. Default OFF preserves the shipped behavior exactly.
      const rarityMode = process.env.AWM_SNIPPET_WEIGHT === 'rarity' || process.env.AWM_SNIPPET_WEIGHT === 'anchor';
      const hits: number[] = [];
      const hitW: number[] = [];
      for (const tok of snippetTokens) {
        const positions: number[] = [];
        let from = 0;
        while (true) {
          const idx = lower.indexOf(tok, from);
          if (idx < 0) break;
          positions.push(idx);
          from = idx + tok.length;
        }
        const w = rarityMode && positions.length > 0 ? 1 / positions.length : 1;
        for (const pos of positions) { hits.push(pos); hitW.push(w); }
      }
      if (hits.length === 0) return content.slice(0, len).trimEnd() + '…';
      // Sort positions and weights together.
      const order = hits.map((h, i) => i).sort((a, b) => hits[a] - hits[b]);
      const sortedHits = order.map(i => hits[i]);
      const sortedW = order.map(i => hitW[i]);
      hits.length = 0; hits.push(...sortedHits);

      // Candidate anchors. Maximising a SUM of weights still lets a tight
      // cluster of common-word hits outweigh the single rare hit that actually
      // answers the query — rarity weighting alone moved sufficiency only
      // 20.9% -> 27.0% on the real store. `anchor` mode instead GUARANTEES the
      // rarest matched token is inside the window, then picks the best window
      // among those, so the answer-bearing term cannot be outvoted.
      const anchorMode = process.env.AWM_SNIPPET_WEIGHT === 'anchor';
      let anchorIdx: number[] = hits.map((_, i) => i);
      if (anchorMode) {
        const rarest = Math.max(...sortedW);              // 1/occurrences: rarest == largest weight
        const only = anchorIdx.filter(i => sortedW[i] >= rarest - 1e-9);
        if (only.length > 0) anchorIdx = only;
      }

      let bestStart = hits[0];
      let bestCount = -1;
      for (const i of anchorIdx) {
        const start = Math.max(0, hits[i] - Math.floor(len / 4));
        let count = 0;
        for (let j = 0; j < hits.length; j++) {
          if (hits[j] >= start && hits[j] - start < len) count += sortedW[j];
        }
        if (count > bestCount) {
          bestCount = count;
          bestStart = start;
        }
      }

      // Reserve characters for the ellipses we're about to add so the final
      // string stays within `len`. Without this, both '…' prefix + suffix
      // would push the snippet to len+2 chars.
      const hasPrefix = bestStart > 0;
      const tentativeEnd = Math.min(content.length, bestStart + len);
      const hasSuffix = tentativeEnd < content.length;
      const reserveForEllipses = (hasPrefix ? 1 : 0) + (hasSuffix ? 1 : 0);
      const bodyLen = Math.max(0, len - reserveForEllipses);
      const end = Math.min(content.length, bestStart + bodyLen);
      const startAdj = Math.max(0, end - bodyLen);
      let snippet = content.slice(startAdj, end);
      if (startAdj > 0) snippet = '…' + snippet.trimStart();
      if (end < content.length) snippet = snippet.trimEnd() + '…';
      return snippet;
    };

    // ── Phase 9b: SECOND-STAGE REORDER — "rerank the rerank" ──
    // See src/core/rerank2.ts for the measurement and the safety argument.
    // Placed here deliberately: after the agreement gate, after
    // computeRecallConfidence, and after the requireConfidence check, so it
    // cannot influence abstention. Default ON; AWM_RERANK2=0 disables it.
    // Blend (0.21.1, the second stage when rerank2 is on): order the whole pool by a convex
    // combination of the cross-encoder score and the candidate's rank under BM25+vector
    // reciprocal-rank fusion (rank-normalised to 0..1 within the pool), times the stale penalty.
    // The cross-encoder's own confidence then sets how far it overrides the first stage:
    // decisive on keyword-shaped queries, flat on natural-language ones, where on its own it
    // loses to plain fusion (42% vs 45%). Measured end to end on the realstore snapshot at
    // k=3 with the fused shortlist: NL 41.8 -> 45.9, topic 93.1 -> 95.8, identifier
    // 93.7 -> 93.4 (shipped 0.21.0: 41.2 / 92.7 / 91.6). Convex combination over RRF follows
    // Bruch et al., arXiv 2210.11934.
    //
    // The weight is routed by the query's shape (src/core/query-shape.ts). Keyword lookups rank
    // best when the cross-encoder decides almost alone; natural questions keep the fused rank's
    // larger say. On the same saved scores: one weight of 0.85 gave NL 45.9 / topic 95.6 /
    // identifier 93.3 (all 1,316); routed 0.85 natural / 0.95 keyword gave 45.9 / 96.0 / 93.8.
    // AWM_BLEND=<a> sets the natural weight, AWM_BLEND_KEYWORD=<a> the keyword one;
    // AWM_BLEND=off restores the rerank2 sort by cross-encoder score alone.
    //
    // 0.22: once memories carry questions (indexed in BM25), the fused rank carries the natural
    // phrasings too, so a natural question gives it more say: 0.5 when at least half the pool has
    // questions. Measured on the full store with questions: NL 44.8 -> 50.0, topic and identifier
    // unchanged (routing keeps them at 0.95). Without questions 0.5 HURTS NL (43.8 vs 45.9), hence
    // the pool test rather than a fixed switch. AWM_BLEND_QUESTIONS overrides the 0.5.
    //
    // 0.22: when a natural-language cross-encoder scored this query (AWM_RERANKER_MODEL_NATURAL,
    // src/core/reranker.ts), the blend uses its RANK in the pool at weight 0.7 (AWM_BLEND_NATURAL_RANK):
    // its scores saturate near 1. Measured with questions indexed: 0.5 -> 52.6, 0.7 -> 53.6 (MiniLM 50.0).
    const natural = naturalQuery;
    const naturalModel = natural && naturalRerankerActive();
    const poolHasQuestions = natural && finalRanked.length > 0
      && finalRanked.filter(r => r.engram.questions?.length).length >= finalRanked.length / 2;
    const blendA = process.env.AWM_BLEND === 'off' ? NaN
      : !natural ? Number(process.env.AWM_BLEND_KEYWORD ?? 0.95)
      : naturalModel ? Number(process.env.AWM_BLEND_NATURAL_RANK ?? 0.7)
      : poolHasQuestions ? Number(process.env.AWM_BLEND_QUESTIONS ?? 0.5)
      : Number(process.env.AWM_BLEND ?? 0.85);
    const blendByRank = naturalModel || process.env.AWM_BLEND_MODE === 'rank';
    let ordered: typeof finalRanked;
    // The order the calibrated gate reads its features from. It is the 0.21.1 blend's order even
    // when the 0.22.4 rule changes first place: the gate's thresholds were fitted on the blend's
    // #1, and scoring the rule's #1 shifted its decisions (never-stored withheld 50 -> 49,
    // natural correct withheld 1 -> 4). Reading the blend keeps them identical to 0.22.3.
    let gateOrder: typeof finalRanked | undefined;
    if (rerank2Enabled() && Number.isFinite(blendA) && finalRanked.length > 1
        && finalRanked.every(r => r.phaseScores.rerankerScore > 0)) {
      const RRF_K = 60;
      const bRank = new Map(bm25Ranked.map((r, i) => [r.engram.id, i]));
      const vRank = new Map([...rawCosineSims.entries()].sort((a, b) => b[1] - a[1]).map(([id], i) => [id, i]));
      const rrf2 = (id: string) => {
        const b = bRank.get(id), v = vRank.get(id);
        return (b === undefined ? 0 : 1 / (RRF_K + b)) + (v === undefined ? 0 : 1 / (RRF_K + v));
      };
      const byFused = [...finalRanked].sort((a, b) => rrf2(b.engram.id) - rrf2(a.engram.id));
      const fused = new Map(byFused.map((r, i) => [r.engram.id, 1 - i / (byFused.length - 1)]));
      query.onBlendInputs?.({
        natural, naturalModel, poolHasQuestions, blendA, byRank: blendByRank,
        cands: finalRanked.map(r => ({
          id: r.engram.id, rr: r.phaseScores.rerankerScore, fused: fused.get(r.engram.id)!,
          stale: r.phaseScores.stalePenalty ?? 1,
          bm25Rank: bRank.get(r.engram.id) ?? -1, vecRank: vRank.get(r.engram.id) ?? -1,
        })),
      });
      // EXPERIMENT (AWM_BLEND_RECENCY=<w>): favour the newer of otherwise similar candidates —
      // the candidate's creation-time rank within the pool (newest 1, oldest 0), weighted w. On the
      // recent-decisions fixture an older memory took first place from the decision in 46 of 120.
      const recW = Number(process.env.AWM_BLEND_RECENCY ?? 0);
      const byAge = recW > 0 ? [...finalRanked].sort((a, b) => +new Date(a.engram.createdAt) - +new Date(b.engram.createdAt)) : [];
      const recency = new Map(byAge.map((r, i) => [r.engram.id, byAge.length > 1 ? i / (byAge.length - 1) : 1]));
      // Rank blend: the cross-encoder's RANK within the pool instead of its score. For a model
      // whose sigmoid scores saturate near 1 (the Ettin rerankers) the score carries no order at
      // the top and the score blend breaks it (NL 41.2). On by itself for natural queries scored
      // by the natural model; AWM_BLEND_MODE=rank forces it for every query (experiments).
      const byRr = blendByRank
        ? new Map([...finalRanked].sort((a, b) => b.phaseScores.rerankerScore - a.phaseScores.rerankerScore)
          .map((r, i, arr) => [r.engram.id, 1 - i / (arr.length - 1)]))
        : null;
      const rr = (r: typeof finalRanked[number]) => byRr ? byRr.get(r.engram.id)! : r.phaseScores.rerankerScore;
      const key = (r: typeof finalRanked[number]) =>
        (blendA * rr(r) + (1 - blendA) * fused.get(r.engram.id)! + recW * (recency.get(r.engram.id) ?? 0))
        * (r.phaseScores.stalePenalty ?? 1);
      const blended = [...finalRanked].sort((a, b) => key(b) - key(a));
      // 0.22.4: the blend above still orders the list, but FIRST PLACE is chosen by the rule in
      // src/core/blend-rule.ts (AWM_BLEND_SURE=off restores 0.22.3). The blend's 0.05 slice of
      // fused rank used to outvote a cross-encoder whose scores saturate near 1, and on
      // near-template corpora its wrong first places were mostly the vector channel's #1:
      //  - the cross-encoder is sure (top-two logit margin >= 1 keyword / 1.5 natural) -> its #1;
      //  - else, keyword queries -> the #1 of the same blend with the vector rank weighted 0.25,
      //    except for candidates both channels rank in their top two;
      //  - else the blend's #1.
      // Places 2+ keep the blend's order (it orders them better than the cross-encoder does).
      // Measured on recorded pools and end to end: identifier 93.8 -> 95.4, topic 96.0 -> 96.2,
      // natural 47.9 -> 48.5, public 38.8 -> 52.8, long memories 72.9 -> 77.1; no suite's
      // success@1, @3 or @5 drops.
      const ceKey = (r: typeof finalRanked[number]) => r.phaseScores.rerankerScore * (r.phaseScores.stalePenalty ?? 1);
      let first = blended[0]!;
      if (process.env.AWM_BLEND_SURE !== 'off') {
        const byCe = [...finalRanked].sort((a, b) => ceKey(b) - ceKey(a));
        if (crossEncoderSure(byCe.map(ceKey), natural)) {
          first = byCe[0]!;
        } else if (!natural) {
          const rrfK = (id: string) => {
            const b = bRank.get(id), v = vRank.get(id);
            const wv = keywordVectorWeight(b ?? -1, v ?? -1);
            return (b === undefined ? 0 : 1 / (RRF_K + b)) + (v === undefined ? 0 : wv / (RRF_K + v));
          };
          const byK = [...finalRanked].sort((a, b) => rrfK(b.engram.id) - rrfK(a.engram.id));
          const fusedK = new Map(byK.map((r, i) => [r.engram.id, byK.length > 1 ? 1 - i / (byK.length - 1) : 1]));
          const keyK = (r: typeof finalRanked[number]) =>
            (blendA * rr(r) + (1 - blendA) * fusedK.get(r.engram.id)! + recW * (recency.get(r.engram.id) ?? 0))
            * (r.phaseScores.stalePenalty ?? 1);
          first = [...finalRanked].sort((a, b) => keyK(b) - keyK(a))[0]!;
        }
      }
      ordered = first === blended[0] ? blended : [first, ...blended.filter(r => r !== first)];
      gateOrder = blended;
    } else {
      ordered = rerank2Enabled()
        ? reorderByReranker(finalRanked, rerank2WindowSize())
        : finalRanked;
    }

    // ── Calibrated abstention (AWM_ABSTAIN_GATE=calibrated) ──
    // Judges the blend's order (gateOrder above; the final order when there is no blend) — the
    // same order the calibration measured — against this
    // agent's store-fitted model (src/engine/abstention-gate.ts). Withhold is reported via
    // onAbstain, never a silent []; a low signal still returns, flagged. Skipped when the
    // cross-encoder did not run: every reranker feature would read 0 and look like noise.
    let signal: SignalReport | undefined;
    let gateFeatures: GateFeatures | undefined;
    const g = gateOrder ?? ordered;
    if (g.length > 0) {
      // The same numbers calibration fits on (it reads them off the first result), so the gate
      // and its training see one definition. Match density comes from work already done: the
      // BM25 list's top score un-normalised (searchBM25WithRank stores |rank|/(1+|rank|)), and
      // the vector search's top-50 cosines.
      const bm25Sorted = [...bm25Ranked].sort((a, b) => b.bm25Score - a.bm25Score);
      const bm25Norm = bm25Sorted[0]?.bm25Score ?? 0;
      const sims = [...rawCosineSims.values()].sort((a, b) => b - a);
      // Hits below the candidate floor were dropped, so a query with under ten of them has no
      // 10th cosine. Stand in the floor, not 0: with 0 a never-stored query (few hits) showed the
      // widest gap of all and read as "one clear peak" (first end-to-end run, 2026-10-30).
      const tenth = sims[9] ?? Math.min(sims[0] ?? SIM_CANDIDATE_FLOOR, SIM_CANDIDATE_FLOOR);
      gateFeatures = {
        rerankTop: g[0]!.phaseScores.rerankerScore ?? 0,
        rerankSecond: g[1]?.phaseScores.rerankerScore ?? 0,
        vectorTop: g[0]!.phaseScores.vectorMatch ?? 0,
        bm25Top: bm25Norm >= 1 ? 1e6 : bm25Norm / (1 - bm25Norm),
        cosineTop: sims[0] ?? 0,
        cosineGap: (sims[0] ?? 0) - tenth,
        cosineAbove70: Math.min(50, sims.filter(s => s >= 0.7).length),
        bm25RankTop: bm25Sorted.findIndex(r => r.engram.id === g[0]!.engram.id),
      };
    }
    if (gateEnabled() && !query.skipCalibratedGate && gateFeatures
        && ordered.some((r) => (r.phaseScores.rerankerScore ?? 0) > 0)) {
      const model = loadModel(query.agentId);
      if (model) {
        signal = classify(model, gateFeatures, naturalQuery);
        if (signal.band === 'withhold') {
          query.onAbstain?.({
            reason: 'calibrated', candidates: ordered.length, topScore: ordered[0]!.score, confidence, signal,
          });
          prof.finish({ results: 0, abstained: 'calibrated' });
          return [];
        }
      }
    }

    const results: ActivationResult[] = ordered
      .slice(0, limit)
      .map((r, idx) => {
        let summary: string | undefined;
        if (granularity === 'compact') {
          summary = summaryFor(r.engram.content, COMPACT_LEN);
        } else if (granularity === 'auto') {
          if (confidence >= AUTO_THRESHOLD && idx === 0) {
            summary = summaryFor(r.engram.content, FULL_LEN);
          } else {
            summary = summaryFor(r.engram.content, COMPACT_LEN);
          }
        }
        return {
          engram: r.engram,
          score: r.score,
          phaseScores: r.phaseScores,
          why: this.explain(r.phaseScores, r.engram, r.associations),
          associations: r.associations,
          confidence,
          ...(signal !== undefined && { signal }),
          ...(summary !== undefined && { summary }),
        };
      });

    // Conflict surfacing over the returned set (2026-10-19): two versions of
    // one fact used to come back as two undated lines with nothing to say they
    // disagreed. Pairwise over `limit` results, so it is a handful of string
    // comparisons; see src/core/conflicts.ts for the rule and its known limit.
    if (results.length > 1) {
      const marks = detectConflicts(results, validityNow);
      results.forEach((r, i) => { if (marks[i].length > 0) r.conflictsWith = marks[i]; });
      // The marks do NOT reorder results. Measured 2026-10-19: moving the
      // newest of a marked pair ahead cost identifier s@1 93.0% -> 74.7% with
      // s@5 unchanged, because on a real store the detector also marks related
      // memories that differ in a ticket id or a date — a cue to check the
      // source, not a verdict on rank. A harness that wants newest-first among
      // marked results can apply conflicts.ts `newestFirstAmongConflicts` itself.
    }

    // Session-first (0.20): the prime hook's question after a compaction is
    // "what was I doing", so this session's own notes come ahead of older
    // memories WITHIN the returned window. Membership and scores are
    // unchanged, so this cannot move a benchmark that carries no session ids.
    if (query.sessionScope === 'first' && query.sessionId && results.length > 1) {
      const sid = query.sessionId;
      const own = results.filter(r => r.engram.writerSession === sid);
      if (own.length > 0 && own.length < results.length) {
        const rest = results.filter(r => r.engram.writerSession !== sid);
        results.splice(0, results.length, ...own, ...rest);
      }
    }

    const activatedIds = results.map(r => r.engram.id);

    // Side effects: touch, co-activate, defer Hebbian to validation gate (skip for internal/system calls)
    if (!query.internal) {
      for (const id of activatedIds) {
        prof.begin('touch');
        await this.store.touchEngram(id);
        prof.end('touch');
      }
      prof.begin('hebbian');
      this.coActivationBuffer.pushBatch(activatedIds);
      // Validation-gated Hebbian: defer strengthening until feedback arrives
      const pairs = this.coActivationBuffer.getCoActivatedPairs(10_000);
      const seen = new Set<string>();
      const uniquePairs: [string, string][] = [];
      for (const [a, b] of pairs) {
        const key = a < b ? `${a}:${b}` : `${b}:${a}`;
        if (!seen.has(key)) { seen.add(key); uniquePairs.push([a, b]); }
      }
      this.validationGate.addPending(activatedIds, uniquePairs);
      prof.end('hebbian');

      // Log activation event for eval
      const latencyMs = performance.now() - startTime;
      prof.begin('logEvent');
      const eventId = randomUUID();
      await this.store.logActivationEvent({
        id: eventId,
        agentId: query.agentId,
        timestamp: new Date(),
        context: query.context,
        resultsReturned: results.length,
        topScore: results.length > 0 ? results[0].score : 0,
        latencyMs,
        engramIds: activatedIds,
      });
      prof.end('logEvent');
      // 0.14.3: expose the event id so callers can hand it back on
      // memory_feedback. Before this, the id was generated here and dropped —
      // every one of the 872 retrieval_feedback rows in the live store has
      // activation_event_id = NULL, so feedback could never be joined to the
      // recall it judged. Stamped on each result (same value across the set,
      // like `confidence`) so the MCP layer can render it once in the footer.
      for (const r of results) r.activationEventId = eventId;
      this.lastActivationEventId = eventId;
      // Implicit feedback (0.20): remember what this recall returned, so a
      // later write, supersede, task summary or reply that carries the same
      // identifiers can credit it without the agent calling memory_feedback.
      this.recentRecalls.push({
        eventId, at: Date.now(), agentId: query.agentId,
        engrams: results.map(r => ({ id: r.engram.id, concept: r.engram.concept, content: r.engram.content, tags: r.engram.tags })),
      });
      if (this.recentRecalls.length > RECENT_RECALLS_MAX) this.recentRecalls.splice(0, this.recentRecalls.length - RECENT_RECALLS_MAX);
    }

    if (results[0] && gateFeatures) {
      results[0].gateFeatures = gateFeatures;
      results[0].gateTopId = g[0]?.engram.id;
    }
    prof.finish({ results: results.length });
    return results;
  }

  /** Id of the most recent non-internal activation this engine logged (0.14.3). */
  lastActivationEventId: string | null = null;

  /** Recalls this process returned recently (see src/core/implicit-feedback.ts). */
  private recentRecalls: RecallRecord[] = [];
  private implicitCredited = new Set<string>();
  /** Test seam. */
  recentRecallRecords(): readonly RecallRecord[] { return this.recentRecalls; }

  /**
   * Credit recalled memories whose substance appears in `text` — a write, a
   * supersede target, a task summary, or the assistant's reply and tool calls
   * from the Stop hook. Each (recall, memory) pair is credited once: a
   * retrieval_feedback row joined to the recall, a confidence bump at half the
   * explicit rate, and the validation-gated Hebbian resolution. Returns the
   * number of memories credited. Never throws: a failure here must not fail
   * the write or hook that triggered it.
   */
  async noteImplicitUse(text: string, source: string): Promise<number> {
    let credited = 0;
    try {
      const uses = matchUses(this.recentRecalls, text, { credited: this.implicitCredited });
      for (const u of uses) {
        try {
          await this.store.logRetrievalFeedback(u.eventId, u.engramId, true, `implicit:${source} (${u.evidence.slice(0, 3).join(', ')})`);
          const engram = await this.store.getEngram(u.engramId);
          if (engram) {
            await this.store.updateConfidence(engram.id, Math.min(1, engram.confidence + DEFAULT_AGENT_CONFIG.feedbackPositiveBoost * IMPLICIT_FEEDBACK_FACTOR));
          }
          await this.resolveHebbianFeedback(u.engramId, true);
          credited++;
        } catch { /* one memory's credit failing must not stop the others */ }
      }
      if (this.implicitCredited.size > 2000) this.implicitCredited.clear();
    } catch { /* best effort */ }
    return credited;
  }

  /**
   * Multi-graph traversal (MAGMA-inspired).
   *
   * Instead of one beam search over all edge types, runs independent traversals
   * per graph type with specialized scoring, then fuses the boosts.
   *
   * Four sub-graphs:
   * - Semantic (connection + hebbian edges) → standard weight-based walk
   * - Temporal (temporal edges) → recency-weighted (favor recent connections)
   * - Causal (causal edges) → full weight walk (causal links are high-value)
   * - Entity (bridge edges) → entity-tag-weighted walk
   *
   * Each sub-graph contributes independently to the final graph boost,
   * weighted by configurable per-graph weights.
   */
  private static readonly GRAPH_WEIGHTS = {
    semantic: 0.40,   // connection + hebbian
    temporal: 0.20,   // temporal edges
    causal: 0.25,     // causal edges (high-value signal)
    entity: 0.15,     // bridge edges
  };

  private async graphWalk(
    scored: { engram: Engram; score: number; phaseScores: PhaseScores; associations: Association[] }[],
    maxDepth: number,
    hopPenalty: number,
    beamWidth: number = 15
  ): Promise<void> {
    const scoreMap = new Map(scored.map(s => [s.engram.id, s]));
    const MAX_TOTAL_BOOST = 0.25;

    // Define which edge types belong to each sub-graph
    const graphTypes: Record<string, string[]> = {
      semantic: ['connection', 'hebbian'],
      temporal: ['temporal'],
      causal: ['causal'],
      entity: ['bridge'],
    };

    // Run independent traversals per sub-graph, accumulate boosts
    const boostAccum = new Map<string, number>(); // engramId → total boost

    for (const [graphName, edgeTypes] of Object.entries(graphTypes)) {
      const graphWeight = ActivationEngine.GRAPH_WEIGHTS[graphName as keyof typeof ActivationEngine.GRAPH_WEIGHTS];
      const subBeamWidth = Math.max(3, Math.ceil(beamWidth * graphWeight));

      // Seed beam
      const beam = scored
        .filter(item => item.phaseScores.textMatch >= 0.15)
        .sort((a, b) => b.score - a.score)
        .slice(0, subBeamWidth);

      const explored = new Set<string>();

      for (let depth = 0; depth < maxDepth; depth++) {
        const nextBeam: typeof beam = [];

        for (const item of beam) {
          if (explored.has(item.engram.id)) continue;
          explored.add(item.engram.id);

          const associations = item.associations.length > 0
            ? item.associations
            : await this.store.getAssociationsFor(item.engram.id);

          // Filter to only edges of this sub-graph type
          const relevantEdges = associations.filter(a => edgeTypes.includes(a.type));

          for (const assoc of relevantEdges) {
            const neighborId = assoc.fromEngramId === item.engram.id
              ? assoc.toEngramId
              : assoc.fromEngramId;

            if (explored.has(neighborId)) continue;
            const neighbor = scoreMap.get(neighborId);
            if (!neighbor) continue;

            const relevanceFloor = depth === 0 ? 0.1 : 0.05;
            if (neighbor.phaseScores.textMatch < relevanceFloor) continue;

            // Path score with graph-type-specific weighting
            const normalizedWeight = Math.min(assoc.weight, 5.0) / 5.0;
            let pathScore = item.score * normalizedWeight * Math.pow(hopPenalty, depth + 1);

            // Causal edges get a 2x boost — they represent verified reasoning chains
            if (graphName === 'causal') pathScore *= 2.0;

            // Weight by sub-graph importance
            const boost = Math.min(pathScore * graphWeight, 0.15);
            if (boost > 0.001) {
              boostAccum.set(neighborId, (boostAccum.get(neighborId) ?? 0) + boost);
              nextBeam.push(neighbor);
            }
          }
        }

        if (nextBeam.length === 0) break;
        beam.length = 0;
        beam.push(...nextBeam
          .sort((a, b) => b.score - a.score)
          .slice(0, subBeamWidth)
        );
      }
    }

    // Apply fused boosts to scored items
    for (const [engramId, totalBoost] of boostAccum) {
      const item = scoreMap.get(engramId);
      if (!item) continue;
      const capped = Math.min(totalBoost, MAX_TOTAL_BOOST - item.phaseScores.graphBoost);
      if (capped > 0.001) {
        item.score += capped;
        item.phaseScores.graphBoost += capped;
      }
    }
  }

  /**
   * R2 — bounded iterative spreading activation (PPR / SYNAPSE-style).
   *
   * Default-OFF (`AWM_SPREAD=1`). The principled, in-AWM successor to the
   * fixed depth-2 beam `graphWalk` and the MWA harness bridge: it runs T
   * iterations of **fan-normalized** spreading with **lateral inhibition** and
   * a **restart** term (Personalized PageRank) over the association graph —
   * richest when R1's `AWM_BROAD_EDGES` entity edges are present.
   *
   * Two effects, both precision-guarded:
   *  - **Boost** existing pool candidates by the *graph evidence* they receive
   *    (convergent multi-path activation, not a single spurious hop).
   *  - **Inject** (`AWM_SPREAD_INJECT=1`) strongly-reached *out-of-pool*
   *    engrams as recall-only candidates so the reranker can see true
   *    multi-hop bridges that BM25/vector missed. Their composite carries the
   *    graph-activation signal (blended with rerank), which is what lets a
   *    vocab-mismatched bridge surface where the prior `AWM_ENTITY_FETCH`
   *    recall-only injection (rerank-only) could not.
   *
   * Precision is preserved because spreading is **seeded by the initial
   * retrieval**: adversarial "is this even in memory?" queries have weak/empty
   * seeds, so nothing meaningful propagates and abstention is unaffected.
   * Fan-normalization stops hubs from flooding; lateral inhibition keeps only
   * the top-M activated nodes per step; a node budget bounds cost; injected
   * candidates stay rerank-gated and the pool-level OOD agreement gate is
   * unaffected (seeds still supply the BM25/vector channels).
   */
  private async spreadActivation(
    topN: { engram: Engram; score: number; phaseScores: PhaseScores; associations: Association[] }[],
  ): Promise<void> {
    const T = Number(process.env.AWM_SPREAD_ITERS ?? 3);
    const delta = Number(process.env.AWM_SPREAD_DAMPING ?? 0.5);
    const NODE_BUDGET = Number(process.env.AWM_SPREAD_BUDGET ?? 64);
    const BOOST_SCALE = Number(process.env.AWM_SPREAD_BOOST ?? 0.4);
    const PER_NODE_CAP = 0.15;
    const MAX_TOTAL_BOOST = 0.25;
    const inject = process.env.AWM_SPREAD_INJECT === '1';
    const INJECT_THRESHOLD = Number(process.env.AWM_SPREAD_INJECT_MIN ?? 0.08);
    const INJECT_BUDGET = Number(process.env.AWM_SPREAD_INJECT_CAP ?? 8);
    const INJECT_SCALE = Number(process.env.AWM_SPREAD_INJECT_SCALE ?? 1.0);
    const EPS = 0.01;
    // 'invalidation' edges link superseded→replacement; excluded so spreading
    // never pulls stale facts back in.
    const allowed = new Set(['connection', 'hebbian', 'temporal', 'causal', 'bridge']);

    const scoreMap = new Map(topN.map(s => [s.engram.id, s]));

    // Seed activation from query-relevant candidates (textMatch gate), normalized to [0,1].
    const seed = new Map<string, number>();
    let maxSeed = 0;
    for (const item of topN) {
      if (item.phaseScores.textMatch >= 0.15) {
        const v = Math.max(0, item.score);
        seed.set(item.engram.id, v);
        if (v > maxSeed) maxSeed = v;
      }
    }
    if (seed.size === 0 || maxSeed <= 0) return;
    for (const [k, v] of seed) seed.set(k, v / maxSeed);

    const edgeCache = new Map<string, Association[]>();
    const getEdges = async (id: string): Promise<Association[]> => {
      let e = edgeCache.get(id);
      if (!e) {
        e = (await this.store.getAssociationsFor(id)).filter(a => allowed.has(a.type));
        edgeCache.set(id, e);
      }
      return e;
    };

    let act = new Map(seed);
    // Cumulative inflow received from the graph (excludes a node's own seed) —
    // this is the multi-hop "evidence" signal used for boost + injection.
    const graphActivation = new Map<string, number>();

    for (let t = 0; t < T; t++) {
      const inflow = new Map<string, number>();
      for (const [u, au] of act) {
        if (au <= EPS) continue;
        const edges = await getEdges(u);
        if (edges.length === 0) continue;
        let fan = 0;
        for (const e of edges) fan += Math.max(0, e.weight);
        if (fan <= 0) continue;
        for (const e of edges) {
          const v = e.fromEngramId === u ? e.toEngramId : e.fromEngramId;
          const share = Math.max(0, e.weight) / fan; // fan-effect normalization
          inflow.set(v, (inflow.get(v) ?? 0) + au * share);
        }
      }
      // D11: SYNAPSE-style lateral inhibition (divisive normalization) — competing
      // receivers suppress each other WITHIN an iteration: a node keeps its inflow in
      // proportion to how much of the iteration's total it earned, so a few strongly-
      // reached nodes stay strong while diffuse spread mass is crushed. This is the
      // published fix for the displacing-gold regression that parked AWM_SPREAD.
      // λ=0 (default) disables; enable for the re-test with AWM_SPREAD_INHIBIT=0.3.
      const INHIBIT = Number(process.env.AWM_SPREAD_INHIBIT ?? 0);
      if (INHIBIT > 0 && inflow.size > 1) {
        let total = 0;
        for (const f of inflow.values()) total += f;
        for (const [v, f] of inflow) inflow.set(v, f * (f / (f + INHIBIT * (total - f))));
      }
      for (const [v, f] of inflow) graphActivation.set(v, (graphActivation.get(v) ?? 0) + f);

      // Restart (PPR): blend propagated inflow with the original seed vector.
      const newAct = new Map<string, number>();
      const keys = new Set<string>([...act.keys(), ...inflow.keys()]);
      for (const v of keys) {
        const val = (1 - delta) * (seed.get(v) ?? 0) + delta * (inflow.get(v) ?? 0);
        if (val > EPS) newAct.set(v, val);
      }
      // Lateral inhibition: keep only the top-M activated nodes (competition + cost bound).
      if (newAct.size > NODE_BUDGET) {
        act = new Map([...newAct.entries()].sort((a, b) => b[1] - a[1]).slice(0, NODE_BUDGET));
      } else {
        act = newAct;
      }
    }

    // Normalize graph evidence to [0,1] so the boost magnitude is scale-stable
    // (raw `ga` accumulates across iterations + bidirectional edges, so its
    // absolute scale varies with graph density). The top-reached node maps to 1.0.
    let maxGa = 0;
    for (const ga of graphActivation.values()) if (ga > maxGa) maxGa = ga;
    const normGa = (id: string): number => (maxGa > 0 ? (graphActivation.get(id) ?? 0) / maxGa : 0);

    if (process.env.AWM_SPREAD_DEBUG === '1') {
      const top = [...graphActivation.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
      process.stderr.write(`[spread] seeds=${seed.size} reached=${graphActivation.size} inPool=${[...graphActivation.keys()].filter(id => scoreMap.has(id)).length} maxGa=${maxGa.toFixed(3)}\n`);
      for (const [id, ga] of top) {
        const e = scoreMap.get(id)?.engram;
        process.stderr.write(`[spread]   ga=${ga.toFixed(3)} norm=${normGa(id).toFixed(2)} pool=${scoreMap.has(id)} ${e ? e.concept.slice(0, 40) : '(out-of-pool ' + id.slice(0, 8) + ')'}\n`);
      }
    }

    // Boost existing candidates by the (normalized) graph evidence they received.
    // Folded into `composite` (NOT just `score`) so it survives the rerank blend
    // — the reranker recomputes score from composite, so a score-only boost would
    // be discarded. This makes spreading a first-class multi-hop ranking signal.
    for (const [id] of graphActivation) {
      const item = scoreMap.get(id);
      if (!item) continue;
      const boost = Math.min(normGa(id) * BOOST_SCALE, PER_NODE_CAP);
      const capped = Math.min(boost, MAX_TOTAL_BOOST - item.phaseScores.graphBoost);
      if (capped > 0.001) {
        item.phaseScores.composite += capped;
        item.score += capped;
        item.phaseScores.graphBoost += capped;
      }
    }

    // Inject strongly-reached out-of-pool engrams as recall-only candidates.
    if (inject) {
      const reached = [...graphActivation.entries()]
        .filter(([id]) => !scoreMap.has(id) && normGa(id) >= INJECT_THRESHOLD)
        .sort((a, b) => b[1] - a[1])
        .slice(0, INJECT_BUDGET);
      for (const [id] of reached) {
        const engram = await this.store.getEngram(id);
        if (!engram || engram.stage !== 'active') continue;
        if ((engram as unknown as { retracted?: boolean }).retracted || engram.supersededBy) continue;
        const composite = Math.min(0.6, normGa(id) * INJECT_SCALE);
        const phaseScores: PhaseScores = {
          textMatch: 0,
          vectorMatch: 0,
          decayScore: 0,
          hebbianBoost: 0,
          graphBoost: composite,
          confidenceGate: engram.confidence,
          composite,
          rerankerScore: 0,
        };
        const injected = { engram, score: composite, phaseScores, associations: [] as Association[] };
        topN.push(injected);
        scoreMap.set(id, injected);
      }
    }
  }

  /**
   * Resolve validation-gated Hebbian update for a specific engram.
   * Called by memory_feedback — only strengthens when retrieval was useful.
   * This prevents hub toxicity from noisy co-retrieval (Kairos-inspired).
   */
  async resolveHebbianFeedback(engramId: string, useful: boolean): Promise<number> {
    const { pairs, signal } = this.validationGate.resolveFeedback(engramId, useful);
    let updated = 0;

    for (const [a, b] of pairs) {
      const existing = (await this.store.getAssociation(a, b)) ?? (await this.store.getAssociation(b, a));
      const currentWeight = existing?.weight ?? 0.1;

      if (signal > 0) {
        // Positive feedback → strengthen
        const newWeight = strengthenAssociation(currentWeight, signal);
        await this.store.upsertAssociation(a, b, newWeight, 'hebbian');
        await this.store.upsertAssociation(b, a, newWeight, 'hebbian');
      } else {
        // Negative feedback → slight weakening (decay by signal magnitude)
        const newWeight = Math.max(0.001, currentWeight * (1 + signal)); // signal is -0.3
        await this.store.upsertAssociation(a, b, newWeight, 'hebbian');
        await this.store.upsertAssociation(b, a, newWeight, 'hebbian');
      }
      updated++;
    }
    return updated;
  }

  private explain(phases: PhaseScores, engram: Engram, associations: Association[]): string {
    const parts: string[] = [];
    parts.push(`composite=${phases.composite.toFixed(3)}`);
    if (phases.textMatch > 0) parts.push(`text=${phases.textMatch.toFixed(2)}`);
    if (phases.vectorMatch > 0) parts.push(`vector=${phases.vectorMatch.toFixed(2)}`);
    parts.push(`decay=${phases.decayScore.toFixed(2)}`);
    if (phases.hebbianBoost > 0) parts.push(`hebbian=${phases.hebbianBoost.toFixed(2)}`);
    if (phases.graphBoost > 0) parts.push(`graph=${phases.graphBoost.toFixed(2)}`);
    if (phases.rerankerScore > 0) parts.push(`reranker=${phases.rerankerScore.toFixed(2)}`);
    parts.push(`conf=${phases.confidenceGate.toFixed(2)}`);
    parts.push(`access=${engram.accessCount}`);
    if (associations.length > 0) parts.push(`edges=${associations.length}`);
    return parts.join(' | ');
  }
}
