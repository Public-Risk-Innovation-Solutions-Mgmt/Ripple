// ============================================================================
// THE SAVE — WHAT GOES IN IT, HOW BIG IT IS ALLOWED TO BE, AND WHAT HAPPENS
// WHEN IT DOES NOT FIT.
//
// ⚠ THIS EXISTS BECAUSE THE GAME SILENTLY STOPPED SAVING AT YEAR 4. `persistState`
// was a closure inside App.tsx: a bare `JSON.stringify(gameState)` wrapped in a
// bare `catch {}`. Measured, three lines, the reachable worst case:
//
//     year  3   4.95 MiB      year  4   5.76 MiB      year 10  10.24 MiB
//
// and localStorage refuses anything past about 5 MiB. So from YEAR 4 every
// write threw QuotaExceededError, the catch swallowed it, and the player's game
// stopped being recorded with no symptom at all. A reload returned the year-3
// state, which reads as the game having quietly rewound rather than as a
// storage failure.
//
// 65-70% of that payload was per-claim detail that `LineResultSet.claims` says
// of itself is "IN-MEMORY FOR THE CURRENT SESSION ONLY — deliberately NOT
// persisted to localStorage (~800 claims/yr x years would blow the quota)".
// Both halves of that sentence were false. It was persisted, and it did blow the
// quota. Nothing stripped it, because nothing was doing the stripping the
// comment described.
//
// ============================================================================
// THE QUOTA IS MEASURED, NOT ASSUMED, AND THE ACCOUNTING MATTERS.
//
// The WHATWG spec sets no localStorage quota, and the two plausible accountings
// differ by 2x: bytes of content, or UTF-16 code units (which would halve the
// character count an ASCII payload can use). Guessing would have picked the
// budget below out of folklore, so it was measured instead — a real Chromium,
// a real http:// origin, binary search on a single ASCII value:
//
//     largest value accepted   5,242,613 characters   (5 MiB, less key overhead)
//     error at the boundary    QuotaExceededError
//
// So Chromium charges per CHARACTER for ASCII content, and the game's save has
// the whole origin budget to itself — `riskpool_gamestate_v10` is the only key
// the app writes. Other engines may differ and were not reachable to measure;
// that is exactly why the failure below is loud rather than assumed impossible.
//
// ⚠ THE BUDGET IS A GATE THRESHOLD, NOT THE BROWSER'S LIMIT. It exists to fail
// in CI before it fails in a facilitated session. See THE BUDGET, RE-DERIVED
// below for what it is now and why — the old figure was a share of the quota
// chosen when the payload went to storage as raw JSON, and it does not survive
// the change.
//
// ============================================================================
// THE SAVE IS COMPRESSED, AND THE REASON IS THAT EVERY OTHER OPTION COST
// SOMETHING VISIBLE.
//
// The experience modifier's ledger took the raw payload to 4,052,741 characters
// at the reachable worst case — 101% of the old 4,000,000 budget, 77% of the
// measured quota. Every alternative removes something a page renders or a
// mechanic reads. Compression removes nothing.
//
// ⚠ MEASURE THE STORED SIZE, NOT THE STRING LENGTH, BECAUSE THEY ARE NOT THE
// SAME NUMBER AND THE DIFFERENCE IS A FACTOR OF TWO. Chromium encodes a
// localStorage value as one byte per character IF the whole string is ASCII,
// and as UTF-16 — two bytes per character — the moment it is not. A codec whose
// output is dense but non-ASCII therefore charges double for every character it
// saved, and `payload.length` reports a ratio that storage does not honour.
//
// Measured on the worst reachable save (4,052,741 raw characters, all ASCII),
// every row on that same save. ⚠ lz-string IS NOT A DEPENDENCY — it was
// installed to produce these rows and removed again, so this table is the
// record rather than something a reader can re-run without reinstalling it.
//
//   codec                         chars      STORED     ratio   enc ms  dec ms
//   lz-string compress()        385,405     770,810      5.26     1668     265
//   lz-string compressToUTF16   411,099     822,198      4.93     1715     349
//   lz-string compressToBase64  1,027,748  1,027,748     3.94     1696     273
//   deflate(6) + base64         1,097,556  1,097,556     3.69      168      45
//
// The first row is the trap in one line. It looks like a 10.5x win on string
// length (4,052,741 -> 385,405) and is a 5.3x win on bytes, because every one
// of those characters is charged twice. Reporting the apparent figure would
// have overstated the result by exactly 2x — and it would have been a
// measurement, run and recorded, not a guess.
//
// ⚠ AND THE ONE THAT WINS ON SIZE IS NOT THE ONE THAT SHIPS. Every lz-string
// variant beats deflate on stored bytes, including the ASCII one — this is not
// a case of base64 forcing the choice. deflate+base64 is 42% larger than
// lz-string's densest output and TEN TIMES faster to produce, and speed is the
// binding constraint here while size is not:
//
//   - The compressed worst case is 21% of the measured quota either way. There
//     is 4.8x of headroom at 3.69x, so 5.26x buys nothing that is needed.
//   - The write is on a path that fires far more often than once a year (see
//     save-size-check's frequency note). Spending 1.5 extra seconds of blocked
//     main thread per write to reclaim 327KB of a quota that is already 79%
//     empty is a bad trade, and it is a worse one 80 times during a drag.
//   - lz-string's densest variant emits code units across the whole 16-bit
//     range, lone surrogates included — measured, not assumed. localStorage
//     tolerates that in practice; it is still an invalid-UTF-16 string sitting
//     in a player's browser for no benefit this project needs.
//
// ⚠ AND THE OUTPUT IS ASCII BY CONSTRUCTION, WHICH IS WORTH MORE THAN THE
// RATIO IT COSTS. Because base64's alphabet is ASCII, the stored byte count
// EQUALS the string length for every possible save, so the size gate cannot be
// wrong about storage the way it would be if it measured a UTF-16 payload.
// That holds even if a member's name is non-ASCII: the raw JSON would be, the
// stored payload still is not.
//
// ============================================================================
// THE BUDGET, RE-DERIVED — 1,500,000 CHARACTERS.
//
// The old 4,000,000 was 76% of the measured quota, and carrying it forward
// would leave a gate that reads 27% and never fires again. A threshold that
// cannot go red is worse than the red it replaced. So:
//
//   reachable worst case    1,097,556 chars   (10 years x 3 lines, defaults)
//   budget                  1,500,000 chars   1.37x the worst case
//   measured quota          5,242,613 chars   the budget is 29% of it
//
// Two margins, and they answer different questions.
//
//   AGAINST GROWTH: 1.37x, which is a FEATURE that adds a third to the save.
//   That is now the right frame and "one more game-year" is not. The old budget
//   was set a game-year ahead of the player because the save grew with play and
//   the player could out-run it; at 68k compressed characters per game-year the
//   budget is 5.9 further years past 10, and 10 is the most the setup slider
//   offers, so a player can no longer reach it by playing. What can reach it is
//   another ledger — the experience modifier's added 5.9% to the raw payload
//   and is what took this gate red in the first place, so the margin is roughly
//   six more features of that shape.
//
//   ⚠ WHICH MEANS THE GATE'S JOB CHANGED, AND PRETENDING OTHERWISE WOULD BE
//   THE MISTAKE. It used to be a quota alarm. It is now a growth tripwire, and
//   it is set tight enough to be one — 73% of budget at the worst reachable
//   save, against 96% before this commit and 101% after the modifier landed.
//
//   AGAINST THE ACCOUNTING THIS PROJECT COULD NOT MEASURE: the header above
//   says other engines were not reachable and may charge differently. The worst
//   plausible difference is two bytes per character for ASCII as well. At that
//   accounting 1,500,000 characters is 3,000,000 bytes, which is 57% of the
//   measured 5 MiB — still safe, where the old budget under the same pessimism
//   would have been 8,000,000 bytes and over the line.
// ============================================================================

