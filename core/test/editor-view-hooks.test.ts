import { ChangeSet } from '@codemirror/state'
import { expect, it, vi } from 'vitest'
import type { Drawer, Instance } from '../frontend/editor/bridge.ts'
import { EditorStore } from '../frontend/editor/store.ts'
import { viewHooks } from '../frontend/editor/view-hooks.ts'

// Which edits of a plugin's answer the human goes by it (EP-19.68)
it.each([['human', true], ['plugin', false], ['outside', false]] as const)('tells the drawer whose a change by the %s is', (by, human) => {
  const changed = vi.fn()
  const hooks = viewHooks(new EditorStore(() => null), () => ({ notes: null, drawer: { changed } as unknown as Drawer, layers: null }), () => {}, () => {}, false)
  const [instance, changes] = [{ id: 'n1' } as Instance, ChangeSet.empty(0)]
  hooks.changed(instance, changes, by, [])
  expect(changed).toHaveBeenCalledWith(instance, changes, human)
})
