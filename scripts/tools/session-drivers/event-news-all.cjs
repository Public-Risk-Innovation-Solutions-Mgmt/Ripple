// ============================================================================
// EVERY EVENT IN THE CATALOGUE REACHES THE BANNER — a driver
// (pr/shock-events-display).
//
//   npm run build && npx vite preview --port 4173 --strictPort &
//   node scripts/tools/session-drivers/event-news-all.cjs [--shots DIR]
//
// Test player (the host's setup in solo, no sign-in), scenario 16, three
// lines, one game per event: the event alone in year 2. After the second lock
// the banner reads, exactly, its player name, the board's sentence (WORDING
// below, the same as event-news-coverage-check) and "Your lines affected" on the
// lines it touches (Investment Loss: no lines line — its sentence says what it
// touched) — nothing more. The Decisions page has NO "Events so far" list (removed,
// pr/remove-events-so-far; it once listed the event there, as exactly).
// ⚠ NO REGION, FIGURE OR DURATION on the banner (the engine still places a
// regional event's large claim), and no extra line on older claims or on what
// to expect. Social Inflation's game plays two more years and Nuclear Verdict's
// one more with no banner and no list — a later note would tell players when
// the effect ends. With --shots, each banner is saved as <id>-<name>.png, and
// Social Inflation's Decisions page two years on.
//
// The same twelve, through the engine on three lines and on WC alone, with
// controls: scripts/diagnostics/event-news-coverage-check.ts.
// ============================================================================
const path = require('node:path');
const fs = require('node:fs');
const { BASE, launchBrowser, requireServer, lockAndConfirm } = require('./_shared.cjs');

let passed = 0, failed = 0;
const ok = (cond, label, detail = '') => {
  if (cond) passed++; else failed++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
};
const LINE_NAMES = ["Workers' Compensation", 'General Liability', 'Property'];
const linesIn = text => LINE_NAMES.filter(n => text.includes(n));
const shotsAt = process.argv.indexOf('--shots');
const SHOTS = shotsAt > 0 ? process.argv[shotsAt + 1] : null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

// id -> [player name, lines named on the banner (three lines in play), the board's sentence, word for word]
const EVENTS = {
  '#1': ['Earthquake', LINE_NAMES, 'A major earthquake strikes, damaging buildings and injuring people at work.'],
  '#2': ['Winterstorm', ['Property'], 'A severe winter storm brings heavy rain, snow and flooding.'],
  '#3': ['Wildfire', ['Property'], 'A wildfire spreads, burning buildings and land.'],
  '#4': ['Legislation Change', ['General Liability'], 'A new law widens what injured parties can recover, on both new and existing claims.'],
  '#5': ['Workers Compensation Legislation: Increased Medical Fee Schedule', ["Workers' Compensation"],
    'The state raises the medical fee schedule, so treating injured workers costs more.'],
  '#6': ['Economic Recession', ["Workers' Compensation", 'General Liability'], 'A recession takes hold, and members and their workforces feel the strain.'],
  '#7': ['Nuclear Verdict', ['General Liability'], 'A jury returns an exceptionally large award in a liability lawsuit.'],
  '#8': ['Social Inflation', ['General Liability'], 'Juries and claimants push liability awards and settlements higher.'],
  '#9': ['Pandemic', ["Workers' Compensation", 'General Liability'], 'A pandemic spreads, and illness among workers rises.'],
  '#10': ['Economic Inflation', LINE_NAMES, 'Prices rise quickly, and the cost of settling claims rises with them.'],
  '#11': ['Large Investment Loss', [], "Financial markets fall sharply, and the pool's invested assets lose value."],
  '#12': ['Large Member Withdrawal', LINE_NAMES, 'A large member has left the pool.'],
};
// ⚠ A REGION: the word, or any of the game's four.
const REGION = /\bregion|\b(North|Central|South|East)\b/i;
const noRegion = text => { const m = text.match(REGION); return m ? `"${m[0]}" in: ${text}` : ''; };

// ⚠ A DURATION PHRASE (the coverage check's list): how long an effect lasts or when it ends.
const DURATION = new RegExp([
  'this year alone', 'this year only', 'in this year', 'rest of the game', 'for (the )?(good|ever)', 'permanent',
  '\\b(one|two|three|four|five|six|seven|eight|nine|ten|\\d+) (more )?years?\\b', 'year \\d+ of \\d+',
  'still (growing|in force)', 'each year', 'every year', 'until', 'no longer', '\\bends?\\b', '\\blasts?\\b', 'temporar',
].join('|'), 'i');
const noDuration = text => { const m = text.match(DURATION); return m ? `"${m[0]}" in: ${text}` : ''; };
// The control: the check above must catch each phrase the banners used to carry.
for (const was of ['The effect is felt in this year alone.', 'It also makes older liability claims grow, in this year only.',
  'Older liability claims will keep growing for three years: this year and the next two, a little less each year.',
  'older WC claims will keep costing more for the rest of the game.', 'Older liability claims are still growing: year 2 of 3.']) {
  ok(noDuration(was) !== '', `control: the duration check catches "${was}"`);
}

for (const was of ['Earthquake — Central region. A major earthquake strikes.', 'Its large property claim lands in the North region.']) {
  ok(noRegion(was) !== '', `control: the region check catches "${was}"`);
}

