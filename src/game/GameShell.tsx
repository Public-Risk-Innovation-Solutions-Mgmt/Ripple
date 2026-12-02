// ============================================================================
// THE GAME, AS A PLAYER SEES IT — every tab, every page, both callers.
//
// ⚠ THIS IS App.tsx's RENDER BLOCK, MOVED. The tab list, the line-view bar, the
// page wiring and the loan modal slot are the ones that stood in App.tsx, with
// the same props and the same conditions. App.tsx is now the solo caller of it
// and the session player screen is the second; neither owns a copy.
//
// ⚠ EXTRACTING THE DERIVATION WITHOUT EXTRACTING THIS WOULD HAVE MISSED THE
// POINT. A session screen that called useGameDerivations and then wrote its own
// JSX would have a second copy of the page wiring instead of a second copy of
// the arithmetic — the same hazard one level up, and the harder one to spot,
// because it fails as a missing tab rather than a wrong number.
//
// WHAT THE TWO CALLERS DIFFER ON, AND ALL OF IT IS A PROP:
//
//   setupPage       solo passes SetupPage and gets the Game Setup tab; a
//                   session player has no setup because the ROOM owns the seed,
//                   the year count, the lines and the shock schedule. A player
//                   choosing any of them would fork their instance away from
//                   everyone else's.
//   onNewGame       absent in a session. The host owns the lifecycle.
//   onAdvanceYear   solo processes the year immediately; a session locks and
//                   waits for the host. Same button, same words, different verb
//                   underneath — which is the whole of the difference the
//                   session layer exists to make. ⚠ EITHER WAY IT RUNS ONLY
//                   FROM THE LOCK CONFIRMATION BOX's "Lock decisions": the
//                   button opens the box here, so every caller gets it.
//   loanPrompt      solo blocks on the modal; a session cannot (see JoinScreen).
//   banner          the save-failure banner, which is solo-only because a
//                   session player does not write the save at all.
// ============================================================================

import { marketModelOf, setScreenMarketModel } from '../utils/marketModel';
import React from 'react';
import { Layers, HardHat, Scale, Building2, ChevronRight } from 'lucide-react';

import type {
  CoverageLine, DecisionSet, GameState, LineView, Member, StartingFinancials,
} from '../types/simulation';
import { endingPosition } from '../utils/endingPosition';
import { LINE_FULL_NAME } from '../utils/lineDisplay';
import { EventNewsBanner, EventsPanel } from '../components/EventNews';
import { useGameDerivations } from './derivations';
import { claimsPoolStateAsOf, knownGameState, latestKnownYearNumber } from '../utils/knownYears';
import { selectResultView } from '../utils/lineHelpers';
import { openingRosterForLine } from './openingRoster';

import Header from '../components/Header';
import TabNav, { type TabId } from '../components/TabNav';
import DashboardPage from '../pages/DashboardPage';
import { gameShocksOn } from '../utils/shockLosses';
import DecisionsPage from '../pages/DecisionsPage';
import DecisionHistoryPage from '../pages/DecisionHistoryPage';
import FinancialsPage from '../pages/FinancialsPage';
import ResultsPage from '../pages/ResultsPage';
import MembershipPage from '../pages/MembershipPage';
import YearWalkthroughPanel from '../components/YearWalkthroughPanel';
import LockConfirmModal from '../components/LockConfirmModal';
import { lockSummary } from '../utils/lockSummary';
import { walkthroughHeader, walkthroughSheetRows } from '../utils/yearWalkthrough';
import ResultSpreadsheetPage from '../pages/ResultSpreadsheetPage';
import ResultsStatementPage from '../pages/ResultsStatementPage';
import type { MarketSurveyStandings } from '../utils/statementMarketSurvey';
import IntroductionPage from '../pages/IntroductionPage';
import DepartmentsPage from '../pages/DepartmentsPage';
import InvestmentsPage from '../pages/InvestmentsPage';
import RateIndicationPage from '../pages/RateIndicationPage';
import ModelPage from '../pages/ModelPage';
import { isHiddenTab, topBarTabs } from './tabs';
import type { TeamMarketShareOfYear } from '../session/contract';

