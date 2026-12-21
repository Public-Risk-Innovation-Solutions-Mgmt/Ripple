// ============================================================================
// THE DYNAMODB IMPLEMENTATION of SessionTransport — the third one, and the one
// that runs in the Lambda.
//
// ⚠ localTransport.ts IS THE REFERENCE FOR EVERY RULE; keys.ts IS THE
// REFERENCE FOR EVERY KEY AND EVERY CONDITION. This file must behave exactly like
// LocalSessionTransport against DynamoDB instead of localStorage, and
// scripts/tools/session-contract-check.ts --dynamo is the proof: the same
// assertions, unmodified, in-process here and over HTTP through handler.ts.
//
// ============================================================================
// ⚠ THERE IS NO LOCK HERE, AND EVERYTHING THE LOCK WAS DOING HAS TO BE DONE BY
// A CONDITION INSTEAD.
//
// localTransport runs every mutation inside navigator.locks, so its
// read-check-write is atomic for free. Concurrent Lambda invocations are
// genuinely parallel processes, so every check that a later write depends on
// must be re-asserted by that write's ConditionExpression — or it is a
// check of a state that may already be gone. keys.ts's condition table covers
// most of it. Ported rule-for-rule it does NOT cover four things the lock was
// also holding up, each found by asking "what would two of these at once do?":
//
//   1. THE TOKEN-COLLISION GUARD. localTransport refuses a client-supplied
//      token already owned by the host, a team or a viewer (assertTokenFree).
//      That is a read of three places followed by a write, and the roster's
//      tokenHash cannot be conditioned on — DynamoDB cannot express "no map
//      entry has this value". Two joins presenting one token for two different
//      names would both pass the read and both write: two seats, one token.
//      Fixed by a TOKEN#<hash> claim item per player token (keys.ts tokenSk),
//      put with attribute_not_exists in the same transaction as the team, with
//      a ConditionCheck that VIEW#<hash> is absent; a viewer's put of
//      VIEW#<hash> carries the mirror ConditionCheck on TOKEN#<hash>. The host
//      token is fixed at creation, so checking it against the header is not a
//      race.
//
//   2. A FAILED CONDITION IS NOT AUTOMATICALLY THE ERROR IT GUARDS. Under the
//      lock, a retried join (same token, lost response) always saw the team its
//      first attempt made, and landed on the rejoin path. Without it, the retry
//      can read the header BEFORE the first attempt's transaction lands, decide
//      "new team", and then fail the NAME# condition. Mapping that straight to
//      TEAM_TAKEN — which is what keys.ts's table says — answers TEAM_TAKEN to
//      the player who just made the team, the exact failure client-minted tokens
//      exist to prevent. So a failed join condition RE-READS and decides again,
//      the same shape as advance's readback: the second read sees the team, the
//      token matches, and it is a rejoin.
//
//   3. createRoom's INDEX PUT WAS UNCONDITIONAL. keys.ts says Put ROOM, then Put
//      CREATE#<hash> — under the lock, the GetItem CREATE# that precedes them
//      was enough. Two concurrent creates with the same host token (a retry
//      sent while the first was still in flight) both miss the index, both make
//      a room, and the second index put silently replaces the first: two rooms,
//      two codes handed back for one request, one of them orphaned. Fixed by
//      conditioning the index put on attribute_not_exists; the loser returns the
//      winner's room with reused: true and deletes its own unreachable header.
//
//   4. THE RESPONSE WAS A SNAPSHOT. Under the lock, the roomView a mutation
//      returns is exactly the state its write produced. Here it is a follow-up
//      read (a transaction cannot return values), and it is read HEADER FIRST,
//      ITEMS SECOND, never in parallel. A header read at rev r followed by a
//      query can only see items at r or newer — the caller stores r and its
//      next poll refetches. The reverse order can pair items at r with a header
//      at r+1, and the caller would store r+1 as its ETag while missing the item
//      that made it r+1: the lost update in keys.ts's fourth form. Every view in
//      this file is built by `viewFor`, which reads in that order.
//
// And one the conditions DO cover but that a port can still get wrong: advance's
// four-case readback. See advance().
//
// ============================================================================
// ⚠ WHAT IS MEASURED, AND WHAT NOTHING MEASURES. Each protection in this file
// was deleted in turn and the instruments re-run. The 144 contract assertions
// caught TWO of sixteen deletions (decisions handed to the host; the handler
// dropping the error code). scripts/tools/session-race-probe.ts caught ten
// more, each by a probe named for it. FOUR SURVIVE BOTH, and stay unmeasured
// until someone builds the instrument:
//
//   1. THE TransactionConflict RETRY in transact(). DynamoDB Local raised ZERO
//      conflicts for twenty simultaneous transactions on one header item (probe
//      F reports the count), so it evidently serialises them, and the retry
//      loop has never executed. Deleting it changes no result. On real DynamoDB
//      this is the burst after every advance, keys.ts HARD 1. Twenty-five to
//      forty-five teams is the planned event, and nothing here has seen the
//      sustained case. Only a load test against a real table measures it.
//   2. THE ANY-ITEM CHECK ON A NEW ROOM CODE in createRoom. Codes are random and
//      not injectable, so no test can make one collide with an expired room's
//      leftover items. Deleting the check changes no result.
//   3. THE LOSER'S ORPHAN DELETE in createRoom's same-token race. Probe C proves
//      both callers get one code; nothing checks the losing header is gone. If
//      the delete fails, the cost is one unreachable item until TTL.
//   4. EXHAUSTING MAX_ATTEMPTS. Every probe settles on the second pass; nothing
//      sustains contention on one name or token long enough to reach the
//      fallback errors.
//
// And what DynamoDB Local is not. It never runs TTL, so expiry is tested only
// through the stamp (probe G). It does not enforce IAM or throttle. The 144 run
// over HTTP through a shim that builds the API Gateway v2 event; a real
// gateway's event (stage prefix, base64 body) is handled in handler.ts but has
// only been seen through that shim.
//
// HOW THE PROBES GET THEIR CONCURRENCY, so nobody over-reads them. Most are
// SEQUENTIAL CALLS ARRANGED INTO A RACE'S EXACT INTERLEAVING. The request under
// test is held between its header read and its write, and the competing request
// runs to completion inside that gap. That is deterministic, so a passing run
// means the window was hit every time, not that it was missed. It covers only
// the "one request wholly inside another's window" shape. When two transactions
// overlap at DynamoDB itself, the outcome is a conflict, which Local does not
// produce (see 1). Four probes (A∥, B∥, C, F) fire genuinely parallel requests
// from one process. A∥ and B∥ do catch their deletions, but only by hitting
// the window by chance, so they are corroboration, not proof.
// ============================================================================

import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
  type CancellationReason,
} from '@aws-sdk/client-dynamodb';
import {
  BatchGetCommand, DeleteCommand, GetCommand, PutCommand, QueryCommand,
  TransactWriteCommand, UpdateCommand,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import type {
  AdvanceRequest, AdvanceResponse,
  CallerRole,
  CreateHandoffRequest, CreateHandoffResponse,
  CreateRoomRequest, CreateRoomResponse,
  JoinRequest, JoinResponse,
  JsonValue,
  ListEventsResponse, LobbyEvent,
  PriorDevelopment, DevelopmentLevels,
  ReadRequest, ReadResponse,
  ReclaimTeamRequest, ReclaimTeamResponse,
  SaveDraftRequest, SaveDraftResponse,
  SetEventHiddenRequest, SetEventHiddenResponse,
  EditGameRequest, EditGameResponse,
  RenameTeamRequest, RenameTeamResponse, RemoveTeamRequest, RemoveTeamResponse, GameEdit,
  SessionTransport,
  SubmitRequest, SubmitResponse,
  TeamYearSummary,
  UndoLockRequest, UndoLockResponse,
  MarketLockInput, StoredMarketYear,
} from '../contract';
import {
  SessionError, isDevelopmentLevel, SESSION_TOKEN_PATTERN, isRoomSeed, newSessionToken,
  normalizeRecoveryCode, eventStatusOf, mayCreateTeam,
  teamNameProblem, teamNameTaken, sameTeamName, teamDisplayName,
} from '../contract';
import { Faults } from '../faults';
import { mayStoreShares, roomSharesFor, shownShares } from '../marketShares';
import type { CoverageLine } from '../../types/simulation';
import { applyGameEdit, GameEditError, startingEdits, startingLevelsByYear } from '../../utils/gameEdits';
import {
  MARKET_NEW_SCALE_CURRENT, assessmentLimitsForAdvance, marketLevelOf, marketScaleOf, marketVersionOf, marketYearForAdvance, requestedMarketLevel, requestedMarketModel, requestedMarketVersion, storedMarketModelOf, validMarketLockInput,
} from '../market';
import {
  CREATE_SK, LOBBY_PK, LOBBY_SK, PIN_SK, RESULT_PREFIX, ROOM_HEADER_SK,
  attemptSk, createPk, decisionPrefix, decisionSk, draftSk, handoffSk, lobbyEventPath, nameSk, pinPk,
  resultPrefix, resultSk, roomPk, tokenSk, viewerSk,
  MARKET_YEAR_PREFIX, marketTeamPrefix, marketTeamSk, marketYearSk,
} from './keys';
import { standingsYear } from '../standings';
import {
  dynamoFromEnv, hashesMatch, hashToken, newRecoveryCode, newRoomCode, newTeamId, newViewerPin,
  type Dynamo, type DynamoConfig,
} from './dynamo';
import {
  buildCallerView, buildRoomView, orderedRoster, rosterNumbers, type Fetched, type RoomHeader, type RosterEntry, type YearItem,
} from './views';

const LINE_ORDER: CoverageLine[] = ['WC', 'GL', 'Property'];

/**
 * The most years a room may have. padYear refuses 1000, and the room's
 * currentYear reaches yearCount + 1 when it completes; a result is never posted
 * past yearCount, so 998 keeps every key a write can build inside three digits.
 * localTransport has no ceiling because it has no key to overflow.
 */
const MAX_YEAR_COUNT = 998;

/** How many times a mutation re-reads and re-decides after losing a race. */
const MAX_ATTEMPTS = 5;

/** A token hash of a team the host removed is answered TEAM_REMOVED — see the contract's RemoveTeamRequest. */
function assertNotRemoved(header: RoomHeader, tokenHash: string): void {
  if (header.removedTokenHashes?.includes(tokenHash)) {
    throw new SessionError('TEAM_REMOVED', 'This team was removed by the host.');
  }
}

/** A transaction's item limit (DynamoDB TransactWriteItems). */
const TRANSACT_MAX = 100;

/** reclaimTeam's attempt limiter — keys.ts's attemptSk, a fixed window from
 *  the first failure, not a sliding one. */
const ATTEMPT_WINDOW_SEC = 15 * 60;
const MAX_RECLAIM_ATTEMPTS = 5;

/** A hand-off link's whole life, start to end — keys.ts's handoffSk. */
const HANDOFF_WINDOW_SEC = 10 * 60;

// A fixed, never-matching stand-in for a team with no recoveryHash (one made
// before this feature existed) — sha256 is 64 hex chars. Reclaiming such a
// team still runs the SAME compare-and-count path as any other wrong guess,
// rather than a branch that would both leak, by timing, whether a team has a
// recovery code at all, and dodge the rate limiter on exactly the path that
// invites probing for teams without one.
const PLACEHOLDER_RECOVERY_HASH = '0'.repeat(64);

/**
 * ⚠ HOW MANY TIMES A JOIN MAY LOSE THE RACE FOR A TEAM NUMBER, ON TOP OF
 * MAX_ATTEMPTS. A class joining at once all claim the room's one counter, and
 * each loser re-reads and tries the next number — so the last of N teams joining
 * together can lose N - 1 times. Counted apart from MAX_ATTEMPTS so a room of
 * twenty is not refused for having twenty people in it.
 */
const MAX_NUMBER_RACES = 60;

// sameLines is gone with LINES_LOCKED: a join carries no lines, so there are
// never two sets to compare.

function isString(v: unknown): v is string {
  return typeof v === 'string';
}

function requireString(v: unknown, what: string): string {
  if (!isString(v)) throw new SessionError('INVALID_REQUEST', `${what} must be a string.`);
  return v;
}

function requireInteger(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v)) {
    throw new SessionError('INVALID_REQUEST', `${what} must be a whole number.`);
  }
  return v;
}

