import { defineConfig } from 'vitest/config'
import { DRIVEN_SHORT, DRIVEN_TEST } from '../waits.ts'

// Each test starts the packed build as a plain process, one at a time, with room for Electron to start
export default defineConfig({
  test: {
    include: ['test/packaged/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: DRIVEN_TEST,
    hookTimeout: DRIVEN_SHORT,
  },
})
