import { defineConfig } from 'vitest/config'

// A run from the repo root takes core's config, so core's unit tests run with its excludes and never the end-to-end,
// packaged, installed or tier 0 real tests, which each start the built app and have a config of their own
export default defineConfig({
  test: {
    projects: ['core'],
  },
})