import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';
import { newLossEngineRuns } from '../data/pricingParameters';

/**
 * The storage key. A persisted identifier, not a display string.
 *
 * ⚠ IT STAYS `riskpool_gamestate_v10` ACROSS THE RIPPLE RENAME. Renaming it
 * orphans every existing saved game — a fresh key means `getItem` finds nothing,
 * which is indistinguishable from never having played. A version bump belongs to
 * a real save schema change, not to the app's name.
 *
 * ⚠ AND IT IS A CONSTANT NOW BECAUSE IT WAS FOUR STRING LITERALS. The load, its
 * two removeItem cleanup paths and the write each carried their own copy, with a
 * comment asking the next reader to keep them in step by hand. That is the
 * keyed-lookup defect in its plainest form.
 */
export const SAVE_KEY = 'riskpool_gamestate_v67';

/**
 * ⚠ v58 (pr/named-scenarios): SCENARIO 20 PLAYS A NEW SEED. A game saved on
 * scenario 20 replays its years on the instance its setup names, and "20" now
 * builds a different instance (its old seed is the named scenario Test Seed,
 * "22"), so an old save would replay on the wrong game. Past every key on any
 * branch (v57 is aws's).
 *
 * ⚠ v62 (pr/development-ranges): THE ADVERSE DEVELOPMENT RANGES NARROWED —
 * Low 0–5%, Mid 3–8%, High 7–15% (were 1–5%, 5–15%, 15–20%). A hosted or Test
 * player game replays its years with the λ each level now draws, so a v61 save
 * would reload with different results from the ones it was played on. Past
 * aws's v61 (pr/market-level-rescale, merged above v59); v60, which that
 * branch skipped for this one, was never shipped. v60 and v61 are retired; no
 * branch uses v62.
 *
 * ⚠ v63 (pr/round-paid-in-capital): THE PAID-IN CAPITAL IS ROUND — WC $2.0M,
 * GL $8.0M, Property $8.5M (were $0 / $8.06M / $8.53M). Every game's pre-game
 * starts on it, so every opening surplus moves (WC about +$2.4M) and a v62 save
 * would replay its years from an opening it was not played on. Past every key
 * on any branch (v62 is aws's); v62 is retired.
 */

/**
 * ⚠ v11 SINCE LOSS ENGINE COMMIT 4a — A REAL SCHEMA CHANGE. A team's decision is
 * one reinsurance package per line (LineDecisionSet.reinsuranceOption), not a
 * band-by-band placement, and the tower every past result was ceded through has
 * been re-cut. A v10 save cannot be read faithfully, so it is not migrated: the
 * loader clears it and the player starts a new game. This is the key it held.
 */
