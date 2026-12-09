// ============================================================================
// THE CHARTS TAB — three lines over time, one line per team.
//
// ⚠ IT EXISTS BECAUSE THE TEAMS TAB CANNOT ANSWER "WHEN". That table is one
// year wide by design: five figures for the last completed year, scanned for who
// is in trouble now. A host also wants the shape — who has been sliding since
// year 2, whose surplus recovered, whether everybody's losses moved together
// (a shock) or one team's did (a decision). That is a line over years, and no
// arrangement of a one-year table gives it.
//
// ⚠ AND IT IS THE REASON THE ROOM NOW KEEPS EVERY YEAR. Results were ONE SLOT
// per team, overwritten on every post — the same defect the decision history
// fixed, in a different field. A table of the newest year was happy with it; a
// line over time cannot be drawn from it at all. The history came first in this
// commit, and these charts read TeamView.resultsByYear directly.
//
// ⚠ THE THREE STATES ARE THE TEAMS TAB'S THREE STATES, DRAWN INSTEAD OF WRITTEN,
// AND A CHART MAKES THE DISTINCTION MATTER MORE RATHER THAN LESS:
//
//   ABSENT   the team does not write this line. NO LINE AT ALL, and the team is
//            named in the legend as not writing it. A line at zero would read as
//            a team with no surplus rather than a team that is not in this line.
//   PENDING  the team writes the line and has not posted the year. The line
//            STOPS at the last year it did post; it does not travel to zero,
//            because a line to zero reads as a collapse. A year missing in the
//            MIDDLE breaks the line rather than being bridged — a bridge would
//            draw a value nobody played.
//   REPORTED a point, joined to its neighbours.
//
// ⚠ LOSSES ARE TWO CHARTS, BECAUSE ONE OF THEM CANNOT SHOW WHAT HAPPENS TO A
// LOSS. netUltimateLoss is the accident year AS BOOKED — measured, it is bit-for
// -bit the reserve ledger's opening column — and under forward booking a year is
// booked far below the register it will develop into. Plotting only that draws a
// line of FIRST ESTIMATES: on a ten-year WC game every one of those points was
// later restated upwards, by 1.2x at age 2 and 1.85x by age 12, and none of that
// appeared anywhere on the chart.
//
//   AS BOOKED     each accident year at the estimate it was posted with. Frozen.
//                 What the team knew at the time, and what it priced off.
//   AS DEVELOPED  the same accident years at the CURRENT valuation. Every point
//                 moves each year as the prior years develop, which is forward
//                 booking made visible.
//
// ⚠ AND THEY SHARE ONE y-DOMAIN, WHICH IS NOT A DETAIL. Two charts of the same
// quantity, each scaled to its own box, look alike — the reader sees two similar
// shapes rather than one sitting far above the other. The comparison IS the
// height difference, so the domain is computed across both.
//
// ⚠ THE X-AXIS IS FIXED AT SETUP AND STARTS AT YEAR 0. A five-year game draws 0
// through 5 from the moment the room exists, whatever has been played. Two
// things follow, and both were wrong while the axis grew with the game: the
// lines stopped rescaling on every advance (a team's surplus used to move on
// screen because ANOTHER team's year had landed), and how much game is left
// became visible instead of implied.
//
// ⚠ YEAR 0 IS THE OPENING POSITION, AND IT IS A REAL ENGINE YEAR RATHER THAN A
// ZERO. The pre-game runs through processYear and numbers its last year 0 —
// which is why an opening surplus, an opening roster and an opening reserve
// exist at all — so all three charts have a genuine value there, losses
// included. It is POSTED like any other year (see useSessionGame): the host
// holds a seed and never runs the engine, and each team's opening differs
// anyway, because it is the sum over the lines that team chose.
//
// ⚠ COLOUR FOLLOWS THE TEAM, NOT ITS POSITION IN THE CHART. The hue is taken by
// the team's index in the room's team list, so switching the line view — which
// changes WHICH teams have a line — never repaints the survivors. A host who has
// learned that Cedar Valley is the orange one keeps that on every view.
//
// ⚠ IDENTITY IS NEVER COLOUR ALONE. The palette is validated for colour-vision
// deficiency (scripts/validate_palette.js in the dataviz skill, ALL CHECKS PASS
// on the light surface), and three of its hues still carry a contrast warning
// against white, which obliges visible labels rather than a shrug. So: a legend
// always, and the series named at its own right-hand end whenever four or fewer
// are drawn.
// ============================================================================

import { useLayoutEffect, useRef, useState } from 'react';
import { latestKnownRoomYear } from '../../utils/knownYears';
import { BarChart3, Layers, HardHat, Scale, Building2, Maximize2, X } from 'lucide-react';
import TabNav from '../../components/TabNav';
import { LINE_FULL_NAME } from '../../utils/lineDisplay';
import { formatCurrency, formatMillions } from '../../utils/formatters';
import type { CoverageLine, LineView } from '../../types/simulation';
import { teamLabel, type RoomView, type TeamYearFigures, type TeamView } from '../index';
import type { StoredMarketYear } from '../contract';
import { drawableShocks } from '../shockDraw';

