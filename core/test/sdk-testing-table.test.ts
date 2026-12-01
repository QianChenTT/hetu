import { afterEach, describe, expect, it } from 'vitest'
import { API_VERSION } from '../api/manifest.ts'
import { definePlugin, type PluginContext } from '../sdk/plugin.ts'
import { type FakeCore, fakeCore, FakeDrawer } from '../sdk/testing/index.ts'

// The fake drawer's tables, held to the rules hetu's drawer draws one by

const cores: FakeCore[] = []
afterEach(async () => {
  for (const made of cores.splice(0)) await made.close()
})

const table = (from: number, to: number) => ({ kind: 'table' as const, from, to })
const decorates = [{ type: 'luoshu.read', paths: ['notes/**'] }, { type: 'ui.decoration' }]

async function started(capabilities: object[] = decorates) {
  const drawer = new FakeDrawer()
  const made = fakeCore({ manifest: { id: 'tables', name: 'Tables', version: '1.0.0', api: `^${API_VERSION}`, entries: { worker: 'dist/worker.js' }, capabilities }, drawer, notes: {} })
  cores.push(made)
  const heard: unknown[] = []
  let given: PluginContext | null = null
  await made.start(definePlugin({
    start(ctx) {
      given = ctx
      ctx.editor.on('changed', event => heard.push(event))
    },
  }))
  return { drawer, ctx: given as unknown as PluginContext, heard }
}

const one = '| a | b |\n|---|---|\n| **c** |'
const two = '> | d |\n> |---|'
const text = `---\n| m |\n|---|\n---\ntop\n\n${one}\n\n${two}\n\nend`
const [at, at2] = [text.indexOf(one), text.indexOf('| d |')]
const end2 = text.indexOf(two) + two.length

describe("the fake drawer's tables", () => {
  it('are drawn where the parse finds one at exactly the mark\'s range, once each in the order of the text, and nowhere else', async () => {
    const { drawer, ctx } = await started()
    const instance = drawer.openNote('notes/a.md', text)
    const wrong = [table(at, at + one.length - 1), table(at - 1, at + one.length), table(0, text.length), table(4, 15), table(at, end2), table(at, 900)]
    await ctx.editor.decorate(instance, 0, 's', [table(at2, end2), table(at, at + one.length), ...wrong])
    await ctx.editor.decorate(instance, 0, 't', [table(at, at + one.length)])
    expect(drawer.tables(instance)).toEqual([
      { from: at, to: at + one.length, rows: [['a', 'b'], ['c', '']] }, { from: at2, to: end2, rows: [['d']] },
    ])
  })

  it('show their Markdown while the caret is in one, by a click on it or typing in it', async () => {
    const { drawer, ctx, heard } = await started()
    const instance = drawer.openNote('notes/a.md', text)
    await ctx.editor.decorate(instance, 0, 's', [table(at, at + one.length), table(at2, end2)])
    const from = () => drawer.tables(instance).map(each => each.from)
    expect(drawer.clickTable(instance, at)).toBe(true)
    expect(from()).toEqual([at2])
    expect(drawer.clickTable(instance, at)).toBe(false)
    expect(drawer.clickTable(instance, at + 1)).toBe(false)
    expect(drawer.clickTable(instance, at2)).toBe(true)
    expect(from()).toEqual([at])
    for (const [pos, drawn] of [[at - 1, 2], [at, 1], [at + 4, 1], [at + one.length, 1], [at + one.length + 1, 2], [at2, 1], [text.length, 2]] as const) {
      drawer.placeCaret(instance, pos)
      expect(from().length, String(pos)).toBe(drawn)
    }
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(heard).toEqual([])
    drawer.type(instance, { from: at + 2, to: at + 3, insert: 'new' })
    expect(from()).toEqual([at2 + 2])
    drawer.placeCaret(instance, 0)
    expect(drawer.tables(instance)[0]?.rows[0]).toEqual(['new', 'b'])
    const delimiter = text.indexOf('|---|---|') + 2
    drawer.type(instance, { from: delimiter, to: delimiter + 5 })
    drawer.placeCaret(instance, 0)
    expect(drawer.tables(instance).map(each => each.rows)).toEqual([[['d']]])
  })

  it('are its Markdown at a note\'s start, where a note opens with its caret, and under the plugin\'s own hidden text over an edge', async () => {
    const { drawer, ctx } = await started()
    const instance = drawer.openNote('notes/b.md', `${one}\n\nx`)
    await ctx.editor.decorate(instance, 0, 's', [table(0, one.length)])
    expect(drawer.tables(instance)).toEqual([])
    drawer.placeCaret(instance, one.length + 2)
    expect(drawer.tables(instance)).toHaveLength(1)
    await ctx.editor.decorate(instance, 0, 't', [{ kind: 'hide', from: 2, to: 5 }])
    expect(drawer.tables(instance)).toHaveLength(1)
    await ctx.editor.decorate(instance, 0, 't', [{ kind: 'hide', from: 2, to: one.length + 1 }])
    expect(drawer.tables(instance)).toEqual([])
  })

  it('are as the caret left them after a click on a box, which keeps the caret where it was', async () => {
    const { drawer, ctx } = await started()
    const instance = drawer.openNote('notes/a.md', `- [ ] x\n\n${one}`)
    await ctx.editor.decorate(instance, 0, 's', [{ kind: 'task', from: 0, to: 6 }, table(9, 9 + one.length)])
    drawer.clickTable(instance, 9)
    expect(drawer.clickBox(instance, 0)).toBe(true)
    expect(drawer.tables(instance)).toEqual([])
    drawer.placeCaret(instance, 7)
    expect(drawer.clickBox(instance, 0)).toBe(true)
    expect(drawer.tables(instance)).toHaveLength(1)
  })

  it('stay on their text through the plugin\'s own edit', async () => {
    const { drawer, ctx } = await started([...decorates, { type: 'ui.edit', paths: ['notes/**'] }])
    const instance = drawer.openNote('notes/a.md', `x\n\n${one}`)
    await ctx.editor.decorate(instance, 0, 's', [table(3, 3 + one.length)])
    await ctx.editor.edit(instance, 0, [[0, 'top', ''], 3 + one.length])
    expect(drawer.tables(instance)).toMatchObject([{ from: 7, to: 7 + one.length }])
  })

  it('are none for a plugin that no longer reads the note or holds no ui.decoration', async () => {
    const { drawer, ctx } = await started([{ type: 'luoshu.read', paths: ['notes/**'] }])
    const instance = drawer.openNote('notes/a.md', text)
    await expect(ctx.editor.decorate(instance, 0, 's', [table(at, at + one.length)])).rejects.toMatchObject({ code: 'not-granted' })
    expect(drawer.tables(instance)).toEqual([])
    expect(drawer.clickTable(instance, at)).toBe(false)
  })
})
