// ============================================================================
// THE TEAMS TAB — one row per team, scanned for outliers.
//
// ⚠ A SUMMARY, NOT THE TEAM'S PAGES. The host is looking for who is in
// trouble, not diagnosing why. Per line and for the pool: Team · Ripple Ranking (a
// PLACEHOLDER until the real score is designed: the team's rank by the pool's
// net surplus, "1st" for the highest, ties sharing a rank — utils/rippleScore)
// · Premium to surplus · Rate (per $100; Property per $100,000 of TIV, with
// the year's change) · Admin expense (the year's, over premium) · Combined ratio
// (the year's own — the team's statement's newest column and its top-bar figure —
// headed with the year, on the combined-ratio colour scale) · Net
// surplus (year-end) · Market share. The premium to surplus, rate, admin expense
// and combined ratio are the team's own Annual Statement figures, posted with
// its results (TeamYearFigures); a row posted before they existed shows dashes.
//
// ⚠ THE LINE VIEW IS WHAT MAKES THE TABLE COMPARABLE AT ALL. Teams pick their
// own lines, so a pooled surplus blends a WC-only book with a three-line book
// and the column stops meaning one thing. On a line view every figure in a
// column is the same line. The Pool view still shows the aggregate, which is
// what the aggregate means everywhere else in this app — it is the right answer
// to a different question, not a worse answer to this one.
//
// ⚠ THREE STATES, AND THEY ARE STRUCTURALLY DIFFERENT RATHER THAN DIFFERENTLY
// COLOURED. This is the same distinction the Membership page draws, and it was
// worth more than a shade there too:
//
//   ABSENT   the team does not write this line. Not zero, and not late. The row
//            collapses to ONE cell saying so, because five dashes across five
//            numeric columns is exactly the thing somebody reads as a result.
//   PENDING  the team writes it and has not posted this year yet. Also one cell,
//            naming the year it is waiting on.
//   REPORTED its figures.
//
// A row in any of the three is still a row: the team is always listed, because
// "which teams exist" is not the question any of these three answers.
//
// ⚠ IT OPENS ON THE LAST COMPLETED YEAR, NOT THE CURRENT ONE. Results describe
// a year already played, so the host advances to year N and teams then report
// N-1. Between advances that is the newest thing there is, and a host waiting on
// a slow team should be reading it rather than a blank. A year selector shows
// any earlier year, 0 (the opening) included (pr/market-survey-order), and the
// rows run by Ripple Ranking, 1st at the top, ties by name.
// ============================================================================

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Smartphone, Loader2, Copy, Pencil, Trash2 } from 'lucide-react';
import StandingsTable from './StandingsTable';
import {
  sessionTransport, isSessionError, teamDisplayName, teamNameProblem, teamNameTaken, TEAM_NAME_MAX,
  eventStatusOf, mayCreateTeam, type RoomView,
} from '../index';

/**
 * ⚠ ONE-TIME, LIKE THE RECOVERY CODE IT MAY REISSUE. Opened from a row's
 * action button; mints a fresh handoff link on open (never reused across
 * opens — closing and reopening gets a new one, same "ask again" shape as
 * every other one-time secret in this app) and shows it as both a link and a
 * QR code, so a player can get it onto a phone without typing anything.
 *
 * ⚠ THE QR CODE IS RENDERED ENTIRELY IN THE BROWSER. `qrcode`'s `toDataURL`
 * never leaves the page — no remote QR-image service ever sees this link,
 * because the link itself is a live bearer secret, not a URL safe to hand to
 * a third party just to get a picture back.
 */
