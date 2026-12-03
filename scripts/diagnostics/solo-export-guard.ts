// EXPORT SHAPE GUARD — did the export's SHAPE change?
//
// Plays full 5-year games in four line configurations (WC-solo, GL-solo,
// Property-solo, and all three together) across three seeds, exports each
// through the real results workbook, and SHA-256s the PARSED CELL DATA rather
// than the .xlsx wrapper — the wrapper carries timestamps and zip ordering
// that change without the numbers changing, so hashing it would be noise.
//
// ============================================================================
// THIS IS THE SHAPE CHECK, NOT THE VALUE CHECK. Read the same block in
// value-identity-check.ts before "improving" either.
//
// The hash covers VALUES, LABELS, ROW SET AND ORDERING all at once, so it
// cannot say WHICH of them moved. That makes it:
//   - excellent at catching an unintended reorder, a dropped row, or a
//     restructure leaking into another line's math;
//   - useless as a display-layer gate, because renaming a label or adding a
//     metric turns it red by construction while nothing computed has changed.
//
// Its companion, value-identity-check.ts, keys on FIELD NAME and is therefore
// label- and order-independent: it answers "did any VALUE move?" and is the
// PRIMARY gate for display-layer work. Expected pattern for a display fix:
// GREEN there, RED here. For an engine regression: RED there.
//
// Concretely: the expected-combined-ratio fix corrected two exported metrics,
// added one and renamed six labels. All 12 hashes here moved — as they had to —
// while value-identity confirmed 14,400 fields bit-identical. Do NOT re-hash a
// red guard here without first confirming value-identity is green.
// ============================================================================
//
// Purpose: when a change is supposed to touch only one line, the other lines'
// solo hashes must not move. That is the strongest available proof a
// restructure did not leak into the math (see docs/WORKING_PRACTICES.md,
// "Baseline-neutrality is the strongest test for a structural change").
//
//   npx tsx scripts/diagnostics/solo-export-guard.ts            # compare to baseline
//   npx tsx scripts/diagnostics/solo-export-guard.ts --write    # re-capture baseline
//
// ⚠ THE LIVE BASELINE PATH IS THE `BASELINE` CONSTANT BELOW — never this
// comment block. This line used to read "Baseline:
// baselines/SOLO_EXPORT_GUARD_v6.json" and was left behind by six subsequent
// recaptures, pointing at a file that no longer exists while the code read
// v12. Everything from here to the constant is VERSION HISTORY, narrating why
// each baseline was retired; do not read any of it as "the current baseline".
//
// v5 was retired (to v6) by TWO changes landing together, and the order
// matters for reading the movement:
//
//   1. PER-MEMBER RNG STREAMS. Member-level streams moved from one stream per
//      purpose per year (consumed in member order) to one keyed per member, so
//      a member's claims stop depending on who else is enrolled. On its own
//      this reset WC-solo, GL-solo and tri on all three seeds and left PR-solo
//      BYTE-IDENTICAL — Property is not on the claim-generator path, so that
//      invariance was an ASSERTION that no WC/GL stream had leaked into it, and
//      it held.
//   2. THE deriveSubRng FINALIZER (fmix32), which change 1 proved necessary —
//      see finding 26. This one changes seed derivation for EVERY label, so it
//      necessarily moves Property too, including its legacy aggregate path.
//      PR-solo therefore DOES differ from v5 in this baseline. That is expected
//      and is not a leak: the leak check is the one in step 1, and the standing
//      per-key dispersion regression test now guards the finalizer.
//
// See scripts/diagnostics/enrolment-independence-check.ts for both.
//
// STAYED AT v6 THROUGH THE MARKETPLACE-WIDE GENERATION CHANGE. That change
// generates claims for all 200 members, but per-member stream keying keeps every
// enrolled draw identical and prospect losses never reach an exported figure, so
// all 12 hashes were byte-identical. value-identity moved to v7 only to absorb 60
// new kLineApplied fields, which are not exported. Recapturing here would have
// written a duplicate file under a new name, so that version skew was deliberate.
//
// v7 retired here (moved to v8) by CLF-ONLY PRICING: the Rate Change decision
// was deleted (removes an exported field on every line — a real shape change)
// and the funding-confidence-level default moved 0.75 -> 0.60 (a real value
// change on every remaining pricing/surplus/membership figure — confirmed by
// isolation test in value-identity-check.ts's header). All 12 hashes moved.
//
// v8 retired here (moved to v9) by two corrections to that same work, each
// isolated separately in value-identity-check.ts's header: the
// fundingConfidenceLevel satisfaction term neutralised (it had gone live and
// backwards at the new 0.60 default) and FUNDING_CLF_TABLE[0.60] aligned to
// the reference chart's 1.000 (was 1.003). Both touch every line via the
// shared membershipEngine.ts / lookupCLF paths, so all 12 hashes moved again,
// PR-solo included — expected here, unlike the per-member-stream work above
// where PR-solo staying still was the specific leak check.
//
// v9 retired here (moved to v10) by the WC CLASS COST REBUILD: every WC class
// frequency, every per-class tier mix, and the temp/perm severity parameters
// re-anchored to WCIRB advisory pure premium rates for public-entity
// classifications. Class claim counts move 838.2 -> 1825.6/yr and the
// catastrophic tier drops 3.3214 -> 0.8935/yr.
//
// EXACTLY 6 OF 12 HASHES MOVED — WC-solo and tri on all three seeds. GL-solo
// AND PR-SOLO STAYED BYTE-IDENTICAL, which is the point: this change touches
// only WC_LOSS_MODEL, and neither of the other two lines reads it. That
// invariance is the leak check, exactly as it was for the per-member-stream
// work above, and it is a stronger scope statement than value-identity can
// make (value-identity aggregates across configs, so WC's movement shows up
// there as 4,395 changed fields with 0 added and 0 removed).
//
// v4 was retired by roster v4
// (TIV-only rescale, see roster_canonical_v4.csv), and v3 before that by the
// expected-combined-ratio fix, which added one exported metric, corrected two
// values and renamed six labels — a legitimate export-shape change with no
// engine movement behind it (proven by value-identity-check).
//
// Baselines are RETIRED at every roster version — v2 moved payroll, TIV and
// Region; v3 decorrelated risk quality from member type and added the
// Locations / Primary Asset Share columns; v4 rescaled TIV per member type
// (total $6,993.3M -> $14,303.5M) to fix an insured-value plausibility
// failure, touching NO other column. Every Property-derived number
// legitimately changed each time, so no earlier-version hash can ever match
// again. WC and GL are the control: value-identity-check confirms their
// solo-game fields never move across any of these roster revisions, because
// neither line's generator reads TIV.
//
// v10 retired here (moved to v11) by EIGHT ENGINE COMMITS, recaptured
// together rather than after each one: aa0838a (per-occurrence reinsurance
// tower for WC AND GL, replacing the old aggregate quota-share model on both
// lines) through a08b88e (wage inflation on WC's exposure base) — full list
// in the recapture commit and in value-identity-check.ts's matching v11 note.
//
// EXACTLY 9 OF 12 HASHES MOVED — WC-solo, GL-solo and tri on all three seeds.
// PR-SOLO STAYED BYTE-IDENTICAL ON ALL THREE, which is the leak check: none
// of the eight commits touch Property, and this proves it. GL-solo moving is
// expected and not a leak — aa0838a rebuilt GL's reinsurance mechanism too,
// not just WC's, so GL's export legitimately changed shape and value. See
// value-identity-check.ts's v11 note for the field-level detail: this is a
// real reinsurance-model movement, not a restructuring leak.
//
// v11 retired here (moved to v12) by SIX COMMITS, recaptured together:
// 23da65c (GL's four sub-coverages replaced by a fitted per-claim mixture —
// claimCountsBySub removed, claimCount added), 72ecaa0 (k_GL neutralises the
// severity tilt, matching WC), 4f695a0 (GL severity trend + payroll growth),
// 326e275 (GL severity capped at $100M, both draw and analytic side), c1cec1b
// (GL's own derived CLF grid, replacing the generic FUNDING_CLF_TABLE for
// GL), and a21d01b (an "Expected" funding option added to WC AND GL,
// defaulting BOTH lines to a computed CLF = 1.000 in place of a fixed
// percentile stop). Also absorbs 8c0ae6f (the Welcome-to-Ripple setup-screen
// squash-merge) — CONFIRMED GATE-INERT before this recapture: this script's
// and value-identity-check's full stdout were diffed byte-for-byte against
// a21d01b and came back empty, so 8c0ae6f contributes nothing here.
//
// EXACTLY 9 OF 12 HASHES MOVED — WC-solo, GL-solo and tri on all three seeds.
// PR-SOLO STAYED BYTE-IDENTICAL ON ALL THREE, the leak check: none of the six
// commits (nor the UI squash) touch Property.
//
// WC-SOLO'S MOVEMENT IS ATTRIBUTABLE TO EXACTLY ONE MECHANISM, confirmed by
// bisection in a worktree: WC-solo still MATCHED v11 through c1cec1b (the
// first five of the six commits are GL-only — by inspection of each diff and
// by the hash holding) and diverged for the first time at a21d01b. That
// commit's only WC-facing code change is one ternary in
// simulationEngine.ts's selectedFundingCLF dispatch —
// `lineDecisions.fundingAtExpected ? 1.0 : computeWcClf(...)` — the Expected
// funding default replacing WC's old 60%-stop default. Nothing else in that
// commit touches WC.
//
// GL-solo moving is not a leak: five of the six commits ARE GL's own rebuild
// (fitted-mixture severity, k_GL neutralisation, severity trend, the $100M
// cap, GL's own CLF grid), and the sixth (a21d01b) moves GL's default the
// same way it moves WC's.
//
// v12 retired here (moved to v13) by ONE COMMIT: f5ece4d, which moved BOTH
// lines from frozen per-layer reinsurance constants (expectedCededPer100,
// sdOverExpected) to runtime computation of E[ceded] and SD[ceded] from the
// enrolled book and the current year, plus a fix to the WC aggregate's
// occurrence-frequency basis (nominal exposure -> real payroll x
// wcFrequencyTrend). This is a PRICING-BASIS change, not a loss-model change —
// no claim generator, severity, frequency or roster parameter moved. See
// towerMoments.ts's header for the full argument.
//
// EXACTLY 9 OF 12 HASHES MOVED — WC-solo, GL-solo and tri on all three seeds,
// the same shape as v11->v12 despite this being a single commit rather than
// six, because a reinsurance-cost change reaches the same three configs a
// funding-default change does. PR-SOLO STAYED BYTE-IDENTICAL ON ALL THREE —
// Property runs the legacy REINSURANCE_PROGRAMS path and was not reached. That
// is the leak check for this recapture, and it held.
//
// v13 retired here (moved to v14) by EIGHT COMMITS: 875cb75 (memoize five
// pure-function-of-year trends — a caching change, confirmed inert by hash),
// fdc747c (scale member joins with the remaining marketplace), bdc98ec
// (reconnect the price channel to membership), fab85e4 (fund the pool premium
// net of expected ceded), f328d65 (replace the CLF grids with static
// backtested tables), 3d3fbcc (install a supplied static CLF table for GL),
// 962ef60 (remove WC's report lag and IBNR), and a3d7760 (decouple the
// opening position from the reserve margin, testing against premium instead).
//
// PR-SOLO CHECKED PER COMMIT, NOT JUST AT THE ENDPOINTS, because membership
// and pricing are shared machinery this time rather than a WC/GL-only
// mechanism — the v13 assumption that Property is untouched until the last
// commit does NOT hold here. Re-running this guard at every intermediate
// commit: 875cb75 leaves PR-solo byte-identical (the memoization touches only
// WC's and GL's own claim engines); fdc747c and bdc98ec each move PR-solo on
// all three seeds, exactly as their own commit messages claim ("no line is an
// untouched control... PR-solo will NOT hold"); fab85e4, f328d65, 3d3fbcc and
// 962ef60 leave PR-solo byte-identical again (net funding explicitly does not
// touch Property's legacy aggregate; the CLF table swaps are WC/GL-only; the
// IBNR removal is WC-only); a3d7760 moves PR-solo on 2 of 3 seeds — the third
// (6KA6WGLJ) happened to accept the same pre-game attempt under both the old
// margin-basis and the new premium-basis band, so its history is genuinely
// unchanged, not a leak that got lucky. Property therefore moves at TWO points
// in this chain, not one: the membership/pricing commits and the opening-band
// commit, each for a documented shared-machinery reason.
//
// SHAPE, NOT JUST VALUES: 962ef60 deletes wcIbnr.ts and its four fields
// (ibnrReserve, ibnrAccrual, emergedPriorYearLoss, unreportedClaimCount) —
// see the matching note in value-identity-check.ts. Invisible to THIS guard on
// every config, including WC-solo: none of the four was ever in RESULT_METRICS
// (checked against 962ef60^'s resultMetrics.ts — zero matches), so they never
// reached the exported workbook this script hashes. value-identity-check sees
// them because it reads the raw LineResultSet object directly, where all three
// lines carried them (0 on GL/Property, "which have no report lag" per the old
// type comment) — that is why it reports exactly 150 instances per field, the
// same count as any other fully-populated field, not a WC-only 30 or 60.
import * as XLSX from 'xlsx';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { fileURLToPath } from 'url';
import { openSoloInstance } from '../../src/utils/soloGame';
import { commitSettledYear, openWorlds, playWorldsYear, settleWorldsYear } from '../../src/utils/worlds';
import { runPriorHistory } from '../../src/utils/priorHistoryEngine';
import { defaultDecisionSet } from '../../src/utils/decisionDefaults';
import { buildResultsWorkbook } from '../../src/utils/resultsExport';
import { walkthroughHeader, walkthroughSheetRows } from '../../src/utils/yearWalkthrough';
import { buildAnnualStatementXlsx } from '../../src/utils/annualStatementExport';
import ExcelJS from 'exceljs';

