// ============================================================================
// A TEAM'S GAME, BUILT FROM THE ROOM — AND REPLAYED FROM IT.
//
// Pure: no React, no transport, no storage. useSessionGame calls these two
// functions and nothing else to build and advance a team's game, and the
// session proof in scripts/diagnostics/shock-check.ts calls the same two. That
// is what lets "a reloaded player rebuilds the same year" be PROVEN in node,
// against the code a reloading browser actually runs, rather than argued from
// a reading of the hook.
//
// ⚠ THE ROOM'S SHOCK SCHEDULE GOES THROUGH THE ENGINE'S OWN CONSTRUCTOR. It is
// passed to generateGameInstance as an argument, exactly as solo passes its
// (empty) list — this module does not attach it to an instance it built some
// other way. A second instance-assembly path is how two callers come to
// disagree, and this seam was left open until the constructor could take it.
//
// ⚠ A RELOAD IS A REBUILD. A session player keeps no save: every browser builds
// from the room's seed and schedule and replays each year on that team's own
// recorded decisions. So the schedule has to be in the room record, which it
// is, and has to reach the constructor on EVERY build, which is the line below.
// A rebuild that dropped it would replay the year without the wildfire and post
// numbers the team never played — the decisions-history defect's class.
// ============================================================================

import { marketModelOf, withMarketModel } from '../../utils/marketModel';
import { openingRoster } from '../../game/openingRoster';
import { scenarioInstance } from '../../utils/instanceGenerator';
import { runPriorHistory } from '../../utils/priorHistoryEngine';
import { commitSettledYear, openWorlds, playWorldsYear, settleWorldsYear, surplusRange, type SurplusRange } from '../../utils/worlds';
import { defaultDecisionSet, roundStartDecisions } from '../../utils/decisionDefaults';
import type { CoverageLine, GameSetupSettings, GameState, MarketLineInput, Member, PoolState, ResultSet, StartingFinancials } from '../../types/simulation';
import type { JsonValue, RoomView } from '../contract';
import { decisionsForYear } from './decisions';
import { gameShocksOn } from '../../utils/shockLosses';

export type RoomBuildInputs = Pick<RoomView,
  'seed' | 'yearCount' | 'startingYear' | 'eventName' | 'poolName' | 'shocks' | 'priorDevelopment' | 'developmentLevels'
  | 'developmentLevelsByYear' | 'shocksOn' | 'marketVersion' | 'market' | 'marketModel' | 'assessmentRules'> & Partial<Pick<RoomView, 'teamPoolNames'>>;

export interface BuiltTeamGame {
  gameState: GameState;
  startingFinancials: StartingFinancials;
  initialMembers: Member[];
  /** The opening: its result, and the game as it stands before year 1 — what its statement values. */
  opening: { result: ResultSet; gameState: GameState } | null;
}

