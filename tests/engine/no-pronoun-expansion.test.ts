// Copyright 2026 Robert Winter / Complete Ideas
// SPDX-License-Identifier: Apache-2.0
/**
 * 0.22.7: a query containing a pronoun is searched as asked. Until 0.22.6 a query with
 * "it", "that", "this", "they" and the like had the tags of the store's ten most-used
 * memories appended, which pulled recall toward the most popular memory whatever was asked
 * (2026-12-07 recall bake-off, tests/realstore-eval/bakeoff/).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EngramStore } from '../../src/storage/sqlite.js';
import { ActivationEngine } from '../../src/engine/activation.js';

describe('pronoun queries (0.22.7)', () => {
  let tmp: string; let store: EngramStore; let engine: ActivationEngine;
  const AGENT = 'pron';
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'awm-pron-'));
    store = new EngramStore(join(tmp, 't.db'));
    engine = new ActivationEngine(store);
  });
  afterEach(() => { vi.restoreAllMocks(); store.close(); try { rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } });

  it('does not add the most-used memories\' tags to a query with a pronoun', async () => {
    const popular = store.createEngram({ agentId: AGENT, concept: 'Sprint status board', content: 'Sprint 12 status: hive coordination workers are on track.', tags: ['sprint-status', 'hive', 'coordination'] });
    for (let i = 0; i < 50; i++) store.touchEngram(popular.id);
    const asked = store.createEngram({ agentId: AGENT, concept: 'Railway deploy rule', content: 'Deploy the club app with railway up --service rowos-app after migrations.', tags: ['deploy'] });
    const spy = vi.spyOn(store, 'getTopAccessedTags');
    const results = await engine.activate({
      agentId: AGENT, context: 'what is the rule for it when we deploy with railway',
      limit: 3, useReranker: false, useExpansion: false, internal: true,
    });
    expect(spy).not.toHaveBeenCalled();
    expect(results[0]?.engram.id).toBe(asked.id);
  });
});
