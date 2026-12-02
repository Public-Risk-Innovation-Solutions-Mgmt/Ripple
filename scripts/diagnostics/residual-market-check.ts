// ============================================================================
// THE RESIDUAL MARKET MODEL, RECOMPUTED INDEPENDENTLY (pr/residual-market;
// pricingParameters.ts RESIDUAL_MARKET, utils/market/marketStep.ts, utils/
// marketModel.ts, utils/bookUnderwriting.ts).
//
//   npx tsx scripts/diagnostics/residual-market-check.ts
//
// 1. THE BRIEF'S VALUES, AS LITERALS HERE: exposure trend WC 3% / GL 3% /
//    Property 4%; loss trend per unit 2.9% / 6.85% / 2.9%; the RM at 1.10; the
//    second exit above 7.5% over the room's average, 40 × (gap − 7.5%)², capped
//    at 25%; Standard the default. The parameters file must carry exactly these.
// 2. THE LOSS TREND, PER MODEL: every reader of the per-unit trend — the booked
//    cost level, the WC / GL / Property claim engines' severity trend, pricing's
//    loss-cost trend, the shocks' cost — reads 2.9% / 6.85% / 2.9% inside a
//    Residual market game and 4% / 8% / 5% outside it, with no cache handing one
//    model's figure to the other (interleaved reads agree).
// 3. A REAL RESIDUAL MARKET ROOM AT MEDIUM AND AT HIGH (localStorage transport,
//    three lines, four years; six teams on real games — 45% / Expected / 65% /
//    80% / 95% funding and one that never locks; a Large Member Withdrawal in
//    year 1, which withdraws in year 2). Every team posts what its game strikes.
//    a. Every stored year carries the model and its residual market; the room
//       view says Residual market; market share counts the teams only.
//    b. EVERY FIELD of every stored year — every team's result and the RM — is
//       equal (1e-9) to a SECOND IMPLEMENTATION written here from the brief:
//       the New step (from market-new-version-check's brief), with the books
//       grown by the exposure trend, no outside supply, the second exit at the
//       leaver quality, the RM filling leftover appetite at 1.10 and taking the
//       non-renewed and withdrawn members.
//    c. The second exit, read off the stored inputs: min(25%, 40 × (gap above
//       the room's average − 7.5%)²) for a team above 7.5%, 0 otherwise; it
//       fires on the 95% team and on no team within 7.5% of the average.
//    d. Unplaced pairwise leavers stay: pairwise leavers out = leavers taken in.
//    e. The RM: end = start + withdrawn + second exit − drawn + dropped; next
//       year's start = this end × (1 + trend); what teams took from it is all
//       their outside intake (no outside supply); the withdrawn members reach it
//       the year after the withdrawal.
//    f. THE ENGINE GROWS THE BOOK: each team-line-year's book after the year is
//       ((before × (1 + trend)) × (1 − left) + intake) × (1 − non-renewal) ×
//       (1 − withdrawal); the year-1 book grows from the 2026 book.
//    g. THE PRE-GAME: the Residual market game's history book over the Standard
//       game's is (1 + trend)^year (2026 equal: the history ends on today's
//       book); the Standard game's history is untouched.
// 4. A STANDARD ROOM: no model and no residual market stored; its teams' games
//    carry no model.
//
// CONTROLS, each of which must fail: the recompute without the exposure trend;
// with the outside supply back; with the second exit at 5% or at k 30; with the
// RM at 1.00; with unplaced leavers sent to the RM; the engine's book without
// the trend; the loss trend read as Standard's; the pre-game without the
// deflation; a parameters table with k 30.
// ============================================================================
import type { CoverageLine, GameState } from '../../src/types/simulation';
import type { MarketTeamLineResult, StoredMarketYear } from '../../src/session/contract';

class MemoryStorage {
  private map = new Map<string, string>();
  get length(): number { return this.map.size; }
  clear(): void { this.map.clear(); }
  getItem(k: string): string | null { return this.map.has(k) ? this.map.get(k)! : null; }
  setItem(k: string, v: string): void { this.map.set(k, String(v)); }
  removeItem(k: string): void { this.map.delete(k); }
  key(i: number): string | null { return [...this.map.keys()][i] ?? null; }
}
(globalThis as unknown as { localStorage: unknown }).localStorage = new MemoryStorage();
Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true });

let passed = 0, failed = 0;
function ok(cond: boolean, label: string, detail = '') {
  if (cond) { passed++; console.log(`  OK    ${label}`); } else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}
function control(label: string, problems: number) {
  ok(problems > 0, `control: ${label}`, problems > 0 ? '' : 'the broken form passed');
  if (problems > 0) console.log(`          (${problems} problem(s) when broken)`);
}

type Level = 'medium' | 'high';
const LINES: CoverageLine[] = ['WC', 'GL', 'Property'];

