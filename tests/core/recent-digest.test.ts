// Copyright 2026 Robert Winter / Complete Ideas
// SPDX-License-Identifier: Apache-2.0
/**
 * memory_restore's list of recent memories (src/core/recent-digest.ts): time-ordered pointers,
 * decisions and rules first, the previous session's notes, and nothing that is stale.
 */
import { describe, it, expect } from 'vitest';
import { recentDigest, formatDigest, isRuleLike, inferProject } from '../../src/core/recent-digest.js';
import type { Engram } from '../../src/types/engram.js';

let n = 0;
const mk = (concept: string, day: number, over: Partial<Engram> = {}): Engram => ({
  id: `id-${++n}-xxxxxxxx`, concept, content: concept, createdAt: new Date(Date.UTC(2026, 10, day, 12)),
  stage: 'active', retracted: false, supersededBy: null, memoryClass: 'canonical', taskStatus: null,
  tags: ['proj=RosterKeep'], ...over,
} as unknown as Engram);

const now = new Date(Date.UTC(2026, 10, 20));

describe('recentDigest', () => {
  it('puts rules first, newest first, and keeps status separate', () => {
    const d = recentDigest([
      mk('RosterKeep production deploy a98aa04d live', 10),
      mk('RosterKeep release FREEZE while registration is open', 9),
      mk('Reply-to address', 8, { tags: ['proj=RosterKeep', 'intent=decision'] }),
      mk('LESSON: a Railway variable change redeploys', 7),
    ], { now });
    expect(d.rules.map(l => l.concept)).toEqual([
      'RosterKeep release FREEZE while registration is open', 'Reply-to address', 'LESSON: a Railway variable change redeploys']);
    expect(d.other.map(l => l.concept)).toEqual(['RosterKeep production deploy a98aa04d live']);
  });

  it('anchors the window on the newest memory, not the clock', () => {
    const d = recentDigest([mk('newest status', 2), mk('older status', 1), mk('ancient status', 1, { createdAt: new Date(Date.UTC(2026, 6, 1)) })],
      { now: new Date(Date.UTC(2027, 0, 1)) });
    expect(d.other.map(l => l.concept)).toEqual(['newest status', 'older status']);
  });

  it('leaves out superseded, retracted, staged, expired, ephemeral, synthetic, task and plain working memories', () => {
    const d = recentDigest([
      mk('kept', 10),
      mk('superseded', 10, { supersededBy: 'x' }),
      mk('retracted', 10, { retracted: true }),
      mk('staged', 10, { stage: 'staging' as Engram['stage'] }),
      mk('expired', 10, { validTo: '2026-11-15' }),
      mk('ephemeral', 10, { memoryClass: 'ephemeral' }),
      mk('synthetic', 10, { tags: ['proj=RosterKeep', 'synth=true'] }),
      mk('a task', 10, { taskStatus: 'open' as Engram['taskStatus'] }),
      mk('working finding', 10, { memoryClass: 'working' }),
      mk('working decision', 10, { memoryClass: 'working', tags: ['proj=RosterKeep', 'intent=decision'] }),
    ], { now });
    expect([...d.rules, ...d.other].map(l => l.concept).sort()).toEqual(['kept', 'working decision']);
  });

  it('filters by project, case-insensitively, and falls back to every project when nothing matches', () => {
    const all = [mk('rk status', 10), mk('awm status', 10, { tags: ['proj=AWM'] })];
    expect(recentDigest(all, { project: 'awm', now }).other.map(l => l.concept)).toEqual(['awm status']);
    const none = recentDigest(all, { project: 'Nope', now });
    expect(none.projectFallback).toBe(true);
    expect(none.other).toHaveLength(2);
    expect(formatDigest(none, 'Nope')).toContain('No memories are tagged proj=Nope');
  });

  it("lists the last other session's working notes, not this session's", () => {
    const note = (c: string, day: number, s: string) => mk(c, day, { memoryClass: 'ephemeral', writerSession: s, tags: ['proj=RosterKeep', 'scope=session'] });
    const d = recentDigest([note('mine', 12, 'me'), note('step 3 done', 11, 'prev'), note('older session note', 5, 'old'), mk('status', 10)],
      { now, currentSession: 'me' });
    expect(d.notes.map(l => l.concept)).toEqual(['step 3 done']);
    expect(formatDigest(d)).toContain("The last session's working notes");
  });

  it('caps each group and shortens long titles', () => {
    const many = Array.from({ length: 30 }, (_, i) => mk(`decision ${i} ${'x'.repeat(200)}`, 10));
    const d = recentDigest(many, { now, project: 'RosterKeep' });
    expect(d.rules).toHaveLength(8);
    expect(d.rules[0].concept.length).toBeLessThanOrEqual(160);
  });

  it('formats nothing for an empty store', () => {
    expect(formatDigest(recentDigest([], { now }))).toBe('');
  });
});

