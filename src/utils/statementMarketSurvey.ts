// ============================================================================
// THE ANNUAL STATEMENT'S MARKET SURVEY SECTION — just before Decisions: the
// Market Survey tab's table (session/screens/StandingsTable) for the
// statement's year, on the statement's view — a line's standings on a line's
// statement, the pool's on the Pool's.
//
// ⚠ HOSTED TEAMS AND VIEWERS READ THE ROOM'S OWN STANDINGS AND NOTHING ELSE —
// RoomView.standings, the same figures the Market Survey tab shows (session/
// standings: the host's Teams-table fields alone, for every known year), with
// the viewing team's row marked. Nothing extra about other teams is fetched or
// derived. The section follows the STATEMENT'S OWN YEAR: since
// pr/market-survey-order the standings carry every known year (the tab's year
// selector), so a statement turned back to an earlier year shows that year's
// rows and that year's shares. A year past the room's latest known one (none
// can be chosen) says so rather than inventing figures.
//
// pr/market-survey-order: the rows run by Ripple Ranking, 1st at the top, ties
// by name (standingsRows.orderByRanking), and the "Team number" column is gone
// — on the page, in the Excel file and in the PDF.
//
// ⚠ SINGLE PLAYER AND TEST PLAYER HAVE NO ROOM: one row, the player's own pool,
// built from its own game by the SAME summary a hosted team posts (session/
// client/results.summarize) and slimmed by the same standings rule — so its
// figures are the ones its Market Survey row would show in a room. No market
// share: single player shows none anywhere.
//
// ONE BUILDER, THREE READERS, as the Decisions section: the page
// (ResultsStatementPage), the Excel file (annualStatementExport) and the PDF
// (annualStatementPdf) lay out these rows. Its text is the tab's text, written
// once (session/standingsRows), so the section cannot drift from the tab.
// ============================================================================

import { buildStandings } from '../session/standings';
import {
  POOL_SHARE_NOTE, orderByRanking, ranksFor, rateHead, rateLines, reportingYearOf, rowState, shareOf, shareText, sharesForYear,
} from '../session/standingsRows';
import { summarize } from '../session/client/results';
import { gameHistory } from './gameHistory';
import { lineDisplayName } from './lineDisplay';
import { ordinal } from './rippleScore';
import { formatCurrency, formatPct } from './formatters';
import type { RoomMarketShares, StandingTeam } from '../session/contract';
import { teamDisplayName } from '../session/contract';
import type { GameState } from '../types/simulation';
import type { TemplateStatement } from './annualStatementTemplate';

export const MARKET_SURVEY_TITLE = 'Market Survey';

/** A hosted game's standings, as the Market Survey tab is handed them (RoomView.standings and the room's years). */
export interface MarketSurveyStandings {
  teams: readonly StandingTeam[];
  marketShares?: RoomMarketShares;
  /** Every known year's shares (RoomStandings.marketSharesByYear). */
  marketSharesByYear?: Record<string, RoomMarketShares>;
  startingYear: number;
  currentYear: number;
  yearCount: number;
  /** The viewing team — a player's own, or the team a viewer watches — its row marked. */
  ownTeam?: string;
}

/** A row's seven figure cells, as the tab writes them. Rate is one line per line on the pool. */
export interface MarketSurveyFigures {
  ripple: string;
  premiumToSurplus: string;
  rate: string[];
  admin: string;
  combinedRatio: string;
  netSurplus: string;
}

export interface MarketSurveyRow {
  team: string;
  own: boolean;
  /** The figures, or the tab's words for a team that does not write the line or has not reported. */
  figures: MarketSurveyFigures | { absent: string } | { pending: string };
  marketShare: string;
  /** The net surplus, for its sign (red when negative); absent with no figures. */
  surplus?: number;
}

export interface MarketSurveyTable {
  /** "Pool", or the line's name. */
  scopeName: string;
  /** The tab's "Results for 2028", or "No results known yet". */
  yearText: string;
  /** The eight column heads, the tab's own. */
  heads: string[];
  rows: MarketSurveyRow[];
  /** Said in place of the rows when the room's standings are for another year than the statement's. */
  note?: string;
  /** The tab's note under the table. */
  footnote: string;
  /**
   * How the pool's market share is worked out (POOL_SHARE_NOTE), under the
   * footnote — on the Pool's statement of a hosted game, the only place a room
   * share is shown. Its own line in the Excel file and the PDF, so the
   * footnote does not run longer and print smaller. Absent in single player and
   * Test player, which have no room and show no share.
   */
  shareNote?: string;
}

const absentText = (view: string) => `does not write ${view === 'pool' ? '' : view}`;

