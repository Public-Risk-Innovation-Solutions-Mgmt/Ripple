// ============================================================================
// PROPERTY'S RATE IS SHOWN PER $100,000 OF TIV (wip/property-rate-per-100k) —
// the gate.
//
//   npx tsx scripts/diagnostics/property-rate-display-check.ts
//
// The engine keeps every rate per $100 (finalRatePer100 and its pieces). The
// screens and the downloads show PROPERTY'S per $100,000 of TIV — the engine's
// figure x 1,000, to the cent — and WC's and GL's per $100 as before
// (utils/rateDisplay). Display only: nothing the engine holds moves.
//
// Two scenarios (1, 7), single player, three lines, three played years. Every
// Property rate shown must read the engine's per-$100 figure x 1,000, and every
// WC and GL rate the engine's figure itself:
//
//   1. THE RATE INDICATION, every year on offer (history, played, coming): the
//      card's rate cells (pure premium, projected, current, each funding level,
//      each cover's price) and, for past years, "How the rate was built" (the
//      window's loss costs, the build's loads, pieces, rate and rate charged),
//      text against data-value, which stays the engine's figure. Property's
//      card names its unit.
//   2. THE DECISIONS PAGE, each line: the new-rate panel's "= Rate" (text
//      against data-value), last year's rate beneath "vs last year" (against
//      the year's finalRatePer100) and its unit heading.
//   3. THE ANNUAL STATEMENT, every year as of each played year: Property's
//      "Current Rate per $100,000 of TIV" against the engine's rate for the year
//      x 1,000 — the Property statement's row and the Pool's Property row —
//      and its text (the screen's and the PDF's, figureText), and the units
//      line under the title and on each PDF page naming it; WC's and GL's
//      rows unscaled.
//   4. THE MARKET SURVEY section (and the Teams tab, which reads the same
//      rateText): the Property view's rate and the Pool's Property line, each
//      naming its unit; WC's and GL's lines unscaled.
//   5. THE EXCEL DOWNLOAD: the Property sheet's rate row, its cells' values and
//      their number format.
//
// ⚠ THE CONTROL: every section run again expecting Property at x 1 (the
// per-$100 figure, as before this change) must fail.
// ============================================================================

import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { openSoloInstance } from '../../src/utils/soloGame';
import { runPriorHistory } from '../../src/utils/priorHistoryEngine';
import { defaultDecisionSet } from '../../src/utils/decisionDefaults';
import { commitSettledYear, openWorlds, playWorldsYear, settleWorldsYear } from '../../src/utils/worlds';
import { buildRateIndication, rateIndicationYears } from '../../src/utils/rateIndication';
import { gameHistory } from '../../src/utils/gameHistory';
import { computeFundingConsequence } from '../../src/utils/fundingConsequence';
import { fundingConsequenceInput, pricingBookFor } from '../../src/game/derivations';
import { PROPERTY_RATE_LABEL, buildTemplateStatement, figureText, lineKey, statementUnitsText } from '../../src/utils/annualStatementTemplate';
import { buildMarketSurveyTable } from '../../src/utils/statementMarketSurvey';
import { buildAnnualStatementXlsx } from '../../src/utils/annualStatementExport';
import type { CoverageLine, DecisionSet, GameState, LineView } from '../../src/types/simulation';

// ⚠ tsx compiles the app's .tsx with the classic JSX runtime here, so the pages
// look for a global React — set before they load, hence the dynamic imports.
(globalThis as unknown as { React: typeof React }).React = React;
const { LineCard } = await import('../../src/pages/RateIndicationPage');
const { default: DecisionsPage } = await import('../../src/pages/DecisionsPage');

const LINES: CoverageLine[] = ['WC', 'GL', 'Property'];
const SCENARIOS = ['1', '7'];
const START = 2027, YEARS = 3;
const failures: string[] = [];
const check = (problems: string[], label: string, detail = '') => {
  if (problems.length) failures.push(label);
  console.log(`  ${problems.length ? 'FAIL' : 'OK  '}  ${label}${detail ? `  — ${detail}` : ''}`);
  for (const p of problems.slice(0, 6)) console.log(`          ${p}`);
};