// ⚠ THE HOST'S OWN SHORTER LABEL, NOT THE PLAYER-FACING eventName — same
// source GameRulesFields' schedule picker reads a shock's name from.
const SCHEDULABLE_SHOCKS = drawableShocks();

const LINE_ORDER: CoverageLine[] = ['WC', 'GL', 'Property'];

const LINE_VIEW_ICONS: Record<LineView, React.ReactNode> = {
  pool: <Layers size={14} />,
  WC: <HardHat size={14} />,
  GL: <Scale size={14} />,
  Property: <Building2 size={14} />,
};

/**
 * ⚠ VALIDATED, NOT CHOSEN BY EYE — TWENTY SLOTS, ASSIGNED IN ORDER, NEVER
 * CYCLED. The first eight are the dataviz skill's categorical theme on a
 * light surface (unchanged from before); slots 9-20 were generated by a
 * greedy farthest-point search over the OKLCH hue circle (two lightness/
 * chroma bands) and re-run against the skill's `validate_palette.js` the same
 * way the first eight were. The sequence-ADJACENT pairs (how a line chart and
 * this room's own `charts-legend` actually use the order — the validator's
 * "lines" category) clear the real gates with the same margin the original
 * eight ship at: worst adjacent CVD ΔE 9.1 (>= the 8.0 target), worst
 * adjacent normal-vision ΔE 19.6 (>= the 15.0 hard floor).
 *
 * ⚠ WHAT THIS DOES NOT CLAIM: twenty mutually distinct hues at that same
 * strength. Checked across ALL 190 pairs (not just adjacent), a few —
 * dominated by one pair already inside the original eight (#eb6834↔#008300,
 * ΔE 3.2 under protanopia — pre-existing, not introduced here) — fall well
 * short. That is a real limit of how much the OKLCH lightness band and
 * chroma floor can hold, not an oversight; twenty FULLY separable categorical
 * hues do not fit in it. This is safe to ship anyway because color is never
 * the only identity channel here: every line carries its own always-on
 * direct name label (LineChart's `labels`, unconditional below — there is no
 * team-count cap) and the `charts-legend` bar's team names, so two visually
 * similar teams are still told apart by what they're named, not by which hue
 * is which.
 */
const TEAM_COLORS = [
  '#2a78d6', '#eb6834', '#1baf7a', '#eda100',
  '#e87ba4', '#008300', '#4a3aa7', '#e34948',
  '#7daeff', '#9b5295', '#80c271', '#dc8fd5',
  '#af4c60', '#0079b5', '#f3899b', '#b14f42',
  '#25c0e6', '#ea9952', '#a84e7c', '#eb8ab9',
];

// ---------------------------------------------------------------- the metrics

/**
 * ⚠ THE CHARTS COMPUTE NOTHING; THEY PLOT WHAT THE TEAMS PUBLISHED. Three of the
 * four read a RESULT_METRICS key off the posted figures. The fourth —
 * losses AS DEVELOPED — reads the posted developed column, which is deliberately
 * NOT a metric key: see DevelopedUltimates in the contract for why forcing it
 * into that list would be a worse mistake than leaving it out of it.
 *
 * ⚠ AND THE TWO LOSS CHARTS ARE ONE READING, WHICH IS WHY THEY SHARE A SCALE.
 * As booked is the accident year frozen at what it was thought to cost when it
 * happened; as developed is the same years at today's valuation. Given separate
 * y-domains the two would look alike — both rescale to fill their own box — and
 * the growth, which is the entire point, would be invisible. `scaleGroup` puts
 * them on one domain computed over both.
 */
interface Metric {
  id: string;
  title: string;
  note: string;
  /** Where the value comes from: a year's own figures, or the developed column. */
  source: 'figures' | 'developed' | 'market';
  pick: (f: TeamYearFigures) => number;
  format: (v: number) => string;
  /** Money quantities anchor at zero; a member count does not. */
  anchorZero: boolean;
  /** Surplus is the one that can go negative, and the sign is the whole story. */
  zeroRule: boolean;
  /** Charts sharing a group share one y-domain, computed across all of them. */
  scaleGroup?: string;
  /** A line under the title, when the chart needs a sentence rather than a label. */
  subtitle?: string;
  /**
   * ⚠ THE LOSS CHARTS' x IS THE ACCIDENT YEAR, NOT THE GAME YEAR, and saying so
   * matters most on the developed chart: its points are all valued NOW, so
   * reading its x as "when" would suggest a year-by-year history of one figure.
   */
  xLabel?: string;
}

