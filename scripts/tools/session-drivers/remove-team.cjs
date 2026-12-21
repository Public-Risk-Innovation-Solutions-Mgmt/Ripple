// ============================================================================
// THE HOST REMOVES A TEAM BEFORE THE GAME STARTS (pr/remove-team) — a driver.
//
//   npm run build && npx vite preview --port 4173 --strictPort &
//   ADMIN_TOKEN=… node scripts/tools/session-drivers/remove-team.cjs
//
// A hosted room; three teams join the lobby and a viewer follows the second:
//   1. the host's Teams tab offers Remove on every row before the first advance;
//   2. the confirm dialog names the team — "Remove Harbour Mutual? Its players
//      will be signed out." — and, for a team that has locked year 1, says the
//      lock goes with it; Cancel removes nothing;
//   3. the host removes Cedar Valley (locked): it leaves the host's table, the
//      lock count and the lobby's team count, and the change history records
//      "Removed Team 2 | Cedar Valley";
//   4. the removed team's own screen and its viewer's both read "This team was
//      removed by the host", and neither reads the room again (polling stopped);
//   5. the removed player joins again, as a new team, under the freed name: it
//      is Team 4 (numbers are never given twice), and the other teams keep 1 and 3;
//   6. the host advances; the three teams play year 2; Remove is gone from the
//      Teams tab. (The transport's own refusal after the start, EVENT_IN_PROGRESS,
//      is the contract harness's: session-contract-check, REMOVE A TEAM.)
// Screenshots go to $REMOVE_TEAM_SHOTS (a directory) when it is set.
// ============================================================================
const fs = require('fs');
const path = require('path');
const { BASE, launchBrowser, requireServer, lockAndConfirm } = require('./_shared.cjs');

let passed = 0, failed = 0;
const ok = (cond, label, detail = '') => {
  if (cond) passed++; else failed++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
};
const SHOTS = process.env.REMOVE_TEAM_SHOTS || null;
const shot = async (page, name) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  // A page behind other tabs paints late (the tab underline's transition): bring it forward first.
  await page.bringToFront();
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(SHOTS, name), fullPage: false });
};
const ROOM_KEY = 'ripple.session.v1.room.';
// The Teams table is wider than the page's max width and scrolls sideways: for
// the shot, the table's containers drop their max width and scroll so a whole
// row (name to actions) shows, then are put back.
const wholeTableShot = async (page, name) => {
  if (!SHOTS) return;
  await page.evaluate(() => {
    window.__unclip = [];
    for (let el = document.querySelector('[data-testid="teams-table"]'); el && el !== document.body; el = el.parentElement) {
      window.__unclip.push([el, el.getAttribute('style')]);
      el.style.maxWidth = 'none';
      el.style.overflow = 'visible';
    }
  });
  await shot(page, name);
  await page.evaluate(() => {
    for (const [el, style] of window.__unclip) { if (style === null) el.removeAttribute('style'); else el.setAttribute('style', style); }
  });
};

// Every read of the room record by this page — the local transport's loadRoom —
// counted, so "stopped polling" is measured rather than assumed.
const countRoomReads = () => {
  window.__roomReads = 0;
  const get = Storage.prototype.getItem;
  Storage.prototype.getItem = function (k) {
    if (typeof k === 'string' && k.startsWith('ripple.session.v1.room.')) window.__roomReads++;
    return get.call(this, k);
  };
};

