// ============================================================================
// THE ANNUAL STATEMENT AS A PDF — the same statement the page shows and the
// Excel file carries, drawn cell for cell: every section, row label, blank row,
// heading and border (TEMPLATE_ROWS and cellBorders), Prior where the section
// shows it, the five years, the All Years column, each figure as the page writes
// it (figureText), negatives in red, black on white.
//
// The statements of the player's view, in the Excel workbook's order — a line's
// alone on its view; on the Pool view the pool's, then each line the team
// writes (statementsForView) — each starting on a new page,
// landscape Letter. A small header on every page names the pool, the line and
// the year the statement stands at; the footer numbers the pages. The seven
// figure columns fit across at a reading size (9pt), a blank row at half a
// row's height (it only spaces the sections, as on the screen); a statement runs
// onto as many pages as it needs rather than shrinking. A section stays on one page when
// it fits there, and the Reinsurance section breaks only between its Gross,
// Ceded and Net blocks.
//
// ⚠ jsPDF IS LOADED ONLY WHEN THE FILE IS BUILT (a dynamic import, as exceljs is
// for the Excel file), so it is in no page's bundle. The standard Helvetica
// carries no "−" (U+2212), so a negative is written with "-"; it is red either
// way. annual-statement-pdf-check reads a file built here back, page by page,
// against the statements.
// ============================================================================
import {
  ALL_YEARS_LABEL, allYearsCell, cellBorders, figureText, isBlockName, showsPrior, shownFigure, statementsForView,
  STATEMENT_UNITS_TEXT, statementUnitsText, TEMPLATE_ROWS, type TemplateRow, type TemplateStatement,
} from './annualStatementTemplate';
import type { GameState, LineView } from '../types/simulation';
import { buildDecisionsTable, DECISIONS_TITLE, type DecisionsTable } from './statementDecisions';
import {
  buildMarketSurveyTable, MARKET_SURVEY_TITLE, marketSurveyCells, type MarketSurveyStandings, type MarketSurveyTable,
} from './statementMarketSurvey';

/** Landscape Letter, in points. */
export const PDF_PAGE = { width: 792, height: 612 } as const;
const MARGIN_X = 30;
const TOP = 44;            // the table's first row
const BOTTOM = 576;        // no row below this
export const PDF_FONT_SIZE = 9;
export const PDF_ROW_HEIGHT = 11.5;
/** A blank row only spaces the sections, as on the screen: half a row. */
export const PDF_BLANK_HEIGHT = 6;
const heightOf = (i: number, rows: readonly TemplateRow[] = TEMPLATE_ROWS) => (rows[i].kind === 'blank' ? PDF_BLANK_HEIGHT : PDF_ROW_HEIGHT);
const HEADER_FONT_SIZE = 8;
/** Column B (labels), then the seven figure columns C to I — Prior, the five years, All Years — 732pt across. */
const LABEL_WIDTH = 228;
const FIGURE_WIDTH = 72;
const INDENT = 18;
const PAD = 3;
const RED: [number, number, number] = [220, 38, 38];

/** Page header text: the pool, the line, the year the statement stands at. */
export const pdfHeaderText = (poolName: string, ts: TemplateStatement) =>
  `${poolName} - ${ts.scopeName} - Annual Statement as of 12/31/${ts.years.at(-1) ?? ''}`;
/** The units line, by statement (statementUnitsText): Property's rate per $100,000 of TIV where it is shown. */
export const PDF_UNITS_TEXT = STATEMENT_UNITS_TEXT;
export const pdfFooterText = (page: number, pages: number) => `Page ${page} of ${pages}`;
/** A figure as the PDF writes it: the page's text, with "-" for "−" (Helvetica has no U+2212). */
export const pdfFigureText = (text: string) => text.replace(/−/g, '-');

const yearEnd = (calendarYear: number) => `12/31/${String(calendarYear % 100).padStart(2, '0')}`;
const colX = (c: number) => (c === 2 ? MARGIN_X : MARGIN_X + LABEL_WIDTH + (c - 3) * FIGURE_WIDTH); // B = 2 … I = 9
const colW = (c: number) => (c === 2 ? LABEL_WIDTH : FIGURE_WIDTH);

