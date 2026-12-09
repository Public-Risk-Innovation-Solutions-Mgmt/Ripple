// ============================================================================
// THE STANDINGS TABLE — the host's Teams tab and a team's Market Survey tab
// (wip/market-survey) render this one component, so the two cannot drift: the
// same columns, labels, year, line view and results rule. See the note at the
// head of HostTeamsTab for what each column is and the three states a row
// takes. The host passes its TeamViews and the room's shares; a team passes
// RoomView.standings, the same figures slimmed to the table's (session/
// standings) — StandingTeam is the shape both are read through.
// ============================================================================

import { useState } from 'react';
import { latestKnownRoomYear } from '../../utils/knownYears';
import { ordinal, rippleScoreRanks } from '../../utils/rippleScore';
import { Layers, HardHat, Scale, Building2 } from 'lucide-react';
import TabNav from '../../components/TabNav';
import { LINE_FULL_NAME } from '../../utils/lineDisplay';
import { colorForCombinedRatio, colorForSurplus, formatCurrency, formatPct } from '../../utils/formatters';
import type { CoverageLine, LineView } from '../../types/simulation';
import type { RoomMarketShares, StandingFigures, StandingSummary, StandingTeam } from '../index';
import type { StoredMarketYear } from '../contract';

const LINE_ORDER: CoverageLine[] = ['WC', 'GL', 'Property'];

const LINE_VIEW_ICONS: Record<LineView, React.ReactNode> = {
  pool: <Layers size={14} />,
  WC: <HardHat size={14} />,
  GL: <Scale size={14} />,
  Property: <Building2 size={14} />,
};

type RowState =
  | { kind: 'absent' }
  | { kind: 'pending' }
  | { kind: 'reported'; figures: StandingFigures; pool?: StandingSummary['byLine'] };

/**
 * ⚠ THE WHOLE POINT OF THIS FUNCTION IS THE ORDER OF ITS CHECKS. Absence is
 * decided BEFORE lateness: a team that does not write GL is not "late on GL",
 * and never will be, so asking whether it has reported would be asking the wrong
 * question of it forever.
 */
function rowState(team: StandingTeam, view: LineView, reportingYear: number): RowState {
  if (view !== 'pool' && !team.lines.includes(view)) return { kind: 'absent' };

  // ⚠ YEAR 0 COUNTS, AND FROM THE START. Results show through the year just
  // completed (utils/knownYears), so before the first advance the latest known
  // year is 2026, the opening — the table shows it rather than nothing. A year
  // before 0 is never known (no room keeps one).
  if (reportingYear < 0) return { kind: 'pending' };

  // ⚠ THE EXACT YEAR, NOT "THE LATEST ONE, IF IT HAPPENS TO BE THIS YEAR". The
  // room keeps every year now, so this asks for the year the table is showing
  // and gets it or nothing. The old form could only ever answer for the newest
  // year, which was the same question only while the record held one slot.
  const posted = team.resultsByYear?.[String(reportingYear)];
  if (!posted) return { kind: 'pending' };

  const figures = view === 'pool' ? posted.pool : posted.byLine[view];
  // A team that writes the line but whose posted summary has no slice for it is
  // pending rather than absent — the summary predates the line, not the team.
  if (!figures) return { kind: 'pending' };
  // The pool's rate cell lists each line's, so the pool row carries the lines' figures.
  return { kind: 'reported', figures, pool: view === 'pool' ? posted.byLine : undefined };
}

/** "$3.20 (+2.1%)": a line's rate per $100 and its change on the year before. */
function rateText(f: StandingFigures | undefined): string | undefined {
  if (f?.ratePer100 === undefined) return undefined;
  const change = f.rateChange === undefined ? ''
    : ` (${f.rateChange >= 0 ? '+' : '−'}${Math.abs(f.rateChange * 100).toFixed(1)}%)`;
  return `$${f.ratePer100.toFixed(2)}${change}`;
}

