// The Teams tab: three states at once, on three line views.
const { BASE, launchBrowser, requireServer, lockAndConfirm } = require('./_shared.cjs');
const fails = [];
let checks = 0;
function ok(c, w, detail = '') { checks++; if (!c) { fails.push(w); console.log('  FAIL  ' + w + (detail ? `  — ${detail}` : '')); } else console.log('  ok    ' + w); }

async function join(ctx, code, name, line) {
  const p = await ctx.newPage();
  await p.goto(`/join/${code}`);
  await p.waitForSelector('[data-testid="team-picker"]');
  await p.fill('[data-testid="team-name"]', name);
  await p.click('[data-testid="join-team"]');
  await p.waitForSelector('[data-testid="session-strip"]', { timeout: 120000 });
  return p;
}

// Read the Teams table as {team: cells}. The first cell is the team's name
// alone (the "Team number" column went in pr/market-survey-order); cells are the rest.
const readTable = page => page.$$eval('[data-testid="teams-table"] tr', rows =>
  Object.fromEntries(rows.map(r => {
    const cells = [...r.children].map(c => c.textContent.trim());
    return [cells[0], cells.slice(1)];
  })));
// The Teams table's first cell per row — the team's name — in the table's order.
const readNames = page => page.$$eval('[data-testid="teams-table"] tr', rows =>
  rows.map(r => r.children[0]?.textContent.trim()));
// The year selector (pr/market-survey-order): its options and the year shown.
const readYears = page => page.$eval('[data-testid="standings-year"]', sel => ({ value: sel.value, options: [...sel.options].map(o => [o.value, o.textContent.trim()]) }));
const chooseYear = async (page, y) => { await page.selectOption('[data-testid="standings-year"]', String(y)); await page.waitForTimeout(300); };
const surplusOf = (page, team) => page.getAttribute(`[data-testid="surplus-${team}"]`, 'data-value').then(v => (v === null ? null : Number(v))).catch(() => null);
const shareText = (page, team) => page.textContent(`[data-testid="share-${team}"]`).then(t => t.trim()).catch(() => null);
// The combined ratio is headed with the year the table shows — read here after the second advance, 2028
// (wip/newest-year-combined-ratio: the year's own, as on the team's statement and top bar).
// The room is created at the default, Market competition Medium. ⚠ THE MARKET'S TWO HOST-ONLY COLUMNS
// (Exposure moved, Book risk — pr/market-competition) WERE TAKEN OFF THE SCREEN (pr/pool-share-average):
// the host's table is the Market Survey's, with Rename / Hand off after Market share.
const COLUMNS = ['Team', 'Ripple Ranking', 'Premium to surplus', 'Rate', 'Admin expense', 'Combined ratio 2028', 'Net surplus', 'Market share', 'Rename / Hand off'];
// Rename / Hand off (7fc44f9's hand-off; wip/team-chosen-names's rename) is the host's action column, after the figures.
const PCT = /^\d+\.\d%$/;
// The combined ratio's own scale (colorForCombinedRatio): emerald, amber or red —
// never the loss-ratio scale's sky.
const CR_CLASS = /\btext-(emerald|amber|red)-600\b/;
const RATE = /^\$\d+\.\d{2}( \([+−]\d+\.\d%\))?$/;

