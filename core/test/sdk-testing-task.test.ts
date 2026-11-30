import { afterEach, describe, expect, it } from 'vitest'
import { API_VERSION } from '../api/manifest.ts'
import { definePlugin, type PluginContext } from '../sdk/plugin.ts'
import { type FakeCore, fakeCore, FakeDrawer } from '../sdk/testing/index.ts'

// The fake drawer's boxes, held to the rules hetu's drawer draws and turns one by

const cores: FakeCore[] = []
afterEach(async () => {
  for (const made of cores.splice(0)) await made.close()
})

const task = (from: number, to: number) => ({ kind: 'task' as const, from, to })

async function started(capabilities: object[] = [{ type: 'luoshu.read', paths: ['notes/**'] }, { type: 'ui.decoration' }]) {
  const drawer = new FakeDrawer()
  const made = fakeCore({ manifest: { id: 'tasks', name: 'Tasks', version: '1.0.0', api: `^${API_VERSION}`, entries: { worker: 'dist/worker.js' }, capabilities }, drawer, notes: {} })
  cores.push(made)
  const heard: unknown[] = []
  let given: PluginContext | null = null
  await made.start(definePlugin({
    start(ctx) {
      given = ctx
      ctx.editor.on('changed', event => heard.push(event))
    },
  }))
  const heardNow = async () => {
    await new Promise(resolve => setTimeout(resolve, 5))
    return heard
  }
  return { drawer, ctx: given as unknown as PluginContext, heardNow }
}

const text = ['---', '- [ ] meta', '---', '- [ ] one', '  1. [X] two', 'text - [ ] three'].join(String.fromCharCode(10))
const one = text.indexOf('- [ ] one')
const two = text.indexOf('1. [X]')

describe("the fake drawer's boxes", () => {
  it('are drawn where the parse finds a task at exactly the mark\'s range, once each, and nowhere else', async () => {
    const { drawer, ctx } = await started()
    const instance = drawer.openNote('notes/a.md', text)
    await ctx.editor.decorate(instance, 0, 's', [task(two, two + 7), task(one, one + 6), task(one, one + 5), task(0, text.length), task(4, 10), task(text.length - 11, text.length - 5), task(one, 900)])
    await ctx.editor.decorate(instance, 0, 't', [task(one, one + 6)])
    expect(drawer.boxes(instance)).toEqual([{ from: one, to: one + 6, checked: false }, { from: two, to: two + 7, checked: true }])
  })

  it('turn on a click as the human\'s change, told with no id, and move with the text', async () => {
    const { drawer, ctx, heardNow } = await started()
    const instance = drawer.openNote('notes/a.md', text)
    await ctx.editor.decorate(instance, 0, 's', [task(one, one + 6), task(two, two + 7)])
    expect(drawer.clickBox(instance, two)).toBe(true)
    expect(drawer.clickBox(instance, one)).toBe(true)
    expect(drawer.clickBox(instance, one + 1)).toBe(false)
    expect(drawer.text(instance)).toBe(text.replace('- [ ] one', '- [x] one').replace('[X]', '[ ]'))
    const length = text.length
    expect(await heardNow()).toEqual([
      { v: 1, kind: 'event', topic: 'editor.changed', instance, version: 1, changes: [two + 4, [1, ' '], length - two - 5] },
      { v: 1, kind: 'event', topic: 'editor.changed', instance, version: 2, changes: [one + 3, [1, 'x'], length - one - 4] },
    ])
    drawer.type(instance, { from: one, insert: 'a' })
    expect(drawer.boxes(instance).map(box => box.from)).toEqual([two + 1])
    drawer.type(instance, { from: one, to: one + 1 })
    expect(drawer.boxes(instance)).toHaveLength(2)
    drawer.type(instance, { from: one, to: one + 6 })
    expect(drawer.boxes(instance).map(box => box.from)).toEqual([two - 6])
  })

  it('stay on their tasks through the plugin\'s own edit', async () => {
    const { drawer, ctx } = await started([{ type: 'luoshu.read', paths: ['notes/**'] }, { type: 'ui.decoration' }, { type: 'ui.edit', paths: ['notes/**'] }])
    const instance = drawer.openNote('notes/a.md', '- [ ] one')
    await ctx.editor.decorate(instance, 0, 's', [task(0, 6)])
    await ctx.editor.edit(instance, 0, [[0, 'top', '', ''], 9])
    expect(drawer.boxes(instance)).toEqual([{ from: 5, to: 11, checked: false }])
  })

  it('are none for a plugin that no longer reads the note or holds no ui.decoration', async () => {
    const { drawer, ctx } = await started([{ type: 'luoshu.read', paths: ['notes/**'] }])
    const instance = drawer.openNote('notes/a.md', text)
    await expect(ctx.editor.decorate(instance, 0, 's', [task(one, one + 6)])).rejects.toMatchObject({ code: 'not-granted' })
    expect(drawer.boxes(instance)).toEqual([])
    expect(drawer.clickBox(instance, one)).toBe(false)
  })
})