// ============================================================================
// THE BRIEF'S VALUES — literals, not read from the parameters file.
// ============================================================================
const BRIEF_RM = {
  exposureTrend: { WC: 0.03, GL: 0.03, Property: 0.04 } as Record<CoverageLine, number>,
  lossTrend: { WC: 0.029, GL: 0.0685, Property: 0.029 } as Record<CoverageLine, number>,
  standardTrend: { WC: 0.04, GL: 0.08, Property: 0.05 } as Record<CoverageLine, number>,
  rmRisk: 1.10,
  exit: { threshold: 0.075, k: 40, cap: 0.25 },
};
/** The New version's levels a room created now plays (scale 2), from market-new-version-check's brief. */
const BRIEF_NEW = {
  medium: { k: { WC: 1.650, GL: 1.700, Property: 1.697 } as Record<CoverageLine, number>, mean: 0.70, cap: 0.225, fade: 0.30, power: 1.5 },
  high: { k: { WC: 2.100, GL: 2.163, Property: 2.160 } as Record<CoverageLine, number>, mean: 0.65, cap: 0.25, fade: 0.25, power: 1.75 },
} as const;
const BRIEF_INTAKE = 0.95;

// ============================================================================
// THE SECOND IMPLEMENTATION — from the brief, not from marketStep.ts.
// ============================================================================
function draws(key: string): () => number {
  let h = 0x811c9dc5;
  for (const ch of key) { h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193); }
  let s = h >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 2 ** 32;
  };
}
const MIX = [0.05, 0.20, 0.50, 0.20, 0.05];
const RAW = [0.60, 0.80, 1.00, 1.25, 1.60];
const RAW_AVG = RAW.reduce((s, b, i) => s + b * MIX[i], 0);
function widened(m: number): number[] {
  const p = RAW.map(r => (r / RAW_AVG) ** m);
  const avg = p.reduce((s, r, i) => s + r * MIX[i], 0);
  return p.map(r => r / avg);
}
const avgOf = (mix: number[], risks: number[]) => mix.reduce((s, p, i) => s + p * risks[i], 0);
const tiltedMix = (theta: number, risks: number[]) => {
  const w = MIX.map((p, i) => p * Math.exp(-theta * risks[i]));
  const t = w.reduce((a, b) => a + b, 0);
  return w.map(x => x / t);
};
function thetaAt(target: number, risks: number[]): number {
  let a = -200, b = 200;
  for (let i = 0; i < 200; i++) { const m = (a + b) / 2; if (avgOf(tiltedMix(m, risks), risks) > target) a = m; else b = m; }
  return (a + b) / 2;
}
const bucketOf = (mix: number[], u: number) => { let c = 0; for (let i = 0; i < mix.length; i++) { c += mix[i]; if (u < c) return i; } return mix.length - 1; };
function share(n: number, w: number[], rnd: () => number): number[] {
  const tot = w.reduce((a, b) => a + b, 0);
  const q = w.map(x => (tot > 0 ? (x / tot) * n : 0));
  const c = q.map(Math.floor);
  const tie = w.map(() => rnd());
  const idx = w.map((_, j) => j).filter(j => w[j] > 0).sort((a, b) => (q[b] - c[b]) - (q[a] - c[a]) || tie[a] - tie[b]);
  let left = n - c.reduce((a, b) => a + b, 0);
  for (const j of idx) { if (left <= 0) break; c[j]++; left--; }
  return c;
}
const taperWeight = (rate: number, avgRate: number) => {
  const over = rate / avgRate - 1;
  return over <= 0 ? 1 : Math.max(0, 1 - over / 0.20);
};

/** What the recompute plays on — the brief, or (controls) one thing broken. */
interface R {
  grow: boolean; supply: boolean; exitT: number; exitK: number; exitCap: number; rmRisk: number; unplacedToRm: boolean;
}
const BRIEF_R: R = { grow: true, supply: false, exitT: BRIEF_RM.exit.threshold, exitK: BRIEF_RM.exit.k, exitCap: BRIEF_RM.exit.cap, rmRisk: BRIEF_RM.rmRisk, unplacedToRm: false };

interface LineIn { rate: number; book: number; bookRisk: number; newMembers: number; nonRenewal: number }
interface RmYear { start: number; inWithdrawn: number; inSecondExit: number; drawn: number; inDropped: number; end: number }

