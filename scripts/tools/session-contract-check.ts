// ============================================================================
// THE SESSION CONTRACT HARNESS — the closest thing to a gate this layer gets.
//
// ⚠ WHY THIS IS NOT IN scripts/diagnostics. The gate manifest asserts that every
// file in that directory is in exactly one tier, and the 68 gates plus both
// baselines exist to hold a DETERMINISTIC ENGINE still. This checks a session
// layer: tokens, claims, redaction and carry-forward. It shares no baseline with
// them and putting it there would either fail the manifest check or dilute what
// a green sweep means. It runs on its own:
//
//   npx tsx scripts/tools/session-contract-check.ts
//
// WHAT IT IS FOR. The failure modes of a session layer are not numeric drift —
// they are a refresh that locks the real driver out of their own team, a host
// table that loses a lock to a race, a team silently reverted to engine defaults
// because it missed a deadline, and one team's decisions visible to another.
// Each of those is an assertion below.
//
// ⚠ IT RUNS TWICE: ONCE AGAINST EACH IMPLEMENTATION, AND THE ASSERTIONS ARE THE
// SAME OBJECT CODE BOTH TIMES. The localStorage one runs behind a memory shim;
// the HTTP one runs against the throwaway stub server over a real socket on
// 127.0.0.1. Nothing below the fixture line knows which is underneath — the only
// thing that changed to add the second pass was `transport()` returning a
// different object, which is the claim the contract was written to make. If a
// single assertion had needed weakening for one of them, THAT would have been
// the finding; none did.
//
// So it tests the contract, not the browser, and now demonstrably not the
// storage either.
//
// ⚠ AND TWICE MORE WITH --dynamo, AGAINST THE LAMBDA'S OWN CODE:
//
//   npx tsx scripts/tools/session-contract-check.ts --dynamo
//   npm run contract:dynamo
//
// The same assertions in-process against DynamoSessionTransport, then over a
// real socket through handler.ts — a few lines below turn an HTTP request into
// the API Gateway v2 event the Lambda receives, so the routing, the header, the
// status codes and the error body are what is being tested, not just the
// DynamoDB logic beneath them. Both run against one amazon/dynamodb-local
// container started here with `docker run` and removed afterwards. It needs
// Docker and NO AWS credentials: the SDK is handed dummy ones and pointed at
// 127.0.0.1, so nothing can reach a real account. Without the flag the run is
// exactly what it was — fast and Docker-free.
//
// ⚠ THE OVER-HTTP PASS RUNS THE MODULE'S OWN `handler`, configured only by
// environment variables, as the function is. Add --built (npm run
// contract:built) and the same pass runs again against dist-lambda/handler.zip's
// index.js — the artifact itself, not the source it came from. And every
// DynamoDB pass prints how many items it wrote to the container's table, and
// fails if that is zero: a pass that silently ran against something else would
// otherwise read as green.
//
// ⚠ WHAT THE 144 DO NOT REACH, so a green run is not over-read. Every block is
// sequential, so none of the races the Lambda's conditions exist for is
// exercised here (rooms.ts lists them). And the completion block advances past
// the end once; nothing retries the advance that COMPLETED the game, which is
// the case advance's ordering trap breaks.
// ============================================================================

import { createServer, type Server } from 'node:http';
import { execFileSync } from 'node:child_process';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
// Types only at the top: the SDK and the server modules are imported inside
// dynamoPasses, so a run without --dynamo loads none of them.
import type { makeHandler } from '../../src/session/server/handler';
import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalSessionTransport, ROOM_KEY_PREFIX } from '../../src/session/localTransport';
import { HttpSessionTransport } from '../../src/session/httpTransport';
import type { SessionTransport } from '../../src/session/contract';
import { isSessionError, newSessionToken, SessionError, type SessionErrorCode, type JsonValue } from '../../src/session/contract';
import type { CoverageLine } from '../../src/types/simulation';
import { decisionsForYear, decisionsToJson, governingYear } from '../../src/session/client/decisions';
import { resetDecisionSet } from '../../src/utils/decisionDefaults';
/** Compact JSON, for comparing two decision sets whole. */
const jsonOf = (x: unknown) => JSON.stringify(x);
import { buildTeamGame, replayTeamYears } from '../../src/session/client/buildGame';
import { marketLockInputFor } from '../../src/session/client/marketLock';
import { roundStartDecisions } from '../../src/utils/decisionDefaults';
import { gameShocksOn } from '../../src/utils/shockLosses';
import { marketByYearForEngine } from '../../src/session/market';
import { marketParams } from '../../src/utils/market/marketStep';
import type { MarketLockInput } from '../../src/session/contract';
import { SHOCK_EVENTS } from '../../src/utils/shockLosses';
import { developmentLevelOf } from '../../src/utils/adverseDevelopment';
import type {
  RoomView, TeamLineDecisions, TeamYearFigures, TeamYearSummary,
} from '../../src/session/contract';

// A posted scoreboard row. Every field is a RESULT_METRICS key — see
// TeamYearFigures in the contract.
const figures = (surplus: number): TeamYearFigures => ({
  endingSurplus: surplus,
  actualLossRatioPricingBasis: 0.82,
  poolPremium: 4_000_000,
  activeExposure: 41,
  selectedFundingConfidenceLevel: 0.6,
  netUltimateLoss: 3_300_000,
});
// ⚠ THE DEVELOPED COLUMN RESTATES EVERY ACCIDENT YEAR UP TO `year`, which is
// what makes it a triangle column rather than a point. The fixture grows it the
// way a real post does: every prior accident year, re-valued.
const developedTo = (year: number, factor: number): Record<string, number> =>
  Object.fromEntries(Array.from({ length: year + 1 }, (_, ay) => [String(ay), 1_000_000 * (ay + 1) * factor]));

// A decisions block carrying a MARKER VALUE the redaction assertions can
// search the whole serialised view for, exactly as the opaque stream's
// 'secret-a' marker is used. 0.37 is not a stop any default would produce.
const DECISION_MARKER = 0.37;
const lineDecisions = (): TeamLineDecisions => ({
  confidenceLevel: DECISION_MARKER,
  atExpected: false,
  // Not the default cover, so a transport that substituted the default
  // would fail the read-back below.
  reinsuranceOption: 'working',
  // Not the defaults (0 and 0), so a transport that substituted one fails —
  // and above the sliders' old 5% top (0-10% since they widened), so a
  // transport that clipped to the old range fails too.
  nonRenewal: 0.10,
  newMembers: 0.08,
  riskControlPct: 0.03,
  dividendAmount: 2_000_000,
  assessmentAmount: 0,
  allocation: { cashPct: 0.2, bondsPct: 0.6, equitiesPct: 0.2 },
});

const summaryFor = (
  year: number,
  surplus: number,
  lines: CoverageLine[] = ['WC'],
  factor = 1,
  withDecisions = false,
): TeamYearSummary => ({
  yearNumber: year,
  calendarYear: 2025 + year,
  pool: figures(surplus),
  byLine: Object.fromEntries(lines.map(l => [l, figures(surplus)])),
  developed: {
    pool: developedTo(year, factor),
    byLine: Object.fromEntries(lines.map(l => [l, developedTo(year, factor)])),
  },
  // Year 0 never carries decisions — see TeamYearSummary.decisions.
  ...(withDecisions && year > 0
    ? { decisions: Object.fromEntries(lines.map(l => [l, lineDecisions()])) }
    : {}),
  // The worlds' spread (loss engine commit 4b) rides with the decisions: a played
  // year carries it, the opening position does not. Off-centre on purpose, so a
  // transport that recomputed or defaulted it would fail the read-back.
  ...(withDecisions && year > 0
    ? { surplusRange: { min: surplus - 123, median: surplus + 7, max: surplus + 456 } }
    : {}),
});

// ---------------------------------------------------------------- shim

class MemoryStorage {
  private map = new Map<string, string>();
  get length(): number { return this.map.size; }
  clear(): void { this.map.clear(); }
  getItem(k: string): string | null { return this.map.has(k) ? this.map.get(k)! : null; }
  setItem(k: string, v: string): void { this.map.set(k, String(v)); }
  removeItem(k: string): void { this.map.delete(k); }
  key(i: number): string | null { return [...this.map.keys()][i] ?? null; }
}

(globalThis as unknown as { localStorage: unknown }).localStorage = new MemoryStorage();

// ⚠ NODE'S OWN navigator.locks IS SHUT OFF HERE, DELIBERATELY. localTransport's
// withRoomLock already falls back to running synchronously when no lock
// manager exists — the comment there says "the harness runs under a DOM-less
// Node". That was true until Node started shipping navigator.locks itself
// (confirmed present as of Node v24.21.0, this harness's target), which is
// where the fallback stopped applying. Node's implementation does not release
// the lock when the callback throws, so the very first validation rejection in
// this file wedges every withRoomLock call after it: no error, no output, a
// clean process exit with the hung promise simply abandoned. One process runs
// every pass here, so blanking it once at the top is enough.
Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true });

// ---------------------------------------------------------------- asserts

const failures: string[] = [];
let checks = 0;

function ok(cond: boolean, what: string): void {
  checks++;
  if (!cond) failures.push(what);
}

// ⚠ A LEAK SEARCH MATCHES THE SECRET AS A WHOLE VALUE, NEVER AS BARE DIGITS.
// A view carries 13-digit times (createdAt, updatedAt), so a plain substring
// search for a 4-digit recovery code or a 6-digit PIN failed by chance whenever
// the code happened to sit inside a timestamp ("7893" in 1797893258493) — about
// 1 in 750 each time the recovery-code assertion ran. A string secret is
// searched as its JSON string, quoted, and as that string escaped one level (a
// payload stored as a JSON string). A number secret is searched as a whole JSON
// number, so 0.37 is not found in 0.3712 or 10.37.
function carries(view: unknown, secret: string | number): boolean {
  const json = JSON.stringify(view);
  if (typeof secret === 'number') {
    const n = JSON.stringify(secret).replace(/[.+]/g, '\\$&');
    return new RegExp(`(?<![\\d.])${n}(?![\\d.eE])`).test(json);
  }
  const quoted = JSON.stringify(secret);
  return json.includes(quoted) || json.includes(JSON.stringify(quoted).slice(1, -1));
}

function eq<T>(actual: T, expected: T, what: string): void {
  checks++;
  if (actual !== expected) failures.push(`${what}: expected ${String(expected)}, got ${String(actual)}`);
}

// Assert a call rejects with a specific code. A session layer's error codes are
// what every UI branches on, so a wrong code is a real defect, not a detail.
async function rejects(p: Promise<unknown>, code: SessionErrorCode, what: string): Promise<void> {
  checks++;
  try {
    await p;
    failures.push(`${what}: expected rejection ${code}, but it resolved`);
  } catch (e) {
    if (!isSessionError(e)) failures.push(`${what}: threw a non-SessionError: ${String(e)}`);
    else if (e.code !== code) failures.push(`${what}: expected ${code}, got ${e.code}`);
  }
}

// ---------------------------------------------------------------- fixture

const TEAMS = ['Harbour Mutual', 'Cedar Valley', 'Tri-County'];

// ⚠ THE ONE SEAM BETWEEN THE TWO PASSES. Everything else in this file is
// written against the interface and cannot tell the difference.
let makeTransport: () => SessionTransport & { faults: { failNext(code?: SessionErrorCode, m?: string): void; failAll(code?: SessionErrorCode, m?: string): void; setLatency(ms: number): void; clear(): void } };

function transport() {
  return makeTransport();
}

/**
 * ⚠ THE STORE, REACHED AROUND THE INTERFACE — set by each pass, used only by the
 * TEAM NUMBERS block: to make an OLDER ROOM (numbers taken off the stored record,
 * as one written before they existed), to take a team out of a room (no endpoint
 * does), and to read what the room stores rather than what a view shows.
 */
interface StoreHooks {
  unnumber(code: string): Promise<void>;
  dropTeam(code: string, name: string): Promise<void>;
  stored(code: string): Promise<{ next?: number; byName: Record<string, number | undefined> }>;
  /** MARKET COMPETITION: take the room's market setting off the stored record — a room from before the setting. */
  unmarket(code: string): Promise<void>;
  /** MARKET VERSION: take the room's version off the stored record — a room from before the option. */
  unversion(code: string): Promise<void>;
  /** MARKET LEVEL RESCALE: take the room's level-table stamp off the stored record — a New room from before the rescale. */
  unscale(code: string): Promise<void>;
  /** THE MARKET MODEL (pr/residual-market): take the room's marketModel off the stored record — a room from before the option. */
  unmodel(code: string): Promise<void>;
  /** THE DECISION RESET: take the room's decisionReset stamp off the stored record — a room from before the reset. */
  unreset(code: string): Promise<void>;
  /** THE ASSESSMENT RULES (pr/assessment-rules): take the room's assessmentRules stamp off the stored record — a room from before the rules. */
  unassess(code: string): Promise<void>;
  /**
   * TEAM-CHOSEN POOL NAMES: take teamPoolNames off the stored room — a room from
   * before teams named their pools — and, given `from`/`to`, store one team's
   * name as an older room may hold it (shorter than the rules allow today).
   */
  legacyRoom(code: string, from?: string, to?: string): Promise<void>;
  /**
   * REMOVE A TEAM (pr/remove-team): the stored identity of a team — its id
   * (the local record's is its name) — read BEFORE a removal, and afterwards
   * everything still stored that names that id or its PIN, by key. Empty when
   * the removal left nothing behind.
   */
  teamId(code: string, name: string): Promise<string>;
  leftovers(code: string, id: string, pin?: string): Promise<string[]>;
}
let store: StoreHooks;

/** The localStorage room record — the localStorage pass and the stub server's store alike. */
const localStore: StoreHooks = (() => {
  type Rec = { nextTeamNumber?: number; market?: string; marketVersion?: string; marketScale?: number; marketModel?: string; decisionReset?: boolean; assessmentRules?: number; teamPoolNames?: boolean; teams: Array<{ name: string; teamNumber?: number }> };
  const get = (code: string): Rec => JSON.parse(globalThis.localStorage.getItem(ROOM_KEY_PREFIX + code)!) as Rec;
  const put = (code: string, r: Rec) => globalThis.localStorage.setItem(ROOM_KEY_PREFIX + code, JSON.stringify(r));
  return {
    async unnumber(code) { const r = get(code); delete r.nextTeamNumber; for (const x of r.teams) delete x.teamNumber; put(code, r); },
    async dropTeam(code, name) { const r = get(code); r.teams = r.teams.filter(x => x.name !== name); put(code, r); },
    async stored(code) { const r = get(code); return { next: r.nextTeamNumber, byName: Object.fromEntries(r.teams.map(x => [x.name, x.teamNumber])) }; },
    async unmarket(code) { const r = get(code); delete r.market; put(code, r); },
    async unversion(code) { const r = get(code); delete r.marketVersion; put(code, r); },
    async unscale(code) { const r = get(code); delete r.marketScale; put(code, r); },
    async unmodel(code) { const r = get(code); delete r.marketModel; put(code, r); },
    async unreset(code) { const r = get(code); delete r.decisionReset; put(code, r); },
    async unassess(code) { const r = get(code); delete r.assessmentRules; put(code, r); },
    async legacyRoom(code, from, to) {
      const r = get(code); delete r.teamPoolNames;
      if (from && to) for (const x of r.teams) if (x.name === from) x.name = to;
      put(code, r);
    },
    async teamId(_code, name) { return name; },
    async leftovers(code, id, pin) {
      // The local record keys a team's PIN, reclaim counter and hand-off links by
      // its NAME; a team that joined under the freed name may hold them anew, so
      // this is read before any such join.
      const ls = globalThis.localStorage;
      const out: string[] = [];
      if (pin && ls.getItem(`ripple.session.v1.pin.${pin}`) !== null) out.push(`pin.${pin}`);
      if (ls.getItem(`ripple.session.v1.attempt.${code}.${id}`) !== null) out.push('attempt');
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i)!;
        if (k.startsWith(`ripple.session.v1.handoff.${code}.`) && (JSON.parse(ls.getItem(k)!) as { teamName: string }).teamName === id) out.push(k);
      }
      const r = JSON.parse(ls.getItem(ROOM_KEY_PREFIX + code)!) as { teams: Array<{ name: string }>; viewers: Array<{ teamName: string }> };
      if (r.teams.some(x => x.name === id)) out.push('team record');
      if (r.viewers.some(v => v.teamName === id)) out.push('viewer record');
      return out;
    },
  };
})();

/**
 * Advance one year the way a real client does: from the year it can SEE.
 *
 * ⚠ IT READS FIRST, WHICH IS THE POINT RATHER THAN A CONVENIENCE.
 * HostRoomScreen compare-and-swaps on its polled `room.currentYear`, so a
 * harness that passed a year it had counted itself would be testing a client
 * nobody wrote. The idempotency assertions below pass the year EXPLICITLY,
 * because there the whole question is what happens when the expectation and
 * the room disagree.
 */
async function step(t: SessionTransport, code: string, token: string) {
  const { room } = await t.read({ code, token });
  return t.advance({ code, token, expectedYear: room.currentYear });
}

async function freshRoom(t: SessionTransport) {
  return t.createRoom({
    hostToken: newSessionToken(),
    seed: '7',
    yearCount: 3,
    startingYear: 2026,
    eventName: 'Ripple Game',
    expectedTeams: 3,
    // ⚠ THE ROOM DECLARES ITS LINES NOW. Every team in the fixture plays WC
    // only, which is what each of them used to ask for at join.
    lines: WC,
    shocks: [{ shockId: 'pandemic', yearNumber: 2 }],
  });
}

// The fixture room plays WC only, so every team in it does too. A check that
// cares about a different set creates its own room — a team cannot ask.
const WC: CoverageLine[] = ['WC'];


const decisionsFor = (year: number, marker: string): JsonValue =>
  ({ yearNumber: year, marker } as JsonValue);

// ---------------------------------------------------------------- seeds

const seedRoom = (t: SessionTransport, seed: string) =>
  t.createRoom({ hostToken: newSessionToken(), seed, yearCount: 3, startingYear: 2026, eventName: 'p', expectedTeams: 3, shocks: [], lines: WC });

/**
 * THE ROOM SEEDS (pr/named-scenarios). Accepted: "1" and "20", the designed
 * slots' ends, and the named "21" Staff Retreat and "22" Test Seed — each room
 * created and carrying its seed. Refused with INVALID_REQUEST: "0" and "23",
 * just outside 1–22, and the malformed ("07", "7 ", "", an old eight-character
 * id, the name itself, Staff Retreat's raw seed).
 */
async function seedAssertions(t: SessionTransport): Promise<void> {
  for (const seed of ['1', '20', '21', '22']) {
    checks++;
    try {
      const r = await seedRoom(t, seed);
      eq(r.room.seed, seed, `a room seeded "${seed}" carries its seed`);
    } catch (e) {
      failures.push(`a room seeded "${seed}" (${seed === '21' ? 'Staff Retreat' : seed === '22' ? 'Test Seed' : 'a designed scenario'}) is accepted: refused with ${isSessionError(e) ? e.code : String(e)}`);
    }
  }
  for (const seed of ['0', '23', '07', '7 ', '', 'MAMC6EA4', 'Staff Retreat', '82670']) {
    await rejects(seedRoom(t, seed), 'INVALID_REQUEST', `a room seeded "${seed}", not a scenario from 1 to 22, is refused`);
  }
}

/** Run the seed assertions against a wrong transport; true if they caught it (and their failures are dropped). */
async function seedAssertionsCatch(wrong: SessionTransport): Promise<boolean> {
  const at = failures.length, counted = checks;
  await seedAssertions(wrong);
  const caught = failures.length > at;
  failures.length = at;
  checks = counted; // the control's own assertions are not the contract's: only its verdict counts
  return caught;
}

/** `t` with createRoom replaced; every other endpoint is t's own. */
function withCreate(t: SessionTransport, createRoom: SessionTransport['createRoom']): SessionTransport {
  return new Proxy(t, { get: (o, k) => (k === 'createRoom' ? createRoom : (o as never)[k as never]) }) as SessionTransport;
}

async function seedControls(t: SessionTransport): Promise<void> {
  const create = t.createRoom.bind(t);
  const refusing = (seed: string) => withCreate(t, req =>
    req.seed === seed ? Promise.reject(new SessionError('INVALID_REQUEST', 'The seed must be a scenario from 1 to 20.')) : create(req));
  // CONTROL A: the old gate — 21 refused, as "1 to 20" refused it.
  ok(await seedAssertionsCatch(refusing('21')), 'CONTROL: a transport refusing "21" (Staff Retreat) fails the seed assertions');
  // CONTROL B: 22 refused.
  ok(await seedAssertionsCatch(refusing('22')), 'CONTROL: a transport refusing "22" (Test Seed) fails the seed assertions');
  // CONTROL C: 23 accepted (opened as a real room, so the call resolves).
  ok(await seedAssertionsCatch(withCreate(t, req => create(req.seed === '23' ? { ...req, seed: '1' } : req))),
     'CONTROL: a transport accepting "23" fails the seed assertions');
}

// ---------------------------------------------------------------- run

