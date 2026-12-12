import { defineConfig } from 'vitest/config'

// The checks of the design profile, in Electron's Chromium and alone, so the other suites never start a window for them
export default defineConfig({
  test: {
    include: ['test/look/**/*.look.ts'],
    fileParallelism: false,
    // Verbose prints a test's annotations where they are read, and the agent's minimal reporter, which hides every passing test, is not the default here
    reporters: ['verbose'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
})
