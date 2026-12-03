// ============================================================================
// THE NEWS OF AN EVENT — a banner the moment it happens.
//
// ⚠ THE "EVENTS SO FAR" LIST IS GONE (pr/remove-events-so-far). It listed every
// past year's event on the Decisions page; display only, removed. The banner
// stays, and past events are still on the Year Walkthrough, the statements, the
// exports, the charts and (for a host) the setup and Edit game screens.
//
// ⚠ AT ONCE. When a player advances into a year in which an event begins, the
// banner names it, says in one line what it is, and which of the team's own
// lines it touches — nothing about its size (utils/yearEvents' eventNews holds
// that line). The year's results now show at once too (utils/knownYears: the
// year just completed is known), so its claims and dollars are on the result
// screens beside the news; the banner stays the headline, not the figures.
// (It was written when results ran a year behind and the news came first.)
//
// Read off the WHOLE game, not the known view: the year just played is the one
// the news is about. The same component in single-player, Test player and a
// hosted game; a hosted team's result carries only its own lines.
// ============================================================================
import { useState } from 'react';
import { Megaphone, X } from 'lucide-react';
import type { ResultSet } from '../types/simulation';
import { eventNewsByYear, type EventNews } from '../utils/yearEvents';
import { LINE_FULL_NAME } from '../utils/lineDisplay';

const linesText = (n: EventNews) => n.lines.map(l => LINE_FULL_NAME[l]).join(', ');
/** The banner's "Your lines affected" — none for an event that names no lines (Investment Loss: its sentence says what it touched). */
const affectedText = (n: EventNews) => (n.lines.length ? `Your lines affected: ${linesText(n)}.` : '');

/** The banner: the events new in the year just played, until dismissed. */
export function EventNewsBanner({ played, startingYear }: { played: ResultSet[]; startingYear: number }) {
  const [dismissed, setDismissed] = useState<number | null>(null);
  const latest = played.at(-1);
  if (!latest || latest.yearNumber < 1 || dismissed === latest.yearNumber) return null;
  const news = eventNewsByYear(played).get(latest.yearNumber) ?? [];
  if (news.length === 0) return null;
  const year = startingYear + latest.yearNumber - 1;
  return (
    <div data-testid="event-news" data-year={year} className="max-w-screen-2xl mx-auto px-4 pt-4">
      <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 shadow-sm">
        <Megaphone size={18} className="mt-0.5 flex-shrink-0 text-amber-600" />
        <div className="flex-1 space-y-1.5">
          <p className="font-semibold">News for {year}</p>
          {news.map(n => (
            <p key={n.key} data-testid="event-news-item">
              <span className="font-medium">{n.label}.</span>{' '}
              {n.description}{' '}
              <span className="text-amber-700">{affectedText(n)}</span>
            </p>
          ))}
          <p className="text-xs text-amber-700">Its effect is in your {year} results.</p>
        </div>
        <button data-testid="event-news-dismiss" onClick={() => setDismissed(latest.yearNumber)}
          className="rounded p-1 text-amber-600 hover:bg-amber-100" aria-label="Dismiss">
          <X size={16} />
        </button>
      </div>
    </div>
  );
}
