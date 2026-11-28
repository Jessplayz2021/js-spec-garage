# JS SPEC // GARAGE DRAFT

> Front grip. Rear problems.

A car-building draft game played on your own Matsumi Climb data. You're dealt a budget, a PI cap and a hand of cars off your JS SPEC // MATSUMI board. You buy parts, lock in, and a model fitted on your real runs predicts your Matsumi time and where it would land on the board. Then you go and set it for real and see if you beat the call. The starting tune comes from JS SPEC // TUNE's own maths. It needs only plain Node: no npm install, and your data stays on this PC.

It's part of the **JS Spec** family of small local apps by [Jessplayz2021](https://github.com/Jessplayz2021): Matsumi (the run board), Tune (the tuning calculator), Garage Draft and a hub that ties them together. Each one runs on your own PC, listens only on `127.0.0.1` and needs nothing but Node.

![The lobby: daily draft or random deal](docs/screenshots/lobby.png)

## Features

- **Daily and free drafts.** A seeded daily deal (same board, same day, same cards) or a random one, each with a PI cap, a budget and 3–5 cars off your board.
- **A real build screen.** Ten part categories with PI and credit costs, budget and cap meters, and a balance meter for the "JS Spec" handling zone.
- **An honest prediction.** A median isotonic curve fitted on your own runs, documented adjustments, a ± band from leave-one-out errors, and where the time would land on your board.
- **A starting tune** for the exact build, using JS SPEC // TUNE's maths (when Tune is installed next to it).
- **Scoring, streaks and 12 trophies** once you log the real time, plus a copyable result card.
- **About the model:** the curve, its error on your board and every run, live.
- Opt-in logging of finished drafts back to Matsumi, one click per run.
- Works on a phone-sized screen, and optionally over your own Tailscale tailnet.

| Pick a car | Build it |
|---|---|
| ![Deal: four cars under an S2 900 cap](docs/screenshots/deal.png) | ![Build: parts, budget, PI and balance meters](docs/screenshots/build.png) |

| The prediction | About the model |
|---|---|
| ![Predicted time, band and board placement](docs/screenshots/predict.png) | ![Time against PI with the fitted curve](docs/screenshots/model.png) |

<img src="docs/screenshots/phone.png" alt="The lobby on a phone-sized screen" width="280">

The screenshots use the test fixture board (`tests/fixtures/runs.json`) and a throwaway data file.

## Run it

