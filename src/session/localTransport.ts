// ============================================================================
// THE localStorage IMPLEMENTATION of SessionTransport.
//
// ⚠ THE FIRST IMPLEMENTATION, NOT THE DESIGN. Everything specific to
// localStorage is below this line and nothing above it (see contract.ts) knows
// this file exists. Screens import the interface and are handed an instance;
// none of them can tell what is underneath, which is the property the whole
// layer is for.
//
// WHY IT IS STILL ASYNC WHEN localStorage IS SYNCHRONOUS. Because the point is
// to build the client against the shape a network actually has. A synchronous
// API here would compile, work, and then require every call site to be rewritten
// the first time a request took 40ms and sometimes failed. The fake latency and
// the injectable fault are how the loading spinner and the error state get
// written and walked NOW, while the cost of getting them wrong is nothing.
//
// ⚠ MUTATIONS TAKE A CROSS-TAB LOCK, AND THIS WAS A BUG BEFORE THEY DID. Four
// tabs share one localStorage and there is no transaction. The first version of
// this file kept each read-modify-write in one synchronous block and argued that
// JavaScript being single-threaded made it un-interleavable. THAT ARGUMENT IS
// WRONG, and the four-tab run proved it within minutes: single-threadedness
// holds WITHIN a tab, but separate tabs are genuinely parallel, so tab A could
// read, tab B read, tab A write and tab B write — losing A's update entirely. It
// showed up as a team whose posted result silently never arrived, with the host
// table reporting it a year behind while its own screen showed the year computed
// and posted.
//
// navigator.locks is the right primitive: per ORIGIN, honoured across every tab,
// and it releases if a tab dies mid-hold. Every mutating endpoint runs its whole
// read-modify-write inside it. READS ARE DELIBERATELY NOT LOCKED — a poll is
// harmless against a half-finished sequence because each localStorage write is
// itself atomic, and serialising four pollers behind every write would make the
// lock the bottleneck it exists to avoid.
//
// Where the API is absent (the Node contract harness, an old browser) the work
// runs unlocked — correct there, because there is exactly one thread to race.
//
// The artificial latency is awaited BEFORE the lock is taken, never inside it,
// so a fake round trip cannot widen the window it is meant to be testing. A
// hosted implementation gets all of this from the server for free.
// ============================================================================

import type {
  AdvanceRequest, AdvanceResponse,
  CallerRole, CallerView,
  CreateHandoffRequest, CreateHandoffResponse,
  EventStatus,
  ListEventsResponse, LobbyEvent,
  SetEventHiddenRequest, SetEventHiddenResponse,
  EditGameRequest, EditGameResponse, GameEdit,
  RenameTeamRequest, RenameTeamResponse, RemoveTeamRequest, RemoveTeamResponse,
  CreateRoomRequest, CreateRoomResponse,
  JoinRequest, JoinResponse,
  JsonValue,
  MarketLevel, MarketLockInput, StoredMarketYear,
  PriorDevelopment, DevelopmentLevels,
  ReadRequest, ReadResponse,
  ReclaimTeamRequest, ReclaimTeamResponse,
  RoomStatus, RoomView,
  SaveDraftRequest, SaveDraftResponse,
  ScheduledShockSpec,
  SessionTransport,
  TeamYearSummary,
  SubmitRequest, SubmitResponse,
  TeamView,
  UndoLockRequest, UndoLockResponse,
} from './contract';
import {
  SessionError, isDevelopmentLevel, SESSION_TOKEN_PATTERN, isRoomSeed, newSessionToken,
  normalizeRecoveryCode, eventStatusOf, mayCreateTeam, teamNumbers,
  teamNameProblem, teamNameTaken, sameTeamName, teamDisplayName,
} from './contract';
import { Faults } from './faults';
import { mayStoreShares, roomSharesFor, sharesByYearShown, shownShares, type RoomSharesByYear } from './marketShares';
import { buildStandings } from './standings';
import type { CoverageLine } from '../types/simulation';
import { applyGameEdit, GameEditError, startingEdits, startingLevelsByYear } from '../utils/gameEdits';
import {
  MARKET_NEW_SCALE_CURRENT, assessmentLimitsForAdvance, marketLevelOf, marketScaleOf, marketVersionOf, marketYearForAdvance, requestedMarketLevel, requestedMarketModel, requestedMarketVersion, storedMarketModelOf, teamMarketByYear,
  validMarketLockInput,
} from './market';

// ⚠ EXPORTED BECAUSE THE STORE NOW HOLDS MORE THAN ROOMS. The stub server's
// /health used to report `store.length` as the room count, which was true while
// a room was the only thing written. The createRoom idempotency index below put
// a second key in the same store per room, and the two-contexts driver caught
// it immediately — "the SERVER holds the room (2)" after one create. Anything
// counting rooms filters on this.
export const ROOM_KEY_PREFIX = 'ripple.session.v1.room.';
const KEY_PREFIX = ROOM_KEY_PREFIX;
// ⚠ THE IDEMPOTENCY INDEX FOR createRoom: host token -> room code. Keyed on the
// token itself here, which is no worse than the room record beside it — that
// already holds the token in the clear in the same localStorage. A HOSTED
// implementation must key on a HASH so no plaintext bearer token is written to
// the table; that is the server's side of the wire and the contract does not
// constrain it.
const IDEMPOTENCY_PREFIX = 'ripple.session.v1.create.';
// ⚠ THE VIEWER-PIN INDEX: pin -> {code, teamName}, outside any room's record —
// same reasoning as IDEMPOTENCY_PREFIX above. A viewer's PIN must resolve to a
// room+team from the Lobby itself, before a room code is in hand, so it cannot
// live inside one room's own key. See keys.ts's pinPk for the hosted side.
const PIN_PREFIX = 'ripple.session.v1.pin.';

interface PinIndexEntry {
  code: string;
  teamName: string;
}

// ============================================================================
// THE LOBBY INDEX — ONE RECORD LISTING CURRENT EVENTS.
//
// ⚠ A LOCAL STORE COULD BE SCANNED AND THIS ONE DELIBERATELY IS NOT. Listing
// events here could be a loop over every ROOM_KEY_PREFIX key, which cannot
// drift because it reads the rooms themselves. The hosted table has no such
// option — see keys.ts, which has no way to scan rooms by design — so it must
// keep an index, and an index is the thing that CAN go stale.
//
// Keeping the same mechanism on both sides is the point of this transport: it
// is the rehearsal for the hosted one, and a rehearsal that uses an easier
// mechanism rehearses nothing. Every staleness bug the index can have is
// reachable here, in a browser, with no AWS account.
//
// SHAPE: one JSON object, code -> entry. Updated on CREATE, HIDE, START (the
// first advance) and FINISH (the last), which are exactly the four moments the
// listing changes.
const LOBBY_KEY = 'ripple.session.v1.lobby';

interface LobbyIndexEntry {
  code: string;
  eventName: string;
  status: EventStatus;
  teams: number;
  currentYear: number;
  yearCount: number;
  hidden: boolean;
  updatedAt: number;
}

function loadLobbyIndex(store: Storage): Record<string, LobbyIndexEntry> {
  const raw = store.getItem(LOBBY_KEY);
  if (raw === null) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, LobbyIndexEntry>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    // ⚠ A CORRUPT INDEX IS AN EMPTY LOBBY, NOT A DEAD APP. The index is
    // derived data: every room it names is still reachable by its code, and
    // the next write rebuilds the entry. Throwing here would take the whole
    // front page down over a cache nothing depends on.
    return {};
  }
}

/**
 * Read-modify-write ONE entry, leaving every other entry exactly as found.
 *
 * ⚠ THE WHOLE-OBJECT WRITE IS WHY THIS MUST RUN UNDER THE ROOM LOCK. Two hosts
 * creating at once both read the index, both add their own row and both write
 * the whole object back — and the second silently drops the first. That is the
 * lost update the hosted side spends a conditional write on (keys.ts: the
 * LOBBY record is updated with an UpdateExpression touching only its own
 * `events.<code>` path, never a Put of the whole map). Here the lock does it,
 * and every caller of this function is already inside `call(..., true)`.
 */
function updateLobbyEntry(
  store: Storage, code: string, patch: (prev: LobbyIndexEntry | undefined) => LobbyIndexEntry | null,
): void {
  const index = loadLobbyIndex(store);
  const next = patch(index[code]);
  if (next === null) delete index[code];
  else index[code] = next;
  store.setItem(LOBBY_KEY, JSON.stringify(index));
}

/** The entry a room record implies. One derivation, so the index cannot invent a status. */
function lobbyEntryFor(room: RoomRecord): LobbyIndexEntry {
  return {
    code: room.code,
    eventName: room.eventName,
    status: eventStatusOf(room.currentYear, room.yearCount),
    teams: room.teams.filter(t => t.joined).length,
    currentYear: room.currentYear,
    yearCount: room.yearCount,
    hidden: room.hidden ?? false,
    updatedAt: room.updatedAt,
  };
}

// No O/0/I/1 — a room code gets read aloud across a room and written on a
// whiteboard, and those are the four characters that come back wrong.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// Digits only, unlike a room code — a PIN is typed, not read aloud, so there
// is no spoken-letter ambiguity to avoid. Same alphabet rooms.ts's
// newViewerPin uses, duplicated for the same reason CODE_ALPHABET is: this
// file is reachable from the browser bundle.
const PIN_ALPHABET = '0123456789';
const PIN_LENGTH = 6;

// ⚠ DUPLICATED IN server/dynamo.ts, NOT IMPORTED — same reasoning as
// PIN_ALPHABET above: that file must stay importable with nothing
// browser-reaching it. Reuses the same digit alphabet as the viewer PIN — a
// recovery code is also read off a screen and typed on a different device.
//
// ⚠ 4 DIGITS, NOT THE 12-CHARACTER/60-BIT CODE RECOVERY-CODE GUIDES OFTEN
// SPEC — confirmed with the user as a deliberate reduction for this project.
// This secret rotates a team's bearer token (full control, not just
// viewing), so the 5-attempts/15-minute limiter below is this code's PRIMARY
// defense, not a backstop on top of real entropy.
const RECOVERY_CODE_LENGTH = 4;

function newRecoveryCode(): string {
  return randomFrom(PIN_ALPHABET, RECOVERY_CODE_LENGTH);
}

// ⚠ reclaimTeam's ATTEMPT LIMITER — a localStorage equivalent of keys.ts's
// attemptSk/server/rooms.ts's ATTEMPT# item. No native TTL here, so the fixed
// window is checked by hand: a record's windowStartMs is set once, on its
// first failure, and never moved by a later one — the same if_not_exists
// semantic the DynamoDB write uses, worked out explicitly because
// localStorage has neither an ADD nor an if_not_exists.
const ATTEMPT_PREFIX = 'ripple.session.v1.attempt.';
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const MAX_RECLAIM_ATTEMPTS = 5;

