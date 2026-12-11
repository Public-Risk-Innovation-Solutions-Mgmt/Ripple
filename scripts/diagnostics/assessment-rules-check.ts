// ============================================================================
// THE ASSESSMENT RULES (pr/assessment-rules; utils/assessmentRules.ts,
// ASSESSMENT_RULES).
//
//   npx tsx scripts/diagnostics/assessment-rules-check.ts
//
// 1. THE RULE, worked by hand on opening surpluses (last year's closing) — the
//    dividend's mirror: an assessment only on a NEGATIVE surplus, up to the
//    exact deficit, at most $15M; at zero or above, none; none in the final
//    year; missing figures, unknown. And THE SLIDER'S STOPS: whole $1M steps,
//    the last stop on each side the exact limit (dividendAssessmentStops).
// 2. THE ENGINE CHARGES NO MORE THAN THE LIMIT (Staff Retreat, scenario 21, two
//    years at the defaults, then year 3 played several ways):
//      - a healthy line asked for $15M charges nothing, and plays exactly the
//        year asked for none; so does a line at exactly zero;
//      - a line made negative charges what it asked up to the deficit, and
//        asked for $15M plays exactly the year asked for the deficit, in every
//        world;
//      - a lock from before the slider's stops ($2M on a $1.55M deficit) plays
//        exactly the year locked at $1.55M;
//      - the final year charges nothing.
// 3. A GAME WITHOUT THE FLAG IS UNCHANGED: $15M asked is $15M charged on a
//    healthy line, and the clamp hands back the very decision set it was given.
// 4. THE SERVER'S LIMIT IS THE ENGINE'S: for every line and every year of a
//    played game (one line drained so some years are eligible), the limit read
//    off the summary the team posts (summarize → assessmentLimitsFromSummary)
//    equals the one the engine applies (assessmentLimit).
//
// Each section has a CONTROL that breaks what it guards and must fail.
// ============================================================================

import { openSoloInstance } from '../../src/utils/soloGame';
import { runPriorHistory } from '../../src/utils/priorHistoryEngine';
import { defaultDecisionSet } from '../../src/utils/decisionDefaults';
import { commitSettledYear, openWorlds, playWorldsYear, settleWorldsYear } from '../../src/utils/worlds';
import { ASSESSMENT_RULES } from '../../src/data/pricingParameters';
import {
  assessmentLimit, assessmentLimitOf, assessmentLimitsFromSummary, clampAssessments, type AssessmentLimit,
} from '../../src/utils/assessmentRules';
import { summarize } from '../../src/session/client/results';
import { dividendAssessmentStops } from '../../src/utils/dividendAssessment';
import type { CoverageLine, DecisionSet, GameSetupSettings, GameState } from '../../src/types/simulation';

const LINES: CoverageLine[] = ['WC', 'GL', 'Property'];
const failures: string[] = [];
const check = (problems: string[], label: string, detail = '') => {
  if (problems.length) failures.push(label);
  console.log(`  ${problems.length ? 'FAIL' : 'OK  '}  ${label}${detail ? `  — ${detail}` : ''}`);
  for (const p of problems.slice(0, 5)) console.log(`          ${p}`);
};
const control = (label: string, section: () => string[]) => {
  const problems = section();
  check(problems.length > 0 ? [] : ['the section passed with the thing it guards broken'], `  control: ${label}`,
    `${problems.length} problem(s) when broken`);
};
const M = 1_000_000;

