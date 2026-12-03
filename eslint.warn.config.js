// D-560's warning: a file of logic over 400 lines. A second pass, since a rule can't be set twice in one config.
// Headers hold only types and constants, so they are not logic. A warning never fails the run
import comments from '@eslint-community/eslint-plugin-eslint-comments'
import tseslint from 'typescript-eslint'
import { ignores, source } from './eslint.config.js'

export default [
  { ignores: [...ignores, '**/header.ts'] },
  {
    files: source,
    languageOptions: { parser: tseslint.parser },
    plugins: { 'eslint-comments': comments },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: { 'max-lines': ['warn', { max: 400, skipBlankLines: true, skipComments: true }] },
  },
]