interface AttemptRecord {
  count: number;
  windowStartMs: number;
}

// Keyed by team NAME, not a teamId — this file has no teamId, and a team's
// name IS its local identity (see keys.ts's note on the hosted side's teamId
// existing only because names are not safe DynamoDB keys).
function attemptKeyFor(code: string, teamName: string): string {
  return `${ATTEMPT_PREFIX}${code}.${teamName}`;
}

function loadAttempt(key: string): AttemptRecord | null {
  const raw = storage().getItem(key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as AttemptRecord;
  } catch {
    return null;
  }
}

function recordAttemptFailure(key: string): void {
  const now = Date.now();
  const existing = loadAttempt(key);
  const fresh = !existing || now - existing.windowStartMs > ATTEMPT_WINDOW_MS;
  const next: AttemptRecord = fresh
    ? { count: 1, windowStartMs: now }
    : { count: existing.count + 1, windowStartMs: existing.windowStartMs };
  storage().setItem(key, JSON.stringify(next));
}

function isReclaimBlocked(key: string): boolean {
  const a = loadAttempt(key);
  return !!a && a.count >= MAX_RECLAIM_ATTEMPTS && Date.now() - a.windowStartMs <= ATTEMPT_WINDOW_MS;
}

// ⚠ THE HOST HAND-OFF INDEX — keys.ts's handoffSk, worked out here by hand.
// Same-partition there (ROOM#<code> / HANDOFF#<hash>); here it is simply its
// own flat key, since this file has no concept of a partition to nest it in.
// PLAIN, NOT HASHED — same reasoning recoveryHash already documents: no
// network boundary separates the comparison from an attacker here, so a
// stored hash would buy nothing a plain value does not already have.
const HANDOFF_PREFIX = 'ripple.session.v1.handoff.';
const HANDOFF_WINDOW_MS = 10 * 60 * 1000;

interface HandoffRecord {
  teamName: string;
  expiresAtMs: number;
}

function handoffKeyFor(code: string, handoffToken: string): string {
  return `${HANDOFF_PREFIX}${code}.${handoffToken}`;
}

