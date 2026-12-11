# How the game works

The game as the code runs it today (the `aws` branch). Where comments or older notes disagree, this follows the
code; section 7 lists the disagreements. Any change to how the game works must update this file in the same
pull request.

## 1. Modes

**Single player** (`/solo`). One person runs a risk pool alone. Setup: pool name, length (3–10 years, default 5),
first program year (default 2027), scenario (1–20, random, or a named scenario — Staff Retreat or Test Seed), and the lines (Workers' Compensation, General
Liability, Property). Events ("shocks") are drawn automatically; there is no adverse reserve development.
Locking a year plays it at once. Every decision resets at the start of the next year (section 6), so the player sets
them again each year; the game saves in the browser, including the year's unsaved changes. There is no
market competition (section 5): New Members and Non-Renewal work as the formula in section 5 says.

**Test player** (also on `/solo`). Single player on the host's setup form: the person sets the shock schedule and
an adverse-development level per line (or, Advanced, per line per year), and the Year Walkthrough shows the scenario's seed. No sign-in. During the
game an "Edit game" button opens the host's mid-game panel (section 2), with the same rules; the history reads
"Test player". Single player has no such panel. Test player has no market competition either.

Both show: Introduction · Rate Indication · Annual Statement · Decisions · Decision History · Year Walkthrough. The Introduction shows two memos, the Board's Welcome Memorandum and How to Play (the Investment and
Underwriting memoranda are hidden: `SHOWN_INTRODUCTION_MEMOS` in `src/pages/IntroductionPage.tsx`).

**The Annual Statement** (every mode) lays out the template's sections — Net Income Statement, Balance Sheet,
Underwriting, Contributions, Program Year Totals, Reinsurance — over Prior and five years, then a **Market Survey**
section and a **Decisions** section. The Market Survey is the Market Survey tab's table for the statement's year and
view: in a hosted game every team in the room, the viewing team's row highlighted, from the same standings, for the
statement's own year (turned back to an earlier year, it shows that year's standings and shares), in Ripple Ranking
order with no Team number column; in single player and Test player one row, the player's own pool. The Decisions section runs over the same years as the statement: funding level, Non-Renewal, New Members, per-claim cover, aggregate cover, risk control
and dividend / (assessment) per line, and on the Pool view the asset mix and each line's. Every value is the year's
recorded decision; the history years before play show the prior board's. A sticky index links each section and
marks the one in view. The Excel and PDF downloads carry the Market Survey and Decisions sections too.

**Admin, split into Fixed and Variable** (New-version market rooms with the market on only): in place of the single
General Admin Expense line, the Net Income Statement shows **General Admin Expense — Fixed**, **General Admin
Expense — Variable** and **Total General Admin Expense** (today's figure, its % of Premium under it as before), for
the Pool and each line, in every year column, Prior and All Years included. Fixed is the fixed admin as booked
(below, under the New market): 25% of the line's year-1 admin dollars, growing 3% a year, in each year the line has
a market result; the Pool's is the lines' sum. Variable is the rest of the admin booked — this year's 75% share of
premium and the year's overrun on the whole — so Fixed + Variable is the Total exactly. Any played year a team has
no market result (it never locked) is all Variable. The history years show a split too, for display only: each
line's Fixed is its year-1 fixed admin stepped back 3% a year (2026 = year 1's ÷ 1.03, 2025 = ÷ 1.03², …), and
Variable is the rest of that year's admin. The engine booked all history admin as a share of premium, and it still
does: openings, rates and results don't move. Before year 1 is played there is no year-1 fixed admin to step back
from, so history Fixed and Variable show "—". A line that never had a market result shows Fixed 0 in history too.
A hosted New room with a single team splits the same way: the market runs with one team, so Fixed shows in its
played years. Under the table a note reads "Fixed admin doesn't
shrink when your book does." Every other figure, the Total and every ratio are unchanged. The Excel and PDF
downloads show the same rows and note. Current rooms, New rooms with the market Off (no admin is fixed there),
Single player and Test player keep the single General Admin Expense line. Fixed is worked out from the results (the
year-1 admin and the stored market results), not stored, so a New room created before this, and one from before
the level rescale (no scale stamp), splits the same way.

**Hosted.** A host runs an event for teams on their own devices; viewers watch a team.

- **Host** (`/host`, admin sign-in). Tabs: Game Setup · Teams · Charts · Decisions. Creates the room, follows the
  teams, hands teams to new devices, advances the year.
- **Teams** (`/join/<code>`). Tabs: Introduction · Rate Indication · Annual Statement · Decisions · Decision
  History · Market Survey. No Year Walkthrough; the Rate Indication hides "How the [year] rate was built".
- **Viewers** (`/view/<code>`, or a 6-digit PIN from the lobby). One team's six tabs, read-only.

**The team's status strip** (above the tabs) shows only the team's viewer PIN, and an error message when something
fails (a lock that did not go through, a refresh or a year that failed). Nothing else: no team name or number, lines,
room code, year, lock state, "Saved", who is still deciding or which year is posted. The lock button still reads
"Waiting for host" once the team has locked. A viewer's strip keeps all of these (the team's number and name, lines,
room code, year, locked or still deciding, who is still deciding and the computed year), as that is how a viewer
follows the team.

**No way back to the lobby for a team or a viewer.** Their screens (joining, the status strip, the game's end, a
failed hand-off link) have no "Back to Lobby" button. A team that wants to leave closes the tab, and comes back as
before: the join link, its recovery code, or the host's hand-off. The host keeps its "Main page" link; single
player and Test player keep theirs.

The lobby (`/`) lists open and running events with Join or Watch. Only a signed-in admin sees "Play Solo" and
"Host an Event", but `/solo` itself is open to anyone.