/** Year 1: a cover and the 110/50 aggregate cover; year 2: 80% funding; year 3: the defaults. */
function decide(y: number): DecisionSet {
  const d = defaultDecisionSet(y);
  for (const l of LINES) {
    if (y === 1) { d.byLine[l].reinsuranceOption = '$9M xs $1M'; d.byLine[l].aggregateCover = 'agg-110-50'; }
    if (y === 2) { d.byLine[l].fundingAtExpected = false; d.byLine[l].fundingConfidenceLevel = 0.8; }
  }
  return d;
}
function play(id: string): GameState {
  const { setup, instance } = openSoloInstance({ poolName: 'P', gameLength: 10, startingYear: START, instanceId: id, activeLines: LINES } as never);
  const { poolState, priorHistory, earlyPreGameHistory } = runPriorHistory(instance, setup);
  let gs = openWorlds({ setup, instance, currentYearNumber: 1, isStarted: true, isComplete: false, poolState, lockedResults: [],
    currentDecisions: decide(1), priorHistory, earlyPreGameHistory } as GameState);
  for (let y = 1; y <= YEARS; y++) {
    gs = { ...gs, ...commitSettledYear(gs, settleWorldsYear(gs, playWorldsYear(gs, decide(y)), LINES)), currentYearNumber: y + 1 };
  }
  return gs;
}
const games = SCENARIOS.map(s => ({ s, gs: play(s) }));

/** "$1,234.56", "0.0410", "389.62" → the number. */
const parse = (text: string): number => Number(text.replace(/[$,\s]/g, '').replace(/^−/, '-'));
const decimals = (text: string): number => text.match(/\.(\d+)/)?.[1].length ?? 0;
/**
 * Does `shown` read `engine` (per $100) in `line`'s unit at `factor`? To the
 * text's own precision: Property's to the cent, WC's and GL's to their 3 or 4
 * decimals.
 */
const reads = (shown: string, engine: number, factor: number): boolean =>
  Math.abs(parse(shown) - engine * factor) <= 0.5 * 10 ** -decimals(shown) + 1e-9;

/** Every element with this test id pattern: its data-value and its text. */
function cells(html: string, idPattern: string): { id: string; value: number; text: string }[] {
  const out: { id: string; value: number; text: string }[] = [];
  const re = new RegExp(`data-testid="(${idPattern})" data-value="([^"]+)"[^>]*>([^<]*)<`, 'g');
  for (const m of html.matchAll(re)) out.push({ id: m[1], value: Number(m[2]), text: m[3].trim() });
  return out;
}

// The rate cells of a Rate Indication card: never the trend, the CLF, the shares or the exposure.
const RI_RATE_IDS = (l: CoverageLine) =>
  `ri-${l}-(?:pp|projected|current|expected|level-\\d+|reins-[^"]+|agg-[^"]+|built-(?:average|cat|loss-cost|alae|ulae|pp|piece-[^"]+|rate|charged))`;

// ---- the sections, each at Property's factor ----------------------------------------
function sectionIndication(propertyFactor: number): { problems: string[]; seen: number } {
  const p: string[] = [];
  let seen = 0;
  for (const { s, gs } of games) for (const y of rateIndicationYears(gs)) for (const l of LINES) {
    const ri = buildRateIndication(gs, l, gs.currentDecisions, y.yearNumber);
    if (!ri) continue;
    const html = renderToStaticMarkup(React.createElement(LineCard, { ri, hideBuild: false }));
    const factor = l === 'Property' ? propertyFactor : 1;
    const found = cells(html, RI_RATE_IDS(l));
    // The window's loss costs: unnamed cells, read beside their row.
    for (const w of ri.built?.window ?? []) {
      const row = html.match(new RegExp(`data-testid="ri-${l}-built-${w.accidentYear}"[\\s\\S]*?</tr>`))?.[0] ?? '';
      for (const v of [w.lossCostPer100, w.trendedToLatestPer100]) {
        const text = row.match(new RegExp(`data-value="${v}"[^>]*>([^<]*)<`))?.[1];
        if (text === undefined) p.push(`s${s} ${y.calendarYear} ${l} AY${w.accidentYear}: no loss cost cell ${v}`);
        else found.push({ id: `ri-${l}-built-${w.accidentYear}`, value: v, text });
      }
    }
    if (found.length < 8) p.push(`s${s} ${y.calendarYear} ${l}: only ${found.length} rate cells found`);
    for (const c of found) {
      seen++;
      if (!reads(c.text, c.value, factor)) p.push(`s${s} ${y.calendarYear} ${c.id}: "${c.text}" for ${c.value} per $100`);
    }
    if (l === 'Property' && !html.includes('per $100,000 of TIV')) p.push(`s${s} ${y.calendarYear} Property: no unit named`);
  }
  return { problems: p, seen };
}

