// Copyright 2026 Robert Winter / Complete Ideas
// SPDX-License-Identifier: Apache-2.0
/**
 * SQLite storage layer — persistence for engrams, associations, and eval events.
 *
 * Uses better-sqlite3 for synchronous, fast, embedded storage.
 * FTS5 provides BM25 full-text search for the activation pipeline.
 */

import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { cosineSimilarity, getModelId } from '../core/embeddings.js';
import { isAccurateCredit, projectNamesOf, returnRaisesConfidence } from '../core/use-count.js';

/** A JSON string array from a TEXT column, or [] when it is missing or malformed. */
const safeTags = (json: string | null | undefined): string[] => { try { const v = JSON.parse(json ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
import type {
  Engram, EngramCreate, EngramStage, Association, AssociationType,
  SearchQuery, SalienceFeatures, ActivationEvent, StagingEvent,
  RetrievalFeedbackEvent, Episode, TaskStatus, TaskPriority, MemoryClass, MemoryType,
  ConsciousState, AutoCheckpoint, CheckpointRow,
  QuestionScope,
} from '../types/index.js';

/** Safely convert a Node Buffer to Float32Array, respecting byteOffset/byteLength. */
function bufferToFloat32Array(buf: Buffer | ArrayBuffer): Float32Array {
  if (buf instanceof ArrayBuffer) return new Float32Array(buf);
  // Node Buffer may share an underlying ArrayBuffer — slice to the exact region
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Float32Array(ab);
}

const DEFAULT_SALIENCE_FEATURES: SalienceFeatures = {
  surprise: 0, decisionMade: false, causalDepth: 0, resolutionEffort: 0, eventType: 'observation',
};

/**
 * In-memory slim entry — the minimum data the activation pipeline's pre-filter
 * pass reads. Lives in EngramStore.slimCache to skip the SQL fetch + Buffer→
 * Float32Array conversion on every recall. ~22 bytes overhead per entry plus
 * the embedding (~1.5KB), so ~15MB at 10K engrams.
 */
type SlimCacheEntry = {
  id: string;
  agentId: string;
  concept: string;
  embedding: number[] | null;
  stage: EngramStage;
  retracted: boolean;
};

/** Options for keyword search. */
export interface Bm25SearchOptions {
  /**
   * 0.22: search the index that also holds each memory's questions (default false). Recall
   * passes true for natural-language queries only: questions serve natural phrasing, and on
   * identifier lookups they reordered near-duplicates (3 of 300 lost first place when searched,
   * 2 of 300 even with the column excluded, because FTS5 term statistics span all columns).
   */
  withQuestions?: boolean;
}

/** The FTS5 table a keyword search reads: with questions only when asked (see migrateFtsWithQuestions). */
function ftsTable(opts: Bm25SearchOptions): 'engrams_fts' | 'engrams_qfts' {
  return opts.withQuestions === true ? 'engrams_qfts' : 'engrams_fts';
}

export class EngramStore {
  private db: Database.Database;
  private walTimer: ReturnType<typeof setInterval> | null = null;

  // Slim cache for the activation pipeline pre-filter. Populated lazily on
  // first call to getEngramsByAgentSlim(). Mutations to engrams keep this in
  // sync via private cache* helpers. Disable via AWM_DISABLE_SLIM_CACHE=1
  // (for A/B testing or if a regression appears).
  private slimCache: Map<string, SlimCacheEntry> = new Map();
  private slimCachePopulated: boolean = false;
  private slimCacheEnabled: boolean = process.env.AWM_DISABLE_SLIM_CACHE !== '1';

  constructor(dbPath: string = 'memory.db') {
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('busy_timeout = 5000');
    this.db.pragma('synchronous = NORMAL');
    this.db.pragma('wal_autocheckpoint = 1000');
    // Page cache and mmap (0.19). Until now the store ran on SQLite's 2 MB default
    // page cache against a ~270 MB file, so the BM25 and association-stats
    // phases of a recall paid page faults on every query: 42 ms / 14 ms at p50
    // but 156 ms / 167 ms at p95 in the 2026-10-19 profile. 64 MB of cache
    // holds the hot FTS and association pages; mmap lets reads come straight
    // from the OS file cache without a copy. Both are per-connection settings
    // with no effect on results; mmap is safe with WAL and multiple processes.
    // AWM_SQLITE_CACHE_MB / AWM_SQLITE_MMAP_MB override (0 = SQLite default).
    const cacheMb = Number(process.env.AWM_SQLITE_CACHE_MB ?? 64);
    const mmapMb = Number(process.env.AWM_SQLITE_MMAP_MB ?? 256);
    if (Number.isFinite(cacheMb) && cacheMb > 0) this.db.pragma(`cache_size = ${-Math.round(cacheMb * 1024)}`);
    if (Number.isFinite(mmapMb) && mmapMb > 0) this.db.pragma(`mmap_size = ${Math.round(mmapMb * 1024 * 1024)}`);
    this.db.pragma('temp_store = MEMORY');
    this.init();
    this.startWalCheckpointTimer();
  }

  // --- Slim cache management ---

  /** Lazy-populate the slim cache from the engrams table. Called on first slim fetch. */
  private ensureSlimCachePopulated(): void {
    if (this.slimCachePopulated || !this.slimCacheEnabled) return;
    const rows = this.db.prepare(
      'SELECT id, agent_id, concept, embedding, stage, retracted FROM engrams'
    ).all() as any[];
    for (const r of rows) {
      this.slimCache.set(r.id as string, {
        id: r.id as string,
        agentId: r.agent_id as string,
        concept: r.concept as string,
        embedding: r.embedding ? Array.from(bufferToFloat32Array(r.embedding)) : null,
        stage: r.stage as EngramStage,
        retracted: !!r.retracted,
      });
    }
    this.slimCachePopulated = true;
  }

  /** Add a new engram to the slim cache. Called from createEngram. */
  private cacheAdd(entry: SlimCacheEntry): void {
    if (!this.slimCacheEnabled) return;
    this.slimCache.set(entry.id, entry);
  }

  private cacheUpdateStage(id: string, stage: EngramStage): void {
    if (!this.slimCacheEnabled) return;
    const e = this.slimCache.get(id);
    if (e) e.stage = stage;
  }

  private cacheUpdateEmbedding(id: string, embedding: number[]): void {
    if (!this.slimCacheEnabled) return;
    const e = this.slimCache.get(id);
    if (e) e.embedding = embedding;
  }

  private cacheRetract(id: string): void {
    if (!this.slimCacheEnabled) return;
    const e = this.slimCache.get(id);
    if (e) e.retracted = true;
  }

  private cacheRemove(id: string): void {
    if (!this.slimCacheEnabled) return;
    this.slimCache.delete(id);
  }

  /** Reset cache (used by tests + after timeWarp/bulk operations). */
  resetSlimCache(): void {
    this.slimCache.clear();
    this.slimCachePopulated = false;
  }

  /**
   * Eager slim-cache populate — public entry point so process startup can warm
   * the cache before the first user recall. Otherwise the first recall pays
   * a ~600ms one-time SQL fetch + embedding deserialization.
   */
  warmSlimCache(): void {
    this.ensureSlimCachePopulated();
  }

  /** Inspect cache state — used for diagnostics + tests. */
  getSlimCacheStats(): { populated: boolean; size: number; enabled: boolean } {
    return {
      populated: this.slimCachePopulated,
      size: this.slimCache.size,
      enabled: this.slimCacheEnabled,
    };
  }

  /** Expose the raw database handle for the coordination module. */
  getDb(): Database.Database {
    return this.db;
  }

  /** Run PRAGMA quick_check and return true if DB is healthy. */
  integrityCheck(): { ok: boolean; result: string } {
    try {
      const rows = this.db.pragma('quick_check') as Array<{ quick_check: string }>;
      const result = rows[0]?.quick_check ?? 'unknown';
      return { ok: result === 'ok', result };
    } catch (err) {
      return { ok: false, result: (err as Error).message };
    }
  }

  /** Hot backup using SQLite backup API. Returns the backup path. */
  backup(destPath: string): void {
    this.db.backup(destPath);
  }

  /** Flush WAL to main database file. */
  walCheckpoint(): void {
    try {
      this.db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // Checkpoint can fail if another connection holds the DB; non-fatal
    }
  }

  /** Start periodic WAL checkpoint every 5 minutes to prevent unbounded WAL growth. */
  private startWalCheckpointTimer(): void {
    this.walTimer = setInterval(() => {
      this.walCheckpoint();
    }, 5 * 60 * 1000);
    this.walTimer.unref();
  }

  /** Stop the WAL checkpoint timer (call before close). */
  stopWalCheckpointTimer(): void {
    if (this.walTimer) {
      clearInterval(this.walTimer);
      this.walTimer = null;
    }
  }

  private init(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS engrams (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        concept TEXT NOT NULL,
        content TEXT NOT NULL,
        embedding BLOB,
        confidence REAL NOT NULL DEFAULT 0.5,
        salience REAL NOT NULL DEFAULT 0.5,
        access_count INTEGER NOT NULL DEFAULT 0,
        last_accessed TEXT NOT NULL,
        created_at TEXT NOT NULL,
        salience_features TEXT NOT NULL DEFAULT '{}',
        reason_codes TEXT NOT NULL DEFAULT '[]',
        stage TEXT NOT NULL DEFAULT 'active',
        ttl INTEGER,
        retracted INTEGER NOT NULL DEFAULT 0,
        retracted_by TEXT,
        retracted_at TEXT,
        tags TEXT NOT NULL DEFAULT '[]',
        memory_type TEXT NOT NULL DEFAULT 'unclassified'
      );

      CREATE INDEX IF NOT EXISTS idx_engrams_agent ON engrams(agent_id);
      CREATE INDEX IF NOT EXISTS idx_engrams_stage ON engrams(agent_id, stage);
      CREATE INDEX IF NOT EXISTS idx_engrams_concept ON engrams(concept);
      CREATE INDEX IF NOT EXISTS idx_engrams_retracted ON engrams(agent_id, retracted);
      -- Serves getTopAccessedTags: the recall path's pronoun branch needs the ten
      -- most-accessed engrams, and without this it filters then sorts the whole
      -- agent partition on every query containing "it", "this" or "that".
      CREATE INDEX IF NOT EXISTS idx_engrams_access ON engrams(agent_id, stage, access_count DESC);

      CREATE TABLE IF NOT EXISTS associations (
        id TEXT PRIMARY KEY,
        from_engram_id TEXT NOT NULL REFERENCES engrams(id) ON DELETE CASCADE,
        to_engram_id TEXT NOT NULL REFERENCES engrams(id) ON DELETE CASCADE,
        weight REAL NOT NULL DEFAULT 0.1,
        confidence REAL NOT NULL DEFAULT 0.5,
        type TEXT NOT NULL DEFAULT 'hebbian',
        activation_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        last_activated TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_assoc_from ON associations(from_engram_id);
      CREATE INDEX IF NOT EXISTS idx_assoc_to ON associations(to_engram_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_assoc_pair ON associations(from_engram_id, to_engram_id);

      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        config TEXT NOT NULL DEFAULT '{}'
      );

      -- FTS5 for full-text search (BM25 ranking built in)
      -- FTS index and its sync triggers are created by migrateFtsWithQuestions() below, after
      -- every column of engrams exists (0.22 adds questions as a fourth indexed column).

      -- Eval event logs
      CREATE TABLE IF NOT EXISTS activation_events (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        context TEXT NOT NULL,
        results_returned INTEGER NOT NULL,
        top_score REAL,
        latency_ms REAL NOT NULL,
        engram_ids TEXT NOT NULL DEFAULT '[]'
      );

      CREATE TABLE IF NOT EXISTS staging_events (
        engram_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        action TEXT NOT NULL,
        resonance_score REAL,
        timestamp TEXT NOT NULL,
        age_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS retrieval_feedback (
        id TEXT PRIMARY KEY,
        activation_event_id TEXT,
        engram_id TEXT NOT NULL,
        useful INTEGER NOT NULL,
        context TEXT,
        timestamp TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS episodes (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        label TEXT NOT NULL,
        embedding BLOB,
        engram_count INTEGER NOT NULL DEFAULT 0,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_episodes_agent ON episodes(agent_id);
      CREATE INDEX IF NOT EXISTS idx_episodes_time ON episodes(agent_id, end_time);
    `);

    // Migration: add episode_id column if missing
    try {
      this.db.prepare('SELECT episode_id FROM engrams LIMIT 0').get();
    } catch {
      this.db.exec('ALTER TABLE engrams ADD COLUMN episode_id TEXT');
    }

    // Migration: add task management columns if missing
    try {
      this.db.prepare('SELECT task_status FROM engrams LIMIT 0').get();
    } catch {
      this.db.exec(`
        ALTER TABLE engrams ADD COLUMN task_status TEXT;
        ALTER TABLE engrams ADD COLUMN task_priority TEXT;
        ALTER TABLE engrams ADD COLUMN blocked_by TEXT;
      `);
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_engrams_task ON engrams(agent_id, task_status)');
    }

    // Migration: add memory_class and supersession columns if missing
    try {
      this.db.prepare('SELECT memory_class FROM engrams LIMIT 0').get();
    } catch {
      this.db.exec(`
        ALTER TABLE engrams ADD COLUMN memory_class TEXT NOT NULL DEFAULT 'working';
        ALTER TABLE engrams ADD COLUMN superseded_by TEXT;
        ALTER TABLE engrams ADD COLUMN supersedes TEXT;
      `);
    }

    // Migration: add embedding_model for version tracking (prevents drift on model change)
    try {
      this.db.prepare('SELECT embedding_model FROM engrams LIMIT 0').get();
    } catch {
      this.db.exec(`ALTER TABLE engrams ADD COLUMN embedding_model TEXT`);
    }

    // Entity inverted index + alias table (D9, 2026-07-30) — write-time
    // bookkeeping only; retrieval unchanged until D11. Idempotent CREATEs.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS entity_mentions (
        entity    TEXT NOT NULL,
        engram_id TEXT NOT NULL,
        agent_id  TEXT NOT NULL,
        PRIMARY KEY (entity, engram_id)
      );
      CREATE INDEX IF NOT EXISTS idx_entity_mentions_agent ON entity_mentions(agent_id, entity);
      CREATE TABLE IF NOT EXISTS entity_aliases (
        alias  TEXT PRIMARY KEY,
        entity TEXT NOT NULL
      );
    `);

    // Migration (0.22.3 entity lookup): aliases become per-agent. The D9 table keyed aliases
    // globally, so one agent's "jenna" would redirect another agent's lookup in a shared
    // store. New primary key (agent_id, alias); rows written before this get agent_id ''
    // and stay a shared fallback, so existing stores resolve exactly as before.
    {
      const cols = this.db.prepare('PRAGMA table_info(entity_aliases)').all() as Array<{ name: string }>;
      if (!cols.some(c => c.name === 'agent_id')) {
        this.db.transaction(() => {
          this.db.exec(`
            ALTER TABLE entity_aliases RENAME TO entity_aliases_d9;
            CREATE TABLE entity_aliases (
              agent_id TEXT NOT NULL DEFAULT '',
              alias    TEXT NOT NULL,
              entity   TEXT NOT NULL,
              PRIMARY KEY (agent_id, alias)
            );
            INSERT OR IGNORE INTO entity_aliases (agent_id, alias, entity)
              SELECT '', alias, entity FROM entity_aliases_d9;
            DROP TABLE entity_aliases_d9;
          `);
        })();
      }
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_entity_aliases_entity ON entity_aliases(agent_id, entity)');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_entity_aliases_alias ON entity_aliases(alias)');
      // Exact lookup by the value after `key:` ("jenna park" → person:jenna park) without a scan.
      this.db.exec(`CREATE INDEX IF NOT EXISTS idx_entity_mentions_value ON entity_mentions(substr(entity, instr(entity, ':') + 1), agent_id)`);
    }

    // Migration: memory-spine provenance + temporal validity (D5/D8, 2026-07-30)
    try {
      this.db.prepare('SELECT origin_class FROM engrams LIMIT 0').get();
    } catch {
      this.db.exec(`
        ALTER TABLE engrams ADD COLUMN origin_class TEXT;
        ALTER TABLE engrams ADD COLUMN writer_session TEXT;
        ALTER TABLE engrams ADD COLUMN recipe_id TEXT;
        ALTER TABLE engrams ADD COLUMN valid_from TEXT;
        ALTER TABLE engrams ADD COLUMN valid_to TEXT;
      `);
    }

    // Migration: stage-transition timestamp (A-4, 2026-10-12). Additive, nullable,
    // no backfill — null means "never transitioned", so readers fall back to created_at.
    try {
      this.db.prepare('SELECT stage_changed_at FROM engrams LIMIT 0').get();
    } catch {
      this.db.exec(`ALTER TABLE engrams ADD COLUMN stage_changed_at TEXT`);
    }

    // Migration: use count (0.22.6, src/core/use-count.ts). Ranking trusts recalls that were used,
    // not every return. Backfilled once: returns from before this store's usage tracking began are
    // kept (they cannot be judged), and returns since then count only when credited accurately.
    try {
      this.db.prepare('SELECT use_count FROM engrams LIMIT 0').get();
    } catch {
      // One IMMEDIATE transaction for the column and its backfill: a server stopped mid-backfill
      // must not leave the column in place with every count at 0 (ranking would then treat the
      // whole store as never used, and no later start would backfill again), and a second server
      // starting at the same moment waits for the write lock and then finds the column there.
      this.db.transaction(() => {
        const has = (this.db.prepare(`SELECT COUNT(*) AS n FROM pragma_table_info('engrams') WHERE name = 'use_count'`).get() as { n: number }).n > 0;
        if (has) return;
        this.db.exec(`ALTER TABLE engrams ADD COLUMN use_count INTEGER NOT NULL DEFAULT 0`);   // new memories start at 0
        this.backfillUseCount();
      }).immediate();
    }

    // Migration: add conscious_state table for checkpointing
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS session_checkpoints (
        agent_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        execution_state TEXT NOT NULL,
        checkpoint_at TEXT NOT NULL,
        PRIMARY KEY (agent_id, session_id)
      );

      CREATE TABLE IF NOT EXISTS conscious_state (
        agent_id TEXT PRIMARY KEY,
        last_write_id TEXT,
        last_recall_context TEXT,
        last_recall_ids TEXT NOT NULL DEFAULT '[]',
        last_activity_at TEXT NOT NULL DEFAULT (datetime('now')),
        write_count_since_consolidation INTEGER NOT NULL DEFAULT 0,
        recall_count_since_consolidation INTEGER NOT NULL DEFAULT 0,
        execution_state TEXT,
        checkpoint_at TEXT,
        last_consolidation_at TEXT,
        last_mini_consolidation_at TEXT,
        consolidation_cycle_count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);

    // Migration: add consolidation_cycle_count if missing (existing DBs)
    try {
      this.db.exec(`ALTER TABLE conscious_state ADD COLUMN consolidation_cycle_count INTEGER NOT NULL DEFAULT 0`);
    } catch { /* column already exists */ }

    // Migration: add memory_type column if missing
    try {
      this.db.prepare('SELECT memory_type FROM engrams LIMIT 0').get();
    } catch {
      this.db.exec(`ALTER TABLE engrams ADD COLUMN memory_type TEXT NOT NULL DEFAULT 'unclassified'`);
    }

    // Migration (0.8 Cluster A): sequence column for story-time / chronology.
    // Nullable — existing engrams stay NULL. Partial index keeps the cost low.
    try {
      this.db.prepare('SELECT sequence FROM engrams LIMIT 0').get();
    } catch {
      this.db.exec(`ALTER TABLE engrams ADD COLUMN sequence INTEGER`);
      this.db.exec(
        `CREATE INDEX IF NOT EXISTS idx_engrams_agent_sequence
         ON engrams(agent_id, sequence) WHERE sequence IS NOT NULL`
      );
    }

    // Migration (0.8 Cluster A): references_json column for typed cross-record
    // links. Wired through HTTP in Cluster D — schema slot only here.
    try {
      this.db.prepare('SELECT references_json FROM engrams LIMIT 0').get();
    } catch {
      this.db.exec(`ALTER TABLE engrams ADD COLUMN references_json TEXT`);
    }

    // Migration (0.22): questions a memory answers, as a JSON array of strings. Indexed for
    // keyword search only — never embedded, never shown to the cross-encoder: measured
    // 2026-10-31, questions in BM25 lift natural-language recall with no loss on identifier
    // or topic queries, while questions merged into the vector cost topic 9.6 points
    // (docs/abstention-signals-2026-10-30.md §9).
    try {
      this.db.prepare('SELECT questions FROM engrams LIMIT 0').get();
    } catch {
      this.db.exec(`ALTER TABLE engrams ADD COLUMN questions TEXT`);
    }
    // Migration (0.22): slot — the entity + attribute a memory states (e.g.
    // `rosterkeep.deploy-command`). A write naming a slot supersedes the active holder of the
    // same slot, agent and memory class (src/core/write-pipeline.ts).
    try {
      this.db.prepare('SELECT slot FROM engrams LIMIT 0').get();
    } catch {
      this.db.exec(`ALTER TABLE engrams ADD COLUMN slot TEXT`);
    }
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_engrams_slot ON engrams(agent_id, slot) WHERE slot IS NOT NULL`);
    this.migrateFtsWithQuestions();
  }

  /**
   * The active, current holder of a slot for this agent and memory class, or null. Current
   * means not superseded and not retracted; when several qualify (written before 0.22 rules),
   * the newest wins.
   */
  getSlotHolder(agentId: string, memoryClass: string, slot: string): Engram | null {
    const row = this.db.prepare(`
      SELECT * FROM engrams
      WHERE agent_id = ? AND slot = ? AND memory_class = ? AND stage = 'active'
        AND retracted = 0 AND superseded_by IS NULL
      ORDER BY created_at DESC LIMIT 1
    `).get(agentId, slot, memoryClass) as any;
    return row ? this.rowToEngram(row) : null;
  }

  /**
   * Two FTS5 indexes over the engrams table, kept in sync by one set of triggers:
   *  - engrams_fts  — concept, content, tags: every keyword search except the one below. Kept
   *    exactly as before 0.22, because questions change FTS5's term statistics for every search
   *    in an index that holds them, even one restricted to other columns (measured: 2 of 300
   *    identifier lookups reordered between near-duplicates).
   *  - engrams_qfts — the same plus questions (0.22): only natural-language recall searches it.
   * Both are external-content tables, so `rebuild` re-derives them from engrams; nothing is
   * lost. A store from before 0.22 gains engrams_qfts on first open (a few seconds on a
   * 30,000-memory store). Idempotent; triggers are recreated on every open.
   */
  private migrateFtsWithQuestions(): void {
    const colsOf = (t: string) => {
      try { return (this.db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all() as Array<{ name: string }>).map(r => r.name); }
      catch { return [] as string[]; }
    };
    const hasRows = !!this.db.prepare('SELECT 1 FROM engrams LIMIT 1').get();
    this.db.transaction(() => {
      this.db.exec(`
        DROP TRIGGER IF EXISTS engrams_ai;
        DROP TRIGGER IF EXISTS engrams_ad;
        DROP TRIGGER IF EXISTS engrams_au;
      `);
      const fts = colsOf('engrams_fts');
      if (fts.length === 0 || fts.includes('questions')) {
        // missing, or a development build's four-column index: back to the three-column one
        this.db.exec(`
          DROP TABLE IF EXISTS engrams_fts;
          CREATE VIRTUAL TABLE engrams_fts USING fts5(concept, content, tags, content=engrams, content_rowid=rowid);
        `);
        if (hasRows) this.db.exec(`INSERT INTO engrams_fts(engrams_fts) VALUES('rebuild')`);
      }
      if (colsOf('engrams_qfts').length === 0) {
        this.db.exec(`
          CREATE VIRTUAL TABLE engrams_qfts USING fts5(concept, content, tags, questions, content=engrams, content_rowid=rowid);
        `);
        if (hasRows) this.db.exec(`INSERT INTO engrams_qfts(engrams_qfts) VALUES('rebuild')`);
      }
      this.db.exec(`
        CREATE TRIGGER engrams_ai AFTER INSERT ON engrams BEGIN
          INSERT INTO engrams_fts(rowid, concept, content, tags) VALUES (new.rowid, new.concept, new.content, new.tags);
          INSERT INTO engrams_qfts(rowid, concept, content, tags, questions)
            VALUES (new.rowid, new.concept, new.content, new.tags, new.questions);
        END;
        CREATE TRIGGER engrams_ad AFTER DELETE ON engrams BEGIN
          INSERT INTO engrams_fts(engrams_fts, rowid, concept, content, tags)
            VALUES('delete', old.rowid, old.concept, old.content, old.tags);
          INSERT INTO engrams_qfts(engrams_qfts, rowid, concept, content, tags, questions)
            VALUES('delete', old.rowid, old.concept, old.content, old.tags, old.questions);
        END;
        CREATE TRIGGER engrams_au AFTER UPDATE ON engrams BEGIN
          INSERT INTO engrams_fts(engrams_fts, rowid, concept, content, tags)
            VALUES('delete', old.rowid, old.concept, old.content, old.tags);
          INSERT INTO engrams_fts(rowid, concept, content, tags) VALUES (new.rowid, new.concept, new.content, new.tags);
          INSERT INTO engrams_qfts(engrams_qfts, rowid, concept, content, tags, questions)
            VALUES('delete', old.rowid, old.concept, old.content, old.tags, old.questions);
          INSERT INTO engrams_qfts(rowid, concept, content, tags, questions)
            VALUES (new.rowid, new.concept, new.content, new.tags, new.questions);
        END;
      `);
    })();
  }

  /**
   * Current memories of an agent that have no questions yet, most recently used first — the
   * work list for the question hand-off (0.22, plan §4.12). Session notes are skipped.
   */
  getEngramsMissingQuestions(agentId: string, limit: number, opts: QuestionScope = {}): Engram[] {
    const ex = opts.excludeTags ?? [];
    const rows = this.db.prepare(`
      SELECT * FROM engrams
      WHERE agent_id = ? AND questions IS NULL AND stage = 'active' AND retracted = 0
        AND superseded_by IS NULL AND memory_class != 'ephemeral'${ex.map(() => ' AND tags NOT LIKE ?').join('')}
      ORDER BY last_accessed DESC LIMIT ?
    `).all(agentId, ...ex.map((t) => `%"${t}"%`), limit) as any[];
    return rows.map(r => this.rowToEngram(r));
  }

  /** How many current memories of an agent carry questions, out of how many. */
  questionCoverage(agentId: string, opts: QuestionScope = {}): { withQuestions: number; total: number } {
    const ex = opts.excludeTags ?? [];
    const r = this.db.prepare(`
      SELECT SUM(CASE WHEN questions IS NOT NULL THEN 1 ELSE 0 END) AS q, COUNT(*) AS n FROM engrams
      WHERE agent_id = ? AND stage = 'active' AND retracted = 0 AND superseded_by IS NULL${ex.map(() => ' AND tags NOT LIKE ?').join('')}
    `).get(agentId, ...ex.map((t) => `%"${t}"%`)) as { q: number | null; n: number };
    return { withQuestions: r.q ?? 0, total: r.n };
  }

  /** Set (or replace) the questions a memory answers. The FTS trigger re-indexes the row. */
  setQuestions(id: string, questions: string[]): void {
    this.db.prepare('UPDATE engrams SET questions = ? WHERE id = ?')
      .run(questions.length ? JSON.stringify(questions) : null, id);
  }

  // --- Engram CRUD ---

  createEngram(input: EngramCreate): Engram {
    const now = new Date().toISOString();
    const id = randomUUID();
    const embeddingBlob = input.embedding
      ? Buffer.from(new Float32Array(input.embedding).buffer)
      : null;

    this.db.prepare(`
      INSERT INTO engrams (id, agent_id, concept, content, embedding, embedding_model, confidence, salience,
        access_count, last_accessed, created_at, salience_features, reason_codes, stage, tags, episode_id,
        ttl, memory_class, supersedes, task_status, task_priority, blocked_by, memory_type,
        sequence, references_json, origin_class, writer_session, recipe_id, valid_from, valid_to, questions, slot)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, input.agentId, input.concept, input.content, embeddingBlob,
      // Stamp the model with the vector (2026-10-24). This INSERT never wrote
      // embedding_model, so every fresh write in every consumer landed NULL and only
      // consolidation's re-embed ever filled it. Cosine thresholds (REDUNDANCY_THRESHOLD,
      // SIM_FLOOR) are calibrated per model, so a store has to be able to say which
      // model its vectors came from.
      embeddingBlob ? (input.embeddingModel ?? getModelId()) : null,
      input.confidence ?? 0.5,
      input.salience ?? 0.5,
      now, now,
      JSON.stringify(input.salienceFeatures ?? DEFAULT_SALIENCE_FEATURES),
      JSON.stringify(input.reasonCodes ?? []),
      JSON.stringify(input.tags ?? []),
      input.episodeId ?? null,
      input.ttl ?? null,
      input.memoryClass ?? 'working',
      input.supersedes ?? null,
      input.taskStatus ?? null,
      input.taskPriority ?? null,
      input.blockedBy ?? null,
      input.memoryType ?? 'unclassified',
      input.sequence ?? null,
      input.references && input.references.length > 0
        ? JSON.stringify(input.references) : null,
      input.originClass ?? null,
      input.writerSession ?? null,
      input.recipeId ?? null,
      input.validFrom ?? null,
      input.validTo ?? null,
      input.questions && input.questions.length > 0 ? JSON.stringify(input.questions) : null,
      input.slot ?? null,
    );

    // Add to slim cache (skip if not yet populated — first slim fetch will load it)
    if (this.slimCachePopulated) {
      this.cacheAdd({
        id,
        agentId: input.agentId,
        concept: input.concept,
        embedding: input.embedding ?? null,
        stage: 'active',
        retracted: false,
      });
    }

    return this.getEngram(id)!;
  }

  getEngram(id: string): Engram | null {
    const row = this.db.prepare('SELECT * FROM engrams WHERE id = ?').get(id) as any;
    return row ? this.rowToEngram(row) : null;
  }

  getEngramsByAgent(agentId: string, stage?: EngramStage, includeRetracted: boolean = false): Engram[] {
    let query = 'SELECT * FROM engrams WHERE agent_id = ?';
    const params: any[] = [agentId];

    if (stage) {
      query += ' AND stage = ?';
      params.push(stage);
    }
    if (!includeRetracted) {
      query += ' AND retracted = 0';
    }

    return (this.db.prepare(query).all(...params) as any[]).map(r => this.rowToEngram(r));
  }

  /**
   * Slim variant that returns only (id, concept, embedding) — the minimum needed
   * for the activation pipeline's pre-filter pass (cosine sim + concept-jaccard
   * survival check). Avoids materializing the content blob, tag JSON, salience
   * features JSON, etc. for ~10K rows when only ~200 will be deep-scored.
   *
   * Why: phase-breakdown spike (2026-05-08) showed the full SELECT * over 10K
   * engrams costs 440ms on a 17K-engram corpus — 40% of recall latency. Most
   * of that is row materialization of fields we don't read in the filter pass.
   */
  getEngramsByAgentSlim(
    agentId: string,
    stage?: EngramStage,
    includeRetracted: boolean = false
  ): Array<{ id: string; concept: string; embedding: number[] | null }> {
    if (this.slimCacheEnabled) {
      this.ensureSlimCachePopulated();
      const result: Array<{ id: string; concept: string; embedding: number[] | null }> = [];
      for (const entry of this.slimCache.values()) {
        if (entry.agentId !== agentId) continue;
        if (stage && entry.stage !== stage) continue;
        if (!includeRetracted && entry.retracted) continue;
        result.push({ id: entry.id, concept: entry.concept, embedding: entry.embedding });
      }
      return result;
    }
    // Cache disabled — fall back to direct SQL
    let query = 'SELECT id, concept, embedding FROM engrams WHERE agent_id = ?';
    const params: any[] = [agentId];

    if (stage) {
      query += ' AND stage = ?';
      params.push(stage);
    }
    if (!includeRetracted) {
      query += ' AND retracted = 0';
    }

    return (this.db.prepare(query).all(...params) as any[]).map(r => ({
      id: r.id as string,
      concept: r.concept as string,
      embedding: r.embedding ? Array.from(bufferToFloat32Array(r.embedding)) : null,
    }));
  }

  /** Slim variant for multi-agent (workspace-scoped) pre-filter. */
  getEngramsByAgentsSlim(
    agentIds: string[],
    stage?: EngramStage,
    includeRetracted: boolean = false
  ): Array<{ id: string; concept: string; embedding: number[] | null }> {
    if (agentIds.length === 0) return [];
    if (agentIds.length === 1) return this.getEngramsByAgentSlim(agentIds[0], stage, includeRetracted);

    if (this.slimCacheEnabled) {
      this.ensureSlimCachePopulated();
      const agentSet = new Set(agentIds);
      const result: Array<{ id: string; concept: string; embedding: number[] | null }> = [];
      for (const entry of this.slimCache.values()) {
        if (!agentSet.has(entry.agentId)) continue;
        if (stage && entry.stage !== stage) continue;
        if (!includeRetracted && entry.retracted) continue;
        result.push({ id: entry.id, concept: entry.concept, embedding: entry.embedding });
      }
      return result;
    }

    const placeholders = agentIds.map(() => '?').join(',');
    let query = `SELECT id, concept, embedding FROM engrams WHERE agent_id IN (${placeholders})`;
    const params: any[] = [...agentIds];

    if (stage) {
      query += ' AND stage = ?';
      params.push(stage);
    }
    if (!includeRetracted) {
      query += ' AND retracted = 0';
    }

    return (this.db.prepare(query).all(...params) as any[]).map(r => ({
      id: r.id as string,
      concept: r.concept as string,
      embedding: r.embedding ? Array.from(bufferToFloat32Array(r.embedding)) : null,
    }));
  }

  /**
   * Fetch full Engram rows for a list of IDs. Used after the pre-filter to hydrate
   * only the survivors that need deep scoring. Chunks IN-clause queries to stay
   * under SQLITE_LIMIT_VARIABLE_NUMBER (default 999).
   */
  getEngramsByIds(ids: string[]): Engram[] {
    if (ids.length === 0) return [];
    const CHUNK = 800;
    const result: Engram[] = [];
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = this.db.prepare(
        `SELECT * FROM engrams WHERE id IN (${placeholders})`
      ).all(...chunk) as any[];
      for (const r of rows) result.push(this.rowToEngram(r));
    }
    return result;
  }

  /**
   * Get engrams across multiple agents (workspace-scoped recall).
   * Used when workspace mode is enabled for hive memory sharing.
   */
  getEngramsByAgents(agentIds: string[], stage?: EngramStage, includeRetracted: boolean = false): Engram[] {
    if (agentIds.length === 0) return [];
    if (agentIds.length === 1) return this.getEngramsByAgent(agentIds[0], stage, includeRetracted);

    const placeholders = agentIds.map(() => '?').join(',');
    let query = `SELECT * FROM engrams WHERE agent_id IN (${placeholders})`;
    const params: any[] = [...agentIds];

    if (stage) {
      query += ' AND stage = ?';
      params.push(stage);
    }
    if (!includeRetracted) {
      query += ' AND retracted = 0';
    }

    return (this.db.prepare(query).all(...params) as any[]).map(r => this.rowToEngram(r));
  }

  /**
   * Tags of the most-accessed engrams, bounded IN SQL.
   *
   * Exists because the recall path's pronoun branch used to call
   * `getEngramsByAgents(agentIds, 'active')` — hydrating EVERY active engram
   * into JS, embeddings and all — then sort by accessCount in memory, keep the
   * top ten, and extract five tag words. Measured 2026-10-08 on an
   * 11k-retrievable store: 245ms mean / 280ms median whenever it ran, which was
   * 2.1% of real prompts (the words that trigger it include "it", "this",
   * "that" and "there") against 0.2% of benchmark probes — so it cost real
   * users ~62% of a recall and the benchmark never saw it. See
   * docs/recall-latency.md.
   *
   * ONE QUERY PER AGENT, deliberately. `agent_id IN (...)` makes SQLite abandon
   * the ordered index walk and sort the whole partition in a temp B-tree:
   * measured on the 11k-retrievable store, the IN form costs 86ms against
   * **0.03ms** for the equality form, because only the latter can walk
   * `idx_engrams_access` and stop at LIMIT. Agent-scoped recall passes a single
   * agent and hits the fast path either way; workspace-scoped recall would have
   * paid the 86ms on every pronoun query. The global top N is always contained
   * in the union of the per-agent top Ns, so merging in JS is exact, not an
   * approximation.
   *
   * Ordering is `access_count DESC, id`. The `id` tiebreak is deliberate: the
   * old JS sort broke ties on SQLite's scan order, which is arbitrary, so this
   * is both cheaper and more deterministic.
   */
  getTopAccessedTags(agentIds: string[], topN: number, stage: EngramStage = 'active'): string[][] {
    if (agentIds.length === 0 || topN <= 0) return [];
    const stmt = this.db.prepare(`
      SELECT tags, access_count AS accessCount, id FROM engrams
      WHERE agent_id = ? AND stage = ? AND retracted = 0
      ORDER BY access_count DESC, id
      LIMIT ?
    `);
    const rows: { tags: string; accessCount: number; id: string }[] = [];
    for (const agentId of agentIds) {
      rows.push(...(stmt.all(agentId, stage, topN) as { tags: string; accessCount: number; id: string }[]));
    }
    if (agentIds.length > 1) {
      rows.sort((a, b) => (b.accessCount - a.accessCount) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    }
    return rows.slice(0, topN).map(r => {
      try { return JSON.parse(r.tags) as string[]; } catch { return []; }
    });
  }

  /**
   * BM25 search across multiple agents (workspace-scoped).
   */
  searchBM25WithRankMultiAgent(agentIds: string[], query: string, limit: number = 10, opts: Bm25SearchOptions = {}): { engram: Engram; bm25Score: number }[] {
    if (agentIds.length === 0) return [];
    if (agentIds.length === 1) return this.searchBM25WithRank(agentIds[0], query, limit, opts);

    const sanitized = query
      .replace(/[^\w\s]/g, ' ')   // Split on punctuation so hyphenated IDs (PROJ-1000) match FTS5's separator-split tokens.
      .split(/\s+/)
      .filter(w => w.length > 1)
      .map(w => `"${w}"`)
      .join(' OR ');

    if (!sanitized) return [];
    const table = ftsTable(opts);

    // CTE prefilter — see searchBM25WithRank for rationale (567× speedup verified).
    try {
      const placeholders = agentIds.map(() => '?').join(',');
      const innerLimit = Math.max(limit * 5, 50);
      const rows = this.db.prepare(`
        WITH top_fts AS (
          SELECT rowid, rank FROM ${table} WHERE ${table} MATCH ? ORDER BY rank LIMIT ?
        )
        SELECT e.*, top_fts.rank FROM top_fts
        JOIN engrams e ON e.rowid = top_fts.rowid
        WHERE e.agent_id IN (${placeholders}) AND e.retracted = 0
        ORDER BY top_fts.rank
        LIMIT ?
      `).all(sanitized, innerLimit, ...agentIds, limit) as any[];

      return rows.map(r => ({
        engram: this.rowToEngram(r),
        bm25Score: Math.abs(r.rank ?? 0) / (1 + Math.abs(r.rank ?? 0)),
      }));
    } catch {
      return [];
    }
  }

  /**
   * Get all distinct agent IDs that share a workspace (requires coord_agents table).
   * Returns just the queried agentId if coordination tables don't exist.
   */
  getWorkspaceAgentIds(agentId: string, workspace: string): string[] {
    try {
      // Return agent names (not UUIDs) — engrams.agent_id uses name strings
      const rows = this.db.prepare(
        `SELECT DISTINCT name FROM coord_agents WHERE workspace = ? AND status != 'dead'`
      ).all(workspace) as Array<{ name: string }>;
      const names = rows.map(r => r.name);
      // Ensure the querying agent is always included
      if (!names.includes(agentId)) names.push(agentId);
      return names;
    } catch {
      // No coordination tables — fall back to single agent
      return [agentId];
    }
  }

  /**
   * Touch an engram: increment access count, update last_accessed, and
   * nudge confidence upward. Each retrieval is weak evidence the memory
   * is useful — bounded so only explicit feedback can push confidence
   * above 0.85. Diminishing returns: first accesses matter most.
   *
   * Boost: +0.02 per access, scaled by 1/sqrt(accessCount+1), capped at 0.85.
   *
   * 0.22.6: with AWM_RANK_COUNT=used, being returned is no longer evidence of accuracy and the
   * nudge is off: confidence then rises on use (feedback, implicit credit, reinforcement). Off by
   * default, so the nudge stays. The access count always rises: the forgetting pass reads it.
   */
  touchEngram(id: string): void {
    const conf = returnRaisesConfidence() ? ', confidence = MIN(0.85, confidence + 0.02 / (1.0 + sqrt(access_count)))' : '';
    this.db.prepare(`
      UPDATE engrams
      SET access_count = access_count + 1,
          last_accessed = ?${conf}
      WHERE id = ?
    `).run(new Date().toISOString(), id);
  }

  /**
   * Move an engram to a new stage, recording WHEN. The timestamp is written here
   * rather than at the six consolidation call sites so a future transition cannot
   * forget it; see `Engram.stageChangedAt` for why the column exists.
   */
  updateStage(id: string, stage: EngramStage): void {
    this.db.prepare('UPDATE engrams SET stage = ?, stage_changed_at = ? WHERE id = ?')
      .run(stage, new Date().toISOString(), id);
    this.cacheUpdateStage(id, stage);
  }

  /**
   * Replace an engram's content. Used by the fade phase of consolidation
   * (Paper 1: storage degradation) to coarsen un-recalled memories without
   * deleting them — concept + tags stay intact for tag-based retrieval, but
   * BM25 content surface area shrinks.
   */
  updateContent(id: string, content: string): void {
    this.db.prepare('UPDATE engrams SET content = ? WHERE id = ?').run(content, id);
  }

  updateConfidence(id: string, confidence: number): void {
    this.db.prepare('UPDATE engrams SET confidence = ? WHERE id = ?').run(
      Math.max(0, Math.min(1, confidence)), id
    );
  }

  updateEmbedding(id: string, embedding: number[], modelId: string = getModelId()): void {
    const blob = Buffer.from(new Float32Array(embedding).buffer);
    if (modelId) {
      this.db.prepare('UPDATE engrams SET embedding = ?, embedding_model = ? WHERE id = ?').run(blob, modelId, id);
    } else {
      this.db.prepare('UPDATE engrams SET embedding = ? WHERE id = ?').run(blob, id);
    }
    this.cacheUpdateEmbedding(id, embedding);
  }

  retractEngram(id: string, retractedBy: string | null): void {
    this.db.prepare(`
      UPDATE engrams SET retracted = 1, retracted_by = ?, retracted_at = ? WHERE id = ?
    `).run(retractedBy, new Date().toISOString(), id);
    this.cacheRetract(id);
  }

  /**
   * Delete an engram and everything that points at it.
   *
   * `associations` cascades (its FKs declare ON DELETE CASCADE), but
   * `retrieval_feedback`, `entity_mentions` and `staging_events` carry a bare
   * `engram_id TEXT` with no foreign key, so deleting an engram used to strand their
   * rows. Measured on the live store 2026-10-12: **571 orphaned retrieval_feedback
   * rows and 3 orphaned entity_mentions**, present in the pre-purge backup too, so
   * they accumulated over time rather than in one incident. Inert for recall, but
   * they corrupt any join that assumes referential integrity — including the
   * feedback-weighted scoring channel's own counts.
   *
   * One transaction, so a crash cannot leave the half-deleted state this is fixing.
   * `activation_events` is deliberately NOT touched: its `engram_ids` is a JSON array
   * describing a recall that really happened, and editing history to remove one id
   * would falsify the event rather than tidy it.
   */
  deleteEngram(id: string): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM retrieval_feedback WHERE engram_id = ?').run(id);
      this.db.prepare('DELETE FROM entity_mentions WHERE engram_id = ?').run(id);
      this.db.prepare('DELETE FROM staging_events WHERE engram_id = ?').run(id);
      this.db.prepare('DELETE FROM engrams WHERE id = ?').run(id);
    })();
    this.cacheRemove(id);
  }

  /**
   * Time warp — shift all timestamps backward by ms milliseconds.
   * Used for testing time-dependent behavior (decay, forgetting).
   * Returns count of records shifted.
   */
  timeWarp(agentId: string, ms: number): number {
    let count = 0;
    const shiftSec = Math.round(ms / 1000);
    // Shift engram timestamps
    const r1 = this.db.prepare(`
      UPDATE engrams SET
        created_at = datetime(created_at, '-${shiftSec} seconds'),
        last_accessed = datetime(last_accessed, '-${shiftSec} seconds')
      WHERE agent_id = ?
    `).run(agentId);
    count += r1.changes;
    // Shift association timestamps
    const r2 = this.db.prepare(`
      UPDATE associations SET
        created_at = datetime(created_at, '-${shiftSec} seconds'),
        last_activated = datetime(last_activated, '-${shiftSec} seconds')
      WHERE from_engram_id IN (SELECT id FROM engrams WHERE agent_id = ?)
         OR to_engram_id IN (SELECT id FROM engrams WHERE agent_id = ?)
    `).run(agentId, agentId);
    count += r2.changes;
    return count;
  }

  // --- Full-text search (BM25) ---

  searchBM25(agentId: string, query: string, limit: number = 10): Engram[] {
    return this.searchBM25WithRank(agentId, query, limit).map(r => r.engram);
  }

  /**
   * Vector similarity top-K search. SQLite has no native vector index, so we
   * iterate over the slim cache, compute cosine similarity in-process, and
   * return the top-K nearest neighbors. PGlite uses pgvector + ivfflat for
   * the same operation in O(log N).
   *
   * Returns engrams with their cosine distance (0 = identical, 2 = opposite)
   * to match the PGlite contract. Activation engine consumes `1 - distance`
   * as the cosine similarity score.
   */
  searchByVector(
    agentId: string,
    vec: number[],
    limit: number = 10,
  ): Array<{ engram: Engram; distance: number }> {
    if (!vec || vec.length === 0) return [];
    // Include both 'active' and 'fading' — faded engrams retain their embedding
    // (Paper 1: storage degradation; only content is trimmed) so they should still
    // participate in vector recall. Concept + tags + truncated content remain in BM25.
    const activeSlim = this.getEngramsByAgentSlim(agentId, 'active', false);
    const fadingSlim = this.getEngramsByAgentSlim(agentId, 'fading', false);
    const slim = activeSlim.concat(fadingSlim);
    const scored: Array<{ id: string; sim: number }> = [];
    for (const e of slim) {
      if (!e.embedding) continue;
      const sim = cosineSimilarity(vec, e.embedding);
      scored.push({ id: e.id, sim });
    }
    scored.sort((a, b) => b.sim - a.sim);
    const topIds = scored.slice(0, limit).map(s => s.id);
    if (topIds.length === 0) return [];
    const engrams = this.getEngramsByIds(topIds);
    const engramMap = new Map(engrams.map(e => [e.id, e]));
    return scored
      .slice(0, limit)
      .map(s => ({ engram: engramMap.get(s.id), sim: s.sim }))
      .filter((x): x is { engram: Engram; sim: number } => x.engram !== undefined)
      .map(x => ({ engram: x.engram, distance: 1 - x.sim }));
  }

  /**
   * BM25 search returning rank scores alongside engrams.
   * FTS5 rank is negative (lower = better match).
   * We normalize to 0-1 where higher = better.
   */
  searchBM25WithRank(agentId: string, query: string, limit: number = 10, opts: Bm25SearchOptions = {}): { engram: Engram; bm25Score: number }[] {
    // Sanitize query for FTS5: quote each word to prevent column name interpretation
    const sanitized = query
      .replace(/[^\w\s]/g, ' ')   // Split on punctuation so hyphenated IDs (PROJ-1000) match FTS5's separator-split tokens.
      .split(/\s+/)
      .filter(w => w.length > 1)
      .map(w => `"${w}"`)
      .join(' OR ');

    if (!sanitized) return [];
    const table = ftsTable(opts);

    // CTE prefilter: force FTS5 to apply LIMIT before joining engrams.
    //
    // Why: the obvious query (JOIN engrams_fts ON rowid + WHERE MATCH + ORDER BY rank LIMIT N)
    // makes SQLite's planner materialize ALL matching FTS rows joined with engrams
    // before applying LIMIT. With wide OR queries on a 17K-engram index, that's
    // thousands of row materializations including 1.5KB embedding blobs — measured
    // at 3682ms for a 5-term OR query.
    //
    // The CTE forces FTS5 to LIMIT first (sub-ms), then join only the top-K rowids.
    // Same query plan, 567× faster (3682ms → 6ms verified on 17K engrams).
    //
    // The inner LIMIT (limit * 5) over-fetches because the agent_id + retracted
    // filter is applied AFTER the CTE. limit*5 gives enough headroom that filtered
    // results still satisfy the outer LIMIT for typical workloads (single agent
    // dominant, low retracted rate).
    try {
      const innerLimit = Math.max(limit * 5, 50);
      const rows = this.db.prepare(`
        WITH top_fts AS (
          SELECT rowid, rank FROM ${table} WHERE ${table} MATCH ? ORDER BY rank LIMIT ?
        )
        SELECT e.*, top_fts.rank FROM top_fts
        JOIN engrams e ON e.rowid = top_fts.rowid
        WHERE e.agent_id = ? AND e.retracted = 0
        ORDER BY top_fts.rank
        LIMIT ?
      `).all(sanitized, innerLimit, agentId, limit) as any[];

      return rows.map(r => ({
        engram: this.rowToEngram(r),
        // Normalize: rank is negative, more negative = better match.
        // |rank| / (1 + |rank|) gives 0-1 where higher = better.
        bm25Score: Math.abs(r.rank ?? 0) / (1 + Math.abs(r.rank ?? 0)),
      }));
    } catch {
      return [];
    }
  }

  // --- Diagnostic search (deterministic, not cognitive) ---

  search(query: SearchQuery): Engram[] {
    let sql = 'SELECT * FROM engrams WHERE agent_id = ?';
    const params: any[] = [query.agentId];

    if (query.text) {
      sql += ' AND (content LIKE ? OR concept LIKE ?)';
      params.push(`%${query.text}%`, `%${query.text}%`);
    }
    if (query.concept) {
      sql += ' AND concept = ?';
      params.push(query.concept);
    }
    if (query.stage) {
      sql += ' AND stage = ?';
      params.push(query.stage);
    }
    if (query.retracted !== undefined) {
      sql += ' AND retracted = ?';
      params.push(query.retracted ? 1 : 0);
    }

    // ── Tag filters (0.8 Cluster B) ──
    // AND-set: merge legacy `tags` + new `tagsAll`. Both apply (intersection).
    const allTags = [...(query.tags ?? []), ...(query.tagsAll ?? [])];
    if (allTags.length > 0) {
      for (const tag of allTags) {
        sql += ' AND tags LIKE ?';
        params.push(`%"${tag}"%`);
      }
    }
    // OR-set: at least one must match.
    if (query.tagsAny && query.tagsAny.length > 0) {
      const ors = query.tagsAny.map(() => 'tags LIKE ?').join(' OR ');
      sql += ` AND (${ors})`;
      for (const tag of query.tagsAny) params.push(`%"${tag}"%`);
    }
    // NOT-set: none may match.
    if (query.tagsNone && query.tagsNone.length > 0) {
      const ors = query.tagsNone.map(() => 'tags LIKE ?').join(' OR ');
      sql += ` AND NOT (${ors})`;
      for (const tag of query.tagsNone) params.push(`%"${tag}"%`);
    }

    // ── Sort (0.8 Cluster B) ──
    // Default preserves legacy behavior (last_accessed DESC). Map TS camelCase
    // to SQL snake_case. `sequence` puts NULLs last via (col IS NULL) trick.
    const sortCol = ({
      createdAt: 'created_at',
      sequence: 'sequence',
      salience: 'salience',
      confidence: 'confidence',
      lastAccessed: 'last_accessed',
    } as const)[query.sortBy ?? 'lastAccessed'];
    const dir = query.sortOrder === 'asc' ? 'ASC' : 'DESC';
    if (query.sortBy === 'sequence') {
      // NULLs last regardless of direction so engrams without a story-time
      // value don't shuffle into the middle of sequenced results.
      sql += ` ORDER BY (sequence IS NULL), sequence ${dir}`;
    } else {
      sql += ` ORDER BY ${sortCol} ${dir}`;
    }

    sql += ` LIMIT ? OFFSET ?`;
    params.push(query.limit ?? 50, query.offset ?? 0);

    return (this.db.prepare(sql).all(...params) as any[]).map(r => this.rowToEngram(r));
  }

  /**
   * Get the most recently created engram for an agent (for temporal adjacency edges).
   */
  getLatestEngram(agentId: string, excludeId?: string): Engram | null {
    let sql = 'SELECT * FROM engrams WHERE agent_id = ? AND retracted = 0';
    const params: any[] = [agentId];
    if (excludeId) {
      sql += ' AND id != ?';
      params.push(excludeId);
    }
    // FIX 2026-08-23: created_at is millisecond-resolution ISO text, so two engrams
    // written in the same millisecond TIE and "most recent" became whichever row the
    // engine happened to return. Surfaced on Linux (same-ms writes) while passing on
    // Windows, whose coarser timer separated them. rowid is monotonic with insert
    // order, so it is both deterministic AND chronologically correct as a tiebreak.
    sql += ' ORDER BY created_at DESC, rowid DESC LIMIT 1';
    const row = this.db.prepare(sql).get(...params) as any;
    return row ? this.rowToEngram(row) : null;
  }

  // --- Task management ---

  updateTaskStatus(id: string, status: TaskStatus): void {
    this.db.prepare('UPDATE engrams SET task_status = ? WHERE id = ?').run(status, id);
  }

  updateTaskPriority(id: string, priority: TaskPriority): void {
    this.db.prepare('UPDATE engrams SET task_priority = ? WHERE id = ?').run(priority, id);
  }

  updateBlockedBy(id: string, blockedBy: string | null): void {
    this.db.prepare('UPDATE engrams SET blocked_by = ?, task_status = ? WHERE id = ?')
      .run(blockedBy, blockedBy ? 'blocked' : 'open', id);
  }

  /**
   * Get tasks for an agent, optionally filtered by status.
   * Results ordered by priority (urgent > high > medium > low), then creation date.
   */
  getTasks(agentId: string, status?: TaskStatus): Engram[] {
    let sql = 'SELECT * FROM engrams WHERE agent_id = ? AND task_status IS NOT NULL AND retracted = 0';
    const params: any[] = [agentId];
    if (status) {
      sql += ' AND task_status = ?';
      params.push(status);
    }
    sql += ` ORDER BY
      CASE task_priority
        WHEN 'urgent' THEN 0
        WHEN 'high' THEN 1
        WHEN 'medium' THEN 2
        WHEN 'low' THEN 3
        ELSE 4
      END,
      created_at DESC`;
    return (this.db.prepare(sql).all(...params) as any[]).map(r => this.rowToEngram(r));
  }

  /**
   * Get the next actionable task — highest priority that's not blocked or done.
   */
  getNextTask(agentId: string): Engram | null {
    const row = this.db.prepare(`
      SELECT * FROM engrams
      WHERE agent_id = ? AND task_status IN ('open', 'in_progress') AND retracted = 0
      ORDER BY
        CASE task_status WHEN 'in_progress' THEN 0 ELSE 1 END,
        CASE task_priority
          WHEN 'urgent' THEN 0
          WHEN 'high' THEN 1
          WHEN 'medium' THEN 2
          WHEN 'low' THEN 3
          ELSE 4
        END,
        created_at ASC
      LIMIT 1
    `).get(agentId) as any;
    return row ? this.rowToEngram(row) : null;
  }

  // --- Supersession ---

  /**
   * Mark an engram as superseded by another.
   * The old memory stays in the DB (historical) but gets down-ranked in recall.
   */
  supersedeEngram(oldId: string, newId: string): void {
    if (oldId === newId) return; // a memory never supersedes itself (it would vanish from recall)
    this.db.prepare('UPDATE engrams SET superseded_by = ? WHERE id = ?').run(newId, oldId);
    this.db.prepare('UPDATE engrams SET supersedes = ? WHERE id = ?').run(oldId, newId);
  }

  /**
   * Undo a supersession: `oldId` is current again, but only if `byId` is still what replaced it.
   * Returns whether anything changed.
   */
  unsupersedeEngram(oldId: string, byId: string): boolean {
    return this.db.prepare('UPDATE engrams SET superseded_by = NULL WHERE id = ? AND superseded_by = ?').run(oldId, byId).changes > 0;
  }

  /**
   * Find the most recent active engram matching `concept` (case-insensitive,
   * trimmed) and all of `requiredTags`. Excludes superseded and retracted
   * engrams. Used by /memory/supersede Form B (0.8 Cluster D) and by
   * /memory/write's references[] resolution.
   *
   * Returns null if no match.
   */
  findActiveMatchByConcept(
    agentId: string,
    concept: string,
    requiredTags?: string[],
  ): Engram | null {
    let sql = `SELECT * FROM engrams
               WHERE agent_id = ?
               AND LOWER(TRIM(concept)) = LOWER(TRIM(?))
               AND stage = 'active'
               AND retracted = 0
               AND superseded_by IS NULL`;
    const params: any[] = [agentId, concept];
    if (requiredTags && requiredTags.length > 0) {
      for (const tag of requiredTags) {
        sql += ' AND tags LIKE ?';
        params.push(`%"${tag}"%`);
      }
    }
    // FIX 2026-08-23: created_at is millisecond-resolution ISO text, so two engrams
    // written in the same millisecond TIE and "most recent" became whichever row the
    // engine happened to return. Surfaced on Linux (same-ms writes) while passing on
    // Windows, whose coarser timer separated them. rowid is monotonic with insert
    // order, so it is both deterministic AND chronologically correct as a tiebreak.
    sql += ' ORDER BY created_at DESC, rowid DESC LIMIT 1';
    const row = this.db.prepare(sql).get(...params) as any;
    return row ? this.rowToEngram(row) : null;
  }

  /**
   * Check if an engram has been superseded.
   */
  isSuperseded(id: string): boolean {
    const row = this.db.prepare('SELECT superseded_by FROM engrams WHERE id = ?').get(id) as any;
    return row?.superseded_by != null;
  }

  updateMemoryClass(id: string, memoryClass: MemoryClass): void {
    this.db.prepare('UPDATE engrams SET memory_class = ? WHERE id = ?').run(memoryClass, id);
  }

  updateTags(id: string, tags: string[]): void {
    this.db.prepare('UPDATE engrams SET tags = ? WHERE id = ?').run(JSON.stringify(tags), id);
  }

  // --- Associations ---

  upsertAssociation(
    fromId: string, toId: string, weight: number,
    type: AssociationType = 'hebbian', confidence: number = 0.5
  ): Association {
    const now = new Date().toISOString();
    const id = randomUUID();

    this.db.prepare(`
      INSERT INTO associations (id, from_engram_id, to_engram_id, weight, confidence, type, activation_count, created_at, last_activated)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
      ON CONFLICT(from_engram_id, to_engram_id) DO UPDATE SET
        weight = ?, confidence = ?, last_activated = ?, activation_count = activation_count + 1
    `).run(id, fromId, toId, weight, confidence, type, now, now, weight, confidence, now);

    return this.getAssociation(fromId, toId)!;
  }

  getAssociation(fromId: string, toId: string): Association | null {
    const row = this.db.prepare(
      'SELECT * FROM associations WHERE from_engram_id = ? AND to_engram_id = ?'
    ).get(fromId, toId) as any;
    return row ? this.rowToAssociation(row) : null;
  }

  getAssociationsFor(engramId: string): Association[] {
    const rows = this.db.prepare(
      'SELECT * FROM associations WHERE from_engram_id = ? OR to_engram_id = ?'
    ).all(engramId, engramId);
    return (rows as any[]).map(r => this.rowToAssociation(r));
  }

  /**
   * Aggregate association stats per engram — count of edges and sum of weights.
   *
   * Why: the activation scoring loop only uses `associations.length` (Hebbian gate)
   * and `sum of weights` (Hebbian mean + centrality). It doesn't read individual
   * association fields. Returning scalar stats avoids materializing thousands of
   * Association objects.
   *
   * Phase-breakdown spike (2026-05-08, post-0.7.10) showed
   * `getAssociationsForBatch` over ~300 survivors took 222ms (25% of recall floor).
   * Stats-only aggregate via a single GROUP BY drops this to ~20ms.
   *
   * Graph walk still needs full Association rows, but it operates on top-N
   * (~30 candidates) — its per-call `getAssociationsFor` is cheap.
   */
  getAssociationStatsForBatch(engramIds: string[]): Map<string, { count: number; sumWeight: number }> {
    const result = new Map<string, { count: number; sumWeight: number }>();
    if (engramIds.length === 0) return result;

    const CHUNK = 400;
    for (let i = 0; i < engramIds.length; i += CHUNK) {
      const chunk = engramIds.slice(i, i + CHUNK);
      const placeholders = chunk.map(() => '?').join(',');
      // UNION ALL counts each association once per endpoint that's in the candidate
      // set — same semantics as the existing getAssociationsForBatch which buckets
      // associations under both their from and to engram. Self-loops would be
      // double-counted, but they're rare in practice and the prior code handled them
      // identically.
      const rows = this.db.prepare(
        `SELECT id, SUM(cnt) AS count, SUM(sw) AS sum_weight FROM (
           SELECT from_engram_id AS id, 1 AS cnt, weight AS sw FROM associations WHERE from_engram_id IN (${placeholders})
           UNION ALL
           SELECT to_engram_id AS id, 1 AS cnt, weight AS sw FROM associations WHERE to_engram_id IN (${placeholders})
         )
         WHERE id IN (${placeholders})
         GROUP BY id`
      ).all(...chunk, ...chunk, ...chunk) as Array<{ id: string; count: number; sum_weight: number }>;

      for (const r of rows) {
        result.set(r.id, { count: r.count, sumWeight: r.sum_weight });
      }
    }
    // Ensure every requested id has an entry (even zero-edge engrams)
    for (const id of engramIds) {
      if (!result.has(id)) result.set(id, { count: 0, sumWeight: 0 });
    }
    return result;
  }

  /**
   * Batch variant of getAssociationsFor — fetches associations for many engrams
   * in a single query, returning a Map keyed by engram id.
   *
   * Why: per-candidate `getAssociationsFor` calls inside the activation scoring
   * loop are an N+1. Measured at 1300ms for 10K candidates (sub-ms per call but
   * accumulating). One IN-clause query reduces this to ~50ms.
   */
  getAssociationsForBatch(engramIds: string[]): Map<string, Association[]> {
    const result = new Map<string, Association[]>();
    if (engramIds.length === 0) return result;

    // SQLite's default SQLITE_LIMIT_VARIABLE_NUMBER is 999. Chunk to stay safely below.
    // We bind each id twice (from + to), so chunks of 400 use 800 placeholders.
    const CHUNK = 400;
    for (let i = 0; i < engramIds.length; i += CHUNK) {
      const chunk = engramIds.slice(i, i + CHUNK);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = this.db.prepare(
        `SELECT * FROM associations
         WHERE from_engram_id IN (${placeholders}) OR to_engram_id IN (${placeholders})`
      ).all(...chunk, ...chunk) as any[];
      for (const r of rows) {
        const a = this.rowToAssociation(r);
        // Bucket by both endpoints — getAssociationsFor returns either-direction matches.
        const fromList = result.get(a.fromEngramId) ?? [];
        fromList.push(a);
        result.set(a.fromEngramId, fromList);
        if (a.toEngramId !== a.fromEngramId) {
          const toList = result.get(a.toEngramId) ?? [];
          toList.push(a);
          result.set(a.toEngramId, toList);
        }
      }
    }
    // Ensure every requested id has an entry (even if empty) so callers can
    // .get() without null-checking.
    for (const id of engramIds) {
      if (!result.has(id)) result.set(id, []);
    }
    return result;
  }

  getOutgoingAssociations(engramId: string): Association[] {
    const rows = this.db.prepare(
      'SELECT * FROM associations WHERE from_engram_id = ?'
    ).all(engramId);
    return (rows as any[]).map(r => this.rowToAssociation(r));
  }

  countAssociationsFor(engramId: string): number {
    const row = this.db.prepare(
      'SELECT COUNT(*) as count FROM associations WHERE from_engram_id = ?'
    ).get(engramId) as any;
    return row.count;
  }

  getWeakestAssociation(engramId: string): Association | null {
    const row = this.db.prepare(
      'SELECT * FROM associations WHERE from_engram_id = ? ORDER BY weight ASC LIMIT 1'
    ).get(engramId) as any;
    return row ? this.rowToAssociation(row) : null;
  }

  deleteAssociation(id: string): void {
    this.db.prepare('DELETE FROM associations WHERE id = ?').run(id);
  }

  getAllAssociations(agentId: string): Association[] {
    const rows = this.db.prepare(`
      SELECT a.* FROM associations a
      JOIN engrams e ON a.from_engram_id = e.id
      WHERE e.agent_id = ?
    `).all(agentId);
    return (rows as any[]).map(r => this.rowToAssociation(r));
  }

  // --- Eviction ---

  getEvictionCandidates(agentId: string, limit: number): Engram[] {
    // Lowest combined score: low salience + low access + low confidence + oldest
    const rows = this.db.prepare(`
      SELECT * FROM engrams
      WHERE agent_id = ? AND stage = 'active' AND retracted = 0
      ORDER BY (salience * 0.3 + confidence * 0.3 + (CAST(access_count AS REAL) / (access_count + 5)) * 0.2 +
        (1.0 / (1.0 + (julianday('now') - julianday(last_accessed)))) * 0.2) ASC
      LIMIT ?
    `).all(agentId, limit) as any[];
    return rows.map(r => this.rowToEngram(r));
  }

  getActiveCount(agentId: string): number {
    const row = this.db.prepare(
      "SELECT COUNT(*) as count FROM engrams WHERE agent_id = ? AND stage = 'active'"
    ).get(agentId) as any;
    return row.count;
  }

  getStagingCount(agentId: string): number {
    const row = this.db.prepare(
      "SELECT COUNT(*) as count FROM engrams WHERE agent_id = ? AND stage = 'staging'"
    ).get(agentId) as any;
    return row.count;
  }

  // --- Staging buffer ---

  /**
   * Active ephemeral notes past their TTL (0.20 session scope). Until now only
   * staged rows carried a TTL anyone read; `memory_class = ephemeral` was a
   * reason code and nothing else.
   */
  getExpiredEphemeral(): Engram[] {
    const now = Date.now();
    const rows = this.db.prepare(`
      SELECT * FROM engrams WHERE stage = 'active' AND memory_class = 'ephemeral' AND ttl IS NOT NULL AND retracted = 0
    `).all() as any[];
    return rows
      .map(r => this.rowToEngram(r))
      .filter(e => e.ttl && (e.createdAt.getTime() + e.ttl) < now);
  }

  /** Per-session execution state (0.20): one row per (agent, session), beside the agent-level slot. */
  saveSessionCheckpoint(agentId: string, sessionId: string, state: ConsciousState): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO session_checkpoints (agent_id, session_id, execution_state, checkpoint_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(agent_id, session_id) DO UPDATE SET
        execution_state = excluded.execution_state,
        checkpoint_at = excluded.checkpoint_at
    `).run(agentId, sessionId, JSON.stringify(state), now);
  }

  getSessionCheckpoint(agentId: string, sessionId: string): { state: ConsciousState; checkpointAt: Date } | null {
    const row = this.db.prepare('SELECT execution_state, checkpoint_at FROM session_checkpoints WHERE agent_id = ? AND session_id = ?')
      .get(agentId, sessionId) as { execution_state: string; checkpoint_at: string } | undefined;
    if (!row) return null;
    try { return { state: JSON.parse(row.execution_state), checkpointAt: new Date(row.checkpoint_at) }; } catch { return null; }
  }

  getExpiredStaging(): Engram[] {
    const now = Date.now();
    const rows = this.db.prepare(`
      SELECT * FROM engrams WHERE stage = 'staging' AND ttl IS NOT NULL
    `).all() as any[];

    return rows
      .map(r => this.rowToEngram(r))
      .filter(e => e.ttl && (e.createdAt.getTime() + e.ttl) < now);
  }

  // --- Eval event logging ---

  logActivationEvent(event: ActivationEvent): void {
    this.db.prepare(`
      INSERT INTO activation_events (id, agent_id, timestamp, context, results_returned, top_score, latency_ms, engram_ids)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.id, event.agentId, event.timestamp.toISOString(),
      event.context, event.resultsReturned, event.topScore,
      event.latencyMs, JSON.stringify(event.engramIds)
    );
  }

  logStagingEvent(event: StagingEvent): void {
    this.db.prepare(`
      INSERT INTO staging_events (engram_id, agent_id, action, resonance_score, timestamp, age_ms)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      event.engramId, event.agentId, event.action,
      event.resonanceScore, event.timestamp.toISOString(), event.ageMs
    );
  }

  logRetrievalFeedback(activationEventId: string | null, engramId: string, useful: boolean, context: string): void {
    this.db.prepare(`
      INSERT INTO retrieval_feedback (id, activation_event_id, engram_id, useful, context, timestamp)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), activationEventId, engramId, useful ? 1 : 0, context, new Date().toISOString());
    if (useful) {
      const row = this.db.prepare('SELECT tags FROM engrams WHERE id = ?').get(engramId) as { tags: string } | undefined;
      if (row && isAccurateCredit(context, projectNamesOf(safeTags(row.tags)))) {
        this.db.prepare('UPDATE engrams SET use_count = COALESCE(use_count, access_count) + 1 WHERE id = ?').run(engramId);
      }
    }
  }

  /**
   * One-time use_count backfill (see src/core/use-count.ts): returns before the store's first
   * implicit-feedback row, plus accurate credits. A store with no feedback keeps its access counts.
   */
  private backfillUseCount(): void {
    const start = (this.db.prepare(`SELECT MIN(timestamp) AS t FROM retrieval_feedback WHERE context LIKE 'implicit:%'`).get() as { t: string | null }).t;
    if (!start) { this.db.exec('UPDATE engrams SET use_count = access_count'); return; }
    const returnedSince = new Map<string, number>();
    for (const ev of this.db.prepare('SELECT engram_ids FROM activation_events WHERE timestamp >= ?').iterate(start) as Iterable<{ engram_ids: string }>) {
      for (const id of safeTags(ev.engram_ids)) returnedSince.set(id, (returnedSince.get(id) ?? 0) + 1);
    }
    const projects = new Map<string, Set<string>>();
    for (const r of this.db.prepare('SELECT id, tags FROM engrams').iterate() as Iterable<{ id: string; tags: string }>) projects.set(r.id, projectNamesOf(safeTags(r.tags)));
    const used = new Map<string, number>();
    for (const f of this.db.prepare('SELECT engram_id, context FROM retrieval_feedback WHERE useful = 1').iterate() as Iterable<{ engram_id: string; context: string }>) {
      if (isAccurateCredit(f.context, projects.get(f.engram_id) ?? new Set())) used.set(f.engram_id, (used.get(f.engram_id) ?? 0) + 1);
    }
    const up = this.db.prepare('UPDATE engrams SET use_count = ? WHERE id = ?');
    this.db.transaction(() => {
      for (const r of this.db.prepare('SELECT id, access_count FROM engrams').all() as Array<{ id: string; access_count: number }>) {
        up.run(Math.max(0, r.access_count - (returnedSince.get(r.id) ?? 0)) + (used.get(r.id) ?? 0), r.id);
      }
    })();
  }

  // --- Eval metrics queries ---

  getRetrievalPrecision(agentId: string, windowHours: number = 24): number {
    const since = new Date(Date.now() - windowHours * 3600_000).toISOString();
    const row = this.db.prepare(`
      SELECT
        COUNT(CASE WHEN useful = 1 THEN 1 END) as useful_count,
        COUNT(*) as total_count
      FROM retrieval_feedback rf
      LEFT JOIN activation_events ae ON rf.activation_event_id = ae.id
      JOIN engrams e ON rf.engram_id = e.id
      WHERE e.agent_id = ? AND rf.timestamp > ?
    `).get(agentId, since) as any;

    return row.total_count > 0 ? row.useful_count / row.total_count : 0;
  }

  getStagingMetrics(agentId: string): { promoted: number; discarded: number; expired: number } {
    const row = this.db.prepare(`
      SELECT
        COUNT(CASE WHEN action = 'promoted' THEN 1 END) as promoted,
        COUNT(CASE WHEN action = 'discarded' THEN 1 END) as discarded,
        COUNT(CASE WHEN action = 'expired' THEN 1 END) as expired
      FROM staging_events WHERE agent_id = ?
    `).get(agentId) as any;
    return { promoted: row.promoted, discarded: row.discarded, expired: row.expired };
  }

  getActivationStats(agentId: string, windowHours: number = 24): {
    count: number; avgLatencyMs: number; p50LatencyMs: number; p90LatencyMs: number; p95LatencyMs: number;
  } {
    const since = new Date(Date.now() - windowHours * 3600_000).toISOString();
    const rows = this.db.prepare(`
      SELECT latency_ms FROM activation_events
      WHERE agent_id = ? AND timestamp > ?
      ORDER BY latency_ms ASC
    `).all(agentId, since) as { latency_ms: number }[];

    if (rows.length === 0) return { count: 0, avgLatencyMs: 0, p50LatencyMs: 0, p90LatencyMs: 0, p95LatencyMs: 0 };

    // 0.14.3: p50/p90 added. The column mixes warm recalls with cold model loads
    // and stalls (live store: mean 20 s, median 1.6 s, max 38 min), so the mean
    // is not a usable number; percentiles are. Rows are already sorted ASC.
    const pct = (q: number) => rows[Math.min(Math.floor(rows.length * q), rows.length - 1)].latency_ms;
    const total = rows.reduce((s, r) => s + r.latency_ms, 0);
    return {
      count: rows.length,
      avgLatencyMs: total / rows.length,
      p50LatencyMs: pct(0.5),
      p90LatencyMs: pct(0.9),
      p95LatencyMs: pct(0.95),
    };
  }

  /**
   * 0.14.3: feedback rows in the window that are JOINED to an activation event.
   * Unlinked rows (activation_event_id IS NULL — all 872 rows written before
   * 0.14.3) are excluded on purpose: this is the recall→use signal, and a row
   * that cannot be traced to a recall does not measure it.
   */
  getLinkedFeedbackStats(agentId: string, windowHours: number = 24 * 7): { total: number; useful: number } {
    const since = new Date(Date.now() - windowHours * 3600_000).toISOString();
    const row = this.db.prepare(`
      SELECT COUNT(*) AS total, COUNT(CASE WHEN rf.useful = 1 THEN 1 END) AS useful
      FROM retrieval_feedback rf
      JOIN activation_events ae ON ae.id = rf.activation_event_id
      WHERE ae.agent_id = ? AND rf.timestamp > ?
    `).get(agentId, since) as { total: number; useful: number };
    return { total: row.total, useful: row.useful };
  }

  getConsolidatedCount(agentId: string): number {
    const row = this.db.prepare(
      `SELECT COUNT(*) as cnt FROM engrams WHERE agent_id = ? AND stage = 'consolidated'`
    ).get(agentId) as any;
    return row.cnt;
  }

  // --- Helpers ---

  private rowToEngram(row: any): Engram {
    return {
      id: row.id,
      agentId: row.agent_id,
      concept: row.concept,
      content: row.content,
      embedding: row.embedding
        ? Array.from(bufferToFloat32Array(row.embedding))
        : null,
      confidence: row.confidence,
      salience: row.salience,
      accessCount: row.access_count,
      useCount: row.use_count ?? row.access_count,
      lastAccessed: new Date(row.last_accessed),
      createdAt: new Date(row.created_at),
      salienceFeatures: JSON.parse(row.salience_features || '{}'),
      reasonCodes: JSON.parse(row.reason_codes || '[]'),
      stage: row.stage as EngramStage,
      ttl: row.ttl,
      retracted: !!row.retracted,
      retractedBy: row.retracted_by,
      retractedAt: row.retracted_at ? new Date(row.retracted_at) : null,
      tags: JSON.parse(row.tags),
      episodeId: row.episode_id ?? null,
      memoryClass: (row.memory_class ?? 'working') as MemoryClass,
      memoryType: (row.memory_type ?? 'unclassified') as MemoryType,
      supersededBy: row.superseded_by ?? null,
      supersedes: row.supersedes ?? null,
      taskStatus: row.task_status ?? null,
      taskPriority: row.task_priority ?? null,
      blockedBy: row.blocked_by ?? null,
      sequence: row.sequence == null ? null : Number(row.sequence),
      references: row.references_json ? JSON.parse(row.references_json) : null,
      originClass: row.origin_class ?? null,
      writerSession: row.writer_session ?? null,
      recipeId: row.recipe_id ?? null,
      validFrom: row.valid_from ?? null,
      validTo: row.valid_to ?? null,
      stageChangedAt: row.stage_changed_at ?? null,
      questions: row.questions ? JSON.parse(row.questions) : null,
      slot: row.slot ?? null,
    };
  }

  private rowToAssociation(row: any): Association {
    return {
      id: row.id,
      fromEngramId: row.from_engram_id,
      toEngramId: row.to_engram_id,
      weight: row.weight,
      confidence: row.confidence ?? 0.5,
      type: row.type as AssociationType,
      activationCount: row.activation_count ?? 0,
      createdAt: new Date(row.created_at),
      lastActivated: new Date(row.last_activated),
    };
  }

  // --- Episodes ---

  createEpisode(input: { agentId: string; label: string; embedding?: number[] }): Episode {
    const now = new Date().toISOString();
    const id = randomUUID();
    const embeddingBlob = input.embedding
      ? Buffer.from(new Float32Array(input.embedding).buffer)
      : null;

    this.db.prepare(`
      INSERT INTO episodes (id, agent_id, label, embedding, engram_count, start_time, end_time, created_at)
      VALUES (?, ?, ?, ?, 0, ?, ?, ?)
    `).run(id, input.agentId, input.label, embeddingBlob, now, now, now);

    return this.getEpisode(id)!;
  }

  getEpisode(id: string): Episode | null {
    const row = this.db.prepare('SELECT * FROM episodes WHERE id = ?').get(id) as any;
    return row ? this.rowToEpisode(row) : null;
  }

  getEpisodesByAgent(agentId: string): Episode[] {
    const rows = this.db.prepare(
      'SELECT * FROM episodes WHERE agent_id = ? ORDER BY end_time DESC'
    ).all(agentId) as any[];
    return rows.map(r => this.rowToEpisode(r));
  }

  getActiveEpisode(agentId: string, windowMs: number = 3600_000): Episode | null {
    // Find most recent episode that ended within the time window
    const cutoff = new Date(Date.now() - windowMs).toISOString();
    const row = this.db.prepare(`
      SELECT * FROM episodes WHERE agent_id = ? AND end_time > ?
      ORDER BY end_time DESC LIMIT 1
    `).get(agentId, cutoff) as any;
    return row ? this.rowToEpisode(row) : null;
  }

  addEngramToEpisode(engramId: string, episodeId: string): void {
    this.db.prepare('UPDATE engrams SET episode_id = ? WHERE id = ?').run(episodeId, engramId);
    this.db.prepare(`
      UPDATE episodes SET
        engram_count = engram_count + 1,
        end_time = MAX(end_time, ?)
      WHERE id = ?
    `).run(new Date().toISOString(), episodeId);
  }

  getEngramsByEpisode(episodeId: string): Engram[] {
    const rows = this.db.prepare(
      'SELECT * FROM engrams WHERE episode_id = ? AND retracted = 0 ORDER BY created_at ASC'
    ).all(episodeId) as any[];
    return rows.map(r => this.rowToEngram(r));
  }

  updateEpisodeEmbedding(id: string, embedding: number[]): void {
    const blob = Buffer.from(new Float32Array(embedding).buffer);
    this.db.prepare('UPDATE episodes SET embedding = ? WHERE id = ?').run(blob, id);
  }

  getEpisodeCount(agentId: string): number {
    const row = this.db.prepare(
      'SELECT COUNT(*) as cnt FROM episodes WHERE agent_id = ?'
    ).get(agentId) as any;
    return row.cnt;
  }

  private rowToEpisode(row: any): Episode {
    return {
      id: row.id,
      agentId: row.agent_id,
      label: row.label,
      embedding: row.embedding
        ? Array.from(bufferToFloat32Array(row.embedding))
        : null,
      engramCount: row.engram_count,
      startTime: new Date(row.start_time),
      endTime: new Date(row.end_time),
      createdAt: new Date(row.created_at),
    };
  }

  /**
   * Find engrams whose tags contain any of the given tag values.
   * Used for entity-bridge retrieval: given entity tags from top results,
   * find other engrams mentioning the same entities.
   */
  findEngramsByTags(agentId: string, tags: string[], excludeIds?: Set<string>): Engram[] {
    if (tags.length === 0) return [];

    // Build OR conditions for tag matching
    const conditions = tags.map(() => 'tags LIKE ?').join(' OR ');
    const params: any[] = [agentId, ...tags.map(t => `%"${t}"%`)];

    let sql = `SELECT * FROM engrams WHERE agent_id = ? AND retracted = 0 AND (${conditions})`;
    const rows = this.db.prepare(sql).all(...params) as any[];

    const results = rows.map(r => this.rowToEngram(r));
    if (excludeIds) {
      return results.filter(e => !excludeIds.has(e.id));
    }
    return results;
  }

  // --- Checkpointing ---

  updateAutoCheckpointWrite(agentId: string, engramId: string): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO conscious_state (agent_id, last_write_id, last_activity_at, write_count_since_consolidation, updated_at)
      VALUES (?, ?, ?, 1, ?)
      ON CONFLICT(agent_id) DO UPDATE SET
        last_write_id = excluded.last_write_id,
        last_activity_at = excluded.last_activity_at,
        write_count_since_consolidation = write_count_since_consolidation + 1,
        updated_at = excluded.updated_at
    `).run(agentId, engramId, now, now);
  }

  updateAutoCheckpointRecall(agentId: string, context: string, engramIds: string[]): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO conscious_state (agent_id, last_recall_context, last_recall_ids, last_activity_at, recall_count_since_consolidation, updated_at)
      VALUES (?, ?, ?, ?, 1, ?)
      ON CONFLICT(agent_id) DO UPDATE SET
        last_recall_context = excluded.last_recall_context,
        last_recall_ids = excluded.last_recall_ids,
        last_activity_at = excluded.last_activity_at,
        recall_count_since_consolidation = recall_count_since_consolidation + 1,
        updated_at = excluded.updated_at
    `).run(agentId, context, JSON.stringify(engramIds), now, now);
  }

  touchActivity(agentId: string): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO conscious_state (agent_id, last_activity_at, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(agent_id) DO UPDATE SET
        last_activity_at = excluded.last_activity_at,
        updated_at = excluded.updated_at
    `).run(agentId, now, now);
  }

  saveCheckpoint(agentId: string, state: ConsciousState): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO conscious_state (agent_id, execution_state, checkpoint_at, last_activity_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(agent_id) DO UPDATE SET
        execution_state = excluded.execution_state,
        checkpoint_at = excluded.checkpoint_at,
        last_activity_at = excluded.last_activity_at,
        updated_at = excluded.updated_at
    `).run(agentId, JSON.stringify(state), now, now, now);
  }

  /** Record entity mentions for an engram (D9 inverted index; idempotent). */
  recordEntityMentions(engramId: string, agentId: string, entities: string[]): void {
    if (!entities || entities.length === 0) return;
    const stmt = this.db.prepare('INSERT OR IGNORE INTO entity_mentions (entity, engram_id, agent_id) VALUES (?, ?, ?)');
    for (const entity of entities) stmt.run(entity, engramId, agentId);
  }

  /** Indexed entities whose normalized key:value — or a registered alias — contains the term
   *  (D11 query-side lookup). Alias matches resolve to their target entity. */
  searchEntities(term: string, limit: number = 8, agentIds?: string[]): string[] {
    const t = term.toLowerCase().replace(/[%_]/g, '');
    if (!t) return [];
    // 0.22.3: scoped to the given agents when supplied — their mentions, and their own aliases
    // plus the shared ('') ones. Unscoped callers see everything, as before.
    if (agentIds && agentIds.length > 0) {
      const ph = agentIds.map(() => '?').join(',');
      const rows = this.db.prepare(`
        SELECT DISTINCT entity FROM (
          SELECT entity FROM entity_mentions WHERE entity LIKE ? AND agent_id IN (${ph})
          UNION SELECT entity FROM entity_aliases WHERE alias LIKE ? AND agent_id IN (${ph}, '')
        ) LIMIT ?`).all(`%${t}%`, ...agentIds, `%${t}%`, ...agentIds, limit) as Array<{ entity: string }>;
      return rows.map(r => r.entity);
    }
    const rows = this.db.prepare(`
      SELECT DISTINCT entity FROM (
        SELECT entity FROM entity_mentions WHERE entity LIKE ?
        UNION SELECT entity FROM entity_aliases WHERE alias LIKE ?
      ) LIMIT ?`).all(`%${t}%`, `%${t}%`, limit) as Array<{ entity: string }>;
    return rows.map(r => r.entity);
  }

  /** Engram ids mentioning an entity (alias-resolved), optionally agent-scoped. An agent's own
   *  alias wins over a shared ('') one; with no agent only shared aliases apply. */
  getEngramIdsByEntity(entity: string, agentId?: string): string[] {
    const key = entity.toLowerCase();
    const alias = (agentId
      ? this.db.prepare(`SELECT entity FROM entity_aliases WHERE alias = ? AND agent_id IN (?, '') ORDER BY (agent_id = '') LIMIT 1`).get(key, agentId)
      : this.db.prepare(`SELECT entity FROM entity_aliases WHERE alias = ? AND agent_id = '' LIMIT 1`).get(key)) as { entity: string } | undefined;
    const resolved = alias?.entity ?? key;
    const rows = agentId
      ? this.db.prepare('SELECT engram_id FROM entity_mentions WHERE entity = ? AND agent_id = ?').all(resolved, agentId)
      : this.db.prepare('SELECT engram_id FROM entity_mentions WHERE entity = ?').all(resolved);
    return (rows as Array<{ engram_id: string }>).map(r => r.engram_id);
  }

  /** 0.22.3: register `alias → entity` for one agent. Returns the entity it pointed at before
   *  (null when new), so a caller can say what was replaced. */
  setEntityAlias(agentId: string, alias: string, entity: string): { previous: string | null } {
    const prev = this.db.prepare('SELECT entity FROM entity_aliases WHERE agent_id = ? AND alias = ?')
      .get(agentId, alias) as { entity: string } | undefined;
    this.db.prepare(`INSERT INTO entity_aliases (agent_id, alias, entity) VALUES (?, ?, ?)
      ON CONFLICT(agent_id, alias) DO UPDATE SET entity = excluded.entity`).run(agentId, alias, entity);
    return { previous: prev && prev.entity !== entity ? prev.entity : null };
  }

  /** 0.22.3: remove one agent's alias. True when a row was deleted. */
  removeEntityAlias(agentId: string, alias: string): boolean {
    return this.db.prepare('DELETE FROM entity_aliases WHERE agent_id = ? AND alias = ?').run(agentId, alias).changes > 0;
  }

  /** 0.22.3: aliases visible to these agents (their own plus shared ''), optionally for one entity. */
  listEntityAliases(agentIds: string[], entity?: string): Array<{ agentId: string; alias: string; entity: string }> {
    if (agentIds.length === 0) return [];
    const ph = agentIds.map(() => '?').join(',');
    const rows = (entity
      ? this.db.prepare(`SELECT agent_id, alias, entity FROM entity_aliases WHERE agent_id IN (${ph}, '') AND entity = ? ORDER BY entity, alias`).all(...agentIds, entity)
      : this.db.prepare(`SELECT agent_id, alias, entity FROM entity_aliases WHERE agent_id IN (${ph}, '') ORDER BY entity, alias`).all(...agentIds)) as Array<{ agent_id: string; alias: string; entity: string }>;
    return rows.map(r => ({ agentId: r.agent_id, alias: r.alias, entity: r.entity }));
  }

  /**
   * 0.22.3: exact matches for already-normalised terms, scoped to these agents. Three routes:
   *  - `key`: the term IS an indexed entity key (`person:jenna park`);
   *  - `alias`: a registered alias (the agent's own, or a shared '' one);
   *  - `value`: the part of an indexed key after `key:` ("jenna park").
   * Exact equality only. Substring matching floods: "park" would reach "jenna park",
   * "park street" and "parking". Used by memory_about and by the opt-in lowercase name
   * matching in recall (AWM_ENTITY_ALIAS_MATCH).
   */
  matchEntityTerms(terms: string[], agentIds: string[]): Array<{ term: string; entity: string; via: 'key' | 'alias' | 'value'; agentId: string }> {
    const uniq = Array.from(new Set(terms.filter(t => t && t.length <= 160)));
    if (uniq.length === 0 || agentIds.length === 0) return [];
    const out: Array<{ term: string; entity: string; via: 'key' | 'alias' | 'value'; agentId: string }> = [];
    const aph = agentIds.map(() => '?').join(',');
    for (let i = 0; i < uniq.length; i += 400) {
      const chunk = uniq.slice(i, i + 400);
      const tph = chunk.map(() => '?').join(',');
      const keys = this.db.prepare(`SELECT DISTINCT agent_id, entity FROM entity_mentions
        WHERE entity IN (${tph}) AND agent_id IN (${aph})`).all(...chunk, ...agentIds) as Array<{ agent_id: string; entity: string }>;
      for (const r of keys) out.push({ term: r.entity, entity: r.entity, via: 'key', agentId: r.agent_id });
      const aliases = this.db.prepare(`SELECT agent_id, alias, entity FROM entity_aliases
        WHERE alias IN (${tph}) AND agent_id IN (${aph}, '')`).all(...chunk, ...agentIds) as Array<{ agent_id: string; alias: string; entity: string }>;
      for (const r of aliases) out.push({ term: r.alias, entity: r.entity, via: 'alias', agentId: r.agent_id });
      const values = this.db.prepare(`SELECT DISTINCT agent_id, entity, substr(entity, instr(entity, ':') + 1) AS v FROM entity_mentions
        WHERE substr(entity, instr(entity, ':') + 1) IN (${tph}) AND agent_id IN (${aph})`).all(...chunk, ...agentIds) as Array<{ agent_id: string; entity: string; v: string }>;
      for (const r of values) out.push({ term: r.v, entity: r.entity, via: 'value', agentId: r.agent_id });
    }
    return out;
  }

  /** Distinct agent ids present in this store (D3 whoami; includes all stages). */
  listAgentIds(): string[] {
    const rows = this.db.prepare('SELECT DISTINCT agent_id FROM engrams ORDER BY agent_id').all() as Array<{ agent_id: string }>;
    return rows.map(r => r.agent_id);
  }

  getCheckpoint(agentId: string): CheckpointRow | null {
    const row = this.db.prepare('SELECT * FROM conscious_state WHERE agent_id = ?').get(agentId) as any;
    if (!row) return null;

    return {
      agentId: row.agent_id,
      auto: {
        lastWriteId: row.last_write_id ?? null,
        lastRecallContext: row.last_recall_context ?? null,
        lastRecallIds: JSON.parse(row.last_recall_ids || '[]'),
        lastActivityAt: new Date(row.last_activity_at),
        writeCountSinceConsolidation: row.write_count_since_consolidation,
        recallCountSinceConsolidation: row.recall_count_since_consolidation,
      },
      executionState: row.execution_state ? JSON.parse(row.execution_state) : null,
      checkpointAt: row.checkpoint_at ? new Date(row.checkpoint_at) : null,
      lastConsolidationAt: row.last_consolidation_at ? new Date(row.last_consolidation_at) : null,
      lastMiniConsolidationAt: row.last_mini_consolidation_at ? new Date(row.last_mini_consolidation_at) : null,
      updatedAt: new Date(row.updated_at),
    };
  }

  markConsolidation(agentId: string, mini: boolean): void {
    const now = new Date().toISOString();
    if (mini) {
      this.db.prepare(`
        UPDATE conscious_state SET last_mini_consolidation_at = ?, updated_at = ? WHERE agent_id = ?
      `).run(now, now, agentId);
    } else {
      this.db.prepare(`
        UPDATE conscious_state SET
          last_consolidation_at = ?,
          last_mini_consolidation_at = ?,
          write_count_since_consolidation = 0,
          recall_count_since_consolidation = 0,
          consolidation_cycle_count = consolidation_cycle_count + 1,
          updated_at = ?
        WHERE agent_id = ?
      `).run(now, now, now, agentId);
    }
  }

  getActiveAgents(): Array<{ agentId: string; lastActivityAt: Date; writeCount: number; recallCount: number; lastConsolidationAt: Date | null }> {
    const rows = this.db.prepare('SELECT * FROM conscious_state').all() as any[];
    return rows.map(row => ({
      agentId: row.agent_id,
      lastActivityAt: new Date(row.last_activity_at),
      writeCount: row.write_count_since_consolidation,
      recallCount: row.recall_count_since_consolidation,
      lastConsolidationAt: row.last_consolidation_at ? new Date(row.last_consolidation_at) : null,
    }));
  }

  getConsolidationCycleCount(agentId: string): number {
    const row = this.db.prepare(
      'SELECT consolidation_cycle_count FROM conscious_state WHERE agent_id = ?',
    ).get(agentId) as { consolidation_cycle_count: number } | undefined;
    return row?.consolidation_cycle_count ?? 0;
  }

  close(): void {
    this.stopWalCheckpointTimer();
    this.walCheckpoint();
    this.db.close();
  }

  /**
   * Run `fn` in a SQL transaction. All writes succeed atomically or roll back
   * on throw. Synchronous (matches better-sqlite3 semantics).
   *
   * Used by 0.8 Cluster D's `/memory/supersede` Form B to wrap find-match +
   * performWrite + supersede + causal-edge + confidence-decay so callers
   * never observe an intermediate state where new engram exists but old
   * isn't yet superseded.
   */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  /**
   * Async-aware transaction wrapper. `fn` may await — we hold the SQLite
   * lock across awaits by issuing raw BEGIN/COMMIT/ROLLBACK statements rather
   * than using better-sqlite3's sync `db.transaction()`.
   *
   * Used by Form B (atomic write + supersede) where the body calls
   * async store methods through the IEngramStore contract.
   */
  async withTransaction<T>(fn: () => Promise<T>): Promise<T> {
    this.db.exec('BEGIN');
    try {
      const result = await fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* best-effort */ }
      throw err;
    }
  }

  // ============================================================
  // 0.8 Cluster C — materialized-view + atomic-counter primitives
  // ============================================================

  /**
   * For each distinct value of the tag whose key prefix is `tagKeyPrefix`
   * (e.g. `"character="`), return the most-recent active engram. Used by
   * NovelForge's "latest emotional state per character", "latest motif
   * phase per motif", "recent chapter summaries".
   *
   * `sortBy` defaults to `createdAt`. With `"sequence"`, engrams without a
   * sequence are excluded (they have no story-time anchor).
   */
  getLatestByTag(opts: {
    agentId: string;
    tagKeyPrefix: string;          // e.g. "character=", "motif=", "chapter="
    scopeTagsAll?: string[];       // optional narrowing (e.g. ["topic=motif-use"])
    retracted?: boolean;
    sortBy?: 'createdAt' | 'sequence';
    limit?: number;
  }): Engram[] {
    let sql = `SELECT * FROM engrams
               WHERE agent_id = ?
               AND retracted = ?
               AND stage = 'active'
               AND tags LIKE ?`;
    const params: any[] = [
      opts.agentId,
      opts.retracted ? 1 : 0,
      `%"${opts.tagKeyPrefix}%`,
    ];
    if (opts.scopeTagsAll && opts.scopeTagsAll.length > 0) {
      for (const t of opts.scopeTagsAll) {
        sql += ' AND tags LIKE ?';
        params.push(`%"${t}"%`);
      }
    }
    if (opts.sortBy === 'sequence') {
      sql += ' AND sequence IS NOT NULL';
    }
    sql += ' ORDER BY ' + (opts.sortBy === 'sequence' ? 'sequence DESC, created_at DESC' : 'created_at DESC');

    const rows = this.db.prepare(sql).all(...params) as any[];
    const engrams = rows.map(r => this.rowToEngram(r));

    // Group by extracted tag value, take first (already sorted newest first).
    const seen = new Map<string, Engram>();
    for (const e of engrams) {
      const value = this.extractTagValue(e.tags, opts.tagKeyPrefix);
      if (value == null) continue;
      if (!seen.has(value)) seen.set(value, e);
    }
    const out = Array.from(seen.values());
    return opts.limit ? out.slice(0, opts.limit) : out;
  }

  /**
   * Filter engrams by tag-set operators and sort by numeric value extracted
   * from a tag prefix (e.g. `"weight="` → numeric value of `weight=8`).
   * Used by NovelForge's "top 40 active promises by weight".
   *
   * Missing or unparseable numeric values sort last.
   */
  getTopBy(opts: {
    agentId: string;
    sortField: string;             // tag prefix, e.g. "weight="
    order: 'asc' | 'desc';
    filterTagsAll?: string[];
    filterTagsAny?: string[];
    filterTagsNone?: string[];
    limit?: number;
    retracted?: boolean;
  }): Engram[] {
    // Build the base query inline (mirrors search() but adds the topBy sort).
    let sql = `SELECT * FROM engrams
               WHERE agent_id = ?
               AND retracted = ?
               AND stage = 'active'
               AND tags LIKE ?`;
    const params: any[] = [
      opts.agentId,
      opts.retracted ? 1 : 0,
      `%"${opts.sortField}%`,        // must have a tag with this prefix
    ];

    if (opts.filterTagsAll && opts.filterTagsAll.length > 0) {
      for (const tag of opts.filterTagsAll) {
        sql += ' AND tags LIKE ?';
        params.push(`%"${tag}"%`);
      }
    }
    if (opts.filterTagsAny && opts.filterTagsAny.length > 0) {
      const ors = opts.filterTagsAny.map(() => 'tags LIKE ?').join(' OR ');
      sql += ` AND (${ors})`;
      for (const tag of opts.filterTagsAny) params.push(`%"${tag}"%`);
    }
    if (opts.filterTagsNone && opts.filterTagsNone.length > 0) {
      const ors = opts.filterTagsNone.map(() => 'tags LIKE ?').join(' OR ');
      sql += ` AND NOT (${ors})`;
      for (const tag of opts.filterTagsNone) params.push(`%"${tag}"%`);
    }

    const rows = this.db.prepare(sql).all(...params) as any[];
    const engrams = rows.map(r => this.rowToEngram(r));

    // Extract numeric value from the sortField tag; missing or NaN sorts last.
    const valued = engrams.map(e => {
      const raw = this.extractTagValue(e.tags, opts.sortField);
      const n = raw == null ? NaN : Number(raw);
      return { e, n };
    });
    valued.sort((a, b) => {
      const aNaN = Number.isNaN(a.n);
      const bNaN = Number.isNaN(b.n);
      if (aNaN && bNaN) return 0;
      if (aNaN) return 1;   // NaN last
      if (bNaN) return -1;
      return opts.order === 'asc' ? a.n - b.n : b.n - a.n;
    });
    const sorted = valued.map(v => v.e);
    return opts.limit ? sorted.slice(0, opts.limit) : sorted;
  }

  /**
   * Compute the effective state of an engram from referenced events.
   *
   *   - 'superseded' if engram.supersededBy is set
   *   - else: scan engrams whose references_json names this engram with a
   *     terminal relation type (resolves / subverts / abandons). Take the
   *     latest by createdAt. effectiveState = that type.
   *   - else: 'active'
   *
   * Returns `null` if target engram not found.
   */
  resolveEffectiveState(targetEngramId: string): {
    engram: Engram;
    effectiveState: 'active' | 'resolved' | 'subverted' | 'abandoned' | 'superseded';
    resolvingEvents: Array<{ id: string; type: string; createdAt: string }>;
  } | null {
    const target = this.getEngram(targetEngramId);
    if (!target) return null;

    if (target.supersededBy) {
      return { engram: target, effectiveState: 'superseded', resolvingEvents: [] };
    }

    // Find candidate referencing engrams. LIKE-filter first to narrow,
    // then JSON.parse each candidate's references_json to verify the
    // matchEngramId and type. Cheap enough at NovelForge's scale.
    const candidates = this.db.prepare(
      `SELECT id, references_json, created_at FROM engrams
       WHERE agent_id = ?
       AND retracted = 0
       AND stage = 'active'
       AND references_json IS NOT NULL
       AND references_json LIKE ?`
    ).all(target.agentId, `%"${targetEngramId}"%`) as Array<{
      id: string;
      references_json: string;
      created_at: string;
    }>;

    const terminalTypes = new Set(['resolves', 'subverts', 'abandons']);
    const resolvingEvents: Array<{ id: string; type: string; createdAt: string }> = [];
    for (const c of candidates) {
      try {
        const refs = JSON.parse(c.references_json) as Array<{ type: string; matchEngramId?: string }>;
        for (const ref of refs) {
          if (ref.matchEngramId === targetEngramId && terminalTypes.has(ref.type)) {
            resolvingEvents.push({ id: c.id, type: ref.type, createdAt: c.created_at });
          }
        }
      } catch { /* malformed references_json — skip */ }
    }

    if (resolvingEvents.length === 0) {
      return { engram: target, effectiveState: 'active', resolvingEvents: [] };
    }

    // Latest event wins.
    resolvingEvents.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const latestType = resolvingEvents[0]!.type as 'resolves' | 'subverts' | 'abandons';
    const effectiveState = (
      latestType === 'resolves' ? 'resolved'
        : latestType === 'subverts' ? 'subverted'
          : 'abandoned'
    );
    return { engram: target, effectiveState, resolvingEvents };
  }

  /**
   * Atomically allocate the next sequence number for an agent.
   *
   * Uses BEGIN IMMEDIATE to serialize concurrent callers — better-sqlite3's
   * transaction() acquires a RESERVED lock which prevents other writers
   * from racing. Returns MAX(sequence)+1 for the agent, or 1 if no engrams
   * have a sequence yet.
   */
  allocateNextSequence(agentId: string): number {
    return this.transaction(() => {
      const row = this.db.prepare(
        'SELECT MAX(sequence) AS max_seq FROM engrams WHERE agent_id = ?'
      ).get(agentId) as { max_seq: number | null };
      return (row?.max_seq ?? 0) + 1;
    });
  }

  /**
   * Extract the value following a tag prefix, e.g. `["weight=8"]` + `"weight="`
   * → `"8"`. Returns null if no tag with that prefix is present.
   */
  private extractTagValue(tags: string[], tagKeyPrefix: string): string | null {
    for (const t of tags) {
      if (t.startsWith(tagKeyPrefix)) {
        return t.slice(tagKeyPrefix.length);
      }
    }
    return null;
  }
}