const AUDIT_TAB: TabId = 'audit';
const SPREADSHEET_TAB: TabId = 'spreadsheet';

// ⚠ THE TOP BAR'S ORDER AND ITS HIDDEN TABS LIVE IN ./tabs.tsx — one list each,
// solo and multiplayer. A hidden tab is neither listed nor rendered.

// Pages that support the Pool / per-line view toggle (Stage 2.1; 'history'
// added in Stage 2.10 — each line now has its own real pre-game history —
// and 'statement', the Annual Statement, in its place since it replaced it).
// ⚠ 'membership' JOINED THIS LIST, AND IT IS THE REASON THE PAGE CAN BE HONEST.
// Its per-member experience columns are PER LINE — a member has one loss ratio
// on WC and another on GL, not one ratio — and until the bar existed the page
// read WC unconditionally whatever the pool wrote. The selector is what lets the
// three per-line columns name their line instead of assuming one.
const LINE_VIEW_PAGES: TabId[] = ['statement', 'dashboard', 'decisions', 'decisionHistory', 'financials', 'results', 'audit', 'membership'];

const LINE_VIEW_ICONS: Record<LineView, React.ReactNode> = {
  pool: <Layers size={14} />,
  WC: <HardHat size={14} />,
  GL: <Scale size={14} />,
  Property: <Building2 size={14} />,
};

export interface GameShellProps {
  gameState: GameState | null;
  startingFinancials: StartingFinancials | null;
  initialMembers: Member[];
  currentDecisions: DecisionSet;
  onDecisionsChange: (d: DecisionSet) => void;

  activeTab: TabId;
  onSelectTab: (t: TabId) => void;
  lineView: LineView;
  onSelectLineView: (v: LineView) => void;

  /** Omitted by a viewer — see Header. */
  onAdvanceYear?: () => void;
  canAdvance?: boolean;
  advanceLabel?: string;
  onNewGame?: () => void;

  /** The Game Setup page (solo): where a game starts. Off the top bar — see tabs.tsx. */
  setupPage?: React.ReactNode;
  /** Solo's loan modal. A session declines automatically and passes nothing. */
  loanPrompt?: React.ReactNode;
  /** Solo's save-failure banner, above the header. */
  banner?: React.ReactNode;
  /**
   * An extra reason the decisions page is read-only, on top of the game being
   * complete. A session player is locked out once they have submitted the
   * current year — that is what lock-and-wait means on this screen.
   */
  decisionsDisabled?: boolean;
  /** Rendered under the tab bar. The session's lock/waiting strip lives here. */
  statusStrip?: React.ReactNode;
  /** A hosted session's screen — players and viewers. Hides tabs.tsx's MULTIPLAYER_HIDDEN_TABS too. */
  multiplayer?: boolean;
  /**
   * A hosted session's own room market share and its year — for the header,
   * the Results page and the Calculation Audit. Absent in single player, which
   * shows no market share anywhere.
   */
  roomMarketShare?: TeamMarketShareOfYear | null;
  /** A hosted team's number, for the top bar's "Team N | name" (Header.teamNumber). */
  teamNumber?: number;
  /**
   * Whether the Year Walkthrough — on screen and in the Results download — may
   * show the scenario's fixed seed. ⚠ TEST PLAYER ONLY: single player and a
   * hosted team leave it unset and see the version alone.
   */
  showSeed?: boolean;
  /**
   * The Market Survey tab's page — a hosted session's alone (session/screens/
   * MarketSurveyTab); the tab is hidden without `multiplayer` (tabs.ts).
   */
  marketSurvey?: React.ReactNode;
  /**
   * A hosted session's standings for the Annual Statement's Market Survey
   * section — the same RoomView.standings the Market Survey tab reads, with the
   * viewing team. Absent in single player and Test player, whose section shows
   * the player's own pool.
   */
  statementStandings?: MarketSurveyStandings;
  /**
   * ⚠ A FIRST SLICE, NOT THE FINISHED RULE — per-tab "has this tab had
   * activity", driving the Decisions sub-menu's "n of N" badge, keyed by
   * LineView so Pool ('pool') and each line share one map. Today a caller
   * sets a line from one signal (its reinsurance choice differing from
   * the round's start) and Pool from one of its own (investment allocation
   * differing from the round's start); more can OR into either side later.
   * `undefined` (the default) renders no badge at all, which is what a
   * caller that has not wired this up yet — solo, today — gets.
   */
  lineActivity?: Partial<Record<LineView, boolean>>;
  /**
   * ⚠ A SEPARATE SIGNAL FROM lineActivity, NOT A DUPLICATE OF IT — clicking
   * Next (TabNav's onNext) means "I reviewed this tab," independent of
   * whether anything on it actually changed from the round's start. Called with
   * the tab being LEFT. Absent: Next behaves as a plain step, same as before
   * this existed.
   */
  onLineReviewed?: (line: LineView) => void;
}

