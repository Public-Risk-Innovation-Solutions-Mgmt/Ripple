// ============================================================================
// THE ASSESSMENT/DIVIDENDS SLIDER, IN DOLLARS — a driver.
//
//   npm run build && npx vite preview --port 4173 --strictPort &
//   node scripts/tools/session-drivers/dividends.cjs
//
// The slider moves in whole $1M steps, and its last stop on each side is the
// exact amount the year can move — the surplus available on the dividend side
// (at most $15M), the line's limit on the assessment side — so the label above
// it is always the amount paid or charged. Its stops are walked with the
// keyboard (Home, then the right arrow), as a player would.
//
// Single player, scenario 16, all three lines, on General Liability. The card
// reads "Assessment and Dividends" and the slider "Assessment/Dividends".
//
// THE ASSESSMENT RULES (pr/assessment-rules). A new game plays them, and GL is
// healthy in year 1: "Assessments are only available when this line's surplus
// is negative."; the stops run $0 to the surplus available (at most $15M); moved
// to -$3M it stops at $0. Sections 1-4's assessment path is then played on the
// same game as a save from before the rules (olderRulesSave): the assessment
// side runs to -$15M, charged in full.
// 1. The stops: -$15M to -$1M, $0, then whole $1M steps to the surplus available
//    (at most $15M), the last stop exact. It opens at $0, "No dividend or
//    assessment" beside it.
// 2. Moved to -$3M it reads "Assessment $3.00M" with "Assessment charged:
//    $3.00M" beside it; to +$2M, "Dividend $2.00M" with "Dividend paid: $2.00M".
// 3. Locked at -$3M: the save's decision is $3,000,000 and the year charged
//    exactly $3,000,000 of assessments on the line.
// 4. Moved to +$15M in the next year: it stops at the surplus available (at
//    most $15M), and the label is the dividend paid, with no "(limited to …)".
// 5. ALLOWED: Staff Retreat (scenario 21), four years. Every line played in
//    years 1 and 2 at 30% funding with the largest dividend; in year 3 Property
//    reads "Assessment limit: up to $X (this line's surplus is −$X)"; its stops
//    are -$X exactly, then whole $1M steps to $0, and the dividend side does not
//    move; at its last stop the label is "Assessment $X", "Assessment charged:
//    $X", with no "(limited to …)"; locked, the save holds X and the year charged
//    exactly X.
//    A DECISION SAVED BEFORE THE STOPS: the save's year-3 decision for Property
//    set to a $15M assessment and the page reloaded — the slider shows -$X, the
//    label and the charge $X, and the year charges X (the engine's clamp).
// 6. THE FINAL YEAR (year 4 of 4): every line reads "Assessments aren't
//    available in the final year." and its first stop is $0.
// ============================================================================
const zlib = require('node:zlib');
const { BASE, launchBrowser, requireServer, lockAndConfirm, olderRulesSave, editSave, assessmentLimitShown, DIV_SLIDER, sliderStops, sliderLabel } = require('./_shared.cjs');

let passed = 0, failed = 0;
const ok = (cond, label, detail = '') => {
  if (cond) passed++; else failed++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
};
const LINE_NAMES = ["Workers' Compensation", 'General Liability', 'Property'];

async function readSave(page) {
  const raw = await page.evaluate(() => {
    const k = Object.keys(localStorage).find(x => x.startsWith('riskpool_gamestate_'));
    return k ? localStorage.getItem(k) : null;
  });
  if (!raw) return null;
  const env = JSON.parse(zlib.inflateRawSync(Buffer.from(raw, 'base64')).toString('utf8'));
  return env.gameState ?? env;
}
async function readSaveEnvelope(page) {
  const raw = await page.evaluate(() => {
    const k = Object.keys(localStorage).find(x => x.startsWith('riskpool_gamestate_'));
    return k ? localStorage.getItem(k) : null;
  });
  return raw ? JSON.parse(zlib.inflateRawSync(Buffer.from(raw, 'base64')).toString('utf8')) : null;
}
const slider = page => page.locator(DIV_SLIDER).first();
const M = 1e6;
/** Whole $1M steps from `first` to `last` (both multiples of $1M), ascending. */
const whole = (first, last) => Array.from({ length: Math.round((last - first) / M) + 1 }, (_, k) => first + k * M);
/** The stops expected for an assessment side of `a` and a dividend side of `d`. */
const expectStops = (a, d) => {
  const lo = Math.floor(a / M + 1e-9), hi = Math.floor(d / M + 1e-9);
  return [...(a > lo * M + 0.5 ? [-a] : []), ...whole(-lo * M, hi * M), ...(d > hi * M + 0.5 ? [d] : [])];
};
const sameStops = (got, want) => got.length === want.length && got.every((v, i) => Math.abs(v - want[i]) <= 1);
const fmtStops = v => v.map(x => +(x / M).toFixed(3)).join(', ');
async function setSlider(page, v) {
  await slider(page).evaluate((el, val) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(el, String(val));
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, v);
  await page.waitForTimeout(300);
}
const dollars = async page => (await page.locator('[data-testid="dividend-assessment-dollars"]').innerText()).replace(/\s+/g, ' ');
const money = s => { const m = /\$([\d.,]+)([MK]?)/.exec(s); if (!m) return NaN; const n = Number(m[1].replace(/,/g, '')); return m[2] === 'M' ? n * 1e6 : m[2] === 'K' ? n * 1e3 : n; };

