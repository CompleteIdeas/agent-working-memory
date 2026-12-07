// Copyright 2026 Robert Winter / Complete Ideas
// SPDX-License-Identifier: Apache-2.0
/**
 * Engram — the fundamental unit of agent memory.
 *
 * An engram represents a single memory trace with salience metadata,
 * staging lifecycle, retraction support, and optional task management.
 */

export interface Engram {
  id: string;
  agentId: string;
  concept: string;
  content: string;
  embedding: number[] | null;

  // Cognitive scores
  confidence: number;    // 0-1 Bayesian posterior — updated on retrieval feedback
  salience: number;      // Write-time importance score
  accessCount: number;   // For ACT-R decay calculation
  /** Recalls that were used (feedback or accurate implicit credit); ranking reads this (0.22.6, src/core/use-count.ts). */
  useCount?: number;
  lastAccessed: Date;
  createdAt: Date;

  // Salience audit trail
  salienceFeatures: SalienceFeatures;
  reasonCodes: string[];

  // Lifecycle
  stage: EngramStage;
  ttl: number | null;    // Milliseconds — only for staging buffer entries

  // Negative memory
  retracted: boolean;
  retractedBy: string | null;   // ID of the engram that invalidated this one
  retractedAt: Date | null;

  // Tags for concept-based retrieval
  tags: string[];

  // Episode grouping
  episodeId: string | null;

  // Memory class
  memoryClass: MemoryClass;

  // Memory type (content classification)
  memoryType: MemoryType;

  // Optional story-time / sequence ordering (0.8 Cluster A). NULL for engrams
  // without a caller-supplied sequence. Used by `sortBy: "sequence"` on search
  // and by /memory/latest-by-tag (0.8 Cluster C).
  sequence: number | null;

  // Typed references to other engrams (0.8 Cluster A schema; wired to HTTP
  // in Cluster D). Stored as JSON in references_json column.
  references: EngramReference[] | null;

  // Supersession — "this replaces that" (not retraction — original wasn't wrong, just outdated)
  supersededBy: string | null;   // ID of the engram that replaced this one
  supersedes: string | null;     // ID of the engram this one replaces

  // Memory spine — provenance (D5, 2026-07-30). LOG-ONLY: recorded on write,
  // never used in ranking until an eval proves benefit (design-proposals D6).
  // Optional so pre-D5 code paths and fixtures stay valid; readers treat
  // undefined and null identically.
  originClass?: string | null;    // 'user-stated' | 'tool-output' | 'inference' | 'recipe'
  writerSession?: string | null;  // session/conversation id that wrote this
  recipeId?: string | null;       // cognition-recipe id+version when origin is 'recipe'

  // Memory spine — temporal validity (D8, 2026-07-30). Bi-temporal fields:
  // created_at is ingestion time; these bound when the FACT holds. Null = open.
  validFrom?: string | null;      // ISO date/datetime
  validTo?: string | null;        // ISO date/datetime — set when a fact expires/superseded by time
  /** 0.22: natural questions this memory answers. Indexed for keyword search only. */
  questions?: string[] | null;
  /** 0.22: the entity + attribute this memory states; a newer write to the same slot supersedes it. */
  slot?: string | null;

  /**
   * When `stage` last changed, ISO. **Null means it has never transitioned** —
   * readers fall back to `createdAt`, so no backfill is required.
   *
   * The table carried `created_at`, `last_accessed` and `retracted_at` and nothing
   * that recorded when a lifecycle decision was taken, which made fade regret and
   * archive regret — "was this needed after we hid it?" — impossible to compute after
   * the fact, for a store that is 60.7% archived. Written in `updateStage`, which is
   * the single chokepoint all six consolidation transitions go through
   * (`consolidation.ts` fade, three archive branches, prune, staging promote), so it
   * cannot be forgotten at a new call site.
   *
   * ISO string rather than Date, like validFrom/validTo and unlike createdAt: it is
   * written by one UPDATE and read by analysis queries, never used in scoring math.
   * Log-only — nothing in retrieval reads it.
   */
  stageChangedAt?: string | null;

  // Task management (null = not a task)
  taskStatus: TaskStatus | null;
  taskPriority: TaskPriority | null;
  blockedBy: string | null;   // ID of blocking engram/task
}

export type EngramStage = 'staging' | 'active' | 'consolidated' | 'fading' | 'archived';