## 2. A hosted game start to finish

**Sign-in.** `/host` asks for an admin username and password; sessions last 30 days. On `/admin` any admin can
add, reset, disable or delete other admins.

**Setup** (Game Setup tab):

| Setting | Default | Notes |
|---|---|---|
| Event name | — | required |
| Pool name | — | not asked: each team names its own pool when it joins (below). A room created before this keeps its host-set pool name for every team |
| Scenario | random 1–20 | 1–20, or a named scenario shown by name (Staff Retreat, Test Seed); the server accepts nothing else |
| Years | 5 | 1–20 on the form |
| First program year | 2027 | |
| Number of teams | 3 | a label; it limits nothing |
| Coverage lines | all three | every team writes the room's lines |
| Adverse development, per line | Low | None, Low (0–5%), Mid (3–8%), High (7–15%) |
| Adverse development by year | Simple | Simple: the level above, every year. Advanced: a table, a row per year and a column per line, set as in Edit game (a level applies from that year onward); it starts from the simple choices, and going back to Simple warns that the per-year choices are lost |
| Shock schedule | empty | add events by year, or Randomise (2–4 events, never year 1) |
| Market competition | Medium | Off, Low, Medium, High (section 5). A room created before the setting reads Off |
| Market model | Standard | Not offered for now: every room created is Standard (`MARKET_MODEL_OFFERED`). A room already created on the Residual market keeps it, and says so on Game Setup, in the change history and on the Teams tab (section 5) |

The host gets a resume code for reopening the room elsewhere, and can hide the event from the lobby.

An Advanced room stores its table as the room's settings by year — the same record mid-game edits write — so
replays, rejoins and Edit game read it unchanged, and its change history opens with each year's starting settings
("Starting settings for 2028: adverse development WC High · GL Low"). A Simple room stores nothing by year and
opens with no history, as before. Test player's Advanced setup works the same way, its history reading "Test player".

**Joining.** A team opens the join link, types its **pool's name** and joins. The name is trimmed, 3 to 30
characters, and must differ from every other team's in the room regardless of case ("Harbour Mutual" and
"harbour mutual" are one name); the join screen says so as it is typed, and the server refuses it otherwise. It is
the team's pool name: the team's own game calls its pool by it (statements, downloads; the welcome memo greets "the Pool") and its top bar
reads "Team 1 | Harbour Mutual". Teams are numbered in join order, and the screens pair the number with the name:
viewers and the host's Decisions and Charts tabs and Game Setup roster. The Market Survey, the host's Teams tab and
the Annual Statement's Market Survey section (screen, Excel and PDF) show the name alone, in Ripple Ranking order. Each new team is shown, once, a 6-digit viewer PIN and a 4-digit recovery code.
Teams can join until the host's first advance; after that only rejoins and viewers.

