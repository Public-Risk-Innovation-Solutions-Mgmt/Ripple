// ============================================================================
// A RESIDUAL MARKET ROOM, PLAYED IN A BROWSER (pr/residual-market). Over the
// stub server.
//
//   node scripts/tools/session-drivers/residual-market.cjs
//   SCREENSHOTS=1 ... also writes docs/screenshots/residual-market/*.png
//
// Room setup offers no Market model at any level (pr/hide-market-explanation:
// MARKET_MODEL_OFFERED is false). A Residual market room, Medium, WC and GL,
// three teams (one priced far above the others), is created with the model set
// directly through the API and played two years: the room says Residual market
// on Game Setup and in the change history, the Teams tab says so above the
// table and shows every team, and the teams' own pages run without errors. The
// stored market steps carry the model and the residual market, and the far
// dearer team loses members through the second exit. A room created on setup
// is Standard, names no model, and its Teams tab has no model note. (The arithmetic is
// scripts/diagnostics/residual-market-check.ts.)
// ============================================================================
const { BASE, REPO, launchBrowser, requireServer, lockAndConfirm } = require('./_shared.cjs');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const SHOTS = process.env.SCREENSHOTS ? path.join(REPO, 'docs', 'screenshots', 'residual-market') : null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const fails = [];
let checks = 0;
function ok(c, w, detail = '') { checks++; if (!c) { fails.push(w); console.log('  FAIL  ' + w + (detail ? ` — ${detail}` : '')); } else console.log('  ok    ' + w); }

let stubPid = 0;
function killStubTree(pid) { if (!pid) return; try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } }
const freePort = () => new Promise(r => { const p = net.createServer(); p.listen(0, '127.0.0.1', () => { const { port } = p.address(); p.close(() => r(port)); }); });
function startStub(port) {
  return new Promise((resolve, reject) => {
    const child = spawn('npx', ['tsx', 'scripts/tools/session-stub-server.ts', '--port', String(port)], { cwd: REPO, detached: true });
    const bail = setTimeout(() => reject(new Error('stub did not start')), 60000);
    child.stdout.on('data', d => { if (String(d).includes('listening')) { clearTimeout(bail); resolve(child); } });
    child.stderr.on('data', d => process.stdout.write('  [stub:err] ' + d));
  });
}

const WC = "Workers' Compensation";
const GL = 'General Liability';
// [name, funding steps above 30% (null = Expected), New Members steps]
const TEAMS = [['Alder', 6, 6], ['Birch', null, 5], ['Elm', 13, 2]];

async function shot(locator, name) {
  if (!SHOTS) return;
  const file = path.join(SHOTS, name);
  await locator.screenshot({ path: file });
  console.log('  shot  ' + path.relative(REPO, file));
}
const sliderBox = (page, label) => page.locator('div.flex.flex-col.gap-2', { has: page.locator('span', { hasText: label }) }).first();
async function setSlider(page, label, steps) {
  const input = sliderBox(page, label).locator('input[type=range]');
  await input.focus();
  await page.keyboard.press('Home');
  for (let i = 0; i < steps; i++) await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(200);
}
const posted = (page, y) => page.waitForFunction(n => document.querySelector('[data-testid="session-strip"]')?.dataset.postedYear === String(n), y, { timeout: 240000 });

async function openCreate(host, API, name) {
  await host.goto(`/host?api=${encodeURIComponent(API)}`);
  await host.waitForSelector('[data-testid="create-room"]', { timeout: 30000 });
  await host.fill('[data-testid="event-name"]', name);
  await host.selectOption('[data-testid="seed"]', '7');
  await host.fill('[data-testid="year-count"]', '3');
  await host.fill('[data-testid="expected-teams"]', String(TEAMS.length));
  await host.uncheck('[data-testid="line-Property"]');
}
async function create(host) {
  await host.click('[data-testid="create-room"]');
  await host.waitForSelector('[data-testid="room-code"]', { timeout: 30000 });
  return (await host.textContent('[data-testid="room-code"]')).trim();
}
async function join(ctx, API, code, name) {
  const p = await ctx.newPage();
  await p.goto(`/join/${code}?api=${encodeURIComponent(API)}`);
  await p.waitForSelector('[data-testid="team-picker"]', { timeout: 30000 });
  await p.fill('[data-testid="team-name"]', name);
  await p.click('[data-testid="join-team"]');
  await p.waitForSelector('[data-testid="session-strip"]', { timeout: 240000 });
  return p;
}
async function hostTab(host, id) {
  await host.click(`[data-testid="host-tab-${id}"]`);
  await host.waitForTimeout(400);
}
async function storedYears(API, code, hostToken) {
  const r = await fetch(`${API}/read`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, token: hostToken }) });
  const body = await r.json();
  return body?.room?.marketByYear ?? {};
}

