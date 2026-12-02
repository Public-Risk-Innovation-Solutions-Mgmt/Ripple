// ============================================================================
// THE ANNUAL STATEMENT AS A PDF — THE GATE.
//
//   npx tsx scripts/diagnostics/annual-statement-pdf-check.ts
//
// The PDF a player downloads (utils/annualStatementPdf), built and READ BACK
// with pdf.js, page by page, on solo games — scenario 1 at game start and after
// three years, STMT7 with the widest cover after two, scenario 1 with Mid adverse
// development after three and as of year 1, and a WC+GL pool — against each
// statement's own figures (buildTemplateStatement), never the PDF module's:
//
//   · EXACTLY THE VIEW'S STATEMENTS, IN THE WORKBOOK'S ORDER: on a line's view
//     that line's alone; on the Pool view the pool's then each line's (the
//     pool's alone when the team writes one line) — every view of three games,
//     one of them a one-line team — each starting on a new page, every page's header naming
//     the pool, the line and the year the statement stands at, every footer
//     "Page n of N", every page landscape Letter.
//   · THE TEXT IS THE STATEMENT'S: read off the page by position into rows and
//     the eight columns B to I, every non-blank row in order — each title,
//     heading and label; the header rows' Prior (only where the section shows
//     it), years or year-ends and All Years; every figure as the page writes it
//     (figureText, "-" for "−"), blank where the statement shows a blank, and the
//     All Years totals.
//   · NEGATIVES IN RED, AND ONLY THEM: every text run's fill colour, read from
//     the page's drawing operators.
//   · THE MARKET SURVEY SECTION (pr/statement-market-survey), from a new page
//     between the statement and Decisions: read as rows of text runs left to
//     right (its nine columns are its own), its title and year, its heads, a
//     row per team and the tab's note, against the section's table
//     (buildMarketSurveyTable) — a solo game's single row here. Controls: the
//     section left out, and one cell off.
//
// ⚠ AND EACH FAILS WHEN BROKEN: a PDF built from a statement with one figure
// off, one with a sheet left out, and one with negatives drawn black must each
// fail the check, and so must the wrong set of statements: the Pool view's PDF
// for a line's view, and a one-line team's Pool PDF with the line's too.
// ============================================================================

import * as path from 'path';
import { createRequire } from 'module';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import { openSoloInstance } from '../../src/utils/soloGame';
import { runPriorHistory } from '../../src/utils/priorHistoryEngine';
import { defaultDecisionSet } from '../../src/utils/decisionDefaults';
import { commitSettledYear, openWorlds, playWorldsYear, settleWorldsYear } from '../../src/utils/worlds';
import { fullTowerOption } from '../../src/utils/reinsuranceOptions';
import {
  ALL_YEARS_LABEL, allYearsCell, buildTemplateStatement, figureText, showsPrior, shownFigure, templateStatements, type TemplateStatement,
} from '../../src/utils/annualStatementTemplate';
import { buildAnnualStatementPdf, buildStatementsPdf } from '../../src/utils/annualStatementPdf';
import { buildDecisionsTable, DECISIONS_TITLE, type DecisionsTable } from '../../src/utils/statementDecisions';
import {
  buildMarketSurveyTable, MARKET_SURVEY_TITLE, marketSurveyCells, type MarketSurveyTable,
} from '../../src/utils/statementMarketSurvey';
import type { CoverageLine, DecisionSet, GameSetupSettings, GameState, LineView } from '../../src/types/simulation';