function HandoffModal({ code, hostToken, teamName, onClose }: {
  code: string;
  hostToken: string;
  teamName: string;
  onClose: () => void;
}) {
  const [link, setLink] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [expiresAtSec, setExpiresAtSec] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await sessionTransport().createHandoff({ code, token: hostToken, teamName });
        if (cancelled) return;
        const url = `${window.location.origin}/claim/${code}/${res.handoffToken}`;
        const dataUrl = await QRCode.toDataURL(url, { margin: 1, width: 220 });
        if (cancelled) return;
        setLink(url);
        setQr(dataUrl);
        setExpiresAtSec(res.expiresAtSec);
      } catch (e) {
        if (!cancelled) setError(isSessionError(e) ? e.message : 'Could not create a hand-off link.');
      }
    })();
    return () => { cancelled = true; };
  }, [code, hostToken, teamName]);

  // A plain tick for the countdown — nothing here re-fetches on expiry, since
  // the link simply stops working server-side; this just tells the host so.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const secondsLeft = expiresAtSec !== null ? Math.max(0, expiresAtSec - Math.floor(now / 1000)) : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
        <div className="flex items-center gap-2">
          <span className="text-blue-600"><Smartphone size={18} /></span>
          <h2 className="text-lg font-bold text-slate-900">Move {teamName} to a new device</h2>
        </div>
        <p className="mt-2 text-sm text-slate-500">
          Scan this on the new device, or send it the link. It works once, for the next 10 minutes.
        </p>

        {error && <p className="mt-4 text-sm text-red-600">{error}</p>}

        {!error && !qr && (
          <div className="mt-6 flex items-center justify-center gap-2 py-8 text-slate-500">
            <Loader2 className="animate-spin" size={18} />
            <span className="text-sm">Creating link…</span>
          </div>
        )}

        {qr && link && (
          <>
            <div className="mt-4 flex justify-center">
              <img src={qr} alt={`QR code to claim ${teamName}`} width={220} height={220} />
            </div>
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <p data-testid="handoff-link" className="flex-1 break-all font-mono text-xs text-slate-700">
                {link}
              </p>
              <button
                type="button"
                onClick={() => { void navigator.clipboard?.writeText(link).then(() => setCopied(true)); }}
                className="shrink-0 text-black hover:text-slate-700"
                aria-label="Copy hand-off link"
              >
                <Copy size={16} />
              </button>
            </div>
            {copied && <p className="mt-1.5 text-center text-xs text-emerald-600">Copied.</p>}
            {secondsLeft !== null && (
              <p className="mt-1.5 text-center text-xs text-slate-500">
                {secondsLeft > 0 ? `Expires in ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}` : 'Expired — close and try again for a new link.'}
              </p>
            )}
          </>
        )}

        <button
          type="button"
          onClick={onClose}
          className="mt-5 w-full rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-700"
        >
          Done
        </button>
      </div>
    </div>
  );
}

/**
 * THE HOST RENAMES A TEAM (wip/team-chosen-names) — e.g. an inappropriate pool
 * name. The same rules as a join (teamNameProblem; free in the room in any
 * case), checked here as the host types and again by the transport, whose
 * answer is shown if it refuses. The room's change history records it; the
 * team's own game rebuilds under the new name on its next poll.
 */
function RenameModal({ room, code, hostToken, teamName, onClose }: {
  room: RoomView;
  code: string;
  hostToken: string;
  teamName: string;
  onClose: () => void;
}) {
  const team = room.teams.find(t => t.name === teamName);
  const shown = team ? teamDisplayName(team) : teamName;
  const [draft, setDraft] = useState(shown);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = teamNameProblem(draft)
    ?? (team && teamNameTaken(room.teams, draft, team) ? 'Another team in this room already has that name.' : null);
  async function save() {
    setSaving(true);
    setError(null);
    try {
      await sessionTransport().renameTeam({ code, token: hostToken, teamName, newName: draft.trim() });
      onClose();
    } catch (e) {
      setError(isSessionError(e) ? e.message : 'Could not rename the team.');
      setSaving(false);
    }
  }
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div data-testid="rename-modal" className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
        <div className="flex items-center gap-2">
          <span className="text-blue-600"><Pencil size={18} /></span>
          <h2 className="text-lg font-bold text-slate-900">Rename Team {team?.teamNumber} | {shown}</h2>
        </div>
        <p className="mt-2 text-sm text-slate-500">
          The new name shows everywhere the team appears, its own screens included. The change history records it.
        </p>
        <input
          data-testid="rename-input"
          className="mt-4 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          maxLength={TEAM_NAME_MAX}
          value={draft}
          onChange={e => setDraft(e.target.value)}
        />
        {problem && draft.trim() !== shown && <p data-testid="rename-problem" className="mt-1 text-xs text-red-700">{problem}</p>}
        {error && <p data-testid="rename-error" className="mt-2 text-sm text-red-600">{error}</p>}
        <div className="mt-5 flex gap-2">
          <button type="button" onClick={onClose} className="flex-1 rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            Cancel
          </button>
          <button
            type="button"
            data-testid="rename-save"
            onClick={() => { void save(); }}
            disabled={saving || problem !== null || draft.trim() === shown}
            className="flex-1 rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:bg-slate-300"
          >
            {saving ? 'Saving…' : 'Rename'}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * THE HOST REMOVES A TEAM (pr/remove-team) — only before the first advance; the
 * row's Remove icon is not drawn after it, and the transport refuses then too
 * (EVENT_IN_PROGRESS), whose answer is shown here if it lands first. The team
 * goes entirely, its year-1 lock with it; its players and viewers are told on
 * their next poll ("This team was removed by the host").
 */
function RemoveModal({ room, code, hostToken, teamName, onClose }: {
  room: RoomView;
  code: string;
  hostToken: string;
  teamName: string;
  onClose: () => void;
}) {
  const team = room.teams.find(t => t.name === teamName);
  // Held from the moment the dialog opened: the team's number is what the
  // removal names, so a team joining under a freed name later is never the one removed.
  const [target] = useState(() => (team ? { shown: teamDisplayName(team), number: team.teamNumber, locked: team.locked } : null));
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function remove() {
    if (!target) return;
    setRemoving(true);
    setError(null);
    try {
      await sessionTransport().removeTeam({ code, token: hostToken, teamName, teamNumber: target.number });
      onClose();
    } catch (e) {
      // Already gone (a second click, or a retry that landed): nothing left to do.
      if (isSessionError(e) && e.code === 'TEAM_NOT_FOUND') { onClose(); return; }
      setError(isSessionError(e) ? e.message : 'Could not remove the team.');
      setRemoving(false);
    }
  }
  if (!target) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div data-testid="remove-modal" role="alertdialog" aria-labelledby="remove-title" className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
        <div className="flex items-center gap-2">
          <span className="text-red-600"><Trash2 size={18} /></span>
          <h2 id="remove-title" className="text-lg font-bold text-slate-900">Remove team</h2>
        </div>
        <p data-testid="remove-question" className="mt-3 text-sm text-slate-800">
          Remove {target.shown}? Its players will be signed out.
        </p>
        {target.locked && (
          <p data-testid="remove-locked" className="mt-2 text-sm text-slate-600">
            It has locked its decisions for the first year; the lock goes with it.
          </p>
        )}
        {error && <p data-testid="remove-error" className="mt-2 text-sm text-red-600">{error}</p>}
        <div className="mt-5 flex gap-2">
          <button type="button" onClick={onClose} className="flex-1 rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            Cancel
          </button>
          <button
            type="button"
            data-testid="remove-confirm"
            onClick={() => { void remove(); }}
            disabled={removing}
            className="flex-1 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:bg-slate-300"
          >
            {removing ? 'Removing…' : 'Remove'}
          </button>
        </div>
      </div>
    </div>
  );
}

