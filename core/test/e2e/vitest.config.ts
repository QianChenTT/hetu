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

// The e2e files the packed run leaves out, each with why it can't differ there. npm run test:e2e runs every file and so
// does the packed run but for these, so a new file runs in both until it is named here. What a packed build differs in:
// main.js, the preloads and the pages are read from inside app.asar, one constant in main.js says it is packaged, which
// only moves the install folder and where the door is read from, the executable is hetu's own and its fuses are flipped.
// The pages and preloads hold the same bytes in both. A file that tests any of that stays in both runs: starts and
// quits, workers and utility processes, frames, pictures and files served, a save as what is tested, the trusted window
// or an install. A file with one such case stays whole and so does a file of NO_RETRY
export const NOT_PACKED: Readonly<Record<string, string>> = {
  'test/e2e/tables.test.ts': 'how the editor page draws a table over its Markdown and what a click, a key, a copy and an IME do there, and which marks of a hostile plugin it refuses, all in the page',
  'test/e2e/hidden-line.test.ts': 'where the editor page puts the caret and a key beside a line hidden whole, by the Edit menu too, whose code is the same in both, a save made to read the text back',
  'test/e2e/task-boxes.test.ts': 'how the editor page draws a box over a task and what a click, a key and an IME do there, which marks of a hostile plugin it refuses and which plugin it names for a change, all in the page',
  'test/e2e/crafted-note.test.ts': 'the limits of the editor page\'s parser on notes made to stop it, a save made to read the text back',
  'test/e2e/rows.test.ts': 'which rows of a plugin\'s list the editor page draws on a scroll, a resize and a redraw',
}
const packed = process.env.HETU_E2E_APP !== undefined

// Each test starts the built app, so one file at a time with room for Electron to start. On CI a failed test runs once
// more and each retry is logged by name (retry-log.ts), a local run never retries. The packaged run
// (scripts/e2e-packaged.ts, npm run test:e2e:packaged) uses this config too, so it retries the same way, and leaves out
// NOT_PACKED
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
          exclude: [...configDefaults.exclude, ...NO_RETRY, ...(packed ? Object.keys(NOT_PACKED) : [])],
          retry: onCi(process.env) ? 1 : 0,
        },
      },
      { extends: true, test: { name: 'trust-path', include: NO_RETRY, retry: 0 } },
    ],
  },
})
