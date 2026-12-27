# core/test

The tests of hetu's core, in suites by what they start. Each suite has its own vitest config and command, all run from the repo root

| Suite | Where | What it starts | Command | In CI |
|---|---|---|---|---|
| Unit | `test/*.test.ts`, `contract/`, `door/`, `modules/` and tier 0's plain tests | nothing, fakes in place of Electron and the disk | `npm test` | every pull request |
| End to end | `e2e/` | the built app, one file at a time | `npm run test:e2e` | every pull request |
| End to end, packed | `e2e/` but for the files that can't differ there (`NOT_PACKED` in `e2e/vitest.config.ts`) | a packed build that isn't locked | `npm run test:e2e:packaged` | every pull request |
| Packaged | `packaged/` | the packed build as a plain process | `npm run test:packaged` | every pull request |
| Installed | `installed/` | the install | `npm run test:installed -w hetu-core` | no |
| Tier 0 | `tier0/*.real.test.ts`, `tier0/journeys/` | the driven build with the shipped plugins zip, which it refuses when the zip is stale | `npm run tier0` | every pull request |
| Look | `look/*.look.ts` | Electron's Chromium with a page of `docs/hetu.css` or the trusted window | `npm run test:look -w hetu-core` | no, run by hand |

Windows runs every suite on each pull request. macOS runs only when CI is started by hand

`npm run behaviours` writes `docs/behaviours.md` from the tests' names: each behaviour of a part with a fake and the sides that run it, the tier 0 tests `contract/behaviour-parts.ts` names as its real check, tier 0's other tests and the fakes no contract side runs. CI fails when the page is stale or a named test is gone

## Waits

A test waits for something to happen, never for a guessed time. Its limit only decides how long a hang takes to show

- `waits.ts` holds every limit, with longer ones on CI. `HETU_FAST_FAIL=1` cuts them to a third, for a sweep that expects reds
- `until.ts` and the `until` of each suite's helpers poll a check through `poll-until.ts` and say what they waited for
- `wait-detector.test.ts` fails on a wait written as a bare number. Take the time from `waits.ts`, or say in a comment on its line why the number is right. The old ones left are counted per file in `waits-baseline.json`, which only goes down. After removing some, run that test once with `WAITS_BASELINE_WRITE=1` and read the diff
- On CI a failed end to end test runs once more and is named in the log. The files that guard the trust boundary never retry (`NO_RETRY` in `e2e/vitest.config.ts`)

## Random commands

`tier0/journeys/commands.real.test.ts` runs random sequences of a person's commands (open, type, save, rename, move, delete, new note, the Views menu, Real text) on the driven build and checks hetu against a model after each (`commands.ts`). It uses fast-check, one instance to a sequence. The seed is written in the test, so a run is the same every time and a failure ends it unshrunk. To explore by hand, on macOS or Linux:

```sh
HETU_COMMANDS_SEED=7 HETU_COMMANDS_COUNT=5 npm run tier0 -- commands
```

- `HETU_COMMANDS_SEED` is another seed, `HETU_COMMANDS_COUNT` the number of sequences. With either, a failure is shrunk, each try costing a start
- A failure prints its `seed`, `path` and `replayPath`. Replay it with `HETU_COMMANDS_SEED`, `HETU_COMMANDS_PATH` and `HETU_COMMANDS_REPLAY_PATH` set to them, `HETU_COMMANDS_COUNT` as it was
- A change to the commands or their order changes what every seed runs

## Look

The look suite measures what a page drew instead of comparing screenshots, so a defect is never frozen into a baseline. It reads each element's box, styles and lines of text from Chromium's own layout (`layout.ts`) and checks them against rules

- `checks.ts`, `drawn.ts` and `placed.ts` hold the design profile's checks a script can make, named by their ids there (V1 to V13). `checks.look.ts` proves each one on a clean gallery page and on that page with one fault planted
- `gaps.ts` holds the trusted window's own rules: `placesOf` reads where the shared parts stand so a tab switch moves none of them, and `blanks` finds empty stretches of the content taller than a row
- `pages.look.ts` runs all of them on the gallery and on every tab of the trusted window, with a request and an install to review, while switching tabs and with a Confirm raised
- `page.ts` opens the blank Electron window every look page draws in (`quietWindow`), placed the way hetu's own windows are in a quiet run: off every display, see-through and never focused, but shown, since a hidden window draws about 2 frames a second on a heavy page and every click then waits. `page.look.ts` checks it draws at frame rate and sits off screen at the size asked

A page that breaks a rule on purpose is named as an exception agreed before the build, and a check is never loosened to make a test pass. A check that found nothing to look at is skipped, which counts as no pass