// ⚠ v12 SINCE LOSS ENGINE COMMIT 4b — the game runs in worlds
// (GameState.worlds), and its pool state and results are their average. A v11
// save holds one world's figures and no worlds, so it is cleared the same way.
// ⚠ v13 SINCE THE SOLO SHOCK SCHEDULE — a solo game draws its schedule once at
// its start and keeps it on the instance (utils/soloGame). A v12 solo save has
// none and fired its shocks per world, so it cannot continue under the rule and
// is cleared the same way.
// ⚠ v14 SINCE LOSS ADJUSTMENT EXPENSE IS BOOKED (543a61f). A v13 save opened
// with no assets held for the loss expense reserve — its liability appears the
// first year after reload — so its surplus would read short by that reserve,
// and its results carry no LAE fields. Cleared the same way.
// ⚠ v15 SINCE PROMPT B COMMIT 2 — ONE BUMP FOR FOUR CHANGES. A v14 save was
// written before routine large losses were on (every year's large claims and
// the pre-game history pricing reads), before the opening held ten accident
// years at 2x on a pre-game with years behind it, before Property opened on
// its full requirement, and before worlds 2-10 dropped their claim lists from
// the save. Its pre-game, its opening and its book are ones this engine no
// longer builds, so it cannot continue faithfully and is cleared the same way.
// ⚠ v16 SINCE BOOK UNITS COMMIT 1 — FOUR REGIONS. A v15 save's scheduled
// regional events were resolved over three regions, uniformly, and its regional
// uplifts read the roster's three shares; this engine has four regions drawn by
// share. Cleared the same way.
// ⚠ v17 SINCE BOOK UNITS COMMIT 2. A v16 save has no book of units on its pool
// state (PoolState.bookUnits), which the engine reads from the commits that
// follow; it cannot be given one faithfully mid-game, so it is cleared the
// same way.
// ⚠ v18 SINCE DEVELOPMENT SPEED. WC and GL develop 1.5x faster than the
// recorded patterns. A v17 save's cohorts were paid, split and opened on the
// slower patterns, and its pre-game history pricing reads was paid on them, so
// it cannot continue faithfully and is cleared the same way.
// ⚠ v19 SINCE THE FUNDING TABLES (e045ba7): BASELINE_CV drives the year factor
// and the opening is set at $35M per line. v18 was not added to this list when
// that key moved; it is retired here.
// ⚠ v20 SINCE STABLE-SCENARIOS BLOCK A — ONE BUMP FOR THE BLOCK. A v19 save's
// pre-game drew its factors, returns and routine large claims; its WC and GL
// were priced on the old loss cost; its cohorts were paid and split on patterns
// with a tail and trended at 5%; and its accident years were booked without the
// trend up to reporting. Its pre-game, opening and ledger are ones this engine
// no longer builds, so it is cleared the same way.
// ⚠ v21 SINCE STABLE-SCENARIOS BLOCK B — ONE BUMP FOR THE BLOCK. A v20 save's
// decisions name per-claim reinsurance packages, which the aggregate stop does
// not offer (placementFor throws on them); its schedule was drawn at one event
// per three years on the R model's rates; and its cohorts carry no stop.
// Cleared the same way.
// ⚠ v22 SINCE STABLE-SCENARIOS BLOCK C — ONE BUMP FOR THE BLOCK. A v21 save
// holds the whole game, worlds and all, where this one holds the averages, the
// decisions and world 1's claim rows and rebuilds the rest by replay; its game
// was seeded by an eight-character code where a seed is now a scenario, 1 to
// 20; and its pre-game opened on $35M with a 14% cushion. Cleared the same way.
// ⚠ v23 SINCE uw-hybrid — THE TWO UNDERWRITING SLIDERS. A v22 save's decisions
// carry renewalCut and intakeLevel, which nothing reads any more, and its pool
// state has no underwriting ledger (PoolState.bookLedger) — no units held in
// part and no loss history by unit. Its replay would play renewals and new
// business it never chose, so it is cleared the same way. The same landing
// takes Property's catastrophe charge out of required capital while a game's
// shocks are off, which a v22 replay would not reproduce either.
// ⚠ v24 SINCE THE POOL'S HISTORY BEGAN IN 2021. A v23 save's pre-game started
// with bulk accident years older than 2021 on its books, and its ledger carries
// them; this engine has no years before 2021, so its replay would open a
// different pool. The paid-in capital moved with it ($5M -> $12.5M a line),
// so the pre-game's margin solves differently too. Cleared the same way.
// ⚠ v25 SINCE THE 2027 POLICY YEAR. A v24 save's pre-game ran five years and
// priced each year on the year just closed; this engine runs six (2021-2026)
// and prices a year behind (PRICING_DATA_LAG_YEARS), so its replay would open
// a different pool on different rates. Cleared the same way.
// ⚠ v26 SINCE THE INVESTMENT INCOME CREDIT. Every rate, the pre-game's
// included, now takes last year's return off its pure premium, so a v25
// replay would strike different rates and solve a different margin.
// ⚠ v27 SINCE THE ADMIN TREND. Admin is charged and booked at 3% a year from
// 2027, so a v26 replay would charge and book different admin.
// ⚠ v28 SINCE ALAE IS DRAWN BY YEAR. Each accident year books and prices ALAE
// at its drawn ratio, so a v27 replay would book and price different ALAE.
// ⚠ v29 SINCE RESERVE INFLATION AND THE PER-LINE PRICING. Open years inflate
// each year; the credit is gone; profit and contingency, the priced inflation
// years, the scenario targets and the paid-in capital are per line; and actual
// admin runs over the admin priced. A v28 replay would price and book
// differently.
// ⚠ v30 SINCE THE SHOCKS LANDING (wip/shocks). Single-player draws shocks at
// the catalogue's odds; A is one year, T one claim grown by trend and book; the
// T covers replace the aggregate stop; Investment Loss hits each asset class;
// GL's pool limit is gone; and the pure premium is struck from a shock-free
// shadow. A v29 replay would draw, cede and price differently.
// ⚠ v31 SINCE SIMPLE UNDERWRITING (wip/simple-underwriting). A v30 save's
// decisions carry renewalsDeclined and newBusinessRejection, which nothing
// reads; its book was units with risk scores, opened on their summed sizes and
// grown through a unit ledger, where this engine opens every game on the
// opening book and draws on 100 equal members. Its replay would open and
// play a different pool, so it is cleared the same way.
// ⚠ v32 SINCE ADVERSE DEVELOPMENT (wip/adverse-development). Reserve inflation
// is off and unpriced; in hosted and Test player games every open prior year
// develops by a λ drawn at its line's chosen level, and the host's percentages
// are retired; single player has none. A v31 replay would develop, reserve and
// price differently.
// ⚠ v34 SINCE ADMIN IS A SHARE OF PREMIUM (wip/pricing-rework). Admin is 20% of
// premium on every line; profit and contingency, the fixed and per-exposure
// admin and the admin trend are gone, so every rate — the pre-game's included —
// and the prior board's margin solve differently. A v32 replay would price and
// book different admin. ⚠ v33 IS SKIPPED, AND RETIRED: it was the reverted
// development-pricing build's key, live on aws for a while, so a v33 save is
// that build's and must not load here.
// ⚠ v35 SINCE THE FIXED-SEED SCENARIOS (wip/fixed-seed-scenarios). Scenario N
// plays a fixed seed with its pre-game at true cost and the prior board at
// Expected, and nothing fits its opening; the instance's id is the seed's
// text. A v34 save's instance carries the scenario number as its id and a
// pre-game played at a solved margin on scaled losses, so its replay would
// open and play a different pool.
// ⚠ v36 SINCE THE REINSURANCE LAYERS (wip/reinsurance-layers). Eight T covers
// on every line (9, 19, 29 and 39 xs 1; 8, 18, 28 and 38 xs 2) on a tower cut
// at $30M too, each priced every year by the pricing workbook's method on that
// year's claims. A v35 replay would place, cede and price differently.
// ⚠ v37 SINCE RISK CONTROL (wip/risk-control). The Risk Control slider is live:
// charged in the rate, booked as Other Admin Expense, and cutting the year's
// normal losses; the expense ratios carry it. A v36 save's slider was held at
// 0% by the old switch whatever it stored, so its replay could charge and cut
// what that game never did.
// ⚠ v38 SINCE THE AGGREGATE COVER (wip/aggregate-cover). A line can buy an
// aggregate cover on its attritional losses beside the per-claim layer
// (LineDecisionSet.aggregateCover), priced in the rate and recovering at
// booking. A v37 save has no such choice; its replay would be the same game,
// but a v37 build reading a v38 save would drop the cover silently.
// ⚠ v39 SINCE LARGE CLAIMS BY FREQUENCY (wip/large-claims-frequency). Each
// line's large claims are drawn at Low 7.5%, Mid 5.25%, High 2.25% a year in
// every game, shocks on or off, not with the catalogue's events (Nuclear
// Verdict alone keeps its own), and the pricing shadow starts with the first
// of them. A v38 replay would draw, cede and price differently.
// ⚠ v40 SINCE RISK CONTROL MOVED INTO THE DIVISOR (wip/risk-control-divisor).
// The rate is pure premium x CLF / (1 - admin - slider) + reinsurance, where
// v39 multiplied it by (1 + slider): at any slider above 0% a v39 replay would
// charge, book admin and size the cut differently.
// ⚠ v41 SINCE LARGE CLAIMS COME ONLY FROM T-SHOCK EVENTS (wip/large-claims-from-
// events). The separate large-claim draw of v39 is gone: a v40 game drew large
// claims at the pricing odds in every game and recorded each as "Large claim";
// its replay here would draw none of those, and its expectation and capital
// would differ. Cleared the same way.
// ⚠ v42: THE DIVIDEND AND THE ASSESSMENT ARE DOLLARS (wip/dividends-in-dollars).
// LineDecisionSet's dividendPct/assessmentPct became dividendAmount/
// assessmentAmount, so a v41 save's decisions — and every played year's, which a
// reload replays — carry fields the engine no longer reads.
// ⚠ v44: PRICING'S ALAE LOAD IS FIXED (pr/alae-load). Every rate — the
// pre-game's included — loads ALAE at PRICING_ALAE_LOAD, not the window's mean
// drawn ratio, so a v42 replay would strike different rates. ⚠ v43 IS SKIPPED,
// AND RETIRED: it is pr/clf-stretch's key, which merges after this branch and
// moves to v45 when rebased; no two pull requests share a key.
// ⚠ v45: FIFTEEN SCENARIOS' SEEDS RE-PICKED (pr/seed-switch). A v44 save of
// scenario N carries the seed it was built on, but a reader of the scenario
// number — the Year Walkthrough's seed (SCENARIO_SEEDS[instance.scenario]), a
// hosted room rebuilt from it — now resolves it to the new seed, so a v44 save
// of a switched scenario would disagree with itself. ⚠ So pr/clf-stretch,
// promised v45 above, takes v46 when rebased.
// ⚠ v47: MID-GAME EDITS (pr/mid-game-edits). A Test player game now carries its
// settings by year (developmentLevelsByYear), its pinned shock switch (shocksOn)
// and its change history on the setup, and its shock schedule can change for
// later years. ⚠ v46 IS SKIPPED, NOT RETIRED: it is pr/clf-stretch's, promised
// above and not yet merged, so no two pull requests share a key.
// ⚠ v48: MARKET COMPETITION (pr/market-competition). A line's decisions carry
// acceptNonRenewed, and the setup can carry each year's market result
// (marketByYear, hosted rooms only), which moveBook reads. A Single player or
// Test player game has neither and plays as before, but the key moves once with
// the schema. v46 is still pr/clf-stretch's and still skipped.
// ⚠ v49 SINCE THE FUNDING TABLES ARE STRETCHED (pr/clf-stretch, rebased onto
// aws ef009cb, with the market's k set for the stretched tables). Every
// funding level but Expected now reads a stretched factor (CLF_STRETCH_95),
// required capital reads the same table, and a hosted room's market pulls at
// MARKET_K's stretched values: a v48 replay would charge a different rate at
// any funding level but Expected, hold different capital, and move a market
// room's books differently. v46, promised to this branch and never used on
// aws, is retired with v48.
// ⚠ v50: OUTSIDE MEMBERS BY THE WIDE TAPER (pr/market-l1). A hosted market
// room's stored results — which a reload replays — were made by the old cutoff
// and best-first quality; a v48 save would mix the two rules. ⚠ v49 IS
// SKIPPED, NOT RETIRED: it is pr/clf-stretch's (#72), open and not yet merged,
// so no two pull requests share a key. v48 is retired.
// ⚠ v51: pr/clf-stretch (#72) MERGED WITH aws 371472b (#89, the wide taper),
// above aws's v50. Its v49 — the note above, and skipped by #89 — is retired
// with v50: a v50 save holds rates, capital and market results from the
// unstretched tables and aws's k.
// ⚠ v52: THE PRIOR BOARD AT 65% WITH ITS COVERS AND DRAWN GROWTH, NEW PAID-IN
// CAPITAL, PLAY DEFAULTS AT 65% WITH THE COVERS, AND NEW SCENARIO SEEDS
// (pr/pregame-65). A v51 save's pre-game, opening and default decisions were
// made by the old history, capital and seeds; replayed here they would not
// match. v51 is retired.
// ⚠ v53: LEGISLATION CHANGE AND WORKERS COMP LEGISLATION REDESIGNED
// (pr/legislation-step): Legislation Change's GL surge becomes one large GL
// claim, both lose their fading reserve strengthening, and both step their
// line's development up from the event year to the end of the game. A v52 save
// holding either event replays to different losses, and its rates and covers
// were priced on the old map. v52 is retired.
// ⚠ v55: MARKET VERSION (pr/market-new-version). A hosted team's setup can carry
// marketVersion 'new', and a New-version market room's line state carries
// fixedAdminBase (the fixed admin's year-1 base), which every later year's admin
// reads. A Single player or Test player game has neither and plays as before,
// but the key moves once with the schema. v54 is retired.
// ⚠ v56: NEW-VERSION INTAKE AT AVERAGE QUALITY (pr/market-new-intake). A
// New-version market room's members taken in now arrive at 1.00, so its stored
// results — which a reload replays — and every later year's step differ from a
// v55 save's. Single player, Test player and Current rooms play as before. v55
// is retired.
// ⚠ v57: NEW-VERSION INTAKE AT 0.95 (pr/market-new-intake-095). A New-version
// market room's members taken in now arrive at 0.95, not 1.00, so its stored
// results and every later year's step differ from a v56 save's. Single player,
// Test player and Current rooms play as before. v56 is retired.
// ⚠ v59: NEW-VERSION FIXED ADMIN AT 25% (pr/market-fixed-admin-25). A
// New-version market room's admin booked now holds 25% of year-1 admin fixed,
// not 50%, so its results — which a reload replays — differ from a v58 save's.
// Single player, Test player and Current rooms play as before. v58 (aws's,
// pr/named-scenarios, merged above v57) is retired, and v57 with it.
// ⚠ v61: THE NEW VERSION'S LEVELS RESCALED (pr/market-level-rescale). A
// New-version room created from now on is stamped with the rescaled table
// (marketScale 2) and its Medium and High play different values, so its results
// differ from a v59 save's. Single player, Test player and Current rooms play as
// before. v59 is retired. ⚠ v60 IS SKIPPED, NOT RETIRED: it is left for the
// adverse-development ranges branch, in progress and not yet pushed, so no two
// pull requests share a key.
// ⚠ v62: THE ADVERSE DEVELOPMENT RANGES NARROWED (pr/development-ranges; see
// SAVE_KEY). It took v62, past aws's v61, rather than the skipped v60; v60 and
// v61 are retired.
// ⚠ v63: THE PAID-IN CAPITAL IS ROUND (pr/round-paid-in-capital; see
// SAVE_KEY). v62 is retired.
// ⚠ v64: EVERY DECISION RESETS AT THE START OF EACH ROUND, YEAR 1 INCLUDED
// (pr/decision-reset; decisionDefaults resetDecisionSet). A save's current
// decisions used to be the year before's carried forward (and year 1's the prior
// board's 65% with its covers); a v63 save would reopen a round on those, so it
// is retired. Taken past aws's v63 (pr/round-paid-in-capital).
// ⚠ v65 SINCE COVER COSTS TWICE ITS TABLE PRICE
// (wip/cover-price-double; COVER_PRICE_FACTOR). A v64 replay would charge the
// per-occurrence and aggregate covers at the table's price from year 1, and so
// strike every covered team's rate and surplus differently. Cleared the same way.
// ⚠ v66: NEW IS THE ONLY MARKET VERSION FOR NEW ROOMS (pr/market-new-only).
// Room creation now always stores the New version (and its level table), where
// a room created without a choice used to be Current; a hosted team's setup
// therefore carries marketVersion 'new' in every new market room. Single player,
// Test player and rooms created before (Current ones included) play as before.
// Taken past aws's v65 (wip/cover-price-double, #116); v65 is retired.
// ⚠ v67: THE MARKET MODEL (pr/residual-market). A Residual market room's team
// game carries setup.marketModel 'residual' and plays its own exposure and loss
// trends, in play and in its pre-game history; its stored market years carry
// the residual market. A v66 save predates the option. Standard rooms, single
// player and Test player play as before; v66 is retired.
export const RETIRED_SAVE_KEYS: readonly string[] = ['riskpool_gamestate_v10', 'riskpool_gamestate_v11', 'riskpool_gamestate_v12', 'riskpool_gamestate_v13', 'riskpool_gamestate_v14', 'riskpool_gamestate_v15', 'riskpool_gamestate_v16', 'riskpool_gamestate_v17', 'riskpool_gamestate_v18', 'riskpool_gamestate_v19', 'riskpool_gamestate_v20', 'riskpool_gamestate_v21', 'riskpool_gamestate_v22', 'riskpool_gamestate_v23', 'riskpool_gamestate_v24', 'riskpool_gamestate_v25', 'riskpool_gamestate_v26', 'riskpool_gamestate_v27', 'riskpool_gamestate_v28', 'riskpool_gamestate_v29', 'riskpool_gamestate_v30', 'riskpool_gamestate_v31', 'riskpool_gamestate_v32', 'riskpool_gamestate_v33', 'riskpool_gamestate_v34', 'riskpool_gamestate_v35', 'riskpool_gamestate_v36', 'riskpool_gamestate_v37', 'riskpool_gamestate_v38', 'riskpool_gamestate_v39', 'riskpool_gamestate_v40', 'riskpool_gamestate_v41', 'riskpool_gamestate_v42', 'riskpool_gamestate_v43', 'riskpool_gamestate_v44', 'riskpool_gamestate_v45', 'riskpool_gamestate_v46', 'riskpool_gamestate_v47', 'riskpool_gamestate_v48', 'riskpool_gamestate_v49', 'riskpool_gamestate_v50', 'riskpool_gamestate_v51', 'riskpool_gamestate_v52', 'riskpool_gamestate_v53', 'riskpool_gamestate_v54', 'riskpool_gamestate_v55', 'riskpool_gamestate_v56', 'riskpool_gamestate_v57', 'riskpool_gamestate_v58', 'riskpool_gamestate_v59', 'riskpool_gamestate_v60', 'riskpool_gamestate_v61', 'riskpool_gamestate_v62', 'riskpool_gamestate_v63', 'riskpool_gamestate_v64', 'riskpool_gamestate_v65', 'riskpool_gamestate_v66'];

