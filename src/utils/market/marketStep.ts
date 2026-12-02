// ============================================================================
// THE MARKET STEP — one line of one year of a hosted room's market competition.
//
// PURE AND DETERMINISTIC: the server runs it once, when the host advances past a
// year, from the rates the teams posted with their locks; the result is stored
// with the room and every team's game reads it (and replays read the same stored
// result), so no browser ever runs this. The gate (scripts/diagnostics/
// market-step-check.ts) recomputes it independently from the stored inputs.
//
// By formula — no individual members. A book is MARKET_MEMBERS_PER_BOOK notional
// members (1% each) only as the grain the quality draws are made in.
//
// In order, per line:
//   0. Every team's book risk fades MARKET_BOOK_RISK_FADE of the way to 1.00.
//   1. SUPPLY — each team's willing leavers: for each cheaper rival j, the pull
//      k × (pair gap − 1%)²; the pulls averaged over the N − 1 rivals × 4, ±20%
//      drawn, capped at 15% of the book; drawn as whole members, shared among
//      the cheaper rivals by pull, each member's quality from the buckets tilted
//      by ITS pair's gap.
//   2. DEMAND — a team takes in at most New Members × its book this year.
//   3. MATCHING (no team beyond its appetite):
//      a. good leavers ask the cheaper teams with room, split by pull; teams
//         answer cheapest first, taking the best askers; repeated until nothing
//         more matches. Unmatched leavers stay (and start fresh next year).
//      b. outside supply: MARKET_OUTSIDE_SUPPLY × the room's book plus last
//         year's untaken dropped members, drawn at the even mix, SHARED BY A WIDE
//         TAPER: every team is eligible, weight 1 at or below the room's average
//         rate and 1 − (its rate ÷ the average − 1) ÷ MARKET_OUTSIDE_TAPER (20%)
//         above it, 0 from 20% above. Each team gets the supply × its weight ÷ the
//         weights of the teams with room left, never past its appetite; what a
//         full team cannot take passes to the others, again by weight, until the
//         supply or the room runs out. Every team's newcomers carry the SAME MIX
//         (MARKET_OUTSIDE_QUALITY): the average risk of the year's draw, not the
//         cheapest picking the best first.
//      c. non-renewed members (each team's Non-Renewal × its book after a and b)
//         are taken by NO team: they leave the market, and next year's outside
//         supply refills them (3b). Their quality — tilted to the worst, mean
//         1.5 − ½ × the share — is what the dropping team's relief implies.
//   4. Each team's book after the moves, its book risk (the risk mass over the
//      book; the dropped members are left for the engine, which drops them and
//      applies today's relief), and the share of that book the engine drops.
//
// MARKET VERSION (pr/market-new-version): the host's Current / New. Current (and
// every input without a version) runs exactly the values named above. New reads
// MARKET_NEW_BY_SCALE[scale][level] instead (scale 2 = MARKET_NEW for rooms
// created from pr/market-level-rescale on; 1 = the table rooms created before
// it keep) — its own k, leaver cap and fade, and the buckets
// widened in log space (widenedBuckets), which carry the leavers' tilt and the
// outside supply's draw — and the members a team TAKES IN (price leavers and
// outside members) arrive at a fixed quality, 0.95 — slightly better than
// average (MARKET_NEW_INTAKE_QUALITY,
// pr/market-new-intake); the leavers still leave their team at their drawn
// quality. marketParams() is the one place the choice is made.
// ============================================================================

import {
  MARKET_BOOK_RISK_FADE, MARKET_BUCKET_BASE_MIX, MARKET_BUCKETS_RAW, MARKET_COUNT_SPREAD, MARKET_FULL_SKEW_GAP,
  MARKET_FULL_SKEW_MEAN, MARKET_K, MARKET_LEAVER_CAP, MARKET_MEMBERS_PER_BOOK, MARKET_MIN_GAP, MARKET_OUTSIDE_SUPPLY,
  MARKET_NEW_BY_SCALE, MARKET_NEW_INTAKE_QUALITY, MARKET_OUTSIDE_TAPER, MARKET_RIVAL_SCALE, NON_RENEWAL_LOSS_RELIEF, RESIDUAL_MARKET, type MarketLevel, type MarketNewScale, type MarketVersion,
  type PerLine,
} from '../../data/pricingParameters';
import type { CoverageLine } from '../../types/simulation';