function nowSec(ms: number): number {
  return Math.floor(ms / 1000);
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// ---------------------------------------------------------------- transactions

type TransactItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

/**
 * The outcome of a transaction: it committed, or a named item's condition
 * failed. A TransactionConflict — another transaction on the same item at the
 * same moment, which is keys.ts HARD 1 and expected in the burst after an
 * advance — is retried here with jitter rather than surfaced: it says nothing
 * about the request, only about timing.
 */
type TxOutcome = { ok: true } | { ok: false; failed: number[] };

// ---------------------------------------------------------------- transport

export interface DynamoTransportOptions extends DynamoConfig {
  /** An already-built client — the handler shares one across warm invocations. */
  dynamo?: Dynamo;
  /** Client-side latency, as the other two transports have. Zero by default. */
  latencyMs?: number;
}

export class DynamoSessionTransport implements SessionTransport {
  readonly faults: Faults;
  private readonly db: Dynamo;

  constructor(opts: DynamoTransportOptions = {}) {
    this.db = opts.dynamo ?? dynamoFromEnv(opts);
    this.faults = new Faults(opts.latencyMs ?? 0);
  }

  // ⚠ THE SAME INJECTABLE FAULT AS THE OTHER TWO, so the harness's failure block
  // runs here unweakened. And anything that is not a SessionError — the SDK
  // throwing, DynamoDB throttling past the SDK's own retries — leaves as a
  // RETRYABLE TRANSPORT_FAILURE, because it is the pipe and not the request.
  private async call<T>(work: () => Promise<T>): Promise<T> {
    const fault = this.faults.take();
    if (this.faults.latencyMs > 0) await sleep(this.faults.latencyMs);
    if (fault) throw new SessionError(fault.code, fault.message, true);
    try {
      return await work();
    } catch (e) {
      if (e instanceof SessionError) throw e;
      // A key builder refusing its input (a 1 KB team name, say) is the request.
      if (e instanceof RangeError) throw new SessionError('INVALID_REQUEST', e.message);
      throw new SessionError(
        'TRANSPORT_FAILURE',
        `The session store failed: ${e instanceof Error ? e.message : String(e)}`,
        true,
      );
    }
  }

  // ---- reads -----------------------------------------------------------

  /** A header past its expiry is gone, whether or not TTL has removed it yet. */
  private live(item: Record<string, unknown> | undefined, code: string): RoomHeader {
    const header = item as RoomHeader | undefined;
    if (!header || header.expiresAtSec <= nowSec(Date.now())) {
      throw new SessionError('ROOM_NOT_FOUND', `No room with code ${code}.`);
    }
    return header;
  }

  private async getHeader(code: string): Promise<RoomHeader> {
    const res = await this.db.doc.send(new GetCommand({
      TableName: this.db.table,
      Key: { pk: roomPk(code), sk: ROOM_HEADER_SK },
      ConsistentRead: true,
    }));
    return this.live(res.Item, code);
  }

  /**
   * The header and, when a token is presented, its VIEW# item — keys.ts READ
   * step 1, every role resolvable in one round trip.
   */
  private async getHeaderAndViewer(code: string, tokenHash: string | null) {
    if (!tokenHash) return { header: await this.getHeader(code), viewerTeamId: null };
    const header = roomPk(code);
    let keys: Array<Record<string, string>> = [
      { pk: header, sk: ROOM_HEADER_SK },
      { pk: header, sk: viewerSk(tokenHash) },
    ];
    const found: Record<string, unknown>[] = [];
    for (let i = 0; keys.length > 0; i++) {
      if (i > 0) await sleep(Math.min(200, 10 * 2 ** i));
      const res = await this.db.doc.send(new BatchGetCommand({
        RequestItems: { [this.db.table]: { Keys: keys, ConsistentRead: true } },
      }));
      found.push(...(res.Responses?.[this.db.table] ?? []));
      keys = (res.UnprocessedKeys?.[this.db.table]?.Keys ?? []) as Array<Record<string, string>>;
      if (i > 8 && keys.length > 0) throw new Error('BatchGetItem left keys unprocessed.');
    }
    const head = found.find(x => x.sk === ROOM_HEADER_SK);
    const view = found.find(x => x.sk !== ROOM_HEADER_SK) as { teamId?: string } | undefined;
    return { header: this.live(head, code), viewerTeamId: view?.teamId ?? null };
  }

  private async getViewerTeamId(code: string, tokenHash: string): Promise<string | null> {
    const res = await this.db.doc.send(new GetCommand({
      TableName: this.db.table,
      Key: { pk: roomPk(code), sk: viewerSk(tokenHash) },
      ConsistentRead: true,
    }));
    return (res.Item as { teamId?: string } | undefined)?.teamId ?? null;
  }

  /**
   * A viewer PIN resolved to the room+team it names, or null — never throws.
   * join() still re-reads the room header itself afterward (header first,
   * items second), so an expired room is caught there as ROOM_NOT_FOUND
   * whether or not this index item has been swept by TTL yet — see keys.ts.
   */
  private async resolvePin(pin: string): Promise<{ code: string; teamId: string } | null> {
    const res = await this.db.doc.send(new GetCommand({
      TableName: this.db.table,
      Key: { pk: pinPk(pin), sk: PIN_SK },
      ConsistentRead: true,
    }));
    const item = res.Item as { code?: string; teamId?: string } | undefined;
    if (!item?.code || !item.teamId) return null;
    return { code: item.code, teamId: item.teamId };
  }

  /** Items by key, strongly consistent, in chunks of 100 with BatchGetItem's retries; a missing key is absent. */
  private async getItems(all: Array<Record<string, string>>): Promise<Record<string, unknown>[]> {
    const found: Record<string, unknown>[] = [];
    for (let c = 0; c < all.length; c += 100) {
      let keys = all.slice(c, c + 100);
      for (let i = 0; keys.length > 0; i++) {
        if (i > 0) await sleep(Math.min(200, 10 * 2 ** i));
        const res = await this.db.doc.send(new BatchGetCommand({
          RequestItems: { [this.db.table]: { Keys: keys, ConsistentRead: true } },
        }));
        found.push(...(res.Responses?.[this.db.table] ?? []));
        keys = (res.UnprocessedKeys?.[this.db.table]?.Keys ?? []) as Array<Record<string, string>>;
        if (i > 8 && keys.length > 0) throw new Error('BatchGetItem left keys unprocessed.');
      }
    }
    return found;
  }

  private async queryPrefix(pk: string, prefix: string): Promise<YearItem[]> {
    const out: YearItem[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const res = await this.db.doc.send(new QueryCommand({
        TableName: this.db.table,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
        ExpressionAttributeValues: { ':pk': pk, ':p': prefix },
        ConsistentRead: true,
        ExclusiveStartKey: start,
      }));
      out.push(...((res.Items ?? []) as YearItem[]));
      start = res.LastEvaluatedKey;
    } while (start);
    return out;
  }

  /**
   * Resolve a token against a header — localTransport's callerOf.
   *
   * ⚠ AUTHORITY IS DECIDED HERE AND ONLY HERE, by hash. The viewer lookup is an
   * item read, so callers that already batched it pass the answer in; those
   * that did not get it fetched only when the token is neither host nor player.
   */
  private async resolve(
    header: RoomHeader,
    token: string | undefined,
    viewerTeamId?: string | null,
  ): Promise<{ role: CallerRole; teamId: string | null }> {
    if (token === undefined || token === null || token === '') return { role: 'anonymous', teamId: null };
    if (!isString(token)) throw new SessionError('INVALID_REQUEST', 'token must be a string.');
    const h = hashToken(token);
    if (h === header.hostTokenHash) return { role: 'host', teamId: null };
    assertNotRemoved(header, h);
    for (const [teamId, entry] of Object.entries(header.roster ?? {})) {
      if (entry.tokenHash === h) return { role: 'player', teamId };
    }
    const watched = viewerTeamId !== undefined ? viewerTeamId : await this.getViewerTeamId(header.code, h);
    // A VIEW# item whose team is not in the roster should not exist — removeTeam
    // deletes its team's VIEW# items with it, and their hashes are answered
    // TEAM_REMOVED above — and is treated as watching nothing, as callerOf does.
    if (watched) return { role: 'viewer', teamId: header.roster?.[watched] ? watched : null };
    throw new SessionError('BAD_TOKEN', 'That token does not belong to this room.');
  }

  /**
   * ⚠ THE ONLY PLACE A VIEW IS BUILT, AND THE QUERY IS CHOSEN BY ROLE.
   *
   *   host       every team's results     (begins_with R#)
   *   player     its own decisions        (begins_with D#<teamId>#)
   *              and every team's results (begins_with R#) — its own for its
   *              team row, every team's for the standings alone (the Market
   *              Survey tab: the host's table's figures, no decisions)
   *   viewer     as the player it watches
   *   anonymous  the header alone
   *
   * ⚠ THE HOST NEVER QUERIES D#. Privacy by code, not by key (keys.ts HARD 6).
   *
   * ⚠ A PLAYER NEEDS ITS OWN R# RANGE, which keys.ts's READ table omits. It
   * lists the player's query as D# alone with postedYears from the roster —
   * true for postedYears, but CallerView.lastResult is the payload of the
   * highest played year, and the harness asserts a player's own resultsByYear
   * off its submit response. So a player pays one more small Query.
   *
   * ⚠ THE HEADER MUST ALREADY HAVE BEEN READ when this runs — header first,
   * items second. See the file header, point 4.
   */
  private async viewFor(header: RoomHeader, role: CallerRole, teamId: string | null) {
    const pk = roomPk(header.code);
    const fetched: Fetched = { results: new Map(), decisions: new Map() };
    const resultItems: YearItem[] = [];
    const marketOn = marketLevelOf(header.market) !== 'off';
    if (role === 'host') {
      resultItems.push(...await this.queryPrefix(pk, RESULT_PREFIX));
      // MARKET COMPETITION: every year's whole step — the host's columns, chart and flags.
      if (marketOn) {
        fetched.marketYears = {};
        for (const item of await this.queryPrefix(pk, MARKET_YEAR_PREFIX)) {
          fetched.marketYears[String(item.year)] = JSON.parse(item.body) as StoredMarketYear;
        }
      }
    } else if ((role === 'player' || role === 'viewer') && teamId) {
      // MARKET COMPETITION: the team's own slice of each year's step, for its game to play and replay.
      if (marketOn) {
        fetched.marketTeam = {};
        for (const item of await this.queryPrefix(pk, marketTeamPrefix(teamId))) {
          fetched.marketTeam[String(item.year)] = JSON.parse(item.body);
        }
      }
      for (const item of await this.queryPrefix(pk, decisionPrefix(teamId))) {
        const held = fetched.decisions.get(item.teamId) ?? {};
        held[String(item.year)] = JSON.parse(item.body) as JsonValue;
        fetched.decisions.set(item.teamId, held);
      }
      resultItems.push(...await this.queryPrefix(pk, resultPrefix(teamId)));
      // ⚠ EVERY TEAM'S RESULTS FOR EVERY YEAR UP TO THE ONE THE STANDINGS
      // SHOW (the Market Survey tab; keys.ts READ, point 4). The table opens on
      // the latest known year — the year just played, currentYear - 1, as the
      // host's — and its year selector shows any year from 0 to it
      // (pr/market-survey-order), so the read is the host's own R# query: it
      // grows with the teams x the years. They reach the view only through
      // buildStandings, which keeps the host's table's figures and drops the
      // rest — decisions above all.
      const shown = standingsYear(header.currentYear);
      fetched.standings = new Map();
      if (shown !== null) {
        for (const item of await this.queryPrefix(pk, RESULT_PREFIX)) {
          if (item.year > shown) continue;
          const held = fetched.standings.get(item.teamId) ?? {};
          held[String(item.year)] = JSON.parse(item.body) as TeamYearSummary;
          fetched.standings.set(item.teamId, held);
        }
      }
    }
    // ⚠ PLAYER ONLY, NOT VIEWER — device switching's third feature. A viewer
    // has no form to restore a draft into; it always shows the team's last
    // locked set, never a live one. One GetItem by key, same as the handoff
    // lookup in reclaimTeam, not a Query — there is at most one draft, for the
    // room's current year.
    if (role === 'player' && teamId) {
      const res = await this.db.doc.send(new GetCommand({
        TableName: this.db.table, Key: { pk, sk: draftSk(teamId, header.currentYear) }, ConsistentRead: true,
      }));
      const item = res.Item as { body?: string; savedAt?: number } | undefined;
      if (item?.body !== undefined && item.savedAt !== undefined) {
        fetched.draft = { yearNumber: header.currentYear, decisions: JSON.parse(item.body) as JsonValue, savedAt: item.savedAt };
      }
    }
    for (const item of resultItems) {
      const held = fetched.results.get(item.teamId) ?? {};
      held[String(item.year)] = JSON.parse(item.body) as TeamYearSummary;
      fetched.results.set(item.teamId, held);
    }
    const entry = teamId ? header.roster?.[teamId] ?? null : null;
    return {
      room: buildRoomView(header, fetched, role),
      you: buildCallerView(role, teamId, entry, fetched, shownShares(header, header.marketSharesByYear)),
    };
  }

  /** A fresh header, then the view — what every mutation returns. */
  private async freshView(code: string, role: CallerRole, teamId: string | null) {
    return this.viewFor(await this.getHeader(code), role, teamId);
  }

  private async transact(items: TransactItem[]): Promise<TxOutcome> {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.db.doc.send(new TransactWriteCommand({ TransactItems: items }));
        return { ok: true };
      } catch (e) {
        if (!(e instanceof TransactionCanceledException)) throw e;
        const reasons: CancellationReason[] = e.CancellationReasons ?? [];
        const failed = reasons
          .map((r, i) => (r.Code === 'ConditionalCheckFailed' ? i : -1))
          .filter(i => i >= 0);
        if (failed.length > 0) return { ok: false, failed };
        const conflict = reasons.some(r => r.Code === 'TransactionConflict');
        if (!conflict || attempt >= 8) throw e;
        await sleep(Math.random() * Math.min(500, 20 * 2 ** attempt));
      }
    }
  }

  // ---- createRoom ------------------------------------------------------

  createRoom(req: CreateRoomRequest): Promise<CreateRoomResponse> {
    return this.call(async () => {
      if (!Number.isInteger(req.yearCount) || req.yearCount < 1) {
        throw new SessionError('INVALID_REQUEST', 'Year count must be a positive whole number.');
      }
      if (req.yearCount > MAX_YEAR_COUNT) {
        throw new SessionError('INVALID_REQUEST', `A game may run at most ${MAX_YEAR_COUNT} years.`);
      }
      // ⚠ NOT VALIDATED AGAINST A CEILING, ON PURPOSE — see the contract.
      if (!Number.isInteger(req.expectedTeams) || req.expectedTeams < 1) {
        throw new SessionError('INVALID_REQUEST', 'Expected teams must be a positive whole number.');
      }
      if (!isString(req.hostToken) || !SESSION_TOKEN_PATTERN.test(req.hostToken)) {
        throw new SessionError('INVALID_REQUEST', 'A room needs a valid host token.');
      }
      requireString(req.seed, 'seed');
      // The seed is the scenario: "1" to "20", or the named "21" and "22", and nothing else (ROOM_SEEDS).
      if (!isRoomSeed(req.seed)) {
        throw new SessionError('INVALID_REQUEST', 'The seed must be a scenario from 1 to 22 (1 to 20, or 21 Staff Retreat, 22 Test Seed).');
      }
      requireString(req.eventName, 'eventName');
      // Optional: a client older than this handler sends none (the event name stands in).
      if (req.poolName !== undefined) requireString(req.poolName, 'poolName');
      const poolName = req.poolName?.trim() ?? '';
      requireInteger(req.startingYear, 'startingYear');
      // ⚠ THE ONLY LINE-SET GATE IN THE SERVER NOW. It used to run per join;
      // the host picks once, so this is it.
      const reqLines = Array.isArray(req.lines) ? req.lines : [];
      if (reqLines.length === 0) {
        throw new SessionError('INVALID_REQUEST', 'A game must use at least one coverage line.');
      }
      const notALine = reqLines.filter(l => !LINE_ORDER.includes(l));
      if (notALine.length > 0) {
        throw new SessionError('INVALID_REQUEST', `${notALine.join(', ')} is not a coverage line.`);
      }
      const roomLines = LINE_ORDER.filter(l => reqLines.includes(l));
      // Entries for lines the room does not play are dropped, not refused.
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
      if (!Array.isArray(req.shocks)) throw new SessionError('INVALID_REQUEST', 'shocks must be a list.');
      const shocks = req.shocks.map(s => ({
        shockId: requireString(s?.shockId, 'shockId'),
        yearNumber: requireInteger(s?.yearNumber, 'a shock yearNumber'),
      }));

      const hostTokenHash = hashToken(req.hostToken);
      const indexKey = { pk: createPk(hostTokenHash), sk: CREATE_SK };

      // ⚠ THE RETRY PATH, AND IT RETURNS SUCCESS RATHER THAN AN ERROR.
      const reuse = async (): Promise<CreateRoomResponse | null> => {
        const seen = await this.db.doc.send(new GetCommand({
          TableName: this.db.table, Key: indexKey, ConsistentRead: true,
        }));
        const code = (seen.Item as { code?: string } | undefined)?.code;
        if (!code) return null;
        const view = await this.freshView(code, 'host', null);
        return { code, hostToken: req.hostToken, room: view.room, reused: true };
      };
      const existing = await reuse();
      if (existing) return existing;

      const now = Date.now();
      // Set ONCE, here. Every later write on this room copies it verbatim.
      const expiresAtSec = nowSec(now) + this.db.retentionSec;

      let code: string | null = null;
      for (let i = 0; i < 50 && code === null; i++) {
        const candidate = newRoomCode();
        // ⚠ ANY ITEM, NOT JUST A HEADER. attribute_not_exists below guards only
        // the header; a code whose expired room still has D#/R# items lingering
        // before TTL reaches them would otherwise inherit them (keys.ts).
        const occupied = await this.db.doc.send(new QueryCommand({
          TableName: this.db.table,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: { ':pk': roomPk(candidate) },
          ConsistentRead: true,
          Limit: 1,
        }));
        if ((occupied.Items ?? []).length > 0) continue;
        const header: RoomHeader = {
          pk: roomPk(candidate),
          sk: ROOM_HEADER_SK,
          code: candidate,
          seed: req.seed,
          eventName: req.eventName,
          ...(poolName ? { poolName } : {}),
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
          shocks,
          // ⚠ A ROOM OPENS EMPTY. Teams are created by JOINING.
          roster: {},
          nextTeamNumber: 1,
          createdAt: now,
          updatedAt: now,
          rev: 0,
          expiresAtSec,
          hostTokenHash,
        };
        try {
          await this.db.doc.send(new PutCommand({
            TableName: this.db.table,
            Item: header,
            ConditionExpression: 'attribute_not_exists(pk)',
          }));
          code = candidate;
        } catch (e) {
          if (!(e instanceof ConditionalCheckFailedException)) throw e;
        }
      }
      if (code === null) {
        throw new SessionError('TRANSPORT_FAILURE', 'Could not find a free room code.', true);
      }

      // ⚠ THE INDEX AFTER THE ROOM, NEVER BEFORE — and CONDITIONED, which keys.ts
      // does not say. See the file header, point 3.
      try {
        await this.db.doc.send(new PutCommand({
          TableName: this.db.table,
          Item: { ...indexKey, code, expiresAtSec },
          ConditionExpression: 'attribute_not_exists(pk)',
        }));
      } catch (e) {
        if (!(e instanceof ConditionalCheckFailedException)) throw e;
        // A concurrent create with this same token won. Its room is THE room;
        // ours was never handed to anyone and nothing can reach it, so it goes.
        await this.db.doc.send(new DeleteCommand({
          TableName: this.db.table, Key: { pk: roomPk(code), sk: ROOM_HEADER_SK },
        })).catch(() => undefined);   // TTL removes it if this fails
        const winner = await reuse();
        if (winner) return winner;
        throw new SessionError('TRANSPORT_FAILURE', 'The room index changed under this request.', true);
      }

      // CREATE — the first of the four moments the listing changes. AFTER the
      // room and its index, for the same reason they are ordered that way: a
      // failure between them leaves no row pointing at a room nobody made.
      await this.writeLobbyRow(await this.getHeader(code));
      const view = await this.freshView(code, 'host', null);
      return { code, hostToken: req.hostToken, room: view.room, reused: false };
    });
  }

  // ---- join ------------------------------------------------------------

  /**
   * localTransport's assertTokenFree, against the header and VIEW#. ⚠ THIS IS
   * THE READ HALF ONLY. It gives the right error on the common path; the
   * TOKEN#/VIEW# conditions in the transaction are what make it hold under
   * concurrency — see the file header, point 1.
   */
  private async assertTokenFree(header: RoomHeader, token: string): Promise<void> {
    if (!SESSION_TOKEN_PATTERN.test(token)) {
      throw new SessionError('INVALID_REQUEST', 'That token is not a valid session token.');
    }
    const h = hashToken(token);
    if (h === header.hostTokenHash
      || Object.values(header.roster ?? {}).some(t => t.tokenHash === h)
      || (await this.getViewerTeamId(header.code, h)) !== null) {
      throw new SessionError('BAD_TOKEN', 'That token is already in use in this room.');
    }
  }

  join(req: JoinRequest): Promise<JoinResponse> {
    return this.call(async () => {
      if (req.role !== 'player' && req.role !== 'viewer') {
        throw new SessionError('INVALID_REQUEST', "role must be 'player' or 'viewer'.");
      }
      if (req.token !== undefined) requireString(req.token, 'token');

      // ⚠ A PIN RESOLVES code AND teamName BOTH, BEFORE ANY OF THE RETRY LOGIC
      // BELOW. Viewer-only — see JoinRequest.pin — so a player request never
      // reaches this branch. The lookup is a plain read, not a write, and does
      // not need to be inside the retry loop: it names a target, the loop below
      // still re-reads the room fresh on every attempt.
      let code: string;
      let rawName: string | undefined;
      let resolvedTeamId: string | null = null;
      if (req.pin !== undefined) {
        if (req.role !== 'viewer') {
          throw new SessionError('INVALID_REQUEST', 'pin may only be used to join as a viewer.');
        }
        const pin = requireString(req.pin, 'pin');
        const resolved = await this.resolvePin(pin);
        if (!resolved) throw new SessionError('TEAM_NOT_FOUND', 'No team with that PIN.');
        code = resolved.code;
        resolvedTeamId = resolved.teamId;
      } else {
        code = requireString(req.code, 'code');
        rawName = requireString(req.teamName, 'teamName');
      }

      // ⚠ EACH PASS READS AND DECIDES FROM SCRATCH. A failed condition means the
      // room changed between this pass's read and its write; the next pass sees
      // what changed and may well decide differently — a rejoin rather than
      // TEAM_TAKEN. See the file header, point 2.
      let lastFailure: SessionError | null = null;
      let numberRaces = 0;
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const header = await this.getHeader(code);
        // A retried or returning join with a removed team's token: removed, not a new team.
        if (typeof req.token === 'string' && req.token !== '') assertNotRemoved(header, hashToken(req.token));
        const name = rawName !== undefined ? rawName.trim() : undefined;
        if (name !== undefined && name.length === 0) {
          throw new SessionError('INVALID_REQUEST', 'A team needs a name.');
        }
        // ⚠ RESOLVED BY ID WHEN A PIN NAMED THE TEAM, BY NAME OTHERWISE. Both
        // land on the same [teamId, team] shape, so every branch below reads
        // exactly as it did before a PIN could ever reach this method.
        const found = resolvedTeamId
          ? (header.roster?.[resolvedTeamId] ? ([resolvedTeamId, header.roster[resolvedTeamId]] as const) : null)
          // ⚠ THE EXACT NAME FIRST, THEN THE SAME NAME IN ANY CASE OR A RENAMED
          // DISPLAY NAME (wip/team-chosen-names), as localTransport. A creating
          // join that loses to another taking the same name in another case is
          // safe: the roster write below is conditioned on the team counter, so
          // the loser re-reads, finds the winner here and answers TEAM_TAKEN.
          : Object.entries(header.roster ?? {}).find(([, t]) => t.name === name)
            ?? Object.entries(header.roster ?? {}).find(([, t]) => sameTeamName(t.name, name!)
              || (t.displayName !== undefined && sameTeamName(t.displayName, name!)))
            ?? null;
        const [teamId, team] = found ?? [null, null];
        const pk = roomPk(code);

        // ⚠ A VIEWER WATCHES SOMETHING THAT EXISTS; A PLAYER MAY CREATE IT.
        if (req.role === 'viewer') {
          if (!team || !teamId) {
            throw new SessionError(
              'TEAM_NOT_FOUND',
              resolvedTeamId ? 'No team with that PIN.' : `${name} is not a team in this room.`,
            );
          }
          if (req.token) {
            const watching = await this.getViewerTeamId(code, hashToken(req.token));
            if (watching === teamId) {
              const view = await this.viewFor(header, 'viewer', teamId);
              // ⚠ NO pin HERE — a viewer's JoinResponse never carries one. See
              // JoinResponse.pin: only the team's own player ever learns it.
              return { teamToken: req.token, teamName: team.name, lines: [...team.lines], role: 'viewer' as const, rejoined: true, room: view.room };
            }
            await this.assertTokenFree(header, req.token);
          }
          const token = req.token ?? newSessionToken();
          const h = hashToken(token);
          // ⚠ NO rev BUMP: viewers are not in RoomView (keys.ts). localTransport
          // bumps it because it saves the whole record; no assertion depends on it.
          const tx = await this.transact([
            { Put: {
              TableName: this.db.table,
              Item: { pk, sk: viewerSk(h), teamId, expiresAtSec: header.expiresAtSec },
              ConditionExpression: 'attribute_not_exists(sk)',
            } },
            { ConditionCheck: {
              TableName: this.db.table,
              Key: { pk, sk: tokenSk(h) },
              ConditionExpression: 'attribute_not_exists(sk)',
            } },
          ]);
          if (!tx.ok) {
            lastFailure = new SessionError('BAD_TOKEN', 'That token is already in use in this room.');
            continue;
          }
          const view = await this.freshView(code, 'viewer', teamId);
          return { teamToken: token, teamName: team.name, lines: [...team.lines], role: 'viewer' as const, rejoined: false, room: view.room };
        }

        // ---- a player, on a team that already exists ----------------------
        if (team && teamId) {
          // ⚠ REJOIN BEFORE TAKEN — a refresh must not lock the driver out.
          if (req.token && team.tokenHash === hashToken(req.token)) {
            // ⚠ NOTHING TO REFUSE. This threw LINES_LOCKED when a rejoin asked
            // for a different set; a join carries no lines now, so the team
            // holds the room's set on the first join and on every return.
            const view = await this.viewFor(header, 'player', teamId);
            // ⚠ pin, AGAIN, EVERY REJOIN — not only on create. A reloaded
            // player's screen needs it to show the PIN again without a second
            // lookup; team.pin is absent only for a team created before this
            // field existed.
            return { teamToken: req.token, teamName: team.name, lines: [...team.lines], pin: team.pin, role: 'player' as const, rejoined: true, room: view.room };
          }
          throw new SessionError('TEAM_TAKEN', `A team called ${teamDisplayName(team)} is already in this room.`);
        }

        // ---- a player creating its team -----------------------------------
        // ⚠ THE SERVER REFUSES A LATE TEAM. Reached only on the CREATING path:
        // every rejoin and every viewer returned above. Keyed on STATUS, not on
        // whether the event is listed — a hidden OPEN event still takes teams,
        // a listed IN_PROGRESS one still refuses them. Same rule, same message
        // and same code as the local transport, from the same contract
        // function, because the harness runs one set of assertions at both.
        const joinStatus = eventStatusOf(header.currentYear, header.yearCount);
        if (!mayCreateTeam(joinStatus)) {
          throw new SessionError(
            'EVENT_IN_PROGRESS',
            joinStatus === 'FINISHED'
              ? 'This event has finished, so no new teams can join.'
              : `This event is already in year ${header.currentYear}, so no new teams can join. `
                + 'You can still watch it as a viewer.',
          );
        }

        // ⚠ THE ROOM'S LINES, NOT THE REQUEST'S, AND NO VALIDATION HERE. The set
        // was checked once when the host created the room. A stale client still
        // sending `lines` is ignored rather than refused, as the contract asks.
        const lines = [...(header.lines ?? LINE_ORDER)];
        // ⚠ THE POOL NAME RULES (teamNameProblem): 3 to 30 characters, on
        // CREATING a team only; uniqueness in any case was settled above.
        const nameProblem = teamNameProblem(name as string);
        if (nameProblem) throw new SessionError('INVALID_REQUEST', nameProblem);
        if (req.token) await this.assertTokenFree(header, req.token);
        const token = req.token ?? newSessionToken();
        const h = hashToken(token);
        const newId = newTeamId();
        // ⚠ name IS DEFINED HERE, ALWAYS. Reaching this line means req.pin was
        // not given (a pin forces role 'viewer', which returns above this
        // point), so this is the code/teamName path, where teamName is
        // required and already validated.
        const teamName = name as string;
        // A PIN lets a viewer jump straight to this team from the Lobby with
        // no room code in hand — see keys.ts's PIN# index. Minted fresh each
        // attempt; a collision below (vanishingly unlikely at 10^6 PINs) just
        // retries with a new one, the room-code collision's own shape.
        const pin = newViewerPin();
        // A recovery code for getting this team back from a new device if this
        // one is lost — see contract.ts's JoinResponse.recoveryCode. Only its
        // hash is ever stored; the plaintext is returned once, below, and
        // nowhere else.
        const recoveryCode = newRecoveryCode();
        const recoveryHash = hashToken(normalizeRecoveryCode(recoveryCode));
        const entry: RosterEntry = {
          name: teamName,
          // The room's set, already canonical — copied onto the roster entry so
          // the host's table and a viewer read it from the team row as before.
          lines: [...lines],
          joined: true,
          lockedYear: null,
          tokenHash: h,
          pin,
          recoveryHash,
          posted: {},
          lockedYears: {},
          joinedAt: Date.now(),
        };
        // ⚠ THE TEAM'S NUMBER IS THE ROOM'S NEXT ONE, CLAIMED UNDER A CONDITION
        // (contract teamNumbers). The update below sets the room's counter one
        // past it only if the counter is still what this pass read, so two teams
        // joining at once cannot take one number: the second's condition fails
        // and its next pass reads the new counter. An older room's teams without
        // a number are given theirs, by join order, in the same write.
        const numbering = rosterNumbers(header);
        entry.teamNumber = numbering.next;
        const backfill = numbering.missing.map((id, i) => ({ id, i, n: numbering.byTeam.get(id)! }));
        const tx = await this.transact([
          // 0 — the name is claimed once.
          { Put: {
            TableName: this.db.table,
            Item: { pk, sk: nameSk(teamName), teamId: newId, expiresAtSec: header.expiresAtSec },
            ConditionExpression: 'attribute_not_exists(sk)',
          } },
          // 1 — the token is claimed once, across players...
          { Put: {
            TableName: this.db.table,
            Item: { pk, sk: tokenSk(h), teamId: newId, expiresAtSec: header.expiresAtSec },
            ConditionExpression: 'attribute_not_exists(sk)',
          } },
          // 2 — ...and is not a viewer's.
          { ConditionCheck: {
            TableName: this.db.table,
            Key: { pk, sk: viewerSk(h) },
            ConditionExpression: 'attribute_not_exists(sk)',
          } },
          // 3 — the roster entry, on a room that still exists.
          { Update: {
            TableName: this.db.table,
            Key: { pk, sk: ROOM_HEADER_SK },
            UpdateExpression: 'SET roster.#tid = :entry, nextTeamNumber = :next, updatedAt = :now'
              + backfill.map(b => `, roster.#m${b.i}.teamNumber = :m${b.i}`).join('')
              + ' ADD rev :one',
            ConditionExpression: header.nextTeamNumber === undefined
              ? 'attribute_exists(pk) AND attribute_not_exists(nextTeamNumber)'
              : 'attribute_exists(pk) AND nextTeamNumber = :read',
            ExpressionAttributeNames: { '#tid': newId, ...Object.fromEntries(backfill.map(b => [`#m${b.i}`, b.id])) },
            ExpressionAttributeValues: {
              ':entry': entry, ':now': Date.now(), ':one': 1, ':next': numbering.next + 1,
              ...(header.nextTeamNumber === undefined ? {} : { ':read': header.nextTeamNumber }),
              ...Object.fromEntries(backfill.map(b => [`:m${b.i}`, b.n])),
            },
          } },
          // 4 — the PIN is claimed once, globally (outside this room's
          // partition — keys.ts's pinPk).
          { Put: {
            TableName: this.db.table,
            Item: { pk: pinPk(pin), sk: PIN_SK, code, teamId: newId, expiresAtSec: header.expiresAtSec },
            ConditionExpression: 'attribute_not_exists(pk)',
          } },
        ]);
        if (!tx.ok) {
          // ⚠ A PIN COLLISION, ALONE, IS NOT ONE OF THE THREE USER-FACING
          // FAILURES BELOW — it says nothing about the name or the token, so
          // it is not reported if the OTHERS also failed; it just means this
          // attempt's PIN was already in use somewhere, and the next attempt
          // mints a fresh one.
          // ⚠ THE TEAM NUMBER TAKEN BY A JOIN THAT LANDED FIRST, ALONE: the
          // roster write's condition failed and nothing else did. Re-read and
          // take the next number, without spending an attempt (MAX_NUMBER_RACES)
          // and after a short random wait, so a class joining together spreads
          // out. A room that has gone is caught by the re-read.
          if (tx.failed.length === 1 && tx.failed[0] === 3 && numberRaces < MAX_NUMBER_RACES) {
            numberRaces++;
            attempt--;
            await sleep(Math.random() * Math.min(200, 10 * 2 ** Math.min(numberRaces, 5)));
            continue;
          }
          if (tx.failed.length === 1 && tx.failed[0] === 4) {
            lastFailure = new SessionError('TRANSPORT_FAILURE', 'Could not allocate a viewer PIN.', true);
            continue;
          }
          lastFailure = tx.failed.includes(0)
            ? new SessionError('TEAM_TAKEN', `A team called ${teamName} is already in this room.`)
            : tx.failed.includes(3)
              ? new SessionError('ROOM_NOT_FOUND', `No room with code ${code}.`)
              : new SessionError('BAD_TOKEN', 'That token is already in use in this room.');
          continue;
        }
        const view = await this.freshView(code, 'player', newId);
        return {
          teamToken: token, teamName: entry.name, lines: [...entry.lines], pin, recoveryCode,
          role: 'player' as const, rejoined: false, room: view.room,
        };
      }
      // Lost the race MAX_ATTEMPTS times in a row and the re-read never settled
      // it. Only reachable under sustained contention on one name or token.
      throw lastFailure ?? new SessionError('TRANSPORT_FAILURE', 'The room kept changing under this join.', true);
    });
  }

  // ---- reclaimTeam -------------------------------------------------------

  /**
   * Record one wrong recovery-code guess against a team. Unconditional: it
   * creates the item on the first failure and every later failure within the
   * window just adds to the count. `if_not_exists` on expiresAtSec is the
   * whole of "fixed window, never extended by a later failure" — the first
   * failure sets the deadline, and every subsequent write's own `:exp` is
   * computed but discarded because the attribute already exists.
   */
  private async recordAttemptFailure(code: string, teamId: string): Promise<void> {
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.table,
      Key: { pk: roomPk(code), sk: attemptSk(teamId) },
      // #cnt, not `count`: COUNT is a DynamoDB reserved word.
      UpdateExpression: 'ADD #cnt :one SET expiresAtSec = if_not_exists(expiresAtSec, :exp)',
      ExpressionAttributeNames: { '#cnt': 'count' },
      ExpressionAttributeValues: { ':one': 1, ':exp': nowSec(Date.now()) + ATTEMPT_WINDOW_SEC },
    }));
  }

  reclaimTeam(req: ReclaimTeamRequest): Promise<ReclaimTeamResponse> {
    return this.call(async () => {
      const code = requireString(req.code, 'code');
      const token = requireString(req.token, 'token');
      if (!SESSION_TOKEN_PATTERN.test(token)) {
        throw new SessionError('INVALID_REQUEST', 'reclaimTeam needs a valid new device token.');
      }
      // ⚠ EXACTLY ONE SECRET. See contract.ts's ReclaimTeamRequest.
      const hasRecoveryCode = req.recoveryCode !== undefined;
      const hasHandoffToken = req.handoffToken !== undefined;
      if (hasRecoveryCode === hasHandoffToken) {
        throw new SessionError('INVALID_REQUEST', 'reclaimTeam needs exactly one of recoveryCode or handoffToken.');
      }

      const header = await this.getHeader(code);
      const pk = roomPk(code);
      const newHash = hashToken(token);

      // ⚠ IDEMPOTENCY, CHECKED FIRST, BY TOKEN ALONE — covers BOTH secrets. If
      // any team already holds this exact token, this call (or an identical
      // retry of it) already succeeded: either the response was lost and the
      // client resent the same minted token, or this is a legitimate
      // re-presentation. For a handoff reclaim specifically this is the ONLY
      // way to recognise a retry: the HANDOFF# item a successful attempt
      // consumed is gone by the second call, so there is nothing left to
      // resolve the team BY that path a second time — but it can always be
      // found by the token it already holds.
      const alreadyRotated = Object.entries(header.roster ?? {}).find(([, t]) => t.tokenHash === newHash);
      if (alreadyRotated) {
        const [teamId, team] = alreadyRotated;
        const view = await this.viewFor(header, 'player', teamId);
        return { teamToken: token, teamName: team.name, lines: [...team.lines], pin: team.pin, role: 'player' as const, rejoined: true, room: view.room };
      }

      let teamId: string;
      let team: RosterEntry;
      // Set only on the handoff path — see contract.ts's ReclaimTeamResponse.
      let reissuedRecoveryCode: string | undefined;
      // Set only on the handoff path, so the rotation transaction knows to
      // consume it too.
      let handoffHash: string | undefined;

      if (hasHandoffToken) {
        const handoffToken = requireString(req.handoffToken, 'handoffToken');
        handoffHash = hashToken(handoffToken);
        const res = await this.db.doc.send(new GetCommand({
          TableName: this.db.table,
          Key: { pk, sk: handoffSk(handoffHash) },
          ConsistentRead: true,
        }));
        const item = res.Item as { teamId?: string; expiresAtSec?: number } | undefined;
        // ⚠ CHECKED IN CODE, NOT LEFT TO TTL — same reasoning the PIN index
        // already documents: TTL deletion can lag behind the stamp, so a
        // reader that trusted "the item is gone" would honour an expired
        // link for a while after it should have stopped working.
        if (!item?.teamId || (item.expiresAtSec ?? 0) <= nowSec(Date.now())) {
          throw new SessionError('BAD_RECOVERY_CODE', 'That hand-off link is invalid or has expired.');
        }
        const entry = header.roster?.[item.teamId];
        if (!entry) throw new SessionError('TEAM_NOT_FOUND', 'That team no longer exists in this room.');
        // ⚠ A DEFENSIVE CROSS-CHECK, NOT THE NORMAL PATH — see contract.ts.
        // The real `/claim/<code>/<handoffToken>` link carries no teamName at
        // all; this only matters for a caller that supplied one anyway.
        if (req.teamName !== undefined && !sameTeamName(req.teamName, entry.name)
          && !(entry.displayName !== undefined && sameTeamName(req.teamName, entry.displayName))) {
          throw new SessionError('BAD_RECOVERY_CODE', 'That hand-off link does not match the team named.');
        }
        teamId = item.teamId;
        team = entry;
        reissuedRecoveryCode = newRecoveryCode();
        // ⚠ NO ATTEMPT-LIMITER TOUCH, NO HASH COMPARE, ON THIS PATH.
        // Resolving the real HANDOFF# item already IS the authentication — 32
        // random characters, found or not. Routing a wrong/stale handoff
        // token through the 4-digit-code rate limiter would spend that
        // budget on something it was never meant to guard (a double-opened
        // link, say) and could lock out an unrelated, legitimate
        // recovery-code attempt for the very same team.
      } else {
        const name = requireString(req.teamName, 'teamName').trim();
        // THE SAME LOOKUP join() USES (wip/team-chosen-names): the joined name
        // exactly, else in any case or as the host renamed it. A different rule
        // here than at join would let two names distinct under one collide
        // under the other.
        const found = Object.entries(header.roster ?? {}).find(([, t]) => t.name === name)
          ?? Object.entries(header.roster ?? {}).find(([, t]) => sameTeamName(t.name, name)
            || (t.displayName !== undefined && sameTeamName(t.displayName, name)));
        if (!found) throw new SessionError('TEAM_NOT_FOUND', `${name} is not a team in this room.`);
        [teamId, team] = found;

        const attempt = await this.db.doc.send(new GetCommand({
          TableName: this.db.table,
          Key: { pk, sk: attemptSk(teamId) },
          ConsistentRead: true,
        }));
        const attemptItem = attempt.Item as { count?: number; expiresAtSec?: number } | undefined;
        const blocked = !!attemptItem
          && (attemptItem.count ?? 0) >= MAX_RECLAIM_ATTEMPTS
          && (attemptItem.expiresAtSec ?? 0) > nowSec(Date.now());
        if (blocked) {
          throw new SessionError('TOO_MANY_ATTEMPTS', 'Too many wrong recovery codes. Try again later.');
        }

        const recoveryCode = requireString(req.recoveryCode, 'recoveryCode');
        const presented = hashToken(normalizeRecoveryCode(recoveryCode));
        if (!hashesMatch(presented, team.recoveryHash ?? PLACEHOLDER_RECOVERY_HASH)) {
          await this.recordAttemptFailure(code, teamId);
          throw new SessionError('BAD_RECOVERY_CODE', 'That recovery code is not correct for this team.');
        }
      }

      await this.assertTokenFree(header, token);
      const oldHash = team.tokenHash;
      const freshRecoveryHash = reissuedRecoveryCode
        ? hashToken(normalizeRecoveryCode(reissuedRecoveryCode))
        : undefined;

      // ⚠ recoveryHash RIDES THE SAME SET AS tokenHash, ONLY WHEN REISSUING —
      // one write, same atomicity, rather than a second update nobody asked
      // for. The recoveryCode path never touches it: that team still holds
      // its existing code.
      const setClauses = ['roster.#tid.tokenHash = :new', 'updatedAt = :now'];
      if (freshRecoveryHash) setClauses.push('roster.#tid.recoveryHash = :recoveryHash');

      const tx = await this.transact([
        // 0 — the rotation itself, conditioned on the hash just read: this is
        // the lock that makes two simultaneous reclaims resolve to exactly
        // one winner.
        { Update: {
          TableName: this.db.table,
          Key: { pk, sk: ROOM_HEADER_SK },
          UpdateExpression: `SET ${setClauses.join(', ')} ADD rev :one`,
          ConditionExpression: 'roster.#tid.tokenHash = :old',
          ExpressionAttributeNames: { '#tid': teamId },
          ExpressionAttributeValues: {
            ':new': newHash, ':old': oldHash, ':now': Date.now(), ':one': 1,
            ...(freshRecoveryHash ? { ':recoveryHash': freshRecoveryHash } : {}),
          },
        } },
        // 1 — the new token's claim, same TOKEN CLAIM reasoning as join()'s.
        { Put: {
          TableName: this.db.table,
          Item: { pk, sk: tokenSk(newHash), teamId, expiresAtSec: header.expiresAtSec },
          ConditionExpression: 'attribute_not_exists(sk)',
        } },
        // 2 — the old token stops working the instant this commits.
        { Delete: { TableName: this.db.table, Key: { pk, sk: tokenSk(oldHash) } } },
        // 3 — HANDOFF PATH ONLY: consuming the link is what makes it
        // single-use. A second reclaim attempt against it loses this
        // condition and the whole rotation fails with it.
        ...(handoffHash
          ? [{ Delete: {
              TableName: this.db.table,
              Key: { pk, sk: handoffSk(handoffHash) },
              ConditionExpression: 'attribute_exists(sk)',
            } }]
          : []),
      ]);
      if (!tx.ok) {
        // Index 0 failing means another reclaim already rotated this team's
        // token between our read and our write — a genuine race between two
        // different devices, not a self-race to absorb silently (unlike
        // join()'s MAX_ATTEMPTS loop — see the note below). The right secret
        // was presented, so this is not a limiter hit; the loser can simply
        // retry, which the client's existing wrong-code UI already supports.
        if (tx.failed.includes(0)) {
          throw new SessionError(
            'BAD_RECOVERY_CODE',
            'This team was just reclaimed from another device. Try again.',
          );
        }
        // Index 3 only exists on the handoff path: the link was consumed by
        // someone else between our read and our write — a double-open.
        if (handoffHash && tx.failed.includes(3)) {
          throw new SessionError('BAD_RECOVERY_CODE', 'That hand-off link was already used.');
        }
        // Index 1 alone: the brand-new device token collided with something
        // else in the room — assertTokenFree's transactional backstop.
        throw new SessionError('BAD_TOKEN', 'That token is already in use in this room.');
      }
      // Single success path, no retry: unlike join()'s new-team branch, a
      // rotation-condition failure here is contention between two DIFFERENT
      // devices rather than a caller's own idempotent retry — there is no
      // "re-read and it turns out fine" case, since exactly one device can
      // hold the token afterward by construction. Silently retrying would
      // mask a real event that should surface instead.
      //
      // ⚠ ONLY ON THE recoveryCode PATH — the handoff path never created or
      // touched this team's attempt counter, so there is nothing to clear.
      if (!handoffHash) {
        await this.db.doc.send(new DeleteCommand({ TableName: this.db.table, Key: { pk, sk: attemptSk(teamId) } }));
      }
      const view = await this.freshView(code, 'player', teamId);
      return {
        teamToken: token, teamName: team.name, lines: [...team.lines], pin: team.pin,
        ...(reissuedRecoveryCode ? { recoveryCode: reissuedRecoveryCode } : {}),
        role: 'player' as const, rejoined: true, room: view.room,
      };
    });
  }

  // ---- createHandoff ------------------------------------------------------

  createHandoff(req: CreateHandoffRequest): Promise<CreateHandoffResponse> {
    return this.call(async () => {
      const code = requireString(req.code, 'code');
      const token = requireString(req.token, 'token');
      const rawName = requireString(req.teamName, 'teamName');

      const header = await this.getHeader(code);
      // ⚠ READ-THEN-COMPARE, NOT A WRITE CONDITION — unlike setEventHidden's
      // single conditioned Update. This write's target is a BRAND NEW
      // HANDOFF# item, which has no hostTokenHash field of its own to
      // condition against; the authority check has to happen before the
      // write, the same shape assertTokenFree already is elsewhere in this
      // file.
      if (hashToken(token) !== header.hostTokenHash) {
        throw new SessionError('NOT_HOST', 'Only the host may hand off a team.');
      }
      const name = rawName.trim();
      const found = Object.entries(header.roster ?? {}).find(([, t]) => t.name === name);
      if (!found) throw new SessionError('TEAM_NOT_FOUND', `${name} is not a team in this room.`);
      const [teamId] = found;

      const handoffToken = newSessionToken();
      const expiresAtSec = nowSec(Date.now()) + HANDOFF_WINDOW_SEC;
      await this.db.doc.send(new PutCommand({
        TableName: this.db.table,
        Item: { pk: roomPk(code), sk: handoffSk(hashToken(handoffToken)), teamId, expiresAtSec },
        // Same-partition item (keys.ts's handoffSk): attribute_not_exists(sk),
        // not (pk) — every item in this room shares pk, so only sk names this
        // one. A collision at 32 random characters is not worth a retry loop.
        ConditionExpression: 'attribute_not_exists(sk)',
      }));
      return { handoffToken, expiresAtSec };
    });
  }

  /**
   * ⚠ A HOST ACTION, NOT A TEAM ONE — see contract.ts's UndoLockRequest.
   * Reopens a team's CURRENT year, which a team locked by submitting
   * decisions; the decisions themselves are left untouched, so the team's
   * form reopens on exactly what it last submitted rather than resetting.
   *
   * ⚠ READ-THEN-COMPARE FOR NOT_HOST, LIKE createHandoff — safe here because,
   * unlike currentYear, a room's hostTokenHash never changes after creation,
   * so there is no race for a condition to close. currentYear DOES race (the
   * host's own advance, from another tab), which is what the Update's
   * ConditionExpression guards.
   */
  undoLock(req: UndoLockRequest): Promise<UndoLockResponse> {
    return this.call(async () => {
      const code = requireString(req.code, 'code');
      const token = requireString(req.token, 'token');
      const rawName = requireString(req.teamName, 'teamName');
      const y = requireInteger(req.yearNumber, 'yearNumber');

      const header = await this.getHeader(code);
      if (hashToken(token) !== header.hostTokenHash) {
        throw new SessionError('NOT_HOST', 'Only the host may undo a lock.');
      }
      const name = rawName.trim();
      const found = Object.entries(header.roster ?? {}).find(([, t]) => t.name === name);
      if (!found) throw new SessionError('TEAM_NOT_FOUND', `${name} is not a team in this room.`);
      const [teamId, team] = found;

      if (y !== header.currentYear) {
        throw new SessionError('WRONG_YEAR', `The room is on year ${header.currentYear}; that lock is for year ${y}.`);
      }
      if (team.lockedYear !== header.currentYear) {
        throw new SessionError('INVALID_REQUEST', 'This year is not locked, so there is nothing to undo.');
      }

      const names: Record<string, string> = { '#tid': teamId };
      const values: Record<string, unknown> = { ':null': null, ':now': Date.now(), ':one': 1, ':y': y };
      const sets = ['roster.#tid.lockedYear = :null', 'updatedAt = :now'];
      // The per-year map submit() also sets — only present on a room written
      // with it from the start (see the same `if` there).
      if (header.roster[teamId]?.lockedYears) {
        sets.push('roster.#tid.lockedYears.#ly = :false');
        names['#ly'] = String(y);
        values[':false'] = false;
      }
      try {
        await this.db.doc.send(new UpdateCommand({
          TableName: this.db.table,
          Key: { pk: roomPk(code), sk: ROOM_HEADER_SK },
          UpdateExpression: `SET ${sets.join(', ')} ADD rev :one`,
          ConditionExpression: 'attribute_exists(roster.#tid) AND currentYear = :y',
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        }));
      } catch (e) {
        if (!(e instanceof ConditionalCheckFailedException)) throw e;
        // The only thing this condition guards is currentYear (NOT_HOST and
        // TEAM_NOT_FOUND were already settled above, against a consistent
        // read) — a failed condition here always means the room's year moved
        // under this request, which is correct on a retry too.
        throw new SessionError('WRONG_YEAR', 'The room moved to another year before this could be undone.');
      }
      const view = await this.freshView(code, 'host', null);
      return { room: view.room };
    });
  }

  // ---- submit ----------------------------------------------------------

  submit(req: SubmitRequest): Promise<SubmitResponse> {
    return this.call(async () => {
      const code = requireString(req.code, 'code');
      for (let attempt = 0; ; attempt++) {
        const header = await this.getHeader(code);
        const h = req.token ? hashToken(req.token) : null;
        if (h) assertNotRemoved(header, h);
        const found = h ? Object.entries(header.roster ?? {}).find(([, t]) => t.tokenHash === h) : undefined;
        // Host, viewer, anonymous and unknown are all refused alike, as
        // localTransport's `role !== 'player'` refuses them.
        if (!found) throw new SessionError('BAD_TOKEN', 'Only a team player may submit.');
        const [teamId] = found;
        if (req.decisions === undefined && req.result === undefined) {
          throw new SessionError('INVALID_REQUEST', 'Nothing to submit.');
        }
        const y = requireInteger(req.yearNumber, 'yearNumber');

        if (req.decisions !== undefined && y !== header.currentYear) {
          throw new SessionError(
            'WRONG_YEAR',
            `The room is on year ${header.currentYear}; those decisions are for year ${y}.`,
          );
        }
        // MARKET COMPETITION: a lock carries the year's rates and book (MarketLockInput).
        const market = req.decisions !== undefined && marketLevelOf(header.market) !== 'off'
          ? validMarketLockInput(req.market, header.lines ?? LINE_ORDER) : undefined;
        if (market === null) {
          throw new SessionError('INVALID_REQUEST', 'A lock in a room with market competition needs its rates and book.');
        }
        // ⚠ REAL LOCKING (pr/market-competition), as localTransport: a team locked
        // for the year may not send a different set until the host unlocks it; the
        // SAME set again is a retry of a lost response and succeeds unchanged.
        let decisions = req.decisions;
        const entry = header.roster[teamId];
        const lockedNow = entry?.lockedYears ? entry.lockedYears[String(y)] === true : entry?.lockedYear === y;
        if (decisions !== undefined && lockedNow) {
          const held = await this.db.doc.send(new GetCommand({
            TableName: this.db.table, Key: { pk: roomPk(code), sk: decisionSk(teamId, y) }, ConsistentRead: true,
          }));
          const item = held.Item as { body?: string; market?: string } | undefined;
          const same = item?.body === JSON.stringify(decisions)
            && (item?.market ?? undefined) === (market ? JSON.stringify(market) : undefined);
          if (!same) {
            throw new SessionError('ALREADY_LOCKED', `${entry?.name ?? 'That team'} has already locked year ${y}; the host must unlock it first.`);
          }
          // The retry: nothing to write for the decisions.
          decisions = undefined;
          if (req.result === undefined) return this.freshView(code, 'player', teamId);
        }
        if (req.result !== undefined) {
          if (y > header.currentYear) {
            throw new SessionError(
              'WRONG_YEAR',
              `Cannot post a result for year ${y}; the room is on year ${header.currentYear}.`,
            );
          }
          if (y < 0) {
            throw new SessionError(
              'WRONG_YEAR',
              `Year ${y} is before the opening position; results start at year 0.`,
            );
          }
        }

        const pk = roomPk(code);
        const sets = ['updatedAt = :now'];
        const names: Record<string, string> = { '#tid': teamId };
        const values: Record<string, unknown> = { ':now': Date.now(), ':one': 1, ':y': y };
        const items: TransactItem[] = [];
        if (decisions !== undefined) {
          sets.push('roster.#tid.lockedYear = :y');
          // The per-year record the room market share reads. An entry written
          // before it existed has no map to set into; it keeps lockedYear alone.
          if (header.roster[teamId]?.lockedYears) {
            sets.push('roster.#tid.lockedYears.#ly = :true');
            names['#ly'] = String(y);
            values[':true'] = true;
          }
          items.push({ Put: {
            TableName: this.db.table,
            Item: {
              pk, sk: decisionSk(teamId, y), teamId, year: y,
              body: JSON.stringify(decisions), expiresAtSec: header.expiresAtSec,
              ...(market ? { market: JSON.stringify(market) } : {}),
            },
          } });
          // ⚠ THE DRAFT DIES WITH THE LOCK, ATOMICALLY. A locked year always
          // wins over its draft (contract.ts's CallerView.draft) because this
          // Delete lands in the SAME transaction as the lock — no read between
          // the two writes can ever see a stale draft for a year that is
          // already locked. Unconditioned: deleting an item that may not exist
          // is already a no-op.
          items.push({ Delete: { TableName: this.db.table, Key: { pk, sk: draftSk(teamId, y) } } });
        }
        if (req.result !== undefined) {
          sets.push('roster.#tid.posted.#y = :true');
          names['#y'] = String(y);
          values[':true'] = true;
          // THE NEXT ROUND'S START (SubmitRequest.market with a result, no lock),
          // in a room with the reset and the market on, while that round is the
          // room's current one: kept on this result item, and read by the advance
          // past the round if the team does not lock it (advanceExtras).
          let roundStart: MarketLockInput | undefined;
          if (req.decisions === undefined && req.market !== undefined && header.decisionReset
            && marketLevelOf(header.market) !== 'off' && y + 1 === header.currentYear) {
            const v = validMarketLockInput(req.market, header.lines ?? LINE_ORDER);
            if (!v) throw new SessionError('INVALID_REQUEST', 'A round-start market input needs its rates and book.');
            roundStart = v;
          }
          items.push({ Put: {
            TableName: this.db.table,
            Item: {
              pk, sk: resultSk(teamId, y), teamId, year: y,
              body: JSON.stringify(req.result), expiresAtSec: header.expiresAtSec,
              ...(roundStart ? { roundStartMarket: JSON.stringify(roundStart) } : {}),
            },
          } });
        }
        // ⚠ THE CONDITION IS WHAT THE LOCK WAS. Between this pass's read of
        // currentYear and the write, an advance may have landed; the year check
        // above was against a room that no longer exists. Decisions need the
        // year to be EXACTLY this one (keys.ts: a year-3 decision landing after
        // year 3 was processed is the slot-history bug by another door).
        // ⚠ AND NOT ALREADY LOCKED FOR IT (real locking): a second lock racing the
        // first fails here, re-reads, and is refused above unless it is the same set.
        let condition = 'attribute_exists(roster.#tid) AND currentYear = :y AND roster.#tid.lockedYear <> :y';
        if (decisions === undefined) {
          condition = 'attribute_exists(roster.#tid) AND currentYear >= :y AND :y >= :zero';
          values[':zero'] = 0;
        }
        items.unshift({ Update: {
          TableName: this.db.table,
          Key: { pk, sk: ROOM_HEADER_SK },
          UpdateExpression: `SET ${sets.join(', ')} ADD rev :one`,
          ConditionExpression: condition,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        } });

        const tx = await this.transact(items);
        if (tx.ok) {
          if (req.result !== undefined) await this.storeSharesIfComplete(code, y);
          return this.freshView(code, 'player', teamId);
        }
        // The year moved under us. Re-read and decide again: the checks above
        // then raise WRONG_YEAR against the room as it now is.
        if (attempt >= MAX_ATTEMPTS - 1) {
          throw new SessionError('WRONG_YEAR', 'The room moved to another year during this submit.');
        }
      }
    });
  }

  /**
   * ⚠ DEVICE SWITCHING'S THIRD FEATURE — DRAFT SAVING. NOT submit: this never
   * locks a year, never writes the header, and never touches `rev` — a team's
   * auto-save every few seconds must not contend with the header the way a
   * lock does. A plain check-then-write, not a transaction: Mike's guide asks
   * for an application-level guard here (year = current year, team not locked
   * for it), not a DynamoDB condition, and a 3-second auto-save racing a lock
   * is not worth closing with one.
   */
  saveDraft(req: SaveDraftRequest): Promise<SaveDraftResponse> {
    return this.call(async () => {
      const code = requireString(req.code, 'code');
      const token = requireString(req.token, 'token');
      const y = requireInteger(req.yearNumber, 'yearNumber');
      const header = await this.getHeader(code);
      const h = hashToken(token);
      assertNotRemoved(header, h);
      const found = Object.entries(header.roster ?? {}).find(([, t]) => t.tokenHash === h);
      if (!found) throw new SessionError('BAD_TOKEN', 'Only a team player may save a draft.');
      const [teamId, team] = found;
      if (y !== header.currentYear) {
        throw new SessionError('WRONG_YEAR', `The room is on year ${header.currentYear}; that draft is for year ${y}.`);
      }
      if (team.lockedYear === header.currentYear) {
        throw new SessionError('INVALID_REQUEST', 'This year is already locked in — a draft cannot replace it.');
      }
      const savedAt = Date.now();
      await this.db.doc.send(new PutCommand({
        TableName: this.db.table,
        Item: { pk: roomPk(code), sk: draftSk(teamId, y), teamId, year: y, body: JSON.stringify(req.decisions), savedAt, expiresAtSec: header.expiresAtSec },
      }));
      return { savedAt };
    });
  }

  /**
   * ⚠ THE ROOM MARKET SHARE, IN THE SUBMIT THAT COMPLETES THE YEAR — the same
   * rule as localTransport's storeSharesIfComplete, through the same
   * roomSharesFor. Reads every team's results (the host's Query), and writes
   * that year's set into the header's marketSharesByYear under a condition, so
   * two last posts racing each other write a played year once; year 0's is
   * rewritten as opening posts arrive, never by a smaller set. Readers show
   * the latest known year's (shownShares in views.ts).
   */
  private async storeSharesIfComplete(code: string, year: number): Promise<void> {
    const header = await this.getHeader(code);
    if (header.marketSharesByYear?.[String(year)] && year !== 0) return;
    const results = new Map<string, Record<string, TeamYearSummary>>();
    for (const item of await this.queryPrefix(roomPk(code), RESULT_PREFIX)) {
      const held = results.get(item.teamId) ?? {};
      held[String(item.year)] = JSON.parse(item.body) as TeamYearSummary;
      results.set(item.teamId, held);
    }
    const set = roomSharesFor(year, orderedRoster(header).filter(([, e]) => e.joined).map(([teamId, e]) => ({
      name: e.name,
      lockedYear: e.lockedYears ? e.lockedYears[String(year)] === true : e.lockedYear === year,
      results: results.get(teamId) ?? {},
    })), header.lines ?? LINE_ORDER);
    const teams = set ? Object.keys(set.byTeam).length : 0;
    if (!set || !mayStoreShares(header.marketSharesByYear, year, teams)) return;
    const key = { pk: roomPk(code), sk: ROOM_HEADER_SK };
    // A header written before the store existed has no map to set into.
    if (!header.marketSharesByYear) {
      await this.db.doc.send(new UpdateCommand({
        TableName: this.db.table, Key: key,
        UpdateExpression: 'SET marketSharesByYear = if_not_exists(marketSharesByYear, :empty)',
        ExpressionAttributeValues: { ':empty': {} },
      }));
    }
    try {
      await this.db.doc.send(new UpdateCommand({
        TableName: this.db.table, Key: key,
        UpdateExpression: 'SET marketSharesByYear.#y = :m, updatedAt = :now ADD rev :one',
        // ⚠ ONCE PER PLAYED YEAR, AND YEAR 0 NEVER BY A SMALLER SET. Two last
        // posts racing each other write a played year once; opening posts
        // arrive together, and one that read the results before a neighbour's
        // landed computes fewer teams — it must not replace a fuller set.
        ConditionExpression: year === 0
          ? 'attribute_not_exists(marketSharesByYear.#y) OR size(marketSharesByYear.#y) <= :n'
          : 'attribute_not_exists(marketSharesByYear.#y)',
        ExpressionAttributeNames: { '#y': String(year) },
        ExpressionAttributeValues: {
          ':m': set.byTeam, ':now': Date.now(), ':one': 1,
          ...(year === 0 ? { ':n': teams } : {}),
        },
      }));
    } catch (e) {
      if (!(e instanceof ConditionalCheckFailedException)) throw e;
    }
  }

  // ---- advance ---------------------------------------------------------

  /**
   * ⚠ ONE CONDITIONAL UPDATE ON THE HEADER, AND ON FAILURE THE OLD HEADER
   * DECIDES WHICH OF FOUR THINGS HAPPENED — in localTransport's order, which is
   * load-bearing:
   *
   *   1. token mismatch            NOT_HOST
   *   2. already at expected + 1   A RETRY — success, advanced: false
   *   3. past the year count       GAME_COMPLETE
   *   4. anything else             WRONG_YEAR
   *
   * ⚠ 2 BEFORE 3. With yearCount 3 and the room on 4, a retry of the advance
   * that COMPLETED the game carries expectedYear 3 and must succeed; a fresh
   * call carrying 4 must be GAME_COMPLETE. Both see currentYear > yearCount;
   * only the caller's expectation tells them apart. Checking 3 first breaks the
   * last advance of every game on exactly the retry nobody reproduces by hand.
   *
   * ⚠ AND THE READBACK IS ALL_OLD, NOT A SECOND GetItem. The old image is the
   * header AT THE MOMENT THE CONDITION FAILED. A re-read could see a later
   * advance and turn a genuine retry into WRONG_YEAR.
   *
   * Authority is resolved BEFORE the update, from the header, so a non-host
   * learns nothing about the year from the refusal and BAD_TOKEN stays distinct
   * from NOT_HOST. The update still conditions on the host hash, so case 1 is
   * also enforced by the write itself rather than only by the read before it.
   */
  // ---------------------------------------------------------------- lobby
  //
  // ⚠ EVERY WRITE HERE IS A PATH UPDATE, NEVER A PUT OF THE WHOLE ITEM. Two
  // hosts creating at once both read the lobby item, both add their own row,
  // and two Puts mean the second silently drops the first — a created event
  // that is simply never listed, with nothing recording that it happened. A
  // path update touches only its own code and the two interleave safely. See
  // keys.ts, THE LOBBY, and the CREATE# correction it points at.
  private async writeLobbyRow(header: RoomHeader): Promise<void> {
    const { expression, nameKey } = lobbyEventPath();
    const entry = {
      code: header.code,
      eventName: header.eventName,
      status: eventStatusOf(header.currentYear, header.yearCount),
      teams: Object.values(header.roster ?? {}).filter(t => t.joined).length,
      currentYear: header.currentYear,
      yearCount: header.yearCount,
      hidden: header.hidden ?? false,
      updatedAt: header.updatedAt,
    };
    const setRow = () => this.db.doc.send(new UpdateCommand({
      TableName: this.db.table,
      Key: { pk: LOBBY_PK, sk: LOBBY_SK },
      UpdateExpression: `SET ${expression} = :entry`,
      ExpressionAttributeNames: { [nameKey]: header.code },
      ExpressionAttributeValues: { ':entry': entry },
    }));

    try {
      await setRow();
    } catch (err) {
      // ⚠ A NESTED PATH CANNOT BE SET WHEN ITS PARENT MAP DOES NOT EXIST, and
      // DynamoDB answers that with a ValidationException reading "The document
      // path provided in the update expression is invalid for update" — not
      // with a condition failure, and not by creating the map. The FIRST event
      // ever created hits it, every time, on a fresh table.
      //
      // ⚠ WHY NOT PUT THE WHOLE ITEM, OR SET events AND events.#c TOGETHER.
      // A Put is the lost update this item exists to avoid (two hosts creating
      // at once, the second dropping the first), and DynamoDB evaluates every
      // SET clause against the ORIGINAL item, so `SET events = if_not_exists(
      // events, :empty), events.#c = :entry` overlaps two paths and is refused
      // outright. So: create the map if absent — itself conditional, so two
      // racing creators cannot clear each other's rows — then set the path.
      // One write in the steady state; two exactly once per table.
      const name = err instanceof Error ? err.name : '';
      if (name !== 'ValidationException') throw err;
      try {
        await this.db.doc.send(new UpdateCommand({
          TableName: this.db.table,
          Key: { pk: LOBBY_PK, sk: LOBBY_SK },
          UpdateExpression: 'SET events = :empty',
          ConditionExpression: 'attribute_not_exists(events)',
          ExpressionAttributeValues: { ':empty': {} },
        }));
      } catch (seedErr) {
        // Somebody else seeded it between our two calls, which is the case the
        // condition is for. Anything else is real.
        if (!(seedErr instanceof ConditionalCheckFailedException)) throw seedErr;
      }
      await setRow();
    }
  }

  /** Drop a row whose room is gone. Removing one twice is a no-op, so no condition. */
  private async removeLobbyRows(codes: string[]): Promise<void> {
    const { expression, nameKey } = lobbyEventPath();
    for (const code of codes) {
      await this.db.doc.send(new UpdateCommand({
        TableName: this.db.table,
        Key: { pk: LOBBY_PK, sk: LOBBY_SK },
        UpdateExpression: `REMOVE ${expression}`,
        ExpressionAttributeNames: { [nameKey]: code },
      }));
    }
  }

  // No parameter — ListEventsRequest is empty. See the local transport.
  listEvents(): Promise<ListEventsResponse> {
    return this.call(async () => {
      const got = await this.db.doc.send(new GetCommand({
        TableName: this.db.table,
        Key: { pk: LOBBY_PK, sk: LOBBY_SK },
      }));
      const rows = (got.Item?.events ?? {}) as Record<string, { code: string; updatedAt?: number }>;
      const codes = Object.keys(rows);
      if (codes.length === 0) return { events: [] };

      // ⚠ THE HEADERS ARE THE AUTHORITY, NOT THE ROWS. The index is derived
      // data and can be stale in either direction, so a row is only ever a
      // pointer: the status served is RE-DERIVED from the header fetched here.
      // This is also the only way to notice a room that TTL has deleted — its
      // row outlives it, and a lobby listing events nobody can open would be
      // worse than one listing none.
      const headers = new Map<string, RoomHeader>();
      for (let i = 0; i < codes.length; i += 100) {
        const chunk = codes.slice(i, i + 100);
        const res = await this.db.doc.send(new BatchGetCommand({
          RequestItems: {
            [this.db.table]: {
              Keys: chunk.map(c => ({ pk: roomPk(c), sk: ROOM_HEADER_SK })),
            },
          },
        }));
        for (const item of res.Responses?.[this.db.table] ?? []) {
          const h = item as RoomHeader;
          headers.set(h.code, h);
        }
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const dead: string[] = [];
      const events: LobbyEvent[] = [];
      for (const code of codes) {
        const header = headers.get(code);
        // ⚠ EXPIRED IS BOTH "GONE" AND "PAST ITS STAMP". TTL deletion is a
        // background sweep that runs well after the expiry, so a header can
        // still be present and already dead — keys.ts: reads check the stamp,
        // not the item's presence.
        if (!header || header.expiresAtSec <= nowSec) { dead.push(code); continue; }
        if (header.hidden) continue;
        const status = eventStatusOf(header.currentYear, header.yearCount);
        // FINISHED EVENTS DROP OFF, and their rows go with them: the room keeps
        // serving its teams until TTL, it simply stops being walkable-up-to.
        if (status === 'FINISHED') { dead.push(code); continue; }
        events.push({
          code: header.code,
          eventName: header.eventName,
          status,
          teams: Object.values(header.roster ?? {}).filter(t => t.joined).length,
          currentYear: header.currentYear,
          yearCount: header.yearCount,
        });
      }
      if (dead.length > 0) await this.removeLobbyRows(dead);

      const rank = (e: LobbyEvent) => (e.status === 'OPEN' ? 0 : 1);
      events.sort((a, b) => rank(a) - rank(b)
        || (rows[b.code]?.updatedAt ?? 0) - (rows[a.code]?.updatedAt ?? 0));
      return { events };
    });
  }

  setEventHidden(req: SetEventHiddenRequest): Promise<SetEventHiddenResponse> {
    return this.call(async () => {
      const code = requireString(req.code, 'code');
      if (typeof req.hidden !== 'boolean') {
        throw new SessionError('INVALID_REQUEST', 'hidden must be true or false.');
      }
      const h = hashToken(req.token);
      try {
        // ⚠ THE HOST CHECK IS THE CONDITION, NOT A READ-THEN-WRITE. Reading the
        // header first and then writing would be the same two-step the advance
        // path was corrected away from: the authority has to be part of the
        // write or it is a race with its own re-read.
        await this.db.doc.send(new UpdateCommand({
          TableName: this.db.table,
          Key: { pk: roomPk(code), sk: ROOM_HEADER_SK },
          // ⚠ `hidden` IS A DYNAMODB RESERVED KEYWORD, so it cannot appear in an
          // expression as itself — the write fails with "Attribute name is a
          // reserved keyword". Aliased through ExpressionAttributeNames, which
          // is the only reason this one field is written differently from
          // `updatedAt` and `rev` beside it. Caught by the --dynamo pass; the
          // localStorage and stub-server passes cannot see it, because neither
          // has an expression language to be reserved in.
          UpdateExpression: 'SET #hidden = :hid, updatedAt = :now ADD rev :one',
          ConditionExpression: 'attribute_exists(sk) AND hostTokenHash = :h',
          ExpressionAttributeNames: { '#hidden': 'hidden' },
          ExpressionAttributeValues: { ':hid': req.hidden, ':now': Date.now(), ':one': 1, ':h': h },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        }));
      } catch (err) {
        if (!(err instanceof ConditionalCheckFailedException)) throw err;
        if (!err.Item) throw new SessionError('ROOM_NOT_FOUND', `No room with code ${code}.`);
        throw new SessionError('NOT_HOST', 'Only the host may hide an event.');
      }
      const header = await this.getHeader(code);
      await this.writeLobbyRow(header);
      const view = await this.viewFor(header, 'host', null);
      return { room: view.room };
    });
  }

  editGame(req: EditGameRequest): Promise<EditGameResponse> {
    return this.call(async () => {
      const code = requireString(req.code, 'code');
      if (!req.years || typeof req.years !== 'object') {
        throw new SessionError('INVALID_REQUEST', 'years must be an object of year settings.');
      }
      const h = hashToken(req.token);
      // ⚠ READ, DECIDE, THEN WRITE CONDITIONED ON WHAT WAS READ — the host's
      // hash, the room's rev and its current year — so an edit cannot land on a
      // room that advanced (or was edited) between the read and the write and
      // change a year that has since been played. A lost race re-reads and
      // decides again, as join does.
      let lastFailure: SessionError | null = null;
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const header = await this.getHeader(code);
        if (header.hostTokenHash !== h) throw new SessionError('NOT_HOST', 'Only the host may change the game.');
        if (header.currentYear > header.yearCount) throw new SessionError('GAME_COMPLETE', 'The game is over: no year is left to change.');
        const lines = header.lines ?? ['WC', 'GL', 'Property'] as CoverageLine[];
        let out;
        try {
          out = applyGameEdit(
            { developmentLevels: header.developmentLevels ?? {}, developmentLevelsByYear: header.developmentLevelsByYear, shocks: header.shocks ?? [] },
            req.years,
            { firstEditable: header.currentYear, yearCount: header.yearCount, lines, by: 'Host', now: Date.now() },
          );
        } catch (e) {
          if (e instanceof GameEditError) throw new SessionError('INVALID_REQUEST', e.message);
          throw e;
        }
        const lockedTeams = Object.values(header.roster).filter(t => t.lockedYear === header.currentYear).map(t => t.name);
        if (out.edits.length === 0) {
          const view = await this.viewFor(header, 'host', null);
          return { room: view.room, edits: [], lockedTeams };
        }
        try {
          await this.db.doc.send(new UpdateCommand({
            TableName: this.db.table,
            Key: { pk: roomPk(code), sk: ROOM_HEADER_SK },
            UpdateExpression: 'SET shocks = :s, developmentLevelsByYear = :d, shocksOn = :on, editHistory = :hist, updatedAt = :now ADD rev :one',
            ConditionExpression: 'attribute_exists(sk) AND hostTokenHash = :h AND rev = :rev AND currentYear = :cy',
            ExpressionAttributeValues: {
              ':s': out.settings.shocks,
              ':d': out.settings.developmentLevelsByYear ?? {},
              // Pinned from the schedule as it stood before the first edit.
              ':on': header.shocksOn ?? (header.shocks ?? []).length > 0,
              ':hist': [...(header.editHistory ?? []), ...out.edits],
              ':now': Date.now(), ':one': 1, ':h': h, ':rev': header.rev, ':cy': header.currentYear,
            },
          }));
        } catch (err) {
          if (!(err instanceof ConditionalCheckFailedException)) throw err;
          lastFailure = new SessionError('TRANSPORT_FAILURE', 'The room changed while the edit was being made.', true);
          continue;
        }
        const fresh = await this.getHeader(code);
        const view = await this.viewFor(fresh, 'host', null);
        return { room: view.room, edits: out.edits, lockedTeams };
      }
      throw lastFailure ?? new SessionError('TRANSPORT_FAILURE', 'The room kept changing under this edit.', true);
    });
  }

  renameTeam(req: RenameTeamRequest): Promise<RenameTeamResponse> {
    return this.call(async () => {
      const code = requireString(req.code, 'code');
      const target = requireString(req.teamName, 'teamName').trim();
      const newName = requireString(req.newName, 'newName').trim();
      const h = hashToken(req.token);
      // ⚠ READ, DECIDE, THEN WRITE CONDITIONED ON THE ROOM'S rev, as editGame —
      // and CLAIM THE NEW NAME'S NAME# ITEM in the same transaction, the claim a
      // creating join takes, so a team joining under that exact name at the same
      // moment cannot also have it. The old display name's claim is released.
      let lastFailure: SessionError | null = null;
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const header = await this.getHeader(code);
        if (header.hostTokenHash !== h) throw new SessionError('NOT_HOST', 'Only the host may rename a team.');
        const roster = Object.entries(header.roster ?? {});
        const found = roster.find(([, t]) => t.name === target)
          ?? roster.find(([, t]) => sameTeamName(t.name, target) || (t.displayName !== undefined && sameTeamName(t.displayName, target)));
        if (!found) throw new SessionError('TEAM_NOT_FOUND', `${target} is not a team in this room.`);
        const [teamId, team] = found;
        const problem = teamNameProblem(newName);
        if (problem) throw new SessionError('INVALID_REQUEST', problem);
        const shown = teamDisplayName(team);
        if (newName === shown) {
          const view = await this.viewFor(header, 'host', null);
          return { room: view.room };
        }
        if (teamNameTaken(roster.map(([, t]) => t), newName, team)) {
          throw new SessionError('TEAM_TAKEN', `A team called ${newName} is already in this room.`);
        }
        const { byTeam } = rosterNumbers(header);
        const edit: GameEdit = {
          at: Date.now(), by: 'Host', yearNumber: Math.min(header.currentYear, header.yearCount),
          kind: 'team-renamed', teamNumber: byTeam.get(teamId) ?? team.teamNumber ?? 0, fromName: shown, toName: newName,
        };
        const pk = roomPk(code);
        const backToJoined = newName === team.name;
        const items: TransactItem[] = [
          { Update: {
            TableName: this.db.table,
            Key: { pk, sk: ROOM_HEADER_SK },
            UpdateExpression: (backToJoined ? 'REMOVE roster.#tid.displayName ' : 'SET roster.#tid.displayName = :n ')
              + (backToJoined ? 'SET ' : ', ') + 'editHistory = :hist, updatedAt = :now ADD rev :one',
            ConditionExpression: 'attribute_exists(sk) AND hostTokenHash = :h AND rev = :rev',
            ExpressionAttributeNames: { '#tid': teamId },
            ExpressionAttributeValues: {
              ...(backToJoined ? {} : { ':n': newName }),
              ':hist': [...(header.editHistory ?? []), edit],
              ':now': Date.now(), ':one': 1, ':h': h, ':rev': header.rev,
            },
          } },
        ];
        // The new name's claim (none needed going back to the joined name, whose claim the team holds).
        if (!backToJoined) {
          items.push({ Put: {
            TableName: this.db.table,
            Item: { pk, sk: nameSk(newName), teamId, expiresAtSec: header.expiresAtSec },
            ConditionExpression: 'attribute_not_exists(sk)',
          } });
        }
        // The old display name's claim, freed (never the joined name's).
        if (team.displayName !== undefined && team.displayName !== team.name) {
          items.push({ Delete: { TableName: this.db.table, Key: { pk, sk: nameSk(team.displayName) } } });
        }
        const tx = await this.transact(items);
        if (!tx.ok) {
          if (tx.failed.includes(1)) throw new SessionError('TEAM_TAKEN', `A team called ${newName} is already in this room.`);
          lastFailure = new SessionError('TRANSPORT_FAILURE', 'The room changed while the team was being renamed.', true);
          continue;
        }
        const fresh = await this.getHeader(code);
        const view = await this.viewFor(fresh, 'host', null);
        return { room: view.room, edit };
      }
      throw lastFailure ?? new SessionError('TRANSPORT_FAILURE', 'The room kept changing under this rename.', true);
    });
  }

  removeTeam(req: RemoveTeamRequest): Promise<RemoveTeamResponse> {
    return this.call(async () => {
      const code = requireString(req.code, 'code');
      const name = requireString(req.teamName, 'teamName').trim();
      const number = requireInteger(req.teamNumber, 'teamNumber');
      const h = hashToken(requireString(req.token, 'token'));
      const pk = roomPk(code);
      // ⚠ READ, DECIDE, THEN ONE TRANSACTION CONDITIONED ON THE ROOM'S rev AND ON
      // currentYear = 1, as renameTeam is on rev. So the removal and the first
      // advance cannot both land: an advance written first fails this condition
      // and the re-read refuses (EVENT_IN_PROGRESS); a removal written first makes
      // the advance's own roster condition fail, and it steps again without the
      // team (see advance). A post, join or lock under it bumps rev: read again.
      let lastFailure: SessionError | null = null;
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const header = await this.getHeader(code);
        if (header.hostTokenHash !== h) throw new SessionError('NOT_HOST', 'Only the host may remove a team.');
        if (!mayCreateTeam(eventStatusOf(header.currentYear, header.yearCount))) {
          throw new SessionError('EVENT_IN_PROGRESS', 'The game has started; teams can no longer be removed.');
        }
        // ⚠ NAME AND NUMBER BOTH: a retry after the name was reused finds no team.
        const { byTeam } = rosterNumbers(header);
        const found = Object.entries(header.roster ?? {})
          .find(([id, t]) => t.name === name && (byTeam.get(id) ?? t.teamNumber) === number);
        if (!found) throw new SessionError('TEAM_NOT_FOUND', `${name} is not a team in this room.`);
        const [teamId, team] = found;

        // Everything of the team's in the room's partition: its viewers and
        // hand-off links (found by teamId), and its decisions, results, draft,
        // market slices and reclaim counter (by key).
        const [viewers, handoffs, tokens, results, decisions, market] = await Promise.all([
          this.queryPrefix(pk, 'VIEW#'), this.queryPrefix(pk, 'HANDOFF#'), this.queryPrefix(pk, 'TOKEN#'),
          this.queryPrefix(pk, RESULT_PREFIX), this.queryPrefix(pk, decisionPrefix(teamId)),
          this.queryPrefix(pk, marketTeamPrefix(teamId)),
        ]);
        const own = (items: YearItem[]) => items.filter(i => i.teamId === teamId);
        const viewerHashes = own(viewers).map(i => i.sk.slice('VIEW#'.length));
        const all: Array<{ pk: string; sk: string }> = [
          { pk, sk: tokenSk(team.tokenHash) },
          { pk, sk: nameSk(team.name) },
          ...(team.displayName !== undefined && team.displayName !== team.name ? [{ pk, sk: nameSk(team.displayName) }] : []),
          ...(team.pin ? [{ pk: pinPk(team.pin), sk: PIN_SK }] : []),
          { pk, sk: attemptSk(teamId) },
          { pk, sk: draftSk(teamId, header.currentYear) },
          ...[...own(viewers), ...own(handoffs), ...own(tokens), ...own(results), ...decisions, ...market].map(i => ({ pk, sk: i.sk })),
        ];
        // One operation per item in a transaction: the current TOKEN# is also in `tokens`.
        const keys = all.filter((k, i) => all.findIndex(o => o.pk === k.pk && o.sk === k.sk) === i);

        // THE OPENING SHARES, without the team: year 0's set is never replaced by a
        // smaller one when posts arrive, so the removal rewrites it itself.
        let shares: { set: Record<string, unknown> | null } | null = null;
        if (header.marketSharesByYear?.['0']) {
          const byId = new Map<string, Record<string, TeamYearSummary>>();
          for (const item of results) {
            if (item.teamId === teamId) continue;
            const held = byId.get(item.teamId) ?? {};
            held[String(item.year)] = JSON.parse(item.body) as TeamYearSummary;
            byId.set(item.teamId, held);
          }
          const set = roomSharesFor(0, orderedRoster(header).filter(([id, e]) => id !== teamId && e.joined).map(([id, e]) => ({
            name: e.name, lockedYear: false, results: byId.get(id) ?? {},
          })), header.lines ?? LINE_ORDER);
          shares = { set: set ? set.byTeam as Record<string, unknown> : null };
        }

        const edit: GameEdit = {
          at: Date.now(), by: 'Host', yearNumber: Math.min(header.currentYear, header.yearCount),
          kind: 'team-removed', teamNumber: byTeam.get(teamId) ?? team.teamNumber ?? 0, fromName: teamDisplayName(team),
        };
        const sets = [
          'removedTokenHashes = list_append(if_not_exists(removedTokenHashes, :empty), :gone)',
          'editHistory = :hist', 'updatedAt = :now',
          ...(shares?.set ? ['marketSharesByYear.#zero = :shares'] : []),
        ];
        const removes = ['roster.#tid', ...(shares && !shares.set ? ['marketSharesByYear.#zero'] : [])];
        const header0: TransactItem = { Update: {
          TableName: this.db.table,
          Key: { pk, sk: ROOM_HEADER_SK },
          UpdateExpression: `SET ${sets.join(', ')} REMOVE ${removes.join(', ')} ADD rev :one`,
          ConditionExpression: 'attribute_exists(sk) AND hostTokenHash = :h AND rev = :rev AND currentYear = :first'
            + ' AND attribute_exists(roster.#tid)',
          ExpressionAttributeNames: { '#tid': teamId, ...(shares ? { '#zero': '0' } : {}) },
          ExpressionAttributeValues: {
            ':empty': [], ':gone': [team.tokenHash, ...viewerHashes],
            ':hist': [...(header.editHistory ?? []), edit],
            ':now': Date.now(), ':one': 1, ':h': h, ':rev': header.rev, ':first': 1,
            ...(shares?.set ? { ':shares': shares.set } : {}),
          },
        } };
        // ⚠ ONE TRANSACTION HOLDS THE HEADER AND UP TO 99 DELETES. A team with more
        // viewers than that has the rest deleted straight after: by then the header
        // already answers their hashes TEAM_REMOVED, so nothing left behind can act.
        const now = keys.slice(0, TRANSACT_MAX - 1);
        const later = keys.slice(TRANSACT_MAX - 1);
        const tx = await this.transact([header0, ...now.map(Key => ({ Delete: { TableName: this.db.table, Key } }))]);
        if (!tx.ok) {
          lastFailure = new SessionError('TRANSPORT_FAILURE', 'The room changed while the team was being removed.', true);
          continue;
        }
        for (const Key of later) await this.db.doc.send(new DeleteCommand({ TableName: this.db.table, Key }));
        const fresh = await this.getHeader(code);
        await this.writeLobbyRow(fresh);
        const view = await this.viewFor(fresh, 'host', null);
        return { room: view.room, edit };
      }
      throw lastFailure ?? new SessionError('TRANSPORT_FAILURE', 'The room kept changing under this removal.', true);
    });
  }

  advance(req: AdvanceRequest): Promise<AdvanceResponse> {
    return this.call(async () => {
      const code = requireString(req.code, 'code');
      let header = await this.getHeader(code);
      if (!Number.isInteger(req.expectedYear)) {
        throw new SessionError('INVALID_REQUEST', 'advance needs the year the caller expects the room to be on.');
      }
      const { role } = await this.resolve(header, req.token);
      if (role !== 'host') {
        throw new SessionError('NOT_HOST', 'Only the host may advance the year.');
      }
      const e = req.expectedYear;
      const h = hashToken(req.token);

      // ⚠ WHAT RIDES WITH THE YEAR CHANGE, in ONE transaction with it (so a team's
      // browser, which plays the year the moment currentYear moves, always finds
      // it): (1) real locking — a team unlocked for the year and never re-locked
      // plays its previous locked decisions, so its unlocked set is deleted; (2)
      // market competition — the year's market step, stored once.
      for (let attempt = 0; ; attempt++) {
        const extra = header.currentYear === e && e <= header.yearCount ? await this.advanceExtras(header, e) : [];
        if (extra.length === 0) break;
        const pk = roomPk(code);
        // ⚠ THE FIRST ADVANCE WRITES ONLY IF EVERY TEAM IT COUNTED IS STILL IN THE
        // ROOM (pr/remove-team). The host may remove a team until this advance
        // lands; a removal committed between this read and this write would
        // otherwise leave the removed team in the year's market step, with an
        // orphan MKT# slice. On that failure the room is still on year 1: read
        // again and step without the team. A removal arriving AFTER this write
        // meets currentYear = 2 and is refused (EVENT_IN_PROGRESS).
        const counted = e === 1 ? Object.keys(header.roster ?? {}) : [];
        const tx = await this.transact([{ Update: {
          TableName: this.db.table,
          Key: { pk, sk: ROOM_HEADER_SK },
          UpdateExpression: 'SET currentYear = :next, updatedAt = :now ADD rev :one',
          ConditionExpression: 'currentYear = :e AND currentYear <= yearCount AND hostTokenHash = :h'
            + counted.map((_, i) => ` AND attribute_exists(roster.#r${i})`).join(''),
          ...(counted.length > 0 ? { ExpressionAttributeNames: Object.fromEntries(counted.map((id, i) => [`#r${i}`, id])) } : {}),
          ExpressionAttributeValues: { ':e': e, ':next': e + 1, ':now': Date.now(), ':one': 1, ':h': h },
        } }, ...extra]);
        if (!tx.ok) {
          const old = await this.getHeader(code);
          if (old.hostTokenHash !== h) throw new SessionError('NOT_HOST', 'Only the host may advance the year.');
          if (old.currentYear === e + 1) {
            const view = await this.freshView(code, 'host', null);
            return { room: view.room, currentYear: old.currentYear, advanced: false };
          }
          if (old.currentYear > old.yearCount) throw new SessionError('GAME_COMPLETE', 'The game is already complete.');
          // A team removed under this advance (above): step again without it.
          if (old.currentYear === e && counted.some(id => !old.roster?.[id]) && attempt < MAX_ATTEMPTS) {
            header = old;
            continue;
          }
          throw new SessionError('WRONG_YEAR', `The room is on year ${old.currentYear}; that request expected year ${e}.`);
        }
        await this.writeLobbyRow(await this.getHeader(code));
        const view = await this.freshView(code, 'host', null);
        return { room: view.room, currentYear: e + 1, advanced: true };
      }

      try {
        await this.db.doc.send(new UpdateCommand({
          TableName: this.db.table,
          Key: { pk: roomPk(code), sk: ROOM_HEADER_SK },
          UpdateExpression: 'SET currentYear = :next, updatedAt = :now ADD rev :one',
          ConditionExpression: 'currentYear = :e AND currentYear <= yearCount AND hostTokenHash = :h',
          ExpressionAttributeValues: { ':e': e, ':next': e + 1, ':now': Date.now(), ':one': 1, ':h': h },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        }));
      } catch (err) {
        if (!(err instanceof ConditionalCheckFailedException)) throw err;
        if (!err.Item) throw new SessionError('ROOM_NOT_FOUND', `No room with code ${code}.`);
        const old = unmarshall(err.Item) as RoomHeader;
        // 1. Authority.
        if (old.hostTokenHash !== h) {
          throw new SessionError('NOT_HOST', 'Only the host may advance the year.');
        }
        // 2. The retry. No write, and success.
        if (old.currentYear === e + 1) {
          const view = await this.freshView(code, 'host', null);
          return { room: view.room, currentYear: old.currentYear, advanced: false };
        }
        // 3. Past the end.
        if (old.currentYear > old.yearCount) {
          throw new SessionError('GAME_COMPLETE', 'The game is already complete.');
        }
        // 4. A stale or invented expectation.
        throw new SessionError(
          'WRONG_YEAR',
          `The room is on year ${old.currentYear}; that request expected year ${e}.`,
        );
      }
      // START and FINISH — the first advance takes the event OPEN ->
      // IN_PROGRESS, the last IN_PROGRESS -> FINISHED. Written on EVERY advance
      // so the row's currentYear stays honest for the lobby; listEvents prunes
      // the row once the status it derives is FINISHED.
      await this.writeLobbyRow(await this.getHeader(code));
      const view = await this.freshView(code, 'host', null);
      return { room: view.room, currentYear: e + 1, advanced: true };
    });
  }

  /**
   * The writes that ride with advancing past year `y` (see advance): the
   * unlocked-and-not-relocked decision items to delete, and with the market on
   * the year's market step — MKY#<y> whole and each team's MKT#<teamId>#<y> slice.
   */
  private async advanceExtras(header: RoomHeader, y: number): Promise<TransactItem[]> {
    const pk = roomPk(header.code);
    const items: TransactItem[] = [];
    const roster = Object.entries(header.roster ?? {});
    for (const [teamId, entry] of roster) {
      if (entry.lockedYears?.[String(y)] === false) {
        items.push({ Delete: { TableName: this.db.table, Key: { pk, sk: decisionSk(teamId, y) } } });
      }
    }
    const level = marketLevelOf(header.market);
    if (level === 'off') return items;
    // Each joined team's latest LOCKED year at or before y, and its lock's market input.
    const latestYear = (entry: RosterEntry): number | null => {
      if (entry.lockedYears) {
        const ys = Object.entries(entry.lockedYears).filter(([k, v]) => v === true && Number(k) <= y).map(([k]) => Number(k));
        return ys.length ? Math.max(...ys) : null;
      }
      return entry.lockedYear !== null && entry.lockedYear <= y ? entry.lockedYear : null;
    };
    // ⚠ THE DECISION RESET (RoomView.decisionReset): only a lock OF THIS YEAR
    // counts as a lock; a team without one counts at the round-start input its
    // client posted on its year-before result item (`reset`), or is `missing`.
    // A room from before the reset keeps its latest lock at or before the year.
    const reset = header.decisionReset === true;
    const wanted = roster.filter(([, e]) => e.joined).map(([teamId, e]) => {
      const year = latestYear(e);
      return { teamId, e, year: reset ? (year === y ? y : null) : year };
    });
    const got = await this.getItems(wanted.filter(w => w.year !== null).map(w => ({ pk, sk: decisionSk(w.teamId, w.year!) })));
    const inputOf = new Map<string, MarketLockInput>();
    for (const it of got as Array<{ teamId?: string; market?: string }>) {
      if (it.teamId && it.market) inputOf.set(it.teamId, JSON.parse(it.market) as MarketLockInput);
    }
    const startOf = new Map<string, MarketLockInput>();
    if (reset) {
      const unlocked = wanted.filter(w => !inputOf.has(w.teamId));
      const starts = await this.getItems(unlocked.map(w => ({ pk, sk: resultSk(w.teamId, y - 1) })));
      for (const it of starts as Array<{ teamId?: string; roundStartMarket?: string }>) {
        if (it.teamId && it.roundStartMarket) startOf.set(it.teamId, JSON.parse(it.roundStartMarket) as MarketLockInput);
      }
    }
    const prevItem = y > 1 ? (await this.db.doc.send(new GetCommand({
      TableName: this.db.table, Key: { pk, sk: marketYearSk(y - 1) }, ConsistentRead: true,
    }))).Item as { body?: string } | undefined : undefined;
    // THE ASSESSMENT RULES (RoomView.assessmentRules): each joined team's limits
    // off the summary it posted for the year before (its result item's body); a
    // room without them reads nothing more and steps as before.
    let assessments: ReturnType<typeof assessmentLimitsForAdvance> | undefined;
    if (header.assessmentRules === 2) {
      const posted = await this.getItems(wanted.map(w => ({ pk, sk: resultSk(w.teamId, y - 1) })));
      const summaryOf = new Map<string, TeamYearSummary>();
      for (const it of posted as Array<{ teamId?: string; body?: string }>) {
        if (it.teamId && it.body) summaryOf.set(it.teamId, JSON.parse(it.body) as TeamYearSummary);
      }
      assessments = assessmentLimitsForAdvance(
        Object.fromEntries(wanted.map(w => [w.e.name, summaryOf.get(w.teamId)])),
        header.lines ?? LINE_ORDER, y, header.yearCount);
    }
    const { byTeam } = rosterNumbers(header);
    const stored = marketYearForAdvance({
      code: header.code, seed: header.seed, level, version: marketVersionOf(header.marketVersion),
      scale: marketScaleOf(header.marketScale),
      model: storedMarketModelOf(header.marketModel),
      lines: header.lines ?? LINE_ORDER, year: y,
      roster: wanted.map(w => ({
        name: w.e.name, teamNumber: byTeam.get(w.teamId) ?? w.e.teamNumber ?? 0,
        latest: w.year !== null && inputOf.has(w.teamId) ? { year: w.year, input: inputOf.get(w.teamId)! }
          : startOf.has(w.teamId) ? { year: y, input: startOf.get(w.teamId)!, reset: true } : undefined,
      })),
      previous: prevItem?.body ? JSON.parse(prevItem.body) as StoredMarketYear : undefined,
      ...(assessments ? { assessments } : {}),
    });
    items.push({ Put: { TableName: this.db.table, Item: {
      pk, sk: marketYearSk(y), year: y, body: JSON.stringify(stored), expiresAtSec: header.expiresAtSec,
    } } });
    for (const w of wanted) {
      const slice = stored.result[w.e.name];
      if (!slice) continue;
      items.push({ Put: { TableName: this.db.table, Item: {
        pk, sk: marketTeamSk(w.teamId, y), teamId: w.teamId, year: y, body: JSON.stringify(slice), expiresAtSec: header.expiresAtSec,
      } } });
    }
    return items;
  }

  // ---- read ------------------------------------------------------------

  /**
   * ⚠ AN OLDER ROOM'S TEAM NUMBERS, SAVED THE FIRST TIME IT IS READ. A header
   * written before numbers existed has no counter; its teams are numbered by
   * join order (rosterNumbers) and saved, so they never change after. Written
   * only while the counter is still absent — a join or another read that got
   * there first wins, with the same numbers. NO rev BUMP: the view is the same
   * before and after, since it numbers the same way.
   */
  private async saveTeamNumbers(header: RoomHeader): Promise<void> {
    if (header.nextTeamNumber !== undefined) return;
    const { byTeam, next, missing } = rosterNumbers(header);
    try {
      await this.db.doc.send(new UpdateCommand({
        TableName: this.db.table,
        Key: { pk: roomPk(header.code), sk: ROOM_HEADER_SK },
        UpdateExpression: 'SET nextTeamNumber = :next' + missing.map((_, i) => `, roster.#m${i}.teamNumber = :m${i}`).join(''),
        ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(nextTeamNumber)',
        ...(missing.length ? { ExpressionAttributeNames: Object.fromEntries(missing.map((id, i) => [`#m${i}`, id])) } : {}),
        ExpressionAttributeValues: { ':next': next, ...Object.fromEntries(missing.map((id, i) => [`:m${i}`, byTeam.get(id)!])) },
      }));
    } catch (e) {
      if (!(e instanceof ConditionalCheckFailedException)) throw e;
    }
  }

  read(req: ReadRequest): Promise<ReadResponse> {
    return this.call(async () => {
      const code = requireString(req.code, 'code');
      const token = req.token ? requireString(req.token, 'token') : undefined;
      const { header, viewerTeamId } = await this.getHeaderAndViewer(code, token ? hashToken(token) : null);
      await this.saveTeamNumbers(header);
      const { role, teamId } = await this.resolve(header, token, viewerTeamId);
      return this.viewFor(header, role, teamId);
    });
  }
}