/**
 * Fields dropped on the way out.
 *
 * ⚠ THESE ARE ALL PER-CLAIM FLOW, AND RULING 8 ALREADY SAYS THEY DO NOT BELONG
 * IN STORAGE. `claims` and `occurrences` exist only on LineResultSet;
 * `marketMemberLossResults` is the 200-member marketplace view whose enrolled
 * entries are the same objects as the retained `memberLossResults`, so dropping
 * it loses no enrolled figure. Measured at year 10: 3.51 + 2.53 + 1.08 MiB of a
 * 10.24 MiB save.
 *
 * ⚠ `memberLossResults` IS DELIBERATELY NOT HERE, though it is the next largest
 * item at 1.08 MiB. ResultSpreadsheetPage reads it for whichever result year the
 * player selects, so dropping it would blank a visible page on reloaded games —
 * silent degradation, which is the same defect one layer out. It stays.
 *
 * ⚠ THE REPLACER MATCHES ON KEY NAME AT ANY DEPTH, SO THIS COVERS priorHistory
 * TOO, and that is worth stating because it is invisible from the key list.
 * `priorHistory` is a `ResultSet[]` like `lockedResults`, so the pre-game
 * accident years -2..0 carry their own claim registers — measured at 1.29 MiB of
 * a 1.86 MiB priorHistory, roughly 1,300 claims across three years and three
 * lines. They are stripped on the same terms as the game years. Had they not
 * been, the save would have been keeping the pre-game detail while discarding
 * the game's own, which is backwards, and it would have been inside the figure
 * save-size-check asserts against.
 *
 * ⚠ `pricingTriangle` IS HERE FOR A DIFFERENT REASON FROM THE OTHERS — not size,
 * but DERIVABILITY. It is a pure projection of LinePoolState.reserveDevelopment
 * plus the roster and membership history, every one of which the save already
 * carries, and processYear rebuilds it on the far side of a reload. Persisting
 * it would put a second copy of the ledger in the save, and a second copy is a
 * thing that can disagree with the first. Store the inputs, not the output —
 * Ruling 8, and the same argument claimRegeneration.ts makes for the register.
 *
 * ⚠ `memberPremiumShares` IS HERE ON pricingTriangle's GROUNDS, NOT ON SIZE.
 * It is one row per enrolled member per line-year and would cost roughly a
 * tenth of what memberLossResults does, so size alone would not exclude it.
 * It is excluded because it is a pure function of inputs the save already
 * carries — the roster, the enrolled list, the year and poolPremium — and
 * `allocateMemberPremium` rebuilds it from them exactly. A stored copy is a
 * second copy that can disagree with the first, and the disagreement it would
 * produce is the worst kind: a member's BILL, restored from a stale row after
 * the class rates moved.
 *
 * ⚠ `primaryLoss` IS HERE ON SIZE, WHICH MAKES IT THE ODD ONE OUT. It is the
 * per-claim primary layer on each MemberLossResult, and it is a pure
 * duplicate: processYear copies it straight into memberLossHistory, which IS
 * saved, and nothing reads the result-row copy afterwards. Keeping both cost
 * a measured 213,555 chars across the two — 5.3 points of budget, taking the
 * save from 94% to 99% — against 72,799 for the ledger copy alone. At 99%
 * there is no headroom left for anything, so the duplicate goes and the
 * durable copy stays. THIS IS WHY THE TWO FIELDS HAVE DIFFERENT NAMES: the
 * stripper matches by key name at any depth, so one name could not have kept
 * the ledger entry and dropped the result row.
 *
 * ⚠ `memberSatisfactionMoves` IS HERE ON SIZE AND ON DERIVABILITY, AND IT IS
 * THE ONE ENTRY WHOSE REBUILD IS NOT MERELY DEGRADED BUT IMPOSSIBLE. Six numbers
 * per enrolled member per line-year, so it is the same order as
 * memberPremiumShares and excluded on the same Ruling 8 grounds — except that a
 * caller CANNOT reconstruct it. `satisfactionMoves` is pure and re-runnable, but
 * one of its inputs is the PRE-MOVEMENT rate quote, which nothing persists and
 * nothing else on the result carries; re-derived from the final charged rate it
 * came out with WC's drift three times too large and GL's sign reversed. So the
 * rule for this key is stricter than for the others: it is present for the
 * current session and ABSENT, not stale, after a reload — and there is no
 * allocator to call. Nothing in src/ reads it, which is what makes that
 * acceptable. Anything that starts to must handle its absence and must not
 * re-derive it.
 *
 * ⚠ THE EXPERIENCE MODIFIER ADDED A FOURTH INPUT AND IT IS NOT FULLY
 * RECOVERABLE, SO THE PARAGRAPH ABOVE IS NARROWER THAN IT READS. A share row
 * now carries `experienceMod`, which is a function of memberLossHistory AS IT
 * STOOD BEFORE THAT YEAR. The save keeps the ledger, but only its CURRENT
 * state and only LOSS_HISTORY_CAP_YEARS of it — so the window ending at N-1
 * can be rebuilt for recent years and has been pruned away for old ones.
 * Reconstruction therefore works near the present and degrades with age
 * rather than being exact for every year.
 *
 * That is not a reason to store the rows. A stale bill is still worse than an
 * absent one, and a stored row would need the mod's inputs frozen alongside
 * it to mean anything. It is a reason not to promise an exact rebuild of
 * year 2's bills in year 12.
 *
 * ⚠ SO A CONSUMER THAT WANTS IT FOR A LOCKED YEAR MUST CALL THE ALLOCATOR,
 * and must pass the mods itself if it wants the real bill rather than the
 * class-only split. Reading `result.memberPremiumShares` on a reloaded game
 * returns undefined for every year processed before the reload, and a page
 * that renders it directly would silently blank — the same degradation the
 * note above keeps memberLossResults out of this list to avoid. Nothing
 * renders it today; the day something does, that page calls the allocator, or
 * this entry comes out and the staleness problem comes back with it.
 */