// ---------------------------------------------------------------------------
// The buckets and their mixes
// ---------------------------------------------------------------------------

const RAW_MEAN = MARKET_BUCKETS_RAW.reduce((a, r, i) => a + r * MARKET_BUCKET_BASE_MIX[i], 0);
/** The five risk scores, scaled so the even mix averages exactly 1.00. */
export const MARKET_BUCKETS: readonly number[] = MARKET_BUCKETS_RAW.map(r => r / RAW_MEAN);
const BASE: readonly number[] = MARKET_BUCKET_BASE_MIX;

/**
 * THE NEW VERSION'S BUCKETS: widened in log space, each (raw ÷ 1.02)^m, renormalised so the even mix still
 * averages exactly 1.00 (m = the level's bucketPower in MARKET_NEW_BY_SCALE). The Current version keeps MARKET_BUCKETS.
 */
export function widenedBuckets(m: number): readonly number[] {
  const pow = MARKET_BUCKETS_RAW.map(r => Math.pow(r / RAW_MEAN, m));
  const mean = pow.reduce((a, r, i) => a + r * MARKET_BUCKET_BASE_MIX[i], 0);
  return pow.map(r => r / mean);
}

/** Everything the step reads that the market version changes. */
export interface MarketParams {
  readonly k: PerLine<number>;
  readonly buckets: readonly number[];
  readonly fullSkewMean: number;
  readonly leaverCap: number;
  readonly bookRiskFade: number;
  /**
   * The quality the members a team takes in (price leavers and outside members) arrive at — New:
   * MARKET_NEW_INTAKE_QUALITY (0.95) — or null: they carry the quality they were drawn at (Current).
   */
  readonly intakeQuality: number | null;
}
// One fixed array per bucket power, so the θ cache (keyed by the array) is shared across levels and scales.
const NEW_BUCKETS = new Map<number, readonly number[]>();
const newBuckets = (m: number) => {
  let b = NEW_BUCKETS.get(m);
  if (b === undefined) { b = widenedBuckets(m); NEW_BUCKETS.set(m, b); }
  return b;
};
/**
 * The step's values for a level, version and New-version scale ('current' is the market as it was before the
 * option; scale 1 is the New table a room created before the rescale plays, scale 2 MARKET_NEW).
 */
export function marketParams(level: Exclude<MarketLevel, 'off'>, version: MarketVersion = 'current', scale: MarketNewScale = 1): MarketParams {
  if (version === 'new') {
    const n = MARKET_NEW_BY_SCALE[scale][level];
    return {
      k: n.k, buckets: newBuckets(n.bucketPower), fullSkewMean: n.fullSkewMean, leaverCap: n.leaverCap, bookRiskFade: n.bookRiskFade,
      intakeQuality: MARKET_NEW_INTAKE_QUALITY,
    };
  }
  return {
    k: MARKET_K[level], buckets: MARKET_BUCKETS, fullSkewMean: MARKET_FULL_SKEW_MEAN[level],
    leaverCap: MARKET_LEAVER_CAP, bookRiskFade: MARKET_BOOK_RISK_FADE, intakeQuality: null,
  };
}

const meanOf = (mix: readonly number[], buckets: readonly number[]) => mix.reduce((a, p, i) => a + p * buckets[i], 0);
/** The even mix tilted by θ: p ∝ base × exp(−θ × risk) (θ > 0 favours the best, θ < 0 the worst). */
const tilt = (theta: number, buckets: readonly number[]): number[] => {
  const w = BASE.map((p, i) => p * Math.exp(-theta * buckets[i]));
  const t = w.reduce((a, b) => a + b, 0);
  return w.map(x => x / t);
};
/**
 * A team's weight for outside supply (the wide taper): 1 at or below the room's average rate, falling in a
 * straight line to 0 at MARKET_OUTSIDE_TAPER (20%) above it.
 */
