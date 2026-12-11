// THE INTRODUCTION TAB — its two documents, what a player sees.
//
// ⚠ RESTATED (pr/intro-memos). The tab lists TWO memos now, the Welcome
// Memorandum and How to Play, in that order (IntroductionPage's
// SHOWN_INTRODUCTION_MEMOS); the Investment and Underwriting memoranda are hidden,
// not deleted, and this driver held their tables, headers and text until then.
//
// Solo (scenario 7, three lines, the setup's five years) and hosted (a room over
// the local transport, three years):
//   - the Introduction tab lists exactly Welcome Memorandum and How to Play;
//   - the Welcome Memorandum's header is three lines — To: Incoming Pool
//     Management / From: Board of Directors / Re: Welcome to the Pool — it speaks
//     as the Board of Directors, never the Executive Committee, names the 2027
//     policy year and the game's lines, gives the opening surplus as
//     "approximately $X.X million" (the top bar's surplus, to one decimal), and is
//     signed by the Board of Directors;
//   - How to Play is filled from the game's length and first year: solo "a
//     five-year simulation… from 2027 through 2031… the end of Year 5… over five
//     years… repeat through 2031", hosted the same for three years (2027 to 2029),
//     and its ground rule on discussion time reads "…10 minutes in each round after that";
//   - no unfilled token anywhere, and no page errors.
//
//   npm run build && npx vite preview --port 4173 --strictPort &
//   node scripts/tools/session-drivers/introduction.cjs
const { BASE, launchBrowser, requireServer } = require('./_shared.cjs');

const DOCS = ['Welcome Memorandum', 'How to Play'];
const LINES3 = "Workers' Compensation, General Liability and Property";
const WORDS = { 3: 'three', 5: 'five' };
const norm = s => s.replace(/\s+/g, ' ').trim();

let passed = 0, failed = 0;
const ok = (cond, label, detail = '') => {
  if (cond) passed++; else failed++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
};

function intro(page) {
  const tab = async name => { await page.getByRole('button', { name, exact: true }).first().click(); await page.waitForTimeout(500); };
  const titles = async () => page.$$eval('[data-testid="document-body"]', ([pane]) => {
    for (let a = pane.parentElement; a; a = a.parentElement) {
      const nav = a.querySelector('nav');
      if (nav) return [...nav.querySelectorAll('button span.font-semibold')].map(s => s.textContent.trim());
    }
    return [];
  });
  const open = async title => {
    await page.locator('[data-testid="document-body"]').locator('xpath=../..').locator('nav button', { hasText: title }).first().click();
    await page.waitForTimeout(400);
  };
  return { tab, titles, open };
}

// The top bar's surplus, in $M ("$62.67M" -> 62.67): the opening surplus before year 1.
async function barSurplus(page) {
  const chips = norm(await page.locator('[data-testid="top-bar-chips"]').innerText());
  const m = chips.match(/Surplus (−|-)?\$([\d.]+)M/);
  return m ? (m[1] ? -1 : 1) * Number(m[2]) : NaN;
}

async function checkWelcome(page, s, mode) {
  await s.open('Welcome Memorandum');
  const raw = await page.locator('[data-testid="document-body"]').innerText();
  const lines = raw.split('\n').map(x => x.trim()).filter(Boolean);
  const at = lines.indexOf('Welcome Memorandum');
  const head = lines.slice(at + 1, at + 4);
  ok(at >= 0 && JSON.stringify(head) === JSON.stringify(['To: Incoming Pool Management', 'From: Board of Directors', 'Re: Welcome to the Pool']),
    `${mode}: the welcome memo's header is To, From and Re on three lines, from the Board of Directors`, head.join(' / '));
  const text = norm(raw);
  ok(text.includes('On behalf of the Board of Directors, welcome to the Pool.') && text.includes('As you enter the 2027 policy year')
    && text.includes("The Board's expectations") && lines.at(-1) === 'Board of Directors'
    && !/Executive Committee|Committee's/.test(text) && !/\{\{/.test(text),
    `${mode}: the memo speaks as the Board of Directors, never the Executive Committee, names the 2027 policy year and is signed by the Board`, lines.at(-1));
  ok(text.includes(`The Pool provides ${LINES3} coverage.`), `${mode}: it names the game's three lines`);
  const m = text.match(/It ended the prior year with approximately (−)?\$(\d+\.\d) million in surplus\./);
  const memo = m ? (m[1] ? -1 : 1) * Number(m[2]) : NaN;
  const bar = await barSurplus(page);
  ok(m !== null && Math.abs(memo - bar) <= 0.05 + 1e-9,
    `${mode}: the opening surplus, "approximately $X.X million", is the game's own (the top bar's, to one decimal)`, `memo ${memo} / bar ${bar}`);
  return text;
}