export default function GameShell({
  gameState, startingFinancials, initialMembers, currentDecisions, onDecisionsChange,
  activeTab, onSelectTab, lineView, onSelectLineView,
  onAdvanceYear, canAdvance, advanceLabel, onNewGame,
  setupPage, loanPrompt, banner, decisionsDisabled, statusStrip, multiplayer, roomMarketShare, teamNumber, showSeed, marketSurvey, statementStandings,
  lineActivity, onLineReviewed,
}: GameShellProps) {
  // THE SCREENS PRICE AND TREND AS THIS GAME DOES (pr/residual-market; utils/marketModel): set before any
  // panel below renders, from the one game this browser shows. Standard for every game but a Residual market
  // room's, so single player and Test player read exactly what they always did.
  setScreenMarketModel(gameState ? marketModelOf(gameState) : 'standard');
  const isStarted = gameState?.isStarted ?? false;
  const activeLines = gameState?.setup.activeLines ?? [];
  // The sub-menu's "n of N" badge — Pool plus each active line.
  const lineActivityTotal = activeLines.length + 1;
  const lineActivityDone = lineActivity
    ? (lineActivity.pool ? 1 : 0) + activeLines.filter(l => lineActivity[l]).length
    : 0;

  const d = useGameDerivations(gameState, lineView, currentDecisions);

  // THE LOCK CONFIRMATION: the header's lock button opens the box; only its
  // "Lock decisions" calls the caller's onAdvanceYear, once. The box closes
  // before the call, so a second click cannot lock twice.
  const [confirmingLock, setConfirmingLock] = React.useState(false);
  const openLockConfirm = React.useCallback(() => setConfirmingLock(true), []);
  const cancelLock = React.useCallback(() => setConfirmingLock(false), []);
  const confirmLock = React.useCallback(() => {
    setConfirmingLock(false);
    onAdvanceYear?.();
  }, [onAdvanceYear]);
  const lockYear = gameState ? gameState.setup.startingYear + gameState.currentYearNumber - 1 : '';

  // ⚠ RESULTS SHOW THROUGH THE YEAR JUST COMPLETED (utils/knownYears): every
  // screen that shows results reads the KNOWN view — cut at the latest known
  // year, the top bar's year — and only Decisions, Decision History, the Rate
  // Indication and the Model tab's rate read the whole game. Since the year in
  // progress is never played until it is locked, the two cut at the same year;
  // the known view stays so the rule has one home.
  const known = React.useMemo(() => (gameState ? knownGameState(gameState) : null), [gameState]);
  const knownYear = gameState ? latestKnownYearNumber(gameState) : Number.POSITIVE_INFINITY;
  const knownViewResults = React.useMemo(() => d.viewResults.filter(r => r.yearNumber <= knownYear), [d.viewResults, knownYear]);
  const knownPriorResults = React.useMemo(() => d.viewPriorResults.filter(r => r.yearNumber <= knownYear), [d.viewPriorResults, knownYear]);
  // ⚠ EVERY KNOWN YEAR, PRE-GAME INCLUDED, for the pages that listed played
  // years alone. Before the first lock the newest known year is 2026 — the
  // opening, a pre-game year — and a list of played years would be empty.
  // Oldest first: the early pre-game, then the rest.
  const knownPreGame = React.useMemo(() => (known ? [...(known.earlyPreGameHistory ?? []), ...known.priorHistory] : []), [known]);
  const knownPreGameView = React.useMemo(() => selectResultView(knownPreGame, lineView), [knownPreGame, lineView]);
  // The claims workbook reads the live reserve cohorts, so it is handed them as
  // they stood at the latest known year — the game's, and world 1's for its claims.
  const knownClaimsPool = React.useMemo(() => (gameState
    ? claimsPoolStateAsOf(gameState.poolState, [...(gameState.earlyPreGameHistory ?? []), ...gameState.priorHistory, ...gameState.lockedResults], knownYear)
    : undefined), [gameState, knownYear]);
  const knownClaimsWorld = React.useMemo(() => {
    const w = gameState?.worlds?.[0];
    if (!gameState || !w) return undefined;
    return {
      lockedResults: w.lockedResults.filter(r => r.yearNumber <= knownYear),
      poolState: claimsPoolStateAsOf(w.poolState, [...(gameState.earlyPreGameHistory ?? []), ...gameState.priorHistory, ...w.lockedResults], knownYear),
    };
  }, [gameState, knownYear]);

  // A hidden tab is neither listed nor rendered (tabs.tsx).
  const hidden = (t: TabId) => isHiddenTab(t, !!multiplayer);
  const tabs = React.useMemo(
    () => topBarTabs({ multiplayer: !!multiplayer, hasSetup: setupPage !== undefined })
      .map(t => ({ ...t, disabled: !isStarted && t.id !== 'setup' })),
    [isStarted, setupPage, multiplayer],
  );
  // ⚠ A HIDDEN TAB ASKED FOR SHOWS THE FIRST LISTED ONE. Callers still name
  // tabs that may be hidden (a restored save lands on Dashboard); the setup
  // page is the exception — it is where a solo game starts, off the bar.
  const shownTab: TabId = activeTab === 'setup' || !hidden(activeTab) ? activeTab : (tabs[0]?.id ?? activeTab);

  return (
    <div className="min-h-screen bg-gray-50 game-content-top">
      {banner}
      <Header
        gameState={known}
        onNewGame={onNewGame}
        onAdvanceYear={onAdvanceYear ? openLockConfirm : undefined}
        canAdvance={canAdvance}
        advanceLabel={advanceLabel}
        // ⚠ THE TOP BAR READS THE POOL EVERYWHERE BUT A LINE ON DECISIONS. The
        // line view outlives the tab it was picked on, so the bar used to keep a
        // line's figures on every other tab; only the Decisions page, where a
        // line is being decided, shows that line's. The bar names which it shows.
        lineView={shownTab === 'decisions' ? lineView : 'pool'}
        roomMarketShare={roomMarketShare}
        teamNumber={teamNumber}
      />

      {isStarted && (
        <TabNav
          tabs={tabs}
          activeTab={shownTab}
          onSelect={onSelectTab}
          topClass="game-tabs-top"
          heightVar="--game-tabs-h"
        />
      )}

      {isStarted && LINE_VIEW_PAGES.includes(shownTab) && (
        <TabNav<LineView>
          tabs={[
            { id: 'pool' as LineView, label: 'Pool', icon: LINE_VIEW_ICONS.pool },
            ...activeLines.map(line => ({ id: line as LineView, label: LINE_FULL_NAME[line], icon: LINE_VIEW_ICONS[line] })),
          ]}
          activeTab={lineView}
          onSelect={onSelectLineView}
          onNext={onLineReviewed}
          topClass="game-line-tabs-top"
          zIndex={20}
          showArrows
          trailing={lineActivity && (
            <span
              data-testid="line-activity-badge"
              className={`ml-2 shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${
                lineActivityDone === lineActivityTotal ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'
              }`}
            >
              {lineActivityDone} of {lineActivityTotal}
            </span>
          )}
        />
      )}

      {statusStrip}

      {confirmingLock && onAdvanceYear && gameState && (
        <LockConfirmModal
          year={lockYear}
          summary={lockSummary(currentDecisions, activeLines)}
          onConfirm={confirmLock}
          onCancel={cancelLock}
        />
      )}

      {/* THE NEWS OF AN EVENT (components/EventNews): the year just played, off
          the whole game — the same year the result screens now show. */}
      {isStarted && gameState && (
        <EventNewsBanner played={gameState.lockedResults} startingYear={gameState.setup.startingYear} />
      )}

      <main>
        {shownTab === 'setup' && setupPage}

        {shownTab === 'introduction' && gameState && (
          <IntroductionPage gameState={gameState} />
        )}

        {shownTab === 'investments' && !hidden('investments') && gameState && <InvestmentsPage gameState={gameState} />}

        {shownTab === 'rateIndication' && gameState && (
          <RateIndicationPage gameState={gameState} decisions={currentDecisions} multiplayer={!!multiplayer} />
        )}

        {/* Hidden everywhere since the tab cleanup (HIDDEN_TABS), so never rendered. */}
        {shownTab === 'model' && !hidden('model') && gameState && known && (
          <ModelPage gameState={gameState} knownState={known} decisions={currentDecisions} />
        )}

        {shownTab === 'departments' && !hidden('departments') && gameState && (
          <DepartmentsPage gameState={gameState} currentDecisions={currentDecisions} />
        )}

        {shownTab === 'dashboard' && !hidden('dashboard') && gameState && startingFinancials && (
          <DashboardPage
            lockedResults={knownViewResults}
            historicalYears={d.historicalYears}
            startingFinancials={startingFinancials}
            currentYearNumber={gameState.currentYearNumber}
            lineView={lineView}
            // ⚠ COMPUTED FROM THE WHOLE GAME STATE, NOT FROM `viewResults`, and
            // passed in rather than derived inside the page. The panel shows
            // every line at once whatever the line view is set to — the contrast
            // between a short-tail and a long-tail runoff is the lesson — and
            // DashboardPage only ever receives the filtered slice.
            endingPositionRows={endingPosition(gameState)}
            gameComplete={gameState.isComplete}
          />
        )}

        {shownTab === 'statement' && known && (
          <ResultsStatementPage gameState={known} lineView={lineView} standings={statementStandings} />
        )}

        {shownTab === 'decisions' && gameState && (
          <EventsPanel played={gameState.lockedResults} startingYear={gameState.setup.startingYear} />
        )}
        {shownTab === 'decisions' && gameState && (
          <DecisionsPage
            /* ⚠ priorProgramIds AND activeLines ARE NO LONGER PASSED. The
               first derived each program's tenure for the Risk Control
               Programs tiles and the second gated which tiles were offered;
               the tiles are removed — risk control is a per-line slider now —
               and neither prop had another reader on that screen. The
               derivation itself is not lost: simulationEngine rebuilds the
               same list from lockedResults for the engine's own read. */
            memberLossHistory={gameState.poolState.memberLossHistory ?? {}}
            allMarketMembers={gameState.poolState.allMarketMembers}
            membershipHistory={gameState.poolState.membershipHistory}
            decisions={currentDecisions}
            onChange={onDecisionsChange}
            yearNumber={gameState.currentYearNumber}
            programYear={gameState.setup.startingYear + gameState.currentYearNumber - 1}
            disabled={gameState.isComplete || decisionsDisabled}
            lineView={lineView}
            lineLoanInfo={d.lineLoanInfo}
            shocks={gameShocksOn(gameState.setup, gameState.instance)}
            lastLineResult={d.lastLineResult}
            fundingConsequence={d.fundingConsequence}
            book={d.decisionLineBook}
            underwriting={d.underwriting}
            riskControlCost={d.riskControlCost}
          />
        )}

        {/* ⚠ A SECOND LOCK BUTTON, NOT A DIFFERENT ONE — same openLockConfirm
            as the header's, so a long line screen (reinsurance, aggregate
            cover, dividend/assessment) doesn't need a scroll back to the top
            to lock. ⚠ THE LAST TAB ONLY, NOT EVERY LINE — the sub-menu's
            final tab (whichever line that is: Property if the room plays
            all three, General Liability if it doesn't, and so on), so a
            team reviewing WC then GL then Property sees it exactly once,
            at the end of the review, rather than repeated on every line.
            Pool is never the last tab (it's always first), so it stays
            header-only along with every line before the last one. */}
        {shownTab === 'decisions' && gameState && !gameState.isComplete
          && lineView === activeLines[activeLines.length - 1] && onAdvanceYear && (
          // ⚠ SAME WRAPPER AS DecisionsPage's OWN (max-w-screen-2xl mx-auto
          // px-4) AND THE HEADER'S — this is a sibling of DecisionsPage
          // inside <main>, which has no padding of its own, so without this
          // the button sits at the true viewport edge instead of the same
          // inset every card and the header button already share.
          <div className="max-w-screen-2xl mx-auto px-4">
            <div className="mt-6 mb-6 flex justify-end">
              <button
                type="button"
                onClick={openLockConfirm}
                disabled={!canAdvance}
                className="flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-sm font-bold text-white hover:bg-brand-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {advanceLabel ?? `Lock Program Year ${lockYear}`}
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}

        {shownTab === 'decisionHistory' && gameState && (
          <DecisionHistoryPage lockedResults={d.viewResults} lineView={lineView} />
        )}

        {shownTab === 'marketSurvey' && !hidden('marketSurvey') && marketSurvey}

        {shownTab === 'financials' && !hidden('financials') && gameState && startingFinancials && (
          <FinancialsPage
            lockedResults={knownViewResults}
            priorResults={knownPriorResults}
            lineView={lineView}
          />
        )}

        {shownTab === 'results' && !hidden('results') && gameState && (
          <ResultsPage lockedResults={[...knownPreGameView, ...knownViewResults]} lineView={lineView} roomMarketShare={roomMarketShare} />
        )}

        {shownTab === SPREADSHEET_TAB && !hidden(SPREADSHEET_TAB) && known && (
          <ResultSpreadsheetPage
            lockedResults={known.lockedResults}
            preGameResults={knownPreGame}
            priorHistory={known.priorHistory}
            instance={known.instance}
            activeLines={known.setup.activeLines}
            instanceId={known.setup.instanceId}
            poolState={knownClaimsPool ?? known.poolState}
            claimsWorld={knownClaimsWorld}
            walkthroughRows={gameState
              ? () => walkthroughSheetRows(gameState, walkthroughHeader(gameState.instance, !multiplayer && !!showSeed), roomMarketShare)
              : undefined}
          />
        )}

        {/* ⚠ THE YEAR WALKTHROUGH IS THE WHOLE TAB, IN EVERY MODE. The old
            Calculation Audit page (pages/CalculationAuditPage) is unrouted; its
            derivations are still held to the engine by audit-formula-check. The
            seed is Test player's alone — never a team's or single player's. */}
        {shownTab === AUDIT_TAB && !hidden(AUDIT_TAB) && gameState && (
          <YearWalkthroughPanel gameState={gameState} lineView={lineView}
            showSeed={!multiplayer && !!showSeed} roomMarketShare={roomMarketShare} />
        )}

        {shownTab === 'membership' && gameState && startingFinancials && (
          <MembershipPage
            lockedResults={known?.lockedResults ?? gameState.lockedResults}
            startingFinancials={startingFinancials}
            {...{
              /* ⚠ THE PRE-YEAR-1 FALLBACK FOLLOWS THE VIEW TOO. Before any year
                 is locked the page has no result to read, so it falls back to
                 the opening roster — and on a line view that has to be THAT
                 LINE's opening members, not the pool union, or the page shows
                 116 members under a WC heading for exactly one turn. Derived
                 from poolState rather than stored; see openingRosterForLine. */
            }}
            initialMembers={lineView === 'pool'
              ? initialMembers
              : openingRosterForLine(gameState.poolState, lineView)}
            startingYear={gameState.setup.startingYear}
            memberLossHistory={gameState.poolState.memberLossHistory ?? {}}
            lineView={lineView}
            activeLines={gameState.setup.activeLines}
          />
        )}
      </main>

      {loanPrompt}
    </div>
  );
}

export type { CoverageLine };