(async () => {
  await requireServer();
  const browser = await launchBrowser();
  const ctx = await browser.newContext({ baseURL: BASE, viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(countRoomReads);
  const errors = [];
  const watch = p => p.on('pageerror', e => errors.push(e.message));

  // ---- the host's room --------------------------------------------------
  const host = await ctx.newPage();
  watch(host);
  // Wide enough for the Teams table's action column without scrolling sideways.
  await host.setViewportSize({ width: 1720, height: 900 });
  await host.goto('/host');
  await host.waitForSelector('[data-testid="create-room"]');
  await host.fill('[data-testid="event-name"]', 'Remove Team');
  await host.selectOption('[data-testid="seed"]', '7');
  await host.fill('[data-testid="year-count"]', '3');
  await host.fill('[data-testid="expected-teams"]', '3');
  await host.click('[data-testid="create-room"]');
  await host.waitForSelector('[data-testid="room-code"]');
  const code = (await host.textContent('[data-testid="room-code"]')).trim();

  // ---- three teams join ---------------------------------------------------
  // One browser context, as the other drivers: each team is a tab, and each new
  // team's tab first drops the browser's held credentials (a second person's
  // browser holds none), so its name is a new team, not a rejoin.
  const join = async name => {
    const p = await ctx.newPage();
    watch(p);
    await p.goto(`/join/${code}`);
    await p.waitForSelector('[data-testid="team-picker"]');
    await p.evaluate(c => { for (const k of Object.keys(localStorage)) if (k.includes('held') && k.endsWith(c)) localStorage.removeItem(k); }, code);
    await p.reload();
    await p.waitForSelector('[data-testid="team-picker"]');
    await p.fill('[data-testid="team-name"]', name);
    await p.click('[data-testid="join-team"]');
    await p.waitForSelector('[data-testid="session-strip"]', { timeout: 180000 });
    await p.waitForSelector('[data-testid="header-pool-name"]', { timeout: 120000 });
    return p;
  };
  const harbour = await join('Harbour Mutual');
  const cedar = await join('Cedar Valley');
  const bayside = await join('Bayside Pool');
  ok((await cedar.textContent('[data-testid="header-pool-name"]')).trim() === 'Team 2 | Cedar Valley', 'Cedar Valley joined as Team 2');

  // A viewer follows Cedar Valley.
  const viewer = await ctx.newPage();
  watch(viewer);
  await viewer.goto(`/view/${code}`);
  await viewer.waitForSelector('[data-testid="watch-Cedar Valley"]', { timeout: 30000 });
  await viewer.click('[data-testid="watch-Cedar Valley"]');
  await viewer.waitForSelector('[data-testid="watched-team"]', { timeout: 60000 });

  // Cedar Valley locks year 1.
  await lockAndConfirm(cedar);
  await cedar.waitForSelector('[data-testid="session-strip"][data-lock="locked"]', { timeout: 30000 });

  // ---- 1. Remove on every row, in the lobby --------------------------------
  await host.click('[data-testid="host-tab-teams"]');
  await host.waitForSelector('[data-testid="name-Bayside Pool"]', { timeout: 60000 });
  for (const n of ['Harbour Mutual', 'Cedar Valley', 'Bayside Pool']) {
    ok(await host.locator(`[data-testid="remove-${n}"]`).count() === 1, `the Teams tab offers Remove for ${n} before the first advance`);
  }
  await wholeTableShot(host, '1-teams-tab-lobby.png');

  // ---- 2. the dialog: an unlocked team, then a locked one --------------------
  await host.click('[data-testid="remove-Harbour Mutual"]');
  await host.waitForSelector('[data-testid="remove-modal"]');
  ok((await host.textContent('[data-testid="remove-question"]')).trim() === 'Remove Harbour Mutual? Its players will be signed out.',
    'the dialog names the team and says its players will be signed out', await host.textContent('[data-testid="remove-question"]'));
  ok(await host.locator('[data-testid="remove-locked"]').count() === 0, 'an unlocked team: no lock line');
  await shot(host, '2-dialog-unlocked.png');
  await host.getByRole('button', { name: 'Cancel', exact: true }).click();
  await host.waitForSelector('[data-testid="remove-modal"]', { state: 'detached' });
  ok(await host.locator('[data-testid="name-Harbour Mutual"]').count() === 1, 'Cancel removes nothing');

  await host.click('[data-testid="remove-Cedar Valley"]');
  await host.waitForSelector('[data-testid="remove-modal"]');
  ok(/lock goes with it/.test(await host.textContent('[data-testid="remove-locked"]') ?? ''), 'a locked team: the dialog says the lock goes with it');
  await shot(host, '3-dialog-locked.png');

  // ---- 3. the removal ---------------------------------------------------------
  const before = await host.evaluate(k => JSON.parse(localStorage.getItem(k)), ROOM_KEY + code);
  await host.click('[data-testid="remove-confirm"]');
  await host.waitForSelector('[data-testid="remove-modal"]', { state: 'detached', timeout: 30000 });
  await host.waitForSelector('[data-testid="name-Cedar Valley"]', { state: 'detached', timeout: 30000 });
  const after = await host.evaluate(k => JSON.parse(localStorage.getItem(k)), ROOM_KEY + code);
  ok(before.teams.length === 3 && after.teams.map(t => t.name).join(',') === 'Harbour Mutual,Bayside Pool',
    'the room holds Harbour Mutual and Bayside Pool', after.teams.map(t => t.name).join(','));
  ok(!after.viewers.some(v => v.teamName === 'Cedar Valley'), "Cedar Valley's viewer is gone from the room");
  const lobby = await host.evaluate(c => JSON.parse(localStorage.getItem('ripple.session.v1.lobby'))?.[c]?.teams, code);
  ok(lobby === 2, 'the lobby counts 2 teams', String(lobby));
  await host.click('[data-testid="host-tab-setup"]');
  await host.waitForSelector('[data-testid="edit-history"]');
  ok((await host.textContent('[data-testid="edit-history"]')).includes('Removed Team 2 | Cedar Valley'), 'the change history records the removal');
  // Everything on the room screen but the history line just checked.
  const roomText = await host.evaluate(() => {
    const main = document.querySelector('main').cloneNode(true);
    main.querySelector('[data-testid="edit-history"]')?.remove();
    return main.innerText;
  });
  ok(!roomText.includes('Cedar Valley') && /2 of 3 joined/.test(roomText),
    "the host's room screen lists 2 of 3 teams and no longer names Cedar Valley");

  // ---- 4. the removed team's screen and its viewer's ---------------------------
  for (const [p, who] of [[cedar, 'the removed player'], [viewer, 'its viewer']]) {
    await p.waitForSelector('[data-testid="team-removed"]', { timeout: 60000 });
    ok((await p.textContent('[data-testid="team-removed"] h1')).trim() === 'This team was removed by the host', `${who} reads "This team was removed by the host"`);
  }
  await shot(cedar, '4-removed-player.png');
  await shot(viewer, '5-removed-viewer.png');
  const reads0 = await Promise.all([cedar, viewer].map(p => p.evaluate(() => window.__roomReads)));
  await cedar.waitForTimeout(10000);
  const reads1 = await Promise.all([cedar, viewer].map(p => p.evaluate(() => window.__roomReads)));
  ok(reads1[0] === reads0[0] && reads1[1] === reads0[1], 'neither reads the room again over 10 seconds (polling stopped)',
    `player ${reads0[0]}→${reads1[0]}, viewer ${reads0[1]}→${reads1[1]}`);
  ok(!(await cedar.locator('body').innerText()).match(/error|failed/i), 'the removed player sees no error');

  // ---- 5. joining again as a new team, under the freed name ---------------------
  await cedar.click('[data-testid="removed-rejoin"]');
  await cedar.waitForSelector('[data-testid="team-picker"]', { timeout: 30000 });
  await cedar.fill('[data-testid="team-name"]', 'Cedar Valley');
  ok(await cedar.locator('[data-testid="join-team"]').isEnabled(), 'the freed name may be used again');
  await cedar.click('[data-testid="join-team"]');
  await cedar.waitForSelector('[data-testid="header-pool-name"]', { timeout: 180000 });
  ok((await cedar.textContent('[data-testid="header-pool-name"]')).trim() === 'Team 4 | Cedar Valley',
    'it joins as a new team: Team 4 — numbers are never given twice', await cedar.textContent('[data-testid="header-pool-name"]'));
  ok((await harbour.textContent('[data-testid="header-pool-name"]')).trim() === 'Team 1 | Harbour Mutual'
    && (await bayside.textContent('[data-testid="header-pool-name"]')).trim() === 'Team 3 | Bayside Pool',
    'the other teams keep their numbers');
  ok(await cedar.locator('[data-testid="session-strip"][data-lock="locked"]').count() === 0, 'the new team starts unlocked (the old lock went with the old team)');
  // The new team's own opening position, posted by the tab that rejoined.
  const posted = await cedar.waitForFunction(([k, c]) => {
    const t = JSON.parse(localStorage.getItem(k + c)).teams.find(x => x.name === 'Cedar Valley');
    return t && t.teamNumber === 4 && t.resultsByYear['0'] !== undefined;
  }, [ROOM_KEY, code], { timeout: 60000 }).then(() => true, () => false);
  ok(posted, 'the rejoined team posts its own opening position');

  // ---- 6. the game starts normally; Remove is gone -----------------------------
  await host.click('[data-testid="host-tab-setup"]');
  await host.click('[data-testid="advance"]');
  await host.waitForFunction(() => document.querySelector('[data-testid="current-year"]')?.textContent.trim() === '2', null, { timeout: 30000 });
  for (const [p, n] of [[harbour, 'Harbour Mutual'], [bayside, 'Bayside Pool'], [cedar, 'Cedar Valley']]) {
    await p.waitForFunction(() => document.querySelector('[data-testid="session-strip"]')?.dataset.year === '2', null, { timeout: 60000 });
    ok(true, `${n} moved to year 2`);
  }
  await host.click('[data-testid="host-tab-teams"]');
  await host.waitForSelector('[data-testid="name-Bayside Pool"]', { timeout: 60000 });
  ok(await host.locator('[data-testid^="remove-"]').count() === 0, 'after the first advance the Teams tab offers no Remove');
  // Year 1's market shares count all three teams now in the room.
  const shares1 = await host.waitForFunction(([k, c]) => {
    const s = JSON.parse(localStorage.getItem(k + c)).marketSharesByYear?.['1'];
    return s ? Object.keys(s).sort().join(',') : false;
  }, [ROOM_KEY, code], { timeout: 120000 }).then(h => h.jsonValue(), () => null);
  ok(shares1 === 'Bayside Pool,Cedar Valley,Harbour Mutual', "year 1's market shares count the three teams in the room", String(shares1));
  ok(await host.locator('[data-testid="rename-Bayside Pool"]').count() === 1, 'Rename is still there');
  if (SHOTS) await host.waitForFunction(() => !document.body.innerText.includes('not reported yet'), null, { timeout: 120000 });
  await wholeTableShot(host, '6-teams-tab-after-advance.png');
  ok(errors.length === 0, 'no page errors', errors.join(' | '));
  console.log(`\n${passed} passed, ${failed} failed`);
  await browser.close();
  process.exit(failed === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
