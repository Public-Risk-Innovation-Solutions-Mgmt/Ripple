// ============================================================================
// /join/CODE AND /view/CODE — ONE SCREEN, TWO ROLES.
//
// ⚠ THEY ARE THE SAME SCREEN BECAUSE THEY ARE THE SAME DATA. A viewer builds the
// same game from the same room, plays the same years through the same engine and
// renders the same GameShell — eleven tabs, the decisions page, results,
// financials, audit, spreadsheet, membership. A second component rendering the
// same state read-only would be a second rendering path for one dataset, which
// is precisely the hazard the GameShell extraction existed to remove. The role
// is a parameter, not a fork.
//
// WHAT THE ROLE ACTUALLY CHANGES, AND IT IS ALL OF IT:
//
//   joining    a player NAMES its team and CHOOSES ITS COVERAGE LINES, and that
//              join is the moment the team comes into being. A viewer picks from
//              the teams that already exist, claims nothing, and any number may
//              watch the same one.
//   submitting a player's header button submits and locks. A viewer HAS NO
//              BUTTON — not a disabled one, because a disabled control still
//              invites the click and still implies the screen might write.
//   decisions  read-only for a viewer, always. The controls RENDER rather than
//              disappear: the table is discussing what the driver chose, so the
//              watcher needs to see the settings, not an empty panel.
//
// ⚠ WHAT A VIEWER SEES IN THE DECISION CONTROLS IS THE LAST SUBMITTED SET, NOT
// THE DRIVER'S LIVE EDITS, AND THAT IS A PROPERTY OF THE ROOM RATHER THAN OF
// THIS SCREEN. Decisions reach the room on submit; there is no per-keystroke
// write and deliberately so — a post per slider drag is the thing the save
// debounce exists to avoid. So while a driver is still deciding, its watchers
// see what that team locked LAST time, and the moment it locks, the next poll
// shows this year's real choices. Live mirroring would need a presence channel
// that does not exist and that nothing else wants.
//
// ⚠ A VIEWER'S NUMBERS ARE THE DRIVER'S NUMBERS BY CONSTRUCTION. Same seed, same
// LINES, same decisions, same engine, so the same results — not copied over the
// wire, and not trusted from it. The viewer never posts (see useSessionGame):
// the scoreboard belongs to the team that drives it.
//
// ⚠ COVERAGE LINES ARE CHOSEN ONCE AND THE SCREEN SAYS SO TWICE. Before the
// choice, the form states that it is permanent; after it, the status strip shows
// the set with no control to change it. Behind both, the transport refuses a
// rejoin asking for a different set — because a team's pre-game, its roster and
// its whole claim history are a function of the lines it opened with, so
// changing them mid-game would restart its book rather than adjust it.
// ============================================================================

import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Clock, Copy, Eye, KeyRound, Loader2, Lock, Users } from 'lucide-react';
import { sessionTransport, isSessionError, type SessionError } from '../index';
import { newSessionToken, eventStatusOf, mayCreateTeam, teamLabel, teamDisplayName, teamNameProblem, teamNameTaken, sameTeamName, TEAM_NAME_MAX, TEAM_NAME_MIN, SessionError as SessionErrorClass, type EventStatus } from '../contract';
import { clearActive, forgetTeamCredential, loadActive, loadHeld, rememberTeamCredential, saveActive } from '../client/identity';
import { useRoom } from '../client/useRoom';
import { navigate } from '../client/navigation';
import { decisionsForYear, decisionsFromJson, decisionsToJson } from '../client/decisions';
import { useSessionGame } from '../client/useSessionGame';
import { marketLockInputFor } from '../client/marketLock';
import MarketSurveyTab from './MarketSurveyTab';
import GameShell from '../../game/GameShell';
import type { TabId } from '../../components/TabNav';
import type { DecisionSet, LineView } from '../../types/simulation';
import { LINE_FULL_NAME } from '../../utils/lineDisplay';


export type PlayRole = 'player' | 'viewer';

interface Props {
  code: string;
  role: PlayRole;
}