async function main(): Promise<void> {
  // ---- createRoom ------------------------------------------------------
  {
    const t = transport();
    const created = await freshRoom(t);

    ok(/^[A-Z2-9]{6}$/.test(created.code), 'room code is six unambiguous characters');
    ok(created.hostToken.length >= 16, 'host token is not guessable-short');
    eq(created.room.currentYear, 1, 'a new room starts on year 1');
    eq(created.room.status, 'lobby', 'a room with nobody joined is in lobby');
    // ⚠ A ROOM OPENS EMPTY NOW. Teams are created by joining, because a team's
    // name and its lines are one act of setup performed by the team itself.
    eq(created.room.teams.length, 0, 'a new room has no teams — they are created by joining');
    eq(created.room.expectedTeams, 3, 'the room carries how many teams the host expects');
    eq(created.room.eventName, 'Ripple Game', 'the room is named for the EVENT, not a pool');

    // The shock list is CARRIED. Nothing consumes it yet — see the note in
    // contract.ts — but it must survive the round trip or the seam that lands
    // later will have nothing to read.
    eq(created.room.shocks.length, 1, 'the room carries its shock list');
    eq(created.room.shocks[0].shockId, 'pandemic', 'the carried shock keeps its catalog id');
    eq(created.room.shocks[0].yearNumber, 2, 'the carried shock keeps its fire year');

    // ⚠ A ROOM VIEW MUST NEVER CARRY THE HOST TOKEN. It is handed back once at
    // creation and is the only thing standing between a player and the advance
    // control.
    ok(!JSON.stringify(created.room).includes(created.hostToken), 'the room view never discloses the host token');

    await rejects(
      t.createRoom({ hostToken: newSessionToken(), seed: '1', yearCount: 0, startingYear: 2026, eventName: 'p', expectedTeams: 3, shocks: [], lines: WC }),
      'INVALID_REQUEST', 'a zero-year game is refused',
    );
    await rejects(
      t.createRoom({ hostToken: newSessionToken(), seed: '1', yearCount: 3, startingYear: 2026, eventName: 'p', expectedTeams: 0, shocks: [], lines: WC }),
      'INVALID_REQUEST', 'a room expecting no teams is refused',
    );
    // ⚠ THE SEED IS THE SCENARIO: "1" TO "20", AND THE NAMED "21" (STAFF
    // RETREAT) AND "22" (TEST SEED) (pr/named-scenarios; contract's ROOM_SEEDS).
    // Every other seed is refused, by the handler as by the local transport.
    await seedAssertions(t);
    // ⚠ AND THE ASSERTIONS ARE SHOWN TO BITE: three controls run the same
    // assertions against this transport wrapped to behave wrongly, and each
    // must FAIL them. Their failures are counted and then removed, so only a
    // control that PASSES (an assertion that would not notice) is a failure.
    // And RUN against the real gate (ROOM_SEEDS), not only the wrappers:
    // aws's "1" to "20" fails 2 per pass ("21" and "22" refused, INVALID_REQUEST);
    // a ROOM_SEEDS admitting "23" fails 1 per pass (it resolved).
    await seedControls(t);
    await rejects(t.read({ code: 'ZZZZZZ' }), 'ROOM_NOT_FOUND', 'an unknown code is not found');
  }

  // ---- join, rejoin, claims -------------------------------------------
  {
    const t = transport();
    const { code, hostToken } = await freshRoom(t);

    const a = await t.join({ code, teamName: TEAMS[0], role: 'player' });
    eq(a.rejoined, false, 'a first join is not a rejoin');
    eq(a.teamName, TEAMS[0], 'the joiner gets the team it asked for');

    // ⚠ THE FAILURE MODE THIS EXISTS FOR. A refresh must not read as a second
    // person claiming a taken team — that locks the real driver out of their
    // own game for the rest of the session.
    const again = await t.join({ code, teamName: TEAMS[0], role: 'player', token: a.teamToken });
    eq(again.rejoined, true, 'the same token returning to the same team is a rejoin');
    eq(again.teamToken, a.teamToken, 'a rejoin keeps the original token rather than issuing a new one');

    await rejects(
      t.join({ code, teamName: TEAMS[0], role: 'player' }),
      'TEAM_TAKEN', 'a different browser cannot take a name already in the room',
    );
    // ⚠ THE INVERSE OF THE OLD RULE. A name nobody has used is not an error for
    // a player — it is how a team comes into being.
    const invented = await t.join({ code, teamName: 'Nobody FC', role: 'player' });
    eq(invented.teamName, 'Nobody FC', 'a player names its own team into existence');
    await rejects(
      t.join({ code, teamName: 'Nobody FC', role: 'player' }),
      'TEAM_TAKEN', 'a second player cannot reuse a name already in the room',
    );
    await rejects(
      t.join({ code, teamName: 'Ghost FC', role: 'viewer' }),
      'TEAM_NOT_FOUND', 'a viewer cannot watch a team that does not exist',
    );

    // A viewer never claims, so landing as a viewer by accident blocks nobody —
    // and any number of people may watch the same team. The team has to exist
    // first now, so a player creates it.
    const driver = await t.join({ code, teamName: TEAMS[1], role: 'player' });
    const v1 = await t.join({ code, teamName: TEAMS[1], role: 'viewer' });
    const v2 = await t.join({ code, teamName: TEAMS[1], role: 'viewer' });
    ok(v1.teamToken !== v2.teamToken, 'two viewers of one team get distinct tokens');
    ok(v1.teamToken !== driver.teamToken, "a viewer's token is not the driver's");
    const afterViewers = await t.read({ code, token: hostToken });
    const watched = afterViewers.room.teams.find(x => x.name === TEAMS[1])!;
    eq(watched.joined, true, 'the team is joined because its PLAYER joined it');
    eq(afterViewers.room.teams.length, 3, 'watching adds no team row');

    await rejects(
      t.submit({ code, token: v1.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'viewer') }),
      'BAD_TOKEN', 'a viewer token cannot submit',
    );
    await rejects(t.read({ code, token: 'not-a-real-token' }), 'BAD_TOKEN', 'a forged token is rejected');
  }

  // ---- submit, lock, authority ----------------------------------------
  {
    const t = transport();
    const { code, hostToken } = await freshRoom(t);
    const players = [];
    for (const name of TEAMS) players.push(await t.join({ code, teamName: name, role: 'player' }));

    const s = await t.submit({ code, token: players[0].teamToken, yearNumber: 1, decisions: decisionsFor(1, 'y1-a') });
    eq(s.room.teams[0].locked, true, 'a submit locks that team for the current year');
    eq(s.room.teams[1].locked, false, 'one team locking does not lock another');

    await rejects(
      t.submit({ code, token: players[1].teamToken, yearNumber: 2, decisions: decisionsFor(2, 'early') }),
      'WRONG_YEAR', 'decisions for a year the room is not on are refused',
    );

    // ⚠ AUTHORITY IS ENFORCED, NOT HIDDEN. The player's screen has no advance
    // button, but that is a UI fact; this is the one that matters.
    await rejects(
      t.advance({ code, token: players[0].teamToken, expectedYear: 1 }),
      'NOT_HOST', 'a team token cannot advance the year',
    );
    await rejects(t.advance({ code, token: 'nope', expectedYear: 1 }), 'BAD_TOKEN', 'a forged token cannot advance the year');

    const adv = await step(t, code, hostToken);
    eq(adv.currentYear, 2, 'the host advances the room to year 2');
    const afterAdv = await t.read({ code, token: hostToken });
    ok(afterAdv.room.teams.every(x => !x.locked), 'advancing clears every teamlock for the new year');
    eq(afterAdv.room.teams[0].lockedYear, 1, 'the year a team last locked survives the advance');
  }

  // ---- the decision reset (was carry-forward) -------------------------
  {
    const t = transport();
    const { code, hostToken } = await freshRoom(t);
    const p = await t.join({ code, teamName: TEAMS[0], role: 'player' });
    eq((await t.read({ code })).room.decisionReset, true, 'a new room carries the decision reset (RoomView.decisionReset)');

    await t.submit({ code, token: p.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'deliberate') });
    await step(t, code, hostToken);

    // ⚠ THE RESET, WHICH REPLACED CARRY-FORWARD. The team did NOT lock year 2,
    // so it plays the round's start — the reset — never its year-1 choice.
    const mine = await t.read({ code, token: p.teamToken });
    eq(mine.room.currentYear, 2, 'the room moved on to year 2');
    eq(mine.room.teams[0].locked, false, 'the team has not locked for year 2');
    eq(governingYear(2, mine.you.decisionsByYear), null, 'no lock governs year 2 — year 1\'s does not carry into it');
    const played2 = decisionsForYear(2, mine.you.decisionsByYear, true, mine.room.decisionReset === true);
    eq((played2 as unknown as { marker?: string }).marker, undefined, 'the unlocked year does not play the year-1 lock');
    eq(jsonOf(played2), jsonOf(resetDecisionSet(2, true)), 'it plays the reset: Expected, no cover, 0% sliders, no dividend or assessment, the default mix');
  }

  // ---- the decision history -------------------------------------------
  {
    const t = transport();
    // Its own room: this block needs six years, and the shared fixture is three.
    const { code, hostToken } = await t.createRoom({
      hostToken: newSessionToken(),
      seed: '7', yearCount: 6, startingYear: 2026,
      eventName: 'History', expectedTeams: 1, shocks: [], lines: WC,
    });
    const p = await t.join({ code, teamName: TEAMS[0], role: 'player' });

    // Lock years 1 and 2 with DIFFERENT sets, skip 3, lock 4.
    await t.submit({ code, token: p.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'y1') });
    await step(t, code, hostToken);
    await t.submit({ code, token: p.teamToken, yearNumber: 2, decisions: decisionsFor(2, 'y2') });
    await step(t, code, hostToken);
    await step(t, code, hostToken);   // year 3 never locked
    await t.submit({ code, token: p.teamToken, yearNumber: 4, decisions: decisionsFor(4, 'y4') });

    const mine = await t.read({ code, token: p.teamToken });
    const h = mine.you.decisionsByYear;
    eq(Object.keys(h ?? {}).sort().join(','), '1,2,4', 'every locked year is kept, and only those');

    // ⚠ THE ASSERTION THE OLD SHAPE COULD NOT MAKE. With one slot, every one of
    // these read 'y4' — which is precisely why a reload replayed years the team
    // never played.
    const marker = (y: number) => (decisionsForYear(y, h) as unknown as { marker?: string }).marker;
    eq(marker(1), 'y1', 'year 1 replays on year 1');
    eq(marker(2), 'y2', 'year 2 replays on year 2, NOT on the latest set');
    eq(marker(3), undefined, 'the skipped year 3 plays the reset, not year 2 — the last lock before it no longer carries');
    eq(jsonOf(decisionsForYear(3, h)), jsonOf(resetDecisionSet(3, true)), 'the skipped year plays exactly the reset');
    eq(marker(4), 'y4', 'year 4 replays on year 4');
    eq(governingYear(3, h), null, 'and no lock governs a skipped year');
    // A room from before the reset (decisionReset absent) keeps its old rule, so its replays do not move.
    eq((decisionsForYear(3, h, true, false) as unknown as { marker: string }).marker, 'y2', 'in a room from before the reset, the skipped year still plays the last lock before it');

    // Re-submitting a year replaces THAT year and leaves the others alone.
    await step(t, code, hostToken);
    await t.submit({ code, token: p.teamToken, yearNumber: 5, decisions: decisionsFor(5, 'y5') });
    const after = await t.read({ code, token: p.teamToken });
    eq(marker(1), 'y1', 'a later submit does not disturb an earlier year');
    eq(Object.keys(after.you.decisionsByYear ?? {}).sort().join(','), '1,2,4,5', 'the history grows by one');
  }

  // ---- results ---------------------------------------------------------
  {
    const t = transport();
    const { code, hostToken } = await freshRoom(t);
    const p = await t.join({ code, teamName: TEAMS[0], role: 'player' });

    await t.submit({ code, token: p.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'y1') });
    await step(t, code, hostToken);

    // A result is for a year already processed, so it arrives for a year BEHIND
    // the room's current one. That is the normal case, not an error.
    const posted = await t.submit({ code, token: p.teamToken, yearNumber: 1, result: summaryFor(1, 1234) });
    eq(posted.room.teams[0].resultYear, 1, 'a result for a completed year is accepted');
    eq(posted.you.lastResult?.pool.endingSurplus, 1234, 'the posting team reads its own result back');

    // ⚠ THE HOST READS THE SCOREBOARD, AND THAT IS DELIBERATE. Decisions stay
    // redacted from the host (asserted below); a posted result is the thing the
    // room exists to compare, and the Teams tab is where it is read.
    const asHost = await t.read({ code, token: hostToken });
    const held = (r: RoomView, y: number) => r.teams[0].resultsByYear?.[String(y)];
    eq(held(asHost.room, 1)?.pool.endingSurplus, 1234, "the host's table carries a posted result");
    eq(held(asHost.room, 1)?.byLine.WC?.endingSurplus, 1234, 'and carries the per-line slice it needs');
    eq(held(asHost.room, 1)?.byLine.GL, undefined,
       'a line the team does not write has NO entry — absent, not zero');

    await rejects(
      t.submit({ code, token: p.teamToken, yearNumber: 9, result: summaryFor(9, 0) }),
      'WRONG_YEAR', 'a result from the future is refused',
    );
    await rejects(
      t.submit({ code, token: p.teamToken, yearNumber: 2 }),
      'INVALID_REQUEST', 'a submit carrying neither decisions nor a result is refused',
    );
  }

  // ---- the opening position -------------------------------------------
  //
  // ⚠ YEAR 0 IS A RESULT YEAR AND IS NOT A PLAYED YEAR, and holding both of
  // those at once is the whole of this block. The pre-game is real engine years,
  // so the opening position is a summary like any other and the charts' axis
  // starts there; the team that posted it has still played nothing, so the
  // host's Reported column must not tick for it.
  {
    const t = transport();
    const { code, hostToken } = await freshRoom(t);
    const p = await t.join({ code, teamName: TEAMS[0], role: 'player' });

    const opened = await t.submit({ code, token: p.teamToken, yearNumber: 0, result: summaryFor(0, 500) });
    eq(opened.room.teams[0].resultsByYear?.['0']?.pool.endingSurplus, 500,
       'the opening position is accepted for year 0, before anything is decided');
    eq(opened.room.teams[0].resultYear, null,
       'and it is NOT a reported year — a team that has played nothing has not reported');
    eq(opened.you.lastResult, undefined, "nor is it the caller's last result");

    await rejects(
      t.submit({ code, token: p.teamToken, yearNumber: -1, result: summaryFor(-1, 0) }),
      'WRONG_YEAR', 'a year before the opening position is refused — the earlier pre-game is not the session',
    );

    // ⚠ THE SECOND TEAM JOINS HERE, BEFORE THE ADVANCE, AND IT USED TO JOIN AT
    // THE END OF THIS BLOCK. A new team cannot be created once the event is
    // IN_PROGRESS — see the lobby block — and `step` below is the first
    // advance. The assertion it serves is about a team that has POSTED
    // nothing, which has nothing to do with when it arrived, so moving it is
    // the whole fix: it still joins, still posts nothing, and still must have
    // no history. Leaving it late and relaxing the new rule for the harness
    // would have been testing a server nobody ships.
    const fresh = await t.join({ code, teamName: TEAMS[1], role: 'player' });
    eq(fresh.room.teams[1].resultsByYear, undefined, 'a team that has posted nothing has no history');
    const freshRead = await t.read({ code, token: fresh.teamToken });
    eq(freshRead.you.postedYears, undefined, 'and is told so rather than being handed an empty list');

    // Once a year is actually played, the opening stays put beside it.
    await t.submit({ code, token: p.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'y1') });
    await step(t, code, hostToken);
    const played = await t.submit({ code, token: p.teamToken, yearNumber: 1, result: summaryFor(1, 1500) });
    eq(played.room.teams[0].resultYear, 1, 'the first PLAYED year is the first reported one');
    eq(Object.keys(played.room.teams[0].resultsByYear ?? {}).sort().join(','), '0,1',
       'and the opening position is still there, one point to the left of it');
    eq(played.you.lastResult?.pool.endingSurplus, 1500, "the caller's last result is the played year, not the opening");

    // ⚠ WHAT THE ROOM ALREADY HOLDS FOR YOU, WHICH IS HOW A CLIENT REPAIRS A
    // POST THAT NEVER LANDED. It includes year 0 — the one year that has no
    // later post to carry it in, so nothing else would ever notice its absence.
    eq((played.you.postedYears ?? []).join(','), '0,1', 'the caller is told which years the room holds for it');
    eq((opened.you.postedYears ?? []).join(','), '0', 'including when the only one is the opening position');
  }

  // ---- the developed column --------------------------------------------
  //
  // ⚠ IT IS THE ONE PART OF A SUMMARY THAT RESTATES THE PAST, and the transport
  // must carry it verbatim rather than merging it. Each post is a WHOLE column:
  // the accident years as at THAT valuation. Merging two posts would produce a
  // valuation that never existed.
  {
    const t = transport();
    const { code, hostToken } = await freshRoom(t);
    const p = await t.join({ code, teamName: TEAMS[0], role: 'player' });

    await t.submit({ code, token: p.teamToken, yearNumber: 0, result: summaryFor(0, 500, WC, 1) });
    await t.submit({ code, token: p.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'y1') });
    await step(t, code, hostToken);
    // Year 1's valuation restates accident year 0 at 1.5x what year 0 said.
    await t.submit({ code, token: p.teamToken, yearNumber: 1, result: summaryFor(1, 1500, WC, 1.5) });

    const seen = await t.read({ code, token: hostToken });
    const at = (y: number) => seen.room.teams[0].resultsByYear?.[String(y)]?.developed;
    eq(Object.keys(at(0)?.pool ?? {}).join(','), '0', 'the opening valuation holds accident year 0 alone');
    eq(Object.keys(at(1)?.pool ?? {}).sort().join(','), '0,1',
       'the next valuation restates accident year 0 AND adds accident year 1');
    eq(at(0)?.pool['0'], 1_000_000, 'accident year 0 as it was valued at year 0');
    eq(at(1)?.pool['0'], 1_500_000,
       'and the SAME accident year, higher, as it is valued a year later — the point of the chart');
    eq(at(1)?.byLine.WC?.['1'], 3_000_000, 'the per-line column is carried too, so a line view has one');
    eq(at(1)?.byLine.GL, undefined, 'and a line the team does not write has none — absent, not zero');

    // The frozen series is untouched by the restatement beside it.
    eq(seen.room.teams[0].resultsByYear?.['0']?.pool.endingSurplus, 500,
       'the as-booked figures are not revised by a later valuation');
  }

  // ---- a result history, not a slot ------------------------------------
  //
  // ⚠ THIS IS THE DECISIONS BLOCK ABOVE ASKED OF THE OTHER FIELD, AND THE
  // ANSWER FOR A SKIPPED YEAR IS THE OPPOSITE ONE. Decisions carry forward
  // because a team that does not lock still plays the year on its last choices.
  // A result does NOT: a year nobody posted has no result, and inventing one by
  // carrying the previous year forward would draw a flat line on the chart
  // where a gap belongs. Absent must stay absent.
  {
    const t = transport();
    // Its own room again: four played years, and the shared fixture is three.
    const { code, hostToken } = await t.createRoom({
      hostToken: newSessionToken(),
      seed: '7', yearCount: 6, startingYear: 2026,
      eventName: 'Results', expectedTeams: 1, shocks: [], lines: WC,
    });
    const p = await t.join({ code, teamName: TEAMS[0], role: 'player' });

    // Play through four years, posting a DIFFERENT surplus for 1, 2 and 4.
    for (const y of [1, 2, 3, 4]) {
      await t.submit({ code, token: p.teamToken, yearNumber: y, decisions: decisionsFor(y, `y${y}`) });
      await step(t, code, hostToken);
      if (y !== 3) {
        await t.submit({ code, token: p.teamToken, yearNumber: y, result: summaryFor(y, y * 1000) });
      }
    }

    const seen = await t.read({ code, token: hostToken });
    const byYear = seen.room.teams[0].resultsByYear;
    eq(Object.keys(byYear ?? {}).sort().join(','), '1,2,4', 'every posted year is kept, and only those');
    eq(byYear?.['1']?.pool.endingSurplus, 1000, 'year 1 holds year 1, not the newest value');
    eq(byYear?.['2']?.pool.endingSurplus, 2000, 'year 2 holds its own');
    eq(byYear?.['3'], undefined, 'a year nobody posted stays ABSENT — it does not carry forward');
    eq(byYear?.['4']?.pool.endingSurplus, 4000, 'year 4 holds its own');
    eq(seen.room.teams[0].resultYear, 4, 'resultYear is the HIGHEST posted year');

    // A re-post of an earlier year — which is exactly what a reloaded tab does —
    // replaces that year and disturbs nothing else.
    await t.submit({ code, token: p.teamToken, yearNumber: 2, result: summaryFor(2, 2222) });
    const after = await t.read({ code, token: hostToken });
    eq(after.room.teams[0].resultsByYear?.['2']?.pool.endingSurplus, 2222, 'a re-post replaces that year');
    eq(after.room.teams[0].resultsByYear?.['4']?.pool.endingSurplus, 4000, 'and leaves the later year alone');
    eq(after.room.teams[0].resultYear, 4, 'and does not move the highest posted year backwards');
  }

  // ---- redaction -------------------------------------------------------
  {
    const t = transport();
    const { code, hostToken } = await freshRoom(t);
    const p0 = await t.join({ code, teamName: TEAMS[0], role: 'player' });
    const p1 = await t.join({ code, teamName: TEAMS[1], role: 'player' });
    const viewer = await t.join({ code, teamName: TEAMS[0], role: 'viewer' });

    await t.submit({ code, token: p0.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'secret-a') });
    await t.submit({ code, token: p1.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'secret-b') });

    const asHost = await t.read({ code, token: hostToken });
    eq(asHost.you.role, 'host', 'the host token reads as the host');
    eq(asHost.room.teams[0].locked, true, 'the host sees the first team has locked');
    eq(asHost.room.teams[1].locked, true, 'the host sees the second team has locked');
    // A third team joins but does not lock, so the host has something
    // outstanding to see. It cannot simply be absent now — a team that never
    // joined has no row at all.
    const p2 = await t.join({ code, teamName: TEAMS[2], role: 'player' });
    const withThird = await t.read({ code, token: hostToken });
    eq(withThird.room.teams.find(x => x.name === TEAMS[2])!.locked, false,
       'the host sees a joined-but-unlocked team as outstanding');
    ok(p2.teamToken.length > 0, 'the third team holds a token of its own');
    // ⚠ PRESENCE AND PROGRESS, NEVER CONTENT. The host needs to know WHO has
    // locked, not WHAT they chose; a host view that carried it would be one
    // render away from projecting another team's hand onto a shared screen.
    ok(!JSON.stringify(asHost).includes('secret-a'), "the host view does not carry a team's decisions");

    const asP0 = await t.read({ code, token: p0.teamToken });
    eq((decisionsForYear(1, asP0.you.decisionsByYear) as unknown as { marker: string }).marker, 'secret-a',
       'a player reads its own decisions back');
    ok(!JSON.stringify(asP0).includes('secret-b'), "a player cannot see another team's decisions");

    const asViewer = await t.read({ code, token: viewer.teamToken });
    eq(asViewer.you.role, 'viewer', 'a viewer token reads as a viewer');
    eq(asViewer.you.teamName, TEAMS[0], 'a viewer is bound to the team it watches');
    ok(!JSON.stringify(asViewer).includes('secret-b'), 'a viewer sees only the team it watches');

    const anon = await t.read({ code });
    eq(anon.you.role, 'anonymous', 'a tokenless read is anonymous');
    eq(anon.room.teams.length, 3, 'an anonymous caller still sees the roster, to pick a team from');
    ok(!JSON.stringify(anon).includes('secret-a'), 'an anonymous caller sees no decisions at all');
  }

  // ---- THE HOST SEES EACH TEAM'S DECISIONS, BUT ONLY AFTER THE ADVANCE ----
  // ⚠ EVERY ASSERTION HERE FAILS ON THE OLD BEHAVIOUR, and the two controls
  // that show it were RUN rather than reasoned about:
  //
  //   A. the field reaches nobody (summaryFor strips unconditionally — the
  //      world before TeamYearSummary.decisions existed). MEASURED: 11
  //      failures, naming "the host sees a team's decisions once the year is
  //      advanced and posted" and each figure read off it.
  //   B. the strip is absent (summaryFor returns its input). MEASURED: the
  //      four non-host assertions fail — player, other team, viewer, anonymous.
  //
  // Control B is not hypothetical: the first version of this change stripped in
  // teamView only, and this block failed on exactly those assertions because
  // callerView hands a caller its own team's newest row by a second route. The
  // harness found it, which is the reason the block is worth its length.
  //
  // ⚠ THE TIMING IS THE CLAIM, AND IT IS STRUCTURAL RATHER THAN ENFORCED. A
  // year's decisions ride in the record posted at that year's END, so there is
  // no row for the host to read until the team has posted it. Nothing checks a
  // clock and nothing refuses a request; the data simply does not exist yet.
  // That is why the assertion is worth making over a transport — it proves the
  // shape of the design, not a guard somebody could delete.
  {
    const t = transport();
    const { code, hostToken } = await freshRoom(t);
    const p0 = await t.join({ code, teamName: TEAMS[0], role: 'player' });
    const p1 = await t.join({ code, teamName: TEAMS[1], role: 'player' });
    const viewer = await t.join({ code, teamName: TEAMS[0], role: 'viewer' });

    // Year 1 is live. The team locks its decisions through the OPAQUE stream,
    // which is the only thing that exists before the year is played.
    await t.submit({ code, token: p0.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'live-1') });
    // And posts its OPENING position, which is year 0 and carries no decisions.
    await t.submit({ code, token: p0.teamToken, yearNumber: 0, result: summaryFor(0, 500, ['WC'], 1, true) });

    const before = await t.read({ code, token: hostToken });
    ok(!carries(before, DECISION_MARKER),
       'the host cannot see a year\'s decisions before it is advanced — there is no posted row to read');
    eq(before.room.teams[0].resultsByYear?.['0']?.decisions, undefined,
       'year 0 carries no decisions: the opening position precedes every choice');

    // The host advances; the team then posts the played year, decisions and all.
    await t.advance({ code, token: hostToken, expectedYear: 1 });
    await t.submit({ code, token: p0.teamToken, yearNumber: 1, result: summaryFor(1, 600, ['WC'], 1, true) });
    await t.submit({ code, token: p1.teamToken, yearNumber: 1, result: summaryFor(1, 700, ['WC'], 1, true) });

    const after = await t.read({ code, token: hostToken });
    const seen = after.room.teams[0].resultsByYear?.['1']?.decisions?.WC;
    ok(seen !== undefined, 'the host sees a team\'s decisions once the year is advanced and posted');
    eq(seen?.confidenceLevel, DECISION_MARKER, 'and reads the funding level the team chose');
    eq(seen?.reinsuranceOption, 'working', 'and the reinsurance cover the team bought');
    ok(seen !== undefined && !('layersPlaced' in seen) && !('aggregateStopLevel' in seen),
       'and nothing of the retired per-band placement or aggregate level');
    eq(seen?.nonRenewal, 0.10, 'and the non-renewal share (10%, the new top)');
    eq(seen?.newMembers, 0.08, 'and the new members share (8%, above the old 5% top)');
    ok(seen !== undefined && !('renewalCut' in seen) && !('intakeLevel' in seen),
       'and nothing of the retired renewal cut or intake position (uw-hybrid)');
    eq(seen?.dividendAmount, 2_000_000, 'and the dividend, in dollars');
    // THE WORLDS' SPREAD (loss engine commit 4b): what the team posts beside the
    // average comes back exactly, for the host's minimum column.
    const spread = after.room.teams[0].resultsByYear?.['1']?.surplusRange;
    eq(spread?.min, 600 - 123, 'and the minimum ending surplus across the team\'s worlds');
    eq(spread?.median, 600 + 7, 'and the median');
    eq(spread?.max, 600 + 456, 'and the maximum');
    eq(after.room.teams[1].resultsByYear?.['1']?.decisions?.WC?.confidenceLevel, DECISION_MARKER,
       'for EVERY team, not only the first');

    // ⚠ AND NOBODY ELSE SEES THEM. This is the half that would rot silently:
    // the decisions block rides inside resultsByYear, which localTransport
    // sends to every caller, so without an explicit strip a player would get
    // every other team's choices. Each of these fails without it.
    const asP0 = await t.read({ code, token: p0.teamToken });
    ok(!carries(asP0, DECISION_MARKER),
       'a player receives no decisions block, not even its own, through the results channel');
    const asP1 = await t.read({ code, token: p1.teamToken });
    ok(!carries(asP1, DECISION_MARKER),
       "a player cannot see another team's decisions for a completed year");
    const asViewer = await t.read({ code, token: viewer.teamToken });
    ok(!carries(asViewer, DECISION_MARKER),
       'a viewer sees no decisions for a completed year');
    const anon = await t.read({ code });
    ok(!carries(anon, DECISION_MARKER),
       'an anonymous caller sees no decisions for a completed year');

    // The figures themselves are untouched for those callers — the strip takes
    // the decisions and nothing else.
    eq(asP0.room.teams[0].resultsByYear?.['1']?.pool.endingSurplus, 600,
       'and the strip removes ONLY the decisions: the figures still arrive');
  }

  // ---- THE HOST'S LINES, AND PRIOR DEVELOPMENT ---------------------------
  // ⚠ THIS SECTION USED TO BE "team-chosen lines" AND IT TESTED THE OPPOSITE
  // RULE. A team asked for its own set at join, two teams in one room could play
  // different books, and a rejoin that disagreed was refused with LINES_LOCKED.
  // The host picks the room's lines now; every assertion below fails against
  // that old behaviour, which is the point of rewriting rather than deleting.
  {
    const t = transport();

    // The host declares the set. Canonical order regardless of the order given,
    // so two hosts who pick the same lines create the same room.
    const room = await t.createRoom({
      hostToken: newSessionToken(),
      seed: '1', yearCount: 3, startingYear: 2026, eventName: 'p',
      expectedTeams: 2, shocks: [],
      lines: ['Property', 'WC', 'GL'],
      priorDevelopment: { WC: 0.03, GL: 0.10, Property: -0.02 },
    });
    const hostRead = await t.read({ code: room.code, token: room.hostToken });
    eq(hostRead.room.lines.join(','), 'WC,GL,Property',
      'the room carries the lines the HOST chose, in canonical order');
    eq(JSON.stringify(hostRead.room.priorDevelopment),
      JSON.stringify({ WC: 0.03, GL: 0.10, Property: -0.02 }),
      'the room carries the prior development factors the host set');

    // ⚠ EVERY TEAM PLAYS THE ROOM'S SET, and a team sends nothing.
    const one = await t.join({ code: room.code, teamName: 'First', role: 'player' });
    const two = await t.join({ code: room.code, teamName: 'Second', role: 'player' });
    eq(one.lines.join(','), 'WC,GL,Property', 'a joining team is handed the ROOM\'s lines');
    eq(two.lines.join(','), one.lines.join(','), 'two teams in one room play the SAME book');

    const after = await t.read({ code: room.code, token: room.hostToken });
    const rowOf = (n: string) => after.room.teams.find(x => x.name === n)!;
    eq(rowOf('First').lines.join(','), 'WC,GL,Property', "the host's table carries the room's lines");

    // ⚠ A STRAY `lines` ON THE WIRE IS IGNORED, NOT REFUSED. A client built
    // against the old contract must still join and must still play the room's
    // set — the contract says so explicitly, and this is where that is proved.
    const stale = await t.join(
      { code: room.code, teamName: 'Stale Client', role: 'player', lines: ['WC'] } as never,
    );
    eq(stale.lines.join(','), 'WC,GL,Property',
      'a stale client sending its own lines is ignored and plays the room\'s');

    // A rejoin needs no lines and never did disagree — there is nothing to send.
    const back = await t.join({ code: room.code, teamName: 'First', role: 'player', token: one.teamToken });
    eq(back.rejoined, true, 'a rejoin is still a rejoin');
    eq(back.lines.join(','), 'WC,GL,Property', "a rejoin returns the room's lines");

    // ---- what the ROOM refuses, which is where the check moved to ----------
    await rejects(
      t.createRoom({
        hostToken: newSessionToken(), seed: '1', yearCount: 3, startingYear: 2026,
        eventName: 'p', expectedTeams: 2, shocks: [], lines: [],
      }),
      'INVALID_REQUEST', 'a room must use at least one coverage line',
    );
    await rejects(
      t.createRoom({
        hostToken: newSessionToken(), seed: '1', yearCount: 3, startingYear: 2026,
        eventName: 'p', expectedTeams: 2, shocks: [], lines: ['Marine'],
      } as never),
      'INVALID_REQUEST', 'a room cannot be created on something that is not a coverage line',
    );

    // ⚠ A FACTOR FOR A LINE THE ROOM DOES NOT PLAY IS DROPPED, NOT REFUSED. The
    // host screen keeps a value per line as lines are toggled, so a leftover is
    // ordinary rather than a bad request.
    const wcOnly = await t.createRoom({
      hostToken: newSessionToken(), seed: '1', yearCount: 3, startingYear: 2026,
      eventName: 'p', expectedTeams: 1, shocks: [],
      lines: ['WC'], priorDevelopment: { WC: 0.03, GL: 0.10 },
    });
    const wcRead = await t.read({ code: wcOnly.code, token: wcOnly.hostToken });
    eq(wcRead.room.lines.join(','), 'WC', 'a room may play one line');
    eq(JSON.stringify(wcRead.room.priorDevelopment), JSON.stringify({ WC: 0.03 }),
      'a factor for a line the room does not play is dropped');

    // ⚠ OMITTING priorDevelopment IS LEGAL and reads as no development.
    const bare = await t.createRoom({
      hostToken: newSessionToken(), seed: '1', yearCount: 3, startingYear: 2026,
      eventName: 'p', expectedTeams: 1, shocks: [], lines: ['GL'],
    });
    const bareRead = await t.read({ code: bare.code, token: bare.hostToken });
    eq(JSON.stringify(bareRead.room.priorDevelopment), '{}',
      'a room created without prior development carries none');

    // ⚠ ADVERSE DEVELOPMENT'S LEVELS (wip/adverse-development) — what the host
    // now sets per line. Carried on the room; a level for a line the room does
    // not play, or a value that is not a level, is DROPPED, not refused; a room
    // without them carries none (the engine then reads its default); and a
    // team's game, built from the room, plays exactly the room's levels.
    const lv = await t.createRoom({
      hostToken: newSessionToken(), seed: '1', yearCount: 3, startingYear: 2026,
      eventName: 'p', expectedTeams: 1, shocks: [], lines: ['WC', 'GL'],
      developmentLevels: { WC: 'High', GL: 'Extreme', Property: 'Low' } as never,
    });
    const lvRead = await t.read({ code: lv.code, token: lv.hostToken });
    eq(JSON.stringify(lvRead.room.developmentLevels), JSON.stringify({ WC: 'High' }),
      'the room carries the levels the host set; a non-level and an unplayed line are dropped');
    const lvJoin = await t.join({ code: lv.code, teamName: 'Levels', role: 'player' });
    const lvTeam = await t.read({ code: lv.code, token: lvJoin.teamToken });
    eq(JSON.stringify(lvTeam.room.developmentLevels), JSON.stringify({ WC: 'High' }),
      'a team reads the room\'s levels');
    const built = buildTeamGame(lvTeam.room, lvJoin.lines);
    eq(JSON.stringify(built.gameState.setup.developmentLevels), JSON.stringify({ WC: 'High' }),
      'a team\'s game, built from the room, plays the room\'s levels');
    eq(bareRead.room.developmentLevels === undefined || JSON.stringify(bareRead.room.developmentLevels) === '{}', true,
      'a room created without levels carries none');

    // NONE — the host's no-development level, carried as 'Off' (single
    // player's own setting) to every team like the other levels, and played as
    // no development on that line; the line beside it keeps its level.
    const none = await t.createRoom({
      hostToken: newSessionToken(), seed: '1', yearCount: 3, startingYear: 2026,
      eventName: 'p', expectedTeams: 2, shocks: [], lines: ['WC', 'GL'],
      developmentLevels: { WC: 'Off', GL: 'Mid' },
    });
    const noneRead = await t.read({ code: none.code, token: none.hostToken });
    eq(JSON.stringify(noneRead.room.developmentLevels), JSON.stringify({ WC: 'Off', GL: 'Mid' }),
      'a room carries None (\'Off\') beside a level');
    for (const name of ['None A', 'None B']) {
      const j = await t.join({ code: none.code, teamName: name, role: 'player' });
      const r = await t.read({ code: none.code, token: j.teamToken });
      eq(JSON.stringify(r.room.developmentLevels), JSON.stringify({ WC: 'Off', GL: 'Mid' }),
        `team ${name} reads the room's None`);
      const g = buildTeamGame(r.room, j.lines);
      eq(JSON.stringify(g.gameState.setup.developmentLevels), JSON.stringify({ WC: 'Off', GL: 'Mid' }),
        `team ${name}'s game carries the None`);
      eq(`${developmentLevelOf(g.gameState.setup, 'WC')} ${developmentLevelOf(g.gameState.setup, 'GL')}`, 'null Mid',
        `team ${name}'s game develops nothing on the None line and Mid on the other`);
    }
    // An old room — no levels — still reads the default on every line.
    const bareBuilt = buildTeamGame(bareRead.room, ['GL']);
    eq(developmentLevelOf(bareBuilt.gameState.setup, 'GL'), 'Low',
      'a room without levels still plays the default, Low');

    // THE POOL NAME. The host sets it apart from the event name; a room created
    // without one — by a client older than the handler, or before it existed —
    // names its pool after the event, as does a blank one. The lobby still
    // lists the event, never the pool.
    eq(bareRead.room.poolName, 'p', 'a room created without a pool name names its pool after the event');
    const named = await t.createRoom({
      hostToken: newSessionToken(), seed: '1', yearCount: 3, startingYear: 2027,
      eventName: 'Spring Workshop', poolName: '  Harbour Public Entity Pool  ', expectedTeams: 1, shocks: [], lines: ['WC'],
    });
    const namedRead = await t.read({ code: named.code, token: named.hostToken });
    eq(namedRead.room.poolName, 'Harbour Public Entity Pool', 'the pool name the host set is the room\'s, trimmed');
    eq(namedRead.room.eventName, 'Spring Workshop', 'the event name stands apart from the pool name');
    const namedJoin = await t.join({ code: named.code, teamName: 'Harbour', role: 'player' });
    eq((await t.read({ code: named.code, token: namedJoin.teamToken })).room.poolName, 'Harbour Public Entity Pool',
      'a team reads the pool name');
    const namedLobby = (await t.listEvents({})).events.find(e => e.code === named.code);
    eq(namedLobby?.eventName, 'Spring Workshop', 'the lobby lists the event, not the pool');
    eq('poolName' in (namedLobby ?? {}), false, 'the lobby carries no pool name');
    const blank = await t.createRoom({
      hostToken: newSessionToken(), seed: '1', yearCount: 3, startingYear: 2027,
      eventName: 'q', poolName: '   ', expectedTeams: 1, shocks: [], lines: ['WC'],
    });
    eq((await t.read({ code: blank.code, token: blank.hostToken })).room.poolName, 'q', 'a blank pool name reads the event name');
    await rejects(
      t.createRoom({
        hostToken: newSessionToken(), seed: '1', yearCount: 3, startingYear: 2027,
        eventName: 'p', poolName: 42 as unknown as string, expectedTeams: 1, shocks: [], lines: ['WC'],
      }),
      'INVALID_REQUEST', 'a pool name that is not text is refused',
    );

    // expectedTeams still binds nothing.
    await t.join({ code: wcOnly.code, teamName: 'Team Aspen', role: 'player' });
    const third = await t.join({ code: wcOnly.code, teamName: 'Team Birch', role: 'player' });
    eq(third.rejoined, false, 'a team beyond expectedTeams still joins');

    // A viewer needs the watched team's lines, which are the room's.
    const watcher = await t.join({ code: room.code, teamName: 'First', role: 'viewer' });
    eq(watcher.lines.join(','), 'WC,GL,Property', "a viewer is handed the watched team's lines");
    const asWatcher = await t.read({ code: room.code, token: watcher.teamToken });
    eq((asWatcher.you.lines ?? []).join(','), 'WC,GL,Property', 'read gives a viewer those lines');
    const asPlayer = await t.read({ code: room.code, token: one.teamToken });
    eq((asPlayer.you.lines ?? []).join(','), 'WC,GL,Property', 'read gives a player its own lines');
  }

  // ---- THE ROOM MARKET SHARE --------------------------------------------
  //
  // Stored once a year, in the submit that brings in the last result from the
  // teams that locked in that year; a team that did not lock in a year is
  // stopped and counts on its last reported figures. SHOWN FOR THE LATEST KNOWN
  // YEAR like every other result — the year just completed: with the room
  // deciding year N, year N - 1's set (the opening posts before the first
  // advance), as soon as it completes; the last year's once the game is over.
  // (It was one year behind, N - 2, until results stopped running a year
  // behind.) Host sees every team's
  // (RoomView.marketShares); a player its own (CallerView.marketShare) and
  // nothing of another team's.
  {
    const t = transport();
    const LINES2: CoverageLine[] = ['WC', 'GL'];
    const { code, hostToken } = await t.createRoom({
      hostToken: newSessionToken(), seed: '7', yearCount: 4, startingYear: 2027,
      eventName: 'Share Room', expectedTeams: 3, lines: LINES2, shocks: [],
    });
    const [a, b, c] = [
      await t.join({ code, teamName: TEAMS[0], role: 'player' }),
      await t.join({ code, teamName: TEAMS[1], role: 'player' }),
      await t.join({ code, teamName: TEAMS[2], role: 'player' }),
    ];
    // A team's posted figures: WC exposure x, GL exposure 2x, and a premium NOT
    // in proportion (0.1x plus a fixed 5M). ⚠ THE FIXED PART IS THE POINT
    // (pr/pool-share-average): the pool share is the average of the line shares,
    // and with premium in proportion to exposure the old premium share gave the
    // same numbers, so nothing here could tell the two apart.
    const post = (year: number, x: number): TeamYearSummary => {
      const s = summaryFor(year, 1_000_000, LINES2);
      s.byLine.WC = { ...s.byLine.WC!, activeExposure: x };
      s.byLine.GL = { ...s.byLine.GL!, activeExposure: 2 * x };
      s.pool = { ...s.pool, poolPremium: x * 100_000 + 5_000_000 };
      return s;
    };
    const near = (v: number | undefined, want: number, what: string) =>
      ok(v !== undefined && Math.abs(v - want) < 1e-12, `${what}: expected ${want}, got ${v}`);
    const shares = async () => (await t.read({ code, token: hostToken })).room.marketShares;
    const lockAll = async (year: number, who: typeof a[]) => {
      for (const p of who) await t.submit({ code, token: p.teamToken, yearNumber: year, decisions: decisionsFor(year, `y${year}`) });
    };

    eq(await shares(), undefined, 'no market shares before any opening post');
    for (const p of [a, b, c]) await t.submit({ code, token: p.teamToken, yearNumber: 0, result: post(0, 100) });
    let m = await shares();
    eq(m?.year, 0, 'before the first advance the opening posts stand in for 2025 — every team plays the same pre-game');
    for (const name of TEAMS) {
      near(m?.byTeam[name]?.byLine.WC, 1 / 3, `opening: ${name} holds a third of the room's WC`);
      near(m?.byTeam[name]?.byLine.GL, 1 / 3, `opening: ${name} holds a third of the room's GL`);
      near(m?.byTeam[name]?.pool, 1 / 3, `opening: ${name}'s pool share is the average of its line shares, a third`);
    }

    // Year 1: all three lock; the advance; all three post. Year 1 is the year
    // just completed — known — so its set shows the moment the last locked team posts.
    await lockAll(1, [a, b, c]);
    await step(t, code, hostToken);
    await t.submit({ code, token: a.teamToken, yearNumber: 1, result: post(1, 120) });
    await t.submit({ code, token: b.teamToken, yearNumber: 1, result: post(1, 90) });
    eq((await shares())?.year, 0, 'two of three locked teams posted year 1: still the opening set — the third is waited for');
    await t.submit({ code, token: c.teamToken, yearNumber: 1, result: post(1, 90) });
    eq((await shares())?.year, 1, 'year 1 completed in the room deciding year 2: its set shows at once — the year just completed is known');

    // Year 2: A and B lock; C does not — it has stopped. The advance alone changes nothing.
    await lockAll(2, [a, b]);
    await step(t, code, hostToken);
    m = await shares();
    eq(m?.year, 1, 'the advance into year 3 alone changes nothing: year 2 has no results yet');
    near(m?.byTeam[TEAMS[0]]?.byLine.WC, 120 / 300, 'year 1: own WC exposure / the room\'s');
    near(m?.byTeam[TEAMS[0]]?.byLine.GL, 240 / 600, 'year 1: own GL exposure / the room\'s');
    near(m?.byTeam[TEAMS[1]]?.pool, (90 / 300 + 180 / 600) / 2, 'year 1: the pool share is the average of the line shares, not the premium share');
    near(Object.values(m!.byTeam).reduce((x, v) => x + v.pool, 0), 1, 'year 1: the pool shares sum to 100%');

    // A player sees its own share and nothing of another team's.
    const asA = await t.read({ code, token: a.teamToken });
    near(asA.you.marketShare?.pool, (120 / 300 + 240 / 600) / 2, 'a player reads its own pool share, the average of its line shares');
    eq(asA.you.marketShare?.year, 1, 'and the year it is from');
    eq(asA.room.marketShares, undefined, 'a player gets no RoomView.marketShares');
    ok(asA.room.teams.filter(x => x.name !== TEAMS[0]).every(x => x.resultsByYear === undefined),
       "a player receives no other team's results");
    ok(asA.room.teams.find(x => x.name === TEAMS[0])?.resultsByYear?.['1'] !== undefined,
       'a player still receives its own results');
    const anon = await t.read({ code });
    ok(anon.room.marketShares === undefined && anon.you.marketShare === undefined
       && anon.room.teams.every(x => x.resultsByYear === undefined), 'an anonymous caller gets no shares and no results');

    // A re-post of a year already stored changes nothing: it was worked out once.
    await t.submit({ code, token: a.teamToken, yearNumber: 1, result: post(1, 500) });
    near((await shares())?.byTeam[TEAMS[0]]?.byLine.WC, 120 / 300, 'a re-posted year-1 result leaves the stored set alone');

    // Year 2's results: A posts, B (locked in) has not. Year 3 locks; the advance makes year 2 the latest known.
    await t.submit({ code, token: a.teamToken, yearNumber: 2, result: post(2, 150) });
    await lockAll(3, [a, b]);
    await step(t, code, hostToken);
    eq((await shares())?.year, 1, 'year 2 known but a locked team has not posted it: waited for — year 1 still shows');
    await t.submit({ code, token: b.teamToken, yearNumber: 2, result: post(2, 100) });
    m = await shares();
    eq(m?.year, 2, 'the last locked team posting completes year 2, without waiting for the stopped team');
    near(m?.byTeam[TEAMS[2]]?.byLine.WC, 90 / 340, 'the stopped team counts on its last reported figures (its year 1)');
    near(m?.byTeam[TEAMS[0]]?.byLine.WC, 150 / 340, 'and stays in the totals of the teams still playing');
    near(Object.values(m!.byTeam).reduce((x, v) => x + v.byLine.WC!, 0), 1, 'year 2: the WC shares sum to 100%');
    // The stopped team's client still processes year 2 on carry-forward and posts it late.
    await t.submit({ code, token: c.teamToken, yearNumber: 2, result: post(2, 80) });
    near((await shares())?.byTeam[TEAMS[2]]?.byLine.WC, 90 / 340, 'a late post from the stopped team changes no stored share');

    // Year 3's results, then the last advance: the game is over and the last year shows.
    await t.submit({ code, token: a.teamToken, yearNumber: 3, result: post(3, 160) });
    await t.submit({ code, token: b.teamToken, yearNumber: 3, result: post(3, 110) });
    eq((await shares())?.year, 3, 'year 3 complete in the room deciding year 4: its set shows at once');
    await lockAll(4, [a, b]);
    await step(t, code, hostToken);
    m = await shares();
    eq(m?.year, 3, 'once the game is over, the newest complete year shows');
    near(m?.byTeam[TEAMS[2]]?.byLine.WC, 80 / 350, 'the stopped team stays in the totals on its newest post');
    near(m?.byTeam[TEAMS[2]]?.pool, (80 / 350 + 160 / 700) / 2, 'and on the pool, the average of its line shares');
    for (const [p, x] of [[a, 170], [b, 120]] as const) await t.submit({ code, token: p.teamToken, yearNumber: 4, result: post(4, x) });
    eq((await shares())?.year, 4, 'and the final year shows when it completes');
  }

  // ---- THE STANDINGS: A TEAM READS THE ROOM (the Market Survey tab) ------
  //
  // A player and a viewer get every team's standing (RoomView.standings): the
  // host's Teams table's figures, per team, for EVERY KNOWN YEAR up to the one
  // the table opens on — the latest known year, currentYear - 1 — for its year
  // selector (pr/market-survey-order), and the room's shares, the latest and
  // every year's, exactly the host's. READ ONLY AND NOTHING ELSE: no decisions
  // (the marker is searched for in the whole serialised standings), no result
  // field the table does not show, no year past the latest known; the team
  // rows' resultsByYear stay the caller's own. The host and an anonymous caller
  // get no standings.
  {
    const t = transport();
    const LINES2: CoverageLine[] = ['WC', 'GL'];
    const { code, hostToken } = await t.createRoom({
      hostToken: newSessionToken(), seed: '7', yearCount: 3, startingYear: 2027,
      eventName: 'Standings Room', expectedTeams: 3, lines: LINES2, shocks: [],
    });
    const [a, b, c] = [
      await t.join({ code, teamName: TEAMS[0], role: 'player' }),
      await t.join({ code, teamName: TEAMS[1], role: 'player' }),
      await t.join({ code, teamName: TEAMS[2], role: 'player' }),
    ];
    const viewer = await t.join({ code, teamName: TEAMS[1], role: 'viewer' });
    // A team's posted year: the table's figures off-centre per team, a cumulative
    // combined ratio the table does not show, and (played years) a decisions block.
    const post = (year: number, k: number): TeamYearSummary => {
      const s = summaryFor(year, 1_000_000 * k, LINES2, 1, true);
      const table = (f: TeamYearFigures, j: number): TeamYearFigures => ({
        ...f, premiumToSurplus: 1.1 * k + j, ratePer100: 3 + k + j / 10, rateChange: 0.01 * k, adminExpenseRatio: 0.2 + 0.001 * k,
        yearCombinedRatio: 0.9 + 0.01 * k + 0.001 * j, combinedRatio: 0.5 + k,
      });
      return { ...s, pool: table(s.pool, 0), byLine: { WC: table(s.byLine.WC!, 1), GL: table(s.byLine.GL!, 2) } };
    };
    const TABLE_FIELDS = ['endingSurplus', 'premiumToSurplus', 'ratePer100', 'rateChange', 'adminExpenseRatio', 'yearCombinedRatio'];
    const same = (x: unknown, y: unknown, what: string) => eq(JSON.stringify(x), JSON.stringify(y), what);
    const read = async (token?: string) => (await t.read({ code, ...(token ? { token } : {}) }));

    let r = await read(a.teamToken);
    same(r.room.standings?.teams.map(x => x.name), [...TEAMS], 'standings: a player sees every team, in join order');
    same(r.room.standings?.teams.map(x => x.teamNumber), [1, 2, 3], 'standings: each with its team number');
    ok(r.room.standings!.teams.every(x => x.resultsByYear === undefined), 'standings: nothing posted, nothing shown');

    for (const [p, k] of [[a, 1], [b, 2], [c, 3]] as const) await t.submit({ code, token: p.teamToken, yearNumber: 0, result: post(0, k) });
    r = await read(a.teamToken);
    same(r.room.standings?.teams.map(x => Object.keys(x.resultsByYear ?? {})), [['0'], ['0'], ['0']], 'standings: before the first advance, the opening (2026) shows');
    for (const [p, k] of [[a, 1], [b, 2], [c, 3]] as const) {
      await t.submit({ code, token: p.teamToken, yearNumber: 1, decisions: decisionsFor(1, `st${k}`) });
    }
    await step(t, code, hostToken);
    for (const [p, k] of [[a, 1], [b, 2], [c, 3]] as const) await t.submit({ code, token: p.teamToken, yearNumber: 1, result: post(1, k) });

    const host = await read(hostToken);
    eq(host.room.currentYear, 2, 'standings: the room is deciding year 2, so year 1 shows');
    eq(host.room.standings, undefined, 'standings: the host gets none (it reads teams and marketShares)');
    eq((await read()).room.standings, undefined, 'standings: an anonymous caller gets none');
    for (const [who, token] of [['player', a.teamToken], ['viewer', viewer.teamToken]] as const) {
      r = await read(token);
      const st = r.room.standings;
      ok(st !== undefined, `standings: a ${who} gets them`);
      if (!st) continue;
      for (const team of st.teams) {
        const hostRow = host.room.teams.find(x => x.name === team.name)!;
        same(Object.keys(team.resultsByYear ?? {}).sort(), ['0', '1'], `standings (${who}): ${team.name} carries every known year, the opening (0) and 1, and none later`);
        for (const y of ['0', '1']) {
          const mine = team.resultsByYear![y];
          const want = hostRow.resultsByYear![y];
          for (const [scope, got, from] of [
            ['pool', mine.pool, want.pool], ['WC', mine.byLine.WC, want.byLine.WC], ['GL', mine.byLine.GL, want.byLine.GL],
          ] as const) {
            same(Object.keys(got ?? {}).sort(), [...TABLE_FIELDS].sort(), `standings (${who}): ${team.name} year ${y} ${scope} carries the table's fields and no other`);
            for (const f of TABLE_FIELDS) {
              eq((got as unknown as Record<string, number>)[f], (from as unknown as Record<string, number>)[f], `standings (${who}): ${team.name} year ${y} ${scope} ${f} is the host's`);
            }
          }
          ok(!('decisions' in mine) && !('developed' in mine) && !('surplusRange' in mine), `standings (${who}): ${team.name} year ${y} carries no decisions, developed column or range`);
        }
        // Each year its own figures: the opening's and year 1's differ (post(0) and post(1) are not the same summary).
        ok(team.resultsByYear!['0'].pool.endingSurplus !== team.resultsByYear!['1'].pool.endingSurplus || team.resultsByYear!['0'].calendarYear !== team.resultsByYear!['1'].calendarYear,
          `standings (${who}): ${team.name}'s opening and year 1 are each their own year`);
      }
      ok(!carries(st, DECISION_MARKER) && !JSON.stringify(st).includes('"decisions"'), `standings (${who}): no decision anywhere in them`);
      same(st.marketShares, host.room.marketShares, `standings (${who}): the room's shares are the host's`);
      same(st.marketSharesByYear, host.room.marketSharesByYear, `standings (${who}): every year's shares are the host's`);
      same(Object.keys(st.marketSharesByYear ?? {}).sort(), ['0', '1'], `standings (${who}): shares for the opening and year 1, each complete year's`);
      eq(st.marketSharesByYear?.['1']?.year, st.marketShares?.year, `standings (${who}): the latest year's set is the one marketShares shows`);
      // The team rows themselves are unchanged: the caller's own results, nobody else's.
      for (const row of r.room.teams) {
        const own = row.name === (who === 'player' ? TEAMS[0] : TEAMS[1]);
        ok(own ? row.resultsByYear !== undefined : row.resultsByYear === undefined, `standings (${who}): ${row.name}'s team row carries ${own ? 'its own' : 'no'} results`);
      }
    }
  }

  // ---- completion ------------------------------------------------------
  {
    const t = transport();
    const { code, hostToken } = await freshRoom(t); // yearCount 3
    await step(t, code, hostToken); // -> 2
    await step(t, code, hostToken); // -> 3
    const last = await step(t, code, hostToken); // -> 4, past the end
    eq(last.room.status, 'complete', 'a room past its last year reads as complete');
    await rejects(t.advance({ code, token: hostToken, expectedYear: 4 }), 'GAME_COMPLETE', 'a complete game cannot advance again');
  }

  // ---- IDEMPOTENCY: the three mutating endpoints survive a lost response --
  //
  // ⚠ A LOST RESPONSE IS NOT AN EXOTIC CASE. It is what every client produces
  // the moment a network blinks: the request arrived, the work was done, the
  // reply went down a socket nobody was listening on, and the client retries a
  // byte-identical request. Each of these three used to do real damage on that
  // path — advance SKIPPED A YEAR, createRoom made a SECOND ROOM, and join
  // answered TEAM_TAKEN to the player who had just made the team.
  {
    const t = transport();
    const { code, hostToken, reused } = await freshRoom(t);
    ok(reused === false, 'a first createRoom reports reused: false');

    // ADVANCE, TWICE, WITH THE SAME EXPECTED YEAR — the proof.
    const first = await t.advance({ code, token: hostToken, expectedYear: 1 });
    const retry = await t.advance({ code, token: hostToken, expectedYear: 1 });
    eq(first.currentYear, 2, 'the first advance moves the room to year 2');
    ok(first.advanced === true, 'the first advance reports advanced: true');
    // ⚠ THE RETRY SUCCEEDS. It does not reject, and it does not move the room.
    eq(retry.currentYear, 2, 'the RETRY leaves the room on year 2 — one advance, not two');
    ok(retry.advanced === false, 'the retry reports advanced: false — it did not move the year');
    eq(retry.room.currentYear, 2, 'the room the retry returns is the same room, on year 2');
    const after = await t.read({ code, token: hostToken });
    eq(after.room.currentYear, 2, 'and a fresh read agrees: the year moved exactly once');

    // The other three branches of the compare-and-swap.
    await rejects(t.advance({ code, token: hostToken, expectedYear: 1 - 1 }), 'WRONG_YEAR',
      'an expectation two years stale is WRONG_YEAR, not a silent no-op');
    await rejects(t.advance({ code, token: hostToken, expectedYear: 9 }), 'WRONG_YEAR',
      'an invented future expectation is WRONG_YEAR');
    await rejects(t.advance({ code, token: 'nope', expectedYear: 2 }), 'BAD_TOKEN',
      'a forged token is refused before the year is even considered');
  }
  {
    // CREATE, TWICE, WITH THE SAME HOST TOKEN.
    const t = transport();
    const token = newSessionToken();
    const mk = () => t.createRoom({
      hostToken: token, seed: '7', yearCount: 3, startingYear: 2026,
      eventName: 'Ripple Game', expectedTeams: 3, shocks: [], lines: WC,
    });
    const a = await mk();
    const b = await mk();
    eq(b.code, a.code, 'a retried createRoom returns the SAME room code, not a second room');
    ok(a.reused === false && b.reused === true,
      `the retry is reported as reused (first ${a.reused}, retry ${b.reused})`);
    eq(b.hostToken, token, 'the response echoes the token the caller minted');
  }
  {
    // JOIN, TWICE, WITH THE SAME CLIENT TOKEN.
    const t = transport();
    const { code } = await freshRoom(t);
    const token = newSessionToken();
    const req = { code, teamName: 'Harbour Mutual', role: 'player' as const, token };
    const a = await t.join(req);
    const b = await t.join({ ...req });
    ok(a.rejoined === false, 'the first join creates the team rather than rejoining');
    // ⚠ THE RETRY IS A REJOIN, NOT TEAM_TAKEN. This is the assertion the whole
    // client-minted-token change exists for.
    ok(b.rejoined === true, 'the RETRY is a rejoin, not TEAM_TAKEN');
    eq(b.teamToken, token, 'and it gets back the token it supplied');
    const room = (await t.read({ code })).room;
    eq(room.teams.length, 1, 'the room holds ONE team after the retry, not two');

    // ⚠ AND A CLIENT CANNOT TAKE A SEAT BY PRESENTING SOMEBODY ELSE'S TOKEN.
    // Moving the mint to the client would be a hole without this.
    await rejects(
      t.join({ code, teamName: 'Cedar Valley', role: 'player', token }),
      'BAD_TOKEN', 'a token already owned by another team is refused on a new join',
    );
  }

  // ---- fallibility -----------------------------------------------------
  {
    const t = transport();
    const { code, hostToken } = await freshRoom(t);

    // ⚠ EVERY CALL CAN FAIL, AND THE UI HAS TO HAVE BEEN BUILT FOR THAT. This is
    // the mechanism that lets a loading spinner and an error state be walked
    // now, against a fake network, rather than discovered against a real one.
    t.faults.failNext();
    await rejects(t.read({ code, token: hostToken }), 'TRANSPORT_FAILURE', 'an injected fault fails the next call');

    const after = await t.read({ code, token: hostToken });
    eq(after.room.code, code, 'the call after an injected fault succeeds again');

    t.faults.failAll('TRANSPORT_FAILURE');
    await rejects(t.read({ code, token: hostToken }), 'TRANSPORT_FAILURE', 'failAll holds the error state');
    await rejects(t.advance({ code, token: hostToken, expectedYear: 1 }), 'TRANSPORT_FAILURE', 'failAll applies to every endpoint');
    t.faults.clear();
    const recovered = await t.read({ code, token: hostToken });
    eq(recovered.room.code, code, 'clearing the fault restores the transport');

    // A retryable failure is what a UI is allowed to retry silently; a refused
    // request is what it must report. Keeping them distinguishable matters more
    // once the pipe is real.
    try {
      t.faults.failNext();
      await t.read({ code, token: hostToken });
    } catch (e) {
      ok(isSessionError(e) && e.retryable, 'an injected transport failure is marked retryable');
    }
    try {
      await t.join({ code, teamName: TEAMS[0], role: 'player' });
      await t.join({ code, teamName: TEAMS[0], role: 'player' });
    } catch (e) {
      ok(isSessionError(e) && !e.retryable, 'a refused request is NOT marked retryable');
    }
  }

  // ---- rev monotonicity ------------------------------------------------
  {
    const t = transport();
    const { code, hostToken } = await freshRoom(t);
    const r0 = await t.read({ code, token: hostToken });
    const p = await t.join({ code, teamName: TEAMS[0], role: 'player' });
    const r1 = await t.read({ code, token: hostToken });
    await t.submit({ code, token: p.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'x') });
    const r2 = await t.read({ code, token: hostToken });
    ok(r1.room.rev > r0.room.rev, 'a join bumps the revision');
    ok(r2.room.rev > r1.room.rev, 'a submit bumps the revision');
    eq(r2.room.rev, r0.room.rev + 2, 'the revision counts writes exactly, so a poller can trust it');
  }

  // ---- THE LOBBY -------------------------------------------------------
  //
  // ⚠ ALL FOUR OF THESE RUN AGAINST EVERY IMPLEMENTATION, which is the whole
  // reason they are here and not only in the browser driver. The local
  // transport keeps its index in localStorage and the Dynamo one keeps it in a
  // single LOBBY item updated by path expressions — two entirely different
  // mechanisms that have to produce one answer. A rule enforced in the screen,
  // or in only one transport, is a rule a client can walk around.
  {
    const t = transport();

    // --- listing ---------------------------------------------------------
    const a = await freshRoom(t);
    const listedAfterCreate = (await t.listEvents({})).events;
    const rowA = listedAfterCreate.find(e => e.code === a.code);
    ok(!!rowA, 'a created event is listed');
    eq(rowA?.status, 'OPEN', 'a created event is listed OPEN');
    eq(rowA?.eventName, 'Ripple Game', 'the row carries the event name');
    eq(rowA?.teams, 0, 'a new event lists no teams');
    // ⚠ THE ROW CARRIES NO TOKENS AND NO NAMES. The lobby has no passcode, so
    // anything on a row is public; team NAMES live behind a join.
    ok(!JSON.stringify(rowA).includes(a.hostToken), 'a lobby row never carries the host token');

    const joined = await t.join({ code: a.code, teamName: TEAMS[0], role: 'player' });
    eq((await t.listEvents({})).events.find(e => e.code === a.code)?.teams, 1,
      'the row counts a team that joined');

    // --- status: OPEN until the FIRST ADVANCE ----------------------------
    // ⚠ NOT 'when somebody joins', which is what RoomStatus does. A room with
    // teams waiting for the host is exactly what the lobby is for.
    eq((await t.read({ code: a.code, token: a.hostToken })).room.status, 'running',
      'RoomStatus turns running on a join, as it always has');
    eq((await t.listEvents({})).events.find(e => e.code === a.code)?.status, 'OPEN',
      'the EVENT is still OPEN once a team has joined — the two statuses differ');

    await t.advance({ code: a.code, token: a.hostToken, expectedYear: 1 });
    const afterAdvance = (await t.listEvents({})).events.find(e => e.code === a.code);
    eq(afterAdvance?.status, 'IN_PROGRESS', 'the first advance turns the event IN_PROGRESS');
    eq(afterAdvance?.currentYear, 2, 'the row carries the current year');

    // --- late join: the SERVER refuses, not only the screen ---------------
    await rejects(
      t.join({ code: a.code, teamName: 'Johnny Come Lately', role: 'player' }),
      'EVENT_IN_PROGRESS', 'a NEW team is refused once the event is in progress');
    // ⚠ AND THE TWO THINGS IT MUST NOT REFUSE.
    const rejoin = await t.join({ code: a.code, teamName: TEAMS[0], role: 'player', token: joined.teamToken });
    ok(rejoin.rejoined, 'a team already in the room may still rejoin in progress');
    const watcher = await t.join({ code: a.code, teamName: TEAMS[0], role: 'viewer' });
    eq(watcher.role, 'viewer', 'a viewer may still join in progress');

    // --- hiding -----------------------------------------------------------
    await rejects(
      t.setEventHidden({ code: a.code, token: joined.teamToken, hidden: true }),
      'NOT_HOST', 'only the host may hide an event');

    const hid = await t.setEventHidden({ code: a.code, token: a.hostToken, hidden: true });
    eq(hid.room.hidden, true, 'the room reports itself hidden');
    ok(!(await t.listEvents({})).events.some(e => e.code === a.code), 'a hidden event is off the lobby');
    // ⚠ HIDING IS NOT CLOSING — the room keeps working by its code, and the
    // late-join rule is unchanged by it in BOTH directions.
    eq((await t.read({ code: a.code, token: a.hostToken })).room.code, a.code,
      'a hidden room is still reachable by its code');
    await rejects(
      t.join({ code: a.code, teamName: 'Also Late', role: 'player' }),
      'EVENT_IN_PROGRESS', 'hiding does not reopen an in-progress event to new teams');

    await t.setEventHidden({ code: a.code, token: a.hostToken, hidden: false });
    ok((await t.listEvents({})).events.some(e => e.code === a.code), 'unhiding puts it back');
    // Idempotent, and silently so: a toggle that threw on a double click would
    // be a worse contract than one that agrees.
    const again = await t.setEventHidden({ code: a.code, token: a.hostToken, hidden: false });
    eq(again.room.hidden, false, 'setting hidden to what it already is succeeds');

    // --- a hidden OPEN event still takes teams ---------------------------
    const b = await freshRoom(t);
    await t.setEventHidden({ code: b.code, token: b.hostToken, hidden: true });
    const intoHidden = await t.join({ code: b.code, teamName: TEAMS[1], role: 'player' });
    eq(intoHidden.role, 'player',
      'a hidden event that is still OPEN takes a new team — hiding governs finding, not joining');

    // --- FINISHED drops off ----------------------------------------------
    for (let y = 2; y <= 3; y++) await t.advance({ code: a.code, token: a.hostToken, expectedYear: y });
    const finished = (await t.read({ code: a.code, token: a.hostToken })).room;
    eq(finished.currentYear, 4, 'the room is past its last year');
    ok(!(await t.listEvents({})).events.some(e => e.code === a.code), 'a finished event drops off the lobby');
    // ⚠ AND ITS TEAMS KEEP IT. Dropping off the lobby is not expiry.
    eq((await t.read({ code: a.code, token: joined.teamToken })).room.code, a.code,
      'a team still reaches a finished room by its code');
    await rejects(
      t.join({ code: a.code, teamName: 'Far Too Late', role: 'player' }),
      'EVENT_IN_PROGRESS', 'a finished event takes no new teams');
  }

  // ---- VIEWER JOIN BY PIN -----------------------------------------------
  //
  // ⚠ VIEWER-ONLY, AND RESOLVED GLOBALLY. A PIN never creates or claims a team
  // — it only tells join() which existing team to watch, which is why a PIN
  // plus role: 'player' is refused outright rather than silently downgraded.
  // And it resolves with no room code in hand at all, which is the one new
  // kind of lookup this feature adds — see keys.ts's pinPk.
  {
    const t = transport();
    const { code } = await freshRoom(t);
    const driver = await t.join({ code, teamName: TEAMS[0], role: 'player' });

    ok(typeof driver.pin === 'string' && driver.pin.length > 0,
      'a player creating a team gets back a PIN for it');
    ok(!carries(await t.read({ code }), driver.pin as string),
      'the PIN is never carried on a room view, for anyone');

    const watcher = await t.join({ pin: driver.pin, role: 'viewer' } as never);
    eq(watcher.role, 'viewer', 'joining by PIN lands as a viewer');
    eq(watcher.teamName, TEAMS[0], 'and resolves to the team the PIN was minted for');
    ok(watcher.pin === undefined, 'a viewer never receives a PIN of its own — only a player does');
    eq(watcher.lines.join(','), driver.lines.join(','), 'a PIN-joined viewer gets the watched team\'s lines');

    // ⚠ SAME REDACTION A NAME-BASED VIEWER JOIN ALREADY GETS. Resolving by PIN
    // changes how the team is FOUND, not what the caller is handed back.
    const asWatcher = await t.read({ code, token: watcher.teamToken });
    eq(asWatcher.you.role, 'viewer', 'a PIN-minted viewer token reads back as a viewer');
    eq(asWatcher.you.teamName, TEAMS[0], 'bound to the watched team, same as a name-based viewer join');

    const rejoinedPlayer = await t.join({ code, teamName: TEAMS[0], role: 'player', token: driver.teamToken });
    eq(rejoinedPlayer.pin, driver.pin, 'a rejoining player is handed the same PIN again');

    await rejects(
      t.join({ pin: '000000', role: 'viewer' } as never),
      'TEAM_NOT_FOUND', 'an unknown PIN resolves to no team');
    await rejects(
      t.join({ pin: driver.pin, role: 'player' } as never),
      'INVALID_REQUEST', 'a PIN combined with role: player is refused — a PIN never claims a team');
  }

  // ---- TEAM RECOVERY CODES -----------------------------------------------
  //
  // ⚠ PHASE 1 OF DEVICE SWITCHING. A recovery code is shown ONCE — on the
  // response that CREATES the team, never on a rejoin (contrast the PIN
  // block above, where the SAME pin repeats every rejoin). reclaimTeam
  // rotates the team's bearer token onto a new device; the old token stops
  // working the instant that commits.
  {
    const t = transport();
    const { code } = await freshRoom(t);
    const created = await t.join({ code, teamName: TEAMS[0], role: 'player' });

    ok(typeof created.recoveryCode === 'string' && /^\d{4}$/.test(created.recoveryCode),
      'a player creating a team gets back a 4-digit recovery code');

    const rejoin = await t.join({ code, teamName: TEAMS[0], role: 'player', token: created.teamToken });
    ok(rejoin.recoveryCode === undefined, 'a rejoin never carries a recovery code');

    ok(!carries(await t.read({ code }), created.recoveryCode as string),
      'the recovery code is never carried on a room view, for anyone');

    await rejects(
      t.reclaimTeam({ code, teamName: TEAMS[0], recoveryCode: '0000', token: newSessionToken() }),
      'BAD_RECOVERY_CODE', 'a wrong recovery code is refused');

    await rejects(
      t.reclaimTeam({ code, teamName: 'Nobody FC', recoveryCode: created.recoveryCode as string, token: newSessionToken() }),
      'TEAM_NOT_FOUND', 'reclaiming an unknown team name is refused');

    const newDeviceToken = newSessionToken();
    const reclaimed = await t.reclaimTeam({ code, teamName: TEAMS[0], recoveryCode: created.recoveryCode as string, token: newDeviceToken });
    eq(reclaimed.rejoined, true, 'a successful reclaim comes back as a rejoin');
    eq(reclaimed.pin, created.pin, "the team's PIN is unchanged by a reclaim");
    ok(reclaimed.recoveryCode === undefined, 'a reclaim never reissues or re-returns the recovery code');

    await rejects(t.read({ code, token: created.teamToken }), 'BAD_TOKEN',
      "the old device's token stops working immediately after a reclaim");
    const asNewDevice = await t.read({ code, token: newDeviceToken });
    eq(asNewDevice.you.teamName, TEAMS[0], "the new device's token now authenticates as the team");

    // Retried with the SAME new token — as if the response above was lost and
    // the client resent the identical request: idempotent, not a failure.
    const retried = await t.reclaimTeam({ code, teamName: TEAMS[0], recoveryCode: created.recoveryCode as string, token: newDeviceToken });
    eq(retried.rejoined, true, 'retrying a reclaim with the same new token is idempotent');
    eq(retried.teamToken, newDeviceToken, 'and hands back the same token, not a failure');
  }

  {
    const t = transport();
    const { code } = await freshRoom(t);
    const created = await t.join({ code, teamName: TEAMS[1], role: 'player' });
    for (let i = 0; i < 5; i++) {
      await rejects(
        t.reclaimTeam({ code, teamName: TEAMS[1], recoveryCode: '9999', token: newSessionToken() }),
        'BAD_RECOVERY_CODE', `wrong attempt ${i + 1} of 5`);
    }
    await rejects(
      t.reclaimTeam({ code, teamName: TEAMS[1], recoveryCode: '9999', token: newSessionToken() }),
      'TOO_MANY_ATTEMPTS', 'a sixth wrong attempt inside the window is rate-limited');
    await rejects(
      t.reclaimTeam({ code, teamName: TEAMS[1], recoveryCode: created.recoveryCode as string, token: newSessionToken() }),
      'TOO_MANY_ATTEMPTS', 'the CORRECT code is ALSO refused once tripped — the limiter blocks the team, not the guess');
  }

  // ---- HOST HAND-OFF -------------------------------------------------------
  //
  // ⚠ PHASE 2 OF DEVICE SWITCHING. A host mints a one-time link for a team;
  // reclaiming with it rotates the token exactly like a recovery-code reclaim
  // does, AND reissues a fresh recovery code (the team evidently lost its old
  // device, and its old code with it) — the one place a reclaim ever hands
  // one back.
  {
    const t = transport();
    const { code, hostToken } = await freshRoom(t);
    const driver = await t.join({ code, teamName: TEAMS[0], role: 'player' });

    await rejects(
      t.createHandoff({ code, token: driver.teamToken, teamName: TEAMS[0] }),
      'NOT_HOST', 'a team token cannot create a hand-off for itself');
    await rejects(
      t.createHandoff({ code, token: hostToken, teamName: 'Nobody FC' }),
      'TEAM_NOT_FOUND', 'a hand-off cannot be made for a team that does not exist');
    await rejects(
      t.reclaimTeam({ code, recoveryCode: '0000', handoffToken: 'also-given', token: newSessionToken() } as never),
      'INVALID_REQUEST', 'recoveryCode and handoffToken together are refused — exactly one secret');
    await rejects(
      t.reclaimTeam({ code, teamName: TEAMS[0], token: newSessionToken() } as never),
      'INVALID_REQUEST', 'neither secret given is refused the same way');

    const handoff = await t.createHandoff({ code, token: hostToken, teamName: TEAMS[0] });
    ok(typeof handoff.handoffToken === 'string' && handoff.handoffToken.length >= 32,
      'the host gets back a long, single-use hand-off token');
    ok(handoff.expiresAtSec > Date.now() / 1000, 'and an expiry in the future');

    await rejects(
      t.reclaimTeam({ code, teamName: 'Nobody FC', handoffToken: handoff.handoffToken, token: newSessionToken() } as never),
      'BAD_RECOVERY_CODE', 'a handoffToken combined with a MISMATCHING teamName is refused');

    const newDeviceToken = newSessionToken();
    const claimed = await t.reclaimTeam({ code, handoffToken: handoff.handoffToken, token: newDeviceToken } as never);
    eq(claimed.rejoined, true, 'claiming a hand-off comes back as a rejoin');
    eq(claimed.teamName, TEAMS[0], 'and resolves to the team the link was minted for — no teamName needed');
    ok(typeof claimed.recoveryCode === 'string' && /^\d{4}$/.test(claimed.recoveryCode),
      'and REISSUES a fresh recovery code — the team evidently lost its old device');
    ok(claimed.recoveryCode !== driver.recoveryCode, 'a genuinely new code, not the old one echoed back');

    await rejects(t.read({ code, token: driver.teamToken }), 'BAD_TOKEN',
      "the original device's token stops working immediately");
    const asNewDevice = await t.read({ code, token: newDeviceToken });
    eq(asNewDevice.you.teamName, TEAMS[0], "the claiming device's token now authenticates as the team");

    await rejects(
      t.reclaimTeam({ code, handoffToken: handoff.handoffToken, token: newSessionToken() } as never),
      'BAD_RECOVERY_CODE', 'the same hand-off link cannot be used a second time');

    // Retried with the SAME new token — idempotent, not a failure.
    const retried = await t.reclaimTeam({ code, handoffToken: handoff.handoffToken, token: newDeviceToken } as never);
    eq(retried.rejoined, true, 'retrying a hand-off claim with the same new token is idempotent');
    eq(retried.teamToken, newDeviceToken, 'and hands back the same token, not a failure');
    ok(retried.recoveryCode === undefined, 'and does NOT reissue a second fresh code on the idempotent retry');
  }

  // ---- DRAFT SAVING --------------------------------------------------------
  //
  // ⚠ PHASE 3 OF DEVICE SWITCHING. The current year's UNSUBMITTED decisions,
  // auto-saved every few seconds by the client; saveDraft never locks a year
  // and is not a second way to edit one already locked. CallerView.draft is
  // the team's own player ONLY — never the host, never another team, never a
  // viewer watching this one.
  {
    const t = transport();
    const { code } = await freshRoom(t);
    const p0 = await t.join({ code, teamName: TEAMS[0], role: 'player' });
    const p1 = await t.join({ code, teamName: TEAMS[1], role: 'player' });
    const viewer = await t.join({ code, teamName: TEAMS[0], role: 'viewer' });

    await rejects(
      t.saveDraft({ code, token: newSessionToken(), yearNumber: 1, decisions: decisionsFor(1, 'forged') }),
      'BAD_TOKEN', 'an unrecognised token cannot save a draft');
    await rejects(
      t.saveDraft({ code, token: p0.teamToken, yearNumber: 2, decisions: decisionsFor(2, 'stale') }),
      'WRONG_YEAR', 'a draft for a year that is not the room\'s current one is refused');

    const saved = await t.saveDraft({ code, token: p0.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'first-draft') });
    ok(typeof saved.savedAt === 'number' && saved.savedAt > 0, 'saveDraft returns a savedAt timestamp');

    const mine = await t.read({ code, token: p0.teamToken });
    eq(mine.you.draft?.yearNumber, 1, "the saving team's own read carries the draft, for the right year");
    eq((mine.you.draft?.decisions as { marker?: string } | undefined)?.marker, 'first-draft',
      'and the exact decisions just saved');
    eq(mine.you.draft?.savedAt, saved.savedAt, 'and the same savedAt saveDraft returned');

    // Overwritten, not accumulated — one slot per team, not a history.
    const resaved = await t.saveDraft({ code, token: p0.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'second-draft') });
    const after = await t.read({ code, token: p0.teamToken });
    eq((after.you.draft?.decisions as { marker?: string } | undefined)?.marker, 'second-draft',
      'a second save replaces the first rather than keeping both');
    eq(after.you.draft?.savedAt, resaved.savedAt, 'and the newer savedAt');

    const other = await t.read({ code, token: p1.teamToken });
    ok(other.you.draft === undefined, "a DIFFERENT team's read never carries this team's draft");

    const host = await t.read({ code });
    ok(!JSON.stringify(host.room).includes('second-draft'), "the host's room view never carries a draft");

    const watched = await t.read({ code, token: viewer.teamToken });
    ok(watched.you.draft === undefined, "a VIEWER watching this team never carries its draft");

    // ⚠ A LOCKED YEAR ALWAYS WINS OVER ITS DRAFT. Locking the year deletes the
    // draft in the same write (server/rooms.ts's submit, localTransport.ts's
    // submit) — the whole point of the mechanism.
    await t.submit({ code, token: p0.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'locked-in') });
    const postLock = await t.read({ code, token: p0.teamToken });
    ok(postLock.you.draft === undefined, 'locking the year makes the draft disappear');

    await rejects(
      t.saveDraft({ code, token: p0.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'too-late') }),
      'INVALID_REQUEST', 'saving a draft for an already-locked year is refused');
  }

  // ---- UNDO LOCK -------------------------------------------------------
  //
  // ⚠ A HOST ACTION, NOT A PLAYER ONE. Reopens a team's current year after it
  // locked by submitting decisions; the decisions themselves are left
  // untouched, so the team's form reopens on exactly what it submitted. And
  // the undo must actually reach market-share computation
  // (storeSharesIfComplete/roomSharesFor) — not just the UI's "locked" flag —
  // which is the whole reason localTransport.ts gained its own lockedYears
  // map alongside the one DynamoDB already had.
  {
    const t = transport();
    const { code, hostToken } = await freshRoom(t);
    const p0 = await t.join({ code, teamName: TEAMS[0], role: 'player' });
    const p1 = await t.join({ code, teamName: TEAMS[1], role: 'player' });

    await rejects(
      t.undoLock({ code, token: p0.teamToken, teamName: TEAMS[0], yearNumber: 1 }),
      'NOT_HOST', "a team's own token cannot undo its own lock");
    await rejects(
      t.undoLock({ code, token: hostToken, teamName: 'Nobody FC', yearNumber: 1 }),
      'TEAM_NOT_FOUND', 'undoing a lock for an unknown team is refused');
    await rejects(
      t.undoLock({ code, token: hostToken, teamName: TEAMS[0], yearNumber: 1 }),
      'INVALID_REQUEST', 'a team that has not locked has nothing to undo');

    await t.submit({ code, token: p0.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'first-lock') });
    let mine = await t.read({ code, token: p0.teamToken });
    eq(mine.room.teams.find(x => x.name === TEAMS[0])?.locked, true, 'the team is locked after submitting decisions');

    await rejects(
      t.undoLock({ code, token: hostToken, teamName: TEAMS[0], yearNumber: 2 }),
      'WRONG_YEAR', "undoing a year that is not the room's current one is refused");

    await t.undoLock({ code, token: hostToken, teamName: TEAMS[0], yearNumber: 1 });
    mine = await t.read({ code, token: p0.teamToken });
    eq(mine.room.teams.find(x => x.name === TEAMS[0])?.locked, false, "the host's undo reopens the team's lock");
    eq(mine.room.teams.find(x => x.name === TEAMS[0])?.lockedYear, null, 'and clears lockedYear');
    eq((mine.you.decisionsByYear?.['1'] as { marker?: string } | undefined)?.marker, 'first-lock',
      "the team's submitted decisions are UNTOUCHED — undo reopens editing, it doesn't erase it");

    // Re-locking the same year afterward works normally.
    await t.submit({ code, token: p0.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'second-lock') });
    mine = await t.read({ code, token: p0.teamToken });
    eq(mine.room.teams.find(x => x.name === TEAMS[0])?.locked, true, 're-locking the same year after an undo succeeds normally');

    // ⚠ MARKET SHARE: undo it again, advance past year 1, then have p1 (who
    // never locked year 1 at all — already "stopped" by the existing rule)
    // post ITS year-1 result. That alone triggers the computation
    // (storeSharesIfComplete runs inside a result submit, never inside
    // advance). p0 is now undone and must be treated as "stopped" the SAME
    // way p1 always was, or the set would wait forever for a result nobody
    // will ever post against a lock that no longer exists.
    for (const p of [p0, p1]) await t.submit({ code, token: p.teamToken, yearNumber: 0, result: summaryFor(0, 1_000_000) });
    await t.undoLock({ code, token: hostToken, teamName: TEAMS[0], yearNumber: 1 });
    await step(t, code, hostToken);
    await t.submit({ code, token: p1.teamToken, yearNumber: 1, result: summaryFor(1, 1_000_000) });
    const sharesNow = (await t.read({ code, token: hostToken })).room.marketShares;
    eq(sharesNow?.year, 1, "year 1 completes on p1's post alone — p0 is not waited for, since its lock was undone");

    await rejects(
      t.undoLock({ code, token: hostToken, teamName: TEAMS[0], yearNumber: 1 }),
      'WRONG_YEAR', 'undoing a year the room has already advanced past is refused');
  }

  // ---- MID-GAME EDITS (wip/mid-game-edits) --------------------------------
  // The host changes the shock schedule and each line's development level for
  // the current year and later ones. Authority, the rules, the lock warning,
  // the history (host only), a team reading every year's settings, and the
  // point of it all: a team rejoining on ANOTHER DEVICE rebuilds from the room
  // and replays its played years byte-identical, while the edited year plays
  // on the new settings. A room never edited reads its setup for every year.
  {
    const t = transport();
    const [A, B] = [SHOCK_EVENTS[1].id, SHOCK_EVENTS[4].id];
    const host = newSessionToken();
    const made = await t.createRoom({
      hostToken: host, seed: '7', yearCount: 4, startingYear: 2027, eventName: 'Edits', expectedTeams: 2,
      lines: ['WC', 'GL'], developmentLevels: { WC: 'Low', GL: 'Low' }, shocks: [{ shockId: A, yearNumber: 2 }],
    });
    const code = made.code;
    const alpha = await t.join({ code, teamName: 'Alpha', role: 'player' });
    const beta = await t.join({ code, teamName: 'Beta', role: 'player' });

    // A ROOM NEVER EDITED — what an older room is — reads its setup for every year.
    const r0 = await t.read({ code, token: host });
    eq(r0.room.developmentLevelsByYear === undefined && r0.room.shocksOn === undefined && (r0.room.editHistory ?? []).length === 0, true,
      'a room never edited carries no settings by year, no pinned switch and no history');
    const oldBuild = buildTeamGame((await t.read({ code, token: beta.teamToken })).room, beta.lines);
    eq(oldBuild.gameState.setup.developmentLevelsByYear === undefined && oldBuild.gameState.setup.shocksOn === undefined, true,
      'a team\'s game from an unedited room reads its setup for every year');
    const json = (x: unknown) => JSON.stringify(x);
    const firstPlay = replayTeamYears(oldBuild.gameState, 3, undefined);
    const playedBefore = [json(oldBuild.opening?.result), ...firstPlay.produced.map(p => json(p.result))];

    await step(t, code, host);
    await step(t, code, host);
    // Alpha locks the current year (3) before the host's change.
    await t.submit({ code, token: alpha.teamToken, yearNumber: 3, decisions: decisionsFor(3, 'a3') });

    const y3 = { developmentLevels: { WC: 'High' as const, GL: 'Low' as const }, shocks: [B] };
    const y4 = { developmentLevels: { WC: 'High' as const, GL: 'Mid' as const }, shocks: [A, B] };
    await rejects(t.editGame({ code, token: alpha.teamToken, years: { '3': y3 } }), 'NOT_HOST', 'a team cannot change the game');
    await rejects(t.editGame({ code, token: host, years: { '2': y3 } }), 'INVALID_REQUEST', 'a played year cannot be changed');
    await rejects(t.editGame({ code, token: host, years: { '5': y3 } }), 'INVALID_REQUEST', 'a year past the game cannot be changed');
    await rejects(t.editGame({ code, token: host, years: { '3': { ...y3, shocks: ['no-such-event'] } } }), 'INVALID_REQUEST',
      'an unknown shock event is refused');

    const edit = await t.editGame({ code, token: host, years: { '3': y3, '4': y4 } });
    eq(edit.lockedTeams.join(','), 'Alpha', 'the change is made and names the team that had already locked the current year');
    eq(edit.edits.length, 6, 'the six changes are recorded (WC in 3 and 4, GL in 4, a shock in 3, two in 4)');
    eq((await t.editGame({ code, token: host, years: { '3': y3, '4': y4 } })).edits.length, 0, 'an edit that changes nothing records nothing');

    const hostView = await t.read({ code, token: host });
    eq(hostView.room.editHistory?.length, 6, 'the host reads the change history');
    eq((hostView.room.editHistory ?? []).every(e => e.by === 'Host' && typeof e.at === 'number' && e.yearNumber >= 3), true,
      'every history entry says who, when, and a current or later year');
    const betaView = await t.read({ code, token: beta.teamToken });
    eq(betaView.room.editHistory, undefined, 'a team is not told: its view carries no history');
    eq(json(betaView.room.developmentLevelsByYear), json({ '3': { WC: 'High' }, '4': { WC: 'High', GL: 'Mid' } }),
      'every team reads each year\'s levels');
    eq(betaView.room.shocksOn, true, 'the shock switch is pinned as it stood at setup');
    eq(json(betaView.room.shocks.filter(s => s.yearNumber === 2)), json([{ shockId: A, yearNumber: 2 }]), 'the played year\'s shock is untouched');

    // ANOTHER DEVICE: Beta rejoins with its token, rebuilds from the room and replays.
    const again = await t.join({ code, teamName: 'Beta', role: 'player', token: beta.teamToken });
    eq(again.rejoined, true, 'Beta rejoins on a second device');
    const dev2 = buildTeamGame(again.room, again.lines);
    const replay2 = replayTeamYears(dev2.gameState, 3, undefined);
    const playedAfter = [json(dev2.opening?.result), ...replay2.produced.map(p => json(p.result))];
    eq(playedAfter.length === playedBefore.length && playedAfter.every((r, i) => r === playedBefore[i]), true,
      'a second device replays the opening and every played year byte-identical after the edit');
    const third = buildTeamGame((await t.read({ code, token: beta.teamToken })).room, beta.lines);
    const y3a = replayTeamYears(replay2.state, 4, undefined).produced[0];
    const y3b = replayTeamYears(replayTeamYears(third.gameState, 3, undefined).state, 4, undefined).produced[0];
    eq(json(y3a?.result) === json(y3b?.result), true, 'two devices play the edited year identically');
    eq(json(y3a?.result) !== json(replayTeamYears(firstPlay.state, 4, undefined).produced[0]?.result), true,
      'and the edited year plays on the new settings, not the old');

    await step(t, code, host);
    await step(t, code, host);
    await rejects(t.editGame({ code, token: host, years: { '4': y4 } }), 'GAME_COMPLETE', 'a finished game cannot be changed');
  }

  // ---- ADVANCED DEVELOPMENT AT SETUP (pr/advanced-development) ------------
  // A room created with a level per line per year stores it as its settings
  // by year — the field Edit game writes — and its history opens with the
  // starting settings. Every team reads the table; each year plays at its own
  // level: identically to a SIMPLE room given the same table through Edit game
  // before year 1, and differently from the simple room left alone. Bad years
  // and levels are refused. A simple room stores nothing by year and no history.
  {
    const t = transport();
    const json = (x: unknown) => JSON.stringify(x);
    const table = {
      '1': { WC: 'Low' as const, GL: 'Off' as const, Property: 'High' as const },
      '2': { WC: 'Mid' as const, GL: 'Off' as const },
      '3': { WC: 'High' as const, GL: 'Low' as const },
      '4': { WC: 'High' as const, GL: 'High' as const },
    };
    const want = { '1': { WC: 'Low', GL: 'Off' }, '2': { WC: 'Mid', GL: 'Off' }, '3': { WC: 'High', GL: 'Low' }, '4': { WC: 'High', GL: 'High' } };
    const base = {
      seed: '7', yearCount: 4, startingYear: 2027, expectedTeams: 1, lines: ['WC', 'GL'] as CoverageLine[],
      developmentLevels: { WC: 'Low' as const, GL: 'Off' as const }, shocks: [],
    };
    for (const [bad, what] of [
      [{ '0': { WC: 'Low' } }, 'a year 0'], [{ '5': { WC: 'Low' } }, 'a year past the game'], [{ '1.5': { WC: 'Low' } }, 'a fractional year'],
      [{ '2': { WC: 'Extreme' } }, 'an unknown level'], [['Low'], 'a list in place of years'],
    ] as const) {
      await rejects(t.createRoom({ ...base, hostToken: newSessionToken(), eventName: 'Bad', developmentLevelsByYear: bad as never }),
        'INVALID_REQUEST', `advanced setup: ${what} is refused`);
    }
    const host = newSessionToken();
    const made = await t.createRoom({ ...base, hostToken: host, eventName: 'Advanced', developmentLevelsByYear: table });
    const hv = await t.read({ code: made.code, token: host });
    eq(json(hv.room.developmentLevelsByYear), json(want),
      'advanced setup: the room stores the table as its settings by year (the unplayed Property dropped)');
    const hist = hv.room.editHistory ?? [];
    eq(json(hist.map(e => [e.kind, e.yearNumber, e.by, e.levels])),
      json([1, 2, 3, 4].map(y => ['start', y, 'Host', want[String(y) as '1']])),
      'advanced setup: the host\'s change history opens with each year\'s starting settings');
    eq(hv.room.shocksOn, undefined, 'advanced setup: the shock switch is not pinned (no edit has been made)');
    const team = await t.join({ code: made.code, teamName: 'Alpha', role: 'player' });
    const tv = await t.read({ code: made.code, token: team.teamToken });
    eq(json(tv.room.developmentLevelsByYear), json(want), 'advanced setup: the team reads every year\'s levels');
    eq(tv.room.editHistory, undefined, 'advanced setup: a team reads no history');
    const advGame = buildTeamGame(tv.room, team.lines);
    eq(json(advGame.gameState.setup.developmentLevelsByYear), json(want), 'advanced setup: the team\'s game carries the table');

    // The twin: a simple room, the same table applied through Edit game before year 1.
    const host2 = newSessionToken();
    const twin = await t.createRoom({ ...base, hostToken: host2, eventName: 'Twin' });
    const tw0 = await t.read({ code: twin.code, token: host2 });
    eq(tw0.room.developmentLevelsByYear === undefined && (tw0.room.editHistory ?? []).length === 0, true,
      'a simple setup stores nothing by year and opens with no history');
    const plain = buildTeamGame(tw0.room, ['WC', 'GL']);
    await t.editGame({ code: twin.code, token: host2, years: Object.fromEntries(Object.entries(want).map(([y, d]) => [y, { developmentLevels: d as never, shocks: [] }])) });
    const twinTeam = await t.join({ code: twin.code, teamName: 'Alpha', role: 'player' });
    const twinGame = buildTeamGame((await t.read({ code: twin.code, token: twinTeam.teamToken })).room, twinTeam.lines);
    const yearsOf = (g: ReturnType<typeof buildTeamGame>) => [json(g.opening?.result), ...replayTeamYears(g.gameState, 5, undefined).produced.map(p => json(p.result))];
    const adv = yearsOf(advGame), tw = yearsOf(twinGame), pl = yearsOf(plain);
    eq(adv.length === 5 && adv.every((r, i) => r === tw[i]), true,
      'advanced setup: the opening and all four years play exactly as a simple room given the same table by Edit game');
    eq(adv[1] === pl[1], true, 'and year 1, at the simple levels, plays as the simple room does');
    eq([2, 3, 4].every(i => adv[i] !== pl[i]), true, 'while years 2 to 4, at their own levels, do not');

    // Edit game on an advanced room: its rules and history, unchanged.
    const e = await t.editGame({ code: made.code, token: host, years: { '3': { developmentLevels: { WC: 'Mid', GL: 'Low' }, shocks: [] } } });
    eq(json(e.edits.map(x => [x.kind, x.yearNumber, x.line, x.from, x.to])), json([['development', 3, 'WC', 'High', 'Mid']]),
      'Edit game on an advanced room reads the table: WC in year 3 from High to Mid');
    const hv2 = await t.read({ code: made.code, token: host });
    eq((hv2.room.editHistory ?? []).length, 5, 'and the history keeps the starting settings, then the edit');
  }

  // ---- MARKET COMPETITION (pr/market-competition) -------------------------
  //
  // The room's setting; what a lock carries; REAL LOCKING (a locked year refuses
  // a different set, the host's unlock reopens it, a team unlocked and not
  // re-locked plays its previous lock); the market step run ONCE at advance and
  // stored with the room; each team reading only its own result; a second device
  // replaying identically from it; a room with the market Off; and an older room
  // that never had the setting. The step's arithmetic is market-step-check's job.
  {
    const t = transport();
    const json = (x: unknown) => JSON.stringify(x);
    const host = newSessionToken();
    await rejects(t.createRoom({
      hostToken: newSessionToken(), seed: '7', yearCount: 3, startingYear: 2027, eventName: 'Bad', expectedTeams: 2,
      lines: WC, shocks: [], market: 'extreme' as never,
    }), 'INVALID_REQUEST', 'an unknown market level is refused');
    const made = await t.createRoom({
      hostToken: host, seed: '7', yearCount: 3, startingYear: 2027, eventName: 'Market', expectedTeams: 4,
      lines: WC, shocks: [], market: 'high',
    });
    const code = made.code;
    eq(made.room.market, 'high', 'the room carries its market level');
    const names = ['Alpha', 'Bravo', 'Charlie', 'Delta'];
    const joined = [];
    for (const n of names) joined.push(await t.join({ code, teamName: n, role: 'player' }));
    const [A, B, C, D] = joined;
    eq((await t.read({ code, token: A.teamToken })).room.market, 'high', 'every team reads the level');

    // What each team's own game sends with its lock: the struck rate, the book, the
    // three decisions. Bravo and Charlie post dearer rates so members move.
    const room0 = (await t.read({ code, token: host })).room;
    const game0 = buildTeamGame(room0, WC).gameState;
    const d1 = decisionsForYear(1, undefined, true);
    const base = marketLockInputFor(game0, d1, 1);
    ok(base !== null && base.byLine.WC !== undefined && base.byLine.WC.rate > 0 && base.byLine.WC.book > 0,
      "a team's game produces its lock's market input: a positive rate and book per line");
    eq(marketLockInputFor(game0, d1, 2), null, 'and none for a year its game is not on');
    const scaled = (m: MarketLockInput, f: number, extra: Partial<MarketLockInput['byLine']['WC'] & object> = {}): MarketLockInput =>
      ({ byLine: { WC: { ...m.byLine.WC!, rate: m.byLine.WC!.rate * f, ...extra } } });
    const inputs: MarketLockInput[] = [
      scaled(base!, 1.00, { newMembers: 0.10 }),
      scaled(base!, 1.06, { newMembers: 0.05, nonRenewal: 0.04 }),
      scaled(base!, 1.12),
    ];
    const dj = decisionsToJson(d1);

    await rejects(t.submit({ code, token: A.teamToken, yearNumber: 1, decisions: dj }), 'INVALID_REQUEST',
      'a lock in a market room without its rates and book is refused');
    await rejects(t.submit({ code, token: A.teamToken, yearNumber: 1, decisions: dj, market: { byLine: { WC: { ...inputs[0].byLine.WC!, rate: -1 } } } }),
      'INVALID_REQUEST', 'a lock with a rate that is not positive is refused');
    await rejects(t.submit({ code, token: A.teamToken, yearNumber: 1, decisions: dj, market: { byLine: {} } }),
      'INVALID_REQUEST', 'a lock missing a line the room plays is refused');
    for (let i = 0; i < 3; i++) await t.submit({ code, token: joined[i].teamToken, yearNumber: 1, decisions: dj, market: inputs[i] });

    // REAL LOCKING.
    await t.submit({ code, token: A.teamToken, yearNumber: 1, decisions: dj, market: inputs[0] });
    ok(true, 'the same lock sent again (a retry of a lost response) succeeds');
    await rejects(t.submit({ code, token: A.teamToken, yearNumber: 1, decisions: dj, market: scaled(base!, 0.9) }),
      'ALREADY_LOCKED', 'a locked team cannot send a different rate');
    await rejects(t.submit({ code, token: A.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'changed'), market: inputs[0] }),
      'ALREADY_LOCKED', 'nor different decisions');
    // The host unlocks Bravo; Bravo sends a new set; the new one stands.
    await t.undoLock({ code, token: host, teamName: 'Bravo', yearNumber: 1 });
    await t.submit({ code, token: B.teamToken, yearNumber: 1, decisions: dj, market: inputs[1] });
    eq((await t.read({ code, token: host })).room.teams.find(x => x.name === 'Bravo')?.locked, true,
      'an unlocked team locks again, with a different set if it likes');
    eq((await t.read({ code, token: host })).room.teams.find(x => x.name === 'Delta')?.locked, false,
      "the host sees who hasn't locked");
    eq((await t.read({ code, token: host })).room.marketByYear, undefined, 'no market step runs before the advance');

    // THE ADVANCE RUNS THE STEP, ONCE.
    await step(t, code, host);
    const hostAfter = (await t.read({ code, token: host })).room;
    const y1 = hostAfter.marketByYear?.['1'];
    ok(y1 !== undefined, 'the advance stores the year\'s market step with the room');
    eq(json(y1?.missing), json(['Delta']), 'a team that never locked is flagged to the host and left out');
    eq(json(Object.keys(y1?.result ?? {}).sort()), json(['Alpha', 'Bravo', 'Charlie']), 'every locked team has a result');
    eq(y1?.inputs.Bravo?.byLine.WC?.rate, inputs[1].byLine.WC!.rate, 'the step counts the rate the team posted');
    const r1 = y1!.result;
    ok((r1.Charlie?.WC?.willingShare ?? 0) > 0 && (r1.Charlie?.WC?.leftShare ?? 0) > 0, 'members want to leave the dearest team, and some do');
    eq(r1.Alpha?.WC?.willingShare, 0, 'nobody leaves the cheapest team for a dearer one');
    ok((r1.Alpha?.WC?.inGood ?? 0) > 0, 'the cheapest team with appetite takes leavers in');
    const out = Object.values(r1).reduce((s, x) => s + (x.WC?.outExposure ?? 0), 0);
    const inn = Object.values(r1).reduce((s, x) => s + (x.WC?.inGood ?? 0), 0);
    ok(Math.abs(out - inn) < 1e-6 * Math.max(1, out), 'every member who left a team joined another (leavers in = leavers out)');
    ok((r1.Charlie?.WC?.inGood ?? 0) + (r1.Charlie?.WC?.inOutside ?? 0) + (r1.Charlie?.WC?.inDropped ?? 0) === 0,
      'a team with no appetite takes nobody in');
    eq((await t.advance({ code, token: host, expectedYear: 1 })).advanced, false, 'a repeated advance (a lost response retried) does not advance again');
    eq(json((await t.read({ code, token: host })).room.marketByYear?.['1']), json(y1), 'and does not run the step again');

    // EACH TEAM READS ONLY ITS OWN.
    const aView = await t.read({ code, token: A.teamToken });
    eq(aView.room.marketByYear, undefined, 'a team does not read the room\'s market step');
    eq(json(Object.keys(aView.you?.marketByYear?.['1'] ?? {})), json(['WC']), 'a team reads its own result');
    eq(json(aView.you?.marketByYear?.['1']?.WC), json(r1.Alpha?.WC), 'and it is the stored one');
    eq((await t.read({ code, token: D.teamToken })).you?.marketByYear, undefined, 'a team left out has no result');
    const viewer = await t.join({ code, teamName: 'Alpha', role: 'viewer' });
    eq(json((await t.read({ code, token: viewer.teamToken })).you?.marketByYear), json(aView.you?.marketByYear),
      "a team's viewer reads the team's result");

    // REPLAY: the dearest team's year 1 plays its moves, and a second device plays it identically.
    const play = async (token: string, given?: RoomView) => {
      const me = await t.read({ code, token });
      const g = buildTeamGame(given ?? me.room, WC).gameState;
      return replayTeamYears(g, 2, me.you?.decisionsByYear, marketByYearForEngine(me.you?.marketByYear)).produced.map(p => json(p.result));
    };
    const first = await play(C.teamToken);
    const again = await t.join({ code, teamName: 'Charlie', role: 'player', token: C.teamToken });
    eq(again.rejoined, true, 'Charlie rejoins on a second device');
    const second = await play(C.teamToken, again.room);
    eq(first.length === 1 && json(first) === json(second), true, 'a second device replays the market year byte-identical');
    const cRead = await t.read({ code, token: C.teamToken });
    const without = replayTeamYears(buildTeamGame(cRead.room, WC).gameState, 2, cRead.you?.decisionsByYear).produced.map(p => json(p.result));
    eq(json(first) !== json(without), true, 'and the market result changes what the year plays');
    const c2 = replayTeamYears(buildTeamGame(cRead.room, WC).gameState, 2, cRead.you?.decisionsByYear,
      marketByYearForEngine(cRead.you?.marketByYear)).state;
    ok(c2.poolState.lines.WC!.bookExposure! < game0.poolState.lines.WC!.bookExposure!,
      "the dearest team's book is smaller after members leave");

    // YEAR 2 — THE DECISION RESET: Alpha locks; Bravo locks and is unlocked and
    // does not re-lock; Charlie does not lock; Delta never does anything. Each
    // team's client posts its year-1 result with the NEXT round's start — its
    // input at the reset, struck on its own game (SubmitRequest.market).
    const c1 = replayTeamYears(buildTeamGame(cRead.room, WC).gameState, 2, cRead.you?.decisionsByYear, marketByYearForEngine(cRead.you?.marketByYear));
    const cStart = marketLockInputFor(c1.state, roundStartDecisions(2, gameShocksOn(c1.state.setup, c1.state.instance)), 2);
    ok(cStart !== null, "Charlie's game strikes its round-start input for year 2, at the reset");
    await rejects(t.submit({ code, token: C.teamToken, yearNumber: 1, result: summaryFor(1, 1000), market: { byLine: {} } }),
      'INVALID_REQUEST', 'a round-start input missing a line the room plays is refused');
    await t.submit({ code, token: C.teamToken, yearNumber: 1, result: summaryFor(1, 1000), market: cStart! });
    const bStart = scaled(base!, 0.7);
    await t.submit({ code, token: B.teamToken, yearNumber: 1, result: summaryFor(1, 1000), market: bStart });
    await t.submit({ code, token: A.teamToken, yearNumber: 1, result: summaryFor(1, 1000), market: scaled(base!, 0.2) });
    const d2 = decisionsToJson(decisionsForYear(2, undefined, true));
    await t.submit({ code, token: A.teamToken, yearNumber: 2, decisions: d2, market: inputs[0] });
    await t.submit({ code, token: B.teamToken, yearNumber: 2, decisions: decisionsFor(2, 'b2-unlocked'), market: scaled(base!, 0.5) });
    await t.undoLock({ code, token: host, teamName: 'Bravo', yearNumber: 2 });
    await step(t, code, host);
    const y2 = (await t.read({ code, token: host })).room.marketByYear?.['2'];
    eq(json((await t.read({ code, token: host })).room.marketByYear?.['1']), json(y1), 'year 1\'s step is stored once and not rerun');
    eq(y2?.inputs.Charlie?.reset, true, 'a team that did not lock counts at the reset (flagged to the host)');
    eq(y2?.inputs.Charlie?.stale, false, 'not at its last lock');
    eq(json(y2?.inputs.Charlie?.byLine.WC), json(cStart!.byLine.WC), 'at the rate, book and market decisions the reset gives on its own game');
    ok(y2?.inputs.Charlie?.byLine.WC?.rate !== inputs[2].byLine.WC!.rate, 'and not its year-1 locked rate');
    eq(y2?.inputs.Bravo?.reset, true, 'a team unlocked and not re-locked counts at the reset too');
    eq(y2?.inputs.Bravo?.byLine.WC?.rate, bStart.byLine.WC!.rate, 'at its round-start rate — not the set it sent and had unlocked, nor its year-1 lock');
    eq((await t.read({ code, token: B.teamToken })).you?.decisionsByYear?.['2'], undefined,
      'and its unlocked set is gone, so its game plays the reset');
    eq(y2?.inputs.Alpha?.reset, undefined, 'a team that locked counts at what it locked, its round-start input unused');
    eq(y2?.inputs.Alpha?.byLine.WC?.rate, inputs[0].byLine.WC!.rate, 'its locked rate');
    eq(json(y2?.missing), json(['Delta']), 'a team with no lock and no round-start input is left out — nothing carries');
    // The room is New (every room created is, pr/market-new-only) at High on the current levels: its own fade.
    eq(y2?.result.Alpha?.WC?.bookRiskBefore, 1 + (1 - marketParams('high', 'new', 2).bookRiskFade) * (y1!.result.Alpha!.WC!.bookRisk - 1),
      "each year's book risk starts from last year's, faded towards 1.00 by the room's level (New High, 25%)");
    // THE GAME PLAYS WHAT THE MARKET COUNTED: Charlie's year 2 replays on the reset, on two devices alike.
    const cRead2 = await t.read({ code, token: C.teamToken });
    eq(jsonOf(decisionsForYear(2, cRead2.you?.decisionsByYear, false, cRead2.room.decisionReset === true)), jsonOf(resetDecisionSet(2, false)),
      "Charlie's game plays the reset in year 2");
    const playTo3 = (r: RoomView, you: typeof cRead2.you) =>
      replayTeamYears(buildTeamGame(r, WC).gameState, 3, you?.decisionsByYear, marketByYearForEngine(you?.marketByYear), r.decisionReset === true).produced.map(p => json(p.result));
    const cAgain = await t.join({ code, teamName: 'Charlie', role: 'player', token: C.teamToken });
    eq(json(playTo3(cRead2.room, cRead2.you)), json(playTo3(cAgain.room, (await t.read({ code, token: C.teamToken })).you)),
      'a rejoin on a second device replays the reset year byte-identical');

    // A ROOM FROM BEFORE THE RESET keeps its rule: an unlocked team counts at its last lock, `stale`.
    const pre = await t.createRoom({ hostToken: newSessionToken(), seed: '7', yearCount: 3, startingYear: 2027, eventName: 'Pre-reset', expectedTeams: 2, lines: WC, shocks: [], market: 'high' });
    await store.unreset(pre.code);
    eq((await t.read({ code: pre.code })).room.decisionReset, undefined, 'a room from before the reset reads no decisionReset');
    const p1 = await t.join({ code: pre.code, teamName: 'Old One', role: 'player' });
    const p2 = await t.join({ code: pre.code, teamName: 'Old Two', role: 'player' });
    await t.submit({ code: pre.code, token: p1.teamToken, yearNumber: 1, decisions: dj, market: inputs[0] });
    await t.submit({ code: pre.code, token: p2.teamToken, yearNumber: 1, decisions: dj, market: inputs[2] });
    await step(t, pre.code, pre.hostToken);
    await t.submit({ code: pre.code, token: p2.teamToken, yearNumber: 1, result: summaryFor(1, 1000), market: scaled(base!, 0.3) });
    await t.submit({ code: pre.code, token: p1.teamToken, yearNumber: 2, decisions: d2, market: inputs[0] });
    await step(t, pre.code, pre.hostToken);
    const preY = (await t.read({ code: pre.code, token: pre.hostToken })).room.marketByYear;
    eq(preY?.['2']?.inputs['Old Two']?.stale, true, 'there, a team that did not lock still counts at its last locked rate');
    eq(preY?.['2']?.inputs['Old Two']?.byLine.WC?.rate, inputs[2].byLine.WC!.rate, 'its year-1 lock — a round-start input is ignored');
    const prePrev = preY!['1'].result['Old Two']!.WC!;
    eq(preY?.['2']?.inputs['Old Two']?.byLine.WC?.book, prePrev.bookAfter * (1 - prePrev.engineNonRenewal),
      "on its book carried forward from last year's step");

    // MARKET OFF: a lock needs no market input, and an advance stores no step.
    const off = await t.createRoom({ hostToken: newSessionToken(), seed: '7', yearCount: 2, startingYear: 2027, eventName: 'Off', expectedTeams: 1, lines: WC, shocks: [], market: 'off' });
    eq(off.room.market, 'off', 'a room with the market Off says so');
    const o1 = await t.join({ code: off.code, teamName: 'Solo', role: 'player' });
    await t.submit({ code: off.code, token: o1.teamToken, yearNumber: 1, decisions: dj });
    ok(true, 'a lock in a room with the market Off needs no rates');
    await rejects(t.submit({ code: off.code, token: o1.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'x') }), 'ALREADY_LOCKED',
      'real locking holds with the market Off too');
    await step(t, off.code, off.hostToken);
    eq((await t.read({ code: off.code, token: off.hostToken })).room.marketByYear, undefined, 'a room with the market Off stores no step');
    eq((await t.read({ code: off.code, token: o1.teamToken })).you?.marketByYear, undefined, 'and its team has no result');

    // AN OLDER ROOM: no setting stored at all reads Off and plays as one.
    const old = await t.createRoom({ hostToken: newSessionToken(), seed: '7', yearCount: 2, startingYear: 2027, eventName: 'Old', expectedTeams: 1, lines: WC, shocks: [], market: 'medium' });
    await store.unmarket(old.code);
    eq((await t.read({ code: old.code, token: old.hostToken })).room.market, 'off', 'an older room, with no setting stored, reads Off');
    const ol = await t.join({ code: old.code, teamName: 'Elder', role: 'player' });
    await t.submit({ code: old.code, token: ol.teamToken, yearNumber: 1, decisions: dj });
    await step(t, old.code, old.hostToken);
    eq((await t.read({ code: old.code, token: old.hostToken })).room.marketByYear, undefined, 'and stores no market step');
  }

  // ---- THE ASSESSMENT RULES (pr/assessment-rules) --------------------------
  //
  // A new room stores the rules (assessmentRules: 2) and every caller and every
  // team's game reads them. The market step loads a team's assessment into the
  // rate it compares: rate × (1 + loaded ÷ the struck member charge), where the
  // load is the posted assessment HELD TO THE LIMIT the team's own posted year
  // before gives (the dividend's mirror: only on a negative closing surplus, up
  // to the exact deficit; none at zero or above). Every
  // expected figure below is worked BY HAND from the posted summary, not by the
  // code under test. A team counted at the reset loads nothing; the final year
  // loads nothing; a line whose year before was never posted is trusted to $15M.
  // An invalid assessment is refused. An OLDER ROOM (no stamp) stores and steps
  // byte-identically to a room where nobody assessed. Controls must fail.
  {
    const t = transport();
    const json = (x: unknown) => JSON.stringify(x);
    const mk = (eventName: string, yearCount = 3) => t.createRoom({ hostToken: newSessionToken(), seed: '7', yearCount, startingYear: 2027,
      eventName, expectedTeams: 5, lines: WC, shocks: [], market: 'high' });
    const made = await mk('Assess');
    const { code, hostToken: host } = made;
    eq(made.room.assessmentRules, 2, 'assessment rules: a new room stores the rules (assessmentRules 2)');
    const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'];
    const tm: Record<string, { teamToken: string }> = {};
    for (const n of names) tm[n] = await t.join({ code, teamName: n, role: 'player' });
    eq((await t.read({ code, token: tm.Alpha.teamToken })).room.assessmentRules, 2, 'assessment rules: every team reads them');
    eq((await t.read({ code, token: '' })).room.assessmentRules, 2, 'assessment rules: and so does an anonymous caller');
    const room0 = (await t.read({ code, token: host })).room;
    eq(buildTeamGame(room0, WC).gameState.setup.assessmentRules, 2, "assessment rules: each team's game is built with them");

    const d1 = decisionsForYear(1, undefined, true);
    const base = marketLockInputFor(buildTeamGame(room0, WC).gameState, d1, 1)!;
    const R = base.byLine.WC!.rate;
    const CHARGE = 20_000_000;
    // `memberCharge` null: the charge left off (the default is the fixture's).
    const lock = (assessment?: number, memberCharge: number | null = assessment === undefined ? null : CHARGE): MarketLockInput =>
      ({ byLine: { WC: { ...base.byLine.WC!, ...(assessment !== undefined ? { assessment } : {}), ...(memberCharge !== null ? { memberCharge } : {}) } } });
    // A posted year with WC's closing surplus.
    const posted = (year: number, surplus: number): TeamYearSummary => summaryFor(year, surplus);
    const dj = decisionsToJson(d1);

    // INVALID ASSESSMENTS ARE REFUSED.
    await rejects(t.submit({ code, token: tm.Alpha.teamToken, yearNumber: 1, decisions: dj, market: lock(3_000_000, null) }),
      'INVALID_REQUEST', 'assessment rules: an assessment without the member charge is refused');
    await rejects(t.submit({ code, token: tm.Alpha.teamToken, yearNumber: 1, decisions: dj, market: lock(16_000_000) }),
      'INVALID_REQUEST', 'assessment rules: an assessment over the slider\'s $15M is refused');
    await rejects(t.submit({ code, token: tm.Alpha.teamToken, yearNumber: 1, decisions: dj, market: lock(-1_000_000) }),
      'INVALID_REQUEST', 'assessment rules: an assessment that is not positive is refused');
    await rejects(t.submit({ code, token: tm.Alpha.teamToken, yearNumber: 1, decisions: dj, market: lock(3_000_000, 0) }),
      'INVALID_REQUEST', 'assessment rules: a member charge that is not positive is refused');

    // YEAR 1. Opening (year 0) WC surplus −$5M, so the limit is the $5M deficit,
    // for Alpha, Bravo and Echo; exactly $0 (none, as a dividend needs a positive
    // surplus) for Charlie; Delta posts no year 0 (unknown).
    for (const [n, surplus] of [['Alpha', -5_000_000], ['Bravo', -5_000_000], ['Charlie', 0], ['Echo', -5_000_000]] as const) {
      await t.submit({ code, token: tm[n].teamToken, yearNumber: 0, result: posted(0, surplus) });
    }
    const A1 = 3_000_000, B1 = 12_000_000, C1 = 4_000_000, D1 = 9_000_000;
    await t.submit({ code, token: tm.Alpha.teamToken, yearNumber: 1, decisions: dj, market: lock(A1) });
    await t.submit({ code, token: tm.Bravo.teamToken, yearNumber: 1, decisions: dj, market: lock(B1) });
    await t.submit({ code, token: tm.Charlie.teamToken, yearNumber: 1, decisions: dj, market: lock(C1) });
    await t.submit({ code, token: tm.Delta.teamToken, yearNumber: 1, decisions: dj, market: lock(D1) });
    await t.submit({ code, token: tm.Echo.teamToken, yearNumber: 1, decisions: dj, market: lock() });
    await step(t, code, host);
    const y1 = (await t.read({ code, token: host })).room.marketByYear?.['1'];
    const want1: Record<string, number> = { Alpha: A1, Bravo: 5_000_000, Charlie: 0, Delta: D1 };
    const loadProblems = (y: typeof y1, want: Record<string, number>): string[] => {
      const out: string[] = [];
      for (const [n, loaded] of Object.entries(want)) {
        const l = y?.inputs[n]?.byLine.WC;
        if (l?.assessmentLoaded !== loaded) out.push(`${n} loaded ${String(l?.assessmentLoaded)} vs ${loaded}`);
        const rate = R * (1 + loaded / CHARGE);
        if (!(l?.comparedRate !== undefined && Math.abs(l.comparedRate - rate) <= 1e-12 * rate)) out.push(`${n} compared ${String(l?.comparedRate)} vs ${rate}`);
        if (l?.rate !== R) out.push(`${n} locked rate ${String(l?.rate)} vs ${R}`);
      }
      return out;
    };
    const p1 = loadProblems(y1, want1);
    ok(p1.length === 0, `assessment rules: the market loads each assessment as worked by hand — within the limit in full, over it at the limit ($12M posted, $5M loaded), none where the line is at zero, $15M-trusted where the year before was never posted${p1.length ? ': ' + p1.join('; ') : ''}`);
    eq(y1?.inputs.Bravo?.byLine.WC?.assessment, B1, 'assessment rules: the posted amount is kept beside the clamped load');
    eq(json(y1?.inputs.Echo?.byLine.WC), json({ rate: R, book: base.byLine.WC!.book, newMembers: base.byLine.WC!.newMembers, nonRenewal: base.byLine.WC!.nonRenewal }),
      'assessment rules: a team that did not assess is stored exactly as before');
    // THE STEP RAN ON THE COMPARED RATES: every team locked the same rate, so only the load can move members.
    const r1 = y1!.result;
    ok((r1.Bravo?.WC?.willingShare ?? 0) > 0 && (r1.Delta?.WC?.willingShare ?? 0) > 0,
      'assessment rules: members are willing to leave the teams whose load made them dearer');
    ok((r1.Bravo?.WC?.willingShare ?? 0) > (r1.Alpha?.WC?.willingShare ?? 0), 'assessment rules: more of them where the load is larger ($5M against $3M)');
    eq(r1.Charlie?.WC?.willingShare ?? 0, 0, 'assessment rules: nobody leaves a team whose assessment was not allowed (nothing loaded)');
    eq(r1.Echo?.WC?.willingShare ?? 0, 0, 'assessment rules: nor one that did not assess');
    // CONTROLS: the hand-worked expectation broken must fail the comparison.
    ok(loadProblems(y1, { ...want1, Bravo: B1 }).length > 0, 'assessment rules control: loading the posted $12M (unclamped) is refused');
    ok(loadProblems(y1, { ...want1, Charlie: C1 }).length > 0, 'assessment rules control: loading an assessment the line may not make is refused');

    // YEAR 2. Year 1 posted: Alpha WC −$3.2M, so the limit is $3.2M exactly (no
    // rounding to the slider's $1M). Bravo posts the same, a round-start input carrying an assessment, locks with
    // one and is unlocked: it counts at the reset and loads nothing.
    await t.submit({ code, token: tm.Alpha.teamToken, yearNumber: 1, result: posted(1, -3_200_000), market: lock() });
    await t.submit({ code, token: tm.Bravo.teamToken, yearNumber: 1, result: posted(1, -3_200_000), market: lock(2_000_000) });
    await t.submit({ code, token: tm.Alpha.teamToken, yearNumber: 2, decisions: decisionsToJson(decisionsForYear(2, undefined, true)), market: lock(15_000_000) });
    await t.submit({ code, token: tm.Bravo.teamToken, yearNumber: 2, decisions: decisionsFor(2, 'b2'), market: lock(2_000_000) });
    await t.undoLock({ code, token: host, teamName: 'Bravo', yearNumber: 2 });
    await step(t, code, host);
    const y2 = (await t.read({ code, token: host })).room.marketByYear?.['2'];
    const p2 = loadProblems(y2, { Alpha: 3_200_000 });
    ok(p2.length === 0, `assessment rules: year 2 loads the limit off the team's own posted year 1 ($15M posted, the exact $3.2M deficit loaded)${p2.length ? ': ' + p2.join('; ') : ''}`);
    ok(loadProblems(y2, { Alpha: 4_000_000 }).length > 0, 'assessment rules control: a load rounded up to the slider\'s $1M step is refused');
    eq(y2?.inputs.Bravo?.reset, true, 'assessment rules: an unlocked team counts at the reset');
    eq(y2?.inputs.Bravo?.byLine.WC?.comparedRate === undefined && y2?.inputs.Bravo?.byLine.WC?.assessmentLoaded === undefined, true,
      'assessment rules: and loads no assessment, whatever its round-start input carried');

    // YEAR 3, THE FINAL YEAR: Alpha's posted year 2 allows one, and it loads nothing.
    await t.submit({ code, token: tm.Alpha.teamToken, yearNumber: 2, result: posted(2, -3_200_000), market: lock() });
    await t.submit({ code, token: tm.Alpha.teamToken, yearNumber: 3, decisions: decisionsToJson(decisionsForYear(3, undefined, true)), market: lock(2_000_000) });
    await step(t, code, host);
    const y3 = (await t.read({ code, token: host })).room.marketByYear?.['3'];
    const p3 = loadProblems(y3, { Alpha: 0 });
    ok(p3.length === 0, `assessment rules: in the final year nothing is loaded${p3.length ? ': ' + p3.join('; ') : ''}`);
    ok(loadProblems(y3, { Alpha: 2_000_000 }).length > 0, 'assessment rules control: a final-year load is refused');

    // AN OLDER ROOM: unlimited and byte-identical. Two rooms from before the rules,
    // played alike except that in one every lock carries an assessment: what they
    // store is the same, byte for byte, and no team's game is built with the rules.
    const older = async (assess: boolean) => {
      const r = await mk('Before', 2);
      await store.unassess(r.code);
      const a = await t.join({ code: r.code, teamName: 'Old A', role: 'player' });
      const b = await t.join({ code: r.code, teamName: 'Old B', role: 'player' });
      await t.submit({ code: r.code, token: a.teamToken, yearNumber: 0, result: posted(0, -5_000_000) });
      await t.submit({ code: r.code, token: a.teamToken, yearNumber: 1, decisions: dj, market: lock(assess ? 9_000_000 : undefined) });
      await t.submit({ code: r.code, token: b.teamToken, yearNumber: 1, decisions: dj, market: lock(assess ? 15_000_000 : undefined) });
      await step(t, r.code, r.hostToken);
      const v = (await t.read({ code: r.code, token: r.hostToken })).room;
      return { v, mine: (await t.read({ code: r.code, token: a.teamToken })).you?.marketByYear };
    };
    const [o1, o2] = [await older(true), await older(false)];
    eq(o1.v.assessmentRules, undefined, 'assessment rules: an older room reads no rules');
    eq('assessmentRules' in buildTeamGame(o1.v, WC).gameState.setup, false, "assessment rules: and its teams' games are built without them (unlimited)");
    eq(json(o1.v.marketByYear), json(o2.v.marketByYear), 'assessment rules: an older room stores its market step byte-identically, assessments or not');
    eq(json(o1.mine), json(o2.mine), "assessment rules: and each team's result is the same");
    const tampered = JSON.parse(json(o1.v.marketByYear)) as NonNullable<typeof o1.v.marketByYear>;
    tampered['1'].inputs['Old A']!.byLine.WC!.rate *= 1.01;
    ok(json(tampered) !== json(o2.v.marketByYear), 'assessment rules control: one stored rate changed fails the byte comparison');
  }

  // ---- MARKET VERSION (pr/market-new-version) ------------------------------
  //
  // NEW IS THE ONLY VERSION FOR NEW ROOMS (pr/market-new-only): a room created
  // without a version, or with "new", is New — stored, read by every caller,
  // carried on every stored market year, replayed identically on a second
  // device; a request for Current, or an unknown version, is refused. An older
  // room with no version stored still reads Current, plays the Current step and
  // stores no version. The New step's arithmetic and the fixed admin are
  // market-new-version-check's job.
  {
    const t = transport();
    const json = (x: unknown) => JSON.stringify(x);
    await rejects(t.createRoom({
      hostToken: newSessionToken(), seed: '7', yearCount: 2, startingYear: 2027, eventName: 'Bad', expectedTeams: 2,
      lines: WC, shocks: [], market: 'medium', marketVersion: 'newer' as never,
    }), 'INVALID_REQUEST', 'an unknown market version is refused');
    const plain = await t.createRoom({ hostToken: newSessionToken(), seed: '7', yearCount: 2, startingYear: 2027, eventName: 'Plain',
      expectedTeams: 2, lines: WC, shocks: [], market: 'medium' });
    eq(plain.room.marketVersion === 'new' && plain.room.marketScale === 2, true,
      'a room created without a version is New, on the current levels (scale 2) — the host no longer chooses');
    await rejects(t.createRoom({ hostToken: newSessionToken(), seed: '7', yearCount: 2, startingYear: 2027, eventName: 'Current',
      expectedTeams: 2, lines: WC, shocks: [], market: 'medium', marketVersion: 'current' }), 'INVALID_REQUEST',
      'a request for the Current version is refused: no new room plays it');
    const host = newSessionToken();
    const made = await t.createRoom({ hostToken: host, seed: '7', yearCount: 3, startingYear: 2027, eventName: 'New',
      expectedTeams: 3, lines: WC, shocks: [], market: 'medium', marketVersion: 'new' });
    const code = made.code;
    eq(made.room.marketVersion, 'new', 'a New-version room carries its version');
    eq(made.room.marketScale, 2, 'and is stamped with the rescaled levels it was created on (scale 2)');
    const again = await t.createRoom({ hostToken: host, seed: '7', yearCount: 3, startingYear: 2027, eventName: 'New',
      expectedTeams: 3, lines: WC, shocks: [], market: 'medium', marketVersion: 'new' });
    eq(again.reused === true && again.code === code && again.room.marketVersion === 'new', true, 'a retried create returns the same room, still New');
    const joined = [];
    for (const n of ['Alpha', 'Bravo', 'Charlie']) joined.push(await t.join({ code, teamName: n, role: 'player' }));
    eq((await t.read({ code, token: joined[0].teamToken })).room.marketVersion, 'new', 'every team reads the version');
    eq((await t.read({ code, token: '' })).room.marketVersion, 'new', 'and so does an anonymous caller');
    eq((await t.read({ code, token: joined[0].teamToken })).room.marketScale, 2, 'every caller reads the level-table stamp');
    const game0 = buildTeamGame((await t.read({ code, token: host })).room, WC).gameState;
    eq(game0.setup.marketVersion, 'new', "each team's game is built on the room's version");
    const d1 = decisionsForYear(1, undefined, true);
    const base = marketLockInputFor(game0, d1, 1)!;
    const f = [1.00, 1.06, 1.15];
    for (let i = 0; i < 3; i++) {
      await t.submit({ code, token: joined[i].teamToken, yearNumber: 1, decisions: decisionsToJson(d1),
        market: { byLine: { WC: { ...base.byLine.WC!, rate: base.byLine.WC!.rate * f[i], newMembers: 0.10 } } } });
    }
    await step(t, code, host);
    const y1 = (await t.read({ code, token: host })).room.marketByYear?.['1'];
    eq(y1?.version, 'new', "the year's stored market step carries the version it ran on");
    eq(y1?.scale, 2, 'and the level table (scale 2)');
    ok((y1?.result.Charlie?.WC?.leftShare ?? 0) > 0, 'members leave the dearest team');

    // YEAR 2, so the fixed admin bites (in year 1 its fixed half is year 1's own admin).
    for (let i = 0; i < 3; i++) {
      await t.submit({ code, token: joined[i].teamToken, yearNumber: 2, decisions: decisionsToJson(decisionsForYear(2, undefined, true)),
        market: { byLine: { WC: { ...base.byLine.WC!, rate: base.byLine.WC!.rate * f[i], newMembers: 0.10 } } } });
    }
    await step(t, code, host);
    eq((await t.read({ code, token: host })).room.marketByYear?.['2']?.version, 'new', 'and so does the next year\'s');
    eq(json((await t.read({ code, token: host })).room.marketByYear?.['1']), json(y1), 'year 1\'s step is stored once and kept');

    // REPLAY: the dearest team's two years on a second device are byte-identical, and differ without the version.
    const C = joined[2];
    const play = async (token: string, given?: RoomView, strip = false) => {
      const me = await t.read({ code, token });
      const g = buildTeamGame(given ?? me.room, WC).gameState;
      const gs = strip ? { ...g, setup: { ...g.setup, marketVersion: undefined } } : g;
      return replayTeamYears(gs, 3, me.you?.decisionsByYear, marketByYearForEngine(me.you?.marketByYear)).produced.map(p => json(p.result));
    };
    const first = await play(C.teamToken);
    const rejoin = await t.join({ code, teamName: 'Charlie', role: 'player', token: C.teamToken });
    eq(rejoin.room.marketVersion, 'new', 'a rejoin reads the version');
    const second = await play(C.teamToken, rejoin.room);
    eq(first.length === 2 && json(first) === json(second), true, 'a second device replays the New-version years byte-identical');
    const stripped = await play(C.teamToken, undefined, true);
    eq(first[0] === stripped[0] && first[1] !== stripped[1], true,
      'and the version changes what year 2 plays (the fixed admin), not year 1 (where the fixed half is year 1\'s own admin)');

    // AN OLDER ROOM: the version taken off the stored record reads Current, and its market step stores no version.
    const oldHost = newSessionToken();
    const old = await t.createRoom({ hostToken: oldHost, seed: '7', yearCount: 2, startingYear: 2027, eventName: 'Old',
      expectedTeams: 2, lines: WC, shocks: [], market: 'medium', marketVersion: 'new' });
    await store.unversion(old.code);
    eq((await t.read({ code: old.code, token: oldHost })).room.marketVersion, undefined, 'an older room, with no version stored, reads Current');
    const oj = [await t.join({ code: old.code, teamName: 'Elder', role: 'player' }), await t.join({ code: old.code, teamName: 'Oak', role: 'player' })];
    const og = buildTeamGame((await t.read({ code: old.code, token: oldHost })).room, WC).gameState;
    eq(og.setup.marketVersion, undefined, 'and its teams\' games are built on Current');
    for (let i = 0; i < 2; i++) {
      await t.submit({ code: old.code, token: oj[i].teamToken, yearNumber: 1, decisions: decisionsToJson(d1),
        market: { byLine: { WC: { ...base.byLine.WC!, rate: base.byLine.WC!.rate * f[i * 2], newMembers: 0.10 } } } });
    }
    await step(t, old.code, oldHost);
    const oy1 = (await t.read({ code: old.code, token: oldHost })).room.marketByYear?.['1'];
    eq(oy1 !== undefined && oy1.version === undefined, true, 'and its market step runs on Current, storing no version');
    // AND IT REPLAYS UNCHANGED: its team's year, rebuilt on a second device, is byte-identical, on a game with no version.
    const oldPlay = async (token: string, given?: RoomView) => {
      const me = await t.read({ code: old.code, token });
      const g = buildTeamGame(given ?? me.room, WC).gameState;
      return { v: g.setup.marketVersion, r: replayTeamYears(g, 2, me.you?.decisionsByYear, marketByYearForEngine(me.you?.marketByYear)).produced.map(p => json(p.result)) };
    };
    const o1 = await oldPlay(oj[1].teamToken);
    const oRejoin = await t.join({ code: old.code, teamName: 'Oak', role: 'player', token: oj[1].teamToken });
    const o2 = await oldPlay(oj[1].teamToken, oRejoin.room);
    eq(o1.v === undefined && o1.r.length === 1 && json(o1.r) === json(o2.r), true,
      'an older Current room replays its year byte-identical on a second device, its games built with no version');

    // A NEW ROOM FROM BEFORE THE RESCALE: the stamp taken off reads absent (scale 1, the levels it started with), and its
    // market step stores no scale; which values scale 1 plays is market-new-version-check's job.
    const preHost = newSessionToken();
    const pre = await t.createRoom({ hostToken: preHost, seed: '7', yearCount: 2, startingYear: 2027, eventName: 'Pre-rescale',
      expectedTeams: 2, lines: WC, shocks: [], market: 'high', marketVersion: 'new' });
    await store.unscale(pre.code);
    const preRoom = (await t.read({ code: pre.code, token: preHost })).room;
    eq(preRoom.marketVersion === 'new' && preRoom.marketScale === undefined, true,
      'a New room created before the rescale, with no stamp stored, reads New with no scale (it keeps the levels it started with)');
    const pj = [await t.join({ code: pre.code, teamName: 'Elder', role: 'player' }), await t.join({ code: pre.code, teamName: 'Oak', role: 'player' })];
    for (let i = 0; i < 2; i++) {
      await t.submit({ code: pre.code, token: pj[i].teamToken, yearNumber: 1, decisions: decisionsToJson(d1),
        market: { byLine: { WC: { ...base.byLine.WC!, rate: base.byLine.WC!.rate * f[i * 2], newMembers: 0.10 } } } });
    }
    await step(t, pre.code, preHost);
    const py1 = (await t.read({ code: pre.code, token: preHost })).room.marketByYear?.['1'];
    eq(py1 !== undefined && py1.version === 'new' && py1.scale === undefined, true, 'and its market step runs New with no scale stored (scale 1)');
  }

  // ---- THE MARKET MODEL ------------------------------------------------
  //
  // pr/residual-market: Standard (default) or Residual market, with the market on. A Residual market room is
  // stored as such, read by every caller, carried on every stored market year with its residual market, built
  // into every team's game, and replayed byte-identical on a second device; an unknown model, and a Residual
  // market with the market Off, are refused; an older room — the model taken off its record — reads Standard
  // and stores no model. Its arithmetic is residual-market-check's job.
  {
    const t = transport();
    const json = (x: unknown) => JSON.stringify(x);
    const req = (over: Record<string, unknown>) => ({ hostToken: newSessionToken(), seed: '7', yearCount: 2, startingYear: 2027,
      eventName: 'Model', expectedTeams: 2, lines: WC, shocks: [], market: 'medium' as const, ...over });
    await rejects(t.createRoom(req({ marketModel: 'remnant' as never })), 'INVALID_REQUEST', 'an unknown market model is refused');
    await rejects(t.createRoom(req({ market: 'off', marketModel: 'residual' })), 'INVALID_REQUEST',
      'a Residual market with the market Off is refused');
    const plainM = await t.createRoom(req({}));
    eq(plainM.room.marketModel, undefined, 'a room created without a model is Standard (nothing stored)');
    const stdM = await t.createRoom(req({ marketModel: 'standard' }));
    eq(stdM.room.marketModel, undefined, 'and so is one created Standard');
    const host = newSessionToken();
    const made = await t.createRoom({ ...req({ marketModel: 'residual', yearCount: 3, expectedTeams: 3 }), hostToken: host });
    const code = made.code;
    eq(made.room.marketModel, 'residual', 'a Residual market room carries its model');
    const again = await t.createRoom({ ...req({ marketModel: 'residual', yearCount: 3, expectedTeams: 3 }), hostToken: host });
    eq(again.reused === true && again.code === code && again.room.marketModel === 'residual', true, 'a retried create returns the same room, still Residual market');
    const joined = [];
    for (const n of ['Alpha', 'Bravo', 'Charlie']) joined.push(await t.join({ code, teamName: n, role: 'player' }));
    eq((await t.read({ code, token: joined[0].teamToken })).room.marketModel, 'residual', 'every team reads the model');
    eq((await t.read({ code, token: '' })).room.marketModel, 'residual', 'and so does an anonymous caller');
    const game0 = buildTeamGame((await t.read({ code, token: host })).room, WC).gameState;
    eq(game0.setup.marketModel, 'residual', "each team's game is built on the room's model");
    const d1 = decisionsForYear(1, undefined, true);
    const base = marketLockInputFor(game0, d1, 1)!;
    const f = [1.00, 1.04, 1.30];
    for (const y of [1, 2]) {
      for (let i = 0; i < 3; i++) {
        await t.submit({ code, token: joined[i].teamToken, yearNumber: y, decisions: decisionsToJson(decisionsForYear(y, undefined, true)),
          market: { byLine: { WC: { ...base.byLine.WC!, rate: base.byLine.WC!.rate * f[i], newMembers: 0.10, nonRenewal: i === 0 ? 0.05 : 0 } } } });
      }
      await step(t, code, host);
    }
    const years = (await t.read({ code, token: host })).room.marketByYear!;
    eq(years['1']?.model === 'residual' && years['2']?.model === 'residual' && !!years['1']?.rm?.WC && !!years['2']?.rm?.WC, true,
      "every year's stored market step carries the model it ran on and its residual market");
    ok((years['1']?.result.Charlie?.WC?.secondExitShare ?? 0) > 0, 'the far dearer team loses members through the second exit');
    ok((years['2']?.rm?.WC?.start ?? 0) > 0, "and last year's residual market carries into the next year's step");
    const y1M = json(years['1']);
    for (let i = 0; i < 3; i++) await t.read({ code, token: joined[i].teamToken });
    eq(json((await t.read({ code, token: host })).room.marketByYear?.['1']), y1M, "year 1's step is stored once and kept");

    // REPLAY: the dearest team's two years on a second device are byte-identical, and differ when built Standard.
    const C = joined[2];
    const playM = async (token: string, given?: RoomView, standard = false) => {
      const me = await t.read({ code, token });
      const room = given ?? me.room;
      const g = buildTeamGame(standard ? { ...room, marketModel: undefined } : room, WC).gameState;
      return replayTeamYears(g, 3, me.you?.decisionsByYear, marketByYearForEngine(me.you?.marketByYear)).produced.map(p => json(p.result));
    };
    const firstM = await playM(C.teamToken);
    const rejoinM = await t.join({ code, teamName: 'Charlie', role: 'player', token: C.teamToken });
    eq(rejoinM.room.marketModel, 'residual', 'a rejoin reads the model');
    const secondM = await playM(C.teamToken, rejoinM.room);
    eq(firstM.length === 2 && json(firstM) === json(secondM), true, 'a second device replays the Residual market years byte-identical');
    const standardM = await playM(C.teamToken, undefined, true);
    eq(firstM[0] !== standardM[0] && firstM[1] !== standardM[1], true, 'and the model changes what every year plays (the books grow, losses trend at its own rate)');

    // AN OLDER ROOM: the model taken off the stored record reads Standard, and its market step stores no model.
    const oldHostM = newSessionToken();
    const oldM = await t.createRoom({ ...req({ marketModel: 'residual' }), hostToken: oldHostM });
    await store.unmodel(oldM.code);
    eq((await t.read({ code: oldM.code, token: oldHostM })).room.marketModel, undefined, 'an older room, with no model stored, reads Standard');
    const ojM = [await t.join({ code: oldM.code, teamName: 'Elder', role: 'player' }), await t.join({ code: oldM.code, teamName: 'Oak', role: 'player' })];
    const ogM = buildTeamGame((await t.read({ code: oldM.code, token: oldHostM })).room, WC).gameState;
    eq(ogM.setup.marketModel, undefined, "and its teams' games are built Standard");
    for (let i = 0; i < 2; i++) {
      await t.submit({ code: oldM.code, token: ojM[i].teamToken, yearNumber: 1, decisions: decisionsToJson(d1),
        market: { byLine: { WC: { ...base.byLine.WC!, rate: base.byLine.WC!.rate * f[i * 2], newMembers: 0.10 } } } });
    }
    await step(t, oldM.code, oldHostM);
    const oy1M = (await t.read({ code: oldM.code, token: oldHostM })).room.marketByYear?.['1'];
    eq(oy1M !== undefined && oy1M.model === undefined && oy1M.rm === undefined, true, 'and its market step runs Standard, storing no model and no residual market');
  }

  // ---- TEAM NUMBERS ------------------------------------------------------
  //
  // The first team to join is Team 1, the next Team 2, and so on — stored with
  // the room, never changed once given, never reused (contract teamNumbers).
  // An OLDER ROOM, written before numbers existed, is numbered by join order the
  // first time it is read; `store` reaches around the interface to make one.
  {
    const t = transport();
    const { code, hostToken } = await freshRoom(t);
    const numbersOf = async (token = hostToken) =>
      Object.fromEntries((await t.read({ code, token })).room.teams.map(x => [x.name, x.teamNumber]));
    const joined = [];
    for (const name of TEAMS) joined.push(await t.join({ code, teamName: name, role: 'player' }));
    const want = JSON.stringify({ [TEAMS[0]]: 1, [TEAMS[1]]: 2, [TEAMS[2]]: 3 });
    eq(JSON.stringify(await numbersOf()), want, 'teams joining in a known order are numbered 1, 2, 3 in that order');
    eq(JSON.stringify((await t.read({ code, token: hostToken })).room.teams.map(x => x.name)), JSON.stringify(TEAMS),
      'and the host reads them in join order');
    eq(JSON.stringify(await numbersOf(joined[1].teamToken)), want, 'a player reads the same numbers');
    eq(JSON.stringify(await numbersOf('')), want, 'and so does an anonymous caller');
    eq(JSON.stringify((await store.stored(code)).byName), want, 'the numbers are stored with the room');
    await t.join({ code, teamName: TEAMS[0], role: 'player', token: joined[0].teamToken });
    const v = await t.join({ code, teamName: TEAMS[2], role: 'viewer' });
    await t.submit({ code, token: joined[1].teamToken, yearNumber: 1, decisions: decisionsFor(1, 'n') });
    eq(JSON.stringify(await numbersOf(v.teamToken)), want, 'a rejoin, a viewer and a submit change no number');
    await step(t, code, hostToken);
    eq(JSON.stringify(await numbersOf()), want, 'nor does an advance');

    // ⚠ NEVER REUSED: with team 3 taken out of the stored room, the next team
    // to join is 4, not 3. (No endpoint removes a team; the store does.)
    const late = await freshRoom(t);
    const l1 = await t.join({ code: late.code, teamName: TEAMS[0], role: 'player' });
    await t.join({ code: late.code, teamName: TEAMS[1], role: 'player' });
    await t.join({ code: late.code, teamName: TEAMS[2], role: 'player' });
    await store.dropTeam(late.code, TEAMS[2]);
    await t.join({ code: late.code, teamName: 'Fourth FC', role: 'player' });
    const lateNumbers = Object.fromEntries((await t.read({ code: late.code, token: l1.teamToken })).room.teams.map(x => [x.name, x.teamNumber]));
    eq(JSON.stringify(lateNumbers), JSON.stringify({ [TEAMS[0]]: 1, [TEAMS[1]]: 2, 'Fourth FC': 4 }),
      'a team that leaves takes its number with it: the next team is 4, not 3');

    // ---- an older room, with no numbers stored ----
    const old = await freshRoom(t);
    for (const name of [TEAMS[2], TEAMS[0], TEAMS[1]]) await t.join({ code: old.code, teamName: name, role: 'player' });
    await store.unnumber(old.code);
    const before = await store.stored(old.code);
    ok(before.next === undefined && Object.values(before.byName).every(n => n === undefined),
      'the older room is stored with no team numbers and no next number');
    const oldWant = JSON.stringify({ [TEAMS[2]]: 1, [TEAMS[0]]: 2, [TEAMS[1]]: 3 });
    const firstRead = Object.fromEntries((await t.read({ code: old.code, token: old.hostToken })).room.teams.map(x => [x.name, x.teamNumber]));
    eq(JSON.stringify(firstRead), oldWant, 'an older room read for the first time is numbered by join order');
    const after = await store.stored(old.code);
    eq(JSON.stringify(after.byName), oldWant, 'and that first read stores the numbers with the room');
    eq(after.next, 4, 'with the room\'s next number one past them');
    const fifth = await t.join({ code: old.code, teamName: 'Fourth FC', role: 'player' });
    const thereafter = Object.fromEntries((await t.read({ code: old.code, token: fifth.teamToken })).room.teams.map(x => [x.name, x.teamNumber]));
    eq(JSON.stringify(thereafter), JSON.stringify({ ...JSON.parse(oldWant), 'Fourth FC': 4 }),
      'the next team to join the older room is 4, and none of the first three moved');

    // An older room JOINED before anyone reads it is numbered by the join.
    const old2 = await freshRoom(t);
    for (const name of [TEAMS[1], TEAMS[0]]) await t.join({ code: old2.code, teamName: name, role: 'player' });
    await store.unnumber(old2.code);
    await t.join({ code: old2.code, teamName: TEAMS[2], role: 'player' });
    eq(JSON.stringify((await store.stored(old2.code)).byName), JSON.stringify({ [TEAMS[1]]: 1, [TEAMS[0]]: 2, [TEAMS[2]]: 3 }),
      'an older room\'s first join numbers its teams by join order and itself after them, and stores them');
  }


  // ---- TEAM-CHOSEN POOL NAMES (wip/team-chosen-names) ----------------------
  //
  // Each team names its own pool at join: trimmed, 3 to 30 characters, unique
  // in the room regardless of case. The host may rename a team (renameTeam);
  // the history records it, and the team's handle (`name`) never moves, so its
  // token, recovery code, viewers and replay are untouched. An older room keeps
  // its host-set pool name and its teams' names.
  {
    const t = transport();
    const made = await freshRoom(t);
    const { code, hostToken } = made;
    eq(made.room.teamPoolNames, true, 'a new room has each team name its own pool');
    await rejects(t.join({ code, teamName: 'Hb', role: 'player' }), 'INVALID_REQUEST', 'a pool name under 3 characters is refused');
    await rejects(t.join({ code, teamName: 'x'.repeat(31), role: 'player' }), 'INVALID_REQUEST', 'a pool name over 30 characters is refused');
    await rejects(t.join({ code, teamName: '   ', role: 'player' }), 'INVALID_REQUEST', 'a blank pool name is refused');
    const a = await t.join({ code, teamName: '  Harbour Mutual  ', role: 'player', token: newSessionToken() });
    eq(a.teamName, 'Harbour Mutual', 'the name is trimmed');
    const thirty = await t.join({ code, teamName: 'y'.repeat(30), role: 'player' });
    eq(thirty.teamName.length, 30, 'exactly 30 characters is allowed');
    await rejects(t.join({ code, teamName: 'harbour MUTUAL', role: 'player' }), 'TEAM_TAKEN',
      'the same name in another case is taken');
    const back = await t.join({ code, teamName: 'HARBOUR MUTUAL', role: 'player', token: a.teamToken });
    ok(back.rejoined && back.teamName === 'Harbour Mutual', 'its own player returning with the name in another case rejoins its team');
    const v = await t.join({ code, teamName: 'harbour mutual', role: 'viewer' });
    eq(v.teamName, 'Harbour Mutual', 'a viewer may name the team in any case');
    const b = await t.join({ code, teamName: 'Cedar Valley', role: 'player' });

    // ---- the host's rename ----
    await rejects(t.renameTeam({ code, token: a.teamToken, teamName: 'Harbour Mutual', newName: 'Bayside Pool' }), 'NOT_HOST',
      'a team cannot rename itself or another');
    await rejects(t.renameTeam({ code, token: hostToken, teamName: 'No Such Team', newName: 'Bayside Pool' }), 'TEAM_NOT_FOUND',
      'renaming a team not in the room is refused');
    await rejects(t.renameTeam({ code, token: hostToken, teamName: 'Harbour Mutual', newName: 'Bp' }), 'INVALID_REQUEST',
      'a rename follows the length rule');
    await rejects(t.renameTeam({ code, token: hostToken, teamName: 'Harbour Mutual', newName: 'CEDAR valley' }), 'TEAM_TAKEN',
      "a rename to another team's name, in any case, is refused");
    const before = (await t.read({ code, token: hostToken })).room.editHistory?.length ?? 0;
    const r = await t.renameTeam({ code, token: hostToken, teamName: 'Harbour Mutual', newName: '  Bayside Pool ' });
    ok(r.edit?.kind === 'team-renamed' && r.edit.fromName === 'Harbour Mutual' && r.edit.toName === 'Bayside Pool' && r.edit.teamNumber === 1,
      'the rename returns its history entry: team 1, Harbour Mutual -> Bayside Pool');
    const hostRoom = (await t.read({ code, token: hostToken })).room;
    const renamed = hostRoom.teams.find(x => x.name === 'Harbour Mutual');
    ok(renamed?.displayName === 'Bayside Pool' && renamed.teamNumber === 1,
      "the team shows the new name, keeps its handle and its number");
    eq(hostRoom.editHistory?.length, before + 1, 'the change history records the rename');
    // Field for field: a stored map comes back in its own key order.
    const sorted = (x: unknown) => JSON.stringify(Object.fromEntries(Object.entries((x ?? {}) as object).sort(([p], [q]) => p.localeCompare(q))));
    eq(sorted(hostRoom.editHistory?.at(-1)), sorted(r.edit), 'as the entry the call returned');
    const asPlayer = await t.read({ code, token: b.teamToken });
    eq(asPlayer.room.teams.find(x => x.name === 'Harbour Mutual')?.displayName, 'Bayside Pool', 'another team sees the new name');
    eq(asPlayer.room.standings?.teams.find(x => x.name === 'Harbour Mutual')?.displayName, 'Bayside Pool',
      'and so do the standings (the Market Survey)');
    eq((await t.renameTeam({ code, token: hostToken, teamName: 'Bayside Pool', newName: 'Bayside Pool' })).edit, undefined,
      'renaming to the name it shows records nothing');
    eq((await t.read({ code, token: hostToken })).room.editHistory?.length, before + 1, 'and adds no history');
    await rejects(t.join({ code, teamName: 'BAYSIDE pool', role: 'player' }), 'TEAM_TAKEN', 'a renamed name is taken, in any case');
    await rejects(t.join({ code, teamName: 'Harbour Mutual', role: 'player' }), 'TEAM_TAKEN', "and the team's joined name stays its own");
    eq((await t.join({ code, teamName: 'Bayside Pool', role: 'viewer' })).teamName, 'Harbour Mutual',
      'a viewer may name the team by its new name');

    // ---- rejoin and replay keep it ----
    const again = await t.join({ code, teamName: 'Harbour Mutual', role: 'player', token: a.teamToken });
    ok(again.rejoined && again.room.teams.find(x => x.name === 'Harbour Mutual')?.displayName === 'Bayside Pool',
      'a rejoin keeps the new name');
    if (a.recoveryCode) {
      const moved = await t.reclaimTeam({ code, teamName: 'Bayside Pool', recoveryCode: a.recoveryCode, token: newSessionToken() });
      eq((await t.read({ code, token: moved.teamToken })).room.teams.find(x => x.name === moved.teamName)?.displayName, 'Bayside Pool',
        'a team reclaimed on another device keeps the new name');
    }
    const g = buildTeamGame({ ...hostRoom, shocks: [] }, WC, 'Bayside Pool').gameState;
    eq(g.setup.poolName, 'Bayside Pool', "the team's game calls its pool by the team's shown name");
    eq(buildTeamGame({ ...hostRoom, shocks: [] }, WC).gameState.setup.poolName, hostRoom.poolName, 'with no team in hand, the room\'s pool name');
    const back2 = await t.renameTeam({ code, token: hostToken, teamName: 'Bayside Pool', newName: 'Harbour Mutual' });
    eq(back2.edit?.toName, 'Harbour Mutual', 'renaming back to the joined name is recorded too');
    eq((await t.read({ code, token: hostToken })).room.teams.find(x => x.name === 'Harbour Mutual')?.displayName, undefined,
      'and clears the rename');
    eq((await t.join({ code, teamName: 'Bayside Pool', role: 'player' })).rejoined, false, 'which frees the renamed name');

    // ---- an older room keeps everything ----
    const old = await freshRoom(t);
    const oldTeam = await t.join({ code: old.code, teamName: 'Old Harbour', role: 'player' });
    await store.legacyRoom(old.code, 'Old Harbour', 'OH');
    const oldRoom = (await t.read({ code: old.code, token: old.hostToken })).room;
    eq(oldRoom.teamPoolNames, undefined, 'an older room carries no teamPoolNames');
    ok(oldRoom.teams.some(x => x.name === 'OH'), 'and keeps a name the rules would refuse today');
    const oldBack = await t.join({ code: old.code, teamName: 'OH', role: 'player', token: oldTeam.teamToken });
    ok(oldBack.rejoined && oldBack.teamName === 'OH', "its team rejoins under that name");
    eq(buildTeamGame({ ...oldRoom, shocks: [] }, WC, 'OH').gameState.setup.poolName, oldRoom.poolName,
      "and an older room's games keep its host-set pool name for every team");
  }


  // ---- REMOVE A TEAM (pr/remove-team) -------------------------------------
  //
  // The host removes a team before the first advance: the team goes entirely
  // (roster entry, token, recovery code, PIN, viewers, hand-off links, draft,
  // its year-1 lock and its opening post), its name is freed, its number is not
  // given back, the year-0 shares are recomputed without it, and its tokens are
  // answered TEAM_REMOVED. After the first advance the removal is refused.
  {
    const t = transport();
    const { code, hostToken } = await freshRoom(t);
    const a = await t.join({ code, teamName: 'Harbour Mutual', role: 'player', token: newSessionToken() });
    const b = await t.join({ code, teamName: 'Cedar Valley', role: 'player', token: newSessionToken() });
    const c = await t.join({ code, teamName: 'Bayside Pool', role: 'player', token: newSessionToken() });
    for (const p of [a, b, c]) await t.submit({ code, token: p.teamToken, yearNumber: 0, result: summaryFor(0, 500) });
    const viewer = await t.join({ code, teamName: 'Cedar Valley', role: 'viewer', token: newSessionToken() });
    await t.submit({ code, token: b.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'cedar-lock') });
    await t.saveDraft({ code, token: a.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'harbour-draft') });
    const handoff = await t.createHandoff({ code, token: hostToken, teamName: 'Cedar Valley' });
    if (b.recoveryCode) {
      await rejects(t.reclaimTeam({ code, teamName: 'Cedar Valley', recoveryCode: '0000' === b.recoveryCode ? '1111' : '0000', token: newSessionToken() }),
        'BAD_RECOVERY_CODE', 'a wrong recovery code (so the team has a reclaim counter to delete)');
    }
    const before = (await t.read({ code, token: hostToken })).room;
    const cedar = before.teams.find(x => x.name === 'Cedar Valley')!;
    ok(cedar.locked && Object.keys(before.marketSharesByYear?.['0']?.byTeam ?? {}).length === 3,
      'before: Cedar Valley has locked year 1, and the opening shares count three teams');
    const id = await store.teamId(code, 'Cedar Valley');
    const lobbyBefore = (await t.listEvents({})).events.find(e => e.code === code)?.teams;

    // ---- refusals before anything is removed ----
    await rejects(t.removeTeam({ code, token: a.teamToken, teamName: 'Cedar Valley', teamNumber: cedar.teamNumber }), 'NOT_HOST',
      'a team cannot remove a team');
    await rejects(t.removeTeam({ code, token: viewer.teamToken, teamName: 'Cedar Valley', teamNumber: cedar.teamNumber }), 'NOT_HOST',
      'nor can a viewer');
    await rejects(t.removeTeam({ code, token: hostToken, teamName: 'No Such Team', teamNumber: 9 }), 'TEAM_NOT_FOUND',
      'removing a team not in the room is refused');
    await rejects(t.removeTeam({ code, token: hostToken, teamName: 'Cedar Valley', teamNumber: cedar.teamNumber + 1 }), 'TEAM_NOT_FOUND',
      'the name with another number is not the team');

    // ---- the removal ----
    const r = await t.removeTeam({ code, token: hostToken, teamName: 'Cedar Valley', teamNumber: cedar.teamNumber });
    ok(r.edit.kind === 'team-removed' && r.edit.teamNumber === 2 && r.edit.fromName === 'Cedar Valley',
      'the removal returns its history entry: Team 2, Cedar Valley');
    const host = (await t.read({ code, token: hostToken })).room;
    eq(host.teams.map(x => x.name).join(','), 'Harbour Mutual,Bayside Pool', 'the room holds the other two teams, in join order');
    eq(host.teams.map(x => x.teamNumber).join(','), '1,3', 'which keep their numbers');
    eq(host.editHistory?.at(-1)?.kind, 'team-removed', 'the change history records it');
    const shares0 = host.marketSharesByYear?.['0']?.byTeam ?? {};
    eq(Object.keys(shares0).sort().join(','), 'Bayside Pool,Harbour Mutual', 'the opening shares are recomputed without it');
    ok(Math.abs(Object.values(shares0).reduce((x, v) => x + v.pool, 0) - 1) < 1e-9, `and sum to 1 (${JSON.stringify(shares0)})`);
    eq((await t.listEvents({})).events.find(e => e.code === code)?.teams, (lobbyBefore ?? 0) - 1, "the lobby's team count drops by one");
    eq((await store.leftovers(code, id, b.pin)).join(', '), '',
      'nothing of the team is left stored: token, name, PIN, viewers, hand-off, reclaim counter, lock, opening post');
    const harbour = await t.read({ code, token: a.teamToken });
    eq(JSON.stringify(harbour.you.draft?.decisions), JSON.stringify(decisionsFor(1, 'harbour-draft')), "another team's draft is untouched");

    // ---- its tokens: TEAM_REMOVED ----
    await rejects(t.read({ code, token: b.teamToken }), 'TEAM_REMOVED', "the removed player's read: TEAM_REMOVED");
    await rejects(t.read({ code, token: viewer.teamToken }), 'TEAM_REMOVED', "its viewer's read: TEAM_REMOVED");
    await rejects(t.submit({ code, token: b.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'after') }), 'TEAM_REMOVED',
      'its submit: TEAM_REMOVED');
    await rejects(t.saveDraft({ code, token: b.teamToken, yearNumber: 1, decisions: decisionsFor(1, 'after') }), 'TEAM_REMOVED',
      'its saveDraft: TEAM_REMOVED');
    await rejects(t.join({ code, teamName: 'Cedar Valley', role: 'player', token: b.teamToken }), 'TEAM_REMOVED',
      'a join retried with its token: TEAM_REMOVED, not a new team');
    await rejects(t.reclaimTeam({ code, handoffToken: handoff.handoffToken, token: newSessionToken() }), 'BAD_RECOVERY_CODE',
      'its hand-off link no longer works');
    if (b.recoveryCode) {
      await rejects(t.reclaimTeam({ code, teamName: 'Cedar Valley', recoveryCode: b.recoveryCode, token: newSessionToken() }), 'TEAM_NOT_FOUND',
        'its recovery code: the team is not in the room');
    }
    if (b.pin) await rejects(t.join({ pin: b.pin, role: 'viewer' } as never), 'TEAM_NOT_FOUND', 'its viewer PIN finds nothing');

    // ---- twice, and the freed name ----
    await rejects(t.removeTeam({ code, token: hostToken, teamName: 'Cedar Valley', teamNumber: cedar.teamNumber }), 'TEAM_NOT_FOUND',
      'removing it twice: TEAM_NOT_FOUND');
    const again = await t.join({ code, teamName: 'cedar valley', role: 'player', token: newSessionToken() });
    ok(!again.rejoined && again.teamName === 'cedar valley', 'its name is free: a new team joins under it');
    const fresh = (await t.read({ code, token: hostToken })).room.teams.find(x => x.name === 'cedar valley');
    eq(fresh?.teamNumber, 4, 'as Team 4: a number is never given twice');
    eq(fresh?.locked, false, 'unlocked: the removed team\'s lock went with it');
    await rejects(t.removeTeam({ code, token: hostToken, teamName: 'Cedar Valley', teamNumber: cedar.teamNumber }), 'TEAM_NOT_FOUND',
      'a retry of the removal does not remove the new team');
    eq((await t.read({ code, token: hostToken })).room.teams.length, 3, 'which is still in the room');
    await t.submit({ code, token: again.teamToken, yearNumber: 0, result: summaryFor(0, 500) });

    // ---- the first advance: the step counts only the teams in the room ----
    await step(t, code, hostToken);
    const after = (await t.read({ code, token: hostToken })).room;
    eq(after.currentYear, 2, 'the room advances');
    await rejects(t.removeTeam({ code, token: hostToken, teamName: 'Harbour Mutual', teamNumber: 1 }), 'EVENT_IN_PROGRESS',
      'after the first advance a removal is refused: EVENT_IN_PROGRESS');
    eq(after.teams.length, 3, 'and removes nothing');
    eq((await store.leftovers(code, id, b.pin)).join(', '), '', 'the advance wrote nothing for the removed team');

    // A room with the market on: its year-1 step has no removed team in it.
    const m = await t.createRoom({
      hostToken: newSessionToken(), seed: '7', yearCount: 3, startingYear: 2026, eventName: 'Remove market',
      expectedTeams: 3, lines: WC, shocks: [], market: 'high',
    });
    const ms = await Promise.all(['Alpha Pool', 'Bravo Pool', 'Charlie Pool'].map(n =>
      t.join({ code: m.code, teamName: n, role: 'player', token: newSessionToken() })));
    for (const p of ms) await t.submit({ code: m.code, token: p.teamToken, yearNumber: 0, result: summaryFor(0, 500) });
    const bravo = (await t.read({ code: m.code, token: m.hostToken })).room.teams.find(x => x.name === 'Bravo Pool')!;
    const bravoId = await store.teamId(m.code, 'Bravo Pool');
    // Bravo has a draft and no lock: the draft goes with it.
    await t.saveDraft({ code: m.code, token: ms[1].teamToken, yearNumber: 1, decisions: decisionsFor(1, 'bravo-draft') });
    await t.removeTeam({ code: m.code, token: m.hostToken, teamName: 'Bravo Pool', teamNumber: bravo.teamNumber });
    await step(t, m.code, m.hostToken);
    const mHost = (await t.read({ code: m.code, token: m.hostToken })).room;
    const step1 = mHost.marketByYear?.['1'];
    ok(step1 !== undefined && JSON.stringify(step1).includes('Alpha Pool') && !JSON.stringify(step1).includes('Bravo Pool'),
      'the market step after a removal counts the teams in the room and not the removed one');
    eq((await store.leftovers(m.code, bravoId, ms[1].pin)).join(', '), '', 'and nothing of it is left stored, its draft included');
  }

}

