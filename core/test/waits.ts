import { FIRST_IN_LINE_MS, INPUT_DELAY_MS } from '../api/trusted.ts'

// How long a test waits for something, from one place. A test that waits takes its time from here and says in a comment
// on its line when it can't. A bare number in a wait fails wait-detector.test.ts. A wait ends the moment the thing it
// waits for happens, so a longer limit costs nothing on a pass: it only decides how long a hang takes to show. The limits
// are generous so that a slow runner is never mistaken for a hang, and a red test fails in seconds under fast-fail mode
//
// Two sets of values: local, for a capable machine, and a longer one when the CI environment variable is set (GitHub
// sets it). HETU_FAST_FAIL=1 divides every limit by 3 with a floor of 1 s, for a red sweep that wants each failure in
// seconds. A sweep that is meant to go green runs without it. No library
//
// A wait that fits none of the constants below waits on the wrong thing: wait on its event or a value polled instead

type Set = {
  DRAWN: number
  CORE_ANSWER: number
  FAKE_ANSWER: number
  WINDOW_PAINTED: number
  APP_STARTED: number
  SETTLED: number
  TEST_BODY: number
  LONG_TEST_BODY: number
  TEST_HOOKS: number
  DRIVEN_TEST: number
  DRIVEN_SEQUENCES: number
  DRIVEN_SHORT: number
  TRUSTED_MARGIN: number
}

const LOCAL: Set = {
  // A thing drawn: an element of a page that is open and settled shows up, or its text changes, after an action on it
  // (a click, a key, a message from the core). One render, no process start. Waiting on a selector, a text or a count
  DRAWN: 5_000,
  // A core answer: one call to the core and its reply, or the event it raises, once the core runs. A request over the
  // door, a change notice, a stored value read back. No window or process start in it
  CORE_ANSWER: 5_000,
  // A fake's answer: an in-process fake (the fakes of plugins-manager-fakes.ts) answers from memory with no process, no
  // file and no window in the way. Its limit is under CORE_ANSWER, so a fake that never answers shows sooner than a
  // core that is slow
  FAKE_ANSWER: 3_000,
  // A window open and painted: a window or frame is made and its page has loaded and drawn its first frame. Counted
  // from the call that makes it, so it holds the page's load and first render
  WINDOW_PAINTED: 15_000,
  // The app started: the process is launched and the core has said it is ready, a launch of the driven build. It holds
  // the boot checks and the plugins starting, and a cold first start on a data folder, which is slower than a restart
  APP_STARTED: 30_000,
  // State settled: something that happens on its own after the last change, by a timer or a watcher or a retry, with no
  // event to wait on. A debounce flushed, a file watcher noticed, a log segment closed. Use it only when there is truly
  // no event: an event or a polled value is the first choice
  SETTLED: 10_000,
  // A test's body: the limit for one test, set where vitest takes it (testTimeout, a test's own timeout). It holds
  // everything the test does, so it is above the sum of the waits the test makes in a row
  TEST_BODY: 20_000,
  // A unit test's long body: the limit for one unit test that does long work by itself, many calls in a loop, git or
  // tsc run as a child process, a build read from disk, a file made large. The rule: use it only on a unit test (the
  // run of core/vitest.config.ts) that measured past about a third of TEST_BODY or that makes work in a loop, and never
  // for a test that starts the built app, which takes the DRIVEN constants below. It is for the test as a whole and
  // never for one step in it: an ask or a poll in it still waits CORE_ANSWER or what it waits on. The longest such
  // body runs about 8 s locally. The unit bodies that had 30, 60 and 120 s before this constant are on it
  LONG_TEST_BODY: 60_000,
  // A test's hooks: the limit for a beforeAll, afterAll, beforeEach or afterEach (hookTimeout). Setup and teardown make
  // and remove folders, start and stop processes and are slower than a body
  // HOLD_TIMEOUT in hold.ts is this constant: 30 s locally, 60 s on CI and 10 s under fast-fail, which is fine for a red
  // sweep only, where a hold test that waits out a held file has to fail fast
  TEST_HOOKS: 30_000,
  // A driven test's limit, for a body or a hook of a suite that starts the built app, the packed build or an install and
  // drives it: the e2e, tier 0, packaged and installed suites and the look checks. Electron's start, the plugins and a
  // cold data folder all come inside it, so it is far above a unit's TEST_BODY. It is a limit for the test as a whole,
  // not for a step in it: a step waits on the constants above
  DRIVEN_TEST: 120_000,
  // Tier 0's model-based commands: a few long sequences of commands in one test, each sequence an instance's start and
  // some tens of agreed steps, so about 90 s locally when green
  DRIVEN_SEQUENCES: 240_000,
  // The shorter driven limit: a driven body that opens pages alone (the look checks) and a hook that starts one plain
  // process (the installed and packaged suites), which have no per-test app start to hold. Use DRIVEN_TEST when in doubt
  DRIVEN_SHORT: 60_000,
  // The margin added to each trusted delay below: what a slow machine needs on top of the delay's own time
  TRUSTED_MARGIN: 500,
}

