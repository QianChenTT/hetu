// @vitest-environment happy-dom
import '@codemirror/view'
import { expect, it } from 'vitest'
import { editorOn } from './hidden-view.ts'

// CodeMirror reads the platform once, as it loads, so a test that loads it first would press keys that do nothing (EP-19.108)
it('refuses a platform named after CodeMirror loaded', async () => {
  const own = navigator.platform.startsWith('Mac') ? 'win' : 'mac'
  await expect(editorOn(own)).rejects.toThrow('CodeMirror loaded before the platform')
})