export type TaskStatus = 'open' | 'in_progress' | 'blocked' | 'done';
export type TaskPriority = 'urgent' | 'high' | 'medium' | 'low';

/**
 * Memory class — controls salience floor and recall priority.
 *
 * canonical:  Source-of-truth facts (current state, decisions, architecture).
 *             Never goes to staging. Minimum salience 0.7.
 * working:    Normal observations, learnings, context (default).
 *             Standard salience rules apply.
 * ephemeral:  Temporary context (debugging traces, session-specific notes).
 *             Stronger time decay, lower recall priority.
 */
/**
 * Memory class — write-time classification controlling salience behavior
 * and downstream retrieval semantics.
 *
 * canonical:  Source-of-truth memories. Salience floor 0.7, never stage.
 *             Surfaced via cognitive `/activate` and deterministic queries.
 *
 * working:    Default. Observations, findings, progress notes. Standard
 *             salience rules apply. Surfaced via all retrieval paths.
 *
 * ephemeral:  Temporary context. Stronger time decay, lower recall priority.
 *
 * structural: (0.8+) System-written event-log records — chapter analyses,
 *             promise advancements, materialized-view feeds. Salience floor
 *             0.7 like canonical, but EXCLUDED from cognitive `/activate`
 *             by default (callers opt in via `includeStructural: true`),
 *             skip temporal-adjacency edges, skip default embedding. Used
 *             for high-volume deterministic substrate where cognitive
 *             retrieval would just add noise.
 */
export type MemoryClass = 'canonical' | 'working' | 'ephemeral' | 'structural';

/**
 * Typed cross-record link stored alongside an engram in references_json.
 * Wired through HTTP in 0.8 Cluster D; schema slot added in Cluster A.
 */
export interface EngramReference {
  type: 'advances' | 'resolves' | 'subverts' | 'abandons' | 'extends' | 'supersedes';
  /** ID of the referenced engram. Either this or matchConcept must be set. */
  matchEngramId?: string;
  /** Concept of the referenced engram (resolved at write time in 0.8 D). */
  matchConcept?: string;
}

/**
 * Memory type — content classification for retrieval routing.
 *
 * episodic:      Events, incidents, debugging sessions ("we did X because Y").
 * semantic:      Facts, decisions, patterns ("X is true", "we use Y for Z").
 * procedural:    How-to, steps, processes ("to deploy, run X then Y").
 * unclassified:  Default for backwards compatibility.
 */
export type MemoryType = 'episodic' | 'semantic' | 'procedural' | 'unclassified';

/**
 * Raw feature scores that produced the salience score.
 * Persisted for auditability and tuning.
 */
export interface SalienceFeatures {
  surprise: number;
  decisionMade: boolean;
  causalDepth: number;
  resolutionEffort: number;
  eventType: string;
}

export interface EngramCreate {
  agentId: string;
  concept: string;
  content: string;
  tags?: string[];
  embedding?: number[];
  /** Model that produced `embedding`. Defaults to the current model when an embedding is given. */
  embeddingModel?: string;
  salience?: number;
  confidence?: number;
  salienceFeatures?: SalienceFeatures;
  reasonCodes?: string[];
  episodeId?: string;
  ttl?: number;
  memoryClass?: MemoryClass;
  memoryType?: MemoryType;
  supersedes?: string;
  taskStatus?: TaskStatus;
  taskPriority?: TaskPriority;
  blockedBy?: string;
  /** Optional story-time / sequence ordering (0.8 Cluster A). */
  sequence?: number;
  /** Typed cross-record links (0.8 Cluster A schema; HTTP in Cluster D). */
  references?: EngramReference[];
  /** Provenance (D5, log-only): 'user-stated' | 'tool-output' | 'inference' | 'recipe'. */
  originClass?: string;
  /** Provenance (D5): session/conversation id that performed the write. */
  writerSession?: string;
  /** Provenance (D5): cognition-recipe id+version when originClass is 'recipe'. */
  recipeId?: string;
  /** Temporal validity (D8): ISO bounds on when the FACT holds (not ingestion time). */
  validFrom?: string;
  validTo?: string;
  /** 0.22: natural questions this memory answers (≤ 5), indexed for keyword search only. */
  questions?: string[];
  /** 0.22: the entity + attribute this memory states, e.g. `rosterkeep.deploy-command`. */
  slot?: string;
}