export const outsideWeight = (rate: number, average: number): number =>
  Math.max(0, Math.min(1, 1 - (rate / average - 1) / MARKET_OUTSIDE_TAPER));

/** The θ whose tilted mix averages `target` (bisection; the mean falls as θ rises). */
const solveTheta = (target: number, buckets: readonly number[]): number => {
  let lo = -200, hi = 200;
  for (let it = 0; it < 200; it++) {
    const mid = (lo + hi) / 2;
    if (meanOf(tilt(mid, buckets), buckets) > target) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
};
// One cache per bucket set (the arrays above are fixed, so identity is the key).
const THETA_CACHE = new Map<readonly number[], Map<number, number>>();
const thetaFor = (target: number, buckets: readonly number[]) => {
  let c = THETA_CACHE.get(buckets);
  if (c === undefined) { c = new Map(); THETA_CACHE.set(buckets, c); }
  let t = c.get(target);
  if (t === undefined) { t = solveTheta(target, buckets); c.set(target, t); }
  return t;
};
/** Price-leavers' mix at a pair gap: none of the tilt at 1%, the level's full skew at 10%+. */
export function leaverMix(level: Exclude<MarketLevel, 'off'>, gap: number, version: MarketVersion = 'current', scale: MarketNewScale = 1): number[] {
  const p = marketParams(level, version, scale);
  const share = Math.min(1, Math.max(0, (gap - MARKET_MIN_GAP) / (MARKET_FULL_SKEW_GAP - MARKET_MIN_GAP)));
  return tilt(thetaFor(p.fullSkewMean, p.buckets) * share, p.buckets);
}
/**
 * Non-renewed members' mix: tilted to the worst, mean 1.5 − ½ × the share dropped (today's relief, ½), on the
 * Current buckets or, given them, the New version's widened ones.
 */
export function droppedMix(share: number, buckets: readonly number[] = MARKET_BUCKETS): number[] {
  return tilt(thetaFor(1 + NON_RENEWAL_LOSS_RELIEF - NON_RENEWAL_LOSS_RELIEF * share, buckets), buckets);
}
export const evenMix = (): number[] => [...BASE];

// ---------------------------------------------------------------------------
// Seeded draws — FNV-1a over the key, then mulberry32. Integer-only, so every
// platform draws the same numbers.
// ---------------------------------------------------------------------------

export function seededRandom(key: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 16777619); }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (mix: readonly number[], u: number) => {
  let c = 0;
  for (let i = 0; i < mix.length; i++) { c += mix[i]; if (u < c) return i; }
  return mix.length - 1;
};

/** n members shared by weight, largest remainder first; equal remainders broken by the seeded draw, not list order. */
function apportion(n: number, weights: readonly number[], rnd: () => number): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  const quota = weights.map(w => (sum > 0 ? (w / sum) * n : 0));
  const cnt = quota.map(Math.floor);
  const tie = weights.map(() => rnd());
  const order = weights.map((_, j) => j).filter(j => weights[j] > 0)
    .sort((a, b) => (quota[b] - cnt[b]) - (quota[a] - cnt[a]) || tie[a] - tie[b]);
  for (let k = 0, left = n - cnt.reduce((a, b) => a + b, 0); k < left && k < order.length; k++) cnt[order[k]]++;
  return cnt;
}

// ---------------------------------------------------------------------------
// Inputs and results
// ---------------------------------------------------------------------------

export interface MarketTeamLineInput {
  /** The team's whole rate for the year on the line (risk control and reinsurance in), per $100. */
  readonly rate: number;
  /** The book at the start of the year, before the moves (exposure, base-year $M). */
  readonly book: number;
  /** The book risk factor carried from last year (before this year's fade); 1 in year 1. */
  readonly bookRisk: number;
  /** New Members: the most taken in this year, as a share of the book (0–0.10). */
  readonly newMembers: number;
  /** Non-Renewal: the share of the book dropped this year (0–0.10). */
  readonly nonRenewal: number;
}

export interface MarketTeamInput {
  /** The seed key for this team: stable across devices and replays (the server uses the team's number). */
  readonly key: string;
  readonly lines: Partial<Record<CoverageLine, MarketTeamLineInput>>;
}

