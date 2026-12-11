// ============================================================================
// MARKET COMPETITION, THE SESSION SIDE — shared by every transport (localStorage,
// the stub, DynamoDB, the Lambda handler), so the step a room stores is the same
// whichever server ran it.
//
// The server runs one market step per year, when the host advances past the
// year, from what each team sent with its lock (MarketLockInput: the struck
// rate, the book, the three market decisions). It is stored ONCE with the room;
// every team's game reads its own slice when it plays and replays the year
// (client/buildGame.ts), so a rejoin on another device lands in the same place.
// The step itself is utils/market/marketStep.ts.
// ============================================================================

import {
  MARKET_DEFAULT_LEVEL, MARKET_MODEL_DEFAULT, MARKET_NEW_SCALE_CURRENT, MARKET_VERSION_DEFAULT, NEW_MEMBERS_SLIDER, NON_RENEWAL_SLIDER, type MarketLevel,
  type MarketModel, type MarketNewScale, type MarketVersion,
} from '../data/pricingParameters';
import type { CoverageLine, MarketLineInput } from '../types/simulation';
import { DIVIDEND_ASSESSMENT_RANGE } from '../data/pricingParameters';
import { assessmentLimitsFromSummary, type AssessmentLimit } from '../utils/assessmentRules';
import { runMarketStep, type MarketTeamInput, type MarketTeamLineResult } from '../utils/market/marketStep';
import type { MarketLockInput, MarketLockLine, StoredMarketTeamInput, StoredMarketYear } from './contract';

const LEVELS: readonly MarketLevel[] = ['off', 'low', 'medium', 'high'];

/** A stored room's level: absent (a room from before the setting) reads 'off'. */
export const marketLevelOf = (v: unknown): MarketLevel =>
  typeof v === 'string' && (LEVELS as readonly string[]).includes(v) ? (v as MarketLevel) : 'off';

/** A create request's level: absent reads 'off' too (the form always sends one; MARKET_DEFAULT_LEVEL is its default). */
export const requestedMarketLevel = (v: unknown): MarketLevel | null =>
  v === undefined ? 'off' : (LEVELS as readonly string[]).includes(v as string) ? (v as MarketLevel) : null;
export { MARKET_DEFAULT_LEVEL, MARKET_NEW_SCALE_CURRENT };

/** A stored room's market version: only 'new' is ever stored; anything else (an older room) reads 'current'. */
export const marketVersionOf = (v: unknown): MarketVersion => (v === 'new' ? 'new' : 'current');

/**
 * A stored room's New-version level table (pr/market-level-rescale): only 2 is ever stored; anything else — every
 * room created before the rescale — reads 1 and keeps playing the levels it started with.
 */
export const marketScaleOf = (v: unknown): MarketNewScale => (v === 2 ? 2 : 1);

/**
 * A create request's market version (pr/market-new-only): absent reads MARKET_VERSION_DEFAULT ('new'), and 'new' is
 * 'new'; 'current' — no longer offered for new rooms — and anything unknown are refused (null). Rooms created before
 * keep their stored version (marketVersionOf).
 */
export const requestedMarketVersion = (v: unknown): MarketVersion | null =>
  v === undefined ? MARKET_VERSION_DEFAULT : v === 'new' ? 'new' : null;

/** A stored room's market model (pr/residual-market): only 'residual' is ever stored; anything else — every Standard room and every room from before the option — reads 'standard'. */
export const storedMarketModelOf = (v: unknown): MarketModel => (v === 'residual' ? 'residual' : 'standard');

/**
 * A create request's market model: absent reads MARKET_MODEL_DEFAULT ('standard'); 'standard' and 'residual' are
 * themselves, anything else is refused (null). 'residual' with the market Off is refused by the caller.
 */
export const requestedMarketModel = (v: unknown): MarketModel | null =>
  v === undefined ? MARKET_MODEL_DEFAULT : v === 'standard' || v === 'residual' ? v : null;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const finitePositive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * A lock's market input, checked: every played line present, rate and book
 * positive and finite, the two shares clamped to their sliders, the switch a
 * boolean. Null if it is not usable (the submit is refused as INVALID_REQUEST).
 */
export function validMarketLockInput(x: unknown, lines: readonly CoverageLine[]): MarketLockInput | null {
  if (!x || typeof x !== 'object') return null;
  const byLine = (x as { byLine?: unknown }).byLine;
  if (!byLine || typeof byLine !== 'object') return null;
  const out: Partial<Record<CoverageLine, MarketLockLine>> = {};
  for (const line of lines) {
    const v = (byLine as Record<string, unknown>)[line] as Partial<MarketLockLine> | undefined;
    if (!v || !finitePositive(v.rate) || !finitePositive(v.book) || !finite(v.newMembers) || !finite(v.nonRenewal)) return null;
    // THE YEAR'S ASSESSMENT (pr/assessment-rules): both figures or neither; an
    // assessment over the slider's $15M or not positive, or a charge that is not,
    // makes the input unusable. The server-only fields are never taken from a client.
    const hasAssessment = v.assessment !== undefined || v.memberCharge !== undefined;
    if (hasAssessment && (!finitePositive(v.assessment) || v.assessment > DIVIDEND_ASSESSMENT_RANGE.max || !finitePositive(v.memberCharge))) return null;
    out[line] = {
      rate: v.rate, book: v.book,
      newMembers: clamp(v.newMembers, NEW_MEMBERS_SLIDER.min, NEW_MEMBERS_SLIDER.max),
      nonRenewal: clamp(v.nonRenewal, NON_RENEWAL_SLIDER.min, NON_RENEWAL_SLIDER.max),
      ...(hasAssessment ? { assessment: v.assessment, memberCharge: v.memberCharge } : {}),
    };
  }
  return { byLine: out };
}