(async () => {
  await requireServer();
  const port = await freePort();
  const API = `http://localhost:${port}`;
  const stub = await startStub(port);
  stubPid = stub.pid;
  const browser = await launchBrowser();
  const opts = { baseURL: BASE, viewport: { width: 1440, height: 1300 }, deviceScaleFactor: SHOTS ? 2 : 1, acceptDownloads: true };
  const ctx = await browser.newContext(opts);
  const errs = [];
  ctx.on('page', p => p.on('pageerror', e => errs.push(e.message)));

  // ---- setup: no Market model to choose (pr/hide-market-explanation; MARKET_MODEL_OFFERED is false) -------------
  const host = await ctx.newPage();
  await openCreate(host, API, 'Residual Market Driver');
  const shown = [];
  for (const lv of ['off', 'low', 'medium', 'high']) {
    await host.selectOption('[data-testid="market-level"]', lv);
    shown.push(await host.locator('[data-testid="market-model"]').count());
  }
  ok(shown.every(n => n === 0) && !/Market model/.test(await host.textContent('body')),
    'room setup offers no Market model at any level (Off, Low, Medium, High)', shown.join(','));

  // ---- the Residual market room, created with the model set directly -------------------------------------
  // The selector is not offered, so the room is created through the API with marketModel 'residual' (what the
  // server still accepts), and the host's token is handed to the browser the way the setup screen keeps it
  // (session/client/identity HELD_PREFIX) before the host opens the room.
  const hostToken = Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
  const made = await (await fetch(`${API}/createRoom`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ hostToken, seed: '7', yearCount: 3, startingYear: 2027, eventName: 'Residual Market Driver',
      expectedTeams: TEAMS.length, lines: ['WC', 'GL'], developmentLevels: { WC: 'Low', GL: 'Low' }, shocks: [],
      market: 'medium', marketModel: 'residual' }) })).json();
  const code = made.code;
  ok(made.room?.marketModel === 'residual', 'a room created with the model set directly is a Residual market room', JSON.stringify(made.room?.marketModel));
  await host.evaluate(([c, t]) => localStorage.setItem('ripple.session.v1.held.' + c, JSON.stringify({ teams: [], hostToken: t })), [code, hostToken]);
  await host.goto(`/host/${code}?api=${encodeURIComponent(API)}`);
  await host.waitForSelector('[data-testid="room-code"]', { timeout: 30000 });
  console.log(`\n  Residual market room ${code}\n`);

  // ---- play two years ------------------------------------------------------------------
  const pages = {};
  for (const [name] of TEAMS) pages[name] = await join(ctx, API, code, name);
  // Every decision resets at the start of each round, so each team sets its own every year.
  const decide = async () => {
    for (const [name, funding, nm] of TEAMS) {
      const p = pages[name];
      await p.getByRole('button', { name: 'Decisions', exact: true }).first().click();
      for (const line of [WC, GL]) {
        await p.getByRole('button', { name: line, exact: true }).first().click();
        await p.waitForTimeout(300);
        if (funding !== null) await setSlider(p, /^Funding Confidence Level$/, funding);
        await setSlider(p, /^New Members$/, nm);
      }
    }
  };
  for (const year of [1, 2]) {
    await decide();
    for (const [name] of TEAMS) {
      await lockAndConfirm(pages[name]);
      await pages[name].waitForSelector('[data-testid="session-strip"][data-lock="locked"]', { timeout: 60000 });
    }
    await hostTab(host, 'setup');
    await host.waitForSelector('[data-testid="locked-Elm"]', { timeout: 30000 });
    await host.click('[data-testid="advance"]');
    await host.waitForFunction(n => document.querySelector('[data-testid="current-year"]')?.textContent.trim() === String(n), year + 1, { timeout: 30000 });
    for (const name of Object.keys(pages)) await posted(pages[name], year);
  }
  ok(true, 'three teams played two years in a Residual market room (Medium)');

  // ---- the host's screens ------------------------------------------------------------------
  await hostTab(host, 'setup');
  const gsNote = await host.locator('[data-testid="market-model-note"]').first().textContent().catch(() => '');
  ok(/Market model:\s*Residual market/.test(gsNote ?? ''), 'Game Setup names the model: Residual market', gsNote ?? '');
  const histNote = await host.locator('[data-testid="edit-history-note"]').first().textContent().catch(() => '');
  ok(/Market model: Residual market/.test(histNote ?? ''), 'the change history names it, set when the room was created', histNote ?? '');
  await hostTab(host, 'teams');
  const teamsNote = await host.locator('[data-testid="teams-market-model"]').textContent().catch(() => '');
  ok(/Residual market/.test(teamsNote ?? '') && /Market share counts the teams only/.test(teamsNote ?? ''), 'the Teams tab says Residual market above the table', teamsNote ?? '');
  const rows = await host.locator('table tbody tr').allInnerTexts();
  ok(TEAMS.every(([n]) => rows.some(r => r.includes(n))) && !rows.some(r => /residual/i.test(r)), 'the Teams tab lists every team, and no residual market row', rows.length + ' rows');
  if (SHOTS) await shot(host.locator('main').first(), '02-teams-tab.png');

  // ---- what the room stored ------------------------------------------------------------------
  if (hostToken) {
    const years = await storedYears(API, code, hostToken);
    const ys = Object.keys(years);
    ok(ys.length === 2 && ys.every(y => years[y].model === 'residual' && years[y].rm && years[y].rm.WC && years[y].rm.GL),
      'every stored market step carries the model and the residual market', ys.join(','));
    const exitElm = ys.some(y => ['WC', 'GL'].some(l => (years[y].result.Elm?.[l]?.secondExitShare ?? 0) > 0));
    ok(exitElm, 'the far dearer team loses members through the second exit');
  } else ok(false, 'the host token is readable from the page');

  // ---- a team's own pages -------------------------------------------------------------------
  for (const tab of ['Annual Statement', 'Decisions']) {
    await pages.Elm.getByRole('button', { name: new RegExp(`^${tab}$`) }).first().click();
    await pages.Elm.waitForTimeout(600);
  }
  ok(true, 'a team\'s Annual Statement and Decisions pages open in a Residual market room');

  // ---- a Standard room says Standard -----------------------------------------------------------
  const host2 = await ctx.newPage();
  await openCreate(host2, API, 'Standard Model Driver');
  await create(host2);
  await hostTab(host2, 'setup');
  const hist2 = (await host2.locator('[data-testid="edit-history-note"]').first().textContent().catch(() => '') ?? '').trim();
  ok(await host2.locator('[data-testid="market-model-note"]').count() === 0 && hist2 === 'Market competition: Medium (set when the room was created).',
    'a room created on setup is Standard, and its Game Setup and change history name no model', hist2);
  await hostTab(host2, 'teams');
  ok(await host2.locator('[data-testid="teams-market-model"]').count() === 0, 'and its Teams tab has no model note');

  console.log('\n  page errors   :', errs.length ? errs : 'none');
  ok(errs.length === 0, 'no page errors', errs[0] ?? '');
  await browser.close();
  killStubTree(stub.pid);
  console.log(`\nresidual-market: ${checks - fails.length}/${checks} checks passed`);
  console.log(fails.length ? 'FAIL' : 'RESIDUAL MARKET PASS');
  process.exit(fails.length ? 1 : 0);
})().catch(e => { killStubTree(stubPid); console.error('THREW: ' + (e && e.stack ? e.stack : String(e))); process.exit(1); });
process.on('exit', () => killStubTree(stubPid));
