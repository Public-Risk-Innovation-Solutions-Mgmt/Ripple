// ============================================================================
// WHAT A TEAM SENDS WITH ITS LOCK IN A ROOM WITH MARKET COMPETITION
// (contract MarketLockInput) — the one part of a lock the server reads.
//
// Per line: the year's whole rate exactly as the team's game will charge it
// (worlds.ts strikeRates — the same call playWorldsYear makes, on the same
// book, so the rate the market compares is the rate the year plays at), the
// book at the start of the year, and the two market decisions.
// ============================================================================

import type { DecisionSet, GameState } from '../../types/simulation';
import { newMembersShare, nonRenewalShare } from '../../utils/bookUnderwriting';
import { strikeRates } from '../../utils/worlds';
import { assessmentMax, assessmentRulesOn } from '../../utils/assessmentRules';
import type { MarketLockInput, MarketLockLine } from '../contract';

/** Null when the game is not on the year being locked, or a line has no struck rate (nothing to send). */
export function marketLockInputFor(gs: GameState, decisions: DecisionSet, yearNumber: number): MarketLockInput | null {
  if (gs.currentYearNumber !== yearNumber) return null;
  const struck = strikeRates(gs, decisions);
  const byLine: Partial<Record<keyof typeof struck, MarketLockLine>> = {};
  for (const line of gs.setup.activeLines) {
    const s = struck[line];
    const book = gs.poolState.lines[line]?.bookExposure ?? 0;
    const d = decisions.byLine[line];
    if (!s || !d || !(book > 0)) return null;
    // THE YEAR'S ASSESSMENT (pr/assessment-rules), in a game with the rules
    // only: the amount the engine will charge — the decision held to the line's
    // limit, as playWorldsYear holds it — and the member charge as struck (the
    // rate per $100 × the book it is struck on, $M), which the market's
    // comparison divides it by. Nothing is sent for a line that does not assess.
    const assessed = assessmentRulesOn(gs.setup) ? Math.min(Math.max(0, d.assessmentAmount ?? 0), assessmentMax(gs, line)) : 0;
    byLine[line] = {
      rate: s.quote.finalRatePer100,
      book,
      newMembers: newMembersShare(d.newMembers),
      nonRenewal: nonRenewalShare(d.nonRenewal),
      ...(assessed > 0 ? { assessment: assessed, memberCharge: s.quote.finalRatePer100 * s.exposure * 1e6 / 100 } : {}),
    };
  }
  return { byLine };
}