// ---- 1. THE RULE ------------------------------------------------------------
type Case = [string, number | null, boolean, string, number];
const CASES: Case[] = [
  // what, opening surplus, final, kind, limit — every limit worked by hand
  ['surplus $10M', 10 * M, false, 'not-negative', 0],
  ['surplus exactly $0', 0, false, 'not-negative', 0],
  ['surplus $1 (just positive)', 1, false, 'not-negative', 0],
  ['surplus −$4.2M: the limit is $4.2M exactly', -4.2 * M, false, 'allowed', 4.2 * M],
  ['surplus −$1.55M: $1.55M, no rounding', -1.55 * M, false, 'allowed', 1.55 * M],
  ['surplus −$316K: $316K, under a slider step', -316_000, false, 'allowed', 316_000],
  ['surplus −$15M: the $15M top', -15 * M, false, 'allowed', 15 * M],
  ['surplus −$53.5M: capped at $15M', -53.5 * M, false, 'allowed', 15 * M],
  ['surplus −$4.2M, the final year', -4.2 * M, true, 'final-year', 0],
  ['surplus $10M, the final year', 10 * M, true, 'final-year', 0],
  ['no figures', null, false, 'unknown', 0],
];
function sectionRule(cases = CASES): string[] {
  const out: string[] = [];
  for (const [what, surplus, final, kind, limit] of cases) {
    const got = assessmentLimitOf(surplus, final);
    const gotLimit = 'limit' in got ? got.limit : 0;
    if (got.kind !== kind || Math.abs(gotLimit - limit) > 1e-6) out.push(`${what}: got ${got.kind} ${gotLimit}, want ${kind} ${limit}`);
    if (got.kind === 'allowed' && got.surplus !== surplus) out.push(`${what}: the limit carries surplus ${got.surplus}`);
  }
  return out;
}
check(sectionRule(), `1. the rule on ${CASES.length} opening surpluses, each limit worked by hand`);
control('the −$4.2M case expected at $5M (a rounded-up limit)', () => sectionRule(CASES.map(c => (c[4] === 4.2 * M ? [c[0], c[1], c[2], c[3], 5 * M] as Case : c))));
control('exactly $0 expected to allow', () => sectionRule(CASES.map(c => (c[1] === 0 ? [c[0], c[1], c[2], 'allowed', 0] as Case : c))));
control('the final year expected to allow', () => sectionRule(CASES.map(c => (c[2] && c[1]! < 0 ? [c[0], c[1], c[2], 'allowed', 4.2 * M] as Case : c))));

type StopCase = [string, number, number, number[]];
const STOPS: StopCase[] = [
  // what, assessment max, dividend max, the stops ($M) — worked by hand
  ['a $7.5M deficit', 7.5 * M, 0, [-7.5, -7, -6, -5, -4, -3, -2, -1, 0]],
  ['a $1.55M deficit', 1.55 * M, 0, [-1.55, -1, 0]],
  ['a $316K deficit', 316_000, 0, [-0.316, 0]],
  ['a $3M deficit (on a step)', 3 * M, 0, [-3, -2, -1, 0]],
  ['$1.2M of surplus', 0, 1.2 * M, [0, 1, 1.2]],
  ['$0 of surplus: the dividend side cannot move', 0, 0, [0]],
  ['$21.6M of surplus, capped at $15M', 0, 15 * M, Array.from({ length: 16 }, (_, k) => k)],
  ['a game without the rules, $6.58M of surplus', 15 * M, 6.58 * M, [...Array.from({ length: 16 }, (_, k) => k - 15), 1, 2, 3, 4, 5, 6, 6.58]],
];
function sectionStops(cases = STOPS): string[] {
  const out: string[] = [];
  for (const [what, a, d, want] of cases) {
    const got = dividendAssessmentStops(a, d, M).map(v => v / M);
    if (got.length !== want.length || got.some((v, i) => Math.abs(v - want[i]) > 1e-9)) out.push(`${what}: got ${got.join(', ')}, want ${want.join(', ')}`);
  }
  return out;
}
check(sectionStops(), `1b. the slider's stops on ${STOPS.length} cases: whole $1M steps, the last stop on each side exact`);
control('the $7.5M deficit expected to stop at 8', () => sectionStops(STOPS.map(c => (c[1] === 7.5 * M ? [c[0], c[1], c[2], [-8, ...c[3].slice(1)]] as StopCase : c))));

// ---- the game: Staff Retreat, two years at the defaults ----------------------
const settings = { poolName: 'A', gameLength: 5, startingYear: 2027, instanceId: '21', activeLines: LINES } as GameSetupSettings;
const opened = openSoloInstance(settings);
const { poolState, priorHistory, earlyPreGameHistory } = runPriorHistory(opened.instance, opened.setup);
function twoYears(setup: GameSetupSettings): GameState {
  let gs: GameState = openWorlds({ setup, instance: opened.instance, currentYearNumber: 1, isStarted: true, isComplete: false, poolState,
    lockedResults: [], currentDecisions: defaultDecisionSet(1), priorHistory, earlyPreGameHistory });
  for (let y = 1; y <= 2; y++) {
    const played = playWorldsYear(gs, defaultDecisionSet(y));
    gs = { ...gs, ...commitSettledYear(gs, settleWorldsYear(gs, played, [])), currentYearNumber: y + 1 };
  }
  return gs;
}
const ruled = twoYears({ ...opened.setup, assessmentRules: ASSESSMENT_RULES.version });
const plain = twoYears(opened.setup);
const Y = 3;

