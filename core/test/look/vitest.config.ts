import { defineConfig } from 'vitest/config'

// The checks of the design profile, in Electron's Chromium and alone, so the other suites never start a window for them
export default defineConfig({
  test: {
    include: ['test/look/**/*.look.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
})