/**
 * THE YEAR'S ASSESSMENT LIMITS, FOR THE ADVANCE (pr/assessment-rules): each
 * team's, off the summary it posted for the year before (`posted`, by team
 * name; absent when it posted none). Year `year` is the room's last when it is
 * its yearCount. What marketYearForAdvance's `assessments` takes.
 */
export function assessmentLimitsForAdvance(
  posted: Readonly<Record<string, Parameters<typeof assessmentLimitsFromSummary>[0]>>,
  lines: readonly CoverageLine[], year: number, yearCount: number,
): { limits: Record<string, Partial<Record<CoverageLine, AssessmentLimit>>> } {
  const limits: Record<string, Partial<Record<CoverageLine, AssessmentLimit>>> = {};
  for (const [name, summary] of Object.entries(posted)) limits[name] = assessmentLimitsFromSummary(summary, lines, year >= yearCount);
  return { limits };
}

export interface MarketRosterEntry {
  name: string;
  teamNumber: number;
  /**
   * The team's market input for the year, and the year that supplied it: its
   * lock of the year, or — not locked — the round-start input its client posted
   * (`reset`). (Rooms before the decision reset passed an earlier lock here,
   * which counts `stale`.)
   */
  latest?: { year: number; input: MarketLockInput; reset?: boolean };
}

/**
 * THE YEAR'S MARKET STEP, FROM THE ROOM'S STATE — what advance stores. A team
 * that locked the year counts at its own figures. One that did not plays the
 * round's starting values — the reset, every round — and counts at the rate
 * they strike, from the round-start input its client posted, flagged `reset`.
 * (In a room from before the decision reset, an earlier lock was passed instead
 * and counted at its rate on the book carried forward from last year's step,
 * flagged `stale`; that path stays for those rooms' replays.) One with neither
 * is left out (`missing`):
 * its game plays without a market result, as a team outside the market would.
 */