const LINES: CoverageLine[] = ['WC', 'GL', 'Property'];
/** pdf.js's own metrics for the standard fonts (Helvetica), so it reads the file without warnings. */
const STANDARD_FONTS = path.join(path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'standard_fonts') + path.sep;
const POOL = 'Harbour Mutual';
const failures: string[] = [];
const check = (ok: boolean, label: string, detail = '') => {
  if (!ok) failures.push(label);
  console.log(`  ${ok ? 'OK  ' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
};

function play(id: string, years: number, opts: { lines?: CoverageLine[]; development?: GameSetupSettings['developmentLevels']; covered?: boolean } = {}): GameState {
  const lines = opts.lines ?? LINES;
  const { setup, instance } = openSoloInstance({ poolName: POOL, gameLength: 3, startingYear: 2027, instanceId: id, activeLines: lines,
    ...(opts.development ? { developmentLevels: opts.development } : {}) } as GameSetupSettings);
  const { poolState, priorHistory, earlyPreGameHistory } = runPriorHistory(instance, setup);
  let gs = openWorlds({ setup, instance, currentYearNumber: 1, isStarted: true, isComplete: false, poolState, lockedResults: [], currentDecisions: defaultDecisionSet(1), priorHistory, earlyPreGameHistory });
  const decide = (y: number): DecisionSet => {
    const d = defaultDecisionSet(y);
    if (opts.covered) for (const l of lines) d.byLine[l].reinsuranceOption = fullTowerOption(l);
    return d;
  };
  for (let y = 1; y <= years; y++) gs = { ...gs, ...commitSettledYear(gs, settleWorldsYear(gs, playWorldsYear(gs, decide(y)), [])), currentYearNumber: y + 1, currentDecisions: defaultDecisionSet(y + 1) };
  return gs;
}

// ---------------------------------------------------------------------------
// Reading the PDF back.
// ---------------------------------------------------------------------------
/** Column bounds on the page, B then C to I (points from the left): the layout's, as the reader must know it. */
const COL_LEFT = [30, 258, 330, 402, 474, 546, 618, 690], COL_RIGHT = 762;
const columnOf = (cx: number) => { for (let c = COL_LEFT.length - 1; c >= 0; c--) if (cx >= COL_LEFT[c]) return cx <= COL_RIGHT ? c : -1; return -1; };
interface Page {
  width: number; height: number; header: string; footer: string; rows: string[][]; runs: { text: string; rgb: string }[];
  /** Every row's text runs in reading order, left to right — the Market Survey section's own nine columns are not B to I. */
  lines: string[][];
}

async function readPdf(bytes: ArrayBuffer): Promise<Page[]> {
  const doc = await getDocument({ data: new Uint8Array(bytes.slice(0)), useSystemFonts: false, isEvalSupported: false, standardFontDataUrl: STANDARD_FONTS }).promise;
  const pages: Page[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const items = (await page.getTextContent()).items.filter((x): x is TextItem => 'str' in x && x.str.trim() !== '');
    // Header (top band), footer (bottom band), and the table's rows by baseline, top first.
    const fromTop = (it: { transform: number[] }) => vp.height - it.transform[5];
    const header = items.filter(it => fromTop(it) < 34).sort((a, b) => a.transform[4] - b.transform[4]).map(it => it.str).join(' | ');
    const footer = items.filter(it => fromTop(it) > vp.height - 30).map(it => it.str).join(' ');
    const body = items.filter(it => fromTop(it) >= 34 && fromTop(it) <= vp.height - 30);
    const ys = [...new Set(body.map(it => Math.round(fromTop(it) * 10) / 10))].sort((a, b) => a - b);
    const rows = ys.map(y => {
      const cells = Array.from({ length: 8 }, () => '');
      for (const it of body.filter(x => Math.round(fromTop(x) * 10) / 10 === y)) {
        const c = columnOf(it.transform[4] + it.width / 2);
        cells[c < 0 ? 0 : c] += (cells[c < 0 ? 0 : c] ? ' ' : '') + it.str.trim();
      }
      return cells;
    });
    // Each text run's fill colour, from the drawing operators.
    const ops = await page.getOperatorList();
    let rgb = '#000000';
    const runs: { text: string; rgb: string }[] = [];
    ops.fnArray.forEach((fn, k) => {
      const args = ops.argsArray[k] as unknown[];
      if (fn === OPS.setFillRGBColor) rgb = typeof args[0] === 'string' ? (args[0] as string) : `#${(args as number[]).slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
      if (fn === OPS.showText) {
        const text = (args[0] as ({ unicode?: string } | number)[]).map(g => (typeof g === 'object' && g ? g.unicode ?? '' : '')).join('');
        if (text.trim()) runs.push({ text: text.trim(), rgb });
      }
    });
    const lines = ys.map(y => body.filter(x => Math.round(fromTop(x) * 10) / 10 === y)
      .sort((a, b) => a.transform[4] - b.transform[4]).map(it => it.str.trim()));
    pages.push({ width: vp.width, height: vp.height, header, footer, rows, runs, lines });
  }
  return pages;
}