/** One cell's text as the PDF writes it, column c (B = 2 … I = 9) of statement row i; '' for none. */
export function pdfCellText(row: TemplateRow, i: number, c: number, ts: TemplateStatement): string {
  if (c === 2) return row.kind === 'blank' ? '' : row.label.trim();
  if (row.kind === 'header') {
    if (c === 3) return showsPrior(i, ts.rows) ? 'Prior' : '';
    if (c === 9) return row.allYears ? ALL_YEARS_LABEL : '';
    const y = ts.years[c - 4];
    return row.dates ? yearEnd(y) : String(y);
  }
  if (row.kind !== 'figure') return '';
  if (c === 9) {
    const t = allYearsCell(row, i, ts);
    return t === undefined ? '' : pdfFigureText(figureText(t, row.format));
  }
  const x = shownFigure(row, i, c - 3, ts);
  return x === undefined ? '' : pdfFigureText(figureText(x, row.format));
}

/**
 * The statement's rows in units that stay on one page where they fit: each
 * section from its title, the Reinsurance section cut at its blocks.
 */
function units(rows: readonly TemplateRow[]): number[][] {
  const out: number[][] = [[]];
  let inReinsurance = false;
  rows.forEach((row, i) => {
    if (row.kind === 'title') { inReinsurance = row.label.trim().startsWith('Reinsurance'); out.push([]); }
    else if (inReinsurance && row.kind === 'header' && isBlockName(row.label) && out[out.length - 1].some(j => rows[j].kind === 'header')) out.push([]);
    out[out.length - 1].push(i);
  });
  return out.filter(u => u.length > 0);
}

/**
 * Each page's statement rows, for one statement: whole units where they fit, a
 * unit taller than a page row by row. `rows` is the statement's (ts.rows):
 * TEMPLATE_ROWS, or ADMIN_SPLIT_ROWS in a New-version market room.
 */
export function pdfPagePlan(rows: readonly TemplateRow[] = TEMPLATE_ROWS): number[][] {
  const room = BOTTOM - TOP;
  const pages: number[][] = [[]];
  let used = 0;
  const heightOf_ = (i: number) => heightOf(i, rows);
  const height = (us: number[]) => us.reduce((t, i) => t + heightOf_(i), 0);
  for (const u of units(rows)) {
    // A unit that does not fit in what is left of the page starts a new one.
    if (used + height(u) > room && pages[pages.length - 1].length > 0) { pages.push([]); used = 0; }
    for (const i of u) {
      if (used + heightOf_(i) > room) { pages.push([]); used = 0; }
      // A blank row that would open a page adds nothing there.
      if (pages[pages.length - 1].length === 0 && rows[i].kind === 'blank') continue;
      pages[pages.length - 1].push(i);
      used += heightOf_(i);
    }
  }
  return pages.filter(p => p.length > 0);
}

type Doc = InstanceType<typeof import('jspdf').jsPDF>;

function drawRow(doc: Doc, row: TemplateRow, i: number, y: number, ts: TemplateStatement, red: [number, number, number]) {
  const h = heightOf(i, ts.rows);
  // Lines first, as the template draws them: each cell's own sides, thin.
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.5);
  for (let c = 2; c <= 9; c++) {
    const s = cellBorders(i, c, ts.rows), x = colX(c), w = colW(c);
    if (s.includes('L')) doc.line(x, y, x, y + h);
    if (s.includes('R')) doc.line(x + w, y, x + w, y + h);
    if (s.includes('T')) doc.line(x, y, x + w, y);
    if (s.includes('B')) doc.line(x, y + h, x + w, y + h);
  }
  const base = y + h - 3;
  const bold = row.kind === 'title' || row.kind === 'header';
  for (let c = 2; c <= 9; c++) {
    const text = pdfCellText(row, i, c, ts);
    if (!text) continue;
    doc.setFont('helvetica', bold ? 'bold' : row.kind === 'note' ? 'italic' : 'normal');
    doc.setTextColor(...(row.kind === 'figure' && c > 2 && text.startsWith('-') ? red : [0, 0, 0] as [number, number, number]));
    const x = colX(c), w = colW(c);
    if (c === 2) {
      // Labels on the left, a sub-item indented; a header's label on the right,
      // as the page draws it — but the Reinsurance blocks' names, on the left.
      if (row.kind === 'header' && !isBlockName(row.label)) doc.text(text, x + w - PAD, base, { align: 'right' });
      else doc.text(text, x + PAD + (row.kind !== 'title' && row.kind !== 'blank' && /^\s/.test(row.label) ? INDENT : 0), base);
    } else if (row.kind === 'header') doc.text(text, x + w / 2, base, { align: 'center' });
    else doc.text(text, x + w - PAD, base, { align: 'right' });
  }
}

