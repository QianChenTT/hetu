import { configDefaults, defineConfig } from 'vitest/config'
import { DRIVEN_TEST, onCi } from '../waits.ts'
import { RetryLog } from './retry-log.ts'

// The e2e files that guard a control of the trust boundary (design/threat-model.md): the plugin sandbox and its
// frames, the trusted window and its Confirm, the gate, the notes folder's writes and the install. A guard that fails
// by chance must stay red and be looked at, so these never retry, on CI or off (EP-23.3.6, requirement 5, the
// conservative side until Han says otherwise). A file that guards a control goes here, nothing else decides it
export const NO_RETRY = [
  'test/e2e/wall.test.ts',
  'test/e2e/workers.test.ts',
  'test/e2e/worker-script.test.ts',
  'test/e2e/probes.test.ts',
  'test/e2e/exfiltration.test.ts',
  'test/e2e/frames.test.ts',
  'test/e2e/frame-opens.test.ts',
  'test/e2e/misuse.test.ts',
  'test/e2e/human-open.test.ts',
  'test/e2e/shortcut.test.ts',
  'test/e2e/enter-row.test.ts',
  'test/e2e/trusted.test.ts',
  'test/e2e/trusted-requests.test.ts',
  'test/e2e/trusted-drawn.test.ts',
  'test/e2e/trusted-press.test.ts',
  'test/e2e/trusted-tabs.test.ts',
  'test/e2e/trusted-install.test.ts',
  'test/e2e/connect.test.ts',
  'test/e2e/door.test.ts',
  'test/e2e/shim.test.ts',
  'test/e2e/policy-jobs.test.ts',
  'test/e2e/luoshu.test.ts',
  'test/e2e/providers.test.ts',
  'test/e2e/history-exec.test.ts',
  'test/e2e/storage.test.ts',
  'test/e2e/note-images.test.ts',
]

// Each test starts the built app, so one file at a time with room for Electron to start. On CI a failed test runs once
// more and each retry is logged by name (retry-log.ts), a local run never retries. The packaged run
// (scripts/e2e-packaged.ts, npm run test:e2e:packaged) uses this config too, so it retries the same way
export default defineConfig({
  test: {
    // Builds hetu once a run, before any test. A project doesn't inherit a root globalSetup, so it runs once
    globalSetup: ['test/e2e/build-first.ts'],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: DRIVEN_TEST,
    hookTimeout: DRIVEN_TEST,
    reporters: ['default', new RetryLog()],
    projects: [
      {
        extends: true,
        test: {
          name: 'retried',
          include: ['test/e2e/**/*.test.ts'],
          exclude: [...configDefaults.exclude, ...NO_RETRY],
          retry: onCi(process.env) ? 1 : 0,
        },
      },
      { extends: true, test: { name: 'trust-path', include: NO_RETRY, retry: 0 } },
    ],
  },
})
