// ============================================================================
// THE HOST SCREEN'S TAB CHROME.
//
// ⚠ BUILT FOR THE TABS THAT ARE NOT HERE YET. Today there is exactly one —
// Game Setup — and a single tab is not worth a component. The point is that the
// NEXT one is a row in HOST_TABS and a case in the caller's switch, rather than
// a restructure of a screen that had grown around the assumption of being
// alone. Retrofitting tabs onto a settled layout is how a screen ends up with
// one privileged view and several afterthoughts.
//
// ⚠ IT SPANS BOTH HOST ROUTES DELIBERATELY. /host (no room yet) and /host/CODE
// (a room running) are two states of one screen, not two screens: the host
// configures, creates, and then runs, without the chrome changing under them.
// The tab strip is disabled before a room exists for the tabs that need one,
// which is the same pattern GameShell already uses for the player's tabs before
// a game is started.
// ============================================================================

import React from 'react';
import { Home, Shield } from 'lucide-react';
import { HOST_TABS, type HostTabId } from './hostTabs';
import { navigate } from '../client/navigation';
import type { WalkthroughHeader } from '../../utils/yearWalkthrough';

interface Props {
  activeTab: HostTabId;
  onSelectTab: (t: HostTabId) => void;
  /** False on /host, where no room has been created yet. */
  hasRoom: boolean;
  /** The room code, shown in the bar once there is one. */
  code?: string;
  eventName?: string;
  /**
   * The game's version and the room's fixed seed, once there is a room — the
   * host sees the seed, as Test player does (utils/yearWalkthrough); a team
   * never does.
   */
  version?: WalkthroughHeader;
  children: React.ReactNode;
}

export default function HostShell({ activeTab, onSelectTab, hasRoom, code, eventName, version, children }: Props) {
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50/30">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-screen-2xl items-baseline justify-between gap-x-3 gap-y-1 px-6 pt-5">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-lg font-semibold text-slate-800">
              {eventName || 'Host a session'}
            </h1>
            {code && (
              <span className="text-sm text-black">
                room <span className="font-mono font-medium text-black">{code}</span>
              </span>
            )}
            {version && (
              <span data-testid="host-version-header" className="text-sm text-slate-400">
                version <span data-testid="host-version" className="font-mono text-black">{version.version}</span>
                {version.scenario !== undefined && (
                  <> · scenario <span data-testid="host-scenario" className="font-mono text-black">{version.scenario}</span></>
                )}
                {version.seed !== undefined && (
                  <> · seed <span data-testid="host-seed" className="font-mono text-black">{version.seed}</span></>
                )}
              </span>
            )}
          </div>
          <div className="flex items-center gap-4">
            {/* ⚠ MAIN PAGE, NOT LOG OUT. Just navigates to the lobby — the
                admin session stays signed in, same distinction AdminScreen's
                own "Main page" vs. "Log out" buttons make. */}
            <button
              type="button"
              data-testid="host-main-page-link"
              onClick={() => navigate('/')}
              className="flex items-center gap-1.5 text-sm text-black hover:text-black"
            >
              <Home size={14} /> Main page
            </button>
            <button
              type="button"
              data-testid="host-admin-link"
              onClick={() => navigate('/admin')}
              className="flex items-center gap-1.5 text-sm text-black hover:text-black"
            >
              <Shield size={14} /> Admin
            </button>
          </div>
        </div>
        {/* ⚠ SCROLLS ITS OWN ROW, NOT THE PAGE — four tabs with labels and
            icons are wider than a phone screen; without overflow-x-auto (and
            shrink-0/whitespace-nowrap on each tab, so flex doesn't compress
            or wrap them instead) the row forced the whole page to scroll
            sideways, same fix as the two Teams tables. */}
        <nav className="mx-auto flex max-w-screen-2xl gap-1 overflow-x-auto px-6 pt-3">
          {HOST_TABS.map(t => {
            const disabled = !!t.needsRoom && !hasRoom;
            const active = t.id === activeTab;
            return (
              <button
                key={t.id}
                type="button"
                data-testid={`host-tab-${t.id}`}
                disabled={disabled}
                onClick={() => onSelectTab(t.id)}
                className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-t-lg border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
                  active
                    ? 'border-blue-600 text-blue-700'
                    : disabled
                      ? 'border-transparent text-slate-300'
                      : 'border-transparent text-slate-500 hover:text-slate-700'
                }`}
              >
                <span className={active ? 'text-blue-600' : 'text-black'}>{t.icon}</span>
                {t.label}
              </button>
            );
          })}
        </nav>
      </header>

      <main className="mx-auto w-full max-w-screen-2xl px-6 py-6">{children}</main>
    </div>
  );
}