const METRICS: Metric[] = [
  {
    id: 'surplus',
    title: 'Ending surplus',
    note: 'RESULT_METRICS · endingSurplus',
    source: 'figures',
    pick: f => f.endingSurplus,
    format: v => formatCurrency(v, true),
    anchorZero: true,
    zeroRule: true,
  },
  {
    id: 'exposure',
    title: 'Active exposure',
    note: 'RESULT_METRICS · activeExposure',
    source: 'figures',
    pick: f => f.activeExposure,
    // Payroll in $M, as the metric stores it.
    format: v => formatMillions(v, 1),
    // ⚠ NOT ANCHORED AT ZERO, DELIBERATELY. Every pool carries a large standing
    // exposure, so a zero-anchored axis would squash the churn that is the only thing this
    // chart is for. The axis is labelled, and no member count is near zero.
    anchorZero: false,
    zeroRule: false,
  },
  {
    id: 'losses',
    title: 'Losses — as booked',
    note: 'RESULT_METRICS · netUltimateLoss',
    subtitle: 'What each accident year was estimated at when it was played. Frozen; never revised.',
    xLabel: 'accident year',
    source: 'figures',
    pick: f => f.netUltimateLoss,
    format: v => formatCurrency(v, true),
    anchorZero: true,
    zeroRule: false,
    scaleGroup: 'loss',
  },
  {
    // ⚠ THE ONE CHART WHOSE OLD POINTS MOVE. Every other line here is a record
    // of what was posted; this one is re-reported in full every year, so year
    // 3's point in year 8 is what year 3 is NOW thought to cost. That is forward
    // booking made visible: claims are booked at an initial estimate well below
    // the drawn register and develop up towards it, so a chart of first
    // estimates alone shows none of it.
    id: 'developed',
    title: 'Losses — as developed',
    // ⚠ THE TEAM'S ANNUAL STATEMENT'S FIGURE: net Ultimates by program year,
    // loss + LAE, as currently valued (see DevelopedUltimates). The as-booked
    // chart beside it is the year at its own close, excl. LAE.
    note: 'Annual Statement · Net Ultimates by program year (NOT a RESULT_METRICS key)',
    subtitle: 'The same accident years at their CURRENT valuation, loss + LAE, as the Annual Statement shows them. Every point moves as prior years develop.',
    xLabel: 'accident year',
    source: 'developed',
    pick: f => f.netUltimateLoss,   // unused on this source; the column is read directly
    format: v => formatCurrency(v, true),
    anchorZero: true,
    zeroRule: false,
    scaleGroup: 'loss',
  },
];

/**
 * MARKET COMPETITION — THE HOST'S BOOK RISK LINE (RoomView.marketByYear, host
 * only). The factor each year played at: it multiplies the team's losses. Not a
 * posted figure — the server's own market step. On the pool view, the lines'
 * factors weighted by their books after the moves. Shown only in a room with the
 * market on.
 */
const BOOK_RISK_METRIC: Metric = {
  id: 'bookRisk',
  title: 'Book risk',
  note: 'market step · bookRisk',
  subtitle: 'How risky each book is against an average one (1.00), after members moved. It multiplies the year\'s losses and fades halfway back each year.',
  source: 'market',
  pick: () => 1,   // unused on this source
  format: v => v.toFixed(3),
  anchorZero: false,
  zeroRule: false,
};

// ---------------------------------------------------------------- series

type TeamState =
  | { kind: 'absent' }
  | { kind: 'silent' }                               // writes the line, has posted nothing
  | { kind: 'drawn'; years: number[] };              // the years it has posted

interface TeamSeries {
  team: TeamView;
  color: string;
  state: TeamState;
  /** Year -> that year's figures, on the current view. Empty unless 'drawn'. */
  byYear: Map<number, TeamYearFigures>;
  /**
   * ⚠ ONE COLUMN, FROM THE NEWEST POST THAT HAS ONE — not a year-by-year read.
   * Every post restates every accident year, so the newest post IS the current
   * valuation of all of them; taking each year's own post instead would rebuild
   * the frozen series and draw the as-booked chart twice.
   */
  developed: Map<number, number>;
  /** MARKET COMPETITION: year -> the book risk the year played at. Empty with the market off. */
  market: Map<number, number>;
}

/**
 * ⚠ ABSENCE IS DECIDED BEFORE SILENCE, the same order the Teams tab uses. A team
 * that does not write GL is not "late on GL" and never will be.
 */