describe('standing rules and open items (2026-12-06 briefing gap)', () => {
  const dec = (concept: string, day: number, over: Partial<Engram> = {}) =>
    mk(concept, day, { tags: ['proj=RosterKeep', 'intent=decision'], ...over });
  const burst = Array.from({ length: 10 }, (_, i) => dec(`New sign-up sheet decision ${i}`, 30));
  const old = (concept: string, monthDay: number, over: Partial<Engram> = {}) =>
    dec(concept, 1, { createdAt: new Date(Date.UTC(2026, 9, monthDay, 12)), ...over });

  it('lists rules older than the window that a burst of new decisions would push out', () => {
    const d = recentDigest([
      ...burst,
      old('Robert 2026-10-31: no hosted models, speed must be maintained', 31, { originClass: 'user-stated' }),
      old('Staging now holds a copy of the real club', 11),
    ], { project: 'RosterKeep', now: new Date(Date.UTC(2026, 11, 1)) });
    expect(d.rules).toHaveLength(8);
    expect(d.rules.every(l => l.concept.startsWith('New sign-up sheet'))).toBe(true);
    expect(d.standing.map(l => l.concept)).toEqual([
      'Robert 2026-10-31: no hosted models, speed must be maintained', 'Staging now holds a copy of the real club']);
  });

  it('ranks a title that states a rule first, then the owner\'s own words, then the newest', () => {
    const d = recentDigest([
      ...burst,
      old('Plain decision, newest', 25),
      old('Owner said this plainly', 20, { originClass: 'user-stated' }),
      old('Seniors must be on a varsity boat', 5),
      old('Owner rule: never email a minor', 3, { originClass: 'user-stated' }),
    ], { project: 'RosterKeep', now: new Date(Date.UTC(2026, 11, 1)) });
    expect(d.standing.map(l => l.concept)).toEqual([
      'Owner rule: never email a minor', 'Seniors must be on a varsity boat', 'Owner said this plainly', 'Plain decision, newest']);
  });

  it('lists open to-dos and questions not shown elsewhere, within 45 days of the newest memory', () => {
    const d = recentDigest([
      ...Array.from({ length: 12 }, (_, i) => mk(`Status line ${i}`, 30)),
      mk('Staging secrets shown in a session log: rotate?', 29, { tags: ['proj=RosterKeep', 'intent=todo'] }),
      mk('Which clearance version applies?', 28, { tags: ['proj=RosterKeep', 'intent=question'] }),
      mk('Ancient to-do', 1, { tags: ['proj=RosterKeep', 'intent=todo'], createdAt: new Date(Date.UTC(2026, 6, 1)) }),
    ], { project: 'RosterKeep', now: new Date(Date.UTC(2026, 11, 1)) });
    expect(d.other).toHaveLength(10);
    expect(d.open.map(l => l.concept)).toEqual(['Staging secrets shown in a session log: rotate?', 'Which clearance version applies?']);
    const text = formatDigest(d, 'RosterKeep');
    expect(text).toContain('Open items (to-dos and questions waiting on someone):');
    expect(text.indexOf('Older rules still in force')).toBe(-1);
  });

  it('adds neither list when no project is given, so the unscoped list stays short', () => {
    const d = recentDigest([...burst, old('Old rule: never deploy on Friday', 2)], { now: new Date(Date.UTC(2026, 11, 1)) });
    expect(d.standing).toEqual([]);
    expect(d.open).toEqual([]);
  });
});

describe('isRuleLike', () => {
  it('reads the intent tag and rule words in the title', () => {
    expect(isRuleLike({ concept: 'anything', tags: ['intent=decision'] })).toBe(true);
    expect(isRuleLike({ concept: 'Never deploy during the freeze', tags: [] })).toBe(true);
    expect(isRuleLike({ concept: 'Deployment a98aa04d live', tags: ['intent=finding'] })).toBe(false);
  });
});

describe('without a project', () => {
  it('shows the three most recently active projects, a few lines each, so one busy project cannot crowd out the rest', () => {
    const busy = Array.from({ length: 12 }, (_, i) => mk(`AWM decision ${i}`, 12, { tags: ['proj=AWM'] }));
    const rk = [mk('RosterKeep release FREEZE', 11), mk('Reply-to decision', 10, { tags: ['proj=RosterKeep', 'intent=decision'] })];
    const old = [mk('PostRoom decision', 9, { tags: ['proj=PostRoom'] }), mk('NovelForge decision', 8, { tags: ['proj=NovelForge'] })];
    const d = recentDigest([...busy, ...rk, ...old], { now });
    const projects = d.rules.map(l => l.project);
    expect(projects.filter(p => p === 'AWM')).toHaveLength(4);
    expect(d.rules.map(l => l.concept)).toEqual(expect.arrayContaining(['RosterKeep release FREEZE', 'Reply-to decision', 'PostRoom decision']));
    expect(projects).not.toContain('NovelForge');      // a fourth project is left out
    expect(formatDigest(d)).toContain('No project given');
  });
});

describe('inferProject', () => {
  const tagged = (p: string, text: string) => mk(text, 10, { tags: [`proj=${p}`] });
  it('counts a project tag equal to the folder name as a vote', () => {
    expect(inferProject(Array.from({ length: 5 }, () => tagged('PostRoom', 'x')), String.raw`C:\Users\r\Personal-Projects\postroom`)).toBe('PostRoom');
  });
  it('lets the memories that mention the folder vote, and needs a clear majority', () => {
    const rk = Array.from({ length: 12 }, (_, i) => tagged('RosterKeep', `rowing-crm/apps/api change ${i}`));
    const other = Array.from({ length: 3 }, (_, i) => tagged('rowing-crm', `stray tag ${i}`));   // a stray tag named after the folder
    expect(inferProject([...rk, ...other], '/home/r/rowing-crm/')).toBe('RosterKeep');
    const split = ['RosterKeep', 'AWM', 'MWA'].flatMap(p => Array.from({ length: 10 }, (_, i) => tagged(p, `rowing-crm mention ${i}`)));
    expect(inferProject(split, '/home/r/rowing-crm')).toBeUndefined();   // 10 votes each: no majority
  });
  it('infers nothing from too few mentions or no folder', () => {
    expect(inferProject([tagged('RosterKeep', 'rowing-crm once')], '/r/rowing-crm')).toBeUndefined();
    expect(inferProject([tagged('RosterKeep', 'x')], undefined)).toBeUndefined();
  });
});