(async () => {
  await requireServer();
  delete process.env.ADMIN_TOKEN;
  const browser = await launchBrowser();
  const errors = [];
  for (const [id, [name, lines, wording]] of Object.entries(EVENTS)) {
    console.log(`${id} ${name}`);
    const page = await (await browser.newContext({ baseURL: BASE, viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 })).newPage();
    page.on('pageerror', e => errors.push(`${id}: ${e.message}`));
    await page.goto('/solo');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.waitForSelector('[data-testid="scenario"]', { timeout: 20000 });
    await page.locator('[data-testid="scenario"]').selectOption('16');
    for (const label of LINE_NAMES) {
      const btn = page.locator('button', { hasText: label }).first();
      if (!(await btn.evaluate(el => el.className.includes('ring-1')))) await btn.click();
    }
    await page.getByRole('button', { name: 'Test player', exact: true }).click();
    await page.waitForSelector('[data-testid="test-player-setup"]', { timeout: 20000 });
    await page.selectOption('[data-testid="shock-id"]', id);
    await page.fill('[data-testid="shock-year"]', '2');
    await page.click('[data-testid="add-shock"]');
    await page.click('[data-testid="start-test-player"]');
    await page.waitForSelector('text=Lock Program Year', { timeout: 60000 });
    const lock = async () => {
      await page.getByRole('button', { name: 'Decisions', exact: true }).first().click();
      const before = (await page.locator('text=/Lock Program Year \\d{4}/').first().innerText()).match(/\d{4}/)[0];
      await lockAndConfirm(page);
      await page.waitForTimeout(2000);
      const decline = page.getByRole('button', { name: /Decline/i }).first();
      if (await decline.count() > 0) { await decline.click(); await page.waitForTimeout(600); }
      const confirm = page.getByRole('button', { name: /Confirm & Continue/ }).first();
      if (await confirm.count() > 0) { await confirm.click(); await page.waitForTimeout(600); }
      await page.waitForSelector(`text=Lock Program Year ${Number(before) + 1}`, { timeout: 120000 });
    };
    await lock();
    ok(await page.locator('[data-testid="event-news"]').count() === 0, 'a quiet first year: no banner');
    await lock();
    const banner = page.locator('[data-testid="event-news"]');
    ok(await banner.count() === 1, 'the banner, after the year it fires');
    const year = await banner.getAttribute('data-year');
    const items = (await page.locator('[data-testid="event-news-item"]').allInnerTexts()).map(t => t.trim().replace(/\s+/g, ' '));
    const it = items.find(t => t.startsWith(name)) ?? '';
    ok(items.length === 1 && it !== '', `it names ${name}`, items.join(' | '));
    const expected = id === '#11' ? `${name}. ${wording}` : `${name}. ${wording} Your lines affected: ${lines.join(', ')}.`;
    ok(it === expected, `exactly its name, the board's sentence${id === '#11' ? ' and no lines line' : ' and the lines affected'}`, it);
    if (id === '#11') ok(!/Affects|Your lines affected/.test(it), 'Investment Loss: no "Affects" or lines line', it);
    const named = linesIn((it.split('Your lines affected:')[1] ?? ''));
    ok(JSON.stringify(named) === JSON.stringify(lines), 'on the lines it touches', named.join(', ') || '(none)');
    ok(!/\$|\d|%/.test(it), 'no figure', '');
    ok(noDuration(it) === '', 'no duration', noDuration(it));
    ok(noRegion(it) === '', 'no region', noRegion(it));
    if (SHOTS) {
      const slug = name.toLowerCase().replace(/[^a-z]+/g, '-').replace(/-+$/, '');
      await banner.screenshot({ path: path.join(SHOTS, `${id.slice(1).padStart(2, '0')}-${slug}.png`) });
    }
    // ⚠ "EVENTS SO FAR" IS REMOVED (pr/remove-events-so-far): these once held that
    // the Decisions page listed the event in its year, exactly as the banner, with
    // no duration or region. Now: no such list on the Decisions page.
    const noList = async () => await page.locator('[data-testid="events-panel"], [data-testid="events-panel-item"]').count() === 0
      && !/Events so far/i.test(await page.locator('body').innerText());
    await page.getByRole('button', { name: 'Decisions', exact: true }).first().click();
    await page.waitForTimeout(400);
    ok(await noList(), 'the Decisions page has no "Events so far" list');
    if (id === '#7' || id === '#8') {
      const extra = id === '#8' ? 2 : 1;
      for (let i = 0; i < extra; i++) await lock();
      await page.getByRole('button', { name: 'Decisions', exact: true }).first().click();
      await page.waitForTimeout(400);
      const after = await page.locator('[data-testid="event-news"]').count();
      ok(await noList(), `${extra} year${extra > 1 ? 's' : ''} on: still no "Events so far" list, so no later note anywhere`);
      if (id === '#8' && SHOTS) await page.screenshot({ path: path.join(SHOTS, '08-social-inflation-two-years-on.png') });
      ok(after === 0, 'and no banner in a year it only continues', '');
    }
    await page.context().close();
  }
  ok(errors.length === 0, 'no page errors', errors[0] ?? '');
  await browser.close();
  console.log(`\nevent-news-all: ${passed}/${passed + failed} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
