// THE TEST THE DEFECT WOULD HAVE FAILED.
// A team varies its decisions across several years, reloads, and the rebuilt
// results must match WHAT WAS POSTED AT THE TIME — not merely be self-consistent.
//
// ⚠ NOTHING HERE NAMES AN EVENT OR A YEAR, AND THAT IS A REPAIR, NOT A
// LOOSENING. This driver used to pin the shock draw: a seed chosen so that
// Randomise returned WILDFIRE in year 2, asserted by name in three places.
// Adding nine events to the catalog changed what a uniform draw returns and all
// three failed — for a legitimate reason, which is the worst kind of red,
// because the next person to meet it is being invited to delete an assertion.
//
// The replacement reads the SCHEDULE BACK FROM THE ROOM and then looks for THAT
// on the screen. It still asserts the two things that matter and it asserts them
// harder: the schedule is NON-EMPTY and took effect before the reload (the drawn
// event is named on its own year's Results), and it is the SAME schedule
// afterwards, entry for entry, read from the record rather than inferred.
// "A schedule exists" would have been the dangerous loosening — it passes on a
// game whose schedule never fired — and that is exactly what is not asserted.
const { BASE, REPO, launchBrowser, requireServer, lockAndConfirm } = require('./_shared.cjs');
const { execFileSync } = require('node:child_process');
const TEAM = 'Harbour Mutual';
const YEARS = 4;
// ⚠ A SEED, NOT A FIXTURE, AND THAT DISTINCTION IS WHY THIS DRIVER BROKE ONCE.
// It used to be chosen so the draw returned a NAMED event in a CONVENIENT year,
// and both halves of that were pinned below: WILDFIRE, and year 2. Adding nine
// events to the catalog changed what a uniform draw returns — WINTER-STORM now —
// and three assertions failed for a reason that was not a defect. Nothing below
// names an event or a year any more; everything is read back from the room.
// ⚠ NOW ONE OF THE SEED MENU'S TWENTY OPTIONS. The field became a dropdown of
// 1-20, so an eight-character string is no longer selectable. Nothing below
// names an event or a year, so which option this is does not matter — the point
// above still holds.
const SEED = '13';

// id -> THE NAME A PLAYER SEES, which is `eventName`, NOT the catalog's `name`.
//
// ⚠ THIS DRIVER HAD TWO STALE PINS, NOT ONE, AND THIS IS THE SECOND. It
// asserted "Major Wildfire" on the PLAYER'S screen. That is WILDFIRE's `name` —
// what the HOST picks from. The player is shown `eventName`, which for WILDFIRE
// is "Wildfire", because a scheduled event is deliberately made to read exactly
// like a drawn one: showing the catalog name would tell a player which events
// were scheduled and which were drawn. So the screen assertion had ALREADY
// become wrong when the two names were split apart, independently of the draw
// changing — it would fail today even if the draw still returned WILDFIRE.
//
// Reading `eventName ?? name` here is the same fallback shockName() applies in
// utils/yearEvents.ts, so the driver follows the app's rule rather than keeping
// a second copy of it. Spawned once; session-drivers already start tsx children
// (two-contexts runs the stub server that way), and the alternative — restating
// 17 names in a test file — is the staleness this commit removes, one layer on.
function catalogNames() {
  const out = execFileSync('npx', ['tsx', '-e',
    "import{drawableShocks}from'./src/session/shockDraw';" +
    "console.log(JSON.stringify(Object.fromEntries(drawableShocks().map(d=>[d.id,d.eventName??d.name]))))",
  ], { cwd: REPO, encoding: 'utf8' });
  return JSON.parse(out.trim().split('\n').pop());
}

// round(0.3 x years), then −1, 0 or +1, never none and at most one a year from
// year 2 — shockDrawRange in session/shockDraw.ts (stable-scenarios commit 5).
// Restated as an expectation rather than imported so that a change to the RULE
// is a visible failure here and not a silently tracked one.
const expectedDrawRange = y => {
  const c = Math.round(0.3 * y), room = Math.max(1, y - 1);
  const clamp = n => Math.min(room, Math.max(1, n));
  return [clamp(c - 1), clamp(c + 1)];
};

const sameSchedule = (a, b) =>
  JSON.stringify((a || []).map(s => [s.shockId, s.yearNumber])) ===
  JSON.stringify((b || []).map(s => [s.shockId, s.yearNumber]));