function sectionDecisions(propertyFactor: number): string[] {
  const p: string[] = [];
  for (const { s, gs } of games) for (const l of LINES) {
    const d = gs.currentDecisions.byLine[l];
    const fc = computeFundingConsequence(d.fundingConfidenceLevel, gs.poolState.lines[l].ratePer100, l, d.fundingAtExpected,
      fundingConsequenceInput(gs, l, gs.currentDecisions).book);
    const html = renderToStaticMarkup(React.createElement(DecisionsPage, {
      decisions: gs.currentDecisions, onChange: () => {}, yearNumber: gs.currentYearNumber,
      programYear: START + gs.currentYearNumber - 1, lineView: l as LineView,
      lineLoanInfo: Object.fromEntries(LINES.map(x => [x, { balance: 0, dividendBlocked: false }])) as never, lastLineResult: gs.lockedResults.at(-1)!.byLine[l], fundingConsequence: fc,
      book: pricingBookFor(gs, l), memberLossHistory: gs.poolState.memberLossHistory ?? {},
      allMarketMembers: gs.poolState.allMarketMembers, membershipHistory: gs.poolState.membershipHistory,
    }));
    const final = cells(html, 'new-rate-final');
    if (final.length !== 1) { p.push(`s${s} ${l}: no new-rate panel`); continue; }
    if (final[0].value !== fc.newStack?.finalRatePer100) p.push(`s${s} ${l}: data-value ${final[0].value} is not the engine's ${fc.newStack?.finalRatePer100}`);
    if (!reads(final[0].text, final[0].value, l === 'Property' ? propertyFactor : 1)) p.push(`s${s} ${l}: "= Rate" reads "${final[0].text}" for ${final[0].value} per $100`);
    // "vs last year": the rate it is measured against, beneath the percentage.
    const prior = gs.lockedResults.at(-1)!.byLine[l]!.finalRatePer100!;
    const from = html.match(/data-testid="new-rate-vs-final"[\s\S]*?from (\$[\d,.]+)/)?.[1];
    if (from === undefined || !reads(from, prior, l === 'Property' ? propertyFactor : 1)) p.push(`s${s} ${l}: "from ${from}" for last year's ${prior} per $100`);
    const unit = html.match(/data-testid="new-rate-unit"[^>]*>([^<]*)</)?.[1];
    if (unit !== (l === 'Property' ? 'per $100,000 of TIV' : 'per $100')) p.push(`s${s} ${l}: unit "${unit}"`);
  }
  return p;
}

/** The engine's rate for a line in a calendar year: that year's row (history or played). */
const engineRate = (gs: GameState, l: CoverageLine, calendarYear: number): number | undefined => {
  const r = gameHistory(gs).find(x => x.yearNumber === calendarYear - START + 1)?.byLine[l];
  return r ? (r.finalRatePer100 ?? r.ratePer100) : undefined;
};

function sectionStatement(propertyFactor: number): { problems: string[]; seen: number } {
  const p: string[] = [];
  let seen = 0;
  for (const { s, gs } of games) for (let asOf = 1; asOf <= YEARS; asOf++) {
    for (const scope of ['WC', 'GL', 'Property', 'pool'] as LineView[]) {
      const ts = buildTemplateStatement(gs, scope, asOf);
      // The units line under the title and in the PDF's header names Property's unit where its rate is shown.
      const unitsText = statementUnitsText(ts);
      if (unitsText.includes('per $100,000 of TIV') !== (scope === 'Property' || scope === 'pool')) p.push(`s${s} ${scope}: units line "${unitsText}"`);
      for (const l of scope === 'pool' ? ['Property' as CoverageLine] : [scope as CoverageLine]) {
        const key = scope === 'pool' ? lineKey('rate', l) : 'rate';
        const row = ts.rows.find(r => r.kind === 'figure' && r.key === key);
        if (!row || row.kind !== 'figure') { p.push(`s${s} ${scope} as of ${asOf}: no ${key} row`); continue; }
        const isProperty = l === 'Property';
        if (isProperty && (row.label.trim() !== PROPERTY_RATE_LABEL && !row.label.includes('per $100,000 of TIV'))) p.push(`s${s} ${scope}: label "${row.label}"`);
        if (isProperty !== (row.format === 'rateTiv')) p.push(`s${s} ${scope} ${l}: format ${row.format}`);
        ts.years.forEach((year, k) => {
          const v = ts.figures[key]?.[k + 1];
          const e = engineRate(gs, l, year);
          if (v === null || v === undefined || e === undefined) return;
          seen++;
          const factor = isProperty ? propertyFactor : 1;
          if (Math.abs(v - e * factor) > 1e-9 * Math.max(1, Math.abs(v))) p.push(`s${s} ${scope} ${year}: ${v} vs ${e} per $100`);
          const text = figureText(v, row.format);
          if (!reads(text, e, factor)) p.push(`s${s} ${scope} ${year}: text "${text}" for ${e} per $100`);
        });
      }
    }
  }
  return { problems: p, seen };
}