/** The team a hand-off token names, or null if it never existed or has expired. */
function resolveHandoff(code: string, handoffToken: string): string | null {
  const raw = storage().getItem(handoffKeyFor(code, handoffToken));
  if (raw === null) return null;
  try {
    const record = JSON.parse(raw) as HandoffRecord;
    // ⚠ CHECKED HERE, NOT LEFT TO EXPIRE ON ITS OWN — localStorage has no TTL
    // at all, so an item this file does not delete itself would sit there
    // forever; the stamp is what makes it actually stop working on time.
    if (record.expiresAtMs <= Date.now()) return null;
    return record.teamName;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- records

// What is actually stored. Holds the SECRETS (host token, team tokens) and every
// team's decisions; `read` projects a redacted view out of it and never returns
// this shape directly.
interface TeamRecord {
  name: string;
  /** The host's rename (renameTeam) — what every screen shows. Absent until renamed. */
  displayName?: string;
  // ⚠ COPIED FROM THE ROOM AT JOIN, never from a request and never written
  // again. The host owns the line set now; a team has no say and sends none.
  lines: CoverageLine[];
  token: string | null;
  /**
   * ⚠ OPTIONAL ON THE RECORD, same reasoning as `lines` above was given a
   * fallback for: a team created before this field existed has none. Plain,
   * not hashed — see keys.ts's pinPk for why a PIN is not treated as a secret
   * the way `token` is.
   */
  pin?: string;
  /**
   * ⚠ NOT ACTUALLY HASHED HERE, AND THE FIELD NAME SAYS SO ONLY FOR NAMING
   * PARITY WITH server/views.ts's RosterEntry — same distinction keys.ts
   * already draws for the player token: the local implementation keys on the
   * secret itself, no worse than the room record beside it already holding
   * other secrets in the clear in the same localStorage. Holds
   * normalizeRecoveryCode(code) directly. A true hash would need
   * crypto.subtle.digest, which is ASYNC — incompatible with this file's
   * `work MUST STAY SYNCHRONOUS` invariant for exclusive calls — and buys
   * nothing against a timing attack that does not exist locally (no network
   * round trip separates the comparison from an attacker).
   */
  recoveryHash?: string;
  /**
   * The team's number in the room (contract teamNumbers): given at join, never
   * changed. ⚠ OPTIONAL ON THE RECORD: a team written before numbers existed has
   * none, and loadRoom numbers it by join order.
   */
  teamNumber?: number;
  joined: boolean;
  lockedYear: number | null;
  /**
   * ⚠ MIRRORS server/views.ts's RosterEntry.lockedYears — added for undoLock.
   * Before it existed, `decisionsByYear[year] !== undefined` WAS "locked for
   * year" (storeSharesIfComplete's own inline check), which is exactly what
   * undoLock must stop being true: it deliberately leaves `decisionsByYear`
   * untouched (so a team's form reopens on what it submitted, not a reset),
   * so "locked" needs a flag independent of "has decisions on file." Year
   * number (as a string key) -> whether the team is currently locked for it.
   */
  lockedYears?: Record<string, boolean>;
  // Year number (as a string key, per JSON) -> that year's submitted decisions.
  // Stored whole and never read here (uw-hybrid's two sliders changed only
  // contract.ts's shape, not this store).
  decisionsByYear: Record<string, JsonValue>;
  /**
   * ⚠ DEVICE SWITCHING'S THIRD FEATURE — DRAFT SAVING, AND ONE SLOT, NOT A
   * HISTORY LIKE decisionsByYear ABOVE. A team has at most one live draft, for
   * whichever year the room is currently deciding; saveDraft overwrites this
   * whole, submit's decisions branch deletes it (see submit() — that is what
   * makes a locked year always win over its draft).
   */
  draft?: { yearNumber: number; decisions: JsonValue; savedAt: number };
  // Year number (as a string key, per JSON) -> that year's posted summary.
  resultsByYear: Record<string, TeamYearSummary>;
  /**
   * MARKET COMPETITION: the market input sent with each lock (MarketLockInput),
   * by year. The advance's market step reads the latest at or before the year.
   * Absent on a team that never locked with the market on.
   */
  marketInputByYear?: Record<string, MarketLockInput>;
  /**
   * THE DECISION RESET: each round's START input (contract SubmitRequest.market
   * with a result), by the round's year — what the market step counts the team
   * at if it does not lock that round. Absent before the team has posted one.
   */
  roundStartMarketByYear?: Record<string, MarketLockInput>;
}

interface ViewerRecord {
  token: string;
  teamName: string;
}

interface RoomRecord {
  code: string;
  hostToken: string;
  seed: string;
  eventName: string;
  /** The pool's name. ⚠ Optional on the record: one written before it existed reads the event name. */
  poolName?: string;
  /** Each team names its own pool (RoomView.teamPoolNames). ⚠ Absent on a room written before it existed. */
  teamPoolNames?: boolean;
  yearCount: number;
  startingYear: number;
  expectedTeams: number;
  // ⚠ OPTIONAL ON THE RECORD, REQUIRED ON THE VIEW. A room written before the
  // host picked the lines has neither; roomView defaults them so an old record
  // stays readable rather than rendering an empty game.
  lines?: CoverageLine[];
  priorDevelopment?: PriorDevelopment;
  developmentLevels?: DevelopmentLevels;
  /** Mid-game edits (EditGameRequest): the levels in force by year, the pinned switch, the history. Absent until edited. */
  developmentLevelsByYear?: Record<string, DevelopmentLevels>;
  shocksOn?: boolean;
  editHistory?: GameEdit[];
  /** Taken off the lobby by the host. Absent reads as false — see the contract. */
  hidden?: boolean;
  currentYear: number;
  shocks: ScheduledShockSpec[];
  teams: TeamRecord[];
  /** The number the room gives its next team. ⚠ Absent on a room written before numbers existed. */
  nextTeamNumber?: number;
  viewers: ViewerRecord[];
  /**
   * The player and viewer tokens of every team the host removed (removeTeam) —
   * so a call with one is answered TEAM_REMOVED, not BAD_TOKEN. Plain, as every
   * other token in this record is. ⚠ Absent on a room no team was removed from.
   */
  removedTokens?: string[];
  /** Every year's room market shares, as each year completed — see RoomMarketShares. */
  marketSharesByYear?: RoomSharesByYear;
  /** Market competition's level. ⚠ Absent on a room written before it existed: reads 'off'. */
  market?: MarketLevel;
  /** Market version: only 'new' is stored; absent (Current, or a room from before the option) reads 'current'. */
  marketVersion?: 'new';
  /** The New version's level table: only 2 is stored; absent (a room created before the rescale) reads 1. */
  marketScale?: 2;
  /** The assessment rules (RoomView.assessmentRules): stamped at creation; absent on a room from before them. */
  assessmentRules?: 2;
  /** Market model (pr/residual-market): only 'residual' is stored; absent (Standard, or a room from before the option) reads 'standard'. */
  marketModel?: 'residual';
  /** The decision reset (RoomView.decisionReset): stamped at creation; absent on a room from before it. */
  decisionReset?: true;
  /** Every year's market step, stored once by advance (StoredMarketYear). */
  marketByYear?: Record<string, StoredMarketYear>;
  createdAt: number;
  updatedAt: number;
  rev: number;
}

// ---------------------------------------------------------------- ids

function randomFrom(alphabet: string, length: number): string {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

// ⚠ ONE MINT, SHARED WITH THE CLIENTS. It lives in the contract now because a
// client mints its own token for join and createRoom — see newSessionToken.
const newToken = newSessionToken;

/**
 * A token a CALLER supplied, checked before it is allowed to own anything.
 *
 * ⚠ TWO SEPARATE REFUSALS, AND THE SECOND IS THE ONE THAT MATTERS. Shape keeps
 * a malformed or trivially short string out of the credential space. COLLISION
 * is what stops a client claiming somebody else's seat: a supplied token that
 * already belongs to a different team, a viewer or the host is refused outright
 * rather than quietly accepted, so moving the mint to the client cannot be used
 * to take a team by presenting its token. A caller re-presenting its OWN token
 * is the rejoin path and never reaches here.
 */
function assertTokenFree(room: RoomRecord, token: string): void {
  if (!SESSION_TOKEN_PATTERN.test(token)) {
    throw new SessionError('INVALID_REQUEST', 'That token is not a valid session token.');
  }
  if (token === room.hostToken
    || room.teams.some(t => t.token === token)
    || room.viewers.some(v => v.token === token)) {
    throw new SessionError('BAD_TOKEN', 'That token is already in use in this room.');
  }
}

// ---------------------------------------------------------------- storage

function storage(): Storage {
  // Private-mode browsers throw on access rather than returning null, so this
  // is a try/catch and not a truthiness check.
  try {
    const s = globalThis.localStorage;
    if (!s) throw new Error('no localStorage');
    return s;
  } catch {
    throw new SessionError(
      'TRANSPORT_FAILURE',
      'This browser is blocking local storage, so the session cannot be reached.',
      true,
    );
  }
}

// Rooms loaded with team numbers given in memory but not yet saved — an older
// room, numbered by join order on load; `read` saves them (see read).
const numberedOnLoad = new WeakSet<RoomRecord>();

function loadRoom(code: string): RoomRecord {
  const raw = storage().getItem(KEY_PREFIX + code);
  if (raw === null) {
    throw new SessionError('ROOM_NOT_FOUND', `No room with code ${code}.`);
  }
  let room: RoomRecord;
  try {
    room = JSON.parse(raw) as RoomRecord;
  } catch {
    throw new SessionError('TRANSPORT_FAILURE', `The stored room ${code} is unreadable.`);
  }
  // ⚠ TEAM NUMBERS, GIVEN TO AN OLDER ROOM BY JOIN ORDER (contract teamNumbers).
  // room.teams is already in join order. Every path that saves the room keeps
  // them; a read saves them itself.
  const { numbers, next } = teamNumbers(room.teams, room.nextTeamNumber);
  if (room.nextTeamNumber !== next || room.teams.some((t, i) => t.teamNumber !== numbers[i])) {
    room.teams.forEach((t, i) => { t.teamNumber = numbers[i]; });
    room.nextTeamNumber = next;
    numberedOnLoad.add(room);
  }
  return room;
}

function saveRoom(room: RoomRecord): void {
  room.updatedAt = Date.now();
  room.rev += 1;
  storage().setItem(KEY_PREFIX + room.code, JSON.stringify(room));
}

const LINE_ORDER: CoverageLine[] = ['WC', 'GL', 'Property'];

/**
 * ⚠ THE HIGHEST PLAYED YEAR, WHICH IS NOT THE HIGHEST KEY. Year 0 is the
 * opening position, posted when a team builds its game and before it has
 * decided anything; counting it would report a team that has played nothing as
 * having reported.
 */
function highestPlayedYear(t: TeamRecord): number | null {
  let best: number | null = null;
  for (const k of Object.keys(t.resultsByYear)) {
    const y = Number(k);
    if (Number.isFinite(y) && y >= 1 && (best === null || y > best)) best = y;
  }
  return best;
}

// sameLines is gone with LINES_LOCKED: a join carries no lines, so there are
// never two sets to compare.

// ---------------------------------------------------------------- views

function statusOf(room: RoomRecord): RoomStatus {
  if (room.currentYear > room.yearCount) return 'complete';
  return room.teams.some(t => t.joined) ? 'running' : 'lobby';
}

// ⚠ LIVE OVER-SEND AND PRIVACY GAP, ON THE CURRENT BUILD — NOT AN AWS QUESTION.
// roomView calls this for EVERY team and `read` returns roomView to EVERY
// caller: host, player, viewer and anonymous alike. So every poller receives
// every team's full resultsByYear, and any player can read every other team's
// results in devtools. Only the host's screens use it (HostTeamsTab,
// HostChartsTab); PlayScreen reads the roster fields and its own `you` slice.
// It is also most of the payload — ~87 KB of a ten-by-ten room's reads.
//
// The redaction in `callerView` (below) covers DECISIONS only. The fix
// is to populate resultsByYear for the host role alone, in `read` (and the
// views submit/join return), which changes no shape — the field is already
// optional. Not done here: it changes what players receive, and wants the
// contract harness to prove no player screen depended on it. The AWS design
// assumes it done; see src/session/server/keys.ts, READ.
// ⚠ DECISIONS ARE STRIPPED FOR EVERY CALLER BUT THE HOST, AND THIS FAILS
// CLOSED. The over-send above is unchanged — every caller still receives every
// team's resultsByYear, which is the gap recorded there and not fixed here —
// but the DECISIONS section added to those rows must not widen it. So `role`
// defaults to the most restrictive value rather than the most permissive: a
// roomView call site that forgets to pass it sends no decisions, which is a
// screen that renders a dash, not a leak.
//
// The host is the only caller any of this is for. A team's own decisions reach
// it as they always did, through callerView's decisionsByYear.
function summaryFor(s: TeamYearSummary, role: CallerRole): TeamYearSummary {
  if (role === 'host' || s.decisions === undefined) return s;
  const { decisions: _omitted, ...rest } = s;
  void _omitted;
  return rest;
}

// ⚠ THE OVER-SEND ABOVE IS CLOSED NOW (room market share): resultsByYear goes to
// the host for every team, to a player or viewer for its own team only, and to
// an anonymous caller for none — what the DynamoDB transport's role-keyed Query
// already did (keys.ts, READ). Players never see another team's figures, which
// the room market share would otherwise have handed them by a side door.
function teamView(t: TeamRecord, currentYear: number, role: CallerRole, ownTeam?: string): TeamView {
  const sees = role === 'host' || ((role === 'player' || role === 'viewer') && t.name === ownTeam);
  const results = sees ? Object.entries(t.resultsByYear) : [];
  return {
    name: t.name,
    ...(t.displayName !== undefined ? { displayName: t.displayName } : {}),
    // Given on load to any team without one, so always present here.
    teamNumber: t.teamNumber ?? 0,
    lines: [...t.lines],
    joined: t.joined,
    lockedYear: t.lockedYear,
    locked: t.lockedYear === currentYear,
    resultYear: highestPlayedYear(t),
    // The scoreboard the host's Teams and Charts tabs read. A year with no entry
    // is a year not reported — which is a DIFFERENT state from a line the team
    // does not write, and the two must not be allowed to look alike.
    resultsByYear: results.length > 0
      ? Object.fromEntries(results.map(([y, s]) => [y, summaryFor(s, role)]))
      : undefined,
  };
}

// `role` defaults to the restrictive case on purpose — see summaryFor.
function roomView(room: RoomRecord, role: CallerRole = 'anonymous', ownTeam?: string): RoomView {
  return {
    code: room.code,
    status: statusOf(room),
    seed: room.seed,
    // ⚠ DEFAULTED ON READ, NOT ONLY ON WRITE. A room record written before the
    // host picked the lines has neither field; falling back to all three and to
    // no development keeps such a record readable instead of rendering a room
    // with an empty game.
    lines: [...(room.lines ?? LINE_ORDER)],
    priorDevelopment: { ...(room.priorDevelopment ?? {}) },
    ...(room.developmentLevels ? { developmentLevels: { ...room.developmentLevels } } : {}),
    ...(room.developmentLevelsByYear ? { developmentLevelsByYear: JSON.parse(JSON.stringify(room.developmentLevelsByYear)) } : {}),
    ...(room.shocksOn !== undefined ? { shocksOn: room.shocksOn } : {}),
    ...(role === 'host' && room.editHistory ? { editHistory: room.editHistory.map(e => ({ ...e })) } : {}),
    // Market competition: absent on an older room, which reads 'off' — shown as off, not omitted.
    market: marketLevelOf(room.market),
    ...(marketVersionOf(room.marketVersion) === 'new' ? { marketVersion: 'new' as const } : {}),
    ...(marketScaleOf(room.marketScale) === 2 ? { marketScale: 2 as const } : {}),
    ...(room.assessmentRules === 2 ? { assessmentRules: 2 as const } : {}),
    ...(storedMarketModelOf(room.marketModel) === 'residual' ? { marketModel: 'residual' as const } : {}),
    ...(room.decisionReset ? { decisionReset: true as const } : {}),
    ...(role === 'host' && room.marketByYear ? { marketByYear: JSON.parse(JSON.stringify(room.marketByYear)) } : {}),
    hidden: room.hidden ?? false,
    eventName: room.eventName,
    poolName: room.poolName || room.eventName,
    ...(room.teamPoolNames ? { teamPoolNames: true } : {}),
    yearCount: room.yearCount,
    startingYear: room.startingYear,
    expectedTeams: room.expectedTeams,
    currentYear: room.currentYear,
    shocks: room.shocks.map(s => ({ ...s })),
    teams: room.teams.map(t => teamView(t, room.currentYear, role, ownTeam)),
    // Host only, the latest known year's: every other caller gets its own team's on CallerView.
    ...(role === 'host' && shownShares(room, room.marketSharesByYear)
      ? { marketShares: shownShares(room, room.marketSharesByYear) } : {}),
    // Host only: every known year's, for the Teams tab's year selector.
    ...(role === 'host' && sharesByYearShown(room, room.marketSharesByYear)
      ? { marketSharesByYear: sharesByYearShown(room, room.marketSharesByYear) } : {}),
    // EVERY TEAM'S STANDING, a player's or a viewer's (the Market Survey tab):
    // the host's table's figures alone, built as the server builds them.
    ...(role === 'player' || role === 'viewer'
      ? { standings: buildStandings(
        room.teams.map(t => ({ name: t.name, displayName: t.displayName, teamNumber: t.teamNumber ?? 0, lines: t.lines, results: t.resultsByYear })),
        room.currentYear,
        shownShares(room, room.marketSharesByYear),
        sharesByYearShown(room, room.marketSharesByYear),
      ) } : {}),
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    rev: room.rev,
  };
}

// Resolve a token to who is calling.
//
// ⚠ AUTHORITY IS DECIDED HERE AND ONLY HERE. Every endpoint that needs it calls
// this rather than checking tokens itself, so there is one place to read to know
// what any token can do — and one place for an HTTP implementation to replace
// with its own middleware.
function callerOf(room: RoomRecord, token: string | undefined): { role: CallerRole; team: TeamRecord | null } {
  if (!token) return { role: 'anonymous', team: null };
  if (token === room.hostToken) return { role: 'host', team: null };
  assertNotRemoved(room, token);

  const player = room.teams.find(t => t.token !== null && t.token === token);
  if (player) return { role: 'player', team: player };

  const viewer = room.viewers.find(v => v.token === token);
  if (viewer) {
    const watched = room.teams.find(t => t.name === viewer.teamName) ?? null;
    return { role: 'viewer', team: watched };
  }

  throw new SessionError('BAD_TOKEN', 'That token does not belong to this room.');
}

/** A token of a team the host removed is answered TEAM_REMOVED — see the contract's RemoveTeamRequest. */
function assertNotRemoved(room: RoomRecord, token: string | undefined): void {
  if (token && room.removedTokens?.includes(token)) {
    throw new SessionError('TEAM_REMOVED', 'This team was removed by the host.');
  }
}

function callerView(role: CallerRole, team: TeamRecord | null, room?: RoomRecord): CallerView {
  const view: CallerView = { role };
  if (!team) return view;

  const shown = room ? shownShares(room, room.marketSharesByYear) : undefined;
  const share = shown?.byTeam[team.name];
  if (shown && share) view.marketShare = { year: shown.year, pool: share.pool, byLine: { ...share.byLine } };

  view.teamName = team.name;
  view.lines = [...team.lines];
  // ⚠ OWN SLICE ONLY. A player and the viewer watching that player get that
  // team's decisions and results; nobody gets anybody else's, and the host gets
  // no team's. The host runs the room from the table in RoomView, which carries
  // presence and progress and no content.
  if (Object.keys(team.decisionsByYear).length > 0) {
    view.decisionsByYear = { ...team.decisionsByYear };
  }
  // ⚠ PLAYER ONLY, NOT A VIEWER — callerView is called with the SAME team
  // object for a viewer watching it, so the role check is what keeps a
  // viewer from ever seeing a draft it has no form to restore into.
  if (role === 'player' && room && team.draft && team.draft.yearNumber === room.currentYear) {
    view.draft = { ...team.draft };
  }
  // The team's own market results — a player's and its viewers' — for its game to play and replay.
  const market = teamMarketByYear(room?.marketByYear, team.name);
  if (market) view.marketByYear = JSON.parse(JSON.stringify(market));
  const postedYears = Object.keys(team.resultsByYear)
    .map(Number)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (postedYears.length > 0) view.postedYears = postedYears;

  const played = highestPlayedYear(team);
  if (played !== null) {
    // ⚠ STRIPPED HERE TOO, AND THIS IS THE SITE THAT WAS MISSED FIRST. The
    // contract harness caught it: teamView's strip covers the ROOM's copy, and
    // callerView hands the caller its own team's newest row by a second route.
    // A rule enforced at one of two exits is not enforced. `role` is never
    // 'host' in this function — the host has no team — so this is
    // unconditional, and it is written through the same helper so the two
    // cannot drift apart.
    view.lastResult = summaryFor(team.resultsByYear[String(played)], role);
    view.lastResultYear = played;
  }
  return view;
}

// ---------------------------------------------------------------- market competition

/** The team's latest locked market input at or before `year` (the market counts a team that did not lock at its last lock). */
/**
 * THE DECISION RESET (RoomView.decisionReset): the team's input for `year` — its
 * lock's, or not locked, the round-start input its client posted (`reset`), or
 * none (left out of the market, `missing`). Never an earlier lock.
 */
function marketInputForYear(t: TeamRecord, year: number): { year: number; input: MarketLockInput; reset?: boolean } | undefined {
  const k = String(year);
  const locked = t.lockedYears ? t.lockedYears[k] === true : t.decisionsByYear[k] !== undefined;
  if (locked && t.marketInputByYear?.[k]) return { year, input: t.marketInputByYear[k] };
  const start = t.roundStartMarketByYear?.[k];
  return start ? { year, input: start, reset: true } : undefined;
}

/** A room from before the decision reset: the latest lock at or before the year (counted `stale` if earlier). */
function latestMarketInput(t: TeamRecord, year: number): { year: number; input: MarketLockInput } | undefined {
  for (let y = year; y >= 1; y--) {
    const k = String(y);
    const locked = t.lockedYears ? t.lockedYears[k] === true : t.decisionsByYear[k] !== undefined;
    const input = t.marketInputByYear?.[k];
    if (locked && input) return { year: y, input };
  }
  return undefined;
}

// ---------------------------------------------------------------- market share

// ⚠ IN THE SUBMIT THAT COMPLETES THE YEAR. See RoomMarketShares: the set for a
// played year is written once, when the last team that locked that year posts
// it; year 0 is rewritten as opening posts arrive. Every year's set is kept;
// a reader shows the latest known year's (shownShares).
function storeSharesIfComplete(room: RoomRecord, year: number): void {
  const set = roomSharesFor(year, room.teams.filter(t => t.joined).map(t => ({
    name: t.name,
    // ⚠ THE FLAG, PREFERRED OVER INFERENCE — same fallback shape rooms.ts's
    // own storeSharesIfComplete already uses. A team written before
    // lockedYears existed has none, and keeps reading "locked" from whether
    // it has decisions on file, same as every room did before undoLock.
    lockedYear: t.lockedYears ? t.lockedYears[String(year)] === true : t.decisionsByYear[String(year)] !== undefined,
    results: t.resultsByYear,
  })), room.lines ?? LINE_ORDER);
  if (!set || !mayStoreShares(room.marketSharesByYear, year, Object.keys(set.byTeam).length)) return;
  room.marketSharesByYear = { ...(room.marketSharesByYear ?? {}), [String(year)]: set.byTeam };
}

/** Year 0's shares from the teams now in the room — removeTeam's rewrite. None left: none stored. */
function recomputeOpeningShares(room: RoomRecord): void {
  if (!room.marketSharesByYear?.['0']) return;
  const set = roomSharesFor(0, room.teams.filter(t => t.joined).map(t => ({
    name: t.name, lockedYear: false, results: t.resultsByYear,
  })), room.lines ?? LINE_ORDER);
  const next = { ...room.marketSharesByYear };
  if (set) next['0'] = set.byTeam; else delete next['0'];
  room.marketSharesByYear = next;
}

// ---------------------------------------------------------------- locking

const LOCK_NAME = 'ripple.session.v1.rooms';

// navigator.locks is typed in lib.dom, but the harness runs under a DOM-less
// Node, so this reads it defensively rather than assuming the global shape.
interface LockManagerLike {
  request<T>(name: string, cb: () => T | Promise<T>): Promise<T>;
}

function lockManager(): LockManagerLike | null {
  const nav = (globalThis as { navigator?: { locks?: LockManagerLike } }).navigator;
  return nav?.locks ?? null;
}

async function withRoomLock<T>(work: () => T): Promise<T> {
  const locks = lockManager();
  if (!locks) return work();
  return locks.request(LOCK_NAME, work);
}

// ---------------------------------------------------------------- transport

export interface LocalTransportOptions {
  // Fake round-trip time. Small enough not to annoy, large enough that a
  // loading state which was never rendered is visible as a bug.
  latencyMs?: number;
}

export class LocalSessionTransport implements SessionTransport {
  readonly faults: Faults;

  constructor(opts: LocalTransportOptions = {}) {
    this.faults = new Faults(opts.latencyMs ?? 120);
  }

  // The one place latency and injected failure are applied.
  //
  // ⚠ `work` MUST STAY SYNCHRONOUS. The lock below guarantees only that no other
  // TAB is inside the critical section; an await inside `work` would reopen the
  // same lost-update window within this one.
  private async call<T>(work: () => T, exclusive = false): Promise<T> {
    const fault = this.faults.take();
    const delay = this.faults.latencyMs;
    if (delay > 0) await new Promise(r => setTimeout(r, delay));
    if (fault) throw new SessionError(fault.code, fault.message, true);
    if (!exclusive) return work();
    return withRoomLock(work);
  }

  createRoom(req: CreateRoomRequest): Promise<CreateRoomResponse> {
    return this.call(() => {
      if (!Number.isInteger(req.yearCount) || req.yearCount < 1) {
        throw new SessionError('INVALID_REQUEST', 'Year count must be a positive whole number.');
      }
      // ⚠ NOT VALIDATED AGAINST A CEILING, ON PURPOSE. expectedTeams is the
      // host's estimate of attendance, not a capacity — see the contract. A
      // zero or negative expectation is still nonsense, so that much is checked.
      if (!Number.isInteger(req.expectedTeams) || req.expectedTeams < 1) {
        throw new SessionError('INVALID_REQUEST', 'Expected teams must be a positive whole number.');
      }

      if (!SESSION_TOKEN_PATTERN.test(req.hostToken)) {
        throw new SessionError('INVALID_REQUEST', 'A room needs a valid host token.');
      }
      // The seed is the scenario: "1" to "20", or the named "21" and "22", and nothing else (ROOM_SEEDS),
      // refused here exactly as the handler refuses it.
      if (!isRoomSeed(req.seed)) {
        throw new SessionError('INVALID_REQUEST', 'The seed must be a scenario from 1 to 22 (1 to 20, or 21 Staff Retreat, 22 Test Seed).');
      }

      // ⚠ THE LINE SET IS CHECKED HERE AND NOWHERE ELSE NOW. It used to be
      // checked on every join, once per team; the host picks it once, so this is
      // the only gate and it has to be the strict one.
      // Optional, as the handler has it: absent, the event name stands in.
      if (req.poolName !== undefined && typeof req.poolName !== 'string') {
        throw new SessionError('INVALID_REQUEST', 'poolName must be a string.');
      }
      const reqLines = Array.isArray(req.lines) ? req.lines : [];
      if (reqLines.length === 0) {
        throw new SessionError('INVALID_REQUEST', 'A game must use at least one coverage line.');
      }
      const notALine = reqLines.filter(l => !LINE_ORDER.includes(l));
      if (notALine.length > 0) {
        throw new SessionError('INVALID_REQUEST', `${notALine.join(', ')} is not a coverage line.`);
      }
      // Canonical order regardless of click sequence, so two hosts who pick the
      // same lines in different orders create the same room.
      const roomLines = LINE_ORDER.filter(l => reqLines.includes(l));
      // Entries for lines the room does not play are DROPPED, not refused: the
      // host screen keeps a value per line as the host toggles them, and a
      // leftover for an unticked line is not a bad request.
      const roomPriorDev: PriorDevelopment = {};
      for (const l of roomLines) {
        const v = req.priorDevelopment?.[l];
        if (typeof v === 'number' && Number.isFinite(v)) roomPriorDev[l] = v;
      }
      // Adverse development levels (wip/adverse-development): a real level, or
      // None ('Off'), per played line is kept; anything else is dropped, and
      // reads the default.
      const roomDevLevels: DevelopmentLevels = {};
      for (const l of roomLines) {
        const v = req.developmentLevels?.[l];
        if (isDevelopmentLevel(v)) roomDevLevels[l] = v;
      }
      // THE ADVANCED SETUP (pr/advanced-development): levels by year, checked by
      // the rules Edit game shares; absent on a simple setup, which stores none.
      let startByYear: Record<string, DevelopmentLevels> | undefined;
      try {
        startByYear = startingLevelsByYear(req.developmentLevelsByYear, req.yearCount, roomLines);
      } catch (e) {
        if (e instanceof GameEditError) throw new SessionError('INVALID_REQUEST', e.message);
        throw e;
      }
      // Market competition: absent reads 'off' (the form always sends the host's choice).
      const market = requestedMarketLevel(req.market);
      if (market === null) throw new SessionError('INVALID_REQUEST', 'market must be off, low, medium or high.');
      // Market version: absent reads 'current'; only 'new' is stored (an older room, without it, reads 'current').
      const marketVersion = requestedMarketVersion(req.marketVersion);
      if (marketVersion === null) throw new SessionError('INVALID_REQUEST', 'marketVersion: every new room plays the New market; omit it or send "new".');
      // Market model (pr/residual-market): absent reads 'standard'; only 'residual' is stored, and only with the market on.
      const marketModel = requestedMarketModel(req.marketModel);
      if (marketModel === null) throw new SessionError('INVALID_REQUEST', 'marketModel must be standard or residual.');
      if (marketModel === 'residual' && market === 'off') throw new SessionError('INVALID_REQUEST', 'marketModel: the Residual market needs market competition on.');

      const store = storage();

      // ⚠ THE RETRY PATH, AND IT RETURNS SUCCESS RATHER THAN AN ERROR. A
      // createRoom whose response was lost used to make a SECOND room on retry,
      // leaving an orphan with its own code that teams could still join. The
      // same host token means the same request; hand back the room it already
      // made.
      const seen = store.getItem(IDEMPOTENCY_PREFIX + req.hostToken);
      if (seen !== null) {
        const existing = loadRoom(seen);
        return { code: existing.code, hostToken: req.hostToken, room: roomView(existing), reused: true };
      }

      let code = randomFrom(CODE_ALPHABET, 6);
      // Collision is ~1 in 10^9 per pair, but a collision would silently hand two
      // sessions the same room, so it is cheap to just not allow it.
      for (let i = 0; store.getItem(KEY_PREFIX + code) !== null && i < 50; i++) {
        code = randomFrom(CODE_ALPHABET, 6);
      }

      const now = Date.now();
      const room: RoomRecord = {
        code,
        hostToken: req.hostToken,
        seed: req.seed,
        eventName: req.eventName,
        ...(req.poolName?.trim() ? { poolName: req.poolName.trim() } : {}),
        // Each team names its own pool at join (RoomView.teamPoolNames).
        teamPoolNames: true,
        yearCount: req.yearCount,
        startingYear: req.startingYear,
        expectedTeams: req.expectedTeams,
        lines: roomLines,
        priorDevelopment: roomPriorDev,
          developmentLevels: roomDevLevels,
        ...(startByYear ? { developmentLevelsByYear: startByYear, editHistory: startingEdits(startByYear, 'Host', now) } : {}),
        ...(market !== 'off' ? { market } : {}),
        ...(marketVersion === 'new' ? { marketVersion } : {}),
        // The New version's level table it was created on (pr/market-level-rescale); a room from before has none.
        ...(marketVersion === 'new' && MARKET_NEW_SCALE_CURRENT === 2 ? { marketScale: 2 as const } : {}),
        // The market model it was created on (pr/residual-market): only Residual market is stored.
        ...(marketModel === 'residual' ? { marketModel } : {}),
        // Every room from the decision reset on (RoomView.decisionReset).
        decisionReset: true,
        // Every room from the assessment rules on (RoomView.assessmentRules).
        assessmentRules: 2,
        currentYear: 1,
        shocks: req.shocks.map(s => ({ ...s })),
        // ⚠ A ROOM OPENS EMPTY. Teams are created by JOINING, not registered in
        // advance, because a team's name and its coverage lines are one act of
        // setup performed by the team itself.
        teams: [],
        nextTeamNumber: 1,
        viewers: [],
        createdAt: now,
        updatedAt: now,
        rev: 0,
      };

      store.setItem(KEY_PREFIX + code, JSON.stringify(room));
      // The index AFTER the room, so a failure between the two leaves no index
      // pointing at a room that was never written.
      store.setItem(IDEMPOTENCY_PREFIX + req.hostToken, code);
      // CREATE — the first of the four moments the listing changes. After the
      // room, for the same reason the idempotency index is: a failure between
      // them leaves no row pointing at a room that was never written.
      updateLobbyEntry(store, code, () => lobbyEntryFor(room));
      return { code, hostToken: room.hostToken, room: roomView(room, 'host'), reused: false };
    }, true);
  }

  join(req: JoinRequest): Promise<JoinResponse> {
    return this.call(() => {
      // ⚠ A PIN RESOLVES code AND teamName BOTH — viewer-only, see
      // JoinRequest.pin. Everything below this reads exactly as it did before
      // a PIN could ever reach this method; it only decides what `code` and
      // `rawName` are.
      let code: string;
      let rawName: string;
      if (req.pin !== undefined) {
        if (req.role !== 'viewer') {
          throw new SessionError('INVALID_REQUEST', 'pin may only be used to join as a viewer.');
        }
        if (typeof req.pin !== 'string') throw new SessionError('INVALID_REQUEST', 'pin must be a string.');
        const raw = storage().getItem(PIN_PREFIX + req.pin);
        if (raw === null) throw new SessionError('TEAM_NOT_FOUND', 'No team with that PIN.');
        const entry = JSON.parse(raw) as PinIndexEntry;
        code = entry.code;
        rawName = entry.teamName;
      } else {
        if (typeof req.code !== 'string') throw new SessionError('INVALID_REQUEST', 'code must be a string.');
        if (typeof req.teamName !== 'string') throw new SessionError('INVALID_REQUEST', 'teamName must be a string.');
        code = req.code;
        rawName = req.teamName;
      }

      const room = loadRoom(code);
      // A retried or returning join with a removed team's token: removed, not a new team.
      assertNotRemoved(room, req.token);
      const name = rawName.trim();
      if (name.length === 0) {
        throw new SessionError('INVALID_REQUEST', 'A team needs a name.');
      }
      // ⚠ THE EXACT NAME FIRST, THEN THE SAME NAME IN ANY CASE OR A RENAMED
      // DISPLAY NAME (wip/team-chosen-names). Exact first keeps an older room
      // that happens to hold "Bob" and "bob" resolving each as it always did.
      const team = room.teams.find(t => t.name === name)
        ?? room.teams.find(t => sameTeamName(t.name, name) || (t.displayName !== undefined && sameTeamName(t.displayName, name)));

      // ⚠ A VIEWER WATCHES SOMETHING THAT EXISTS; A PLAYER MAY CREATE IT. That
      // is the whole asymmetry now that the roster is not pre-registered — the
      // player's join is the moment the team comes into being, so "not found"
      // is an error for one role and the normal case for the other.
      if (req.role === 'viewer' && !team) {
        throw new SessionError(
          'TEAM_NOT_FOUND',
          req.pin !== undefined ? 'No team with that PIN.' : `${name} is not a team in this room.`,
        );
      }

      if (req.role === 'viewer' && team) {
        // A viewer never claims the team, so any number of them may watch and
        // none of them can block the driver.
        const existing = req.token
          ? room.viewers.find(v => v.token === req.token && v.teamName === team.name)
          : undefined;
        if (existing) {
          // ⚠ NO pin HERE — a viewer's JoinResponse never carries one. See
          // JoinResponse.pin: only the team's own player ever learns it.
          return { teamToken: existing.token, teamName: team.name, lines: [...team.lines], role: 'viewer' as const, rejoined: true, room: roomView(room, 'viewer', team.name) };
        }
        // ⚠ THE CALLER'S OWN TOKEN WHEN IT SUPPLIED ONE, so a retried viewer
        // join lands on the `existing` branch above instead of stacking a
        // second viewer record per lost response.
        const token = req.token ?? newToken();
        if (req.token) assertTokenFree(room, req.token);
        room.viewers.push({ token, teamName: team.name });
        saveRoom(room);
        return { teamToken: token, teamName: team.name, lines: [...team.lines], role: 'viewer' as const, rejoined: false, room: roomView(room, 'viewer', team.name) };
      }

      // ---- a player, on a team that already exists ------------------------
      if (team) {
        // ⚠ REJOIN BEFORE TAKEN. The same browser coming back to the same code
        // presents the token it already holds, and that is a rejoin — not a
        // second person claiming a team that is already claimed. Checking
        // TEAM_TAKEN first would lock the real driver out on a refresh.
        if (req.token && team.token === req.token) {
          // ⚠ NOTHING TO REFUSE ANY MORE. This branch used to throw LINES_LOCKED
          // when a rejoin asked for a different set. A join carries no lines, so
          // there is no disagreement to detect — the team plays the room's lines
          // on the first join and on every return, and that is the same set by
          // construction rather than by a check.
          // ⚠ pin, AGAIN, EVERY REJOIN — not only on create, so a reloaded
          // player's screen can show it without a second lookup. Absent only
          // for a team created before this field existed.
          return { teamToken: team.token, teamName: team.name, lines: [...team.lines], pin: team.pin, role: 'player' as const, rejoined: true, room: roomView(room, 'player', team.name) };
        }
        // The name is the identity now, so a second person arriving with a name
        // already in the room is a COLLISION rather than a claim on a seat.
        throw new SessionError('TEAM_TAKEN', `A team called ${teamDisplayName(team)} is already in this room.`);
      }

      // ---- a player creating its team -------------------------------------
      // ⚠ THE SERVER REFUSES A LATE TEAM, NOT ONLY THE SCREEN. Reached only on
      // the CREATING path: every rejoin returned above, and a viewer returned
      // further above still, so neither is caught by this. A team arriving
      // after the host's first advance would be starting at a year the room has
      // already played, with no decisions on record for the years behind it.
      //
      // ⚠ AND IT KEYS ON STATUS, NOT ON WHETHER THE EVENT IS LISTED. A hidden
      // OPEN event still takes new teams; a listed IN_PROGRESS one still
      // refuses them. See SetEventHiddenRequest.
      const status = eventStatusOf(room.currentYear, room.yearCount);
      if (!mayCreateTeam(status)) {
        throw new SessionError(
          'EVENT_IN_PROGRESS',
          status === 'FINISHED'
            ? 'This event has finished, so no new teams can join.'
            : `This event is already in year ${room.currentYear}, so no new teams can join. `
              + 'You can still watch it as a viewer.',
        );
      }

      // ⚠ THE ROOM'S LINES, NOT THE REQUEST'S. There is nothing to validate here
      // any more: the set was checked once, when the host created the room, and
      // a team cannot propose another. A stale client that still sends `lines`
      // is IGNORED rather than refused — it joins and plays the room's set,
      // which is the behaviour the contract asks a server for.
      const lines = [...(room.lines ?? LINE_ORDER)];

      // ⚠ THE POOL NAME RULES (teamNameProblem): 3 to 30 characters, checked
      // only here, on CREATING a team — a returning team keeps its name. Its
      // uniqueness regardless of case was settled by the lookup above: a name
      // any team holds, in any case or as renamed, found that team.
      const nameProblem = teamNameProblem(name);
      if (nameProblem) throw new SessionError('INVALID_REQUEST', nameProblem);

      // ⚠ THE CLIENT'S TOKEN, WHICH IS WHAT MAKES THE FIRST JOIN REPLAYABLE.
      // The team is created owning a secret the caller ALREADY HOLDS, so if the
      // response is lost the retry presents the same token, matches on the
      // rejoin path above and gets its seat back. While the server minted it,
      // the only copy went down a socket nobody was listening on and the retry
      // read as a second person taking a claimed name — TEAM_TAKEN, in front of
      // a room. assertTokenFree is what stops this being a way to CLAIM a seat:
      // a token already owned by anyone else in the room is refused.
      const token = req.token ?? newToken();
      if (req.token) assertTokenFree(room, req.token);
      // A PIN lets a viewer jump straight to this team from the Lobby with no
      // room code in hand — see PIN_PREFIX above and keys.ts's PIN# index on
      // the hosted side. Checked for collision against every PIN ever issued,
      // not just this room's, since the Lobby-level lookup has no room to
      // scope it to.
      const store = storage();
      let pin = randomFrom(PIN_ALPHABET, PIN_LENGTH);
      for (let i = 0; store.getItem(PIN_PREFIX + pin) !== null && i < 50; i++) {
        pin = randomFrom(PIN_ALPHABET, PIN_LENGTH);
      }
      // A recovery code for getting this team back from a new device if this
      // one is lost — see contract.ts's JoinResponse.recoveryCode. Only its
      // normalized form is ever stored (see TeamRecord.recoveryHash); the
      // plaintext is returned once, below, and nowhere else.
      const recoveryCode = newRecoveryCode();
      const recoveryHash = normalizeRecoveryCode(recoveryCode);
      const created: TeamRecord = {
        name,
        // Canonical WC/GL/Property order regardless of click sequence, so two
        // teams with the same choice compare equal everywhere they are shown.
        lines: LINE_ORDER.filter(l => lines.includes(l)),
        token,
        pin,
        recoveryHash,
        // The room's next number, which loadRoom has made one past every number given.
        teamNumber: room.nextTeamNumber ?? teamNumbers(room.teams).next,
        joined: true,
        lockedYear: null,
        lockedYears: {},
        decisionsByYear: {},
        resultsByYear: {},
      };
      room.nextTeamNumber = created.teamNumber! + 1;
      room.teams.push(created);
      saveRoom(room);
      store.setItem(PIN_PREFIX + pin, JSON.stringify({ code: room.code, teamName: created.name } satisfies PinIndexEntry));
      // Not one of the four moments, but the row carries a team COUNT and the
      // lobby shows it — a listing that said "0 teams so far" under a room six
      // people had joined would be worse than no count at all.
      updateLobbyEntry(storage(), room.code, () => lobbyEntryFor(room));
      return {
        teamToken: token, teamName: created.name, lines: [...created.lines], pin, recoveryCode,
        role: 'player' as const, rejoined: false, room: roomView(room, 'player', created.name),
      };
    }, true);
  }

  reclaimTeam(req: ReclaimTeamRequest): Promise<ReclaimTeamResponse> {
    return this.call(() => {
      if (typeof req.code !== 'string') throw new SessionError('INVALID_REQUEST', 'code must be a string.');
      if (!SESSION_TOKEN_PATTERN.test(req.token)) {
        throw new SessionError('INVALID_REQUEST', 'reclaimTeam needs a valid new device token.');
      }
      // ⚠ EXACTLY ONE SECRET. See contract.ts's ReclaimTeamRequest.
      const hasRecoveryCode = req.recoveryCode !== undefined;
      const hasHandoffToken = req.handoffToken !== undefined;
      if (hasRecoveryCode === hasHandoffToken) {
        throw new SessionError('INVALID_REQUEST', 'reclaimTeam needs exactly one of recoveryCode or handoffToken.');
      }

      const room = loadRoom(req.code);

      // ⚠ IDEMPOTENCY, CHECKED FIRST, BY TOKEN ALONE — covers BOTH secrets,
      // same reasoning as server/rooms.ts's reclaimTeam. A handoff reclaim
      // that is retried can no longer re-resolve the team through its
      // (now-consumed) handoff record, but it can always be found by the
      // token it already holds.
      const already = room.teams.find(t => t.token === req.token);
      if (already) {
        return { teamToken: req.token, teamName: already.name, lines: [...already.lines], pin: already.pin, role: 'player' as const, rejoined: true, room: roomView(room, 'player', already.name) };
      }

      let team: TeamRecord;
      let reissuedRecoveryCode: string | undefined;
      let handoffKey: string | undefined;

      if (hasHandoffToken) {
        if (typeof req.handoffToken !== 'string') throw new SessionError('INVALID_REQUEST', 'handoffToken must be a string.');
        const teamName = resolveHandoff(room.code, req.handoffToken);
        if (teamName === null) {
          throw new SessionError('BAD_RECOVERY_CODE', 'That hand-off link is invalid or has expired.');
        }
        const entry = room.teams.find(t => t.name === teamName);
        if (!entry) throw new SessionError('TEAM_NOT_FOUND', 'That team no longer exists in this room.');
        // ⚠ A DEFENSIVE CROSS-CHECK, NOT THE NORMAL PATH — see contract.ts.
        if (typeof req.teamName === 'string' && !sameTeamName(req.teamName, entry.name)
          && !(entry.displayName !== undefined && sameTeamName(req.teamName, entry.displayName))) {
          throw new SessionError('BAD_RECOVERY_CODE', 'That hand-off link does not match the team named.');
        }
        team = entry;
        reissuedRecoveryCode = newRecoveryCode();
        handoffKey = handoffKeyFor(room.code, req.handoffToken);
        // No attempt-limiter touch, no hash compare — resolving the real
        // handoff record already IS the authentication. See
        // server/rooms.ts's reclaimTeam for the full reasoning.
      } else {
        if (typeof req.teamName !== 'string') throw new SessionError('INVALID_REQUEST', 'teamName must be a string.');
        if (typeof req.recoveryCode !== 'string') throw new SessionError('INVALID_REQUEST', 'recoveryCode must be a string.');
        const name = req.teamName.trim();
        // The joined name exactly, else in any case or as the host renamed it (as join).
        const found = room.teams.find(t => t.name === name)
          ?? room.teams.find(t => sameTeamName(t.name, name) || (t.displayName !== undefined && sameTeamName(t.displayName, name)));
        if (!found) throw new SessionError('TEAM_NOT_FOUND', `${name} is not a team in this room.`);
        team = found;

        // Keyed by the team's handle, so every spelling counts against one limit.
        const key = attemptKeyFor(room.code, found.name);
        if (isReclaimBlocked(key)) {
          throw new SessionError('TOO_MANY_ATTEMPTS', 'Too many wrong recovery codes. Try again later.');
        }

        const presented = normalizeRecoveryCode(req.recoveryCode);
        if (team.recoveryHash === undefined || team.recoveryHash !== presented) {
          recordAttemptFailure(key);
          throw new SessionError('BAD_RECOVERY_CODE', 'That recovery code is not correct for this team.');
        }
      }

      assertTokenFree(room, req.token);
      team.token = req.token;
      // ⚠ ONLY ON THE HANDOFF PATH — the recoveryCode path never touches the
      // team's existing code.
      if (reissuedRecoveryCode) team.recoveryHash = normalizeRecoveryCode(reissuedRecoveryCode);
      saveRoom(room);
      if (handoffKey) storage().removeItem(handoffKey);
      else storage().removeItem(attemptKeyFor(room.code, team.name));
      return {
        teamToken: req.token, teamName: team.name, lines: [...team.lines], pin: team.pin,
        ...(reissuedRecoveryCode ? { recoveryCode: reissuedRecoveryCode } : {}),
        role: 'player' as const, rejoined: true, room: roomView(room, 'player', team.name),
      };
    }, true); // exclusive — it mutates the room, same as join/submit/advance
  }

  createHandoff(req: CreateHandoffRequest): Promise<CreateHandoffResponse> {
    return this.call(() => {
      const room = loadRoom(req.code);
      // Authority first, as everywhere else here: a non-host must not learn
      // anything about the room from the shape of the refusal. Same check
      // setEventHidden already makes.
      const { role } = callerOf(room, req.token);
      if (role !== 'host') {
        throw new SessionError('NOT_HOST', 'Only the host may hand off a team.');
      }
      if (typeof req.teamName !== 'string') throw new SessionError('INVALID_REQUEST', 'teamName must be a string.');
      const name = req.teamName.trim();
      const team = room.teams.find(t => t.name === name);
      if (!team) throw new SessionError('TEAM_NOT_FOUND', `${name} is not a team in this room.`);

      const handoffToken = newSessionToken();
      const expiresAtMs = Date.now() + HANDOFF_WINDOW_MS;
      storage().setItem(
        handoffKeyFor(room.code, handoffToken),
        JSON.stringify({ teamName: team.name, expiresAtMs } satisfies HandoffRecord),
      );
      return { handoffToken, expiresAtSec: Math.floor(expiresAtMs / 1000) };
    }, true); // exclusive — reads then writes the room's secret-adjacent index
  }

  /**
   * ⚠ A HOST ACTION, NOT A TEAM ONE — see contract.ts's UndoLockRequest.
   * Leaves decisionsByYear untouched, same reasoning as server/rooms.ts's
   * own undoLock: the team's form reopens on what it submitted, not a reset.
   */
  undoLock(req: UndoLockRequest): Promise<UndoLockResponse> {
    return this.call(() => {
      const room = loadRoom(req.code);
      const { role } = callerOf(room, req.token);
      if (role !== 'host') {
        throw new SessionError('NOT_HOST', 'Only the host may undo a lock.');
      }
      if (typeof req.teamName !== 'string') throw new SessionError('INVALID_REQUEST', 'teamName must be a string.');
      const name = req.teamName.trim();
      const team = room.teams.find(t => t.name === name);
      if (!team) throw new SessionError('TEAM_NOT_FOUND', `${name} is not a team in this room.`);
      if (req.yearNumber !== room.currentYear) {
        throw new SessionError(
          'WRONG_YEAR',
          `The room is on year ${room.currentYear}; that lock is for year ${req.yearNumber}.`,
        );
      }
      if (team.lockedYear !== room.currentYear) {
        throw new SessionError('INVALID_REQUEST', 'This year is not locked, so there is nothing to undo.');
      }
      team.lockedYear = null;
      if (team.lockedYears) team.lockedYears[String(req.yearNumber)] = false;
      saveRoom(room);
      return { room: roomView(room) };
    }, true);
  }

  submit(req: SubmitRequest): Promise<SubmitResponse> {
    return this.call(() => {
      const room = loadRoom(req.code);
      const { role, team } = callerOf(room, req.token);
      if (role !== 'player' || !team) {
        throw new SessionError('BAD_TOKEN', 'Only a team player may submit.');
      }
      if (req.decisions === undefined && req.result === undefined) {
        throw new SessionError('INVALID_REQUEST', 'Nothing to submit.');
      }

      if (req.decisions !== undefined) {
        // Decisions are for the room's current year or they are stale — a tab
        // that sat on a screen while the host advanced must not overwrite the
        // new year with the old one's choices.
        if (req.yearNumber !== room.currentYear) {
          throw new SessionError(
            'WRONG_YEAR',
            `The room is on year ${room.currentYear}; those decisions are for year ${req.yearNumber}.`,
          );
        }
        // ⚠ REAL LOCKING (pr/market-competition). A team locked for the year may
        // not send a different set; the host unlocks it first (undoLock). The
        // SAME set again is a retry of a lost response and succeeds unchanged.
        const y = String(req.yearNumber);
        const lockedNow = team.lockedYears ? team.lockedYears[y] === true : team.lockedYear === req.yearNumber;
        const market = marketLevelOf(room.market) !== 'off'
          ? validMarketLockInput(req.market, room.lines ?? LINE_ORDER) : undefined;
        if (market === null) {
          throw new SessionError('INVALID_REQUEST', 'A lock in a room with market competition needs its rates and book.');
        }
        if (lockedNow) {
          const same = JSON.stringify(team.decisionsByYear[y]) === JSON.stringify(req.decisions)
            && JSON.stringify(team.marketInputByYear?.[y]) === JSON.stringify(market);
          if (!same) {
            throw new SessionError('ALREADY_LOCKED', `${team.name} has already locked year ${req.yearNumber}; the host must unlock it first.`);
          }
        }
        // ⚠ RECORDED AGAINST ITS YEAR, NOT INTO A SLOT. Re-submitting the same
        // year overwrites that year and leaves every other year alone, which is
        // what makes a reload able to replay what was actually played.
        team.decisionsByYear[String(req.yearNumber)] = req.decisions;
        if (market) {
          if (!team.marketInputByYear) team.marketInputByYear = {};
          team.marketInputByYear[y] = market;
        }
        team.lockedYear = req.yearNumber;
        if (!team.lockedYears) team.lockedYears = {};
        team.lockedYears[String(req.yearNumber)] = true;
        // ⚠ THE DRAFT DIES WITH THE LOCK. A locked year always wins over its
        // draft (contract.ts's CallerView.draft) — deleting it here, in the
        // same saveRoom this whole method already ends with, is what makes
        // that true rather than merely usually true.
        delete team.draft;
      }

      if (req.result !== undefined) {
        // ⚠ A RESULT IS FOR A YEAR ALREADY PROCESSED, so it legitimately arrives
        // for a year BEHIND the room's current one: the host advances, the
        // clients then compute, and they post what they computed. Only a result
        // from the FUTURE is incoherent.
        if (req.yearNumber > room.currentYear) {
          throw new SessionError(
            'WRONG_YEAR',
            `Cannot post a result for year ${req.yearNumber}; the room is on year ${room.currentYear}.`,
          );
        }
        // ⚠ YEAR 0 IS ALLOWED AND IS THE OPENING POSITION; BELOW IT IS NOT. The
        // pre-game's earlier years built that position and are not part of the
        // session — a room that accepted them would be holding scaffolding it
        // has no screen for.
        if (req.yearNumber < 0) {
          throw new SessionError(
            'WRONG_YEAR',
            `Year ${req.yearNumber} is before the opening position; results start at year 0.`,
          );
        }
        // ⚠ RECORDED AGAINST ITS YEAR. A re-post of the same year (which a
        // reloaded tab does) replaces that year and leaves every other alone.
        team.resultsByYear[String(req.yearNumber)] = req.result;
        storeSharesIfComplete(room, req.yearNumber);
        // THE NEXT ROUND'S START (SubmitRequest.market with a result, no lock), in
        // a room with the reset and the market on: kept for the round it opens —
        // only while that round is the room's current one — and used if the team
        // does not lock it.
        if (req.decisions === undefined && req.market !== undefined && room.decisionReset
          && marketLevelOf(room.market) !== 'off' && req.yearNumber + 1 === room.currentYear) {
          const start = validMarketLockInput(req.market, room.lines ?? LINE_ORDER);
          if (!start) throw new SessionError('INVALID_REQUEST', 'A round-start market input needs its rates and book.');
          team.roundStartMarketByYear = { ...(team.roundStartMarketByYear ?? {}), [String(room.currentYear)]: start };
        }
      }

      saveRoom(room);
      return { room: roomView(room, role, team.name), you: callerView(role, team, room) };
    }, true);
  }

  /**
   * ⚠ DEVICE SWITCHING'S THIRD FEATURE — DRAFT SAVING. NOT submit: this never
   * locks a year and is not a second way to edit one already locked — see
   * SaveDraftRequest. Mirrors server/rooms.ts's saveDraft rule for rule: the
   * same WRONG_YEAR/INVALID_REQUEST guards, checked against this room rather
   * than conditioned, since there is nothing here for a condition to race
   * against (navigator.locks already makes this whole call exclusive).
   */
  saveDraft(req: SaveDraftRequest): Promise<SaveDraftResponse> {
    return this.call(() => {
      const room = loadRoom(req.code);
      const { role, team } = callerOf(room, req.token);
      if (role !== 'player' || !team) {
        throw new SessionError('BAD_TOKEN', 'Only a team player may save a draft.');
      }
      if (req.yearNumber !== room.currentYear) {
        throw new SessionError(
          'WRONG_YEAR',
          `The room is on year ${room.currentYear}; that draft is for year ${req.yearNumber}.`,
        );
      }
      if (team.lockedYear === room.currentYear) {
        throw new SessionError('INVALID_REQUEST', 'This year is already locked in — a draft cannot replace it.');
      }
      const savedAt = Date.now();
      team.draft = { yearNumber: req.yearNumber, decisions: req.decisions, savedAt };
      saveRoom(room);
      return { savedAt };
    }, true);
  }

  /**
   * ⚠ A COMPARE-AND-SWAP ON THE ROOM'S CURRENT YEAR, AND THE ORDER OF THE FOUR
   * CASES BELOW IS LOAD-BEARING.
   *
   * `advance` increments, so a retried request — which is what a client sends
   * when a response is lost — used to SKIP A YEAR, and every team then reported
   * against a year nobody played. The two requests are byte-identical from the
   * server's side; `expectedYear` is what makes them distinguishable.
   *
   * ⚠ WRITTEN SO THE LAMBDA INHERITS IT. On DynamoDB this is one conditional
   * update on the HEADER item and only there: condition `currentYear = the
   * expected year`, still inside the year count, host token matches. On a
   * failed condition the handler reads the header back and distinguishes
   * exactly the four cases below. Here the lock makes the read-modify-write
   * atomic so the "readback" is just the record in hand — but the CASES are the
   * contract, and they are written out rather than collapsed so the hosted
   * implementation has something to match.
   *
   *   1. token mismatch            NOT_HOST   (BAD_TOKEN if it is nobody's)
   *   2. already at expected + 1   A RETRY — success, no write
   *   3. past the year count       GAME_COMPLETE
   *   4. anything else             WRONG_YEAR
   *
   * ⚠ CASE 2 PRECEDES CASE 3, AND SWAPPING THEM BREAKS THE LAST ADVANCE OF
   * EVERY GAME. Take yearCount 3 with the room on 4: a retry carrying
   * expectedYear 3 is a retry of the advance that COMPLETED the game and must
   * return success, while a fresh call carrying expectedYear 4 is a genuine
   * attempt to advance past the end and must be GAME_COMPLETE. Both see
   * `currentYear > yearCount`; only the expectation tells them apart.
   *
   * ⚠ AND A RETRY SUCCEEDS RATHER THAN FAILING POLITELY. Returning an error
   * saying "it already happened" would report a failure for an operation that
   * worked, to a host who can do nothing about it. `advanced` says which path
   * ran, so a caller that cares can tell.
   *
   * ⚠ THE WINDOW IS ONE YEAR WIDE, WHICH IS A REAL LIMIT AND NOT A BUG. A host
   * on a stale screen whose room has moved on by exactly one gets a success and
   * no second advance — indistinguishable from a retry, by construction, and
   * the safe failure of the two. Two or more years stale is WRONG_YEAR.
   */
  // ---------------------------------------------------------------- lobby
  // ⚠ NO PARAMETER, WHICH SATISFIES THE INTERFACE. ListEventsRequest is an
  // empty object — the lobby takes no filter — so naming an argument only to
  // ignore it is a lint error with nothing to say.
  listEvents(): Promise<ListEventsResponse> {
    return this.call(() => {
      const store = storage();
      const index = loadLobbyIndex(store);
      const events: LobbyEvent[] = [];
      let pruned = false;

      for (const entry of Object.values(index)) {
        // ⚠ THE ROOM IS THE AUTHORITY, NOT THE ROW. The index is derived data
        // and can be stale in either direction; a row is only ever a pointer.
        // Reading the room back is what the hosted side does with a BatchGet
        // and what keeps a stale status from being served.
        const raw = store.getItem(KEY_PREFIX + entry.code);
        if (raw === null) {
          // SKIP AN EXPIRED ROOM, AND FORGET IT. Locally a room expires by
          // being cleared; on the table it expires by TTL. Either way the row
          // outlives it, and a lobby that listed events nobody can open would
          // be worse than one that listed none.
          delete index[entry.code];
          pruned = true;
          continue;
        }
        let room: RoomRecord;
        try { room = JSON.parse(raw) as RoomRecord; } catch { continue; }

        if (room.hidden) continue;
        const status = eventStatusOf(room.currentYear, room.yearCount);
        // FINISHED EVENTS DROP OFF. The room keeps running for the teams in it
        // — they read their results by code until it expires — it simply stops
        // being something to walk up to.
        if (status === 'FINISHED') continue;

        events.push({
          code: room.code,
          eventName: room.eventName,
          status,
          teams: room.teams.filter(t => t.joined).length,
          currentYear: room.currentYear,
          yearCount: room.yearCount,
        });
      }
      if (pruned) store.setItem(LOBBY_KEY, JSON.stringify(index));

      // OPEN first — the rows a player can act on — then IN_PROGRESS; each
      // newest first, so a workshop opened minutes ago is at the top.
      const rank = (e: LobbyEvent) => (e.status === 'OPEN' ? 0 : 1);
      events.sort((a, b) => rank(a) - rank(b)
        || (index[b.code]?.updatedAt ?? 0) - (index[a.code]?.updatedAt ?? 0));
      return { events };
    }, true);
  }

  setEventHidden(req: SetEventHiddenRequest): Promise<SetEventHiddenResponse> {
    return this.call(() => {
      const room = loadRoom(req.code);
      // Authority first, as everywhere else here: a non-host must not learn
      // anything about the room from the shape of the refusal.
      const { role } = callerOf(room, req.token);
      if (role !== 'host') {
        throw new SessionError('NOT_HOST', 'Only the host may hide an event.');
      }
      if (typeof req.hidden !== 'boolean') {
        throw new SessionError('INVALID_REQUEST', 'hidden must be true or false.');
      }
      // ⚠ IDEMPOTENT, AND SILENTLY SO. Hiding a hidden event is a no-op that
      // SUCCEEDS rather than an error: the caller asked for a state, the state
      // holds, and a toggle that threw on a double click would be a worse
      // contract than one that agrees.
      if ((room.hidden ?? false) === req.hidden) {
        return { room: roomView(room) };
      }
      room.hidden = req.hidden;
      saveRoom(room);
      // HIDE — the fourth moment. The row stays in the index carrying the flag
      // rather than being deleted, so unhiding is a flag flip and not a
      // rebuild, and `listEvents` filters on it.
      updateLobbyEntry(storage(), room.code, () => lobbyEntryFor(room));
      return { room: roomView(room) };
    }, true);
  }

  editGame(req: EditGameRequest): Promise<EditGameResponse> {
    return this.call(() => {
      const room = loadRoom(req.code);
      const { role } = callerOf(room, req.token);
      if (role !== 'host') throw new SessionError('NOT_HOST', 'Only the host may change the game.');
      if (room.currentYear > room.yearCount) throw new SessionError('GAME_COMPLETE', 'The game is over: no year is left to change.');
      if (!req.years || typeof req.years !== 'object') throw new SessionError('INVALID_REQUEST', 'years must be an object of year settings.');
      const lines = room.lines ?? LINE_ORDER;
      let out;
      try {
        out = applyGameEdit(
          { developmentLevels: room.developmentLevels ?? {}, developmentLevelsByYear: room.developmentLevelsByYear, shocks: room.shocks },
          req.years,
          { firstEditable: room.currentYear, yearCount: room.yearCount, lines, by: 'Host', now: Date.now() },
        );
      } catch (e) {
        if (e instanceof GameEditError) throw new SessionError('INVALID_REQUEST', e.message);
        throw e;
      }
      const lockedTeams = room.teams.filter(t => t.lockedYear === room.currentYear).map(t => t.name);
      if (out.edits.length > 0) {
        // The switch is pinned from the schedule AS IT STOOD before the first edit.
        if (room.shocksOn === undefined) room.shocksOn = room.shocks.length > 0;
        room.shocks = out.settings.shocks;
        if (out.settings.developmentLevelsByYear) room.developmentLevelsByYear = out.settings.developmentLevelsByYear;
        room.editHistory = [...(room.editHistory ?? []), ...out.edits];
        saveRoom(room);
      }
      return { room: roomView(room, 'host'), edits: out.edits, lockedTeams };
    }, true);
  }

  renameTeam(req: RenameTeamRequest): Promise<RenameTeamResponse> {
    return this.call(() => {
      const room = loadRoom(req.code);
      const { role } = callerOf(room, req.token);
      if (role !== 'host') throw new SessionError('NOT_HOST', 'Only the host may rename a team.');
      if (typeof req.teamName !== 'string' || typeof req.newName !== 'string') {
        throw new SessionError('INVALID_REQUEST', 'teamName and newName must be strings.');
      }
      const target = req.teamName.trim();
      const team = room.teams.find(t => t.name === target)
        ?? room.teams.find(t => sameTeamName(t.name, target) || (t.displayName !== undefined && sameTeamName(t.displayName, target)));
      if (!team) throw new SessionError('TEAM_NOT_FOUND', `${target} is not a team in this room.`);
      const newName = req.newName.trim();
      const problem = teamNameProblem(newName);
      if (problem) throw new SessionError('INVALID_REQUEST', problem);
      const shown = teamDisplayName(team);
      if (newName === shown) return { room: roomView(room, 'host') };
      if (teamNameTaken(room.teams, newName, team)) {
        throw new SessionError('TEAM_TAKEN', `A team called ${newName} is already in this room.`);
      }
      const edit: GameEdit = {
        at: Date.now(), by: 'Host', yearNumber: Math.min(room.currentYear, room.yearCount),
        kind: 'team-renamed', teamNumber: team.teamNumber ?? 0, fromName: shown, toName: newName,
      };
      // Back to the joined name clears the rename rather than storing it twice.
      if (newName === team.name) delete team.displayName; else team.displayName = newName;
      room.editHistory = [...(room.editHistory ?? []), edit];
      saveRoom(room);
      return { room: roomView(room, 'host'), edit };
    }, true);
  }

  removeTeam(req: RemoveTeamRequest): Promise<RemoveTeamResponse> {
    return this.call(() => {
      const room = loadRoom(req.code);
      const { role } = callerOf(room, req.token);
      if (role !== 'host') throw new SessionError('NOT_HOST', 'Only the host may remove a team.');
      if (typeof req.teamName !== 'string' || !Number.isInteger(req.teamNumber)) {
        throw new SessionError('INVALID_REQUEST', 'teamName must be a string and teamNumber a whole number.');
      }
      // ⚠ BEFORE THE FIRST ADVANCE ONLY — the same boundary as a new team's join
      // (mayCreateTeam). This call is exclusive, so an advance cannot land between
      // this check and the save below.
      if (!mayCreateTeam(eventStatusOf(room.currentYear, room.yearCount))) {
        throw new SessionError('EVENT_IN_PROGRESS', 'The game has started; teams can no longer be removed.');
      }
      const name = req.teamName.trim();
      // ⚠ NAME AND NUMBER BOTH: a retry after the name was reused finds no team.
      const team = room.teams.find(t => t.name === name && t.teamNumber === req.teamNumber);
      if (!team) throw new SessionError('TEAM_NOT_FOUND', `${name} is not a team in this room.`);
      const edit: GameEdit = {
        at: Date.now(), by: 'Host', yearNumber: Math.min(room.currentYear, room.yearCount),
        kind: 'team-removed', teamNumber: team.teamNumber ?? 0, fromName: teamDisplayName(team),
      };
      const viewers = room.viewers.filter(v => v.teamName === team.name);
      room.removedTokens = [
        ...(room.removedTokens ?? []),
        ...(team.token !== null ? [team.token] : []),
        ...viewers.map(v => v.token),
      ];
      room.teams = room.teams.filter(t => t !== team);
      room.viewers = room.viewers.filter(v => v.teamName !== team.name);
      // Its PIN, its reclaim attempt counter and its hand-off links — all keyed by
      // the NAME here, so a team joining under the freed name must not inherit them.
      const store = storage();
      if (team.pin) store.removeItem(PIN_PREFIX + team.pin);
      store.removeItem(attemptKeyFor(room.code, team.name));
      const handoffs: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k?.startsWith(`${HANDOFF_PREFIX}${room.code}.`)) {
          try {
            if ((JSON.parse(store.getItem(k) ?? '') as HandoffRecord).teamName === team.name) handoffs.push(k);
          } catch { /* not a hand-off record */ }
        }
      }
      for (const k of handoffs) store.removeItem(k);
      // THE OPENING SHARES, without the team: year 0's set is never replaced by a
      // smaller one when posts arrive, so the removal rewrites it itself.
      recomputeOpeningShares(room);
      room.editHistory = [...(room.editHistory ?? []), edit];
      saveRoom(room);
      updateLobbyEntry(store, room.code, () => lobbyEntryFor(room));
      return { room: roomView(room, 'host'), edit };
    }, true);
  }

  advance(req: AdvanceRequest): Promise<AdvanceResponse> {
    return this.call(() => {
      const room = loadRoom(req.code);
      if (!Number.isInteger(req.expectedYear)) {
        throw new SessionError('INVALID_REQUEST', 'advance needs the year the caller expects the room to be on.');
      }
      // 1. Authority first: a non-host must not learn the room's year from the
      //    shape of the refusal.
      const { role } = callerOf(room, req.token);
      if (role !== 'host') {
        throw new SessionError('NOT_HOST', 'Only the host may advance the year.');
      }
      // 2. The retry. No write, and success.
      if (room.currentYear === req.expectedYear + 1) {
        return { room: roomView(room, 'host'), currentYear: room.currentYear, advanced: false };
      }
      // 3. Past the end.
      if (room.currentYear > room.yearCount) {
        throw new SessionError('GAME_COMPLETE', 'The game is already complete.');
      }
      // 4. A stale or invented expectation.
      if (room.currentYear !== req.expectedYear) {
        throw new SessionError(
          'WRONG_YEAR',
          `The room is on year ${room.currentYear}; that request expected year ${req.expectedYear}.`,
        );
      }

      // ⚠ A TEAM UNLOCKED AND NOT RE-LOCKED DID NOT LOCK THE YEAR (real locking).
      // undoLock keeps the set it had sent so its form reopens on it; if the team
      // never locks it again, it never counted — drop it, so the replay
      // (decisionsForYear) and the market both treat the year as not locked: the
      // round's start (the reset), or in a room from before the reset, the last
      // lock.
      const y = String(room.currentYear);
      for (const t of room.teams) {
        if (t.lockedYears?.[y] === false) {
          delete t.decisionsByYear[y];
          if (t.marketInputByYear) delete t.marketInputByYear[y];
        }
      }
      // MARKET COMPETITION: the year's market step, stored once, with the advance.
      const level = marketLevelOf(room.market);
      if (level !== 'off') {
        const stored = marketYearForAdvance({
          code: room.code, seed: room.seed, level, version: marketVersionOf(room.marketVersion),
          scale: marketScaleOf(room.marketScale),
          model: storedMarketModelOf(room.marketModel),
          lines: room.lines ?? LINE_ORDER, year: room.currentYear,
          roster: room.teams.filter(t => t.joined).map(t => ({
            name: t.name, teamNumber: t.teamNumber ?? 0,
            latest: room.decisionReset ? marketInputForYear(t, room.currentYear) : latestMarketInput(t, room.currentYear),
          })),
          previous: room.marketByYear?.[String(room.currentYear - 1)],
          // THE ASSESSMENT RULES (RoomView.assessmentRules): each team's limits off
          // its own posted year before; a room without them steps as before.
          ...(room.assessmentRules === 2 ? {
            assessments: assessmentLimitsForAdvance(
              Object.fromEntries(room.teams.filter(t => t.joined).map(t => [t.name, t.resultsByYear[String(room.currentYear - 1)]])),
              room.lines ?? LINE_ORDER, room.currentYear, room.yearCount),
          } : {}),
        });
        room.marketByYear = { ...(room.marketByYear ?? {}), [y]: stored };
      }
      room.currentYear += 1;
      saveRoom(room);
      // START and FINISH, the second and third of the four moments. Both are
      // this one line because both are an advance: the first takes the event
      // OPEN -> IN_PROGRESS, the last IN_PROGRESS -> FINISHED. Writing the
      // entry on EVERY advance rather than only on those two keeps the row's
      // currentYear honest for the lobby, and costs one small write a year.
      updateLobbyEntry(storage(), room.code, () => lobbyEntryFor(room));
      return { room: roomView(room, 'host'), currentYear: room.currentYear, advanced: true };
    }, true);
  }

  read(req: ReadRequest): Promise<ReadResponse> {
    return this.call(() => {
      const room = loadRoom(req.code);
      // An older room numbered on this load is saved with its numbers, so they
      // never change after. ⚠ NO rev BUMP: the view is the same either way.
      if (numberedOnLoad.has(room)) storage().setItem(KEY_PREFIX + room.code, JSON.stringify(room));
      const { role, team } = callerOf(room, req.token);
      return { room: roomView(room, role, team?.name), you: callerView(role, team, room) };
    });
  }
}