1. Needs [Node.js](https://nodejs.org/) 22 or newer (`node --version`). There's nothing to install: no `npm install`, no dependencies.
2. On Windows, double-click **`START-GARAGE.bat`**. Your browser opens **http://127.0.0.1:4185**.
3. Keep the terminal window open while you play. Ctrl+C stops it.

From a terminal: `npm start` (or `npm run dev` to auto-restart when you edit server code). `npm test` runs the test suite.

It reads your board from Matsumi (http://127.0.0.1:4174) if it's running. If it isn't, it reads Matsumi's `data/runs.json` straight off disk, read-only. Tune doesn't need to be running: Garage borrows its maths file directly. By default both are looked for in folders next to this one:

```text
your-apps/
  js-spec-garage/     this app
  js-spec-matsumi/    its data/runs.json is read when Matsumi isn't running
  js-spec-tune/       its lib/tune.mjs supplies the starting tune
```

If yours live somewhere else, see [Configuration](#configuration). Without a board, Garage still opens and tells you it has no runs to deal from.

**Try it without Matsumi** by pointing it at the test board, with a throwaway data file (Windows `cmd`):

```text
set GARAGE_MATSUMI_RUNS=tests\fixtures\runs.json
set GARAGE_DATA=%TEMP%\garage-demo.json
node server.mjs
```

## How to play

1. **Deal.** Pick **Daily draft** (`D`) or **Free draft** (`F`).
   - **Daily** is seeded from the date, so everyone with the same board gets the same deal that day. You get one go per day.
   - **Free** is a random seed every time. Re-deal as often as you like.
   - Each deal gives you a **PI cap** (a class from your board, for example "S1 800"), a **budget** (18,000–55,000 CR) and **3–5 cars** from your board. Each card shows the car's detuned starting PI, power, weight and drivetrain, plus your real best time in it. A drivetrain with a `?` is a guess, because your board doesn't record one.
   - Pick a card (`1`–`5`, or click it) and draft it (`Enter`).
2. **Build.** Buy one option in each category: engine, aspiration, weight reduction, tyre compound, tyre width, aero, drivetrain swap, transmission, and brakes and suspension.
   - Every option shows its PI and its credit cost. Anything that would bust the budget or the cap is flagged ahead of time. If you pick it anyway, it's refused and the meter shakes.
   - PI left under the cap is pace left on the table. But grip beats power on a climb, and a car that's power-heavy or short on power for its PI loses time.
   - The **balance meter** shows rotation, from "pushes" to "loose", and front bite. Land in the **JS zone** for the JS Spec bonus.
   - `L` locks it in.
3. **Predict.** The predicted time rolls in, with an honest ± band and where it would slot into your real board (for example "#14 of 100 overall, #3 in S1"). Underneath you get the board around that slot and a line-by-line breakdown of how the model got there.
4. **Tune.** A full starting setup for this exact build, from JS SPEC // TUNE's maths in its JS Spec style. "Open in Tune" opens Tune. Tune can't take prefilled values, so type in the car numbers shown at the top.
5. **Run it.** Set the time in the game and type it in (`2:19.990`, `2.19.990` or `139.99` all work). You get the gap, a grade (Bullseye, In the band, Close or Way off), accuracy, points, your streak and any trophies earned. **Copy result** gives you a short text card to send to a mate.

### The JS Spec

Every option adds front **bite** and **rotation** points (wider front tyres: +2 bite, +1 rotation; a race diff: +1 rotation; a rear wing: −1 rotation; and so on). So does the car itself: RWD +2 rotation, FWD −2 rotation and −1 bite, mid/rear engine +1, a heavy nose −1, and more than 450 hp/t through the rear +1 (+2 over 650).

A build is **JS Spec** when it has front bite of 2 or more, rotation from 1 to 3, and isn't FWD. That's worth a −0.4% driver factor in the prediction and 50 points. Rotation of 5 or more costs +0.8% ("rear problems, the bad kind"). Rotation of −2 or less costs +0.5%.

### The upgrade maths

Each option's PI is fixed for a given car and adds up across options:

`PI = round(176 × (ln(power factor) − ln(weight factor))) + grip PI`

Power and weight effects multiply, so their log-PI adds exactly. The order you fit parts in never matters. For example, a race engine (+28% power) is +43 PI and race weight reduction (−13%) is +25 PI. Grip PI: semi-slicks +22, slicks +36, street tyres −20 (a downgrade that frees up PI), race brakes and suspension +15, full race aero +16. An AWD swap is +12 PI before its 4% weight penalty.

A car's starting PI is the cap minus 45–130, minus a quarter of how far its board PI sits under the cap. Its starting power is `35 × e^(PI/320)` hp per tonne, times a fixed per-car "character" factor of 0.88–1.12, times its weight.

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

A **streak** counts the drafts in a row where you beat the prediction.

## How the prediction works

It's all in [`lib/model.mjs`](lib/model.mjs): pure functions, unit-tested, and no black box.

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

Honest note: a straight line has a slightly lower *mean* miss because it's less thrown by a couple of big outliers. The isotonic curve has the lower *typical* miss, can't go the wrong way, and follows the board where it bends, like the jump from R to X. **About the model** in the app shows these numbers live for your current board, with a chart and a table of every run.

**Board placement** counts the runs faster than the predicted time. A tie goes behind the run that's already there.

## Your data

- History, settings and trophies: `data/garage.json`. It's readable JSON. Writes are atomic (temp file, then rename) and queued, and memory only changes once the file is safely on disk. A broken file is refused rather than overwritten.
- Backups: `data/backups/`. One is taken before the first change each day, and the newest 30 are kept.
- `data/` is git-ignored. So are screenshots from browser checks, in `.local-screens/`.
- **Matsumi is read-only** to Garage. Garage reads the board from Matsumi's `GET /api/runs`, or from its `runs.json` when Matsumi is down, and never writes that file.
- **Matsumi logging** is **off by default**. Turn it on in Settings and each finished draft gets an **"Also log this run to Matsumi"** button. Nothing is sent until you click it for that run, and each run can only be sent once. It POSTs to Matsumi's own `POST /api/runs` with Matsumi's `x-matsumi: 1` header and the body `{ car, pi, time, class, drivetrain, status: "JS Garage draft", notes, date }`. If Matsumi isn't running, it tells you so.
- Your unfinished deal is kept in the browser between reloads. That's a convenience only.
- The test fixture is a snapshot of a real board with only car, class, PI, time and drivetrain. Notes and statuses are left out on purpose.

## Configuration

Your own paths go in **`garage.local.json`** next to `server.mjs`. It's git-ignored, so it never ends up in a commit. Copy [`garage.example.json`](garage.example.json) and keep only the keys you need:

```json
{
  "matsumiRuns": "../js-spec-matsumi/data/runs.json",
  "tuneLib": "../js-spec-tune/lib/tune.mjs",
  "matsumiUrl": "http://127.0.0.1:4174",
  "tuneUrl": "http://127.0.0.1:4181"
}
```

Relative paths are relative to this folder. Restart Garage after editing. Environment variables win over the file, and the file wins over the defaults:

| Variable | `garage.local.json` key | Default | Purpose |
|---|---|---|---|
| `PORT` | | `4185` | Port |
| `GARAGE_DATA` | | `data/garage.json` | Where history, settings and trophies live |
| `GARAGE_MATSUMI_URL` | `matsumiUrl` | `http://127.0.0.1:4174` | Matsumi's address (must be local) |
| `GARAGE_MATSUMI_RUNS` | `matsumiRuns` | `../js-spec-matsumi/data/runs.json` | Matsumi's runs file, read when Matsumi is down (never written) |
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
- `Host: 127.0.0.1:4185` or `localhost:4185`: allowed, as before. Any `Tailscale-*` headers are ignored.
- `Host: your-pc.your-tailnet.ts.net:4185` with a login from `allowedLogins` (case doesn't matter): allowed.
- That same host with any other login, or none: **403** "This app is private."
- Anything else, including the tailnet name on the wrong port: **421**, as before.
- Changes still need the `x-garage: 1` header. The page sends it, so drafting and logging runs from the phone works.

Matsumi and Tune are still reached from the PC over `127.0.0.1`, as before. On the phone, **Open in Tune** goes to `https://<this page's host>:4181/` instead of `127.0.0.1`, so it opens Tune through Tailscale too. The page otherwise only uses relative URLs and a `'self'` Content-Security-Policy. To turn it off: `tailscale serve --https=4185 off`, or delete `remote.json` and restart.

## Security

It only listens on `127.0.0.1`. Requests with any other `Host` header are refused, which stops DNS-rebinding tricks. The one exception is this PC's tailnet name, for the logins in `remote.json` (see [Remote access](#remote-access-optional-tailscale)). Changes need an `x-garage: 1` header that other websites can't send without a CORS preflight, and this server never approves one. It serves a fixed list of files and nothing else on disk, under a strict Content-Security-Policy. The page never uses `innerHTML`: car names and everything else are put on the page as plain text. The Matsumi URL must be a loopback address, so the server can't be pointed anywhere else.

## Privacy

- Everything stays on your PC. Garage makes no calls to the internet: it only talks to Matsumi on `127.0.0.1` and reads Tune's maths file from disk.
- Your history (`data/`) and your paths (`garage.local.json`, or anything named `*.local.*`) are git-ignored.
- The only thing it ever sends anywhere is the opt-in "log this run" request to your own local Matsumi.

## Development

```text
server.mjs             HTTP server + JSON API
lib/garage.mjs         upgrade catalogue, build maths, limits, JS Spec, the deal (shared with the browser)
lib/model.mjs          isotonic fit, bands, adjustments, prediction, board placement
lib/achievements.mjs   scoring, streaks, trophies, share card, hub summary (shared with the browser)
lib/cars.mjs           car sheets from your board runs (drivetrain/weight/layout lookups)
lib/rng.mjs            seeded RNG and the daily seed (shared with the browser)
lib/classes.mjs        PI classes and the power-to-weight prior (shared with the browser)
lib/time.mjs           time parsing/formatting, same as Matsumi's (shared with the browser)
lib/store.mjs          JSON file store, atomic writes, daily backups
lib/matsumi.mjs        read the board; the opt-in run logger
lib/tunebridge.mjs     import Tune's maths and turn a build into Tune's input
lib/remote.mjs         Tailscale remote-access rule (shared by every JS Spec app)
public/                index.html, app.css, app.js - no framework, no build step
tests/                 node:test suite (fake Matsumi server and fake Tune lib; never the real ones)
```

### API

| Route | |
|---|---|
| `GET /health` | `{ ok: true, app: "js-spec-garage" }` |
| `GET /api/summary` | `{ drafts, bestBeat, streak, ... }` for the hub |
| `GET /api/status` | Board, Tune and settings status |
| `GET /api/deal?mode=daily\|free[&seed=n]` | Deal a round |
| `GET /api/model` | The fitted model, its error and the curve |
| `GET /api/drafts` / `POST /api/drafts` | History / lock in `{ mode, seed, date, car, choices }` (rechecked on the server) |
| `GET` / `DELETE /api/drafts/:id` | One draft / bin it |
| `GET /api/drafts/:id/tune` | Starting tune from Tune's maths |
| `POST /api/drafts/:id/result` | `{ time }`: the real run, scored |
| `POST /api/drafts/:id/matsumi` | Opt-in: log the run to Matsumi |
| `GET` / `PUT /api/settings` | `{ matsumiLogging }` |

Every request except `GET` needs the header `x-garage: 1`.

## Licence

[MIT](LICENSE) © 2026 Jess Bradford. This is an unofficial fan tool; game and car names belong to their owners.