// ============================================================================
// TEAM LEADER OR VIEWER — the choice the lobby hands off to.
//
// ⚠ THE GREYING IS A COURTESY, NOT THE RULE. The server refuses a new team once
// the event is IN_PROGRESS (EVENT_IN_PROGRESS, from the same contract function
// this reads), so a client that skips the lobby and posts straight to /join
// meets the same answer. This exists so a player is told WHY before they type a
// name, rather than after.
//
// ⚠ IT DOES NOT GOVERN A REJOIN. A browser already holding a team's credential
// sees the resume block above this and takes its seat at any status — which is
// why this renders beside that block rather than in place of it.
function RoleChoice({ code, role, status, currentYear }: {
  code: string; role: PlayRole; status: EventStatus; currentYear: number;
}) {
  const lateForTeams = !mayCreateTeam(status);
  return (
    <div data-testid="role-choice" className="mt-4 grid grid-cols-2 gap-3">
      <div
        data-testid={lateForTeams ? 'team-leader-unavailable' : 'team-leader'}
        className={`rounded-xl border p-4 ${
          lateForTeams ? 'border-slate-200 bg-slate-50'
          : role === 'player' ? 'border-blue-300 bg-white ring-1 ring-blue-100'
          : 'border-slate-200 bg-white'}`}
      >
        <div className="flex items-center gap-2">
          <span className={lateForTeams ? 'text-black' : 'text-blue-600'}>
            {lateForTeams ? <Lock size={14} /> : <Users size={14} />}
          </span>
          <p className={`text-sm font-semibold ${lateForTeams ? 'text-black' : 'text-slate-900'}`}>Team Leader</p>
          {lateForTeams && (
            <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-500">UNAVAILABLE</span>
          )}
        </div>
        <p className="mt-1 text-xs text-slate-500">
          {lateForTeams
            ? status === 'FINISHED'
              ? 'This event has finished, so no new teams can join. You can still watch it.'
              : `This event is already in year ${currentYear}, so no new teams can join. You can still watch it.`
            : 'Name your team and make its decisions each year.'}
        </p>
        {!lateForTeams && role === 'viewer' && (
          <button
            type="button"
            data-testid="switch-to-player"
            onClick={() => navigate(`/join/${code}`)}
            className="mt-2 text-xs font-medium text-brand-600"
          >
            Join as a team instead
          </button>
        )}
      </div>

      <div
        data-testid="viewer-option"
        className={`rounded-xl border p-4 ${
          role === 'viewer' ? 'border-blue-300 bg-white ring-1 ring-blue-100' : 'border-slate-200 bg-white'}`}
      >
        <div className="flex items-center gap-2">
          <span className="text-blue-600"><Eye size={14} /></span>
          <p className="text-sm font-semibold text-slate-900">Viewer</p>
        </div>
        <p className="mt-1 text-xs text-slate-500">Follow a team without playing. Watching claims nothing.</p>
        {role === 'player' && (
          <button
            type="button"
            data-testid="switch-to-viewer"
            onClick={() => navigate(`/view/${code}`)}
            className="mt-2 text-xs font-medium text-brand-600"
          >
            Watch instead
          </button>
        )}
      </div>
    </div>
  );
}

// ⚠ SHOWN EXACTLY ONCE, AND NOTHING HERE PERSISTS IT. This renders off plain
// component state (enter()'s success branch sets it, directly from the join
// response) — never written to identity.ts, never re-derived from anything
// stored. A reload loses it, same as the server never handing it back a
// second time; the only way back into this team from a new device after that
// is a reclaim with this code, which is the whole point of saving it now.
// ⚠ EXPORTED — ClaimScreen.tsx reuses this exact component for the recovery
// code a hand-off claim reissues (contract.ts's ReclaimTeamResponse). It
// takes nothing PlayScreen-specific, so sharing it beats a second copy.
export function RecoveryCodeModal({ code, onClose }: { code: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
        <div className="flex items-center gap-2">
          <span className="text-blue-600"><KeyRound size={18} /></span>
          <h2 className="text-lg font-bold text-slate-900">Save your recovery code</h2>
        </div>
        <p className="mt-2 text-sm text-slate-500">
          If you lose this device, this code is the only way back into your team from another
          one. We won&rsquo;t show it again.
        </p>
        <div className="mt-4 flex items-center justify-center gap-3 rounded-lg border border-slate-300 bg-slate-50 py-4">
          <span data-testid="recovery-code" className="font-mono text-3xl tracking-widest text-slate-900">{code}</span>
          <button
            type="button"
            onClick={() => { void navigator.clipboard?.writeText(code).then(() => setCopied(true)); }}
            className="text-black hover:text-slate-700"
            aria-label="Copy recovery code"
          >
            <Copy size={16} />
          </button>
        </div>
        {copied && <p className="mt-1.5 text-center text-xs text-emerald-600">Copied.</p>}
        <button
          type="button"
          data-testid="recovery-code-saved"
          onClick={onClose}
          className="mt-5 w-full rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-700"
        >
          I&rsquo;ve saved it
        </button>
      </div>
    </div>
  );
}

