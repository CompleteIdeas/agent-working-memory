// Copyright 2026 Robert Winter / Complete Ideas
// SPDX-License-Identifier: Apache-2.0
/**
 * Use count: how often a memory was recalled AND used, the count ranking trusts (0.22.6).
 *
 * WHY
 * ---
 * Ranking's base-level activation (ACT-R) grew with `access_count`, which rises every time a
 * memory is RETURNED, used or not, and each return also nudged confidence up to 0.85. A memory
 * that kept appearing therefore kept winning: on the live store (2026-11-18) "AgentSynapse
 * architecture overhaul v2" had been returned 1,565 times and used 0 times, and "EquiHub sprint
 * status April 3 2026" took first place from 7 of the 55 development decisions the
 * recent-decisions fixture missed. Robert's rule: an old memory that keeps being recalled should
 * keep its rank, but only when those recalls were accurate.
 *
 * WHAT COUNTS AS A USE
 * --------------------
 * A useful retrieval_feedback row: explicit `memory_feedback useful: true`, or implicit credit
 * (src/core/implicit-feedback.ts) whose evidence names the memory. Credits resting only on a year,
 * a month or the memory's own project name are not uses: a third of the live store's implicit
 * credits (13,174 of 39,084) were of that kind, 328 of them on the sprint-status note.
 *
 * CARRYING AN EXISTING STORE OVER
 * -------------------------------
 * Credit only exists from the store's first implicit-feedback row on. Returns before that cannot
 * be judged, so they are kept; returns since then count only when credited. Measured on a copy of
 * the live store: decisions first 44.2 -> 45.8%, top 3 57.5 -> 58.3%; natural-language questions
 * first 41.2 -> 42.8%, top 3 57.7 -> 58.2%. Counting credited uses alone (dropping the history)
 * cost 7 points on decisions, because most were proven useful before tracking began.
 *
 * Re-measured 2026-12-07 on that day's live store with the same harness: no measurable gain
 * (decisions 45.0% first both ways, top 3 59.2 -> 60.0%; natural-language 42.8 -> 42.3% first). So
 * 0.22.6 records uses but ranks as 0.22.5 unless AWM_RANK_COUNT=used.
 */

const YEAR = /^(?:19|20)\d\d$/;
const CALENDAR = /^(?:january|february|march|april|may|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/;

/** Project names from a memory's tags (`proj=` / `project=`), lower-cased. */
export function projectNamesOf(tags: readonly string[] | null | undefined): Set<string> {
  const out = new Set<string>();
  for (const t of tags ?? []) {
    const m = /^(?:proj|project)=(.+)$/i.exec(t);
    if (m) out.add(m[1].toLowerCase());
  }
  return out;
}

/**
 * Whether a useful retrieval_feedback row counts as a use. Explicit feedback always does. An
 * implicit credit (`implicit:<source> (<evidence>, ...)`) does when it matched the memory's id, or
 * when at least two pieces of evidence remain after years and calendar words are dropped and one
 * of them is not the memory's own project name.
 */
export function isAccurateCredit(context: string | null | undefined, projects: ReadonlySet<string>): boolean {
  const m = /^implicit:\w+ \((.*)\)$/.exec(context ?? '');
  if (!m) return true;
  const evidence = m[1].split(', ').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (evidence.length === 1 && evidence[0] === 'id') return true;
  const real = evidence.filter(t => !YEAR.test(t) && !CALENDAR.test(t));
  return real.length >= 2 && real.some(t => !projects.has(t));
}

/**
 * Whether ranking reads the use count. OFF by default in 0.22.6 (Robert, 2026-12-07): on a copy of the
 * live store that day the change did not reproduce its Nov 18 gain (decisions 45.0% first both ways,
 * natural-language 42.8% -> 42.3%), so the release records uses and leaves ranking as in 0.22.5 until
 * weeks of clean usage data show a measured gain. AWM_RANK_COUNT=used opts in.
 */
export function useCountRanks(): boolean {
  return process.env.AWM_RANK_COUNT === 'used';
}

/** The count ranking's base-level activation reads: returns (default) or accurate uses (AWM_RANK_COUNT=used). */
export function rankingCount(e: { accessCount: number; useCount?: number | null }): number {
  if (!useCountRanks()) return e.accessCount;
  return e.useCount ?? e.accessCount;
}

/** Whether a mere return still nudges confidence up: yes by default (0.22.5), no with AWM_RANK_COUNT=used. */
export function returnRaisesConfidence(): boolean {
  return !useCountRanks();
}