// `lastShown` is the newest year results may show — the latest known year
// (utils/knownYears: the year just completed, the room's current year less one;
// every year once the event is over). Nothing later is posted, and the developed
// column is the one posted AT that year: every post is kept, never rewritten.
function seriesFor(
  team: TeamView, color: string, view: LineView, years: number[], lastShown: number,
  marketByYear?: Record<string, StoredMarketYear>,
): TeamSeries {
  if (view !== 'pool' && !team.lines.includes(view)) {
    return { team, color, state: { kind: 'absent' }, byYear: new Map(), developed: new Map(), market: new Map() };
  }
  const market = new Map<number, number>();
  for (const y of years) {
    if (y < 1 || y > lastShown) continue;
    const r = marketByYear?.[String(y)]?.result[team.name];
    if (!r) continue;
    const lines = (view === 'pool' ? team.lines : [view]).filter(l => r[l]);
    const w = lines.reduce((t, l) => t + r[l]!.bookAfter, 0);
    if (lines.length > 0 && w > 0) market.set(y, lines.reduce((t, l) => t + r[l]!.bookRisk * r[l]!.bookAfter, 0) / w);
  }
  const byYear = new Map<number, TeamYearFigures>();
  for (const y of years) {
    if (y > lastShown) continue;
    const posted = team.resultsByYear?.[String(y)];
    if (!posted) continue;
    const figures = view === 'pool' ? posted.pool : posted.byLine[view];
    if (figures) byYear.set(y, figures);
  }

  // The newest post carrying a developed column wins; a post written before the
  // column existed has none, which is absence rather than an empty valuation.
  const developed = new Map<number, number>();
  for (let i = years.length - 1; i >= 0; i--) {
    if (years[i] > lastShown) continue;
    const posted = team.resultsByYear?.[String(years[i])];
    const column = view === 'pool' ? posted?.developed?.pool : posted?.developed?.byLine[view];
    if (!column) continue;
    for (const [ay, v] of Object.entries(column)) {
      const n = Number(ay);
      if (Number.isFinite(n) && Number.isFinite(v)) developed.set(n, v);
    }
    break;
  }

  const drawn = [...byYear.keys()].sort((a, b) => a - b);
  return {
    team,
    color,
    state: drawn.length === 0 ? { kind: 'silent' } : { kind: 'drawn', years: drawn },
    byYear,
    developed,
    market,
  };
}

// ---------------------------------------------------------------- scales

/**
 * A domain on 1/2/5 steps, so the axis labels are numbers a person would say.
 *
 * ⚠ ANCHORED CHARTS ROUND OUTWARD; AN UNANCHORED ONE STOPS EXACTLY AT THE
 * DATA. Anchoring is about the zero line being a round number to sit on, not
 * about hugging the series — so surplus and the loss charts keep expanding
 * lo/hi to the nearest nice step, unchanged. A chart with no zero line to
 * defend (today, Active exposure) has nothing a round number buys it: its
 * axis should start at the series' own lowest value and end at its highest,
 * full stop, so the drawn range is exactly the range of what is plotted.
 * Intermediate gridlines still land on nice numbers for readability; lo/hi
 * are always included as ticks too; even when that is not a round number,
 * because they are the one thing the axis is now making a claim about.
 */
function niceScale(min: number, max: number, anchorZero: boolean): { lo: number; hi: number; ticks: number[] } {
  let lo = anchorZero ? Math.min(0, min) : min;
  let hi = anchorZero ? Math.max(0, max) : max;
  // ⚠ A SERIES THAT NEVER MOVES IS CENTRED, NOT FLOORED. Every pool holds a
  // similar member count, so the members chart is often flat; growing the domain
  // upwards only would print the line along the bottom rule, which reads as a
  // number near the axis minimum rather than as a number that did not change.
  if (hi === lo) {
    const pad = Math.abs(lo || 1) * 0.1 + 1;
    lo -= pad;
    hi += pad;
  }
  const raw = (hi - lo) / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) ?? 10 * mag;

  if (!anchorZero) {
    const ticks: number[] = [Number(lo.toFixed(6))];
    for (let v = Math.ceil(lo / step) * step; v < hi - step / 1e6; v += step) {
      if (v > lo) ticks.push(Number(v.toFixed(6)));
    }
    ticks.push(Number(hi.toFixed(6)));
    return { lo, hi, ticks };
  }

  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toFixed(6)));
  return { lo, hi, ticks };
}

// ---------------------------------------------------------------- one chart

// ⚠ MEASURED, NOT A FIXED "DESIGN WIDTH" — this used to be a constant 760,
// stretched to fit by CSS (`className="w-full"` over a fixed viewBox). That
// scales every fontSize in lockstep with the container: fine on desktop,
// illegible on a phone (a 10-unit label at a 340px-wide container is under
// 5 real CSS px). Each LineChart instead measures its own rendered width
// (ResizeObserver) and sets its viewBox to MATCH it 1:1, so a `fontSize={10}`
// text node is always a real 10px, on any device — only the PLOT reflows.
const DEFAULT_W = 760, H = 240;
// ⚠ right: 160 (was 118) — the end labels carry the team number now, "Team 1
// Bob's Pool". bottom: 50 (was 38) — room for a shock event's name under the
// year it fired, below the year number row. Below NARROW_WIDTH there is no
// room left of a readable team name once the plot itself means anything, so
// the inline end labels are dropped rather than shrunk (NARROW_RIGHT) — the
// shared `charts-legend` bar above every chart on this tab already names
// every team, so losing the inline copy loses no identity.
const NARROW_WIDTH = 480;
const M_BASE = { top: 14, bottom: 50, left: 74 };
const WIDE_RIGHT = 160, NARROW_RIGHT = 16;