const ON_CI: Set = {
  // CI's Windows and macOS runners are slow and uneven, and a job shares its machine with others. About 2 to 3 times the
  // local value, so a test that waits for something that takes seconds on a runner passes where a capable machine
  // takes one
  DRAWN: 15_000,
  CORE_ANSWER: 15_000,
  FAKE_ANSWER: 8_000,
  WINDOW_PAINTED: 45_000,
  APP_STARTED: 90_000,
  SETTLED: 25_000,
  TEST_BODY: 40_000,
  LONG_TEST_BODY: 120_000,
  TEST_HOOKS: 60_000,
  DRIVEN_TEST: 240_000,
  DRIVEN_SEQUENCES: 480_000,
  DRIVEN_SHORT: 120_000,
  TRUSTED_MARGIN: 2_000,
}

// The CI variable as GitHub sets it. Empty, false and 0 are no CI
export const onCi = (env: NodeJS.ProcessEnv) => env.CI !== undefined && !['', 'false', '0'].includes(env.CI)

// Fast-fail mode is for red sweeps only, on HETU_FAST_FAIL=1 and nothing else
const fastFail = (env: NodeJS.ProcessEnv) => env.HETU_FAST_FAIL === '1'

// A third of a limit, never under 1 s and never more than the limit itself
const third = (ms: number) => Math.min(ms, Math.max(Math.round(ms / 3), 1_000))

// Every constant as an environment sets it. The environment is a parameter so waits.test.ts can read each case
export function waitsFor(env: NodeJS.ProcessEnv) {
  const set = onCi(env) ? ON_CI : LOCAL
  const limit = (ms: number) => (fastFail(env) ? third(ms) : ms)
  return {
    DRAWN: limit(set.DRAWN),
    CORE_ANSWER: limit(set.CORE_ANSWER),
    FAKE_ANSWER: limit(set.FAKE_ANSWER),
    WINDOW_PAINTED: limit(set.WINDOW_PAINTED),
    APP_STARTED: limit(set.APP_STARTED),
    SETTLED: limit(set.SETTLED),
    TEST_BODY: limit(set.TEST_BODY),
    LONG_TEST_BODY: limit(set.LONG_TEST_BODY),
    TEST_HOOKS: limit(set.TEST_HOOKS),
    DRIVEN_TEST: limit(set.DRIVEN_TEST),
    DRIVEN_SEQUENCES: limit(set.DRIVEN_SEQUENCES),
    DRIVEN_SHORT: limit(set.DRIVEN_SHORT),
    // The trusted window's delays are imported from the contract, so a change there moves the wait with it. A wait
    // for one is the delay plus the margin: the delay is a fact, so only the margin is a limit and fast-fail divides
    // only that. A wait can't end before the delay does, which is why it isn't one of the generic limits above
    TRUSTED_MARGIN: limit(set.TRUSTED_MARGIN),
    // The input delay after the trusted window shows or gains focus (INPUT_DELAY_MS): a click inside it is refused, so
    // a test that clicks waits this first
    INPUT_DELAY_WAIT: INPUT_DELAY_MS + limit(set.TRUSTED_MARGIN),
    // How long a request is first in line before its Confirm counts (FIRST_IN_LINE_MS), the longest of the trusted
    // delays, which the editor's notice waits too before it opens the trusted window
    FIRST_IN_LINE_WAIT: FIRST_IN_LINE_MS + limit(set.TRUSTED_MARGIN),
  }
}

export const { DRAWN, CORE_ANSWER, FAKE_ANSWER, WINDOW_PAINTED, APP_STARTED, SETTLED, TEST_BODY, LONG_TEST_BODY, TEST_HOOKS, DRIVEN_TEST, DRIVEN_SEQUENCES, DRIVEN_SHORT, TRUSTED_MARGIN, INPUT_DELAY_WAIT, FIRST_IN_LINE_WAIT } = waitsFor(process.env)

// The slack on a delay timed by the page's own clock. A MutationObserver marks a control drawn in its callback, which
// runs once the draw that greys it ends, so the mark can come a few ms after the page's delay began. Not a wait, so
// fast-fail leaves it as it is
export const PAGE_MARK_SLACK = 50