const fails = [];
let checks = 0;
function ok(c, w) { checks++; if (!c) { fails.push(w); console.log('  FAIL  ' + w); } else console.log('  ok    ' + w); }

async function nudge(page, label, presses) {
  const el = await page.evaluateHandle((lbl) => {
    for (const input of document.querySelectorAll('input[type=range]')) {
      let n = input.parentElement;
      for (let i = 0; i < 5 && n; i++, n = n.parentElement) {
        if (n.textContent && n.textContent.includes(lbl)) return input;
      }
    }
    return null;
  }, label);
  const input = el.asElement();
  if (!input) return null;
  await input.focus();
  // Negative presses step DOWN. See the call site for why the driver steps down.
  for (let i = 0; i < Math.abs(presses); i++) await page.keyboard.press(presses < 0 ? 'ArrowLeft' : 'ArrowRight');
  return input.evaluate(e => e.value);
}

const room = (page, code) => page.evaluate(c =>
  JSON.parse(localStorage.getItem('ripple.session.v1.room.' + c)), code);

// The player's own record of one year's events, as text: THE NEWS BANNER the year
// brings (components/EventNews' EventNewsBanner, "News for <year>"), read right after
// that year's advance, while it is the latest year.
//
// ⚠ REPOINTED FROM "EVENTS SO FAR", WHICH IS REMOVED (pr/remove-events-so-far).
// That list showed every past year's events on the Decisions page; the banner shows
// the year just played. In a hosted game it is the only place a team's screen names
// an event (the Year Walkthrough is hidden there), so the check reads it each year as
// it happens: the drawn event is on the player's own screen, in its own year, and the
// quiet year 1 names none. Read as "<data-year>|<text>", or '' with no banner.
async function bannerText(page) {
  const b = page.locator('[data-testid="event-news"]');
  if (await b.count() === 0) return '';
  return `${await b.getAttribute('data-year')}|${(await b.innerText()).replace(/\s+/g, ' ').trim()}`;
}