export const SAVE_STRIPPED_KEYS: readonly string[] = [
  'claims', 'occurrences', 'marketMemberLossResults', 'pricingTriangle',
  'memberPremiumShares', 'primaryLoss', 'memberSatisfactionMoves',
  // The value scoreboard. Rebuilt from the year's claims, which are themselves
  // stripped — see memberValue.ts on why no persistent window is bought.
  'memberValueRows', 'poolValue',
];

/**
 * The keys the NEW loss engine keeps, out of the list above.
 *
 * ⚠ ITS REGISTER IS SAVED, NOT REDRAWN. On the new loss engine a line-year's
 * claims are its large losses alone — a handful a year, not hundreds — and the
 * redraw in claimRegeneration runs the OLD per-member generators, which did not
 * draw them. A redraw would also need the game's shock timing, which a result
 * does not carry. So the register stays in the save and claimRegeneration
 * refuses on the new engine rather than fabricating one. result-size-check
 * holds the save inside its budget with these kept.
 */
export const NEW_ENGINE_KEPT_KEYS: readonly string[] = ['claims', 'occurrences'];

/** The keys stripped on the way out, for the engine in force. */
export function saveStrippedKeys(): readonly string[] {
  return newLossEngineRuns()
    ? SAVE_STRIPPED_KEYS.filter(k => !NEW_ENGINE_KEPT_KEYS.includes(k))
    : SAVE_STRIPPED_KEYS;
}