/** Every bordered cell of a statement file, sheet by sheet: "A1:LRTB" lines, in order. */
async function readBorders(bytes: ArrayBuffer): Promise<string> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes);
  return wb.worksheets.map(ws => {
    const cells: string[] = [];
    ws.eachRow({ includeEmpty: true }, row => row.eachCell({ includeEmpty: true }, c => {
      const b = c.border ?? {};
      const s = (['left', 'right', 'top', 'bottom'] as const).filter(k => b[k]?.style).map(k => `${k[0].toUpperCase()}${b[k]!.style}`).join('');
      if (s) cells.push(`${c.address}:${s}`);
    }));
    return `${ws.name} ${cells.join(' ')}`;
  }).join('\n');
}
import { RESULT_METRICS } from '../../src/utils/resultMetrics';
import type { DecisionSet, GameState, CoverageLine } from '../../src/types/simulation';
import { SLIDER_RANGES, WC_FUNDING_CONFIDENCE_RANGE } from '../../src/data/defaultAssumptions';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// v19: retired v18 at the feature/ibner merge. All 12 hashes moved, and they are
// PURE VALUE MOVEMENT — RESULT_METRICS is byte-for-byte unchanged across the
// whole range, so nothing was added, dropped or reordered in the export.
//
// ⚠ THIS GUARD SAW NOTHING OF THE RANGE'S ACTUAL SHAPE CHANGE. ReserveCohort
// gained registerSum/horizon/age/stepMultiplier/bookingBias and lost
// developmentFactor; ReserveDevelopmentState was deleted. All of it is outside
// RESULT_METRICS, so this guard is blind to it by construction — fifth time that
// has mattered. "Shape identity" here means the shape of the EXPORT, not of the
// model behind it.
// v20: retired v19 at the pool-scope aggregation audit. ALL 12 HASHES MOVED and
// PR-solo moving is NOT a leak here — the export gained an `Enrolments` column
// and renamed `Active Members` to `Members`, and a new row plus a relabel reach
// every configuration by construction. The solo hashes moved on SHAPE alone:
// value-identity reads 0 changed in all three solo configs and 0 at every line
// scope, with movement confined to 37 pool-scope membership fields in `tri`.
//
// The two columns are deliberate and are not duplicates. Members is the distinct
// roster; Enrolments is that roster summed per line (141 against 205 on a
// three-line book). Enrolments ships because it is the DIVISOR behind Member
// Satisfaction and Average Risk Quality — drop it and neither is
// reconstructable from the export; drop Members and the export reads 205 where
// every page reads 141, which is the divergence this closed.
// v21: retired v20 across seven commits, and ALL 12 HASHES WERE ALREADY MATCHING
// AT EVERY ONE OF THEM. This recapture changes no hash — it exists only so the
// version pair stays aligned with value-identity, which had a stale shape line to
// clear.
//
// ⚠ THE HASHES WERE CHECKED PER COMMIT ANYWAY, 84 in total (7 x 12), because the
// range is entirely display and diagnostic work on the Calculation Audit page —
// and a page that renders exported figures is exactly where a display fix could
// reach the export without anyone expecting it. It did not: every configuration
// at every commit is byte-identical.
//
// That is a stronger statement than "the endpoint is clean". A display change
// that broke and then repaired an export would show as clean at the endpoint and
// red in the middle; nothing here was red in the middle.
// v22: ALL 12 HASHES CHANGE, for the first time since the engine last moved.
// Claim-level development cession reaches every line and every config; there is
// no control here and none is expected. The null test is the mechanism switch —
// with DEVELOPMENT_CESSION_ENABLED false, all 12 match v21 byte for byte.
// v23: 12 hashes become 24 — this guard gained a SQUEEZED ARM. The 12 `def|`
// hashes are byte-identical to v22; the 12 `sqz|` hashes are new. Verified
// before capture, not after.
//
// v24: ALL 24 HASHES MOVE AND NO ENGINE VALUE DOES. RESULT_METRICS gained three
// columns and renamed two labels, so the workbook's values, labels and row set
// all changed while value-identity-check read 0 of 28,800 changed on both arms.
// That pair — every hash moving, every value holding — is the signature of an
// export-only change, and it is the only reading under which a 24-hash move is
// not alarming.
// v25: all 24 hashes move on a REMOVED COLUMN. shockLossAmount left
// RESULT_METRICS, so the workbook's row set changed while value-identity read 0
// changed of 28,500. Recaptured in the same commit rather than deferred to the
// next range: a guard left red for everyone is a guard people learn to skip, and
// this file's own history has the phantom "removed 300" line as the case study.
// v30: all 24 hashes moved. The developing subset is reselected as claims close,
// so the claim register's values change and every workbook that reads them
// changes with it. The SHAPE is unchanged — no column added, renamed or
// reordered — which is what this guard is for and what distinguishes this from
// v24, where the shape moved and no value did. See VALUE_IDENTITY_v30's note for
// the control that attributes the value change: closure forced off reproduces
// v29 bit for bit.
// v31: all 24 hashes moved, shape unchanged. The claim register's values change
// because the developing set is sized differently and the spill no longer
// reaches settled claims; no column was added, renamed or reordered. See
// VALUE_IDENTITY_v31's note for the three causes and how each was measured.
// v32: all 24 hashes moved. Which claims develop is redrawn every valuation, so
// the claim register's values change and every workbook reading them changes
// with it. Shape unchanged — no column added, renamed or reordered.
// v33: 12 of 24 moved — every GL-solo and every tri, while all 6 WC-solo and all
// 6 PR-solo stayed byte-identical. GL's occurrence id became per-member and
// closure hashes the id; the two untouched lines are what says the change did
// not leak past GL.
// v34: ALL 24 MOVED, shape unchanged — no column added, renamed or reordered.
// STARTING_CAPITAL_TO_PREMIUM was re-centred, the pre-game search accepts a
// different attempt, and a different past is simulated on every seed. A capture
// where some export held still would be the surprising one here.
//
// ⚠ AND THE SHAPE CLAIM IS MEASURED, NOT ASSERTED. dbcfed7 added
// rcEffectivenessApplied to the line result one commit earlier and this guard
// read 24 of 24 MATCH at that commit — so the field reaches no export, and the
// 24 hashes moving now carry no column change hidden inside them.
// v35: ALL 24 MOVED, AND THE SHAPE CHANGED — two columns added. The loss-ratio
// basis fix puts actualLossRatioPricingBasis and actualLossRatioRetainedPremium
// on the result and resultMetrics exports both, so every sheet gains two
// columns and every hash moves with them.
//
// ⚠ THE COLUMN ADDITION IS WHY 24 OF 24 MOVED, AND THAT IS THE WHOLE
// EXPLANATION. Read this capture together with the v35 value-identity capture,
// which measured 0 of 29,580 existing values changed. A hash guard cannot tell
// "two columns appended" from "every number changed"; the value capture can,
// and it says the second did not happen. Neither capture is sufficient alone
// here — that pairing is the argument.
// v36: ALL 24 MOVED, AND THE SHAPE CHANGED — one ROW removed. Underwriting
// Strictness is retired (above strictness 6 it sorted applicants on the
// member's true risk quality and kept the best 60%, which is exact selection
// on an attribute the player can no longer see), so its resultMetrics entry
// goes and every sheet loses that row.
//
// ⚠ THE DIFF WAS TAKEN RATHER THAN INFERRED, and it is two lines. One export
// (MAMC6EA4, WC-solo, default arm) rendered at the parent commit and at this
// one differs by exactly:
//
//   8d7   < Decisions,Underwriting Strictness,5.00,5.00,5.00,5.00,5.00
//   98d96 < Decisions,Underwriting Strictness,5.00,5.00,5.00,5.00,5.00
//
// — one row per sheet, nothing else, on a 180-line export. Read together with
// value-identity, which is GREEN across this change: no simulated value moved,
// which is what makes a 24-of-24 hash move safe to recapture. The pairing is
// the argument, exactly as at v35.
//
// ⚠ AND THE ENGINE PATH WAS CHECKED SEPARATELY, because retiring the slider
// deleted a branch inside simulateMemberMovement. The old code shuffled the
// candidate pool ONLY on the else branch, so a game above strictness 6
// consumed no shuffle; the shuffle is unconditional now. Every configuration
// here runs at the default of 5, which always took the else branch, so the
// RNG stream is untouched — and value-identity agreeing is the measurement
// that says so rather than the reasoning.
// v37: ALL 24 MOVED, ON VALUES THIS TIME RATHER THAN ON SHAPE. The departure
// rebuild changes WHICH members leave, so a different book is enrolled from
// year 1 and every export figure follows. No column was added or removed —
// the shape is identical to v36 and the row count is unchanged.
//
// ⚠ AND THAT IS THE OPPOSITE OF v36, WHICH IS WHY THE PAIR MATTERS. At v36
// all 24 moved and NO value changed (a retired decision row came out); here
// all 24 moved and 22,174 values changed with the shape held. A hash guard
// reports the same thing in both cases. value-identity v37 is what separates
// them, and its note records the confinement check: every changed field is
// downstream of the roster, nothing roster-independent moved, no NaN.
// v48: WC'S OPENING SURPLUS BAND RE-TRANSLATED ONTO ITS CURRENT J AND ITS PIN
// RE-SOLVED WITH IT. EXACTLY 12 OF 24 MOVED — WC-solo on all three seeds and tri
// on all three, in BOTH arms. GL-SOLO AND PR-SOLO ARE BYTE-IDENTICAL, all 12 of
// them, and that is the leak check and the strongest available statement of
// scope: the band, the pin and the frozen J are per-line literals, WC's were the
// only ones touched, and nothing reached the other two lines. No column was
// added or removed.
//
// ⚠ THE SPLIT NEEDED NO INTERPRETATION, which is the case for keeping a guard
// whose unit is the whole export. The changed set is exactly {WC-solo, tri} and
// the unchanged set is exactly {GL-solo, PR-solo} — a partition along the line
// that was edited, with nothing on the wrong side of it. value-identity v48
// reports the same change as 2,084 fields on the capital chain but is
// POOL-LEVEL, so it cannot say which LINE moved; this one can, and does.
//
// v47: GL'S TRIANGLE CONTRACTION RE-SOLVED (A +6.44%, closing a 6%
// mean-preservation failure). EXACTLY 6 OF 12 MOVED — GL-solo on all three seeds
// and tri on all three. WC-SOLO AND PR-SOLO ARE BYTE-IDENTICAL. This is the
// MIRROR IMAGE of v46, where WC moved and GL did not, and the pair is worth
// reading together: the same guard proved the WC year factor did not reach GL,
// and now proves the GL contraction does not reach WC. Neither claim is argued.
//
// v46: WC'S AGGREGATE LOSS VOLATILITY RAISED TO 0.30 via a shared year factor.
// EXACTLY 6 OF 12 CONFIGURATIONS MOVED — WC-solo on all three seeds and tri on
// all three. GL-SOLO AND PR-SOLO ARE BYTE-IDENTICAL, which is the leak check and
// the strongest available statement of scope: the factor is drawn on WC's own
// RNG label and is NOT the shared gPool, so GL keeps its own year factor
// untouched and nothing reaches Property at all. Had the change consumed gPool
// instead — the cheaper implementation — GL-solo would necessarily have moved,
// and these six identical hashes are what proves it did not.
//
// v45: WC TOOK A SUPPLIED CLF CURVE, and the surplus limb was re-solved behind
// it. 12 of 24 exports moved, against all 24 at v44 — and the SPLIT IS EXACT,
// which is the isolation claim holding at the export level rather than being
// argued for. WC-solo 6 of 6 changed, tri (all three lines) 6 of 6 changed,
// GL-solo 0 of 6, PR-solo 0 of 6. Every export that moved contains WC and every
// export that did not contains no WC. Nothing leaked sideways. GL's and
// Property's per-band label errors are bit-identical across the swap (GL -9.4 /
// -9.0 / -8.0), and ending surplus at Expected is bit-identical on all three
// lines, so what moved moved through reserveMarginCLF on WC alone.
//
// v44: WC'S CLF TABLE RE-DERIVED AT THE SMALL BAND, so the label is honest for
// the shipped default's frozen ~62-member book.
//
// ⚠ ALL 24 MOVED AND THAT IS MORE THAN THE CHANGE ITSELF WARRANTS, WHICH IS
// WORTH SAYING BECAUSE value-identity MOVED ONLY 3,948 OF 31,200 FIELDS on the
// same commit. These exports are hashes over whole workbooks: a single moved
// cell in a shared summary re-hashes the sheet, so this guard cannot express
// "WC only". value-identity is the instrument that can, and it says the movement
// is confined to the fields that read the table — fundingGap and
// capitalFundingGap lead its list.
//
// ⚠ SO GL-SOLO AND PR-SOLO MOVING IS NOT A LEAK, AND THE PROOF IS NEXT DOOR
// rather than here. Read them together: RED here plus a narrow, named field set
// there is the expected signature of a constant that only some code paths
// consult. At all-defaults fundingAtExpected pins CLF to 1.000 and the table is
// never read at all.
//
// v43: ALL 24 MOVED. NO NEW BUSINESS AS THE DEFAULT APPETITE — intake stops on
// every line in every configuration, so no solo game can be exempt.
//
// ONE CAPTURE FOR FOUR COMMITS, AND ONLY ONE OF THEM MOVES A NUMBER:
//   dab4d62  save-round-trip-check's controls made deterministic  (diagnostic only)
//   81e68da  newBusinessAppetite defaults to NO_NEW_BUSINESS      (the engine change)
//   9c5e18d  the CLF re-derivation measured and declined          (two records only)
//   this one recapture
//
// ⚠ AND THE OPENING POSITION IS UNCHANGED, WHICH IS WHAT SEPARATES THIS CAPTURE
// FROM v42's. That one moved every export through the OPENING — a frozen roster
// and a re-solved pin on all three lines. This one moves them through the PLAYED
// YEARS only: the pre-game is frozen structurally, so the appetite default
// cannot reach it, and the year-1 book is identical member for member. A
// reader diffing two exports across this pair should expect year 1 to agree and
// the divergence to open from year 2.
//
// v42: ALL 24 MOVED, AND AGAIN THERE IS NO CONTROL — for the same reason as
// v41 and one more. The pre-game roster is frozen (no joins, departures or
// declines in the ten pre-game years), so the opening book every export is
// built from is now the starting enrolment rather than ten years of accumulated
// intake. That reaches every line in every configuration by construction.
//
// AND STARTING_CAPITAL_TO_PREMIUM was re-solved on ALL THREE LINES behind it —
// WC 0.2503 -> 0.3254, GL 0.1418 -> 0.2027, Property 0.6231 -> 0.5452 — which
// on its own moves every opening position. Property has never moved in a
// previous pin re-solve and it moves here, so it cannot serve as the control it
// served as at v40.
//
// ⚠ THE TWO CANNOT BE SEPARATED IN THIS CAPTURE AND THAT IS NOT AN OVERSIGHT.
// Freezing the roster is what put the pin out of centre (-6.1 / -6.3 / +4.0 SE
// on opening-centring-check), so shipping the freeze without the re-solve would
// ship a red gate. See value-identity-check's matching v42 note.
//
// v41: ALL 24 MOVED, AND THERE IS NO CONTROL THIS TIME. Voluntary departures
// were switched off (VOLUNTARY_DEPARTURES_ENABLED = false), so the only way out
// of the pool is a renewal decline.
//
// ⚠ THE ABSENCE OF A CONTROL IS ITSELF THE EXPECTED RESULT, WHICH IS NOT THE
// USUAL SITUATION IN THIS FILE. v39 held six exports and v40 held the three
// Property-solo ones, and in both cases the line that did not move was the line
// the change did not reach. Nothing is exempt here: departures ran on every
// line, in every solo game, and — because priorHistoryEngine plays ten pre-game
// years through the same processYear — in the pre-game that builds every
// opening position too. A Property-solo export holding would have been the
// finding, not the control.
//
// Property has no rated members and therefore no adverse SELECTION, but the
// departure COUNT never depended on selection: it is book x (1 - retentionProb)
// and Property paid it like everything else. That distinction is exactly what
// the count/selection split in memberDeparture.ts's header describes, and this
// capture is where it becomes visible.
//
// v40: ALL 24 MOVED. STARTING_CAPITAL_TO_PREMIUM was re-solved (WC 0.3250 ->
// 0.2503, GL 0.2062 -> 0.1418), which changes which pre-game attempt the band
// accepts and therefore the whole opening position every export is built from.
//
// ⚠ AND THE SIX THAT HELD ARE THE CONTROL AGAIN, ON A DIFFERENT LINE. Every
// PROPERTY-SOLO export is bit-identical across the change, both arms, all three
// seeds. Property's pin is the one that was NOT re-solved — it read -0.032
// against a 0.143 tolerance and was left alone — and in a Property-solo game no
// other line's opening exists to perturb it. So the per-line pin behaves per
// line, exactly as the constant claims.
//
// That is the same shape as v39, where the six GL-solo exports held because GL's
// curve was untouched. Two consecutive captures have now carried a bit-identical
// subset that names the untouched thing, which is worth more than the eighteen
// diffs each time: it bounds the change from the outside rather than arguing
// about it from the inside.
//
// ⚠ I PREDICTED THE OPPOSITE AND WAS WRONG, recorded because the reasoning is a
// trap worth marking. The first draft of this note said PR-solo would move
// anyway, on the grounds that Property shares a pool-level cash split and starts
// from an instanceGenerator opening whose other lines moved. In a SOLO
// configuration there are no other lines — that is what solo means — so neither
// half applied. The structural argument at value-identity v40 stands on its own
// (two read sites, both opening-position constructors, none in simulationEngine),
// but it did not need to: the control was there to be measured.
// v39: 18 OF 24 MOVED, AND THE SIX THAT DID NOT ARE THE CONTROL.
// The CLF tables were re-derived. Every WC-solo, every Property-solo and every
// tri export moved, in both arms. ALL SIX GL-SOLO EXPORTS MATCH BIT-FOR-BIT.
//
// That is not luck and it is worth more than the 18 diffs. GL prices off
// GL_SUPPLIED, a real-pool curve the re-derivation deliberately did not touch,
// and GL's 90% stop (1.5020, the reserve risk margin) is therefore unchanged
// too. GL_DERIVED moved a long way — its 99th stop went 6.5251 -> 1.4523 — and
// it is exported from clfTables.ts, so if anything on the export path were
// reading the derived curve instead of the supplied one, these six would have
// moved. They did not. The only consumer of GL_DERIVED is
// gl-supplied-clf-check.ts, exactly as its comment claims.
//
// So this capture carries its own negative control: a table change that reaches
// two lines and provably does not reach the third.
// v48 was retired (to v49) by a SHAPE CHANGE AND A RENAME, AND BY NO VALUE AT
// ALL — which is the whole of what the diff shows and is why it was safe to
// recapture. All 24 exports moved; dumped at full stored precision on both
// sides and compared line for line, the difference on every sheet is exactly:
//
//   1. ONE ADDED ROW, `Net Incurred Loss (the loss-ratio numerator)`, under
//      Losses. RESULT_METRICS carried netUltimateLoss and no netIncurredLoss,
//      while all three actual loss ratios divide the latter — so the workbook
//      could not reproduce its own ratios. Measured before the fix: the loss
//      shown over the denominator shown missed the ratio shown by 32.7 to 40.1
//      percentage points across five years, and by a mean of 35.3pp over 60
//      pool-years. After it, the division reproduces to six decimal places.
//   2. ONE RENAMED LABEL, `Actual Loss Ratio (pricing basis)` ->
//      `... (pricing basis — premium + admin expense)`, so the row names its
//      own denominator. ⚠ ITS VALUES ARE BYTE-IDENTICAL ON BOTH SIDES —
//      1.1154327323013637 before and after — which is the evidence that this
//      recapture carries no engine movement hiding behind a shape change.
//
// Nothing else differs: 356 lines became 360, and the four new lines are the
// added row on the Pool sheet and on each of the three line sheets.