// ---------------------------------------------------------------------------
// What each statement must read, row by row — from the statement, not the PDF module.
// ---------------------------------------------------------------------------
const dash = (s: string) => s.replace(/−/g, '-');
const yearEnd = (y: number) => `12/31/${String(y % 100).padStart(2, '0')}`;
function expectedRows(ts: TemplateStatement): string[][] {
  const out: string[][] = [];
  // The statement's own rows (TEMPLATE_ROWS, the admin split's, or a per-line pool's).
  ts.rows.forEach((row, i) => {
    if (row.kind === 'blank') return;
    const cells = [row.label.trim(), '', '', '', '', '', '', ''];
    if (row.kind === 'header') {
      cells[1] = showsPrior(i, ts.rows) ? 'Prior' : '';
      ts.years.forEach((y, k) => { cells[2 + k] = row.dates ? yearEnd(y) : String(y); });
      cells[7] = row.allYears ? ALL_YEARS_LABEL : '';
    }
    if (row.kind === 'figure') {
      for (let k = 0; k < 6; k++) { const x = shownFigure(row, i, k, ts); cells[1 + k] = x === undefined ? '' : dash(figureText(x, row.format)); }
      const t = allYearsCell(row, i, ts);
      cells[7] = t === undefined ? '' : dash(figureText(t, row.format));
    }
    out.push(cells);
  });
  return out;
}
/**
 * THE DECISIONS SECTION'S ROWS, after the statement's (utils/statementDecisions):
 * its title, the header of the years, then a row per heading and decision —
 * from the table, cell by cell. ⚠ What the table holds against the recorded
 * decisions is statement-decisions-check's; this checks the PDF carries the table.
 */
function expectedDecisionRows(t: DecisionsTable): string[][] {
  const out: string[][] = [[DECISIONS_TITLE, '', '', '', '', '', '', ''], ['Program Year:', '', ...t.years.map(String), '']];
  for (const r of t.rows) {
    if (r.kind === 'heading') out.push([r.label, '', '', '', '', '', '', '']);
    else out.push([r.label, ...r.cells.map(c => dash(c?.text ?? '')), '']);
  }
  return out;
}
/**
 * THE MARKET SURVEY SECTION'S LINES, between the statement and Decisions
 * (utils/statementMarketSurvey; pr/statement-market-survey): its title with the
 * year it shows, its nine heads, a row per team — the builder's own cell text,
 * the pool's rate lines joined — and the tab's note, each line's runs left to
 * right. ⚠ From the section's table, not the PDF module: what the table holds
 * against the Market Survey tab is the market-survey driver's.
 */
function expectedSurveyLines(t: MarketSurveyTable): string[][] {
  const out: string[][] = [[`${MARKET_SURVEY_TITLE} - ${t.scopeName}`, t.yearText]];
  if (t.note) return [...out, [dash(t.note)], [dash(t.footnote)]];
  out.push([...t.heads]);
  for (const r of t.rows) out.push(marketSurveyCells(r, ' · ').filter(x => x !== '').map(dash));
  out.push([dash(t.footnote)]);
  if (t.shareNote) out.push([dash(t.shareNote)]);
  return out;
}
const isSurveyPage = (p: Page) => (p.lines[0]?.[0] ?? '').startsWith(`${MARKET_SURVEY_TITLE} - `);
const RED = '#dc2626';