/** Measured against a real Chromium — see the header. Not a spec figure. */
export const MEASURED_QUOTA_CHARS = 5_242_613;

/**
 * The CI threshold, ON THE COMPRESSED PAYLOAD — see THE BUDGET, RE-DERIVED.
 *
 * ⚠ THIS IS NOT THE OLD 4,000,000 SCALED DOWN. It is 1.37x the reachable worst
 * case, chosen so the gate keeps firing on growth rather than reading 27% and
 * going quiet, and it survives the two-bytes-per-character accounting the quota
 * measurement could not rule out.
 */
export const SAVE_BUDGET_CHARS = 1_500_000;

// ============================================================================
// ⚠ THE AVERAGES ONLY (stable-scenarios commit 10). With WORLD_COUNT at 100 the
// worlds cannot be saved — measured, a ten-year three-line game's state is
// 48.5 MB of JSON — and need not be: the game is a pure function of its
// instance and the decisions played, so a reload REBUILDS it by replaying the
// years (utils/saveRestore.ts). The save keeps:
//
//   - the setup and the instance — what the opening is rebuilt from;
//   - every played year's decisions and loan choices (GameState.playedYears);
//   - the averaged rows (lockedResults), each carrying what it kept of its
//     worlds (worldSummary) — what the reload is checked against;
//   - world 1's claim rows, per year and line — the claims download's;
//   - the decisions being edited.
//
// Everything else — the pool state, the worlds, the pre-game history, the
// opening position and roster — comes back from the replay. The world rows'
// stripping rules that stood here (WORLD_ROW_STRIPPED_KEYS,
// OTHER_WORLD_ROW_STRIPPED_KEYS) went with the world rows.
// ============================================================================