function buildTeamGameImpl(
  r: RoomBuildInputs, lines: readonly CoverageLine[],
  // THE TEAM'S OWN POOL NAME (RoomView.teamPoolNames): a room where each team
  // names its pool passes the team's shown name here. Absent — an older room, or
  // a caller with no team in hand — the room's pool name, as before.
  teamPoolName?: string,
): BuiltTeamGame {
  const settings: GameSetupSettings = {
    // ⚠ THE ROOM'S POOL NAME, NOT THE EVENT'S. The engine's
    // GameSetupSettings.poolName is display-only — the Header chip and the
    // welcome memo — and every team in a room runs a pool of this name. The
    // host sets it apart from the event name the lobby shows; a room created
    // before it existed reads the event name (RoomView.poolName).
    poolName: (r.teamPoolNames && teamPoolName) || r.poolName || r.eventName,
    gameLength: r.yearCount,
    startingYear: r.startingYear,
    instanceId: r.seed,
    activeLines: [...lines],
    // ⚠ THE ROOM'S SETTING, SO EVERY TEAM IN A ROOM DEVELOPS ALIKE. It is no
    // longer stored-and-inert: the engine reads it per line, falling back to
    // PRIOR_DEVELOPMENT_DEFAULTS for any line the host did not set.
    priorDevelopment: r.priorDevelopment,
    // The room's adverse development levels (wip/adverse-development): every
    // team develops alike; a line absent reads the default.
    ...(r.developmentLevels ? { developmentLevels: { ...r.developmentLevels } } : {}),
    // ⚠ EACH YEAR'S OWN SETTINGS (wip/mid-game-edits): the levels the host set
    // for a year mid-game, and the shock switch pinned at setup. Every rebuild —
    // a reload, a rejoin on another device, a viewer — reads them, so a played
    // year is replayed on what was in force in it. A room never edited has
    // neither, and builds exactly as before.
    ...(r.developmentLevelsByYear ? { developmentLevelsByYear: JSON.parse(JSON.stringify(r.developmentLevelsByYear)) } : {}),
    ...(r.shocksOn !== undefined ? { shocksOn: r.shocksOn } : {}),
    // THE ROOM'S MARKET VERSION (pr/market-new-version): only a New-version room
    // writes it; every other room builds exactly as before.
    // ⚠ AND ONLY WITH THE MARKET ON (pr/admin-fixed-variable-split): New's fixed
    // admin is booked only in a year with a market result, so a New room with the
    // market Off books every dollar of admin as a share of premium, and its game
    // carries no version — its Annual Statement keeps the single General Admin
    // Expense line (utils/fixedAdmin showsAdminSplit). The engine books such a
    // room's admin identically either way.
    ...(r.marketVersion === 'new' && (r.market ?? 'off') !== 'off' ? { marketVersion: 'new' as const } : {}),
    // THE ROOM'S MARKET MODEL (pr/residual-market): only a Residual market room with the market on writes it
    // (a room cannot be created Residual with the market Off); every other room builds exactly as before.
    ...(r.marketModel === 'residual' && (r.market ?? 'off') !== 'off' ? { marketModel: 'residual' as const } : {}),
    // THE ROOM'S ASSESSMENT RULES (pr/assessment-rules): only a room created from
    // them on carries the flag; every other room builds exactly as before.
    ...(r.assessmentRules === 2 ? { assessmentRules: 2 as const } : {}),
    // ⚠ THE HOST SCHEDULES THE SHOCKS. On the new loss engine a session fires
    // only what the room scheduled and consults no probability; singleplayer
    // leaves this absent and draws from the catalogue. Read by nothing with
    // the flag off.
    shockTiming: 'host',
  };

  // THE ROOM'S SCHEDULE, THROUGH THE CONSTRUCTOR. An empty one writes no field.
  // The room's seed is the scenario number; the instance plays its fixed seed
  // (scenarioInstance), the same one single player and Test player build.
  const instance = scenarioInstance(r.seed, r.shocks);

  const { poolState, startingFinancials, priorHistory, earlyPreGameHistory } = runPriorHistory(instance, settings);

  // THE WORLDS (loss engine commit 4b): every world opens on the pre-game's
  // position, and every team in the room shares the same worlds' draws.
  const gameState: GameState = openWorlds({
    setup: settings,
    instance,
    currentYearNumber: 1,
    isStarted: true,
    isComplete: false,
    poolState,
    lockedResults: [],
    currentDecisions: defaultDecisionSet(1, gameShocksOn(settings, instance)),
    priorHistory,
    earlyPreGameHistory,
  });

  const openingResult = priorHistory.find(res => res.yearNumber === 0) ?? null;
  return {
    gameState,
    startingFinancials,
    // The same openingRoster the solo path calls, over THIS TEAM's lines. The
    // lines.WC read that stood here — mirroring App.tsx's own — is gone from
    // both callers at once, which is the only way to fix it without the session
    // assembling a GameState differently from solo.
    initialMembers: openingRoster(poolState, settings.activeLines),
    opening: openingResult ? { result: openingResult, gameState } : null,
  };
}

/**
 * One played year: its result and pool state, and the game as it stands after
 * it — the valuation the year's posted developed column is read at.
 */
export interface ProducedYear {
  result: ResultSet;
  poolState: PoolState;
  gameState: GameState;
  surplusRange: SurplusRange | null;
}