export interface MarketStepInput {
  readonly level: Exclude<MarketLevel, 'off'>;
  /** The host's market version; absent (an older room, or Current) plays Current. */
  readonly version?: MarketVersion;
  /**
   * The New version's level table (pr/market-level-rescale): 2 for a room created from the rescale on; absent —
   * every room created before it — plays scale 1, the table it started with.
   */
  readonly scale?: MarketNewScale;
  /** The room's seed key (the server uses the room's code and scenario). */
  readonly seed: string;
  readonly year: number;
  readonly lines: readonly CoverageLine[];
  readonly teams: readonly MarketTeamInput[];
  /** Exposure of last year's non-renewed members nobody took, per line (refilled as outside supply). */
  readonly untakenDroppedLastYear: Partial<Record<CoverageLine, number>>;
  /** The room's market model (pr/residual-market): 'residual' plays the Residual market (RESIDUAL_MARKET); absent plays Standard. */
  readonly model?: 'residual';
  /** A Residual market room: last year's residual market at its end, and the members withdrawn last year, per line. */
  readonly rmLastYear?: Partial<Record<CoverageLine, number>>;
  readonly withdrawnLastYear?: Partial<Record<CoverageLine, number>>;
}

/** One year of a line's residual market (contract ResidualMarketYear): end = start + inWithdrawn + inSecondExit − drawn + inDropped. */
export interface ResidualMarketYear {
  readonly start: number;
  readonly inWithdrawn: number;
  readonly inSecondExit: number;
  readonly drawn: number;
  readonly inDropped: number;
  readonly end: number;
}

/** What one team's game reads for one line of the year, and what its screens show. */
export interface MarketTeamLineResult {
  /** The book risk after the fade, before this year's moves. */
  readonly bookRiskBefore: number;
  /** Willing leavers, as a share of the book at the start of the year. */
  readonly willingShare: number;
  /** Leavers who actually left (good leavers matched to a cheaper team), share of the book. */
  readonly leftShare: number;
  /** Exposure that left / came in (good leavers, outside supply, non-renewed members). */
  readonly outExposure: number;
  readonly inGood: number;
  readonly inOutside: number;
  readonly inDropped: number;
  /** Average risk of what came in, by source, relative to 1.00 (null if none came). */
  readonly qualityGood: number | null;
  readonly qualityOutside: number | null;
  readonly qualityDropped: number | null;
  /** Average risk of the leavers relative to the team's own book (null if none left). */
  readonly qualityLeft: number | null;
  /** The appetite (New Members × book), exposure. */
  readonly appetite: number;
  /** This team's non-renewed members: offered, and how many another team took. */
  readonly droppedExposure: number;
  readonly droppedTaken: number;
  /** The book after the moves, before the engine drops this year's non-renewals. */
  readonly bookAfter: number;
  /** The book risk factor the year plays at (multiplies ordinary losses). */
  readonly bookRisk: number;
  /** The share of `bookAfter` the engine drops as this year's non-renewal (keeps today's relief). */
  readonly engineNonRenewal: number;
  /**
   * A Residual market room only: the share of the start-of-year book lost through the second exit (inside
   * `leftShare` and `outExposure`). In such a room `inOutside` is what the team took from the residual market.
   */
  readonly secondExitShare?: number;
}

export interface MarketStepResult {
  readonly year: number;
  /** Per team key, per line. */
  readonly teams: Readonly<Record<string, Partial<Record<CoverageLine, MarketTeamLineResult>>>>;
  /** Exposure of this year's non-renewed members nobody took, per line — next year's refill. */
  readonly untakenDropped: Partial<Record<CoverageLine, number>>;
  /** A Residual market room's residual market, per line. */
  readonly rm?: Partial<Record<CoverageLine, ResidualMarketYear>>;
}

// ---------------------------------------------------------------------------
// The step
// ---------------------------------------------------------------------------

interface Member { src: number; e: number; risk: number; to: number }

