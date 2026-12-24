import { defineConfig } from 'vitest/config'
import { DRIVEN_TEST } from '../waits.ts'

// The tests that start the driven build, named *.real.test.ts, the journeys among them. The rest of tier 0's tests run
// in the unit suite. Files run side by side, each instance on folders of its own, starting one at a time behind the
// memory gate, and an instance holding the door waits for the others through its lock. The fixtures run alone, from
// instance.real.test.ts. The timing runs alone too, with HETU_TIER0_TIMING=1, so no other file's instances share the
// machine with the starts it times
// The files a plain run takes, read by scripts/behaviour-table.ts too
export const TEST_FILES = ['test/tier0/*.real.test.ts', 'test/tier0/journeys/*.real.test.ts']

export default defineConfig({
  test: {
    include: process.env.HETU_TIER0_FIXTURES === '1'
      ? ['test/tier0/fixtures/*.real.test.ts']
      : process.env.HETU_TIER0_TIMING === '1' ? ['test/tier0/timing.real.test.ts'] : TEST_FILES,
    exclude: process.env.HETU_TIER0_TIMING === '1' ? [] : ['test/tier0/timing.real.test.ts'],
    maxWorkers: process.env.HETU_TIER0_TIMING === '1' ? 1 : 3,
    testTimeout: DRIVEN_TEST,
    hookTimeout: DRIVEN_TEST,
  },
})