// ---------------------------------------------------------------- the passes

async function runPass(label: string, make: typeof makeTransport, hooks: StoreHooks = localStore): Promise<number> {
  makeTransport = make;
  store = hooks;
  failures.length = 0;
  checks = 0;
  await main();
  console.log(`  ${label.padEnd(22)} ${checks - failures.length}/${checks} assertions passed`);
  for (const f of failures) console.log(`    FAIL  ${f}`);
  return failures.length;
}

async function all(): Promise<void> {
  console.log('session-contract-check — the SAME assertions against each implementation\n');

  let bad = await runPass('localStorage', () => new LocalSessionTransport({ latencyMs: 0 }));

  // The stub is started here rather than assumed: the harness is the thing that
  // must not need a running environment to be useful.
  const { createStubServer } = await import('./session-stub-server');
  const server: Server = createStubServer();
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  bad += await runPass('HTTP + stub server', () => new HttpSessionTransport({ baseUrl: `http://127.0.0.1:${port}` }));
  await new Promise<void>(r => { server.close(() => r()); });

  if (process.argv.includes('--dynamo')) bad += await dynamoPasses();

  console.log('');
  if (bad > 0) {
    console.log(`FAIL — ${bad} assertion(s) failed.`);
    process.exit(1);
  }
  console.log('PASS — seven endpoints, token authority, redaction, carry-forward, the lobby and the failure path,');
  console.log(process.argv.includes('--dynamo')
    ? '       identically over localStorage, the stub, DynamoDB and the Lambda handler.'
    : '       identically over localStorage and over the wire.');
}