function recomputeLine(level: Level, r: R, seed: string, year: number, line: CoverageLine, teams: { key: string; x: LineIn }[],
  rmLast: number, withdrawnLast: number) {
  const p = BRIEF_NEW[level];
  const risks = widened(p.power);
  const N = teams.length;
  const k = p.k[line];
  const g = r.grow ? BRIEF_RM.exposureTrend[line] : 0;
  const rate = teams.map(t => t.x.rate), book = teams.map(t => t.x.book * (1 + g));
  const risk0 = teams.map(t => 1 + (t.x.bookRisk - 1) * (1 - p.fade));
  const gapPull = (i: number, j: number) => { const gg = rate[i] / rate[j] - 1; return i !== j && gg > 0.01 ? k * (gg - 0.01) ** 2 : 0; };
  const leaverMix = (gap: number) => tiltedMix(thetaAt(p.mean, risks) * Math.min(1, Math.max(0, (gap - 0.01) / (0.10 - 0.01))), risks);
  const cheapestFirst = teams.map((_, j) => j).sort((a, b) => rate[a] - rate[b] || teams[a].key.localeCompare(teams[b].key));
  const room = teams.map((t, j) => Math.max(0, t.x.newMembers) * book[j]);
  const appetite = [...room];
  const z = () => Array(N).fill(0) as number[];
  const out = z(), outRisk = z(), willing = z(), good = z(), goodRisk = z(), outside = z(), outsideRisk = z(), exitShare = z();
  const rmStart = rmLast * (1 + g);
  let rm = rmStart + withdrawnLast;
  type M = { from: number; e: number; risk: number; to: number };
  const leavers: M[] = [];
  if (N > 1) for (let i = 0; i < N; i++) {
    const pulls = rate.map((_, j) => gapPull(i, j));
    const tot = pulls.reduce((a, b) => a + b, 0);
    if (tot <= 0) continue;
    const spread = 1 + 0.20 * (2 * draws(`${seed}|n|${teams[i].key}|${line}|${year}`)() - 1);
    const f = Math.min(p.cap, tot * 4 / (N - 1) * spread);
    const n = Math.max(1, Math.round(f * 100));
    const rnd = draws(`${seed}|${teams[i].key}|${line}|${year}`);
    const cnt = share(n, pulls, rnd);
    for (let j = 0; j < N; j++) for (let q = 0; q < cnt[j]; q++) {
      leavers.push({ from: i, e: f * book[i] / n, risk: risk0[i] * risks[bucketOf(leaverMix(rate[i] / rate[j] - 1), rnd())], to: -1 });
    }
    willing[i] = f;
  }
  const take = (j: number, m: M) => { if (m.to < 0 && m.e <= room[j] + 1e-9) { m.to = j; room[j] -= m.e; return true; } return false; };
  for (let round = 0; round < 50; round++) {
    const asking: M[][] = teams.map(() => []);
    for (let i = 0; i < N; i++) {
      const left = leavers.filter(m => m.from === i && m.to < 0).sort((a, b) => a.risk - b.risk);
      const to = teams.map((_, j) => j).filter(j => gapPull(i, j) > 0 && room[j] > 1e-9);
      if (!left.length || !to.length) continue;
      const cnt = share(left.length, to.map(j => gapPull(i, j)), draws(`${seed}|ask|${teams[i].key}|${line}|${year}|${round}`));
      const order = to.map((j, q) => ({ j, c: cnt[q] })).sort((a, b) => rate[a.j] - rate[b.j] || teams[a.j].key.localeCompare(teams[b.j].key));
      let q0 = 0;
      for (const { j, c } of order) for (let q = 0; q < c; q++) asking[j].push(left[q0++]);
    }
    let moved = false;
    for (const j of cheapestFirst) for (const m of asking[j].sort((a, b) => a.risk - b.risk)) moved = take(j, m) || moved;
    if (!moved) break;
  }
  const avgRate = rate.reduce((a, b) => a + b, 0) / N;
  // (control) unplaced leavers of a team 10%+ above the average to the RM — the tested version C, not the brief
  let unplaced = 0;
  if (r.unplacedToRm) for (const m of leavers) if (m.to === -1 && rate[m.from] >= avgRate * 1.10) { m.to = -2; out[m.from] += m.e; outRisk[m.from] += m.e * m.risk; unplaced += m.e; }
  rm += unplaced;
  for (const m of leavers) if (m.to >= 0) { out[m.from] += m.e; outRisk[m.from] += m.e * m.risk; good[m.to] += m.e; goodRisk[m.to] += m.e * BRIEF_INTAKE; }
  // the second exit
  let inSecondExit = 0;
  for (let i = 0; i < N; i++) {
    const gap = rate[i] / avgRate - 1;
    if (gap <= r.exitT) continue;
    const f = Math.min(r.exitCap, r.exitK * (gap - r.exitT) ** 2);
    const n = Math.max(1, Math.round(f * 100));
    const e = f * book[i] / n;
    const rnd = draws(`${seed}|exit|${teams[i].key}|${line}|${year}`);
    const mix = leaverMix(gap);
    for (let q = 0; q < n; q++) { out[i] += e; outRisk[i] += e * risk0[i] * risks[bucketOf(mix, rnd())]; }
    exitShare[i] = f; inSecondExit += f * book[i];
  }
  rm += inSecondExit;
  // what fills the leftover appetite: the RM (the brief) — or, as a control, today's 2% outside supply
  const roomBook = book.reduce((a, b) => a + b, 0);
  const supply = r.supply ? 0.02 * roomBook : rm;
  const nNew = Math.round(supply / (roomBook / N / 100));
  let drawnOut = 0;
  if (nNew > 0) {
    const w = rate.map(x => taperWeight(x, avgRate));
    const intake = z();
    const filled = new Set<number>();
    const cand = teams.map((_, j) => j).filter(j => w[j] > 0 && room[j] > 1e-9);
    for (;;) {
      const free = cand.filter(j => !filled.has(j));
      const rest = supply - [...filled].reduce((a, j) => a + room[j], 0);
      const W = free.reduce((a, j) => a + w[j], 0);
      const over = free.filter(j => W > 0 && rest * w[j] / W > room[j] + 1e-12);
      if (!over.length) { for (const j of free) intake[j] = W > 0 ? rest * w[j] / W : 0; break; }
      for (const j of over) filled.add(j);
    }
    for (const j of filled) intake[j] = room[j];
    for (let j = 0; j < N; j++) { outside[j] += intake[j]; outsideRisk[j] += intake[j] * r.rmRisk; room[j] -= intake[j]; drawnOut += intake[j]; }
  }
  if (!r.supply) rm -= drawnOut;
  const dropped = z();
  let inDropped = 0;
  for (let i = 0; i < N; i++) {
    const a1 = Math.max(0, teams[i].x.nonRenewal);
    if (a1 > 0) { dropped[i] = a1 * (book[i] - out[i] + good[i] + outside[i]); inDropped += dropped[i]; }
  }
  const res: Record<string, MarketTeamLineResult> = {};
  for (let i = 0; i < N; i++) {
    const after = book[i] - out[i] + good[i] + outside[i];
    const mass = risk0[i] * book[i] - outRisk[i] + goodRisk[i] + outsideRisk[i];
    res[teams[i].key] = {
      bookRiskBefore: risk0[i], willingShare: willing[i], leftShare: book[i] > 0 ? out[i] / book[i] : 0, outExposure: out[i],
      inGood: good[i], inOutside: outside[i], inDropped: 0,
      qualityGood: good[i] > 0 ? goodRisk[i] / good[i] : null, qualityOutside: outside[i] > 0 ? outsideRisk[i] / outside[i] : null,
      qualityDropped: null, qualityLeft: out[i] > 0 ? outRisk[i] / out[i] / risk0[i] : null,
      appetite: appetite[i], droppedExposure: dropped[i], droppedTaken: 0, bookAfter: after,
      bookRisk: after > 0 ? mass / after : 1, engineNonRenewal: after > 0 ? dropped[i] / after : 0,
      secondExitShare: exitShare[i],
    };
  }
  const rmYear: RmYear = { start: rmStart, inWithdrawn: withdrawnLast, inSecondExit: inSecondExit + unplaced, drawn: drawnOut,
    inDropped, end: rm + inDropped };
  return { res, rmYear };
}

