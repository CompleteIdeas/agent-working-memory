// Copyright 2026 Robert Winter / Complete Ideas
// SPDX-License-Identifier: Apache-2.0
/**
 * Ranking trusts recalls that were used, not every return (0.22.6, src/core/use-count.ts).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { EngramStore } from '../../src/storage/sqlite.js';
import { isAccurateCredit, rankingCount } from '../../src/core/use-count.js';

describe('isAccurateCredit', () => {
  const eq = new Set(['equihub']);
  it('explicit feedback and an id match always count', () => {
    expect(isAccurateCredit('the agent said it helped', eq)).toBe(true);
    expect(isAccurateCredit('implicit:write (id)', eq)).toBe(true);
  });
  it('a year, a month or the project name alone is not a use', () => {
    expect(isAccurateCredit('implicit:reply (2026, equihub)', eq)).toBe(false);
    expect(isAccurateCredit('implicit:reply (2026, april)', eq)).toBe(false);
    expect(isAccurateCredit('implicit:reply (2026, equihub, april)', eq)).toBe(false);
    expect(isAccurateCredit('implicit:reply (2026, 8400)', eq)).toBe(false);
  });
  it('two pieces of real evidence are a use', () => {
    expect(isAccurateCredit('implicit:write (19881, refund)', eq)).toBe(true);
    expect(isAccurateCredit('implicit:write (equihub, apps/api/src/index.ts)', eq)).toBe(true);
  });
});

describe('use_count in the SQLite store', () => {
  let tmp: string; let store: EngramStore;
  beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'awm-use-')); store = new EngramStore(join(tmp, 't.db')); });
  afterEach(() => { store.close(); delete process.env.AWM_RANK_COUNT; try { rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } });

  it('by default (0.22.6) a return still raises confidence and ranking reads the access count', () => {
    const e = store.createEngram({ agentId: 'a', concept: 'Ticket 19881 refund', content: 'Refund by Stripe.', confidence: 0.5, tags: ['proj=USEA'] });
    for (let i = 0; i < 5; i++) store.touchEngram(e.id);
    const after = store.getEngram(e.id)!;
    expect(after.accessCount).toBe(5);
    expect(after.useCount).toBe(0);            // the use count is recorded either way
    expect(after.confidence).toBeGreaterThan(0.5);
    expect(rankingCount(after)).toBe(5);
  });
  it('with AWM_RANK_COUNT=used a return raises neither the use count nor confidence, and ranking reads uses', () => {
    process.env.AWM_RANK_COUNT = 'used';
    const e = store.createEngram({ agentId: 'a', concept: 'Ticket 19881 refund', content: 'Refund by Stripe.', confidence: 0.5, tags: ['proj=USEA'] });
    for (let i = 0; i < 5; i++) store.touchEngram(e.id);
    const after = store.getEngram(e.id)!;
    expect(after.accessCount).toBe(5);
    expect(after.useCount).toBe(0);
    expect(after.confidence).toBeCloseTo(0.5);
    expect(rankingCount(after)).toBe(0);
  });
  it('only accurate credit adds a use', () => {
    const e = store.createEngram({ agentId: 'a', concept: 'EquiHub sprint status April 3 2026', content: 'Sprint 06.', tags: ['proj=EquiHub'] });
    store.logRetrievalFeedback(null, e.id, true, 'implicit:reply (2026, equihub)');
    expect(store.getEngram(e.id)!.useCount).toBe(0);
    store.logRetrievalFeedback(null, e.id, true, 'implicit:write (id)');
    store.logRetrievalFeedback(null, e.id, true, 'agent: this was the answer');
    store.logRetrievalFeedback(null, e.id, false, 'not useful');
    expect(store.getEngram(e.id)!.useCount).toBe(2);
  });
  it('an existing store keeps returns from before tracking began and counts only credited uses after', () => {
    const path = join(tmp, 'old.db');
    const old = new EngramStore(path);
    const a = old.createEngram({ agentId: 'a', concept: 'Old decision', content: 'x', tags: ['proj=P'] });
    const b = old.createEngram({ agentId: 'a', concept: 'Attractor', content: 'y', tags: ['proj=P'] });
    old.close();
    const db = new Database(path);
    db.exec('ALTER TABLE engrams DROP COLUMN use_count');   // as a 0.22.5 store
    db.prepare('UPDATE engrams SET access_count = 100 WHERE id = ?').run(a.id);
    db.prepare('UPDATE engrams SET access_count = 100 WHERE id = ?').run(b.id);
    const ins = db.prepare(`INSERT INTO retrieval_feedback (id, activation_event_id, engram_id, useful, context, timestamp) VALUES (?, NULL, ?, 1, ?, ?)`);
    ins.run('f1', a.id, 'implicit:write (id)', '2026-10-21T00:00:00Z');
    ins.run('f2', b.id, 'implicit:reply (2026, p)', '2026-10-21T00:00:00Z');
    const ev = db.prepare(`INSERT INTO activation_events (id, agent_id, timestamp, context, results_returned, latency_ms, engram_ids) VALUES (?, 'a', ?, 'q', 2, 1, ?)`);
    for (let i = 0; i < 30; i++) ev.run(`e${i}`, '2026-10-22T00:00:00Z', JSON.stringify([a.id, b.id]));
    db.close();
    const migrated = new EngramStore(path);
    expect(migrated.getEngram(a.id)!.useCount).toBe(100 - 30 + 1);   // history kept, 30 unjudged returns dropped, 1 use
    expect(migrated.getEngram(b.id)!.useCount).toBe(100 - 30);       // the year-and-project credit is not a use
    migrated.close();
  });
  it('a start that fails during the backfill leaves no column behind, so the next start backfills', () => {
    const path = join(tmp, 'interrupted.db');
    const old = new EngramStore(path);
    const a = old.createEngram({ agentId: 'a', concept: 'Old decision', content: 'x', tags: ['proj=P'] });
    old.close();
    const db = new Database(path);
    db.exec('ALTER TABLE engrams DROP COLUMN use_count');
    db.prepare('UPDATE engrams SET access_count = 40 WHERE id = ?').run(a.id);
    db.close();
    const spy = vi.spyOn(EngramStore.prototype as any, 'backfillUseCount').mockImplementationOnce(() => { throw new Error('stopped mid-backfill'); });
    expect(() => new EngramStore(path)).toThrow('stopped mid-backfill');
    spy.mockRestore();
    const check = new Database(path, { readonly: true });
    const cols = (check.prepare(`SELECT name FROM pragma_table_info('engrams')`).all() as { name: string }[]).map(c => c.name);
    check.close();
    expect(cols).not.toContain('use_count');   // rolled back with the failed backfill, not left at 0
    const again = new EngramStore(path);
    expect(again.getEngram(a.id)!.useCount).toBe(40);   // no feedback history: access counts carried over
    again.close();
  });
});