// ---------------------------------------------------------------- --dynamo

const DYNAMO_IMAGE = 'amazon/dynamodb-local:3.3.1';

function docker(args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/**
 * The real server's dispatch behind a real socket. Turns each request into the
 * API Gateway HTTP API (v2) event the Lambda receives and writes back the result
 * it returns, adding nothing — the handler owns every status and header.
 */
function lambdaShim(handler: ReturnType<typeof makeHandler>): Server {
  return createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c as Buffer));
    req.on('end', () => {
      void (async () => {
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k] = v;
        const rawPath = (req.url ?? '/').split('?')[0];
        const event = {
          version: '2.0',
          routeKey: '$default',
          rawPath,
          rawQueryString: '',
          headers,
          requestContext: { http: { method: req.method ?? 'GET', path: rawPath } },
          body: Buffer.concat(chunks).toString('utf8'),
          isBase64Encoded: false,
        } as unknown as APIGatewayProxyEventV2;
        const out = await handler(event);
        res.writeHead(out.statusCode ?? 200, (out.headers ?? {}) as Record<string, string>);
        res.end(out.body ?? '');
      })();
    });
  });
}

async function dynamoPasses(): Promise<number> {
  const { CreateTableCommand, DynamoDBClient, ListTablesCommand, ScanCommand, UpdateTimeToLiveCommand } = await import('@aws-sdk/client-dynamodb');
  const { DynamoSessionTransport } = await import('../../src/session/server/rooms');
  const { dynamoFromEnv } = await import('../../src/session/server/dynamo');
  const { handler } = await import('../../src/session/server/handler');
  const { unzipSync } = await import('fflate');
  const name = `ripple-contract-${process.pid}`;
  const table = 'ripple-sessions-contract';
  let bad = 0;
  docker(['run', '-d', '--rm', '--name', name, '-p', '127.0.0.1::8000', DYNAMO_IMAGE]);
  try {
    const port = docker(['port', name, '8000/tcp']).split('\n')[0].split(':').pop();
    const client = {
      endpoint: `http://127.0.0.1:${port}`,
      region: 'us-west-2',
      // ⚠ DUMMY CREDENTIALS, ON PURPOSE. With these and a local endpoint the SDK
      // cannot reach a real account even on a machine that has real ones.
      credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
    };
    const raw = new DynamoDBClient(client);
    for (let i = 0; ; i++) {
      try { await raw.send(new ListTablesCommand({})); break; } catch (e) {
        if (i > 60) throw e;
        await new Promise(r => setTimeout(r, 250));
      }
    }
    // The schema docs/SESSION_DYNAMODB.md gives the console: pk/sk strings,
    // on-demand, TTL on expiresAtSec. No secondary index.
    await raw.send(new CreateTableCommand({
      TableName: table,
      AttributeDefinitions: [
        { AttributeName: 'pk', AttributeType: 'S' },
        { AttributeName: 'sk', AttributeType: 'S' },
      ],
      KeySchema: [
        { AttributeName: 'pk', KeyType: 'HASH' },
        { AttributeName: 'sk', KeyType: 'RANGE' },
      ],
      BillingMode: 'PAY_PER_REQUEST',
    }));
    await raw.send(new UpdateTimeToLiveCommand({
      TableName: table,
      TimeToLiveSpecification: { Enabled: true, AttributeName: 'expiresAtSec' },
    }));

    // ⚠ REACH: EACH PASS MUST BE SEEN TO WRITE TO THIS CONTAINER'S TABLE. A pass
    // that silently fell through to an implementation already known to work —
    // a wrong import, the wrong container, a handler with an injected transport
    // nobody meant — would read 144/144 exactly like a real one. The count of
    // items in THIS table before and after each pass is what cannot be faked
    // from anywhere else. It is not one of the 144; it is whether they ran here.
    const countItems = async (): Promise<number> => {
      let n = 0;
      let start: Record<string, AttributeValue> | undefined;
      do {
        const page = await raw.send(new ScanCommand({ TableName: table, Select: 'COUNT', ExclusiveStartKey: start }));
        n += page.Count ?? 0;
        start = page.LastEvaluatedKey;
      } while (start);
      return n;
    };
    const reached = async (label: string, run: () => Promise<number>): Promise<number> => {
      const before = await countItems();
      const failed = await run();
      const wrote = (await countItems()) - before;
      console.log(`  ${''.padEnd(22)} reach: ${wrote} items written to DynamoDB Local by this pass`);
      if (wrote <= 0) {
        console.log(`    FAIL  ${label} wrote nothing to the table — it did not run against DynamoDB`);
        return failed + 1;
      }
      return failed;
    };

    const dynamo = dynamoFromEnv({ tableName: table, client });
    // The room header's roster, for the TEAM NUMBERS block (StoreHooks).
    const { GetCommand, UpdateCommand } = await import('@aws-sdk/lib-dynamodb');
    const { roomPk, ROOM_HEADER_SK } = await import('../../src/session/server/keys');
    type Header = { nextTeamNumber?: number; roster: Record<string, { name: string; teamNumber?: number; joinedAt: number }> };
    const headerKey = (code: string) => ({ pk: roomPk(code), sk: ROOM_HEADER_SK });
    const header = async (code: string) =>
      (await dynamo.doc.send(new GetCommand({ TableName: table, Key: headerKey(code), ConsistentRead: true }))).Item as Header;
    const { QueryCommand } = await import('@aws-sdk/lib-dynamodb');
    const { pinPk, PIN_SK } = await import('../../src/session/server/keys');
    const dynamoStore: StoreHooks = {
      async teamId(code, name) {
        return Object.entries((await header(code)).roster).find(([, e]) => e.name === name)![0];
      },
      async leftovers(code, id, pin) {
        const out: string[] = [];
        let start: Record<string, unknown> | undefined;
        do {
          const res = await dynamo.doc.send(new QueryCommand({
            TableName: table, KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': roomPk(code) },
            ConsistentRead: true, ExclusiveStartKey: start,
          }));
          for (const item of res.Items ?? []) {
            if (item.teamId === id || String(item.sk).includes(id)) out.push(String(item.sk));
            if (item.sk === ROOM_HEADER_SK && (item as unknown as Header).roster[id]) out.push('roster entry');
          }
          start = res.LastEvaluatedKey;
        } while (start);
        if (pin && (await dynamo.doc.send(new GetCommand({ TableName: table, Key: { pk: pinPk(pin), sk: PIN_SK }, ConsistentRead: true }))).Item) {
          out.push(`PIN#${pin}`);
        }
        return out;
      },
      async unnumber(code) {
        const ids = Object.keys((await header(code)).roster);
        await dynamo.doc.send(new UpdateCommand({
          TableName: table, Key: headerKey(code),
          UpdateExpression: 'REMOVE nextTeamNumber' + ids.map((_, i) => `, roster.#t${i}.teamNumber`).join(''),
          ExpressionAttributeNames: Object.fromEntries(ids.map((id, i) => [`#t${i}`, id])),
        }));
      },
      async dropTeam(code, name) {
        const id = Object.entries((await header(code)).roster).find(([, e]) => e.name === name)![0];
        await dynamo.doc.send(new UpdateCommand({
          TableName: table, Key: headerKey(code), UpdateExpression: 'REMOVE roster.#t', ExpressionAttributeNames: { '#t': id },
        }));
      },
      async stored(code) {
        const h = await header(code);
        // A map has no order; join order is the roster's joinedAt (views.ts orderedRoster).
        const byJoin = Object.values(h.roster).sort((a, b) => a.joinedAt - b.joinedAt);
        return { next: h.nextTeamNumber, byName: Object.fromEntries(byJoin.map(e => [e.name, e.teamNumber])) };
      },
      async unmarket(code) {
        await dynamo.doc.send(new UpdateCommand({ TableName: table, Key: headerKey(code), UpdateExpression: 'REMOVE market' }));
      },
      async unversion(code) {
        await dynamo.doc.send(new UpdateCommand({ TableName: table, Key: headerKey(code), UpdateExpression: 'REMOVE marketVersion' }));
      },
      async unreset(code) {
        await dynamo.doc.send(new UpdateCommand({ TableName: table, Key: headerKey(code), UpdateExpression: 'REMOVE decisionReset' }));
      },
      async unassess(code) {
        await dynamo.doc.send(new UpdateCommand({ TableName: table, Key: headerKey(code), UpdateExpression: 'REMOVE assessmentRules' }));
      },
      async unscale(code) {
        await dynamo.doc.send(new UpdateCommand({ TableName: table, Key: headerKey(code), UpdateExpression: 'REMOVE marketScale' }));
      },
      async unmodel(code) {
        await dynamo.doc.send(new UpdateCommand({ TableName: table, Key: headerKey(code), UpdateExpression: 'REMOVE marketModel' }));
      },
      async legacyRoom(code, from, to) {
        const id = from ? Object.entries((await header(code)).roster).find(([, e]) => e.name === from)?.[0] : undefined;
        await dynamo.doc.send(new UpdateCommand({
          TableName: table, Key: headerKey(code),
          UpdateExpression: 'REMOVE teamPoolNames' + (id && to ? ' SET roster.#t.#n = :to' : ''),
          ...(id && to ? { ExpressionAttributeNames: { '#t': id, '#n': 'name' }, ExpressionAttributeValues: { ':to': to } } : {}),
        }));
      },
    };
    bad += await reached('DynamoDB, in-process', () =>
      runPass('DynamoDB, in-process', () => new DynamoSessionTransport({ dynamo }), dynamoStore));

    // ⚠ THE HANDLER EXACTLY AS LAMBDA LOADS IT: the module's own exported
    // `handler`, building its transport from the environment on first call — no
    // injected transport, no config object. TABLE_NAME and the SDK's standard
    // AWS_ENDPOINT_URL_DYNAMODB / AWS_REGION / credential variables are the
    // whole configuration, as they are on the function.
    const saved = { ...process.env };
    Object.assign(process.env, {
      TABLE_NAME: table,
      AWS_REGION: client.region,
      AWS_ENDPOINT_URL_DYNAMODB: client.endpoint,
      AWS_ACCESS_KEY_ID: client.credentials.accessKeyId,
      AWS_SECRET_ACCESS_KEY: client.credentials.secretAccessKey,
    });
    delete process.env.AWS_PROFILE;
    delete process.env.AWS_SESSION_TOKEN;
    try {
      const overHttp = async (label: string, handler: ReturnType<typeof makeHandler>) => {
        const server = lambdaShim(handler);
        await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
        const addr = server.address();
        const shimPort = typeof addr === 'object' && addr ? addr.port : 0;
        const failed = await reached(label, () =>
          runPass(label, () => new HttpSessionTransport({ baseUrl: `http://127.0.0.1:${shimPort}` }), dynamoStore));
        await new Promise<void>(r => { server.close(() => r()); });
        return failed;
      };
      bad += await overHttp('HTTP + Lambda handler', handler);

      // ⚠ --built: THE ARTIFACT, NOT THE SOURCE. The same pass against
      // dist-lambda/handler.zip's own index.js, unzipped and require()d as the
      // runtime does. A missing zip FAILS rather than skipping — a pass that
      // quietly does not run is the thing this whole section guards against.
      if (process.argv.includes('--built')) {
        const zipFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../dist-lambda/handler.zip');
        if (!existsSync(zipFile)) {
          console.log('    FAIL  --built: dist-lambda/handler.zip is missing — run npm run build:handler');
          bad += 1;
        } else {
          const dir = mkdtempSync(path.join(tmpdir(), 'ripple-built-'));
          try {
            const entry = path.join(dir, 'index.js');
            writeFileSync(entry, unzipSync(readFileSync(zipFile))['index.js']);
            const built = createRequire(entry)(entry) as { handler: ReturnType<typeof makeHandler> };
            bad += await overHttp('HTTP + built zip', built.handler);
          } finally {
            rmSync(dir, { recursive: true, force: true });
          }
        }
      }
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
    raw.destroy();
    dynamo.doc.destroy();
  } finally {
    try { docker(['rm', '-f', name]); } catch { /* already gone */ }
  }
  return bad;
}

all().catch(e => {
  console.error('session-contract-check threw:', e);
  process.exit(1);
});
