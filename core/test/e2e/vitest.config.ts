import { defineConfig } from 'vitest/config'
import { DRIVEN_TEST } from '../waits.ts'
import { RetryLog, retryFor } from './retry-log.ts'

// Each test starts the built app, so one file at a time with room for Electron to start. On CI a failed test runs once
// more and each retry is logged by name (retry-log.ts), a local run never retries
export default defineConfig({
  test: {
    include: ['test/e2e/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: DRIVEN_TEST,
    hookTimeout: DRIVEN_TEST,
    retry: retryFor(process.env),
    reporters: ['default', new RetryLog()],
  },
})