/** World 1's claims and occurrences for one played year, by line — see the note above. */
export type World1ClaimRows = Partial<Record<string, { claims?: unknown; occurrences?: unknown }>>;

/** The game as the save keeps it. */
export interface SavedGame {
  setup: unknown;
  instance: unknown;
  currentYearNumber: number;
  isStarted: boolean;
  isComplete: boolean;
  currentDecisions: unknown;
  lockedResults: unknown[];
  playedYears: unknown[];
  world1Claims: World1ClaimRows[];
}

function averagesOnly(env: SaveEnvelope): SaveEnvelope {
  const gs = env.gameState as {
    setup: unknown; instance: unknown; currentYearNumber: number; isStarted: boolean; isComplete: boolean;
    currentDecisions: unknown; lockedResults: unknown[]; playedYears?: unknown[];
    worlds?: Array<{ lockedResults: Array<{ byLine: Record<string, { claims?: unknown; occurrences?: unknown }> }> }>;
  } | null;
  if (!gs) return env;
  const saved: SavedGame = {
    setup: gs.setup,
    instance: gs.instance,
    currentYearNumber: gs.currentYearNumber,
    isStarted: gs.isStarted,
    isComplete: gs.isComplete,
    currentDecisions: gs.currentDecisions,
    lockedResults: gs.lockedResults,
    playedYears: gs.playedYears ?? [],
    world1Claims: (gs.worlds?.[0]?.lockedResults ?? []).map(r => Object.fromEntries(
      Object.entries(r.byLine).map(([l, x]) => [l, { claims: x.claims, occurrences: x.occurrences }]))),
  };
  return { gameState: saved, startingFinancials: null, initialMembers: null, currentDecisions: env.currentDecisions };
}

export interface SaveEnvelope {
  gameState: unknown;
  startingFinancials: unknown;
  initialMembers: unknown;
  currentDecisions: unknown;
}

/**
 * The envelope as it goes to storage, per-claim flow removed.
 *
 * ⚠ PURE, AND SEPARATE FROM THE WRITE, so a gate can measure the payload without
 * a browser. The size gate calls this; the round-trip gate calls this and parses
 * it back. Neither could reach the old closure inside App.tsx, which is why a
 * 2x-over-quota save shipped.
 */