/** The Decisions section's rows as the PDF lays them out: its title, the header, then each row. */
export type PdfDecisionLine =
  | { kind: 'title' }
  | { kind: 'header' }
  | { kind: 'row'; n: number };
/** Each page's Decisions lines, for one statement: the title and header open the section, and open every page it runs onto. */
export function pdfDecisionsPlan(table: DecisionsTable): PdfDecisionLine[][] {
  const per = Math.floor((BOTTOM - TOP) / PDF_ROW_HEIGHT) - 2;
  const pages: PdfDecisionLine[][] = [];
  for (let n = 0; n < table.rows.length || pages.length === 0; n += per) {
    pages.push([{ kind: 'title' }, { kind: 'header' }, ...table.rows.slice(n, n + per).map((_, k) => ({ kind: 'row' as const, n: n + k }))]);
  }
  return pages;
}
/** One Decisions cell's text, column c (B = 2 … I = 9), as the PDF writes it. */
export function pdfDecisionCellText(table: DecisionsTable, line: PdfDecisionLine, c: number): string {
  if (line.kind === 'title') return c === 2 ? DECISIONS_TITLE : '';
  if (line.kind === 'header') return c === 2 ? 'Program Year:' : c >= 4 && c <= 8 ? String(table.years[c - 4] ?? '') : '';
  const row = table.rows[line.n];
  if (row.kind === 'heading') return c === 2 ? row.label : '';
  if (c === 2) return row.label;
  if (c === 9) return '';
  return pdfFigureText(row.cells[c - 3]?.text ?? '');
}

function drawDecisions(doc: Doc, table: DecisionsTable, lines: PdfDecisionLine[], red: [number, number, number]) {
  let y = TOP;
  lines.forEach((line, k) => {
    const h = PDF_ROW_HEIGHT;
    const lastRow = k === lines.length - 1;
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.5);
    if (line.kind !== 'title') {
      for (let c = 2; c <= 9; c++) {
        const x = colX(c), w = colW(c);
        doc.line(x, y, x, y + h);
        doc.line(x + w, y, x + w, y + h);
        if (line.kind === 'header') { doc.line(x, y, x + w, y); doc.line(x, y + h, x + w, y + h); }
        if (lastRow) doc.line(x, y + h, x + w, y + h);
      }
    }
    const base = y + h - 3;
    const row = line.kind === 'row' ? table.rows[line.n] : null;
    for (let c = 2; c <= 9; c++) {
      const text = pdfDecisionCellText(table, line, c);
      if (!text) continue;
      const bold = line.kind !== 'row' || row?.kind === 'heading';
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.setTextColor(...(c > 2 && text.startsWith('-') ? red : [0, 0, 0] as [number, number, number]));
      const x = colX(c), w = colW(c);
      // A cover's name can be wider than its column: drawn smaller to fit, never cut.
      const size = Math.min(PDF_FONT_SIZE, PDF_FONT_SIZE * (w - 2 * PAD) / Math.max(1, doc.getTextWidth(text)));
      doc.setFontSize(size);
      if (c === 2) {
        if (line.kind === 'header') doc.text(text, x + w - PAD, base, { align: 'right' });
        else doc.text(text, x + PAD + (row?.kind === 'decision' ? INDENT : 0), base);
      } else if (line.kind === 'header') doc.text(text, x + w / 2, base, { align: 'center' });
      else doc.text(text, x + w - PAD, base, { align: 'right' });
      doc.setFontSize(PDF_FONT_SIZE);
    }
    y += h;
  });
}