// v50 was retired (to v51) by THREE ADDED ROWS AND NO VALUE AT ALL.
// RESULT_METRICS gained `retainedCoverMargin`, `poolLayerLossRatio` and
// `totalLossRatioGross`; all 24 exports moved because every sheet gained three
// lines. ⚠ THAT NO VALUE MOVED IS NOT ASSERTED HERE BUT PROVED NEXT DOOR:
// value-identity-check HOLDS across its 150 instances on the same commit, and
// it covers every computed value, so an export built from those values cannot
// have moved one. The default game places the whole tower, so
// retainedCoverMargin reads $0 in every captured export — the row is there for
// the games where it is the explanation.

// ⚠ v51 -> v52: THE PROPERTY MERGE. All 24 exports moved, and THEY DID NOT ALL
// MOVE FOR THE SAME REASON — which is the distinction this guard cannot draw on
// its own and must be read with value-identity v50 to draw at all.
//   WC-solo, GL-solo (6 of 24)   SHAPE ONLY. Every value in these two
//       configurations is BIT-IDENTICAL across the merge — value-identity
//       reports 0 of 5970 and 0 of 6000 moved. The hash moves because the
//       workbook gained three rows (Retained Cover Margin and the two loss
//       ratios) and an Event column, and lost two (Shock Loss Incurred,
//       Catastrophe Factor). Not one number on either line changed.
//   PR-solo, tri (18 of 24)      SHAPE AND VALUE. Property's frequency and
//       severity recalibration moves 69.8% of PR-solo's values.
// A recapture that could not say which of those two things happened would be
// the blank cheque this file's header warns about. It can, so it is not.
// ⚠ v52 -> v53: THE INVESTMENT RETURN CUT. All 24 exports move, and unlike v52
// they ALL move for the SAME reason and it is a VALUE reason, not a shape one:
// no row is added, removed or renamed by this change. Every workbook carries
// investment income, invested assets, surplus and the funding figures derived
// from them, and INVESTMENT_RETURN_SCALE moves all of those on every line of
// every configuration.
//
// ⚠ AND THE CHARGES IN THESE WORKBOOKS MOVE TOO, WHICH IS NOT PRICING. These
// are free-running games, so they go through runLinePreGame's acceptance search,
// which selects a past on ENDING SURPLUS / premium — a quantity that contains
// investment income. A different rate can accept a different past, and the
// opening roster changes with it. value-identity v51's note carries the
// isolating test: replayed from an IDENTICAL past, charges, pool premium and
// membership are bit-identical in 24 of 24 games while investment income differs
// in 24 of 24. Read the two captures together, as v52 said to.
// ⚠ v53 -> v54: THE CATASTROPHE CAPITAL TERM AND THE COMMON OPENING MULTIPLE.
// All 24 move, for VALUE reasons only — no row is added, removed or renamed.
// Every workbook carries surplus, funding and capital-adequacy figures, and the
// opening book itself re-rolled because the acceptance band changed. Read with
// value-identity v52, whose note carries the isolating test and the correction
// to b9d797e's -7.7%.
// ⚠ v54 -> v55: ZERO RISK LOAD AND THE PIN THAT FOLLOWED IT. All 24 move, for
// VALUE reasons only — no row added, removed or renamed. Every workbook carries
// reinsurance cost and the member charge, and the opening book re-rolled because
// the pin moved. Read with value-identity v53, whose note carries the measured
// reason declining still wins.
// ⚠ v55 -> v56: THE feature/uw-decisions MERGE, numbered above both parents
// (the branches' numbering had collided). All 24 move, for VALUE reasons only —
// no row added, removed or renamed. Read with value-identity v54, whose note
// carries the full list of what each side contributes and the record that the
// opening pin was re-solved and held.
// ⚠ v56 -> v57: THE PUBLISHED METRIC LIST CHANGED, so every workbook does.
// RESULT_METRICS lost six Membership rows — activeMembers, enrolmentCount,
// newMembers, withdrawnMembers, memberRetentionRate and averageRiskQuality —
// and kept memberSatisfaction and activeExposure. No VALUE moved: value-identity
// holds bit-exactly across this, because the engine still computes every one of
// those fields and this only stops publishing them. What changed is which
// columns exist.
//
// ⚠ averageRiskQuality IS THE ONE TO NOTICE. Risk quality is unobservable by
// design and surface-privacy-check exists to keep a member's score from the
// player; the POOL AVERAGE of it was in this workbook the whole time. The gate
// now refuses the expression instead of allowing it.
// ⚠ v58 -> v59: THE SET OPENING. Values move, the column list does not. The
// pre-game search, the opening pin and its band are gone; accident years older
// than PRIOR_HISTORY_YEARS are bulk cohorts held NET at expected ultimate x the
// unpaid share at their age, over each pattern's full length, and opening
// surplus is 2.28 x the line's own required capital. Every workbook re-rolls
// because the opening balance sheet it starts from is a different one — WC
// carries 37 accident years where it carried 13.5. See value-identity v56 for
// the field-level reading; this capture is the same move seen through the
// published workbook.
// ⚠ v59 -> v60: FIVE PRIOR YEARS. Values move, the column list does not. The
// pre-game now plays PRIOR_HISTORY_YEARS accident years rather than a fixed
// ten, so every workbook starts from a different opening balance sheet. See
// value-identity v58 for the field-level reading and for the control showing
// the new rate stack moved none of it.
// ⚠ v60 -> v61: THE REINSURANCE PRICE AND THE BULK-YEAR CESSION. Values move,
// the column list does not. See value-identity v59.
// v62: THE NEW RATE STACK, ON. ALL 24 EXPORTS MOVED, AND ALL 24 WERE EXPECTED
// TO — every export in this guard carries priced figures, in both the default
// and the squeezed arm, on all three solo lines and the tri-line pool. An
// export that had NOT moved would have been the finding here. The movement is
// the charge: WC's opening rate goes 2.859 -> 6.177, GL 5.357 -> 8.398,
// Property 0.284 -> 0.396. Losses and reserves are untouched; see
// VALUE_IDENTITY's v60 note for the field-level attribution.
// v63: THE GL POOL LIMIT AND THE PRE-GAME FUNDING LEVEL. All 24 exports move,
// and all 24 were expected to: every one carries surplus, which moves on all
// three lines through the pre-game's cash/invested split, and the GL and
// tri-line exports carry the capped GL loss as well. See VALUE_IDENTITY's v61
// note for the field-level attribution.
// v64: THE HOST'S DEVELOPMENT %, AND THE SIGN CONVENTION. All 24 exports move.
//
// ⚠ AT 0% THE ENGINE IS INERT AND THIS WAS ISOLATED RATHER THAN ASSUMED. With
// the development overridden to zero the exports still differed — so the two
// development rows' sign flip was reverted as well, and at 0% with the old
// signs all 24 came back BYTE-IDENTICAL to v63. The engine contributes
// nothing at 0%; the whole of the remaining move is the sign convention, and
// it is a deliberate display change made in the same commit so no reader ever
// meets two opposite signs for one event.
// v65: LOSS ENGINE COMMIT 3a — THE NEW ENGINE, PERMANENT, ONE BOOK PER LINE.
// All 24 exports move, and all 24 were expected to: every one carries losses,
// reserves, the rate and surplus, which the engine switch moves on every line
// (see VALUE_IDENTITY's v63 note for the field-level attribution). The results
// sheet also LOSES three rows — member satisfaction, risk control % and risk
// control investment — which are hidden with MEMBER_LEVEL and RISK_CONTROL
// off. That is a presentation change made in the same commit.
//
// ⚠ THE OLD ENGINE STILL REPRODUCES v64 BYTE FOR BYTE: run with --import
// ./scripts/tools/engine-mode/legacy-engine.ts against v64, all 24 identical.
// Checked before the recapture, not claimed.
// (Commit 3b removed legacy-engine.ts with the old shocks; the old engine is
// reproducible now only from the legacy-engine branch.)
// v66: THE RESULTS NARRATIVE NAMES AN EVENT THAT COST MONEY WITHOUT A CLAIM.
// 22 of 24 exports move, and in every one of them ONLY the "Events This Year"
// row moved — 108 lines across the shown and raw renderings, diffed as text
// with GUARD_TEXT_DIR on both sides, and not one line elsewhere. Where it read
// "None" it now names the new engine's uplift-only events, e.g. "Economic
// Recession: +$3,136,648 losses" and "Economic Inflation: +$1,...": their A
// raised the year's ordinary losses by exact attributed dollars and brought no
// claim, and the old filter dropped any event without a claim. The two that did
// not move are the configurations whose years fired nothing of the kind.
// 3b is value-neutral: v66 holds unchanged across it.
// v67: LOSS ENGINE COMMIT 4a — ONE REINSURANCE PACKAGE PER LINE. All 24
// exports move. The control ran first: 3b (88d1e6e), in its own worktree,
// reproduced v66 24 of 24; then both sides were diffed as text with
// GUARD_TEXT_DIR. Two causes, nothing else:
//   - THE PLACEMENT CODE is the package id: "L1+L2+L3" becomes "$9M xs $1M"
//     on WC and GL, "L1" becomes "$20M xs $5M" on Property.
//   - THE VALUES of the default package, exactly as v64 of the value baseline
//     records them: GL's reinsurance cost (673 345 -> 402 266 in year 1),
//     Property's (7 511 174 -> 1 031 666), the catastrophe year's recovery
//     (109 448 263 -> 15 000 000), and the reserves, rates, ratios and
//     surplus that follow.
// v68: LOSS ENGINE COMMIT 4b — TEN WORLDS. All 24 exports move. This guard now
// plays each game as the app does — ten worlds, the export built from their
// AVERAGE — so it guards the workbook a player downloads. The control ran
// first: 4a (d113666), in its own worktree, reproduced v67 24 of 24; then both
// sides were diffed as text with GUARD_TEXT_DIR. Three causes, nothing else:
//   - THE VALUES are the average across the ten worlds: every dollar figure,
//     and every ratio recomputed from the averaged parts (worlds-check).
//   - THE EVENTS are every world's, each said once with the worlds it fired in:
//     "Events This Year" reads e.g. "Nuclear Verdict (in 1 of 10 worlds): 0.1
//     claims, $2,500,000", the averaged claim count to one place.
//   - THE SHOCK EVENTS SHEET gains a Worlds column ("2 of 10"), lists events
//     from every world, and states claim counts to two places.
// v69: THE AVERAGED LEDGER AVERAGES ITS PAID SERIES. 4b averaged the worlds'
// ultimates but kept world 1's paid and gross paid, and the pure premium reads
// paid — so from year 2 every rate was struck partly on one world's history.
// All 24 exports move, for that one cause. The control ran first: the 4b
// merge (cc20263), in its own worktree, reproduced v68 24 of 24; then both
// sides were diffed cell by cell. No row is added or removed; year 1 never
// moves (the opening every world shares is its own average); in every export
// the first year to move is year 2, where the rate moves, and every later
// figure follows from the rate — e.g. ZZTEST99 three lines, GL's rate per $100
// in year 4 3.75 -> 4.09, Property's 0.22 -> 0.24.
// v70: THE SOLO SHOCK SCHEDULE. A solo game now draws its schedule once, at its
// start, by the host's Randomise rule on its own stream, and every world fires
// it; this guard builds its games as the app does (openSoloInstance). All 24
// exports move, for that one cause. The control ran first: the averaging fix
// (729a714), in its own worktree, reproduced v69 24 of 24; then both sides were
// diffed cell by cell, the Shock Events sheet read for each year's events:
//   - THE EVENTS are the drawn schedule's and only those, each "in 10 of 10
//     worlds" — e.g. ZZTEST99, Winterstorm in year 3 and Economic Recession in
//     year 4 — where each world had drawn its own by probability ("in 1 of 10
//     worlds", several a year). A single line's export lists the scheduled
//     events that touch its line; the three-line export lists them all.
//   - EVERY EXPORT MOVES FROM YEAR 1, and no figure moves before its events do:
//     the rule never schedules year 1, and the old timing had fired something
//     in some world's year 1 in all 24 (Investment Loss on ZZTEST99 WC, which
//     the WC events row does not list but the Shock Events sheet does).
//   - PRICING DID NOT MOVE: all 696 year-1 rate, pure premium, expected-ceded and
//     reinsurance cost cells are unchanged — pricing reads the catalogue's
//     probabilities, never the schedule. Later years' rates move with the
//     history the different events left.
// No row is added or removed outside the Shock Events sheet, which lists fewer.
// v71: BULK COHORTS OPEN AT THEIR OWN AGE — year 1 had paid them two years'
// worth (see VALUE_IDENTITY_v65). All 24 exports move. The control ran first:
// 1431cd7, in its own worktree, reproduced v70 24 of 24; then both sides were
// diffed row by row. No row or sheet added or removed, and none of the 1,320
// rate, premium, admin, reinsurance and exposure cells moved. The rows that
// move are the payment and what follows it: Net Paid Losses; Beginning and
// Ending Net Reserve, Expected Net Unpaid Loss, Indicated Net Reserve at
// Confidence, Reserve Risk Margin Needed, Total Liabilities; Invested Assets,
// Investments, Total Assets, Cash (16 sheets), Investment Income and Return
// Rate; Prior-Year Development, Net Incurred Loss and the loss and combined
// ratios; Net Income, Surplus and the capital ratios — and Excess Capital
// Status on 2 sheets, where the ratio crossed a band.
// v72: A REGIONAL EVENT'S REGION IS RESOLVED ONCE, WITH THE SCHEDULE, so every
// world's earthquake strikes the same region; its size is still each world's.
// 16 of 24 exports move — exactly the 16 a regional event touches: MAMC6EA4's
// four (Earthquake, year 2, North — WC, GL and Property — and Winterstorm,
// year 4, South), and the Property and three-line exports of 6KA6WGLJ and
// ZZTEST99 (Winterstorm, year 3, Central); their WC and GL exports, which no
// regional event touches, hold. The control ran first: 7544361 reproduced v71
// 24 of 24; then both sides were diffed cell by cell. No row is added or
// removed; nothing moves before the regional event's year; and every region an
// export names — the Events row and the Shock Events sheet alike — is the
// schedule's, where before the headline named one world's and the sheet
// another's. What follows is the region's exposure share and the losses on it.
// v73: LOSS ADJUSTMENT EXPENSE IS BOOKED (see VALUE_IDENTITY_v66). All 24
// exports move. The control ran first: e8333a5 reproduced v72 24 of 24; then
// both sides were diffed row by row, by label. FOUR ROWS ADDED on every sheet:
// Loss Adjustment Expenses Incurred (ALAE + ULAE), Loss Adjustment Expenses
// Paid, Loss Expense Reserves, Actual LAE Ratio; none removed. The rows that
// move: the combined ratio, net income, total liabilities, total assets and
// the investments and their income, surplus and the capital ratios (Excess
// Capital Status on 12 sheets), cash on 32. Never moved: net incurred loss,
// paid losses, reserves, development, pure premium, every rate, admin and
// reinsurance row.
// v74: ROUTINE LARGE LOSSES ON (Prompt A commit 1; see VALUE_IDENTITY_v68).
// All 24 exports move. The control ran first: 21e96e7 reproduced v73 24 of 24;
// both sides diffed row by row, by label. No row added or removed; 60 rows
// move, every one a loss, premium, reserve, ratio, capital or balance-sheet
// line downstream of the routine claims: the losses and their LAE, reinsurance
// cost and recovery (current year and prior-year development), the pure
// premiums and rates, reserves and the margin, income, surplus and the ratios.
// Never moved: admin expense, assessments, dividends, the rate level index and
// written exposure.
// v75: PROPERTY OPENS ON ITS FULL REQUIREMENT (Prompt A commit 3; see
// VALUE_IDENTITY_v69). The control ran first: 4e44465 reproduced v74 24 of 24.
// 12 of 24 exports move — exactly those that carry Property — and 16 rows in
// them, none added or removed: surplus (beginning, ending, from income), cash,
// invested assets and investments, investment income and its return rate, net
// income, total assets, and the capital rows (excess surplus, ratio, status).
// No loss, premium, rate, reserve or cession row moved.
// v76: THE OPENING HOLDS TEN YEARS AT 2x, AND THE PRE-GAME HAS YEARS BEHIND IT
// (Prompt A commit 2; see VALUE_IDENTITY_v70). The control ran first: 8a9db53
// reproduced v75 24 of 24. All 24 exports move, no row added or removed: the
// reserves and what they drive (beginning and ending net reserve, paid losses,
// prior-year development, LAE and its reserve, the margin and indicated
// reserve, net incurred and the loss, LAE and combined ratios), the surplus
// and what it holds and earns (investments, cash, investment income, net
// income, the capital rows). Never moved: every rate, pure premium, premium,
// admin, reinsurance cost and expected-ceded row.
// v77: FOUR REGIONS (book units commit 1; see VALUE_IDENTITY_v71). The control
// ran first: 8c370a9 reproduced v76 24 of 24. All 24 exports move, no row
// added or removed: expected loss and the pure premium and rates struck from
// it; and where a regional event fired, the region it strikes (the Shock
// Events sheet: the same Winterstorm now strikes South, not Central), the
// share its A reaches, and the losses, reserves and surplus downstream.
// v78: ORDINARY LOSSES FROM BOOK UNITS (book units commit 3; see
// VALUE_IDENTITY_v72). The control ran first: b1142b1 reproduced v77 24 of 24.
// All 24 exports move, no row added or removed: exposure and what is struck
// on it, the losses drawn on the units, and the reserves, surplus and ratios
// downstream.
// v79: LARGE LOSSES ON BOOK UNITS (book units commit 5; see
// VALUE_IDENTITY_v73). The control ran first: caea33d reproduced v78 24 of 24.
// All 24 exports move, no row added or removed: expected loss and the rates
// struck from it, the large losses drawn on the units, and the reserves,
// surplus and ratios downstream.
// v80: FUNDING TABLES ON THE NEW ENGINE (see VALUE_IDENTITY_v74). The control
// ran first: 33fdde8 reproduced v79 24 of 24. All 24 exports move, no row added
// or removed: the opening surplus and capital set on the new 90% stop, what
// surplus earns, the pre-game's rates at the 14% cushion, and the funding
// confidence the pre-game years record (now what 1.14 amounts to on the table).
// v81: DEVELOPMENT SPEED (see VALUE_IDENTITY_v75). The control ran first:
// da5a3e5 reproduced v80 24 of 24. 18 of 24 move — every WC-solo, GL-solo and
// three-line export, no row added or removed — and all 6 PR-solo exports are
// byte-identical, because Property stays at 1.0.
// v82: THE FUNDING TABLES WIRED (see VALUE_IDENTITY_v76). The control ran
// first: fecbb08 reproduced v81 24 of 24. All 24 move, no row added or
// removed: every line's ordinary losses are drawn at its own BaselineCV and
// every line opens at $35M, Property included.
// v83: STABLE-SCENARIOS BLOCK A (see VALUE_IDENTITY_v77). The control ran
// first: 061b476 reproduced v82 24 of 24. All 24 move, no row added or
// removed, and each moved at commits 1, 2 and 3 in turn; commit 4 moved none.
// v84: STABLE-SCENARIOS BLOCK B (see VALUE_IDENTITY_v78). The control ran
// first: ab87580 reproduced v83 24 of 24. All 24 move, no row added or
// removed, and each moved at commits 5, 6 and 7 in turn.
// v85: STABLE-SCENARIOS BLOCK C (see VALUE_IDENTITY_v79). The control ran
// first: 330c525 reproduced v84 24 of 24. All 24 move, and each moved at every
// commit in turn except the give-back fix (e6e0e93), which moved none. Unlike
// the value harness this guard plays solo games through the worlds, so the
// shocks-off switch (58cd3b9) and the hundred worlds (b3011df) move it too;
// commit 11 moves the claims workbook (Enrolled, Gross Paid) and the labels.
// v86: THE EXPECTATION FOLLOWS THE GAME'S SHOCKS, AND THE COVERS WITH IT. The
// control ran first: d9ccbc6 reproduced v85 24 of 24. All 24 move, and each
// moved at both commits in turn: bdf2ec7 (a solo game's expectation, the
// stop's attachment and every cover's price on the ordinary year) and ad14ec7
// (while shocks are off, None the default for players and the prior board).
// No file added or removed. VALUE_IDENTITY_v79 holds at both: its harness runs
// bare instances, on the catalogue, where the shocks stay on.
// v87: THE LABEL ONLY. "Net Ultimate Loss + LAE" becomes "Net Ultimate Loss,
// as booked (excl. LAE)" — the figure is unchanged and carries no LAE. The
// control ran first: 8f367f4 reproduced v86 24 of 24. All 24 move, and each
// file is the control's with that row's label replaced, nothing else (120
// rows). No file added or removed. VALUE_IDENTITY_v79 holds.
// v88: THE UNDERWRITING LANDING (see VALUE_IDENTITY_v80). The control ran
// first: 1632ab4 reproduced v87 24 of 24. No file added or removed. The
// underwriting commit moved all 24: in each, 119 of 166 rows — exposure no
// longer flat (the default writes 5% new business a year) and every row that
// follows it; the export carries no decision rows for underwriting. The
// catastrophe-capital commit moved the 12 exports with Property in them
// (PR-solo and tri): 4 rows each and nothing else — Reserve Risk Margin
// Needed, Excess Available Surplus, Excess Capital Ratio and Excess Capital
// Status (MAMC6EA4 year 1: required $38.92M -> $1.19M, Deficient -> Strong,
// every year). The probes commit moved nothing.
// v89: THE HISTORY LANDING (see VALUE_IDENTITY_v81). The control ran first:
// 1dd0118 reproduced v88 24 of 24. No file added or removed. Each commit
// against the one before:
//   the history commit, all 24, 33 rows each: the reserves (beginning and
//     ending net, expected net unpaid, indicated at confidence, loss expense
//     reserves), paid losses and LAE, prior-year development, the loss, LAE
//     and combined ratios, invested assets, investment income, net income,
//     surplus and capital (6KA6WGLJ GL year 1 beginning net reserve $45.41M
//     -> $42.21M). Year-1 beginning surplus unchanged.
//   the cash cap, 18 of 24, up to 14 rows: beginning cash and the invested
//     assets, investment income, surplus and capital rows that follow.
//   the book's-risk fix, $10M and $12.5M, all 24, the same 14 rows each.
//   No rate or premium row moves in any of them.
// v90: THE POLICY-YEAR LANDING (see VALUE_IDENTITY_v82). The control ran
// first: 96fe2a2 reproduced v89 24 of 24. No file added or removed. All 24
// differ at head. Each commit against the one before: the 2027 policy year,
// the investment income credit, admin trends, the simulated pre-game merge
// and ALAE by year each move all 24; the credit fix moves 4 (GL-solo and
// tri); Property $15M and $17.5M each move the 12 with Property in them
// (PR-solo and tri). The memo, Model tab, credit floor, driver and gate
// commits move none.
// v91: THE RESERVE-INFLATION LANDING (see VALUE_IDENTITY_v83). The control ran
// first: 91559fd reproduced v90 24 of 24. No file added or removed. All 24
// differ at head. Each commit against the one before: reserve inflation, the
// opening, the credit off at 5%, the admin overrun, and the per-line profit
// and contingency, priced years and capital each move all 24; the probes,
// panel-driver, audit-row, inflation-routing and gate commits move none.
// v92: THE SHOCKS PLAY-TEST LANDING, OWED (see VALUE_IDENTITY_v84). The control
// is multiplayer 19b6f17, captured here: all 24 differ from v91, the landing's
// own movement. No file added or removed. 3fdae5e and a4a841b (the owed-checks
// fixes and restatements) each reproduce the control 24 of 24.
// v93: THE SIMPLE UNDERWRITING LANDING (see VALUE_IDENTITY_v85). The control ran
// first: multiplayer ee1ea6c reproduced v92 24 of 24. No file added or removed.
// All 24 differ at head, and in every one only VALUES move: each export parsed
// as CSV has the same rows, in the same order, under the same labels, with the
// same number of columns as the control's (GUARD_TEXT_DIR on both sides). The
// values move with exposure and member risk, attributed in VALUE_IDENTITY_v85.
// v94: THE ADVERSE-DEVELOPMENT LANDING (see VALUE_IDENTITY_v86), on
// multiplayer ebc3b4a, which reproduces v93 here 24 of 24. All 24 move; with
// reserve inflation restored and ADVERSE_DEVELOPMENT off all 24 are
// byte-identical to the control again. Each switch alone moves all 24. These
// are single player games (openSoloInstance), so every line is Off and no
// level is drawn: adverse development's whole effect here is that the host's
// prior-development percentages, which single player played at their defaults
// (WC 3%, GL 10%, Property -2%), are retired — single player's older years no
// longer develop at all. No file added or removed.
// v95: THE ANNUAL STATEMENT WORKBOOK JOINS THE GUARD. Its 24 exports are added
// under `stmt|...` keys, the same arms, seeds and configurations, hashed the
// same two ways; NONE of the 24 Results-workbook hashes moved — all 24 are
// byte-identical to v94, so the template statement leaked nothing into the
// Results export. No other key added or removed.
// v96: THE STATEMENT'S BORDERS. The Annual Statement file is now written with
// exceljs, with every cell's border copied from the template, and its hash now
// carries those borders (readBorders). All 24 `stmt|...` keys move; all 24
// Results-workbook keys are byte-identical to v95. Text-diffed (GUARD_TEXT_DIR
// against multiplayer 38628e4): apart from the borders, both CSV renderings of
// all 24 files are identical except for three things. The used range now starts
// at B2, where the first cell is, rather than A1; every cell keeps its address.
// The year-ends display as 12/31/26, not 12-31-26: "mm-dd-yy" is now written as
// Excel's built-in format 14, which is what the template's own date cells carry.
// And each sheet has one more row, 156: the template's last row (157), blank,
// which carries the Net block's closing line. No key added or removed.
// v97: THE STATEMENT'S BLANKS FILLED. All 24 `stmt|...` keys move; all 24
// Results-workbook keys are byte-identical to v96, and every statement file's
// borders are identical. Text-diffed row by row (GUARD_TEXT_DIR against
// multiplayer cf8e9c1): the Contributions' Written Premium (each program year's
// own), Reserve Changes and Net Reported in both claim groups (the newly arising
// / previously reported split), and Underwriting — every row on the single-line
// and WC+GL pools' sheets, and Retained % and the Prior column's change rows on
// line sheets. As displayed, Payments, Change in IBNR and Total Net Incurred are
// identical in all 24; in the full-precision rendering they differ by at most
// 7.3e-11 (thousands of dollars) — the split is now summed accident year by
// accident year rather than column by column, which reorders the additions.
// v98: THE v2 TEMPLATE — ALL YEARS. All 24 `stmt|...` keys move; all 24
// Results-workbook keys are byte-identical to v97. Text-diffed against the code at
// 2107e9d (GUARD_TEXT_DIR), every moved line is one of three things. One blank
// row fewer after each sheet's Contributions Written Premium (v2's spacing). Column
// I added: 4,560 lines gain their All Years SUM (the dollar rows of the
// Contributions, Program Year Totals, Gross, Ceded and Net blocks), and every
// other line gains one empty field, as the sheet is now nine columns wide; the
// ratio rows are blank there. And 4,380 bordered cells added, all in column I;
// no border elsewhere moved once the rows below the dropped blank are aligned.
// No key added or removed.
// v99: TWO HEADINGS RENAMED — "Net Income Statement For The Year" and
// "Reinsurance Information - Program Year Totals". All 24 `stmt|...` keys move;
// all 24 Results-workbook keys are byte-identical to v98. Text-diffed
// (GUARD_TEXT_DIR): every statement file is v98's character for character once
// those two headings are read back to the template's wording. No key added or
// removed.
// v100: SEVEN COLUMNS, THE NET INCOME STATEMENT'S ROWS, THE CONTRIBUTIONS
// VARIANCE. All 24 `stmt|...` keys move; all 24 Results-workbook keys are
// byte-identical to v99. Text-diffed against v99's own text (GUARD_TEXT_DIR,
// shown and raw), every moved line is one of these, and none is unexplained:
//   · Prior blank in the Net Income Statement, Balance Sheet and Underwriting —
//     4,440 lines lose their C cell; 240 lose the first year's "Change from
//     Prior" / "% Change Over Prior".
//   · the labels: "Premium" → "Written Premium", "Additional Admin Expense (risk
//     control)" → "Other Admin Expense", the three "% of Premium" indented, the
//     Contributions and Program Year Totals "- Net of Reinsurance" (120 each,
//     360 for the indents).
//   · one row inserted, General Admin Expense's own "% of Premium" (120 lines),
//     and the old admin "% of Premium" now Other Admin Expense's own (120).
//   · the Contributions variance: Previously Reported and Newly Arising
//     Payments and Reserve Changes, Previously Reported Net Reported and Change
//     in IBNR (120 lines each); Newly Arising Net Reported in 30 raw lines, at
//     the last digit — newly reported is the same amount, re-split. Written
//     Premium and Total Net Incurred do not move.
//   · borders: 3,660 bordered cells added — column I drawn as H above the
//     Contributions, and the inserted row drawn as row 13; with rows below the
//     inserted one aligned, no other border moved.
// No key added or removed.
// v101: THE SETTLEMENT DRAWS ON THE PROGRAM-YEAR BLOCKS. All 24 `stmt|...`
// keys move; all 24 Results-workbook keys are byte-identical to v100.
// Text-diffed against v100's own text (GUARD_TEXT_DIR, shown and raw): every
// moved line is Case Reserves, IBNR Reserves or Reported Loss & LAE in Program
// Year Totals or the Gross or Net block (120 lines each, nine rows) — each
// accident year's draws to date moved from IBNR to case. Ceded, Paid, Total
// Incurred, the Contributions and the borders do not move. No key added or removed.
// v102: THE SETTLEMENT DRAW CAPPED AT THE IBNR LEFT. 12 `stmt|...` keys move —
// the statements where the cap binds; the other 12 and all 24 Results keys are
// byte-identical to v101. Text-diffed against v101's own text (GUARD_TEXT_DIR,
// shown and raw): every moved line is Previously Reported Reserve Changes or
// Net Reported, or Change in IBNR, in the Contributions, or Case Reserves, IBNR
// Reserves or Reported Loss & LAE in Program Year Totals or the Gross or Net
// block (48 lines each). Payments, Total Net Incurred, Ceded, Paid and Total
// Incurred do not move. No key added or removed.
// v103: THE DOWNLOADS FOLLOW THE VIEW (statementsForView). The guard builds the
// Pool view's file; a team writing one line now gets the pool's statement alone
// there, its pool statement being that line's. 18 `stmt|...` keys move —
// exactly the one-line games' (WC-solo, GL-solo, PR-solo, both arms, three
// instances) — and each file is v102's character for character with its line's
// sheet taken out: the Pool sheet's shown and raw text and its borders are
// v102's. The three-line files and all 24 Results keys are byte-identical. No
// key added or removed.
// v104: ADMIN IS A SHARE OF PREMIUM (wip/pricing-rework). The control ran
// first: multiplayer 3686296 reproduced v103 on all 48 keys. All 48 move — every
// statement and Results workbook carries a rate and an admin figure. Text-diffed
// against 3686296's own text (GUARD_TEXT_DIR, shown, raw and sheet): every moved
// line is Written Premium, Current Rate and its change, General Admin Expense,
// Net Underwriting / Operating Income, Investment Income, the Loss & LAE,
// Combined, Operating, Premium-to-Surplus and Reserve-to-Surplus ratios, % of
// Premium, or the balance sheet's Assets, Invested, Uninvested, Earned Surplus,
// Paid in Capital and Net Worth (the pre-game's margin re-solves, so the opening
// does). No loss, reserve, IBNR, case, paid, ceded, claim or exposure line moves
// in any file, and no line was added or removed.
// v105: THE FIXED-SEED SCENARIOS (wip/fixed-seed-scenarios), against
// multiplayer 985f365, which reproduces v104 here. 4effbc3 (each scenario on a
// fixed seed) moves none: these games are bare ids. 12e7c54 (every run-time
// fitting removed) moves all 48: a bare id no longer falls on a scenario, so
// its pre-game runs at true cost with the prior board at Expected and opens
// where that history ends — every file's figures follow. The gates and the
// save key move none. No file added or removed.
// v106: THE YEAR WALKTHROUGH SHEET. The Results workbook gains one sheet, last,
// "Year Walkthrough" (utils/yearWalkthrough), built as single player builds it:
// the version and no seed. The 24 Results keys move for that sheet alone — with
// the guard's call passing no sheet, all 48 reproduce v105 byte for byte, so no
// other sheet and no figure moved — and the 24 `stmt|...` keys do not move.
// v107: THE REINSURANCE LAYERS (wip/reinsurance-layers), on multiplayer
// d0b3855, which reproduces v106 here 24 of 24. All 24 move, and in every one
// the only change (both sides' text, GUARD_TEXT_DIR) is the export's Version
// row: riskpool_gamestate_v35 -> riskpool_gamestate_v36, this landing's save
// key. The 24 statements match. The guard's games hold None,
// so no cover, price or recovery reaches them. No file added or removed.
// v108: THE YEAR WALKTHROUGH REWORKED (every stage the engine goes through,
// each with how decisions reach it and its working), on multiplayer e698c79.
// The Results workbook's Year Walkthrough sheet moves, so the 24 Results keys
// move; with the walkthrough sheet left out, all 48 hash identically on
// e698c79 and on this change (both run here), so no other sheet and no figure
// moved, and the 24 `stmt|...` keys do not move.
// v109: RISK CONTROL (wip/risk-control), on multiplayer f5149f8, which
// reproduced v108 48 of 48 here first. The 24 Results keys move and nothing
// else; each was text-diffed against the control (GUARD_TEXT_DIR both sides),
// row by row, and every moved row is one of: the Results sheet's three new rows
// — Decisions "Risk Control %" (line sheets), Expenses and Income "Risk Control
// Cost" and "Risk Control: Losses + LAE Saved" (every sheet), all
// 0 in the guard's games, which play at 0%; the Version row, riskpool_gamestate
// _v36 -> _v37, this landing's save key; and the Year Walkthrough sheet's risk
// control rows (the decision as a share of the rate, pricing's divisor now 1 -
// admin with the same 0.8, "Rate before reinsurance and risk control" the same
// figure, the charge per $100 0, premium's risk control charged 0, the draw z,
// the losses' cut 0 and normal losses after it the same, the risk control
// stage), their working text and the codes. No existing figure moved. The 24
// `stmt|...` keys do not move.
// v110: THE AGGREGATE COVER (wip/aggregate-cover), on multiplayer 20f85ba,
// which reproduced v109 48 of 48 here first. The 24 Results keys move and
// nothing else; each was text-diffed against the control (GUARD_TEXT_DIR both
// sides), row by row, and the ONLY moved row is the Version row,
// riskpool_gamestate_v37 -> _v38, this landing's save key — 48 lines, the shown
// and raw renderings of each of the 24. The guard's games hold None, which adds
// no row and moves no figure (value-identity-check holds on all 150 instances).
// The 24 `stmt|...` keys do not move.
// v111: LARGE CLAIMS BY FREQUENCY, IN EVERY GAME, NUCLEAR VERDICT KEEPING ITS
// OWN (wip/large-claims-frequency), on multiplayer ba409c1, which reproduces
// v110 here 48 of 48. With LARGE_CLAIMS_BY_FREQUENCY switched off at run time
// the 24 Results files move by the Version row alone
// (riskpool_gamestate_v38 -> v39, this landing's save key) and the 24
// statements match. As built (both sides' text, GUARD_TEXT_DIR), 40 of 48 move:
//   - every Results file: the Version row, and Expected Losses / its net row /
//     the Pure Premium row beside them, which carry the expected large-claim
//     cost at the new frequencies (first instance's WC 2026 $23.57M -> $24.31M),
//     and on GL Nuclear Verdict's own claim at its catalogue odds;
//   - on Property, the Reserve Risk Margin Needed and the Excess Available
//     Surplus / Excess Capital Ratio it sets, which hold the large-claim capital
//     at the new frequencies even in a game where none lands (ZZTEST99 PR-solo);
//   - where a line draws a large claim: the year's "Events This Year" ("Large
//     claim: 1.0 claims, $6,048,813") and its losses, LAE, reserves, ratios,
//     income, investments, surplus and capital, in that year and the years after.
// NO RATE OR PREMIUM ROW MOVES in any file: the rate per $100, gross premium
// and member charge are bit-identical, because large claims stay out of the
// rate (the shock-free pricing shadow). The 8 statements that match are for the
// line-games where no large claim lands in either build (GL in 6KA6WGLJ and
// MAMC6EA4; PR and WC in ZZTEST99; both arms). No Nuclear Verdict fires in
// these games, and every one has its shocks on, so LARGE_CLAIMS_EVERY_GAME
// moves nothing here. No file is added or removed.
// v112: RISK CONTROL IN THE DIVISOR (wip/risk-control-divisor), on multiplayer
// 2ec5d58, which reproduced v111 48 of 48 here first. The 24 Results keys move
// and nothing else; text-diffed row by row against the control (GUARD_TEXT_DIR
// both sides). Outside the Year Walkthrough sheet's Pricing stage and its year
// codes, the only moved row is the Version row, riskpool_gamestate_v39 -> _v40
// (shown and raw, 48). Inside the Pricing stage: four rows relabelled with their
// values unchanged, 2,880 compared — "Admin share of the rate" -> "Admin",
// "Divisor (1 − admin)" -> "Divisor (1 − admin − risk control)", "Rate before
// reinsurance and risk control per $100" -> "Rate before reinsurance per $100",
// "Risk control charge per $100 (that rate × the slider)" -> "(that rate × risk
// control)"; rows added — Risk control 0, Total expense ratio 0.2, Permissible
// loss ratio 0.8, and "Admin charge per $100 (that rate × admin)", 0.2 × the
// rate before reinsurance on every row; the working text and the codes. The
// Admin stage's own "Admin share of the rate" row does not move. No Results
// figure moved. The 24 `stmt|...` keys do not move.
// v113: LARGE CLAIMS COME ONLY FROM T-SHOCK EVENTS (wip/large-claims-from-
// events), on multiplayer e93c7ea, which reproduces v112 here 48 of 48. The
// separate large-claim draw is gone. Attributed exactly: against e93c7ea with
// LARGE_CLAIMS_BY_FREQUENCY switched off at run time (both sides' text,
// GUARD_TEXT_DIR), all 48 files match but for the 24 Results files' Version
// row (riskpool_gamestate_v40 -> v41, this landing's save key). So every move
// against v112 is the draw's removal: 40 of 48 move — the expected losses,
// Pure Premium, the Property reserve margin and capital, the year-walkthrough
// sheet's rows and every year a frequency large claim had landed in — all
// back to what the catalogue's events give, as before v108. No rate or
// premium row moves. These games' shocks are on and they hold None, so
// COVERS_IN_EVERY_GAME moves nothing. No file is added or removed.
// v114: THE RETIRED STOP'S ROW OFF THE YEAR WALKTHROUGH (wip/aggregate-cover),
// on multiplayer 9ff6e4d, which reproduced v113 48 of 48 here first. The 24
// Results keys move and nothing else; each was text-diffed against the control
// (GUARD_TEXT_DIR both sides) and every moved line is on the Year Walkthrough
// sheet: its "Aggregate cover recovery" rows gone — one per line and per line
// on the pool, every year, the dormant stop's, always $0 — and the two codes
// that fingerprint them, the reinsurance stage's and the year code. No figure
// moved. The 24 `stmt|...` keys do not move.
// v115: THE DIVIDEND AND THE ASSESSMENT IN DOLLARS (wip/dividends-in-dollars),
// against multiplayer 15dc74b, which reproduces v114 here. The 24 Results keys
// move and the 24 statements do not. Text-diffed (GUARD_TEXT_DIR both sides):
// in the Results sheets the only rows that move are the two decision rows,
// renamed "Dividend %" -> "Dividend chosen" and "Assessment %" -> "Assessment
// chosen" and stated in dollars ($0 where 0.0%) — no row keeping its label
// moved a value; in the Year Walkthrough sheet, the dividend stage's labels and
// working, the decisions stage's two rows, the codes those move, and the
// Version row (save key v41 -> v42). The guard's games choose no dividend or
// assessment, so no figure moved.
// v118: PRICING'S ALAE LOAD IS FIXED PER LINE (pr/alae-load, from aws a7d480d;
// ⚠ REBASED onto aws 6941ade (team numbers, #73), which reproduces its
// predecessor exactly; this baseline holds unchanged there, nothing re-captured.
// numbered past every export baseline on multiplayer and pr/clf-stretch). The
// control ran first: aws a7d480d reproduced v115 on all 48 keys. All 48 move.
// Text-diffed against a7d480d's own text (GUARD_TEXT_DIR, shown, raw and
// sheet): every moved line is the rate and premium (Current Rate and its
// change, Pool Premium Rate and Pool Premium at Selected CLF, Written Premium),
// General Admin Expense (20% of the new premium), Net Underwriting / Operating
// Income, Investment Income, the Loss & LAE, Combined, Operating,
// Premium-to-Surplus and Reserve-to-Surplus ratios, % of Premium, the balance
// sheet's Assets, Invested, Uninvested, Earned Surplus, Paid in Capital and Net
// Worth (the openings moved with the pre-game's rates), the Version line (save
// key v42 -> v44), and the Year Walkthrough's Year code (a hash of its
// figures). No loss, LAE incurred, reserve, IBNR, case, paid, ceded, claim or
// exposure line moves, and no line was added or removed.
// v119: FIFTEEN SCENARIOS' SEEDS RE-PICKED (pr/seed-switch, from aws 0b4f5a5;
// numbered past every export baseline on multiplayer and pr/clf-stretch). The
// control ran first: aws 0b4f5a5 reproduced v118 on all 48 keys. 24 of 48 move,
// and only in one line: the Version row (save key v44 -> v45). Text-diffed
// against 0b4f5a5's own text (GUARD_TEXT_DIR): no other line moves — the
// guard's games are built on their own ids, not on a scenario number, so no
// figure, label or row could.
// v121: MID-GAME EDITS (pr/mid-game-edits, from aws 4b0683a; numbered past
// every export baseline on any branch — v120 is taken). Games that never edit
// play exactly as before. The control: the same tree with the save key put
// back to v45 reproduces v119 on all 48 keys. With it at v47, 24 of 48 move,
// and only in one line: the Version row (save key v45 -> v47; v46 is reserved
// for pr/clf-stretch). Text-diffed (GUARD_TEXT_DIR) v45 against v47: 48 lines
// differ, every one the Version row.
// v124: MARKET COMPETITION (pr/market-competition, from aws 3bdb85a; numbered
// past every export and render baseline on any branch — v123 is the highest
// taken). Single player has no market and plays exactly as before:
// VALUE_IDENTITY_v94 holds on every field. The control: aws 3bdb85a's own text
// (GUARD_TEXT_DIR) against this branch's. 24 of 48 move, and only in one line:
// the Version row (save key v47 -> v48; v46 is still pr/clf-stretch's). 48
// lines differ (shown and raw), every one the Version row; the 24 statements
// match.
// v126: THE ANNUAL STATEMENT'S DECISIONS SECTION (pr/statement-decisions, from
// aws ef009cb; numbered past every export baseline on any branch — v125 is
// pr/clf-stretch's). The control ran first: aws ef009cb reproduced v124 on all
// 48 keys. 24 of 48 move — exactly the 24 Annual Statement keys (stmt|…); no
// other export moves. Text-diffed against ef009cb's own text (GUARD_TEXT_DIR):
// 1,398 lines added, every one in a Decisions section below a sheet's template
// rows (its title, header, and a row per decision); 42 lines changed, each a
// sheet's border listing, and each keeps every border it had and adds only
// borders at row 158 and below (the section's lines). No template row, figure,
// label or border above the section moves; no line is removed.
// v128: OUTSIDE MEMBERS BY THE WIDE TAPER (pr/market-l1, from aws f02bb15;
// numbered past every export baseline on any branch — v127 is pr/clf-stretch's).
// The control ran first: aws f02bb15 reproduced v126 on all 48 keys. 24 of 48
// move — the 24 Results files, each only by its Version row (save key v48 ->
// v50; v49 is pr/clf-stretch's). Text-diffed against f02bb15's own text
// (GUARD_TEXT_DIR): 48 lines differ (shown and raw), every one the Version row;
// the 24 statements match. The market step this changes runs only in hosted
// rooms with the market on, which no export here plays.
// v129: THE FUNDING TABLES STRETCHED (pr/clf-stretch: CLF_STRETCH_95, WC 1.30,
// GL and Property 1.25; and the market's k set for them, which the guard's
// single-player games never reach). First captured as v125 on aws ef009cb;
// renumbered past aws's baselines and recaptured twice — as v127 with aws
// f02bb15 (#88) merged in, and now as v129 with aws 371472b (#89, the wide
// taper). aws 371472b reproduces v128 here 48 of 48 first. The same 36 of 48
// keys move as at v125 and v127, each text-diffed against the control
// (GUARD_TEXT_DIR both sides) — the same 46,148 changed lines as at v127 but
// for the save version — and no line of the Decisions section moves:
//   the 12 default Results files (Expected funding, a factor of 1.0): the save
//   version (riskpool_gamestate_v50 -> v51), and only the rows that read
//   required capital — Reserve Risk Margin Needed (WC MAMC6EA4 2026
//   $3,412,297 -> $9,796,068), Excess Available Surplus, Excess Capital Ratio
//   and Excess Capital Status — with the Year Walkthrough sheet's capital stage
//   and the year codes; no premium, loss or surplus row;
//   the 12 squeezed Results files and their 12 statements (each line at its
//   lowest stop, the stretched table's lower 30% column): Selected CLF and the
//   premium, rate, admin, ratio, income, surplus and asset rows built on it,
//   the capital rows, and on the Year Walkthrough sheet the stages that quote
//   them (pricing, premium billed, admin, investment income, capital, surplus,
//   decisions, the dividend stage's surplus available, and the booking stage's
//   working, which quotes the CLF — its booking bias stays 0.00%). No loss,
//   claim, reserve or development figure moves. The 12 default statements do
//   not move: no capital row is on them. (The same moves as at v120, on
//   7fc44f9, before the market.)
// v130: THE PRIOR BOARD AT 65% WITH ITS COVERS AND DRAWN GROWTH, NEW PAID-IN
// CAPITAL, PLAY DEFAULTS AT 65% WITH THE COVERS, NEW SCENARIO SEEDS
// (pr/pregame-65, on aws 80da701; see VALUE_IDENTITY_v96). aws 80da701
// reproduces v129 here 48 of 48 first. All 48 keys move. Text-diffed
// (GUARD_TEXT_DIR both sides), each part measured alone with the others
// switched back at run time; with all four switched back only the save version
// (v51 -> v52) and the Year Walkthrough's Decisions codes move — the default
// decisions now carry an explicit aggregateCover key, which the code hashes.
//   CAPITAL alone: surplus, cash, investments, investment income and return,
//   net income, and the capital rows that read surplus (Excess Available
//   Surplus, Excess Capital Ratio and Status); on the statements Paid in
//   Capital, Earned Surplus, Net Worth, Assets, Invested / Uninvested,
//   Investment and Net Operating Income, Operating Ratio and the two surplus
//   ratios; the walkthrough's surplus, investment, dividend and capital stages.
//   THE HISTORY alone: those, plus the rates, pure premiums and premium the
//   pre-game's experience sets, admin, the reserves and LAE the history leaves
//   (beginning / ending net reserve, paid, case and IBNR, loss expense
//   reserves) and the ratios on them; on the statements every premium, loss,
//   LAE, reserve and rate row; the walkthrough's pricing, premium, admin, LAE,
//   reserves and development stages. No Decisions row moves.
//   THE PLAY DEFAULTS alone: Funding Confidence Level (Expected -> 65%) and
//   Selected CLF, the Reinsurance Program (None -> $19M xs $1M), Reinsurance
//   Cost and Recovery, Expected Losses net of reinsurance, Net Ultimate and
//   Net Incurred Loss, Current-Year Net Reserve, and everything downstream; on
//   the statements the Decisions section's Funding Level, Per-Claim Cover and
//   Aggregate Cover (every played year 65% / $19M xs $1M / 125% / 50%) and the
//   reinsurance block; on the walkthrough the decisions and reinsurance
//   stages, where the aggregate cover's rows (its attachment, exhaustion,
//   limit, premium and recovery on attritional losses) now appear every year
//   because the default holds it — rows added, none removed, 240 a file.
//   THE SEEDS alone: nothing (the guard plays its own ids).
// No row is removed. The New Members and Non-Renewal rows do not move: the
// guard's games start in 2026 and show played years only, where the defaults
// stay 0.
//   THE YEAR WALKTHROUGH'S MEMBER CHARGE RATE (the src fix this branch carries;
//   see year-walkthrough-check): on the 24 Results files' walkthrough sheet
//   the pricing stage's "Rate per $100 (member charge rate)" is renamed "Rate
//   per $100 as struck (on the book before it moves)" with its working line,
//   and the premium stage gains "Reinsurance per $100 of the book billed" and
//   "Rate per $100 (member charge rate)" with a working line; the stage and year
//   codes follow. No figure moves here: the guard's games never move their
//   books, so struck and billed are the same book.
// v131: LEGISLATION CHANGE AND WORKERS COMP LEGISLATION REDESIGNED
// (pr/legislation-step). Captured with --write after the control: aws
// f74aa88 against v130, all 48 byte-identical. Diffed as TEXT (GUARD_TEXT_DIR
// on both sides): 24 of the 48 files move, and only these rows:
//   THE SAVE KEY, v52 -> v53: the Version row, on all 24 Results files. On the
//   12 WC-solo and PR-solo files it is the only change.
//   THE GL EXPECTATION (Legislation Change's GL claim priced in place of its
//   surge — see VALUE_IDENTITY v97): on the 12 files that write GL (GL-solo and
//   tri), Pure Premium, Expected Losses and Expected Losses net of
//   reinsurance, on the GL and pool rows, every year, up 0.03–0.90% (net of
//   reinsurance least: the cover takes much of the claim).
// No row is added or removed; no realised figure moves (none of the guard's
// games fires either event).
// v132: THE ANNUAL STATEMENT'S MARKET SURVEY SECTION (pr/statement-market-
// survey, from aws ee29d9f). aws ee29d9f reproduces v131 here 48 of 48 first.
// 24 of 48 keys move — every statement workbook, def and sqz — each text-diffed
// against the control (GUARD_TEXT_DIR both sides), and the 24 Results
// workbooks are byte-identical: on each sheet, between the template's last row
// and the Decisions section, the Market Survey section — a blank, its title
// ("Market Survey — Pool" or the line's name) with the year it shows ("Results
// for 2030"), a blank, its nine heads, the guard's single-player pool as its one
// row ("—, G, 1st, 1.53, WC $4.62 (+7.3%), 20.4%, 104.8%, $26.98M, —" on a
// WC-only pool), and the tab's note — 13 rows a sheet with the pool's rate lines
// joined; the sheet's border digest gains the section's lined rows, and the
// sheet is a column wider (J). Every statement row and every Decisions row
// reads as before, the Decisions section starting below the new one. No value
// moves (VALUE_IDENTITY holds).
// v133: ONE PLAYER NAME PER EVENT IN THE YEAR WALKTHROUGH (pr/shock-events-
// display, from aws a509c23b). aws a509c23b reproduces v132 here 48 of 48 first.
// 6 of 48 keys move — the Results workbooks of MAMC6EA4 (def and sqz; WC, GL and
// three lines), the one seed here whose schedule fires a Recession in a year
// they export. Text-diffed against the control (GUARD_TEXT_DIR both sides): on
// the Year Walkthrough sheet alone, "Recession" reads "Economic Recession" (the
// player name the news and the statements use), and the walk codes that hash
// those rows' text move with it — Year, Draws and Losses codes. With the name
// and the codes normalised all 48 are identical to the control; every figure
// reads as before. The statement workbooks are byte-identical. No value moved.
// v134 (v133 is taken by pr/shock-events-display, open, not merged): THE ASSET
// MIX 20/75/5 EVERYWHERE (pr/asset-mix-20-75-5). aws a509c23b reproduces v132
// here 48 of 48 first. All 48 keys move. Text-diffed against the control
// (GUARD_TEXT_DIR both sides): no row is added or removed, and every moved row
// is one of these:
//   THE ALLOCATION: the Decisions section's Asset Allocation (Cash 20% / Bonds
//     75% / Equities 5%, every year including the prior year: the board's mix
//     is the history's now), the statement's Cash / Bonds / Equities rows, and
//     the Year Walkthrough's Asset mix and Mix rows ("20/75/5 → 20% × …").
//   THE INVESTMENT CHAIN (see VALUE_IDENTITY v98): Investment Return Rate,
//     Investment Income, Invested Assets, Beginning / Ending Investments, Total
//     Assets, Net Income, Beginning Surplus, Surplus from Income, Ending
//     Surplus, Excess Available Surplus, Excess Capital Ratio; on the
//     statements Investment Income, Net Operating Income, Operating Ratio,
//     Invested, Net Worth, Earned Surplus, Premium to Surplus and Reserve to
//     Surplus; and the Walkthrough's Investment income, Surplus, Capital and
//     Dividends rows (surplus available is the opening surplus). The
//     statement's "Paid in Capital" moves too: it reads the beginning surplus
//     of the earliest pre-game year in the statement's window, which the
//     history's own income moves — not STARTING_CAPITAL.
//   THE CODES: the Walkthrough's Decisions code and every "Depends on your
//     decisions" code on a row whose inputs include the allocation.
//   THE SAVE KEY, v53 -> v54: the Version row on the Results workbooks.
// No premium, rate, loss, reserve or exposure row moves.
// v135: "RIPPLE SCORE" RENAMED "RIPPLE RANKING" (wip/ripple-ranking), on aws
// eb46264, which reproduces v134 here 48 of 48. Word-diffed (both sides' text,
// GUARD_TEXT_DIR), the 24 `stmt|...` files move and nothing else — 168 rows,
// each the control's row with "Ripple Score" -> "Ripple Ranking" and "the
// full score" -> "the full ranking", exactly: the Market Survey section's
// column head and its footnote. The 24 Results files and every figure match.
// v136: ONE PLAYER NAME PER EVENT, REDONE ON AWS 7a10537d (pr/shock-events-
// display merged with aws: #99, #100, #101; v133 above was the same change on
// a509c23b and is retired with it). aws 7a10537d reproduces v135 here 48 of 48
// first. 6 of 48 keys move, the same 6 as v133: MAMC6EA4's Results workbooks
// (def and sqz; WC, GL and three lines), the one seed here whose schedule fires
// a Recession in a year they export. Text-diffed against the control
// (GUARD_TEXT_DIR both sides): no row added or removed; 524 rows move, 320 of
// them the Year Walkthrough's "Recession" read as "Economic Recession" and 204
// only a walk code that hashes those rows' text (Year, Draws, Losses codes).
// With the name and the codes normalised all 48 are identical to the control;
// every figure reads as before. The statement workbooks are byte-identical.
// The players-are-not-told-durations wording (the news, and the since-removed Events so far) is
// in no export, so it moves nothing here.
// v137: NO REGION IN THE "EVENTS THIS YEAR" ROW (pr/event-wording, on aws
// 0c1894ab, which reproduces v136 here 48 of 48 first). 4 of 48 keys move:
// MAMC6EA4's Results workbooks with Property in them (def and sqz; Property
// alone and three lines), whose schedule fires a Wildfire. Text-diffed against
// the control (GUARD_TEXT_DIR both sides): 16 rows move, every one the
// "Events This Year" row, each the control's with " — South region" removed
// ("Wildfire — South region: 1.0 claims, $35,407,757" -> "Wildfire: 1.0
// claims, $35,407,757"), and nothing else. No figure, no code, no other row.
// The statement workbooks are byte-identical.
// v138: THE SAVE KEY v54 -> v55 (pr/market-new-version), on aws 9f12c55, which
// reproduces v137 here 48 of 48. Text-diffed (GUARD_TEXT_DIR both sides): the
// 24 Results workbooks move and nothing else — 48 rows, each file's Version
// row ("riskpool_gamestate_v54" -> "riskpool_gamestate_v55") in its shown and
// its raw text; with the key normalised all 48 are identical to the control.
// The statement workbooks are byte-identical. The market version is hosted
// only; no single-player figure moves.
// v139: THE SAVE KEY v55 -> v56 (pr/market-new-intake), on aws 89d5cec, which
// reproduces v138 here 48 of 48. Text-diffed (GUARD_TEXT_DIR both sides): the
// 24 Results workbooks move and nothing else — 48 rows, each file's Version
// row ("riskpool_gamestate_v55" -> "riskpool_gamestate_v56") in its shown and
// its raw text; with the key normalised all 48 are identical to the control.
// The statement workbooks are byte-identical. Intake at average quality is
// New-version market rooms only; no single-player figure moves.
// v140: THE SAVE KEY v56 -> v57 (pr/market-new-intake-095), on aws daf8bdc,
// which reproduces v139 here 48 of 48. Text-diffed (GUARD_TEXT_DIR both sides):
// the 24 Results workbooks move and nothing else — 48 rows, each file's
// Version row ("riskpool_gamestate_v56" -> "riskpool_gamestate_v57") in its
// shown and its raw text; with the key normalised all 48 are identical to the
// control. The statement workbooks are byte-identical. Intake at 0.95 is
// New-version market rooms only; no single-player figure moves.
// v142: NAMED SCENARIOS AND SLOT 20'S NEW SEED (pr/named-scenarios, from aws
// 7af0fc6; numbered past every export and render baseline on any branch —
// v141 is the highest). The control: aws 7af0fc6 reproduced v140 on all 48
// keys. 24 of 48 move, and only in one line: the Version row (save key v57 ->
// v58). Text-diffed against 7af0fc6's own text (GUARD_TEXT_DIR): 48 lines
// differ, every one the Version row. The guard's games play harness ids, no
// scenario, so neither the named scenarios nor slot 20's seed reach them.
// v143: THE SAVE KEY v58 -> v59 (pr/market-fixed-admin-25), on aws 1fae189,
// which reproduces v142 here 48 of 48. Text-diffed (GUARD_TEXT_DIR both sides):
// the 24 Results workbooks move and nothing else — 48 rows, each file's
// Version row ("riskpool_gamestate_v58" -> "riskpool_gamestate_v59") in its
// shown and its raw text; with the key normalised all 48 are identical to the
// control. The statement workbooks are byte-identical. The fixed admin at 25%
// is New-version market rooms only; no single-player figure moves.
// v144: THE SAVE KEY v59 -> v61 (pr/market-level-rescale; v60 is left for the
// adverse-development ranges branch), on aws a7f4131, which reproduces v143 here
// 48 of 48. Text-diffed (GUARD_TEXT_DIR both sides): the 24 Results workbooks
// move and nothing else — 48 rows, each file's Version row
// ("riskpool_gamestate_v59" -> "riskpool_gamestate_v61") in its shown and its
// raw text; with the key normalised all 48 are identical to the control. The
// statement workbooks are byte-identical. The rescaled levels are New-version
// market rooms only; no single-player figure moves.
// v145: THE ADVERSE DEVELOPMENT RANGES NARROWED (pr/development-ranges,
// merged with aws bdf0ac1; numbered past every export and render baseline on
// any branch). The control: aws bdf0ac1 reproduced v144 on all 48 keys. 24 of
// 48 move — the 24 Results workbooks, both arms — and only in one line: the
// Version row (save key v61 -> v62). Text-diffed against bdf0ac1's own text
// (GUARD_TEXT_DIR): 48 lines differ, every one the Version row; with the key
// normalised all 48 files are identical to the control. The guard's games are
// single player, which plays with adverse development Off, so no figure moves.
// v147: THE PAID-IN CAPITAL IS ROUND (pr/round-paid-in-capital; numbered past
// every export and render baseline on any branch, v146). The control: aws
// 61fcf79 reproduced v145 on all 48 keys. All 48 move. Text-diffed against
// 61fcf79's own text (GUARD_TEXT_DIR): 7,886 of 148,242 lines, every one on
// the surplus side — Invested Assets, Investment Income, Net Income, Beginning
// and Ending Investments, Total Assets, Beginning Surplus, Surplus from
// Income, Ending Surplus, Excess Available Surplus, Excess Capital Ratio (60
// each); on the statements Investment Income, Net Operating Income, Assets,
// Invested, Net Worth, Paid in Capital, Earned Surplus (42 each), Reserve to
// Surplus (40), Premium to Surplus (38) and Operating Ratio (24); the Decisions
// index's surplus column (42); the Year Walkthrough sheet's surplus-side steps
// (6,686: Surplus 2,460, Investment income 1,500, Capital 1,406, Dividends and
// assessments 1,020, and the Year code 300, which hashes the year's figures —
// no premium, rate or loss step moves); Excess Capital Status (7, a band crossed, e.g. Adequate ->
// Strong on WC); Ending Cash and Uninvested (5, a few hundred dollars in a
// late year); and the Version row (24, save key v62 -> v63). No premium, rate,
// loss or reserve row moves; no row is added or removed.
// v149: THE SAVE KEY v63 -> v64 (pr/decision-reset: every decision resets at the
// start of each round, year 1 included; v148 is aws's render baseline), on aws
// e885e77, which reproduces v147 here 48 of 48. Text-diffed (GUARD_TEXT_DIR both
// sides): the 24 Results workbooks move and nothing else — 48 rows, each file's
// Version row ("riskpool_gamestate_v63" -> "riskpool_gamestate_v64") in its shown
// and its raw text. The 24 statement workbooks are byte-identical. Every arm
// sets every decision every year (defaultDecisionSet), so the reset moves no
// figure here.
// v150: COVER COSTS TWICE ITS TABLE PRICE IN EVERY YEAR, THE PRIOR BOARD'S
// HISTORY INCLUDED (wip/cover-price-double; COVER_PRICE_FACTOR x2.0; save key
// v64 -> v65), on aws cb0ac7e, which reproduces v149 here 48 of 48. All 48 move.
// Attributed exactly, text-diffed (GUARD_TEXT_DIR on every side): with
// COVER_PRICE_FACTOR.factor set to 1 at run time this branch's 48 files match the
// control's but for the 24 Results files' Version row (48 rows, shown and raw,
// riskpool_gamestate_v64 -> v65) — so every other move, 32,086 rows, is the price
// of cover. Results (30,316): Reinsurance Cost each year exactly twice (first
// file's GL 2026 $975,522 -> $1,951,044), the Gross Premium & Admin Expense and
// its rate per $100 it is added to (GL 2026 $5.41 -> $5.57), the expected and
// actual loss, expense and combined ratios on that premium, Investment Income and
// Return Rate, Net Income, cash, investments, assets, surplus and excess capital
// (120 rows each, the rate 72, the return rate 60) — Beginning Surplus in 2026
// too (GL $18,026,634 -> $18,002,808), the prior board's history having paid the
// doubled price; on the Year Walkthrough sheet the steps Pricing (3,480 of 47,040),
// Premium billed (5,880), Reinsurance (2,040, its price line), Investment income
// (3,000), Dividends and assessments (2,040), Surplus (7,384), Capital (2,760) and
// the Year code (600) that hashes them. Statements (1,770): Written Premium (196),
// with the prior years' column's reinsurance exactly twice (first file's $2,763K
// -> $5,526K), Current Rate and its change (72 each), the loss, combined and
// operating ratios, investment and operating income, assets, net worth, paid-in
// and earned surplus, premium and reserve to surplus, and the index's rate
// labels (GL $7.45 -> $7.65). NO LOSS, RESERVE, RECOVERY, DEVELOPMENT, LAE,
// EXPOSURE, MEMBER OR DECISION ROW MOVES (Losses, Reserves by accident year,
// Development on older years, Draws, Book movement and Decisions on the
// walkthrough: 0 of each). No file or row added or removed.
// v151: THE SAVE KEY v65 -> v66 (pr/market-new-only), on aws f817793, which
// reproduces v150 here 48 of 48. Text-diffed (GUARD_TEXT_DIR both sides): the 24
// Results workbooks move and nothing else — 48 rows, each file's Version row
// ("riskpool_gamestate_v65" -> "riskpool_gamestate_v66") in its shown and its raw
// text; with the key normalised all 48 are identical to the control. The
// statement workbooks are byte-identical. New-only is hosted room creation; no
// single-player or Test player figure moves.
// v155: THE MARKET SURVEY SECTION LOSES ITS TEAM NUMBER COLUMN
// (pr/market-survey-order, from aws 6e602f8; numbered past every export and
// render baseline on any branch — v153 and v154 are pr/statement-history-
// underwriting's). The control: aws 6e602f8 reproduced v151 on all 48 keys.
// 24 of 48 move — the 24 Annual Statement workbooks, both arms; the 24
// Results workbooks are byte-identical. Text-diffed against 6e602f8's own text
// (GUARD_TEXT_DIR), every changed line is one of three:
//   THE SECTION'S HEADER (84 lines, one per sheet): "Team number,Team,…" now
//     "Team,…", the rest of the row unchanged.
//   THE SECTION'S ROW (84): single player's one row lost its first cell, "—"
//     (the number it never had); every other cell unchanged.
//   THE BORDERS (42 per-sheet border records): the header's and the row's
//     column-J cells (rows 160–161) are gone, the section now B to I; no
//     border added or restyled.
//   And every line of those sheets ends one empty cell shorter: the section
//   was the sheet's widest, so the sheet narrows from J to I.
// With trailing empty cells stripped, no other line differs. The row order is
// unchanged here: single player has one row.
// v157: THE MIXED POOL'S UNDERWRITING BY LINE (pr/statement-history-underwriting,
// recaptured on top of aws 10bc419 — #121 and #122 — and numbered past aws's
// v155; it replaces this branch's earlier v153, never on aws). The control: aws
// 10bc419 reproduces v155 here 48 of 48. Text-diffed (GUARD_TEXT_DIR both
// sides): 6 of 48 move, the statement workbooks of the three-line games
// (stmt-{def,sqz}-{6KA6WGLJ,MAMC6EA4,ZZTEST99}-tri), and in each only the Pool
// sheet, in its shown and its raw text alike:
//   THE SEVEN UNDERWRITING ROWS (Written Exposures, Change from Prior, New
//     Business, Renewal Business, Retained %, Current Rate, % Change Over
//     Prior), every figure "—", are gone; in their place one block per line,
//     headed Workers' Compensation / General Liability / Property, carrying that
//     line's history and played years (30 rows, none "—").
//   THE BORDER MAP: unchanged above the block (row 59); one box per line's
//     block; every cell below it shifted down 23 rows and otherwise unchanged (0
//     mismatches after the shift), the sheet still B to I as #122 left it.
// No other line differs; the other 42 workbooks are byte-identical.
// v159: PROPERTY'S RATE PER $100,000 OF TIV (wip/property-rate-per-100k, on
// aws 51addc7). Display only. The control: aws 51addc7 reproduces v157 here 48
// of 48. Text-diffed (GUARD_TEXT_DIR both sides, shown, raw and borders): the
// 24 Results workbooks are byte-identical; the 24 statement workbooks move, and
// every moved line is one of:
//   PROPERTY'S CURRENT RATE (36 rows: the Property sheet's and the mixed Pool's
//     Property row, shown and raw) — relabelled "Current Rate per $100,000 of
//     TIV", each figure the engine's per-$100 rate x 1,000 (format #,##0.00).
//     Its % Change Over Prior is worked from the engine's rate, so it is
//     byte-identical.
//   THE MARKET SURVEY SECTION — on the Property sheet the Rate head reads "Rate
//     (per $100,000 of TIV)" and the rate cell "$408.54 per $100,000 of TIV
//     (+6.9%)"; on every Pool sheet each line's rate names its unit ("WC $4.79
//     per $100 (+3.2%)", "Property $408.54 per $100,000 of TIV (+6.9%)"). That
//     is why the one-line WC and GL games move: their Pool sheet's survey row.
// No border, no other label and no other figure moves; no row added or removed.
// v161: THE SAVE KEY v66 -> v67 (pr/residual-market; numbered past every export
// and render baseline on any branch — v159 / v160 are aws's). The control: aws
// fc2e23f reproduces v159 here 48 of 48. Text-diffed (GUARD_TEXT_DIR both sides):
// the 24 Results workbooks move and nothing else — 48 lines, each file's Version
// row ("riskpool_gamestate_v66" -> "riskpool_gamestate_v67") in its shown and its
// raw text; with the key normalised all 48 are identical to the control. The
// statement workbooks are byte-identical. The market model is a hosted room
// option: no single-player or Test player figure moves.
const BASELINE = path.join(__dirname, '../../baselines/SOLO_EXPORT_GUARD_v161.json');

