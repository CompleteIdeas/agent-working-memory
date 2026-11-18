// Copyright 2026 Robert Winter / Complete Ideas
// SPDX-License-Identifier: Apache-2.0
/**
 * The "what changed lately" list that memory_restore returns: the newest durable memories as
 * one-line pointers, decisions and rules first.
 *
 * WHY
 * ---
 * Recovering a project with no session history (2026-11-17, real store cut to a past moment,
 * headless sessions scored against what was true then): broad queries such as "RosterKeep rules
 * in force" or "what is live right now" ranked August-October memories first and left the
 * newest rules out of the top 8, although a query naming each rule found it at #1-#3. Ranking
 * has no notion of "now". This list does not depend on ranking: it is ordered by time, so the
 * memories written last before the break are always in front of the agent, and the agent then
 * recalls the ones it needs. It holds pointers (titles, dates, ids), not the memories.
 *
 * The window is anchored on the newest eligible memory, not the wall clock, so a project left
 * for a month still shows what happened just before it was left.
 */
import type { Engram } from '../types/engram.js';

export interface DigestOptions {
  /** Match the proj=/project= tag, case-insensitive. Omit for every project. */
  project?: string;
  /** Days before the newest eligible memory that still count as recent. */
  windowDays?: number;
  maxRules?: number;
  maxOther?: number;
  maxNotes?: number;
  /** This session's id: its own notes are left out of "the last session's notes". */
  currentSession?: string;
  now?: Date;
}

export interface DigestLine { id: string; date: string; concept: string; rule: boolean; project?: string }

export interface Digest {
  rules: DigestLine[];
  other: DigestLine[];
  /** Working notes (scope: "session") from the most recent session that wrote any. */
  notes: DigestLine[];
  /** The project filter matched nothing, so the list covers every project. */
  projectFallback: boolean;
}

function line(e: Engram, rule: boolean): DigestLine {
  return {
    id: e.id, date: e.createdAt.toISOString().slice(0, 10), rule,
    concept: e.concept.length > 160 ? e.concept.slice(0, 157) + '...' : e.concept,
    project: tagValue(e.tags, 'proj') ?? tagValue(e.tags, 'project'),
  };
}

const RULE_CONCEPT = /\b(lesson|rules?|decisions?|decided|freeze|never|must|policy|constraint|approval|approved)\b/i;

const tagValue = (tags: string[], key: string): string | undefined => {
  const t = tags.find(x => x.toLowerCase().startsWith(key + '='));
  return t ? t.slice(key.length + 1) : undefined;
};

export function isRuleLike(e: Pick<Engram, 'concept' | 'tags'>): boolean {
  return tagValue(e.tags, 'intent') === 'decision' || RULE_CONCEPT.test(e.concept);
}

function eligible(e: Engram, now: number): boolean {
  if (e.stage !== 'active' || e.retracted || e.supersededBy) return false;
  if (e.taskStatus) return false;                       // tasks have their own list
  if (e.memoryClass === 'ephemeral') return false;
  if (e.tags.includes('synth=true') || e.tags.includes('scope=session')) return false;
  if (e.validTo && Date.parse(e.validTo) < now) return false;
  // Durable knowledge only: canonical, or a working memory someone marked as a decision.
  return e.memoryClass === 'canonical' || tagValue(e.tags, 'intent') === 'decision';
}

export function recentDigest(engrams: Engram[], opts: DigestOptions = {}): Digest {
  const now = (opts.now ?? new Date()).getTime();
  const windowMs = (opts.windowDays ?? 14) * 86_400_000;
  const want = opts.project?.trim().toLowerCase();
  const inProject = (e: Engram) => [tagValue(e.tags, 'proj'), tagValue(e.tags, 'project')].some(v => v?.toLowerCase() === want);
  let pool = engrams.filter(e => eligible(e, now));
  let projectFallback = false;
  if (want) {
    const mine = pool.filter(inProject);
    if (mine.length) pool = mine; else projectFallback = true;
  }
  // The previous session's own working notes: what it was in the middle of when it stopped.
  let notePool = engrams.filter(e => e.stage === 'active' && !e.retracted && !e.supersededBy
    && e.tags.includes('scope=session') && e.writerSession && e.writerSession !== opts.currentSession);
  if (want && !projectFallback) notePool = notePool.filter(inProject);
  notePool.sort((a, b) => +b.createdAt - +a.createdAt);
  const lastSession = notePool[0]?.writerSession;
  const notes = notePool.filter(e => e.writerSession === lastSession).slice(0, opts.maxNotes ?? 5).map(e => line(e, false));
  if (!pool.length) return { rules: [], other: [], notes, projectFallback };
  pool.sort((a, b) => +b.createdAt - +a.createdAt);
  const cutoff = +pool[0].createdAt - windowMs;
  const recent = pool.filter(e => +e.createdAt >= cutoff);
  const rules: DigestLine[] = [], other: DigestLine[] = [];
  for (const e of recent) {
    if (isRuleLike(e)) { if (rules.length < (opts.maxRules ?? 8)) rules.push(line(e, true)); }
    else if (other.length < (opts.maxOther ?? 10)) other.push(line(e, false));
  }
  return { rules, other, notes, projectFallback };
}

export function formatDigest(d: Digest, project?: string): string {
  if (!d.rules.length && !d.other.length && !d.notes.length) return '';
  const showProj = !project || d.projectFallback;
  const fmt = (l: DigestLine) => `- ${l.date} · ${l.concept}${showProj && l.project ? ` (${l.project})` : ''} [${l.id.slice(0, 8)}]`;
  const out: string[] = ['', `**Recent memories${project && !d.projectFallback ? ` for ${project}` : ''}, newest first.** These are pointers: recall one by its title for the detail, and read the file it names when it names one.`];
  if (d.projectFallback) out.push(`_(No memories are tagged proj=${project}; showing every project.)_`);
  if (d.rules.length) { out.push('Decisions, rules and lessons:'); out.push(...d.rules.map(fmt)); }
  if (d.other.length) { out.push('Status and findings:'); out.push(...d.other.map(fmt)); }
  if (d.notes.length) { out.push("The last session's working notes (it may have stopped mid-task):"); out.push(...d.notes.map(fmt)); }
  return out.join('\n');
}