/** Year 3 from `gs`, line `L` asking `amount`: each world's assessments and result, and the averaged result. */
function play(gs: GameState, L: CoverageLine, amount: number) {
  const d = defaultDecisionSet(Y);
  const decisions: DecisionSet = { ...d, byLine: { ...d.byLine, [L]: { ...d.byLine[L], assessmentAmount: amount } } };
  const played = playWorldsYear(gs, decisions);
  const settled = settleWorldsYear(gs, played, []);
  return { charged: played.perWorld.map(p => p.result.byLine[L].assessments), json: JSON.stringify(settled.result), worlds: JSON.stringify(played.perWorld.map(p => p.result)) };
}
/** The state with line L's closing surplus (year 2, the shown row) set to `surplus`: an eligible line. */
function closingAt(gs: GameState, L: CoverageLine, surplus: number): GameState {
  const c = structuredClone(gs);
  c.lockedResults[c.lockedResults.length - 1].byLine[L].endingSurplus = surplus;
  return c;
}

// ---- 2. THE ENGINE CHARGES NO MORE THAN THE LIMIT ----------------------------
const healthy = LINES.map(L => [L, assessmentLimit(ruled, L)] as const);
const L = 'Property' as CoverageLine;
const DEFICIT = 4.2 * M, OLD_DEFICIT = 1.55 * M;
const eligible = closingAt(ruled, L, -DEFICIT);
const atZero = closingAt(ruled, L, 0);
const oldLock = closingAt(ruled, L, -OLD_DEFICIT);
const finalGs: GameState = { ...eligible, setup: { ...eligible.setup, gameLength: Y } };
function sectionEngine(limitWanted = DEFICIT): string[] {
  const out: string[] = [];
  for (const [line, l] of healthy) {
    if (l?.kind !== 'not-negative') { out.push(`${line}: Staff Retreat after two default years reads ${l?.kind}, not not-negative`); continue; }
    const asked = play(ruled, line, 15 * M), none = play(ruled, line, 0);
    if (asked.charged.some(c => c !== 0)) out.push(`${line}: a healthy line charged ${asked.charged.join(',')}`);
    if (asked.worlds !== none.worlds) out.push(`${line}: $15M asked on a healthy line does not play exactly the year asked for none`);
  }
  const z = play(atZero, L, 15 * M);
  if (assessmentLimit(atZero, L)?.kind !== 'not-negative' || z.charged.some(c => c !== 0)) out.push(`a line at exactly zero: ${assessmentLimit(atZero, L)?.kind}, charged ${z.charged.join(',')}`);
  const limE = assessmentLimit(eligible, L) as AssessmentLimit;
  if (limE.kind !== 'allowed' || Math.abs(limE.limit - limitWanted) > 1e-6) out.push(`Property at −$${DEFICIT / M}M: ${limE.kind} ${'limit' in limE ? limE.limit : ''}, want allowed ${limitWanted}`);
  else {
    const full = play(eligible, L, 15 * M), atLimit = play(eligible, L, limitWanted), under = play(eligible, L, 3 * M);
    if (full.charged.some(c => Math.abs(c - limitWanted) > 0.01)) out.push(`$15M asked charged ${full.charged.join(',')}, not the limit ${limitWanted} in every world`);
    if (full.worlds !== atLimit.worlds) out.push('$15M asked does not play exactly the year asked for the limit');
    if (under.charged.some(c => Math.abs(c - 3 * M) > 0.01)) out.push(`$3M asked charged ${under.charged.join(',')}, not what it asked`);
  }
  const locked = play(oldLock, L, 2 * M), exact = play(oldLock, L, OLD_DEFICIT);
  if (locked.charged.some(c => Math.abs(c - OLD_DEFICIT) > 0.01)) out.push(`a $2M lock on a $1.55M deficit charged ${locked.charged.join(',')}`);
  if (locked.worlds !== exact.worlds) out.push('a $2M lock on a $1.55M deficit does not play exactly the year locked at $1.55M');
  const fin = play(finalGs, L, 15 * M);
  if (assessmentLimit(finalGs, L)?.kind !== 'final-year') out.push('the final year does not read final-year');
  if (fin.charged.some(c => c !== 0)) out.push(`the final year charged ${fin.charged.join(',')}`);
  return out;
}
check(sectionEngine(), `2. the engine: healthy lines and a line at $0 charge nothing; Property at −$${DEFICIT / M}M charges up to exactly that and no more; a $2M lock on a $1.55M deficit plays as $1.55M; the final year nothing`);
control('the limit expected $1M higher', () => sectionEngine(DEFICIT + M));