/** Every way the PDF differs from the statements it should carry. */
async function pdfDiffs(bytes: ArrayBuffer, statements: TemplateStatement[], gs: GameState): Promise<string[]> {
  const out: string[] = [];
  const pages = await readPdf(bytes);
  pages.forEach((p, k) => {
    if (p.width !== 792 || p.height !== 612) out.push(`page ${k + 1}: ${p.width}x${p.height}, not landscape Letter`);
    if (p.footer !== `Page ${k + 1} of ${pages.length}`) out.push(`page ${k + 1}: footer "${p.footer}"`);
  });
  // Pages by statement, in order, each statement's pages consecutive and opening with its first title.
  let at = 0;
  for (const ts of statements) {
    // The units line names Property's rate per $100,000 of TIV wherever the statement shows it
    // (wip/property-rate-per-100k): its own statement, or a Pool with Property beside WC or GL.
    const lines = gs.setup.activeLines;
    const units = ts.scope === 'Property' || (ts.scope === 'pool' && lines.length === 1 && lines[0] === 'Property')
      ? 'rates per $100,000 of TIV.'
      : ts.scope === 'pool' && lines.includes('Property') ? 'rates per $100 of exposure, Property\'s per $100,000 of TIV.' : 'rates per $100 of exposure.';
    const head = `${POOL} - ${ts.scopeName} - Annual Statement as of 12/31/${ts.years.at(-1)} | Dollars in thousands. Exposure in $M; ${units}`;
    const mine: Page[] = [];
    while (at < pages.length && pages[at].header === head) mine.push(pages[at++]);
    if (mine.length === 0) { out.push(`${ts.scopeName}: no page with its header (next page reads "${pages[at]?.header ?? 'nothing'}")`); continue; }
    // The Market Survey section's pages read by their own lines; the statement's and Decisions' by B to I.
    const survey = mine.filter(isSurveyPage);
    const gotSurvey = survey.flatMap(p => p.lines), wantSurvey = expectedSurveyLines(buildMarketSurveyTable(gs, ts));
    if (JSON.stringify(gotSurvey) !== JSON.stringify(wantSurvey)) {
      const r = wantSurvey.findIndex((w, k) => JSON.stringify(w) !== JSON.stringify(gotSurvey[k]));
      out.push(`${ts.scopeName} Market Survey line ${r + 1}: ${JSON.stringify(gotSurvey[r] ?? null)} ≠ ${JSON.stringify(wantSurvey[r])}`);
    }
    const firstSurvey = mine.findIndex(isSurveyPage);
    if (firstSurvey >= 0 && (mine.slice(firstSurvey, firstSurvey + survey.length).some(p => !isSurveyPage(p))
      || !(mine[firstSurvey + survey.length]?.rows[0]?.[0] === DECISIONS_TITLE))) out.push(`${ts.scopeName}: the Market Survey's pages are not together just before Decisions`);
    const got = mine.filter(p => !isSurveyPage(p)).flatMap(p => p.rows), want = [...expectedRows(ts), ...expectedDecisionRows(buildDecisionsTable(gs, ts))];
    if (got.length !== want.length) out.push(`${ts.scopeName}: ${got.length} rows on its pages, the statement has ${want.length}`);
    want.forEach((w, r) => {
      const g = got[r];
      if (!g) return;
      w.forEach((cell, c) => { if (g[c] !== cell) out.push(`${ts.scopeName} row ${r + 1} (${w[0]}) col ${'BCDEFGHI'[c]}: "${g[c]}" ≠ "${cell}"`); });
    });
    if (mine[0].rows[0]?.[0] !== want[0][0]) out.push(`${ts.scopeName}: does not open its own page with "${want[0][0]}"`);
    // Colour: in the table, a figure is red exactly when it is negative.
    const figures = new Set(want.flatMap(w => w.slice(1)).filter(x => /^-?[\d.,]+%?$/.test(x)));
    for (const p of mine) for (const run of p.runs) {
      if (!figures.has(run.text)) continue;
      const neg = run.text.startsWith('-');
      if (neg !== (run.rgb.toLowerCase() === RED)) out.push(`${ts.scopeName}: "${run.text}" drawn ${run.rgb}, ${neg ? 'a negative not red' : 'red but not negative'}`);
    }
  }
  if (at !== pages.length) out.push(`${pages.length - at} page(s) after the last statement`);
  return out;
}