/**
 * Association — weighted edge between two engrams.
 * Strengthened by Hebbian co-activation, decays when unused.
 * Capped at MAX_EDGES_PER_ENGRAM to prevent graph explosion.
 */
export interface Association {
  id: string;
  fromEngramId: string;
  toEngramId: string;
  weight: number;            // Log-space, updated via Hebbian rule
  confidence: number;        // Edge-level confidence (separate from node)
  type: AssociationType;
  activationCount: number;   // How many times this edge contributed to retrieval
  createdAt: Date;
  lastActivated: Date;
}

export type AssociationType = 'hebbian' | 'connection' | 'causal' | 'temporal' | 'invalidation' | 'bridge';

export const MAX_EDGES_PER_ENGRAM = 20;

/**
 * Activation result — returned from the activation pipeline.
 */
export interface ActivationResult {
  engram: Engram;
  score: number;
  phaseScores: PhaseScores;  // Per-phase breakdown for explainability
  why: string;               // Human-readable explanation
  associations: Association[];
  /**
   * Recall confidence — score-distribution-aware signal in [0, 1].
   * Same value on every result in the same recall (it describes the
   * *set*, not the individual). Computed once after final ranking.
   * See `src/engine/confidence.ts` for the formula.
   */
  confidence?: number;
  /**
   * Store-calibrated signal for this recall (AWM_ABSTAIN_GATE=calibrated): `answer`, or
   * `low` when the store probably does not hold the answer and the results are a best guess.
   * Same value on every result in the recall. Absent when the gate is off or uncalibrated.
   */
  signal?: import('../engine/abstention-gate.js').SignalReport;
  /** On the first result only: the signals the calibrated gate judged (or would judge). */
  gateFeatures?: import('../engine/abstention-gate.js').GateFeatures;
  /**
   * On the first result only: the memory those signals describe. Since 0.22.4 it can differ
   * from the first result, because the gate reads the blend's #1 and first place follows the
   * sure-ranker rule; calibration labels a probe correct by this id so features and label match.
   */
  gateTopId?: string;
  /**
   * Id of the activation_events row this recall logged (0.14.3). Same value on
   * every result in the same recall. Hand it back on memory_feedback so the
   * feedback joins to the recall that produced it — before this, the id was
   * generated and dropped, and every retrieval_feedback row was orphaned.
   */
  activationEventId?: string;
  /**
   * Other memories in THIS recall's result set that look like a different
   * version of the same fact (same subject, a differing time / date / money /
   * number / status), with which is newer. Detected over the returned set
   * only — see src/core/conflicts.ts. Absent or empty when none. Harnesses
   * should treat it as "confirm against the source before stating a value".
   */
  conflictsWith?: Array<{ id: string; newer: boolean; slot: 'time' | 'date' | 'money' | 'number' | 'status' }>;
  /**
   * Confidence-adaptive content preview (Paper 3: cognitive teaming).
   * Set when the query opts in via `granularity: 'compact' | 'auto'`.
   * Trades depth for breadth — short when the agent should scan a diverse
   * set, full when there is a clear winner worth absorbing in full.
   */
  summary?: string;
}

/**
 * Per-phase scoring breakdown — full audit of how each phase contributed.
 */
export interface PhaseScores {
  textMatch: number;
  vectorMatch: number;
  decayScore: number;
  hebbianBoost: number;
  graphBoost: number;
  confidenceGate: number;
  composite: number;
  rerankerScore: number;   // Cross-encoder relevance (0-1), 0 if reranker disabled
  /** Phase 8c's factor (0.15) when the memory is superseded, expired or not yet
   *  valid; absent otherwise. Phase 9b (rerank2) multiplies its sort key by it
   *  so a stale memory cannot outrank its successor there either. */
  stalePenalty?: number;
}

/**
 * Query mode — controls how the activation pipeline weights its signals.
 *
 * targeted:    Query has identifiers, ticket IDs, specific names. Boost BM25,
 *              narrow graph beam, stronger decay, stricter vector z-gate.
 * exploratory: Vague/conceptual query. Boost vector/semantic signals, wider
 *              graph beam, weaker decay, relaxed z-gate.
 * balanced:    Default weights (current behavior).
 * auto:        Classify automatically based on query characteristics.
 */
export type QueryMode = 'targeted' | 'exploratory' | 'balanced' | 'auto';