const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

function play(id: string, lines: CoverageLine[], years: number,
              decisions: (y: number, l: CoverageLine[]) => DecisionSet = y => defaultDecisionSet(y)): GameState {
  // ⚠ BUILT AS THE APP BUILDS A SOLO GAME (utils/soloGame): the shock schedule
  // drawn once at the start, on the instance, fired in every world.
  const { setup, instance } = openSoloInstance(
    { poolName: 'G', gameLength: years, startingYear: 2026, instanceId: id, activeLines: lines } as never);
  const { poolState, priorHistory } = runPriorHistory(instance, setup);
  // ⚠ TEN WORLDS SINCE LOSS ENGINE COMMIT 4b, played as the app plays them: the
  // export a player downloads is the AVERAGE across the worlds, so that is what
  // this guards. Loans are declined, as before (none were ever authorized here).
  let gs: GameState = openWorlds({ setup: setup as never, instance, currentYearNumber: 1, isStarted: true, isComplete: false, poolState, lockedResults: [], currentDecisions: defaultDecisionSet(1), priorHistory });
  for (let y = 1; y <= years; y++) {
    const settled = settleWorldsYear(gs, playWorldsYear(gs, decisions(y, lines)), []);
    gs = { ...gs, ...commitSettledYear(gs, settled), currentYearNumber: y + 1 };
  }
  return gs;
}