/**
 * THE MARKET SURVEY SECTION'S EIGHT COLUMNS, 732pt across as the statement's
 * eight: Team, Ripple Ranking, Premium to surplus, Rate, Admin expense,
 * Combined ratio, Net surplus, Market share. The Team number column is gone
 * (pr/market-survey-order); its 56pt went to the team's name.
 */
export const PDF_SURVEY_WIDTHS = [184, 56, 66, 144, 66, 84, 70, 62] as const;
const surveyX = (k: number) => MARGIN_X + PDF_SURVEY_WIDTHS.slice(0, k).reduce((a, b) => a + b, 0);

/** The Market Survey section's lines as the PDF lays them out: its title, the header, each team, the note. */
export type PdfSurveyLine = { kind: 'title' } | { kind: 'header' } | { kind: 'row'; n: number } | { kind: 'note'; text: string };
/** Each page's Market Survey lines: the title and header open the section, and every page it runs onto. */
export function pdfSurveyPlan(table: MarketSurveyTable): PdfSurveyLine[][] {
  if (table.note) return [[{ kind: 'title' }, { kind: 'note', text: table.note }, { kind: 'note', text: table.footnote }]];
  const per = Math.floor((BOTTOM - TOP) / PDF_ROW_HEIGHT) - 3; // the title, the header and the note
  const pages: PdfSurveyLine[][] = [];
  for (let n = 0; n < table.rows.length || pages.length === 0; n += per) {
    pages.push([{ kind: 'title' }, { kind: 'header' }, ...table.rows.slice(n, n + per).map((_, k) => ({ kind: 'row' as const, n: n + k }))]);
  }
  pages[pages.length - 1].push({ kind: 'note', text: table.footnote });
  if (table.shareNote) pages[pages.length - 1].push({ kind: 'note', text: table.shareNote });
  return pages;
}
/** One Market Survey cell's text, column k (0 = Team … 7 = Market share), as the PDF writes it; the rate's lines joined. */
export function pdfSurveyCellText(table: MarketSurveyTable, line: PdfSurveyLine, k: number): string {
  if (line.kind === 'title') return k === 0 ? `${MARKET_SURVEY_TITLE} - ${table.scopeName}` : k === 7 ? table.yearText : '';
  if (line.kind === 'note') return k === 0 ? pdfFigureText(line.text) : '';
  if (line.kind === 'header') return table.heads[k];
  return pdfFigureText(marketSurveyCells(table.rows[line.n], ' · ')[k]);
}

function drawMarketSurvey(doc: Doc, table: MarketSurveyTable, lines: PdfSurveyLine[], red: [number, number, number]) {
  let y = TOP;
  const tableLines = lines.filter(l => l.kind === 'header' || l.kind === 'row');
  lines.forEach(line => {
    const h = PDF_ROW_HEIGHT;
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.5);
    const lastRow = line.kind === 'row' && line === tableLines[tableLines.length - 1];
    if (line.kind === 'header' || line.kind === 'row') {
      for (let k = 0; k < PDF_SURVEY_WIDTHS.length; k++) {
        const x = surveyX(k), w = PDF_SURVEY_WIDTHS[k];
        doc.line(x, y, x, y + h);
        doc.line(x + w, y, x + w, y + h);
        if (line.kind === 'header') { doc.line(x, y, x + w, y); doc.line(x, y + h, x + w, y + h); }
        if (lastRow) doc.line(x, y + h, x + w, y + h);
      }
    }
    const base = y + h - 3;
    const row = line.kind === 'row' ? table.rows[line.n] : null;
    const words = !!row && ('absent' in row.figures || 'pending' in row.figures);
    for (let k = 0; k < PDF_SURVEY_WIDTHS.length; k++) {
      const text = pdfSurveyCellText(table, line, k);
      if (!text) continue;
      const bold = line.kind === 'title' || line.kind === 'header' || !!row?.own;
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.setTextColor(...(k === 6 && row?.surplus !== undefined && row.surplus < 0 ? red : [0, 0, 0] as [number, number, number]));
      const x = surveyX(k);
      // The title, a note and a team's words run across the row; every other cell keeps to its column, drawn smaller to fit, never cut.
      const across = line.kind === 'title' || line.kind === 'note' || (words && k === 1);
      const w = across ? PDF_PAGE.width - 2 * MARGIN_X - (x - MARGIN_X) : PDF_SURVEY_WIDTHS[k];
      const size = Math.min(PDF_FONT_SIZE, PDF_FONT_SIZE * (w - 2 * PAD) / Math.max(1, doc.getTextWidth(text)));
      doc.setFontSize(across ? Math.min(PDF_FONT_SIZE, size) : size);
      if (k < 1 || across) doc.text(text, x + PAD, base);
      else doc.text(text, x + w - PAD, base, { align: 'right' });
      doc.setFontSize(PDF_FONT_SIZE);
    }
    y += h;
  });
}