(async () => {
  await requireServer();
  const browser = await launchBrowser();
  const ctx = await browser.newContext({ baseURL: BASE });
  const host = await ctx.newPage();
  let player = await ctx.newPage();
  const errs = [];
  for (const p of [host, player]) p.on('pageerror', e => errs.push(e.message));

  const NAMES = catalogNames();
  await host.goto('/host');
  await host.waitForSelector('[data-testid="create-room"]');
  // ⚠ THE EVENT NAME IS REQUIRED NOW — a driver that types none gets a
  // dead Create button. It used to default to 'Ripple Game'.
  await host.fill('[data-testid="event-name"]', 'Driver Session');
  await host.selectOption('[data-testid="seed"]', SEED);
  await host.fill('[data-testid="year-count"]', String(YEARS));
  await host.fill('[data-testid="expected-teams"]', '1');

  // ---- THE HOST RANDOMISES, AND THE ROOM HOLDS WHAT THE HOST SAW -----------
  // The draw is the host client's, once, here. What the room carries has to be
  // exactly the list the host was shown — concrete entries, not a recipe that a
  // client re-runs — or teams could face a schedule nobody saw.
  await host.click('[data-testid="randomise-shocks"]');
  await host.waitForSelector('[data-testid="shock-list"]');
  const shown = await host.$$eval('[data-testid="shock-list"] li', lis => lis.map(li => li.textContent.replace(/\s+/g, ' ').trim()));
  const shownAttrs = await host.$$eval('[data-testid="shock-list"] li',
    lis => lis.map(li => ({ id: li.getAttribute('data-shock-id'), year: li.getAttribute('data-shock-year') })));
  console.log(`  host sees the draw: ${JSON.stringify(shown)}`);
  // ⚠ NON-EMPTY IS THE HALF THAT MATTERS, AND IT IS NOT ENOUGH ON ITS OWN. A
  // driver that only asked "is there a schedule" would pass on a game with no
  // schedule the moment the assertion was written wrongly, so the COUNT is
  // pinned to the rule's range (round(0.3 x years) ± 1) and the YEARS are pinned to the
  // range the drawer promises — never year 1, so every team makes one full round
  // of decisions before anything lands. Neither pins WHICH event.
  // The list reads "#2 Major Earthquake — Year 2" now, so the year is matched
  // case-sensitively on the capitalised label. Still pins the COUNT and the
  // YEAR RANGE and still names no event.
  ok(shown.length >= expectedDrawRange(YEARS)[0] && shown.length <= expectedDrawRange(YEARS)[1]
     && shown.every(t => /Year (\d+)/.test(t) && +t.match(/Year (\d+)/)[1] >= 2 && +t.match(/Year (\d+)/)[1] <= YEARS),
    `Randomise drew a non-empty schedule the host can see — ${shown.length} entry/entries for a ${YEARS}-year game, none in year 1`);
  ok(await host.locator('[data-testid="shock-drawn-note"]').count() === 1, 'the host is told what the schedule was drawn from');

  // ⚠ AN EVENT IN THE LAST YEAR PLAYED (pr/remove-events-so-far). The after-reload
  // check reads the news banner the rebuilt game shows, which is the LAST played
  // year's; a quiet year compares '' with '' and tests nothing. So when the draw
  // leaves the last year played (max(3, drawn years), as PLAY below) quiet, the host
  // adds Nuclear Verdict (#7) there — the setup's own Add, after the draw's checks
  // above. The room-carries check below reads the host's list afresh, so it
  // still holds the room to exactly what the host was shown.
  const lastYear = Math.max(3, ...shownAttrs.map(a => Number(a.year)));
  if (!shownAttrs.some(a => Number(a.year) === lastYear)) {
    await host.selectOption('[data-testid="shock-id"]', '#7');
    await host.fill('[data-testid="shock-year"]', String(lastYear));
    await host.click('[data-testid="add-shock"]');
    await host.waitForFunction(y => [...document.querySelectorAll('[data-testid="shock-list"] li')].some(li => li.getAttribute('data-shock-year') === String(y)), lastYear);
    console.log(`  the draw left year ${lastYear} quiet: the host adds Nuclear Verdict (#7) there`);
  }
  shown.splice(0, shown.length, ...await host.$$eval('[data-testid="shock-list"] li', lis => lis.map(li => li.textContent.replace(/\s+/g, ' ').trim())));
  shownAttrs.splice(0, shownAttrs.length, ...await host.$$eval('[data-testid="shock-list"] li',
    lis => lis.map(li => ({ id: li.getAttribute('data-shock-id'), year: li.getAttribute('data-shock-year') }))));

  await host.click('[data-testid="create-room"]');
  await host.waitForSelector('[data-testid="room-code"]');
  const code = (await host.textContent('[data-testid="room-code"]')).trim();
  console.log(`\nroom ${code}\n`);
  const carried = (await room(host, code)).shocks;
  // The room must carry EXACTLY the list the host was shown — concrete entries,
  // not a recipe a client re-runs. Checked against the host's own rendered list
  // rather than against a literal, so the two surfaces are tied to each other
  // and neither is tied to a particular catalog.
  // ⚠ MATCHED ON THE LIST'S DATA ATTRIBUTES, NOT ITS TEXT. The entry used to
  // read "#2 year 2" and now reads "#2 Major Earthquake — Year 2", and events
  // without a number show the name alone — so the id is no longer always in the
  // visible string. The attributes carry id and year exactly, and will survive
  // the catalog's renumbering, which the text will not.
  ok((carried || []).length > 0
     && carried.length === shown.length
     && carried.every(s => shownAttrs.some(a => a.id === s.shockId && a.year === String(s.yearNumber))),
    `the room record carries exactly what the host was shown, entry for entry (${JSON.stringify(carried)})`);

  // ⚠ PLAY FAR ENOUGH TO REACH THE EVENT. The old driver played three years of a
  // four-year game while the drawer picks from years 2..4, so a draw landing in
  // year 4 could never have appeared on any screen — the seed was quietly doing
  // a SECOND job, pinning a convenient year as well as a convenient event.
  // Measured over eight seeds on a four-year game the draw lands in year 4 twice,
  // so that was not hypothetical, it was unlucky. The number of years played is
  // now read from the schedule.
  const drawnYears = carried.map(s => s.yearNumber);
  const PLAY = Math.max(3, ...drawnYears);
  const eventName = s => NAMES[s.shockId] || s.shockId;
  console.log(`  schedule: ${carried.map(s => `${eventName(s)} (${s.shockId}) in year ${s.yearNumber}`).join('; ')}`);
  console.log(`  playing ${PLAY} years so every drawn year is reached\n`);

  await player.goto(`/join/${code}`);
  await player.waitForSelector('[data-testid="team-picker"]');
  await player.fill('[data-testid="team-name"]', TEAM);
  // ⚠ ALL THREE LINES: the wildfire's property catastrophe lands on Property,
  // and a WC-only book would see only its secondary WC claims.
  await player.click('[data-testid="join-team"]');
  await player.waitForSelector('[data-testid="session-strip"]', { timeout: 120000 });

  const postedAt = {};
  const fcValues = [];
  const bannerAt = {};

  for (let year = 1; year <= PLAY; year++) {
    await player.getByRole('button', { name: /Lock Program Year/ }).first().waitFor({ timeout: 120000 });
    // ⚠ A DIFFERENT SET EVERY YEAR. Without variation the two replay rules give
    // the same answer and the test proves nothing.
    {
      await player.getByRole('button', { name: 'Decisions', exact: true }).click();
      await player.waitForTimeout(400);
      // ⚠ REPOINTED FROM 'Risk Control Investment' TO 'Funding Confidence Level'
      // WHEN THE RISK CONTROL SLIDER WAS RETIRED, AND FOR THIS DRIVER THAT WAS
      // NOT OPTIONAL. The risk control slider was this driver's ONLY source of
      // year-to-year variation, and the note above says why that matters:
      // without variation the two replay rules give the same answer and the test
      // proves nothing. Deleting the nudge would have left the driver green and
      // empty — the exact failure mode the label collision was avoided to
      // prevent — so it is repointed at another real decision rather than
      // dropped.
      //
      // Funding confidence is the stronger choice anyway: it is the pool's only
      // pricing lever, so it moves premium, surplus and loss ratio together,
      // which is what the endingSurplus assertion below actually needs.
      //
      // THE TAB MOVED TOO. The Pool tab now carries NO range input — AllocationBar
      // is not one, and the retired slider was its only SliderInput — so the old
      // 'Pool' click would have searched a tab with nothing to find. The line tab
      // is DETECTED by display name rather than assumed.
      //
      // ⚠ YEAR 1 NOW READS THE SLIDER INSTEAD OF ASSUMING IT. It used to push a
      // literal '0', which was the RETIRED risk-control slider's default and is
      // NOT funding confidence's (0.60). Left alone, the set-size assertion below
      // would have compared a fabricated year-1 value against two real ones and
      // passed on it. Reading with zero presses finds the same input and returns
      // its value without moving it.
      const lineBtn = player.getByRole('button', { name: /Workers' Compensation|General Liability|^Property$/ }).first();
      if (await lineBtn.count() > 0) { await lineBtn.click(); await player.waitForTimeout(350); }
      // ⚠ STEPPED DOWN, NOT UP, SINCE THE FUNDING TABLES COMMIT. The slider opens
      // at "Expected", which now sits at the line's own crossing — 78-84% on WC
      // and Property — so three steps UP reached the 95% cap in year 2 and year
      // 3 repeated it, and the set-size assertion below failed on the driver,
      // not the replay. Three steps down from there stays inside the range.
      //
      // ⚠ AND STEPPED UP AGAIN, TWO AT A TIME, SINCE THE FUNDING TABLES WIRING.
      // Expected now sits at about 51% and the stops are 30-90% in tens, so
      // three steps down reached the 30% floor in year 2 and year 3 repeated
      // it. Two steps up from Expected is 70%, and two more is 90%: three
      // different levels, inside the range.
      const v = await nudge(player, 'Funding Confidence Level', year > 1 ? 2 : 0);
      fcValues.push(v);
    }
    await lockAndConfirm(player);
    await player.waitForSelector('[data-testid="session-strip"][data-lock="locked"]', { timeout: 30000 });

    await host.click('[data-testid="advance"]');
    await host.waitForFunction(y => document.querySelector('[data-testid="current-year"]')?.textContent.trim() === String(y), year + 1, { timeout: 30000 });
    // ⚠ WAIT ON THE RECORD, NOT ON THE STRIP. The strip reads processedYear,
    // which is set when the result is PRODUCED — before the submit that carries
    // it has landed. Reading the room then captures the PREVIOUS year's summary
    // and silently compares the wrong two things.
    await host.waitForFunction(([c, y]) => {
      const r = JSON.parse(localStorage.getItem('ripple.session.v1.room.' + c) || 'null');
      return !!r && !!(r.teams[0]?.resultsByYear || {})[String(y)];
    }, [code, year], { timeout: 240000 });

    const rec = await room(host, code);
    postedAt[year] = JSON.parse(JSON.stringify(rec.teams[0].resultsByYear[String(year)]));
    await player.waitForTimeout(800);
    bannerAt[year] = await bannerText(player);
    console.log(`  year ${year}: fundingConfidence=${fcValues[year - 1]}  postedYear=${postedAt[year].yearNumber}  surplus=${postedAt[year].pool.endingSurplus.toFixed(2)}  lossRatio=${postedAt[year].pool.actualLossRatioPricingBasis.toFixed(4)}`);
  }

  ok(new Set(fcValues).size === PLAY, `the ${PLAY} years used ${PLAY} DIFFERENT decision sets (${fcValues.join(', ')})`);
  ok(postedAt[1].pool.endingSurplus !== postedAt[PLAY].pool.endingSurplus, 'and those choices moved the numbers');

  const histBefore = (await room(host, code)).teams[0].decisionsByYear;
  const wantHist = Array.from({ length: PLAY }, (_, i) => String(i + 1)).join(',');
  ok(Object.keys(histBefore || {}).map(Number).sort((a, b) => a - b).join(',') === wantHist, `the room holds a decision history (${Object.keys(histBefore || {}).join(',')})`);

  // ---- THE SCHEDULE TOOK EFFECT AT ALL, BEFORE ANY RELOAD -----------------
  // ⚠ THIS IS THE HALF THE OLD DRIVER DID NOT HAVE, AND IT IS WHAT MAKES THE
  // LOOSENING SAFE. Reading the room for "a schedule exists" would pass on a
  // game where the schedule was carried and never fired. Naming the drawn event
  // in its own year's events BEFORE the reload proves it reached the engine;
  // the same read AFTER proves the rebuild kept it. Neither read knows which
  // event it is looking for until the room tells it.
  const namedBefore = [];
  for (const s of carried) {
    const txt = bannerAt[s.yearNumber] || '';
    const want = `${2026 + s.yearNumber}|`;
    const named = txt.startsWith(want) && txt.includes(eventName(s));
    console.log(`  year ${s.yearNumber} before the reload: the banner names ${JSON.stringify(eventName(s))} = ${named} — read ${JSON.stringify(txt.slice(0, 160))}`);
    namedBefore.push(named);
  }
  ok(namedBefore.length > 0 && namedBefore.every(Boolean),
    `BEFORE THE RELOAD each drawn event is named in its own year's news banner (${carried.map(s => `${eventName(s)} y${s.yearNumber}`).join('; ')})`);

  // ⚠ READ ON THE POOL VIEW, BOTH TIMES. The header's surplus is the view's
  // (resultsStatement.topSurplus) since it was read off the statement, and the
  // view on screen is not kept across a reload — the player left the WC tab
  // open above and comes back on the pool. Reading both on one view compares
  // the replay, not the tab.
  const poolSurplus = async () => {
    await player.getByRole('button', { name: 'Decisions', exact: true }).click();
    const pool = player.getByRole('button', { name: 'Pool', exact: true }).first();
    if (await pool.count() > 0) { await pool.click(); await player.waitForTimeout(350); }
    return (await player.locator('header').innerText()).match(/Surplus\s*\n?\s*(\S+)/)?.[1];
  };
  const playerSurplusBefore = await poolSurplus();

  // ---- RELOAD: rebuild from the seed and replay ---------------------------
  await player.reload();
  await player.waitForSelector('[data-testid="session-strip"]', { timeout: 180000 });
  // Same discipline after the reload: wait for the re-post to be IN the record.
  // ⚠ PLAY IS PASSED IN, NOT CLOSED OVER. This callback is serialised and run in
  // the PAGE, where a node-side const does not exist; the year used to be a
  // literal '3' so the distinction never came up.
  await host.waitForFunction(([c, p]) => {
    const r = JSON.parse(localStorage.getItem('ripple.session.v1.room.' + c) || 'null');
    return !!r && !!(r.teams[0]?.resultsByYear || {})[String(p)];
  }, [code, PLAY], { timeout: 300000 });
  await player.waitForTimeout(1200);

  const rebuilt = (await room(host, code)).teams[0].resultsByYear[String(PLAY)];
  console.log(`\n  posted at the time : surplus=${postedAt[PLAY].pool.endingSurplus.toFixed(2)} lossRatio=${postedAt[PLAY].pool.actualLossRatioPricingBasis.toFixed(4)}`);
  console.log(`  after the reload   : surplus=${rebuilt.pool.endingSurplus.toFixed(2)} lossRatio=${rebuilt.pool.actualLossRatioPricingBasis.toFixed(4)}`);

  ok(rebuilt.pool.endingSurplus === postedAt[PLAY].pool.endingSurplus, 'REBUILT SURPLUS === WHAT WAS POSTED AT THE TIME');
  const roomAfter = await room(host, code);
  ok(carried.every(s => JSON.stringify(roomAfter.teams[0].resultsByYear[String(s.yearNumber)]) === JSON.stringify(postedAt[s.yearNumber])),
    `the drawn year${carried.length > 1 ? 's' : ''} (${drawnYears.join(', ')}) rebuilt field for field as posted`);

  // ---- THE SCHEDULE ITSELF SURVIVED, ENTRY FOR ENTRY ----------------------
  // ⚠ THE OLD DRIVER NEVER CHECKED THIS. It compared RESULTS across the reload
  // and inferred the schedule from them, which it could do only because it knew
  // the answer in advance. Reading the record directly is both stronger and the
  // thing that no longer needs a fixture: a rebuild that re-drew the schedule
  // instead of reading the room would change it here even when the drawn event
  // happened to be the same.
  ok((roomAfter.shocks || []).length > 0 && sameSchedule(roomAfter.shocks, carried),
    `AFTER THE RELOAD the room still carries the SAME schedule, entry for entry (${JSON.stringify(roomAfter.shocks)})`);

  // ---- AND THE PLAYER'S OWN SCREEN AGREES ---------------------------------
  // The identities above would ALSO hold if both the first play and the rebuild
  // had dropped the schedule; the banners read BEFORE the reload separate the two
  // (each drawn event named in its own year, as the year was played), and the
  // drawn years' results, rebuilt field for field, are those years. After the
  // reload the banner the rebuilt game shows — the latest year's news — is the one
  // shown before it — and that year has an event (see AN EVENT IN THE LAST YEAR
  // PLAYED above), so the banner compared is never the empty one.
  const bannerAfter = await bannerText(player);
  const lastEvents = carried.filter(s => s.yearNumber === PLAY);
  ok(lastEvents.length > 0 && bannerAt[PLAY].startsWith(`${2026 + PLAY}|`) && lastEvents.every(s => bannerAt[PLAY].includes(eventName(s))) && bannerAfter === bannerAt[PLAY],
    `AFTER THE RELOAD the rebuilt game shows the same news banner for ${2026 + PLAY}, naming ${lastEvents.map(eventName).join(', ') || '(no event!)'}, as before it (${JSON.stringify((bannerAfter || '(none)').slice(0, 80))})`);

  // Year 1 is never drawn (shockDraw excludes it so every team makes one full
  // round of decisions first), so it is a negative control the drawer guarantees
  // rather than one this driver had to arrange.
  const y1Text = bannerAt[1] || '';
  ok(carried.every(s => !y1Text.includes(eventName(s))), "and year 1's news names none of them — each event fired in its own year only");
  ok(rebuilt.pool.actualLossRatioPricingBasis === postedAt[PLAY].pool.actualLossRatioPricingBasis, 'rebuilt loss ratio matches too');
  ok(JSON.stringify(rebuilt) === JSON.stringify(postedAt[PLAY]), `the whole year-${PLAY} summary is identical, field for field`);

  // ---- two paths to one number -------------------------------------------
  const playerSurplusAfter = await poolSurplus();
  ok(playerSurplusAfter === playerSurplusBefore, `the player's own screen is unchanged by the reload (${playerSurplusBefore} -> ${playerSurplusAfter})`);

  await host.click('[data-testid="host-tab-teams"]');
  await host.waitForTimeout(900);
  const hostCell = (await host.textContent(`[data-testid="surplus-${TEAM}"]`)).trim();
  console.log(`\n  player header cell : ${playerSurplusAfter}`);
  console.log(`  host Teams cell    : ${hostCell}`);
  ok(hostCell === playerSurplusAfter, 'HOST AND PLAYER AGREE EXACTLY — two paths, one number');

  console.log('\n  page errors        :', errs.length ? errs : 'none');
  await browser.close();
  console.log(`\nreplay-fidelity: ${checks - fails.length}/${checks} checks passed`);
  if (fails.length) { console.log('FAIL'); process.exit(1); }
  console.log('REPLAY FIDELITY PASS');
})().catch(e => { console.error('THREW:', e); process.exit(1); });