const SEEDS = ['MAMC6EA4', '6KA6WGLJ', 'ZZTEST99'];
const CONFIGS: { lines: CoverageLine[]; name: string }[] = [
  { lines: ['WC'], name: 'WC-solo' },
  { lines: ['GL'], name: 'GL-solo' },
  { lines: ['Property'], name: 'PR-solo' },
  { lines: ['WC', 'GL', 'Property'], name: 'tri' },
];


// ============================================================================
// THE ARMS. BOTH, NOT JUST DEFAULTS.
//
// ⚠ THIS GATE WAS BLIND TO A REAL CHANGE AND READ CLEAN. At 932246f a field was
// split in two, moving 171 instances under squeezed funding — and this script
// and solo-export-guard BOTH reported 0 changed and 12/12 matching, because
// bookingGiveBack is bit-exactly 0 at default decisions and the split was
// therefore invisible at the only configuration either of them exercised.
//
// "Both gates identical" was a statement about ONE configuration, and this is
// the pair every commit is measured against. THIRD INSTRUMENT WITH THIS
// BLINDNESS: audit-formula-check had it and was given a squeezed arm at 118b1fb
// (which turned one reported defect into eleven), the absolute identity check
// has it and reports it, and this is the one that mattered most.
//
// The squeeze uses EACH LINE'S OWN REACHABLE MINIMUM, not a flat value — WC
// stops at 0.10 (WC_FUNDING_CONFIDENCE_RANGE), GL and Property at 0.30
// (SLIDER_RANGES). Driving all three to 0.10 would test Property at a booking
// bias the UI cannot produce, which overstates the exercise and tests nothing a
// player can reach. Same reasoning, same constants, as audit-formula-check.
// ============================================================================
const MIN_STOP: Record<string, number> = {
  WC: WC_FUNDING_CONFIDENCE_RANGE.min,
  GL: SLIDER_RANGES.fundingConfidenceLevel.min,
  Property: SLIDER_RANGES.fundingConfidenceLevel.min,
};
const ARMS: { name: string; decisions: (y: number, lines: CoverageLine[]) => DecisionSet }[] = [
  { name: 'def', decisions: y => defaultDecisionSet(y) },
  {
    name: 'sqz',
    decisions: (y, lines) => {
      const d = defaultDecisionSet(y);
      return {
        ...d,
        byLine: Object.fromEntries(lines.map(l =>
          [l, { ...d.byLine[l], fundingConfidenceLevel: MIN_STOP[l], fundingAtExpected: false }])) as never,
      };
    },
  },
];