// THE RIPPLE SCORE PLACEHOLDER (utils/rippleScore): each reported team's rank by
// the pool's net surplus, 1 for the highest, ties sharing a rank, shown as an
// ordinal alone. Read per row: the rank (data-rank), its text, and the exact
// surplus (data-value) — on the Pool view the pool's.
const ORDINAL = n => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] ?? 'th'}`;
const readRanks = page => page.$$eval('[data-testid="teams-table"] tr', rows => rows.map(r => {
  const name = r.children[0]?.textContent.trim();
  const rc = r.querySelector('[data-testid^="ripple-"]'), sc = r.querySelector('[data-testid^="surplus-"]');
  return { name, rank: rc?.getAttribute('data-rank') ? Number(rc.getAttribute('data-rank')) : null, text: rc?.textContent.trim() ?? null,
    surplus: sc?.getAttribute('data-value') ? Number(sc.getAttribute('data-value')) : null };
}));
// The ranks a set of rows should carry: 1 + the number of teams with a strictly higher surplus.
const wantRanks = (rows, rankOf = (s, all) => 1 + all.filter(o => o > s).length) => {
  const all = rows.filter(r => r.surplus !== null).map(r => r.surplus);
  return rows.map(r => (r.surplus === null ? null : rankOf(r.surplus, all)));
};
// Problems with a Pool view's ranks; empty when they follow total surplus.
function rankProblems(rows, want = wantRanks(rows)) {
  const out = [];
  rows.forEach((r, i) => {
    if (r.rank !== want[i]) out.push(`${r.name} rank ${r.rank} vs ${want[i]}`);
    if (r.rank !== null && r.text !== ORDINAL(r.rank)) out.push(`${r.name} reads "${r.text}", not "${ORDINAL(r.rank)}" alone`);
  });
  return out;
}

(async () => {
  await requireServer();
  const browser = await launchBrowser();
  const ctx = await browser.newContext({ baseURL: BASE });
  const host = await ctx.newPage();
  const errs = [];
  host.on('pageerror', e => errs.push(e.message));

  await host.goto('/host');
  await host.waitForSelector('[data-testid="create-room"]');
  // ⚠ THE EVENT NAME IS REQUIRED NOW — a driver that types none gets a
  // dead Create button. It used to default to 'Ripple Game'.
  await host.fill('[data-testid="event-name"]', 'Driver Session');
  await host.selectOption('[data-testid="seed"]', '7');
  await host.fill('[data-testid="year-count"]', '3');
  await host.fill('[data-testid="expected-teams"]', '3');
  // ⚠ THE HOST SETS THE LINES NOW, AND THIS ROOM NEEDS TWO OF THEM. Teams used
  // to pick their own, so this driver had a WC-only team and a GL-only team and
  // checked that each read ABSENT in the other's view. They cannot differ any
  // more, so the ROOM plays WC + GL and every team writes both — which is what
  // the ABSENT assertions below became.
  await host.uncheck('[data-testid="line-Property"]');
  await host.click('[data-testid="create-room"]');
  await host.waitForSelector('[data-testid="room-code"]');
  const code = (await host.textContent('[data-testid="room-code"]')).trim();
  console.log(`\nroom ${code}\n`);

  // Tab exists and is gated before a room... (we already have one, so just check it is there)
  ok(await host.$('[data-testid="host-tab-teams"]') !== null, 'the Teams tab exists on the host screen');

  // Before any year: the table should say so rather than blank.
  await host.click('[data-testid="host-tab-teams"]');
  await host.waitForTimeout(500);
  ok((await host.textContent('[data-testid="teams-empty"]')).includes('No teams'), 'with no teams it says so');

  const wcTeam = await join(ctx, code, 'Harbour Mutual', 'WC');
  const glTeam = await join(ctx, code, 'Cedar Valley', 'GL');
  const slow   = await join(ctx, code, 'Tri-County', 'WC');

  await host.waitForFunction(() => document.querySelectorAll('[data-testid="teams-table"] tr').length === 3, null, { timeout: 30000 });

  // TEAM NUMBERS: the first team to join is Team 1, the next Team 2 — in the
  // Game Setup roster ("Team number" before "Team") and on each team's own
  // screen beside its name. THE TEAMS TABLE SHOWS THE NAME ALONE
  // (pr/market-survey-order): no "Team number" column, no "Team N" cell.
  const JOINED = [['Team 1', 'Harbour Mutual'], ['Team 2', 'Cedar Valley'], ['Team 3', 'Tri-County']];
  const names = await readNames(host);
  const headsNow = await host.$$eval('[data-testid="teams-table"]', ([t]) => [...t.closest('table').querySelectorAll('thead th')].map(h => h.textContent.trim()));
  ok(JSON.stringify([...names].sort()) === JSON.stringify(JOINED.map(j => j[1]).sort()) && headsNow[0] === 'Team' && !headsNow.includes('Team number')
    && !(await host.$$eval('[data-testid="teams-table"] td', tds => tds.some(td => /^Team \d+$/.test(td.textContent.trim())))),
    `Teams: the name alone, no Team number column (${headsNow.slice(0, 2).join(' · ')}; ${names.join(', ')})`);
  await host.click('[data-testid="host-tab-setup"]');
  await host.waitForSelector('[data-testid="team-table"] tr');
  const setupPairs = await host.$$eval('[data-testid="team-table"] tr', rows =>
    rows.map(r => [...r.children].slice(0, 2).map(c => c.textContent.trim())));
  const setupHeads = await host.$$eval('[data-testid="team-table"]', ([t]) => [...t.closest('table').querySelectorAll('thead th')].slice(0, 2).map(h => h.textContent.trim()));
  ok(JSON.stringify(setupPairs) === JSON.stringify(JOINED) && JSON.stringify(setupHeads) === JSON.stringify(['Team number', 'Team']),
    `Game Setup: the roster pairs them the same way (${setupPairs.map(p => p.join(' | ')).join(', ')})`);
  const own = [];
  // A player's strip no longer SHOWS the team's number and name; it carries them as data-team-number / data-team.
  for (const p of [wcTeam, glTeam, slow]) {
    const strip = p.locator('[data-testid="session-strip"]');
    own.push(`Team ${await strip.getAttribute('data-team-number')} | ${await strip.getAttribute('data-team')}`);
  }
  ok(JSON.stringify(own) === JSON.stringify(JOINED.map(([n, name]) => `${n} | ${name}`)),
    `each team's own page carries its number and name, paired as the host's (${own.join(', ')})`);
  await host.click('[data-testid="host-tab-teams"]');
  await host.waitForSelector('[data-testid="teams-table"] tr');
  // ⚠ RESULTS SHOW THROUGH THE YEAR JUST COMPLETED (utils/knownYears): before
  // any advance that is 2026, the opening every team posts when it builds its
  // game — so the table shows it from the start. (It said "No results known
  // yet" while results ran a year behind.)
  await host.waitForFunction(() => document.querySelectorAll('[data-testid^="surplus-"]').length === 3, null, { timeout: 60000 });
  const y0 = await host.textContent('[data-testid="teams-year"]');
  ok(/^Results for 2026$/.test(y0.trim()), `before any advance the opening, 2026, is the latest known year: "${y0.trim()}"`);
  ok(await host.$('[data-testid="surplus-Harbour Mutual"]') !== null && await host.$('[data-testid="pending-Harbour Mutual"]') === null,
    'and every team shows its opening figures, not pending');
  {
    // The opening: every team on the same scenario opens on the same surplus, so all three tie, 1st.
    const r0 = await readRanks(host);
    const p0 = rankProblems(r0);
    ok(p0.length === 0 && r0.length === 3 && r0.every(r => r.rank === 1 && r.text === '1st'),
      `Ripple Ranking at the opening: the three teams tie on surplus and all read "1st" (${r0.map(r => `${r.name} ${r.text}`).join(', ')})`, p0.join('; '));
    // ORDER: all tied 1st, so by name.
    ok(JSON.stringify(r0.map(r => r.name)) === JSON.stringify(['Cedar Valley', 'Harbour Mutual', 'Tri-County']),
      `the opening's rows: all 1st, so by name (${r0.map(r => r.name).join(', ')})`);
  }
  // Recorded for the year selector: the opening's figures as shown now.
  const seen = { 2026: { surplus: await surplusOf(host, 'Harbour Mutual'), share: await shareText(host, 'Harbour Mutual'), tri: await surplusOf(host, 'Tri-County') } };
  ok(seen[2026].surplus !== null && seen[2026].tri === seen[2026].surplus, 'the opening: every team on the same opening surplus (recorded for the year selector)', `${seen[2026].surplus} / ${seen[2026].tri}`);

  // Two teams lock and play; the third is closed so it never computes or posts.
  for (const p of [wcTeam, glTeam]) {
    await lockAndConfirm(p);
    await p.waitForSelector('[data-testid="session-strip"][data-lock="locked"]', { timeout: 30000 });
  }
  await slow.close();

  await host.click('[data-testid="host-tab-setup"]');
  await host.waitForTimeout(300);
  await host.click('[data-testid="advance"]');
  await host.waitForFunction(() => document.querySelector('[data-testid="current-year"]')?.textContent.trim() === '2', null, { timeout: 30000 });
  for (const p of [wcTeam, glTeam]) {
    await p.waitForFunction(() => document.querySelector('[data-testid="session-strip"]')?.dataset.postedYear === '1', null, { timeout: 180000 });
  }

  // The first advance completes 2027, year 1, and it is the latest known year
  // at once: the two teams that played it show it.
  await host.click('[data-testid="host-tab-teams"]');
  await host.waitForFunction(() => document.querySelectorAll('[data-testid^="surplus-"]').length >= 1, null, { timeout: 30000 });
  // ⚠ WAIT FOR THE YEAR, NOT FOR ANY FIGURES. The opening's figures are on the
  // table from the start, so "a surplus is shown" was true before the host's
  // next poll brought year 1 in; this read the heading in between whenever the
  // poll had backed off (it did once the team-number checks above held the host
  // on the Game Setup tab for a moment). The assertion is unchanged; if 2027
  // never arrives, the wait expires and it fails.
  const t1 = Date.now();
  await host.waitForFunction(() => /2027/.test(document.querySelector('[data-testid="teams-year"]')?.textContent || ''), null, { timeout: 30000 }).catch(() => {});
  console.log(`  (year 1 reached the Teams heading ${Date.now() - t1} ms after the figures)`);
  const y1 = await host.textContent('[data-testid="teams-year"]');
  ok(/^Results for 2027$/.test(y1.trim()), `after one advance the year just played, 2027, is the latest known year: "${y1.trim()}"`);
  // ⚠ AND WAIT FOR THE ROW, TOO (pr/remove-events-so-far). The heading and a
  // team's row can land on different host polls: measured on aws 0891229 and on
  // the branch alike, the heading read "Results for 2027" while Harbour Mutual's
  // row still said "2027 not reported yet", and the row filled up to ~1.3 s later
  // (aws failed this read 2 runs of 2 back to back, the branch 0 of 2 — a race in
  // the read, not in the app). The wait is bounded by the poll's back-off ceiling
  // (client/pollSchedule POLL.maxMs, 10 s); a row that never fills still fails.
  await host.waitForSelector('[data-testid="surplus-Harbour Mutual"]', { timeout: 10000 }).catch(() => {});
  ok(await host.$('[data-testid="surplus-Harbour Mutual"]') !== null, 'and the teams that played it show its figures');
  // The year's own share: the 2027 set is stored once both teams that locked have posted; until then the
  // table shows the last complete set with its year beside it ("33.3% (2026)"). Wait for 2027's own.
  await host.waitForFunction(() => !/\(\d{4}\)$/.test(document.querySelector('[data-testid="share-Harbour Mutual"]')?.textContent.trim() ?? '('), null, { timeout: 30000 }).catch(() => {});
  seen[2027] = { surplus: await surplusOf(host, 'Harbour Mutual'), share: await shareText(host, 'Harbour Mutual') };
  ok(!/\(\d{4}\)$/.test(seen[2027].share ?? ''), `2027's own market share is shown once its set is stored (${seen[2027].share})`);

  // A second year: the two live teams lock and post year 2, known at once.
  for (const p of [wcTeam, glTeam]) {
    await lockAndConfirm(p);
    await p.waitForSelector('[data-testid="session-strip"][data-lock="locked"]', { timeout: 30000 });
  }
  await host.click('[data-testid="host-tab-setup"]');
  await host.waitForTimeout(300);
  await host.click('[data-testid="advance"]');
  await host.waitForFunction(() => document.querySelector('[data-testid="current-year"]')?.textContent.trim() === '3', null, { timeout: 30000 });
  for (const p of [wcTeam, glTeam]) {
    await p.waitForFunction(() => document.querySelector('[data-testid="session-strip"]')?.dataset.postedYear === '2', null, { timeout: 180000 });
  }

  await host.click('[data-testid="host-tab-teams"]');
  // ⚠ WAIT FOR THE FIGURES, NOT FOR A CLOCK. A fixed 900ms sleep here was a bet
  // that the host's next poll would have landed by then — true at a flat three
  // seconds, and a coin toss once the poll backs off while the room is quiet.
  // The condition is what the assertion is about, so the condition is what this
  // waits on; the sleep was measuring the poller rather than the table.
  await host.waitForFunction(() => document.querySelectorAll('[data-testid^="surplus-"]').length >= 1,
    null, { timeout: 30000 });
  const yr = await host.textContent('[data-testid="teams-year"]');
  ok(/^Results for 2028$/.test(yr.trim()), `after the second advance one heading line names the latest KNOWN year, the one just played: "${yr.trim()}"`);
  const heads = await host.$$eval('[data-testid="teams-table"]', ([t]) => [...t.closest('table').querySelectorAll('thead th')].map(h => h.textContent.trim()));
  ok(JSON.stringify(heads) === JSON.stringify(COLUMNS), `the columns, in order: ${heads.join(' · ')}`);
  ok(await host.$('[data-testid="teams-shares-year"]') === null, 'and no second heading line');

  const views = await host.$$eval('nav button, [role="tablist"] button', b => b.map(x => x.textContent.trim()));
  console.log('  line-view bar :', views.filter(v => /Pool|Compensation|Liability|Property/.test(v)));

  let poolRanks = null;
  for (const [label, sel] of [['Pool', 'Pool'], ['WC', "Workers' Compensation"], ['GL', 'General Liability']]) {
    await host.getByRole('button', { name: sel, exact: true }).first().click();
    // The view switch is local state, so this only waits for React to paint.
    await host.waitForTimeout(250);
    const t = await readTable(host);
    console.log(`\n  --- ${label} view ---`);
    for (const [name, cells] of Object.entries(t)) console.log(`    ${name.padEnd(18)} ${cells.join(' | ')}`);
    if (label === 'WC') {
      // ⚠ NO TEAM IS ABSENT ANY MORE, AND THAT IS THE ASSERTION. ABSENT meant
      // "this team does not write this line", which was reachable only while
      // teams chose their own. The room's lines are universal, so every team
      // writes every line the room plays — and a team that somehow did not
      // would fail here.
      ok(await host.$('[data-testid="absent-Cedar Valley"]') === null, 'WC view: no team is ABSENT — the room\'s lines are universal');
      ok(await host.$('[data-testid="pending-Tri-County"]') !== null, 'WC view: the team that never reported reads PENDING');
      ok(await host.$('[data-testid="surplus-Harbour Mutual"]') !== null, 'WC view: the reporting team shows figures');
      const pnd = (await host.textContent('[data-testid="pending-Tri-County"]')).trim();
      ok(!/^0|—$/.test(pnd), `pending "${pnd}" is a state, not a number`);
      const rate = (await host.textContent('[data-testid="rate-Harbour Mutual"]')).trim();
      ok(RATE.test(rate) && /\(/.test(rate), `WC view: the rate per $100 with this year's change beside it ("${rate}")`);
      const admin = (await host.textContent('[data-testid="admin-Harbour Mutual"]')).trim();
      ok(PCT.test(admin), `WC view: the year's admin expense as a share of premium ("${admin}")`);
      ok(await host.$('[data-testid^="funding-"]') === null, 'WC view: no Funding column');
      const cells = (await readTable(host))['Harbour Mutual'];
      ok(cells.at(-2) === (await host.textContent('[data-testid="share-Harbour Mutual"]')).trim(), 'WC view: market share is the last of the posted figures, before Hand Off');
      ok(await host.$('[data-testid^="bookrisk-"]') === null && await host.$('[data-testid^="moved-"]') === null, 'WC view: no Exposure moved or Book risk column');
    }
    if (label !== 'Pool') {
      const lr = Object.fromEntries((await readRanks(host)).map(r => [r.name, r.rank]));
      ok(poolRanks !== null && JSON.stringify(lr) === JSON.stringify(poolRanks),
        `${label} view: the Ripple Ranking is the pool's rank, the same on every line view (${JSON.stringify(lr)})`);
    }
    if (label === 'GL') {
      ok(await host.$('[data-testid="absent-Harbour Mutual"]') === null, 'GL view: no team is ABSENT either');
      ok(await host.$('[data-testid="surplus-Cedar Valley"]') !== null, 'GL view: the GL team shows figures');
    }
    if (label === 'Pool') {
      ok(await host.$('[data-testid="surplus-Harbour Mutual"]') !== null, 'Pool view: reporting teams show the aggregate');
      // THE NAME ALONE — a team once read "TWC+GL+Property", its lines run onto its name.
      const name = (await host.textContent('[data-testid="name-Harbour Mutual"]')).trim();
      ok(name === 'Harbour Mutual', `Pool view: the team column is the name alone ("${name}")`);
      const cr = (await host.textContent('[data-testid="cr-Harbour Mutual"]')).trim();
      ok(/^\d+\.\d%$/.test(cr), `Pool view: the year's combined ratio ("${cr}")`);
      // AND IT IS THE TEAM'S OWN: its top bar stands at the same latest known year, labelled with it.
      const teamChip = (await wcTeam.locator('header').innerText()).match(/Combined ratio (\d{4})\s+(\S+)/);
      ok(teamChip?.[1] === '2028' && teamChip?.[2] === cr,
        `Pool view: the host's combined ratio is the team's own top-bar figure, the same year (${cr} vs "Combined ratio ${teamChip?.[1]} ${teamChip?.[2]}")`);
      const pts = (await host.textContent('[data-testid="pts-Harbour Mutual"]')).trim();
      ok(/^\d+\.\d{2}$/.test(pts), `Pool view: premium to surplus ("${pts}")`);
      const rates = await host.$$eval('[data-testid="rate-Harbour Mutual"] span.block', els => els.map(e => e.textContent.trim()));
      ok(rates.length === 2 && rates.every((r, i) => r.startsWith(['WC ', 'GL '][i]) && RATE.test(r.slice(3))),
        `Pool view: the rate shows each line's, the lines' units differing (${rates.join(' · ')})`);
      const admin = (await host.textContent('[data-testid="admin-Harbour Mutual"]')).trim();
      ok(PCT.test(admin) && parseFloat(admin) > 0 && parseFloat(admin) < 50, `Pool view: the year's admin expense as a share of premium ("${admin}")`);
      const crClass = await host.getAttribute('[data-testid="cr-Harbour Mutual"]', 'class');
      ok(CR_CLASS.test(crClass), `Pool view: the combined ratio on the combined-ratio colour scale ("${crClass.match(/text-\w+-\d+/)?.[0]}")`);
      // THE RIPPLE SCORE: the rank by the pool's net surplus, ties shared, the ordinal alone.
      const rr = await readRanks(host);
      poolRanks = Object.fromEntries(rr.map(r => [r.name, r.rank]));
      const pr = rankProblems(rr);
      ok(pr.length === 0, `Pool view: the Ripple Ranking is each team's rank by the pool's net surplus, as an ordinal alone (${rr.map(r => `${r.name} ${r.text}`).join(', ')})`, pr.join('; '));
      const reported = rr.filter(r => r.rank !== null);
      ok(reported.length === 2 && reported[0].surplus === reported[1].surplus && reported.every(r => r.rank === 1),
        `Pool view: the two teams that played the same decisions tie on surplus and share "1st"`, reported.map(r => `${r.name} ${r.surplus}`).join(', '));
      ok(rr.find(r => r.name === 'Tri-County')?.rank === null, 'Pool view: the non-reporter has no rank');
      // CONTROL: ranks that drop the tie (1st and 2nd by order) are refused on the same rows.
      const broken = rr.map(r => ({ ...r }));
      broken.filter(r => r.rank !== null).forEach((r, i) => { r.rank = i + 1; r.text = ORDINAL(i + 1); });
      ok(rankProblems(broken, wantRanks(rr)).length > 0, 'Pool view: control — ranks that split the tie are refused');
      ok(/Ripple Ranking is for now each team.s rank by the pool.s net surplus/.test(await host.textContent('[data-testid="teams-table"] >> xpath=ancestor::div[1]')),
        'Pool view: the note says the Ripple Ranking is for now the rank by net surplus');
      ok(!/Ripple Score/.test(await host.locator('main').innerText()), 'Pool view: "Ripple Score" appears nowhere on the Teams tab (renamed Ripple Ranking)');
      ok(await host.$('[data-testid="pending-Tri-County"]') !== null, 'Pool view: the non-reporter is still pending');
    }
  }

  // ---- pr/market-survey-order: ORDER AND THE YEAR SELECTOR, at 2028 ------------
  // ORDER on every view: Harbour Mutual and Cedar Valley tie 1st (same decisions), so by name;
  // Tri-County, which never reported, has no rank and comes last.
  for (const sel of ['Pool', "Workers' Compensation", 'General Liability']) {
    await host.getByRole('button', { name: sel, exact: true }).first().click();
    await host.waitForTimeout(250);
    const order = await readNames(host);
    ok(JSON.stringify(order) === JSON.stringify(['Cedar Valley', 'Harbour Mutual', 'Tri-County']),
      `${sel} view: rows by Ripple Ranking, the tied 1st by name, the unranked last (${order.join(', ')})`);
  }
  // CONTROL: join order (Harbour, Cedar, Tri) is not the ranking's order.
  ok(JSON.stringify(JOINED.map(j => j[1])) !== JSON.stringify(['Cedar Valley', 'Harbour Mutual', 'Tri-County']), 'control — join order is refused as the ranking order');
  await host.getByRole('button', { name: 'Pool', exact: true }).first().click();
  await host.waitForTimeout(250);
  const ys = await readYears(host);
  ok(JSON.stringify(ys.options) === JSON.stringify([['0', '2026 (opening)'], ['1', '2027'], ['2', '2028']]) && ys.value === '2',
    `the year selector offers 2026 (opening), 2027 and 2028, and shows 2028 (${JSON.stringify(ys)})`);
  seen[2028] = { surplus: await surplusOf(host, 'Harbour Mutual'), share: await shareText(host, 'Harbour Mutual') };
  // Year 0: the opening position — every team, Tri-County too, on its opening figures, all 1st.
  await chooseYear(host, 0);
  const h0 = (await host.textContent('[data-testid="teams-year"]')).trim();
  const r0b = await readRanks(host);
  ok(h0 === 'Results for 2026' && r0b.length === 3 && r0b.every(r => r.rank === 1 && r.surplus === seen[2026].surplus),
    `2026 chosen: the opening position — every team 1st on the opening surplus, Tri-County included (${r0b.map(r => `${r.name} ${r.text} ${r.surplus}`).join(', ')})`, h0);
  ok(await shareText(host, 'Harbour Mutual') === seen[2026].share, `2026 chosen: the opening's market share, as shown then (${seen[2026].share})`, await shareText(host, 'Harbour Mutual'));
  // Year 1: 2027's own figures, as shown then; Tri-County pending.
  await chooseYear(host, 1);
  const h1 = (await host.textContent('[data-testid="teams-year"]')).trim();
  ok(h1 === 'Results for 2027' && await surplusOf(host, 'Harbour Mutual') === seen[2027].surplus && await host.$('[data-testid="pending-Tri-County"]') !== null,
    `2027 chosen: 2027's figures as shown then (surplus ${seen[2027].surplus}), Tri-County pending`, `${h1} ${await surplusOf(host, 'Harbour Mutual')}`);
  ok(await shareText(host, 'Harbour Mutual') === seen[2027].share, `2027 chosen: 2027's market share, as shown then (${seen[2027].share})`, await shareText(host, 'Harbour Mutual'));
  // Each year its own: the three surpluses differ (and the comparison refuses a year set against another).
  ok(new Set([seen[2026].surplus, seen[2027].surplus, seen[2028].surplus]).size === 3,
    `each year its own figures: Harbour Mutual's surplus 2026 / 2027 / 2028 all differ (${seen[2026].surplus} / ${seen[2027].surplus} / ${seen[2028].surplus})`);
  // A line view on an earlier year works as now: WC on 2027.
  await host.getByRole('button', { name: "Workers' Compensation", exact: true }).first().click();
  await host.waitForTimeout(250);
  ok((await host.textContent('[data-testid="teams-year"]')).trim() === 'Results for 2027' && await host.$('[data-testid="surplus-Harbour Mutual"]') !== null,
    'WC view on 2027: the line view keeps the chosen year');
  await host.getByRole('button', { name: 'Pool', exact: true }).first().click();
  await chooseYear(host, 2);
  ok((await host.textContent('[data-testid="teams-year"]')).trim() === 'Results for 2028' && await surplusOf(host, 'Harbour Mutual') === seen[2028].surplus,
    'back on 2028: the latest again');

  console.log('\n  page errors   :', errs.length ? errs : 'none');
  await browser.close();
  console.log(`\nhost-teams: ${checks - fails.length}/${checks} checks passed`);
  if (fails.length) { console.log('FAIL'); process.exit(1); }
  console.log('HOST TEAMS PASS');
})().catch(e => { console.error('THREW:', e); process.exit(1); });