/** Why a recall returned nothing, when the cause was a gate rather than an empty store. */
export interface AbstentionInfo {
  /** `confidence` = score-distribution gate (`requireConfidence`).
   *  `agreement`  = cross-channel agreement gate (`abstentionThreshold`). */
  reason: 'confidence' | 'agreement' | 'calibrated';
  /** Candidates that survived scoring and were then withheld. Never 0 — a genuinely
   *  empty result does not produce an AbstentionInfo at all. */
  candidates: number;
  /** Score of the best withheld candidate. Compare against `minScore`, not against
   *  the confidence threshold — they measure different things. */
  topScore: number;
  /** Computed recall confidence, and the threshold it failed. */
  confidence?: number;
  threshold?: number;
  /** `calibrated` only: the store-calibrated signal report that withheld the results. */
  signal?: import('../engine/abstention-gate.js').SignalReport;
}

export interface ActivationQuery {
  agentId: string;
  context: string;
  limit?: number;
  minScore?: number;
  includeStaging?: boolean;
  includeRetracted?: boolean;
  useReranker?: boolean;       // Enable cross-encoder re-ranking (default: true)
  useExpansion?: boolean;      // Enable query expansion (default: true)
  abstentionThreshold?: number; // Min reranker score to return results (default: 0)
  /**
   * Opt-in confidence-based abstention. When set, the recall returns []
   * if the computed recall confidence (see src/engine/confidence.ts) falls
   * below the threshold. Independent of `abstentionThreshold` (reranker-based);
   * uses score-distribution shape rather than reranker score.
   * Typical values: 0.10 (strict — only abstain on clearly noisy queries),
   * 0.25 (balanced), 0.40 (aggressive — only return high-confidence recall).
   */
  requireConfidence?: number;
  /**
   * Called when a gate withholds results, INSTEAD of silently returning [].
   *
   * An empty array cannot distinguish "nothing matched" from "matches were found
   * and withheld", and callers reliably read the second as the first — including
   * when the withheld results scored well above `minScore`. If you act on an empty
   * recall, wire this up.
   */
  onAbstain?: (info: AbstentionInfo) => void;
  internal?: boolean;          // Skip access count increment, Hebbian update, and event logging (for system calls)
  /** Calibration runs recall with the calibrated gate off, so it measures the raw signals. */
  skipCalibratedGate?: boolean;
  /** Calibration only: recall as if these memories were not stored (held-out no-answer probes). */
  excludeIds?: string[];
  /** Diagnostics only: receives the candidate ids at each pipeline stage, in stage order. */
  onStages?: (stages: Record<string, string[]>) => void;
  /** Diagnostics only: every rerank-pool candidate's scores, after the cross-encoder. */
  onRerankScores?: (pool: Array<{ id: string; rr: number; composite: number; text: number; vec: number }>) => void;
  /** Diagnostics only: exactly what the final blend sees, for offline blend studies
   *  (tests/realstore-eval/blend-study.ts). Read-only; never changes the order. */
  onBlendInputs?: (b: {
    natural: boolean; naturalModel: boolean; poolHasQuestions: boolean; blendA: number; byRank: boolean;
    cands: Array<{ id: string; rr: number; fused: number; stale: number; bm25Rank: number; vecRank: number }>;
  }) => void;
  spread?: boolean;            // R2: when AWM_SPREAD=1, set false to skip iterative spreading activation (connection-discovery uses this so edge-building doesn't recurse)
  memoryType?: MemoryType;     // Filter by memory type (episodic, semantic, procedural)
  mode?: QueryMode;            // Pipeline mode — 'auto' by default
  workspace?: string;          // Search across all agents in this workspace (hive mode). If unset, agent-scoped only.
  /** 0.20: the calling session. With `sessionScope`, scopes or orders results by `writerSession`. */
  sessionId?: string;
  /** `'only'`: candidates written by this session only. `'first'`: this session's results ahead of the rest within the returned window. */
  sessionScope?: 'only' | 'first';
  /**
   * Anchor for relative temporal expressions ("last Friday", "last week").
   * Defaults to now. Passed explicitly by evals so a fixture stays
   * reproducible — with the wall clock, "last week" would silently mean
   * something different on every run.
   */
  asOf?: number;
  /**
   * 0.14.4: clock for ACT-R decay. Defaults to Date.now(). `asOf` pinned the
   * temporal PARSER but decay still read the wall clock, so a "frozen" eval
   * snapshot scored differently every day — a 300-query benchmark read 70.0%
   * s@1 one evening and 67.0% the next afternoon on byte-identical data and
   * code. Evals must pass the snapshot's own timestamp here. Production leaves
   * it unset.
   */
  now?: number;
  bm25Only?: boolean;          // Skip embedding — fast text-only retrieval for bulk/benchmark scenarios
  /**
   * Output granularity (Paper 3: cognitive teaming, Brill 2018 ACT-R collaboration).
   * Controls how much engram content the activation engine surfaces back to the caller,
   * trading depth for breadth based on recall quality.
   *
   * 'full' (default): no change — callers get the raw engram with full content.
   * 'compact': every result gets a short `summary` field (first ~200 chars of content).
   *            Engram body is unchanged; callers can choose summary or content.
   * 'auto':   confidence-adaptive. When the recall has a clear winner (confidence
   *           ≥ AWM_GRANULARITY_AUTO_THRESHOLD, default 0.4), the top result keeps a
   *           full-content summary and lower-ranked results get compact ones —
   *           the agent absorbs the strong match in detail and scans alternatives.
   *           When confidence is low, all results get compact summaries so the
   *           agent can scan a diverse set without drowning in content.
   */
  granularity?: 'full' | 'compact' | 'auto';
}