const out: Record<string, string> = {};
for (const arm of ARMS) {
for (const id of SEEDS) {
  for (const { lines, name } of CONFIGS) {
    const game = play(id, lines, 5, arm.decisions);
    // The Year Walkthrough sheet as single player's download carries it (v106).
    const wb = buildResultsWorkbook(game.lockedResults, lines, RESULT_METRICS,
      walkthroughSheetRows(game, walkthroughHeader(game.instance, false)));
    // ============================================================================
    // ⚠ TWO RENDERINGS, HASHED TOGETHER, AND THE SECOND ONE IS NEW.
    //
    // sheet_to_csv emits the DISPLAYED string, not the stored value: a cell
    // holding 42709939.61 under `#,##0` comes out as "42,709,940". That is right
    // for a shape guard — a number format is part of what the reader sees, and a
    // format change should turn this red — but on its own it would have made the
    // guard BLIND TO SUB-DOLLAR DRIFT the moment dollar columns got a whole-dollar
    // format.
    //
    // That blindness would have arrived at exactly the wrong moment. The same
    // commit that added the formats REMOVED the Math.round that used to be
    // applied at write time, so the export now carries full precision for the
    // first time — and hashing only the rendered text would have thrown it away
    // again one line later. `rawNumbers` re-renders the same sheets at full
    // stored precision, and both go into the hash: a format change moves the
    // first, a cent of value drift moves the second.
    // ============================================================================
    const shown = wb.SheetNames.map(s => XLSX.utils.sheet_to_csv(wb.Sheets[s])).join('\n#SHEET#\n');
    const raw = wb.SheetNames.map(s => XLSX.utils.sheet_to_csv(wb.Sheets[s], { rawNumbers: true })).join('\n#SHEET#\n');
    out[`${arm.name}|${id}|${name}`] = sha(Buffer.from(`${shown}\n#RAW#\n${raw}`, 'utf8'));
    // GUARD_TEXT_DIR=<dir> keeps the TEXT behind every hash, one file per export,
    // as render-identity-check's RENDER_TEXT_DIR does: a moved export is then a
    // plain text diff rather than a changed hash. Off by default.
    if (process.env.GUARD_TEXT_DIR) {
      fs.mkdirSync(process.env.GUARD_TEXT_DIR, { recursive: true });
      fs.writeFileSync(path.join(process.env.GUARD_TEXT_DIR, `${arm.name}-${id}-${name}.txt`), `${shown}\n#RAW#\n${raw}`);
    }
    // THE ANNUAL STATEMENT WORKBOOK (v95), the same game, hashed the same two
    // ways under its own key — the template-laid-out statement, one sheet for the
    // pool and one per line (annualStatementExport.ts). From v96 it is the FILE a
    // player downloads (exceljs), read back: the two CSV renderings as above, and
    // every cell's border, which no CSV carries (readBorders below).
    const bytes = await buildAnnualStatementXlsx(game);
    const swb = XLSX.read(new Uint8Array(bytes), { type: 'array' });
    const sShown = swb.SheetNames.map(s => XLSX.utils.sheet_to_csv(swb.Sheets[s])).join('\n#SHEET#\n');
    const sRaw = swb.SheetNames.map(s => XLSX.utils.sheet_to_csv(swb.Sheets[s], { rawNumbers: true })).join('\n#SHEET#\n');
    const sLines = await readBorders(bytes);
    out[`stmt|${arm.name}|${id}|${name}`] = sha(Buffer.from(`${sShown}\n#RAW#\n${sRaw}\n#BORDERS#\n${sLines}`, 'utf8'));
    if (process.env.GUARD_TEXT_DIR) fs.writeFileSync(path.join(process.env.GUARD_TEXT_DIR, `stmt-${arm.name}-${id}-${name}.txt`), `${sShown}\n#RAW#\n${sRaw}\n#BORDERS#\n${sLines}`);
  }
}
}

if (process.argv.includes('--write')) {
  fs.writeFileSync(BASELINE, JSON.stringify(out, null, 2) + '\n');
  console.log(`Captured ${Object.keys(out).length} hashes -> ${BASELINE}`);
  for (const [k, v] of Object.entries(out)) console.log(`  ${k.padEnd(26)} ${v.slice(0, 16)}`);
} else {
  const base: Record<string, string> = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  let diffs = 0;
  for (const k of Object.keys(out)) {
    const match = base[k] === out[k];
    if (!match) diffs++;
    console.log(`  ${k.padEnd(22)} ${match ? 'MATCH' : `DIFF  baseline ${String(base[k]).slice(0, 12)} != now ${out[k].slice(0, 12)}`}`);
  }
  console.log(diffs === 0
    ? `\nALL ${Object.keys(out).length} EXPORTS BYTE-IDENTICAL TO BASELINE.`
    : `\n${diffs} EXPORT(S) CHANGED — intended? If yes, re-run with --write.`);
  process.exitCode = diffs === 0 ? 0 : 1;
}