/** The section for a statement: its view and year (ts.scope, ts.asOf), from the room's standings or, with none, the player's own pool. */
export function buildMarketSurveyTable(gs: GameState, ts: TemplateStatement, standings?: MarketSurveyStandings): MarketSurveyTable {
  const view = ts.scope;
  const startingYear = standings?.startingYear ?? gs.setup.startingYear;
  let teams: readonly StandingTeam[];
  let reportingYear: number;
  let latestYear: number;
  let note: string | undefined;
  if (standings) {
    // The statement's own year, from the room's standings for every known year.
    latestYear = reportingYearOf(standings.currentYear, standings.yearCount);
    reportingYear = ts.asOf;
    teams = standings.teams;
    if (latestYear < 0) note = 'The room has no results known yet.';
    else if (ts.asOf > latestYear || ts.asOf < 0) {
      note = `The room's standings run to its latest year, ${startingYear + latestYear - 1}. Choose a year up to it to see them here, or open the Market Survey tab.`;
    }
  } else {
    // The player's own pool, for the statement's year, as a hosted team would post it.
    reportingYear = ts.asOf;
    latestYear = ts.asOf;
    const r = gameHistory(gs).find(y => y.yearNumber === ts.asOf);
    teams = buildStandings([{
      name: gs.setup.poolName, teamNumber: 0, lines: [...gs.setup.activeLines],
      ...(r && ts.asOf >= 0 ? { results: { [String(ts.asOf)]: summarize(r, gs) } } : {}),
    }], ts.asOf + 1).teams;
  }
  const calendar = startingYear + reportingYear - 1;
  const shares = standings ? sharesForYear(reportingYear, latestYear, standings.marketShares, standings.marketSharesByYear) : undefined;
  const ranks = ranksFor(teams, reportingYear);
  const rows: MarketSurveyRow[] = note ? [] : orderByRanking(teams, ranks).map(t => {
    const state = rowState(t, view, reportingYear);
    const base = {
      team: teamDisplayName(t),
      own: !!standings?.ownTeam && t.name === standings.ownTeam,
      marketShare: shareText(shareOf(shares, t.name, view), reportingYear, startingYear),
    };
    if (state.kind === 'absent') return { ...base, figures: { absent: absentText(view) } };
    if (state.kind === 'pending') {
      return { ...base, figures: { pending: reportingYear < 0 ? 'no results known yet' : `${calendar} not reported yet` } };
    }
    const f = state.figures;
    return {
      ...base,
      surplus: f.endingSurplus,
      figures: {
        ripple: ranks[t.name] !== undefined ? ordinal(ranks[t.name]) : '—',
        premiumToSurplus: f.premiumToSurplus !== undefined ? f.premiumToSurplus.toFixed(2) : '—',
        rate: rateLines(state, view, t.lines),
        admin: f.adminExpenseRatio !== undefined ? formatPct(f.adminExpenseRatio) : '—',
        combinedRatio: f.yearCombinedRatio !== undefined ? formatPct(f.yearCombinedRatio) : '—',
        netSurplus: formatCurrency(f.endingSurplus, true),
      },
    };
  });
  return {
    scopeName: view === 'pool' ? 'Pool' : lineDisplayName(view),
    yearText: reportingYear < 0 ? 'No results known yet' : `Results for ${calendar}`,
    heads: ['Team', 'Ripple Ranking', 'Premium to surplus', rateHead(view), 'Admin expense',
      reportingYear < 0 ? 'Combined ratio' : `Combined ratio ${calendar}`, 'Net surplus', 'Market share'],
    rows,
    ...(note ? { note } : {}),
    ...(standings && view === 'pool' && !note ? { shareNote: POOL_SHARE_NOTE } : {}),
    footnote: (view === 'pool'
      ? 'Pooled figures. Teams writing different lines are not directly comparable here — pick a line above.'
      : `Every figure is ${view}, so the column compares like with like.`)
      + ' Ripple Ranking is for now each team’s rank by the pool’s net surplus; the full ranking is still being designed.',
  };
}

/** A row's eight cells as text, in the heads' order — the downloads' reading; the rate's lines joined. */
export function marketSurveyCells(row: MarketSurveyRow, joinRate = '\n'): string[] {
  const f = row.figures;
  const figures = 'absent' in f ? [f.absent, '', '', '', '', '']
    : 'pending' in f ? [f.pending, '', '', '', '', '']
    : [f.ripple, f.premiumToSurplus, f.rate.join(joinRate), f.admin, f.combinedRatio, f.netSurplus];
  return [row.team, ...figures, row.marketShare];
}
