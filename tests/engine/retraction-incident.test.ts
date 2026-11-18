// Copyright 2026 Robert Winter / Complete Ideas
// SPDX-License-Identifier: Apache-2.0
/**
 * The 2026-11-17 retraction incident, reproduced: a note written with `supersedes` pointing at
 * the owner's decisions memory (a hub with ~160 edges) was retracted. The decisions memory stayed
 * superseded, and the confidence penalty reached 160 memories past a cap of 20.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EngramStore } from '../../src/storage/sqlite.js';
import { RetractionEngine } from '../../src/engine/retraction.js';

const AGENT = 'incident';

describe('retraction after a wrong supersede (2026-11-17)', () => {
  let store: EngramStore;
  let engine: RetractionEngine;
  let tmp: string;
  let hub: string, note: string, spokes: string[];

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'awm-retract-'));
    store = new EngramStore(join(tmp, 't.db'));
    engine = new RetractionEngine(store);
    hub = store.createEngram({ agentId: AGENT, concept: "Robert's answers to Oct 28 list", content: 'decisions', confidence: 0.8 }).id;
    spokes = Array.from({ length: 60 }, (_, i) => {
      const s = store.createEngram({ agentId: AGENT, concept: `ticket ${i}`, content: `ticket ${i}`, confidence: 0.6 }).id;
      store.upsertAssociation(hub, s, 0.8, 'hebbian');
      return s;
    });
    note = store.createEngram({ agentId: AGENT, concept: 'Silent-close tickets all closed', content: 'note', confidence: 0.6 }).id;
    store.supersedeEngram(hub, note);
    store.upsertAssociation(note, hub, 0.8, 'causal');
  });

  afterEach(() => { store.close(); try { rmSync(tmp, { recursive: true, force: true }); } catch { /* best-effort */ } });

  const conf = (id: string) => store.getEngram(id)!.confidence;

  it('makes the superseded memory current again', async () => {
    expect(store.getEngram(hub)!.supersededBy).toBe(note);
    const r = await engine.retract({ agentId: AGENT, targetEngramId: note, reason: 'wrong supersedes target' });
    expect(r.restoredId).toBe(hub);
    expect(store.getEngram(hub)!.supersededBy).toBeNull();
    expect(store.getEngram(note)!.retracted).toBe(true);
  });

  it('does not penalise through the supersession edge, so the hub and its 60 neighbours keep their confidence', async () => {
    const r = await engine.retract({ agentId: AGENT, targetEngramId: note, reason: 'wrong supersedes target' });
    expect(r.associatesAffected).toBe(0);
    expect(conf(hub)).toBeCloseTo(0.8);
    for (const s of spokes) expect(conf(s)).toBeCloseTo(0.6);
  });

  it('caps the penalty at 20 memories even through a hub', async () => {
    // A FALSE memory connected to the hub by an ordinary edge: penalty is meant, but bounded.
    const wrong = store.createEngram({ agentId: AGENT, concept: 'a false claim', content: 'false', confidence: 0.6 }).id;
    store.upsertAssociation(wrong, hub, 0.9, 'hebbian');
    const r = await engine.retract({ agentId: AGENT, targetEngramId: wrong, reason: 'false' });
    const lowered = [hub, ...spokes].filter(id => conf(id) < (id === hub ? 0.8 : 0.6) - 1e-9).length;
    expect(lowered).toBe(r.associatesAffected);
    expect(lowered).toBeLessThanOrEqual(20);
    expect(conf(hub)).toBeLessThan(0.8);            // the direct neighbour is penalised first
  });

  it('mistake: true touches nothing but the retracted memory and the supersession it made', async () => {
    store.upsertAssociation(note, spokes[0], 0.9, 'hebbian');
    const r = await engine.retract({ agentId: AGENT, targetEngramId: note, reason: 'written by mistake', mistake: true });
    expect(r.associatesAffected).toBe(0);
    expect(r.restoredId).toBe(hub);
    expect(conf(spokes[0])).toBeCloseTo(0.6);
  });

  it('leaves a later supersession alone', async () => {
    const newer = store.createEngram({ agentId: AGENT, concept: 'newer decisions', content: 'newer', confidence: 0.7 }).id;
    store.supersedeEngram(hub, newer);              // the hub was replaced again, correctly
    const r = await engine.retract({ agentId: AGENT, targetEngramId: note, reason: 'mistake', mistake: true });
    expect(r.restoredId).toBeNull();
    expect(store.getEngram(hub)!.supersededBy).toBe(newer);
  });
});