interface Props {
  room: RoomView;
  code: string;
  hostToken: string | undefined;
}

// The table itself is StandingsTable's — the same one a team's Market Survey
// renders. The host adds its hand-off column.
export default function HostTeamsTab({ room, code, hostToken }: Props) {
  const [handoffTeam, setHandoffTeam] = useState<string | null>(null);
  const [renameTeam, setRenameTeam] = useState<string | null>(null);
  const [removeTeam, setRemoveTeam] = useState<string | null>(null);
  // Before the first advance only — the same boundary as a new team's join.
  const mayRemove = mayCreateTeam(eventStatusOf(room.currentYear, room.yearCount));
  return (
    <>
      {/* THE ROOM'S MARKET MODEL (pr/residual-market), said above the table in a Residual market room. The residual
          market itself is hidden: it has no results and no market share, so nothing of it is in the table. */}
      {room.marketModel === 'residual' && (room.market ?? 'off') !== 'off' && (
        <p data-testid="teams-market-model" className="mx-auto max-w-screen-2xl px-4 pt-4 text-xs text-slate-600">
          Market model: <span className="font-medium text-slate-800">Residual market</span> — books grow from their own
          members each year, and dropped members and those leaving a team priced well above the room&apos;s average go to a
          hidden residual market. Market share counts the teams only.
        </p>
      )}
      <StandingsTable
        teams={room.teams}
        marketShares={room.marketShares}
        marketSharesByYear={room.marketSharesByYear}
        startingYear={room.startingYear}
        currentYear={room.currentYear}
        yearCount={room.yearCount}
        actionHead="Rename / Hand off"
        // ⚠ "MOVE TO NEW DEVICE" — THE HOST'S HALF OF A HAND-OFF. A QR code and a
        // one-time link for this team, from HandoffModal; see ClaimScreen.tsx for
        // the device side. Disabled without a hostToken (admin not yet confirmed
        // for this room), which should not happen once the tab itself is
        // reachable, but the button has nothing to call without one.
        renderAction={name => (
          <span className="inline-flex gap-1">
          <button
            type="button"
            data-testid={`rename-${name}`}
            onClick={() => setRenameTeam(name)}
            disabled={!hostToken}
            title="Rename this team"
            aria-label={`Rename ${name}`}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Pencil size={14} />
          </button>
          <button
            type="button"
            data-testid={`handoff-${name}`}
            onClick={() => setHandoffTeam(name)}
            disabled={!hostToken}
            title="Move to new device"
            aria-label={`Move ${name} to a new device`}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Smartphone size={14} />
          </button>
          {mayRemove && (
            <button
              type="button"
              data-testid={`remove-${name}`}
              onClick={() => setRemoveTeam(name)}
              disabled={!hostToken}
              title="Remove this team"
              aria-label={`Remove ${name}`}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Trash2 size={14} />
            </button>
          )}
          </span>
        )}
      />

      {renameTeam && hostToken && (
        <RenameModal
          room={room}
          code={code}
          hostToken={hostToken}
          teamName={renameTeam}
          onClose={() => setRenameTeam(null)}
        />
      )}

      {removeTeam && hostToken && (
        <RemoveModal
          room={room}
          code={code}
          hostToken={hostToken}
          teamName={removeTeam}
          onClose={() => setRemoveTeam(null)}
        />
      )}

      {handoffTeam && hostToken && (
        <HandoffModal
          code={code}
          hostToken={hostToken}
          teamName={handoffTeam}
          onClose={() => setHandoffTeam(null)}
        />
      )}
    </>
  );
}
