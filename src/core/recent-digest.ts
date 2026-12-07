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
  maxStanding?: number;
  maxOpen?: number;
  /** Open items older than this many days before the newest memory are left out. */
  openWindowDays?: number;
  /** This session's id: its own notes are left out of "the last session's notes". */
  currentSession?: string;
  now?: Date;
}

export interface DigestLine { id: string; date: string; concept: string; rule: boolean; project?: string }

export interface Digest {
  rules: DigestLine[];
  other: DigestLine[];
  /**
   * Rules and owner decisions older than the window that still hold (not superseded, not
   * expired). Project-scoped lists only. Added 2026-12-06: briefings from the short agent
   * guidance missed standing rules a month or two old ("no hosted model", "staging copy of the
   * real club"), because a burst of new decisions filled the 8 rule lines and the 14-day window
   * left the older rules out entirely.
   */
  standing: DigestLine[];
  /** Open to-dos and questions (intent todo/question) not already listed: what waits on someone. */
  open: DigestLine[];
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

/** Words that make a title read as a standing rule rather than a one-off decision. */
const STANDING_CONCEPT = /\b(never|must|always|only|freeze|frozen|rules?|policy|lessons?|do not|don't|requires?|forbidden|guardrails?)\b/i;

/**
 * Order for the standing list: a title that states a rule first, then what the owner said in
 * their own words (origin user-stated), then newest. Measured on the real store (2026-12-06):
 * this puts "no hosted models" and "speed rule is absolute" (AWM) and "seniors must be on
 * varsity", "high school = grades 9-12" (RosterKeep) at the top; newest-first alone surfaced
 * one-off approvals instead.
 */
function standingRank(e: Engram): [number, number, number] {
  return [STANDING_CONCEPT.test(e.concept) ? 0 : 1, e.originClass === 'user-stated' ? 0 : 1, -e.createdAt.getTime()];
}

function byRank(a: Engram, b: Engram): number {
  const ra = standingRank(a), rb = standingRank(b);
  return ra[0] - rb[0] || ra[1] - rb[1] || ra[2] - rb[2];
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

/**
 * The project a working folder belongs to, read from the store, or undefined when the folder
 * does not clearly point to one. A project tag equal to the folder's name wins; otherwise the
 * memories that mention the folder's name vote with their project tags, and the winner needs
 * at least `minVotes` and half the votes. Measured on a real store (2026-11-17): `rowing-crm`
 * -> RosterKeep 76%, `AgentWorkingMemory` -> AWM 63%, while a parent folder that holds many
 * projects (`Personal-Projects`) splits 30/13/11% and infers nothing.
 */
export function inferProject(engrams: Engram[], dir: string | undefined, minVotes = 5): string | undefined {
  const name = dir?.replace(/[\\/]+$/, '').split(/[\\/]/).pop()?.trim();
  if (!name || name.length < 3) return undefined;
  const lower = name.toLowerCase();
  const votes = new Map<string, { n: number; label: string }>();
  for (const e of engrams) {
    if (e.retracted) continue;
    const p = tagValue(e.tags, 'proj') ?? tagValue(e.tags, 'project');
    if (!p) continue;
    // A tag equal to the folder name is one vote, not the answer: stores carry stray tags such as
    // proj=rowing-crm (17 memories) beside proj=RosterKeep (108 that mention rowing-crm).
    if (p.toLowerCase() !== lower
      && !e.concept.toLowerCase().includes(lower) && !e.content.toLowerCase().includes(lower)) continue;
    const v = votes.get(p.toLowerCase()) ?? { n: 0, label: p };
    v.n++; votes.set(p.toLowerCase(), v);
  }
  let total = 0, best: { n: number; label: string } | undefined;
  for (const v of votes.values()) { total += v.n; if (!best || v.n > best.n) best = v; }
  return best && best.n >= minVotes && best.n * 2 >= total ? best.label : undefined;
}

/** With no project, the list shows this many of the most recently active projects... */
const PROJECTS_WHEN_UNSCOPED = 3;
/** ...each with at most this many rules and this many status lines, so one busy project
 *  cannot crowd out the others' rules (2026-11-17: an unscoped list lost every RosterKeep rule). */
const RULES_PER_PROJECT = 4, OTHER_PER_PROJECT = 3;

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
  if (!pool.length) return { rules: [], other: [], standing: [], open: [], notes, projectFallback };
  pool.sort((a, b) => +b.createdAt - +a.createdAt);
  const cutoff = +pool[0].createdAt - windowMs;
  let recent = pool.filter(e => +e.createdAt >= cutoff);
  // Unscoped (no project, or none matched): the few most recently active projects, a few lines each.
  const unscoped = !want || projectFallback;
  const projOf = (e: Engram) => (tagValue(e.tags, 'proj') ?? tagValue(e.tags, 'project') ?? '').toLowerCase();
  let keep: Set<string> | undefined;
  if (unscoped) {
    keep = new Set<string>();
    for (const e of recent) { if (keep.size >= PROJECTS_WHEN_UNSCOPED) break; keep.add(projOf(e)); }
    recent = recent.filter(e => keep!.has(projOf(e)));
  }
  const rules: DigestLine[] = [], other: DigestLine[] = [];
  const perRules = new Map<string, number>(), perOther = new Map<string, number>();
  const room = (m: Map<string, number>, p: string, cap: number) => {
    if (!unscoped) return true;
    const n = m.get(p) ?? 0; if (n >= cap) return false; m.set(p, n + 1); return true;
  };
  for (const e of recent) {
    const p = projOf(e);
    if (isRuleLike(e)) { if (rules.length < (opts.maxRules ?? 8) && room(perRules, p, RULES_PER_PROJECT)) rules.push(line(e, true)); }
    else if (other.length < (opts.maxOther ?? 10) && room(perOther, p, OTHER_PER_PROJECT)) other.push(line(e, false));
  }
  // Scoped to one project: rules older than the window that still hold, and open items.
  // Unscoped lists stay short (a few lines for each of several projects).
  const standing: DigestLine[] = [], open: DigestLine[] = [];
  if (!unscoped) {
    const shown = new Set([...rules, ...other].map(l => l.id));
    pool.filter(e => +e.createdAt < cutoff && isRuleLike(e)).sort(byRank)
      .slice(0, opts.maxStanding ?? 8).forEach(e => { standing.push(line(e, true)); shown.add(e.id); });
    const openCutoff = +pool[0].createdAt - (opts.openWindowDays ?? 45) * 86_400_000;
    for (const e of pool) {
      if (open.length >= (opts.maxOpen ?? 6)) break;
      const intent = tagValue(e.tags, 'intent');
      if ((intent === 'todo' || intent === 'question') && !shown.has(e.id) && +e.createdAt >= openCutoff) open.push(line(e, false));
    }
  }
  return { rules, other, standing, open, notes, projectFallback };
}

export function formatDigest(d: Digest, project?: string, inferred = false): string {
  if (!d.rules.length && !d.other.length && !d.notes.length && !d.standing?.length && !d.open?.length) return '';
  const showProj = !project || d.projectFallback;
  const fmt = (l: DigestLine) => `- ${l.date} · ${l.concept}${showProj && l.project ? ` (${l.project})` : ''} [${l.id.slice(0, 8)}]`;
  const out: string[] = ['', `**Recent memories${project && !d.projectFallback ? ` for ${project}` : ''}, newest first.** These are pointers: recall one by its title for the detail, and read the file it names when it names one.`];
  if (inferred && !d.projectFallback) out.push(`_(Project ${project} inferred from the working folder; pass \`project\` to choose another.)_`);
  if (d.projectFallback) out.push(`_(No memories are tagged proj=${project}; showing the most recently active projects.)_`);
  else if (!project) out.push('_(No project given: the most recently active projects, a few lines each. Pass `project` for one project\'s full list.)_');
  if (d.rules.length) { out.push('Decisions, rules and lessons:'); out.push(...d.rules.map(fmt)); }
  if (d.standing?.length) { out.push('Older rules still in force (recall each by title before acting in its area):'); out.push(...d.standing.map(fmt)); }
  if (d.other.length) { out.push('Status and findings:'); out.push(...d.other.map(fmt)); }
  if (d.open?.length) { out.push('Open items (to-dos and questions waiting on someone):'); out.push(...d.open.map(fmt)); }
  if (d.notes.length) { out.push("The last session's working notes (it may have stopped mid-task):"); out.push(...d.notes.map(fmt)); }
  return out.join('\n');
}
