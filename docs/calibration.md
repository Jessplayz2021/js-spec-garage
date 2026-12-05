# Calibration: Garage's formula against real FH6 data

This page records how Garage's upgrade prices and PI compare with real numbers from the game, and
what was changed because of them ([js-spec-idm#32](https://github.com/Jessplayz2021/js-spec-idm/issues/32)).
The real numbers live in [`lib/verified.mjs`](../lib/verified.mjs). So far that's one car.

`tests/verified.test.mjs` checks every number in the two tables below against the code, so this
page can't drift from what Garage actually does.

## How verified data is used

- **For a car with verified data, the real number wins.** Its option shows the game's price and PI,
  marked **✓ verified** on the build screen.
- **An option made of several measured parts** (the J50's race engine is seven parts) gets the exact
  sum of their prices, which is verified. Its PI is the sum of PI changes measured one part at a time.
  The game rounds each one, so the total fitted together can differ by a point or two. That PI is
  marked **≈ estimated** until someone measures the parts fitted together.
- **Other options in the same category** on that car are Garage's formula, scaled by the same
  real-to-formula ratio as the verified option. Without that, the J50's Sport engine (+26 PI) would
  beat the real Race engine (+20 PI) and cost less than half as much. These stay **≈ estimated**.
- **Every other car** uses Garage's formula, marked **≈ estimated**.
- **Swaps are per car.** A swap in a car's verified data is offered and marked verified. If the data
  lists every swap the car has, as the J50's does, no other swap is offered. Cars with no data still
  get Garage's generic drivetrain swaps and NA-to-boost swaps, each marked **"≈ Estimated: may not
  exist for this car"**. Engine swaps appear only where the data lists them.
- The J50's verified data also says it's twin-turbo from the factory. Garage had guessed it was
  naturally aspirated, so it used to offer turbo swaps instead of the race turbo the game has.

## The 2017 Ferrari J50 (Jess, in-game, 2 Dec 2026)

Stock S1 772, RWD, twin-turbo V8. Each real row is one part fitted to the stock car. "Before" is
Garage on `main` before this change, for this car. "Formula now" is Garage's formula for a car with
no verified data (RWD, turbo). "J50 now" is what the J50's build screen shows.

| Garage option | J50 part(s) | Real CR | Real PI | Before CR | Before PI | Formula now CR | Formula now PI | J50 now CR | J50 now PI | Label |
|---|---|---|---|---|---|---|---|---|---|---|
| `engine.race` | Intake, fuel system, ignition, exhaust, valves, intercooler, flywheel (Race; no camshaft) | 17,400 | +20 | 15,000 | +43 | 15,000 | +43 | 17,400 | +20 | price ✓ verified, PI ≈ estimated (sum of 7) |
| `engine.swap-v12-hybrid` | Engine swap: 6.3L V12 Hybrid | 77,500 | +36 | — | — | — | — | 77,500 | +36 | ✓ verified |
| `aspiration.race` | Twin turbo (Race) | 5,400 | +10 | 16,000 | +44 | 11,000 | +30 | 5,400 | +10 | ✓ verified |
| `weight.race` | Weight reduction (Race) | 2,350 | +24 | 12,000 | +25 | 12,000 | +25 | 2,350 | +24 | ✓ verified |
| `compound.semi` | Semi-slick tyre compound | 10,000 | +16 | 4,000 | +22 | 4,000 | +22 | 10,000 | +16 | ✓ verified |
| `width.front` | 275 mm front tyres | 2,800 | +4 | 2,000 | +6 | 2,000 | +6 | 2,800 | +4 | ✓ verified |
| `width.rear` | 335 mm rear tyres | 4,000 | +5 | 2,000 | +6 | 2,000 | +6 | 4,000 | +5 | ✓ verified |
| `width.both` | Both of the above | 6,800 | +9 | 3,500 | +10 | 3,500 | +10 | 6,800 | +9 | price ✓ verified, PI ≈ estimated (sum of 2) |
| `drivetrain.awd` | AWD drivetrain swap (from RWD) | 10,000 | +6 | 12,000 | +5 | 12,000 | +5 | 10,000 | +6 | ✓ verified |
| `transmission.race` | Clutch, transmission, driveline, diff (Race) | 9,000 | 0 | 6,000 | +9 | 6,000 | 0 | 9,000 | 0 | price ✓ verified, PI ≈ estimated (sum of 4) |

Also measured, with no Garage option of their own: race springs and dampers (2,050 CR, 0 PI), race
front anti-roll bars (1,900 CR, 0 PI), and upgraded front and rear track width (300 CR each, 0 PI).
Garage's `chassis.race` is brakes and suspension together, and the brakes and rear anti-roll bars
aren't measured yet, so it stays Garage's estimate (7,500 CR, +15 PI).

Not offered on the J50 any more: the FWD swap (the game doesn't have one for this car) and the turbo
swaps Garage offered when it thought the J50 was naturally aspirated.

### Scaled estimates on the J50

Formula options in a category that has a verified option, scaled by that option's real-to-formula
ratio for this car (prices rounded to 50 CR). These are still guesses, marked **≈ estimated**.

| Garage option | Scaled from | Formula CR | Formula PI | J50 now CR | J50 now PI |
|---|---|---|---|---|---|
| `engine.street` | `engine.race` | 3,000 | +14 | 3,500 | +7 |
| `engine.sport` | `engine.race` | 7,500 | +26 | 8,700 | +12 |
| `aspiration.bigger` | `aspiration.race` | 6,000 | +19 | 2,950 | +6 |
| `weight.street` | `weight.race` | 2,500 | +7 | 500 | +7 |
| `weight.sport` | `weight.race` | 6,000 | +15 | 1,200 | +14 |
| `compound.street` | `compound.semi` | 0 | −20 | 0 | −15 |
| `compound.slick` | `compound.semi` | 8,000 | +36 | 20,000 | +26 |
| `compound.rally` | `compound.semi` | 2,500 | −6 | 6,250 | −4 |
| `transmission.sport` | `transmission.race` | 2,500 | 0 | 3,750 | 0 |

The slick's 20,000 CR is the weakest of these: it's the semi-slick's 2.5× price ratio applied to a
part nobody has priced. The Street and Sport tiers are the next thing to measure (see below).

## Constants: what changed and what didn't

The rule: change a constant only where the J50 shows it's wrong in a way that can't just be this
car. One car can't tell "Garage's number is wrong" apart from "this car is unusual".

### Changed

| Constant | Before | After | Why |
|---|---|---|---|
| Transmission PI, Sport | +4 | 0 | The J50's race clutch, transmission, driveline and diff each add **0 PI**. They change shift time and unlock tuning; they don't change the stats PI is made of. A Sport part can't add more than the Race part, so Sport goes to 0 too. |
| Transmission PI, Race | +9 | 0 | As above. Four separate zero readings, and a reason that applies to every car. Race still gives +1 rotation, which is handling, not PI. |

### Left alone, with the reason

| Constant | Garage | J50 | Why it stays |
|---|---|---|---|
| AWD swap PI (`DT_PI.AWD`) | +12 traction, −7 for the 4% weight: **+5 net** | +6 | `DT_PI` says +12, but that's before the weight penalty. The swap Garage actually offers nets +5 PI, one point off the real +6. That's close enough not to change on one car. |
| AWD swap price | 12,000 CR | 10,000 CR | 17% off on one car. Prices may scale per car; we need a second car to know. |
| Power PI (`K_PW` = 176) | Turbo +74 hp ≈ +18 PI | +10 PI | Taking the J50 as about 680 hp stock (the issue's estimate), power is worth roughly half what Garage assumes on this car (exhaust +31 hp: Garage +8, real +6; V12 swap +355 hp: Garage about +74, real +36). Jess also saw PI per hp shrink as power grows, so a fast S1 car is the wrong place to set a constant used from D to X. **This is the biggest known error.** Measure a D or C car's engine parts before changing it. |
| Weight PI | Race −13% = +25 | −241 kg = +24 | Matches within a point. |
| Weight price | 12,000 CR (Race) | 2,350 CR | About 5× too high, but per-car price scaling is unknown. Needs a second car. |
| Semi-slick PI | +22 | +16 | Tyre PI probably depends on the car's stock grip and class. A guess either way, so it stays. |
| Semi-slick price | 4,000 CR | 10,000 CR | 2.5× too low on this car; same reason as the weight price. |
| Tyre width PI | +6 front, +6 rear | +4, +5 | Within 2 PI. |
| Brakes & suspension PI | +7 Sport, +15 Race | springs 0, front anti-roll bars 0 | Suspension adds no PI, so Garage's +15 would all have to be brakes. Brakes aren't measured, so changing it would be a guess. |

## What to measure next

To calibrate well, a car needs the same rows as the J50, plus the tiers below Race. Best next:

1. **A D-class car** (the D MX-5 from the issue's reference list). Low PI is where `K_PW` matters
   most, and it shows whether part prices scale with the car.
2. **A B-class AWD car** (the Impreza STI). An AWD car shows whether its drivetrain parts are also
   0 PI, and whether a RWD swap exists and what it's worth.
3. **An S2 or X car**, to see whether power's PI shrinks further at the top.

For each car, one part at a time on the stock car, record the price, the effect and the PI shown:

- engine parts at **Street, Sport and Race** (at least exhaust and intake), and the turbo or
  supercharger tiers, or the aspiration swaps if it's naturally aspirated;
- weight reduction and tyre compound at **every tier**, including slicks;
- **brakes** (Race) and **rear anti-roll bars**, so `chassis` can be split into brakes and suspension;
- front and rear tyre width, and the front splitter and rear wing if the car has them;
- **every swap** the car offers (engine, drivetrain, aspiration), and a note when a kind of swap isn't offered;
- one **full build** with its total PI, to check that single-part changes add up.

## Other sources

Wiki tables (for example ForzaHorizonWiki) could fill this in faster, but they are **not** used,
scraped or copied. Whether their licence allows it is Jess's call. The data format is ready for it:
a source in `SOURCES` with `kind: 'third-party'`, its `url` and `licence`, and `licenceCleared: false`
is ignored row by row until Jess sets `licenceCleared: true`.