/**
 * What a chart plots for one team: a year (or ACCIDENT year) to a value. Drawn
 * from the year's own figures, or from the developed column, per the metric.
 */
function pointsOf(metric: Metric, s: TeamSeries): Map<number, number> {
  if (metric.source === 'developed') return s.developed;
  if (metric.source === 'market') return s.market;
  const out = new Map<number, number>();
  for (const [yr, f] of s.byYear) out.set(yr, metric.pick(f));
  return out;
}

interface ChartProps {
  metric: Metric;
  series: TeamSeries[];
  years: number[];
  /** Imposed when this chart shares a scale with another; otherwise its own. */
  domain?: { lo: number; hi: number; ticks: number[] };
  /** A scheduled shock's host-facing name(s), by the year it fired. Years with no entry show none. */
  shockLabelByYear: Map<number, string>;
}

function LineChart({ metric, series, years, domain, shockLabelByYear }: ChartProps) {
  const [hoverYear, setHoverYear] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(DEFAULT_W);
  // `useLayoutEffect`, not `useEffect`: it measures before the browser
  // paints, so the very first render already draws at the real width rather
  // than flashing the DEFAULT_W guess for one frame.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width || DEFAULT_W);
    const ro = new ResizeObserver(entries => {
      const w = entries[0]?.contentRect.width;
      if (w) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const narrow = width < NARROW_WIDTH;
  const M = { ...M_BASE, right: narrow ? NARROW_RIGHT : WIDE_RIGHT };
  const PLOT_W = width - M.left - M.right;
  const PLOT_H = H - M.top - M.bottom;

  const drawn = series
    .filter(s => s.state.kind === 'drawn')
    .map(s => ({ s, points: pointsOf(metric, s) }))
    .filter(d => d.points.size > 0);
  const values = drawn.flatMap(d => [...d.points.values()]);

  if (values.length === 0) {
    return (
      <figure className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <figcaption className="text-sm font-medium text-slate-700">{metric.title}</figcaption>
        <p data-testid={`chart-empty-${metric.id}`} className="py-10 text-center text-sm text-black">
          Nothing reported on this view yet.
        </p>
      </figure>
    );
  }

  const { lo, hi, ticks } = domain ?? niceScale(Math.min(...values), Math.max(...values), metric.anchorZero);
  const x = (year: number) =>
    M.left + (years.length === 1 ? PLOT_W / 2 : ((year - years[0]) / (years[years.length - 1] - years[0])) * PLOT_W);
  const y = (v: number) => M.top + PLOT_H - ((v - lo) / (hi - lo)) * PLOT_H;
  // ⚠ THINNED BY AVAILABLE WIDTH, NOT A FIXED STEP — at ~24px per label a
  // long game's year numbers stop overlapping on any width, narrow phones
  // included, without ever hiding the final year.
  const yearLabelEvery = Math.max(1, Math.ceil(years.length / Math.max(1, Math.floor(PLOT_W / 24))));
  const showYearLabel = (yr: number) => yr % yearLabelEvery === 0 || yr === years[years.length - 1];

  // ⚠ CONSECUTIVE RUNS, NOT ONE POLYLINE. A year missing in the middle ends the
  // run and starts a new one, so the gap stays a gap. Bridging it would draw a
  // straight line through a year the team never posted, which is a value.
  const runsOf = (points: Map<number, number>): number[][] => {
    const runs: number[][] = [];
    let run: number[] = [];
    for (const yr of years) {
      if (points.has(yr)) run.push(yr);
      else if (run.length) { runs.push(run); run = []; }
    }
    if (run.length) runs.push(run);
    return runs;
  };

  // ⚠ TWO TEAMS ENDING ON THE SAME NUMBER IS THE NORMAL CASE, NOT THE EDGE ONE —
  // teams that made similar decisions finish close together, which is exactly
  // when the host wants to read both names. Labels are nudged apart down the
  // right-hand margin, keeping their order, so a tie prints twice rather than
  // once on top of itself.
  const GAP = 13;
  const labels = drawn
    .map(({ s, points }) => {
      const last = [...points.keys()].sort((a, b) => a - b).slice(-1)[0];
      return { name: teamLabel(s.team), color: s.color, anchor: y(points.get(last)!) };
    })
    .sort((a, b) => a.anchor - b.anchor)
    .map(l => ({ ...l, at: l.anchor }));
  for (let i = 1; i < labels.length; i++) {
    if (labels[i].at - labels[i - 1].at < GAP) labels[i].at = labels[i - 1].at + GAP;
  }
  const overflow = labels.length ? labels[labels.length - 1].at - (M.top + PLOT_H) : 0;
  if (overflow > 0) for (const l of labels) l.at -= overflow;

  function nearestYear(box: DOMRect, clientX: number): number {
    const vx = ((clientX - box.left) / box.width) * width;
    let best = years[0], bestD = Infinity;
    for (const yr of years) {
      const d = Math.abs(x(yr) - vx);
      if (d < bestD) { bestD = d; best = yr; }
    }
    return best;
  }

  const hoverRows = hoverYear === null
    ? []
    : drawn
        .filter(d => d.points.has(hoverYear))
        .map(d => ({ name: teamLabel(d.s.team), color: d.s.color, value: d.points.get(hoverYear)! }));

  return (
    <figure className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <figcaption>
        {/* Title and provenance on one line; the sentence gets its own, so a
            long one cannot wrap around the note and interleave with it. */}
        <span className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
          <span className="text-sm font-medium text-slate-700">{metric.title}</span>
          <span className="shrink-0 font-mono text-[11px] text-black">{metric.note}</span>
        </span>
        {metric.subtitle && (
          <span className="mt-0.5 block text-[11px] text-black">{metric.subtitle}</span>
        )}
      </figcaption>

      <div ref={containerRef} className="relative mt-2">
        <svg
          viewBox={`0 0 ${width} ${H}`}
          className="w-full touch-none"
          role="img"
          aria-label={`${metric.title} by ${metric.xLabel ?? 'year'}, one line per team`}
          data-testid={`chart-${metric.id}`}
          // ⚠ POINTER EVENTS, NOT A SEPARATE MOUSE/TOUCH PAIR — one event
          // stream covers mouse hover, a finger, and a pen alike, rather than
          // wiring touch as a bolt-on. `touch-none` above stops a drag here
          // being read as a page scroll, so a finger can trace the line the
          // way a mouse does. ⚠ pointerleave ONLY CLEARS FOR A MOUSE — a tap
          // is press-then-release in one gesture, so clearing when a touch
          // pointer leaves (its equivalent of lifting the finger) would hide
          // the tooltip before it could ever be read; it stays showing the
          // last-touched year, the same "sticky" convention touch charts use,
          // until another tap moves it or a real mouse arrives and leaves.
          onPointerDown={e => setHoverYear(nearestYear(e.currentTarget.getBoundingClientRect(), e.clientX))}
          onPointerMove={e => setHoverYear(nearestYear(e.currentTarget.getBoundingClientRect(), e.clientX))}
          onPointerLeave={e => { if (e.pointerType === 'mouse') setHoverYear(null); }}
        >
          {/* Recessive grid: the data is the ink, the frame is not. */}
          {ticks.map(t => (
            <g key={t}>
              <line x1={M.left} x2={M.left + PLOT_W} y1={y(t)} y2={y(t)} stroke="#f1f5f9" strokeWidth={1} />
              <text x={M.left - 8} y={y(t) + 3.5} textAnchor="end" className="fill-slate-400" fontSize={10}>
                {metric.format(t)}
              </text>
            </g>
          ))}

          {metric.zeroRule && lo < 0 && hi > 0 && (
            // Surplus crossing zero is a different fact from surplus falling, and
            // the axis should say so without a colour.
            <line x1={M.left} x2={M.left + PLOT_W} y1={y(0)} y2={y(0)} stroke="#cbd5e1" strokeWidth={1} strokeDasharray="3 3" />
          )}

          <line x1={M.left} x2={M.left + PLOT_W} y1={M.top + PLOT_H} y2={M.top + PLOT_H} stroke="#e2e8f0" strokeWidth={1} />
          {years.filter(showYearLabel).map(yr => (
            <text key={yr} x={x(yr)} y={H - 34} textAnchor="middle" className="fill-slate-400" fontSize={10}>
              {yr}
            </text>
          ))}
          {years.map(yr => {
            const shockLabel = shockLabelByYear.get(yr);
            if (!shockLabel) return null;
            // ⚠ TRUNCATED HARD, WITH THE FULL NAME IN A NATIVE <title> HOVER —
            // a tick's own width is a fraction of the chart, nowhere near the
            // legend's 160px margin the team labels get.
            const shown = shockLabel.length > 14 ? shockLabel.slice(0, 13) + '…' : shockLabel;
            return (
              <text key={yr} x={x(yr)} y={H - 20} textAnchor="middle" className="fill-amber-600" fontSize={8}>
                <title>{shockLabel}</title>
                {shown}
              </text>
            );
          })}
          <text x={M.left + PLOT_W / 2} y={H - 6} textAnchor="middle" className="fill-slate-300" fontSize={10}>
            {metric.xLabel ?? 'year'}
          </text>

          {hoverYear !== null && hoverRows.length > 0 && (
            <line x1={x(hoverYear)} x2={x(hoverYear)} y1={M.top} y2={M.top + PLOT_H} stroke="#cbd5e1" strokeWidth={1} />
          )}

          {drawn.map(({ s, points }) => (
            <g key={s.team.name}>
              {runsOf(points).map((run, i) => (
                <polyline
                  key={i}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={run.map(yr => `${x(yr)},${y(points.get(yr)!)}`).join(' ')}
                />
              ))}
              {[...points.keys()].map(yr => (
                <circle
                  key={yr}
                  cx={x(yr)}
                  cy={y(points.get(yr)!)}
                  r={4}
                  fill={s.color}
                />
              ))}
            </g>
          ))}

          {/* ⚠ DROPPED ENTIRELY ON A NARROW SCREEN, NOT SHRUNK — see NARROW_WIDTH
              above. The shared charts-legend bar already names every team. */}
          {!narrow && labels.map(l => (
            <g key={l.name}>
              <circle cx={M.left + PLOT_W + 12} cy={l.at} r={3.5} fill={l.color} />
              {/* ⚠ THE LABEL WEARS INK, NOT THE SERIES COLOUR. The dot beside it
                  carries identity; coloured text is the part that fails against a
                  white surface, and three of these hues carry a contrast warning
                  precisely there. */}
              <text x={M.left + PLOT_W + 21} y={l.at + 3.5} className="fill-slate-600" fontSize={11}>
                {l.name.length > 23 ? l.name.slice(0, 22) + '…' : l.name}
              </text>
            </g>
          ))}
        </svg>

        {hoverYear !== null && hoverRows.length > 0 && (
          <div
            className="pointer-events-none absolute -translate-x-1/2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg"
            style={{ left: `${(x(hoverYear) / width) * 100}%`, top: 0 }}
          >
            <p className="mb-1 font-medium text-slate-500">Year {hoverYear}</p>
            {hoverRows.map(r => (
              <p key={r.name} className="flex items-center gap-1.5 whitespace-nowrap text-slate-700">
                <span className="inline-block h-2 w-2 rounded-full" style={{ background: r.color }} />
                {r.name}
                <span className="ml-auto pl-3 font-mono">{metric.format(r.value)}</span>
              </p>
            ))}
          </div>
        )}
      </div>
    </figure>
  );
}

// ---------------------------------------------------------------- the tab

interface Props {
  room: RoomView;
}

export default function HostChartsTab({ room }: Props) {
  const [view, setView] = useState<LineView>('pool');
  // ⚠ AN ID, NOT THE METRIC OBJECT ITSELF — METRICS is a module-level constant,
  // so holding the id and looking the metric back up keeps this state trivially
  // serialisable and avoids ever holding a stale reference across a re-render.
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const linesInPlay = LINE_ORDER.filter(l => room.teams.some(t => t.lines.includes(l)));
  const effectiveView: LineView = view !== 'pool' && !linesInPlay.includes(view) ? 'pool' : view;

  // ⚠ THE AXIS IS THE GAME, NOT THE PROGRESS. A five-year game draws 0 through
  // 5 from the moment the room is created. An axis that grew a year at a time
  // rescaled every line on every advance — the same team's surplus moved on
  // screen because somebody else's year had landed — and it hid how much game
  // was left. Fixed at setup, a line that stops early leaves VISIBLE empty
  // space, which is the honest rendering of a team that has not reported.
  const years: number[] = [];
  for (let y = 0; y <= room.yearCount; y++) years.push(y);
  // The newest year results show — the latest known year, the year just
  // completed (the opening before the first advance).
  const lastPlayable = Math.min(latestKnownRoomYear(room), room.currentYear - 1);

  if (room.teams.length === 0) {
    return (
      <p data-testid="charts-empty" className="rounded-xl border border-slate-200 bg-white px-5 py-8 text-center text-sm text-black">
        No teams have joined yet.
      </p>
    );
  }

  const series = room.teams.map((t, i) => seriesFor(t, TEAM_COLORS[i % TEAM_COLORS.length], effectiveView, years, lastPlayable, room.marketByYear));
  // A scheduled shock's host-facing name under the x-axis year it fired —
  // ScheduledShockSpec.yearNumber is the SAME year numbering the x-axis
  // already uses (0 = opening, 1..yearCount = played), so no offset here.
  //
  // ⚠ ONLY THROUGH lastPlayable — room.shocks is the WHOLE drawn schedule,
  // future years included (it has to be: every team's client builds its game
  // from this same list). Naming a future year's event on screen would read
  // out a random draw before it happens, the same spoiler a locked year's own
  // results avoid elsewhere (knownYears.ts). A year with no posted results
  // yet shows no label, same as it shows no point on the line.
  const shockLabelByYear = new Map<number, string>();
  for (const s of room.shocks) {
    if (s.yearNumber > lastPlayable) continue;
    const name = SCHEDULABLE_SHOCKS.find(e => e.id === s.shockId)?.name ?? s.shockId;
    const existing = shockLabelByYear.get(s.yearNumber);
    shockLabelByYear.set(s.yearNumber, existing ? `${existing}, ${name}` : name);
  }
  // The book risk line joins the charts in a room with the market on.
  const metrics = (room.market ?? 'off') !== 'off' ? [...METRICS, BOOK_RISK_METRIC] : METRICS;

  // ⚠ ONE DOMAIN ACROSS A SCALE GROUP, COMPUTED BEFORE ANY OF ITS CHARTS DRAWS.
  // The two loss charts are the same quantity at two valuations, so a reader
  // compares them by height. Left to themselves each would fill its own box and
  // the pair would look identical — the as-developed chart would show its own
  // shape rather than its distance from the booked one.
  const sharedDomains: Record<string, { lo: number; hi: number; ticks: number[] }> = {};
  for (const group of new Set(METRICS.map(m => m.scaleGroup).filter((g): g is string => !!g))) {
    const members = METRICS.filter(m => m.scaleGroup === group);
    const values = series
      .filter(s => s.state.kind === 'drawn')
      .flatMap(s => members.flatMap(m => [...pointsOf(m, s).values()]));
    if (values.length === 0) continue;
    sharedDomains[group] = niceScale(Math.min(...values), Math.max(...values), members[0].anchorZero);
  }

  const expandedMetric = metrics.find(m => m.id === expandedId) ?? null;

  return (
    <div className="space-y-4">
      {/* ⚠ ONE FILTER ROW ABOVE ALL THREE CHARTS, not one per chart. The three
          are the same teams on the same years; a view that differed between them
          would be three questions pretending to be one screen. */}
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

      {/* ⚠ THE LEGEND IS ALSO WHERE THE OTHER TWO STATES ARE SAID. A team with no
          line on the chart has a reason, and the reason is not the same reason
          twice: it either does not write this line or has not reported yet. */}
      <div data-testid="charts-legend" className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-slate-200 bg-white px-5 py-3 text-xs">
        {series.map(s => (
          <span key={s.team.name} className="flex items-center gap-1.5">
            {s.state.kind === 'drawn' ? (
              <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: s.color }} />
            ) : (
              <span className="inline-block h-2.5 w-2.5 rounded-full border border-dashed border-slate-300" />
            )}
            <span data-testid={`chart-legend-${s.team.name}`} className={s.state.kind === 'drawn' ? 'text-slate-700' : 'text-black'}>{teamLabel(s.team)}</span>
            {s.state.kind === 'absent' && (
              <span data-testid={`chart-absent-${s.team.name}`} className="italic text-black">
                does not write {effectiveView === 'pool' ? 'any line' : effectiveView}
              </span>
            )}
            {s.state.kind === 'silent' && (
              <span data-testid={`chart-silent-${s.team.name}`} className="text-amber-600">
                nothing reported yet
              </span>
            )}
            {s.state.kind === 'drawn' && s.state.years[s.state.years.length - 1] < lastPlayable && (
              // PENDING, and the line stopping is only half of saying so. "Through
              // year 0" would be a strange way to say a team has played nothing,
              // so the opening-only case says that instead.
              <span data-testid={`chart-pending-${s.team.name}`} className="text-amber-600">
                {s.state.years[s.state.years.length - 1] === 0
                  ? 'opening position only'
                  : `through year ${s.state.years[s.state.years.length - 1]}`}
              </span>
            )}
          </span>
        ))}
      </div>

      {metrics.map(m => (
        <div key={m.id} className="relative">
          <button
            type="button"
            onClick={() => setExpandedId(m.id)}
            data-testid={`chart-expand-${m.id}`}
            aria-label={`Expand ${m.title}`}
            className="absolute right-4 top-4 z-10 rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-50 hover:text-slate-700"
          >
            <Maximize2 size={14} />
          </button>
          <LineChart
            metric={m}
            series={series}
            years={years}
            shockLabelByYear={shockLabelByYear}
            domain={m.scaleGroup ? sharedDomains[m.scaleGroup] : undefined}
          />
        </div>
      ))}

      <p className="flex items-center gap-1.5 px-1 text-[11px] text-black">
        <BarChart3 size={12} />
        {effectiveView === 'pool'
          ? 'Pooled figures. Teams writing different lines are not directly comparable here — pick a line above.'
          : `Every line is ${effectiveView}, so the charts compare like with like.`}
      </p>

      {/* ⚠ THE SAME LineChart, NOT A SECOND RENDERING PATH. A fullscreen view that
          drew its own copy of the SVG could drift from the card version; this
          just gives the identical component a bigger box to lay out in — the
          viewBox scaling in LineChart does the rest. */}
      {expandedMetric && (
        <div
          className="fixed inset-0 z-50 overflow-auto bg-white p-6"
        >
          <button
            type="button"
            onClick={() => setExpandedId(null)}
            data-testid="chart-modal-close"
            aria-label="Close"
            className="absolute right-4 top-4 z-10 rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-50 hover:text-slate-700"
          >
            <X size={18} />
          </button>
          <LineChart
            metric={expandedMetric}
            series={series}
            years={years}
            shockLabelByYear={shockLabelByYear}
            domain={expandedMetric.scaleGroup ? sharedDomains[expandedMetric.scaleGroup] : undefined}
          />
        </div>
      )}
    </div>
  );
}