(async () => {
  await requireServer();
  delete process.env.ADMIN_TOKEN;
  const browser = await launchBrowser();
  const page = await (await browser.newContext({ baseURL: BASE })).newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/solo');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector('[data-testid="scenario"]', { timeout: 20000 });
  await page.locator('[data-testid="scenario"]').selectOption('16');
  for (const label of LINE_NAMES) {
    const btn = page.locator('button', { hasText: label }).first();
    if (!(await btn.evaluate(el => el.className.includes('ring-1')))) await btn.click();
  }
  await page.getByRole('button', { name: 'Single player', exact: true }).click();
  await page.waitForSelector('text=Lock Program Year', { timeout: 60000 });
  await page.getByRole('button', { name: 'Decisions', exact: true }).first().click();
  await page.getByRole('button', { name: 'General Liability', exact: true }).first().click();
  await page.waitForTimeout(500);

  // THE LABELS.
  const main = await page.locator('main').innerText();
  ok(/Assessment and Dividends/.test(main) && !/Dividends and Assessments/.test(main), 'the card reads "Assessment and Dividends"');
  ok(/Assessment\/Dividends/.test(main) && !/Dividend \/ Assessment/.test(main), 'the slider reads "Assessment/Dividends"');

  // THE RULES ON A HEALTHY GL (a new game): no assessment, the stops $0 to the surplus available.
  const avail0 = money((await dollars(page)).split('Surplus available')[1] ?? '');
  const lim0 = await assessmentLimitShown(page);
  ok(lim0?.kind === 'not-negative' && /^Assessments are only available when this line.s surplus is negative\.$/.test(lim0.text),
    'rules: on a healthy GL the page says "Assessments are only available when this line\'s surplus is negative."', lim0?.text ?? 'no line');
  const stops0 = await sliderStops(page);
  ok(avail0 > 0 && sameStops(stops0, expectStops(0, Math.min(15 * M, avail0))),
    'rules: its stops run $0 to the surplus available (at most $15M), whole $1M steps, the last exact', `${fmtStops(stops0)} (available ${avail0})`);
  await setSlider(page, -3e6);
  ok(+(await slider(page).inputValue()) === 0 && /No dividend or assessment/.test(await dollars(page)), 'rules: moved to -$3M it stops at $0', await dollars(page));

  // A SAVE FROM BEFORE THE RULES: the same game, unlimited.
  ok(await olderRulesSave(page), 'the new game\'s save carried the rules; taken off, it plays as a save from before them');
  await page.getByRole('button', { name: 'Decisions', exact: true }).first().click();
  await page.getByRole('button', { name: 'General Liability', exact: true }).first().click();
  await page.waitForTimeout(500);
  ok(await assessmentLimitShown(page) === null, 'a save from before the rules shows no assessment line');

  // 1. The stops.
  const avail1 = money((await dollars(page)).split('Surplus available')[1] ?? '');
  const opened = +(await slider(page).inputValue());
  ok(opened === 0 && /No dividend or assessment/.test(await dollars(page)), 'it opens at $0, "No dividend or assessment" beside it', await dollars(page));
  const stops1 = await sliderStops(page);
  ok(sameStops(stops1, expectStops(15 * M, Math.min(15 * M, avail1))),
    '1. its stops run -$15M to -$1M, $0, then whole $1M steps to the surplus available (at most $15M), the last exact', `${fmtStops(stops1)} (available ${avail1})`);

  // 2. The dollars beside it.
  await setSlider(page, -3e6);
  ok((await sliderLabel(page)) === 'Assessment $3.00M' && /Assessment charged: \$3\.00M/.test(await dollars(page)),
    '2. at -$3M: "Assessment $3.00M", and "Assessment charged: $3.00M" beside it', await dollars(page));
  await setSlider(page, 2e6);
  const d2 = await dollars(page);
  ok((await sliderLabel(page)) === 'Dividend $2.00M' && /Dividend paid: \$2\.00M/.test(d2),
    '2. at +$2M: "Dividend $2.00M", and "Dividend paid: $2.00M" beside it', d2);

  // 3. Locked at -$3M: the decision and the charge are $3M exactly.
  await setSlider(page, -3e6);
  await lockAndConfirm(page);
  await page.waitForTimeout(2500);
  const decline = page.getByRole('button', { name: /Decline/i }).first();
  if (await decline.count() > 0) { await decline.click(); await page.waitForTimeout(800); }
  const confirm = page.getByRole('button', { name: /Confirm & Continue/ }).first();
  if (await confirm.count() > 0) { await confirm.click(); await page.waitForTimeout(800); }
  await page.waitForSelector('text=Lock Program Year 2028', { timeout: 120000 });
  let save = null;
  for (let i = 0; i < 30 && !(save?.lockedResults?.length >= 1); i++) { save = await readSave(page); await page.waitForTimeout(500); }
  const gl = save?.lockedResults?.[0]?.byLine?.GL;
  ok(gl?.decisions?.assessmentAmount === 3e6 && gl?.decisions?.dividendAmount === 0, '3. the save\'s decision is a $3,000,000 assessment', JSON.stringify({ a: gl?.decisions?.assessmentAmount, d: gl?.decisions?.dividendAmount }));
  ok(gl && Math.abs(gl.assessments - 3e6) < 0.01, '3. and the year charged exactly $3,000,000 of assessments', String(gl?.assessments));

  // 4. +$15M next year: it stops at the surplus available, and the label is what is paid.
  await page.getByRole('button', { name: 'Decisions', exact: true }).first().click();
  await page.getByRole('button', { name: 'General Liability', exact: true }).first().click();
  await page.waitForTimeout(500);
  await setSlider(page, 15e6);
  const d4 = await dollars(page);
  const available = money(d4.split('Dividend paid')[0]);
  const paid = money(d4.split('Dividend paid')[1] ?? '');
  const want = Math.min(15e6, Math.max(0, available));
  const label4 = await sliderLabel(page);
  ok(Number.isFinite(available) && Math.abs(paid - want) <= 0.01e6 && Math.abs(+(await slider(page).inputValue()) - want) <= 0.01e6
    && label4 === `Dividend ${d4.split('Dividend paid: ')[1]?.trim()}` && !/limited to/.test(d4),
    '4. moved to +$15M it stops at the surplus available (at most $15M); the label is the dividend paid, with no "(limited to …)"', `${label4} | ${d4}`);

  // 5 and 6. THE RULES: an allowed line, and the final year (Staff Retreat, four years).
  await page.goto('/solo');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector('[data-testid="scenario"]', { timeout: 20000 });
  await page.locator('[data-testid="scenario"]').selectOption('21');
  await page.locator('input[type="range"][min="3"][max="10"]').first().evaluate(el => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '4');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  for (const label of LINE_NAMES) {
    const btn = page.locator('button', { hasText: label }).first();
    if (!(await btn.evaluate(el => el.className.includes('ring-1')))) await btn.click();
  }
  await page.getByRole('button', { name: 'Single player', exact: true }).click();
  await page.waitForSelector('text=Lock Program Year 2027', { timeout: 60000 });
  const onLine = async name => {
    await page.getByRole('button', { name: 'Decisions', exact: true }).first().click();
    await page.getByRole('button', { name, exact: true }).first().click();
    await page.waitForTimeout(500);
  };
  const next = async y => {
    await lockAndConfirm(page);
    await page.waitForTimeout(2500);
    for (const re of [/Decline/i, /Confirm & Continue/]) {
      const b = page.getByRole('button', { name: re }).first();
      if (await b.count() > 0) { await b.click(); await page.waitForTimeout(800); }
    }
    await page.waitForSelector(`text=Lock Program Year ${y}`, { timeout: 120000 });
  };
  // Years 1 and 2: every line at 30% funding and the largest dividend.
  for (const y of [2028, 2029]) {
    for (const name of LINE_NAMES) {
      await onLine(name);
      await page.locator('input[type="range"][min="0.3"]').first().evaluate(el => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '0.3');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await setSlider(page, 15e6);
    }
    await next(y);
  }
  // Year 3: Property may assess, up to its deficit.
  await onLine('Property');
  const lim5 = await assessmentLimitShown(page);
  const m5 = /^Assessment limit: up to \$([\d.]+)([MK]) \(this line.s surplus is \u2212\$([\d.]+)([MK])\)$/.exec(lim5?.text ?? '');
  const X = m5 ? Number(m5[1]) * (m5[2] === 'M' ? M : 1e3) : NaN;
  ok(lim5?.kind === 'allowed' && m5 !== null && m5[1] === m5[3] && m5[2] === m5[4] && X > 0,
    '5. a drained Property reads "Assessment limit: up to $X (this line\'s surplus is −$X)"', lim5?.text ?? 'no line');
  const stops5 = await sliderStops(page);
  const exactX = -stops5[0];
  ok(Math.abs(exactX - X) <= (m5?.[2] === 'M' ? 0.005 * M : 50) && sameStops(stops5, expectStops(exactX, 0)) && exactX % M !== 0,
    '5. its stops are -$X exactly, then whole $1M steps to $0; the dividend side does not move', fmtStops(stops5));
  await setSlider(page, -15e6);
  const d5 = await dollars(page);
  const label5 = await sliderLabel(page);
  ok(+(await slider(page).inputValue()) === -exactX && label5 === `Assessment ${d5.split('Assessment charged: ')[1]?.trim()}` && money(label5) === X && !/limited to/.test(d5),
    '5. moved to -$15M it stops at -$X: the label "Assessment $X" is the amount charged, with no "(limited to …)"', `${label5} | ${d5}`);
  // A DECISION SAVED BEFORE THE STOPS: $15M asked, the save edited and reloaded.
  await editSave(page, (gs, env) => {
    for (const d of [gs.currentDecisions, env.currentDecisions]) if (d?.byLine?.Property) { d.byLine.Property.assessmentAmount = 15 * M; d.byLine.Property.dividendAmount = 0; }
  });
  const edited = await readSaveEnvelope(page);
  ok(edited?.currentDecisions?.byLine?.Property?.assessmentAmount === 15 * M, '5. the save now holds a $15M assessment for Property, as one from before the stops could',
    String(edited?.currentDecisions?.byLine?.Property?.assessmentAmount));
  await onLine('Property');
  const d5b = await dollars(page);
  const label5b = await sliderLabel(page);
  ok(+(await slider(page).inputValue()) === -exactX && label5b === label5 && d5b === d5,
    '5. a $15M assessment saved before the stops shows as -$X, the label and the charge $X', `${label5b} | ${d5b}`);
  // General Liability, set with the slider to its last assessment stop: the save holds exactly the label.
  await onLine('General Liability');
  const limGL = await assessmentLimitShown(page);
  await setSlider(page, -15e6);
  const glStop = -(+(await slider(page).inputValue()));
  ok(limGL?.kind === 'allowed' && glStop > 0, '5. General Liability is negative too, and its slider stops at its deficit', `${limGL?.text} | ${glStop}`);
  await next(2030);
  let save5 = null;
  for (let i = 0; i < 30 && !(save5?.lockedResults?.length >= 3); i++) { save5 = await readSave(page); await page.waitForTimeout(500); }
  const p5 = save5?.lockedResults?.[2]?.byLine?.Property;
  const g5 = save5?.lockedResults?.[2]?.byLine?.GL;
  ok(g5?.decisions?.assessmentAmount === glStop && Math.abs((g5?.assessments ?? 0) - glStop) < 0.01,
    '5. locked at that last stop, the save holds exactly that amount and the year charged exactly it', JSON.stringify({ a: g5?.decisions?.assessmentAmount, charged: g5?.assessments, glStop }));
  ok(save5?.setup?.assessmentRules === 2 && Math.abs((p5?.assessments ?? 0) - exactX) < 0.01 && Math.abs((p5?.decisions?.assessmentAmount ?? 0) - exactX) < 0.01,
    '5. locked as saved ($15M), the year charged exactly $X, and records the decision the engine played, held to $X (its clamp)', JSON.stringify({ a: p5?.decisions?.assessmentAmount, charged: p5?.assessments, exactX }));
  // Year 4, the final year: no line may assess.
  for (const name of LINE_NAMES) {
    await onLine(name);
    const l = await assessmentLimitShown(page);
    const first = (await sliderStops(page))[0];
    ok(l?.kind === 'final-year' && /^Assessments aren.t available in the final year\.$/.test(l.text) && first === 0,
      `6. the final year: ${name} reads "Assessments aren't available in the final year." and its first stop is $0`, l?.text ?? 'no line');
  }

  ok(errors.length === 0, 'no page errors', errors[0] ?? '');
  await browser.close();
  console.log(`\ndividends: ${passed}/${passed + failed} checks passed`);
  console.log(failed === 0 ? 'DIVIDENDS PASS' : 'FAIL');
  process.exit(failed === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