async function checkHowToPlay(page, s, mode, years) {
  await s.open('How to Play');
  const text = norm(await page.locator('[data-testid="document-body"]').innerText());
  const last = 2027 + years - 1;
  const want = [
    `Ripple is a ${WORDS[years]}-year simulation of a governmental risk pool.`,
    `manage the Pool from 2027 through ${last},`,
    `at the end of Year ${years}.`,
    `a strong result over ${WORDS[years]} years.`,
    `repeat through ${last}.`,
    'Decision discussions are limited to 15 minutes in each of the first three rounds and 10 minutes in each round after that.',
  ];
  const missing = want.filter(w => !text.includes(w));
  ok(missing.length === 0 && !/\{\{/.test(text), `${mode}: How to Play is filled for a ${years}-year game from 2027`, missing.join(' | '));
  ok(['The objective', 'Ground rules', 'The yearly cycle', 'Decisions your team makes', 'Reading the reports'].every(h => text.includes(h)),
    `${mode}: How to Play carries its five sections`);
  const labels = await page.locator('[data-testid="document-body"] strong').allInnerTexts();
  ok(JSON.stringify(labels.map(l => l.trim())) === JSON.stringify(['Funding (by coverage program)', 'Reinsurance (by coverage program)',
    'Underwriting (by coverage program)', 'Risk Control (by coverage program)', 'Investments (Pool-wide)', 'Assessment and dividends (by coverage program)']),
  `${mode}: the six decisions are bold labels`, labels.join(' | '));
  // THE ASSESSMENT RULES (pr/assessment-rules): the dividends line names the limit.
  ok(/An assessment is allowed only on a program whose surplus is negative, up to the amount that brings it back to zero, and never in the final year\./.test(text),
    `${mode}: the assessment and dividends line says: only on a negative surplus, up to the amount that brings it back to zero, never in the final year`);
}

(async () => {
  await requireServer();
  const browser = await launchBrowser();
  const errors = [];

  // ---- SOLO ---------------------------------------------------------------
  const page = await (await browser.newContext({ baseURL: BASE })).newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/solo');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector('[data-testid="scenario"]', { timeout: 20000 });
  await page.locator('[data-testid="scenario"]').selectOption('7');
  for (const label of ["Workers' Compensation", 'General Liability', 'Property']) {
    const btn = page.locator('button', { hasText: label }).first();
    if (!(await btn.evaluate(el => el.className.includes('ring-1')))) await btn.click();
  }
  await page.getByRole('button', { name: 'Single player', exact: true }).click();
  await page.waitForSelector('text=Lock Program Year', { timeout: 60000 });
  const s = intro(page);
  await s.tab('Introduction');
  const t = await s.titles();
  ok(JSON.stringify(t) === JSON.stringify(DOCS), 'solo: the Introduction tab lists exactly the Welcome Memorandum and How to Play', t.join(' | '));
  await checkWelcome(page, s, 'solo');
  await checkHowToPlay(page, s, 'solo', 5);

  // ---- HOSTED -------------------------------------------------------------
  const ctx = await browser.newContext({ baseURL: BASE });
  const host = await ctx.newPage();
  const team = await ctx.newPage();
  for (const p of [host, team]) p.on('pageerror', e => errors.push(e.message));
  await host.goto('/host');
  await host.waitForSelector('[data-testid="create-room"]');
  await host.fill('[data-testid="event-name"]', 'Introduction');
  ok(await host.locator('[data-testid="pool-name"]').count() === 0 && await host.locator('[data-testid="pool-name-note"]').count() === 1,
    'hosted: the host is not asked for a pool name; the form says each team names its own');
  await host.selectOption('[data-testid="seed"]', '7');
  await host.fill('[data-testid="year-count"]', '3');
  await host.fill('[data-testid="expected-teams"]', '1');
  await host.click('[data-testid="create-room"]');
  await host.waitForSelector('[data-testid="room-code"]');
  const code = (await host.textContent('[data-testid="room-code"]')).trim();
  await team.goto(`/join/${code}`);
  await team.waitForSelector('[data-testid="team-picker"]');
  await team.fill('[data-testid="team-name"]', 'Harbour Mutual');
  await team.click('[data-testid="join-team"]');
  await team.waitForSelector('[data-testid="session-strip"]', { timeout: 180000 });
  await team.waitForSelector('button:has-text("Introduction")', { timeout: 60000 });
  const h = intro(team);
  await h.tab('Introduction');
  const ht = await h.titles();
  ok(JSON.stringify(ht) === JSON.stringify(DOCS), 'hosted: the Introduction tab lists exactly the Welcome Memorandum and How to Play', ht.join(' | '));
  const hostedMemo = await checkWelcome(team, h, 'hosted');
  ok(!hostedMemo.includes('Introduction') && !hostedMemo.includes('Harbour Mutual'), 'hosted: the memo names neither the event nor the team\'s pool — "the Pool"');
  await checkHowToPlay(team, h, 'hosted', 3);

  ok(errors.length === 0, 'no page errors', errors[0] ?? '');
  await browser.close();
  console.log(`\nintroduction: ${passed}/${passed + failed} checks passed`);
  console.log(failed === 0 ? 'INTRODUCTION PASS' : 'FAIL');
  process.exit(failed === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