// ---- 3. A GAME WITHOUT THE FLAG IS UNCHANGED ----------------------------------
function sectionOff(gs = plain): string[] {
  const out: string[] = [];
  for (const line of LINES) {
    if (assessmentLimit(gs, line) !== null) out.push(`${line}: a game without the flag reads a limit`);
    const asked = play(gs, line, 15 * M);
    if (asked.charged.some(c => Math.abs(c - 15 * M) > 0.01)) out.push(`${line}: $15M asked charged ${asked.charged.join(',')}`);
  }
  const d = { ...defaultDecisionSet(Y) };
  d.byLine = { ...d.byLine, WC: { ...d.byLine.WC!, assessmentAmount: 15 * M } };
  if (clampAssessments(gs, d) !== d) out.push('the clamp did not hand back the very set it was given');
  return out;
}
check(sectionOff(), '3. without the flag: $15M asked is $15M charged on every healthy line, and the decision set is untouched');
control('the same checks on the game with the rules', () => sectionOff(ruled));

// ---- 4. THE SERVER'S LIMIT IS THE ENGINE'S ------------------------------------
// A ruled game of six years, Property drained (30% funding, a $15M dividend each
// year) so it goes negative; after each year, the summary the team would
// post gives the server's limit for the next.
const long = { ...opened.setup, gameLength: 7, assessmentRules: ASSESSMENT_RULES.version } as GameSetupSettings;
let g: GameState = openWorlds({ setup: long, instance: opened.instance, currentYearNumber: 1, isStarted: true, isComplete: false, poolState,
  lockedResults: [], currentDecisions: defaultDecisionSet(1), priorHistory, earlyPreGameHistory });
const pairs: Array<{ year: number; line: CoverageLine; engine: AssessmentLimit | null; server: AssessmentLimit | undefined }> = [];
for (let y = 1; y <= 6; y++) {
  const d = defaultDecisionSet(y);
  const decisions: DecisionSet = { ...d, byLine: { ...d.byLine, Property: { ...d.byLine.Property!, fundingAtExpected: false, fundingConfidenceLevel: 0.3, dividendAmount: 15 * M } } };
  const settled = settleWorldsYear(g, playWorldsYear(g, decisions), []);
  g = { ...g, ...commitSettledYear(g, settled), currentYearNumber: y + 1 };
  const posted = summarize(settled.result, g);
  const server = assessmentLimitsFromSummary(posted, LINES, y + 1 >= long.gameLength);
  for (const line of LINES) pairs.push({ year: y + 1, line, engine: assessmentLimit(g, line), server: server[line] });
}
const key = (l: AssessmentLimit | null | undefined) => (l ? `${l.kind}:${'limit' in l ? l.limit : '-'}:${'surplus' in l ? l.surplus : '-'}` : 'none');
function sectionServer(ps = pairs): string[] {
  return ps.filter(p => key(p.engine) !== key(p.server)).map(p => `year ${p.year} ${p.line}: engine ${key(p.engine)}, server ${key(p.server)}`);
}
const allowedCount = pairs.filter(p => p.engine?.kind === 'allowed').length;
const s4 = sectionServer();
if (allowedCount === 0) s4.push('no year was eligible: the section tested only "not-negative"');
check(s4, `4. the limit off the posted summary equals the engine's on ${pairs.length} line-years (${allowedCount} allowed)`,
  pairs.filter(p => p.engine?.kind === 'allowed').map(p => `${p.line} y${p.year} ${key(p.engine)}`).join(', '));
control('a server limit read $1M too high', () => {
  const y = pairs.find(p => p.engine?.kind === 'allowed' && p.engine.limit < 14 * M) ?? pairs.find(p => p.engine?.kind === 'allowed')!;
  const lim = y.engine as Extract<AssessmentLimit, { kind: 'allowed' }>;
  // A surplus $1M deeper: the limit plus $1M (or, at the top, a different surplus carried).
  return sectionServer([{ ...y, server: assessmentLimitOf(lim.limit < 14 * M ? lim.surplus - M : lim.surplus + M, false) }]);
});

console.log(failures.length ? `\nFAIL — ${failures.length}: ${failures.join('; ')}` : '\nPASS');
process.exit(failures.length ? 1 : 0);