function recomputeYear(level: Level, r: R, code: string, seed: string, s: StoredMarketYear, prev: StoredMarketYear | undefined) {
  const result: StoredMarketYear['result'] = {};
  const rm: Partial<Record<CoverageLine, RmYear>> = {};
  const names = Object.keys(s.inputs).sort((a, b) => s.inputs[a].teamNumber - s.inputs[b].teamNumber);
  for (const n of names) result[n] = {};
  for (const line of LINES) {
    const ts = names.filter(n => (s.inputs[n].byLine[line]?.book ?? 0) > 0).map(n => {
      const l = s.inputs[n].byLine[line]!;
      return { name: n, key: `T${s.inputs[n].teamNumber}`, x: { ...l, bookRisk: prev?.result[n]?.[line]?.bookRisk ?? 1 } };
    });
    if (!ts.length) continue;
    // Last year's withdrawn members: each team's book short of where last year's result left it after its drop.
    let withdrawn = 0;
    for (const n of names) {
      const pr = prev?.result[n]?.[line], now = s.inputs[n].byLine[line];
      if (!pr || !now) continue;
      const short = pr.bookAfter * (1 - pr.engineNonRenewal) - now.book;
      if (short > 1e-9 * Math.max(1, now.book)) withdrawn += short;
    }
    const { res, rmYear } = recomputeLine(level, r, `${code}|${seed}`, s.year, line, ts, prev?.rm?.[line]?.end ?? 0, withdrawn);
    for (const t of ts) result[t.name][line] = res[t.key];
    rm[line] = rmYear;
  }
  return { result, rm };
}

const near = (x: unknown, y: unknown) => (x === null || y === null || x === undefined || y === undefined)
  ? x === y : Math.abs((x as number) - (y as number)) <= 1e-9 * Math.max(1, Math.abs(x as number));
function differences(s: StoredMarketYear, got: ReturnType<typeof recomputeYear>): string[] {
  const out: string[] = [];
  for (const n of new Set([...Object.keys(s.result), ...Object.keys(got.result)])) for (const line of LINES) {
    const x = s.result[n]?.[line], y = got.result[n]?.[line];
    if (!x && !y) continue;
    if (!x || !y) { out.push(`${n} ${line}: present in one only`); continue; }
    for (const f of new Set([...Object.keys(x), ...Object.keys(y)]) as Set<keyof MarketTeamLineResult>) {
      if (!near(x[f], y[f])) out.push(`y${s.year} ${n} ${line} ${f}: ${x[f]} vs ${y[f]}`);
    }
  }
  for (const line of LINES) {
    const a = s.rm?.[line], b = got.rm[line];
    if (!a || !b) { out.push(`y${s.year} RM ${line}: missing`); continue; }
    for (const f of Object.keys(b) as (keyof RmYear)[]) if (!near(a[f], b[f])) out.push(`y${s.year} RM ${line} ${f}: ${a[f]} vs ${b[f]}`);
  }
  return out;
}

