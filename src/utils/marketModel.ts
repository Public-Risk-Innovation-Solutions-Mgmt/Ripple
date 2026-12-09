// ============================================================================
// THE MARKET MODEL A GAME PLAYS (pr/residual-market) — Standard, or Residual
// market (pricingParameters.ts RESIDUAL_MARKET). One question the engine asks
// in many places: which per-unit loss trend and which exposure trend apply.
//
// ⚠ WHY A SCOPED SETTING AND NOT AN ARGUMENT. The loss trend is read at the
// draw (ordinary losses, the claim engines), in pricing (the pure premium's
// trend, the covers' moments) and in the shocks' cost — some forty call sites
// deep in functions that take a line and a year and nothing else. Threading the
// model through every one of them would touch most of the engine for a value
// that is constant for the whole of a game. So the model is set for the span of
// a game's computation:
//
//   - withMarketModel(model, fn): the engine's entry points — building a team's
//     game (its pre-game history), processYear, the worlds' year and the struck
//     rates — run inside it, from the game's own setup.marketModel, so a game's
//     numbers never depend on what ran before it in the same process.
//   - setScreenMarketModel(model): the screens' default, set by the game shell
//     from the game it shows (one game per browser), so a panel that prices on
//     render reads the same trend as the engine did.
//
// Outside both — single player, Test player, every Standard room, every gate
// that does not ask — it is 'standard', and every reader returns exactly what
// it returned before this file existed.
//
// ⚠ A CACHE THAT HOLDS A TRENDED VALUE MUST KEY ON THE MODEL (modelKey). A
// cache keyed by year alone would hand a Residual market game a Standard
// game's figure.
// ============================================================================

import { RESIDUAL_MARKET, SEVERITY_TREND_PER_YEAR, type MarketModel } from '../data/pricingParameters';
import type { CoverageLine, GameState } from '../types/simulation';

let screenModel: MarketModel = 'standard';
let scoped: MarketModel | null = null;

/** The model in force: the innermost withMarketModel, else the screens' default. */
export const currentMarketModel = (): MarketModel => scoped ?? screenModel;

/** A game's model: its setup's, Standard when absent (every game but a Residual market room's team game). */
export const marketModelOf = (gs: Pick<GameState, 'setup'> | { setup?: { marketModel?: 'residual' } }): MarketModel =>
  gs.setup?.marketModel === 'residual' ? 'residual' : 'standard';

/** Run `fn` with `model` in force; restored afterwards, also on a throw. */
export function withMarketModel<T>(model: MarketModel | undefined, fn: () => T): T {
  const before = scoped;
  scoped = model ?? 'standard';
  try { return fn(); } finally { scoped = before; }
}

/** The screens' default — set by the game shell from the game it shows. */
export function setScreenMarketModel(model: MarketModel | undefined): void {
  screenModel = model ?? 'standard';
}

/** The per-unit loss (severity) trend per year for the line, under the model in force. */
export const severityTrendPerYear = (line: CoverageLine): number =>
  currentMarketModel() === 'residual' ? RESIDUAL_MARKET.lossTrend[line] : SEVERITY_TREND_PER_YEAR[line];

/** The exposure trend per year for the line: 0 in Standard, RESIDUAL_MARKET.exposureTrend in a Residual market room. */
export const exposureTrendPerYear = (line: CoverageLine): number =>
  currentMarketModel() === 'residual' ? RESIDUAL_MARKET.exposureTrend[line] : 0;

/** A cache key's model part: '' in Standard (every existing key unchanged), 'R|' in a Residual market room. */
export const modelKey = (): string => (currentMarketModel() === 'residual' ? 'R|' : '');

/**
 * A module-level cache with one Map per model: call it for the Map in force.
 * `clearAll` empties both (the harness's cold-cache reset).
 */
export function modelScopedMap<K, V>(): { (): Map<K, V>; clearAll(): void } {
  const standard = new Map<K, V>();
  const residual = new Map<K, V>();
  const get = (() => (currentMarketModel() === 'residual' ? residual : standard)) as { (): Map<K, V>; clearAll(): void };
  get.clearAll = () => { standard.clear(); residual.clear(); };
  return get;
}