export function serialiseSave(env: SaveEnvelope): string {
  const stripped = saveStrippedKeys();
  // The new engine keeps `claims` and `occurrences` (NEW_ENGINE_KEPT_KEYS), so
  // world 1's claim rows survive the stripper; the averaged rows carry none.
  return JSON.stringify(averagesOnly(env), (key, value) =>
    (stripped.includes(key) ? undefined : value));
}

/**
 * String.fromCharCode.apply's argument count. 8,192 rather than the ~65,000 V8
 * tolerates: the spread is the only part of this codec that can blow a stack,
 * and the chunk loop costs nothing measurable at either size.
 */
const B64_CHUNK = 8192;

/**
 * JSON in, storable ASCII out. DEFLATE, then base64.
 *
 * ⚠ btoa AND atob RATHER THAN A HAND-ROLLED BASE64, AND IT IS NOT A STYLE
 * PREFERENCE. Both are globals in every browser and in Node 16+, so the gates
 * and the app run the same code — and the engine's implementation measured 8x
 * faster than the obvious loop (10.4 ms against 79.2 ms on the worst save),
 * which on a write path this hot is the difference between noticeable and not.
 */
export function encodeSave(json: string): string {
  const deflated = deflateSync(strToU8(json), { level: 6 });
  let binary = '';
  for (let i = 0; i < deflated.length; i += B64_CHUNK) {
    binary += String.fromCharCode.apply(
      null, deflated.subarray(i, i + B64_CHUNK) as unknown as number[],
    );
  }
  return btoa(binary);
}

/**
 * The inverse. THROWS on anything that is not a payload this codec produced.
 *
 * ⚠ THERE IS NO FORMAT DETECTION, NO DUAL PATH AND NO MIGRATION, AND THE
 * THROW IS THE DESIGNED BEHAVIOUR RATHER THAN AN UNHANDLED CASE. A save
 * written before this commit is raw JSON: it opens with `{`, which is not in
 * base64's alphabet, so atob rejects it here and App.tsx's loader clears the
 * key and starts a new game. That is the intended outcome — nobody is mid-game
 * on an uncompressed save that matters, and a dual-path loader would be a
 * permanent second format to keep working for a one-off that has already
 * passed. A save that reaches inflateSync but is not a DEFLATE stream throws
 * there, for the same reason and to the same effect.
 */
export function decodeSave(payload: string): string {
  let bytes: Uint8Array;
  try {
    const binary = atob(payload);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  } catch {
    throw new Error(
      '[save] the stored value is not base64, so it is not a compressed save. '
      + 'Saves written before the save was compressed are discarded by design.',
    );
  }
  return strFromU8(inflateSync(bytes));
}

/**
 * The envelope as it goes to storage: stripped, serialised, compressed.
 *
 * ⚠ THIS IS THE FIGURE THE BUDGET IS ABOUT, and serialiseSave's is not. The
 * size gate measures this one; the round-trip gate goes out and back through
 * this one. Measuring the pre-compression string would be the reportedYear
 * mistake — a value produced and never compared proves nothing about itself.
 */
export function packSave(env: SaveEnvelope): string {
  return encodeSave(serialiseSave(env));
}

/** Storage payload back to the parsed envelope. Throws — see decodeSave. */
export function unpackSave(payload: string): unknown {
  return JSON.parse(decodeSave(payload));
}

/**
 * The minimum of the Storage interface this needs.
 *
 * ⚠ REQUIRED, NOT DEFAULTED TO `localStorage`. A defaulted store is the second
 * form of the keyed-lookup defect WORKING_PRACTICES records: the default would be
 * a legitimate value, so a caller that forgot to pass one would compile, run, and
 * write to the real browser store from inside a test. Callers name their target.
 */
export interface SaveStore {
  setItem(key: string, value: string): void;
  getItem(key: string): string | null;
  removeItem(key: string): void;
}

export type SaveOutcome =
  | { ok: true; chars: number }
  | { ok: false; chars: number; reason: 'quota' | 'unavailable'; detail: string };

/**
 * Write the save, and SAY SO WHEN IT FAILS.
 *
 * ⚠ THE RETURN VALUE IS THE POINT. The old code swallowed every error in a bare
 * `catch {}`, which is why two years of a player's game could evaporate without a
 * symptom. This reports the outcome and leaves the caller to surface it; App.tsx
 * turns a failure into a banner that does not go away.
 *
 * ⚠ IT DOES NOT THROW, AND THAT IS DELIBERATE RATHER THAN TIMID. Throwing here
 * would unmount the React tree mid-turn and destroy the in-memory game as well
 * as the stored one — strictly worse than the defect, and worst of all in the
 * setting this is built for, where a facilitator is running a room of ten people
 * and cannot debug a white screen. The game must keep playing; the player must
 * know it is no longer being written down. So: keep the session alive, return
 * the failure, and let the UI make it impossible to miss.
 */
export function writeSave(env: SaveEnvelope, store: SaveStore): SaveOutcome {
  const payload = packSave(env);
  try {
    store.setItem(SAVE_KEY, payload);
    return { ok: true, chars: payload.length };
  } catch (e) {
    const name = e instanceof Error ? e.name : String(e);
    // QuotaExceededError is the named one; Safari's private mode throws
    // differently, and either way the player's position is the thing at risk.
    const quota = name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED'
      || /quota/i.test(name);
    console.error(
      `[save] FAILED to write ${payload.length.toLocaleString()} characters to `
      + `localStorage['${SAVE_KEY}'] (${name}). The game is still running but is `
      + `NO LONGER BEING SAVED. Budget is ${SAVE_BUDGET_CHARS.toLocaleString()} `
      + `characters; the browser accepted ${MEASURED_QUOTA_CHARS.toLocaleString()} when measured.`,
      e,
    );
    return {
      ok: false,
      chars: payload.length,
      reason: quota ? 'quota' : 'unavailable',
      detail: name,
    };
  }
}