// ---------------------------------------------------------------------------
console.log('\nthe Annual Statement PDF against the statements');
const games: { name: string; gs: GameState; asOf?: number; everyView?: boolean }[] = [
  { name: 'scenario 1, game start', gs: play('1', 0) },
  { name: 'scenario 1, after three years', gs: play('1', 3) },
  { name: 'STMT7 covered, after two years', gs: play('STMT7', 2, { covered: true }) },
  { name: 'scenario 1 Mid development, after three years', gs: play('1', 3, { development: { WC: 'Mid', GL: 'Mid', Property: 'Mid' } }) },
  { name: 'scenario 1 Mid development, as of year 1', gs: play('1', 3, { development: { WC: 'Mid', GL: 'Mid', Property: 'Mid' } }), asOf: 1 },
  { name: 'scenario 1 WC+GL, after two years', gs: play('1', 2, { lines: ['WC', 'GL'] }), everyView: true },
  { name: 'scenario 1 WC alone, after two years', gs: play('1', 2, { lines: ['WC'] }), everyView: true },
];
games[1].everyView = true;
/**
 * The statements a view's download must hold, from the game's lines (not from
 * statementsForView): a line's alone on its view; on the Pool view the pool's
 * then each line's — the pool's alone when the team writes one line.
 */
const expectedFor = (gs: GameState, view: LineView, asOf?: number): TemplateStatement[] =>
  (view !== 'pool' ? [buildTemplateStatement(gs, view, asOf)]
    : gs.setup.activeLines.length === 1 ? [buildTemplateStatement(gs, 'pool', asOf)] : templateStatements(gs, asOf));
let negatives = 0;
for (const g of games) for (const view of (g.everyView ? ['pool', ...g.gs.setup.activeLines] : ['pool']) as LineView[]) {
  const statements = expectedFor(g.gs, view, g.asOf);
  const bytes = await buildAnnualStatementPdf(g.gs, g.asOf, view);
  const pages = await readPdf(bytes);
  const diffs = await pdfDiffs(bytes, statements, g.gs);
  negatives += pages.flatMap(p => p.runs).filter(r => r.rgb.toLowerCase() === RED).length;
  check(diffs.length === 0, `${g.name}, ${view} view: ${statements.length} sheet(s) (${statements.map(s => s.scopeName).join(', ')}) on ${pages.length} pages, every row and figure the statement's, negatives red`, diffs.slice(0, 3).join(' · '));
}
check(negatives > 0, 'the colour check is exercised: negatives are drawn', `${negatives} red figures`);

