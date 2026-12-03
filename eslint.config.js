// D-560 size limits: no file over 800 lines, no function over 80, a warning for a file of logic over 400 (see
// eslint.warn.config.js). Nothing else is checked here. A new function or file that needs more carries a disable
// comment saying why after "--". The files below were over before the check, each held at its size of then
import comments from '@eslint-community/eslint-plugin-eslint-comments'
import tseslint from 'typescript-eslint'

const fn = { skipBlankLines: true, skipComments: true }

// File to the lines of its longest function, as the rule counts them. Over the limit before the check, split when next
// changed. A function in the file may not pass it and a new one fails at it
const longFunctions = {
  'core/api/describe.ts': 90,
  'core/backend/door/clients.ts': 84,
  'core/backend/door/pipe.ts': 105,
  'core/backend/door/server.ts': 184,
  'core/backend/lock/lock.ts': 132,
  'core/backend/main.ts': 346,
  'core/backend/policy/gate/actions.ts': 128,
  'core/backend/providers/exec/exec.ts': 122,
  'core/backend/providers/history/history.ts': 313,
  'core/backend/providers/luoshu/luoshu.ts': 568,
  'core/backend/providers/storage/store.ts': 93,
  'core/backend/updater/updater.ts': 109,
  'core/frontend/editor/draw.ts': 115,
  'core/frontend/editor/layers.ts': 102,
  'core/frontend/editor/layout/layout.ts': 142,
  'core/frontend/editor/page.ts': 579,
  'core/sdk/testing/drawer.ts': 113,
}

// File to its lines. Over the limit before the check, split when next changed
const longFiles = {
  'core/backend/providers/luoshu/luoshu.ts': 817,
}

// Source: shipped code and tooling. Tests, built output and installed packages are not. fixtures/ holds the inputs the
// tests feed hetu (sample notes and a starter artifact), not code it runs, and prelude.js is one short script copied
// into workers as written
export const source = ['core/**/*.{ts,tsx}', 'scripts/**/*.ts', 'core/frontend/workers/prelude.js']
export const ignores = ['**/node_modules/**', '**/dist/**', '**/*.test.*', 'core/test/**', 'fixtures/**']

export default [
  { ignores },
  {
    files: source,
    languageOptions: { parser: tseslint.parser },
    plugins: { 'eslint-comments': comments },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      'max-lines-per-function': ['error', { max: 80, ...fn }],
      // D-560 counts lines as they are
      'max-lines': ['error', { max: 800, skipBlankLines: false, skipComments: false }],
      'eslint-comments/require-description': 'error',
    },
  },
  ...Object.entries(longFunctions).map(([file, max]) => ({
    files: [file],
    rules: { 'max-lines-per-function': ['error', { max, ...fn }] },
  })),
  ...Object.entries(longFiles).map(([file, max]) => ({
    files: [file],
    rules: { 'max-lines': ['error', { max, skipBlankLines: false, skipComments: false }] },
  })),
]