function sectionSurvey(propertyFactor: number): string[] {
  const p: string[] = [];
  for (const { s, gs } of games) for (let asOf = 1; asOf <= YEARS; asOf++) {
    const year = START + asOf - 1;
    for (const scope of ['Property', 'WC', 'pool'] as LineView[]) {
      const table = buildMarketSurveyTable(gs, buildTemplateStatement(gs, scope, asOf));
      const f = table.rows[0]?.figures;
      if (!f || !('rate' in f)) { p.push(`s${s} ${scope} ${year}: no figures`); continue; }
      if (scope === 'Property' && !table.heads.some(h => h.includes('per $100,000 of TIV'))) p.push(`s${s} Property: the rate heading names no unit`);
      for (const line of f.rate) {
        const m = line.match(/^(?:(WC|GL|Property) )?(\$[\d,.]+)( per \$100,000 of TIV| per \$100)?/);
        const l = (m?.[1] ?? scope) as CoverageLine;
        const e = engineRate(gs, l, year);
        if (!m || e === undefined) { p.push(`s${s} ${scope} ${year}: "${line}"`); continue; }
        if (!reads(m[2], e, l === 'Property' ? propertyFactor : 1)) p.push(`s${s} ${scope} ${year} ${l}: "${line}" for ${e} per $100`);
        if (l === 'Property' && m[3] !== ' per $100,000 of TIV') p.push(`s${s} ${scope} ${year}: Property's rate names no unit: "${line}"`);
        if (scope === 'pool' && l !== 'Property' && m[3] !== ' per $100') p.push(`s${s} pool ${year}: ${l}'s rate names no unit: "${line}"`);
      }
    }
  }
  return p;
}

async function sectionExcel(propertyFactor: number): Promise<string[]> {
  const p: string[] = [];
  const mod = await import('exceljs') as unknown as { default?: typeof import('exceljs') } & typeof import('exceljs');
  const ExcelJS = mod.default ?? mod;
  for (const { s, gs } of games) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await buildAnnualStatementXlsx(gs, YEARS, 'Property'));
    const ws = wb.worksheets[0];
    let found = 0;
    const ts = buildTemplateStatement(gs, 'Property', YEARS);
    ws.eachRow(row => {
      if (String(row.getCell(1).value ?? '').trim() !== PROPERTY_RATE_LABEL && String(row.getCell(2).value ?? '').trim() !== PROPERTY_RATE_LABEL) return;
      found++;
      ts.years.forEach((year, k) => {
        const cell = row.getCell(4 + k);
        const e = engineRate(gs, 'Property', year);
        if (typeof cell.value !== 'number' || e === undefined) return;
        if (Math.abs(cell.value - e * propertyFactor) > 1e-9 * Math.max(1, cell.value)) p.push(`s${s} ${year}: cell ${cell.value} vs ${e} per $100`);
        if (cell.numFmt !== '#,##0.00;[Red]-#,##0.00') p.push(`s${s} ${year}: number format ${cell.numFmt}`);
      });
    });
    if (found !== 1) p.push(`s${s}: ${found} rows labelled "${PROPERTY_RATE_LABEL}"`);
  }
  return p;
}

// ---- run, then the control ---------------------------------------------------------
console.log('\n1. The Rate Indication, every year on offer');
const ri = sectionIndication(1000);
check(ri.problems, 'every rate cell reads the engine\'s per-$100 figure (Property x 1,000)', `${ri.seen} cells`);
console.log('\n2. The Decisions page\'s new-rate panel');
check(sectionDecisions(1000), '"= Rate" and last year\'s beneath "vs last year" read the engine\'s figures (Property x 1,000); the unit named');
console.log('\n3. The Annual Statement\'s Current Rate');
const st = sectionStatement(1000);
check(st.problems, 'the row and its text read the engine\'s rate (Property x 1,000)', `${st.seen} cells`);
console.log('\n4. The Market Survey section and the Teams tab\'s rate column');
check(sectionSurvey(1000), 'each line\'s rate reads the engine\'s (Property x 1,000), the pool naming each unit');
console.log('\n5. The Excel download');
check(await sectionExcel(1000), 'the Property sheet\'s rate row x 1,000, to the cent');

console.log('\nControl: Property expected at x 1 (per $100, as before) — each must fail');
const control = (label: string, problems: string[]) =>
  check(problems.length > 0 ? [] : ['passed expecting per $100'], `  control: ${label}`, `${problems.length} problem(s)`);
control('section 1', sectionIndication(1).problems);
control('section 2', sectionDecisions(1));
control('section 3', sectionStatement(1).problems);
control('section 4', sectionSurvey(1));
control('section 5', await sectionExcel(1));

console.log('\n' + '='.repeat(78));
if (failures.length) {
  console.log(`${failures.length} CHECK(S) FAILED:\n  ${failures.join('\n  ')}`);
  console.log('='.repeat(78));
  process.exit(1);
}
console.log('property-rate-display-check: all checks passed');
console.log('='.repeat(78));