console.log('\ncontrols');
{
  const gs = games[1].gs;
  const statements = templateStatements(gs);
  const tables = (sts: TemplateStatement[], g: GameState = gs) => ({
    decisions: sts.map(ts => buildDecisionsTable(g, ts)), surveys: sts.map(ts => buildMarketSurveyTable(g, ts)),
  });
  // One figure off: one column of WC's Contributions Total Net Incurred.
  const off = statements.map(ts => ({ ...ts, figures: Object.fromEntries(Object.entries(ts.figures).map(([k, v]) => [k, [...v]])) }));
  off[1].figures['cy.incurred'][3] = (off[1].figures['cy.incurred'][3] ?? 0) + 7_000;
  const e1 = await pdfDiffs(await buildStatementsPdf(off, POOL, tables(off)), statements, gs);
  check(e1.length > 0, 'control — one figure off (WC, Contributions\' Total Net Incurred): the check fails', e1[0] ?? 'NOTHING FIRED');
  const e2 = await pdfDiffs(await buildStatementsPdf(statements.filter(s => s.scope !== 'GL'), POOL, tables(statements.filter(s => s.scope !== 'GL'))), statements, gs);
  check(e2.length > 0, 'control — a sheet left out (GL): the check fails', e2[0] ?? 'NOTHING FIRED');
  const e3 = await pdfDiffs(await buildStatementsPdf(statements, POOL, { negativeRgb: [0, 0, 0], ...tables(statements) }), statements, gs);
  check(e3.length > 0 && e3.every(e => / drawn /.test(e)), 'control — negatives drawn black: the check fails, on colour alone', e3[0] ?? 'NOTHING FIRED');
  // The wrong set: the Pool view's PDF on a line's view, and a one-line team's Pool PDF with the line's statement too.
  const e4 = await pdfDiffs(await buildAnnualStatementPdf(gs, undefined, 'pool'), expectedFor(gs, 'GL'), gs);
  check(e4.length > 0, 'control — the Pool view\'s PDF taken for the GL view: the check fails', e4[0] ?? 'NOTHING FIRED');
  const one = games[games.length - 1].gs;
  const e5 = await pdfDiffs(await buildStatementsPdf(templateStatements(one), POOL, tables(templateStatements(one), one)), expectedFor(one, 'pool'), one);
  check(e5.length > 0, 'control — a one-line team\'s Pool PDF with the line\'s statement too (the old set): the check fails', e5[0] ?? 'NOTHING FIRED');
  // THE DECISIONS SECTION: left out, and one decision off.
  const e6 = await pdfDiffs(await buildStatementsPdf(statements, POOL, { surveys: tables(statements).surveys }), statements, gs);
  check(e6.length > 0 && !e6.some(e => /Market Survey line/.test(e)), 'control — the Decisions section left out (the Market Survey kept): the check fails', e6[0] ?? 'NOTHING FIRED');
  const offTables = tables(statements).decisions.map(t => ({ ...t, rows: t.rows.map(r => ({ ...r })) }));
  const wcFunding = offTables[1].rows.find(r => r.kind === 'decision' && r.key === 'WC.funding');
  if (wcFunding && wcFunding.kind === 'decision') wcFunding.cells = wcFunding.cells.map((c, k) => (k === 3 ? { text: '99%', format: 'pct0' as const, value: 0.99 } : c));
  const e7 = await pdfDiffs(await buildStatementsPdf(statements, POOL, { ...tables(statements), decisions: offTables }), statements, gs);
  check(e7.length > 0 && e7.some(e => /Funding Level/.test(e)), 'control — one decision off (WC\'s Funding Level in one year): the check fails, on that row', e7[0] ?? 'NOTHING FIRED');
  // THE MARKET SURVEY SECTION (pr/statement-market-survey): left out, and one cell off.
  const e8 = await pdfDiffs(await buildStatementsPdf(statements, POOL, { decisions: tables(statements).decisions }), statements, gs);
  check(e8.length > 0 && e8.some(e => /Market Survey/.test(e)), 'control — the Market Survey section left out: the check fails, on it', e8[0] ?? 'NOTHING FIRED');
  const offSurveys = tables(statements).surveys.map(t => ({ ...t, rows: t.rows.map(r => ({ ...r })) }));
  const r0 = offSurveys[0].rows[0];
  if (r0 && 'ripple' in r0.figures) r0.figures = { ...r0.figures, premiumToSurplus: '9.99' };
  const e9 = await pdfDiffs(await buildStatementsPdf(statements, POOL, { ...tables(statements), surveys: offSurveys }), statements, gs);
  check(e9.length > 0 && e9.some(e => /Market Survey line/.test(e)), 'control — the Market Survey\'s premium to surplus off: the check fails, on that line', e9[0] ?? 'NOTHING FIRED');
}

console.log(failures.length === 0 ? '\nANNUAL STATEMENT PDF PASS' : `\nFAIL — ${failures.length}: ${failures.join('; ')}`);
process.exitCode = failures.length === 0 ? 0 : 1;