- **Renaming a team.** The host's Teams tab has a rename button on each row (e.g. for an inappropriate name). The
  new name follows the same rules, shows everywhere at once (the team's own game rebuilds under it on its next
  poll, every played year unchanged), and the change history records it ("Renamed Team 1: Harbour Mutual →
  Bayside Pool"). The team keeps the name it joined with as its handle: its rejoin, recovery code, viewers and
  results are untouched, and a rejoin, a viewer or a recovery may give either name in any case. Renaming back to
  the joined name clears the rename.
- **Older rooms** (created before teams named their pools) keep their host-set pool name for every team and their
  teams' names as they are, whatever their length.
- **Recovery code** + team name moves the team to another device and signs the old one out (the name it joined
  with or its renamed name, in any case). Five wrong tries in 15 minutes lock it for a while.
- **Device hand-off:** the host's Teams tab shows a QR code and link ("Move to new device") that works once, for
  10 minutes, and issues a new recovery code.

**Each year.**

1. Each team sets its decisions and presses **Lock Program Year YYYY**, then confirms. The server stores the
   decisions and marks the team locked. With market competition on, the lock also carries the team's whole rate
   per line (as its game will charge it), its book, and its two market decisions.
2. **Locking is real.** The server refuses a different decision set from a team that has locked the year
   (`ALREADY_LOCKED`); sending the same set again (a retry) is accepted. The host's Game Setup tab shows who has
   locked, who has not ("Waiting on …") and who has reported, and has an **Unlock** button beside each locked
   team: the team's form reopens on what it sent, and it may lock again with different decisions.
3. **Only the host's "Advance to year N" button moves the room on.** It does not wait for locks: the host can
   advance with teams unlocked, or with none. There is no timer, deadline or automatic advance. A team that was
   unlocked and did not lock again has that year's set dropped at the advance, so it plays the year's reset
   decisions (below). With market competition on, the advance also runs the year's **market step** once, on the server,
   and stores each team's result with the room (section 5).
4. After the advance each team's browser notices within seconds, plays the year, and posts a results summary.
   The opening position (year 0) is posted when a team first loads.

**Mid-game edits.** The host's Game Setup tab has an "Edit game" panel listing the current year and every
later year: each year's shock events (add or remove) and each line's adverse development level (None / Low / Mid /
High; a level set in a year applies from that year onward). Played years are not listed and cannot be changed.
If any team has already locked the current year, the host is told which and can apply anyway; their decisions
stand and the year plays on the new settings. Every team gets the same change. Teams are not told: a development
change shows only in their results, and a shock through the news banner in its year, as any shock does. The room
records each change (who, what, which year, when), shown to the host only.

**A team that does not lock a year** is still played, on the reset decisions (section 6), never on an earlier lock. With market competition on, the market counts it at the rate those decisions
give: when each team's browser posts the year before's results, it also sends its rate, book and market decisions
at the reset, and the server uses them if the team does not lock. A team whose browser has posted nothing for the
round stays out of the market that year. The host's "Waiting on …" line says this before an advance. A team posts
only while its browser is open; until then its row reads "[year] not reported yet". Loans are always declined in
hosted games. (A room created before the reset keeps the old rule: an unlocked team plays, and the market counts
it at, its last lock.)

**The end.** The advance past the last year completes the room ("Session complete"); the event leaves the lobby.
Rooms are kept 7 days.

## 3. Where the game is worked out

**In the browser.** The simulation runs only in each team's and viewer's browser. The server never runs it: it
stores settings, decisions and posted summaries, moves the year, and works out market shares. The one game step
it does run is the market step (section 5), from the rates the teams locked with, once per year at the advance.

**Rebuilt, not saved.** On every load, on any device, a hosted team's browser rebuilds the game from the room's
scenario, lines, shocks and development levels, then replays each played year on that year's stored decisions
(`buildTeamGame`, `replayTeamYears`), so a new device lands in the same place. Each year replays on the settings
in force in it — the shock schedule is kept by year, and a mid-game edit stores levels by year
(`developmentLevelsByYear`) — so an edit never changes a played year. A room never edited reads its setup
settings for every year. Each year also replays on the team's own stored market result for that year
(`setup.marketByYear`), so a rejoin on another device, and a replay after a mid-game edit, land where the team
played. Single player saves decisions and averaged results in the browser and replays them on reload.

**100 worlds.** Each year runs in 100 worlds sharing decisions, the rate and the events, differing in loss luck
and investment returns. Screens show averages and a surplus range.

**Stored per room:** settings and shock schedule (with any mid-game levels by year and the edit history), the current year, the roster (name, number, lines, locked and
posted years, hashed credentials, viewer PIN), market shares by year, and with the market on each year's market
step (every team's input, who was missing or stale, every team's result, and the members dropped that year, which the next year's outside supply refills).
**Per team, per year:** the locked decisions (and, with the market on, the rate, book and market decisions sent
with them), the team's own market result, and a posted summary (surplus, combined ratio, premium to surplus, rate and change, admin ratio, loss
figures, the decisions played). Full results, claims and the worlds are never stored — they are replayed.

## 4. What teams and the host see of each other

**Market Survey (teams, viewers) and the Teams tab (host)** are one table, on the pool or a line: team, Ripple
Ranking, premium to surplus, rate and change, admin expense, combined ratio, net surplus, market share. A team's own
row is highlighted. The rate is per $100 on WC and GL and per $100,000 of TIV on Property (section 6); on the pool
each line's rate is labelled with its unit.

- **Order:** rows run by Ripple Ranking, 1st at the top. Teams tied on a rank stay together, by name; a team with
  nothing posted for the year comes last.
- **No team number:** the table shows the team's name alone (the number is still on the other screens above).
- **A year selector:** year 0 (the opening, e.g. "2026 (opening)") through the latest played year, opening on, and
  following, the latest. Every column — the ranking, premium to surplus, rate and change, admin, combined ratio,
  net surplus and market share — shows the chosen year, from the summaries teams posted for it; year 0 shows the
  opening position. The line view works the same on every year.
- **What a team receives:** every known year's standings, slimmed to these figures, and every year's shares, so the
  selector needs no further request. The server reads every team's posted results for this (one query), a read
  that grows with teams × years.

**Ripple Ranking** is a placeholder until the real ranking is designed: rank by the pool's net surplus ("1st",
"2nd"…), ties sharing a rank, the same on every line view (`utils/rippleScore.ts`).

**Market share** is a team's exposure over the room's on a line. For the **pool** it is the simple **average of the
team's line market shares**, over the lines in the room (`marketShares.poolShareOf`): 52% WC, 48% GL and 50%
Property reads 50%, and a WC-only room's pool share is its WC share. (It was the team's share of the room's
premium until this change; a room stored before it reads back as the average.) It is fixed once every team that
locked has posted the year, is display only, and never enters a simulation. The notes under the table, and the
Annual Statement's Market Survey section in a hosted game, say how the pool's is worked out.

**The top bar** (Surplus, Combined ratio and, in a hosted game, Market Share) reads the **pool** on every tab — the
pool's market share is the average of the team's line shares, as on the Market Survey. Only on the Decisions page,
with a line selected, does it show that line's figures. A "Showing" chip says which: Pool, WC, GL or Property.

**The host also sees** each team's decisions for completed years, and charts of surplus, exposure and losses.
The Teams tab is the same table as a team's Market Survey; the host's market columns (Exposure moved, Book risk)
and the Charts tab's Book risk line were taken off the screen.

**A team is not shown its market results** (market on): who wanted to leave, who left and how its appetite filled
appear nowhere on a team's screens, and no longer on the host's either. The server still stores them and the
team's game plays them (its book and book risk), on every replay. A team sees their effect in its own figures and
in the Market Survey's shares.

**Nor any market explanation.** With the market on, no note on the Decisions page or the Market Survey explains it,
and the sliders read the same as in every other room: "Non-Renewal" and "New Members".

**Private:** decisions are not shown to other teams, and full statements stay the team's own. The seed is shown
only in Test player (its Year Walkthrough): the host's bar shows the room code, the version and the scenario (its
number, or a named scenario's name), and no seed. But a viewer sees the watched team's decisions (section 7).

## 5. Underwriting today

**The book** of each line is one exposure figure (WC about $916M, GL $615M, Property $9.6B at the opening) — no
member list. The six pre-game years (2021–2026) grow it by the prior board's New Members (below) to that opening;
teams on one scenario open identically. In play it moves only through the two sliders, a Member Withdrawal event,
and a cap at the market's size.