// Advance a team's game to `targetYear` (exclusive) on its own recorded
// decisions — an unlocked year plays its round's start (decisionsForYear). Returns the new
// state and every year it produced, oldest first.
function replayTeamYearsImpl(
  start: GameState,
  targetYear: number,
  decisionsByYear: Record<string, JsonValue> | undefined,
  market?: Record<string, Partial<Record<CoverageLine, MarketLineInput>>>,
  /** The room's RoomView.decisionReset: a year not locked plays its round's start. Absent is on. */
  reset = true,
): { state: GameState; produced: ProducedYear[] } {
  // MARKET COMPETITION: the team's stored market results, every year's, on the
  // setup the engine reads (setup.marketByYear; bookUnderwriting.ts). Each year
  // reads only its own entry, so the whole map is set once, whatever the year.
  let state = market ? { ...start, setup: { ...start.setup, marketByYear: market } } : start;
  const produced: ProducedYear[] = [];

  // ⚠ EVERY YEAR THE LOOP PRODUCES, NOT THE LAST ONE, each with its own pool
  // state — the caller posts all of them. See useSessionGame for the defect a
  // single slot caused.
  //
  // A loop rather than a single step: a tab that joined late, or was asleep
  // while the host advanced twice, has more than one year to catch up on and
  // must play them in order rather than skipping to the front.
  while (state.currentYearNumber < targetYear && !state.isComplete) {
    const year = state.currentYearNumber;
    // ⚠ THE YEAR'S OWN SET, NOT THE LATEST ONE. This loop is the whole reason
    // the room stores a history: it runs on a reload, replaying every year from
    // the seed, and reading one slot for all of them produced results the team
    // never played.
    const decisions = decisionsForYear(year, decisionsByYear, gameShocksOn(state.setup, state.instance), reset);
    const played = playWorldsYear(state, decisions);

    // ⚠ AN UNRESOLVED LOAN OFFER IS DECLINED, AND THAT IS A REAL
    // SIMPLIFICATION TO FLAG. Solo play pauses on a loan offer and asks the
    // player to authorize or decline it. A session year is triggered by the
    // host, not by the team, so there is nobody to ask at the moment it arises —
    // the team may not even have the tab focused. Declining is the choice that
    // changes nothing on its own initiative, matching the same reasoning as the
    // renewal and appetite defaults. An interactive loan step belongs in the
    // turn cycle later, before a deficient line is a realistic outcome in a
    // taught session.
    // Declined in every world, for the reason above.
    const settled = settleWorldsYear(state, played, []);

    const nextYear = year + 1;
    state = {
      ...state,
      currentYearNumber: nextYear,
      isComplete: nextYear > state.setup.gameLength,
      ...commitSettledYear(state, settled),
      currentDecisions: reset ? roundStartDecisions(nextYear, gameShocksOn(state.setup, state.instance)) : defaultDecisionSet(nextYear, gameShocksOn(state.setup, state.instance)),
    };
    produced.push({ result: settled.result, poolState: settled.poolState, gameState: state, surplusRange: surplusRange(state, year) });
  }
  return { state, produced };
}

/**
 * A TEAM'S GAME, BUILT UNDER ITS ROOM'S MARKET MODEL (pr/residual-market; utils/marketModel): a Residual market
 * room's pre-game history grows its books and trends its losses at the room's own rates, ending on the same 2026
 * book. Every other room builds exactly as before.
 */
export function buildTeamGame(...args: Parameters<typeof buildTeamGameImpl>): ReturnType<typeof buildTeamGameImpl> {
  const [r] = args;
  return withMarketModel(r.marketModel === 'residual' && (r.market ?? 'off') !== 'off' ? 'residual' : 'standard',
    () => buildTeamGameImpl(...args));
}

/** replayTeamYears under the game's own market model (utils/marketModel). */
export function replayTeamYears(...args: Parameters<typeof replayTeamYearsImpl>): ReturnType<typeof replayTeamYearsImpl> {
  return withMarketModel(marketModelOf(args[0]), () => replayTeamYearsImpl(...args));
}