export function runMarketStep(input: MarketStepInput): MarketStepResult {
  const out: Record<string, Partial<Record<CoverageLine, MarketTeamLineResult>>> = {};
  for (const t of input.teams) out[t.key] = {};
  const untaken: Partial<Record<CoverageLine, number>> = {};
  const rm: Partial<Record<CoverageLine, ResidualMarketYear>> = {};
  for (const line of input.lines) {
    const writers = input.teams.map((t, i) => ({ i, t, x: t.lines[line] })).filter(w => w.x && w.x.book > 0);
    if (writers.length === 0) continue;
    const res = runLine(input, line, writers.map(w => ({ key: w.t.key, x: w.x! })));
    for (const [key, r] of Object.entries(res.teams)) out[key][line] = r;
    untaken[line] = res.untaken;
    if (res.rm) rm[line] = res.rm;
  }
  return { year: input.year, teams: out, untakenDropped: untaken, ...(input.model === 'residual' ? { rm } : {}) };
}

function runLine(input: MarketStepInput, line: CoverageLine,
  ts: { key: string; x: MarketTeamLineInput }[]): { teams: Record<string, MarketTeamLineResult>; untaken: number; rm?: ResidualMarketYear } {
  const { level, seed, year } = input;
  const version: MarketVersion = input.version ?? 'current';
  const scale: MarketNewScale = input.scale ?? 1;
  const P = marketParams(level, version, scale);
  const BUCKETS = P.buckets;
  const N = ts.length;
  const k = P.k[line];
  const r = ts.map(t => t.x.rate);
  // A RESIDUAL MARKET ROOM (pr/residual-market): every book grows from its own members by the line's exposure
  // trend at the start of the year (the engine grows it alike, bookUnderwriting moveBook), and last year's residual
  // market — grown alike — takes in the members withdrawn last year. Standard: none of this.
  const residual = input.model === 'residual';
  const grow = residual ? 1 + RESIDUAL_MARKET.exposureTrend[line] : 1;
  const E = ts.map(t => t.x.book * grow);
  const rmStart = residual ? Math.max(0, input.rmLastYear?.[line] ?? 0) * grow : 0;
  const rmWithdrawn = residual ? Math.max(0, input.withdrawnLastYear?.[line] ?? 0) : 0;
  let rm = rmStart + rmWithdrawn;
  // 0. fade
  const B = ts.map(t => 1 + (t.x.bookRisk - 1) * (1 - P.bookRiskFade));
  const avg = r.reduce((a, b) => a + b, 0) / N;
  const keyOf = (i: number) => ts[i].key;
  const pull = (i: number, j: number) => {
    const g = r[i] / r[j] - 1;
    return j !== i && g > MARKET_MIN_GAP ? k * (g - MARKET_MIN_GAP) ** 2 : 0;
  };

  const outE = Array(N).fill(0), outM = Array(N).fill(0), outN = Array(N).fill(0);
  const inGood = Array(N).fill(0), inGoodM = Array(N).fill(0);
  const inOut = Array(N).fill(0), inOutM = Array(N).fill(0);
  const inDrop = Array(N).fill(0), inDropM = Array(N).fill(0);
  const willing = Array(N).fill(0);
  const rem = ts.map((t, j) => Math.max(0, t.x.newMembers) * E[j]);
  const appetite = [...rem];
  const byPrice = ts.map((_, j) => j).sort((a, b) => r[a] - r[b] || keyOf(a).localeCompare(keyOf(b)));
  const fits = (j: number, e: number) => e <= rem[j] + 1e-9;

  // 1. SUPPLY
  const pool: Member[] = [];
  if (N > 1) {
    for (let i = 0; i < N; i++) {
      const fl = r.map((_, j) => pull(i, j));
      const sum = fl.reduce((a, b) => a + b, 0);
      if (sum <= 0) continue;
      const mult = 1 + MARKET_COUNT_SPREAD * (2 * seededRandom(`${seed}|n|${keyOf(i)}|${line}|${year}`)() - 1);
      const frac = Math.min(P.leaverCap, sum * MARKET_RIVAL_SCALE / (N - 1) * mult);
      const n = Math.max(1, Math.round(frac * MARKET_MEMBERS_PER_BOOK));
      const e = (frac * E[i]) / n;
      const rnd = seededRandom(`${seed}|${keyOf(i)}|${line}|${year}`);
      const cnt = apportion(n, fl, rnd);
      fl.forEach((_, j) => {
        for (let m = 0; m < cnt[j]; m++) {
          pool.push({ src: i, e, risk: B[i] * BUCKETS[pick(leaverMix(level, r[i] / r[j] - 1, version, scale), rnd())], to: -1 });
        }
      });
      willing[i] = frac;
    }
  }

  // 3a. MATCHING — good leavers to cheaper teams with room
  for (let round = 0; round < 50; round++) {
    const asks: Member[][] = ts.map(() => []);
    for (let i = 0; i < N; i++) {
      const mine = pool.filter(m => m.to < 0 && m.src === i);
      if (!mine.length) continue;
      const R = ts.map((_, j) => j).filter(j => pull(i, j) > 0 && rem[j] > 1e-9);
      if (!R.length) continue;
      const cnt = apportion(mine.length, R.map(j => pull(i, j)), seededRandom(`${seed}|ask|${keyOf(i)}|${line}|${year}|${round}`));
      // the best leavers ask the cheapest of their teams first
      mine.sort((a, b) => a.risk - b.risk);
      const Rs = R.map((j, q) => [j, cnt[q]] as const).sort((a, b) => r[a[0]] - r[b[0]] || keyOf(a[0]).localeCompare(keyOf(b[0])));
      let p = 0;
      for (const [j, c] of Rs) for (let q = 0; q < c; q++) asks[j].push(mine[p++]);
    }
    let any = false;
    for (const j of byPrice) {
      asks[j].sort((a, b) => a.risk - b.risk);
      for (const m of asks[j]) if (m.to < 0 && fits(j, m.e)) { m.to = j; rem[j] -= m.e; any = true; }
    }
    if (!any) break;
  }
  for (const m of pool) {
    if (m.to < 0) continue;
    outE[m.src] += m.e; outM[m.src] += m.e * m.risk; outN[m.src]++;
    // The leaver leaves at its drawn quality (outM above); the team taking it in gets it at MARKET_NEW_INTAKE_QUALITY (0.95) in New.
    inGood[m.to] += m.e; inGoodM[m.to] += m.e * (P.intakeQuality ?? m.risk);
  }

  // 3a'. A RESIDUAL MARKET ROOM'S SECOND EXIT. Unplaced pairwise leavers stay, as above. A team priced more than
  // RESIDUAL_MARKET.secondExit.threshold above the room's average rate also loses min(cap, k × (gap − threshold)²)
  // of its start-of-year book to the residual market, drawn as whole members at the leaver quality for its gap
  // (leaverMix), so its book worsens as with pairwise leavers. Nothing for a team at or under the threshold.
  const secondExit = Array(N).fill(0) as number[];
  let inSecondExit = 0;
  if (residual) {
    const X = RESIDUAL_MARKET.secondExit;
    for (let i = 0; i < N; i++) {
      const g = r[i] / avg - 1;
      if (g <= X.threshold) continue;
      const frac = Math.min(X.cap, X.k * (g - X.threshold) ** 2);
      const n = Math.max(1, Math.round(frac * MARKET_MEMBERS_PER_BOOK));
      const e = (frac * E[i]) / n;
      const rnd = seededRandom(`${seed}|exit|${keyOf(i)}|${line}|${year}`);
      const mix = leaverMix(level, g, version, scale);
      for (let q = 0; q < n; q++) { outE[i] += e; outM[i] += e * B[i] * BUCKETS[pick(mix, rnd())]; outN[i]++; }
      secondExit[i] = frac;
      inSecondExit += frac * E[i];
    }
    rm += inSecondExit;
  }

  // 3b. OUTSIDE SUPPLY — 2% of the room plus last year's untaken non-renewals, shared by the wide taper. In a
  // Residual market room there is none: the residual market takes its place, shared the same way, after the rival
  // leavers, its members arriving at RESIDUAL_MARKET.rmRisk.
  const room = E.reduce((a, b) => a + b, 0);
  const unit = room / N / MARKET_MEMBERS_PER_BOOK;
  const supply = residual ? rm : MARKET_OUTSIDE_SUPPLY * room + Math.max(0, input.untakenDroppedLastYear[line] ?? 0);
  const nOut = Math.round(supply / unit);
  if (nOut > 0) {
    // The year's newcomers, drawn at the even mix; every team's share carries their average risk (the same mix).
    const rnd = seededRandom(`${seed}|outside|${line}|${year}`);
    let drawn = 0;
    if (!residual) for (let q = 0; q < nOut; q++) drawn += BUCKETS[pick(BASE, rnd())];
    const sameMix = residual ? RESIDUAL_MARKET.rmRisk : drawn / nOut;
    const weight = r.map(x => outsideWeight(x, avg));
    const got = Array(N).fill(0) as number[];
    let left = supply;
    let open = byPrice.filter(j => weight[j] > 0 && rem[j] > 1e-9);
    while (left > 1e-9 && open.length > 0) {
      const W = open.reduce((a, j) => a + weight[j], 0);
      let given = 0;
      const still: number[] = [];
      for (const j of open) {
        const g = Math.min(rem[j] - got[j], left * weight[j] / W);
        got[j] += g; given += g;
        if (rem[j] - got[j] > 1e-9) still.push(j);
      }
      left -= given;
      if (still.length === open.length) break; // nobody filled: the supply is all given
      open = still;
    }
    for (let j = 0; j < N; j++) {
      if (got[j] <= 0) continue;
      rem[j] -= got[j]; inOut[j] += got[j]; inOutM[j] += got[j] * (residual ? RESIDUAL_MARKET.rmRisk : (P.intakeQuality ?? sameMix));
      if (residual) rm -= got[j];
    }
  }

  // 3c. NON-RENEWED MEMBERS — no team takes them. Each team's Non-Renewal × its
  // book after a and b leaves the market; all of it is next year's refill (3b).
  // (inDrop and droppedTaken stay in the result, always 0, the shape rooms
  // already store.)
  const dropped = Array(N).fill(0), droppedTaken = Array(N).fill(0);
  let untaken = 0;
  for (let i = 0; i < N; i++) {
    const a1 = Math.max(0, ts[i].x.nonRenewal);
    if (a1 <= 0) continue;
    dropped[i] = a1 * (E[i] - outE[i] + inGood[i] + inOut[i]);
    untaken += dropped[i];
  }

  // 4. the books after the moves
  const teams: Record<string, MarketTeamLineResult> = {};
  for (let i = 0; i < N; i++) {
    const inAll = inGood[i] + inOut[i] + inDrop[i];
    const bookAfter = E[i] - outE[i] + inAll;
    const mass = B[i] * E[i] - outM[i] + inGoodM[i] + inOutM[i] + inDropM[i];
    teams[keyOf(i)] = {
      bookRiskBefore: B[i],
      willingShare: willing[i],
      leftShare: E[i] > 0 ? outE[i] / E[i] : 0,
      outExposure: outE[i],
      inGood: inGood[i], inOutside: inOut[i], inDropped: inDrop[i],
      qualityGood: inGood[i] > 0 ? inGoodM[i] / inGood[i] : null,
      qualityOutside: inOut[i] > 0 ? inOutM[i] / inOut[i] : null,
      qualityDropped: inDrop[i] > 0 ? inDropM[i] / inDrop[i] : null,
      qualityLeft: outE[i] > 0 ? outM[i] / outE[i] / B[i] : null,
      appetite: appetite[i],
      droppedExposure: dropped[i],
      droppedTaken: droppedTaken[i],
      bookAfter,
      bookRisk: bookAfter > 0 ? mass / bookAfter : 1,
      engineNonRenewal: bookAfter > 0 ? dropped[i] / bookAfter : 0,
      ...(residual ? { secondExitShare: secondExit[i] } : {}),
    };
  }
  if (!residual) return { teams, untaken };
  // The residual market's year: this year's non-renewed members go into it, not to next year's outside supply.
  const drawnOut = rmStart + rmWithdrawn + inSecondExit - rm;
  return {
    teams, untaken: 0,
    rm: { start: rmStart, inWithdrawn: rmWithdrawn, inSecondExit, drawn: drawnOut, inDropped: untaken, end: rm + untaken },
  };
}