/**
 * The PDF of these statements, one after another, each from a new page.
 * `negativeRgb` is the negatives' colour — red; only annual-statement-pdf-check's
 * control passes another, to prove the check reads it.
 */
export async function buildStatementsPdf(statements: TemplateStatement[], poolName: string,
  { negativeRgb = RED, decisions = [], surveys = [] }: {
    negativeRgb?: [number, number, number]; decisions?: DecisionsTable[]; surveys?: MarketSurveyTable[];
  } = {}): Promise<ArrayBuffer> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'letter', compress: true });
  doc.setProperties({ title: `Annual Statement - ${poolName}` });
  doc.setFontSize(PDF_FONT_SIZE);
  let first = true;
  const headers: string[] = [];
  const units: string[] = [];
  for (const ts of statements) {
    for (const rows of pdfPagePlan(ts.rows)) {
      if (!first) doc.addPage('letter', 'landscape');
      first = false;
      headers.push(pdfHeaderText(poolName, ts)); units.push(statementUnitsText(ts));
      let y = TOP;
      for (const i of rows) { drawRow(doc, ts.rows[i], i, y, ts, negativeRgb); y += heightOf(i, ts.rows); }
    }
    // The statement's Market Survey section, from a new page, after its last.
    const survey = surveys[statements.indexOf(ts)];
    if (survey) {
      for (const lines of pdfSurveyPlan(survey)) {
        doc.addPage('letter', 'landscape');
        headers.push(pdfHeaderText(poolName, ts)); units.push(statementUnitsText(ts));
        drawMarketSurvey(doc, survey, lines, negativeRgb);
      }
    }
    // The statement's Decisions section, from a new page, after its last.
    const table = decisions[statements.indexOf(ts)];
    if (table) {
      for (const lines of pdfDecisionsPlan(table)) {
        doc.addPage('letter', 'landscape');
        headers.push(pdfHeaderText(poolName, ts)); units.push(statementUnitsText(ts));
        drawDecisions(doc, table, lines, negativeRgb);
      }
    }
  }
  // Every page's header and footer, once the page count is known.
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(HEADER_FONT_SIZE);
    doc.setTextColor(0, 0, 0);
    doc.text(headers[p - 1], MARGIN_X, 26);
    doc.text(units[p - 1], PDF_PAGE.width - MARGIN_X, 26, { align: 'right' });
    doc.text(pdfFooterText(p, pages), PDF_PAGE.width / 2, PDF_PAGE.height - 16, { align: 'center' });
    doc.setFontSize(PDF_FONT_SIZE);
  }
  return doc.output('arraybuffer');
}

/**
 * The Annual Statement PDF a player downloads for a view, as of a year (the
 * latest by default): the statements the view's download holds
 * (statementsForView) — a line's alone on its view; the pool's, then each
 * line's, on the Pool view.
 */
export async function buildAnnualStatementPdf(
  gs: GameState, asOfYear?: number, view: LineView = 'pool',
  /** A hosted game's standings for the Market Survey section (utils/statementMarketSurvey); absent, the player's own pool. */
  standings?: MarketSurveyStandings,
): Promise<ArrayBuffer> {
  const statements = statementsForView(gs, view, asOfYear);
  return buildStatementsPdf(statements, gs.setup.poolName, {
    decisions: statements.map(ts => buildDecisionsTable(gs, ts)),
    surveys: statements.map(ts => buildMarketSurveyTable(gs, ts, standings)),
  });
}