export default function PlayScreen({ code, role }: Props) {
  const isViewer = role === 'viewer';

  const active = loadActive(code);
  const [token, setToken] = useState<string | undefined>(
    active.role === role ? active.teamToken : undefined,
  );
  const heldCreds = loadHeld(code).teams.filter(c => c.role === role);

  const [claiming, setClaiming] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const [actionError, setActionError] = useState<SessionError | null>(null);
  // Set only on a creating join's response — see enter() and RecoveryCodeModal.
  const [showRecoveryCode, setShowRecoveryCode] = useState<string | null>(null);

  // ---- reclaiming a team on this device, by recovery code -----------------
  const [showReclaim, setShowReclaim] = useState(false);
  const [reclaimName, setReclaimName] = useState('');
  const [reclaimCode, setReclaimCode] = useState('');
  const [reclaiming, setReclaiming] = useState(false);
  const [reclaimError, setReclaimError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [decisions, setDecisions] = useState<DecisionSet | null>(null);
  // Auto-save (Mike's device-switching guide, Step 5): "Saving…"/"Saved",
  // shown beside the status strip's locked/open indicator.
  const [draftStatus, setDraftStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const lastSavedDecisions = useRef<string | null>(null);
  // ⚠ ALWAYS THE ROUND'S START, EVEN WHEN A DRAFT IS WHAT'S SHOWN — the sub-menu's
  // per-line activity indicator asks "has this line changed from what happens
  // if nothing is touched this year", not "does it differ from the draft",
  // so the baseline is the same decisionsForYear() seed regardless of which
  // one actually populates the form. Set once per year, beside seededYear.
  const baselineDecisions = useRef<DecisionSet | null>(null);
  // ⚠ A SEPARATE ACTIVITY SIGNAL, NOT A DATA DIFF — "clicked Next past this
  // tab" means the team reviewed it, whether or not anything on it actually
  // changed from the round's start. Same lifetime as baselineDecisions: reset
  // once per year, beside it.
  const reviewedViaNext = useRef<Set<LineView>>(new Set());

  const [activeTab, setActiveTab] = useState<TabId>('decisions');
  const [lineView, setLineView] = useState<LineView>('pool');

  const { room, you, error, loading, refresh } = useRoom(code, token);
  const game = useSessionGame(code, room, you, token);

  // ⚠ HOISTED ABOVE EVERY EARLY RETURN BELOW, because the auto-save effect
  // further down needs `locked` and hooks cannot follow a conditional return.
  // Null-safe: `room`/`you` are not yet known this early in a fresh mount.
  const myTeam = room?.teams.find(t => t.name === you?.teamName);
  // What is wrong with the pool name being typed (the contract's rules), or
  // another team already holding it in any case — null when it may be used.
  // ⚠ A NAME THIS BROWSER ALREADY HOLDS IS ITS OWN TEAM RETURNING (a rejoin),
  // not a collision — the held credential goes with it (enter, below).
  const holdsDraft = heldCreds.some(c => sameTeamName(c.teamName, nameDraft));
  const joinNameProblem = teamNameProblem(nameDraft)
    ?? (room && !holdsDraft && teamNameTaken(room.teams, nameDraft) ? 'Another team in this room already has that name.' : null);
  const locked = myTeam?.locked ?? false;

  // ⚠ SET HERE, NEVER INFERRED FROM error ALONE — error.code is BAD_TOKEN for
  // this AND for a stray/forged token that never belonged to anyone, and the
  // two need different words. This only fires when `token` was already set
  // (see the guard below): a credential THIS DEVICE believed was good, that
  // the server has since stopped honouring — which, for a token minted by a
  // join or a reclaim on this very device, means another device reclaimed the
  // team out from under it. See Mike's device-switching guide, Step 7.4.
  const [movedAway, setMovedAway] = useState(false);
  // ⚠ THE HOST REMOVED THIS TEAM (removeTeam) — a player's or a viewer's. Its
  // credentials are forgotten here and useRoom has stopped polling; the screen
  // says so until the person chooses to join again, as a new team, with a new token.
  const [removedTeam, setRemovedTeam] = useState<string | null>(null);
  useEffect(() => {
    if (error?.code === 'TEAM_REMOVED' && token) {
      const held = loadActive(code);
      setRemovedTeam(held.teamToken === token ? held.teamName ?? null : you?.teamName ?? null);
      clearActive(code);
      forgetTeamCredential(code, token);
    }
  }, [error, token, code, you]);
  useEffect(() => {
    if (error?.code === 'BAD_TOKEN' && token) {
      clearActive(code);
      forgetTeamCredential(code, token);
      setToken(undefined);
      setMovedAway(true);
    }
  }, [error, token, code]);

  // Reseed on year change: the round's own locked set if there is one, else the
  // round's starting values — the reset, every round (decisionDefaults
  // resetDecisionSet). Nothing carries from the year before, for a player or a
  // viewer of one.
  const seededYear = useRef<number | null>(null);
  // Per team NAME: the token this tab minted for its first join attempt, held
  // so a retry presents the same one. See JoinRequest.token.
  const joinTokenRef = useRef<Record<string, string>>({});
  useEffect(() => {
    if (!room || you?.role !== role) return;
    if (seededYear.current === room.currentYear) return;
    seededYear.current = room.currentYear;
    // Seeding the editable set is the same question the replay asks: what was
    // this team playing in this year? For an unlocked year that is the round's
    // start — the reset — and never an earlier lock.
    // The room's shocks: a host-scheduled room fires its schedule, so its
    // switch is whether anything is scheduled (shockLosses.gameShocksOn).
    const roundStart = decisionsForYear(room.currentYear, you.decisionsByYear, room.shocks.length > 0, room.decisionReset === true);
    baselineDecisions.current = roundStart;
    reviewedViaNext.current = new Set();
    // ⚠ A SAVED DRAFT WINS OVER THE ROUND'S START, THE FIRST TIME THIS YEAR IS
    // SEEDED. This runs exactly once per year transition, before anything is
    // held locally for that year yet, so the draft (if any) is always "newer
    // than anything held locally" in the simple sense Mike's guide asks for —
    // see CallerView.draft, which is never present for an already-locked year.
    if (you.draft && you.draft.yearNumber === room.currentYear) {
      const restored = { ...decisionsFromJson(you.draft.decisions), yearNumber: room.currentYear } as DecisionSet;
      setDecisions(restored);
      // Primed so the auto-save effect below does not immediately re-POST
      // content that is already saved.
      lastSavedDecisions.current = JSON.stringify(restored);
      return;
    }
    setDecisions(roundStart);
  }, [room, you, role]);

  // ---- per-tab activity, for the Decisions sub-menu's indicator -----------
  //
  // ⚠ SIGNALS SO FAR, EACH OR'D TOGETHER PER TAB: a line's reinsurance
  // selection, its funding confidence level (the slider OR the Expected
  // toggle — either one moving counts, same as the funding panel's own
  // "changed from Expected" read), and Pool's investment allocation, each
  // compared against the round's start — PLUS "clicked Next past this tab"
  // (reviewedViaNext), which is not a data comparison at all; for Pool, also
  // leaving it for a line (handleSelectLineView). More signals
  // can OR in later; this is deliberately a first slice, not the finished
  // rule. `undefined` while there is no baseline yet (still loading) —
  // GameShell renders nothing in that case rather than a misleading "0 of N".
  const lineActivity: Partial<Record<LineView, boolean>> | undefined = decisions && baselineDecisions.current
    ? {
        pool: reviewedViaNext.current.has('pool')
          || JSON.stringify(decisions.assetAllocation) !== JSON.stringify(baselineDecisions.current.assetAllocation),
        ...Object.fromEntries((you?.lines ?? []).map(line => {
          const mine = decisions.byLine[line];
          const base = baselineDecisions.current!.byLine[line];
          return [line, (
            reviewedViaNext.current.has(line)
            || mine?.reinsuranceOption !== base?.reinsuranceOption
            || mine?.fundingAtExpected !== base?.fundingAtExpected
            || mine?.fundingConfidenceLevel !== base?.fundingConfidenceLevel
          )];
        })),
      }
    : undefined;

  /** TabNav's onNext — "I reviewed this tab," independent of whether its data changed. */
  function handleLineReviewed(line: LineView) {
    reviewedViaNext.current.add(line);
  }

  /**
   * The sub-menu's line selection. LEAVING POOL FOR A LINE COUNTS POOL AS
   * REVIEWED, exactly as Next past it does: keeping the investment mix is a
   * valid choice, so moving on from Pool marks it done whether or not the mix
   * changed. Lines are counted as before (selecting one marks nothing).
   * Display only — the badge; decisions and the lock are untouched.
   */
  function handleSelectLineView(next: LineView) {
    if (lineView === 'pool' && next !== 'pool') reviewedViaNext.current.add('pool');
    setLineView(next);
  }

  // ---- auto-save the current year's draft (Mike's guide, Step 5) ----------
  //
  // ⚠ ONE EFFECT, NOT A TIMER AND A LISTENER SPLIT ACROSS TWO. Both the
  // 3-second debounce and a tab-hide flush must land on the exact same
  // "has anything changed since the last save" check at the moment they
  // actually fire — not at schedule time — or a repeated hide/show with no
  // edits in between would re-POST identical content on every hide.
  useEffect(() => {
    if (isViewer || !room || !decisions || !token || locked) return;
    function save() {
      const json = JSON.stringify(decisions);
      if (json === lastSavedDecisions.current) return;
      setDraftStatus('saving');
      void sessionTransport().saveDraft({
        code, token: token!, yearNumber: room!.currentYear, decisions: decisionsToJson(decisions!),
      }).then(() => { lastSavedDecisions.current = json; setDraftStatus('saved'); })
        .catch(() => setDraftStatus('idle'));
    }
    const id = window.setTimeout(save, 3000);
    function onVisibility() { if (document.hidden) { window.clearTimeout(id); save(); } }
    document.addEventListener('visibilitychange', onVisibility);
    return () => { window.clearTimeout(id); document.removeEventListener('visibilitychange', onVisibility); };
  }, [isViewer, room, decisions, token, locked, code]);

  async function enter(teamName: string) {
    setClaiming(teamName);
    setActionError(null);
    setMovedAway(false);
    try {
      const held = heldCreds.find(c => sameTeamName(c.teamName, teamName));
      // ⚠ A TOKEN ON THE FIRST JOIN TOO, NOT ONLY ON A REJOIN. Minted here and
      // held for this team name, so a retry after a lost response presents the
      // SAME token and lands on the rejoin path instead of TEAM_TAKEN — which
      // used to lock a player out of the team they had just created, in front
      // of a room.
      if (!joinTokenRef.current[teamName]) joinTokenRef.current[teamName] = newSessionToken();
      // ⚠ NO `lines` AT ALL ANY MORE, ON A FIRST JOIN OR A REJOIN. The HOST
      // picks the room's lines and every team plays them, so a join has nothing
      // to say about coverage. The note here used to explain why a rejoin
      // omitted them (LINES_LOCKED); that error no longer exists because the
      // field does not.
      const res = await sessionTransport().join({
        code, teamName, role,
        token: held?.teamToken ?? joinTokenRef.current[teamName],
      });
      saveActive(code, { teamToken: res.teamToken, teamName: res.teamName, role, pin: res.pin });
      rememberTeamCredential(code, { teamToken: res.teamToken, teamName: res.teamName, role, pin: res.pin });
      setToken(res.teamToken);
      seededYear.current = null;
      // ⚠ ONLY ON A CREATION. res.recoveryCode is present only on the response
      // that CREATES the team (contract.ts's JoinResponse.recoveryCode) — this
      // can never fire a second time for the same team, since the server never
      // hands the code back again on a rejoin.
      if (!res.rejoined && res.recoveryCode) setShowRecoveryCode(res.recoveryCode);
      refresh();
    } catch (e) {
      setActionError(isSessionError(e) ? e : null);
    } finally {
      setClaiming(null);
    }
  }

  // ⚠ NO RecoveryCodeModal HERE — a reclaim never reissues or re-returns a
  // recovery code (contract.ts's ReclaimTeamResponse), so there is nothing to
  // show once reclaimed.
  async function reclaim() {
    setReclaiming(true);
    setReclaimError(null);
    setMovedAway(false);
    try {
      const res = await sessionTransport().reclaimTeam({
        code, teamName: reclaimName.trim(), recoveryCode: reclaimCode.trim(), token: newSessionToken(),
      });
      saveActive(code, { teamToken: res.teamToken, teamName: res.teamName, role, pin: res.pin });
      rememberTeamCredential(code, { teamToken: res.teamToken, teamName: res.teamName, role, pin: res.pin });
      setToken(res.teamToken);
      seededYear.current = null;
      setShowReclaim(false);
      refresh();
    } catch (e) {
      setReclaimError(isSessionError(e) ? e.message : 'Could not reclaim that team.');
    } finally {
      setReclaiming(false);
    }
  }

  async function submit() {
    if (isViewer || !room || !decisions || !token) return;
    setSubmitting(true);
    setActionError(null);
    try {
      // MARKET COMPETITION: the lock carries the year's struck rate, book and market decisions.
      const marketOn = (room.market ?? 'off') !== 'off';
      const market = marketOn && game.gameState ? marketLockInputFor(game.gameState, decisions, room.currentYear) : undefined;
      if (marketOn && !market) throw new SessionErrorClass('INVALID_REQUEST', 'The year is still being worked out — try again in a moment.', true);
      await sessionTransport().submit({
        code, token, yearNumber: room.currentYear,
        decisions: decisionsToJson(decisions),
        ...(market ? { market } : {}),
      });
      refresh();
    } catch (e) {
      setActionError(isSessionError(e) ? e : null);
    } finally {
      setSubmitting(false);
    }
  }

  // ⚠ PREEMPTS EVERY OTHER BRANCH BELOW, DELIBERATELY. By the time this state
  // is set, the join already succeeded — the next poll may already be moving
  // this screen toward the pre-game-building or GameShell branches below, and
  // this must still be read and dismissed before any of them show. Dismissing
  // just clears the state; the normal branch for whatever has loaded by then
  // renders right after.
  if (showRecoveryCode) {
    return <RecoveryCodeModal code={showRecoveryCode} onClose={() => setShowRecoveryCode(null)} />;
  }

  if (loading && !room) {
    return (
      <div className="flex min-h-screen items-center justify-center text-black">
        <Loader2 className="animate-spin" size={18} />
        <span className="ml-2 text-sm">Finding room {code}…</span>
      </div>
    );
  }

  if (removedTeam !== null || (error?.code === 'TEAM_REMOVED' && token)) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50/30 p-6">
        <div data-testid="team-removed" className="w-full max-w-[420px] rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Room {code}</p>
          <h1 className="mt-2 text-lg font-bold text-slate-900">This team was removed by the host</h1>
          {removedTeam && (
            <p className="mt-2 text-sm text-slate-600">
              {isViewer ? 'You were watching' : 'You were playing as'} {removedTeam}.
            </p>
          )}
          <button
            type="button"
            data-testid="removed-rejoin"
            // ⚠ A NEW TEAM, SO A NEW TOKEN: the tokens this tab minted for its
            // earlier joins (held so a retry re-presents one) are the removed
            // team's, and would be answered TEAM_REMOVED again.
            onClick={() => { setRemovedTeam(null); setToken(undefined); joinTokenRef.current = {}; seededYear.current = null; }}
            className="mt-5 w-full rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-700"
          >
            {isViewer ? 'Watch a team in this room' : 'Join as a new team'}
          </button>
        </div>
      </div>
    );
  }

  if (error?.code === 'ROOM_NOT_FOUND' || !room) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <p className="text-sm text-black">
          No room with code <span className="font-mono font-semibold">{code}</span>.
        </p>
      </div>
    );
  }

  // ---- not yet in: pick from the pre-registered roster --------------------
  if (you?.role !== role) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50/30 p-6">
        <div className="mx-auto w-full max-w-[480px] pt-10">
          {/* ⚠ NO "BACK TO LOBBY" FOR A TEAM OR A VIEWER (pr/no-lobby-for-teams),
              here or on the status strip below. A hosted game keeps its people in
              it: one that wants to leave closes the tab, and comes back by the join
              link, its recovery code or the host's hand-off. The host keeps its
              "Main page" (HostShell); single player and Test player their own. */}
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Room {code}</p>
          <h1 className="text-2xl font-semibold text-slate-800">{room.eventName}</h1>
          <p className="mt-1 text-sm text-slate-500">
            {/* ⚠ "and choose the lines you will write" WAS STILL HERE after the
                picker went. The host sets the room's lines; a player names its
                team and nothing else. */}
            {isViewer ? 'Choose a team to watch. Watching claims nothing.' : 'Name your team. The host has set the lines.'}
          </p>

          {/* ⚠ THE ROLE CHOICE, AND THE PATH STILL CARRIES THE ROLE. This file's
              router note argues that a single link with a role toggle makes the
              damaging mistake (claiming a team by accident, locking out the
              person meant to drive it) exactly as easy as the harmless one.
              That still holds and this does not undo it: /join and /view remain
              two links, the lobby sends a player to /join, and this block is a
              DELIBERATE, VISIBLE switch between them rather than a default
              anyone lands on. The damaging direction is also the one the server
              refuses once the event is under way. */}
          <RoleChoice code={code} role={role} status={eventStatusOf(room.currentYear, room.yearCount)} currentYear={room.currentYear} />

          {/* ⚠ SHOWN INSTEAD OF A GENERIC ERROR, NEVER ALONGSIDE ONE — this and
              actionError are set by disjoint paths (a background poll losing
              authority vs. an explicit join/reclaim attempt failing), but
              enter()/reclaim() clear this the moment a fresh attempt starts,
              so the two never stack. */}
          {movedAway && (
            <div data-testid="team-moved" className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              This team was moved to another device. Name it again, or reclaim it if it was yours.
            </div>
          )}

          {actionError && (
            <div data-testid="claim-error" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {actionError.message}
            </div>
          )}

          {heldCreds.length > 0 && !isViewer && (
            <div data-testid="resume-teams" className="mt-4 rounded-xl border border-blue-200 bg-blue-50 p-4">
              <p className="text-xs font-medium text-blue-800">This browser has driven a team in this room before.</p>
              <div className="mt-2 space-y-1.5">
                {heldCreds.map(c => (
                  <button
                    key={c.teamToken}
                    type="button"
                    data-testid={`resume-${c.teamName}`}
                    onClick={() => {
                      saveActive(code, { teamToken: c.teamToken, teamName: c.teamName, role, pin: c.pin });
                      setToken(c.teamToken);
                      seededYear.current = null;
                    }}
                    className="w-full rounded-lg border border-blue-300 bg-white px-3 py-2 text-left text-sm text-blue-800"
                  >
                    Resume as {teamDisplayName(room?.teams.find(t => t.name === c.teamName) ?? { name: c.teamName })}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* ⚠ PLAYER ONLY — a viewer never holds a recovery code (it is
              minted only for the player that creates a team). The room code
              is already implicit in this URL, so only team name + recovery
              code are asked for here — contrast the Lobby's reclaim modal,
              which needs all three because it has no room in hand yet. */}
          {!isViewer && (
            <div className="mt-3">
              {!showReclaim ? (
                <button
                  type="button"
                  data-testid="show-reclaim"
                  onClick={() => { setShowReclaim(true); setReclaimError(null); }}
                  className="text-xs font-medium text-slate-500 underline hover:text-slate-700"
                >
                  Lost access to your team?
                </button>
              ) : (
                <div data-testid="reclaim-team" className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-medium text-slate-700">Reclaim a team with its recovery code</p>
                  <div className="mt-2 space-y-2">
                    <input
                      data-testid="reclaim-team-name"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      placeholder="Team name"
                      value={reclaimName}
                      onChange={e => setReclaimName(e.target.value)}
                    />
                    <input
                      data-testid="reclaim-code"
                      inputMode="numeric"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-center font-mono text-lg tracking-widest"
                      placeholder="4-digit code"
                      value={reclaimCode}
                      onChange={e => setReclaimCode(e.target.value)}
                    />
                  </div>
                  {reclaimError && <p className="mt-2 text-xs text-red-600">{reclaimError}</p>}
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      disabled={reclaiming}
                      onClick={() => setShowReclaim(false)}
                      className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 disabled:opacity-60"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      data-testid="submit-reclaim"
                      disabled={reclaiming || !reclaimName.trim() || !reclaimCode.trim()}
                      onClick={() => { void reclaim(); }}
                      className="flex-1 rounded-lg bg-brand-600 px-3 py-2 text-xs font-semibold text-white disabled:bg-slate-300"
                    >
                      {reclaiming ? 'Reclaiming…' : 'Reclaim'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {isViewer ? (
            // A viewer picks from the teams that EXIST. Before anyone has
            // joined there is nothing to watch, and saying so beats an empty box.
            <div data-testid="viewer-picker" className="mt-4 space-y-2">
              {room.teams.length === 0 && (
                <p data-testid="no-teams" className="rounded-xl border border-slate-200 bg-white px-4 py-6 text-center text-sm text-black">
                  No teams have joined yet.
                </p>
              )}
              {room.teams.map(t => (
                <button
                  key={t.name}
                  type="button"
                  data-testid={`watch-${t.name}`}
                  disabled={claiming !== null}
                  onClick={() => { void enter(t.name); }}
                  className="flex w-full items-center justify-between rounded-xl border border-slate-300 bg-white px-4 py-3 text-left text-sm text-slate-700 hover:border-blue-400 hover:bg-blue-50"
                >
                  <span>
                    <span className="font-medium">{teamLabel(t)}</span>
                    <span className="ml-2 text-xs text-black">{t.lines.join(' + ')}</span>
                  </span>
                  <span className="text-xs">{claiming === t.name ? 'Opening…' : 'watch'}</span>
                </button>
              ))}
            </div>
          ) : (
            <div data-testid="team-picker" className="mt-4 space-y-4">
              {/* ⚠ THE TEAM'S OWN POOL NAME (wip/team-chosen-names): the name
                  its game calls its pool, and how the room shows it — "Team N |
                  name". The rules are the contract's (teamNameProblem, free in
                  the room in any case); the server checks them again. */}
              <label className="block">
                <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Your pool's name</span>
                <input
                  data-testid="team-name"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  placeholder="e.g. Harbour Mutual"
                  maxLength={TEAM_NAME_MAX}
                  value={nameDraft}
                  onChange={e => setNameDraft(e.target.value)}
                />
                <span data-testid="team-name-help" className="mt-1 block text-xs text-black">
                  {TEAM_NAME_MIN} to {TEAM_NAME_MAX} characters, different from every other team&rsquo;s. The room shows it as
                  {' '}&ldquo;Team N | your name&rdquo;.
                </span>
                {nameDraft.trim().length > 0 && joinNameProblem && (
                  <span data-testid="team-name-problem" className="mt-1 block text-xs text-red-700">{joinNameProblem}</span>
                )}
              </label>

              {/* ⚠ SHOWN, NOT CHOSEN. This was a three-button picker and a
                  warning that the choice was permanent. The HOST sets the room's
                  lines now, so there is nothing to pick and nothing to warn
                  about — the team is told what it will play before it commits a
                  name, which is the part that was actually useful. */}
              <div>
                <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Coverage lines</span>
                <p className="mt-1 text-xs text-black">
                  Set by the host for this game. Your pool's history and claims are built from these.
                </p>
                <div className="mt-2 flex flex-wrap gap-2" data-testid="room-lines">
                  {(room.lines ?? []).map(l => (
                    <span
                      key={l}
                      data-testid={`room-line-${l}`}
                      className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-sm text-slate-700"
                    >
                      {LINE_FULL_NAME[l]}
                    </span>
                  ))}
                </div>
              </div>

              <button
                type="button"
                data-testid="join-team"
                disabled={joinNameProblem !== null || claiming !== null}
                onClick={() => { void enter(nameDraft.trim()); }}
                className="w-full rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-medium text-white disabled:bg-slate-300"
              >
                {claiming !== null ? 'Joining…' : 'Join as this team'}
              </button>

              {room.teams.length > 0 && (
                <p className="text-xs text-black">
                  Already in: {room.teams.map(t => `${teamLabel(t)} (${t.lines.join('+')})`).join(', ')}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ---- in, but the pre-game is still running ------------------------------
  if (!game.gameState || !decisions) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center text-slate-500">
        <Loader2 className="animate-spin" size={20} />
        <p className="mt-3 text-sm font-medium" data-testid="game-building">
          Building {teamDisplayName(myTeam ?? { name: you.teamName ?? '' })}'s opening position…
        </p>
        <p className="mt-1 text-xs text-black">
          Three pre-game years are simulated in this browser, from the room's seed.
        </p>
        {game.error && (
          <p data-testid="game-error" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {game.error}
          </p>
        )}
      </div>
    );
  }

  // myTeam/locked are hoisted above this component's early returns — see the
  // auto-save effect's note near the top of this function.
  const complete = room.status === 'complete';
  const outstanding = room.teams.filter(t => t.joined && !t.locked).map(teamLabel);
  const processing = game.phase === 'processing';

  return (
    <GameShell
      gameState={game.gameState}
      startingFinancials={game.startingFinancials}
      initialMembers={game.initialMembers}
      currentDecisions={decisions}
      lineActivity={lineActivity}
      onLineReviewed={handleLineReviewed}
      onDecisionsChange={isViewer ? () => {} : setDecisions}
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      // The multiplayer version: hides the tabs in GameShell's MULTIPLAYER_HIDDEN_TABS.
      multiplayer
      // The team's share of the ROOM, its own figure only (CallerView).
      roomMarketShare={you.marketShare ?? null}
      // The top bar's "Team N | name" — in a room where each team names its pool.
      teamNumber={room.teamPoolNames ? myTeam?.teamNumber : undefined}
      // Every team's standing — the host's Teams table, read only, own row highlighted.
      marketSurvey={<MarketSurveyTab room={room} ownTeam={you.teamName} />}
      // The Annual Statement's Market Survey section — the same standings, the same own row.
      statementStandings={room.standings ? {
        teams: room.standings.teams, marketShares: room.standings.marketShares, marketSharesByYear: room.standings.marketSharesByYear,
        startingYear: room.startingYear, currentYear: room.currentYear, yearCount: room.yearCount, ownTeam: you.teamName,
      } : undefined}
      lineView={lineView}
      onSelectLineView={handleSelectLineView}
      // A viewer passes no advance handler at all, so no button renders.
      onAdvanceYear={isViewer ? undefined : () => { void submit(); }}
      canAdvance={!locked && !submitting && !complete && !processing}
      advanceLabel={
        submitting ? 'Submitting…'
          : locked ? 'Waiting for host'
          : `Lock Program Year ${room.startingYear + room.currentYear - 1}`
      }
      // ⚠ DISABLED, NOT ABSENT. The controls still render the team's settings
      // because that is what the room is discussing.
      decisionsDisabled={isViewer || locked}
      statusStrip={
        // ⚠ A PLAYER'S STRIP SHOWS THE VIEWER PIN AND NOTHING ELSE, apart from an
        // error when something fails. The team, its lines, the room code, the
        // year, the lock state, "Saved", who is still deciding and the posted
        // year are gone from a player's screen (the lock button still reads
        // "Waiting for host" once locked). A viewer's strip keeps them, since
        // it is how a viewer follows the team. The same facts ride on the strip
        // as data-* attributes, unseen, for the session drivers to read.
        <div
          data-testid="session-strip"
          data-team={you.teamName}
          data-team-number={myTeam?.teamNumber}
          data-year={complete ? undefined : room.currentYear}
          data-lock={complete ? 'complete' : processing ? 'processing' : locked ? 'locked' : 'open'}
          data-draft={!isViewer && !locked && !complete && draftStatus !== 'idle' ? draftStatus : undefined}
          data-posted-year={game.processedYear ?? undefined}
          className="border-b border-slate-200 bg-white px-4 py-2"
        >
          <div className="mx-auto flex max-w-screen-2xl flex-wrap items-center gap-x-5 gap-y-1 text-xs">
            {isViewer ? (
              <>
                <span className="flex items-center gap-1.5 font-medium text-slate-500">
                  <Eye size={13} /> Watching
                </span>
                {/* The team's number beside its name, "Team 1 | Harbour Mutual" — the
                    pairing every host screen shows (contract teamNumbers). */}
                <span className="font-medium text-slate-700">
                  {myTeam && (
                    <span data-testid="watched-team-number" className="text-slate-500">
                      Team {myTeam.teamNumber} |{' '}
                    </span>
                  )}
                  <span data-testid="watched-team">{teamDisplayName(myTeam ?? { name: you.teamName ?? '' })}</span>
                </span>
                {/* ⚠ SHOWN, WITH NO CONTROL BESIDE IT. After the join the lines are
                    a fact about this team rather than a setting. */}
                <span className="text-slate-500" data-testid="my-lines">
                  {(you.lines ?? []).join(' + ')}
                  <span className="ml-1 text-black">(fixed)</span>
                </span>
                <span className="text-black">room <span className="font-mono">{code}</span></span>
                <span className="text-slate-500">
                  Year <span data-testid="player-year" className="font-medium text-slate-700">{complete ? '—' : room.currentYear}</span>
                  {' '}of {room.yearCount}
                </span>

                {complete ? (
                  <span data-testid="player-complete" className="flex items-center gap-1.5 text-emerald-700">
                    <CheckCircle2 size={13} /> Session complete
                  </span>
                ) : processing ? (
                  <span data-testid="game-processing" className="flex items-center gap-1.5 text-slate-500">
                    <Loader2 size={13} className="animate-spin" />
                    {game.progress ? `Restoring year ${game.progress.year} of ${game.progress.of}…` : `Running year ${game.gameState.currentYearNumber}…`}
                  </span>
                ) : locked ? (
                  <span data-testid="viewer-locked" className="flex items-center gap-1.5 text-emerald-700">
                    <CheckCircle2 size={13} />
                    {`Locked in for Program Year ${room.startingYear + room.currentYear - 1}`}
                  </span>
                ) : (
                  <span data-testid="viewer-open" className="flex items-center gap-1.5 text-slate-500">
                    <Clock size={13} /> {`Still deciding Program Year ${room.startingYear + room.currentYear - 1}`}
                  </span>
                )}

                <span className="text-black" data-testid="viewer-basis">
                  {room.decisionReset
                    ? (locked ? 'decisions as locked' : 'decisions not locked yet: the round\'s starting values')
                    : 'decisions as last locked'}
                </span>

                {!complete && outstanding.length > 0 && (
                  <span className="text-black">
                    still deciding: <span data-testid="outstanding">{outstanding.join(', ')}</span>
                  </span>
                )}

                {game.processedYear !== null && (
                  <span className="text-black" data-testid="posted-year">
                    year {game.processedYear} result computed
                  </span>
                )}
              </>
            ) : (
              /* ⚠ PLAYER ONLY, SAME AS THE GUARD loadActive's role check already uses.
                 A viewer never holds a PIN of its own — see JoinResponse.pin. */
              active.role === role && active.pin && (
                <span className="flex items-center gap-1 text-black" data-testid="team-pin">
                  viewer PIN <span className="font-mono text-slate-700">{active.pin}</span>
                  <button
                    type="button"
                    onClick={() => { void navigator.clipboard?.writeText(active.pin ?? ''); }}
                    className="text-black hover:text-black"
                    aria-label="Copy viewer PIN"
                  >
                    <Copy size={12} />
                  </button>
                </span>
              )
            )}

            {actionError && (
              <span data-testid="submit-error" className="text-red-600">{actionError.message}</span>
            )}
            {error && error.code !== 'BAD_TOKEN' && (
              <span data-testid="player-poll-error" className="text-red-600">
                refresh failed ({error.code})
              </span>
            )}
            {game.error && (
              <span data-testid="game-error" className="text-red-600">{game.error}</span>
            )}

            {/* No "Back to Lobby" for a team or a viewer — see the join screen above. */}
          </div>
        </div>
      }
    />
  );
}
