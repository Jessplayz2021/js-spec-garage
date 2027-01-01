# JS SPEC // GARAGE DRAFT

> Front grip. Rear problems.

A car-building draft game played on your own Matsumi Climb data. Every car on your JS SPEC // MATSUMI board is already a modified JS Spec build, so there are two ways to play: **Re-spec** a real build to a new class (strip parts to take it down, add parts to push it up), or build a car **From stock** towards a class cap. You lock in, and a model fitted on your real runs predicts your Matsumi time and where it would land on the board. Then you go and set it for real and see if you beat the call. The starting tune comes from JS SPEC // TUNE's own maths. It needs only plain Node: no npm install, and your data stays on this PC.

It's part of the **JS Spec** family of small local apps by [Jessplayz2021](https://github.com/Jessplayz2021): Matsumi (the run board), Tune (the tuning calculator), Garage Draft and a hub that ties them together. Each one runs on your own PC, listens only on `127.0.0.1` and needs nothing but Node.

![The home screen: your showroom car on a turntable, the mode picker, then a daily or a random deal](docs/screenshots/lobby.png)

## Features

- **Two modes.** *Re-spec* (the default) deals your real builds as they stand, each with a new class target. *From stock* deals stock cars from the official FH6 car list or your own stock specs.
- **Daily and free drafts** in both modes. A seeded daily deal (same board, same day, same cards) or a random one.
- **A real build screen.** Nine part categories with PI and credit costs, budget and PI meters, and a balance meter for the "JS Spec" handling zone. In a re-spec every option is priced from what's on the car now.
- **An honest prediction.** A re-spec starts from your real time; From stock uses a median isotonic curve fitted on your runs. Documented adjustments, a ± band you can trace, and where the time would land on your board.
- **Stock specs** for each car (class, PI, drivetrain, optional power and weight), filled in from the FH6 list or by you, once per car.
- **A starting tune** for the exact build, using JS SPEC // TUNE's maths (when Tune is installed next to it).
- **Scoring, streaks and 15 trophies** once you log the real time, plus a copyable result card.
- **The calling record** on the History page: how the model's calls have held up against your real runs (how many landed inside the band, the typical miss, which way it leans, recent form), for every game or just one.
- **About the model:** the curve, its error on your board and every run, live.
- **The game's own PI** on a build, when it differs from Garage's prediction: it drives the class and cap checks, with Garage's figure and the gap beside it. See [Real PI from the game](#real-pi-from-the-game).
- **Verified FH6 data:** real part prices and PI for cars that have been measured in the game, used instead of Garage's estimates and labelled ✓ verified or ≈ estimated on every option. Swaps are per car. See [Verified FH6 data](#verified-fh6-data).
- **Data capture** (off by default): real FH6 part prices and PI from the game's Data Out telemetry and your upgrade-shop screenshots, to check Garage's estimates against. See [Data capture](#data-capture-real-fh6-part-prices-and-pi).
- **A showroom car** turning on the home screen: pick the R34 Z-tune or the M-Spec, and it's remembered. It's only for show; the cars you draft come from your board.
- **The car's maker in 3D** on the build screen, or your own badge picture. See [Your own badges](#your-own-badges).
- Opt-in logging of finished drafts back to Matsumi, one click per run.
- Works on a phone-sized screen, and optionally over your own Tailscale tailnet.

| Pick a build | Re-spec it |
|---|---|
| ![Re-spec deal: four real builds, each with a new class target](docs/screenshots/deal.png) | ![Re-spec build: parts priced from what's fitted, budget, PI target window and balance meters](docs/screenshots/build.png) |

| The prediction | About the model |
|---|---|
| ![Predicted time from the real run, band and board placement](docs/screenshots/predict.png) | ![Time against PI with the fitted curve](docs/screenshots/model.png) |

<img src="docs/screenshots/phone.png" alt="The home screen on a phone-sized screen" width="280">

The screenshots use the test fixture board (`tests/fixtures/runs.json`, with a few made-up status labels) and a throwaway data file.

## Your own badges

The build screen has a stand with the car's maker on it in 3D letters. To show a badge instead, put a PNG in `data\badges\` inside Garage's folder (make the folder if it isn't there), named after the maker in small letters with dashes for spaces: `audi.png`, `aston-martin.png`, `mercedes-benz.png`. The full list of names is at the top of `lib/brands.mjs`. Open the build screen again and it's there.

- **Use a see-through background**, or you'll get a 3D square. The biggest it takes is 2 MB and 2048 pixels a side. Anything else is ignored and the name shows instead.
- **If the name on your board doesn't say who made the car,** Garage checks a short list of models (488 is a Ferrari). If that doesn't settle it, the stand shows the car's own name.
- **Garage only reads the folder.** It never downloads, changes or deletes a badge, and git ignores the folder. Car badges are trademarks, so keep them out of the repo and out of public screenshots.

## Run it

1. Needs [Node.js](https://nodejs.org/) 22 or newer (`node --version`). There's nothing to install: no `npm install`, no dependencies.
2. On Windows, double-click **`START-GARAGE.bat`**. Your browser opens **http://127.0.0.1:4185**.
3. Keep the terminal window open while you play. Ctrl+C stops it.

From a terminal: `npm start` (or `npm run dev` to auto-restart when you edit server code). `npm test` runs the test suite.

It reads your board from Matsumi if it's running. Start Matsumi from the JS Spec hub (START-ALL, or its tile's Start button). Matsumi usually listens on http://127.0.0.1:4174, but if something else has 4174 it picks a free port and saves it in `%LOCALAPPDATA%\JS Spec Matsumi\port`. Garage tries that saved port first, then 4174. It only uses the saved port when the file holds a plain port number from 1024 to 65535 and the app answering there on `127.0.0.1` says it's Matsumi (its `GET /api/health`); anything else in the file is ignored. It looks again each time the board is reloaded, so Matsumi moving port needs no restart. If Matsumi isn't running, it reads Matsumi's `runs.json` straight off disk, read-only. It uses the first of these that exists:

1. `%APPDATA%\JS Spec Matsumi\runs.json`, where Matsumi 1.1 and later keep your board (`~/.config/JS Spec Matsumi/runs.json` if `APPDATA` isn't set, as in Matsumi).
2. `js-spec-matsumi\data\runs.json` in a folder next to this one, where older Matsumi kept it. Matsumi 1.1 copies that file to `%APPDATA%` once and leaves the old one behind, so it goes stale; Garage only falls back to it when there's no `%APPDATA%` file.

The choice is made again each time the board is reloaded, so a `%APPDATA%` file that appears later is picked up without a restart. Tune doesn't need to be running: Garage borrows its maths file directly from a folder next to this one:

```text
your-apps/
  js-spec-garage/     this app
  js-spec-matsumi/    data/runs.json is the fallback for Matsumi before 1.1
  js-spec-tune/       its lib/tune.mjs supplies the starting tune
```

If yours live somewhere else, or you want a particular runs file, see [Configuration](#configuration). Without a board, Garage still opens and tells you it has no runs to deal from.

**Try it without Matsumi** by pointing it at the test board, with a throwaway data file (Windows `cmd`):

```text
set GARAGE_MATSUMI_RUNS=tests\fixtures\runs.json
set GARAGE_DATA=%TEMP%\garage-demo.json
node server.mjs
```

## How to play

Pick a **mode** in the lobby (`R` / `S`, or click). Garage remembers the last one you played.

- **Re-spec** (default): your real builds, new class targets. The call starts from your real time.
- **From stock**: stock cars from the FH6 list or your own stock specs, upgraded towards a class cap. The call comes from the PI curve.

Then pick **Daily draft** (`D`) or **Free draft** (`F`).

- **Daily** is seeded from the date, so everyone with the same board gets the same deal that day. Each mode has its own daily, one go each per day. **Give up this daily** (on the run screen) takes it out of your history and scores nothing, but it still counts as that day's go: the daily can't be dealt again until tomorrow.
- **Free** is a random seed every time. Re-deal as often as you like.

### Re-spec

1. **Deal.** 3–5 real builds off your board, as they stand: car, its recorded class, PI and real time, plus its status label if it has one (run notes stay out of it). Each comes with a **new class target**, always a different class: for example "Take your S2 876 Saleen S7 down to S1 800" or "Push the 2001 Audi rs4 (S1 745) up to S2 835". Going down, the target cap is 15–130 PI under the build; going up, 20–120 over it, and only targets the parts catalogue can actually reach are dealt (X is never a target: it's one exact PI). Each build has its own budget, sized from the cheapest way to hit the target.
2. **Re-spec.** The board doesn't record which parts a build has, so Garage assumes a typical JS Spec parts list for its class (always the same one for the same build) and you work in deltas from it. Each category shows what's **on the car**; pick anything else to strip or add.
   - **Taking PI off costs labour**: a quarter of the dearer of the two parts, at least 500 CR. Nothing is refunded, as in the game. This keeps the budget a real limit when you go down, not just when you go up.
   - **Putting PI on costs the new part's full price**, as From stock.
   - You must land **inside the target class**, between its floor and the target cap (e.g. 701–800 for "S1 800"). The PI meter shows that window, where the build started and where it is now. While you're over a down target you can strip freely, but anything that adds PI is refused.
   - `L` locks it in once you're in the window and inside the budget.
3. **Predict.** "Your real time: 2:31.196 → predicted 2:23.4 at S2 801", with a tighter band than a fresh car gets, and a breakdown of every step (see [How the prediction works](#how-the-prediction-works)).

### From stock

1. **Deal.** A **PI cap** (a class your board races in), a **budget** (18,000–55,000 CR) and **3–5 stock cars** whose stock PI is 25–160 under the cap.
   - Cars come from the **FH6 car list** (see [Data sources](#data-sources)) and your own **stock specs**. Your entries win, so a drivetrain you corrected sticks.
   - With nothing entered and no list, the lobby says so plainly and offers three ways in: get the FH6 list, enter some stock specs, or deal your board cars and fill them in as they come up.
   - The **first time a car without stock specs is dealt**, drafting it asks: "What's the stock class and PI of the 2017 Alfa Romeo Giulia Quadrifoglio? (from the game's car menu)". Your answer is remembered. Filling it in mid-deal never reshuffles the hand.
   - **Filters** (car type, country, decade, and "also deal my board cars") sit in a collapsible panel on the deal screen. Filtered dailies are still seeded by the date.
   - A drivetrain with a `?` is a guess from the car's name and type. "Stock specs" on the deal screen fixes it.
2. **Build.** From stock, buy one option in each category: engine, aspiration, weight reduction, tyre compound, tyre width, aero, drivetrain swap, transmission, and brakes and suspension. Anything that would bust the budget or the cap is flagged ahead of time, and refused if you pick it anyway.
3. **Predict.** The existing PI-curve model at the finished build's PI. If the car has never been on your board it says "No Matsumi time for this car yet"; if it has, it shows that run but doesn't use it (that was a modified build).

### Then, in both modes

4. **Tune.** A full starting setup for this exact build, from JS SPEC // TUNE's maths in its JS Spec style. "Open in Tune" opens Tune with this car filled in: the link carries `?car=`, the same input object Garage gives Tune's maths, as URI-encoded JSON (kept under 2 KB; a very long name is cut, then optional fields go). A copy of Tune too old to read it just opens empty, so the car numbers are also shown at the top.
5. **Run it.** Set the time in the game and type it in (`2:19.990`, `2.19.990` or `139.99` all work). You get the gap, a grade (Bullseye, In the band, Close or Way off), accuracy, points, your streak and any trophies earned. **Copy result** gives you a short text card to send to a mate. History records the mode of every draft.

### History and the calling record

**History** lists every draft you locked in, newest first. Pick a car to open its prediction, tune and result. The chips at the top show **All**, **Re-spec**, **From stock** or **Not run yet**, and Garage remembers the last one you picked.

Above the list, **the calling record** says how good the model's calls have been on the drafts shown:

- **In the band:** how many real runs landed inside their own ± band. The band is built to hold about 8 runs in 10, so the record says whether it's *honest* (70–90%), *too tight* for you (under 70%) or *playing safe* (over 90%). Under 5 runs it just says it's early days.
- **Typical miss:** the median gap between the real time and the call. **Beat it** and **accuracy** are the same numbers the result screen gives, added up.
- **The lean:** from 5 runs, whether it usually calls you slow (you run quicker than predicted) or quick, once the typical run is 0.5 s or more one way.
- **Recent form:** your last 10 runs, oldest first. A bar down from the line means you beat the call, a bar up means you were slower, taller is further off (up to two bands), and a solid bar landed inside the band.
- The **grade** spread, your **best call**, and on **All** a Re-spec against From stock split.

A daily you gave up is left out, as it is everywhere else. On a phone each draft is a small card, so the predicted time, the real one and the gap fit without scrolling sideways.

The **Stock specs** page lists every car you've entered (edit or delete), your board cars that still need specs, and the FH6 list: when it was fetched, a search to fix a car's details, and the button to get or update it.

### Real PI from the game

Garage predicts a build's PI (see [The upgrade maths](#the-upgrade-maths)), and the game can say a few PI different. At a class edge that matters: Garage's S1 800 can be the game's S2 803. So the build screen and every locked-in draft have a **Real PI (from the game)** box ([js-spec-idm#90](https://github.com/Jessplayz2021/js-spec-idm/issues/90)). It's optional and blank by default.

- **Set it on the PC.** Type the number the game shows (100–999). Over Tailscale the phone can see it but not set or clear it.
- **While it's set**, the PI meter, the class, the cap or target window and the over/under checks use the game's number, marked **GAME**, with Garage's figure and the gap beside it: "Game 803 · Garage said 800 (+3)". A build the game puts over the cap can't be locked in. For a part you haven't fitted yet, the check is the game's PI plus Garage's predicted change for that part, and the warning says it's an estimate.
- **Change anything and it's out of date.** Any part, a drivetrain swap, another car, or the car's stock specs: the number is greyed out as "from before your last change" and Garage's prediction is back in charge until you read the PI off the game again. Changing the part back doesn't bring the old number back.
- **At lock-in** a current number moves onto the draft (if it was marked out of date, cleared or replaced while the lock-in was on its way, the lock-in is refused and you check it again). On a draft it shows everywhere a PI is shown (history, the result, the tune class). The predicted *time* stays the one made at lock-in, from Garage's PI, and so does the PI every result is **recorded** with: the board slot, the trophies and the run logged to Matsumi all use the PI known at lock-in (the game's, if it went with the draft, otherwise Garage's), so Matsumi's board and Garage's always agree. A number set on the draft afterwards is shown for information but can't move the result into another class's board, trophies or Matsumi entry ([js-spec-idm#94](https://github.com/Jessplayz2021/js-spec-idm/issues/94)).
- **From Data Out:** when telemetry has seen this car (through its [ordinal link](#fh6-data-out-telemetry)) in the last 10 minutes at the build's class or one either side, Garage offers **Use the game's PI (803)**. It's never filled in for you.
- **Every number you save is recorded** with the parts fitted, Garage's figure, the gap, the time and where it came from (typed in or Data Out), and shown per car on the **Parts data** page, for the model rework in [#32](https://github.com/Jessplayz2021/js-spec-idm/issues/32). Clearing a number keeps its row, marked cleared and left out of the average. Nothing here changes how Garage predicts PI.

### The JS Spec

Every option adds front **bite** and **rotation** points (wider front tyres: +2 bite, +1 rotation; a race diff: +1 rotation; a rear wing: −1 rotation; and so on). So does the car itself: RWD +2 rotation, FWD −2 rotation and −1 bite, mid/rear engine +1, a heavy nose −1, and more than 450 hp/t through the rear +1 (+2 over 650).

A build is **JS Spec** when it has front bite of 2 or more, rotation from 1 to 3, and isn't FWD. That's worth a −0.4% driver factor in the prediction and 50 points. Rotation of 5 or more costs +0.8% ("rear problems, the bad kind"). Rotation of −2 or less costs +0.5%.

### The upgrade maths

Each option's PI is fixed for a given car and adds up across options:

`PI = round(176 × (ln(power factor) − ln(weight factor))) + grip PI`

Power and weight effects multiply, so their log-PI adds exactly. The order you fit parts in never matters. For example, a race engine (+28% power) is +43 PI and race weight reduction (−13%) is +25 PI. Grip PI: semi-slicks +22, slicks +36, street tyres −20 (a downgrade that frees up PI), race brakes and suspension +15, full race aero +16. Transmission parts add no PI (the J50's race clutch, gearbox, driveline and diff are all 0 in the game). An AWD swap is +12 PI before its 4% weight penalty, so +5 on a RWD car.

### Verified FH6 data

Where a real price and PI for a car's part are known, read off the game by hand, Garage uses them instead of the formula. They live in [`lib/verified.mjs`](lib/verified.mjs), each with its source. So far that's the 2017 Ferrari J50 ("Jess, in-game, 2 Dec 2026", from [#32](https://github.com/Jessplayz2021/js-spec-idm/issues/32)).

- Every option on the build screen says where its numbers come from, in words: **✓ Verified: PI and price**, **≈ Estimated: PI and price**, or one of each. Hover for who measured it and when. The car panel says whether the car has any verified data.
- An option made of several measured parts (the J50's race engine is seven) has a verified price, which is the exact sum. Its PI is the sum of single-part readings, so it's marked estimated.
- On a car with verified data, the other options in a verified category are the formula scaled to match the real part, so a Sport part never beats the real Race part. They're marked estimated.
- **Swaps are per car.** A car's verified swaps are offered as real; when its data lists every swap (the J50: a 6.3L V12 Hybrid engine swap and AWD), nothing else is offered. Other cars still get Garage's generic swaps, each marked **"≈ Estimated: may not exist for this car"**.

What changed in the formula because of the J50, what didn't and why, and which cars to measure next: [`docs/calibration.md`](docs/calibration.md). Wiki data isn't used or copied: that needs a licence check first.

**From stock**, a car starts at its real stock PI. Unless you gave its power and weight, its weight comes from a small lookup by name (1,500 kg otherwise) and its power is `35 × e^(PI/320)` hp per tonne, times a fixed per-car "character" factor of 0.88–1.12, times its weight.

**In a re-spec**, the build's PI is its board PI exactly. Garage works back from the assumed parts list to a "stock-equivalent" PI (board PI minus the parts' PI, never under 100), and sets power so the build carries `35 × e^(PI/320)` hp per tonne times its character factor *at its board PI*. Then every change is the same log-additive maths as above.

### Trophies

| Trophy | How |
|---|---|
| 🏁 Off the line | Log your first real run |
| 🎯 Front grip, rear problems | Beat the prediction with a JS Spec build |
| 👴 Grandpa Alfa energy | Beat it in an Alfa, or anything built before 2000 |
| 🧙 Budget wizard | Beat it having spent under 20% of the budget |
| 👻 Ghost of the 787B | Run within 2 s of the board record (or beat it) |
| 🐢 Sandbagger | Finish 3 s (or two bands, whichever is more) slower than predicted |
| 🔮 Called it | Land within 0.25 s of the prediction |
| 👑 New class benchmark | Go faster than every run in your class on the board |
| 🪙 PI miser | Beat it with 20+ PI left under the cap |
| 🔥 Hat-trick | Beat the prediction three drafts in a row |
| 📅 Daily driver | Finish a daily draft |
| 🌀 Rear problems (the bad kind) | Run a build with rotation 5 or more |
| 🪛 Detuned and still dangerous | Take a build down a class in a re-spec and still beat the prediction |
| 💥 Overkill | Push a build up 75+ PI in a re-spec and run it |
| 🩺 Surgeon | Land a re-spec exactly on its target PI and inside the band |

A **streak** counts the drafts in a row where you beat the prediction.

## How the prediction works

It's all in [`lib/model.mjs`](lib/model.mjs): pure functions, unit-tested, and no black box. **From stock** uses steps 1–3. **Re-spec** starts from your real run instead (step 4).

1. **The curve.** Time against PI over every run on your board, fitted by **median isotonic regression**. That's pool-adjacent-violators, pooling blocks by their median rather than their mean. It's monotonic by construction, so more PI is never slower. It's also robust, so one sleeper build (a 1,750 hp Lincoln, say) can't drag it around. Fitted blocks are joined by straight lines. Below your lowest-PI run, the curve carries on along the first segment's slope. Above your highest, it stays flat.
2. **The adjustments.** Documented percentage nudges, capped at ±6% in total:

   | What | Effect on time |
   |---|---|
   | AWD | −0.8% (A and below), −0.6% S1, −0.3% S2, 0 at R/X |
   | FWD | +0.6% to +1.8%, rising with power-to-weight |
   | Power-to-weight | `+12 × ln(ratio ÷ 1.05)²`, max +2%, where ratio = hp/t ÷ `35·e^(PI/320)` |
   | Tyres | Street +1.5%, Sport +0.6%, Semi 0, Slick −0.5%, Rally +2% |
   | Aero | None: 0 to +1.0% as the class rises. Splitter about −0.1%. Wing up to −0.3%. Full race aero +0.1% at A, down to −0.8% at X |
   | Balance | Rotation 5+: +0.8%. Rotation −2 or less: +0.5% |
   | JS Spec | −0.4% |

   Your board has no drivetrain or power data, so these are **priors**, not fitted values. The page says so.
3. **The band.** For a build at PI *p*: take the 20 runs nearest *p*, use their **leave-one-out** errors (each run predicted by a curve fitted without it), and take the 80th percentile of how far off they were. The band is never under 0.75 s. Half of whatever the adjustments moved the time is then added, because they're uncalibrated.

4. **Re-spec: anchored on your real run.**

   `predicted = (real time + slope × PI change) × (1 + change in adjustments %)`

   The slope term never takes more than half off the real time. On a normal board it's a few percent, so that never comes into it, but on a small board with a steep curve a very fast car could otherwise be called at zero seconds or less.

   - **Slope**: how fast the fitted curve falls across the change, measured on the curve smoothed by a 40-PI moving average. A moving average of a curve that never rises never rises either, so more PI is still never slower, and one noisy knot can't make the slope silly. For a small change it's the slope at that point; for a big one it's essentially the curve's own drop.
   - **Adjustments**: the same table as above, but only the *difference* between the build as it was and as it is now, because your real time already contains the old build's nudges. Swap slicks for semis and that's +0.5%; lose the JS Spec and the −0.4% goes.
   - **Band**: the From-stock band is mostly "how far does a car sit from the curve", which is the car, its tune and you: things the curve can't know. A re-spec has *measured* all that, because it's in the real time. What's left is run-to-run noise in one real run (0.6 s) and error in the slope, which grows with the size of the change (0.03 s per PI). They combine as `√(0.6² + (0.03 × ΔPI)²)`, never under 0.5 s and never wider than the curve band at the new PI, plus half of what the adjustment change moved the time. The total is capped at the From-stock band for the same build, so a re-spec band is never wider. On the test board at PI 840: ±0.6 s for no change, ±0.85 s for 20 PI, ±1.6 s for 50, and the full ±2.7 s curve band from about 90 PI.
   - **Honest note**: those two numbers are priors. Your board has no repeat runs of one *unchanged* build to fit them on. What it does have is 24 pairs of runs of the same car, and predicting one from the other by this rule misses by 2.81 s on average, against 2.33 s for the plain curve. Those pairs are *different builds* of the car (a rebuild, a new tune), so they're a tough test of anchoring rather than a measure of a re-spec, but it's a reason to treat the tight band as "if you change only the parts you changed". **About the model** shows this number live.

**Error on your real runs** (the 99-run snapshot in `tests/fixtures/runs.json`, all leave-one-out):

| Measure | Value |
|---|---|
| Typical miss (median absolute) | **1.66 s** |
| Mean miss | **2.45 s** (1.8% of the run time) |
| 80% of runs within | 3.77 s |
| Runs inside their own ± band | 76% (target 80%) |
| In-sample mean miss (flatters it) | 1.94 s |
| A straight least-squares line, for comparison | 2.24 s mean, 1.75 s median |
| Ignoring PI altogether | 8.82 s |
| Anchoring on another run of the same car (24 pairs, different builds) | 2.81 s (plain curve on those: 2.33 s) |

Honest note: a straight line has a slightly lower *mean* miss because it's less thrown by a couple of big outliers. The isotonic curve has the lower *typical* miss, can't go the wrong way, and follows the board where it bends, like the jump from R to X. **About the model** in the app shows these numbers live for your current board, with a chart and a table of every run.

**Board placement** counts the runs faster than the predicted time. A tie goes behind the run that's already there.

## Data capture: real FH6 part prices and PI

Garage's upgrade prices and PI are estimates. To check them against the game's real numbers ([js-spec-idm#32](https://github.com/Jessplayz2021/js-spec-idm/issues/32)), Garage can collect data from two sources the game itself offers. **Both are off by default**, and both only collect: nothing captured here changes Garage's prices or predictions by itself. Numbers that have been checked go into [`lib/verified.mjs`](lib/verified.mjs) by hand (see [Verified FH6 data](#verified-fh6-data)).

Garage **never reads the game's files, install folder or memory, and never sends anything to the game.** It only listens for the packets FH6's own Data Out feature sends, and reads screenshots you took yourself.

### FH6 Data Out telemetry

1. In FH6's settings (FH4 and FH5 keep it under **HUD and Gameplay**): **Data Out: On**, **Data Out IP Address: `127.0.0.1`**, **Data Out IP Port: `5300`**. (If another telemetry app such as SimHub already uses 5300, pick another port in both places.)
2. In Garage: **Settings → Data capture → FH6 Data Out telemetry: on.** The status line shows "Listening on 127.0.0.1:5300 · N packets/s · last packet …".
3. Drive. Every build you drive for more than 2 seconds (car ordinal, class, PI, drivetrain, cylinders) is recorded once on the **Telemetry** page, with the most power and torque seen. Power is what the car makes at that moment, so floor it on a straight for its peak.
4. Data Out sends a car **number** (ordinal), not a name. Click **Link car** once and pick the car from the FH6 list (Stock specs page); Garage remembers it in `data/ordinals.json`. Ordinal 3226 (2017 Ferrari J50) is already known.

The listener binds to `127.0.0.1` only, never to the network. Packets are parsed defensively: FH6 sends 324-byte packets in the Forza Horizon "Dash" layout (confirmed with a real capture: 8,405 packets, all 324 bytes). A packet of any other length is logged once, with a short hex sample, to `data/telemetry-unknown.json` and otherwise ignored. The byte offsets are documented in [`lib/telemetry.mjs`](lib/telemetry.mjs). The format is Turn 10 and Playground Games' Data Out feature: see the [Forza Motorsport 7 "Data Out" feature details](https://forums.forza.net/t/forza-motorsport-7-data-out-feature-details/74013), the [Forza Horizon 6 "Data Out" documentation](https://support.forza.net/hc/en-us/articles/51744149102611-Forza-Horizon-6-Data-Out-Documentation) and, for the Horizon field offsets, the community notes in [FH6_TELEMETRY](https://github.com/Yotshiba/FH6_TELEMETRY/blob/main/fh6_telemetry/constants.py).

### Upgrade-shop screenshots

1. In FH6, open the upgrade shop on a **stock** car, highlight one part, and take a screenshot with Xbox Game Bar (**Win + Alt + PrtScn**). One part per screenshot: the screen shows the part, its price, its effect and the PI with just that part.
2. In Garage: **Settings → Data capture → Read upgrade-shop screenshots: on.** By default Garage watches Game Bar's own folder, `Videos\Captures` in your Windows profile (worked out on your PC, never stored in this repo). If your screenshots go somewhere else, type the full folder path into **Screenshot folder** and save it.
3. **Screenshots you took before switching it on:** pick a date under **Also read screenshots taken since** (up to 30 days back) and click **Read older screenshots**. Screenshots already read are skipped.
4. Each new screenshot is read with **Windows' built-in OCR** (`Windows.Media.Ocr`, through [`scripts/ocr.ps1`](scripts/ocr.ps1)) and lands on the **Parts data** page, grouped by car, next to what Garage's current model says for the same part.

Only `.png`/`.jpg` files taken after you switched it on (or since the date you picked, at most 30 days back) are read, up to 25 MB each. Screenshots are **never moved, renamed, changed or deleted**; each one is read once (its SHA-256 goes into `data/screens-processed.json`). Screenshots of anything other than the upgrade shop are skipped quietly: a screenshot only counts as the shop when it shows a part name, a price and a class + PI, so race results, photo mode and menus never fill "Needs a look", even when reading a month of old screenshots. If the reader isn't sure about a screenshot (no PI box found, two highlighted parts, a header it can't read), nothing is guessed: it goes to **Needs a look**, where you check the values and save them, or dismiss it. Where Windows OCR isn't available (not Windows, or no OCR language installed), the page says so, and the **Paste values** form takes the same data by hand.

### Files

| File | What's in it |
|---|---|
| `data/telemetry.json` | One row per build seen: first and last seen, times seen, ordinal, class, PI, drivetrain, cylinders, peak hp and Nm (the newest 2,000 builds) |
| `data/telemetry-unknown.json` | Packet lengths Garage didn't recognise, with a 64-byte hex sample (up to 20) |
| `data/ordinals.json` | Your ordinal → car links |
| `data/parts-observed.json` | Every observation per car, part and level (price, effect, PI, time, source and screenshot file name), plus the "needs a look" list. Starts with the J50 rows from #32 (source "screenshot via chat") |
| `data/screens-processed.json` | Hashes of screenshots already read |

All of them are under `data/`, which is git-ignored, and are written atomically (a rename that is retried if Windows briefly locks the file). The capture settings live in `data/garage.json` under `settings.capture`.

**From the phone** (over Tailscale) the Telemetry and Parts data pages are read-only: settings, ordinal links and typed-in parts can only be changed on the PC.

## Your data

- History, settings, trophies, your stock specs, the game's PI for the build on the build screen (`bench`) and every real-vs-predicted PI pair (`piPairs`, the newest 1,000): `data/garage.json`. A daily you gave up stays in it as `binned: true`, so the day's go is still used; it's left out of History, the summary and streaks. It's readable JSON. Writes are atomic (temp file, then rename) and queued, and memory only changes once the file is safely on disk. A broken file is refused rather than overwritten.
- The FH6 car list, once you've downloaded it: `data/fh6-cars.json` (same atomic write; see [Data sources](#data-sources)).
- Captured telemetry and part prices: see [Data capture](#data-capture-real-fh6-part-prices-and-pi).
- Backups: `data/backups/`. One is taken before the first change each day, and the newest 30 are kept.
- `data/` is git-ignored. So are screenshots from browser checks, in `.local-screens/`.
- **Matsumi is read-only** to Garage. Garage reads the board from Matsumi's `GET /api/runs`, or from its `runs.json` when Matsumi is down (see [Run it](#run-it) for where it looks), and never writes or creates that file. It uses only the `runs` list; anything else in the reply or the file (such as Matsumi's `settings`) is ignored.
- **Matsumi logging** is **off by default**. Turn it on in Settings and each finished draft gets an **"Also log this run to Matsumi"** button. Nothing is sent until you click it for that run, and each run can only be sent once. It POSTs to Matsumi's own `POST /api/runs` with Matsumi's `x-matsumi: 1` header and the body `{ car, pi, time, class, drivetrain, status: "JS Garage draft", notes, date }`, with the PI and class known at lock-in (see [Real PI from the game](#real-pi-from-the-game)) (the status gains " / re-spec" and " / JS Spec" when they apply). If Matsumi isn't running, it tells you so.
- Your unfinished deal is kept in the browser between reloads. That's a convenience only.
- The test fixture is a snapshot of a real board with only car, class, PI, time and drivetrain. Notes and statuses are left out on purpose.
- Re-spec cards show a run's **status** label from your board. Run **notes** are never shown, stored in a draft or sent anywhere (Garage only reads them to spot a drivetrain, as before).

## Data sources

- **Your Matsumi board**, read-only, as above.
- **The official Forza Horizon 6 car list** (`https://forza.net/en-GB/fh6cars`): make, name, car type, stock class and PI, country, collection and add-ons for several hundred cars. The list is **© Microsoft** and comes with no reuse licence, so **it is not included in this repo**. Garage downloads it from the official site **onto your own PC**, only when you ask:
  - in the app: **Stock specs → Get the FH6 car list** (or "Import a saved page" if forza.net blocks the download: save the page from your browser and pick the file), or
  - from a terminal: `npm run fh6` (or `npm run fh6 -- --from saved-page.html`).

  It's one request with a generic `js-spec-garage/1.0` User-Agent (falling back to `https://forza.net/fh6cars` only if the first fails). The page is parsed defensively (its HTML table, the same table as Markdown, or a JSON data file); malformed rows are skipped and counted. The result is saved to `data/fh6-cars.json` (git-ignored) with the source URL and the fetch date, and a list with no cars never replaces a good one. The tests use a small hand-made fixture of made-up cars in the same format, never a copy of the real page.
- **FH6 Data Out** telemetry (only when you switch it on) and **your own upgrade-shop screenshots**, read on your PC with Windows OCR. See [Data capture](#data-capture-real-fh6-part-prices-and-pi).
- **Drivetrain** isn't in the list, so it's guessed: the name first (`RWD`, `AWD`, `quattro`, `xDrive`, `4MATIC`, `4Motion`, `Q4`...), then Garage's own lookup of known cars, then the car type (rally, off-road and pickups AWD; hot hatches FWD), else RWD. Anything not read straight from the name is marked with `?`, and a correction you make is stored in your stock specs and wins.


## Configuration

Your own paths go in **`garage.local.json`** next to `server.mjs`. It's git-ignored, so it never ends up in a commit. Copy [`garage.example.json`](garage.example.json) and keep only the keys you need:

```json
{
  "tuneLib": "../js-spec-tune/lib/tune.mjs",
  "tuneUrl": "http://127.0.0.1:4181"
}
```

The example holds the defaults. It leaves out `matsumiRuns` on purpose: Garage already finds Matsumi's runs file (see [Run it](#run-it)), and a fixed path there would stop that. Only add it to read one particular file, for example `"matsumiRuns": "D:/Backups/JS Spec Matsumi/runs.json"`. `%APPDATA%` isn't expanded inside the file, so write the full path.

It leaves out `matsumiUrl` for the same reason: Garage already finds Matsumi, on the port Matsumi saved or on 4174 (see [Run it](#run-it)). A `matsumiUrl` you set, even `http://127.0.0.1:4174`, is always used as it is, and Garage stops looking for the saved port. If you copied an older example with `"matsumiUrl": "http://127.0.0.1:4174"` in it, delete that line.

Relative paths are relative to this folder. Restart Garage after editing. Environment variables win over the file, and the file wins over the defaults:

| Variable | `garage.local.json` key | Default | Purpose |
|---|---|---|---|
| `PORT` | | `4185` | Port |
| `GARAGE_DATA` | | `data/garage.json` | Where history, settings, trophies and stock specs live |
| `GARAGE_FH6` | | `fh6-cars.json` next to the data file | Where the downloaded FH6 car list is kept |
| `GARAGE_MATSUMI_URL` | `matsumiUrl` | The port Matsumi saved in `%LOCALAPPDATA%\JS Spec Matsumi\port` (once it answers as Matsumi), else `http://127.0.0.1:4174` | Matsumi's address (must be local). Setting it turns the saved-port lookup off |
| `GARAGE_MATSUMI_RUNS` | `matsumiRuns` | `%APPDATA%\JS Spec Matsumi\runs.json` if it exists, else `../js-spec-matsumi/data/runs.json` | Matsumi's runs file, read when Matsumi is down (never written) |
| `GARAGE_TUNE_LIB` | `tuneLib` | `../js-spec-tune/lib/tune.mjs` | Tune's maths file. If it's missing, the tune step says "Tune not found; open JS SPEC // TUNE" |
| `GARAGE_TUNE_URL` | `tuneUrl` | `http://127.0.0.1:4181` | Where "Open in Tune" goes |
| `GARAGE_LOCAL` | | `garage.local.json` | Where the local settings file is |
| `JSSPEC_REMOTE` | | `%USERPROFILE%\.jsspec\remote.json` | Remote-access settings (see below) |

## Remote access (optional, Tailscale)

Skip this unless you use [Tailscale](https://tailscale.com/). Without it, Garage is reachable only from the PC it runs on.

You can play from your phone over your own tailnet. It's private: only the Tailscale logins you list get in, and nothing is put on the public internet.

1. **Settings.** All JS Spec apps share one file, `%USERPROFILE%\.jsspec\remote.json` (the `JSSPEC_REMOTE` variable can point somewhere else):

   ```json
   { "hosts": ["your-pc.your-tailnet.ts.net"], "allowedLogins": ["you@example.com"] }
   ```

   `hosts` is your PC's MagicDNS name (`tailscale status` shows it) and `allowedLogins` are the Tailscale accounts allowed in. It's read at startup, so restart Garage after editing. If the file is missing or broken, remote access is simply off and nothing changes. The startup banner says which.
2. **Serve it on the tailnet** (once; it survives restarts). Use `serve`, never `funnel`, which would make it public:

   ```text
   tailscale serve --bg --https=4185 http://127.0.0.1:4185
   ```

3. On the phone (signed in to Tailscale), open **https://your-pc.your-tailnet.ts.net:4185/**, or tap Open on the hub.

**How it decides.** Garage still only listens on `127.0.0.1`. Tailscale Serve forwards to it, keeps the original `Host` header and adds `Tailscale-User-Login`, the tailnet user who made the request. Serve removes any copy the client sent.
- `Host: 127.0.0.1:4185` or `localhost:4185` with no proxy headers: allowed, as before (this PC).
- A loopback `Host` that arrives with proxy headers (`Tailscale-*`, `X-Forwarded-*`, `Forwarded`, `Forwarded-For`, `Via`, `X-Real-IP`, `X-Client-IP`, `True-Client-IP`, `Client-IP`, `X-Original-Host`, `X-Host`, `CF-Connecting-IP`, `X-ProxyUser-Ip`, `X-Cluster-Client-IP`, `Fastly-Client-IP`, `X-Original-Forwarded-For`, or their underscore spellings): **421**. Serve passes the client's `Host` through untouched, so without this any tailnet device could send `Host: 127.0.0.1:4185` and be treated as this PC. Serve always adds `X-Forwarded-For`, so this can't be dodged through Serve.
- A request target that isn't a plain `/path` (the absolute form such as `GET http://evil.example/`, `*`, or one starting `//` or `/\`): **421**, whatever the Host says (IDM #117).
- `Host: your-pc.your-tailnet.ts.net:4185` with a login from `allowedLogins` (case doesn't matter): allowed.
- That same host with any other login, or none: **403** "This app is private."
- Anything else, including the tailnet name on the wrong port: **421**, as before.
- Changes still need the `x-garage: 1` header. The page sends it, so drafting and logging runs from the phone works.

Matsumi and Tune are still reached from the PC over `127.0.0.1`, as before. On the phone, **Open in Tune** goes to `https://<this page's host>:4181/` instead of `127.0.0.1` (keeping the `?car=` and `#tune`), so it opens Tune through Tailscale too. The page otherwise only uses relative URLs and a `'self'` Content-Security-Policy. To turn it off: `tailscale serve --https=4185 off`, or delete `remote.json` and restart.

## Security

It only listens on `127.0.0.1`. Requests with any other `Host` header are refused, which stops DNS-rebinding tricks. The one exception is this PC's tailnet name, for the logins in `remote.json` (see [Remote access](#remote-access-optional-tailscale)). Changes need an `x-garage: 1` header that other websites can't send without a CORS preflight, and this server never approves one. It serves a fixed list of files and nothing else on disk, under a strict Content-Security-Policy. The page never uses `innerHTML`: car names and everything else are put on the page as plain text. The Matsumi URL must be a loopback address, so the server can't be pointed anywhere else. The Data Out listener binds to `127.0.0.1` only. The one program Garage ever starts is Windows PowerShell, to run `scripts/ocr.ps1` on a screenshot (`lib/ocr.mjs`): no shell, a fixed argument list with the image path as a single argument, `-ExecutionPolicy Bypass` for that one process only (Windows blocks local scripts by default), and a 45-second timeout.

## Privacy

- Everything stays on your PC. Garage talks to Matsumi on `127.0.0.1` (never a host named in Matsumi's port file: only the port number is read from it) and reads Tune's maths file from disk. The **only** internet request it ever makes is the FH6 car list download, and only when you click "Get the FH6 car list" or run `npm run fh6`. It sends nothing about you: a plain GET with a generic User-Agent.
- Your history (`data/`) and your paths (`garage.local.json`, or anything named `*.local.*`) are git-ignored.
- The only thing it ever sends anywhere is the opt-in "log this run" request to your own local Matsumi.

## Development

```text
server.mjs             HTTP server + JSON API
lib/garage.mjs         upgrade catalogue, build maths, re-spec pricing and targets, limits, JS Spec, both deals (shared with the browser)
lib/model.mjs          isotonic fit, bands, adjustments, prediction, the anchored re-spec prediction, board placement
lib/realpi.mjs         the game's own PI on a build: checks, staleness, the Data Out offer, the PI pairs (shared with the browser)
lib/stockspecs.mjs     stock-spec validation (shared with the browser)
lib/stockpool.mjs      the From-stock pool: FH6 list + your stock specs + board cars to fill in
lib/fh6.mjs            FH6 car list: parser, drivetrain guess, download, atomic save, CLI (npm run fh6)
lib/achievements.mjs   scoring, streaks, trophies, share card, the calling record, hub summary (shared with the browser)
lib/cars.mjs           car sheets from your board runs (drivetrain/weight/layout lookups)
lib/rng.mjs            seeded RNG and the daily seed (shared with the browser)
lib/classes.mjs        PI classes and the power-to-weight prior (shared with the browser)
lib/time.mjs           time parsing/formatting, same as Matsumi's (shared with the browser)
lib/store.mjs          JSON file store, atomic writes, daily backups
lib/matsumi.mjs        find Matsumi (saved port, then 4174); read the board; the opt-in run logger
lib/tunebridge.mjs     import Tune's maths and turn a build into Tune's input
lib/links.mjs          the "Open in Tune" link with ?car=, and the Tailscale host rewrite (shared with the browser)
lib/remote.mjs         Tailscale remote-access rule (shared by every JS Spec app)
lib/capture.mjs        data capture: settings, telemetry + screenshots -> parts data, the Garage comparison
lib/telemetry.mjs      FH6 Data Out packet layout and parser, the 2-second sighting rule, the sightings log
lib/telemetry-udp.mjs  the Data Out listener (UDP on 127.0.0.1 only)
lib/screenwatch.mjs    the screenshot folder watcher (read-only, debounced, hash list)
lib/shopocr.mjs        reads upgrade-shop OCR text into an observation; the manual form check
lib/ocr.mjs            runs scripts/ocr.ps1 (Windows OCR) through PowerShell; the only child process
lib/partsdata.mjs      observed parts, the #32 J50 seed, and Garage's closest option for each part
lib/verified.mjs       verified FH6 data per car and part, with sources; swap lists; the verified/estimated labels (shared with the browser)
lib/brands.mjs         which maker built a car, from its name (shared with the browser)
lib/badges.mjs         reads your own badge pictures from data/badges/
lib/jsonfile.mjs       small JSON files: atomic writes with rename retry, write queue
scripts/ocr.ps1        Windows.Media.Ocr on one image, printed as JSON lines
public/                index.html, app.js, the styles (app.css, menu.css, pages.css), fonts/ (Saira, SIL Open Font License), cars/ (the showroom pictures) - no framework, no build step
tests/                 node:test suite (fake Matsumi, fake Tune lib, fake fetch for FH6; never the real ones)
tests/fixtures/no-real-apps.mjs  loaded by every test file: refuses any connection to ports 4173-4204
                       or off this PC, and fails the file if one is tried
tests/fixtures/test-server.mjs   testServer(): the server with Matsumi at the dead port 9 unless a test says otherwise
```

### API

| Route | |
|---|---|
| `GET /health` | `{ ok: true, app: "js-spec-garage" }` |
| `GET /api/summary` | `{ drafts, bestBeat, streak, ..., dailyPlayed: { respec, stock } }` for the hub. `dailyPlayed` holds today's draft id per mode, or `null` when that daily hasn't been played (a given-up daily still counts) |
| `GET /api/status` | Board, Tune and settings status |
| `GET /api/deal?mode=daily\|free&game=respec\|stock[&seed=n][&board=1][&type=][&country=][&decade=]` | Deal a round (the extras are From stock only) |
| `GET /api/model` | The fitted model, its error and the curve |
| `GET /api/drafts` / `POST /api/drafts` | History (with `summary` and `record`, the calling record) / lock in `{ mode, game, seed, date, car, choices, opts, realPiAt? }` (rechecked on the server; `realPiAt` takes the game's PI along when the page showed it as current) |
| `GET` / `DELETE /api/drafts/:id` | One draft / bin it (a free draft is deleted; a daily is kept as `binned: true` so it still counts as that day's go, and is left out of everything else) |
| `GET /api/drafts/:id/tune` | Starting tune from Tune's maths, plus `input` (the car in Tune's shape, for the `?car=` link) |
| `POST /api/drafts/:id/result` | `{ time }`: the real run, scored |
| `PUT` / `DELETE /api/drafts/:id/real-pi` | Set `{ pi, cls?, source? }` / clear the game's PI on a draft (PC only) |
| `GET /api/real-pi[?car=&cls=]` | The game's PI for the build on the build screen, and a Data Out offer for that car near that class |
| `PUT` / `DELETE /api/real-pi` | Set it `{ mode, game, seed, date, opts, car, choices, pi, cls?, source: manual\|telemetry }` (the car and Garage's PI are worked out on the server) / clear it (PC only) |
| `POST /api/real-pi/stale` | `{ at }`: the build changed, so that reading is out of date (PC only) |
| `POST /api/drafts/:id/matsumi` | Opt-in: log the run to Matsumi |
| `GET` / `PUT /api/settings` | `{ matsumiLogging, game }` |
| `GET` / `POST /api/stock-specs` | Your stock specs and the board cars still missing them / add or replace one `{ car, stockPi, stockClass?, drivetrain, hp?, kg? }` |
| `DELETE /api/stock-specs?car=` | Forget one car's stock specs |
| `GET /api/fh6[?q=]` | The FH6 list's status, filter choices, and up to 25 cars matching `q` |
| `GET /api/capture` / `PUT /api/capture/settings` | Capture status / `{ telemetry: { enabled, port }, screenshots: { enabled, folder } }` (PC only) |
| `POST /api/capture/scan` | Read any new screenshots now (PC only) |
| `POST /api/capture/backfill` | `{ since: "YYYY-MM-DD" }`: also read screenshots taken since then, at most 30 days back; switches reading on (PC only) |
| `GET /api/telemetry` | Listener status and build sightings |
| `POST` / `DELETE /api/telemetry/ordinals` | Link `{ ordinal, car }` (a car from the FH6 list) / forget one with `?ordinal=` (PC only) |
| `GET /api/parts` / `POST /api/parts` | Observed parts per car with Garage's comparison, the real-vs-predicted PI pairs per car (`piPairs`) and the needs-a-look list / add one by hand `{ car, stockPi, part, level, priceCr, piAfter, effectKind?, effectValue?, reviewId? }` (PC only) |
| `DELETE /api/parts/review/:id` | Dismiss a needs-a-look screenshot (PC only) |
| `POST /api/fh6/import` | Download the FH6 list (body `{}`), or import a saved page (`{ html, name }`, up to 8 MB) |

Every request except `GET` needs the header `x-garage: 1`. "PC only" routes answer 403 over Tailscale.

## Licence

[MIT](LICENSE) © 2026 Jess Bradford. This is an unofficial fan tool; game and car names belong to their owners.