**The prior board** (the pre-game, 2021–2026, `PRIOR_BOARD`). Each history year it funds at 65% on each line's
table, adds New Members drawn around 5% (2% spread, seeded per scenario; 2021 adds none; new exposure at the 20%
penalty that year), renews everyone (Non-Renewal 0%), buys the $19M xs $1M per-claim cover and the 125/50
aggregate cover, and holds its invested assets at 20% cash / 75% bonds / 5% equities. These are recorded as the year's decisions, so the Annual Statement's Decisions section shows
them. The history ends on today's 2026 book: each earlier year is the next year's book over (1 + its New Members).
Each line starts the pre-game on its paid-in capital — WC $2.0M, GL $8.0M, Property $8.5M, round figures (they were
$0, $8.06M and $8.53M, solved to land the seeds on target on average) — and opens where the history ends. The round
figures lift every WC opening surplus by about $2.4M (the $2M and six years' investment income on it) and lower GL's
and Property's by under $0.1M; year 1's premium does not move, so WC opens 10–18% thinner in premium to surplus than
before. No scenario now opens within 5% of its targets on every line; the worst is 19.8% off (scenario 10's WC). Each scenario plays one fixed seed, picked from 1–120,000 so its opening landed within 5% of the
scenario's premium-to-surplus targets on every line (measured at Expected with no cover) and its ten years run
steadily. The board's mix moving to 20/75/5 shifted every opening surplus by up to about 3.6%; the seeds were kept,
so 13 of the 20 opened within 5% on every line (worst 7.3%, scenario 6's WC) until the round capital above. Scenario 20 was
re-picked on today's pre-game: seed 76975, the steadiest of the seeds opening within 5% of its targets (within 4.7%
on every line, its 2027 rates up on every line). Its old seed plays on as the named scenario **Test Seed**, beside
**Staff Retreat** (seed 82670); a named scenario is offered and shown by name, has no target and is never the
random pick.

**Member risk.** Inside the loss draw the book is split into 100 notional members with random risk scores (30%
spread), redrawn yearly. They only shape the year's randomness; nothing selects on them.

**The sliders** (per line, 0–10% in 1% steps, default 0%): *Non-Renewal* and *New Members*, in every room and in
Single player. Under each, its premium in dollars: "Premium not renewed: $X" and "Expected premium from new
members: $X".

**The formula** (`bookUnderwriting.ts`), with book E, non-renewal a1, new business a2:

- exposure this year = E × (1 − a1) + E × a2;
- the renewing book's loss per unit × (1 − 0.5 × a1); new business costs 20% more in its first year;
- so expected ordinary loss = cost per unit × E × [(1 − a1)(1 − 0.5 a1) + 1.2 a2]. Pricing learns it through
  experience.

**One team does not affect another — unless market competition is on.** With it Off (and in Single player and
Test player) each book is independent; market share is display only; shared events hit every team alike.

### Market competition (hosted rooms, Low / Medium / High)

Members move between the room's teams on price, by formula — there are no individual members. Every value is in
`pricingParameters.ts` ("MARKET COMPETITION"), with its reason and the measurements behind it; the step is
`utils/market/marketStep.ts`, run by the server at the advance (`session/market.ts`).

**Decisions change meaning** (per line, market on):

- **New Members = appetite** (0–10%, default 0%): the most the team takes in this year, as a share of its book.
  Members come only from dearer teams' leavers and outside supply — never from other teams' dropped members.
  Newcomers bring their actual risk; there is no flat 20% new-business load.
- **Non-Renewal** (0–10%, default 0%): the team keeps today's relief (its remaining book's losses × (1 − ½ × the
  share)); the dropped members leave the market, and no team takes them. (An "Accept non-renewed members" switch,
  default No, was removed; the behaviour is fixed at No.)

**The market step**, per line, once a year, from the rates teams locked with:

1. **Fade.** Each team's book risk moves 50% back towards 1.00.
2. **Pair gap** = the dearer team's whole rate (risk control and reinsurance included) ÷ the cheaper team's − 1.
3. **Willing leavers** = k × (pair gap − 1%)² per cheaper rival, averaged over the N − 1 rivals and × 4, drawn
   ±20%, capped at 15% of the book. k per line: Medium WC 0.600 / GL 0.618 / Property 0.617; Low half of
   Medium, High double (calibrated on the stretched funding tables below).
4. **Leaver quality** from five risk buckets (0.60 / 0.80 / 1.00 / 1.25 / 1.60, each ÷ 1.02), tilting towards the
   best as the gap grows; at a 10%+ gap the average leaver is 0.90 (Low), 0.80 (Medium), 0.70 (High). Dropped
   members average about 1.5×.
5. **Matching**, never past a team's appetite: (a) good leavers go to cheaper teams, weighted by how much cheaper,
   the cheapest picking the best first; (b) outside supply — 2% of the room's book plus last year's dropped
   members, about average risk — is shared by a **wide taper**: every team is eligible, with weight 1 at or below
   the room's average rate, falling in a straight line to 0 at 20% above it. Each team gets the supply by weight,
   capped at its appetite, and what a full team cannot take passes to the others by weight. Every team's outside
   newcomers carry the **same mix** (the average risk of the year's draw); the cheapest no longer pick the best.
   This replaced a cutoff (only teams at or below the average, cheapest first, up to the whole appetite), under
   which a team just over the average got almost nothing while one just under filled its appetite. No team
   takes another's dropped members: they leave the market and are refilled by the next year's outside supply.
   Unmatched leavers stay (and start fresh next year).
6. **Results.** Exposure moves with the members; the new book risk is the exposure-weighted risk of who stayed and
   who came. Book risk multiplies the team's ordinary losses for the year.

Every draw is seeded by the room, team, line and year, so the step is the same wherever it runs. A team's rate is
struck on its book before the moves, so the rate it locked with is the rate it is charged.

### The market: New for every room created (and Current for older rooms)

**Every room created plays the New version** (pr/market-new-only). The host no longer chooses a version: room setup
offers only the market's Off / Low / Medium / High (default Medium), and a create request asking for Current is
refused. The room stores its version (`marketVersion: 'new'`) and its level table (`marketScale`), and each year's
stored market step carries them (`version`, `scale`), so a rejoin or replay plays the same market. Game Setup and the
change history name only the level.

**Older rooms keep the version they were created with.** A room created while the host could choose Current — or
before versions existed — has no version stored and still plays the Current market described above, unchanged; its
Game Setup says "This room plays the older Current market, as it was created", and its change history adds "the older
Current market". The Current code path stays for those rooms. Single player and Test player have no market.

**New** is the reworked market (first offered for review as a host choice, then made the only version). It uses the
Off / Low / Medium / High setting, compares the same whole rates (cover included), and changes four values per level
plus the admin:

| | Low | Medium | High |
|---|---|---|---|
| k (WC / GL / Property) | 1.200 / 1.236 / 1.234 | 1.650 / 1.700 / 1.697 | 2.100 / 2.163 / 2.160 |
| Average leaver at a 10%+ gap | 0.75 | 0.70 | 0.65 |
| Leaver cap | 20% of the book a year | 22.5% | 25% |
| Book risk fade | 35% a year | 30% | 25% |

- **The levels were rescaled** (`MARKET_NEW`): Low is unchanged; High is what Medium was; Medium is new, halfway
  between them on every setting; the former High (k 3.600 / 3.708 / 3.702, leaver 0.55, cap 30%, fade 20%) is dropped
  for new rooms. A New-version room is stamped with the table it was created on (`marketScale`), so a room created
  before the rescale — at any level, the former High included — keeps playing the values it started with
  (`MARKET_NEW_SCALE_1`), and its Game Setup says so. Why: each level's best price now steps up from High to Low. On
  the six-team rate curve (fixed admin 25%, events off; Staff Retreat, Test Seed, scenarios 20, 16 and 1) the best
  price is Low +15% (+10% on scenario 1), Medium +10% on all five, High +5% (scenario 16 ties +5% and +10%); −15% is
  the same at every level. In a realistic five-team room (45–85%, WC only, scenario 4, no events, eight room codes)
  first place is High 65% 3 / 75% 5, Medium 75% 8, Low 85% 7 / 75% 1, and the 85% team keeps 39% / 48% / 62% of its
  book; in a realistic 15-team room it is High 70–80%, Medium 80% 5 / 85% 3, Low 85% 8.
- **Buckets widened.** The five risk buckets are widened in log space — each (raw ÷ 1.02) to the power 1.25 / 1.5 /
  1.75 (Low / Medium / High), renormalised so the even mix still averages 1.00 — and the average leaver at a 10%+ gap
  is 1 − that power × 0.20. The widened buckets also carry the outside supply's draw.
- **Intake slightly better than average.** The members a team takes in — price leavers from dearer teams and
  outside members — arrive at a fixed quality of 0.95 (book-risk effect; 1.00 is average), not at the leavers'
  much better quality. The
  team that loses them still loses its better members, so its book risk rises as before. Why: with inherited quality
  the cheapest team rode free, taking the dearer teams' best risks while spreading its fixed admin over a growing book.
  In a five-team room at 45 / 55 / 65 / 75 / 85% funding (WC only, scenario 4, no events, eight room codes) inherited
  quality put the 45% team first in 8 of 8; at average quality the 65% team is first in 7 of 8 and the 45% team last
  in 8 of 8. It does not soften the dearest team, which still shrinks and falls behind. The value was first 1.00
  and is 0.95 so a growing team keeps a modest benefit: in that room 2031 surplus moves from 15.4 / 23.6 / 28.3 /
  27.1 / 19.5 ($M, 45% to 85%) at 1.00 to 17.0 / 24.9 / 29.0 / 27.5 / 19.5 at 0.95, the middle team is still first
  in every room code tested (16 of 16, with the three-team 35% / Expected / 85% room), and the cheapest team stays
  at least $11.2M behind it.
- **Fixed admin** (New-version rooms with the market on only, every level): each team's admin booked on a line is
  25% of its year-1 admin dollars on that line, growing 3% a year, plus 75% of this year's admin as a share of
  premium; the year's admin overrun then applies as before. The member charge is unchanged — the rate still prices
  admin at 20% of premium — so a book lost to price leaves its fixed part behind. Current rooms, rooms with the market
  Off, Single player and Test player book admin as before. The Annual Statement shows the fixed part on its own
  line (General Admin Expense — Fixed, above). The share was 50%; it is 25% to ease a shrinking team's
  admin. In a five-team room at 45 / 55 / 65 / 75 / 85% funding (WC only, scenario 4, no events, eight room codes)
  the 85% team's 2031 admin falls from 30.0% to 25.1% and its combined ratio from 146.6% to 141.8%; it still loses
  61% of its book (the share moves cost, not members). Accepted with it: moderate overpricing (about 75–80% funding)
  can come out ahead — the 75% team is first in 5 of 8 codes there (the 65% team in the other 3), and in a realistic
  15-team room 70–75% and 80% split first place 4–4 — and on the rate curve +15% beats 0% by up to 0.08 on two seeds
  (scenarios 20 and 16, Medium, events off).

Why: measured in hosted rooms, today's market pays for overpricing at every setting (the 15% leaver cap saturates
and the 50% fade erases the selection). With the New values a team's surplus peaks near the indicated rate. Every
value, its reason and the measurements are in `pricingParameters.ts` ("MARKET VERSION") and `docs/PARAMETERS.md`.

### The market model: Standard or Residual market (host option)

**Not offered for now** (`MARKET_MODEL_OFFERED` is false): room setup shows no Market model selector and every room
created is Standard; the Residual market stays in the code, and a room already created on it keeps playing it. When
offered, on room setup, with the market on, the host picks the **market model**: **Standard** (the default) or **Residual
market**. Standard plays exactly as above. The model is stored with the room and with every year's market step, so
replays and rejoins read what was played; a room created before the option reads Standard. Single player and Test
player have no market and are unchanged. Game Setup and the change history name the model, and a Residual market
room's Teams tab says so above the table.

A **Residual market** room, at every level:

- **No outside supply.** No 2% of the room a year arrives, and dropped members are not refilled.
- **Books grow from their own members.** Every team's book grows each year by an exposure trend — WC 3%, GL 3%,
  Property 4% — at the start of each played year, by the market or by the sliders alike, with no new-business penalty.
  The room's pre-game history grows the same way and still ends on today's 2026 book.
- **A lower loss trend per unit:** WC 2.9%, GL 6.85%, Property 2.9% a year (in place of 4% / 8% / 5%), at the draw, in
  pricing and in the shocks' cost, in play and in the pre-game. It is calibrated so the room's total losses grow at
  today's pace with the books growing (realistic 15-team room: net incurred +10.5% a year against +10.4%); the opening
  surplus is about $1M lower.
- **The residual market (RM)**, one per line, hidden: it holds non-renewed members, members withdrawn by a Member
  Withdrawal, and members leaving through the second exit, all at 1.10 risk. After rival leavers, each team's remaining
  New Members appetite is filled from it (cheaper teams first, as the outside supply was shared), at 1.10. It has no
  results of its own and is not in market share.
- **Two-part leaving.** Price leavers move to cheaper teams with appetite as before, and those no cheaper team has room
  for stay. A team priced more than 7.5% above the room's average rate also loses 40 × (gap above average − 7.5%)² of
  its book a year to the RM (at most 25%), drawn at the leaver quality, so its book worsens. Nothing goes to the RM
  for a team only slightly above average.

Why: in Standard a team priced far above the room keeps its book — its leavers can only go to a cheaper team with
room — so gross overpricing pays: on the six-team rate curve (Staff Retreat, Test Seed, scenarios 20, 16 and 1, events
off) +25% is the best price on every seed. In a Residual market room +20% and +25% end below pricing at 0% on every
seed at Medium and High, and the best price stays +10% (Medium) / +5–10% (High). In the realistic 15-team room the room
grows 3.3% a year (Standard 1.9%); the 85% team loses 7–9% of its book a year to the second exit and falls to about
12th–15th of 15, the 80% team loses 0.1–0.3% a year and keeps its rank, the 75% team none, and first place is
unchanged. The second exit was tried at 5%, 7.5%, 10% and 15% above average; 7.5% at strength 40 is the only setting
that spares the 80% team, penalises the 85% team clearly but less severely than 5%, and keeps +20–25% below 0%. Every
value, its reason and the measurements are in `pricingParameters.ts` ("THE MARKET MODEL") and `docs/PARAMETERS.md`.

## 6. Pricing and results in brief

**The rate**, per line (`quoteNewRateStack`):

> rate = pure premium × funding factor ÷ (1 − admin 20% − risk control %) + reinsurance

- **Pure premium:** the last five complete accident years, a year behind (2027 uses 2021–2025), developed to
  ultimate, shock dollars removed, trended (WC 4%, GL 8%, Property 5% a year), plus ALAE (11% / 15% / 3.5%) and
  ULAE (5%). Before history exists, the expected loss cost.
- **Funding factor:** 1.00 at "Expected", otherwise from a table by funding level (30–90%; the prior board funds at 65%, and every year opens at Expected). Each
  line's table is stretched about 1.00 so its 95% stop is WC 1.30, GL 1.25, Property 1.25; in year 1 that puts 30%
  funding about 8–10% below Expected's rate and 90% about 19–23% above. Required capital reads the same table.
- **Reinsurance** is added at its price, outside the divisor.
- **Pricing never sees shocks:** a shock-free twin of the game supplies the experience.
- **Units shown:** WC and GL rates are shown per $100 of payroll or exposure. Property rates are shown **per
  $100,000 of TIV** (the engine's per-$100 rate × 1,000, to the cent) on the Decisions page, the Rate Indication
  (including "How the rate was built"), the Annual Statement's Current Rate (screen, Excel and PDF), the Market Survey
  and the host's Teams tab. This is a display change only: the engine, premiums, results, rate changes in % and the
  market's comparisons (which use ratios) are unchanged. Where lines appear together (the Pool view), each rate is
  labelled with its own unit. The Year Walkthrough audit still shows the engine's per-$100 figures.

**Decisions, per line:** funding; non-renewal and new members; dividend or assessment (−$15M to +$15M); risk
control (0–5% of the rate before reinsurance); a per-claim cover (None or one of eight layers, e.g. $9M xs $1M);
an aggregate cover (none, 110/50, 125/50, 150/50); loan repayment while a loan is open. Pool-wide: the asset mix
(default 20% cash, 75% bonds, 5% equities — the prior board's, in every mode). The pre-game history is played on the
prior board's decisions (funding at 65%, covers $19M xs $1M and aggregate 125/50), so the opening position is theirs.

**Every decision resets at the start of each round, year 1 included** — single player, Test player and hosted teams —
so the team sets them again each year. Every year opens on the **reset**: funding at Expected; no cover (per-claim
None, aggregate none); New Members, Non-Renewal and risk control 0%; no dividend or assessment; the default asset mix
(20% cash, 75% bonds, 5% equities). **Year-1 rates drop from 2026's:** year 1 opens at Expected with no cover where
the prior board funded at 65% and bought covers, so a team that locks year 1 untouched pays less than the history's
last year unless it sets funding and covers back up. Within a year, changes not yet locked are kept as now (a reload
restores the year's draft, not last year's). A hosted team that does not lock a year plays the reset for it (section
2). The Annual Statement's Decisions section records what was actually played each year.

**Assessment rules (games started under `assessmentRules: 2`).** An assessment is the dividend's mirror, line by line,
on the same figure: the line's opening surplus, which is last year's closing (year-end) surplus as the Decisions screen
shows it. A dividend needs a positive surplus and is paid up to that surplus, taking the line down to zero at most; an
assessment needs a negative surplus and is charged up to the deficit, bringing the line back to zero at most. At exactly
zero, neither. Both use the same $15M cap and no rounding. The Assessment/Dividends slider moves in whole $1M steps and
its last stop on each side is the exact limit — the deficit on the assessment side, the surplus available on the dividend
side — so a line at −$7.5M stops at 0, 1, …, 7 and 7.5, a line with $1.2M of surplus at 0, 1 and 1.2, and a line with no
surplus cannot move the dividend side at all. The label above the slider is therefore always the amount paid or charged
("Assessment $1.55M", "Assessment charged: $1.55M"). A decision saved or locked before the stops (a $2M lock on a $1.55M
deficit) is not rewritten: the slider shows it held to the stops, and the engine's clamp charges the same. The screen says "Assessment limit: up to $4.20M (this line's surplus
is −$4.20M)", or "Assessments are only available when this line's surplus is negative." No assessment is allowed in the
final year (a dividend still is). The engine clamps any locked assessment to the limit, the same dollars in every world,
read from the shown (averaged) year-end row; the dividend's cap, unchanged, reads each world's own surplus. The same
rules apply in single player and hosted games. In a hosted game the market sees an assessment: at the advance that
charges it, the line's rate is compared as locked rate × (1 + assessment ÷ the struck member charge), using the
assessment actually charged after the cap (the server re-reads the limit from the team's own posted year); dividends
are not part of the comparison. The Market Survey, the statement's Survey section and the host's Teams table show the
locked rate with a note on any line that assessed, e.g. "6.42 (7.06 with assessment)". Games and rooms started before
the rules keep the old unlimited assessments and are replayed unchanged.

**Cover costs twice its table price** (`COVER_PRICE_FACTOR`, ×2.0, in the parameters file) — the per-claim layers
and the aggregate covers alike, in every scenario and mode, and in every year: the prior board's pre-game history pays
the doubled price too, so each scenario's opening surplus and premium-to-surplus reflect it (the scenario seeds are
unchanged; the opening bars were restated to what they now achieve). Recoveries, attachments and limits are unchanged.
The prices on the Decisions page, the Rate Indication and the statements are the doubled ones, which the engine
charges. Why: with GL and Property large claims, cover was too clear a choice at the table's price; doubling makes it
cost more in quiet years. A team that buys back the prior board's covers therefore pays about what the history paid
for its reinsurance in 2027 — the history paid the doubled price too — so the price of cover adds no jump to its 2027
rate.

**Where the rest comes in:**

- **Shocks:** single player draws from a 12-event catalogue (about 0.3 a year, from year 2); hosted rooms use
  the host's schedule. An event can surge a line's normal losses, add one large claim, strengthen old reserves,
  cut investment returns, or take 25% of the book.
  *Legislation Change* (#4) and *Workers Comp Legislation* (to players, *Workers Compensation Legislation: Increased
  Medical Fee Schedule*; #5, formerly "WC Reform") change the law, so their cost lasts:
  - **In the year it fires, once:** Legislation Change brings one large GL claim, $7–40M (grown with GL's trend and
    book like every event claim), and no surge. Workers Comp Legislation surges WC's normal losses 35–75%, and
    brings no large claim.
  - **From that year to the end of the game:** the line's adverse development range steps up 2 points at both ends
    (GL for Legislation Change, WC for Workers Comp Legislation), on top of the level set for each year — simple,
    advanced or Edit game. It does not fade. A second such event on the same line adds its step too, but a line's
    steps total at most 3 points. Rates do not include it (pricing never sees shocks).
  - Neither strengthens reserves for three fading years any more; the step replaces that. Their event text tells
    players the new law or fee schedule applies to existing claims too — not how much or for how long (below).
  ⚠ Whether a game prices for shocks is fixed when it starts: one set up with no events and given one mid-game
  has it fire in its year, but its rates and the covers offered stay as the game began (the switch, `shocksOn`,
  is pinned at the first edit so replays agree).
- **Large claims** come only from those events.
- **What players are told about an event:** every event, in the year it fires, gets a news banner: its player name, one sentence, and which of the team's lines it touches (Large
  Investment Loss names no lines: its sentence says what it touched). Nothing else — no region, no figure, no
  duration, no line on older claims or on what to expect. The sentences, verbatim:
  - Earthquake — A major earthquake strikes, damaging buildings and injuring people at work.
  - Winterstorm — A severe winter storm brings heavy rain, snow and flooding.
  - Wildfire — A wildfire spreads, burning buildings and land.
  - Legislation Change — A new law widens what injured parties can recover, on both new and existing claims.
  - Workers Compensation Legislation: Increased Medical Fee Schedule — The state raises the medical fee schedule, so
    treating injured workers costs more.
  - Economic Recession — A recession takes hold, and members and their workforces feel the strain.
  - Nuclear Verdict — A jury returns an exceptionally large award in a liability lawsuit.
  - Social Inflation — Juries and claimants push liability awards and settlements higher.
  - Pandemic — A pandemic spreads, and illness among workers rises.
  - Economic Inflation — Prices rise quickly, and the cost of settling claims rises with them.
  - Large Investment Loss — Financial markets fall sharply, and the pool's invested assets lose value.
  - Large Member Withdrawal — A large member has left the pool.

  A regional event's name carries no region on the banner, on the Results page's events card,
  in the "Events This Year" results row, or in the claims list and download (the Results page and the claims are
  hidden today); the engine still places its large claim in the region it draws, and the Year Walkthrough keeps its
  region row. The Results card no longer says "in force since year N". An event is announced once, in the year it fires (the *Events so far* list on the Decisions page is removed; past
  events stay on the Year Walkthrough, the statements, the exports and the charts): no later year carries a note while
  an effect is in force, since that would show when it ends. Hosts keep the full details (the schedule, the
  Parameters page, Charts' Events key).
  - **Names:** each event has one player name — the banner, the Year Walkthrough, the statements
    and the claims download all use it (*Large Investment Loss*, *Economic Recession*, …). Hosts keep their own
    names, written one way on every host screen: "#5 Workers Comp Legislation". On Charts the tick under a year
    shows the event's number and an *Events* key above the charts gives each in full with its year.
- **Adverse development** (hosted and Test player): each open prior year's outstanding grows by a drawn rate
  (plus 2–3 points on a line once Legislation Change or Workers Comp Legislation has fired, above).
  - **The ranges, drawn evenly each year for each open prior year:** Low 0–5%, Mid 3–8%, High 7–15%. They are the
    same in every mode that has a level: a hosted room (simple or advanced), Test player and Edit game. Single player
    has none.
  - **Unpriced:** no level adds anything to the rate; development reaches the rate only as it shows up in the
    experience.
  - **Why narrowed (they were Low 1–5%, Mid 5–15%, High 15–20%):** the old Mid and High swamped even 90% funding.
    Measured in a 16-team room (the eight player types, two seats each), five years, market Medium, no events,
    every line at one level, scenarios 1, 6 and 16:

    | Level | 90% team's mean combined ratio, old → new | 90% team's year-5 surplus ÷ opening, old → new |
    |---|---|---|
    | None | 88% | ×2.59–3.05 |
    | Low | 91–92% → 90–91% | ×2.33–2.66 → ×2.38–2.73 |
    | Mid | 99–100% → 94–95% | ×1.63–1.68 → ×2.09–2.32 |
    | High | 109–110% → 101–102% | ×0.53–0.83 → ×1.51–1.54 |

    At the old High even the 90% team lost 17–47% of its surplus in five quiet years, and the 65% team went below
    zero in two of the three scenarios. With the new ranges no team of any type went below zero at any level.
- **Per-claim covers** pay on large claims; **the aggregate cover** pays on the year's attritional losses (normal
  plus surges) above its attachment. Both are offered in every game.
- **Risk control** is charged in the rate and booked as an expense; it cuts that year's normal losses by,
  on average, its cost. It never touches surges, large claims or older years.
- **Investments** earn by asset mix; a line ending negative may borrow from the others (single player only).
  One mix, 20% cash / 75% bonds / 5% equities, runs from the prior board's 2021 into the played years' default
  (`PRIOR_BOARD.assetAllocation`, `ASSET_ALLOCATION_DEFAULT`): a public pool's posture — cash for liquidity, a token
  equity holding — and the portfolio a team inherits is the one it starts with. Each history year earns the average
  of ten market draws class by class (`PRE_GAME_MARKET_DRAWS`), so its 5% in equities earns the mean of ten equity
  draws (about a 5.8% SD a year, not 18%); a played year draws one market. Against the old 10/80/10, investment
  income runs about 5% lower and a Large Investment Loss costs about a fifth less (its hit: bonds −5%, equities
  −20%, cash nothing); the game's balance does not move.

## 7. Anything surprising

- **Viewers see live decisions.** A viewer needs only the room code and team name, and gets that team's full
  decision history — including a locked year not yet played. That is more than the host sees, though comments
  say decisions stay private until played.
- **Every team's market share is shown to every team**, though the contract's comments say a team never sees
  another's.
- **Posted results are trusted** (never checked by the server); they feed others' displayed shares and ranks.
- **The admin gate is on screen only:** `/solo` is open; the server never checks an admin to create a room.
- **"Number of teams" limits nothing;** the last advance button reads one year past the game ("Advance to year 6"
  in a five-year game).
- **Comments and one on-screen line say teams pick their lines;** the host sets them.
- **Member risk scores exist** in the loss draw, though several comments say there are none.
- **Stale comments** call the rate stack off (it prices every rate), say "ten worlds" (100), single-player
  shocks off (on), routine large losses on (off), risk control unread (live), and the default cover "the middle
  option" (None).
- **Cover prices assume large claims some lines can't get.** WC's only large-claim event is Pandemic (under 1% a
  year), and a hosted room with no scheduled event has none, so its covers never pay.
- **The aggregate cover is titled "Aggregate Stop-Loss Coverage",** not the dormant aggregate stop the parameters
  also describe; and the Decisions page says "Choose one cover" with it sitting beside the per-claim cover.
- **The lobby's "Delete" only hides an event;** its game and links keep working.
- **The recovery code is 4 digits,** cut from a specified 12 characters; the rate limit is the defence.