export interface StandingsTableProps {
  teams: readonly StandingTeam[];
  marketShares?: RoomMarketShares;
  startingYear: number;
  currentYear: number;
  yearCount: number;
  /** The viewing team's own row, highlighted (data-own) — a team's Market Survey; none for the host. */
  ownTeam?: string;
  /** A last column — the host's hand-off button; none on a team's screen. */
  actionHead?: string;
  renderAction?: (teamName: string) => React.ReactNode;
  /**
   * MARKET COMPETITION — THE HOST'S ALONE (RoomView.marketByYear is host-only;
   * a team's Market Survey passes nothing and shows no such columns). Two
   * columns for the row's year: the exposure the market moved (in less out, of
   * the book at the start of the year) and the book risk the year played at.
   */
  market?: Record<string, StoredMarketYear>;
}

export default function StandingsTable({
  teams, marketShares, startingYear, currentYear, yearCount, ownTeam, actionHead, renderAction, market,
}: StandingsTableProps) {
  const [view, setView] = useState<LineView>('pool');

  // Only the lines SOMEBODY writes are worth offering: a room where nobody took
  // Property has no Property column to compare.
  const linesInPlay = LINE_ORDER.filter(l => teams.some(t => t.lines.includes(l)));
  const effectiveView: LineView = view !== 'pool' && !linesInPlay.includes(view) ? 'pool' : view;

  // The latest known year (utils/knownYears): the year just completed — the
  // opening before the first advance, then each year as it is played.
  const reportingYear = Math.min(latestKnownRoomYear({ currentYear, yearCount }), currentYear - 1);

  // ⚠ THE RIPPLE SCORE IS A PLACEHOLDER (utils/rippleScore): each team's rank by
  // the pool's net surplus for the year shown, ties sharing a rank — the pool's
  // rank on every line view. From the standings already posted; nothing else.
  const rippleRanks = rippleScoreRanks(Object.fromEntries(teams.map(t =>
    [t.name, reportingYear < 0 ? undefined : t.resultsByYear?.[String(reportingYear)]?.pool?.endingSurplus])));

  if (teams.length === 0) {
    return (
      <p data-testid="teams-empty" className="rounded-xl border border-slate-200 bg-white px-5 py-8 text-center text-sm text-black">
        No teams have joined yet.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      {/* The same line-view bar the game uses, from the same component. */}
      <TabNav<LineView>
        tabs={[
          { id: 'pool' as LineView, label: 'Pool', icon: LINE_VIEW_ICONS.pool },
          ...linesInPlay.map(l => ({ id: l as LineView, label: LINE_FULL_NAME[l], icon: LINE_VIEW_ICONS[l] })),
        ]}
        activeTab={effectiveView}
        onSelect={setView}
        stickyTop={0}
        zIndex={10}
      />

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
          <p className="text-sm font-medium text-slate-700">
            {effectiveView === 'pool' ? 'Pool' : LINE_FULL_NAME[effectiveView]}
          </p>
          <p data-testid="teams-year" className="text-xs text-black">
            {reportingYear < 0 ? 'No results known yet' : `Results for ${startingYear + reportingYear - 1}`}
          </p>
        </div>

        {/* ⚠ SCROLLS ITS OWN BOX, NOT THE PAGE — up to eleven columns at a
            comfortable width are wider than a phone screen. min-w keeps the
            table at its natural width so narrow screens scroll it
            horizontally instead of forcing the whole page to. */}
        <div className="overflow-x-auto">
        <table className="w-full min-w-[800px] text-sm">
          <thead>
            <tr className="whitespace-nowrap text-left text-xs uppercase tracking-wide text-black">
              <th data-testid="teams-number-head" className="px-5 py-2 font-medium">Team number</th>
              <th className="px-5 py-2 font-medium">Team</th>
              <th className="px-5 py-2 font-medium">Ripple Score</th>
              <th className="px-5 py-2 font-medium">Premium to surplus</th>
              <th className="px-5 py-2 font-medium" title="Per $100 of exposure, with this year's change">Rate</th>
              <th className="px-5 py-2 font-medium" title="This year's admin expense, as a share of premium">Admin expense</th>
              <th data-testid="teams-cr-head" className="px-5 py-2 font-medium" title="The year's own, as on the team's Annual Statement and top bar">
                {reportingYear < 0 ? 'Combined ratio' : `Combined ratio ${startingYear + reportingYear - 1}`}
              </th>
              <th className="px-5 py-2 font-medium" title="Surplus at the year's end">Net surplus</th>
              <th className="px-5 py-2 font-medium" title="Share of the room: exposure on a line, premium on the pool">Market share</th>
              {market && <th data-testid="teams-moved-head" className="px-5 py-2 font-medium" title="Members the market moved in the year: in less out, of the book at the start of the year">Exposure moved</th>}
              {market && <th data-testid="teams-bookrisk-head" className="px-5 py-2 font-medium" title="The book risk factor the year played at: it multiplies the team's losses">Book risk</th>}
              {renderAction && <th className="px-5 py-2 text-right font-medium">{actionHead}</th>}
            </tr>
          </thead>
          <tbody data-testid="teams-table">
            {teams.map(t => {
              const state = rowState(t, effectiveView, reportingYear);
              return (
                <tr key={t.name} data-testid={`row-${t.name}`} data-own={t.name === ownTeam ? 'true' : undefined}
                  className={`border-t border-slate-50 ${t.name === ownTeam ? 'bg-blue-50 font-semibold' : ''}`}>
                  {/* ⚠ THE NAME ALONE. The team's lines used to follow it in a second
                      span with no space between them in the text, so a team named
                      "T" read "TWC+GL+Property"; the line view shows the lines. */}
                  {/* The team's number in the room (contract teamNumbers), before its name. */}
                  <td data-testid={`number-${t.name}`} className="whitespace-nowrap px-5 py-2.5 text-black">Team {t.teamNumber}</td>
                  <td data-testid={`name-${t.name}`} className="px-5 py-2.5 text-slate-700">{t.name}</td>
                  {state.kind === 'absent' && (
                    // ⚠ ONE CELL, IN WORDS. Nothing here can be read as a
                    // number, which is the requirement.
                    <td colSpan={6} data-testid={`absent-${t.name}`} className="px-5 py-2.5 text-xs italic text-black">
                      does not write {effectiveView === 'pool' ? '' : effectiveView}
                    </td>
                  )}

                  {state.kind === 'pending' && (
                    <td colSpan={6} data-testid={`pending-${t.name}`} className="px-5 py-2.5 text-xs text-amber-600">
                      {reportingYear < 0 ? 'no results known yet' : `${startingYear + reportingYear - 1} not reported yet`}
                    </td>
                  )}

                  {state.kind === 'reported' && (
                    <>
                      {/* The placeholder Ripple Score: the rank alone, an ordinal, no figure beside it. */}
                      <td data-testid={`ripple-${t.name}`} data-rank={rippleRanks[t.name]} className="px-5 py-2.5 font-mono text-slate-700">
                        {rippleRanks[t.name] !== undefined ? ordinal(rippleRanks[t.name]) : <span className="text-black">—</span>}
                      </td>
                      <td data-testid={`pts-${t.name}`} className="px-5 py-2.5 font-mono text-slate-700">
                        {state.figures.premiumToSurplus !== undefined ? state.figures.premiumToSurplus.toFixed(2) : <span className="text-black">—</span>}
                      </td>
                      <td data-testid={`rate-${t.name}`} className="px-5 py-2.5 font-mono text-slate-700">
                        {effectiveView !== 'pool'
                          ? (rateText(state.figures) ?? <span className="text-black">—</span>)
                          // THE POOL: each line's rate, since the lines' units differ.
                          : t.lines.length === 0 ? <span className="text-black">—</span>
                          : t.lines.map(l => (
                            <span key={l} className="block whitespace-nowrap text-xs">
                              {l} {rateText(state.pool?.[l]) ?? <span className="text-black">—</span>}
                            </span>
                          ))}
                      </td>
                      <td data-testid={`admin-${t.name}`} className="px-5 py-2.5 font-mono text-slate-700">
                        {state.figures.adminExpenseRatio !== undefined ? formatPct(state.figures.adminExpenseRatio) : <span className="text-black">—</span>}
                      </td>
                      <td data-testid={`cr-${t.name}`}
                        className={`px-5 py-2.5 font-mono ${state.figures.yearCombinedRatio !== undefined ? colorForCombinedRatio(state.figures.yearCombinedRatio) : 'text-black'}`}>
                        {state.figures.yearCombinedRatio !== undefined ? formatPct(state.figures.yearCombinedRatio) : '—'}
                      </td>
                      <td data-testid={`surplus-${t.name}`} data-value={state.figures.endingSurplus} className={`px-5 py-2.5 font-mono ${colorForSurplus(state.figures.endingSurplus)}`}>
                        {formatCurrency(state.figures.endingSurplus, true)}
                      </td>
                    </>
                  )}

                  {/* THE ROOM'S SET FOR THE LATEST KNOWN YEAR — the row's own year
                      (shownShares). Worked out once a year, when the last team
                      that locked in has posted; while a locked team has not, the
                      newest complete year before it. On a line, the team's
                      exposure over the room's on the line; on the pool, its
                      premium over the room's. */}
                  <td data-testid={`share-${t.name}`} className="px-5 py-2.5 font-mono text-sky-700">
                    {(() => {
                      const share = marketShares?.byTeam[t.name];
                      const v = share === undefined ? undefined
                        : effectiveView === 'pool' ? share.pool : share.byLine[effectiveView];
                      if (v === undefined) return <span className="text-black">—</span>;
                      // The heading names the results' year; a share worked out for an
                      // earlier one (a locked team not yet posted) says which.
                      const sy = marketShares!.year;
                      return sy === reportingYear ? formatPct(v)
                        : <>{formatPct(v)} <span className="text-[10px] text-black">({startingYear + sy - 1})</span></>;
                    })()}
                  </td>
                  {market && (() => {
                    const step = reportingYear < 1 ? undefined : market[String(reportingYear)];
                    const lines = effectiveView === 'pool' ? t.lines : [effectiveView];
                    const r = step?.result[t.name];
                    const flag = step?.missing.includes(t.name) ? 'not in the market (never locked)'
                      : step?.inputs[t.name]?.stale ? `counted at its ${startingYear + step.inputs[t.name]!.fromYear - 1} lock` : null;
                    const moved = (l: CoverageLine) => {
                      const x = r?.[l];
                      if (!x) return undefined;
                      const before = x.bookAfter + x.outExposure - x.inGood - x.inOutside - x.inDropped;
                      return before > 0 ? (x.inGood + x.inOutside + x.inDropped - x.outExposure) / before : 0;
                    };
                    const signed = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)}%`;
                    const each = (f: (l: CoverageLine) => string | undefined) => lines.length === 1
                      ? (f(lines[0]) ?? <span className="text-black">—</span>)
                      : lines.map(l => <span key={l} className="block whitespace-nowrap text-xs">{l} {f(l) ?? <span className="text-black">—</span>}</span>);
                    return (
                      <>
                        <td data-testid={`moved-${t.name}`} className="px-5 py-2.5 font-mono text-slate-700">
                          {each(l => { const v = moved(l); return v === undefined ? undefined : signed(v); })}
                          {flag && <span data-testid={`market-flag-${t.name}`} className="block text-[10px] font-sans text-amber-700">{flag}</span>}
                        </td>
                        <td data-testid={`bookrisk-${t.name}`} className="px-5 py-2.5 font-mono text-slate-700">
                          {each(l => r?.[l]?.bookRisk.toFixed(3))}
                        </td>
                      </>
                    );
                  })()}
                  {renderAction && <td className="px-5 py-2.5 text-right">{renderAction(t.name)}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>

        <p className="border-t border-slate-100 px-5 py-2.5 text-[11px] text-black">
          {effectiveView === 'pool'
            ? 'Pooled figures. Teams writing different lines are not directly comparable here — pick a line above.'
            : `Every figure is ${effectiveView}, so the column compares like with like.`}
          {' '}Ripple Score is for now each team&rsquo;s rank by the pool&rsquo;s net surplus; the full score is still being designed.
        </p>
      </div>

    </div>
  );
}