(async () => {
  const P = await import('../../src/data/pricingParameters');
  const { LocalSessionTransport } = await import('../../src/session/localTransport');
  const { newSessionToken } = await import('../../src/session/contract');
  const { marketByYearForEngine } = await import('../../src/session/market');
  const { buildTeamGame, replayTeamYears } = await import('../../src/session/client/buildGame');
  const { marketLockInputFor } = await import('../../src/session/client/marketLock');
  const { decisionsToJson } = await import('../../src/session/client/decisions');
  const { defaultDecisionSet } = await import('../../src/utils/decisionDefaults');
  const { withMarketModel, marketModelOf } = await import('../../src/utils/marketModel');
  const { bookedCostLevel } = await import('../../src/utils/ordinaryLoss');
  const { wcSeverityTrend } = await import('../../src/utils/wcClaimEngine');
  const { glSeverityTrend } = await import('../../src/utils/glClaimEngine');
  const { propertySeverityTrend } = await import('../../src/utils/propertyClaimEngine');
  const { lossCostTrendPerYear } = await import('../../src/utils/newPurePremium');
  const { shockTrendFactor } = await import('../../src/utils/shockCost');

  // ==========================================================================
  console.log('\n1. The brief\'s values');
  const RM = P.RESIDUAL_MARKET;
  const valuesAre = (x: typeof RM) => LINES.every(l => x.exposureTrend[l] === BRIEF_RM.exposureTrend[l] && x.lossTrend[l] === BRIEF_RM.lossTrend[l])
    && x.rmRisk === BRIEF_RM.rmRisk && x.secondExit.threshold === BRIEF_RM.exit.threshold && x.secondExit.k === BRIEF_RM.exit.k
    && x.secondExit.cap === BRIEF_RM.exit.cap;
  ok(valuesAre(RM) && P.MARKET_MODEL_DEFAULT === 'standard' && P.MARKET_MODELS.join() === 'standard,residual',
    'RESIDUAL_MARKET is the brief: exposure 3% / 3% / 4%, loss trend 2.9% / 6.85% / 2.9%, RM 1.10, second exit above 7.5% at 40, capped 25%; Standard the default');
  control('a table with k 30 is refused', valuesAre({ ...RM, secondExit: { ...RM.secondExit, k: 30 } } as unknown as typeof RM) ? 0 : 1);

  // ==========================================================================
  console.log('\n2. The loss trend, per model');
  const readers = (): Record<string, number> => {
    const o: Record<string, number> = {};
    for (const l of LINES) {
      o[`booked ${l}`] = bookedCostLevel(l, 4) / bookedCostLevel(l, 3);
      o[`pricing ${l}`] = lossCostTrendPerYear(l);
      o[`shock ${l}`] = shockTrendFactor(l, 4) / shockTrendFactor(l, 3);
    }
    o['claims WC'] = wcSeverityTrend(4) / wcSeverityTrend(3);
    o['claims GL'] = glSeverityTrend(4) / glSeverityTrend(3);
    o['claims Property'] = propertySeverityTrend(4) / propertySeverityTrend(3);
    return o;
  };
  const trendProblems = (got: Record<string, number>, want: Record<CoverageLine, number>) =>
    Object.entries(got).filter(([k, v]) => !near(v, 1 + want[k.split(' ')[1] as CoverageLine])).map(([k, v]) => `${k} ${v}`);
  const std1 = readers();
  const res = withMarketModel('residual', readers);
  const std2 = readers();
  const res2 = withMarketModel('residual', readers);
  ok(trendProblems(res, BRIEF_RM.lossTrend).length === 0 && trendProblems(res2, BRIEF_RM.lossTrend).length === 0,
    'inside a Residual market game every reader trends at 2.9% / 6.85% / 2.9% (the booked cost, the claim engines, pricing, the shocks\' cost)',
    trendProblems(res, BRIEF_RM.lossTrend).slice(0, 3).join('; '));
  ok(trendProblems(std1, BRIEF_RM.standardTrend).length === 0 && JSON.stringify(std1) === JSON.stringify(std2),
    '   and outside it at 4% / 8% / 5%, the same before and after a Residual market read (no cache crosses models)',
    trendProblems(std1, BRIEF_RM.standardTrend).slice(0, 3).join('; '));
  control('the loss trend read as Standard\'s inside a Residual market game', trendProblems(std1, BRIEF_RM.lossTrend).length);

  // ==========================================================================
  const t = new LocalSessionTransport({ latencyMs: 0 });
  const plan: { name: string; funding: number | 'expected' | null; nm: number; nr: number }[] = [
    { name: 'Alder', funding: 0.45, nm: 0.08, nr: 0.00 },
    { name: 'Birch', funding: 'expected', nm: 0.05, nr: 0.02 },
    { name: 'Cedar', funding: 0.65, nm: 0.06, nr: 0.00 },
    { name: 'Dogwood', funding: 0.80, nm: 0.03, nr: 0.05 },
    { name: 'Elm', funding: 0.95, nm: 0.02, nr: 0.00 },     // far dearer: the second exit
    { name: 'Fir', funding: null, nm: 0, nr: 0 },          // never locks
  ];
  /** A room played four years on real games; every team's game and its book after each year. */
  async function playRoom(level: Level, model: 'standard' | 'residual') {
    const host = newSessionToken();
    const made = await t.createRoom({ hostToken: host, seed: '7', yearCount: 4, startingYear: 2027, eventName: `Residual ${level} ${model}`,
      expectedTeams: plan.length, lines: LINES, shocks: [{ shockId: '#12', yearNumber: 1 }], market: level, marketVersion: 'new',
      ...(model === 'residual' ? { marketModel: 'residual' as const } : {}) });
    const joined = [];
    for (const p of plan) joined.push(await t.join({ code: made.code, teamName: p.name, role: 'player' }));
    const room0 = (await t.read({ code: made.code, token: host })).room;
    const games: GameState[] = plan.map(() => buildTeamGame(room0, LINES).gameState);
    const books: Record<string, number>[][] = plan.map((_, i) => [Object.fromEntries(LINES.map(l => [l, games[i].poolState.lines[l]!.bookExposure ?? 0]))]);
    const hist: Record<string, unknown>[] = plan.map(() => ({}));
    for (let year = 1; year <= 4; year++) {
      for (let i = 0; i < plan.length; i++) {
        const p = plan[i];
        if (p.funding === null) continue;
        const d = defaultDecisionSet(year, true);
        for (const l of LINES) {
          d.byLine[l] = { ...d.byLine[l], ...(p.funding === 'expected' ? { fundingAtExpected: true } : { fundingAtExpected: false, fundingConfidenceLevel: p.funding }),
            newMembers: p.nm, nonRenewal: p.nr };
        }
        hist[i][String(year)] = decisionsToJson(d);
        const m = marketLockInputFor(games[i], d, year);
        await t.submit({ code: made.code, token: joined[i].teamToken, yearNumber: year, decisions: hist[i][String(year)] as never, ...(m ? { market: m } : {}) });
      }
      await t.advance({ code: made.code, token: host, expectedYear: year });
      for (let i = 0; i < plan.length; i++) {
        const me = await t.read({ code: made.code, token: joined[i].teamToken });
        games[i] = replayTeamYears(games[i], year + 1, me.you?.decisionsByYear, marketByYearForEngine(me.you?.marketByYear)).state;
        books[i].push(Object.fromEntries(LINES.map(l => [l, games[i].poolState.lines[l]!.bookExposure ?? 0])));
      }
    }
    const room = (await t.read({ code: made.code, token: host })).room;
    return { code: made.code, room, games, books, years: room.marketByYear as Record<string, StoredMarketYear>, standardGame: buildTeamGame({ ...room0, marketModel: undefined }, LINES).gameState };
  }

  for (const level of ['medium', 'high'] as Level[]) {
    console.log(`\n3. A Residual market room, ${level}: what it stores, recomputed from the brief; the engine's books`);
    const R0 = await playRoom(level, 'residual');
    const ys = Object.keys(R0.years).map(Number).sort((a, b) => a - b);
    ok(R0.room.marketModel === 'residual' && ys.length === 4 && ys.every(y => R0.years[String(y)].model === 'residual' && !!R0.years[String(y)].rm)
      && R0.games.every(g => marketModelOf(g) === 'residual'),
      'a. the room says Residual market; every stored year carries the model and its residual market; every team\'s game carries the model');
    // Market share is worked out from the teams' own posted results (session/marketShares roomSharesFor), so the RM —
    // which is no team — cannot enter it: every stored result is one of the room's teams.
    const names = new Set(plan.map(p => p.name));
    ok(ys.every(y => Object.keys(R0.years[String(y)].result).every(n => names.has(n)) && Object.keys(R0.years[String(y)].inputs).every(n => names.has(n))),
      '   the RM is no team: every stored result and input is one of the room\'s teams, so market share counts the teams only');

    // b. the recompute
    let diffs: string[] = [];
    const broken: Record<string, number> = { noGrow: 0, supply: 0, exit5: 0, k30: 0, rm100: 0, unplaced: 0 };
    for (const y of ys) {
      const s = R0.years[String(y)], prev = R0.years[String(y - 1)];
      diffs = diffs.concat(differences(s, recomputeYear(level, BRIEF_R, R0.code, '7', s, prev)));
      broken.noGrow += differences(s, recomputeYear(level, { ...BRIEF_R, grow: false }, R0.code, '7', s, prev)).length;
      broken.supply += differences(s, recomputeYear(level, { ...BRIEF_R, supply: true }, R0.code, '7', s, prev)).length;
      broken.exit5 += differences(s, recomputeYear(level, { ...BRIEF_R, exitT: 0.05 }, R0.code, '7', s, prev)).length;
      broken.k30 += differences(s, recomputeYear(level, { ...BRIEF_R, exitK: 30 }, R0.code, '7', s, prev)).length;
      broken.rm100 += differences(s, recomputeYear(level, { ...BRIEF_R, rmRisk: 1.00 }, R0.code, '7', s, prev)).length;
      broken.unplaced += differences(s, recomputeYear(level, { ...BRIEF_R, unplacedToRm: true }, R0.code, '7', s, prev)).length;
    }
    ok(diffs.length === 0, `b. every field of every stored year (${ys.length} years, every team, every line, and the RM) equals the brief's second implementation`, diffs.slice(0, 3).join('; '));

    // c. the second exit off the stored inputs
    const exitProblems: string[] = [];
    let fired = 0, within = 0;
    for (const y of ys) {
      const s = R0.years[String(y)];
      for (const l of LINES) {
        const names = Object.keys(s.inputs).filter(n => s.inputs[n].byLine[l]);
        const avg = names.reduce((a, n) => a + s.inputs[n].byLine[l]!.rate, 0) / names.length;
        for (const n of names) {
          const gap = s.inputs[n].byLine[l]!.rate / avg - 1;
          const want = gap > 0.075 ? Math.min(0.25, 40 * (gap - 0.075) ** 2) : 0;
          const got = s.result[n][l]!.secondExitShare ?? NaN;
          if (!near(got, want)) exitProblems.push(`y${y} ${n} ${l}: ${got} vs ${want} (gap ${(gap * 100).toFixed(1)}%)`);
          if (want > 0) fired++; else within++;
          if (want > 0 && !(s.result[n][l]!.qualityLeft! < 1)) exitProblems.push(`y${y} ${n} ${l}: the leavers are not better than its book`);
        }
      }
    }
    const elmFired = ys.some(y => LINES.some(l => (R0.years[String(y)].result.Elm?.[l]?.secondExitShare ?? 0) > 0));
    ok(exitProblems.length === 0 && fired > 0 && within > 0 && elmFired,
      `c. the second exit is min(25%, 40 × (gap − 7.5%)²) above 7.5% over the average and 0 within it (${fired} team-line-years fired, the 95% team among them; ${within} untouched), its leavers better than the book they leave`,
      exitProblems.slice(0, 3).join('; '));

    // d. unplaced pairwise leavers stay; e. the RM's year
    const dProblems: string[] = [], eProblems: string[] = [];
    let withdrawnSeen = 0;
    for (const y of ys) {
      const s = R0.years[String(y)];
      for (const l of LINES) {
        const rs = Object.entries(s.result).map(([n, r]) => ({ n, r: r[l]! })).filter(x => x.r);
        const pairOut = rs.reduce((a, { n, r }) => a + r.outExposure - (r.secondExitShare ?? 0) * s.inputs[n].byLine[l]!.book * (1 + BRIEF_RM.exposureTrend[l]), 0);
        const pairIn = rs.reduce((a, { r }) => a + r.inGood, 0);
        if (!near(pairOut, pairIn)) dProblems.push(`y${y} ${l}: pairwise out ${pairOut} vs in ${pairIn}`);
        const rm = s.rm![l]!;
        if (!near(rm.end, rm.start + rm.inWithdrawn + rm.inSecondExit - rm.drawn + rm.inDropped)) eProblems.push(`y${y} ${l}: end ≠ the flows`);
        const prevEnd = R0.years[String(y - 1)]?.rm?.[l]?.end ?? 0;
        if (!near(rm.start, prevEnd * (1 + BRIEF_RM.exposureTrend[l]))) eProblems.push(`y${y} ${l}: start ${rm.start} ≠ last end × (1 + trend)`);
        const tookOut = rs.reduce((a, { r }) => a + r.inOutside, 0);
        if (!near(tookOut, rm.drawn)) eProblems.push(`y${y} ${l}: outside intake ${tookOut} ≠ RM drawn ${rm.drawn}`);
        if (rs.some(({ r }) => r.inOutside > 0 && !near(r.qualityOutside, 1.10))) eProblems.push(`y${y} ${l}: RM members not at 1.10`);
        if (!near(s.untakenDropped[l] ?? 0, 0)) eProblems.push(`y${y} ${l}: untaken dropped kept for an outside refill`);
        if (rm.inWithdrawn > 0) withdrawnSeen++;
      }
    }
    ok(dProblems.length === 0, 'd. unplaced pairwise leavers stay: every line-year, the pairwise leavers out equal the leavers taken in', dProblems.slice(0, 3).join('; '));
    ok(eProblems.length === 0, 'e. the RM: end = start + withdrawn + second exit − drawn + dropped; start = last end × (1 + trend); teams\' outside intake is all from the RM, at 1.10; nothing kept for an outside refill', eProblems.slice(0, 3).join('; '));
    ok(withdrawnSeen > 0 && LINES.every(l => (R0.years['3'].rm![l]!.inWithdrawn) > 0) && LINES.every(l => R0.years['2'].rm![l]!.inWithdrawn === 0),
      '   the Large Member Withdrawal (fired in year 1, withdrawing in year 2) reaches the RM in year 3, on every line');

    // f. the engine grows the book
    const engineProblems = (grow: boolean): string[] => {
      const out: string[] = [];
      for (let i = 0; i < plan.length; i++) for (const y of ys) for (const l of LINES) {
        const r = R0.years[String(y)].result[plan[i].name]?.[l];
        const before = R0.books[i][y - 1][l], after = R0.books[i][y][l];
        const g = grow ? BRIEF_RM.exposureTrend[l] : 0;
        const wd = y === 2 ? 0.25 : 0;
        const want = r
          ? (before * (1 + g) * (1 - r.leftShare) + r.inGood + r.inOutside + r.inDropped) * (1 - r.engineNonRenewal) * (1 - wd)
          : before * (1 + g) * (1 - wd);   // a team outside the market (it never locked): grown, its sliders at 0
        if (!near(after, want)) out.push(`${plan[i].name} y${y} ${l}: ${after} vs ${want}`);
      }
      return out;
    };
    const ep = engineProblems(true);
    ok(ep.length === 0, `f. the engine's book every team-line-year (${plan.length * ys.length * 3}) is ((before × (1 + trend)) × (1 − left) + intake) × (1 − non-renewal) × (1 − withdrawal), the team that never locked grown alike`, ep.slice(0, 3).join('; '));

    // g. the pre-game
    const hist = (gs: GameState) => [...(gs.earlyPreGameHistory ?? []), ...gs.priorHistory].sort((a, b) => a.yearNumber - b.yearNumber);
    const preProblems = (deflate: boolean): string[] => {
      const out: string[] = [];
      const rh = hist(R0.games[0]), sh = hist(R0.standardGame);
      for (const r of rh) {
        const s = sh.find(x => x.yearNumber === r.yearNumber)!;
        for (const l of LINES) {
          const ratio = r.byLine[l]!.activeExposure / s.byLine[l]!.activeExposure;
          const want = deflate ? (1 + BRIEF_RM.exposureTrend[l]) ** r.yearNumber : 1;
          // The history results carry exposure to the cent, so the ratio of two rounded books is good to about a cent.
          const tol = 0.006 / s.byLine[l]!.activeExposure + 0.006 / r.byLine[l]!.activeExposure;
          if (Math.abs(ratio - want) > tol) out.push(`${r.yearNumber} ${l}: ${ratio} vs ${want}`);
        }
      }
      return out;
    };
    const pp = preProblems(true);
    ok(pp.length === 0 && hist(R0.games[0]).length >= 6, `g. the pre-game: the Residual market game's history book over the Standard game's is (1 + trend)^year (to the cent the results carry), ${hist(R0.games[0]).length} years, 2026 equal (the history ends on today's book)`, pp.slice(0, 3).join('; '));
    ok(marketModelOf(R0.standardGame) === 'standard', '   the same room built as Standard carries no model');

    if (level === 'medium') {
      console.log('\n   Controls');
      control('the recompute without the exposure trend', broken.noGrow);
      control('the recompute with the 2% outside supply back', broken.supply);
      control('the recompute with the second exit at 5%', broken.exit5);
      control('the recompute with the second exit at k 30', broken.k30);
      control('the recompute with the RM at 1.00', broken.rm100);
      control('the recompute with unplaced leavers sent to the RM (version C)', broken.unplaced);
      control('the engine\'s book without the exposure trend', engineProblems(false).length);
      control('the pre-game without the deflation', preProblems(false).length);
    }
  }

  // ==========================================================================
  console.log('\n4. A Standard room');
  const S0 = await playRoom('medium', 'standard');
  const sy = Object.values(S0.years);
  ok(S0.room.marketModel === undefined && sy.length === 4 && sy.every(s => s.model === undefined && s.rm === undefined
    && Object.values(s.result).every(r => LINES.every(l => r[l]?.secondExitShare === undefined))) && S0.games.every(g => marketModelOf(g) === 'standard' && g.setup.marketModel === undefined),
    'it stores no model, no residual market and no second exit; its teams\' games carry no model');
  ok(sy.some(s => LINES.some(l => Object.values(s.result).some(r => (r[l]?.inOutside ?? 0) > 0))),
    '   and its outside supply still arrives (2% of the room a year)');

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) { console.log('\nresidual-market-check: FAILED'); process.exit(1); }
  console.log('\nresidual-market-check: PASS — the Residual market is the brief\'s, recomputed independently; Standard stores none of it; the controls fail.');
})().catch(e => { console.error(e); process.exit(1); });