/**
 * Search query — deterministic retrieval for diagnostics and debugging.
 * Separate from activation (which is cognitive/associative).
 */
export interface SearchQuery {
  agentId: string;
  text?: string;          // Exact or partial text match
  concept?: string;       // Exact concept match
  /** Tag filter — AND semantics. Existing field kept for compat; equivalent to `tagsAll`.
   *  If both `tags` and `tagsAll` are passed, results match tags from both arrays
   *  (intersection of both AND-filters). */
  tags?: string[];
  /** AND-filter: engram must have ALL of these tags. Alias for legacy `tags`. (0.8 Cluster B) */
  tagsAll?: string[];
  /** OR-filter: engram must have AT LEAST ONE of these tags. (0.8 Cluster B) */
  tagsAny?: string[];
  /** NOT-filter: engram must have NONE of these tags. (0.8 Cluster B) */
  tagsNone?: string[];
  stage?: EngramStage;
  retracted?: boolean;
  limit?: number;
  offset?: number;
  /** Sort field. Defaults to `lastAccessed` (existing behavior preserved when
   *  unspecified). `sequence` sorts NULL last. (0.8 Cluster B) */
  sortBy?: 'createdAt' | 'sequence' | 'salience' | 'confidence' | 'lastAccessed';
  /** Sort direction. Default `desc`. (0.8 Cluster B) */
  sortOrder?: 'asc' | 'desc';
}

/**
 * Retrieval feedback — agent reports whether a memory was useful.
 * Used to update confidence scores and eval metrics.
 */
export interface RetrievalFeedback {
  engramId: string;
  useful: boolean;
  context: string;        // What the agent was doing when it judged usefulness
}

/**
 * Retraction — marks a memory as invalid/wrong.
 */
export interface Retraction {
  targetEngramId: string;
  reason: string;
  counterContent?: string;  // Optional: what the correct information is
  agentId: string;
  /**
   * The memory was written by mistake (a wrong link, a duplicate, a test), not found to be false.
   * Removes it and undoes the supersession it made, without lowering related memories.
   */
  mistake?: boolean;
}

/**
 * Episode — a temporal grouping of engrams from a session or time window.
 * Enables episode-first retrieval: find relevant episodes, then drill into engrams.
 */
export interface Episode {
  id: string;
  agentId: string;
  label: string;           // Short description (e.g., "Express migration session")
  embedding: number[] | null;  // Centroid of member engram embeddings
  engramCount: number;
  startTime: Date;
  endTime: Date;
  createdAt: Date;
}

export interface EpisodeCreate {
  agentId: string;
  label: string;
  embedding?: number[];
}

/**
 * Which memories the question hand-off covers (0.22, plan §4.12). A host can leave out its own
 * bookkeeping memories (job records, action logs) by tag, so they neither appear in the work
 * list nor hold coverage down.
 */
export interface QuestionScope {
  /** Memories carrying any of these exact tags are left out. */
  excludeTags?: string[];
}
