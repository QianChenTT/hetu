// D-560 size limits: no file over 800 lines, no function over 80, and nothing else is checked here.
// A function or file that needs more carries a disable comment saying why after "--"
import comments from '@eslint-community/eslint-plugin-eslint-comments'
import tseslint from 'typescript-eslint'

export default [
  {
    // Tests, built output and installed packages are not source
    ignores: ['**/node_modules/**', '**/dist/**', '**/*.test.*', 'core/test/**', 'core/build/licenses/**'],
  },
  {
    files: ['core/**/*.{ts,tsx}', 'scripts/**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { 'eslint-comments': comments },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      'max-lines-per-function': ['error', { max: 80, skipBlankLines: true, skipComments: true }],
      // D-560 counts lines as they are
      'max-lines': ['error', { max: 800, skipBlankLines: false, skipComments: false }],
      'eslint-comments/require-description': 'error',
    },
  },
]
