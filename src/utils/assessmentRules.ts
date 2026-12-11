// ============================================================================
// THE ASSESSMENT RULES (pr/assessment-rules; ASSESSMENT_RULES) — ONE RULE, READ
// BY THE ENGINE, THE DECISIONS SCREEN, THE MARKET LOCK, THE SERVER'S MARKET
// STEP AND THE HOST.
//
// A game with `setup.assessmentRules === 2` (a room: RoomView.assessmentRules)
// plays THE DIVIDEND'S MIRROR, per line, on the same figure the dividend reads —
// the line's opening surplus, last year's closing (dividendAssessment.ts):
//
//   A DIVIDEND is paid only out of a positive surplus, up to that surplus (to
//   zero), and is blocked when the line carried a negative surplus in.
//   AN ASSESSMENT is charged only on a NEGATIVE surplus, up to the deficit (back
//   to zero), and no more than the slider's $15M. At exactly zero, neither.
//   As with the dividend, the cap is the exact dollars, not a slider notch.
//
//   NONE IN THE FINAL YEAR (setup.gameLength; a room's yearCount, which nothing
//   changes after the room is created), on any line. (A dividend stays allowed.)
//
// ⚠ THE FIGURE IS THE SHOWN ONE — the averaged row across the game's worlds, the
// one the screen's "Surplus available" and "Dividend blocked" read — and the
// same dollars are charged in every world, so what the screen says is what
// every world charges, and the market loads one figure.
//
// ⚠ THE ENGINE CLAMPS (worlds.ts playWorldsYear): a lock over the limit — a
// stale or hand-made one — is charged the limit, and replays the same. The
// market lock posts the clamped amount (session/client/marketLock), and the
// server clamps again from the team's own posted year (assessmentLimitsFromSummary),
// so the market never loads more than the year charges.
//
// A game without the flag plays the old rule: charged in full, whatever the
// line's position (dividendAssessment.assessmentCharged).
// ============================================================================

import { ASSESSMENT_RULES, DIVIDEND_ASSESSMENT_RANGE } from '../data/pricingParameters';
import type { CoverageLine, DecisionSet, GameSetupSettings, GameState } from '../types/simulation';
import { gameHistory } from './gameHistory';

/** Does this game play the assessment rules? */
export const assessmentRulesOn = (setup: Pick<GameSetupSettings, 'assessmentRules'> | undefined): boolean =>
  setup?.assessmentRules === ASSESSMENT_RULES.version;

/**
 * A line's assessment this year, under the rules, off its opening surplus
 * (`surplus`, last year's closing):
 *   'allowed'       up to `limit` dollars — the deficit, at most $15M
 *   'not-negative'  the surplus is zero or above: no assessment
 *   'final-year'    the game's last year
 *   'unknown'       last year's figures are not to hand (a server reading a year the team never posted)
 */
export type AssessmentLimit =
  | { kind: 'allowed'; limit: number; surplus: number }
  | { kind: 'not-negative'; limit: 0; surplus: number }
  | { kind: 'final-year'; limit: 0 }
  | { kind: 'unknown' };

/** The one-line reasons the Decisions screen shows when a line cannot assess. */
export const ASSESSMENT_REASON = {
  'not-negative': 'Assessments are only available when this line\u2019s surplus is negative.',
  'final-year': 'Assessments aren\u2019t available in the final year.',
} as const;

/**
 * THE RULE, ON THE LINE'S OPENING SURPLUS (last year's closing).
 * `finalYear`: the year being decided is the game's last.
 */
export function assessmentLimitOf(surplus: number | null | undefined, finalYear: boolean): AssessmentLimit {
  if (finalYear) return { kind: 'final-year', limit: 0 };
  if (typeof surplus !== 'number' || !Number.isFinite(surplus)) return { kind: 'unknown' };
  if (!(surplus < 0)) return { kind: 'not-negative', limit: 0, surplus };
  return { kind: 'allowed', limit: Math.min(DIVIDEND_ASSESSMENT_RANGE.max, -surplus), surplus };
}

/**
 * The line's assessment this year in game `gs` (the year being decided is
 * gs.currentYearNumber), off the shown result of the year before. Null when the
 * game does not play the rules: the assessment is unlimited, as before.
 */
export function assessmentLimit(gs: Pick<GameState, 'setup' | 'currentYearNumber' | 'earlyPreGameHistory' | 'priorHistory' | 'lockedResults'>, line: CoverageLine): AssessmentLimit | null {
  if (!assessmentRulesOn(gs.setup)) return null;
  const year = gs.currentYearNumber;
  const last = gameHistory(gs).filter(r => r.yearNumber === year - 1).pop()?.byLine[line];
  return assessmentLimitOf(last?.endingSurplus, year >= gs.setup.gameLength);
}

/** The most the line may assess this year: Infinity off the rules, 0 when it may not. */
export function assessmentMax(gs: Parameters<typeof assessmentLimit>[0], line: CoverageLine): number {
  const l = assessmentLimit(gs, line);
  if (!l) return Infinity;
  return l.kind === 'allowed' ? l.limit : 0;
}

/**
 * THE ENGINE'S CLAMP: the year's decisions with every line's assessment held to
 * its limit. The same object back when nothing changes (and always off the rules),
 * so a game without the flag runs on exactly the set it was given.
 */
export function clampAssessments(gs: Parameters<typeof assessmentLimit>[0], decisions: DecisionSet): DecisionSet {
  if (!assessmentRulesOn(gs.setup)) return decisions;
  let out: DecisionSet | null = null;
  for (const line of Object.keys(decisions.byLine) as CoverageLine[]) {
    const d = decisions.byLine[line];
    if (!d || !(d.assessmentAmount > 0)) continue;
    const max = assessmentMax(gs, line);
    if (d.assessmentAmount <= max) continue;
    out ??= { ...decisions, byLine: { ...decisions.byLine } };
    out.byLine[line] = { ...d, assessmentAmount: Math.max(0, max) };
  }
  return out ?? decisions;
}

/**
 * THE SERVER'S LIMITS, FROM A TEAM'S OWN POSTED YEAR (session/market.ts): the
 * summary it posted for the year before the one being stepped carries each
 * line's year-end surplus — the opening surplus of the year stepped. A line
 * whose figure is missing (never posted) is 'unknown'.
 */
export function assessmentLimitsFromSummary(
  summary: { byLine?: Partial<Record<CoverageLine, { endingSurplus?: number } | undefined>> } | undefined,
  lines: readonly CoverageLine[], finalYear: boolean,
): Partial<Record<CoverageLine, AssessmentLimit>> {
  const out: Partial<Record<CoverageLine, AssessmentLimit>> = {};
  for (const line of lines) out[line] = assessmentLimitOf(summary?.byLine?.[line]?.endingSurplus, finalYear);
  return out;
}