export function marketYearForAdvance(a: {
  code: string;
  seed: string;
  level: Exclude<MarketLevel, 'off'>;
  /** The room's market version; 'current' (or absent) plays the market as it was before the option. */
  version?: MarketVersion;
  /** The New version's level table: 2 for a room created from pr/market-level-rescale on; absent plays 1. */
  scale?: MarketNewScale;
  /** The room's market model (pr/residual-market); 'standard' (or absent) plays the market as it was before the option. */
  model?: MarketModel;
  lines: readonly CoverageLine[];
  year: number;
  roster: readonly MarketRosterEntry[];
  previous?: StoredMarketYear;
  /**
   * THE ASSESSMENT RULES (pr/assessment-rules): present only for a room with
   * them (RoomView.assessmentRules) — each team's line limits for the year, off
   * its own posted year before (assessmentLimitsFromSummary). Absent, the step
   * compares the locked rates and stores the inputs exactly as before.
   */
  assessments?: { limits: Readonly<Record<string, Partial<Record<CoverageLine, AssessmentLimit>>>> };
}): StoredMarketYear {
  const inputs: Record<string, StoredMarketTeamInput> = {};
  const missing: string[] = [];
  const teams: MarketTeamInput[] = [];
  const keyOf = (n: number) => `T${n}`;
  const nameOfKey: Record<string, string> = {};
  for (const t of [...a.roster].sort((x, y) => x.teamNumber - y.teamNumber)) {
    if (!t.latest) { missing.push(t.name); continue; }
    const stale = t.latest.year !== a.year;
    const byLine: Partial<Record<CoverageLine, MarketLockLine>> = {};
    for (const line of a.lines) {
      const l = t.latest.input.byLine[line];
      if (!l) continue;
      const prev = a.previous?.result[t.name]?.[line];
      const book = stale && prev ? prev.bookAfter * (1 - prev.engineNonRenewal) : l.book;
      // ⚠ THE LOCKED FIGURES ONLY, off the rules: a room without them stores and
      // compares exactly what it always did.
      const plain: MarketLockLine = { rate: l.rate, book, newMembers: l.newMembers, nonRenewal: l.nonRenewal };
      byLine[line] = plain;
      // THE ASSESSMENT IN THE COMPARED RATE (pr/assessment-rules): the posted
      // assessment held to the line's limit — the team's own posted year before
      // says what it may charge; a line whose figures were never posted is
      // trusted to the slider's $15M — on a team's own lock of this year only (a
      // round-start or stale input charges none).
      const { assessment, memberCharge } = l;
      if (a.assessments && !stale && !t.latest.reset && assessment !== undefined && memberCharge !== undefined && assessment > 0 && memberCharge > 0) {
        const lim = a.assessments.limits[t.name]?.[line];
        const loaded = !lim || lim.kind === 'unknown' ? Math.min(assessment, DIVIDEND_ASSESSMENT_RANGE.max)
          : lim.kind === 'allowed' ? Math.min(assessment, lim.limit) : 0;
        byLine[line] = { ...plain, assessment, memberCharge, assessmentLoaded: loaded, comparedRate: plain.rate * (1 + loaded / memberCharge) };
      }
    }
    inputs[t.name] = { teamNumber: t.teamNumber, fromYear: t.latest.year, stale, ...(t.latest.reset ? { reset: true as const } : {}), byLine };
    teams.push({
      key: keyOf(t.teamNumber),
      lines: Object.fromEntries(Object.entries(byLine).map(([line, l]) => [line, {
        rate: l!.comparedRate ?? l!.rate, book: l!.book, newMembers: l!.newMembers, nonRenewal: l!.nonRenewal,
        bookRisk: a.previous?.result[t.name]?.[line as CoverageLine]?.bookRisk ?? 1,
      }])),
    });
    nameOfKey[keyOf(t.teamNumber)] = t.name;
  }
  // A RESIDUAL MARKET ROOM (pr/residual-market): last year's residual market carries in, with the members
  // withdrawn last year — each team's book short of where last year's step left it after its non-renewal (the
  // engine's Member Withdrawal, which the step never sees). A stale team's book is that figure itself: nothing short.
  const residual = a.model === 'residual';
  const withdrawnLastYear: Partial<Record<CoverageLine, number>> = {};
  if (residual) {
    for (const [name, inp] of Object.entries(inputs)) {
      for (const line of a.lines) {
        const prev = a.previous?.result[name]?.[line];
        const now = inp.byLine[line];
        if (!prev || !now) continue;
        const short = prev.bookAfter * (1 - prev.engineNonRenewal) - now.book;
        if (short > 1e-9 * Math.max(1, now.book)) withdrawnLastYear[line] = (withdrawnLastYear[line] ?? 0) + short;
      }
    }
  }
  const step = runMarketStep({
    level: a.level, ...(a.version === 'new' ? { version: 'new' as const } : {}),
    ...(a.version === 'new' && a.scale === 2 ? { scale: 2 as const } : {}), seed: `${a.code}|${a.seed}`, year: a.year, lines: a.lines, teams,
    untakenDroppedLastYear: a.previous?.untakenDropped ?? {},
    ...(residual ? {
      model: 'residual' as const,
      rmLastYear: Object.fromEntries(a.lines.map(l => [l, a.previous?.rm?.[l]?.end ?? 0])),
      withdrawnLastYear,
    } : {}),
  });
  const result: Record<string, Partial<Record<CoverageLine, MarketTeamLineResult>>> = {};
  for (const [key, r] of Object.entries(step.teams)) result[nameOfKey[key]] = r;
  return {
    year: a.year, level: a.level, ...(a.version === 'new' ? { version: 'new' as const } : {}),
    ...(a.version === 'new' && a.scale === 2 ? { scale: 2 as const } : {}),
    inputs, missing, result, untakenDropped: step.untakenDropped,
    ...(residual ? { model: 'residual' as const, rm: step.rm ?? {} } : {}),
  };
}

/** One team's stored results, by year — CallerView.marketByYear. */
export function teamMarketByYear(
  years: Record<string, StoredMarketYear> | undefined, teamName: string,
): Record<string, Partial<Record<CoverageLine, MarketTeamLineResult>>> | undefined {
  if (!years) return undefined;
  const out: Record<string, Partial<Record<CoverageLine, MarketTeamLineResult>>> = {};
  for (const [y, s] of Object.entries(years)) if (s.result[teamName]) out[y] = s.result[teamName];
  return Object.keys(out).length ? out : undefined;
}

/** What the engine reads of a stored result (setup.marketByYear; bookUnderwriting.ts moveBook). */
export const marketLineInputOf = (r: MarketTeamLineResult): MarketLineInput => ({
  leftShare: r.leftShare,
  intake: r.inGood + r.inOutside + r.inDropped,
  engineNonRenewal: r.engineNonRenewal,
  bookRisk: r.bookRisk,
});

/** The engine's per-year market input from a team's stored results. */
export function marketByYearForEngine(
  byYear: Record<string, Partial<Record<CoverageLine, MarketTeamLineResult>>> | undefined,
): Record<string, Partial<Record<CoverageLine, MarketLineInput>>> | undefined {
  if (!byYear) return undefined;
  const out: Record<string, Partial<Record<CoverageLine, MarketLineInput>>> = {};
  for (const [y, lines] of Object.entries(byYear)) {
    out[y] = Object.fromEntries(Object.entries(lines).map(([l, r]) => [l, marketLineInputOf(r!)]));
  }
  return out;
}
