import { pollUntil } from './poll-until.ts'
import { FAKE_ANSWER } from './waits.ts'

// The one until of the unit tests: waits until check holds (sync or async), FAKE_ANSWER by default, and fails naming the
// check's source text and the limit. It is pollUntil with the interval set, nothing more. router-fakes.ts and
// plugins-manager-fakes.ts hand it on. A suite that doesn't build a router takes it from here, so it doesn't load the
// router's parts, and a suite whose waits are for something other than a fake's answer binds its own limit with untilWithin
export const until = (check: () => unknown, ms = FAKE_ANSWER): Promise<void> => pollUntil(check, { timeout: ms, interval: 2 })

// An until whose default limit is the given one, such as SETTLED for a suite that waits on a timer, or CORE_ANSWER for one
// that waits on the real core
export const untilWithin = (limit: number) => (check: () => unknown, ms = limit): Promise<void> => until(check, ms)
